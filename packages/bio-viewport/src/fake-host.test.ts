/**
 * 契约测试骨架（Phase 0）：不接业务、不碰浏览器。
 *
 * 用**假宿主**钉住 `ViewportHost` 的生命周期语义。Phase 1 的真实 host 必须
 * 复用同一组断言——把 `createFakeViewportHost` 换成 `createViewportHost`，
 * 测试内容不变（见 `docs/viewport-core-migration.md` §3）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  INTERACTION_MODES,
  ProviderRegistrationError,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from './contracts.ts'
import type {
  OverlayProvider,
  PickProvider,
  SceneProvider,
  ViewportHost,
  ViewportInteractionMode,
  ViewportUnits,
} from './contracts.ts'
import { createFakeViewportHost } from './testing/fake-host.ts'

interface Recorders {
  readonly log: string[]
  readonly scene: (id: string) => SceneProvider
  readonly pick: (id: string) => PickProvider
  readonly overlay: (id: string) => OverlayProvider
}

function recorders(): Recorders {
  const log: string[] = []
  return {
    log,
    scene: (id) => ({
      id,
      build: () => log.push(`build:${id}`),
      dispose: () => log.push(`dispose:${id}`),
    }),
    pick: (id) => ({
      id,
      pickables: () => [],
      resolve: () => ({ kind: 'fake', id }),
    }),
    overlay: (id) => ({
      id,
      render: () => log.push(`render:${id}`),
      dispose: () => log.push(`dispose:${id}`),
    }),
  }
}

function host(units: ViewportUnits = { length: 'm' }) {
  const container = Object.freeze({ kind: 'fake-container' })
  return createFakeViewportHost({ container, units })
}

test('三类 provider 注册后可读，build/render 由调用方驱动', () => {
  const { log, scene, pick, overlay } = recorders()
  const viewport = host()
  const sceneProvider = scene('struct-model')
  const pickProvider = pick('struct-pick')
  const overlayProvider = overlay('struct-colorbar')

  viewport.addSceneProvider(sceneProvider)
  viewport.addPickProvider(pickProvider)
  viewport.addOverlayProvider(overlayProvider)

  assert.equal(viewport.sceneProviders.length, 1)
  assert.equal(viewport.pickProviders.length, 1)
  assert.equal(viewport.overlayProviders.length, 1)
  assert.deepEqual(viewport.sceneProviders.map((item) => item.id), ['struct-model'])
  assert.deepEqual(viewport.pickProviders.map((item) => item.id), ['struct-pick'])
  assert.deepEqual(viewport.overlayProviders.map((item) => item.id), ['struct-colorbar'])

  // 假宿主不主动调用 build/render（真实 host 的渲染循环负责）；这里只证明
  // provider 实例与契约对齐，领域实现可以直接被调用。
  sceneProvider.build({ scene: viewport.scene, units: { length: 'm' } })
  pickProvider.pickables()
  overlayProvider.render({
    camera: viewport.camera,
    width: 800,
    height: 600,
    pixelRatio: 2,
    units: { length: 'm' },
    interactionMode: viewport.interactionMode,
  })
  assert.deepEqual(log, ['build:struct-model', 'render:struct-colorbar'])
})

test('同一 kind 重复 id 抛错；跨 kind 同 id 允许', () => {
  const { scene, pick, overlay } = recorders()
  const viewport = host()
  viewport.addSceneProvider(scene('shared'))
  viewport.addPickProvider(pick('shared'))
  viewport.addOverlayProvider(overlay('shared'))

  assert.throws(
    () => viewport.addSceneProvider(scene('shared')),
    (error: unknown) => {
      assert.ok(error instanceof ProviderRegistrationError)
      assert.equal(error.name, 'ProviderRegistrationError')
      assert.equal(error.providerKind, 'scene')
      assert.equal(error.providerId, 'shared')
      assert.match(error.message, /id 重复/)
      return true
    },
  )
  // 抛错后注册表不变：失败注册不能留下半截状态。
  assert.equal(viewport.sceneProviders.length, 1)
  assert.equal(viewport.lifecycle.filter((entry) => entry.startsWith('scene:add')).length, 1)
})

test('移除 provider 会调用 dispose 且未注册 id 是 no-op', () => {
  const { log, scene } = recorders()
  const viewport = host()
  viewport.addSceneProvider(scene('model'))

  viewport.removeSceneProvider('missing')
  assert.deepEqual(log, [])

  viewport.removeSceneProvider('model')
  assert.deepEqual(log, ['dispose:model'])
  assert.equal(viewport.sceneProviders.length, 0)
})

test('dispose 按后进先出释放、幂等、清空注册表', () => {
  const { log, scene, pick, overlay } = recorders()
  const viewport = host()
  viewport.addSceneProvider(scene('s1'))
  viewport.addPickProvider(pick('p1'))
  viewport.addOverlayProvider(overlay('o1'))

  viewport.dispose()
  // PickProvider 契约里没有 dispose（拾取不持有可释放资源），所以只看到
  // overlay 与 scene 的释放，且是后进先出。
  assert.deepEqual(log, ['dispose:o1', 'dispose:s1'])
  assert.equal(viewport.disposeCount, 1)
  assert.equal(viewport.disposed, true)
  assert.equal(viewport.sceneProviders.length, 0)
  assert.equal(viewport.pickProviders.length, 0)
  assert.equal(viewport.overlayProviders.length, 0)

  // 幂等：第二次 dispose 不重复释放 provider。
  viewport.dispose()
  assert.deepEqual(log, ['dispose:o1', 'dispose:s1'])
  assert.equal(viewport.disposeCount, 1)
})

test('销毁后再注册 / 改模式 / fit 抛 ViewportDisposedError', () => {
  const { scene } = recorders()
  const viewport = host()
  viewport.dispose()

  assert.throws(() => viewport.addSceneProvider(scene('late')), ViewportDisposedError)
  assert.throws(() => viewport.removeSceneProvider('late'), ViewportDisposedError)
  assert.throws(() => viewport.setInteractionMode('select'), ViewportDisposedError)
  assert.throws(() => viewport.fit(), ViewportDisposedError)
})

test('交互模式取值校验与 fit 计数', () => {
  const viewport = host()
  assert.equal(viewport.interactionMode, 'select')
  assert.equal(viewport.fitCount, 0)

  for (const mode of INTERACTION_MODES) {
    viewport.setInteractionMode(mode)
    assert.equal(viewport.interactionMode, mode)
  }

  viewport.fit()
  viewport.fit()
  assert.equal(viewport.fitCount, 2)

  assert.throws(
    () => viewport.setInteractionMode('pan' as unknown as ViewportInteractionMode),
    (error: unknown) => {
      assert.ok(error instanceof ViewportInteractionModeError)
      assert.match(error.message, /pan/)
      return true
    },
  )
  // 非法值不落地。
  assert.equal(viewport.interactionMode, 'draw')
})

test('假宿主满足 ViewportHost 契约（类型层面）', () => {
  const viewport: ViewportHost = host({ length: 'mm', force: 'kN' })
  assert.equal(typeof viewport.addSceneProvider, 'function')
  assert.equal(typeof viewport.addPickProvider, 'function')
  assert.equal(typeof viewport.addOverlayProvider, 'function')
  assert.equal(typeof viewport.setInteractionMode, 'function')
  assert.equal(typeof viewport.fit, 'function')
  assert.equal(typeof viewport.dispose, 'function')
})
