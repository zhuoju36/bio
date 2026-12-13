/**
 * 相机预设 / 方向 / 适配（fit）内核（Phase 3）。
 *
 * 三层职责：
 *
 *  1. **纯数据**：透视（西南等轴）、立面（front/elevation）、平面（plan/top）、
 *     六个轴向方向，每个预设给出"从目标指向相机"的方向向量 + `camera.up`；
 *  2. **纯数学**（`cameraPresetPose` / `fitCameraPose`）：包围盒 + 相机视场 →
 *     相机位置 / 目标点 / 裁剪面 / 距离限制。不碰相机对象，Node 里可直接断言；
 *  3. **宿主适配**（`applyCameraPreset` / `applyCameraFit`）：把结果写进相机、
 *     控制器，并通过 `flyTo` 走 200ms 过渡。`CameraRig` 只要求相机 + 目标点，
 *     所以真实宿主、结构旧的 legacy 路径、CAD3D 自建视口都能接同一套。
 *
 * 单位：本模块不做单位换算，长度/半径与包围盒同单位（由调用方声明）。
 *
 * 与 `host/viewport-host.ts` 的关系：宿主的 `fit()` 只用这里的
 * `fitDistance`（同一公式的唯一实现），结构视口的预设/fit 也走这里，
 * 不再各写一份"包围球 → 距离"。
 */

import * as THREE from 'three'

import {
  orthographicFrustum,
  projectionFrustumHeight,
} from './camera-projection.ts'

/** 三元组（与调用方同单位）。 */
export type CameraVector3 = readonly [number, number, number]

/** 相机四元数（`[x, y, z, w]`）。 */
export type CameraQuaternion = readonly [number, number, number, number]

/**
 * 相机预设名。
 *
 * `perspective` / `elevation` / `plan` 对应结构视口的 `1 / 2 / 3`（快捷键与
 * Ribbon 预设同源）；`front/back/left/right/top/bottom` 是六个正交方向；
 * `iso` 是 `perspective` 的语义别名（CAD 的"等轴测"叫法）。
 */
export type CameraPresetName =
  | 'perspective'
  | 'iso'
  | 'elevation'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'plan'
  | 'top'
  | 'bottom'

/** `CAMERA_PRESET_NAMES` 的运行时镜像（穷举校验用）。 */
export const CAMERA_PRESET_NAMES: readonly CameraPresetName[] = [
  'perspective',
  'iso',
  'elevation',
  'front',
  'back',
  'left',
  'right',
  'plan',
  'top',
  'bottom',
]

/** 一个预设的完整定义。 */
export interface CameraPreset {
  readonly name: CameraPresetName
  /** 从目标点指向相机的位置方向（无需单位化；内核会归一化）。 */
  readonly direction: CameraVector3
  /** `camera.up`；避免与视线平行导致 `lookAt` 退化。 */
  readonly up: CameraVector3
  /**
   * 距离系数：`distance = fitDistance(radius, fov, aspect, distanceFactor)`。
   *
   * 结构视口的历史口径是 **1.25**（比 `fit` 的 1.2 稍远一点，预设切换后
   * 模型四周留白一致）；这里沿用，不改成 fit 的默认值。
   */
  readonly distanceFactor: number
}

/** 预设距离系数默认值（与结构视口旧 `applyPreset` 一致）。 */
export const CAMERA_PRESET_DISTANCE_FACTOR = 1.25

/**
 * 预设表。
 *
 * 方向/up 的取值不是随手写的：
 *  - Z-up 世界里透视取 `(0.75, -0.85, 0.6)`（西南等轴，与结构一致）；
 *  - 立面从 `-Y` 看向 `+Y`，`up = +Z`；侧立面同理沿 X；
 *  - 俯视 `(0, 0, 1)` 时 `up` 必须换成 `+Y`，否则 `lookAt` 退化会让模型
 *    斜成 45°（结构视口实测过），所以 `plan/top/bottom` 的 up 是 `+Y`。
 */
export const CAMERA_PRESETS: Readonly<Record<CameraPresetName, CameraPreset>> =
  Object.freeze({
    perspective: {
      name: 'perspective',
      direction: [0.75, -0.85, 0.6],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    iso: {
      name: 'iso',
      direction: [0.75, -0.85, 0.6],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    elevation: {
      name: 'elevation',
      direction: [0, -1, 0],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    front: {
      name: 'front',
      direction: [0, -1, 0],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    back: {
      name: 'back',
      direction: [0, 1, 0],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    left: {
      name: 'left',
      direction: [-1, 0, 0],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    right: {
      name: 'right',
      direction: [1, 0, 0],
      up: [0, 0, 1],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    plan: {
      name: 'plan',
      direction: [0, 0, 1],
      up: [0, 1, 0],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    top: {
      name: 'top',
      direction: [0, 0, 1],
      up: [0, 1, 0],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
    bottom: {
      name: 'bottom',
      direction: [0, 0, -1],
      up: [0, 1, 0],
      distanceFactor: CAMERA_PRESET_DISTANCE_FACTOR,
    },
  })

/**
 * 结构视口的数字预设 → 内核预设名。
 *
 * `1` 透视 / `2` 立面 / `3` 平面 是既有快捷键与 Ribbon 命令的序号，不能改；
 * 未知序号返回 `null`（调用方保持"没有可显示的模型"式的失败回执）。
 */
export const CAMERA_PRESET_BY_INDEX: Readonly<Record<number, CameraPresetName>> =
  Object.freeze({ 1: 'perspective', 2: 'elevation', 3: 'plan' })

/** 数字/字符串 → 预设名；未知值返回 `null`。 */
export function normalizeCameraPreset(value: unknown): CameraPresetName | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return null
    return CAMERA_PRESET_BY_INDEX[value] ?? null
  }
  if (typeof value !== 'string') return null
  const key = value.trim().toLowerCase()
  if (key === '') return null
  if (key in CAMERA_PRESETS) return key as CameraPresetName
  return null
}

/** 预设引用：完整定义 / 名字 / 结构视口的数字序号（1/2/3）。 */
export type CameraPresetRef = CameraPreset | CameraPresetName | number

/** 预设引用 → 完整定义；未知值回退到透视（调用方另行给失败回执）。 */
export function resolveCameraPreset(preset: CameraPresetRef): CameraPreset {
  if (typeof preset === 'number' || typeof preset === 'string') {
    const name = normalizeCameraPreset(preset)
    if (name !== null) return CAMERA_PRESETS[name]
    return CAMERA_PRESETS.perspective
  }
  return preset
}

/** 一个预设的观察方向（已归一化；零向量回退到透视方向）。 */
export function cameraPresetDirection(preset: CameraPresetRef): CameraVector3 {
  const definition = resolveCameraPreset(preset)
  return normalizeTuple(definition.direction, [0.75, -0.85, 0.6])
}

/** 一个预设的 `camera.up`（零向量回退到 `+Z`）。 */
export function cameraPresetUp(preset: CameraPresetRef): CameraVector3 {
  const definition = resolveCameraPreset(preset)
  return normalizeTuple(definition.up, [0, 0, 1])
}

/* ───────────────────────── 包围球 → 距离 ───────────────────────── */

/**
 * 包围球 → 相机距离（**唯一实现**；宿主的 `fit()` 与结构/ CAD 的预设共用）。
 *
 * 用水平/垂直两个半视场里更"挤"的一个算距离：宽画布由垂直视场决定，
 * 窄画布由水平视场决定；否则窄窗口下左右会被裁掉。
 */
export function fitDistance(
  radius: number,
  fovDeg: number,
  aspect: number,
  margin = 1.15,
): number {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 1
  const fov =
    Math.min(Math.max(Number.isFinite(fovDeg) ? fovDeg : 45, 1), 179) * (Math.PI / 180)
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1
  const halfVertical = fov / 2
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * ratio)
  const vertical = r / Math.max(Math.sin(halfVertical), 1e-6)
  const horizontal = r / Math.max(Math.sin(halfHorizontal), 1e-6)
  return Math.max(vertical, horizontal) * (Number.isFinite(margin) ? margin : 1.15)
}

/** 相机视场（纯数字，避免把 THREE 相机传给纯数学层）。 */
export interface CameraView {
  readonly fov: number
  readonly aspect: number
}

/** 一次相机摆放的完整结果（世界坐标，与包围盒同单位）。 */
export interface CameraPose {
  readonly position: CameraVector3
  readonly target: CameraVector3
  readonly near: number
  readonly far: number
  /** 包围球半径（已按最小 0.5 夹紧）。 */
  readonly radius: number
  /** 相机到目标的距离。 */
  readonly distance: number
  readonly up: CameraVector3
}

/** 预设摆放的参数。 */
export interface CameraPresetPoseOptions {
  /** 距离系数；缺省用预设自身的 `distanceFactor`（透视/立面/平面均为 1.25）。 */
  readonly distanceFactor?: number
  /** `near = max(0.02, radius * nearFactor)`，默认 0.01。 */
  readonly nearFactor?: number
  /** `far = max(400, radius * farFactor)`，默认 200。 */
  readonly farFactor?: number
}

/**
 * 包围盒 + 预设 → 相机摆放（纯函数，不改相机）。
 *
 * 空/非法包围盒返回 `null`：调用方据此给"没有可显示的模型"的回执，
 * 而不是把相机摆到 `NaN` 位置。
 */
export function cameraPresetPose(
  bounds: THREE.Box3 | null | undefined,
  preset: CameraPresetRef,
  view: CameraView,
  options: CameraPresetPoseOptions = {},
): CameraPose | null {
  const sphere = bounds === null || bounds === undefined ? null : sphereOf(bounds)
  if (sphere === null) return null
  const definition = resolveCameraPreset(preset)
  const radius = Math.max(sphere.radius, 0.5)
  const factor = Number.isFinite(options.distanceFactor)
    ? (options.distanceFactor as number)
    : definition.distanceFactor
  const distance = fitDistance(radius, view.fov, view.aspect, factor)
  const direction = new THREE.Vector3(...cameraPresetDirection(definition)).normalize()
  const position = sphere.center.clone().addScaledVector(direction, distance)
  const near = Math.max(0.02, radius * (options.nearFactor ?? 0.01))
  const far = Math.max(400, radius * (options.farFactor ?? 200))
  return {
    position: toTuple(position),
    target: toTuple(sphere.center),
    near,
    far,
    radius,
    distance,
    up: cameraPresetUp(definition),
  }
}

/** `fit()` 的参数（与宿主 `ViewportFitOptions` 口径一致）。 */
export interface CameraFitOptions {
  /** 包围球外扩系数，默认 1.2（结构视口旧 `applyFit` 口径）。 */
  readonly margin?: number
  /** `near = max(0.02, radius * nearFactor)`，默认 0.01。 */
  readonly nearFactor?: number
  /** `far = max(400, radius * farFactor)`，默认 200。 */
  readonly farFactor?: number
  /** `controls.minDistance = radius * minDistanceFactor`，默认 0.15。 */
  readonly minDistanceFactor?: number
  /** `controls.maxDistance = radius * maxDistanceFactor`，默认 40。 */
  readonly maxDistanceFactor?: number
  /** 覆盖观察方向；缺省沿用当前 `camera - target`。 */
  readonly direction?: CameraVector3
  /** 当前 `camera - target` 方向（不传 `direction` 时用它）；零向量回退透视方向。 */
  readonly currentDirection?: CameraVector3
}

/** `fit()` 的摆放结果（比预设多两个控制器距离限制）。 */
export interface CameraFitPose extends CameraPose {
  readonly minDistance: number
  readonly maxDistance: number
}

/**
 * 包围盒 + 相机 → fit 摆放（纯函数，不改相机）。
 *
 * 公式与宿主 `fit()` 逐项一致：1.2 外扩、near = radius × 0.01、
 * far = max(400, radius × 200)、minDistance = radius × 0.15、
 * maxDistance = radius × 40。抽出来只是为了让 legacy 路径与 CAD3D 也能用
 * 同一份数学，而不是各写一份。
 */
export function fitCameraPose(
  bounds: THREE.Box3 | null | undefined,
  view: CameraView,
  options: CameraFitOptions = {},
): CameraFitPose | null {
  const sphere = bounds === null || bounds === undefined ? null : sphereOf(bounds)
  if (sphere === null) return null
  const radius = Math.max(sphere.radius, 0.5)
  const distance = fitDistance(
    radius,
    view.fov,
    view.aspect,
    options.margin ?? DEFAULT_FIT_MARGIN,
  )
  const direction = new THREE.Vector3(
    ...(options.direction ?? options.currentDirection ?? FALLBACK_FIT_DIRECTION),
  )
  if (direction.lengthSq() < 1e-9) direction.set(...FALLBACK_FIT_DIRECTION)
  direction.normalize()
  const position = sphere.center.clone().addScaledVector(direction, distance)
  return {
    position: toTuple(position),
    target: toTuple(sphere.center),
    near: Math.max(0.02, radius * (options.nearFactor ?? 0.01)),
    far: Math.max(400, radius * (options.farFactor ?? 200)),
    radius,
    distance,
    up: [0, 0, 1],
    minDistance: radius * (options.minDistanceFactor ?? 0.15),
    maxDistance: radius * (options.maxDistanceFactor ?? 40),
  }
}

/* ───────────────────────── 宿主适配 ───────────────────────── */

/**
 * 相机机架：内核只要求"相机 + 观察目标 + 可选的过渡/重绘"。
 *
 * 真实宿主传 `{ camera: host.camera, target: host.controls.target, flyTo: host.flyTo }`；
 * legacy 路径传自己的 `camera` / `controls.target` / `animateCamera`；
 * 两者的预设/fit 数学因此完全一致。
 */
export interface CameraRig {
  /**
   * 当前生效的相机。投影切换（透视 ⇄ 轴测）会换相机对象，所以真实调用方
   * 应该传 getter（`get camera() { return activeCamera }`），不要传注册时快照。
   */
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  /**
   * 相机视场参数（`fov` 度 / `aspect`）。轴测相机没有 `fov` / `aspect` 字段，
   * 传了它内核才能按同一套透视口径算距离；缺省时透视相机直接读自身、
   * 轴测相机按 45° / 1 兜底（保持旧行为）。
   */
  readonly view?: CameraView
  /** 轨道中心（`controls.target`）；内核直接写它。 */
  readonly target: THREE.Vector3
  /** 可选的过渡入口；缺省时相机瞬移并调用 `updateControls`。 */
  readonly flyTo?: (
    position: CameraVector3,
    target: CameraVector3,
    duration: number,
  ) => void
  /** 瞬移后让控制器同步（`controls.update()`）。 */
  readonly updateControls?: () => void
  /** 声明这一帧要重绘。 */
  readonly requestRender?: () => void
  /** 可选的距离限制（宿主 `controls` 有；纯相机替身没有）。 */
  readonly controls?: {
    minDistance: number
    maxDistance: number
  } | null
}

/** 预设/ fit 的公共应用参数。 */
export interface ApplyCameraOptions {
  /** 是否用过渡移动相机，默认 true（与宿主 `fit` 一致）。 */
  readonly animate?: boolean
  /** 过渡时长（毫秒），默认 200。 */
  readonly duration?: number
}

/**
 * 把预设摆到相机上。
 *
 * 返回 `false` 表示包围盒为空/非法（没有可摆放的模型）：调用方据此给
 * "没有可显示的模型"的回执，相机保持原样。
 */
export function applyCameraPreset(
  rig: CameraRig,
  preset: CameraPresetRef,
  bounds: THREE.Box3 | null | undefined,
  options: CameraPresetPoseOptions & ApplyCameraOptions = {},
): boolean {
  const camera = rig.camera
  const view = resolveRigView(rig)
  const pose = cameraPresetPose(bounds, preset, view, options)
  if (pose === null) return false
  camera.up.set(pose.up[0], pose.up[1], pose.up[2])
  camera.near = pose.near
  camera.far = pose.far
  syncOrthographicView(camera, pose.distance, view)
  camera.updateProjectionMatrix()
  return applyPose(rig, pose, options)
}

/**
 * 把 `fit()` 摆到相机上（含控制器距离限制）。
 *
 * 返回 `false` 表示包围盒为空/非法。
 */
export function applyCameraFit(
  rig: CameraRig,
  bounds: THREE.Box3 | null | undefined,
  options: CameraFitOptions & ApplyCameraOptions = {},
): boolean {
  const camera = rig.camera
  const view = resolveRigView(rig)
  const pose = fitCameraPose(bounds, view, options)
  if (pose === null) return false
  camera.near = pose.near
  camera.far = pose.far
  syncOrthographicView(camera, pose.distance, view)
  camera.updateProjectionMatrix()
  if (rig.controls !== null && rig.controls !== undefined) {
    rig.controls.minDistance = pose.minDistance
    rig.controls.maxDistance = pose.maxDistance
  }
  return applyPose(rig, pose, options)
}

/** 把 pose 写进相机/目标；过渡与瞬移的分派也在这里。 */
function applyPose(rig: CameraRig, pose: CameraPose, options: ApplyCameraOptions): boolean {
  const target = new THREE.Vector3(pose.target[0], pose.target[1], pose.target[2])
  const position = new THREE.Vector3(pose.position[0], pose.position[1], pose.position[2])
  const duration = Number.isFinite(options.duration) ? Math.max(0, options.duration as number) : 200
  if (options.animate === false || duration === 0 || rig.flyTo === undefined) {
    rig.camera.position.copy(position)
    rig.target.copy(target)
    rig.updateControls?.()
    rig.requestRender?.()
    return true
  }
  rig.flyTo(pose.position, pose.target, duration)
  return true
}

/**
 * 取相机视场参数：优先用 `rig.view`（轴测相机没有 fov / aspect），缺省时
 * 透视相机读自身；轴测相机按 45° / 1 兜底（与 `fitDistance` 的坏值口径一致，
 * 不在这里猜用户意图）。
 */
function resolveRigView(rig: CameraRig): CameraView {
  if (rig.view !== undefined) return rig.view
  const camera = rig.camera
  if (camera instanceof THREE.PerspectiveCamera) {
    return { fov: camera.fov, aspect: camera.aspect }
  }
  return { fov: 45, aspect: 1 }
}

/**
 * 轴测相机：把视锥的**垂直高度**设成"透视口径下同一距离的视锥高度"。
 *
 * `pose.distance` 由 `fitDistance` / 预设系数算出；轴测相机不随距离缩放，
 * 所以必须把取景写进 left/right/top/bottom，否则 `fit` / 预设只换方向、
 * 不换缩放。透视相机不受影响（保持既有算法与结果）。
 */
function syncOrthographicView(
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  distance: number,
  view: CameraView,
): void {
  if (camera instanceof THREE.PerspectiveCamera) return
  const frustum = orthographicFrustum(
    projectionFrustumHeight(distance, view.fov),
    view.aspect,
  )
  camera.left = frustum.left
  camera.right = frustum.right
  camera.top = frustum.top
  camera.bottom = frustum.bottom
  camera.zoom = 1
}

/* ───────────────────────── 内部工具 ───────────────────────── */

/** fit 的默认外扩系数（与宿主 `DEFAULT_FIT_MARGIN` 一致）。 */
const DEFAULT_FIT_MARGIN = 1.2

/** 相机与目标重合时的兜底观察方向（与宿主一致）。 */
const FALLBACK_FIT_DIRECTION: CameraVector3 = [0.75, -0.85, 0.6]

/** 三维数字 → 有限三元组；坏值按 fallback 处理（不把 NaN 写进相机）。 */
function normalizeTuple(
  value: readonly number[] | CameraVector3,
  fallback: CameraVector3,
): CameraVector3 {
  if (value.length < 3) return fallback
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return fallback
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9 && Math.abs(z) < 1e-9) return fallback
  return [x, y, z]
}

/** THREE 三维向量 → 只读三元组。 */
function toTuple(vector: THREE.Vector3): CameraVector3 {
  return [vector.x, vector.y, vector.z]
}

/** 包围盒 → 包围球；空盒/NaN 盒返回 `null`。 */
function sphereOf(bounds: THREE.Box3): THREE.Sphere | null {
  if (!(bounds instanceof THREE.Box3)) return null
  if (bounds.isEmpty()) return null
  const sphere = bounds.getBoundingSphere(new THREE.Sphere())
  if (!Number.isFinite(sphere.radius) || sphere.radius < 0) return null
  return sphere
}
