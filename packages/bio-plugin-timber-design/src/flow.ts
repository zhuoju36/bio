/**
 * 构件「验算流程图」的完整数据。
 *
 * 图**不是**通用静态流程，也不是只画走过的节点：
 *  - 输入：三层继承后的截面/材料/稳定参数/组合参数；
 *  - 内力：控制站 × 控制组合的 N/Mx/My/Vy/Vz/T；
 *  - 每条判据一个判定节点：条件（如 `N/(φ·A0) ≤ fc`）+ 规范条文；
 *  - 控制 D/C → 结论（通过 / 不通过）。
 *
 * 同一构件在其它站/组合执行过、但控制路径没走的判据作为**未走分支**列出
 * （`status: 'not-run'`、`active: false`）并注明原因——不隐藏、也不冒充已执行。
 *
 * 本模块是纯函数：不读文档、不碰 HTTP、不 import three / DOM。
 * `D/C` 限值、`φl`、`λB` 来自构件结果；构件级判据（如标准组合挠度）也作为
 * 判据节点出现在图上。
 */
import type {
  ResolvedMemberDesign,
  StationCombinationResult,
  TimberMemberCombinationCheck,
  TimberMemberResult,
} from './types.ts'

/** 流程节点类型。 */
export type TimberFlowNodeKind = 'input' | 'forces' | 'check' | 'control' | 'conclusion'

/** 节点状态。 */
export type TimberFlowNodeStatus = 'pass' | 'fail' | 'skipped' | 'not-run' | 'not-applicable' | null

/** 一个流程节点。 */
export interface TimberFlowNode {
  readonly id: string
  readonly kind: TimberFlowNodeKind
  readonly label: string
  readonly condition: string | null
  readonly provision: string | null
  readonly status: TimberFlowNodeStatus
  readonly dc: number | null
  readonly reason: string | null
  readonly summary: string | null
  readonly active: boolean
}

/** 一条边。 */
export interface TimberFlowEdge {
  readonly from: string
  readonly to: string
  readonly active: boolean
}

/** 控制站/组合的验算内力（SI：N、N·m）。 */
export interface TimberFlowForces {
  readonly combination: string
  readonly station: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  readonly T: number
}

/** 验算流程图。 */
export interface TimberVerificationFlow {
  readonly combination: string | null
  readonly station: number | null
  readonly forces: TimberFlowForces | null
  readonly nodes: readonly TimberFlowNode[]
  readonly edges: readonly TimberFlowEdge[]
  readonly path: readonly string[]
  readonly note: string
}

interface CheckLike {
  readonly id: string
  readonly label: string
  readonly provision: string
  readonly status: 'pass' | 'fail' | 'skipped'
  readonly dc: number | null
  readonly reason?: string
}

function nodeIdOfCheck(id: string): string {
  return `check:${id}`
}

function stationOf(
  member: TimberMemberResult,
  station: number,
  combination: string,
): StationCombinationResult | null {
  for (const record of member.stations) {
    if (Math.abs(record.station - station) > 1e-6) continue
    for (const candidate of record.combinations) {
      if (candidate.combination === combination) return candidate
    }
  }
  return null
}

function memberCheckOf(
  member: TimberMemberResult,
  combination: string,
): TimberMemberCombinationCheck | null {
  return member.memberChecks.find((candidate) => candidate.combination === combination) ?? null
}

/** 所有站/组合 + 构件级判据里出现过的判据（按首次出现顺序）。 */
function allChecksOf(member: TimberMemberResult): CheckLike[] {
  const seen = new Map<string, CheckLike>()
  for (const station of member.stations) {
    for (const combination of station.combinations) {
      for (const check of combination.checks) {
        if (!seen.has(check.id)) seen.set(check.id, check)
      }
    }
  }
  for (const combination of member.memberChecks) {
    for (const check of combination.checks) {
      if (!seen.has(check.id)) seen.set(check.id, check)
    }
  }
  return [...seen.values()]
}

/** 判据的判定条件（写清阈值/公式）。 */
export function timberCheckCondition(check: CheckLike): string {
  const id = check.id
  if (id === 'gb50005-2017.5.1.1') return 'N/An ≤ ft（D/C ≤ 1.0）'
  if (id === 'gb50005-2017.5.1.2-1') return 'N/An ≤ fc（D/C ≤ 1.0）'
  if (id.startsWith('gb50005-2017.5.1.2-2')) return 'N/(φ·A0) ≤ fc（D/C ≤ 1.0）'
  if (id === 'gb50005-2017.4.3.17') return 'λ = l0/i ≤ [λ]（表 4.3.17）'
  if (id === 'gb50005-2017.5.2.1-1') return 'M/Wn ≤ fm（D/C ≤ 1.0）'
  if (id === 'gb50005-2017.5.2.1-2') return 'M/(φl·Wn) ≤ fm（D/C ≤ 1.0）'
  if (id === 'gb50005-2017.5.2.10-1') return 'Mx/(Wnx·fmx) + My/(Wny·fmy) ≤ 1'
  if (id.startsWith('gb50005-2017.5.2.4')) return 'V·S/(I·b) ≤ fv（矩形 τmax = 1.5V/(b·h)）'
  if (id === 'gb50005-2017.5.3.1') return 'N/(An·ft) + M/(Wn·fm) ≤ 1'
  if (id === 'gb50005-2017.5.3.2-1') return 'N/(An·fc) + (M0 + N·e0)/(Wn·fm) ≤ 1'
  if (id === 'gb50005-2017.5.3.2-2') return 'N/(φ·φm·A0) ≤ fc'
  if (id === 'gb50005-2017.5.3.3') return 'N/(φy·A0·fc) + (M/(φl·W·fm))² ≤ 1'
  if (id === 'gb50005-2017.5.2.9') return 'ω ≤ [ω]（标准组合，表 4.3.15）'
  if (check.label.includes('稳定')) return '稳定验算：D/C ≤ 1.0'
  if (check.label.includes('强度')) return '强度验算：D/C ≤ 1.0'
  if (check.label.includes('长细比')) return 'λ ≤ [λ]'
  return 'D/C = 需求/能力 ≤ 限值'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 生成构件验算流程图（纯函数）。
 *
 * @param member 结果里的构件
 * @param design 三层继承后的设计参数（输入节点与 D/C 限值）
 * @param memberLength 构件几何长度（m）
 */
export function buildTimberVerificationFlow(
  member: TimberMemberResult,
  design: ResolvedMemberDesign,
  memberLength: number | null,
): TimberVerificationFlow {
  const governing = member.governing
  const governingStation = governing === null ? null : stationOf(member, governing.station, governing.combination)
  const governingMemberCheck =
    governing === null ? null : memberCheckOf(member, governing.combination)
  const checksInPath = new Map<string, CheckLike>()
  if (governingStation !== null) {
    for (const check of governingStation.checks) checksInPath.set(check.id, check)
  }
  if (governingMemberCheck !== null) {
    for (const check of governingMemberCheck.checks) checksInPath.set(check.id, check)
  }

  const lengthText = memberLength === null ? '—' : memberLength.toFixed(3)
  const input: TimberFlowNode = {
    id: 'input',
    kind: 'input',
    label: '设计输入',
    condition: null,
    provision: null,
    status: null,
    dc: null,
    reason: null,
    summary:
      `${member.sectionLabel} · ${member.grade} ${member.gradeGroup} 组 · ` +
      `λx/λy = ${member.lambdaX.toFixed(1)}/${member.lambdaY.toFixed(1)} · ` +
      `φx/φy = ${fmt(member.phiX, 3)}/${fmt(member.phiY, 3)} · λB = ${fmt(member.lambdaB)} · ` +
      `φl = ${fmt(member.phiL, 3)} · 侧向支承 ${member.lateralBracing} · ` +
      `L = ${lengthText} m · D/C 限值 ${design.dcLimit.toFixed(2)}`,
    active: true,
  }

  const forces: TimberFlowForces | null =
    governingStation === null
      ? null
      : {
          combination: governingStation.combination,
          station: governing?.station ?? 0,
          N: governingStation.N,
          Mx: governingStation.Mx,
          My: governingStation.My,
          Vy: governingStation.Vy,
          Vz: governingStation.Vz,
          T: governingStation.T,
        }
  const forcesNode: TimberFlowNode = {
    id: 'forces',
    kind: 'forces',
    label: '控制站 / 组合内力',
    condition: null,
    provision: null,
    status: null,
    dc: null,
    reason: null,
    summary:
      forces === null
        ? governing === null
          ? '没有可用的控制组合/控制站内力'
          : '控制项为构件级判据（如挠度），没有对应的站级内力记录'
        : `${forces.combination} · 站 ${forces.station.toFixed(2)} m（N/Mx/My/Vy/Vz/T 见内力表）`,
    active: forces !== null,
  }

  const checkNodes: TimberFlowNode[] = []
  for (const check of allChecksOf(member)) {
    const inPath = checksInPath.get(check.id)
    if (inPath !== undefined) {
      const active = inPath.status !== 'skipped'
      checkNodes.push({
        id: nodeIdOfCheck(check.id),
        kind: 'check',
        label: inPath.label,
        condition: timberCheckCondition(inPath),
        provision: inPath.provision,
        status: inPath.status,
        dc: isFiniteNumber(inPath.dc) ? inPath.dc : null,
        reason: inPath.reason ?? null,
        summary: inPath.status === 'skipped' ? '本次控制组合跳过该判据' : null,
        active,
      })
      continue
    }
    checkNodes.push({
      id: nodeIdOfCheck(check.id),
      kind: 'check',
      label: check.label,
      condition: timberCheckCondition(check),
      provision: check.provision,
      status: 'not-run',
      dc: null,
      reason: '仅在该构件其他组合/站执行过；本次控制组合未走该判据（不是验算失败）。',
      summary: null,
      active: false,
    })
  }

  const governingCheck =
    governing === null ? null : allChecksOf(member).find((check) => check.id === governing.checkId) ?? null
  const controlActive = governing !== null && governingCheck?.status !== 'skipped'
  const control: TimberFlowNode = {
    id: 'control',
    kind: 'control',
    label: '控制 D/C',
    condition: `D/C ≤ ${design.dcLimit.toFixed(2)}（用户限值；规范上限 1.0）`,
    provision: governing?.provision ?? null,
    status: governingCheck?.status ?? null,
    dc: governing === null ? null : governing.dc,
    reason: null,
    summary: governing === null ? '没有可用判据（数据不足）' : governing.checkLabel,
    active: controlActive,
  }

  const conclusionStatus: TimberFlowNodeStatus =
    governing === null || governingCheck?.status === 'skipped'
      ? null
      : governing.dc > design.dcLimit
        ? 'fail'
        : 'pass'
  const conclusion: TimberFlowNode = {
    id: 'conclusion',
    kind: 'conclusion',
    label: conclusionStatus === 'fail' ? '结论：不通过' : conclusionStatus === 'pass' ? '结论：通过' : '结论：无法判定',
    condition: `控制 D/C ≤ ${design.dcLimit.toFixed(2)}`,
    provision: null,
    status: conclusionStatus,
    dc: null,
    reason: null,
    summary:
      conclusionStatus === null
        ? '没有可用判据，无法给出结论。'
        : conclusionStatus === 'fail'
          ? `控制 D/C ${governing?.dc.toFixed(4) ?? '—'} 超过限值 ${design.dcLimit.toFixed(2)}`
          : `控制 D/C ${governing?.dc.toFixed(4) ?? '—'} 未超过限值 ${design.dcLimit.toFixed(2)}`,
    active: conclusionStatus !== null,
  }

  const nodes = [input, forcesNode, ...checkNodes, control, conclusion]
  const activeIds = new Set(nodes.filter((node) => node.active).map((node) => node.id))
  const edges: TimberFlowEdge[] = []
  const edge = (from: string, to: string): void => {
    edges.push({ from, to, active: activeIds.has(from) && activeIds.has(to) })
  }
  edge('input', 'forces')
  for (const check of checkNodes) edge('forces', check.id)
  for (const check of checkNodes) edge(check.id, 'control')
  edge('control', 'conclusion')

  const path: string[] = []
  if (input.active) path.push(input.id)
  if (forcesNode.active) path.push(forcesNode.id)
  for (const check of checkNodes) if (check.active) path.push(check.id)
  if (control.active) path.push(control.id)
  if (conclusion.active) path.push(conclusion.id)

  return {
    combination: forces?.combination ?? governing?.combination ?? null,
    station: forces?.station ?? governing?.station ?? null,
    forces,
    nodes,
    edges,
    path,
    note:
      '完整流程：所有判据分支都在图上；高亮为该构件控制组合/控制站的实际路径，' +
      '灰色为未走/跳过分支并附原因。构件级判据（如标准组合挠度）也作为判据节点列出。',
  }
}

/** 数值格式化（非有限写 `—`）。 */
function fmt(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}
