import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PLATFORM_MESSAGES } from './messages.ts'

/** 第一批平台外壳词条的完整清单（新增 key 时这里会失败，提醒同步检查机翻）。 */
const EXPECTED_KEYS = [
  'dialog.apply',
  'dialog.cancel',
  'dialog.ok',
  'file.export',
  'file.import',
  'file.open',
  'file.save',
  'file.saveAs',
  'panel.bottom',
  'panel.left',
  'panel.right',
  'ribbon.tab.analyze',
  'ribbon.tab.define',
  'ribbon.tab.file',
  'ribbon.tab.load',
  'ribbon.tab.model',
  'ribbon.tab.result',
  'ribbon.tab.tools',
  'ribbon.tab.view',
  'status.editOnly',
  'status.notSolved',
  'status.solved',
  'status.warnings',
]

test('messages：第一批平台外壳 key 清单（23 条）', () => {
  assert.deepEqual(Object.keys(PLATFORM_MESSAGES['zh-CN']).sort(), EXPECTED_KEYS)
})

test('messages：中英 key 集合完全一致（机翻不漏条）', () => {
  assert.deepEqual(
    Object.keys(PLATFORM_MESSAGES['en-US']).sort(),
    Object.keys(PLATFORM_MESSAGES['zh-CN']).sort(),
  )
})

test('messages：中文值都是纯中文（源文案不是机翻残留）', () => {
  for (const [key, message] of Object.entries(PLATFORM_MESSAGES['zh-CN'])) {
    assert.match(message, /^[\p{Script=Han}]+$/u, `${key} 的中文值不纯：${message}`)
  }
})

test('messages：英文值非空、含拉丁字母，且与中文不同（确实翻译过）', () => {
  for (const [key, message] of Object.entries(PLATFORM_MESSAGES['en-US'])) {
    // 断言安全：上一条测试钉住了两种语言的 key 集合完全一致；
    // 这里按 key 去取中文值，key 一定是合法 key（不一致时上一条会先失败）。
    const chinese = PLATFORM_MESSAGES['zh-CN'][key as keyof (typeof PLATFORM_MESSAGES)['zh-CN']]
    assert.notEqual(message, '', `${key} 的英文值为空`)
    assert.match(message, /[A-Za-z]/, `${key} 的英文值不含拉丁字母：${message}`)
    assert.notEqual(message, chinese, `${key} 的英文值照抄了中文：${message}`)
  }
})

test('messages：这批外壳文案不含占位符（都是固定标签）', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    for (const [key, message] of Object.entries(PLATFORM_MESSAGES[locale])) {
      assert.doesNotMatch(message, /[{}]/, `${locale} 的 ${key} 含花括号：${message}`)
    }
  }
})
