import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'
import type { FrameSection, StructMaterial } from '@building-in-one/bio-struct-analysis'

import {
  elasticMomentCapacity,
  plasticMomentCapacity,
  plasticMomentCapacityOutcome,
  sectionThicknessMm,
  shearCapacity,
  shearCapacityOutcome,
} from './capacity.ts'
import { steelStrength } from './strengths.ts'
import { iFrameSection, materialOf, rectFrameSection } from './test-support.ts'

/**
 * 承载力函数是**纯乘法**：`M_pl = Wpl·fy`、`M_e = W·f`、`V = fv·As`。
 * 因此每条用例的手算都可以直接写在断言里（参照值独立于实现）。
 *
 * 截面取自形状注册表的闭式公式，而不是把实现算出的数抄回来：
 *  - HW300×300 = `h=300, b=300, tw=10, tf=15 mm`，`WplW = b·tf·(h−tf) + tw·(h−2tf)²/4`
 *    = 0.3×0.015×0.285 + 0.01×0.27²/4 = 1.46475e-3 m³；
 *  - 矩形 20×100 mm：`WplW = b·h²/4`、`WplV = h·b²/4`、`Ww = b·h²/6`、`Wv = h·b²/6`。
 */

const STEEL = materialOf({ id: 'mat-2', name: 'Q355', kind: 'steel', grade: 'Q355', E: 2.06e11 })
const Q235 = materialOf({ id: 'mat-3', name: 'Q235', kind: 'steel', grade: 'Q235', E: 2.0e11 })
const CONCRETE = materialOf({ id: 'mat-4', name: 'C30', kind: 'concrete', grade: 'C30', E: 3.0e10 })

const HW300: FrameSection = iFrameSection('sec-11', 'HW300×300', 'mat-2', {
  height: 0.3,
  flangeWidth: 0.3,
  webThickness: 0.01,
  flangeThickness: 0.015,
})

const RECT_20x100: FrameSection = rectFrameSection('sec-12', '板 20×100', 'mat-3', 0.02, 0.1)

const REGISTRY = createBuiltinSectionShapeRegistry()

function relative(actual: number, expected: number, tolerance: number, label: string): void {
  const error = Math.abs((actual - expected) / expected)
  assert.ok(
    Number.isFinite(actual) && error <= tolerance,
    `${label}：实际 ${actual.toExponential(12)}、期望 ${expected.toExponential(12)}，相对误差 ${error.toExponential(3)} > ${tolerance}`,
  )
}

/* ───────────────────── 塑性弯矩：用户给的验收算例 ───────────────────── */

test('Q355 + HW300×300：M_pl,w = WplW·fy = 1.46475e-3 × 3.55e8 = 5.1998625e5 N·m', () => {
  const capacity = plasticMomentCapacity(HW300, STEEL, 'Q355')
  assert.ok(capacity, '不应缺失：截面与强度都齐全')
  // WplV = 2×[tf·b²/4] + hw·tw²/4 = 2×0.015×0.3²/4 + 0.27×0.01²/4 = 6.8175e-4 m³
  relative(capacity.my, 6.8175e-4 * 3.55e8, 1e-12, 'my')
  relative(capacity.mz, 5.1998625e5, 1e-12, 'mz')
})

test('v10 不等翼缘 I：M_pl 与弹性模量按真实上下翼缘（不用上翼缘冒充）', () => {
  const dimensions = {
    height: 0.4,
    flangeWidth: 0.3,
    webThickness: 0.01,
    flangeThickness: 0.016,
    bottomFlangeWidth: 0.15,
    bottomFlangeThickness: 0.024,
  }
  const section = iFrameSection('sec-asym', 'H400 上300×16 / 下150×24', 'mat-2', dimensions)
  const params = {
    h: dimensions.height,
    b: dimensions.flangeWidth,
    tw: dimensions.webThickness,
    tf: dimensions.flangeThickness,
    bb: dimensions.bottomFlangeWidth,
    tb: dimensions.bottomFlangeThickness,
  }
  const computed = REGISTRY.get('h')!.compute(params)
  const strength = steelStrength('Q355', 24)
  assert.ok(strength)
  const plastic = plasticMomentCapacity(section, STEEL, 'Q355')
  assert.ok(plastic)
  relative(plastic.mz, computed.WplW! * strength.fy, 1e-12, 'mz（真实上下翼缘）')
  relative(plastic.my, computed.WplV! * strength.fy, 1e-12, 'my（真实上下翼缘）')

  const elastic = elasticMomentCapacity(section, STEEL, 'Q355')
  assert.ok(elastic)
  relative(elastic.mz, computed.Ww! * strength.f, 1e-12, 'M_e（真实 Ww）')
  // 厚度分组取较厚的下翼缘 24 mm（fy 仍为 Q355 的 355 MPa 档内）。
  const outcome = plasticMomentCapacityOutcome(section, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (outcome.available) assert.equal(outcome.inputs['thicknessMm'], 24)

  // 只用上翼缘的等翼缘截面结果必须不同。
  const topOnly = REGISTRY.get('h')!.compute({
    h: dimensions.height,
    b: dimensions.flangeWidth,
    tw: dimensions.webThickness,
    tf: dimensions.flangeThickness,
  })
  assert.ok(Math.abs(computed.Ww! - topOnly.Ww!) > 1e-9)
})

test('容量输入快照记录表号、牌号、厚度分组与 fy（计算书可复算）', () => {
  const outcome = plasticMomentCapacityOutcome(HW300, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return

  assert.equal(outcome.inputs['grade'], 'Q355')
  assert.equal(outcome.inputs['fy'], 3.55e8)
  assert.equal(outcome.inputs['fySource'], 'table')
  assert.equal(outcome.inputs['thicknessMm'], 15)
  assert.deepEqual(outcome.inputs['thicknessGroup'], [0, 16])
  assert.match(String(outcome.inputs['strengthTable']), /GB 50017-2017 表 4\.4\.1/)
  assert.equal(outcome.inputs['formula'], 'M_pl,v = WplV·fy；M_pl,w = WplW·fy')
})

test('材料对象给 design.fy（kPa）时优先于规范表，并按 ×1000 换算到 Pa', () => {
  const withDesign = materialOf({
    id: 'mat-2',
    name: 'Q355',
    kind: 'steel',
    grade: 'Q355',
    E: 2.06e11,
    fy: 3.4e8,
  })
  const outcome = plasticMomentCapacityOutcome(HW300, withDesign, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return
  assert.equal(outcome.inputs['fySource'], 'material')
  relative(outcome.value.mz, 1.46475e-3 * 3.4e8, 1e-12, 'mz')
})

test('牌号带质量等级（Q355B）与截面厚度 15 mm → 同一档强度', () => {
  const capacity = plasticMomentCapacity(HW300, STEEL, 'Q355B')
  assert.ok(capacity)
  relative(capacity.mz, 5.1998625e5, 1e-12, 'mz')
})

test('矩形 20×100 mm + Q235：厚度 20 mm → f=205、fy=225 MPa；M_pl 手算', () => {
  const thickness = sectionThicknessMm(RECT_20x100)
  assert.deepEqual(thickness, { mm: 20, basis: '矩形截面较小边 min(b, h)' })

  const capacity = plasticMomentCapacity(RECT_20x100, Q235, 'Q235')
  assert.ok(capacity)
  // WplW = 0.02×0.1²/4 = 5e-5；WplV = 0.1×0.02²/4 = 1e-5
  relative(capacity.my, 1e-5 * 225e6, 1e-12, 'my')
  relative(capacity.mz, 5e-5 * 225e6, 1e-12, 'mz')
  relative(capacity.my, 2250, 1e-12, 'my（手算 2250 N·m）')
  relative(capacity.mz, 11250, 1e-12, 'mz（手算 11250 N·m）')
})

/* ───────────────────── 组合截面 / 钢筋层：显式不支持 ───────────────────── */

const SRC: FrameSection = {
  id: 'sec-src-1',
  name: 'SRC 400×600',
  family: 'frame',
  kind: 'composite',
  composite: { type: 'SRC' },
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-4',
      shape: 'rect',
      width: 0.4,
      height: 0.6,
    },
    {
      id: 'part-2',
      role: 'steel',
      materialId: 'mat-2',
      shape: 'I',
      height: 0.4,
      flangeWidth: 0.2,
      webThickness: 0.02,
      flangeThickness: 0.02,
      bottomFlangeWidth: 0.2,
      bottomFlangeThickness: 0.02,
    },
  ],
}

test('组合截面（SRC/CFST）→ 显式不支持：不用均质公式凑 M_pl', () => {
  const outcome = plasticMomentCapacityOutcome(SRC, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.equal(outcome.code, 'composite-section-unsupported')
  assert.match(outcome.reason, /组合截面（SRC/)
  assert.match(outcome.reason, /显式不支持/)
  assert.equal(elasticMomentCapacity(SRC, STEEL, 'Q355'), undefined)
  assert.equal(shearCapacity(SRC, STEEL, 'Q355'), undefined)
})

const REBAR: FrameSection = {
  id: 'sec-rebar-1',
  name: '钢筋层',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'rebar',
      materialId: 'mat-2',
      shape: 'rebar-layer',
      barDiameter: 0.02,
      barCount: 2,
      positions: [
        [0, 0],
        [0, 0.2],
      ],
    },
  ],
}

test('钢筋层截面 → 显式不支持（GB 50017 的钢构件公式不适用）', () => {
  const outcome = plasticMomentCapacityOutcome(REBAR, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.equal(outcome.code, 'rebar-section-unsupported')
  assert.match(outcome.reason, /钢筋层/)
})

/* ───────────────────── 弹性弯矩与抗剪 ───────────────────── */

test('弹性抗弯：矩形 20×100 + Q235 → Wv·f / Ww·f 手算', () => {
  const capacity = elasticMomentCapacity(RECT_20x100, Q235, 'Q235')
  assert.ok(capacity)
  relative(capacity.my, ((0.1 * 0.02 ** 2) / 6) * 205e6, 1e-12, 'my')
  relative(capacity.mz, ((0.02 * 0.1 ** 2) / 6) * 205e6, 1e-12, 'mz')
})

test('弹性抗弯：HW300×300 + Q355 → 405299.25 N·m（按形状 Ww）', () => {
  const capacity = elasticMomentCapacity(HW300, STEEL, 'Q355')
  assert.ok(capacity)
  relative(capacity.mz, 405299.25, 1e-12, 'mz')
})

test('抗剪：HW300×300 + Q355 → 腹板方向 fv·Asv = 175e6 × 0.0027 = 4.725e5 N（取小者）', () => {
  const governing = shearCapacity(HW300, STEEL, 'Q355')
  assert.ok(governing !== undefined)
  relative(governing, 472500, 1e-12, 'V（取小者）')
  const outcome = shearCapacityOutcome(HW300, STEEL, 'Q355')
  assert.equal(outcome.available, true)
  if (!outcome.available) return
  // Asw = 上下翼缘面积 0.009 m² → 1.575e6 N；Asv = 腹板 0.0027 m² → 4.725e5 N。
  relative(outcome.value.vv, 472500, 1e-12, 'vv')
  relative(outcome.value.vw, 1575000, 1e-12, 'vw')
})

test('抗剪：矩形 20×100 + Q235 → fv·(5/6·A) = 1.2e8 × 1.66667e-3 = 2e5 N', () => {
  const result = shearCapacity(RECT_20x100, Q235, 'Q235')
  assert.ok(result !== undefined)
  relative(result, 200000, 1e-12, 'V')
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
  const outcome = plasticMomentCapacityOutcome(HW300, CONCRETE, 'C30')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /GB 50010-2010/)
  assert.match(outcome.reason, /只适用于钢构件/)
})

test('材料没有 grade → undefined，不从材料名猜牌号', () => {
  const noGrade: StructMaterial = { ...STEEL, grade: undefined } as unknown as StructMaterial
  const outcome = plasticMomentCapacityOutcome(HW300, noGrade, undefined)
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /没有规范牌号/)
  assert.match(outcome.reason, /grade/)
})

test('未知形状 → undefined 且不抛异常（畸形文档也是合法输入）', () => {
  // 运行期把 part 形状改坏：类型系统挡不住外部 JSON。
  const broken = {
    ...RECT_20x100,
    parts: [{ ...RECT_20x100.parts[0]!, shape: 'hexagon' }],
  } as unknown as FrameSection
  assert.doesNotThrow(() => plasticMomentCapacity(broken, STEEL, 'Q355'))
  const outcome = plasticMomentCapacityOutcome(broken, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /hexagon|无法映射|没有内置/)
})

test('几何含 NaN → undefined 且原因点名尺寸，不污染下游', () => {
  const broken = {
    ...RECT_20x100,
    parts: [{ ...RECT_20x100.parts[0]!, width: Number.NaN }],
  } as unknown as FrameSection
  assert.equal(plasticMomentCapacity(broken, STEEL, 'Q355'), undefined)
  const outcome = plasticMomentCapacityOutcome(broken, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /width|不是正的有限数/)
})

test('厚度超出表范围（>100 mm）→ undefined，不内插/外推', () => {
  const thick = rectFrameSection('sec-22', '厚板', 'mat-2', 0.2, 0.2)
  const outcome = plasticMomentCapacityOutcome(thick, STEEL, 'Q355')
  assert.equal(outcome.available, false)
  if (outcome.available) return
  assert.match(outcome.reason, /超出 GB 50017-2017 表 4\.4\.1/)
})
