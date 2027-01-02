/**
 * 测试用最小 DOM 替身（与 `dialog.test.ts` 的替身同源抽出，供新增原语测试复用）。
 *
 * 只实现原语真正用到的 API（createElement / classList / 属性 / hidden /
 * 表单字段 / 事件派发 / remove）。刻意**不**实现 `innerHTML` / `querySelector`：
 * 机制一旦悄悄用了替身没有的能力，测试会以 TypeError 失败，而不是等浏览器里才发现。
 *
 * 这个文件不是产品代码，只被 `*.test.ts` import；`tsconfig.test.json` 会类型检查它。
 */

export class StubStyle {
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

export class StubClassList {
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

export interface StubEvent {
  readonly type: string
  readonly target: unknown
  defaultPrevented: boolean
  readonly [key: string]: unknown
}

export type Listener = (event: StubEvent) => void

export class StubElement {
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
  /** 布局/滚动替身：虚拟窗口只依赖这几个量（真实 DOM 由浏览器给）。 */
  scrollTop = 0
  scrollLeft = 0
  scrollHeight = 0
  clientHeight = 0
  clientWidth = 0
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

  /** 真 DOM 的 `children`：只要元素子节点（命令坞按它裁剪历史）。 */
  get children(): StubElement[] {
    return this.childNodes.filter((node): node is StubElement => node instanceof StubElement)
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

  replaceChildren(...nodes: Array<StubElement | StubText | string>): void {
    for (const child of [...this.childNodes]) child.remove()
    this.append(...nodes)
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

  /** 测试用：某事件当前挂了几个监听（验证 destroy 解绑）。 */
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length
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

  /** 与浏览器 `dispatchEvent(new Event(type, { bubbles }))` 对应的最小替身。 */
  dispatchEvent(event: { readonly type: string }): boolean {
    const result = this.dispatch(event.type, { target: this })
    return !result.defaultPrevented
  }
}

export class StubText {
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

export class StubDocument {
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
export class StubResizeTarget {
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
export function stub(node: unknown): StubElement {
  return node as unknown as StubElement
}

export function allElements(node: unknown): StubElement[] {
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

export function byClass(node: unknown, className: string): StubElement[] {
  return allElements(node).filter((element) => element.classList.contains(className))
}

export function byClassOne(node: unknown, className: string): StubElement | undefined {
  return byClass(node, className)[0]
}
