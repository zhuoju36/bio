/**
 * 视口背景的**应用层**：把用户偏好落到 three 场景 / renderer / DOM 容器上。
 *
 * 为什么不是每个视口各写一遍：
 *  - `default` 必须逐字保留各视图现状（CAD3D 固定 `#0b1015`、结构是深色
 *    渐变 `CanvasTexture`、BIM 跟随 `--bio-bg`），恢复默认时要重新构造；
 *  - 切换纯色时旧的渐变 `CanvasTexture` 必须 dispose，否则每次改色漏一张
 *    显存贴图；
 *  - 浅色背景必须同步根节点上的 tone 属性，浮层 CSS token 才能换画板。
 *
 * 边界：本模块只改 `scene.background` / `renderer` 清屏色 / 容器底色 / 根
 * 节点 tone 属性，并请求一帧重绘；**不重建场景、不碰相机、不改结构数据**。
 * 调用方（三个视口）负责在挂载时 `apply(read())`、订阅变化并转调
 * `apply(preference)`、卸载时 `dispose()`。
 */

import * as THREE from 'three'

import {
  VIEWPORT_BACKGROUND_TONE_ATTRIBUTE,
  normalizeViewportBackgroundPreference,
  viewportBackgroundTone,
} from './viewport-background-preference.ts'
import type {
  ViewportBackgroundPreference,
  ViewportBackgroundTone,
} from './viewport-background-preference.ts'

/** 场景端口：只要求可读写 `background`（three.Scene 满足）。 */
export interface ViewportBackgroundScenePort {
  background: unknown
}

/** 渲染器端口：只要求设置清屏色（three.WebGLRenderer 满足）。 */
export interface ViewportBackgroundRendererPort {
  setClearColor(color: unknown, alpha?: number): void
}

/** 容器端口：只要求内联底色（HTMLElement 满足）。 */
export interface ViewportBackgroundContainerPort {
  style?: { backgroundColor?: string } | null
}

/** 根节点端口：写 tone 属性（HTMLElement 满足）。 */
export interface ViewportBackgroundRootPort {
  setAttribute?(name: string, value: string): void
  dataset?: { [key: string]: string | undefined }
}

/**
 * 各视图 `default` 模式的现状。
 *
 * `createSceneBackground` 每次调用都必须返回**新**背景（颜色对象或纹理），
 * 控制器会释放被替换下来的旧背景；返回 `null` 表示该视图默认没有场景背景
 * （例如渐变纹理创建失败）。
 */
export interface ViewportBackgroundDefaults {
  createSceneBackground(): unknown
  readonly clearColor: unknown
  readonly cssBackground: string
  readonly tone: ViewportBackgroundTone
}

/** {@link createViewportBackgroundController} 的输入。 */
export interface ViewportBackgroundControllerOptions {
  readonly scene: ViewportBackgroundScenePort
  readonly renderer?: ViewportBackgroundRendererPort | null
  /** 写容器内联底色的元素；缺省不写（例如只改 WebGL 画布的嵌入场景）。 */
  readonly container?: ViewportBackgroundContainerPort | null
  /** 写 tone 属性的根节点；缺省用 `container`。 */
  readonly root?: ViewportBackgroundRootPort | null
  readonly defaults: ViewportBackgroundDefaults
  /** 应用后请求一帧；宿主路径传 `host.requestRender`，旧路径传本地调度。 */
  readonly requestRender?: (() => void) | null
}

/** 背景控制器：幂等应用、释放旧贴图、返回当前 tone。 */
export interface ViewportBackgroundController {
  /** 最近一次成功应用的偏好；应用前为 `'default'`。 */
  readonly preference: ViewportBackgroundPreference
  readonly tone: ViewportBackgroundTone
  /** 应用偏好；相同偏好重复调用是空操作。 */
  apply(preference: ViewportBackgroundPreference): ViewportBackgroundTone
  /** 释放当前背景贴图；幂等；之后 `apply` 不再生效。 */
  dispose(): void
}

function isDisposable(value: unknown): value is { dispose(): void } {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { dispose?: unknown }).dispose === 'function'
  )
}

/**
 * 建一个背景控制器。
 *
 * 关键行为：
 *  - 纯色用 `THREE.Color`；清屏色传 CSS 字符串（three 自己解析），容器底色
 *    用同一字符串，三者不会出现"场景变了、清屏/首帧还是旧色"的错位；
 *  - 首次应用前记录的 `scene.background`（例如视图原有的渐变贴图）在替换时
 *    会被释放，避免旧贴图泄漏；
 *  - tone 同时写 `setAttribute`（真实 DOM）或 `dataset`（测试替身）。
 */
export function createViewportBackgroundController(
  options: ViewportBackgroundControllerOptions,
): ViewportBackgroundController {
  const scene = options.scene
  const renderer = options.renderer ?? null
  const container = options.container ?? null
  // 缺省时把容器同时当作 tone 根节点：三个专业视口传进来的都是 HTMLElement，
  // 同时具备 style / setAttribute。测试替身可能只有其中一个，取值前都有 typeof 守卫。
  const root: ViewportBackgroundRootPort | null =
    options.root ?? (container === null ? null : (container as ViewportBackgroundRootPort))
  const defaults = options.defaults
  const requestRender = options.requestRender ?? null

  let currentPreference: ViewportBackgroundPreference | null = null
  let currentTone: ViewportBackgroundTone = defaults.tone
  /** 本控制器最近一次放进 `scene.background` 的对象（释放时只回收它）。 */
  let appliedBackground: unknown = null
  let disposed = false

  function release(value: unknown): void {
    if (!isDisposable(value)) return
    try {
      value.dispose()
    } catch (error) {
      // 释放失败不能阻断切换：旧贴图最多晚一点被 GC/上下文回收。
      console.warn('[bio-viewport] 释放旧视口背景失败', error)
    }
  }

  function apply(preference: ViewportBackgroundPreference): ViewportBackgroundTone {
    if (disposed) return currentTone
    const next = normalizeViewportBackgroundPreference(preference)
    if (currentPreference === next) return currentTone

    const background =
      next === 'default' ? defaults.createSceneBackground() : new THREE.Color(next)
    const clearColor = next === 'default' ? defaults.clearColor : next
    const cssBackground = next === 'default' ? defaults.cssBackground : next
    const tone = next === 'default' ? defaults.tone : viewportBackgroundTone(next)

    const previous = scene.background
    if (previous !== background) release(previous)
    scene.background = background
    appliedBackground = background

    try {
      renderer?.setClearColor?.(clearColor, 1)
    } catch (error) {
      console.warn('[bio-viewport] 设置视口清屏色失败', error)
    }
    const style = container?.style
    if (style !== undefined && style !== null) {
      style.backgroundColor = cssBackground
    }
    if (root !== null && root !== undefined) {
      try {
        if (typeof root.setAttribute === 'function') {
          root.setAttribute(VIEWPORT_BACKGROUND_TONE_ATTRIBUTE, tone)
        } else if (root.dataset !== undefined) {
          root.dataset['viewportBackgroundTone'] = tone
        }
      } catch (error) {
        // tone 只影响浮层配色，写不进去也不能阻断画布背景切换。
        console.warn('[bio-viewport] 设置视口背景 tone 失败', error)
      }
    }

    currentPreference = next
    currentTone = tone
    try {
      requestRender?.()
    } catch (error) {
      console.warn('[bio-viewport] 请求视口重绘失败', error)
    }
    return tone
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (appliedBackground !== null && appliedBackground !== undefined) {
      if (scene.background === appliedBackground) scene.background = null
      release(appliedBackground)
    }
    appliedBackground = null
    currentPreference = null
  }

  return {
    get preference() {
      return currentPreference ?? 'default'
    },
    get tone() {
      return currentTone
    },
    apply,
    dispose,
  }
}
