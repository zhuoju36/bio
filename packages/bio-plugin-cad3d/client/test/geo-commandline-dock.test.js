/**
 * 命令 dock 标签的纯逻辑（P235）：历史消息环形缓冲、消息呈现、徽标映射。
 *
 * DOM/键盘/拖拽由真机验收覆盖；这里只钉住"最近 100 条""AI 摘要前缀"
 * "运行中压过错误"这些容易回归的规则。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMAND_DOCK_MESSAGE_LIMIT,
  commandBadgeState,
  commandMessagePresentation,
  createCommandMessages,
} from '../geo-commandline-dock.js'

test('命令消息：空文本不入队，最近 100 条滚动保留', () => {
  const store = createCommandMessages()
  store.push('hint', '')
  store.push('hint', '   ')
  assert.equal(store.size, 0)
  for (let index = 0; index < COMMAND_DOCK_MESSAGE_LIMIT + 5; index += 1) {
    store.push('echo', `cmd-${index}`)
  }
  const entries = store.entries()
  assert.equal(entries.length, COMMAND_DOCK_MESSAGE_LIMIT)
  assert.equal(entries[0].text, 'cmd-5')
  assert.equal(entries.at(-1).text, 'cmd-104')
  assert.ok(entries.every((entry) => typeof entry.at === 'number'))
})

test('命令消息：clear 清空，entries 返回副本', () => {
  const store = createCommandMessages()
  store.push('result', '已执行')
  const copy = store.entries()
  copy.push({ kind: 'error', text: 'x' })
  assert.equal(store.size, 1)
  store.clear()
  assert.equal(store.size, 0)
})

test('徽标：运行中压过错误；错误在空闲时显示；否则 idle', () => {
  assert.deepEqual(commandBadgeState({ running: true, error: true }), {
    kind: 'running',
    text: '运行中',
  })
  assert.deepEqual(commandBadgeState({ running: false, error: true }), {
    kind: 'error',
    text: '错误',
  })
  assert.deepEqual(commandBadgeState({ running: false, error: false }), { kind: 'idle' })
})

test('消息呈现：回显/错误/提示/信息/结果各自前缀与样式类', () => {
  assert.deepEqual(commandMessagePresentation({ kind: 'echo' }), {
    className: 'is-echo',
    prefix: '> ',
  })
  assert.deepEqual(commandMessagePresentation({ kind: 'error' }), {
    className: 'is-error',
    prefix: '✕ ',
  })
  assert.deepEqual(commandMessagePresentation({ kind: 'hint' }), {
    className: 'is-hint',
    prefix: '· ',
  })
  assert.deepEqual(commandMessagePresentation({ kind: 'info' }), {
    className: 'is-info',
    prefix: '✦ ',
  })
  assert.deepEqual(commandMessagePresentation({ kind: 'result' }), {
    className: 'is-result',
    prefix: '',
  })
  assert.deepEqual(commandMessagePresentation(null), {
    className: 'is-result',
    prefix: '',
  })
})
