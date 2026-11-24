import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  missingMessages,
  registerCatalog,
  resetI18n,
  t,
  translate,
} from './index.ts'
import type { Locale } from './index.ts'

beforeEach(() => {
  resetI18n()
})

test('translate：内置平台词条中英都命中', () => {
  assert.equal(translate('zh-CN', 'ribbon.tab.model'), '建模')
  assert.equal(translate('en-US', 'ribbon.tab.model'), 'Model')
  assert.equal(translate('zh-CN', 'dialog.ok'), '确定')
  assert.equal(translate('en-US', 'panel.left'), 'Left panel')
  assert.deepEqual(missingMessages(), [])
})

test('translate：请求 locale 缺 key 时回退到中文（回退命中不记 missing）', () => {
  registerCatalog('struct', { 'zh-CN': { 'struct.beam': '梁' } })
  assert.equal(translate('en-US', 'struct.beam'), '梁')
  assert.deepEqual(missingMessages(), [])
})

test('translate：两种语言都没有时返回 key 本身，并记一条 missing', () => {
  assert.equal(translate('en-US', 'no.such.key'), 'no.such.key')
  assert.deepEqual(missingMessages(), [
    { kind: 'message', locale: 'en-US', key: 'no.such.key' },
  ])
})

test('translate：同一缺失 key 只记一条（去重）', () => {
  translate('zh-CN', 'twice.missing')
  translate('zh-CN', 'twice.missing')
  translate('zh-CN', 'twice.missing')
  assert.equal(missingMessages().length, 1)
})

test('translate：占位符替换走当前 catalog 的词条', () => {
  registerCatalog('struct', {
    'zh-CN': { 'struct.count': '{count} 根梁' },
    'en-US': { 'struct.count': '{count} beams' },
  })
  assert.equal(translate('zh-CN', 'struct.count', { count: 3 }), '3 根梁')
  assert.equal(translate('en-US', 'struct.count', { count: 3 }), '3 beams')
})

test('translate：缺参数保留占位符并记 missing-param（不静默变空串）', () => {
  registerCatalog('struct', { 'zh-CN': { 'struct.count': '{name} 共 {count} 根' } })
  assert.equal(t('struct.count', { name: '次梁' }), '次梁 共 {count} 根')
  assert.deepEqual(missingMessages(), [
    { kind: 'param', locale: 'zh-CN', key: 'struct.count', param: 'count' },
  ])
})

test('translate：未知 locale（绕过类型的 JS 调用）不抛，按回退语言处理', () => {
  // 断言安全：故意构造类型层不允许的值，模拟绕过 TypeScript 的 JS 调用方。
  const bogus = 'fr-FR' as unknown as Locale
  assert.equal(translate(bogus, 'ribbon.tab.file'), '文件')
  assert.deepEqual(missingMessages(), [])
})

test('catalog：不同命名空间的词条都能查到（合并）', () => {
  registerCatalog('a', { 'zh-CN': { 'a.key': '甲' } })
  registerCatalog('b', { 'zh-CN': { 'b.key': '乙' } })
  assert.equal(translate('zh-CN', 'a.key'), '甲')
  assert.equal(translate('zh-CN', 'b.key'), '乙')
  assert.deepEqual(missingMessages(), [])
})

test('catalog：同一命名空间重复注册是合并 + 同 key 覆盖', () => {
  registerCatalog('a', { 'zh-CN': { 'a.keep': '保留', 'a.over': '旧' } })
  registerCatalog('a', { 'zh-CN': { 'a.over': '新', 'a.added': '新增' } })
  assert.equal(translate('zh-CN', 'a.keep'), '保留')
  assert.equal(translate('zh-CN', 'a.over'), '新')
  assert.equal(translate('zh-CN', 'a.added'), '新增')
})

test('catalog：不同命名空间撞 key 时先注册者优先（平台词条不被插件盖掉）', () => {
  registerCatalog('plugin-x', { 'zh-CN': { 'dialog.ok': '插件确定' } })
  assert.equal(translate('zh-CN', 'dialog.ok'), '确定')
})

test('catalog：只注册一种语言时另一种语言回退', () => {
  registerCatalog('a', { 'zh-CN': { 'a.only': '只有中文' } })
  assert.equal(translate('en-US', 'a.only'), '只有中文')
})

test('catalog：空命名空间与未知 locale 是误用，直接抛 TypeError', () => {
  assert.throws(() => registerCatalog('  ', { 'zh-CN': { k: 'v' } }), TypeError)
  assert.throws(
    // 断言安全：`en` 不是 Locale，这里就是要喂一个拼错的 locale 验证会抛错。
    () => registerCatalog('a', { en: { k: 'v' } } as unknown as Parameters<typeof registerCatalog>[1]),
    /不支持的 locale/,
  )
})

test('resetI18n：清掉自定义注册与缺失记录，内置词条仍在', () => {
  registerCatalog('tmp', { 'zh-CN': { 'tmp.key': '临时' } })
  translate('zh-CN', 'tmp.missing')
  assert.equal(translate('zh-CN', 'tmp.key'), '临时')
  assert.equal(missingMessages().length, 1)

  resetI18n()

  assert.deepEqual(missingMessages(), [])
  assert.equal(translate('zh-CN', 'tmp.key'), 'tmp.key', '自定义命名空间应被清掉')
  assert.equal(translate('zh-CN', 'ribbon.tab.file'), '文件', '内置词条应保留')
})

test('missingMessages：返回快照，调用方改不动内部记录', () => {
  translate('zh-CN', 'x.missing')
  // 断言安全：只读类型在运行时仍是数组；转成可变类型是为了模拟"调用方擅自改返回值"。
  const snapshot = missingMessages() as unknown as { key: string }[]
  snapshot.length = 0
  assert.equal(missingMessages().length, 1)
})
