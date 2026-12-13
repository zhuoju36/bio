/**
 * 真实 `ViewportHost`（three 宿主）的公开选项 / 事件 / 扩展接口。
 *
 * 与 `contracts.ts` 的分工：
 *  - `contracts.ts` 是**基线契约**（假宿主与真实宿主共同满足）；
 *  - 这里是真实宿主多出来的能力（renderer/camera/controls 句柄、按需渲染、
 *    resize/frame/dispose 事件、fit / zoom extents）。
 *
 * three 自 Phase 1 起是 peerDependency：这里的类型直接引用 `three` 的
 * 命名空间类型，不再用 `unknown` 模糊化。但契约里的 `ViewportScene` 等仍是
 * 不透明句柄，领域 provider 不依赖具体实现。
 */

import type * as THREE from 'three'

import type { ProjectionMode } from '../camera-projection.ts'
import type { ViewportHostOptionBase } from '../contracts.ts'
import type { ViewportHost, ViewportUnits } from '../contracts.ts'

/** 三元组（世界坐标，单位由 `units` 声明，宿主不做换算）。 */
export type ViewportVector3 = readonly [number, number, number]

/** 透视相机初始化参数（缺省为 three 默认值；结构/ CAD 各自显式声明）。 */
export interface ViewportCameraOptions {
  /** 垂直视场角（度），默认 45。 */
  readonly fov?: number
  /** 近裁剪面，默认 0.1。 */
  readonly near?: number
  /** 远裁剪面，默认 500。 */
  readonly far?: number
  /** 初始相机位置。 */
  readonly position?: ViewportVector3
  /** 相机 up 向量；Z-up 平台请显式传 `[0, 0, 1]`。 */
  readonly up?: ViewportVector3
}

/** OrbitControls 初始化参数（缺省值与 three 一致）。 */
export interface ViewportControlsOptions {
  /** 初始观察目标。 */
  readonly target?: ViewportVector3
  readonly enableDamping?: boolean
  readonly screenSpacePanning?: boolean
  readonly zoomSpeed?: number
  readonly minDistance?: number
  readonly maxDistance?: number
  readonly rotateSpeed?: number
  readonly panSpeed?: number
}

/**
 * `createViewportHost` 的选项。
 *
 * 在基线契约 `ViewportHostOptions` 之上：
 *  - `units` 变成可选（缺省 `{ length: 'm' }`），因为 Phase 1 的内核本身
 *    不解释单位，但仍需要给 provider 一个稳定值；
 *  - 增加相机 / 控制器 / DPR 初始化；
 *  - 增加 `autoStart`：缺省 `true`，创建后立即请求首帧。
 */
export interface CreateViewportHostOptions extends ViewportHostOptionBase {
  /** DOM 容器（元素或 CSS 选择器）。 */
  readonly container: unknown
  readonly units?: ViewportUnits
  readonly rendererOptions?: Readonly<Record<string, unknown>>
  readonly cameraOptions?: ViewportCameraOptions
  readonly controlsOptions?: ViewportControlsOptions
  /** 覆盖 DPR；缺省 `min(devicePixelRatio, 2)`。 */
  readonly pixelRatio?: number
  /** 是否创建后立即请求首帧，默认 true。 */
  readonly autoStart?: boolean
}

/** 一次 resize 的快照。 */
export interface ViewportResizeEvent {
  readonly width: number
  readonly height: number
  readonly pixelRatio: number
}

/** 一次**真实绘制**完成的帧快照。 */
export interface ViewportFrameEvent {
  /** `performance.now()` 口径。 */
  readonly time: number
  /** 距上一帧的毫秒数；首帧为 0。 */
  readonly delta: number
  /** 本帧相机是否移动过（OrbitControls 变化 / 相机过渡）。 */
  readonly moved: boolean
  /** 恒为 true：只有真正 `renderer.render()` 后才发 `frame`。 */
  readonly rendered: boolean
  /** 累计绘制帧数（从 1 开始）。 */
  readonly frameCount: number
}

/** 宿主事件表：`resize` / `frame` / `dispose`。 */
export interface ViewportHostEventMap {
  resize: ViewportResizeEvent
  frame: ViewportFrameEvent
  dispose: Readonly<Record<string, never>>
}

/** 帧回调看到的只读状态（在 render 之前调用）。 */
export interface ViewportFrameState {
  readonly time: number
  readonly delta: number
  /** 相机是否移动（含相机过渡）。 */
  readonly moved: boolean
}

/**
 * 帧回调返回值。
 *
 * 宿主只做"是否需要画 / 是否需要继续下一帧"的合并：
 *  - `render: true` → 本帧要画（即使相机没动）；
 *  - `continue: true` → 画完继续排下一帧（动画/过渡）。
 *
 * 领域层不需要自己调 `requestAnimationFrame`，只在需要时 `requestRender()`。
 */
export interface ViewportFrameResult {
  readonly render?: boolean
  readonly continue?: boolean
}

export type ViewportFrameHandler = (
  state: ViewportFrameState,
) => ViewportFrameResult | void

/** `fit()` / `zoomExtents()` 参数。 */
export interface ViewportFitOptions {
  /** 是否用 200ms 过渡移动相机，默认 true。 */
  readonly animate?: boolean
  /** 过渡时长（毫秒），默认 200。 */
  readonly duration?: number
  /** 包围球外扩系数，默认 1.2。 */
  readonly margin?: number
  /** `near = max(0.02, radius * nearFactor)`，默认 0.01。 */
  readonly nearFactor?: number
  /** `controls.minDistance = radius * minDistanceFactor`，默认 0.15。 */
  readonly minDistanceFactor?: number
  /** `controls.maxDistance = radius * maxDistanceFactor`，默认 40。 */
  readonly maxDistanceFactor?: number
  /** 覆盖观察方向；缺省沿用当前 `camera - target` 方向。 */
  readonly direction?: ViewportVector3
}

/** 宿主运行状态（只读快照）。 */
export interface ViewportHostState {
  readonly width: number
  readonly height: number
  readonly pixelRatio: number
  readonly frameCount: number
  readonly disposed: boolean
}

/**
 * 真实宿主：在基线 `ViewportHost` 之外暴露 three 句柄与按需渲染能力。
 *
 * 领域层（Phase 1 的结构视口）可以：
 *  - 直接用 `scene` 建自己的组 / 灯光 / 材质；
 *  - 用 `camera` / `controls` 做相机预设（Phase 3 再抽）；
 *  - 用 `renderer` 做 gizmo 等额外 pass；
 *  - 用 `onFrame` / `onAfterRender` 接入自己的每帧逻辑；
 *  - 用 `requestRender()` 声明"这一帧要画"。
 */
export interface RealViewportHost extends ViewportHost {
  readonly renderer: THREE.WebGLRenderer
  readonly domElement: HTMLCanvasElement
  readonly scene: THREE.Scene
  /**
   * **当前生效**的相机（透视或轴测）。每次投影切换后返回新的 activeCamera；
   * 调用方不要缓存这个引用，需要时重新读 `host.camera`。
   */
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  readonly controls: import('three/examples/jsm/controls/OrbitControls.js').OrbitControls
  readonly units: ViewportUnits
  readonly state: ViewportHostState
  /**
   * 当前投影模式（`perspective` 透视 / `orthographic` 轴测）。
   *
   * 切换是**保持视图**的：观察方向、`controls.target` 与屏幕取景不变
   * （换算公式见 `camera-projection.ts`）。
   */
  readonly projection: ProjectionMode
  /** 是否已销毁。 */
  readonly disposed: boolean
  /** 声明下一帧需要绘制（幂等；销毁后 no-op）。 */
  requestRender(): void
  /** 立即按容器尺寸重算 renderer / camera.aspect / DPR，并广播 `resize`。 */
  resize(): void
  /**
   * 切换投影：`perspective` 透视 / `orthographic` 轴测（正交 / 平行投影）。
   *
   * - 保持视图：观察方向、`controls.target`、屏幕取景不变；
   * - 幂等：重复设置当前模式不改变相机；
   * - 非法 mode 抛 `TypeError`。
   */
  setProjection(mode: ProjectionMode): void
  /** 在两种投影之间切换；返回切换后的模式。 */
  toggleProjection(): ProjectionMode
  /** 把相机放进包围盒；`bounds` 省略时取整个 scene 的包围盒。 */
  fit(bounds?: THREE.Box3 | null, options?: ViewportFitOptions): boolean
  /** `fit()` 的别名：缩放到全部可见对象。 */
  zoomExtents(options?: ViewportFitOptions): boolean
  /** 相机过渡（预设视图 / fit 共用）。 */
  flyTo(
    position: THREE.Vector3 | ViewportVector3,
    target: THREE.Vector3 | ViewportVector3,
    duration?: number,
  ): void
  /** 订阅事件；返回取消订阅函数。 */
  on<K extends keyof ViewportHostEventMap>(
    name: K,
    listener: (event: ViewportHostEventMap[K]) => void,
  ): () => void
  /** 取消订阅。 */
  off<K extends keyof ViewportHostEventMap>(
    name: K,
    listener: (event: ViewportHostEventMap[K]) => void,
  ): void
  /** 注册每帧（render 之前）回调；返回取消注册函数。 */
  addFrameHandler(handler: ViewportFrameHandler): () => void
  /** 注册每帧（render 之后）回调，用于 gizmo / overlay 额外 pass。 */
  addAfterRenderHandler(handler: () => void): () => void
}
