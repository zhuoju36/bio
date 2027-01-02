import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import {
  fitDialogGeometry,
  DIALOG_DEFAULT_WIDTH,
  DIALOG_MIN_VISIBLE,
  DIALOG_SIZES,
  DIALOG_STYLES,
  closeAllDialogs,
  closeDialog,
  clampDialogGeometry,
  configureDialogs,
  listDialogs,
  openDialog,
} from './dialog.ts'
import { alertDialog, confirmDialog, promptDialog } from './message-dialogs.ts'
import { Field } from './primitives.ts'
import { DIALOG_MIN_SIZE, createMemoryLayoutStore, createShellLayout } from './layout.ts'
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
  /** 模拟布局：auto 高度窗口要靠实测高度参与"整窗放回视口"的夹取。 */
  renderedHeight: number | null = null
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

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 0, height: this.renderedHeight ?? 0 }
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
  assert.equal(
    stub(handle.root).style.getPropertyValue('height'),
    '',
    '高度 auto：不写内联 height，由内容撑开（CSS min/max-height 兜底）',
  )
  assert.equal(byClass(harness.container, 'bio-dialog-backdrop').length, 0, '非模态不该有遮罩')
  // P155：正文为空时焦点落在**窗口本身**，不再落到标题栏的 ✕——
  // 用户按 Enter（以为在提交）会把窗口关掉。填完正文后使用方调 focusInitial()。
  assert.equal(harness.doc.activeElement, stub(handle.root), '空正文时焦点给窗口本身')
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
    // auto 高度：几何里的 height 是占位（夹取/拖动需要正数），
    // autoHeight 标记保证下次打开继续自适应，而不是钉死这个值。
    height: DIALOG_MIN_SIZE.height,
    autoHeight: true,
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

  // 模拟"内容已渲染"：auto 高度窗口用实测高度参与整窗放回视口的夹取。
  stub(handle.root).renderedHeight = 280
  harness.viewport.width = 400
  harness.viewport.height = 300
  harness.resize.dispatch()

  const geometry = harness.layout.state.dialogs['shrink']
  assert.ok(geometry !== undefined)
  assert.equal(geometry.width, 400, '宽度要缩到视口内')
  // auto 窗口几何里的 height 只是占位（160），真实高度由内容 + CSS
  // max-height:88vh 决定；但"整窗放回视口"要按**实测**高度算 top。
  assert.equal(geometry.height, 280, '持久化的是实测高度，不是占位值')
  assert.equal(geometry.autoHeight, true)
  assert.equal(stub(handle.root).style.getPropertyValue('height'), '', '仍然不写内联高度')
  // P155：视口变小不是用户意图，窗口要**完整**放回视口（不再只留 40px 标题栏），
  // 否则右侧字段和页脚按钮会被裁掉。
  assert.equal(geometry.left, 0)
  assert.equal(geometry.top, 20, '300 - 280：整窗（按实测高度）放回视口')
  assert.equal(stub(handle.root).style.getPropertyValue('width'), '400px')

  // 视口恢复：auto 窗口仍然不写内联高度，"期望高度"只属于固定高度窗口。
  harness.viewport.height = 900
  harness.resize.dispatch()
  assert.equal(
    stub(handle.root).style.getPropertyValue('height'),
    '',
    '视口恢复后 auto 仍由内容决定高度',
  )
  const restoredAuto = harness.layout.state.dialogs['shrink']
  assert.ok(restoredAuto !== undefined)
  assert.equal(restoredAuto.autoHeight, true)
  assert.equal(restoredAuto.height, 280, 'auto 记忆继续记实测高度，不被夹取值影响')
})

test('对话框：固定高度被视口临时夹小后，视口恢复会回到期望高度', (t) => {
  const harness = createHarness({ viewport: { width: 1000, height: 900 } })
  cleanup(t, harness)
  const handle = openDialog({
    id: 'fixed-height-shrink',
    title: '定义材料',
    width: 720,
    height: 640,
  })
  assert.equal(stub(handle.root).style.getPropertyValue('height'), '640px')

  harness.viewport.height = 500
  harness.resize.dispatch()
  assert.equal(
    stub(handle.root).style.getPropertyValue('height'),
    '500px',
    '视口更矮时仍夹进视口，不溢出',
  )
  assert.equal(stub(handle.root).style.getPropertyValue('top'), '0px')
  const clamped = harness.layout.state.dialogs['fixed-height-shrink']
  assert.ok(clamped !== undefined)
  assert.equal(clamped.height, 640, 'store 记的是期望高度，不能被视口临时夹取值覆盖')
  assert.equal(clamped.width, 720, '宽度不因高度夹取被改写')

  harness.viewport.height = 900
  harness.resize.dispatch()
  assert.equal(
    stub(handle.root).style.getPropertyValue('height'),
    '640px',
    '视口恢复后回到固定高度',
  )
  const restored = harness.layout.state.dialogs['fixed-height-shrink']
  assert.ok(restored !== undefined)
  assert.equal(restored.height, 640)
  assert.equal(restored.width, 720)
  assert.equal(restored.top, 0, '位置沿用恢复前的位置，不因高度恢复重新居中')
})

test('对话框：记忆里的固定高度同样用期望高度参与夹取，重开后仍恢复', (t) => {
  const harness = createHarness({ viewport: { width: 1000, height: 900 } })
  cleanup(t, harness)
  harness.layout.setDialogGeometry('remembered-fixed-shrink', {
    left: 100,
    top: 80,
    width: 640,
    height: 520,
  })
  const first = openDialog({ id: 'remembered-fixed-shrink', title: '定义截面' })
  assert.equal(stub(first.root).style.getPropertyValue('height'), '520px')

  harness.viewport.height = 400
  harness.resize.dispatch()
  assert.equal(stub(first.root).style.getPropertyValue('height'), '400px')
  assert.equal(
    harness.layout.state.dialogs['remembered-fixed-shrink']?.height,
    520,
    '固定记忆高度不被视口夹取值覆盖',
  )

  harness.viewport.height = 900
  harness.resize.dispatch()
  assert.equal(stub(first.root).style.getPropertyValue('height'), '520px')
  first.close()

  const second = openDialog({ id: 'remembered-fixed-shrink', title: '定义截面' })
  assert.equal(
    stub(second.root).style.getPropertyValue('height'),
    '520px',
    '重开仍从 store 恢复固定高度',
  )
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
  // P155：打开时焦点不落 ✕（空正文 → 窗口本身）；Tab 循环仍以 ✕ 为首个可聚焦项。
  assert.equal(harness.doc.activeElement, stub(handle.root))
  closeButton?.focus()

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
  // 三份样式：对话框壳 + 两栏列表（DialogListPane 的共享类）+ 关闭按钮用的
  // 原语（IconButton）。原语样式按引用计数注入，来自同一个注入器
  // （check:styles 要求只能有 injectStylesOnce）。
  assert.equal(harness.doc.head.childNodes.length, 3, '应注入对话框、列表与原语样式')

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

// ── P155：统一对话框壳（尺寸档位 / 说明 / 错误条 / 处理中 / 焦点 / Enter） ──

test('对话框 P155：size 档位给定宽度与类名，高度默认 auto，显式 width/height 优先', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const compact = openDialog({ id: 'p155-compact', title: '确认', size: 'compact' })
  assert.equal(stub(compact.root).classList.contains('bio-dialog--compact'), true)
  assert.equal(stub(compact.root).style.getPropertyValue('width'), `${DIALOG_SIZES.compact.width}px`)
  assert.equal(stub(compact.root).style.getPropertyValue('height'), '', '档位不再含高度')
  compact.close()

  const xwide = openDialog({ id: 'p155-xwide', title: '导入', size: 'xwide' })
  assert.equal(stub(xwide.root).classList.contains('bio-dialog--xwide'), true)
  assert.equal(stub(xwide.root).style.getPropertyValue('width'), `${DIALOG_SIZES.xwide.width}px`)
  xwide.close()

  const explicit = openDialog({
    id: 'p155-explicit',
    title: '显式',
    size: 'compact',
    width: 640,
    height: 500,
  })
  assert.equal(stub(explicit.root).style.getPropertyValue('width'), '640px', '显式宽度优先于档位')
  assert.equal(stub(explicit.root).style.getPropertyValue('height'), '500px')
})

test('对话框 P155：尺寸档位按 compact < standard < wide < xwide 递增，且在规范区间内', () => {
  const bands = [
    ['compact', 360, 420],
    ['standard', 480, 540],
    ['wide', 680, 760],
    ['xwide', 860, 960],
  ] as const
  for (const [size, min, max] of bands) {
    const width = DIALOG_SIZES[size].width
    assert.ok(width >= min && width <= max, `${size} 宽 ${width} 应落在 ${min}–${max}`)
  }
  // 高度不再分档：四档只有 width，避免"窗口高度不一样大 = 事情不一样重要"。
  for (const [size] of bands) {
    assert.deepEqual(Object.keys(DIALOG_SIZES[size]), ['width'])
  }
})

test('对话框 P155：结构顺序是 header → 错误条 → 状态条 → body → footer（footer 永远在最下）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-structure', title: '结构', size: 'standard' })
  const classes = stub(handle.root).childNodes.map((child) => (child as StubElement).className)
  assert.deepEqual(classes, [
    'bio-dialog-header',
    'bio-dialog-error',
    'bio-dialog-status',
    'bio-dialog-body',
    'bio-dialog-footer',
  ])
  // 正文自己滚、页脚不动：靠 flex, 不是靠正文外层的滚动条。
  assert.match(DIALOG_STYLES, /\.bio-dialog-body \{[^}]*overflow: auto/)
  assert.match(DIALOG_STYLES, /\.bio-dialog-footer \{[^}]*flex: 0 0 44px/)
  // 窄屏兜底。
  assert.match(DIALOG_STYLES, /max-width: 92vw/)
  assert.match(DIALOG_STYLES, /max-height: 88vh/)
})

test('对话框标题栏：只显示主标题，不渲染副标题；兼容的 description API 不产生节点', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({
    id: 'p155-desc',
    title: '质量源',
    description: '定义自重与附加质量的计算方式',
  })
  assert.equal(
    byClassOne(handle.root, 'bio-dialog-description'),
    undefined,
    '标题栏不再渲染副标题节点',
  )
  assert.equal(byClassOne(handle.root, 'bio-dialog-title')?.textContent, '质量源')

  // 旧插件仍可能调用 setDescription：保留空操作，标题栏保持只有主标题。
  handle.setDescription('第二行说明')
  assert.equal(byClassOne(handle.root, 'bio-dialog-description'), undefined)
  assert.equal(byClassOne(handle.root, 'bio-dialog-title')?.textContent, '质量源')
})

test('对话框 P155：setError 写 role=alert 的错误条，传 null 收起', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-error', title: '组合' })
  const strip = byClassOne(handle.root, 'bio-dialog-error')
  assert.ok(strip !== undefined)
  assert.equal(strip.getAttribute('role'), 'alert')
  assert.equal(strip.hidden, true, '默认不占位')

  handle.setError('活载系数必须在 0–4 之间')
  assert.equal(strip.hidden, false)
  assert.match(strip.textContent, /0–4/)

  handle.setError(null)
  assert.equal(strip.hidden, true)
  assert.equal(strip.textContent, '')
})

test('对话框 P155：处理中拒绝用户关闭（✕/Esc）并说明原因，解除后可关', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-busy', title: '求解', modal: true })
  const status = byClassOne(handle.root, 'bio-dialog-status')
  assert.ok(status !== undefined)
  assert.equal(status.getAttribute('role'), 'status')

  handle.setBusy(true, '正在求解 3 个工况')
  assert.equal(stub(handle.root).classList.contains('is-busy'), true)
  assert.equal(handle.root.getAttribute('aria-busy'), 'true')
  assert.equal(status.hidden, false)
  assert.match(status.textContent, /正在求解 3 个工况/)

  // ✕ 点击被拒绝，并换成"完成前不能关闭"的说明
  byClassOne(handle.root, 'bio-dialog-close')?.dispatch('click')
  assert.deepEqual([...listDialogs()], ['p155-busy'], '处理中 ✕ 不关窗')
  assert.match(status.textContent, /完成前不能关闭/)

  // Esc 同样被拒绝，且这次 Esc 不落到下层（防止顺手关掉设置抽屉）
  const esc = harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], ['p155-busy'], '处理中 Esc 不关窗')
  assert.equal(esc.defaultPrevented, true, 'Esc 被吞掉')

  handle.setBusy(false)
  assert.equal(stub(handle.root).classList.contains('is-busy'), false)
  assert.equal(status.hidden, true, '解除处理中，状态条收起')
  handle.close()
  assert.deepEqual([...listDialogs()], [])
})

test('对话框 P155：closeOnEscape:false 时 Esc 不关窗（也不往下层传）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'p155-no-esc', title: '求解日志', closeOnEscape: false })
  const event = harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], ['p155-no-esc'])
  assert.equal(event.defaultPrevented, true)
})

test('对话框 P155：遮罩点击默认不关窗，closeOnBackdrop:true 才关', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  openDialog({ id: 'p155-backdrop-off', title: '导入', modal: true })
  byClassOne(harness.container, 'bio-dialog-backdrop')?.dispatch('click')
  assert.deepEqual([...listDialogs()], ['p155-backdrop-off'], '默认不关（表单填一半不丢）')
  closeDialog('p155-backdrop-off')

  openDialog({ id: 'p155-backdrop-on', title: '确认删除', modal: true, closeOnBackdrop: true })
  byClassOne(harness.container, 'bio-dialog-backdrop')?.dispatch('click')
  assert.deepEqual([...listDialogs()], [], '显式允许时点遮罩关窗')
})

test('对话框 P155：focusInitial 把焦点给正文第一个字段，而不是 ✕', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-focus', title: '新建组' })
  const name = harness.doc.createElement('input')
  const other = harness.doc.createElement('input')
  stub(handle.body).append(name, other)
  handle.focusInitial()
  assert.equal(harness.doc.activeElement, name)

  // 关闭按钮永远不是初始焦点目标
  assert.notEqual(harness.doc.activeElement, byClassOne(handle.root, 'bio-dialog-close'))
})

test('对话框 P155：initialFocus:primary 聚焦页脚主按钮（确认框没有输入）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-focus-primary', title: '解锁', initialFocus: 'primary' })
  const cancel = harness.doc.createElement('button')
  const primary = harness.doc.createElement('button')
  primary.className = 'bio-ui-btn bio-ui-btn--primary'
  stub(handle.footer).append(cancel, primary)
  handle.focusInitial()
  assert.equal(harness.doc.activeElement, primary)
})

test('对话框 P155：initialFocus:none 不动焦点', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-focus-none', title: '日志', initialFocus: 'none' })
  const input = harness.doc.createElement('input')
  stub(handle.body).append(input)
  harness.doc.activeElement = null
  handle.focusInitial()
  assert.equal(harness.doc.activeElement, null)
})

test('对话框 P155：setOnSubmit 让 Enter 提交；多行文本/按钮里的 Enter 不拦', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({ id: 'p155-enter', title: '新建', size: 'compact' })
  const input = harness.doc.createElement('input')
  const textarea = harness.doc.createElement('textarea')
  const button = harness.doc.createElement('button')
  stub(handle.body).append(input, textarea, button)

  let submits = 0
  handle.setOnSubmit(() => {
    submits += 1
  })

  const inInput = stub(handle.root).dispatch('keydown', { key: 'Enter', target: input })
  assert.equal(submits, 1)
  assert.equal(inInput.defaultPrevented, true)

  stub(handle.root).dispatch('keydown', { key: 'Enter', target: textarea })
  assert.equal(submits, 1, '多行文本的 Enter 是换行')
  stub(handle.root).dispatch('keydown', { key: 'Enter', target: button })
  assert.equal(submits, 1, '按钮的 Enter 是它自己的动作，不重复提交')

  handle.setOnSubmit(null)
  stub(handle.root).dispatch('keydown', { key: 'Enter', target: input })
  assert.equal(submits, 1, '注销后不再提交')
})

// ── P155：统一消息对话框（confirm / prompt / alert 替代浏览器原生弹窗） ──

/** 从窗口里找带指定类名的第一个按钮（消息框页脚两个按钮的定位）。 */
function buttonsOf(node: unknown): StubElement[] {
  return allElements(node).filter((element) => element.tagName === 'BUTTON')
}

test('confirmDialog：确认 → true；页脚是「取消」在左、「确定」在右', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const promise = confirmDialog({
    title: '删除荷载样式',
    message: '删除「恒载」后，引用它的 3 个工况会变成空引用。',
    detail: '可以用撤销恢复。',
    confirmLabel: '删除',
  })
  const dialog = byClass(harness.container, 'bio-dialog')[0]
  assert.ok(dialog !== undefined)
  assert.equal(dialog.getAttribute('role'), 'dialog')
  assert.equal(dialog.getAttribute('aria-modal'), 'true', '消息框必须是模态')
  assert.equal(dialog.classList.contains('bio-dialog--compact'), true, '确认框用 compact 档')

  // 正文：问题 + 后果说明，标题不重复正文
  const text = byClassOne(dialog, 'bio-message-text')
  assert.match(text?.textContent ?? '', /3 个工况会变成空引用/)
  const detail = byClassOne(dialog, 'bio-message-detail')
  assert.match(detail?.textContent ?? '', /可以用撤销恢复/)

  // 页脚顺序：取消在左、主操作在右
  const footerButtons = buttonsOf(byClassOne(dialog, 'bio-message-actions'))
  assert.equal(footerButtons.length, 2)
  assert.match(footerButtons[0]?.textContent ?? '', /取消/)
  assert.match(footerButtons[1]?.textContent ?? '', /删除/)
  assert.equal(harness.doc.activeElement, footerButtons[1], '初始焦点在主操作，不是 ✕')

  footerButtons[1]?.dispatch('click')
  assert.equal(await promise, true)
  assert.deepEqual([...listDialogs()], [], '结算后窗口关闭')
})

test('confirmDialog：tone=danger 用 danger 主按钮；取消/Esc 都结算 false', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const danger = confirmDialog({
    title: '删除组',
    message: '删除 2 个组',
    tone: 'danger',
    confirmLabel: '删除',
  })
  const dialog = byClass(harness.container, 'bio-dialog')[0]
  const footerButtons = buttonsOf(byClassOne(dialog, 'bio-message-actions'))
  assert.equal(
    footerButtons[1]?.classList.contains('bio-ui-btn--danger'),
    true,
    '不可逆操作用 danger 变体（红描边）',
  )
  footerButtons[0]?.dispatch('click')
  assert.equal(await danger, false)

  // Esc = 取消
  const escaped = confirmDialog({ title: '放弃更改', message: '确定放弃？' })
  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(await escaped, false)
  assert.deepEqual([...listDialogs()], [])
})

test('confirmDialog：打开者记录焦点，关闭后焦点回到它', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const opener = harness.doc.createElement('button')
  stub(harness.container).append(opener)
  opener.focus()
  assert.equal(harness.doc.activeElement, opener)

  const promise = confirmDialog({ title: '确认', message: '继续？' })
  assert.notEqual(harness.doc.activeElement, opener, '打开时焦点进对话框')
  byClass(harness.container, 'bio-dialog')[0]
  const footerButtons = buttonsOf(byClassOne(byClass(harness.container, 'bio-dialog')[0], 'bio-message-actions'))
  footerButtons[1]?.dispatch('click')
  await promise
  assert.equal(harness.doc.activeElement, opener, '关闭后焦点回到打开它的控件')
})

test('promptDialog：Enter 提交返回值；校验失败就地报错、不关窗', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const promise = promptDialog({
    title: '重命名工况',
    label: '名称',
    value: '恒载',
    validate: (value) => (value.trim() === '' ? '名称不能为空' : null),
  })
  const dialog = byClass(harness.container, 'bio-dialog')[0]
  const input = allElements(dialog).find((element) => element.tagName === 'INPUT')
  assert.ok(input !== undefined)
  assert.equal(harness.doc.activeElement, input, '输入框拿初始焦点')

  if (input === undefined) throw new Error('prompt 应该有输入框')
  input.value = '  '
  const enter = stub(dialog).dispatch('keydown', { key: 'Enter', target: input })
  assert.equal(enter.defaultPrevented, true, 'Enter 被当成提交')
  await Promise.resolve()
  const error = byClassOne(dialog, 'bio-dialog-error')
  assert.equal(error?.hidden, false, '校验失败就地显示错误')
  assert.match(error?.textContent ?? '', /名称不能为空/)
  assert.deepEqual([...listDialogs()], ['bio-ui.message.prompt'], '校验失败不关窗')

  input.value = '恒载 2'
  stub(dialog).dispatch('keydown', { key: 'Enter', target: input })
  assert.equal(await promise, '恒载 2')
  assert.equal(byClassOne(harness.container, 'bio-dialog'), undefined)
})

test('promptDialog：取消结算 null（与空字符串区分）', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const promise = promptDialog({ title: '新建组', label: '组名' })
  const dialog = byClass(harness.container, 'bio-dialog')[0]
  const footerButtons = buttonsOf(byClassOne(dialog, 'bio-message-actions'))
  footerButtons[0]?.dispatch('click')
  assert.equal(await promise, null)

  const empty = promptDialog({ title: '新建组', label: '组名' })
  const dialog2 = byClass(harness.container, 'bio-dialog')[0]
  const input = allElements(dialog2).find((element) => element.tagName === 'INPUT')
  if (input === undefined) throw new Error('prompt 应该有输入框')
  input.value = ''
  buttonsOf(byClassOne(dialog2, 'bio-message-actions'))[1]?.dispatch('click')
  assert.equal(await empty, '', '空串是用户真的填了空')
})

test('alertDialog：只有一个「确定」，Esc 也结算', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  let done = false
  const promise = alertDialog({ title: '求解失败', message: '模型有 3 个错误，先修正再求解。' }).then(
    () => {
      done = true
    },
  )
  const dialog = byClass(harness.container, 'bio-dialog')[0]
  const footerButtons = buttonsOf(byClassOne(dialog, 'bio-message-actions'))
  assert.equal(footerButtons.length, 1, '告知框只有一个按钮')
  assert.match(footerButtons[0]?.textContent ?? '', /确定/)

  harness.doc.dispatch('keydown', { key: 'Escape' })
  await promise
  assert.equal(done, true)
  assert.deepEqual([...listDialogs()], [])
})

test('对话框 P155：onBeforeClose 返回 Promise —— 等待期间保持打开，true 才关', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  let answer: ((value: boolean) => void) | null = null

  const handle = openDialog({
    id: 'async-guard',
    title: '未保存',
    onBeforeClose: () =>
      new Promise<boolean>((resolve) => {
        answer = resolve
      }),
  })

  handle.close()
  assert.deepEqual([...listDialogs()], ['async-guard'], '等待答复期间不关窗')
  assert.equal(stub(handle.root).classList.contains('is-busy'), true, '等待期间标为处理中')

  // 等待期间重复关闭：不会再排一个确认，也不关窗
  handle.close()
  assert.deepEqual([...listDialogs()], ['async-guard'])

  // 断言安全：守卫执行时一定把 resolve 写进了 answer；TS 看不到闭包里的赋值。
  const reply = answer as ((value: boolean) => void) | null
  reply?.(true)
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual([...listDialogs()], [], 'resolve true 之后关闭')
})

test('对话框 P155：onBeforeClose Promise resolve false 时保持打开', async (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const handle = openDialog({
    id: 'async-guard-no',
    title: '未保存',
    onBeforeClose: async () => false,
  })
  handle.close()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual([...listDialogs()], ['async-guard-no'])
  assert.equal(stub(handle.root).classList.contains('is-busy'), false, '答复后解除处理中')
})

test('对话框 P155：视口变小时窗口完整回到视口（fitDialogGeometry 纯函数）', () => {
  const fitted = fitDialogGeometry(
    { left: 900, top: 600, width: 900, height: 660 },
    { width: 1024, height: 768 },
  )
  assert.equal(fitted.width, 900)
  assert.equal(fitted.height, 660)
  assert.equal(fitted.left, 124, '右边缘贴住视口（1024-900）')
  assert.equal(fitted.top, 108, '下边缘贴住视口（768-660）')

  // 比视口还大的窗口：缩到视口（至少 DIALOG_MIN_SIZE）。
  const shrunk = fitDialogGeometry(
    { left: 50, top: 50, width: 1600, height: 1200 },
    { width: 1024, height: 768 },
  )
  assert.equal(shrunk.width, 1024)
  assert.equal(shrunk.height, 768)
  assert.equal(shrunk.left, 0)
  assert.equal(shrunk.top, 0)

  // 畸形输入不抛：退回最小尺寸 / 默认视口。
  const broken = fitDialogGeometry(
    { left: Number.NaN, top: Number.POSITIVE_INFINITY, width: -1, height: Number.NaN },
    { width: Number.NaN, height: 0 },
  )
  assert.ok(Number.isFinite(broken.left) && Number.isFinite(broken.top))
  assert.ok(broken.width >= 200 && broken.height >= 160)
})

test('对话框（A4）：关闭后焦点回到打开它的控件', (t) => {
  const harness = createHarness()
  cleanup(t, harness)

  const opener = harness.doc.createElement('button')
  stub(harness.container).append(opener)
  opener.focus()
  const handle = openDialog({ id: 'p324.focus-return', title: '定义截面' })
  assert.notEqual(harness.doc.activeElement, opener, '打开时焦点进对话框')
  handle.close()
  assert.equal(harness.doc.activeElement, opener, '关闭后焦点回到触发控件')
})


/* ── 高度自适应 / 统一内边距（UI 七条原则） ──────────────────── */

test('对话框：高度 auto 包内容——不写内联 height，body 滚动、footer 不随内容滚走', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const handle = openDialog({ id: 'auto-height', title: '定义材料' })
  assert.equal(stub(handle.root).style.getPropertyValue('height'), '', 'auto 不写内联高度')
  assert.match(DIALOG_STYLES, /\.bio-dialog \{[^}]*height: auto/)
  assert.match(DIALOG_STYLES, /\.bio-dialog \{[^}]*min-height: 160px/)
  assert.match(DIALOG_STYLES, /\.bio-dialog \{[^}]*max-height: 88vh/)
  // 长内容在 body 内滚动；footer 是 body 的兄弟（不参与滚动）。
  assert.match(DIALOG_STYLES, /\.bio-dialog-body \{[^}]*overflow: auto/)
  assert.match(DIALOG_STYLES, /\.bio-dialog-footer \{[^}]*flex: 0 0 44px/)
})

test('对话框：layout store 里记过的固定高度优先于 auto', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  // 旧版本/用户显式定过的尺寸：没有 autoHeight 标记，打开时应钉住这个高度。
  harness.layout.setDialogGeometry('remember-fixed', {
    left: 120,
    top: 80,
    width: 640,
    height: 500,
  })
  const handle = openDialog({ id: 'remember-fixed', title: '定义截面' })
  assert.equal(stub(handle.root).style.getPropertyValue('width'), '640px')
  assert.equal(stub(handle.root).style.getPropertyValue('height'), '500px')
  assert.equal(stub(handle.root).style.getPropertyValue('left'), '120px')
})

test('对话框：记忆里的 autoHeight 不被当成固定高度（继续随内容伸缩）', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  harness.layout.setDialogGeometry('remember-auto', {
    left: 100,
    top: 60,
    width: 720,
    height: 420,
    autoHeight: true,
  })
  const handle = openDialog({ id: 'remember-auto', title: '定义截面' })
  assert.equal(stub(handle.root).style.getPropertyValue('width'), '720px')
  assert.equal(stub(handle.root).style.getPropertyValue('left'), '100px')
  assert.equal(
    stub(handle.root).style.getPropertyValue('height'),
    '',
    'autoHeight 记忆只保留位置/宽度，高度继续 auto',
  )
})

test('对话框：统一内边距 --bio-dialog-padding 覆盖 header/body/error/status/footer', () => {
  for (const selector of [
    'bio-dialog-header',
    'bio-dialog-body',
    'bio-dialog-error',
    'bio-dialog-status',
    'bio-dialog-footer',
  ]) {
    const rule = new RegExp(`\\.${selector} \\{[^}]*var\\(--bio-dialog-padding\\)`)
    assert.match(DIALOG_STYLES, rule, `${selector} 的水平内边距必须用统一 token`)
  }
  // header / footer 上下用 space-2（8px）。
  assert.match(
    DIALOG_STYLES,
    /\.bio-dialog-header \{[^}]*padding: var\(--bio-space-1\) var\(--bio-dialog-padding\)/,
  )
  assert.match(
    DIALOG_STYLES,
    /\.bio-dialog-footer \{[^}]*padding: var\(--bio-space-2\) var\(--bio-dialog-padding\)/,
  )
})


test('对话框：tooltip 打开时 Esc 先关 tooltip，不误关对话框', (t) => {
  const harness = createHarness()
  cleanup(t, harness)
  const handle = openDialog({ id: 'esc-tooltip', title: '定义材料' })
  const field = Field(
    { label: '弹性模量', help: '按材料规范取值' },
    { doc: harness.doc as unknown as Document },
  )
  stub(handle.body).append(stub(field.element))
  const button = field.helpButton
  assert.ok(button !== null && field.helpTooltip !== null)

  stub(button).dispatch('click')
  assert.equal(field.helpTooltip?.visible, true)

  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.equal(field.helpTooltip?.visible, false, '第一次 Esc 只收起 tooltip')
  assert.deepEqual([...listDialogs()], ['esc-tooltip'], '对话框必须还在')

  harness.doc.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual([...listDialogs()], [], '第二次 Esc 才关对话框')
  field.destroy()
})

test('对话框（B3-L12）：autoHeight 对话框拖动改变 top 时实时重算 max-height', (t) => {
  const harness = createHarness({ viewport: { width: 1000, height: 800 } })
  cleanup(t, harness)

  const auto = openDialog({ id: 'drag-auto-max-height', title: '自动高度' })
  const header = byClassOne(auto.root, 'bio-dialog-header')
  assert.ok(header !== undefined)

  const style = stub(auto.root).style
  const startTop = Number(style.getPropertyValue('top').replace('px', ''))
  assert.equal(style.getPropertyValue('max-height'), `${Math.max(DIALOG_MIN_SIZE.height, 800 - startTop - 8)}px`)

  header.dispatch('mousedown', { clientX: 200, clientY: 200, button: 0 })
  // 向下拖 200px：可用高度变小
  harness.doc.dispatch('mousemove', { clientX: 200, clientY: 400 })
  const downTop = startTop + 200
  assert.equal(style.getPropertyValue('top'), `${downTop}px`)
  assert.equal(style.getPropertyValue('max-height'), `${800 - downTop - 8}px`)

  // 拖到视口底部附近：max-height 夹在 DIALOG_MIN_SIZE.height（160px）
  harness.doc.dispatch('mousemove', { clientX: 200, clientY: 200 + (760 - startTop) })
  assert.equal(style.getPropertyValue('max-height'), `${DIALOG_MIN_SIZE.height}px`)

  // 拖回顶部附近：max-height 随剩余空间增大
  harness.doc.dispatch('mousemove', { clientX: 200, clientY: 200 - (startTop - 20) })
  assert.equal(style.getPropertyValue('top'), '20px')
  assert.equal(style.getPropertyValue('max-height'), `${800 - 20 - 8}px`)
  harness.doc.dispatch('mouseup')

  // 定高对话框拖动不写 max-height
  const fixed = openDialog({ id: 'drag-fixed-no-max-height', title: '固定高度', height: 400 })
  const fixedHeader = byClassOne(fixed.root, 'bio-dialog-header')
  assert.ok(fixedHeader !== undefined)
  fixedHeader.dispatch('mousedown', { clientX: 200, clientY: 200, button: 0 })
  harness.doc.dispatch('mousemove', { clientX: 200, clientY: 320 })
  harness.doc.dispatch('mouseup')
  assert.equal(stub(fixed.root).style.getPropertyValue('max-height'), '')
})
