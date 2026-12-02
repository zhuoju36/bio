/**
 * 薄插件客户端契约测试（不启浏览器）。
 *
 * 钉住：
 *  - 客户端模块与服务端常量一致；
 *  - `apply` **不**调用任何 UI 注册面（registerPanel / registerDockTab /
 *    registerRibbonTab / registerSettingsSection / registerRegionContribution /
 *    notify），只安装全局注册表；
 *  - 注册表暴露 capability / policy / host 工厂 / provider 注册入口；
 *  - 卸载后全局键被摘掉，不覆盖别人先装的注册表；
 *  - 在 Node（无 DOM）环境里可加载、可 apply。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import plugin, {
  DEFAULT_VIEWPORT_POLICY,
  PLUGIN_ID,
  VIEWPORT3D_CAPABILITY,
  VIEWPORT3D_GLOBAL_KEY,
  VIEWPORT_PLUGIN_CAPABILITIES,
  clampDevicePixelRatio,
  createViewport3dRegistry,
} from '../index.js'

import {
  DEFAULT_VIEWPORT_POLICY as SERVER_POLICY,
  PLUGIN_ID as SERVER_PLUGIN_ID,
  VIEWPORT3D_CAPABILITY as SERVER_CAPABILITY,
  VIEWPORT_PLUGIN_CAPABILITIES as SERVER_CAPABILITIES,
  clampDevicePixelRatio as serverClamp,
} from '../../src/index.ts'

/** 一个记录所有 UI 注册调用的假 facade。 */
function fakeApi() {
  const calls = []
  const record = (name) => (...args) => {
    calls.push([name, args])
    return () => {}
  }
  return {
    calls,
    registerPanel: record('registerPanel'),
    registerRegionContribution: record('registerRegionContribution'),
    registerSettingsSection: record('registerSettingsSection'),
    registerDockTab: record('registerDockTab'),
    registerRibbonTab: record('registerRibbonTab'),
    registerRibbonCommand: record('registerRibbonCommand'),
    registerStatusItem: record('registerStatusItem'),
    setWorkspaces: record('setWorkspaces'),
    notify: record('notify'),
  }
}

function cleanup() {
  delete globalThis[VIEWPORT3D_GLOBAL_KEY]
}

test('客户端薄插件：常量与服务端入口一致', () => {
  assert.equal(PLUGIN_ID, SERVER_PLUGIN_ID)
  assert.equal(VIEWPORT3D_CAPABILITY, SERVER_CAPABILITY)
  assert.deepEqual(VIEWPORT_PLUGIN_CAPABILITIES, SERVER_CAPABILITIES)
  assert.deepEqual(DEFAULT_VIEWPORT_POLICY, SERVER_POLICY)
  for (const dpr of [0, 0.75, 1.5, 3, Number.NaN]) {
    assert.equal(clampDevicePixelRatio(dpr, 2), serverClamp(dpr, 2))
  }
  assert.deepEqual(plugin.capabilities, VIEWPORT_PLUGIN_CAPABILITIES)
  assert.equal(plugin.id, PLUGIN_ID)
})

test('apply：不注册任何 UI，只安装全局注册表；卸载后摘掉', () => {
  cleanup()
  const api = fakeApi()
  try {
    const dispose = plugin.apply(api)
    assert.deepEqual(api.calls, [], '薄插件不得注册 Ribbon/面板/dock/设置/通知')

    const registry = globalThis[VIEWPORT3D_GLOBAL_KEY]
    assert.ok(registry !== undefined, '应安装全局注册表')
    assert.equal(registry.pluginId, PLUGIN_ID)
    assert.equal(registry.capability, VIEWPORT3D_CAPABILITY)
    assert.deepEqual(registry.policy, DEFAULT_VIEWPORT_POLICY)
    assert.equal(registry.available(), true)
    assert.equal(typeof registry.createHost, 'function')
    assert.equal(typeof registry.registerProvider, 'function')

    assert.equal(typeof dispose, 'function')
    dispose()
    assert.equal(globalThis[VIEWPORT3D_GLOBAL_KEY], undefined, '卸载后不留悬空注册表')
  } finally {
    cleanup()
  }
})

test('注册表：策略补 DPR/autoStart；显式参数优先', () => {
  const seen = []
  const registry = createViewport3dRegistry({
    policy: { ...DEFAULT_VIEWPORT_POLICY, maxPixelRatio: 1.5 },
    devicePixelRatio: () => 4,
    createHost: (options) => {
      seen.push(options)
      return { fake: true }
    },
  })
  registry.createHost({ container: 'host' })
  assert.equal(seen[0].pixelRatio, 1.5)
  assert.equal(seen[0].autoStart, true)

  registry.createHost({ container: 'host-2', pixelRatio: 1, autoStart: false })
  assert.equal(seen[1].pixelRatio, 1)
  assert.equal(seen[1].autoStart, false)
})

test('注册表：provider 注册入口按 kind 选表并可注销', () => {
  const calls = []
  const host = {
    addSceneProvider: (provider) => calls.push(`add:scene:${provider.id}`),
    removeSceneProvider: (id) => calls.push(`remove:scene:${id}`),
    addPickProvider: (provider) => calls.push(`add:pick:${provider.id}`),
    removePickProvider: (id) => calls.push(`remove:pick:${id}`),
    addOverlayProvider: (provider) => calls.push(`add:overlay:${provider.id}`),
    removeOverlayProvider: (id) => calls.push(`remove:overlay:${id}`),
  }
  const registry = createViewport3dRegistry({ createHost: () => ({}) })
  const cases = [
    ['scene', { id: 'scene-a' }],
    ['pick', { id: 'pick-b' }],
    ['overlay', { id: 'overlay-c' }],
  ]
  for (const [kind, provider] of cases) {
    registry.registerProvider(host, kind, provider)()
  }
  assert.deepEqual(calls, [
    'add:scene:scene-a',
    'remove:scene:scene-a',
    'add:pick:pick-b',
    'remove:pick:pick-b',
    'add:overlay:overlay-c',
    'remove:overlay:overlay-c',
  ])
  assert.throws(() => registry.registerProvider(host, 'unknown', { id: 'x' }), /未知 provider kind/)
})

test('apply：不覆盖先安装的注册表；卸载只摘自己装的', () => {
  cleanup()
  const previous = { pluginId: 'previous' }
  globalThis[VIEWPORT3D_GLOBAL_KEY] = previous
  try {
    const first = plugin.apply(fakeApi())
    const installed = globalThis[VIEWPORT3D_GLOBAL_KEY]
    assert.notEqual(installed, previous)

    const second = plugin.apply(fakeApi())
    const secondInstalled = globalThis[VIEWPORT3D_GLOBAL_KEY]
    assert.notEqual(secondInstalled, installed)

    // 先卸载后装的：恢复到 first 的注册表。
    second()
    assert.equal(globalThis[VIEWPORT3D_GLOBAL_KEY], installed)
    // 再卸载 first：恢复安装前的 previous。
    first()
    assert.equal(globalThis[VIEWPORT3D_GLOBAL_KEY], previous)
  } finally {
    cleanup()
  }
})
