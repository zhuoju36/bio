/**
 * 真实 `createViewportHost` 的**契约测试**（Node，无 WebGL / 无 DOM）。
 *
 * Phase 0 的 `fake-host.test.ts` 钉住的是生命周期语义；这里用同一套语义验证
 * 真实宿主实现：renderer / camera / controls / 渲染循环 / resize / DPR /
 * dispose / fit / zoom extents。
 *
 * 没有 WebGL 上下文，所以只注入两样东西：假 renderer 与假 controls；
 * scene / camera / 数学仍用真实 three 对象。帧调度与 ResizeObserver 也注入，
 * 从而在 Node 里逐帧断言"该画才画、空闲不占帧、销毁后不再画"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  ProviderRegistrationError,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from './contracts.ts'
import type { OverlayProvider, PickProvider, SceneProvider } from './contracts.ts'
import { createViewportHost, fitDistance } from './host/viewport-host.ts'
import type { ViewportHostInternals } from './host/viewport-host.ts'
import type { CreateViewportHostOptions } from './host/types.ts'

interface FakeContainer {
  clientWidth: number
  clientHeight: number
  readonly appended: unknown[]
  appendChild(element: unknown): void
}

interface FakeCanvas {
  tabIndex: number
  style: { cssText: string }
  removed: boolean
  remove(): void
}

interface FakeRenderer {
  domElement: FakeCanvas
  readonly calls: {
    setPixelRatio: number[]
    setSize: Array<[number, number, boolean | undefined]>
    render: number
    dispose: number
    forceContextLoss: number
  }
  setPixelRatio(value: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  render(scene: unknown, camera: unknown): void
  dispose(): void
  forceContextLoss(): void
}

interface FakeControls {
  target: THREE.Vector3
  enableDamping: boolean
  screenSpacePanning: boolean
  zoomSpeed: number
  rotateSpeed: number
  panSpeed: number
  minDistance: number
  maxDistance: number
  readonly disposed: boolean
  update(): boolean
  addEventListener(name: string, listener: () => void): void
  removeEventListener(name: string, listener: () => void): void
  dispose(): void
  /** 测试工具：模拟 OrbitControls 的 change 事件。 */
  fireChange(): void
}

function makeContainer(width = 800, height = 600): FakeContainer {
  const appended: unknown[] = []
  return {
    clientWidth: width,
    clientHeight: height,
    appended,
    appendChild(element: unknown) {
      appended.push(element)
    },
  }
}

function makeRenderer(): FakeRenderer {
  const canvas: FakeCanvas = {
    tabIndex: -1,
    style: { cssText: '' },
    removed: false,
    remove() {
      this.removed = true
    },
  }
  const calls: FakeRenderer['calls'] = {
    setPixelRatio: [],
    setSize: [],
    render: 0,
    dispose: 0,
    forceContextLoss: 0,
  }
  return {
    domElement: canvas,
    calls,
    setPixelRatio(value) {
      calls.setPixelRatio.push(value)
    },
    setSize(width, height, updateStyle) {
      calls.setSize.push([width, height, updateStyle])
    },
    render() {
      calls.render += 1
    },
    dispose() {
      calls.dispose += 1
    },
    forceContextLoss() {
      calls.forceContextLoss += 1
    },
  }
}

function makeControls(camera: THREE.PerspectiveCamera): FakeControls {
  const listeners = new Set<() => void>()
  return {
    target: new THREE.Vector3(),
    enableDamping: true,
    screenSpacePanning: false,
    zoomSpeed: 1,
    rotateSpeed: 1,
    panSpeed: 1,
    minDistance: 0,
    maxDistance: Infinity,
    disposed: false,
    update() {
      return false
    },
    addEventListener(name, listener) {
      if (name === 'change') listeners.add(listener)
    },
    removeEventListener(name, listener) {
      if (name === 'change') listeners.delete(listener)
    },
    dispose() {
      // 用闭包变量标记（对象字面量里 readonly 只是类型约束）。
      ;(this as { disposed: boolean }).disposed = true
    },
    fireChange() {
      for (const listener of [...listeners]) listener()
    },
  }
}

interface Harness {
  readonly host: ReturnType<typeof createViewportHost>
  readonly renderer: FakeRenderer
  readonly controls: FakeControls
  readonly container: FakeContainer
  readonly options: CreateViewportHostOptions
  readonly pendingFrames: () => number
  readonly runFrame: () => boolean
  readonly resizeCallbacks: Array<() => void>
  readonly tick: (ms: number) => void
  readonly clock: () => number
}

function harness(overrides: Partial<CreateViewportHostOptions> = {}): Harness {
  const container = makeContainer()
  const renderer = makeRenderer()
  const controlsRef: { current: FakeControls | null } = { current: null }
  const callbacks = new Map<number, () => void>()
  let nextFrameId = 1
  let clock = 0
  const resizeCallbacks: Array<() => void> = []

  const internals: ViewportHostInternals = {
    createRenderer: () => renderer,
    createControls: (camera) => {
      const controls = makeControls(camera)
      controlsRef.current = controls
      return controls
    },
    now: () => clock,
    requestFrame: (callback) => {
      const id = nextFrameId
      nextFrameId += 1
      callbacks.set(id, callback)
      return id
    },
    cancelFrame: (handle) => {
      callbacks.delete(handle)
    },
    devicePixelRatio: () => 2,
    observeResize: (_target, callback) => {
      resizeCallbacks.push(callback)
      return () => {
        const index = resizeCallbacks.indexOf(callback)
        if (index !== -1) resizeCallbacks.splice(index, 1)
      }
    },
  }

  const options: CreateViewportHostOptions = {
    container,
    units: { length: 'm', force: 'kN' },
    cameraOptions: { fov: 45, near: 0.1, far: 500, position: [13, -10, 9], up: [0, 0, 1] },
    controlsOptions: {
      target: [3, 0, 2],
      enableDamping: false,
      screenSpacePanning: true,
      zoomSpeed: 0.9,
    },
    rendererOptions: { antialias: true },
    ...overrides,
  }

  const host = createViewportHost(options, internals)
  const controls = controlsRef.current
  assert.ok(controls !== null, 'controls 应已创建')

  return {
    host,
    renderer,
    controls,
    container,
    options,
    pendingFrames: () => callbacks.size,
    runFrame: () => {
      const first = callbacks.entries().next()
      if (first.done === true) return false
      const [id, callback] = first.value
      callbacks.delete(id)
      callback()
      return true
    },
    resizeCallbacks,
    tick: (ms) => {
      clock += ms
    },
    clock: () => clock,
  }
}

function sceneProvider(id: string, log: string[]): SceneProvider {
  return {
    id,
    build: ({ scene }) => {
      log.push(`build:${id}`)
      ;(scene as THREE.Scene).add(new THREE.Group())
    },
    dispose: () => log.push(`dispose:${id}`),
  }
}

function overlayProvider(id: string, log: string[]): OverlayProvider {
  return {
    id,
    render: ({ width, height, pixelRatio, interactionMode }) => {
      log.push(`render:${id}:${width}x${height}@${pixelRatio}:${interactionMode}`)
    },
    dispose: () => log.push(`dispose:${id}`),
  }
}

function pickProvider(id: string): PickProvider {
  return {
    id,
    pickables: () => [],
    resolve: () => null,
  }
}

/* ───────────────────────── 创建 / 初始状态 ───────────────────────── */

test('创建：renderer/scene/camera/controls 各一份，画布挂进容器，初始 size/aspect/DPR 就绪', () => {
  const view = harness()
  assert.ok(view.container.appended.includes(view.renderer.domElement), '画布应挂到容器')
  assert.equal(view.renderer.domElement.tabIndex, 0)
  assert.match(view.renderer.domElement.style.cssText, /width:100%/)
  assert.deepEqual(view.renderer.calls.setPixelRatio, [2])
  assert.deepEqual(view.renderer.calls.setSize, [[800, 600, false]])
  assert.equal(view.host.state.width, 800)
  assert.equal(view.host.state.height, 600)
  assert.equal(view.host.state.pixelRatio, 2)
  assert.equal(view.host.state.disposed, false)
  // 默认投影是透视；`camera` 的类型是"透视 | 正交"，这里断言初始态是透视。
  const camera = view.host.camera as THREE.PerspectiveCamera
  assert.ok(camera.isPerspectiveCamera === true)
  assert.equal(camera.aspect, 800 / 600)
  assert.equal(camera.fov, 45)
  assert.deepEqual(camera.position.toArray(), [13, -10, 9])
  assert.deepEqual(camera.up.toArray(), [0, 0, 1])
  assert.deepEqual(view.host.controls.target.toArray(), [3, 0, 2])
  assert.equal(view.host.controls.enableDamping, false)
  assert.equal(view.host.controls.screenSpacePanning, true)
  assert.equal(view.host.controls.zoomSpeed, 0.9)
  assert.equal(view.host.units.force, 'kN')
  assert.equal(view.host.interactionMode, 'select')
})

test('首帧：创建后只排一帧；run 一次即渲染一次，随后空闲不再排帧', () => {
  const view = harness()
  assert.equal(view.pendingFrames(), 1, 'autoStart 应只排一帧')
  const events: number[] = []
  view.host.on('frame', (event) => events.push(event.frameCount))
  assert.equal(view.runFrame(), true)
  assert.equal(view.renderer.calls.render, 1)
  assert.deepEqual(events, [1])
  assert.equal(view.host.state.frameCount, 1)
  assert.equal(view.pendingFrames(), 0, '空闲不应继续占 rAF')
})

test('requestRender 合并同帧多次请求；销毁后 requestRender 是 no-op', () => {
  const view = harness()
  view.runFrame()
  view.host.requestRender()
  view.host.requestRender()
  view.host.requestRender()
  assert.equal(view.pendingFrames(), 1, '同一帧只排一次')
  view.runFrame()
  assert.equal(view.renderer.calls.render, 2)

  view.host.dispose()
  view.host.requestRender()
  assert.equal(view.pendingFrames(), 0)
})

test('controls 的 change 事件会触发一次按需渲染', () => {
  const view = harness()
  view.runFrame()
  assert.equal(view.renderer.calls.render, 1)
  view.controls.fireChange()
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
  assert.equal(view.renderer.calls.render, 2)
})

test('resize：更新 size / aspect / DPR 并广播 resize 事件', () => {
  const view = harness()
  view.runFrame()
  const resizes: Array<{ width: number; height: number; pixelRatio: number }> = []
  view.host.on('resize', (event) => resizes.push(event))

  view.container.clientWidth = 1000
  view.container.clientHeight = 500
  assert.equal(view.resizeCallbacks.length, 1)
  view.resizeCallbacks[0]!()

  assert.deepEqual(view.renderer.calls.setSize.at(-1), [1000, 500, false])
  assert.equal(view.host.state.width, 1000)
  assert.equal(view.host.state.height, 500)
  assert.equal((view.host.camera as THREE.PerspectiveCamera).aspect, 2)
  assert.deepEqual(resizes, [{ width: 1000, height: 500, pixelRatio: 2 }])
  // resize 会请求一帧。
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
})

test('DPR 变化：resolvePixelRatio 只在值变化时重设', () => {
  const container = makeContainer()
  const renderer = makeRenderer()
  let dpr = 1
  const view = createViewportHost(
    { container, units: { length: 'm' } },
    {
      createRenderer: () => renderer,
      createControls: (camera) => makeControls(camera),
      requestFrame: () => 1,
      cancelFrame: () => {},
      devicePixelRatio: () => dpr,
      observeResize: () => () => {},
    },
  )
  assert.deepEqual(renderer.calls.setPixelRatio, [1])
  assert.equal(view.state.pixelRatio, 1)

  dpr = 1.5
  view.resize()
  assert.deepEqual(renderer.calls.setPixelRatio, [1, 1.5])
  assert.equal(view.state.pixelRatio, 1.5)

  view.resize()
  assert.deepEqual(renderer.calls.setPixelRatio, [1, 1.5], 'DPR 未变不重复设置')
})

test('渲染器选项原样透传给 renderer 工厂', () => {
  const container = makeContainer()
  const seen: Array<Readonly<Record<string, unknown>>> = []
  createViewportHost(
    {
      container,
      units: { length: 'm' },
      rendererOptions: { antialias: true, alpha: false },
    },
    {
      createRenderer: (parameters) => {
        seen.push(parameters)
        return makeRenderer()
      },
      createControls: (camera) => makeControls(camera),
      requestFrame: () => 1,
      cancelFrame: () => {},
      observeResize: () => () => {},
    },
  )
  assert.deepEqual(seen, [{ antialias: true, alpha: false }])
})

/* ───────────────────────── 帧钩子 / overlay ───────────────────────── */

test('帧回调在 render 之前拿到 moved/delta；afterRender 在 render 之后', () => {
  const view = harness()
  const calls: string[] = []
  view.host.addFrameHandler((state) => {
    calls.push(`frame:${state.moved}`)
  })
  view.host.addAfterRenderHandler(() => {
    calls.push('after')
  })
  view.runFrame()
  // 首帧 dirty（不是 moved），render 之后 afterRender。
  assert.deepEqual(calls, ['frame:false', 'after'])
})

test('帧回调 return { continue: true } 会继续排下一帧', () => {
  const view = harness()
  let remaining = 2
  view.host.addFrameHandler(() => {
    if (remaining > 0) {
      remaining -= 1
      return { continue: true }
    }
    return undefined
  })
  view.runFrame()
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
  assert.equal(view.pendingFrames(), 0)
})

test('overlay provider 在每帧 render 后拿到相机/尺寸/DPR/单位/交互模式', () => {
  const view = harness()
  const log: string[] = []
  view.host.addOverlayProvider(overlayProvider('colorbar', log))
  view.runFrame()
  assert.deepEqual(log, ['render:colorbar:800x600@2:select'])

  view.host.setInteractionMode('gumball')
  view.host.requestRender()
  view.runFrame()
  assert.deepEqual(log.at(-1), 'render:colorbar:800x600@2:gumball')
})

/* ───────────────────────── provider 生命周期 ───────────────────────── */

test('scene provider：注册即 build，移除调用 dispose；未注册 id 是 no-op', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider(sceneProvider('model', log))
  assert.deepEqual(log, ['build:model'])
  view.host.removeSceneProvider('missing')
  assert.deepEqual(log, ['build:model'])
  view.host.removeSceneProvider('model')
  assert.deepEqual(log, ['build:model', 'dispose:model'])
})

test('同一 kind 重复 id 抛错且不留半截状态；跨 kind 同 id 允许', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider(sceneProvider('shared', log))
  view.host.addPickProvider(pickProvider('shared'))
  view.host.addOverlayProvider(overlayProvider('shared', log))
  assert.throws(
    () => view.host.addSceneProvider(sceneProvider('shared', log)),
    (error: unknown) => {
      assert.ok(error instanceof ProviderRegistrationError)
      assert.equal(error.providerKind, 'scene')
      assert.equal(error.providerId, 'shared')
      return true
    },
  )
  assert.deepEqual(log, ['build:shared'])
})

test('dispose 按后进先出释放 provider，并触发 resize/frame 监听清理与 dispose 事件', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider(sceneProvider('s1', log))
  view.host.addOverlayProvider(overlayProvider('o1', log))
  view.host.addPickProvider(pickProvider('p1'))
  view.runFrame()

  let disposeEvents = 0
  view.host.on('dispose', () => {
    disposeEvents += 1
  })
  view.host.dispose()
  // 后进先出：o1 先于 s1；pick 没有 dispose。
  assert.deepEqual(log, ['build:s1', 'render:o1:800x600@2:select', 'dispose:o1', 'dispose:s1'])
  assert.equal(disposeEvents, 1)
  assert.equal(view.host.disposed, true)
  assert.equal(view.host.state.disposed, true)
  assert.equal(view.renderer.calls.dispose, 1)
  assert.equal(view.renderer.calls.forceContextLoss, 1)
  assert.equal(view.renderer.domElement.removed, true)
  assert.equal(view.controls.disposed, true)
  assert.equal(view.pendingFrames(), 0)
})

test('重复 dispose 安全：第二次不重复释放', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider(sceneProvider('s1', log))
  view.host.dispose()
  view.host.dispose()
  view.host.dispose()
  assert.deepEqual(log, ['build:s1', 'dispose:s1'])
  assert.equal(view.renderer.calls.dispose, 1)
  assert.equal(view.renderer.calls.forceContextLoss, 1)
})

test('销毁后再注册 / 移除 / 改模式 / fit / flyTo 抛 ViewportDisposedError', () => {
  const view = harness()
  view.host.dispose()
  const log: string[] = []
  assert.throws(() => view.host.addSceneProvider(sceneProvider('late', log)), ViewportDisposedError)
  assert.throws(() => view.host.removeSceneProvider('late'), ViewportDisposedError)
  assert.throws(() => view.host.addPickProvider(pickProvider('late')), ViewportDisposedError)
  assert.throws(() => view.host.addOverlayProvider(overlayProvider('late', log)), ViewportDisposedError)
  assert.throws(() => view.host.setInteractionMode('select'), ViewportDisposedError)
  assert.throws(() => view.host.fit(), ViewportDisposedError)
  assert.throws(() => view.host.flyTo([0, 0, 0], [0, 0, 0]), ViewportDisposedError)
  assert.throws(() => view.host.on('frame', () => {}), ViewportDisposedError)
})

test('交互模式取值校验与非法值不落地', () => {
  const view = harness()
  view.host.setInteractionMode('draw')
  assert.equal(view.host.interactionMode, 'draw')
  assert.throws(
    () => view.host.setInteractionMode('pan' as unknown as 'select'),
    ViewportInteractionModeError,
  )
  assert.equal(view.host.interactionMode, 'draw')
})

/* ───────────────────────── fit / zoom extents ───────────────────────── */

test('fit(box)：相机放到包围球外、target=球心、裁剪面与距离限制更新', () => {
  const view = harness()
  view.runFrame()
  const box = new THREE.Box3(
    new THREE.Vector3(-2, -2, -2),
    new THREE.Vector3(2, 2, 2),
  )
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  const radius = Math.max(sphere.radius, 0.5)
  assert.equal(view.host.fit(box, { animate: false }), true)
  assert.equal(view.host.camera.near, Math.max(0.02, radius * 0.01))
  assert.equal(view.host.camera.far, Math.max(400, radius * 200))
  assert.equal(view.host.controls.minDistance, radius * 0.15)
  assert.equal(view.host.controls.maxDistance, radius * 40)
  assert.deepEqual(view.host.controls.target.toArray(), sphere.center.toArray())
  const perspectiveCamera = view.host.camera as THREE.PerspectiveCamera
  const expectedDistance = fitDistance(
    radius,
    perspectiveCamera.fov,
    perspectiveCamera.aspect,
    1.2,
  )
  assert.ok(
    Math.abs(view.host.camera.position.distanceTo(sphere.center) - expectedDistance) < 1e-6,
    '相机到球心的距离应等于 fitDistance 结果',
  )
  // 非动画 fit 会请求一帧。
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
})

test('fit(null)：空场景返回 false；zoomExtents 用场景包围盒', () => {
  const view = harness()
  assert.equal(view.host.fit(null, { animate: false }), false)
  assert.equal(view.host.zoomExtents({ animate: false }), false)

  const log: string[] = []
  view.host.addSceneProvider({
    id: 'box',
    build: ({ scene }) => {
      log.push('build')
      ;(scene as THREE.Scene).add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 2)))
    },
    dispose: () => log.push('dispose'),
  })
  const rendered = view.host.zoomExtents({ animate: false })
  assert.equal(rendered, true)
  assert.deepEqual(view.host.controls.target.toArray(), [0, 0, 0])
  view.runFrame()
})

test('flyTo 过渡：逐帧推进，结束时相机/目标落在终点', () => {
  const view = harness()
  view.runFrame()
  view.host.flyTo([0, 0, 10], [0, 0, 0], 200)
  assert.equal(view.pendingFrames(), 1)
  view.tick(100)
  view.runFrame()
  assert.equal(view.pendingFrames(), 1, '过渡未结束时继续排帧')
  view.tick(100)
  view.runFrame()
  // 过渡结束的那一帧仍算 moved，会再排一帧（与原 `stepTween` 行为一致）；
  // 额外那帧不动相机、不渲染，然后停止。
  assert.equal(view.pendingFrames(), 1)
  view.runFrame()
  assert.equal(view.pendingFrames(), 0)
  assert.ok(view.host.camera.position.distanceTo(new THREE.Vector3(0, 0, 10)) < 1e-6)
  assert.ok(view.host.controls.target.length() < 1e-6)
  assert.equal(view.clock(), 200)
})

test('fitDistance 与结构视口 geometry.js 的公式一致', () => {
  // 半径 1、45°、宽高比 16/9、margin 1.15 → 由垂直/水平半视场取更大距离。
  const fov = (45 * Math.PI) / 180
  const aspect = 16 / 9
  const expected =
    Math.max(1 / Math.sin(fov / 2), 1 / Math.sin(Math.atan(Math.tan(fov / 2) * aspect))) * 1.15
  assert.ok(Math.abs(fitDistance(1, 45, aspect, 1.15) - expected) < 1e-12)
  // 非法输入退化，不返回 NaN。
  assert.ok(Number.isFinite(fitDistance(Number.NaN, Number.NaN, Number.NaN)))
})

/* ────────────────── Phase 5：所有权 / attach / 广播 / 顺序 ────────────────── */

test('Phase 5：scene build 拿到 ownership 与 requestRender；移除后资源在 dispose 之后释放', () => {
  const view = harness()
  const log: string[] = []
  const provider: SceneProvider = {
    id: 'model',
    build: (context) => {
      log.push('build:model')
      context.ownership.add({ dispose: () => log.push('resource:geometry') })
      context.ownership.add({ dispose: () => log.push('resource:material') })
      context.requestRender()
    },
    dispose: () => log.push('dispose:model'),
  }
  view.host.addSceneProvider(provider)
  view.host.removeSceneProvider('model')
  // 先领域清理，再按登记倒序兜底释放。
  assert.deepEqual(log, [
    'build:model',
    'dispose:model',
    'resource:material',
    'resource:geometry',
  ])
})

test('Phase 5：overlay attach 拿到宿主 camera/units/ownership，绘制帧 render 仍然每帧调用', () => {
  const view = harness()
  const log: string[] = []
  const provider: OverlayProvider = {
    id: 'struct-overlay',
    attach: (context) => {
      log.push(
        `attach:${context.camera === view.host.camera}:${context.units.length}:${
          context.scene === view.host.scene
        }`,
      )
      context.ownership.add({ dispose: () => log.push('attach-resource') })
    },
    render: () => log.push('render'),
    dispose: () => log.push('dispose'),
  }
  view.host.addOverlayProvider(provider)
  view.runFrame()
  assert.deepEqual(log, ['attach:true:m:true', 'render'])
  view.host.dispose()
  assert.deepEqual(log, ['attach:true:m:true', 'render', 'dispose', 'attach-resource'])
})

test('Phase 5：dispatchSceneChange 按注册顺序广播、只调用定义了 update 的 provider，并请求一帧', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider({
    id: 'model',
    build: () => {},
    update: (change) => log.push(`model:${change.kind}`),
    dispose: () => {},
  })
  view.host.addOverlayProvider({
    id: 'overlay',
    render: () => {},
    update: (change) => log.push(`overlay:${change.kind}`),
    dispose: () => {},
  })
  view.host.addPickProvider({
    id: 'pick',
    pickables: () => [],
    resolve: () => null,
    update: (change) => log.push(`pick:${change.kind}`),
  })
  // 先消化创建时的首帧，确保下面的"请求一帧"不是合并进旧帧。
  view.runFrame()
  const rendersBefore = view.renderer.calls.render
  view.host.dispatchSceneChange({ kind: 'loads', detail: { count: 3 } })
  assert.deepEqual(log, ['model:loads', 'overlay:loads', 'pick:loads'])
  assert.equal(view.pendingFrames(), 1, '广播后应请求下一帧')
  view.runFrame()
  assert.equal(view.renderer.calls.render, rendersBefore + 1, '广播后应真的多画一帧')
})

test('Phase 5：三类 provider id 快照按注册顺序；pick 的可选 dispose 走生命周期', () => {
  const view = harness()
  const log: string[] = []
  view.host.addSceneProvider(sceneProvider('s2', log))
  view.host.addSceneProvider(sceneProvider('s1', log))
  view.host.addPickProvider({
    id: 'p1',
    pickables: () => [],
    resolve: () => null,
    dispose: () => log.push('dispose:p1'),
  })
  view.host.addOverlayProvider(overlayProvider('o1', log))
  assert.deepEqual(view.host.sceneProviderIds, ['s2', 's1'])
  assert.deepEqual(view.host.pickProviderIds, ['p1'])
  assert.deepEqual(view.host.overlayProviderIds, ['o1'])
  view.host.removePickProvider('p1')
  assert.deepEqual(view.host.pickProviderIds, [])
  assert.deepEqual(log.filter((entry) => entry.startsWith('dispose')), ['dispose:p1'])
})

test('Phase 5：scene build 抛错时已登记资源释放，且不进入注册表（不留半截状态）', () => {
  const view = harness()
  const log: string[] = []
  const broken: SceneProvider = {
    id: 'broken',
    build: (context) => {
      context.ownership.add({ dispose: () => log.push('partial') })
      throw new Error('build 失败')
    },
    dispose: () => log.push('dispose:broken'),
  }
  assert.throws(() => view.host.addSceneProvider(broken), /build 失败/)
  assert.deepEqual(log, ['partial'])
  assert.deepEqual(view.host.sceneProviderIds, [])
  assert.equal(view.host.scene.children.length, 0)
})
