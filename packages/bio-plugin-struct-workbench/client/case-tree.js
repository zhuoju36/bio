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
 */

import { CASE_TYPE_LABELS, openCaseDialog } from './case-dialog.js'
import { openCombinationDialog } from './combination-dialog.js'
import { createPanel } from './panel.js'
import { store as defaultStore } from './store.js'
import { HEADING_STYLE, LIST_STYLE, NOTE_STYLE, SUBHEADING_STYLE } from './styles.js'
import { h } from './vdom.js'

/** 面板 id / 槽位 / 分组。 */
export const CASE_TREE_PANEL_ID = 'struct-workbench.case-tree'

/** 「运行此工况」的窗口事件（由 `analysis-commands` 接管，带 busy 闸门）。 */
export const RUN_CASE_EVENT = 'bio:struct-run-case'

/** 状态 → 徽标文案 / 颜色（ADR-0024 §2 的四态 + running）。 */
export const CASE_STATUS_BADGES = Object.freeze({
  finished: { label: '已完成', color: '#3f9d5a' },
  'not-run': { label: '未运行', color: '#7d8b9a' },
  'could-not-start': { label: '无法启动', color: '#e0a23c' },
  'not-finished': { label: '未完成', color: '#e0584c' },
  running: { label: '计算中', color: '#4cc2ff' },
})

/** 依赖边来源 → 中文（与 `CASE_DEPENDENCY_REASONS` 一一对应）。 */
export const DEPENDENCY_REASON_LABELS = Object.freeze({
  continuesFrom: '续算自',
  combination: '引用',
  modalCase: '模态工况',
  referenceCase: '参考工况',
  fromCase: '承接',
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
        ? '已完成：结果可用'
        : status === 'not-run'
          ? '未运行：还没有结果（点「运行此工况」或「求解」）'
          : status === 'running'
            ? '计算中'
            : '没有可解释的原因（不是完成状态，但没有 problems 记录）'),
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
      message: view?.documentError ?? '尚未打开项目文档，无法显示工况树。',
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
      typeLabel: CASE_TYPE_LABELS[loadCase.type] ?? String(loadCase.type ?? '未知类型'),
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
      typeLabel: '组合',
      status,
      badge: finished
        ? statusBadge('finished', undefined)
        : statusBadge('not-run', problem ?? '组合还没有结果：分项工况未全部完成，或还没有求解。'),
      dependencies,
      notImplemented: false,
      combination,
    })
  }

  const summary =
    `${cases.length} 条工况 · ${combinations.length} 条组合 · ` +
    `已完成 ${counts.finished} / 未运行 ${counts['not-run']} / ` +
    `无法启动 ${counts['could-not-start']} / 未完成 ${counts['not-finished']}`
  return { empty: false, message: '', nodes, summary, counts }
}

/* ───────────────────────────── 渲染 ───────────────────────────── */

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function notifyError(view, message) {
  view?.api?.notify?.(message, 'error')
}

/** 默认确认：有 `globalThis.confirm` 就问，没有就允许（与荷载面板同一约定）。 */
function confirmAction(view, message) {
  if (typeof view?.api?.confirm === 'function') return view.api.confirm(message) === true
  if (typeof globalThis.confirm === 'function') return globalThis.confirm(message) === true
  return true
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
      '删除结果需要宿主提供 deleteCaseResult 接口（/api/struct/case-results）；' +
        '当前数据源没有升级端点，无法删除单条工况结果。',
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
    notifyError(view, result?.error?.message ?? '删除结果失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除工况「${name}」的结果（依赖它的下游已级联失效）`)
}

/** 删除一条工况（仍被引用时服务端拒绝并给引用清单）。 */
async function removeCase(view, name) {
  if (!confirmAction(view, `确定删除荷载工况「${name}」？仍被组合 / 续算链引用时服务端会拒绝。`)) {
    return
  }
  const source = view?.source
  if (source === null || source === undefined || typeof source.saveCase !== 'function') {
    notifyError(view, '删除工况需要宿主提供 saveCase 接口；当前数据源没有升级端点。')
    return
  }
  let result
  try {
    result = await source.saveCase({ action: 'remove', caseName: name })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    notifyError(view, result?.error?.message ?? '删除工况失败，但服务端没有给出原因。')
    return
  }
  if (view?.caseSelection === name) view?.onSelectCase?.(null)
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除荷载工况「${name}」（Ctrl+Z 撤销）`)
}

/** 删除一条组合。 */
async function removeCombination(view, name) {
  if (!confirmAction(view, `确定删除荷载组合「${name}」？`)) return
  const source = view?.source
  if (source === null || source === undefined || typeof source.saveCombination !== 'function') {
    notifyError(view, '删除组合需要宿主提供 saveCombination 接口；当前数据源没有升级端点。')
    return
  }
  let result
  try {
    result = await source.saveCombination({ action: 'remove', combinationName: name })
  } catch (error) {
    result = { ok: false, error: { message: messageOf(error) } }
  }
  if (result === null || typeof result !== 'object' || result.ok !== true) {
    notifyError(view, result?.error?.message ?? '删除组合失败，但服务端没有给出原因。')
    return
  }
  await afterMutation(view)
  view?.api?.setStatus?.(`已删除荷载组合「${name}」（Ctrl+Z 撤销）`)
}

/** 点节点：选中 + 打开对应对话框。 */
function openNodeDialog(view, node) {
  const api = view?.api
  if (api === null || api === undefined || typeof api.openDialog !== 'function') {
    notifyError(view, '当前宿主没有提供对话框能力（api.openDialog），无法编辑工况。')
    return
  }
  view?.onSelectCase?.(node.name)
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
      })
    }
  } catch (error) {
    notifyError(view, `工况窗口打不开：${messageOf(error)}`)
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
 * 节点行 + 依赖行 + （可选）右键动作行。
 *
 * `ui.menuName` 是"当前展开动作的节点名"：放在面板界面状态里，跨重绘保留，
 * 且只影响本面板。
 */
function renderNode(view, node, ui) {
  const selected = view?.caseSelection === node.name
  const rowStyle =
    'display:flex;align-items:center;gap:6px;min-height:24px;padding:2px 4px;border-radius:3px;' +
    (selected ? 'background:#17212c;outline:1px solid #2f4a63' : '')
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
  for (const dependency of node.dependencies) {
    const targetBadge = dependency.missing
      ? { label: '不存在', color: '#e0a23c', title: `依赖的工况 ${dependency.name} 不在文档中` }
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
        h('span', { class: 'bio-case-dependency-reason' }, `${dependency.reasonLabel}：`),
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
          '运行此工况',
          (event) => {
            event?.stopPropagation?.()
            const handled = dispatchRunCase(view, node.name)
            if (!handled) {
              notifyError(
                view,
                '没有收到「运行此工况」的处理方：请确认客户端插件已装配 analysis-commands。',
              )
            }
            ui.menuName = null
            ui.repaint()
          },
          '运行这条工况，并把它的前置工况一起纳入（ADR-0024 §2）',
        ),
        smallButton(
          'bio-case-delete-result',
          '删除结果',
          (event) => {
            event?.stopPropagation?.()
            void removeCaseResult(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          '删除这条工况的结果，并级联失效依赖它的下游结果（ADR-0024 §2 规则 4）',
        ),
        smallButton(
          'bio-case-delete',
          '删除工况',
          (event) => {
            event?.stopPropagation?.()
            void removeCase(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          '删除这条工况；仍被组合 / 续算链引用时会被服务端拒绝',
        ),
      )
    } else {
      actions.push(
        smallButton(
          'bio-combination-delete',
          '删除组合',
          (event) => {
            event?.stopPropagation?.()
            void removeCombination(view, node.name)
            ui.menuName = null
            ui.repaint()
          },
          '删除这条组合',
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

/** 造一个绑定给定 store 的工况树面板（单例在文件末尾；测试各建一份，避免串味）。 */
export function createCaseTreePanel(store) {
  return createPanel({
  id: CASE_TREE_PANEL_ID,
  title: '工况树',
  slot: 'right',
  group: 'analysis',
  order: 21,
  store,
  createUi(repaint) {
    return {
      menuName: null,
      repaint,
    }
  },
  render(view) {
    const ui = view.ui ?? { menuName: null, repaint: () => {} }
    const tree = buildCaseTree(view)
    if (tree.empty) {
      return h(
        'div',
        { class: 'bio-case-tree bio-case-tree-empty', style: NOTE_STYLE },
        tree.message,
      )
    }
    const nodes = tree.nodes.length === 0
      ? [h('div', { class: 'bio-case-tree-empty', style: NOTE_STYLE }, '文档里还没有工况或组合：点「定义 → 工况…」新建。')]
      : tree.nodes.map((node) => renderNode(view, node, ui))
    return h(
      'div',
      { class: 'bio-case-tree', style: LIST_STYLE },
      h('h4', { style: HEADING_STYLE }, '工况树'),
      h('div', { class: 'bio-case-summary', style: NOTE_STYLE }, tree.summary),
      h(
        'div',
        { class: 'bio-case-summary-status', style: `${NOTE_STYLE};color:#7c8b9a` },
        '状态：已完成 / 未运行 / 无法启动 / 未完成；右键节点可运行、删结果、删工况。',
      ),
      ...nodes,
    )
  },
  })
}

/** 客户端插件默认装配的那一份。 */
export const caseTreePanel = createCaseTreePanel(defaultStore)

export default caseTreePanel
