/**
 * 设计 token 的单测：钉住"旧变量名/值不变"与"新 token 齐全"。
 *
 * 为什么用显式值断言：token 表是外部契约（插件样式字符串、设计稿、
 * 未来的 P1 原语都依赖它），只测"键存在"会在色值被误改时静默通过。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COLOR_TOKEN_NAMES,
  CONTROL_TOKEN_NAMES,
  DIALOG_TOKEN_NAMES,
  DURATION_TOKEN_NAMES,
  FONT_TOKEN_NAMES,
  RADIUS_TOKEN_NAMES,
  SPACE_TOKEN_NAMES,
  designTokens,
  tokensCss,
} from './tokens.ts'

/** P0 之前 `styles.ts` 里就存在的 15 个变量；值与名称都不允许改。 */
const LEGACY_COLORS = {
  bg: '#10151c',
  panel: '#161d26',
  line: '#26313d',
  text: '#d8e2ec',
  muted: '#7d8b9a',
  accent: '#4cc2ff',
  accentDim: '#1d4a63',
  warn: '#ffb454',
  error: '#ff6b6b',
  ok: '#5dd39e',
  row: '#141b23',
  rowAlt: '#121820',
  sel: '#17384a',
  field: '#0d1218',
  bar: '#0f1620',
} as const

test('token：P0 既有 15 个色值逐字不变（插件样式不回归）', () => {
  const colors = designTokens().colors
  for (const [name, value] of Object.entries(LEGACY_COLORS)) {
    assert.equal(colors[name as keyof typeof LEGACY_COLORS], value, `--bio-${name} 被改了`)
  }
})

test('token：新增交互/层叠语义色齐全且不是空串', () => {
  const colors = designTokens().colors
  for (const name of [
    'hover',
    'active',
    'focusRing',
    'focusRingSoft',
    'overlay',
    'disabled',
  ] as const) {
    assert.equal(typeof colors[name], 'string')
    assert.notEqual(colors[name].trim(), '', `--bio-${name} 不能为空`)
  }
})

test('token：间距 0..8（4/8/12/16/24/32/40，0 表示无间距）', () => {
  const space = designTokens().space
  assert.deepEqual(SPACE_TOKEN_NAMES, ['0', '1', '2', '3', '4', '5', '6', '7', '8'])
  assert.equal(space['0'], '0px')
  assert.deepEqual(
    SPACE_TOKEN_NAMES.slice(1).map((name) => space[name]),
    ['4px', '8px', '12px', '16px', '24px', '32px', '40px', '48px'],
  )
})

test('token：字号 11/12/12.5/14/16/20', () => {
  const font = designTokens().font
  assert.deepEqual(FONT_TOKEN_NAMES, ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'])
  assert.deepEqual(
    FONT_TOKEN_NAMES.map((name) => font[name]),
    ['11px', '12px', '12.5px', '14px', '16px', '20px'],
  )
})

test('token：控件高 26/30/32、圆角 1/2/2、对话框 padding 12、动效 120/180ms', () => {
  const tokens = designTokens()
  assert.deepEqual(
    CONTROL_TOKEN_NAMES.map((name) => tokens.control[name]),
    ['26px', '30px', '32px'],
  )
  assert.deepEqual(
    RADIUS_TOKEN_NAMES.map((name) => tokens.radius[name]),
    ['1px', '2px', '2px'],
  )
  // 圆角统一 ≤2px：任何 token 超过 2px 都视为回归（例外只在 CSS 里用
  // 50% / 999px 表达圆形/胶囊，不经过 radius token）。
  for (const name of RADIUS_TOKEN_NAMES) {
    assert.ok(Number.parseFloat(tokens.radius[name]) <= 2, `--bio-radius-${name} 必须 ≤2px`)
  }
  assert.equal(tokens.dialog.padding, '12px')
  assert.equal(tokens.dialog.padding, tokens.space['3'], 'dialog padding 必须等于 space-3')
  assert.deepEqual(DIALOG_TOKEN_NAMES, ['padding'])
  assert.deepEqual(
    DURATION_TOKEN_NAMES.map((name) => tokens.duration[name]),
    ['120ms', '180ms'],
  )
})

test('tokensCss：默认挂在 .bio-root，含全部变量且不重复', () => {
  const css = tokensCss()
  assert.match(css, /^\.bio-root\s*\{/)
  const expected: string[] = []
  for (const name of COLOR_TOKEN_NAMES) {
    expected.push(`--bio-${name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`)
  }
  for (const name of SPACE_TOKEN_NAMES) expected.push(`--bio-space-${name}`)
  for (const name of FONT_TOKEN_NAMES) expected.push(`--bio-font-${name}`)
  for (const name of CONTROL_TOKEN_NAMES) expected.push(`--bio-control-${name}`)
  for (const name of RADIUS_TOKEN_NAMES) expected.push(`--bio-radius-${name}`)
  for (const name of DIALOG_TOKEN_NAMES) expected.push(`--bio-dialog-${name}`)
  for (const name of DURATION_TOKEN_NAMES) expected.push(`--bio-dur-${name}`)
  for (const name of expected) {
    // 用行首锚定：`--bio-panel` 是 `--bio-panel-hover` 的前缀，纯 substring
    // 计数会把派生色算进去。声明行格式固定为 `  --bio-x: value;`。
    const declaration = new RegExp(`^\\s*${name}:`, 'gm')
    assert.equal(css.match(declaration)?.length ?? 0, 1, `${name} 应恰好声明一次`)
  }
})

test('tokensCss：选择器可覆盖；生成块只声明变量、不写规则', () => {
  const css = tokensCss('.theme-x')
  assert.match(css, /^\.theme-x\s*\{/)
  // 生成块里每一行要么是花括号、注释，要么是 `--bio-*: value;`
  for (const line of css.split('\n').slice(1, -1)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('/*')) continue
    assert.match(trimmed, /^--bio-[a-z0-9-]+:\s*.+;$/)
  }
})
