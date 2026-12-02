/**
 * 构件「验算流程图」的完整数据（P337）。
 *
 * 与钢结构同一口径：**完整流程**（所有关键判据分支/判定条件）+ **实际路径**
 * 高亮。数据全部来自本次验算结果，不编造：
 *  - 输入：三层继承后的 b/h/as/材料/抗震/配筋率/D/C 限值；
 *  - 内力：控制站 × 控制组合的 N/Mx/My/Vy/Vz；
 *  - 构件类型闸门：梁走受弯分支，柱走偏压/轴压比分支；不属于本构件的分支
 *    也画出来（`not-applicable` 灰显 + 原因），避免用户以为"漏验了"；
 *  - 每条判据一个判定节点：条件（如 `ρ ≤ ρmax`、`μN ≤ [μN]`）+ 规范条文；
 *  - 控制 D/C → 结论（通过 / 不通过）。
 *
 * 纯函数：不读文档、不碰 HTTP、不 import three / DOM。
 */
import type {
  ConcreteMemberResult,
  StationCombinationResult,
  ResolvedMemberDesign,
} from './types.ts'

/** 流程节点类型。 */
export type ConcreteFlowNodeKind =
  | 'input'
  | 'forces'
  | 'role'
  | 'check'
  | 'control'
  | 'conclusion'

/** 节点状态。 */
export type ConcreteFlowNodeStatus =
  | 'pass'
  | 'fail'
  | 'skipped'
  | 'not-run'
  | 'not-applicable'
  | null

/** 一个流程节点。 */
export interface ConcreteFlowNode {
  readonly id: string
  readonly kind: ConcreteFlowNodeKind
  readonly label: string
  readonly condition: string | null
  readonly provision: string | null
  readonly status: ConcreteFlowNodeStatus
  readonly dc: number | null
  readonly reason: string | null
  readonly summary: string | null
  readonly active: boolean
}

/** 一条边；`active` = 该边在本次实际路径上。 */
export interface ConcreteFlowEdge {
  readonly from: string
  readonly to: string
  readonly active: boolean
}

/** 控制站/组合的验算内力（SI：N、N·m）。 */
export interface ConcreteFlowForces {
  readonly combination: string
  readonly station: number
  readonly N: number
  readonly Mx: number
  readonly My: number
  readonly Vy: number
  readonly Vz: number
}

/** 验算流程图。 */
export interface ConcreteVerificationFlow {
  readonly combination: string | null
  readonly station: number | null
  readonly forces: ConcreteFlowForces | null
  readonly nodes: readonly ConcreteFlowNode[]
  readonly edges: readonly ConcreteFlowEdge[]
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

/** 判据类别（同一类别在不同梁/柱公式下可能用不同 id）。 */
type CheckCategory =
  | 'flexure'
  | 'compression'
  | 'axial-ratio'
  | 'shear'
  | 'shear-limit'
  | 'x-h0'
  | 'rho-min'
  | 'rho-max'
  | 'stirrup-min'
  | 'volumetric-stirrup'
  | 'stirrup-detail'
  | 'cover'
  | 'other'

/** 不属于本构件类型的完整分支模板（灰显 + 原因）。 */
const OTHER_ROLE_BRANCHES: Readonly<
  Record<
    'beam' | 'column',
    ReadonlyArray<{ category: CheckCategory; label: string; condition: string; provision: string }>
  >
> = {
  beam: [
    {
      category: 'compression',
      label: '柱偏心受压承载力',
      condition: 'N ≤ Nu 且 M ≤ Mu（对称配筋 6.2.17；D/C ≤ 1.0）',
      provision: 'GB 50010-2010 6.2.17',
    },
    {
      category: 'axial-ratio',
      label: '柱轴压比',
      condition: 'μN = N/(fc·A) ≤ [μN]（按抗震等级）',
      provision: 'GB/T 50011-2010 6.3.6 / JGJ 3-2010 6.4.2',
    },
    {
      category: 'volumetric-stirrup',
      label: '柱箍筋体积配箍率',
      condition: 'ρv ≥ λv·fc/fyv',
      provision: 'GB/T 50011-2010 6.3.9-3 / JGJ 3-2010 6.4.7',
    },
  ],
  column: [
    {
      category: 'flexure',
      label: '梁正截面受弯',
      condition: 'M ≤ Mu = α1·fc·b·x·(h0 − x/2)，x = fy·As/(α1·fc·b)（D/C ≤ 1.0）',
      provision: 'GB 50010-2010 6.2.10',
    },
    {
      category: 'x-h0',
      label: '梁端受压区高度比 x/h0',
      condition: 'x/h0 ≤ ξb',
      provision: 'GB/T 50011-2010 6.3.3-1 / GB 55008-2021 4.4.8-1',
    },
  ],
}

/** 判据 → 类别。 */
export function concreteCheckCategory(check: CheckLike): CheckCategory {
  const id = check.id
  const label = check.label
  if (id === 'concrete.beam-max-ratio' || label.includes('最大配筋率')) return 'rho-max'
  if (id === 'gb50010-2010.8.5.1-min' || label.includes('最小配筋率')) return 'rho-min'
  if (label.includes('正截面受弯')) return 'flexure'
  if (label.includes('偏心受压')) return 'compression'
  if (label.includes('轴压比')) return 'axial-ratio'
  if (label.includes('受剪截面限制')) return 'shear-limit'
  if (label.includes('斜截面受剪')) return 'shear'
  if (label.includes('受压区高度比')) return 'x-h0'
  if (label.includes('体积配箍率')) return 'volumetric-stirrup'
  if (id === 'concrete.stirrup-min' || label.includes('箍筋最小配筋率')) return 'stirrup-min'
  if (id === 'concrete.stirrup-detail' || label.includes('箍筋直径')) return 'stirrup-detail'
  if (id === 'concrete.cover' || label.includes('保护层')) return 'cover'
  return 'other'
}

/** 判据的判定条件（写清阈值/公式）。 */
export function concreteCheckCondition(check: CheckLike): string {
  switch (concreteCheckCategory(check)) {
    case 'flexure':
      return 'M ≤ Mu = α1·fc·b·x·(h0 − x/2)，x = fy·As/(α1·fc·b)（D/C ≤ 1.0）'
    case 'compression':
      return 'N ≤ Nu 且 M ≤ Mu（对称配筋 6.2.17；D/C ≤ 1.0）'
    case 'axial-ratio':
      return 'μN = N/(fc·A) ≤ [μN]（按抗震等级）'
    case 'shear':
      return 'V ≤ Vu = αcv·ft·b·h0 + fyv·(Asv/s)·h0（D/C ≤ 1.0）'
    case 'shear-limit':
      return 'V ≤ 0.25·βc·fc·b·h0（截面限制）'
    case 'x-h0':
      return 'x/h0 ≤ ξb'
    case 'rho-min':
      return 'ρ ≥ ρmin（且 ≥ 0.20%）'
    case 'rho-max':
      return 'ρ ≤ ρmax'
    case 'stirrup-min':
      return 'ρsv = Asv/(b·s) ≥ ρsv,min'
    case 'volumetric-stirrup':
      return 'ρv ≥ λv·fc/fyv'
    case 'stirrup-detail':
      return 'd ≥ dmin 且 s ≤ smax（按抗震等级）'
    case 'cover':
      return 'c ≥ cmin（一类环境 20mm）'
    default:
      return 'D/C = 需求/能力 ≤ 限值'
  }
}

function nodeIdOfCheck(id: string): string {
  return `check:${id}`
}

/** 找控制组合/控制站那条记录；找不到返回 null（不猜别的站/组合）。 */
function governingCombinationOf(
  member: ConcreteMemberResult,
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

/** 所有站/组合里出现过的判据（按首次出现顺序）。 */
function allChecksOf(member: ConcreteMemberResult): CheckLike[] {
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

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 生成构件验算流程图（纯函数）。
 *
 * @param member 结果里的构件
 * @param design 三层继承后的设计参数
 */
export function buildConcreteVerificationFlow(
  member: ConcreteMemberResult,
  design: ResolvedMemberDesign,
): ConcreteVerificationFlow {
  const governing = member.governing
  const governingRecord = governingCombinationOf(member)
  const checksInPath = new Map<string, CheckLike>()
  if (governingRecord !== null) {
    for (const check of governingRecord.combination.checks) checksInPath.set(check.id, check)
  }

  const input: ConcreteFlowNode = {
    id: 'input',
    kind: 'input',
    label: '设计输入',
    condition: null,
    provision: null,
    status: null,
    dc: null,
    reason: null,
    summary:
      `${member.role === 'beam' ? '梁' : '柱'} · ${member.sectionLabel} · b×h = ${member.b.toFixed(3)}×${member.h.toFixed(3)} m · ` +
      `${member.concreteGrade}/${member.longitudinalGrade}/${member.stirrupGrade} · 抗震等级 ${design.seismicGrade} · ` +
      `as = ${design.asMm.toFixed(0)} mm · D/C 限值 ${design.dcLimit.toFixed(2)}`,
    active: true,
  }

  const forces: ConcreteFlowForces | null =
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
        }
  const forcesNode: ConcreteFlowNode = {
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
        : `${forces.combination} · 站 ${forces.station.toFixed(2)} m（N/M/V 见内力表）`,
    active: forces !== null,
  }

  const role: ConcreteFlowNode = {
    id: 'role',
    kind: 'role',
    label: member.role === 'beam' ? '构件类型：梁 → 受弯分支' : '构件类型：柱 → 偏压/轴压比分支',
    condition: member.role === 'beam' ? '梁：受弯 + 受剪 + 配筋构造' : '柱：偏心受压 + 轴压比 + 受剪 + 配筋构造',
    provision: 'GB 50010-2010 / GB/T 50011-2010',
    status: null,
    dc: null,
    reason: null,
    summary: null,
    active: forces !== null,
  }

  const checkNodes: ConcreteFlowNode[] = []
  const actualCategories = new Set<CheckCategory>()
  for (const check of allChecksOf(member)) {
    actualCategories.add(concreteCheckCategory(check))
    const inPath = checksInPath.get(check.id)
    const isPath = inPath !== undefined && inPath.status !== 'skipped'
    checkNodes.push({
      id: nodeIdOfCheck(check.id),
      kind: 'check',
      label: (inPath ?? check).label,
      condition: concreteCheckCondition(inPath ?? check),
      provision: (inPath ?? check).provision,
      status: inPath === undefined ? 'not-run' : inPath.status,
      dc: inPath !== undefined && isFiniteNumber(inPath.dc) ? inPath.dc : null,
      reason:
        inPath === undefined
          ? '仅在该构件其他组合/站执行过；本次控制组合未走该判据（不是验算失败）。'
          : inPath.status === 'skipped'
            ? inPath.reason ?? '本次控制组合跳过该判据。'
            : (inPath.reason ?? null),
      summary:
        inPath === undefined
          ? null
          : inPath.status === 'skipped'
            ? '本次控制组合跳过该判据'
            : null,
      active: isPath,
    })
  }
  // 不属于本构件类型的分支也画出来（灰显 + 原因），让"完整流程"可核对。
  for (const branch of OTHER_ROLE_BRANCHES[member.role]) {
    if (actualCategories.has(branch.category)) continue
    checkNodes.push({
      id: nodeIdOfCheck(`not-applicable:${branch.category}`),
      kind: 'check',
      label: branch.label,
      condition: branch.condition,
      provision: branch.provision,
      status: 'not-applicable',
      dc: null,
      reason: member.role === 'beam' ? '该构件为梁，不执行柱验算分支。' : '该构件为柱，不执行梁验算分支。',
      summary: null,
      active: false,
    })
  }

  const governingCheck =
    governing === null ? null : allChecksOf(member).find((check) => check.id === governing.checkId) ?? null
  const controlActive = governing !== null && governingCheck?.status !== 'skipped'
  const control: ConcreteFlowNode = {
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

  const conclusionStatus: ConcreteFlowNodeStatus =
    governing === null || governingCheck?.status === 'skipped'
      ? null
      : governing.dc > design.dcLimit
        ? 'fail'
        : 'pass'
  const conclusion: ConcreteFlowNode = {
    id: 'conclusion',
    kind: 'conclusion',
    label:
      conclusionStatus === 'fail' ? '结论：不通过' : conclusionStatus === 'pass' ? '结论：通过' : '结论：无法判定',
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

  const nodes = [input, forcesNode, role, ...checkNodes, control, conclusion]
  const activeIds = new Set(nodes.filter((node) => node.active).map((node) => node.id))
  const edges: ConcreteFlowEdge[] = []
  const edge = (from: string, to: string): void => {
    edges.push({ from, to, active: activeIds.has(from) && activeIds.has(to) })
  }
  edge('input', 'forces')
  edge('forces', 'role')
  for (const check of checkNodes) edge('role', check.id)
  for (const check of checkNodes) edge(check.id, 'control')
  edge('control', 'conclusion')

  const path: string[] = []
  if (input.active) path.push(input.id)
  if (forcesNode.active) path.push(forcesNode.id)
  if (role.active) path.push(role.id)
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
      '完整流程：所有梁/柱判据分支都在图上；高亮为该构件控制组合/控制站的实际路径，' +
      '灰色为未走/跳过/不适用分支并附原因。',
  }
}
