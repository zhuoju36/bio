/**
 * M0（ADR-0064）**视口服务**契约测试。
 *
 * 这里钉的不是"注册表能不能存东西"，而是 M0 真正要解决的**生命周期错序**：
 *
 *  1. 插件可能比 `bio-plugin-cad3d` 先 `apply` → **先注册后 attach 必须可用**，
 *     attach 时把已注册的 provider **全部** flush 给宿主；
 *  2. **attach 之前退订**的 provider 不能在 attach 时"复活"；
 *  3. attach 之后再注册 → 立即生效（同一次调用里 add）；
 *  4. detach → 从宿主移除（倒序）且**不 dispose 调用方的对象**；detach 幂等；
 *  5. 重复 attach 抛错（一个服务不能同时被两个宿主"拥有"）；
 *  6. attach 中途失败 → 原子回滚，不留半截状态；
 *  7. 只读网格来源经同一服务暴露（`sceneMesh` / `onSceneMeshChange`）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { OverlayProvider, PickProvider, SceneProvider } from './contracts.ts'
import type { SceneMeshChange, SceneMeshSnapshot } from './scene-mesh.ts'
import type { ViewportHostPort } from './viewport-service.ts'
import { createViewportService } from './viewport-service.ts'
import { createFakeViewportHost } from './testing/fake-host.ts'

/**
 * 记录调用顺序的假宿主端口（结构上实现 `ViewportHostPort`）。
 *
 * `failOn` 模拟真实宿主：`addSceneProvider()` 会调 provider.build()，失败时
 * 抛错且该 provider **不进入**注册表（见 `host/viewport-host.ts`）。
 */
function createFakePort(name = 'port', failOn: string | null = null) {
  const calls: string[] = []
  const live = new Map<string, Set<string>>([
    ['scene', new Set<string>()],
    ['pick', new Set<string>()],
    ['overlay', new Set<string>()],
  ])
  function add(kind: string, id: string): void {
    calls.push(`${name}.add.${kind}:${id}`)
    if (id === failOn) throw new Error('build boom')
    live.get(kind)?.add(id)
  }
  function remove(kind: string, id: string): void {
    calls.push(`${name}.remove.${kind}:${id}`)
    live.get(kind)?.delete(id)
  }
  const port: ViewportHostPort = {
    addSceneProvider(provider) {
      add('scene', provider.id)
    },
    removeSceneProvider(id) {
      remove('scene', id)
    },
    addPickProvider(provider) {
      add('pick', provider.id)
    },
    removePickProvider(id) {
      remove('pick', id)
    },
    addOverlayProvider(provider) {
      add('overlay', provider.id)
    },
    removeOverlayProvider(id) {
      remove('overlay', id)
    },
  }
  return { port, calls, live }
}

/** 三种 provider 的假实现：`dispose` 只记次数（服务**不得**自己调它）。 */
function createProviders(id: string) {
  let disposeCalls = 0
  const scene: SceneProvider = {
    id,
    build() {},
    dispose() {
      disposeCalls += 1
    },
  }
  const pick: PickProvider = {
    id,
    pickables: () => [],
    resolve: () => null,
    dispose() {
      disposeCalls += 1
    },
  }
  const overlay: OverlayProvider = {
    id,
    render() {},
    dispose() {
      disposeCalls += 1
    },
  }
  return {
    scene,
    pick,
    overlay,
    get disposeCalls() {
      return disposeCalls
    },
  }
}

function fakeSnapshot(revision: number): SceneMeshSnapshot {
  return { revision, lengthUnit: 'mm', meshes: [] }
}

test('视口服务：先注册后 attach —— attach 时把已注册 provider 全部 flush（按注册顺序）', () => {
  const service = createViewportService()
  const bodies = createProviders('cad3d-bodies')
  const sunlight = createProviders('sunlight-overlay')
  service.registerSceneProvider(bodies.scene)
  service.registerPickProvider(bodies.pick)
  service.registerOverlayProvider(sunlight.overlay)
  service.registerSceneProvider(sunlight.scene)

  assert.equal(service.attached, false, '未 attach 时 attached=false')
  const { port, calls } = createFakePort()
  const detach = service.attachHost(port)

  assert.equal(service.attached, true)
  assert.deepEqual(calls, [
    'port.add.scene:cad3d-bodies',
    'port.add.pick:cad3d-bodies',
    'port.add.overlay:sunlight-overlay',
    'port.add.scene:sunlight-overlay',
  ])
  detach()
})

test('视口服务：attach 之前拿到的退订函数，在 attach 之后仍能移除宿主上的 provider', () => {
  const service = createViewportService()
  const early = createProviders('early')
  // 关键顺序：退订函数**先**拿到（插件 apply 时），attach 发生在后面。
  const off = service.registerSceneProvider(early.scene)
  const { port, calls } = createFakePort()
  const detach = service.attachHost(port)
  assert.deepEqual(calls, ['port.add.scene:early'])

  off()
  assert.deepEqual(
    calls,
    ['port.add.scene:early', 'port.remove.scene:early'],
    '早取到的退订函数在 attach 之后仍然生效',
  )

  detach()
  assert.equal(calls.length, 2, '已退订的 provider 不会被 detach 再移除一次')
})

test('视口服务：attach 之后注册立即生效（同一次调用里 add）', () => {
  const service = createViewportService()
  const { port, calls } = createFakePort()
  const detach = service.attachHost(port)
  assert.deepEqual(calls, [], '没有注册就没有 add')

  const late = createProviders('later')
  service.registerOverlayProvider(late.overlay)
  assert.deepEqual(calls, ['port.add.overlay:later'], 'attach 后注册立刻进宿主')
  detach()
})

test('视口服务：attach 之前退订的 provider 在 attach 时不出现', () => {
  const service = createViewportService()
  const kept = createProviders('kept')
  const cancelled = createProviders('cancelled')
  const offKept = service.registerSceneProvider(kept.scene)
  const offCancelled = service.registerSceneProvider(cancelled.scene)
  offCancelled()
  assert.equal(typeof offKept, 'function')

  const { port, calls } = createFakePort()
  const detach = service.attachHost(port)
  assert.deepEqual(calls, ['port.add.scene:kept'], '退订过的 provider 不参与 flush')
  detach()
})

test('视口服务：detach 从宿主倒序移除，且不 dispose 调用方对象；detach 幂等', () => {
  const service = createViewportService()
  const bodies = createProviders('bodies')
  const sunlight = createProviders('sunlight')
  service.registerSceneProvider(bodies.scene)
  service.registerOverlayProvider(sunlight.overlay)

  const { port, calls, live } = createFakePort()
  const detach = service.attachHost(port)
  calls.length = 0

  detach()
  assert.deepEqual(
    calls,
    ['port.remove.overlay:sunlight', 'port.remove.scene:bodies'],
    'detach 按注册倒序移除（后注册的先摘）',
  )
  assert.equal(service.attached, false)
  assert.equal(live.get('scene')?.size, 0)
  assert.equal(live.get('overlay')?.size, 0)
  assert.equal(
    bodies.disposeCalls + sunlight.disposeCalls,
    0,
    '服务不调用 provider.dispose：释放语义归宿主，服务不重复动调用方对象',
  )

  detach()
  assert.equal(calls.length, 2, 'detach 幂等：第二次不再碰宿主')
})

test('视口服务：detach 后重新 attach 新宿主 —— 已注册的 provider 重新 flush', () => {
  const service = createViewportService()
  const bodies = createProviders('bodies')
  service.registerSceneProvider(bodies.scene)

  const first = createFakePort('first')
  const detachFirst = service.attachHost(first.port)
  detachFirst()
  assert.equal(service.attached, false)

  const second = createFakePort('second')
  const detachSecond = service.attachHost(second.port)
  assert.deepEqual(second.calls, ['second.add.scene:bodies'], '换宿主后重新 flush')
  detachSecond()
})

test('视口服务：重复 attach 抛错（同一服务不能同时持有两个宿主）', () => {
  const service = createViewportService()
  const first = createFakePort('first')
  const second = createFakePort('second')
  const detach = service.attachHost(first.port)
  assert.throws(() => service.attachHost(second.port), /已经附着到一个视口宿主/)
  assert.deepEqual(second.calls, [], '第二个宿主一次 add 都不能收到')
  assert.equal(service.attached, true, '原宿主仍然有效')
  detach()
})

test('视口服务：跨 kind 同 id 允许，同 kind 重复 id 抛错（不静默覆盖）', () => {
  const service = createViewportService()
  const sameId = createProviders('shared')
  service.registerSceneProvider(sameId.scene)
  assert.doesNotThrow(() => service.registerOverlayProvider(sameId.overlay))
  assert.throws(() => service.registerSceneProvider(createProviders('shared').scene), /同种 scene provider id/)

  const { port, calls } = createFakePort()
  service.attachHost(port)
  assert.deepEqual(calls, ['port.add.scene:shared', 'port.add.overlay:shared'])
})

test('视口服务：attach 中途 provider 抛错 → 原子回滚，服务回到未附着', () => {
  const service = createViewportService()
  const good = createProviders('good')
  service.registerSceneProvider(good.scene)
  const broken: SceneProvider = {
    id: 'broken',
    build() {
      throw new Error('build boom')
    },
    dispose() {},
  }
  const offBroken = service.registerSceneProvider(broken)

  const { port, calls, live } = createFakePort('port', 'broken')
  assert.throws(() => service.attachHost(port), /build boom/)
  assert.equal(service.attached, false)
  assert.deepEqual(
    calls,
    ['port.add.scene:good', 'port.add.scene:broken', 'port.remove.scene:good'],
    '已加给宿主的 provider 要按倒序摘掉，不留半截装配',
  )
  assert.equal(live.get('scene')?.size, 0)

  // 把坏 provider 退订之后还能重试：一次失败不会让之前的注册丢失。
  offBroken()
  const fixed = createFakePort('fixed')
  const detach = service.attachHost(fixed.port)
  assert.deepEqual(fixed.calls, ['fixed.add.scene:good'])
  detach()
})

test('视口服务：非法端口 / 非法 provider 抛 TypeError', () => {
  const service = createViewportService()
  assert.throws(() => service.attachHost({} as unknown as ViewportHostPort), /缺少 addSceneProvider/)
  assert.throws(
    () => service.registerSceneProvider({ id: '' } as unknown as SceneProvider),
    /id 必须是非空字符串/,
  )
})

test('视口服务：只读网格来源经服务暴露（sceneMesh / onSceneMeshChange）', () => {
  const service = createViewportService()
  assert.equal(service.sceneMesh(), null, '没有来源时是 null')

  const listeners = new Set<(change: SceneMeshChange) => void>()
  let revision = 1
  const source = {
    id: 'cad3d-bodies',
    snapshot: () => fakeSnapshot(revision),
    subscribe(listener: (change: SceneMeshChange) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  const off = service.registerSceneMeshSource(source)
  assert.equal(service.sceneMesh()?.revision, 1)

  const received: SceneMeshChange[] = []
  const offChange = service.onSceneMeshChange((change) => {
    received.push(change)
  })
  revision = 2
  for (const listener of [...listeners]) listener({ revision: 2, kinds: ['visibility'] })
  assert.deepEqual(received, [{ revision: 2, kinds: ['visibility'] }])
  assert.equal(service.sceneMesh()?.revision, 2)

  offChange()
  off()
  assert.equal(service.sceneMesh(), null)
  for (const listener of [...listeners]) listener({ revision: 3, kinds: ['geometry'] })
  assert.equal(received.length, 1, '退订后不再收到变更')
})

test('视口服务 × 假宿主：flush 真的触发宿主 build/attach；detach 后换宿主可重新 flush', () => {
  const host = createFakeViewportHost({ container: {}, units: { length: 'mm' } })
  const service = createViewportService()
  const events: string[] = []
  const sceneProvider: SceneProvider = {
    id: 'ext-scene',
    build(context) {
      events.push(`build:${context.units.length}`)
    },
    dispose() {
      events.push('dispose:ext-scene')
    },
  }
  const pickProvider: PickProvider = {
    id: 'ext-pick',
    pickables: () => [],
    resolve: () => null,
  }
  const overlayProvider: OverlayProvider = {
    id: 'ext-overlay',
    attach() {
      events.push('attach:ext-overlay')
    },
    render() {},
    dispose() {},
  }
  service.registerSceneProvider(sceneProvider)
  service.registerPickProvider(pickProvider)
  service.registerOverlayProvider(overlayProvider)
  assert.equal(events.length, 0, '未 attach 前不碰宿主（provider 也不 build）')

  const detach = service.attachHost(host)
  assert.deepEqual(host.sceneProviderIds, ['ext-scene'])
  assert.deepEqual(host.pickProviderIds, ['ext-pick'])
  assert.deepEqual(host.overlayProviderIds, ['ext-overlay'])
  assert.deepEqual(events, ['build:mm', 'attach:ext-overlay'], '真宿主的 build/attach 各调一次')

  // attach 之后注册 → 立即进宿主并 build。
  service.registerSceneProvider({
    id: 'late',
    build() {
      events.push('build:late')
    },
    dispose() {},
  })
  assert.deepEqual(host.sceneProviderIds, ['ext-scene', 'late'])
  assert.deepEqual(events, ['build:mm', 'attach:ext-overlay', 'build:late'])

  detach()
  assert.deepEqual(host.sceneProviderIds, [], 'detach 后宿主里没有外部 provider')
  // 边界如实：宿主 remove 的**既有**语义会调 provider.dispose()；服务自己
  // 不调（见上一个用例），所以"释放"这件事仍然只归宿主。
  assert.ok(events.includes('dispose:ext-scene'), '宿主按 remove 语义释放 provider')

  // 换宿主重新 attach：同一个 provider 对象要能被再次 build（新宿主生命周期）。
  const secondHost = createFakeViewportHost({ container: {}, units: { length: 'm' } })
  const detachSecond = service.attachHost(secondHost)
  assert.deepEqual(secondHost.sceneProviderIds, ['ext-scene', 'late'])
  assert.equal(events.filter((event) => event === 'build:m').length, 1, '新宿主重新 build 一次')
  detachSecond()
})
