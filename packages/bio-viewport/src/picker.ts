/**
 * 拾取内核（Phase 2）：`THREE.Raycaster` 封装 + 屏幕空间粗筛 + 框选。
 *
 * 三层职责，互不越界：
 *
 *  1. **射线**（`Picker`）：把画布 CSS 像素/NDC 变成 `THREE.Ray`，并提供
 *     "点到射线距离 / 线段到射线距离"这两条判定——结构视口的容差是**世界长度**
 *     （由屏幕像素按目标距离折算），所以必须用射线距离而不是屏幕距离做最终
 *     判定；
 *  2. **粗筛**（`screen-index.ts`）：上万构件不能逐条做射线距离测试。屏幕
 *     空间 BVH 把候选压到鼠标附近几个叶子，语义与旧实现逐位一致；
 *  3. **框选**（`box-select.ts`）：纯二维几何的窗口/交叉判定。
 *
 * provider 路径（`PickProvider.pickables()` / `resolve()`）也在这里落地：内核
 * 只按 provider 声明的对象做 `intersectObjects`，命中解析交回 provider
 * （结构对象级、CAD 对象 + 子对象，不共用 resolve）。
 *
 * 本文件是**唯一**允许出现 `new THREE.Raycaster()` 的地方；领域层不再自建
 * Raycaster（边界测试与 p347 验收都钉这一点）。
 */

import * as THREE from 'three'

import type {
  PickBound,
  PickHit,
  PickProvider,
  ViewportSelectionItem,
} from './contracts.ts'
import { selectInBox } from './box-select.ts'
import type { BoxActors, BoxSelection, ScreenBox } from './box-select.ts'
import { buildScreenPointIndex, buildScreenSegmentIndex } from './screen-index.ts'
import type {
  ScreenPointIndex,
  ScreenProject,
  ScreenSegmentIndex,
} from './screen-index.ts'

/** 三元组（世界坐标，单位由宿主 `units` 声明）。 */
export type PickerVector3 = readonly [number, number, number]

/** `createPicker` 的选项。 */
export interface PickerOptions {
  /** 宿主/领域层共用的相机（内核只读）。 */
  readonly camera: THREE.Camera
  /** 画布元素：用于 CSS 像素 → NDC 的换算；缺省时只能走 NDC 入口。 */
  readonly domElement?: HTMLElement | null
}

/** `Picker.firstHitAlongSegment()` 的可选项。 */
export interface PickerSegmentHitOptions {
  /**
   * 线段末端保留距离（世界单位）。距终点 ≤ 此值的命中不算遮挡：
   * 用于"节点恰好落在面边界/面上"的场景，避免把可见节点当成被挡住。
   */
  readonly endTolerance?: number
}

/** provider 点选的一次命中：原始命中 + 领域解析结果。 */
export interface PickerProviderHit {
  readonly providerId: string
  readonly hit: PickHit
  readonly selection: ViewportSelectionItem
}

/** 屏幕空间点（`id` 与投影用世界点）。 */
export interface ScreenPickPoint<Id extends number = number> {
  readonly id: Id
  readonly point: readonly number[]
}

/** 屏幕空间线段（`id` 与两端世界点）。 */
export interface ScreenPickSegment<Id extends number = number> {
  readonly id: Id
  readonly from: readonly number[]
  readonly to: readonly number[]
}

/** 一次屏幕空间拾取的结果（坐标口径见各字段注释）。 */
export interface ScreenActorHit<Id extends number = number> {
  readonly id: Id
  /** 光标到图元的屏幕距离（CSS px），仅用于诊断/排序参考。 */
  readonly screenDistance: number
  /** 射线到图元的最近距离（世界长度）。 */
  readonly rayDistance: number
}

/** 屏幕空间拾取的可选项。 */
export interface ScreenActorPickOptions<Id extends number = number> {
  /** 粗筛半径（CSS px）；一般取"屏幕容差 × 余量"。 */
  readonly radiusPx: number
  /** 当前射线（由 `Picker` 从指针设置）。 */
  readonly ray: THREE.Ray
  /** 世界长度阈值：射线距离超过它的候选不算命中。 */
  readonly threshold: number
  /** 可选性过滤（隐藏/未激活/整类隐藏；见 `SelectionGate`）。 */
  readonly isSelectable?: (id: Id) => boolean
}

/** 可见性过滤回调：`role` 区分结点与线段（领域层映射到自己的 kind）。 */
export type BoxSelectFilter<Id extends number = number> = (
  id: Id,
  role: 'point' | 'segment',
) => boolean

/** 屏幕空间拾取的临时向量（避免每次 mousemove 分配）。 */
const pointTemp = new THREE.Vector3()
const fromTemp = new THREE.Vector3()
const toTemp = new THREE.Vector3()
const pickInterSegment = new THREE.Vector3()
const pickInterRay = new THREE.Vector3()

/** 入参既可以是 three 向量，也可以是三元组；三元组写进调用方给的临时向量。 */
const toVector3 = (
  value: THREE.Vector3 | readonly number[],
  out: THREE.Vector3,
): THREE.Vector3 => (value instanceof THREE.Vector3 ? value : out.fromArray(value))

const isObject3D = (value: unknown): value is THREE.Object3D =>
  value !== null &&
  typeof value === 'object' &&
  (value as { readonly isObject3D?: unknown }).isObject3D === true

/**
 * 射线 × provider 的 AABB 列表 → 候选对象（保持 provider 声明的顺序）。
 *
 * 为什么用 `Ray.intersectBox` 而不是包围球：`intersectObjects` 的 Mesh 层
 * 本来就会先测包围球，但 BIM 页/大构件批次的**包围球**往往覆盖整栋楼，
 * 几乎每条射线都"命中"，于是三角形循环照样全量跑（实测 230 ms 的来源）。
 * AABB 比包围球紧得多，能把远处/侧面的页直接剔掉。
 *
 * 只做粗筛：AABB 相交 ≠ 三角形相交，最终命中仍由 `intersectObjects` 给出，
 * 语义（最近命中优先）与旧路径完全一致。
 */
function boundObjectsAlongRay(
  ray: THREE.Ray,
  bounds: readonly PickBound[],
  box: THREE.Box3,
  point: THREE.Vector3,
): THREE.Object3D[] {
  const candidates: THREE.Object3D[] = []
  for (const bound of bounds) {
    if (bound === null || typeof bound !== 'object') continue
    const object = bound.object
    if (!isObject3D(object)) continue
    const { min, max } = bound
    // AABB 由 provider 计算；非法值不能让整条拾取管线抛错，直接跳过该对象
    // （最坏情况是它这一帧不可拾取，与"raycast 没命中"同一可接受结果）。
    if (
      !Number.isFinite(min[0]) || !Number.isFinite(min[1]) || !Number.isFinite(min[2]) ||
      !Number.isFinite(max[0]) || !Number.isFinite(max[1]) || !Number.isFinite(max[2])
    ) {
      continue
    }
    box.min.set(min[0], min[1], min[2])
    box.max.set(max[0], max[1], max[2])
    if (ray.intersectBox(box, point) === null) continue
    candidates.push(object)
  }
  return candidates
}

/**
 * 相机 + 画布的**投影签名**：相机矩阵或画布尺寸一变，屏幕索引就失效。
 *
 * 量化到 1e-6 的理由：相机在交互/过渡后总会带最后几位的舍入噪声，不量化就会
 * 每次单击都判定"相机变了"、把索引重建一遍（结构侧实测 47 ms/次）。
 */
export function cameraProjectionKey(
  camera: THREE.Camera,
  width: number,
  height: number,
): string {
  camera.updateMatrixWorld()
  const quantize = (value: number): number => Math.round(value * 1e6) / 1e6
  const world = camera.matrixWorld.elements.map(quantize).join(',')
  const projection = camera.projectionMatrix.elements.map(quantize).join(',')
  return `${width}x${height}|${world}|${projection}`
}

/**
 * 屏幕空间**点**拾取：先用索引粗筛，再用射线距离做最终判定。
 *
 * 语义与结构视口改动前的逐条射线测试一致：粗筛只负责"可能命中"；最终判定
 * 是射线到点的世界距离 ≤ `threshold`；多个候选时取**沿射线最近**的，完全
 * 等距时按索引的原始下标先到先得。
 */
export function nearestScreenPoint<Id extends number = number>(
  index: ScreenPointIndex<ScreenPickPoint<Id>> | null,
  cursor: readonly number[],
  options: ScreenActorPickOptions<Id>,
): ScreenActorHit<Id> | null {
  if (index === null) return null
  const threshold = Number.isFinite(options.threshold) ? Math.max(0, options.threshold) : 0
  const thresholdSq = threshold * threshold
  let best: ScreenActorHit<Id> | null = null
  let bestDistance = Infinity
  for (const hit of index.queryWithin(cursor, options.radiusPx)) {
    const id = hit.item.id
    if (typeof options.isSelectable === 'function' && !options.isSelectable(id)) continue
    toVector3(hit.item.point, pointTemp)
    if (options.ray.distanceSqToPoint(pointTemp) > thresholdSq) continue
    const distance = options.ray.origin.distanceTo(pointTemp)
    if (distance < bestDistance) {
      bestDistance = distance
      best = { id, screenDistance: hit.distance, rayDistance: distance }
    }
  }
  return best
}

/**
 * 屏幕空间**线段**拾取：与点拾取同一套粗筛 + 射线距离判定。
 *
 * 线段用 `Ray.distanceSqToSegment`（three 自带的最近点解析解），阈值为世界
 * 长度；多个候选取沿射线最近的，等距时先到先得。
 */
export function nearestScreenSegment<Id extends number = number>(
  index: ScreenSegmentIndex<ScreenPickSegment<Id>> | null,
  cursor: readonly number[],
  options: ScreenActorPickOptions<Id>,
): ScreenActorHit<Id> | null {
  if (index === null) return null
  const threshold = Number.isFinite(options.threshold) ? Math.max(0, options.threshold) : 0
  const thresholdSq = threshold * threshold
  let best: ScreenActorHit<Id> | null = null
  let bestDistance = Infinity
  for (const hit of index.queryWithin(cursor, options.radiusPx)) {
    const id = hit.segment.id
    if (typeof options.isSelectable === 'function' && !options.isSelectable(id)) continue
    fromTemp.fromArray(hit.segment.from)
    toTemp.fromArray(hit.segment.to)
    const distanceSq = options.ray.distanceSqToSegment(
      fromTemp,
      toTemp,
      pickInterSegment,
      pickInterRay,
    )
    if (distanceSq > thresholdSq) continue
    const distance = options.ray.origin.distanceTo(pickInterRay)
    if (distance < bestDistance) {
      bestDistance = distance
      best = { id, screenDistance: hit.distance, rayDistance: distance }
    }
  }
  return best
}

/**
 * 框选：屏幕矩形 × 屏幕图元（窗口/交叉）+ 统一可选性过滤。
 *
 * @param actors 屏幕空间图元（结点 + 线段；线段可同 id 重复 = 板的四条边）
 * @param box 规范化矩形
 * @param mode `window`（完全包含）/ `crossing`（碰到就选）
 * @param isSelectable 可选性过滤（隐藏/未激活/整类隐藏）
 */
export function pickScreenBox<Id extends number = number>(
  actors: BoxActors<Id> | null | undefined,
  box: ScreenBox | null | undefined,
  mode: unknown,
  isSelectable?: BoxSelectFilter<Id>,
): BoxSelection<Id> {
  const picked = selectInBox(actors, box, mode)
  if (typeof isSelectable !== 'function') return picked
  return {
    points: picked.points.filter((id) => isSelectable(id, 'point')),
    segments: picked.segments.filter((id) => isSelectable(id, 'segment')),
  }
}

/** 从投影函数建点索引（对 `buildScreenPointIndex` 的类型化便捷入口）。 */
export function createScreenPointIndex<Id extends number = number>(
  points: readonly ScreenPickPoint<Id>[],
  project: ScreenProject,
): ScreenPointIndex<ScreenPickPoint<Id>> {
  return buildScreenPointIndex(points, project)
}

/** 从投影函数建线段索引。 */
export function createScreenSegmentIndex<Id extends number = number>(
  segments: readonly ScreenPickSegment<Id>[],
  project: ScreenProject,
): ScreenSegmentIndex<ScreenPickSegment<Id>> {
  return buildScreenSegmentIndex(segments, project)
}

/**
 * 射线拾取器：`THREE.Raycaster` 的唯一封装。
 *
 * 生命周期：与宿主/视口同寿；相机由外部持有。`fit` / `flyTo` /
 * OrbitControls 都是原地改相机，不需要重新绑定；只有**投影切换**
 * （透视 ⇄ 轴测）会换相机对象，调用方通过 {@link Picker.setCamera} 同步。
 */
export class Picker {
  private readonly raycaster = new THREE.Raycaster()
  /**
   * 沿相机→世界点的线段做遮挡探测的独立射线。
   *
   * 与指针射线分开：遮挡查询不能改动 `picker.ray`（后面还要用它和轴线 /
   * 构件比较距离）。仍然只有本文件创建 `THREE.Raycaster`。
   */
  private readonly segmentRaycaster = new THREE.Raycaster()
  private camera: THREE.Camera
  private readonly pointer = new THREE.Vector2()
  private domElement: HTMLElement | null
  /** AABB 粗筛的复用对象（每次 `pickProviders` 复用，避免逐候选分配）。 */
  private readonly boundBox = new THREE.Box3()
  private readonly boundPoint = new THREE.Vector3()
  private readonly segmentFrom = new THREE.Vector3()
  private readonly segmentTo = new THREE.Vector3()
  private readonly segmentDirection = new THREE.Vector3()

  constructor(options: PickerOptions) {
    this.camera = options.camera
    this.domElement = options.domElement ?? null
  }

  /** 画布元素（用于 CSS 像素换算）；可为 `null`。 */
  get canvas(): HTMLElement | null {
    return this.domElement
  }

  /** 替换画布元素（视口重建 DOM 时用；相机不变）。 */
  setCanvas(domElement: HTMLElement | null): void {
    this.domElement = domElement
  }

  /**
   * 替换相机（投影切换：透视 ⇄ 轴测会换相机对象）。
   *
   * 屏幕空间索引靠 `cameraProjectionKey()` 的投影矩阵失效，所以这里不需要
   * 通知索引；下一次拾取自然会读到新相机的矩阵。
   */
  setCamera(camera: THREE.Camera): void {
    this.camera = camera
  }

  /** 当前射线（只读；每次 `setFrom*` 后更新）。 */
  get ray(): THREE.Ray {
    return this.raycaster.ray
  }

  /**
   * 直接设置 NDC（`[-1, 1]`）并生成射线。
   *
   * **不**在这里 `camera.updateMatrixWorld()`：相机矩阵由宿主渲染循环 /
   * OrbitControls 维护，逐次拾取重新 compose 矩阵在 hover（80ms 一次）和
   * 高频点选里是可测量的成本（10k 模型 A/B 实测约 +30%）。屏幕索引重建时
   * 会经 `cameraProjectionKey()` 更新矩阵，所以索引与射线不会读到过期矩阵。
   */
  setFromNdc(x: number, y: number): void {
    this.pointer.set(x, y)
    this.raycaster.setFromCamera(this.pointer, this.camera)
  }

  /**
   * 画布内 CSS 像素 → 射线。
   *
   * @returns 画布尺寸非法 / 无画布元素时 `false`（调用方据此不拾取）
   */
  setFromCssPoint(x: number, y: number): boolean {
    const element = this.domElement
    if (element === null) return false
    const rect = element.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return false
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    this.setFromNdc((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1)
    return true
  }

  /** 客户端坐标（`event.clientX/Y`）→ 射线。 */
  setFromClient(clientX: number, clientY: number): boolean {
    const element = this.domElement
    if (element === null) return false
    const rect = element.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return false
    return this.setFromCssPoint(clientX - rect.left, clientY - rect.top)
  }

  /** 射线到点的最近距离平方（世界单位）。 */
  rayDistanceSqToPoint(point: THREE.Vector3 | readonly number[]): number {
    return this.raycaster.ray.distanceSqToPoint(toVector3(point, pointTemp))
  }

  /**
   * 射线到线段的最近距离平方。
   *
   * @param outSegment 最近点（落在射线上）
   * @param outRay 最近点（落在线段上）
   */
  rayDistanceSqToSegment(
    from: THREE.Vector3 | readonly number[],
    to: THREE.Vector3 | readonly number[],
    outSegment?: THREE.Vector3,
    outRay?: THREE.Vector3,
  ): number {
    return this.raycaster.ray.distanceSqToSegment(
      toVector3(from, fromTemp),
      toVector3(to, toTemp),
      outSegment,
      outRay,
    )
  }

  /** 对一组 three 对象求交（结果按距离升序；three 保证）。 */
  intersectObjects(
    objects: readonly THREE.Object3D[],
    recursive = false,
  ): THREE.Intersection[] {
    if (objects.length === 0) return []
    return this.raycaster.intersectObjects([...objects], recursive)
  }

  /** 最近命中（没有命中返回 `null`）。 */
  nearestObject(
    objects: readonly THREE.Object3D[],
    recursive = false,
  ): THREE.Intersection | null {
    return this.intersectObjects(objects, recursive)[0] ?? null
  }

  /**
   * 沿 `from → to` 线段找**最近命中**（不含距终点 `endTolerance` 内的命中）。
   *
   * 用途是"节点是否被不透明面挡住"这类可见性判断：调用方只把该算遮挡的
   * 对象（结构侧的 `userData.plate` 且材质不透明的面网格）传进来，本方法
   * 不自己猜对象语义。线段方向不要求归一化，`distance` 是沿线段的距离。
   *
   * 该查询使用独立的内部 Raycaster，不会改动 `picker.ray`；因此可以在
   * 一次指针拾取流程里先做遮挡判断，再继续用同一条指针射线比较构件距离。
   */
  firstHitAlongSegment(
    from: THREE.Vector3 | readonly number[],
    to: THREE.Vector3 | readonly number[],
    objects: readonly THREE.Object3D[],
    options: PickerSegmentHitOptions = {},
  ): PickHit | null {
    if (objects.length === 0) return null
    const start = toVector3(from, this.segmentFrom)
    const end = toVector3(to, this.segmentTo)
    const direction = this.segmentDirection.subVectors(end, start)
    const length = direction.length()
    if (!(length > 0) || !Number.isFinite(length)) return null
    const requestedTolerance = Number(options.endTolerance)
    const endTolerance =
      Number.isFinite(requestedTolerance) && requestedTolerance > 0
        ? requestedTolerance
        : 0
    const far = length - endTolerance
    if (!(far > 0)) return null

    const candidates: THREE.Object3D[] = []
    for (const candidate of objects) {
      if (isObject3D(candidate)) candidates.push(candidate)
    }
    if (candidates.length === 0) return null

    const ray = this.segmentRaycaster.ray
    ray.origin.copy(start)
    ray.direction.copy(direction).normalize()
    this.segmentRaycaster.near = 0
    this.segmentRaycaster.far = far
    const hit = this.segmentRaycaster.intersectObjects(candidates, false)[0] ?? null
    return hit === null ? null : toPickHit(hit)
  }

  /**
   * provider 点选：逐个 provider 求交，再问它的 `resolve()`。
   *
   * 两条路径（语义一致，都是"最近命中优先"）：
   *  - provider 有 `bounds()`：先用射线 × AABB 粗筛出候选对象，只对候选
   *    `intersectObjects`。大模型（BIM 合并页 / 上千 CAD 体）靠这一步把
   *    三角形循环从"全量"压到"射线真的穿过的那几个"；
   *  - 没有 `bounds()`：保持旧路径，对 `pickables()` 全量求交（完全向后兼容）。
   *
   * provider 的 `resolve` 返回 `null` 表示"这个命中不是真实可选项"（例如拾取
   * 代理、填充面背后的辅助对象），继续看下一个命中/下一个 provider。
   */
  pickProviders(providers: readonly PickProvider[]): PickerProviderHit | null {
    for (const provider of providers) {
      const bounds = typeof provider.bounds === 'function' ? provider.bounds() : null
      let candidates: readonly THREE.Object3D[]
      if (Array.isArray(bounds)) {
        // bounds() 返回空数组 = 当前没有可拾取对象；连 raycast 都不发起。
        candidates = boundObjectsAlongRay(
          this.raycaster.ray,
          bounds,
          this.boundBox,
          this.boundPoint,
        )
      } else {
        const pickables: THREE.Object3D[] = []
        for (const candidate of provider.pickables()) {
          if (isObject3D(candidate)) pickables.push(candidate)
        }
        candidates = pickables
      }
      for (const intersection of this.intersectObjects(candidates, false)) {
        const hit = toPickHit(intersection)
        const selection = provider.resolve(hit)
        if (selection !== null) {
          return { providerId: provider.id, hit, selection }
        }
      }
    }
    return null
  }

  /**
   * provider 悬停：语义与点选相同，只是调用方按 80ms 节流并只读结果。
   *
   * 单列一个方法是为了让"hover 复用同一条拾取管线"成为可读的契约，而不是
   * 调用方各自复制一遍 `pickProviders`。
   */
  hoverProviders(providers: readonly PickProvider[]): PickerProviderHit | null {
    return this.pickProviders(providers)
  }

  /** 释放引用（不 dispose three 对象：它们归宿主/领域层）。 */
  dispose(): void {
    this.domElement = null
  }
}

/** `createPicker` 的便捷入口（与 `new Picker()` 等价）。 */
export function createPicker(options: PickerOptions): Picker {
  return new Picker(options)
}

/** three 的 `Intersection` → 契约里的 `PickHit`。 */
function toPickHit(intersection: THREE.Intersection): PickHit {
  // `faceIndex` 只在 Mesh 命中时由 three 给出（Points/Line 没有）；CAD 的
  // B-rep 面号要经它映射，所以按可选字段透传，结构对象级命中完全不受影响。
  const faceIndex = intersection.faceIndex
  return {
    object: intersection.object,
    point: [
      intersection.point.x,
      intersection.point.y,
      intersection.point.z,
    ],
    distance: intersection.distance,
    ...(typeof faceIndex === 'number' && Number.isInteger(faceIndex)
      ? { faceIndex }
      : {}),
  }
}
