import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { hasVisibleModal, VISIBLE_MODAL_SELECTOR } from './visible-modal.js'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

function stylesOf(display = 'block', visibility = 'visible') {
  return { display, visibility }
}

function node({ hidden = false, style = stylesOf(), rects = [{ width: 10, height: 10 }] } = {}) {
  return {
    hidden,
    getClientRects: () => rects,
    getBoundingClientRect: () => rects[0] ?? { width: 0, height: 0 },
    _style: style,
  }
}

function fakeDocument(nodes, view = {}) {
  return {
    querySelectorAll(selector) {
      assert.equal(selector, VISIBLE_MODAL_SELECTOR)
      return nodes
    },
    defaultView: {
      getComputedStyle: (element) => element._style ?? stylesOf(),
      ...view,
    },
  }
}

test('隐藏的设置对话框（display:none / 零布局盒）不算模态', () => {
  const doc = fakeDocument([node({ style: stylesOf('none'), rects: [] })])
  assert.equal(hasVisibleModal(doc), false)
})

test('按钮等真正可见的 aria-modal 对话框算模态', () => {
  const doc = fakeDocument([node()])
  assert.equal(hasVisibleModal(doc), true)
})

test('hidden / visibility:hidden / 无布局盒都不算模态', () => {
  assert.equal(hasVisibleModal(fakeDocument([node({ hidden: true })])), false)
  assert.equal(
    hasVisibleModal(fakeDocument([node({ style: stylesOf('block', 'hidden') })])),
    false,
  )
  assert.equal(hasVisibleModal(fakeDocument([node({ rects: [] })])), false)
})

test('遮罩节点可见时算模态；没有节点/文档时不算', () => {
  assert.equal(hasVisibleModal(fakeDocument([node()])), true)
  assert.equal(hasVisibleModal(fakeDocument([])), false)
  assert.equal(hasVisibleModal(null), false)
  assert.equal(hasVisibleModal({}), false)
})

test('viewport.js：键盘监听使用可见模态判断，而不是只查 DOM 存在', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  assert.match(source, /import \{ hasVisibleModal \} from '\.\/visible-modal\.js'/)
  assert.match(source, /if \(typeof document !== 'undefined' && hasVisibleModal\(document\)\)/)
  assert.doesNotMatch(
    source,
    /document\.querySelector\?\.\('\[role="dialog"\]\[aria-modal="true"\], \.bio-dialog-backdrop/,
    '旧的全 DOM 查询会把隐藏的设置面板当成模态，不能保留',
  )
})
