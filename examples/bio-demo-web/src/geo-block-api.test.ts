/**
 * 块定义 / 块实例（P237/B1）的 HTTP 契约测试：
 *
 * - `POST /api/geo/objects` 两种新 kind 的创建（含形状 400 / 语义 422 / 前置 404）；
 * - `PATCH /api/geo/update` 的块定义/实例字段白名单；
 * - `POST /api/geo/block/explode` 的一次事务与失败分档；
 * - 删除保护、保存/打开、批量创建、3dm 导出的 warning 兼容。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { after } from 'node:test'
import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { blockInstanceBounds, findGeoObject } from '@building-in-one/bio-geo'
import type { ArchDocument, GeoObjectDef, Vec3 } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

interface HistoryView {
  canUndo: boolean
  canRedo: boolean
  depth: number
  undoLabel?: string
  redoLabel?: string
}

const tempDirs: string[] = []

function makeService(): GeoService {
  const dir = mkdtempSync(join(tmpdir(), 'p237-geo-block-api-'))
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

function errorOf(response: GeoApiResponse): Record<string, unknown> {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object', '失败响应必须带 error 对象')
  return value as Record<string, unknown>
}

function createdId(response: GeoApiResponse): string {
  const value = response.body['id']
  assert.equal(typeof value, 'string')
  return value as string
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = findGeoObject(document, id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

/**
 * 一条直线：曲线统一后直线以 `nurbs-curve` + line 提示存储，服务端用
 * `lineToNurbs` 写成精确一次 NURBS（没有旧的 `line` kind 了）。
 */
function makeLine(service: GeoService): string {
  const response = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
  })
  assert.equal(response.status, 200)
  return createdId(response)
}

function makeDefinition(service: GeoService, line: string, name = '窗'): string {
  const response = service.create({ kind: 'block-definition', name, objects: [line] })
  assert.equal(response.status, 200)
  return createdId(response)
}

function assertVec(actual: Vec3 | undefined, expected: Vec3): void {
  assert.ok(actual !== undefined)
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Math.abs((actual[index] ?? 0) - (expected[index] ?? 0)) < 1e-9,
      `分量 ${index}：期望 ${expected[index]}，实际 ${actual[index]}`,
    )
  }
}

function instanceBoundsOf(document: ArchDocument, id: string): { min: Vec3; max: Vec3 } {
  const object = objectOf(document, id)
  assert.ok(object.kind === 'block-instance')
  const bounds = blockInstanceBounds(document, object)
  assert.ok(bounds !== undefined)
  return bounds
}

test('POST objects：块定义从现有对象复制几何，blk-N + 一条 undo', () => {
  const service = makeService()
  const line = makeLine(service)
  const response = service.create({ kind: 'block-definition', name: '窗', objects: [line] })
  assert.equal(response.status, 200)
  assert.equal(createdId(response), 'blk-1')
  const document = documentOf(response)
  assert.equal(document.counters.block, 1)
  const definition = objectOf(document, 'blk-1')
  assert.ok(definition.kind === 'block-definition')
  assert.equal(definition.name, '窗')
  assert.deepEqual(definition.objects.map((inner) => inner.id), ['cv-1'])
  assert.equal(historyOf(response).depth, 2)
  assert.equal(historyOf(response).undoLabel, '创建块定义')
})

test('POST objects：块实例 bin-N、insert/rotation/scale 落文档，包围盒可查', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const response = service.create({
    kind: 'block-instance',
    definitionId: definition,
    insert: [10, 0, 0],
    rotation: Math.PI / 2,
    scale: [2, 2, 2],
  })
  assert.equal(response.status, 200)
  assert.equal(createdId(response), 'bin-2')
  const document = documentOf(response)
  assert.equal(document.counters.block, 2)
  const instance = objectOf(document, 'bin-2')
  assert.ok(instance.kind === 'block-instance')
  assert.equal(instance.definitionId, definition)
  assert.equal(instance.rotation, Math.PI / 2)
  assert.deepEqual(instance.scale, [2, 2, 2])
  // 局部 [0,0]–[2,0] ×2 → [0,0]–[4,0]，旋转 90° → [0,0]–[0,4]。
  const bounds = instanceBoundsOf(document, 'bin-2')
  assertVec(bounds.min, [10, 0, 0])
  assertVec(bounds.max, [10, 4, 0])
})

test('POST objects：块形状错误 400（缺 name/objects、元素不是 id、多余字段），零写入', () => {
  const service = makeService()
  const line = makeLine(service)
  const cases: readonly unknown[] = [
    { kind: 'block-definition', objects: [line] },
    { kind: 'block-definition', name: '窗', objects: 'cv-1' },
    { kind: 'block-definition', name: '窗', objects: [42] },
    { kind: 'block-definition', name: '窗', objects: [line], layerId: 'ly-1' },
    { kind: 'block-instance', definitionId: 'blk-1', insert: [0, 0] },
    { kind: 'block-instance', definitionId: 'blk-1', insert: [0, 0, 0], scale: 'x' },
    { kind: 'block-instance', insert: [0, 0, 0] },
  ]
  for (const body of cases) {
    const response = service.create(body)
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(errorOf(response)['code'], 'geo-invalid-parameter')
  }
  assert.equal(service.state().body['document'] !== undefined, true)
  assert.equal(documentOf(service.state()).objects.length, 1)
})

test('POST objects：实例引用缺失定义 404；零缩放 422 且零写入', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const before = documentOf(service.state())

  const missing = service.create({ kind: 'block-instance', definitionId: 'blk-9', insert: [0, 0, 0] })
  assert.equal(missing.status, 404)
  assert.equal(errorOf(missing)['code'], 'geo-not-found')

  const zeroScale = service.create({
    kind: 'block-instance',
    definitionId: definition,
    insert: [0, 0, 0],
    scale: [1, 0, 1],
  })
  assert.equal(zeroScale.status, 422)
  const error = errorOf(zeroScale)
  assert.equal(error['code'], 'geo-invalid-document')
  const issues = error['issues'] as readonly { code: string }[]
  assert.ok(issues.some((issue) => issue.code === 'geo-block-instance-invalid'))
  assert.deepEqual(documentOf(service.state()), before)
})

test('PATCH update：块定义改名/重取几何；未知字段 400；实例 patch 更新变换', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const instanceResponse = service.create({ kind: 'block-instance', definitionId: definition, insert: [0, 0, 0] })
  assert.equal(instanceResponse.status, 200)
  const instance = createdId(instanceResponse)

  const rename = service.update({
    id: definition,
    patch: { name: '门', objects: [line] },
  })
  assert.equal(rename.status, 200)
  const renamed = objectOf(documentOf(rename), definition)
  assert.ok(renamed.kind === 'block-definition')
  assert.equal(renamed.name, '门')

  const unknown = service.update({ id: definition, patch: { definitionId: 'blk-1' } })
  assert.equal(unknown.status, 400)
  assert.equal(errorOf(unknown)['code'], 'geo-invalid-parameter')

  const moved = service.update({ id: instance, patch: { insert: [10, 0, 0], rotation: Math.PI / 2 } })
  assert.equal(moved.status, 200)
  const bounds = instanceBoundsOf(documentOf(moved), instance)
  assertVec(bounds.min, [10, 0, 0])
  assertVec(bounds.max, [10, 2, 0])
})

test('POST block/explode：一次事务替换实例、返回 created/deleted，undo 全量还原', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const instanceResponse = service.create({
    kind: 'block-instance',
    definitionId: definition,
    insert: [10, 0, 0],
    rotation: Math.PI / 2,
    scale: [2, 2, 2],
  })
  const instance = createdId(instanceResponse)
  const depth = historyOf(instanceResponse).depth

  const response = service.explodeBlock({ id: instance })
  assert.equal(response.status, 200)
  const document = documentOf(response)
  assert.equal(findGeoObject(document, instance), undefined)
  const created = response.body['created'] as readonly string[]
  const deleted = response.body['deleted']
  assert.equal(deleted, instance)
  assert.deepEqual(created, ['cv-2'])
  assert.deepEqual(response.body['warnings'], [])
  assert.equal(historyOf(response).depth, depth + 1)
  assert.equal(historyOf(response).undoLabel, '炸开块实例')
  const exploded = objectOf(document, 'cv-2')
  // 炸开对 NURBS 极点做精确仿射变换，primitive 提示被丢弃（几何仍是那条线）。
  assert.ok(exploded.kind === 'nurbs-curve')
  assert.deepEqual(exploded.controlPoints, [
    [10, 0, 0],
    [10, 4, 0],
  ])
  assert.equal(exploded.primitive, undefined)

  const undone = service.undo()
  assert.equal(undone.status, 200)
  assert.ok(findGeoObject(documentOf(undone), instance) !== undefined)
  assert.equal(findGeoObject(documentOf(undone), 'cv-2'), undefined)
})

test('POST block/explode：非等比缩放下 NURBS 精确、偏移曲线 422；未知 id 404；坏 body 400', () => {
  const service = makeService()
  const circleResponse = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 1 },
  })
  const circle = createdId(circleResponse)

  // NURBS 曲线在非等比缩放下精确：炸开 = 极点做仿射变换 + 丢弃 primitive。
  const definition = makeDefinition(service, circle, '圆')
  const instanceResponse = service.create({
    kind: 'block-instance',
    definitionId: definition,
    insert: [0, 0, 0],
    scale: [2, 1, 1],
  })
  const instance = createdId(instanceResponse)
  const expanded = service.explodeBlock({ id: instance })
  assert.equal(expanded.status, 200)
  const expandedId = (expanded.body['created'] as readonly string[])[0] ?? ''
  const expandedCurve = objectOf(documentOf(expanded), expandedId)
  assert.ok(expandedCurve.kind === 'nurbs-curve')
  assert.equal(expandedCurve.primitive, undefined, '仿射变换后提示过期，必须丢弃')
  // 圆的 4 个角点 (1,0)/(0,1)/(-1,0)/(0,-1) 只被 x 方向拉伸 2 倍
  // （控制点顺序：角点、切线交点交替，所以下标 0/2 是相邻两个角点）。
  assert.equal(expandedCurve.controlPoints.length, 8)
  assertVec(expandedCurve.controlPoints[0], [2, 0, 0])
  assertVec(expandedCurve.controlPoints[2], [0, 1, 0])

  // 偏移曲线的距离是标量：非等比缩放没有精确定义 → 422 geo-block-explode-failed。
  const offset = createdId(
    service.create({ kind: 'offset-curve', source: circle, distance: 0.5 }),
  )
  const offsetDefinition = makeDefinition(service, offset, '偏移圆')
  const offsetInstance = createdId(
    service.create({
      kind: 'block-instance',
      definitionId: offsetDefinition,
      insert: [0, 0, 0],
      scale: [2, 1, 1],
    }),
  )
  const failed = service.explodeBlock({ id: offsetInstance })
  assert.equal(failed.status, 422)
  assert.equal(errorOf(failed)['code'], 'geo-block-explode-failed')
  assert.match(String(errorOf(failed)['message']), /非等比缩放/)

  const missing = service.explodeBlock({ id: 'bin-99' })
  assert.equal(missing.status, 404)
  assert.equal(errorOf(missing)['code'], 'geo-not-found')

  assert.equal(service.explodeBlock({ id: 42 }).status, 400)
  assert.equal(service.explodeBlock({ id: offsetInstance, force: true }).status, 400)
})

test('删除保护：/delete 定义被实例引用 409 geo-in-use，带 referrers', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const instanceResponse = service.create({ kind: 'block-instance', definitionId: definition, insert: [0, 0, 0] })
  const instance = createdId(instanceResponse)

  const blocked = service.remove({ id: definition })
  assert.equal(blocked.status, 409)
  const error = errorOf(blocked)
  assert.equal(error['code'], 'geo-in-use')
  const referrers = error['referrers'] as readonly { id: string }[]
  assert.deepEqual(referrers.map((referrer) => referrer.id), [instance])
  // 实例本身可以删。
  const removed = service.remove({ id: instance })
  assert.equal(removed.status, 200)
  assert.equal(service.remove({ id: definition }).status, 200)
})

test('保存/打开：块定义、实例变换与计数器落盘往返；打开后历史清空', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  const instanceResponse = service.create({
    kind: 'block-instance',
    definitionId: definition,
    insert: [10, 0, 0],
    rotation: 0.25,
  })
  const instance = createdId(instanceResponse)
  const saved = service.save()
  assert.equal(saved.status, 200)

  const opened = service.open()
  assert.equal(opened.status, 200)
  const document = documentOf(opened)
  assert.equal(findGeoObject(document, definition)?.kind, 'block-definition')
  const boundsBefore = instanceBoundsOf(document, instance)
  assertVec(boundsBefore.min, [10, 0, 0])
  assert.deepEqual(historyOf(opened), { canUndo: false, canRedo: false, depth: 0 })
  // 重开后编号继续，不与已有 bin-N 撞车。
  const next = service.create({ kind: 'block-instance', definitionId: definition, insert: [0, 0, 0] })
  assert.equal(next.status, 200)
  assert.equal(createdId(next), 'bin-3')
})

test('批量创建：块定义 + 实例同批前向引用，一条 undo', () => {
  const service = makeService()
  const line = makeLine(service)
  const batch = service.createBatch({
    objects: [
      { kind: 'block-definition', name: '窗', objects: [line] },
      { kind: 'block-instance', definitionId: 'blk-1', insert: [5, 0, 0] },
    ],
  })
  assert.equal(batch.status, 200)
  const ids = batch.body['ids'] as readonly string[]
  assert.deepEqual(ids, ['blk-1', 'bin-2'])
  const depth = historyOf(batch).depth
  service.undo()
  assert.equal(historyOf(service.state()).depth, depth - 1)
  assert.equal(findGeoObject(documentOf(service.state()), 'blk-1'), undefined)
})

test('3dm 导出：块对象逐条 warning 而不是报错（映射后续再做）', () => {
  const service = makeService()
  const line = makeLine(service)
  const definition = makeDefinition(service, line)
  service.create({ kind: 'block-instance', definitionId: definition, insert: [10, 0, 0] })
  const exported = service.export3dm()
  assert.equal(exported.status, 200)
  const warnings = exported.body['warnings'] as readonly string[]
  assert.ok(
    warnings.some((warning) => warning.includes('block-definition') || warning.includes('block-instance')),
    `期望块对象出现在 3dm 导出 warning 里，实际：${warnings.join(' | ')}`,
  )
})
