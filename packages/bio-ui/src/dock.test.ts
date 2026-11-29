/**
 * dock 纯状态测试（P235）：持久化解析、尺寸夹取、徽标文案、自动输入判定。
 *
 * DOM 部分由真机验收覆盖（拖拽/快捷键/两标签切换）；这里只钉住"坏存储不炸、
 * 越界值夹取、普通字符不抢输入/对话框"这些不依赖浏览器的契约。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DOCK_COLLAPSED_HEIGHT,
  DOCK_DEFAULT_HEIGHT,
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_HEIGHT,
  DOCK_STORAGE_KEY,
  DOCK_TAB_WIDTH_LIMITS,
  clampDockHeight,
  clampDockTabWidth,
  defaultDockState,
  dockBadgeText,
  isEditableTarget,
  isTypingChar,
  parseDockState,
} from './dock.ts'

test('默认 dock 状态：无激活标签、展开、无高度/宽度记录', () => {
  const state = defaultDockState()
  assert.equal(state.active, '')
  assert.equal(state.collapsed, false)
  assert.deepEqual(state.heights, {})
  assert.deepEqual(state.widths, {})
  assert.equal(DOCK_STORAGE_KEY, 'bio-ui.dock.v1')
  assert.ok(DOCK_MIN_HEIGHT > DOCK_COLLAPSED_HEIGHT)
})

test('高度夹取：低于下限抬到下限、高于视口 72% 压回上限、坏值用默认', () => {
  assert.equal(clampDockHeight(10, 900), DOCK_MIN_HEIGHT)
  assert.equal(clampDockHeight(1000, 900), Math.round(900 * 0.72))
  assert.equal(clampDockHeight(Number.NaN, 900), DOCK_DEFAULT_HEIGHT)
  assert.equal(clampDockHeight('240', 900), DOCK_DEFAULT_HEIGHT)
  assert.equal(clampDockHeight(240.4, 900), 240)
})

test('标签宽度夹取：越界压回 160–460，坏值用默认', () => {
  assert.equal(clampDockTabWidth(10), DOCK_TAB_WIDTH_LIMITS.min)
  assert.equal(clampDockTabWidth(9999), DOCK_TAB_WIDTH_LIMITS.max)
  assert.equal(clampDockTabWidth(undefined), DOCK_DEFAULT_WIDTH)
  assert.equal(clampDockTabWidth(220.6), 221)
})

test('解析持久化：恢复 active/collapsed/每标签高宽', () => {
  const state = parseDockState(
    JSON.stringify({
      active: 'ai',
      collapsed: true,
      heights: { command: 300, ai: 420 },
      widths: { command: 200, ai: 340 },
    }),
    () => {},
    900,
  )
  assert.equal(state.active, 'ai')
  assert.equal(state.collapsed, true)
  assert.equal(state.heights['command'], 300)
  assert.equal(state.heights['ai'], 420)
  assert.equal(state.widths['command'], 200)
  assert.equal(state.widths['ai'], 340)
})

test('解析持久化：坏 JSON/坏项逐条忽略而不是让整条布局失效', () => {
  const warnings: string[] = []
  const broken = parseDockState('{not json', (message) => warnings.push(message))
  assert.equal(broken.active, '')
  assert.equal(warnings.length, 1)

  const partial = parseDockState(
    JSON.stringify({
      active: 'command',
      collapsed: 'yes',
      heights: { command: 320, ai: 'tall', '': 200 },
      widths: { command: -1, ai: 400 },
    }),
    (message) => warnings.push(message),
    900,
  )
  assert.equal(partial.collapsed, false)
  assert.equal(partial.heights['command'], 320)
  assert.equal(partial.heights['ai'], undefined)
  assert.equal(partial.widths['command'], DOCK_TAB_WIDTH_LIMITS.min)
  assert.equal(partial.widths['ai'], 400)
  assert.ok(warnings.length >= 2)
})

test('徽标文案：运行中/待确认/未读/错误/空闲', () => {
  assert.equal(dockBadgeText('running'), '运行中')
  assert.equal(dockBadgeText('waiting'), '待确认')
  assert.equal(dockBadgeText('unread'), '未读')
  assert.equal(dockBadgeText('error'), '错误')
  assert.equal(dockBadgeText('idle'), '')
})

test('自动输入判定：单字符/中文算输入，空格/功能键/修饰键不算', () => {
  assert.equal(isTypingChar('l'), true)
  assert.equal(isTypingChar('中'), true)
  assert.equal(isTypingChar(' '), false)
  assert.equal(isTypingChar('F2'), false)
  assert.equal(isTypingChar('Enter'), false)
})

test('输入控件/可编辑区不抢普通字符', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true)
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true)
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV' }), false)
  assert.equal(isEditableTarget(null), false)
})
