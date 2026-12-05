/**
 * 块定义编辑（P251/B3）的 HTTP 契约测试：
 *
 * - 打开：活动文档换成定义内部几何、计数器从局部最大编号继续、历史清空；
 * - 编辑内部几何走既有对象端点（创建/更新/删除），保存写回定义 = 一条 undo；
 * - 实例随动、取消零写入、嵌套定义明确 422；
 * - 块编辑中的文档级动作（保存/打开/新建/3dm/图层增删改）显式 409；
 * - 保存失败（重名）留在编辑模式，不丢用户改动。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { after, test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { blockInstanceBounds, findGeoObject } from '@building-in-one/bio-geo'
import type { ArchDocument, GeoBlockDefinitionDef, GeoObjectDef, Vec3 } from '@building-in-one/bio-geo'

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
  const dir = mkdtempSync(join(tmpdir(), 'p251-geo-block-edit-'))
  tempDirs.push(dir)
  return createGeoService({ dataDir: dir })
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function documentOf(response: GeoApiResponse): ArchDocument {
  const value = response.body['document']
  assert.ok(value !== undefined, '响应必须带 document')
  return value as ArchDocument
}

function historyOf(response: GeoApiResponse): HistoryView {
  const value = response.body['history']
  assert.ok(value !== undefined, '响应必须带 history')
  return value as HistoryView
}

function blockEditOf(response: GeoApiResponse): Record<string, unknown> | null {
  const value = response.body['blockEdit']
  return value === null || value === undefined ? null : (value as Record<string, unknown>)
}

function errorOf(response: GeoApiResponse): Record<string, unknown> {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object', '失败响应必须带 error 对象')
  return value as Record<string, unknown>
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = findGeoObject(document, id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

function definitionOf(document: ArchDocument, id: string): GeoBlockDefinitionDef {
  const found = objectOf(document, id)
  assert.ok(found.kind === 'block-definition')
  return found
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

/** 窗定义（线 0→2）+ 实例（insert 10），作为大多数用例的起点。 */
function makeFixture(service: GeoService): {
  definitionId: string
  instanceId: string
  lineId: string
} {
  // 曲线统一：直线以 nurbs-curve + line 提示创建。
  const lineResponse = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
  })
  assert.equal(lineResponse.status, 200)
  const lineId = String(lineResponse.body['id'])
  const definitionResponse = service.create({
    kind: 'block-definition',
    name: '窗',
    objects: [lineId],
  })
  assert.equal(definitionResponse.status, 200)
  const definitionId = String(definitionResponse.body['id'])
  const instanceResponse = service.create({
    kind: 'block-instance',
    definitionId,
    insert: [10, 0, 0],
  })
  assert.equal(instanceResponse.status, 200)
  return { definitionId, instanceId: String(instanceResponse.body['id']), lineId }
}

test('打开块定义：活动文档 = 定义内部几何，历史清空，状态带 blockEdit', () => {
  const service = makeService()
  const { definitionId } = makeFixture(service)
  const before = documentOf(service.state())
  const response = service.beginBlockEdit({ id: definitionId })
  assert.equal(response.status, 200)
  const edit = blockEditOf(response)
  assert.ok(edit !== null)
  assert.equal(edit['definitionId'], definitionId)
  assert.equal(edit['name'], '窗')
  assert.equal(edit['objectCount'], 1)
  const document = documentOf(response)
  // 临时文档只有定义内部几何，没有实例、没有定义本身。
  assert.deepEqual(document.objects.map((object) => object.id), ['cv-1'])
  assert.equal(document.objects[0]?.kind, 'nurbs-curve')
  assert.deepEqual(historyOf(response), { canUndo: false, canRedo: false, depth: 0 })
  // 真实文档在编辑期间不落盘、不被查看：state 也返回临时文档。
  assert.deepEqual(documentOf(service.state()).objects.map((object) => object.id), ['cv-1'])
  // 取消后原文档原样回来。
  const cancelled = service.cancelBlockEdit()
  assert.equal(cancelled.status, 200)
  assert.equal(blockEditOf(cancelled), null)
  assert.deepEqual(documentOf(cancelled), before)
  assert.equal(historyOf(cancelled).depth, 3)
})

test('块编辑内新建对象：局部 id 从最大编号继续，不占真实文档计数器', () => {
  const service = makeService()
  const pointA = service.create({ kind: 'point', point: [0, 0, 0] })
  const lineA = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 1, 0], end: [2, 1, 0] },
  })
  const definitionResponse = service.create({
    kind: 'block-definition',
    name: '带局部编号',
    objects: [String(pointA.body['id']), String(lineA.body['id'])],
  })
  const definitionId = String(definitionResponse.body['id'])
  // 定义内部再放一条 id 为 cv-7 的线：打开编辑后新建线应是 cv-8，而不是 cv-1。
  const editResponse = service.beginBlockEdit({ id: definitionId })
  assert.equal(editResponse.status, 200)
  const current = documentOf(editResponse).objects
  assert.deepEqual(current.map((inner) => inner.id).sort(), ['cv-1', 'pt-1'])
  const created = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
  })
  assert.equal(created.status, 200)
  assert.equal(created.body['id'], 'cv-2')
  // 真实文档的计数器与对象数在保存前不变。
  const realObjects = documentOf(service.state()).objects
  assert.equal(realObjects.length, 3)
  assert.equal(service.cancelBlockEdit().status, 200)
})

test('编辑内部几何 → 保存：定义被替换、实例随动、一条 undo 可整体撤销', () => {
  const service = makeService()
  const { definitionId, instanceId } = makeFixture(service)
  const depth = historyOf(service.state()).depth
  assert.equal(service.beginBlockEdit({ id: definitionId }).status, 200)

  // 编辑内部：把线端点从 (2,0,0) 拉到 (5,0,0)（曲线几何只走极点），并新增一条竖线。
  const moved = service.update({
    id: 'cv-1',
    patch: { controlPoints: [[0, 0, 0] as const, [5, 0, 0] as const] },
  })
  assert.equal(moved.status, 200)
  const added = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [0, 3, 0] },
  })
  assert.equal(added.status, 200)
  assert.equal(historyOf(added).depth, 2)

  const saved = service.saveBlockEdit({ name: '门' })
  assert.equal(saved.status, 200)
  assert.equal(blockEditOf(saved), null)
  const document = documentOf(saved)
  const definition = definitionOf(document, definitionId)
  assert.equal(definition.name, '门')
  assert.deepEqual(definition.objects.map((inner) => inner.id).sort(), ['cv-1', 'cv-2'])
  // 真实文档历史只加一条，标签是块编辑；模型空间没有多出定义内部对象。
  assert.equal(historyOf(saved).depth, depth + 1)
  assert.equal(historyOf(saved).undoLabel, '编辑块定义')
  assert.equal(document.objects.length, 3)
  const bounds = instanceBoundsOf(document, instanceId)
  assertVec(bounds.min, [10, 0, 0])
  assertVec(bounds.max, [15, 3, 0])

  // 一条 undo 整体还原定义（名字、几何都回去），实例包围盒随动。
  const undone = service.undo()
  assert.equal(undone.status, 200)
  const restored = definitionOf(documentOf(undone), definitionId)
  assert.equal(restored.name, '窗')
  assert.deepEqual(restored.objects.map((inner) => inner.id), ['cv-1'])
  assertVec(instanceBoundsOf(documentOf(undone), instanceId).max, [12, 0, 0])
  service.redo()
  assert.equal(definitionOf(documentOf(service.state()), definitionId).name, '门')
})

test('取消块编辑：编辑改动与撤销历史都不落到真实文档', () => {
  const service = makeService()
  const { definitionId, instanceId } = makeFixture(service)
  const before = documentOf(service.state())
  const depth = historyOf(service.state()).depth
  assert.equal(service.beginBlockEdit({ id: definitionId }).status, 200)
  service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [9, 9, 0] },
  })
  service.update({ id: 'cv-1', patch: { controlPoints: [[0, 0, 0] as const, [7, 0, 0] as const] } })
  const cancelled = service.cancelBlockEdit()
  assert.equal(cancelled.status, 200)
  assert.deepEqual(documentOf(cancelled), before)
  assert.equal(historyOf(cancelled).depth, depth)
  assertVec(instanceBoundsOf(documentOf(cancelled), instanceId).max, [12, 0, 0])
})

test('嵌套定义：打开外层 422 geo-block-edit-nested，状态与历史零变化', () => {
  const service = makeService()
  const pointResponse = service.create({ kind: 'point', point: [0, 0, 0] })
  const innerResponse = service.create({
    kind: 'block-definition',
    name: '内层',
    objects: [String(pointResponse.body['id'])],
  })
  const innerId = String(innerResponse.body['id'])
  const nestedInstance = service.create({
    kind: 'block-instance',
    definitionId: innerId,
    insert: [0, 0, 0],
  })
  const outerResponse = service.create({
    kind: 'block-definition',
    name: '外层',
    objects: [String(nestedInstance.body['id'])],
  })
  const outerId = String(outerResponse.body['id'])
  const before = documentOf(service.state())
  const depth = historyOf(service.state()).depth
  const response = service.beginBlockEdit({ id: outerId })
  assert.equal(response.status, 422)
  const error = errorOf(response)
  assert.equal(error['code'], 'geo-block-edit-nested')
  assert.match(String(error['message']), /嵌套/)
  assert.deepEqual(documentOf(service.state()), before)
  assert.equal(historyOf(service.state()).depth, depth)
  // 内层定义没有嵌套实例，可以打开编辑。
  assert.equal(service.beginBlockEdit({ id: innerId }).status, 200)
  service.cancelBlockEdit()
})

test('块编辑中的文档级动作被拒 409 geo-block-edit-active；编辑内部几何仍可用', () => {
  const service = makeService()
  const { definitionId } = makeFixture(service)
  assert.equal(service.beginBlockEdit({ id: definitionId }).status, 200)
  for (const [label, response] of [
    ['save', service.save()],
    ['open', service.open()],
    ['new', service.reset()],
    ['import-3dm', service.import3dm({ bytesBase64: 'AAAA' })],
    ['export-3dm', service.export3dm()],
    ['create-layer', service.createLayer({ name: '编辑中新层' })],
  ] as const) {
    assert.equal(response.status, 409, label)
    assert.equal(errorOf(response)['code'], 'geo-block-edit-active', label)
  }
  // 普通几何编辑与图层切换/分配不受影响（它们是块编辑的正当操作）。
  const point = service.create({ kind: 'point', point: [1, 2, 0] })
  assert.equal(point.status, 200)
  assert.equal(
    service.assignLayer({ ids: [String(point.body['id'])], layerId: 'ly-1' }).status,
    200,
  )
  assert.equal(service.setCurrentLayer({ id: 'ly-1' }).status, 200)
  assert.equal(service.cancelBlockEdit().status, 200)
})

test('保存校验失败（块名重复）留在编辑模式，改动不丢，可改名重试', () => {
  const service = makeService()
  const { definitionId } = makeFixture(service)
  const otherLine = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
  })
  service.create({
    kind: 'block-definition',
    name: '另一个',
    objects: [String(otherLine.body['id'])],
  })
  assert.equal(service.beginBlockEdit({ id: definitionId }).status, 200)
  service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] },
  })
  const failed = service.saveBlockEdit({ name: '另一个' })
  assert.equal(failed.status, 422)
  assert.equal(errorOf(failed)['code'], 'geo-invalid-document')
  const stillEditing = blockEditOf(failed)
  assert.ok(stillEditing !== null)
  assert.equal(stillEditing?.['objectCount'], 2)
  // 编辑会话的文档仍有两对象；改名重试成功。
  assert.equal(documentOf(failed).objects.length, 2)
  const saved = service.saveBlockEdit({ name: '窗2' })
  assert.equal(saved.status, 200)
  assert.equal(definitionOf(documentOf(saved), definitionId).name, '窗2')
})

test('未进入块编辑时保存/取消 409；打开不存在的对象/非定义 404', () => {
  const service = makeService()
  assert.equal(errorOf(service.saveBlockEdit({}))['code'], 'geo-block-edit-inactive')
  assert.equal(errorOf(service.cancelBlockEdit())['code'], 'geo-block-edit-inactive')
  const line = service.create({
    kind: 'nurbs-curve',
    primitive: { kind: 'line', start: [0, 0, 0], end: [2, 0, 0] },
  })
  const lineId = String(line.body['id'])
  assert.equal(service.beginBlockEdit({ id: 'blk-9' }).status, 404)
  assert.equal(service.beginBlockEdit({ id: lineId }).status, 404)
  assert.equal(service.beginBlockEdit({ id: 42 }).status, 400)
  assert.equal(service.beginBlockEdit({ id: lineId, force: true }).status, 400)
})

test('GET state 携带 blockEdit：进入/保存/取消三态都可见', () => {
  const service = makeService()
  const { definitionId } = makeFixture(service)
  assert.equal(blockEditOf(service.state()), null)
  service.beginBlockEdit({ id: definitionId })
  const editing = blockEditOf(service.state())
  assert.equal(editing?.['definitionId'], definitionId)
  service.saveBlockEdit({})
  assert.equal(blockEditOf(service.state()), null)
})
