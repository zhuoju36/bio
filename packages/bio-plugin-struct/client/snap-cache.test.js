/**
 * 点画候选缓存：**只在几何/文档引用变化时重建**。
 *
 * 性能修复的验收点之一是"缓存命中不重建、几何变化后重建"，所以这里用
 * 收集函数的调用次数做断言，而不是只看返回值——返回同一份数组也可能是
 * 每次重新收集出来的，那样 mousemove 的分配成本并没有省掉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSnapCandidateCache } from './snap-cache.js'

/** 最小来源形状：缓存不解释内容，只比较 `nodes` / `document` 两个引用。 */
function source(nodes, document) {
  return { nodes, document }
}

test('缓存命中：同一组数组引用反复 get 只收集一次', () => {
  let calls = 0
  const cache = createSnapCandidateCache({
    collect: () => {
      calls += 1
      return [{ kind: 'node', point: [0, 0, 0], ref: {} }]
    },
  })
  const nodes = [{ id: 1, coords: [0, 0, 0] }]
  const document = { joints: [], members: [] }
  const first = cache.get(source(nodes, document))
  // 新对象、但两个来源引用相同：仍然是缓存命中（视口每次都新建这个字面量）。
  const second = cache.get(source(nodes, document))
  assert.equal(calls, 1, '同一组来源引用必须只收集一次')
  assert.equal(first, second, '命中时返回同一份候选数组')
  assert.equal(cache.buildCount, 1)
  assert.equal(cache.cached, true)
})

test('几何/文档变化：来源数组引用一变就重建一次', () => {
  let calls = 0
  const cache = createSnapCandidateCache({
    collect: () => {
      calls += 1
      return []
    },
  })
  const nodes = []
  const document = { joints: [], members: [] }
  cache.get(source(nodes, document))
  assert.equal(calls, 1)
  cache.get(source([], document))
  assert.equal(calls, 2, '结点数组换引用之后必须重建')
  cache.get(source(nodes, { ...document }))
  assert.equal(calls, 3, '文档换引用之后必须重建')
})

test('invalidate：主动失效后下一次 get 重建；连续失效不重复计数', () => {
  let calls = 0
  const cache = createSnapCandidateCache({
    collect: () => {
      calls += 1
      return []
    },
  })
  const nodes = []
  const document = { joints: [], members: [] }
  cache.get(source(nodes, document))
  cache.invalidate()
  assert.equal(cache.cached, false)
  cache.invalidate()
  assert.equal(cache.invalidations, 1, '已经空了再失效不该累加')
  cache.get(source(nodes, document))
  assert.equal(calls, 2)
  assert.equal(cache.buildCount, 2)
})

test('畸形来源：缺字段 / null 都交给收集函数，不抛异常', () => {
  const cache = createSnapCandidateCache({ collect: () => [] })
  assert.deepEqual(cache.get({}), [])
  assert.deepEqual(cache.get({ nodes: null, document: undefined }), [])
  assert.deepEqual(cache.get(), [])
})

test('缺少 collect：构造时抛错（避免静默拿到"永远空候选"的缓存）', () => {
  assert.throws(() => createSnapCandidateCache(), /需要 collect\(source\)/)
})
