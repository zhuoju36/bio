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
import { StubDocument, StubElement, allElements, byClass, byClassOne } from './test-dom.ts'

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
