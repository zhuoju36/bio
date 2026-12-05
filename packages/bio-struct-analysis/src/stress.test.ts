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
const IU = (0.3 * 0.6 ** 3) / 12 // 强轴 5.4e-3 m⁴
const IV = (0.6 * 0.3 ** 3) / 12 // 弱轴 1.35e-3 m⁴
const CU = 0.3 / 2 // u 向最远纤维 0.15 m
const CV = 0.6 / 2 // v 向最远纤维 0.3 m
const WU = IU / CV
const WV = IV / CU
const SHEAR_FACTOR = 5 / 6
const ASU = SHEAR_FACTOR * AREA
const ASV = SHEAR_FACTOR * AREA

/**
 * 默认截面 props：`bDir = 全局 Y = femrs 局部 ey`、`hDir = 全局 Z = 局部 ez`，
 * 于是 u→局部 y、v→局部 z（水平梁沿 +X 时的默认方向）。
 */
const BASE_PROPS: Readonly<Record<string, unknown>> = {
  A: AREA,
  Iu: IU,
  Iv: IV,
  Wu: WU,
  Wv: WV,
  Asu: ASU,
  Asv: ASV,
  bDir: [0, 1, 0],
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
    bDir: [0, cos, sin],
    hDir: [0, -sin, cos],
    Iy: IU * cos * cos + IV * sin * sin,
    Iz: IU * sin * sin + IV * cos * cos,
    Iyz: (IU - IV) * sin * cos,
    sectionAngle: beta,
  }
}

/** 手算四角纤维的局部坐标（与实现同一取法：bDir/hDir 已转 beta，cU/cV 不变）。 */
function cornerCoords(beta: number): readonly { readonly y: number; readonly z: number }[] {
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const bDir = [0, cos, sin] as const
  const hDir = [0, -sin, cos] as const
  const corners: { readonly y: number; readonly z: number }[] = []
  for (const signU of [1, -1] as const) {
    for (const signV of [1, -1] as const) {
      const uCoord = signU * CU
      const vCoord = signV * CV
      // 水平梁：femrs 局部 ey = 全局 Y、ez = 全局 Z。
      corners.push({
        y: uCoord * bDir[1] + vCoord * hDir[1],
        z: uCoord * bDir[2] + vCoord * hDir[2],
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
  moment: { readonly my: number; readonly mz: number },
  point: { readonly y: number; readonly z: number },
  inertia: { readonly Iy: number; readonly Iz: number; readonly Iyz: number },
): number {
  const { Iy, Iz, Iyz } = inertia
  const K = Iy * Iz - Iyz * Iyz
  return ((Iz * moment.my + Iyz * moment.mz) * point.z - (Iy * moment.mz + Iyz * moment.my) * point.y) / K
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
function expectWithIyz(item: ElementStressComplete): {
  readonly min: number
  readonly max: number
  readonly minEnd: 'i' | 'j'
  readonly maxEnd: 'i' | 'j'
} {
  const value = item.normalWithIyz
  assert.ok(value !== undefined, '成功结果必须给出含 Iyz 耦合的四角极值')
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
  assert.equal(s.bending.length, 2, '固定给 u / v 两项')
  assert.deepEqual(
    s.bending.map((item) => item.axis),
    ['u', 'v'],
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

test('纯弯（i 端绕局部 y）：四角极值 = ±M·c_v/I_y，端为 i', () => {
  const M = 54e3
  const s = stressOf(force12({ 4: M }))
  // 截面内力 M_y = −local[4]；I_y = I(ey) = Iu；最远纤维 c_v = 0.3。
  // σ = |M|·c_v/Iu = 54e3×0.3/5.4e-3 = 3.0e6 Pa。
  const outer = (M * CV) / IU
  checkClose(outer, 3e6, '手算极值')
  const uAxis = s.bending[0]!
  assert.equal(uAxis.axis, 'u')
  checkClose(uAxis.min, -outer, 'bending.u.min')
  checkClose(uAxis.max, outer, 'bending.u.max')
  assert.equal(uAxis.minEnd, 'i')
  assert.equal(uAxis.maxEnd, 'i')
  const vAxis = s.bending[1]!
  checkClose(vAxis.min, 0, 'bending.v.min')
  checkClose(vAxis.max, 0, 'bending.v.max')
  checkClose(s.normalMin, -outer, 'normalMin')
  checkClose(s.normalMax, outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'i')
  assert.equal(s.normalMaxEnd, 'i')
})

test('纯弯（j 端绕局部 y）：j 端弯矩取 +local[10]，极值端为 j', () => {
  const M = 54e3
  const s = stressOf(force12({ 10: M }))
  const outer = (M * CV) / IU
  checkClose(s.normalMin, -outer, 'normalMin')
  checkClose(s.normalMax, outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'j')
  assert.equal(s.normalMaxEnd, 'j')
  checkClose(s.axialMin, 0, 'axialMin')
})

test('偏心受压（i 端）：σ = N/A ± M·c_u/I_v，min/max 与手算一致（钉住 i 端符号）', () => {
  const P = 180e3
  const M = 54e3
  // local[0]=+P ⇒ N=−P（压）；local[5]=+M ⇒ 截面内力 M_z=−local[5]=−M。
  // σ = N/A − M_z·y/I_z = −1.0e6 + 54e3·y/1.35e-3，y=±c_u=±0.15。
  const s = stressOf(force12({ 0: P, 6: -P, 5: M }))
  const axial = -P / AREA // −1.0e6
  const outer = (M * CU) / IV // 54e3×0.15/1.35e-3 = 6.0e6
  checkClose(axial, -1e6, '手算轴应力')
  checkClose(outer, 6e6, '手算弯曲极值')

  const vAxis = s.bending[1]!
  assert.equal(vAxis.axis, 'v')
  checkClose(vAxis.min, axial - outer, 'bending.v.min') // −7.0e6
  checkClose(vAxis.max, axial + outer, 'bending.v.max') // +5.0e6
  const uAxis = s.bending[0]!
  checkClose(uAxis.min, axial, 'bending.u.min（无 u 向弯矩）')
  checkClose(uAxis.max, axial, 'bending.u.max')
  checkClose(s.normalMin, axial - outer, 'normalMin')
  checkClose(s.normalMax, axial + outer, 'normalMax')
  assert.equal(s.normalMinEnd, 'i')
  assert.equal(s.normalMaxEnd, 'i')
})

test('偏心受拉（j 端）：j 端弯矩取 +local[11]，min/max 与 i 端相反（钉住 j 端符号）', () => {
  const P = 180e3
  const M = 54e3
  // N = +local[6] = +P（拉）；j 端截面内力 M_z = +local[11] = +M。
  const s = stressOf(force12({ 0: -P, 6: P, 11: M }))
  const axial = P / AREA // +1.0e6
  const outer = (M * CU) / IV // 6.0e6
  checkClose(s.axialMin, axial, 'axialMin')
  checkClose(s.axialMax, axial, 'axialMax')
  checkClose(s.normalMin, axial - outer, 'normalMin') // −5.0e6
  checkClose(s.normalMax, axial + outer, 'normalMax') // +7.0e6
  assert.equal(s.normalMinEnd, 'j')
  assert.equal(s.normalMaxEnd, 'j')
})

test('双向弯曲：逐轴给单向极值，四角给二者组合后的总极值', () => {
  const My = 54e3
  const Mz = 27e3
  // 两个方向各产生 ±3.0e6：
  //   绕 u：|M_y|·c_v/Iu = 54e3×0.3/5.4e-3 = 3.0e6；
  //   绕 v：|M_z|·c_u/Iv = 27e3×0.15/1.35e-3 = 3.0e6。
  const s = stressOf(force12({ 4: My, 5: Mz }))
  for (const item of s.bending) {
    checkClose(item.min, -3e6, `bending.${item.axis}.min`)
    checkClose(item.max, 3e6, `bending.${item.axis}.max`)
  }
  // 四角组合：σ = M_y·z/Iy − M_z·y/Iz = −1.0e7·z + 2.0e7·y。
  // 角点 (y,z) = (±0.15, ±0.3) ⇒ {0, +6e6, −6e6, 0}。
  checkClose(s.normalMin, -6e6, 'normalMin（两向叠加）')
  checkClose(s.normalMax, 6e6, 'normalMax（两向叠加）')
  // 逐轴值（±3e6）不能替代四角组合：本用例里它们正好差一倍。
  assert.ok(
    Math.abs(s.normalMax) > Math.abs(s.bending[0]!.max),
    '四角组合必须体现两个方向叠加，而不是逐轴最大值',
  )
})

test('Iu/Iv 投影：bDir/hDir 绕杆轴转 30° 后惯性矩与纤维坐标都按投影算', () => {
  // 水平梁：femrs 局部 ey = 全局 Y、ez = 全局 Z。
  // 截面主轴绕杆轴转 30°：u = (0, cos30, sin30)、v = (0, −sin30, cos30)。
  const theta = Math.PI / 6
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const props = { ...BASE_PROPS, bDir: [0, c, s], hDir: [0, -s, c] }

  // 投影（与适配层同式）：I_y = Iu(ey·u)² + Iv(ey·v)²，I_z = Iu(ez·u)² + Iv(ez·v)²。
  const iy = IU * c * c + IV * s * s
  const iz = IU * s * s + IV * c * c
  checkClose(iy + iz, IU + IV, '垂直轴定理 I_y + I_z = Iu + Iv')

  const M = 54e3
  const result = stressOf(force12({ 4: M }), props)

  // 四角：M_y = −M，σ = M_y·z/I_y，角点 z = ±(c_u·s + c_v·c)。
  const outer = (M * (CU * s + CV * c)) / iy
  checkClose(result.normalMin, -outer, 'normalMin（投影后）')
  checkClose(result.normalMax, outer, 'normalMax（投影后）')

  // 逐轴：M_u = M·u = −M·c，M_v = M·v = +M·s。
  const uAxis = result.bending[0]!
  checkClose(uAxis.max, (M * c * CV) / IU, 'bending.u.max（M·u 投影）')
  const vAxis = result.bending[1]!
  checkClose(vAxis.max, (M * s * CU) / IV, 'bending.v.max（M·v 投影）')
})

/* ─────────────────────────── 惯性积 Iyz ─────────────────────────── */

test('Iyz = 0 逐位退化：显式 0 与不写该键、新/旧 IR 都 deepEqual', () => {
  const values = force12({ 4: -54e3, 5: 27e3 })
  // 旧 IR（没有 Iy/Iz）：投影路径就是修复前的实现。
  const legacy = stressOf(values)
  // 新 IR：成组给 Iy/Iz；显式 Iyz = 0 与不写该键必须逐位相同。
  const localMoments = { ...BASE_PROPS, Iy: IU, Iz: IV }
  const removed = stressOf(values, localMoments)
  const explicitZero = stressOf(values, { ...localMoments, Iyz: 0 })
  assert.deepEqual(explicitZero, removed, 'Iyz 显式 0 与不写该键必须逐位相同')
  // beta=0 时 props 的 Iy/Iz 与旧 IR 的投影是同一个数：整条结果逐位一致。
  assert.deepEqual(explicitZero, legacy, 'beta=0 时新/旧 IR 的数值必须逐位相同')
  // 无耦合时含耦合字段必须与旧字段完全相同。
  for (const result of [legacy, removed, explicitZero]) {
    assert.deepEqual(
      result.normalWithIyz,
      {
        min: result.normalMin,
        max: result.normalMax,
        minEnd: result.normalMinEnd,
        maxEnd: result.normalMaxEnd,
      },
      '无耦合时含耦合字段必须等于旧字段',
    )
  }
})

test('纯弯耦合：β=30° 矩形只加 M_y → 极值在斜角纤维，与耦合公式对拍（<1e-12）', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const Iy = props['Iy'] as number
  const Iz = props['Iz'] as number
  const Iyz = props['Iyz'] as number
  assert.ok(Iyz > 0, '本夹具 Iu > Iv、β=30° ⇒ Iyz 为正')

  const M = 54e3
  // i 端截面内力 M_y = −local[4]；要得到 M_y = +M，取 local[4] = −M。
  const s = stressOf(force12({ 4: -M }), props)
  const inertia = { Iy, Iz, Iyz }
  const corners = cornerCoords(beta)
  const expected = corners.map((point) => coupledBending({ my: M, mz: 0 }, point, inertia))
  const expectedMax = Math.max(...expected)
  const expectedMin = Math.min(...expected)

  const withIyz = expectWithIyz(s)
  checkRelative(withIyz.max, expectedMax, 1e-12, '含耦合 normalMax')
  checkRelative(withIyz.min, expectedMin, 1e-12, '含耦合 normalMin')
  // 独立于实现的常数：由上面的几何与公式手算得到，β 或符号一变就会失败。
  checkRelative(withIyz.max, 6870190.528383289, 1e-12, '极值手算常数')
  assert.equal(withIyz.maxEnd, 'i', '纯弯极值在 i 端')
  assert.equal(withIyz.minEnd, 'i')

  // 极值落在**斜角纤维**（y 与 z 都非零），不是几何轴上的角点。
  const controlling = corners[expected.indexOf(expectedMax)]!
  assert.ok(
    Math.abs(controlling.y) > 1e-3 && Math.abs(controlling.z) > 1e-3,
    `极值点必须是斜角纤维，实际 y=${controlling.y}、z=${controlling.z}`,
  )
  // 忽略耦合的旧值明显偏小：公式一旦丢掉 Iyz，这条断言立刻失败。
  assert.ok(
    Math.abs(withIyz.max) > 1.5 * Math.abs(s.normalMax),
    `耦合必须显著改变极值：含耦合 ${withIyz.max} vs 忽略耦合 ${s.normalMax}`,
  )
  // bending 仍是"逐轴单向、忽略耦合"的对照值（M_u = M·(ey·u) = M·cosβ）。
  checkRelative(s.bending[0]!.max, (M * Math.cos(beta) * CV) / IU, 1e-12, 'bending.u.max 不变')
})

test('双向弯矩 + Iyz：四角极值走完整耦合公式（不是两个方向的独立叠加）', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const inertia = {
    Iy: props['Iy'] as number,
    Iz: props['Iz'] as number,
    Iyz: props['Iyz'] as number,
  }
  const my = 40e3
  const mz = 25e3
  // i 端：M_y = −local[4]、M_z = −local[5]；要 (M_y, M_z) = (my, mz)，两者都取负。
  const s = stressOf(force12({ 4: -my, 5: -mz }), props)
  const corners = cornerCoords(beta)
  const expected = corners.map((point) => coupledBending({ my, mz }, point, inertia))
  const withIyz = expectWithIyz(s)
  checkRelative(withIyz.max, Math.max(...expected), 1e-12, '含耦合 normalMax')
  checkRelative(withIyz.min, Math.min(...expected), 1e-12, '含耦合 normalMin')
  // 与解耦结果的跨度必须不同：漏掉交叉项时极值范围会变。
  const coupledSpan = withIyz.max - withIyz.min
  const decoupledSpan = s.normalMax - s.normalMin
  assert.ok(
    Math.abs(coupledSpan - decoupledSpan) > 1e3,
    `耦合与解耦的极值跨度必须不同：${coupledSpan} vs ${decoupledSpan}`,
  )
})

test('非正定截面（Iy·Iz ≤ Iyz²）→ skipped，原因可读（物理上不可能，不硬算）', () => {
  for (const Iyz of [2e-3, 1e-3]) {
    const props = { ...BASE_PROPS, Iy: 1e-3, Iz: 1e-3, Iyz }
    const item = expectSkipped(
      elementStressExtremes(beamAlongX(props), single(force12({ 4: -54e3 })))[0],
    )
    assert.match(item.skipped, /非正定/)
    assert.match(item.skipped, /Iy·Iz/)
    assert.match(item.skipped, /Iy=/)
    assert.match(item.skipped, /Iz=/)
    assert.match(item.skipped, /Iyz=/)
    assert.match(item.skipped, /物理上必须/)
  }
})

test('旧 IR：有 sectionAngle 却没有 Iyz → skipped 并提示重新派生', () => {
  const props = { ...BASE_PROPS, sectionAngle: Math.PI / 6 }
  const item = expectSkipped(
    elementStressExtremes(beamAlongX(props), single(force12({ 4: -54e3 })))[0],
  )
  assert.match(item.skipped, /sectionAngle/)
  assert.match(item.skipped, /惯性积 Iyz/)
  assert.match(item.skipped, /按 Iyz = 0 算会丢掉耦合项/)
  assert.match(item.skipped, /重新派生/)
})

test('principalAngle ≠ 0 不再是障碍：props 带 Iyz 时按耦合公式照常算', () => {
  const beta = Math.PI / 6
  const props: Record<string, number> = { ...orientedProps(beta), principalAngle: beta }
  const s = stressOf(force12({ 4: -54e3 }), props)
  const inertia = {
    Iy: props['Iy'] as number,
    Iz: props['Iz'] as number,
    Iyz: props['Iyz'] as number,
  }
  const expected = cornerCoords(beta).map((point) =>
    coupledBending({ my: 54e3, mz: 0 }, point, inertia),
  )
  const withIyz = expectWithIyz(s)
  checkRelative(withIyz.max, Math.max(...expected), 1e-12, '有 Iyz 时 principalAngle 不阻断')
})

test('Iyz 与 Iy/Iz 不成组：只给 Iyz → skipped（无法判定正定/对角项）', () => {
  const item = expectSkipped(
    elementStressExtremes(beamAlongX({ ...BASE_PROPS, Iyz: 1e-4 }), single(force12({})))[0],
  )
  assert.match(item.skipped, /没有局部系/)
  assert.match(item.skipped, /成组/)
  assert.match(item.skipped, /正定/)
})

test('局部系 Iy/Iz 只给一个 → skipped（不静默补另一个）', () => {
  const item = expectSkipped(
    elementStressExtremes(beamAlongX({ ...BASE_PROPS, Iy: IU }), single(force12({})))[0],
  )
  assert.match(item.skipped, /只给了局部系 Iy 或 Iz 之一/)
  assert.match(item.skipped, /成组/)
})

test('Iyz 非有限数（NaN / Infinity / 字符串）→ skipped，不交给公式', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '1e-4'] as unknown as number[]) {
    const item = expectSkipped(
      elementStressExtremes(
        beamAlongX({ ...BASE_PROPS, Iy: IU, Iz: IV, Iyz: bad }),
        single(force12({})),
      )[0],
    )
    assert.match(item.skipped, /Iyz/)
    assert.match(item.skipped, /有限数/)
  }
})

test('浮点残差：|Iyz| ≤ 1e-12·√(Iy·Iz) 按 0 处理（与显式 0 逐位相同）', () => {
  const values = force12({ 4: -54e3 })
  const base = { ...BASE_PROPS, Iy: IU, Iz: IV }
  const residual = 1e-20
  assert.ok(residual <= 1e-12 * Math.sqrt(IU * IV), '测试前提：残差低于阈值')
  assert.deepEqual(
    stressOf(values, { ...base, Iyz: residual }),
    stressOf(values, { ...base, Iyz: 0 }),
    '残差按 0 处理时必须与显式 0 逐位一致',
  )
})

test('Iyz 显式 0 也要求与 Iy/Iz 成组（与适配层同一判据，不做例外）', () => {
  const item = expectSkipped(
    elementStressExtremes(beamAlongX({ ...BASE_PROPS, Iyz: 0 }), single(force12({})))[0],
  )
  assert.match(item.skipped, /成组/)
})

/* ─────────────────────────── 剪力 ─────────────────────────── */

test('剪力：τ = |local[1]|/A_s（局部 y 向，i 端）', () => {
  const V = 45e3
  const s = stressOf(force12({ 1: V }))
  checkClose(s.shearMax, V / ASU, 'shearMax')
  assert.equal(s.shearMaxEnd, 'i')
})

test('剪力：V_z 用 Asv；j 端取 |local[7]|，端标为 j', () => {
  // 局部 z 向剪力走 Asv（与适配层 asZ 同一条映射）。
  const s1 = stressOf(force12({ 2: 45e3 }))
  checkClose(s1.shearMax, 45e3 / ASV, 'shearMax（V_z）')

  // j 端剪力与 i 端等值反号；τ 取绝对值，所以端标能唯一落到 j 上。
  const s2 = stressOf(force12({ 7: -90e3 }))
  checkClose(s2.shearMax, 90e3 / ASU, 'shearMax（j 端）')
  assert.equal(s2.shearMaxEnd, 'j')
})

test('缺 Asu/Asv：按 5/6·A 近似并在 approximations 里标注', () => {
  const props: Record<string, unknown> = { ...BASE_PROPS, A: 0.24 }
  delete props['Asu']
  delete props['Asv']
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

test('共旋单元（globalEndForces + bases=global）：skipped 且原因准确，不说"求解器未返回"', () => {
  // 共旋单元内核只给全局节点分量：不能套局部 12 元组公式，但**确实返回了端力**。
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

test('同一非线性结果里塑性铰与共旋混用：塑性铰算出应力、共旋按全局分量 skipped', () => {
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

test('props 缺 Iu：skipped 并点名缺什么', () => {
  const items = elementStressExtremes(
    beamAlongX({ ...BASE_PROPS, Iu: undefined }),
    single(force12({})),
  )
  assert.match(expectSkipped(items[0]).skipped, /缺 Iu/)
})

test('缺最外纤维距离（Wu/Wv 与 b/h 都没有）：skipped，不猜 c', () => {
  const props: Readonly<Record<string, unknown>> = {
    A: AREA,
    Iu: IU,
    Iv: IV,
    J: 0.0037,
    Asu: ASU,
    Asv: ASV,
    bDir: [0, 1, 0],
    hDir: [0, 0, 1],
  }
  const item = expectSkipped(elementStressExtremes(beamAlongX(props), single(force12({})))[0])
  assert.match(item.skipped, /Wu\/Wv/)
  assert.match(item.skipped, /b\/h/)
})

test('旧的 b/h 路径：没有 Wu/Wv 时用 b/2、h/2 作纤维距离', () => {
  const props: Readonly<Record<string, unknown>> = {
    A: AREA,
    Iu: IU,
    Iv: IV,
    b: 0.3,
    h: 0.6,
    Asu: ASU,
    Asv: ASV,
    bDir: [0, 1, 0],
    hDir: [0, 0, 1],
  }
  const M = 54e3
  const s = expectComplete(elementStressExtremes(beamAlongX(props), single(force12({ 4: M })))[0])
  checkClose(s.normalMax, (M * CV) / IU, 'normalMax（b/h 路径）')
})

test('bDir 不是单位向量：skipped（投影与纤维距离都按单位方向定义）', () => {
  const item = expectSkipped(
    elementStressExtremes(
      beamAlongX({ ...BASE_PROPS, bDir: [0, 2, 0] }),
      single(force12({})),
    )[0],
  )
  assert.match(item.skipped, /单位向量/)
})

test('principalAngle ≠ 0：skipped（按几何轴投影会把主轴放到错误方向）', () => {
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

test('maxNormalStressByCase：控制值取含 Iyz 耦合的极值，不退回忽略耦合的对照值', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const values = force12({ 4: -54e3 })
  const element = stressOf(values, props)
  const withIyz = expectWithIyz(element)
  const summary = maxNormalStressByCase(beamAlongX(props), { 工况: single(values) })
  assert.equal(summary.length, 1)
  const chosen = summary[0]!
  assert.equal(chosen.elementId, 1)
  // 纯 M_y：含耦合的 min/max 绝对值相等，平局取拉应力（正号）——与既有选取规则一致。
  checkRelative(chosen.value, withIyz.max, 1e-15, '控制值 = 含耦合的受拉极值')
  assert.equal(chosen.end, withIyz.maxEnd)
  // 区分度：忽略耦合的旧值明显更小；若实现退回 normalMin/Max，这条必失败。
  assert.ok(
    Math.abs(withIyz.max) > Math.abs(element.normalMax) + 1e5,
    `控制值必须按含耦合的极值：含耦合 ${withIyz.max} vs 忽略耦合 ${element.normalMax}`,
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
    assert.equal(stress.bending[0]!.axis, 'u')
    checkClose(stress.bending[0]!.max, expectedNormal, 'bending.u.max（强轴）')
    checkClose(stress.bending[1]!.max, 0, 'bending.v.max（弱轴无弯矩）')
    // beta = 0：没有 Iyz，含耦合字段必须与修复前的 normalMin/Max 逐位相同
    // （这条真机结果同时钉住"普通构件结果与修复前逐位一致"）。
    assert.deepEqual(stress.normalWithIyz, {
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
            { element: 1, components: [0, 0, -w, 0, 0, 0] },
            { element: 2, components: [0, 0, -w, 0, 0, 0] },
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

    const Iy = numberProp('Iy')
    const Iz = numberProp('Iz')
    const Iyz = numberProp('Iyz')
    const Iu = numberProp('Iu')
    const Iv = numberProp('Iv')
    const Wu = numberProp('Wu')
    const Wv = numberProp('Wv')
    assert.ok(Math.abs(Iyz) > 1e-12, '测试前提：需要非零惯性积（否则耦合测不出来）')
    assert.ok(Math.abs(numberProp('sectionAngle') - beta) < 1e-15, 'sectionAngle 应等于 beta')
    assert.equal(numberProp('principalAngle'), 0, 'beta 通道写 sectionAngle，不写 principalAngle')
    // 纤维距离沿用实现口径：cU = Iv/Wv、cV = Iu/Wu。
    const cU = Iv / Wv
    const cV = Iu / Wu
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
    const withIyz = expectWithIyz(stress)

    // 第 5 条：端力口径必须是 local；global 口径的端力不能算应力。
    const endForces = caseResult.localEndForces
    assert.ok(endForces !== undefined, '应有局部端力')
    assert.equal(endForces.bases[0], 'local', '只接受局部口径的端力')
    const start = endForces.offsets[0]!
    const local = (index: number): number => endForces.values[start + index]!
    // 本文件口径：i 端截面内力矩 M_y = −local[4]、M_z = −local[5]。
    const M_y = -local(4)
    const M_z = -local(5)
    const A = numberProp('A')

    // 静力学校核：端部竖向力 P（局部 −z）在根部产生 M_y = P·L、M_z ≈ 0。
    checkRelative(M_y, P * L, 1e-9, '根部 M_y = P·L')
    assert.ok(Math.abs(M_z) < 1e-9 * P * L, `根部 M_z 应≈0，实际 ${M_z}`)

    // 解析 2×2 耦合系统反解（femrs frame3d.rs 模块文档）：
    //   M_kernel = E·[[Iy, Iyz], [Iyz, Iz]]·κ，κ_y = −θ_y′、κ_z = θ_z′。
    // 内核的 M_y 与**本文件的截面内力矩**差一个符号（M_kernel = (−M_y, M_z)），
    // 所以 κ = C⁻¹·(−M_y, M_z)/E。
    const det = Iy * Iz - Iyz * Iyz
    assert.ok(det > 0, '派生 props 必须正定')
    const myKernel = -M_y
    const mzKernel = M_z
    const kappaY = (Iz * myKernel - Iyz * mzKernel) / (E * det)
    const kappaZ = (-Iyz * myKernel + Iy * mzKernel) / (E * det)

    // 位移场独立校核：单单元悬臂端部集中力 ⇒ 端部弯矩为 0、κ 沿杆线性，
    // 于是 θ(L) = ∫κ = κ(0)·L/2（ψ_y = −θ_y、ψ_z = θ_z）。
    const displacements = caseResult.displacements
    assert.ok(displacements !== undefined, '应有位移')
    const ry2 = displacements[10]!
    const rz2 = displacements[11]!
    checkRelative(kappaY, (-2 * ry2) / L, 1e-9, 'κ_y 与位移场反解')
    checkRelative(kappaZ, (2 * rz2) / L, 1e-9, 'κ_z 与位移场反解')

    // 四角纤维：σ = N/A − E·κ_y·z − E·κ_z·y（内核运动学），与函数结果对拍。
    const ey: readonly [number, number, number] = [0, 1, 0]
    const ez: readonly [number, number, number] = [0, 0, 1]
    const dot = (a: readonly number[], b: readonly number[]): number =>
      a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
    const axialStress = -local(0) / A
    const handValues: number[] = []
    for (const signU of [1, -1] as const) {
      for (const signV of [1, -1] as const) {
        const uCoord = signU * cU
        const vCoord = signV * cV
        const y = uCoord * dot(ey, bDir) + vCoord * dot(ey, hDir)
        const z = uCoord * dot(ez, bDir) + vCoord * dot(ez, hDir)
        handValues.push(axialStress - E * kappaY * z - E * kappaZ * y)
      }
    }
    const handMax = Math.max(...handValues)
    const handMin = Math.min(...handValues)
    checkRelative(withIyz.max, handMax, 1e-9, '含耦合 normalMax（2×2 反解）')
    checkRelative(withIyz.min, handMin, 1e-9, '含耦合 normalMin（2×2 反解）')
    // 区分度：忽略耦合的旧值必须明显不同，否则这条对拍证明不了耦合。
    assert.ok(
      Math.abs(withIyz.max - stress.normalMax) > 1e-3 * Math.abs(stress.normalMax),
      `耦合必须显著改变应力：含耦合 ${withIyz.max} vs 忽略耦合 ${stress.normalMax}`,
    )
    t.diagnostic(
      `β=30°：Iy=${Iy.toExponential(9)}、Iz=${Iz.toExponential(9)}、` +
        `Iyz=${Iyz.toExponential(9)}；根部 M_y=${M_y.toExponential(9)} N·m；` +
        `κ=(${kappaY.toExponential(6)}, ${kappaZ.toExponential(6)})；` +
        `含耦合 σ=[${withIyz.min.toExponential(6)}, ${withIyz.max.toExponential(6)}] Pa` +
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
  assert.equal(item.shearY.i, 0, 'i 端 y 向剪应力为 0')
  assert.equal(item.shearY.j, 0, 'j 端 y 向剪应力为 0')
  assert.equal(item.shearZ.i, 0, 'i 端 z 向剪应力为 0')
  assert.equal(item.shearZ.j, 0, 'j 端 z 向剪应力为 0')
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

test('分量·剪力：shearY = |local[1]|/As2、shearZ = |local[2]|/As3（i 端），j 端取 7/8', () => {
  const Vy = 60e3
  const Vz = -90e3
  // i 端：local[1]/local[2]；j 端：local[7]/local[8]（等值反号，取绝对值后相同）。
  const item = componentsOf(force12({ 1: Vy, 2: Vz, 7: -Vy, 8: -Vz }))
  checkClose(item.shearY.i, Math.abs(Vy) / ASU, 'i 端 τy')
  checkClose(item.shearY.j, Math.abs(Vy) / ASU, 'j 端 τy')
  checkClose(item.shearZ.i, Math.abs(Vz) / ASV, 'i 端 τz')
  checkClose(item.shearZ.j, Math.abs(Vz) / ASV, 'j 端 τz')
  const expectedVm = Math.sqrt(3 * ((Vy / ASU) ** 2 + (Vz / ASV) ** 2))
  checkClose(item.vonMises.i, expectedVm, 'vm = sqrt(3·(τy²+τz²))')
  checkClose(item.vonMises.j, expectedVm, 'j 端 vm 相同')
})

test('分量·纯弯：von Mises = 四角纤维 |σ| 最大者 = M·c_v/I_y', () => {
  const My = 54e3
  // i 端取 −local[4]、j 端取 +local[10]：两端点都设成同一截面弯矩 My。
  const item = componentsOf(force12({ 4: -My, 10: My }))
  const expected = (My * CV) / IU
  checkClose(item.axial.i, 0, '无轴力')
  checkClose(item.vonMises.i, expected, 'i 端 vm = M·c_v/I_y')
  checkClose(item.vonMises.j, expected, 'j 端（local[10] = +My）vm 相同')
})

test('分量·手算：轴力 + 单向弯曲 + 两向剪力的冯米斯合成', () => {
  const P = 120e3
  const My = 30e3
  const Vy = 24e3
  const Vz = 18e3
  const item = componentsOf(force12({ 0: -P, 1: Vy, 2: Vz, 4: -My }))
  // i 端 σ 的四角极值 = N/A + M_y·(±c_v)/I_y，|σ| 最大者取受拉侧。
  const sigma = P / AREA + (My * CV) / IU
  const tauY = Vy / ASU
  const tauZ = Vz / ASV
  const expected = Math.sqrt(sigma ** 2 + 3 * (tauY ** 2 + tauZ ** 2))
  checkClose(item.axial.i, P / AREA, '轴向')
  checkClose(item.shearY.i, tauY, 'τy')
  checkClose(item.shearZ.i, tauZ, 'τz')
  checkClose(item.vonMises.i, expected, 'vm 手算对拍')
})

test('分量·Iyz ≠ 0：|σ| 最大者走完整耦合公式（与 normalWithIyz 的单端版本一致）', () => {
  const beta = Math.PI / 6
  const props = orientedProps(beta)
  const My = 54e3
  const item = componentsOf(force12({ 4: -My }), props)

  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const inertia = {
    Iy: IU * cos * cos + IV * sin * sin,
    Iz: IU * sin * sin + IV * cos * cos,
    Iyz: (IU - IV) * sin * cos,
  }
  // 同一端的四角纤维里 |σ| 最大者（含耦合项）。
  let handMaxAbs = 0
  let handSigned = 0
  for (const point of cornerCoords(beta)) {
    const value = coupledBending({ my: My, mz: 0 }, point, inertia)
    if (Math.abs(value) > Math.abs(handMaxAbs)) {
      handMaxAbs = Math.abs(value)
      handSigned = value
    }
  }
  checkClose(item.vonMises.i, Math.abs(handSigned), 'vm = |σ|（无剪力时）')
  // 与极值出口的含耦合端点对齐：i 端的四角极值必须落在同一对数值里。
  const extremes = expectComplete(elementStressExtremes(beamAlongX(props), single(force12({ 4: -My })))[0])
  const withIyz = expectWithIyz(extremes)
  assert.ok(
    Math.abs(Math.abs(handSigned) - Math.max(Math.abs(withIyz.min), Math.abs(withIyz.max))) <
      1e-6 * Math.max(1, Math.abs(handSigned)),
    '分量出口的 |σ| 最大者必须与含 Iyz 的极值出口对得上',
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

test('分量·approximations：缺 Asu/Asv 时与极值出口同样标注 5/6·A', () => {
  const props: Record<string, unknown> = { ...BASE_PROPS }
  delete props['Asu']
  delete props['Asv']
  const item = componentsOf(force12({ 1: 6e3 }), props)
  assert.ok(item.approximations !== undefined && item.approximations.length === 1)
  assert.match(item.approximations[0]!, /5\/6·A/)
  checkClose(item.shearY.i, 6e3 / (SHEAR_FACTOR * AREA), '默认剪切面积 5/6·A')
})

test('组合截面：换算名义应力 × n_i = 分区材料真实应力（P2-B 口径）', () => {
  // 换算截面：A_eq = A_c + 2·A_s（n_s = 2），E_ref = 混凝土。
  const props: Readonly<Record<string, unknown>> = {
    ...BASE_PROPS,
    A: 0.18 + 2 * 0.02,
    Iu: 0.0054 + 2 * 0.0001,
    Iv: 0.00135 + 2 * 0.00005,
    composite: {
      eRef: 32.5e9,
      jApproximation: 'transformed',
      parts: [
        { materialId: 'mat-c', role: 'concrete', n: 1, A: 0.18, Iu: 0.0054, Iv: 0.00135, y: 0, z: 0 },
        { materialId: 'mat-s', role: 'steel', n: 2, A: 0.02, Iu: 0.0001, Iv: 0.00005, y: 0, z: 0 },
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
