import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  MaterialDef,
  FrameSectionDef,
  SectionProperties,
} from '@building-in-one/bio-struct-analysis'

import {
  elasticMomentCapacity,
  plasticMomentCapacity,
  plasticMomentCapacityOutcome,
  sectionThicknessMm,
  shearCapacity,
  shearCapacityOutcome,
} from './capacity.ts'

/**
 * 承载力函数是**纯乘法**：`M_pl = Wpl·fy`、`M_e = W·f`、`V = fv·As`。
 * 因此每条用例的手算都可以直接写在断言里（参照值独立于实现）。
 *
 * 截面取自形状注册表的闭式公式，而不是把实现算出的数抄回来：
 *  - HW300×300 = `h=300, b=300, tw=10, tf=15 mm`，`WplU = b·tf·(h−tf) + tw·(h−2tf)²/4`
 *    = 0.3×0.015×0.285 + 0.01×0.27²/4 = 1.46475e-3 m³；
 *  - 矩形 20×100 mm：`WplU = b·h²/4`、`WplV = h·b²/4`、`Wu = b·h²/6`、`Wv = h·b²/6`。
 */

const STEEL: MaterialDef = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3 }

const HW300: FrameSectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

const RECT_20x100: FrameSectionDef = {
  id: 12,
  name: '板 20×100',
  shape: 'rect',
  params: { b: 0.02, h: 0.1 },
}

function relative(actual: number, expected: number, tolerance: number, label: string): void {
  const error = Math.abs((actual - expected) / expected)
  assert.ok(
    Number.isFinite(actual) && error <= tolerance,
    `${label}：实际 ${actual.toExponential(12)}、期望 ${expected.toExponential(12)}，相对误差 ${error.toExponential(3)} > ${tolerance}`,
  )
}

/* ───────────────────── 塑性弯矩：用户给的验收算例 ───────────────────── */

test('Q355 + HW300×300：M_pl,U = WplU·fy = 1.46475e-3 × 3.55e8 = 5.1998625e5 N·m', () => {
  const capacity = plasticMomentCapacity(HW300, STEEL, 'Q355')
  assert.ok(capacity, '不应缺失：截面与强度都齐全')
  relative(capacity.my, 5.1998625e5, 1e-12, 'my')
  // WplV = 2×[tf·b²/4] + hw·tw²/4 = 2×0.015×0.3²/4 + 0.27×0.01²/4 = 6.8175e-4 m³
  relative(capacity.mz, 6.8175e-4 * 3.55e8, 1e-12, 'mz')
})

test('容量输入快照记录表号、牌号、厚度分组与 fy（计算书可复算）', () => {
  const outcome = plasticMomentCapacityOutcome(HW300, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return

  assert.equal(outcome.inputs['grade'], 'Q355')
  assert.equal(outcome.inputs['fy'], 3.55e8)
  assert.equal(outcome.inputs['thicknessMm'], 15)
  assert.deepEqual(outcome.inputs['thicknessGroup'], [0, 16])
  assert.match(String(outcome.inputs['strengthTable']), /GB 50017-2017 表 4\.4\.1/)
  assert.equal(outcome.inputs['formula'], 'M_pl,u = WplU·fy；M_pl,v = WplV·fy')
})

test('牌号带质量等级（Q355B）与截面厚度 15 mm → 同一档强度', () => {
  const capacity = plasticMomentCapacity(HW300, STEEL, 'Q355B')
  assert.ok(capacity)
  relative(capacity.my, 5.1998625e5, 1e-12, 'my')
})

test('矩形 20×100 mm + Q235：厚度 20 mm → f=205、fy=225 MPa；M_pl 手算', () => {
  const material: MaterialDef = { id: 3, name: 'Q235', kind: 'steel', E: 2.0e11 }
  const thickness = sectionThicknessMm(RECT_20x100)
  assert.deepEqual(thickness, { mm: 20, basis: '矩形截面较小边 min(b, h)' })

  const capacity = plasticMomentCapacity(RECT_20x100, material, 'Q235')
  assert.ok(capacity)
  // WplU = 0.02×0.1²/4 = 5e-5；WplV = 0.1×0.02²/4 = 1e-5
  relative(capacity.my, 5e-5 * 225e6, 1e-12, 'my')
  relative(capacity.mz, 1e-5 * 225e6, 1e-12, 'mz')
  relative(capacity.my, 11250, 1e-12, 'my（手算 11250 N·m）')
  relative(capacity.mz, 2250, 1e-12, 'mz（手算 2250 N·m）')
})

/* ───────────────────── 显式 properties（权威值） ───────────────────── */

test('显式 properties 给出 WplU/WplV 时优先使用，不按 params 重算', () => {
  const properties: SectionProperties & { readonly WplU: number; readonly WplV: number } = {
    A: 0.002,
    Iu: 1.6667e-6,
    Iv: 6.6667e-8,
    J: 1.2e-6,
    WplU: 1e-3,
    WplV: 2e-4,
  }
  const section: FrameSectionDef = { ...RECT_20x100, properties }
  const capacity = plasticMomentCapacity(section, { ...STEEL, name: 'Q235' }, 'Q235')
  assert.ok(capacity)
  // 厚度仍从 params 读出（20 mm → fy=225 MPa），但 Wpl 用显式值。
  relative(capacity.my, 1e-3 * 225e6, 1e-12, 'my')
  relative(capacity.mz, 2e-4 * 225e6, 1e-12, 'mz')
})

test('显式 properties 缺 WplU/WplV → undefined，并说明"不会退回形状公式"', () => {
  const section: FrameSectionDef = {
    ...HW300,
    properties: { A: 0.0111, Iu: 1.8e-4, Iv: 9.4e-5, J: 1.4e-6 },
  }
  assert.equal(plasticMomentCapacity(section, STEEL, 'Q355'), undefined)
  const outcome = plasticMomentCapacityOutcome(section, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /WplU/)
  assert.match(outcome.reason, /不会退回形状公式重算|不会用弹性 W 代替/)
})

test('显式 properties 缺 Wu/Wv → 弹性承载力 undefined（不拿 I 反推）', () => {
  const properties: SectionProperties & { readonly WplU: number; readonly WplV: number } = {
    A: 0.0111,
    Iu: 1.8e-4,
    Iv: 9.4e-5,
    J: 1.4e-6,
    WplU: 1.46e-3,
    WplV: 6.8e-4,
  }
  const section: FrameSectionDef = { ...HW300, properties }
  assert.equal(elasticMomentCapacity(section, STEEL, 'Q355'), undefined)
})

/* ───────────────────── 弹性弯矩与抗剪 ───────────────────── */

test('弹性抗弯：矩形 20×100 + Q235 → Wu·f / Wv·f 手算', () => {
  const material: MaterialDef = { id: 3, name: 'Q235', kind: 'steel', E: 2.0e11 }
  const capacity = elasticMomentCapacity(RECT_20x100, material, 'Q235')
  assert.ok(capacity)
  relative(capacity.my, (0.02 * 0.1 ** 2) / 6 * 205e6, 1e-12, 'my')
  relative(capacity.mz, (0.1 * 0.02 ** 2) / 6 * 205e6, 1e-12, 'mz')
})

test('弹性抗弯：HW300×300 + Q355 → 405299.25 N·m（按形状 Wu）', () => {
  const capacity = elasticMomentCapacity(HW300, STEEL, 'Q355')
  assert.ok(capacity)
  relative(capacity.my, 405299.25, 1e-12, 'my')
})

test('抗剪：HW300×300 + Q355 → 腹板方向 fv·Asv = 175e6 × 0.0027 = 4.725e5 N（取小者）', () => {
  const governing = shearCapacity(HW300, STEEL, 'Q355')
  assert.ok(governing !== undefined)
  relative(governing, 472500, 1e-12, 'V（取小者）')
  const outcome = shearCapacityOutcome(HW300, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return
  // Asu = 上下翼缘面积 0.009 m² → 1.575e6 N；Asv = 腹板 0.0027 m² → 4.725e5 N。
  relative(outcome.value.vu, 1575000, 1e-12, 'vu')
  relative(outcome.value.vv, 472500, 1e-12, 'vv')
})

test('抗剪：矩形 20×100 + Q235 → fv·(5/6·A) = 1.2e8 × 1.66667e-3 = 2e5 N', () => {
  const material: MaterialDef = { id: 3, name: 'Q235', kind: 'steel', E: 2.0e11 }
  const result = shearCapacity(RECT_20x100, material, 'Q235')
  assert.ok(result !== undefined)
  relative(result, 200000, 1e-12, 'V')
})

test('显式 properties 缺 Asu/Asv → 抗剪 undefined（不按 5/6·A 兜底）', () => {
  const section: FrameSectionDef = {
    ...HW300,
    properties: { A: 0.0111, Iu: 1.8e-4, Iv: 9.4e-5, J: 1.4e-6 },
  }
  assert.equal(shearCapacity(section, STEEL, 'Q355'), undefined)
  const outcome = shearCapacityOutcome(section, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /Asu/)
  assert.match(outcome.reason, /不会按 5\/6·A 兜底/)
})

/* ───────────────────── 缺失/畸形输入：undefined + 原因 ───────────────────── */

test('牌号查不到 → undefined，原因列出可用牌号（不猜最接近牌号）', () => {
  assert.equal(plasticMomentCapacity(HW300, STEEL, 'Q356'), undefined)
  const outcome = plasticMomentCapacityOutcome(HW300, STEEL, 'Q356')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /Q356/)
  assert.match(outcome.reason, /Q235 \/ Q345 \/ Q355/)
})

test('混凝土材料 → undefined，说明 GB 50017 不适用于混凝土', () => {
  const concrete: MaterialDef = { id: 4, name: 'C30', kind: 'concrete', E: 3.0e10 }
  const outcome = plasticMomentCapacityOutcome(HW300, concrete, 'C30')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /GB 50010-2010/)
  assert.match(outcome.reason, /只适用于钢构件/)
})

test('未知形状 → undefined 且不抛异常（畸形文档也是合法输入）', () => {
  const section: FrameSectionDef = { id: 20, name: '怪截面', shape: 'rect', params: { b: 0.2, h: 0.4 } }
  // 运行期把 shape 改坏：类型系统挡不住外部 JSON。
  const broken = { ...section, shape: 'hexagon' } as unknown as FrameSectionDef
  assert.doesNotThrow(() => plasticMomentCapacity(broken, STEEL, 'Q355'))
  const outcome = plasticMomentCapacityOutcome(broken, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /hexagon/)
  assert.match(outcome.reason, /可用形状/)
})

test('params 含 NaN → undefined 且原因点名参数（不污染下游）', () => {
  const broken: FrameSectionDef = {
    id: 21,
    name: '坏截面',
    shape: 'rect',
    params: { b: Number.NaN, h: 0.4 },
  }
  assert.equal(plasticMomentCapacity(broken, STEEL, 'Q355'), undefined)
  const outcome = plasticMomentCapacityOutcome(broken, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /params\.b/)
  assert.match(outcome.reason, /NaN/)
})

test('厚度超出表范围（>100 mm）→ undefined，不内插/外推', () => {
  const thick: FrameSectionDef = { id: 22, name: '厚板', shape: 'rect', params: { b: 0.2, h: 0.2 } }
  const outcome = plasticMomentCapacityOutcome(thick, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /超出 GB 50017-2017 表 4\.4\.1/)
})

test('截面推不出厚度时取保守厚档，并在输入快照里标记 thicknessAssumed', () => {
  const properties: SectionProperties & { readonly WplU: number; readonly WplV: number } = {
    A: 0.002,
    Iu: 1.6667e-6,
    Iv: 6.6667e-8,
    J: 1.2e-6,
    WplU: 1e-3,
    WplV: 1e-3,
  }
  const section: FrameSectionDef = { id: 23, name: '无厚度信息', shape: 'polygon', params: {}, properties }
  const outcome = plasticMomentCapacityOutcome(section, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return
  // 最厚档：fy=315 MPa（不是默认 ≤16 mm 档的 355）。
  assert.equal(outcome.inputs['thicknessChoice'], 'conservative')
  assert.equal(outcome.inputs['thicknessAssumed'], true)
  relative(outcome.value.my, 315e6 * 1e-3, 1e-12, 'my')
  assert.match(String(outcome.inputs['thicknessBasis']), /保守/)
})
