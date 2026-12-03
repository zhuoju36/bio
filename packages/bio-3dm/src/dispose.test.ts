import assert from 'node:assert/strict'
import { test } from 'node:test'

import { EmbindDisposer } from './dispose.ts'

/**
 * 释放收集器的行为钉在"去重 / 逆序 / 容错"三件事上：这三条任何一条错了，
 * 都会在实际 wasm 生命周期里变成 use-after-free 或内存泄漏。
 */
test('dispose：逆序释放、同一对象只删一次、删除抛错不中断其它对象', () => {
  const calls: string[] = []
  const a = { delete: () => calls.push('a') }
  const b = { delete: () => calls.push('b') }
  const broken = {
    delete: () => {
      calls.push('broken')
      throw new Error('instance already deleted')
    },
  }
  const disposer = new EmbindDisposer()
  assert.equal(disposer.track(a), a, 'track 原样返回对象')
  disposer.track(b)
  disposer.track(a)
  disposer.track(broken)
  assert.equal(disposer.size, 3, '重复 track 不重复计数')
  disposer.dispose()
  assert.deepEqual(calls, ['broken', 'b', 'a'], '逆序释放；抛错后继续释放其它对象')
  assert.equal(disposer.size, 0)
  disposer.dispose()
  assert.deepEqual(calls, ['broken', 'b', 'a'], '重复 dispose 是空操作')
})

test('track：null/原始值/没有 delete() 的对象原样返回，不登记', () => {
  const disposer = new EmbindDisposer()
  assert.equal(disposer.track(null), null)
  assert.equal(disposer.track(undefined), undefined)
  assert.equal(disposer.track(42), 42)
  const plain = { value: 1 }
  assert.equal(disposer.track(plain), plain)
  const array = [1, 2, 3]
  assert.equal(disposer.track(array), array)
  assert.equal(disposer.size, 0)
})
