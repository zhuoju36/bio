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
 * - 结果表的最大弯矩走 `maxBendingMoment`（直接读端力表），不做逐构件聚合。
 *
 * ## 结果表的两张面孔（P46）
 *
 * 「结果表」标签下默认是**每工况极值总览**（最大位移 / 最大弯矩 / 支座反力），
 * 顶部的分段选择器可以切到**按分量**：`构件 | 工况 | 端 | 值 | 单位`，逐构件
 * 取绝对值最大的杆端。数据层是 `results-components.js` 的纯函数
 * `componentExtremesReport`（12 元组 → 截面内力的符号换算与结果视图同口径，
 * 单元 → 构件的映射只认 `memberToElements`，不按 id 相等去猜）。
 * 两者都走同一套虚拟列表，列集合不同而已。
 *
 * ## 为什么表格是只读的（v1）
 *
 * 编辑走编排层的 `edit()` 命令栈（ADR-0017 §七），不是表格里直接改值。表格的
 * 职责是把"现在模型/结果是什么"一次说清楚：用户在这里发现"这根梁缺截面"，
 * 点一行就让画布与属性面板跟过去。
 *
 * ## 「按定义过滤」（P51）
 *
 * 点模型树的截面/材料行时，`store.definitionFilter` 记下 `{kind, id}`；构件表
 * 在**阶段过滤之后**再按 `members[].sectionId/materialId` 取交集，并显示
 * 「过滤中：截面 400×400（2 根） · 清除」。非过滤态不渲染这一条（底栏只有
 * 148px）；清除只撤过滤、不动选择集合。
 *
 * ## 每一行的数据从哪来
 *
 * | 标签 | 数据来源 | 读不到时的口径 |
 * |---|---|---|
 * | 构件表 | 文档 `members`（几何/截面/材料/β/长度）+ `documentIssues`（状态列） | 状态列 `—` 并说明没提供清单 |
 * | 结果表 | 结果 `cases`（位移/反力）+ `localEndForces`（最大弯矩 / 按分量极值） | 显示"尚未求解"，不给 0 |
 * | 校验问题 | 数据源 `documentIssues`（`/api/struct/state` 的 issues） | `—`/"无法读取"，不当作"没有问题" |
 * | 消息 | `store.events`（SSE 的 `struct/*` 事件，最近 50 条） | 空态提示订阅路径 |
 *
 * `localEndForces` 是**逐单元**的表，单元 id 不是构件 id。构件表不再读它
 * （内力列已按审计条目 ④ 移到结果表）；结果表的最大弯矩只做"绝对值最大"，
 * 不建立"构件 → 单元"的推断，因此也不会按 id 相等去猜。
 *
 * ## 数字列
 *
 * 数字列一律 `bio-num`（tabular-nums）+ 右对齐；单位在表头写一次
 * （`L / m`），单元格只放数值文本——单位换算仍只在 `units.js` 里做。
 *
 * ## 为什么构件表**不再**给内力列（审计条目 ④）
 *
 * 构件表原来带 `N / V_y / V_z / T / M_y / M_z` 六列，和结果表的"最大弯矩"
 * 是同一批端力的两种呈现；六列数字还把几何/属性列挤到需要横滚才看得全。
 * 现在构件表只回答"这根构件是什么"，内力归结果表（`最大弯矩` 一列已有）。
 *
 * 六类分量的聚合规则仍完整保留在 `summarizeMemberForces` /
 * `summarizeMemberForcesAcrossCases`（单元局部 12 元组、两端取绝对值最大、
 * 跨工况不按组合系数叠加）——结果表若要补六类内力列，应复用这两条规则，
 * 而不是另写一套下标。为什么当时必须给满六类：局部轴随构件方向变，只读
 * `M_z` 会让竖弯梁显示 `0`（比 `—` 更危险），这个判断在聚合函数里保留。
 */

import { t } from './i18n.js'

import { createLazyArray } from './lazy-array.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { memberAnchorPoints } from './nodes.js'
import { createPanel } from './panel.js'
import {
  LOAD_CASE_KIND_LABELS,
  LOAD_DIRECTION_LABELS,
  isSurfaceKind,
  memberKindLabel,
  memberKindTone,
  labelFor,
  materialDefinitionLabel,
  materialLabel,
  sectionDefinitionLabel,
  sectionLabel,
  solidElementTypeOf,
  solidVertexCount,
  elementTypeLabel,
  surfaceCornerCountOf,
} from './labels.js'
import { isSolidIssueCode, solidIssueCodeText } from './solid-diagnostics.js'
import { resolveConfirm } from './dialog-confirm.js'
import { store as defaultStore } from './store.js'
import { activeMemberIdSet, filterMembersByStage } from './stages.js'
import { splitMaxAbsComponent } from './results.js'
import {
  RESULT_COMPONENTS,
  componentExtremesReport,
  componentKind,
  componentUnitSymbol,
  isResultComponent,
  readEndForceTable,
} from './results-components.js'
import {
  displayNumber,
  formatNumber as formatEngineeringNumber,
  isNegligible,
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

// 端力表解析与分量清单住在 `results-components.js`（结果表按分量视图的纯函数
// 数据层）；这里 re-export，既有调用方与测试的 import 路径不用改。
export { RESULT_COMPONENTS, isResultComponent, readEndForceTable }

/** 五个标签的 id 与词条 key；顺序即设计稿里的顺序。 */
export const TABLE_TAB_SPECS = [
  { id: 'members', key: 'workbench.members' },
  { id: 'results', key: 'workbench.results-table' },
  { id: 'loads', key: 'workbench.loads' },
  { id: 'issues', key: 'workbench.checks' },
  { id: 'messages', key: 'workbench.messages' },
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
 * 「结果表」的分量选择器：`overview` 保留原来的"每工况极值"总览，其余是
 * 「按分量」视图（见 `results-components.js`）。
 *
 * 为什么保留 `overview`：总览里的「最大位移 / 最大弯矩 / 支座反力」是三种不同
 * 量纲的读数，按分量视图只能一次看一个分量；把它们从结果表删掉会让支座反力
 * 在界面上无处可看——那正是这次要补的坑，不是要再挖一个。所以选择器默认停在
 * 总览，用户点某个分量才切换列。
 *
 * 顺序即界面顺序：总览 → 位移 → 六个内力（与功能区「结果」页的内力顺序一致：
 * 弯矩 M_y / M_z、剪力 V_y / V_z、轴力 N、扭矩 T 在 Ribbon 里是分组的，这里
 * 按"轴力 → 剪力 → 扭矩 → 弯矩"排，与用户查内力的常见顺序同）。
 */
export const RESULT_COMPONENT_OVERVIEW = 'overview'
export const RESULT_COMPONENT_OPTIONS = Object.freeze([
  { id: RESULT_COMPONENT_OVERVIEW, key: 'workbench.component.overview' },
  { id: 'displacement', key: 'workbench.component.displacement' },
  { id: 'N', key: 'workbench.component.axial' },
  { id: 'V_y', key: 'workbench.component.shear-y' },
  { id: 'V_z', key: 'workbench.component.shear-z' },
  { id: 'T', key: 'workbench.component.torsion' },
  { id: 'M_y', key: 'workbench.component.moment-y' },
  { id: 'M_z', key: 'workbench.component.moment-z' },
])

/**
 * 「实体应力」结果视图的 id（P5.1）。
 *
 * 它**不进** {@link RESULT_COMPONENT_OPTIONS}：那一组是"端力/位移分量"，只要有
 * 结果就能切；实体应力只在求解器真的导出了 `solidStresses` 时才有意义，所以
 * 由 {@link resultComponentOptions} 按结果动态追加。把一个必然为空的分量
 * 常驻在选择器里，会让没有实体单元的模型多一个点了就显示空态的死入口。
 */
export const SOLID_STRESS_COMPONENT = 'solid-stress'

/** 实体应力的六个分量（顺序 = 文档层 `sigma` 元组）。 */
const SOLID_STRESS_COMPONENTS = [
  { key: 'sigma-xx', index: 0 },
  { key: 'sigma-yy', index: 1 },
  { key: 'sigma-zz', index: 2 },
  { key: 'tau-xy', index: 3 },
  { key: 'tau-yz', index: 4 },
  { key: 'tau-zx', index: 5 },
]

/** 分量选择器的可选项 id 集合（`overview` + 七个真分量 + 实体应力）。 */
const RESULT_COMPONENT_IDS = new Set([
  ...RESULT_COMPONENT_OPTIONS.map((option) => option.id),
  SOLID_STRESS_COMPONENT,
])

/** 是否是可切换的结果表分量（含 `overview` 与动态出现的实体应力）。 */
export function isResultTableComponent(value) {
  return typeof value === 'string' && RESULT_COMPONENT_IDS.has(value)
}

/**
 * 结果里是否有实体应力（任一工况带非空 `solidStresses`）。
 *
 * 只认**求解结果**：文档里有体块但这次只算了组合/模态时，这里返回 false，
 * 选择器不出现「实体应力」——没有结果时不应该给一个空入口。
 */
export function hasSolidStressResults(view) {
  const cases = view?.run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') return false
  for (const caseResult of Object.values(cases)) {
    const stresses = caseResult?.solidStresses
    if (Array.isArray(stresses) && stresses.length > 0) return true
    // P5.2：hex8-tl 没有应力恢复，但结果里有 explicit skipped（带原因）；
    // 此时也显示「实体应力」入口，否则用户看不到"为什么没有应力"。
    const skipped = caseResult?.solidStressesSkipped
    if (Array.isArray(skipped) && skipped.length > 0) return true
  }
  return false
}

/** 当前文档里是否有体块构件（用于在结果总览解释"实体应力只在单工况里"）。 */
export function documentHasSolidMembers(view) {
  const members = view?.document?.members
  if (!Array.isArray(members)) return false
  return members.some((member) => member?.kind === 'solid')
}

/**
 * 结果标签下的分量选择项：基础分量 + （有实体应力时）实体应力。
 *
 * 渲染与测试都读这一个入口，避免"选择器显示按结果、切换校验按静态集合"两套。
 */
export function resultComponentOptions(view) {
  if (!hasSolidStressResults(view)) return RESULT_COMPONENT_OPTIONS
  return [
    ...RESULT_COMPONENT_OPTIONS,
    { id: SOLID_STRESS_COMPONENT, key: 'workbench.component.solid-stress' },
  ]
}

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
  if (!TABLE_TAB_SPECS.some((tab) => tab.id === tabId)) return false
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

/**
 * 「结果视图 → 结果表分量」的落点（见 `result-view-link.js`）。
 *
 * 除了切分量，还**把底栏切到结果表标签**：用户刚在功能区点了「剪力 V_z」，
 * 如果底栏还停在构件表，分量切了也看不见——"自动切到 V_z"必须能真的看到。
 *
 * 没有挂载的面板时返回 `false`（联动方据此不做任何提示：结果视图本身已经
 * 切成功了，表格只是没打开）。返回布尔与 `showTablesTab` 同一约定。
 *
 * @param {string} component `overview` 或 `RESULT_COMPONENTS` 之一
 * @returns {boolean} 是否真的切了
 */
export function showResultComponent(component) {
  if (!isResultTableComponent(component)) return false
  let switched = false
  for (const ui of mountedTablesUis) {
    const accepted = ui.setResultComponent(component)
    const tabbed = ui.setActiveTab(RESULT_TABLE_TAB)
    if (accepted || tabbed) switched = true
  }
  return switched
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

/** 单元格滚出列宽时截断（固定列宽下防止文字互相压住；完整文本在 title 里）。 */
const CELL_CLIP_STYLE = 'overflow:hidden;text-overflow:ellipsis'

/** 兜底视口高度：Node 替身没有布局；真实面板由 flex 给出确定高度。 */
const TABLE_FALLBACK_VIEWPORT = 320

/** 表格容器：底栏高度固定，表格自己滚（表头 sticky 才有意义）。 */
const ROOT_STYLE = 'display:flex;flex-direction:column;height:100%;min-height:0;flex:1 1 auto'
const TABS_STYLE =
  'display:flex;align-items:flex-end;gap:2px;padding:0 8px;border-bottom:1px solid var(--bio-line);' +
  'background:var(--bio-panel);flex:0 0 30px'
const CONTENT_STYLE = 'flex:1 1 auto;min-height:0;overflow:auto;background:var(--bio-bg)'
// 分量选择行：与标签条同一底色，高度固定（表格内容区仍由 flex 给出上界，
// 否则虚拟列表会被内容撑到 count×rowHeight）。横向可滚：窄窗口下七个按钮
// 不折行、不挤压表格。
const COMPONENT_PICKER_STYLE =
  'display:flex;align-items:center;gap:2px;padding:4px 8px;border-bottom:1px solid var(--bio-table-line);' +
  'background:var(--bio-field);flex:0 0 auto;overflow-x:auto;white-space:nowrap'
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
 * 构件长度（米）：只有杆件有"杆长"。
 *
 * - 面：两个 `points` 是**对角角点**，量它不是长度；
 * - 体块：端部锚点只是"能施加支座/结点荷载的那个结点"，两锚点间距离是体块的
 *   对角线长度，不是构件长度。体块后接 `vertices[0]` / `vertices[last]` 回退，
 *   因此这里显式返回 `undefined`，绝不把对角线显示成 L。
 */
export function memberLength(member) {
  if (isSurfaceKind(member?.kind) || member?.kind === 'solid') return undefined
  // 框架的 `points` 是几何来源；走 memberAnchorPoints 是为了不再散落"直接读
  // member.points"的假设（缺 points 的体块在其它入口也复用同一函数）。
  const points = memberAnchorPoints(member) ?? []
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
      problem: t('workbench.tables.no-frame-forces'),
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
      problem: t('workbench.tables.stage-missing', { id: String(stageId) }),
    }
  }
  return { activeIds: active.memberIds, stage: active.stage, problem: null }
}

/** 当前"按定义过滤"的规范化结果；没有 / 畸形时返回 `null`（不过滤）。 */
export function definitionFilterOf(view) {
  const filter = view?.definitionFilter
  if (filter === null || typeof filter !== 'object') return null
  const kind = filter.kind === 'section' || filter.kind === 'material' ? filter.kind : undefined
  const id = finiteNumber(filter.id)
  if (kind === undefined || id === undefined) return null
  return { kind, id }
}

/** 一根构件是否引用过滤中的定义（只看文档层的 `sectionId/materialId`）。 */
function memberUsesDefinition(member, filter) {
  const key = filter.kind === 'section' ? 'sectionId' : 'materialId'
  return finiteNumber(member?.[key]) === filter.id
}

/** 当前"按编组过滤"的规范化结果；没有 / 畸形时返回 `null`（不过滤）。 */
export function groupFilterOf(view) {
  const filter = view?.groupFilter
  if (filter === null || typeof filter !== 'object') return null
  const id = finiteNumber(filter.id)
  return id === undefined ? null : { id }
}

/** 一根构件是否属于过滤中的通用编组（成员关系只读构件侧 `groupIds`）。 */
function memberInGroup(member, filter) {
  return Array.isArray(member?.groupIds) && member.groupIds.some((id) => finiteNumber(id) === filter.id)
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
    // 体块的单元类型由顶点数决定（hex8 / tet4）：这是"体块派生成什么"的
    // 第一手信息，放在类型列旁边；框架/面显示 —。
    { key: 'element', label: t('workbench.tables.col.element'), width: '9%' },
    { key: 'section', label: t('workbench.section'), width: '13%' },
    { key: 'material', label: t('workbench.material'), width: '9%' },
    { key: 'beta', label: 'β', numeric: true, width: '5%' },
    { key: 'length', label: 'L / m', numeric: true, width: '6%' },
    // 没有内力列（审计条目 ④）：构件表回答"这是什么"，内力归结果表。
    { key: 'status', label: t('workbench.status'), width: '10%' },
  ]

  if (document === null || document === undefined) {
    return emptyTableModel(columns, {
      title: t('workbench.no-project-document-open'),
      hint: t('workbench.tables.member-hint'),
    })
  }

  const filter = stageFilterOf(view)
  // 不分阶段时 filterMembersByStage 原样返回（不复制 10 万项数组）。
  const stageMembers = filterMembersByStage(asArray(document.members), filter.activeIds)
  // 「点截面/材料行」的过滤：与阶段过滤**取交集**（两个都是用户显式设的视图
  // 约束，谁都不是另一个的默认值）。没有过滤时原样返回，不复制数组。
  const definitionFilter = definitionFilterOf(view)
  const groupFilter = groupFilterOf(view)
  // 三种视图约束取交集（阶段 / 定义 / 编组）。与定义过滤同一取舍：后设的
  // 过滤会清掉前者（见 store.selectDefinition / selectGroup），所以正常操作下
  // 不会出现两条过滤条同时存在；这里仍按交集处理，避免畸形状态显示错行。
  // 没有过滤时**不复制**构件数组（10 万构件时每次重画都复制一遍是纯浪费）。
  const members =
    definitionFilter === null && groupFilter === null
      ? stageMembers
      : stageMembers.filter(
          (member) =>
            (definitionFilter === null || memberUsesDefinition(member, definitionFilter)) &&
            (groupFilter === null || memberInGroup(member, groupFilter)),
        )
  const rowCount = members.length

  const selection = view?.selection
  const selectedId =
    selection?.kind === 'member' && finiteNumber(selection.id) !== undefined
      ? selection.id
      : undefined

  const issueIndex = createMemberIssueIndex(view?.documentIssues)
  const issuesProvided = view?.documentIssues !== undefined

  const buildRow = (index) => {
    const member = members[index]
    const id = finiteNumber(member?.id)

    let counts
    if (id !== undefined && issueIndex !== undefined) {
      counts = issueIndex.get(id) ?? { error: 0, warning: 0 }
    }
    let status = '—'
    let statusTitle = t('workbench.tables.status-unknown')
    if (counts !== undefined) {
      if (counts.error > 0) {
        status = t('workbench.tables.status-errors', { count: counts.error })
        statusTitle = t('workbench.tables.status-errors-title', { count: counts.error })
      } else if (counts.warning > 0) {
        status = t('workbench.tables.status-warnings', { count: counts.warning })
        statusTitle = t('workbench.tables.status-warnings-title', { count: counts.warning })
      } else {
        status = 'OK'
        statusTitle = t('workbench.tables.status-ok-title')
      }
    }

    const length = memberLength(member)
    const elementType = elementTypeLabel(member)
    // "会派生成什么"：体块按顶点数（hex8 / tet4），面按角点数 + 刚度行为
    // （shell3 / shell4 / plate4 / membrane4）；框架与只导荷面没有单元可show，
    // 显示 —（不是 0 个，也不是"未知"）。
    const elementCount =
      member?.kind === 'solid'
        ? solidVertexCount(member)
        : member?.kind === 'surface'
          ? surfaceCornerCountOf(member)
          : 0
    const elementCell =
      elementType === undefined
        ? member?.kind === 'solid'
          ? t('workbench.tables.element-invalid', { count: String(solidVertexCount(member)) })
          : '—'
        : `${elementType} · ${String(elementCount)}`
    return {
      id: id ?? 0,
      kind: 'member',
      selected: selectedId !== undefined && id === selectedId,
      cells: [
        { text: id === undefined ? '#' : `#${String(id)}` },
        { text: memberKindLabel(member), tone: memberKindTone(member) },
        { text: elementCell },
        { text: sectionLabel(document, member) },
        { text: materialLabel(document, member) },
        { text: betaText(member), numeric: true },
        {
          text: length === undefined ? '—' : toDisplayMemberLength(length),
          numeric: true,
        },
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
      t('workbench.tree.summary-selection', { members: selectedMemberCount }) +
        (selectedNodeCount > 0
          ? t('workbench.tree.summary-selection-nodes', { count: selectedNodeCount })
          : '') +
        t('workbench.tables.selection-suffix'),
    )
  }
  if (filter.problem !== null) notes.push(filter.problem)
  if (rowCount > 0) {
    // 内力列已移除（审计条目 ④）：构件表不再需要"为什么内力是 —"以及
    // 六类分量局部轴的说明——这些口径留在结果表（最大弯矩）与
    // summarizeMemberForces 的文档里。
    if (!issuesProvided) {
      notes.push(t('workbench.tables.status-missing-note'))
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
        ? groupFilter !== null
          ? {
              title: t('workbench.tables.empty-group-title'),
              hint: t('workbench.tables.empty-group-hint'),
            }
          : definitionFilter !== null
          ? {
              title: t('workbench.tables.empty-definition-title'),
              hint: t('workbench.tables.empty-definition-hint'),
            }
          : filter.activeIds !== null
            ? {
                title: t('workbench.tables.empty-stage-title'),
                hint: t('workbench.tables.empty-stage-hint'),
              }
            : {
                title: t('workbench.no-members-in-the-document'),
                hint: t('workbench.tables.empty-members-hint'),
              }
        : undefined,
    // 供底栏过滤条读：与阶段过滤不同，定义 / 编组过滤需要一句话说明"正在过滤什么"。
    definitionFilter,
    groupFilter,
  })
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
          ? t('workbench.tables.node-index', {
              index: Math.floor(displacement.translation.componentIndex / dofs) + 1,
            })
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
        { text: moment === undefined ? '—' : t('workbench.tables.element-id', { id: String(moment.elementId) }) },
        { text: reactionValue, numeric: true },
      ],
    }
  }

  const rowCount = entries.length
  const notes = []
  if (rowCount === 0) {
    notes.push(t('workbench.results.no-case-results'))
  }
  if (typeof run.caseName === 'string') {
    notes.push(t('workbench.results.only-case', { case: run.caseName }))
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
      notes.push(t('workbench.tables.moment-missing-note'))
    }
  }
  notes.push(t('workbench.tables.location-note'))
  // 体块模型没有实体应力（例如这次只算了组合 / 非静力工况）：在总览里说明
  // "实体应力只在单工况里"，否则用户会去「实体应力」里找组合那一行、找不到就
  // 以为结果丢了。
  if (hasSolidStressResults(view) === false && documentHasSolidMembers(view)) {
    notes.push(t('workbench.tables.solid-stress-combination-note'))
  }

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

/**
 * 分量读数：SI 值 → 工程单位的数值文本（单位另占一列，这里只给数）。
 *
 * 换算与归零规则都抄 `units.js` 的 `scaledText`/`displayNumber`：
 *  - 力 N → kN（÷1000）、力矩 N·m → kN·m（÷1000）、位移 m → mm（×1000）；
 *  - `|SI| < 1e-9` 的非零残差显示 `0.000`，阈值按**换算前**的 SI 值判定
 *    （换算后再比会让同一条规则在不同量纲下不一致）；
 *  - 3 位有效数字（结果读数的统一显示规则，见 `displayNumber`）；
 *  - 非有限值原样标 `NaN` / `Infinity`，缺值 `—`——都不归零。
 *
 * @param {unknown} value SI 数值
 * @param {string} component 分量 id
 * @returns {string}
 */
export function componentValueText(value, component) {
  if (typeof value !== 'number') return '—'
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
  const kind = componentKind(component)
  if (kind === null) return '—'
  if (value !== 0 && isNegligible(value)) return displayNumber(0)
  const scaled = kind === 'displacement' ? value * 1000 : value / 1000
  return displayNumber(scaled)
}

/**
 * 「按分量」结果表的行数据缓存：同一份 results 反复重绘时不重扫 29,400 行。
 *
 * 为什么要缓存：底栏面板订阅 store，**任何**状态变化（包括点一行、切选中）
 * 都会重画整块；而这张表每次要重新解析每工况 9800 段端力、按构件取极值、
 * 再排序 29,400 行。数据没变时重复做完全是白付。键用 `cases` 对象本身
 * （WeakMap，新求解=新对象=自动失效），再核对映射引用与 dofs。
 *
 * 缓存的是**行数据**（`entries`），不是 DOM；`cells` 仍按需构造，虚拟列表
 * 与"只渲染可视行"的性质不变。
 */
const componentResultRowsCache = new WeakMap()

function componentResultRows(cases, memberToElements, component, dofs) {
  let byComponent = componentResultRowsCache.get(cases)
  if (byComponent === undefined) {
    byComponent = new Map()
    componentResultRowsCache.set(cases, byComponent)
  }
  const cached = byComponent.get(component)
  if (
    cached !== undefined &&
    cached.memberToElements === memberToElements &&
    cached.dofs === dofs
  ) {
    return cached
  }

  const entries = []
  let skipped = 0
  const problems = []
  for (const [name, caseResult] of Object.entries(cases)) {
    const report = componentExtremesReport(caseResult, memberToElements, component, { dofs })
    skipped += report.skipped
    if (report.problem !== null && !problems.includes(report.problem)) {
      problems.push(report.problem)
    }
    // 行对象归本次构建所有，直接挂上工况名（不再逐行展开复制 29,400 个对象：
    // 这是内层循环最大的一笔分配，GC 压力比排序本身还高）。
    for (const row of report.rows) {
      row.caseName = name
      entries.push(row)
    }
  }

  // 排序的比较器在 29,400 行上是热点。`localeCompare` 每次比较都要走 ICU，
  // 而工况名只有寥寥几个：先给工况名排一次序（仍按 localeCompare），比较器
  // 只比序号。语义不变——同 absValue、同构件时仍按工况名的本地排序决定先后。
  const caseNames = [...new Set(entries.map((entry) => entry.caseName))]
  caseNames.sort((left, right) => left.localeCompare(right))
  const caseRank = new Map(caseNames.map((name, index) => [name, index]))
  entries.sort(
    (left, right) =>
      right.absValue - left.absValue ||
      (left.memberId ?? 0) - (right.memberId ?? 0) ||
      (caseRank.get(left.caseName) ?? 0) - (caseRank.get(right.caseName) ?? 0),
  )

  const result = { entries, skipped, problems, memberToElements, dofs }
  byComponent.set(component, result)
  return result
}

/**
 * 纯函数：视图状态 + 分量 → 「按分量」结果表（按需构造行）。
 *
 * 列固定为 `构件 | 工况 | 端 | 值 | 单位`；每个工况调用一次
 * `componentExtremesReport`（按构件取绝对值最大的杆端），再按 `absValue`
 * 全局降序——最大值永远在第一行，用户不用找。
 *
 * 行集合本身是一次 `O(构件 × 单元)` 扫描（与构件表过滤同一量级）；`cells`
 * 仍按需构造，DOM 侧继续走虚拟列表（千级/十万级构件都不会一次铺满 DOM）。
 * 行数据本身按 `cases` 对象缓存（见 {@link componentResultRows}）。
 */
export function buildComponentResultTable(view, component, range) {
  const columns = [
    { key: 'member', label: t('workbench.tables.col.member'), width: '18%' },
    { key: 'case', label: t('workbench.case'), width: '18%' },
    { key: 'end', label: t('workbench.tables.col.end'), width: '10%' },
    { key: 'value', label: t('workbench.tables.col.value'), numeric: true, width: '34%' },
    { key: 'unit', label: t('workbench.tables.col.unit'), width: '20%' },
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
      hint: t('workbench.tables.component-unsolved-hint'),
    })
  }
  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return emptyTableModel(columns, {
      title: t('workbench.incomplete-result-data'),
      hint: t('workbench.tables.results-invalid-hint'),
    })
  }
  if (!RESULT_COMPONENTS.includes(component)) {
    return emptyTableModel(columns, {
      title: t('workbench.tables.component-unknown', { component: String(component) }),
      hint: t('workbench.tables.component-empty-hint'),
    })
  }

  const memberToElements = view?.memberToElements
  const dofs = run?.dofs
  const { entries, skipped, problems } = componentResultRows(
    cases,
    memberToElements,
    component,
    dofs,
  )

  const unit = componentUnitSymbol(component)
  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    const memberId = entry.memberId
    return {
      id: `${entry.caseName}:${memberId ?? '-'}:${entry.elementId ?? '-'}:${entry.end ?? '-'}`,
      kind: 'result-component',
      selected: false,
      memberId: memberId ?? undefined,
      cells: [
        {
          // `#id` 与构件表同一写法（`#3`），不翻译。
          text: memberId === null ? '—' : `#${memberId}`,
        },
        { text: entry.caseName },
        { text: entry.end === null ? '—' : entry.end },
        { text: componentValueText(entry.value, component), numeric: true },
        { text: unit },
      ],
    }
  }

  const notes = []
  if (entries.length > 0) {
    notes.push(t('workbench.tables.component-note', { count: entries.length }))
  }
  if (skipped > 0) {
    notes.push(t('workbench.tables.component-skipped', { count: skipped }))
  }
  if (component === 'displacement') {
    notes.push(t('workbench.tables.component-displacement-note'))
  }
  if (typeof run.caseName === 'string') {
    notes.push(t('workbench.results.only-case', { case: run.caseName }))
  }

  const rowCount = entries.length
  return tableModel(columns, rowCount, buildRow, range, {
    note: notes.join(' '),
    empty:
      rowCount === 0
        ? {
            title:
              problems.length > 0
                ? problems[0]
                : t('workbench.tables.component-empty-title'),
            hint: t('workbench.tables.component-empty-hint'),
          }
        : undefined,
  })
}

/**
 * 应力读数（Pa）→ 表格数值文本。
 *
 * 与结果表的其它读数同一套取舍：非有限值原样标 `NaN` / `Infinity`；非零但小到
 * 显示阈值的残差写成 `0.000`；其余 3 位有效数字（Pa 量级走科学计数法，例如
 * `1.23e6`，比 `1230000` 更好读）。单位在表头写一次，单元格只放数。
 */
export function solidStressText(value) {
  if (typeof value !== 'number') return '—'
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
  if (value !== 0 && isNegligible(value)) return displayNumber(0)
  return formatEngineeringNumber(value, 3)
}

/**
 * 等效塑性应变读数（无量纲）→ 表格文本。
 *
 * 与应力不同，εp 很小（常见 1e-4～1e-2）且没有单位，3 位有效数字 +
 * 工程计数法比固定小数位好读；`undefined`（线性实体）显示 `—`，`0` 显示 `0`。
 */
export function equivalentPlasticStrainText(value) {
  if (typeof value !== 'number') return '—'
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
  if (Object.is(value, -0) || value === 0) return '0'
  return formatEngineeringNumber(value, 3)
}

/** 一个工况结果里的实体应力条目（畸形条目跳过，不抛异常）。 */
function solidStressEntriesOf(cases) {
  const entries = []
  for (const [caseName, caseResult] of Object.entries(cases)) {
    const stresses = Array.isArray(caseResult?.solidStresses) ? caseResult.solidStresses : []
    for (const stress of stresses) {
      if (stress === null || typeof stress !== 'object') continue
      if (typeof stress.element !== 'number' || !Number.isFinite(stress.element)) continue
      entries.push({ caseName, stress })
    }
    // P5.2：hex8-tl 没有应力恢复 → 作为「跳过行」列出（kind + 原因），数值留空。
    // **不**显示成 0：那会让用户以为大变形单元的应力真的为零。
    const skipped = Array.isArray(caseResult?.solidStressesSkipped)
      ? caseResult.solidStressesSkipped
      : []
    for (const skip of skipped) {
      if (skip === null || typeof skip !== 'object') continue
      if (typeof skip.element !== 'number' || !Number.isFinite(skip.element)) continue
      entries.push({ caseName, skipped: skip })
    }
  }
  // 工况顺序保持结果里的顺序（与状态表一致）；同一工况内按单元 id 升序，
  // 这样"第 1 个单元"永远是第 1 行，不随求解器导出顺序漂移。
  // 先给工况名建 rank 表：比较器里 `Object.keys().indexOf` 是 O(n²)。
  const caseRank = new Map(Object.keys(cases).map((name, index) => [name, index]))
  const elementOf = (entry) => entry.stress?.element ?? entry.skipped?.element ?? 0
  entries.sort(
    (left, right) =>
      (caseRank.get(left.caseName) ?? 0) - (caseRank.get(right.caseName) ?? 0) ||
      elementOf(left) - elementOf(right),
  )
  return entries
}

/**
 * 纯函数：视图状态 → **实体应力**结果表（每单元 max von Mises + 6 个分量）。
 *
 * ## 为什么只在"有 solidStresses 的结果"里出现
 *
 * `CaseResult.solidStresses` 只在单工况线性静力结果里被导出（P5.1）；组合结果
 * **不叠加应力**，模态 / 时程等路径也不输出。没有该字段时本表给空态并说明
 * 原因，而不是把"没算应力"画成一行零——那会让用户以为应力为零。
 *
 * ## 数值口径
 *
 * 全部是 Pa、拉为正。`maxVonMises` 取全部积分点与重心的最大值；6 个分量取
 * `centroid`（参数原点处的代表值），顺序 `[σxx, σyy, σzz, τxy, τyz, τzx]`。
 * P5.1 不做结点平均 / 等值面（P5.2）。
 */
export function buildSolidStressTable(view, range) {
  const columns = [
    { key: 'case', label: t('workbench.case'), width: '9%' },
    { key: 'element', label: t('workbench.tables.col.element-id'), width: '7%' },
    { key: 'kind', label: t('workbench.tables.col.element-kind'), width: '8%' },
    { key: 'max', label: t('workbench.tables.col.solid-max'), numeric: true, width: '10%' },
    // P5.2b：材料非线性（hex8-j2）的等效塑性应变与塑性标记；线性实体这两列显示 —。
    { key: 'eps-p', label: t('workbench.tables.col.solid-eps-p'), numeric: true, width: '9%' },
    { key: 'plastic', label: t('workbench.tables.col.solid-plastic'), numeric: false, width: '7%' },
    ...SOLID_STRESS_COMPONENTS.map((component) => ({
      key: component.key,
      label: t(`workbench.tables.col.${component.key}`),
      numeric: true,
      width: '8.3%',
    })),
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
      hint: t('workbench.tables.solid-stress-unsolved-hint'),
    })
  }
  const cases = run?.result?.cases
  if (cases === null || cases === undefined || typeof cases !== 'object') {
    return emptyTableModel(columns, {
      title: t('workbench.incomplete-result-data'),
      hint: t('workbench.tables.results-invalid-hint'),
    })
  }

  const entries = solidStressEntriesOf(cases)
  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    if (entry.skipped !== undefined) {
      const skip = entry.skipped
      return {
        id: `${entry.caseName}:${String(skip.element)}`,
        kind: 'solid-stress',
        selected: false,
        cells: [
          { text: entry.caseName },
          { text: `#${String(skip.element)}` },
          { text: typeof skip.kind === 'string' ? skip.kind : '—' },
          { text: t('workbench.tables.solid-stress-skipped'), numeric: false },
          { text: '—', numeric: true },
          { text: '—', numeric: false },
          ...SOLID_STRESS_COMPONENTS.map(() => ({ text: '—', numeric: true })),
        ],
      }
    }
    const stress = entry.stress
    const centroid = stress.centroid
    const sigma = Array.isArray(centroid?.sigma) ? centroid.sigma : []
    return {
      id: `${entry.caseName}:${String(stress.element)}`,
      kind: 'solid-stress',
      selected: false,
      cells: [
        { text: entry.caseName },
        { text: `#${String(stress.element)}` },
        { text: typeof stress.kind === 'string' ? stress.kind : '—' },
        { text: solidStressText(stress.maxVonMises), numeric: true },
        {
          text: equivalentPlasticStrainText(stress.maxEquivalentPlasticStrain),
          numeric: true,
        },
        {
          // 线性实体没有塑性字段 → —（不适用）；hex8_j2 弹性点 0 / 弹性。
          text:
            typeof stress.plastic === 'boolean'
              ? t(
                  stress.plastic
                    ? 'workbench.tables.solid-plastic-yes'
                    : 'workbench.tables.solid-plastic-no',
                )
              : '—',
          numeric: false,
        },
        ...SOLID_STRESS_COMPONENTS.map((component) => ({
          text: solidStressText(sigma[component.index]),
          numeric: true,
        })),
      ],
    }
  }

  // 组合结果**不叠加应力**：应力表只列带 solidStresses 的单工况结果。快照里
  // 组合与工况被合并成同一张 cases 表（没有 stress 的条目自然不进本表），所以
  // 这里不需要区分名称，直接把口径写清楚，避免用户找不到组合行以为结果丢了。
  const notes = []
  const hasStress = entries.some((entry) => entry.stress !== undefined)
  const hasSkipped = entries.some((entry) => entry.skipped !== undefined)
  // 只有 skipped 行（hex8-tl 的非线性结果）时，不再重复"组合不叠加应力"这类
  // 只对真应力表有意义的说明——底栏高度有限，多一行说明就把行挤出可视区。
  if (hasStress) notes.push(t('workbench.tables.solid-stress-note'))
  if (hasStress) notes.push(t('workbench.tables.solid-stress-combination-note'))
  if (hasSkipped) notes.push(t('workbench.tables.solid-stress-skipped-note'))
  if (typeof run.caseName === 'string') {
    notes.push(t('workbench.results.only-case', { case: run.caseName }))
  }

  const rowCount = entries.length
  return tableModel(columns, rowCount, buildRow, range, {
    note: notes.join(' '),
    empty:
      rowCount === 0
        ? {
            title: t('workbench.tables.solid-stress-empty-title'),
            hint: t('workbench.tables.solid-stress-empty-hint'),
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

  const issues = view?.documentIssues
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
    // 体块诊断（solid-* / member-vertices-*）：code 列保留机器可读原文（可引用、
    // 可搜索），title 补一句人话名 + 服务端原文。没有映射的码不硬猜。
    const codeTitle = isSolidIssueCode(code)
      ? `${solidIssueCodeText(code)}\n${message}`
      : message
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
      type: t('workbench.tables.nodal-load'),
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
    // 梯形 / 三角形：i 端与 j 端集度都要能看见（只显示 q 会让用户以为整根是均布）。
    const q2 = finiteNumber(load.q2)
    const q1Text = toDisplayLineLoad(load.q)
    return {
      type: t('workbench.line-load'),
      component: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      value: q2 === undefined ? q1Text : `${q1Text} / ${toDisplayLineLoad(q2)}`,
    }
  }
  if (load.kind === 'surface') {
    return {
      type: t('workbench.area-load'),
      component: labelFor(LOAD_DIRECTION_LABELS, load.direction),
      value: toDisplaySurfaceLoad(load.q),
    }
  }
  if (load.kind === 'face-pressure') {
    return {
      type: t('workbench.face-pressure-load'),
      component: `面 ${Number.isInteger(load.face) ? load.face : '?'}（外法向）`,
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
  if (load.kind === 'strain') {
    return {
      type: t('workbench.strain-load'),
      component: 'eps0',
      // 应变无量纲；保留 6 位有效数字，科学计数法由 formatNumber 统一处理。
      value: formatNumber(load.eps0),
    }
  }
  if (load.kind === 'displacement') {
    // 强制节点位移：挑第一个有值的分量显示；平动 m、转动 rad（不做工程单位换算）。
    const components = load.components ?? {}
    const key = ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'].find(
      (candidate) => finiteNumber(components[candidate]) !== undefined,
    )
    const value = key === undefined ? undefined : components[key]
    return {
      type: t('workbench.displacement-load'),
      component: key ?? '—',
      value:
        value === undefined
          ? '—'
          : `${formatNumber(value)} ${key.startsWith('r') ? 'rad' : 'm'}`,
    }
  }
  return { type: t('workbench.tables.unknown-load-type', { kind: String(load.kind) }), component: '—', value: '—' }
}

/** 局部数值格式：温度荷载的 K 值不在 units.js 的工程量纲里，这里只做紧凑显示。 */
function formatNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(Number(value.toPrecision(6)))
    : '—'
}

/**
 * 纯函数：视图状态 → **荷载表**（只读 + 删除按钮；逐条编辑入口已随右栏荷载面板移除）。
 *
 * 列出**所有样式下的所有荷载**（样式 / 目标 / 类型 / 分量 / 数值 / 操作）。
 * 为什么要有这张表：旧右栏荷载面板按样式分组阅读，查"这根梁上到底有哪些荷载"
 * 要翻遍所有样式；底栏给一张平表，才能按目标构件扫一眼。
 *
 * 删除按钮是表里的唯一写操作。编辑不在这里做：一条荷载的字段（类型 / 方向 /
 * 数值）是成套的，表格里逐格改会绕过 `loadDraftErrors` 的跨字段校验
 * （例如面荷载只能落在板墙上）；需要改参数时删除后用功能区「荷载」页对应的「节点荷载 / 框架荷载 / 面荷载」重加。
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
      hint: t('workbench.tables.loads-hint'),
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

  // 构件 id → 构件：行里要显示荷载目标的构件种类。原实现每行
  // `asArray(document.members).find(...)`，2450 条荷载 × 9800 根构件约 2400 万次
  // 比较（每次重画都重付一遍）。这里一次建表、逐行 O(1)；同 id 重复时取**第一条**
  // （与 `find` 语义一致），非有限 id 不建索引（原 find 也不可能命中）。
  const membersById = new Map()
  for (const candidate of asArray(document.members)) {
    const id = finiteNumber(candidate?.id)
    if (id !== undefined && !membersById.has(id)) membersById.set(id, candidate)
  }

  const buildRow = (index) => {
    const entry = entries[index]
    if (entry === undefined) return undefined
    const pattern = entry.pattern
    const patternId = finiteNumber(pattern?.id)
    const load = entry.load
    const memberId = finiteNumber(load?.member)
    const member = memberId === undefined ? undefined : membersById.get(memberId)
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
          text: t('workbench.tables.pattern-cell', {
            name: String(pattern?.name ?? t('workbench.loads.unnamed-pattern')),
            id: String(patternId ?? '?'),
            kind: labelFor(LOAD_CASE_KIND_LABELS, pattern?.kind),
          }),
        },
        {
          text:
            member === undefined
              ? t('workbench.tables.member-missing', { id: String(memberId ?? '?') })
              : t('workbench.tables.member-named', {
                  id: String(memberId),
                  kind: memberKindLabel(member),
                }),
        },
        { text: cells.type },
        { text: cells.component },
        { text: cells.value, numeric: true },
        {
          text: '',
          action: {
            label: t('workbench.delete'),
            title: t('workbench.tables.delete-load-title'),
            run: () =>
              view?.ui?.deleteLoad?.(
                patternId,
                entry.index,
                t('workbench.tables.load-description', {
                  pattern: String(pattern?.name ?? t('workbench.pattern')),
                  id: String(patternId ?? '?'),
                  index: entry.index + 1,
                }),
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
        : t('workbench.tables.loads-note', {
            count: rowCount,
            patterns: asArray(document.patterns).length,
          }),
    empty:
      rowCount === 0
        ? {
            title: t('workbench.no-loads-yet'),
            hint: t('workbench.tables.loads-empty-hint'),
          }
        : undefined,
  })
}

/**
 * 按标签构建当前表；未知标签回退到构件表。
 *
 * `range` 是上一帧虚拟列表的可见窗口，用于预取（不改变按需构造的性质）。
 * `component` 只在结果标签下有意义：缺省或 `overview` 时是原来的"每工况极值"
 * 总览，其余值走「按分量」视图（列集合不同，所以不是同一张表的过滤）。
 */
export function buildTables(view, activeTab, range, component) {
  if (activeTab === 'results') {
    if (component === SOLID_STRESS_COMPONENT) return buildSolidStressTable(view, range)
    return component === undefined || component === RESULT_COMPONENT_OVERVIEW
      ? buildResultTable(view, range)
      : buildComponentResultTable(view, component, range)
  }
  // 只有结果标签才构建结果表：按分量视图是一次 O(构件 × 单元) 扫描，不能让
  // 构件表/荷载表的每次重绘都白付这笔钱（10 万构件时是明显卡顿）。
  return activeTab === 'loads'
    ? buildLoadTable(view, range)
    : activeTab === 'issues'
      ? buildIssueTable(view, range)
      : activeTab === 'messages'
        ? buildMessageTable(view, range)
        : buildMemberTable(view, range)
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
            ';border-bottom:none;border-radius:6px 6px 0 0;cursor:pointer;font-size:12px;' +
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

/**
 * 「结果表」顶部的分量选择行（只在结果标签下渲染）。
 *
 * 用分段按钮而不是下拉：七个分量在一屏内能放下，按钮上的文字就是"点它会看到
 * 什么"；下拉要把选项展开一次，且原生 `<select>` 的样式与表格风格难对齐。
 *
 * 文案在渲染时求值（`t(option.key)`）：切语言后面板重渲染就跟着换，不在模块
 * 加载时冻结。选中态用 `is-active` 与底色区分，不靠禁用态（禁用会被读成坏了）。
 */
function renderComponentPicker(view, activeComponent) {
  return h(
    'div',
    { class: 'bio-table-components', style: COMPONENT_PICKER_STYLE },
    ...resultComponentOptions(view).map((option) => {
      const active = option.id === activeComponent
      return h(
        'div',
        {
          class: `bio-table-component${active ? ' is-active' : ''}`,
          style:
            'padding:2px 9px;border:1px solid ' +
            (active ? 'var(--bio-accent-border)' : 'transparent') +
            ';border-radius:4px;cursor:pointer;font-size:11.5px;white-space:nowrap;' +
            'background:' +
            (active ? 'var(--bio-row)' : 'transparent') +
            ';color:' +
            (active ? 'var(--bio-text)' : 'var(--bio-muted)'),
          dataset: { component: option.id },
          onClick: () => view?.ui?.setResultComponent?.(option.id),
        },
        t(option.key),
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

/**
 * 构件表顶部的「过滤中：截面 400×400（2 根） · 清除」条。
 *
 * 只在**构件表**下出现，且只在点过截面/材料行后出现——非过滤态不占一行高度
 * （底栏只有 148px）。计数取**过滤后的行数**（阶段过滤也生效时与表里行数一致，
 * 不会出现"条上写 2 根、表里 1 行"）。清除只撤过滤、不动选择：画布仍高亮那
 * N 根，用户还能继续看属性。
 */
function renderDefinitionFilterBar(view, table, filter) {
  const document = view?.document
  const label =
    filter.kind === 'section'
      ? sectionDefinitionLabel(document, filter.id)
      : materialDefinitionLabel(document, filter.id)
  const kindLabel = t(
    filter.kind === 'section'
      ? 'workbench.tables.definition-kind-section'
      : 'workbench.tables.definition-kind-material',
  )
  return h(
    'div',
    {
      class: 'bio-table-definition-filter',
      dataset: { definitionFilter: filter.kind },
      style:
        'display:flex;align-items:center;gap:8px;margin:2px 8px 0;padding:3px 8px;' +
        'border:1px solid var(--bio-accent-border);border-radius:4px;background:var(--bio-sel);' +
        'color:var(--bio-accent-text);font-size:11.5px;flex:none',
    },
    h(
      'span',
      {
        style: 'flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap',
      },
      t('workbench.tables.definition-filter', {
        kind: kindLabel,
        label,
        count: table.rowCount,
      }),
    ),
    // 分隔符单独一个 span：两段文字在 flex 里各有 gap，但纯文本读取时不会
    // 自动出现分隔——验收/读屏要看到与设计一致的「 · 」。
    h('span', { style: 'flex:none;color:var(--bio-muted)' }, ' · '),
    h(
      'span',
      {
        style: 'flex:none;cursor:pointer;color:var(--bio-accent);text-decoration:underline dotted',
        dataset: { action: 'clear-definition-filter' },
        onClick: () => view?.onClearDefinitionFilter?.(),
      },
      t('workbench.tables.definition-filter-clear'),
    ),
  )
}

/**
 * 构件表顶部的「过滤中：编组「X」（N 根） · 清除」条。
 *
 * 与定义过滤条同一语义（只撤过滤、不动选择），但**不写内联样式**：
 * 非原语路径只给类名（真实浏览器走 `buildGroupFilterBar` 的原语版本）；
 * 旧宿主少了这条装饰不影响"看到在过滤什么 + 能清除"。
 */
function renderGroupFilterBar(view, table, filter) {
  const document = view?.document
  const groups = Array.isArray(document?.groups) ? document.groups : []
  const group = groups.find((candidate) => finiteNumber(candidate?.id) === filter.id)
  const label =
    typeof group?.name === 'string' && group.name !== '' ? group.name : `#${filter.id}`
  return h(
    'div',
    {
      class: 'bio-table-group-filter',
      dataset: { groupFilter: String(filter.id) },
    },
    h(
      'span',
      { class: 'bio-table-group-filter-label' },
      t('workbench.tables.group-filter', { label, count: table.rowCount }),
    ),
    h('span', { class: 'bio-table-group-filter-separator' }, ' · '),
    h(
      'span',
      {
        class: 'bio-table-group-filter-clear',
        dataset: { action: 'clear-group-filter' },
        onClick: () => view?.onClearGroupFilter?.(),
      },
      t('workbench.tables.definition-filter-clear'),
    ),
  )
}

/** 在元素子树里按标签名找第一个后代（DOM 替身没有 querySelector）。 *//** 在元素子树里按标签名找第一个后代（DOM 替身没有 querySelector）。 */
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
        } else if (target.kind === 'result-component') {
          // 按分量的极值行：点一行把画布与属性面板带到这根构件（位移行没有
          // 构件归属，`memberId` 是 undefined，点了不选中任何东西）。
          if (Number.isInteger(target.memberId)) {
            view?.onSelect?.({ kind: 'member', id: target.memberId })
          }
        } else if (target.kind === 'issue' && target.selection !== undefined) {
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
      if (cell.action !== undefined) {
        // 操作列：按钮只建一次，点击时按**当前行**取 action（行是复用的，
        // 闭包里存旧行的 action 会把 A 行的删除按钮挂到 B 行上）。
        let actionButton = td.childNodes[0]
        if (actionButton === undefined || actionButton.nodeType !== 1) {
          actionButton = ownerDocument.createElement('button')
          actionButton.type = 'button'
          // 外观走注入的 token 样式（`.bio-table-action`）：行工厂在 10 万行
          // 复用时不重建按钮，样式放在 CSS 里也少一次每行 cssText 赋值。
          actionButton.className = 'bio-table-action'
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
        td.className = 'bio-table-action-cell'
        td.title = ''
        continue
      }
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

/* ───────────────────── P2：bio-ui 原语渲染 ─────────────────────
 *
 * 底栏四个标签的**工具条/空态/按钮/状态**走宿主注入的 `api.ui` 原语；表格主体
 * （`<table>` + 虚拟列表 `<tbody>`）保持原样——行复用、占位行、滚动位置都是
 * `virtual-list.js` 的契约，这一轮不重写。
 *
 * 与属性面板同一套策略：每次面板重绘重建工具条/按钮（数量少、监听器闭包捕获
 * 当次 `view`），下一次绘制前统一 `destroy()`；表格内容区/虚拟列表仍是唯一
 * 的 DOM 所有者。**没有** `api.ui` 的旧宿主走 `renderTables` 的旧分支。
 */

/** 本层用到的原语；缺一个就整块退回旧 DOM。 */
const TABLES_REQUIRED_PRIMITIVES = Object.freeze([
  'Button',
  'Card',
  'Spacer',
  'StatusChip',
  'Toolbar',
])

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
  flex: 0 0 30px;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 0 var(--bio-space-3);
  border-bottom: 1px solid var(--bio-line);
  background: var(--bio-panel);
}
.bio-tables-tab.bio-ui-btn {
  height: 26px;
  border-radius: var(--bio-radius-md) var(--bio-radius-md) 0 0;
  color: var(--bio-muted);
}
.bio-tables-tab.is-active.bio-ui-btn {
  margin-bottom: -1px;
  border-color: var(--bio-line);
  border-bottom-color: var(--bio-bg);
  background: var(--bio-bg);
  color: var(--bio-text);
}
.bio-tables-components.bio-ui-toolbar {
  flex: 0 0 auto;
  gap: 2px;
  padding: var(--bio-space-1) var(--bio-space-3);
  border-bottom: 1px solid var(--bio-table-line);
  background: var(--bio-field);
  overflow-x: auto;
  white-space: nowrap;
}
.bio-tables-component.bio-ui-btn {
  white-space: nowrap;
  color: var(--bio-muted);
}
.bio-tables-component.is-active.bio-ui-btn {
  border-color: var(--bio-line);
  background: var(--bio-row);
  color: var(--bio-text);
}
.bio-tables-filter.bio-ui-toolbar {
  flex: none;
  gap: var(--bio-space-2);
  margin: 2px var(--bio-space-3) 0;
  padding: 3px var(--bio-space-3);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-md);
  background: var(--bio-sel);
}
.bio-tables-filter .bio-ui-chip {
  max-width: 100%;
  border-color: transparent;
  background: transparent;
  color: var(--bio-accent-text);
}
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
.bio-table td.bio-table-action-cell { overflow: visible; text-align: center; }
.bio-table-spacer-cell { padding: 0; border: 0; height: 0; }
.bio-table-action {
  height: 18px;
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  cursor: pointer;
}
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
        className: active ? 'bio-table-tab bio-tables-tab is-active' : 'bio-table-tab bio-tables-tab',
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
      className: 'bio-tables-tabbar',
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

/** 结果表顶部的分量选择器：分段按钮（原语 Button ghost）。 */
function buildComponentPicker(ui, doc, view, activeComponent) {
  const buttons = resultComponentOptions(view).map((option) => {
    const active = option.id === activeComponent
    const button = ui.Button(
      {
        label: t(option.key),
        variant: 'ghost',
        size: 'sm',
        className: active ? 'bio-table-component bio-tables-component is-active' : 'bio-table-component bio-tables-component',
        onClick: () => view?.ui?.setResultComponent?.(option.id),
      },
      { doc },
    )
    button.element.dataset.component = option.id
    return button
  })
  const bar = ui.Toolbar(
    {
      ariaLabel: t('workbench.results-table'),
      className: 'bio-tables-components',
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

/** 「按定义过滤」条：StatusChip（状态）+ 清除按钮。 */
function buildDefinitionFilterBar(ui, doc, view, table, filter) {
  const document = view?.document
  const label =
    filter.kind === 'section'
      ? sectionDefinitionLabel(document, filter.id)
      : materialDefinitionLabel(document, filter.id)
  const kindLabel = t(
    filter.kind === 'section'
      ? 'workbench.tables.definition-kind-section'
      : 'workbench.tables.definition-kind-material',
  )
  const chip = ui.StatusChip(
    {
      text: t('workbench.tables.definition-filter', {
        kind: kindLabel,
        label,
        count: table.rowCount,
      }),
      tone: 'info',
      title: label,
    },
    { doc },
  )
  const spacer = ui.Spacer({}, { doc })
  const clear = ui.Button(
    {
      label: t('workbench.tables.definition-filter-clear'),
      variant: 'ghost',
      size: 'sm',
      onClick: () => view?.onClearDefinitionFilter?.(),
    },
    { doc },
  )
  clear.element.dataset.action = 'clear-definition-filter'
  const bar = ui.Toolbar(
    {
      ariaLabel: t('workbench.tables.definition-filter', {
        kind: kindLabel,
        label,
        count: table.rowCount,
      }),
      className: 'bio-tables-filter',
      children: [chip.element, spacer.element, clear.element],
    },
    { doc },
  )
  bar.element.dataset.definitionFilter = filter.kind
  return {
    element: bar.element,
    destroy() {
      chip.destroy()
      spacer.destroy()
      clear.destroy()
      bar.destroy()
    },
  }
}

/** 「按编组过滤」条：StatusChip（编组名 + 根数）+ 清除按钮。 */
function buildGroupFilterBar(ui, doc, view, table, filter) {
  const document = view?.document
  const groups = Array.isArray(document?.groups) ? document.groups : []
  const group = groups.find((candidate) => finiteNumber(candidate?.id) === filter.id)
  const label =
    typeof group?.name === 'string' && group.name !== '' ? group.name : `#${filter.id}`
  const text = t('workbench.tables.group-filter', { label, count: table.rowCount })
  const chip = ui.StatusChip({ text, tone: 'info', title: label }, { doc })
  const spacer = ui.Spacer({}, { doc })
  const clear = ui.Button(
    {
      label: t('workbench.tables.definition-filter-clear'),
      variant: 'ghost',
      size: 'sm',
      onClick: () => view?.onClearGroupFilter?.(),
    },
    { doc },
  )
  clear.element.dataset.action = 'clear-group-filter'
  const bar = ui.Toolbar(
    { ariaLabel: text, className: 'bio-tables-filter', children: [chip.element, spacer.element, clear.element] },
    { doc },
  )
  bar.element.dataset.groupFilter = String(filter.id)
  return {
    element: bar.element,
    destroy() {
      chip.destroy()
      spacer.destroy()
      clear.destroy()
      bar.destroy()
    },
  }
}

/** 空态：Card（标题 + 原因/下一步），替换原来的两行灰字。 *//** 空态：Card（标题 + 原因/下一步），替换原来的两行灰字。 */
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

/** 原语版底栏：工具条/空态/状态走原语，表格主体与虚拟列表不动。 */
function renderTablesWithPrimitives(view, ui, frame) {
  frame.beginPaint()
  const requested = view?.ui?.activeTab
  const activeTab = TABLE_TAB_SPECS.some((tab) => tab.id === requested) ? requested : 'members'
  const activeComponent =
    activeTab === 'results' && isResultTableComponent(view?.ui?.resultComponent)
      ? view.ui.resultComponent
      : RESULT_COMPONENT_OVERVIEW
  const range = view?.ui?.lastRange?.(activeTab)
  const table = buildTables(view, activeTab, range, activeComponent)

  return h(
    'section',
    {
      class: 'bio-bottom-tables',
      dataset: { tab: activeTab },
      ref: (slot) => ensureTablesStyles(view, slot.ownerDocument),
    },
    primitiveSlot(frame, (doc) => buildTabBar(ui, doc, view, activeTab)),
    activeTab === 'results'
      ? primitiveSlot(frame, (doc) => buildComponentPicker(ui, doc, view, activeComponent))
      : null,
    activeTab === 'members' && table.definitionFilter !== null && table.definitionFilter !== undefined
      ? primitiveSlot(frame, (doc) =>
          buildDefinitionFilterBar(ui, doc, view, table, table.definitionFilter),
        )
      : null,
    activeTab === 'members' && table.groupFilter !== null && table.groupFilter !== undefined
      ? primitiveSlot(frame, (doc) =>
          buildGroupFilterBar(ui, doc, view, table, table.groupFilter),
        )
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
        : renderTableShell(table),
    ),
  )
}

/** 纯函数：视图状态 → 底栏表格面板 vnode。 */
export function renderTables(view) {
  // 宿主提供 `api.ui` 时，工具条/空态/按钮走原语；表格主体与虚拟列表不动。
  const primitiveUi = resolveTablesPrimitiveUi(view)
  const primitiveFrame = view?.ui?.primitives
  if (primitiveUi !== undefined && primitiveFrame !== undefined) {
    return renderTablesWithPrimitives(view, primitiveUi, primitiveFrame)
  }

  const requested = view?.ui?.activeTab
  const activeTab = TABLE_TAB_SPECS.some((tab) => tab.id === requested) ? requested : 'members'
  // 分量是面板自己的界面状态（不进 store、不持久化）：只在结果标签下有意义。
  const activeComponent =
    activeTab === 'results' && isResultTableComponent(view?.ui?.resultComponent)
      ? view.ui.resultComponent
      : RESULT_COMPONENT_OVERVIEW
  const range = view?.ui?.lastRange?.(activeTab)
  const table = buildTables(view, activeTab, range, activeComponent)

  return h(
    'section',
    { class: 'bio-bottom-tables', dataset: { tab: activeTab }, style: ROOT_STYLE },
    renderTabStrip(view, activeTab),
    activeTab === 'results' ? renderComponentPicker(view, activeComponent) : null,
    activeTab === 'members' && table.definitionFilter !== null && table.definitionFilter !== undefined
      ? renderDefinitionFilterBar(view, table, table.definitionFilter)
      : null,
    activeTab === 'members' && table.groupFilter !== null && table.groupFilter !== undefined
      ? renderGroupFilterBar(view, table, table.groupFilter)
      : null,
    table.note === undefined || table.note === '' ? null : h('p', { style: NOTE_STYLE }, table.note),
    h(
      'div',
      {
        class: 'bio-table-content',
        style: CONTENT_STYLE,
        ref: (element) => {
          // 旧分支也用注入的 token 样式（行内按钮/单元格裁剪），避免两套观感。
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
function createTablesUi(repaint, store) {
  // 挂载前收到的切标签请求：面板第一次画出来时就落在请求的标签上
  // （否则"点结果表 → 面板刚挂载又回到构件表"）。
  const requested = takePendingTableTab()
  let activeTab = TABLE_TAB_SPECS.some((tab) => tab.id === requested) ? requested : 'members'
  /**
   * 结果表的分量选择（`overview` = 原来的每工况极值总览）。
   *
   * 与标签、滚动位置一样是**面板界面状态**：切到构件表再切回来仍保持；不写
   * localStorage（"上次看 M_z"不是用户需要跨会话恢复的偏好，写进去只会在
   * 换模型后打开一个空分量）。面板重挂（折叠/展开底栏）时回到总览。
   */
  let activeComponent = RESULT_COMPONENT_OVERVIEW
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
      if (!TABLE_TAB_SPECS.some((tab) => tab.id === next)) return false
      if (next === activeTab) return true
      activeTab = next
      repaint()
      return true
    },
    /** 结果表当前分量（`overview` 或 `RESULT_COMPONENTS` 之一）。 */
    get resultComponent() {
      return activeComponent
    },
    /**
     * 切结果表分量；返回是否接受了这次切换。
     *
     * 非法值一律拒绝（不落到某个默认分量上）；同一值不重画。结果表命令
     * （`struct.result.table`）切过来时保持当前分量——用户看的是"结果表"，
     * 不是"结果表的总览"。
     */
    setResultComponent(next) {
      if (!isResultTableComponent(next)) return false
      if (next === activeComponent) return true
      activeComponent = next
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
      // 模型锁：删除按钮仍然可点，点下去由通知条说明原因；不弹确认框、不发请求。
      if (!canEditModel(store?.state, 'table-edit')) {
        const message = blockedNotice('table-edit')
        store?.api?.notify?.(message, 'info')
        return false
      }
      // P155：确认走宿主消息对话框（api.ui.confirm），不再退回浏览器原生。
      const confirmFn = resolveConfirm(store?.api)
      if (
        confirmFn !== undefined &&
        (await confirmFn(t('workbench.tables.confirm-delete-load', { description }), {
          title: '删除荷载',
          detail: '可以用撤销恢复。',
          confirmLabel: '删除',
          tone: 'danger',
        })) !== true
      ) {
        return false
      }
      const source = store?.source
      if (source === null || source === undefined || typeof source.saveLoad !== 'function') {
        store?.api?.notify?.(
          t('workbench.tables.delete-load-unsupported'),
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
          result?.error?.message ?? t('workbench.tables.delete-load-failed'),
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
      store?.api?.setStatus?.(t('workbench.loads.load-deleted'))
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
    title: () => t('workbench.table'),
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
