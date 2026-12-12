/**
 * `metrics-engine.js` 的测试（ADR-0067 M0）。
 *
 * ## ADR 验收算例（先手算，再逐项对照引擎输出）
 *
 * 同一块用地上：
 *
 * - **裙房**：基底 120 m × 100 m = 12000 m²；4 层，其中 3 层计容、1 层架空层
 *   `counted:false`：
 *   ```text
 *   grossArea   = 4 × 12000 = 48000 m²
 *   countedArea = 3 × 12000 = 36000 m²   （架空层 12000 m² 只进总建面）
 *   ```
 * - **A 塔 / B 塔**：基底各 20 m × 20 m = 400 m²，各 20 层：
 *   ```text
 *   grossArea   = 20 × 400 = 8000 m²（每座）
 *   countedArea = 20 × 400 = 8000 m²（每座）
 *   ```
 * - 两塔基底完全落在裙房基底内 → 基底并集只算裙房：
 *   ```text
 *   baseArea = union(12000, 400, 400) = 12000 m²   （不是 12800 m²）
 *   ```
 * - 汇总：
 *   ```text
 *   totals.grossArea   = 48000 + 8000 + 8000 = 64000 m²
 *   totals.countedArea = 36000 + 8000 + 8000 = 52000 m²
 *   maxHeight          = 60000 mm = 60 m（双塔）
 *   ```
 * - 净用地 20000 m²（`2e10 mm²`）：
 *   ```text
 *   FAR    = 52000 / 20000 = 2.6
 *   密度    = 12000 / 20000 = 0.6（60.0%）
 *   ```
 *
 * 测试用 `assert.equal` 逐项比对，全部数字都是可手算的整数/有限小数。
 *
 * 其余测试钉住"降级与缺失字段"：无 `netArea` 时 `far`/`density` 为 `null`
 * 且 `status:'unbound'`；估算/网格采样时 `methods.exact:false`；非法建筑整单
 * `{ok:false}` 且 reason 带 id。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/metrics-engine.js'

const MM2_PER_M2 = 1e6

/** 20 m × 20 m = 400 m² 的塔楼基底。 */
function towerFootprint(x0, y0) {
  return [
    [x0, y0],
    [x0 + 20000, y0],
    [x0 + 20000, y0 + 20000],
    [x0, y0 + 20000],
  ]
}

/** 20 层 × 400 m² 的标准层。 */
function towerFloors() {
  return Array.from({ length: 20 }, (_, index) => ({ index: index + 1, area: 4e8 }))
}

// 裙房基底 120 m × 100 m = 1.2e10 mm² = 12000 m²。
const PODIUM_FOOTPRINT = [
  [0, 0],
  [120000, 0],
  [120000, 100000],
  [0, 100000],
]

const PODIUM = {
  id: 'podium',
  name: '裙房',
  useType: '商业',
  height: 20000,
  footprint: PODIUM_FOOTPRINT,
  floors: [
    { index: 1, area: 1.2e10 },
    { index: 2, area: 1.2e10 },
    { index: 3, area: 1.2e10 },
    { index: 4, area: 1.2e10, counted: false }, // 架空层：进总建面，不计容
  ],
}

const TOWER_A = {
  id: 'tower-a',
  name: 'A 塔',
  useType: '住宅',
  height: 60000,
  footprint: towerFootprint(10000, 10000), // 完全落在裙房内
  floors: towerFloors(),
}

const TOWER_B = {
  id: 'tower-b',
  name: 'B 塔',
  useType: '住宅',
  height: 60000,
  footprint: towerFootprint(90000, 10000), // 完全落在裙房内
  floors: towerFloors(),
}

/* ── ADR 验收算例 ─────────────────────────────────────────────────── */

test('ADR 验收算例：总建面 / 计容 / 基底 / 密度 / FAR 与手算完全一致', () => {
  const result = computeMetrics({
    buildings: [PODIUM, TOWER_A, TOWER_B],
    site: {
      netArea: 2e10, // 20000 m²
      constraints: { maxFar: 2.0, maxDensity: 0.5, maxHeight: 50000 },
    },
  })

  assert.equal(result.ok, true)

  /* 逐建筑 */
  assert.equal(result.buildings.length, 3)
  const podium = result.buildings.find((building) => building.id === 'podium')
  assert.equal(podium.grossArea, 48000) // 4 × 12000
  assert.equal(podium.countedArea, 36000) // 3 × 12000
  assert.equal(podium.baseArea, 12000)
  assert.equal(podium.floorCount, 4)
  assert.equal(podium.heightM, 20)
  assert.equal(podium.estimated, false)

  const towerA = result.buildings.find((building) => building.id === 'tower-a')
  assert.equal(towerA.grossArea, 8000) // 20 × 400
  assert.equal(towerA.countedArea, 8000)
  assert.equal(towerA.baseArea, 400)

  /* 汇总 */
  assert.equal(result.totals.grossArea, 64000)
  assert.equal(result.totals.countedArea, 52000)
  assert.equal(result.totals.baseArea, 12000) // 并集，不是 12000 + 400 + 400
  assert.equal(result.totals.baseAreaComplete, true)
  assert.equal(result.totals.buildingCount, 3)
  assert.equal(result.totals.maxHeight, 60000)
  assert.equal(result.totals.maxHeightM, 60)

  /* 分业态 */
  const commercial = result.byUseType.find((group) => group.useType === '商业')
  assert.equal(commercial.grossArea, 48000)
  assert.equal(commercial.countedArea, 36000)
  assert.ok(Math.abs(commercial.share - 36000 / 52000) < 1e-12)

  const residential = result.byUseType.find((group) => group.useType === '住宅')
  assert.equal(residential.grossArea, 16000)
  assert.equal(residential.countedArea, 16000)
  assert.ok(Math.abs(residential.share - 16000 / 52000) < 1e-12)

  /* 场地约束 */
  assert.equal(result.site.netArea, 20000)
  assert.equal(result.site.netAreaMm2, 2e10)
  assert.equal(result.site.far, 2.6)
  assert.equal(result.site.density, 0.6)
  assert.equal(result.site.farOverLimit, true)
  assert.equal(result.site.densityOverLimit, true)
  assert.equal(result.site.heightOverLimit, true)
  assert.equal(result.site.status, 'over')

  /* 口径与超限文案 */
  assert.equal(result.lengthUnit, 'mm')
  assert.equal(result.areaUnit, 'm2')
  assert.deepEqual(result.methods, {
    footprintUnion: 'rectilinear-sweep',
    hasEstimated: false,
    exact: true,
  })
  assert.equal(result.warnings.length, 3)
  assert.ok(result.warnings.some((warning) => warning.includes('容积率 2.60')))
  assert.ok(result.warnings.some((warning) => warning.includes('建筑密度 60.0%')))
  assert.ok(result.warnings.some((warning) => warning.includes('最高建筑高度 60.0 m')))
})

/* ── 未绑定用地：不编造默认值 ─────────────────────────────────────── */

test('无 site / netArea：far 与 density 为 null，status 为 unbound', () => {
  const result = computeMetrics({ buildings: [PODIUM] })

  assert.equal(result.ok, true)
  assert.equal(result.site.netArea, null)
  assert.equal(result.site.netAreaMm2, null)
  assert.equal(result.site.far, null)
  assert.equal(result.site.density, null)
  assert.equal(result.site.status, 'unbound')
  // 没有限值就没有"达标/超标"结论——是 null，不是 false。
  assert.equal(result.site.farOverLimit, null)
  assert.equal(result.site.densityOverLimit, null)
  assert.equal(result.site.heightOverLimit, null)
  // 缺失红线不影响已能算出的汇总。
  assert.equal(result.totals.countedArea, 36000)
  assert.equal(result.totals.baseArea, 12000)
})

/* ── 各项超限各自产生 warning ─────────────────────────────────────── */

test('仅 FAR 超限：只有一条容积率 warning，其余限值不适用', () => {
  const result = computeMetrics({
    buildings: [PODIUM, TOWER_A, TOWER_B],
    site: { netArea: 2e10, constraints: { maxFar: 2.5 } },
  })

  assert.equal(result.site.farOverLimit, true)
  assert.equal(result.site.densityOverLimit, null)
  assert.equal(result.site.heightOverLimit, null)
  assert.equal(result.site.status, 'over')
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /容积率 2\.60 超过规划上限 2\.50/)
})

test('仅密度超限：只有一条建筑密度 warning', () => {
  const result = computeMetrics({
    buildings: [PODIUM, TOWER_A, TOWER_B],
    site: { netArea: 2e10, constraints: { maxDensity: 0.5 } },
  })

  assert.equal(result.site.densityOverLimit, true)
  assert.equal(result.site.farOverLimit, null)
  assert.equal(result.site.status, 'over')
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /建筑密度 60\.0% 超过规划上限 50\.0%/)
})

test('仅高度超限：只有一条限高 warning（mm 与 mm 比较）', () => {
  const result = computeMetrics({
    buildings: [PODIUM, TOWER_A, TOWER_B],
    site: { netArea: 2e10, constraints: { maxHeight: 55000 } },
  })

  assert.equal(result.site.heightOverLimit, true)
  assert.equal(result.site.farOverLimit, null)
  assert.equal(result.site.status, 'over')
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /最高建筑高度 60\.0 m 超过规划限高 55\.0 m/)
})

test('正好等于限值不算超限（严格大于才超）', () => {
  const result = computeMetrics({
    buildings: [PODIUM, TOWER_A, TOWER_B],
    site: {
      netArea: 2e10,
      constraints: { maxFar: 2.6, maxDensity: 0.6, maxHeight: 60000 },
    },
  })

  assert.equal(result.site.farOverLimit, false)
  assert.equal(result.site.densityOverLimit, false)
  assert.equal(result.site.heightOverLimit, false)
  assert.equal(result.site.status, 'ok')
  assert.deepEqual(result.warnings, [])
})

/* ── 降级口径 ─────────────────────────────────────────────────────── */

test('估算口径：无 floors 时按层高估算，methods.exact 为 false 并给出 warning', () => {
  const result = computeMetrics({
    buildings: [
      {
        id: 'est',
        useType: '办公',
        height: 30000,
        footprint: towerFootprint(0, 0),
      },
    ],
  })

  assert.equal(result.ok, true)
  const building = result.buildings[0]
  assert.equal(building.estimated, true)
  assert.equal(building.method, 'estimated')
  assert.equal(building.floorCount, 10)
  assert.equal(result.totals.grossArea, 4000) // 400 × 10
  assert.equal(result.methods.hasEstimated, true)
  assert.equal(result.methods.exact, false)
  assert.ok(result.warnings.some((warning) => warning.includes('估算')))
  assert.ok(result.warnings.some((warning) => warning.includes('"est"')))
})

test('非正交基底：footprintUnion 标 grid-sampling，exact 为 false', () => {
  // 底面积 850 m² 的带斜边轮廓，逐层面积给真值，避免估算口径干扰。
  const chamfered = [
    [0, 0],
    [20000, 0],
    [30000, 10000],
    [30000, 30000],
    [0, 30000],
  ]
  const result = computeMetrics({
    buildings: [
      {
        id: 'chamfer',
        height: 30000,
        footprint: chamfered,
        floors: [{ index: 1, area: 8.5e8 }],
      },
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.methods.footprintUnion, 'grid-sampling')
  assert.equal(result.methods.hasEstimated, false)
  assert.equal(result.methods.exact, false)
  assert.ok(
    Math.abs(result.totals.baseArea - 850) / 850 < 0.02,
    `采样基底 ${result.totals.baseArea} m² 偏离真值 850 m² 超过 2%`,
  )
  assert.ok(result.warnings.some((warning) => warning.includes('网格采样')))
})

test('缺 footprint 的建筑：基底记 null，密度不可用（不按 0 补猜）', () => {
  const result = computeMetrics({
    buildings: [
      {
        id: 'no-footprint',
        height: 6000,
        floors: [
          { index: 1, area: 4e8 },
          { index: 2, area: 4e8 },
        ],
      },
    ],
    site: { netArea: 2e10 },
  })

  assert.equal(result.ok, true)
  assert.equal(result.buildings[0].baseArea, null)
  assert.equal(result.totals.baseAreaComplete, false)
  assert.equal(result.totals.baseArea, 0) // 并集为空；baseAreaComplete 标出它不完整
  assert.equal(result.site.density, null) // 不是 0
  assert.equal(result.site.far, 0.04) // 800 / 20000：计容面积是完整的
  assert.ok(result.warnings.some((warning) => warning.includes('footprint')))
})

test('全部层都不计容：byUseType.share 为 null（0 分母不编 0%）', () => {
  const result = computeMetrics({
    buildings: [
      {
        id: 'non-counted',
        useType: '配套',
        height: 3000,
        footprint: towerFootprint(0, 0),
        floors: [{ index: 1, area: 4e8, counted: false }],
      },
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.totals.countedArea, 0)
  assert.equal(result.totals.grossArea, 400)
  assert.equal(result.byUseType[0].share, null)
})

test('没有 useType 的建筑归入「未分类」', () => {
  const result = computeMetrics({
    buildings: [{ id: 'plain', height: 3000, footprint: towerFootprint(0, 0) }],
  })

  assert.equal(result.ok, true)
  assert.equal(result.byUseType.length, 1)
  assert.equal(result.byUseType[0].useType, '未分类')
})

test('空建筑列表：汇总结论为 0/空，maxHeight 为 null（不是 0）', () => {
  const result = computeMetrics({ buildings: [] })

  assert.equal(result.ok, true)
  assert.deepEqual(result.buildings, [])
  assert.deepEqual(result.byUseType, [])
  assert.equal(result.totals.grossArea, 0)
  assert.equal(result.totals.countedArea, 0)
  assert.equal(result.totals.baseArea, 0)
  assert.equal(result.totals.buildingCount, 0)
  assert.equal(result.totals.maxHeight, null)
  assert.equal(result.totals.maxHeightM, null)
  assert.equal(result.site.status, 'unbound')
})

/* ── 非法输入：整单失败并指出建筑 id ─────────────────────────────── */

test('非法建筑（缺 height）→ ok:false 且 reason 带 id', () => {
  const result = computeMetrics({
    buildings: [
      { id: 'bad-height', footprint: towerFootprint(0, 0), floors: [{ area: 4e8 }] },
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.reason, /"bad-height"/)
  assert.match(result.reason, /height/)
})

test('非法建筑（footprint 退化）→ ok:false 且 reason 带 id，不静默丢弃', () => {
  const result = computeMetrics({
    buildings: [
      PODIUM,
      {
        id: 'broken',
        height: 3000,
        footprint: [
          [0, 0],
          [1000, 0],
        ],
      },
    ],
  })

  assert.equal(result.ok, false)
  assert.match(result.reason, /"broken"/)
  assert.match(result.reason, /footprint/)
})

test('非法场地输入（netArea ≤ 0 / 限值非法）→ ok:false', () => {
  const negative = computeMetrics({ buildings: [PODIUM], site: { netArea: -1 } })
  assert.equal(negative.ok, false)
  assert.match(negative.reason, /netArea/)

  const zeroFar = computeMetrics({
    buildings: [PODIUM],
    site: { netArea: 2e10, constraints: { maxFar: 0 } },
  })
  assert.equal(zeroFar.ok, false)
  assert.match(zeroFar.reason, /maxFar/)

  const badBuildings = computeMetrics({ buildings: 'nope' })
  assert.equal(badBuildings.ok, false)

  const badReference = computeMetrics({ buildings: [], referenceFloorHeight: 0 })
  assert.equal(badReference.ok, false)
})

test('毫米/平方米换算口径：1e6 mm² = 1 m²', () => {
  assert.equal(MM2_PER_M2, 1e6)
  const result = computeMetrics({
    buildings: [
      {
        id: 'unit',
        height: 3000,
        footprint: towerFootprint(0, 0),
        floors: [{ index: 1, area: 1e6 }],
      },
    ],
  })
  assert.equal(result.buildings[0].grossArea, 1)
  assert.equal(result.buildings[0].baseArea, 400)
})
