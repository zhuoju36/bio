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
import { ICONS, iconOf } from '../client/icons.js'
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

test('注册表：icon 名都在 ICONS 里有真实图形（不会落到占位方框）', () => {
  for (const [id, entry] of Object.entries(COMMANDS)) {
    assert.ok(
      Object.hasOwn(ICONS, entry.icon),
      `${id} 的 icon 名 ${entry.icon} 不在 ICONS 里（会画出占位方框）`,
    )
    assert.equal(typeof ICONS[entry.icon], 'string', `${entry.icon} 图标应为 SVG 字符串`)
    assert.match(ICONS[entry.icon], /^<svg /, `${entry.icon} 图标应为内联 SVG`)
  }
  // 标注/文字样式四枚图标必须齐全且互相可区分（管理与"当前样式"不能共图）。
  const styleIcons = ['dimStyle', 'dimStyleCurrent', 'textStyle', 'textStyleCurrent']
  for (const name of styleIcons) {
    assert.ok(Object.hasOwn(ICONS, name), `缺少样式图标 ${name}`)
  }
  assert.equal(
    new Set(styleIcons.map((name) => ICONS[name])).size,
    styleIcons.length,
    '样式管理/当前样式图标不能共用同一图形',
  )
  // 未知 id 仍保留虚线方框兜底，与真实图标可区分。
  assert.match(iconOf('__missing__'), /stroke-dasharray="2 2"/)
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

test('ribbon：从注册表派生 4 个页签，可见条目恰好出现一次', () => {
  const tabs = buildRibbonTabs()
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['file', 'home', 'manage', 'layout', 'annotate'],
    '页签按 order 排序：文件(5) → 绘图(10) → 管理(15) → 布局(18) → 注释(19)',
  )
  const buttons = tabs.flatMap((tab) => tab.groups.flatMap((group) => group.buttons))
  const ids = buttons.map((button) => button.id)
  assert.equal(new Set(ids).size, ids.length, '按钮 id 不能重复')
  for (const [id, entry] of Object.entries(COMMANDS)) {
    assert.equal(ids.includes(id), entry.hidden !== true, `${id} 的出现与否与 hidden 不一致`)
  }
  for (const tab of tabs) {
    for (const group of tab.groups) {
      const known = RIBBON_GROUPS.find(
        (item) => item.id === group.id && item.tab === tab.id,
      )
      assert.ok(known !== undefined, `未知分组 ${tab.id}/${group.id}`)
      assert.ok(group.label.length > 0)
    }
  }
})

test('ribbon：绘图页（开始）与管���页分组齐全', () => {
  const home = buildRibbonTabs().find((tab) => tab.id === 'home')
  assert.ok(home !== undefined)
  const homeLabels = home.groups.map((group) => group.label)
  for (const expected of ['绘图', '修改', '特性', '剪贴板', '视图']) {
    assert.ok(homeLabels.includes(expected), `绘图页缺分组「${expected}」`)
  }
  const manage = buildRibbonTabs().find((tab) => tab.id === 'manage')
  assert.ok(manage !== undefined)
  assert.deepEqual(manage.groups.map((group) => group.label), ['图层', '编组', '块', '外部参照'])
  const block = manage.groups.find((group) => group.label === '块')
  assert.ok(block.buttons.length >= 2)
  assert.ok(block.buttons.every((button) => button.unavailable === undefined))
  assert.ok(block.buttons.some((button) => button.id === 'cmd:blockCreate'))
  assert.ok(block.buttons.some((button) => button.id === 'cmd:blockInsert'))
  const layer = manage.groups.find((group) => group.label === '图层')
  assert.ok(layer.buttons.some((button) => button.id === 'cmd:layerManager'))
  const group = manage.groups.find((group) => group.label === '编组')
  assert.ok(group.buttons.some((button) => button.id === 'cmd:groupCreate'))
})

test('捕捉/正交：已从功能区移到状态栏（hidden，但注册表仍在）', () => {
  for (const id of ['cmd:osnap', 'cmd:ortho', 'snap:endpoint', 'snap:nearest']) {
    assert.equal(COMMANDS[id].hidden, true, `${id} 应该 hidden（状态栏入口）`)
    assert.equal(COMMANDS[id].kind, 'toggle')
  }
})

test('ribbon：新增一个命令只需加注册表条目', () => {
  COMMANDS['cmd:__test__'] = {
    label: '测试命令',
    hint: '仅测试用',
    icon: 'select',
    tab: 'home',
    group: 'view',
    kind: 'immediate',
    run: () => ok('测试'),
  }
  try {
    const tabs = buildRibbonTabs()
    const home = tabs.find((tab) => tab.id === 'home')
    const view = home.groups.find((group) => group.id === 'view')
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
