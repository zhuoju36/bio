/**
 * 底栏表格面板：构件表 / 结果表 / 校验问题 / 消息（四个标签，面板内自己的 tab strip）。
 *
 * ## 10 万行只渲染几十行（B4）
 *
 * 行 DOM 由 `virtual-list.js` 管理：底栏四个标签都走虚拟列表，`<tbody>` 里只有
 * `可见行 + 2×overscan` 个 `<tr>`，上下各一个占位 `<tr>` 撑出滚动条。
 * 数据侧同样按需：`buildMemberTable(view, range)` 返回
 * `{ rowCount, rowAt(index), cellAt(index) }`，只为可见行构造 cells；
 * `rows` 保留为带数组语义的惰性视图，兼容老调用方（例如 `examples` 里的
 * `rows.find(...)`）——但不要对它 `JSON.stringify`/展开，那会把 10 万行物化。
 *
 * 两个非显然的取舍：
 *
 * - 表头 sticky 与列宽仍是原生表格行为；列宽用 `<colgroup>` 固定，否则原生
 *   自动布局会按"当前可见行"反复重算列宽，滚动时列宽来回跳。
 * - 端力表每个工况只解析一次（`createForceResolver`），逐行查表。旧实现每行
 *   重解析整张表，10 万单元 × 可见 50 行时比 DOM 还慢。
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

import { t } from './i18n.js'

import { createLazyArray } from './lazy-array.js'
import { createPanel } from './panel.js'
import {
  LOAD_CASE_KIND_LABELS,
  LOAD_DIRECTION_LABELS,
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
  toDisplayLineLoad,
  toDisplayMemberLength,
  toDisplayMoment,
  toDisplaySurfaceLoad,
} from './units.js'
import { h } from './vdom.js'
import { createVirtualList } from './virtual-list.js'

// 表格与模型树用同一份截面/材料短标签（见 labels.js），这里再导出一次便于测试。
export { sectionLabel, materialLabel }

/** 五个标签；顺序即设计稿里的顺序。 */
export const TABLE_TABS = [
  { id: 'members', label: t('workbench.members') },
  { id: 'results', label: t('workbench.results-table') },
  { id: 'loads', label: t('workbench.loads') },
  { id: 'issues', label: t('workbench.checks') },
  { id: 'messages', label: t('workbench.messages') },
]

/** 底栏表格面板 id（`bio-plugin-struct` 的命令要能切到它）。 */
export const TABLES_PANEL_ID = 'struct-workbench.tables'

/**
 * 「结果表」标签 id：与 `bio-plugin-struct` 的 `struct.result.table` 命令共享。
 *
 * 为什么用窗口事件而不是 import：命令在 `bio-plugin-struct`，表在
 * `bio-plugin-struct-workbench`；两个客户端插件互不依赖（换 profile 时可能
 * 只装其中一个）。窗口事件是该仓库已有的跨包通道（见 `bio:document-replaced`）。
 *
 * **契约**：命令侧派发 `CustomEvent(SHOW_TABLE_TAB_EVENT, { detail: { tab } })`；
 * 本模块的监听器只有在真的切到该标签后，才把 `detail.handled` 置为 `true`。
 * 没监听器 / 面板没挂载时命令侧必须提示"请在底栏点结果表"，不能假装切了。
 */
export const SHOW_TABLE_TAB_EVENT = 'bio:struct-show-table-tab'
export const RESULT_TABLE_TAB = 'results'

/**
 * 已挂载的表格面板界面状态（正常只有一个；测试会各建一个）。
 *
 * `showTablesTab` 是模块级入口（没有实例可传），所以实例在这里登记；面板
 * 卸载时移除。用 Set 而不是单变量：多个宿主/测试同页并存时互不覆盖。
 */
const mountedTablesUis = new Set()

/** 面板挂载前收到的切标签请求；挂载时补上，避免"点了但没反应"。 */
let pendingTableTab = null

/**
 * 切到底栏表格的某个标签（`struct.result.table` 命令的落点）。
 *
 * @param {object} api 客户端插件 facade（`shell.openPanel` 可选；有就顺带展开底栏）
 * @param {'members'|'results'|'loads'|'issues'|'messages'} tabId
 * @returns {boolean} 是否真的切了（没有挂载的面板时返回 false，**不假装**）
 */
export function showTablesTab(api, tabId) {
  if (!TABLE_TABS.some((tab) => tab.id === tabId)) return false
  // 先记请求再打开面板：`shell.openPanel` 在底栏会 **卸载并重挂** 面板（`activate`），
  // 新实例的初始标签从 pending 读取——先调用 setActiveTab 会被重挂冲掉。
  pendingTableTab = tabId
  try {
    api?.shell?.openPanel?.(TABLES_PANEL_ID)
  } catch (error) {
    // 面板不存在（profile 没装工作台）不该让命令崩掉；下面还有挂载状态可判。
    console.warn('[bio-workbench-client] 打开底栏表格面板失败', error)
  }
  if (mountedTablesUis.size === 0) {
    // 还没挂载（刚启动 / 底栏从未打开）：请求已记下，挂载时直接落在该标签。
    return false
  }
  let switched = false
  for (const ui of mountedTablesUis) {
    if (ui.setActiveTab(tabId) === true) switched = true
  }
  if (switched) pendingTableTab = null
  return switched
}

/**
 * 取出并清空"挂载前收到的切标签请求"（`createTablesUi` 初始化时调用）。
 *
 * @returns {string | null}
 */
function takePendingTableTab() {
  const tab = pendingTableTab
  pendingTableTab = null
  return tab
}

const SEVERITY_LABELS = { error: t('workbench.error'), warning: t('workbench.warning') }

/**
 * 表格虚拟化参数。
 *
 * 行高与 `.bio-table th/td` 的 26px 对齐；overscan 上下各 6 行（≈150px），
 * 快速滚动时不会先看到空白再补行。
 */
export const TABLE_ROW_HEIGHT = 26
export const TABLE_OVERSCAN = 6

/** 单元格滚出列宽时截断（固定列宽下防止文字互相压住；完整文本在 title 里）。 */
const CELL_CLIP_STYLE = 'overflow:hidden;text-overflow:ellipsis'

/** 兜底视口高度：Node 替身没有布局；真实面板由 flex 给出确定高度。 */
const TABLE_FALLBACK_VIEWPORT = 320

/** 表格容器：底栏高度固定，表格自己滚（表头 sticky 才有意义）。 */
const ROOT_STYLE = 'display:flex;flex-direction:column;height:100%;min-height:0;flex:1 1 auto'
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
        t('workbench.internal-force-columns-show'),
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
 * 预解析端力表：每个工况只建一次 `Map<elementId, segment>`。
 *
 * 旧的逐行汇总是"每一行重新读整张端力表 + 建一次 Map"：
 * 10 万单元 × 可见 50 行 = 每帧几百万次 Map 写入，比 DOM 还慢。
 * 这里把读表提到**构建表格模型时一次**，逐行只做 O(本构件单元数) 的查表。
 */
function createForceResolver(view) {
  const run = view?.run
  const stale = view?.stale === true
  const useForces = run !== undefined && !stale
  const memberToElements = view?.memberToElements

  /** @type {Array<Map<number, { elementId: number, values: readonly number[], basis?: string, type?: string }>>} */
  const caseSegments = []
  let parseProblem = null
  if (useForces) {
    for (const caseResult of caseResultsOf(run)) {
      const table = readEndForceTable(caseResult?.localEndForces)
      if (table === undefined) continue
      if ('problem' in table) {
        parseProblem ??= table.problem
        continue
      }
      const segments = new Map()
      for (const segment of table.segments) segments.set(segment.elementId, segment)
      caseSegments.push(segments)
    }
  }

  const mappingProblem = () => {
    if (!useForces) return undefined
    if (memberToElements === undefined || memberToElements === null) {
      return '数据源未提供构件→单元映射（memberToElements），无法把单元端力归到构件；内力列显示 —。'
    }
    if (!(memberToElements instanceof Map)) {
      return '构件→单元映射（memberToElements）形状无法识别（需要 Map）；内力列显示 —。'
    }
    return undefined
  }

  /**
   * 一根构件的内力包络（各工况、各单元、两端绝对值最大）。
   * 与导出的 `summarizeMemberForcesAcrossCases` 同口径，只是复用预解析结果。
   */
  const resolve = (memberId) => {
    if (!useForces) return undefined
    const wanted = finiteNumber(memberId)
    if (wanted === undefined) return undefined
    const problem = mappingProblem()
    if (problem !== undefined) return { problem }
    const elements = memberToElements.get(wanted)
    if (elements === undefined || !Array.isArray(elements) || elements.length === 0) {
      return {
        problem: '结果里没有该构件的单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
      }
    }
    if (caseSegments.length === 0) {
      return {
        problem:
          parseProblem ?? '结果没有逐单元端力（localEndForces）；内力列显示 —。',
      }
    }
    const envelope = {}
    for (const component of FORCE_COMPONENTS) envelope[component.key] = 0
    let found = 0
    for (const segments of caseSegments) {
      for (const elementId of elements) {
        const segment = segments.get(elementId)
        if (segment === undefined || segment.values.length !== 12) continue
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
    }
    if (found === 0) {
      return {
        problem: '结果里没有该构件的杆单元端力（求解器未导出，或构件是板/墙）；内力列显示 —。',
      }
    }
    return envelope
  }

  /** 表格上方"为什么内力是 —"的全局说明（不随可见行变化）。 */
  const noteProblem = () => {
    if (!useForces) {
      return '内力列显示 —：尚未求解（或结果已过期）。点「求解」（F5）后出现。'
    }
    const problem = mappingProblem()
    if (problem !== undefined) return problem
    if (caseSegments.length === 0) {
      return parseProblem ?? '结果没有逐单元端力（localEndForces）；内力列显示 —。'
    }
    return null
  }

  return { useForces, resolve, noteProblem, caseCount: caseSegments.length }
}

/**
 * 校验问题按构件 id 预聚合：逐行扫描 10 万条问题会拖慢滚动。
 * `undefined` = 数据源没提供清单（与"空清单"是两件事）。
 */
function createMemberIssueIndex(issues) {
  if (issues === undefined) return undefined
  const counts = new Map()
  for (const issue of asArray(issues)) {
    const code = typeof issue?.code === 'string' ? issue.code : ''
    if (!code.startsWith('member-')) continue
    const subject = finiteNumber(issue?.subject)
    if (subject === undefined) continue
    const entry = counts.get(subject) ?? { error: 0, warning: 0 }
    if (issue?.severity === 'error') entry.error += 1
    else if (issue?.severity === 'warning') entry.warning += 1
    counts.set(subject, entry)
  }
  return counts
}

/**
 * 按 index 取行的访问器：`rowCount` + `rowAt(index)` + `cellAt(index)`。
 *
 * `range` 只做**预取**：把即将可见的行先算好，滚动时直接命中；
 * 传了也不改变"其余行按需计算"的性质。
 */
function createRowAccessor(rowCount, buildRow, range) {
  const cache = new Map()
  const rowAt = (index) => {
    const at = Number(index)
    if (!Number.isInteger(at) || at < 0 || at >= rowCount) return undefined
    if (cache.has(at)) return cache.get(at)
    return buildRow(at)
  }
  if (range !== null && typeof range === 'object') {
    const rawStart = Number(range.start)
    const rawEnd = Number(range.end)
    const start = Number.isFinite(rawStart) ? Math.max(0, Math.trunc(rawStart)) : 0
    const end = Number.isFinite(rawEnd) ? Math.min(rowCount, Math.trunc(rawEnd)) : 0
    for (let index = start; index < end; index += 1) {
      cache.set(index, buildRow(index))
    }
  }
  return rowAt
}

/** 统一的表格模型形状：rowCount + rowAt + cellAt + 兼容旧调用方的惰性 rows。 */
function tableModel(columns, rowCount, buildRow, range, extra) {
  const rowAt = createRowAccessor(rowCount, buildRow, range)
  return {
    columns,
    rowCount,
    rowAt,
    cellAt: (index) => rowAt(index)?.cells,
    rows: createLazyArray(rowCount, rowAt),
    ...extra,
  }
}

/** 空表模型：不给 rows 物化任何东西，调用方读 `rowCount === 0`。 */
function emptyTableModel(columns, empty, note = '') {
  return {
    columns,
    rowCount: 0,
    rowAt: () => undefined,
    cellAt: () => undefined,
    rows: createLazyArray(0, () => undefined),
    note,
    empty,
  }
}

/**
 * 纯函数：视图状态 → 构件表（按需构造行）。
 *
 * 这是 10 万构件能滚动的关键：**不为 10 万行预先生成 10 万个 cell 对象**。
 * 只保留：
 *
 * - `rowCount`：过滤后的构件数（一次 O(n) 过滤，不复制无阶段时的成员数组）；
 * - `rowAt(index)` / `cellAt(index)`：虚拟列表问哪一行才算哪一行；
 * - `rows`：带数组语义的惰性视图，老调用方（`rows.find(...)`、`rows.map(...)`）
 *   仍然可用，但只有真的遍历时才逐行构造。
 *
 * @param {object} view 工作台视图状态
 * @param {{start:number,end:number}} [range] 可选：预取区间（虚拟列表上一次的可见窗口）
 */
export function buildMemberTable(view, range) {
  const document = view?.document
  const columns = [
    { key: 'id', label: t('workbench.id'), width: '6%' },
    { key: 'kind', label: t('workbench.type'), width: '6%' },
    { key: 'section', label: t('workbench.section'), width: '14%' },
    { key: 'material', label: t('workbench.material'), width: '9%' },
    { key: 'beta', label: 'β', numeric: true, width: '5%' },
    { key: 'length', label: 'L / m', numeric: true, width: '7%' },
    // 六类内力全给（见文件头）：单位写在表头，数字列右对齐。
    ...FORCE_COMPONENTS.map((component) => ({
      key: component.key,
      label: component.label,
      numeric: true,
      width: '7%',
    })),
    { key: 'status', label: t('workbench.status'), width: '11%' },
  ]

  if (document === null || document === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.no-project-document-open'),
      hint: '打开一份结构文档后，构件表会列出编号、类型、截面、材料、长度、内力与状态。',
    })
  }

  const filter = stageFilterOf(view)
  // 不分阶段时 filterMembersByStage 原样返回（不复制 10 万项数组）。
  const members = filterMembersByStage(asArray(document.members), filter.activeIds)
  const rowCount = members.length

  const selection = view?.selection
  const selectedId =
    selection?.kind === 'member' && finiteNumber(selection.id) !== undefined
      ? selection.id
      : undefined

  const forces = createForceResolver(view)
  const issueIndex = createMemberIssueIndex(view?.documentIssues)
  const issuesProvided = view?.documentIssues !== undefined

  const buildRow = (index) => {
    const member = members[index]
    const id = finiteNumber(member?.id)
    const force = forces.resolve(id)

    let counts
    if (id !== undefined && issueIndex !== undefined) {
      counts = issueIndex.get(id) ?? { error: 0, warning: 0 }
    }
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
    // 悬停即可看到原因（表格上方的 note 只写全局原因，行级差异靠 title）。
    const forceEmptyReason = !forces.useForces
      ? '尚未求解（或结果已过期）；点「求解」（F5）后出现内力。'
      : force !== undefined && 'problem' in force
        ? force.problem
        : '端力表里没有该构件的杆单元端力（求解器未导出，或构件是板/墙）。'
    const forceCell = (component) => {
      const value = force !== undefined && component.key in force ? force[component.key] : undefined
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
  }

  const notes = []
  // 多选规模：表格只高亮主选中一行（不要求多行高亮），但必须说明选了几根，
  // 否则"框选 12 根、表里只亮 1 行"会让人以为选择丢了。
  const selectedMemberCount = Array.isArray(view?.selectionSet?.members)
    ? view.selectionSet.members.length
    : 0
  const selectedNodeCount = Array.isArray(view?.selectionSet?.nodes)
    ? view.selectionSet.nodes.length
    : 0
  if (selectedMemberCount + selectedNodeCount > 1) {
    notes.push(
      `已选 ${selectedMemberCount} 根构件` +
        (selectedNodeCount > 0 ? ` / ${selectedNodeCount} 个节点` : '') +
        '：表格高亮主选中一行。',
    )
  }
  if (filter.problem !== null) notes.push(filter.problem)
  if (rowCount > 0) {
    const forceNote = forces.noteProblem()
    if (forceNote !== null) {
      notes.push(forceNote)
    } else {
      if (forces.caseCount > 1) {
        notes.push(
          `内力为 ${forces.caseCount} 个工况端力的绝对值包络（各单元两端取最大），不按组合系数叠加。`,
        )
      }
      // 六列同时给出来之后，用户必须知道"哪一列才是这根构件的弯曲"。
      // 局部轴随构件方向变：同一个下标在梁和柱上不是同一个方向。
      notes.push(
        '内力按单元局部轴给出；竖弯梁的弯矩通常在 M_y，桁架式构件在 M_z' +
          '（局部轴随构件方向变，柱与梁的同一分量指向可能相反）。',
      )
      // 只扫字段、不造行对象：10 万项也只是 10 万次数字判断。
      let hasBeta = false
      for (const member of members) {
        const beta = finiteNumber(member?.beta)
        if (beta !== undefined && beta !== 0) {
          hasBeta = true
          break
        }
      }
      if (hasBeta) {
        notes.push('本模型有 β≠0 的构件：其 M_y / M_z 随截面转角 β 转，仍是同一局部轴口径。')
      }
    }
    if (!issuesProvided) {
      notes.push('状态列显示 —：数据源未提供校验问题（documentIssues），没有清单不等于"没有问题"。')
    }
  }

  return tableModel(columns, rowCount, buildRow, range, {
    note: notes.join(' '),
    // 键盘导航的起点：选中构件在过滤后列表里的下标（只比对 id，不构造行对象）。
    indexOfMember(memberId) {
      const wanted = finiteNumber(memberId)
      if (wanted === undefined) return -1
      return members.findIndex((member) => finiteNumber(member?.id) === wanted)
    },
    empty:
      rowCount === 0
        ? filter.activeIds !== null
          ? {
              title: '当前阶段没有活动构件',
              hint: '切回「一次成型（全部构件）」，或在阶段里加入构件后再看。',
            }
          : {
              title: t('workbench.no-members-in-the-document'),
              hint: '在画布中创建构件后，这里会出现每一根构件的参数与内力。',
            }
        : undefined,
  })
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
 * 纯函数：视图状态 → 结果表（按需构造行）。
 *
 * 位置给出"求解结果里的结点序号"（`componentIndex / dofs + 1`）。这不是模型树
 * 的节点编号——一个叫「节点」、一个叫「结点」，但来源不同；表头注释会写明，避免用户拿两处编号
 * 互相引用。
 */
export function buildResultTable(view, range) {
  const columns = [
    { key: 'case', label: t('workbench.case'), width: '14%' },
    { key: 'maxDisplacement', label: t('workbench.max-displacement'), numeric: true, width: '18%' },
    { key: 'displacementAt', label: t('workbench.location'), width: '16%' },
    { key: 'maxMoment', label: t('workbench.max-bending-moment'), numeric: true, width: '18%' },
    { key: 'momentAt', label: t('workbench.location'), width: '16%' },
    { key: 'reaction', label: t('workbench.support-reactions'), numeric: true, width: '18%' },
  ]

  const run = view?.run
  const stale = view?.stale === true

  if (stale) {
    return emptyTableModel(columns, {
      title: t('workbench.results-expired'),
      hint: '当前文档已变更，旧结果与它绑定的输入哈希不再一致；界面不显示旧数值，请重新计算。',
    })
  }
  if (run === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.not-solved'),
      hint: '点「求解」（F5）后，这里按工况列出最大位移、位置、最大弯矩与支座反力。',
    })
  }

  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return emptyTableModel(columns, {
      title: t('workbench.incomplete-result-data'),
      hint: '求解器没有返回 cases；没有可显示的数字，请重新运行分析。',
    })
  }

  const dofs = run.dofs
  const entries = Object.entries(cases)

  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    const [name, caseResult] = entry
    const displacement = splitMaxAbsComponent(caseResult?.displacements, dofs, t('workbench.displacement'))
    const reaction = splitMaxAbsComponent(caseResult?.reactions, dofs, t('workbench.reaction'))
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
  }

  const rowCount = entries.length
  const notes = []
  if (rowCount === 0) {
    notes.push('求解器没有返回任何工况结果；不能据此认为"没有位移/反力"。')
  }
  if (typeof run.caseName === 'string') {
    notes.push(`本次只求解工况「${run.caseName}」；其余工况与组合未包含在这份结果里。`)
  }
  if (rowCount > 0) {
    let allMomentsMissing = true
    for (let index = 0; index < rowCount; index += 1) {
      const cells = buildRow(index)?.cells
      if (cells !== undefined && cells[3].text !== '—') {
        allMomentsMissing = false
        break
      }
    }
    if (allMomentsMissing) {
      notes.push('最大弯矩显示 —：结果没有逐单元端力（localEndForces），或端力表形状无法识别。')
    }
  }
  notes.push('位置按求解结果中的结点序号（不是模型树编号）；最大弯矩位置为单元号。')

  return tableModel(columns, rowCount, buildRow, range, {
    note: notes.join(' '),
    empty:
      rowCount === 0
        ? {
            title: '求解器没有返回工况结果',
            hint: '不能据此认为"没有位移/反力"；请检查荷载工况后重新计算。',
          }
        : undefined,
  })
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

/** 纯函数：视图状态 → 校验问题表（按需构造行）。 */
export function buildIssueTable(view, range) {
  const columns = [
    { key: 'severity', label: t('workbench.severity'), width: '8%' },
    { key: 'code', label: t('workbench.code'), width: '24%' },
    { key: 'message', label: t('workbench.description'), width: '48%' },
    { key: 'subject', label: t('workbench.object'), width: '20%' },
  ]

  const document = view?.document
  if (document === null || document === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.no-project-document-open'),
      hint: '打开文档后，这里列出 `/api/struct/state` 的 issues（code / severity / message）。',
    })
  }

  const issues = view?.documentIssues
  if (issues === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.cannot-read-check-issues'),
      hint:
        '当前数据源没有提供 `/api/struct/state` 的 issues 清单。没有清单不等于"没有问题"；' +
        '若刚打开的是坏文档，请先看状态栏与求解禁令（analysisBlocked）。',
    })
  }

  const rowCount = issues.length
  let errorCount = 0
  for (const issue of issues) {
    if (issue?.severity === 'error') errorCount += 1
  }

  const buildRow = (index) => {
    const issue = issues[index]
    if (issue === undefined) return undefined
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
  }

  const warningCount = rowCount - errorCount
  return tableModel(columns, rowCount, buildRow, range, {
    note:
      rowCount === 0
        ? ''
        : `共 ${errorCount} 条错误、${warningCount} 条警告` +
          '（点击带可关联对象的行会选中它；error 红色、warning 黄色）。',
    empty:
      rowCount === 0
        ? {
            title: t('workbench.no-check-issues'),
            hint: '当前文档的校验清单为空。注意：这不代表"可以分析"——可算性看打开时的判定，不看这份清单。',
          }
        : undefined,
  })
}

/** 事件 → 一句可读的说明。 */
export function describeEvent(event) {
  if (event?.event === 'struct/document-changed') {
    const count = finiteNumber(event.invalidatedCount)
    return count === undefined || count === 0 ? '文档已变更' : `文档已变更（${count} 项失效）`
  }
  if (event?.event === 'struct/result-changed') return t('workbench.results-updated')
  return typeof event?.event === 'string' ? event.event : t('workbench.unknown-event')
}

/** 时间戳 → `HH:MM:SS`（本地时区；无效时间显示 `—`）。 */
export function formatClock(at) {
  if (!isFiniteNumber(at)) return '—'
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 纯函数：视图状态 → 消息表（最近 50 条，新的在前；按需构造行）。 */
export function buildMessageTable(view, range) {
  const columns = [
    { key: 'time', label: t('workbench.time'), width: '12%' },
    { key: 'event', label: t('workbench.event'), width: '30%' },
    { key: 'description', label: t('workbench.description'), width: '58%' },
  ]
  const events = asArray(view?.events)
  // 新的在前：id 从 1 开始按显示顺序编号（1 = 最新一条），只用于定位。
  const ordered = [...events].reverse()
  const rowCount = ordered.length

  const buildRow = (index) => {
    const event = ordered[index]
    if (event === undefined) return undefined
    return {
      id: `${index + 1}`,
      kind: 'message',
      selected: false,
      cells: [
        { text: formatClock(event?.at), numeric: true },
        { text: typeof event?.event === 'string' ? event.event : t('workbench.unknown-event') },
        { text: describeEvent(event) },
      ],
    }
  }

  return tableModel(columns, rowCount, buildRow, range, {
    note:
      rowCount === 0
        ? ''
        : `最近 ${rowCount} 条（最多保留 50 条）。事件来自 /api/struct/events（SSE），只记录 struct/* 两条。`,
    empty:
      rowCount === 0
        ? {
            title: '还没有收到结构事件',
            hint:
              '文档与结果变更经 `/api/struct/events`（SSE）推送后，会出现在这里（最多 50 条）。' +
              '若事件流不可用，请检查宿主的事件桥接。',
          }
        : undefined,
  })
}

/** 一条荷载在表格里的三列文本：类型 / 分量 / 数值。 */
function loadCells(load) {
  if (load === null || typeof load !== 'object') {
    return { type: t('workbench.empty-load-entries'), component: '—', value: '—' }
  }
  if (load.kind === 'nodal') {
    const components = load.components ?? {}
    const key = ['fx', 'fy', 'fz', 'mx', 'my', 'mz'].find(
      (candidate) => finiteNumber(components[candidate]) !== undefined,
    )
    const value = key === undefined ? undefined : components[key]
    return {
      type: '结点荷载',
      component: key ?? '—',
      value:
        value === undefined
          ? '—'
          : key.startsWith('m')
            ? toDisplayMoment(value)
            : toDisplayForce(value),
    }
  }
  if (load.kind === 'line') {
    return {
      type: t('workbench.line-load'),
      component: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      value: toDisplayLineLoad(load.q),
    }
  }
  if (load.kind === 'surface') {
    return {
      type: t('workbench.area-load'),
      component: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      value: toDisplaySurfaceLoad(load.q),
    }
  }
  if (load.kind === 'temperature') {
    return {
      type: t('workbench.temperature-load'),
      component: 'dtUniform',
      value: `${formatNumber(load.dtUniform)} K`,
    }
  }
  return { type: `未知类型「${String(load.kind)}」`, component: '—', value: '—' }
}

/** 局部数值格式：温度荷载的 K 值不在 units.js 的工程量纲里，这里只做紧凑显示。 */
function formatNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(Number(value.toPrecision(6)))
    : '—'
}

/**
 * 纯函数：视图状态 → **荷载表**（只读 + 删除按钮，编辑走右栏对话框）。
 *
 * 列出**所有样式下的所有荷载**（样式 / 目标 / 类型 / 分量 / 数值 / 操作）。
 * 为什么要有这张表：右栏是"按样式分组"的阅读顺序，查"这根梁上到底有哪些荷载"
 * 要翻遍所有样式；底栏给一张平表，才能按目标构件扫一眼。
 *
 * 删除按钮是表里的唯一写操作。编辑不在这里做：一条荷载的字段（类型 / 方向 /
 * 数值）是成套的，表格里逐格改会绕过 `loadDraftErrors` 的跨字段校验
 * （例如面荷载只能落在板墙上），所以"编辑"统一走 `openLoadEditorDialog`。
 */
export function buildLoadTable(view, range) {
  const columns = [
    { key: 'pattern', label: t('workbench.pattern'), width: '18%' },
    { key: 'target', label: t('workbench.target'), width: '18%' },
    { key: 'type', label: t('workbench.type'), width: '10%' },
    { key: 'component', label: t('workbench.component'), width: '14%' },
    { key: 'value', label: t('workbench.value'), numeric: true, width: '18%' },
    { key: 'actions', label: t('workbench.actions'), width: '12%' },
  ]
  const document = view?.document
  if (document === null || document === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.no-project-document-open'),
      hint: '荷载表需要当前文档；打开工作区后这里会列出全部样式下的荷载。',
    })
  }

  /** 平表数据：样式顺序 → 样式内荷载顺序（与文档数组顺序一致）。 */
  const entries = []
  for (const pattern of asArray(document.patterns)) {
    const loads = asArray(pattern?.loads)
    loads.forEach((load, index) => {
      entries.push({ pattern, load, index })
    })
  }
  const rowCount = entries.length

  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    const pattern = entry.pattern
    const patternId = finiteNumber(pattern?.id)
    const load = entry.load
    const memberId = finiteNumber(load?.member)
    const member =
      memberId === undefined
        ? undefined
        : asArray(document.members).find((candidate) => candidate?.id === memberId)
    const cells = loadCells(load)
    // 荷载条目的选中态独立于构件选中（见 workbench store 的 loadSelection）：
    // 高亮"这一行"，删除命令才有确定的目标。
    const loadSelection = view?.loadSelection
    return {
      id: `${String(patternId ?? '?')}:${String(entry.index)}`,
      kind: 'load',
      selected:
        loadSelection?.kind === 'load' &&
        loadSelection.patternId === patternId &&
        loadSelection.loadIndex === entry.index,
      patternId,
      loadIndex: entry.index,
      memberId,
      cells: [
        {
          text: `${String(pattern?.name ?? '未命名样式')} #${String(patternId ?? '?')} · ${labelFor(
            LOAD_CASE_KIND_LABELS,
            pattern?.kind,
          )}`,
        },
        {
          text:
            member === undefined
              ? `构件 #${String(memberId ?? '?')}（不在文档中）`
              : `构件 #${String(memberId)} ${labelFor(MEMBER_KIND_LABELS, member.kind)}`,
        },
        { text: cells.type },
        { text: cells.component },
        { text: cells.value, numeric: true },
        {
          text: '',
          action: {
            label: t('workbench.delete'),
            title: '删除这条荷载（可撤销）',
            run: () =>
              view?.ui?.deleteLoad?.(
                patternId,
                entry.index,
                `${String(pattern?.name ?? '样式')} #${String(patternId ?? '?')} 的第 ${entry.index + 1} 条荷载`,
              ),
          },
        },
      ],
    }
  }

  return tableModel(columns, rowCount, buildRow, range, {
    note:
      rowCount === 0
        ? ''
        : `共 ${rowCount} 条荷载（${asArray(document.patterns).length} 个样式）。` +
          '删除可 Ctrl+Z 撤销；编辑请到右栏「分析」段点该条荷载的「编辑」。',
    empty:
      rowCount === 0
        ? {
            title: t('workbench.no-loads-yet'),
            hint:
              '在右栏「分析」段新建样式并施加荷载，或从功能区「荷载 → 施加荷载」开始；' +
              '轴网生成时勾「楼板 + 恒载」也会生成荷载。',
          }
        : undefined,
  })
}

/**
 * 按标签构建当前表；未知标签回退到构件表。
 *
 * `range` 是上一帧虚拟列表的可见窗口，用于预取（不改变按需构造的性质）。
 */
export function buildTables(view, activeTab, range) {
  return activeTab === 'results'
    ? buildResultTable(view, range)
    : activeTab === 'loads'
      ? buildLoadTable(view, range)
      : activeTab === 'issues'
        ? buildIssueTable(view, range)
        : activeTab === 'messages'
          ? buildMessageTable(view, range)
          : buildMemberTable(view, range)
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

/** 在元素子树里按标签名找第一个后代（DOM 替身没有 querySelector）。 */
function findFirstByTag(element, tagName) {
  if (element === null || element === undefined || element.nodeType !== 1) return undefined
  const wanted = String(tagName).toUpperCase()
  for (const child of element.childNodes ?? []) {
    if (child.nodeType !== 1) continue
    if (child.tagName === wanted) return child
    const found = findFirstByTag(child, wanted)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * 表头 + 空 tbody 的骨架。
 *
 * 行不在这里生成：`<tbody>` 交给虚拟列表填充，10 万行也只建
 * `可见行 + 2×overscan` 个 `<tr>`。列宽用 `<colgroup>` 固定——
 * 若让原生表格按"当前可见行的内容"自动布局，滚动时列宽会来回跳。
 */
function renderTableShell(table) {
  const columnCount = Math.max(1, table.columns.length)
  const defaultWidth = `${(100 / columnCount).toFixed(4)}%`
  return h(
    'table',
    { class: 'bio-table', style: 'table-layout:fixed' },
    h(
      'colgroup',
      null,
      ...table.columns.map((column) =>
        h('col', { style: `width:${typeof column.width === 'string' ? column.width : defaultWidth}` }),
      ),
    ),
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
    h('tbody', { class: 'bio-table-body', dataset: { role: 'table-body' } }),
  )
}

/** 行工厂：首次建 `<tr>`，之后收到 reuse 就改单元格内容并返回同一个节点。 */
function createRowFactory(ownerDocument, table, view) {
  const columnCount = table.columns.length

  const ensureCells = (row) => {
    let cells = row.children
    while (cells.length < columnCount) {
      row.append(ownerDocument.createElement('td'))
      cells = row.children
    }
    return cells
  }

  return (index, reuse) => {
    const model = table.rowAt(index)
    let row = reuse
    if (row === undefined) {
      row = ownerDocument.createElement('tr')
      // 事件只绑一次：回调按 data-index 现查当前行，复用节点时不会拿到旧行的闭包。
      row.addEventListener('click', () => {
        const at = Number(row.dataset.index)
        const target = table.rowAt(at)
        if (target === undefined) return
        if (target.kind === 'member') view?.onSelect?.({ kind: 'member', id: target.id })
        else if (target.kind === 'load') {
          // 点荷载行：**同时**记下这条荷载（供 Ribbon「删除荷载」）与它作用的
          // 构件（右栏属性/模型树跟过去）。两者不互相顶掉，见 store.loadSelection。
          if (Number.isInteger(target.memberId)) {
            view?.onSelect?.({ kind: 'member', id: target.memberId })
          }
          view?.onSelectLoad?.({
            kind: 'load',
            patternId: target.patternId,
            loadIndex: target.loadIndex,
          })
        } else if (target.kind === 'issue' && target.selection !== undefined) {
          view?.onSelect?.(target.selection)
        }
      })
    }
    const cells = ensureCells(row)
    row.className = model !== undefined && model.selected === true ? 'is-selected' : ''
    row.dataset.rowKind = model?.kind ?? 'unknown'
    row.dataset.rowId = String(model?.id ?? '')
    if (model?.kind === 'issue') {
      row.style.background = model.severity === 'error' ? '#2a1515' : '#241f12'
    } else {
      row.style.background = ''
    }
    for (let cellIndex = 0; cellIndex < columnCount; cellIndex += 1) {
      const cell = model?.cells[cellIndex] ?? { text: '' }
      const td = cells[cellIndex]
      const severityColor =
        model?.kind === 'issue' && cellIndex === 0
          ? model.severity === 'error'
            ? '#ff6b6b'
            : '#ffb454'
          : ''
      if (cell.action !== undefined) {
        // 操作列：按钮只建一次，点击时按**当前行**取 action（行是复用的，
        // 闭包里存旧行的 action 会把 A 行的删除按钮挂到 B 行上）。
        let actionButton = td.childNodes[0]
        if (actionButton === undefined || actionButton.nodeType !== 1) {
          actionButton = ownerDocument.createElement('button')
          actionButton.type = 'button'
          actionButton.className = 'bio-table-action'
          actionButton.style.cssText =
            'height:18px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
            'background:#121922;color:#ff9d9d;font-size:11px;cursor:pointer'
          actionButton.addEventListener('click', (event) => {
            event?.stopPropagation?.()
            const at = Number(row.dataset.index)
            const current = table.rowAt(at)
            const action = current?.cells[cellIndex]?.action
            action?.run?.()
          })
          td.replaceChildren(actionButton)
        }
        actionButton.textContent = cell.action.label
        actionButton.title = cell.action.title ?? cell.action.label
        td.className = ''
        td.title = ''
        td.style.overflow = 'visible'
        td.style.textOverflow = ''
        td.style.textAlign = ''
        td.style.color = ''
        continue
      }
      td.replaceChildren()
      td.textContent = cell.text
      td.className = cell.numeric === true ? 'bio-num' : ''
      td.title = cell.title ?? ''
      td.style.overflow = 'hidden'
      td.style.textOverflow = 'ellipsis'
      td.style.textAlign = cell.numeric === true ? 'right' : ''
      td.style.color = severityColor
    }
    return row
  }
}

/** 原生 `<tr>` 占位行：高度 = 未渲染行数 × 行高，撑出滚动条。 */
function createSpacerFactory(ownerDocument, columnCount) {
  return () => {
    const row = ownerDocument.createElement('tr')
    row.className = 'bio-table-spacer'
    const cell = ownerDocument.createElement('td')
    cell.setAttribute('colspan', String(columnCount))
    cell.style.cssText = 'padding:0;border:0;height:0'
    row.append(cell)
    return {
      element: row,
      setHeight(height) {
        const text = `${Math.max(0, height)}px`
        row.style.height = text
        cell.style.height = text
      },
    }
  }
}

/**
 * 键盘 ↑/↓ 的起点：优先取当前选中的构件在过滤后列表里的下标。
 * 没有选中/找不到时返回 -1（下一次 ↓ 从第 0 行开始）。
 */
function cursorOf(table, tab, view) {
  if (tab !== 'members') return -1
  const selection = view?.selection
  if (selection?.kind !== 'member') return -1
  if (typeof table.indexOfMember !== 'function') return -1
  return table.indexOfMember(selection.id)
}

/** 纯函数：视图状态 → 底栏表格面板 vnode。 */
export function renderTables(view) {
  const requested = view?.ui?.activeTab
  const activeTab = TABLE_TABS.some((tab) => tab.id === requested) ? requested : 'members'
  const range = view?.ui?.lastRange?.(activeTab)
  const table = buildTables(view, activeTab, range)

  return h(
    'section',
    { class: 'bio-bottom-tables', dataset: { tab: activeTab }, style: ROOT_STYLE },
    renderTabStrip(view, activeTab),
    table.note === undefined || table.note === '' ? null : h('p', { style: NOTE_STYLE }, table.note),
    h(
      'div',
      {
        class: 'bio-table-content',
        style: CONTENT_STYLE,
        ref: (element) => view?.ui?.mountTable?.(element, table, activeTab, view),
      },
      table.empty !== undefined ? renderEmpty(table.empty) : renderTableShell(table),
    ),
  )
}

/**
 * 面板自己的界面状态：标签、每个标签的滚动位置、上一帧可见区间、键盘游标。
 *
 * 这些都不进 store：切标签/滚动只重画这一个面板，不影响别的面板，也不持久化。
 */
function createTablesUi(repaint, store) {
  // 挂载前收到的切标签请求：面板第一次画出来时就落在请求的标签上
  // （否则"点结果表 → 面板刚挂载又回到构件表"）。
  const requested = takePendingTableTab()
  let activeTab = TABLE_TABS.some((tab) => tab.id === requested) ? requested : 'members'
  let currentList = null
  let currentCleanup = null
  const scrollTops = new Map()
  const ranges = new Map()
  const cursors = new Map()

  const destroyCurrent = () => {
    if (currentCleanup !== null) {
      try {
        currentCleanup()
      } catch (error) {
        console.error('[bio-workbench-client] 表格键盘监听解绑失败', error)
      }
      currentCleanup = null
    }
    if (currentList !== null) {
      try {
        currentList.destroy()
      } catch (error) {
        console.error('[bio-workbench-client] 表格虚拟列表销毁失败', error)
      }
      currentList = null
    }
  }

  const ui = {
    get activeTab() {
      return activeTab
    },
    /**
     * 切标签；返回是否接受了这次切换。
     *
     * 返回布尔是因为模块级入口 `showTablesTab` 要据此判断"真的切了"还是
     * "面板没挂载/标签非法"——命令侧不能用 try 成功就宣布成功。
     */
    setActiveTab(next) {
      if (!TABLE_TABS.some((tab) => tab.id === next)) return false
      if (next === activeTab) return true
      activeTab = next
      repaint()
      return true
    },
    /** 上一帧的可见区间：下一次构建时用来预取行（不是必须，但省一次按需计算）。 */
    lastRange(tab) {
      return ranges.get(tab)
    },
    /** 诊断/测试用：当前虚拟列表（切标签或重绘后会被替换）。 */
    get list() {
      return currentList
    },
    /**
     * 荷载表的删除按钮。
     *
     * 写文档只能走服务端 `edit()`（撤销栈 / 失效 / 事件都在那一侧），所以这里
     * 发 `POST /api/struct/loads`，成功后重读快照并重画。删除前问一句：
     * 一条荷载可能是某个工况唯一的来源，误删后结果会静默变小。
     *
     * 服务端拒绝（样式不存在、数据源没升级…）时用 `api.notify` 原文显示，
     * 不在表格里另造一套错误文案。
     */
    async deleteLoad(patternId, loadIndex, description) {
      if (typeof patternId !== 'number' || typeof loadIndex !== 'number') return false
      const confirmFn =
        typeof globalThis.confirm === 'function'
          ? (message) => globalThis.confirm(message)
          : undefined
      if (confirmFn !== undefined && confirmFn(`确定删除${description}？`) !== true) return false
      const source = store?.source
      if (source === null || source === undefined || typeof source.saveLoad !== 'function') {
        store?.api?.notify?.(
          '删除荷载需要宿主提供 saveLoad 接口（POST /api/struct/loads）；当前数据源没有升级端点。',
          'error',
        )
        return false
      }
      let result
      try {
        result = await source.saveLoad({ action: 'remove', patternId, loadIndex })
      } catch (error) {
        result = { ok: false, error: { message: error instanceof Error ? error.message : String(error) } }
      }
      if (result?.ok !== true) {
        store?.api?.notify?.(
          result?.error?.message ?? '删除荷载失败，但服务端没有给出原因。',
          'error',
        )
        return false
      }
      if (typeof source.reload === 'function') {
        try {
          await source.reload()
        } catch {
          // 写已成功；面板由事件再刷新一次。
        }
      }
      store?.refresh?.()
      repaint()
      store?.api?.setStatus?.('荷载已删除（Ctrl+Z 撤销）')
      return true
    },
    mountTable(host, table, tab, view) {
      destroyCurrent()
      if (table.empty !== undefined) return
      if (host === null || host === undefined) return
      const ownerDocument = host.ownerDocument
        ?? (typeof globalThis.document === 'object' ? globalThis.document : undefined)
      if (ownerDocument === undefined) return
      const tbody = findFirstByTag(host, 'tbody')
      if (tbody === undefined) return

      const list = createVirtualList({
        scrollHost: host,
        rowHeight: TABLE_ROW_HEIGHT,
        overscan: TABLE_OVERSCAN,
        layout: 'rows',
        rowParent: tbody,
        createSpacer: createSpacerFactory(ownerDocument, table.columns.length),
        renderRow: createRowFactory(ownerDocument, table, view),
        fallbackViewportHeight: TABLE_FALLBACK_VIEWPORT,
        onScroll(scrollTop) {
          scrollTops.set(tab, scrollTop)
          ranges.set(tab, list.visibleRange)
        },
        onRange(range) {
          ranges.set(tab, range)
        },
      })
      currentList = list
      list.setCount(table.rowCount)

      // 换标签/重绘后回到原来的滚动位置（按行对齐，避免半行）。
      const saved = scrollTops.get(tab) ?? 0
      if (saved > 0) list.scrollToIndex(Math.floor(saved / TABLE_ROW_HEIGHT))

      // ↑/↓ 移动选中行并 scrollToIndex。先滚动再选中：选中会同步触发重绘，
      // 重绘后新列表按刚保存的 scrollTop 恢复，用户不会跳回顶部。
      host.tabIndex = 0
      const onKeyDown = (event) => {
        const key = event?.key
        if (key !== 'ArrowDown' && key !== 'ArrowUp') return
        if (table.rowCount === 0) return
        event.preventDefault?.()
        const base = cursors.has(tab) ? cursors.get(tab) : cursorOf(table, tab, view)
        const next = Math.max(0, Math.min(table.rowCount - 1, base + (key === 'ArrowDown' ? 1 : -1)))
        cursors.set(tab, next)
        const row = table.rowAt(next)
        if (row === undefined) return
        list.scrollToIndex(next)
        if (row.kind === 'member') view?.onSelect?.({ kind: 'member', id: row.id })
        else if (row.kind === 'issue' && row.selection !== undefined) view?.onSelect?.(row.selection)
      }
      host.addEventListener('keydown', onKeyDown)
      currentCleanup = () => {
        host.removeEventListener('keydown', onKeyDown)
      }
    },
    dispose() {
      mountedTablesUis.delete(ui)
      destroyCurrent()
    },
  }

  // 登记到模块级注册表：`struct.result.table` 命令经窗口事件调 `showTablesTab`，
  // 它没有面板实例可传，只能从这里找到当前挂载的界面状态。
  mountedTablesUis.add(ui)
  return ui
}

/** 造一个绑定指定 store 的底栏表格面板（测试用）。 */
export function createTablesPanel(store) {
  return createPanel({
    id: TABLES_PANEL_ID,
    title: t('workbench.table'),
    slot: 'bottom',
    group: 'tables',
    order: 10,
    icon: '▦',
    padClass: 'bio-panel-plain',
    // 底栏高度固定（148px）。要让它内部的 .bio-table-content 真正滚动，
    // 必须把 pad/body 接成一条确定高度的 flex 链；否则内容区高度是 auto，
    // 虚拟列表的占位高度会把整块撑到 count×rowHeight。
    padStyle: 'height:100%;min-height:0;display:flex;flex-direction:column;box-sizing:border-box',
    bodyStyle: 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0',
    store,
    render: renderTables,
    createUi: createTablesUi,
  })
}

/** 客户端插件注册的底栏表格面板。 */
export const tablesPanel = createTablesPanel(defaultStore)
