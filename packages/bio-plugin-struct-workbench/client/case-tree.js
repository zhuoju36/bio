/**
 * **工况树 + 状态表**（ADR-0024 §2）：把依赖图与状态机画成右侧「分析」段的一棵树。
 *
 * ## 为什么是一棵树而不是三张表
 *
 * 用户要回答的问题是"这条工况为什么没结果"。分开的工况表 / 组合表 / 状态表
 * 只能回答"它是什么状态"，回答不了"它卡在谁身上"。树把**依赖边**画出来：
 * `A → B（续算）`、`组合 ← 工况`，于是"前置没完成"这件事在结构上可见，
 * 不必去翻 `problems` 的文字。
 *
 * ## 依赖边从哪来（与 `buildCaseGraph` 同规则）
 *
 * | 边 | 字段 |
 * |---|---|
 * | 续算 | `case.continuesFrom` |
 * | 组合 | `combination.factors` 的每个工况名 |
 * | 反应谱 / 模态叠加时程 | `spec.modalCase` |
 * | 屈曲 | `spec.referenceCase` |
 * | 超静定 | `spec.fromCase` |
 *
 * 浏览器拿不到 `bio-struct-analysis` 的 TS 模块（那是服务端插件），所以这里按
 * **同一张表**再写一遍纯函数。漂移风险由测试钉住：`case-tree.test.js` 对每种边
 * 各有一条用例，服务端 `case-graph.test.ts` 覆盖同样的字段。两处一起改。
 *
 * ## 状态从哪来
 *
 * 只读 `run.result.statuses`（工况名 → 状态）与 `run.result.problems`
 * （未完成 / 未启动的原因）。**不从 `run.result.cases` 反推工况状态**：模态 /
 * 反应谱 / 时程工况的结果不在 `cases` 里，按"有没有静力结果"判断会把它们误报成
 * 未运行。组合没有状态表条目，按"结果里有没有它"判断（组合结果只有在分项全部
 * 完成时才会产生）。
 *
 * ## 右键菜单为什么是"就地展开"而不是浮动菜单
 *
 * 浮动菜单要自己算坐标、自己处理滚动 / 重绘后的失效位置；而本面板每次 store
 * 通知都会整体重绘，浮动层会在重绘后指向一个已经不在的节点。就地展开一行按钮
 * 没有坐标系问题，动作对象就是当前节点，测试也能直接用 DOM 替身点到。
 *
 * ## 为什么默认全部折叠
 *
 * 工况 / 组合的**依赖行**是"这条工况卡在谁身上"的说明，不是主信息。文档一多
 * （反应谱接模态、续算链、组合分项），全部铺开会把状态徽标挤成一片次要文字，
 * 用户反而要滚动才能找到自己要的那条。所以每个节点初态 collapsed，只有用户
 * 点箭头才展开它的依赖行；选中、求解、快照刷新都不自动展开——那些是"发生了什么"，
 * 不是"用户想看谁的依赖"。折叠状态只在**同一份文档内**保留（guid 不变），
 * 换工作区（guid 变）或用户重新打开/导入文档（file-commands 的 opened 事件，
 * guid 可能不变）回到全折叠：A 工作区打开的续算链不该在 B 工作区里出现。
 */

import { t } from './i18n.js'
import { requireConfirm } from './dialog-confirm.js'
import { blockedNotice, canEditModel } from './model-lock.js'
import { CASE_TYPE_LABELS, openCaseDialog } from './case-dialog.js'
import { openCombinationDialog } from './combination-dialog.js'
import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, LIST_STYLE, NOTE_STYLE } from './styles.js'
import { h } from './vdom.js'

/** 面板 id / 槽位 / 分组。 */
export const CASE_TREE_PANEL_ID = 'struct-workbench.case-tree'

/**
 * 文件命令打开/导入一份文档后广播的窗口事件（与 `file-commands.js` 同名）。
 *
 * 这里不 import 那个模块：工况树只需要"文档被换个份了"这一个事实，没必要把
 * 文件命令（及其对话框依赖）拖进树面板的模块图。事件名是两处共享的契约，
 * 改动时一起改；`model-lock.js` 也是同一约定。
 */
const DOCUMENT_OPENED_EVENT = 'bio:document-opened'

/** 「运行此工况」的窗口事件（由 `analysis-commands` 接管，带 busy 闸门）。 */
export const RUN_CASE_EVENT = 'bio:struct-run-case'

/**
 * 状态 → 徽标文案 / 颜色（ADR-0024 §2 的四态 + running）。
 *
 * `label` 用 getter：颜色是常量、文案要跟着当前语言走。语言切换只重画不
 * 重新 import，写成普通属性会让徽标停在启动时的语言上。
 */
export const CASE_STATUS_BADGES = Object.freeze({
  finished: {
    get label() {
      return t('workbench.case-tree.status.finished')
    },
    color: '#3f9d5a',
  },
  'not-run': {
    get label() {
      return t('workbench.case-tree.status.not-run')
    },
    color: '#7d8b9a',
  },
  'could-not-start': {
    get label() {
      return t('workbench.case-tree.status.could-not-start')
    },
    color: '#e0a23c',
  },
  'not-finished': {
    get label() {
      return t('workbench.case-tree.status.not-finished')
    },
    color: '#e0584c',
  },
  running: {
    get label() {
      return t('workbench.case-tree.status.running')
    },
    color: '#4cc2ff',
  },
})

/** 依赖边来源 → 显示名（与 `CASE_DEPENDENCY_REASONS` 一一对应；getter 同上）。 */
export const DEPENDENCY_REASON_LABELS = Object.freeze({
  get continuesFrom() {
    return t('workbench.case-tree.dep.continuesFrom')
  },
  get combination() {
    return t('workbench.case-tree.dep.combination')
  },
  get modalCase() {
    return t('workbench.case-tree.dep.modalCase')
  },
  get referenceCase() {
    return t('workbench.case-tree.dep.referenceCase')
  },
  get fromCase() {
    return t('workbench.case-tree.dep.fromCase')
  },
})

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function stringOf(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * 一条工况的**专属依赖**（不含组合边）。
 *
 * 与 `case-graph.ts` 的 `directDependenciesOf` 同规则：畸形 `spec` 跳过，
 * 只负责"能读出边就读"。
 */
export function caseDependencies(loadCase) {
  const edges = []
  if (loadCase === null || typeof loadCase !== 'object') return edges
  const continuesFrom = stringOf(loadCase.continuesFrom)
  if (continuesFrom !== undefined) edges.push({ name: continuesFrom, reason: 'continuesFrom' })
  const spec = loadCase.spec
  if (spec === null || typeof spec !== 'object') return edges
  const type = loadCase.type
  if (type === 'response-spectrum' || type === 'time-history') {
    const modalCase = stringOf(spec.modalCase)
    if (modalCase !== undefined) edges.push({ name: modalCase, reason: 'modalCase' })
  }
  if (type === 'buckling') {
    const referenceCase = stringOf(spec.referenceCase)
    if (referenceCase !== undefined) edges.push({ name: referenceCase, reason: 'referenceCase' })
  }
  if (type === 'hyperstatic') {
    const fromCase = stringOf(spec.fromCase)
    if (fromCase !== undefined) edges.push({ name: fromCase, reason: 'fromCase' })
  }
  return edges
}

/** 文档里的工况（畸形条目跳过；名字缺失的条目无法成为树节点）。 */
function documentCases(document) {
  const result = []
  for (const loadCase of asArray(document?.loadCases)) {
    if (loadCase === null || typeof loadCase !== 'object') continue
    const name = stringOf(loadCase.name)
    if (name === undefined) continue
    result.push({ name, loadCase })
  }
  return result
}

/** 文档里的组合（畸形条目跳过）。 */
function documentCombinations(document) {
  const result = []
  for (const combination of asArray(document?.loadCombinations)) {
    if (combination === null || typeof combination !== 'object') continue
    const name = stringOf(combination.name)
    if (name === undefined) continue
    result.push({ name, combination })
  }
  return result
}

/** 一条工况的状态（缺状态表 / 未知名字 → `not-run`）。 */
function caseStatusOf(run, name) {
  const statuses = run?.result?.statuses
  if (statuses === null || typeof statuses !== 'object' || Array.isArray(statuses)) return 'not-run'
  const status = statuses[name]
  return typeof status === 'string' && Object.hasOwn(CASE_STATUS_BADGES, status) ? status : 'not-run'
}

/** 问题原因（只对未完成 / 未启动的工况有）。 */
function problemOf(run, name) {
  const problems = run?.result?.problems
  if (problems === null || typeof problems !== 'object' || Array.isArray(problems)) return undefined
  const problem = problems[name]
  if (problem === null || typeof problem !== 'object') return undefined
  return stringOf(problem.message)
}

/** 结果里是否有它（组合用；工况不用这个判断）。 */
function hasResult(run, name) {
  const cases = run?.result?.cases
  if (cases === null || typeof cases !== 'object' || Array.isArray(cases)) return false
  return Object.hasOwn(cases, name)
}

/** 状态徽标：`{ label, color, title }`。 */
export function statusBadge(status, problemMessage) {
  const badge = CASE_STATUS_BADGES[status] ?? CASE_STATUS_BADGES['not-run']
  return {
    status,
    label: badge.label,
    color: badge.color,
    title:
      problemMessage ??
      (status === 'finished'
        ? t('workbench.case-tree.title.finished')
        : status === 'not-run'
          ? t('workbench.case-tree.title.not-run')
          : status === 'running'
            ? t('workbench.case-tree.title.running')
            : t('workbench.case-tree.title.unknown')),
  }
}

/**
 * 纯函数：视图状态 → 树节点。
 *
 * 返回的 `nodes` 顺序 = 文档顺序（工况先、组合后）：树是"文档里有什么"的视图，
 * 不做拓扑排序——拓扑序是**执行计划**（`planRun`）的事，混进展示层会让"文档里
 * 第 3 条工况"在树上换位置。
 *
 * @param {object} view 工作台 store 快照（含 document / run / stale / api / source）
 */
export function buildCaseTree(view) {
  const document = view?.document
  if (document === null || document === undefined) {
    return {
      empty: true,
      message: view?.documentError ?? t('workbench.case-tree.no-document'),
      nodes: [],
      summary: '',
      counts: { total: 0, finished: 0, 'not-run': 0, 'could-not-start': 0, 'not-finished': 0 },
    }
  }
  const run = view?.stale === true ? undefined : view?.run
  const cases = documentCases(document)
  const combinations = documentCombinations(document)
  const caseByName = new Map(cases.map((entry) => [entry.name, entry.loadCase]))
  const counts = { total: 0, finished: 0, 'not-run': 0, 'could-not-start': 0, 'not-finished': 0 }

  const nodes = []
  for (const { name, loadCase } of cases) {
    const status = caseStatusOf(run, name)
    counts.total += 1
    if (Object.hasOwn(counts, status)) counts[status] += 1
    const problem = problemOf(run, name)
    const dependencies = caseDependencies(loadCase).map((edge) => {
      const target = caseByName.get(edge.name)
      return {
        name: edge.name,
        reason: edge.reason,
        reasonLabel: DEPENDENCY_REASON_LABELS[edge.reason] ?? edge.reason,
        missing: target === undefined,
        status: target === undefined ? undefined : caseStatusOf(run, edge.name),
      }
    })
    nodes.push({
      kind: 'case',
      name,
      type: typeof loadCase.type === 'string' ? loadCase.type : undefined,
      typeLabel: CASE_TYPE_LABELS[loadCase.type] ?? String(loadCase.type ?? t('workbench.case-tree.unknown-type')),
      status,
      badge: statusBadge(status, problem),
      dependencies,
      notImplemented: ['moving-load', 'steady-state', 'psd', 'hyperstatic'].includes(loadCase.type),
      loadCase,
    })
  }
  for (const { name, combination } of combinations) {
    const finished = hasResult(run, name)
    const problem = problemOf(run, name)
    const status = finished ? 'finished' : 'not-run'
    const dependencies = Object.keys(
      combination.factors !== null &&
        typeof combination.factors === 'object' &&
        !Array.isArray(combination.factors)
        ? combination.factors
        : {},
    ).map((caseName) => {
      const target = caseByName.get(caseName)
      return {
        name: caseName,
        reason: 'combination',
        reasonLabel: DEPENDENCY_REASON_LABELS.combination,
        missing: target === undefined,
        status: target === undefined ? undefined : caseStatusOf(run, caseName),
      }
    })
    nodes.push({
      kind: 'combination',
      name,
      type: undefined,
      typeLabel: t('workbench.tree.combinations'),
      status,
      badge: finished
        ? statusBadge('finished', undefined)
        : statusBadge('not-run', problem ?? t('workbench.case-tree.combination-pending')),
      dependencies,
      notImplemented: false,
      combination,
    })
  }

  const summary = t('workbench.case-tree.summary', {
    cases: cases.length,
    combinations: combinations.length,
    finished: counts.finished,
    notRun: counts['not-run'],
    couldNotStart: counts['could-not-start'],
    notFinished: counts['not-finished'],
  })
  return { empty: false, message: '', nodes, summary, counts }
}

/* ───────────────────────────── 渲染 ───────────────────────────── */

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function notifyError(view, message) {
  view?.api?.notify?.(message, 'error')
}

/**
 * 删除前的确认（P155）：统一走宿主消息对话框（`api.ui.confirm`）。
 *
 * 拿不到确认能力时**拒绝**删除并报错——删除工况/组合是不可逆的文档改动，
 * 不能把"宿主没实现确认"当成"用户同意"。
 */
async function confirmAction(view, message, options) {
  return requireConfirm(view?.api, undefined, message, options)
}

/** 写成功后重读快照并重画（SSE 也会来一次，但不等它）。 */
async function afterMutation(view) {
  const source = view?.source
  if (source !== null && source !== undefined && typeof source.reload === 'function') {
    try {
      await source.reload()
    } catch {
      // 写已成功；刷新失败由下一次事件补偿，不把成功报成失败。
    }
  }
  view?.refresh?.()
}

/** 派发"运行此工况"；返回是否有人接管。 */
function dispatchRunCase(view, name) {
  const detail = { caseName: name, handled: false }
  if (typeof globalThis.window === 'object' && globalThis.window !== null) {
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(RUN_CASE_EVENT, { detail })
          : new Event(RUN_CASE_EVENT)
      if (typeof CustomEvent !== 'function') event.detail = detail
      globalThis.window.dispatchEvent(event)
    } catch (error) {
      console.warn('[bio-workbench-client] 广播运行工况事件失败', error)
    }
  }
  return detail.handled === true
}

/** 删除一条工况结果（服务端级联失效下游）。 */
async function removeCaseResult(view, name) {
  const source = view?.source
  if (source === null || source === undefined || typeof source.deleteCaseResult !== 'function') {
    notifyError(
      view,
      t('workbench.case-tree.delete-result-unsupported'),
    )
    return
  }
  let result
  try {
    result = await source.deleteCaseResult(name)
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.case-tree.delete-result-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.case-tree.result-deleted', { name }))
}

/** 删除一条工况（仍被引用时服务端拒绝并给引用清单）。 */
async function removeCase(view, name) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  if (
    !(await confirmAction(view, t('workbench.case-tree.confirm-delete-case', { name }), {
      title: '删除工况',
      detail: '被组合引用时服务端会拒绝并给出引用清单。可以用撤销恢复。',
      confirmLabel: '删除',
      tone: 'danger',
    }))
  ) {
    return
  }
  const source = view?.source
  if (source === null || source === undefined || typeof source.saveCase !== 'function') {
    notifyError(view, t('workbench.case-tree.delete-case-unsupported'))
    return
  }
  let result
  try {
    result = await source.saveCase({ action: 'remove', caseName: name })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.case-tree.delete-case-failed'))
    return
  }
  if (view?.caseSelection === name) view?.onSelectCase?.(null)
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.case-tree.case-deleted', { name }))
}

/** 删除一条组合。 */
async function removeCombination(view, name) {
  if (!canEditModel(view, 'tree-delete')) {
    notifyError(view, blockedNotice('tree-delete'))
    return
  }
  if (
    !(await confirmAction(view, t('workbench.case-tree.confirm-delete-combination', { name }), {
      title: '删除荷载组合',
      detail: '可以用撤销恢复。',
      confirmLabel: '删除',
      tone: 'danger',
    }))
  ) {
    return
  }
  const source = view?.source
  if (source === null || source === undefined || typeof source.saveCombination !== 'function') {
    notifyError(view, t('workbench.case-tree.delete-combination-unsupported'))
    return
  }
  let result
  try {
    result = await source.saveCombination({ action: 'remove', combinationName: name })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    notifyError(view, result?.error?.message ?? t('workbench.case-tree.delete-combination-failed'))
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(t('workbench.case-tree.combination-deleted', { name }))
}

/** 点节点：选中 + 打开对应对话框。 */
function openNodeDialog(view, node) {
  const api = view?.api
  if (api === null || api === undefined || typeof api.openDialog !== 'function') {
    notifyError(view, t('workbench.case-tree.no-dialog'))
    return
  }
  view?.onSelectCase?.(node.name)
  // 对话框保存本身还有数据源兜底；这里先拦在门口，点编辑时就能看到原因。
  if (!canEditModel(view, 'dialog-save')) {
    const message = blockedNotice('dialog-save')
    notifyError(view, message)
    return
  }
  try {
    if (node.kind === 'combination') {
      openCombinationDialog(api, {
        source: view.source,
        combination: node.combination,
        onSaved: () => view?.refresh?.(),
      })
    } else {
      openCaseDialog(api, {
        source: view.source,
        case: node.loadCase,
        onSaved: () => view?.refresh?.(),
        // 结构化阶段编辑器「从当前选择加入激活」的输入（P7.3）。
        selectedMemberIds: Array.isArray(view.selectionSet?.members)
          ? view.selectionSet.members
          : [],
      })
    }
  } catch (error) {
    notifyError(view, t('workbench.case-tree.dialog-failed', { message: messageOf(error) }))
  }
}

function statusChip(badge, className) {
  const chip = h(
    'span',
    {
      class: `bio-case-status ${className ?? ''}`.trim(),
      title: badge.title,
      style:
        `display:inline-block;padding:0 6px;border-radius:8px;font:11px system-ui,sans-serif;` +
        `color:${badge.color};border:1px solid ${badge.color};white-space:nowrap`,
    },
    badge.label,
  )
  return chip
}

function smallButton(className, text, onClick, title) {
  return h(
    'button',
    {
      class: `bio-case-action ${className}`,
      title: title ?? text,
      style:
        'height:20px;padding:0 6px;border:1px solid #26313d;border-radius:3px;' +
        'background:#121922;color:#d8e2ec;font-size:11px;cursor:pointer',
      onClick,
    },
    text,
  )
}

/**
 * 节点行 + （展开后）依赖行 + （可选）右键动作行。
 *
 * `ui.menuName` 是"当前展开动作的节点名"：放在面板界面状态里，跨重绘保留，
 * 且只影响本面板。`ui.expanded` / `ui.toggleNode` 同理——折叠是**界面状态**，
 * 不属于文档，也不进 store（否则别的面板会跟着重画）。
 */
function renderNode(view, node, ui) {
  const selected = view?.caseSelection === node.name
  const expandable = node.dependencies.length > 0
  const expanded = expandable && ui.isExpanded?.(node) === true
  const rowStyle =
    'display:flex;align-items:center;gap:6px;min-height:24px;padding:2px 4px;border-radius:3px;' +
    (selected ? 'background:#17212c;outline:1px solid #2f4a63' : '')
  // 箭头与叶子占位同宽（10px），展开后依赖行的缩进才不会随有无箭头跳动。
  const toggle = expandable
    ? h(
        'span',
        {
          class: 'bio-case-toggle',
          dataset: { action: 'toggle', caseName: node.name, kind: node.kind },
          role: 'button',
          title: t(
            expanded ? 'workbench.case-tree.collapse-node' : 'workbench.case-tree.expand-node',
            { name: node.name },
          ),
          style:
            'flex:none;width:10px;color:#7c8b9a;font:11px system-ui,sans-serif;' +
            'cursor:pointer;text-align:center',
          onClick: (event) => {
            // 只切折叠，不触发行的"打开对话框"。
            event?.stopPropagation?.()
            ui.toggleNode?.(node)
          },
        },
        expanded ? '▾' : '▸',
      )
    : h('span', {
        class: 'bio-case-toggle bio-case-toggle-leaf',
        dataset: { action: 'leaf', caseName: node.name, kind: node.kind },
        style: 'flex:none;width:10px',
      })
  const row = h(
    'div',
    {
      class: `bio-case-node bio-case-node-${node.kind}`,
      dataset: { caseName: node.name, kind: node.kind },
      style: rowStyle,
      title: node.badge.title,
      onClick: () => openNodeDialog(view, node),
      onContextMenu: (event) => {
        event?.preventDefault?.()
        view?.onSelectCase?.(node.name)
        ui.menuName = ui.menuName === node.name ? null : node.name
        ui.repaint()
      },
    },
    toggle,
    h(
      'span',
      { class: 'bio-case-name', style: 'color:#d8e2ec;font:12px system-ui,sans-serif' },
      node.name,
    ),
    h(
      'span',
      {
        class: 'bio-case-type',
        style: 'color:#7c8b9a;font:11px system-ui,sans-serif',
      },
      node.typeLabel,
    ),
    statusChip(node.badge, 'bio-case-status-badge'),
  )

  const children = [row]
  // 折叠时依赖行**不渲染**（而不是隐藏样式）：虚拟列表之外的 DOM 也少一份，
  // 测试用"找不到 .bio-case-dependency"直接判定"没展开"。
  for (const dependency of expanded ? node.dependencies : []) {
    const targetBadge = dependency.missing
      ? {
          label: t('workbench.case-tree.dep-missing'),
          color: '#e0a23c',
          title: t('workbench.case-tree.dep-missing-title', { name: dependency.name }),
        }
      : statusBadge(dependency.status ?? 'not-run', undefined)
    children.push(
      h(
        'div',
        {
          class: `bio-case-dependency bio-case-dependency-${dependency.reason}`,
          dataset: { caseName: dependency.name, reason: dependency.reason },
          style:
            'display:flex;align-items:center;gap:6px;min-height:20px;padding:0 4px 0 20px;' +
            'color:#9fb3c6;font:11px system-ui,sans-serif',
          title: targetBadge.title,
          onClick: (event) => {
            event?.stopPropagation?.()
            view?.onSelectCase?.(dependency.name)
            ui.repaint()
          },
        },
        h('span', { class: 'bio-case-dependency-arrow' }, '↳'),
        h(
          'span',
          { class: 'bio-case-dependency-reason' },
          t('workbench.case-tree.dep.reason', { reason: dependency.reasonLabel }),
        ),
        h('span', { class: 'bio-case-dependency-name' }, dependency.name),
        statusChip(targetBadge, 'bio-case-dependency-status'),
      ),
    )
  }

  if (ui.menuName === node.name) {
    const actions = []
    if (node.kind === 'case') {
      actions.push(
        smallButton(
          'bio-case-run',
          t('workbench.case-tree.run'),
          (event) => {
            event?.stopPropagation?.()
            const handled = dispatchRunCase(view, node.name)
            if (!handled) {
              notifyError(view, t('workbench.case-tree.no-run-handler'))
            }
            ui.menuName = null
            ui.repaint()
          },
          t('workbench.case-tree.run-hint'),
        ),
        smallButton(
          'bio-case-delete-result',
          t('workbench.case-tree.delete-result'),
          (event) => {
            event?.stopPropagation?.()
            void removeCaseResult(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          t('workbench.case-tree.delete-result-hint'),
        ),
        smallButton(
          'bio-case-delete',
          t('workbench.case-tree.delete-case'),
          (event) => {
            event?.stopPropagation?.()
            void removeCase(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          t('workbench.case-tree.delete-case-hint'),
        ),
      )
    } else {
      actions.push(
        smallButton(
          'bio-combination-delete',
          t('workbench.case-tree.delete-combination'),
          (event) => {
            event?.stopPropagation?.()
            void removeCombination(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          t('workbench.case-tree.delete-combination-hint'),
        ),
      )
    }
    const menuRow = h(
      'div',
      {
        class: 'bio-case-menu',
        style:
          'display:flex;align-items:center;gap:6px;padding:2px 4px 4px 20px;' +
          'border-left:2px solid #2f4a63',
        onClick: (event) => event?.stopPropagation?.(),
      },
      ...actions,
    )
    children.push(menuRow)
  }

  return h('section', { class: `bio-case-section bio-case-section-${node.kind}` }, ...children)
}

/** 节点的稳定身份（工况与组合可以重名，所以带上 kind）。 */
function nodeKeyOf(node) {
  return `${node.kind}:${node.name}`
}

/**
 * 面板自己的折叠状态。
 *
 * 只记"用户点开过哪些节点"；没点开的一律按 collapsed 渲染——不按内容、不按
 * 选中、不按求解状态推导默认值，否则"默认全部折叠"又会变回"默认展开一批"。
 *
 * 重置时机：文档 `guid` 变了（换工作区 / 重开文档）。同一份文档内的编辑与
 * 快照刷新（guid 不变）保留用户的展开状态，避免每来一次 SSE 就全部折回去。
 * 没有 guid 的畸形文档退回对象身份，宁可多重置一次也不猜。
 */
function createCaseTreeUi(repaint, store) {
  const expanded = new Set()
  let identityInitialized = false
  let lastIdentity = null

  /**
   * 用户重新打开/导入文档：即使 guid 相同（同一项目文件再开一次），也回到全折叠。
   * guid 只能识别"文档身份"，识别不了"这次是重开"——文件命令的 opened 事件
   * 补上第二个信号。编辑、撤销、SSE 快照刷新都不发这个事件，所以不会误折叠。
   */
  const onDocumentOpened = () => {
    identityInitialized = false
    expanded.clear()
    repaint()
  }
  const eventTarget =
    typeof globalThis.window === 'object' && globalThis.window !== null
      ? globalThis.window
      : null
  let attached = false
  const attach = () => {
    if (attached) return
    try {
      eventTarget?.addEventListener?.(DOCUMENT_OPENED_EVENT, onDocumentOpened)
      attached = true
    } catch {
      // 旧宿主/测试替身没有 addEventListener：折叠仍有默认全折叠，只是少了重开重置。
    }
  }
  const detach = () => {
    if (!attached) return
    try {
      eventTarget?.removeEventListener?.(DOCUMENT_OPENED_EVENT, onDocumentOpened)
    } catch {
      // 与 addEventListener 同一理由：卸载时尽力解绑，不阻断面板卸载。
    }
    attached = false
  }
  attach()
  const documentIdentity = () => {
    const document = store?.state?.document
    if (document === null || document === undefined) return null
    return typeof document.guid === 'string' && document.guid.length > 0
      ? document.guid
      : document
  }
  const syncDocument = () => {
    const identity = documentIdentity()
    if (!identityInitialized || identity !== lastIdentity) {
      identityInitialized = true
      lastIdentity = identity
      expanded.clear()
    }
  }
  return {
    menuName: null,
    repaint,
    isExpanded(node) {
      syncDocument()
      if (node === null || typeof node !== 'object') return false
      return expanded.has(nodeKeyOf(node))
    },
    toggleNode(node) {
      if (node === null || typeof node !== 'object') return
      syncDocument()
      const key = nodeKeyOf(node)
      if (expanded.has(key)) expanded.delete(key)
      else expanded.add(key)
      repaint()
    },
    // 标签页切换：`detach` 解监听、`attach` 接回，展开集合不丢。
    attach,
    detach,
    dispose: detach,
  }
}

/** 造一个绑定给定 store 的工况树面板（单例在文件末尾；测试各建一份，避免串味）。 */
export function createCaseTreePanel(store) {
  return createPanel({
  id: CASE_TREE_PANEL_ID,
  title: () => t('workbench.case-tree.title'),
  slot: 'right',
  group: 'analysis',
  order: 21,
  regions: ['analysis.sections'],
  store,
  // 右栏标签切换会重挂面板；展开集合/选中状态要保留（监听由 attach/detach 管）。
  keepUi: true,
  createUi(repaint, panelStore) {
    return createCaseTreeUi(repaint, panelStore)
  },
  render(view) {
    // 旧外壳/直接调 render 的测试可能没有 ui：按"全折叠"渲染，不在这里造状态。
    const ui = view.ui ?? {
      menuName: null,
      repaint: () => {},
      isExpanded: () => false,
      toggleNode: () => {},
    }
    const tree = buildCaseTree(view)
    if (tree.empty) {
      return h(
        'div',
        { class: 'bio-case-tree bio-case-tree-empty', style: NOTE_STYLE },
        tree.message,
      )
    }
    const nodes = tree.nodes.length === 0
      ? [h('div', { class: 'bio-case-tree-empty', style: NOTE_STYLE }, t('workbench.case-tree.empty'))]
      : tree.nodes.map((node) => renderNode(view, node, ui))
    return h(
      'div',
      { class: 'bio-case-tree', style: LIST_STYLE },
      h('h4', { style: HEADING_STYLE }, t('workbench.case-tree.title')),
      h('div', { class: 'bio-case-summary', style: NOTE_STYLE }, tree.summary),
      h(
        'div',
        { class: 'bio-case-summary-status', style: `${NOTE_STYLE};color:#7c8b9a` },
        t('workbench.case-tree.footer'),
      ),
      ...nodes,
    )
  },
  })
}

/** 客户端插件默认装配的那一份。 */
export const caseTreePanel = createCaseTreePanel(defaultStore)

export default caseTreePanel
