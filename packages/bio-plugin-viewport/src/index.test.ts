/**
 * 薄插件服务端契约测试（不启浏览器）。
 *
 * 钉住：
 *  - id / capability / policies 是稳定契约；
 *  - `apply` 只 provide `ctx.viewport3d`，不碰全局、不注册 UI；
 *  - 服务默认策略与 host 工厂透传（DPR 夹取、autoStart、显式覆盖）；
 *  - provider 注册入口按 kind 选表，注销调用 host 的 remove；
 *  - 卸载插件后服务槽位消失（profile 热改/禁用不留下悬空服务）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHost } from '@building-in-one/bio-host'
import type {
  CreateViewportHostOptions,
  OverlayProvider,
  PickProvider,
  ProviderKind,
  RealViewportHost,
  SceneProvider,
  ViewportHost,
} from '@building-in-one/bio-viewport'

import plugin, {
  DEFAULT_VIEWPORT_POLICY,
  MAX_PIXEL_RATIO,
  MIN_PIXEL_RATIO,
  PLUGIN_ID,
  VIEWPORT3D_CAPABILITY,
  VIEWPORT_PLUGIN_CAPABILITIES,
  Viewport3dService,
  clampDevicePixelRatio,
  normalizeViewportPolicy,
} from './index.ts'

test('薄插件：id 与 capability 是稳定契约', () => {
  assert.equal(PLUGIN_ID, 'bio-plugin-viewport')
  assert.equal(VIEWPORT3D_CAPABILITY, 'viewport3d')
  assert.deepEqual(VIEWPORT_PLUGIN_CAPABILITIES, ['viewport3d'])
  assert.equal(Object.isFrozen(VIEWPORT_PLUGIN_CAPABILITIES), true)
  assert.equal(plugin.id, PLUGIN_ID)
  assert.deepEqual(plugin.capabilities, VIEWPORT_PLUGIN_CAPABILITIES)
  // 服务端组件**只有**三类成员：没有 registerPanel / registerRibbonTab 之类的 UI 面。
  assert.deepEqual(Object.keys(plugin).toSorted(), ['apply', 'capabilities', 'id'])
})

test('策略：缺省 DPR 上限 2 / 自动首帧 / 按需渲染', () => {
  assert.deepEqual(DEFAULT_VIEWPORT_POLICY, {
    maxPixelRatio: 2,
    autoStart: true,
    loop: 'on-demand',
  })
  assert.equal(Object.isFrozen(DEFAULT_VIEWPORT_POLICY), true)
  assert.deepEqual(normalizeViewportPolicy(), DEFAULT_VIEWPORT_POLICY)
  assert.deepEqual(normalizeViewportPolicy({ maxPixelRatio: 1.5, autoStart: false }), {
    maxPixelRatio: 1.5,
    autoStart: false,
    loop: 'on-demand',
  })
})

test('策略：非法 DPR / loop 启动即报错，不静默回退', () => {
  for (const value of [0, -1, Number.NaN, MIN_PIXEL_RATIO - 0.1, MAX_PIXEL_RATIO + 0.1]) {
    assert.throws(
      () => normalizeViewportPolicy({ maxPixelRatio: value }),
      /viewport3d 策略非法/,
      `maxPixelRatio=${String(value)} 应被拒绝`,
    )
  }
  assert.throws(
    () => normalizeViewportPolicy({ loop: 'always' as never }),
    /loop/,
    '内核只有按需渲染，其它 loop 值必须被拒绝',
  )
})

test('DPR：设备值按上限夹取；非法输入回退 1', () => {
  assert.equal(clampDevicePixelRatio(3, 2), 2)
  assert.equal(clampDevicePixelRatio(1.5, 2), 1.5)
  assert.equal(clampDevicePixelRatio(2, 4), 2)
  assert.equal(clampDevicePixelRatio(Number.NaN, 2), 1)
  assert.equal(clampDevicePixelRatio(0, 2), 1)
})

test('服务：缺省策略把 DPR / autoStart 补进 host 选项', () => {
  const seen: CreateViewportHostOptions[] = []
  const service = new Viewport3dService({
    devicePixelRatio: () => 3,
    createHost: (options) => {
      seen.push(options)
      return { fake: true } as unknown as RealViewportHost
    },
  })
  assert.equal(service.available(), true)
  assert.deepEqual(service.policy, DEFAULT_VIEWPORT_POLICY)

  service.createHost({ container: 'host' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.container, 'host')
  assert.equal(seen[0]?.pixelRatio, 2, 'DPR 3 应被策略上限夹到 2')
  assert.equal(seen[0]?.autoStart, true)

  // 显式参数优先于策略：嵌入方按容器覆盖。
  service.createHost({ container: 'host-2', pixelRatio: 1.25, autoStart: false })
  assert.equal(seen[1]?.pixelRatio, 1.25)
  assert.equal(seen[1]?.autoStart, false)
})

test('服务：策略可覆盖，非法策略构造即失败（可读诊断）', () => {
  const service = new Viewport3dService({
    policy: { maxPixelRatio: 1.5, autoStart: false },
    devicePixelRatio: () => 4,
    createHost: () => ({}) as unknown as RealViewportHost,
  })
  assert.deepEqual(service.policy, {
    maxPixelRatio: 1.5,
    autoStart: false,
    loop: 'on-demand',
  })
  assert.throws(
    () => new Viewport3dService({ policy: { maxPixelRatio: 9 } }),
    /viewport3d 策略非法/,
  )
})

test('服务：provider 注册入口按 kind 选表，注销调用 host 的 remove', () => {
  const calls: string[] = []
  const host = {
    addSceneProvider: (provider: SceneProvider) => calls.push(`add:scene:${provider.id}`),
    removeSceneProvider: (id: string) => calls.push(`remove:scene:${id}`),
    addPickProvider: (provider: PickProvider) => calls.push(`add:pick:${provider.id}`),
    removePickProvider: (id: string) => calls.push(`remove:pick:${id}`),
    addOverlayProvider: (provider: OverlayProvider) => calls.push(`add:overlay:${provider.id}`),
    removeOverlayProvider: (id: string) => calls.push(`remove:overlay:${id}`),
  } as unknown as ViewportHost
  const service = new Viewport3dService({
    createHost: () => ({}) as unknown as RealViewportHost,
  })
  const cases: { kind: ProviderKind; provider: SceneProvider | PickProvider | OverlayProvider }[] = [
    { kind: 'scene', provider: { id: 'scene-a', build() {}, dispose() {} } },
    {
      kind: 'pick',
      provider: { id: 'pick-b', pickables: () => [], resolve: () => null },
    },
    { kind: 'overlay', provider: { id: 'overlay-c', render() {}, dispose() {} } },
  ]
  for (const entry of cases) {
    const remove = service.registerProvider(host, entry.kind, entry.provider)
    remove()
  }
  assert.deepEqual(calls, [
    'add:scene:scene-a',
    'remove:scene:scene-a',
    'add:pick:pick-b',
    'remove:pick:pick-b',
    'add:overlay:overlay-c',
    'remove:overlay:overlay-c',
  ])
})

test('装配：apply 只 provide ctx.viewport3d；卸载后槽位消失且不留全局桥', async () => {
  const host = createHost()
  await host.start()
  try {
    assert.equal(host.ctx.get('viewport3d'), undefined)
    const fiber = host.use(plugin)
    await fiber
    const service = host.ctx.get('viewport3d')
    assert.ok(service instanceof Viewport3dService, 'ctx.viewport3d 应是服务实例')
    assert.equal(service.capability, VIEWPORT3D_CAPABILITY)
    assert.equal(service.pluginId, PLUGIN_ID)
    // 服务端入口不安装浏览器全局注册表（那是 client/index.js 的职责）。
    assert.equal(
      (globalThis as { readonly __bioViewport3d?: unknown }).__bioViewport3d,
      undefined,
      '服务端 apply 不得产生浏览器全局副作用',
    )
  } finally {
    await host.stop()
  }
  assert.equal(host.ctx.get('viewport3d'), undefined, '卸载后服务槽位必须消失')
})

test('装配：配置来自 profile 清单，可覆盖 DPR / autoStart', async () => {
  const host = createHost()
  await host.start()
  try {
    const fiber = host.use(plugin, { maxPixelRatio: 1.5, autoStart: false })
    await fiber
    const service = host.ctx.get('viewport3d') as Viewport3dService
    assert.deepEqual(service.policy, {
      maxPixelRatio: 1.5,
      autoStart: false,
      loop: 'on-demand',
    })
  } finally {
    await host.stop()
  }
})
