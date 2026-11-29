/**
 * 命名工作平面存储层测试（M7/P198）。
 *
 * 存储层是纯函数 + 注入 storage：这里用内存 Map 模拟 localStorage，
 * 覆盖 CRUD、重名覆盖、损坏 JSON、坏条目跳过、写入失败与名称校验。
 * 契约里最容易回归的两条：
 *  - 任何畸形存储都**不抛异常**，返回空列表或可读原因；
 *  - 同名比较不区分大小写，覆盖/重命名不会留下“看起来一样”的两条。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CPLANE_NAME_MAX_LENGTH,
  CPLANE_STORAGE_KEY,
  deleteCPlane,
  findCPlane,
  isValidCPlaneName,
  listCPlanes,
  loadCPlane,
  normalizeCPlaneName,
  renameCPlane,
  resolveCPlaneStorage,
  saveCPlane,
} from '../geo-cplane-store.js'
import { cplaneFromPoints, WORLD_CPLANE } from '../geo-cplane.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  const calls = { writes: 0 }
  return {
    calls,
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      calls.writes += 1
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    },
    raw(key = CPLANE_STORAGE_KEY) {
      return map.has(key) ? map.get(key) : null
    },
  }
}

function tiltedPlane() {
  // 斜屋面：原点 (1,0,0)，X 轴落在世界 XZ 内，法向不平行于世界轴。
  return cplaneFromPoints([1, 0, 0], [3, 0, 1], [1, 2, 1]).cplane
}

function brokenStorage(error) {
  return {
    getItem() {
      throw error
    },
    setItem() {
      throw error
    },
    removeItem() {
      throw error
    },
  }
}

test('名称校验：1–64 字符、trim、拒绝控制字符与非字符串', () => {
  assert.equal(isValidCPlaneName('斜屋面'), true)
  assert.equal(isValidCPlaneName('Roof 2026'), true)
  assert.equal(isValidCPlaneName(' 斜屋面 '), true)
  assert.equal(normalizeCPlaneName(' 斜屋面 '), '斜屋面')
  assert.equal(isValidCPlaneName('a'.repeat(CPLANE_NAME_MAX_LENGTH)), true)
  assert.equal(isValidCPlaneName('a'.repeat(CPLANE_NAME_MAX_LENGTH + 1)), false)

  assert.equal(isValidCPlaneName(''), false)
  assert.equal(isValidCPlaneName('   '), false)
  assert.equal(isValidCPlaneName('屋顶\n平面'), false)
  assert.equal(isValidCPlaneName('屋顶\u0000平面'), false)
  assert.equal(isValidCPlaneName(null), false)
  assert.equal(isValidCPlaneName(123), false)
  assert.equal(normalizeCPlaneName('   '), null)
  assert.equal(normalizeCPlaneName(null), null)
})

test('resolveCPlaneStorage：合法注入原样返回，畸形输入不抛异常', () => {
  const injected = memoryStorage()
  assert.equal(resolveCPlaneStorage(injected), injected)
  assert.equal(resolveCPlaneStorage({}), resolveCPlaneStorage(undefined))
  assert.equal(resolveCPlaneStorage(42), resolveCPlaneStorage(undefined))
})

test('save/list/load：往返一致，落盘格式带版本号', () => {
  const storage = memoryStorage()
  const plane = tiltedPlane()
  const saved = saveCPlane(storage, ' 斜屋面 ', plane)
  assert.equal(saved.ok, true)
  assert.equal(saved.overwritten, false)
  assert.equal(saved.entry.name, '斜屋面')
  assert.ok(Number.isFinite(saved.entry.createdAt))
  assert.equal(storage.calls.writes, 1)

  // 落盘是 {version, planes}，不是裸数组（以后结构升级好判断）。
  const raw = JSON.parse(storage.raw())
  assert.equal(raw.version, 1)
  assert.equal(raw.planes.length, 1)
  assert.equal(raw.planes[0].name, '斜屋面')

  const listed = listCPlanes(storage)
  assert.equal(listed.ok, true)
  assert.equal(listed.planes.length, 1)
  assert.equal(listed.skipped, 0)

  const loaded = loadCPlane(storage, '斜屋面')
  assert.equal(loaded.ok, true)
  assert.equal(loaded.name, '斜屋面')
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(loaded.plane.origin[axis] - plane.origin[axis]) < 1e-12)
    assert.ok(Math.abs(loaded.plane.normal[axis] - plane.normal[axis]) < 1e-12)
  }
  // 返回的是副本：调用方改返回值不能污染存储。
  loaded.plane.origin[0] = 999
  assert.notEqual(loadCPlane(storage, '斜屋面').plane.origin[0], 999)
})

test('同名保存：不区分大小写覆盖，列表不出现两条', () => {
  const storage = memoryStorage()
  saveCPlane(storage, 'Roof', tiltedPlane())
  const before = listCPlanes(storage)
  assert.equal(before.planes.length, 1)

  const secondPlane = cplaneFromPoints([0, 0, 0], [0, 1, 0], [0, 0, 1]).cplane
  const overwritten = saveCPlane(storage, 'roof', secondPlane)
  assert.equal(overwritten.ok, true)
  assert.equal(overwritten.overwritten, true)
  assert.equal(overwritten.entry.name, 'roof')

  const after = listCPlanes(storage)
  assert.equal(after.planes.length, 1)
  assert.equal(after.planes[0].name, 'roof')
  // 平面内容也换成了第二次的。
  assert.ok(Math.abs(loadCPlane(storage, 'ROOF').plane.normal[0] - 1) < 1e-12)
})

test('find：不区分大小写命中；找不到返回 found:false；坏名称报错', () => {
  const storage = memoryStorage()
  saveCPlane(storage, '斜屋面', tiltedPlane())
  const found = findCPlane(storage, ' 斜屋面 ')
  assert.equal(found.ok, true)
  assert.equal(found.found, true)
  assert.equal(found.entry.name, '斜屋面')

  assert.deepEqual(findCPlane(storage, '不存在'), { ok: true, found: false })
  assert.equal(findCPlane(storage, '').ok, false)
  assert.equal(loadCPlane(storage, '不存在').ok, false)
})

test('delete：删除后列表为空；删不存在的给可读错误', () => {
  const storage = memoryStorage()
  saveCPlane(storage, '斜屋面', tiltedPlane())
  saveCPlane(storage, '正立面', WORLD_CPLANE)
  assert.equal(listCPlanes(storage).planes.length, 2)

  const removed = deleteCPlane(storage, '斜屋面')
  assert.equal(removed.ok, true)
  assert.equal(removed.removed, true)
  assert.equal(removed.name, '斜屋面')
  assert.equal(listCPlanes(storage).planes.length, 1)

  const again = deleteCPlane(storage, '斜屋面')
  assert.equal(again.ok, false)
  assert.match(again.message, /没有名为/)

  assert.equal(deleteCPlane(storage, '正立面').ok, true)
  assert.deepEqual(listCPlanes(storage).planes, [])
})

test('rename：改名保留 createdAt；重名/不存在都拒绝', () => {
  const storage = memoryStorage()
  saveCPlane(storage, '屋面', tiltedPlane())
  const original = listCPlanes(storage).planes[0]

  const renamed = renameCPlane(storage, '屋面', '斜屋面')
  assert.equal(renamed.ok, true)
  assert.equal(renamed.from, '屋面')
  assert.equal(renamed.entry.name, '斜屋面')
  assert.equal(renamed.entry.createdAt, original.createdAt)
  assert.equal(loadCPlane(storage, '斜屋面').ok, true)

  saveCPlane(storage, '正立面', WORLD_CPLANE)
  const conflict = renameCPlane(storage, '斜屋面', '正立面')
  assert.equal(conflict.ok, false)
  assert.match(conflict.message, /冲突/)

  const missing = renameCPlane(storage, '不存在', '新名字')
  assert.equal(missing.ok, false)
  assert.match(missing.message, /没有名为/)

  assert.equal(renameCPlane(storage, '斜屋面', '  ').ok, false)
})

test('损坏 JSON：list/load/delete/rename 不抛异常并给可读原因，save 可重建', () => {
  const storage = memoryStorage({ [CPLANE_STORAGE_KEY]: '{不是 JSON' })
  const listed = listCPlanes(storage)
  assert.equal(listed.ok, false)
  assert.deepEqual(listed.planes, [])
  assert.match(listed.message, /损坏/)

  assert.equal(loadCPlane(storage, '斜屋面').ok, false)
  assert.match(loadCPlane(storage, '斜屋面').message, /损坏/)
  assert.equal(deleteCPlane(storage, '斜屋面').ok, false)
  assert.equal(renameCPlane(storage, '斜屋面', '新名').ok, false)

  // 保存新平面 = 重建列表，旧坏数据不再挡路。
  const saved = saveCPlane(storage, '斜屋面', tiltedPlane())
  assert.equal(saved.ok, true)
  assert.equal(saved.recovered, true)
  assert.equal(listCPlanes(storage).planes.length, 1)
})

test('结构损坏/坏条目：跳过而不是整份读不出', () => {
  const missingPlanes = memoryStorage({ [CPLANE_STORAGE_KEY]: JSON.stringify({ foo: 1 }) })
  const missing = listCPlanes(missingPlanes)
  assert.equal(missing.ok, false)
  assert.match(missing.message, /planes/)

  const storage = memoryStorage({
    [CPLANE_STORAGE_KEY]: JSON.stringify({
      version: 1,
      planes: [
        { name: '好平面', plane: tiltedPlane(), createdAt: 1000 },
        null,
        { name: '', plane: tiltedPlane() },
        { name: '缺平面' },
        { name: '坏坐标', plane: { origin: [0, 0, NaN], xAxis: [1, 0, 0], yAxis: [0, 1, 0] } },
        { name: 'a'.repeat(CPLANE_NAME_MAX_LENGTH + 1), plane: tiltedPlane() },
        { name: '坏时间', plane: WORLD_CPLANE, createdAt: '昨天' },
      ],
    }),
  })
  const listed = listCPlanes(storage)
  assert.equal(listed.ok, true)
  assert.equal(listed.planes.length, 2)
  assert.equal(listed.skipped, 5)
  assert.deepEqual(
    listed.planes.map((entry) => entry.name),
    ['好平面', '坏时间'],
  )
  // 坏时间不变成 NaN，读出来仍是可排序的数字。
  assert.equal(listed.planes[1].createdAt, 0)
})

test('读写失败/无 storage：返回可读错误而不是抛异常', () => {
  const readError = brokenStorage(new Error('denied'))
  const listed = listCPlanes(readError)
  assert.equal(listed.ok, false)
  assert.match(listed.message, /denied/)
  assert.equal(saveCPlane(readError, '斜屋面', tiltedPlane()).ok, false)

  const writeOnlyFails = {
    getItem: () => null,
    setItem() {
      throw new Error('QuotaExceededError')
    },
    removeItem() {},
  }
  const saved = saveCPlane(writeOnlyFails, '斜屋面', tiltedPlane())
  assert.equal(saved.ok, false)
  assert.match(saved.message, /QuotaExceededError/)

  assert.equal(listCPlanes(null).ok, false)
  assert.match(listCPlanes(null).message, /localStorage/)
  assert.equal(saveCPlane(undefined, '斜屋面', tiltedPlane()).ok, false)
  assert.equal(deleteCPlane(undefined, '斜屋面').ok, false)
})

test('保存输入校验：坏名称/坏平面零写入', () => {
  const storage = memoryStorage()
  assert.equal(saveCPlane(storage, '', tiltedPlane()).ok, false)
  assert.equal(saveCPlane(storage, null, tiltedPlane()).ok, false)
  assert.equal(saveCPlane(storage, '斜屋面', null).ok, false)
  assert.equal(saveCPlane(storage, '斜屋面', { origin: [0, 0, 0] }).ok, false)
  assert.equal(storage.calls.writes, 0)
  assert.deepEqual(listCPlanes(storage).planes, [])
})
