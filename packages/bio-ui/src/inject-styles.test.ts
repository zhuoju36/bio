/**
 * 统一注入器的单测。
 *
 * 替身只实现注入器用到的 API（createElement/head/getElementById/appendChild/
 * remove），不实现 innerHTML/querySelector——注入器一旦悄悄用了替身没有的
 * API，测试会以 TypeError 失败，而不是等到浏览器里才发现。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { injectStylesOnce } from './inject-styles.ts'

interface StubContainer {
  readonly childNodes: StubStyleElement[]
  appendChild(node: StubStyleElement): void
}

class StubStyleElement {
  id = ''
  textContent = ''
  parentNode: StubContainer | null = null

  remove(): void {
    if (this.parentNode === null) return
    const index = this.parentNode.childNodes.indexOf(this)
    if (index >= 0) this.parentNode.childNodes.splice(index, 1)
    this.parentNode = null
  }
}

class StubParent implements StubContainer {
  readonly childNodes: StubStyleElement[] = []

  appendChild(node: StubStyleElement): void {
    node.parentNode = this
    this.childNodes.push(node)
  }
}

class StubDocument {
  head: StubParent | null = new StubParent()
  documentElement: StubParent | null = new StubParent()

  createElement(tagName: string): StubStyleElement {
    if (tagName !== 'style') throw new Error(`unexpected element: ${tagName}`)
    return new StubStyleElement()
  }

  getElementById(id: string): StubStyleElement | null {
    const roots = [this.head, this.documentElement]
    for (const root of roots) {
      if (root === null) continue
      for (const child of root.childNodes) if (child.id === id) return child
    }
    return null
  }
}

function createDocument(): { doc: StubDocument; asDocument: Document } {
  const doc = new StubDocument()
  return { doc, asDocument: doc as unknown as Document }
}

test('injectStylesOnce：首次插入 style 到 head，并返回卸载函数', () => {
  const { doc, asDocument } = createDocument()
  const dispose = injectStylesOnce('bio-test.one', '.x{color:red}', { doc: asDocument })
  assert.equal(typeof dispose, 'function')
  assert.equal(doc.head?.childNodes.length, 1)
  const style = doc.head?.childNodes[0]
  assert.equal(style?.id, 'bio-test.one')
  assert.equal(style?.textContent, '.x{color:red}')
})

test('injectStylesOnce：同 id 第二次调用不重复插入、不覆盖，只增加引用计数', () => {
  const { doc, asDocument } = createDocument()
  const first = injectStylesOnce('bio-test.one', '.x{color:red}', { doc: asDocument })
  const second = injectStylesOnce('bio-test.one', '.x{color:blue}', { doc: asDocument })
  assert.equal(typeof first, 'function')
  assert.equal(typeof second, 'function')
  assert.equal(doc.head?.childNodes.length, 1)
  assert.equal(doc.head?.childNodes[0]?.textContent, '.x{color:red}', '已有样式不能被覆盖')

  // 先销毁后注入者：样式还在（引用计数 1）。
  second?.()
  assert.equal(doc.head?.childNodes.length, 1)
  // 最后一个引用销毁才移除。
  first?.()
  assert.equal(doc.head?.childNodes.length, 0)
})

test('injectStylesOnce：dispose 移除自己插入的样式，重复调用安全', () => {
  const { doc, asDocument } = createDocument()
  const dispose = injectStylesOnce('bio-test.one', '.x{}', { doc: asDocument })
  assert.equal(doc.head?.childNodes.length, 1)
  dispose?.()
  assert.equal(doc.head?.childNodes.length, 0)
  dispose?.()
  assert.equal(doc.head?.childNodes.length, 0)
})

test('injectStylesOnce：已存在同 id 元素时返回 undefined 且不碰它', () => {
  const { doc, asDocument } = createDocument()
  const existing = doc.createElement('style')
  existing.id = 'bio-test.one'
  existing.textContent = '.y{}'
  doc.head?.appendChild(existing)
  const dispose = injectStylesOnce('bio-test.one', '.x{}', { doc: asDocument })
  assert.equal(dispose, undefined)
  assert.equal(doc.head?.childNodes.length, 1)
  assert.equal(existing.textContent, '.y{}')
})

test('injectStylesOnce：head 缺失时退到 documentElement；都没有则安全返回 undefined', () => {
  const withoutHead = new StubDocument()
  withoutHead.head = null
  const docA = withoutHead as unknown as Document
  assert.equal(typeof injectStylesOnce('bio-test.a', '.a{}', { doc: docA }), 'function')
  assert.equal(withoutHead.documentElement?.childNodes.length, 1)

  const bare = new StubDocument()
  bare.head = null
  bare.documentElement = null
  const docB = bare as unknown as Document
  assert.equal(injectStylesOnce('bio-test.b', '.b{}', { doc: docB }), undefined)
})

test('injectStylesOnce：没有 document 的 SSR 环境降级为 undefined，不抛异常', () => {
  const globalRecord = globalThis as { document?: Document }
  const original = globalRecord.document
  delete globalRecord.document
  try {
    assert.equal(injectStylesOnce('bio-test.ssr', '.s{}'), undefined)
  } finally {
    if (original !== undefined) globalRecord.document = original
  }
})

test('injectStylesOnce：非法 id/css 立刻抛 TypeError（编程错误不静默）', () => {
  const { asDocument } = createDocument()
  assert.throws(() => injectStylesOnce('', '.x{}', { doc: asDocument }), TypeError)
  assert.throws(() => injectStylesOnce('   ', '.x{}', { doc: asDocument }), TypeError)
  assert.throws(
    () => injectStylesOnce('bio-test.x', 1 as unknown as string, { doc: asDocument }),
    TypeError,
  )
})
