/**
 * 测试用**最小 DOM 替身**（不属于运行时代码，只从 `./testing` 导出）。
 *
 * 内核的 `colorbar.ts` / `overlay.ts` 只碰很少的 DOM API：建元素、写
 * `textContent` / `style` / `dataset`、`append` / `replaceChildren` / `remove`。
 * 这里实现同一小撮 API，让 Node 单测能在**没有 jsdom** 的情况下断言
 * "色条结构 / 定位写入 / toast 时序 / 菜单槽生命周期"。
 *
 * 刻意不实现布局与 CSS 计算：真实像素由浏览器验收覆盖，替身只回答
 * "代码有没有把该写的字段写到该写的元素上"。模块若用了这里没实现的 API，
 * 测试会以 TypeError 失败，而不是等到真机才发现。
 */

/**
 * 记录属性写入的 style 替身。
 *
 * `cssText = '…'` 会把声明拆成单个属性（模块先写基础排版、再逐项写坐标，
 * 测试两种写法都读得到）；单个属性也可以直接赋值（`style.left = …`）。
 */
export class FakeStyle {
  /** 任意 CSS 属性都允许直接赋值（模块用 `style.left = …` 写坐标）。 */
  [property: string]: unknown
  #cssText = ''

  get cssText(): string {
    return this.#cssText
  }

  set cssText(value: string) {
    this.#cssText = value
    for (const declaration of value.split(';')) {
      const colon = declaration.indexOf(':')
      if (colon < 0) continue
      const name = declaration.slice(0, colon).trim()
      const propertyValue = declaration.slice(colon + 1).trim()
      if (name !== '') this[name] = propertyValue
    }
  }

  setProperty(name: string, value: string): void {
    this[name] = value
  }

  getPropertyValue(name: string): string {
    const value = this[name]
    return typeof value === 'string' ? value : ''
  }

  removeProperty(name: string): void {
    delete this[name]
  }
}

/** 读替身 style 的字符串属性（测试里 `style.left` 的类型是 unknown）。 */
export function fakeStyleValue(element: FakeElement, property: string): string {
  const value = element.style[property]
  return typeof value === 'string' ? value : ''
}

/** 最小元素：父子关系 + style/dataset/textContent + className/attributes。 */
export class FakeElement {
  readonly tagName: string
  readonly style = new FakeStyle()
  readonly dataset: Record<string, string> = {}
  readonly children: FakeElement[] = []
  readonly attributes: Record<string, string> = {}
  parentElement: FakeElement | null = null
  className = ''
  id = ''
  textContent = ''
  /** `title`：toast 截断后把完整文本挂在悬停提示上（DOM 语义同浏览器）。 */
  title = ''
  /** 浏览器读它会强制布局；替身固定 0，模块只用于推动过渡。 */
  offsetWidth = 0

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  appendChild<T extends FakeElement>(child: T): T {
    child.parentElement = this
    this.children.push(child)
    return child
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node)
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null
    this.children.length = 0
    this.append(...nodes)
  }

  remove(): void {
    const parent = this.parentElement
    if (parent !== null) {
      const index = parent.children.indexOf(this)
      if (index >= 0) parent.children.splice(index, 1)
    }
    this.parentElement = null
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
    if (name === 'class') this.className = value
    if (name === 'id') this.id = value
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())
      this.dataset[key] = value
    }
  }

  getAttribute(name: string): string | null {
    const value = this.attributes[name]
    if (value !== undefined) return value
    if (name === 'class') return this.className === '' ? null : this.className
    if (name === 'id') return this.id === '' ? null : this.id
    return null
  }

  /** 递归判断后代（菜单"点外面关闭"的判定用）。 */
  contains(node: unknown): boolean {
    if (node === this) return true
    for (const child of this.children) {
      if (child.contains(node)) return true
    }
    return false
  }

  getBoundingClientRect(): {
    readonly left: number
    readonly top: number
    readonly right: number
    readonly bottom: number
    readonly width: number
    readonly height: number
  } {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }
}

/** 最小 document：只实现 `createElement` 与 `body`。 */
export class FakeDocument {
  readonly body = new FakeElement('body')
  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName)
  }
}

/** 建一个替身 document（每个测试一份，互不污染）。 */
export function createFakeDocument(): FakeDocument {
  return new FakeDocument()
}
