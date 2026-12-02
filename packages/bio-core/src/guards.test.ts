import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isRecord } from './guards.ts'

test('isRecord：普通对象为 true；null / 数组 / 原始值 / 函数为 false', () => {
  assert.equal(isRecord({}), true)
  assert.equal(isRecord({ a: 1 }), true)
  // 类实例与 Date 也是"可按键读的对象"，守卫不做原型链判断。
  assert.equal(isRecord(new Date()), true)

  assert.equal(isRecord(null), false)
  assert.equal(isRecord(undefined), false)
  assert.equal(isRecord([]), false)
  assert.equal(isRecord([1, 2, 3]), false)
  assert.equal(isRecord('x'), false)
  assert.equal(isRecord(1), false)
  assert.equal(isRecord(true), false)
  assert.equal(isRecord(() => undefined), false)
})

test('isRecord：守卫只证明可按键读，不承诺字段存在', () => {
  const value: unknown = { kind: 'frame' }
  assert.equal(isRecord(value), true)
  if (isRecord(value)) {
    // 字段读取仍是 unknown：需要再套一层 typeof 收窄（这正是守卫的边界）。
    assert.equal(value['kind'], 'frame')
    assert.equal(value['missing'], undefined)
  }
})
