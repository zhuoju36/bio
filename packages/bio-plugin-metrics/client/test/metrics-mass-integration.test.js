/**
 * 指标插件 ↔ 体块插件联调测试（ADR-0066 M2 + ADR-0067 联调）。
 *
 * 用**假 `arch-mass.context.v1`** 服务，钉住三条硬口径：
 *
 *  1. 服务 + `getFloorAreas()` 有正面积层 → 指标用**逐层面积之和**（方法
 *     `sliced`、`methods.exact:true`、面积来源 `arch-mass`），不再是
 *     `height / 参考层高 × 基底` 的 200 m² 估算；
 *  2. 没有服务 / `getFloorAreas()` 返回 `null` → **回退** AABB 估算
 *     （`estimated`、`exact:false`），并给出可读原因；
 *  3. `enableLevels:false`（用户明确不切片）→ 同样回退，不用别人算好的面积。
 *
 * 同一模型：10 m × 10 m × 6 m 盒子、2 层（每层 3000 mm）、基底 100 m²。
 *  - 估算：ceil/round(6000/3000)=2 层 × 100 = **200 m²**
 *  - 精确切片（假服务给 120 + 60）：**180 m²**
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMetricsLive } from '../metrics-live.js'
import {
  FLOOR_AREA_SOURCE_AABB,
  FLOOR_AREA_SOURCE_ARCH_MASS,
  METRICS_MASS_SERVICE_ID,
  applyMassContext,
  readMassInputs,
  readMassService,
} from '../metrics-mass.js'
import { createSnapshotStore } from '../metrics-snapshots.js'
import { describeCaliber, normalizeMetricsInput } from '../metrics-report.js'

/** 10 m × 10 m × 6 m 盒子（基底 100 m²，2 层 × 3000 mm）。 */
const BOX_SNAPSHOT = {
  revision: 1,
  lengthUnit: 'mm',
  meshes: [
    {
      bodyId: 'body-1',
      positions: new Float32Array([
        0, 0, 0,
        10000, 0, 0,
        10000, 10000, 0,
        0, 10000, 0,
        0, 0, 6000,
        10000, 0, 6000,
        10000, 10000, 6000,
        0, 10000, 6000,
      ]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ],
}

function createFakeViewport(snapshot = BOX_SNAPSHOT) {
  return {
    attached: true,
    sceneMesh: () => snapshot,
    onSceneMeshChange() {
      return () => {}
    },
  }
}

/** 假服务注册表（与 `PluginServices` 同口径：已发布时订阅立即回调一次）。 */
function createFakeServices(initial = {}) {
  const values = new Map(Object.entries(initial))
  const listeners = new Map()
  return {
    get(id) {
      return values.get(id)
    },
    subscribe(id, listener) {
      let set = listeners.get(id)
      if (set === undefined) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      if (values.has(id)) listener(values.get(id))
      return () => set.delete(listener)
    },
    listenerCount(id) {
      return listeners.get(id)?.size ?? 0
    },
  }
}

function levelsTable() {
  return {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
    ],
  }
}

function massContext({ enableLevels } = {}) {
  const spec = { version: 1, useType: '住宅', counted: true }
  if (enableLevels !== undefined) spec.enableLevels = enableLevels
  return {
    version: 1,
    levels: levelsTable(),
    buildings: { 'body-1': spec },
    grids: { x: { values: [] }, y: { values: [] }, labels: {} },
  }
}

function floorAreas() {
  return [
    {
      bodyId: 'body-1',
      levels: [
        { levelId: 'L1', name: '1F', areaM2: 120, ok: true },
        { levelId: 'L2', name: '2F', areaM2: 60, ok: true },
      ],
    },
  ]
}

/** 服务对象（`get` / `subscribe` / `getFloorAreas`）。 */
function createMassService(context, areas) {
  return {
    get: () => context,
    getFloorAreas: () => areas,
    subscribe(listener) {
      listener(context)
      return () => {}
    },
  }
}

test('联调：有 getFloorAreas → 逐层切片 180 m²（估算为 200 m²），方法标记 sliced/exact', () => {
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices({
      [METRICS_MASS_SERVICE_ID]: createMassService(massContext(), floorAreas()),
    }),
  })
  try {
    const state = live.recompute()
    assert.equal(state.status, 'ready')
    assert.equal(state.result.totals.grossArea, 180)
    assert.equal(state.result.totals.countedArea, 180)
    assert.equal(state.result.totals.baseArea, 100)
    assert.equal(state.result.buildings[0].method, 'sliced')
    assert.equal(state.result.buildings[0].estimated, false)
    assert.equal(state.result.buildings[0].floorCount, 2)
    assert.equal(state.result.buildings[0].useType, '住宅')
    assert.equal(state.result.methods.exact, true)
    assert.equal(state.result.methods.floorAreaSource, FLOOR_AREA_SOURCE_ARCH_MASS)
    assert.equal(state.floorAreaSource, FLOOR_AREA_SOURCE_ARCH_MASS)
    assert.equal(state.floorAreaSource, 'arch-mass')
    assert.equal(state.massContextAvailable, true)
    assert.equal(state.slicedBuildingCount, 1)
    assert.equal(state.estimatedBuildingCount, 0)
    assert.equal(state.methods.floorAreaSource, FLOOR_AREA_SOURCE_ARCH_MASS)
  } finally {
    live.dispose()
  }
})

test('联调回退：没有 arch-mass 服务 → AABB 估算 200 m²，exact:false', () => {
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices(),
  })
  try {
    const state = live.recompute()
    assert.equal(state.status, 'ready')
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(state.result.buildings[0].method, 'estimated')
    assert.equal(state.result.buildings[0].estimated, true)
    assert.equal(state.result.methods.exact, false)
    assert.equal(state.result.methods.floorAreaSource, FLOOR_AREA_SOURCE_AABB)
    assert.equal(state.floorAreaSource, FLOOR_AREA_SOURCE_AABB)
    assert.equal(state.massContextAvailable, false)
    assert.match(state.massReason, /arch-mass\.context\.v1/)
    assert.equal(state.estimatedBuildingCount, 1)
    assert.equal(state.slicedBuildingCount, 0)
  } finally {
    live.dispose()
  }
})

test('联调回退：服务在但 getFloorAreas() 返回 null → 估算 + 明确原因', () => {
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices({
      [METRICS_MASS_SERVICE_ID]: createMassService(massContext(), null),
    }),
  })
  try {
    const state = live.recompute()
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(state.result.buildings[0].method, 'estimated')
    assert.equal(state.result.methods.exact, false)
    assert.equal(state.floorAreaSource, FLOOR_AREA_SOURCE_AABB)
    assert.match(state.massReason, /getFloorAreas\(\) 返回 null/)
    assert.match(state.massReason, /exact:false/)
    assert.equal(state.massContextAvailable, true, '服务本身在，只是缓存没就绪')
    assert.ok(
      state.warnings.some((warning) => /暂无逐层面积缓存/.test(warning)),
      `warnings 应说明回退原因；实际：${JSON.stringify(state.warnings)}`,
    )
  } finally {
    live.dispose()
  }
})

test('联调回退：enableLevels:false 尊重用户选择，不用别人算好的面积', () => {
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices({
      [METRICS_MASS_SERVICE_ID]: createMassService(
        massContext({ enableLevels: false }),
        floorAreas(),
      ),
    }),
  })
  try {
    const state = live.recompute()
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(state.result.buildings[0].method, 'estimated')
    assert.equal(state.result.methods.exact, false)
    assert.equal(state.slicedBuildingCount, 0)
    assert.ok(
      state.warnings.some((warning) => /enableLevels:false/.test(warning)),
      `warnings 应说明 enableLevels:false；实际：${JSON.stringify(state.warnings)}`,
    )
  } finally {
    live.dispose()
  }
})

test('精确切片仍尊重 counted=false 与 grossFactor（计容口径来自体块语义）', () => {
  const context = massContext()
  context.buildings['body-1'].counted = false
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices({
      [METRICS_MASS_SERVICE_ID]: createMassService(context, floorAreas()),
    }),
  })
  try {
    const state = live.recompute()
    assert.equal(state.result.totals.grossArea, 180, '不计容层仍计入总建面')
    assert.equal(state.result.totals.countedArea, 0, 'counted:false → 不计容')
    assert.equal(state.result.methods.exact, true)
  } finally {
    live.dispose()
  }
})

test('applyMassContext / readMassInputs 纯函数契约', () => {
  const buildings = [{ id: 'body-1', height: 6000, useType: '未分类', footprint: [[0, 0]] }]
  const service = createMassService(massContext(), floorAreas())
  const inputs = readMassInputs(readMassService({ get: () => service }))
  assert.equal(inputs.contextAvailable, true)
  assert.equal(Array.isArray(inputs.floorAreas), true)

  const applied = applyMassContext(buildings, inputs)
  assert.equal(applied.source, 'arch-mass')
  assert.deepEqual(applied.buildings[0].floors, [
    { area: 120e6, counted: true },
    { area: 60e6, counted: true },
  ])
  assert.equal(applied.buildings[0].useType, '住宅')
  assert.equal(buildings[0].floors, undefined, '不改入参')

  const missing = readMassInputs(readMassService({ get: () => undefined }))
  assert.equal(missing.contextAvailable, false)
  assert.equal(missing.floorAreas, null)
})

test('快照与报表口径：floorAreaSource 随 methods 持久化，报表写「arch-mass 逐层切片」', () => {
  const live = createMetricsLive({
    viewport: createFakeViewport(),
    services: createFakeServices({
      [METRICS_MASS_SERVICE_ID]: createMassService(massContext(), floorAreas()),
    }),
  })
  try {
    const state = live.recompute()
    const map = new Map()
    const storage = {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
    }
    const store = createSnapshotStore({ storage, now: () => 1_700_000_000_000 })
    const saved = store.save(state.result, '精确方案')
    assert.equal(saved.ok, true)
    const snapshot = store.get(saved.snapshot.id)
    const view = normalizeMetricsInput(snapshot)
    assert.equal(view.methods.floorAreaSource, 'arch-mass')
    const caliber = describeCaliber(snapshot)
    assert.equal(caliber.exact, true)
    assert.equal(caliber.floorAreaSource, 'arch-mass')
    assert.match(caliber.areaText, /arch-mass 逐层切片/)
    assert.match(caliber.floorAreaText, /getFloorAreas/)
  } finally {
    live.dispose()
  }
})
