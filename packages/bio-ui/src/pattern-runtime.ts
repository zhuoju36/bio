/**
 * 模式组件（Tree / Table / CommandDock / PropertyInspector）共用的 DOM 小工具。
 *
 * 为什么单独一个文件而不是各写一份：这四个组件都要"解析文档 + 幂等注入样式 +
 * 维护 className + 局部重绘"，照 `primitives.ts` 复制四遍的话，`bio-ui-*`
 * 类名过滤、`exactOptionalPropertyTypes` 下的更新语义、样式引用计数会各偏一点。
 *
 * 与 `primitives.ts` 的关系：那边是**单片件**（按钮/输入框），这边是**组合件**
 * （树/表格/命令坞/属性检查器），两者共用前者的 DOM 契约但不共用实现——
 * `primitives.ts` 的 helper 是私有的，公开它会把"原语内部"变成公共 API。
 *
 * 三条约束与 `primitives-styles.ts` 相同：
 *
 *  1. 颜色/间距/字号只来自 `var(--bio-*)`；
 *  2. 类名只用 `bio-ui-*`，调用方 `className` 里的 `bio-ui-*` 会被过滤
 *     （否则 `update({ className: '' })` 会把结构类删掉）；
 *  3. `update(partial)` 不重建根节点。
 */
import { injectStylesOnce } from './inject-styles.ts'
import type { StylesDisposer } from './inject-styles.ts'

/** 模式组件共用的宿主选项。 */
export interface PatternOptions {
  /** 元素所属文档；缺省用全局 `document`。测试传替身文档。 */
  readonly doc?: Document
}

/** 解析文档并注入本组件的样式；没有 DOM 时抛可操作的错误。 */
export interface PatternRuntime {
  readonly doc: Document
  readonly disposeStyles: StylesDisposer | undefined
}

export function createPatternRuntime(
  options: PatternOptions | undefined,
  styleId: string,
  css: string,
): PatternRuntime {
  const doc = resolveDocument(options)
  return {
    doc,
    disposeStyles: injectStylesOnce(styleId, css, { doc }),
  }
}

/**
 * 解析目标文档。
 *
 * 不从模块顶层读 `document`：SSR / Node 里它不存在，组件必须能"被 import
 * 而不崩"。没有文档时抛错而不是半装配——静默返回一个假节点会让调用方
 * 在更远的地方才看到"界面没出来"。
 */
export function resolveDocument(options: PatternOptions | undefined): Document {
  if (options?.doc !== undefined) return options.doc
  const doc = (globalThis as { document?: Document }).document
  if (doc !== undefined) return doc
  throw new Error(
    'bio-ui 模式组件需要 Document：浏览器里直接调用；Node/测试请传第二个参数 { doc }',
  )
}

/** 建一个带类名/文本的元素。 */
export function makeElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag)
  if (className !== '') element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

/** 清空全部子节点（不重建容器本身）。 */
export function clearChildren(node: HTMLElement): void {
  for (const child of [...node.childNodes]) child.remove()
}

/** 只取元素子节点（替身文档没有 `children`，所以手写过滤）。 */
export function childElements(node: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = []
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 1) result.push(child as unknown as HTMLElement)
  }
  return result
}

function splitClasses(value: string): string[] {
  return value.split(/\s+/).filter((token) => token !== '')
}

/** 调用方自己的类名（过滤 `bio-ui-*`，结构类只能由组件自己加）。 */
function extraClassTokens(value: string): string[] {
  return splitClasses(value).filter((token) => !token.startsWith('bio-ui-'))
}

export function addExtraClasses(element: HTMLElement, value: string): void {
  const tokens = extraClassTokens(value)
  if (tokens.length > 0) element.classList.add(...tokens)
}

/** 同步调用方自定义类名：只移除上一次 `className` 贡献的 token。 */
export function setExtraClasses(element: HTMLElement, previous: string, next: string): string {
  if (previous === next) return next
  const current = new Set(splitClasses(element.className))
  for (const token of extraClassTokens(previous)) {
    if (!current.has(token)) continue
    element.classList.remove(token)
  }
  addExtraClasses(element, next)
  return next
}

/** 切换 `--variant` 类（previous === next 时不动 DOM）。 */
export function swapModifier(
  element: HTMLElement,
  previous: string,
  next: string,
  className: (value: string) => string,
): void {
  if (previous === next) return
  element.classList.remove(className(previous))
  element.classList.add(className(next))
}

/** 文档内稳定的自增 id（无障碍关联需要唯一 id）。 */
let idSequence = 0

export function nextId(prefix: string): string {
  idSequence += 1
  return `${prefix}-${idSequence}`
}

/** 设置/移除可选属性；`null`/`undefined`/空串都按"移除"处理。 */
export function setOptionalAttribute(
  element: HTMLElement,
  name: string,
  value: string | null | undefined,
): void {
  if (value === null || value === undefined || value === '') {
    element.removeAttribute(name)
    return
  }
  element.setAttribute(name, value)
}

/** 只在值变化时设置 `textContent`（避免替身里无谓地重建文本节点）。 */
export function setText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value
}

/** 当字符串非空时返回，否则 `undefined`——给 `exactOptionalPropertyTypes` 用。 */
export function optional(value: string | null | undefined): string | undefined {
  return value === null || value === undefined || value === '' ? undefined : value
}
