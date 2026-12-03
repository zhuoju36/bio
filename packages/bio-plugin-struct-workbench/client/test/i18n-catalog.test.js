/**
 * 词条表自检：中英成对 + 占位符一致。
 *
 * 为什么单独一个测试：`translate('en-US', key)` 缺词条时会**回退中文**，
 * 界面上看起来"只是没翻"，测试里也不会失败。这里直接检查两边 key 集合，
 * 让"只加中文、忘了英文"在 CI 就红。
 *
 * 占位符同理：英文漏了 `{value}` 时 formatMessage 只会留下原文里的花括号，
 * 用户看到 `actual -1` 变成 `actual {value}`——必须在词条层面钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { structMessages } from '../../../bio-plugin-struct/client/messages.js'
import { workbenchMessages } from '../messages.js'

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g

function keysOf(messages) {
  return Object.keys(messages['zh-CN']).sort()
}

function placeholdersOf(text) {
  return new Set([...String(text).matchAll(PLACEHOLDER)].map((match) => match[1]))
}

for (const [name, messages] of [
  ['workbench', workbenchMessages],
  ['struct', structMessages],
]) {
  test(`词条表 ${name}：中英 key 集合一致`, () => {
    assert.deepEqual(keysOf(messages), Object.keys(messages['en-US']).sort(), `${name} 缺少成对词条`)
  })

  test(`词条表 ${name}：同一 key 的中英占位符集合一致`, () => {
    for (const key of keysOf(messages)) {
      assert.deepEqual(
        [...placeholdersOf(messages['en-US'][key])].sort(),
        [...placeholdersOf(messages['zh-CN'][key])].sort(),
        `${name}/${key} 的中英占位符不一致`,
      )
    }
  })
}

test('荷载页「定义」分组词条：load-definition 中英都在，旧 load-style / cases-combos 已清理', () => {
  const key = 'workbench.group.load-definition'
  const zh = workbenchMessages['zh-CN'][key]
  const en = workbenchMessages['en-US'][key]
  assert.equal(zh, '定义')
  assert.equal(en, 'Definition')
  // 样式 / 工况 / 组合合并成一个「定义」组后，旧组名不能留在 catalog 里
  // 变成没人用的孤儿。
  for (const removed of ['workbench.group.load-style', 'workbench.group.cases-combos']) {
    assert.equal(workbenchMessages['zh-CN'][removed], undefined, `${removed} 应已删除`)
    assert.equal(workbenchMessages['en-US'][removed], undefined, `${removed} 的英文也应删除`)
  }
})

test('术语 P2：旧构件角色词条已删除（ADR-0028 只保留 frame/surface/solid）', () => {
  const removedWorkbench = [
    'workbench.generate.column',
    'workbench.generate.beam',
    'workbench.generate.slab',
    'workbench.generate.column-fixed',
    'workbench.generate.only-with-slabs',
  ]
  for (const key of removedWorkbench) {
    assert.equal(workbenchMessages['zh-CN'][key], undefined, `${key} 应已删除`)
    assert.equal(workbenchMessages['en-US'][key], undefined, `${key} 的英文也应删除`)
  }
  const removedStruct = [
    'struct.viewport.delete-shell-none',
    'struct.viewport.delete-shell-done',
    'struct.viewport.delete-shell-partial',
    'struct.viewport.delete-shell-dangling',
    'struct.viewport.delete-kind.shell',
    'struct.viewport.menu.delete-shell',
  ]
  for (const key of removedStruct) {
    assert.equal(structMessages['zh-CN'][key], undefined, `${key} 应已删除`)
    assert.equal(structMessages['en-US'][key], undefined, `${key} 的英文也应删除`)
  }
})

test('术语 P2：新维度词条成对存在（框架/面/体块 + 面行为）', () => {
  for (const key of [
    'workbench.frame',
    'workbench.surface',
    'workbench.solid',
    'workbench.surfaceBehavior',
    'workbench.surfaceBehavior.shell',
    'workbench.surfaceBehavior.plate',
    'workbench.surfaceBehavior.membrane',
    'workbench.surfaceBehavior.none',
    'workbench.properties.surfaceBehavior.title',
    'workbench.properties.solid.element',
    'workbench.properties.solid.vertices',
    'workbench.properties.solid.section-na',
    'workbench.properties.solid.hinged',
    'workbench.properties.solid.boundary',
    'workbench.tree.solid-element',
    'workbench.generate.vertical-frame',
    'workbench.generate.horizontal-frame',
    'workbench.generate.surface',
    'workbench.generate.frame-base-fixed',
    'workbench.generate.only-with-surfaces',
  ]) {
    assert.equal(typeof workbenchMessages['zh-CN'][key], 'string', `缺中文词条 ${key}`)
    assert.equal(typeof workbenchMessages['en-US'][key], 'string', `缺英文词条 ${key}`)
  }
  for (const key of [
    'struct.model.member',
    'struct.group.members',
    'struct.viewport.delete-surface-none',
    'struct.viewport.delete-surface-done',
    'struct.viewport.delete-kind.surface',
    'struct.viewport.menu.delete-surface',
  ]) {
    assert.equal(typeof structMessages['zh-CN'][key], 'string', `缺中文词条 ${key}`)
    assert.equal(typeof structMessages['en-US'][key], 'string', `缺英文词条 ${key}`)
  }
})

test('术语 P2：通用词条值里不再出现结构角色词（梁/柱/墙/桁架/支撑/基础/楼板/板墙）', () => {
  // 面行为名「板」（plate）是刚度行为，不是结构角色（ADR-0028 §一允许），
  // 因此这里只禁整词与"板/墙""楼板"这类角色用法。
  const forbidden = /(梁|柱|墙|桁架|支撑|基础|楼板|板\/墙)/
  for (const [name, messages] of [
    ['workbench', workbenchMessages],
    ['struct', structMessages],
  ]) {
    for (const [key, value] of Object.entries(messages['zh-CN'])) {
      assert.doesNotMatch(value, forbidden, `${name}/${key} 的通用文案仍含角色词：${value}`)
    }
  }
})

test('荷载三入口：命令标题 / 类型名中英成对，旧「线荷载 / 集中力」通用词条已清理', () => {
  const pairs = [
    ['workbench.load.apply.nodal', '节点荷载', 'Nodal load'],
    ['workbench.load.apply.frame', '框架荷载', 'Frame load'],
    ['workbench.load.apply.surface', '面荷载', 'Surface load'],
    ['workbench.load.type.nodal', '节点荷载', 'Nodal load'],
    ['workbench.load.type.frame', '框架荷载', 'Frame load'],
    ['workbench.load.type.surface', '面荷载', 'Surface load'],
  ]
  for (const [key, zh, en] of pairs) {
    assert.equal(workbenchMessages['zh-CN'][key], zh, `${key} 中文`)
    assert.equal(workbenchMessages['en-US'][key], en, `${key} 英文`)
  }
  // 类型锁定的只读说明也必须是成对词条（不在硬编码中文里漂移）。
  for (const key of ['workbench.loads.type-locked', 'workbench.loads.type-locked-hint']) {
    assert.equal(typeof workbenchMessages['zh-CN'][key], 'string', `缺中文词条 ${key}`)
    assert.equal(typeof workbenchMessages['en-US'][key], 'string', `缺英文词条 ${key}`)
  }
  // 旧的通用空列表文案已由按类型的 no-compatible.* 取代，不能留孤儿。
  assert.equal(workbenchMessages['zh-CN']['workbench.loads.no-compatible-members'], undefined)
  assert.equal(workbenchMessages['en-US']['workbench.loads.no-compatible-members'], undefined)
  // 用户可见名称统一：位置说明不再出现「线荷载 / 集中力」。
  assert.doesNotMatch(workbenchMessages['zh-CN']['workbench.loads.line-local-only'], /线荷载/)
  assert.match(workbenchMessages['zh-CN']['workbench.loads.line-local-only'], /框架荷载/)
  // 底栏荷载表的「类型」列也统一成同一套名称（不是只剩对话框新）。
  assert.equal(workbenchMessages['zh-CN']['workbench.tables.nodal-load'], '节点荷载')
  assert.equal(workbenchMessages['zh-CN']['workbench.line-load'], '框架荷载')
  assert.equal(workbenchMessages['zh-CN']['workbench.area-load'], '面荷载')
  assert.equal(workbenchMessages['en-US']['workbench.tables.nodal-load'], 'Nodal load')
  assert.equal(workbenchMessages['en-US']['workbench.line-load'], 'Frame load')
  assert.equal(workbenchMessages['en-US']['workbench.area-load'], 'Surface load')
})

test('P14：S2K 命令标题改成「导入S2K / 导出S2K」，中英同步且不再写 SAP2000', () => {
  const pairs = [
    ['workbench.file.importS2k', '导入S2K', 'Import S2K'],
    ['workbench.file.exportS2k', '导出S2K', 'Export S2K'],
  ]
  for (const [key, zh, en] of pairs) {
    assert.equal(workbenchMessages['zh-CN'][key], zh, `${key} 中文`)
    assert.equal(workbenchMessages['en-US'][key], en, `${key} 英文`)
    assert.doesNotMatch(workbenchMessages['zh-CN'][key], /SAP2000/)
    assert.doesNotMatch(workbenchMessages['en-US'][key], /SAP2000/)
  }
})

test('P14：面显示「半透」词条中英成对，设置说明也提到半透', () => {
  assert.equal(structMessages['zh-CN']['struct.surface.translucent'], '半透')
  assert.equal(structMessages['en-US']['struct.surface.translucent'], 'Translucent')
  assert.match(structMessages['zh-CN']['struct.settings.surfaceModeHelp'], /半透/)
  assert.match(structMessages['en-US']['struct.settings.surfaceModeHelp'], /translucent/i)
})
