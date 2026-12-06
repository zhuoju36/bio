/**
 * R6：`/api/geo/groups` 与 `/api/geo/selection-sets` 的 HTTP 契约。
 *
 * 重点不是 CRUD 本身，而是三条会写坏文档的边界：
 *  1. 组/选择集写必须是**一条 undo**（动作数组共享一次 #commit）；
 *  2. 成员缺失/重名整批零写入（422，文档与历史都不变）；
 *  3. `clearLegacyObjectIds` 与组写原子完成（旧 style.group 迁移不产生两条历史）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { after, test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import type { ArchDocument, GeoObjectDef } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

interface HistoryView {
  canUndo: boolean
  canRedo: boolean
  depth: number
  undoLabel?: string
}

const tempDirs: string[] = []

function makeService(): GeoService {
  const dir = mkdtempSync(join(tmpdir(), 'r6-geo-groups-'))
  tempDirs.push(dir)
  return createGeoService({ dataDir: dir })
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function documentOf(response: GeoApiResponse): ArchDocument {
  const value = response.body['document']
  assert.ok(value !== undefined, '成功响应必须带 document')
  return value as ArchDocument
}

function historyOf(response: GeoApiResponse): HistoryView {
  const value = response.body['history']
  assert.ok(value !== undefined, '响应必须带 history')
  return value as HistoryView
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = document.objects.find((object) => object.id === id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

function errorOf(response: GeoApiResponse): Record<string, unknown> {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object')
  return value as Record<string, unknown>
}

function seed(service: GeoService): { pt1: string; pt2: string } {
  const response = service.createBatch({
    objects: [
      { kind: 'point', point: [0, 0, 0], style: { group: '旧编组' } },
      { kind: 'point', point: [1, 0, 0] },
    ],
  })
  assert.equal(response.status, 200)
  const ids = response.body['ids']
  assert.ok(Array.isArray(ids) && ids.length === 2)
  return { pt1: ids[0] as string, pt2: ids[1] as string }
}

test('groups：创建/改名/删除一次动作数组 = 一条 undo，响应带 full document', () => {
  const service = makeService()
  const { pt1, pt2 } = seed(service)
  const created = service.groupBatch({
    actions: [{ op: 'create', name: '结构组', objectIds: [pt1, pt2] }],
  })
  assert.equal(created.status, 200)
  let document = documentOf(created)
  assert.deepEqual(document.groups, [
    { id: 'grp-1', name: '结构组', objectIds: [pt1, pt2] },
  ])
  assert.deepEqual(created.body['created'], ['grp-1'])
  assert.equal(historyOf(created).depth, 2)

  const renamed = service.groupBatch({
    actions: [
      { op: 'update', id: 'grp-1', name: '改名组' },
      { op: 'create', name: '第二组', objectIds: [pt1] },
    ],
  })
  assert.equal(renamed.status, 200)
  document = documentOf(renamed)
  assert.deepEqual(
    document.groups?.map((group) => group.name),
    ['改名组', '第二组'],
  )
  assert.equal(historyOf(renamed).depth, 3)

  const deleted = service.groupBatch({ actions: [{ op: 'delete', id: 'grp-1' }] })
  assert.equal(deleted.status, 200)
  assert.deepEqual(
    documentOf(deleted).groups?.map((group) => group.id),
    ['grp-2'],
  )
})

test('groups：clearLegacyObjectIds 与组写同一条 undo', () => {
  const service = makeService()
  const { pt1 } = seed(service)
  const response = service.groupBatch({
    actions: [{ op: 'create', name: '旧编组', objectIds: [pt1] }],
    clearLegacyObjectIds: [pt1],
  })
  assert.equal(response.status, 200)
  const document = documentOf(response)
  assert.equal(objectOf(document, pt1).style?.group, '')
  assert.equal(historyOf(response).depth, 2)
})

test('groups：成员缺失/重名 → 422 整批零写入；坏形状 → 400', () => {
  const service = makeService()
  const { pt1 } = seed(service)
  const before = service.state()
  const beforeDocument = documentOf(before)

  const missing = service.groupBatch({
    actions: [
      { op: 'create', name: '合法', objectIds: [pt1] },
      { op: 'create', name: '缺成员', objectIds: ['pt-404'] },
    ],
  })
  assert.equal(missing.status, 422)
  assert.match(String(errorOf(missing)['message']), /geo|不存在|pt-404/)
  assert.deepEqual(documentOf(service.state()), beforeDocument)

  const duplicate = service.groupBatch({
    actions: [
      { op: 'create', name: '同名', objectIds: [pt1] },
      { op: 'create', name: '同名', objectIds: [pt1] },
    ],
  })
  assert.equal(duplicate.status, 422)
  assert.equal(documentOf(service.state()).groups, undefined)

  const badShape = service.groupBatch({ actions: [{ op: 'create', name: 'x' }] })
  assert.equal(badShape.status, 400)
  assert.equal(errorOf(badShape)['code'], 'geo-invalid-parameter')

  const empty = service.groupBatch({ actions: [] })
  assert.equal(empty.status, 400)
})

test('selection-sets：创建/改名/删除，成员口径与组一致', () => {
  const service = makeService()
  const { pt1, pt2 } = seed(service)
  const created = service.selectionSetBatch({
    actions: [{ op: 'create', name: '屋面', objectIds: [pt1, pt2] }],
  })
  assert.equal(created.status, 200)
  let document = documentOf(created)
  assert.deepEqual(document.selectionSets, [
    { id: 'sel-1', name: '屋面', objectIds: [pt1, pt2] },
  ])
  assert.equal(historyOf(created).depth, 2)

  const updated = service.selectionSetBatch({
    actions: [{ op: 'update', id: 'sel-1', objectIds: [pt1] }],
  })
  assert.equal(updated.status, 200)
  document = documentOf(updated)
  assert.deepEqual(document.selectionSets?.[0]?.objectIds, [pt1])

  const deleted = service.selectionSetBatch({ actions: [{ op: 'delete', id: 'sel-1' }] })
  assert.equal(deleted.status, 200)
  assert.deepEqual(documentOf(deleted).selectionSets, [])
})
