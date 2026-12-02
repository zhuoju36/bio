/**
 * P345：视口宿主开关的单元测试（纯函数，Node 可跑）。
 *
 * 钉住迁移契约：默认新路径（host）、URL 优先、localStorage 次之、注入全局再次，
 * 非法值不改变行为。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_VIEWPORT_HOST_MODE,
  VIEWPORT_HOST_MODES,
  VIEWPORT_HOST_QUERY_KEY,
  VIEWPORT_HOST_STORAGE_KEY,
  normalizeViewportHostMode,
  resolveViewportHostMode,
  resolveViewportHostModeFromWindow,
} from './viewport-host-mode.js'

function storageOf(value) {
  return {
    getItem(key) {
      return key === VIEWPORT_HOST_STORAGE_KEY ? value : null
    },
  }
}

test('合法取值只有 host / legacy；默认是 host', () => {
  assert.deepEqual([...VIEWPORT_HOST_MODES], ['host', 'legacy'])
  assert.equal(DEFAULT_VIEWPORT_HOST_MODE, 'host')
  assert.equal(normalizeViewportHostMode('HOST'), 'host')
  assert.equal(normalizeViewportHostMode(' legacy '), 'legacy')
  assert.equal(normalizeViewportHostMode('pan'), null)
  assert.equal(normalizeViewportHostMode(null), null)
})

test('无任何来源时默认走新路径', () => {
  assert.equal(resolveViewportHostMode(), 'host')
  assert.equal(resolveViewportHostMode({}), 'host')
  assert.equal(
    resolveViewportHostMode({ search: '?foo=1', storage: storageOf(null), overrides: null }),
    'host',
  )
})

test('URL 查询参数优先级最高', () => {
  assert.equal(
    resolveViewportHostMode({ search: '?bioViewportHost=legacy' }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostMode({ search: `?${VIEWPORT_HOST_QUERY_KEY}=host` }),
    'host',
  )
  assert.equal(
    resolveViewportHostMode({
      search: '?bioViewportHost=legacy',
      storage: storageOf('host'),
      overrides: 'host',
    }),
    'legacy',
  )
})

test('非法 URL 值被忽略，继续读 storage', () => {
  assert.equal(
    resolveViewportHostMode({
      search: '?bioViewportHost=nope',
      storage: storageOf('legacy'),
    }),
    'legacy',
  )
})

test('localStorage 优先级高于注入全局', () => {
  assert.equal(
    resolveViewportHostMode({ storage: storageOf('legacy'), overrides: 'host' }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostMode({ storage: storageOf('bogus'), overrides: 'legacy' }),
    'legacy',
  )
})

test('storage 读失败不抛错（隐私模式）', () => {
  const broken = {
    getItem() {
      throw new Error('SecurityError')
    },
  }
  assert.equal(resolveViewportHostMode({ storage: broken, overrides: 'legacy' }), 'legacy')
})

test('浏览器便捷入口：location / storage / globalThis', () => {
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '?bioViewportHost=legacy' },
      storage: storageOf('host'),
      globalObject: {},
    }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '' },
      storage: storageOf('legacy'),
      globalObject: {},
    }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '' },
      storage: storageOf(null),
      globalObject: { __BIO_VIEWPORT_HOST__: 'legacy' },
    }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '' },
      storage: storageOf(null),
      globalObject: {},
    }),
    'host',
  )
})
