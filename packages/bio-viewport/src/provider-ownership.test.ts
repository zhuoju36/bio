/**
 * `ProviderOwnership`（Phase 5）单测：只关心 `dispose()` 的作用域语义。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createProviderOwnership } from './provider-ownership.ts'

test('按登记倒序释放（后建的对象先拆）', () => {
  const log: string[] = []
  const ownership = createProviderOwnership()
  ownership.add({ dispose: () => log.push('first') })
  ownership.add({ dispose: () => log.push('second') })
  ownership.add({ dispose: () => log.push('third') })
  assert.equal(ownership.size, 3)
  ownership.dispose()
  assert.deepEqual(log, ['third', 'second', 'first'])
  assert.equal(ownership.size, 0)
})

test('幂等：第二次 dispose 不重复释放', () => {
  let count = 0
  const ownership = createProviderOwnership()
  ownership.add({ dispose: () => (count += 1) })
  ownership.dispose()
  ownership.dispose()
  assert.equal(count, 1)
})

test('release：立即释放并摘掉；未登记对象返回 false', () => {
  let disposed = 0
  const resource = { dispose: () => (disposed += 1) }
  const ownership = createProviderOwnership()
  ownership.add(resource)
  assert.equal(ownership.release(resource), true)
  assert.equal(disposed, 1)
  assert.equal(ownership.size, 0)
  assert.equal(ownership.has(resource), false)
  assert.equal(ownership.release(resource), false)
  // 已摘掉的资源不会被 dispose() 二次释放。
  ownership.dispose()
  assert.equal(disposed, 1)
})

test('单个资源抛错不阻断其余资源释放，错误在全部释放后抛出', () => {
  const log: string[] = []
  const ownership = createProviderOwnership()
  ownership.add({ dispose: () => log.push('one') })
  ownership.add({
    dispose: () => {
      log.push('boom')
      throw new Error('贴图释放失败')
    },
  })
  ownership.add({ dispose: () => log.push('three') })
  assert.throws(() => ownership.dispose(), /贴图释放失败/)
  assert.deepEqual(log, ['three', 'boom', 'one'])
  assert.equal(ownership.disposed, true)
  assert.equal(ownership.size, 0)
})

test('销毁后 add 立即释放，不登记', () => {
  let disposed = 0
  const ownership = createProviderOwnership()
  ownership.dispose()
  ownership.add({ dispose: () => (disposed += 1) })
  assert.equal(disposed, 1)
  assert.equal(ownership.size, 0)
})
