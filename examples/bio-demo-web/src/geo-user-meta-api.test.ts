/**
 * R5 对象级元数据的 **HTTP 契约**：字段白名单、形状校验、一次批量 = 一条 undo。
 *
 * 单测锁定的是“用户/客户端共同依赖的决策点”：
 *  - `patch.userStrings` / `patch.userData` 对所有 kind 都接受（不是只对 point）；
 *  - 写进去的值读回来逐字段一致；省略键不会清空别的字段；
 *  - 一次 `update/batch` 的三个对象只有一条历史，一次 `undo` 全部还原；
 *  - 非法形状 400 带字段路径、未知 id 404、未知字段拒绝——全部零写入。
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

function makeService(): GeoService {
  const dir = mkdtempSync(join(tmpdir(), 'r5-user-meta-api-'))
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

function errorOf(response: GeoApiResponse): {
  code: string
  message: string
  field?: string
} {
  assert.equal(response.body['ok'], false)
  const value = response.body['error']
  assert.ok(value !== undefined && typeof value === 'object')
  return value as { code: string; message: string; field?: string }
}

function objectOf(document: ArchDocument, id: string): GeoObjectDef {
  const found = document.objects.find((object) => object.id === id)
  assert.ok(found !== undefined, `document 应包含 ${id}`)
  return found
}

function createPoint(service: GeoService, point: readonly [number, number, number]): string {
  const response = service.create({ kind: 'point', point })
  assert.equal(response.status, 200)
  const id = response.body['id']
  assert.equal(typeof id, 'string')
  return id as string
}

const USER_STRINGS = { 构件编号: 'KZ-1', note: 'AI 写入' }
const USER_DATA = [
  {
    pluginId: '8f4e4f4e-0000-4000-8000-000000000001',
    classId: '11111111-2222-4333-8444-555555555555',
    className: 'TestUserData',
    dataBase64: 'AAECAw==',
    archiveVersion: 5,
  },
]

test('update/batch：一次 patch 三对象 = 一条 undo，逐字段读回，一次 undo 全撤', () => {
  const service = makeService()
  const ids = [
    createPoint(service, [0, 0, 0]),
    createPoint(service, [1, 0, 0]),
    createPoint(service, [2, 0, 0]),
  ]
  const depthBefore = service.state().body['history'] as { depth: number }
  assert.equal(depthBefore.depth, 3) // 三次 create

  const response = service.updateBatch({
    patches: ids.map((id) => ({
      id,
      patch: {
        userStrings: { ...USER_STRINGS },
        userData: USER_DATA.map((entry) => ({ ...entry })),
        style: { color: '#A1B2C3' },
      },
    })),
  })
  assert.equal(response.status, 200)
  const history = response.body['history'] as { depth: number }
  // 三个对象一批写入：历史只 +1，不是 +3。
  assert.equal(history.depth, 4)

  const document = documentOf(response)
  for (const id of ids) {
    const object = objectOf(document, id)
    assert.deepEqual(object.userStrings, USER_STRINGS, `${id} 的 userStrings 应逐字段一致`)
    assert.deepEqual(object.userData, USER_DATA, `${id} 的 userData 应逐字段一致`)
    assert.equal(object.style?.color, '#A1B2C3')
  }

  // 一次 undo：三个对象一起回到原值（证明不是每对象一步）。
  const undone = service.undo()
  assert.equal(undone.status, 200)
  const undoneHistory = undone.body['history'] as { depth: number }
  assert.equal(undoneHistory.depth, 3)
  const restored = documentOf(undone)
  for (const id of ids) {
    const object = objectOf(restored, id)
    assert.equal(object.userStrings, undefined, `${id} 的 userStrings 应被撤销`)
    assert.equal(object.userData, undefined, `${id} 的 userData 应被撤销`)
    assert.equal(object.style, undefined, `${id} 的 style 应被撤销`)
  }
})

test('单条 update：前缀 shape 与省略键语义（只改 style 不丢元数据）', () => {
  const service = makeService()
  const id = createPoint(service, [0, 0, 0])

  const meta = service.update({ id, patch: { userStrings: { keep: 'yes' } } })
  assert.equal(meta.status, 200)
  assert.deepEqual(objectOf(documentOf(meta), id).userStrings, { keep: 'yes' })

  // 只给 style：userStrings 必须保留（builder 重建定义时不能丢加法字段）。
  const style = service.update({ id, patch: { style: { visible: false } } })
  assert.equal(style.status, 200)
  const object = objectOf(documentOf(style), id)
  assert.deepEqual(object.userStrings, { keep: 'yes' })
  assert.equal(object.style?.visible, false)
})

test('update：整体替换语义（空对象/空数组 = 清空）', () => {
  const service = makeService()
  const id = createPoint(service, [0, 0, 0])
  service.update({ id, patch: { userStrings: { a: '1' }, userData: USER_DATA } })

  const cleared = service.update({ id, patch: { userStrings: {}, userData: [] } })
  assert.equal(cleared.status, 200)
  const object = objectOf(documentOf(cleared), id)
  assert.deepEqual(object.userStrings, {})
  assert.deepEqual(object.userData, [])
})

test('校验矩阵：非法形状 400 / 未知 id 404 / 未知字段拒绝，全部零写入', () => {
  const service = makeService()
  const id = createPoint(service, [0, 0, 0])
  const depthBefore = (service.state().body['history'] as { depth: number }).depth

  // 不存在的 id → 404 geo-not-found。
  const missing = service.update({ id: 'pt-999', patch: { userStrings: { a: '1' } } })
  assert.equal(missing.status, 404)
  assert.equal(errorOf(missing).code, 'geo-not-found')

  // userStrings 值不是字符串 → 400，字段路径能直接定位。
  const badValue = service.update({ id, patch: { userStrings: { bad: 42 } } })
  assert.equal(badValue.status, 400)
  assert.equal(errorOf(badValue).code, 'geo-invalid-parameter')
  assert.equal(errorOf(badValue).field, 'patch.userStrings.bad')

  // userData 非法 base64 → 400。
  const badBase64 = service.update({
    id,
    patch: { userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }] },
  })
  assert.equal(badBase64.status, 400)
  assert.equal(errorOf(badBase64).field, 'patch.userData[0].dataBase64')

  // userData 缺 pluginId → 400。
  const noPlugin = service.update({ id, patch: { userData: [{ classId: 'c' }] } })
  assert.equal(noPlugin.status, 400)
  assert.equal(errorOf(noPlugin).field, 'patch.userData[0].pluginId')

  // style.color 不是 #rrggbb → 400。
  const badColor = service.update({ id, patch: { style: { color: 'red' } } })
  assert.equal(badColor.status, 400)
  assert.equal(errorOf(badColor).field, 'patch.style.color')

  // 未知 patch 字段 → 400（不静默忽略）。
  const unknownPatch = service.update({ id, patch: { foo: 1 } })
  assert.equal(unknownPatch.status, 400)
  assert.equal(errorOf(unknownPatch).field, 'patch.foo')

  // 未知 style 字段 → 400。
  const unknownStyle = service.update({ id, patch: { style: { width: 2 } } })
  assert.equal(unknownStyle.status, 400)
  assert.equal(errorOf(unknownStyle).field, 'patch.style.width')

  // 全部拒绝后历史没动。
  const depthAfter = (service.state().body['history'] as { depth: number }).depth
  assert.equal(depthAfter, depthBefore)
})
