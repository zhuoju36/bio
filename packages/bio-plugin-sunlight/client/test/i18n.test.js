/**
 * 日照插件 i18n 聚焦测试：词条成对、静态 t() 都在 catalog、切到英文后
 * 功能区/城市/规范日/地形读数都真正变英文（含地形文字缓存的 locale 失效）。
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { getLocale, setLocale, t } from '../i18n.js'
import { SUNLIGHT_TAB } from '../index.js'
import { describeTerrainText } from '../site-linkage.js'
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

test('sunlight catalog：zh-CN / en-US key 成对、占位符一致且都非空', () => {
  assert.deepEqual(keysOf('en-US'), keysOf('zh-CN'))
  for (const key of keysOf('zh-CN')) {
    assert.ok(String(messages['zh-CN'][key]).trim() !== '', `${key} 中文不能为空`)
    assert.ok(String(messages['en-US'][key]).trim() !== '', `${key} 英文不能为空`)
    assert.deepEqual(placeholders(messages['en-US'][key]), placeholders(messages['zh-CN'][key]), `${key} 占位符必须一致`)
  }
})

test('sunlight 源码里的静态 t() key 都在 catalog 中', () => {
  const known = new Set(keysOf('zh-CN'))
  const used = new Set()
  for (const file of sourceFiles(fileURLToPath(new URL('..', import.meta.url)))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\bt\((['"])([^'"]+)\1/g)) used.add(match[2])
  }
  const missing = [...used].filter((key) => !known.has(key))
  assert.deepEqual(missing, [], 't() 引用了 catalog 里不存在的 key')
  assert.ok([...used].length > 100, '日照主要 UI 的 t() 调用都应被扫描到')
})

test('sunlight en-US：功能区、城市/规范日和地形读数切英文', () => {
  const previous = getLocale()
  try {
    const terrain = { kind: 'elevation', elevation: 12345 }
    setLocale('zh-CN')
    assert.match(describeTerrainText(terrain), /基准高程 12345\.0 mm/)
    setLocale('en-US')
    assert.equal(SUNLIGHT_TAB.title(), 'Sunlight')
    assert.equal(t('sunlight.city.option', { name: t('sunlight.city.beijing'), latitude: '39.90', longitude: '116.40' }), 'Beijing (39.90, 116.40)')
    assert.equal(t('sunlight.day.dahan'), 'Major Cold')
    assert.equal(t('sunlight.threshold.label', { hours: '2.0', minutes: 120 }), '2.0 h (120 min)')
    // 同一 terrain 对象在切换语言后不能被旧缓存钉死
    assert.equal(describeTerrainText(terrain), 'Base elevation 12345.0 mm (12.35 m)')
  } finally {
    setLocale(previous)
  }
})
