/**
 * 构件「验算流程图」的完整数据（P337）。
 *
 * 图**不是**通用静态流程，也不是只画走过的节点：
 *  - 输入：三层继承后的截面/材料/组合参数；
 *  - 内力：控制站 × 控制组合的 N/Mx/My/Vy/Vz/T（结果里的真实值）；
 *  - 受压板件全截面有效闸门：满足表 5.2.1 放行，超限跳过（5.2.3 有效厚度法未实现）；
 *  - 每条判据一个判定节点：条件（如 `D/C ≤ 1.0`、`λ ≤ 150`）+ 规范条文；
 *  - 控制 D/C → 结论（通过 / 不通过）。
 *
 * 同一构件在其它站/组合执行过、但控制路径没走的判据作为**未走分支**列出
 * （`status: 'not-run'`、`active: false`）并注明原因——不隐藏、也不冒充已执行。
 *
 * 本模块是纯函数：不读文档、不碰 HTTP、不 import three / DOM。客户端只负责
 * 把 `nodes`/`edges`/`path` 布局成 SVG。
 */
import type { ResolvedMemberDesign, AluminumMemberResult, StationCombinationResult } from './types.ts'

/** 流程节点类型（客户端按它选列槽）。 */
export type AluminumFlowNodeKind =
  | 'input'
  | 'forces'
  | 'classification'
  | 'check'
  | 'control'
  | 'conclusion'

/** 节点状态：`not-run` = 其它组合执行过、本次控制路径未走；`not-applicable` = 本构件不适用。 */
export type AluminumFlowNodeStatus =
  | 'pass'
  | 'fail'
  | 'skipped'
  | 'not-run'
  | 'not-applicable'
  | null

/** 一个流程节点。 */
export interface AluminumFlowNode {
  readonly id: string
  readonly kind: AluminumFlowNodeKind
  readonly label: string
  /** 判定条件（分支闸门写阈值/公式；输入/结论节点可空）。 */
  readonly condition: string | null
  readonly provision: string | null
  readonly status: AluminumFlowNodeStatus
  readonly dc: number | null
  readonly reason: string | null
  /** 概要文本（数值型信息由客户端按当前单位格式化 `forces`）。 */
  readonly summary: string | null
  /** 是否在本次控制组合/控制站的实际执行路径上。 */
  readonly active: boolean
}

/** 一条边；`active` = 该边在本次实际路径上。 */
export interface AluminumFlowEdge {
  readonly from: string
  readonly to: string
  readonly active: boolean
}

/** 控制站/组合的验算内力（SI：N、N·m）。 */
export interface AluminumFlowForces {
  readonly combination: string
  readonly station: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
  readonly T: number
}

/** 验算流程图。`member` 没有结果时由调用方给 `null`。 */
export interface AluminumVerificationFlow {
  readonly combination: string | null
  readonly station: number | null
  readonly forces: AluminumFlowForces | null
  readonly nodes: readonly AluminumFlowNode[]
  readonly edges: readonly AluminumFlowEdge[]
  /** 实际路径节点 id（按执行顺序）。 */
  readonly path: readonly string[]
  readonly note: string
}

/** 结果里的判据（结构类型，避免依赖具体字段的小差异）。 */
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

/** 找控制组合/控制站那条记录；找不到返回 null（不猜别的站/组合）。 */
function governingCombinationOf(
  member: AluminumMemberResult,
): { readonly station: number; readonly combination: StationCombinationResult } | null {
  const governing = member.governing
  if (governing === null) return null
  for (const station of member.stations) {
    if (Math.abs(station.station - governing.station) > 1e-6) continue
    for (const combination of station.combinations) {
      if (combination.combination === governing.combination) {
        return { station: station.station, combination }
      }
    }
  }
  return null
}

/** 所有站/组合里出现过的判据（按首次出现顺序）；用于列出"未走分支"。 */
function allChecksOf(member: AluminumMemberResult): CheckLike[] {
  const seen = new Map<string, CheckLike>()
  for (const station of member.stations) {
    for (const combination of station.combinations) {
      for (const check of combination.checks) {
        if (!seen.has(check.id)) seen.set(check.id, check)
      }
    }
  }
  return [...seen.values()]
}

/** 判据的判定条件（写清阈值/公式，不只写"验算"）。 */
export function aluminumCheckCondition(check: CheckLike): string {
  const id = check.id
  const label = check.label
  if (id.startsWith('gb50429-2007.5.2.1')) {
    return '受压板件宽厚比 ≤ 表 5.2.1 全截面有效限值；超过则需 5.2.3 有效厚度法（首版显式跳过）'
  }
  if (id === 'gb50429-2007.6.1.1') return '|Mx|/(γx·Wx) + |My|/(γy·Wy) ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50429-2007.6.2.2') return '|Mx|/(φb·Wx) ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50429-2007.7.1.1' || id === 'gb50429-2007.7.1.2') return '|N|/A ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50429-2007.7.2.1') return 'N/(φbar·A) ≤ f，φ 按附录 B；D/C ≤ 1.0'
  if (id === 'gb50429-2007.8.1.1') return '|N|/A + |Mx|/(γx·Wx) + |My|/(γy·Wy) ≤ f（D/C ≤ 1.0）'
  if (id.startsWith('gb50429-2007.8.2.1')) {
    if (label.includes('平面外')) return "N/(φbar_y·A) + η·|Mx|/(φb·Wx) ≤ f（D/C ≤ 1.0）"
    return "N/(φbar·A) + βm·|M|/[γ·W·(1−η1·N/N'E)] ≤ f（D/C ≤ 1.0）"
  }
  if (id.startsWith('gb50429-2007.8.2.2')) {
    return "N/(φx·A) + βmx·|Mx|/[γx·Wx·(1−η1·N/N'Ex)] + η·βmy·|My|/(φby·Wy) ≤ f 及对称式（D/C ≤ 1.0）"
  }
  if (label.includes('稳定')) return '稳定验算：N/(φbar·A) + 弯矩项 ≤ f（D/C ≤ 1.0）'
  if (label.includes('强度')) return '强度验算：应力 ≤ f（D/C ≤ 1.0）'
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
 * @param memberLength 构件几何长度（m；仅用于概要文字）
 */
export function buildAluminumVerificationFlow(
  member: AluminumMemberResult,
  design: ResolvedMemberDesign,
  memberLength: number | null,
): AluminumVerificationFlow {
  const governing = member.governing
  const governingRecord = governingCombinationOf(member)
  const checksInPath = new Map<string, CheckLike>()
  if (governingRecord !== null) {
    for (const check of governingRecord.combination.checks) checksInPath.set(check.id, check)
  }

  const lengthText = memberLength === null ? '—' : memberLength.toFixed(3)
  const input: AluminumFlowNode = {
    id: 'input',
    kind: 'input',
    label: '设计输入',
    condition: null,
    provision: null,
    status: null,
    dc: null,
    reason: null,
    summary:
      `${member.sectionLabel} · ${member.grade}（${member.hardening === 'weak' ? '弱硬化' : '强硬化'}）· ` +
      `Kx/Ky = ${design.Kx}/${design.Ky} · β1 = ${design.beta1} · L = ${lengthText} m · D/C 限值 ${design.dcLimit.toFixed(2)}`,
    active: true,
  }

  const forces: AluminumFlowForces | null =
    governingRecord === null
      ? null
      : {
          combination: governingRecord.combination.combination,
          station: governingRecord.station,
          N: governingRecord.combination.N,
          Mx: governingRecord.combination.Mx,
          My: governingRecord.combination.My,
          Vy: governingRecord.combination.Vy,
          Vz: governingRecord.combination.Vz,
          T: governingRecord.combination.T,
        }
  const forcesNode: AluminumFlowNode = {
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
        ? '没有可用的控制组合/控制站内力'
        : `${forces.combination} · 站 ${forces.station.toFixed(2)} m（N/My/Mz/Vy/Vz/T 见内力表）`,
    active: forces !== null,
  }

  const plateCheckInPath =
    governingRecord?.combination.checks.find((check) => check.id.startsWith('gb50429-2007.5.2.1')) ?? null
  const classificationActive = forces !== null && plateCheckInPath === null
  const classification: AluminumFlowNode = {
    id: 'classification',
    kind: 'classification',
    label: '受压板件全截面有效闸门',
    condition: '宽厚比 ≤ 表 5.2.1-1 / 表 5.2.1-2 限值；超过则需 5.2.3 有效厚度法',
    provision: 'GB 50429-2007 5.2.1 / 表 5.2.1-1、表 5.2.1-2',
    status: plateCheckInPath === null ? 'pass' : 'skipped',
    dc: null,
    reason:
      plateCheckInPath === null
        ? null
        : (plateCheckInPath.reason ?? '受压板件超过全截面有效限值，首版未实现有效厚度法。'),
    summary: plateCheckInPath === null ? '全截面有效' : '需 5.2.3 有效厚度法（首版跳过）',
    active: classificationActive,
  }

  const checkNodes: AluminumFlowNode[] = []
  for (const check of allChecksOf(member)) {
    const inPath = checksInPath.get(check.id)
    if (inPath !== undefined) {
      // 控制组合里被显式跳过的判据：留在图上、灰显并给原因，不算"实际路径"。
      const active = inPath.status !== 'skipped'
      checkNodes.push({
        id: nodeIdOfCheck(check.id),
        kind: 'check',
        label: inPath.label,
        condition: aluminumCheckCondition(inPath),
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
      condition: aluminumCheckCondition(check),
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
  const control: AluminumFlowNode = {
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

  const conclusionStatus: AluminumFlowNodeStatus =
    governing === null || governingCheck?.status === 'skipped'
      ? null
      : governing.dc > design.dcLimit
        ? 'fail'
        : 'pass'
  const conclusion: AluminumFlowNode = {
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

  const nodes = [input, forcesNode, classification, ...checkNodes, control, conclusion]
  const activeIds = new Set(nodes.filter((node) => node.active).map((node) => node.id))
  const edges: AluminumFlowEdge[] = []
  const edge = (from: string, to: string): void => {
    edges.push({ from, to, active: activeIds.has(from) && activeIds.has(to) })
  }
  edge('input', 'forces')
  edge('forces', 'classification')
  for (const check of checkNodes) edge('classification', check.id)
  for (const check of checkNodes) edge(check.id, 'control')
  edge('control', 'conclusion')

  const path: string[] = []
  if (input.active) path.push(input.id)
  if (forcesNode.active) path.push(forcesNode.id)
  if (classification.active) path.push(classification.id)
  for (const check of checkNodes) if (check.active) path.push(check.id)
  if (control.active) path.push(control.id)
  if (conclusion.active) path.push(conclusion.id)

  return {
    combination: forces?.combination ?? null,
    station: forces?.station ?? null,
    forces,
    nodes,
    edges,
    path,
    note:
      '完整流程：所有判据分支都在图上；高亮为该构件控制组合/控制站的实际路径，' +
      '灰色为未走/跳过分支并附原因。',
  }
}
