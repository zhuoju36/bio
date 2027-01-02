import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { AnalysisModel } from './model.ts'
import { staticResultOf } from './solver.ts'
import type { CaseResult, ElementEndForceBasis, SolveResult } from './solver.ts'
import {
  compositeStressScaleOf,
  elementStressExtremes,
  frameStressComponents,
  maxNormalStressByCase,
} from './stress.ts'
import type {
  ElementStressComplete,
  ElementStressExtremes,
  ElementStressSkipped,
  FrameStressComponentValues,
} from './stress.ts'

/**
 * 端力 → 截面应力测试。
 *
 * 两条原则：
 *  1. **每个期望值都要能说清为什么**：下面各用例先写解析式，再断言；
 *     硬编码的数字都来自 `σ = N/A ± M·c/I`、`τ = V/A_s`；
 *  2. **符号必须有对拍**：端力是"节点作用在单元上的力"，直接拿 local[4]/[5]
 *     当弯矩会把拉/压纤维整体对调。第 3–6 条用例用"同一弯矩在 i / j 端"与
 *     "轴力叠加"两种方式把 s 端的符号钉住，错了必然失败。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

/** 300×600 矩形（宽 0.3 沿 u、高 0.6 沿 v）——与派生出来的真实 props 同款数值。 */
const AREA = 0.3 * 0.6
const IW = (0.3 * 0.6 ** 3) / 12 // 绕 w（宽 b）强轴 5.4e-3 m⁴ (SAP I33)
const IV = (0.6 * 0.3 ** 3) / 12 // 绕 v（高 h）弱轴 1.35e-3 m⁴ (SAP I22)
const CW = 0.3 / 2 // w 向最远纤维 0.15 m
const CV = 0.6 / 2 // v 向最远纤维 0.3 m
const WW = IW / CV
const WV = IV / CW
const SHEAR_FACTOR = 5 / 6
const ASV = SHEAR_FACTOR * AREA
const ASW = SHEAR_FACTOR * AREA

/**
 * 默认截面 props：SAP2000 `(u, v, w)` 局部轴：
 * `bDir（w）= -Y`、`hDir（v）= +Z`（水平梁沿 +X 时的默认方向）。
 */
const BASE_PROPS: Readonly<Record<string, unknown>> = {
  A: AREA,
  Iv: IV,
  Iw: IW,
  Wv: WV,
  Ww: WW,
  Asv: ASV,
  Asw: ASW,
  bDir: [0, -1, 0],
  hDir: [0, 0, 1],
  principalAngle: 0,
}

/** 一根沿 +X 的 6 m 梁（结点 1→2），默认 300×600。 */
function beamAlongX(props: Readonly<Record<string, unknown>> = BASE_PROPS): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d', nodes: [1, 2], props }],
  }
}

/** 12 元局部端力：只给需要的下标，其余为 0。 */
function force12(components: Partial<Record<number, number>>): number[] {
  const values = new Array<number>(12).fill(0)
  for (const [index, value] of Object.entries(components)) {
    values[Number(index)] = value ?? 0
  }
  return values
}

/** 端力夹具的一个切段；缺省是 frame3d 局部 12 元组的正常情形。 */
interface EndForceFixture {
  readonly id: number
  readonly values: readonly number[]
  /** 单元类型，缺省 `'frame3d'`。 */
  readonly type?: string
  /** 端力口径，缺省 `'local'`。 */
  readonly basis?: ElementEndForceBasis
}

/** 把（单元 id, 端力）组装成 CSR 端力结果。 */
function caseFrom(elements: readonly EndForceFixture[]): CaseResult {
  const values: number[] = []
  const offsets: number[] = [0]
  for (const element of elements) {
    values.push(...element.values)
    offsets.push(values.length)
  }
  return {
    localEndForces: {
      values: Float64Array.from(values),
      offsets: Uint32Array.from(offsets),
      elementIds: Uint32Array.from(elements.map((element) => element.id)),
      bases: elements.map((element) => element.basis ?? 'local'),
      types: elements.map((element) => element.type ?? 'frame3d'),
    },
  }
}

/** 单单元、单工况。 */
function single(values: readonly number[]): CaseResult {
  return caseFrom([{ id: 1, values }])
}

/** 把（单元 id, 端力）组装成**非线性参考工况**的端力结果（globalEndForces）。 */
function globalCaseFrom(elements: readonly EndForceFixture[]): CaseResult {
  const table = caseFrom(elements).localEndForces
  if (table === undefined) throw new Error('夹具生成失败：端力表缺省')
  return { globalEndForces: table }
}

/** 断言并收窄出"成功"分支（`skipped` 情形失败时打印原因）。 */
function expectComplete(item: ElementStressExtremes | undefined): ElementStressComplete {
  assert.ok(item !== undefined, '应有单元结果')
  if (item.skipped !== undefined) assert.fail(`期望有数值，实际被跳过：${item.skipped}`)
  return item
}

/** 断言并收窄出"跳过"分支。 */
function expectSkipped(item: ElementStressExtremes | undefined): ElementStressSkipped {
  assert.ok(item !== undefined, '应有单元结果')
  if (item.skipped === undefined) assert.fail('期望被跳过，实际给了数值')
  return item
}

/** 相对误差断言（手算值通常有 1e-12 量级的十进制舍入）。 */
function checkClose(actual: number, expected: number, label: string): void {
  const tolerance = 1e-9 * Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：计算 ${actual}，手算 ${expected}（容差 ${tolerance}）`,
  )
}

/** 取夹具有效的应力结果。 */
function stressOf(
  values: readonly number[],
  props: Readonly<Record<string, unknown>> = BASE_PROPS,
): ElementStressComplete {
  return expectComplete(elementStressExtremes(beamAlongX(props), single(values))[0])
}

/**
 * 新 IR（派生 v16 起）的截面 props 夹具：局部 y/z 系**直接给** `Iy/Iz/Iyz`。
 *
 * `bDir/hDir` 是绕杆轴转 `beta` 后的设计者摆放方向；惯性积按
 * `Iyz = (Iu − Iv)·sinβ·cosβ`（`+∫y·z dA`，与内核同一定义）。
 */
function orientedProps(beta: number): Record<string, unknown> {
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  return {
    ...BASE_PROPS,
    hDir: [0, -sin, cos],
    bDir: [0, -cos, -sin],
    Iv: IV * cos * cos + IW * sin * sin,
    Iw: IW * cos * cos + IV * sin * sin,
    Ivw: (IW - IV) * sin * cos,
    IvStar: IV,
    IwStar: IW,
    sectionAngle: beta,
  }
}

/** 手算四角纤维的局部坐标（与实现同一取法：bDir/hDir 已转 beta，cU/cV 不变）。 */
function cornerCoords(beta: number): readonly { readonly v: number; readonly w: number }[] {
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const hDir = [0, -sin, cos] as const
  const bDir = [0, -cos, -sin] as const
  const corners: { readonly v: number; readonly w: number }[] = []
  for (const signV of [1, -1] as const) {
    for (const signW of [1, -1] as const) {
      const vCoord = signV * CV
      const wCoord = signW * CW
      corners.push({
        v: vCoord * hDir[2] + wCoord * bDir[2],
        w: vCoord * -hDir[1] + wCoord * -bDir[1],
      })
    }
  }
  return corners
}

/**
 * 手算含 `Iyz` 耦合的弯曲正应力（本文件口径，见 `stress.ts` 文件头）：
 *
 * ```text
 *   σ = (I_z·M_y + I_yz·M_z)/K · z − (I_y·M_z + I_yz·M_y)/K · y,  K = I_y·I_z − I_yz²
 * ```
 */
function coupledBending(
  moment: { readonly mv: number; readonly mw: number },
  point: { readonly v: number; readonly w: number },
  inertia: { readonly Iv: number; readonly Iw: number; readonly Ivw: number },
): number {
  const { Iv, Iw, Ivw } = inertia
  const K = Iv * Iw - Ivw * Ivw
  return ((Iw * moment.mv + Ivw * moment.mw) * point.w - (Iv * moment.mw + Ivw * moment.mv) * point.v) / K
}

/** 相对误差断言（按 ``expected`` 的量级；`expected = 0` 请用绝对断言）。 */
function checkRelative(actual: number, expected: number, tolerance: number, label: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
  assert.ok(
    error <= tolerance,
    `${label}：计算 ${actual}，期望 ${expected}（相对误差 ${error.toExponential(3)}，容差 ${tolerance}）`,
  )
}

/** 断言并收窄出"含 Iyz 耦合"的极值（成功结果必须给出）。 */
function expectWithIvw(item: ElementStressComplete): {
  readonly min: number
  readonly max: number
  readonly minEnd: 'i' | 'j'
  readonly maxEnd: 'i' | 'j'
} {
  const value = item.normalWithIvw
  assert.ok(value !== undefined, '成功结果必须给出含 Ivw 耦合的四角极值')
  return value
}

/* ─────────────────────────── 轴力 ─────────────────────────── */

test('纯轴拉：σ = P/A，两端相等，弯曲与剪应力为 0', () => {
  const P = 180e3
  // 两端的轴向分量等值反号（单元力平衡）：N = −local[0] = +local[6] = +P。
  const s = stressOf(force12({ 0: -P, 6: P }))
  // N = +P（拉正）⇒ σ = 180e3 / 0.18 = 1.0e6 Pa。
  const expected = P / AREA
  checkClose(s.axialMin, expected, 'axialMin')
  checkClose(s.axialMax, expected, 'axialMax')
  // 无弯矩：逐轴与四角都只剩 N/A。
  assert.equal(s.bending.length, 2, '固定给 v / w 两项')
  assert.deepEqual(
    s.bending.map((item) => item.axis),
    ['v', 'w'],
  )
  for (const item of s.bending) {
    checkClose(item.min, expected, `bending.${item.axis}.min`)
    checkClose(item.max, expected, `bending.${item.axis}.max`)
  }
  checkClose(s.normalMin, expected, 'normalMin')
  checkClose(s.normalMax, expected, 'normalMax')
  assert.equal(s.shearMax, 0, '无剪力 ⇒ τ = 0')
})

test('轴压：N = −local[0]（i 端取反），σ 为负', () => {
  const P = 180e3
  // i 端节点把单元往 +x 推 ⇒ 单元受压；N = −local[0] = −180e3。
  const s = stressOf(force12({ 0: P, 6: -P }))
  const expected = -P / AREA
  checkClose(s.axialMin, expected, 'axialMin')
  checkClose(s.axialMax, expected, 'axialMax')
  checkClose(s.normalMin, expected, 'normalMin')
  checkClose(s.normalMax, expected, 'normalMax')
})

/* ─────────────────────────── 弯曲与符号 ─────────────────────────── */

test('纯弯（i 端绕局部 v）：四角极值 = ±M·c_w/I_v，端为 i', () => {
  const M = 54e3
  const s = stressOf(force12({ 4: M }))
  // 截面内力 M_v = −local[4]；I_v = h·b³/12；最远纤维 c_w = 0.15。
  const outer = (M * CW) / IV
  checkClose(outer, 6e6, '手算极值')
  const vAxis = s.bending[0]!
  assert.equal(vAxis.axis, 'v')
  checkClose(vAxis.min, -outer, 'bending.v.min')
  checkClose(vAxis.max, outer, 'bending.v.max')
  assert.equal(vAxis.minEnd, 'i')
  assert.equal(vAxis.maxEnd, 'i')
  const wAxis = s.bending[1]!
  assert.equal(wAxis.axis, 'w')
  checkClose(wAxis.min, 0, 'bending.w.min')
  checkClose(wAxis.max, 0, 'bending.w.max')
  checkClose(s.normalMin, -outer, 'normalMin')
  checkClose(s.normalMax, outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'i')
  assert.equal(s.normalMaxEnd, 'i')
})

test('纯弯（j 端绕局部 v）：j 端弯矩取 +local[10]，极值端为 j', () => {
  const M = 54e3
  const s = stressOf(force12({ 10: M }))
  const outer = (M * CW) / IV
  checkClose(s.normalMin, -outer, 'normalMin')
  checkClose(s.normalMax, outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'j')
  assert.equal(s.normalMaxEnd, 'j')
  checkClose(s.axialMin, 0, 'axialMin')
})

test('偏心受压（i 端）：σ = N/A ± M_w·c_v/I_w，min/max 与手算一致（钉住 i 端符号）', () => {
  const P = 180e3
  const M = 54e3
  const s = stressOf(force12({ 0: P, 6: -P, 5: M }))
  const axial = -P / AREA
  const outer = (M * CV) / IW
  checkClose(axial, -1e6, '手算轴应力')
  checkClose(outer, 3e6, '手算弯曲极值')

  const wAxis = s.bending[1]!
  assert.equal(wAxis.axis, 'w')
  checkClose(wAxis.min, axial - outer, 'bending.w.min')
  checkClose(wAxis.max, axial + outer, 'bending.w.max')
  const vAxis = s.bending[0]!
  checkClose(vAxis.min, axial, 'bending.v.min（无 v 向弯矩）')
  checkClose(vAxis.max, axial, 'bending.v.max')
  checkClose(s.normalMin, axial - outer, 'normalMin')
  checkClose(s.normalMax, axial + outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'i')
  assert.equal(s.normalMaxEnd, 'i')
})

test('偏心受拉（j 端）：j 端弯矩取 +local[11]，min/max 与 i 端一致符号规则', () => {
  const P = 180e3
  const M = 54e3
  const s = stressOf(force12({ 0: -P, 6: P, 11: M }))
  const axial = P / AREA
  const outer = (M * CV) / IW
  checkClose(s.axialMin, axial, 'axialMin')
  checkClose(s.axialMax, axial, 'axialMax')
  checkClose(s.normalMin, axial - outer, 'normalMin')
  checkClose(s.normalMax, axial + outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'j')
  assert.equal(s.normalMaxEnd, 'j')
})

test('双向弯曲：逐轴给单向极值，四角给二者组合后的总极值', () => {
  const Mv = 27e3
  const Mw = 54e3
  const s = stressOf(force12({ 4: Mv, 5: Mw }))
  for (const item of s.bending) {
    checkClose(item.min, -3e6, `bending.${item.axis}.min`)
    checkClose(item.max, 3e6, `bending.${item.axis}.max`)
  }
  checkClose(s.normalMin, -6e6, 'normalMin（两向叠加）')
  checkClose(s.normalMax, 6e6, 'normalMax（两向叠加）')
  assert.ok(
    Math.abs(s.normalMax) > Math.abs(s.bending[0]!.max),
    '四角组合必须体现两个方向叠加，而不是逐轴最大值',
  )
})

test('Iv/Iw 投影：bDir/hDir 绕杆轴转 30° 后惯性矩与纤维坐标都按投影算', () => {
  const theta = Math.PI / 6
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const props = { ...BASE_PROPS, hDir: [0, -s, c], bDir: [0, -c, -s] }

  const iv = IV * c * c + IW * s * s
  const iw = IW * c * c + IV * s * s
  checkClose(iv + iw, IV + IW, '垂直轴定理 I_v + I_w = Iv0 + Iw0')

  const M = 54e3
  const result = stressOf(force12({ 5: M }), props)

  const det = iv * iw - ((IW - IV) * s * c) ** 2
  const outer = (M * (iv * (CV * c + CW * s) + (IW - IV) * s * c * (CW * c + CV * s))) / det
  assert.ok(outer > 0)
  const vAxis = result.bending[0]!
  checkClose(vAxis.max, (M * s * CW) / IV, 'bending.v.max（M·hDir 投影）')
  const wAxis = result.bending[1]!
  checkClose(wAxis.max, (M * c * CV) / IW, 'bending.w.max（M·bDir 投影）')
})

/* ─────────────────────────── 惯性积 Ivw ─────────────────────────── */

test('Ivw = 0 逐位退化：显式 0 与不写该键、投影路径都 deepEqual', () => {
  const values = force12({ 4: -27e3, 5: 54e3 })
  const legacy = stressOf(values)
  const explicitZero = stressOf(values, { ...BASE_PROPS, Ivw: 0 })
  assert.deepEqual(explicitZero, legacy, 'Ivw 显式 0 与不写该键必须逐位相同')
  assert.deepEqual(
    legacy.normalWithIvw,
    {
      min: legacy.normalMin,
      max: legacy.normalMax,
      minEnd: legacy.normalMinEnd,
      maxEnd: legacy.normalMaxEnd,
    },
    '无耦合时含耦合字段必须等于旧字段',
  )
})

test('纯弯耦合：β=30° 矩形只加 M_w → 极值在斜角纤维，与耦合公式对拍（<1e-12）', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const Iv = props['Iv'] as number
  const Iw = props['Iw'] as number
  const Ivw = props['Ivw'] as number
  assert.ok(Ivw > 0, 'Iw > Iv、β=30° ⇒ Ivw 为正')

  const M = 54e3
  const s = stressOf(force12({ 5: -M }), props)
  const inertia = { Iv, Iw, Ivw }
  const corners = cornerCoords(beta)
  const expected = corners.map((point) => coupledBending({ mv: 0, mw: M }, point, inertia))
  const expectedMax = Math.max(...expected)
  const expectedMin = Math.min(...expected)

  const withIvw = expectWithIvw(s)
  checkRelative(withIvw.max, expectedMax, 1e-12, '含耦合 normalMax')
  checkRelative(withIvw.min, expectedMin, 1e-12, '含耦合 normalMin')
  assert.equal(withIvw.maxEnd, 'i', '纯弯极值在 i 端')
  assert.equal(withIvw.minEnd, 'i')

  const controlling = corners[expected.indexOf(expectedMax)]!
  assert.ok(
    Math.abs(controlling.v) > 1e-3 && Math.abs(controlling.w) > 1e-3,
    `极值点必须是斜角纤维，实际 v=${controlling.v}、w=${controlling.w}`,
  )
  assert.ok(
    Math.abs(withIvw.max) > 1.3 * Math.abs(s.normalMax),
    `耦合必须显著改变极值：含耦合 ${withIvw.max} vs 忽略耦合 ${s.normalMax}`,
  )
  checkRelative(s.bending[1]!.max, (M * Math.cos(beta) * CV) / IW, 1e-12, 'bending.w.max 不变')
})

test('双向弯矩 + Ivw：四角极值走完整耦合公式', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const inertia = {
    Iv: props['Iv'] as number,
    Iw: props['Iw'] as number,
    Ivw: props['Ivw'] as number,
  }
  const mv = 25e3
  const mw = 40e3
  const s = stressOf(force12({ 4: -mv, 5: -mw }), props)
  const corners = cornerCoords(beta)
  const expected = corners.map((point) => coupledBending({ mv, mw }, point, inertia))
  const withIvw = expectWithIvw(s)
  checkRelative(withIvw.max, Math.max(...expected), 1e-12, '含耦合 normalMax')
  checkRelative(withIvw.min, Math.min(...expected), 1e-12, '含耦合 normalMin')
  const coupledSpan = withIvw.max - withIvw.min
  const decoupledSpan = s.normalMax - s.normalMin
  assert.ok(
    Math.abs(coupledSpan - decoupledSpan) > 1e3,
    `耦合与解耦的极值跨度必须不同：${coupledSpan} vs ${decoupledSpan}`,
  )
})

test('非正定截面（Iv·Iw ≤ Ivw²）→ skipped，原因可读（物理上不可能，不硬算）', () => {
  for (const Ivw of [2e-3, 1e-3]) {
    const props = { ...BASE_PROPS, Iv: 1e-3, Iw: 1e-3, Ivw }
    const item = expectSkipped(
      elementStressExtremes(beamAlongX(props), single(force12({ 5: -54e3 })))[0],
    )
    assert.match(item.skipped, /非正定/)
    assert.match(item.skipped, /Iv·Iw/)
    assert.match(item.skipped, /Iv=/)
    assert.match(item.skipped, /Iw=/)
    assert.match(item.skipped, /Ivw=/)
    assert.match(item.skipped, /物理上必须/)
  }
})

test('有 sectionAngle 却没有 Ivw → skipped 并提示重新派生', () => {
  const props = { ...BASE_PROPS, sectionAngle: Math.PI / 6 }
  const item = expectSkipped(
    elementStressExtremes(beamAlongX(props), single(force12({ 5: -54e3 })))[0],
  )
  assert.match(item.skipped, /sectionAngle/)
  assert.match(item.skipped, /惯性积 Ivw/)
  assert.match(item.skipped, /按 Ivw = 0 算会丢掉耦合项/)
  assert.match(item.skipped, /重新派生/)
})

test('principalAngle ≠ 0 不再是障碍：props 带 Ivw 时按耦合公式照常算', () => {
  const beta = Math.PI / 6
  const props: Record<string, number> = { ...orientedProps(beta), principalAngle: beta }
  const s = stressOf(force12({ 5: -54e3 }), props)
  const inertia = {
    Iv: props['Iv'] as number,
    Iw: props['Iw'] as number,
    Ivw: props['Ivw'] as number,
  }
  const expected = cornerCoords(beta).map((point) =>
    coupledBending({ mv: 0, mw: 54e3 }, point, inertia),
  )
  const withIvw = expectWithIvw(s)
  checkRelative(withIvw.max, Math.max(...expected), 1e-12, '有 Ivw 时 principalAngle 不阻断')
})

test('局部系 Iv/Iw 缺一 → skipped（不静默补另一个）', () => {
  const item = expectSkipped(
    elementStressExtremes(beamAlongX({ ...BASE_PROPS, Iv: undefined }), single(force12({})))[0],
  )
  assert.match(item.skipped, /缺 Iv/)
})

test('Ivw 非有限数（NaN / Infinity / 字符串）→ skipped，不交给公式', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '1e-4'] as unknown as number[]) {
    const item = expectSkipped(
      elementStressExtremes(
        beamAlongX({ ...BASE_PROPS, Iv: IV, Iw: IW, Ivw: bad }),
        single(force12({})),
      )[0],
    )
    assert.match(item.skipped, /Ivw/)
    assert.match(item.skipped, /有限数/)
  }
})

test('浮点残差：|Ivw| ≤ 1e-12·√(Iv·Iw) 按 0 处理（与显式 0 逐位相同）', () => {
  const values = force12({ 5: -54e3 })
  const base = { ...BASE_PROPS, Iv: IV, Iw: IW }
  const residual = 1e-20
  assert.ok(residual <= 1e-12 * Math.sqrt(IV * IW), '测试前提：残差低于阈值')
  assert.deepEqual(
    stressOf(values, { ...base, Ivw: residual }),
    stressOf(values, { ...base, Ivw: 0 }),
    '残差按 0 处理时必须与显式 0 逐位一致',
  )
})

/* ─────────────────────────── 剪力 ─────────────────────────── */

test('剪力：τ = |local[1]|/Asv（局部 v 向，i 端）', () => {
  const V = 45e3
  const s = stressOf(force12({ 1: V }))
  checkClose(s.shearMax, V / ASV, 'shearMax')
  assert.equal(s.shearMaxEnd, 'i')
})

test('剪力：V_w 用 Asw；j 端取 |local[7]|，端标为 j', () => {
  const s1 = stressOf(force12({ 2: 45e3 }))
  checkClose(s1.shearMax, 45e3 / ASW, 'shearMax（V_w）')

  const s2 = stressOf(force12({ 7: -90e3 }))
  checkClose(s2.shearMax, 90e3 / ASV, 'shearMax（j 端）')
  assert.equal(s2.shearMaxEnd, 'j')
})

test('缺 Asv/Asw：按 5/6·A 近似并在 approximations 里标注', () => {
  const props: Record<string, unknown> = { ...BASE_PROPS, A: 0.24 }
  delete props['Asv']
  delete props['Asw']
  const V = 45e3
  const s = stressOf(force12({ 1: V }), props)
  checkClose(s.shearMax, V / (SHEAR_FACTOR * 0.24), 'shearMax（κ·A 近似）')
  assert.ok(s.approximations !== undefined, '用了近似就必须标注')
  assert.ok(
    s.approximations.some((note) => note.includes('5/6')),
    `近似说明应写明 5/6·A：${s.approximations.join('；')}`,
  )
})

/* ─────────────────────────── 跳过（不产出数值） ─────────────────────────── */

test('端力缺省：整条结果 skipped，原因可读（不把没算当成 0）', () => {
  const items = elementStressExtremes(beamAlongX(), {})
  const item = expectSkipped(items[0])
  assert.match(item.skipped, /没有局部端力/)
  assert.match(item.skipped, /不等于"端力为零"/)
})

test('组合缺端力：skipped 原因带上求解器给的 omission 说明', () => {
  const items = elementStressExtremes(beamAlongX(), {
    localEndForcesOmission: {
      reason: '来源工况「恒载」没有局部端力，无法叠加',
      sourceCases: ['恒载'],
    },
  })
  const item = expectSkipped(items[0])
  assert.match(item.skipped, /没有局部端力/)
  assert.match(item.skipped, /恒载/, '要能看出缺的是哪个来源工况')
})

test('shell4 单元（bases=global）：skipped 并说明端力是全局节点分量', () => {
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [{ id: 7, type: 'shell4', nodes: [1, 2, 3, 4], props: { thickness: 0.2 } }],
  }
  const items = elementStressExtremes(
    model,
    caseFrom([{ id: 7, values: new Array(24).fill(0), type: 'shell4', basis: 'global' }]),
  )
  const item = expectSkipped(items[0])
  assert.equal(item.elementId, 7)
  assert.match(item.skipped, /全局节点分量/, '要说明为什么不能恢复应力')
  assert.match(item.skipped, /bases='global'/, '要指出判据来自端力表的口径标记')
  assert.match(item.skipped, /shell4/, '要点名单元类型')
  assert.match(item.skipped, /局部 12 元组/, '要说清直接按局部元组读的后果')
})

test('frame3d 但端力口径是 global：skipped（只接受局部口径的端力）', () => {
  // 类型对得上 frame3d、段长也正好 12，但 bases 说是全局节点分量——
  // 这时 12 个数字不是局部 12 元组，按下标读会得到完全错误的应力。
  const item = expectSkipped(
    elementStressExtremes(
      beamAlongX(),
      caseFrom([{ id: 1, values: force12({ 4: -54e3 }), basis: 'global' }]),
    )[0],
  )
  assert.match(item.skipped, /全局节点分量/)
  assert.match(item.skipped, /bases='global'/)
  assert.match(item.skipped, /局部 12 元组/)
})

test('非 frame3d 但 bases=local：按单元类型 skipped（不套 12 元组公式）', () => {
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [{ id: 3, type: 'truss3d', nodes: [1, 2], props: { A: 0.01, E: 2e11 } }],
  }
  const item = expectSkipped(
    elementStressExtremes(model, caseFrom([{ id: 3, values: new Array(6).fill(0), type: 'truss3d' }]))[0],
  )
  assert.match(item.skipped, /未支持该单元类型的应力恢复/)
  assert.match(item.skipped, /truss3d/)
})

test('端力表的 bases 长度与 elementIds 不一致：整表 skipped（不静默按 local 读）', () => {
  const broken: CaseResult = {
    localEndForces: {
      values: Float64Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
      offsets: Uint32Array.from([0, 6, 12]),
      elementIds: Uint32Array.from([1, 2]),
      // 刻意坏：两个单元只给一个口径标记，无法判断哪一段是什么坐标。
      bases: ['local'],
      types: ['frame3d', 'frame3d'],
    },
  }
  const item = expectSkipped(elementStressExtremes(beamAlongX(), broken)[0])
  assert.match(item.skipped, /bases 长度 1/)
  assert.match(item.skipped, /elementIds 长度 2/)
  assert.match(item.skipped, /每个单元必须恰好有一个口径标记/)
  assert.match(item.skipped, /具体原因/, '要把来源级原因透出来，而不是只说"没有端力"')
})

test('端力表没有 bases/types（旧缓存形状）：整表 skipped，不抛 TypeError', () => {
  // 刻意用断言构造"新契约之前的形状"：外部缓存/第三方求解器可能只给三件套。
  // 断言说明：这是刻意的坏输入，验的是结果层对畸形输入的防线（不崩、给原因）。
  const legacy = {
    localEndForces: {
      values: Float64Array.from(force12({})),
      offsets: Uint32Array.from([0, 12]),
      elementIds: Uint32Array.from([1]),
    },
  } as unknown as CaseResult

  const item = expectSkipped(elementStressExtremes(beamAlongX(), legacy)[0])
  assert.match(item.skipped, /口径标记与单元数不符|bases 长度 undefined/)
  assert.match(item.skipped, /具体原因/)
})

test('梁 + 板混合端力表：梁照常恢复应力，板按全局分量 skipped（逐单元判口径）', () => {
  const P = 180e3
  // 单元 1：正常 frame3d 局部 12 元组（纯轴拉）；单元 2：shell4 的全局 24 元组。
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: BASE_PROPS },
      { id: 2, type: 'shell4', nodes: [1, 2, 3, 4], props: { thickness: 0.2 } },
    ],
  }
  const result = caseFrom([
    { id: 1, values: force12({ 0: -P, 6: P }) },
    { id: 2, values: new Array<number>(24).fill(7), type: 'shell4', basis: 'global' },
  ])
  const items = elementStressExtremes(model, result)

  const beam = expectComplete(items[0])
  assert.equal(beam.elementId, 1)
  checkClose(beam.axialMax, P / AREA, '梁的轴力应力')

  const plate = expectSkipped(items[1])
  assert.equal(plate.elementId, 2)
  assert.match(plate.skipped, /全局节点分量/)
})

/* ─────────────── 非线性参考工况（globalEndForces）的局部段 ─────────────── */

test('塑性铰（frame3d-plastic，globalEndForces + bases=local）能恢复应力', () => {
  // 塑性铰的端力在另一套字段里，但口径与 frame3d 相同：局部 12 元组。
  // 只读 localEndForces 会把这条结果误判成"没有端力"（审计缺陷）。
  const P = 250e3
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d-plastic', nodes: [1, 2], props: BASE_PROPS }],
  }
  const result = globalCaseFrom([
    // 纯轴拉：j 端 +local[6] 是拉力（N = +local[6]）。
    { id: 1, values: force12({ 0: -P, 6: P }), type: 'frame3d-plastic' },
  ])

  const stress = expectComplete(elementStressExtremes(model, result)[0])
  assert.equal(stress.elementId, 1)
  checkClose(stress.axialMax, P / AREA, '轴力应力')
  checkClose(stress.normalMax, P / AREA, '纯轴拉时合总正应力 = N/A')
  checkClose(stress.normalMin, P / AREA, '纯轴拉时两端四角纤维同为拉')
})

test('共旋梁柱（frame3d-corotational，globalEndForces + bases=local）能恢复应力', () => {
  const P = 250e3
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [{ id: 1, type: 'frame3d-corotational', nodes: [1, 2], props: BASE_PROPS }],
  }
  const result = globalCaseFrom([
    // 纯轴拉：j 端 +local[6] 是拉力（N = +local[6]）。
    { id: 1, values: force12({ 0: -P, 6: P }), type: 'frame3d-corotational' },
  ])

  const stress = expectComplete(elementStressExtremes(model, result)[0])
  assert.equal(stress.elementId, 1)
  checkClose(stress.axialMax, P / AREA, '共旋梁柱轴力应力')
  checkClose(stress.normalMax, P / AREA, '纯轴拉时合总正应力 = N/A')
  checkClose(stress.normalMin, P / AREA, '纯轴拉时两端四角纤维同为拉')
})

test('global 口径段（旧内核共旋，globalEndForces + bases=global）：skipped 且原因准确，不说"求解器未返回"', () => {
  // 这里刻意构造旧内核把共旋标成 global 的形状：全局分量不能套局部 12 元组公式，
  // 但**确实返回了端力**。修复后的适配层会把共旋标成 local（见 solver.test.ts）。
  const result = globalCaseFrom([
    {
      id: 1,
      values: new Array<number>(12).fill(3),
      type: 'frame3d-corotational',
      basis: 'global',
    },
  ])
  const item = expectSkipped(elementStressExtremes(beamAlongX(), result)[0])

  assert.match(item.skipped, /全局节点分量/)
  assert.match(item.skipped, /bases='global'/)
  assert.match(item.skipped, /frame3d-corotational/)
  assert.match(item.skipped, /局部 12 元组/)
  assert.equal(
    /求解器未返回/.test(item.skipped),
    false,
    '端力确实在 globalEndForces 里，不能写成"求解器未返回"',
  )
})

test('两个端力来源都缺省：原因说"结果里没有局部端力"，不说"求解器未返回"', () => {
  const item = expectSkipped(elementStressExtremes(beamAlongX(), {})[0])

  assert.match(item.skipped, /没有局部端力/)
  assert.match(item.skipped, /localEndForces/)
  assert.match(item.skipped, /globalEndForces/)
  assert.match(item.skipped, /不等于"端力为零"/)
  assert.equal(/求解器未返回/.test(item.skipped), false)
})

test('同一非线性结果里塑性铰与 global 口径段（旧内核共旋）混用：塑性铰算出应力、global 段 skipped', () => {
  const P = 120e3
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [12, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d-plastic', nodes: [1, 2], props: BASE_PROPS },
      { id: 2, type: 'frame3d-corotational', nodes: [2, 3], props: BASE_PROPS },
    ],
  }
  const items = elementStressExtremes(
    model,
    globalCaseFrom([
      { id: 1, values: force12({ 6: P }), type: 'frame3d-plastic', basis: 'local' },
      {
        id: 2,
        values: new Array<number>(12).fill(1),
        type: 'frame3d-corotational',
        basis: 'global',
      },
    ]),
  )

  const plastic = expectComplete(items[0])
  checkClose(plastic.axialMax, P / AREA, '塑性铰单元的轴力应力')
  const corotational = expectSkipped(items[1])
  assert.equal(corotational.elementId, 2)
  assert.match(corotational.skipped, /全局节点分量/)
})

test('props 缺 A：skipped 并点名缺什么', () => {
  const items = elementStressExtremes(beamAlongX({ ...BASE_PROPS, A: undefined }), single(force12({})))
  const item = expectSkipped(items[0])
  assert.match(item.skipped, /缺 A/)
})

test('props 缺 Iv：skipped 并点名缺什么', () => {
  const items = elementStressExtremes(
    beamAlongX({ ...BASE_PROPS, Iv: undefined }),
    single(force12({})),
  )
  assert.match(expectSkipped(items[0]).skipped, /缺 Iv/)
})

test('缺最外纤维距离（Wv/Ww 与 b/h 都没有）：skipped，不猜 c', () => {
  const props: Readonly<Record<string, unknown>> = {
    A: AREA,
    Iv: IV,
    Iw: IW,
    J: 0.0037,
    Asv: ASV,
    Asw: ASW,
    bDir: [0, -1, 0],
    hDir: [0, 0, 1],
  }
  const item = expectSkipped(elementStressExtremes(beamAlongX(props), single(force12({})))[0])
  assert.match(item.skipped, /Wv\/Ww/)
  assert.match(item.skipped, /b\/h/)
})

test('旧的 b/h 路径：没有 Wv/Ww 时用 b/2、h/2 作纤维距离', () => {
  const props: Readonly<Record<string, unknown>> = {
    A: AREA,
    Iv: IV,
    Iw: IW,
    b: 0.3,
    h: 0.6,
    Asv: ASV,
    Asw: ASW,
    bDir: [0, -1, 0],
    hDir: [0, 0, 1],
  }
  const M = 54e3
  const s = expectComplete(elementStressExtremes(beamAlongX(props), single(force12({ 5: M })))[0])
  checkClose(s.normalMax, (M * CV) / IW, 'normalMax（b/h 路径）')
})

test('bDir 不是单位向量：skipped（投影与纤维距离都按单位方向定义）', () => {
  const item = expectSkipped(
    elementStressExtremes(
      beamAlongX({ ...BASE_PROPS, bDir: [0, -2, 0] }),
      single(force12({})),
    )[0],
  )
  assert.match(item.skipped, /单位向量/)
})

test('principalAngle ≠ 0：skipped（缺少局部参考系张量）', () => {
  const item = expectSkipped(
    elementStressExtremes(
      beamAlongX({ ...BASE_PROPS, principalAngle: 0.1 }),
      single(force12({})),
    )[0],
  )
  assert.match(item.skipped, /principalAngle/)
})

test('frame3d 端力段长不是 12：skipped（12 元组才对得上分量含义）', () => {
  const item = expectSkipped(
    elementStressExtremes(beamAlongX(), caseFrom([{ id: 1, values: new Array(6).fill(0) }]))[0],
  )
  assert.match(item.skipped, /不是 12/)
})

/* ─────────────────────────── 便利函数 ─────────────────────────── */

test('maxNormalStressByCase：每工况取绝对值最大的合总正应力，跳过项不补 0', () => {
  const model = beamAlongX()
  const cases: Readonly<Record<string, CaseResult>> = {
    拉: single(force12({ 0: -720e3, 6: 720e3 })), // σ = 720e3/0.18 = +4e6
    压: single(force12({ 0: 1.26e6, 6: -1.26e6 })), // σ = −7e6
    没端力: {},
  }
  const summary = maxNormalStressByCase(model, cases)
  assert.equal(summary.length, 2, '全部 skipped 的工况应省略，而不是编一个 0')
  const [tension, compression] = summary
  assert.equal(tension?.caseName, '拉')
  assert.equal(tension?.elementId, 1)
  checkClose(tension?.value ?? Number.NaN, 4e6, '拉工况控制值')
  assert.equal(tension?.end, 'i')
  assert.equal(compression?.caseName, '压')
  checkClose(compression?.value ?? Number.NaN, -7e6, '压工况控制值（保留符号）')
  assert.equal(compression?.end, 'i')
})

test('maxNormalStressByCase：控制值取含 Ivw 耦合的极值，不退回忽略耦合的对照值', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const values = force12({ 5: -54e3 })
  const element = stressOf(values, props)
  const withIvw = expectWithIvw(element)
  const summary = maxNormalStressByCase(beamAlongX(props), { 工况: single(values) })
  assert.equal(summary.length, 1)
  const chosen = summary[0]!
  assert.equal(chosen.elementId, 1)
  checkRelative(chosen.value, withIvw.max, 1e-15, '控制值 = 含耦合的受拉极值')
  assert.equal(chosen.end, withIvw.maxEnd)
  assert.ok(
    Math.abs(withIvw.max) > Math.abs(element.normalMax) + 1e5,
    `控制值必须按含耦合的极值：含耦合 ${withIvw.max} vs 忽略耦合 ${element.normalMax}`,
  )
})

/* ─────────────────────────── 真机对拍 ─────────────────────────── */

/**
 * 真机集成：派生真实 props → femrs 求解 → 端力 → 应力。
 *
 * 为什么用**动态 import 的 dist 产物**：本包不依赖 `bio-struct-model` /
 * `bio-struct-solver-femrs`（analysis 是契约包，不能反向依赖求解器实现），
 * 为测试新增依赖会形成 workspace 环。测试在 `tsc -b` 之后运行，dist 必然存在；
 * 这里只声明用到的**结构化形状**，数值正确性由下面的解析解对拍负责。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const MODEL_MODULE_PATH = resolve(HERE, '../../bio-struct-model/dist/index.js')
const SOLVER_MODULE_PATH = resolve(HERE, '../../bio-struct-solver-femrs/dist/index.js')

/** `FEMRS_MODULE` 优先；显式给了却找不到时直接失败（悄悄跳过 = 没测）。 */
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const FEMRS_PATH = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
].find((candidate) => existsSync(candidate))

/** 动态导入的两个包只用到的成员（结构形状，避免把别的包拉进本包的 tsc 项目）。 */
interface DerivedModelModule {
  readonly StructModelStore: new (document: unknown) => {
    derive(): { readonly model: AnalysisModel }
  }
}
interface FemrsSolverModule {
  readonly FemrsSolver: new (options: {
    readonly load: () => Promise<unknown>
  }) => { solve(model: AnalysisModel): Promise<SolveResult> }
  readonly createNodeLoader: (options: {
    readonly modulePath: string
  }) => () => Promise<unknown>
}


/** 动态加载下游 dist；失败时按"下游尚未适配 v8"跳过，而不是把模块错误当测试失败。 */
async function loadIntegrationModules(t: {
  skip: (message?: string) => void
}): Promise<
  | { readonly modelModule: DerivedModelModule; readonly solverModule: FemrsSolverModule }
  | undefined
> {
  try {
    const modelModule = (await import(
      pathToFileURL(MODEL_MODULE_PATH).href
    )) as DerivedModelModule
    const solverModule = (await import(
      pathToFileURL(SOLVER_MODULE_PATH).href
    )) as FemrsSolverModule
    return { modelModule, solverModule }
  } catch (error) {
    // P1-A 只改契约包；`bio-struct-model` / solver 尚未消费 v8（P1-B），
    // 它们的 dist 仍 import v7 的 `documentV7FromV6Shape`。这不是本包的失败。
    t.skip(
      '下游 dist 尚未适配 v8（P1-B 完成前跳过真机对拍）：' +
        (error instanceof Error ? error.message : String(error)),
    )
    return undefined
  }
}

const INTEGRATION_SKIP =
  !existsSync(MODEL_MODULE_PATH) || !existsSync(SOLVER_MODULE_PATH)
    ? '未找到 bio-struct-model / bio-struct-solver-femrs 的 dist 产物（先跑 tsc -b）'
    : FEMRS_PATH === undefined
      ? '未找到 femrs 的 WASM 产物（设 FEMRS_MODULE，或先在其仓库 wasm-pack build --target nodejs）'
      : false

test(
  '真机：悬臂梁端部集中力 → 根部 σ = PL·c/I、τ = P/A_s（派生真实 props）',
  { skip: INTEGRATION_SKIP },
  async (t) => {
    const modules = await loadIntegrationModules(t)
    if (modules === undefined) return
    const { modelModule, solverModule } = modules

    const P = 1000 // N，端部竖向集中力（全局 −Z）
    const L = 6 // m
    const b = 0.3
    const h = 0.6
    const document = {
      name: '悬臂梁',
      frameSections: [
        {
          id: 'sec-2',
          name: '梁 300×600',
          family: 'frame',
          kind: 'uniform',
          parts: [
            {
              id: 'part-1',
              role: 'concrete',
              materialId: 'mat-3',
              shape: 'rect',
              width: b,
              height: h,
            },
          ],
        },
      ],
      surfaceSections: [],
      solidSections: [],
      materials: [
        {
          id: 'mat-3',
          name: 'C30',
          kind: 'concrete',
          elastic: { E: 3.0e10 / 1000, nu: 0.2, density: 24.516625 },
        },
      ],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 'sec-2',
          points: [
            [0, 0, 0],
            [L, 0, 0],
          ],
        },
      ],
    }
    const store = new modelModule.StructModelStore(document)
    const derived = store.derive()
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [{ name: '端部荷载', type: 'linear-static', spec: { type: 'linear-static' }, forces: [{ node: 2, dof: 2, value: -P }] }],
    }

    const solver = new solverModule.FemrsSolver({
      load: solverModule.createNodeLoader({ modulePath: FEMRS_PATH! }),
    })
    const result = await solver.solve(model)
    const caseResult = staticResultOf(result.cases['端部荷载'])
    assert.ok(caseResult !== undefined, '应有「端部荷载」工况结果')

    const stress = expectComplete(elementStressExtremes(model, caseResult)[0])

    // 解析解：固定端弯矩 |M| = P·L = 6000 N·m；最远纤维 c = h/2 = 0.3 m；
    // 强轴 I = b·h³/12 = 5.4e-3 m⁴ ⇒ σ = 6000×0.3/5.4e-3 = 3.3333e5 Pa。
    const inertia = (b * h ** 3) / 12
    const expectedNormal = (P * L * (h / 2)) / inertia
    // Timoshenko 剪应力 τ = P/A_s（派生 props 的 Asu = Asv = 5/6·A = 0.15 m²）。
    const expectedShear = P / (SHEAR_FACTOR * b * h)

    const normalRelative = (stress.normalMax - expectedNormal) / expectedNormal
    const shearRelative = (stress.shearMax - expectedShear) / expectedShear
    t.diagnostic(
      `根部正应力 ${stress.normalMax.toExponential(6)} Pa（解析 ${expectedNormal.toExponential(6)}，` +
        `相对误差 ${normalRelative.toExponential(3)}）；` +
        `剪应力 ${stress.shearMax.toExponential(6)} Pa（解析 ${expectedShear.toExponential(6)}，` +
        `相对误差 ${shearRelative.toExponential(3)}）`,
    )
    assert.ok(
      Math.abs(normalRelative) < 1e-9,
      `σ 相对误差 ${normalRelative.toExponential(3)} 超限：${stress.normalMax} vs ${expectedNormal}`,
    )
    assert.ok(
      Math.abs(shearRelative) < 1e-9,
      `τ 相对误差 ${shearRelative.toExponential(3)} 超限：${stress.shearMax} vs ${expectedShear}`,
    )
    checkClose(stress.normalMin, -expectedNormal, 'normalMin（另一侧受压）')
    checkClose(stress.axialMax, 0, '无轴力')
    // 端部荷载在全局 −Z，水平梁的局部 z = 全局 Z ⇒ 绕局部 y 弯曲（本用例只有 u 轴有值）。
    assert.equal(stress.normalMaxEnd, 'i', '固定端控制')
    assert.equal(stress.bending[0]!.axis, 'v')
    assert.equal(stress.bending[1]!.axis, 'w')
    checkClose(stress.bending[0]!.max, 0, 'bending.v.max（弱轴无弯矩）')
    checkClose(stress.bending[1]!.max, expectedNormal, 'bending.w.max（强轴）')
    assert.deepEqual(stress.normalWithIvw, {
      min: stress.normalMin,
      max: stress.normalMax,
      minEnd: stress.normalMinEnd,
      maxEnd: stress.normalMaxEnd,
    })
  },
)

test(
  '真机：两单元固端梁均布荷载 → 跨中节点两侧弯矩连续（钉住 j 端 = +local[10]）',
  { skip: INTEGRATION_SKIP },
  async (t) => {
    const modules = await loadIntegrationModules(t)
    if (modules === undefined) return
    const { modelModule, solverModule } = modules

    // 一根 6 m 梁拆成两个 3 m 单元：两端固定，跨中结点自由。
    // 跨中节点的弯矩必须由"单元 1 的 j 端"和"单元 2 的 i 端"给出**同一个值**——
    // 若 j 端符号取错（把 +local[10] 写成 −local[10]），两侧会差 2×15000，连续性当场暴露。
    const w = 5000 // N/m，全局 −Z（水平梁局部 −z）
    const length = 3
    const b = 0.3
    const h = 0.6
    const document = {
      name: '两单元固端梁',
      frameSections: [
        {
          id: 'sec-2',
          name: '梁 300×600',
          family: 'frame',
          kind: 'uniform',
          parts: [
            {
              id: 'part-1',
              role: 'concrete',
              materialId: 'mat-3',
              shape: 'rect',
              width: b,
              height: h,
            },
          ],
        },
      ],
      surfaceSections: [],
      solidSections: [],
      materials: [
        {
          id: 'mat-3',
          name: 'C30',
          kind: 'concrete',
          elastic: { E: 3.0e10 / 1000, nu: 0.2, density: 24.516625 },
        },
      ],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 'sec-2',
          points: [
            [0, 0, 0],
            [length, 0, 0],
          ],
        },
        {
          id: 2,
          kind: 'frame',
          sectionId: 'sec-2',
          points: [
            [length, 0, 0],
            [2 * length, 0, 0],
          ],
        },
      ],
    }
    const store = new modelModule.StructModelStore(document)
    const derived = store.derive()
    assert.equal(derived.model.elements.length, 2, '两根构件应派生两个单元')
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [
        { node: 1, fixed: 0b111111 },
        { node: 3, fixed: 0b111111 },
      ],
      cases: [
        {
          name: '均布',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          elementLoads: [
            { element: 1, components: [0, -w, 0, 0, 0, 0] },
            { element: 2, components: [0, -w, 0, 0, 0, 0] },
          ],
        },
      ],
    }
    const solver = new solverModule.FemrsSolver({
      load: solverModule.createNodeLoader({ modulePath: FEMRS_PATH! }),
    })
    const result = await solver.solve(model)
    const caseResult = staticResultOf(result.cases['均布'])
    assert.ok(caseResult !== undefined, '应有「均布」工况结果')

    const stresses = elementStressExtremes(model, caseResult)
    const left = expectComplete(stresses[0])
    const right = expectComplete(stresses[1])

    // 固端弯矩 wL²/12（L 为总长 6 m）= 5000×36/12 = 15000 N·m；
    // 跨中弯矩 wL²/24 = 7500 N·m（与固端反号）。
    const inertia = (b * h ** 3) / 12
    const fixedEndStress = (w * (2 * length) ** 2) / 12 / inertia * (h / 2)
    const midspanStress = (w * (2 * length) ** 2) / 24 / inertia * (h / 2)
    t.diagnostic(
      `固端 σ = ${fixedEndStress.toExponential(6)} Pa，跨中 σ = ${midspanStress.toExponential(6)} Pa；` +
        `单元1 maxEnd=${left.normalMaxEnd}，单元2 maxEnd=${right.normalMaxEnd}、` +
        `minEnd=${right.normalMinEnd}`,
    )

    // 单元 1：i 端固定端弯矩最大（受拉侧在 +z），跨中 j 端弯矩反号且更小。
    checkClose(left.normalMax, fixedEndStress, '单元1 normalMax（固端）')
    checkClose(left.normalMin, -fixedEndStress, '单元1 normalMin')
    assert.equal(left.normalMaxEnd, 'i')
    assert.equal(left.normalMinEnd, 'i')

    // 单元 2：i 端是跨中（弯矩 −7500），j 端是右固定端（+15000）。
    // 极值由 j 端控制；只有 j 端取 +local[10] 时才会得到"右固端为正"这个与单元 1 连续的结果。
    // 若 j 端符号取反，normalMax 会退化到 i 端的 +416667、maxEnd 变成 i，断言立刻失败。
    checkClose(right.normalMax, fixedEndStress, '单元2 normalMax（右固端，j 端）')
    checkClose(right.normalMin, -fixedEndStress, '单元2 normalMin（右固端受压侧）')
    assert.equal(right.normalMaxEnd, 'j', '右固端的控制端必须是 j')
    assert.equal(right.normalMinEnd, 'j', '受压极值也在 j 端')
    // 跨中弯矩 7500 N·m 对应的应力（±416667 Pa）是单元 2 的 i 端值；极值层看不到它，
    // 但可以从单元 1 的 j 端同一数值与连续性反推——这里只检查它确实小于固端值。
    assert.ok(
      Math.abs(right.normalMax) > midspanStress,
      '固端应力必须大于跨中应力，否则两单元弯矩不连续',
    )

    // 剪力：左固定端 V = wL/2 = 15000 N（L=6 m 全跨），τ = 15000/0.15 = 1.0e5 Pa。
    checkClose(left.shearMax, (w * 2 * length) / 2 / (SHEAR_FACTOR * b * h), '单元1 shearMax')
    assert.equal(left.shearMaxEnd, 'i')
    checkClose(left.axialMax, 0, '无轴力')
  },
)

test(
  '真机：β=30° 斜交悬臂端部竖向力 → 应力与 2×2 耦合系统反解对拍（<1e-9）',
  { skip: INTEGRATION_SKIP },
  async (t) => {
    const modules = await loadIntegrationModules(t)
    if (modules === undefined) return
    const { modelModule, solverModule } = modules

    const P = 1000 // N，端部竖向集中力（全局 −Z）
    const L = 4 // m
    const b = 0.4
    const h = 0.2
    const E = 2.0e11
    const beta = Math.PI / 6
    const document = {
      name: '斜交悬臂',
      frameSections: [
        {
          id: 'sec-2',
          name: '梁 400×200',
          family: 'frame',
          kind: 'uniform',
          parts: [
            {
              id: 'part-1',
              role: 'steel',
              materialId: 'mat-3',
              shape: 'rect',
              width: b,
              height: h,
            },
          ],
        },
      ],
      surfaceSections: [],
      solidSections: [],
      materials: [
        { id: 'mat-3', name: 'Q355', kind: 'steel', elastic: { E: E / 1000, nu: 0.3, density: 78.5 } },
      ],
      members: [
        {
          id: 1,
          kind: 'frame',
          sectionId: 'sec-2',
          beta,
          points: [
            [0, 0, 0],
            [L, 0, 0],
          ],
        },
      ],
    }
    const store = new modelModule.StructModelStore(document)
    const derived = store.derive()
    const element = derived.model.elements[0]!
    const props = element.props ?? {}
    const numberProp = (key: string): number => {
      const value = props[key]
      assert.equal(typeof value, 'number', `props.${key} 必须是数值`)
      assert.ok(Number.isFinite(value as number), `props.${key} 必须是有限数`)
      return value as number
    }
    const vectorProp = (key: string): readonly [number, number, number] => {
      const value = props[key]
      assert.ok(Array.isArray(value) && value.length === 3, `props.${key} 必须是三维向量`)
      // 断言只为收窄 unknown：上面已确认是长度为 3 的数组，元素是派生层写出的数字。
      return value as unknown as readonly [number, number, number]
    }

    const Iv = numberProp('Iv')
    const Iw = numberProp('Iw')
    const Ivw = numberProp('Ivw')
    const IvStar = numberProp('IvStar')
    const IwStar = numberProp('IwStar')
    const Wv = numberProp('Wv')
    const Ww = numberProp('Ww')
    assert.ok(Math.abs(Ivw) > 1e-12, '测试前提：需要非零惯性积（否则耦合测不出来）')
    assert.ok(Math.abs(numberProp('sectionAngle') - beta) < 1e-15, 'sectionAngle 应等于 beta')
    assert.equal(numberProp('principalAngle'), 0, 'beta 通道写 sectionAngle，不写 principalAngle')
    const cW = IvStar / Wv
    const cV = IwStar / Ww
    const bDir = vectorProp('bDir')
    const hDir = vectorProp('hDir')

    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [{ name: '端部荷载', type: 'linear-static', spec: { type: 'linear-static' }, forces: [{ node: 2, dof: 2, value: -P }] }],
    }
    const solver = new solverModule.FemrsSolver({
      load: solverModule.createNodeLoader({ modulePath: FEMRS_PATH! }),
    })
    const result = await solver.solve(model)
    const caseResult = staticResultOf(result.cases['端部荷载'])
    assert.ok(caseResult !== undefined, '应有「端部荷载」工况结果')

    const stress = expectComplete(elementStressExtremes(model, caseResult)[0])
    const withIvw = expectWithIvw(stress)

    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '应有局部端力')
    assert.equal(endForces.bases[0], 'local', '只接受局部口径的端力')
    const start = endForces.offsets[0]!
    const local = (index: number): number => endForces.values[start + index]!
    const M_v = -local(4)
    const M_w = -local(5)
    const A = numberProp('A')

    checkRelative(Math.abs(M_w), P * L, 1e-9, '根部 |M_w| = P·L')
    assert.ok(Math.abs(M_v) < 1e-9 * P * L, `根部 M_v 应≈0，实际 ${M_v}`)

    const det = Iv * Iw - Ivw * Ivw
    assert.ok(det > 0, '派生 props 必须正定')
    const mvKernel = -M_v
    const mwKernel = M_w
    const kappaV = (-Ivw * mwKernel + Iw * mvKernel) / (E * det)
    const kappaW = (Iv * mwKernel - Ivw * mvKernel) / (E * det)

    const displacements = caseResult.displacements
    assert.ok(displacements !== undefined, '应有位移')
    // +X 梁在 SAP2000 (u, v, w) 下：u=+X, v=+Z, w=-Y，故 +rv = RZ（11）、+rw = -RY（-10）。
    const rv2 = displacements[11]!
    const rw2 = -displacements[10]!
    checkRelative(kappaV, (-2 * rv2) / L, 1e-9, 'κ_v 与位移场反解')
    checkRelative(kappaW, (2 * rw2) / L, 1e-9, 'κ_w 与位移场反解')

    const ev: readonly [number, number, number] = [0, 0, 1]
    const ew: readonly [number, number, number] = [0, -1, 0]
    const dot = (a: readonly number[], b: readonly number[]): number =>
      a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
    const axialStress = -local(0) / A
    const handValues: number[] = []
    for (const signV of [1, -1] as const) {
      for (const signW of [1, -1] as const) {
        const vCoord = signV * cV
        const wCoord = signW * cW
        const coordV = vCoord * dot(ev, hDir) + wCoord * dot(ev, bDir)
        const coordW = vCoord * dot(ew, hDir) + wCoord * dot(ew, bDir)
        handValues.push(axialStress - E * kappaW * coordV - E * kappaV * coordW)
      }
    }
    const handMax = Math.max(...handValues)
    const handMin = Math.min(...handValues)
    checkRelative(withIvw.max, handMax, 1e-9, '含耦合 normalMax（2×2 反解）')
    checkRelative(withIvw.min, handMin, 1e-9, '含耦合 normalMin（2×2 反解）')
    assert.ok(
      Math.abs(withIvw.max - stress.normalMax) > 1e-3 * Math.abs(stress.normalMax),
      `耦合必须显著改变应力：含耦合 ${withIvw.max} vs 忽略耦合 ${stress.normalMax}`,
    )
    t.diagnostic(
      `β=30°：Iv=${Iv.toExponential(9)}、Iw=${Iw.toExponential(9)}、` +
        `Ivw=${Ivw.toExponential(9)}；根部 M_w=${M_w.toExponential(9)} N·m；` +
        `κ=(${kappaV.toExponential(6)}, ${kappaW.toExponential(6)})；` +
        `含耦合 σ=[${withIvw.min.toExponential(6)}, ${withIvw.max.toExponential(6)}] Pa` +
        `（忽略耦合 [${stress.normalMin.toExponential(6)}, ${stress.normalMax.toExponential(6)}]）`,
    )
  },
)

/* ─────────────────────── 框架应力分量（frameStressComponents） ─────────────────────── */

/** 取单单元、单工况的分量结果，并收窄出"有数值"分支。 */
function componentsOf(
  values: readonly number[],
  props: Readonly<Record<string, unknown>> = BASE_PROPS,
): FrameStressComponentValues {
  const items = frameStressComponents(beamAlongX(props), single(values))
  const item = items[0]
  assert.ok(item !== undefined, '应有单元结果')
  if (item.skipped !== undefined) assert.fail(`期望有分量，实际被跳过：${item.skipped}`)
  return item
}

test('分量·轴拉：axial = N/A（两端相等，Pa），剪应力与 vm 只剩轴向项', () => {
  const P = 180e3
  const item = componentsOf(force12({ 0: -P, 6: P }))
  const expected = P / AREA
  // P/A = 180e3 / 0.18 = 1.0e6 Pa；单位必须是 Pa（不是 MPa）。
  checkClose(item.axial.i, expected, 'i 端轴向')
  checkClose(item.axial.j, expected, 'j 端轴向')
  assert.equal(item.shearV.i, 0, 'i 端 v 向剪应力为 0')
  assert.equal(item.shearV.j, 0, 'j 端 v 向剪应力为 0')
  assert.equal(item.shearW.i, 0, 'i 端 w 向剪应力为 0')
  assert.equal(item.shearW.j, 0, 'j 端 w 向剪应力为 0')
  checkClose(item.vonMises.i, expected, 'i 端 vm = |σ|')
  checkClose(item.vonMises.j, expected, 'j 端 vm = |σ|')
  assert.equal(item.vonMises.i >= 0, true, 'vm 非负')
})

test('分量·轴压：axial 为负，vm 取 |σ|', () => {
  const P = 180e3
  const item = componentsOf(force12({ 0: P, 6: -P }))
  checkClose(item.axial.i, -P / AREA, 'i 端轴向（压为负）')
  checkClose(item.axial.j, -P / AREA, 'j 端轴向（压为负）')
  checkClose(item.vonMises.i, P / AREA, 'vm 用 σ²，仍是正数')
})

test('分量·剪力：shearV = |local[1]|/Asv、shearW = |local[2]|/Asw（i 端），j 端取 7/8', () => {
  const Vv = 60e3
  const Vw = -90e3
  const item = componentsOf(force12({ 1: Vv, 2: Vw, 7: -Vv, 8: -Vw }))
  checkClose(item.shearV.i, Math.abs(Vv) / ASV, 'i 端 τv')
  checkClose(item.shearV.j, Math.abs(Vv) / ASV, 'j 端 τv')
  checkClose(item.shearW.i, Math.abs(Vw) / ASW, 'i 端 τw')
  checkClose(item.shearW.j, Math.abs(Vw) / ASW, 'j 端 τw')
  const expectedVm = Math.sqrt(3 * ((Vv / ASV) ** 2 + (Vw / ASW) ** 2))
  checkClose(item.vonMises.i, expectedVm, 'vm = sqrt(3·(τv²+τw²))')
  checkClose(item.vonMises.j, expectedVm, 'j 端 vm 相同')
})

test('分量·纯弯：von Mises = 四角纤维 |σ| 最大者 = M·c_v/I_w', () => {
  const Mw = 54e3
  const item = componentsOf(force12({ 5: -Mw, 11: Mw }))
  const expected = (Mw * CV) / IW
  checkClose(item.axial.i, 0, '无轴力')
  checkClose(item.vonMises.i, expected, 'i 端 vm = M·c_v/I_w')
  checkClose(item.vonMises.j, expected, 'j 端（local[11] = +Mw）vm 相同')
})

test('分量·手算：轴力 + 单向弯曲 + 两向剪力的冯米斯合成', () => {
  const P = 120e3
  const Mw = 30e3
  const Vv = 24e3
  const Vw = 18e3
  const item = componentsOf(force12({ 0: -P, 1: Vv, 2: Vw, 5: -Mw }))
  const sigma = P / AREA + (Mw * CV) / IW
  const tauV = Vv / ASV
  const tauW = Vw / ASW
  const expected = Math.sqrt(sigma ** 2 + 3 * (tauV ** 2 + tauW ** 2))
  checkClose(item.axial.i, P / AREA, '轴向')
  checkClose(item.shearV.i, tauV, 'τv')
  checkClose(item.shearW.i, tauW, 'τw')
  checkClose(item.vonMises.i, expected, 'vm 手算对拍')
})

test('分量·Ivw ≠ 0：|σ| 最大者走完整耦合公式（与 normalWithIvw 的单端版本一致）', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const Mw = 54e3
  const item = componentsOf(force12({ 5: -Mw }), props)

  const inertia = {
    Iv: props['Iv'] as number,
    Iw: props['Iw'] as number,
    Ivw: props['Ivw'] as number,
  }
  let handMaxAbs = 0
  let handSigned = 0
  for (const point of cornerCoords(beta)) {
    const value = coupledBending({ mv: 0, mw: Mw }, point, inertia)
    if (Math.abs(value) > Math.abs(handMaxAbs)) {
      handMaxAbs = Math.abs(value)
      handSigned = value
    }
  }
  checkClose(item.vonMises.i, Math.abs(handSigned), 'vm = |σ|（无剪力时）')
  const extremes = expectComplete(elementStressExtremes(beamAlongX(props), single(force12({ 5: -Mw })))[0])
  const withIvw = expectWithIvw(extremes)
  assert.ok(
    Math.abs(Math.abs(handSigned) - Math.max(Math.abs(withIvw.min), Math.abs(withIvw.max))) <
      1e-6 * Math.max(1, Math.abs(handSigned)),
    '分量出口的 |σ| 最大者必须与含 Ivw 的极值出口对得上',
  )
})

test('分量·skipped：非 frame3d / 缺端力 / 缺 props 与极值出口同一套判定（不给数值）', () => {
  const shellModel: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [{ id: 1, type: 'shell4', nodes: [1, 2], props: {} }],
  }
  const shell = frameStressComponents(shellModel, caseFrom([{ id: 1, values: new Array(24).fill(0), type: 'shell4' }]))[0]
  assert.ok(shell !== undefined && shell.skipped !== undefined)
  assert.equal('axial' in shell, false, 'skipped 分支不得带任何数值字段')
  const shellExtreme = expectSkipped(elementStressExtremes(shellModel, caseFrom([{ id: 1, values: new Array(24).fill(0), type: 'shell4' }]))[0])
  assert.equal(shell.skipped, shellExtreme.skipped, '两个出口必须给同一原因')

  const missing = frameStressComponents(beamAlongX(), {})[0]
  assert.ok(missing !== undefined && missing.skipped !== undefined)
  const missingExtreme = expectSkipped(elementStressExtremes(beamAlongX(), {})[0])
  assert.equal(missing.skipped, missingExtreme.skipped, '缺端力时原因同源')

  const noA = frameStressComponents(beamAlongX({ ...BASE_PROPS, A: undefined }), single(force12({})))[0]
  assert.ok(noA !== undefined && noA.skipped !== undefined)
  assert.match(noA.skipped, /A/)
})

test('分量·approximations：缺 Asv/Asw 时与极值出口同样标注 5/6·A', () => {
  const props: Record<string, unknown> = { ...BASE_PROPS }
  delete props['Asv']
  delete props['Asw']
  const item = componentsOf(force12({ 1: 6e3 }), props)
  assert.ok(item.approximations !== undefined && item.approximations.length === 1)
  assert.match(item.approximations[0]!, /5\/6·A/)
  checkClose(item.shearV.i, 6e3 / (SHEAR_FACTOR * AREA), '默认剪切面积 5/6·A')
})

test('组合截面：换算名义应力 × n_i = 分区材料真实应力（P2-B 口径）', () => {
  const props: Readonly<Record<string, unknown>> = {
    ...BASE_PROPS,
    A: 0.18 + 2 * 0.02,
    Iw: 0.0054 + 2 * 0.0001,
    Iv: 0.00135 + 2 * 0.00005,
    composite: {
      eRef: 32.5e9,
      jApproximation: 'transformed',
      parts: [
        { materialId: 'mat-c', role: 'concrete', n: 1, A: 0.18, Iw: 0.0054, Iv: 0.00135, y: 0, z: 0 },
        { materialId: 'mat-s', role: 'steel', n: 2, A: 0.02, Iw: 0.0001, Iv: 0.00005, y: 0, z: 0 },
      ],
    },
  }
  const model = beamAlongX(props)
  // 纯轴拉 N = +1000 N（i 端 local[0] = −N）。
  const result = elementStressExtremes(model, single(force12({ 0: -1000, 6: 1000 })))
  const element = result[0] as ElementStressComplete
  const expectedNominal = 1000 / numberA(props)
  assert.ok(Math.abs(element.axialMax - expectedNominal) < 1e-12)
  assert.ok(Math.abs(element.axialMin - expectedNominal) < 1e-12)

  const steelScale = compositeStressScaleOf(props, 'mat-s')
  const concreteScale = compositeStressScaleOf(props, 'mat-c')
  assert.equal(steelScale, 2, '钢材的分区缩放 = n_s = E_s/E_ref')
  assert.equal(concreteScale, 1)
  // 材性真实应力：σ_s = n_s·σ_nom = 2·1000/0.22。
  assert.ok(Math.abs(steelScale! * expectedNominal - (2 * 1000) / numberA(props)) < 1e-12)
  // 非组合截面不缩放。
  assert.equal(compositeStressScaleOf(BASE_PROPS, 'mat-s'), undefined)
})

/** 从 props 取数值 A（测试辅助，只服务上一条断言）。 */
function numberA(props: Readonly<Record<string, unknown>>): number {
  const value = props['A']
  assert.equal(typeof value, 'number')
  return value as number
}
