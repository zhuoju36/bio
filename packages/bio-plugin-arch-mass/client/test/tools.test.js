/**
 * `arch_mass.*` 六条 AI 工具测试（ADR-0066 M2 §3）。
 *
 * 钉住：名字/命名空间/impact/参数表与**口径描述**（mm、Z-up、切片/法向分类、
 * 体形系数=外表面积/体积、未闭合失败）；`set_levels` / `assign_building` /
 * `set_wwr` 写回后返回保存的 spec；`compute_floor_areas` 用 M0 切片；
 * 无层表/无网格/非闭合 → 可读 `{ok:false,error}`，**不抛异常**。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ARCH_MASS_TOOL_NAMES, createArchMassClientTools } from '../tools.js'
import { boxMesh } from './mesh-fixtures.js'

function emptyGrids() {
  return { x: { values: [] }, y: { values: [] }, labels: {} }
}

function defaultLevels() {
  return {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
    ],
  }
}

function emptyDocument() {
  return { version: 1, levels: defaultLevels(), buildings: {}, grids: emptyGrids() }
}

/** 假 document store：内存文档 + 写计数（工具只调 get/readDocStore/set*）。 */
function createFakeStore(initial = null) {
  let document = initial
  const writes = []
  const base = () => (document === null ? emptyDocument() : document)
  return {
    writes,
    get() {
      return document
    },
    async readDocStore() {
      return { ok: true, value: document }
    },
    async setLevels(levels) {
      writes.push({ kind: 'levels', levels })
      const current = base()
      document = { ...current, levels }
      return { ok: true, value: document }
    },
    async setBuilding(bodyId, spec) {
      writes.push({ kind: 'building', bodyId, spec })
      const current = base()
      document = { ...current, buildings: { ...current.buildings, [bodyId]: spec } }
      return { ok: true, value: document }
    },
  }
}

/** 假视口：固定网格快照（mm，Z-up）。 */
function createFakeViewport(mesh = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })) {
  return {
    sceneMesh() {
      return {
        revision: 1,
        lengthUnit: 'mm',
        meshes: [{ bodyId: 'body-1', positions: mesh.positions, indices: mesh.indices }],
      }
    },
  }
}

function toolsFor({ document = emptyDocument(), mesh, viewport } = {}) {
  const store = createFakeStore(document)
  const tools = createArchMassClientTools({
    store,
    viewport: viewport === undefined ? createFakeViewport(mesh) : viewport,
  })
  return {
    store,
    tools,
    byName: Object.fromEntries(tools.map((tool) => [tool.name, tool])),
    call: (name, args) => tools.find((tool) => tool.name === name).handler(args ?? {}),
  }
}

function openBox() {
  const box = boxMesh({ x0: 0, y0: 0, z0: 0, x1: 10000, y1: 10000, z1: 6000 })
  return {
    positions: box.positions,
    indices: box.indices.subarray(0, box.indices.length - 6),
  }
}

test('六条工具：名字/命名空间/impact/参数表与口径描述', () => {
  const { tools, byName } = toolsFor()
  assert.equal(tools.length, 6)
  assert.deepEqual(Object.values(ARCH_MASS_TOOL_NAMES), [
    'arch_mass.get_context',
    'arch_mass.set_levels',
    'arch_mass.assign_building',
    'arch_mass.compute_floor_areas',
    'arch_mass.shape_coefficient',
    'arch_mass.set_wwr',
  ])
  assert.deepEqual(
    tools.map((tool) => tool.impact),
    ['read', 'reversible', 'reversible', 'read', 'read', 'reversible'],
  )
  for (const tool of tools) {
    assert.equal(tool.namespace, 'arch_mass')
    assert.equal(typeof tool.handler, 'function')
    assert.ok(tool.description.length > 50)
  }
  assert.deepEqual(Object.keys(byName['arch_mass.set_levels'].parameters), ['levels'])
  assert.deepEqual(Object.keys(byName['arch_mass.assign_building'].parameters), [
    'bodyId',
    'useType',
    'counted',
    'grossFactor',
    'wwr',
    'enableLevels',
    'wwrByOrientation',
  ])
  assert.deepEqual(Object.keys(byName['arch_mass.compute_floor_areas'].parameters), ['bodyId'])
  assert.deepEqual(Object.keys(byName['arch_mass.shape_coefficient'].parameters), ['bodyId'])
  assert.deepEqual(Object.keys(byName['arch_mass.set_wwr'].parameters), [
    'bodyId',
    'orientation',
    'wwr',
    'from',
    'to',
  ])
  // 口径必须写给模型看。
  const all = tools.map((tool) => tool.description).join('\n')
  assert.match(all, /mm/)
  assert.match(all, /Z 向上/)
  assert.match(all, /法向与朝向夹角 < 45°/)
  assert.match(all, /外表面积 \/ 体积/)
  assert.match(byName['arch_mass.shape_coefficient'].description, /未闭合/)
})

test('get_context：没有文档 present:false；有文档给层表/单体/轴网/已标注数', async () => {
  const empty = toolsFor({ document: null })
  const emptyResult = await empty.call('arch_mass.get_context', {})
  assert.equal(emptyResult.ok, true)
  assert.equal(emptyResult.value.present, false)
  assert.equal(emptyResult.value.annotatedBodyCount, 0)
  assert.deepEqual(emptyResult.value.levels, { count: 0, levels: [] })

  const harness = toolsFor()
  await harness.call('arch_mass.assign_building', { bodyId: 'body-1', useType: '住宅' })
  const result = await harness.call('arch_mass.get_context', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.present, true)
  assert.equal(result.value.levels.count, 2)
  assert.equal(result.value.levels.levels[1].top, 6000)
  assert.equal(result.value.annotatedBodyCount, 1)
  assert.equal(result.value.buildings[0].useType, '住宅')
  assert.equal(result.value.scene.bodyCount, 1)
  assert.equal(result.value.units.length, 'mm')
})

test('set_levels：省略 id/name 自动补；非法层表整条拒绝、不写', async () => {
  const harness = toolsFor({ document: null })
  const saved = await harness.call('arch_mass.set_levels', {
    levels: [
      { elevation: 0, height: 3000 },
      { elevation: 3000, height: 3600 },
    ],
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(
    saved.value.levels.levels.map((level) => `${level.id}/${level.name}`),
    ['L1/1F', 'L2/2F'],
  )
  assert.equal(saved.value.undoCount, 1)
  assert.equal(harness.store.writes.length, 1)

  const invalid = await harness.call('arch_mass.set_levels', {
    levels: [{ elevation: 0, height: 0 }],
  })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /height|层高/)
  assert.equal(harness.store.writes.length, 1, '非法层表不得写入')
})

test('assign_building：只覆盖传入字段，返回保存的完整 spec；坏值拒绝', async () => {
  const harness = toolsFor()
  const first = await harness.call('arch_mass.assign_building', {
    bodyId: 'body-1',
    useType: '办公',
    counted: false,
    grossFactor: 0.9,
    wwr: 0.35,
  })
  assert.equal(first.ok, true)
  assert.equal(first.value.useType, '办公')
  assert.equal(first.value.counted, false)
  assert.equal(first.value.grossFactor, 0.9)
  assert.equal(first.value.wwr, 0.35)
  assert.equal(first.value.enableLevels, true)
  assert.equal(first.value.undoCount, 1)

  const second = await harness.call('arch_mass.assign_building', {
    bodyId: 'body-1',
    wwrByOrientation: { north: 0.2, south: 0.5 },
    enableLevels: false,
  })
  assert.equal(second.ok, true)
  assert.equal(second.value.useType, '办公', '未传的字段保留')
  assert.equal(second.value.wwr, 0.35)
  assert.deepEqual(second.value.wwrByOrientation, { north: 0.2, south: 0.5 })
  assert.equal(second.value.enableLevels, false)

  const before = harness.store.writes.length
  const badWwr = await harness.call('arch_mass.assign_building', {
    bodyId: 'body-1',
    wwr: 2,
  })
  assert.equal(badWwr.ok, false)
  assert.match(badWwr.error, /wwr/)
  const badOrientation = await harness.call('arch_mass.assign_building', {
    bodyId: 'body-1',
    wwrByOrientation: { north: 0.3, southeast: 0.2 },
  })
  assert.equal(badOrientation.ok, false)
  assert.equal(harness.store.writes.length, before, '坏值不得写入')

  const noFields = await harness.call('arch_mass.assign_building', { bodyId: 'body-1' })
  assert.equal(noFields.ok, false)
})

test('compute_floor_areas：两层盒体 → 100 / 100 m²，总 200 m²（层中切片）', async () => {
  const document = emptyDocument()
  document.buildings['body-1'] = { version: 1, useType: '住宅', enableLevels: true }
  const harness = toolsFor({ document })
  const result = await harness.call('arch_mass.compute_floor_areas', { bodyId: 'body-1' })
  assert.equal(result.ok, true)
  assert.equal(result.value.bodyId, 'body-1')
  assert.equal(result.value.method, 'sliced')
  assert.equal(result.value.levelCount, 2)
  assert.equal(result.value.failedLevelCount, 0)
  assert.deepEqual(
    result.value.levels.map((level) => level.areaM2),
    [100, 100],
  )
  assert.equal(result.value.totalAreaM2, 200)
})

test('compute_floor_areas：无层表 / 无网格 / enableLevels:false / 找不到 body → ok:false 不抛', async () => {
  const noLevels = toolsFor({
    document: { version: 1, levels: { version: 1, levels: [] }, buildings: {}, grids: emptyGrids() },
  })
  const resultNoLevels = await noLevels.call('arch_mass.compute_floor_areas', { bodyId: 'body-1' })
  assert.equal(resultNoLevels.ok, false)
  assert.match(resultNoLevels.error, /标高表/)

  const noViewport = toolsFor({ viewport: null })
  const resultNoMesh = await noViewport.call('arch_mass.compute_floor_areas', { bodyId: 'body-1' })
  assert.equal(resultNoMesh.ok, false)
  assert.match(resultNoMesh.error, /视口/)

  const disabledDocument = emptyDocument()
  disabledDocument.buildings['body-1'] = { version: 1, enableLevels: false }
  const disabled = toolsFor({ document: disabledDocument })
  const resultDisabled = await disabled.call('arch_mass.compute_floor_areas', { bodyId: 'body-1' })
  assert.equal(resultDisabled.ok, false)
  assert.match(resultDisabled.error, /enableLevels/)

  const annotated = emptyDocument()
  annotated.buildings['body-1'] = { version: 1 }
  const missing = toolsFor({ document: annotated })
  const resultMissing = await missing.call('arch_mass.compute_floor_areas', { bodyId: 'body-9' })
  assert.equal(resultMissing.ok, false)
  assert.match(resultMissing.error, /body-9/)
})

test('compute_floor_areas：不给 bodyId 时算全部已标注体块；没有标注时失败', async () => {
  const document = emptyDocument()
  document.buildings['body-1'] = { version: 1, useType: '住宅' }
  const harness = toolsFor({ document })
  const result = await harness.call('arch_mass.compute_floor_areas', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.bodyCount, 1)
  assert.equal(result.value.bodies[0].totalAreaM2, 200)

  const unannotated = toolsFor({ document: emptyDocument() })
  const empty = await unannotated.call('arch_mass.compute_floor_areas', {})
  assert.equal(empty.ok, false)
  assert.match(empty.error, /已标注体块/)
})

test('shape_coefficient：立方体 440/600；非闭合体块单查失败、批量逐条标原因', async () => {
  const harness = toolsFor()
  const result = await harness.call('arch_mass.shape_coefficient', { bodyId: 'body-1' })
  assert.equal(result.ok, true)
  assert.ok(Math.abs(result.value.surfaceAreaM2 - 440) < 1e-9)
  assert.ok(Math.abs(result.value.volumeM3 - 600) < 1e-9)
  assert.ok(Math.abs(result.value.coefficient - 440 / 600) < 1e-6, '系数保留 6 位小数')
  assert.equal(result.value.units.coefficient, '1/m')

  const open = toolsFor({ mesh: openBox() })
  const failed = await open.call('arch_mass.shape_coefficient', { bodyId: 'body-1' })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /未闭合/)

  const batch = await open.call('arch_mass.shape_coefficient', {})
  assert.equal(batch.ok, true)
  assert.equal(batch.value.failedCount, 1)
  assert.equal(batch.value.bodies[0].ok, false)
  assert.match(batch.value.bodies[0].error, /未闭合/)
})

test('set_wwr：整栋 / 按朝向 / 立面分段（同段可改）；越界与重叠拒绝', async () => {
  const harness = toolsFor()
  const whole = await harness.call('arch_mass.set_wwr', { bodyId: 'body-1', wwr: 0.4 })
  assert.equal(whole.ok, true)
  assert.equal(whole.value.wwr, 0.4)
  assert.equal(whole.value.undoCount, 1)

  const orientation = await harness.call('arch_mass.set_wwr', {
    bodyId: 'body-1',
    orientation: 'south',
    wwr: 0.5,
  })
  assert.equal(orientation.ok, true)
  assert.deepEqual(orientation.value.wwrByOrientation, { south: 0.5 })

  const segment = await harness.call('arch_mass.set_wwr', {
    bodyId: 'body-1',
    orientation: 'south',
    from: 0,
    to: 3000,
    wwr: 0.45,
  })
  assert.equal(segment.ok, true)
  assert.equal(segment.value.facades.length, 1)
  assert.equal(segment.value.facades[0].orientation, 'S')
  assert.equal(segment.value.facades[0].from, 0)
  assert.equal(segment.value.facades[0].to, 3000)
  assert.equal(segment.value.facades[0].wwr, 0.45)

  // 同一区间再写 = 改窗墙比，不新增段。
  const updated = await harness.call('arch_mass.set_wwr', {
    bodyId: 'body-1',
    orientation: 'south',
    from: 0,
    to: 3000,
    wwr: 0.55,
  })
  assert.equal(updated.ok, true)
  assert.equal(updated.value.facades.length, 1)
  assert.equal(updated.value.facades[0].wwr, 0.55)

  // 重叠区间拒绝（不静默合并）。
  const overlap = await harness.call('arch_mass.set_wwr', {
    bodyId: 'body-1',
    orientation: 'south',
    from: 2000,
    to: 5000,
    wwr: 0.4,
  })
  assert.equal(overlap.ok, false)
  assert.match(overlap.error, /重叠/)

  // 越界 / from>=to / from 无 orientation 拒绝。
  for (const args of [
    { bodyId: 'body-1', wwr: 1.5 },
    { bodyId: 'body-1', wwr: -0.1 },
    { bodyId: 'body-1', orientation: 'south', from: 3000, to: 3000, wwr: 0.4 },
    { bodyId: 'body-1', from: 0, to: 3000, wwr: 0.4 },
    { bodyId: 'body-1', orientation: 'up', wwr: 0.4 },
  ]) {
    const rejected = await harness.call('arch_mass.set_wwr', args)
    assert.equal(rejected.ok, false, `应拒绝：${JSON.stringify(args)}`)
  }
})
