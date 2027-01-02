/**
 * 体块插件客户端 i18n 聚焦测试：词条成对、静态 t() 都在 catalog、切到英文后
 * 功能区/关键界面文案真正变英文。
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { getLocale, setLocale, t } from '../i18n.js'
import { MASS_TAB } from '../index.js'
import { useTypeLabel } from '../mass-panel.js'
import messages from '../messages.js'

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

test('体块 catalog：zh-CN / en-US key 成对、占位符一致且都非空', () => {
  assert.deepEqual(keysOf('en-US'), keysOf('zh-CN'))
  for (const key of keysOf('zh-CN')) {
    assert.ok(String(messages['zh-CN'][key]).trim() !== '', `${key} 中文不能为空`)
    assert.ok(String(messages['en-US'][key]).trim() !== '', `${key} 英文不能为空`)
    assert.deepEqual(placeholders(messages['en-US'][key]), placeholders(messages['zh-CN'][key]), `${key} 占位符必须一致`)
  }
})

test('体块源码里的静态 t() key 都在 catalog 中', () => {
  const known = new Set(keysOf('zh-CN'))
  const used = new Set()
  const root = dirname(dirname(fileURLToPath(import.meta.url)))
  for (const file of sourceFiles(root)) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\bt\((['"])([^'"]+)\1/g)) used.add(match[2])
  }
  const missing = [...used].filter((key) => !known.has(key))
  assert.deepEqual(missing, [], 't() 引用了 catalog 里不存在的 key')
  assert.ok([...used].length > 10, '应至少扫描到主要 UI 的 t() 调用')
})

test('体块 en-US 主界面：功能区与关键文案切英文', () => {
  const previous = getLocale()
  try {
    setLocale('en-US')
    assert.equal(MASS_TAB.title(), 'Massing')
    assert.equal(useTypeLabel('住宅'), 'Residential')
    assert.equal(t('archmass.use-type.office'), 'Office')
  } finally {
    setLocale(previous)
  }
})
