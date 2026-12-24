/**
 * 抗震构造宽厚比（GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1）单测。
 *
 * 钉住 B-14 修订后的口径：
 *  1. 8.3.2 只在**含地震作用的组合**里施加；非地震组合不产生该判据；
 *  2. 梁腹板限值 `(β − η·ρ)·εk` 随轴压比 ρ 变小到 ≤0 时，公式已超出
 *     表 8.3.2 适用范围：显式 skipped（outOfDomain），不再用 MAX_VALUE
 *     哨兵硬判 fail；翼缘本身超限时结论仍为 fail；
 *  3. 翼缘 / 腹板**分别**判定：任一部分超限即 fail，`inputs` 保留两个 D/C；
 *  4. 轴心角色（弦杆/支撑）不套用梁柱 8.3.2 公式。
 *
 * 用 Q235（fy=235 MPa ⇒ εk=1）让限值就是表 8.3.2 的整数，避免测试自己
 * 复算一套 εk 而掩盖公式错误。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { seismicWidthThicknessCheck } from './checks.ts'
import type { CheckContext } from './checks.ts'
import { steelStrength } from './materials.ts'
import type { SteelStrength } from './materials.ts'
import type { DesignSectionGeometry } from './sections.ts'
import type { SeismicGrade } from './types.ts'

const STRENGTH: SteelStrength =
  steelStrength('Q235', 16) ??
  (() => {
    throw new Error('Q235 t=16 必须在表 4.4.1 里')
  })()

/** 截面几何：只填本判据用到的宽厚比；其余值保证为正（不参与公式）。 */
function sectionOf(options: {
  readonly shape: 'h' | 'box' | 'ring'
  readonly flangeRatio?: number
  readonly webRatio?: number
  readonly diameterRatio?: number
}): DesignSectionGeometry {
  return {
    shape: options.shape,
    sectionForm: 'doubly-symmetric',
    label: '测试截面',
    A: 0.02,
    Wx: 0.001,
    Wy: 0.001,
    ix: 0.1,
    iy: 0.1,
    Ix: 0.001,
    Iy: 0.001,
    thicknessMm: 16,
    height: 0.4,
    flangeThickness: 0.016,
    ...(options.flangeRatio === undefined ? {} : { flangeRatio: options.flangeRatio }),
    ...(options.webRatio === undefined ? {} : { webRatio: options.webRatio }),
    ...(options.diameterRatio === undefined ? {} : { diameterRatio: options.diameterRatio }),
  }
}

function contextOf(options: {
  readonly role: 'column' | 'beam' | 'chord' | 'brace'
  readonly shape: 'h' | 'box' | 'ring'
  readonly flangeRatio?: number
  readonly webRatio?: number
  readonly diameterRatio?: number
  /** 轴力（N，拉为正）；梁的 ρ = max(0, −N/(A·f))。 */
  readonly N?: number
  readonly seismicGrade?: SeismicGrade
  readonly strength?: SteelStrength
  readonly dcLimit?: number
  /** 组合是否含地震作用；本文件测 8.3.2，默认 true。 */
  readonly seismic?: boolean
}): CheckContext {
  const strength = options.strength ?? STRENGTH
  return {
    member: {
      memberId: 1,
      name: '测试构件',
      role: options.role,
      shape: options.shape,
      section: sectionOf(options),
      grade: strength.grade,
      strength,
      elasticModulus: 2.06e11,
      sectionClass: 'S1',
      curveX: 'b',
      curveY: 'b',
      Kx: 1,
      Ky: 1,
      L0x: 4,
      L0y: 4,
      lambdaX: 40,
      lambdaY: 40,
      Cb: 1,
      betaMx: null,
      betaMy: null,
      betaT: null,
      seismicGrade: options.seismicGrade ?? '一级',
      dcLimit: options.dcLimit ?? 1,
      highRise: false,
      length: 4,
    },
    forces: {
      station: 0,
      ratio: 0,
      N: options.N ?? 0,
      Mx: 0,
      My: 0,
      Vy: 0,
      Vz: 0,
    },
    beta: { mx: 1, my: 1, tx: 1, ty: 1, source: '测试' },
    combination: 'C1',
    seismic: options.seismic ?? true,
    considerSeismic: false,
    spanLoadKind: 'none',
  }
}

/** 使梁的轴压比 = rho 的轴力：N = −ρ·A·f。 */
function beamNForRho(rho: number, strength: SteelStrength = STRENGTH): number {
  return -rho * 0.02 * strength.f
}

test('抗震宽厚比：非抗震等级不产生判据', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 5, webRatio: 10, seismicGrade: '非抗震' }),
  )
  assert.equal(result, undefined)
})

test('抗震宽厚比（H 梁）：翼缘与腹板都小 → pass，两个 D/C 都写进 inputs', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 5, webRatio: 30 }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'pass')
  assert.equal(result.id, 'gb50011-2010.8.3.2')
  // 一级：翼缘 9、腹板 (72−120×0)×1 = 72。
  assert.equal(result.inputs['flangeRatio'], undefined, '宽厚比本身由 member.section 读，inputs 不重复')
  assert.equal(result.inputs['flangeLimit'], 9)
  assert.equal(result.inputs['webLimit'], 72)
  assert.equal(result.inputs['flangeDc'], 5 / 9)
  assert.equal(result.inputs['webDc'], 30 / 72)
  assert.equal(result.inputs['flangeOver'], false)
  assert.equal(result.inputs['webOver'], false)
})

test('抗震宽厚比（H 梁）：轴压比 ρ=0.6 使腹板限值恰好为 0 → 超出适用域，显式 skipped', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({
      role: 'beam',
      shape: 'h',
      flangeRatio: 5,
      webRatio: 30,
      N: beamNForRho(0.6),
    }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'skipped', '公式越界不是承载力不足，不能拿 MAX_VALUE 哨兵判 fail')
  assert.equal(result.dc, null)
  assert.equal(result.outOfDomain, true)
  assert.equal(result.inputs['webLimit'], 0)
  assert.equal(result.inputs['webDc'], null)
  assert.equal(result.inputs['flangeOver'], false)
  assert.match(result.reason ?? '', /适用范围/)
})

test('抗震宽厚比（H 梁）：轴压比 ρ=0.8 使腹板限值为负 → 超出适用域 skipped，不拿哨兵判 fail', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({
      role: 'beam',
      shape: 'h',
      flangeRatio: 2,
      webRatio: 10,
      N: beamNForRho(0.8),
    }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'skipped')
  assert.equal(result.dc, null)
  assert.equal(result.outOfDomain, true)
  assert.ok((result.inputs['webLimit'] as number) < 0)
  // 翼缘 D/C 只有 2/9，没有被腹板的负限值带成 fail，也不能被静默放过。
  assert.ok((result.inputs['flangeDc'] as number) < 1)
  assert.equal(result.inputs['flangeOver'], false)
  assert.equal(result.inputs['webDc'], null)
  assert.match(result.reason ?? '', /适用范围/)
})

test('抗震宽厚比：ρ 越界但翼缘本身超限 → 结论明确的翼缘 fail，不因腹板越界整条跳过', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({
      role: 'beam',
      shape: 'h',
      flangeRatio: 20,
      webRatio: 10,
      N: beamNForRho(0.8),
    }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'fail')
  assert.equal(result.inputs['governingRatio'], 'H 梁翼缘 b/t')
  assert.equal(result.inputs['flangeOver'], true)
  assert.equal(result.inputs['webDc'], null)
})

test('抗震宽厚比（H 梁）：腹板独立判定的边界——翼缘超限、腹板通过', () => {
  // 翼缘 20/9 = 2.22 超限；腹板 10/72 = 0.139 通过。
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 20, webRatio: 10 }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'fail')
  assert.equal(result.demand, 20)
  assert.equal(result.capacity, 9)
  assert.equal(result.inputs['governingRatio'], 'H 梁翼缘 b/t')
  assert.equal(result.inputs['flangeOver'], true)
  assert.equal(result.inputs['webOver'], false)
})

test('抗震宽厚比（H 梁）：腹板独立判定的边界——翼缘通过、腹板超限', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 5, webRatio: 100 }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'fail')
  assert.equal(result.demand, 100)
  assert.equal(result.capacity, 72)
  assert.equal(result.inputs['governingRatio'], 'H 梁腹板 h0/tw')
  assert.equal(result.inputs['flangeOver'], false)
  assert.equal(result.inputs['webOver'], true)
})

test('抗震宽厚比（H 柱）：翼缘/腹板分别判定，任一项超限即 fail', () => {
  const flangeFail = seismicWidthThicknessCheck(
    contextOf({ role: 'column', shape: 'h', flangeRatio: 20, webRatio: 10 }),
  )
  assert.ok(flangeFail !== undefined)
  assert.equal(flangeFail.status, 'fail')
  assert.equal(flangeFail.inputs['governingRatio'], 'H 柱翼缘 b/t')

  const webFail = seismicWidthThicknessCheck(
    contextOf({ role: 'column', shape: 'h', flangeRatio: 5, webRatio: 100 }),
  )
  assert.ok(webFail !== undefined)
  assert.equal(webFail.status, 'fail')
  assert.equal(webFail.inputs['governingRatio'], 'H 柱腹板 h0/tw')
})

test('抗震宽厚比（箱形梁）：轴压比使腹板限值 ≤ 0 时显式 skipped（超出适用域）', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({
      role: 'beam',
      shape: 'box',
      flangeRatio: 5,
      webRatio: 10,
      N: beamNForRho(0.8),
    }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'skipped')
  assert.equal(result.dc, null)
  assert.equal(result.outOfDomain, true)
  assert.ok((result.inputs['webLimit'] as number) <= 0)
  assert.equal(result.inputs['flangeOver'], false)
})

test('抗震宽厚比：只在含地震作用的组合里施加（非地震组合不产生判据）', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 5, webRatio: 30, seismic: false }),
  )
  assert.equal(result, undefined)
})

test('抗震宽厚比：轴心角色（弦杆/支撑）不套用梁柱 8.3.2，显式 skipped 说明', () => {
  for (const role of ['chord', 'brace'] as const) {
    const result = seismicWidthThicknessCheck(
      contextOf({ role, shape: 'h', flangeRatio: 5, webRatio: 30 }),
    )
    assert.ok(result !== undefined)
    assert.equal(result.status, 'skipped')
    assert.match(result.reason ?? '', /轴心|桁架|支撑/)
  }
})

test('抗震宽厚比（圆管）：径厚比判据保留，限值正常时 D/C 正确', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'ring', diameterRatio: 25 }),
  )
  assert.ok(result !== undefined)
  assert.equal(result.status, 'pass')
  assert.equal(result.capacity, 50)
  assert.equal(result.dc, 0.5)
})

test('抗震宽厚比：D/C 限值更严时按用户限值 fail（构造判据仍逐条比较）', () => {
  const result = seismicWidthThicknessCheck(
    contextOf({ role: 'beam', shape: 'h', flangeRatio: 5, webRatio: 30, dcLimit: 0.2 }),
  )
  assert.ok(result !== undefined)
  // 最大 D/C = 30/72 = 0.4167 > 0.2。
  assert.equal(result.status, 'fail')
  assert.ok((result.dc ?? 0) > 0.2)
})
