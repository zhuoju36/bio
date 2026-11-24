import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  getLocale,
  resetI18n,
  setLocale,
  subscribeLocale,
  t,
  translate,
} from './index.ts'
import type { Locale } from './index.ts'

beforeEach(() => {
  resetI18n()
})

test('locale：默认 zh-CN', () => {
  assert.equal(getLocale(), 'zh-CN')
  assert.equal(t('ribbon.tab.file'), '文件')
})

test('setLocale：切换后 t() 用新语言，并通知订阅者', () => {
  const seen: Locale[] = []
  subscribeLocale((locale) => seen.push(locale))

  setLocale('en-US')

  assert.equal(getLocale(), 'en-US')
  assert.equal(t('ribbon.tab.file'), 'File')
  assert.deepEqual(seen, ['en-US'])
})

test('setLocale：与当前语言相同时不重复通知', () => {
  let calls = 0
  subscribeLocale(() => {
    calls += 1
  })
  setLocale('zh-CN')
  assert.equal(calls, 0)
})

test('subscribeLocale：返回的退订函数真的停止通知', () => {
  const seen: Locale[] = []
  const unsubscribe = subscribeLocale((locale) => seen.push(locale))
  unsubscribe()
  setLocale('en-US')
  assert.deepEqual(seen, [])
})

test('setLocale：多个订阅者都能收到；一个抛错不阻断其它订阅者', (t) => {
  const seen: Locale[] = []
  subscribeLocale(() => {
    throw new Error('订阅方自己的 bug')
  })
  subscribeLocale((locale) => seen.push(locale))

  const errorMock = t.mock.method(console, 'error', () => {})

  setLocale('en-US')
  assert.equal(getLocale(), 'en-US')
  assert.deepEqual(seen, ['en-US'])
  assert.equal(errorMock.mock.calls.length, 1, '被吞掉的订阅者错误必须报到控制台，不能静默')
})

test('setLocale：非白名单 locale 抛 TypeError，语言保持不变', () => {
  // 断言安全：`en` 是常见拼法错误；模拟绕过类型检查的调用方。
  const bogus = 'en' as unknown as Locale
  assert.throws(() => setLocale(bogus), /不支持的 locale/)
  assert.equal(getLocale(), 'zh-CN')
})

test('translate：未知 locale 不抛（渲染路径），按回退语言出词条', () => {
  // 断言安全：模拟运行时 locale 来自外部数据（系统语言/URL）且不在白名单。
  const bogus = 'ja-JP' as unknown as Locale
  assert.equal(translate(bogus, 'dialog.cancel'), '取消')
})

test('resetI18n：语言回到默认，订阅者被清空', () => {
  let calls = 0
  subscribeLocale(() => {
    calls += 1
  })
  setLocale('en-US')
  assert.equal(calls, 1)

  resetI18n()
  assert.equal(getLocale(), 'zh-CN')

  setLocale('en-US')
  assert.equal(calls, 1, 'reset 之前的订阅者不该再被触发')
})
