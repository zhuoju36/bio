/**
 * 几何变换纯函数测试（M7）：移动/旋转/缩放/复制 → 批量 patch。
 *
 * 重点钉住决策点：
 *  - 点对象是唯一真值：引用对象只改自己的非坐标字段，同一个点绝不重复移动；
 *  - 圆/椭圆/拉伸/旋转面的字段规则（法向、椭圆转轴角、半径、自由向量）；
 *  - 网格重编码后顶点/法向真的变了；
 *  - 复制闭包（点 + 来源链）与“预测 id”，一条批量创建才能引用新点；
 *  - 非法参数/隐藏/锁定/未知 id 给可读原因，不抛异常。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildCopyPayload,
  buildTransformPatches,
  collectAffectedIds,
  describeTransform,
  normalizeTransformOp,
  predictCreatedIds,
  selectionBounds,
  selectionCenter,
  transformPoint,
  transformVector,
} from '../geo-transform.js'
import { decodeMeshGeometry, encodeMeshGeometry, planeBasis } from '../geo-model.js'

const LAYER = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

function makeDocument(objects, options = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [
      {
        ...LAYER,
        ...(options.layer ?? {}),
      },
    ],
    currentLayerId: 'ly-1',
    counters: options.counters ?? { point: 0, curve: 0, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

function point(id, position) {
  return { kind: 'point', id, layerId: 'ly-1', point: position }
}

function meshDef(id, positions, indices, normals) {
  const encoded = encodeMeshGeometry(
    new Float32Array(positions),
    new Uint32Array(indices),
    normals === undefined ? undefined : new Float32Array(normals),
  )
  return { kind: 'mesh', id, layerId: 'ly-1', ...encoded }
}

/** 单位立方体的 12 个三角形（与 store/网格测试同一份几何）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function patchOf(result, id) {
  return result.patches.find((entry) => entry.id === id)
}

function assertPointClose(actual, expected, tolerance = 1e-9) {
  assert.equal(actual.length, 3)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) <= tolerance,
      `期望 [${expected}]，实际 [${actual}]`,
    )
  }
}

test('移动：只生成点补丁（线段/样条/弧不重复移动），同一批里点只出现一次', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
  ])
  // 只选线：它的两个端点被移动；线本身没有坐标字段，不产生补丁。
  const lineOnly = buildTransformPatches(document, ['cv-1'], {
    kind: 'move',
    delta: [1, 2, 3],
  })
  assert.equal(lineOnly.ok, true)
  assert.deepEqual(lineOnly.pointIds, ['pt-1', 'pt-2'])
  assert.equal(lineOnly.patches.length, 2)
  assert.deepEqual(patchOf(lineOnly, 'pt-1').patch, { point: [1, 2, 3] })
  assert.deepEqual(patchOf(lineOnly, 'pt-2').patch, { point: [3, 2, 3] })
  assert.equal(patchOf(lineOnly, 'cv-1'), undefined)

  // 同时选线和端点：端点仍只移动一次（不会 2 倍偏移）。
  const withPoint = buildTransformPatches(document, ['cv-1', 'pt-1'], {
    kind: 'move',
    delta: [1, 2, 3],
  })
  assert.equal(withPoint.ok, true)
  assert.equal(withPoint.patches.length, 2)
  assert.equal(withPoint.pointIds.filter((id) => id === 'pt-1').length, 1)
  assert.deepEqual(patchOf(withPoint, 'pt-1').patch, { point: [1, 2, 3] })
})

test('移动/旋转/缩放：圆改半径、椭圆改半轴、网格重编码顶点与法向', () => {
  const document = makeDocument([
    point('pt-1', [1, 0, 0]),
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 2,
    },
    {
      kind: 'ellipse',
      id: 'cv-2',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      majorRadius: 4,
      minorRadius: 2,
      rotation: 0,
    },
    meshDef('ms-1', CUBE_POSITIONS, CUBE_INDICES, [
      // 每个顶点给一个 +Z 法向，验证旋转时法向跟着转。
      ...Array.from({ length: 8 }, () => [0, 0, 1]).flat(),
    ]),
  ])

  // 缩放 2 倍（中心原点）：圆半径 4、椭圆半轴 8/4，点坐标翻倍，网格顶点翻倍。
  const scaled = buildTransformPatches(document, ['cv-1', 'cv-2', 'ms-1'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
  })
  assert.equal(scaled.ok, true)
  assert.deepEqual(patchOf(scaled, 'pt-1').patch, { point: [2, 0, 0] })
  assert.deepEqual(patchOf(scaled, 'cv-1').patch, { radius: 4 })
  assert.deepEqual(patchOf(scaled, 'cv-2').patch, { majorRadius: 8, minorRadius: 4 })
  const meshPatch = patchOf(scaled, 'ms-1').patch
  const meshAfter = decodeMeshGeometry({
    positionsBase64: meshPatch.positionsBase64,
    indicesBase64: meshPatch.indicesBase64,
    normalsBase64: meshPatch.normalsBase64,
  })
  assert.equal(meshAfter.positions[0], 0)
  assert.equal(meshAfter.positions[3], 2, 'x=1 的顶点缩放到 2')
  assert.equal(meshAfter.positions[1], 0)
  assert.equal(meshAfter.normals[2], 1, '等比缩放不改变法向')

  // 绕 X 轴转 +90°：+Z 法向 → -Y；椭圆（长轴 +X）仍在 XY 平面内，rotation 不变。
  const rotated = buildTransformPatches(document, ['cv-1', 'cv-2', 'ms-1'], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [1, 0, 0],
    center: [0, 0, 0],
  })
  assert.equal(rotated.ok, true)
  assertPointClose(patchOf(rotated, 'pt-1').patch.point, [1, 0, 0], 1e-9)
  assertPointClose(patchOf(rotated, 'cv-1').patch.normal, [0, -1, 0], 1e-9)
  const ellipsePatch = patchOf(rotated, 'cv-2').patch
  assertPointClose(ellipsePatch.normal, [0, -1, 0], 1e-9)
  // 长轴仍是 +X，但新平面基（normal=-Y）是 u=-Z、v=+X，所以相对旋转角变成 π/2。
  assert.ok(Math.abs(ellipsePatch.rotation - Math.PI / 2) < 1e-9, `rotation=${ellipsePatch.rotation}`)
  const rotatedMesh = patchOf(rotated, 'ms-1').patch
  const rotatedGeometry = decodeMeshGeometry(rotatedMesh)
  // (1,0,0) 绕 X 转 90° 不变；法向 (0,0,1) → (0,-1,0)。
  assertPointClose([rotatedGeometry.positions[3], rotatedGeometry.positions[4], rotatedGeometry.positions[5]], [1, 0, 0])
  assertPointClose(
    [rotatedGeometry.normals[0], rotatedGeometry.normals[1], rotatedGeometry.normals[2]],
    [0, -1, 0],
  )

  // 绕 Z 轴转 90°：椭圆长轴 +X → +Y，rotation 变为 π/2。
  const rotatedZ = buildTransformPatches(document, ['cv-2'], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [0, 0, 1],
    center: [0, 0, 0],
  })
  assert.equal(rotatedZ.ok, true)
  assertPointClose(patchOf(rotatedZ, 'pt-1').patch.point, [0, 1, 0], 1e-9)
  assert.ok(Math.abs(patchOf(rotatedZ, 'cv-2').patch.rotation - Math.PI / 2) < 1e-9)
})

test('旋转/缩放：拉伸面的自由向量与旋转面的轴随变换（轴方向只随旋转）', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [1, 0, 0]),
      point('pt-3', [0, 1, 0]),
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        vector: [0, 0, 2],
      },
      {
        kind: 'revolve-surface',
        id: 'sf-2',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        axisOrigin: [0, 1, 0],
        axisDirection: [0, 0, 1],
        angle: Math.PI,
      },
    ],
    { counters: { point: 3, curve: 0, surface: 2, mesh: 0, layer: 1 } },
  )

  // 绕 X 转 90°：拉伸向量 +Z → -Y；旋转轴原点 (0,1,0) → (0,0,1)，轴方向 +Z → -Y。
  const rotated = buildTransformPatches(document, ['sf-1', 'sf-2'], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [1, 0, 0],
    center: [0, 0, 0],
  })
  assert.equal(rotated.ok, true)
  assertPointClose(patchOf(rotated, 'sf-1').patch.vector, [0, -2, 0], 1e-9)
  assertPointClose(patchOf(rotated, 'sf-2').patch.axisOrigin, [0, 0, 1], 1e-9)
  assertPointClose(patchOf(rotated, 'sf-2').patch.axisDirection, [0, -1, 0], 1e-9)

  // 平移：拉伸向量不变；旋转轴原点跟着走，轴方向不变。
  const moved = buildTransformPatches(document, ['sf-1', 'sf-2'], {
    kind: 'move',
    delta: [5, 0, 0],
  })
  assert.equal(moved.ok, true)
  assert.equal(patchOf(moved, 'sf-1'), undefined, '平移不改拉伸向量')
  assert.deepEqual(patchOf(moved, 'sf-2').patch, { axisOrigin: [5, 1, 0] })

  // 缩放 2 倍（中心原点）：拉伸向量翻倍；轴原点翻倍，轴方向保持单位向量。
  const scaled = buildTransformPatches(document, ['sf-1', 'sf-2'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
  })
  assert.equal(scaled.ok, true)
  assertPointClose(patchOf(scaled, 'sf-1').patch.vector, [0, 0, 4], 1e-9)
  assertPointClose(patchOf(scaled, 'sf-2').patch.axisOrigin, [0, 2, 0], 1e-9)
  assert.equal(patchOf(scaled, 'sf-2').patch.axisDirection, undefined)
})

test('trimmed/offset：没有自身几何，只移动 source 链上的点', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0]),
    point('pt-3', [0, 1, 0]),
    { kind: 'arc', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', through: 'pt-2', end: 'pt-3' },
    { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0.2, end: 0.8 },
    { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.5 },
  ])
  // 选最内层的 offset：沿 source 链（trimmed→arc）移动 arc 的三个点；offset 自身无补丁。
  const moved = buildTransformPatches(document, ['cv-3'], {
    kind: 'move',
    delta: [10, 0, 0],
  })
  assert.equal(moved.ok, true)
  assert.deepEqual(moved.pointIds.sort(), ['pt-1', 'pt-2', 'pt-3'])
  assert.equal(moved.patches.length, 3)
  for (const entry of moved.patches) {
    assert.ok(Array.isArray(entry.patch.point))
  }
  // 引用链断了：整批拒绝，绝不伪造 offset 距离。
  const broken = makeDocument(document.objects, {
    counters: document.counters,
  })
  broken.objects = broken.objects.filter((object) => object.id !== 'cv-1')
  const rejected = buildTransformPatches(broken, ['cv-3'], {
    kind: 'move',
    delta: [1, 0, 0],
  })
  assert.equal(rejected.ok, false)
  assert.ok(rejected.message.includes('cv-3'))
})

test('非法参数/隐藏/锁定/未知 id：给可读原因且不产生补丁', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0], style: { visible: false } },
    { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0], style: { locked: true } },
  ])

  const noSelection = buildTransformPatches(document, [], { kind: 'move', delta: [1, 0, 0] })
  assert.equal(noSelection.ok, false)
  assert.ok(noSelection.message.includes('先选择'))

  const badDelta = buildTransformPatches(document, ['pt-1'], { kind: 'move', delta: [1, 0] })
  assert.equal(badDelta.ok, false)
  assert.ok(badDelta.message.includes('dx'))

  const badKind = buildTransformPatches(document, ['pt-1'], { kind: 'mirror' })
  assert.equal(badKind.ok, false)
  assert.ok(badKind.message.includes('move'))

  const zeroFactor = buildTransformPatches(document, ['pt-1'], {
    kind: 'scale',
    factor: 0,
    center: [0, 0, 0],
  })
  assert.equal(zeroFactor.ok, false)
  assert.ok(zeroFactor.message.includes('大于 0'))

  const missingCenter = buildTransformPatches(document, ['pt-1'], {
    kind: 'rotate',
    angle: 1,
    axis: [0, 0, 1],
  })
  assert.equal(missingCenter.ok, false)
  assert.ok(missingCenter.message.includes('中心点'))

  const unknown = buildTransformPatches(document, ['pt-99'], { kind: 'move', delta: [1, 0, 0] })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.message.includes('pt-99'))

  const hidden = buildTransformPatches(document, ['pt-2'], { kind: 'move', delta: [1, 0, 0] })
  assert.equal(hidden.ok, false)
  assert.ok(hidden.message.includes('隐藏'))

  const locked = buildTransformPatches(document, ['pt-3'], { kind: 'move', delta: [1, 0, 0] })
  assert.equal(locked.ok, false)
  assert.ok(locked.message.includes('锁定'))

  // normalizeTransformOp 把轴单位化、坐标复制成新数组（不改入参）。
  const raw = { kind: 'rotate', angle: Math.PI / 2, axis: [0, 0, 2], center: [1, 2, 3] }
  const normalized = normalizeTransformOp(raw)
  assert.equal(normalized.ok, true)
  assert.deepEqual(normalized.op.axis, [0, 0, 1])
  assert.equal(normalized.op.center[0], 1)
  assert.equal(raw.axis[2], 2, '不改入参')
})

test('轴向缩放：只缩放指定轴分量，法向按逆转置重算；不可表达的曲线整批拒绝', () => {
  // normalizeTransformOp：axis 单位化并保留；零轴给可读原因。
  const normalized = normalizeTransformOp({
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [3, 0, 0],
  })
  assert.equal(normalized.ok, true)
  assert.deepEqual(normalized.op.axis, [1, 0, 0])
  assert.equal(normalized.op.factor, 2)
  // Gumball 请求契约里的 `scale` 别名收成 factor（两种写法等价）。
  const alias = normalizeTransformOp({ kind: 'scale', scale: 3, center: [0, 0, 0] })
  assert.equal(alias.ok, true)
  assert.equal(alias.op.factor, 3)
  const badAxis = normalizeTransformOp({
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [0, 0, 0],
  })
  assert.equal(badAxis.ok, false)
  assert.ok(badAxis.message.includes('缩放轴'))

  // 点/向量的轴向缩放：X 分量乘 2，Y/Z 不变。
  assert.deepEqual(
    transformPoint([1, 2, 3], { kind: 'scale', factor: 2, center: [0, 0, 0], axis: [1, 0, 0] }),
    [2, 2, 3],
  )
  assert.deepEqual(
    transformVector([1, 2, 3], { kind: 'scale', factor: 2, axis: [0, 0, 1] }),
    [1, 2, 6],
  )
  // 绕中心 (1,0,0) 沿 X 缩放 0.5：点 3 → 2，点 1 不动。
  assert.deepEqual(
    transformPoint([3, 0, 0], { kind: 'scale', factor: 0.5, center: [1, 0, 0], axis: [1, 0, 0] }),
    [2, 0, 0],
  )
  // 等比缩放（无 axis）保持旧口径。
  assert.deepEqual(transformPoint([1, 2, 3], { kind: 'scale', factor: 2, center: [0, 0, 0] }), [
    2, 4, 6,
  ])

  const document = makeDocument(
    [
      point('pt-1', [1, 0, 0]),
      point('pt-2', [3, 0, 0]),
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      point('pt-3', [1, 1, 0]),
      {
        kind: 'extrude-surface',
        id: 'sf-1',
        layerId: 'ly-1',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        vector: [0, 0, 2],
      },
      meshDef('ms-1', CUBE_POSITIONS, CUBE_INDICES, [
        ...Array.from({ length: 8 }, () => [1, 0, 1]).flat(),
      ]),
      {
        kind: 'circle',
        id: 'cv-2',
        layerId: 'ly-1',
        center: 'pt-1',
        normal: [0, 0, 1],
        radius: 2,
      },
    ],
    { counters: { point: 3, curve: 2, surface: 1, mesh: 1, layer: 1 } },
  )

  // 点在 X 方向翻倍（中心 0）；线的两个端点跟着走，线自身无补丁。
  const scaled = buildTransformPatches(document, ['cv-1'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [1, 0, 0],
  })
  assert.equal(scaled.ok, true)
  assert.deepEqual(patchOf(scaled, 'pt-1').patch, { point: [2, 0, 0] })
  assert.deepEqual(patchOf(scaled, 'pt-2').patch, { point: [6, 0, 0] })
  assert.equal(patchOf(scaled, 'cv-1'), undefined)
  assert.deepEqual(scaled.pointIds.sort(), ['pt-1', 'pt-2'])

  // 拉伸面的自由向量：Z 分量在 X 轴缩放下不变。
  const extrude = buildTransformPatches(document, ['sf-1'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [1, 0, 0],
  })
  assert.equal(extrude.ok, true)
  assert.deepEqual(patchOf(extrude, 'pt-3').patch, { point: [2, 1, 0] })
  assert.deepEqual(patchOf(extrude, 'sf-1').patch, { vector: [0, 0, 2] })

  // 网格：x=1 顶点 → 2；法向 [1,0,1] 按逆转置 → [0.5,0,1] 归一化。
  const mesh = buildTransformPatches(document, ['ms-1'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [1, 0, 0],
  })
  assert.equal(mesh.ok, true)
  const meshPatch = patchOf(mesh, 'ms-1').patch
  const meshAfter = decodeMeshGeometry(meshPatch)
  assert.equal(meshAfter.positions[3], 2, 'x=1 的顶点缩放到 2')
  assert.equal(meshAfter.positions[4], 0, 'y 分量不变')
  assert.ok(Math.abs(meshAfter.normals[0] - 1 / Math.sqrt(5)) < 1e-6)
  assert.ok(Math.abs(meshAfter.normals[2] - 2 / Math.sqrt(5)) < 1e-6)

  // 圆/椭圆/圆弧/旋转面在轴向非等比缩放下无法用现有字段表达：整批拒绝。
  const circle = buildTransformPatches(document, ['cv-2'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [1, 0, 0],
  })
  assert.equal(circle.ok, false)
  assert.ok(circle.message.includes('cv-2'))
  assert.ok(circle.message.includes('等比缩放'))
  const arc = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0]),
    point('pt-3', [0, 1, 0]),
    { kind: 'arc', id: 'cv-3', layerId: 'ly-1', start: 'pt-1', through: 'pt-2', end: 'pt-3' },
  ])
  const arcResult = buildTransformPatches(arc, ['cv-3'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
    axis: [1, 0, 0],
  })
  assert.equal(arcResult.ok, false)
  assert.ok(arcResult.message.includes('圆弧'))
  // 等比缩放圆仍然正常（旧口径不回归）。
  const uniformCircle = buildTransformPatches(document, ['cv-2'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
  })
  assert.equal(uniformCircle.ok, true)
  assert.deepEqual(patchOf(uniformCircle, 'cv-2').patch, { radius: 4 })
})

test('selectionBounds/selectionCenter：点/曲线/面混选，空选择 null', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    {
      kind: 'circle',
      id: 'cv-1',
      layerId: 'ly-1',
      center: 'pt-1',
      normal: [0, 0, 1],
      radius: 2,
    },
    {
      kind: 'planar-surface',
      id: 'sf-1',
      layerId: 'ly-1',
      origin: 'pt-1',
      u: 'pt-1',
      v: 'pt-1',
    },
  ])
  assert.equal(selectionBounds(document, []), null)
  assert.equal(selectionBounds(document, ['nope']), null)
  const bounds = selectionBounds(document, ['cv-1'])
  assert.equal(bounds.min[0], -2)
  assert.equal(bounds.max[0], 2)
  assert.deepEqual(selectionCenter(document, ['cv-1']), [0, 0, 0])
})

test('collectAffectedIds：选中对象 + 引用点（预览平移集合）', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [2, 0, 0]),
    { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
  ])
  const affected = collectAffectedIds(document, ['cv-1'])
  assert.equal(affected.ok, true)
  assert.deepEqual(affected.pointIds.sort(), ['pt-1', 'pt-2'])
  assert.deepEqual(affected.ids, ['cv-1', 'pt-1', 'pt-2'])
})

test('transformPoint/transformVector：绕 Z 轴 90°、中心缩放与平移', () => {
  const moved = transformPoint([1, 2, 3], { kind: 'move', delta: [1, 1, 1] })
  assert.deepEqual(moved, [2, 3, 4])
  const rotated = transformPoint([1, 0, 0], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [0, 0, 1],
    center: [0, 0, 0],
  })
  assertPointClose(rotated, [0, 1, 0], 1e-9)
  const scaled = transformPoint([2, 2, 0], { kind: 'scale', factor: 0.5, center: [0, 0, 0] })
  assert.deepEqual(scaled, [1, 1, 0])
  // 向量不平移。
  assert.deepEqual(transformVector([0, 0, 1], { kind: 'move', delta: [5, 5, 5] }), [0, 0, 1])
  assert.deepEqual(transformVector([1, 0, 0], { kind: 'scale', factor: 3 }), [3, 0, 0])
  assert.equal(transformPoint([1, 2], { kind: 'move', delta: [0, 0, 0] }), null)
  // 椭圆 transform 用到的平面基：XY 平面 u=+X、v=+Y。
  assert.deepEqual(planeBasis([0, 0, 1]).u, [1, 0, 0])
})

test('predictCreatedIds：按计数器与 spec 顺序预测（同 kind 连续递增）', () => {
  const document = makeDocument([], {
    counters: { point: 2, curve: 3, surface: 1, mesh: 0, layer: 1 },
  })
  assert.deepEqual(predictCreatedIds(document, ['point', 'point', 'line', 'point', 'circle', 'mesh']), [
    'pt-3',
    'pt-4',
    'cv-4',
    'pt-5',
    'cv-5',
    'ms-1',
  ])
  assert.deepEqual(predictCreatedIds(document, ['surface']), [])
})

test('复制：线段复制出新端点 + 新线，引用指向新点（批量创建一条 undo）', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      {
        kind: 'line',
        id: 'cv-1',
        layerId: 'ly-1',
        start: 'pt-1',
        end: 'pt-2',
        style: { name: '梁线', color: '#ff8000', group: '梁' },
      },
    ],
    { counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const copy = buildCopyPayload(document, ['cv-1'], [1, 2, 0])
  assert.equal(copy.ok, true)
  // 点优先：两个端点先于线；id 按计数器预测。
  assert.deepEqual(copy.expectedIds, ['pt-3', 'pt-4', 'cv-2'])
  assert.deepEqual(copy.payloads.map((spec) => spec.kind), ['point', 'point', 'line'])
  assert.deepEqual(copy.payloads[0].point, [1, 2, 0])
  assert.deepEqual(copy.payloads[1].point, [3, 2, 0])
  assert.equal(copy.payloads[2].start, 'pt-3')
  assert.equal(copy.payloads[2].end, 'pt-4')
  // 样式只复制颜色/分组，不复制名称（避免同名对象）。
  assert.deepEqual(copy.payloads[2].style, { color: '#ff8000', group: '梁' })
  assert.deepEqual(copy.selectedCopyIds, ['cv-2'])
})

test('复制：圆/trimmed 链/网格都能独立平移，来源链一起复制', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
      { kind: 'trimmed-curve', id: 'cv-2', layerId: 'ly-1', source: 'cv-1', start: 0.1, end: 0.6 },
      meshDef('ms-1', CUBE_POSITIONS, CUBE_INDICES),
    ],
    { counters: { point: 1, curve: 2, surface: 0, mesh: 1, layer: 1 } },
  )
  const copy = buildCopyPayload(document, ['cv-2', 'ms-1'], [0, 0, 5])
  assert.equal(copy.ok, true)
  // 闭包：pt-1 → cv-1 → cv-2 → ms-1（依赖在前）。
  assert.deepEqual(copy.expectedIds, ['pt-2', 'cv-3', 'cv-4', 'ms-2'])
  assert.deepEqual(copy.payloads.map((spec) => spec.kind), [
    'point',
    'circle',
    'trimmed-curve',
    'mesh',
  ])
  assert.deepEqual(copy.payloads[0].point, [0, 0, 5])
  assert.equal(copy.payloads[1].center, 'pt-2')
  assert.equal(copy.payloads[2].source, 'cv-3', 'trimmed 副本指向复制出的圆')
  assert.equal(copy.payloads[2].start, 0.1)
  assert.equal(copy.payloads[3].kind, 'mesh')
  const mesh = decodeMeshGeometry({
    positionsBase64: copy.payloads[3].positionsBase64,
    indicesBase64: copy.payloads[3].indicesBase64,
  })
  assert.equal(mesh.positions[2], 5, 'z=0 的顶点抬到 z=5')
  // 只选中的对象被选中；支撑点/来源曲线不进选择。
  assert.deepEqual(copy.selectedCopyIds, ['cv-4', 'ms-2'])
})

test('复制：非法选择/隐藏/锁定/未知与预测失败都给可读原因', () => {
  const hiddenDocument = makeDocument(
    [point('pt-1', [0, 0, 0]), { ...point('pt-2', [1, 0, 0]), style: { visible: false } }],
    { counters: { point: 2, curve: 0, surface: 0, mesh: 0, layer: 1 } },
  )
  assert.equal(buildCopyPayload(hiddenDocument, [], [0, 0, 0]).ok, false)
  assert.equal(buildCopyPayload(hiddenDocument, ['pt-2'], [0, 0, 0]).ok, false)
  const unknown = buildCopyPayload(hiddenDocument, ['pt-99'], [0, 0, 0])
  assert.equal(unknown.ok, false)
  assert.ok(unknown.message.includes('pt-99'))
  const badDelta = buildCopyPayload(hiddenDocument, ['pt-1'], [0, 0])
  assert.equal(badDelta.ok, false)
  assert.ok(badDelta.message.includes('偏移'))
})

test('describeTransform：移动/旋转/缩放的人话摘要', () => {
  const moved = describeTransform(
    { kind: 'move', delta: [1, 2, 0] },
    { selectedCount: 3, patchedIds: ['pt-1'] },
  )
  assert.ok(moved.includes('3 个对象') && moved.includes('1, 2, 0'))
  const rotated = describeTransform(
    { kind: 'rotate', angle: Math.PI / 2, axis: [0, 0, 1], center: [0, 0, 0] },
    { selectedCount: 1 },
  )
  assert.ok(rotated.includes('90'))
  const scaled = describeTransform({ kind: 'scale', factor: 2, center: [0, 0, 0] }, { selectedCount: 2 })
  assert.ok(scaled.includes('2'))
})

test('v3 曲线自带坐标：移动/复制直接变换曲线坐标，不再依赖点对象', () => {
  const document = makeDocument(
    [
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [3, 4, 0] },
      {
        kind: 'polyline',
        id: 'cv-2',
        layerId: 'ly-1',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        closed: false,
      },
    ],
    { counters: { point: 0, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const moved = buildTransformPatches(document, ['cv-1'], { kind: 'move', delta: [10, 0, 0] })
  assert.equal(moved.ok, true)
  assert.deepEqual(moved.pointIds, [])
  assert.deepEqual(moved.patches, [
    { id: 'cv-1', patch: { start: [10, 0, 0], end: [13, 4, 0] } },
  ])

  // 复制：闭包里没有点对象，新折线直接带平移后的坐标。
  const copied = buildCopyPayload(document, ['cv-2'], [0, 5, 0])
  assert.equal(copied.ok, true)
  assert.deepEqual(copied.payloads, [
    {
      kind: 'polyline',
      points: [
        [0, 5, 0],
        [1, 5, 0],
      ],
      closed: false,
    },
  ])
  // 坐标曲线没有“可预览的点”，affected 只包含选中对象。
  const affected = collectAffectedIds(document, ['cv-1', 'cv-2'])
  assert.deepEqual(affected.ids, ['cv-1', 'cv-2'])
})

test('v4 曲面变换：移动/复制曲面 = 变换它引用的曲线（一条批量补丁/一次批量创建）', () => {
  const document = makeDocument(
    [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]],
        closed: true,
      },
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 2] },
    ],
    { counters: { point: 0, curve: 1, surface: 1, mesh: 0, layer: 1 } },
  )

  // 移动曲面：只产生曲线坐标补丁（曲面自身没有坐标字段）。
  const moved = buildTransformPatches(document, ['sf-1'], { kind: 'move', delta: [10, 0, 0] })
  assert.equal(moved.ok, true)
  assert.deepEqual(moved.pointIds, [])
  assert.deepEqual(moved.patches, [
    {
      id: 'cv-1',
      patch: {
        points: [[10, 0, 0], [14, 0, 0], [14, 2, 0], [10, 2, 0]],
      },
    },
  ])
  // 拖拽预览：选中曲面 + 它的曲线一起平移。
  assert.deepEqual(collectAffectedIds(document, ['sf-1']).ids, ['sf-1', 'cv-1'])

  // 复制曲面：闭包把曲线一起复制，曲面引用预测的新曲线 id。
  const copied = buildCopyPayload(document, ['sf-1'], [0, 0, 1])
  assert.equal(copied.ok, true)
  assert.deepEqual(copied.expectedIds, ['cv-2', 'sf-2'])
  assert.deepEqual(copied.payloads, [
    {
      kind: 'polyline',
      points: [[0, 0, 1], [4, 0, 1], [4, 2, 1], [0, 2, 1]],
      closed: true,
    },
    { kind: 'extrude-surface', profile: 'cv-2', vector: [0, 0, 2] },
  ])
})
