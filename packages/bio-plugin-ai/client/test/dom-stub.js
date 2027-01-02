/**
 * 最小 DOM 替身（AI 面板专用）。
 *
 * 仓库没有浏览器（也不在单测里起浏览器），而面板要验证"挂载 → 键盘 → 提案卡 →
 * 取消 → 历史召回 → 卸载"，所以用一个只实现面板真正用到的 API 的替身：
 *
 * - `createElement` / `createTextNode` / `append` / `replaceChildren` / `remove`
 * - `className` / `dataset` / `setAttribute` / `title` / `value`
 * - `textContent`（递归拼接，便于断言"用户看到的字"）
 * - `addEventListener` / `removeEventListener` / `dispatch`（click / submit / keydown / input）
 * - `focus` / `blur` 与 `document.activeElement`
 * - `document.addEventListener`（面板的 `/`、Esc、Ctrl+L 监听挂在 document 上）
 *
 * 刻意**不**实现 `innerHTML` / `classList` / `querySelector`：面板也不该用它们——
 * 用户数据会被当 HTML 执行，classList 在替身里缺席能逼出"在浏览器里才崩"的写法。
 * 替身比真实 DOM 少功能，若面板用了没实现的 API，测试会以 TypeError 失败。
 */

class StubText {
  constructor(text, ownerDocument) {
    this.nodeType = 3
    this.text = String(text)
    this.parentNode = null
    this.ownerDocument = ownerDocument
  }

  get textContent() {
    return this.text
  }

  set textContent(value) {
    this.text = String(value)
  }

  remove() {
    if (this.parentNode === null) return
    const index = this.parentNode.childNodes.indexOf(this)
    if (index >= 0) this.parentNode.childNodes.splice(index, 1)
    this.parentNode = null
  }
}

class StubElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
    this.className = ''
    this.title = ''
    this.value = ''
    this.type = ''
    this.placeholder = ''
    this.autocomplete = ''
    this.disabled = false
    this.scrollTop = 0
    this.scrollHeight = 0
    this.isContentEditable = false
    this.style = { cssText: '' }
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      const child =
        typeof node === 'string' || typeof node === 'number'
          ? this.ownerDocument.createTextNode(String(node))
          : node
      if (typeof child !== 'object' || child === null) continue
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this.append(...nodes)
  }

  remove() {
    if (this.parentNode === null) return
    const index = this.parentNode.childNodes.indexOf(this)
    if (index >= 0) this.parentNode.childNodes.splice(index, 1)
    this.parentNode = null
  }

  get firstChild() {
    return this.childNodes[0]
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this.replaceChildren()
    if (value !== '') this.append(this.ownerDocument.createTextNode(String(value)))
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute(name) {
    return this.attributes[name]
  }

  removeAttribute(name) {
    delete this.attributes[name]
  }

  focus() {
    this.ownerDocument.activeElement = this
  }

  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  /**
   * 触发监听器。
   *
   * `event.target` 缺省指向自己（真实 DOM 的冒泡在替身里不做；本面板的
   * document 监听只关心"焦点在不在输入框"，测试会显式传 target）。
   */
  dispatch(type, event = {}) {
    const payload = {
      type,
      target: event.target ?? this,
      ...event,
      preventDefault: () => {
        payload.defaultPrevented = true
      },
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(payload)
    return payload
  }
}

class StubDocument {
  constructor() {
    this.activeElement = null
    this.listeners = new Map()
    this.head = new StubElement('head', this)
    this.body = new StubElement('body', this)
    this.defaultView = null
  }

  createElement(tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  dispatch(type, event = {}) {
    const payload = {
      type,
      target: event.target ?? this.body,
      ...event,
      preventDefault: () => {
        payload.defaultPrevented = true
      },
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(payload)
    return payload
  }
}

/** 新建一份替身文档。 */
export function createStubDocument() {
  return new StubDocument()
}

/** 递归取元素（不含文本节点）。 */
export function collectElements(node, predicate, result = []) {
  if (node === null || node === undefined || node.nodeType !== 1) return result
  if (predicate(node)) result.push(node)
  for (const child of node.childNodes) collectElements(child, predicate, result)
  return result
}

/** 按 class 找元素（简单包含语义）。 */
export function findByClass(node, className) {
  return collectElements(node, (element) =>
    element.className.split(/\s+/).filter(Boolean).includes(className),
  )
}

/** 按标签名找元素。 */
export function findByTag(node, tagName) {
  const wanted = tagName.toUpperCase()
  return collectElements(node, (element) => element.tagName === wanted)
}

/** 模拟点击。 */
export function click(element) {
  element.dispatch('click')
}

/** 让排队的 promise / async 回调跑完（不需要真实计时）。 */
export async function flush() {
  for (let round = 0; round < 4; round += 1) {
    // 面板的一条链路是 send → agent.run → chat → 事件 → handleResult，
    // 每轮 await 都要一个宏任务边界才能稳定走完。
    await new Promise((resolve) => setImmediate(resolve))
  }
}
