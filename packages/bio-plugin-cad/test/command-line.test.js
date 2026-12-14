/**
 * 命令栏解析（P314）的纯逻辑测试。
 *
 * 守的决策点：
 *  - 坐标支持绝对 `x,y` 与相对 `@dx,dy`（AutoCAD 习惯），中文标点也接受；
 *  - 别名覆盖常用英文/中文命令；未知命令不猜、返回 unknown 让 UI 报错；
 *  - "等文字"状态下整行都是内容（文字里的逗号/数字不能被当成坐标）。
 *
 * P346：补全/历史已收敛到 `bio-command`（注册表补全 + History），本文件不再
 * 测试第二套 `completionCandidates`/环形历史；契约测试见
 * `packages/bio-command/src/help.test.ts`、`packages/bio-ui/src/command-service.test.ts`
 * 与 `p346-acceptance.mjs`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMAND_ALIASES,
  normalizeOptionInput,
  parsePointInput,
  parsePolarInput,
  pointFromDistanceDirection,
  resolveCommandInput,
} from '../client/command-line.js'

test('坐标：绝对/相对/极坐标/全角逗号；非法输入返回 null', () => {
  assert.deepEqual(parsePointInput('100,200'), [100, 200])
  assert.deepEqual(parsePointInput('100，200'), [100, 200])
  assert.deepEqual(parsePointInput('@100,0', [50, 50]), [150, 50])
  assert.deepEqual(parsePointInput(' @-20,5 ', [10, 10]), [-10, 15])
  assert.equal(parsePointInput('@100,0', null), null, '没有基点时相对坐标不成立')
  assert.equal(parsePointInput('100'), null)
  assert.equal(parsePointInput('a,b'), null)
  assert.equal(parsePointInput(''), null)

  const p90 = parsePolarInput('@100<90', [10, 20])
  assert.ok(p90 !== null)
  assert.ok(Math.abs(p90[0] - 10) < 1e-9 && Math.abs(p90[1] - 120) < 1e-9)
  const p0 = parsePointInput('50<0', [0, 0])
  assert.ok(p0 !== null)
  assert.ok(Math.abs(p0[0] - 50) < 1e-9 && Math.abs(p0[1]) < 1e-9)
  assert.equal(parsePolarInput('@100<90', null), null)
})

test('直接距离输入：按光标方向或正交轴推进', () => {
  const free = pointFromDistanceDirection([0, 0], [30, 40], 100, false)
  assert.ok(free !== null)
  assert.ok(Math.abs(free[0] - 60) < 1e-9 && Math.abs(free[1] - 80) < 1e-9)
  const orthoX = pointFromDistanceDirection([10, 20], [50, 25], 200, true)
  assert.deepEqual(orthoX, [210, 20])
  const orthoY = pointFromDistanceDirection([10, 20], [12, -10], 50, true)
  assert.deepEqual(orthoY, [10, -30])
  assert.equal(pointFromDistanceDirection([0, 0], [10, 0], 0, false), null)
})

test('命令别名：英文/中文都映射到注册表命令 id', () => {
  assert.equal(COMMAND_ALIASES.line, 'tool:line')
  assert.equal(COMMAND_ALIASES.l, 'tool:line')
  assert.equal(COMMAND_ALIASES['线段'], 'tool:line')
  assert.equal(COMMAND_ALIASES.dli, 'tool:dimLinear')
  assert.equal(COMMAND_ALIASES.pl, 'tool:polyline')
  assert.equal(COMMAND_ALIASES.qsave, 'cmd:fileSave')
  assert.equal(COMMAND_ALIASES.xref, 'cmd:xrefManage')
  // ADR-0068 M2 余项：E/X/AR 走 Verb-Noun 引导工具；旧 cmd:* id 仍可直接输入。
  assert.equal(COMMAND_ALIASES.e, 'tool:erase')
  assert.equal(COMMAND_ALIASES.erase, 'tool:erase')
  assert.equal(COMMAND_ALIASES['删除'], 'tool:erase')
  assert.equal(COMMAND_ALIASES.x, 'tool:explode')
  assert.equal(COMMAND_ALIASES.explode, 'tool:explode')
  assert.equal(COMMAND_ALIASES.ar, 'tool:array')
  assert.equal(COMMAND_ALIASES.array, 'tool:array')
  assert.equal(COMMAND_ALIASES['阵列'], 'tool:array')
})

test('一行输入：空/文字/坐标/子选项/数字/命令/未知', () => {
  assert.deepEqual(resolveCommandInput('   '), { kind: 'empty' })
  assert.deepEqual(resolveCommandInput('L', {}), { kind: 'command', commandId: 'tool:line' })
  assert.deepEqual(resolveCommandInput('直线'), { kind: 'command', commandId: 'tool:line' })
  assert.deepEqual(resolveCommandInput('tool:circle'), { kind: 'command', commandId: 'tool:circle' })
  assert.deepEqual(resolveCommandInput('cmd:delete'), {
    kind: 'command',
    commandId: 'cmd:delete',
  })
  assert.deepEqual(resolveCommandInput('cmd:explode'), {
    kind: 'command',
    commandId: 'cmd:explode',
  })
  assert.deepEqual(resolveCommandInput('cmd:array'), {
    kind: 'command',
    commandId: 'cmd:array',
  })
  assert.deepEqual(resolveCommandInput('10,20'), { kind: 'point', point: [10, 20] })
  assert.deepEqual(resolveCommandInput('@10,20', { lastPoint: [1, 2] }), {
    kind: 'point',
    point: [11, 22],
  })
  // 空闲态输入纯数字或单字母 C，不劫持为 number / option
  assert.deepEqual(resolveCommandInput('100'), { kind: 'unknown', text: '100' })
  assert.deepEqual(resolveCommandInput('c'), { kind: 'command', commandId: 'tool:circle' })

  // 会话激活且当前步骤允许对应子选项/数字
  assert.equal(normalizeOptionInput('Close'), 'c')
  assert.equal(normalizeOptionInput('半径'), 'r')
  assert.equal(normalizeOptionInput('矩形'), 'r')
  assert.equal(normalizeOptionInput('rect'), 'r')
  assert.equal(normalizeOptionInput('p'), 'p')
  assert.equal(normalizeOptionInput('polar'), 'p')
  assert.equal(normalizeOptionInput('环形'), 'p')
  assert.deepEqual(
    resolveCommandInput('c', { sessionActive: true, toolOptions: ['c', 'u'], lastPoint: [0, 0] }),
    { kind: 'option', option: 'c' },
  )
  assert.deepEqual(
    resolveCommandInput('d', { sessionActive: true, toolOptions: ['d'], lastPoint: [10, 10] }),
    { kind: 'option', option: 'd' },
  )
  assert.deepEqual(
    resolveCommandInput('5000', { sessionActive: true, lastPoint: [0, 0] }),
    { kind: 'number', value: 5000 },
  )
  assert.deepEqual(
    resolveCommandInput('45', { sessionActive: true, acceptsNumber: true }),
    { kind: 'number', value: 45 },
  )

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
