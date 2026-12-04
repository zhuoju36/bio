/**
 * `parseEntityIdList` 的契约测试。
 *
 * 这个函数被四类入口共用（构件 joints / 编组 jointIds / 连接两端 / 变换目标），
 * 所以这里钉的是**共性决策点**：空数组、非法项、存在性、重复策略、个数检查的
 * 先后顺序。各入口自己的错误码 / 文案由调用点测试覆盖，不在这里重复。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseEntityIdList } from './entity-ids.ts'
import type { EntityIdListOptions } from './entity-ids.ts'

/** 用字符串问题描述，断言 helper 只负责"发现什么"，不关心错误类型。 */
function parse(
  raw: unknown,
  extra: Partial<EntityIdListOptions<string>> = {},
): ReturnType<typeof parseEntityIdList<string>> {
  return parseEntityIdList<string>(raw, {
    field: 'ids',
    onNotArray: (value) => `not-array:${JSON.stringify(value)}`,
    onInvalid: (value, index) => `invalid:${index}:${JSON.stringify(value)}`,
    ...extra,
  })
}

test('parseEntityIdList：非数组 / 空数组 / 非正整数逐项定位', () => {
  assert.deepEqual(parse(undefined), { ok: false, issues: ['not-array:undefined'] })
  assert.deepEqual(parse([]), { ok: false, issues: ['not-array:[]'] })

  const parsed = parse([1, '2', 0, 3.5, -1, 4])
  assert.equal(parsed.ok, false)
  if (parsed.ok) return
  assert.deepEqual(parsed.issues, [
    'invalid:1:"2"',
    'invalid:2:0',
    'invalid:3:3.5',
    'invalid:4:-1',
  ])
  // 一次列全，不因前一项非法就停；合法项不混进 ok 路径。
  assert.equal('ids' in parsed, false)
})

test('parseEntityIdList：存在性按输入顺序点名，重复引用未存在 id 也逐项报', () => {
  const parsed = parse([2, 99, 99], {
    exists: (id) => id !== 99,
    onMissing: (id, index) => `missing:${index}:${id}`,
  })
  assert.deepEqual(parsed, {
    ok: false,
    issues: ['missing:1:99', 'missing:2:99'],
  })
})

test('parseEntityIdList：去重 + 升序（编组集合语义）', () => {
  const parsed = parse([3, 1, 3, 2], { duplicates: 'dedupe' })
  assert.deepEqual(parsed, { ok: true, ids: [1, 2, 3] })
})

test('parseEntityIdList：重复即拒绝（变换目标"一个对象只能出现一次"）', () => {
  const parsed = parse([1, 2, 1], {
    duplicates: 'reject',
    onDuplicate: (id, index) => `duplicate:${index}:${id}`,
  })
  assert.deepEqual(parsed, { ok: false, issues: ['duplicate:2:1'] })
})

test('parseEntityIdList：默认保留原序与重复（构件 joints 仍按端点顺序）', () => {
  assert.deepEqual(parse([2, 1, 2]), { ok: true, ids: [2, 1, 2] })
})

test('parseEntityIdList：allowEmpty 让编组把空数组交给"整组为空"的统一判定', () => {
  assert.deepEqual(parse([], { allowEmpty: true }), { ok: true, ids: [] })
})

test('parseEntityIdList：exactLength 的个数检查排在存在性之前（连接两端）', () => {
  const parsed = parse([1, 99, 100], {
    exists: (id) => id === 1,
    exactLength: 2,
    onMissing: (id, index) => `missing:${index}:${id}`,
    onLength: (ids) => `length:${ids.join(',')}`,
  })
  assert.deepEqual(parsed, { ok: false, issues: ['length:1,99,100'] })

  // 个数正确时才逐项点名不存在的引用。
  const dangling = parse([1, 99], {
    exists: (id) => id === 1,
    exactLength: 2,
    onMissing: (id, index) => `missing:${index}:${id}`,
    onLength: (ids) => `length:${ids.join(',')}`,
  })
  assert.deepEqual(dangling, { ok: false, issues: ['missing:1:99'] })
})
