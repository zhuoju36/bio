/**
 * 楼层指标 —— 多高层特化的"体系指标"部分（ADR-0017 §四、ADR-0018 §四）。
 *
 * 规范验算插件**只按指标 id 声明需求**，不 import 本插件：
 * 依赖是数据（`'storey.drift-ratio'`），不是代码，否则插件数变成 N×M。
 *
 * 三个指标的分工：
 *
 * | id | 需要 `result` | 组维度 | 工况维度 |
 * |---|---|---|---|
 * | `storey.member-count` | 否 | 每层一条 | **无**（不填 `caseName`） |
 * | `storey.drift-ratio` | 是 | 每层一条 | 每工况一条 |
 * | `storey.displacement-ratio` | 是 | 每层一条 | 每工况一条（包络组合显式跳过） |
 *
 * 层间位移角 / 位移比 / 结构化楼层指标详情的**计算**单独抽成纯函数：
 * 不依赖 cordis、不依赖注册表，能被 CLI / 测试 / HTTP 路由 / AI 工具直接调用；
 * `MetricSpec` 只是契约壳，把同一个函数交给注册表。
 *
 * ## 为什么位移要经过 `model` 才能归层
 *
 * `SolveResult.cases[c].displacements` 是**按自由度下标排列的扁平数组**
 * （长度 = 结点数 × `model.dofs`，顺序与 `model.nodes` 一致），
 * 既没有结点坐标也没有楼层。必须用同时期的 IR：
 *
 * ```text
 * 结点 i 的水平位移 uX = displacements[i * dofs + 0]
 *                        uY = displacements[i * dofs + 1]
 * 结点 i 的标高        z = model.nodes[i].coords[2]
 * ```
 *
 * 然后按楼层编组（显式作用域 / 规则标高带）取得该层的层顶/层底节点，
 * 才能得到"某一层的层间位移"与"层位移比"。这也是 `MetricSpec.compute`
 * 必须收到 `model` 的原因（见契约包 `metrics.ts`）。
 *
 * ## 指标的口径（不是规范判定）
 *
 * 层间位移角取**每层顶、底节点集合上最大水平合位移模长之差除以层高**：
 *
 *  - 合位移模长 `sqrt(uX² + uY²)`：本指标主值不区分 X/Y 两个方向。分方向给值
 *    需要第三维（方向），契约没有；结构化详情接口另给 X/Y 分向详情；
 *  - 每层取**最大值**而不是平均：扭转或平动下角点位移更大，平均值会低估
 *    层间位移角——安全方向正好相反；
 *  - 取绝对值：`top - bottom` 的符号取决于坐标系与工况方向，没有工程意义。
 *
 * 层位移比取层顶节点集合的 `max(u_i) / avg(u_i)`（`u_i = sqrt(uX²+uY²)`）：
 * 逐分量 min/max 的 RSA 包络丢失节点间同时性相位，**不捏造比值**，显式跳过。
 *
 * 因此它们是**体系指标的量化**，不是"是否满足 1/550"的判定；后者属规范验算
 * （ADR-0018），本包不提供。
 */

import {
  isEnvelopeCaseResult,
  staticResultOf,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CaseOutcome,
  CaseResult,
  GroupV7,
  MetricResult,
  MetricSkip,
  MetricSpec,
  MetricTarget,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  STOREY_ELEVATION_TOLERANCE,
  storeyAttributeProblem,
  storeyDisplayOrder,
  storeyFormOf,
  storeyGeometry,
  storeyGroups,
  storeyMembers,
  storeyNodeSets,
  storeyTowerKeyOf,
  storeyTowerOf,
} from './storey.ts'
import type { StoreyNodeSets } from './storey.ts'

/**
 * ADR-0076 F-19：非线性类结果不能一律当作可用的静力位移/设计结果。
 *
 * 未收敛、疑似跳支、P-Δ 近临界和弧长法末态都显式跳过并给出原因；
 * 缺诊断字段按旧内核语义保留（与 norm-cn 同一口径）。
 */
function unusableCaseOutcomeReason(
  name: string,
  outcome: CaseOutcome | undefined,
): string | undefined {
  if (outcome === undefined) return undefined
  switch (outcome.kind) {
    case 'nonlinear':
      if (outcome.nonlinear.converged !== true) {
        return (
          `工况「${name}」是非线性静力结果但未收敛（converged=${String(outcome.nonlinear.converged)}）：` +
          '不能用于层间位移角，请检查收敛/加载步后重算。'
        )
      }
      if (outcome.nonlinear.snapThroughSuspected === true) {
        return (
          `工况「${name}」的非线性结果疑似跳支（snapThroughSuspected=true）：` +
          '结果可能落在跳跃后的平衡分支，不能用于层间位移角。'
        )
      }
      return undefined
    case 'p-delta':
      if (outcome.pDelta.converged !== true) {
        return `工况「${name}」的 P-Δ 结果未收敛（converged=${String(outcome.pDelta.converged)}）：不能用于层间位移角。`
      }
      if (outcome.pDelta.nearCritical) {
        return (
          `工况「${name}」的 P-Δ 结果接近临界荷载（nearCritical=true）：` +
          '不可作为层间位移角的设计依据。'
        )
      }
      return undefined
    case 'arc-length':
      return (
        `工况「${name}」是弧长法（arc-length）结果：末态通常不是设计荷载下的静力解，` +
        '不能用于层间位移角；请改用静力/二阶工况或按极限承载力另行验算。'
      )
    default:
      return undefined
  }
}

/** 楼层构件数的指标 id。 */
export const STOREY_MEMBER_COUNT_METRIC_ID = 'storey.member-count'

/** 层间位移角的指标 id。 */
export const STOREY_DRIFT_RATIO_METRIC_ID = 'storey.drift-ratio'

/** 层位移比的指标 id。 */
export const STOREY_DISPLACEMENT_RATIO_METRIC_ID = 'storey.displacement-ratio'

function groupTarget(group: GroupV7): MetricTarget {
  return { kind: 'group', id: group.id }
}

/**
 * 构造一条 `skipped`。
 *
 * `caseName` 为 `undefined` 时**不写这个键**：`exactOptionalPropertyTypes` 下
 * "没有工况维度"与"工况名是 undefined"是两回事，序列化后也不该多一个 `null`。
 */
function skipped(group: GroupV7, caseName: string | undefined, reason: string): MetricSkip {
  return caseName === undefined
    ? { kind: 'skipped', target: groupTarget(group), reason }
    : { kind: 'skipped', target: groupTarget(group), caseName, reason }
}

/**
 * 每个楼层一条**构件数**。
 *
 * 不依赖求解结果，但签名必须与 `MetricSpec.compute` 一致——调用方不该为
 * "这个指标要不要结果"写分支。
 *
 * 属性非法时给 `skipped` 而不是 `value: 0`：0 是一个具体的数，会被当成
 * "这一层确实没有构件"；而缺失 `elevation/height` 时我们根本不知道
 * 该层是哪些构件。文档校验器会同时报 `group-attributes-invalid`（error）。
 */
export const storeyMemberCountMetric: MetricSpec = {
  id: STOREY_MEMBER_COUNT_METRIC_ID,
  label: '楼层构件数',
  compute(doc, _model, _result) {
    return storeyGroups(doc).map((group): MetricResult => {
      const problem = storeyAttributeProblem(group)
      if (problem !== '') {
        return skipped(group, undefined, `${problem}；无法判断该层包含哪些构件`)
      }
      return { kind: 'value', target: groupTarget(group), value: storeyMembers(doc, group).length }
    })
  },
}

/**
 * 层间位移角（按工况分别给值）。
 *
 * `MetricValue.target` 只有楼层（实体身份），工况在 `caseName` 上：
 * 同一层在风载、地震下各有自己的层间位移角，它们是**同一个楼层实体**的
 * 两个观测值，不是两个楼层。
 */
export const storeyDriftRatioMetric: MetricSpec = {
  id: STOREY_DRIFT_RATIO_METRIC_ID,
  label: '层间位移角',
  compute(doc, model, result) {
    return storeyDriftRatios(doc, model, result)
  },
}

/** 层位移比（层顶节点最大水平合位移 / 平均水平合位移）。 */
export const storeyDisplacementRatioMetric: MetricSpec = {
  id: STOREY_DISPLACEMENT_RATIO_METRIC_ID,
  label: '层位移比',
  compute(doc, model, result) {
    return storeyDisplacementRatios(doc, model, result)
  },
}

/* ─────────────────────────── 工况输入收集 ─────────────────────────── */

interface StaticCaseEntry {
  readonly displacements?: Float64Array | null | undefined
  readonly reason?: string
}

interface EnvelopeEntry {
  readonly name: string
  readonly min: CaseResult
  readonly max: CaseResult
}

interface CollectedCases {
  readonly cases: ReadonlyMap<string, StaticCaseEntry>
  readonly envelopes: readonly EnvelopeEntry[]
}

function recordEntries(value: unknown): readonly (readonly [string, unknown])[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value as Record<string, unknown>)
}

function collectCases(result: SolveResult): CollectedCases {
  const cases = new Map<string, StaticCaseEntry>()
  const envelopes: EnvelopeEntry[] = []
  for (const [name, outcome] of recordEntries(result.cases)) {
    const unusable = unusableCaseOutcomeReason(name, outcome as CaseOutcome)
    if (unusable !== undefined) {
      cases.set(name, { reason: unusable })
      continue
    }
    const staticResult = staticResultOf(outcome as CaseOutcome)
    if (staticResult !== undefined) {
      cases.set(name, { displacements: staticResult.displacements })
    }
  }
  // v4 把组合结果拆到 `combinations`（ADR-0024 §2）。指标对"组合工况"与
  // "单工况"同权：旧形状里它们都在 `cases`，必须合并回来，否则组合层会被
  // 静默漏掉（用户看到"只有三个工况有指标"却查不出原因）。
  for (const [name, combination] of recordEntries(result.combinations)) {
    const candidate = combination as CaseResult
    if (isEnvelopeCaseResult(candidate)) {
      envelopes.push({ name, min: candidate.min, max: candidate.max })
      continue
    }
    cases.set(name, { displacements: candidate.displacements })
  }
  return { cases, envelopes }
}

/** 节点 id → `model.nodes` 下标（位移数组按结点下标排列）。 */
function nodeIndexById(model: AnalysisModel): ReadonlyMap<number, number> {
  const map = new Map<number, number>()
  if (!Array.isArray(model.nodes)) return map
  for (let index = 0; index < model.nodes.length; index += 1) {
    const node = model.nodes[index]
    if (node !== undefined) map.set(node.id, index)
  }
  return map
}

function at(displacements: Float64Array, index: number): number {
  return displacements[index] ?? 0
}

/**
 * 在指定节点集合中取水平合位移的最大值与平均值。
 *
 * 某集合为空 / 没有有限位移时返回 `undefined`；调用方必须把它变成 `skipped`，
 * 不能当成 0（"没结点"与"位移为零"是两件完全不同的事）。
 */
function horizontalDisplacementsOfNodes(
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  displacements: Float64Array,
  nodeIds: readonly number[],
): { readonly max: number; readonly avg: number; readonly count: number } | undefined {
  let maximum: number | undefined
  let sum = 0
  let count = 0
  for (const nodeId of nodeIds) {
    const index = indexById.get(nodeId)
    if (index === undefined) continue
    const node = model.nodes[index]
    if (node === undefined) continue
    const z = node.coords[2]
    if (!Number.isFinite(z)) continue
    const base = index * model.dofs
    const magnitude = Math.hypot(at(displacements, base), at(displacements, base + 1))
    if (!Number.isFinite(magnitude)) continue
    if (maximum === undefined || magnitude > maximum) maximum = magnitude
    sum += magnitude
    count += 1
  }
  if (maximum === undefined || count === 0) return undefined
  return { max: maximum, avg: sum / count, count }
}

/** 分向位移统计（绝对位移幅值）。 */
export interface DirectionDisplacementDetail {
  readonly max: number
  readonly avg: number
  /** 最大 / 平均；平均位移 ≤ 1e-12 m 时无法定义，给 `null`。 */
  readonly ratio: number | null
}

/** 一个楼层层顶节点的合向 + X/Y 分向位移详情。 */
export interface StoreyDisplacementDetail {
  readonly combined: DirectionDisplacementDetail
  readonly x: DirectionDisplacementDetail
  readonly y: DirectionDisplacementDetail
}

function directionDetail(
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  displacements: Float64Array,
  nodeIds: readonly number[],
  component: 'combined' | 'x' | 'y',
): DirectionDisplacementDetail | undefined {
  let maximum: number | undefined
  let sum = 0
  let count = 0
  for (const nodeId of nodeIds) {
    const index = indexById.get(nodeId)
    if (index === undefined) continue
    const node = model.nodes[index]
    if (node === undefined) continue
    if (!Number.isFinite(node.coords[2])) continue
    const base = index * model.dofs
    const ux = at(displacements, base)
    const uy = at(displacements, base + 1)
    const magnitude =
      component === 'combined' ? Math.hypot(ux, uy) : component === 'x' ? Math.abs(ux) : Math.abs(uy)
    if (!Number.isFinite(magnitude)) continue
    if (maximum === undefined || magnitude > maximum) maximum = magnitude
    sum += magnitude
    count += 1
  }
  if (maximum === undefined || count === 0) return undefined
  const avg = sum / count
  return {
    max: maximum,
    avg,
    ratio: avg <= 1e-12 ? null : maximum / avg,
  }
}

function displacementDetailOfNodes(
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  displacements: Float64Array,
  nodeIds: readonly number[],
): StoreyDisplacementDetail | undefined {
  const combined = directionDetail(model, indexById, displacements, nodeIds, 'combined')
  const x = directionDetail(model, indexById, displacements, nodeIds, 'x')
  const y = directionDetail(model, indexById, displacements, nodeIds, 'y')
  if (combined === undefined || x === undefined || y === undefined) return undefined
  return { combined, x, y }
}

/** 单个楼层几何 + 节点集合；几何非法时返回可操作原因。 */
function storeySelectionFor(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  group: GroupV7,
  allStoreys: readonly GroupV7[],
): { readonly ok: true; readonly sets: StoreyNodeSets } | { readonly ok: false; readonly reason: string } {
  const problem = storeyAttributeProblem(group)
  if (problem !== '') return { ok: false, reason: problem }
  const sets = storeyNodeSets(doc, model, group, allStoreys)
  if (sets === undefined) {
    return { ok: false, reason: storeyAttributeProblem(group) || '楼层节点作用域无法建立' }
  }
  return { ok: true, sets }
}

/** 显式/规则楼层缺少层顶/层底节点时的可操作原因（保持旧 resolved 文案）。 */
function missingTopReason(sets: StoreyNodeSets): string {
  if (sets.form === 'explicit' && sets.topProblem !== undefined) return sets.topProblem
  const topElevation = sets.geometry.elevation + sets.geometry.height
  return `层顶标高 ${topElevation} m 附近（±${STOREY_ELEVATION_TOLERANCE} m）没有结点，无从取层顶位移`
}

function missingBottomReason(sets: StoreyNodeSets): string {
  if (sets.form === 'explicit' && sets.bottomProblem !== undefined) return sets.bottomProblem
  return `层底标高 ${sets.geometry.elevation} m 附近（±${STOREY_ELEVATION_TOLERANCE} m）没有结点，无从取层底位移`
}

function driftRatioOfSets(
  sets: StoreyNodeSets,
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  displacements: Float64Array,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: string } {
  const { height } = sets.geometry
  if (height <= 0) {
    return {
      ok: false,
      reason: `层高 ${height} m 不为正：零高度层没有层间带，层间位移角不适用（单层模型请补层高）`,
    }
  }
  if (sets.bottomNodeIds.length === 0) return { ok: false, reason: missingBottomReason(sets) }
  if (sets.topNodeIds.length === 0) return { ok: false, reason: missingTopReason(sets) }
  const bottom = horizontalDisplacementsOfNodes(model, indexById, displacements, sets.bottomNodeIds)
  if (bottom === undefined) return { ok: false, reason: missingBottomReason(sets) }
  const top = horizontalDisplacementsOfNodes(model, indexById, displacements, sets.topNodeIds)
  if (top === undefined) return { ok: false, reason: missingTopReason(sets) }
  return { ok: true, value: Math.abs(top.max - bottom.max) / height }
}

/**
 * 逐层、逐工况算层间位移角；算不出来的项给 `MetricSkip`，**不省略**。
 *
 * 省略与"这层不存在"在 `MetricResult[]` 里无法区分，规范验算会把缺项当成
 * 该层不适用——那正是"没算显示成通过"。
 *
 * 何时给 `skipped`（每条都写进 `reason`，用户能据此补数据）：
 *
 *  - 二维模型（`dofs < 3`）：没有明确的水平/竖向自由度划分，本指标不成立；
 *  - 结果里没有任何工况；
 *  - 某工况没有 `displacements`；
 *  - 位移数组长度 ≠ 结点数 × dofs：按 dof 下标读会读到别的结点，
 *    宁可整工况不算，也不给出错位的层间位移角；
 *  - 楼层属性非法、层高 ≤ 0（零高度层没有层间带）；
 *  - 层底/层顶节点缺失（显式楼层只在同塔找底参照，找不到就跳过）。
 *
 * 返回顺序：先按 `result.cases` 的键序，再按文档里的楼层顺序。
 * `caseName` 原样取自 `result.cases` 的键，不翻译、不改名——
 * 验算插件拿不到求解器的原文，只能按这个名字 join。
 */
export function storeyDriftRatios(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  result: SolveResult,
): readonly MetricResult[] {
  const storeys = storeyGroups(doc)
  if (storeys.length === 0) return []

  if (model.dofs < 3) {
    return storeys.map((group) =>
      skipped(
        group,
        undefined,
        `二维模型（dofs=${model.dofs}）没有明确的水平/竖向自由度划分，层间位移角只对三维模型（dofs ≥ 3）成立`,
      ),
    )
  }

  const collected = collectCases(result)
  if (collected.cases.size === 0 && collected.envelopes.length === 0) {
    return storeys.map((group) => skipped(group, undefined, '求解结果里没有任何工况，层间位移角无从算起'))
  }

  const expectedLength = model.nodes.length * model.dofs
  const indexById = nodeIndexById(model)
  const results: MetricResult[] = []
  for (const [caseName, entry] of collected.cases) {
    if (entry.reason !== undefined) {
      for (const group of storeys) results.push(skipped(group, caseName, entry.reason))
      continue
    }
    const displacements = entry.displacements
    // `null` 与"没有结果"同义：畸形结果不该让结果视图崩掉。
    if (displacements === undefined || displacements === null) {
      for (const group of storeys) results.push(skipped(group, caseName, '该工况没有位移结果'))
      continue
    }
    if (expectedLength === 0 || displacements.length !== expectedLength) {
      const reason =
        `位移数组长度 ${displacements.length} 与 IR 不符（结点数 ${model.nodes.length} × ` +
        `自由度 ${model.dofs} = ${expectedLength}）；按 dof 下标读会错位，本工况不算`
      for (const group of storeys) results.push(skipped(group, caseName, reason))
      continue
    }
    for (const group of storeys) {
      const selection = storeySelectionFor(doc, model, group, storeys)
      if (!selection.ok) {
        results.push(skipped(group, caseName, `${selection.reason}；无法确定层间带`))
        continue
      }
      const outcome = driftRatioOfSets(selection.sets, model, indexById, displacements)
      if (!outcome.ok) {
        results.push(skipped(group, caseName, outcome.reason))
        continue
      }
      results.push({ kind: 'value', target: groupTarget(group), caseName, value: outcome.value })
    }
  }
  // ADR-0075：含 RSA 的组合是逐分量 min/max 包络，不是单一真实位移场。
  // ADR-0076：节点位移幅值没有相位；不能拿两支位移场相减来当作层间位移
  // 幅值（反相振型会互相抵消，甚至得到 0）。在支持逐振型层间位移差
  // 组合前，用静力均值 S 的层间位移叠加两端非负幅值 R 的保守上界：
  //   |u_S,top - u_S,bot| + R_top + R_bot
  // 上界只会高估、不会漏掉反相位的真实最不利。
  for (const envelope of collected.envelopes) {
    const label = `${envelope.name}（包络上界）`
    const branchDisplacements: {
      readonly branch: 'min' | 'max'
      readonly displacements: Float64Array
    }[] = []
    const problems: string[] = []
    for (const branch of [
      { branch: 'min' as const, result: envelope.min },
      { branch: 'max' as const, result: envelope.max },
    ]) {
      const displacements = branch.result.displacements
      if (displacements === undefined || displacements === null) {
        problems.push(`${branch.branch} 支没有位移结果`)
        continue
      }
      if (expectedLength === 0 || displacements.length !== expectedLength) {
        problems.push(
          `${branch.branch} 支位移数组长度 ${displacements.length} 与 IR 不符` +
            `（结点数 ${model.nodes.length} × 自由度 ${model.dofs} = ${expectedLength}）`,
        )
        continue
      }
      branchDisplacements.push({ branch: branch.branch, displacements })
    }
    if (problems.length > 0) {
      const reason =
        '该组合是含反应谱的逐分量 min/max 包络（ADR-0075），' +
        `但包络缺必需位移、无法确定最不利：${problems.join('；')}；` +
        '本指标显式跳过，不补零、不只用可用的一支。'
      for (const group of storeys) results.push(skipped(group, label, reason))
      continue
    }
    const [minBranch, maxBranch] = branchDisplacements
    if (minBranch === undefined || maxBranch === undefined) {
      // problems 已覆盖缺支；这里只为类型收窄，不把缺失当零。
      for (const group of storeys) {
        results.push(skipped(group, label, '包络缺 min/max 位移支，无法按保守上界计算'))
      }
      continue
    }
    const mean = new Float64Array(expectedLength)
    const amplitude = new Float64Array(expectedLength)
    for (let index = 0; index < expectedLength; index++) {
      const min = minBranch.displacements[index] ?? 0
      const max = maxBranch.displacements[index] ?? 0
      mean[index] = (min + max) / 2
      amplitude[index] = (max - min) / 2
    }
    for (const group of storeys) {
      const selection = storeySelectionFor(doc, model, group, storeys)
      if (!selection.ok) {
        results.push(skipped(group, label, `${selection.reason}；无法确定层间带`))
        continue
      }
      const outcome = envelopeDriftRatioOfSets(
        selection.sets,
        model,
        indexById,
        mean,
        amplitude,
      )
      if (!outcome.ok) {
        results.push(skipped(group, label, outcome.reason))
        continue
      }
      results.push({ kind: 'value', target: groupTarget(group), caseName: label, value: outcome.value })
    }
  }
  return results
}

/**
 * 包络组合的层间位移角保守上界（ADR-0076）。
 *
 * 位移幅值 R 在层顶/层底都按非负量处理，不构造相位；用
 * `|u_S,top - u_S,bot| + R_top + R_bot`，避免反相振型在两支位移场里
 * 互相抵消后给出 0。`mean` 是 `(min+max)/2`，`amplitude` 是
 * `(max-min)/2`（逐自由度），按当前层间位移角同一套“层顶/层底节点集合”
 * 口径取值。
 */
function envelopeDriftRatioOfSets(
  sets: StoreyNodeSets,
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  mean: Float64Array,
  amplitude: Float64Array,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: string } {
  const { height } = sets.geometry
  if (height <= 0) {
    return {
      ok: false,
      reason: `层高 ${height} m 不为正：零高度层没有层间带，层间位移角不适用（单层模型请补层高）`,
    }
  }
  if (sets.bottomNodeIds.length === 0 || sets.topNodeIds.length === 0) {
    const missing = sets.bottomNodeIds.length === 0 ? missingBottomReason(sets) : missingTopReason(sets)
    if (sets.form === 'explicit') return { ok: false, reason: missing }
    return {
      ok: false,
      reason:
        `层底/层顶标高附近（±${STOREY_ELEVATION_TOLERANCE} m）缺少结点，` +
        '无法计算静力均值位移',
    }
  }
  const meanBottom = horizontalDisplacementsOfNodes(model, indexById, mean, sets.bottomNodeIds)
  const meanTop = horizontalDisplacementsOfNodes(model, indexById, mean, sets.topNodeIds)
  if (meanBottom === undefined || meanTop === undefined) {
    if (sets.form === 'explicit') {
      return {
        ok: false,
        reason:
          missingBottomReason(sets) === missingTopReason(sets)
            ? missingBottomReason(sets)
            : `${missingBottomReason(sets)}；${missingTopReason(sets)}`,
      }
    }
    return {
      ok: false,
      reason:
        `层底/层顶标高附近（±${STOREY_ELEVATION_TOLERANCE} m）缺少结点，` +
        '无法计算静力均值位移',
    }
  }
  const amplitudeBottom = horizontalDisplacementsOfNodes(
    model,
    indexById,
    amplitude,
    sets.bottomNodeIds,
  )
  const amplitudeTop = horizontalDisplacementsOfNodes(model, indexById, amplitude, sets.topNodeIds)
  if (amplitudeBottom === undefined || amplitudeTop === undefined) {
    if (sets.form === 'explicit') {
      return {
        ok: false,
        reason:
          missingBottomReason(sets) === missingTopReason(sets)
            ? missingBottomReason(sets)
            : `${missingBottomReason(sets)}；${missingTopReason(sets)}`,
      }
    }
    return {
      ok: false,
      reason:
        `层底/层顶标高附近（±${STOREY_ELEVATION_TOLERANCE} m）缺少结点，` +
        '无法计算反应谱位移幅值',
    }
  }
  return {
    ok: true,
    value: (Math.abs(meanTop.max - meanBottom.max) + amplitudeTop.max + amplitudeBottom.max) / height,
  }
}

/* ─────────────────────────── 层位移比 ─────────────────────────── */

interface DisplacementOutcome {
  readonly ok: true
  readonly value: number
  readonly detail: StoreyDisplacementDetail
  readonly topNodeCount: number
}

interface DisplacementFailure {
  readonly ok: false
  readonly reason: string
  readonly topNodeCount: number
  readonly detail?: StoreyDisplacementDetail
}

/**
 * 单个楼层在单一工况下的位移比口径。
 *
 * 主值 = 层顶节点最大水平合位移 / 平均水平合位移（`avg <= 1e-12 m` 或节点数
 * < 2 时跳过，避免除零或误导性的 `1.0`）；同时给出 X/Y 分向详情。
 */
function displacementRatioOfSelection(
  sets: StoreyNodeSets,
  model: AnalysisModel,
  indexById: ReadonlyMap<number, number>,
  displacements: Float64Array,
): DisplacementOutcome | DisplacementFailure {
  if (sets.topNodeIds.length === 0) {
    return {
      ok: false,
      reason: missingTopReason(sets),
      topNodeCount: 0,
    }
  }
  const detail = displacementDetailOfNodes(
    model,
    indexById,
    displacements,
    sets.topNodeIds,
  )
  if (detail === undefined) {
    return {
      ok: false,
      reason: missingTopReason(sets),
      topNodeCount: sets.topNodeIds.length,
    }
  }
  const topNodeCount = sets.topNodeIds.length
  if (topNodeCount < 2) {
    return {
      ok: false,
      reason: `层顶节点数 ${topNodeCount} < 2：位移比需要至少两个层顶节点才有意义；请检查该层节点作用域。`,
      topNodeCount,
      detail,
    }
  }
  if (detail.combined.avg <= 1e-12) {
    return {
      ok: false,
      reason:
        `层顶平均水平合位移 ${detail.combined.avg} m ≤ 1e-12 m（无明显水平位移）：` +
        '位移比不适用，不能拿除零或 1.0 冒充结果。',
      topNodeCount,
      detail,
    }
  }
  const ratio = detail.combined.ratio
  if (ratio === null) {
    return {
      ok: false,
      reason: '层顶平均水平合位移不可用（≤ 1e-12 m），位移比不适用。',
      topNodeCount,
      detail,
    }
  }
  return { ok: true, value: ratio, detail, topNodeCount }
}

/**
 * 逐层、逐工况算层位移比（ADR-0085 §4.3）。
 *
 * 口径与层间位移角同源（三维模型、静力类收敛工况与有效组合；过滤未收敛 /
 * 跳支 / 近临界 / 弧长法结果）。含 RSA 包络组合因逐分量 min/max 丢失节点间
 * 同时性相位而**显式跳过**，不捏造比值。
 */
export function storeyDisplacementRatios(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  result: SolveResult,
): readonly MetricResult[] {
  const storeys = storeyGroups(doc)
  if (storeys.length === 0) return []

  if (model.dofs < 3) {
    return storeys.map((group) =>
      skipped(
        group,
        undefined,
        `二维模型（dofs=${model.dofs}）没有明确的水平/竖向自由度划分，层位移比只对三维模型（dofs ≥ 3）成立`,
      ),
    )
  }

  const collected = collectCases(result)
  if (collected.cases.size === 0 && collected.envelopes.length === 0) {
    return storeys.map((group) => skipped(group, undefined, '求解结果里没有任何工况，层位移比无从算起'))
  }

  const expectedLength = model.nodes.length * model.dofs
  const indexById = nodeIndexById(model)
  const results: MetricResult[] = []
  for (const [caseName, entry] of collected.cases) {
    if (entry.reason !== undefined) {
      for (const group of storeys) results.push(skipped(group, caseName, entry.reason))
      continue
    }
    const displacements = entry.displacements
    if (displacements === undefined || displacements === null) {
      for (const group of storeys) results.push(skipped(group, caseName, '该工况没有位移结果'))
      continue
    }
    if (expectedLength === 0 || displacements.length !== expectedLength) {
      const reason =
        `位移数组长度 ${displacements.length} 与 IR 不符（结点数 ${model.nodes.length} × ` +
        `自由度 ${model.dofs} = ${expectedLength}）；按 dof 下标读会错位，本工况不算`
      for (const group of storeys) results.push(skipped(group, caseName, reason))
      continue
    }
    for (const group of storeys) {
      const selection = storeySelectionFor(doc, model, group, storeys)
      if (!selection.ok) {
        results.push(skipped(group, caseName, `${selection.reason}；无法计算层位移比`))
        continue
      }
      const outcome = displacementRatioOfSelection(
        selection.sets,
        model,
        indexById,
        displacements,
      )
      if (!outcome.ok) {
        results.push(skipped(group, caseName, outcome.reason))
        continue
      }
      results.push({ kind: 'value', target: groupTarget(group), caseName, value: outcome.value })
    }
  }
  for (const envelope of collected.envelopes) {
    const reason =
      `组合「${envelope.name}」是含反应谱的逐分量 min/max 包络组合，` +
      '缺乏节点同步相位：位移比需按单向静力或逐振型计算，不能从包络插值得出；' +
      '本指标显式跳过，不捏造比值。'
    for (const group of storeys) results.push(skipped(group, envelope.name, reason))
  }
  return results
}

/* ─────────────────────────── 结构化楼层指标详情 ─────────────────────────── */

/** 单个楼层的摘要（含显式/规则两种形态与非法属性原因）。 */
export interface StoreySummary {
  readonly groupId: number
  readonly name: string
  readonly kind: string
  readonly form: 'explicit' | 'resolved'
  readonly tower: string | null
  readonly order: number
  readonly elevation: number | null
  readonly height: number | null
  readonly memberCount: number
  /** 显式楼层: `attributes.storey` 非法时的原因；规则组为 `null`。 */
  readonly problem: string | null
}

/** 一个楼层在一个工况下的一行详情。 */
export interface StoreyMetricRow {
  readonly groupId: number
  readonly name: string
  readonly tower: string | null
  readonly order: number
  readonly elevation: number | null
  readonly height: number | null
  readonly memberCount: number
  readonly topNodeCount: number
  readonly bottomNodeCount: number
  readonly displacement: StoreyDisplacementDetail | null
  readonly displacementSkip: string | null
  readonly driftRatio: number | null
  /** 层间位移角的倒数形式 `1/θ`；θ 为 0 / 缺失时 `null`。 */
  readonly driftAngle: number | null
  readonly driftSkip: string | null
  readonly skipped: readonly string[]
}

/** 一个工况（或包络组合）下逐层指标。 */
export interface StoreyMetricCase {
  readonly name: string
  readonly kind: 'static' | 'envelope'
  readonly rows: readonly StoreyMetricRow[]
}

/** 结构化楼层指标报告（HTTP / 对话框 / AI 工具 / CSV 共用一份）。 */
export interface StoreyMetricsReport {
  readonly storeys: readonly StoreySummary[]
  readonly cases: readonly StoreyMetricCase[]
  /** 没有工况 / 结果缺失等整体说明。 */
  readonly notes: readonly string[]
}

function sortedStoreys(doc: ProjectDocumentV8): readonly GroupV7[] {
  return [...storeyGroups(doc)].sort((left, right) => {
    const towerOrder = storeyTowerKeyOf(left).localeCompare(storeyTowerKeyOf(right))
    if (towerOrder !== 0) return towerOrder
    const displayOrder = storeyDisplayOrder(left) - storeyDisplayOrder(right)
    if (displayOrder !== 0) return displayOrder
    const leftElevation = storeyGeometry(left)?.elevation ?? Number.POSITIVE_INFINITY
    const rightElevation = storeyGeometry(right)?.elevation ?? Number.POSITIVE_INFINITY
    if (leftElevation !== rightElevation) return leftElevation - rightElevation
    return left.id - right.id
  })
}

function storeySummaryOf(doc: ProjectDocumentV8, group: GroupV7): StoreySummary {
  const geometry = storeyGeometry(group)
  const explicit = storeyFormOf(group) === 'explicit'
  const problem = explicit ? storeyAttributeProblem(group) : ''
  return {
    groupId: group.id,
    name: group.name,
    kind: group.kind,
    form: storeyFormOf(group),
    tower: storeyTowerOf(group) ?? null,
    order: storeyDisplayOrder(group),
    elevation: geometry?.elevation ?? null,
    height: geometry?.height ?? null,
    memberCount: storeyMembers(doc, group).length,
    problem: problem === '' ? null : problem,
  }
}

function skippedRowReasons(...reasons: readonly (string | null)[]): readonly string[] {
  return reasons.filter((reason): reason is string => reason !== null && reason !== '')
}

/**
 * 结构化楼层指标报告（按塔号、楼层、工况组织；ADR-0085 §4）。
 *
 * 纯函数：相同 doc/model/result 产生同一份报告。显式楼层与规则楼层都包含，
 * 缺项原因不省略。CSV 与界面对话框都消费这一份。
 */
export function storeyMetricsReport(
  doc: ProjectDocumentV8,
  model: AnalysisModel,
  result: SolveResult,
): StoreyMetricsReport {
  const storeys = sortedStoreys(doc)
  const notes: string[] = []
  if (storeys.length === 0) {
    return { storeys: [], cases: [], notes: ['当前文档没有楼层编组'] }
  }
  const collected = collectCases(result)
  if (collected.cases.size === 0 && collected.envelopes.length === 0) {
    notes.push('求解结果里没有任何工况，楼层指标无从算起')
    return { storeys: storeys.map((group) => storeySummaryOf(doc, group)), cases: [], notes }
  }
  const expectedLength = model.nodes.length * model.dofs
  const indexById = nodeIndexById(model)
  const cases: StoreyMetricCase[] = []

  const buildRow = (
    group: GroupV7,
    input:
      | {
          readonly kind: 'static'
          readonly displacements: Float64Array | undefined | null
          readonly reason?: string | undefined
        }
      | { readonly kind: 'envelope'; readonly envelope: EnvelopeEntry },
  ): StoreyMetricRow => {
    const geometry = storeyGeometry(group)
    const summary = storeySummaryOf(doc, group)
    if (model.dofs < 3) {
      const reason =
        `二维模型（dofs=${model.dofs}）没有明确的水平/竖向自由度划分，楼层指标只对三维模型（dofs ≥ 3）成立`
      return {
        groupId: group.id,
        name: group.name,
        tower: summary.tower,
        order: summary.order,
        elevation: summary.elevation,
        height: summary.height,
        memberCount: summary.memberCount,
        topNodeCount: 0,
        bottomNodeCount: 0,
        displacement: null,
        displacementSkip: reason,
        driftRatio: null,
        driftAngle: null,
        driftSkip: reason,
        skipped: [reason],
      }
    }
    let selection: StoreyNodeSets | undefined
    let selectionReason: string | null = null
    if (geometry !== undefined) {
      const resolved = storeySelectionFor(doc, model, group, storeys)
      if (resolved.ok) selection = resolved.sets
      else selectionReason = resolved.reason
    } else {
      selectionReason = storeyAttributeProblem(group) || '楼层属性非法'
    }
    let displacement: StoreyDisplacementDetail | null = null
    let displacementSkip: string | null = null
    let driftRatio: number | null = null
    let driftSkip: string | null = null
    let topNodeCount = selection?.topNodeIds.length ?? 0
    let bottomNodeCount = selection?.bottomNodeIds.length ?? 0
    let deviationReason: string | null = null

    if (input.kind === 'envelope') {
      driftSkip = '含反应谱的逐分量 min/max 包络组合：层间位移角可按保守上界计算，见指标结果'
      if (selection !== undefined) {
        const branchProblems: string[] = []
        const branchResults: { branch: 'min' | 'max'; displacements: Float64Array }[] = []
        for (const branch of [
          { branch: 'min' as const, result: input.envelope.min },
          { branch: 'max' as const, result: input.envelope.max },
        ]) {
          const displacements = branch.result.displacements
          if (displacements === undefined || displacements === null) {
            branchProblems.push(`${branch.branch} 支没有位移结果`)
            continue
          }
          if (expectedLength === 0 || displacements.length !== expectedLength) {
            branchProblems.push(
              `${branch.branch} 支位移数组长度 ${displacements.length} 与 IR 不符` +
                `（结点数 ${model.nodes.length} × 自由度 ${model.dofs} = ${expectedLength}）`,
            )
            continue
          }
          branchResults.push({ branch: branch.branch, displacements })
        }
        const [minBranch, maxBranch] = branchResults
        if (branchProblems.length === 0 && minBranch !== undefined && maxBranch !== undefined) {
          const mean = new Float64Array(expectedLength)
          const amplitude = new Float64Array(expectedLength)
          for (let index = 0; index < expectedLength; index += 1) {
            const min = minBranch.displacements[index] ?? 0
            const max = maxBranch.displacements[index] ?? 0
            mean[index] = (min + max) / 2
            amplitude[index] = (max - min) / 2
          }
          const outcome = envelopeDriftRatioOfSets(selection, model, indexById, mean, amplitude)
          if (outcome.ok) {
            driftRatio = outcome.value
            driftSkip = null
          } else {
            driftSkip = outcome.reason
          }
        } else {
          driftSkip =
            '该组合是含反应谱的逐分量 min/max 包络（ADR-0075），但包络缺必需位移：' +
            (branchProblems.join('；') || '缺 min/max 位移支')
        }
      }
      displacementSkip =
        '含反应谱的逐分量 min/max 包络组合缺乏节点同步相位：位移比需按单向静力或逐振型计算，不捏造比值'
      deviationReason = selectionReason
    } else {
      if (input.reason !== undefined) {
        driftSkip = input.reason
        displacementSkip = input.reason
        deviationReason = input.reason
      } else if (input.displacements === undefined || input.displacements === null) {
        driftSkip = '该工况没有位移结果'
        displacementSkip = driftSkip
        deviationReason = driftSkip
      } else if (expectedLength === 0 || input.displacements.length !== expectedLength) {
        driftSkip =
          `位移数组长度 ${input.displacements.length} 与 IR 不符（结点数 ${model.nodes.length} × ` +
          `自由度 ${model.dofs} = ${expectedLength}）；按 dof 下标读会错位，本工况不算`
        displacementSkip = driftSkip
        deviationReason = driftSkip
      } else if (selection === undefined) {
        driftSkip = selectionReason === null ? '楼层节点作用域无法建立' : `${selectionReason}；无法确定层间带`
        displacementSkip =
          selectionReason === null ? '楼层节点作用域无法建立' : `${selectionReason}；无法计算层位移比`
        deviationReason = selectionReason
      } else {
        const drift = driftRatioOfSets(selection, model, indexById, input.displacements)
        if (drift.ok) driftRatio = drift.value
        else driftSkip = drift.reason
        const ratio = displacementRatioOfSelection(
          selection,
          model,
          indexById,
          input.displacements,
        )
        if (ratio.ok) {
          displacement = ratio.detail
        } else {
          displacementSkip = ratio.reason
          displacement = ratio.detail ?? null
        }
      }
    }

    return {
      groupId: group.id,
      name: group.name,
      tower: summary.tower,
      order: summary.order,
      elevation: summary.elevation,
      height: summary.height,
      memberCount: summary.memberCount,
      topNodeCount,
      bottomNodeCount,
      displacement,
      displacementSkip,
      driftRatio,
      driftAngle: driftRatio !== null && driftRatio > 0 ? 1 / driftRatio : null,
      driftSkip,
      skipped: skippedRowReasons(
        deviationReason,
        ...(displacementSkip === null || displacementSkip === deviationReason ? [] : [displacementSkip]),
        ...(driftSkip === null || driftSkip === deviationReason ? [] : [driftSkip]),
      ),
    }
  }

  for (const [caseName, entry] of collected.cases) {
    const rows = storeys.map((group) =>
      buildRow(group, {
        kind: 'static',
        displacements: entry.displacements,
        reason: entry.reason,
      }),
    )
    cases.push({ name: caseName, kind: 'static', rows })
  }
  for (const envelope of collected.envelopes) {
    const label = `${envelope.name}（包络上界）`
    const rows = storeys.map((group) => buildRow(group, { kind: 'envelope', envelope }))
    cases.push({ name: label, kind: 'envelope', rows })
  }
  return {
    storeys: storeys.map((group) => storeySummaryOf(doc, group)),
    cases,
    notes,
  }
}

/* ─────────────────────────── CSV 序列化 ─────────────────────────── */

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const text = String(value)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/**
 * 结构化楼层指标 → CSV 文本（ADR-0085 §4 / 批次 2）。
 *
 * 一行 = 一个工况 × 一个楼层；合向与 X/Y 分向位移、位移比、层间位移角与
 * `1/θ`、跳过原因全部展开为列。用 `\n` 换行、带 UTF-8 BOM，便于 Excel 打开
 * 中文列名。
 */
export function storeyMetricsCsv(report: StoreyMetricsReport): string {
  const header = [
    '塔号',
    '楼层',
    '层序',
    '标高(m)',
    '层高(m)',
    '工况',
    '构件数',
    '层顶节点数',
    '最大合位移(m)',
    '平均水平位移(m)',
    '位移比',
    'X最大位移(m)',
    'X平均位移(m)',
    'X位移比',
    'Y最大位移(m)',
    'Y平均位移(m)',
    'Y位移比',
    '层间位移角',
    '1/θ',
    '跳过原因',
  ]
  const lines: string[] = [header.map(csvCell).join(',')]
  for (const entry of report.cases) {
    for (const row of entry.rows) {
      const skipReasons = row.skipped.join('；')
      lines.push(
        [
          row.tower ?? '',
          row.name,
          row.order,
          row.elevation,
          row.height,
          entry.name,
          row.memberCount,
          row.topNodeCount,
          row.displacement?.combined.max,
          row.displacement?.combined.avg,
          row.displacement?.combined.ratio,
          row.displacement?.x.max,
          row.displacement?.x.avg,
          row.displacement?.x.ratio,
          row.displacement?.y.max,
          row.displacement?.y.avg,
          row.displacement?.y.ratio,
          row.driftRatio,
          row.driftAngle,
          skipReasons,
        ]
          .map(csvCell)
          .join(','),
      )
    }
  }
  return `\uFEFF${lines.join('\n')}\n`
}
