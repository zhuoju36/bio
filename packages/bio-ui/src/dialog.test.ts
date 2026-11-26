import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import {
  DIALOG_DEFAULT_HEIGHT,
  DIALOG_DEFAULT_WIDTH,
  DIALOG_MIN_VISIBLE,
  DIALOG_STYLES,
  closeAllDialogs,
  closeDialog,
  clampDialogGeometry,
  configureDialogs,
  listDialogs,
  openDialog,
} from './dialog.ts'
import { createMemoryLayoutStore, createShellLayout } from './layout.ts'
import type { ShellLayout, ShellLayoutStore } from './layout.ts'
import { createShell } from './shell.ts'

/**
 * 对话框测试用的最小 DOM 替身。
 *
 * 只实现对话框真正用到的 API：创建元素、class/style/dataset/属性、
 * append/insertBefore/remove、textContent、focus/blur、事件派发。
 * 刻意**不**实现 `innerHTML` / `querySelector`——对话框也不该用它们
 * （正文内容由使用方填，机制层只拿元素引用）。替身比真实 DOM 少功能，
 * 机制一旦悄悄用了没实现的 API，测试会以 TypeError 失败，而不是浏览器里才崩。
 */
class StubStyle {
  display = ''
  private readonly properties = new Map<string, string>()

  setProperty(name: string, value: string): void {
    this.properties.set(name, String(value))
  }

  getPropertyValue(name: string): string {
    return this.properties.get(name) ?? ''
  }

  removeProperty(name: string): void {
    this.properties.delete(name)
  }
}

class StubClassList {
  private readonly element: StubElement

  constructor(element: StubElement) {
    this.element = element
  }

  private tokens(): string[] {
    return this.element.className.split(/\s+/).filter(Boolean)
  }

  contains(token: string): boolean {
    return this.tokens().includes(token)
  }

  add(...tokens: string[]): void {
    const set = new Set(this.tokens())
    for (const token of tokens) set.add(token)
    this.element.className = [...set].join(' ')
  }

  remove(...tokens: string[]): void {
    const set = new Set(this.tokens())
    for (const token of tokens) set.delete(token)
    this.element.className = [...set].join(' ')
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force ?? !this.contains(token)
    if (shouldAdd) this.add(token)
    else this.remove(token)
    return shouldAdd
  }
}

interface StubEvent {
  readonly type: string
  readonly target: unknown
  defaultPrevented: boolean
  readonly [key: string]: unknown
}

type Listener = (event: StubEvent) => void

class StubElement {
  readonly nodeType = 1
  readonly tagName: string
  readonly ownerDocument: StubDocument
  parentNode: StubElement | null = null
  childNodes: Array<StubElement | StubText> = []
  className = ''
  title = ''
  type = ''
  value = ''
  selected = false
  disabled = false
  hidden = false
  tabIndex = 0
  id = ''
  readonly style = new StubStyle()
  readonly dataset: Record<string, string> = {}
  readonly classList: StubClassList
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Listener[]>()
  private ownText = ''

  constructor(tagName: string, ownerDocument: StubDocument) {
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
    this.classList = new StubClassList(this)
  }

  get firstChild(): StubElement | StubText | null {
    return this.childNodes[0] ?? null
  }

  get textContent(): string {
    return this.ownText + this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.ownText = String(value)
    this.childNodes = []
  }

  appendChild(node: StubElement | StubText): void {
    this.append(node)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  append(...nodes: Array<StubElement | StubText | string>): void {
    for (const node of nodes) {
      const child = typeof node === 'string' ? new StubText(node, this.ownerDocument) : node
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  insertBefore(node: StubElement | StubText, reference: StubElement | StubText | null): void {
    const index = reference === null ? -1 : this.childNodes.indexOf(reference)
    node.parentNode = this
    if (index < 0) this.childNodes.push(node)
    else this.childNodes.splice(index, 0, node)
  }

  remove(): void {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }

  focus(): void {
    this.ownerDocument.activeElement = this
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null
  }

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  dispatch(type: string, props: Record<string, unknown> = {}): StubEvent {
    const event: StubEvent = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
      },
      ...props,
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
    return event
  }
}

class StubText {
  readonly nodeType = 3
  text: string
  parentNode: StubElement | null = null
  readonly ownerDocument: StubDocument

  constructor(text: string, ownerDocument: StubDocument) {
    this.text = text
    this.ownerDocument = ownerDocument
  }

  get textContent(): string {
    return this.text
  }

  remove(): void {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }
}

class StubDocument {
  readonly head = new StubElement('head', this)
  readonly body = new StubElement('body', this)
  activeElement: StubElement | null = null
  readonly defaultView = null
  private readonly listeners = new Map<string, Listener[]>()

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this)
  }

  /** 样式注入器按 id 查重需要这个 API（真实 DOM 有，替身也必须实现）。 */
  getElementById(id: string): StubElement | null {
    const visit = (node: StubElement | StubText): StubElement | null => {
      if (node instanceof StubElement) {
        if (node.id === id) return node
        for (const child of node.childNodes) {
          const hit = visit(child)
          if (hit !== null) return hit
        }
      }
      return null
    }
    return visit(this.head)
  }

  createTextNode(text: string): StubText {
    return new StubText(text, this)
  }

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length
  }

  dispatch(type: string, props: Record<string, unknown> = {}): StubEvent {
    const event: StubEvent = {
      type,
      target: this.body,
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
      },
      ...props,
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
    return event
  }
}

/** `resize` 监听替身：记录 add/remove，便于断言"销毁时解绑且配对"。 */
class StubResizeTarget {
  readonly added: Array<() => void> = []
  readonly removed: Array<() => void> = []

  addEventListener(type: string, listener: () => void): void {
    if (type === 'resize') this.added.push(listener)
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === 'resize') this.removed.push(listener)
  }

  dispatch(): void {
    for (const listener of [...this.added]) listener()
  }
}

// ── 查询辅助 ──────────────────────────────────────────────────

/**
 * 把句柄上真实类型的 DOM 引用当替身用。
 *
 * `DialogHandle.root/body/footer` 声明为 `HTMLElement`（浏览器里就是），
 * 测试里实际是 StubElement；替身实现了对话框调用到的全部成员，断言安全。
 */
function stub(node: unknown): StubElement {
  return node as unknown as StubElement
}

function allElements(node: unknown): StubElement[] {
  const result: StubElement[] = []
  const visit = (current: StubElement | StubText): void => {
    if (current instanceof StubElement) {
      result.push(current)
      for (const child of current.childNodes) visit(child)
    }
  }
  visit(stub(node))
  return result
}

function byClass(node: unknown, className: string): StubElement[] {
  return allElements(node).filter((element) => element.classList.contains(className))
}

function byClassOne(node: unknown, className: string): StubElement | undefined {
  return byClass(node, className)[0]
}

interface Harness {
  readonly doc: StubDocument
  readonly container: StubElement
  readonly layout: ShellLayout
  readonly store: ShellLayoutStore
  readonly resize: StubResizeTarget
  readonly viewport: { width: number; height: number }
  readonly restore: () => void
}

/**
 * 建一个对话框宿主：替身文档 + 容器 + 共享 layout store + 视口 + resize 替身。
 *
 * `configureDialogs` 要真 Document/HTMLElement，这里断言是安全的：替身实现了
 * 对话框实际调用到的全部成员（见各 Stub* 类的注释），测试失败会表现为
 * TypeError，而不是"替身太宽松导致的假通过"。
 */
function createHarness(
  options: {
    viewport?: { width: number; height: number }
    store?: ShellLayoutStore
  } = {},
): Harness {
  const doc = new StubDocument()
  const container = doc.createElement('div')
  const store = options.store ?? createMemoryLayoutStore()
  const layout = createShellLayout({ store })
  const resize = new StubResizeTarget()
  const viewport = { ...(options.viewport ?? { width: 1000, height: 800 }) }
  const restore = configureDialogs({
    doc: doc as unknown as Document,
    container: container as unknown as HTMLElement,
    layout,
    viewport: () => ({ width: viewport.width, height: viewport.height }),
    resizeTarget: resize,
  })
  return { doc, container, layout, store, resize, viewport, restore }
}

/** 每个测试结束时收掉窗口与宿主配置，避免模块级注册表串到下一个测试。 */
function cleanup(t: TestContext, harness: Harness): void {
  t.after(() => {
    closeAllDialogs()
    harness.restore()
  })
}

// ── 基本形态 ──────────────────────────────────────────────────

test('对话框：默认 760×520、非模态无遮罩，带 role/aria 并聚焦第一个可聚焦元素', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'struct.section-define', title: '定义截面' })
  const layer = byClassOne(harness.container, 'bio-dialog-layer')
  assert.ok(layer !== undefined, '应创建对话框层')
  assert.equal(byClass(harness.container, 'bio-dialog').length, 1)

  assert.equal(handle.root.getAttribute('role'), 'dialog')
  assert.equal(handle.root.getAttribute('aria-modal'), 'false')
  const labelId = handle.root.getAttribute('aria-labelledby')
  assert.ok(labelId !== null)
  const title = byClassOne(handle.root, 'bio-dialog-title')
  assert.equal(title?.id, labelId, 'aria-labelledby 必须指向标题')
  assert.match(title?.textContent ?? '', /定义截面/)

  assert.equal(stub(handle.root).style.getPropertyValue('width'), `${DIALOG_DEFAULT_WIDTH}px`)
  assert.equal(stub(handle.root).style.getPropertyValue('height'), `${DIALOG_DEFAULT_HEIGHT}px`)
  assert.equal(byClass(harness.container, 'bio-dialog-backdrop').length, 0, '非模态不该有遮罩')
  assert.equal(harness.doc.activeElement, byClassOne(handle.root, 'bio-dialog-close'))
  assert.deepEqual([...listDialogs()], ['struct.section-define'])
})

test('对话框：同一 id 只开一个——返回同一个句柄、DOM 只有一个，并聚焦+闪烁已有窗口', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const first = openDialog({ id: 'same', title: '定义截面' })
  const second = openDialog({ id: 'same', title: '定义截面（重复）' })

  assert.equal(second, first, '必须返回同一个 handle')
  assert.equal(byClass(harness.container, 'bio-dialog').length, 1, '不能叠第二个窗口')
  assert.equal(harness.doc.activeElement, stub(first.root), '再次打开应聚焦已有窗口')
  assert.equal(stub(first.root).classList.contains('is-flash'), true, '应闪烁提示已有窗口')
  assert.deepEqual([...listDialogs()], ['same'])
})

test('对话框：关闭后再开是新的窗口与句柄', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const first = openDialog({ id: 'again', title: '定义截面' })
  first.close()
  assert.deepEqual([...listDialogs()], [])
  assert.equal(stub(first.root).parentNode, null, '关闭必须移除 DOM')

  const second = openDialog({ id: 'again', title: '定义截面' })
  assert.notEqual(second.root, first.root)
  assert.equal(byClass(harness.container, 'bio-dialog').length, 1)
})

test('对话框：listDialogs 按底→顶返回，closeDialog 只关指定窗口', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'a', title: 'A' })
  openDialog({ id: 'b', title: 'B' })
  assert.deepEqual([...listDialogs()], ['a', 'b'])

  closeDialog('a')
  assert.deepEqual([...listDialogs()], ['b'])
  assert.equal(byClass(harness.container, 'bio-dialog').length, 1)
})

// ── 拖动 / 尺寸 ───────────────────────────────────────────────

test('对话框：拖动标题栏移动，松手后位置与尺寸写进 layout store', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'drag', title: '定义截面' })
  const header = byClassOne(handle.root, 'bio-dialog-header')
  assert.ok(header !== undefined)

  const rendered = stub(handle.root).style
  const beforeLeft = Number(rendered.getPropertyValue('left').replace('px', ''))
  const beforeTop = Number(rendered.getPropertyValue('top').replace('px', ''))

  header.dispatch('mousedown', { clientX: 200, clientY: 200, button: 0 })
  harness.doc.dispatch('mousemove', { clientX: 260, clientY: 240 })
  harness.doc.dispatch('mouseup')

  const expected = {
    left: beforeLeft + 60,
    top: beforeTop + 40,
    width: DIALOG_DEFAULT_WIDTH,
    height: DIALOG_DEFAULT_HEIGHT,
  }
  assert.deepEqual(harness.layout.state.dialogs['drag'], expected)
  assert.equal(stub(handle.root).style.getPropertyValue('left'), `${expected.left}px`)
  assert.equal(stub(handle.root).style.getPropertyValue('top'), `${expected.top}px`)

  const raw = harness.store.get('bio-ui.layout.v1')
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as { dialogs: Record<string, unknown> }
  assert.deepEqual(persisted.dialogs['drag'], expected, '必须落到 bio-ui.layout.v1 的 dialogs 字段')
})

test('对话框：拖动到视口左侧/上方时夹取，至少留 40px 标题栏可见', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'clamp-left', title: '定义截面' })
  byClassOne(handle.root, 'bio-dialog-header')?.dispatch('mousedown', {
    clientX: 200,
    clientY: 200,
    button: 0,
  })
  harness.doc.dispatch('mousemove', { clientX: -10000, clientY: -10000 })
  harness.doc.dispatch('mouseup')

  const geometry = harness.layout.state.dialogs['clamp-left']
  assert.ok(geometry !== undefined)
  assert.equal(geometry.left, DIALOG_MIN_VISIBLE - DIALOG_DEFAULT_WIDTH, '左侧最多露 40px')
  assert.equal(geometry.top, 0, '标题栏不能被拖到视口上方')
})

test('对话框：拖动到视口右下时夹取，标题栏不离开视口', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'clamp-right', title: '定义截面' })
  byClassOne(handle.root, 'bio-dialog-header')?.dispatch('mousedown', {
    clientX: 100,
    clientY: 100,
    button: 0,
  })
  harness.doc.dispatch('mousemove', { clientX: 10000, clientY: 10000 })
  harness.doc.dispatch('mouseup')

  const geometry = harness.layout.state.dialogs['clamp-right']
  assert.ok(geometry !== undefined)
  assert.equal(geometry.left, harness.viewport.width - DIALOG_MIN_VISIBLE)
  assert.equal(geometry.top, harness.viewport.height - DIALOG_MIN_VISIBLE)
})

test('对话框：浏览器窗口变小时夹进视口，并更新 layout store', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'shrink', title: '定义截面' })
  // 先拖到右下角，再让视口变小
  byClassOne(handle.root, 'bio-dialog-header')?.dispatch('mousedown', {
    clientX: 0,
    clientY: 0,
    button: 0,
  })
  harness.doc.dispatch('mousemove', { clientX: 10000, clientY: 10000 })
  harness.doc.dispatch('mouseup')

  harness.viewport.width = 400
  harness.viewport.height = 300
  harness.resize.dispatch()

  const geometry = harness.layout.state.dialogs['shrink']
  assert.ok(geometry !== undefined)
  assert.equal(geometry.width, 400, '宽度要缩到视口内')
  assert.equal(geometry.height, 300, '高度要缩到视口内')
  assert.equal(geometry.left, 400 - DIALOG_MIN_VISIBLE)
  assert.equal(geometry.top, 300 - DIALOG_MIN_VISIBLE)
  assert.equal(stub(handle.root).style.getPropertyValue('width'), '400px')
})

test('对话框：再次打开同一 id 时恢复上次的位置与尺寸', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const first = openDialog({ id: 'remember', title: '定义截面', width: 640, height: 480 })
  byClassOne(first.root, 'bio-dialog-header')?.dispatch('mousedown', {
    clientX: 100,
    clientY: 100,
    button: 0,
  })
  harness.doc.dispatch('mousemove', { clientX: 180, clientY: 150 })
  harness.doc.dispatch('mouseup')
  const saved = harness.layout.state.dialogs['remember']
  assert.ok(saved !== undefined)
  first.close()

  const second = openDialog({ id: 'remember', title: '定义截面' })
  assert.equal(stub(second.root).style.getPropertyValue('left'), `${saved.left}px`)
  assert.equal(stub(second.root).style.getPropertyValue('top'), `${saved.top}px`)
  assert.equal(stub(second.root).style.getPropertyValue('width'), '640px')
  assert.equal(stub(second.root).style.getPropertyValue('height'), '480px')
})

test('对话框：clampDialogGeometry 对非有限值/极小视口不抛错', () => {
  const normal = clampDialogGeometry(
    { left: -9999, top: -9999, width: 760, height: 520 },
    { width: 1000, height: 800 },
  )
  assert.deepEqual(normal, { left: 40 - 760, top: 0, width: 760, height: 520 })

  const tiny = clampDialogGeometry(
    { left: Number.NaN, top: Number.POSITIVE_INFINITY, width: Number.NaN, height: 0 },
    { width: 0, height: Number.NaN },
  )
  // 视口畸形时退到 1280×800；几何畸形时退到最小尺寸并夹在视口内
  assert.equal(tiny.width, 200)
  assert.equal(tiny.height, 160)
  assert.ok(Number.isFinite(tiny.left))
  assert.ok(Number.isFinite(tiny.top))
})

// ── 关闭前守卫 / Esc ─────────────────────────────────────────

test('对话框：onBeforeClose 返回 false → close() 不生效；允许后才关闭并回调 onClose', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  let allow = false
  let closed = 0
  const handle = openDialog({
    id: 'guard',
    title: '定义截面',
    onBeforeClose: () => allow,
    onClose: () => {
      closed += 1
    },
  })

  handle.close()
  assert.deepEqual([...listDialogs()], ['guard'], '守卫拒绝时不能关')
  assert.equal(stub(handle.root).parentNode !== null, true)
  assert.equal(closed, 0)

  allow = true
  handle.close()
  assert.deepEqual([...listDialogs()], [])
  assert.equal(closed, 1, 'onClose 只调一次')
})

test('对话框：Esc 关最上层；两个窗口时只关一个', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'lower', title: '下层' })
  openDialog({ id: 'upper', title: '上层' })

  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], ['lower'])

  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], [])
})

test('对话框：Esc 也尊重 onBeforeClose（返回 false 时不关上层）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'sticky', title: '未保存', onBeforeClose: () => false })

  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], ['sticky'])
})

test('对话框：非 Escape 的按键不会关窗', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'keys', title: '定义截面' })
  harness.doc.dispatch('keydown', { key: 'Enter' })
  harness.doc.dispatch('keydown', { key: 'F9' })
  assert.deepEqual([...listDialogs()], ['keys'])
})

// ── 模态 ──────────────────────────────────────────────────────

test('对话框：modal:true 加遮罩并 aria-modal=true；非模态不加', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const modal = openDialog({ id: 'm', title: '确认', modal: true })
  assert.equal(modal.root.getAttribute('aria-modal'), 'true')
  assert.equal(byClass(harness.container, 'bio-dialog-backdrop').length, 1)

  modal.close()
  const modeless = openDialog({ id: 'n', title: '定义截面', modal: false })
  assert.equal(modeless.root.getAttribute('aria-modal'), 'false')
  assert.equal(byClass(harness.container, 'bio-dialog-backdrop').length, 0)
})

test('对话框：模态窗口焦点陷阱——Tab 在窗口内循环，Shift+Tab 反向', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'trap', title: '确认', modal: true })
  const first = harness.doc.createElement('button')
  const last = harness.doc.createElement('button')
  stub(handle.footer).append(first, last)

  const closeButton = byClassOne(handle.root, 'bio-dialog-close')
  assert.ok(closeButton !== undefined)
  assert.equal(harness.doc.activeElement, closeButton)

  // 从 ✕ 往后 Tab → 第一个 footer 按钮
  const forward = stub(handle.root).dispatch('keydown', { key: 'Tab', shiftKey: false })
  assert.equal(forward.defaultPrevented, true)
  assert.equal(harness.doc.activeElement, first)

  // 在最后一个可聚焦元素上 Tab → 回到 ✕
  last.focus()
  stub(handle.root).dispatch('keydown', { key: 'Tab', shiftKey: false })
  assert.equal(harness.doc.activeElement, closeButton)

  // 在第一个可聚焦元素上 Shift+Tab → 最后一个
  closeButton.focus()
  stub(handle.root).dispatch('keydown', { key: 'Tab', shiftKey: true })
  assert.equal(harness.doc.activeElement, last)
})

test('对话框：非模态不做焦点陷阱（Tab 交给浏览器/画布）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'free', title: '定义截面' })
  const button = harness.doc.createElement('button')
  stub(handle.footer).append(button)
  button.focus()

  const event = stub(handle.root).dispatch('keydown', { key: 'Tab', shiftKey: false })
  assert.equal(event.defaultPrevented, false)
  assert.equal(harness.doc.activeElement, button)
})

// ── 标题附加区 / 生命周期 ────────────────────────────────────

test('对话框：setTitleSuffix 替换节点而不是叠加，传 null 清空', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'suffix', title: '定义截面' })
  const first = harness.doc.createElement('span')
  first.textContent = '已修改'
  const second = harness.doc.createElement('span')
  second.textContent = '被 10 根构件引用'

  handle.setTitleSuffix(first as unknown as HTMLElement)
  let suffix = byClassOne(handle.root, 'bio-dialog-title-suffix')
  assert.equal(suffix?.childNodes.length, 1)
  assert.match(suffix?.textContent ?? '', /已修改/)

  handle.setTitleSuffix(second as unknown as HTMLElement)
  suffix = byClassOne(handle.root, 'bio-dialog-title-suffix')
  assert.equal(suffix?.childNodes.length, 1, '旧节点必须被替换')
  assert.match(suffix?.textContent ?? '', /被 10 根构件引用/)
  assert.equal(first.parentNode, null)

  handle.setTitleSuffix(null)
  assert.equal(suffix?.childNodes.length, 0)
})

test('对话框：关闭时解绑 window resize 与 document keydown，并移除层', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'cleanup', title: '定义截面' })
  assert.equal(harness.resize.added.length, 1)
  assert.equal(harness.doc.listenerCount('keydown'), 1, 'Esc 监听应挂上')
  // 两份样式：对话框壳 + 关闭按钮用的原语（IconButton）。原语样式按引用
  // 计数注入，来自同一个注入器（check:styles 要求只能有 injectStylesOnce）。
  assert.equal(harness.doc.head.childNodes.length, 2, '应注入对话框与原语样式')

  handle.close()

  assert.equal(harness.resize.removed.length, 1)
  assert.equal(harness.resize.removed[0], harness.resize.added[0], 'add/remove 必须配对')
  assert.equal(harness.doc.listenerCount('keydown'), 0, 'Esc 监听应解绑')
  assert.equal(harness.doc.head.childNodes.length, 0, '样式随最后一个窗口移除')
  assert.equal(byClassOne(harness.container, 'bio-dialog-layer'), undefined)
})

test('外壳销毁：关闭全部对话框，并解绑它们的 window 监听', (t) => {
  const harness = createHarness({ viewport: { width: 1200, height: 900 } })
  cleanup(t, harness)

  const root = harness.doc.createElement('div')
  const shell = createShell({
    root: root as unknown as HTMLElement,
    layoutStore: harness.store,
  })

  openDialog({ id: 'first', title: '定义截面' })
  openDialog({ id: 'second', title: '定义材料' })
  assert.equal(byClass(root, 'bio-dialog').length, 2, '窗口应挂在外壳根节点上')

  shell.destroy()

  assert.deepEqual([...listDialogs()], [])
  assert.equal(byClass(root, 'bio-dialog').length, 0)
  assert.equal(harness.resize.removed.length, 2)
  for (const listener of harness.resize.added) {
    assert.ok(harness.resize.removed.includes(listener), '每个窗口的 resize 监听都要解绑且配对')
  }
  assert.equal(harness.doc.listenerCount('keydown'), 0)
})

// ── P2b：壳/按钮统一 ─────────────────────────────────────────

test('对话框 P2b：关闭按钮是原语 IconButton（ghost/sm），仍保留 bio-dialog-close 定位类', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'primitive-close', title: '定义截面' })
  const closeButton = byClassOne(handle.root, 'bio-dialog-close')
  assert.ok(closeButton !== undefined)
  assert.equal(closeButton.tagName, 'BUTTON')
  assert.equal(closeButton.classList.contains('bio-ui-btn'), true, '应是原语按钮')
  assert.equal(closeButton.classList.contains('bio-ui-btn--icon'), true, '图标按钮不占文字宽度')
  assert.equal(closeButton.classList.contains('bio-ui-btn--sm'), true, '标题栏 28px，用 26px 小按钮')
  assert.equal(closeButton.getAttribute('aria-label'), '关闭「定义截面」')
  // 点击仍走 onBeforeClose/close 同一条路径。
  closeButton.dispatch('click')
  assert.deepEqual([...listDialogs()], [])

  const guarded = openDialog({ id: 'primitive-close-guard', title: '未保存', onBeforeClose: () => false })
  byClassOne(guarded.root, 'bio-dialog-close')?.dispatch('click')
  assert.deepEqual([...listDialogs()], ['primitive-close-guard'], '原语按钮也要尊重关闭守卫')
})

test('对话框 P2b：样式只引用 token，footer 原生按钮与 Button 同一套控件高', () => {
  assert.doesNotMatch(DIALOG_STYLES, /#[0-9a-fA-F]{3,8}\b/, '不允许裸 hex')
  assert.doesNotMatch(DIALOG_STYLES, /\brgba?\(/, '不允许裸 rgb/rgba')
  assert.match(DIALOG_STYLES, /\.bio-dialog-footer button:not\(\.bio-ui-btn\)/)
  assert.match(DIALOG_STYLES, /height: var\(--bio-control-sm\)/)
  assert.match(DIALOG_STYLES, /var\(--bio-radius-md\)/)
  assert.match(DIALOG_STYLES, /box-shadow: 0 0 0 2px var\(--bio-focus-ring\)/)
})
