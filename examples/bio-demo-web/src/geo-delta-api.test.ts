/**
 * 增量文档协议（P1）的服务端契约测试。
 *
 * 锁定的是协议本身，而不是某个端点的实现细节：
 *  - 每次成功写入 revision 单调 +1，失败写入不推进；
 *  - delta 响应不带整份 document，`changed[].index` 是新数组里的最终位置；
 *  - 把同一操作分别跑 full / delta 两个服务，delta patch 后的文档必须与
 *    full document **逐字段相等**（create/update/batch/delete/undo/redo/图层）；
 *  - undo/redo 用前后文档 diff 生成 changed/deleted；
 *  - 单次编辑的 delta 体积与“改了哪些对象”成正比，不随文档规模变化。
 *
 * 服务面用真 `GeoStore`，不 mock 文档/历史；每个用例独立临时目录。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { ArchDocument, GeoObjectDef } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

const tempDirs: string[] = []
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function makeService(): GeoService {
  const dir = mkdtempSync(join(tmpdir(), 'p1-geo-delta-'))
  tempDirs.push(dir)
  return createGeoService({ dataDir: dir })
}

function revisionOf(response: GeoApiResponse): number {
  const value = response.body['revision']
  assert.ok(Number.isInteger(value), '响应必须带整数 revision')
  return value as number
}

function documentOf(response: GeoApiResponse): ArchDocument {
  const value = response.body['document']
  assert.ok(value !== undefined, 'full 响应必须带 document')
  return value as ArchDocument
}

/**
 * 测试替身：客户端 `applyDelta` 的服务端等价实现（只做协议规定的 splice，
 * 不做 revision 校验——那条契约由客户端测试覆盖）。用于证明 delta 可还原 full。
 */
function patchDocument(document: ArchDocument, delta: GeoApiResponse['body']): ArchDocument {
  const changed = delta['changed']
  const deleted = delta['deleted']
  assert.ok(Array.isArray(changed), 'delta.changed 必须是数组')
  assert.ok(Array.isArray(deleted), 'delta.deleted 必须是数组')
  const objects: GeoObjectDef[] = document.objects.slice()
  for (const id of deleted as string[]) {
    const index = objects.findIndex((object) => object.id === id)
    assert.ok(index >= 0, `deleted 里的 ${id} 必须存在于当前文档`)
    objects.splice(index, 1)
  }
  const entries = [...(changed as { id: string; index: number; object: GeoObjectDef }[])].sort(
    (a, b) => a.index - b.index,
  )
  for (const entry of entries) {
    assert.equal(entry.object.id, entry.id, 'changed.object.id 必须与 id 相同')
    const existing = objects.findIndex((object) => object.id === entry.id)
    if (existing >= 0) {
      if (existing !== entry.index) objects.splice(existing, 1)
      objects.splice(entry.index, 1, entry.object)
      continue
    }
    objects.splice(entry.index, 0, entry.object)
  }
  // ArchDocument 的字段是只读的（生产代码不应原地改文档）；测试替身用可变副本
  // 组装 patch 结果，最后再断言它与 full document 逐字段相等。
  const next: Record<string, unknown> = { ...document, objects }
  if (Array.isArray(delta['layers'])) next['layers'] = delta['layers']
  if (typeof delta['currentLayerId'] === 'string') next['currentLayerId'] = delta['currentLayerId']
  if (delta['counters'] !== undefined) next['counters'] = delta['counters']
  return next as unknown as ArchDocument
}

/** 一次写入在 full 服务与 delta 服务上各跑一遍，返回两边结果。 */
function runBoth(
  full: GeoService,
  delta: GeoService,
  action: (service: GeoService, options?: { delta?: boolean }) => GeoApiResponse,
): { fullResponse: GeoApiResponse; deltaResponse: GeoApiResponse; patched: ArchDocument } {
  const before = documentOf(delta.state())
  const fullResponse = action(full)
  const deltaResponse = action(delta, { delta: true })
  assert.equal(fullResponse.status, deltaResponse.status, 'full / delta 状态码必须一致')
  const patched = patchDocument(before, deltaResponse.body)
  return { fullResponse, deltaResponse, patched }
}

function seedPoints(service: GeoService, count: number): void {
  const objects = Array.from({ length: count }, (_, index) => ({
    kind: 'point' as const,
    point: [index, 0, 0] as [number, number, number],
  }))
  const response = service.createBatch({ objects })
  assert.equal(response.status, 200)
}

test('revision：初始 0，每次成功写入 +1；失败写入不推进', () => {
  const service = makeService()
  assert.equal(revisionOf(service.state()), 0)

  const created = service.create({ kind: 'point', point: [1, 2, 3] })
  assert.equal(created.status, 200)
  assert.equal(revisionOf(created), 1)
  assert.equal(revisionOf(service.state()), 1)

  const updated = service.update({ id: 'pt-1', patch: { point: [4, 5, 6] } })
  assert.equal(revisionOf(updated), 2)

  // 404（未知 id）不写文档，也不推进 revision。
  const missing = service.update({ id: 'pt-999', patch: { point: [0, 0, 0] } })
  assert.equal(missing.status, 404)
  assert.equal(revisionOf(service.state()), 2)

  const removed = service.remove({ id: 'pt-1' })
  assert.equal(revisionOf(removed), 3)
  const undone = service.undo()
  assert.equal(revisionOf(undone), 4)
  const redone = service.redo()
  assert.equal(revisionOf(redone), 5)

  // 换文档（新建）同样是新快照。
  const reset = service.reset()
  assert.equal(revisionOf(reset), 6)
})

test('create / update / batch / delete：delta patch 后与 full document 逐字段相等', () => {
  const full = makeService()
  const delta = makeService()
  seedPoints(full, 2)
  seedPoints(delta, 2)

  // create
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.create({ kind: 'point', point: [9, 9, 9] }, options),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    assert.equal(deltaResponse.body['document'], undefined, 'delta 响应不允许带 document')
    const changed = deltaResponse.body['changed'] as { id: string; index: number }[]
    assert.equal(changed.length, 1)
    assert.deepEqual(deltaResponse.body['deleted'], [])
    assert.deepEqual(deltaResponse.body['history'], fullResponse.body['history'])
    assert.equal(revisionOf(deltaResponse), revisionOf(fullResponse))
  }

  // update
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.update({ id: 'pt-1', patch: { point: [7, 8, 9] } }, options),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    assert.equal((deltaResponse.body['changed'] as unknown[]).length, 1)
  }

  // batch
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.updateBatch(
        {
          patches: [
            { id: 'pt-1', patch: { point: [1, 0, 0] } },
            { id: 'pt-2', patch: { point: [0, 1, 0] } },
          ],
        },
        options,
      ),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    assert.equal((deltaResponse.body['changed'] as unknown[]).length, 2)
  }

  // delete
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.remove({ id: 'pt-2' }, options),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    assert.deepEqual(deltaResponse.body['deleted'], ['pt-2'])
    assert.deepEqual(deltaResponse.body['changed'], [])
  }

  // 顺序不变：最后一个新对象的 index 必须是新数组长度 - 1。
  {
    const before = documentOf(delta.state())
    const response = delta.create({ kind: 'point', point: [3, 3, 3] }, { delta: true })
    const changed = response.body['changed'] as { id: string; index: number }[]
    assert.equal(changed[0]?.index, before.objects.length)
    const patched = patchDocument(before, response.body)
    assert.equal(patched.objects[patched.objects.length - 1]?.id, changed[0]?.id)
  }
})

test('undo / redo：用前后文档 diff 生成 changed/deleted，patch 后可还原 full', () => {
  const full = makeService()
  const delta = makeService()
  for (const service of [full, delta]) {
    seedPoints(service, 2)
    assert.equal(service.remove({ id: 'pt-1' }).status, 200)
  }

  // undo：恢复 pt-1（changed 一项、deleted 空），且 index 与 full 新数组一致。
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.undo(options),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    const changed = deltaResponse.body['changed'] as { id: string; index: number }[]
    assert.equal(changed.length, 1)
    assert.equal(changed[0]?.id, 'pt-1')
    assert.equal(changed[0]?.index, 0)
    assert.deepEqual(deltaResponse.body['deleted'], [])
  }

  // redo：再次删除 pt-1（deleted 一项、changed 空）。
  {
    const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
      service.redo(options),
    )
    assert.deepEqual(patched, documentOf(fullResponse))
    assert.deepEqual(deltaResponse.body['deleted'], ['pt-1'])
    assert.deepEqual(deltaResponse.body['changed'], [])
  }
})

test('图层 / 当前层 / 计数器：delta 也下发文档级小字段', () => {
  const full = makeService()
  const delta = makeService()
  seedPoints(full, 1)
  seedPoints(delta, 1)

  const { fullResponse, deltaResponse, patched } = runBoth(full, delta, (service, options) =>
    service.createLayer({ name: '增量层' }, options),
  )
  assert.deepEqual(patched, documentOf(fullResponse))
  assert.deepEqual(deltaResponse.body['changed'], [], '新建图层不改对象')
  assert.ok(Array.isArray(deltaResponse.body['layers']))
  assert.ok((deltaResponse.body['layers'] as unknown[]).length >= 2)
  // currentLayerId 没变就不下发（省体积）；patch 后仍与 full 一致。
  assert.equal(deltaResponse.body['currentLayerId'], undefined)

  // 新建对象会推进 counters，delta 必须让客户端拿到新 counters。
  const created = runBoth(full, delta, (service, options) =>
    service.create({ kind: 'point', point: [1, 1, 1] }, options),
  )
  assert.deepEqual(created.patched, documentOf(created.fullResponse))
  assert.deepEqual(created.deltaResponse.body['counters'], documentOf(created.fullResponse).counters)
})

test('importParsedDocument：整体替换也走 revision/delta 会话', () => {
  const service = makeService()
  seedPoints(service, 1)
  const before = revisionOf(service.state())
  const imported: ArchDocument = {
    ...documentOf(service.state()),
    objects: [],
    counters: { point: 0, curve: 0, surface: 0, mesh: 0, annotation: 0, block: 0, layer: 1 },
  }
  const response = service.importParsedDocument(imported, { delta: true })
  assert.equal(response.status, 200)
  assert.equal(revisionOf(response), before + 1)
  assert.deepEqual(response.body['deleted'], ['pt-1'])
  assert.deepEqual(response.body['changed'], [])
})

test('delta 响应体积：6,700 对象 / 约 4.8 MB 文档单次编辑 < 100 KB', () => {
  const service = makeService()
  // 用对象名把单对象体积抬到接近真实 3dm 导入文档（平均 ~700 B/对象）：
  // 6700 × ~700 B ≈ 4.8 MB。对象数量与真实 206 MiB 文件导入后一致。
  const padding = 'x'.repeat(600)
  const objects = Array.from({ length: 6700 }, (_, index) => ({
    kind: 'point' as const,
    point: [index, 0, 0] as [number, number, number],
    style: { name: `${padding}-${index}` },
  }))
  const created = service.createBatch({ objects })
  assert.equal(created.status, 200)
  const fullBytes = Buffer.byteLength(JSON.stringify(service.state().body), 'utf8')
  assert.ok(fullBytes > 4 * 1024 * 1024, `full 文档应约 4.8 MB，实际 ${fullBytes} B`)

  const started = performance.now()
  const delta = service.update({ id: 'pt-1', patch: { point: [42, 0, 0] } }, { delta: true })
  const elapsedMs = performance.now() - started
  assert.equal(delta.status, 200)
  assert.equal(delta.body['document'], undefined)
  const deltaBytes = Buffer.byteLength(JSON.stringify(delta.body), 'utf8')
  assert.ok(deltaBytes < 100 * 1024, `单次编辑 delta 必须 < 100 KB，实际 ${deltaBytes} B`)
  assert.ok(deltaBytes < fullBytes / 50, 'delta 至少应比 full 小两个数量级')
  // diff 是 O(N) 逐字段比较；给 CI 留足余量，只防“误改成 O(N²) 整份序列化”。
  assert.ok(elapsedMs < 2000, `单次编辑（含 diff）耗时 ${elapsedMs.toFixed(1)} ms`)
})
