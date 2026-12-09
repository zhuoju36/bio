/**
 * 文档级元数据写入（`GeoStore.updateDocumentMetadata`）：
 * 整体替换语义、一次调用 = 一条 undo、以及非法值的写闸门。
 *
 * 与对象级 `user-meta-patch.test.ts` 同一定位：只读文档与 `store.history`，
 * 不依赖 UI/HTTP；覆盖三维文档级 `userStrings` / `userData` 的完整契约。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GeoStore, GeoStoreError } from './store.ts'

const USER_STRINGS = { 项目编号: 'P-2026-001', note: '文档级元数据' }
const USER_DATA = [
  {
    pluginId: '8f4e4f4e-0000-4000-8000-000000000001',
    classId: '11111111-2222-4333-8444-555555555555',
    className: 'TestDocumentUserData',
    dataBase64: 'AAECAw==',
    archiveVersion: 5,
  },
]

test('updateDocumentMetadata：文档级 userStrings + userData，一次 undo 全撤', () => {
  const store = new GeoStore()
  const depthBefore = store.history.depth
  assert.equal(store.document.userStrings, undefined)
  assert.equal(store.document.userData, undefined)

  store.updateDocumentMetadata({
    userStrings: { ...USER_STRINGS },
    userData: USER_DATA.map((entry) => ({ ...entry })),
  })

  // 一次调用 = 一条历史（文档级两个字段不会各记一步）。
  assert.equal(store.history.depth, depthBefore + 1)
  assert.equal(store.history.undoLabel, '更新文档元数据')
  assert.deepEqual(store.document.userStrings, USER_STRINGS)
  assert.deepEqual(store.document.userData, USER_DATA)

  // 一次 undo：两个字段同时回到“没有”。
  store.undo()
  assert.equal(store.history.depth, depthBefore)
  assert.equal(store.document.userStrings, undefined)
  assert.equal(store.document.userData, undefined)
})

test('updateDocumentMetadata：整体替换；{} / [] 清空；省略键保持原值', () => {
  const store = new GeoStore()
  store.updateDocumentMetadata({ userStrings: { a: '1', b: '2' }, userData: USER_DATA })

  // 整体替换：旧键 b 不保留。
  store.updateDocumentMetadata({ userStrings: { a: '3' } })
  assert.deepEqual(store.document.userStrings, { a: '3' })
  assert.deepEqual(store.document.userData, USER_DATA, '省略 userData 时保持原值')

  // 空对象 / 空数组 = 清空（字段从文档里删除，不是留一个空壳）。
  store.updateDocumentMetadata({ userStrings: {} })
  assert.equal(store.document.userStrings, undefined)
  assert.deepEqual(store.document.userData, USER_DATA)

  store.updateDocumentMetadata({ userData: [] })
  assert.equal(store.document.userData, undefined)
})

test('updateDocumentMetadata：未知字段 / 空补丁被拒绝，且不写历史', () => {
  const store = new GeoStore()
  const depthBefore = store.history.depth

  assert.throws(
    () => store.updateDocumentMetadata({ foo: 'bar' } as never),
    (error: unknown) =>
      error instanceof GeoStoreError &&
      error.code === 'geo-invalid-patch' &&
      /不接受字段 foo/.test(error.message),
  )
  assert.throws(
    () => store.updateDocumentMetadata({}),
    (error: unknown) =>
      error instanceof GeoStoreError &&
      error.code === 'geo-invalid-patch' &&
      /没有任何可更新字段/.test(error.message),
  )
  assert.equal(store.history.depth, depthBefore)
})

test('updateDocumentMetadata：坏 userStrings / 坏 base64 由写闸门拒绝（零写入）', () => {
  const store = new GeoStore()
  const depthBefore = store.history.depth

  assert.throws(
    () =>
      store.updateDocumentMetadata({
        userStrings: { bad: 42 as unknown as string },
      }),
    (error: unknown) => {
      if (!(error instanceof GeoStoreError)) return false
      if (error.code !== 'geo-invalid-document') return false
      return (error.issues ?? []).some((issue) => issue.code === 'geo-user-strings-invalid')
    },
  )

  assert.throws(
    () =>
      store.updateDocumentMetadata({
        userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }],
      }),
    (error: unknown) => {
      if (!(error instanceof GeoStoreError)) return false
      if (error.code !== 'geo-invalid-document') return false
      return (error.issues ?? []).some(
        (issue) =>
          issue.code === 'geo-user-data-invalid' &&
          typeof issue.path === 'string' &&
          issue.path.includes('dataBase64'),
      )
    },
  )

  // 零写入：历史没动、文档里也没有坏字段。
  assert.equal(store.history.depth, depthBefore)
  assert.equal(store.document.userStrings, undefined)
  assert.equal(store.document.userData, undefined)
})
