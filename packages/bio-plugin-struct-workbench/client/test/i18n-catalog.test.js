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

test('定义页分组词条：workbench.group.load-style 中英都在，旧 load-definition 已清理', () => {
  const key = 'workbench.group.load-style'
  const zh = workbenchMessages['zh-CN'][key]
  const en = workbenchMessages['en-US'][key]
  assert.equal(zh, '荷载样式')
  assert.equal(en, 'Load styles')
  // 旧分组「荷载定义」随荷载页的重复入口一起删除：词条不能留在 catalog 里
  // 变成没人用的孤儿。
  assert.equal(workbenchMessages['zh-CN']['workbench.group.load-definition'], undefined)
  assert.equal(workbenchMessages['en-US']['workbench.group.load-definition'], undefined)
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
    'workbench.properties.solid-not-implemented',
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
