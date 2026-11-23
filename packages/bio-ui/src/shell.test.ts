import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LAYOUT_STORAGE_KEY, createMemoryLayoutStore } from './layout.ts'
import type { ShellLayoutStore } from './layout.ts'
import { createShell } from './shell.ts'
import type { PanelContext, Shell } from './types.ts'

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
  readonly style = new StubStyle()
  readonly dataset: Record<string, string> = {}
  readonly classList: StubClassList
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
  options: { store?: ShellLayoutStore; title?: string } = {},
): Harness {
  const doc = new StubDocument()
  const root = doc.createElement('div')
  const store = options.store ?? createMemoryLayoutStore()
  const shell = createShell({
    root: root as unknown as HTMLElement,
    layoutStore: store,
    title: options.title ?? 'bio',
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

test('槽位：右栏面板按 group 聚簇、组序取组内最小 order，标签带 data-group', () => {
  const { root, shell } = createHarness()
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
