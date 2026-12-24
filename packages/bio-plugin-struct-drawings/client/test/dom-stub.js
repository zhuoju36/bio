/**
 * 最小 DOM 替身（结构制图对话框测试用；沿用仓库里 sunlight/arch-mass/bim
 * 测试的“实现了才测、没实现就显式失败”口径，不跨包 import 别人的测试工具）。
 *
 * 只实现对话框真正用到的 API：createElement / createTextNode / append /
 * replaceChildren / remove / textContent / className / value / checked /
 * disabled / hidden / attributes / addEventListener / dispatch / click /
 * innerHTML（预览整页 SVG 用）。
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
    this.checked = false
    this.selected = false
    this.disabled = false
    this.hidden = false
    this.readOnly = false
    this.multiple = false
    this.type = ''
    this.name = ''
    this.placeholder = ''
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
    this._innerHTML = ''
    this.style = {
      cssText: '',
      display: '',
      setProperty(name, value) {
        this[name] = String(value)
      },
      getPropertyValue(name) {
        return this[name] ?? ''
      },
    }
  }

  get innerHTML() {
    return this._innerHTML
  }

  set innerHTML(value) {
    this._innerHTML = String(value)
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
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
    if (typeof child !== 'object') return node
    child.parentNode = this
    this.childNodes.splice(index, 0, child)
    return child
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this._innerHTML = ''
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
    const text = String(value)
    this.attributes[name] = text
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())
      this.dataset[camel] = text
    }
  }

  getAttribute(name) {
    return this.attributes[name]
  }

  removeAttribute(name) {
    delete this.attributes[name]
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())
      delete this.dataset[camel]
    }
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

  dispatch(type, extra = {}) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({
        type,
        target: this,
        currentTarget: this,
        stopPropagation() {},
        preventDefault() {},
        ...extra,
      })
    }
  }

  click() {
    this.dispatch('click')
  }

  focus() {}
}

class StubDocument {
  constructor() {
    this.head = new StubElement('head', this)
    this.body = new StubElement('body', this)
    this.documentElement = new StubElement('html', this)
    this.documentElement.append(this.head, this.body)
  }

  createElement(tagName) {
    return new StubElement(tagName, this)
  }

  createElementNS(_namespace, tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }

  getElementById(id) {
    const walk = (node) => {
      if (node === null || node === undefined || node.nodeType !== 1) return null
      if (node.id === id) return node
      for (const child of node.childNodes) {
        const found = walk(child)
        if (found !== null) return found
      }
      return null
    }
    return walk(this.documentElement)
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

/** 按可访问文本找按钮（测试点击用）。 */
export function findButtonByText(node, text) {
  return collectElements(
    node,
    (element) => element.tagName === 'BUTTON' && element.textContent.trim() === text,
  )
}
