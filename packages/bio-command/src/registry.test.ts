import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CommandRegistrationError,
  createCommandRegistry,
  evaluateCommandAvailability,
} from './index.ts'

function isRegistrationError(
  code: CommandRegistrationError['code'],
): (error: unknown) => boolean {
  return (error: unknown): boolean => {
    assert.ok(error instanceof CommandRegistrationError, '应抛 CommandRegistrationError')
    assert.equal(error.code, code)
    return true
  }
}

test('注册：重复 id（大小写不敏感）报 duplicate-id', () => {
  const registry = createCommandRegistry()
  registry.register({ id: 'cad3d.geo.line', title: '直线', aliases: ['l'] })

  assert.throws(
    () => registry.register({ id: 'CAD3D.GEO.LINE', title: '重复' }),
    isRegistrationError('duplicate-id'),
  )
  assert.equal(registry.size, 1)
})

test('注册：别名冲突与“别名 vs 命令 id”冲突都报 alias-conflict', () => {
  const registry = createCommandRegistry()
  registry.register({ id: 'cad3d.geo.line', title: '直线', aliases: ['l'] })

  assert.throws(
    () => registry.register({ id: 'cad3d.geo.polyline', title: '多段线', aliases: ['l'] }),
    isRegistrationError('alias-conflict'),
  )
  assert.throws(
    () => registry.register({ id: 'l', title: '把别名当 id' }),
    isRegistrationError('alias-conflict'),
  )
  assert.throws(
    () => registry.register({ id: 'cad3d.geo.arc', title: '圆弧', aliases: ['cad3d.geo.line'] }),
    isRegistrationError('alias-conflict'),
  )
  assert.equal(registry.size, 1)
})

test('别名：trim + 小写归一化，别名等于自身 id 时忽略', () => {
  const registry = createCommandRegistry()
  registry.register({
    id: 'Cad.Line',
    title: '直线',
    aliases: ['  L  ', 'line', 'Cad.Line', ''],
  })

  const viaAlias = registry.resolve(' l ')
  assert.equal(viaAlias.kind, 'found')
  assert.equal(viaAlias.viaAlias, true)
  assert.equal(viaAlias.command?.id, 'Cad.Line')

  const viaId = registry.resolve('cad.line')
  assert.equal(viaId.kind, 'found')
  assert.equal(viaId.viaAlias, false)

  assert.deepEqual([...(registry.aliasMap()).entries()], [
    ['l', 'Cad.Line'],
    ['line', 'Cad.Line'],
  ])
})

test('注销：删除命令与别名，可重新注册', () => {
  const registry = createCommandRegistry()
  registry.register({ id: 'cad3d.geo.line', title: '直线', aliases: ['l'] })

  assert.equal(registry.unregister(' cad3d.geo.line '), true)
  assert.equal(registry.unregister('cad3d.geo.line'), false)
  assert.equal(registry.resolve('l').kind, 'unknown')
  assert.equal(registry.size, 0)

  registry.register({ id: 'cad3d.geo.line', title: '直线（重新注册）', aliases: ['l'] })
  assert.equal(registry.resolve('l').command?.title, '直线（重新注册）')
})

test('注册：空 id / 空白 id / 空 title / 含空白别名都报 invalid-definition', () => {
  const registry = createCommandRegistry()
  assert.throws(() => registry.register({ id: '', title: 'x' }), isRegistrationError('invalid-definition'))
  assert.throws(
    () => registry.register({ id: 'a b', title: 'x' }),
    isRegistrationError('invalid-definition'),
  )
  assert.throws(
    () => registry.register({ id: 'a', title: '   ' }),
    isRegistrationError('invalid-definition'),
  )
  assert.throws(
    () => registry.register({ id: 'a', title: 'x', aliases: ['a b'] }),
    isRegistrationError('invalid-definition'),
  )
  assert.equal(registry.size, 0)
})

test('可用性：静态 false 需要禁用原因，可用时原因归一为 null', () => {
  const registry = createCommandRegistry()
  registry.register({
    id: 'cad3d.locked',
    title: '未就绪命令',
    availability: { available: false, reason: '三维内核未就绪。' },
  })
  registry.register({
    id: 'cad3d.ready',
    title: '就绪命令',
    availability: { available: true, reason: '不该显示的原因' },
  })

  const locked = registry.get('cad3d.locked')
  assert.equal(locked?.available, false)
  assert.equal(locked?.disabledReason, '三维内核未就绪。')

  const ready = registry.get('cad3d.ready')
  assert.equal(ready?.available, true)
  assert.equal(ready?.disabledReason, null)

  const fallback = evaluateCommandAvailability(false)
  assert.equal(fallback.available, false)
  assert.notEqual(fallback.reason, null)
})

test('可用性：惰性函数每次 list 重新求值；函数抛错降级为不可用', () => {
  const registry = createCommandRegistry()
  let ready = false
  registry.register({
    id: 'cad3d.dynamic',
    title: '动态命令',
    availability: () => ready,
  })
  registry.register({
    id: 'cad3d.broken',
    title: '坏可用性',
    availability: () => {
      throw new Error('状态服务不可用')
    },
  })

  assert.equal(registry.get('cad3d.dynamic')?.available, false)
  assert.equal(registry.get('cad3d.broken')?.available, false)
  assert.match(registry.get('cad3d.broken')?.disabledReason ?? '', /状态服务不可用/)

  ready = true
  assert.equal(registry.get('cad3d.dynamic')?.available, true)
})

test('分组：按声明顺序、组内命令顺序、未声明分组排最后', () => {
  const registry = createCommandRegistry({
    groups: [
      { id: 'edit', label: '编辑', order: 2 },
      { id: 'draw', label: '绘制', order: 1 },
    ],
  })
  registry.register({ id: 'edit.move', title: '移动', group: 'edit', order: 2 })
  registry.register({ id: 'edit.copy', title: '复制', group: 'edit', order: 1 })
  registry.register({ id: 'draw.line', title: '直线', group: 'draw' })
  registry.register({ id: 'util.ping', title: '心跳' })
  registry.register({ id: 'future.x', title: '未来命令', group: 'future' })

  assert.deepEqual(
    registry.list().map((entry) => entry.id),
    ['draw.line', 'edit.copy', 'edit.move', 'util.ping', 'future.x'],
  )
  assert.equal(registry.get('edit.copy')?.groupLabel, '编辑')
  assert.equal(registry.get('future.x')?.groupLabel, null)

  assert.deepEqual(
    registry.groups().map((group) => [group.id, group.label, group.declared]),
    [
      ['draw', '绘制', true],
      ['edit', '编辑', true],
      ['future', 'future', false],
    ],
  )
})

test('分组：重复声明报 duplicate-group', () => {
  assert.throws(
    () =>
      createCommandRegistry({
        groups: [
          { id: 'draw', label: '绘制' },
          { id: 'draw', label: '重复' },
        ],
      }),
    isRegistrationError('duplicate-group'),
  )
})

test('批量注册：整体校验，冲突时一条都不提交', () => {
  const registry = createCommandRegistry()
  registry.register({ id: 'a', title: '已有' })

  assert.throws(
    () =>
      registry.registerAll([
        { id: 'b', title: '新命令' },
        { id: 'A', title: '与已有冲突' },
      ]),
    isRegistrationError('duplicate-id'),
  )
  assert.equal(registry.size, 1)
  assert.equal(registry.get('b'), null)

  const added = registry.registerAll([
    { id: 'b', title: '新命令', aliases: ['bb'] },
    { id: 'c', title: '另一条' },
  ])
  assert.deepEqual(
    added.map((entry) => entry.id),
    ['b', 'c'],
  )
  assert.equal(registry.resolve('bb').command?.id, 'b')
})

test('批量注册：批次内重复 id / 别名也报错且不提交', () => {
  const registry = createCommandRegistry()
  assert.throws(
    () =>
      registry.registerAll([
        { id: 'b', title: '一' },
        { id: 'b', title: '二' },
      ]),
    isRegistrationError('duplicate-id'),
  )
  assert.throws(
    () =>
      registry.registerAll([
        { id: 'b', title: '一', aliases: ['x'] },
        { id: 'c', title: '二', aliases: ['x'] },
      ]),
    isRegistrationError('alias-conflict'),
  )
  assert.equal(registry.size, 0)
})

test('resolve：空输入/未知 token 有明确 kind，不抛异常', () => {
  const registry = createCommandRegistry()
  assert.deepEqual(registry.resolve('   '), {
    kind: 'empty',
    command: null,
    viaAlias: false,
  })
  assert.deepEqual(registry.resolve('nope'), {
    kind: 'unknown',
    command: null,
    viaAlias: false,
  })
})
