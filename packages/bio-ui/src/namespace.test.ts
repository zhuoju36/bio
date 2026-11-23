import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LEGACY_PREFIX, isNamespacedId, normalizeNamespacedId } from './namespace.ts'

test('命名空间：<plugin-id>.<name> 与多段 id 均合法', () => {
  assert.equal(isNamespacedId('struct-workbench.results'), true)
  assert.equal(isNamespacedId('ai.chat'), true)
  assert.equal(isNamespacedId('a.b.c'), true)
  assert.equal(normalizeNamespacedId('struct-workbench.results'), 'struct-workbench.results')
})

test('命名空间：缺点的老 id 自动加 legacy. 前缀并告警（不抛错）', () => {
  const warnings: string[] = []
  const id = normalizeNamespacedId('struct-workbench-model-tree', {
    kind: '面板 id',
    warn: (message) => warnings.push(message),
  })

  assert.equal(id, `${LEGACY_PREFIX}struct-workbench-model-tree`)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /struct-workbench-model-tree/)
  assert.match(warnings[0]!, /<plugin-id>\.<name>/)
})

test('命名空间：空 id / 只有空白 → 抛可操作的错误', () => {
  assert.throws(() => normalizeNamespacedId(''), /不能为空/)
  assert.throws(() => normalizeNamespacedId('   '), /不能为空/)
})

test('命名空间：有点但格式坏（.x / x. / a..b / 含空白）→ 抛错', () => {
  assert.throws(() => normalizeNamespacedId('.hidden'), /<plugin-id>\.<name>/)
  assert.throws(() => normalizeNamespacedId('trailing.'), /<plugin-id>\.<name>/)
  assert.throws(() => normalizeNamespacedId('a..b'), /<plugin-id>\.<name>/)
  assert.throws(() => normalizeNamespacedId('a b.c'), /空白/)
  assert.throws(() => normalizeNamespacedId(' a.b'), /空白/)
})

test('命名空间：isNamespacedId 对畸形输入不抛异常', () => {
  // 插件是 JS，可能传非字符串；检查函数必须报"不合法"而不是 TypeError
  assert.equal(isNamespacedId(42 as unknown as string), false)
  assert.equal(isNamespacedId(null as unknown as string), false)
  assert.equal(isNamespacedId(''), false)
  assert.equal(isNamespacedId('.'), false)
  assert.equal(isNamespacedId('a.'), false)
})
