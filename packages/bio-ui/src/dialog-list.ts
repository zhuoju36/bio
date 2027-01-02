/**
 * 对话框两栏布局的左侧列表容器。
 *
 * 结构固定为「标题 + 操作按钮 / 可滚动列表」，避免每个对话框各自拼
 * `div`，把标题行与列表之间的间距、滚动区域和空态样式散落到业务样式里。
 * 列表条目由调用方创建；组件只补 `bio-dialog-list-item` 观感类，不接管
 * 点击、选中态和业务语义。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

export interface DialogListPaneOptions {
  /** 元素所属文档；缺省用全局 `document`。测试传替身文档。 */
  readonly doc?: Document
}

/** {@link DialogListPane} 的创建参数。 */
export interface DialogListPaneProps {
  readonly title: string
  /** 标题行右侧的操作按钮（新建 / 复制 / 删除等）。 */
  readonly actions?: readonly HTMLElement[] | null
  /** 列表条目；每个条目由调用方创建。 */
  readonly children?: readonly HTMLElement[] | null
  /** 列表为空时显示的说明；不传则保持空白。 */
  readonly emptyText?: string | null
  readonly className?: string
  readonly listClassName?: string
  readonly emptyClassName?: string
  /** 较宽的列表栏（220px）。 */
  readonly wide?: boolean
}

/** {@link DialogListPane.update} 的参数。 */
export interface DialogListPaneUpdate {
  readonly title?: string | undefined
  readonly actions?: readonly HTMLElement[] | null | undefined
  readonly children?: readonly HTMLElement[] | null | undefined
  readonly emptyText?: string | null | undefined
  readonly className?: string | undefined
  readonly listClassName?: string | undefined
  readonly emptyClassName?: string | undefined
  readonly wide?: boolean | undefined
}

export interface DialogListPaneHandle {
  readonly element: HTMLElement
  readonly header: HTMLElement
  readonly titleElement: HTMLElement
  readonly actions: HTMLElement
  readonly list: HTMLElement
  readonly empty: HTMLElement
  setTitle(title: string): void
  setActions(actions: readonly HTMLElement[] | null): void
  setItems(items: readonly HTMLElement[] | null): void
  setEmpty(text: string | null): void
  update(props: DialogListPaneUpdate): void
  destroy(): void
}

/**
 * 对话框列表样式。
 *
 * 目前由 `dialog.ts` 在每个对话框层注入一次，所以沿用既有的
 * `.bio-dialog-list-*` 类名也能在未迁移的对话框里生效；组件自身也按
 * `injectStylesOnce` 注入，独立用于 UI-kit 时同样有样式。
 */
export const DIALOG_LIST_STYLES = `
.bio-dialog-split {
  display: flex;
  gap: 10px;
  /* 子栏必须撑满固定高度，overflow:auto 才有可滚动的约束：flex-start 时
     右栏按内容高度撑开，滚动会落到整个对话框 body，左列表也跟着滚走。 */
  align-items: stretch;
  height: 100%;
  min-height: 0;
}

.bio-dialog-list-pane {
  flex: 0 0 190px;
  display: flex;
  flex-direction: column;
  gap: 0;
  min-height: 0;
  max-height: 100%;
  overflow: hidden;
  padding-right: var(--bio-space-2);
  border-right: 1px solid var(--bio-line);
}

.bio-dialog-list-pane--wide {
  flex-basis: 220px;
}

.bio-dialog-list-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  /* 操作按钮较多或窄栏时换行，标题保持完整可读；不能用省略号把标题吃掉。 */
  flex-wrap: wrap;
  gap: var(--bio-space-2);
  min-height: var(--bio-control-sm);
  /* 与下方列表固定 8px：标题行是「这一栏在列什么」，条目紧贴它会让
     标题看起来像第一条的内容。 */
  margin-bottom: var(--bio-space-2);
}

.bio-dialog-list-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--bio-muted);
  font: var(--bio-font-sm) system-ui, sans-serif;
}

.bio-dialog-list-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  margin-left: auto;
}

.bio-dialog-list-actions[hidden] {
  display: none;
}

.bio-dialog-list {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
}

.bio-dialog-list-item {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--bio-space-2);
  width: 100%;
  min-height: 24px;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  text-align: left;
  cursor: pointer;
}

.bio-dialog-list-item:hover {
  background: var(--bio-row);
}

.bio-dialog-list-item.is-active {
  border-color: var(--bio-accent);
  background: var(--bio-accent-dim);
  color: var(--bio-accent-text);
}

.bio-dialog-list-item .bio-dialog-list-item-type {
  margin-left: auto;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}

.bio-dialog-list-empty {
  margin: 0;
  padding: 6px 8px;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
}

.bio-dialog-list-empty[hidden] {
  display: none;
}

/* 窄屏：左列表 + 右表单改为上下堆叠，避免固定侧栏把表单挤成一条缝。 */
@media (max-width: 760px) {
  .bio-dialog-split {
    flex-direction: column;
  }
  .bio-dialog-list-pane {
    flex: 0 0 auto;
    width: auto;
    max-height: 132px;
    padding-right: 0;
    padding-bottom: var(--bio-space-1);
    border-right: none;
    border-bottom: 1px solid var(--bio-line);
  }
  .bio-dialog-list {
    max-height: 96px;
  }
}
`

let nextTitleId = 0

function resolveDocument(options: DialogListPaneOptions | undefined): Document {
  if (options?.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error('DialogListPane 需要 Document：浏览器里直接调用；Node/测试请传 { doc }')
}

function addClasses(element: HTMLElement, value: string): void {
  for (const token of value.split(/\s+/)) {
    if (token !== '') element.classList.add(token)
  }
}

function replaceClasses(element: HTMLElement, previous: string, next: string): void {
  for (const token of previous.split(/\s+/)) {
    if (token !== '') element.classList.remove(token)
  }
  addClasses(element, next)
}

/**
 * 创建对话框左侧列表。
 *
 * 标题行固定，不随列表滚动；列表区独立滚动。`setItems()` 只替换条目，
 * 不重建根节点，因此标题行上的按钮和焦点不会在每次刷新时丢失。
 */
export function DialogListPane(
  props: DialogListPaneProps,
  options?: DialogListPaneOptions,
): DialogListPaneHandle {
  const doc = resolveDocument(options)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.dialog-list',
    DIALOG_LIST_STYLES,
    { doc },
  )

  let className = props.className ?? ''
  let listClassName = props.listClassName ?? ''
  let emptyClassName = props.emptyClassName ?? ''
  let emptyText = props.emptyText ?? null
  let actions = props.actions ?? []
  let items = props.children ?? []
  let wide = props.wide === true

  const element = doc.createElement('section')
  element.className = 'bio-dialog-list-pane'
  if (wide) element.classList.add('bio-dialog-list-pane--wide')
  addClasses(element, className)

  const titleId = `bio-ui-dialog-list-title-${++nextTitleId}`
  const header = doc.createElement('div')
  header.className = 'bio-dialog-list-header'
  const titleElement = doc.createElement('div')
  titleElement.className = 'bio-dialog-list-title'
  titleElement.id = titleId
  titleElement.textContent = props.title
  element.setAttribute('aria-labelledby', titleId)

  const actionsElement = doc.createElement('div')
  actionsElement.className = 'bio-dialog-list-actions'
  header.append(titleElement, actionsElement)

  const list = doc.createElement('div')
  list.className = 'bio-dialog-list'
  addClasses(list, listClassName)

  const emptyElement = doc.createElement('p')
  emptyElement.className = 'bio-dialog-list-empty'
  addClasses(emptyElement, emptyClassName)
  emptyElement.hidden = true

  element.append(header, list)

  const syncActions = (): void => {
    for (const child of [...actionsElement.childNodes]) child.remove()
    for (const action of actions) actionsElement.append(action)
    actionsElement.hidden = actions.length === 0
  }

  const syncItems = (): void => {
    for (const child of [...list.childNodes]) child.remove()
    for (const item of items) {
      if (item.classList?.contains?.('bio-dialog-list-item') !== true) {
        item.classList?.add?.('bio-dialog-list-item')
      }
      list.append(item)
    }
    // 空态节点始终留在列表里（有内容时 hidden），这样句柄上的 `empty`
    // 不会在第一次 setItems 后变成脱树节点，测试和调用方都能稳定拿到它。
    const showEmpty = items.length === 0 && emptyText !== null && emptyText !== ''
    if (showEmpty) {
      emptyElement.textContent = emptyText ?? ''
      emptyElement.hidden = false
    } else {
      emptyElement.hidden = true
    }
    list.append(emptyElement)
  }

  syncActions()
  syncItems()

  return {
    element,
    header,
    titleElement,
    actions: actionsElement,
    list,
    empty: emptyElement,
    setTitle(title: string): void {
      titleElement.textContent = title
    },
    setActions(next: readonly HTMLElement[] | null): void {
      actions = next ?? []
      syncActions()
    },
    setItems(next: readonly HTMLElement[] | null): void {
      items = next ?? []
      syncItems()
    },
    setEmpty(text: string | null): void {
      emptyText = text
      if (items.length === 0) syncItems()
    },
    update(patch: DialogListPaneUpdate): void {
      if (patch.title !== undefined) titleElement.textContent = patch.title
      if (patch.actions !== undefined) {
        actions = patch.actions ?? []
        syncActions()
      }
      if (patch.children !== undefined) {
        items = patch.children ?? []
        syncItems()
      }
      if (patch.emptyText !== undefined) {
        emptyText = patch.emptyText
        if (items.length === 0) syncItems()
      }
      if (patch.className !== undefined) {
        replaceClasses(element, className, patch.className)
        className = patch.className
      }
      if (patch.listClassName !== undefined) {
        replaceClasses(list, listClassName, patch.listClassName)
        listClassName = patch.listClassName
      }
      if (patch.emptyClassName !== undefined) {
        replaceClasses(emptyElement, emptyClassName, patch.emptyClassName)
        emptyClassName = patch.emptyClassName
      }
      if (patch.wide !== undefined) {
        wide = patch.wide
        element.classList.toggle('bio-dialog-list-pane--wide', wide)
      }
    },
    destroy(): void {
      element.remove()
      disposeStyles?.()
    },
  }
}
