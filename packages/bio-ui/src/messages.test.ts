/**
 * bio-ui 词条表（`bio-ui/src/messages.ts`）的中英文一致性测试。
 *
 * 诊断、tooltip 与空态文案都会直接显示在界面或 AI 面板里，所以"缺英文回退
 * 中文"不再是可接受的状态：用户要求界面没有英文的文案统一补上。这里钉住
 * 四件事：key 集合一致、两种语言都非空、占位符完全一致（含出现次数）、
 * en-US 确实是英文翻译（不是照抄中文，也没有残留汉字）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bioUiMessages } from './messages.ts'

// 用 Map 而不是对象下标：strict/noUncheckedIndexedAccess 下按 key 取值的类型是
// `string | undefined`，Map 的 get 语义正好对应"缺 key 就报错"的断言。
const zh = new Map(Object.entries(bioUiMessages['zh-CN']))
const en = new Map(Object.entries(bioUiMessages['en-US']))

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1] ?? '').sort()
}

test('bioUiMessages：zh-CN 与 en-US 的 key 集合一致', () => {
  assert.deepEqual([...en.keys()].sort(), [...zh.keys()].sort())
})

test('bioUiMessages：两种语言的每条词条都非空', () => {
  for (const [locale, messages] of [
    ['zh-CN', zh],
    ['en-US', en],
  ] as const) {
    for (const [key, message] of messages) {
      assert.ok(message.trim().length > 0, `${locale} 的 ${key} 为空`)
    }
  }
})

test('bioUiMessages：中英占位符一致（含出现次数）', () => {
  for (const [key, zhMessage] of zh) {
    const enMessage = en.get(key)
    assert.ok(enMessage !== undefined, `en-US 缺少 ${key}`)
    assert.deepEqual(placeholders(enMessage), placeholders(zhMessage), `${key} 的中英占位符不一致`)
  }
})

test('bioUiMessages：en-US 是正式英文（不照抄中文、不留汉字、含拉丁字母）', () => {
  for (const [key, enMessage] of en) {
    const zhMessage = zh.get(key)
    assert.ok(zhMessage !== undefined, `zh-CN 缺少 ${key}`)
    assert.notEqual(enMessage, zhMessage, `${key} 的英文照抄了中文`)
    assert.match(enMessage, /[A-Za-z]/, `${key} 的英文不含拉丁字母：${enMessage}`)
    assert.doesNotMatch(enMessage, /\p{Script=Han}/u, `${key} 的英文仍含汉字：${enMessage}`)
  }
})
