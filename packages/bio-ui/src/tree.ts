/**
 * Tree（P319）——受控的树：展开/折叠、单选/多选、键盘、行内重命名、图标与
 * 尾部操作。
 *
 * ## 为什么是"受控"的
 *
 * 组件不持业务：选中集合与展开集合可以由调用方用 `selected` / `expanded`
 * 传入并在回调里写回；不传时退化为组件内部状态（演示、单测、小面板用）。
 * 这样模型树这类"展开状态属于面板 UI、选中属于 store"的场景，可以只把
 * 选中受控、展开自管，或反过来——两条路径都不需要组件知道"什么是构件"。
 *
 * ## 键盘
 *
 * | 键 | 行为 |
 * |---|---|
 * | ↑ / ↓ | 在**可见**行之间移动（折叠的子节点不参与） |
 * | → | 展开当前节点；已展开则进入第一个子节点 |
 * | ← | 折叠当前节点；已折叠 / 叶子则回到父节点 |
 * | Home / End | 第一行 / 最后一行 |
 * | Enter | 激活当前节点（打开详情/对话框由调用方决定） |
 * | Space | 切换选中（`selectionMode !== 'none'` 时） |
 * | F2 | 进入行内重命名（节点 `renameable` 且给了 `onRename`） |
 * | Esc | 取消重命名（重命名输入框内） |
 *
 * 用 **roving tabindex**（树里始终只有一个 `tabindex=0`）而不是
 * `aria-activedescendant`：焦点真的落在行上，浏览器会把行滚进视野，
 * 屏幕阅读器读到的也是当前行。
 *
 * ## 行内重命名
 *
 * `beginRename(id)`（或按 F2 / 双击可重命名行的标签）把标签换成输入框；
 * Enter 或失焦提交、Esc 取消。只有调用方**给了** `onRename` 且节点
 * `renameable !== false` 时才可重命名——组件从不猜测业务上该不该改名。
 *
 * ## 尾部操作 slot
 *
 * 每个节点可带 `actions`：渲染成行尾按钮（删除连接、打开对话框…）。
 * 动作点击**不**触发行选中——否则"点删除"会先选中再删，语义打架。
 */

import { t } from './i18n.ts'
import { createPatternRuntime } from './pattern-runtime.ts'
import type { PatternOptions } from './pattern-runtime.ts'
import {
  addExtraClasses,
  childElements,
  clearChildren,
  makeElement,
  setExtraClasses,
} from './pattern-runtime.ts'

/** 行尾操作：图标或文字按钮。 */
export interface TreeNodeAction {
  readonly id: string
  readonly label: string
  /** 图标字形；给了它就只显示图标，`label` 进 `aria-label`/`title`。 */
  readonly icon?: string
  readonly title?: string
  readonly danger?: boolean
  readonly onSelect?: (node: TreeNode) => void
}

/** 树节点。 */
export interface TreeNode {
  readonly id: string
  readonly label: string
  /** 图标字形（`◇` / `□` / `▤`），装饰性，读屏忽略。 */
  readonly icon?: string
  /** 行尾徽标（计数/状态）。 */
  readonly badge?: string
  /** 行内副标题（坐标、规格…）。 */
  readonly detail?: string
  readonly children?: readonly TreeNode[]
  readonly disabled?: boolean
  /** `false` 时点击只激活、不选中（定义/操作行常用）。 */
  readonly selectable?: boolean
  /** `false` 时不可行内重命名（缺省允许，但仍需调用方给 `onRename`）。 */
  readonly renameable?: boolean
  /** 追加到 `<li>` 上的类名（业务高亮用；`bio-ui-*` 会被过滤）。 */
  readonly className?: string
  readonly title?: string
  /** 追加到 `<li>` 上的 `data-*` 属性（`{'data-item-kind': 'member'}`）。 */
  readonly dataset?: Readonly<Record<string, string>>
  readonly actions?: readonly TreeNodeAction[]
}

/** 选中模式。 */
export type TreeSelectionMode = 'none' | 'single' | 'multiple'

/** {@link Tree} 的创建参数。 */
export interface TreeProps {
  /** 根节点（森林；根一层是 `<ul role="group">`）。 */
  readonly nodes: readonly TreeNode[]
  /** 无障碍名（必填：树没有可见标题）。 */
  readonly ariaLabel: string
  readonly selectionMode?: TreeSelectionMode
  /** 受控选中；传 `undefined` 用内部状态。 */
  readonly selected?: readonly string[]
  readonly defaultSelected?: readonly string[]
  /** 受控展开；传 `undefined` 用内部状态。 */
  readonly expanded?: readonly string[]
  readonly defaultExpanded?: readonly string[]
  readonly onSelectionChange?: (ids: readonly string[], node: TreeNode | undefined) => void
  readonly onExpandedChange?: (id: string, expanded: boolean, node: TreeNode) => void
  readonly onActivate?: (node: TreeNode) => void
  readonly onRename?: (id: string, label: string, node: TreeNode) => void
  readonly className?: string
  /**
   * 虚拟窗口：只渲染可见节点 + `overscan` 缓冲行，行高固定为 {@link rowHeight}。
   *
   * 大模型树（1 万节点以上）必须开它。虚拟模式把可见节点拍平成
   * `role=treeitem`（`aria-level` 表达层级），不再输出嵌套 `<ul role=group>`；
   * 展开/折叠、键盘、选中、行内重命名语义与非虚拟模式一致。
   */
  readonly virtualize?: boolean
  /** 虚拟模式行高（px），缺省 24。 */
  readonly rowHeight?: number
  /** 虚拟模式上下各多渲染几行，缺省 6。 */
  readonly overscan?: number
  /** 虚拟模式拿不到布局高度时的兜底视口高度，缺省 320。 */
  readonly fallbackViewportHeight?: number
}

/** {@link Tree.update} 的参数：只传入的字段生效。 */
export interface TreeUpdate {
  readonly nodes?: readonly TreeNode[] | undefined
  readonly ariaLabel?: string | undefined
  readonly selectionMode?: TreeSelectionMode | undefined
  readonly selected?: readonly string[] | undefined
  readonly expanded?: readonly string[] | undefined
  readonly onSelectionChange?: ((ids: readonly string[], node: TreeNode | undefined) => void) | null | undefined
  readonly onExpandedChange?: ((id: string, expanded: boolean, node: TreeNode) => void) | null | undefined
  readonly onActivate?: ((node: TreeNode) => void) | null | undefined
  readonly onRename?: ((id: string, label: string, node: TreeNode) => void) | null | undefined
  readonly className?: string | undefined
}

/** Tree 句柄。 */
export interface TreeHandle {
  readonly element: HTMLElement
  update(props: TreeUpdate): void
  readonly selectedIds: readonly string[]
  readonly expandedIds: readonly string[]
  /** 聚焦某行（缺省聚焦当前活动行 / 第一行）。 */
  focus(id?: string): void
  /** 进入行内重命名；节点不存在 / 不可重命名时忽略。 */
  beginRename(id: string): void
  destroy(): void
}

/** Tree 样式（全部 `--bio-*` token）。 */
export const TREE_STYLES = `
.bio-ui-tree {
  min-height: 0;
  overflow: auto;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  line-height: 1.5;
}

.bio-ui-tree-group {
  margin: 0;
  padding-left: var(--bio-space-4);
  list-style: none;
}

.bio-ui-tree > .bio-ui-tree-group {
  padding-left: 0;
}

.bio-ui-tree-item {
  list-style: none;
  outline: none;
}

.bio-ui-tree-row {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  min-height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border-radius: var(--bio-radius-sm);
  cursor: default;
  user-select: none;
}

.bio-ui-tree-item.is-selectable > .bio-ui-tree-row {
  cursor: pointer;
}

.bio-ui-tree-row:hover {
  background: var(--bio-hover);
}

.bio-ui-tree-item[aria-selected="true"] > .bio-ui-tree-row {
  background: var(--bio-sel);
  color: var(--bio-accent-text);
}

.bio-ui-tree-item:focus-visible > .bio-ui-tree-row {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-tree-item[aria-disabled="true"] > .bio-ui-tree-row {
  opacity: 0.45;
}

.bio-ui-tree-arrow {
  flex: 0 0 auto;
  width: 12px;
  color: var(--bio-muted);
  text-align: center;
  cursor: pointer;
}

.bio-ui-tree-arrow[hidden] {
  display: none;
}

.bio-ui-tree-icon {
  flex: 0 0 auto;
  color: var(--bio-text-dim);
}

.bio-ui-tree-icon[hidden] {
  display: none;
}

.bio-ui-tree-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ui-tree-detail {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ui-tree-detail[hidden] {
  display: none;
}

.bio-ui-tree-badge {
  flex: 0 0 auto;
  margin-left: auto;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}

.bio-ui-tree-badge[hidden] {
  display: none;
}

.bio-ui-tree-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--bio-space-1);
}

.bio-ui-tree-actions:empty {
  display: none;
}

.bio-ui-tree-action {
  padding: 0 var(--bio-space-1);
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-muted);
  font: inherit;
  font-size: var(--bio-font-xs);
  line-height: 1;
  cursor: pointer;
}

.bio-ui-tree-action:hover {
  border-color: var(--bio-line);
  background: var(--bio-control-bg);
  color: var(--bio-text);
}

.bio-ui-tree-action.is-danger {
  color: var(--bio-error-text);
}

.bio-ui-tree-action:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bio-focus-ring);
}

.bio-ui-tree-rename {
  flex: 1 1 auto;
  min-width: 0;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-focus-ring);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: inherit;
}

/* 虚拟窗口：可见窗口内是拍平的 treeitem，层级用 --bio-tree-depth 左缩进。 */
.bio-ui-tree--virtual {
  position: relative;
}

.bio-ui-tree-virtual {
  position: relative;
  width: 100%;
}

.bio-ui-tree-virtual-rows {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
}

.bio-ui-tree--virtual .bio-ui-tree-item {
  height: var(--bio-tree-row-height, 24px);
}

.bio-ui-tree--virtual .bio-ui-tree-row {
  height: 100%;
  padding-left: calc(var(--bio-space-2) + var(--bio-tree-depth, 0) * 12px);
}
`

/** 可见行：DFS 顺序（折叠的子节点不参与键盘导航）。 */
interface VisibleNode {
  readonly node: TreeNode
  readonly parentId: string | undefined
  readonly depth: number
  readonly hasChildren: boolean
  readonly expanded: boolean
}

function hasChildren(node: TreeNode): boolean {
  return Array.isArray(node.children) && node.children.length > 0
}

function treePositiveNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function treeNonNegativeInteger(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const integer = Math.trunc(value)
  return integer >= 0 ? integer : fallback
}

function findNode(nodes: readonly TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node
    if (Array.isArray(node.children)) {
      const hit = findNode(node.children, id)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

function collectVisible(
  nodes: readonly TreeNode[],
  expanded: ReadonlySet<string>,
  parentId: string | undefined,
  depth: number,
  result: VisibleNode[],
): void {
  for (const node of nodes) {
    const children = hasChildren(node)
    const isExpanded = children && expanded.has(node.id)
    result.push({ node, parentId, depth, hasChildren: children, expanded: isExpanded })
    if (isExpanded) collectVisible(node.children ?? [], expanded, node.id, depth + 1, result)
  }
}

/** 从事件目标往上找某个行内标记（替身文档没有 closest，用 parentNode 走）。 */
function markerOf(target: unknown, attribute: string): string | undefined {
  let current: unknown = target
  for (let guard = 0; guard < 32; guard += 1) {
    if (current === null || current === undefined) return undefined
    const node = current as {
      getAttribute?: (name: string) => string | null
      parentNode?: unknown
    }
    if (typeof node.getAttribute !== 'function') return undefined
    const value = node.getAttribute(attribute)
    if (value !== null && value !== '') return value
    current = node.parentNode
  }
  return undefined
}

function isWithin(root: HTMLElement, node: unknown): boolean {
  let current: unknown = node
  for (let guard = 0; guard < 64; guard += 1) {
    if (current === null || current === undefined) return false
    if (current === (root as unknown)) return true
    current = (current as { parentNode?: unknown }).parentNode
  }
  return false
}

export function Tree(props: TreeProps, options?: PatternOptions): TreeHandle {
  const runtime = createPatternRuntime(options, 'bio-ui.tree', TREE_STYLES)
  const { doc } = runtime

  let nodes = props.nodes
  let ariaLabel = props.ariaLabel
  let selectionMode: TreeSelectionMode = props.selectionMode ?? 'single'
  let onSelectionChange = props.onSelectionChange
  let onExpandedChange = props.onExpandedChange
  let onActivate = props.onActivate
  let onRename = props.onRename
  let className = props.className ?? ''
  const virtualize = props.virtualize === true
  const rowHeight = treePositiveNumber(props.rowHeight, 24)
  const overscan = treeNonNegativeInteger(props.overscan, 6)
  const fallbackViewportHeight = treePositiveNumber(props.fallbackViewportHeight, 320)

  let selectedControlled = props.selected !== undefined
  let expandedControlled = props.expanded !== undefined
  let selected = new Set<string>(props.selected ?? props.defaultSelected ?? [])
  let expanded = new Set<string>(props.expanded ?? props.defaultExpanded ?? [])
  let activeId: string | null = null
  let renamingId: string | null = null
  let visible: VisibleNode[] = []
  let itemElements = new Map<string, HTMLElement>()
  /** 行内重命名期间收到的更新：先攒着，结束重命名后一次应用。 */
  let pendingUpdates: TreeUpdate[] = []

  const element = makeElement(doc, 'div', 'bio-ui-tree')
  element.setAttribute('role', 'tree')
  if (virtualize) {
    element.classList.add('bio-ui-tree--virtual')
    element.style.setProperty('--bio-tree-row-height', `${rowHeight}px`)
  }
  addExtraClasses(element, className)

  const applyLabels = (): void => {
    element.setAttribute('aria-label', ariaLabel)
    if (selectionMode === 'multiple') element.setAttribute('aria-multiselectable', 'true')
    else element.removeAttribute('aria-multiselectable')
  }
  applyLabels()

  const findItem = (id: string): HTMLElement | null => itemElements.get(id) ?? null

  const focusActive = (): void => {
    const target = activeId === null ? null : findItem(activeId)
    if (target !== null) target.focus()
  }

  const viewportHeight = (): number =>
    treePositiveNumber(element.clientHeight, fallbackViewportHeight)

  /**
   * 把某个可见节点滚进视口。
   *
   * 只改 `scrollTop`，不重绘；调用方在本函数之后统一 `render()`，虚拟窗口
   * 才会按新滚动位置算可见区间。
   */
  function ensureVisibleId(id: string): void {
    if (!virtualize) return
    const index = visible.findIndex((entry) => entry.node.id === id)
    if (index < 0) return
    const top = element.scrollTop
    const first = Math.floor(top / rowHeight)
    const count = Math.max(1, Math.ceil(viewportHeight() / rowHeight))
    if (index < first) element.scrollTop = index * rowHeight
    else if (index >= first + count) element.scrollTop = (index - count + 1) * rowHeight
  }

  /** 设活动行 → 滚进视口 → 重绘 → 聚焦（键盘/展开/重命名都用它）。 */
  function focusById(id: string): void {
    if (!visible.some((entry) => entry.node.id === id)) return
    activeId = id
    ensureVisibleId(id)
    render()
    focusActive()
  }

  const setSelected = (next: Set<string>, node: TreeNode | undefined): void => {
    if (!selectedControlled) selected = next
    onSelectionChange?.([...next], node)
  }

  const expandNode = (node: TreeNode, next: boolean): void => {
    if (next === expanded.has(node.id)) return
    // 鼠标点展开箭头时焦点不一定在树里：这时**不**要把焦点抢过来；只有
    // 键盘/焦点在树内才在重绘后还给同一行（P324 审计 A2）。
    const wasFocused = isWithin(element, doc.activeElement)
    onExpandedChange?.(node.id, next, node)
    if (expandedControlled) return
    if (next) expanded.add(node.id)
    else expanded.delete(node.id)
    if (wasFocused) {
      focusById(node.id)
      return
    }
    render()
  }

  const activate = (node: TreeNode): void => {
    if (node.disabled === true) return
    onActivate?.(node)
  }

  /**
   * 选中一行。
   *
   * `additive`（Ctrl/⌘）在多选模式下切换而不清空；否则整集合替换。
   * `selectable === false` 的行只激活、不选中。
   */
  const selectNode = (node: TreeNode, additive: boolean): void => {
    activeId = node.id
    if (selectionMode === 'none' || node.selectable === false) return
    if (selectionMode === 'single' || !additive) {
      setSelected(new Set([node.id]), node)
      return
    }
    const next = new Set(selected)
    if (next.has(node.id)) next.delete(node.id)
    else next.add(node.id)
    setSelected(next, node)
  }

  const canRename = (node: TreeNode): boolean =>
    onRename !== undefined && node.renameable !== false && node.disabled !== true

  function beginRenameInternal(id: string): void {
    const node = findNode(nodes, id)
    if (node === undefined || !canRename(node)) return
    renamingId = id
    activeId = id
    ensureVisibleId(id)
    render()
    const input = findRenameInput()
    if (input !== null) {
      input.focus()
      if (typeof input.select === 'function') input.select()
    }
  }

  function findRenameInput(): HTMLInputElement | null {
    for (const li of itemElements.values()) {
      for (const child of childElements(li)) {
        if (child.classList.contains('bio-ui-tree-rename')) {
          return child as unknown as HTMLInputElement
        }
        for (const inner of childElements(child)) {
          if (inner.classList.contains('bio-ui-tree-rename')) {
            return inner as unknown as HTMLInputElement
          }
        }
      }
    }
    return null
  }

  function commitRename(value: string): void {
    if (renamingId === null) return
    const id = renamingId
    const node = findNode(nodes, id)
    renamingId = null
    const label = value.trim()
    if (node !== undefined && label !== '' && label !== node.label) onRename?.(id, label, node)
    flushPendingUpdates()
    focusById(id)
  }

  function cancelRename(): void {
    if (renamingId === null) return
    const id = renamingId
    renamingId = null
    flushPendingUpdates()
    focusById(id)
  }

  /**
   * 失焦提交：**不**整树重绘，只把输入框原位换成标签。
   *
   * 浏览器事件顺序是 mousedown → blur → mouseup → click：blur 里重绘会把
   * 用户正要点的行/按钮一起删掉，点击丢失、焦点也被抢回树里（P324 审计 A2）。
   * 原位替换让点击目标继续存活，焦点自然落到用户点的元素上。
   */
  function finishRenameInPlace(value: string): void {
    if (renamingId === null) return
    const id = renamingId
    const node = findNode(nodes, id)
    renamingId = null
    const label = value.trim()
    if (node !== undefined && label !== '' && label !== node.label) onRename?.(id, label, node)
    const input = findRenameInput()
    if (input !== null && node !== undefined) {
      const span = makeElement(doc, 'span', 'bio-ui-tree-label')
      span.textContent = label === '' ? node.label : label
      const parent = input.parentNode as HTMLElement | null
      if (parent !== null) {
        parent.insertBefore(span, input)
        input.remove()
      }
    }
    flushPendingUpdates()
  }

  /** 行内重命名期间挂起的 update：结束后一次应用并重绘。 */
  function flushPendingUpdates(): void {
    if (pendingUpdates.length === 0) return
    const patches = pendingUpdates
    pendingUpdates = []
    for (const patch of patches) applyPatch(patch)
    render()
  }

  function moveActive(delta: number): void {
    if (visible.length === 0) return
    const current = activeId === null ? -1 : visible.findIndex((entry) => entry.node.id === activeId)
    const index = current < 0 ? (delta > 0 ? 0 : visible.length - 1) : current + delta
    const clamped = Math.max(0, Math.min(visible.length - 1, index))
    const entry = visible[clamped]
    if (entry === undefined) return
    focusById(entry.node.id)
  }

  function focusEdge(which: 'first' | 'last'): void {
    if (visible.length === 0) return
    const entry = which === 'first' ? visible[0] : visible[visible.length - 1]
    if (entry === undefined) return
    focusById(entry.node.id)
  }

  function moveToChild(node: TreeNode): void {
    if (!hasChildren(node) || !expanded.has(node.id)) return
    const child = node.children?.[0]
    if (child === undefined) return
    focusById(child.id)
  }

  function moveToParent(parentId: string | undefined): void {
    if (parentId === undefined) return
    focusById(parentId)
  }

  function handleKeyDown(event: KeyboardEvent, node: TreeNode, entry: VisibleNode): void {
    if (renamingId !== null) return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveActive(1)
        return
      case 'ArrowUp':
        event.preventDefault()
        moveActive(-1)
        return
      case 'ArrowRight':
        event.preventDefault()
        if (entry.hasChildren && !entry.expanded) expandNode(node, true)
        else moveToChild(node)
        return
      case 'ArrowLeft':
        event.preventDefault()
        if (entry.hasChildren && entry.expanded) expandNode(node, false)
        else moveToParent(entry.parentId)
        return
      case 'Home':
        event.preventDefault()
        focusEdge('first')
        return
      case 'End':
        event.preventDefault()
        focusEdge('last')
        return
      case 'Enter':
        event.preventDefault()
        activate(node)
        return
      case ' ':
        event.preventDefault()
        if (node.disabled === true) return
        selectNode(node, selectionMode === 'multiple')
        focusById(node.id)
        return
      case 'F2':
        event.preventDefault()
        beginRenameInternal(node.id)
        return
      default:
        return
    }
  }

  function itemElement(entry: VisibleNode): HTMLElement {
    const { node, depth } = entry
    const li = makeElement(doc, 'li', 'bio-ui-tree-item')
    li.setAttribute('role', 'treeitem')
    li.setAttribute('aria-level', String(depth + 1))
    li.tabIndex = activeId === node.id ? 0 : -1
    if (node.disabled === true) li.setAttribute('aria-disabled', 'true')
    if (entry.hasChildren) li.setAttribute('aria-expanded', entry.expanded ? 'true' : 'false')
    if (selectionMode !== 'none' && node.selectable !== false) {
      li.setAttribute('aria-selected', selected.has(node.id) ? 'true' : 'false')
    }
    if (node.selectable !== false) li.classList.add('is-selectable')
    if (node.className !== undefined) addExtraClasses(li, node.className)
    if (node.dataset !== undefined) {
      // 原样作为 HTML 属性名写入：`data-item-kind` 这类既有定位器要能在真实
      // DOM 与测试替身里都读到（`dataset.foo` 只接受驼峰键，表达不了连字符名）。
      for (const [key, value] of Object.entries(node.dataset)) {
        li.setAttribute(key.startsWith('data-') ? key : `data-${key}`, value)
      }
    }
    li.dataset.treeId = node.id
    li.dataset.depth = String(depth)
    if (virtualize) li.style.setProperty('--bio-tree-depth', String(depth))
    if (node.title !== undefined && node.title !== '') li.title = node.title

    const row = makeElement(doc, 'div', 'bio-ui-tree-row')

    const arrow = makeElement(
      doc,
      'span',
      'bio-ui-tree-arrow',
      entry.hasChildren ? (entry.expanded ? '▾' : '▸') : '',
    )
    arrow.setAttribute('aria-hidden', 'true')
    arrow.hidden = !entry.hasChildren
    if (entry.hasChildren) arrow.setAttribute('data-tree-marker', 'expander')

    const icon = makeElement(doc, 'span', 'bio-ui-tree-icon', node.icon ?? '')
    icon.setAttribute('aria-hidden', 'true')
    icon.hidden = node.icon === undefined || node.icon === ''

    if (renamingId === node.id) {
      const input = makeElement(doc, 'input', 'bio-ui-tree-rename')
      input.type = 'text'
      input.value = node.label
      input.setAttribute('aria-label', t('bio-ui.tree.3', { p0: node.label }))
      input.addEventListener('keydown', (event) => {
        const key = (event as KeyboardEvent).key
        if (key === 'Enter') {
          event.preventDefault()
          commitRename(input.value)
        } else if (key === 'Escape') {
          event.preventDefault()
          cancelRename()
        }
      })
      input.addEventListener('blur', () => {
        // 原位提交，不重绘：见 finishRenameInPlace 的说明。
        if (renamingId === node.id) finishRenameInPlace(input.value)
      })
      row.append(arrow, icon, input)
    } else {
      const label = makeElement(doc, 'span', 'bio-ui-tree-label')
      label.textContent = node.label
      row.append(arrow, icon, label)
    }

    const detail = makeElement(doc, 'span', 'bio-ui-tree-detail', node.detail ?? '')
    detail.hidden = node.detail === undefined || node.detail === ''
    if (node.detail !== undefined && node.detail !== '') detail.title = node.detail

    const badge = makeElement(doc, 'span', 'bio-ui-tree-badge', node.badge ?? '')
    badge.hidden = node.badge === undefined || node.badge === ''

    const actions = makeElement(doc, 'span', 'bio-ui-tree-actions')
    for (const action of Array.isArray(node.actions) ? node.actions : []) {
      const button = makeElement(doc, 'button', 'bio-ui-tree-action')
      button.type = 'button'
      button.setAttribute('data-tree-marker', `action:${action.id}`)
      button.setAttribute('aria-label', action.label)
      if (action.title !== undefined) button.title = action.title
      button.textContent = action.icon !== undefined && action.icon !== '' ? action.icon : action.label
      if (action.danger === true) button.classList.add('is-danger')
      button.addEventListener('click', () => {
        action.onSelect?.(node)
      })
      actions.append(button)
    }

    row.append(detail, badge, actions)
    li.append(row)

    if (entry.hasChildren && entry.expanded && !virtualize) {
      li.append(renderGroup(node.children ?? [], node.id, depth + 1))
    }

    li.addEventListener('click', (event) => {
      const marker = markerOf(event.target, 'data-tree-marker')
      if (marker === 'expander') {
        if (entry.hasChildren) expandNode(node, !entry.expanded)
        return
      }
      if (marker !== undefined && marker.startsWith('action:')) return
      if (node.disabled === true) return
      const additive =
        (event as MouseEvent).ctrlKey === true || (event as MouseEvent).metaKey === true
      selectNode(node, additive)
      activate(node)
      // 点击后用 focusById：虚拟窗口可能要滚动到该行，普通重绘 + focusActive
      // 在行不在窗口时会聚焦失败。
      focusById(node.id)
    })
    li.addEventListener('dblclick', () => {
      if (canRename(node)) beginRenameInternal(node.id)
    })
    li.addEventListener('keydown', (event) => handleKeyDown(event as KeyboardEvent, node, entry))
    li.addEventListener('focus', () => {
      activeId = node.id
    })
    itemElements.set(node.id, li)
    return li
  }

  function renderGroup(
    list: readonly TreeNode[],
    parentId: string | undefined,
    depth: number,
  ): HTMLElement {
    const group = makeElement(doc, 'ul', 'bio-ui-tree-group')
    group.setAttribute('role', 'group')
    if (parentId !== undefined) group.setAttribute('aria-label', ariaLabel)
    for (const node of list) {
      group.append(
        itemElement({
          node,
          parentId,
          depth,
          hasChildren: hasChildren(node),
          expanded: expanded.has(node.id),
        }),
      )
    }
    return group
  }

  function render(): void {
    // 记录滚动位置：虚拟窗口重建时若内容高度先归零，浏览器会把 scrollTop
    // 夹回 0，必须显式还回去。
    const scrollTop = element.scrollTop
    clearChildren(element)
    itemElements = new Map()
    visible = []
    collectVisible(nodes, expanded, undefined, 0, visible)
    if (activeId === null && visible.length > 0) {
      activeId = visible[0]?.node.id ?? null
    }
    if (!virtualize) {
      element.append(renderGroup(nodes, undefined, 0))
      element.scrollTop = scrollTop
      return
    }
    renderVirtual(scrollTop)
    element.scrollTop = scrollTop
  }

  /** 虚拟窗口：只挂可见节点，拍平成 treeitem，层级用 aria-level/缩进表达。 */
  function renderVirtual(scrollTop: number): void {
    const total = visible.length
    const content = makeElement(doc, 'div', 'bio-ui-tree-virtual')
    content.setAttribute('role', 'presentation')
    content.style.setProperty('height', `${total * rowHeight}px`)
    const rows = makeElement(doc, 'div', 'bio-ui-tree-virtual-rows')
    rows.setAttribute('role', 'presentation')
    const first = Math.floor(scrollTop / rowHeight)
    const count = Math.max(1, Math.ceil(viewportHeight() / rowHeight))
    const start = Math.max(0, Math.min(total, first - overscan))
    const end = Math.max(start, Math.min(total, first + count + overscan))
    // 窗口不是从第 0 行开始时，行容器要下移到 start 处；否则滚动后行仍画在
    // 顶部，既遮住占位内容，焦点元素的 scrollIntoView 还会把滚动位置拉回 0。
    rows.style.setProperty('top', `${start * rowHeight}px`)
    for (let index = start; index < end; index += 1) {
      const entry = visible[index]
      if (entry !== undefined) rows.append(itemElement(entry))
    }
    content.append(rows)
    element.append(content)
  }

  /** 把一个 update patch 写进组件状态（调用方负责随后 render）。 */
  function applyPatch(patch: TreeUpdate): void {
    if (patch.nodes !== undefined) nodes = patch.nodes
    if (patch.ariaLabel !== undefined) ariaLabel = patch.ariaLabel
    if (patch.selectionMode !== undefined) selectionMode = patch.selectionMode
    if (patch.selected !== undefined) {
      selectedControlled = true
      selected = new Set(patch.selected)
    }
    if (patch.expanded !== undefined) {
      expandedControlled = true
      expanded = new Set(patch.expanded)
    }
    if (patch.onSelectionChange !== undefined) {
      onSelectionChange = patch.onSelectionChange === null ? undefined : patch.onSelectionChange
    }
    if (patch.onExpandedChange !== undefined) {
      onExpandedChange = patch.onExpandedChange === null ? undefined : patch.onExpandedChange
    }
    if (patch.onActivate !== undefined) {
      onActivate = patch.onActivate === null ? undefined : patch.onActivate
    }
    if (patch.onRename !== undefined) {
      onRename = patch.onRename === null ? undefined : patch.onRename
    }
    if (patch.className !== undefined) {
      className = setExtraClasses(element, className, patch.className)
    }
    applyLabels()
  }

  /**
   * 滚动时只重算可见窗口，不重新收集可见节点（10 万节点也不该在滚动事件里
   * 走全表）；焦点若在窗口内还给它。
   */
  function renderWindow(): void {
    if (!virtualize) return
    const active = doc.activeElement
    const activeRowId =
      active !== null && isWithin(element, active)
        ? (active as HTMLElement).dataset?.treeId
        : undefined
    const top = element.scrollTop
    clearChildren(element)
    itemElements = new Map()
    renderVirtual(top)
    element.scrollTop = top
    if (activeRowId !== undefined) itemElements.get(activeRowId)?.focus()
  }

  const handleScroll = (): void => {
    if (!virtualize || renamingId !== null) return
    renderWindow()
  }
  if (virtualize) element.addEventListener('scroll', handleScroll)

  render()

  let destroyed = false

  return {
    element,
    get selectedIds(): readonly string[] {
      return [...selected]
    },
    get expandedIds(): readonly string[] {
      return [...expanded]
    },
    update(patch: TreeUpdate): void {
      // 重命名期间不重绘：输入框会被整树重建，用户刚输入的文本/焦点都会丢
      // （P324 审计 A2）。更新先攒着，提交或取消后一次应用。
      if (renamingId !== null) {
        pendingUpdates.push(patch)
        return
      }
      const activeBefore = doc.activeElement
      const focusedRowId =
        activeBefore !== null && isWithin(element, activeBefore)
          ? (activeBefore as HTMLElement).dataset?.treeId
          : undefined
      const wasFocused = focusedRowId !== undefined || isWithin(element, activeBefore)
      applyPatch(patch)
      render()
      if (wasFocused) {
        // 以真实焦点行的 id 为准（`activeId` 可能还没收到 focus 事件）；
        // 行被新数据删掉时落到第一行，别让焦点掉到 body。
        const targetId = focusedRowId !== undefined ? focusedRowId : activeId
        if (targetId !== null && itemElements.has(targetId)) {
          activeId = targetId
          focusActive()
        } else if (visible.length > 0) {
          activeId = visible[0]?.node.id ?? null
          render()
          focusActive()
        }
      }
    },
    focus(id?: string): void {
      if (id !== undefined) {
        if (findNode(nodes, id) === undefined) return
        activeId = id
        ensureVisibleId(id)
        render()
      }
      focusActive()
    },
    beginRename(id: string): void {
      beginRenameInternal(id)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      if (virtualize) element.removeEventListener('scroll', handleScroll)
      element.remove()
      runtime.disposeStyles?.()
    },
  }
}

/** 判断节点是否可重命名（供调用方在构建 `TreeNode` 前预判）。 */
export function canRenameNode(node: TreeNode, hasOnRename: boolean): boolean {
  return hasOnRename && node.renameable !== false && node.disabled !== true
}

/** 展开/折叠全部：给"全部展开 / 全部折叠"按钮用（树本身不持业务状态）。 */
export function collectExpandableIds(nodes: readonly TreeNode[]): string[] {
  const ids: string[] = []
  const visit = (list: readonly TreeNode[]): void => {
    for (const node of list) {
      if (hasChildren(node)) {
        ids.push(node.id)
        visit(node.children ?? [])
      }
    }
  }
  visit(nodes)
  return ids
}
