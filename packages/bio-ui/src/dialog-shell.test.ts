/**
 * 对话框壳（P318）的单元测试。
 *
 * 钉住迁移会依赖的四件事：
 *  1. 窗口机制仍由 `openDialog` 提供（role/aria/尺寸档/单实例/Esc）；
 *  2. 正文进 `.bio-dialog-shell-body`，页脚动作按顺序渲染成 `Button` 原语；
 *  3. 错误条/说明/忙碌仍走平台窗口，不另造一套；
 *  4. `DialogHandle` 兼容成员（body/footer/setError/setOnSubmit/close）原样可用。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { closeAllDialogs, configureDialogs, openDialog } from './dialog.ts'
import { closeAllDialogShells, openDialogShell } from './dialog-shell.ts'
import { createMemoryLayoutStore, createShellLayout } from './layout.ts'
import type { ShellLayout, ShellLayoutStore } from './layout.ts'
import { StubDocument, StubResizeTarget, StubElement, byClass, byClassOne, stub } from './test-dom.ts'

interface Harness {
  readonly doc: StubDocument
  readonly container: StubElement
  readonly layout: ShellLayout
  readonly store: ShellLayoutStore
  readonly resize: StubResizeTarget
  readonly viewport: { width: number; height: number }
  readonly restore: () => void
}

function createHarness(): Harness {
  const doc = new StubDocument()
  const container = doc.createElement('div')
  const store = createMemoryLayoutStore()
  const layout = createShellLayout({ store })
  const resize = new StubResizeTarget()
  const viewport = { width: 1000, height: 800 }
  const restore = configureDialogs({
    doc: doc as unknown as Document,
    container: container as unknown as HTMLElement,
    layout,
    viewport: () => ({ width: viewport.width, height: viewport.height }),
    resizeTarget: resize,
  })
  return { doc, container, layout, store, resize, viewport, restore }
}

function cleanup(t: TestContext, harness: Harness): void {
  t.after(() => {
    closeAllDialogShells()
    closeAllDialogs()
    harness.restore()
  })
}

function makeContent(doc: StubDocument, text = '正文'): HTMLElement {
  const node = doc.createElement('form')
  node.className = 'business-form'
  node.textContent = text
  return node as unknown as HTMLElement
}

test('对话框壳：标题栏只显示主标题，尺寸/正文/页脚动作与无障碍属性', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const content = makeContent(harness.doc)

  const handle = openDialogShell({
    id: 'p318.define',
    title: '定义材料',
    description: '选择材料并填写物理属性',
    size: 'compact',
    content,
    actions: [
      { id: 'cancel', label: '取消', variant: 'secondary', closeOnClick: true },
      { id: 'ok', label: '确定', variant: 'primary' },
    ],
  })

  const root = stub(handle.root)
  assert.equal(root.getAttribute('role'), 'dialog')
  assert.equal(root.getAttribute('aria-modal'), 'false')
  assert.equal(root.classList.contains('bio-dialog-shell'), true)
  assert.equal(root.classList.contains('bio-dialog--compact'), true, '尺寸档位由平台窗口类表达')
  assert.equal(root.getAttribute('aria-labelledby'), 'bio-dialog-title-p318_define')

  const title = byClassOne(root, 'bio-dialog-title')
  assert.equal(title?.textContent, '定义材料')
  assert.equal(byClassOne(root, 'bio-dialog-description'), undefined, '不再渲染副标题')

  const wrapper = byClassOne(root, 'bio-dialog-shell-body')
  assert.ok(wrapper, '正文必须进统一壳容器')
  assert.equal(wrapper!.childNodes.length, 1)
  assert.equal(stub(content).parentNode, wrapper, '业务内容原样挂进正文')

  const footer = byClassOne(root, 'bio-dialog-footer')
  assert.equal(stub(handle.footer), footer)
  const actions = byClassOne(root, 'bio-dialog-shell-actions')
  assert.ok(actions)
  const buttons = byClass(actions, 'bio-ui-btn')
  assert.deepEqual(
    buttons.map((button) => button.textContent),
    ['取消', '确定'],
    '页脚动作按声明顺序渲染',
  )
  assert.equal(buttons[1]!.classList.contains('bio-ui-btn--primary'), true)
  assert.equal(buttons[0]!.dataset['action'], 'cancel')
  assert.equal(buttons[0]!.type, 'button', '页脚按钮不提交表单')
})

test('对话框壳：错误条走平台窗口，清空后收起', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const handle = openDialogShell({
    id: 'p318.error',
    title: '定义截面',
    error: '截面高度必须大于 0',
  })
  const root = stub(handle.root)
  const strip = byClassOne(root, 'bio-dialog-error')
  assert.equal(strip?.getAttribute('role'), 'alert')
  assert.equal(strip?.hidden, false)
  assert.equal(strip?.textContent, '截面高度必须大于 0')

  handle.setError('第二处错误')
  assert.equal(strip?.textContent, '第二处错误')
  handle.setError(null)
  assert.equal(strip?.hidden, true)
})

test('对话框壳：同 id 重复打开只提层复用，不挂第二份正文', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const first = openDialogShell({
    id: 'p318.single',
    title: '编组',
    content: makeContent(harness.doc, '第一份'),
  })
  const second = openDialogShell({
    id: 'p318.single',
    title: '编组（重复）',
    content: makeContent(harness.doc, '第二份'),
  })
  assert.equal(first, second)
  assert.equal(byClass(harness.container, 'bio-dialog-shell-body').length, 1)
  assert.equal(harness.doc.activeElement, stub(first.root), '重复打开把焦点提到已有窗口')
})

test('对话框壳：动作点击/关闭、open 状态与单实例登记清理', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  let saved = 0
  let cancelled = 0
  const handle = openDialogShell({
    id: 'p318.actions',
    title: '保存工况',
    actions: [
      {
        label: '取消',
        closeOnClick: true,
        onClick: () => {
          cancelled += 1
        },
      },
      {
        label: '保存',
        variant: 'primary',
        onClick: () => {
          saved += 1
        },
      },
      { label: '删除', variant: 'danger', disabled: true },
    ],
  })
  // 标题栏的关闭按钮也是原语按钮，取页脚动作容器里的那几个。
  const actionsBox = byClassOne(stub(handle.root), 'bio-dialog-shell-actions')
  assert.ok(actionsBox)
  const buttons = byClass(actionsBox, 'bio-ui-btn')
  buttons[1]!.dispatch('click')
  assert.equal(saved, 1)
  assert.equal(handle.open, true, '没有 closeOnClick 的动作不关窗')
  buttons[2]!.dispatch('click')
  assert.equal(saved, 1, '禁用按钮不触发点击')
  assert.equal(buttons[2]!.disabled, true)

  buttons[0]!.dispatch('click')
  assert.equal(cancelled, 1)
  assert.equal(handle.open, false, 'closeOnClick 的动作关窗')

  const reopened = openDialogShell({ id: 'p318.actions', title: '保存工况' })
  assert.notEqual(reopened, handle, '关闭后同 id 可以重新打开')
  assert.equal(reopened.open, true)
})

test('对话框壳：Enter 提交走平台 setOnSubmit（不拦下拉/多行）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  let submitted = 0
  const content = makeContent(harness.doc)
  const input = harness.doc.createElement('input')
  input.className = 'business-input'
  stub(content).append(input)

  const handle = openDialogShell({
    id: 'p318.enter',
    title: '快速输入',
    content,
    onSubmit: () => (submitted += 1),
  })

  const root = stub(handle.root)
  // 替身不冒泡：把事件派发到窗口根上、target 指向真实控件，才等价于浏览器的
  // 事件传播路径（平台监听器在 root 上）。
  root.dispatch('keydown', { key: 'Enter', shiftKey: false, target: stub(input) })
  assert.equal(submitted, 1)
  const select = harness.doc.createElement('select')
  root.append(select)
  root.dispatch('keydown', { key: 'Enter', shiftKey: false, target: stub(select) })
  assert.equal(submitted, 1, '下拉里的 Enter 有自己的语义，不能提交')

  // 兼容成员：迁移后旧调用点仍可直接用。
  assert.equal(stub(handle.body), byClassOne(root, 'bio-dialog-body'))
  assert.equal(stub(handle.footer), byClassOne(root, 'bio-dialog-footer'))
  handle.setOnSubmit(() => (submitted += 10))
  root.dispatch('keydown', { key: 'Enter', shiftKey: false, target: stub(input) })
  assert.equal(submitted, 11)
})

test('对话框壳：destroy 关闭并释放；重复调用安全', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const handle = openDialogShell({ id: 'p318.destroy', title: '关闭测试' })
  handle.destroy()
  assert.equal(handle.open, false)
  handle.destroy()
  assert.equal(byClass(harness.container, 'bio-dialog').length, 0)
})

test('对话框壳：默认 standard 档、first-field 焦点，自定义 footer 内容排在动作前', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const content = makeContent(harness.doc)
  const input = harness.doc.createElement('input')
  stub(content).append(input)
  const custom = harness.doc.createElement('span')
  custom.className = 'custom-footer'

  const handle = openDialogShell({
    id: 'p318.defaults',
    title: '默认档',
    content,
    footerContent: custom as unknown as HTMLElement,
    actions: [{ label: '确定', variant: 'primary' }],
  })
  const root = stub(handle.root)
  assert.equal(root.classList.contains('bio-dialog--standard'), true)
  assert.equal(harness.doc.activeElement, stub(input), '默认聚焦正文第一个可聚焦元素')

  const footer = stub(handle.footer)
  const order = footer.childNodes.map((node) =>
    node instanceof StubElement ? node.className : '',
  )
  assert.equal(order[0], 'custom-footer')
  assert.equal(order[1], 'bio-dialog-shell-actions')
})

test('对话框壳（A4）：复用已有窗口不重复 append 正文与页脚动作', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  // 窗口先由 openDialog 打开（例如旧调用点），壳随后接管同一个 id。
  openDialog({ id: 'p324.shell-reuse', title: '编组' })
  const handle = openDialogShell({
    id: 'p324.shell-reuse',
    title: '编组',
    content: makeContent(harness.doc, '第一份正文'),
    actions: [{ label: '取消', closeOnClick: true }],
  })
  assert.equal(byClass(harness.container, 'bio-dialog-shell-body').length, 1)
  assert.equal(byClass(harness.container, 'bio-dialog-shell-actions').length, 1)

  const again = openDialogShell({
    id: 'p324.shell-reuse',
    title: '编组（重复）',
    content: makeContent(harness.doc, '第二份正文'),
    actions: [{ label: '保存' }],
  })
  assert.equal(again, handle, '同 id 仍是同一个壳句柄')
  assert.equal(byClass(harness.container, 'bio-dialog-shell-body').length, 1, '不挂第二份正文')
  assert.equal(byClass(harness.container, 'bio-dialog-shell-actions').length, 1, '不挂第二份页脚')
  assert.match(again.content.textContent ?? '', /第一份正文/)
})

test('对话框壳（A7）：关闭释放壳样式引用，重复 destroy 不把别人的样式摘掉', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const first = openDialogShell({ id: 'p324.style-a', title: 'A' })
  const second = openDialogShell({ id: 'p324.style-b', title: 'B' })
  assert.ok(harness.doc.getElementById('bio-ui.dialog-shell') !== null)
  first.close()
  first.destroy()
  first.destroy()
  assert.ok(
    harness.doc.getElementById('bio-ui.dialog-shell') !== null,
    'A 重复释放不能摘掉 B 还在用的样式',
  )
  second.close()
  assert.equal(harness.doc.getElementById('bio-ui.dialog-shell'), null, '最后一个壳关闭才移除样式')
})

test('对话框壳（B3-L11）：关闭与 setActions 释放页脚 Button 原语及 bio-ui.primitives 样式引用', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const first = openDialogShell({
    id: 'b3-l11.a',
    title: 'A',
    actions: [
      { id: 'cancel', label: '取消', closeOnClick: true },
      { id: 'ok', label: '确定', variant: 'primary' },
    ],
  })
  assert.ok(harness.doc.getElementById('bio-ui.primitives') !== null)

  // 替换页脚动作时先销毁旧按钮再建新按钮，不累积泄漏引用计数。
  first.setActions([{ id: 'save', label: '保存', variant: 'primary' }])
  assert.ok(harness.doc.getElementById('bio-ui.primitives') !== null)

  const second = openDialogShell({
    id: 'b3-l11.b',
    title: 'B',
    actions: [{ id: 'close', label: '关闭', closeOnClick: true }],
  })

  first.close()
  assert.ok(
    harness.doc.getElementById('bio-ui.primitives') !== null,
    '另一个壳仍打开时保留 bio-ui.primitives 样式',
  )

  second.close()
  assert.equal(
    harness.doc.getElementById('bio-ui.primitives'),
    null,
    '全部壳关闭后页脚 Button 与关闭按钮均已销毁，bio-ui.primitives 样式引用归零移除',
  )
})
