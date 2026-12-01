/**
 * 命令栏解析（P314）的纯逻辑测试。
 *
 * 守的决策点：
 *  - 坐标支持绝对 `x,y` 与相对 `@dx,dy`（AutoCAD 习惯），中文标点也接受；
 *  - 别名覆盖常用英文/中文命令；未知命令不猜、返回 unknown 让 UI 报错；
 *  - "等文字"状态下整行都是内容（文字里的逗号/数字不能被当成坐标）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMAND_ALIASES,
  completionCandidates,
  createCommandHistory,
  parsePointInput,
  resolveCommandInput,
} from '../client/command-line.js'

test('坐标：绝对/相对/全角逗号；非法输入返回 null', () => {
  assert.deepEqual(parsePointInput('100,200'), [100, 200])
  assert.deepEqual(parsePointInput('100，200'), [100, 200])
  assert.deepEqual(parsePointInput('@100,0', [50, 50]), [150, 50])
  assert.deepEqual(parsePointInput(' @-20,5 ', [10, 10]), [-10, 15])
  assert.equal(parsePointInput('@100,0', null), null, '没有基点时相对坐标不成立')
  assert.equal(parsePointInput('100'), null)
  assert.equal(parsePointInput('a,b'), null)
  assert.equal(parsePointInput(''), null)
})

test('命令别名：英文/中文都映射到注册表命令 id', () => {
  assert.equal(COMMAND_ALIASES.line, 'tool:line')
  assert.equal(COMMAND_ALIASES.l, 'tool:line')
  assert.equal(COMMAND_ALIASES['线段'], 'tool:line')
  assert.equal(COMMAND_ALIASES.dli, 'tool:dimLinear')
  assert.equal(COMMAND_ALIASES.pl, 'tool:polyline')
  assert.equal(COMMAND_ALIASES.qsave, 'cmd:fileSave')
  assert.equal(COMMAND_ALIASES.xref, 'cmd:xrefManage')
})

test('一行输入：空/文字/坐标/命令/未知', () => {
  assert.deepEqual(resolveCommandInput('   '), { kind: 'empty' })
  assert.deepEqual(resolveCommandInput('L', {}), { kind: 'command', commandId: 'tool:line' })
  assert.deepEqual(resolveCommandInput('直线'), { kind: 'command', commandId: 'tool:line' })
  assert.deepEqual(resolveCommandInput('tool:circle'), { kind: 'command', commandId: 'tool:circle' })
  assert.deepEqual(resolveCommandInput('10,20'), { kind: 'point', point: [10, 20] })
  assert.deepEqual(resolveCommandInput('@10,20', { lastPoint: [1, 2] }), {
    kind: 'point',
    point: [11, 22],
  })
  assert.deepEqual(resolveCommandInput('标高 3.000', { awaitingText: true }), {
    kind: 'text',
    text: '标高 3.000',
  })
  // 等文字时输入 "100,200" 也是文字，不是坐标
  assert.deepEqual(resolveCommandInput('100,200', { awaitingText: true }), {
    kind: 'text',
    text: '100,200',
  })
  assert.deepEqual(resolveCommandInput('not-a-command'), {
    kind: 'unknown',
    text: 'not-a-command',
  })
})

test('Tab 补全：按前缀给候选；空前缀不猜', () => {
  assert.deepEqual(completionCandidates(''), [])
  assert.ok(completionCandidates('line').includes('line'))
  assert.ok(completionCandidates('di').some((alias) => alias.startsWith('dim')))
  assert.deepEqual(completionCandidates('zzzz'), [])
})

test('历史：环形缓冲只留最近 N 条，空文本不入历史', () => {
  const history = createCommandHistory(3)
  history.push('echo', 'line')
  history.push('result', '  ')
  history.push('result', '已创建 1 个图元')
  history.push('error', '未知命令')
  history.push('info', '第四条')
  assert.deepEqual(
    history.entries().map((entry) => entry.text),
    ['已创建 1 个图元', '未知命令', '第四条'],
  )
  history.clear()
  assert.equal(history.size, 0)
})
