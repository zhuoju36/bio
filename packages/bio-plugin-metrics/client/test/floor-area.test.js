/**
 * `floor-area.js` 的测试（ADR-0067 M0）。
 *
 * 钉住口径：
 *
 *  1. **精确层**（有 `floors`）：`grossArea = Σ area`，`countedArea =
 *     Σ area × grossFactor`；`grossFactor` 缺省 1.0，`counted:false`（架空层/
 *     避难层）**计入总建面但不计容**；`method:'sliced'`、`estimated:false`；
 *  2. **估算层**（只有 height + footprint）：层数 = `round(height / 3000)`，
 *     每层面积 = 基底面积；`method:'estimated'`、`estimated:true`，结果带
 *     "估算" 文案；
 *  3. 输入 mm / mm²，输出 m²（`/1e6`）且 `lengthUnit:'mm'`；
 *  4. 缺 height、footprint 退化、floors 与 footprint 都没有 → 拒绝，不猜。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_REFERENCE_FLOOR_HEIGHT,
  computeBuildingAreas,
} from '../metrics/floor-area.js'

/** 20 m × 20 m = 4e8 mm² = 400 m² 的方形基底。 */
function square(size = 20000) {
  return [
    [0, 0],
    [size, 0],
    [size, size],
    [0, size],
  ]
}

test('精确层：grossArea 含全部层，countedArea 按 grossFactor 折算、架空层不计容', () => {
  const result = computeBuildingAreas({
    id: 'B1',
    name: '办公楼',
    useType: '办公',
    height: 54000,
    footprint: square(),
    floors: [
      { index: 1, area: 4e8 }, // 400 m²，grossFactor 缺省 1.0
      { index: 2, area: 2e8, grossFactor: 0.5 }, // 200 m² × 0.5 = 100 m² 计容
      { index: 3, area: 4e8, counted: false }, // 400 m² 总建面，不计容
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.lengthUnit, 'mm')
  const building = result.building
  assert.equal(building.id, 'B1')
  assert.equal(building.name, '办公楼')
  assert.equal(building.useType, '办公')
  assert.equal(building.estimated, false)
  assert.equal(building.method, 'sliced')
  assert.equal(building.floorCount, 3)
  assert.equal(building.height, 54000)
  assert.equal(building.heightM, 54)
  assert.equal(building.baseArea, 400)
  assert.equal(building.grossArea, 400 + 200 + 400)
  assert.equal(building.countedArea, 400 + 100 + 0)
  assert.equal(building.lengthUnit, 'mm')
  assert.equal(building.warning, undefined)
})

test('精确层：counted:false 优先于 grossFactor，面积不进计容', () => {
  const result = computeBuildingAreas({
    id: 'podium',
    height: 12000,
    footprint: square(120000),
    floors: [{ index: 1, area: 1.44e10, grossFactor: 0.5, counted: false }],
  })

  assert.equal(result.ok, true)
  assert.equal(result.building.grossArea, 14400)
  assert.equal(result.building.countedArea, 0)
})

test('精确层：没有 useType 归入「未分类」，baseArea 缺失时记 null 而不是 0', () => {
  const result = computeBuildingAreas({
    id: 'slice-only',
    height: 6000,
    floors: [
      { index: 1, area: 4e8 },
      { index: 2, area: 4e8 },
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.building.useType, '未分类')
  assert.equal(result.building.baseArea, null)
  assert.equal(result.building.grossArea, 800)
  assert.equal(result.building.countedArea, 800)
})

test('估算层：height / 3000 四舍五入层数，每层面积 = 基底，显式 estimated', () => {
  const result = computeBuildingAreas({
    id: 'estimated',
    height: 30000,
    footprint: square(),
  })

  assert.equal(result.ok, true)
  const building = result.building
  assert.equal(building.method, 'estimated')
  assert.equal(building.estimated, true)
  assert.equal(building.floorCount, 10) // 30000 / 3000
  assert.equal(building.grossArea, 400 * 10)
  assert.equal(building.countedArea, 400 * 10)
  assert.equal(building.baseArea, 400)
  assert.match(building.warning, /估算值/)
  assert.match(building.warning, /10 层/)
})

test('估算层：28000 / 3000 四舍五入为 9 层；自定义参考层高生效', () => {
  const defaultHeight = computeBuildingAreas({
    id: 'a',
    height: 28000,
    footprint: square(),
  })
  assert.equal(defaultHeight.ok, true)
  assert.equal(defaultHeight.building.floorCount, 9)

  const custom = computeBuildingAreas(
    { id: 'b', height: 30000, footprint: square() },
    { referenceFloorHeight: 4000 },
  )
  assert.equal(custom.ok, true)
  assert.equal(custom.building.floorCount, 8) // 30000 / 4000 = 7.5 → 8
})

test('空 floors 数组按"未切分"处理，仍走估算而不是当成 0 层', () => {
  const result = computeBuildingAreas({
    id: 'empty-floors',
    height: 3000,
    footprint: square(),
    floors: [],
  })

  assert.equal(result.ok, true)
  assert.equal(result.building.estimated, true)
  assert.equal(result.building.floorCount, 1)
  assert.equal(result.building.grossArea, 400)
})

/* ── 拒绝而不是猜 ─────────────────────────────────────────────────── */

test('拒绝：height 缺失 / 非正 / 非有限', () => {
  for (const height of [undefined, 0, -3000, NaN, Infinity, '3000']) {
    const result = computeBuildingAreas({ id: 'bad', height, footprint: square() })
    assert.equal(result.ok, false, `height=${String(height)} 应被拒绝`)
    assert.match(result.reason, /"bad"/)
    assert.match(result.reason, /height/)
  }
})

test('拒绝：floors 与 footprint 都没有', () => {
  const result = computeBuildingAreas({ id: 'empty', height: 3000 })
  assert.equal(result.ok, false)
  assert.match(result.reason, /不猜/)
})

test('拒绝：footprint 退化（少于 3 点 / 零面积）', () => {
  const twoPoints = computeBuildingAreas({
    id: 'thin',
    height: 3000,
    footprint: [
      [0, 0],
      [1000, 0],
    ],
  })
  assert.equal(twoPoints.ok, false)
  assert.match(twoPoints.reason, /至少需要 3 个/)

  const collinear = computeBuildingAreas({
    id: 'flat',
    height: 3000,
    footprint: [
      [0, 0],
      [1000, 0],
      [2000, 0],
    ],
  })
  assert.equal(collinear.ok, false)
  assert.match(collinear.reason, /面积为 0/)
})

test('拒绝：floors 里某层缺 area（不拿基底面积冒充切片面积）', () => {
  const result = computeBuildingAreas({
    id: 'partial',
    height: 6000,
    footprint: square(),
    floors: [{ index: 1, area: 4e8 }, { index: 2 }],
  })
  assert.equal(result.ok, false)
  assert.match(result.reason, /第 2 层/)
  assert.match(result.reason, /area/)
})

test('拒绝：非法 grossFactor / counted 类型', () => {
  const badFactor = computeBuildingAreas({
    id: 'factor',
    height: 3000,
    footprint: square(),
    floors: [{ index: 1, area: 4e8, grossFactor: -0.5 }],
  })
  assert.equal(badFactor.ok, false)
  assert.match(badFactor.reason, /grossFactor/)

  const badCounted = computeBuildingAreas({
    id: 'counted',
    height: 3000,
    footprint: square(),
    floors: [{ index: 1, area: 4e8, counted: 'yes' }],
  })
  assert.equal(badCounted.ok, false)
  assert.match(badCounted.reason, /counted/)
})

test('缺省参考层高常量为 3000 mm（口径可被测试与 UI 引用）', () => {
  assert.equal(DEFAULT_REFERENCE_FLOOR_HEIGHT, 3000)
})
