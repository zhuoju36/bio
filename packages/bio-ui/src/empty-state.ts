/**
 * 空态（P318）——一个图标 + 一句标题 + 一句说明 + 可选操作。
 *
 * 空态在各插件里出现过至少四种写法：一行灰字、一条虚线框、一个居中大图标、
 * 一句带按钮的提示。用户看到的是"这里为什么空、我该做什么"在不同面板里
 * 语气与字号都不一样。本组件只统一排版与无障碍语义，文案仍归业务：
 *
 *  - 根节点 `role="status"`：空态出现/更新时读屏会播报（不需要 aria-live
 *    再包一层）；
 *  - 图标 `aria-hidden`（装饰），语义由标题承担；
 *  - `update()` 不重建根节点（面板重渲染时焦点/滚动不丢）。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

/** {@link EmptyState} 的创建参数。 */
export interface EmptyStateProps {
  readonly title: string
  readonly description?: string
  /** 图标字形（`⌕` / `□` / `◌`）；与 `iconNode` 二选一。 */
  readonly icon?: string
  readonly iconNode?: HTMLElement | null
  /** 操作按钮/链接（由调用方用原语创建）。 */
  readonly actions?: readonly HTMLElement[]
  /** 紧凑形态：窄面板/表格内嵌用。 */
  readonly compact?: boolean
  readonly className?: string
}

/** {@link EmptyState.update} 的参数；`description` 传 `null` 收起。 */
export interface EmptyStateUpdate {
  readonly title?: string | undefined
  readonly description?: string | null | undefined
  readonly icon?: string | null | undefined
  readonly iconNode?: HTMLElement | null | undefined
  readonly actions?: readonly HTMLElement[] | undefined
  readonly compact?: boolean | undefined
  readonly className?: string | undefined
}

/** 空态句柄。 */
export interface EmptyStateHandle {
  readonly element: HTMLElement
  /** 操作区容器（需要动态增删按钮时用）。 */
  readonly actions: HTMLElement
  update(props: EmptyStateUpdate): void
  destroy(): void
}

/** 空态样式。 */
export const EMPTY_STATE_STYLES = `
.bio-ui-empty {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--bio-space-2);
  min-height: 120px;
  padding: var(--bio-space-5) var(--bio-space-4);
  color: var(--bio-muted);
  text-align: center;
}

.bio-ui-empty--compact {
  min-height: 72px;
  padding: var(--bio-space-3);
  gap: var(--bio-space-1);
}

.bio-ui-empty-icon {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xxl);
  line-height: 1;
}

.bio-ui-empty-icon[hidden] {
  display: none;
}

.bio-ui-empty-title {
  margin: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-md);
  font-weight: 600;
}

.bio-ui-empty-description {
  margin: 0;
  max-width: 46ch;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.6;
}

.bio-ui-empty-description[hidden] {
  display: none;
}

.bio-ui-empty-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--bio-space-2);
  margin-top: var(--bio-space-1);
}

.bio-ui-empty-actions[hidden] {
  display: none;
}
`

export function EmptyState(
  props: EmptyStateProps,
  options?: PrimitiveOptionsLike,
): EmptyStateHandle {
  const doc = resolveDocument(options)
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.empty-state',
    EMPTY_STATE_STYLES,
    { doc },
  )

  let compact = props.compact === true
  let className = props.className ?? ''
  let description = props.description ?? null
  let iconValue = props.icon ?? null
  let iconNode = props.iconNode ?? null
  let actions = props.actions ?? []

  const element = doc.createElement('div')
  element.className = compact ? 'bio-ui-empty bio-ui-empty--compact' : 'bio-ui-empty'
  element.setAttribute('role', 'status')
  addClasses(element, className)

  const iconBox = doc.createElement('div')
  iconBox.className = 'bio-ui-empty-icon'
  iconBox.setAttribute('aria-hidden', 'true')
  const titleElement = doc.createElement('p')
  titleElement.className = 'bio-ui-empty-title'
  titleElement.textContent = props.title
  const descriptionElement = doc.createElement('p')
  descriptionElement.className = 'bio-ui-empty-description'
  const actionsElement = doc.createElement('div')
  actionsElement.className = 'bio-ui-empty-actions'
  element.append(iconBox, titleElement, descriptionElement, actionsElement)

  const syncIcon = (): void => {
    for (const child of [...iconBox.childNodes]) child.remove()
    if (iconNode !== null) {
      iconBox.append(iconNode)
      iconBox.hidden = false
      return
    }
    iconBox.textContent = iconValue ?? ''
    iconBox.hidden = iconValue === null || iconValue === ''
    iconBox.setAttribute('aria-hidden', 'true')
  }

  const syncActions = (): void => {
    for (const child of [...actionsElement.childNodes]) child.remove()
    for (const action of actions) actionsElement.append(action)
    actionsElement.hidden = actions.length === 0
  }

  const syncDescription = (): void => {
    descriptionElement.hidden = description === null || description === ''
    descriptionElement.textContent = description ?? ''
  }

  syncIcon()
  syncDescription()
  syncActions()

  return {
    element,
    actions: actionsElement,
    update(patch: EmptyStateUpdate): void {
      if (patch.title !== undefined) titleElement.textContent = patch.title
      if (patch.description !== undefined) description = patch.description
      if (patch.icon !== undefined) iconValue = patch.icon
      if (patch.iconNode !== undefined) iconNode = patch.iconNode
      if (patch.actions !== undefined) actions = patch.actions
      if (patch.compact !== undefined) {
        compact = patch.compact
        element.classList.toggle('bio-ui-empty--compact', compact)
      }
      if (patch.className !== undefined) {
        for (const token of className.split(/\s+/)) {
          if (token !== '') element.classList.remove(token)
        }
        className = patch.className
        addClasses(element, className)
      }
      syncIcon()
      syncDescription()
      syncActions()
    },
    destroy(): void {
      element.remove()
      disposeStyles?.()
    },
  }
}

/** 只依赖 Document 的最小选项形态（与 `PrimitiveOptions` 同形，避免循环依赖）。 */
export interface PrimitiveOptionsLike {
  readonly doc?: Document
}

function resolveDocument(options: PrimitiveOptionsLike | undefined): Document {
  if (options?.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error('EmptyState 需要 Document：浏览器里直接调用；Node/测试请传 { doc }')
}

function addClasses(element: HTMLElement, value: string): void {
  for (const token of value.split(/\s+/)) {
    if (token !== '' && !token.startsWith('bio-ui-')) element.classList.add(token)
  }
}
