/**
 * 客户端 i18n 自检（钢结构）。
 *
 * 钉住四件事：
 *  1. zh-CN / en-US 的 key 集合与占位符一一成对（缺英文会静默回退中文，必须显式红）；
 *  2. 英文词条不含中文或全角标点（英文界面不能残留中文）；
 *  3. 源码里 `t('steel.…')` 的每个 key 都已在 catalog 登记；
 *  4. 英文界面下状态、摘要、帮助说明真的取到英文（切回中文也是现算，不重新导入）。
 *
 * 中文业务枚举值（如「框架」「甲类」）不在断言里被改写：它们仍是服务端值，
 * 只有展示函数返回英文。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

import { STEEL_HELP } from './help.js'
import { setLocale, t } from './i18n.js'
import { formatDc, statusLabel } from './logic.js'
import { SEISMIC_GRADES, STRUCTURAL_SYSTEMS, memberRoleLabel, seismicGradeLabel, stabilityCurveLabel, structuralSystemLabel, steelMessages } from './messages.js'


const NS = 'steel'
const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g
const HAN = /\p{Script=Han}/u
const FULL_WIDTH = /[（）【】《》，。；：、「」“”‘’]/

function placeholdersOf(text) {
  return new Set([...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]))
}

test('词条表：中英 key 集合一致', () => {
  assert.deepEqual(
    Object.keys(steelMessages['zh-CN']).sort(),
    Object.keys(steelMessages['en-US']).sort(),
    '钢结构 缺少成对词条',
  )
})

test('词条表：同一 key 的中英占位符集合一致', () => {
  for (const key of Object.keys(steelMessages['zh-CN'])) {
    assert.deepEqual(
      [...placeholdersOf(steelMessages['en-US'][key])].sort(),
      [...placeholdersOf(steelMessages['zh-CN'][key])].sort(),
      `${key} 的中英占位符不一致`,
    )
  }
})

test('英文词条不含中文/全角标点', () => {
  for (const [key, value] of Object.entries(steelMessages['en-US'])) {
    assert.equal(typeof value, 'string', `${key} 必须是字符串`)
    assert.doesNotMatch(value, HAN, `${key} 的英文仍含中文`)
    assert.doesNotMatch(value, FULL_WIDTH, `${key} 的英文仍含全角标点`)
  }
})

test('源码里 t() 的 key 都已在 catalog 登记', () => {
  const dir = new URL('./', import.meta.url)
  const known = new Set(Object.keys(steelMessages['zh-CN']))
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
    assert.equal(t('steel.ui.pass'), 'Pass')
    assert.equal(statusLabel('pass'), 'Pass')
    assert.equal(statusLabel('fail'), 'Fail')
    assert.equal(statusLabel('skipped'), 'Skipped')
    assert.equal(formatDc(Number.POSITIVE_INFINITY), 'Out of range')
    assert.equal(t('steel.ui.steel-design-results'), 'Steel design results')
    // 业务枚举仍按中文值保存/校验，只换显示。
    for (const value of STRUCTURAL_SYSTEMS) assert.doesNotMatch(structuralSystemLabel(value), HAN)
    for (const value of SEISMIC_GRADES) assert.doesNotMatch(seismicGradeLabel(value), HAN)
    assert.equal(seismicGradeLabel('一级'), 'Grade 1')
    assert.equal(structuralSystemLabel('框架'), 'Frame')
    assert.equal(memberRoleLabel('column'), 'Column')
    assert.equal(stabilityCurveLabel('a'), 'Class a')
    assert.equal(STEEL_HELP.Kx.clause, 'GB 50017-2017 8.3.1 / Annex E')
    assert.doesNotMatch(STEEL_HELP.Kx.meaning, HAN)
  } finally {
    setLocale('zh-CN')
  }
  // getter 现算：切回中文后同一条目的引用仍返回中文，不需要重新导入。
  assert.equal(STEEL_HELP.Kx.clause, 'GB 50017-2017 8.3.1 / 附录 E')
  assert.equal(seismicGradeLabel('一级'), '一级')
})
