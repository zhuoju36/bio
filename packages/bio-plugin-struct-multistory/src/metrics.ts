/**
 * 层指标 —— 多高层特化的"体系指标"部分（ADR-0017 §四、ADR-0018 §四）。
 *
 * 规范验算插件**只按指标 id 声明需求**，不 import 本插件：
 * 依赖是数据（`'storey.drift-ratio'`），不是代码，否则插件数变成 N×M。
 *
 * 两个指标的分工：
 *
 * | id | 需要 `result` | 组维度 | 工况维度 |
 * |---|---|---|---|
 * | `storey.member-count` | 否 | 每层一条 | **无**（不填 `caseName`） |
 * | `storey.drift-ratio` | 是 | 每层一条 | 每工况一条 |
 *
 * 层间位移角的**计算**单独抽成 {@link storeyDriftRatios}：它不依赖 cordis、
 * 不依赖注册表，能被 CLI / 测试 / 将来的工具表直接调用；`MetricSpec` 只是
 * 契约壳，把同一个函数交给注册表。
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
 * 然后按标高把结点归到楼层，才能得到"某一层的层间位移"。这也是
 * `MetricSpec.compute` 必须收到 `model` 的原因（见契约包 `metrics.ts`）。
 *
 * ## 指标的口径（不是规范判定）
 *
 * 层间位移角取**每层顶、底标高上结点的最大水平合位移模长之差除以层高**：
 *
 *  - 合位移模长 `sqrt(uX² + uY²)`：本卡不区分 X/Y 两个方向。分方向给值需要
 *    第三维（方向），契约没有，硬塞会让同一层的两个方向互相覆盖；
 *  - 每层取**最大值**而不是平均：扭转或平动下角点位移更大，平均值会低估
 *    层间位移角——安全方向正好相反；
 *  - 取绝对值：`top - bottom` 的符号取决于坐标系与工况方向，没有工程意义。
 *
 * 因此它是**体系指标的量化**，不是"是否满足 1/550"的判定；后者属规范验算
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

import { STOREY_ELEVATION_TOLERANCE, storeyGeometry, storeyKind, storeyMembers } from './storey.ts'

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

/** 文档里的楼层分组（保持文档顺序；`order` 由模型树负责排序）。 */
export function storeyGroups(doc: ProjectDocumentV8): readonly GroupV7[] {
  return doc.groups.filter((group) => group.kind === storeyKind.kind)
}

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
      if (storeyGeometry(group) === undefined) {
        return skipped(
          group,
          undefined,
          '楼层 attributes 非法：缺 elevation/height、不是有限数值，或层高为负；无法判断该层包含哪些构件',
        )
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
 *  - 层底/层顶标高附近没有结点（空层）。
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

  // 类型上 `cases` 必有；从第三方求解器适配层来的结果不保证，退化成"没有工况"
  // 而不是 `Object.keys(null)` 的 TypeError。
  // 只取静力类结果：模态 / 屈曲 / 时程 / 反应谱 / 阶段结果没有"某条工况的位移场"，
  // 混进层间位移角会读到 undefined 再被补 0。非线性类结果还要过滤未收敛 /
  // 跳支 / 近临界 / 弧长末态；这些工况给出显式 skipped，而不是静默漏算。
  const caseEntries = new Map<
    string,
    { readonly displacements?: Float64Array | null | undefined; readonly reason?: string }
  >()
  for (const [name, outcome] of Object.entries(result.cases ?? {})) {
    const unusable = unusableCaseOutcomeReason(name, outcome)
    if (unusable !== undefined) {
      caseEntries.set(name, { reason: unusable })
      continue
    }
    const staticResult = staticResultOf(outcome)
    if (staticResult !== undefined) {
      caseEntries.set(name, { displacements: staticResult.displacements })
    }
  }
  // v4 把组合结果拆到 `combinations`（ADR-0024 §2）。层间位移角对"组合工况"
  // 与"单工况"同权：旧形状里它们都在 `cases`，必须合并回来，否则组合层会被
  // 静默漏掉（用户看到"只有三个工况有指标"却查不出原因）。
  const envelopeCombinations: {
    readonly name: string
    readonly min: CaseResult
    readonly max: CaseResult
  }[] = []
  for (const [name, combination] of Object.entries(result.combinations ?? {})) {
    if (isEnvelopeCaseResult(combination)) {
      envelopeCombinations.push({ name, min: combination.min, max: combination.max })
      continue
    }
    caseEntries.set(name, { displacements: combination.displacements })
  }
  if (caseEntries.size === 0 && envelopeCombinations.length === 0) {
    return storeys.map((group) => skipped(group, undefined, '求解结果里没有任何工况，层间位移角无从算起'))
  }

  const expectedLength = model.nodes.length * model.dofs
  const results: MetricResult[] = []
  for (const [caseName, entry] of caseEntries) {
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
    for (const group of storeys) results.push(storeyDriftRatio(group, model, displacements, caseName))
  }
  // ADR-0075：含 RSA 的组合是逐分量 min/max 包络，不是单一真实位移场。
  // ADR-0076：节点位移幅值没有相位；不能拿两支位移场相减来当作层间位移
  // 幅值（反相振型会互相抵消，甚至得到 0）。在支持逐振型层间位移差
  // 组合前，用静力均值 S 的层间位移叠加两端非负幅值 R 的保守上界：
  //   |u_S,top - u_S,bot| + R_top + R_bot
  // 上界只会高估、不会漏掉反相位的真实最不利。
  for (const envelope of envelopeCombinations) {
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
      const outcome = envelopeDriftRatioOutcome(group, model, mean, amplitude)
      if (!outcome.ok) {
        results.push(skipped(group, label, outcome.reason))
        continue
      }
      results.push({ kind: 'value', target: groupTarget(group), caseName: label, value: outcome.value })
    }
  }
  return results
}

/** 单个楼层的层间位移角数值；条件不足时给出具体原因（不含 target/caseName）。 */
function storeyDriftRatioOutcome(
  group: GroupV7,
  model: AnalysisModel,
  displacements: Float64Array,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: string } {
  const geometry = storeyGeometry(group)
  if (geometry === undefined) {
    return {
      ok: false,
      reason: '楼层 attributes 非法：缺 elevation/height、不是有限数值，或层高为负；无法确定层间带',
    }
  }

  const { elevation, height } = geometry
  if (height <= 0) {
    return {
      ok: false,
      reason: `层高 ${height} m 不为正：零高度层没有层间带，层间位移角不适用（单层模型请补层高）`,
    }
  }

  const bottom = maxHorizontalDisplacement(model, displacements, elevation)
  if (bottom === undefined) {
    return {
      ok: false,
      reason: `层底标高 ${elevation} m 附近（±${STOREY_ELEVATION_TOLERANCE} m）没有结点，无从取层底位移`,
    }
  }

  const topElevation = elevation + height
  const top = maxHorizontalDisplacement(model, displacements, topElevation)
  if (top === undefined) {
    return {
      ok: false,
      reason: `层顶标高 ${topElevation} m 附近（±${STOREY_ELEVATION_TOLERANCE} m）没有结点，无从取层顶位移`,
    }
  }

  return { ok: true, value: Math.abs(top - bottom) / height }
}

/**
 * 包络组合的层间位移角保守上界（ADR-0076）。
 *
 * 位移幅值 R 在层顶/层底都按非负量处理，不构造相位；用
 * `|u_S,top - u_S,bot| + R_top + R_bot`，避免反相振型在两支位移场里
 * 互相抵消后给出 0。`mean` 是 `(min+max)/2`，`amplitude` 是
 * `(max-min)/2`（逐自由度），按当前层间位移角同一套“标高附近最大
 * 水平位移”口径取值。
 */
function envelopeDriftRatioOutcome(
  group: GroupV7,
  model: AnalysisModel,
  mean: Float64Array,
  amplitude: Float64Array,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: string } {
  const geometry = storeyGeometry(group)
  if (geometry === undefined) {
    return {
      ok: false,
      reason: '楼层 attributes 非法：缺 elevation/height、不是有限数值，或层高为负；无法确定层间带',
    }
  }
  const { elevation, height } = geometry
  if (height <= 0) {
    return {
      ok: false,
      reason: `层高 ${height} m 不为正：零高度层没有层间带，层间位移角不适用（单层模型请补层高）`,
    }
  }
  const topElevation = elevation + height
  const meanBottom = maxHorizontalDisplacement(model, mean, elevation)
  const meanTop = maxHorizontalDisplacement(model, mean, topElevation)
  const amplitudeBottom = maxHorizontalDisplacement(model, amplitude, elevation)
  const amplitudeTop = maxHorizontalDisplacement(model, amplitude, topElevation)
  if (meanBottom === undefined || meanTop === undefined) {
    return {
      ok: false,
      reason:
        `层底/层顶标高附近（±${STOREY_ELEVATION_TOLERANCE} m）缺少结点，` +
        '无法计算静力均值位移',
    }
  }
  if (amplitudeBottom === undefined || amplitudeTop === undefined) {
    return {
      ok: false,
      reason:
        `层底/层顶标高附近（±${STOREY_ELEVATION_TOLERANCE} m）缺少结点，` +
        '无法计算反应谱位移幅值',
    }
  }
  return {
    ok: true,
    value: (Math.abs(meanTop - meanBottom) + amplitudeTop + amplitudeBottom) / height,
  }
}

/** 单层的层间位移角；条件不足时给出具体原因。 */
function storeyDriftRatio(
  group: GroupV7,
  model: AnalysisModel,
  displacements: Float64Array,
  caseName: string,
): MetricResult {
  const outcome = storeyDriftRatioOutcome(group, model, displacements)
  if (!outcome.ok) return skipped(group, caseName, outcome.reason)
  return { kind: 'value', target: groupTarget(group), caseName, value: outcome.value }
}

/**
 * 指定标高附近的结点里，水平位移模长的最大值。
 *
 * 结点按 `model.nodes` 的顺序、每个结点 `model.dofs` 个分量排布；
 * 下标 0 是 `uX`、1 是 `uY`（与 `model.ts` 的 `[uX, uY, uZ, rX, rY, rZ]` 一致）。
 * 调用前已校验数组长度，因此 `at()` 的界内假设成立。
 *
 * 某个标高附近没有结点时返回 `undefined`——调用方必须把它变成 `skipped`，
 * 不能当成 0（"没结点"与"位移为零"是两件完全不同的事，后者意味着刚体不动）。
 */
function maxHorizontalDisplacement(
  model: AnalysisModel,
  displacements: Float64Array,
  elevation: number,
): number | undefined {
  let maximum: number | undefined
  for (let index = 0; index < model.nodes.length; index++) {
    const node = model.nodes[index]
    if (node === undefined) continue
    const z = node.coords[2]
    // NaN 标高的结点不属于任何一层；不挡住的话 `NaN > tol` 为 false，
    // 它会被算进**每一层**的最大值，且不会有任何报错。
    if (!Number.isFinite(z)) continue
    // 层底/层顶是**标高线**，结点落在该线两侧 tol 内都算（与半开区间的归属规则
    // 在楼面处同向：都归上一层）。用单侧判据会让"量出来 3.9995 的结点"在层顶消失。
    if (Math.abs(z - elevation) > STOREY_ELEVATION_TOLERANCE) continue
    const base = index * model.dofs
    const magnitude = Math.hypot(at(displacements, base), at(displacements, base + 1))
    if (maximum === undefined || magnitude > maximum) maximum = magnitude
  }
  return maximum
}

/**
 * 按下标读位移。
 *
 * 调用前已校验 `displacements.length === nodes.length * dofs`，下标必在界内；
 * `?? 0` 只为满足 `noUncheckedIndexedAccess`，不是把缺失当零。
 */
function at(displacements: Float64Array, index: number): number {
  return displacements[index] ?? 0
}
