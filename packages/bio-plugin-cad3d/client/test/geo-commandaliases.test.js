/**
 * 自定义命令别名存储测试（P199）。
 *
 * 钉住的契约：
 *  - 名称统一小写、1–32、字符集受限；内置别名不可覆盖（给原因）；
 *  - 命令 id 由注入的 `commandExists` 校验，未知命令不落盘；
 *  - 坏 JSON 可恢复（下一次添加重建），坏条目跳过不拖垮整份列表；
 *  - 增删列/覆盖/幂等删除、合并时内置优先。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COMMANDLINE_ALIASES } from '../geo-commandline.js'
import {
  COMMAND_ALIAS_STORAGE_KEY,
  deleteCommandAlias,
  findCommandAlias,
  isValidCommandAliasName,
  listCommandAliases,
  mergeCommandAliases,
  normalizeCommandAliasName,
  resolveCommandAliasStorage,
  setCommandAlias,
} from '../geo-commandaliases.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value))
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map),
  }
}

const commandExists = (id) =>
  ['cad3d.geo.line', 'cad3d.geo.circle', 'cad3d.edit.copy', 'cad3d.cplane.status'].includes(id)

test('名称：1–32、小写规范化、字符集限制', () => {
  assert.equal(isValidCommandAliasName('myline'), true)
  assert.equal(isValidCommandAliasName('my_line-2'), true)
  assert.equal(isValidCommandAliasName('2d'), true)
  assert.equal(isValidCommandAliasName('MyLine'), true, '输入允许大写，规范化后存小写')
  assert.equal(normalizeCommandAliasName('  MyLine  '), 'myline')
  assert.equal(isValidCommandAliasName(''), false)
  assert.equal(isValidCommandAliasName('   '), false)
  assert.equal(isValidCommandAliasName('-myline'), false)
  assert.equal(isValidCommandAliasName('my line'), false)
  assert.equal(isValidCommandAliasName('别名'), false)
  assert.equal(isValidCommandAliasName('a'.repeat(32)), true)
  assert.equal(isValidCommandAliasName('a'.repeat(33)), false)
  assert.equal(normalizeCommandAliasName('a'.repeat(33)), null)
  assert.equal(resolveCommandAliasStorage(null), null)
  const injected = createMemoryStorage()
  assert.equal(resolveCommandAliasStorage(injected), injected)
})

test('增删列：新增/覆盖/排序/查找/幂等删除/持久化', () => {
  const storage = createMemoryStorage()
  assert.deepEqual(listCommandAliases(storage), { ok: true, aliases: [], skipped: 0 })

  const added = setCommandAlias(storage, 'myline', 'cad3d.geo.line', { commandExists })
  assert.equal(added.ok, true)
  assert.equal(added.name, 'myline')
  assert.equal(added.commandId, 'cad3d.geo.line')
  assert.equal(added.overwritten, false)
  assert.equal(added.recovered, false)

  const circled = setCommandAlias(storage, 'myc', 'cad3d.geo.circle', { commandExists })
  assert.equal(circled.ok, true)

  const list = listCommandAliases(storage)
  assert.equal(list.ok, true)
  assert.deepEqual(
    list.aliases.map((row) => row.name),
    ['myc', 'myline'],
    '按名称排序',
  )

  // 重新读同一 storage：模拟页面刷新后仍在。
  assert.deepEqual(listCommandAliases(storage).aliases.map((row) => row.name), ['myc', 'myline'])

  const overwritten = setCommandAlias(storage, 'MyLine', 'cad3d.edit.copy', { commandExists })
  assert.equal(overwritten.ok, true)
  assert.equal(overwritten.name, 'myline')
  assert.equal(overwritten.overwritten, true)
  assert.equal(overwritten.commandId, 'cad3d.edit.copy')

  const found = findCommandAlias(storage, 'MYLINE')
  assert.equal(found.ok, true)
  assert.equal(found.found, true)
  assert.deepEqual(found.alias, { name: 'myline', commandId: 'cad3d.edit.copy' })
  assert.deepEqual(findCommandAlias(storage, 'nope'), { ok: true, found: false })

  const removed = deleteCommandAlias(storage, 'myline')
  assert.deepEqual(removed, { ok: true, removed: true, name: 'myline' })
  assert.deepEqual(deleteCommandAlias(storage, 'nope'), {
    ok: true,
    removed: false,
    name: 'nope',
  })
  assert.deepEqual(listCommandAliases(storage).aliases.map((row) => row.name), ['myc'])
})

test('校验：内置别名冲突、非法名称、未知/空命令 id 都不落盘', () => {
  const storage = createMemoryStorage()
  for (const builtin of ['l', 'co', 'cplane', 'ze']) {
    const result = setCommandAlias(storage, builtin, 'cad3d.geo.line', { commandExists })
    assert.equal(result.ok, false, builtin)
    assert.match(result.message, /与内置别名冲突/, builtin)
    assert.ok(result.message.includes(COMMANDLINE_ALIASES[builtin]), builtin)
  }
  assert.deepEqual(listCommandAliases(storage).aliases, [])

  const badName = setCommandAlias(storage, 'my line', 'cad3d.geo.line', { commandExists })
  assert.equal(badName.ok, false)
  assert.match(badName.message, /1–32 位/)

  const tooLong = setCommandAlias(storage, 'a'.repeat(33), 'cad3d.geo.line', { commandExists })
  assert.equal(tooLong.ok, false)
  assert.match(tooLong.message, /最长 32/)

  const emptyId = setCommandAlias(storage, 'mine', '   ', { commandExists })
  assert.equal(emptyId.ok, false)
  assert.match(emptyId.message, /命令 id/)

  const unknown = setCommandAlias(storage, 'mine', 'cad3d.nope', { commandExists })
  assert.equal(unknown.ok, false)
  assert.match(unknown.message, /不存在/)
  assert.deepEqual(listCommandAliases(storage).aliases, [])
})

test('损坏 JSON：读取报原因，下一次添加重建（recovered），删不改坏数据', () => {
  const storage = createMemoryStorage()
  storage.setItem(COMMAND_ALIAS_STORAGE_KEY, '{"version":1,"aliases":')

  const list = listCommandAliases(storage)
  assert.equal(list.ok, false)
  assert.match(list.message, /损坏/)
  assert.deepEqual(list.aliases, [])
  assert.equal(findCommandAlias(storage, 'mine').ok, false)

  const recovered = setCommandAlias(storage, 'mine', 'cad3d.geo.line', { commandExists })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.recovered, true)
  assert.deepEqual(listCommandAliases(storage).aliases, [
    { name: 'mine', commandId: 'cad3d.geo.line' },
  ])
  const raw = storage.getItem(COMMAND_ALIAS_STORAGE_KEY)
  assert.deepEqual(JSON.parse(raw), { version: 1, aliases: { mine: 'cad3d.geo.line' } })

  // 删除遇到损坏数据：报原因，不擅自清空。
  const broken = createMemoryStorage()
  broken.setItem(COMMAND_ALIAS_STORAGE_KEY, 'not-json')
  const deleted = deleteCommandAlias(broken, 'mine')
  assert.equal(deleted.ok, false)
  assert.match(deleted.message, /损坏/)
  assert.equal(broken.getItem(COMMAND_ALIAS_STORAGE_KEY), 'not-json')
})

test('坏条目：非法名称/空 id/内置冲突跳过，命令 id 规范化为小写', () => {
  const storage = createMemoryStorage()
  storage.setItem(
    COMMAND_ALIAS_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      aliases: {
        good: 'CAD3D.GEO.LINE',
        l: 'cad3d.geo.circle',
        'bad name': 'cad3d.geo.line',
        empty: '',
      },
    }),
  )
  const list = listCommandAliases(storage)
  assert.equal(list.ok, true)
  assert.equal(list.skipped, 3)
  assert.deepEqual(list.aliases, [{ name: 'good', commandId: 'cad3d.geo.line' }])

  // 非对象 aliases 也按损坏处理。
  const brokenShape = createMemoryStorage()
  brokenShape.setItem(COMMAND_ALIAS_STORAGE_KEY, JSON.stringify({ version: 1, aliases: [] }))
  assert.equal(listCommandAliases(brokenShape).ok, false)
})

test('存储不可写/不可用时返回可读错误，不抛异常', () => {
  const failing = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError')
    },
  }
  const result = setCommandAlias(failing, 'mine', 'cad3d.geo.line', { commandExists })
  assert.equal(result.ok, false)
  assert.match(result.message, /写入自定义别名失败/)
  assert.match(result.message, /Quota/)
})

test('合并别名：内置优先、自定义追加、非法条目跳过', () => {
  const merged = mergeCommandAliases({
    myline: 'cad3d.geo.line',
    l: 'cad3d.geo.circle',
    'bad name': 'cad3d.geo.line',
    empty: '',
    upper: 'CAD3D.GEO.LINE',
  })
  assert.equal(merged.l, COMMANDLINE_ALIASES.l, '内置不可被覆盖')
  assert.equal(merged.myline, 'cad3d.geo.line')
  assert.equal(merged.upper, 'cad3d.geo.line', '命令 id 小写归一')
  assert.equal('bad name' in merged, false)
  assert.equal('empty' in merged, false)
  assert.equal(mergeCommandAliases(null).l, COMMANDLINE_ALIASES.l)
})
