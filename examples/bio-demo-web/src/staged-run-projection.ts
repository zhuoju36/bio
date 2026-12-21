/**
 * 施工阶段结果 → 结果页可消费的「工况视图」投影。
 *
 * 为什么需要这层投影
 * ------------------
 * `StagedAnalysisRun` 与 `AnalysisRun` 是两个**不同的结果缓存槽**（ADR-0022
 * §五）：前者按阶段哈希绑定、后者按一次性完整模型的哈希绑定；它们不能互相
 * 顶替。但当前结果页的工况选择、变形图、内力图和结果表都只认识
 * `AnalysisRun.result.cases` 这一种入口。
 *
 * 这里只做**展示层投影**：把一个阶段末的**累计量**包成一条静力工况，供现有
 * 结果视图消费。它不回写服务端的一次性结果槽，也不改变 `run()` / `runStaged()`
 * 的语义；文档编辑后仍由阶段哈希判断是否过期（`stagedResult()` 会先返回
 * `undefined`，不会让旧投影流到界面）。
 *
 * 为什么取累计量
 * --------------
 * 施工阶段关心的是「建到这一阶段末，结构处于什么状态」。内核/编排层给出的
 * 累计位移、反力与端力就是这个状态；`stage.result.cases` 里的 `cases` 是
 * **本阶段增量**，把它直接拿来画会少掉前序阶段已经发生的变形与内力。
 */

import type {
  CaseOutcome,
  CaseResult,
  ElementLocalEndForces,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisRun,
  StagedAnalysisRun,
  StagedStageQuantities,
} from '@building-in-one/bio-plugin-struct-workbench'

/** 阶段结果的一次展示用投影。 */
export interface StagedRunProjection {
  /**
   * 供现有结果入口消费的投影；`caseName` 指向最后一个阶段，作为默认结果。
   */
  readonly run: AnalysisRun
  /** 按施工顺序排列的阶段名（阶段结果的工况名）。 */
  readonly stageNames: readonly string[]
}

/**
 * 按逐单元口径把阶段端力拆成 `localEndForces`（`frame3d` / `frame3d-plastic`）
 * 与 `globalEndForces`（`cable` / `frame3d-corotational` / `shell3` / `shell4` 等）。
 *
 * 原因：工作台 `buildCableBody` 与 `cableAxialRows` 只认 `caseResult.globalEndForces`，
 * 而梁柱内力表读 `caseResult.localEndForces`。整表都写进 `localEndForces` 会让
 * 施工阶段的索构件在界面失去轴力与极值。
 */
function partitionEndForcesByBasis(endForces: ElementLocalEndForces): {
  readonly localEndForces?: ElementLocalEndForces
  readonly globalEndForces?: ElementLocalEndForces
} {
  const count = endForces.elementIds.length
  if (count === 0) return {}
  let localCount = 0
  let globalCount = 0
  for (let i = 0; i < count; i += 1) {
    if (endForces.bases[i] === 'global') globalCount += 1
    else localCount += 1
  }
  if (globalCount === 0) return { localEndForces: endForces }
  if (localCount === 0) return { globalEndForces: endForces }

  const collect = (targetBasis: 'local' | 'global', expectedCount: number): ElementLocalEndForces => {
    const elementIds = new Uint32Array(expectedCount)
    const offsets = new Uint32Array(expectedCount + 1)
    const bases: ElementLocalEndForces['bases'][number][] = []
    const types: string[] = []
    let valueLength = 0
    for (let i = 0; i < count; i += 1) {
      const basis = endForces.bases[i] ?? 'local'
      if (basis !== targetBasis) continue
      const start = endForces.offsets[i] ?? 0
      const end = endForces.offsets[i + 1] ?? start
      valueLength += Math.max(0, end - start)
    }
    const values = new Float64Array(valueLength)
    let slot = 0
    let cursor = 0
    for (let i = 0; i < count; i += 1) {
      const basis = endForces.bases[i] ?? 'local'
      if (basis !== targetBasis) continue
      const start = endForces.offsets[i] ?? 0
      const end = endForces.offsets[i + 1] ?? start
      values.set(endForces.values.subarray(start, end), cursor)
      cursor += Math.max(0, end - start)
      elementIds[slot] = endForces.elementIds[i] ?? 0
      offsets[slot + 1] = cursor
      bases.push(basis)
      types.push(endForces.types[i] ?? '')
      slot += 1
    }
    return { values, offsets, elementIds, bases, types }
  }

  return {
    localEndForces: collect('local', localCount),
    globalEndForces: collect('global', globalCount),
  }
}

/** 一条阶段累计量 → 现有静力工况结果。缺省字段保持缺省（不补零）。 */
function caseResultOf(stage: StagedStageQuantities): CaseResult {
  const partitioned =
    stage.endForces === undefined ? undefined : partitionEndForcesByBasis(stage.endForces)
  return {
    displacements: stage.displacements,
    ...(stage.reactions === undefined ? {} : { reactions: stage.reactions }),
    ...(partitioned?.localEndForces === undefined
      ? {}
      : { localEndForces: partitioned.localEndForces }),
    ...(partitioned?.globalEndForces === undefined
      ? {}
      : { globalEndForces: partitioned.globalEndForces }),
  }
}

/**
 * 把当前施工阶段结果投影成「每个阶段末一条工况」的 `AnalysisRun`。
 *
 * - 阶段顺序保持施工顺序，便于结果下拉按施工过程查看；
 * - 默认工况取最后一个阶段（完成态），避免打开结果时先看到只建了一层的状态；
 * - 阶段结果缺少 `endForces`（当前非线性阶段的产物可能没有）时省略端力，
 *   不把它伪造成零内力。
 */
export function projectStagedRun(
  staged: StagedAnalysisRun,
  stagedCaseNames: readonly string[] = [],
): StagedRunProjection {
  const stages = staged.stages
  const last = stages[stages.length - 1]
  if (last === undefined) {
    throw new Error(
      '施工阶段结果里没有任何阶段：无法建立结果页的阶段工况投影（阶段数为 0）。',
    )
  }

  const cases: Record<string, CaseOutcome> = Object.create(null)
  const statuses: Record<string, 'finished'> = Object.create(null)
  for (const stage of stages) {
    cases[stage.name] = { kind: 'static', result: caseResultOf(stage.cumulative) }
    statuses[stage.name] = 'finished'
  }
  // 容器工况的状态：它没有独立结果项（结果在阶段工况里），但工况树要显示完成。
  for (const caseName of stagedCaseNames) statuses[caseName] = 'finished'

  const result: SolveResult = {
    cases,
    combinations: {},
    provenance: last.result.provenance,
    statuses,
    problems: {},
  }
  const run: AnalysisRun = {
    solverId: staged.solverId,
    inputHash: staged.inputHash,
    dofs: staged.dofs,
    derivedFingerprint: staged.derivedFingerprint,
    result,
    elapsedMs: staged.elapsedMs,
    ranAt: staged.ranAt,
    caseName: last.name,
  }
  return { run, stageNames: stages.map((stage) => stage.name) }
}

/**
 * 文档里的施工阶段工况名（`staged-construction` 容器）。
 *
 * 结果页的阶段工况投影只放每个阶段的结果；这个容器工况本身没有单独的
 * 结果数组，但工况树仍按它的名字查状态。把它的状态一起写进投影，避免
 * 阶段已经算完、工况树却还显示「未运行」。
 */
export function stagedCaseNamesOf(
  document: ProjectDocumentV8 | null | undefined,
): readonly string[] {
  const cases = document?.loadCases
  if (!Array.isArray(cases)) return []
  const names: string[] = []
  for (const loadCase of cases) {
    if (loadCase?.type !== 'staged-construction') continue
    if (typeof loadCase.name === 'string' && loadCase.name !== '') names.push(loadCase.name)
  }
  return names
}
