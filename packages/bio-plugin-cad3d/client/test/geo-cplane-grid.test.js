/**
 * 工作平面网格显示偏好测试（P271）。
 *
 * 只钉纯函数/存储层契约：默认开、布尔解析、读写 key 与容错（坏值/禁用存储/
 * 写入抛错都不让页面崩）。视口如何 show/hide 在 `geo-viewport.js`，命令入口在
 * `geo-cplane-commands.js`，真机行为由 p271 验收覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CPLANE_GRID_STORAGE_KEY,
  cplaneGridStatusText,
  parseCPlaneGridEnabled,
  readCPlaneGridEnabled,
  writeCPlaneGridEnabled,
} from '../geo-cplane-grid.js'

/** 最小 storage 桩：只实现 getItem/setItem，可注入抛错。 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
  }
}

test('存储 key：固定为 bio.cplane.grid.enabled', () => {
  assert.equal(CPLANE_GRID_STORAGE_KEY, 'bio.cplane.grid.enabled')
})

test('解析：缺省/坏值默认开，true/false 与常见写法都能识别', () => {
  assert.equal(parseCPlaneGridEnabled(null), true)
  assert.equal(parseCPlaneGridEnabled(undefined), true)
  assert.equal(parseCPlaneGridEnabled(''), true)
  assert.equal(parseCPlaneGridEnabled('true'), true)
  assert.equal(parseCPlaneGridEnabled('1'), true)
  assert.equal(parseCPlaneGridEnabled('on'), true)
  assert.equal(parseCPlaneGridEnabled('false'), false)
  assert.equal(parseCPlaneGridEnabled('0'), false)
  assert.equal(parseCPlaneGridEnabled('off'), false)
  assert.equal(parseCPlaneGridEnabled(' FALSE '), false)
  assert.equal(parseCPlaneGridEnabled('garbage'), true)
})

test('读取：未写入默认开，写入 false 后读回 false', () => {
  const storage = memoryStorage()
  assert.equal(readCPlaneGridEnabled(storage), true)
  assert.deepEqual(writeCPlaneGridEnabled(storage, false), { ok: true, enabled: false })
  assert.equal(storage.map.get(CPLANE_GRID_STORAGE_KEY), 'false')
  assert.equal(readCPlaneGridEnabled(storage), false)
  assert.deepEqual(writeCPlaneGridEnabled(storage, true), { ok: true, enabled: true })
  assert.equal(storage.map.get(CPLANE_GRID_STORAGE_KEY), 'true')
  assert.equal(readCPlaneGridEnabled(storage), true)
})

test('读取：storage 不可用 / getItem 抛错都退回默认开', () => {
  assert.equal(readCPlaneGridEnabled(null), true)
  assert.equal(readCPlaneGridEnabled({}), true)
  const broken = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {},
  }
  assert.equal(readCPlaneGridEnabled(broken), true)
})

test('写入：storage 不可用 / setItem 抛错返回可读失败，不抛异常', () => {
  const missing = writeCPlaneGridEnabled(null, false)
  assert.equal(missing.ok, false)
  assert.equal(missing.enabled, false)
  assert.match(missing.message, /localStorage/)

  const broken = {
    getItem() {
      return null
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  }
  const failed = writeCPlaneGridEnabled(broken, true)
  assert.equal(failed.ok, false)
  assert.equal(failed.enabled, true)
  assert.match(failed.message, /QuotaExceededError/)
})

test('状态文案：开/关与状态栏同一口径', () => {
  assert.equal(cplaneGridStatusText(true), '网格：开')
  assert.equal(cplaneGridStatusText(false), '网格：关')
  assert.equal(cplaneGridStatusText(undefined), '网格：开')
})
