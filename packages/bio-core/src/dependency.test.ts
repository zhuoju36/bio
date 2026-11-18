import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DependencyGraph } from './dependency.ts'

test('依赖图：失效沿依赖方向传递', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('result', 'stiffness')
  graph.dependOn('stiffness', 'section')

  graph.invalidate('section')

  assert.deepEqual(graph.affected(), ['section', 'stiffness', 'result'])
})

test('依赖图：受影响集合按拓扑序返回，依赖在前', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('c', 'a')
  graph.dependOn('b', 'a')
  graph.dependOn('c', 'b')

  graph.invalidate('a')
  const affected = graph.affected()

  assert.equal(affected.length, 3)
  assert.equal(affected[0], 'a', '根因应最先')
  assert.ok(affected.indexOf('b') < affected.indexOf('c'), 'b 应在 c 之前')
})

test('依赖图：多个失效根的并集', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('r1', 'x')
  graph.dependOn('r2', 'y')
  graph.invalidateMany(['x', 'y'])

  assert.deepEqual(new Set(graph.affected()), new Set(['x', 'y', 'r1', 'r2']))
})

test('依赖图：解除依赖后不再传递失效', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('result', 'stiffness')
  graph.undepend('result', 'stiffness')

  graph.invalidate('stiffness')
  assert.deepEqual(graph.affected(), ['stiffness'])
})

test('依赖图：移除节点会断开相关边', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('result', 'stiffness')
  graph.remove('stiffness')

  graph.invalidate('stiffness')
  assert.deepEqual(graph.affected(), ['stiffness'], '移除后不应再影响 result')
  assert.equal(graph.dependents('stiffness').length, 0)
})

test('依赖图：自依赖被拒绝', () => {
  const graph = new DependencyGraph<string>()
  assert.throws(() => graph.dependOn('a', 'a'), /自依赖/)
})

test('依赖图：存在环时显式失败而不是给出一个错误顺序', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('a', 'b')
  graph.dependOn('b', 'a')

  assert.equal(graph.hasCycle(), true)
  graph.invalidate('a')
  assert.throws(() => graph.affected(), /环/)
})

test('依赖图：无环时 hasCycle 为假', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('a', 'b')
  graph.dependOn('b', 'c')
  assert.equal(graph.hasCycle(), false)
})

test('依赖图：清除失效标记后 affected 为空', () => {
  const graph = new DependencyGraph<string>()
  graph.dependOn('result', 'stiffness')
  graph.invalidate('stiffness')
  assert.equal(graph.affected().length, 2)

  graph.clearInvalidation()
  assert.deepEqual(graph.affected(), [])
  assert.equal(graph.invalidatedCount, 0)
})

test('依赖图：孤立节点不受其它节点影响', () => {
  const graph = new DependencyGraph<string>()
  graph.add('lonely')
  graph.dependOn('a', 'b')

  graph.invalidate('b')
  const affected = graph.affected()

  assert.ok(affected.includes('b'), '失效源应在集合中')
  assert.ok(affected.includes('a'), 'a 依赖 b，因此 a 也失效')
  assert.ok(!affected.includes('lonely'), '孤立节点不受影响')
})
