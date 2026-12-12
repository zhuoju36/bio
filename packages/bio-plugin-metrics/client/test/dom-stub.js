/**
 * 最小 DOM 替身（指标看板测试用；取自 `bio-plugin-site/client/test/dom-stub.js`，
 * 再往上溯源是 `bio-plugin-sunlight` / `bio-plugin-bim` 的同名文件——同一套
 * "实现了才测、没实现就显式失败"的口径，不跨包 import 别人的测试工具）。
 *
 * 只实现面板真正用到的 API：createElement / createTextNode / append /
 * replaceChildren / remove / textContent / className / title / value /
 * dataset / style / addEventListener / dispatch。刻意不实现 `innerHTML`：
 * 面板也不该用它（用户数据会被当 HTML 执行）。
 *
 * 与真实 DOM 的差异要"显式失败"而不是"测试能过、浏览器崩"：面板若用了
 * 替身没实现的 API，这里会抛 TypeError。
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
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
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
    this.id = ''
    this.title = ''
    this.value = ''
    this.disabled = false
    this.type = ''
    this.placeholder = ''
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
    this.scrollTop = 0
    this.style = {
      cssText: '',
      display: '',
      'padding-left': '',
      setProperty(name, value) {
        this[name] = String(value)
      },
      getPropertyValue(name) {
        return this[name] ?? ''
      },
    }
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

  get children() {
    return this.childNodes.filter((child) => child.nodeType === 1)
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  /** `createColorbar` 等内核组件用 appendChild（比 append 更老派的 API）。 */
  appendChild(node) {
    this.append(node)
    return node
  }

  insertBefore(node, reference) {
    const index = this.childNodes.indexOf(reference)
    if (index < 0) return this.appendChild(node)
    const child =
      typeof node === 'string' || typeof node === 'number'
        ? this.ownerDocument.createTextNode(String(node))
        : node
    if (typeof child !== 'object' || child === null) return node
    child.parentNode = this
    this.childNodes.splice(index, 0, child)
    return child
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this.append(...nodes)
  }

  remove() {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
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

  addEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(type, list.filter((item) => item !== handler))
  }

  dispatch(type, extra = {}) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({ type, target: this, stopPropagation() {}, preventDefault() {}, ...extra })
    }
  }
}

class StubDocument {
  createElement(tagName) {
    // 与浏览器同款校验：标签名不能含空格/大写。把 `createElement(doc, CLASS)`
    // 这种少传参数的写法在单测里就炸出来，而不是等真机 `InvalidCharacterError`
    // 把整个面板挂载搞死（ADR-0067 M2 真机验收就抓到过一处）。
    if (typeof tagName !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(tagName)) {
      throw new TypeError(`createElement: 非法标签名 ${JSON.stringify(tagName)}`)
    }
    return new StubElement(tagName, this)
  }

  createElementNS(_namespace, tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }
}

export function createStubDocument() {
  return new StubDocument()
}

/** 递归找元素。 */
export function collectElements(node, predicate, result = []) {
  if (node === null || node === undefined || node.nodeType !== 1) return result
  if (predicate(node)) result.push(node)
  for (const child of node.childNodes) collectElements(child, predicate, result)
  return result
}

/** 按 class 找元素（简单包含语义）。 */
export function findByClass(node, className) {
  return collectElements(node, (element) =>
    String(element.className).split(/\s+/).filter(Boolean).includes(className),
  )
}

/** 按 data 属性找元素。 */
export function findByData(node, key, value) {
  return collectElements(node, (element) => element.dataset[key] === value)
}

/** 点击。 */
export function click(element) {
  element.dispatch('click')
}
