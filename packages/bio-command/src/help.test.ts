/**
 * 帮助/键位契约测试（P346，命令运行时 Phase 4）。
 *
 * 决策点：
 *  - 帮助内容只来自注册表条目（id/标题/别名/分组/可用性），库不保存命令表；
 *  - 搜索与补全共用同一套匹配等级（精确 → 前缀 → 包含，同级稳定）；
 *  - 键位表只有一份，2D/3D 的差异由调用方追加；
 *  - `?` 列表首行保持「命令（共 N 条…）」，既有验收脚本仍能识别。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  formatCommandDetail,
  formatCommandHelp,
  formatCommandKeymap,
  resolveCommandEntry,
  searchCommandEntries,
} from './help.ts'
import { createCommandRegistry } from './registry.ts'
import type { CommandDefinition } from './providers.ts'
import type { CommandListEntry } from './registry.ts'

function registryOf() {
  return createCommandRegistry({
    groups: [{ id: 'draw', label: '绘图', order: 0 }],
  })
}

function entriesOf(
  definitions: readonly CommandDefinition[],
): readonly CommandListEntry[] {
  const registry = registryOf()
  registry.registerAll(definitions)
  return registry.list()
}

test('帮助：内容来自注册表条目，含 id/标题/别名/分组/可用性', () => {
  const entries = entriesOf([
    { id: 'cad.line', title: '直线', aliases: ['l', 'line'], group: 'draw' },
    {
      id: 'cad.circle',
      title: '圆',
      aliases: ['c', 'circle'],
      group: 'tools',
      meta: { groupLabel: '工具' },
      availability: false,
    },
  ])
  const text = formatCommandHelp(entries, { footer: '键位：Enter 执行' })
  assert.match(text, /^命令（共 2 条，输入别名后回车）：/u)
  assert.match(text, /\[绘图\]/u)
  // 未在 options.groups 声明的分组用 meta.groupLabel 作展示标签。
  assert.match(text, /\[工具\]/u)
  assert.match(text, /l \/ line  /u)
  assert.match(text, /cad\.line/u)
  assert.match(text, /c \/ circle/u)
  assert.match(text, /不可用/u)
  assert.match(text, /键位：Enter 执行/u)
})

test('帮助：分组可关闭（搜索结果保持相关度顺序）', () => {
  const entries = entriesOf([
    { id: 'cad.line', title: '直线', aliases: ['l'], group: 'draw' },
    { id: 'cad.circle', title: '圆', aliases: ['c'], group: 'draw' },
  ])
  const text = formatCommandHelp(entries, { groups: false })
  assert.doesNotMatch(text, /\[绘图\]/u)
  assert.match(text, /l  /u)
})

test('帮助：空列表沿用旧文案', () => {
  assert.equal(formatCommandHelp([]), '没有匹配的命令。')
})

test('搜索：精确 → 前缀 → 包含，同级保持注册顺序', () => {
  const entries = entriesOf([
    { id: 'cad.line', title: '直线', aliases: ['l', 'line'], group: 'draw' },
    { id: 'cad.polyline', title: '多段线', aliases: ['pl', 'polyline'], group: 'draw' },
    { id: 'cad.layout', title: '布局', aliases: ['layout'], group: 'draw' },
  ])
  assert.deepEqual(
    searchCommandEntries(entries, 'line').map((entry) => entry.id),
    ['cad.line', 'cad.polyline'],
  )
  assert.deepEqual(
    searchCommandEntries(entries, 'l').map((entry) => entry.id),
    ['cad.line', 'cad.layout', 'cad.polyline'],
  )
  // 空查询返回全量并保持注册表顺序。
  assert.deepEqual(
    searchCommandEntries(entries, '').map((entry) => entry.id),
    ['cad.layout', 'cad.line', 'cad.polyline'],
  )
  assert.deepEqual(searchCommandEntries(entries, 'zzz'), [])
})

test('解析：完整 id / 别名精确匹配，大小写不敏感', () => {
  const entries = entriesOf([
    { id: 'cad.line', title: '直线', aliases: ['l'], group: 'draw' },
  ])
  assert.equal(resolveCommandEntry(entries, 'CAD.LINE')?.id, 'cad.line')
  assert.equal(resolveCommandEntry(entries, ' L ')?.id, 'cad.line')
  assert.equal(resolveCommandEntry(entries, 'li'), null)
  assert.equal(resolveCommandEntry(entries, ''), null)
})

test('详情：标题 + id + 别名 + 不可用原因（旧命令栏文案兼容）', () => {
  const entries = entriesOf([
    { id: 'cad3d.draw.line', title: '直线', aliases: ['l', 'line'], group: 'draw' },
  ])
  const line = entries[0]
  assert.ok(line !== undefined)
  assert.equal(
    formatCommandDetail(line),
    '直线（cad3d.draw.line）；别名：l / line',
  )
  const disabled = entriesOf([
    { id: 'cad.circle', title: '圆', aliases: ['c'], group: 'draw', availability: false },
  ])
  const disabledEntry = disabled[0]
  assert.ok(disabledEntry !== undefined)
  assert.match(formatCommandDetail(disabledEntry), /不可用：命令当前不可用/u)
})

test('键位：一份公共表覆盖 Enter/Esc/Tab/↑↓/Ctrl+L/?', () => {
  const text = formatCommandKeymap()
  for (const key of ['Enter', 'Esc', 'Tab', '↑/↓', 'Ctrl/⌘+L', '?']) {
    assert.ok(text.includes(key), `键位表缺少 ${key}`)
  }
  assert.match(text, /重复上一命令/u)
  // 分隔符可配，但默认两专业共用同一份。
  assert.equal(formatCommandKeymap({ separator: ' / ' }).includes('Enter 执行'), true)
})
