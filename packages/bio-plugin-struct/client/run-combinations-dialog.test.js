import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openCombinationPicker } from './run-combinations-dialog.js'

function createHarness(combinations) {
  const created = []
  const el = (tag, props = {}, children = []) => {
    const node = {
      tag,
      className: props.class ?? '',
      textContent: props.text ?? '',
      checked: props.checked === true,
      dataset: {},
      children: [],
      listeners: new Map(),
      addEventListener(type, handler) {
        const list = node.listeners.get(type) ?? []
        list.push(handler)
        node.listeners.set(type, list)
      },
      append(...items) {
        for (const item of items) node.children.push(item)
      },
      setAttribute(name, value) {
        if (name.startsWith('data-')) {
          const key = name
            .slice(5)
            .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())
          node.dataset[key] = String(value)
        }
      },
      dispatch(type) {
        for (const handler of node.listeners.get(type) ?? []) handler()
      },
    }
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('data-')) node.setAttribute(key, value)
    }
    node.append(...(Array.isArray(children) ? children : [children]))
    created.push(node)
    return node
  }

  const footerButtons = []
  let options = null
  let closed = false
  const dialog = {
    get footer() {
      return footer
    },
    close() {
      if (closed) return
      closed = true
      options?.onClose?.()
    },
  }
  const footer = {}
  const errors = []
  const errorBox = () => ({
    node: el('div'),
    show(message) {
      errors.push(message)
    },
    clear() {
      errors.length = 0
    },
  })
  const addButton = (_api, _footer, label, onClick, buttonOptions = {}) => {
    const button = {
      label,
      click() {
        try {
          return onClick?.()
        } catch (error) {
          buttonOptions.onError?.(error instanceof Error ? error.message : String(error))
          return undefined
        }
      },
    }
    footerButtons.push(button)
    return button
  }
  const done = openCombinationPicker({
    api: {},
    combinations,
    prefix: 'bio-steel',
    el,
    openDialog: (_api, dialogOptions) => {
      options = dialogOptions
      return dialog
    },
    addButton,
    useDialogError: () => {},
    errorBox,
  })
  const all = () => {
    const result = []
    const walk = (node) => {
      if (node === null || typeof node !== 'object') return
      result.push(node)
      for (const child of node.children ?? []) walk(child)
    }
    walk(options?.content)
    return result
  }
  const byRole = (role) => all().filter((node) => node.dataset.role === role)
  const byClass = (name) =>
    all().filter((node) => String(node.className).split(/\s+/).includes(name))
  const button = (label) => footerButtons.find((item) => item.label === label)
  return {
    done,
    byRole,
    byClass,
    checkboxOf: (name) =>
      all().find((node) => node.tag === 'input' && node.dataset.combination === name),
    button,
    errors,
    options,
    dialog,
    isClosed: () => closed,
  }
}

test('选择验算组合：默认全选，按文档顺序返回；全选/清空同步计数', async () => {
  const harness = createHarness(['恒载', '风载', '地震'])
  assert.deepEqual(
    ['恒载', '风载', '地震'].map((name) => harness.checkboxOf(name).checked),
    [true, true, true],
  )
  assert.match(harness.byRole('combination-count')[0].textContent, /3 \/ 3/)

  harness.byRole('combination-clear')[0].dispatch('click')
  assert.match(harness.byRole('combination-count')[0].textContent, /0 \/ 3/)
  harness.button('开始验算').click()
  assert.deepEqual(harness.errors, ['请至少选择一条组合。'])

  harness.byRole('combination-select-all')[0].dispatch('click')
  assert.match(harness.byRole('combination-count')[0].textContent, /3 \/ 3/)
  harness.button('开始验算').click()
  assert.deepEqual(await harness.done, ['恒载', '风载', '地震'])
  assert.equal(harness.isClosed(), true)
})

test('选择验算组合：只勾部分组合、取消/关闭返回 undefined；重复输入去重', async () => {
  const harness = createHarness(['C1', 'C2', 'C1'])
  assert.equal(harness.byRole('combination-count')[0].textContent, '已选 2 / 2 个组合')
  harness.checkboxOf('C1').checked = false
  harness.checkboxOf('C1').dispatch('change')
  harness.button('开始验算').click()
  assert.deepEqual(await harness.done, ['C2'])

  const cancelled = createHarness(['C1', 'C2'])
  cancelled.button('取消').click()
  assert.equal(await cancelled.done, undefined)

  const closed = createHarness(['C1', 'C2'])
  closed.dialog.close()
  assert.equal(await closed.done, undefined)
})
