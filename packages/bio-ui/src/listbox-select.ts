/**
 * ListboxSelect —— 原生 `<select>` 的自绘弹出层增强。
 *
 * 为什么不把 `Select` 改成 div + button：
 *  1. 现有调用方把 `SelectHandle.element` 当 `HTMLSelectElement` 用（value/options/
 *     change/表单语义），替换根节点会大面积破坏业务代码与可访问性；
 *  2. 原生 `<option>` 弹层由系统绘制，CSS 无法控制；保留 `<select>` 本身只接管
 *     "打开弹层"这一步，既能让关闭态控件保持各行原来的尺寸/样式，又能让所有
 *     下拉（包括插件直接创建的 `<select>`）共用同一套弹出层。
 *
 * 因此本模块是渐进增强：原 select 仍是值与事件的权威，自绘层只负责展示选项、
 * 键盘焦点与选中回调。外壳在 `createShell()` 时自动安装到整个文档；`<select>`
 * 仍可用 `data-native-select` 明确退回系统原生弹层。
 */

import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'
import { createPopover } from './popover.ts'
import type { PopoverHandle } from './popover.ts'
import { t } from './i18n.ts'

/** 自绘下拉弹出层的样式（与 Ribbon 下拉菜单同一套 token 观感）。 */
export const LISTBOX_SELECT_STYLES = `
.bio-listbox-enhanced {
  box-sizing: border-box;
  appearance: none;
  -webkit-appearance: none;
  /*
   * 自绘下箭头：两个 5×5 的渐变三角拼成一个 10px 宽的 V，位置分别在右
   * 13px / 8px；箭头自身占 14px（含左右各 2px 内边距），右侧再留 2px。
   */
  background-image:
    linear-gradient(45deg, transparent 50%, var(--bio-text-dim) 50%),
    linear-gradient(135deg, var(--bio-text-dim) 50%, transparent 50%) !important;
  background-position:
    right 13px center,
    right 8px center !important;
  background-size: 5px 5px, 5px 5px !important;
  background-repeat: no-repeat !important;
  padding-right: 22px !important;
}

.bio-ui-popover.bio-ui-listbox {
  box-sizing: border-box;
  z-index: 60;
  min-width: var(--bio-listbox-min-width, 120px);
  max-width: min(360px, calc(100vw - var(--bio-space-4)));
  max-height: 320px;
  padding: var(--bio-space-1);
  overflow-y: auto;
}

.bio-ui-listbox-item {
  display: block;
  width: 100%;
  padding: 5px 10px;
  border: none;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--bio-font-sm);
  line-height: 1.4;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.bio-ui-listbox-item.is-active,
.bio-ui-listbox-item:focus:not(:disabled),
.bio-ui-listbox-item:hover:not(:disabled) {
  background: var(--bio-sel);
}

.bio-ui-listbox-item[aria-selected='true'] {
  color: var(--bio-accent);
}

.bio-ui-listbox-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.bio-ui-listbox-item:focus-visible {
  outline: 1px solid var(--bio-accent);
  outline-offset: -1px;
}

.bio-ui-listbox-empty {
  margin: 0;
  padding: 6px 10px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.45;
}
`

/** 单个 select 的增强句柄。 */
export interface ListboxSelectHandle {
  readonly element: HTMLSelectElement
  open(): void
  close(): void
  readonly isOpen: boolean
  destroy(): void
}

/** ListboxSelect 的创建选项。 */
export interface ListboxSelectOptions {
  readonly doc?: Document
}

interface MenuEntry {
  readonly value: string
  readonly label: string
  readonly disabled: boolean
}

interface ListboxController {
  readonly element: HTMLSelectElement
  readonly handle: ListboxSelectHandle
  close(): void
}

const controllers = new WeakMap<HTMLSelectElement, ListboxController>()
const activeByDocument = new WeakMap<Document, ListboxController>()
let panelSequence = 0

function optionElementsOf(select: HTMLSelectElement): HTMLOptionElement[] {
  const collection = (select as unknown as { options?: ArrayLike<HTMLOptionElement> }).options
  if (collection !== undefined && collection !== null && typeof collection.length === 'number') {
    return Array.from(collection)
  }
  // Node DOM 替身没有 options 集合，退到子元素；真实浏览器始终走上面的 options。
  const children = (select as unknown as { children?: ArrayLike<Element> }).children
  return Array.from(children ?? []).filter(
    (child) => String(child.tagName).toUpperCase() === 'OPTION',
  ) as HTMLOptionElement[]
}

function menuEntriesOf(select: HTMLSelectElement): MenuEntry[] {
  return optionElementsOf(select).map((option) => ({
    value: String(option.value ?? ''),
    label: String(option.textContent ?? option.label ?? ''),
    disabled: option.disabled === true,
  }))
}

function isMultipleSelect(select: HTMLSelectElement): boolean {
  const multiple = (select as unknown as { multiple?: boolean }).multiple
  if (multiple === true) return true
  const sizeProperty = (select as unknown as { size?: number }).size
  const size = Number(sizeProperty ?? select.getAttribute('size') ?? '0')
  return Number.isFinite(size) && size > 1
}

function canEnhance(select: HTMLSelectElement): boolean {
  return (
    String(select.tagName).toUpperCase() === 'SELECT' &&
    !isMultipleSelect(select) &&
    select.getAttribute('data-native-select') === null
  )
}

function visibleSelectRect(select: HTMLSelectElement): DOMRect | null {
  if (select.hidden === true) return null
  if (typeof select.getBoundingClientRect !== 'function') return null
  const rect = select.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return rect
}

function labelOf(select: HTMLSelectElement): string {
  const ariaLabel = select.getAttribute('aria-label')
  if (ariaLabel !== null && ariaLabel.trim() !== '') return ariaLabel
  const label = select.labels?.[0]
  // FormRow 的 label 里还有必填星号与「?」帮助按钮；取第一个 span 才是用户
  // 真正看到的字段名，避免把 "类型*?" 当作 listbox 的无障碍名称。
  const labelText =
    label?.querySelector?.('span')?.textContent ??
    label?.textContent ??
    ''
  if (typeof labelText === 'string' && labelText.trim() !== '') return labelText
  return t('bio-ui.listbox.label')
}

/**
 * 给单个原生 `<select>` 装上自绘弹出层。
 *
 * 重复调用返回同一句柄；多选 / `size > 1` 的列表式 select 明确拒绝，避免把
 * 多选语义硬塞进单选 listbox。
 */
export function ListboxSelect(
  element: HTMLSelectElement,
  options: ListboxSelectOptions = {},
): ListboxSelectHandle {
  if (String(element?.tagName ?? '').toUpperCase() !== 'SELECT') {
    throw new TypeError('ListboxSelect: 需要原生 <select> 元素')
  }
  if (isMultipleSelect(element)) {
    throw new TypeError('ListboxSelect: 不支持 multiple 或 size>1 的 select')
  }
  const existing = controllers.get(element)
  if (existing !== undefined) return existing.handle

  const doc = options.doc ?? element.ownerDocument ?? (globalThis as { document?: Document }).document
  if (doc === undefined) {
    throw new Error('ListboxSelect: 需要 Document')
  }

  const disposeStyles: StylesDisposer | undefined = injectStylesOnce(
    'bio-ui.listbox-select',
    LISTBOX_SELECT_STYLES,
    { doc },
  )

  let popover: PopoverHandle | undefined
  let entries: MenuEntry[] = []
  let items: HTMLButtonElement[] = []
  let lastPointerDownAt = 0
  let controller: ListboxController

  const ensurePopover = (): PopoverHandle => {
    if (popover !== undefined) return popover
    const handle = createPopover({
      doc,
      anchor: element,
      placement: 'bottom-start',
      offset: 4,
      className: 'bio-ui-listbox',
      ariaLabel: labelOf(element),
      focusFirst: false,
      onClose: () => {
        element.setAttribute('aria-expanded', 'false')
        if (activeByDocument.get(doc) === controller) activeByDocument.delete(doc)
      },
    })
    // Popover 默认面向通用面板；下拉的语义是 listbox 而不是 dialog。
    handle.panel.setAttribute('role', 'listbox')
    handle.panel.removeAttribute('aria-modal')
    panelSequence += 1
    handle.panel.id = `bio-ui-listbox-${panelSequence}`
    doc.body.append(handle.panel)
    element.setAttribute('aria-controls', handle.panel.id)
    popover = handle
    return handle
  }

  const enabledIndex = (from: number, delta: number): number => {
    if (items.length === 0) return -1
    const base = from < 0 ? (delta > 0 ? -1 : 0) : from
    for (let step = 1; step <= items.length; step += 1) {
      const index = ((base + delta * step) % items.length + items.length) % items.length
      if (items[index]?.disabled !== true) return index
    }
    return -1
  }

  const moveFocus = (from: number, delta: number): void => {
    const next = enabledIndex(from, delta)
    if (next >= 0) items[next]?.focus()
  }

  const choose = (index: number): void => {
    const entry = entries[index]
    if (entry === undefined || entry.disabled) return
    const changed = element.value !== entry.value
    close()
    if (!changed) return
    element.value = entry.value
    // 与原生 select 一样先 input 再 change；业务只监听其中一个也接得住。
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }

  const onItemKeyDown = (event: KeyboardEvent, index: number): void => {
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(index, key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (key === 'Home' || key === 'End') {
      event.preventDefault()
      const next = enabledIndex(key === 'Home' ? -1 : 0, key === 'Home' ? 1 : -1)
      if (next >= 0) items[next]?.focus()
      else if (key === 'End') {
        const last = enabledIndex(-1, -1)
        if (last >= 0) items[last]?.focus()
      }
      return
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault()
      choose(index)
      return
    }
    if (key === 'Escape' || key === 'Tab') {
      event.preventDefault()
      event.stopPropagation?.()
      close()
    }
  }

  const buildMenu = (): void => {
    const handle = ensurePopover()
    handle.panel.replaceChildren()
    entries = menuEntriesOf(element)
    items = []
    if (entries.length === 0) {
      const empty = doc.createElement('p')
      empty.className = 'bio-ui-listbox-empty'
      empty.textContent = t('bio-ui.listbox.empty')
      handle.panel.append(empty)
      return
    }
    const selectedValue = element.value
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]
      if (entry === undefined) continue
      const item = doc.createElement('button')
      item.type = 'button'
      item.className = 'bio-ui-listbox-item'
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(entry.value === selectedValue && !entry.disabled))
      item.disabled = entry.disabled
      item.textContent = entry.label
      item.dataset['value'] = entry.value
      if (entry.value === selectedValue && !entry.disabled) {
        item.classList.add('is-selected')
      }
      item.addEventListener('click', (event) => {
        event.stopPropagation?.()
        choose(index)
      })
      item.addEventListener('keydown', (event) => onItemKeyDown(event, index))
      handle.panel.append(item)
      items.push(item)
    }
  }

  const openWithDelta = (delta: number): void => {
    if (element.disabled === true) return
    const rect = visibleSelectRect(element)
    if (element.hidden === true) return
    if (rect === null && typeof element.getBoundingClientRect === 'function') return

    const active = activeByDocument.get(doc)
    if (active !== undefined && active !== controller) active.close()

    const handle = ensurePopover()
    buildMenu()
    handle.panel.setAttribute('aria-label', labelOf(element))
    if (rect !== null) {
      handle.panel.style.setProperty(
        '--bio-listbox-min-width',
        `${Math.max(120, Math.round(rect.width))}px`,
      )
    }
    element.setAttribute('aria-expanded', 'true')
    activeByDocument.set(doc, controller)
    handle.open()

    const selectedIndex = entries.findIndex(
      (entry) => entry.value === element.value && !entry.disabled,
    )
    let focusIndex = selectedIndex
    if (delta !== 0) {
      focusIndex = enabledIndex(
        selectedIndex >= 0 ? selectedIndex : delta > 0 ? -1 : 0,
        delta,
      )
    } else if (focusIndex < 0) {
      focusIndex = enabledIndex(-1, 1)
    }
    if (focusIndex >= 0) items[focusIndex]?.focus()
  }

  const open = (): void => {
    openWithDelta(0)
  }

  function close(): void {
    if (popover?.isOpen === true) popover.close()
    else element.setAttribute('aria-expanded', 'false')
  }

  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0 || !canEnhance(element) || element.disabled === true) return
    event.preventDefault()
    lastPointerDownAt = Date.now()
    if (popover?.isOpen === true) close()
    else openWithDelta(0)
  }

  const onClick = (event: MouseEvent): void => {
    if (!canEnhance(element) || element.disabled === true) return
    event.preventDefault()
    // mousedown 已经处理了打开 / 切换；部分平台随后仍会派发一次 click，
    // 用时间窗吞掉它，避免菜单刚打开就被 click 立刻关掉。
    if (Date.now() - lastPointerDownAt < 1000) return
    if (popover?.isOpen === true) close()
    else openWithDelta(0)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!canEnhance(element) || element.disabled === true) return
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      openWithDelta(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault()
      openWithDelta(0)
      return
    }
    if (key === 'Escape' && popover?.isOpen === true) {
      event.preventDefault()
      event.stopPropagation?.()
      close()
    }
  }

  const handle: ListboxSelectHandle = {
    element,
    open,
    close,
    get isOpen() {
      return popover?.isOpen === true
    },
    destroy() {
      element.removeEventListener('mousedown', onMouseDown, true)
      element.removeEventListener('click', onClick, true)
      element.removeEventListener('keydown', onKeyDown, true)
      if (activeByDocument.get(doc) === controller) activeByDocument.delete(doc)
      popover?.destroy()
      popover = undefined
      controllers.delete(element)
      element.classList.remove('bio-listbox-enhanced')
      element.removeAttribute('aria-controls')
      element.removeAttribute('aria-haspopup')
      element.removeAttribute('aria-expanded')
      disposeStyles?.()
    },
  }

  controller = { element, handle, close }
  controllers.set(element, controller)
  element.classList.add('bio-listbox-enhanced')
  element.setAttribute('aria-haspopup', 'listbox')
  element.setAttribute('aria-expanded', 'false')
  element.addEventListener('mousedown', onMouseDown, true)
  element.addEventListener('click', onClick, true)
  element.addEventListener('keydown', onKeyDown, true)
  return handle
}

/**
 * 把文档里现有的及以后新增的单选 `<select>` 全部增强为 ListboxSelect。
 *
 * 使用 MutationObserver 而不是逐调用点迁移：插件大量直接 `createElement('select')`，
 * 逐处改既容易漏，也会让第三方客户端插件永远跟不上。观察器只做"发现新 select"，
 * 不改 selector 的 DOM 结构；多选、`size>1` 与 `data-native-select` 明确跳过。
 */
export function installListboxSelects(doc?: Document): () => void {
  const target = doc ?? (globalThis as { document?: Document }).document
  if (
    target === undefined ||
    typeof target.querySelectorAll !== 'function'
  ) {
    // Node DOM 替身 / SSR：没有可遍历文档时保持原样，不替调用方伪造行为。
    return () => {}
  }
  const managed = new Set<ListboxSelectHandle>()
  const scan = (root: ParentNode): void => {
    const candidates: HTMLSelectElement[] = []
    if (String((root as unknown as { tagName?: string }).tagName ?? '').toUpperCase() === 'SELECT') {
      candidates.push(root as unknown as HTMLSelectElement)
    }
    if (typeof root.querySelectorAll === 'function') {
      for (const node of Array.from(root.querySelectorAll('select'))) {
        candidates.push(node as HTMLSelectElement)
      }
    }
    for (const select of candidates) {
      if (controllers.has(select) || !canEnhance(select)) continue
      try {
        managed.add(ListboxSelect(select, { doc: target }))
      } catch {
        // 增强失败不能让整个外壳/面板装配失败；该 select 继续按原生控件工作。
      }
    }
  }
  scan(target)

  const Observer =
    (target.defaultView as (Window & typeof globalThis) | null)?.MutationObserver ??
    (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver
  let observer: MutationObserver | undefined
  if (
    Observer !== undefined &&
    target.documentElement !== null &&
    target.documentElement !== undefined
  ) {
    observer = new Observer((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (node.nodeType !== 1) continue
          if (typeof (node as unknown as ParentNode).querySelectorAll !== 'function') continue
          scan(node as unknown as ParentNode)
        }
        // 动态对话框关闭会把 select 整棵移除；只增不删会让每个弹出层一直
        // 挂在 body 上。回调在整批 DOM 变更结束后运行，所以先判断
        // isConnected，避免把"节点被移动后重新插入"的 select 误销毁。
        for (const node of Array.from(record.removedNodes)) {
          if (node.nodeType !== 1) continue
          const removed: HTMLSelectElement[] = []
          if (
            String((node as unknown as { tagName?: string }).tagName ?? '').toUpperCase() ===
            'SELECT'
          ) {
            removed.push(node as unknown as HTMLSelectElement)
          }
          if (typeof (node as unknown as ParentNode).querySelectorAll === 'function') {
            for (const candidate of Array.from(
              (node as unknown as ParentNode).querySelectorAll('select'),
            )) {
              removed.push(candidate as HTMLSelectElement)
            }
          }
          for (const select of removed) {
            if ((select as unknown as { isConnected?: boolean }).isConnected !== false) continue
            const controller = controllers.get(select)
            if (controller === undefined || !managed.has(controller.handle)) continue
            managed.delete(controller.handle)
            controller.handle.destroy()
          }
        }
      }
    })
    observer.observe(target.documentElement, { childList: true, subtree: true })
  }

  return () => {
    observer?.disconnect()
    for (const handle of managed) handle.destroy()
    managed.clear()
  }
}
