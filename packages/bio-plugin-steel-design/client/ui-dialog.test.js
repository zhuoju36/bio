/**
 * 对话框壳的运行时契约（轻量 DOM 替身）。
 *
 * 钉住平台路径的三件事：
 *  1. 默认非模态（只有显式 modal:true 才把 modal 传给平台）；
 *  2. 稳定 id 重复打开时只聚焦已有窗口，不调用平台重建、不把新页脚按钮
 *     追加进已有窗口（共享 picker 这类调用方仍会在 openDialog 之后 addButton）；
 *  3. 重复打开那一次调用自带的 onClose 会立即执行，让它自己的监听/订阅释放，
 *     不会留下关不掉的副作用；关闭真实窗口后注册表清空，可以再次打开。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addButton, focusOpenDialog, isDialogOpen, openDialog } from './ui.js'
import { openSteelResultsDialog } from './panel.js'

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.children = []
    this.attributes = {}
    this.listeners = new Map()
    this.parentNode = null
    this.className = ''
    this.hidden = false
    this.disabled = false
    this.textContent = ''
    this.classList = {
      add: (...names) => {
        this.className = [this.className, ...names].filter(Boolean).join(' ')
      },
    }
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue
      node.parentNode = this
      this.children.push(node)
    }
  }

  appendChild(node) {
    if (node === null || node === undefined) return node
    if (typeof node.remove === 'function') node.remove()
    node.parentNode = this
    this.children.push(node)
    return node
  }

  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null
    this.children = []
    this.append(...nodes)
  }

  querySelectorAll() {
    return []
  }

  contains(target) {
    let cursor = target
    while (cursor !== null && cursor !== undefined) {
      if (cursor === this) return true
      cursor = cursor.parentNode
    }
    return false
  }

  remove() {
    if (this.parentNode === null) return
    const index = this.parentNode.children.indexOf(this)
    if (index >= 0) this.parentNode.children.splice(index, 1)
    this.parentNode = null
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((candidate) => candidate !== listener),
    )
  }

  focus() {
    this.ownerDocument.activeElement = this
  }
}

class FakeDocument {
  constructor() {
    this.head = new FakeElement('head', this)
    this.body = new FakeElement('body', this)
    this.activeElement = null
    this.listeners = new Map()
  }

  createElement(tagName) {
    return new FakeElement(tagName, this)
  }

  createTextNode(text) {
    return { textContent: String(text), parentNode: null }
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((candidate) => candidate !== listener),
    )
  }

  dispatchKeydown(key) {
    let stoppedImmediate = false
    const event = {
      key,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {
        stoppedImmediate = true
      },
    }
    for (const listener of [...(this.listeners.get('keydown') ?? [])]) {
      if (stoppedImmediate) break
      listener(event)
    }
  }
}

/** 平台壳替身：同 id 已存在时像 bio-ui 一样返回已有句柄。 */
function fakePlatform() {
  const doc = new FakeDocument()
  const shells = []
  const open = new Map()
  const api = {
    injectStylesOnce() {},
    openDialogShell(options) {
      shells.push(options)
      const existing = open.get(options.id)
      if (existing !== undefined) {
        existing.root.focus()
        return existing
      }
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('footer')
      root.append(body, footer)
      const handle = {
        root,
        body,
        footer,
        close() {
          if (!open.has(options.id)) return
          open.delete(options.id)
          root.remove()
          options.onClose?.()
        },
        setError() {},
      }
      open.set(options.id, handle)
      if (options.content !== undefined) body.append(options.content)
      return handle
    },
    ui: {},
  }
  return { api, doc, shells, open }
}

test('平台路径：默认非模态，只有显式 modal:true 才模态', () => {
  const { api, doc, shells } = fakePlatform()
  globalThis.document = doc
  const normal = openDialog(api, { id: 'test.normal', title: '普通', content: doc.createElement('div') })
  assert.equal(shells.at(-1).modal, false, '默认不传 modal:true')
  const modal = openDialog(api, { id: 'test.modal', title: '进度', content: doc.createElement('div'), modal: true })
  assert.equal(shells.at(-1).modal, true, '显式 modal:true 才模态')
  normal.close()
  modal.close()
})

test('稳定 id 重复打开：只聚焦已有窗口，不重建、不重复追加页脚、不泄漏 onClose', () => {
  const { api, doc, shells } = fakePlatform()
  globalThis.document = doc
  const firstContent = doc.createElement('div')
  const first = openDialog(api, { id: 'test.results', title: '结果', content: firstContent })
  addButton(api, first.footer, '关闭', () => {})
  const footerCount = first.footer.children.length
  const shellCalls = shells.length

  let released = 0
  const secondContent = doc.createElement('div')
  const second = openDialog(api, {
    id: 'test.results',
    title: '结果',
    content: secondContent,
    onClose: () => {
      released += 1
    },
  })
  // 重复打开时：平台只被再调用一次用于"提到最上层+聚焦"，没有传新 content。
  assert.equal(shells.length, shellCalls + 1)
  assert.equal(shells.at(-1).content, undefined)
  // 用户正在编辑的已有窗口保持原样。
  assert.equal(secondContent.parentNode, null, '新 content 不挂进已有窗口')
  assert.equal(first.root.children.find((child) => child.tagName === 'DIV'), first.body)
  assert.equal(second.isNew, false)
  assert.equal(second.duplicate, true)
  assert.notEqual(second.root, first.root, '重复打开返回影子句柄，不指向已有窗口')
  assert.equal(released, 1, '重复打开那次调用的 onClose 立即执行，释放它自己的资源')
  // 共享 picker 这类调用方仍会往返回的 footer 追加按钮：不应落到已有窗口上。
  addButton(api, second.footer, '保存', () => {})
  assert.equal(first.footer.children.length, footerCount, '已有窗口的页脚不重复追加')

  assert.equal(focusOpenDialog('test.results'), first, '预检/聚焦返回已有句柄')
  first.close()
  assert.equal(focusOpenDialog('test.results'), undefined, '关闭后注册表清空')
  // 关闭后可重新真正打开。
  const third = openDialog(api, { id: 'test.results', title: '结果', content: doc.createElement('div') })
  assert.equal(third.isNew, true)
  third.close()
})

test('回退壳：focusOpenDialog 把已有对话框移到栈顶，Esc 只关被聚焦的顶层窗口', () => {
  const doc = new FakeDocument()
  const originalDocument = globalThis.document
  const originalHTMLElement = globalThis.HTMLElement
  globalThis.document = doc
  globalThis.HTMLElement = FakeElement
  const fallbackApi = { injectStylesOnce() {}, ui: {} }
  try {
    const dialogA = openDialog(fallbackApi, { id: 'fallback.a', title: '窗口 A', content: doc.createElement('div') })
    const dialogB = openDialog(fallbackApi, { id: 'fallback.b', title: '窗口 B', content: doc.createElement('div') })
    assert.equal(isDialogOpen('fallback.a'), true)
    assert.equal(isDialogOpen('fallback.b'), true)

    // 把先打开的 A 提到最上层：下一次 Esc 必须关 A，保留 B。
    assert.equal(focusOpenDialog('fallback.a'), dialogA)
    doc.dispatchKeydown('Escape')
    assert.equal(isDialogOpen('fallback.a'), false, '被聚焦提到顶层的 A 应先被 Esc 关闭')
    assert.equal(isDialogOpen('fallback.b'), true, '底层的 B 在第一次 Esc 后必须保持打开')

    // 第二次 Esc 关闭剩下的 B。
    doc.dispatchKeydown('Escape')
    assert.equal(isDialogOpen('fallback.b'), false)
    dialogA.close()
    dialogB.close()
  } finally {
    globalThis.document = originalDocument
    globalThis.HTMLElement = originalHTMLElement
  }
})

test('openSteelResultsDialog：窗口已打开时传入 tab 必须切换活动页签', () => {
  const { api, doc } = fakePlatform()
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window
  const originalFetch = globalThis.fetch
  globalThis.document = doc
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true
    },
  }
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, query: null }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  const activeTabIndex = (dialog) => {
    const panelRoot = dialog.body.children[0]
    const tabsBar = panelRoot.children.find((child) => String(child.className).includes('bio-tab-bar'))
    return tabsBar.children.findIndex((button) => String(button.className).includes('is-active'))
  }
  try {
    const first = openSteelResultsDialog(api, { tab: 'governing' })
    assert.equal(activeTabIndex(first), 0, '初始应处于 governing 页签')

    const second = openSteelResultsDialog(api, { tab: 'export' })
    assert.equal(second, first, '重复打开应聚焦并返回已有窗口句柄')
    assert.equal(activeTabIndex(first), 4, '已有结果窗口收到 tab=export 后必须切到导出页签')

    const third = openSteelResultsDialog(api)
    assert.equal(third, first)
    assert.equal(activeTabIndex(first), 4, '不传 tab 时保持当前页签不变')

    first.close()
  } finally {
    globalThis.document = originalDocument
    globalThis.window = originalWindow
    globalThis.fetch = originalFetch
  }
})
