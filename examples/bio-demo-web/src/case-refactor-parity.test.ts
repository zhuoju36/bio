/**
 * **P2 的出口对拍**：工况即分析（ADR-0024）重构前后，可解内容的数值必须逐位一致。
 *
 * 这些用例不复用任何"旧形状适配器"（`test-support.ts` 那一类投影）：它们走**真实
 * 文档 → 派生 → 编排 → 真机 femrs 内核**的完整链路，只按 v4 的公开契约
 * （`CaseOutcome` / `SolveResult.combinations` / `statuses` / `problems`）读结果。
 *
 * 判据是 `Object.is`（逐位，不做容差）。理由：重构只改 IR 的**形状**，不改任何
 * 物理；同一份输入、同一个内核，结果的二进制表示必须完全相同。任何一位不同都
 * 说明有东西被重算了或读错了——用容差会把它藏起来。
 *
 * 基准数字全部**实测**自本文件下面那份夹具（portal-frame，见
 * `struct-wiring-test-helpers.ts` 的 `portalFrameDocument()`），不是抄来的：
 * 每条断言上方注明"这个数是从哪来的"（工况 / 模型 / 读取口径）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CASE_PROBLEM_CODES,
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
  caseAnalysisType,
  caseResultOf,
  combineCaseResults,
  firstOutcomeOfKind,
} from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisCase,
  AnalysisModel,
  BucklingOutcome,
  CaseOutcome,
  CaseResult,
  DocumentLoadCase,
  ModalOutcome,
  ProjectDocument,
  SolveResult,
  StructSolverService,
} from '@zhuoju36/bio-struct-analysis'
import { StructWorkbench } from '@zhuoju36/bio-plugin-struct-workbench'
import { FemrsSolver } from '@zhuoju36/bio-struct-solver-femrs'
import { createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

import { FEMRS_PATH, FEMRS_SKIP, createTestWorkbench, portalFrameDocument } from './struct-wiring-test-helpers.ts'

/* ─────────────────────────── 读数口径 ─────────────────────────── */

/** 某一自由度的反力分量和（每结点 `dofs` 个分量；index 2 = 全局 Z 平动）。 */
function reactionSum(result: CaseResult, dofs: number, component: number): number {
  const reactions = result.reactions
  assert.ok(reactions !== undefined, '静力求解必须给出反力')
  let total = 0
  for (let index = component; index < reactions.length; index += dofs) {
    total += reactions[index] ?? 0
  }
  return total
}

/** `max(|u|)`：逐位取绝对值最大的那个分量的**模**。 */
function maxAbsDisplacement(result: CaseResult): number {
  const displacements = result.displacements
  assert.ok(displacements !== undefined, '静力求解必须给出位移')
  let max = 0
  for (const value of displacements) {
    const magnitude = Math.abs(value)
    if (magnitude > max) max = magnitude
  }
  return max
}

/** 逐位断言两个数完全相同（不用容差）。 */
function assertSameBits(actual: number, expected: number, label: string): void {
  assert.ok(
    Object.is(actual, expected),
    `${label}：实际 ${String(actual)}，基准 ${String(expected)}（逐位必须相同）`,
  )
}

/** 逐位断言两个浮点数组完全相同（长度也相同）。 */
function assertSameBitsArray(
  actual: Float64Array | readonly number[],
  expected: readonly number[],
  label: string,
): void {
  assert.equal(actual.length, expected.length, `${label}：长度不同`)
  for (let index = 0; index < expected.length; index++) {
    assertSameBits(actual[index]!, expected[index]!, `${label}[${index}]`)
  }
}

/** 用全新的工作台跑同一份文档：对拍要求两遍都是独立会话，不能借缓存。 */
async function runDocument(document: ProjectDocument): Promise<SolveResult> {
  assert.ok(FEMRS_PATH !== undefined, 'FEMRS_SKIP 为 false 时模块路径必须存在')
  const workbench = createTestWorkbench(FEMRS_PATH)
  workbench.open(document)
  const run = await workbench.run()
  return run.result
}

/**
 * portal-frame 的恒载 / 风载两条工况 + 一条基本组合（文档本身就是 v4）。
 *
 * 期望值**取自重构前 P1 提交 `37c2436` 的实测输出**（不是本次运行，也不是
 * P2 代码的自证）：
 *
 * ```text
 * git worktree add /tmp/bio-p1 37c2436 && cd /tmp/bio-p1 && pnpm install --offline
 * # 用 P1 代码：buildWorkspace('portal-frame').document → StructModelStore.derive()
 * #            → FemrsSolver.solve()（同一个 FEMRS_MODULE 产物）
 * # 读 result.cases[工况名].{reactions,displacements}，逐分量求和 / 取 |max|
 * ```
 *
 * 数字用 `String(v)`（JS 最短往返表示，不丢有效位）写出。
 */
const LINEAR_BASELINE = {
  // 工况「恒载」：门式刚架（6 m 跨 / 4 m 柱，梁分两段）× 恒载样式（竖向下压）。
  // ΣRz = 总竖向荷载 60000 N 的浮点累加结果；ΣRx 只剩抵消后的舍入残差。
  dead: {
    sumRz: 59999.99999999998,
    sumRx: 2.9103830456733704e-11,
    maxU: 0.001074318244776471,
  },
  // 工况「风载」：水平风压 30 kN（沿全局 X）→ ΣRx = −30000，ΣRz 只剩舍入残差。
  wind: {
    sumRz: -1.8189894035458565e-12,
    sumRx: -29999.999999999978,
    maxU: 0.0016484943476190869,
  },
  // 组合「基本组合」= 1.2×恒载 + 1.4×风载（linear-add）：
  // ΣRz = 1.2×60000 + 1.4×0 = 72000（浮点累加）；ΣRx = 1.2×0 + 1.4×(−30000) = −42000。
  combined: {
    sumRz: 71999.99999999997,
    sumRx: -41999.999999999935,
    maxU: 0.0023138597287850116,
  },
} as const

test('对拍①线性：恒载 / 风载 / 基本组合的 ΣRz、ΣRx 与 max|u| 逐位等于基准', { skip: FEMRS_SKIP }, async () => {
  const result = await runDocument(portalFrameDocument())

  const dead = caseResultOf(result, '恒载')
  const wind = caseResultOf(result, '风载')
  const combined = result.combinations['基本组合']
  assert.ok(dead !== undefined, '应有「恒载」的静力结果')
  assert.ok(wind !== undefined, '应有「风载」的静力结果')
  assert.ok(combined !== undefined, '应有「基本组合」的组合结果')

  // dofs=6（frame3d）：z 平动是每结点第 3 个分量（下标 2）。
  const dofs = 6
  assertSameBits(reactionSum(dead, dofs, 2), LINEAR_BASELINE.dead.sumRz, '恒载 ΣRz')
  assertSameBits(reactionSum(dead, dofs, 0), LINEAR_BASELINE.dead.sumRx, '恒载 ΣRx')
  assertSameBits(maxAbsDisplacement(dead), LINEAR_BASELINE.dead.maxU, '恒载 max|u|')

  assertSameBits(reactionSum(wind, dofs, 2), LINEAR_BASELINE.wind.sumRz, '风载 ΣRz')
  assertSameBits(reactionSum(wind, dofs, 0), LINEAR_BASELINE.wind.sumRx, '风载 ΣRx')
  assertSameBits(maxAbsDisplacement(wind), LINEAR_BASELINE.wind.maxU, '风载 max|u|')

  assertSameBits(reactionSum(combined, dofs, 2), LINEAR_BASELINE.combined.sumRz, '基本组合 ΣRz')
  assertSameBits(reactionSum(combined, dofs, 0), LINEAR_BASELINE.combined.sumRx, '基本组合 ΣRx')
  assertSameBits(maxAbsDisplacement(combined), LINEAR_BASELINE.combined.maxU, '基本组合 max|u|')
})

/* ─────────────────── 模态 / 屈曲：同参数 → 逐位同结果 ─────────────────── */

/** 在门式刚架上追加一条模态工况（v4：类型与参数在工况上，ADR-0024 §1）。 */
function modalDocument(numModes: number): ProjectDocument {
  const base = portalFrameDocument()
  const modal: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes, massSource: 'dead', method: 'eigen' },
  }
  // 模态的质量来自材料密度；演示夹具的 C30 没写 density（静力不需要），
  // 这里补上明确的 7850？不——C30 是混凝土：2400 kg/m³。取一个**显式**值，
  // 不依赖任何隐含缺省（否则两遍"同参数"也可能因材料来源不同而不同）。
  return {
    ...base,
    materials: base.materials.map((material) => ({ ...material, density: 2400 })),
    loadCases: [...base.loadCases, modal],
  }
}

/** 在门式刚架上追加一条屈曲工况（参考工况 = 恒载）。 */
function bucklingDocument(referenceCase: string): ProjectDocument {
  const base = portalFrameDocument()
  const buckling: AnalysisCase = {
    name: '屈曲',
    type: 'buckling',
    spec: { type: 'buckling', numModes: 3, referenceCase },
  }
  return { ...base, loadCases: [...base.loadCases, buckling] }
}

/** 取模态结果；没有就显式失败（不把"没给"读成零频）。 */
function modalOf(result: SolveResult): ModalOutcome {
  const modal = firstOutcomeOfKind(result, 'modal')?.modal
  assert.ok(modal !== undefined, '应返回模态结果')
  return modal
}

function bucklingOf(result: SolveResult): BucklingOutcome {
  const buckling = firstOutcomeOfKind(result, 'buckling')?.buckling
  assert.ok(buckling !== undefined, '应返回屈曲结果')
  return buckling
}

/**
 * 模态：portal-frame + `numModes=3`，材料密度显式 2400 kg/m³（上面 `modalDocument`）。
 *
 * 期望值**取自重构前 P1 提交 `37c2436` 的实测输出**（不是本次运行）：
 *
 * ```text
 * git worktree add /tmp/bio-p1 37c2436 && cd /tmp/bio-p1 && pnpm install --offline
 * # P1 代码：buildWorkspace('portal-frame').document
 * #   + materials.density=2400 + loadCases 追加 {type:'modal',spec:{numModes:3,...}}
 * #   → StructModelStore.derive() → FemrsSolver.solve()
 * # 读 result.modal.frequencies，JSON.stringify(Array.from(...))
 * ```
 */
const MODAL_FREQUENCIES_P1 = [
  5.896068305116756,
  9.83443083684154,
  10.591351856693606,
] as const

/**
 * 屈曲：portal-frame + `numModes=3`、`referenceCase='恒载'`。
 *
 * 期望值**取自重构前 P1 提交 `37c2436` 的实测输出**（不是本次运行）；
 * 采集脚本与模态同一条，读 `result.buckling.factors`。
 */
const BUCKLING_FACTORS_P1 = [
  329.54826132516786,
  462.9063813295815,
  1063.1879267212814,
] as const

test('对拍②模态：numModes 相同 → 频率列表逐位等于 P1 实测基准', { skip: FEMRS_SKIP }, async () => {
  const first = modalOf(await runDocument(modalDocument(3)))

  assert.equal(first.frequencies.length, 3, '文档写 3 阶，内核只提取 3 阶')
  // 跨版本对拍：期望值来自 P1，不是"再跑一遍自己"。
  assertSameBitsArray(first.frequencies, MODAL_FREQUENCIES_P1, 'P1 频率基准')
  // 附加：同一输入独立再跑一遍，结果也必须逐位相同（确定性）。
  const second = modalOf(await runDocument(modalDocument(3)))
  assertSameBitsArray(second.frequencies, MODAL_FREQUENCIES_P1, '第二遍独立求解')
})

test('对拍③屈曲：referenceCase 相同 → 屈曲因子逐位等于 P1 实测基准', { skip: FEMRS_SKIP }, async () => {
  const first = bucklingOf(await runDocument(bucklingDocument('恒载')))

  assert.equal(first.factors.length, 3, '文档写 3 阶屈曲')
  assertSameBitsArray(first.factors, BUCKLING_FACTORS_P1, 'P1 屈曲因子基准')
  const second = bucklingOf(await runDocument(bucklingDocument('恒载')))
  assertSameBitsArray(second.factors, BUCKLING_FACTORS_P1, '第二遍独立求解')
})

/* ─────────────────── 组合：linear-add 与手工叠加逐位一致 ─────────────────── */

test('对拍④组合：linear-add 结果与 P1 实测基准 / 逐分量叠加逐位一致', { skip: FEMRS_SKIP }, async () => {
  const result = await runDocument(portalFrameDocument())
  const dead = caseResultOf(result, '恒载')
  const wind = caseResultOf(result, '风载')
  assert.ok(dead !== undefined && wind !== undefined)

  const implementation = result.combinations['基本组合']
  assert.ok(implementation !== undefined, '应有「基本组合」结果')

  // 跨版本基准：ΣRz=71999.99999999997、ΣRx=-41999.999999999935、max|u|=0.0023138597287850116
  // 与 `LINEAR_BASELINE.combined` 同一组数，取自 P1 提交 37c2436 的实测输出
  // （采集命令见 `LINEAR_BASELINE` 注释）；① 已经逐位断言过这三个数。

  // 与契约包的 `combineCaseResults`（编排层与求解器共用的唯一实现）逐位对拍：
  // 这是"组合没有在迁移中换算法"的直接证据。
  const expected = combineCaseResults(
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    { 恒载: dead, 风载: wind },
  )
  assertSameBitsArray(
    implementation.displacements ?? new Float64Array(),
    [...(expected.displacements ?? [])],
    '组合位移',
  )
  assertSameBitsArray(
    implementation.reactions ?? new Float64Array(),
    [...(expected.reactions ?? [])],
    '组合反力',
  )
})

/* ─────────────────── 依赖图：续算链在 P4 之前显式 could-not-start ─────────────────── */

/**
 * 在门式刚架上**只保留非线性静力工况**：A（独立）、B（续算 A）、C（独立）。
 *
 * 显式写出 `type` + `spec` + 荷载样式引用（不靠任何启发式合成）：这条用例钉的
 * 是依赖图与状态机，不是数值。用真实文档（而不是手写 IR）是因为"续算的合法性
 * 必须先过文档校验"——B 续算 A 在 v4 里是合法声明，能不能**执行**由编排层回答。
 *
 * ⚠️ 为什么不再保留恒载 / 风载（线性静力）：派生层对"非线性工况存在"的模型
 * 统一派生共旋单元（`frame3d-corotational`），而共旋单元没有线性解——同一模型里
 * 混排 linear-static 与 nonlinear-static 目前会互相拖累（这是 P2 的已知限制，
 * 记在交付报告里）。依赖图用例不需要线性工况，C 用来保证"有一条成功了"，
 * 这样失败场景下编排层仍会返回状态表而不是整批抛错。
 */
function continuationDocument(): ProjectDocument {
  const base = portalFrameDocument()
  const spec = {
    type: 'nonlinear-static' as const,
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full' as const,
  }
  const a: DocumentLoadCase = {
    name: 'A',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec,
  }
  const b: DocumentLoadCase = {
    name: 'B',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 0.5 }],
    spec,
    continuesFrom: 'A',
  }
  const c: DocumentLoadCase = {
    name: 'C',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 0.3 }],
    spec,
  }
  // 原来的「基本组合」引用恒载/风载（已不在 cases 里）：组合与工况必须一致。
  return { ...base, loadCases: [a, b, c], loadCombinations: [] }
}

/**
 * 真实 femrs 求解器；`failCase` 非空时给该工况注入一次求解失败。
 *
 * 依赖图的行为住在 **`FemrsSolver.solve()` → 编排层 `runAnalysis`** 里（求 `solveCase`）。
 * 这里替换实例上的 `solveCase` 就能制造"A 求解失败"：runAnalysis 按属性查找该方法，
 * 走的仍是生产代码路径（不是另一个替身编排实现）。
 */
function dependencySolver(options: { readonly failCase?: string }): FemrsSolver {
  assert.ok(FEMRS_PATH !== undefined, 'FEMRS_SKIP 为 false 时模块路径必须存在')
  const solver = new FemrsSolver({ load: createNodeLoader({ modulePath: FEMRS_PATH }) })
  const original = solver.solveCase.bind(solver)
  solver.solveCase = async (model, caseName, solveOptions) => {
    if (options.failCase === caseName) throw new Error(`注入：${caseName} 求解失败`)
    return original(model, caseName, solveOptions)
  }
  return solver
}

/** 一份真实编排 + 替身求解器的工作台。 */
function dependencyWorkbench(solver: StructSolverService): StructWorkbench {
  const solvers = new StructSolverRegistryImpl()
  solvers.register(solver)
  return new StructWorkbench({
    solvers,
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

test('对拍⑤依赖图：B 续算 A → B could-not-start / continuation-requires-p4；A 失败也一样', async () => {
  // 场景 1：A 正常完成，B 因为续算需要内核工况步（P4）而不执行。
  const okWorkbench = dependencyWorkbench(dependencySolver({}))
  okWorkbench.open(continuationDocument())
  const okRun = await okWorkbench.run()
  const ok = okRun.result
  assert.equal(ok.statuses['A'], 'finished', 'A（独立非线性工况）应完成')
  assert.equal(ok.statuses['C'], 'finished', 'C 是独立工况，不受续算链影响')
  assert.equal(ok.statuses['B'], 'could-not-start', 'B 不能从零偷算')
  assert.equal(ok.problems['B']?.code, 'continuation-requires-p4')
  assert.equal(ok.cases['B'], undefined, '"没算"不能伪装成"算完了"')
  // 机器可读原因必须是登记过的 code（不是随手写的字符串）。
  assert.ok(
    (CASE_PROBLEM_CODES as readonly string[]).includes(ok.problems['B']!.code),
    'problem.code 必须是 CASE_PROBLEM_CODES 里的值',
  )

  // 场景 2：A 失败。B 仍不执行；续算是**入口检查**（在"前置是否完成"之前），
  // 所以原因码仍是 continuation-requires-p4——这正是"绝不退化成从零算"的显式证据。
  const failedWorkbench = dependencyWorkbench(dependencySolver({ failCase: 'A' }))
  failedWorkbench.open(continuationDocument())
  // 请求全部工况：另有「恒载 / 风载」会成功，编排层才返回状态表而不是整批抛错。
  const failedRun = await failedWorkbench.run()
  const failed = failedRun.result
  assert.equal(failed.statuses['A'], 'not-finished', 'A 失败只置自己的状态')
  assert.equal(failed.statuses['C'], 'finished', 'C 不受 A 失败影响（失败不中断整批）')
  assert.equal(failed.statuses['B'], 'could-not-start', 'A 失败时 B 同样不能启动')
  assert.equal(failed.problems['B']?.code, 'continuation-requires-p4')
  assert.equal(failed.cases['B'], undefined)
})

/* ─────────────────── 附：v4 工况类型仍是"派生物" ─────────────────── */

test('对拍附：续算工况的求解能力类型由 spec 决定（P4 前不会按静力分派）', () => {
  const nonlinearSpec = {
    type: 'nonlinear-static' as const,
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full' as const,
  }
  const cases: readonly AnalysisCase[] = [
    { name: 'A', type: 'nonlinear-static', spec: nonlinearSpec },
    {
      name: 'B',
      type: 'nonlinear-static',
      spec: nonlinearSpec,
      continuesFrom: 'A',
    },
  ]
  // 类型到求解能力的映射只有一份（spec → 求解器入口）；续算不改变能力类型。
  assert.equal(caseAnalysisType(cases[0]!), 'nonlinear-static')
  assert.equal(caseAnalysisType(cases[1]!), 'nonlinear-static')
  assert.equal(cases[1]!.continuesFrom, 'A')
})
