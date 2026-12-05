/**
 * 选择文案的中英成对与占位符替换。
 *
 * 这不是"翻译质量"测试：它只保证任何一条新增 key 不会只写中文。BIM 还
 * 没接 bio-i18n，中英词条集中在本模块；漏一边会表现为切到英文后界面显示
 * 半截 key，所以在词条层就拦住。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SELECTION_LOCALES,
  SELECTION_MESSAGES,
  detectSelectionLocale,
  normalizeSelectionLocale,
  selectionBoxModeLabel,
  selectionText,
  selectionTypeLabel,
} from './selection-messages.js'

test('词条成对：zh-CN 与 en-US 的 key 完全一致', () => {
  assert.deepEqual(SELECTION_LOCALES, ['zh-CN', 'en-US'])
  const zh = Object.keys(SELECTION_MESSAGES['zh-CN']).sort()
  const en = Object.keys(SELECTION_MESSAGES['en-US']).sort()
  assert.deepEqual(en, zh, '两边 key 必须一一对应（缺一条 = 英文界面显示 key）')
  for (const key of zh) {
    assert.ok(String(SELECTION_MESSAGES['zh-CN'][key]).trim() !== '', `${key} 中文不能为空`)
    assert.ok(String(SELECTION_MESSAGES['en-US'][key]).trim() !== '', `${key} 英文不能为空`)
  }
})

test('locale 归一：en-GB / en 都走英文，其余回退中文', () => {
  assert.equal(normalizeSelectionLocale('en-GB'), 'en-US')
  assert.equal(normalizeSelectionLocale('EN'), 'en-US')
  assert.equal(normalizeSelectionLocale('zh-CN'), 'zh-CN')
  assert.equal(normalizeSelectionLocale('fr-FR'), 'zh-CN')
  assert.equal(normalizeSelectionLocale(undefined), 'zh-CN')
  assert.equal(detectSelectionLocale({ documentElement: { lang: 'en-US' } }), 'en-US')
  assert.equal(detectSelectionLocale({ documentElement: {} }), 'zh-CN')
})

test('占位符替换：{count}/{mode}/{type}；缺参数保留原文', () => {
  assert.equal(
    selectionText('selection.count', { count: 3 }, { locale: 'zh-CN' }),
    '已选 3 个构件',
  )
  assert.equal(
    selectionText('selection.count', { count: 3 }, { locale: 'en-US' }),
    '3 elements selected',
  )
  assert.equal(
    selectionText('selection.box.selected', { mode: '窗口选择', count: 2 }, { locale: 'zh-CN' }),
    '窗口选择 · 选中 2 个构件',
  )
  assert.equal(selectionText('selection.count', {}, { locale: 'zh-CN' }), '已选 {count} 个构件')
  assert.equal(selectionText('不存在的 key', {}, { locale: 'zh-CN' }), '不存在的 key')
})

test('框选模式标签：未知模式按窗口处理，不显示半截 key', () => {
  assert.equal(selectionBoxModeLabel('window', { locale: 'zh-CN' }), '窗口选择')
  assert.equal(selectionBoxModeLabel('crossing', { locale: 'en-US' }), 'Crossing selection')
  assert.equal(selectionBoxModeLabel('unknown', { locale: 'zh-CN' }), '窗口选择')
})

test('类型名：中文用短名，英文用 IFC 实体名（不机翻专业术语）', () => {
  const typeLabel = (type) => (type === 'IFCWALL' ? '墙' : type)
  assert.equal(selectionTypeLabel('IFCWALL', typeLabel, { locale: 'zh-CN' }), '墙')
  assert.equal(selectionTypeLabel('IFCWALL', typeLabel, { locale: 'en-US' }), 'IFCWALL')
  assert.equal(selectionTypeLabel(undefined, typeLabel, { locale: 'en-US' }), 'UNKNOWN')
})
