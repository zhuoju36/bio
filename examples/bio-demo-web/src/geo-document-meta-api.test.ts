/**
 * 文档级元数据（`POST /api/geo/document`）的 HTTP 契约。
 *
 * 覆盖：写读闭环（逐字段一致）、一次调用 = 一条 undo、一次 undo 全撤、
 * 整体替换/清空，以及形状错误的字段路径（未知字段/空补丁/坏值/坏 base64）。
 * 值上限（如键长度）仍由 store 写闸门返回 422 + issues。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { ArchDocument, GeoUserDataEntry } from '@building-in-one/bio-geo'

import { createGeoService } from './geo-api.ts'
import type { GeoApiResponse, GeoService } from './geo-api.ts'

const tempDirs: string[] = []

function makeService(): GeoService {
  const dir = mkdtempSync(join(tmpdir(), 'geo-document-meta-'))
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

const USER_STRINGS = { 项目编号: 'P-2026-001', note: '文档级元数据' }
const USER_DATA: GeoUserDataEntry[] = [
  {
    pluginId: '8f4e4f4e-0000-4000-8000-000000000001',
    classId: '11111111-2222-4333-8444-555555555555',
    className: 'TestDocumentUserData',
    dataBase64: 'AAECAw==',
    archiveVersion: 5,
  },
]

test('document：写文档级 userStrings + userData，读回逐字段一致，一次 undo 全撤', () => {
  const service = makeService()
  const before = service.state()
  const depthBefore = (before.body['history'] as { depth: number }).depth

  const response = service.updateDocument({
    userStrings: { ...USER_STRINGS },
    userData: USER_DATA.map((entry) => ({ ...entry })),
  })
  assert.equal(response.status, 200)
  const history = response.body['history'] as { depth: number; undoLabel?: string }
  assert.equal(history.depth, depthBefore + 1, '一次调用只产生一条历史')
  assert.equal(history.undoLabel, '更新文档元数据')

  const document = documentOf(response)
  assert.deepEqual(document.userStrings, USER_STRINGS)
  assert.deepEqual(document.userData, USER_DATA)

  // GET /state 读回同一份（逐字段一致，而不是只在写响应里）。
  const state = documentOf(service.state())
  assert.deepEqual(state.userStrings, USER_STRINGS)
  assert.deepEqual(state.userData, USER_DATA)

  // 一次 undo：文档级两字段同时回到原值。
  const undone = service.undo()
  assert.equal(undone.status, 200)
  assert.equal((undone.body['history'] as { depth: number }).depth, depthBefore)
  const restored = documentOf(undone)
  assert.equal(restored.userStrings, undefined)
  assert.equal(restored.userData, undefined)
})

test('document：整体替换；{} / [] 清空', () => {
  const service = makeService()
  service.updateDocument({ userStrings: { a: '1', b: '2' }, userData: USER_DATA })

  const replaced = service.updateDocument({ userStrings: { a: '3' } })
  const afterReplace = documentOf(replaced)
  assert.deepEqual(afterReplace.userStrings, { a: '3' })
  assert.deepEqual(afterReplace.userData, USER_DATA, '省略 userData 时保持原值')

  const cleared = service.updateDocument({ userStrings: {}, userData: [] })
  const afterClear = documentOf(cleared)
  assert.equal(afterClear.userStrings, undefined)
  assert.equal(afterClear.userData, undefined)
})

test('document：未知字段 / 空补丁 / 坏值 / 坏 base64 各自错误码与字段路径', () => {
  const service = makeService()
  const depthBefore = (service.state().body['history'] as { depth: number }).depth

  const unknown = service.updateDocument({ foo: 'bar' })
  assert.equal(unknown.status, 400)
  assert.equal(errorOf(unknown).code, 'geo-invalid-parameter')
  assert.equal(errorOf(unknown).field, 'foo')

  const empty = service.updateDocument({})
  assert.equal(empty.status, 400)
  assert.equal(errorOf(empty).code, 'geo-invalid-parameter')
  assert.equal(errorOf(empty).field, 'body')

  const badValue = service.updateDocument({ userStrings: { bad: 42 } })
  assert.equal(badValue.status, 400)
  assert.equal(errorOf(badValue).code, 'geo-invalid-parameter')
  assert.equal(errorOf(badValue).field, 'userStrings.bad')

  const badBase64 = service.updateDocument({
    userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }],
  })
  assert.equal(badBase64.status, 400)
  assert.equal(errorOf(badBase64).code, 'geo-invalid-parameter')
  assert.equal(errorOf(badBase64).field, 'userData[0].dataBase64')

  // 形状合法但超出写闸门上限：422 + issues（不是 400）。
  const tooLongKey = service.updateDocument({ userStrings: { ['k'.repeat(257)]: 'v' } })
  assert.equal(tooLongKey.status, 422)
  const error = errorOf(tooLongKey)
  assert.equal(error.code, 'geo-invalid-document')
  const issues = (tooLongKey.body['error'] as { issues?: { code: string }[] }).issues ?? []
  assert.ok(issues.some((issue) => issue.code === 'geo-user-strings-invalid'))

  // 全部失败路径零写入。
  assert.equal((service.state().body['history'] as { depth: number }).depth, depthBefore)
  assert.equal(documentOf(service.state()).userStrings, undefined)
  assert.equal(documentOf(service.state()).userData, undefined)
})
