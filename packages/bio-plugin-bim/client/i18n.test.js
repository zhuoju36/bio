/**
 * BIM 客户端 i18n 聚焦测试：词条成对、静态 t() 都有 catalog、切到英文后主界面
 * 文案真正变英文。选择文案仍在 selection-messages.js（已有成对测试）。
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { getLocale, setLocale, t } from './i18n.js'
import { selectionText } from './selection-messages.js'
import messages from './messages.js'

function keysOf(locale) {
  return Object.keys(messages[locale]).sort()
}

function placeholders(value) {
  return [...new Set([...String(value).matchAll(/\{([A-Za-z0-9_][A-Za-z0-9_.-]*)\}/g)].map((m) => m[1]))].sort()
}

function sourceFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'test' || entry === 'node_modules' || entry === 'dist') continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path))
    else if (entry.endsWith('.js') && !entry.endsWith('.test.js') && entry !== 'messages.js' && entry !== 'i18n.js') files.push(path)
  }
  return files
}

test('BIM catalog：zh-CN / en-US key 成对、占位符一致且都非空', () => {
  assert.deepEqual(keysOf('en-US'), keysOf('zh-CN'))
  for (const key of keysOf('zh-CN')) {
    assert.ok(String(messages['zh-CN'][key]).trim() !== '', `${key} 中文不能为空`)
    assert.ok(String(messages['en-US'][key]).trim() !== '', `${key} 英文不能为空`)
    assert.deepEqual(placeholders(messages['en-US'][key]), placeholders(messages['zh-CN'][key]), `${key} 占位符必须一致`)
  }
})

test('BIM 源码里的静态 t() key 都在 catalog 中', () => {
  const known = new Set(keysOf('zh-CN'))
  const used = new Set()
  for (const file of sourceFiles(fileURLToPath(new URL('.', import.meta.url)))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\bt\((['"])([^'"]+)\1/g)) used.add(match[2])
  }
  const missing = [...used].filter((key) => !known.has(key))
  assert.deepEqual(missing, [], 't() 引用了 catalog 里不存在的 key')
  assert.ok([...used].length > 20, '应至少扫描到主要 UI 的 t() 调用')
})

test('BIM en-US 主界面：ribbon 标题/分组与对话框标题切英文', async () => {
  const previous = getLocale()
  try {
    setLocale('en-US')
    // ribbon 的 tab/group 在模块初始化时求值；用带查询串的新实例验证“英文启动”
    const enRibbon = await import('./ribbon.js?locale=en-US')
    assert.equal(enRibbon.BIM_RIBBON_TAB.title, 'View')
    assert.equal(enRibbon.BIM_FILE_GROUP.label, 'File')
    assert.equal(t('bim.section-cut'), 'Section cut…')
    assert.equal(selectionText('selection.ribbon.group', {}, { locale: 'en-US' }), 'Selection')
  } finally {
    setLocale(previous)
  }
})
