/**
 * 命令注册表的契约测试。
 *
 * 守两件事：
 *  1. 每个条目都完整（label/hint/icon/group/kind），否则 ribbon 会缺按钮或显示空；
 *  2. 点序工具的"需要几个点"在注册表与 tools.js 之间不漂移。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMANDS,
  RIBBON_GROUPS,
  buildRibbonTabs,
  hint,
  noChange,
  ok,
  requiredPointsOf,
  resultText,
} from '../client/commands.js'
import { TOOLS, requiredPoints } from '../client/tools.js'

const KINDS = new Set(['select', 'session', 'points', 'pointer', 'immediate', 'toggle'])

test('注册表：每个条目字段完整、kind 合法', () => {
  for (const [id, entry] of Object.entries(COMMANDS)) {
    assert.ok(entry.label.length > 0, `${id} 缺 label`)
    assert.ok(entry.hint.length > 0, `${id} 缺 hint`)
    assert.ok(entry.icon.length > 0, `${id} 缺 icon`)
    assert.ok(entry.group.length > 0, `${id} 缺 group`)
    assert.ok(KINDS.has(entry.kind), `${id} 的 kind 非法：${entry.kind}`)
  }
})

test('注册表：执行型条目都有 run，非执行型没有', () => {
  for (const [id, entry] of Object.entries(COMMANDS)) {
    if (['points', 'pointer', 'immediate'].includes(entry.kind)) {
      assert.equal(typeof entry.run, 'function', `${id} 是 ${entry.kind}，必须有 run`)
    } else {
      assert.equal(entry.run, undefined, `${id} 是 ${entry.kind}，不该有 run`)
    }
  }
})

test('注册表：开关型条目都有 get/set', () => {
  for (const [id, entry] of Object.entries(COMMANDS)) {
    if (entry.kind !== 'toggle') continue
    assert.equal(typeof entry.get, 'function', `${id} 缺少 get`)
    assert.equal(typeof entry.set, 'function', `${id} 缺少 set`)
  }
})

test('注册表：捕获/选择/会话型工具在 TOOLS 里都有定义', () => {
  for (const id of Object.keys(COMMANDS)) {
    if (!id.startsWith('tool:')) continue
    const toolId = id.slice('tool:'.length)
    assert.ok(TOOLS[toolId] !== undefined, `${id} 在 tools.js 里没有对应条目`)
  }
})

test('注册表：点序工具的 requiredPoints 与 tools.js 一致', () => {
  for (const [id, entry] of Object.entries(COMMANDS)) {
    if (entry.kind !== 'points') continue
    const toolId = id.slice('tool:'.length)
    assert.equal(requiredPointsOf(id), entry.points, `${id} 的 points 与注册表不符`)
    assert.equal(requiredPoints(toolId), entry.points, `${id} 的 points 与 tools.js 漂移了`)
  }
})

test('ribbon：从注册表派生，每个条目恰好出现一次', () => {
  const tabs = buildRibbonTabs()
  assert.equal(tabs.length, 1)
  const buttons = tabs[0].groups.flatMap((group) => group.buttons)
  const ids = buttons.map((button) => button.id)
  assert.equal(new Set(ids).size, ids.length, '按钮 id 不能重复')
  for (const id of Object.keys(COMMANDS)) {
    assert.ok(ids.includes(id), `${id} 没有出现在 ribbon 里`)
  }
  for (const group of tabs[0].groups) {
    assert.ok(RIBBON_GROUPS.some((item) => item.id === group.id), `未知分组 ${group.id}`)
    assert.ok(group.label.length > 0)
  }
})

test('ribbon：新增一个命令只需加注册表条目', () => {
  COMMANDS['cmd:__test__'] = {
    label: '测试命令',
    hint: '仅测试用',
    icon: 'select',
    group: 'view',
    kind: 'immediate',
    run: () => ok('测试'),
  }
  try {
    const tabs = buildRibbonTabs()
    const view = tabs[0].groups.find((group) => group.id === 'view')
    assert.ok(view.buttons.some((button) => button.id === 'cmd:__test__'))
  } finally {
    delete COMMANDS['cmd:__test__']
  }
})

test('Result：文案规则', () => {
  assert.equal(resultText(ok('已修剪')), '已修剪')
  assert.equal(resultText(noChange('这里不行')), '这里不行')
  assert.equal(resultText(hint('再点第二条')), '再点第二条')
  assert.equal(resultText({ changed: false }), '未执行')
  assert.equal(resultText({ changed: true }), '已完成')
})
