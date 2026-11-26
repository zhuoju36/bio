/**
 * 最小 DOM 替身。
 *
 * 仓库没有浏览器（也起不来 Chrome），而面板要验证"挂载 → 订阅 → 重渲染 → 卸载"，
 * 所以用一个只实现面板真正用到的 API 的替身：
 *
 * - `createElement` / `createTextNode` / `append` / `replaceChildren` / `remove`
 * - `className` / `style.cssText` / `title` / `dataset`
 * - `textContent`（递归拼接，便于断言"用户看到的字"）
 * - `addEventListener` / `dispatch`（模拟点击）
 *
 * 刻意**不**实现 `innerHTML`：面板也不该用它——用户数据会被当 HTML 执行。
 * 替身比真实 DOM 少功能，若面板偷偷用了没实现的 API，测试会以 TypeError 失败，
 * 而不是"在测试里能过、在浏览器里崩"。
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
    this.title = ''
    // 原生表单值（`<option value>` / `<select value>`）：vdom 只对**已有** value
    // 属性的元素赋值，替身要像 DOM 一样先有这个属性。
    this.value = ''
    // 样式替身：虚拟列表写几何属性，模型树行写一个数据驱动的 CSS 变量
    //（--bio-tree-tone，值来自 labels.js，不是有限类名集合）。
    this.style = {
      cssText: '',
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
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
    // 布局替身：虚拟列表只依赖这两个量。默认 0 高度，让组件走
    // `fallbackViewportHeight`；需要测"视口里有多少行"的用例把它们显式设上。
    this.scrollTop = 0
    this.clientHeight = ownerDocument.defaultClientHeight ?? 0
    this.tabIndex = -1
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

  /**
   * 与真实 DOM 的 `children` 对齐：区域注册表用 DOM 顺序报告已挂载贡献。
   * 替身里元素节点只有 `childNodes`（含文本），这里过滤出元素。
   */
  get children() {
    return this.childNodes.filter((child) => child.nodeType === 1)
  }

  insertBefore(node, reference) {
    // 与真实 DOM 对齐：insertBefore 会先把已有父节点上的这个节点摘下来
    // （虚拟列表靠它把复用行移动/重排，而不是复制）。
    if (node.parentNode !== null && node.parentNode !== undefined) {
      const previousParent = node.parentNode
      const at = previousParent.childNodes.indexOf(node)
      if (at >= 0) previousParent.childNodes.splice(at, 1)
    }
    node.parentNode = this
    const index = reference === null || reference === undefined ? -1 : this.childNodes.indexOf(reference)
    if (index < 0) this.childNodes.push(node)
    else this.childNodes.splice(index, 0, node)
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
    this.listeners.set(
      type,
      list.filter((item) => item !== handler),
    )
  }

  /** 触发监听器；面板只用到 click，虚拟列表用到 scroll，键盘用例用 keydown。 */
  dispatch(type, extra = {}) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler({ type, target: this, ...extra })
    }
  }
}

class StubDocument {
  constructor(options = {}) {
    // 视口高度替身：真实 DOM 由浏览器算；Node 里没有布局，用例显式给一个值，
    // 虚拟列表才能算出"视口里有多少行、DOM 里该有几行"。
    this.defaultClientHeight = options.clientHeight ?? 0
  }

  createElement(tagName) {
    return new StubElement(tagName, this)
  }

  /**
   * SVG 元素必须用命名空间创建（`createElement('svg')` 在真实浏览器里不是 SVG）。
   * 替身不区分命名空间，只保证"用 createElementNS 创建的节点同样能挂/查/断言"。
   */
  createElementNS(_namespace, tagName) {
    return new StubElement(tagName, this)
  }

  createTextNode(text) {
    return new StubText(text, this)
  }
}

/** 新建一份替身文档；`options.clientHeight` 给所有元素一个视口高度替身。 */
export function createStubDocument(options = {}) {
  return new StubDocument(options)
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

/** 模拟点击一个元素。 */
export function click(element) {
  element.dispatch('click')
}

/**
 * 递归取 vnode 里的文本（纯函数测试用，不需要 DOM）。
 *
 * 用空格连接相邻节点：两个 `<dd>` 的数字如果粘在一起，断言 "300 mm600 mm"
 * 会掩盖"少了一个标签"的问题；空格把边界留出来。
 */
export function vnodeText(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node.text !== undefined) return String(node.text)
  return (node.children ?? []).map(vnodeText).join(' ')
}
