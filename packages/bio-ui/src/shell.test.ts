import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale } from '@building-in-one/bio-i18n'

import { LOCALE_STORAGE_KEY } from './i18n.ts'
import type { LocaleStore } from './i18n.ts'
import { LAYOUT_STORAGE_KEY, createMemoryLayoutStore } from './layout.ts'
import type { ShellLayoutStore } from './layout.ts'
import { createShell } from './shell.ts'
import { THEME_STORAGE_KEY } from './theme.ts'
import type { ThemeStore } from './theme.ts'
import { SHELL_STYLES } from './styles.ts'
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
  width = ''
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
  id = ''
  /** 真实 DOM 的度量；替身缺省 0，测拖拽夹取时按需赋值。 */
  clientHeight = 0
  /** `getBoundingClientRect().height` 的替身值；0 表示“量不到”。 */
  rectHeight = 0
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

  /**
   * 外壳只读 `height`（量折叠段根节点的实际高度）。替身默认 0，让外壳走
   * “量不到 → 28px”的回退分支；测试可赋 {@link rectHeight} 注入真实值。
   */
  getBoundingClientRect(): { readonly height: number } {
    return { height: this.rectHeight }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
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

  /**
   * 样式注入器按 id 查重需要这个 API（真实 DOM 有，替身也必须实现）。
   * 只递归 head：外壳/功能区/对话框的 `<style>` 都插在 head 里。
   */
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
    localeStore?: LocaleStore
    themeStore?: ThemeStore
    title?: string
    subtitle?: string
    workspaces?: readonly { id: string; name: string; description?: string }[]
    slotLayout?: Partial<Record<SlotId, SlotLayout>>
  } = {},
): Harness {
  const doc = new StubDocument()
  // 设置分区上下文里的原语（语言下拉等）按原语契约走全局 `document`；浏览器
  // 里本来就是外壳所在文档，替身测试必须显式装上，否则原语会抛"需要 Document"。
  ;(globalThis as unknown as { document: StubDocument }).document = doc
  const root = doc.createElement('div')
  const store = options.store ?? createMemoryLayoutStore()
  const shell = createShell({
    root: root as unknown as HTMLElement,
    layoutStore: store,
    ...(options.localeStore !== undefined ? { localeStore: options.localeStore } : {}),
    ...(options.themeStore !== undefined ? { themeStore: options.themeStore } : {}),
    title: options.title ?? 'BiO',
    ...(options.subtitle !== undefined ? { subtitle: options.subtitle } : {}),
    ...(options.workspaces !== undefined ? { workspaces: options.workspaces } : {}),
    ...(options.slotLayout !== undefined ? { slotLayout: options.slotLayout } : {}),
  })
  return { doc, root, shell, store }
}

/**
 * 让平台八个选项卡都出现。
 *
 * 空选项卡不渲染（cad-only 下不能留结构专业的空页签），而外壳自身只注册了
 * 「文件」「系统」这些宿主命令。凡是断言"八个页签"的测试，先给每个 tab 注册
 * 一条占位命令——这样测到的仍是平台选项卡集合本身，而不是装配顺序的副作用。
 */
function seedPlatformTabs(shell: Shell): void {
  const tabs = ['file', 'model', 'define', 'load', 'analysis', 'result', 'view']
  for (const tab of tabs) {
    shell.registerRibbonCommand({
      id: `test.seed.${tab}`,
      title: tab,
      tab,
      group: 'seed',
      planned: '测试占位',
    })
  }
}

/** 无副作用地挂一个面板（正文写 text）。 */
function textPanel(
  id: string,
  slot: 'top' | 'left' | 'main' | 'right' | 'bottom' | 'ai',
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

test('槽位：五个插件槽位都能注册；top 由平台功能区常驻；没有 left 面板时左栏自动隐藏', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.main', 'main', '画布'))
  shell.registerPanel(textPanel('plug.right', 'right', '属性'))

  assert.equal(isHidden(slotRoot(root, 'left')), true, '没有结构树面板时左栏不该留空条')
  assert.equal(isHidden(slotRoot(root, 'right')), false)
  assert.equal(isHidden(slotRoot(root, 'bottom')), true, '底栏没有面板也自动隐藏')
  assert.equal(isHidden(slotRoot(root, 'main')), false)
  // 第六个槽位是 top：插件不能注册，但平台功能区让它恒常驻
  assert.equal(isHidden(slotRoot(root, 'top')), false)
  assert.equal(byClass(slotRoot(root, 'top'), 'bio-shell-ribbon').length, 1)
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
  const rightToggle = toggles.find((element) => element.dataset['role'] === 'status-toggle-right')
  assert.ok(rightToggle !== undefined)

  rightToggle.dispatch('click')
  assert.equal(isHidden(slotRoot(root, 'right')), true)
  rightToggle.dispatch('click')
  assert.equal(isHidden(slotRoot(root, 'right')), false)
})

test('状态栏：栏位开关顺序为左/底/右，用图标且无障碍名仍用文字', () => {
  const { root, shell } = createHarness()
  try {
    const toggles = byClass(root, 'bio-status-toggle')
    assert.deepEqual(
      toggles.map((button) => button.dataset['role']),
      ['status-toggle-left', 'status-toggle-bottom', 'status-toggle-right'],
    )
    assert.deepEqual(toggles.map((button) => button.textContent), ['', '', ''], '开关不再显示文字')
    for (const [index, slotId] of ['left', 'bottom', 'right'].entries()) {
      const icon = byClassOne(toggles[index]!, 'bio-status-toggle-icon')
      assert.ok(icon !== undefined, `${slotId} 开关应有图标`)
      assert.equal(icon.classList.contains(`is-${slotId}`), true)
      assert.equal(icon.getAttribute('aria-hidden'), 'true')
    }
    assert.deepEqual(
      toggles.map((button) => button.getAttribute('aria-label')),
      ['左栏', '底栏', '右栏'],
    )
    assert.deepEqual(
      toggles.map((button) => button.title),
      ['显示/隐藏左栏', '显示/隐藏底栏', '显示/隐藏右栏'],
    )
  } finally {
    shell.destroy()
  }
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

// ── 快捷键：P302 起栏位折叠不绑键盘 ───────────────────────────

test('快捷键：F9/F10/F11 不再折叠左/底/右栏（只保留状态栏按钮）', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  shell.registerPanel(textPanel('plug.tables', 'bottom', '构件表'))
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))

  for (const key of ['F9', 'F10', 'F11']) {
    doc.dispatch('keydown', { key })
    assert.equal(isHidden(slotRoot(root, 'left')), false, key)
    assert.equal(isHidden(slotRoot(root, 'bottom')), false, key)
    assert.equal(isHidden(slotRoot(root, 'right')), false, key)
  }
})

test('快捷键：方括号 [ / ] 恢复为普通文本，不再开关左右栏', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '项目浏览器'))
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))

  doc.dispatch('keydown', { key: '[' })
  assert.equal(isHidden(slotRoot(root, 'left')), false)
  doc.dispatch('keydown', { key: ']' })
  assert.equal(isHidden(slotRoot(root, 'right')), false)
})

test('快捷键：输入框里的方括号不抢（不折叠侧栏、不 preventDefault）', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '项目浏览器'))
  const input = doc.createElement('input')
  doc.dispatch('keydown', { key: '[', target: input })
  assert.equal(isHidden(slotRoot(root, 'left')), false)
})

test('响应式：视口 <1200px 时左栏默认收起，状态栏按钮展开（会话内，不写持久化）', () => {
  const globals = globalThis as unknown as { innerWidth?: number }
  const original = globals.innerWidth
  globals.innerWidth = 1100
  try {
    const { root, shell } = createHarness()
    shell.registerPanel(textPanel('plug.tree', 'left', '项目浏览器'))
    assert.equal(isHidden(slotRoot(root, 'left')), true, '窄屏默认收起左栏')
    const toggle = byClass(root, 'bio-status-toggle').find(
      (element) => element.dataset['role'] === 'status-toggle-left',
    )
    assert.ok(toggle !== undefined)
    toggle.dispatch('click')
    assert.equal(isHidden(slotRoot(root, 'left')), false, '第一次点状态栏开关展开')
  } finally {
    if (original === undefined) delete globals.innerWidth
    else globals.innerWidth = original
  }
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

test('契约：插件注册 top 槽位抛错（保留给平台功能区），已有面板与功能区不受影响', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))

  assert.throws(
    () => shell.registerPanel(textPanel('plug.top', 'top', '插件的顶部面板')),
    /保留给平台功能区/,
  )
  assert.throws(
    () => shell.registerPanel(textPanel('plug.top2', 'top', 'x')),
    /platform\.ribbon/,
    '错误文案要说清楚 top 归谁：platform.ribbon',
  )

  // 拒绝是"只拒绝这一个注册"：既有插件面板与平台功能区都不受影响
  assert.match(slotBody(root, 'left').textContent, /结构树/)
  assert.equal(byClass(slotRoot(root, 'top'), 'bio-shell-ribbon').length, 1)
  assert.equal(isHidden(slotRoot(root, 'top')), false)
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
  const { root, shell } = createHarness()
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

  const leftToggle = byClass(root, 'bio-status-toggle').find(
    (element) => element.dataset['role'] === 'status-toggle-left',
  )
  leftToggle?.dispatch('click')
  assert.equal(isHidden(aiRoot), false, 'AI 条不参与栏位折叠')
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

test('工作区：仅 setWorkspaces 换活动项也补发通知；同 tick 的选择只通知最终目标', async () => {
  const { shell } = createHarness()
  const seen: string[] = []
  shell.onWorkspaceChange((workspace) => seen.push(workspace.id))

  shell.setWorkspaces([
    { id: 'ws-a', name: '工作区 A' },
    { id: 'ws-b', name: '工作区 B' },
  ])
  assert.deepEqual(seen, [], '通知推迟到微任务，和同一 tick 的 selectWorkspace 合并')
  await Promise.resolve()
  assert.deepEqual(seen, ['ws-a'], '首次列表加载选中的第一项要通知订阅者')

  // 当前 ws-a 被移除 → setWorkspaces 选中 ws-b；紧接着 selectWorkspace(ws-c)。
  // 两次操作在同一 tick：只通知最终目标 ws-c，不重复通知 ws-b。
  shell.setWorkspaces([
    { id: 'ws-b', name: '工作区 B' },
    { id: 'ws-c', name: '工作区 C' },
  ])
  shell.selectWorkspace('ws-c')
  await Promise.resolve()
  assert.deepEqual(seen, ['ws-a', 'ws-c'])

  // 当前 ws-c 被移除 → setWorkspaces 选中 ws-d；selectWorkspace(ws-d) 因未变化
  // 提前返回，此时微任务仍必须补发 ws-d。
  shell.setWorkspaces([
    { id: 'ws-d', name: '工作区 D' },
    { id: 'ws-e', name: '工作区 E' },
  ])
  shell.selectWorkspace('ws-d')
  await Promise.resolve()
  assert.deepEqual(seen, ['ws-a', 'ws-c', 'ws-d'])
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

function stackSplitters(root: StubElement, slotId: SlotId = 'right'): StubElement[] {
  return byClass(slotRoot(root, slotId), 'bio-stack-splitter')
}

/** 点标题行折叠/展开某一段（替身里 click 就是 toggle）。 */
function toggleStackSection(root: StubElement, index: number, slotId: SlotId = 'right'): void {
  const section = stackSections(root, slotId)[index]
  assert.ok(section !== undefined, `找不到第 ${index} 段`)
  const head = byClassOne(section, 'bio-stack-section-head')
  assert.ok(head !== undefined, `第 ${index} 段没有标题行`)
  head.dispatch('click')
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

test('堆叠：top/main/ai 是单面板槽位，显式 stack 被忽略并告警', () => {
  const capture = captureConsole('warn')
  try {
    const { root, shell } = createHarness({
      slotLayout: { top: 'stack', main: 'stack', ai: 'stack' },
    })
    shell.registerPanel(stackPanel({ id: 'plug.canvas', title: '画布', slot: 'main' }))
    shell.registerPanel(stackPanel({ id: 'plug.assistant', title: 'AI', slot: 'ai' }))

    assert.equal(slotRoot(root, 'top').dataset['layout'], 'tabs', 'top 请求 stack 也退回 tabs')
    assert.equal(slotRoot(root, 'main').dataset['layout'], 'tabs')
    assert.equal(slotRoot(root, 'ai').dataset['layout'], 'tabs')
    assert.equal(byClass(slotRoot(root, 'main'), 'bio-stack-section').length, 0)
    assert.equal(byClass(slotRoot(root, 'top'), 'bio-stack-section').length, 0)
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

test('堆叠：最后一段（结果）flex:1 吃剩余高度，其余段高度固定（260/220）', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const sections = stackSections(root)
  assert.equal(sections[0]!.classList.contains('is-grow'), false)
  assert.equal(sections[1]!.classList.contains('is-grow'), false)
  assert.equal(sections[2]!.classList.contains('is-grow'), true, '最后一段是结果段，吃掉剩余空间')
  // 非最后一段的高度由显式状态写在 CSS 变量上（不是内容撑出来的）
  assert.equal(sections[0]!.classList.contains('is-sized'), true)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '260px')
  assert.equal(sections[1]!.style.getPropertyValue('--bio-stack-section-h'), '220px')
  assert.equal(sections[2]!.classList.contains('is-sized'), false, 'grow 段不吃显式高度')
  assert.equal(sections[2]!.style.getPropertyValue('--bio-stack-section-h'), '')
  for (const section of sections) {
    assert.equal(
      sectionBodyOf(section).classList.contains('bio-stack-section-body'),
      true,
      '自滚由这个类承载',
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

test('堆叠：分区高度来自布局状态（持久化值优先），不读内容高度', () => {
  const store = createMemoryLayoutStore()
  store.set(
    LAYOUT_STORAGE_KEY,
    JSON.stringify({ stackHeights: { properties: 300, analysis: 180 } }),
  )
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const sections = stackSections(root)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '300px')
  assert.equal(sections[1]!.style.getPropertyValue('--bio-stack-section-h'), '180px')

  // 内容变长（面板在 section body 里重绘）不改变段高：高度只由状态推导
  const propertiesBody = sectionBodyOf(sections[0]!)
  propertiesBody.textContent = '很多很多行'.repeat(200)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '300px')

  // 同组新增面板只做增量 reconcile，同样不能把段高重置回默认
  shell.registerPanel(stackPanel({ id: 'plug.props2', title: '属性 2', group: 'properties', order: 15 }))
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '300px')
  assert.equal(sections[0]!.classList.contains('is-sized'), true)
})

test('堆叠：相邻段之间有 5px 分隔条，最后一段（grow）不挂分隔条', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const splitters = stackSplitters(root)
  assert.equal(splitters.length, 2, '三段之间有两条分隔条')
  assert.deepEqual(splitters.map((splitter) => splitter.dataset['section']), ['properties', 'analysis'])
  for (const splitter of splitters) {
    assert.equal(splitter.getAttribute('role'), 'separator')
    assert.equal(splitter.getAttribute('aria-orientation'), 'horizontal')
    assert.equal(splitter.getAttribute('tabindex'), '0')
    assert.equal(splitter.getAttribute('aria-valuemin'), '80')
    assert.equal(splitter.getAttribute('aria-valuemax'), '4000', '持久化护栏，不是拖拽上限')
  }
  assert.equal(splitters[0]!.getAttribute('aria-valuenow'), '260')
  assert.equal(splitters[1]!.getAttribute('aria-valuenow'), '220')
})

test('堆叠：拖动分隔条实时改高度，pointerup 才写布局持久化', () => {
  const store = createMemoryLayoutStore()
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const [properties] = stackSections(root)
  const splitter = stackSplitters(root)[0]!
  assert.ok(properties !== undefined)

  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 140 })
  // 拖动过程只改 CSS 变量：持久化值还没变（避免每个 move 都写存储）
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '300px')
  const midRaw = store.get(LAYOUT_STORAGE_KEY)
  const mid = JSON.parse(midRaw ?? '{}') as { stackHeights?: Record<string, number> }
  assert.equal(mid.stackHeights?.['properties'], undefined)

  doc.dispatch('pointerup', { clientY: 140 })
  const persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['properties'], 300)

  // 下方 grow 段不写显式高度：它继续吃剩余空间（拖动上段只改上段）
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '300px')
  const results = stackSections(root)[2]!
  assert.equal(results.classList.contains('is-grow'), true)
  assert.equal(results.style.getPropertyValue('--bio-stack-section-h'), '')
})

test('堆叠：拖拽下限 80px、上限给 grow 段留 120px（按可用高度夹取）', () => {
  const store = createMemoryLayoutStore()
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  const splitter = stackSplitters(root)[0]!

  // 可用 600：其它固定段 220 + 两条分隔条 10 + grow 保底 120 → 上限 250
  slotBody(root, 'right').clientHeight = 600
  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 1200 })
  doc.dispatch('pointerup', { clientY: 1200 })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '250px')
  const persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['properties'], 250)

  // 往反方向拖穿下限：夹到 80，而不是 0/负值
  splitter.dispatch('pointerdown', { clientY: 200 })
  doc.dispatch('pointermove', { clientY: -2000 })
  doc.dispatch('pointerup', { clientY: -2000 })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '80px')
})

test('堆叠：窗口高度不足时固定段保底 80、不出现 0 高度段（整体溢出交给 body 滚动）', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  // 可用高度比三段保底还小：夹取仍返回绝对下限 80，不会算出负数/0
  slotBody(root, 'right').clientHeight = 120
  const splitter = stackSplitters(root)[1]!
  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 2000 })
  doc.dispatch('pointerup', { clientY: 2000 })
  const sections = stackSections(root)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '260px', '未被拖的段保持原高')
  assert.equal(sections[1]!.style.getPropertyValue('--bio-stack-section-h'), '80px')
  assert.equal(sections[2]!.classList.contains('is-grow'), true)
  for (const section of sections) {
    assert.equal(
      section.classList.contains('is-collapsed'),
      false,
      '高度不足不能把段折叠/压成 0（溢出由 stack body 滚动）',
    )
  }
})

test('堆叠：其它段折叠后，目标段上限只按标题行 + 分隔条算（可以拉满整栏）', () => {
  const store = createMemoryLayoutStore()
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  shell.registerPanel(stackPanel({ id: 'plug.files', title: '文件', group: 'files', order: 40 }))

  const sections = stackSections(root)
  assert.equal(sections.length, 4)
  assert.equal(stackSplitters(root).length, 3, '四段之间三条分隔条（最后一段 grow 不挂）')
  const results = sections[2]!
  const resultsSplitter = stackSplitters(root)[2]!
  slotBody(root, 'right').clientHeight = 1000

  const dragToBottom = (): void => {
    resultsSplitter.dispatch('pointerdown', { clientY: 100 })
    doc.dispatch('pointermove', { clientY: 2000 })
    doc.dispatch('pointerup', { clientY: 2000 })
  }

  // 属性/分析折叠：只留标题行 28px；文件（grow）仍展开 → 留 120 保底。
  // 1000 − 28×2（折叠标题）− 5×3（分隔条）− 120（grow 展开保底）= 809。
  // 旧口径按存储高度 260 + 220 且无条件扣 120 → 只有 385，折叠等于没省。
  toggleStackSection(root, 0)
  toggleStackSection(root, 1)
  dragToBottom()
  assert.equal(results.style.getPropertyValue('--bio-stack-section-h'), '809px')

  // 文件（grow）也折叠：只留标题行，不再扣 120。
  // 1000 − 28×3 − 5×3 = 901，正好把整栏标题行/分隔条之外的高度全给结果段。
  toggleStackSection(root, 3)
  dragToBottom()
  assert.equal(results.style.getPropertyValue('--bio-stack-section-h'), '901px')
  const persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['results'], 901)

  // 其它段当前实际高度 + 分隔条之和必须正好等于可用高度（不溢出）
  assert.equal(28 * 3 + 901 + 5 * 3, 1000)
})

test('堆叠：其它段展开时按各自显式高度扣，不读内容高度', () => {
  const store = createMemoryLayoutStore()
  store.set(
    LAYOUT_STORAGE_KEY,
    JSON.stringify({ stackHeights: { properties: 300, analysis: 180 } }),
  )
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  slotBody(root, 'right').clientHeight = 1000

  // 1000 − 180（分析显式高）− 5×2（分隔条）− 120（grow 展开保底）= 690
  const splitter = stackSplitters(root)[0]!
  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 2000 })
  doc.dispatch('pointerup', { clientY: 2000 })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '690px')
})

test('堆叠：grow 段折叠留标题行、展开留 120——两者差 92px', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))

  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  const splitter = stackSplitters(root)[0]!
  slotBody(root, 'right').clientHeight = 1000

  const dragToBottom = (): void => {
    splitter.dispatch('pointerdown', { clientY: 100 })
    doc.dispatch('pointermove', { clientY: 2000 })
    doc.dispatch('pointerup', { clientY: 2000 })
  }

  // 只有分析折叠；结果（grow）展开 → 1000 − 28 − 10 − 120 = 842
  toggleStackSection(root, 1)
  dragToBottom()
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '842px')

  // 结果（grow）折叠 → 1000 − 28 − 28 − 10 = 934；差值 = 120 − 28 = 92
  toggleStackSection(root, 2)
  dragToBottom()
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '934px')
  assert.equal(934 - 842, 92, 'grow 折叠只省下标题行，不再多扣 120')
})

test('堆叠：折叠段按段根节点实际渲染高度计入（含边框；量不到才回退 28）', () => {
  const { doc, root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  shell.registerPanel(stackPanel({ id: 'plug.files', title: '文件', group: 'files', order: 40 }))

  const sections = stackSections(root)
  const [properties] = sections
  assert.ok(properties !== undefined)
  slotBody(root, 'right').clientHeight = 1200
  for (const index of [1, 2, 3]) toggleStackSection(root, index)

  // 折叠后的实际高度由主题/缩放决定（含段根节点的 1px 下边框）：注入
  // 30 / 26 / 24，上限应据此计算，而不是拿固定 28：
  // 1200 − 30 − 26 − 24 − 5×3 = 1105。
  sections[1]!.rectHeight = 30
  sections[2]!.rectHeight = 26
  sections[3]!.rectHeight = 24

  const splitter = stackSplitters(root)[0]!
  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 2000 })
  doc.dispatch('pointerup', { clientY: 2000 })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '1105px')
})

test('堆叠：拖拽 pointermove 的 max 不被固定 800 卡住（available=1200 → 1101）', () => {
  const store = createMemoryLayoutStore()
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  shell.registerPanel(stackPanel({ id: 'plug.files', title: '文件', group: 'files', order: 40 }))

  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  slotBody(root, 'right').clientHeight = 1200
  for (const index of [1, 2, 3]) toggleStackSection(root, index)

  // 1200 − 28×3（其它段折叠标题）− 5×3（分隔条）= 1101
  const splitter = stackSplitters(root)[0]!
  splitter.dispatch('pointerdown', { clientY: 100 })
  doc.dispatch('pointermove', { clientY: 2000 })
  doc.dispatch('pointerup', { clientY: 2000 })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '1101px')
  assert.ok(1101 > 800 && 1101 <= 1200, '上限由可用高度决定，不是持久化护栏 800')
  const persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['properties'], 1101)
})

test('堆叠：键盘 ArrowDown 的 max 同样不被 800 卡住', () => {
  const store = createMemoryLayoutStore()
  store.set(LAYOUT_STORAGE_KEY, JSON.stringify({ stackHeights: { properties: 1000 } }))
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  shell.registerPanel(stackPanel({ id: 'plug.files', title: '文件', group: 'files', order: 40 }))

  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  slotBody(root, 'right').clientHeight = 1200
  for (const index of [1, 2, 3]) toggleStackSection(root, index)

  // 当前 1000（持久化允许，仅受 4000 护栏约束）+ 8 = 1008；上限 1101
  stackSplitters(root)[0]!.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '1008px')
  assert.ok(1008 > 800, '键盘调整也不能在 800 处提前停住')
})

test('堆叠：键盘方向键调整高度，Home 恢复默认；双击分隔条恢复默认', () => {
  const store = createMemoryLayoutStore()
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  const [properties] = stackSections(root)
  assert.ok(properties !== undefined)
  const splitter = stackSplitters(root)[0]!

  splitter.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '268px')
  let persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['properties'], 268)

  splitter.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '260px')

  splitter.dispatch('keydown', { key: 'ArrowDown' })
  splitter.dispatch('keydown', { key: 'Home' })
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '260px')
  assert.equal(splitter.getAttribute('aria-valuenow'), '260')

  // 双击恢复默认（拖动过之后也一样）
  splitter.dispatch('keydown', { key: 'ArrowDown' })
  splitter.dispatch('dblclick', {})
  assert.equal(properties.style.getPropertyValue('--bio-stack-section-h'), '260px')
  persisted = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as {
    stackHeights: Record<string, number>
  }
  assert.equal(persisted.stackHeights['properties'], 260)
})

test('堆叠：折叠一段只收起它自己的 body，其余段高度不变', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  shell.registerPanel(stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }))
  const sections = stackSections(root)

  const head = byClassOne(sections[0]!, 'bio-stack-section-head')
  assert.ok(head !== undefined)
  head.dispatch('click')

  assert.equal(sectionBodyOf(sections[0]!).hidden, true)
  assert.equal(sections[0]!.classList.contains('is-collapsed'), true)
  // 另外两段高度（CSS 变量 / grow 类）不受折叠影响
  assert.equal(sections[1]!.style.getPropertyValue('--bio-stack-section-h'), '220px')
  assert.equal(sections[2]!.classList.contains('is-grow'), true)

  head.dispatch('click')
  assert.equal(sectionBodyOf(sections[0]!).hidden, false)
  assert.equal(sections[0]!.classList.contains('is-collapsed'), false)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '260px')
})

test('堆叠：注销最后一段后，新的最后一段接替 grow，高度状态不被丢掉', () => {
  const store = createMemoryLayoutStore()
  const { root, shell } = createHarness({ store })
  shell.registerPanel(stackPanel({ id: 'plug.props', title: '属性', group: 'properties', order: 10 }))
  shell.registerPanel(stackPanel({ id: 'plug.analysis', title: '分析', group: 'analysis', order: 20 }))
  const offResults = shell.registerPanel(
    stackPanel({ id: 'plug.results', title: '结果', group: 'results', order: 30 }),
  )

  assert.equal(stackSections(root).length, 3)
  assert.equal(stackSplitters(root).length, 2)
  offResults()

  const sections = stackSections(root)
  assert.equal(sections.length, 2)
  assert.equal(stackSplitters(root).length, 1)
  assert.equal(sections[0]!.classList.contains('is-sized'), true)
  assert.equal(sections[0]!.style.getPropertyValue('--bio-stack-section-h'), '260px')
  assert.equal(sections[1]!.classList.contains('is-grow'), true, '新的最后一段接替 grow')
  assert.equal(sections[1]!.style.getPropertyValue('--bio-stack-section-h'), '')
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

// ── 外壳结构（通宽功能区 / 三栏工作行 / 通宽状态栏） ──────────
//
// 布局契约：功能区与状态栏是**通宽的行**，夹在中间的工作行才是三列；左/右栏
// 从功能区下沿通到状态栏上沿。下面的断言钉住"谁在谁里面"，不依赖样式计算。

test('结构：.bio-shell 直接子节点是「通宽功能区 / 三栏工作行 / 通宽状态栏」三行', () => {
  const { root } = createHarness()
  const shellEl = byClassOne(root, 'bio-shell')
  assert.ok(shellEl !== undefined)

  const children = shellEl.childNodes.filter(
    (child): child is StubElement => child instanceof StubElement,
  )
  assert.equal(children.length, 3, '.bio-shell 只有三行，三栏不能直接挂在外壳上')
  assert.equal(children[0]!.classList.contains('bio-ribbon-host'), true, '第一行是功能区宿主')
  assert.equal(children[1]!.classList.contains('bio-work-row'), true, '第二行是三栏工作行')
  assert.equal(children[2]!.classList.contains('bio-status-host'), true, '第三行是状态栏宿主')
})

test('结构：功能区在通宽顶部槽位里，不在三栏工作行里', () => {
  const { root, shell } = createHarness()
  seedPlatformTabs(shell)
  const ribbon = byClassOne(root, 'bio-shell-ribbon')
  const host = byClassOne(root, 'bio-ribbon-host')
  const top = slotRoot(root, 'top')
  const workRow = byClassOne(root, 'bio-work-row')
  assert.ok(ribbon !== undefined, '外壳要创建功能区')
  assert.ok(host !== undefined)
  assert.ok(workRow !== undefined)
  assert.equal(host, top, '功能区宿主就是 top 槽位（不再是一个匿名 div）')
  assert.equal(host.classList.contains('bio-slot-top'), true)
  const body = byClassOne(host, 'bio-slot-body')
  assert.ok(body !== undefined)
  assert.equal(body.childNodes[0], ribbon, '功能区挂在 top 槽位的 body 里')
  assert.equal(byClass(workRow, 'bio-ribbon-host').length, 0, '功能区不能夹进三栏行')
  assert.equal(shell.ribbon.root, ribbon as unknown as HTMLElement)
  assert.deepEqual(
    byClass(ribbon, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['开始', '建模', '定义', '荷载', '分析', '结果', '视图'],
  )
})

test('结构：top 是平台功能区专用单面板槽位——不画槽位头/标签栏，body 直接挂功能区', () => {
  const { root, shell } = createHarness()
  const top = slotRoot(root, 'top')
  const ribbon = byClassOne(root, 'bio-shell-ribbon')

  assert.equal(top.dataset['slot'], 'top')
  assert.equal(top.dataset['layout'], 'tabs', 'top 默认 tabs；它不参与堆叠')
  assert.equal(top.classList.contains('bio-ribbon-host'), true, '保留 .bio-ribbon-host 宿主类名')
  assert.equal(byClass(top, 'bio-slot-head').length, 0, 'top 不建（也不隐藏）槽位头')
  assert.equal(byClass(top, 'bio-tab').length, 0, 'top 不画标签栏')
  assert.equal(byClass(top, 'bio-slot-body').length, 1)
  assert.equal(byClass(top, 'bio-shell-ribbon').length, 1, '功能区在 top 槽位内')
  assert.equal(shell.ribbon.root, ribbon as unknown as HTMLElement)
  assert.equal(shell.ribbon.collapsed, false)
})

test('结构：top 槽位通宽、恒常驻，不参与折叠/临时隐藏', () => {
  const { root, shell } = createHarness()
  const top = slotRoot(root, 'top')

  // 平台面板内置：外壳一创建就有，不依赖任何插件注册
  assert.equal(isHidden(top), false, '有 platform.ribbon 时 top 可见')
  shell.setSlotVisible('top', false)
  assert.equal(isHidden(top), false, '功能区恒常驻：setSlotVisible 对它无效果')
  shell.setSlotVisible('top', true)
  assert.equal(isHidden(top), false)

  const shellEl = byClassOne(root, 'bio-shell')
  assert.ok(shellEl !== undefined)
  assert.equal(shellEl.childNodes[0], top, 'top 是外壳第一行（通宽）')
})

test('结构：工作行直接子节点是左列 / 中列 / 右列；分隔条跟随所属列', () => {
  const { root } = createHarness()
  const workRow = byClassOne(root, 'bio-work-row')
  assert.ok(workRow !== undefined)

  const columns = workRow.childNodes.filter(
    (child): child is StubElement => child instanceof StubElement,
  )
  assert.equal(columns.length, 3, '工作行只放三列')
  assert.equal(columns[0]!.classList.contains('is-left'), true)
  assert.equal(columns[1]!.classList.contains('bio-center'), true)
  assert.equal(columns[2]!.classList.contains('is-right'), true)

  const left = columns[0]!
  assert.equal(left.childNodes[0], slotRoot(root, 'left'), '左列第一个是左栏槽位')
  assert.equal(byClassOne(left, 'bio-splitter-left') !== undefined, true, '左分隔条在左列里')

  const right = columns[2]!
  assert.equal(byClassOne(right, 'bio-splitter-right') !== undefined, true, '右分隔条在右列里')
  assert.equal(right.childNodes[1], slotRoot(root, 'right'), '右列最后是右栏槽位')
})

test('结构：画布 / 底栏 / AI 条在中列内，状态栏在通宽宿主里；底栏不再画外壳标题行', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tbl', 'bottom', '构件表'))
  const center = byClassOne(root, 'bio-center')
  const workRow = byClassOne(root, 'bio-work-row')
  const statusHost = byClassOne(root, 'bio-status-host')
  assert.ok(center !== undefined)
  assert.ok(workRow !== undefined)
  assert.ok(statusHost !== undefined)

  assert.equal(byClass(workRow, 'bio-slot-main').length, 1, '画布在中列里')
  assert.equal(byClass(center, 'bio-slot-main').length, 1)
  assert.equal(byClass(center, 'bio-slot-bottom').length, 1, '底栏在中列里')
  assert.equal(byClass(center, 'bio-slot-ai').length, 1, 'AI 条在中列里')
  assert.equal(byClass(center, 'bio-status').length, 0, '状态栏不在中列里')
  assert.equal(byClass(statusHost, 'bio-status').length, 1, '状态栏是通宽的一行')

  // 中列内顺序：画布 → 底栏分隔条 → 底栏 → AI 条（状态栏在列外）
  const centerChildren = center.childNodes.filter(
    (child): child is StubElement => child instanceof StubElement,
  )
  assert.equal(centerChildren.length, 4)
  assert.equal(centerChildren[0]!.classList.contains('bio-main-row'), true)
  assert.equal(centerChildren[1]!.classList.contains('bio-splitter-bottom'), true)
  assert.equal(centerChildren[2]!.classList.contains('bio-slot-bottom'), true)
  assert.equal(centerChildren[3]!.classList.contains('bio-slot-ai'), true)

  // 底栏：外壳不再画第二层标签（面板自己的四标签在面板里），也不建不可见的标签按钮
  assert.equal(byClass(slotRoot(root, 'bottom'), 'bio-slot-head').length, 0)
  assert.equal(byClass(slotRoot(root, 'bottom'), 'bio-tab').length, 0)
})

test('列：左/右列折叠 → 整列宽度 0、display:none；展开后恢复', () => {
  const { root, shell } = createHarness()
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))

  const leftCol = byClass(root, 'bio-col').find((column) => column.classList.contains('is-left'))
  const rightCol = byClass(root, 'bio-col').find((column) => column.classList.contains('is-right'))
  assert.ok(leftCol !== undefined)
  assert.ok(rightCol !== undefined)
  assert.equal(leftCol.style.display, '')
  assert.equal(rightCol.style.display, '')

  shell.setSlotVisible('left', false)
  shell.setSlotVisible('right', false)
  assert.equal(leftCol.classList.contains('is-hidden'), true)
  assert.equal(leftCol.style.display, 'none', '折叠后整列不占位')
  assert.equal(leftCol.style.width, '0px', '折叠后列宽归零（不留空条）')
  assert.equal(rightCol.classList.contains('is-hidden'), true)
  assert.equal(rightCol.style.display, 'none')
  assert.equal(rightCol.style.width, '0px')

  shell.setSlotVisible('left', true)
  shell.setSlotVisible('right', true)
  assert.equal(leftCol.style.display, '', '展开后交还给样式表的列宽规则')
  assert.equal(leftCol.style.width, '')
  assert.equal(rightCol.style.display, '')
  assert.equal(rightCol.style.width, '')
})

test('列：拖动左/右分隔条改列宽并写进 bio-ui.layout.v1', () => {
  const store = createMemoryLayoutStore()
  const { doc, root, shell } = createHarness({ store })
  shell.registerPanel(textPanel('plug.tree', 'left', '结构树'))
  shell.registerPanel(textPanel('plug.props', 'right', '属性'))
  const shellEl = byClassOne(root, 'bio-shell')
  assert.ok(shellEl !== undefined)

  const leftSplitter = byClassOne(root, 'bio-splitter-left')
  const rightSplitter = byClassOne(root, 'bio-splitter-right')
  assert.ok(leftSplitter !== undefined)
  assert.ok(rightSplitter !== undefined)

  // 左分隔条在左列右边缘：向右拖 40px → 左栏 280 + 40 = 320
  leftSplitter.dispatch('mousedown', { clientX: 300, clientY: 400 })
  doc.dispatch('mousemove', { clientX: 340, clientY: 400 })
  doc.dispatch('mouseup', {})
  assert.equal(shellEl.style.getPropertyValue('--bio-left-width'), '320px')
  const persistedLeft = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as { left: number }
  assert.equal(persistedLeft.left, 320)

  // 右分隔条在右列左边缘：向左拖 40px → 右栏 312 + 40 = 352
  rightSplitter.dispatch('mousedown', { clientX: 1000, clientY: 400 })
  doc.dispatch('mousemove', { clientX: 960, clientY: 400 })
  doc.dispatch('mouseup', {})
  assert.equal(shellEl.style.getPropertyValue('--bio-right-width'), '352px')
  const persistedRight = JSON.parse(store.get(LAYOUT_STORAGE_KEY) ?? '{}') as { right: number }
  assert.equal(persistedRight.right, 352)
})

test('中列：position:relative（AI 抽屉锚定前提），AI 浮层在其中改为 absolute', () => {
  assert.match(SHELL_STYLES, /\.bio-center\s*\{[^}]*position:\s*relative/)
  assert.match(SHELL_STYLES, /\.bio-center \.bio-ai-drawer\s*\{[^}]*position:\s*absolute/)
  assert.match(SHELL_STYLES, /\.bio-center \.bio-ai-proposal\s*\{[^}]*position:\s*absolute/)
  // ai 槽位 body 改回 static，浮层的包含块才是 .bio-center（否则会被 38px 条裁掉）
  assert.match(
    SHELL_STYLES,
    /\.bio-slot-ai > \.bio-slot-body\s*\{[^}]*position:\s*static/,
  )
  // 抽屉底边 = AI 条高度：状态栏是通宽的一行、不在中列内部
  assert.match(SHELL_STYLES, /\.bio-center \.bio-ai-drawer\s*\{[^}]*bottom:\s*38px/)
  // 锚定盒占满中列，抽屉本体封顶 760px 并水平居中
  assert.match(SHELL_STYLES, /\.bio-center \.bio-ai-drawer\s*\{[^}]*width:\s*min\(760px, 100%\)/)
  assert.match(SHELL_STYLES, /\.bio-center \.bio-ai-drawer\s*\{[^}]*margin:\s*0 auto/)
})

test('功能区：内容区带横向滚动标记（不换行、高度仍是 118 / 折叠 28）', () => {
  const { root } = createHarness()
  const body = byClassOne(root, 'bio-shell-ribbon-body')
  assert.ok(body !== undefined)
  assert.equal(body.classList.contains('bio-scroll-x'), true, '横向滚动是显式能力标记')
  const ribbon = byClassOne(root, 'bio-shell-ribbon')
  assert.ok(ribbon !== undefined)
  // 折叠只改根节点 class 与内容区 hidden；内容区自身的滚动/高度契约由 ribbon.ts 的样式钉住
  assert.equal(body.hidden, false)
})

test('品牌：title 画在功能区选项卡条最左，副标题只做 tooltip；左栏不再有品牌标题', () => {
  const { root } = createHarness({ title: 'BiO', subtitle: 'Building-in-One' })
  const ribbon = byClassOne(root, 'bio-shell-ribbon')
  const tabBar = byClassOne(root, 'bio-shell-ribbon-tabs')
  const brand = byClassOne(root, 'bio-shell-ribbon-brand')
  assert.ok(ribbon !== undefined)
  assert.ok(tabBar !== undefined)
  assert.ok(brand !== undefined, '传了 title 才有品牌字标')
  assert.equal(brand.textContent, 'BiO')
  assert.equal(brand.title, 'Building-in-One', '副标题不占版面，只做 tooltip')
  assert.equal(tabBar.childNodes[0], brand, '品牌字标在选项卡条最左侧')

  // 左栏顶部不再有项目/工作区选择行（P339 移到右栏「工作区」面板）；
  // 旧标题/副标题/收起按钮也都不再渲染。
  // 设置入口已迁到 Ribbon「文件」选项卡（见 app.js 的 bio.file.settings）。
  const leftSlot = slotRoot(root, 'left')
  assert.equal(byClass(leftSlot, 'bio-rail-title').length, 0)
  assert.equal(byClass(leftSlot, 'bio-rail-subtitle').length, 0)
  assert.equal(byClass(leftSlot, 'bio-rail-top').length, 0)
  assert.equal(byClass(leftSlot, 'bio-workspace-select').length, 0, '项目选择不再在左栏')
  assert.equal(byClass(leftSlot, 'bio-icon-button').length, 0, '左栏顶行不再有收起/设置按钮')
})

test('项目选择：mountWorkspaceSelect 把唯一的工作区下拉挂到给定容器，归还后移除', () => {
  const { root, shell } = createHarness({
    workspaces: [
      { id: 'ws-a', name: '项目 A' },
      { id: 'ws-b', name: '项目 B' },
    ],
  })
  const container = root.ownerDocument.createElement('div')
  root.append(container)
  const detach = shell.mountWorkspaceSelect(container as unknown as HTMLElement)
  const select = byClassOne(container, 'bio-workspace-select')
  assert.ok(select, '容器里应出现工作区下拉')
  assert.equal(byClass(root, 'bio-workspace-select').length, 1, '全页仍然只有一份下拉')
  assert.equal(select.childNodes.length, 2)
  detach()
  assert.equal(byClass(root, 'bio-workspace-select').length, 0, '归还后从页面移除')
})

test('品牌：宿主没传 title 时功能区左侧不显示占位块', () => {
  const doc = new StubDocument()
  const root = doc.createElement('div')
  createShell({
    root: root as unknown as HTMLElement,
    layoutStore: createMemoryLayoutStore(),
  })
  assert.equal(byClass(root, 'bio-shell-ribbon-brand').length, 0)
  assert.equal(byClass(root, 'bio-shell-ribbon').length, 1, '没有 title 也照常创建功能区')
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

test('功能区：shell.registerRibbonTab 增加插件选项卡；有命令才显示，注销后消失', () => {
  const { root, shell } = createHarness()
  const offTab = shell.registerRibbonTab({ id: 'cad.start', title: '开始', order: 50 })
  // 还没有命令 → 不显示（空页签不渲染）；P313 删掉「工具」后平台没有常驻空页签。
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    [],
  )

  let runs = 0
  const offCommand = shell.registerRibbonCommand({
    id: 'cad.tool.line',
    title: '线段',
    tab: 'cad.start',
    group: '绘制',
    run: () => {
      runs += 1
    },
  })
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    ['开始'],
    'CAD 页签有命令后显示',
  )
  assert.equal(shell.ribbon.activeTab, 'cad.start', '有内容的 CAD 页签自动激活')
  const button = byClass(root, 'bio-shell-ribbon-button').find(
    (candidate) => candidate.dataset['command'] === 'cad.tool.line',
  )
  assert.ok(button !== undefined)
  button.dispatch('click')
  assert.equal(runs, 1)

  offCommand()
  offTab()
  assert.deepEqual(
    byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent),
    [],
  )
})

test('功能区：选项卡与折叠状态写进 bio-ui.layout.v1，新外壳能恢复', () => {
  const store = createMemoryLayoutStore()
  const first = createHarness({ store })
  seedPlatformTabs(first.shell)
  first.shell.ribbon.setActiveTab('load')
  first.shell.ribbon.setCollapsed(true)

  const raw = store.get(LAYOUT_STORAGE_KEY)
  assert.ok(raw !== null)
  const persisted = JSON.parse(raw) as { ribbon: { tab: string; collapsed: boolean } }
  assert.deepEqual(persisted.ribbon, { tab: 'load', collapsed: true })

  const second = createHarness({ store })
  seedPlatformTabs(second.shell)
  assert.equal(second.shell.ribbon.activeTab, 'load', '刷新后回到上次的选项卡')
  assert.equal(second.shell.ribbon.collapsed, true, '刷新后保持折叠')
  const body = byClassOne(second.root, 'bio-shell-ribbon-body')
  assert.ok(body !== undefined)
  assert.equal(body.hidden, true)
})


// ── 界面语言（R2） ────────────────────────────────────────────

/** 内存语言存储：只实现 getItem/setItem（与 i18n.ts 的契约一致）。 */
function localeStore(initial?: string): LocaleStore & { values: Map<string, string> } {
  const values = new Map<string, string>()
  if (initial !== undefined) values.set(LOCALE_STORAGE_KEY, initial)
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

function tabLabels(root: StubElement): (string | undefined)[] {
  return byClass(root, 'bio-shell-ribbon-tab').map((tab) => tab.textContent)
}

function themeStore(initial?: string): ThemeStore & { values: Map<string, string> } {
  const values = new Map<string, string>()
  if (initial !== undefined) values.set(THEME_STORAGE_KEY, initial)
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

test('语言：切换到 en-US 后选项卡/栏位开关变英文，切回中文恢复', () => {
  const { root, shell } = createHarness({ localeStore: localeStore() })
  seedPlatformTabs(shell)
  try {
    assert.deepEqual(tabLabels(root), ['开始', '建模', '定义', '荷载', '分析', '结果', '视图'])

    setLocale('en-US')
    assert.deepEqual(tabLabels(root), ['File', 'Model', 'Define', 'Loads', 'Analysis', 'Results', 'View'])
    const toggles = byClass(root, 'bio-status-toggle')
    assert.ok(
      toggles.some((button) => button.getAttribute('aria-label') === 'Left panel'),
      '状态栏的左栏开关也切英文',
    )
    assert.ok(toggles.some((button) => button.getAttribute('aria-label') === 'Bottom panel'))

    setLocale('zh-CN')
    assert.deepEqual(tabLabels(root), ['开始', '建模', '定义', '荷载', '分析', '结果', '视图'])
    assert.ok(
      byClass(root, 'bio-status-toggle').some(
        (button) => button.getAttribute('aria-label') === '左栏',
      ),
      '切回中文后栏位开关恢复',
    )
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

test('语言：右栏段标题与面板下拉选项随语言重渲染，且不重挂已挂载的面板', () => {
  let propsTitle = '属性'
  let membersTitle = '构件与截面'
  let propsMounts = 0
  let membersMounts = 0
  const { root, shell } = createHarness({ localeStore: localeStore() })
  try {
    shell.registerPanel({
      id: 'plug.props',
      get title() {
        return propsTitle
      },
      slot: 'right',
      group: 'properties',
      order: 10,
      mount(container) {
        propsMounts += 1
        container.textContent = 'props-body'
        return () => {}
      },
    })
    shell.registerPanel({
      id: 'plug.members',
      get title() {
        return membersTitle
      },
      slot: 'right',
      group: 'properties',
      order: 20,
      mount(container) {
        membersMounts += 1
        container.textContent = 'members-body'
        return () => {}
      },
    })

    const sections = stackSections(root)
    assert.equal(sections.length, 1)
    assert.equal(sectionTitle(sections[0]!), '属性', '启动语言下段标题是中文')
    const options = (): (string | undefined)[] => {
      const select = byClass(root, 'bio-stack-section-select')[0]
      assert.ok(select !== undefined, '同组两个面板应有下拉选择器')
      return select.childNodes
        .filter((child): child is StubElement => child instanceof StubElement)
        .filter((child) => child.tagName === 'OPTION')
        .map((child) => child.textContent)
    }
    assert.deepEqual(options(), ['属性', '构件与截面'])

    propsTitle = 'Properties'
    membersTitle = 'Members & Sections'
    setLocale('en-US')
    // 段标题来自平台词条（groupTitleOf 渲染时求值），下拉选项来自 panel.title
    // （插件用 getter 现算）。两者都要跟着语言变。
    assert.equal(sectionTitle(stackSections(root)[0]!), 'Properties')
    assert.deepEqual(options(), ['Properties', 'Members & Sections'])
    assert.equal(propsMounts, 1, '语言切换不能重挂当前面板')
    assert.equal(membersMounts, 0, '非活动面板本来就没挂载，重渲染也不该挂它')

    setLocale('zh-CN')
    assert.equal(sectionTitle(stackSections(root)[0]!), '属性')
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

test('语言：设置里的「界面语言」下拉写入持久化并立即生效', () => {
  const store = localeStore()
  const { root, shell } = createHarness({ localeStore: store })
  seedPlatformTabs(shell)
  try {
    shell.openSettings()
    const select = allElements(root).find(
      (element) => (element as unknown as { id?: string }).id === 'bio-settings-locale',
    )
    assert.ok(select !== undefined, '设置抽屉里应有界面语言下拉')
    assert.equal((select as unknown as { value: string }).value, 'zh-CN')

    const target = select as unknown as { value: string; dispatch: (type: string) => void }
    target.value = 'en-US'
    target.dispatch('change')

    assert.equal(getLocale(), 'en-US')
    assert.equal(store.values.get(LOCALE_STORAGE_KEY), 'en-US', '切换写入 bio-ui.locale.v1')
    assert.deepEqual(tabLabels(root), ['File', 'Model', 'Define', 'Loads', 'Analysis', 'Results', 'View'])
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

test('设置：导航按语义分组、当前项有强调条与 aria-current，footer 完成按钮关闭抽屉', () => {
  const { root, shell } = createHarness()
  try {
    const noop = (): (() => void) => () => {}
    shell.registerSettingsSection({ id: 'test.model', title: '测试模型', group: 'model', render: noop })
    shell.registerSettingsSection({ id: 'test.plugin', title: '测试插件', group: 'plugins', render: noop })
    shell.registerSettingsSection({
      id: 'test.plugin-market',
      title: '测试插件市场',
      group: 'plugin-management',
      render: noop,
    })
    shell.registerSettingsSection({ id: 'test.project', title: '测试项目', group: 'project', render: noop })
    shell.openSettings()

    assert.equal(
      byClassOne(root, 'bio-settings-subtitle'),
      undefined,
      '设置标题栏只保留主标题，不渲染副标题',
    )

    // 平台自带的「界面语言」让「界面」组必然存在；顺序固定为
    // 界面 → 模型与单位 → 插件管理 → 插件设置 → 项目（与分组数组一致）。
    assert.deepEqual(
      byClass(root, 'bio-settings-nav-title').map((element) => element.textContent),
      ['界面', '模型与单位', '插件管理', '插件设置', '项目'],
    )
    const navGroups = byClass(root, 'bio-settings-nav-group')
    const pluginGroup = navGroups.find((group) => group.firstChild?.textContent === '插件设置')
    const pluginManagementGroup = navGroups.find(
      (group) => group.firstChild?.textContent === '插件管理',
    )
    assert.ok(pluginGroup !== undefined, '应有「插件设置」组')
    assert.ok(pluginManagementGroup !== undefined, '应有独立的「插件管理」组')
    assert.deepEqual(
      byClass(pluginGroup, 'bio-settings-nav-item').map((item) => item.dataset['section']),
      ['test.plugin'],
      '插件配置应留在「插件设置」组',
    )
    assert.deepEqual(
      byClass(pluginManagementGroup, 'bio-settings-nav-item').map((item) => item.dataset['section']),
      ['test.plugin-market'],
      '插件管理入口应单独归入「插件管理」组',
    )
    const items = byClass(root, 'bio-settings-nav-item')
    const project = items.find((element) => element.dataset['section'] === 'test.project')
    assert.ok(project !== undefined, '当前分区应出现在导航里')
    project.dispatch('click')
    assert.equal(project.classList.contains('is-active'), true, '当前项应有 active 强调条')
    assert.equal(project.getAttribute('aria-current'), 'page')
    assert.equal(
      items.find((element) => element.dataset['section'] === 'test.plugin')?.getAttribute('aria-current'),
      'false',
      '非当前项 aria-current=false',
    )

    const done = byClassOne(root, 'bio-settings-done')
    assert.ok(done !== undefined, 'footer 应有「完成」按钮')
    assert.equal(done.textContent, '完成')
    done.dispatch('click')
    assert.equal(
      byClassOne(root, 'bio-settings')?.classList.contains('is-open'),
      false,
      '「完成」关闭设置抽屉（不新增保存语义）',
    )
  } finally {
    shell.destroy()
  }
})

test('语言：启动读持久化值（en-US）后首屏就是英文，且不覆盖存储', () => {
  const store = localeStore('en-US')
  const { root, shell } = createHarness({ localeStore: store })
  seedPlatformTabs(shell)
  try {
    assert.equal(getLocale(), 'en-US')
    assert.deepEqual(tabLabels(root), ['File', 'Model', 'Define', 'Loads', 'Analysis', 'Results', 'View'])
    assert.equal(store.values.get(LOCALE_STORAGE_KEY), 'en-US')
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

test('主题：启动读持久化偏好并写 data-theme；设置分区可切换并持久化', () => {
  const store = themeStore('light')
  const { root, shell } = createHarness({ themeStore: store })
  try {
    // 启动即生效：不是"先深色、再切浅色"。
    assert.equal(root.dataset['theme'], 'light')
    assert.equal(shell.theme.preference, 'light')
    assert.equal(shell.theme.resolved, 'light')

    // 平台自带的设置分区：不要求应用重复注册，打开即可看到三种模式。
    shell.openSettings()
    const navItem = byClass(root, 'bio-settings-nav-item').find(
      (item) => item.dataset['section'] === 'bio.theme',
    )
    assert.ok(navItem !== undefined, '设置导航里必须有主题分区')
    navItem.dispatch('click')
    assert.match(root.textContent, /主题/)
    assert.match(root.textContent, /跟随系统/)

    // 从设置/命令入口切换都会写持久化并立即改 data-theme。
    shell.theme.set('system')
    assert.equal(store.values.get(THEME_STORAGE_KEY), 'system')
    // 替身没有 matchMedia，prefersDark 缺省 true → system 解析为 dark。
    assert.equal(root.dataset['theme'], 'dark')

    shell.theme.set('dark')
    assert.equal(store.values.get(THEME_STORAGE_KEY), 'dark')
    assert.equal(root.dataset['theme'], 'dark')
  } finally {
    shell.destroy()
  }
})

// ── 状态栏常驻状态项（P7.14） ─────────────────────────────────

/** 状态栏里的按钮（按 DOM 顺序）。 */
function statusItemButtons(root: StubElement): StubElement[] {
  return byClass(root, 'bio-status-item')
}

test('状态项：leading 项在状态文本之前、普通项之后；order 升序；data-command 命中', () => {
  const { root, shell } = createHarness()
  try {
    const solving = shell.registerStatusItem({
      id: 'test.analysis.status',
      commandId: 'struct.analysis.status',
      text: () => '尚未求解',
      tone: () => 'muted',
      order: 20,
    })
    const lock = shell.registerStatusItem({
      id: 'test.model.toggle-lock',
      commandId: 'struct.model.toggle-lock',
      text: () => '锁定',
      tone: () => 'info',
      order: 10,
      leading: true,
    })

    const bar = byClassOne(root, 'bio-status')
    assert.ok(bar !== undefined)
    const rows = bar.childNodes.filter((node): node is StubElement => node instanceof StubElement)
    assert.deepEqual(
      rows.map((element) => element.className),
      ['bio-status-leading', 'bio-status-text', 'bio-status-items', 'bio-status-toggles'],
      'DOM 顺序：leading 容器 → 状态文本 → 常驻项 → 槽位开关',
    )

    const leadingHost = byClassOne(root, 'bio-status-leading')
    const itemHost = byClassOne(root, 'bio-status-items')
    assert.ok(leadingHost !== undefined)
    assert.ok(itemHost !== undefined)
    // 两个容器各自只装本分区的项：leading 不因 order 小就混进普通项区，反之亦然。
    assert.deepEqual(
      byClass(leadingHost, 'bio-status-item').map((button) => button.textContent),
      ['锁定'],
    )
    assert.deepEqual(
      byClass(itemHost, 'bio-status-item').map((button) => button.textContent),
      ['尚未求解'],
    )

    const buttons = statusItemButtons(root)
    assert.equal(buttons.length, 2)
    // DOM 顺序先 leading 后普通项；各自内部再按 order。
    assert.deepEqual(buttons.map((button) => button.textContent), ['锁定', '尚未求解'])
    assert.equal(buttons[0]!.dataset['command'], 'struct.model.toggle-lock')
    assert.equal(buttons[1]!.dataset['command'], 'struct.analysis.status')
    assert.equal(buttons[0]!.classList.contains('is-info'), true)
    assert.equal(buttons[1]!.classList.contains('is-muted'), true)
    assert.equal(buttons[0]!.title, '锁定', '没给 title 时 tooltip 用文案')
    assert.equal(buttons[0]!.parentNode, leadingHost)
    assert.equal(buttons[1]!.parentNode, itemHost)

    // 注销：按钮移除，句柄重复点用安全；同 id 可再注册（仍回同一分区）。
    lock.dispose()
    lock.dispose()
    assert.equal(statusItemButtons(root).length, 1)
    assert.equal(leadingHost.childNodes.length, 0)
    const again = shell.registerStatusItem({
      id: 'test.model.toggle-lock',
      text: () => '锁定',
      order: 10,
      leading: true,
    })
    assert.equal(statusItemButtons(root).length, 2)
    assert.equal(leadingHost.childNodes.length, 1, '再注册仍进 leading，不串到普通项区')
    again.dispose()
    solving.dispose()
    assert.equal(statusItemButtons(root).length, 0)

    assert.throws(
      () => {
        const handle = shell.registerStatusItem({ id: 'test.dup', text: () => 'x' })
        shell.registerStatusItem({ id: 'test.dup', text: () => 'y' })
        handle.dispose()
      },
      /状态项 id 重复/,
    )
  } finally {
    shell.destroy()
  }
})

test('状态项：leading 区独立按 order 排序；update/dispose/切语言两个容器都生效', () => {
  const { root, shell } = createHarness()
  try {
    let text = '锁定'
    const leadLate = shell.registerStatusItem({
      id: 'test.lead.late',
      text: () => (getLocale() === 'en-US' ? 'Lock' : text),
      order: 20,
      leading: true,
    })
    const leadEarly = shell.registerStatusItem({
      id: 'test.lead.early',
      text: () => (getLocale() === 'en-US' ? 'Unlock' : '解锁'),
      order: 10,
      leading: true,
    })
    const normal = shell.registerStatusItem({
      id: 'test.normal',
      text: () => (getLocale() === 'en-US' ? 'Not solved' : '尚未求解'),
      order: 5,
    })

    const leadingHost = byClassOne(root, 'bio-status-leading')
    const itemHost = byClassOne(root, 'bio-status-items')
    assert.ok(leadingHost !== undefined)
    assert.ok(itemHost !== undefined)
    // leading 内部的 order 5/20 与普通项的 order 5 互不比较。
    assert.deepEqual(
      byClass(leadingHost, 'bio-status-item').map((button) => button.textContent),
      ['解锁', '锁定'],
    )
    assert.deepEqual(
      byClass(itemHost, 'bio-status-item').map((button) => button.textContent),
      ['尚未求解'],
    )

    text = '点击解锁'
    leadLate.update()
    assert.deepEqual(
      byClass(leadingHost, 'bio-status-item').map((button) => button.textContent),
      ['解锁', '点击解锁'],
      'update() 就地刷新 leading 项',
    )
    assert.deepEqual(
      byClass(itemHost, 'bio-status-item').map((button) => button.textContent),
      ['尚未求解'],
      'leading 项的 update 不碰普通项',
    )

    setLocale('en-US')
    assert.deepEqual(
      byClass(leadingHost, 'bio-status-item').map((button) => button.textContent),
      ['Unlock', 'Lock'],
      '切语言刷新 leading 容器',
    )
    assert.deepEqual(
      byClass(itemHost, 'bio-status-item').map((button) => button.textContent),
      ['Not solved'],
      '切语言刷新普通项容器',
    )

    leadEarly.dispose()
    assert.deepEqual(
      byClass(leadingHost, 'bio-status-item').map((button) => button.textContent),
      ['Lock'],
      'dispose() 只移除本分区的一个按钮',
    )
    assert.equal(byClass(itemHost, 'bio-status-item').length, 1)
    leadLate.dispose()
    normal.dispose()
    assert.equal(leadingHost.childNodes.length, 0)
    assert.equal(itemHost.childNodes.length, 0)
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

test('状态项：update() 只就地刷新本按钮（文案/颜色/可用性），不重建整条状态栏', () => {
  const { root, shell } = createHarness()
  try {
    let text = '求解中…'
    let tone: 'ok' | 'warn' | 'error' | 'info' | 'muted' | undefined = 'info'
    let enabled = true
    let clicks = 0
    const handle = shell.registerStatusItem({
      id: 'test.status',
      commandId: 'test.status',
      text: () => text,
      tone: () => tone,
      enabled: () => enabled,
      onClick: () => {
        clicks += 1
      },
    })
    const other = shell.registerStatusItem({
      id: 'test.other',
      text: () => '别的项',
      order: 5,
    })
    const otherButton = statusItemButtons(root)[0]!
    const toggles = byClassOne(root, 'bio-status-toggles')
    const statusText = byClassOne(root, 'bio-status-text')

    text = '✓ 求解完成 · 66 ms'
    tone = 'ok'
    handle.update()

    const buttons = statusItemButtons(root)
    assert.equal(buttons.length, 2, 'update 不新增/不删除按钮')
    assert.equal(buttons[0], otherButton, '别的状态项还是同一个按钮')
    assert.equal(buttons[1]!.textContent, '✓ 求解完成 · 66 ms')
    assert.equal(buttons[1]!.classList.contains('is-ok'), true)
    assert.equal(buttons[1]!.classList.contains('is-info'), false, '旧 tone 类必须清掉')
    assert.equal(byClassOne(root, 'bio-status-toggles'), toggles, '槽位开关不重建')
    assert.equal(byClassOne(root, 'bio-status-text'), statusText, '状态文本不重建')

    // tone 换成 error（锁定态）：文字/边框/浅红底由 CSS 认这个类。
    tone = 'error'
    handle.update()
    assert.equal(statusItemButtons(root)[1]!.classList.contains('is-error'), true)

    // enabled=false → 按钮禁用，程序化点击也不执行（脚本/快捷键绕不过去）。
    enabled = false
    handle.update()
    assert.equal(statusItemButtons(root)[1]!.disabled, true)
    statusItemButtons(root)[1]!.dispatch('click')
    assert.equal(clicks, 0)

    enabled = true
    handle.update()
    statusItemButtons(root)[1]!.dispatch('click')
    assert.equal(clicks, 1)

    // 已注销的句柄不能把按钮复活。
    handle.dispose()
    handle.update()
    assert.equal(statusItemButtons(root).length, 1)
    other.dispose()
  } finally {
    shell.destroy()
  }
})

test('状态项：切语言时重新求值文案与 tooltip（函数式，不需要注销重注册）', () => {
  const { root, shell } = createHarness()
  try {
    const handle = shell.registerStatusItem({
      id: 'test.lang',
      text: () => (getLocale() === 'en-US' ? 'Not solved' : '尚未求解'),
      title: () => (getLocale() === 'en-US' ? 'Solve first (F5)' : '先求解（F5）'),
      tone: () => 'muted',
    })
    assert.equal(statusItemButtons(root)[0]!.textContent, '尚未求解')

    setLocale('en-US')
    assert.equal(statusItemButtons(root)[0]!.textContent, 'Not solved')
    assert.equal(statusItemButtons(root)[0]!.title, 'Solve first (F5)')

    setLocale('zh-CN')
    assert.equal(statusItemButtons(root)[0]!.textContent, '尚未求解')
    handle.dispose()
  } finally {
    setLocale('zh-CN')
    shell.destroy()
  }
})

// ── 平台提示：语义类 + 停留时长（P160） ────────────────────────

test('notify：info/warn/error 三类语义 class，停留 4200ms、淡出 240ms', () => {
  const { root, shell } = createHarness()
  const originalSetTimeout = globalThis.setTimeout
  const scheduled: Array<{ fn: () => void; ms: number }> = []
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    scheduled.push({ fn, ms })
    return scheduled.length
  }) as typeof globalThis.setTimeout
  try {
    shell.notify('普通消息')
    shell.notify('降级提示', 'warn')
    shell.notify('明确失败', 'error')

    assert.deepEqual(
      scheduled.map((entry) => entry.ms),
      [4200, 4200, 4200],
      '三条提示都必须是 4200ms 保持（用户反馈 2600ms 太短）',
    )
    const toasts = byClass(root, 'bio-toast')
    assert.deepEqual(
      toasts.map((toast) => toast.className),
      ['bio-toast bio-toast-info', 'bio-toast bio-toast-warn', 'bio-toast bio-toast-error'],
    )

    // 到期 → 加 is-leaving，并再排一个 240ms 的移除计时器。
    scheduled[0]!.fn()
    assert.equal(toasts[0]!.classList.contains('is-leaving'), true)
    assert.deepEqual(scheduled.map((entry) => entry.ms).slice(-1), [240])
    scheduled[3]!.fn()
    assert.equal(toasts[0]!.parentNode, null, '240ms 后从 DOM 移除')
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
})

test('notify：未知 kind 落回 info（不产生没有样式的 class）', () => {
  const { root, shell } = createHarness()
  const originalSetTimeout = globalThis.setTimeout
  const scheduled: Array<() => void> = []
  globalThis.setTimeout = ((fn: () => void) => {
    scheduled.push(fn)
    return scheduled.length
  }) as typeof globalThis.setTimeout
  try {
    shell.notify('怪 kind', 'fatal' as 'info')
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
  const toasts = byClass(root, 'bio-toast')
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0]!.className, 'bio-toast bio-toast-info', '未知 kind 一律当 info')
})
