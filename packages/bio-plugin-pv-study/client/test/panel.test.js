import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale } from '../i18n.js'
import plugin from '../index.js'

function createFakeDom() {
  const doc = {
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        textContent: '',
        children: [],
        ownerDocument: null,
        append(...items) {
          for (const item of items) this.children.push(item)
        },
        replaceChildren(...items) {
          this.children = [...items]
        },
      }
      node.ownerDocument = doc
      return node
    },
  }
  const container = doc.createElement('div')
  return { doc, container }
}

function collectRowValues(container) {
  const values = []
  function walk(node) {
    if (node.className === 'bio-pv-summary-row') {
      values.push(node.children[1]?.textContent)
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(container)
  return values
}

test('B3-M24：snapshot / summary 为空或服务注销时重置全部 5 行摘要为 "—"', () => {
  let registeredPanel = null
  let serviceListener = null
  let snapshotListener = null
  let innerUnsubscribed = 0

  const api = {
    registerPanel(panel) {
      registeredPanel = panel
      return () => {}
    },
    services: {
      subscribe(_id, listener) {
        serviceListener = listener
        return () => {}
      },
    },
  }

  const dispose = plugin.apply(api)
  assert.notEqual(registeredPanel, null)

  const { container } = createFakeDom()
  const unmount = registeredPanel.mount(container)

  const mockService = {
    subscribe(listener) {
      snapshotListener = listener
      listener({
        derived: {
          summary: {
            roofCount: 2,
            arrayCount: 3,
            moduleCount: 24,
            dcCapacityKWp: 13.2,
            moduleAreaM2: 61.99,
          },
        },
      })
      return () => {
        innerUnsubscribed += 1
      }
    },
  }

  serviceListener(mockService)
  const populated = collectRowValues(container)
  assert.equal(populated.length, 5)
  assert.equal(populated[0], '2')
  assert.equal(populated[1], '3')
  assert.equal(populated[2], '24')
  assert.match(populated[3], /^13\.20 /u)
  assert.match(populated[4], /^61\.99 /u)

  // snapshot 置为 null -> 5 行全部重置为 '—'。
  snapshotListener(null)
  assert.deepEqual(collectRowValues(container), ['—', '—', '—', '—', '—'])

  // 恢复数据后再将 summary 置为 null -> 5 行全部重置为 '—'。
  snapshotListener({
    derived: {
      summary: {
        roofCount: 1,
        arrayCount: 1,
        moduleCount: 6,
        dcCapacityKWp: 3.3,
        moduleAreaM2: 15.5,
      },
    },
  })
  assert.equal(collectRowValues(container)[2], '6')
  snapshotListener({ derived: { summary: null } })
  assert.deepEqual(collectRowValues(container), ['—', '—', '—', '—', '—'])

  // 恢复数据后服务注销（传入 null）-> 取消旧订阅且 5 行全部重置为 '—'。
  snapshotListener({
    derived: {
      summary: {
        roofCount: 1,
        arrayCount: 2,
        moduleCount: 12,
        dcCapacityKWp: 6.6,
        moduleAreaM2: 31.0,
      },
    },
  })
  assert.equal(collectRowValues(container)[2], '12')
  serviceListener(null)
  assert.equal(innerUnsubscribed, 1)
  assert.deepEqual(collectRowValues(container), ['—', '—', '—', '—', '—'])

  unmount()
  dispose()
})

test('B3-L9：切换语言实时更新方案摘要面板文案，卸载后取消订阅', () => {
  const previous = getLocale()
  let registeredPanel = null
  let serviceListener = null

  const api = {
    registerPanel(panel) {
      registeredPanel = panel
      return () => {}
    },
    services: {
      subscribe(_id, listener) {
        serviceListener = listener
        return () => {}
      },
    },
  }

  const dispose = plugin.apply(api)
  const { container } = createFakeDom()
  function findOne(node, predicate) {
    if (predicate(node)) return node
    for (const child of node.children ?? []) {
      const hit = findOne(child, predicate)
      if (hit !== null) return hit
    }
    return null
  }
  function collectRowLabels(node, out = []) {
    if (node.className === 'bio-pv-summary-row') out.push(node.children[0]?.textContent)
    for (const child of node.children ?? []) collectRowLabels(child, out)
    return out
  }

  try {
    setLocale('zh-CN')
    const unmount = registeredPanel.mount(container)
    const heading = findOne(container, (n) => n.className === 'bio-pv-summary-heading')
    const message = findOne(container, (n) => n.dataset?.role === 'pv-study-message')

    assert.equal(registeredPanel.title, '方案摘要')
    assert.equal(heading.textContent, '光伏方案摘要')
    assert.deepEqual(collectRowLabels(container), ['屋面数', '阵列块', '组件数', '直流容量', '组件面积'])
    assert.equal(message.textContent, '等待有效光伏项目载入…')

    setLocale('en-US')
    assert.equal(registeredPanel.title, 'Scheme summary')
    assert.equal(heading.textContent, 'PV scheme summary')
    assert.deepEqual(collectRowLabels(container), ['Roofs', 'Array blocks', 'Modules', 'DC capacity', 'Module area'])
    assert.equal(message.textContent, 'Waiting for a valid PV project…')

    // 服务缺失状态也会随语言切换更新
    serviceListener(null)
    assert.match(message.textContent, /PV project service is not ready/u)
    setLocale('zh-CN')
    assert.match(message.textContent, /光伏项目服务未就绪/u)

    unmount()
    setLocale('en-US')
    assert.equal(heading.textContent, '光伏方案摘要', '卸载后不应再响应语言变更')
  } finally {
    setLocale(previous)
    dispose()
  }
})
