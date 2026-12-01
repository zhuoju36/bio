/**
 * P318 新增/统一基础件的单测：NumberInput、SearchBox、ColorSwatch、
 * ColorPalette、EmptyState、Popover、Tooltip、Menu。
 *
 * 断言重点与既有原语测试一致：
 *  1. **DOM/aria**：角色、可读名称、状态属性（`aria-invalid`/`aria-checked`/
 *     `aria-disabled`/`aria-describedby`）；
 *  2. **事件**：输入/点击/提交回调只在应该触发时触发；
 *  3. **键盘**：↑/↓、Enter、Esc、Home/End 的方向与边界；
 *  4. **更新/清理**：`update()` 不换根节点，`destroy()` 解绑监听并移除节点。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ColorPalette, ColorSwatch } from './color-swatch.ts'
import { EmptyState } from './empty-state.ts'
import { createMenu } from './menu.ts'
import type { MenuItem } from './menu.ts'
import { createPopover, placeFloating } from './popover.ts'
import { NumberInput, SearchBox } from './primitives.ts'
import { attachTooltip } from './tooltip.ts'
import { StubDocument, StubElement, byClass, byClassOne, stub } from './test-dom.ts'

function makeDoc(): StubDocument {
  return new StubDocument()
}

function asDoc(doc: StubDocument): Document {
  return doc as unknown as Document
}

/* ── NumberInput ─────────────────────────────────────────── */

test('NumberInput：结构/单位后缀/步进按钮/初始格式化', () => {
  const doc = makeDoc()
  const handle = NumberInput(
    { value: 12.5, precision: 2, unit: 'm', min: 0, max: 20, ariaLabel: '跨度' },
    { doc: asDoc(doc) },
  )
  const root = stub(handle.element)
  assert.equal(root.classList.contains('bio-ui-number'), true)
  assert.equal(stub(handle.input).type, 'number')
  assert.equal(stub(handle.input).value, '12.50')
  assert.equal(stub(handle.input).getAttribute('aria-label'), '跨度')
  assert.equal(stub(handle.unit).textContent, 'm')
  assert.equal(stub(handle.unit).hidden, false)

  const steps = byClass(root, 'bio-ui-number-step')
  assert.deepEqual(
    steps.map((button) => button.getAttribute('aria-label')),
    ['减少', '增加'],
  )
  assert.equal(stub(handle.error).hidden, true)
  handle.destroy()
  assert.equal(root.parentNode, null)
})

test('NumberInput：非法文本/低于下限就地标红，不静默变 0', () => {
  const doc = makeDoc()
  const inputs: Array<number | null> = []
  const handle = NumberInput(
    { value: 1, min: 0, max: 10, onInput: (value) => inputs.push(value) },
    { doc: asDoc(doc) },
  )
  const root = stub(handle.element)
  const input = stub(handle.input)

  input.value = 'abc'
  input.dispatch('input')
  assert.equal(root.classList.contains('is-invalid'), true)
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(stub(handle.error).hidden, false)
  assert.equal(stub(handle.error).textContent, '请输入数字')
  assert.equal(input.getAttribute('aria-describedby'), stub(handle.error).id)
  assert.deepEqual(inputs, [null], '非法输入交给业务的是 null，不是 0')

  input.value = '-1'
  input.dispatch('input')
  assert.equal(stub(handle.error).textContent, '不能小于 0')
  assert.equal(handle.value, -1, '解析出的数值仍可读（业务可以显示原值）')

  input.value = '11'
  input.dispatch('input')
  assert.equal(stub(handle.error).textContent, '不能大于 10')

  input.value = '2'
  input.dispatch('input')
  assert.equal(root.classList.contains('is-invalid'), false)
  assert.equal(stub(handle.error).hidden, true)
  assert.equal(handle.value, 2)
})

test('NumberInput：↑/↓ 按 step 步进并夹在 min/max，回调只触发一次', () => {
  const doc = makeDoc()
  const calls: Array<[string, number | null]> = []
  const commits: Array<number | null> = []
  const handle = NumberInput(
    {
      value: 1,
      min: 0,
      max: 2,
      step: 0.5,
      onInput: (value) => calls.push(['input', value]),
      onChange: (value) => calls.push(['change', value]),
      onCommit: (value) => commits.push(value),
    },
    { doc: asDoc(doc) },
  )
  const input = stub(handle.input)

  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, '1.5')
  input.dispatch('keydown', { key: 'ArrowUp' })
  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, '2', '超过 max 夹到 2')
  assert.deepEqual(calls, [
    ['input', 1.5],
    ['change', 1.5],
    ['input', 2],
    ['change', 2],
  ])
  assert.deepEqual(commits, [1.5, 2])

  // 到达上限后「+」按钮禁用；「−」仍可用。
  const [down, up] = byClass(stub(handle.element), 'bio-ui-number-step')
  assert.equal(up!.disabled, true)
  down!.dispatch('click')
  assert.equal(input.value, '1.5')
  assert.equal(up!.disabled, false)
})

test('NumberInput：Enter 只在通过校验时提交；失焦按精度格式化；Esc 回到上次提交值', () => {
  const doc = makeDoc()
  const commits: Array<number | null> = []
  const handle = NumberInput(
    { value: 1, min: 0, precision: 2, onCommit: (value) => commits.push(value) },
    { doc: asDoc(doc) },
  )
  const input = stub(handle.input)

  input.value = '1.2345'
  input.dispatch('keydown', { key: 'Enter' })
  assert.equal(input.value, '1.23', 'Enter 提交时按 precision 格式化')
  assert.deepEqual(commits, [1.23])

  input.value = ''
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(commits, [1.23, null], '空值是合法提交（可选字段清空），业务自己决定是否必填')

  input.value = '9'
  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(input.value, '', 'Esc 回到上一次提交值（上一次是空）')

  input.value = '2.5'
  input.dispatch('blur')
  assert.equal(input.value, '2.50', '失焦也格式化')
  assert.deepEqual(commits, [1.23, null, 2.5])
})

test('NumberInput：外部 setError/validate/update 与禁用态', () => {
  const doc = makeDoc()
  const handle = NumberInput({ value: 1, step: 1, unit: 'm' }, { doc: asDoc(doc) })
  const root = stub(handle.element)
  const input = stub(handle.input)

  handle.setError('服务端拒绝')
  assert.equal(root.classList.contains('is-invalid'), true)
  assert.equal(stub(handle.error).textContent, '服务端拒绝')
  assert.equal(handle.message, '服务端拒绝')
  assert.equal(handle.validate(), false, '外部错误未清时 validate 为 false')
  handle.setError(null)
  assert.equal(handle.validate(), true)

  handle.update({ disabled: true, unit: null, min: 0 })
  assert.equal(input.disabled, true)
  assert.equal(stub(handle.unit).hidden, true)
  assert.equal(byClass(root, 'bio-ui-number-step')[0]!.disabled, true, '禁用时步进按钮也不可用')

  handle.update({ value: 3.5, unit: '%', precision: 0 })
  assert.equal(input.value, '4', 'precision 0 四舍五入')
  assert.equal(stub(handle.unit).textContent, '%')

  handle.update({ stepper: false })
  assert.equal(byClassOne(root, 'bio-ui-number-steppers')?.hidden, true)
  handle.destroy()

  const second = NumberInput({ value: 1, stepper: false }, { doc: asDoc(doc) })
  assert.equal(
    byClassOne(stub(second.element), 'bio-ui-number-steppers'),
    undefined,
    'stepper:false 时不渲染步进按钮（不是渲染后藏起来）',
  )
})

/* ── SearchBox ───────────────────────────────────────────── */

test('SearchBox：结构/清空按钮显隐/输入回调', () => {
  const doc = makeDoc()
  const typed: string[] = []
  const cleared: number[] = []
  const handle = SearchBox(
    { value: '', ariaLabel: '搜索对象', onInput: (value) => typed.push(value), onClear: () => cleared.push(1) },
    { doc: asDoc(doc) },
  )
  const root = stub(handle.element)
  const input = stub(handle.input)
  const clear = stub(handle.clearButton)

  assert.equal(input.type, 'search')
  assert.equal(input.getAttribute('aria-label'), '搜索对象')
  assert.equal(clear.hidden, true)
  assert.equal(clear.getAttribute('aria-label'), '清空搜索')

  input.value = '梁'
  input.dispatch('input')
  assert.equal(clear.hidden, false)
  assert.equal(root.classList.contains('has-value'), true)
  assert.deepEqual(typed, ['梁'])

  clear.dispatch('click')
  assert.equal(input.value, '')
  assert.equal(clear.hidden, true)
  assert.deepEqual(typed, ['梁', ''])
  assert.deepEqual(cleared, [1])
  assert.equal(doc.activeElement, input, '清空后焦点回到搜索框')
})

test('SearchBox：Enter 搜索、Esc 清空、update 同步禁用与占位', () => {
  const doc = makeDoc()
  const searched: string[] = []
  const handle = SearchBox(
    { value: '柱', onSearch: (value) => searched.push(value) },
    { doc: asDoc(doc) },
  )
  const input = stub(handle.input)
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(searched, ['柱'])

  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(input.value, '')

  handle.update({ placeholder: '搜索 id / 名称', disabled: true })
  assert.equal(
    (input as unknown as { placeholder: string }).placeholder,
    '搜索 id / 名称',
  )
  assert.equal(input.disabled, true)
  assert.equal(stub(handle.clearButton).disabled, true)

  handle.setValue('墙')
  assert.equal(handle.value, '墙')
  assert.equal(stub(handle.clearButton).hidden, false)
  handle.destroy()
  assert.equal(stub(handle.element).parentNode, null)
})

/* ── ColorSwatch / ColorPalette ──────────────────────────── */

test('ColorSwatch：业务色走 CSS 变量，未设色为 is-none，语义色走 token 类', () => {
  const doc = makeDoc()
  const swatch = ColorSwatch({ color: '#4cc2ff', label: '南组颜色' }, { doc: asDoc(doc) })
  const root = stub(swatch.element)
  assert.equal(root.tagName, 'SPAN')
  assert.equal(root.getAttribute('role'), 'img')
  assert.equal(root.getAttribute('aria-label'), '南组颜色')
  assert.equal(root.style.getPropertyValue('--bio-swatch-color'), '#4cc2ff')

  swatch.setColor(null)
  assert.equal(root.classList.contains('is-none'), true)
  assert.equal(root.style.getPropertyValue('--bio-swatch-color'), '')

  swatch.update({ tone: 'warn', color: null, size: 'md', label: '警告色' })
  assert.equal(root.classList.contains('bio-ui-swatch--tone-warn'), true)
  assert.equal(root.classList.contains('bio-ui-swatch--md'), true)
  assert.equal(root.getAttribute('aria-label'), '警告色')
  swatch.destroy()
})

test('ColorSwatch：可交互时是按钮，点击/选中态/aria-pressed', () => {
  const doc = makeDoc()
  let clicks = 0
  const swatch = ColorSwatch(
    { color: '#00ff00', label: '绿色', interactive: true, onClick: () => (clicks += 1) },
    { doc: asDoc(doc) },
  )
  const root = stub(swatch.element)
  assert.equal(root.tagName, 'BUTTON')
  assert.equal(root.type, 'button')
  assert.equal(root.getAttribute('aria-pressed'), 'false')

  root.dispatch('click')
  assert.equal(clicks, 1)

  swatch.setSelected(true)
  assert.equal(root.getAttribute('aria-pressed'), 'true')
  assert.equal(root.classList.contains('is-selected'), true)
  swatch.update({ selected: false, title: '绿色（点击更换）' })
  assert.equal(root.getAttribute('aria-pressed'), 'false')
  assert.equal(root.title, '绿色（点击更换）')
})

test('ColorPalette：radiogroup / radio 语义、选中态与点击回调', () => {
  const doc = makeDoc()
  const picked: string[] = []
  const palette = ColorPalette(
    {
      colors: [
        { color: '#ff0000', label: '红' },
        { color: '#00ff00', label: '绿' },
      ],
      value: '#ff0000',
      noneLabel: '无颜色',
      ariaLabel: '编组颜色',
      onSelect: (color) => picked.push(color),
    },
    { doc: asDoc(doc) },
  )
  const root = stub(palette.element)
  assert.equal(root.getAttribute('role'), 'radiogroup')
  assert.equal(root.getAttribute('aria-label'), '编组颜色')

  const radios = byClass(root, 'bio-ui-swatch')
  assert.deepEqual(
    radios.map((radio) => radio.getAttribute('role')),
    ['radio', 'radio', 'radio'],
  )
  assert.deepEqual(
    radios.map((radio) => radio.getAttribute('aria-checked')),
    ['false', 'true', 'false'],
    '无颜色格 + 两个颜色，红为当前值',
  )

  radios[2]!.dispatch('click')
  assert.deepEqual(picked, ['#00ff00'])
  assert.equal(palette.value, '#00ff00')
  assert.equal(radios[2]!.getAttribute('aria-checked'), 'true')
  assert.equal(radios[1]!.getAttribute('aria-checked'), 'false')

  radios[0]!.dispatch('click')
  assert.deepEqual(picked, ['#00ff00', ''])
  assert.equal(radios[0]!.getAttribute('aria-checked'), 'true', '空色格选中')
})

test('ColorPalette：方向键/Home/End 移动焦点（tabindex 轮换）', () => {
  const doc = makeDoc()
  const palette = ColorPalette(
    {
      colors: [
        { color: '#ff0000', label: '红' },
        { color: '#00ff00', label: '绿' },
        { color: '#0000ff', label: '蓝' },
      ],
      ariaLabel: '颜色',
    },
    { doc: asDoc(doc) },
  )
  const root = stub(palette.element)
  const radios = byClass(root, 'bio-ui-swatch')
  assert.deepEqual(
    radios.map((radio) => radio.tabIndex),
    [0, -1, -1],
  )
  radios[0]!.focus()
  root.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(doc.activeElement, radios[1])
  assert.deepEqual(radios.map((radio) => radio.tabIndex), [-1, 0, -1])
  root.dispatch('keydown', { key: 'End' })
  assert.equal(doc.activeElement, radios[2])
  root.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(doc.activeElement, radios[0], '到尾部后回绕')
  root.dispatch('keydown', { key: 'Home' })
  assert.equal(doc.activeElement, radios[0])

  palette.update({ colors: [{ color: '#ffffff', label: '白' }] })
  assert.equal(byClass(root, 'bio-ui-swatch').length, 1)
  palette.destroy()
})

/* ── EmptyState ──────────────────────────────────────────── */

test('EmptyState：role=status / 图标 aria-hidden / 说明与操作区按内容显隐', () => {
  const doc = makeDoc()
  const action = doc.createElement('button')
  action.className = 'bio-ui-btn'
  action.textContent = '新建'

  const empty = EmptyState(
    {
      title: '还没有编组',
      description: '在模型树里选构件后点「新建编组」。',
      icon: '◌',
      actions: [action as unknown as HTMLElement],
    },
    { doc: asDoc(doc) },
  )
  const root = stub(empty.element)
  assert.equal(root.getAttribute('role'), 'status')
  assert.equal(byClassOne(root, 'bio-ui-empty-title')?.textContent, '还没有编组')
  assert.equal(
    byClassOne(root, 'bio-ui-empty-description')?.textContent,
    '在模型树里选构件后点「新建编组」。',
  )
  const icon = byClassOne(root, 'bio-ui-empty-icon')
  assert.equal(icon?.getAttribute('aria-hidden'), 'true')
  assert.equal(icon?.textContent, '◌')
  assert.equal(byClassOne(root, 'bio-ui-empty-actions')?.hidden, false)

  empty.update({ description: null, actions: [], compact: true })
  assert.equal(root.classList.contains('bio-ui-empty--compact'), true)
  assert.equal(byClassOne(root, 'bio-ui-empty-description')?.hidden, true)
  assert.equal(byClassOne(root, 'bio-ui-empty-actions')?.hidden, true)
})

/* ── Popover / Tooltip ───────────────────────────────────── */

test('placeFloating：默认下方左对齐、右对齐夹进视口、放不下翻到上方', () => {
  const anchor = { left: 100, top: 100, width: 40, height: 20 }
  const size = { width: 200, height: 100 }
  assert.deepEqual(placeFloating(anchor, size, 'bottom-start', 4, { width: 1000, height: 800 }), {
    left: 100,
    top: 124,
    placement: 'bottom-start',
  })
  assert.deepEqual(placeFloating(anchor, size, 'bottom-end', 4, { width: 1000, height: 800 }), {
    left: 8,
    top: 124,
    placement: 'bottom-end',
  })
  assert.deepEqual(
    placeFloating({ left: 700, top: 700, width: 40, height: 20 }, size, 'bottom-start', 4, {
      width: 1000,
      height: 800,
    }),
    { left: 700, top: 596, placement: 'top-start' },
    '下方放不下且上方放得下 → 翻到上方',
  )
})

test('Popover：打开/定位/焦点/Esc 关闭并归还焦点/外部点击关闭', () => {
  const doc = makeDoc()
  const anchor = doc.createElement('button')
  doc.body.append(anchor)
  const content = doc.createElement('button')
  content.textContent = '选项'
  let closed = 0

  const popover = createPopover({
    doc: asDoc(doc),
    anchor: anchor as unknown as HTMLElement,
    content: content as unknown as HTMLElement,
    ariaLabel: '浮层',
    anchorRect: () => ({ left: 100, top: 100, width: 40, height: 20 }),
    size: { width: 200, height: 100 },
    viewport: () => ({ width: 1000, height: 800 }),
    onClose: () => (closed += 1),
  })
  const panel = stub(popover.panel)
  assert.equal(popover.isOpen, false)
  assert.equal(panel.hidden, true)
  assert.equal(panel.getAttribute('role'), 'dialog')
  assert.equal(panel.getAttribute('aria-label'), '浮层')

  // 打开前调用方把面板挂到文档（机制层不替宿主决定挂载点）。
  doc.body.append(popover.panel as unknown as StubElement)
  popover.open()
  assert.equal(popover.isOpen, true)
  assert.equal(panel.hidden, false)
  assert.equal(panel.style.getPropertyValue('--bio-popover-left'), '100px')
  assert.equal(panel.style.getPropertyValue('--bio-popover-top'), '124px')
  assert.equal(doc.activeElement, stub(content), '打开时聚焦第一个可聚焦元素')

  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(popover.isOpen, false)
  assert.equal(closed, 1)
  assert.equal(doc.activeElement, stub(anchor), '关闭后焦点回到锚点')

  popover.open()
  doc.dispatch('mousedown', { target: stub(content) })
  assert.equal(popover.isOpen, true, '点面板内部不关闭')
  const outside = doc.createElement('div')
  doc.dispatch('mousedown', { target: outside })
  assert.equal(popover.isOpen, false, '点面板外部关闭')

  popover.toggle()
  assert.equal(popover.isOpen, true)
  popover.setContent(null)
  assert.equal(stub(popover.panel).childNodes.length, 0)
  popover.destroy()
  assert.equal(stub(popover.panel).parentNode, null)
})

test('Tooltip：hover 延迟出现、aria-describedby 关联、离开/Esc 关闭', () => {
  const doc = makeDoc()
  const anchor = doc.createElement('button')
  doc.body.append(anchor)
  const scheduled: Array<{ fn: () => void; ms: number }> = []
  const tooltip = attachTooltip(anchor as unknown as HTMLElement, {
    doc: asDoc(doc),
    label: '按 Esc 取消',
    delayMs: 120,
    anchorRect: () => ({ left: 10, top: 10, width: 20, height: 20 }),
    viewport: () => ({ width: 800, height: 600 }),
    timers: {
      setTimeout: (fn, ms) => {
        scheduled.push({ fn, ms })
        return scheduled.length
      },
      clearTimeout: () => {},
    },
  })

  assert.equal(tooltip.visible, false)
  stub(anchor).dispatch('mouseenter')
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0]!.ms, 120)
  scheduled[0]!.fn()
  assert.equal(tooltip.visible, true)
  assert.equal(stub(tooltip.element).hidden, false)
  assert.equal(stub(tooltip.element).getAttribute('role'), 'tooltip')
  assert.equal(stub(tooltip.element).textContent, '按 Esc 取消')
  assert.equal(stub(anchor).getAttribute('aria-describedby'), tooltip.id)

  stub(anchor).dispatch('mouseleave')
  assert.equal(tooltip.visible, false)
  assert.equal(stub(tooltip.element).hidden, true)
  assert.equal(stub(anchor).getAttribute('aria-describedby'), null)

  tooltip.show()
  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(tooltip.visible, false, 'Esc 关闭提示（不移走焦点）')

  tooltip.show()
  tooltip.destroy()
  assert.equal(stub(tooltip.element).parentNode, null)
  assert.equal(stub(anchor).getAttribute('aria-describedby'), null)
})

/* ── Menu ────────────────────────────────────────────────── */

function menuItems(onSelect: string[] = []): MenuItem[] {
  return [
    {
      id: 'cut',
      label: '剪切',
      shortcut: 'Ctrl+X',
      onSelect: () => onSelect.push('cut'),
    },
    { type: 'separator', label: '' },
    { type: 'header', label: '视图' },
    {
      id: 'grid',
      label: '显示网格',
      type: 'checkbox',
      checked: true,
      onSelect: () => onSelect.push('grid'),
    },
    {
      id: 'delete',
      label: '删除',
      danger: true,
      disabled: true,
      onSelect: () => onSelect.push('delete'),
    },
  ]
}

test('Menu：role=menu / menuitem / separator / header / aria-disabled', () => {
  const doc = makeDoc()
  const menu = createMenu({ doc: asDoc(doc), items: menuItems() })
  const panel = stub(menu.element)
  assert.equal(panel.getAttribute('role'), 'menu')
  assert.equal(panel.getAttribute('aria-label'), '菜单')

  const buttons = byClass(panel, 'bio-ui-menu-item')
  assert.deepEqual(
    buttons.map((button) => button.getAttribute('role')),
    ['menuitem', 'menuitemcheckbox', 'menuitem'],
  )
  const separator = byClassOne(panel, 'bio-ui-menu-separator')
  assert.equal(separator?.getAttribute('role'), 'separator')
  const header = byClassOne(panel, 'bio-ui-menu-header')
  assert.equal(header?.getAttribute('role'), 'presentation')
  assert.equal(header?.textContent, '视图')
  assert.equal(buttons[1]!.getAttribute('aria-checked'), 'true')
  assert.equal(buttons[1]!.classList.contains('is-danger'), false)
  assert.equal(buttons[2]!.getAttribute('aria-disabled'), 'true')
  assert.equal(buttons[2]!.disabled, true)
  assert.equal(byClassOne(panel, 'bio-ui-menu-shortcut')?.textContent, 'Ctrl+X')
  menu.destroy()
})

test('Menu：打开聚焦首项，↑/↓ 跳过禁用项，Home/End，Enter 选中并关闭', () => {
  const doc = makeDoc()
  const selected: string[] = []
  let closed = 0
  const menu = createMenu({
    doc: asDoc(doc),
    items: menuItems(selected),
    anchorRect: () => ({ left: 10, top: 10, width: 20, height: 20 }),
    size: { width: 160, height: 200 },
    viewport: () => ({ width: 800, height: 600 }),
    onClose: () => (closed += 1),
  })
  const panel = stub(menu.element)
  const buttons = byClass(panel, 'bio-ui-menu-item')

  menu.open()
  assert.equal(doc.activeElement, buttons[0], '打开聚焦第一个可用项（跳过禁用项）')

  panel.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(doc.activeElement, buttons[1], '↓ 跳过禁用项到下一项')
  panel.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(doc.activeElement, buttons[0], '到底回绕')
  panel.dispatch('keydown', { key: 'End' })
  assert.equal(doc.activeElement, buttons[1])
  panel.dispatch('keydown', { key: 'Home' })
  assert.equal(doc.activeElement, buttons[0])

  panel.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(selected, ['cut'])
  assert.equal(menu.isOpen, false, '选中后关闭')
  assert.equal(closed, 1)
})

test('Menu：点击项/禁用项不触发、Esc 关闭、空菜单给可读空态', () => {
  const doc = makeDoc()
  const selected: string[] = []
  const menu = createMenu({ doc: asDoc(doc), items: menuItems(selected) })
  const panel = stub(menu.element)
  const buttons = byClass(panel, 'bio-ui-menu-item')

  menu.open()
  buttons[1]!.dispatch('click')
  assert.deepEqual(selected, ['grid'])
  assert.equal(menu.isOpen, false)

  menu.open()
  buttons[2]!.dispatch('click')
  assert.deepEqual(selected, ['grid'], '禁用项点击不触发')
  doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(menu.isOpen, false)

  menu.setItems([])
  assert.equal(byClassOne(panel, 'bio-ui-menu-empty')?.textContent, '没有可用操作')
  menu.destroy()
  assert.equal(stub(menu.element).parentNode, null)
})

test('Menu：勾选项执行后翻转 aria-checked（不改变业务对象）', () => {
  const doc = makeDoc()
  const menu = createMenu({
    doc: asDoc(doc),
    items: [{ id: 'grid', label: '显示网格', type: 'checkbox', checked: true }],
  })
  const panel = stub(menu.element)
  const item = byClass(panel, 'bio-ui-menu-item')[0]!
  menu.open()
  item.dispatch('click')
  assert.equal(item.getAttribute('aria-checked'), 'false')
})
