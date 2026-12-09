/**
 * R5 对象级元数据写入（`GeoObjectUpdatePatch.userStrings` / `userData`）：
 * 补丁语义、一次批量 = 一条 undo、以及两类非法值的写闸门。
 *
 * 为什么单独成文件：`store.test.ts` 已经很长，而这里是“元数据补丁”这一条
 * 契约的完整证据（写读闭环 + 一次 undo 全撤 + 校验矩阵）。断言只读文档与
 * `store.history`，不依赖任何 UI/HTTP。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { findGeoObject, lineToNurbs } from '@building-in-one/bio-geo'
import type { GeoObjectDef } from '@building-in-one/bio-geo'

import { GeoStore, GeoStoreError } from './store.ts'

function objectOf(store: GeoStore, id: string): GeoObjectDef {
  const object = findGeoObject(store.document, id)
  assert.ok(object !== undefined, `文档里应有 ${id}`)
  return object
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

test('updateObjects：userStrings/userData/style 一次提交、一次 undo 全撤', () => {
  const store = new GeoStore()
  const points = [
    store.createPoint([0, 0, 0]),
    store.createPoint([1, 0, 0]),
    store.createPoint([2, 0, 0]),
  ]
  // 再带一条非点对象：元数据对所有 kind 通用（不是只对 point 生效）。
  const lineShape = lineToNurbs([0, 0, 0], [1, 1, 0])
  assert.ok(lineShape !== undefined)
  const curve = store.createNurbsCurve({
    degree: lineShape.degree,
    controlPoints: lineShape.controlPoints,
    knots: lineShape.knots,
    multiplicities: lineShape.multiplicities,
    periodic: lineShape.periodic === true,
  })
  const ids = [...points, curve]
  const depthBefore = store.history.depth

  store.updateObjects(
    ids.map((id) => ({
      id,
      patch: {
        userStrings: { ...USER_STRINGS },
        userData: USER_DATA.map((entry) => ({ ...entry })),
        style: { color: '#a1B2c3' },
      },
    })),
  )

  // 一次调用 = 一条历史，不是一个对象一步。
  assert.equal(store.history.depth, depthBefore + 1)

  for (const id of ids) {
    const object = objectOf(store, id)
    // 逐字段完全相同（不 trim、不改大小写、不丢 className/archiveVersion）。
    assert.deepEqual(object.userStrings, USER_STRINGS, `${id} 的 userStrings 应逐字段一致`)
    assert.deepEqual(object.userData, USER_DATA, `${id} 的 userData 应逐字段一致`)
    assert.equal(object.style?.color, '#a1B2c3')
  }

  // 一次 undo：所有对象一起回到原值（证明不是每对象一步）。
  store.undo()
  assert.equal(store.history.depth, depthBefore)
  for (const id of ids) {
    const object = objectOf(store, id)
    assert.equal(object.userStrings, undefined, `${id} 的 userStrings 应被撤销`)
    assert.equal(object.userData, undefined, `${id} 的 userData 应被撤销`)
    assert.equal(object.style, undefined, `${id} 的 style 应被撤销`)
  }
})

test('updateObjects：userStrings/userData 是整体替换，空对象/空数组 = 清空', () => {
  const store = new GeoStore()
  const id = store.createPoint([0, 0, 0])

  store.updateObjects([{ id, patch: { userStrings: { a: '1' }, userData: USER_DATA } }])
  assert.deepEqual(objectOf(store, id).userStrings, { a: '1' })

  // 整体替换：旧键 b 不保留；空对象清空。
  store.updateObjects([{ id, patch: { userStrings: { a: '2', b: '3' } } }])
  assert.deepEqual(objectOf(store, id).userStrings, { a: '2', b: '3' })
  store.updateObjects([{ id, patch: { userStrings: {} } }])
  assert.deepEqual(objectOf(store, id).userStrings, {})

  store.updateObjects([{ id, patch: { userData: [] } }])
  assert.deepEqual(objectOf(store, id).userData, [])
})

test('updateObjects：省略键保持原值（只改 style 不丢元数据）', () => {
  const store = new GeoStore()
  const id = store.createPoint([0, 0, 0])
  store.updateObjects([{ id, patch: { userStrings: { keep: 'yes' } } }])

  store.updateObjects([{ id, patch: { style: { visible: false } } }])
  const object = objectOf(store, id)
  assert.deepEqual(object.userStrings, { keep: 'yes' })
  assert.equal(object.style?.visible, false)
})

test('updateObjects：空批量不写历史，空补丁被拒绝', () => {
  const store = new GeoStore()
  const id = store.createPoint([0, 0, 0])
  const depthBefore = store.history.depth

  assert.deepEqual(store.updateObjects([]), [])
  assert.equal(store.history.depth, depthBefore)

  assert.throws(
    () => store.updateObjects([{ id, patch: {} }]),
    (error: unknown) =>
      error instanceof GeoStoreError &&
      error.code === 'geo-invalid-patch' &&
      /没有任何可更新字段/.test(error.message),
  )
  assert.equal(store.history.depth, depthBefore)
})

test('updateObjects：非法 userStrings / userData 由写闸门拒绝（零写入）', () => {
  const store = new GeoStore()
  const id = store.createPoint([0, 0, 0])
  const depthBefore = store.history.depth

  // 值不是字符串：类型层挡不住（JS 调用方也能传），必须由文档校验器拒绝。
  assert.throws(
    () =>
      store.updateObjects([
        { id, patch: { userStrings: { bad: 42 as unknown as string } } },
      ]),
    (error: unknown) => {
      if (!(error instanceof GeoStoreError)) return false
      if (error.code !== 'geo-invalid-document') return false
      const issues = error.issues ?? []
      return issues.some((issue) => issue.code === 'geo-user-strings-invalid')
    },
  )

  // 非法 base64：同样由校验器拒绝，错误里带具体条目路径。
  assert.throws(
    () =>
      store.updateObjects([
        { id, patch: { userData: [{ pluginId: 'p', dataBase64: 'not-base64!' }] } },
      ]),
    (error: unknown) => {
      if (!(error instanceof GeoStoreError)) return false
      if (error.code !== 'geo-invalid-document') return false
      const issues = error.issues ?? []
      return issues.some(
        (issue) =>
          issue.code === 'geo-user-data-invalid' &&
          typeof issue.path === 'string' &&
          issue.path.includes('dataBase64'),
      )
    },
  )

  // 零写入：历史没动、文档里也没有坏字段。
  assert.equal(store.history.depth, depthBefore)
  assert.equal(objectOf(store, id).userStrings, undefined)
  assert.equal(objectOf(store, id).userData, undefined)
})
