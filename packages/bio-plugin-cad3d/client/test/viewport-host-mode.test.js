/**
 * P353：CAD3D 视口宿主开关的单元测试（纯函数，Node 可跑）。
 *
 * 钉住迁移契约：默认新路径（host）、URL 优先、localStorage 次之、注入全局再次，
 * 非法值不改变行为；CAD3D 的存储键与结构视口隔离（两个专业可各自回退）。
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
} from '../viewport-host-mode.js'

function storageOf(value, key = VIEWPORT_HOST_STORAGE_KEY) {
  return {
    getItem(requested) {
      return requested === key ? value : null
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
  assert.equal(resolveViewportHostMode({ search: '?bioViewportHost=legacy' }), 'legacy')
  assert.equal(resolveViewportHostMode({ search: `?${VIEWPORT_HOST_QUERY_KEY}=host` }), 'host')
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
    resolveViewportHostMode({ storage: storageOf(null), overrides: 'legacy' }),
    'legacy',
  )
})

test('storage 读取抛错（隐私模式）时继续下一级', () => {
  const throwing = {
    getItem() {
      throw new Error('denied')
    },
  }
  assert.equal(resolveViewportHostMode({ storage: throwing, overrides: 'legacy' }), 'legacy')
  assert.equal(resolveViewportHostMode({ storage: throwing }), 'host')
})

test('浏览器入口：location / storage / 注入全局', () => {
  assert.equal(resolveViewportHostModeFromWindow({}), 'host')
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '?bioViewportHost=legacy' },
      storage: storageOf('host'),
      globalObject: { __BIO_CAD3D_VIEWPORT_HOST__: 'host' },
    }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '' },
      storage: storageOf('legacy'),
      globalObject: { __BIO_CAD3D_VIEWPORT_HOST__: 'host' },
    }),
    'legacy',
  )
  assert.equal(
    resolveViewportHostModeFromWindow({
      location: { search: '' },
      storage: storageOf(null),
      globalObject: { __BIO_CAD3D_VIEWPORT_HOST__: 'legacy' },
    }),
    'legacy',
  )
})

test('CAD3D 的存储键与结构视口隔离', () => {
  assert.equal(VIEWPORT_HOST_STORAGE_KEY, 'bio.cad3d.viewportHost.v1')
  assert.notEqual(VIEWPORT_HOST_STORAGE_KEY, 'bio.struct.viewportHost.v1')
  // 只写了结构视口的键：CAD3D 不应被带着回退。
  assert.equal(
    resolveViewportHostMode({
      storage: storageOf('legacy', 'bio.struct.viewportHost.v1'),
    }),
    'host',
  )
})

test('查询参数是完整的 key=value 语义（不会被同名前缀误读）', () => {
  assert.equal(
    resolveViewportHostMode({ search: '?bioViewportHostLegacy=1' }),
    'host',
  )
  assert.equal(
    resolveViewportHostMode({ search: '?x=1&bioViewportHost=legacy&y=2' }),
    'legacy',
  )
})
