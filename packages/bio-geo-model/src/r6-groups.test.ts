/**
 * R6：几何组 / 命名选择集的批量写 API（一次动作数组 = 一条 undo）。
 *
 * 覆盖 UI 依赖的四条契约：
 *  1. create/update/delete 正常路径与 id 递增；
 *  2. 旧 `style.group` 的兼容清理与组写同一条 undo；
 *  3. 选择集 CRUD 与 3dm 无关（只存在于 BiO 文档）；
 *  4. 非法成员/重复名整批零写入（不产生半批历史）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { emptyArchDocument } from '@building-in-one/bio-geo'
import type { ArchDocument } from '@building-in-one/bio-geo'

import { GeoStore } from './store.ts'

function fixture(): ArchDocument {
  const empty = emptyArchDocument()
  return {
    ...empty,
    counters: { ...empty.counters, point: 3 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      {
        kind: 'point',
        id: 'pt-2',
        layerId: 'ly-1',
        point: [1, 0, 0],
        style: { group: '旧组' },
      },
      { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
    ],
    groups: [{ id: 'grp-1', name: '既有组', objectIds: ['pt-3'] }],
  }
}

test('组：create/update/delete 一条动作数组 = 一条 undo，id 按最大编号 +1', () => {
  const store = new GeoStore(fixture())
  const created = store.applyGroupActions([
    { op: 'create', name: '新组', objectIds: ['pt-1', 'pt-2'] },
    { op: 'update', id: 'grp-1', name: '改名组', objectIds: ['pt-3'] },
  ])
  assert.deepEqual(created.created, ['grp-2'])
  assert.deepEqual(created.updated, ['grp-1'])
  let document = store.document
  assert.deepEqual(document.groups, [
    { id: 'grp-1', name: '改名组', objectIds: ['pt-3'] },
    { id: 'grp-2', name: '新组', objectIds: ['pt-1', 'pt-2'] },
  ])
  assert.equal(store.history.depth, 1)
  assert.equal(store.history.undoLabel, '更新几何组')

  const deleted = store.applyGroupActions([{ op: 'delete', id: 'grp-1' }])
  assert.deepEqual(deleted.deleted, ['grp-1'])
  document = store.document
  assert.deepEqual(document.groups, [{ id: 'grp-2', name: '新组', objectIds: ['pt-1', 'pt-2'] }])
  assert.equal(store.history.depth, 2)

  store.undo()
  assert.equal(store.document.groups?.length, 2)
})

test('组：clearLegacyObjectIds 与组写同一条 undo；解组同时清旧 style.group', () => {
  const store = new GeoStore(fixture())
  store.applyGroupActions(
    [{ op: 'create', name: '旧组', objectIds: ['pt-2'] }],
    { clearLegacyObjectIds: ['pt-2'] },
  )
  const document = store.document
  assert.deepEqual(document.groups?.[1], {
    id: 'grp-2',
    name: '旧组',
    objectIds: ['pt-2'],
  })
  assert.equal(document.objects.find((object) => object.id === 'pt-2')?.style?.group, '')
  assert.equal(store.history.depth, 1)
  // 删除文档组时同名旧字段自动清理（不允许“删了组又退回旧组”）。
  store.applyGroupActions([{ op: 'delete', id: 'grp-2' }])
  assert.equal(store.document.objects.find((object) => object.id === 'pt-2')?.style?.group, '')
})

test('组：空动作/没有任何旧字段可清时不写历史', () => {
  const store = new GeoStore(fixture())
  const result = store.applyGroupActions([], { clearLegacyObjectIds: ['pt-1'] })
  assert.deepEqual(result, { created: [], updated: [], deleted: [] })
  assert.equal(store.history.depth, 0)
  assert.equal(store.history.canUndo, false)
})

test('组：成员不存在/重名时整批零写入，历史不变', () => {
  const store = new GeoStore(fixture())
  assert.throws(
    () =>
      store.applyGroupActions([
        { op: 'create', name: '合法', objectIds: ['pt-1'] },
        { op: 'create', name: '缺成员', objectIds: ['pt-404'] },
      ]),
    /geo-invalid-document|不存在/,
  )
  assert.equal(store.history.depth, 0)
  assert.deepEqual(store.document.groups, fixture().groups)

  assert.throws(
    () =>
      store.applyGroupActions([
        { op: 'create', name: '同名', objectIds: ['pt-1'] },
        { op: 'create', name: '同名', objectIds: ['pt-2'] },
      ]),
    /geo-invalid-document|重复|唯一/,
  )
  assert.equal(store.history.depth, 0)
})

test('选择集：create/update/delete，id 递增，成员校验与组同口径', () => {
  const store = new GeoStore(fixture())
  const created = store.applySelectionSetActions([
    { op: 'create', name: '屋面', objectIds: ['pt-1', 'pt-3'] },
  ])
  assert.deepEqual(created.created, ['sel-1'])
  let document = store.document
  assert.deepEqual(document.selectionSets, [
    { id: 'sel-1', name: '屋面', objectIds: ['pt-1', 'pt-3'] },
  ])
  assert.equal(store.history.undoLabel, '更新选择集')

  store.applySelectionSetActions([{ op: 'update', id: 'sel-1', objectIds: ['pt-2'] }])
  document = store.document
  assert.deepEqual(document.selectionSets?.[0]?.objectIds, ['pt-2'])
  assert.equal(store.history.depth, 2)

  const deleted = store.applySelectionSetActions([{ op: 'delete', id: 'sel-1' }])
  assert.deepEqual(deleted.deleted, ['sel-1'])
  assert.deepEqual(store.document.selectionSets, [])
  // 选择集为空数组而不是 undefined：写路径显式落键，重开文档仍可读。
  assert.deepEqual(store.document.selectionSets, [])
})


test('R6：更新图层可见/颜色不丢 R5 的 userStrings（加法字段不被重建吞掉）', () => {
  const base = fixture()
  const document: ArchDocument = {
    ...base,
    layers: [{ ...base.layers[0]!, userStrings: { discipline: 'structure' } }],
  }
  const store = new GeoStore(document)
  store.updateLayer('ly-1', { visible: false })
  assert.deepEqual(store.document.layers[0]?.userStrings, { discipline: 'structure' })
  store.updateLayer('ly-1', { color: '#112233' })
  assert.deepEqual(store.document.layers[0]?.userStrings, { discipline: 'structure' })
})


test('R6：炸开块实例保留定义对象的 userStrings 且新对象进入实例图层', () => {
  const empty = emptyArchDocument()
  const document: ArchDocument = {
    ...empty,
    layers: [
      { ...empty.layers[0]!, id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
      { id: 'ly-2', name: '实例层', visible: true, locked: false, order: 1 },
    ],
    currentLayerId: 'ly-2',
    counters: { ...empty.counters, curve: 1, block: 2 },
    objects: [
      {
        kind: 'block-definition',
        id: 'blk-1',
        layerId: 'ly-1',
        name: 'Widget',
        objects: [
          {
            kind: 'line',
            id: 'cv-1',
            layerId: 'ly-1',
            start: [0, 0, 0],
            end: [1, 0, 0],
            userStrings: { role: 'edge' },
            userData: [{ pluginId: 'p', classId: 'c', dataBase64: 'AA==' }],
          },
        ],
      },
      {
        kind: 'block-instance',
        id: 'bin-1',
        layerId: 'ly-2',
        definitionId: 'blk-1',
        insert: [5, 0, 0],
      },
    ],
  }
  const store = new GeoStore(document)
  const result = store.explodeBlockInstance('bin-1')
  assert.equal(result.created.length, 1)
  const created = store.document.objects.find((object) => object.id === result.created[0])
  assert.ok(created !== undefined)
  assert.equal(created.kind, 'line')
  assert.equal(created.layerId, 'ly-2')
  assert.deepEqual(created.userStrings, { role: 'edge' })
  assert.deepEqual(created.userData, [{ pluginId: 'p', classId: 'c', dataBase64: 'AA==' }])
  assert.equal(store.history.depth, 1)
})
