/**
 * 底栏表格面板：构件表 / 结果表 / 校验问题 / 消息（四个标签，面板内自己的 tab strip）。
 *
 * ## 为什么表格是只读的（v1）
 *
 * 编辑走编排层的 `edit()` 命令栈（ADR-0017 §七），不是表格里直接改值。表格的
 * 职责是把"现在模型/结果是什么"一次说清楚：用户在这里发现"这根梁缺截面"，
 * 点一行就让画布与属性面板跟过去。
 *
 * ## 每一行的数据从哪来
 *
 * | 标签 | 数据来源 | 读不到时的口径 |
 * |---|---|---|
 * | 构件表 | 文档 `members` + 结果 `localEndForces`（经 `memberToElements` 映射） | 内力列 `—`，表格上方一行说明原因 |
 * | 结果表 | 结果 `cases`（位移/反力），`localEndForces` 取最大弯矩 | 显示"尚未求解"，不给 0 |
 * | 校验问题 | 数据源 `documentIssues`（`/api/struct/state` 的 issues） | `—`/"无法读取"，不当作"没有问题" |
 * | 消息 | `store.events`（SSE 的 `struct/*` 事件，最近 50 条） | 空态提示订阅路径 |
 *
 * `localEndForces` 是**逐单元**的表，单元 id 不是构件 id。没有宿主提供的
 * `memberToElements` 映射时，本面板**不按 id 相等去猜**（变截面/细分构件会串行），
 * 只把内力列显示成 `—`。这条规则写在 `store.js` 的桥接契约里。
 *
 * ## 数字列
 *
 * 数字列一律 `bio-num`（tabular-nums）+ 右对齐；单位在表头写一次
 * （`N / kN`），单元格只放数值文本——单位换算仍只在 `units.js` 里做。
 *
 * ## 内力列为什么要给满六类（不是只读 `M_z`）
 *
 * 端力是**单元局部坐标**的 12 元组：
 * `[N_i, Vy_i, Vz_i, T_i, My_i, Mz_i, N_j, Vy_j, …]`。局部轴随构件方向变——
 * 门式刚架里沿全局 X 的梁是 `e1 = X, e2 = Y, e3 = Z`，竖向弯曲绕局部 y，
 * 落在 `My`（下标 4/10）；竖柱的同一个竖向弯曲却落在 `Mz`（5/11）。
 * 只读一个弯矩分量，另一类构件的弯矩就会显示成 `0`，比显示 `—` 更危险：
 * 用户会以为那根构件不受弯。同理不能省 `V_z`（梁的竖弯剪力常在 `V_z`，
 * 柱的却在 `V_y`）与 `T`（扭矩的唯一出口）。
 *
 * 所以六类分量都给、默认全显示：底栏表格是整窗宽，六列数字放得下；
 * 窄窗口靠内容区横向滚动（`overflow:auto`），不拿"隐藏列"换
 * "看不见 = 不存在"——那正是这次要修的错误认知。
 */

import { createPanel } from './panel.js'
import {
  MEMBER_KIND_LABELS,
  isShellKind,
  labelFor,
  materialLabel,
  sectionLabel,
} from './labels.js'
import { store as defaultStore } from './store.js'
import { activeMemberIdSet, filterMembersByStage } from './stages.js'
import { splitMaxAbsComponent } from './results.js'
import {
  toDisplayAngle,
  toDisplayForce,
  toDisplayLength,
  toDisplayMemberLength,
  toDisplayMoment,
} from './units.js'
import { h } from './vdom.js'

// 表格与模型树用同一份截面/材料短标签（见 labels.js），这里再导出一次便于测试。
export { sectionLabel, materialLabel }

/** 四个标签；顺序即设计稿里的顺序。 */
export const TABLE_TABS = [
  { id: 'members', label: '构件表' },
  { id: 'results', label: '结果表' },
  { id: 'issues', label: '校验问题' },
  { id: 'messages', label: '消息' },
]

const SEVERITY_LABELS = { error: '错误', warning: '警告' }

/** 表格容器：底栏高度固定，表格自己滚（表头 sticky 才有意义）。 */
const ROOT_STYLE = 'display:flex;flex-direction:column;height:100%;min-height:0'
const TABS_STYLE =
  'display:flex;align-items:flex-end;gap:2px;padding:0 8px;border-bottom:1px solid #26313d;' +
  'background:#161d26;flex:0 0 30px'
const CONTENT_STYLE = 'flex:1 1 auto;min-height:0;overflow:auto;background:#10151c'
const NOTE_STYLE =
  'margin:0;padding:6px 12px;border-bottom:1px solid #1b232d;background:#0d1218;' +
  'color:#7d8b9a;font-size:11.5px;line-height:1.5'
const EMPTY_STYLE = 'padding:16px;color:#7d8b9a;font-size:12px;line-height:1.6'
const EMPTY_TITLE_STYLE = 'margin:0 0 4px;color:#d6e2ee;font-size:13px'

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 构件长度（米）：只有杆件有"杆长"，板/墙的两点是**对角角点**，量它不是长度。 */
export function memberLength(member) {
  if (isShellKind(member?.kind)) return undefined
  const points = asArray(member?.points)
  if (points.length < 2) return undefined
  const first = points[0]
  const last = points[points.length - 1]
  if (
    !Array.isArray(first) ||
    !Array.isArray(last) ||
    !isFiniteNumber(first[0]) ||
    !isFiniteNumber(first[1]) ||
    !isFiniteNumber(first[2]) ||
    !isFiniteNumber(last[0]) ||
    !isFiniteNumber(last[1]) ||
    !isFiniteNumber(last[2])
  ) {
    return undefined
  }
  return Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2])
}

/** β（截面安装角）：文档缺省 0（见 `DocumentMember.beta`），不显示 `—`。 */
function betaText(member) {
  if (member?.beta === undefined) return '0°'
  return toDisplayAngle(member.beta)
}

/**
 * 读一张端力表（`localEndForces`）。
 *
 * 兼容三种来源：进程内的 TypedArray、宿主拍成 JSON 的普通数组、手工夹具。
 * 形状不认识时返回 `undefined`；段长与 `offsets` 不匹配时也返回 `undefined`——
 * 按下标硬切会读到下一个单元的力。
 *
 * @returns {{ segments: Array<{ elementId: number, values: readonly number[], basis: string | undefined, type: string | undefined }> } | { problem: string } | undefined}
 */
export function readEndForceTable(table) {
  if (table === null || typeof table !== 'object') return undefined
  const elementIds = toPlainArray(table.elementIds)
  const offsets = toPlainArray(table.offsets)
  const values = toPlainArray(table.values)
  if (elementIds === undefined || offsets === undefined || values === undefined) return undefined
  if (offsets.length !== elementIds.length + 1) {
    return {
      problem: `端力表的 offsets 长度 ${offsets.length} 与单元数 ${elementIds.length} 不匹配，不给出内力。`,
    }
  }

  const bases = toPlainArray(table.bases)
  const types = toPlainArray(table.types)
  const segments = []
  let nonFinite = 0
  for (let index = 0; index < elementIds.length; index += 1) {
    const start = offsets[index]
    const end = offsets[index + 1]
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > values.length
    ) {
      return {
        problem: `端力表第 ${index + 1} 段的 offsets 越界，不给出内力。`,
      }
    }
    const elementId = elementIds[index]
    if (!isFiniteNumber(elementId)) continue
    const segment = values.slice(start, end)
    for (const value of segment) {
      if (!isFiniteNumber(value)) nonFinite += 1
    }
    segments.push({
      elementId,
      values: segment,
      basis: typeof bases?.[index] === 'string' ? bases[index] : undefined,
      type: typeof types?.[index] === 'string' ? types[index] : undefined,
    })
  }

  if (nonFinite > 0) {
    // 与结果面板同口径：坏值不能被"取最大"洗成一个看起来正常的内力。
    return { problem: `端力表含 ${nonFinite} 个非有限值（NaN/Infinity），结果不可信，不给出内力。` }
  }
  return { segments }
}

/** `TypedArray | Array | undefined` → 普通数组（Node/Browser 都有 `Array.from`）。 */
function toPlainArray(value) {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'object' && typeof value.length === 'number') {
    return Array.from(value)
  }
  return undefined
}

/**
 * 端力 12 元组里的**六类**分量（局部坐标，`frame3d`）。
 *
 * 下标 i 端 0–5、j 端 6–11；`unit` 只决定显示格式（力 / 力矩），不参与求和。
 * 顺序即构件表的列顺序，与 `struct.run` 摘要的口径一致（N / Vy / Vz / T / My / Mz）。
 *
 * 为什么六类都要：局部轴随构件方向变（见文件头），只取 `momentZ` 会让竖弯梁
 * 显示 `M_z = 0`；只取 `shearY` 同样会让竖弯梁显示 `V_y = 0`。
 */
const FORCE_COMPONENTS = [
  { key: 'N', positions: [0, 6], label: 'N / kN', unit: 'force' },
  { key: 'Vy', positions: [1, 7], label: 'V_y / kN', unit: 'force' },
  { key: 'Vz', positions: [2, 8], label: 'V_z / kN', unit: 'force' },
  { key: 'T', positions: [3, 9], label: 'T / kN·m', unit: 'moment' },
  { key: 'My', positions: [4, 10], label: 'M_y / kN·m', unit: 'moment' },
  { key: 'Mz', positions: [5, 11], label: 'M_z / kN·m', unit: 'moment' },
]

/**
 * 一根构件的内力包络（各工况、各单元、两端取绝对值最大）。
 *
 * @returns {{ N: number, Vy: number, Vz: number, T: number, My: number, Mz: number }
 *   | { problem: string } | undefined}
 *   `undefined` = 拿不到（无结果 / 无映射 / 单元不在端力表里），调用方显示 `—`。
 */
export function summarizeMemberForces(localEndForces, memberToElements, memberId) {
  const wanted = finiteNumber(memberId)
  if (wanted === undefined) return undefined
  const table = readEndForceTable(localEndForces)
  if (table === undefined) return undefined
  if ('problem' in table) return { problem: table.problem }

  const segmentsById = new Map()
  for (const segment of table.segments) segmentsById.set(segment.elementId, segment)

  // 映射"没提供"与"提供了但没有这根构件"是两件事：前者是宿主没桥接，
  // 后者说明结果里没有它的杆单元（板/墙，或求解器没导出）。
  if (memberToElements === undefined || memberToElements === null) {
    return {
      problem:
        '数据源未提供构件→单元映射（memberToElements），无法把单元端力归到构件；' +
        '内力列显示 —。',
    }
  }
  if (!(memberToElements instanceof Map)) {
    return {
      problem: '构件→单元映射（memberToElements）形状无法识别（需要 Map）；内力列显示 —。',
    }
  }
  const elements = memberToElements.get(wanted)
  if (elements === undefined || !Array.isArray(elements) || elements.length === 0) {
    return {
      problem: '结果里没有该构件的单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
    }
  }

  const envelope = {}
  for (const component of FORCE_COMPONENTS) envelope[component.key] = 0
  let found = 0
  for (const elementId of elements) {
    const segment = segmentsById.get(elementId)
    if (segment === undefined) continue
    if (segment.values.length !== 12) continue
    if (segment.basis !== undefined && segment.basis !== 'local') continue
    if (segment.type !== undefined && segment.type !== 'frame3d') continue
    found += 1
    for (const component of FORCE_COMPONENTS) {
      for (const position of component.positions) {
        const value = Math.abs(segment.values[position])
        if (value > envelope[component.key]) envelope[component.key] = value
      }
    }
  }
  if (found === 0) {
    return {
      problem:
        '结果里没有该构件的杆单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
    }
  }
  return envelope
}

/** 文档校验问题里属于某根构件的问题数（`member-*` 的 subject 是构件 id）。 */
export function memberIssueCounts(issues, memberId) {
  const wanted = finiteNumber(memberId)
  if (wanted === undefined || !Array.isArray(issues)) return undefined
  let error = 0
  let warning = 0
  for (const issue of issues) {
    const code = typeof issue?.code === 'string' ? issue.code : ''
    if (!code.startsWith('member-')) continue
    if (finiteNumber(issue?.subject) !== wanted) continue
    if (issue?.severity === 'error') error += 1
    else if (issue?.severity === 'warning') warning += 1
  }
  return { error, warning }
}

/** 当前阶段的过滤结果（同时给构件表与模型树用）。 */
export function stageFilterOf(view) {
  const stageId = view?.currentStageId
  if (stageId === null || stageId === undefined) {
    return { activeIds: null, stage: null, problem: null }
  }
  const active = activeMemberIdSet(view?.document, stageId)
  if (active === null) {
    return {
      activeIds: null,
      stage: null,
      problem: `当前阶段 #${String(stageId)} 不在文档中（阶段可能已被删除），已显示全部构件。`,
    }
  }
  return { activeIds: active.memberIds, stage: active.stage, problem: null }
}

/**
 * 纯函数：视图状态 → 构件表。
 *
 * @returns {{ columns: Array<{key:string,label:string,numeric?:boolean}>,
 *   rows: Array<{ id:number, kind:'member', selected:boolean, cells: Array<{text:string,numeric?:boolean,title?:string}> }>,
 *   note: string }}
 */
export function buildMemberTable(view) {
  const document = view?.document
  const columns = [
    { key: 'id', label: '编号' },
    { key: 'kind', label: '类型' },
    { key: 'section', label: '截面' },
    { key: 'material', label: '材料' },
    { key: 'beta', label: 'β', numeric: true },
    { key: 'length', label: 'L / m', numeric: true },
    // 六类内力全给（见文件头）：单位写在表头，数字列右对齐。
    ...FORCE_COMPONENTS.map((component) => ({
      key: component.key,
      label: component.label,
      numeric: true,
    })),
    { key: 'status', label: '状态' },
  ]

  if (document === null || document === undefined) {
    return {
      columns,
      rows: [],
      empty: {
        title: '尚未打开项目文档',
        hint: '打开一份结构文档后，构件表会列出编号、类型、截面、材料、长度、内力与状态。',
      },
    }
  }

  const filter = stageFilterOf(view)
  const members = filterMembersByStage(asArray(document.members), filter.activeIds)
  const selection = view?.selection
  const selectedId =
    selection?.kind === 'member' && finiteNumber(selection.id) !== undefined
      ? selection.id
      : undefined

  const run = view?.run
  const stale = view?.stale === true
  const useForces = run !== undefined && !stale
  const caseResults = useForces ? caseResultsOf(run) : []
  const memberToElements = view?.memberToElements
  const issues = view?.documentIssues

  let forceProblem = null
  const rows = members.map((member) => {
    const id = finiteNumber(member?.id)
    const forces =
      id === undefined ? undefined : summarizeMemberForcesAcrossCases(caseResults, memberToElements, id)
    if (forces !== undefined && 'problem' in forces && forceProblem === null) {
      forceProblem = forces.problem
    }

    const counts = memberIssueCounts(issues, id)
    let status = '—'
    let statusTitle = '数据源未提供校验问题（documentIssues），无法判断构件状态。'
    if (counts !== undefined) {
      if (counts.error > 0) {
        status = `错误 ${counts.error}`
        statusTitle = `${counts.error} 条 error 级校验问题（筛选出 code 以 member- 开头、subject 为本构件的问题）`
      } else if (counts.warning > 0) {
        status = `提示 ${counts.warning}`
        statusTitle = `${counts.warning} 条 warning 级校验问题`
      } else {
        status = 'OK'
        statusTitle = '没有针对本构件的校验问题'
      }
    }

    const length = memberLength(member)
    // 空值不是"零"：单元格给 `—` 的同时在 `title` 里写清"为什么没有数"，
    // 悬停即可看到原因（表格上方的 note 只写第一条原因，行级的差异靠 title）。
    const forceEmptyReason = !useForces
      ? '尚未求解（或结果已过期）；点「求解」（F5）后出现内力。'
      : forces !== undefined && 'problem' in forces
        ? forces.problem
        : '端力表里没有该构件的杆单元端力（求解器未导出，或构件是板/墙）。'
    const forceCell = (component) => {
      const value = forces !== undefined && component.key in forces ? forces[component.key] : undefined
      if (value === undefined) {
        return { text: '—', numeric: true, title: forceEmptyReason }
      }
      return {
        text: component.unit === 'moment' ? toDisplayMoment(value) : toDisplayForce(value),
        numeric: true,
      }
    }

    return {
      id: id ?? 0,
      kind: 'member',
      selected: selectedId !== undefined && id === selectedId,
      cells: [
        { text: id === undefined ? '#' : `#${String(id)}` },
        { text: labelFor(MEMBER_KIND_LABELS, member?.kind) },
        { text: sectionLabel(document, member) },
        { text: materialLabel(document, member) },
        { text: betaText(member), numeric: true },
        {
          text: length === undefined ? '—' : toDisplayMemberLength(length),
          numeric: true,
        },
        ...FORCE_COMPONENTS.map(forceCell),
        { text: status, title: statusTitle },
      ],
    }
  })

  const notes = []
  if (filter.problem !== null) notes.push(filter.problem)
  if (members.length > 0) {
    if (!useForces) {
      notes.push('内力列显示 —：尚未求解（或结果已过期）。点「求解」（F5）后出现。')
    } else if (forceProblem !== null) {
      notes.push(forceProblem)
    } else {
      if (caseResults.length > 1) {
        notes.push(
          `内力为 ${caseResults.length} 个工况端力的绝对值包络（各单元两端取最大），不按组合系数叠加。`,
        )
      }
      // 六列同时给出来之后，用户必须知道"哪一列才是这根构件的弯曲"。
      // 局部轴随构件方向变：同一个下标在梁和柱上不是同一个方向。
      notes.push(
        '内力按单元局部轴给出；竖弯梁的弯矩通常在 M_y，桁架式构件在 M_z' +
          '（局部轴随构件方向变，柱与梁的同一分量指向可能相反）。',
      )
      const hasBeta = members.some((member) => {
        const beta = finiteNumber(member?.beta)
        return beta !== undefined && beta !== 0
      })
      if (hasBeta) {
        notes.push('本模型有 β≠0 的构件：其 M_y / M_z 随截面转角 β 转，仍是同一局部轴口径。')
      }
    }
    if (issues === undefined) {
      notes.push('状态列显示 —：数据源未提供校验问题（documentIssues），没有清单不等于"没有问题"。')
    }
  }

  return {
    columns,
    rows,
    note: notes.join(' '),
    empty:
      members.length === 0
        ? filter.activeIds !== null
          ? {
              title: '当前阶段没有活动构件',
              hint: '切回「一次成型（全部构件）」，或在阶段里加入构件后再看。',
            }
          : {
              title: '文档里没有构件',
              hint: '在画布中创建构件后，这里会出现每一根构件的参数与内力。',
            }
        : undefined,
  }
}

/** 结果里的全部工况结果（按求解器给的顺序；畸形条目跳过）。 */
function caseResultsOf(run) {
  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') return []
  const results = []
  for (const value of Object.values(cases)) {
    if (value !== null && typeof value === 'object') results.push(value)
  }
  return results
}

/**
 * 一根构件跨工况的内力包络（绝对值最大）。
 *
 * 只做"各工况取大"，**不做组合系数叠加**：结果里的每个工况是各自独立的求解，
 * 界面上没有"当前组合"这回事，按系数相加会让用户把包络误读成设计内力。
 *
 * @returns {{ N: number, Vy: number, Vz: number, T: number, My: number, Mz: number }
 *   | { problem: string } | undefined}
 */
export function summarizeMemberForcesAcrossCases(caseResults, memberToElements, memberId) {
  let merged
  let problem = null
  for (const caseResult of asArray(caseResults)) {
    const summary = summarizeMemberForces(caseResult?.localEndForces, memberToElements, memberId)
    if (summary === undefined) continue
    if ('problem' in summary) {
      problem ??= summary.problem
      continue
    }
    if (merged === undefined) merged = {}
    for (const component of FORCE_COMPONENTS) {
      merged[component.key] = Math.max(merged[component.key] ?? 0, summary[component.key])
    }
  }
  if (merged !== undefined) return merged
  return problem === null ? undefined : { problem }
}

/** 最大弯矩及其位置（单元）；没有端力表时返回 `undefined`。 */
export function maxBendingMoment(localEndForces) {
  const table = readEndForceTable(localEndForces)
  if (table === undefined || 'problem' in table) return undefined
  let best
  for (const segment of table.segments) {
    if (segment.values.length !== 12) continue
    if (segment.basis !== undefined && segment.basis !== 'local') continue
    if (segment.type !== undefined && segment.type !== 'frame3d') continue
    for (const position of [4, 5, 10, 11]) {
      const value = segment.values[position]
      const magnitude = Math.abs(value)
      if (best === undefined || magnitude > best.magnitude) {
        best = { magnitude, value, elementId: segment.elementId, componentIndex: position }
      }
    }
  }
  return best
}

/**
 * 纯函数：视图状态 → 结果表。
 *
 * 位置给出"求解结果里的结点序号"（`componentIndex / dofs + 1`）。这不是模型树
 * 的结点编号——两者都叫"结点"，但来源不同；表头注释会写明，避免用户拿两处编号
 * 互相引用。
 */
export function buildResultTable(view) {
  const columns = [
    { key: 'case', label: '工况' },
    { key: 'maxDisplacement', label: '最大位移', numeric: true },
    { key: 'displacementAt', label: '位置' },
    { key: 'maxMoment', label: '最大弯矩', numeric: true },
    { key: 'momentAt', label: '位置' },
    { key: 'reaction', label: '支座反力', numeric: true },
  ]

  const run = view?.run
  const stale = view?.stale === true

  if (stale) {
    return {
      columns,
      rows: [],
      note: '',
      empty: {
        title: '结果已过期',
        hint: '当前文档已变更，旧结果与它绑定的输入哈希不再一致；界面不显示旧数值，请重新计算。',
      },
    }
  }
  if (run === undefined) {
    return {
      columns,
      rows: [],
      note: '',
      empty: {
        title: '尚未求解',
        hint: '点「求解」（F5）后，这里按工况列出最大位移、位置、最大弯矩与支座反力。',
      },
    }
  }

  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return {
      columns,
      rows: [],
      note: '',
      empty: {
        title: '结果数据不完整',
        hint: '求解器没有返回 cases；没有可显示的数字，请重新运行分析。',
      },
    }
  }

  const dofs = run.dofs
  const rows = Object.entries(cases).map(([name, caseResult]) => {
    const displacement = splitMaxAbsComponent(caseResult?.displacements, dofs, '位移')
    const reaction = splitMaxAbsComponent(caseResult?.reactions, dofs, '反力')
    const moment = maxBendingMoment(caseResult?.localEndForces)

    const displacementValue =
      displacement.translation === undefined ? '—' : toDisplayLength(displacement.translation.value)
    const displacementAt =
      displacement.translation === undefined
        ? '—'
        : Number.isInteger(dofs) && dofs > 0
          ? `结点 ${Math.floor(displacement.translation.componentIndex / dofs) + 1}`
          : '—'
    const reactionValue =
      reaction.translation === undefined ? '—' : toDisplayForce(reaction.translation.value)

    return {
      id: name,
      kind: 'result',
      selected: false,
      cells: [
        { text: name },
        { text: displacementValue, numeric: true },
        { text: displacementAt },
        { text: moment === undefined ? '—' : toDisplayMoment(moment.value), numeric: true },
        { text: moment === undefined ? '—' : `单元 #${String(moment.elementId)}` },
        { text: reactionValue, numeric: true },
      ],
    }
  })

  const notes = []
  if (rows.length === 0) {
    notes.push('求解器没有返回任何工况结果；不能据此认为"没有位移/反力"。')
  }
  if (typeof run.caseName === 'string') {
    notes.push(`本次只求解工况「${run.caseName}」；其余工况与组合未包含在这份结果里。`)
  }
  if (rows.length > 0 && rows.every((row) => row.cells[3].text === '—')) {
    notes.push('最大弯矩显示 —：结果没有逐单元端力（localEndForces），或端力表形状无法识别。')
  }
  notes.push('位置按求解结果中的结点序号（不是模型树编号）；最大弯矩位置为单元号。')

  return {
    columns,
    rows,
    note: notes.join(' '),
    empty:
      rows.length === 0
        ? {
            title: '求解器没有返回工况结果',
            hint: '不能据此认为"没有位移/反力"；请检查荷载工况后重新计算。',
          }
        : undefined,
  }
}

/** issue 的 code 前缀 → 可选择的实体类型（前缀是实体归属的唯一线索）。 */
const ISSUE_OWNER_PREFIXES = [
  ['member-', 'member'],
  ['section-', 'section'],
  ['material-', 'material'],
  ['group-', 'group'],
]

/** 按问题 code 的前缀与 subject 推断可选择的实体；推断不出时返回 `undefined`。 */
export function issueTarget(issue) {
  const code = typeof issue?.code === 'string' ? issue.code : ''
  const subject = finiteNumber(issue?.subject)
  if (subject === undefined) return undefined
  for (const [prefix, kind] of ISSUE_OWNER_PREFIXES) {
    if (code.startsWith(prefix)) return { kind, id: subject }
  }
  return undefined
}

/** 纯函数：视图状态 → 校验问题表。 */
export function buildIssueTable(view) {
  const columns = [
    { key: 'severity', label: '级别' },
    { key: 'code', label: '代码' },
    { key: 'message', label: '说明' },
    { key: 'subject', label: '对象' },
  ]

  const document = view?.document
  if (document === null || document === undefined) {
    return {
      columns,
      rows: [],
      note: '',
      empty: {
        title: '尚未打开项目文档',
        hint: '打开文档后，这里列出 `/api/struct/state` 的 issues（code / severity / message）。',
      },
    }
  }

  const issues = view?.documentIssues
  if (issues === undefined) {
    return {
      columns,
      rows: [],
      note: '',
      empty: {
        title: '无法读取校验问题',
        hint:
          '当前数据源没有提供 `/api/struct/state` 的 issues 清单。没有清单不等于"没有问题"；' +
          '若刚打开的是坏文档，请先看状态栏与求解禁令（analysisBlocked）。',
      },
    }
  }

  const rows = issues.map((issue, index) => {
    const severity = issue?.severity === 'error' ? 'error' : 'warning'
    const target = issueTarget(issue)
    let subjectText = '—'
    if (finiteNumber(issue?.subject) !== undefined) {
      subjectText = `${String(issue.subject)}`
      if (target !== undefined) subjectText = `${target.kind} #${String(target.id)}`
    } else if (typeof issue?.subject === 'string' && issue.subject.length > 0) {
      subjectText = issue.subject
    }
    return {
      id: index,
      kind: 'issue',
      selected: false,
      severity,
      selection: target,
      cells: [
        {
          text: labelFor(SEVERITY_LABELS, severity),
          title: severity === 'error' ? 'error：会阻止求解/校验' : 'warning：降级提示，不阻止打开',
        },
        { text: typeof issue?.code === 'string' ? issue.code : '（未给出 code）' },
        { text: typeof issue?.message === 'string' ? issue.message : '（未给出 message）' },
        { text: subjectText },
      ],
    }
  })

  const errorCount = rows.filter((row) => row.severity === 'error').length
  const warningCount = rows.length - errorCount

  return {
    columns,
    rows,
    note:
      rows.length === 0
        ? ''
        : `共 ${errorCount} 条错误、${warningCount} 条警告` +
          '（点击带可关联对象的行会选中它；error 红色、warning 黄色）。',
    empty:
      rows.length === 0
        ? {
            title: '没有校验问题',
            hint: '当前文档的校验清单为空。注意：这不代表"可以分析"——可算性看打开时的判定，不看这份清单。',
          }
        : undefined,
  }
}

/** 事件 → 一句可读的说明。 */
export function describeEvent(event) {
  if (event?.event === 'struct/document-changed') {
    const count = finiteNumber(event.invalidatedCount)
    return count === undefined || count === 0 ? '文档已变更' : `文档已变更（${count} 项失效）`
  }
  if (event?.event === 'struct/result-changed') return '结果已更新'
  return typeof event?.event === 'string' ? event.event : '（未知事件）'
}

/** 时间戳 → `HH:MM:SS`（本地时区；无效时间显示 `—`）。 */
export function formatClock(at) {
  if (!isFiniteNumber(at)) return '—'
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 纯函数：视图状态 → 消息表（最近 50 条，新的在前）。 */
export function buildMessageTable(view) {
  const columns = [
    { key: 'time', label: '时间' },
    { key: 'event', label: '事件' },
    { key: 'description', label: '说明' },
  ]
  const events = asArray(view?.events)
  // 新的在前：id 从 1 开始按显示顺序编号（1 = 最新一条），只用于定位。
  const rows = [...events].reverse().map((event, index) => ({
    id: `${index + 1}`,
    kind: 'message',
    selected: false,
    cells: [
      { text: formatClock(event?.at), numeric: true },
      { text: typeof event?.event === 'string' ? event.event : '（未知事件）' },
      { text: describeEvent(event) },
    ],
  }))
  return {
    columns,
    rows,
    note:
      rows.length === 0
        ? ''
        : `最近 ${rows.length} 条（最多保留 50 条）。事件来自 /api/struct/events（SSE），只记录 struct/* 两条。`,
    empty:
      rows.length === 0
        ? {
            title: '还没有收到结构事件',
            hint:
              '文档与结果变更经 `/api/struct/events`（SSE）推送后，会出现在这里（最多 50 条）。' +
              '若事件流不可用，请检查宿主的事件桥接。',
          }
        : undefined,
  }
}

/** 按标签构建当前表；未知标签回退到构件表。 */
export function buildTables(view, activeTab) {
  const table =
    activeTab === 'results'
      ? buildResultTable(view)
      : activeTab === 'issues'
        ? buildIssueTable(view)
        : activeTab === 'messages'
          ? buildMessageTable(view)
          : buildMemberTable(view)
  return table
}

/** 标签条上的计数（只有校验问题/消息有诊断价值，构件/结果不重复数字）。 */
function tabCounts(view) {
  const issues = view?.documentIssues
  return {
    issues: Array.isArray(issues) ? issues.length : undefined,
    messages: asArray(view?.events).length,
  }
}

function renderTabStrip(view, activeTab) {
  const counts = tabCounts(view)
  return h(
    'div',
    { class: 'bio-table-tabs', style: TABS_STYLE },
    ...TABLE_TABS.map((tab) => {
      const active = tab.id === activeTab
      // 计数只在有诊断价值的标签上给：构件/结果表的数量在表格里自己看得到，
      // 挂在标签上只会把标签条挤满。
      const count = tab.id === 'issues' ? counts.issues : tab.id === 'messages' ? counts.messages : undefined
      const showCount = tab.id === 'issues' ? count !== undefined : count !== undefined && count > 0
      return h(
        'div',
        {
          class: `bio-table-tab${active ? ' is-active' : ''}`,
          style:
            'padding:5px 11px;border:1px solid ' +
            (active ? '#26313d' : 'transparent') +
            ';border-bottom:none;border-radius:6px 6px 0 0;cursor:pointer;font-size:12px;' +
            'margin-bottom:' +
            (active ? '-1px' : '0') +
            ';background:' +
            (active ? '#10151c' : 'transparent') +
            ';color:' +
            (active ? '#d6e2ee' : '#7d8b9a'),
          dataset: { tab: tab.id },
          onClick: () => view?.ui?.setActiveTab?.(tab.id),
        },
        showCount ? `${tab.label} ${String(count)}` : tab.label,
      )
    }),
  )
}

function renderEmpty(empty) {
  return h(
    'div',
    { class: 'bio-table-empty', style: EMPTY_STYLE },
    h('p', { style: EMPTY_TITLE_STYLE }, empty.title),
    h('p', { style: 'margin:0' }, empty.hint),
  )
}

function renderTable(table, view) {
  const onRowClick = (row) => {
    if (row.kind === 'member') view?.onSelect?.({ kind: 'member', id: row.id })
    else if (row.kind === 'issue' && row.selection !== undefined) view?.onSelect?.(row.selection)
  }

  return h(
    'table',
    { class: 'bio-table' },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        ...table.columns.map((column) =>
          h(
            'th',
            {
              style: column.numeric === true ? 'text-align:right' : undefined,
            },
            column.label,
          ),
        ),
      ),
    ),
    h(
      'tbody',
      null,
      ...table.rows.map((row) =>
        h(
          'tr',
          {
            class: row.selected ? 'is-selected' : '',
            style:
              row.kind === 'issue'
                ? row.severity === 'error'
                  ? 'background:#2a1515'
                  : 'background:#241f12'
                : undefined,
            dataset: { rowKind: row.kind, rowId: String(row.id) },
            onClick: () => onRowClick(row),
          },
          ...row.cells.map((cell, cellIndex) => {
            const severityColor =
              row.kind === 'issue' && cellIndex === 0
                ? row.severity === 'error'
                  ? 'color:#ff6b6b'
                  : 'color:#ffb454'
                : ''
            return h(
              'td',
              {
                class: cell.numeric === true ? 'bio-num' : '',
                style: (cell.numeric === true ? 'text-align:right;' : '') + severityColor,
                title: cell.title,
              },
              cell.text,
            )
          }),
        ),
      ),
    ),
  )
}

/** 纯函数：视图状态 → 底栏表格面板 vnode。 */
export function renderTables(view) {
  const requested = view?.ui?.activeTab
  const activeTab = TABLE_TABS.some((tab) => tab.id === requested) ? requested : 'members'
  const table = buildTables(view, activeTab)

  return h(
    'section',
    { class: 'bio-bottom-tables', dataset: { tab: activeTab }, style: ROOT_STYLE },
    renderTabStrip(view, activeTab),
    table.note === undefined || table.note === '' ? null : h('p', { style: NOTE_STYLE }, table.note),
    h(
      'div',
      { class: 'bio-table-content', style: CONTENT_STYLE },
      table.empty !== undefined ? renderEmpty(table.empty) : renderTable(table, view),
    ),
  )
}

/** 面板自己的标签状态：切标签只重画这一个面板，不广播给别的面板。 */
function createTablesUi(repaint) {
  let activeTab = 'members'
  return {
    get activeTab() {
      return activeTab
    },
    setActiveTab(next) {
      if (!TABLE_TABS.some((tab) => tab.id === next)) return
      if (next === activeTab) return
      activeTab = next
      repaint()
    },
  }
}

/** 造一个绑定指定 store 的底栏表格面板（测试用）。 */
export function createTablesPanel(store) {
  return createPanel({
    id: 'struct-workbench.tables',
    title: '表格',
    slot: 'bottom',
    group: 'tables',
    order: 10,
    icon: '▦',
    padClass: 'bio-panel-plain',
    store,
    render: renderTables,
    createUi: createTablesUi,
  })
}

/** 客户端插件注册的底栏表格面板。 */
export const tablesPanel = createTablesPanel(defaultStore)
