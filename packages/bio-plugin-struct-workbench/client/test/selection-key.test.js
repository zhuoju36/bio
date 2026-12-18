/**
 * 选择签名的 id 列表键（`selection-key.js`）：与 `join(',')` 同语义，
 * 同一数组只 join 一次；长度变化 / 换数组会重算。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { idListKey } from '../selection-key.js'

test('idListKey：与 join 同语义，非数组为空串', () => {
  assert.equal(idListKey([1, 2, 3]), '1,2,3')
  assert.equal(idListKey([]), '')
  assert.equal(idListKey(undefined), '')
  assert.equal(idListKey(null), '')
  assert.equal(idListKey('1,2'), '')
})

test('idListKey：同一数组复用，长度变化 / 换数组后重算', () => {
  const ids = [4, 5]
  assert.equal(idListKey(ids), '4,5')
  assert.equal(idListKey(ids), '4,5')
  ids.push(6)
  assert.equal(idListKey(ids), '4,5,6', '同一对象长度变了必须重算')
  assert.equal(idListKey([7, 8]), '7,8', '新数组各自计算')
})
