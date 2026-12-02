/**
 * 变换手柄（Gizmo）内核（Phase 3）：translate / rotate / scale + 局部/全局坐标系
 * + 屏幕恒定大小 + 拾取。
 *
 * 设计边界：
 *  - **不依赖领域**：手柄只知道自己有几根轴、什么颜色、什么像素大小；选中什么、
 *    拖拽后写哪个文档/命令完全由领域层决定；
 *  - **契约/生命周期**：`createGizmo` 建组、挂场景、`setCenter` / `setEnabled` /
 *    `setMode` / `setOrientation` / `updateScreenSize` / `dispose`；
 *  - **拾取回调**：`pick(raycaster)` 按手柄**类型**定优先级（缩放 > 平移 > 旋转 >
 *    中心方块）而不是射线距离——屏幕恒定大小下环与箭头必然在视觉上交叠，
 *    距离排序会让"点箭头却选中环"。命中/未命中都通过 `onPick` 回调交给领域层；
 *  - **屏幕恒定大小**：`sizePx` 按手柄所在深度换算成世界单位，相机拉近/推远
 *    手柄在屏幕上不变大也不变小。
 *
 * 纯数学（手柄优先级、世界单位/像素换算）与 three 对象分离，Node 里都能断言。
 */

import * as THREE from 'three'

/** 三元组（世界坐标）。 */
export type GizmoVector3 = readonly [number, number, number]

/** 四元数（`[x, y, z, w]`）。 */
export type GizmoQuaternion = readonly [number, number, number, number]

/** 可操作的三个局部轴。 */
export type GizmoAxis = 'x' | 'y' | 'z'

/** 手柄的三种拖拽语义。 */
export type GizmoKind = 'translate' | 'rotate' | 'scale'

/** 中心方块用 `screen` 表示（屏幕平面平移）。 */
export type GizmoHandleAxis = GizmoAxis | 'screen'

/** `GIZMO_AXES` 的运行时镜像。 */
export const GIZMO_AXES: readonly GizmoAxis[] = ['x', 'y', 'z']

/** `GIZMO_KINDS` 的运行时镜像。 */
export const GIZMO_KINDS: readonly GizmoKind[] = ['translate', 'rotate', 'scale']

/** 手柄显示模式：全部 / 只显示某一类。 */
export type GizmoMode = 'all' | GizmoKind

/** `GIZMO_MODES` 的运行时镜像。 */
export const GIZMO_MODES: readonly GizmoMode[] = ['all', 'translate', 'rotate', 'scale']

/** 坐标系模式：全局（世界轴）或局部（选中对象的朝向）。 */
export type GizmoOrientationMode = 'global' | 'local'

/** `GIZMO_ORIENTATION_MODES` 的运行时镜像。 */
export const GIZMO_ORIENTATION_MODES: readonly GizmoOrientationMode[] = ['global', 'local']

/** 默认手柄屏幕尺寸（px，与 CAD3D Gumball 的 80px 一致）。 */
export const GIZMO_DEFAULT_SIZE_PX = 80

/** 手柄拾取优先级：数字越小越优先。 */
export const GIZMO_HANDLE_PRIORITY: Readonly<Record<GizmoKind | 'screen', number>> =
  Object.freeze({
    scale: 0,
    translate: 1,
    rotate: 2,
    screen: 3,
  })

/** 一次手柄命中的纯描述。 */
export interface GizmoHandleHit {
  readonly axis: GizmoHandleAxis
  readonly kind: GizmoKind
  readonly distance?: number
}

/** 射线命中手柄的完整结果（带 three 对象，便于领域层做高亮）。 */
export interface GizmoPickHit extends GizmoHandleHit {
  readonly object: THREE.Object3D
}

/** 手柄记录：每个可拾取对象一条（含不可见的命中代理）。 */
export interface GizmoHandle {
  readonly axis: GizmoHandleAxis
  readonly kind: GizmoKind
  readonly object: THREE.Object3D
  /** 是否为不可见的命中代理（visible=false，但仍参与射线拾取）。 */
  readonly hitProxy: boolean
}

/** 世界轴单位向量；未知轴 `null`。 */
export function gizmoAxisVector(axis: GizmoAxis): GizmoVector3 {
  if (axis === 'x') return [1, 0, 0]
  if (axis === 'y') return [0, 1, 0]
  return [0, 0, 1]
}

/** 手柄优先级；非法组合返回 `Number.POSITIVE_INFINITY`。 */
export function gizmoHandlePriority(axis: GizmoHandleAxis, kind: GizmoKind): number {
  if (axis === 'screen') return kind === 'translate' ? GIZMO_HANDLE_PRIORITY.screen : Number.POSITIVE_INFINITY
  if (!GIZMO_AXES.includes(axis)) return Number.POSITIVE_INFINITY
  if (!GIZMO_KINDS.includes(kind)) return Number.POSITIVE_INFINITY
  return GIZMO_HANDLE_PRIORITY[kind]
}

/**
 * 从一组射线命中里按手柄优先级选一个。
 *
 * 并列优先级时取距离更近的；非法轴/类型被忽略（不抛异常）。
 */
export function chooseGizmoHandle(
  hits: readonly (GizmoHandleHit | null | undefined)[] | null | undefined,
): GizmoHandleHit | null {
  if (!Array.isArray(hits)) return null
  let best: GizmoHandleHit | null = null
  let bestPriority = Number.POSITIVE_INFINITY
  let bestDistance = Number.POSITIVE_INFINITY
  for (const hit of hits) {
    if (hit === null || hit === undefined) continue
    const priority = gizmoHandlePriority(hit.axis, hit.kind)
    if (!Number.isFinite(priority)) continue
    const distance =
      typeof hit.distance === 'number' && Number.isFinite(hit.distance)
        ? hit.distance
        : Number.POSITIVE_INFINITY
    if (priority < bestPriority || (priority === bestPriority && distance < bestDistance)) {
      best = { axis: hit.axis, kind: hit.kind, distance: hit.distance }
      bestPriority = priority
      bestDistance = distance
    }
  }
  return best
}

/* ───────────────────────── 屏幕恒定大小（纯数学） ───────────────────────── */

/** `worldPerPixel` 的输入。 */
export interface WorldPerPixelInput {
  /** 投影类型，缺省 `perspective`。 */
  readonly projection?: 'perspective' | 'orthographic'
  /** 目标到手柄所在深度的距离（世界单位；透视用）。 */
  readonly distanceAlongView?: number
  /** 垂直视场角（度，透视用），默认 45。 */
  readonly fovDeg?: number
  /** 画布 CSS 像素高度（>0）。 */
  readonly viewportHeight?: number
  /** 相机 zoom（正交 / 透视都乘），默认 1。 */
  readonly zoom?: number
  /** 正交相机的可视高度（世界单位）。 */
  readonly orthographicSpan?: number
}

/**
 * 每像素对应的世界长度（世界单位 / CSS px）。
 *
 * 透视：`2·tan(fov/2)·distance / (height·zoom)`；
 * 正交：`orthographicSpan / (height·zoom)`。
 * 非法输入返回 0（调用方据此跳过缩放，不把 0/NaN 写进 `scale`）。
 */
export function worldPerPixel(input: WorldPerPixelInput | null | undefined): number {
  if (input === null || input === undefined || typeof input !== 'object') return 0
  const height = input.viewportHeight
  const zoom = input.zoom
  if (!(Number.isFinite(height) && (height as number) > 0)) return 0
  const safeZoom = Number.isFinite(zoom) && (zoom as number) > 0 ? (zoom as number) : 1
  if (input.projection === 'orthographic') {
    const span = input.orthographicSpan
    if (!(Number.isFinite(span) && (span as number) > 0)) return 0
    return (span as number) / ((height as number) * safeZoom)
  }
  const distance = input.distanceAlongView
  const fov = Number.isFinite(input.fovDeg) ? (input.fovDeg as number) : 45
  if (!(Number.isFinite(distance) && (distance as number) > 0)) return 0
  if (!(fov > 1 && fov < 179)) return 0
  return (2 * Math.tan((fov * Math.PI) / 360) * (distance as number)) / ((height as number) * safeZoom)
}

/**
 * 屏幕恒定大小：`sizePx` → 世界尺寸。
 *
 * 与 `worldPerPixel` 同一个口径；`sizePx` 非法时为 0。
 */
export function gizmoWorldSize(
  input: WorldPerPixelInput,
  sizePx: number = GIZMO_DEFAULT_SIZE_PX,
): number {
  if (!(Number.isFinite(sizePx) && sizePx > 0)) return 0
  const perPixel = worldPerPixel(input)
  if (!(perPixel > 0)) return 0
  return perPixel * sizePx
}

/* ───────────────────────── 手柄几何 ───────────────────────── */

/** 手柄配色（数值；领域层可覆盖，但默认值就是"X 红 / Y 绿 / Z 蓝"的行业语义）。 */
export interface GizmoColors {
  readonly x: number
  readonly y: number
  readonly z: number
  /** 中心方块（屏幕平移）。 */
  readonly screen: number
}

/** 默认手柄配色（与 CAD3D Gumball 一致）。 */
export const DEFAULT_GIZMO_COLORS: GizmoColors = Object.freeze({
  x: 0xff6b6b,
  y: 0x7ee787,
  z: 0x6fb8ff,
  screen: 0xffb454,
})

/** 局部几何比例（相对手柄世界尺寸 1）。 */
export interface GizmoGeometryScale {
  /** 平移箭杆半径。 */
  readonly shaftRadius?: number
  /** 旋转环半径（局部单位）。 */
  readonly ringRadius?: number
  /** 缩放手柄距离中心（局部单位）。 */
  readonly scaleDistance?: number
  /** 中心方块半宽。 */
  readonly centerHalf?: number
}

/** 默认几何比例（与 CAD3D Gumball 一致）。 */
export const DEFAULT_GIZMO_GEOMETRY: Required<GizmoGeometryScale> = Object.freeze({
  shaftRadius: 0.035,
  ringRadius: 0.62,
  scaleDistance: 1.28,
  centerHalf: 0.09,
})

/** 坐标系设置。 */
export interface GizmoOrientation {
  readonly mode: GizmoOrientationMode
  /**
   * 局部坐标系（`mode === 'local'` 时生效）：把世界 +X/+Y/+Z 旋到物体的
   * 局部轴。缺省单位四元数（等价全局）。
   */
  readonly quaternion?: GizmoQuaternion
}

/** `createGizmo` 的选项。 */
export interface GizmoOptions {
  /** 场景；传了就挂上，`dispose` 时摘掉。 */
  readonly scene?: THREE.Scene | null
  /** 是否显示，默认 true。 */
  readonly enabled?: boolean
  /** 初始中心（世界坐标）；缺省原点。 */
  readonly center?: GizmoVector3 | null
  /** 屏幕尺寸（px），默认 80。 */
  readonly sizePx?: number
  /** 显示模式，默认 `all`。 */
  readonly mode?: GizmoMode
  /** 坐标系，默认 `global`。 */
  readonly orientation?: GizmoOrientation
  /** 覆盖配色。 */
  readonly colors?: Partial<GizmoColors>
  /** 覆盖几何比例。 */
  readonly geometry?: GizmoGeometryScale
  /** 对象名，默认 `bio-viewport-gizmo`。 */
  readonly name?: string
  /** 命中回调（`pick()` 调用后触发；未命中为 `null`）。 */
  readonly onPick?: (hit: GizmoPickHit | null) => void
  /** 悬停回调（`hover()` 调用后触发）。 */
  readonly onHover?: (hit: GizmoPickHit | null) => void
}

/** 手柄的只读诊断快照。 */
export interface GizmoInfo {
  readonly present: boolean
  readonly visible: boolean
  readonly mode: GizmoMode
  readonly orientation: GizmoOrientationMode
  readonly center: GizmoVector3 | null
  readonly sizePx: number
  /** 当前世界尺寸（`object.scale` 的标量）。 */
  readonly worldSize: number
  /** 全部可拾取对象数（含不可见命中代理）。 */
  readonly handleCount: number
  /** 当前模式下可见的"可见手柄"数（不含命中代理）。 */
  readonly visibleHandleCount: number
  readonly disposed: boolean
}

/** Gizmo 句柄。 */
export interface ViewportGizmo {
  /** 场景里的根组；领域层一般只用它的 position/quaternion。 */
  readonly object: THREE.Group
  /** 可拾取句柄（含不可见命中代理）。 */
  readonly handles: readonly GizmoHandle[]
  /** 显示/隐藏（只改 visible，不重建几何）。 */
  setEnabled(enabled: boolean): boolean
  /** 设置中心（世界坐标）；`null` 隐藏手柄（没有目标就不猜位置）。 */
  setCenter(center: GizmoVector3 | null): void
  /** 坐标系：global 用世界轴，local 用传入四元数。 */
  setOrientation(orientation: GizmoOrientation): void
  /** 只显示某类手柄（`all` = 三类都显示）。 */
  setMode(mode: GizmoMode): void
  /** 屏幕尺寸（px）；非法值忽略。 */
  setSizePixels(sizePx: number): void
  /**
   * 按相机 + 画布高度把世界尺寸调到屏幕恒定大小。
   *
   * 深度取**手柄中心**到相机的距离（不是轨道 target）：物体偏离中心时，
   * 用 target 会让屏幕尺寸失真。返回世界尺寸（无法计算时返回 0，不改 scale）。
   */
  updateScreenSize(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    viewportHeight: number,
  ): number
  /** 射线命中手柄（按类型优先级），并触发 `onPick` 回调。 */
  pick(raycaster: THREE.Raycaster): GizmoPickHit | null
  /** 只做命中测试，不触发回调。 */
  hitTest(raycaster: THREE.Raycaster): GizmoPickHit | null
  /** 悬停：命中测试 + `onHover` 回调。 */
  hover(raycaster: THREE.Raycaster): GizmoPickHit | null
  info(): GizmoInfo
  /** 从场景摘掉并释放几何/材质；幂等。 */
  dispose(): void
}

/**
 * 造一个变换手柄组。
 *
 * 几何坐标以「手柄世界尺寸 = 1」为基准：箭尖/缩放块落在 ±1 / ±1.28 的局部
 * 单位上，`object.scale` 负责换到当前像素尺寸。这样拾取、屏幕大小、局部/全局
 * 坐标系互不干扰。
 */
export function createGizmo(options: GizmoOptions = {}): ViewportGizmo {
  const colors: GizmoColors = { ...DEFAULT_GIZMO_COLORS, ...options.colors }
  const geometryScale: Required<GizmoGeometryScale> = {
    ...DEFAULT_GIZMO_GEOMETRY,
    ...options.geometry,
  }
  const root = new THREE.Group()
  root.name = options.name ?? 'bio-viewport-gizmo'
  let enabled = options.enabled !== false
  root.visible = enabled
  let mode: GizmoMode = options.mode ?? 'all'
  let orientation: GizmoOrientation = options.orientation ?? { mode: 'global' }
  let sizePx =
    Number.isFinite(options.sizePx) && (options.sizePx as number) > 0
      ? (options.sizePx as number)
      : GIZMO_DEFAULT_SIZE_PX
  let worldSize = 1
  let center: THREE.Vector3 | null =
    options.center === null || options.center === undefined
      ? new THREE.Vector3(0, 0, 0)
      : new THREE.Vector3(...options.center)
  let disposed = false
  let scene = options.scene ?? null
  const handles: GizmoHandle[] = []
  const ownedGeometries: THREE.BufferGeometry[] = []
  const ownedMaterials: THREE.Material[] = []

  const material = (color: number, opacity: number): THREE.MeshBasicMaterial => {
    const created = new THREE.MeshBasicMaterial({
      color,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity,
    })
    ownedMaterials.push(created)
    return created
  }
  /** 不可见的命中代理：three 的射线不跳过 `visible=false` 的对象。 */
  const hitMaterial = (color: number): THREE.MeshBasicMaterial => material(color, 0)

  const addHandle = (
    axis: GizmoHandleAxis,
    kind: GizmoKind,
    object: THREE.Object3D,
    hitProxy = false,
  ): void => {
    object.userData.gizmoAxis = axis
    object.userData.gizmoKind = kind
    object.renderOrder = 20
    handles.push({ axis, kind, object, hitProxy })
    root.add(object)
  }

  const trackGeometry = <G extends THREE.BufferGeometry>(geometry: G): G => {
    ownedGeometries.push(geometry)
    return geometry
  }

  /** 三类手柄：平移箭头 / 旋转环 / 缩放手柄 + 中心方块。 */
  function buildHandles(): void {
    const yAxis = new THREE.Vector3(0, 1, 0)
    const zAxis = new THREE.Vector3(0, 0, 1)
    const axisQuaternion = (direction: THREE.Vector3): THREE.Quaternion =>
      new THREE.Quaternion().setFromUnitVectors(yAxis, direction)
    const ringQuaternion = (direction: THREE.Vector3): THREE.Quaternion =>
      new THREE.Quaternion().setFromUnitVectors(zAxis, direction)
    const colorOf = (axis: GizmoHandleAxis): number =>
      axis === 'x' ? colors.x : axis === 'y' ? colors.y : axis === 'z' ? colors.z : colors.screen

    for (const axis of GIZMO_AXES) {
      const direction = new THREE.Vector3(...gizmoAxisVector(axis))
      const color = colorOf(axis)
      const shaftRadius = geometryScale.shaftRadius
      // 平移：箭杆 + 箭尖 + 不可见命中球。
      const shaft = new THREE.Mesh(
        trackGeometry(
          new THREE.CylinderGeometry(shaftRadius, shaftRadius, 0.62, 8).translate(0, 0.43, 0),
        ),
        material(color, 0.95),
      )
      shaft.quaternion.copy(axisQuaternion(direction))
      addHandle(axis, 'translate', shaft)
      const head = new THREE.Mesh(
        trackGeometry(new THREE.ConeGeometry(0.085, 0.26, 12).translate(0, 0.87, 0)),
        material(color, 0.95),
      )
      head.quaternion.copy(axisQuaternion(direction))
      addHandle(axis, 'translate', head)
      const tip = new THREE.Mesh(
        trackGeometry(new THREE.SphereGeometry(0.13, 10, 8).translate(0, 1, 0)),
        hitMaterial(color),
      )
      tip.quaternion.copy(axisQuaternion(direction))
      tip.visible = false
      addHandle(axis, 'translate', tip, true)

      // 旋转：细环 + 不可见粗环命中代理。
      const ring = new THREE.Mesh(
        trackGeometry(new THREE.TorusGeometry(geometryScale.ringRadius, 0.018, 8, 64)),
        material(color, 0.95),
      )
      ring.quaternion.copy(ringQuaternion(direction))
      addHandle(axis, 'rotate', ring)
      const ringHit = new THREE.Mesh(
        trackGeometry(new THREE.TorusGeometry(geometryScale.ringRadius, 0.075, 6, 40)),
        hitMaterial(color),
      )
      ringHit.quaternion.copy(ringQuaternion(direction))
      ringHit.visible = false
      addHandle(axis, 'rotate', ringHit, true)

      // 缩放：轴尖外的小方块 + 不可见命中球。
      const cube = new THREE.Mesh(
        trackGeometry(
          new THREE.BoxGeometry(0.12, 0.12, 0.12).translate(0, geometryScale.scaleDistance, 0),
        ),
        material(color, 0.95),
      )
      cube.quaternion.copy(axisQuaternion(direction))
      addHandle(axis, 'scale', cube)
      const scaleHit = new THREE.Mesh(
        trackGeometry(
          new THREE.SphereGeometry(0.15, 10, 8).translate(0, geometryScale.scaleDistance, 0),
        ),
        hitMaterial(color),
      )
      scaleHit.quaternion.copy(axisQuaternion(direction))
      scaleHit.visible = false
      addHandle(axis, 'scale', scaleHit, true)
    }

    // 中心方块：屏幕平面平移（优先级最低）。
    const centerCube = new THREE.Mesh(
      trackGeometry(new THREE.BoxGeometry(0.18, 0.18, 0.18)),
      material(colors.screen, 0.95),
    )
    addHandle('screen', 'translate', centerCube)
  }

  buildHandles()
  root.position.copy(center ?? new THREE.Vector3(0, 0, 0))
  applyOrientation()
  applyMode()
  if (scene !== null) scene.add(root)

  function applyOrientation(): void {
    if (orientation.mode === 'local' && orientation.quaternion !== undefined) {
      const [x, y, z, w] = orientation.quaternion
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(z) &&
        Number.isFinite(w)
      ) {
        root.quaternion.set(x, y, z, w)
        return
      }
    }
    root.quaternion.identity()
  }

  function applyMode(): void {
    for (const handle of handles) {
      if (handle.hitProxy) continue
      handle.object.visible = mode === 'all' || handle.kind === mode
    }
  }

  /** 当前模式下参与拾取的句柄（含命中代理；隐藏的可见手柄不参与）。 */
  function pickableObjects(): THREE.Object3D[] {
    const objects: THREE.Object3D[] = []
    for (const handle of handles) {
      if (mode !== 'all' && handle.kind !== mode) continue
      if (handle.hitProxy) {
        objects.push(handle.object)
        continue
      }
      if (handle.object.visible) objects.push(handle.object)
    }
    return objects
  }

  const objectOf = (object: THREE.Object3D): GizmoHandle | undefined =>
    handles.find((handle) => handle.object === object)

  const hitTest = (raycaster: THREE.Raycaster): GizmoPickHit | null => {
    if (disposed || !enabled || center === null) return null
    const objects = pickableObjects()
    if (objects.length === 0) return null
    // Raycaster 不会替我们更新矩阵；手柄刚建好/刚移过中心时 matrixWorld 还是旧的，
    // 不先刷新会"点不中"（应用里靠渲染循环刷新，测试/首帧没有那一帧）。
    root.updateMatrixWorld(true)
    const intersections = raycaster.intersectObjects(objects, false)
    const hits: GizmoHandleHit[] = []
    const byDistance = new Map<GizmoHandle, THREE.Intersection>()
    for (const intersection of intersections) {
      const handle = objectOf(intersection.object)
      if (handle === undefined) continue
      hits.push({ axis: handle.axis, kind: handle.kind, distance: intersection.distance })
      const previous = byDistance.get(handle)
      if (previous === undefined || intersection.distance < previous.distance) {
        byDistance.set(handle, intersection)
      }
    }
    const chosen = chooseGizmoHandle(hits)
    if (chosen === null) return null
    // 精确找回被选中的那个对象：同一 axis/kind 可能有多条记录（可见体 + 代理），
    // 取距离最近的一条。
    let best: { handle: GizmoHandle; distance: number } | null = null
    for (const [handle, intersection] of byDistance) {
      if (handle.axis !== chosen.axis || handle.kind !== chosen.kind) continue
      if (best === null || intersection.distance < best.distance) {
        best = { handle, distance: intersection.distance }
      }
    }
    if (best === null) return null
    return {
      axis: chosen.axis,
      kind: chosen.kind,
      distance: best.distance,
      object: best.handle.object,
    }
  }

  const setEnabled = (next: boolean): boolean => {
    if (disposed) return false
    enabled = next !== false
    // 没有中心 = 没有目标：即使打开也保持隐藏，不把一对手柄画在默认位置上。
    root.visible = enabled && center !== null
    return enabled
  }

  const setCenter = (next: GizmoVector3 | null): void => {
    if (disposed) return
    if (next === null) {
      center = null
      root.visible = false
      return
    }
    if (!Array.isArray(next) || next.length < 3) return
    const [x, y, z] = next
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
    center = new THREE.Vector3(x, y, z)
    root.position.copy(center)
    root.visible = enabled
  }

  const setOrientation = (next: GizmoOrientation): void => {
    if (disposed) return
    orientation = next
    applyOrientation()
  }

  const setMode = (next: GizmoMode): void => {
    if (disposed) return
    if (!GIZMO_MODES.includes(next)) return
    mode = next
    applyMode()
  }

  const setSizePixels = (next: number): void => {
    if (disposed) return
    if (!(Number.isFinite(next) && next > 0)) return
    sizePx = next
  }

  const updateScreenSize = (
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    viewportHeight: number,
  ): number => {
    if (disposed || center === null) return 0
    const heightPx = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
    if (heightPx === 0) return 0
    const zoom =
      camera !== null && typeof camera === 'object' && Number.isFinite(camera.zoom)
        ? camera.zoom
        : 1
    let next = 0
    if (camera instanceof THREE.OrthographicCamera) {
      next = gizmoWorldSize(
        {
          projection: 'orthographic',
          orthographicSpan: (camera.top - camera.bottom) / Math.max(zoom, 1e-6),
          viewportHeight: heightPx,
          zoom,
        },
        sizePx,
      )
    } else {
      const distance = camera.position.distanceTo(root.position)
      next = gizmoWorldSize(
        {
          projection: 'perspective',
          distanceAlongView: distance,
          fovDeg: camera.fov,
          viewportHeight: heightPx,
          zoom,
        },
        sizePx,
      )
    }
    if (!(next > 0)) return 0
    worldSize = next
    root.scale.setScalar(next)
    return next
  }

  const info = (): GizmoInfo => {
    let visibleHandleCount = 0
    for (const handle of handles) {
      if (!handle.hitProxy && handle.object.visible) visibleHandleCount += 1
    }
    return {
      present: handles.length > 0,
      visible: root.visible,
      mode,
      orientation: orientation.mode,
      center:
        center === null ? null : [center.x, center.y, center.z],
      sizePx,
      worldSize,
      handleCount: handles.length,
      visibleHandleCount,
      disposed,
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    scene?.remove(root)
    scene = null
    for (const geometry of ownedGeometries) geometry.dispose()
    ownedGeometries.length = 0
    for (const material of ownedMaterials) material.dispose()
    ownedMaterials.length = 0
    for (const handle of handles) root.remove(handle.object)
    handles.length = 0
    root.clear()
  }

  const pick = (raycaster: THREE.Raycaster): GizmoPickHit | null => {
    const hit = hitTest(raycaster)
    options.onPick?.(hit)
    return hit
  }

  const hover = (raycaster: THREE.Raycaster): GizmoPickHit | null => {
    const hit = hitTest(raycaster)
    options.onHover?.(hit)
    return hit
  }

  return {
    object: root,
    get handles() {
      return handles
    },
    setEnabled,
    setCenter,
    setOrientation,
    setMode,
    setSizePixels,
    updateScreenSize,
    pick,
    hitTest,
    hover,
    info,
    dispose,
  }
}
