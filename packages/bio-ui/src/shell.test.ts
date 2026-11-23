import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LAYOUT_STORAGE_KEY, createMemoryLayoutStore } from './layout.ts'
import type { ShellLayoutStore } from './layout.ts'
import { createShell } from './shell.ts'
import type { PanelContext, Shell, SlotId, SlotLayout } from './types.ts'

/**
 * 外壳测试用的最小 DOM 替身。
 *
 * 只实现外壳真正用到的 API：创建元素、class/style/dataset、append/insertBefore、
 * textContent、事件派发。刻意**不**实现 innerHTML/querySelector——外壳也不该用它们
 * （面板内容由插件渲染，外壳只需要拿着元素引用）；替身比真实 DOM 少功能，
 * 外壳一旦悄悄用了没实现的 API，测试会以 TypeError 失败，而不是浏览器里才崩。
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

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  append(...nodes: Array<StubElement | StubText | string>): void {
    for (const node of nodes) {
      const child =
        typeof node === 'string' ? new StubText(node, this.ownerDocument) : node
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

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  dispatch(type: string, props: Record<string, unknown> = {}): void {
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
  private readonly listeners = new Map<string, Listener[]>()

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this)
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

  dispatch(type: string, props: Record<string, unknown> = {}): void {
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
  }
}

// ── 查询辅助 ──────────────────────────────────────────────────

function allElements(node: StubElement): StubElement[] {
  const result: StubElement[] = []
  const visit = (current: StubElement | StubText): void => {
    if (current instanceof StubElement) {
      result.push(current)
      for (const child of current.childNodes) visit(child)
    }
  }
  visit(node)
  return result
}

function byClass(node: StubElement, className: string): StubElement[] {
  return allElements(node).filter((element) => element.classList.contains(className))
}

function byClassOne(node: StubElement, className: string): StubElement | undefined {
  return byClass(node, className)[0]
}

function slotRoot(root: StubElement, slotId: string): StubElement {
  const slot = byClassOne(root, `bio-slot-${slotId}`)
  assert.ok(slot !== undefined, `找不到槽位 ${slotId}`)
  return slot
}

function slotBody(root: StubElement, slotId: string): StubElement {
  const slot = slotRoot(root, slotId)
  const body = byClassOne(slot, 'bio-slot-body')
  assert.ok(body !== undefined, `槽位 ${slotId} 没有 body`)
  return body
}

function isHidden(element: StubElement): boolean {
  return element.classList.contains('is-hidden')
}

interface Harness {
  readonly doc: StubDocument
  readonly root: StubElement
  readonly shell: Shell
  readonly store: ShellLayoutStore
}

/** 建一个外壳实例；root 是替身，断言安全由 createShell 只用这些 API 保证。 */
function createHarness(
  options: {
    store?: ShellLayoutStore
    title?: string
    slotLayout?: Partial<Record<SlotId, SlotLayout>>
  } = {},
): Harness {
  const doc = new StubDocument()
  const root = doc.createElement('div')
  const store = options.store ?? createMemoryLayoutStore()
  const shell = createShell({
    root: root as unknown as HTMLElement,
    layoutStore: store,
    title: options.title ?? 'bio',
    ...(options.slotLayout !== undefined ? { slotLayout: options.slotLayout } : {}),
  })
  return { doc, root, shell, store }
}

/** 无副作用地挂一个面板（正文写 text）。 */
function textPanel(
  id: string,
  slot: 'left' | 'main' | 'right' | 'bottom' | 'ai',
  text: string,
): Parameters<Shell['registerPanel']>[0] {
  return {
    id,
    slot,
    title: text,
    mount(container) {
      container.textContent = text
      return () => {}
    },
  }
}

function captureConsole(method: 'warn' | 'error'): { messages: string[]; restore: () => void } {
  const original = console[method]
  const messages: string[] = []
  console[method] = (...args: unknown[]) => {
    messages.push(args.map((arg) => String(arg)).join(' '))
  }
  return {
    messages,
    restore: () => {
      console[method] = original
    },
  }
}

// ── 槽位 ──────────────────────────────────────────────────────

test('槽位：五个槽位都能注册；没有 left 面板时左栏自动隐藏', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.main', 'main', '画布'))
  shell.registerPanel(textPanel('plug.right', 'right', '属性'))

  assert.equal(isHidden(slotRoot(root, 'left')), true, '没有结构树面板时左栏不该留空条')
  assert.equal(isHidden(slotRoot(root, 'right')), false)
  assert.equal(isHidden(slotRoot(root, 'bottom')), true, '底栏没有面板也自动隐藏')
  assert.equal(isHidden(slotRoot(root, 'main')), false)
})

test('槽位：left 面板注册后左栏出现，注销后自动隐藏', () => {
  const { root, shell } = createHarness()
  const off = shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))

  assert.equal(isHidden(slotRoot(root, 'left')), false)
  assert.match(slotBody(root, 'left').textContent, /结构树/)

  off()
  assert.equal(isHidden(slotRoot(root, 'left')), true)
})

test('槽位：多个 left 面板用活动栏切换（同一时刻只挂一个）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  shell.registerPanel(textPanel('plug.materials', 'left', '材料'))

  const activity = byClassOne(root, 'bio-left-activity')
  assert.ok(activity !== undefined)
  const buttons = byClass(activity, 'bio-left-tab')
  assert.equal(buttons.length, 2)
  // 第一个注册的面板先激活；另一个此时不该同时挂载
  assert.match(slotBody(root, 'left').textContent, /结构树/)
  assert.doesNotMatch(slotBody(root, 'left').textContent, /材料/)

  const materials = buttons.find((button) => button.textContent.includes('材料'))
  assert.ok(materials !== undefined)
  materials.dispatch('click')
  assert.match(slotBody(root, 'left').textContent, /材料/)
  assert.doesNotMatch(slotBody(root, 'left').textContent, /结构树/)
})

test('槽位：只有一个 left 面板时不画活动栏（设计稿左栏直接是树）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  const activity = byClassOne(root, 'bio-left-activity')
  assert.equal(activity?.style.display, 'none')
})

test('槽位：openPanel 会展开被折叠的槽位并切换活动面板', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))
  shell.registerPanel(textPanel('plug.results', 'right', '结果'))

  shell.setSlotVisible('right', false)
  assert.equal(isHidden(slotRoot(root, 'right')), true)

  shell.openPanel('plug.results')
  assert.equal(isHidden(slotRoot(root, 'right')), false)
  assert.match(slotBody(root, 'right').textContent, /结果/)
})

test('槽位：setSlotVisible 折叠底栏并持久化；新外壳读到同一状态', () => {
  const store = createMemoryLayoutStore()
  const first = createHarness({ store })
  first.shell.registerPanel(textPanel('plug.tables', 'bottom', '构件表'))
  assert.equal(isHidden(slotRoot(first.root, 'bottom')), false)

  first.shell.setSlotVisible('bottom', false)
  assert.equal(isHidden(slotRoot(first.root, 'bottom')), true)
  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as { collapsed: Record<string, boolean> }
  assert.equal(persisted.collapsed['bottom'], true)

  const second = createHarness({ store })
  second.shell.registerPanel(textPanel('plug.tables', 'bottom', '构件表'))
  assert.equal(isHidden(slotRoot(second.root, 'bottom')), true, '刷新后底栏保持折叠')
})

test('槽位：状态栏开关点击可折叠/展开槽位', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))

  const toggles = byClass(root, 'bio-status-toggle')
  const rightToggle = toggles.find((element) => element.textContent === '右栏')
  assert.ok(rightToggle !== undefined)

  rightToggle.dispatch('click')
  assert.equal(isHidden(slotRoot(root, 'right')), true)
  rightToggle.dispatch('click')
  assert.equal(isHidden(slotRoot(root, 'right')), false)
})

test('槽位：尺寸持久化值应用到 CSS 变量（宽 300 / 380 / 高 200）', () => {
  const store = createMemoryLayoutStore()
  store.set(LAYOUT_STORAGE_KEY, JSON.stringify({ left: 300, right: 380, bottom: 200 }))
  const { root } = createHarness({ store })

  const shellEl = byClassOne(root, 'bio-shell')
  assert.ok(shellEl !== undefined)
  assert.equal(shellEl.style.getPropertyValue('--bio-left-width'), '300px')
  assert.equal(shellEl.style.getPropertyValue('--bio-right-width'), '380px')
  assert.equal(shellEl.style.getPropertyValue('--bio-bottom-height'), '200px')
})

// ── 快捷键 ────────────────────────────────────────────────────

test('快捷键：F9 切左栏、F10 切底栏、F11 切右栏；再按展开', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  shell.registerPanel(textPanel('plug.tables', 'bottom', '构件表'))
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))

  doc.dispatch('keydown', { key: 'F9' })
  assert.equal(isHidden(slotRoot(root, 'left')), true)
  doc.dispatch('keydown', { key: 'F9' })
  assert.equal(isHidden(slotRoot(root, 'left')), false)

  doc.dispatch('keydown', { key: 'F10' })
  assert.equal(isHidden(slotRoot(root, 'bottom')), true)
  doc.dispatch('keydown', { key: 'F11' })
  assert.equal(isHidden(slotRoot(root, 'right')), true)
})

test('快捷键：F5 留给"求解"，外壳不绑定（按键不改变布局）', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))

  doc.dispatch('keydown', { key: 'F5' })
  assert.equal(isHidden(slotRoot(root, 'left')), false)
})

test('快捷键：没有面板的槽位按键不动作（不凭空展开空栏）', () => {
  const { doc, root } = createHarness()
  doc.dispatch('keydown', { key: 'F10' })
  assert.equal(isHidden(slotRoot(root, 'bottom')), true)
})

test('快捷键：销毁外壳后监听器注销，按键不再改变布局', () => {
  const { doc, root, shell, store } = createHarness()
  shell.registerPanel(textPanel('plug.tables', 'bottom', '构件表'))
  shell.destroy()

  const before = store.get(LAYOUT_STORAGE_KEY)
  doc.dispatch('keydown', { key: 'F10' })
  assert.equal(store.get(LAYOUT_STORAGE_KEY), before)
  assert.equal(root.textContent, '')
})

// ── 组合点（regions） ────────────────────────────────────────

test('区域：贡献先注册、宿主面板后注册 → 挂载时贡献已同步渲染', () => {
  const { root, shell } = createHarness()
  shell.registerRegionContribution({
    to: 'results.sections',
    id: 'plug.extra',
    order: 10,
    render(container) {
      container.textContent = '附加区'
      return () => {}
    },
  })

  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      container.append(context.region('results.sections'))
      return () => {}
    },
  })

  assert.match(slotBody(root, 'bottom').textContent, /附加区/)
})

test('区域：宿主先注册、贡献后注册 → 贡献立刻挂进去', () => {
  const { root, shell } = createHarness()
  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      container.append(context.region('results.sections'))
      return () => {}
    },
  })

  shell.registerRegionContribution({
    to: 'results.sections',
    id: 'plug.extra',
    render(container) {
      container.textContent = '后到的贡献'
      return () => {}
    },
  })

  assert.match(slotBody(root, 'bottom').textContent, /后到的贡献/)
})

test('区域：多个贡献按 order 排序挂载', () => {
  const { root, shell } = createHarness()
  for (const [id, order, text] of [
    ['plug.c', 30, '第三'],
    ['plug.a', 10, '第一'],
    ['plug.b', 20, '第二'],
  ] as const) {
    shell.registerRegionContribution({
      to: 'results.columns',
      id,
      order,
      render(container) {
        const item = container.ownerDocument.createElement('span')
        item.textContent = text
        container.append(item)
        return () => {}
      },
    })
  }

  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.columns'],
    mount(container, context) {
      container.append(context.region('results.columns'))
      return () => {}
    },
  })

  const body = slotBody(root, 'bottom')
  assert.match(body.textContent, /第一第二第三/)
})

test('区域：宿主面板卸载时区域贡献全部卸载，宿主再挂回来时恢复', () => {
  const { root, shell } = createHarness()
  let mounts = 0
  let unmounts = 0
  shell.registerRegionContribution({
    to: 'results.sections',
    id: 'plug.extra',
    render(container) {
      mounts += 1
      container.textContent = '贡献'
      return () => {
        unmounts += 1
      }
    },
  })
  const off = shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      container.append(context.region('results.sections'))
      return () => {}
    },
  })

  assert.equal(mounts, 1)
  off()
  assert.equal(unmounts, 1, '宿主卸载必须带走区域贡献')
  assert.doesNotMatch(slotBody(root, 'bottom').textContent, /贡献/)

  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      container.append(context.region('results.sections'))
      return () => {}
    },
  })
  assert.equal(mounts, 2, '贡献仍注册着，宿主回来时应重新挂载')
})

test('区域：context.setData 用新数据重挂贡献', () => {
  const { root, shell } = createHarness()
  const seen: unknown[] = []
  shell.registerRegionContribution({
    to: 'results.sections',
    id: 'plug.extra',
    render(container, context) {
      seen.push(context.data)
      container.textContent = JSON.stringify(context.data)
      return () => {}
    },
  })

  const captured: { context: PanelContext | null } = { context: null }
  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      captured.context = context
      container.append(context.region('results.sections'))
      return () => {}
    },
  })

  assert.deepEqual(seen, [undefined])
  const context = captured.context
  assert.ok(context !== null)
  context.setData({ max: 2 })
  assert.deepEqual(seen, [undefined, { max: 2 }])
  assert.match(slotBody(root, 'bottom').textContent, /max/)
})

test('区域：面板未声明就调用 region() → 挂载失败被隔离并显示原因', () => {
  const capture = captureConsole('error')
  try {
    const { root, shell } = createHarness()
    shell.registerPanel({
      id: 'plug.broken',
      slot: 'bottom',
      title: '坏面板',
      mount(container, context) {
        context.region('not.declared')
        return () => {}
      },
    })
    assert.match(slotBody(root, 'bottom').textContent, /挂载失败/)
    assert.match(slotBody(root, 'bottom').textContent, /未声明区域/)
  } finally {
    capture.restore()
  }
})

test('区域：异步晚到的 setData 在面板卸载后被忽略（不抛错）', () => {
  const { shell } = createHarness()
  const captured: { context: PanelContext | null } = { context: null }
  const off = shell.registerPanel({
    id: 'plug.async',
    slot: 'right',
    title: '异步',
    regions: ['async.sections'],
    mount(_container, context) {
      captured.context = context
      return () => {}
    },
  })

  off()
  const context = captured.context
  assert.ok(context !== null)
  assert.doesNotThrow(() => context.setData({ late: true }))
})

// ── 兼容与错误处理 ───────────────────────────────────────────

test('兼容：无点面板 id 自动加 legacy. 前缀并告警，openPanel 仍可用原 id', () => {
  const capture = captureConsole('warn')
  try {
    const { root, shell } = createHarness()
    shell.registerPanel({
      id: 'struct-workbench-model-tree',
      slot: 'left',
      title: '模型树',
      mount(container) {
        container.textContent = '模型树'
        return () => {}
      },
    })
    assert.equal(capture.messages.length, 1)
    assert.match(capture.messages[0]!, /legacy\./)

    shell.openPanel('struct-workbench-model-tree')
    assert.match(slotBody(root, 'left').textContent, /模型树/)
  } finally {
    capture.restore()
  }
})

test('契约：带点但格式坏的面板 id → 抛错（不是悄悄兜底）', () => {
  const { shell } = createHarness()
  assert.throws(
    () => shell.registerPanel(textPanel('bad..id', 'main', 'x')),
    /不是 <plugin-id>\.<name> 形式/,
  )
  assert.throws(
    () => shell.registerPanel(textPanel('', 'main', 'x')),
    /不能为空/,
  )
})

test('契约：未知槽位抛错；重复面板 id 抛错；重复区域声明抛错', () => {
  const { shell } = createHarness()
  assert.throws(
    () =>
      shell.registerPanel({
        ...textPanel('plug.x', 'main', 'x'),
        slot: 'nowhere' as never,
      }),
    /槽位未知/,
  )

  shell.registerPanel(textPanel('plug.dup', 'right', '属性'))
  assert.throws(() => shell.registerPanel(textPanel('plug.dup', 'right', '复制')), /面板 id 重复/)

  assert.throws(
    () =>
      shell.registerPanel({
        id: 'plug.regions',
        slot: 'bottom',
        title: '重复区域',
        regions: ['a.b', 'a.b'],
        mount: () => () => {},
      }),
    /重复声明区域/,
  )
})

test('契约：面板 mount 抛错被隔离，槽位显示原因且其他面板不受影响', () => {
  const capture = captureConsole('error')
  try {
    const { root, shell } = createHarness()
    shell.registerPanel({
      id: 'plug.boom',
      slot: 'right',
      title: '会炸',
      mount() {
        throw new Error('内部错误')
      },
    })
    shell.registerPanel(textPanel('plug.ok', 'bottom', '正常面板'))

    assert.match(slotBody(root, 'right').textContent, /挂载失败/)
    assert.match(slotBody(root, 'right').textContent, /内部错误/)
    assert.match(slotBody(root, 'bottom').textContent, /正常面板/)
  } finally {
    capture.restore()
  }
})

test('AI 槽：不画标签栏、常驻；面板内容由插件渲染', () => {
  const { doc, root, shell } = createHarness()
  const aiRoot = slotRoot(root, 'ai')
  const placeholder = byClassOne(aiRoot, 'bio-ai-placeholder')
  assert.ok(placeholder !== undefined)
  assert.equal(placeholder.style.display, '', '没有 AI 面板时显示空态提示，而不是只有 ✦ 的空条')

  shell.registerPanel(textPanel('plug.ai', 'ai', '用自然语言操作…'))

  assert.equal(isHidden(aiRoot), false)
  assert.equal(byClassOne(aiRoot, 'bio-ai-star')?.textContent, '✦')
  assert.equal(placeholder.style.display, 'none', 'AI 面板挂上后空态提示让位')
  assert.match(slotBody(root, 'ai').textContent, /用自然语言操作/)
  const head = byClassOne(aiRoot, 'bio-slot-head')
  assert.equal(head?.style.display, 'none', '38px 的 AI 条不该有标签栏')

  doc.dispatch('keydown', { key: 'F9' })
  assert.equal(isHidden(aiRoot), false, 'AI 条不参与 F9 折叠')
})

test('AI 槽：setSlotVisible 可临时隐藏（app.js 暴露的开关）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.ai', 'ai', 'AI'))
  shell.setSlotVisible('ai', false)
  assert.equal(isHidden(slotRoot(root, 'ai')), true)
  shell.setSlotVisible('ai', true)
  assert.equal(isHidden(slotRoot(root, 'ai')), false)
})

test('工作区切换：活动面板重挂，区域贡献按新工作区重建', () => {
  const { shell } = createHarness()
  const contexts: Array<string | null> = []
  let mounts = 0

  shell.registerRegionContribution({
    to: 'results.sections',
    id: 'plug.extra',
    render(_container, context) {
      contexts.push(context.workspaceId)
      return () => {}
    },
  })
  shell.registerPanel({
    id: 'plug.results',
    slot: 'bottom',
    title: '结果',
    regions: ['results.sections'],
    mount(container, context) {
      mounts += 1
      container.append(context.region('results.sections'))
      return () => {}
    },
  })

  shell.setWorkspaces([
    { id: 'ws-a', name: '工作区 A' },
    { id: 'ws-b', name: '工作区 B' },
  ])
  shell.selectWorkspace('ws-b')

  assert.equal(mounts, 3, '设置工作区列表与切换工作区各重挂一次')
  assert.deepEqual(contexts, [null, 'ws-a', 'ws-b'], '区域上下文要跟着工作区走')
})

test('槽位：tabs 模式下右栏面板按 group 聚簇、组序取组内最小 order，标签带 data-group', () => {
  // 右栏现在默认是 stack；这条测的是 tabs 模式的聚簇规则，所以显式要 tabs
  const { root, shell } = createHarness({ slotLayout: { right: 'tabs' } })
  shell.registerPanel({
    id: 'plug.props',
    slot: 'right',
    title: '属性',
    group: 'properties',
    order: 30,
    mount: () => () => {},
  })
  shell.registerPanel({
    id: 'plug.results',
    slot: 'right',
    title: '结果',
    group: 'results',
    order: 10,
    mount: () => () => {},
  })
  shell.registerPanel({
    id: 'plug.analysis',
    slot: 'right',
    title: '分析',
    group: 'analysis',
    order: 20,
    mount: () => () => {},
  })

  const tabs = byClass(slotRoot(root, 'right'), 'bio-tab')
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ['结果', '分析', '属性'],
    '组按组内最小 order 排序（results 10 → analysis 20 → properties 30）',
  )
  assert.deepEqual(
    tabs.map((tab) => tab.dataset['group']),
    ['results', 'analysis', 'properties'],
  )
})

// ── 堆叠布局（stack） ─────────────────────────────────────────
//
// 右栏默认从"分组标签切换"改成"三段纵向堆叠"：属性/分析/结果同屏，
// "改参数 → F5 → 看结果"这条回路不被打断。下面覆盖契约的四条边界：
// 全部挂载、分区折叠持久化、组内多面板降级、以及其它槽位保持 tabs。

interface StackPanelOptions {
  readonly id: string
  readonly title: string
  readonly group?: string
  readonly order?: number
  readonly slot?: SlotId
  /** 面板正文（缺省用 title，便于断言）。 */
  readonly text?: string
  readonly onUnmount?: () => void
}

/** 堆叠测试用的最小面板：往容器里写一行文本。 */
function stackPanel(options: StackPanelOptions): Parameters<Shell['registerPanel']>[0] {
  const { id, title, group, order, slot = 'right', text = title, onUnmount } = options
  return {
    id,
    title,
    slot,
    ...(group !== undefined ? { group } : {}),
    ...(order !== undefined ? { order } : {}),
    mount(container) {
      container.textContent = text
      return () => {
        onUnmount?.()
      }
    },
  }
}

function stackSections(root: StubElement, slotId: SlotId = 'right'): StubElement[] {
  return byClass(slotRoot(root, slotId), 'bio-stack-section')
}

function sectionTitle(section: StubElement): string | undefined {
  return byClassOne(section, 'bio-stack-section-title')?.textContent
}

function sectionBodyOf(section: StubElement): StubElement {
  const body = byClassOne(section, 'bio-stack-section-body')
  assert.ok(body !== undefined, '分区没有 body')
  return body
}

test('堆叠：右栏默认 stack，属性/分析/结果三段同时挂载（不是标签切换）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const right = slotRoot(root, 'right')
  assert.equal(right.dataset['layout'], 'stack')
  assert.equal(right.classList.contains('is-stack'), true)

  const sections = stackSections(root)
  assert.equal(sections.length, 3, '三个分组 = 三段')
  assert.deepEqual(
    sections.map(sectionTitle),
    ['属性', '分析', '结果'],
    '段序取组内最小 order（properties 10 → analysis 20 → results 30）',
  )
  // 三段的面板容器同时存在，且都有内容——不是"只有一个活动标签"
  assert.deepEqual(
    sections.map((section) => sectionBodyOf(section).textContent),
    ['属性', '分析', '结果'],
  )
  assert.equal(byClass(right, 'bio-stack-section-body').length, 3)
  assert.match(slotBody(root, 'right').textContent, /属性.*分析.*结果/s)

  // 分区标题行取代了槽位标签栏（设计稿右栏没有全局标签条）
  const head = byClassOne(right, 'bio-slot-head')
  assert.equal(head?.style.display, 'none')
  assert.deepEqual(
    sections.map((section) => section.dataset['group']),
    ['properties', 'analysis', 'results'],
  )
})

test('堆叠：左栏/底栏默认仍是 tabs，一次只挂一个；main 只有画布', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.tree', title: '结构树', slot: 'left', text: '结构树' }))
  shell.registerPanel(stackPanel({ id: 'plug.materials', title: '材料', slot: 'left', text: '材料' }))
  shell.registerPanel(stackPanel({ id: 'plug.tables', title: '构件表', slot: 'bottom', text: '构件表' }))
  shell.registerPanel(stackPanel({ id: 'plug.nodes', title: '结点表', slot: 'bottom', text: '结点表' }))
  shell.registerPanel(stackPanel({ id: 'plug.canvas', title: '画布', slot: 'main', text: '画布' }))

  assert.equal(slotRoot(root, 'left').dataset['layout'], 'tabs')
  assert.match(slotBody(root, 'left').textContent, /结构树/)
  assert.doesNotMatch(slotBody(root, 'left').textContent, /材料/, '左栏仍靠活动栏切换')
  assert.equal(slotRoot(root, 'bottom').dataset['layout'], 'tabs')
  assert.equal(slotRoot(root, 'main').dataset['layout'], 'tabs')
  assert.equal(byClass(slotRoot(root, 'bottom'), 'bio-stack-section').length, 0)
  assert.match(slotBody(root, 'bottom').textContent, /构件表/)
  assert.doesNotMatch(slotBody(root, 'bottom').textContent, /结点表/, 'tabs 模式不该同时挂两个')
  // main 只有一个面板时不画标签栏
  assert.equal(byClassOne(slotRoot(root, 'main'), 'bio-slot-head')?.style.display, 'none')
})

test('堆叠：显式 slotLayout 也能让底栏堆叠（布局模式是每槽位可选的）', () => {
  const { root, shell } = createHarness({ slotLayout: { bottom: 'stack' } })
  shell.registerPanel(stackPanel({ id: 'plug.tables', title: '构件表', slot: 'bottom', text: '构件表' }))
  shell.registerPanel(stackPanel({ id: 'plug.nodes', title: '结点表', slot: 'bottom', text: '结点表' }))

  assert.equal(slotRoot(root, 'bottom').dataset['layout'], 'stack')
  const sections = stackSections(root, 'bottom')
  assert.equal(sections.length, 2, '未分组面板在 stack 模式下各自成段')
  assert.deepEqual(sections.map(sectionTitle), ['构件表', '结点表'])
  assert.match(slotBody(root, 'bottom').textContent, /构件表.*结点表/s)
})

test('堆叠：main/ai 是单面板槽位，显式 stack 被忽略并告警', () => {
  const capture = captureConsole('warn')
  try {
    const { root, shell } = createHarness({ slotLayout: { main: 'stack', ai: 'stack' } })
    shell.registerPanel(stackPanel({ id: 'plug.canvas', title: '画布', slot: 'main' }))
    shell.registerPanel(stackPanel({ id: 'plug.assistant', title: 'AI', slot: 'ai' }))

    assert.equal(slotRoot(root, 'main').dataset['layout'], 'tabs')
    assert.equal(slotRoot(root, 'ai').dataset['layout'], 'tabs')
    assert.equal(byClass(slotRoot(root, 'main'), 'bio-stack-section').length, 0)
    assert.match(capture.messages.join(' | '), /不能堆叠/)
  } finally {
    capture.restore()
  }
})

test('堆叠：未知布局模式告警后退回默认（畸形配置不炸外壳）', () => {
  const capture = captureConsole('warn')
  try {
    const { root } = createHarness({ slotLayout: { right: 'grid' as SlotLayout } })
    assert.equal(slotRoot(root, 'right').dataset['layout'], 'stack', 'right 的默认仍是 stack')
    assert.match(capture.messages.join(' | '), /布局模式未知/)
  } finally {
    capture.restore()
  }
})

test('堆叠：点分区标题折叠/展开，折叠状态写进 layout store 并在新外壳读回', () => {
  const store = createMemoryLayoutStore()
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  const head = byClassOne(properties, 'bio-stack-section-head')
  const body = sectionBodyOf(properties)
  assert.ok(head !== undefined)
  assert.equal(body.hidden, false)

  head.dispatch('click')
  assert.equal(body.hidden, true, '折叠后该段 body 隐藏')
  assert.equal(properties.classList.contains('is-collapsed'), true)
  assert.equal(byClassOne(properties, 'bio-stack-section-arrow')?.textContent, '▸')

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as { collapsedSections: Record<string, boolean> }
  assert.equal(persisted.collapsedSections['properties'], true, '键名与设计一致，存在同一个 storage 对象里')

  // 展开：状态从存储里删掉，而不是留 false
  head.dispatch('click')
  assert.equal(body.hidden, false)
  assert.equal(byClassOne(properties, 'bio-stack-section-arrow')?.textContent, '▾')
  const reopened = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    collapsedSections: Record<string, boolean>
  }
  assert.equal(reopened.collapsedSections['results'], undefined)
  assert.equal('properties' in reopened.collapsedSections, false)

  // 刷新（新外壳 + 同一 store）读回折叠状态
  const second = createHarness({ store })
  second.shell.registerPanel(
    stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }),
  )
  second.shell.registerPanel(
    stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }),
  )
  const sections = stackSections(second.root)
  assert.equal(sectionBodyOf(sections[0]!).hidden, false, '展开状态要读回')
})

test('堆叠：持久化的分区折叠状态在挂载时直接生效', () => {
  const store = createMemoryLayoutStore()
  store.set(
    LAYOUT_STORAGE_KEY,
    JSON.stringify({ collapsedSections: { properties: true, results: true } }),
  )
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const sections = stackSections(root)
  assert.equal(sectionBodyOf(sections[0]!).hidden, true)
  assert.equal(sectionBodyOf(sections[1]!).hidden, false)
  assert.equal(sectionBodyOf(sections[2]!).hidden, true)
})

test('堆叠：组内多个面板只挂第一个，段标题旁的下拉可切换', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.r1', title: '结果 1', group: 'results', order: 10, text: '第一份结果' }))
  shell.registerPanel(stackPanel({ id: 'plug.r2', title: '结果 2', group: 'results', order: 20, text: '第二份结果' }))

  const sections = stackSections(root)
  assert.equal(sections.length, 1, '同组多个面板仍是一段')
  const section = sections[0]!
  assert.equal(sectionBodyOf(section).textContent, '第一份结果', '默认显示组内第一个')
  assert.doesNotMatch(slotBody(root, 'right').textContent, /第二份结果/, '其余面板不重复挂载')

  const select = byClassOne(section, 'bio-stack-section-select')
  assert.ok(select !== undefined, '组内多面板时要给组内切换下拉')
  const options = select.childNodes.filter(
    (child): child is StubElement => child instanceof StubElement && child.tagName === 'OPTION',
  )
  assert.deepEqual(options.map((option) => option.textContent), ['结果 1', '结果 2'])

  // 点下拉本身不该折叠分区
  select.dispatch('click')
  assert.equal(sectionBodyOf(section).hidden, false)

  select.value = 'plug.r2'
  select.dispatch('change')
  assert.equal(sectionBodyOf(section).textContent, '第二份结果')
  assert.doesNotMatch(sectionBodyOf(section).textContent, /第一份结果/)
})

test('堆叠：最后一段（结果）flex:1 吃剩余高度，其余段按内容高度', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const sections = stackSections(root)
  assert.equal(sections[0]!.classList.contains('is-grow'), false)
  assert.equal(sections[1]!.classList.contains('is-grow'), false)
  assert.equal(sections[2]!.classList.contains('is-grow'), true, '最后一段是结果段，吃掉剩余空间')
  for (const section of sections) {
    assert.equal(
      sectionBodyOf(section).classList.contains('bio-stack-section-body'),
      true,
      '自滚与 max-height 由这个类承载',
    )
  }
})

test('堆叠：分区标题右侧留出状态位，内容由面板自己渲染', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  const [section] = stackSections(root)
  assert.ok(section !== undefined)

  const meta = byClassOne(section, 'bio-stack-section-meta')
  assert.ok(meta !== undefined, '外壳只留位置：结果段的"已求解 · 70 ms"由面板渲染')
  assert.equal(meta.textContent, '')
  assert.equal(byClassOne(section, 'bio-stack-section-arrow')?.textContent, '▾')
  assert.equal(byClassOne(section, 'bio-stack-section-head')?.getAttribute('aria-expanded'), 'true')
})

test('堆叠：已知分组用中文段标题，未知分组退回组内第一个面板标题', () => {
  const { root, shell } = createHarness()
  // workbench 的荷载面板 group 是 analysis，段标题应该是"分析"而不是面板标题"荷载"
  shell.registerPanel(stackPanel({ id: 'plug.loads', title: '荷载', group: 'analysis', order: 10 }))
  // 自定义分组：不回退到组名（"custom" 对用户没有意义），用面板标题
  shell.registerPanel(stackPanel({ id: 'plug.custom', title: '自定义面板', group: 'custom', order: 20 }))

  assert.deepEqual(stackSections(root).map(sectionTitle), ['分析', '自定义面板'])
})

test('堆叠：未分组面板各自成段（老右栏插件不需要为堆叠改动）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.members', title: '构件与截面', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.struct-results', title: '求解结果', order: 20 }))

  const sections = stackSections(root)
  assert.equal(sections.length, 2)
  assert.deepEqual(sections.map(sectionTitle), ['构件与截面', '求解结果'])
  assert.deepEqual(
    sections.map((section) => section.dataset['section']),
    ['plug.members', 'plug.struct-results'],
    '未分组段的 key 是面板 id（也是折叠状态的持久化键）',
  )
  assert.match(slotBody(root, 'right').textContent, /构件与截面.*求解结果/s)
})

test('堆叠：openPanel 会展开被折叠的分区并切到组内目标面板', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.r1', title: '结果 1', group: 'results', order: 10, text: '第一份结果' }))
  shell.registerPanel(stackPanel({ id: 'plug.r2', title: '结果 2', group: 'results', order: 20, text: '第二份结果' }))

  const [section] = stackSections(root)
  assert.ok(section !== undefined)
  const head = byClassOne(section, 'bio-stack-section-head')
  assert.ok(head !== undefined)
  head.dispatch('click')
  assert.equal(sectionBodyOf(section).hidden, true)

  shell.openPanel('plug.r2')
  assert.equal(sectionBodyOf(section).hidden, false, 'openPanel 要展开目标分区')
  assert.equal(sectionBodyOf(section).textContent, '第二份结果')
})

test('堆叠：工作区切换重挂每个分区的面板', () => {
  let mounts = 0
  const { shell } = createHarness()
  for (const [id, group, order] of [
    ['plug.props', 'properties', 10],
    ['plug.analysis', 'analysis', 20],
    ['plug.results', 'results', 30],
  ] as const) {
    shell.registerPanel({
      id,
      title: id,
      slot: 'right',
      group,
      order,
      mount(container) {
        mounts += 1
        container.textContent = id
        return () => {}
      },
    })
  }

  assert.equal(mounts, 3)
  shell.setWorkspaces([
    { id: 'ws-a', name: '工作区 A' },
    { id: 'ws-b', name: '工作区 B' },
  ])
  assert.equal(mounts, 6, '设置工作区列表会按新工作区重挂三段')
  shell.selectWorkspace('ws-b')
  assert.equal(mounts, 9)
})

test('堆叠：注册/注销别的段不会重挂已有段的面板（输入焦点不丢）', () => {
  let propsMounts = 0
  let propsUnmounts = 0
  const { root, shell } = createHarness()
  shell.registerPanel(
    stackPanel({
      id: 'plug.props',
      title: '属性',
      group: 'properties',
      order: 10,
      onUnmount: () => {
        propsUnmounts += 1
      },
      text: '属性',
    }),
  )
  // 用自带计数的挂载覆盖上面的 text 面板
  shell.registerPanel({
    id: 'plug.props2',
    title: '属性',
    slot: 'right',
    group: 'properties',
    order: 15,
    mount(container) {
      propsMounts += 1
      container.textContent = '属性 2'
      return () => {
        propsUnmounts += 1
      }
    },
  })
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))

  // 同组两个面板：默认挂第一个，props2 还没挂
  assert.equal(propsMounts, 0)
  assert.equal(propsUnmounts, 0)
  const propSection = stackSections(root)[0]
  assert.ok(propSection !== undefined)
  const select = byClassOne(propSection, 'bio-stack-section-select')
  assert.ok(select !== undefined)
  select.value = 'plug.props2'
  select.dispatch('change')
  assert.equal(propsMounts, 1)
  assert.equal(propsUnmounts, 1, '组内切换会卸掉第一个')

  // 注销一个不相关的分组：属性段不该被重挂
  const offAnalysis = shell.registerPanel(
    stackPanel({ id: 'plug.analysis2', title: '分析 2', group: 'analysis', order: 25 }),
  )
  offAnalysis()
  assert.equal(propsMounts, 1, '新增/删除别的段不能重挂属性面板')
  assert.equal(propsUnmounts, 1)
})

test('堆叠：destroy 卸载所有段的面板', () => {
  let unmounts = 0
  const { shell } = createHarness()
  for (const [id, group, order] of [
    ['plug.props', 'properties', 10],
    ['plug.analysis', 'analysis', 20],
    ['plug.results', 'results', 30],
  ] as const) {
    shell.registerPanel(
      stackPanel({
        id,
        title: id,
        group,
        order,
        onUnmount: () => {
          unmounts += 1
        },
      }),
    )
  }

  shell.destroy()
  assert.equal(unmounts, 3, '销毁外壳要把三段的卸载函数都调用掉')
})

test('AI 槽：body 带上 .bio-ai-body（styles.ts 里的类名不悬空）', () => {
  const { root } = createHarness()
  const aiBody = slotBody(root, 'ai')
  assert.equal(aiBody.classList.contains('bio-ai-body'), true)
  assert.equal(aiBody.classList.contains('bio-slot-body'), true)
})

// ── 功能区（Ribbon） ──────────────────────────────────────────

test('功能区：整宽一行位于主槽位之上，默认七个选项卡', () => {
  const { root, shell } = createHarness()
  const shellEl = byClassOne(root, 'bio-shell')
  assert.ok(shellEl !== undefined)

  const ribbon = byClassOne(root, 'bio-shell-ribbon')
  assert.ok(ribbon !== undefined, '外壳要创建功能区')
  assert.equal(shellEl.childNodes[0], ribbon, '功能区必须是 .bio-shell 的第一行')
  const mainRow = byClassOne(root, 'bio-main-row')
  assert.ok(mainRow !== undefined)
  assert.equal(shellEl.childNodes[1], mainRow, '主槽位行紧随功能区（flex 下自动扣高，不叠放）')
  assert.equal(shell.ribbon.root, ribbon as unknown as HTMLElement)

  assert.deepEqual(
    byClass(ribbon, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['建模', '定义', '荷载', '分析', '结果', '视图', '工具'],
  )
})

test('功能区：shell.registerRibbonCommand 注册的命令出现在对应分组；占位禁用、可执行触发 run', () => {
  const { root, shell } = createHarness()
  const off = shell.registerRibbonCommand({
    id: 'plug.model.member',
    title: '构件',
    tab: 'model',
    group: '构件与板',
    planned: '在 3D 中点击两点创建构件（A2 阶段）',
  })
  let runs = 0
  shell.registerRibbonCommand({
    id: 'plug.model.grid',
    title: '轴网生成',
    tab: 'model',
    group: '生成',
    run: () => {
      runs += 1
    },
  })

  const buttons = byClass(root, 'bio-shell-ribbon-button')
  const placeholder = buttons.find((button) => button.dataset['command'] === 'plug.model.member')
  const runnable = buttons.find((button) => button.dataset['command'] === 'plug.model.grid')
  assert.ok(placeholder !== undefined)
  assert.ok(runnable !== undefined)
  assert.equal(placeholder.getAttribute('aria-disabled'), 'true')
  assert.match(placeholder.title, /^规划中：/)
  assert.equal(byClassOne(root, 'bio-shell-ribbon-group-label')?.textContent, '构件与板')

  placeholder.dispatch('click')
  assert.equal(runs, 0)
  runnable.dispatch('click')
  assert.equal(runs, 1)

  off()
  assert.equal(
    byClass(root, 'bio-shell-ribbon-button').some(
      (button) => button.dataset['command'] === 'plug.model.member',
    ),
    false,
  )
})

test('功能区：选项卡与折叠状态写进 bio-ui.layout.v1，新外壳能恢复', () => {
  const store = createMemoryLayoutStore()
  const first = createHarness({ store })
  first.shell.ribbon.setActiveTab('load')
  first.shell.ribbon.setCollapsed(true)

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as { ribbon: { tab: string; collapsed: boolean } }
  assert.deepEqual(persisted.ribbon, { tab: 'load', collapsed: true })

  const second = createHarness({ store })
  assert.equal(second.shell.ribbon.activeTab, 'load', '刷新后回到上次的选项卡')
  assert.equal(second.shell.ribbon.collapsed, true, '刷新后保持折叠')
  const body = byClassOne(second.root, 'bio-shell-ribbon-body')
  assert.ok(body !== undefined)
  assert.equal(body.hidden, true)
})
