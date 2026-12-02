import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  COMMAND_COMPLETION_LIMIT,
  completeCommandEntries,
  completeCommands,
  completionScore,
  completionValue,
  createCommandRegistry,
} from './index.ts'
import type { CommandRegistry } from './index.ts'

function fixture(): CommandRegistry {
  const registry = createCommandRegistry({
    groups: [
      { id: 'draw', label: '绘制', order: 1 },
      { id: 'edit', label: '编辑', order: 2 },
      { id: 'view', label: '视图', order: 3 },
    ],
  })
  registry.register({
    id: 'cad3d.geo.circle',
    title: '圆',
    aliases: ['c', 'circle'],
    group: 'draw',
    order: 1,
    description: '按圆心和半径画圆',
    icon: '○',
    meta: { kind: 'draw' },
  })
  registry.register({
    id: 'cad3d.geo.point',
    title: '点',
    aliases: ['p', 'point'],
    group: 'draw',
    order: 2,
  })
  registry.register({
    id: 'cad3d.geo.copy',
    title: '复制',
    aliases: ['co', 'copy'],
    group: 'edit',
    order: 1,
  })
  registry.register({
    id: 'cad3d.cplane.status',
    title: '工作平面',
    aliases: ['cp'],
    group: 'view',
    order: 1,
  })
  registry.register({ id: 'cad3d.noalias', title: '无别名命令', keywords: ['wk'] })
  registry.register({
    id: 'cad3d.locked',
    title: '锁定命令',
    aliases: ['lk'],
    availability: { available: false, reason: '内核未就绪。' },
  })
  return registry
}

test('补全：空输入默认不弹列表，all 返回全量', () => {
  const registry = fixture()
  assert.deepEqual(completeCommands(registry, ''), [])

  const all = completeCommands(registry, '', { all: true })
  assert.equal(all.length, registry.size)
  assert.deepEqual(
    all.map((item) => item.id),
    [
      'cad3d.geo.circle',
      'cad3d.geo.point',
      'cad3d.geo.copy',
      'cad3d.cplane.status',
      'cad3d.locked',
      'cad3d.noalias',
    ],
  )
})

test('补全：精确别名第一，前缀同级按注册顺序，输入含空白不弹', () => {
  const registry = fixture()
  const items = completeCommands(registry, 'c')
  assert.equal(items[0]?.value, 'c')
  assert.equal(items[0]?.id, 'cad3d.geo.circle')
  assert.deepEqual(
    items.slice(1, 3).map((item) => item.id),
    ['cad3d.geo.copy', 'cad3d.cplane.status'],
  )
  assert.deepEqual(completeCommands(registry, 'c '), [])
  assert.equal(completeCommands(registry, 'c').length, 6)
})

test('补全：标题/关键词命中，值回退到最短别名或命令 id', () => {
  const registry = fixture()

  const byTitle = completeCommands(registry, '工作')
  assert.deepEqual(
    byTitle.map((item) => [item.id, item.value, item.title]),
    [['cad3d.cplane.status', 'cp', '工作平面']],
  )

  const byKeyword = completeCommands(registry, 'wk')
  assert.deepEqual(
    byKeyword.map((item) => [item.id, item.value]),
    [['cad3d.noalias', 'cad3d.noalias']],
  )
})

test('补全：输入命令 id 前缀时回填 id，而不是退化成短别名', () => {
  const registry = fixture()
  const items = completeCommands(registry, 'cad3d.geo.poi')
  assert.deepEqual(
    items.map((item) => [item.id, item.value]),
    [['cad3d.geo.point', 'cad3d.geo.point']],
  )
})

test('补全：富候选字段齐全（title/aliases/kind/detail/icon/group/可用性）', () => {
  const registry = fixture()
  const item = completeCommands(registry, 'circle')[0]
  assert.ok(item !== undefined)
  assert.equal(item.id, 'cad3d.geo.circle')
  assert.equal(item.value, 'circle')
  assert.equal(item.label, 'circle')
  assert.equal(item.title, '圆')
  assert.deepEqual([...item.aliases], ['c', 'circle'])
  assert.equal(item.kind, 'draw')
  assert.equal(item.detail, '按圆心和半径画圆')
  assert.equal(item.icon, '○')
  assert.equal(item.group, 'draw')
  assert.equal(item.available, true)
  assert.equal(item.disabledReason, null)
})

test('补全：不可用命令默认带原因列出，availableOnly 过滤', () => {
  const registry = fixture()
  const all = completeCommands(registry, 'l')
  const locked = all.find((item) => item.id === 'cad3d.locked')
  assert.ok(locked !== undefined)
  assert.equal(locked.available, false)
  assert.equal(locked.disabledReason, '内核未就绪。')

  const availableOnly = completeCommands(registry, 'l', { availableOnly: true })
  assert.equal(
    availableOnly.some((item) => item.id === 'cad3d.locked'),
    false,
  )
})

test('补全：同级按 list() 顺序稳定排序（不随 id 字典序漂移）', () => {
  const registry = createCommandRegistry()
  // order 让 list() 顺序与 id 字典序相反：结果必须跟 list()，不是 id 排序。
  registry.register({ id: 'zzz', title: '后注册', aliases: ['aa'], order: 1 })
  registry.register({ id: 'aaa', title: '先注册', aliases: ['ab'], order: 2 })

  assert.deepEqual(
    completeCommands(registry, 'a').map((item) => item.id),
    ['zzz', 'aaa'],
  )
})

test('补全：limit 可配置，all 的默认上限高于交互上限', () => {
  const registry = createCommandRegistry()
  for (let index = 0; index < 12; index += 1) {
    registry.register({ id: `cmd.${index}`, title: `命令 ${index}` })
  }
  assert.equal(completeCommands(registry, 'cmd', { limit: 3 }).length, 3)
  assert.equal(completeCommands(registry, 'cmd').length, COMMAND_COMPLETION_LIMIT)
  assert.equal(completeCommands(registry, '', { all: true }).length, 12)
})

test('排序等级：别名精确 < id 精确 < 标题精确', () => {
  const registry = fixture()
  const circle = registry.get('cad3d.geo.circle')
  const point = registry.get('cad3d.geo.point')
  const cplane = registry.get('cad3d.cplane.status')
  assert.ok(circle !== null && point !== null && cplane !== null)

  assert.equal(completionScore(circle, 'c'), 0)
  assert.equal(completionScore(point, 'cad3d.geo.point'), 1)
  assert.equal(completionScore(cplane, '工作平面'), 2)
  assert.equal(completionScore(circle, 'irrelevant'), Number.POSITIVE_INFINITY)
})

test('回填值：最短匹配别名优先，其次 id 前缀，最后最短别名/id', () => {
  const registry = fixture()
  const point = registry.get('cad3d.geo.point')
  const cplane = registry.get('cad3d.cplane.status')
  assert.ok(point !== null && cplane !== null)

  assert.equal(completionValue(point, 'p'), 'p')
  assert.equal(completionValue(point, 'point'), 'point')
  assert.equal(completionValue(point, 'cad3d.geo.poi'), 'cad3d.geo.point')
  assert.equal(completionValue(cplane, 'zzz'), 'cp')
  assert.equal(completionValue(point, ''), 'p')
})

test('按条目补全：宿主按 provider 过滤后仍走同一套排序/回填', () => {
  const registry = fixture()
  const entries = registry.list().filter((entry) => entry.group === 'draw')
  const rows = completeCommandEntries(entries, 'c')
  // 只应返回 draw 组里匹配的命令；排序/回填与全局补全一致。
  assert.ok(rows.length > 0)
  assert.ok(rows.every((row) => row.group === 'draw'))
  const first = rows[0]
  assert.ok(first !== undefined)
  assert.equal(first.value, 'c')
  assert.equal(completeCommandEntries(entries, '').length, 0)
  assert.equal(completeCommandEntries([], 'c').length, 0)
})
