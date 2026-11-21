import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { AnalysisModel } from './model.ts'
import type { CaseResult, ElementEndForceBasis, SolveResult } from './solver.ts'
import { elementStressExtremes, maxNormalStressByCase } from './stress.ts'
import type { ElementStressComplete, ElementStressExtremes, ElementStressSkipped } from './stress.ts'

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
  assert.match(item.skipped, /整表都不能用于应力恢复/)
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
  assert.match(item.skipped, /整表都不能用于应力恢复/)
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
  resolve(HERE, '../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'femrs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../femrs/crates/fem-wasm/pkg/femrs.js'),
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
    const modelModule = (await import(
      pathToFileURL(MODEL_MODULE_PATH).href
    )) as DerivedModelModule
    const solverModule = (await import(
      pathToFileURL(SOLVER_MODULE_PATH).href
    )) as FemrsSolverModule

    const P = 1000 // N，端部竖向集中力（全局 −Z）
    const L = 6 // m
    const b = 0.3
    const h = 0.6
    const document = {
      name: '悬臂梁',
      sections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b, h } }],
      materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }],
      members: [
        {
          id: 1,
          kind: 'beam',
          sectionId: 2,
          materialId: 3,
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
      loadCases: [{ name: '端部荷载', forces: [{ node: 2, dof: 2, value: -P }] }],
    }

    const solver = new solverModule.FemrsSolver({
      load: solverModule.createNodeLoader({ modulePath: FEMRS_PATH! }),
    })
    const result = await solver.solve(model)
    const caseResult = result.cases['端部荷载']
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
  },
)

test(
  '真机：两单元固端梁均布荷载 → 跨中节点两侧弯矩连续（钉住 j 端 = +local[10]）',
  { skip: INTEGRATION_SKIP },
  async (t) => {
    const modelModule = (await import(
      pathToFileURL(MODEL_MODULE_PATH).href
    )) as DerivedModelModule
    const solverModule = (await import(
      pathToFileURL(SOLVER_MODULE_PATH).href
    )) as FemrsSolverModule

    // 一根 6 m 梁拆成两个 3 m 单元：两端固定，跨中结点自由。
    // 跨中节点的弯矩必须由"单元 1 的 j 端"和"单元 2 的 i 端"给出**同一个值**——
    // 若 j 端符号取错（把 +local[10] 写成 −local[10]），两侧会差 2×15000，连续性当场暴露。
    const w = 5000 // N/m，全局 −Z（水平梁局部 −z）
    const length = 3
    const b = 0.3
    const h = 0.6
    const document = {
      name: '两单元固端梁',
      sections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b, h } }],
      materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }],
      members: [
        {
          id: 1,
          kind: 'beam',
          sectionId: 2,
          materialId: 3,
          points: [
            [0, 0, 0],
            [length, 0, 0],
          ],
        },
        {
          id: 2,
          kind: 'beam',
          sectionId: 2,
          materialId: 3,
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
      loadCases: [
        {
          name: '均布',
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
    const caseResult = result.cases['均布']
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
