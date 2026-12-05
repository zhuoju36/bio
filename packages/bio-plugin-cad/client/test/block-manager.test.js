/**
 * 块管理器的纯逻辑：清单统计、匿名过滤、搜索与排序。
 *
 * 这些数字直接决定管理器显示与"能不能删除"的判定，因此不依赖 DOM。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { blockRows, filterBlockRows, isAnonymousBlock } from '../block-manager.js'

const blocks = [
  { name: 'COLUMN', entities: [{ kind: 'line' }, { kind: 'line' }, { kind: 'line' }] },
  {
    name: 'BEAM',
    entities: [
      { kind: 'line' },
      { kind: 'insert', blockName: 'COLUMN' },
    ],
  },
  { name: 'UNUSED', entities: [{ kind: 'circle' }] },
  { name: '*U1', anonymous: true, entities: [{ kind: 'circle' }] },
  { name: '*U2', entities: [] },
]

const entities = [
  { kind: 'insert', blockName: 'COLUMN' },
  { kind: 'insert', blockName: 'COLUMN' },
  { kind: 'insert', blockName: 'BEAM' },
  { kind: 'line' },
]

test('块清单：统计图元数、顶层插入次数与嵌套引用', () => {
  const rows = blockRows(blocks, entities)
  const column = rows.find((row) => row.name === 'COLUMN')
  assert.deepEqual(
    {
      entityCount: column.entityCount,
      insertCount: column.insertCount,
      nestedCount: column.nestedCount,
      referenced: column.referenced,
      anonymous: column.anonymous,
    },
    { entityCount: 3, insertCount: 2, nestedCount: 1, referenced: true, anonymous: false },
    'COLUMN 被 2 个顶层插入 + BEAM 定义嵌套引用',
  )
  const beam = rows.find((row) => row.name === 'BEAM')
  assert.equal(beam.insertCount, 1)
  assert.equal(beam.nestedCount, 0)
  assert.equal(beam.referenced, true)
  const unused = rows.find((row) => row.name === 'UNUSED')
  assert.equal(unused.entityCount, 1)
  assert.equal(unused.referenced, false, '没有插入的块可被删除')
})

test('匿名块：anonymous 标记或 * 前缀都算匿名', () => {
  assert.equal(isAnonymousBlock({ name: '*U1' }), true)
  assert.equal(isAnonymousBlock({ name: 'X', anonymous: true }), true)
  assert.equal(isAnonymousBlock({ name: 'COLUMN' }), false)
  assert.equal(isAnonymousBlock(null), false)
  const rows = blockRows(blocks, entities)
  assert.equal(rows.find((row) => row.name === '*U1').anonymous, true)
  assert.equal(rows.find((row) => row.name === '*U2').anonymous, true, '* 前缀没有 anonymous 字段也算')
})

test('管理器过滤：匿名块默认隐藏，可勾选显示', () => {
  const rows = blockRows(blocks, entities)
  const hidden = filterBlockRows(rows)
  assert.deepEqual(hidden.map((row) => row.name), ['BEAM', 'COLUMN', 'UNUSED'])
  const shown = filterBlockRows(rows, { includeAnonymous: true })
  assert.deepEqual(shown.map((row) => row.name).sort(), ['*U1', '*U2', 'BEAM', 'COLUMN', 'UNUSED'])
})

test('管理器过滤：搜索名称/说明，排序支持数量降序', () => {
  const rows = blockRows(blocks, entities)
  const matched = filterBlockRows(rows, { query: 'col' })
  assert.deepEqual(matched.map((row) => row.name), ['COLUMN'], '搜索不区分大小写')
  assert.deepEqual(filterBlockRows(rows, { query: '不存在' }), [])

  assert.deepEqual(
    filterBlockRows(rows, { sortKey: 'entityCount', sortDir: 'desc' }).map((row) => row.name),
    ['COLUMN', 'BEAM', 'UNUSED'],
    'COLUMN 3 个图元、BEAM 2 个；排序按数值而不是嵌套后的总数',
  )
})

test('管理器过滤：按插入次数排序，未引用块排在最后', () => {
  const rows = blockRows(blocks, entities)
  const byInsert = filterBlockRows(rows, { sortKey: 'insertCount', sortDir: 'desc' })
  assert.deepEqual(byInsert.map((row) => row.name), ['COLUMN', 'BEAM', 'UNUSED'])
  const byReferenced = filterBlockRows(rows, { sortKey: 'referenced', sortDir: 'desc' })
  assert.deepEqual(byReferenced.at(-1).name, 'UNUSED')
})

test('畸形输入：缺 blocks/entities 不抛错，坏行被忽略', () => {
  assert.deepEqual(blockRows(undefined, undefined), [])
  const rows = blockRows([{ name: 'A' }, null], [null, { kind: 'insert' }])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].entityCount, 0)
  assert.equal(rows[0].insertCount, 0)
  assert.equal(rows[1].name, '')
})
