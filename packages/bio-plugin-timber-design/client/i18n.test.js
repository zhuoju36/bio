/**
 * 客户端 i18n 自检（木结构）。
 *
 * 钉住四件事：
 *  1. zh-CN / en-US 的 key 集合与占位符一一成对（缺英文会静默回退中文，必须显式红）；
 *  2. 英文词条不含中文或全角标点（英文界面不能残留中文）；
 *  3. 源码里 `t('timber.…')` 的每个 key 都已在 catalog 登记；
 *  4. 英文界面下状态、摘要、帮助说明真的取到英文（切回中文也是现算，不重新导入）。
 *
 * 中文业务枚举值（如「框架」「甲类」）不在断言里被改写：它们仍是服务端值，
 * 只有展示函数返回英文。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

import { TIMBER_HELP } from './help.js'
import { setLocale, t } from './i18n.js'
import { statusLabel } from './logic.js'
import { timberMessages } from './messages.js'
import { CHART_LABELS, statCards } from './stats.js'

const NS = 'timber'
const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g
const HAN = /\p{Script=Han}/u
const FULL_WIDTH = /[（）【】《》，。；：、「」“”‘’]/

function placeholdersOf(text) {
  return new Set([...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]))
}

test('词条表：中英 key 集合一致', () => {
  assert.deepEqual(
    Object.keys(timberMessages['zh-CN']).sort(),
    Object.keys(timberMessages['en-US']).sort(),
    '木结构 缺少成对词条',
  )
})

test('词条表：同一 key 的中英占位符集合一致', () => {
  for (const key of Object.keys(timberMessages['zh-CN'])) {
    assert.deepEqual(
      [...placeholdersOf(timberMessages['en-US'][key])].sort(),
      [...placeholdersOf(timberMessages['zh-CN'][key])].sort(),
      `${key} 的中英占位符不一致`,
    )
  }
})

test('英文词条不含中文/全角标点', () => {
  for (const [key, value] of Object.entries(timberMessages['en-US'])) {
    assert.equal(typeof value, 'string', `${key} 必须是字符串`)
    assert.doesNotMatch(value, HAN, `${key} 的英文仍含中文`)
    assert.doesNotMatch(value, FULL_WIDTH, `${key} 的英文仍含全角标点`)
  }
})

test('源码里 t() 的 key 都已在 catalog 登记', () => {
  const dir = new URL('./', import.meta.url)
  const known = new Set(Object.keys(timberMessages['zh-CN']))
  const missing = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js') || name.includes('.test.')) continue
    const source = readFileSync(new URL(name, import.meta.url), 'utf8')
    for (const match of source.matchAll(new RegExp(`t\\('${NS}\\.([A-Za-z0-9_.-]+)'`, 'g'))) {
      const key = `${NS}.${match[1]}`
      if (!known.has(key)) missing.push(`${name}: ${key}`)
    }
  }
  assert.deepEqual(missing, [])
})

test('用户可见源码不残留硬编码中文（注释与 console 日志除外）', () => {
  const dir = new URL('./', import.meta.url)
  const violations = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js') || name.includes('.test.')) continue
    if (name === 'messages.js' || name === 'i18n.js') continue
    // CSS 模板里的中文是注释，先整段剥掉块注释再扫。
    const source = readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    source.split('\n').forEach((line, index) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//')) return
      if (!HAN.test(line)) return
      if (line.includes('console.')) return
      if (line.includes("throw new TypeError('formRow")) return
      violations.push(`${name}:${index + 1} ${trimmed.slice(0, 60)}`)
    })
  }
  assert.deepEqual(violations, [])
})

test('英文界面：关键文案、业务枚举与帮助说明取到英文（切回中文也现算）', () => {
  setLocale('en-US')
  try {
    assert.equal(t('timber.ui.pass'), 'Pass')
    assert.equal(statusLabel('pass'), 'Pass')
    assert.equal(statusLabel('fail'), 'Fail')
    assert.equal(statusLabel('skipped'), 'Skipped')
    assert.equal(t('timber.ui.timber-design-results'), 'Timber design results')
    assert.equal(CHART_LABELS.scatter, 'Scatter')
    assert.equal(CHART_LABELS.bar, 'Bar')
    assert.equal(CHART_LABELS.histogram, 'Histogram')
    assert.equal(statCards({ count: 2, checkedCount: 1, mean: 0.5, max: 0.7, overLimitCount: 0, overLimitRatio: 0, quantiles: {} })[0].label, 'Members')
    assert.equal(TIMBER_HELP.codeVersion.meaning, 'Timber design standard version fixed for this release.')
  } finally {
    setLocale('zh-CN')
  }
  assert.equal(CHART_LABELS.scatter, '散点图')
  assert.equal(TIMBER_HELP.codeVersion.meaning, '首版固定使用的木结构设计标准版本。')
})
