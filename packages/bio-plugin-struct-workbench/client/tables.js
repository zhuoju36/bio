/**
 * 底栏表格：结果表 / 校验问题 / 消息。
 *
 * ## P272：从独立 bottom 面板并进 AI 助手所在的 dock strip
 *
 * 正常宿主（有 `api.registerDockTab`）注册三个 dock 标签（`struct.results` /
 * `struct.issues` / `struct.messages`，order 30/40/50，排在 AI 之后）。每个
 * 标签固定渲染一张表，**不画面板内部标签条**——同一条 dock strip 已经给了
 * 三个入口，面板里再画一遍就是重复入口（也抢高度）。
 *
 * 旧宿主没有 dock：`createTablesPanel` 仍注册 bottom 面板，内部标签条与
 * `setActiveTab` 保持原行为。两套入口共用 `createTablesUi` / `renderTables`，
 * 数据仍是同一个 `store` / `view`，虚拟列表与行点击联动不分叉。
 *
 * ## 用户裁决（P159）
 *
 * 底栏只需要保留「消息、校验问题、结果表」；结果表只需要保留**概览**内容
 * （每工况最大位移 / 最大弯矩 / 支座反力）。因此：
 *
 * - 构件表、荷载表两个标签连同渲染分支、行点击、删除按钮一起移除；
 * - 结果表的分量选择器（概览/位移/轴力/剪力/扭矩/弯矩/实体应力）与
 *   `resultComponent` 界面状态移除，结果表只有概览这一种列集合；
 * - 结果视图 → 结果表分量的联动移除（`result-view-link.js` 不再注册）：
 *   点功能区的结果视图只换画布，不改变底栏。
 *
 * 不留下"按标签 id 还能打开旧表"的入口：`buildTables` 只认三个标签，未知 /
 * 历史 id 一律回退到结果表（见 `TABLE_TAB_SPECS`）。
 *
 * ## 10 万行只渲染几十行（B4）
 *
 * 行 DOM 由 `virtual-list.js` 管理：三个标签都走虚拟列表，`<tbody>` 里只有
 * `可见行 + 2×overscan` 个 `<tr>`，上下各一个占位 `<tr>` 撑出滚动条。
 * 数据侧同样按需：`buildIssueTable(view, range)` 等返回
 * `{ rowCount, rowAt(index), cellAt(index) }`，只为可见行构造 cells；
 * `rows` 保留为带数组语义的惰性视图——但不要对它 `JSON.stringify`/展开，
 * 那会把 10 万行物化。
 *
 * 两个非显然的取舍：
 *
 * - 表头 sticky 与列宽仍是原生表格行为；列宽用 `<colgroup>` 固定，否则原生
 *   自动布局会按"当前可见行"反复重算列宽，滚动时列宽来回跳。
 * - 结果表的最大弯矩走 `maxBendingMoment`（直接读端力表），不做逐构件聚合。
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
 * | 结果表 | 结果 `cases`（位移/反力）+ `localEndForces`（最大弯矩） | 显示"尚未求解"，不给 0 |
 * | 校验问题 | 数据源 `documentIssues` + 派生自动忽略荷载的 `warnings` | `—`/"无法读取"，不当作"没有问题" |
 * | 消息 | `store.events`（SSE 的 `struct/*` 事件，最近 50 条） | 空态提示订阅路径 |
 *
 * `localEndForces` 是**逐单元**的表，单元 id 不是构件 id。结果表的最大弯矩只做
 * "绝对值最大"，不建立"构件 → 单元"的推断，因此也不会按 id 相等去猜。
 *
 * ## 数字列
 *
 * 数字列一律 `bio-num`（tabular-nums）+ 右对齐；单位在表头写一次，
 * 单元格只放数值文本——单位换算仍只在 `units.js` 里做。
 */

import { t } from './i18n.js'
import {
  AUTO_IGNORED_LOAD_WARNING_CODES,
  checkIssueList,
} from './ignored-load-warnings.js'

import { createLazyArray } from './lazy-array.js'
import { createPanel } from './panel.js'
import { labelFor } from './labels.js'
import { isSolidIssueCode, solidIssueCodeText } from './solid-diagnostics.js'
import { issueCodeLabel, issueCodeText } from './issue-code-labels.js'
import { store as defaultStore } from './store.js'
import { splitMaxAbsComponent } from './results.js'
import { isFrame3dLocalElementType, readEndForceTable } from './results-components.js'
import {
  envelopeOf,
  isEnvelopeEntry,
  isRecord,
  isResponseSpectrumEntry,
  omissionReasons,
  responseSpectrumOf,
} from './result-outcomes.js'

// 端力表解析仍从 `results-components.js` 来；这里 re-export，既有调用方
// （`examples/bio-demo-web` 的端力快照测试）不用改 import 路径。
export { readEndForceTable }
import { toDisplayForce, toDisplayLength, toDisplayMoment } from './units.js'
import { h } from './vdom.js'
import { createVirtualList } from './virtual-list.js'

/**
 * 三个标签的 id、词条 key，以及它们各自成为底部 dock 标签时的 id / 排序。
 *
 * 顺序即界面顺序（结果表在最先，也是底栏面板的默认标签）。P272 之后正常宿主
 * 走 `api.registerDockTab`：三个标签与 AI 助手并列在同一条 dock strip 上，
 * 每个 dock 标签**固定**对应一个表，不再画面板内部的小标签条（否则同一组
 * 入口在底栏出现两次）。没有 `registerDockTab` 的旧宿主仍用下面
 * `createTablesPanel` 注册 bottom 面板，内部标签条保留。
 */
export const TABLE_TAB_SPECS = [
  { id: 'results', key: 'workbench.results-table', dockId: 'struct.results', order: 30, icon: '▤' },
  { id: 'issues', key: 'workbench.checks', dockId: 'struct.issues', order: 40, icon: '⚠' },
  { id: 'messages', key: 'workbench.messages', dockId: 'struct.messages', order: 50, icon: '≡' },
]

/**
 * 标签文案**在渲染时**求值。
 *
 * 原来导出 `TABLE_TABS = [{ label: t(...) }]`：模块加载时就把语言冻结成启动
 * 那一刻，切语言后底栏仍显示旧语言——与右栏段标题是同一类 bug。
 */
export const tableTabs = () => TABLE_TAB_SPECS.map((spec) => ({ id: spec.id, label: t(spec.key) }))

/** 底栏表格面板 id（`bio-plugin-struct` 的命令要能切到它）。 */
export const TABLES_PANEL_ID = 'struct-workbench.tables'

/** 标签 id → dock 标签 id；未知标签返回 `undefined`（调用方决定回退）。 */
export function dockTabIdFor(tabId) {
  return TABLE_TAB_SPECS.find((tab) => tab.id === tabId)?.dockId
}

/** 表标签 id 归一化：未知 / 历史 id 一律回退到结果表。 */
function normalizeTableTab(tabId) {
  return TABLE_TAB_SPECS.some((tab) => tab.id === tabId) ? tabId : RESULT_TABLE_TAB
}

/**
 * 「结果表」标签 id：与 `bio-plugin-struct` 的 `struct.result.table` 命令共享。
 *
 * 为什么用窗口事件而不是 import：命令在 `bio-plugin-struct`，表在
 * `bio-plugin-struct-workbench`；两个客户端插件互不依赖（换配置时可能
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

/**
 * 已注册的 dock 标签组数（正常 0 或 1；测试会各注册一组）。
 *
 * `showTablesTab` 是模块级入口，拿不到插件实例；用计数判断"当前宿主走 dock
 * 标签还是旧 bottom 面板"。dock 组注销后回到旧路径，不会指向已移除的标签。
 */
let registeredDockTabGroups = 0

/** 面板挂载前收到的切标签请求；挂载时补上，避免"点了但没反应"。 */
let pendingTableTab = null

/**
 * 切到底栏表格的某个标签（`struct.result.table` 命令的落点）。
 *
 * P272 起宿主有 dock 时优先激活对应 dock 标签（`struct.results` /
 * `struct.issues` / `struct.messages`），**不再**打开 bottom 面板——旧面板在
 * dock 宿主里根本不注册。旧宿主（没有 `registerDockTab`）继续走
 * `openPanel(TABLES_PANEL_ID)` + 面板内部 `setActiveTab`。
 *
 * 未知 / 历史标签在 dock 宿主里回退到结果表（命令入口必须给用户一个可见的
 * 落点）；旧宿主保持原来的 `false`，让命令侧提示"请在底栏点"。
 *
 * @param {object} api 客户端插件 facade（`shell.openDockTab` / `shell.openPanel` 可选）
 * @param {'results'|'issues'|'messages'} tabId
 * @returns {boolean} 是否真的切了（没有可激活的入口时返回 false，**不假装**）
 */
export function showTablesTab(api, tabId) {
  const known = TABLE_TAB_SPECS.some((tab) => tab.id === tabId)
  if (!known && registeredDockTabGroups === 0) {
    // 旧宿主没有 dock：非法标签保持原行为，不写入 pending。
    return false
  }
  const requested = known ? tabId : RESULT_TABLE_TAB
  // 先记请求再打开：旧宿主的 `shell.openPanel` 会卸载并重挂面板，新实例从
  // pending 读取初始标签；dock 标签固定对应表，pending 只影响旧路径。
  pendingTableTab = requested

  if (registeredDockTabGroups > 0) {
    const openDockTab = api?.shell?.openDockTab
    if (typeof openDockTab === 'function') {
      try {
        openDockTab.call(api.shell, dockTabIdFor(requested))
        // dock 标签始终挂载、内容已固定；没有"挂载时补标签"这一步。
        pendingTableTab = null
        return true
      } catch (error) {
        // 宿主不支持这个 dock 标签（例如插件卸载后残留的入口）：继续走旧路径。
        console.warn('[bio-workbench-client] 激活底栏 dock 标签失败', error)
      }
    }
  }

  try {
    api?.shell?.openPanel?.(TABLES_PANEL_ID)
  } catch (error) {
    // 面板不存在（配置没装工作台）不该让命令崩掉；下面还有挂载状态可判。
    console.warn('[bio-workbench-client] 打开底栏表格面板失败', error)
  }
  if (mountedTablesUis.size === 0) {
    // 还没挂载（刚启动 / 底栏从未打开）：请求已记下，挂载时直接落在该标签。
    return false
  }
  let switched = false
  for (const ui of mountedTablesUis) {
    if (ui.setActiveTab(requested) === true) switched = true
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

const SEVERITY_LABELS = { error: 'workbench.error', warning: 'workbench.warning' }

/**
 * 表格虚拟化参数。
 *
 * 行高与 `.bio-table th/td` 的 26px 对齐；overscan 上下各 6 行（≈150px），
 * 快速滚动时不会先看到空白再补行。
 */
export const TABLE_ROW_HEIGHT = 26
export const TABLE_OVERSCAN = 6

/** 兜底视口高度：Node 替身没有布局；真实面板由 flex 给出确定高度。 */
const TABLE_FALLBACK_VIEWPORT = 320

/** 表格容器：底栏高度固定，表格自己滚（表头 sticky 才有意义）。 */
const ROOT_STYLE = 'display:flex;flex-direction:column;height:100%;min-height:0;flex:1 1 auto'
const TABS_STYLE =
  'display:flex;align-items:flex-end;gap:2px;padding:0 8px;border-bottom:1px solid var(--bio-line);' +
  'background:var(--bio-panel);flex:0 0 30px'
const CONTENT_STYLE = 'flex:1 1 auto;min-height:0;overflow:auto;background:var(--bio-bg)'
const NOTE_STYLE =
  'margin:0;padding:6px 12px;border-bottom:1px solid var(--bio-table-line);background:var(--bio-field);' +
  'color:var(--bio-muted);font-size:11.5px;line-height:1.5'
const EMPTY_STYLE = 'padding:16px;color:var(--bio-muted);font-size:12px;line-height:1.6'
const EMPTY_TITLE_STYLE = 'margin:0 0 4px;color:var(--bio-text);font-size:13px'

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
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
 * 端力 12 元组里的**六类**分量（局部坐标，`frame3d`）。
 *
 * 下标 i 端 0–5、j 端 6–11；`unit` 只决定显示格式（力 / 力矩），不参与求和。
 * 顺序与 `struct.run` 摘要的口径一致（N / Vv / Vw / T / Mv / Mw）。
 *
 * P159 之后底栏结果表只显示概览，不再渲染这六列；这两个纯聚合函数仍保留给
 * `examples/bio-demo-web` 的端力快照测试使用——它钉的是"局部轴随构件方向变"，
 * 只取 `M_z` 会让竖弯梁显示 0。以后如果结果表要重新加六类内力列，应复用这两条
 * 规则，而不是另写一套下标。
 *
 * @typedef {{ N: number, Vv: number, Vw: number, T: number, Mv: number, Mw: number }} MemberForceEnvelope
 */
const FORCE_COMPONENTS = [
  { key: 'N', positions: [0, 6], unit: 'force' },
  { key: 'Vv', positions: [1, 7], unit: 'force' },
  { key: 'Vw', positions: [2, 8], unit: 'force' },
  { key: 'T', positions: [3, 9], unit: 'moment' },
  { key: 'Mv', positions: [4, 10], unit: 'moment' },
  { key: 'Mw', positions: [5, 11], unit: 'moment' },
]

/**
 * 一根构件的内力包络（各工况、各单元、两端取绝对值最大）。
 *
 * @returns {{ N: number, Vv: number, Vw: number, T: number, Mv: number, Mw: number }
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

  if (memberToElements === undefined || memberToElements === null) {
    return {
      problem: t('workbench.tables.no-map'),
    }
  }
  if (!(memberToElements instanceof Map)) {
    return {
      problem: t('workbench.tables.bad-map'),
    }
  }
  const elements = memberToElements.get(wanted)
  if (elements === undefined || !Array.isArray(elements) || elements.length === 0) {
    return {
      problem: t('workbench.tables.no-element-forces'),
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
    if (segment.type !== undefined && !isFrame3dLocalElementType(segment.type)) continue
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
      problem: t('workbench.tables.no-frame-forces'),
    }
  }
  return envelope
}

/**
 * 一根构件跨工况的内力包络（绝对值最大）。
 *
 * 只做"各工况取大"，**不做组合系数叠加**：结果里的每个工况是各自独立的求解，
 * 按系数相加会让用户把包络误读成设计内力。
 *
 * @returns {MemberForceEnvelope | { problem: string } | undefined}
 */
export function summarizeMemberForcesAcrossCases(caseResults, memberToElements, memberId) {
  let merged
  let problem = null
  for (const caseResult of asArray(caseResults)) {
    const summary = summarizeMemberForces(
      caseResult?.localEndForces ?? caseResult?.globalEndForces,
      memberToElements,
      memberId,
    )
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
    if (segment.type !== undefined && !isFrame3dLocalElementType(segment.type)) continue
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

/** 位移 / 反力极值所在的结点文本（分析结点顺序 → 真实结点 id）。 */
function nodeLocationText(componentIndex, dofs, nodeOrder) {
  if (!Number.isInteger(dofs) || dofs <= 0 || typeof componentIndex !== 'number') return '—'
  const index = Math.floor(componentIndex / dofs)
  return t('workbench.tables.node-index', {
    index: nodeOrder?.[index] ?? index + 1,
  })
}

/**
 * 反应谱反力幅值的峰值：只遍历 `reactionDofs`（有效约束 DOF），
 * `omittedReactionDofs` 的占位 0 不参与；缺省 reactionDofs 时退回静力口径。
 */
function spectrumReactionPeak(amplitude, dofs) {
  if (!isRecord(amplitude) || !Array.isArray(amplitude.reactions)) return undefined
  if (!Number.isInteger(dofs) || dofs < 1) return undefined
  const reactions = amplitude.reactions
  if (Array.isArray(amplitude.reactionDofs)) {
    const omitted = new Set(
      Array.isArray(amplitude.omittedReactionDofs) ? amplitude.omittedReactionDofs : [],
    )
    let best
    for (const dof of amplitude.reactionDofs) {
      if (!Number.isInteger(dof) || dof < 0 || dof >= reactions.length) continue
      // "支座反力峰值"只回答平动反力：转动分量（dof % dofs >= 3）不进这个汇总。
      if (dof % dofs >= 3) continue
      if (omitted.has(dof)) continue
      const value = reactions[dof]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const magnitude = Math.abs(value)
      if (best === undefined || magnitude > best.value) best = { value: magnitude, dof }
    }
    return best
  }
  const peak = splitMaxAbsComponent(reactions, dofs, t('workbench.reaction'))
  if (peak.translation === undefined) return undefined
  return { value: peak.translation.value, dof: peak.translation.componentIndex }
}

/** 组合包络的单行单元格：min / max / 主控（逐分量取绝对值较大的一支）。 */
function envelopeCellText(min, max, format) {
  if (min === undefined || max === undefined) return '—'
  // 不重排分支：列里的 min / max 就是数据里的 min / max 支，governing 按绝对值
  // 选控（与位置列的选支同一规则），否则行列会看起来对不上。
  const governing = Math.abs(max) >= Math.abs(min) ? 'max' : 'min'
  return t('workbench.tables.envelope-cell', {
    min: format(min),
    max: format(max),
    governing: governing === 'max' ? t('workbench.selected-results.max') : t('workbench.selected-results.min'),
  })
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
      hint: t('workbench.tables.results-stale-hint'),
    })
  }
  if (run === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.not-solved'),
      hint: t('workbench.tables.results-unsolved-hint'),
    })
  }

  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return emptyTableModel(columns, {
      title: t('workbench.incomplete-result-data'),
      hint: t('workbench.tables.results-invalid-hint'),
    })
  }

  const dofs = run.dofs
  const combinations = isRecord(run?.result?.combinations) ? run.result.combinations : {}
  const entries = [...Object.entries(cases), ...Object.entries(combinations)]
  // 位移极值的位置是"结果结点下标"；v8 的 joint id 可能稀疏，有快照顺序就
  // 显示真实结点 id，旧宿主没有 nodeOrder 时才保留 1..N 的兼容回退。
  const nodeOrder = Array.isArray(view?.nodeOrder) ? view.nodeOrder : undefined
  const rowNotes = []
  const noteOnce = (message) => {
    if (typeof message !== 'string' || message.trim() === '') return
    if (!rowNotes.includes(message)) rowNotes.push(message)
  }

  const buildStaticRow = (name, caseResult) => {
    const displacement = splitMaxAbsComponent(caseResult?.displacements, dofs, t('workbench.displacement'))
    const reaction = splitMaxAbsComponent(caseResult?.reactions, dofs, t('workbench.reaction'))
    const moment = maxBendingMoment(caseResult?.localEndForces ?? caseResult?.globalEndForces)

    const displacementValue =
      displacement.translation === undefined ? '—' : toDisplayLength(displacement.translation.value)
    const displacementAt =
      displacement.translation === undefined
        ? '—'
        : nodeLocationText(displacement.translation.componentIndex, dofs, nodeOrder)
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
        { text: moment === undefined ? '—' : t('workbench.tables.element-id', { id: String(moment.elementId) }) },
        { text: reactionValue, numeric: true },
      ],
    }
  }

  /** 反应谱工况（ADR-0075）：位移 / 端力 / 反力都是正幅值；缺省给原因。 */
  const buildSpectrumRow = (name, caseResult) => {
    const spectrum = responseSpectrumOf(caseResult)
    const amplitude = isRecord(spectrum?.amplitude) ? spectrum.amplitude : null
    const combined = Array.isArray(spectrum?.combined) ? spectrum.combined : undefined
    const displacement = splitMaxAbsComponent(combined, dofs, t('workbench.displacement'))
    const moment = maxBendingMoment(amplitude?.endForces)
    const reaction = spectrumReactionPeak(amplitude, dofs)
    if (spectrum === null) noteOnce(t('workbench.tables.spectrum-invalid'))
    if (combined === undefined) noteOnce(t('workbench.tables.spectrum-no-displacement'))
    if (amplitude === null) {
      noteOnce(t('workbench.tables.spectrum-no-amplitude'))
    } else {
      if (amplitude.endForces === undefined || moment === undefined) {
        noteOnce(
          omissionReasons(amplitude.omissions, 'end-forces').join('；') ||
            t('workbench.tables.spectrum-no-end-forces'),
        )
      }
      if (amplitude.reactions === undefined || reaction === undefined) {
        noteOnce(
          omissionReasons(amplitude.omissions, 'reactions').join('；') ||
            t('workbench.tables.spectrum-no-reactions'),
        )
      }
    }
    return {
      id: name,
      kind: 'result',
      selected: false,
      cells: [
        { text: t('workbench.tables.case-label.response-spectrum', { name }) },
        {
          text:
            displacement.translation === undefined
              ? '—'
              : toDisplayLength(displacement.translation.value),
          numeric: true,
        },
        {
          text:
            displacement.translation === undefined
              ? '—'
              : nodeLocationText(displacement.translation.componentIndex, dofs, nodeOrder),
        },
        { text: moment === undefined ? '—' : toDisplayMoment(moment.value), numeric: true },
        {
          text:
            moment === undefined
              ? '—'
              : t('workbench.tables.element-id', { id: String(moment.elementId) }),
        },
        { text: reaction === undefined ? '—' : toDisplayForce(reaction.value), numeric: true },
      ],
    }
  }

  /** 含 RSA 的组合包络（ADR-0075）：概览表区分 min / max / 主控。 */
  const buildEnvelopeRow = (name, caseResult) => {
    const envelope = envelopeOf(caseResult)
    const minBranch = isRecord(envelope?.min) ? envelope.min : null
    const maxBranch = isRecord(envelope?.max) ? envelope.max : null
    const minDisplacement = splitMaxAbsComponent(
      minBranch?.displacements,
      dofs,
      t('workbench.displacement'),
    )
    const maxDisplacement = splitMaxAbsComponent(
      maxBranch?.displacements,
      dofs,
      t('workbench.displacement'),
    )
    const minMoment = maxBendingMoment(minBranch?.localEndForces ?? minBranch?.globalEndForces)
    const maxMoment = maxBendingMoment(maxBranch?.localEndForces ?? maxBranch?.globalEndForces)
    const minReaction = splitMaxAbsComponent(minBranch?.reactions, dofs, t('workbench.reaction'))
    const maxReaction = splitMaxAbsComponent(maxBranch?.reactions, dofs, t('workbench.reaction'))
    const minDispValue = minDisplacement.translation?.value
    const maxDispValue = maxDisplacement.translation?.value
    const dispGoverning =
      minDispValue === undefined
        ? maxDisplacement
        : maxDispValue === undefined
          ? minDisplacement
          : Math.abs(maxDispValue) >= Math.abs(minDispValue)
            ? maxDisplacement
            : minDisplacement
    const minMomentValue = minMoment?.value
    const maxMomentValue = maxMoment?.value
    const momentGoverning =
      minMomentValue === undefined
        ? maxMoment
        : maxMomentValue === undefined
          ? minMoment
          : Math.abs(maxMomentValue) >= Math.abs(minMomentValue)
            ? maxMoment
            : minMoment
    const minReactionValue =
      minReaction.translation === undefined
        ? undefined
        : Math.abs(minReaction.translation.value)
    const maxReactionValue =
      maxReaction.translation === undefined
        ? undefined
        : Math.abs(maxReaction.translation.value)
    const reactionCell =
      minReactionValue === undefined || maxReactionValue === undefined
        ? '—'
        : envelopeCellText(minReactionValue, maxReactionValue, toDisplayForce)
    if (envelope === null) noteOnce(t('workbench.tables.envelope-invalid'))
    for (const omission of Array.isArray(envelope?.omissions) ? envelope.omissions : []) {
      if (!isRecord(omission)) continue
      noteOnce(
        omissionReasons([omission], String(omission.quantity ?? ''))[0] ??
          t('workbench.tables.envelope-omission', {
            quantity: String(omission.quantity ?? '?'),
            reason: String(omission.reason ?? '—'),
          }),
      )
    }
    return {
      id: name,
      kind: 'result',
      selected: false,
      cells: [
        { text: t('workbench.tables.case-label.envelope', { name }) },
        {
          text: envelopeCellText(minDispValue, maxDispValue, toDisplayLength),
          numeric: true,
        },
        {
          text:
            dispGoverning?.translation === undefined
              ? '—'
              : nodeLocationText(dispGoverning.translation.componentIndex, dofs, nodeOrder),
        },
        {
          text: envelopeCellText(minMomentValue, maxMomentValue, toDisplayMoment),
          numeric: true,
        },
        {
          text:
            momentGoverning === undefined
              ? '—'
              : t('workbench.tables.element-id', { id: String(momentGoverning.elementId) }),
        },
        { text: reactionCell, numeric: true },
      ],
    }
  }

  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    const [name, caseResult] = entry
    if (isResponseSpectrumEntry(caseResult)) return buildSpectrumRow(name, caseResult)
    if (isEnvelopeEntry(caseResult)) return buildEnvelopeRow(name, caseResult)
    return buildStaticRow(name, caseResult)
  }

  const rowCount = entries.length
  // 行级备注（RSA 缺幅值 / 包络缺项等）由 `buildRow` 填充；先完整构造一遍，
  // 再拼总说明，否则 `notes.push(...rowNotes)` 永远拿到空数组。
  const builtRows = []
  for (let index = 0; index < rowCount; index += 1) builtRows.push(buildRow(index))
  const notes = []
  if (entries.some(([, entry]) => isEnvelopeEntry(entry))) {
    notes.push(t('workbench.tables.envelope-note'))
  }
  if (entries.some(([, entry]) => isResponseSpectrumEntry(entry))) {
    notes.push(t('workbench.tables.spectrum-note'))
  }
  notes.push(...rowNotes)
  if (rowCount === 0) {
    notes.push(t('workbench.results.no-case-results'))
  }
  if (typeof run.caseName === 'string') {
    notes.push(t('workbench.results.only-case', { case: run.caseName }))
  }
  if (rowCount > 0) {
    let allMomentsMissing = true
    for (const row of builtRows) {
      const cells = row?.cells
      if (cells !== undefined && cells[3].text !== '—') {
        allMomentsMissing = false
        break
      }
    }
    if (allMomentsMissing) {
      notes.push(t('workbench.tables.moment-missing-note'))
    }
  }
  notes.push(t('workbench.tables.location-note'))

  return tableModel(columns, rowCount, buildRow, range, {
    note: notes.join(' '),
    empty:
      rowCount === 0
        ? {
            title: t('workbench.tables.no-case-title'),
            hint: t('workbench.tables.no-case-hint'),
          }
        : undefined,
  })
}

/** issue 的 code 前缀 → 可选择的实体类型（前缀是实体归属的唯一线索）。 */
const ISSUE_OWNER_PREFIXES = [
  // `solid-*`（P5.1）的 subject 同样是构件 id：点一行要能跳到那根体块。
  // `member-vertices-*` 以 `member-` 开头，已被下面一条覆盖。
  ['solid-', 'member'],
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
  // 自动忽略的派生 warning 没有 subject 以外的文档锚点，但 member 已被映射到
  // subject；点击后跳到该构件。其它未知 / 畸形 code 仍不猜。
  if (AUTO_IGNORED_LOAD_WARNING_CODES.includes(code)) return { kind: 'member', id: subject }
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
      hint: t('workbench.tables.issues-hint'),
    })
  }

  const issues = checkIssueList(view)
  if (issues === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.cannot-read-check-issues'),
      hint: t('workbench.tables.issues-missing-hint'),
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
    const code = typeof issue?.code === 'string' ? issue.code : t('workbench.tables.no-code')
    const message =
      typeof issue?.message === 'string' ? issue.message : t('workbench.tables.no-message')
    // code 列保留机器可读原文（可引用、可搜索），title 补一句人话名 +
    // 服务端原文。体块诊断与 v8 材料/截面码都有映射；没有映射的码不硬猜。
    const label = isSolidIssueCode(code) ? solidIssueCodeText(code) : issueCodeLabel(code)
    const codeTitle = label === undefined ? message : `${label}\n${message}`
    return {
      id: index,
      kind: 'issue',
      selected: false,
      severity,
      selection: target,
      cells: [
        {
          text: labelFor(SEVERITY_LABELS, severity),
          title:
            severity === 'error'
              ? t('workbench.tables.severity-error-title')
              : t('workbench.tables.severity-warning-title'),
        },
        { text: code, title: codeTitle },
        { text: message },
        { text: subjectText },
      ],
    }
  }

  const warningCount = rowCount - errorCount
  return tableModel(columns, rowCount, buildRow, range, {
    note:
      rowCount === 0
        ? ''
        : t('workbench.tables.issues-summary', { errors: errorCount, warnings: warningCount }),
    empty:
      rowCount === 0
        ? {
            title: t('workbench.no-check-issues'),
            hint: t('workbench.tables.issues-empty-hint'),
          }
        : undefined,
  })
}

/** 事件 → 一句可读的说明。 */
export function describeEvent(event) {
  if (event?.event === 'struct/document-changed') {
    const count = finiteNumber(event.invalidatedCount)
    return count === undefined || count === 0
      ? t('workbench.tables.document-changed')
      : t('workbench.tables.document-changed-count', { count })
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
        : t('workbench.tables.messages-note', { count: rowCount }),
    empty:
      rowCount === 0
        ? {
            title: t('workbench.tables.messages-empty-title'),
            hint: t('workbench.tables.messages-empty-hint'),
          }
        : undefined,
  })
}

/**
 * 按标签构建当前表；未知 / 历史标签一律回退到结果表（不白屏、也不复活旧表）。
 *
 * 只有三个合法标签。结果表只有**概览**一种列集合——分量切换随 P159 移除。
 *
 * `range` 是上一帧虚拟列表的可见窗口，用于预取（不改变按需构造的性质）。
 */
export function buildTables(view, activeTab, range) {
  if (activeTab === 'issues') return buildIssueTable(view, range)
  if (activeTab === 'messages') return buildMessageTable(view, range)
  return buildResultTable(view, range)
}

/**
 * 标签条**只放标签名，不放数字**。
 *
 * 提示数在状态栏 `⚠ N 个提示` 里已经给了一次（那是用户该立刻看到的），
 * 标签栏再挂一次只是让同一个数字在视野里出现两次；计数本身也没丢：
 * 校验问题表的 note 写「共 M 条错误、K 条警告」，消息表逐条列出事件。
 * 标签栏的职责是"入口"，不是"仪表盘"。
 */
function renderTabStrip(view, activeTab) {
  return h(
    'div',
    { class: 'bio-table-tabs', style: TABS_STYLE },
    ...tableTabs().map((tab) => {
      const active = tab.id === activeTab
      return h(
        'div',
        {
          class: `bio-table-tab${active ? ' is-active' : ''}`,
          style:
            'padding:5px 11px;border:1px solid ' +
            (active ? 'var(--bio-line)' : 'transparent') +
            ';border-bottom:none;border-radius:var(--bio-radius-md) var(--bio-radius-md) 0 0;cursor:pointer;font-size:12px;' +
            'margin-bottom:' +
            (active ? '-1px' : '0') +
            ';background:' +
            (active ? 'var(--bio-bg)' : 'transparent') +
            ';color:' +
            (active ? 'var(--bio-text)' : 'var(--bio-muted)'),
          dataset: { tab: tab.id },
          onClick: () => view?.ui?.setActiveTab?.(tab.id),
        },
        tab.label,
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
        // P159 之后底栏只有「校验问题」表有可点击的行（点一行跳到出问题的
        // 构件/截面）；结果表与消息表都是只读读数，没有行点击。
        if (target.kind === 'issue' && target.selection !== undefined) {
          view?.onSelect?.(target.selection)
        }
      })
    }
    const cells = ensureCells(row)
    // 行底色/问题严重度色走类名（注入的 token 样式），不再逐行写 style：
    // 虚拟列表复用行节点时，改 className 比改 style 更少触发样式重算。
    const rowClasses = []
    if (model?.selected === true) rowClasses.push('is-selected')
    if (model?.kind === 'issue') {
      rowClasses.push(model.severity === 'error' ? 'is-issue-error' : 'is-issue-warning')
    }
    row.className = rowClasses.join(' ')
    row.dataset.rowKind = model?.kind ?? 'unknown'
    row.dataset.rowId = String(model?.id ?? '')
    for (let cellIndex = 0; cellIndex < columnCount; cellIndex += 1) {
      const cell = model?.cells[cellIndex] ?? { text: '' }
      const td = cells[cellIndex]
      const severityClass =
        model?.kind === 'issue' && cellIndex === 0
          ? model.severity === 'error'
            ? 'bio-issue-error'
            : 'bio-issue-warning'
          : ''
      td.replaceChildren()
      td.textContent = cell.text
      const classes = []
      if (cell.numeric === true) classes.push('bio-num')
      if (severityClass !== '') classes.push(severityClass)
      td.className = classes.join(' ')
      td.title = cell.title ?? ''
      // 分类色只用于"类型"等带 `tone` 的单元格；问题严重度色由类名给。
      // `tone` 是 labels.js 给的运行时颜色字符串，没有对应的有限类名集合，
      // 这里保留一次 style.color（唯一剩下的行内样式，数据驱动）。
      td.style.color = severityClass !== '' ? '' : (cell.tone ?? '')
    }
    return row
  }
}

/** 宿主是否提供统一 Table 模式组件（P324 B3）。 */
function resolveTablePattern(view) {
  const ui = view?.api?.ui
  return typeof ui?.Table === 'function' ? ui : undefined
}

/** 判断 activeElement 是否在某个容器内（替身没有 contains）。 */
function withinNode(root, node) {
  let current = node
  for (let guard = 0; guard < 64; guard += 1) {
    if (current === null || current === undefined) return false
    if (current === root) return true
    current = current.parentNode
  }
  return false
}

/**
 * 现有表格模型（`{columns,rowCount,rowAt}`）→ bio-ui Table 的列定义。
 *
 * 只换呈现：文本/单位/数值对齐/问题严重度色全部沿用 `buildRow` 的 cells；
 * 行点击语义交给 `onRowClick`，不做组件内置选中。
 */
function patternColumnsFor(table) {
  return table.columns.map((column, index) => ({
    key: typeof column.key === 'string' ? column.key : `c${index}`,
    label: String(column.label ?? ''),
    value: (row) => row?.cells?.[index]?.text ?? '',
    numeric: column.numeric === true,
    align: column.numeric === true ? 'right' : 'left',
    sortable: false,
    ...(column.width === undefined ? {} : { width: column.width }),
    cellClassName: (_value, row) => {
      const cell = row?.cells?.[index]
      const classes = []
      if (cell?.numeric === true) classes.push('bio-num')
      if (row?.kind === 'issue' && index === 0) {
        classes.push(row.severity === 'error' ? 'bio-issue-error' : 'bio-issue-warning')
      }
      return classes.join(' ')
    },
    cellTitle: (_value, row) => row?.cells?.[index]?.title ?? '',
    cellStyle: (_value, row) => {
      const cell = row?.cells?.[index]
      // 问题严重度由类名给色；其余分类色是 labels.js 的运行时值。
      if (row?.kind === 'issue' && index === 0) return {}
      return typeof cell?.tone === 'string' && cell.tone !== '' ? { color: cell.tone } : {}
    },
  }))
}

function patternRowClassName(row) {
  const classes = []
  if (row?.selected === true) classes.push('is-selected')
  if (row?.kind === 'issue') {
    classes.push(row.severity === 'error' ? 'is-issue-error' : 'is-issue-warning')
  }
  return classes.join(' ')
}

/** 原生 `<tr>` 占位行：高度 = 未渲染行数 × 行高，撑出滚动条。 */
function createSpacerFactory(ownerDocument, columnCount) {
  return () => {
    const row = ownerDocument.createElement('tr')
    row.className = 'bio-table-spacer'
    const cell = ownerDocument.createElement('td')
    cell.setAttribute('colspan', String(columnCount))
    cell.className = 'bio-table-spacer-cell'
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

/* ───────────────────── P2：bio-ui 原语渲染 ─────────────────────
 *
 * 底栏三个标签的**工具条/空态/按钮/状态**走宿主注入的 `api.ui` 原语；表格主体
 * （`<table>` + 虚拟列表 `<tbody>`）保持原样——行复用、占位行、滚动位置都是
 * `virtual-list.js` 的契约，这一轮不重写。
 *
 * 与属性面板同一套策略：每次面板重绘重建工具条/按钮（数量少、监听器闭包捕获
 * 当次 `view`），下一次绘制前统一 `destroy()`；表格内容区/虚拟列表仍是唯一
 * 的 DOM 所有者。**没有** `api.ui` 的旧宿主走 `renderTables` 的旧分支。
 */

/** 本层用到的原语；缺一个就整块退回旧 DOM。 */
const TABLES_REQUIRED_PRIMITIVES = Object.freeze(['Button', 'Card', 'Toolbar'])

/** 从面板视图里取原语集合；旧宿主返回 undefined。 */
function resolveTablesPrimitiveUi(view) {
  const ui = view?.api?.ui
  if (ui === null || typeof ui !== 'object') return undefined
  for (const key of TABLES_REQUIRED_PRIMITIVES) {
    if (typeof ui[key] !== 'function') return undefined
  }
  return ui
}

/**
 * 工具条原语的帧容器：每次绘制新建、下一次绘制前销毁。
 *
 * 不用缓存句柄：底栏工具条只有十来个节点，且标签切换/筛选清除本来就是
 * "重画一条工具栏"；缓存带来的是"活动标签类名要 update"的复杂度，收益很小。
 */
function createTablesPrimitiveFrame() {
  let frame = []
  return {
    beginPaint() {
      for (const instance of frame) {
        try {
          instance?.destroy?.()
        } catch (error) {
          console.warn('[bio-workbench-client] primitive dispose failed (tables)', error)
        }
      }
      frame = []
    },
    mount(build, slot) {
      const instance = build(slot.ownerDocument)
      frame.push(instance)
      slot.append(instance.element)
    },
  }
}

/** 槽位 vnode：在 `ref` 里把原语根节点挂进来。 */
function primitiveSlot(frame, build) {
  return h('div', {
    class: 'bio-ui-slot',
    ref: (slot) => frame.mount(build, slot),
  })
}

/** 底栏面板自己的样式（全部 token；不新增 CSS 文件、不写裸色值）。 */
const TABLES_STYLES_ID = 'bio-workbench.tables'
const TABLES_STYLES = `
.bio-bottom-tables {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  flex: 1 1 auto;
}
.bio-tables-tabbar.bio-ui-toolbar {
  flex: 0 0 29px;
  padding: 0 var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
/* 标签按钮的度量/激活态由 bio-ui 的共享 .bio-tab 给；原语 Button 的
 * .bio-ui-btn 外观由 button.bio-tab 的更高优先级覆盖，这里不再复制。 */
.bio-tables-note {
  margin: 0;
  padding: var(--bio-space-2) var(--bio-space-4);
  border-bottom: 1px solid var(--bio-table-line);
  background: var(--bio-field);
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
  line-height: 1.5;
}
.bio-table-content {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--bio-bg);
}
.bio-table td {
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-tables-empty.bio-ui-card {
  margin: var(--bio-space-4);
}
.bio-table tr.is-issue-error td { background: color-mix(in srgb, var(--bio-error) 14%, var(--bio-bg)); }
.bio-table tr.is-issue-warning td { background: color-mix(in srgb, var(--bio-warn) 12%, var(--bio-bg)); }
.bio-table td.bio-issue-error { color: var(--bio-error); }
.bio-table td.bio-issue-warning { color: var(--bio-warn); }
.bio-table td.bio-num { text-align: right; }
.bio-table-spacer-cell { padding: 0; border: 0; height: 0; }
/* P324：底栏表格迁到 bio-ui Table 后，问题严重度/选中行类名仍沿用。 */
.bio-table-content > .bio-ui-table { height: 100%; }
.bio-ui-table-el tr.is-issue-error td { background: color-mix(in srgb, var(--bio-error) 14%, var(--bio-bg)); }
.bio-ui-table-el tr.is-issue-warning td { background: color-mix(in srgb, var(--bio-warn) 12%, var(--bio-bg)); }
.bio-ui-table-el td.bio-issue-error { color: var(--bio-error); }
.bio-ui-table-el td.bio-issue-warning { color: var(--bio-warn); }
.bio-ui-table-el td.bio-num { text-align: right; }
`

const tablesStyledDocuments = new WeakSet()

/** 懒注入底栏样式。旧分支也调用：行内按钮/单元格改用 token 类。 */
function ensureTablesStyles(view, doc) {
  if (doc === null || doc === undefined || tablesStyledDocuments.has(doc)) return
  const inject = view?.api?.injectStylesOnce
  // 先别把文档记进"已注入"：面板可能先于 `store.setApi(api)` 挂载（apply 里
  // 注册面板在前、注入 facade 在后），第一次绘制拿不到注入器。等有注入器
  // 的那次重绘再真正注入并记账，否则样式会永久缺失。
  if (typeof inject !== 'function') return
  try {
    inject(TABLES_STYLES_ID, TABLES_STYLES, { doc })
    tablesStyledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] style injection failed (tables)', error)
  }
}

/**
 * 标签条：Toolbar + 每个标签一个 ghost Button。
 *
 * 保留 `data-tab`：`tables.test.js` 与真机验收都用它点标签；`is-active` 只表达
 * 当前项，不用禁用态（禁用会被读成"坏了"）。
 */
function buildTabBar(ui, doc, view, activeTab) {
  const buttons = tableTabs().map((tab) => {
    const active = tab.id === activeTab
    const button = ui.Button(
      {
        label: tab.label,
        variant: 'ghost',
        size: 'sm',
        className: active ? 'bio-tab bio-table-tab bio-tables-tab is-active' : 'bio-tab bio-table-tab bio-tables-tab',
        onClick: () => view?.ui?.setActiveTab?.(tab.id),
      },
      { doc },
    )
    button.element.dataset.tab = tab.id
    return button
  })
  const bar = ui.Toolbar(
    {
      ariaLabel: t('workbench.table'),
      className: 'bio-tab-bar bio-tables-tabbar',
      children: buttons.map((button) => button.element),
    },
    { doc },
  )
  return {
    element: bar.element,
    destroy() {
      for (const button of buttons) button.destroy()
      bar.destroy()
    },
  }
}

/** 空态：Card（标题 + 原因/下一步），替换原来的两行灰字。 */
function buildEmptyCard(ui, doc, empty) {
  const card = ui.Card(
    {
      title: empty.title,
      description: empty.hint,
      padding: 'sm',
      className: 'bio-table-empty bio-tables-empty',
    },
    { doc },
  )
  return {
    element: card.element,
    destroy() {
      card.destroy()
    },
  }
}

/** 原语版底栏：工具条/空态走原语，表格主体与虚拟列表不动。 */
function renderTablesWithPrimitives(view, ui, frame) {
  frame.beginPaint()
  const fixedTab = view?.ui?.fixedTab ?? null
  // dock 标签固定对应一个表：忽略面板内部标签状态，也不画内部标签条。
  const activeTab = fixedTab ?? normalizeTableTab(view?.ui?.activeTab)
  const range = view?.ui?.lastRange?.(activeTab)
  const table = buildTables(view, activeTab, range)

  return h(
    'section',
    {
      class: 'bio-bottom-tables',
      dataset: { tab: activeTab },
      ref: (slot) => ensureTablesStyles(view, slot.ownerDocument),
    },
    fixedTab === null
      ? primitiveSlot(frame, (doc) => buildTabBar(ui, doc, view, activeTab))
      : null,
    table.note === undefined || table.note === ''
      ? null
      : h('p', { class: 'bio-tables-note' }, table.note),
    h(
      'div',
      {
        class: 'bio-table-content',
        ref: (element) => {
          ensureTablesStyles(view, element.ownerDocument)
          view?.ui?.mountTable?.(element, table, activeTab, view)
        },
      },
      table.empty !== undefined
        ? primitiveSlot(frame, (doc) => buildEmptyCard(ui, doc, table.empty))
        : resolveTablePattern(view) !== undefined
          ? null
          : renderTableShell(table),
    ),
  )
}

/** 纯函数：视图状态 → 底栏表格面板 vnode。 */
export function renderTables(view) {
  // 宿主提供 `api.ui` 时，工具条/空态走原语；表格主体与虚拟列表不动。
  const primitiveUi = resolveTablesPrimitiveUi(view)
  const primitiveFrame = view?.ui?.primitives
  if (primitiveUi !== undefined && primitiveFrame !== undefined) {
    return renderTablesWithPrimitives(view, primitiveUi, primitiveFrame)
  }

  const fixedTab = view?.ui?.fixedTab ?? null
  // dock 标签固定对应一个表：忽略面板内部标签状态，也不画内部标签条。
  const activeTab = fixedTab ?? normalizeTableTab(view?.ui?.activeTab)
  const range = view?.ui?.lastRange?.(activeTab)
  const table = buildTables(view, activeTab, range)

  return h(
    'section',
    { class: 'bio-bottom-tables', dataset: { tab: activeTab }, style: ROOT_STYLE },
    fixedTab === null ? renderTabStrip(view, activeTab) : null,
    table.note === undefined || table.note === '' ? null : h('p', { style: NOTE_STYLE }, table.note),
    h(
      'div',
      {
        class: 'bio-table-content',
        style: CONTENT_STYLE,
        ref: (element) => {
          // 旧分支也用注入的 token 样式（单元格裁剪），避免两套观感。
          ensureTablesStyles(view, element.ownerDocument)
          view?.ui?.mountTable?.(element, table, activeTab, view)
        },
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
function createTablesUi(repaint, fixedTab = null) {
  // dock 标签把表固定在自己身上：`activeTab` 只读，也不消费 pending 请求
  // ——否则"命令要求切结果表"会把校验问题标签也一起改掉。
  const lockedTab = TABLE_TAB_SPECS.some((tab) => tab.id === fixedTab) ? fixedTab : null
  // 挂载前收到的切标签请求：面板第一次画出来时就落在请求的标签上
  // （否则"点结果表 → 面板刚挂载又回到旧标签"）。
  const requested = lockedTab ?? takePendingTableTab()
  // 默认落在结果表：底栏打开时先看结果，而不是旧的构件表。
  let activeTab = lockedTab ?? normalizeTableTab(requested)
  let currentList = null
  let currentCleanup = null
  const scrollTops = new Map()
  const ranges = new Map()
  const cursors = new Map()
  /** 工具条原语的帧容器（跨重绘保留，只存"上一帧的句柄"）。 */
  const primitives = createTablesPrimitiveFrame()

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
    primitives,
    /** 面板自己的重画入口：dock 激活/尺寸变化后按真实视口重算虚拟窗口。 */
    repaint,
    get activeTab() {
      return lockedTab ?? activeTab
    },
    /** 固定标签（dock 模式）或 null（旧 bottom 面板）。 */
    get fixedTab() {
      return lockedTab
    },
    /**
     * 切标签；返回是否接受了这次切换。
     *
     * 返回布尔是因为模块级入口 `showTablesTab` 要据此判断"真的切了"还是
     * "面板没挂载/标签非法"——命令侧不能用 try 成功就宣布成功。
     */
    setActiveTab(next) {
      if (!TABLE_TAB_SPECS.some((tab) => tab.id === next)) return false
      // dock 标签已经绑定一张表：切换到别的表不是本实例的职责。
      if (lockedTab !== null) return next === lockedTab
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
    mountTable(host, table, tab, view) {
      const ownerDocument = host?.ownerDocument
        ?? (typeof globalThis.document === 'object' ? globalThis.document : undefined)
      // 重挂前记下"焦点原本在表格里"：Table 模式下焦点在行上，重绘会换 DOM。
      const activeBefore = ownerDocument?.activeElement ?? null
      const hadFocus = host !== null && host !== undefined && withinNode(host, activeBefore)
      destroyCurrent()
      if (table.empty !== undefined) return
      if (host === null || host === undefined) return
      if (ownerDocument === undefined) return

      const tablePattern = resolveTablePattern(view)
      if (tablePattern !== undefined) {
        const handle = tablePattern.Table(
          {
            columns: patternColumnsFor(table),
            // 惰性行源：只为可见行构造 cells（10 万行也不物化）。
            rows: [],
            lazy: {
              rowCount: table.rowCount,
              rowAt: (index) => table.rowAt(index),
              rowKeyAt: (index) => `row-${index}`,
            },
            rowKey: (_row, index) => `row-${index}`,
            ariaLabel: table.columns.map((column) => String(column.label ?? '')).join(' / '),
            // P329：列宽拖拽/表头列菜单/列显隐按标签分别持久化。
            tableId: `workbench.tables.${tab}`,
            resizableColumns: true,
            virtualize: true,
            rowHeight: TABLE_ROW_HEIGHT,
            overscan: TABLE_OVERSCAN,
            fallbackViewportHeight: TABLE_FALLBACK_VIEWPORT,
            rowClassName: patternRowClassName,
            rowDataset: (row) => ({
              rowKind: row?.kind ?? 'unknown',
              rowId: String(row?.id ?? ''),
            }),
            onRowClick: (row) => {
              // P159 之后只有「校验问题」行可点击（跳到出问题的构件/截面）。
              if (row?.kind === 'issue' && row.selection !== undefined) {
                view?.onSelect?.(row.selection)
              }
            },
          },
          { doc: ownerDocument },
        )
        currentList = handle
        host.append(handle.element)
        const saved = scrollTops.get(tab) ?? 0
        if (saved > 0) handle.scrollTop(saved)
        // ↑/↓ 游标：组件把焦点移到下一行；选中问题行后父面板重绘，重绘后
        // 按游标把焦点还给新表（Table 每次挂载都是新实例）。
        host.tabIndex = 0
        const onKeyDown = (event) => {
          const key = event?.key
          if (key !== 'ArrowDown' && key !== 'ArrowUp') return
          if (table.rowCount === 0) return
          event.preventDefault?.()
          // Table 的行 keydown 先把焦点移到相邻行（事件随后冒泡到这里）；
          // 以真实焦点行为准，避免组件游标与组件焦点各走一步。
          const activeKey = ownerDocument.activeElement?.dataset?.rowKey
          const activeIndex =
            typeof activeKey === 'string' && activeKey.startsWith('row-')
              ? Number(activeKey.slice(4))
              : Number.NaN
          const base = cursors.has(tab) ? cursors.get(tab) : -1
          const candidate = Number.isInteger(activeIndex)
            ? activeIndex
            : base + (key === 'ArrowDown' ? 1 : -1)
          const next = Math.max(0, Math.min(table.rowCount - 1, candidate))
          cursors.set(tab, next)
          const row = table.rowAt(next)
          if (row === undefined) return
          handle.focus(`row-${next}`)
          if (row.kind === 'issue' && row.selection !== undefined) view?.onSelect?.(row.selection)
        }
        host.addEventListener('keydown', onKeyDown)
        currentCleanup = () => {
          host.removeEventListener('keydown', onKeyDown)
        }
        if (hadFocus && cursors.has(tab)) {
          const key = `row-${cursors.get(tab)}`
          // 此刻整块还在游离容器里，focus 不生效；挂载完成后再还焦点。
          queueMicrotask(() => {
            if (handle.element.isConnected === false) return
            handle.focus(key)
          })
        }
        return
      }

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
        // 表格不再有"构件表"起点：第一次 ↓ 从第 0 行开始，之后按游标移动。
        const base = cursors.has(tab) ? cursors.get(tab) : -1
        const next = Math.max(0, Math.min(table.rowCount - 1, base + (key === 'ArrowDown' ? 1 : -1)))
        cursors.set(tab, next)
        const row = table.rowAt(next)
        if (row === undefined) return
        list.scrollToIndex(next)
        if (row.kind === 'issue' && row.selection !== undefined) view?.onSelect?.(row.selection)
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

  // 只有旧 bottom 面板登记到模块级注册表：`showTablesTab` 的旧路径靠它
  // 调 `setActiveTab`。dock 标签固定对应一张表，激活走 `shell.openDockTab`，
  // 混进来会让"旧路径兜底"误以为切换成功（面板还藏在另一个 dock 标签里）。
  if (lockedTab === null) mountedTablesUis.add(ui)
  return ui
}

/**
 * 表格内容的挂载参数：dock 标签与旧 bottom 面板共用同一条确定高度的 flex 链。
 *
 * dock 的高度是**共享**的（切标签不跳），所以内容区必须自己滚动：
 * `.bio-table-content` 有 `overflow:auto`，但前提是 pad/body 高度确定；
 * 否则虚拟列表的占位高度会把整块撑到 count×rowHeight，虚拟化失效。
 */
const TABLES_PAD_STYLE =
  'height:100%;min-height:0;display:flex;flex-direction:column;box-sizing:border-box'
const TABLES_BODY_STYLE = 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0'

/**
 * 校验问题计数缓存。
 *
 * dock 每次重画标签都会调 `badge()`（运行态、徽标更新、切标签都会触发）；
 * 坏文档的 issues 可能有上万条，不能每次重画都 O(n) 数一遍。数组引用不变时
 * 直接复用计数；数据源刷新会换新数组，缓存自然失效。
 */
const issueCountCache = new WeakMap()

function countIssues(issues) {
  if (!Array.isArray(issues)) return { errors: 0, warnings: 0 }
  const cached = issueCountCache.get(issues)
  if (cached !== undefined) return cached
  let errors = 0
  for (const issue of issues) {
    if (issue?.severity === 'error') errors += 1
  }
  const counts = { errors, warnings: issues.length - errors }
  issueCountCache.set(issues, counts)
  return counts
}

/** 单张表的 dock 标签徽标：校验问题按 error/warn，消息按未读数。 */
function tablesDockBadge(spec, store, unread) {
  const state = store?.state
  if (spec.id === 'issues') {
    const issues = checkIssueList(state)
    if (!Array.isArray(issues) || issues.length === 0) return { kind: 'idle' }
    const { errors, warnings } = countIssues(issues)
    // error 用 error 徽标；只有 warning 时用 unread 的绿色计数（不污染状态栏
    // 的「等待确认」汇总——dock 只把 waiting 计入状态栏）。
    return errors > 0
      ? {
          kind: 'error',
          text: String(errors),
          title: t('workbench.tables.issues-summary', { errors, warnings }),
        }
      : {
          kind: 'unread',
          text: String(warnings),
          title: t('workbench.tables.issues-summary', { errors, warnings }),
        }
  }
  if (spec.id === 'messages' && unread > 0) {
    return {
      kind: 'unread',
      text: unread > 9 ? '9+' : String(unread),
      title: `${t('workbench.messages')} · ${unread}`,
    }
  }
  return { kind: 'idle' }
}

/**
 * 造三个 dock 标签：结果表 / 校验问题 / 消息（P272）。
 *
 * 每个标签**固定**渲染一张表：`createTablesUi(paint, spec.id)` 让内部
 * `activeTab` 只读，`renderTables` 据此跳过面板内部的小标签条——否则
 * 同一条 dock strip 上已经有这三个入口，面板里再画一遍就是重复入口。
 *
 * 数据仍走同一个 `store` / `view`：虚拟列表、行点击联动、滚动位置记忆都
 * 与旧 bottom 面板一致。三个标签始终挂载（dock 的契约），切换只切可见性；
 * 未读数因此由本模块自己记，而不是靠"挂载时清空"。
 */
export function createTablesDockTabs(store = defaultStore) {
  return TABLE_TAB_SPECS.map((spec) => {
    /** 本标签的界面状态；mount 时由 `createUi` 填入，激活时用它按新高度重画。 */
    let tablesUi = null
    const panel = createPanel({
      id: `${TABLES_PANEL_ID}.${spec.id}`,
      title: () => t(spec.key),
      slot: 'bottom',
      group: 'tables',
      order: spec.order,
      icon: spec.icon,
      padClass: 'bio-panel-plain',
      padStyle: TABLES_PAD_STYLE,
      bodyStyle: TABLES_BODY_STYLE,
      store,
      render: renderTables,
      createUi: (paint) => {
        tablesUi = createTablesUi(paint, spec.id)
        return tablesUi
      },
    })

    /** 消息未读数：只在标签不活动时累计；切回来（看过）即清零。 */
    let unread = 0
    let lastEvent = null
    let active = false
    let offActive = () => {}
    let offStore = () => {}

    return {
      id: spec.dockId,
      // dock 用 key 持久化活动标签/尺寸；与 id 同值，切换插件名也不会串。
      key: spec.dockId,
      get title() {
        return t(spec.key)
      },
      icon: spec.icon,
      order: spec.order,
      mount(container, context) {
        active = context?.isActive?.() === true
        // 挂载时已有的旧事件不算未读：用户第一次打开页面不该看到红点。
        const events = Array.isArray(store?.state?.events) ? store.state.events : []
        lastEvent = events.length > 0 ? events[events.length - 1] : null
        offActive =
          context?.subscribeActive?.((next) => {
            active = next === true
            if (!active) return
            if (unread > 0) {
              unread = 0
              context.updateBadge?.()
            }
            // 三张表挂载时 dock 可能还是隐藏的（clientHeight=0，虚拟列表走
            // 320px 兜底）。切到本标签时按真实高度重算窗口，F2 最大化后
            // 底部不会留一段没渲染的空白。
            tablesUi?.repaint?.()
          }) ?? (() => {})
        offStore = store.subscribe(() => {
          if (spec.id === 'messages') {
            const list = Array.isArray(store.state?.events) ? store.state.events : []
            const latest = list.length > 0 ? list[list.length - 1] : null
            if (latest !== null && latest !== lastEvent) {
              lastEvent = latest
              if (!active) {
                unread += 1
                context?.updateBadge?.()
              }
            }
          } else {
            // 校验问题/结果数据变化后重算徽标（dock 不轮询插件状态）。
            context?.updateBadge?.()
          }
        })
        let disposePanel
        try {
          disposePanel = panel.mount(container, context)
        } catch (error) {
          // 面板挂载失败时 dock 不会替我们收回订阅；先解绑再抛给外壳。
          offStore()
          offActive()
          throw error
        }
        return () => {
          offStore()
          offActive()
          disposePanel()
        }
      },
      badge() {
        return tablesDockBadge(spec, store, unread)
      },
    }
  })
}

/**
 * 给有 `registerDockTab` 的宿主注册三个标签；返回注销函数。
 *
 * 返回 `null` 表示宿主没有 dock 能力，调用方应退回 `createTablesPanel` 的
 * bottom 面板注册（旧宿主兼容，内部标签条保留）。
 */
export function registerTablesDockTabs(api, store = defaultStore) {
  const register = api?.registerDockTab
  if (typeof register !== 'function') return null
  const tabs = createTablesDockTabs(store)
  const disposers = []
  try {
    for (const tab of tabs) disposers.push(register(tab))
  } catch (error) {
    // 半注册的标签要撤掉，否则 dock 上会留下 1–2 个半套入口。
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 注销失败不掩盖原始注册错误。
      }
    }
    throw error
  }
  registeredDockTabGroups += 1
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers) {
      try {
        dispose()
      } catch (error) {
        console.error('[bio-workbench-client] 注销底栏 dock 标签失败', error)
      }
    }
    registeredDockTabGroups = Math.max(0, registeredDockTabGroups - 1)
  }
}

/** 造一个绑定指定 store 的底栏表格面板（旧宿主 / 测试用）。 */
export function createTablesPanel(store) {
  return createPanel({
    id: TABLES_PANEL_ID,
    title: () => t('workbench.table'),
    slot: 'bottom',
    group: 'tables',
    order: 10,
    icon: '▦',
    padClass: 'bio-panel-plain',
    // 底栏高度固定（148px）。要让它内部的 .bio-table-content 真正滚动，
    // 必须把 pad/body 接成一条确定高度的 flex 链；否则内容区高度是 auto，
    // 虚拟列表的占位高度会把整块撑到 count×rowHeight。
    padStyle: TABLES_PAD_STYLE,
    bodyStyle: TABLES_BODY_STYLE,
    store,
    render: renderTables,
    // 旧面板不固定标签：标签条与 `setActiveTab` 都保留。
    createUi: (paint) => createTablesUi(paint),
  })
}

/** 客户端插件注册的底栏表格面板。 */
export const tablesPanel = createTablesPanel(defaultStore)
