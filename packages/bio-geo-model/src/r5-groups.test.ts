/**
 * R5：删对象时组/选择集成员级联清理。
 *
 * 组不是对象引用（`refsOf` 不覆盖），但成员 id 必须存在；如果不清理，删一个
 * 已编组对象会让后续 `#commit` 的整份文档校验失败。语义与 Rhino 一致：
 * 删对象 = 从组/选择集里消失，组本身保留。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { emptyArchDocument } from '@building-in-one/bio-geo'
import type { ArchDocument } from '@building-in-one/bio-geo'

import { GeoStore } from './store.ts'

function documentWithGroups(): ArchDocument {
  const empty = emptyArchDocument()
  return {
    ...empty,
    counters: { ...empty.counters, point: 2, curve: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 0, 0] },
      { kind: 'line', id: 'cv-1', layerId: 'ly-1', start: [0, 0, 0], end: [1, 0, 0] },
    ],
    groups: [
      { id: 'grp-1', name: 'Bracket', objectIds: ['pt-1', 'cv-1'] },
      { id: 'grp-2', name: 'Other', objectIds: ['pt-2'] },
    ],
    selectionSets: [{ id: 'sel-1', name: 'Preset', objectIds: ['pt-1', 'pt-2'] }],
  }
}

test('deleteObject：从组/选择集里摘掉成员，组本身保留', () => {
  const store = new GeoStore(documentWithGroups())
  store.deleteObject('pt-1')
  const document = store.document
  assert.deepEqual(document.groups, [
    { id: 'grp-1', name: 'Bracket', objectIds: ['cv-1'] },
    { id: 'grp-2', name: 'Other', objectIds: ['pt-2'] },
  ])
  assert.deepEqual(document.selectionSets, [
    { id: 'sel-1', name: 'Preset', objectIds: ['pt-2'] },
  ])
  // 一次 delete = 一条 undo；撤销后成员关系完整回来。
  store.undo()
  assert.deepEqual(store.document.groups, documentWithGroups().groups)
})

test('runTransaction 批量删除：同一删除集合里其余成员也一并摘掉', () => {
  const store = new GeoStore(documentWithGroups())
  store.runTransaction([{ op: 'delete', ids: ['pt-1', 'cv-1'] }])
  const document = store.document
  assert.deepEqual(document.groups?.[0]?.objectIds, [])
  assert.deepEqual(document.selectionSets?.[0]?.objectIds, ['pt-2'])
  assert.equal(document.objects.length, 1)
})
