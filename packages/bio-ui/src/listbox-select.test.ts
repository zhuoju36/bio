/**
 * ListboxSelect：原生 `<select>` 的自绘弹出层增强。
 *
 * 断言重点是行为契约而不是像素：原生值/事件仍是权威、键盘能完成打开/移动/
 * 选择/关闭、焦点能归还、多选不硬套 listbox、卸载后确实退回原生事件。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LISTBOX_SELECT_STYLES,
  ListboxSelect,
  installListboxSelects,
} from './listbox-select.ts'
import { closeAllDialogs, configureDialogs, listDialogs, openDialog } from './dialog.ts'
import { createMemoryLayoutStore } from './layout.ts'
import { createPopover, hasOpenPopover } from './popover.ts'
import { createShell } from './shell.ts'
import { StubDocument, StubElement, allElements, byClass, byClassOne } from './test-dom.ts'
import type { Listener, StubEvent } from './test-dom.ts'

function asDoc(doc: StubDocument): Document {
  return doc as unknown as Document
}

function makeSelect(
  doc: StubDocument,
  options: Array<{ value: string; label: string; disabled?: boolean }>,
  selected = '',
): StubElement {
  const select = doc.createElement('select')
  for (const option of options) {
    const node = doc.createElement('option')
    node.value = option.value
    node.textContent = option.label
    node.disabled = option.disabled === true
    select.append(node)
  }
  select.value = selected
  doc.body.append(select)
  return select
}

class QueryDocument extends StubDocument {
  readonly documentElement = this.body

  querySelectorAll(selector: string): StubElement[] {
    if (selector !== 'select') return []
    return allElements(this.body).filter((element) => element.tagName === 'SELECT')
  }
}

test('ListboxSelect：点击打开自绘 listbox，选择后回写原生 value 并派发 input/change', () => {
  const doc = new StubDocument()
  const select = makeSelect(
    doc,
    [
      { value: 'a', label: '甲' },
      { value: 'b', label: '乙' },
      { value: 'c', label: '丙' },
    ],
    'b',
  )
  select.setAttribute('aria-label', '工况类型')
  const handle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })
  assert.equal(select.classList.contains('bio-listbox-enhanced'), true)
  const events: string[] = []
  select.addEventListener('input', () => events.push('input'))
  select.addEventListener('change', () => events.push('change'))

  const down = select.dispatch('mousedown', { button: 0 })
  assert.equal(down.defaultPrevented, true, '必须阻止系统原生弹层')
  const panel = byClassOne(doc.body, 'bio-ui-listbox')
  assert.ok(panel !== undefined, '应创建自绘弹出层')
  assert.equal(panel.hidden, false)
  assert.equal(panel.getAttribute('role'), 'listbox')
  assert.equal(panel.getAttribute('aria-label'), '工况类型')
  assert.equal(select.getAttribute('aria-expanded'), 'true')
  assert.equal(select.getAttribute('aria-haspopup'), 'listbox')
  assert.equal(doc.activeElement, byClass(doc.body, 'bio-ui-listbox-item')[1])

  const items = byClass(doc.body, 'bio-ui-listbox-item')
  assert.deepEqual(
    items.map((item) => item.textContent),
    ['甲', '乙', '丙'],
  )
  assert.deepEqual(
    items.map((item) => item.getAttribute('aria-selected')),
    ['false', 'true', 'false'],
  )

  items[2]!.dispatch('click')
  assert.equal(select.value, 'c')
  assert.deepEqual(events, ['input', 'change'])
  assert.equal(panel.hidden, true)
  assert.equal(select.getAttribute('aria-expanded'), 'false')
  assert.equal(doc.activeElement, select, '关闭后焦点回到 select')
  assert.equal(handle.isOpen, false)
  handle.destroy()
  assert.equal(select.classList.contains('bio-listbox-enhanced'), false)
})

test('ListboxSelect：键盘打开、方向键移动、Enter 选择、Esc/Tab 关闭并归还焦点', () => {
  const doc = new StubDocument()
  const select = makeSelect(
    doc,
    [
      { value: 'a', label: '甲' },
      { value: 'b', label: '乙' },
      { value: 'c', label: '丙' },
    ],
    'a',
  )
  const handle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })

  const open = select.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(open.defaultPrevented, true)
  let items = byClass(doc.body, 'bio-ui-listbox-item')
  assert.equal(doc.activeElement, items[1], '向下打开时从当前项移到下一项')

  items[1]!.dispatch('keydown', { key: 'End' })
  assert.equal(doc.activeElement, items[2], 'End 到最后一个可用项')
  items[2]!.dispatch('keydown', { key: 'Home' })
  assert.equal(doc.activeElement, items[0], 'Home 到第一个可用项')

  items[0]!.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(doc.activeElement, items[1])
  items[1]!.dispatch('keydown', { key: 'Enter' })
  assert.equal(select.value, 'b')
  assert.equal(byClassOne(doc.body, 'bio-ui-listbox')?.hidden, true)
  assert.equal(doc.activeElement, select)

  select.dispatch('keydown', { key: 'Enter' })
  items = byClass(doc.body, 'bio-ui-listbox-item')
  assert.equal(doc.activeElement, items[1], '重新打开时聚焦当前选中项')
  items[1]!.dispatch('keydown', { key: 'Escape' })
  assert.equal(byClassOne(doc.body, 'bio-ui-listbox')?.hidden, true)
  assert.equal(doc.activeElement, select)

  select.dispatch('keydown', { key: 'ArrowDown' })
  items = byClass(doc.body, 'bio-ui-listbox-item')
  items[2]!.dispatch('keydown', { key: 'Tab' })
  assert.equal(byClassOne(doc.body, 'bio-ui-listbox')?.hidden, true)
  assert.equal(doc.activeElement, select)
  handle.destroy()
})

test('ListboxSelect：禁用项不可选、禁用 select 不接管、多选明确拒绝', () => {
  const doc = new StubDocument()
  const select = makeSelect(
    doc,
    [
      { value: 'a', label: '甲' },
      { value: 'b', label: '乙', disabled: true },
      { value: 'c', label: '丙' },
    ],
    'a',
  )
  const handle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })
  select.dispatch('keydown', { key: 'ArrowDown' })
  const items = byClass(doc.body, 'bio-ui-listbox-item')
  assert.equal(doc.activeElement, items[2], '方向键跳过禁用项')
  assert.equal(items[1]?.disabled, true)
  handle.destroy()

  const disabledDoc = new StubDocument()
  const disabled = makeSelect(disabledDoc, [{ value: 'a', label: '甲' }], 'a')
  disabled.disabled = true
  const disabledHandle = ListboxSelect(disabled as unknown as HTMLSelectElement, {
    doc: asDoc(disabledDoc),
  })
  const event = disabled.dispatch('mousedown', { button: 0 })
  assert.equal(event.defaultPrevented, false)
  assert.equal(byClassOne(disabledDoc.body, 'bio-ui-listbox'), undefined)
  disabledHandle.destroy()

  const multipleDoc = new StubDocument()
  const multiple = multipleDoc.createElement('select')
  multiple.setAttribute('size', '3')
  assert.throws(
    () => ListboxSelect(multiple as unknown as HTMLSelectElement, { doc: asDoc(multipleDoc) }),
    /multiple|size/,
  )
})

test('ListboxSelect：全局安装会增强现有单选，跳过 opt-out，卸载后恢复原生事件', () => {
  const doc = new QueryDocument()
  const select = makeSelect(doc, [{ value: 'a', label: '甲' }], 'a')
  const nativeOnly = doc.createElement('select')
  nativeOnly.setAttribute('data-native-select', '')
  nativeOnly.append(doc.createElement('option'))
  doc.body.append(nativeOnly)

  const dispose = installListboxSelects(asDoc(doc))
  const event = select.dispatch('mousedown', { button: 0 })
  assert.equal(event.defaultPrevented, true)
  assert.ok(byClassOne(doc.body, 'bio-ui-listbox') !== undefined)
  assert.equal(nativeOnly.dispatch('mousedown', { button: 0 }).defaultPrevented, false)

  dispose()
  const afterDispose = select.dispatch('mousedown', { button: 0 })
  assert.equal(afterDispose.defaultPrevented, false)
  assert.equal(byClassOne(doc.body, 'bio-ui-listbox'), undefined)
})

test('ListboxSelect：全局安装会清理被移除 select 的控制器和弹出层', () => {
  class FakeMutationObserver {
    static instances: FakeMutationObserver[] = []
    readonly callback: (
      records: Array<{ addedNodes: unknown[]; removedNodes: unknown[] }>,
    ) => void
    disconnected = false
    observed = false

    constructor(
      callback: (records: Array<{ addedNodes: unknown[]; removedNodes: unknown[] }>) => void,
    ) {
      this.callback = callback
      FakeMutationObserver.instances.push(this)
    }

    observe(): void {
      this.observed = true
    }

    disconnect(): void {
      this.disconnected = true
    }

    emit(records: Array<{ addedNodes: unknown[]; removedNodes: unknown[] }>): void {
      this.callback(records)
    }
  }

  const globals = globalThis as unknown as { MutationObserver?: typeof MutationObserver }
  const previous = globals.MutationObserver
  globals.MutationObserver = FakeMutationObserver as unknown as typeof MutationObserver
  try {
    const doc = new QueryDocument()
    const select = makeSelect(doc, [{ value: 'a', label: '甲' }], 'a')
    const dispose = installListboxSelects(asDoc(doc))
    assert.equal(FakeMutationObserver.instances.length, 1)
    select.dispatch('mousedown', { button: 0 })
    assert.ok(byClassOne(doc.body, 'bio-ui-listbox') !== undefined)

    // 模拟动态对话框关闭：节点已离开文档，观察器在整批 DOM 变更结束后回调。
    select.remove()
    ;(select as unknown as { isConnected: boolean }).isConnected = false
    FakeMutationObserver.instances[0]!.emit([{ addedNodes: [], removedNodes: [select] }])
    assert.equal(byClassOne(doc.body, 'bio-ui-listbox'), undefined)
    assert.equal(FakeMutationObserver.instances[0]!.disconnected, false)
    dispose()
    assert.equal(FakeMutationObserver.instances[0]!.disconnected, true)
  } finally {
    if (previous === undefined) delete globals.MutationObserver
    else globals.MutationObserver = previous
  }
})

test('ListboxSelect：样式复用 Ribbon 菜单的 token 观感', () => {
  assert.match(
    LISTBOX_SELECT_STYLES,
    /\.bio-listbox-enhanced \{[^}]*padding-right: 22px !important;/,
  )
  assert.match(
    LISTBOX_SELECT_STYLES,
    /\.bio-listbox-enhanced \{[^}]*right 13px center,\s*right 8px center !important;/,
  )
  assert.match(
    LISTBOX_SELECT_STYLES,
    /\.bio-ui-popover\.bio-ui-listbox \{[^}]*min-width: var\(--bio-listbox-min-width, 120px\);/,
  )
  assert.match(
    LISTBOX_SELECT_STYLES,
    /\.bio-ui-listbox-item:focus:not\(:disabled\)[\s\S]*?background: var\(--bio-sel\);/,
  )
  assert.match(
    LISTBOX_SELECT_STYLES,
    /\.bio-ui-listbox-item\[aria-selected='true'\] \{[^}]*color: var\(--bio-accent\);/,
  )
})

/**
 * 模拟真实浏览器捕获 → 目标 → 冒泡三阶段事件传播的文档替身，
 * 用于验证 Dialog（document 捕获）、ListboxSelect（目标元素）与
 * Shell 设置抽屉 / Popover（document 冒泡）之间的 Esc 层级优先级。
 */
class PhaseAwareDocument extends StubDocument {
  private readonly captureListeners = new Map<string, Listener[]>()
  private readonly bubbleListeners = new Map<string, Listener[]>()

  override addEventListener(
    type: string,
    handler: Listener,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    const map = capture ? this.captureListeners : this.bubbleListeners
    const list = map.get(type) ?? []
    list.push(handler)
    map.set(type, list)
  }

  override removeEventListener(
    type: string,
    handler: Listener,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    const map = capture ? this.captureListeners : this.bubbleListeners
    map.set(
      type,
      (map.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  /** 按真实浏览器顺序派发按键事件：doc(capture) → target → doc(bubble)。 */
  dispatchKey(key: string, target: StubElement | null = null): StubEvent {
    let propagationStopped = false
    let immediateStopped = false
    const event: StubEvent = {
      type: 'keydown',
      key,
      target: target ?? this.body,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
      },
      stopPropagation: () => {
        propagationStopped = true
      },
      stopImmediatePropagation: () => {
        propagationStopped = true
        immediateStopped = true
      },
    }

    for (const handler of [...(this.captureListeners.get('keydown') ?? [])]) {
      if (immediateStopped) break
      handler(event)
    }
    if (propagationStopped) return event

    if (target !== null) {
      const targetListeners = (
        target as unknown as { listeners: Map<string, Listener[]> }
      ).listeners
      for (const handler of [...(targetListeners.get('keydown') ?? [])]) {
        if (immediateStopped) break
        handler(event)
      }
      if (propagationStopped) return event
    }

    for (const handler of [...(this.bubbleListeners.get('keydown') ?? [])]) {
      if (immediateStopped) break
      handler(event)
    }
    return event
  }
}

test('B3-H15：hasOpenPopover 按文档追踪打开/关闭/销毁，忽略 closeOnEscape:false 的浮层', () => {
  const docA = new PhaseAwareDocument()
  const docB = new PhaseAwareDocument()
  const anchorA = docA.createElement('button')
  docA.body.append(anchorA)
  const popoverA = createPopover({
    doc: asDoc(docA),
    anchor: anchorA as unknown as HTMLElement,
  })
  const passivePopover = createPopover({
    doc: asDoc(docA),
    anchor: anchorA as unknown as HTMLElement,
    closeOnEscape: false,
  })
  docA.body.append(popoverA.panel as unknown as StubElement)
  docA.body.append(passivePopover.panel as unknown as StubElement)

  try {
    assert.equal(hasOpenPopover(asDoc(docA)), false)
    assert.equal(hasOpenPopover(asDoc(docB)), false)

    passivePopover.open()
    assert.equal(hasOpenPopover(asDoc(docA)), false, 'closeOnEscape:false 的浮层不应拦住外层 Esc')

    popoverA.open()
    assert.equal(hasOpenPopover(asDoc(docA)), true)
    assert.equal(hasOpenPopover(), true)
    assert.equal(hasOpenPopover(asDoc(docB)), false)

    popoverA.close()
    assert.equal(hasOpenPopover(asDoc(docA)), false)

    popoverA.open()
    assert.equal(hasOpenPopover(asDoc(docA)), true)
    popoverA.destroy()
    assert.equal(hasOpenPopover(asDoc(docA)), false, 'destroy 必须清理打开登记')
  } finally {
    popoverA.destroy()
    passivePopover.destroy()
  }
})

test('B3-H15：对话框内打开 ListboxSelect 时，第 1 次 Esc 只关下拉不关对话框，第 2 次 Esc 关对话框', () => {
  const doc = new PhaseAwareDocument()
  const container = doc.createElement('div')
  doc.body.append(container)
  configureDialogs({
    doc: asDoc(doc),
    container: container as unknown as HTMLElement,
  })
  let selectHandle: ReturnType<typeof ListboxSelect> | undefined
  try {
    const dialog = openDialog({ id: 'b3-h15-select-dialog', title: '材料参数' })
    const select = makeSelect(
      doc,
      [
        { value: 'c30', label: 'C30' },
        { value: 'c40', label: 'C40' },
      ],
      'c30',
    )
    ;(dialog.body as unknown as StubElement).append(select)
    selectHandle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })

    // 通过键盘打开下拉（焦点在第一个 option 上）
    select.dispatch('keydown', { key: 'Enter' })
    assert.equal(selectHandle.isOpen, true)
    const activeItem = doc.activeElement
    assert.ok(activeItem !== null && activeItem.classList.contains('bio-ui-listbox-item'))

    // 第 1 次 Esc：只关下拉、焦点归还 select，对话框保持打开
    doc.dispatchKey('Escape', activeItem)
    assert.equal(selectHandle.isOpen, false, '第 1 次 Esc 必须关闭下拉')
    assert.deepEqual([...listDialogs()], ['b3-h15-select-dialog'], '对话框必须保持打开')
    assert.equal(doc.activeElement, select, '焦点应回到 select')

    // 再次打开并在 select 自身上按 Esc（例如空列表或焦点留在 select）：也必须 stopPropagation 且只关下拉
    selectHandle.open()
    assert.equal(selectHandle.isOpen, true)
    let selectEscStopped = false
    const selectEvent = select.dispatch('keydown', {
      key: 'Escape',
      stopPropagation: () => {
        selectEscStopped = true
      },
    })
    assert.equal(selectEvent.defaultPrevented, true)
    assert.equal(selectEscStopped, true, 'select 自身 Esc 处理必须 stopPropagation')
    assert.equal(selectHandle.isOpen, false)
    assert.deepEqual([...listDialogs()], ['b3-h15-select-dialog'])

    // 第 2 次 Esc（下拉已关）：关闭对话框
    doc.dispatchKey('Escape', select)
    assert.deepEqual([...listDialogs()], [], '第 2 次 Esc 应关闭对话框')
  } finally {
    selectHandle?.destroy()
    closeAllDialogs()
  }
})

test('B3-H15：closeOnEscape:false 对话框内打开 ListboxSelect 时，Esc 仍可关闭下拉（不被吞掉锁死）', () => {
  const doc = new PhaseAwareDocument()
  const container = doc.createElement('div')
  doc.body.append(container)
  configureDialogs({
    doc: asDoc(doc),
    container: container as unknown as HTMLElement,
  })
  let selectHandle: ReturnType<typeof ListboxSelect> | undefined
  try {
    const dialog = openDialog({
      id: 'b3-h15-no-esc-dialog',
      title: '求解进度',
      closeOnEscape: false,
    })
    const select = makeSelect(
      doc,
      [
        { value: 'info', label: '常规' },
        { value: 'debug', label: '详细' },
      ],
      'info',
    )
    ;(dialog.body as unknown as StubElement).append(select)
    selectHandle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })

    select.dispatch('mousedown', { button: 0 })
    assert.equal(selectHandle.isOpen, true)

    // 即使在 document 层触发 Esc，对话框也必须避让，不能用 swallowEsc 锁死下拉
    doc.dispatchKey('Escape', doc.activeElement)
    assert.equal(selectHandle.isOpen, false, 'closeOnEscape:false 对话框里的下拉必须能被 Esc 关闭')
    assert.deepEqual([...listDialogs()], ['b3-h15-no-esc-dialog'], '对话框自身保持打开')

    // 下拉关闭后再按 Esc：对话框仍不关闭
    doc.dispatchKey('Escape', select)
    assert.deepEqual([...listDialogs()], ['b3-h15-no-esc-dialog'])
  } finally {
    selectHandle?.destroy()
    closeAllDialogs()
  }
})

test('B3-H15：对话框内打开 Popover（含嵌套）时，按层依次关闭浮层，最后才关对话框', () => {
  const doc = new PhaseAwareDocument()
  const container = doc.createElement('div')
  doc.body.append(container)
  configureDialogs({
    doc: asDoc(doc),
    container: container as unknown as HTMLElement,
  })
  let outerPopover: ReturnType<typeof createPopover> | undefined
  let innerPopover: ReturnType<typeof createPopover> | undefined
  try {
    const dialog = openDialog({ id: 'b3-h15-popover-dialog', title: '配色设置' })
    const anchor1 = doc.createElement('button')
    const anchor2 = doc.createElement('button')
    ;(dialog.body as unknown as StubElement).append(anchor1, anchor2)

    outerPopover = createPopover({
      doc: asDoc(doc),
      anchor: anchor1 as unknown as HTMLElement,
    })
    innerPopover = createPopover({
      doc: asDoc(doc),
      anchor: anchor2 as unknown as HTMLElement,
    })
    doc.body.append(outerPopover.panel as unknown as StubElement)
    doc.body.append(innerPopover.panel as unknown as StubElement)

    outerPopover.open()
    innerPopover.open()

    // 第 1 次 Esc：只关最内层 Popover
    doc.dispatchKey('Escape')
    assert.equal(innerPopover.isOpen, false)
    assert.equal(outerPopover.isOpen, true)
    assert.deepEqual([...listDialogs()], ['b3-h15-popover-dialog'])

    // 第 2 次 Esc：只关外层 Popover
    doc.dispatchKey('Escape')
    assert.equal(outerPopover.isOpen, false)
    assert.deepEqual([...listDialogs()], ['b3-h15-popover-dialog'])

    // 第 3 次 Esc：关闭对话框
    doc.dispatchKey('Escape')
    assert.deepEqual([...listDialogs()], [])
  } finally {
    innerPopover?.destroy()
    outerPopover?.destroy()
    closeAllDialogs()
  }
})

test('B3-H15：设置抽屉内打开 Popover 或 ListboxSelect 时，第 1 次 Esc 只关浮层不关抽屉，第 2 次才关抽屉', () => {
  const doc = new PhaseAwareDocument()
  const globals = globalThis as unknown as { document?: Document }
  const previousDoc = globals.document
  globals.document = asDoc(doc)
  const root = doc.createElement('div')
  doc.body.append(root)
  const shell = createShell({
    root: root as unknown as HTMLElement,
    layoutStore: createMemoryLayoutStore(),
  })
  let popover: ReturnType<typeof createPopover> | undefined
  let selectHandle: ReturnType<typeof ListboxSelect> | undefined
  try {
    shell.openSettings()
    const settingsDrawer = byClassOne(root, 'bio-settings')
    assert.ok(settingsDrawer !== undefined)
    assert.equal(settingsDrawer.classList.contains('is-open'), true)

    // 场景 1：Popover 在设置抽屉里打开（shell 的 keydown 监听先于 popover 注册）
    const anchor = doc.createElement('button')
    settingsDrawer.append(anchor)
    popover = createPopover({
      doc: asDoc(doc),
      anchor: anchor as unknown as HTMLElement,
    })
    doc.body.append(popover.panel as unknown as StubElement)
    popover.open()

    doc.dispatchKey('Escape')
    assert.equal(popover.isOpen, false, '第 1 次 Esc 应关闭 Popover')
    assert.equal(settingsDrawer.classList.contains('is-open'), true, '设置抽屉必须保持打开')

    // 场景 2：ListboxSelect 在设置抽屉里打开
    const select = makeSelect(
      doc,
      [
        { value: 'zh-CN', label: '简体中文' },
        { value: 'en-US', label: 'English' },
      ],
      'zh-CN',
    )
    settingsDrawer.append(select)
    selectHandle = ListboxSelect(select as unknown as HTMLSelectElement, { doc: asDoc(doc) })
    selectHandle.open()
    assert.equal(selectHandle.isOpen, true)

    // 即使焦点不在 option 上（直接落到 document），也只关下拉、不关设置抽屉
    doc.dispatchKey('Escape')
    assert.equal(selectHandle.isOpen, false, '第 1 次 Esc 应关闭 ListboxSelect')
    assert.equal(settingsDrawer.classList.contains('is-open'), true, '设置抽屉必须保持打开')

    // 浮层全部关闭后再按 Esc：关闭设置抽屉
    doc.dispatchKey('Escape')
    assert.equal(settingsDrawer.classList.contains('is-open'), false, '第 2 次 Esc 应关闭设置抽屉')
  } finally {
    selectHandle?.destroy()
    popover?.destroy()
    shell.destroy()
    closeAllDialogs()
    if (previousDoc === undefined) delete globals.document
    else globals.document = previousDoc
  }
})
