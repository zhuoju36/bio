/**
 * 注释页样式命令：命令栏别名 + 功能区分组（只加按钮、不改页签结构）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMAND_ALIASES, resolveCommandInput } from '../command-line.js'
import { COMMANDS, buildRibbonTabs } from '../commands.js'

test('命令栏别名：dimstyle/textstyle 及其简写解析到样式命令', () => {
  const cases = {
    dimstyle: 'cmd:dimStyleManager',
    dst: 'cmd:dimStyleManager',
    标注样式: 'cmd:dimStyleManager',
    dimstylecurrent: 'cmd:dimStyleCurrent',
    dstc: 'cmd:dimStyleCurrent',
    textstyle: 'cmd:textStyleManager',
    st: 'cmd:textStyleManager',
    文字样式: 'cmd:textStyleManager',
    textstylecurrent: 'cmd:textStyleCurrent',
    stc: 'cmd:textStyleCurrent',
  }
  for (const [alias, expected] of Object.entries(cases)) {
    assert.equal(COMMAND_ALIASES[alias], expected, `${alias} 应解析到 ${expected}`)
    assert.equal(resolveCommandInput(alias).commandId, expected)
  }
})

test('四个样式命令都在注册表里，且分属「标注」「文字」组', () => {
  for (const [id, group] of [
    ['cmd:dimStyleManager', 'dim'],
    ['cmd:dimStyleCurrent', 'dim'],
    ['cmd:textStyleManager', 'text'],
    ['cmd:textStyleCurrent', 'text'],
  ]) {
    const entry = COMMANDS[id]
    assert.ok(entry, `${id} 应存在`)
    assert.equal(entry.tab, 'annotate')
    assert.equal(entry.group, group)
    assert.equal(entry.kind, 'immediate')
    assert.ok(entry.label.length > 0)
  }
})

test('注释页页签结构不变：仍是 标注/文字/引线 三组，只多按钮', () => {
  const annotate = buildRibbonTabs().find((tab) => tab.id === 'annotate')
  assert.deepEqual(
    annotate.groups.map((group) => group.id),
    ['dim', 'text', 'leader'],
  )
  const dimIds = annotate.groups.find((group) => group.id === 'dim').buttons.map((b) => b.id)
  const textIds = annotate.groups.find((group) => group.id === 'text').buttons.map((b) => b.id)
  assert.ok(dimIds.includes('cmd:dimStyleManager'))
  assert.ok(dimIds.includes('cmd:dimStyleCurrent'))
  assert.ok(textIds.includes('cmd:textStyleManager'))
  assert.ok(textIds.includes('cmd:textStyleCurrent'))
})
