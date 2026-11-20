/**
 * 右键菜单：条目逻辑（纯函数）+ DOM 渲染/关闭。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDS } from '../client/commands.js'
import { contextMenuItems, createContextMenu } from '../client/context-menu.js'

/** 极简 DOM 桩：够渲染菜单、派发事件、判 contains。 */
function makeElement(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    style: {},
    children: [],
    textContent: '',
    parent: null,
    listeners: new Map(),
    append(...nodes) {
      for (const node of nodes) {
        node.parent = this
        this.children.push(node)
      }
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) ?? []
      this.listeners.set(type, list.filter((item) => item !== fn))
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) ?? []) fn(event)
    },
    contains(node) {
      let current = node
      while (current !== null && current !== undefined) {
        if (current === this) return true
        current = current.parent
      }
      return false
    },
    remove() {
      if (this.parent !== null) {
        this.parent.children = this.parent.children.filter((child) => child !== this)
        this.parent = null
      }
    },
  }
}

function makeDocument() {
  const listeners = new Map()
  const body = makeElement('body')
  const doc = {
    body,
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn))
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event)
    },
  }
  return doc
}

test('右键菜单：命令进行中给 结束/取消', () => {
  const items = contextMenuItems({ sessionActive: true, hasSelection: false, lastCommand: null })
  assert.deepEqual(items.map((item) => item.id), ['finish', 'cancel'])
})

test('右键菜单：有选中时给变换与删除', () => {
  const items = contextMenuItems({
    sessionActive: false,
    hasSelection: true,
    lastCommand: 'tool:line',
    lastCommandLabel: '线段',
  })
  const ids = items.filter((item) => item.id !== undefined).map((item) => item.id)
  assert.ok(ids.includes('move') && ids.includes('copy') && ids.includes('delete'))
  assert.ok(ids.includes('array') && ids.includes('arrayPolar'))
  const repeat = items.find((item) => item.id === 'repeat')
  assert.equal(repeat.command, 'tool:line')
  assert.match(repeat.label, /线段/)
})

test('右键菜单：空闲时给 全选/缩放/导出', () => {
  const items = contextMenuItems({
    sessionActive: false,
    hasSelection: false,
    lastCommand: null,
  })
  const ids = items.filter((item) => item.id !== undefined).map((item) => item.id)
  assert.deepEqual(ids, ['selectAll', 'fit', 'export'])
})

test('右键菜单：每个 command 都是注册表里的真实命令', () => {
  for (const state of [
    { sessionActive: false, hasSelection: true, lastCommand: 'tool:line' },
    { sessionActive: false, hasSelection: false, lastCommand: 'cmd:fit' },
    { sessionActive: true, hasSelection: true, lastCommand: 'tool:move' },
  ]) {
    for (const item of contextMenuItems(state)) {
      if (item.command === undefined) continue
      assert.ok(COMMANDS[item.command] !== undefined, `未知命令 ${item.command}`)
    }
  }
})

test('右键菜单：DOM 渲染、点击回调、点外面关闭', () => {
  const doc = makeDocument()
  const menu = createContextMenu({ document: doc })
  assert.equal(doc.body.children.length, 1, '菜单挂在 body 上')

  const picked = []
  menu.open(10, 20, contextMenuItems({ sessionActive: false, hasSelection: true, lastCommand: null }), (item) =>
    picked.push(item.id),
  )
  assert.equal(menu.element.style.display, 'block')
  assert.ok(menu.element.children.length > 3)
  assert.equal(menu.element.children[0].textContent, '移动')

  // 点菜单项：触发回调并关闭
  menu.element.children[0].dispatch('click', {})
  assert.deepEqual(picked, ['move'])
  assert.equal(menu.element.style.display, 'none')

  // 重新打开，点外面关闭，且不触发回调
  menu.open(10, 20, contextMenuItems({ sessionActive: false, hasSelection: false, lastCommand: null }), (item) =>
    picked.push(item.id),
  )
  menu.close()
  doc.dispatch('pointerdown', { target: makeElement('canvas') })
  assert.equal(menu.element.style.display, 'none')
  assert.deepEqual(picked, ['move'])

  menu.dispose()
  assert.equal(doc.body.children.length, 0)
})
