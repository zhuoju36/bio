/**
 * 真实 three 视口宿主（Phase 1）。
 *
 * 拥有 **renderer / scene / perspective camera / OrbitControls / 渲染循环 /
 * resize / DPR / dispose** 的唯一所有权，并向领域层暴露：
 *  - `scene` / `camera` / `controls` / `renderer` / `domElement`；
 *  - `requestRender()`：按需渲染（空闲不占帧，与结构视口旧行为一致）；
 *  - `fit()` / `zoomExtents()`：包围盒 → 相机；
 *  - `on('resize' | 'frame' | 'dispose')` 事件；
 *  - `addFrameHandler` / `addAfterRenderHandler`：领域层接自己的每帧逻辑
 *    （相机过渡、网格过渡、gizmo 额外 pass）。
 *
 * 边界（`src/boundary.test.ts` 钉住）：
 *  - 运行时代码只允许相对 import + `three`；
 *  - 不 import `bio-ui`、任何 `bio-plugin-*` 或领域包；
 *  - 不 import 任何领域类型。
 *
 * 测试注入（`ViewportHostInternals`）只给 Node 契约测试用：没有 WebGL 上下文
 * 时用假 renderer / 假 controls / 手动帧调度验证生命周期；生产路径不传它。
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

import {
  INTERACTION_MODES,
  ProviderRegistrationError,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from '../contracts.ts'
import type {
  OverlayProvider,
  PickProvider,
  ProviderKind,
  SceneChange,
  SceneProvider,
  ViewportInteractionMode,
  ViewportUnits,
} from '../contracts.ts'
import {
  createProviderOwnership,
  type ProviderOwnership,
} from '../provider-ownership.ts'
import { fitDistance } from '../camera-presets.ts'
import type {
  CreateViewportHostOptions,
  RealViewportHost,
  ViewportFitOptions,
  ViewportFrameEvent,
  ViewportFrameHandler,
  ViewportFrameState,
  ViewportHostEventMap,
  ViewportHostState,
  ViewportResizeEvent,
  ViewportVector3,
} from './types.ts'

/** 默认单位：内核不解释，只作为 provider 上下文的稳定值。 */
const DEFAULT_UNITS: ViewportUnits = Object.freeze({ length: 'm' })

/** 相机过渡默认 200ms（与结构视口旧 `animateCamera` 一致）。 */
const DEFAULT_FLY_DURATION = 200

/** 默认「缩放到全部」的外扩系数（与结构视口旧 `fitToView` 一致）。 */
const DEFAULT_FIT_MARGIN = 1.2

/** DPR 上限（与结构视口旧行为一致）。 */
const MAX_PIXEL_RATIO = 2

type AnyRenderer = THREE.WebGLRenderer
type AnyControls = OrbitControls
type RawListener = (event: unknown) => void

/**
 * 测试注入点：生产代码不传。
 *
 * 所有成员都可省略；省略时走真实 three / 浏览器实现。Node 契约测试提供
 * 假 renderer、假 controls、手动 rAF 与假 ResizeObserver，从而在没有 WebGL
 * 上下文、没有 DOM 的环境里验证同一套生命周期语义。
 */
export interface ViewportHostInternals {
  readonly createRenderer?: (
    parameters: Readonly<Record<string, unknown>>,
  ) => unknown
  readonly createControls?: (
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
  ) => unknown
  readonly now?: () => number
  readonly requestFrame?: (callback: () => void) => number
  readonly cancelFrame?: (handle: number) => void
  readonly devicePixelRatio?: () => number
  /** 观察容器尺寸变化，返回取消观察函数。 */
  readonly observeResize?: (
    target: HTMLElement,
    callback: () => void,
  ) => () => void
}

interface RegisteredProvider {
  readonly kind: ProviderKind
  readonly provider: SceneProvider | PickProvider | OverlayProvider
  /** 该 provider 的对象所有权作用域；移除/销毁时在 `provider.dispose()` 之后释放。 */
  readonly ownership: ProviderOwnership
}

interface CameraTween {
  readonly start: number
  readonly duration: number
  readonly fromPosition: THREE.Vector3
  readonly toPosition: THREE.Vector3
  readonly fromTarget: THREE.Vector3
  readonly toTarget: THREE.Vector3
}

/**
 * 把容器参数解析成 DOM 元素。
 *
 * 契约里 `container` 是 `unknown`；这里接受元素或 CSS 选择器，字符串只在
 * 有 `document` 的环境里解析（Node 契约测试传假对象）。
 */
function resolveContainer(container: unknown): HTMLElement {
  if (typeof container === 'string') {
    if (typeof document === 'undefined') {
      throw new Error(`视口容器选择器「${container}」需要 DOM 环境。`)
    }
    const element = document.querySelector(container)
    if (element === null) throw new Error(`找不到视口容器：${container}`)
    return element as HTMLElement
  }
  if (container === null || typeof container !== 'object') {
    throw new Error('视口容器必须是 DOM 元素或 CSS 选择器。')
  }
  const element = container as HTMLElement
  if (typeof element.appendChild !== 'function') {
    throw new Error('视口容器缺少 appendChild，无法挂载画布。')
  }
  return element
}

function defaultObserveResize(
  target: HTMLElement,
  callback: () => void,
): () => void {
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => callback())
    observer.observe(target)
    return () => observer.disconnect()
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const listener = (): void => callback()
    window.addEventListener('resize', listener)
    return () => window.removeEventListener('resize', listener)
  }
  return () => {}
}

function defaultDevicePixelRatio(): number {
  if (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)) {
    return window.devicePixelRatio
  }
  return 1
}

function toVector3(value: THREE.Vector3 | ViewportVector3): THREE.Vector3 {
  if (value instanceof THREE.Vector3) return value.clone()
  return new THREE.Vector3(value[0], value[1], value[2])
}

/**
 * 相机距离公式的唯一实现在 `camera-presets.ts`；宿主只转出，保持既有 import 路径稳定。
 */
export { fitDistance } from '../camera-presets.ts'

function assertInteractionMode(value: string): ViewportInteractionMode {
  for (const mode of INTERACTION_MODES) {
    if (mode === value) return mode
  }
  throw new ViewportInteractionModeError(
    `未知交互模式：${JSON.stringify(value)}；可用：${INTERACTION_MODES.join(' / ')}`,
  )
}

/**
 * 创建真实视口宿主。
 *
 * 生命周期：
 *  - 创建即建 renderer/scene/camera/controls，挂画布、观察容器尺寸；
 *  - `requestRender()` 合并同一帧内的多次请求，空闲时没有 rAF 占用；
 *  - `dispose()` 幂等：取消帧、摘监听、按全局注册顺序倒序释放 provider，
 *    然后释放 controls / renderer 并移除画布。
 */
export function createViewportHost(
  options: CreateViewportHostOptions,
  internals: ViewportHostInternals = {},
): RealViewportHost {
  const container = resolveContainer(options.container)
  const units: ViewportUnits = options.units ?? DEFAULT_UNITS
  const now = internals.now ?? (() => performance.now())
  const requestFrame =
    internals.requestFrame ?? ((callback: () => void) => requestAnimationFrame(callback))
  const cancelFrame =
    internals.cancelFrame ??
    ((handle: number) => {
      cancelAnimationFrame(handle)
    })
  const observeResize = internals.observeResize ?? defaultObserveResize
  const readDevicePixelRatio =
    internals.devicePixelRatio ?? defaultDevicePixelRatio

  function resolvePixelRatio(): number {
    if (
      options.pixelRatio !== undefined &&
      Number.isFinite(options.pixelRatio) &&
      options.pixelRatio > 0
    ) {
      return options.pixelRatio
    }
    const raw = readDevicePixelRatio()
    return Math.min(Number.isFinite(raw) && raw > 0 ? raw : 1, MAX_PIXEL_RATIO)
  }

  const createRenderer =
    internals.createRenderer ??
    ((parameters: Readonly<Record<string, unknown>>) =>
      new THREE.WebGLRenderer(
        parameters as unknown as THREE.WebGLRendererParameters,
      ))
  const renderer = createRenderer(options.rendererOptions ?? {}) as AnyRenderer

  const domElement = renderer.domElement as HTMLCanvasElement
  domElement.tabIndex = 0
  domElement.style.cssText =
    'display:block;width:100%;height:100%;outline:none;touch-action:none;'
  container.appendChild(domElement)

  const scene = new THREE.Scene()
  const cameraOptions = options.cameraOptions ?? {}
  const camera = new THREE.PerspectiveCamera(
    cameraOptions.fov ?? 45,
    1,
    cameraOptions.near ?? 0.1,
    cameraOptions.far ?? 500,
  )
  if (cameraOptions.position !== undefined) camera.position.set(...cameraOptions.position)
  if (cameraOptions.up !== undefined) camera.up.set(...cameraOptions.up)

  const createControls =
    internals.createControls ??
    ((view: THREE.PerspectiveCamera, element: HTMLElement) =>
      new OrbitControls(view, element))
  const controls = createControls(camera, domElement) as AnyControls

  const controlsOptions = options.controlsOptions ?? {}
  if (controlsOptions.target !== undefined) controls.target.set(...controlsOptions.target)
  if (controlsOptions.enableDamping !== undefined) {
    controls.enableDamping = controlsOptions.enableDamping
  }
  if (controlsOptions.screenSpacePanning !== undefined) {
    controls.screenSpacePanning = controlsOptions.screenSpacePanning
  }
  if (controlsOptions.zoomSpeed !== undefined) controls.zoomSpeed = controlsOptions.zoomSpeed
  if (controlsOptions.rotateSpeed !== undefined) controls.rotateSpeed = controlsOptions.rotateSpeed
  if (controlsOptions.panSpeed !== undefined) controls.panSpeed = controlsOptions.panSpeed
  if (controlsOptions.minDistance !== undefined) {
    controls.minDistance = controlsOptions.minDistance
  }
  if (controlsOptions.maxDistance !== undefined) {
    controls.maxDistance = controlsOptions.maxDistance
  }

  const sceneProviders: SceneProvider[] = []
  const pickProviders: PickProvider[] = []
  const overlayProviders: OverlayProvider[] = []
  const registrationOrder: RegisteredProvider[] = []
  const eventListeners = new Map<keyof ViewportHostEventMap, Set<RawListener>>()
  const frameHandlers: ViewportFrameHandler[] = []
  const afterRenderHandlers: (() => void)[] = []

  let disposed = false
  let interactionMode: ViewportInteractionMode = 'select'
  let width = 0
  let height = 0
  let pixelRatio = resolvePixelRatio()
  let rafId = 0
  let dirty = true
  let controlsChanged = false
  let frameCount = 0
  let lastFrameTime = 0
  let tween: CameraTween | null = null
  let tweenActive = false
  let removeResizeObserver: (() => void) | null = null

  renderer.setPixelRatio(pixelRatio)

  function assertAlive(): void {
    if (disposed) {
      throw new ViewportDisposedError(
        '视口宿主已销毁，不能再注册 provider、修改状态或请求渲染。',
      )
    }
  }

  function emit<K extends keyof ViewportHostEventMap>(
    name: K,
    event: ViewportHostEventMap[K],
  ): void {
    const listeners = eventListeners.get(name)
    if (listeners === undefined) return
    for (const listener of [...listeners]) listener(event)
  }

  function on<K extends keyof ViewportHostEventMap>(
    name: K,
    listener: (event: ViewportHostEventMap[K]) => void,
  ): () => void {
    assertAlive()
    const listeners = eventListeners.get(name) ?? new Set<RawListener>()
    listeners.add(listener as RawListener)
    eventListeners.set(name, listeners)
    return () => off(name, listener)
  }

  function off<K extends keyof ViewportHostEventMap>(
    name: K,
    listener: (event: ViewportHostEventMap[K]) => void,
  ): void {
    eventListeners.get(name)?.delete(listener as RawListener)
  }

  function schedule(): void {
    if (rafId !== 0 || disposed) return
    rafId = requestFrame(frame)
  }

  function requestRender(): void {
    if (disposed) return
    dirty = true
    schedule()
  }

  /** 立即按容器尺寸重算 renderer / 相机 aspect / DPR。 */
  function resize(): void {
    if (disposed) return
    const nextWidth = Math.max(1, Math.round(container.clientWidth || 0))
    const nextHeight = Math.max(1, Math.round(container.clientHeight || 0))
    // DPR 随窗口跨屏变化：只在真的变了时重设，避免每次 resize 重建绘制缓冲。
    const nextPixelRatio = resolvePixelRatio()
    if (nextPixelRatio !== pixelRatio) {
      renderer.setPixelRatio(nextPixelRatio)
      pixelRatio = nextPixelRatio
    }
    renderer.setSize(nextWidth, nextHeight, false)
    camera.aspect = nextWidth / nextHeight
    camera.updateProjectionMatrix()
    width = nextWidth
    height = nextHeight
    dirty = true
    schedule()
    const event: ViewportResizeEvent = { width, height, pixelRatio }
    emit('resize', event)
  }

  function stepTween(time: number): boolean {
    if (tween === null) return false
    const elapsed = time - tween.start
    const progress =
      tween.duration <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / tween.duration))
    // ease-in-out：200ms 的过渡要能看出"到了"，但不能拖。
    const eased =
      progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2
    camera.position.lerpVectors(tween.fromPosition, tween.toPosition, eased)
    controls.target.lerpVectors(tween.fromTarget, tween.toTarget, eased)
    if (progress >= 1) tween = null
    return true
  }

  function flyTo(
    position: THREE.Vector3 | ViewportVector3,
    target: THREE.Vector3 | ViewportVector3,
    duration = DEFAULT_FLY_DURATION,
  ): void {
    assertAlive()
    const toPosition = toVector3(position)
    const toTarget = toVector3(target)
    const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0
    if (safeDuration === 0) {
      camera.position.copy(toPosition)
      controls.target.copy(toTarget)
      controls.update()
      dirty = true
      schedule()
      return
    }
    tween = {
      start: now(),
      duration: safeDuration,
      fromPosition: camera.position.clone(),
      toPosition,
      fromTarget: controls.target.clone(),
      toTarget,
    }
    tweenActive = true
    dirty = true
    schedule()
  }

  function applyFit(box: THREE.Box3, fitOptions: ViewportFitOptions): void {
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const radius = Math.max(sphere.radius, 0.5)
    const distance = fitDistance(
      radius,
      camera.fov,
      camera.aspect,
      fitOptions.margin ?? DEFAULT_FIT_MARGIN,
    )
    const direction =
      fitOptions.direction === undefined
        ? new THREE.Vector3().subVectors(camera.position, controls.target)
        : toVector3(fitOptions.direction)
    if (direction.lengthSq() < 1e-9) direction.set(0.75, -0.85, 0.6)
    direction.normalize()
    const position = sphere.center.clone().addScaledVector(direction, distance)
    camera.near = Math.max(0.02, radius * (fitOptions.nearFactor ?? 0.01))
    camera.far = Math.max(400, radius * 200)
    camera.updateProjectionMatrix()
    controls.minDistance = radius * (fitOptions.minDistanceFactor ?? 0.15)
    controls.maxDistance = radius * (fitOptions.maxDistanceFactor ?? 40)
    if (fitOptions.animate === false) {
      camera.position.copy(position)
      controls.target.copy(sphere.center)
      controls.update()
      dirty = true
      schedule()
      return
    }
    flyTo(position, sphere.center, fitOptions.duration ?? DEFAULT_FLY_DURATION)
  }

  function sceneBounds(): THREE.Box3 | null {
    const box = new THREE.Box3().setFromObject(scene)
    return box.isEmpty() ? null : box
  }

  function fit(
    bounds?: THREE.Box3 | null,
    fitOptions: ViewportFitOptions = {},
  ): boolean {
    assertAlive()
    const box = bounds ?? sceneBounds()
    if (box === null || box.isEmpty()) return false
    applyFit(box, fitOptions)
    return true
  }

  function zoomExtents(fitOptions: ViewportFitOptions = {}): boolean {
    return fit(null, fitOptions)
  }

  function frame(): void {
    rafId = 0
    if (disposed) return
    const time = now()
    const delta = lastFrameTime === 0 ? 0 : time - lastFrameTime
    lastFrameTime = time
    const updated = controls.update()
    const tweenChanged = tweenActive
    const tweening = stepTween(time)
    tweenActive = tween !== null
    const moved = updated || controlsChanged || tweenChanged || tweening
    controlsChanged = false
    let render = dirty || moved
    let keepAnimating = moved
    const frameState: ViewportFrameState = { time, delta, moved }
    for (const handler of [...frameHandlers]) {
      const result = handler(frameState)
      if (result !== undefined && result !== null) {
        if (result.render === true) render = true
        if (result.continue === true) keepAnimating = true
      }
    }
    if (disposed) return
    if (render) {
      renderer.render(scene, camera)
      dirty = false
      frameCount += 1
      for (const provider of [...overlayProviders]) {
        provider.render({
          camera,
          width,
          height,
          pixelRatio,
          units,
          interactionMode,
        })
      }
      for (const handler of [...afterRenderHandlers]) handler()
      const event: ViewportFrameEvent = {
        time,
        delta,
        moved,
        rendered: true,
        frameCount,
      }
      emit('frame', event)
    }
    if (keepAnimating) schedule()
  }

  const onControlsChange = (): void => {
    controlsChanged = true
    requestRender()
  }
  controls.addEventListener('change', onControlsChange)

  function assertNoDuplicate(
    kind: ProviderKind,
    provider: SceneProvider | PickProvider | OverlayProvider,
    existing: readonly (SceneProvider | PickProvider | OverlayProvider)[],
  ): void {
    if (existing.some((candidate) => candidate.id === provider.id)) {
      throw new ProviderRegistrationError(
        kind,
        provider.id,
        `${kind} provider 的 id 重复：${provider.id}；同一种 provider 的 id 必须唯一。`,
      )
    }
  }

  /**
   * 释放一个 provider。
   *
   * 顺序是**先领域、后资源**：`provider.dispose()` 里可能还要读自己的 three
   * 对象/缓存放引用，先跑 `ownership.dispose()` 会让领域清理碰到已释放对象。
   * 用 `finally` 保证领域清理抛错时资源仍被释放（否则一次异常就泄漏显存）。
   */
  function disposeProviderEntry(entry: RegisteredProvider): void {
    try {
      if ('dispose' in entry.provider && typeof entry.provider.dispose === 'function') {
        entry.provider.dispose()
      }
    } finally {
      entry.ownership.dispose()
    }
  }

  function removeProvider(
    id: string,
    list: (SceneProvider | PickProvider | OverlayProvider)[],
  ): void {
    assertAlive()
    const index = list.findIndex((candidate) => candidate.id === id)
    if (index === -1) return
    const [removed] = list.splice(index, 1)
    if (removed === undefined) return
    const orderIndex = registrationOrder.findIndex((entry) => entry.provider === removed)
    if (orderIndex === -1) return
    const [entry] = registrationOrder.splice(orderIndex, 1)
    if (entry !== undefined) disposeProviderEntry(entry)
  }

  /**
   * 按**全局注册顺序倒序**释放全部 provider。
   *
   * 单个 provider 抛错不阻断其余 provider 的释放（收集第一个错误，交给
   * `dispose()` 在 renderer/DOM 清理完成后再抛）。
   */
  function removeAllProviders(): unknown {
    let firstError: unknown = null
    for (let index = registrationOrder.length - 1; index >= 0; index -= 1) {
      const entry = registrationOrder[index]
      if (entry === undefined) continue
      try {
        disposeProviderEntry(entry)
      } catch (error) {
        if (firstError === null) firstError = error
      }
    }
    registrationOrder.length = 0
    sceneProviders.length = 0
    pickProviders.length = 0
    overlayProviders.length = 0
    return firstError
  }

  /**
   * 广播一次场景变更。
   *
   * 顺序 = 全局注册顺序（scene / pick / overlay 混排），每个 provider 的
   * `update?()` 最多调用一次：一次 sync 触发的"模型+荷载+结果"变更可以只
   * `dispatch` 一次，领域 provider 在 update 里自行合并重建。最后请求一帧，
   * 保证"数据变了但相机没动"也会重画。
   */
  function broadcastSceneChange(change: SceneChange): void {
    assertAlive()
    for (const entry of [...registrationOrder]) {
      const provider = entry.provider
      if ('update' in provider && typeof provider.update === 'function') {
        provider.update(change)
      }
    }
    requestRender()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (rafId !== 0) {
      cancelFrame(rafId)
      rafId = 0
    }
    if (removeResizeObserver !== null) {
      try {
        removeResizeObserver()
      } catch {
        // 浏览器已在卸载：忽略。
      }
      removeResizeObserver = null
    }
    controls.removeEventListener('change', onControlsChange)
    tween = null
    tweenActive = false
    const providerError = removeAllProviders()
    emit('dispose', {})
    eventListeners.clear()
    frameHandlers.length = 0
    afterRenderHandlers.length = 0
    controls.dispose()
    renderer.dispose()
    if (typeof renderer.forceContextLoss === 'function') {
      // 显式释放 WebGL 上下文：浏览器每页有上下文数量上限，反复重挂面板
      // 不释放最终会出现 "Too many active WebGL contexts"。
      renderer.forceContextLoss()
    }
    if (typeof domElement.remove === 'function') domElement.remove()
    // renderer / DOM 清理完成后再把 provider 的清理异常交给调用方：
    // 不让一次 provider 异常留下未释放的 WebGL 上下文。
    if (providerError !== null) throw providerError
  }

  const state: ViewportHostState = {
    get width() {
      return width
    },
    get height() {
      return height
    },
    get pixelRatio() {
      return pixelRatio
    },
    get frameCount() {
      return frameCount
    },
    get disposed() {
      return disposed
    },
  }

  const host: RealViewportHost = {
    renderer,
    domElement,
    scene,
    camera,
    controls,
    units,
    state,
    get interactionMode() {
      return interactionMode
    },
    get disposed() {
      return disposed
    },
    get sceneProviderIds() {
      return sceneProviders.map((provider) => provider.id)
    },
    get pickProviderIds() {
      return pickProviders.map((provider) => provider.id)
    },
    get overlayProviderIds() {
      return overlayProviders.map((provider) => provider.id)
    },
    addSceneProvider(provider) {
      assertAlive()
      assertNoDuplicate('scene', provider, sceneProviders)
      const ownership = createProviderOwnership()
      try {
        provider.build({ scene, units, ownership, requestRender })
      } catch (error) {
        // build 失败：provider 不进入注册表，但已经登记的资源必须释放，
        // 否则"注册失败一次"= 泄漏一份几何。
        ownership.dispose()
        throw error
      }
      sceneProviders.push(provider)
      registrationOrder.push({ kind: 'scene', provider, ownership })
    },
    removeSceneProvider(id) {
      removeProvider(id, sceneProviders)
    },
    addPickProvider(provider) {
      assertAlive()
      assertNoDuplicate('pick', provider, pickProviders)
      const ownership = createProviderOwnership()
      pickProviders.push(provider)
      registrationOrder.push({ kind: 'pick', provider, ownership })
    },
    removePickProvider(id) {
      removeProvider(id, pickProviders)
    },
    addOverlayProvider(provider) {
      assertAlive()
      assertNoDuplicate('overlay', provider, overlayProviders)
      const ownership = createProviderOwnership()
      try {
        provider.attach?.({ scene, camera, units, ownership, requestRender })
      } catch (error) {
        ownership.dispose()
        throw error
      }
      overlayProviders.push(provider)
      registrationOrder.push({ kind: 'overlay', provider, ownership })
    },
    removeOverlayProvider(id) {
      removeProvider(id, overlayProviders)
    },
    dispatchSceneChange(change) {
      broadcastSceneChange(change)
    },
    setInteractionMode(mode) {
      assertAlive()
      interactionMode = assertInteractionMode(mode)
    },
    fit,
    zoomExtents,
    requestRender,
    resize,
    flyTo,
    on,
    off,
    addFrameHandler(handler) {
      assertAlive()
      frameHandlers.push(handler)
      return () => {
        const index = frameHandlers.indexOf(handler)
        if (index !== -1) frameHandlers.splice(index, 1)
      }
    },
    addAfterRenderHandler(handler) {
      assertAlive()
      afterRenderHandlers.push(handler)
      return () => {
        const index = afterRenderHandlers.indexOf(handler)
        if (index !== -1) afterRenderHandlers.splice(index, 1)
      }
    },
    dispose,
  }

  removeResizeObserver = observeResize(container, resize)
  resize()
  if (options.autoStart !== false) requestRender()

  return host
}
