/**
 * 构件「验算流程图」的完整数据（P337）。
 *
 * 图**不是**通用静态流程，也不是只画走过的节点：
 *  - 输入：三层继承后的截面/材料/抗震/组合参数；
 *  - 内力：控制站 × 控制组合的 N/Mx/My/Vy/Vz/T（结果里的真实值）；
 *  - 截面分类闸门：S1–S4 放行；S5 的压弯/受弯（或轴心角色有显著弯矩）跳过
 *    （8.4.2 有效截面法未实现）；纯轴心角色 auto S5 仅展示分类、仍走第 7 章；
 *  - 每条判据一个判定节点：条件（如 `D/C ≤ 1.0`、`λ ≤ 150`）+ 规范条文；
 *  - 控制 D/C → 结论（通过 / 不通过）。
 *
 * 同一构件在其它站/组合执行过、但控制路径没走的判据作为**未走分支**列出
 * （`status: 'not-run'`、`active: false`）并注明原因——不隐藏、也不冒充已执行。
 *
 * 本模块是纯函数：不读文档、不碰 HTTP、不 import three / DOM。客户端只负责
 * 把 `nodes`/`edges`/`path` 布局成 SVG。
 */
import type { ResolvedMemberDesign, SteelMemberResult, StationCombinationResult } from './types.ts'

/** 流程节点类型（客户端按它选列槽）。 */
export type SteelFlowNodeKind =
  | 'input'
  | 'forces'
  | 'classification'
  | 'check'
  | 'control'
  | 'conclusion'

/** 节点状态：`not-run` = 其它组合执行过、本次控制路径未走；`not-applicable` = 本构件不适用。 */
export type SteelFlowNodeStatus =
  | 'pass'
  | 'fail'
  | 'skipped'
  | 'not-run'
  | 'not-applicable'
  | null

/** 一个流程节点。 */
export interface SteelFlowNode {
  readonly id: string
  readonly kind: SteelFlowNodeKind
  readonly label: string
  /** 判定条件（分支闸门写阈值/公式；输入/结论节点可空）。 */
  readonly condition: string | null
  readonly provision: string | null
  readonly status: SteelFlowNodeStatus
  readonly dc: number | null
  readonly reason: string | null
  /** 概要文本（数值型信息由客户端按当前单位格式化 `forces`）。 */
  readonly summary: string | null
  /** 是否在本次控制组合/控制站的实际执行路径上。 */
  readonly active: boolean
}

/** 一条边；`active` = 该边在本次实际路径上。 */
export interface SteelFlowEdge {
  readonly from: string
  readonly to: string
  readonly active: boolean
}

/** 控制站/组合的验算内力（SI：N、N·m）。 */
export interface SteelFlowForces {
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
export interface SteelVerificationFlow {
  readonly combination: string | null
  readonly station: number | null
  readonly forces: SteelFlowForces | null
  readonly nodes: readonly SteelFlowNode[]
  readonly edges: readonly SteelFlowEdge[]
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
  member: SteelMemberResult,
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
function allChecksOf(member: SteelMemberResult): CheckLike[] {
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
export function steelCheckCondition(check: CheckLike): string {
  const id = check.id
  const label = check.label
  if (id === 'gb50017-2017.8.1.1-1' || id === 'gb50017-2017.8.1.1-2') {
    return 'σ = |N|/An + |Mx|/(γx·Wx) + |My|/(γy·Wy) ≤ f（D/C ≤ 1.0）'
  }
  if (id === 'gb50017-2017.8.2.1-1') {
    return 'N/(φx·A) + βmx·Mx/(γx·Wx·(1−0.8N/NEx)) ≤ f（D/C ≤ 1.0）'
  }
  if (id === 'gb50017-2017.8.2.1-3') {
    return 'N/(φy·A) + βtx·Mx/(φb·Wx) + βmy·My/(γy·Wy) ≤ f（D/C ≤ 1.0）'
  }
  if (id === 'gb50017-2017.8.2.4') return '双向压弯圆管整体稳定：N/(φ·A) + 弯矩项 ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50017-2017.8.2.5-1') return 'N/(φx·A) + βmx·Mx/(γx·Wx·(1−0.8N/NEx)) + βty·My/(φb·Wy) ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50017-2017.8.2.5-2') return 'N/(φy·A) + βtx·Mx/(φb·Wx) + βmy·My/(γy·Wy·(1−0.8N/NEy)) ≤ f（D/C ≤ 1.0）'
  if (id === 'gb50017-2017.3.5.1') return 'b/t（或 h0/tw）≤ 表 3.5.1 限值 → 截面分类 S1–S5'
  if (id === 'gb50017-2017.7.3.1') return '受压板件 b/t ≤ [b/t]（7.3.1）'
  if (id === 'gb50011-2010.8.3.2') return '抗震构造宽厚比 b/t ≤ [b/t]（按抗震等级）'
  if (id === 'jgj99-2015.7.3.9') return '高层框架柱长细比 λ ≤ 120（JGJ 99-2015 7.3.9）'
  if (id === 'gb50017-2017.8.4.1') return '截面宽厚比达到 S5 → 必须按 8.4.2 有效截面法，首版显式跳过'
  if (label.includes('长细比')) return 'λ = l0/i ≤ [λ]'
  if (label.includes('宽厚比')) return 'b/t ≤ [b/t]'
  if (label.includes('稳定')) return '稳定验算：N/(φ·A) + 弯矩项 ≤ f（D/C ≤ 1.0）'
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
export function buildSteelVerificationFlow(
  member: SteelMemberResult,
  design: ResolvedMemberDesign,
  memberLength: number | null,
): SteelVerificationFlow {
  const governing = member.governing
  const governingRecord = governingCombinationOf(member)
  const checksInPath = new Map<string, CheckLike>()
  if (governingRecord !== null) {
    for (const check of governingRecord.combination.checks) checksInPath.set(check.id, check)
  }

  const lengthText = memberLength === null ? '—' : memberLength.toFixed(3)
  const input: SteelFlowNode = {
    id: 'input',
    kind: 'input',
    label: '设计输入',
    condition: null,
    provision: null,
    status: null,
    dc: null,
    reason: null,
    summary:
      `${member.sectionLabel} · ${member.grade} · 截面分类 ${member.sectionClass} · 抗震等级 ${design.seismicGrade} · ` +
      `Kx/Ky = ${design.Kx}/${design.Ky} · L = ${lengthText} m · D/C 限值 ${design.dcLimit.toFixed(2)}`,
    active: true,
  }

  const forces: SteelFlowForces | null =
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
  const forcesNode: SteelFlowNode = {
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

  const allChecks = allChecksOf(member)
  // S5 是否被 8.4.x 短路要看**是否出现 8.4.1**（不是"有没有 7.x"）：
  // 同一构件可能部分站/组合是纯轴心（7.x 照常）而另一部分带显著弯矩
  // （8.4.1 skipped）；只要出现 8.4.1，分类闸门就应显示 skipped，7.x 与
  // 8.4.1 子节点各自保留真实状态。
  const s5ShortCircuited =
    member.sectionClass === 'S5' &&
    allChecks.some((check) => check.id === 'gb50017-2017.8.4.1')
  // 当控制站/组合存在实际执行（非 skipped）的判据（例如轴心角色 7.x）时，
  // 分类闸门仍需保持 active 以连通 input → forces → classification → check → control 路径。
  const hasActiveCheckInPath = [...checksInPath.values()].some((check) => check.status !== 'skipped')
  const classificationActive = forces !== null && (!s5ShortCircuited || hasActiveCheckInPath)
  const classification: SteelFlowNode = {
    id: 'classification',
    kind: 'classification',
    label: '截面分类闸门',
    condition: s5ShortCircuited
      ? '宽厚比 b/t ≤ 表 3.5.1 限值；S5 不按全截面验算'
      : member.sectionClass === 'S5'
        ? '宽厚比 b/t 达到表 3.5.1 的 S5；纯轴心角色仍按第 7 章验算（不按全截面做 8.x）'
        : '宽厚比 b/t ≤ 表 3.5.1 限值；S5 不按全截面验算',
    provision: 'GB 50017-2017 3.5.1 / 表 3.5.1',
    status: s5ShortCircuited ? 'skipped' : 'pass',
    dc: null,
    reason: s5ShortCircuited
      ? allChecks.some((check) => check.id.startsWith('gb50017-2017.7.'))
        ? '本构件部分站/组合达到 S5 且存在显著弯矩（或为压弯/受弯）：该部分按 8.4.2 有效截面法处理，首版显式跳过（不按全截面算）；纯轴心站仍按第 7 章验算。'
        : '截面宽厚比达到 S5（压弯/受弯或轴心角色有显著弯矩）：8.4.2 有效截面法首版未实现，已显式跳过（不按全截面算）。'
      : null,
    summary:
      member.sectionClass === 'S5' && !s5ShortCircuited
        ? `截面分类 S5（纯轴心角色继续第 7 章验算）`
        : `截面分类 ${member.sectionClass}`,
    active: classificationActive,
  }

  const checkNodes: SteelFlowNode[] = []
  for (const check of allChecks) {
    const inPath = checksInPath.get(check.id)
    if (inPath !== undefined) {
      // 控制组合里被显式跳过的判据：留在图上、灰显并给原因，不算"实际路径"。
      const active = inPath.status !== 'skipped'
      checkNodes.push({
        id: nodeIdOfCheck(check.id),
        kind: 'check',
        label: inPath.label,
        condition: steelCheckCondition(inPath),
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
      condition: steelCheckCondition(check),
      provision: check.provision,
      status: 'not-run',
      dc: null,
      reason: '仅在该构件其他组合/站执行过；本次控制组合未走该判据（不是验算失败）。',
      summary: null,
      active: false,
    })
  }

  const governingCheck =
    governing === null
      ? null
      : (checksInPath.get(governing.checkId) ??
        allChecks.find((check) => check.id === governing.checkId) ??
        null)
  const controlActive = governing !== null && governingCheck?.status !== 'skipped'
  const control: SteelFlowNode = {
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

  const conclusionStatus: SteelFlowNodeStatus =
    governing === null || governingCheck?.status === 'skipped'
      ? null
      : governing.dc > design.dcLimit
        ? 'fail'
        : 'pass'
  const conclusion: SteelFlowNode = {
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
  const edges: SteelFlowEdge[] = []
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
