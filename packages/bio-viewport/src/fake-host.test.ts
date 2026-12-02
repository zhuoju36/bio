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

test('三类 provider 注册后可读；scene 注册即 build，render 仍由调用方驱动', () => {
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

  // 假宿主与真实宿主同一生命周期：scene 注册即 build；overlay 注册即 attach
  // （没定义 attach 时无操作）。帧渲染仍由调用方驱动。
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
  assert.deepEqual(log, ['build:model'])

  viewport.removeSceneProvider('model')
  assert.deepEqual(log, ['build:model', 'dispose:model'])
  assert.equal(viewport.sceneProviders.length, 0)
})

test('dispose 按后进先出释放、幂等、清空注册表', () => {
  const { log, scene, pick, overlay } = recorders()
  const viewport = host()
  viewport.addSceneProvider(scene('s1'))
  viewport.addPickProvider(pick('p1'))
  viewport.addOverlayProvider(overlay('o1'))

  viewport.dispose()
  // 后进先出；PickProvider 未定义 dispose 时只记录注册/清理，不调用领域释放。
  assert.deepEqual(log, ['build:s1', 'dispose:o1', 'dispose:s1'])
  assert.equal(viewport.disposeCount, 1)
  assert.equal(viewport.disposed, true)
  assert.equal(viewport.sceneProviders.length, 0)
  assert.equal(viewport.pickProviders.length, 0)
  assert.equal(viewport.overlayProviders.length, 0)

  // 幂等：第二次 dispose 不重复释放 provider。
  viewport.dispose()
  assert.deepEqual(log, ['build:s1', 'dispose:o1', 'dispose:s1'])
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

/* ───────────────────── Phase 5：所有权 / 广播 / 顺序 ───────────────────── */

test('Phase 5：scene build 拿到 ownership 与 requestRender；移除后资源在 dispose 之后释放', () => {
  const log: string[] = []
  const resources: string[] = []
  const viewport = host()
  const provider: SceneProvider = {
    id: 'model',
    build: (context) => {
      log.push('build:model')
      const geometry = { dispose: () => resources.push('geometry') }
      const material = { dispose: () => resources.push('material') }
      context.ownership.add(geometry)
      context.ownership.add(material)
      // 重复登记同一对象只算一次（防宿主/provider 双释放）。
      context.ownership.add(geometry)
      context.requestRender()
    },
    dispose: () => log.push('dispose:model'),
  }
  viewport.addSceneProvider(provider)
  assert.deepEqual(log, ['build:model'])
  assert.equal(viewport.renderRequests, 1, 'provider 在 build 里调用 requestRender 应计数')
  viewport.removeSceneProvider('model')
  // 先领域清理（provider.dispose），再兜底释放登记的资源，且后进先出。
  assert.deepEqual(resources, ['material', 'geometry'])
  assert.deepEqual(log, ['build:model', 'dispose:model'])
})

test('Phase 5：scene build 抛错时已登记资源被释放，且不进入注册表', () => {
  const resources: string[] = []
  const viewport = host()
  const broken: SceneProvider = {
    id: 'broken',
    build: (context) => {
      context.ownership.add({ dispose: () => resources.push('partial') })
      throw new Error('build 失败')
    },
    dispose: () => {
      throw new Error('不应调用：注册失败的 provider 不会进入注册表')
    },
  }
  assert.throws(() => viewport.addSceneProvider(broken), /build 失败/)
  assert.deepEqual(resources, ['partial'])
  assert.equal(viewport.sceneProviders.length, 0)
})

test('Phase 5：overlay attach 注册时调用一次，attach 资源随移除释放', () => {
  const log: string[] = []
  const viewport = host()
  const overlay: OverlayProvider = {
    id: 'overlay',
    attach: (context) => {
      log.push(`attach:${context.units.length}`)
      context.ownership.add({ dispose: () => log.push('attach-resource') })
    },
    render: () => log.push('render'),
    dispose: () => log.push('dispose'),
  }
  viewport.addOverlayProvider(overlay)
  assert.deepEqual(log, ['attach:m'])
  viewport.removeOverlayProvider('overlay')
  assert.deepEqual(log, ['attach:m', 'dispose', 'attach-resource'])
})

test('Phase 5：dispatchSceneChange 按注册顺序广播给有 update 的 provider，并请求绘制', () => {
  const log: string[] = []
  const viewport = host()
  viewport.addSceneProvider({
    id: 'model',
    build: () => {},
    update: (change) => log.push(`model:${change.kind}`),
    dispose: () => {},
  })
  viewport.addPickProvider({
    id: 'pick',
    pickables: () => [],
    resolve: () => null,
    update: (change) => log.push(`pick:${change.kind}`),
  })
  viewport.addOverlayProvider({
    id: 'overlay',
    render: () => {},
    update: (change) => log.push(`overlay:${change.kind}`),
    dispose: () => {},
  })
  const before = viewport.renderRequests
  viewport.dispatchSceneChange({ kind: 'results' })
  assert.deepEqual(log, ['model:results', 'pick:results', 'overlay:results'])
  assert.equal(viewport.renderRequests, before + 1)
})

test('Phase 5：pick provider 的 dispose 走宿主生命周期；三类 id 快照按注册顺序', () => {
  const log: string[] = []
  const viewport = host()
  viewport.addSceneProvider({ id: 's2', build: () => {}, dispose: () => {} })
  viewport.addSceneProvider({ id: 's1', build: () => {}, dispose: () => {} })
  viewport.addPickProvider({
    id: 'p1',
    pickables: () => [],
    resolve: () => null,
    dispose: () => log.push('dispose:p1'),
  })
  viewport.addOverlayProvider({ id: 'o1', render: () => {}, dispose: () => {} })
  assert.deepEqual(viewport.sceneProviderIds, ['s2', 's1'])
  assert.deepEqual(viewport.pickProviderIds, ['p1'])
  assert.deepEqual(viewport.overlayProviderIds, ['o1'])
  viewport.removePickProvider('p1')
  assert.deepEqual(log, ['dispose:p1'])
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
