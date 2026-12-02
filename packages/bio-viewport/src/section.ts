/**
 * 剖切 / 裁剪平面内核（Phase 3）。
 *
 * 三层职责：
 *
 *  1. **纯状态数学**（`createSectionState` / `sectionPlaneFromPlane` /
 *     `sectionOffsetLimits` / `sectionPlaneFromState`）：以"工作平面 + 偏移 +
 *     翻转"表达一刀剖切，`constant` 用 three `THREE.Plane` 口径
 *     （`distance = normal·point + constant`，负侧被裁掉）。不碰 three 对象，
 *     Node 里可直接断言；
 *  2. **生命周期**（`createSection`）：把状态落成 `THREE.Plane[]` + 剖切面
 *     示意对象（半透明矩形 + 边框），负责"启用 / 换方向 / 移位置 / 翻转 /
 *     关闭 / 释放"；
 *  3. **材质挂载**（`attach` / `applyMaterials`）：逐材质写 `clippingPlanes`
 *     （而不是 `renderer.clippingPlanes`），辅助物（网格 / 手柄 / 示意面）
 *     因此不会被一起裁掉。材质集合由领域层通过 `materials` 回调提供。
 *
 * 边界：只 import `three`。剖切面从哪里推导（结构没有剖切、CAD3D 由 CPlane
 * 推导）由领域层决定，内核只接收 `{origin, normal}`。
 */

import * as THREE from 'three'

/** 三元组（世界坐标，与领域层同单位）。 */
export type SectionVector3 = readonly [number, number, number]

/** 对话框允许的 offset 硬范围（米）；与 CAD3D 旧口径一致。 */
export const SECTION_OFFSET_LIMIT = 50

/** 剖切状态（**可变**：命令层保留 offset/flip，关闭后再次打开接着改）。 */
export interface SectionState {
  enabled: boolean
  /** 平面上一点（剖切面位置）。 */
  origin: SectionVector3
  /** 单位法向；裁剪保留 `normal·point + constant > 0` 一侧。 */
  normal: SectionVector3
  /** three `THREE.Plane` 的 constant 口径（由 origin/normal 反算）。 */
  constant: number
  /** 沿**未翻转**法向的偏移（米）。 */
  offset: number
  /** 是否翻转保留侧（只改法向，不移动平面）。 */
  flipped: boolean
}

/** 只读平面描述（工作平面 / CPlane 的最小字段）。 */
export interface SectionPlaneSource {
  readonly origin: readonly number[]
  readonly normal: readonly number[]
}

/** 缺省剖切状态：关闭、法向 +Z、原点在原点、offset 0。 */
export function createSectionState(): SectionState {
  return {
    enabled: false,
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    constant: 0,
    offset: 0,
    flipped: false,
  }
}

/** -0 归一成 0，避免状态栏/断言里出现 `-0`。 */
function cleanNumber(value: number): number {
  return Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value
}

function readVec3(value: unknown): SectionVector3 | null {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    const [x, y, z] = value
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [cleanNumber(x), cleanNumber(y), cleanNumber(z)]
  }
  if (value !== null && typeof value === 'object') {
    const record = value as { x?: unknown; y?: unknown; z?: unknown }
    const { x, y, z } = record
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return [cleanNumber(x as number), cleanNumber(y as number), cleanNumber(z as number)]
  }
  return null
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
}

/** 单位化；零长向量返回 `null`。 */
function unitOrNull(value: SectionVector3): SectionVector3 | null {
  const length = Math.hypot(value[0], value[1], value[2])
  if (!(length > 0) || !Number.isFinite(length)) return null
  return [value[0] / length, value[1] / length, value[2] / length]
}

/**
 * 由工作平面 + offset + flip 构造剖切面。
 *
 * offset 沿**未翻转**的平面法向平移：翻转只改变保留哪一侧，不改变切口位置。
 * `normal` 始终单位化；`constant = -(normal · origin)`，与 three.js 的
 * `Plane` 一致（负侧被裁掉）。畸形输入按 World XY 处理，不抛异常。
 */
export function sectionPlaneFromPlane(
  plane: SectionPlaneSource | null | undefined,
  offset: number,
  flipped: boolean,
): SectionState {
  const readOrigin =
    plane !== null && plane !== undefined ? readVec3(plane.origin) : null
  const readNormal =
    plane !== null && plane !== undefined ? readVec3(plane.normal) : null
  const origin = readOrigin ?? [0, 0, 0]
  const baseNormal =
    readNormal === null ? ([0, 0, 1] as const) : (unitOrNull(readNormal) ?? ([0, 0, 1] as const))
  const safeOffset = Number.isFinite(offset) ? offset : 0
  const position: SectionVector3 = [
    cleanNumber(origin[0] + baseNormal[0] * safeOffset),
    cleanNumber(origin[1] + baseNormal[1] * safeOffset),
    cleanNumber(origin[2] + baseNormal[2] * safeOffset),
  ]
  const isFlipped = flipped === true
  const normal: SectionVector3 = isFlipped
    ? [cleanNumber(-baseNormal[0]), cleanNumber(-baseNormal[1]), cleanNumber(-baseNormal[2])]
    : [
        cleanNumber(baseNormal[0]),
        cleanNumber(baseNormal[1]),
        cleanNumber(baseNormal[2]),
      ]
  return {
    enabled: true,
    origin: position,
    normal,
    constant: cleanNumber(-dot(normal, position)),
    offset: cleanNumber(safeOffset),
    flipped: isFlipped,
  }
}

/**
 * 直接由「方向（法向）+ 位置（平面上一点）」构造剖切状态。
 *
 * 这是"启用 / 方向 / 位置"的最小入口：给法向与原点即可，constant 自动反算。
 * 零长法向回退 `+Z`；位置坏值回退原点。
 */
export function sectionPlaneFromDirection(
  normal: unknown,
  position: unknown,
  options: { enabled?: boolean; offset?: number; flipped?: boolean } = {},
): SectionState {
  const direction = unitOrNull(readVec3(normal) ?? [0, 0, 1]) ?? [0, 0, 1]
  const origin = readVec3(position) ?? [0, 0, 0]
  const state = createSectionState()
  state.enabled = options.enabled !== false
  state.origin = origin
  state.normal = direction
  state.constant = cleanNumber(-dot(direction, origin))
  state.offset = Number.isFinite(options.offset) ? (options.offset as number) : 0
  state.flipped = options.flipped === true
  return state
}

/**
 * 归一化任意候选状态（对话框 / localStorage / 领域层快照）。
 *
 * 只信任 `enabled / origin / normal / offset / flipped`；`constant` 一律按
 * origin+normal 重算，避免两处口径漂移。坏值回退缺省状态，不抛异常。
 */
export function normalizeSectionState(value: unknown): SectionState {
  if (value === null || typeof value !== 'object') return createSectionState()
  const record = value as Partial<SectionState>
  const origin = readVec3(record.origin) ?? [0, 0, 0]
  const normal = unitOrNull(readVec3(record.normal) ?? [0, 0, 1]) ?? [0, 0, 1]
  const offset = Number.isFinite(record.offset) ? (record.offset as number) : 0
  return {
    enabled: record.enabled === true,
    origin,
    normal,
    constant: cleanNumber(-dot(normal, origin)),
    offset: cleanNumber(offset),
    flipped: record.flipped === true,
  }
}

/** 当前剖切面 → 材质裁剪平面数组；关闭/畸形返回空数组。 */
export function sectionPlanes(state: SectionState | null | undefined): THREE.Plane[] {
  const normalized = normalizeSectionState(state)
  if (!normalized.enabled) return []
  return [
    new THREE.Plane(
      new THREE.Vector3(normalized.normal[0], normalized.normal[1], normalized.normal[2]),
      normalized.constant,
    ),
  ]
}

/** 单个裁剪平面 → 纯描述（诊断用）。 */
export function sectionPlaneDescriptor(plane: THREE.Plane): {
  readonly normal: SectionVector3
  readonly constant: number
} {
  return { normal: [plane.normal.x, plane.normal.y, plane.normal.z], constant: plane.constant }
}

/**
 * 模型包围盒给出的"有效 offset 参考范围"。
 *
 * offset 是相对工作平面原点的位移；把包围盒半对角线当作模型尺度，超过它的
 * 偏移整刀都切在模型之外，所以用它做对话框提示与示意尺寸。结果截到
 * ±{@link SECTION_OFFSET_LIMIT} m，空/畸形包围盒直接给满量程。
 *
 * @param bounds `{min, max}`（数组或 `{x,y,z}`）；也接受 `THREE.Box3`
 */
export function sectionOffsetLimits(bounds: unknown): { min: number; max: number } {
  const full = { min: -SECTION_OFFSET_LIMIT, max: SECTION_OFFSET_LIMIT }
  let min: SectionVector3 | null = null
  let max: SectionVector3 | null = null
  if (bounds instanceof THREE.Box3) {
    if (bounds.isEmpty()) return full
    min = [bounds.min.x, bounds.min.y, bounds.min.z]
    max = [bounds.max.x, bounds.max.y, bounds.max.z]
  } else if (bounds !== null && typeof bounds === 'object') {
    const record = bounds as { min?: unknown; max?: unknown }
    min = readVec3(record.min)
    max = readVec3(record.max)
  }
  if (min === null || max === null) return full
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  if (size.some((value) => !Number.isFinite(value) || value < 0)) return full
  const diagonal = Math.hypot(size[0]!, size[1]!, size[2]!)
  if (!Number.isFinite(diagonal)) return full
  // 半对角线：中心在包围盒中心的模型沿任一方向最远约这么远。下限 0.5 m 让
  // 退化到点的模型仍有一个可操作的窄范围，而不是 min=max=0。
  const limit = Math.min(SECTION_OFFSET_LIMIT, Math.max(0.5, diagonal / 2))
  const rounded = Number(limit.toFixed(3))
  return { min: cleanNumber(-rounded), max: cleanNumber(rounded) }
}

/* ───────────────────────── 场景对象生命周期 ───────────────────────── */

/** 剖切面示意的配色（数值；领域层从 token 取后传入）。 */
export interface SectionColors {
  /** 半透明填充面颜色。 */
  readonly surface: number
  /** 边框虚线颜色。 */
  readonly border: number
}

/** 默认示意配色（与 CAD3D 旧 token 缺省色一致）。 */
export const DEFAULT_SECTION_COLORS: SectionColors = Object.freeze({
  surface: 0x5aa9ff,
  border: 0xffb454,
})

/** `createSection` 的参数。 */
export interface SectionOptions {
  /** 场景；传了就把示意面挂进去，`dispose`/关闭时摘掉。 */
  readonly scene?: THREE.Scene | null
  /** 需要挂/摘裁剪平面的材质来源（领域层遍历自己的组后返回）。 */
  readonly materials?: () => Iterable<THREE.Material | null | undefined>
  /** 是否画剖切面示意，默认 true。 */
  readonly helper?: boolean
  /** 示意面边长（世界单位），默认 20。 */
  readonly helperSize?: number
  /** 覆盖示意配色。 */
  readonly colors?: Partial<SectionColors>
  /** 初始状态；缺省关闭。 */
  readonly state?: SectionState | null
}

/** 剖切状态快照（验收脚本断言"材质真的挂了裁剪平面"）。 */
export interface SectionInfo {
  readonly enabled: boolean
  readonly origin: SectionVector3
  readonly normal: SectionVector3
  readonly constant: number
  readonly offset: number
  readonly flipped: boolean
  readonly planeCount: number
  /** 真的挂了裁剪平面的材质数。 */
  readonly clippedMaterialCount: number
  readonly helperVisible: boolean
  readonly disposed: boolean
}

/** 剖切句柄。 */
export interface ViewportSection {
  /** 当前裁剪平面（关闭时为空数组）。 */
  readonly planes: readonly THREE.Plane[]
  /** 当前状态副本（关闭时 enabled=false，保留 offset/flip）。 */
  readonly state: SectionState
  /** 应用完整状态：重算平面、重挂材质、重建示意面、返回诊断。 */
  apply(state: SectionState | null | undefined): SectionInfo
  /** 只开/关（保留 offset/flip 与方向）。 */
  setEnabled(enabled: boolean): SectionInfo
  /** 换方向（法向，自动单位化；同时反算 constant）。 */
  setDirection(normal: unknown): SectionInfo
  /** 移位置（平面上一点）。 */
  setPosition(position: unknown): SectionInfo
  /** 沿未 flip 法向偏移（米）。 */
  setOffset(offset: number): SectionInfo
  /** 翻转保留侧（只改法向，不移动平面）。 */
  flip(flipped: boolean): SectionInfo
  /** 新建材质创建时调用：立即挂上当前裁剪平面。 */
  attach(material: THREE.Material | null | undefined): void
  /** 把当前裁剪平面刷到 `materials` 回调给出的全部材质；返回材质数。 */
  applyMaterials(force?: boolean): number
  info(): SectionInfo
  /** 摘示意面、清 `clippingPlanes`、释放几何/材质；幂等。 */
  dispose(): void
}

/**
 * 创建剖切句柄。
 *
 * 生命周期：
 *  - `apply(state)`：状态 → `THREE.Plane[]` → 材质 → 示意面；
 *  - `attach(material)`：新材质（文档重建后）立即继承当前剖切；
 *  - `dispose()`：示意面释放、材质清空裁剪、内部状态复位；领域层材质不释放。
 */
export function createSection(options: SectionOptions = {}): ViewportSection {
  const materials = options.materials
  const helperEnabled = options.helper !== false
  const helperSize =
    Number.isFinite(options.helperSize) && (options.helperSize as number) > 0
      ? (options.helperSize as number)
      : 20
  const colors: SectionColors = { ...DEFAULT_SECTION_COLORS, ...options.colors }
  let scene = options.scene ?? null
  let state = normalizeSectionState(options.state)
  let planes: THREE.Plane[] = sectionPlanes(state)
  let helper: THREE.Group | null = null
  let disposed = false

  const disposeHelper = (): void => {
    if (helper === null) return
    scene?.remove(helper)
    helper.traverse((object) => {
      const mesh = object as THREE.Mesh | THREE.LineSegments
      mesh.geometry?.dispose?.()
      const material = mesh.material
      if (Array.isArray(material)) {
        for (const item of material) item?.dispose?.()
      } else {
        material?.dispose?.()
      }
    })
    helper.clear()
    helper = null
  }

  const rebuildHelper = (): void => {
    disposeHelper()
    if (!helperEnabled || scene === null || !state.enabled) return
    const geometry = new THREE.PlaneGeometry(helperSize, helperSize)
    const surfaceMaterial = new THREE.MeshBasicMaterial({
      color: colors.surface,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.07,
      depthWrite: false,
    })
    const mesh = new THREE.Mesh(geometry, surfaceMaterial)
    const borderGeometry = new THREE.EdgesGeometry(geometry)
    const borderMaterial = new THREE.LineBasicMaterial({
      color: colors.border,
      transparent: true,
      opacity: 0.55,
    })
    const border = new THREE.LineSegments(borderGeometry, borderMaterial)
    const group = new THREE.Group()
    group.name = 'bio-section-plane'
    group.renderOrder = 10
    group.add(mesh, border)
    group.position.set(state.origin[0], state.origin[1], state.origin[2])
    group.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(state.normal[0], state.normal[1], state.normal[2]).normalize(),
    )
    scene.add(group)
    helper = group
  }

  const countClipped = (): number => {
    if (materials === undefined) return 0
    let count = 0
    for (const material of materials()) {
      if (material === null || material === undefined) continue
      if (Array.isArray(material.clippingPlanes) && material.clippingPlanes.length > 0) count += 1
    }
    return count
  }

  const attach = (material: THREE.Material | null | undefined): void => {
    if (material === null || material === undefined) return
    material.clippingPlanes = planes.length > 0 ? planes : null
  }

  const applyMaterials = (force = false): number => {
    if (materials === undefined) return 0
    let count = 0
    for (const material of materials()) {
      if (material === null || material === undefined) continue
      attach(material)
      // 数量变化会改变着色器里的 NUM_CLIPPING_PLANES，必须重编译；
      // 同一数量的平面改变（换方向/移位置）不需要。
      if (force) material.needsUpdate = true
      count += 1
    }
    return count
  }

  const apply = (next: SectionState | null | undefined): SectionInfo => {
    if (disposed) return info()
    const previousCount = planes.length
    state = normalizeSectionState(next)
    planes = sectionPlanes(state)
    const countChanged = planes.length !== previousCount
    applyMaterials(countChanged)
    rebuildHelper()
    return info()
  }

  // 初始状态：挂材质、建示意面（关闭时不会建）。
  applyMaterials(true)
  rebuildHelper()

  const setEnabled = (enabled: boolean): SectionInfo => {
    state = { ...state, enabled: enabled === true }
    return apply(state)
  }

  const setDirection = (normal: unknown): SectionInfo => {
    const next = normalizeSectionState({ ...state, normal: normal as SectionVector3 })
    // 位置不变，只换法向 → constant 随 origin 重算。
    return apply(next)
  }

  const setPosition = (position: unknown): SectionInfo =>
    apply(normalizeSectionState({ ...state, origin: position as SectionVector3 }))

  /**
   * 沿**当前法向**移动 `offset - 当前 offset` 米（相对量）。
   *
   * 与 `sectionPlaneFromPlane(cplane, offset, flipped)` 的口径一致：从
   * 平面原点出发、沿未翻转法向偏移。只改 offset 元数据不会移动平面，
   * 移动的是 `origin`（因此 `constant` 同步重算）。
   */
  const setOffset = (offset: number): SectionInfo => {
    const next = Number.isFinite(offset) ? offset : state.offset
    const delta = next - state.offset
    // offset 沿**未翻转**法向：翻转只改保留侧，不该把偏移方向也翻过去。
    const sign = state.flipped ? -1 : 1
    const origin: SectionVector3 = [
      cleanNumber(state.origin[0] + state.normal[0] * delta * sign),
      cleanNumber(state.origin[1] + state.normal[1] * delta * sign),
      cleanNumber(state.origin[2] + state.normal[2] * delta * sign),
    ]
    return apply(normalizeSectionState({ ...state, origin, offset: next }))
  }

  /**
   * 翻转保留侧。
   *
   * 与 `sectionPlaneFromPlane` 的口径一致：只改法向（取反），**不移动平面**；
   * 状态里的 `flipped` 同时翻转。重复调用同一值不会把法向翻两次。
   */
  const flip = (flipped: boolean): SectionInfo => {
    const next = flipped === true
    if (next === state.flipped) return info()
    const normal: SectionVector3 = [
      cleanNumber(-state.normal[0]),
      cleanNumber(-state.normal[1]),
      cleanNumber(-state.normal[2]),
    ]
    return apply(normalizeSectionState({ ...state, normal, flipped: next }))
  }

  const info = (): SectionInfo => ({
    enabled: state.enabled,
    origin: [...state.origin] as SectionVector3,
    normal: [...state.normal] as SectionVector3,
    constant: state.constant,
    offset: state.offset,
    flipped: state.flipped,
    planeCount: planes.length,
    clippedMaterialCount: countClipped(),
    helperVisible: helper !== null,
    disposed,
  })

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    disposeHelper()
    // 先清掉材质上的裁剪平面，再复位状态。
    planes = []
    applyMaterials(true)
    state = createSectionState()
  }

  return {
    get planes() {
      return planes
    },
    get state(): SectionState {
      return {
        ...state,
        origin: [state.origin[0], state.origin[1], state.origin[2]],
        normal: [state.normal[0], state.normal[1], state.normal[2]],
      }
    },
    apply,
    setEnabled,
    setDirection,
    setPosition,
    setOffset,
    flip,
    attach,
    applyMaterials,
    info,
    dispose,
  }
}
