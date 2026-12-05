/**
 * 左栏项目浏览器测试用的最小 DOM 替身。
 *
 * 仓库没有 jsdom（也不该为左栏测试引入一个），而 P5 的验收点——「311 层时
 * DOM 里只有视口 + overscan 行」「滚动后窗口平移」「点击行/眼睛/当前层回写
 * 会话」——都必须真的走一遍 DOM 层才能钉住。这里只实现面板真正用到的 API：
 *
 * - `createElement` / `createTextNode` / `append` / `insertBefore` / `remove`
 * - `className` / `classList` / `setAttribute` / `textContent`
 * - 简单的选择器匹配（tag / `.class` / `[attr]` / `[attr="value"]` / 逗号并集）
 * - `addEventListener` / `dispatch`（测试里手动触发 click/scroll）
 * - 布局替身：`clientHeight` / `scrollTop` / `offsetTop`（虚拟列表只依赖这三个量）
 *
 * 刻意不实现 `innerHTML`：面板也不该用它——用户数据会被当 HTML 执行。
 */

function parseSelector(selector) {
  return String(selector)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

/** 单个复合选择器（不含逗号）是否命中；支持 tag / .class / [attr] / [attr="v"]。 */
export function matchesCompound(element, compound) {
  if (element === null || element === undefined || element.nodeType !== 1) return false
  let rest = compound.trim()
  if (rest === '') return false
  let index = 0
  const tagMatch = /^[a-zA-Z][\w-]*/.exec(rest)
  if (tagMatch !== null) {
    if (element.tagName !== tagMatch[0].toUpperCase()) return false
    index = tagMatch[0].length
  }
  while (index < rest.length) {
    const char = rest[index]
    if (char === '.') {
      const match = /^\.([\w-]+)/.exec(rest.slice(index))
      if (match === null) return false
      if (!element.classList.contains(match[1])) return false
      index += match[0].length
    } else if (char === '[') {
      const end = rest.indexOf(']', index)
      if (end < 0) return false
      const body = rest.slice(index + 1, end)
      const equals = body.indexOf('=')
      if (equals < 0) {
        if (!element.hasAttribute(body.trim())) return false
      } else {
        const name = body.slice(0, equals).trim()
        let value = body.slice(equals + 1).trim()
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1)
        }
        if (element.getAttribute(name) !== value) return false
      }
      index = end + 1
    } else {
      return false
    }
  }
  return true
}

function matches(element, selector) {
  return parseSelector(selector).some((compound) => matchesCompound(element, compound))
}

class StubText {
  constructor(text, ownerDocument) {
    this.nodeType = 3
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.text = String(text)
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

class StubClassList {
  constructor(element) {
    this.element = element
    this.classes = new Set()
  }

  add(...names) {
    for (const name of names) if (name !== '') this.classes.add(String(name))
  }

  remove(...names) {
    for (const name of names) this.classes.delete(String(name))
  }

  contains(name) {
    return this.classes.has(String(name))
  }

  toggle(name, force) {
    const wanted = force === undefined ? !this.classes.has(String(name)) : force === true
    if (wanted) this.classes.add(String(name))
    else this.classes.delete(String(name))
    return wanted
  }
}

export class StubElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.childNodes = []
    this._text = ''
    this.classList = new StubClassList(this)
    this.attributes = {}
    this.listeners = new Map()
    this.title = ''
    this.hidden = false
    this.draggable = false
    this.disabled = false
    this.type = ''
    this.value = ''
    this.selected = false
    this.tabIndex = -1
    this.selectionStart = 0
    this.selectionEnd = 0
    // 布局替身：真实浏览器由布局引擎算，Node 里由用例显式给。
    this.clientHeight = ownerDocument.defaultClientHeight ?? 0
    this.scrollTop = 0
    this.offsetTop = 0
    this.style = {
      setProperty(name, value) {
        this[name] = String(value)
      },
      getPropertyValue(name) {
        return this[name] ?? ''
      },
      removeProperty(name) {
        delete this[name]
      },
    }
  }

  get className() {
    return [...this.classList.classes].join(' ')
  }

  set className(value) {
    this.classList.classes = new Set(String(value).split(/\s+/).filter(Boolean))
  }

  get children() {
    return this.childNodes.filter((child) => child.nodeType === 1)
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      const child =
        typeof node === 'string' || typeof node === 'number'
          ? new StubText(String(node), this.ownerDocument)
          : node
      if (typeof child !== 'object' || child === null) continue
      if (child.parentNode !== null && typeof child.parentNode.remove === 'function') {
        child.parentNode.remove()
      }
      child.parentNode = this
      this.childNodes.push(child)
    }
  }

  insertBefore(node, reference) {
    if (node.parentNode !== null && typeof node.parentNode.remove === 'function') node.parentNode.remove()
    node.parentNode = this
    if (reference === null || reference === undefined) {
      this.childNodes.push(node)
      return
    }
    const index = this.childNodes.indexOf(reference)
    if (index < 0) this.childNodes.push(node)
    else this.childNodes.splice(index, 0, node)
  }

  replaceChildren(...nodes) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this._text = ''
    this.append(...nodes)
  }

  remove() {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentNode = null
  }

  after(node) {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    node.parentNode = this.parentNode
    siblings.splice(index + 1, 0, node)
  }

  replaceWith(node) {
    if (this.parentNode === null) return
    const siblings = this.parentNode.childNodes
    const index = siblings.indexOf(this)
    node.parentNode = this.parentNode
    siblings.splice(index, 1, node)
    this.parentNode = null
  }

  get textContent() {
    return this._text + this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    this._text = value === null || value === undefined ? '' : String(value)
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  getAttribute(name) {
    const value = this.attributes[name]
    return value === undefined ? null : value
  }

  hasAttribute(name) {
    return Object.hasOwn(this.attributes, name)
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
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {},
      ...extra,
    }
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
    return event
  }

  closest(selector) {
    let current = this
    while (current !== null && current !== undefined && current.nodeType === 1) {
      if (matches(current, selector)) return current
      current = current.parentNode
    }
    return null
  }

  contains(node) {
    let current = node
    while (current !== null && current !== undefined) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  querySelectorAll(selector) {
    const result = []
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue
        if (matches(child, selector)) result.push(child)
        visit(child)
      }
    }
    visit(this)
    return result
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }

  focus() {}
  blur() {}
  setSelectionRange() {}
}

class StubDocument {
  constructor(options = {}) {
    this.defaultClientHeight = options.clientHeight ?? 0
    this.body = new StubElement('body', this)
    this.documentElement = new StubElement('html', this)
    this.listeners = new Map()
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
}

/** 新建一份替身文档；`clientHeight` 是滚动容器的视口高度（默认 0）。 */
export function createStubDocument(options = {}) {
  return new StubDocument(options)
}

/** 深度优先收集元素（不含文本节点）。 */
export function collectElements(node, predicate, result = []) {
  if (node === null || node === undefined || node.nodeType !== 1) return result
  if (predicate(node)) result.push(node)
  for (const child of node.childNodes) collectElements(child, predicate, result)
  return result
}

/** 按 class 找元素（与真实 DOM 的 className 包含语义一致）。 */
export function findByClass(node, className) {
  return collectElements(node, (element) =>
    element.className.split(/\s+/).filter(Boolean).includes(className),
  )
}

/** 递归取元素文本（断言用户看到什么）。 */
export function textOf(node) {
  if (node === null || node === undefined) return ''
  if (node.nodeType === 3) return node.textContent
  return node.textContent
}

/** 模拟点击一个元素（事件 target = 这个元素）。 */
export function click(element, extra = {}) {
  return element.dispatch('click', extra)
}
