/**
 * 块 UI（P241）纯逻辑测试：展开/嵌套/选择/属性/浏览器行/会话炸开/变换。
 *
 * 不加载 three / DOM：这些函数是视口、左栏、属性面板和命令共用的数据源，
 * 数字必须与服务端 `bio-geo` 的块变换口径一致（p_world = insert + Rz·(scale⊙p)）。
 */

import { normalizeLegacyObjects } from './curve-fixtures.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blockDefinitionInstanceCount,
  blockDefinitionsIn,
  blockInstanceBounds,
  blockInstancesIn,
  buildDrawData,
  collectBounds,
  describeObject,
  expandBlockInstanceGeometry,
  findBlockDefinition,
  objectCenter,
  objectOutline,
  selectionSummary,
} from '../geo-model.js'
import {
  blockDefinitionRows,
  blockInstanceRows,
} from '../geo-browser-model.js'
import {
  blockCreateReason,
  blockEditReason,
  blockExplodeReason,
  blockInsertReason,
} from '../geo-block-commands.js'
import { buildTransformPatches } from '../geo-transform.js'
import { createGeoSession } from '../geo-session.js'

const LAYER = { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }

function documentWith(objects, counters = {}) {
  return {
    format: 'bio-arch',
    version: 4,
    units: 'm',
    tolerance: 1e-6,
    layers: [LAYER],
    currentLayerId: LAYER.id,
    counters: {
      point: 0,
      curve: 2,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 2,
      layer: 1,
      ...counters,
    },
    objects,
  }
}

/** blk-1：局部线 (0,0,0)→(2,0,0)；bin-2：插入 (10,0,0)、90°、×2。 */
function flatDocument() {
  return documentWith([
    {
      kind: 'block-definition',
      id: 'blk-1',
      layerId: 'ly-1',
      name: '窗',
      objects: normalizeLegacyObjects([{ kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [2, 0, 0] }]),
    },
    {
      kind: 'block-instance',
      id: 'bin-2',
      layerId: 'ly-1',
      definitionId: 'blk-1',
      insert: [10, 0, 0],
      rotation: Math.PI / 2,
      scale: [2, 2, 2],
      userStrings: { role: 'instance', room: 'A101' },
      userData: [{ pluginId: '11111111-1111-1111-1111-111111111111' }],
    },
  ])
}

/** 嵌套：blk-3 内含 bin-2（引用 blk-1）；bin-4 以 ×2 插入 (0,5,0)。 */
function nestedDocument() {
  const document = flatDocument()
  document.objects = [
    document.objects[0],
    {
      kind: 'block-definition',
      id: 'blk-3',
      layerId: 'ly-1',
      name: '窗组',
      objects: normalizeLegacyObjects([
        {
          kind: 'block-instance',
          id: 'bin-2',
          layerId: 'ly-1',
          definitionId: 'blk-1',
          insert: [1, 0, 0],
          rotation: 0,
          scale: [1, 1, 1],
        },
      ]),
    },
    {
      kind: 'block-instance',
      id: 'bin-4',
      layerId: 'ly-1',
      definitionId: 'blk-3',
      insert: [0, 5, 0],
      rotation: 0,
      scale: [1, 2, 1],
    },
  ]
  document.counters.block = 4
  return document
}

function close(actual, expected, label) {
  assert.ok(actual !== undefined && actual !== null, `${label} 缺失`)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) < 1e-9,
      `${label} 分量 ${index}：期望 ${expected[index]}，实际 ${actual[index]}`,
    )
  }
}

test('块定义/实例列表：只读派生、实例计数、定义名称', () => {
  const document = flatDocument()
  assert.deepEqual(
    blockDefinitionsIn(document).map((definition) => definition.id),
    ['blk-1'],
  )
  assert.deepEqual(
    blockInstancesIn(document).map((instance) => instance.id),
    ['bin-2'],
  )
  assert.equal(findBlockDefinition(document, 'blk-1')?.name, '窗')
  assert.equal(findBlockDefinition(document, 'bin-2'), undefined)
  assert.equal(blockDefinitionInstanceCount(document, 'blk-1'), 1)

  assert.deepEqual(blockDefinitionRows(document), [
    {
      id: 'blk-1',
      name: '窗',
      label: '窗',
      objectCount: 1,
      instanceCount: 1,
      nested: false,
      layerId: 'ly-1',
    },
  ])
  const [instance] = blockInstanceRows(document)
  assert.equal(instance.id, 'bin-2')
  assert.equal(instance.definitionId, 'blk-1')
  assert.equal(instance.definitionName, '窗')
  assert.equal(instance.label, '窗 · bin-2')
  close(instance.insert, [10, 0, 0], '实例插入点')
  assert.equal(instance.rotation, Math.PI / 2)
  close(instance.scale, [2, 2, 2], '实例缩放')
})

test('展开实例：insert/Rz/scale 作用在局部几何；定义本身不进绘制数据', () => {
  const document = flatDocument()
  const data = buildDrawData(document)
  assert.deepEqual(data.curves, [], '定义内部几何不直接出现在数据层')
  assert.equal(data.blocks.length, 1)
  const block = data.blocks[0]
  assert.equal(block.id, 'bin-2')
  assert.equal(block.definitionId, 'blk-1')
  assert.equal(block.definitionName, '窗')
  assert.equal(block.primitives.length, 1)
  const primitive = block.primitives[0]
  assert.equal(primitive.kind, 'nurbs-curve')
  close(primitive.segments[0], [10, 0, 0], '展开起点')
  close(primitive.segments[1], [10, 4, 0], '展开终点')
  assert.equal(primitive.length, 4)

  const expanded = expandBlockInstanceGeometry(document, document.objects[1])
  assert.equal(expanded.ok, true)
  assert.deepEqual(expanded.warnings, [])
  const bounds = blockInstanceBounds(document, document.objects[1])
  close(bounds.min, [10, 0, 0], '实例包围盒 min')
  close(bounds.max, [10, 4, 0], '实例包围盒 max')
})

test('嵌套实例：逐层套用变换，非等比外层也不失真', () => {
  const document = nestedDocument()
  const outer = document.objects.find((object) => object.id === 'bin-4')
  const expanded = expandBlockInstanceGeometry(document, outer)
  assert.equal(expanded.ok, true)
  assert.equal(expanded.primitives.length, 1)
  const primitive = expanded.primitives[0]
  // 局部 (0,0,0) → 内层 +x1 → (1,0,0) → 外层 ×y2 +y5 → (1,5,0)
  // 局部 (2,0,0) → 内层 +x1 → (3,0,0) → 外层 ×y2 +y5 → (3,5,0)
  close(primitive.segments[0], [1, 5, 0], '嵌套起点')
  close(primitive.segments[1], [3, 5, 0], '嵌套终点')
  const bounds = blockInstanceBounds(document, outer)
  close(bounds.min, [1, 5, 0], '嵌套包围盒 min')
  close(bounds.max, [3, 5, 0], '嵌套包围盒 max')
  assert.equal(describeObject(document, 'bin-4').nestingDepth, 2, '嵌套实例深度 2')
  assert.equal(describeObject(document, 'blk-3').nestingDepth, 1, '嵌套定义向下 1 层')

  // 外层的非等比 y 缩放在 90° 内层旋转下会剪切；逐层变换必须仍得到精确端点。
  document.objects.find((object) => object.id === 'blk-3').objects[0].rotation = Math.PI / 2
  const rotated = expandBlockInstanceGeometry(document, outer)
  close(rotated.primitives[0].segments[0], [1, 5, 0], '嵌套旋转起点')
  close(rotated.primitives[0].segments[1], [1, 9, 0], '嵌套旋转终点')
})

test('选择/包围盒/中心/属性：整块作为一个选择单元', () => {
  const document = flatDocument()
  const instance = document.objects[1]
  const outline = objectOutline(document, instance)
  assert.equal(outline.closed, false)
  assert.equal(outline.points.length, 2)
  close(outline.points[0], [10, 0, 0], '轮廓起点')
  close(outline.points[1], [10, 4, 0], '轮廓终点')

  const bounds = collectBounds(document)
  close(bounds.min, [10, 0, 0], '可见包围盒 min')
  close(bounds.max, [10, 4, 0], '可见包围盒 max')
  close(objectCenter(document, 'bin-2'), [10, 2, 0], '对象中心')

  const summary = describeObject(document, 'bin-2')
  assert.equal(summary.kind, 'block-instance')
  assert.equal(summary.kindLabel, '块实例')
  assert.equal(summary.blockName, '窗')
  assert.equal(summary.definitionId, 'blk-1')
  assert.equal(summary.definitionObjectCount, 1)
  assert.equal(summary.primitiveCount, 1)
  close(summary.insert, [10, 0, 0], '属性插入点')
  assert.equal(summary.rotation, Math.PI / 2)
  close(summary.scale, [2, 2, 2], '属性缩放')
  assert.equal(summary.nestingDepth, 1, '平块实例深度 1')
  assert.deepEqual(summary.userStrings, { role: 'instance', room: 'A101' })
  assert.equal(summary.userStringCount, 2)
  assert.equal(summary.userData.length, 1)
  assert.equal(summary.userDataCount, 1)

  const definitionSummary = describeObject(document, 'blk-1')
  assert.equal(definitionSummary.kindLabel, '块定义')
  assert.equal(definitionSummary.blockName, '窗')
  assert.equal(definitionSummary.instanceCount, 1)
  assert.equal(definitionSummary.definitionObjectCount, 1)
  assert.equal(definitionSummary.nestingDepth, 0, '平块定义深度 0')

  const selection = selectionSummary(document, ['bin-2'])
  assert.equal(selection.count, 1)
  assert.equal(selection.text, '1 块实例')
  assert.deepEqual(selection.parts, [{ kind: 'block-instance', label: '块实例', count: 1 }])
})

test('坏文档：缺定义/成环返回原因与 warning，不抛异常', () => {
  const missing = documentWith([
    {
      kind: 'block-instance',
      id: 'bin-2',
      layerId: 'ly-1',
      definitionId: 'blk-9',
      insert: [0, 0, 0],
    },
  ])
  const expanded = expandBlockInstanceGeometry(missing, missing.objects[0])
  assert.equal(expanded.ok, false)
  assert.match(expanded.reason, /blk-9/)
  assert.equal(blockInstanceBounds(missing, missing.objects[0]), null)
  assert.equal(objectOutline(missing, missing.objects[0]), null)

  const cyclic = documentWith([
    {
      kind: 'block-definition',
      id: 'blk-1',
      layerId: 'ly-1',
      name: 'A',
      objects: normalizeLegacyObjects([
        {
          kind: 'block-instance',
          id: 'bin-2',
          layerId: 'ly-1',
          definitionId: 'blk-1',
          insert: [0, 0, 0],
        },
      ]),
    },
    {
      kind: 'block-instance',
      id: 'bin-3',
      layerId: 'ly-1',
      definitionId: 'blk-1',
      insert: [0, 0, 0],
    },
  ])
  const cycle = expandBlockInstanceGeometry(cyclic, cyclic.objects[1])
  assert.equal(cycle.ok, true)
  assert.deepEqual(cycle.primitives, [])
  assert.ok(cycle.warnings.some((warning) => warning.includes('成环')))

  // 手改文档把 objects 写成 null：UI 不崩，按空定义处理并保留实例行。
  const broken = documentWith([
    {
      kind: 'block-definition',
      id: 'blk-1',
      layerId: 'ly-1',
      name: '坏定义',
      objects: null,
    },
    {
      kind: 'block-instance',
      id: 'bin-2',
      layerId: 'ly-1',
      definitionId: 'blk-1',
      insert: [0, 0, 0],
    },
  ])
  const empty = expandBlockInstanceGeometry(broken, broken.objects[1])
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.primitives, [])
  assert.equal(buildDrawData(broken).blocks.length, 1)
  assert.equal(blockDefinitionRows(broken)[0].objectCount, 0)
})

test('变换：移动/绕 Z 旋转/等比缩放只改实例 insert/rotation/scale', () => {
  const document = flatDocument()
  const moved = buildTransformPatches(document, ['bin-2'], {
    kind: 'move',
    delta: [1, 2, 3],
  })
  assert.equal(moved.ok, true)
  close(moved.patches[0].patch.insert, [11, 2, 3], '移动后插入点')
  assert.equal(moved.patches[0].id, 'bin-2')

  const rotated = buildTransformPatches(document, ['bin-2'], {
    kind: 'rotate',
    angle: Math.PI / 2,
    axis: [0, 0, 1],
    center: [0, 0, 0],
  })
  assert.equal(rotated.ok, true)
  close(rotated.patches[0].patch.insert, [0, 10, 0], '旋转后插入点')
  assert.ok(Math.abs(rotated.patches[0].patch.rotation - Math.PI) < 1e-9)

  const scaled = buildTransformPatches(document, ['bin-2'], {
    kind: 'scale',
    factor: 2,
    center: [0, 0, 0],
  })
  assert.equal(scaled.ok, true)
  close(scaled.patches[0].patch.insert, [20, 0, 0], '缩放后插入点')
  close(scaled.patches[0].patch.scale, [4, 4, 4], '缩放后 scale')

  const tilted = buildTransformPatches(document, ['bin-2'], {
    kind: 'rotate',
    angle: 0.2,
    axis: [1, 0, 0],
    center: [0, 0, 0],
  })
  assert.equal(tilted.ok, false)
  assert.match(tilted.message, /世界 Z 轴/)
})

test('命令启用判据：创建/插入/炸开/变换各有可操作原因', () => {
  const document = flatDocument()
  const base = {
    loaded: true,
    busy: false,
    document,
    selectedIds: ['bin-2'],
  }
  assert.equal(blockCreateReason({ ...base, selectedIds: [] }), '先选择要做成块的对象。')
  assert.match(
    blockCreateReason({ ...base, selectedIds: ['blk-1'] }),
    /块定义不能直接再做成块/,
  )
  assert.equal(blockCreateReason(base), null)
  assert.equal(blockInsertReason(base), null)
  assert.equal(
    blockInsertReason({ ...base, document: documentWith([]) }),
    '文档里还没有块定义；先用「创建块…」建立一个。',
  )
  assert.equal(blockExplodeReason(base), null)
  assert.match(blockExplodeReason({ ...base, selectedIds: [] }), /恰好选中一个块实例/)
  assert.match(blockExplodeReason({ ...base, selectedIds: ['blk-1'] }), /不是块实例/)
  assert.equal(blockEditReason(base), null)
  assert.match(blockExplodeReason({ ...base, busy: true }), /正在执行/)
})

test('会话炸开：POST /api/geo/block/explode、文档整体替换、选择切到新对象', async () => {
  const document = flatDocument()
  const explodedDocument = documentWith([
    document.objects[0],
    { kind: 'line', id: 'cv-2', layerId: 'ly-1', start: [10, 0, 0], end: [10, 4, 0] },
  ])
  const calls = []
  const fetchImpl = async (path, init) => {
    calls.push({ path, init })
    if (path === '/api/geo/state') {
      return new Response(JSON.stringify({ ok: true, document, history: { canUndo: false, canRedo: false, depth: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (path === '/api/geo/block/explode') {
      return new Response(
        JSON.stringify({
          ok: true,
          created: ['cv-2'],
          deleted: 'bin-2',
          warnings: [],
          document: explodedDocument,
          history: { canUndo: true, canRedo: false, depth: 1, undoLabel: '炸开块实例' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ ok: false, error: { code: 'geo-not-found', message: '未找到' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  }
  const session = createGeoSession({ fetchImpl })
  assert.equal((await session.load()).ok, true)
  const result = await session.explodeBlock('bin-2')
  assert.equal(result.ok, true)
  assert.deepEqual(result.created, ['cv-2'])
  assert.equal(result.deleted, 'bin-2')
  assert.deepEqual(result.warnings, [])
  assert.equal(session.getState().document.objects.some((object) => object.id === 'bin-2'), false)
  assert.deepEqual(session.getSelectedIds(), ['cv-2'])
  const call = calls.find((entry) => entry.path === '/api/geo/block/explode')
  assert.equal(JSON.parse(call.init.body).id, 'bin-2')
})

test('会话炸开失败：透出服务端原文，文档与选择不变', async () => {
  const document = flatDocument()
  const fetchImpl = async (path) => {
    if (path === '/api/geo/state') {
      return new Response(JSON.stringify({ ok: true, document, history: { canUndo: false, canRedo: false, depth: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(
      JSON.stringify({
        ok: false,
        error: { code: 'geo-block-explode-failed', message: '非等比缩放不能炸开' },
      }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    )
  }
  const session = createGeoSession({ fetchImpl })
  await session.load()
  session.select('bin-2')
  const before = session.getState().document
  const result = await session.explodeBlock('bin-2')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'geo-block-explode-failed')
  assert.equal(result.message, '非等比缩放不能炸开')
  assert.equal(session.getState().document, before)
  assert.deepEqual(session.getSelectedIds(), ['bin-2'])
})
