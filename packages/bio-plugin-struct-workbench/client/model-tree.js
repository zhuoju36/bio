/**
 * 模型树面板（左栏）：按设计稿分十组，每组可折叠、带计数徽标。
 *
 * ```
 * 材料 / 截面 / 节点 / 构件 / 板·墙 / 支座 / 约束 / 预应力·索 /
 * 荷载（样式→工况→组合）/ 施工阶段
 * ```
 *
 * 「材料 / 截面」是**只读定义组**：行不可编辑/删除（编辑仍在功能区「定义」
 * 对话框），点击行选中引用它的构件并过滤底栏构件表——回答"某个截面被哪些
 * 构件用"。它们放在**最前**（材料在截面之前：定义截面要先选材料），因为其余
 * 实体都引用这两类定义，读起来是"先定义、后实例"；节点/构件/板墙紧随其后，
 * 支座/约束等独立实体再往后。
 *
 * ## 10 万构件：拍平 + 虚拟化 + 懒加载（B4）
 *
 * 树是嵌套的，先拍平成行数组（{@link flattenModelTree}）再交给虚拟列表：
 * 组头行**永远在扁平数组里**、不受懒加载限制（条目被截断时组头仍显示真实
 * 计数）；列表组超过 500 条时只拍前 500 条，末尾一行「显示更多（还有 N 个）…」，
 * 点一次追加 500。行 DOM 只保留 `可见行 + 2×overscan` 个，滚动时原地复用。
 *
 * 组头行也参与虚拟化（滚动时会离开窗口）：左栏高度有限，把 10 个组头全部
 * 固定在顶部会挤掉真正需要滚动的条目区。这是任务允许的两种实现之一
 * （"把组头行放在扁平数组里参与虚拟化"）。
 *
 * 组头的展开/折叠控件是 **`+` / `−`**（P336）：不带“展开/折叠”文字，鼠标点击
 * 或 Enter / Space 都可切换，`aria-expanded` 给读屏。材料组是扁平数组第 1 组，
 * 与其余 9 组共用同一个滚动 body——不再单独置顶成一条“表头”。
 *
 * 为什么**不再按特化分组**：设计稿左栏是"按对象类型找东西"的导航（用户点
 * 构件看属性、点阶段看活动集），分组的种类语义与成员归属属于声明它的特化，
 * 由服务端 `resolve()` 决定、并按 ADR-0017 §三 / ADR-0033 **不存进文档**。浏览器拿不到那份注册表时按标高回退会造出第二套权威
 * （规则一变，树与真实分组就分叉）。所以 v2 的树只列文档里**确有的实体**，
 * 不再替特化插件解释"哪根构件属于哪个分组"。
 *
 * 施工阶段是例外：`documentStages` 是文档里的显式数据（ADR-0022），
 * 阶段活动集 = 前 k 阶段 `activates` 的并集（见 `stages.js`，不是本阶段增量）。
 * 点阶段只改**视图**：树/底栏构件表过滤到活动集，不求解、不改文档。
 *
 * 结点是 **v7 文档实体**（`document.joints`）：id 是文档内唯一、删除不复用的
 * 持久身份，列表直接取 `document.joints`，不再按坐标容差合并、也不再另发顺序号。
 * 没有被任何构件引用的 joint 就是"孤立结点"（点画锚点），行上单独标出。
 */

import { canOpenDialog } from './dialog-open.js'
import { groupColorOf } from './group-color.js'
import { t } from './i18n.js'
import {
  materialDefinitionLabel,
  memberLabel,
  isSurfaceKind,
  labelFor,
  memberKindTone,
  sectionDefinitionLabel,
  sectionLabel,
  solidElementTypeOf,
  solidVertexCount,
  elementTypeLabel,
  surfaceCornerCountOf,
} from './labels.js'
import { createLazyArray } from './lazy-array.js'
import { formatNumber } from './units.js'
import {
  supportDofNamesOfMask,
  supportDofSummary,
  supportFixedMaskOf,
} from './support-display.js'
import { usageCount } from './definitions-model.js'
import {
  loadSectionShapesFromVendor,
  openMaterialDialog,
  openSectionDialog,
} from './definitions-dialog.js'
import {
  linkTreeDetail,
  linkTreeLabel,
  requestLinkDelete,
  requestLinkEdit,
} from './link-model.js'
import {
  requestRigidLinkDelete,
  requestRigidLinkEdit,
  rigidLinkTreeDetail,
  rigidLinkTreeLabel,
} from './rigid-link-model.js'
import { requestIsolatedNodeDelete } from './object-actions.js'
import { createPanel } from './panel.js'
import {
  anchorByJointOf,
  documentNodesOf,
  readPoint,
} from './nodes.js'
import { hasMemberReleases } from './releases.js'
import { activeMemberIdSet, readStages } from './stages.js'
import { store as defaultStore } from './store.js'
import { openMassSourceDialog, massSourceRowLabel } from './mass-source-dialog.js'
import { openTimeFunctionDialog, timeFunctionRowLabel } from './time-function-dialog.js'
import { toDisplayAngle, toDisplayPoint } from './units.js'
import { h } from './vdom.js'
import { createVirtualList } from './virtual-list.js'

/**
 * 模型树样式（P2b）。
 *
 * 行 DOM 由虚拟列表原地复用，**不能在行工厂里逐属性写内联样式**（每次滚动
 * 每行十几次 style 赋值，10 万构件时是纯浪费）。P2b 把呈现全部收进这一份
 * 注入 CSS：
 *
 *  - 类名 `bio-tree-*` 保留（既有自动化/旧测试的选择器不用改）；
 *  - 行高/缩进/字号由 `[data-depth]` 决定，组头/子标题/说明行各自一档；
 *  - 颜色只用 `--bio-*` token；构件分类色是**数据**（labels.js 的 tone），
 *    经行级 CSS 变量 `--bio-tree-tone` 注入，不新增色值表；
 *  - 经宿主 `api.injectStylesOnce` 注入一次（客户端插件不能 import bio-ui），
 *    没有注入器的旧宿主只失去观感，行结构与点击行为不变。
 */
export const MODEL_TREE_STYLES = `
.bio-model-tree {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  flex: 1 1 auto;
}

/* 标题行：左侧标题、右侧「全部展开 / 全部折叠」两端布局。
   h3 本身已经是块级元素，这里只把它改成 flex 容器，不额外包一层。 */
.bio-model-tree-heading {
  margin: 0 0 var(--bio-space-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bio-space-2);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--bio-muted);
}

.bio-model-tree-heading-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-model-tree-actions {
  display: flex;
  flex: none;
  gap: 4px;
}

/* 紧凑的文本按钮：继承标题的字号档，但去掉大写/字距（中文无影响，英文
   不能变成 "EXPAND ALL"）。颜色/边框全部走 token。 */
.bio-model-tree-action {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  letter-spacing: normal;
  text-transform: none;
  line-height: 1.6;
  cursor: pointer;
}

.bio-model-tree-action:hover {
  border-color: var(--bio-accent-dim);
  color: var(--bio-text);
}

.bio-model-tree-action:focus-visible {
  outline: 2px solid var(--bio-accent);
  outline-offset: 1px;
}

.bio-model-tree-action:disabled {
  opacity: 0.5;
  cursor: default;
}

.bio-model-tree-action:disabled:hover {
  border-color: var(--bio-line);
  color: var(--bio-muted);
}

.bio-model-tree-note {
  margin: var(--bio-space-1) 0 0;
  font-size: var(--bio-font-xs);
  color: var(--bio-muted);
  line-height: 1.5;
}

.bio-model-tree-note.is-footer { flex: none; }

.bio-tree-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.bio-tree-stage-banner {
  margin: 6px 10px;
  padding: 5px var(--bio-space-2);
  border: 1px solid var(--bio-accent-dim);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-sel);
  color: var(--bio-accent-text);
  font-size: var(--bio-font-xs);
  display: flex;
  gap: var(--bio-space-2);
  align-items: center;
  flex: none;
}

.bio-tree-stage-banner-link {
  margin-left: auto;
  cursor: pointer;
  text-decoration: underline dotted;
}

/* 行：基础盒模型只写一次；缩进按 data-depth 分档（10 / 34 / 56px）。
   字号 12px 与功能区小按钮标题一致，行高 1.4 配合 24px 行盒。 */
.bio-tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--bio-font-sm);
  line-height: 1.4;
  color: var(--bio-text-dim);
}

.bio-tree-row[data-depth="0"] { padding: 3px 10px; }
.bio-tree-row[data-depth="1"] { padding: 3px 10px 3px 34px; }
.bio-tree-row[data-depth="2"] { padding: 3px 10px 3px 56px; }

.bio-tree-group-header {
  cursor: pointer;
  color: var(--bio-text);
  font-weight: 500;
}

.bio-tree-child-header {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
}

.bio-tree-note {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-tree-note.is-actionable { cursor: pointer; }
.bio-tree-note.is-actionable .bio-tree-row-label { text-decoration: underline dotted; }

.bio-tree-more {
  cursor: pointer;
  color: var(--bio-accent);
}

.bio-tree-item { color: var(--bio-text-dim); }
.bio-tree-item.is-selectable { cursor: pointer; }
.bio-tree-item.is-selected,
.bio-tree-item.is-active {
  background: var(--bio-sel);
  box-shadow: inset 2px 0 0 var(--bio-accent);
  color: var(--bio-text);
}

.bio-tree-row-arrow {
  flex: none;
  width: 12px;
  color: var(--bio-muted);
  font-size: 10px;
}

/* P336：组头的展开/折叠是 +/− 符号，字号比普通行箭头大一档才看得清；
   组头可聚焦（Enter / Space 切换），焦点环贴在行内不撑高行高。 */
.bio-tree-group-header .bio-tree-row-arrow {
  width: 14px;
  font-size: 12px;
  line-height: 1;
  text-align: center;
}

.bio-tree-group-header:focus-visible {
  outline: 2px solid var(--bio-accent);
  outline-offset: -2px;
}

.bio-tree-row-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-tree-row-label.has-tone {
  border-left: 2px solid var(--bio-tree-tone, transparent);
  padding-left: var(--bio-space-1);
}

/* 编组色块（P7.3）：颜色经 CSS 变量传入（用户数据，不是设计 token），
   行高与文字不变；色块只是 label 前的一个小方块。 */
.bio-tree-row-label.has-swatch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.bio-tree-row-label.has-swatch::before {
  content: '';
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: var(--bio-radius-sm);
  border: 1px solid var(--bio-line);
  background: var(--bio-tree-swatch, transparent);
}

.bio-tree-row-detail {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

/* 编组行的名称优先：成员明细（"257 个成员（构件…）"）很长，默认 flex:none
   会把名称压成 "A…" 甚至完全看不见。这里让名称最多占 60%，明细占剩余空间
   并可省略；完整成员分类放进 title 悬停提示，不能反过来挤掉用户起的组名。 */
.bio-tree-row[data-item-kind="group"] .bio-tree-row-label {
  flex: 0 0 auto;
  max-width: 60%;
}
.bio-tree-row[data-item-kind="group"] .bio-tree-row-detail {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bio-tree-row-badge {
  flex: none;
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-tree-row-action {
  display: none;
  flex: none;
  margin-left: var(--bio-space-1);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bio-error);
  font: inherit;
  font-size: var(--bio-font-xs);
  cursor: pointer;
}

.bio-tree-row-action.is-visible { display: inline; }
.bio-tree-row-action:hover { text-decoration: underline; }

.bio-tree-definition .bio-tree-row-label { flex: 0 0 auto; }
.bio-tree-definition .bio-tree-row-detail {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-tree-definition .bio-tree-row-badge { display: none; }

.bio-tree-link .bio-tree-row-label { flex: 0 0 auto; }
.bio-tree-link .bio-tree-row-detail {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-tree-link .bio-tree-row-badge { display: none; }
`

const styledDocuments = new WeakSet()

/** 懒注入模型树样式；没有注入器的旧宿主跳过（只影响观感）。 */
function ensureModelTreeStyles(view, doc) {
  if (doc === null || doc === undefined || styledDocuments.has(doc)) return
  const inject = view?.api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject('bio-workbench.model-tree', MODEL_TREE_STYLES, { doc })
    styledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] 模型树样式注入失败', error)
  }
}

/**
 * 某一组在用户没手动开关过、也没有生效的「全部展开」时是否折叠。
 *
 * P7.7 起**所有组默认折叠**：首次打开工作区 / 刷新后只显示组头行 + 计数，
 * 左栏先给出"有哪些组、各有多少"的骨架，而不是先铺一屏条目。原先
 * "施工阶段有内容就默认展开"的规则取消——展开哪个组由用户决定，或由
 * 外部选择（视口 / 表格 / 属性面板）**临时**自动展开（见面板 ui）。
 *
 * 为什么不再逐组写死 key：施工阶段这样的**动态组**、以及将来新增的组，
 * 都必须落在同一条默认规则里；维护一份 `DEFAULT_COLLAPSED` 清单只会在
 * 新增组时忘记登记，造成"有的新组默认展开"的不一致。
 *
 * @param {{key?:string, count?:number}} [_group] 仅为调用方签名保留（不再按组判断）
 * @returns {boolean}
 */
export function isCollapsedByDefault(_group) {
  return true
}

const SUPPORT_PRESET_LABELS = {
  fixed: 'workbench.support.fixed',
  pinned: 'workbench.support.pinned',
  roller: 'workbench.support.roller',
  spring: 'workbench.support.spring',
  'one-way': 'workbench.support.one-way',
  custom: 'workbench.support.custom',
}

const LOAD_CASE_KIND_LABELS = {
  dead: 'workbench.dead',
  live: 'workbench.live',
  wind: 'workbench.wind',
  snow: 'workbench.snow',
  seismic: 'workbench.seismic',
  temperature: 'workbench.temperature',
  prestress: 'workbench.prestress',
  moving: 'workbench.moving-load',
}

const LOAD_COMBINATION_KIND_LABELS = {
  fundamental: 'workbench.fundamental',
  characteristic: 'workbench.characteristic',
  'quasi-permanent': 'workbench.quasi-permanent',
  accidental: 'workbench.accidental',
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textOf(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 构件行右侧的截面短标签；`undefined` 表示不显示徽标。 */
function memberBadge(document, member) {
  // 体块没有截面：行右侧再挂一个「不适用（体块无截面）」徽标只会把窄列挤满，
  // 而且每行都重复。截面不适用是属性面板要说的事，不是树行徽标。
  if (member?.kind === 'solid') return undefined
  const label = sectionLabel(document, member)
  return label === t('workbench.unspecified') ? undefined : label
}

/**
 * 支座所在结点的可读定位：`构件 #3 j 端`（归一化锚：member id 最小、i 优先）。
 *
 * 支座是结点属性（ADR-0057），所以输入是 **joint id**，不是支座 id；显示时
 * 换回"挂在哪个构件端部"只是给人看的定位，不参与任何编辑寻址。
 */
function supportTargetText(jointId, anchorByJoint) {
  const anchor = anchorByJoint.get(finiteNumber(jointId))
  if (anchor === undefined) return t('workbench.tree.support-target-missing')
  return t('workbench.tree.support-target', {
    member: String(anchor.memberId),
    end: anchor.end,
  })
}

/**
 * 支座预设 + **自由度数量**的可读写法。
 *
 * 旧实现只显示预设名（"固定 / 铰接"），自定义组合完全看不出来。树列很窄
 * （约 200px），逐个列 `UX UY UZ RX RY RZ` 会被省略号截掉，等于没显示；所以
 * 行内用**数量**（`1/6 + 弹簧 1`），完整自由度清单放到行的 `title`（悬停可读）
 * 与属性面板。任务允许 `固定 3/6 + 弹簧 1` 这种口径。
 */
function supportPresetText(support) {
  const preset = labelFor(SUPPORT_PRESET_LABELS, support?.preset)
  const fixedCount = supportDofNamesOfMask(supportFixedMaskOf(support)).length
  // 弹簧数不进行内文案：窄列里再长就被省略号吃掉，反而连固定数也看不见。
  // 完整自由度 + 弹簧清单在行的 `title`（悬停）与属性面板里。
  return t('workbench.tree.support-with-dof-count', {
    preset,
    fixed: String(fixedCount),
  })
}

/** β 显示：文档缺省 0。 */
function betaText(member) {
  if (member?.beta === undefined) return undefined
  return toDisplayAngle(member.beta)
}

/** 引用数的显示：`被 N 根引用` / 未被引用（N=0）。 */
function definitionUsageText(count) {
  return count === 0
    ? t('workbench.tree.definition-unused')
    : t('workbench.tree.definition-usage', { count })
}

/**
 * 每个定义被哪些构件引用（只留前 5 个构件的标签）。
 *
 * 为什么单独建索引：悬停提示要列"哪几根"，但 10 万构件时不能对每个定义都
 * 扫一遍。一次遍历同时填截面/材料两张表，每个定义最多存 5 条标签；
 * 计数仍以服务端 `usage` 为准（这里只负责"提示里列谁"）。
 */
function createReferenceIndex(members) {
  const sections = new Map()
  // v8：构件不再有 materialId，材料只被截面的 parts 引用；材料行的"被谁用"
  // 由 `definitionUsage`（服务端按截面 parts 计数）回答，这里不再建镜像。
  const materials = new Map()
  const add = (table, definitionId, member) => {
    const id = typeof definitionId === 'string' && definitionId !== '' ? definitionId : undefined
    if (id === undefined) return
    const entry = table.get(id) ?? []
    if (entry.length < 5) entry.push(memberLabel(member))
    table.set(id, entry)
  }
  for (const member of asArray(members)) add(sections, member?.sectionId, member)
  return { sections, materials }
}

/**
 * 定义行的 `title`：`400×400 · 被 2 根引用：柱 #1、柱 #4`，超过 5 个写
 * `等 N 根`。零引用时只写使用状态（没有可列的构件）。
 */
function definitionTitle(label, count, labels) {
  const usage = definitionUsageText(count)
  if (count === 0 || labels.length === 0) {
    return t('workbench.tree.definition-title-empty', { label, usage })
  }
  return t('workbench.tree.definition-title', {
    label,
    usage,
    members: labels.join(t('workbench.tree.definition-member-separator')),
    more:
      count > labels.length
        ? ` ${t('workbench.tree.definition-more', { count })}`
        : '',
  })
}

/**
 * 空定义组的提示：文案 + "去定义对话框新建"的入口。
 *
 * 树本身不提供新建/编辑（定义只能在「定义」里改），但空组不能只留一句
 * "没有"——把入口指到对话框，用户才知道下一步去哪。有 `openDefinition`
 * 时才渲染成可点击；没有 facade 的嵌入式装配里仍是一行说明。
 */
function emptyDefinitionGroup(emptyKey, hintKey, definitionKind, canOpen) {
  return {
    text: `${t(emptyKey)} · ${t(hintKey)}`,
    action: canOpen ? { kind: 'open-definition', definition: definitionKind } : undefined,
  }
}

/**
 * 纯函数：视图状态 → 模型树数据。
 *
 * @param {{ document: object | null, documentError?: string | null,
 *           selection?: { kind: string, id: number } | null,
 *           currentStageId?: number | null,
 *           definitionsUsage?: object,
 *           definitionFilter?: { kind: string, id: number } | null,
 *           groupFilter?: { id: number } | null }} view
 */
export function buildModelTree(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? t('workbench.tree.no-document'),
      stage: null,
      stageProblem: null,
      groups: [],
    }
  }

  const members = asArray(document.members)
  const selection = view?.selection
  const selectionKind = typeof selection?.kind === 'string' ? selection.kind : undefined
  const selectionId = finiteNumber(selection?.id)
  const isSelected = (kind, id) =>
    selectionKind === kind && selectionId !== undefined && selectionId === id

  // 当前施工阶段：活动集 = 前 k 阶段并集；阶段不存在时回到"全部构件"并说明。
  let stage = null
  let stageProblem = null
  let activeIds = null
  const requestedStageId = view?.currentStageId
  if (requestedStageId !== null && requestedStageId !== undefined) {
    const active = activeMemberIdSet(document, requestedStageId)
    if (active === null) {
      stageProblem = t('workbench.tree.stage-problem', { id: String(requestedStageId) })
    } else {
      activeIds = active.memberIds
      const activeMembers = members.filter((member) => {
        const id = finiteNumber(member?.id)
        return id !== undefined && activeIds.has(id)
      })
      stage = {
        id: active.stage.id,
        index: active.stage.index,
        name: active.stage.name,
        activeCount: activeMembers.length,
        totalCount: members.length,
      }
    }
  }

  const memberVisible = (member) => {
    if (activeIds === null) return true
    const id = finiteNumber(member?.id)
    return id !== undefined && activeIds.has(id)
  }
  // 不分阶段时不复制 10 万项数组；杆件/板墙一次遍历分开（三次 filter 会多复制两遍）。
  const visibleMembers = activeIds === null ? members : members.filter(memberVisible)
  const frameMembers = []
  const shellMembers = []
  const solidMembers = []
  // 索独立成组（用户裁决：与框架分开；P4-A）。索与框架同为两结点，但只受拉、
  // 只能非线性静力求解，混进框架组会让用户以为可以按线性梁柱算。
  const cableMembers = []
  for (const member of visibleMembers) {
    if (isSurfaceKind(member?.kind)) shellMembers.push(member)
    else if (member?.kind === 'solid') solidMembers.push(member)
    else if (member?.kind === 'cable') cableMembers.push(member)
    else frameMembers.push(member)
  }

  // ── 节点（v7：joints 是文档实体）────────────────────────────
  // 结点列表**直接**取 `document.joints`（`documentNodesOf` 只补"挂了哪些
  // 构件 / 支座 / 连接"的反向引用，不再做坐标容差合并）。
  const documentNodes = documentNodesOf(document).nodes
  const visibleNodes =
    activeIds === null
      ? documentNodes
      : documentNodes.filter((node) => node.memberIds.some((id) => activeIds.has(id)))
  // 没有构件 / 连接引用的 joint 就是孤立结点（点画锚点）：它不属于分析 IR，
  // 但用户能创建就必须能在同一组里看到并删除。v7 的删除直接按 **joint id**
  // （`DELETE /api/struct/joints/:id`），不再有 v6 的下标换算。
  const isIsolatedNode = (node) => node.memberIds.length === 0 && node.linkIds.length === 0

  // 惰性数组：10 万结点/构件只在真正显示（或遍历）时构造条目对象。
  // 组行/计数只读 `length`，展开时扁平化也只取前 500 个（见 flattenModelTree）。
  /**
   * 结点行标记：孤立 / 支座 / 局部坐标系。
   *
   * 支座与局部坐标系都是**结点属性**（ADR-0057），不再是树里独立节点的身份；
   * 结点行必须自己说清"这个结点有支座、有局部系"，否则用户只能点开属性面板
   * 逐个确认。多个标记用 ` · ` 连成一行（窄列不放多枚徽标）。
   */
  const nodeBadge = (node) => {
    const parts = []
    if (isIsolatedNode(node)) parts.push(t('workbench.tree.isolated-badge'))
    if (node.hasSupport) parts.push(t('workbench.tree.node-support-badge'))
    if (node.csys !== undefined) parts.push(t('workbench.tree.node-csys-badge'))
    return parts.length === 0 ? undefined : parts.join(' · ')
  }
  const nodeItems = createLazyArray(visibleNodes.length, (index) => {
    const node = visibleNodes[index]
    return {
      kind: 'node',
      id: node.id,
      label: `#${String(node.id)}`,
      detail: toDisplayPoint(node.point),
      badge: nodeBadge(node),
      // 行内删除动作只对孤立结点出现；身份就是 joint id。
      ...(isIsolatedNode(node) ? { isolated: true } : {}),
      selected: isSelected('node', node.id),
    }
  })

  // ── 构件 / 板墙 ─────────────────────────────────────────────
  const memberItem = (member) => {
    const id = finiteNumber(member?.id)
    const detailParts = []
    const beta = betaText(member)
    if (beta !== undefined) detailParts.push(`β ${beta}`)
    // 端部释放的"铰"标记：与属性面板同一份规范化（未知分量 / 空数组不算），
    // 只写进已有的 detail 单行，不新增行、不改行高。
    if (hasMemberReleases(member)) detailParts.push(t('workbench.tree.released'))
    // 只导荷的面（surface.behavior = 'none'）：不派生单元，标出来避免误以为它参与刚度。
    if (member?.kind === 'surface' && member?.surface?.behavior === 'none') {
      detailParts.push(t('workbench.tree.load-only-shell'))
    }
    // 面：单元类型由角点数 + 刚度行为决定（3 点按行为 → shell3 / plate3 /
    // membrane3；4 点 → shell4 / plate4 / membrane4）。三角面是 P6.2 的形状、
    // P4.2b 起还能是三角板 / 三角膜；行上标出来用户才知道"这块面派生成什么"，
    // 点数不合法时如实说出期望值。
    if (member?.kind === 'surface') {
      const count = surfaceCornerCountOf(member)
      const elementType = elementTypeLabel(member)
      if (elementType !== undefined) {
        detailParts.push(
          t('workbench.tree.surface-element', { type: elementType, count: String(count) }),
        )
      } else if (count !== 0 && count !== 3 && count !== 4 && member?.surface?.behavior !== 'none') {
        detailParts.push(t('workbench.tree.surface-corners-invalid', { count: String(count) }))
      }
    }
    // 体块：单元类型由顶点数决定（4 → tet4、8 → hex8）。把"这会派生成什么"
    // 写在行上，用户不必点开属性面板才知道；点数不合法时如实说出期望值。
    if (member?.kind === 'cable') {
      // 索：面积与预应变（负 = 预张）是用户最需要一眼看到的两个数。
      const section = sectionLabel(document, member)
      detailParts.push(section)
      if (typeof member.prestrain === 'number' && Number.isFinite(member.prestrain)) {
        detailParts.push(`ε0 ${formatNumber(member.prestrain)}`)
      }
    }
    if (member?.kind === 'solid') {
      const count = solidVertexCount(member)
      const elementType = solidElementTypeOf(member)
      detailParts.push(
        elementType === undefined
          ? t('workbench.tree.solid-vertices-invalid', { count: String(count) })
          : t('workbench.tree.solid-element', { type: elementType, count: String(count) }),
      )
    }
    return {
      kind: 'member',
      id: id ?? 0,
      label: memberLabel(member),
      detail: detailParts.length === 0 ? undefined : detailParts.join(' · '),
      badge: memberBadge(document, member),
      // 维度 / 面行为的分类色（行标签左边线；不新增行高）。
      tone: memberKindTone(member),
      memberKind: member?.kind,
      surfaceBehavior:
        member?.kind === 'surface'
          ? typeof member?.surface?.behavior === 'string'
            ? member.surface.behavior
            : 'shell'
          : undefined,
      selected: id !== undefined && isSelected('member', id),
    }
  }
  const memberItems = createLazyArray(frameMembers.length, (index) => memberItem(frameMembers[index]))
  const shellItems = createLazyArray(shellMembers.length, (index) => memberItem(shellMembers[index]))
  // 体块（P5.1 起派生 hex8 / tet4）：独立分组，行上标出单元类型与顶点数。
  // 创建 / 顶点编辑入口不在这里（归 P5.1b / P6），树只负责"看得见、选得中"。
  const solidItems = createLazyArray(solidMembers.length, (index) => memberItem(solidMembers[index]))
  // 索：独立「索」组（与框架分开），行上显示截面 / 预应变摘要。
  const cableItems = createLazyArray(cableMembers.length, (index) => memberItem(cableMembers[index]))

  // ── 截面 / 材料（**只读**定义，回答"这个截面被哪些构件用"） ──────
  //
  // 这些组列的是文档里的定义实体（`document.frameSections/surfaceSections/materials`），不是派生
  // 出来的东西；行不可编辑/删除——编辑入口仍在功能区「定义」对话框。
  // 引用计数以服务端 usage 为准（`GET /api/struct/definitions`）；还没读到时
  // 先显示"未被引用"，到达后 store 重画（组不会消失）。
  const definitionReferences = createReferenceIndex(members)
  const usage = view?.definitionsUsage
  const activeDefinitionFilter =
    view?.definitionFilter !== null && typeof view?.definitionFilter === 'object'
      ? view.definitionFilter
      : null
  const isFilteredDefinition = (kind, id) =>
    activeDefinitionFilter?.kind === kind &&
    String(activeDefinitionFilter?.id) === String(id)
  /**
   * 定义行。截面按类别分成两组（`frameSections` / `surfaceSections`），
   * 各自的引用计数与引用列表独立；行的选择过滤仍统一用 `kind: 'section'`
   * （选中一条截面不区分它是哪一类，编辑入口在对话框里）。
   */
  const definitionItemsOf = (category) => {
    const section =
      category === 'frame' ||
      category === 'surface' ||
      category === 'solid' ||
      category === 'cable'
    const definitions = section
      ? asArray(
          category === 'frame'
            ? document.frameSections
            : category === 'surface'
              ? document.surfaceSections
              : category === 'solid'
                ? document.solidSections
                : document.cableSections,
        )
      : asArray(document.materials)
    const references = section ? definitionReferences.sections : new Map()
    const usageKind =
      category === 'frame'
        ? 'frame-section'
        : category === 'surface'
          ? 'surface-section'
        : category === 'solid'
          ? 'solid-section'
          : category === 'cable'
            ? 'cable-section'
            : category
    return createLazyArray(definitions.length, (index) => {
      const definition = definitions[index]
      const rawId = definition?.id
      const id = typeof rawId === 'string' ? rawId : finiteNumber(rawId) ?? 0
      const label = section
        ? sectionDefinitionLabel(document, id, category)
        : materialDefinitionLabel(document, id)
      const count = usageCount(usage, usageKind, id)
      return {
        kind: section ? 'section' : category,
        id,
        category: section ? category : undefined,
        label,
        detail: definitionUsageText(count),
        title: definitionTitle(label, count, references.get(id) ?? []),
        selected: isFilteredDefinition(section ? 'section' : 'material', id),
        selectable: true,
      }
    })
  }
  const frameSectionItems = definitionItemsOf('frame')
  const surfaceSectionItems = definitionItemsOf('surface')
  const solidSectionItems = definitionItemsOf('solid')
  const cableSectionItems = definitionItemsOf('cable')
  const materialItems = definitionItemsOf('material')

  // ── 通用编组（用户显式定义的构件集合，ADR-0035）──────────────────
  //
  // 只列 `membership: 'explicit'` 的组：resolved 组的成员由特化 `resolve()`
  // 派生，浏览器拿不到那份注册表（ADR-0033），列出来只能靠猜；通用树不替
  // 特化解释成员归属。
  //
  // 成员数**只数构件一侧**（`DocumentMember.groupIds`）——那是唯一真相源，
  // 组里没有 memberIds 镜像。删构件后计数自然下降，不需要任何同步逻辑。
  const explicitGroups = asArray(document.groups)
    .filter((group) => group !== null && typeof group === 'object' && group.membership === 'explicit')
    .sort((left, right) => {
      const leftOrder = finiteNumber(left?.order)
      const rightOrder = finiteNumber(right?.order)
      // 没有 order 的排后面：显式排序是用户意图，缺省不应抢在它前面。
      if (leftOrder !== rightOrder) {
        if (leftOrder === undefined) return 1
        if (rightOrder === undefined) return -1
        return leftOrder - rightOrder
      }
      const byName = String(left?.name ?? '').localeCompare(String(right?.name ?? ''), 'zh-CN')
      if (byName !== 0) return byName
      return (finiteNumber(left?.id) ?? 0) - (finiteNumber(right?.id) ?? 0)
    })
  const resolvedGroups = asArray(document.groups).filter(
    (group) => group === null || typeof group !== 'object' || group.membership !== 'explicit',
  )
  const explicitGroupIds = new Set(
    explicitGroups.map((group) => finiteNumber(group?.id)).filter((id) => id !== undefined),
  )
  // 三类成员分别计数（P7.4）：构件 / 连接挂对象侧 `groupIds`，节点引用存在组侧
  // `nodeRefs`。树行显示"成员总数 = 构件 + 连接 + 节点"——只数构件会让用户以为
  // 加进去的连接 / 节点没生效。
  const groupMemberCounts = new Map()
  const bumpCount = (groupId, field) => {
    const wanted = finiteNumber(groupId)
    if (wanted === undefined || !explicitGroupIds.has(wanted)) return
    const current = groupMemberCounts.get(wanted) ?? { members: 0, links: 0, nodes: 0 }
    current[field] += 1
    groupMemberCounts.set(wanted, current)
  }
  for (const member of members) {
    // v7 的 Link 也在 members 里，但它是"连接成员"，由下面的 links 单独计数。
    if (member?.kind === 'link') continue
    if (!Array.isArray(member?.groupIds)) continue
    for (const groupId of member.groupIds) bumpCount(groupId, 'members')
  }
  for (const member of members) {
    if (member?.kind !== 'link' || !Array.isArray(member.groupIds)) continue
    for (const groupId of member.groupIds) bumpCount(groupId, 'links')
  }
  for (const group of explicitGroups) {
    const id = finiteNumber(group?.id)
    if (id === undefined) continue
    // v7：节点成员是 joint id（`group.jointIds`），不再是坐标。
    const jointIds = Array.isArray(group?.jointIds) ? group.jointIds : []
    for (let index = 0; index < jointIds.length; index += 1) bumpCount(id, 'nodes')
  }
  const activeGroupFilter =
    view?.groupFilter !== null && typeof view?.groupFilter === 'object'
      ? view.groupFilter
      : null
  const groupItems = createLazyArray(explicitGroups.length, (index) => {
    const group = explicitGroups[index]
    const id = finiteNumber(group?.id) ?? 0
    const counts = groupMemberCounts.get(id) ?? { members: 0, links: 0, nodes: 0 }
    const total = counts.members + counts.links + counts.nodes
    const name = typeof group?.name === 'string' && group.name !== '' ? group.name : `#${id}`
    const detail = t('workbench.tree.group-members-total', {
      total,
      members: counts.members,
      links: counts.links,
      nodes: counts.nodes,
    })
    return {
      kind: 'group',
      id,
      label: name,
      // 显示颜色（P7.3）：只影响显示；`''` = 未设置（行内不画色块）。
      swatch: groupColorOf(group),
      detail,
      // 左栏窄时明细会被省略；悬停仍能看到完整分类。
      title: detail,
      // 点击编组 = 选中该组 + 构件表过滤到成员；选中态与过滤态一致，
      // 这样按 id 重画（文档变更后）不会丢掉高亮。
      selected: finiteNumber(activeGroupFilter?.id) === id || isSelected('group', id),
      selectable: true,
    }
  })
  const canOpenDefinitions = canOpenDialog(view?.api)
  const frameSectionEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-frame-sections',
    'workbench.tree.empty-frame-sections-hint',
    'frame-section',
    canOpenDefinitions,
  )
  const surfaceSectionEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-surface-sections',
    'workbench.tree.empty-surface-sections-hint',
    'surface-section',
    canOpenDefinitions,
  )
  const solidSectionEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-solid-sections',
    'workbench.tree.empty-solid-sections-hint',
    'solid-section',
    canOpenDefinitions,
  )
  const cableSectionEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-cable-sections',
    'workbench.tree.empty-cable-sections-hint',
    'cable-section',
    canOpenDefinitions,
  )
  const materialEmpty = emptyDefinitionGroup(
    'workbench.tree.empty-materials',
    'workbench.tree.empty-materials-hint',
    'material',
    canOpenDefinitions,
  )

  // ── 时程函数（SAP2000 风格的可复用波形）──────────────────────────
  // 与材料 / 截面不同，时程函数**不参与构件引用**：引用它的是时程工况的
  // 新式输入（timeHistoryLoads[].function / groundMotionFunction.function）。
  // 行可点击直接打开函数对话框（编辑 / 看引用数都在那里）。
  const timeFunctions = asArray(document.timeFunctions)
  const timeFunctionUsage = view?.definitionsUsage
  const timeFunctionItems = createLazyArray(timeFunctions.length, (index) => {
    const timeFunction = timeFunctions[index]
    const id = finiteNumber(timeFunction?.id) ?? 0
    const count = usageCount(timeFunctionUsage, 'time-function', id)
    return {
      kind: 'time-function',
      id,
      label: timeFunctionRowLabel(timeFunction),
      detail:
        count > 0
          ? t('workbench.time-function.tree-usage', { count })
          : t('workbench.time-function.tree-unused'),
      timeFunction,
      selected: false,
      selectable: true,
    }
  })
  const timeFunctionEmpty = {
    text: t('workbench.tree.empty-time-functions') + ' · ' + t('workbench.tree.empty-time-functions-hint'),
    action: canOpenDefinitions ? { kind: 'open-time-function' } : undefined,
  }

  // ── 质量源（模态 / 时程 / 反应谱的质量从哪来）────────────────────
  // 与材料 / 截面不同，质量源**不参与构件引用**：引用它的是工况的
  // `spec.massSourceName`。行可点击直接打开对话框（编辑 / 看引用数都在那里）。
  const massSources = asArray(document.massSources)
  const massSourceUsage = view?.definitionsUsage
  const massSourceItems = createLazyArray(massSources.length, (index) => {
    const massSource = massSources[index]
    const id = finiteNumber(massSource?.id) ?? 0
    const count = usageCount(massSourceUsage, 'mass-source', id)
    return {
      kind: 'mass-source',
      id,
      label: massSourceRowLabel(massSource),
      detail:
        count > 0
          ? t('workbench.mass-source.tree-usage', { count })
          : t('workbench.mass-source.tree-unused'),
      massSource,
      selected: false,
      selectable: true,
    }
  })
  const massSourceEmpty = {
    text:
      t('workbench.mass-source.tree-empty') +
      ' · ' +
      t('workbench.mass-source.tree-empty-hint'),
    action: canOpenDefinitions ? { kind: 'open-mass-source' } : undefined,
  }

  // ── 支座（结点属性）────────────────────────────────────────
  //
  // 支座不再是独立实体（ADR-0057）：这一组是"带支座的结点"的**视图**，
  // 每行的 id 就是 joint id，点击它选中的是那个结点（属性面板在结点页显示 /
  // 编辑支座与局部坐标系）。不再有"支座 id"，也没有独立的删除动作——
  // 删结点即删支座，清支座走结点支座对话框的「清除」。
  const anchorByJoint = anchorByJointOf(document)
  const supportedJoints = asArray(document.joints).filter((joint) => {
    if (joint?.support === undefined) return false
    if (activeIds === null) return true
    // 阶段过滤要回答"支座挂在哪个构件上"：按归一化端点锚找构件。
    const anchor = anchorByJoint.get(finiteNumber(joint?.id))
    return anchor !== undefined && activeIds.has(anchor.memberId)
  })
  const supportItems = supportedJoints.map((joint) => {
    const id = finiteNumber(joint?.id) ?? 0
    return {
      kind: 'support',
      id,
      label: `#${String(id)} ${supportPresetText(joint.support)}`,
      title: supportDofSummary(joint.support, t),
      detail: supportTargetText(id, anchorByJoint),
      // 行本身可选中：身份是 **joint id**（不是支座 id）。
      selected: isSelected('node', id),
    }
  })

  // ── 约束（刚性楼板假定 + 两结点 Link） ───────────────────────
  const rigidDiaphragm = document?.analysisConfig?.assumptions?.rigidDiaphragm === true
  // v7 把 Link 并入 `members`（`kind: 'link'`）；不再有独立的 `document.links`。
  const links = members.filter((member) => member?.kind === 'link')
  const constraintItems = [
    ...(rigidDiaphragm
      ? [
          {
            kind: 'info',
            id: 0,
            label: t('workbench.tree.rigid-diaphragm'),
            detail: 'analysisConfig.assumptions.rigidDiaphragm = true',
            selected: false,
          },
        ]
      : []),
    ...links.map((link) => {
      const id = finiteNumber(link?.id) ?? 0
      const name = textOf(link?.name)
      return {
        // `kind: 'link'` 与 info 区分：行可选中、可编辑、右侧带删除动作。
        kind: 'link',
        id,
        label: `${linkTreeLabel(link)}${name === undefined ? '' : ` · ${name}`}`,
        detail: linkTreeDetail(document, link),
        selected: isSelected('link', id),
        // 行本身不带编辑/删除逻辑：点击时把这条 Link 原样交给事件（跨包只传值）。
        link,
      }
    }),
  ]

  // ── 刚性连接（P5.2 / ADR-0040）：独立的「刚性连接」组 ─────────
  // 与 Link（弹簧）不同：这是 MPC 约束（自由度相等）。单列一组而不是混进
  // 「约束」：约束组里已有刚性楼板假定与 Link，再塞 MPC 会让"哪个是默认假定、
  // 哪个是显式建模"看起来一样。
  const rigidLinks = asArray(document.rigidLinks)
  const rigidLinkItems = rigidLinks.map((link) => {
    const id = finiteNumber(link?.id) ?? 0
    const name = textOf(link?.name)
    return {
      kind: 'rigid-link',
      id,
      label: `${rigidLinkTreeLabel(link)}${name === undefined ? '' : ` · ${name}`}`,
      detail: rigidLinkTreeDetail(link, document),
      title: `${rigidLinkTreeLabel(link)} · ${rigidLinkTreeDetail(link, document)}`,
      selected: isSelected('rigid-link', id),
      rigidLink: link,
    }
  })
  const rigidLinkEmpty = {
    text: t('workbench.rigid-link.tree-empty'),
    action: canOpenDefinitions ? { kind: 'open-rigid-link' } : undefined,
  }

  // ── 预应力 / 索 ─────────────────────────────────────────────
  const prestressPatterns = asArray(document.patterns).filter(
    (pattern) => pattern?.kind === 'prestress',
  )
  const prestressItems = prestressPatterns.map((pattern) => ({
    kind: 'info',
    id: finiteNumber(pattern?.id) ?? 0,
    label: t('workbench.tree.pattern-label', {
      id: String(finiteNumber(pattern?.id) ?? '?'),
      name: textOf(pattern?.name) ?? t('workbench.tree.unnamed'),
    }),
    detail: t('workbench.tree.prestress-detail'),
    selected: false,
  }))

  // ── 荷载：样式 → 工况 → 组合 ─────────────────────────────────
  const patterns = asArray(document.patterns)
  const loadCases = asArray(document.loadCases)
  const loadCombinations = asArray(document.loadCombinations)
  const namedItem = (kindLabel, entity) => ({
    kind: 'info',
    id: finiteNumber(entity?.id) ?? 0,
    label: t('workbench.tree.entity-label', {
      kind: kindLabel,
      id: String(finiteNumber(entity?.id) ?? '?'),
      name: textOf(entity?.name) ?? t('workbench.tree.unnamed'),
    }),
    selected: false,
  })
  const loadChildren = [
    {
      key: 'patterns',
      label: t('workbench.pattern'),
      count: patterns.length,
      items: patterns.map((pattern) =>
        namedItem(labelFor(LOAD_CASE_KIND_LABELS, pattern?.kind), pattern),
      ),
      empty: t('workbench.tree.empty-patterns'),
    },
    {
      key: 'loadCases',
      label: t('workbench.case'),
      count: loadCases.length,
      items: loadCases.map((loadCase) => namedItem(t('workbench.case'), loadCase)),
      empty: t('workbench.tree.empty-cases'),
    },
    {
      key: 'loadCombinations',
      label: t('workbench.tree.combinations'),
      count: loadCombinations.length,
      items: loadCombinations.map((combination) =>
        namedItem(labelFor(LOAD_COMBINATION_KIND_LABELS, combination?.kind), combination),
      ),
      empty: t('workbench.tree.empty-combinations'),
    },
  ]

  // ── 施工阶段 ────────────────────────────────────────────────
  const stages = readStages(document)
  const stageItems = [
    {
      kind: 'stage-all',
      id: 0,
      label: t('workbench.tree.stage-all'),
      detail:
        stages.length === 0
          ? t('workbench.tree.no-stages')
          : t('workbench.tree.stage-participate', { count: members.length }),
      selected: stage === null && stageProblem === null,
    },
    ...stages.map((entry) => ({
      kind: 'stage',
      id: entry.id ?? 0,
      label: t('workbench.tree.stage-label', { index: entry.index + 1, name: entry.name }),
      // 计数用 `stages.js` 的**展开结果**（activateGroups / deactivateGroups 已
      // 展开成构件），不是阶段 JSON 里手写的数组长度。无法展开时如实标注，
      // 不能显示一个"看起来完整"的数字。
      detail:
        entry.problems.length > 0
          ? t('workbench.tree.stage-group-problem', {
              count: entry.activates.length,
              problems: entry.problems.length,
            })
          : t('workbench.tree.stage-activates', { count: entry.activates.length }),
      selectable: entry.id !== undefined,
      selected: stage !== null && stage.id === entry.id,
    })),
  ]

  const groups = [
    {
      key: 'materials',
      label: t('workbench.tree.materials'),
      count: materialItems.length,
      items: materialItems,
      empty: materialEmpty.text,
      emptyAction: materialEmpty.action,
      // 材料/截面默认展开：定义通常只有几个，折起来就看不出"哪个截面被几根
      // 引用"，而这两组存在的唯一目的就是回答这个。
      selectable: true,
    },
    {
      key: 'frame-sections',
      label: t('workbench.tree.frame-sections'),
      count: frameSectionItems.length,
      items: frameSectionItems,
      empty: frameSectionEmpty.text,
      emptyAction: frameSectionEmpty.action,
      selectable: true,
    },
    {
      key: 'surface-sections',
      label: t('workbench.tree.surface-sections'),
      count: surfaceSectionItems.length,
      items: surfaceSectionItems,
      empty: surfaceSectionEmpty.text,
      emptyAction: surfaceSectionEmpty.action,
      selectable: true,
    },
    {
      key: 'solid-sections',
      label: t('workbench.tree.solid-sections'),
      count: solidSectionItems.length,
      items: solidSectionItems,
      empty: solidSectionEmpty.text,
      emptyAction: solidSectionEmpty.action,
      selectable: true,
    },
    {
      // 索截面（P4-A）与框架 / 面 / 体块截面并列；行可选中、可打开定义对话框。
      key: 'cable-sections',
      label: t('workbench.tree.cable-sections'),
      count: cableSectionItems.length,
      items: cableSectionItems,
      empty: cableSectionEmpty.text,
      emptyAction: cableSectionEmpty.action,
      selectable: true,
    },
    {
      key: 'groups',
      label: t('workbench.tree.groups'),
      count: groupItems.length,
      countLabel:
        groupItems.length > 0
          ? t('workbench.tree.group-count', { count: groupItems.length })
          : undefined,
      items: groupItems,
      empty: t('workbench.tree.empty-groups'),
      selectable: true,
    },
    {
      key: 'time-functions',
      label: t('workbench.tree.time-functions'),
      count: timeFunctionItems.length,
      items: timeFunctionItems,
      empty: timeFunctionEmpty.text,
      emptyAction: timeFunctionEmpty.action,
      selectable: true,
    },
    {
      key: 'mass-sources',
      label: t('workbench.tree.mass-sources'),
      count: massSourceItems.length,
      items: massSourceItems,
      empty: massSourceEmpty.text,
      emptyAction: massSourceEmpty.action,
      selectable: true,
    },
    {
      key: 'nodes',
      label: t('workbench.tree.nodes'),
      count: nodeItems.length,
      items: nodeItems,
      empty: t('workbench.tree.empty-nodes'),
      selectable: true,
    },
    {
      key: 'members',
      label: t('workbench.tree.members'),
      count: memberItems.length,
      countLabel:
        stage === null
          ? undefined
          : t('workbench.tree.stage-active', {
              active: stage.activeCount,
              total: stage.totalCount,
            }),
      items: memberItems,
      empty:
        stage === null
          ? t('workbench.tree.empty-members')
          : t('workbench.tree.empty-members-stage'),
      selectable: true,
    },
    {
      key: 'slabs',
      label: t('workbench.tree.slabs'),
      count: shellItems.length,
      items: shellItems,
      empty:
        stage === null
          ? t('workbench.tree.empty-slabs')
          : t('workbench.tree.empty-slabs-stage'),
      selectable: true,
    },
    {
      key: 'solids',
      label: t('workbench.tree.solids'),
      count: solidItems.length,
      items: solidItems,
      empty: t('workbench.tree.empty-solids'),
      selectable: true,
    },
    {
      // 索（P4-A）独立一组，与框架分开：它只受拉、只能非线性静力求解。
      key: 'cables',
      label: t('workbench.tree.cables'),
      count: cableItems.length,
      items: cableItems,
      empty: t('workbench.tree.empty-cables'),
      selectable: true,
    },
    {
      key: 'supports',
      label: t('workbench.tree.supports'),
      count: supportItems.length,
      items: supportItems,
      empty: t('workbench.tree.empty-supports'),
    },
    {
      key: 'constraints',
      label: t('workbench.tree.constraints'),
      count: constraintItems.length,
      items: constraintItems,
      empty: t('workbench.tree.empty-constraints'),
    },
    {
      key: 'rigid-links',
      label: t('workbench.rigid-link.tree-group'),
      count: rigidLinkItems.length,
      items: rigidLinkItems,
      empty: rigidLinkEmpty.text,
      emptyAction: rigidLinkEmpty.action,
      selectable: true,
    },
    {
      key: 'prestress',
      label: t('workbench.tree.prestress'),
      count: prestressItems.length,
      items: prestressItems,
      empty: t('workbench.tree.empty-prestress'),
    },
    {
      key: 'loads',
      label: t('workbench.tree.loads'),
      count: patterns.length + loadCases.length + loadCombinations.length,
      children: loadChildren,
    },
    {
      key: 'stages',
      label: t('workbench.tree.stages'),
      count: stages.length,
      // 阶段是这个工作区的关键：标题写「3 个阶段」比裸计数 3 更清楚。
      countLabel: stages.length > 0 ? t('workbench.tree.stage-count', { count: stages.length }) : undefined,
      items: stageItems,
      empty: t('workbench.tree.empty-stages'),
    },
  ]

  return {
    empty: false,
    message:
      members.length === 0 &&
      documentNodes.length === 0 &&
      supportedJoints.length === 0
        ? t('workbench.tree.empty-everything')
        : '',
    stage,
    stageProblem,
    groups,
    // 供测试/诊断：**resolved 分组**（特化分组）的容器计数与种类清单。
    //
    // explicit 通用编组已经在「编组」组里逐行列出，不能再被 footer 数一遍——
    // 否则用户会看到"树里 1 个编组、底部又说另有 1 个分组"，像是两套东西。
    // 这里只留 resolved：它们的成员由特化 resolve() 派生，通用树不解释、
    // 只提示"文档里还有这些容器"。
    groupCount: resolvedGroups.length,
    groupKinds: [
      ...new Set(
        resolvedGroups.map((group) =>
          typeof group?.kind === 'string' && group.kind !== '' ? group.kind : '—',
        ),
      ),
    ],
  }
}

// ── 扁平化（虚拟列表的数据侧） ───────────────────────────────

/** 树行高：与下面 applyRowBox 的 24px 一致（虚拟列表按它算窗口）。 */
export const TREE_ROW_HEIGHT = 24
/** 上下缓冲行数。 */
export const TREE_OVERSCAN = 6
/** 列表组默认只显示前 500 个（10 万构件不能一次铺满 DOM）。 */
export const TREE_LIST_LIMIT = 500
/** 点「显示更多」每次追加的条数。 */
export const TREE_LIST_LIMIT_STEP = 500
/** Node 替身没有布局时的兜底视口高度；真实面板由 flex 给出确定高度。 */
const TREE_FALLBACK_VIEWPORT = 480

/**
 * 分组标题右侧的徽标文本。
 *
 * 只显示**有内容**的计数：折叠状态下 `板 / 墙 0`、`支座 0` 这一串零会白占
 * 左栏宽度。`countLabel` 优先（施工阶段用 `3 个阶段`，构件的阶段筛选用
 * `3 / 4 激活`），它本身就是"有内容"的表达。
 */
function groupBadgeText(group) {
  if (typeof group?.countLabel === 'string' && group.countLabel.length > 0) {
    return group.countLabel
  }
  const count = group?.count
  return typeof count === 'number' && count > 0 ? String(count) : undefined
}

/**
 * 纯函数：把嵌套的模型树拍平成"行"数组（虚拟列表的数据源）。
 *
 * ## 为什么先拍平
 *
 * 虚拟列表只认 `index → 一行`。树是嵌套的（分组 → 子标题 → 条目），
 * 先拍平成行数组，虚拟化就退化成"渲染数组的一段"。
 *
 * ## 组行（`group-header`）的取舍
 *
 * 10 个组头行**永远**进入扁平数组（折叠时也保留，只是不带条目），且**不受
 * 500 条懒加载限制影响**——它们是导航骨架，条目被截断时组头仍显示真实计数。
 * 组头本身也参与虚拟化（滚动时和普通行一样离开窗口）：左栏高度有限，
 * 把 10 个组头固定在顶部会挤掉真正可滚的条目区。这是本任务允许的两种实现
 * 之一（"把组头行放在扁平数组里参与虚拟化"）。
 *
 * ## 懒加载
 *
 * 列表组（构件/板墙/节点…）超过 `limitFor(group)`（默认 500）时只拍前
 * `limit` 条，末尾加一行 `more`（「显示更多（还有 N 个）…」）。点它由
 * `createModelTreeUi.showMore` 把上限 +500 并重画——**不会一次建 10 万行**。
 *
 * ## 结果行种类
 *
 * | kind | 含义 |
 * |---|---|
 * | `group-header` | 组头（含折叠箭头与计数徽标） |
 * | `child-header` | 荷载组下的"样式/工况/组合"子标题 |
 * | `item` | 节点/构件/板墙/支座/约束/预应力/荷载条目/施工阶段 |
 * | `note` | 空组说明（"文档里没有支座"） |
 * | `more` | 懒加载的"显示更多" |
 *
 * @param {object} model `buildModelTree` 的返回值
 * @param {{ isCollapsed?: (group: object) => boolean,
 *           limitFor?: (group: object) => number }} [options]
 * @returns {Array<object>}
 */
export function flattenModelTree(model, options = {}) {
  const groups = Array.isArray(model?.groups) ? model.groups : []
  const isCollapsed = typeof options.isCollapsed === 'function' ? options.isCollapsed : () => false
  const limitFor = typeof options.limitFor === 'function' ? options.limitFor : () => TREE_LIST_LIMIT
  const rows = []

  for (const group of groups) {
    const collapsed = isCollapsed(group) === true
    rows.push({
      kind: 'group-header',
      groupKey: group.key,
      label: group.label,
      badge: groupBadgeText(group),
      collapsed,
      group,
    })
    if (collapsed) continue

    if (Array.isArray(group.children)) {
      for (const child of group.children) {
        rows.push({
          kind: 'child-header',
          groupKey: group.key,
          childKey: child.key,
          label: child.label,
          count: child.count,
          depth: 1,
        })
        const items = Array.isArray(child.items) ? child.items : []
        if (items.length === 0) {
          rows.push({ kind: 'note', text: child.empty, depth: 2 })
          continue
        }
        for (const item of items) {
          rows.push({ kind: 'item', groupKey: group.key, depth: 2, item })
        }
      }
      continue
    }

    const items = group.items
    const total = items === null || items === undefined ? 0 : items.length
    if (total === 0) {
      rows.push({
        kind: 'note',
        groupKey: group.key,
        text: group.empty,
        depth: 1,
        // 空定义组可以点进「框架/面 → 截面…」或「定义 → 材料…」新建（动作是可选元数据，
        // 渲染时仍按普通说明行显示，只是光标变成可点）。
        action: group.emptyAction,
      })
      continue
    }
    const rawLimit = Number(limitFor(group))
    const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.trunc(rawLimit) : TREE_LIST_LIMIT
    const shown = Math.min(total, limit)
    for (let index = 0; index < shown; index += 1) {
      rows.push({ kind: 'item', groupKey: group.key, depth: 1, item: items[index] })
    }
    if (shown < total) {
      rows.push({
        kind: 'more',
        groupKey: group.key,
        depth: 1,
        shown,
        total,
        remaining: total - shown,
      })
    }
  }
  return rows
}

// ── 渲染（行 DOM 由虚拟列表按可见窗口创建） ───────────────────

/** 行内子节点：箭头 / 标签 / 细节 / 徽标 / 行内动作（复用节点时只改内容）。 */
const ROW_CHILD_COUNT = 5

/**
 * 行内前 4 个是 span，第 5 个是真实 `<button>`（连接/支座的「删除」）。
 *
 * P2b 之前删除动作是一个 `<span>` + 点击冒泡；键盘用户既聚焦不到也按不动。
 * 换成 button 后语义与命中区域都与视觉一致，行工厂的复用契约不变
 *（只改 textContent / class / dataset，不重建节点）。
 */
function ensureRowChildren(element, ownerDocument) {
  let children = element.children
  while (children.length < ROW_CHILD_COUNT - 1) {
    element.append(ownerDocument.createElement('span'))
    children = element.children
  }
  if (children.length < ROW_CHILD_COUNT) {
    const button = ownerDocument.createElement('button')
    button.type = 'button'
    element.append(button)
  }
  return element.children
}

/**
 * 行盒：只写 `data-depth`，盒模型/字号/缩进都在 {@link MODEL_TREE_STYLES} 里。
 *
 * 为什么不再逐属性写 `element.style.*`：虚拟列表滚动时每一行都要复用重画，
 * 旧实现每行十几次 style 赋值；10 万构件的滚动帧里这是可观测的开销。
 * 导出只为单测直接断言 depth → 缩进契约（行工厂内联在虚拟列表回调里）。
 *
 * @param {{dataset: Record<string, string>}} element
 * @param {number} depth
 */
export function applyRowBox(element, depth) {
  element.dataset.depth = depth === 1 || depth === 2 ? String(depth) : '0'
}

/** 复用行时把子节点恢复成空壳（class 由行种类重新给，不保留上一行的）。 */
function resetRowChild(child) {
  child.textContent = ''
  child.className = ''
  child.hidden = false
  child.removeAttribute?.('title')
  if (child.dataset !== undefined) {
    delete child.dataset.action
    delete child.dataset.itemId
    delete child.dataset.group
  }
}

/** 四位以上按三位一组加空格（「还有 99 500 个」比 99500 好读）。 */
function formatCount(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

/** 加一个 class token（不改其它 class；行可能复用，绝不能整体覆盖）。 */
function addClassToken(element, token) {
  const current = new Set(String(element.className ?? '').split(/\s+/).filter(Boolean))
  current.add(token)
  element.className = [...current].join(' ')
}

/** 移除一个 class token（不存在时无操作）。 */
function removeClassToken(element, token) {
  element.className = String(element.className ?? '')
    .split(/\s+/)
    .filter((entry) => entry !== '' && entry !== token)
    .join(' ')
}

const TREE_DATASET_KEYS = [
  'groupHeader',
  'groupChild',
  'itemKind',
  'swatch',
  'itemId',
  'memberKind',
  'surfaceBehavior',
  'action',
  'group',
  'treeKind',
]

function clearRowDataset(element) {
  for (const key of TREE_DATASET_KEYS) delete element.dataset[key]
}

/** 打开「框架/面 → 截面…」或「定义 → 材料…」（树的空组提示用；编辑入口不在这里新建）。 */
function openDefinitionDialog(kind, view) {
  const api = view?.api
  if (!canOpenDialog(api)) {
    return false
  }
  try {
    if (kind === 'material') {
      openMaterialDialog(api, { source: view?.source })
    } else {
      const category =
        kind === 'surface-section'
          ? 'surface'
          : kind === 'solid-section'
            ? 'solid'
            : kind === 'cable-section'
              ? 'cable'
              : 'frame'
      openSectionDialog(api, {
        source: view?.source,
        shapes: loadSectionShapesFromVendor,
        category,
      })
    }
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.tree.open-definition-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/**
 * 打开时程函数对话框（模型树行 / 空组提示共用）。
 *
 * 与定义对话框同一入口；失败只提示，不让树的点击把面板带崩。
 */
function openTimeFunctionTreeDialog(view, timeFunction) {
  const api = view?.api
  if (!canOpenDialog(api)) {
    return false
  }
  try {
    openTimeFunctionDialog(api, {
      source: view?.source,
      ...(timeFunction === undefined ? {} : { timeFunction }),
      onSaved: () => view?.ui?.refresh?.(),
    })
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.time-function.dialog-open-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/**
 * 打开质量源对话框（模型树行 / 空组提示共用）。
 *
 * 与定义 / 时程函数同一入口；失败只提示，不让树的点击把面板带崩。
 */
function openMassSourceTreeDialog(view, massSource) {
  const api = view?.api
  if (!canOpenDialog(api)) {
    return false
  }
  try {
    openMassSourceDialog(api, {
      source: view?.source,
      ...(massSource === undefined ? {} : { massSource }),
      onSaved: () => view?.ui?.refresh?.(),
    })
    return true
  } catch (error) {
    api.notify?.(
      t('workbench.mass-source.dialog-open-failed', {
        message: error instanceof Error ? error.message : String(error),
      }),
      'error',
    )
    return false
  }
}

/** 一行的点击语义：组头折叠、条目选中/切阶段、"显示更多"追加。 */
function handleTreeRowClick(row, view) {
  if (row === undefined) return
  if (row.kind === 'group-header') {
    view?.ui?.toggleGroup?.(row.group)
    return
  }
  if (row.kind === 'more') {
    view?.ui?.showMore?.(row.groupKey)
    return
  }
  if (row.kind === 'note') {
    // 空定义组的说明行可点：直接打开对应的「定义」对话框（树不提供编辑入口，
    // 但仍要把"去哪新建"变成一次点击）。
    if (row.action?.kind === 'open-definition') {
      openDefinitionDialog(row.action.definition, view)
    } else if (row.action?.kind === 'open-time-function') {
      openTimeFunctionTreeDialog(view, undefined)
    } else if (row.action?.kind === 'open-mass-source') {
      openMassSourceTreeDialog(view, undefined)
    } else if (row.action?.kind === 'open-rigid-link') {
      requestRigidLinkEdit(view, undefined)
    }
    return
  }
  if (row.kind !== 'item') return
  const item = row.item
  if (item === null || item === undefined) return
  if (item.kind === 'stage' || item.kind === 'stage-all') {
    if (typeof view?.onStageChange !== 'function') return
    if (item.kind === 'stage-all') view.onStageChange(null)
    else if (item.selectable !== false) view.onStageChange(item.id)
    return
  }
  if (item.kind === 'time-function') {
    openTimeFunctionTreeDialog(view, item.timeFunction)
    return
  }
  if (item.kind === 'mass-source') {
    openMassSourceTreeDialog(view, item.massSource)
    return
  }
  if (item.kind === 'section' || item.kind === 'material') {
    // 只读定义行：点击不打开编辑窗口，而是选中引用它的构件并过滤构件表
    // （编辑仍在「框架/面 → 截面…」或「定义 → 材料…」）。
    view?.onDefinitionSelect?.({ kind: item.kind, id: item.id })
    return
  }
  if (item.kind === 'group') {
    // 编组行：选中组本身（属性面板显示组信息）+ 选中全部成员 + 构件表过滤。
    view?.onGroupSelect?.(item.id)
    return
  }
  if (typeof view?.onSelect !== 'function') return
  if (item.kind === 'node') view.onSelect({ kind: 'node', id: item.id })
  else if (item.kind === 'member') view.onSelect({ kind: 'member', id: item.id })
  // 支座行 = 带支座的结点：选中的是结点（支座没有独立身份）。
  else if (item.kind === 'support') view.onSelect({ kind: 'node', id: item.id })
  else if (item.kind === 'link') {
    // 先选中（属性面板显示这条连接），再打开同一个刚度对话框（编辑模式）。
    view.onSelect({ kind: 'link', id: item.id })
    requestLinkEdit(view, item.link ?? { id: item.id })
  } else if (item.kind === 'rigid-link') {
    // 刚性连接：点行**只选中**（属性面板显示 dofs / 掩码来源 / 能力边界），
    // 编辑走属性面板的「编辑刚性连接…」按钮——双击/单击就直接弹模态框会把
    // 属性面板挡掉，用户反而看不到这条连接的定义。
    view.onSelect({ kind: 'rigid-link', id: item.id })
  }
}

/**
 * 行工厂：首次建一个 div + 4 个 span + 1 个 button；之后收到 reuse 就改
 * 文字/class/dataset 并返回同一个节点（虚拟列表据此保持
 * `可见行 + 2×overscan` 个 DOM 行）。
 *
 * 行内不再写任何内联样式：种类 → 类名（`bio-tree-*`），缩进 → `data-depth`，
 * 构件分类色 → 标签上的 `--bio-tree-tone` 变量。滚动复用时只做
 * textContent/class/dataset 三类赋值。
 */
function createTreeRowFactory(ownerDocument, rows, view) {
  return (index, reuse) => {
    const model = rows[index]
    let element = reuse
    if (element === undefined) {
      element = ownerDocument.createElement('div')
      element.addEventListener('click', (event) => {
        const at = Number(element.dataset.index)
        const row = rows[at]
        const target = event?.target
        const action =
          target !== null && typeof target === 'object' ? target.dataset?.action : undefined
        if (action === 'delete-link' && row?.kind === 'item' && row.item?.kind === 'link') {
          // 删除是行内动作：不能同时触发"打开编辑对话框"。
          event.stopPropagation()
          requestLinkDelete(view, row.item.link ?? { id: row.item.id })
          return
        }
        if (
          action === 'delete-rigid-link' &&
          row?.kind === 'item' &&
          row.item?.kind === 'rigid-link'
        ) {
          event.stopPropagation()
          requestRigidLinkDelete(view, row.item.rigidLink ?? { id: row.item.id })
          return
        }
        if (
          action === 'delete-isolated' &&
          row?.kind === 'item' &&
          row.item?.kind === 'node' &&
          row.item?.isolated === true
        ) {
          event.stopPropagation()
          requestIsolatedNodeDelete(view, row.item)
          return
        }
        handleTreeRowClick(row, view)
      })
      // P336：组头的展开/折叠也走键盘（Enter / Space）。
      // 交互项 / 说明动作 / 展开更多行同样支持 Enter / Space 激活，并对可删条目支持 Delete。
      // 监听器只在行创建时绑一次，行复用时按 data-index 现查当前行——不用旧行的闭包。
      element.addEventListener('keydown', (event) => {
        const key = event?.key
        const at = Number(element.dataset.index)
        const row = rows[at]
        if (row === undefined) return
        if (element.dataset.treeKind === 'group-header') {
          if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') return
          event.preventDefault?.()
          if (row?.kind !== 'group-header') return
          view?.ui?.toggleGroup?.(row.group, { focus: true })
          return
        }
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          if (row.kind === 'more' || (row.kind === 'note' && row.action !== undefined) || row.kind === 'item') {
            event.preventDefault?.()
            handleTreeRowClick(row, view)
          }
          return
        }
        if ((key === 'Delete' || key === 'Backspace') && row.kind === 'item' && row.item !== null && row.item !== undefined) {
          if (row.item.kind === 'link') {
            event.preventDefault?.()
            requestLinkDelete(view, row.item.link ?? { id: row.item.id })
          } else if (row.item.kind === 'rigid-link') {
            event.preventDefault?.()
            requestRigidLinkDelete(view, row.item.rigidLink ?? { id: row.item.id })
          } else if (row.item.kind === 'node' && row.item.isolated === true) {
            event.preventDefault?.()
            requestIsolatedNodeDelete(view, row.item)
          }
        }
      })
    }

    const children = ensureRowChildren(element, ownerDocument)
    for (const child of children) resetRowChild(child)
    clearRowDataset(element)
    // 行复用：上一行可能是可聚焦的组头，改成普通行前清掉键盘/ARIA 语义。
    element.removeAttribute('role')
    element.removeAttribute('tabindex')
    element.removeAttribute('aria-expanded')
    element.removeAttribute('aria-label')

    const depth = typeof model?.depth === 'number' ? model.depth : 0
    applyRowBox(element, depth)
    const arrow = children[0]
    const label = children[1]
    const detail = children[2]
    const badge = children[3]
    const action = children[4]

    element.className = 'bio-tree-row'
    element.removeAttribute('title')

    arrow.className = 'bio-tree-row-arrow'
    label.className = 'bio-tree-row-label'
    detail.className = 'bio-tree-row-detail'
    badge.className = 'bio-tree-row-badge'
    action.className = 'bio-tree-row-action'

    if (model === undefined) {
      element.dataset.treeKind = 'unknown'
      return element
    }

    element.dataset.treeKind = model.kind

    if (model.kind === 'group-header') {
      element.className = 'bio-tree-row bio-tree-group-header'
      element.dataset.groupHeader = model.groupKey
      // P336：展开/折叠只给符号，不给文字（+ 折叠 / − 展开；读屏靠 aria-expanded）。
      arrow.textContent = model.collapsed ? '+' : '−'
      label.textContent = model.label
      if (model.badge !== undefined) badge.textContent = model.badge
      // 组头可聚焦、可回车/空格切换：虚拟列表没有 role=tree，所以按按钮语义给。
      element.setAttribute('role', 'button')
      element.setAttribute('tabindex', '0')
      element.setAttribute('aria-expanded', model.collapsed ? 'false' : 'true')
      element.setAttribute('aria-label', model.label)
      return element
    }

    if (model.kind === 'child-header') {
      element.className = 'bio-tree-row bio-tree-child-header'
      element.dataset.groupChild = model.childKey
      arrow.hidden = true
      label.textContent = `${model.label}（${String(model.count)}）`
      return element
    }

    if (model.kind === 'note') {
      element.className = 'bio-tree-row bio-tree-note'
      arrow.hidden = true
      label.textContent = model.text
      // 空定义组的说明行可点进「定义」对话框（没有动作时仍是普通说明）。
      if (model.action !== undefined) {
        element.className = 'bio-tree-row bio-tree-note is-actionable'
        element.dataset.action = String(model.action.kind ?? '')
        element.setAttribute('role', 'button')
        element.setAttribute('tabindex', '0')
        element.setAttribute('aria-label', model.text)
      }
      return element
    }

    if (model.kind === 'more') {
      element.className = 'bio-tree-row bio-tree-more'
      element.dataset.action = 'show-more'
      element.dataset.group = model.groupKey
      arrow.hidden = true
      label.textContent = t('workbench.tree.more', { count: formatCount(model.remaining) })
      element.setAttribute('role', 'button')
      element.setAttribute('tabindex', '0')
      element.setAttribute('aria-label', label.textContent)
      return element
    }

    // 普通条目（节点/构件/板墙/支座/约束/预应力/荷载/施工阶段）。
    const item = model.item
    if (item === null || item === undefined) {
      element.className = 'bio-tree-row bio-tree-note'
      arrow.hidden = true
      return element
    }
    const isStage = item.kind === 'stage' || item.kind === 'stage-all'
    const selectable = isStage
      ? typeof view?.onStageChange === 'function'
      : item.kind === 'node' ||
        item.kind === 'member' ||
        item.kind === 'link' ||
        item.kind === 'rigid-link' ||
        item.kind === 'support' ||
        // 截面/材料行只读但可点击（选中引用它的构件），没有编辑/删除动作。
        item.kind === 'section' ||
        item.kind === 'material'
    let className = 'bio-tree-row bio-tree-item'
    if (isStage) className += ' bio-tree-stage'
    if (selectable) className += ' is-selectable'
    if (item.kind === 'section' || item.kind === 'material') {
      className += ' bio-tree-definition'
    }
    const interactive =
      selectable ||
      item.kind === 'time-function' ||
      item.kind === 'mass-source' ||
      item.kind === 'group'
    if (item.kind === 'link' || item.kind === 'rigid-link') className += ' bio-tree-link'
    if (item.selected === true) {
      className += isStage ? ' is-active' : ' is-selected'
    }
    element.className = className
    element.dataset.itemKind = item.kind
    element.dataset.itemId = String(item.id)
    if (typeof item.memberKind === 'string') element.dataset.memberKind = item.memberKind
    if (typeof item.surfaceBehavior === 'string') {
      element.dataset.surfaceBehavior = item.surfaceBehavior
    }
    arrow.hidden = true
    label.textContent = typeof item.label === 'string' ? item.label : ''
    if (interactive) {
      element.setAttribute('role', 'button')
      element.setAttribute('tabindex', '0')
      if (label.textContent !== '') element.setAttribute('aria-label', label.textContent)
    }
    // 维度分类色：只加一条左边线，字号 / 行高 / 缩进都不变。tone 是
    // labels.js 给的数据色，经行级变量传入 CSS（不在这里写裸色值）。
    if (typeof item.tone === 'string' && item.tone !== '') {
      label.className = 'bio-tree-row-label has-tone'
      label.style.setProperty('--bio-tree-tone', item.tone)
    }
    // 编组色块（P7.3）：颜色经 CSS 变量传入，行本身不写内联色值；没有颜色时
    // 去掉 class 与 dataset，避免复用的行残留上一组的颜色。
    if (typeof item.swatch === 'string' && item.swatch !== '') {
      addClassToken(label, 'has-swatch')
      label.style.setProperty('--bio-tree-swatch', item.swatch)
      element.dataset.swatch = item.swatch
    } else {
      removeClassToken(label, 'has-swatch')
      element.removeAttribute('data-swatch')
    }
    if (item.detail !== undefined) detail.textContent = item.detail
    if (item.badge !== undefined) badge.textContent = item.badge
    // 定义行的悬停提示（完整引用构件清单）由 buildModelTree 预先拼好。
    if (typeof item.title === 'string' && item.title !== '') element.title = item.title
    if (item.kind === 'link') {
      // 连接条目信息量最大（编号/名称/两端坐标/刚度摘要），默认 248px 左栏
      // 放不下：标签保持完整、副标题可压缩，完整内容另放进 title 悬停提示。
      // 删除动作始终在最右，不被长副标题挤走。
      action.className = 'bio-tree-row-action is-visible'
      action.textContent = t('workbench.link.delete')
      action.dataset.action = 'delete-link'
      action.dataset.itemId = String(item.id)
      action.title = t('workbench.link.delete-title', { id: String(item.id) })
      element.title = `${label.textContent} · ${item.detail ?? ''}`
    } else if (item.kind === 'rigid-link') {
      action.className = 'bio-tree-row-action is-visible'
      action.textContent = t('workbench.rigid-link.delete')
      action.dataset.action = 'delete-rigid-link'
      action.dataset.itemId = String(item.id)
      action.title = t('workbench.rigid-link.delete-title', { id: String(item.id) })
      element.title = `${label.textContent} · ${item.detail ?? ''}`
    } else if (item.kind === 'node' && item.isolated === true) {
      badge.hidden = false
      action.className = 'bio-tree-row-action is-visible'
      action.textContent = t('workbench.isolated.delete')
      action.dataset.action = 'delete-isolated'
      action.dataset.itemId = String(item.id)
      action.title = t('workbench.isolated.delete-title', { id: String(item.id) })
      element.title = `${label.textContent}${item.detail === undefined ? '' : ` · ${item.detail}`}`
    }
    return element
  }
}

/**
 * 标题行（标题 + 全部展开 / 全部折叠）。
 *
 * 两个按钮是**纯前端视图状态**的入口：只改面板 ui，不写文档、不进撤销、
 * 不发 document-changed。没有分组（空树）时保留按钮但置灰，并把原因写进
 * `title` / `aria-label`——直接隐藏会让用户不知道为什么这里少了两个入口。
 *
 * @param {object} view
 * @param {{disabled: boolean, reason: string}} state
 */
function renderTreeHeading(view, state) {
  const button = (action, label, title) =>
    h(
      'button',
      {
        type: 'button',
        class: 'bio-model-tree-action',
        disabled: state.disabled === true,
        title: state.disabled === true ? state.reason : title,
        ariaLabel: state.disabled === true ? state.reason : title,
        dataset: { action },
        onClick: () => {
          if (state.disabled === true) return
          if (action === 'expand-all') view?.ui?.expandAll?.()
          else view?.ui?.collapseAll?.()
        },
      },
      label,
    )

  return h(
    'h3',
    { class: 'bio-model-tree-heading' },
    h('span', { class: 'bio-model-tree-heading-text' }, t('workbench.tree.title')),
    h(
      'span',
      { class: 'bio-model-tree-actions' },
      // P339 用户裁决：按钮**只显示符号**（+ / −），不再渲染「全部展开 /
      // 全部折叠」文字——标题行右侧留给操作本身，文字说明放进 title 与
      // aria-label（读屏与 hover 仍能知道它是"全部展开"）。
      button('expand-all', '+', t('workbench.tree.expand-all-title')),
      button('collapse-all', '−', t('workbench.tree.collapse-all-title')),
    ),
  )
}

/** 纯函数：视图状态 → 模型树 vnode。 */
export function renderModelTree(view) {
  // 注入只做一次（WeakSet 按文档）；没有注入器的旧宿主只失去观感。
  // 这里用全局 document 覆盖"空树"分支——它没有 mountTree 的滚动容器可取 doc。
  ensureModelTreeStyles(
    view,
    typeof globalThis.document === 'object' ? globalThis.document : undefined,
  )
  const model = buildModelTree(view)
  if (model.empty) {
    return h(
      'section',
      { class: 'bio-model-tree' },
      renderTreeHeading(view, {
        disabled: true,
        reason: t('workbench.tree.actions-empty'),
      }),
      h('p', { class: 'bio-model-tree-note' }, model.message),
    )
  }

  // 外部选择（视口 / 表格 / 属性面板）落在折叠组里时**先**自动展开该组，
  // 再拍平行数组：拍平之后再改状态，目标行这一帧就已经被折掉了。
  view?.ui?.autoExpandForSelection?.(view.selection)

  const collapsed = (group) => view?.ui?.isCollapsed?.(group) === true
  // P336：材料组不再单独置顶成“表头块”，而是作为扁平数组里的第 1 组，
  // 与其余 9 组共用同一个滚动 body —— 材料行随主树一起滚动。
  // 10 万构件的拍平 / 懒加载契约不变（材料组同样受 limitFor 限制）。
  const rows = flattenModelTree(model, {
    isCollapsed: collapsed,
    limitFor: (group) => view?.ui?.limitFor?.(group?.key) ?? TREE_LIST_LIMIT,
  })

  return h(
    'section',
    // 左栏高度由外壳的 .bio-slot-body 决定；.bio-model-tree 接一条确定高度的
    // flex 链，下面的滚动区才有上界（否则占位高度会把它撑到 count×rowHeight）。
    { class: 'bio-model-tree' },
    renderTreeHeading(view, {
      disabled: model.groups.length === 0,
      reason: t('workbench.tree.actions-empty'),
    }),
    model.message === '' ? null : h('p', { class: 'bio-model-tree-note' }, model.message),
    model.stageProblem === null
      ? null
      : h('p', { class: 'bio-model-tree-note' }, model.stageProblem),
    model.stage === null
      ? null
      : h(
          'div',
          { class: 'bio-tree-stage-banner' },
          t('workbench.tree.stage-banner', {
            index: model.stage.index + 1,
            name: model.stage.name,
          }) +
            t('workbench.tree.stage-banner-detail', {
              active: model.stage.activeCount,
              total: model.stage.totalCount,
            }),
          h(
            'span',
            {
              class: 'bio-tree-stage-banner-link',
              onClick: () => view?.onStageChange?.(null),
              dataset: { action: 'show-all-stages' },
            },
            t('workbench.tree.show-all-stages'),
          ),
        ),
    h('div', {
      class: 'bio-tree-scroll',
      dataset: { treeScroll: '1' },
      ref: (element) => view?.ui?.mountTree?.(element, rows, view),
    }),
    h(
      'p',
      { class: 'bio-model-tree-note is-footer' },
      model.groupCount === 0
        ? t('workbench.tree.no-groups')
        : t('workbench.tree.extra-groups', {
            count: model.groupCount,
            kinds: model.groupKinds.join(' / '),
          }),
    ),
  )
}

/**
 * 选择对象所在的分组 key（外部选择自动展开用）。
 *
 * 只把**几何实体**映射到组：构件按 kind 落 members / slabs / solids（与树
 * 分组同一条 `isSurfaceKind` 判定），节点/支座/连接/刚性连接各归其组。
 * 未知 kind 返回 undefined（不展开任何组，也不抛异常——选择可能来自旧版
 * 视口或别的插件）。
 *
 * @param {object | null | undefined} document
 * @param {{kind?: string, id?: number} | null | undefined} selection
 * @returns {string | undefined}
 */
function selectionGroupKey(document, selection) {
  const kind = typeof selection?.kind === 'string' ? selection.kind : undefined
  if (kind === undefined) return undefined
  if (kind === 'node') return 'nodes'
  if (kind === 'support') return 'supports'
  if (kind === 'link') return 'constraints'
  if (kind === 'rigid-link') return 'rigid-links'
  if (kind === 'group') return 'groups'
  if (kind === 'section') {
    const numId = finiteNumber(selection?.id)
    const strId = typeof selection?.id === 'string' ? selection.id : undefined
    const hasId = (list) =>
      asArray(list).some(
        (entry) =>
          (numId !== undefined && finiteNumber(entry?.id) === numId) ||
          (strId !== undefined && entry?.id === strId),
      )
    if (hasId(document?.surfaceSections)) return 'surface-sections'
    if (hasId(document?.solidSections)) return 'solid-sections'
    if (hasId(document?.cableSections)) return 'cable-sections'
    return 'frame-sections'
  }
  if (kind === 'material') return 'materials'
  if (kind !== 'member') return undefined
  const id = finiteNumber(selection?.id)
  if (id === undefined) return undefined
  const member = asArray(document?.members).find((entry) => finiteNumber(entry?.id) === id)
  if (member === undefined) return undefined
  if (isSurfaceKind(member?.kind)) return 'slabs'
  if (member?.kind === 'solid') return 'solids'
  if (member?.kind === 'cable') return 'cables'
  return 'members'
}

/** 一次选择的身份：同一个选择不重复触发自动展开（"一次性"）。 */
function selectionIdentityOf(selection) {
  const kind = typeof selection?.kind === 'string' ? selection.kind : ''
  const id = finiteNumber(selection?.id)
  return `${kind}:${id === undefined ? '' : String(id)}`
}

/**
 * 重绘后把焦点还给刚用键盘切换的组头。
 *
 * 虚拟列表只渲染可见窗口，所以先看该组头是否已渲染；不在窗口里就先
 * `scrollToIndex` 把它滚进来。整棵新面板此刻可能还挂在游离容器里
 *（renderDom 先建树、paint 末尾才 replaceChildren），对游离节点 focus()
 * 不生效，因此等这一帧挂载完成后再聚焦；节点已断开就放弃。
 */
function focusGroupHeader(host, list, rows, groupKey) {
  const index = rows.findIndex(
    (row) => row?.kind === 'group-header' && row.groupKey === groupKey,
  )
  if (index < 0) return
  const range = list?.visibleRange
  const rendered = range !== undefined && index >= range.start && index < range.end
  if (!rendered) list?.scrollToIndex?.(index)
  const selector = `[data-group-header="${String(groupKey).replace(/["\\]/g, '\\$&')}"]`
  const findRow = () => host.querySelector?.(selector) ?? null
  queueMicrotask(() => {
    const row = findRow()
    if (row === null || typeof row.focus !== 'function') return
    if (row.isConnected === false) return
    row.focus()
  })
}

/**
 * 面板自己的折叠/懒加载/滚动状态：只重画这一个面板，不广播给别的面板。
 *
 * ## 折叠状态的三层（P7.7）
 *
 * ```
 * autoExpanded（选择自动展开，一次性）> 单组手动覆盖 > allMode > 默认折叠
 * ```
 *
 * - `allMode`：'expanded' / 'collapsed' / `null`（缺省 = 全部折叠）；
 *   「全部展开 / 全部折叠」把它设成前两者并**清空**单组覆盖，于是"全部"
 *   对当前所有组、以及将来新增的组都立即生效，不需要逐组写 key。
 * - `overrides`：用户点单个组头的手动开关；只写这一组，`allMode` 不动。
 * - `autoExpanded`：外部选择（视口 / 表格 / 属性面板）落到折叠组时的一次性
 *   展开。它不写进 `overrides`（不冒充用户手动展开），也不改 `allMode`；
 *   用户手动开关该组或点「全部」时清掉。
 *
 * 状态**不持久化**：刷新后回到默认全部折叠。
 *
 * 重置时机：换工作区。文档 `guid` 是跨重画的稳定身份，编辑（guid 不变）
 * 不该丢掉用户已经打开的组或已加载的 500 条；切到另一份文档（guid 变了）
 * 则回到默认，否则 A 工作区展开的节点组/加载的 1000 条会在 B 工作区里
 * 莫名其妙地出现。
 *
 * @param {() => void} repaint
 * @param {ReturnType<typeof import('./store.js').createWorkbenchStore>} [store]
 */
function createModelTreeUi(repaint, store) {
  const overrides = new Map()
  const autoExpanded = new Set()
  const limits = new Map()
  const scrollTops = new Map()
  /** @type {'expanded' | 'collapsed' | null} 缺省 null = 全部折叠。 */
  let allMode = null
  /** 上一次选择身份：同一次选择重复重绘时不再自动展开。 */
  let lastSelectionIdentity = null
  let currentList = null
  /**
   * 键盘切换组头后，重绘完成要把焦点还回同一个组头（否则一次 Enter 之后
   * 焦点掉到 body，第二次按键失效）。值为空表示本次重绘不需要还焦点。
   */
  let pendingFocusGroup = null
  let identityInitialized = false
  let lastIdentity = null

  const documentIdentity = () => {
    const document = store?.state?.document
    if (document === null || document === undefined) return null
    return typeof document.guid === 'string' && document.guid.length > 0
      ? document.guid
      : document
  }

  /** 换工作区时清空手动状态；同一文档（含编辑）保留。 */
  const syncDocument = () => {
    const identity = documentIdentity()
    if (!identityInitialized || identity !== lastIdentity) {
      identityInitialized = true
      lastIdentity = identity
      overrides.clear()
      autoExpanded.clear()
      limits.clear()
      allMode = null
      lastSelectionIdentity = null
      pendingFocusGroup = null
      scrollTops.set('tree', 0)
    }
  }

  const collapsedNow = (group) => {
    const key = typeof group === 'string' ? group : group?.key
    if (typeof key !== 'string') return true
    // 选择自动展开是一次性强制：它必须盖过手动覆盖/全局模式，否则"选了却在
    // 折叠组里看不见"。用户下一次手动开关该组会把它清掉（见 toggleGroup）。
    if (autoExpanded.has(key)) return false
    if (overrides.has(key)) return overrides.get(key) === true
    return allMode !== 'expanded'
  }

  const destroyCurrent = () => {
    if (currentList === null) return
    try {
      currentList.destroy()
    } catch (error) {
      console.error('[bio-workbench-client] 模型树虚拟列表销毁失败', error)
    }
    currentList = null
  }

  return {
    isCollapsed(group) {
      syncDocument()
      return collapsedNow(group)
    },
    /**
     * 开关一个组。
     *
     * @param {object|string} group 组对象或组 key
     * @param {{focus?: boolean}} [options] `focus:true` 表示键盘触发，重绘后
     *   把焦点还回该组头；鼠标点击不需要（鼠标不会把焦点移到 div 上）。
     */
    toggleGroup(group, options = {}) {
      const key = typeof group === 'string' ? group : group?.key
      if (typeof key !== 'string') return
      syncDocument()
      const next = !collapsedNow(group)
      // 手动开关落到这一组：先清掉它的"选择自动展开"瞬态，否则用户点了却没反应。
      autoExpanded.delete(key)
      overrides.set(key, next)
      pendingFocusGroup = options?.focus === true ? key : null
      repaint()
    },
    /**
     * 外部选择落到折叠组时自动展开（一次性）。
     *
     * 只在**选择身份变化**时触发：同一个选择反复重绘不会反复展开，用户把它
     * 折回去后不会被下一次无关重绘又弹开。不改 `overrides`/`allMode`。
     */
    autoExpandForSelection(selection) {
      syncDocument()
      const identity = selectionIdentityOf(selection)
      if (identity === lastSelectionIdentity) return
      lastSelectionIdentity = identity
      const key = selectionGroupKey(store?.state?.document, selection)
      if (key === undefined) return
      if (collapsedNow(key)) autoExpanded.add(key)
    },
    /** 「全部展开」：清空单组覆盖/自动展开，所有组（含动态组）立即展开。 */
    expandAll() {
      syncDocument()
      overrides.clear()
      autoExpanded.clear()
      allMode = 'expanded'
      repaint()
    },
    /** 「全部折叠」：清空单组覆盖/自动展开，所有组回到组头。 */
    collapseAll() {
      syncDocument()
      overrides.clear()
      autoExpanded.clear()
      allMode = 'collapsed'
      repaint()
    },
    /** 某个列表组当前显示多少条（默认 500）。 */
    limitFor(groupKey) {
      syncDocument()
      if (typeof groupKey !== 'string') return TREE_LIST_LIMIT
      return limits.get(groupKey) ?? TREE_LIST_LIMIT
    },
    /** 「显示更多」：上限 +500 后重画。 */
    showMore(groupKey) {
      if (typeof groupKey !== 'string') return
      syncDocument()
      const current = limits.get(groupKey) ?? TREE_LIST_LIMIT
      limits.set(groupKey, current + TREE_LIST_LIMIT_STEP)
      repaint()
    },
    /** 诊断/测试用：当前虚拟列表（重绘后会被替换）。 */
    get list() {
      return currentList
    },
    mountTree(host, rows, view) {
      destroyCurrent()
      if (host === null || host === undefined) return
      const ownerDocument = host.ownerDocument
        ?? (typeof globalThis.document === 'object' ? globalThis.document : undefined)
      if (ownerDocument === undefined) return
      // 行 DOM 由虚拟列表按可见窗口创建；样式必须在第一行产生前注入。
      ensureModelTreeStyles(view, ownerDocument)
      const list = createVirtualList({
        scrollHost: host,
        rowHeight: TREE_ROW_HEIGHT,
        overscan: TREE_OVERSCAN,
        renderRow: createTreeRowFactory(ownerDocument, rows, view),
        fallbackViewportHeight: TREE_FALLBACK_VIEWPORT,
        onScroll(scrollTop) {
          scrollTops.set('tree', scrollTop)
        },
      })
      currentList = list
      list.setCount(rows.length)
      const saved = scrollTops.get('tree') ?? 0
      if (saved > 0) list.scrollToIndex(Math.floor(saved / TREE_ROW_HEIGHT))
      if (pendingFocusGroup !== null) {
        focusGroupHeader(host, list, rows, pendingFocusGroup)
        pendingFocusGroup = null
      }
    },
    dispose() {
      destroyCurrent()
      pendingFocusGroup = null
    },
  }
}

/** 造一个绑定指定 store 的模型树面板（测试用）。 */
export function createModelTreePanel(store) {
  return createPanel({
    id: 'struct-workbench.model-tree',
    title: () => t('workbench.tree.panel'),
    slot: 'left',
    order: 10,
    icon: '▤',
    // 左栏槽位高度确定；pad/body 接成 flex 链，内部滚动区才有上界。
    padStyle: 'height:100%;min-height:0;display:flex;flex-direction:column;box-sizing:border-box',
    bodyStyle: 'display:flex;flex-direction:column;flex:1 1 auto;min-height:0',
    store,
    render: renderModelTree,
    createUi: createModelTreeUi,
  })
}

/** 客户端插件注册的模型树面板（左栏槽位）。 */
export const modelTreePanel = createModelTreePanel(defaultStore)
