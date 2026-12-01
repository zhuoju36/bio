/**
 * 菜单（P318）——`role="menu"` + 方向键/Home/End/Enter/Esc 键盘契约。
 *
 * 右键菜单、功能区下拉、"更多操作"此前各写一套：有的只有鼠标、有的把
 * `tabindex` 全设 0（Tab 要按 N 次才能出去）、有的不标 `aria-disabled`。
 * 这里按 WAI-ARIA Menu 模式给一份最小实现：
 *
 *  - 菜单项 `role="menuitem"`（勾选项 `menuitemcheckbox` + `aria-checked`）；
 *  - ↑/↓ 在当前项间移动（跳过禁用项），Home/End 到首/尾，Enter/Space 执行，
 *    Esc 关闭并把焦点还给锚点，Tab 关闭；
 *  - 禁用项 `aria-disabled="true"`、不参与键盘导航；
 *  - 分割线 `role="separator"`、分组标题 `role="presentation"`。
 *
 * 定位复用 `createPopover`，因此"贴锚点、越界翻转、点外面关闭"与浮层一致。
 */

import { t } from './i18n.ts'
import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { createPopover } from './popover.ts'
import type { PopoverHandle, PopoverPlacement, PopoverRect, PopoverSize, PopoverViewport } from './popover.ts'

/** 菜单项类型：普通项 / 勾选项 / 分割线 / 分组标题。 */
export type MenuItemType = 'item' | 'checkbox' | 'separator' | 'header'

/** 一个菜单项。 */
export interface MenuItem {
  readonly id?: string
  readonly label: string
  readonly type?: MenuItemType
  readonly icon?: string
  /** 右侧快捷键提示（只显示，不绑定）。 */
  readonly shortcut?: string
  /** 次要说明（第二行小字）。 */
  readonly description?: string
  readonly disabled?: boolean
  /** 危险动作：红色文字（删除/清空）。 */
  readonly danger?: boolean
  /** `type: 'checkbox'` 时是否勾选。 */
  readonly checked?: boolean
  readonly onSelect?: () => void
}

/** {@link createMenu} 的选项。 */
export interface MenuOptions {
  readonly doc?: Document
  readonly items: readonly MenuItem[]
  readonly ariaLabel?: string
  readonly anchor?: HTMLElement | null
  readonly placement?: PopoverPlacement
  readonly className?: string
  /** 挂载容器；缺省 `doc.body`。 */
  readonly container?: HTMLElement | null
  /** 测试/无布局环境的定位输入。 */
  readonly anchorRect?: () => PopoverRect
  readonly viewport?: () => PopoverViewport
  readonly size?: PopoverSize | (() => PopoverSize)
  /** 选中任一项后是否关闭；缺省 true。 */
  readonly closeOnSelect?: boolean
  readonly onSelect?: (item: MenuItem) => void
  readonly onClose?: () => void
}

/** 菜单句柄。 */
export interface MenuHandle {
  readonly element: HTMLElement
  readonly popover: PopoverHandle
  open(): void
  close(): void
  toggle(): void
  readonly isOpen: boolean
  setItems(items: readonly MenuItem[]): void
  destroy(): void
}

/** 菜单样式。 */
export const MENU_STYLES = `
.bio-ui-menu {
  min-width: 160px;
  padding: var(--bio-space-1);
}

.bio-ui-menu-item {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
  width: 100%;
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 0;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-sm);
  text-align: left;
  cursor: pointer;
}

.bio-ui-menu-item:hover:not(:disabled),
.bio-ui-menu-item:focus-visible {
  background: var(--bio-hover);
  outline: none;
}

.bio-ui-menu-item:focus-visible {
  box-shadow: inset 0 0 0 1px var(--bio-accent-border);
}

.bio-ui-menu-item[aria-disabled='true'],
.bio-ui-menu-item:disabled {
  color: var(--bio-disabled);
  cursor: not-allowed;
}

.bio-ui-menu-item.is-danger {
  color: var(--bio-error-text);
}

.bio-ui-menu-icon {
  flex: none;
  width: var(--bio-space-4);
  color: var(--bio-muted);
  text-align: center;
}

.bio-ui-menu-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.bio-ui-menu-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bio-ui-menu-description {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.4;
}

.bio-ui-menu-shortcut {
  flex: none;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  font-variant-numeric: tabular-nums;
}

.bio-ui-menu-check {
  flex: none;
  width: var(--bio-space-4);
  color: var(--bio-accent-text-strong);
  text-align: center;
}

.bio-ui-menu-separator {
  height: 1px;
  margin: var(--bio-space-1) var(--bio-space-1);
  background: var(--bio-line);
}

.bio-ui-menu-header {
  padding: var(--bio-space-1) var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  letter-spacing: 0.04em;
}

.bio-ui-menu-empty {
  margin: 0;
  padding: var(--bio-space-2);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
}
`

/** 创建一个菜单（默认不打开）。 */
export function createMenu(options: MenuOptions): MenuHandle {
  const doc = options.doc ?? resolveDoc()
  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.menu',
    MENU_STYLES,
    { doc },
  )

  const popover = createPopover({
    doc,
    anchor: options.anchor ?? null,
    ...(options.placement === undefined ? {} : { placement: options.placement }),
    ...(options.anchorRect === undefined ? {} : { anchorRect: options.anchorRect }),
    ...(options.viewport === undefined ? {} : { viewport: options.viewport }),
    ...(options.size === undefined ? {} : { size: options.size }),
    ariaLabel: options.ariaLabel ?? t('bio-ui.menu.1'),
    className: 'bio-ui-menu',
    focusFirst: false,
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
  })

  const element = popover.panel
  element.setAttribute('role', 'menu')
  if (options.className !== undefined && options.className !== '') {
    for (const token of options.className.split(/\s+/)) {
      if (token !== '') element.classList.add(token)
    }
  }

  const container = options.container ?? doc.body
  if (element.parentNode === null) container.append(element)

  let items: readonly MenuItem[] = options.items
  const itemElements: HTMLElement[] = []
  /** 与 `itemElements` 一一对应的菜单项（分割线/标题不进入）。 */
  const entryItems: MenuItem[] = []

  const enabledItems = (): HTMLElement[] => itemElements.filter((entry) => entry.getAttribute('aria-disabled') !== 'true')

  const move = (delta: 1 | -1): void => {
    const list = enabledItems()
    if (list.length === 0) return
    const active = doc.activeElement as HTMLElement | null
    const current = active === null ? -1 : list.indexOf(active)
    const next = current < 0 ? (delta > 0 ? 0 : list.length - 1) : (current + delta + list.length) % list.length
    list[next]?.focus()
  }

  const select = (item: MenuItem, elementEntry: HTMLElement): void => {
    if (item.disabled === true) return
    if (item.type === 'checkbox') {
      elementEntry.setAttribute('aria-checked', item.checked === true ? 'false' : 'true')
    }
    item.onSelect?.()
    options.onSelect?.(item)
    if (options.closeOnSelect !== false) popover.close()
  }

  const onKeyDown = (event: unknown): void => {
    const keyboard = event as KeyboardEvent
    switch (keyboard.key) {
      case 'ArrowDown':
        keyboard.preventDefault?.()
        move(1)
        break
      case 'ArrowUp':
        keyboard.preventDefault?.()
        move(-1)
        break
      case 'Home': {
        keyboard.preventDefault?.()
        enabledItems()[0]?.focus()
        break
      }
      case 'End': {
        keyboard.preventDefault?.()
        const list = enabledItems()
        list[list.length - 1]?.focus()
        break
      }
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        const active = doc.activeElement as HTMLElement | null
        const index = active === null ? -1 : itemElements.indexOf(active)
        if (index < 0) break
        keyboard.preventDefault?.()
        const entry = entryItems[index]
        const elementEntry = itemElements[index]
        if (entry !== undefined && elementEntry !== undefined) select(entry, elementEntry)
        break
      }
      case 'Tab':
        popover.close()
        break
      default:
        break
    }
  }

  const build = (next: readonly MenuItem[]): void => {
    items = next
    itemElements.length = 0
    entryItems.length = 0
    for (const child of [...element.childNodes]) child.remove()

    if (items.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-ui-menu-empty'
      empty.textContent = t('bio-ui.menu.2')
      element.append(empty)
      return
    }

    for (const item of items) {
      if (item.type === 'separator') {
        const separator = doc.createElement('div')
        separator.className = 'bio-ui-menu-separator'
        separator.setAttribute('role', 'separator')
        element.append(separator)
        continue
      }
      if (item.type === 'header') {
        const header = doc.createElement('div')
        header.className = 'bio-ui-menu-header'
        header.setAttribute('role', 'presentation')
        header.textContent = item.label
        element.append(header)
        continue
      }

      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'bio-ui-menu-item'
      if (item.id !== undefined) button.dataset['menuItem'] = item.id
      button.setAttribute(
        'role',
        item.type === 'checkbox' ? 'menuitemcheckbox' : 'menuitem',
      )
      button.tabIndex = -1
      if (item.disabled === true) {
        button.setAttribute('aria-disabled', 'true')
        button.disabled = true
      }
      if (item.type === 'checkbox') {
        button.setAttribute('aria-checked', item.checked === true ? 'true' : 'false')
      }
      if (item.danger === true) button.classList.add('is-danger')

      if (item.icon !== undefined) {
        const icon = doc.createElement('span')
        icon.className = 'bio-ui-menu-icon'
        icon.setAttribute('aria-hidden', 'true')
        icon.textContent = item.icon
        button.append(icon)
      } else if (item.type === 'checkbox') {
        const check = doc.createElement('span')
        check.className = 'bio-ui-menu-check'
        check.setAttribute('aria-hidden', 'true')
        check.textContent = item.checked === true ? '✓' : ''
        button.append(check)
      }

      const text = doc.createElement('span')
      text.className = 'bio-ui-menu-text'
      const label = doc.createElement('span')
      label.className = 'bio-ui-menu-label'
      label.textContent = item.label
      text.append(label)
      if (item.description !== undefined) {
        const description = doc.createElement('span')
        description.className = 'bio-ui-menu-description'
        description.textContent = item.description
        text.append(description)
      }
      button.append(text)

      if (item.shortcut !== undefined) {
        const shortcut = doc.createElement('span')
        shortcut.className = 'bio-ui-menu-shortcut'
        shortcut.textContent = item.shortcut
        button.append(shortcut)
      }

      button.addEventListener('click', () => select(item, button))
      element.append(button)
      itemElements.push(button)
      entryItems.push(item)
    }
  }

  build(items)
  element.addEventListener('keydown', onKeyDown as EventListener)

  const open = (): void => {
    popover.open()
    enabledItems()[0]?.focus()
  }

  let destroyed = false
  return {
    element,
    popover,
    open,
    close(): void {
      popover.close()
    },
    toggle(): void {
      if (popover.isOpen) popover.close()
      else open()
    },
    get isOpen(): boolean {
      return popover.isOpen
    },
    setItems(next: readonly MenuItem[]): void {
      build(next)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      element.removeEventListener('keydown', onKeyDown as EventListener)
      popover.destroy()
      element.remove()
      disposeStyles?.()
    },
  }
}

function resolveDoc(): Document {
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error('createMenu 需要 Document：浏览器里直接调用；Node/测试请传 { doc }')
}
