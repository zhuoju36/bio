/**
 * CAD 客户端词条回归：双语 key 成对、占位符一致、英文不再是中文回退。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, translate } from '../i18n.js'
import { COMMANDS, RIBBON_TABS } from '../commands.js'
import { cadMessages } from '../messages.js'
import { SNAP_ITEMS } from '../status.js'
import { TOOLS } from '../tools.js'

const placeholders = (message) =>
  [...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

/** 技术词条中英本来相同（格式名/键名），不算漏翻。 */
const SAME_IN_BOTH = new Set(['cad.status.load.format.dxf'])
const PUNCTUATION_ONLY = new Set([
  'cad.list.separator',
  'cad.list.semicolon',
  'cad.list.comma',
  'cad.list.close-paren',
])

test('CAD catalog：中英 key 成对、英文非空且占位符一致', () => {
  const zh = cadMessages['zh-CN']
  const en = cadMessages['en-US']
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const [key, message] of Object.entries(zh)) {
    assert.notEqual(en[key], '', `${key} 英文为空`)
    assert.deepEqual(placeholders(en[key]), placeholders(message), `${key} 占位符不一致`)
    assert.doesNotMatch(en[key], /\p{Script=Han}/u, `${key} 英文仍含汉字`)
    if (!PUNCTUATION_ONLY.has(key)) {
      assert.match(en[key], /[A-Za-z]/, `${key} 英文不含拉丁字母`)
    }
    if (placeholders(message).length === 0 && !SAME_IN_BOTH.has(key)) {
      assert.notEqual(en[key], message, `${key} 英文照抄中文`)
    }
  }
})

test('CAD catalog：功能区页签与提示在 en-US 有英文', () => {
  assert.equal(translate('en-US', 'cad.ribbon.tab.start'), 'Draw')
  assert.equal(translate('en-US', 'cad.ribbon.tab.annotate'), 'Annotate')
  assert.match(translate('en-US', 'cad.ribbon.need-selection'), /Select/)
  assert.match(translate('en-US', 'cad.ribbon.error.host'), /ribbon API/)
  try {
    setLocale('en-US')
    assert.equal(translate('en-US', 'cad.ribbon.tab.manage'), 'Manage')
  } finally {
    setLocale('zh-CN')
  }
})

test('CAD 状态栏：捕捉项与状态文案在 en-US 有英文', () => {
  for (const item of SNAP_ITEMS) {
    assert.match(translate('en-US', item.labelKey), /[A-Za-z]/)
    assert.match(translate('en-US', item.hintKey), /[A-Za-z]/)
  }
  assert.equal(translate('en-US', 'cad.status.load.unopened'), 'Drawing: not open')
  assert.match(translate('en-US', 'cad.status.snap.on'), /Snap on/)
  assert.equal(translate('en-US', 'cad.status.space.model'), 'Model space')
})

test('CAD 对话框与命令按钮：en-US 有英文标签', () => {
  assert.equal(translate('en-US', 'cad.dialogs.open-drawing'), 'Open Drawing')
  assert.equal(translate('en-US', 'cad.dialogs.xref-manager'), 'Xref Manager')
  assert.equal(translate('en-US', 'cad.commands.layout-manager'), 'Layout Manager')
  assert.equal(translate('en-US', 'cad.commands.group-manager'), 'Group Manager')
  assert.equal(translate('en-US', 'cad.dialogs.dimension-style-manager'), 'Dimension Style Manager')
  assert.equal(translate('en-US', 'cad.dialogs.text-style-manager'), 'Text Style Manager')
  assert.equal(translate('en-US', 'cad.dialogs.close'), 'Close')
  assert.equal(translate('en-US', 'cad.commands.line'), 'Line')
  assert.equal(translate('en-US', 'cad.commands.linear-dimension'), 'Linear Dimension')
  assert.equal(translate('en-US', 'cad.commands.undo'), 'Undo')
})

test('CAD 命令/工具标签随当前 locale 求值，不锁死在模块加载时', () => {
  try {
    setLocale('zh-CN')
    assert.equal(COMMANDS['tool:line'].label, '线段')
    assert.equal(TOOLS.line.label, '线段')
    setLocale('en-US')
    assert.equal(COMMANDS['tool:line'].label, 'Line')
    assert.equal(TOOLS.line.label, 'Line')
    assert.equal(RIBBON_TABS[0].label, 'Home')
    assert.match(TOOLS.line.steps[0], /Specify/)
  } finally {
    setLocale('zh-CN')
  }
})
