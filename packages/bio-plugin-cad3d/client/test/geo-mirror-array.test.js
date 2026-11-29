/**
 * 镜像 / 阵列纯函数测试（P211）。
 *
 * 钉住的高风险点：
 *  - 反射公式对非单位法向、带 origin 的平面、二次反射都成立；
 *  - 镜像复制复用剪贴板重映射：新 id 连续、引用全部指向新点、源文档零改动；
 *  - 椭圆反射后用**采样点落在新椭圆上**验证，而不是只对角度数字；
 *  - 网格法向在反射后取反（行列式 −1 的朝向翻转）；
 *  - 矩形 2×2 = 4 副本、环形 4/360 = 90° 步长、角度上限与非法输入的零写入；
 *  - 阵列逐份克隆的 id 预测连续推进，且所有 spec 能合进一个 createBatch。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ARRAY_MAX_ITEMS,
  buildArrayCopy,
  buildMirrorCopy,
  buildMirrorPatches,
  normalizeMirrorPlane,
  rectangularArrayTransforms,
  reflectPoint,
  reflectVector,
  resolveMirrorPlane,
  ringArrayTransforms,
} from '../geo-mirror-array.js'
import {
  MIRROR_ARRAY_COMMAND_IDS,
  createGeoMirrorArrayCommands,
} from '../geo-mirror-array-commands.js'
import { decodeMeshGeometry, encodeMeshGeometry, planeBasis } from '../geo-model.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

const YZ = Object.freeze({ origin: [0, 0, 0], normal: [1, 0, 0] })
const XY = Object.freeze({ origin: [0, 0, 0], normal: [0, 0, 1] })
const ZX = Object.freeze({ origin: [0, 0, 0], normal: [0, 1, 0] })

function makeDocument(objects, options = {}) {
  return {
    format: 'bio-arch',
    version: 2,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: 'ly-1',
    counters: options.counters ?? { point: 0, curve: 0, surface: 0, mesh: 0, layer: 1 },
    objects,
  }
}

function point(id, position) {
  return { kind: 'point', id, layerId: 'ly-1', point: position }
}

function line(id, start, end) {
  return { kind: 'line', id, layerId: 'ly-1', start, end }
}

function circle(id, center, normal, radius) {
  return { kind: 'circle', id, layerId: 'ly-1', center, normal, radius }
}

function ellipse(id, center, normal, majorRadius, minorRadius, rotation) {
  return {
    kind: 'ellipse',
    id,
    layerId: 'ly-1',
    center,
    normal,
    majorRadius,
    minorRadius,
    rotation,
  }
}

function meshDef(id, positions, indices, normals) {
  const encoded = encodeMeshGeometry(
    new Float32Array(positions),
    new Uint32Array(indices),
    normals === undefined ? undefined : new Float32Array(normals),
  )
  return { kind: 'mesh', id, layerId: 'ly-1', ...encoded }
}

const approx = (actual, expected, tolerance = 1e-9) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

function specById(result, id) {
  return result.objects.find((object) => object.id === id)
}

/** 椭圆采样（与 geo-model 的采样口径一致）：basis.u/v + rotation + major/minor。 */
function ellipseSample(def, center, phi) {
  const normal = def.normal
  const basis = planeBasis(normal)
  const rotation = Number.isFinite(def.rotation) ? def.rotation : 0
  const major = [
    basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
    basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
    basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
  ]
  const minor = [
    normal[1] * major[2] - normal[2] * major[1],
    normal[2] * major[0] - normal[0] * major[2],
    normal[0] * major[1] - normal[1] * major[0],
  ]
  return [
    center[0] + major[0] * def.majorRadius * Math.cos(phi) + minor[0] * def.minorRadius * Math.sin(phi),
    center[1] + major[1] * def.majorRadius * Math.cos(phi) + minor[1] * def.minorRadius * Math.sin(phi),
    center[2] + major[2] * def.majorRadius * Math.cos(phi) + minor[2] * def.minorRadius * Math.sin(phi),
  ]
}

/** 点是否落在椭圆上（归一化坐标满足 a²/major² + b²/minor² = 1）。 */
function onEllipse(def, center, position) {
  const basis = planeBasis(def.normal)
  const rotation = Number.isFinite(def.rotation) ? def.rotation : 0
  const major = [
    basis.u[0] * Math.cos(rotation) + basis.v[0] * Math.sin(rotation),
    basis.u[1] * Math.cos(rotation) + basis.v[1] * Math.sin(rotation),
    basis.u[2] * Math.cos(rotation) + basis.v[2] * Math.sin(rotation),
  ]
  const minor = [
    def.normal[1] * major[2] - def.normal[2] * major[1],
    def.normal[2] * major[0] - def.normal[0] * major[2],
    def.normal[0] * major[1] - def.normal[1] * major[0],
  ]
  const delta = [
    position[0] - center[0],
    position[1] - center[1],
    position[2] - center[2],
  ]
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const a = dot(delta, major)
  const b = dot(delta, minor)
  return Math.abs((a / def.majorRadius) ** 2 + (b / def.minorRadius) ** 2 - 1) < 1e-9
}

test('reflectPoint：过原点/偏移平面、非单位法向、二次反射', () => {
  assert.deepEqual(reflectPoint([2, 3, 4], YZ), [-2, 3, 4])
  assert.deepEqual(reflectPoint([2, 3, 4], { origin: [1, 0, 0], normal: [1, 0, 0] }), [0, 3, 4])
  // 法向长度 2 不应改变结果（内部单位化）。
  assert.deepEqual(reflectPoint([2, 3, 4], { origin: [0, 0, 0], normal: [2, 0, 0] }), [-2, 3, 4])
  assert.deepEqual(reflectPoint([5, 0, 0], { origin: [5, 0, 0], normal: [0, 0, 1] }), [5, 0, 0])
  const twice = reflectPoint(reflectPoint([1.5, -2, 3.25], YZ), YZ)
  assert.deepEqual(twice, [1.5, -2, 3.25])
  assert.equal(reflectPoint([2, 3, 4], { origin: [0, 0, 0], normal: [0, 0, 0] }), null)
  assert.equal(reflectPoint([Number.NaN, 0, 0], YZ), null)
  assert.equal(reflectPoint([1, 2], YZ), null)
})

test('reflectVector：不平移、负法向与二次反射', () => {
  assert.deepEqual(reflectVector([2, 3, 4], YZ), [-2, 3, 4])
  // origin 对向量没有意义；法向取反结果不变。
  assert.deepEqual(reflectVector([2, 3, 4], { origin: [9, 9, 9], normal: [-1, 0, 0] }), [-2, 3, 4])
  assert.deepEqual(reflectVector([5, 0, 0], YZ), [-5, 0, 0])
  assert.deepEqual(reflectVector(reflectVector([1, -2, 3], ZX), ZX), [1, -2, 3])
  assert.equal(reflectVector([1, 2, 3], { origin: [0, 0, 0], normal: [0, 0, 0] }), null)
})

test('镜像平面解析：CPlane 用 origin/normal，世界平面法向固定', () => {
  assert.deepEqual(resolveMirrorPlane('world-xy'), { origin: [0, 0, 0], normal: [0, 0, 1] })
  assert.deepEqual(resolveMirrorPlane('world-yz'), { origin: [0, 0, 0], normal: [1, 0, 0] })
  assert.deepEqual(resolveMirrorPlane('world-zx'), { origin: [0, 0, 0], normal: [0, 1, 0] })
  assert.deepEqual(
    resolveMirrorPlane('cplane', { origin: [1, 2, 3], normal: [0, 0, 4] }),
    { origin: [1, 2, 3], normal: [0, 0, 1] },
  )
  assert.equal(resolveMirrorPlane('unknown'), null)
  assert.equal(resolveMirrorPlane('cplane', { normal: [0, 0, 0] }), null)
  assert.equal(normalizeMirrorPlane(null), null)
})

test('矩形阵列：2×2 = 4 副本、顺序 X 最快、间距向量', () => {
  const built = rectangularArrayTransforms([2, 2, 1], [1, 2, 0])
  assert.equal(built.ok, true)
  assert.equal(built.count, 4)
  assert.deepEqual(
    built.transforms.map((op) => op.delta),
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 2, 0],
      [1, 2, 0],
    ],
  )
  const volume = rectangularArrayTransforms([2, 2, 2], [1, 1, 1])
  assert.equal(volume.count, 8)
  assert.equal(volume.transforms.length, 8)
  assert.deepEqual(volume.transforms.at(-1).delta, [1, 1, 1])
})

test('矩形阵列：数量/总数/间距上限与非法值零变换', () => {
  const cases = [
    rectangularArrayTransforms([51, 1, 1], [1, 1, 1]),
    rectangularArrayTransforms([0, 1, 1], [1, 1, 1]),
    rectangularArrayTransforms([2.5, 1, 1], [1, 1, 1]),
    rectangularArrayTransforms([10, 10, 10], [1, 1, 1]),
    rectangularArrayTransforms([2, 2, 1], [1, Number.NaN, 1]),
    rectangularArrayTransforms([2, 2], [1, 1, 1]),
  ]
  assert.equal(cases.length, 6)
  for (const built of cases) {
    assert.equal(built.ok, false)
    assert.equal(typeof built.message, 'string')
    assert.equal(built.transforms, undefined)
  }
  assert.match(cases[3].message, new RegExp(String(ARRAY_MAX_ITEMS)))
})

test('环形阵列：闭合整圈与开口扇的步长口径', () => {
  const closed = ringArrayTransforms(4, 360, [0, 0, 0], [0, 0, 2])
  assert.equal(closed.ok, true)
  assert.equal(closed.count, 4)
  assert.equal(closed.closed, true)
  assert.ok(approx(closed.stepDegrees, 90))
  assert.ok(approx(closed.transforms[0].angle, 0))
  assert.ok(approx(closed.transforms[1].angle, Math.PI / 2))
  assert.ok(approx(closed.transforms[2].angle, Math.PI))
  assert.ok(approx(closed.transforms[3].angle, (3 * Math.PI) / 2))
  // 轴被单位化，中心点被复制。
  assert.ok(approx(closed.transforms[1].axis[2], 1))

  const open = ringArrayTransforms(4, 180, [1, 2, 3], [0, 0, 1])
  assert.equal(open.closed, false)
  assert.ok(approx(open.stepDegrees, 60))
  assert.ok(approx(open.transforms[3].angle, Math.PI))
  assert.deepEqual(open.transforms[3].center, [1, 2, 3])

  const zero = ringArrayTransforms(3, 0, [0, 0, 0], [0, 1, 0])
  assert.equal(zero.ok, true)
  assert.equal(zero.transforms.length, 3)
  assert.ok(zero.transforms.every((op) => op.angle === 0))
})

test('环形阵列：数量/角度/轴非法值给可读原因', () => {
  const cases = [
    ringArrayTransforms(1, 360, [0, 0, 0], [0, 0, 1]),
    ringArrayTransforms(201, 360, [0, 0, 0], [0, 0, 1]),
    ringArrayTransforms(4.5, 360, [0, 0, 0], [0, 0, 1]),
    ringArrayTransforms(4, -1, [0, 0, 0], [0, 0, 1]),
    ringArrayTransforms(4, 361, [0, 0, 0], [0, 0, 1]),
    ringArrayTransforms(4, 360, [0, 0], [0, 0, 1]),
    ringArrayTransforms(4, 360, [0, 0, 0], [0, 0, 0]),
  ]
  assert.equal(cases.length, 7)
  for (const built of cases) {
    assert.equal(built.ok, false)
    assert.match(built.message, /环形阵列/)
    assert.equal(built.transforms, undefined)
  }
})

test('镜像复制：剪贴板重映射新 id、点坐标反射、源文档零改动', () => {
  const document = makeDocument(
    [
      point('pt-1', [1, 0, 0]),
      point('pt-2', [2, 1, 0]),
      point('pt-3', [5, 0, 0]),
      line('cv-1', 'pt-1', 'pt-2'),
      circle('cv-2', 'pt-3', [0, 0, 1], 1),
    ],
    { counters: { point: 3, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const before = JSON.stringify(document)
  const built = buildMirrorCopy(document, ['cv-1', 'cv-2'], YZ)
  assert.equal(built.ok, true, built.message)
  assert.deepEqual(built.expectedIds, ['pt-4', 'pt-5', 'pt-6', 'cv-3', 'cv-4'])
  assert.deepEqual(built.selectedCopyIds, ['cv-3', 'cv-4'])
  assert.equal(built.specs.length, 5)
  assert.deepEqual(specById(built, 'pt-4').point, [-1, 0, 0])
  assert.deepEqual(specById(built, 'pt-5').point, [-2, 1, 0])
  assert.deepEqual(specById(built, 'pt-6').point, [-5, 0, 0])
  const newLine = specById(built, 'cv-3')
  assert.equal(newLine.start, 'pt-4')
  assert.equal(newLine.end, 'pt-5')
  const newCircle = specById(built, 'cv-4')
  assert.equal(newCircle.center, 'pt-6')
  assert.deepEqual(newCircle.normal, [0, 0, 1])
  assert.equal(newCircle.radius, 1)
  // create 规格不接受 id/layerId，几何引用仍带新 id。
  assert.ok(built.specs.every((spec) => spec.id === undefined && spec.layerId === undefined))
  assert.equal(JSON.stringify(document), before)
})

test('镜像复制：椭圆反射后采样点仍落在新椭圆上', () => {
  const rotation = Math.PI / 6
  const document = makeDocument(
    [
      point('pt-1', [2, 0, 0]),
      ellipse('cv-1', 'pt-1', [0, 0, 1], 2, 1, rotation),
    ],
    { counters: { point: 1, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const source = document.objects[1]
  const built = buildMirrorCopy(document, ['cv-1'], YZ)
  assert.equal(built.ok, true, built.message)
  const copy = specById(built, 'cv-2')
  assert.equal(copy.center, 'pt-2')
  assert.deepEqual(specById(built, 'pt-2').point, [-2, 0, 0])
  assert.deepEqual(copy.normal, [0, 0, 1])
  for (const phi of [0, 0.4, 0.9, 2.2, 5.1]) {
    const original = ellipseSample(source, [2, 0, 0], phi)
    const reflected = reflectPoint(original, YZ)
    assert.equal(onEllipse(copy, [-2, 0, 0], reflected), true, `phi=${phi}`)
  }
})

test('镜像移动：点集 + 圆法向一条批量 patch', () => {
  const document = makeDocument([
    point('pt-1', [5, 0, 0]),
    circle('cv-1', 'pt-1', [0, 0, 1], 1),
  ])
  const built = buildMirrorPatches(document, ['cv-1'], YZ)
  assert.equal(built.ok, true, built.message)
  assert.deepEqual(built.pointIds, ['pt-1'])
  assert.deepEqual(built.patchedIds, ['pt-1', 'cv-1'])
  assert.equal(built.patches.length, 2)
  assert.deepEqual(built.patches[0], { id: 'pt-1', patch: { point: [-5, 0, 0] } })
  assert.deepEqual(built.patches[1], { id: 'cv-1', patch: { normal: [0, 0, 1] } })
})

test('镜像移动：修剪曲线的来源圆法向也随来源链反射', () => {
  const document = makeDocument([
    point('pt-1', [1, 0, 0]),
    circle('cv-1', 'pt-1', [0, 0, 1], 1),
    {
      kind: 'trimmed-curve',
      id: 'cv-2',
      layerId: 'ly-1',
      source: 'cv-1',
      start: 0,
      end: 0.5,
    },
  ])
  const built = buildMirrorPatches(document, ['cv-2'], XY)
  assert.equal(built.ok, true, built.message)
  assert.equal(built.selectedCount, 1)
  assert.deepEqual(built.pointIds, ['pt-1'])
  // 来源圆不在选择里，但它的法向必须一起反射，否则修剪曲线镜像后会错。
  assert.deepEqual(built.patchedIds, ['pt-1', 'cv-1'])
  const source = built.patches.find((entry) => entry.id === 'cv-1')
  assert.deepEqual(source.patch.normal, [0, 0, -1])
  assert.equal(built.patches.some((entry) => entry.id === 'cv-2'), false)
})

test('镜像移动：拉伸向量/旋转轴随平面反射', () => {
  const document = makeDocument([
    point('pt-1', [0, 0, 0]),
    point('pt-2', [1, 0, 0]),
    point('pt-3', [1, 1, 0]),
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
      axisOrigin: [1, 2, 3],
      axisDirection: [0, 0, 1],
      angle: 1,
    },
  ])
  const built = buildMirrorPatches(document, ['sf-1', 'sf-2'], XY)
  assert.equal(built.ok, true, built.message)
  const extrude = built.patches.find((entry) => entry.id === 'sf-1')
  assert.deepEqual(extrude.patch.vector, [0, 0, -2])
  const revolve = built.patches.find((entry) => entry.id === 'sf-2')
  assert.deepEqual(revolve.patch.axisOrigin, [1, 2, -3])
  assert.deepEqual(revolve.patch.axisDirection, [0, 0, -1])
})

test('镜像移动：网格顶点反射、法向取反', () => {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]
  const indices = [0, 1, 2, 1, 3, 2]
  const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]
  const document = makeDocument([meshDef('ms-1', positions, indices, normals)])
  const built = buildMirrorPatches(document, ['ms-1'], YZ)
  assert.equal(built.ok, true, built.message)
  const patch = built.patches.find((entry) => entry.id === 'ms-1').patch
  const decoded = decodeMeshGeometry({
    kind: 'mesh',
    id: 'ms-1',
    layerId: 'ly-1',
    positionsBase64: patch.positionsBase64,
    indicesBase64: patch.indicesBase64,
    normalsBase64: patch.normalsBase64,
  })
  assert.notEqual(decoded, null)
  for (let index = 0; index + 2 < decoded.positions.length; index += 3) {
    assert.ok(approx(decoded.positions[index], -(positions[index] ?? 0)))
    assert.ok(approx(decoded.positions[index + 1], positions[index + 1] ?? 0))
  }
  assert.ok(approx(decoded.normals[0], 0))
  assert.ok(approx(decoded.normals[2], -1))
})

test('镜像：未知 kind 给原因且零 patch、零写入', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      { kind: 'future-shape', id: 'xx-1', layerId: 'ly-1', anchor: 'pt-1' },
    ],
    { counters: { point: 1, curve: 0, surface: 0, mesh: 0, layer: 1 } },
  )
  const before = JSON.stringify(document)
  const moved = buildMirrorPatches(document, ['xx-1'], YZ)
  assert.equal(moved.ok, false)
  assert.match(moved.message, /future-shape/)
  assert.equal(JSON.stringify(document), before)
  const copied = buildMirrorCopy(document, ['xx-1'], YZ)
  assert.equal(copied.ok, false)
  assert.match(copied.message, /future-shape/)
  assert.equal(JSON.stringify(document), before)
})

test('阵列复制：2×2 逐份克隆，id 连续推进、点坐标按间距平移', () => {
  const document = makeDocument(
    [point('pt-1', [0, 0, 0]), point('pt-2', [2, 0, 0]), line('cv-1', 'pt-1', 'pt-2')],
    { counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const before = JSON.stringify(document)
  const transforms = rectangularArrayTransforms([2, 2, 1], [1, 1, 0])
  const built = buildArrayCopy(document, ['cv-1'], transforms.transforms)
  assert.equal(built.ok, true, built.message)
  assert.equal(built.copies, 4)
  assert.equal(built.specs.length, 12)
  assert.deepEqual(built.expectedIds, [
    'pt-3',
    'pt-4',
    'cv-2',
    'pt-5',
    'pt-6',
    'cv-3',
    'pt-7',
    'pt-8',
    'cv-4',
    'pt-9',
    'pt-10',
    'cv-5',
  ])
  assert.deepEqual(built.selectedCopyIds, ['cv-2', 'cv-3', 'cv-4', 'cv-5'])
  assert.deepEqual(specById(built, 'pt-3').point, [0, 0, 0])
  assert.deepEqual(specById(built, 'pt-4').point, [2, 0, 0])
  assert.deepEqual(specById(built, 'pt-5').point, [1, 0, 0])
  assert.deepEqual(specById(built, 'pt-7').point, [0, 1, 0])
  assert.deepEqual(specById(built, 'pt-9').point, [1, 1, 0])
  assert.equal(specById(built, 'cv-5').start, 'pt-9')
  assert.equal(specById(built, 'cv-5').end, 'pt-10')
  assert.equal(JSON.stringify(document), before)
})

test('阵列复制：环形 90° 旋转点坐标与椭圆主轴角', () => {
  const document = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      point('pt-2', [2, 0, 0]),
      line('cv-1', 'pt-1', 'pt-2'),
      point('pt-3', [1, 0, 0]),
      ellipse('cv-2', 'pt-3', [0, 0, 1], 2, 1, Math.PI / 6),
    ],
    { counters: { point: 3, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const ring = ringArrayTransforms(4, 360, [0, 0, 0], [0, 0, 1])
  const built = buildArrayCopy(document, ['cv-1', 'cv-2'], ring.transforms)
  assert.equal(built.ok, true, built.message)
  assert.equal(built.copies, 4)
  // 第 1 份 = 0°（与源重合），第 2 份 = 90°：线端点从 (2,0,0) 转到 (0,2,0)。
  assert.deepEqual(specById(built, 'pt-5').point, [2, 0, 0])
  assert.deepEqual(specById(built, 'pt-7').point, [0, 0, 0])
  assert.deepEqual(specById(built, 'pt-8').point, [0, 2, 0])
  // 90° 后椭圆法向不变、rotation 增加 π/2。
  const rotated = specById(built, 'cv-6')
  assert.deepEqual(rotated.normal, [0, 0, 1])
  assert.ok(approx(rotated.rotation, Math.PI / 6 + Math.PI / 2, 1e-9))
})

test('阵列复制：副本数上限、未知 kind 与非法选择零写入', () => {
  const document = makeDocument(
    [point('pt-1', [0, 0, 0]), point('pt-2', [1, 0, 0]), line('cv-1', 'pt-1', 'pt-2')],
    { counters: { point: 2, curve: 1, surface: 0, mesh: 0, layer: 1 } },
  )
  const before = JSON.stringify(document)
  const tooMany = buildArrayCopy(
    document,
    ['cv-1'],
    Array.from({ length: ARRAY_MAX_ITEMS + 1 }, () => ({ kind: 'move', delta: [0, 0, 0] })),
  )
  assert.equal(tooMany.ok, false)
  assert.match(tooMany.message, new RegExp(String(ARRAY_MAX_ITEMS)))
  const badTransform = buildArrayCopy(document, ['cv-1'], [{ kind: 'scale', factor: 2, center: [0, 0, 0] }])
  assert.equal(badTransform.ok, false)
  const noSelection = buildArrayCopy(document, [], [{ kind: 'move', delta: [0, 0, 0] }])
  assert.equal(noSelection.ok, false)
  const missing = buildArrayCopy(document, ['cv-404'], [{ kind: 'move', delta: [0, 0, 0] }])
  assert.equal(missing.ok, false)
  assert.equal(JSON.stringify(document), before)

  const unknownDocument = makeDocument(
    [
      point('pt-1', [0, 0, 0]),
      { kind: 'future-shape', id: 'xx-1', layerId: 'ly-1', anchor: 'pt-1' },
    ],
    { counters: { point: 1, curve: 0, surface: 0, mesh: 0, layer: 1 } },
  )
  const unknownBefore = JSON.stringify(unknownDocument)
  const unknown = buildArrayCopy(
    unknownDocument,
    ['xx-1'],
    [{ kind: 'move', delta: [0, 0, 0] }],
  )
  assert.equal(unknown.ok, false)
  assert.match(unknown.message, /future-shape/)
  assert.equal(JSON.stringify(unknownDocument), unknownBefore)
})


test('命令表：镜像/阵列 id、标题与 C1 变换选择元数据', () => {
  const state = {
    busy: false,
    loaded: true,
    document: makeDocument([point('pt-1', [0, 0, 0])]),
    selectedIds: [],
  }
  let mirrorCalls = 0
  let arrayCalls = 0
  const commands = createGeoMirrorArrayCommands({
    getState: () => state,
    notify: () => {},
    actions: {
      mirror: () => {
        mirrorCalls += 1
        return { ok: true }
      },
      array: () => {
        arrayCalls += 1
        return { ok: true }
      },
    },
  })
  assert.deepEqual(commands.map((command) => command.id), [
    MIRROR_ARRAY_COMMAND_IDS.mirror,
    MIRROR_ARRAY_COMMAND_IDS.array,
  ])
  assert.deepEqual(commands.map((command) => command.title), ['镜像…', '阵列…'])
  assert.ok(commands.every((command) => command.group === 'cad3d-edit'))
  // C1：可用性只看 loaded/busy；选择走 selection 元数据（与移动/旋转同一份）。
  assert.ok(commands.every((command) => command.enabled() === true))
  assert.equal(commands[0].disabledReason(), '')
  assert.equal(commands[0].selection.action, '镜像')
  assert.equal(commands[1].selection.action, '阵列')
  assert.equal(commands[0].selection.min, 1)
  assert.equal(typeof commands[0].selection.check, 'function')
  state.selectedIds = ['pt-1']
  assert.ok(commands.every((command) => command.enabled() === true))
  assert.equal(commands[0].disabledReason(), '')
  assert.equal(typeof commands[0].run, 'function')
  assert.equal(mirrorCalls + arrayCalls, 0)
})

test('v3 曲线自带坐标：镜像 patch 与阵列直接反射/变换曲线坐标', () => {
  const document = makeDocument(
    [
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [1, 0, 0], end: [2, 1, 0] },
      {
        kind: 'circle',
        id: 'cv-2',
        layerId: 'ly-1',
        center: [2, 0, 0],
        normal: [0, 0, 1],
        radius: 1,
      },
    ],
    { counters: { point: 0, curve: 2, surface: 0, mesh: 0, layer: 1 } },
  )
  const mirrored = buildMirrorPatches(document, ['cv-1'], YZ)
  assert.equal(mirrored.ok, true)
  assert.deepEqual(mirrored.pointIds, [])
  assert.deepEqual(mirrored.patches, [
    { id: 'cv-1', patch: { start: [-1, 0, 0], end: [-2, 1, 0] } },
  ])

  const copied = buildMirrorCopy(document, ['cv-2'], YZ)
  assert.equal(copied.ok, true)
  const circleCopy = copied.objects.find((object) => object.kind === 'circle')
  assert.ok(circleCopy !== undefined)
  assert.deepEqual(circleCopy.center, [-2, 0, 0])
  assert.deepEqual(circleCopy.normal, [0, 0, 1])

  const arrayed = buildArrayCopy(document, ['cv-1'], [{ kind: 'move', delta: [10, 0, 0] }])
  assert.equal(arrayed.ok, true)
  const lineCopy = arrayed.objects.find((object) => object.kind === 'line')
  assert.ok(lineCopy !== undefined)
  assert.deepEqual(lineCopy.start, [11, 0, 0])
  assert.deepEqual(lineCopy.end, [12, 1, 0])
})

test('v4 曲面镜像：移动模式反射引用曲线坐标，复制模式带曲线一起镜像', () => {
  const document = makeDocument(
    [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        points: [[1, 0, 0], [4, 0, 0], [4, 2, 0], [1, 2, 0]],
        closed: true,
      },
      { kind: 'extrude-surface', id: 'sf-1', layerId: 'ly-1', profile: 'cv-1', vector: [0, 0, 2] },
    ],
    { counters: { point: 0, curve: 1, surface: 1, mesh: 0, layer: 1 } },
  )
  const plane = { origin: [0, 0, 0], normal: [1, 0, 0] }
  const mirrored = buildMirrorPatches(document, ['sf-1'], plane)
  assert.equal(mirrored.ok, true)
  assert.deepEqual(mirrored.patches, [
    {
      id: 'cv-1',
      patch: { points: [[-1, 0, 0], [-4, 0, 0], [-4, 2, 0], [-1, 2, 0]] },
    },
    // 拉伸向量按镜像平面反射（X 分量为 0，值不变但仍是“自身字段”补丁）。
    { id: 'sf-1', patch: { vector: [0, 0, 2] } },
  ])
  const copied = buildMirrorCopy(document, ['sf-1'], plane)
  assert.equal(copied.ok, true)
  if (!copied.ok) return
  assert.deepEqual(copied.expectedIds, ['cv-2', 'sf-2'])
  assert.deepEqual(copied.specs[0].points, [
    [-1, 0, 0],
    [-4, 0, 0],
    [-4, 2, 0],
    [-1, 2, 0],
  ])
  assert.deepEqual(copied.specs[1], {
    kind: 'extrude-surface',
    profile: 'cv-2',
    vector: [0, 0, 2],
  })
})
