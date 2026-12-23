/**
 * 虚面导荷**真实折线**验收：与"解析积分"及"等效均布"三方对拍。
 *
 * ## 为什么需要这份验收
 *
 * 改造前虚面把双向板的面荷载折成**一个等效均布**线荷载：支座反力与总荷载正确，
 * 但梁跨内弯矩 / 挠度与真实屈服线分布不同，而且方向是**偏不安全**的
 * （正方形板跨中弯矩小 25%、挠度小 21.9%）。改造后梁在屈服线折点处被切开，
 * 每段用内核的梯形荷载（`setFrameLoad`）表达，必须用**独立参照**证明它真的更准。
 *
 * ## 参照怎么来（不读派生层任何中间量）
 *
 * 4 m × 4 m 正方形板、四边梁、四角铰支（`pinned`），面荷载 p = 10 kN/m²。
 * 45° 屈服线给每根边梁一个**三角形**线荷载，跨中峰值 `q_max = p·L/2 = 20 kN/m`
 * （由内核作者给出的口径：短边 a 的峰值恒为 p·a/2）。于是：
 *
 *  - 总荷载：`p·A = p·L² = 160 kN`（导荷后梁上合力与它比，1e-12）；
 *  - 跨中弯矩：`M = R·L/2 − ∫₀^{L/2} q(x)(L/2−x)dx`，`R = ∫q/2`；
 *  - 跨中挠度：单位荷载法 `δ = ∫ M(x)·m(x)/(E·I) dx`（Euler–Bernoulli）。
 *
 * 两个积分都用复合 Simpson（1e4 点）独立数值积分，函数体只写物理公式。
 * 有限元侧用 `EULER_RULES` 把剪切面积设为 ∞，让 FE 与参照处于同一物理口径。
 *
 * ## "等效均布"的那一组数字怎么来
 *
 * 不是抄公式：把**同一份派生模型**的单元荷载换成旧口径的均布线荷载
 * （正方形板 `q̄ = p·a/4 = 10 kN/m`，逐段施加），用同一个求解器再算一次。
 * 单元划分完全相同，差别只在荷载图式——这样两组数字的差异就是"等效均布"
 * 这个近似本身的误差，而不是离散化误差。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { frameAxes } from '@building-in-one/bio-struct-analysis'
import type { CaseResult, ElementLoad } from '@building-in-one/bio-struct-analysis'
import { DEFAULT_RULES, deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { DerivationResult, DerivationRules, StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'
import { materialOf, rectFrameSection, rectSurfaceSection, toLegacyResult } from './test-support.ts'


/* ───────────────────── 内核产物探测（与 taper-acceptance 同口径）───────────────── */

const HERE = dirname(fileURLToPath(import.meta.url))
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}
const FEMRS_CANDIDATES = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(HERE, '../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
]
const FEMRS_PATH = FEMRS_CANDIDATES.find((candidate) => existsSync(candidate))
const FEMRS_SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : false

/* ───────────────────────── 物理量与独立参照 ───────────────────────── */

/** 正方形板边长（m）。 */
const SIDE = 4
/** 面荷载（N/m²，向下为正的幅值；IR 里写负值）。 */
const PRESSURE = 10_000
/** 弹性模量（Pa）：C30。 */
const MODULUS = 3.0e10
/** 方截面边长（m）：Iy = Iz，排除"哪个轴在弯曲"的歧义。 */
const SECTION_SIZE = 0.4
/** 截面惯性矩（m⁴）。 */
const INERTIA = SECTION_SIZE ** 4 / 12
/** 屈服线峰值线荷载（N/m）：q_max = p·a/2。 */
const PEAK = (PRESSURE * SIDE) / 2
/** 旧口径的等效均布集度（N/m）：q̄ = p·a/4。 */
const EQUIVALENT = (PRESSURE * SIDE) / 4

const MATERIAL_ID = 'mat-6'
const SECTION = rectFrameSection('sec-5', '梁 400×400', MATERIAL_ID, SECTION_SIZE, SECTION_SIZE)
/** 只导荷虚面：仍然要有面截面（v8 面截面只有厚度，不参刚）。 */
const VIRTUAL_SECTION = rectSurfaceSection('sec-8', '虚面（不参刚）', MATERIAL_ID, 0.2)
const MATERIAL = materialOf({ id: MATERIAL_ID, name: 'C30', kind: 'concrete', E: MODULUS, nu: 0.2 })

/**
 * 把剪切面积设为 ∞ 的派生规则（Euler–Bernoulli）。
 *
 * 参照积分是**纯弯曲**的（`M·m/(E·I)`），而 femrs `frame3d` 默认 Timoshenko；
 * 两者不是同一物理口径。`Asu/Asv = ∞` 是适配层文档里的正式开关，让 FE 与
 * 参照都退化为 Euler–Bernoulli，剩下的差异只能是**荷载图式 / 导荷**。
 */
const EULER_RULES: DerivationRules = {
  ...DEFAULT_RULES,
  fingerprint: 'acceptance/loadtransfer-v1',
  propsFor: (member, definitions) => ({
    ...DEFAULT_RULES.propsFor(member, definitions),
    Asv: Number.POSITIVE_INFINITY,
    Asw: Number.POSITIVE_INFINITY,
  }),
}

/** 四边梁 + 一块 load-only 虚面的正方形楼面；四角铰支。 */
function squareFloor(): StructModel {
  const corners: readonly [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] = [
    [0, 0, 0],
    [SIDE, 0, 0],
    [SIDE, SIDE, 0],
    [0, SIDE, 0],
  ]
  return {
    name: '正方形楼面',
    frameSections: [SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    solidSections: [],
    materials: [MATERIAL],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [corners[0], corners[2]],
        corners,
      },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [corners[0], corners[1]] },
      { id: 3, kind: 'frame', sectionId: 'sec-5', points: [corners[1], corners[2]] },
      { id: 4, kind: 'frame', sectionId: 'sec-5', points: [corners[2], corners[3]] },
      { id: 5, kind: 'frame', sectionId: 'sec-5', points: [corners[3], corners[0]] },
    ],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
      { id: 2, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
      { id: 3, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'pinned' },
      { id: 4, target: { kind: 'member-end', member: 5, end: 'i' }, preset: 'pinned' },
    ],
    patterns: [
      {
        id: 10,
        name: '楼面荷载',
        kind: 'live',
        loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: -PRESSURE }],
      },
    ],
    loadCases: [{ name: '楼面荷载', type: 'linear-static', loads: [{ pattern: '楼面荷载', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

/** 复合 Simpson 积分（`n` 必须为偶数）。 */
function simpson(f: (x: number) => number, a: number, b: number, n: number): number {
  if (n % 2 !== 0) throw new Error(`Simpson 需要偶数分段，实际 ${n}`)
  const h = (b - a) / n
  let sum = f(a) + f(b)
  for (let i = 1; i < n; i += 1) {
    sum += (i % 2 === 1 ? 4 : 2) * f(a + i * h)
  }
  return (h / 3) * sum
}

/**
 * 正方形板边梁上的精确线荷载（N/m，向下为正）。
 *
 * 三角形：`q(x) = PEAK·2x/L`（x ≤ L/2），镜像到右半跨。**只写物理公式**，
 * 不读派生层。
 */
function edgeLineLoad(x: number): number {
  const mirrored = Math.min(x, SIDE - x)
  return (PEAK * 2 * mirrored) / SIDE
}

/** 边梁总荷载（N）：三角形面积 = PEAK·L/2。 */
const BEAM_TOTAL = (PEAK * SIDE) / 2

/** 跨中弯矩参照：`M = R·L/2 − ∫₀^{L/2} q(x)(L/2−x)dx`。 */
function analyticMidspanMoment(): number {
  const reaction = BEAM_TOTAL / 2
  const loadMoment = simpson(
    (x) => edgeLineLoad(x) * (SIDE / 2 - x),
    0,
    SIDE / 2,
    10_000,
  )
  return reaction * (SIDE / 2) - loadMoment
}

/**
 * 跨中挠度参照（Euler–Bernoulli，单位荷载法）：
 * `δ = ∫₀^L M(x)·m(x)/(E·I) dx`，`m(x) = min(x, L−x)/2`。
 *
 * `M(x)` 由静力平衡独立写出：`M(x) = R·x − ∫₀^x q(ξ)(x−ξ)dξ`；
 * 三角形时 `∫₀^x q(ξ)(x−ξ)dξ = PEAK·x³/(3L)`（逐项手算，不用 FE 结果）。
 */
function analyticMidspanDeflection(): number {
  const reaction = BEAM_TOTAL / 2
  const moment = (x: number): number => {
    // 公式只在 x ≤ L/2 成立；右半跨按对称性取镜像坐标（M(L−x) = M(x)）。
    const mirrored = Math.min(x, SIDE - x)
    const loadMoment = (PEAK * mirrored ** 3) / (3 * SIDE)
    return reaction * mirrored - loadMoment
  }
  const unitMoment = (x: number): number => Math.min(x, SIDE - x) / 2
  return simpson((x) => (moment(x) * unitMoment(x)) / (MODULUS * INERTIA), 0, SIDE, 10_000)
}

/* ───────────────────────── 求解与结果读取 ───────────────────────── */

async function solve(model: AnalysisModel): Promise<Readonly<Record<string, CaseResult>>> {
  const solver = new FemrsSolver({
    load: createNodeLoader({ modulePath: FEMRS_PATH! }),
    derivationFingerprint: EULER_RULES.fingerprint,
  })
  const solved = toLegacyResult(await solver.solve(model))
  return solved.cases
}

/** 取唯一工况「楼面荷载」的结果；缺失显式失败。 */
function floorCase(cases: Readonly<Record<string, CaseResult>>): CaseResult {
  const found = cases['楼面荷载']
  if (found === undefined) {
    throw new Error(`结果里没有工况「楼面荷载」：实际有 ${Object.keys(cases).join('、')}`)
  }
  return found
}

/** 结点 id → 坐标。 */
function coordinateOf(derived: DerivationResult, nodeId: number): [number, number, number] {
  const found = derived.model.nodes.find((node) => node.id === nodeId)
  if (found === undefined) throw new Error(`结点 ${nodeId} 不在派生结果里`)
  return [found.coords[0], found.coords[1], found.coords[2]]
}

/** 端力表按单元 id 拆开。 */
function endForcesByElement(result: CaseResult): Map<number, number[]> {
  const table = result.localEndForces
  if (table === undefined) throw new Error('femrs 没有返回局部端力')
  const byElement = new Map<number, number[]>()
  for (let index = 0; index < table.elementIds.length; index += 1) {
    const start = table.offsets[index]
    const end = table.offsets[index + 1]
    const elementId = table.elementIds[index]
    if (start === undefined || end === undefined || elementId === undefined) continue
    byElement.set(elementId, Array.from(table.values.slice(start, end)))
  }
  return byElement
}

/** 每根边梁跨中结点（构件 i→j 的中点）的坐标。 */
function midspanPoint(memberId: number): [number, number, number] {
  const half = SIDE / 2
  switch (memberId) {
    case 2:
      return [half, 0, 0]
    case 3:
      return [SIDE, half, 0]
    case 4:
      return [half, SIDE, 0]
    default:
      return [0, half, 0]
  }
}

/**
 * 四根边梁的跨中弯矩幅值（N·m）：从跨中结点出发的那个单元的**局部 i 端**矩
 * 取出 `My/Mz`，按跨中截面物理弯矩方向组合成矢量后取模。
 *
 * 符号约定：`localEndForces` 是"节点作用在单元上的力"的局部 12 元组，
 * 跨中截面在**下一段**的 i 端；对竖向荷载，截面弯矩只有 `My`（水平杆）或
 * `Mz`（另一方向），组合成矢量再取模可以同时覆盖两种局部轴取法。
 */
function midspanMoments(
  derived: DerivationResult,
  result: CaseResult,
): Map<number, number> {
  const byElement = endForcesByElement(result)
  const moments = new Map<number, number>()
  for (const memberId of [2, 3, 4, 5]) {
    const elements = derived.memberToElements.get(memberId)
    if (elements === undefined) throw new Error(`构件 ${memberId} 没有单元`)
    const target = midspanPoint(memberId)
    let found = false
    for (const elementId of elements) {
      const element = derived.model.elements.find((candidate) => candidate.id === elementId)
      if (element === undefined) continue
      const first = element.nodes[0]
      if (first === undefined) continue
      const coords = coordinateOf(derived, first)
      if (
        Math.abs(coords[0] - target[0]) > 1e-9 ||
        Math.abs(coords[1] - target[1]) > 1e-9 ||
        Math.abs(coords[2] - target[2]) > 1e-9
      ) {
        continue
      }
      const last = element.nodes[element.nodes.length - 1]
      if (last === undefined) continue
      const { v: ev, w: ew } = frameAxes(coords, coordinateOf(derived, last))
      const values = byElement.get(elementId)
      if (values === undefined) throw new Error(`单元 ${elementId} 没有端力`)
      // 12 元组：下标 4 = Mv（i 端）、5 = Mw（i 端）。方向组合成矢量后取模。
      const mv = values[4] ?? 0
      const mw = values[5] ?? 0
      const vector: [number, number, number] = [
        mv * ev[0] + mw * ew[0],
        mv * ev[1] + mw * ew[1],
        mv * ev[2] + mw * ew[2],
      ]
      moments.set(memberId, Math.hypot(vector[0], vector[1], vector[2]))
      found = true
      break
    }
    if (!found) throw new Error(`构件 ${memberId} 找不到从跨中结点出发的单元`)
  }
  return moments
}

/** 跨中结点（底边梁中点）的竖向位移（m，绝对值）。 */
function midspanDeflection(derived: DerivationResult, result: CaseResult): number {
  const target = midspanPoint(2)
  const node = derived.model.nodes.find(
    (candidate) =>
      Math.abs(candidate.coords[0] - target[0]) < 1e-9 &&
      Math.abs(candidate.coords[1] - target[1]) < 1e-9 &&
      Math.abs(candidate.coords[2] - target[2]) < 1e-9,
  )
  if (node === undefined) throw new Error('派生模型里没有跨中结点')
  const displacements = result.displacements
  if (displacements === undefined) throw new Error('静力结果没有位移')
  const dofs = derived.model.dofs ?? 6
  const value = displacements[(node.id - 1) * dofs + 2]
  if (value === undefined) throw new Error('跨中竖向位移缺失')
  return Math.abs(value)
}

/** 相对误差（参照非零）。 */
function relativeError(actual: number, expected: number): number {
  return Math.abs((actual - expected) / expected)
}

/* ───────────────────────── 验收 ───────────────────────── */

test(
  '真机验收：正方形板虚面导荷 → 梁跨中弯矩 / 挠度与解析积分对拍（< 1e-9），并显著优于等效均布',
  { skip: FEMRS_SKIP },
  async (t) => {
    const derived = deriveAnalysisModel(squareFloor(), EULER_RULES)

    // ① 导荷后梁上总荷载 = p·A（1e-12，派生层合力的独立验算）。
    //    每根边梁的三角形积分 = PEAK·SIDE/2 = p·L²/4；四条边合计 p·L²。
    let total = 0
    for (const memberId of [2, 3, 4, 5]) {
      const elements = derived.memberToElements.get(memberId) ?? []
      for (const elementId of elements) {
        const element = derived.model.elements.find((candidate) => candidate.id === elementId)
        if (element === undefined) continue
        const firstNode = element.nodes[0]
        const lastNode = element.nodes[element.nodes.length - 1]
        if (firstNode === undefined || lastNode === undefined) continue
        const first = coordinateOf(derived, firstNode)
        const last = coordinateOf(derived, lastNode)
        const length = Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2])
        let q1 = 0
        let q2 = 0
        for (const load of derived.model.cases?.[0]?.elementLoads ?? []) {
          if (load.element !== elementId) continue
          q1 += load.components[1] ?? 0
          q2 += load.ramp?.[1] ?? load.components[1] ?? 0
        }
        total += ((q1 + q2) / 2) * length
      }
    }
    const expectedTotal = -PRESSURE * SIDE * SIDE
    assert.ok(
      Math.abs((total - expectedTotal) / expectedTotal) < 1e-12,
      `导荷后梁上总荷载 ${total} 与 p·A=${expectedTotal} 不符`,
    )
    t.diagnostic(
      `导荷总荷载：${total.toFixed(6)} N（p·A=${expectedTotal}），相对误差 ` +
        `${Math.abs((total - expectedTotal) / expectedTotal).toExponential(3)}`,
    )

    // ② 真机求解：总反力、跨中弯矩、跨中挠度。
    const result = floorCase(await solve(derived.model))
    const reactions = result.reactions
    assert.ok(reactions !== undefined)
    const dofs = derived.model.dofs ?? 6
    let sumZ = 0
    for (let index = 2; index < reactions.length; index += dofs) sumZ += reactions[index] ?? 0
    assert.ok(
      relativeError(sumZ, PRESSURE * SIDE * SIDE) < 1e-9,
      `总反力 ${sumZ} 与 p·A=${PRESSURE * SIDE * SIDE} 不符`,
    )

    const moments = midspanMoments(derived, result)
    const analyticMoment = analyticMidspanMoment()
    let threeSegmentMoment = 0
    for (const [memberId, moment] of moments) {
      threeSegmentMoment = moment
      const error = relativeError(moment, analyticMoment)
      t.diagnostic(
        `三段折线：构件 ${memberId} 跨中弯矩 ${moment.toFixed(6)} N·m（解析 ${analyticMoment.toFixed(6)}），` +
          `相对误差 ${error.toExponential(3)}`,
      )
      assert.ok(
        error < 1e-9,
        `构件 ${memberId} 跨中弯矩 ${moment} 与解析 ${analyticMoment} 不符（相对误差 ${error}）`,
      )
    }

    const deflection = midspanDeflection(derived, result)
    const analyticDeflection = analyticMidspanDeflection()
    assert.ok(
      relativeError(deflection, analyticDeflection) < 1e-9,
      `跨中挠度 ${deflection} 与解析 ${analyticDeflection} 不符（相对误差 ` +
        `${relativeError(deflection, analyticDeflection)}）`,
    )
    t.diagnostic(
      `三段折线：跨中挠度 ${deflection.toExponential(9)} m（解析 ${analyticDeflection.toExponential(9)}），` +
        `相对误差 ${relativeError(deflection, analyticDeflection).toExponential(3)}`,
    )

    // ③ 等效均布（改造前的口径）：同一份派生模型、同样的单元划分，只把荷载
    //    换成旧公式的均布线荷载 q̄ = p·a/4，用同一个求解器再算一次。
    const uniformLoads: ElementLoad[] = []
    for (const memberId of [2, 3, 4, 5]) {
      for (const elementId of derived.memberToElements.get(memberId) ?? []) {
        uniformLoads.push({ element: elementId, components: [0, -EQUIVALENT, 0, 0, 0, 0] })
      }
    }
    const uniformModel: AnalysisModel = {
      ...derived.model,
      cases: (derived.model.cases ?? []).map((loadCase) => ({
        ...loadCase,
        elementLoads: uniformLoads,
      })),
    }
    // 旧口径的荷载总量同样是 p·A（等效均布的定义就是"合力相等"）。
    let uniformTotal = 0
    for (const load of uniformLoads) uniformTotal += (load.components[1] ?? 0) * (SIDE / 2)
    assert.ok(Math.abs(relativeError(uniformTotal, expectedTotal)) < 1e-12)

    const uniformResult = floorCase(await solve(uniformModel))
    const uniformMoments = midspanMoments(derived, uniformResult)
    const uniformDeflection = midspanDeflection(derived, uniformResult)
    for (const [memberId, moment] of uniformMoments) {
      const error = relativeError(moment, analyticMoment)
      t.diagnostic(
        `等效均布：构件 ${memberId} 跨中弯矩 ${moment.toFixed(6)} N·m（解析 ${analyticMoment.toFixed(6)}），` +
          `偏差 ${(error * 100).toFixed(3)}%`,
      )
      // 旧口径偏小 25%（20000 vs 26666.67）——这是"等效均布"必须被替换的直接证据。
      assert.ok(
        error > 0.2,
        `等效均布的跨中弯矩偏差 ${(error * 100).toFixed(3)}% 应在 20% 以上（说明它确实不准）`,
      )
      assert.ok(
        moment < analyticMoment,
        '等效均布的跨中弯矩必须小于真实折线（偏不安全的方向）',
      )
    }
    const uniformDeflectionError = relativeError(uniformDeflection, analyticDeflection)
    t.diagnostic(
      `等效均布：跨中挠度 ${uniformDeflection.toExponential(9)} m（解析 ` +
        `${analyticDeflection.toExponential(9)}），偏差 ${(uniformDeflectionError * 100).toFixed(3)}%`,
    )
    assert.ok(uniformDeflectionError > 0.2, '等效均布的跨中挠度偏差应在 20% 以上')

    // ④ 改进幅度：三段折线的误差比等效均布小 1e8 倍以上（实测 ~1e-16 vs ~0.2）。
    const threeSegmentError = relativeError(threeSegmentMoment, analyticMoment)
    assert.ok(
      threeSegmentError * 1e8 < uniformDeflectionError,
      `三段折线误差 ${threeSegmentError.toExponential(3)} 应比等效均布误差 ` +
        `${uniformDeflectionError.toExponential(3)} 小 1e8 倍以上`,
    )
  },
)

test('虚面导荷：派生出的梁单元确实按屈服线折点切分，且每段写 ramp', () => {
  // 这一步不需要求解，但放在同一份验收文件里：它解释上面三组数字"为什么成立"。
  const derived = deriveAnalysisModel(squareFloor(), EULER_RULES)
  for (const memberId of [2, 3, 4, 5]) {
    const elements = derived.memberToElements.get(memberId)
    assert.ok(elements !== undefined)
    assert.equal(elements.length, 2, `正方形板边梁按跨中折点切成两段，构件 ${memberId}`)
    for (const elementId of elements) {
      const load = derived.model.cases
        ?.flatMap((loadCase) => loadCase.elementLoads ?? [])
        .find((candidate) => candidate.element === elementId)
      assert.ok(load !== undefined, `单元 ${elementId} 应有一条导荷`)
      assert.ok(load.ramp !== undefined, `单元 ${elementId} 的荷载应带 ramp（三角形两端集度）`)
      // 峰值恒为 p·a/2；两端集度一个是 0、一个是峰值（水平梁局部 v = +Z）。
      assert.equal(Math.max(Math.abs(load.components[1] ?? 0), Math.abs(load.ramp[1] ?? 0)), PEAK)
      assert.equal(Math.min(Math.abs(load.components[1] ?? 0), Math.abs(load.ramp[1] ?? 0)), 0)
    }
  }
})

test(
  '真机验收：target=joints 的一致节点力可求解，总反力守恒且不写框架线荷载',
  { skip: FEMRS_SKIP },
  async (t) => {
    const base = squareFloor()
    const model: StructModel = {
      ...base,
      patterns: (base.patterns ?? []).map((pattern) =>
        pattern.id === 10
          ? {
              ...pattern,
              loads: [
                {
                  kind: 'surface',
                  member: 1,
                  direction: 'gravity',
                  q: PRESSURE,
                  transfer: { target: 'joints' },
                },
              ],
            }
          : pattern,
      ),
    }
    const derived = deriveAnalysisModel(model, EULER_RULES)
    assert.equal(
      derived.model.cases?.[0]?.elementLoads?.length ?? 0,
      0,
      '到角点不向框架写线荷载',
    )
    const result = floorCase(await solve(derived.model))
    const reactions = result.reactions
    assert.ok(reactions !== undefined)
    const dofs = derived.model.dofs ?? 6
    let sumZ = 0
    for (let index = 2; index < reactions.length; index += dofs) sumZ += reactions[index] ?? 0
    assert.ok(
      relativeError(sumZ, PRESSURE * SIDE * SIDE) < 1e-9,
      `到角点的总反力 ${sumZ} 应与 p·A=${PRESSURE * SIDE * SIDE} 一致`,
    )
    t.diagnostic(`到角点总反力：${sumZ.toFixed(6)} N`)
  },
)
