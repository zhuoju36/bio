/**
 * 变截面（taper）验收：用**独立数值积分**做参照，不依赖任何商业软件。
 *
 * ## 验收口径
 *
 * 1. **挠度**：变截面悬臂（`b=0.3` 常数、`h` 从 0.6 线性变到 0.3）的端部挠度，
 *    参照是单位荷载法 `δ = ∫₀ᴸ M(x)·m(x)/(E·I(x)) dx`，用复合 Simpson
 *    （1e4 点）独立积分。**不用**任何外部软件，也不用派生层的中间量；
 * 2. **收敛性**：`taperSegments = 2/4/8/16` 必须**单调收敛**到参照值，
 *    16 段相对误差 < 0.5%；
 * 3. **自重**：总自重 = `ρ·g·∫A(x)dx`（独立积分），与真机
 *    `solveStaticWithGravity` 的反力之和比，相对误差 < 1e-9；
 * 4. **平衡**：任意工况 `ΣR = 总外荷载`（含线荷载按段分摊与自重）；
 * 5. **多段端力**：分段边界处弯矩连续（相邻段端力差 < 1e-6 相对）；
 * 6. **单截面回归**：无 `taper` 构件的 `inputHash` 与位移**逐位**等于改造前
 *    （`ee22405`）的实测值。
 *
 * ## 为什么收敛性用例把剪切面积设为 ∞（Euler–Bernoulli）
 *
 * 参照积分是**纯弯曲**的（`M·m/(E·I)`），而 femrs 的 `frame3d` 默认含
 * Timoshenko 剪切变形。两者不是同一物理口径：本模型（6 m、h 0.6→0.3）的剪切
 * 挠度约占总挠度 **0.6%**，直接对拍会把"剪切变形"记到"细分误差"头上，16 段的
 * 0.5% 阈值会被无谓突破。因此收敛性用例显式用 `Asu/Asv = ∞` 退回
 * Euler–Bernoulli（适配层支持的正式开关），把对比严格限定在**细分误差**上；
 * 默认 Timoshenko 的结果另有一条诊断，验证剪切只是 N 无关的常数偏置。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { hashAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { CaseResult, Load, LoadPattern, FrameSectionDef } from '@building-in-one/bio-struct-analysis'
import { DEFAULT_RULES, deriveAnalysisModel } from '@building-in-one/bio-struct-model'
import type { DerivationResult, DerivationRules, StructModel } from '@building-in-one/bio-struct-model'

import { createNodeLoader } from './node-loader.ts'
import { FemrsSolver } from './solver.ts'
import { toLegacyResult } from './test-support.ts'
import type { LegacySolveResult } from './test-support.ts'

/* ───────────────────────── 内核产物探测（与 solver.test.ts 同口径）─────────── */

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

/* ───────────────────────── 变截面悬臂的物理量与独立参照 ───────────────────── */

/** 悬臂长度（m）。 */
const LENGTH = 6
/** 弹性模量（Pa）：C40。 */
const MODULUS = 3.25e10
/** 宽度 b（m）：沿杆长不变。 */
const WIDTH = 0.3
/** 根部高度 h(0)（m）。 */
const ROOT_HEIGHT = 0.6
/** 端部高度 h(L)（m）。 */
const TIP_HEIGHT = 0.3
/** 质量密度（kg/m³）。 */
const DENSITY = 2500
/** 重力加速度（m/s²）：与适配层缺省一致。 */
const GRAVITY = 9.80665

const SECTION_ROOT: FrameSectionDef = {
  id: 1,
  name: '变截面根部 300×600',
  shape: 'rect',
  params: { b: WIDTH, h: ROOT_HEIGHT },
}
const SECTION_TIP: FrameSectionDef = {
  id: 2,
  name: '变截面端部 300×300',
  shape: 'rect',
  params: { b: WIDTH, h: TIP_HEIGHT },
}
const MATERIAL = { id: 3, name: 'C40', kind: 'concrete' as const, E: MODULUS, nu: 0.2, density: DENSITY }

/** 沿杆长高度 h(x)：两端桩号之间线性变化。 */
function heightAt(x: number): number {
  return ROOT_HEIGHT + (TIP_HEIGHT - ROOT_HEIGHT) * (x / LENGTH)
}

/** 截面积 A(x) = b·h(x)。 */
function areaAt(x: number): number {
  return WIDTH * heightAt(x)
}

/** 截面惯性矩 I(x) = b·h(x)³/12（绕水平轴弯曲）。 */
function inertiaAt(x: number): number {
  return (WIDTH * heightAt(x) ** 3) / 12
}

/**
 * 复合 Simpson 积分（`n` 必须为偶数）。
 *
 * 参照值必须**独立于派生层**：这里只读物理量公式，不碰 `derive.ts` 的任何中间量。
 */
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
 * 单位荷载法挠度 `δ = ∫₀ᴸ M(x)·m(x)/(E·I(x)) dx`（向下为正的幅值）。
 *
 * 端部集中力 `P` 的弯矩 `M(x) = P·(L−x)`，单位力弯矩 `m(x) = (L−x)`，
 * 于是 `δ = P·∫(L−x)²/(E·I(x)) dx`。Simpson 1e4 点，截断误差远小于 1e-9。
 */
function bendingDeflection(load: number): number {
  return simpson((x) => (load * (LENGTH - x) ** 2) / (MODULUS * inertiaAt(x)), 0, LENGTH, 10_000)
}

/**
 * Timoshenko 剪切挠度参照：`δ_shear = ∫ V·v/(κ·G·A(x)) dx`。
 *
 * 端部集中力的剪力 `V = P`（常数），单位力剪力 `v = 1`，矩形 `κ = 5/6`
 * （与 `section-shapes.ts` 的 `Asu/Asv` 同一口径）。它用来把"剪切变形"与
 * "细分误差"分开：两者是独立的误差源，混在一起就无法判断细分是否收敛。
 */
function shearDeflection(load: number): number {
  const shearModulus = MODULUS / (2 * (1 + 0.2))
  return simpson(
    (x) => load / ((5 / 6) * shearModulus * areaAt(x)),
    0,
    LENGTH,
    10_000,
  )
}

/** 自重总反力参照：`ρ·g·∫A(x)dx`。 */
function selfWeightReference(): number {
  return DENSITY * GRAVITY * simpson(areaAt, 0, LENGTH, 10_000)
}

/* ───────────────────────── 文档夹具 ───────────────────────── */

/** 变截面悬臂文档：固定 i 端，所有荷载作用在同一个工况（名「工况」）。 */
function taperedCantilever(options: {
  readonly taperSegments?: number
  readonly tipLoad?: number
  readonly lineLoad?: number
  readonly selfWeight?: boolean
}): StructModel {
  const loads: Load[] = []
  if (options.tipLoad !== undefined) {
    loads.push({ kind: 'nodal', member: 1, end: 'j', components: { fz: options.tipLoad } })
  }
  if (options.lineLoad !== undefined) {
    loads.push({ kind: 'line', member: 1, direction: 'local-z', q: options.lineLoad })
  }
  const pattern: LoadPattern = {
    id: 1,
    name: '荷载',
    kind: 'dead',
    loads,
    ...(options.selfWeight === true ? { selfWeightMultiplier: 1 } : {}),
  }
  return {
    name: '变截面悬臂',
    frameSections: [SECTION_ROOT, SECTION_TIP],
    surfaceSections: [],
    materials: [MATERIAL],
    members: [
      {
        id: 1,
        kind: 'frame',
        materialId: 3,
        points: [
          [0, 0, 0],
          [LENGTH, 0, 0],
        ],
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 2 },
          ],
        },
        ...(options.taperSegments === undefined ? {} : { taperSegments: options.taperSegments }),
      },
    ],
    supports: [{ id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [pattern],
    loadCases: [{ name: '工况', type: 'linear-static', loads: [{ pattern: '荷载', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

/**
 * 常截面悬臂（**无 taper**）：单截面回归用。
 *
 * 截面取 300×450，端部集中力 −20000 N。这份文档在改造前的提交 `ee22405`
 * 上实测出的 `inputHash` / 位移 / 反力作为逐位基准（见下方用例）。
 */
function constantSectionCantilever(): StructModel {
  return {
    name: '常截面回归基准',
    frameSections: [{ id: 31, name: '回归截面 300×450', shape: 'rect', params: { b: 0.3, h: 0.45 } }],
    surfaceSections: [],
    materials: [MATERIAL],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 31,
        materialId: 3,
        points: [
          [0, 0, 0],
          [LENGTH, 0, 0],
        ],
      },
    ],
    supports: [{ id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
    patterns: [
      {
        id: 1,
        name: '端部荷载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -20_000 } }],
      },
    ],
    loadCases: [{ name: '端部荷载', type: 'linear-static', loads: [{ pattern: '端部荷载', factor: 1 }], spec: { type: 'linear-static' } }],
  }
}

/**
 * 验收专用派生规则：把剪切面积设为 `∞`，退回 Euler–Bernoulli。
 *
 * 这是适配层文档里写明的正式开关（`Asu/Asv = Infinity` → 内核 `A_s = ∞` →
 * `φ = 0`），不是绕过校验：它让有限元与"纯弯曲参照积分"处于同一物理口径。
 */
const EULER_RULES: DerivationRules = {
  ...DEFAULT_RULES,
  fingerprint: 'acceptance/euler-bernoulli-v1',
  propsFor: (member, definitions) => ({
    ...DEFAULT_RULES.propsFor(member, definitions),
    Asu: Number.POSITIVE_INFINITY,
    Asv: Number.POSITIVE_INFINITY,
  }),
}

/* ───────────────────────── 求解与结果读取 ───────────────────────── */

function createSolver(): FemrsSolver {
  return new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH! }) })
}

/** 取某工况结果；缺失即显式失败（不把一个"没算"当成"全零"）。 */
function caseResult(result: LegacySolveResult, name: string): CaseResult {
  const found = result.cases[name]
  if (found === undefined) {
    throw new Error(`结果里没有工况「${name}」：实际有 ${Object.keys(result.cases).join('、')}`)
  }
  return found
}

/** 取某结点某自由度的位移。 */
function displacement(result: CaseResult, node: number, dof: number): number {
  const value = result.displacements?.[(node - 1) * 6 + dof]
  if (value === undefined) {
    throw new Error(`结点 ${node} 的自由度 ${dof} 位移缺失；内核结果长度与模型不一致`)
  }
  return value
}

/** 反力之和（按分量 0=x / 1=y / 2=z 汇总所有结点）。 */
function reactionSum(result: CaseResult, component: 0 | 1 | 2): number {
  const reactions = result.reactions
  if (reactions === undefined) throw new Error('结果里没有支座反力')
  let total = 0
  for (let index = component; index < reactions.length; index += 6) {
    total += reactions[index] ?? 0
  }
  return total
}

/** 变截面悬臂的端部结点 id（memberToNodes 的最后一项）。 */
function tipNode(derived: DerivationResult): number {
  const nodes = derived.memberToNodes.get(1)
  const tip = nodes?.[nodes.length - 1]
  if (tip === undefined) throw new Error('变截面悬臂没有端部结点')
  return tip
}

/** 相对误差（分母取参照值的绝对值）。 */
function relativeError(actual: number, expected: number): number {
  return Math.abs(actual - expected) / Math.abs(expected)
}

/* ───────────────────────── 验收用例 ───────────────────────── */

test(
  '真机验收：变截面悬臂挠度对独立 Simpson 积分收敛（2/4/8/16 段单调，16 段 < 0.5%）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const solver = createSolver()
    // 端部集中力向下（−Z）；参照取幅值（单位荷载法）。
    const tipLoad = -1
    const reference = bendingDeflection(Math.abs(tipLoad))

    const errors: number[] = []
    for (const segments of [2, 4, 8, 16]) {
      const derived = deriveAnalysisModel(
        taperedCantilever({ taperSegments: segments, tipLoad }),
        EULER_RULES,
      )
      const result = toLegacyResult(await solver.solve(derived.model))
      const tip = displacement(caseResult(result, '工况'), tipNode(derived), 2)
      // 端部荷载向 −Z，挠度应为负（向下）；参照是幅值。
      assert.ok(tip < 0, `端部挠度应为负（向下），实际 ${tip}`)
      const error = relativeError(Math.abs(tip), reference)
      errors.push(error)
      t.diagnostic(
        `taperSegments=${segments}：δ=${Math.abs(tip).toExponential(9)} m，` +
          `参照 ${reference.toExponential(9)} m，相对误差 ${(error * 100).toFixed(4)}%`,
      )
    }

    // 单调收敛：段数每翻倍，误差必须严格下降（否则"细分"没有在起作用）。
    for (let index = 1; index < errors.length; index += 1) {
      assert.ok(
        errors[index]! < errors[index - 1]!,
        `收敛不单调：${[2, 4, 8, 16][index]} 段误差 ${errors[index]} 不小于 ` +
          `${[2, 4, 8, 16][index - 1]} 段的 ${errors[index - 1]}`,
      )
    }
    // 16 段 < 0.5%。
    assert.ok(
      errors[errors.length - 1]! < 0.005,
      `16 段相对误差 ${(errors[errors.length - 1]! * 100).toFixed(4)}% 应 < 0.5%`,
    )

    // 剪切挠度是**另一条独立误差源**：默认 Timoshenko 与 Euler–Bernoulli 的挠度
    // 之差就是它。用独立的 `∫V·v/(κGA)dx` 对拍，并验证它也随细分收敛——说明
    // 上面 0.5% 的口径里没有被剪切变形污染。
    const shearReference = shearDeflection(Math.abs(tipLoad))
    const shearErrors: number[] = []
    for (const segments of [4, 16]) {
      const timoshenkoDerived = deriveAnalysisModel(
        taperedCantilever({ taperSegments: segments, tipLoad }),
      )
      const timoshenkoResult = toLegacyResult(await solver.solve(timoshenkoDerived.model))
      const timoshenko = Math.abs(
        displacement(caseResult(timoshenkoResult, '工况'), tipNode(timoshenkoDerived), 2),
      )
      const eulerDerived = deriveAnalysisModel(
        taperedCantilever({ taperSegments: segments, tipLoad }),
        EULER_RULES,
      )
      const eulerResult = toLegacyResult(await solver.solve(eulerDerived.model))
      const euler = Math.abs(displacement(caseResult(eulerResult, '工况'), tipNode(eulerDerived), 2))
      const shear = timoshenko - euler
      const shearError = relativeError(shear, shearReference)
      shearErrors.push(shearError)
      t.diagnostic(
        `taperSegments=${segments}：剪切挠度 ${shear.toExponential(9)} m，` +
          `参照 ${shearReference.toExponential(9)} m，相对误差 ${(shearError * 100).toFixed(4)}%`,
      )
    }
    assert.ok(
      shearErrors[1]! < shearErrors[0]!,
      `剪切挠度应随细分收敛：16 段 ${shearErrors[1]} 应小于 4 段 ${shearErrors[0]}`,
    )
    assert.ok(shearErrors[1]! < 0.005, `16 段剪切挠度相对误差 ${shearErrors[1]} 应 < 0.5%`)
  },
)

test(
  '真机验收：变截面自重总反力 = ρ·g·∫A(x)dx（相对误差 < 1e-9）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const solver = createSolver()
    const derived = deriveAnalysisModel(taperedCantilever({ taperSegments: 4, selfWeight: true }))
    const result = toLegacyResult(await solver.solve(derived.model))
    const sumRz = reactionSum(caseResult(result, '工况'), 2)
    const expected = selfWeightReference()
    const error = relativeError(sumRz, expected)
    t.diagnostic(
      `自重：ΣRz=${sumRz.toFixed(6)} N，参照 ρ·g·∫A dx=${expected.toFixed(6)} N，` +
        `相对误差 ${error.toExponential(3)}`,
    )
    assert.ok(sumRz > 0, '自重向下，反力应向上（正）')
    assert.ok(error < 1e-9, `自重相对误差 ${error} 应 < 1e-9`)
  },
)

test(
  '真机验收：任意工况 ΣR = 总外荷载（线荷载按段分摊、自重）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const solver = createSolver()
    const lineLoad = -10_000
    const cases: { readonly label: string; readonly options: Parameters<typeof taperedCantilever>[0]; readonly expected: number }[] = [
      // 荷载向下为负、反力向上为正：平衡即 ΣR = −ΣF（外荷载合力）。
      {
        label: '线荷载（按段分摊）',
        options: { taperSegments: 4, lineLoad },
        expected: -lineLoad * LENGTH,
      },
      {
        label: '自重',
        options: { taperSegments: 4, selfWeight: true },
        expected: selfWeightReference(),
      },
      {
        label: '线荷载 + 自重',
        options: { taperSegments: 4, lineLoad, selfWeight: true },
        expected: -lineLoad * LENGTH + selfWeightReference(),
      },
    ]

    for (const item of cases) {
      const derived = deriveAnalysisModel(taperedCantilever(item.options))
      const result = toLegacyResult(await solver.solve(derived.model))
      const found = caseResult(result, '工况')
      const sumRz = reactionSum(found, 2)
      const error = relativeError(sumRz, item.expected)
      t.diagnostic(
        `${item.label}：ΣRz=${sumRz.toFixed(6)} N，总外荷载=${item.expected.toFixed(6)} N，` +
          `相对误差 ${error.toExponential(3)}`,
      )
      assert.ok(error < 1e-9, `${item.label}：ΣRz=${sumRz} 应为 ${item.expected}`)
      // 无水平荷载：ΣRx / ΣRy 必须是 0（绝对容差，避免 0 相对误差的除法）。
      assert.ok(Math.abs(reactionSum(found, 0)) < 1e-6, `${item.label}：ΣRx 应为 0`)
      assert.ok(Math.abs(reactionSum(found, 1)) < 1e-6, `${item.label}：ΣRy 应为 0`)
    }
  },
)

test(
  '真机验收：分段边界处弯矩连续（相邻段端力差 < 1e-6 相对）',
  { skip: FEMRS_SKIP },
  async (t) => {
    const solver = createSolver()
    const tipLoad = 1
    const segments = 8
    // 静力校核用正号幅值即可（反力/端力符号与荷载方向一致翻转）。
    const derived = deriveAnalysisModel(taperedCantilever({ taperSegments: segments, tipLoad }))
    const result = toLegacyResult(await solver.solve(derived.model))
    const endForces = caseResult(result, '工况').localEndForces
    assert.ok(endForces !== undefined, '应有局部端力')
    assert.equal(endForces.elementIds.length, segments, '每段一个单元')

    // frame3d 端力是 12 元组 `[u,v,w,rx,ry,rz]×2`：i 端 ry = 下标 4，j 端 ry = 下标 10。
    // 端部竖向荷载使梁在局部 x–z 平面弯曲，弯矩就是 `ry`。
    const momentAt = (element: number, end: 'i' | 'j'): number => {
      const start = endForces.offsets[element]!
      const value = endForces.values[start + (end === 'i' ? 4 : 10)]
      if (value === undefined) throw new Error(`单元 ${element} 的 ${end} 端弯矩缺失`)
      return value
    }

    // 固定端弯矩的独立校核：|M(0)| = P·L = 6 N·m（静力平衡，与细分无关）。
    const fixedMoment = Math.abs(momentAt(0, 'i'))
    assert.ok(
      Math.abs(fixedMoment - tipLoad * LENGTH) < 1e-9,
      `固定端弯矩 ${fixedMoment} 应等于 P·L = ${tipLoad * LENGTH}`,
    )

    for (let element = 0; element + 1 < segments; element += 1) {
      const left = momentAt(element, 'j')
      const right = momentAt(element + 1, 'i')
      const scale = Math.max(Math.abs(left), Math.abs(right))
      assert.ok(scale > 0, `第 ${element + 1}/${element + 2} 段边界弯矩不应为 0（否则连续性检查空转）`)
      const jump = Math.abs(left + right) / scale
      t.diagnostic(
        `边界 ${element + 1}：左段 j 端 M=${left.toExponential(9)}，` +
          `右段 i 端 M=${right.toExponential(9)}，相对跳变 ${jump.toExponential(3)}`,
      )
      // 两段共用同一物理结点、局部轴同向：节点上两个单元端弯矩必须等值反向。
      assert.ok(jump < 1e-6, `第 ${element + 1} 段边界弯矩不连续：相对跳变 ${jump}`)
    }
  },
)

test(
  '真机验收：无 taper 构件的位移/反力逐位等于改造前（ee22405）基准',
  { skip: FEMRS_SKIP },
  async (t) => {
    // 数值基准采集自改造前的提交 ee22405（同一份文档、同一内核），用于证明
    // "只加了映射/变截面分支，常截面路径的数值逐位没变"。
    //
    // `inputHash` 已随派生指纹 v19 → v21 更新：v20 让 props 多出**只给验算用**的
    // `WplU/WplV`（不影响刚度矩阵），v21 把等于缺省值的 P-Δ 参数归一化掉。
    // 因此哈希不再等于 ee22405，但位移/反力仍必须逐位相同——只改 props 里
    // 求解器不读的键，不该改变任何求解结果。
    //
    // 旧值 e023f023 → 新值 4a3651e0；原因：IR 形状从 analysisType/loadCases 变为
    // cases:{type,spec,payload}（ADR-0024 §1），而 inputHash 覆盖整个 IR——形状变，
    // 哈希就该变。这是**有意的契约变更**，不是放宽容差：可解内容未变，位移/反力
    // 仍逐位等于 ee22405 基准（见下两条断言）。
    const BASELINE = {
      inputHash: '4a3651e0',
      tipW: -0.019527962013295347,
      sumRz: 20_000,
    } as const

    const derived = deriveAnalysisModel(constantSectionCantilever())
    const actualHash = hashAnalysisModel(derived.model)
    assert.equal(
      actualHash,
      BASELINE.inputHash,
      'inputHash 变了说明常截面路径的 IR 又变了（v19→v21 之后的基准）',
    )

    const solver = createSolver()
    const result = toLegacyResult(await solver.solve(derived.model))
    const found = caseResult(result, '端部荷载')
    const tip = displacement(found, tipNode(derived), 2)
    // 逐位相等（不是近似）：IR 逐位相同 + 内核相同 ⇒ 位移必须逐位相同。
    assert.equal(tip, BASELINE.tipW, `端部挠度应为基准值 ${BASELINE.tipW}（逐位）`)
    assert.equal(reactionSum(found, 2), BASELINE.sumRz, '反力应为基准值（逐位）')
    t.diagnostic(`常截面回归：inputHash=${actualHash}，tipW=${tip}，ΣRz=${reactionSum(found, 2)}`)
  },
)
