import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PLATFORM_RIBBON_TABS, RIBBON_STYLES, createRibbon } from './ribbon.ts'
import type {
  Ribbon,
  RibbonChoice,
  RibbonCommand,
  RibbonDropdownCommand,
  RibbonState,
} from './ribbon.ts'

/**
 * 功能区测试用的最小 DOM 替身。
 *
 * 只实现 `ribbon.ts` 真正用到的 API：创建元素、class/dataset/attributes、
 * append/insertBefore/remove、textContent/innerHTML、事件派发与 focus。
 * 刻意不实现 querySelector/innerText 之类——组件一旦悄悄用了替身没有的 API，
 * 测试会以 TypeError 失败，而不是等浏览器里才发现。
 */
/** 内联样式的最小替身：下拉菜单会写 position/left/top/zIndex/minWidth。 */
class StubStyle {
  position = ''
  left = ''
  top = ''
  zIndex = ''
  minWidth = ''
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
  readonly [key: string]: unknown
  defaultPrevented: boolean
  preventDefault(): void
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
  id = ''
  /** focus() 被调用的次数：选项卡键盘切换的断言用 */
  focusCount = 0
  readonly style = new StubStyle()
  readonly dataset: Record<string, string> = {}
  readonly classList: StubClassList
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Listener[]>()
  private ownText = ''
  private html = ''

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

  get innerHTML(): string {
    return this.html
  }

  set innerHTML(value: string) {
    this.html = String(value)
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
      // 与真实 DOM 一致：append 是"移动"而不是复制——重排选项卡时不能留下旧节点
      detach(child)
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  insertBefore(node: StubElement | StubText, reference: StubElement | StubText | null): void {
    detach(node)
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
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== handler),
    )
  }

  focus(): void {
    this.focusCount += 1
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

function detach(node: StubElement | StubText): void {
  const parent = node.parentNode
  if (parent === null) return
  const index = parent.childNodes.indexOf(node)
  if (index >= 0) parent.childNodes.splice(index, 1)
  node.parentNode = null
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
}

class StubDocument {
  readonly head = new StubElement('head', this)
  readonly body = new StubElement('body', this)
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

function tabButton(root: StubElement, tabId: string): StubElement {
  const found = byClass(root, 'bio-shell-ribbon-tab').find(
    (element) => element.dataset['tab'] === tabId,
  )
  assert.ok(found !== undefined, `找不到选项卡按钮 ${tabId}`)
  return found
}

function tabPanel(root: StubElement, tabId: string): StubElement {
  const found = byClass(root, 'bio-shell-ribbon-panel').find(
    (element) => element.dataset['tab'] === tabId,
  )
  assert.ok(found !== undefined, `找不到选项卡面板 ${tabId}`)
  return found
}

function commandButton(root: StubElement, commandId: string): StubElement | undefined {
  return byClass(root, 'bio-shell-ribbon-button').find(
    (element) => element.dataset['command'] === commandId,
  )
}

function groupLabels(panel: StubElement): string[] {
  return byClass(panel, 'bio-shell-ribbon-group-label').map((element) => element.textContent)
}

function buttonsOfGroup(panel: StubElement, label: string): StubElement[] {
  const group = byClass(panel, 'bio-shell-ribbon-group').find(
    (element) => byClassOne(element, 'bio-shell-ribbon-group-label')?.textContent === label,
  )
  assert.ok(group !== undefined, `找不到分组 ${label}`)
  return byClass(group, 'bio-shell-ribbon-button')
}

// ── 测试夹具 ──────────────────────────────────────────────────

const TABS = [
  { id: 'model', title: '建模' },
  { id: 'load', title: '荷载' },
  { id: 'result', title: '结果' },
] as const

interface Harness {
  readonly doc: StubDocument
  readonly ribbon: Ribbon
  readonly root: StubElement
  readonly warnings: string[]
  readonly states: RibbonState[]
  readonly clicked: RibbonCommand[]
  readonly notices: string[]
}

interface HarnessOptions {
  readonly tabs?: readonly {
    id: string
    title: string
    order?: number
    keepEmpty?: boolean
    empty?: { title?: string; hint?: string }
  }[]
  readonly defaultTab?: string
  readonly collapsed?: boolean
  readonly brand?: { readonly label: string; readonly title?: string }
}

function createHarness(options: HarnessOptions = {}): Harness {
  const doc = new StubDocument()
  const warnings: string[] = []
  const states: RibbonState[] = []
  const clicked: RibbonCommand[] = []
  const notices: string[] = []
  const ribbon = createRibbon({
    doc: doc as unknown as Document,
    tabs: options.tabs ?? TABS,
    ...(options.defaultTab !== undefined ? { defaultTab: options.defaultTab } : {}),
    ...(options.collapsed !== undefined ? { collapsed: options.collapsed } : {}),
    ...(options.brand !== undefined ? { brand: options.brand } : {}),
    warn: (message) => warnings.push(message),
    notify: (message) => notices.push(message),
    onStateChange: (state) => states.push(state),
    onCommand: (command) => clicked.push(command),
  })
  const root = ribbon.root as unknown as StubElement
  doc.body.append(root)
  return { doc, ribbon, root, warnings, states, clicked, notices }
}

function command(overrides: Partial<RibbonCommand> & Pick<RibbonCommand, 'id'>): RibbonCommand {
  return {
    title: overrides.id.split('.').at(-1) ?? overrides.id,
    tab: 'model',
    group: '默认组',
    ...overrides,
  }
}

/**
 * 给夹具的每个选项卡注册一条占位命令。
 *
 * 空选项卡不渲染（cad-only 下不能出现结构专业的空页签），所以凡是要断言
 * "选项卡存在/能切换"的测试，必须先把选项卡点亮。注册会触发一次自动落位
 * （第一个非空页签），这里顺手清掉状态记录，让后面的断言只看到测试自己的操作。
 */
function seedTabs(harness: Harness): void {
  for (const tab of TABS) {
    harness.ribbon.registerCommand(
      command({
        id: `plug.seed.${tab.id}`,
        title: tab.title,
        tab: tab.id,
        group: '种子',
        planned: '夹具占位',
      }),
    )
  }
  harness.states.length = 0
}

// ── 选项卡 ────────────────────────────────────────────────────

test('功能区：按 options 顺序渲染选项卡，默认激活第一个', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon } = harness
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)
  assert.equal(bar.getAttribute('role'), 'tablist')
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((element) => element.textContent),
    ['建模', '荷载', '结果'],
  )
  assert.equal(ribbon.activeTab, 'model')
  assert.equal(tabButton(root, 'model').getAttribute('aria-selected'), 'true')
  assert.equal(tabButton(root, 'model').getAttribute('tabindex'), '0')
  assert.equal(tabButton(root, 'load').getAttribute('aria-selected'), 'false')
  assert.equal(tabButton(root, 'load').getAttribute('tabindex'), '-1')
  assert.equal(tabPanel(root, 'model').hidden, false)
  assert.equal(tabPanel(root, 'load').hidden, true)
})

test('功能区：切换选项卡更新 aria/面板，并通过 onStateChange 通知', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon, states } = harness
  ribbon.setActiveTab('load')

  assert.equal(ribbon.activeTab, 'load')
  assert.equal(tabButton(root, 'load').getAttribute('aria-selected'), 'true')
  assert.equal(tabButton(root, 'model').getAttribute('aria-selected'), 'false')
  assert.equal(tabPanel(root, 'load').hidden, false)
  assert.equal(tabPanel(root, 'model').hidden, true)
  assert.deepEqual(states, [{ tab: 'load', collapsed: false }])

  // 相同选项卡不重复通知
  ribbon.setActiveTab('load')
  assert.equal(states.length, 1)
})

test('功能区：未知选项卡告警且不改变状态', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { ribbon, states, warnings } = harness
  ribbon.setActiveTab('nope')
  assert.equal(ribbon.activeTab, 'model')
  assert.deepEqual(states, [])
  assert.ok(warnings.some((message) => message.includes('未知功能区选项卡')))
})

test('功能区：→/← 在选项卡条上循环切换并移动焦点', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon } = harness
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)

  bar.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ribbon.activeTab, 'load')
  assert.equal(tabButton(root, 'load').focusCount, 1)

  bar.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(ribbon.activeTab, 'model')

  // 从第一个往左回绕到最后一个
  bar.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(ribbon.activeTab, 'result')

  // 非方向键不处理
  const event = bar.dispatch('keydown', { key: 'a' })
  assert.equal(event.defaultPrevented, false)
  assert.equal(ribbon.activeTab, 'result')
})

test('功能区：空选项卡不渲染（DOM 里没有按钮/面板），命令注册后才出现', () => {
  const { root, ribbon } = createHarness()
  assert.equal(byClass(root, 'bio-shell-ribbon-tab').length, 0, '启动时没有命令 → 没有页签')
  assert.equal(byClass(root, 'bio-shell-ribbon-panel').length, 0)

  const off = ribbon.registerCommand(
    command({ id: 'plug.a.x', tab: 'load', group: 'G', planned: 'X' }),
  )
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['荷载'],
  )
  assert.equal(ribbon.activeTab, 'load', '自动落到唯一有内容的页签')
  assert.ok(tabPanel(root, 'load') !== undefined)

  off()
  assert.equal(byClass(root, 'bio-shell-ribbon-tab').length, 0, '命令注销后页签消失')
  assert.equal(byClass(root, 'bio-shell-ribbon-panel').length, 0)
  assert.equal(ribbon.activeTab, '', '没有可见页签时 activeTab 为空串')
})

test('功能区：hidden 命令注册但不渲染，也不撑出可见页签（P302）', () => {
  const { root, ribbon } = createHarness()
  const offHidden = ribbon.registerCommand(
    command({ id: 'cad3d.geo.new', tab: 'file', group: 'file', hidden: true }),
  )
  assert.equal(byClass(root, 'bio-shell-ribbon-tab').length, 0, '只有隐藏命令 → 页签不可见')
  assert.equal(byClass(root, 'bio-shell-ribbon-button').length, 0, '隐藏命令不渲染按钮')

  const offVisible = ribbon.registerCommand(
    command({ id: 'cad3d.geo.open', tab: 'file', group: 'file', title: '打开' }),
  )
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-button').map((button) => button.dataset['command']),
    ['cad3d.geo.open'],
    '隐藏命令和可见命令同组时只渲染可见的那条',
  )
  offVisible()
  offHidden()
  assert.equal(byClass(root, 'bio-shell-ribbon-tab').length, 0)
})

test('功能区：活动选项卡变空后回退到第一个非空页签，并把新状态写回', () => {
  const harness = createHarness()
  const { ribbon, root, states } = harness
  ribbon.registerCommand(command({ id: 'plug.m.x', tab: 'model', group: 'G', planned: 'X' }))
  const offLoad = ribbon.registerCommand(
    command({ id: 'plug.l.x', tab: 'load', group: 'G', planned: 'X' }),
  )
  ribbon.setActiveTab('load')
  states.length = 0

  offLoad()
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['建模'],
  )
  assert.equal(ribbon.activeTab, 'model', '空的 load 页签消失后回到第一个非空页签')
  assert.deepEqual(states, [{ tab: 'model', collapsed: false }])
})

test('功能区：keepEmpty 选项卡没有命令也常驻，但不抢"第一个非空页签"的落位', () => {
  const doc = new StubDocument()
  const ribbon = createRibbon({
    doc: doc as unknown as Document,
    tabs: [
      { id: 'tools', title: '工具', keepEmpty: true },
      { id: 'model', title: '建模' },
    ],
  })
  const root = ribbon.root as unknown as StubElement
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['工具'],
    '常驻页签即使空也渲染',
  )
  assert.equal(ribbon.activeTab, 'tools')

  ribbon.registerCommand(command({ id: 'plug.m.x', tab: 'model', group: 'G', planned: 'X' }))
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['工具', '建模'],
    'keepEmpty 不影响其它页签的显示',
  )
  assert.equal(ribbon.activeTab, 'model', '有内容的页签优先于空常驻页签')
})

test('功能区：setActiveTab 切到空选项卡被拒绝并告警', () => {
  const { ribbon, warnings } = createHarness()
  ribbon.setActiveTab('load')
  assert.equal(ribbon.activeTab, '', '空页签不显示，也不能被激活')
  assert.ok(warnings.some((message) => message.includes('没有任何命令')))
})

test('功能区：hint 进 tooltip（标题（提示）（快捷键）），不影响按钮文字', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(
    command({
      id: 'plug.model.line',
      title: '线段',
      tab: 'model',
      group: '绘制',
      hint: '指定起点与终点',
      shortcut: 'L',
      run: () => {},
    }),
  )
  const button = commandButton(root, 'plug.model.line')
  assert.ok(button !== undefined)
  assert.equal(button.title, '线段（指定起点与终点）（L）')
  assert.equal(byClassOne(button, 'bio-shell-ribbon-title')?.textContent, '线段')
})

// ── 折叠 ──────────────────────────────────────────────────────

test('功能区：setCollapsed 更新根节点/内容区/右侧按钮并通知', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon, states } = harness
  const body = byClassOne(root, 'bio-shell-ribbon-body')
  const collapse = byClassOne(root, 'bio-shell-ribbon-collapse')
  assert.ok(body !== undefined)
  assert.ok(collapse !== undefined)
  assert.equal(ribbon.collapsed, false)
  assert.equal(collapse.textContent, '⌃')

  ribbon.setCollapsed(true)
  assert.equal(ribbon.collapsed, true)
  assert.equal(root.classList.contains('is-collapsed'), true)
  assert.equal(body.hidden, true)
  assert.equal(collapse.textContent, '⌄')
  assert.match(collapse.title, /展开功能区/)
  assert.deepEqual(states, [{ tab: 'model', collapsed: true }])

  ribbon.setCollapsed(true)
  assert.equal(states.length, 1, '相同折叠状态不重复通知')
})

test('功能区：Ctrl+F1 折叠/展开，普通 F1 不拦截', () => {
  const { doc, ribbon } = createHarness()

  const plain = doc.dispatch('keydown', { key: 'F1' })
  assert.equal(plain.defaultPrevented, false)
  assert.equal(ribbon.collapsed, false)

  const event = doc.dispatch('keydown', { key: 'F1', ctrlKey: true })
  assert.equal(event.defaultPrevented, true, 'Ctrl+F1 要吃掉浏览器默认的 F1 帮助')
  assert.equal(ribbon.collapsed, true)

  doc.dispatch('keydown', { key: 'F1', ctrlKey: true })
  assert.equal(ribbon.collapsed, false)

  // Ctrl+Shift+F1 不是这个快捷键，不处理
  doc.dispatch('keydown', { key: 'F1', ctrlKey: true, shiftKey: true })
  assert.equal(ribbon.collapsed, false)
})

test('功能区：双击选项卡折叠/展开，单击只切换选项卡', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon } = harness
  tabButton(root, 'load').dispatch('click')
  assert.equal(ribbon.activeTab, 'load')
  assert.equal(ribbon.collapsed, false, '单击不能折叠')

  tabButton(root, 'load').dispatch('dblclick')
  assert.equal(ribbon.collapsed, true)
  assert.equal(ribbon.activeTab, 'load')

  tabButton(root, 'model').dispatch('dblclick')
  assert.equal(ribbon.collapsed, false)
  assert.equal(ribbon.activeTab, 'load', '双击另一个选项卡不切换（双击本身不是切换动作）')
})

test('功能区：右侧按钮随折叠状态切换文案并点击切换', () => {
  const { root, ribbon } = createHarness()
  const collapse = byClassOne(root, 'bio-shell-ribbon-collapse')
  assert.ok(collapse !== undefined)
  collapse.dispatch('click')
  assert.equal(ribbon.collapsed, true)
  assert.match(collapse.title, /展开功能区/)
  collapse.dispatch('click')
  assert.equal(ribbon.collapsed, false)
  assert.match(collapse.title, /折叠功能区/)
})

// ── 命令注册与排序 ────────────────────────────────────────────

test('功能区：命令出现在对应选项卡与分组，按钮按 order 排序', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(
    command({ id: 'plug.model.b', tab: 'model', group: '构件与板', order: 20, planned: 'B' }),
  )
  ribbon.registerCommand(
    command({ id: 'plug.model.a', tab: 'model', group: '构件与板', order: 10, planned: 'A' }),
  )
  ribbon.registerCommand(
    command({ id: 'plug.model.c', tab: 'model', group: '结点与支座', order: 5, planned: 'C' }),
  )
  ribbon.registerCommand(
    command({ id: 'plug.load.a', tab: 'load', group: '荷载定义', order: 10, planned: 'L' }),
  )

  const model = tabPanel(root, 'model')
  assert.deepEqual(groupLabels(model), ['结点与支座', '构件与板'], '组顺序取组内最小 order')
  assert.deepEqual(
    buttonsOfGroup(model, '构件与板').map((button) => button.dataset['command']),
    ['plug.model.a', 'plug.model.b'],
  )
  assert.deepEqual(
    buttonsOfGroup(model, '结点与支座').map((button) => button.dataset['command']),
    ['plug.model.c'],
  )

  // 命令只在所属选项卡的面板里出现一次
  assert.equal(commandButton(model, 'plug.load.a'), undefined)
  assert.equal(
    buttonsOfGroup(tabPanel(root, 'load'), '荷载定义').length,
    1,
  )
})

test('功能区：相同 order 按注册顺序稳定排列', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(command({ id: 'plug.model.first', group: 'G', order: 10 }))
  ribbon.registerCommand(command({ id: 'plug.model.second', group: 'G', order: 10 }))
  ribbon.registerCommand(command({ id: 'plug.model.third', group: 'G', order: 10 }))
  assert.deepEqual(
    buttonsOfGroup(tabPanel(root, 'model'), 'G').map((button) => button.dataset['command']),
    ['plug.model.first', 'plug.model.second', 'plug.model.third'],
  )
})

test('功能区：未知选项卡的命令告警并放到最后一个选项卡（不静默丢弃）', () => {
  const { root, ribbon, warnings } = createHarness()
  ribbon.registerCommand(
    command({ id: 'plug.model.lost', tab: 'not-a-tab', group: '孤儿组', planned: 'X' }),
  )

  assert.ok(
    warnings.some((message) => message.includes('不存在') && message.includes('最后一个选项卡')),
    `应告警未知选项卡，实际：${warnings.join(' | ')}`,
  )
  // 最后一个选项卡是 result
  assert.equal(commandButton(tabPanel(root, 'result'), 'plug.model.lost')?.dataset['command'], 'plug.model.lost')
  // model 仍然没有命令 → 面板不渲染（不是隐藏），按钮不可能落在那里
  assert.equal(
    byClass(root, 'bio-shell-ribbon-panel').some((panel) => panel.dataset['tab'] === 'model'),
    false,
  )
})

test('功能区：groupLabel 函数在 refresh() 重新求值，组数不变且成员归属不变', () => {
  const { root, ribbon } = createHarness()
  // 用可变 locale 模拟 t()：函数每次 refresh 都现算，不保存注册时的结果。
  let locale: 'zh-CN' | 'en-US' = 'zh-CN'
  const members = () => (locale === 'zh-CN' ? '构件与板' : 'Members')
  const nodes = () => (locale === 'zh-CN' ? '节点与支座' : 'Nodes & Supports')
  ribbon.registerCommand(
    command({ id: 'plug.model.a', group: 'members', groupLabel: members, order: 10 }),
  )
  ribbon.registerCommand(
    command({ id: 'plug.model.b', group: 'members', groupLabel: members, order: 20 }),
  )
  ribbon.registerCommand(command({ id: 'plug.model.c', group: 'nodes', groupLabel: nodes, order: 5 }))

  const model = tabPanel(root, 'model')
  assert.deepEqual(groupLabels(model), ['节点与支座', '构件与板'])

  locale = 'en-US'
  ribbon.refresh()
  // 关键回归：切语言后仍是两组。分组键是稳定 id，显示名变化不拆组。
  assert.deepEqual(groupLabels(model), ['Nodes & Supports', 'Members'], '组标题随 refresh 换成英文')
  assert.deepEqual(
    buttonsOfGroup(model, 'Members').map((button) => button.dataset['command']),
    ['plug.model.a', 'plug.model.b'],
    '命令归属按组 id 不变',
  )
  const group = byClass(model, 'bio-shell-ribbon-group').find(
    (element) => byClassOne(element, 'bio-shell-ribbon-group-label')?.textContent === 'Members',
  )
  assert.equal(group?.getAttribute('aria-label'), 'Members', 'aria-label 与显示标题同步')

  // 再切一次：组数仍然不变，不会因为"标题在变"累积出第三组。
  locale = 'zh-CN'
  ribbon.refresh()
  assert.equal(groupLabels(model).length, 2)
  assert.deepEqual(groupLabels(model), ['节点与支座', '构件与板'])
})

test('功能区：planned 为函数时 refresh() 重新求值（占位 tooltip 跟着语言变）', () => {
  const { root, ribbon } = createHarness()
  let locale: 'zh-CN' | 'en-US' = 'zh-CN'
  ribbon.registerCommand(
    command({
      id: 'plug.model.planned',
      group: 'G',
      planned: () => (locale === 'zh-CN' ? '以后做构件' : 'Members come later'),
    }),
  )
  const button = commandButton(root, 'plug.model.planned')
  assert.ok(button !== undefined)
  assert.match(button.title, /规划中：以后做构件/)
  locale = 'en-US'
  ribbon.refresh()
  assert.equal(button.title, '规划中：Members come later', '占位说明按 refresh 现算')
})

test('功能区：没有 groupLabel 时用 group id 当标题；groupLabel 非法时注册即报错', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(command({ id: 'plug.model.plain', group: 'members', order: 10 }))
  assert.deepEqual(groupLabels(tabPanel(root, 'model')), ['members'])

  assert.throws(
    () => ribbon.registerCommand(command({ id: 'plug.model.bad1', group: 'G', groupLabel: '  ' })),
    /groupLabel/,
  )
  assert.throws(
    () =>
      ribbon.registerCommand(
        command({ id: 'plug.model.bad2', group: 'G', groupLabel: () => '' }),
      ),
    /分组标题函数不可用/,
  )
})

test('功能区：命令 id 重复、空 id、缺标题、缺分组都抛可操作的错误', () => {
  const { ribbon } = createHarness()
  ribbon.registerCommand(command({ id: 'plug.model.member', group: 'G' }))
  assert.throws(
    () => ribbon.registerCommand(command({ id: 'plug.model.member', group: 'G' })),
    /重复/,
  )
  assert.throws(() => ribbon.registerCommand(command({ id: '', group: 'G' })), /不能为空/)
  assert.throws(
    () => ribbon.registerCommand(command({ id: 'plug.model.blank', title: '  ', group: 'G' })),
    /缺少标题/,
  )
  assert.throws(
    () => ribbon.registerCommand(command({ id: 'plug.model.nogroup', group: '   ' })),
    /缺少分组名/,
  )
})

test('功能区：没有选项卡时注册命令只告警，不抛错', () => {
  const { ribbon, warnings } = createHarness({ tabs: [] })
  assert.equal(ribbon.activeTab, '')
  assert.doesNotThrow(() =>
    ribbon.registerCommand(command({ id: 'plug.model.member', planned: 'X' })),
  )
  assert.ok(warnings.some((message) => message.includes('还没有任何选项卡')))
})

test('功能区：默认选项卡不存在时告警并退回第一个', () => {
  const harness = createHarness({ defaultTab: 'gone' })
  seedTabs(harness)
  assert.equal(harness.ribbon.activeTab, 'model')
  assert.ok(harness.warnings.some((message) => message.includes('默认选项卡 gone 不存在')))
})

// ── 占位按钮 ──────────────────────────────────────────────────

test('功能区：无 run 的命令是占位按钮——禁用但不隐藏，tooltip 含「规划中」', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(
    command({
      id: 'plug.model.member',
      tab: 'model',
      group: '构件与板',
      title: '构件',
      planned: '在 3D 中点击两点创建构件（A2 阶段）',
      shortcut: 'Ctrl+M',
    }),
  )

  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  assert.equal(button.classList.contains('is-disabled'), true)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.match(button.title, /^规划中：在 3D 中点击两点创建构件（A2 阶段）/)
  assert.match(button.title, /Ctrl\+M/, '快捷键提示只显示，也要能看到')
  // 仍在 DOM 里：占位按钮不隐藏，用户要看到将来有什么
  assert.equal(button.parentNode !== null, true)
})

test('功能区：占位按钮没有 planned 文案时也按占位处理', () => {
  const { root, ribbon } = createHarness()
  ribbon.registerCommand(command({ id: 'plug.model.unknown', group: 'G' }))
  const button = commandButton(root, 'plug.model.unknown')
  assert.ok(button !== undefined)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.match(button.title, /^规划中：功能待接入/)
})

test('功能区：占位按钮仍在 Tab 序列（没有 disabled 属性），但点击不触发 onCommand', () => {
  const { root, ribbon, clicked } = createHarness()
  ribbon.registerCommand(
    command({ id: 'plug.model.member', group: 'G', planned: '将来做构件' }),
  )
  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  // 用 aria-disabled 而不是 HTML disabled：disabled 会让按钮无法聚焦、读不到 tooltip
  assert.equal(button.disabled, false)
  assert.equal(button.getAttribute('disabled'), null)
  button.dispatch('click')
  button.dispatch('keydown', { key: 'Enter' })
  assert.equal(clicked.length, 0)
})

// ── 可执行命令 / enabled / refresh ────────────────────────────

test('功能区：点击可执行命令调用 run 与 onCommand 各一次，context 带 activeTab 与 notify', () => {
  const { root, ribbon, clicked, notices } = createHarness()
  const contexts: Array<{ tab: string }> = []
  ribbon.registerCommand(
    command({
      id: 'plug.model.member',
      group: 'G',
      title: '构件',
      run: (context) => {
        contexts.push({ tab: context.activeTab })
        context.notify('已进入构件命令')
      },
    }),
  )

  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  assert.equal(button.getAttribute('aria-disabled'), 'false')
  button.dispatch('click')

  assert.deepEqual(contexts, [{ tab: 'model' }])
  assert.deepEqual(notices, ['已进入构件命令'])
  assert.deepEqual(clicked.map((item) => item.id), ['plug.model.member'])
})

test('功能区：enabled() 返回 false 时禁用、tooltip 取 disabledReason；refresh 后无需重注册', () => {
  const { root, ribbon, clicked } = createHarness()
  let available = false
  const runs: string[] = []
  ribbon.registerCommand(
    command({
      id: 'plug.model.member',
      group: 'G',
      title: '构件',
      shortcut: 'Ctrl+M',
      run: () => runs.push('run'),
      enabled: () => available,
      disabledReason: () => '请先选择一个构件',
    }),
  )

  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.equal(button.title, '请先选择一个构件', '禁用时 tooltip 就是 disabledReason')
  button.dispatch('click')
  assert.equal(runs.length, 0)

  available = true
  ribbon.refresh()
  assert.equal(button.getAttribute('aria-disabled'), 'false')
  assert.equal(button.title, '构件（Ctrl+M）')
  button.dispatch('click')
  assert.equal(runs.length, 1)
  assert.equal(clicked.length, 1)
})

test('功能区：enabled() 抛错时禁用并告警，点击不会把异常抛给调用方', () => {
  const { root, ribbon, warnings, clicked } = createHarness()
  ribbon.registerCommand(
    command({
      id: 'plug.model.member',
      group: 'G',
      enabled: () => {
        throw new Error('求解器状态读取失败')
      },
      run: () => {},
    }),
  )
  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.match(button.title, /可用性检查失败/)
  assert.ok(warnings.some((message) => message.includes('enabled() 抛错')))
  assert.doesNotThrow(() => button.dispatch('click'))
  assert.equal(clicked.length, 0)
})

test('功能区：run 抛错时 notify 报告失败，onCommand 仍触发一次', () => {
  const { root, ribbon, notices, clicked } = createHarness()
  const originalError = console.error
  console.error = () => {}
  try {
    ribbon.registerCommand(
      command({
        id: 'plug.model.member',
        group: 'G',
        title: '构件',
        run: () => {
          throw new Error('后端没有响应')
        },
      }),
    )
    const button = commandButton(root, 'plug.model.member')
    assert.ok(button !== undefined)
    button.dispatch('click')
    assert.equal(notices.length, 1)
    assert.match(notices[0] ?? '', /命令「构件」执行失败：后端没有响应/)
    assert.equal(clicked.length, 1, '点击出口只报一次，不因命令失败而丢埋点')
  } finally {
    console.error = originalError
  }
})

// ── 注销 / 选项卡注册 / destroy ───────────────────────────────

test('功能区：off() 从 DOM 移除命令，重复注销无副作用，旧按钮不再触发', () => {
  const { root, ribbon, clicked } = createHarness()
  let runs = 0
  const off = ribbon.registerCommand(
    command({ id: 'plug.model.member', group: 'G', run: () => runs += 1 }),
  )
  const button = commandButton(root, 'plug.model.member')
  assert.ok(button !== undefined)
  off()
  assert.equal(commandButton(root, 'plug.model.member'), undefined, '注销后 DOM 必须移除')
  off()

  // 旧引用上的监听器不能把已注销的命令再执行一次
  button.dispatch('click')
  assert.equal(runs, 0)
  assert.equal(clicked.length, 0)
})

test('功能区：平台默认选项卡顺序 —— 对象页签在定义与荷载之间，空指定页保留槽位', () => {
  // P349：原「指定」页按对象拆成 节点 / 框架 / 面 / 体块 / 连接 五个页签，
  // 顺序是产品约定（按对象由点到体找命令）。`assign` 槽位仍保留在平台默认表，
  // 但 struct profile 不再注册命令，空页签不会挂进 DOM（另见可见性测试）。
  // P313：平台不再有「工具」页签。
  const ids = PLATFORM_RIBBON_TABS.map((tab) => tab.id)
  assert.deepEqual(ids, [
    'file',
    'model',
    'define',
    'nodes',
    'frames',
    'surfaces',
    'solids',
    'links',
    'assign',
    'load',
    'analysis',
    'result',
    'view',
  ])
  const titleOf = (id: string): unknown => {
    const tab = PLATFORM_RIBBON_TABS.find((candidate) => candidate.id === id)
    return typeof tab?.title === 'function' ? tab.title() : tab?.title
  }
  assert.equal(titleOf('nodes'), '节点')
  assert.equal(titleOf('frames'), '框架与索')
  assert.equal(titleOf('surfaces'), '面')
  assert.equal(titleOf('solids'), '体块')
  assert.equal(titleOf('links'), '连接')
  assert.equal(titleOf('assign'), '指定')
})

test('功能区：平台页签 order 是固定槽位，插件页签插进空隙', () => {
  // CAD 的「编辑」在 15、「曲线」85…「变换」90，平台槽位必须可预期，
  // 否则插件页签会整体落错位置。P349 的对象页签占 31–35，assign 的 40 空槽位
  // 留给仍注册 assign 命令的宿主/profile。
  assert.deepEqual(
    PLATFORM_RIBBON_TABS.map((tab) => [tab.id, tab.order]),
    [
      ['file', 10],
      ['model', 20],
      ['define', 30],
      ['nodes', 31],
      ['frames', 32],
      ['surfaces', 33],
      ['solids', 34],
      ['links', 35],
      ['assign', 40],
      ['load', 50],
      ['analysis', 60],
      ['result', 70],
      ['view', 80],
    ],
  )
})

test('功能区：setTabEnabled 命中页签 → 灰显/不可点/aria；未知 id 返回 false', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { ribbon, root } = harness

  assert.equal(ribbon.setTabEnabled('nope', false), false, '未知 id 不命中')
  assert.equal(ribbon.setTabEnabled('result', false), true)
  const button = tabButton(root, 'result')
  // 灰显由 `button.bio-tab:disabled` 承担，前提是原生 disabled 真的置上；
  // aria-disabled 给读屏，class 给检查脚本/主题覆盖。
  assert.equal(button.disabled, true)
  assert.equal(button.getAttribute('aria-disabled'), 'true')
  assert.equal(button.classList.contains('is-disabled'), true)
  assert.equal(
    ribbon.tabs.find((tab) => tab.id === 'result')?.enabled,
    false,
    'Ribbon.tabs 暴露与真实可点击状态同源的 enabled 查询',
  )

  // 重复禁用是幂等的，仍算命中
  assert.equal(ribbon.setTabEnabled('result', false), true)

  assert.equal(ribbon.setTabEnabled('result', true), true)
  assert.equal(button.disabled, false)
  assert.equal(button.getAttribute('aria-disabled'), 'false')
  assert.equal(button.classList.contains('is-disabled'), false)
  assert.equal(ribbon.tabs.find((tab) => tab.id === 'result')?.enabled, true)
})

test('功能区：禁用的页签点击不切换（内容区不进入不该看的页）', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { ribbon, root, warnings } = harness
  let runs = 0
  ribbon.registerCommand(
    command({
      id: 'plug.result.open',
      tab: 'result',
      group: '结果',
      run: () => (runs += 1),
    }),
  )
  ribbon.setTabEnabled('result', false)
  tabButton(root, 'result').dispatch('click')
  assert.equal(ribbon.activeTab, 'model', '禁用页签点不动，停在原页')
  assert.equal(runs, 0, '也不该执行该页的命令')
  assert.ok(warnings.some((message) => message.includes('已被禁用')))
})

test('功能区：禁用当前页签自动退回上一可用页；恢复后不强行拉回', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { ribbon, root } = harness

  ribbon.setActiveTab('load')
  ribbon.setActiveTab('result')
  ribbon.setTabEnabled('result', false)
  assert.equal(ribbon.activeTab, 'load', '退回上一可用页，而不是留在空白/禁用页')
  assert.equal(tabPanel(root, 'load').hidden, false)

  // 恢复只让页签重新可点，不替用户做"回到结果页"的决定
  ribbon.setTabEnabled('result', true)
  assert.equal(ribbon.activeTab, 'load')
  assert.equal(tabButton(root, 'result').disabled, false)
  ribbon.setActiveTab('result')
  assert.equal(ribbon.activeTab, 'result')
})

test('功能区：唯一可用页被禁用时清空激活页，恢复后自动落位', () => {
  const harness = createHarness({ tabs: [{ id: 'model', title: '建模' }] })
  const { ribbon } = harness
  ribbon.registerCommand(
    command({ id: 'plug.model.x', tab: 'model', group: 'G', planned: '夹具占位' }),
  )
  assert.equal(ribbon.activeTab, 'model')
  ribbon.setTabEnabled('model', false)
  assert.equal(ribbon.activeTab, '', '没有可用页时不能停在禁用页')
  assert.equal(ribbon.setTabEnabled('model', true), true)
  assert.equal(ribbon.activeTab, 'model', '恢复后自动回到第一个可用页')
})

test('功能区：键盘 ←/→ 跳过禁用页签', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { ribbon, root } = harness
  ribbon.setTabEnabled('load', false)
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)
  // 从「建模」向右：结果（跳过被禁用的荷载）
  bar.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ribbon.activeTab, 'result')
  // 再向右循环回「建模」：仍然跳过荷载
  bar.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ribbon.activeTab, 'model')
})

test('功能区：empty 页无命令也显示说明；keepEmpty 页不画空态', () => {
  const harness = createHarness({
    tabs: [
      { id: 'file', title: '文件', order: 10 },
      { id: 'view', title: '视图', order: 80 },
      { id: 'tools', title: '工具', order: 1000, keepEmpty: true },
    ],
  })
  const { root, ribbon } = harness
  ribbon.registerCommand(
    command({ id: 'host.file.open', tab: 'file', group: '文件', planned: '打开' }),
  )
  ribbon.registerCommand(
    command({ id: 'cad.view.fit', tab: 'view', group: '视图', planned: '适应' }),
  )
  ribbon.registerTab({ id: 'edit', title: '编辑', order: 15 })
  ribbon.registerCommand(
    command({ id: 'cad.edit.undo', tab: 'edit', group: '历史', planned: '撤销' }),
  )
  ribbon.registerTab({ id: 'curve', title: '曲线', order: 85 })
  ribbon.registerCommand(
    command({ id: 'cad.curve.line', tab: 'curve', group: '创建', planned: '线' }),
  )
  // 注释：零命令 + empty：页签保留，面板是说明而不是禁用假按钮。
  ribbon.registerTab({
    id: 'annotate',
    title: '注释',
    order: 89,
    empty: {
      title: '暂无标注命令',
      hint: '标注功能待接入：尺寸 / 文字 / 引线 / 标高 / 剖切符号 / 测量',
    },
  })

  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((element) => element.dataset['tab']),
    ['file', 'edit', 'view', 'curve', 'annotate', 'tools'],
    '插件 order 决定页签插在平台槽位的哪个空隙',
  )

  const annotate = tabPanel(root, 'annotate')
  assert.equal(byClass(annotate, 'bio-shell-ribbon-button').length, 0, '空态页不能有假按钮')
  const empty = byClassOne(annotate, 'bio-shell-ribbon-empty')
  assert.ok(empty !== undefined, '空态页要渲染说明节点')
  assert.equal(empty.dataset['tab'], 'annotate')
  assert.equal(empty.getAttribute('role'), 'note')
  assert.equal(
    byClassOne(empty, 'bio-shell-ribbon-empty-title')?.textContent,
    '暂无标注命令',
  )
  assert.match(
    byClassOne(empty, 'bio-shell-ribbon-empty-hint')?.textContent ?? '',
    /标注功能待接入：尺寸 \/ 文字 \/ 引线/,
  )

  // 只声明 keepEmpty 的工具页仍是"空面板"，说明文字只属于声明了 empty 的页。
  assert.equal(
    byClassOne(tabPanel(root, 'tools'), 'bio-shell-ribbon-empty'),
    undefined,
  )
})

test('功能区：「文件」永远排第一，插件用更小的 order 也不能插到它前面', () => {
  const harness = createHarness({
    tabs: [
      { id: 'file', title: '文件' },
      { id: 'model', title: '建模' },
    ],
  })
  seedTabs(harness)
  harness.ribbon.registerCommand(
    command({ id: 'host.file.open', tab: 'file', group: '文件', planned: '打开' }),
  )
  const cadTab = harness.ribbon.registerTab({ id: 'cad.start', title: '开始', order: 10 })
  const cadCommand = harness.ribbon.registerCommand(
    command({ id: 'cad.tool.line', tab: 'cad.start', group: '绘制', planned: '线' }),
  )
  assert.deepEqual(
    byClass(harness.root, 'bio-shell-ribbon-tab').map((element) => element.textContent),
    ['文件', '开始', '建模'],
  )
  cadCommand()
  cadTab()
})

test('功能区：registerTab 按 order 插入、可切换；注销活动选项卡后回退到第一个', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root, ribbon, states } = harness
  ribbon.registerTab({ id: 'define', title: '定义', order: 50 })
  // 新选项卡还没有命令 → 不显示（空页签不渲染）
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((element) => element.dataset['tab']),
    ['model', 'load', 'result'],
  )

  const offDefineCommand = ribbon.registerCommand(
    command({ id: 'plug.define.material', tab: 'define', group: '材料', planned: 'X' }),
  )
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((element) => element.dataset['tab']),
    ['define', 'model', 'load', 'result'],
    'order 50 + 有命令的新选项卡排在默认 order 100 的选项卡之前',
  )
  // 新选项卡排在折叠按钮之前
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)
  assert.equal(bar.childNodes.at(-1), byClassOne(root, 'bio-shell-ribbon-collapse'))

  ribbon.setActiveTab('define')
  assert.equal(ribbon.activeTab, 'define')

  const offTab = ribbon.registerTab({ id: 'temp', title: '临时', order: 200 })
  const offTempCommand = ribbon.registerCommand(
    command({ id: 'plug.temp.thing', tab: 'temp', group: '临时组', planned: 'X' }),
  )
  ribbon.setActiveTab('temp')
  assert.equal(ribbon.activeTab, 'temp')

  offTab()
  assert.equal(ribbon.activeTab, 'define', '注销当前选项卡后回到第一个有命令的选项卡')
  assert.equal(byClass(root, 'bio-shell-ribbon-tab').length, 4)
  assert.ok(states.some((state) => state.tab === 'define'))

  offTempCommand()
  offDefineCommand()
})

test('功能区：注销选项卡时它上面的命令移到最后一个选项卡并告警', () => {
  const { root, ribbon, warnings } = createHarness()
  const offTab = ribbon.registerTab({ id: 'temp', title: '临时', order: 200 })
  ribbon.registerCommand(
    command({ id: 'plug.temp.thing', tab: 'temp', group: '临时组', planned: 'X' }),
  )
  offTab()
  assert.equal(
    commandButton(tabPanel(root, 'result'), 'plug.temp.thing')?.dataset['command'],
    'plug.temp.thing',
  )
  assert.ok(warnings.some((message) => message.includes('已移到')))
})

test('功能区：destroy 解绑 Ctrl+F1 与选项卡键盘监听，移除 DOM 与样式', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { doc, root, ribbon } = harness
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)
  const styleCount = doc.head.childNodes.length
  assert.ok(styleCount >= 1)

  ribbon.destroy()
  assert.equal(root.parentNode, null, '根节点要从文档里移除')
  assert.ok(doc.head.childNodes.length < styleCount, '注入的样式要移除')

  // 解绑：折叠快捷键不再生效，选项卡键盘也不再切换
  const event = doc.dispatch('keydown', { key: 'F1', ctrlKey: true })
  assert.equal(event.defaultPrevented, false)
  assert.equal(ribbon.collapsed, false)
  bar.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(ribbon.activeTab, 'model')

  // 幂等
  assert.doesNotThrow(() => ribbon.destroy())
})

test('功能区：样式钉住 28+90 的高度与折叠时的 [hidden] 内容区（不靠 UA 样式碰运气）', () => {
  // 展开 118 = 28（选项卡）+ 90（内容），折叠 28
  assert.match(RIBBON_STYLES, /height: 132px/)
  assert.match(RIBBON_STYLES, /height: 104px/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon\.is-collapsed \{\s*height: 28px/)
  // 作者样式 .bio-shell-ribbon-body{display:flex} 的优先级与 UA 的 [hidden] 相同，
  // 必须显式再关一次，否则折叠后内容会溢出 28px 的根节点
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-body\[hidden\] \{\s*display: none/)
})

test('功能区：品牌字标画在选项卡条最左，选项卡增删后仍在最左；无 tooltip 时不写 title', () => {
  const harness = createHarness({ brand: { label: 'BiO', title: 'Building-in-One' } })
  seedTabs(harness)
  const bar = byClassOne(harness.root, 'bio-shell-ribbon-tabs')
  const brand = byClassOne(harness.root, 'bio-shell-ribbon-brand')
  assert.ok(bar !== undefined)
  assert.ok(brand !== undefined)
  assert.equal(brand.textContent, 'BiO')
  assert.equal(brand.title, 'Building-in-One')
  assert.equal(bar.childNodes[0], brand, '品牌字标在选项卡最左')

  // 新增/注销选项卡都会重建选项卡条：品牌字标不能被挤到后面，也不能消失
  const off = harness.ribbon.registerTab({ id: 'extra', title: '扩展' })
  assert.equal(bar.childNodes[0], brand, '新增选项卡后品牌字标仍在最左')
  off()
  assert.equal(bar.childNodes[0], brand, '注销选项卡后品牌字标仍在最左')

  const fresh = createHarness({ brand: { label: 'BiO' } })
  assert.equal(
    byClassOne(fresh.root, 'bio-shell-ribbon-brand')?.getAttribute('title'),
    null,
    '没有 tooltip 时不写 title 属性',
  )
})

test('功能区：没传 brand 时选项卡条没有品牌块（宿主没标题不留占位）', () => {
  const harness = createHarness()
  seedTabs(harness)
  const { root } = harness
  assert.equal(byClass(root, 'bio-shell-ribbon-brand').length, 0)
  const bar = byClassOne(root, 'bio-shell-ribbon-tabs')
  assert.ok(bar !== undefined)
  assert.equal(bar.childNodes[0], tabButton(root, 'model'), '第一个子节点直接是选项卡')
})

test('功能区：内容区横向滚动样式与分组留白（组内换列、高度契约不变）', () => {
  // 横向滚动 + 细滚动条：窄屏下整条内容区横滚，分组不折到第二行
  assert.match(
    RIBBON_STYLES,
    /\.bio-shell-ribbon-body\.bio-scroll-x \{[^}]*overflow-x:\s*auto/,
  )
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-body\.bio-scroll-x \{[^}]*overflow-y:\s*hidden/)
  assert.match(RIBBON_STYLES, /scrollbar-width:\s*thin/)

  // 内容区不提交宽度给 flex 压缩：面板/分组保持原宽，多了就横滚。
  // 组内的 `.bio-shell-ribbon-items` **换的是列**（列优先），不是折到第二行。
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-panel \{[^}]*flex:\s*0 0 auto/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-group \{[^}]*flex:\s*0 0 auto/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-items \{[^}]*flex-wrap:\s*wrap/)

  // 分组名的左右留白 ≥ 10px（文字不再贴分隔线）
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-group \{[^}]*padding:\s*0 10px/)
  // 首组左侧、末组右侧也要有分隔线：首组靠 :first-child 补 border-left，
  // 末组不再被 :last-child 抑制 border-right，因此两端都能看到线。
  assert.match(
    RIBBON_STYLES,
    /\.bio-shell-ribbon-group:first-child \{[^}]*border-left:\s*1px solid var\(--bio-ribbon-line\)/,
  )
  assert.doesNotMatch(RIBBON_STYLES, /\.bio-shell-ribbon-group:last-child \{[^}]*border-right:\s*none/)

test('功能区：窄屏下选项卡条自己横滚，折叠按钮钉在右缘（页签不被裁掉）', () => {
  // 旧实现 \`overflow: hidden\`：560px 实测「工具」被裁到视口外、折叠按钮出屏。
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-tabs \{[^}]*overflow-x:\s*auto/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-tabs \{[^}]*overflow-y:\s*hidden/)
  assert.match(RIBBON_STYLES, /scrollbar-width:\s*thin/)
  // 折叠按钮是常驻控件：sticky 贴右缘 + 不透明底色（不是绝对定位盖住页签）。
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-collapse \{[^}]*position:\s*sticky/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-collapse \{[^}]*right:\s*0/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-collapse \{[^}]*z-index:\s*1/)
  assert.doesNotMatch(
    RIBBON_STYLES,
    /\.bio-shell-ribbon-collapse \{[^}]*position:\s*absolute/,
    "绝对定位会让折叠按钮脱离 flex 流、在窄屏盖住最后一个页签",
  )
})

test('功能区：触屏长按/滚动不被按钮拦截（touch-action: manipulation）', () => {
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button \{[^}]*touch-action:\s*manipulation/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button \{[^}]*-webkit-touch-callout:\s*none/)
})
  // 组名与按钮之间 4–6px
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-group \{[^}]*gap:\s*4px/)
  // 104px 内容区仍算得下：3（上边距）+ 70（按钮）+ 4（间隙）+ 12（组名）+ 4（下留白）+ 1（线）
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-body \{[^}]*padding:\s*3px 8px 4px/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-group-label \{[^}]*flex:\s*0 0 12px/)
})

test('功能区：小按钮列优先堆叠成多列，22 × 3 + 2 × 2 = 70 恰好三个一列', () => {
  // 列优先换行：主轴纵向，一列放不下就向右换列；`align-content` 在 column
  // 方向是**水平**分布（分列），所以只用来把列靠左，不参与垂直对齐。
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-items \{[^}]*flex-direction:\s*column/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-items \{[^}]*flex-wrap:\s*wrap/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-items \{[^}]*align-content:\s*flex-start/)
  // 列布局只发生在 70px 内部：132 = 28（选项卡）+ 104（内容区）
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-items \{[^}]*height:\s*70px/)

  // 从样式里读出数字而不是复述注释：三个小按钮 + 两个间隙必须恰好等于列高。
  const itemsRule = /\.bio-shell-ribbon-items \{[^}]*\}/.exec(RIBBON_STYLES)?.[0] ?? ''
  const smallRule = /\.bio-shell-ribbon-button\.is-small \{[^}]*\}/.exec(RIBBON_STYLES)?.[0] ?? ''
  const itemsHeight = Number(/height:\s*(\d+)px/.exec(itemsRule)?.[1] ?? Number.NaN)
  const gap = Number(/gap:\s*(\d+)px/.exec(itemsRule)?.[1] ?? Number.NaN)
  const smallHeight = Number(/height:\s*(\d+)px/.exec(smallRule)?.[1] ?? Number.NaN)
  assert.equal(itemsHeight, 70, '列高必须仍是 70px（132px 总高契约）')
  assert.equal(smallHeight, 22, '小按钮高度 24 → 22：24 时三个一列放不下（76 > 70）')
  assert.equal(gap, 2)
  assert.equal(
    smallHeight * 3 + gap * 2,
    itemsHeight,
    '22 × 3 + 2 × 2 必须等于 70，否则一列只能放两个、省不下多少宽度',
  )

  // 大按钮独占一列：column 方向的主轴是高度，flex-basis 必须写 70（不是 56），
  // 否则按钮被压成 56 高、多出 12px 空列。56 是宽度，用 width 显式声明。
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button\.is-large \{[^}]*flex:\s*0 0 70px/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button\.is-large \{[^}]*width:\s*56px/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button\.is-large \{[^}]*height:\s*70px/)

  // 下拉 wrapper 跟随内部按钮高度（小按钮 22px）参与列布局，选中值的宽度上限保留
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-dropdown \{[^}]*align-items:\s*stretch/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button\.is-dropdown\.is-small \{[^}]*max-width:\s*180px/)

  // 22 / 70 是含边框的外沿高度：没有 border-box 时 22 会变成 24，整除关系失效
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-button \{[^}]*box-sizing:\s*border-box/)
})

test('功能区：同组小按钮保持注册顺序（列由 CSS 填充，测试替身只钉 DOM 顺序）', () => {
  const { root, ribbon } = createHarness()
  for (let index = 1; index <= 5; index += 1) {
    ribbon.registerCommand(
      command({
        id: `p.small.${index}`,
        title: `小按钮 ${index}`,
        tab: 'result',
        group: '显示',
        order: index,
        size: 'small',
        planned: 'X',
      }),
    )
  }

  const items = byClassOne(tabPanel(root, 'result'), 'bio-shell-ribbon-items')
  assert.ok(items !== undefined)
  // 5 个按钮在**同一个** items 容器里、按注册顺序排列：列优先布局按这个顺序
  // 从上到下填充，第 4 个才换列（3 + 2 两列）。不要按列分组 DOM——分组会让
  // 键盘 Tab 顺序与视觉顺序脱节，列必须交给 CSS 排版。
  assert.deepEqual(
    byClass(items, 'bio-shell-ribbon-button').map((button) => button.dataset['command']),
    ['p.small.1', 'p.small.2', 'p.small.3', 'p.small.4', 'p.small.5'],
  )
  assert.equal(items.childNodes.length, 5, '5 个小按钮都在同一个 items 容器里')
  // 说明：测试替身没有布局引擎，量不到"3 + 2 两列"的真实列数；真实列数与
  // 列内顺序由 Chromium 验收脚本断言（docs/ui-mockups/real/p40-acceptance.mjs：
  // 结果页 6 个按钮 = 2 列，混排时大按钮独占一列、顺序与注册一致）。
})

test('功能区：标题可以是函数，refresh() 重新求值并更新文字（不重建按钮）', () => {
  const harness = createHarness()
  let mode = '点线'
  harness.ribbon.registerCommand({
    id: 'p.display',
    title: () => `显示模式：${mode}`,
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.display')
  assert.ok(button !== undefined)
  assert.equal(button.textContent?.includes('显示模式：点线'), true)

  mode = '实体'
  harness.ribbon.refresh()
  assert.equal(button.textContent?.includes('显示模式：实体'), true)
  // 同一个 DOM 节点：refresh 不该重建按钮（否则点击瞬间丢焦点）
  assert.equal(commandButton(harness.root, 'p.display'), button)
})

test('功能区：勾选槽是 6px 圆点、在图标之前，勾选只切 is-on 不改宽度', () => {
  const harness = createHarness()
  let active = false
  harness.ribbon.registerCommand({
    id: 'p.toggle',
    title: '显示荷载',
    checked: () => active,
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.toggle')
  assert.ok(button !== undefined)
  const check = byClassOne(button, 'bio-ribbon-check')
  assert.ok(check !== undefined, '声明 checked 的命令必须有勾选槽')
  assert.equal(check.getAttribute('aria-hidden'), 'true')
  assert.equal(check.textContent, '', '槽里不写 ✓：圆点由 CSS 画')
  assert.equal(check.childNodes.length, 0, '槽内没有文字/字形节点')
  assert.equal(check.classList.contains('is-on'), false, '未勾选时没有 is-on')
  assert.equal(button.getAttribute('aria-pressed'), 'false', '未勾选时按钮 aria-pressed=false')

  // DOM 顺序：勾选槽 → 图标 → 文字。圆点在 icon 左侧，不夹在 icon 与文字之间。
  const icon = byClassOne(button, 'bio-shell-ribbon-icon')
  assert.ok(icon !== undefined)
  const label = byClassOne(button, 'bio-ribbon-label')
  assert.ok(label !== undefined)
  assert.deepEqual(
    [
      button.childNodes.indexOf(check),
      button.childNodes.indexOf(icon),
      button.childNodes.indexOf(label),
    ],
    [0, 1, 2],
    'DOM 顺序必须是 勾选槽 → 图标 → 文字',
  )

  // 槽恒定占位：宽度是 1em（与内容无关），所以圆点显隐不改变按钮宽度。
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check \{[^}]*width:\s*1em/)
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check \{[^}]*text-align:\s*center/)
  // 圆点：::before 6px、圆形、accent 色，默认 opacity:0。
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check::before \{[^}]*width:\s*6px/)
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check::before \{[^}]*height:\s*6px/)
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check::before \{[^}]*border-radius:\s*50%/)
  assert.match(
    RIBBON_STYLES,
    /\.bio-ribbon-check::before \{[^}]*background:\s*var\(--bio-ribbon-accent\)/,
  )
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check::before \{[^}]*opacity:\s*0/)
  // 勾选态只改透明度，规则里没有任何宽度/display 变化。
  assert.match(RIBBON_STYLES, /\.bio-ribbon-check\.is-on::before \{[^}]*opacity:\s*1/)
  assert.doesNotMatch(RIBBON_STYLES, /\.bio-ribbon-check\.is-on[^{]*\{[^}]*width:/)
  // 大按钮（56×70）把槽绝对定位成图标左上角标，避免额外一行挤压标签。
  assert.match(
    RIBBON_STYLES,
    /\.bio-shell-ribbon-button\.is-large \.bio-ribbon-check \{[^}]*position:\s*absolute/,
  )

  active = true
  harness.ribbon.refresh()
  assert.equal(check.classList.contains('is-on'), true, '勾选时槽带 is-on')
  assert.equal(check.textContent, '', '勾选态也不写文字')
  assert.equal(button.getAttribute('aria-pressed'), 'true')
  assert.equal(button.textContent?.includes('显示荷载'), true)
  // 标签节点与按钮节点都不重建，勾选只切槽的 class。
  assert.equal(byClassOne(button, 'bio-ribbon-label')?.textContent, '显示荷载')
  assert.equal(commandButton(harness.root, 'p.toggle'), button)
  assert.equal(button.childNodes.length, 3)

  // 连续 refresh：class 保持、DOM 顺序与节点数不变（真实宽度由 p62 真机脚本量）。
  harness.ribbon.refresh()
  harness.ribbon.refresh()
  assert.equal(check.classList.contains('is-on'), true)
  assert.deepEqual(
    [button.childNodes.indexOf(check), button.childNodes.indexOf(icon), button.childNodes.indexOf(label)],
    [0, 1, 2],
  )
  assert.equal(commandButton(harness.root, 'p.toggle'), button)

  active = false
  harness.ribbon.refresh()
  assert.equal(check.classList.contains('is-on'), false, '取消勾选必须去掉 is-on，而不是删掉槽')
  assert.equal(check.textContent, '')
  assert.equal(button.getAttribute('aria-pressed'), 'false')
})

test('功能区：未声明 checked 的命令没有勾选槽，渲染与从前一致（图标 + 文字两个节点）', () => {
  const harness = createHarness()
  harness.ribbon.registerCommand({
    id: 'p.plain',
    title: '显示荷载',
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.plain')
  assert.ok(button !== undefined)
  assert.equal(byClassOne(button, 'bio-ribbon-check'), undefined)
  assert.equal(button.childNodes.length, 2, '只有图标 + 标签，不多一个占位槽')
})

test('功能区：refresh() 同时更新标签与勾选槽，且不重建按钮', () => {
  const harness = createHarness()
  let label = '显示荷载'
  let active = false
  harness.ribbon.registerCommand({
    id: 'p.both',
    title: () => label,
    checked: () => active,
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.both')
  assert.ok(button !== undefined)
  const check = byClassOne(button, 'bio-ribbon-check')
  assert.ok(check !== undefined)

  label = '隐藏荷载'
  active = true
  harness.ribbon.refresh()
  assert.equal(byClassOne(button, 'bio-ribbon-label')?.textContent, '隐藏荷载')
  assert.equal(check.classList.contains('is-on'), true)
  assert.equal(check.textContent, '')
  assert.equal(commandButton(harness.root, 'p.both'), button)
})

test('功能区：checked() 抛错 → 按未勾选渲染并只告警一次（不拖垮整条 Ribbon）', () => {
  const harness = createHarness()
  let broken = false
  harness.ribbon.registerCommand({
    id: 'p.checked-boom',
    title: '显示荷载',
    checked: () => {
      if (broken) throw new Error('checked boom')
      return true
    },
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.checked-boom')
  assert.ok(button !== undefined)
  const check = byClassOne(button, 'bio-ribbon-check')
  assert.ok(check !== undefined)
  assert.equal(check.classList.contains('is-on'), true)
  assert.equal(button.getAttribute('aria-pressed'), 'true')

  broken = true
  harness.ribbon.refresh()
  assert.equal(check.classList.contains('is-on'), false, '求值失败按未勾选渲染，按钮仍在')
  assert.equal(check.textContent, '')
  assert.equal(button.getAttribute('aria-pressed'), 'false')
  const warningsBefore = harness.warnings.filter((message) => message.includes('checked() 抛错')).length
  assert.equal(warningsBefore, 1)

  harness.ribbon.refresh()
  assert.equal(
    harness.warnings.filter((message) => message.includes('checked() 抛错')).length,
    1,
    '同一个命令的 checked 错误只告警一次',
  )
  assert.equal(commandButton(harness.root, 'p.checked-boom'), button, '坏 checked 不能让按钮消失')
})

test('功能区：标题函数在注册时抛错 → 直接拒绝注册（fail fast）', () => {
  const harness = createHarness()
  assert.throws(
    () =>
      harness.ribbon.registerCommand({
        id: 'p.broken',
        title: () => {
          throw new Error('boom')
        },
        tab: 'model',
        group: '显示',
      }),
    /标题函数不可用/,
  )
})

test('功能区：标题函数在运行期抛错 → 告警并退回 id，按钮不消失', () => {
  const harness = createHarness()
  let broken = false
  harness.ribbon.registerCommand({
    id: 'p.later',
    title: () => {
      if (broken) throw new Error('later boom')
      return '显示荷载'
    },
    tab: 'model',
    group: '显示',
  })
  const button = commandButton(harness.root, 'p.later')
  assert.ok(button !== undefined)

  broken = true
  harness.ribbon.refresh()
  assert.equal(button.textContent?.includes('p.later'), true)
  assert.equal(
    harness.warnings.some((message) => message.includes('标题函数抛错')),
    true,
  )
})


test('样式：内容区必须有底部留白（组名不能贴面板下边缘）', () => {
  assert.match(RIBBON_STYLES, /padding: 3px 8px 4px/)
})

// ── 下拉命令 ──────────────────────────────────────────────────

interface DropdownFixture {
  readonly command: RibbonDropdownCommand
  readonly selectedCalls: string[]
  setChoices(choices: readonly RibbonChoice[]): void
  setSelected(value: string | undefined): void
  fail(message: string | null): void
}

/**
 * 造一条可变的下拉命令：测试通过闭包改 choices/selected/抛错开关，
 * 再调 `ribbon.refresh()` 验证功能区是否重新求值。
 */
function dropdownFixture(overrides: Partial<RibbonDropdownCommand> = {}): DropdownFixture {
  const selectedCalls: string[] = []
  let choices: RibbonChoice[] = [
    { value: 'dead', label: '恒载 · 工况' },
    { value: 'wind', label: '风载 · 工况' },
    { value: 'combo', label: '基本组合 · 组合' },
  ]
  let selected: string | undefined = 'dead'
  let failure: string | null = null

  const command: RibbonDropdownCommand = {
    id: 'plug.result.case',
    kind: 'dropdown',
    title: '工况 / 组合',
    tab: 'result',
    group: '工况',
    order: 90,
    size: 'small',
    options: () => {
      if (failure !== null) throw new Error(failure)
      return choices
    },
    selected: () => selected,
    select: (value) => {
      selectedCalls.push(value)
      selected = value
    },
    ...overrides,
  }

  return {
    command,
    selectedCalls,
    setChoices(next) {
      choices = [...next]
    },
    setSelected(value) {
      selected = value
    },
    fail(message) {
      failure = message
    },
  }
}

function menuOf(doc: StubDocument): StubElement | undefined {
  return byClassOne(doc.body, 'bio-shell-ribbon-menu')
}

function menuItems(doc: StubDocument): StubElement[] {
  return byClass(doc.body, 'bio-shell-ribbon-menu-item')
}

test('下拉：渲染成按钮 + ▾，按钮文字是当前选中项标签', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)

  const button = commandButton(harness.root, 'plug.result.case')
  assert.ok(button !== undefined)
  assert.equal(button.classList.contains('is-dropdown'), true)
  assert.equal(button.getAttribute('aria-haspopup'), 'listbox')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  // 选中值决定按钮文字；标签里的类型后缀来自选项本身
  assert.match(button.textContent ?? '', /恒载 · 工况/)
  assert.match(button.textContent ?? '', /▾/)
  // 未打开时菜单不在文档里（不占用 body，也不会被误当可见）
  assert.equal(menuOf(harness.doc), undefined)
  assert.equal(harness.warnings.length, 0)
})

test('下拉：点击打开菜单，选项按顺序渲染，当前项有 is-selected', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  const button = commandButton(harness.root, 'plug.result.case')
  assert.ok(button !== undefined)

  button.dispatch('click')
  const menu = menuOf(harness.doc)
  assert.ok(menu !== undefined, '点击后菜单应挂到 document.body')
  assert.equal(menu.hidden, false)
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(menu.style.position, 'absolute', '菜单绝对定位在按钮下方')
  assert.equal(menu.style.zIndex, '30', '高于功能区内容区、低于对话框（40）')
  assert.deepEqual(
    menuItems(harness.doc).map((item) => item.textContent),
    ['恒载 · 工况', '风载 · 工况', '基本组合 · 组合'],
  )
  assert.deepEqual(
    menuItems(harness.doc).map((item) => item.getAttribute('aria-selected')),
    ['true', 'false', 'false'],
  )

  // 再点一次关闭
  button.dispatch('click')
  assert.equal(menuOf(harness.doc), undefined)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('下拉：点击选项调用 select(value)，关闭菜单并保持按钮文字同步', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')

  const wind = menuItems(harness.doc).find((item) => item.dataset['value'] === 'wind')
  assert.ok(wind !== undefined)
  wind.dispatch('click')

  assert.deepEqual(fixture.selectedCalls, ['wind'])
  assert.equal(menuOf(harness.doc), undefined, '选中后菜单关闭')
  harness.ribbon.refresh()
  const button = commandButton(harness.root, 'plug.result.case')
  assert.ok(button !== undefined)
  assert.match(button.textContent ?? '', /风载 · 工况/)
  assert.equal(harness.clicked.length, 1, '选中也走 onCommand 出口（埋点一次）')
})

test('下拉：↑/↓ 移动、Enter 选中、Esc 关闭并回到按钮', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')
  const menu = menuOf(harness.doc)
  assert.ok(menu !== undefined)

  // 初始焦点在选中项（恒载）；↓ 到风载，↓ 到基本组合，↑ 回到风载
  const activeItemText = () =>
    menuItems(harness.doc).find((item) => item.classList.contains('is-active'))?.textContent
  menu.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(activeItemText(), '风载 · 工况')
  menu.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(activeItemText(), '基本组合 · 组合')
  menu.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(activeItemText(), '风载 · 工况')

  const enter = menu.dispatch('keydown', { key: 'Enter' })
  assert.equal(enter.defaultPrevented, true)
  assert.deepEqual(fixture.selectedCalls, ['wind'])
  assert.equal(menuOf(harness.doc), undefined)

  // Esc：打开后按 Esc 关闭，不选中
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')
  const reopened = menuOf(harness.doc)
  assert.ok(reopened !== undefined)
  const escape = reopened.dispatch('keydown', { key: 'Escape' })
  assert.equal(escape.defaultPrevented, true)
  assert.equal(menuOf(harness.doc), undefined)
  assert.deepEqual(fixture.selectedCalls, ['wind'])
})

test('下拉：refresh() 重算 options()/selected()，标签与打开的菜单一起更新', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')

  fixture.setChoices([
    { value: 'dead', label: '恒载 · 工况' },
    { value: 'seismic', label: '地震 · 工况' },
  ])
  fixture.setSelected('seismic')
  harness.ribbon.refresh()

  assert.deepEqual(
    menuItems(harness.doc).map((item) => item.dataset['value']),
    ['dead', 'seismic'],
    'refresh 不重建按钮，但菜单内容要跟着选项变',
  )
  assert.deepEqual(
    menuItems(harness.doc).map((item) => item.getAttribute('aria-selected')),
    ['false', 'true'],
  )
  assert.match(
    commandButton(harness.root, 'plug.result.case')?.textContent ?? '',
    /地震 · 工况/,
  )
})

test('下拉：选项为空 → 按钮禁用，tooltip 写 disabledReason（无则写"没有可选项"）', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  const withReason = dropdownFixture({
    id: 'plug.result.case2',
    enabled: () => false,
    disabledReason: () => '结果已过期，请重新求解',
  })
  // 第二个命令用同一份可变数据（先注册第一条再清空选项）
  fixture.setChoices([])
  harness.ribbon.registerCommand(fixture.command)
  harness.ribbon.registerCommand(withReason.command)

  const disabled = commandButton(harness.root, 'plug.result.case')
  assert.ok(disabled !== undefined)
  assert.equal(disabled.classList.contains('is-disabled'), true)
  assert.equal(disabled.getAttribute('aria-disabled'), 'true')
  assert.match(disabled.title, /没有可选项/)

  // 点禁用按钮不打开菜单
  disabled.dispatch('click')
  assert.equal(menuOf(harness.doc), undefined)

  // 命令自己给出禁用原因时优先用它（例如"结果已过期"）
  const reasonButton = commandButton(harness.root, 'plug.result.case2')
  assert.ok(reasonButton !== undefined)
  assert.equal(reasonButton.classList.contains('is-disabled'), true)
  assert.equal(reasonButton.title, '结果已过期，请重新求解')
})

test('下拉：options() 抛错 → 按钮仍可用，菜单显示「选项加载失败」，同一错误只告警一次', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  fixture.fail('数据源离线')
  harness.ribbon.refresh()
  harness.ribbon.refresh()

  const button = commandButton(harness.root, 'plug.result.case')
  assert.ok(button !== undefined)
  assert.equal(button.classList.contains('is-disabled'), false, '加载失败不能把按钮禁掉')
  assert.match(button.title, /选项加载失败：数据源离线/)

  const warnings = harness.warnings.filter((message) => message.includes('options() 抛错'))
  assert.equal(warnings.length, 1, '同一句错误只告警一次')

  button.dispatch('click')
  const menu = menuOf(harness.doc)
  assert.ok(menu !== undefined)
  assert.match(menu.textContent ?? '', /选项加载失败：数据源离线/)

  // 恢复正常后：错误提示消失，菜单重新列出选项
  fixture.fail(null)
  harness.ribbon.refresh()
  const recovered = menuOf(harness.doc)
  assert.ok(recovered !== undefined)
  assert.match(recovered.textContent ?? '', /恒载 · 工况/)
})

test('下拉：点击菜单外关闭；点击按钮/菜单内部不关闭', () => {
  const harness = createHarness()
  const fixture = dropdownFixture()
  harness.ribbon.registerCommand(fixture.command)
  const button = commandButton(harness.root, 'plug.result.case')
  assert.ok(button !== undefined)

  button.dispatch('click')
  const menu = menuOf(harness.doc)
  assert.ok(menu !== undefined)

  // 菜单内部：不关闭（菜单项自己的 click 负责关闭）
  harness.doc.dispatch('pointerdown', { target: menu })
  assert.ok(menuOf(harness.doc) !== undefined)

  // 功能区按钮：不关闭（随后 click 会 toggle）
  harness.doc.dispatch('pointerdown', { target: button })
  assert.ok(menuOf(harness.doc) !== undefined)

  // 别处按下：关闭
  harness.doc.dispatch('pointerdown', { target: harness.doc.body })
  assert.equal(menuOf(harness.doc), undefined)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('下拉：折叠（setCollapsed / Ctrl+F1）时关闭菜单', () => {
  const harness = createHarness()
  harness.ribbon.registerCommand(dropdownFixture().command)
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')
  assert.ok(menuOf(harness.doc) !== undefined)

  harness.ribbon.setCollapsed(true)
  assert.equal(menuOf(harness.doc), undefined, '折叠后菜单不能留在画布上')

  // Ctrl+F1 走同一条 setCollapsed 路径
  harness.ribbon.setCollapsed(false)
  commandButton(harness.root, 'plug.result.case')?.dispatch('click')
  assert.ok(menuOf(harness.doc) !== undefined)
  harness.doc.dispatch('keydown', { key: 'F1', ctrlKey: true })
  assert.equal(menuOf(harness.doc), undefined)
})

test('下拉：注册时缺 options/selected/select 抛可操作错误', () => {
  const harness = createHarness()
  const broken = {
    id: 'plug.result.broken',
    kind: 'dropdown',
    title: '坏下拉',
    tab: 'result',
    group: '工况',
    selected: () => undefined,
    select: () => {},
  }
  assert.throws(
    () => harness.ribbon.registerCommand(broken as unknown as RibbonDropdownCommand),
    /缺少 options\(\)/,
  )
})

test('样式：下拉菜单内部滚动上限约 320px，且层级低于对话框', () => {
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-menu \{[^}]*max-height:\s*320px/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-menu \{[^}]*overflow-y:\s*auto/)
  assert.match(RIBBON_STYLES, /\.bio-shell-ribbon-menu \{[^}]*z-index:\s*30/)
})


test('下拉按钮：没有图标时不留"首字当图标"的回退（否则像文字被截断）', () => {
  const doc = new StubDocument()
  const ribbon = createRibbon({ doc: doc as unknown as Document, tabs: TABS })
  ribbon.registerCommand({
    id: 'demo.case',
    title: '工况 / 组合',
    tab: 'result',
    group: '工况',
    size: 'small',
    kind: 'dropdown',
    options: () => [{ value: 'a', label: '恒载 · 工况' }],
    selected: () => 'a',
    select: () => {},
  })
  ribbon.refresh()
  const button = commandButton(ribbon.root as unknown as StubElement, 'demo.case')
  assert.ok(button !== undefined)
  assert.equal(
    byClass(button, 'bio-shell-ribbon-icon-text').length,
    0,
    '下拉按钮不应有文字回退图标',
  )
  assert.match(button.textContent ?? '', /恒载 · 工况/)
})

test('命令 tone：函数在 refresh() 时重新求值，未知值忽略', () => {
  const harness = createHarness()
  seedTabs(harness)
  let tone: 'ok' | 'warn' | 'error' | 'info' | 'muted' | undefined = 'ok'
  harness.ribbon.registerCommand(
    command({
      id: 'plug.status',
      title: '✓ 完成',
      tab: 'model',
      group: '状态',
      tone: () => tone,
    }),
  )
  const button = commandButton(harness.root, 'plug.status')
  assert.ok(button !== undefined)
  assert.equal(button.dataset['tone'], 'ok')

  tone = 'error'
  harness.ribbon.refresh()
  assert.equal(button.dataset['tone'], 'error', 'refresh() 必须重新求值函数 tone')

  tone = undefined
  harness.ribbon.refresh()
  assert.equal(button.dataset['tone'], undefined, '没有状态色时清掉旧属性')
})

test('功能区（A6）：command.icon 经 SVG 白名单净化，script/on* 不进 DOM', () => {
  const harness = createHarness()
  const { root, ribbon } = harness
  seedTabs(harness)

  ribbon.registerCommand(
    command({
      id: 'p324.icon-ok',
      title: '合法图标',
      icon: '<svg viewBox="0 0 16 16"><path d="M2 8h12" stroke="currentColor"/></svg>',
    }),
  )
  const okButton = commandButton(root, 'p324.icon-ok')
  assert.ok(okButton)
  const okIcon = byClassOne(okButton, 'bio-shell-ribbon-icon')
  assert.ok(okIcon)
  assert.match(okIcon.innerHTML, /^<svg /)
  assert.match(okIcon.innerHTML, /<path d="M2 8h12" stroke="currentColor" \/>/)

  ribbon.registerCommand(
    command({
      id: 'p324.icon-bad',
      title: '坏图标',
      icon: '<svg onload="alert(1)"><script>alert(1)</script></svg>',
    }),
  )
  const badButton = commandButton(root, 'p324.icon-bad')
  assert.ok(badButton)
  const badIcon = byClassOne(badButton, 'bio-shell-ribbon-icon')
  assert.ok(badIcon)
  assert.equal(badIcon.innerHTML, '', '非法图标不写 innerHTML')
  assert.equal(badIcon.textContent, '坏', '退化为标题首字')
  assert.equal(badIcon.classList.contains('bio-shell-ribbon-icon-text'), true)
})


test('onTabsChanged：注册 / 注销各通知一次，退订后不再收到', () => {
  const harness = createHarness()
  const events: string[] = []
  const off = harness.ribbon.onTabsChanged(() => events.push('changed'))
  assert.equal(events.length, 0, '订阅本身不触发')

  const dispose = harness.ribbon.registerTab({ id: 'late.tab', title: '后注册' })
  assert.equal(events.length, 1, '注册后通知一次')
  dispose()
  assert.equal(events.length, 2, '注销后通知一次')

  off()
  harness.ribbon.registerTab({ id: 'late.tab2', title: '再注册' })
  assert.equal(events.length, 2, '退订后不再收到')
})
