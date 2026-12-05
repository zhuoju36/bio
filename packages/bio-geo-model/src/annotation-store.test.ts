/**
 * 注释对象的存储层测试（P216）：创建/更新/删除/撤销/保存打开。
 *
 * 重点不是逐字段覆盖，而是写闸门的**原子性**：
 *  - 一次 `createAnnotation` / `updateAnnotation` = 一条 undo，失败零写入；
 *  - 注释引用 point：移动点后 `resolveAnnotation` 跟随，删除点受引用保护；
 *  - `counters.annotation` 跨保存/打开稳定，老文档缺计数打开后从 an-1 起编。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  documentStats,
  findGeoObject,
  nextGeoObjectId,
  parseArchDocument,
  resolveAnnotation,
  serializeArchDocument,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type { ArchDocument, GeoObjectDef } from '@building-in-one/bio-geo'

import { GeoStore, GeoStoreError } from './store.ts'
import type { GeoStoreErrorCode } from './store.ts'

function expectStoreError(action: () => void, code: GeoStoreErrorCode): GeoStoreError {
  let caught: unknown
  try {
    action()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof GeoStoreError, `期望抛出 GeoStoreError(${code})`)
  assert.equal(caught.code, code)
  return caught
}

function objectOf(store: GeoStore, id: string): GeoObjectDef {
  const object = findGeoObject(store.document, id)
  assert.ok(object !== undefined, `文档应包含 ${id}`)
  return object
}

/** 四个点的公共夹具：尺寸测量 5 m、标高高程 3 m。 */
function seedPoints(store: GeoStore): {
  origin: string
  tip: string
  higher: string
  far: string
} {
  return {
    origin: store.createPoint([0, 0, 0]),
    tip: store.createPoint([3, 4, 0]),
    higher: store.createPoint([0, 0, 3]),
    far: store.createPoint([10, 10, 4]),
  }
}

test('createAnnotation 四类：共用 an-N 计数器，一次一条 undo，进入当前图层', () => {
  const store = new GeoStore()
  const { origin, tip, higher, far } = seedPoints(store)

  const dimension = store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
    precision: 2,
  })
  const label = store.createAnnotation({
    kind: 'text',
    position: higher,
    text: '入口',
    height: 0.5,
    rotation: 0.3,
  })
  const leader = store.createAnnotation({
    kind: 'leader',
    points: [origin, tip, higher],
    text: '详图 A',
    height: 0.25,
  })
  const level = store.createAnnotation({
    kind: 'level',
    point: far,
    textOverride: '±0.000',
    precision: 1,
  })

  assert.deepEqual([dimension, label, leader, level], ['an-1', 'an-2', 'an-3', 'an-4'])
  const document = store.document
  assert.deepEqual(document.counters, {
    point: 4,
    curve: 0,
    surface: 0,
    mesh: 0,
    annotation: 4,
    layer: 1,
    block: 0,
  })
  assert.equal(documentStats(document).annotations, 4)

  const dimensionDef = objectOf(store, dimension)
  assert.equal(dimensionDef.kind, 'linear-dimension')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.deepEqual(dimensionDef.offset, [0, 0, 1])
  assert.equal(dimensionDef.precision, 2)
  assert.equal(dimensionDef.layerId, 'ly-1')

  const labelDef = objectOf(store, label)
  if (labelDef.kind !== 'text') throw new Error('unreachable')
  assert.equal(labelDef.text, '入口')
  assert.equal(labelDef.height, 0.5)
  assert.equal(labelDef.rotation, 0.3)

  const leaderDef = objectOf(store, leader)
  if (leaderDef.kind !== 'leader') throw new Error('unreachable')
  assert.deepEqual(leaderDef.points, [origin, tip, higher])

  const levelDef = objectOf(store, level)
  if (levelDef.kind !== 'level') throw new Error('unreachable')
  assert.equal(levelDef.textOverride, '±0.000')

  // 4 个点 + 4 个注释 = 8 次写，每次一条 undo。
  assert.equal(store.history.depth, 8)
  assert.equal(store.history.undoLabel, '创建标注')
})

test('createAnnotation 失败零写入：缺引用/自测点/坏 offset 都不碰文档与历史', () => {
  const store = new GeoStore()
  const origin = store.createPoint([0, 0, 0])
  const before = serializeArchDocument(store.document)
  const depth = store.history.depth

  const missing = expectStoreError(
    () =>
      store.createAnnotation({
        kind: 'linear-dimension',
        start: origin,
        end: 'pt-9',
        offset: [0, 0, 1],
      }),
    'geo-invalid-document',
  )
  assert.ok(missing.issues?.some((issue) => issue.code === 'geo-ref-missing'))

  const selfMeasurement = expectStoreError(
    () =>
      store.createAnnotation({
        kind: 'linear-dimension',
        start: origin,
        end: origin,
        offset: [0, 0, 1],
      }),
    'geo-invalid-document',
  )
  assert.ok(selfMeasurement.issues?.some((issue) => issue.code === 'geo-annotation-invalid'))

  expectStoreError(
    () =>
      store.createAnnotation({
        kind: 'text',
        position: origin,
        text: 'A',
        height: 0,
      }),
    'geo-invalid-document',
  )

  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, depth)
})

test('updateAnnotation：字段白名单内逐类更新，尺寸/标高跟随锚点，每次一条 undo', () => {
  const store = new GeoStore()
  const { origin, tip, higher, far } = seedPoints(store)
  const dimension = store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
  })
  const label = store.createAnnotation({
    kind: 'text',
    position: higher,
    text: '入口',
    height: 0.5,
  })
  const leader = store.createAnnotation({
    kind: 'leader',
    points: [origin, tip],
    text: '详图',
    height: 0.25,
  })
  const level = store.createAnnotation({ kind: 'level', point: far })

  const depth = store.history.depth

  store.updateAnnotation(dimension, { end: far, offset: [0, 0, 2], precision: 1 })
  assert.equal(store.history.undoLabel, '更新线性尺寸')
  const dimensionDef = objectOf(store, dimension)
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.equal(dimensionDef.end, far)
  assert.deepEqual(dimensionDef.offset, [0, 0, 2])
  assert.equal(dimensionDef.precision, 1)
  const resolved = resolveAnnotation(store.document, dimensionDef)
  assert.equal(resolved?.measurement, Math.hypot(10, 10, 4))

  store.updateAnnotation(label, {
    position: far,
    text: '主入口',
    height: 0.8,
    rotation: 0,
  })
  assert.equal(store.history.undoLabel, '更新文字')
  const labelDef = objectOf(store, label)
  if (labelDef.kind !== 'text') throw new Error('unreachable')
  assert.equal(labelDef.position, far)
  assert.equal(labelDef.text, '主入口')
  assert.equal(labelDef.height, 0.8)
  // rotation: 0 必须保留，不能因为 `??` 被当成缺省丢掉。
  assert.equal(labelDef.rotation, 0)

  store.updateAnnotation(leader, { points: [origin, higher, far], text: '详图 B', height: 0.3 })
  assert.equal(store.history.undoLabel, '更新引线')
  const leaderDef = objectOf(store, leader)
  if (leaderDef.kind !== 'leader') throw new Error('unreachable')
  assert.deepEqual(leaderDef.points, [origin, higher, far])
  assert.equal(leaderDef.text, '详图 B')
  assert.equal(leaderDef.height, 0.3)

  store.updateAnnotation(level, { levelPoint: tip, textOverride: 'EL+3.000', precision: 0 })
  assert.equal(store.history.undoLabel, '更新标高')
  const levelDef = objectOf(store, level)
  if (levelDef.kind !== 'level') throw new Error('unreachable')
  assert.equal(levelDef.point, tip)
  assert.equal(levelDef.textOverride, 'EL+3.000')
  assert.equal(levelDef.precision, 0)

  assert.equal(store.history.depth, depth + 4)
})

test('updateAnnotation 白名单：跨 kind 字段 / 空补丁 / 非注释对象都拒绝且零写入', () => {
  const store = new GeoStore()
  const { origin, tip } = seedPoints(store)
  const dimension = store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
  })
  const text = store.createAnnotation({
    kind: 'text',
    position: origin,
    text: 'A',
    height: 0.2,
  })
  const before = serializeArchDocument(store.document)
  const depth = store.history.depth

  // position 属于 text，不属于 linear-dimension。
  expectStoreError(
    () => store.updateAnnotation(dimension, { position: tip }),
    'geo-invalid-patch',
  )
  // points 属于 leader，不属于 text。
  expectStoreError(
    () => store.updateAnnotation(text, { points: [origin, tip] }),
    'geo-invalid-patch',
  )
  expectStoreError(() => store.updateAnnotation(dimension, {}), 'geo-invalid-patch')
  expectStoreError(() => store.updateAnnotation(origin, { text: 'A' }), 'geo-not-found')

  assert.equal(serializeArchDocument(store.document), before)
  assert.equal(store.history.depth, depth)

  // 合法更新后 undo 一条就能回到更新前。
  store.updateAnnotation(dimension, { offset: [0, 1, 0] })
  assert.equal(store.history.depth, depth + 1)
  store.undo()
  assert.equal(serializeArchDocument(store.document), before)
})

test('移动被引用点后尺寸/包围盒跟随；注释删除保护与 force 级联在一次 undo 内', () => {
  const store = new GeoStore()
  const { origin, tip, higher } = seedPoints(store)
  const dimension = store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
    precision: 2,
  })
  const leader = store.createAnnotation({
    kind: 'leader',
    points: [origin, tip, higher],
    text: '详图',
    height: 0.25,
  })
  store.updatePoint(tip, { point: [6, 8, 0] })

  const dimensionDef = objectOf(store, dimension)
  const resolved = resolveAnnotation(store.document, dimensionDef)
  assert.equal(resolved?.measurement, 10)
  assert.equal(resolved?.text, '10.00')

  // pt-1 同时被尺寸与引线引用：无 force 拒绝，referrers 列出两条注释。
  const error = expectStoreError(() => store.deleteObject(origin), 'geo-in-use')
  assert.deepEqual(
    error.referrers?.map((object) => object.id).sort(),
    [dimension, leader].sort(),
  )

  const depth = store.history.depth
  const deleted = store.deleteObject(origin, { force: true }).deleted
  assert.deepEqual(deleted.slice().sort(), [dimension, leader, origin].sort())
  assert.equal(store.history.depth, depth + 1)
  assert.equal(findGeoObject(store.document, dimension), undefined)
  assert.equal(findGeoObject(store.document, leader), undefined)

  store.undo()
  assert.equal(store.history.depth, depth)
  assert.ok(findGeoObject(store.document, origin) !== undefined)
  assert.ok(findGeoObject(store.document, dimension) !== undefined)
})

test('保存/打开：注释与 counters.annotation 往返稳定，新建编号继续递增', () => {
  const store = new GeoStore()
  const { origin, tip, higher } = seedPoints(store)
  store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
    precision: 2,
  })
  store.createAnnotation({ kind: 'text', position: higher, text: '入口', height: 0.5 })
  store.createAnnotation({
    kind: 'leader',
    points: [origin, tip, higher],
    text: '详图',
    height: 0.25,
  })
  store.createAnnotation({ kind: 'level', point: tip, textOverride: '±0.000' })

  const saved = serializeArchDocument(store.document)
  const parsed = parseArchDocument(JSON.parse(saved))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.counters.annotation, 4)
  assert.equal(parsed.document.objects.filter((object) => object.id.startsWith('an-')).length, 4)

  const reopened = new GeoStore(parsed.document)
  const next = reopened.createAnnotation({
    kind: 'text',
    position: higher,
    text: '新文字',
    height: 0.3,
  })
  assert.equal(next, 'an-5')
  assert.equal(reopened.history.depth, 1)
})

test('旧版本文档被拒绝；当前版本缺 counters.annotation 由写闸门报错', () => {
  const store = new GeoStore()
  store.createPoint([0, 0, 0])
  const raw = JSON.parse(serializeArchDocument(store.document)) as Record<string, unknown>
  const counters = { ...(raw['counters'] as Record<string, number>) }
  delete counters['annotation']

  // 当前版本缺字段：校验/load 都拒绝，不静默补 0。
  assert.ok(
    validateArchDocument({ ...raw, version: 5, counters }).some(
      (issue) => issue.code === 'geo-counters-invalid',
    ),
  )
  const reopened = new GeoStore()
  expectStoreError(
    () => reopened.load({ ...raw, version: 5, counters } as unknown as ArchDocument),
    'geo-invalid-document',
  )
  // 旧版本（v4 缺 counters.annotation）同样直接拒绝。
  const parsed = parseArchDocument({ ...raw, version: 4, counters })
  assert.equal(parsed.ok, false)
  if (!parsed.ok) assert.equal(parsed.issues[0]?.code, 'geo-version-unsupported')
  // 编号不回收：缺计数按 0 兜底，新建注释从 an-1 起。
  assert.equal(nextGeoObjectId('text', { ...(raw['counters'] as object), annotation: 0 } as never), 'an-1')
})

test('批量 createObjects / updateObjects 支持注释，各只产生一条 undo', () => {
  const store = new GeoStore()
  const { origin, tip, higher } = seedPoints(store)

  const ids = store.createObjects([
    {
      kind: 'linear-dimension',
      start: origin,
      end: tip,
      offset: [0, 0, 1],
    },
    { kind: 'text', position: higher, text: '入口', height: 0.5 },
    { kind: 'leader', points: [origin, tip, higher], text: '详图', height: 0.25 },
    { kind: 'level', point: higher },
  ])
  assert.deepEqual(ids, ['an-1', 'an-2', 'an-3', 'an-4'])
  const afterCreate = store.history.depth
  assert.equal(afterCreate, 5)

  const updated = store.updateObjects([
    { id: 'an-1', patch: { offset: [0, 0, 2], precision: 1 } },
    { id: 'an-2', patch: { text: '主入口' } },
    { id: 'an-3', patch: { points: [origin, higher] } },
    { id: 'an-4', patch: { textOverride: 'EL±0.000' } },
  ])
  assert.deepEqual(updated, ['an-1', 'an-2', 'an-3', 'an-4'])
  assert.equal(store.history.depth, afterCreate + 1)

  const dimensionDef = objectOf(store, 'an-1')
  if (dimensionDef.kind !== 'linear-dimension') throw new Error('unreachable')
  assert.deepEqual(dimensionDef.offset, [0, 0, 2])
  assert.equal(dimensionDef.precision, 1)
})

test('assignLayer 注释对象：一次 undo，图层归属跟随', () => {
  const store = new GeoStore()
  const { origin, tip } = seedPoints(store)
  const annotation = store.createAnnotation({
    kind: 'linear-dimension',
    start: origin,
    end: tip,
    offset: [0, 0, 1],
  })
  const layer = store.createLayer({ name: '注释' })
  const depth = store.history.depth
  const assigned = store.assignLayer([annotation], layer)
  assert.deepEqual(assigned, [annotation])
  assert.equal(objectOf(store, annotation).layerId, layer)
  assert.equal(store.history.depth, depth + 1)

  store.undo()
  assert.equal(objectOf(store, annotation).layerId, 'ly-1')
})
