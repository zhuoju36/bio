/**
 * `/api/geo/*` 的**契约测试**（P169 M1a）。
 *
 * 锁的是用户与 HTTP 共同依赖的决策点，而不是行覆盖率：
 *  - 四种几何对象按契约字段创建，id 前缀与计数器稳定；
 *  - 非法 body 一律 400 且零写入，未知 id 404，被引用删除 409 带 referrers；
 *  - 一次写操作 = 一条撤销，undo/redo 恢复坐标而不是"反向操作"；
 *  - 保存原子写（目录里不留 .tmp），打开恢复 id/计数器/引用并清历史；
 *  - 打开失败（文件不存在 / 坏 JSON / 校验不过）的分支各自给对错误码。
 *
 * 服务面用真 `GeoStore`（撤销语义就是生产用的那份）；每个测试用 `mkdtempSync`
 * 独立目录，保存/打开走真文件系统。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { lineEndpoints, polylineLength, resolvePoint, surfaceArea } from '@zhuoju36/bio-geo'
import type { ArchDocument, GeoObjectDef } from '@zhuoju36/bio-geo'

import { GEO_DOCUMENT_FILENAME, createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

interface HistoryView {
  canUndo: boolean
  canRedo: boolean
  depth: number
  undoLabel?: string
  redoLabel?: string
}

interface ReferrerView {
  id: string
  kind: string
  name?: string
}

interface IssueView {
  code: string
  message: string
  severity: string
}

interface ErrorView {
  code: string
  message: string
  field?: string
  referrers?: readonly ReferrerView[]
  issues?: readonly IssueView[]
}

const tempDirs: string[] = []

function makeService(): { dir: string; service: GeoService } {
  const dir = mkdtempSync(join(tmpdir(), 'p169-geo-api-'))
  tempDirs.push(dir)
  return { dir, service: createGeoService({ dataDir: dir }) }
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/** 响应体里的 document 来自 `GeoStore.document`（深拷贝的合法 ArchDocument）。 */
function documentOf(response: GeoApiResponse): ArchDocument {
  const value = response.body['document']
  assert.ok(value !== undefined, '成功响应必须带 document')
  return value as ArchDocument
}

/** 历史状态由 `GeoStore.history` 生成，字段形状见 `GeoHistoryState`。 */
function historyOf(response: GeoApiResponse): HistoryView {
  const value = response.body['history']
  assert.ok(value !== undefined, '响应必须带 history')
  return value as HistoryView
}

/** 失败响应必须是 `{ok:false,error:{code,message,...}}`（契约 §4 的错误信封）。 */
function errorOf(response: GeoApiResponse): ErrorView {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object', '失败响应必须带 error 对象')
  return value as ErrorView
}

/** `id` 是服务端分配的字符串；断言后再断言类型，测试里可以安全当 string 用。 */
function createdId(response: GeoApiResponse): string {
  const value = response.body['id']
  assert.equal(typeof value, 'string')
  return value as string
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = document.objects.find((object) => object.id === id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

function createPoint(service: GeoService, point: readonly [number, number, number]): string {
  const response = service.create({ kind: 'point', point })
  assert.equal(response.status, 200)
  return createdId(response)
}

test('初始 state：空文档、计数器归零、历史为空、可 JSON 序列化', () => {
  const { service } = makeService()
  const response = service.state()
  assert.equal(response.status, 200)
  assert.equal(response.body['ok'], true)
  const document = documentOf(response)
  assert.equal(document.format, 'bio-arch')
  assert.equal(document.version, 1)
  assert.equal(document.units, 'm')
  assert.equal(document.objects.length, 0)
  assert.deepEqual(document.counters, { point: 0, curve: 0, surface: 0 })
  const history = historyOf(response)
  assert.deepEqual(history, { canUndo: false, canRedo: false, depth: 0 })
  // 历史随响应下发，必须能直接 JSON.stringify（客户端不做额外转换）。
  assert.doesNotThrow(() => JSON.stringify(response.body))
})

test('创建点/线/折线/面：id 前缀、几何长度面积、计数器各自累计', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  assert.equal(p1, 'pt-1')
  assert.equal(p2, 'pt-2')
  assert.equal(p3, 'pt-3')

  const lineResponse = service.create({ kind: 'line', start: p1, end: p2 })
  assert.equal(lineResponse.status, 200)
  assert.equal(createdId(lineResponse), 'cv-1')
  const line = objectOf(documentOf(lineResponse), 'cv-1')
  assert.equal(line.kind, 'line')
  if (line.kind !== 'line') throw new Error('unreachable')
  assert.equal(line.start, p1)
  assert.equal(line.end, p2)
  const endpoints = lineEndpoints(documentOf(lineResponse), line)
  assert.ok(endpoints !== undefined)
  assert.equal(Math.hypot(endpoints.end[0] - endpoints.start[0], endpoints.end[1] - endpoints.start[1], endpoints.end[2] - endpoints.start[2]), 5)

  const closedResponse = service.create({
    kind: 'polyline',
    points: [p1, p2],
    closed: true,
  })
  assert.equal(closedResponse.status, 200)
  assert.equal(createdId(closedResponse), 'cv-2')
  const polyline = objectOf(documentOf(closedResponse), 'cv-2')
  assert.equal(polyline.kind, 'polyline')
  if (polyline.kind !== 'polyline') throw new Error('unreachable')
  assert.deepEqual(polyline.points, [p1, p2])
  assert.equal(polyline.closed, true)
  // closed 的周长要把回边算进去：2 × 5 = 10。
  assert.equal(polylineLength(documentOf(closedResponse), polyline), 10)

  const surfaceResponse = service.create({
    kind: 'planar-surface',
    origin: p1,
    u: p2,
    v: p3,
  })
  assert.equal(surfaceResponse.status, 200)
  assert.equal(createdId(surfaceResponse), 'sf-1')
  const surface = objectOf(documentOf(surfaceResponse), 'sf-1')
  assert.equal(surface.kind, 'planar-surface')
  // |u×v| = |(3,4,0)×(0,0,2)| = |(8,-6,0)| = 10。
  assert.equal(surfaceArea(documentOf(surfaceResponse), surface), 10)

  const document = documentOf(surfaceResponse)
  assert.equal(document.objects.length, 6)
  assert.deepEqual(document.counters, { point: 3, curve: 2, surface: 1 })
  assert.equal(historyOf(surfaceResponse).depth, 6)
  assert.equal(historyOf(surfaceResponse).undoLabel, '创建面')
})

test('非法创建 body：非对象 / 未知 kind / 缺字段 / 类型错 / 多余字段 → 400 且零写入', () => {
  const { service } = makeService()

  for (const body of [null, 42, 'point', [1, 2, 3]]) {
    const response = service.create(body)
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).code, 'geo-invalid-parameter')
    assert.equal(errorOf(response).field, 'body')
  }

  const unknownKind = service.create({ kind: 'sphere' })
  assert.equal(unknownKind.status, 400)
  assert.equal(errorOf(unknownKind).field, 'kind')

  const missingPoint = service.create({ kind: 'point' })
  assert.equal(missingPoint.status, 400)
  assert.equal(errorOf(missingPoint).field, 'point')

  for (const point of [[1, 2], [1, 2, '3'], [0, 0, Number.NaN], [0, 0, Number.POSITIVE_INFINITY]]) {
    const response = service.create({ kind: 'point', point })
    assert.equal(response.status, 400)
    assert.equal(errorOf(response).field, 'point')
  }

  const extraField = service.create({ kind: 'point', point: [0, 0, 0], radius: 1 })
  assert.equal(extraField.status, 400)
  assert.equal(errorOf(extraField).field, 'radius')

  const missingEnd = service.create({ kind: 'line', start: 'pt-1' })
  assert.equal(missingEnd.status, 400)
  assert.equal(errorOf(missingEnd).field, 'end')

  const notArray = service.create({ kind: 'polyline', points: 'pt-1' })
  assert.equal(notArray.status, 400)
  assert.equal(errorOf(notArray).field, 'points')

  const badPointRef = service.create({ kind: 'polyline', points: [1] })
  assert.equal(badPointRef.status, 400)
  assert.equal(errorOf(badPointRef).field, 'points[0]')

  const badStyle = service.create({ kind: 'point', point: [0, 0, 0], style: { color: 1 } })
  assert.equal(badStyle.status, 400)
  assert.equal(errorOf(badStyle).field, 'style.color')

  const unknownStyle = service.create({ kind: 'point', point: [0, 0, 0], style: { halo: true } })
  assert.equal(unknownStyle.status, 400)
  assert.equal(errorOf(unknownStyle).field, 'style.halo')

  const missingOrigin = service.create({ kind: 'planar-surface', u: 'pt-1', v: 'pt-2' })
  assert.equal(missingOrigin.status, 400)
  assert.equal(errorOf(missingOrigin).field, 'origin')

  // 形状合法但几何不合法（引用不存在/退化）由 store 的写闸门拒绝：422 带 issues，
  // 而不是被 HTTP 层猜成 400。
  const degenerate = service.create({ kind: 'line', start: 'pt-1', end: 'pt-1' })
  assert.equal(degenerate.status, 422)
  const degenerateError = errorOf(degenerate)
  assert.equal(degenerateError.code, 'geo-invalid-document')
  assert.ok((degenerateError.issues ?? []).length > 0)

  // 所有被拒的请求都没有写进 store：文档空、历史深度 0。
  const state = service.state()
  assert.equal(documentOf(state).objects.length, 0)
  assert.equal(historyOf(state).depth, 0)
})

test('更新点后引用它的线跟随；patch 不允许改 id/kind、不允许未知字段', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'line', start: p1, end: p2, style: { name: '梁线' } })

  const moved = service.update({ id: p2, patch: { point: [3, 0, 0] } })
  assert.equal(moved.status, 200)
  assert.equal(historyOf(moved).undoLabel, '更新点')
  assert.deepEqual(resolvePoint(documentOf(moved), p2), [3, 0, 0])
  const line = objectOf(documentOf(moved), 'cv-1')
  const endpoints = lineEndpoints(documentOf(moved), line)
  assert.ok(endpoints !== undefined)
  // 引用按 id：点坐标变了，线端点自动跟随（长度 5 → 3）。
  assert.deepEqual(endpoints.end, [3, 0, 0])
  assert.equal(Math.hypot(endpoints.end[0] - endpoints.start[0], endpoints.end[1] - endpoints.start[1], endpoints.end[2] - endpoints.start[2]), 3)
  // 引用对象没被重建：id 与类型保持稳定。
  assert.equal(line.kind, 'line')
  if (line.kind === 'line') assert.equal(line.start, p1)

  const tryId = service.update({ id: p2, patch: { id: 'pt-9' } })
  assert.equal(tryId.status, 400)
  assert.equal(errorOf(tryId).code, 'geo-invalid-parameter')

  const tryKind = service.update({ id: p2, patch: { kind: 'line' } })
  assert.equal(tryKind.status, 400)

  const unknownField = service.update({ id: p2, patch: { colour: '#fff' } })
  assert.equal(unknownField.status, 400)
  assert.equal(errorOf(unknownField).field, 'patch.colour')

  const badType = service.update({ id: p2, patch: { point: [1, 2] } })
  assert.equal(badType.status, 400)
  assert.equal(errorOf(badType).field, 'patch.point')

  const missingId = service.update({ patch: { point: [0, 0, 0] } })
  assert.equal(missingId.status, 400)
  assert.equal(errorOf(missingId).field, 'id')

  const unknownId = service.update({ id: 'pt-99', patch: { point: [0, 0, 0] } })
  assert.equal(unknownId.status, 404)
  assert.equal(errorOf(unknownId).code, 'geo-not-found')

  const unknownDelete = service.remove({ id: 'cv-99' })
  assert.equal(unknownDelete.status, 404)
  assert.equal(errorOf(unknownDelete).code, 'geo-not-found')
})

test('删除被引用的点 → 409 带 referrers；先删引用者再删点成功', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'line', start: p1, end: p2, style: { name: '梁线' } })
  service.create({ kind: 'polyline', points: [p1, p2], closed: false })

  const depthBefore = historyOf(service.state()).depth
  const blocked = service.remove({ id: p1 })
  assert.equal(blocked.status, 409)
  const error = errorOf(blocked)
  assert.equal(error.code, 'geo-in-use')
  assert.ok(error.message.includes('引用'))
  assert.deepEqual(
    (error.referrers ?? []).map((referrer) => ({ id: referrer.id, kind: referrer.kind })),
    [
      { id: 'cv-1', kind: 'line' },
      { id: 'cv-2', kind: 'polyline' },
    ],
  )
  // 名字来自 style.name：客户端列表据此显示"被梁线引用"。
  assert.equal(error.referrers?.[0]?.name, '梁线')
  // 409 不写文档、不占撤销栈。
  assert.equal(documentOf(service.state()).objects.length, 4)
  assert.equal(historyOf(service.state()).depth, depthBefore)

  assert.equal(service.remove({ id: 'cv-1' }).status, 200)
  assert.equal(service.remove({ id: 'cv-2' }).status, 200)
  const deleted = service.remove({ id: p1 })
  assert.equal(deleted.status, 200)
  assert.deepEqual(deleted.body['deleted'], [p1])
  assert.equal(objectOf(documentOf(deleted), p2).id, p2)
  assert.equal(documentOf(deleted).objects.length, 1)
})

test('delete force 级联删除：引用者与被引用者一条撤销删除', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  service.create({ kind: 'line', start: p1, end: p2 })
  const depthBefore = historyOf(service.state()).depth

  const cascaded = service.remove({ id: p1, force: true })
  assert.equal(cascaded.status, 200)
  assert.deepEqual(cascaded.body['deleted'], ['cv-1', p1])
  assert.equal(documentOf(cascaded).objects.length, 1)
  // 级联是一条撤销，不是三条。
  assert.equal(historyOf(cascaded).depth, depthBefore + 1)

  const undone = service.undo()
  assert.equal(documentOf(undone).objects.length, 3)
})

test('undo / redo：恢复完整坐标与历史标签；再次写入清空 redo', () => {
  const { service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const moved = service.update({ id: p1, patch: { point: [1, 2, 3] } })
  assert.equal(historyOf(moved).depth, 2)

  const undone = service.undo()
  assert.equal(undone.status, 200)
  assert.deepEqual(resolvePoint(documentOf(undone), p1), [0, 0, 0])
  assert.equal(historyOf(undone).depth, 1)
  assert.equal(historyOf(undone).canUndo, true)
  assert.equal(historyOf(undone).canRedo, true)
  assert.equal(historyOf(undone).redoLabel, '更新点')

  const redone = service.redo()
  assert.deepEqual(resolvePoint(documentOf(redone), p1), [1, 2, 3])
  assert.equal(historyOf(redone).depth, 2)
  assert.equal(historyOf(redone).canRedo, false)

  service.undo()
  service.undo()
  const exhausted = service.undo()
  // 撤销栈空时是幂等的空操作，不抛错、不改变深度；两次 undo 已把"创建点"也
  // 撤掉，因此文档回到空态（而不是留下一个"坐标未知"的点）。
  assert.equal(historyOf(exhausted).depth, 0)
  assert.equal(historyOf(exhausted).canUndo, false)
  assert.equal(documentOf(exhausted).objects.length, 0)

  // undo 后的新写操作清空 redo。
  const p2 = createPoint(service, [9, 9, 9])
  assert.equal(historyOf(service.state()).canRedo, false)
  const removed = service.remove({ id: p2 })
  assert.equal(removed.status, 200)
})

test('new：空文档 + 清历史；id 计数器重新从 1 开始', () => {
  const { service } = makeService()
  createPoint(service, [1, 1, 1])
  createPoint(service, [2, 2, 2])
  const reset = service.reset()
  assert.equal(reset.status, 200)
  assert.equal(documentOf(reset).objects.length, 0)
  assert.deepEqual(documentOf(reset).counters, { point: 0, curve: 0, surface: 0 })
  assert.deepEqual(historyOf(reset), { canUndo: false, canRedo: false, depth: 0 })
  assert.equal(createPoint(service, [0, 0, 0]), 'pt-1')
})

test('保存 → 修改 → 打开：恢复 id/计数器/引用并清历史', () => {
  const { dir, service } = makeService()
  const p1 = createPoint(service, [0, 0, 0])
  const p2 = createPoint(service, [3, 4, 0])
  const p3 = createPoint(service, [0, 0, 2])
  service.create({ kind: 'line', start: p1, end: p2 })
  service.create({ kind: 'polyline', points: [p1, p2], closed: true })
  service.create({ kind: 'planar-surface', origin: p1, u: p2, v: p3 })

  const depthBeforeSave = historyOf(service.state()).depth
  const saved = service.save()
  assert.equal(saved.status, 200)
  assert.equal(saved.body['ok'], true)
  const savedPath = join(dir, GEO_DOCUMENT_FILENAME)
  assert.equal(saved.body['path'], savedPath)
  assert.match(String(saved.body['savedAt']), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  // 保存不修改文档、不占撤销栈。
  assert.deepEqual(documentOf(saved), documentOf(service.state()))
  assert.equal(historyOf(service.state()).depth, depthBeforeSave)
  assert.equal(documentOf(saved).objects.length, 6)

  const onDisk: unknown = JSON.parse(readFileSync(savedPath, 'utf8'))
  assert.doesNotThrow(() => JSON.stringify(onDisk))
  const parsed = onDisk as ArchDocument
  assert.equal(parsed.format, 'bio-arch')
  assert.equal(parsed.objects.length, 6)
  assert.deepEqual(parsed.counters, { point: 3, curve: 2, surface: 1 })

  const savedDocument = JSON.stringify(documentOf(saved))

  // 修改（删一条线）后再打开，必须回到保存时的那份文档。
  assert.equal(service.remove({ id: 'cv-1' }).status, 200)
  const opened = service.open()
  assert.equal(opened.status, 200)
  assert.equal(JSON.stringify(documentOf(opened)), savedDocument)
  assert.equal(objectOf(documentOf(opened), 'cv-2').kind, 'polyline')
  assert.equal(historyOf(opened).depth, 0)
  assert.equal(historyOf(opened).canUndo, false)

  // 新实例（模拟重新启动）打开同一文件：id 与计数器一致，新 id 继续往后编。
  const reopened = createGeoService({ dataDir: dir })
  const secondOpen = reopened.open()
  assert.equal(secondOpen.status, 200)
  assert.equal(JSON.stringify(documentOf(secondOpen)), savedDocument)
  assert.deepEqual(documentOf(secondOpen).counters, { point: 3, curve: 2, surface: 1 })
  const nextPoint = reopened.create({ kind: 'point', point: [7, 7, 7] })
  assert.equal(createdId(nextPoint), 'pt-4')
})

test('保存是原子写：目录里只留 arch-geo.json，没有 .tmp 残留', () => {
  const { dir, service } = makeService()
  createPoint(service, [0, 0, 0])
  assert.equal(service.save().status, 200)
  // 再保存一次：覆盖已有文件，仍不留临时文件。
  assert.equal(service.save().status, 200)
  const names = readdirSync(dir)
  assert.deepEqual(names, [GEO_DOCUMENT_FILENAME])
  assert.equal(
    names.filter((name) => name.endsWith('.tmp')).length,
    0,
  )
})

test('保存失败 → 422 geo-save-failed，message 带路径与原错', () => {
  const { dir } = makeService()
  // 让 dataDir 指向一个普通文件：mkdir -p 必然失败，且不会写出任何东西。
  const notADirectory = join(dir, 'blocked')
  writeFileSync(notADirectory, 'x', 'utf8')
  const failing = createGeoService({ dataDir: notADirectory })
  const response = failing.save()
  assert.equal(response.status, 422)
  const error = errorOf(response)
  assert.equal(error.code, 'geo-save-failed')
  assert.ok(error.message.includes(join(notADirectory, GEO_DOCUMENT_FILENAME)))
  assert.ok(error.message.includes('原始错误'))
  assert.equal(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 0)
})

test('打开失败：文件不存在 404；坏 JSON / 校验失败 422 且带 issues', () => {
  const { dir, service } = makeService()
  const missing = service.open()
  assert.equal(missing.status, 404)
  const missingError = errorOf(missing)
  assert.equal(missingError.code, 'geo-not-found')
  assert.ok(missingError.message.includes(join(dir, GEO_DOCUMENT_FILENAME)))

  const documentPath = join(dir, GEO_DOCUMENT_FILENAME)
  writeFileSync(documentPath, '{ not json', 'utf8')
  const badJson = service.open()
  assert.equal(badJson.status, 422)
  const badJsonError = errorOf(badJson)
  assert.equal(badJsonError.code, 'geo-open-failed')
  assert.ok(badJsonError.message.includes(documentPath))
  assert.ok((badJsonError.issues ?? []).length > 0)

  // JSON 合法但文档不合法（缺 units / counters / objects）→ 仍走 422 + issues。
  writeFileSync(documentPath, JSON.stringify({ format: 'bio-arch', version: 1 }), 'utf8')
  const badDocument = service.open()
  assert.equal(badDocument.status, 422)
  const badDocumentError = errorOf(badDocument)
  assert.equal(badDocumentError.code, 'geo-open-failed')
  assert.ok((badDocumentError.issues ?? []).length > 0)
  assert.ok(badDocumentError.issues?.some((issue) => issue.severity === 'error'))
  // 打开失败不能污染内存文档（仍是空文档）。
  assert.equal(documentOf(service.state()).objects.length, 0)
})

test('请求形状兜底：update/delete 非对象 body → 400；force 必须布尔', () => {
  const { service } = makeService()
  for (const body of [null, 'x', [], 3]) {
    assert.equal(service.update(body).status, 400)
    assert.equal(errorOf(service.update(body)).field, 'body')
    assert.equal(service.remove(body).status, 400)
  }
  const p1 = createPoint(service, [0, 0, 0])
  const badForce = service.remove({ id: p1, force: 'yes' })
  assert.equal(badForce.status, 400)
  assert.equal(errorOf(badForce).field, 'force')
  const extraKey = service.update({ id: p1, patch: {}, kind: 'point' })
  assert.equal(extraKey.status, 400)
  assert.equal(errorOf(extraKey).field, 'kind')
  // 这些被拒的请求都不写文档。
  assert.equal(documentOf(service.state()).objects.length, 1)
  assert.equal(historyOf(service.state()).depth, 1)
})
