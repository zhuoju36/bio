/**
 * 网格 / 坐标轴内核（Phase 3）。
 *
 * 职责：
 *  - `gridLayout`：模型跨度 + 格距 → 网格布局（1→2→5→10 加粗，上限 divisions）。
 *    结构视口的工作平面网格、CAD3D 的 CPlane 网格共用同一份数学；
 *  - `buildGrid`：按布局生成**一张**顶点色 `LineSegments`（次格 / 主格 /
 *    u、v 轴各一色，一次 draw call），几何建在局部 XY 平面；
 *  - `buildAxes`：世界坐标轴（X 红 / Y 绿 / Z 蓝），同样是一次 draw call；
 *  - `createGrid`：场景对象的**生命周期**——挂进场景、改布局、显隐、摆位
 *    （位置 + 四元数）、只读诊断、释放。领域层只负责"网格摆到哪个平面、
 *    过渡怎么插值"，不再自己建几何 / 释放几何。
 *
 * 边界：本模块只 import `three`。颜色是数值（three 材质只吃数字），
 * 具体色值由领域层传（结构/ CAD 各自从 token 取），内核不读 CSS 变量。
 */

import * as THREE from 'three'

/** 三元组（世界坐标）。 */
export type GridVector3 = readonly [number, number, number]

/** 四元数（`[x, y, z, w]`）。 */
export type GridQuaternion = readonly [number, number, number, number]

/** 网格布局：`half` 是半边长，`cell` 是实际格距，`divisions` 是半边格数。 */
export interface GridLayout {
  readonly cell: number
  readonly half: number
  readonly divisions: number
}

/**
 * 网格布局：以 `spacing` 为基本格，模型太大时按 1→2→5→10… 加粗，
 * 让网格保持"看得清又不糊成一片"。
 *
 * 单位随调用方（结构视口用米）：`span` 是模型在平面里的跨度，`spacing` 是格距；
 * 返回值同单位。与 `workplane.js` 旧实现逐位一致（1 m 一格，过大才放粗）。
 *
 * @param span 模型在平面里的最大跨度
 * @param spacing 基本格距（与 `span` 同单位）
 * @param maxDivisions 半边长最多多少格（控制顶点数），默认 60
 */
export function gridLayout(span: number, spacing: number, maxDivisions = 60): GridLayout {
  const base = Number.isFinite(spacing) && spacing > 0 ? spacing : 1
  const limit =
    Number.isFinite(maxDivisions) && maxDivisions >= 4 ? Math.floor(maxDivisions) : 60
  const modelSpan = Number.isFinite(span) && span > 0 ? span : base * 8
  // 目标半边长取模型半跨的 0.8 倍（整张网格约为模型跨度 1.6 倍），
  // 边缘才不会正好切在构件上。
  const target = Math.max(modelSpan * 0.8, base * 4)
  const factors = [2, 2.5, 2]
  let cell = base
  let guard = 0
  while (target / cell > limit && guard < 64) {
    cell *= factors[guard % factors.length] ?? 1
    guard += 1
  }
  const divisions = Math.min(Math.max(Math.ceil(target / cell), 4), limit)
  return { cell, half: divisions * cell, divisions }
}

/**
 * 网格四类线的颜色（three 的十六进制数值）。
 *
 * 默认值来自结构视口的深色主题（次格最暗、主格稍亮、u 偏红 / v 偏绿）。
 * CAD3D 只区分"普通线 / 原点中线"时把 `minor = major = 普通色`、
 * `axisU = axisV = 中线色` 即可，不需要第二套实现。
 */
export interface GridColors {
  readonly minor: number
  readonly major: number
  readonly axisU: number
  readonly axisV: number
}

/** 结构视口默认网格配色（与 `scene.js` 旧 palette 数值一致）。 */
export const DEFAULT_GRID_COLORS: GridColors = Object.freeze({
  minor: 0x1a232c,
  major: 0x26313d,
  axisU: 0x7a4040,
  axisV: 0x3f6b4a,
})

/** `buildGrid` 的参数。 */
export interface GridBuildOptions {
  /** 网格布局；`divisions / cell` 非法时返回 `null`。 */
  readonly layout: GridLayout
  /** 覆盖部分颜色；缺省用 {@link DEFAULT_GRID_COLORS}。 */
  readonly colors?: Partial<GridColors>
  /** 每几条画一条主格线，默认 5；`0` 关闭主格（CAD3D 口径）。 */
  readonly majorEvery?: number
  /** 外部共享材质（顶点色）；缺省由内核创建并在释放时回收。 */
  readonly material?: THREE.Material
  /** 对象名，默认 `bio-viewport-grid`。 */
  readonly name?: string
}

/** 网格对象（`userData.workplaneGrid = true` 便于诊断/兼容旧断言）。 */
export interface GridBuildResult {
  readonly object: THREE.LineSegments
  /** 是否由内核创建材质（释放时只回收自己创建的）。 */
  readonly ownsMaterial: boolean
  /** 线段数（每条线两个顶点）。 */
  readonly segmentCount: number
}

/**
 * 按布局生成一张顶点色网格（局部 XY 平面，原点落在格点上）。
 *
 * 调用方负责用 `position` / `quaternion` 把它摆到工作平面；这样切平面时
 * 只改变换，几何仍是一张平面的，也便于做过渡。
 */
export function buildGrid(options: GridBuildOptions): GridBuildResult | null {
  const layout = options.layout
  const half = Number.isFinite(layout?.half) && layout.half > 0 ? layout.half : 0
  const cell = Number.isFinite(layout?.cell) && layout.cell > 0 ? layout.cell : 0
  if (!(half > 0) || !(cell > 0)) return null
  const divisions = Math.max(1, Math.round(half / cell))
  const colors: GridColors = { ...DEFAULT_GRID_COLORS, ...options.colors }
  const majorOption = options.majorEvery
  const majorEvery =
    typeof majorOption === 'number' && Number.isFinite(majorOption) && majorOption >= 0
      ? Math.floor(majorOption)
      : 5
  const colorCache = new Map<number, readonly [number, number, number]>()
  const colorOf = (hex: number): readonly [number, number, number] => {
    let color = colorCache.get(hex)
    if (color === undefined) {
      const parsed = new THREE.Color(hex)
      // BufferAttribute 的顶点色按**工作色彩空间**（线性）解释；`THREE.Color`
      // 已经把 sRGB 十六进制转好，直接取 r/g/b 才是对的。
      color = [parsed.r, parsed.g, parsed.b]
      colorCache.set(hex, color)
    }
    return color
  }

  const positions: number[] = []
  const vertexColors: number[] = []
  const pushLine = (a0: number, b0: number, a1: number, b1: number, hex: number): void => {
    const color = colorOf(hex)
    positions.push(a0, b0, 0, a1, b1, 0)
    vertexColors.push(color[0], color[1], color[2], color[0], color[1], color[2])
  }

  for (let index = -divisions; index <= divisions; index += 1) {
    const offset = index * cell
    const major = majorEvery > 0 && index % majorEvery === 0
    // 平行于 u 的线（b = offset）：b = 0 那条就是 u 轴。
    const colorU = index === 0 ? colors.axisU : major ? colors.major : colors.minor
    pushLine(-half, offset, half, offset, colorU)
    // 平行于 v 的线（a = offset）：a = 0 那条就是 v 轴。
    const colorV = index === 0 ? colors.axisV : major ? colors.major : colors.minor
    pushLine(offset, -half, offset, half, colorV)
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertexColors), 3))
  geometry.computeBoundingSphere()
  const ownsMaterial = options.material === undefined
  const material =
    options.material ??
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    })
  const object = new THREE.LineSegments(geometry, material)
  object.name = options.name ?? 'bio-viewport-grid'
  object.userData.workplaneGrid = true
  return { object, ownsMaterial, segmentCount: positions.length / 6 }
}

/* ───────────────────────── 世界坐标轴 ───────────────────────── */

/** 世界坐标轴的颜色（X 红 / Y 绿 / Z 蓝）。 */
export interface AxesColors {
  readonly x: number
  readonly y: number
  readonly z: number
}

/** 世界坐标轴默认配色（与结构/CAD 三维坐标轴 gizmo 同一套轴色）。 */
export const DEFAULT_AXES_COLORS: AxesColors = Object.freeze({
  x: 0xff5d5d,
  y: 0x6ee7a0,
  z: 0x5aa9ff,
})

/** `buildAxes` 的参数。 */
export interface AxesBuildOptions {
  /** 轴长（世界单位），默认 1。 */
  readonly size?: number
  /** 覆盖部分轴色。 */
  readonly colors?: Partial<AxesColors>
  /** 是否同时画负半轴，默认 false（与 `THREE.AxesHelper` 一致）。 */
  readonly negative?: boolean
  /** 线段宽度提示（WebGL 大多忽略），默认 1。 */
  readonly linewidth?: number
  /** 对象名，默认 `bio-viewport-axes`。 */
  readonly name?: string
}

/**
 * 世界坐标轴：三条带顶点色的线段（一次 draw call）。
 *
 * 坐标轴是场景参考物，不参与拾取；调用方自己决定是否/何时挂进场景。
 */
export function buildAxes(options: AxesBuildOptions = {}): THREE.LineSegments {
  const size = Number.isFinite(options.size) && (options.size as number) > 0 ? (options.size as number) : 1
  const colors: AxesColors = { ...DEFAULT_AXES_COLORS, ...options.colors }
  const negative = options.negative === true
  const start = negative ? -size : 0
  const positions = [
    start, 0, 0, size, 0, 0,
    0, start, 0, 0, size, 0,
    0, 0, start, 0, 0, size,
  ]
  const vertexColors: number[] = []
  for (const hex of [colors.x, colors.y, colors.z]) {
    const color = new THREE.Color(hex)
    vertexColors.push(color.r, color.g, color.b, color.r, color.g, color.b)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vertexColors), 3))
  geometry.computeBoundingSphere()
  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
  })
  const object = new THREE.LineSegments(geometry, material)
  object.name = options.name ?? 'bio-viewport-axes'
  object.userData.viewportAxes = true
  return object
}

/* ───────────────────────── 场景对象生命周期 ───────────────────────── */

/** `createGrid` 的参数。 */
export interface ViewportGridOptions {
  /** 场景；传了就立即挂上，`dispose` 时摘掉。 */
  readonly scene?: THREE.Scene | null
  /** 初始布局；`null` 表示先不建几何（`setLayout` 后再建）。 */
  readonly layout?: GridLayout | null
  readonly colors?: Partial<GridColors>
  readonly majorEvery?: number
  /** 外部共享材质（顶点色）；缺省由内核创建并回收。 */
  readonly material?: THREE.Material
  /** 初始可见性，默认 true。 */
  readonly visible?: boolean
  /** 是否附带世界坐标轴，默认 false（结构/CAD 的网格都没有世界轴）。 */
  readonly axes?: boolean
  readonly axesSize?: number
  readonly axesColors?: Partial<AxesColors>
  readonly name?: string
}

/** 网格的只读诊断快照。 */
export interface ViewportGridInfo {
  readonly present: boolean
  readonly visible: boolean
  /** 几何代数：只有真正重建几何才 +1（显隐/摆位不算）。 */
  readonly generation: number
  readonly cell: number | null
  readonly half: number | null
  readonly divisions: number | null
  readonly segmentCount: number
  readonly axes: boolean
  /** 场景里的子对象数（网格线 + 可选的坐标轴）。 */
  readonly objectCount: number
  readonly name: string | null
  /** 根对象当前位置（摆到哪个平面上）。 */
  readonly position: GridVector3
  /** 根对象当前朝向（局部 XY → 世界）。 */
  readonly quaternion: GridQuaternion
  readonly disposed: boolean
}

/** 网格句柄：`object` 交给调用方摆位/插值，其余走方法。 */
export interface ViewportGrid {
  /** 场景里的根对象（`Group`）；`position` / `quaternion` 由调用方写。 */
  readonly object: THREE.Group
  /** 网格线对象（没有几何时为 `null`）。 */
  readonly lines: THREE.LineSegments | null
  /** 坐标轴对象（未启用为 `null`）。 */
  readonly axes: THREE.LineSegments | null
  /** 换布局并重建几何；`null` = 清空几何。返回是否真的建了。 */
  setLayout(layout: GridLayout | null): boolean
  /** 只改 `visible`，不重建几何（与领域"显示/隐藏网格"开关同一语义）。 */
  setVisible(visible: boolean): boolean
  /** 摆位；`null` 表示不改该项。 */
  setTransform(position?: GridVector3 | null, quaternion?: GridQuaternion | null): void
  info(): ViewportGridInfo
  /** 从场景摘掉并释放几何/自有材质；幂等。 */
  dispose(): void
}

/**
 * 创建一张可复用的网格对象。
 *
 * 生命周期约定：
 *  - 建：给定 `scene` 立即挂上；给 `layout` 立即建几何；
 *  - 改布局：`setLayout()` 只重建几何，保留位置/朝向/显隐；
 *  - 显隐：`setVisible()` 只改 `visible`；
 *  - 释放：`dispose()` 摘场景、释放几何与**内核自己创建**的材质；外部传入
 *    的共享材质不释放（结构视口的 palette 材质跨重建复用）。
 */
export function createGrid(options: ViewportGridOptions = {}): ViewportGrid {
  const root = new THREE.Group()
  root.name = options.name ?? 'bio-viewport-grid'
  const material = options.material
  const visible = options.visible !== false
  root.visible = visible
  let scene = options.scene ?? null
  let lines: THREE.LineSegments | null = null
  let axes: THREE.LineSegments | null = null
  let ownsMaterial = material === undefined
  let generation = 0
  let cell: number | null = null
  let half: number | null = null
  let divisions: number | null = null
  let segmentCount = 0
  let disposed = false

  const disposeMaterial = (material: THREE.Material | THREE.Material[]): void => {
    if (Array.isArray(material)) {
      for (const item of material) item.dispose()
      return
    }
    material.dispose()
  }

  const disposeLines = (): void => {
    if (lines === null) return
    root.remove(lines)
    lines.geometry.dispose()
    if (ownsMaterial) disposeMaterial(lines.material)
    lines = null
    cell = null
    half = null
    divisions = null
    segmentCount = 0
  }

  if (options.axes === true) {
    axes = buildAxes({
      size: options.axesSize ?? 1,
      ...(options.axesColors === undefined ? {} : { colors: options.axesColors }),
    })
    root.add(axes)
  }

  const setLayout = (layout: GridLayout | null): boolean => {
    if (disposed) return false
    disposeLines()
    if (layout === null) return false
    const built = buildGrid({
      layout,
      ...(options.colors === undefined ? {} : { colors: options.colors }),
      ...(options.majorEvery === undefined ? {} : { majorEvery: options.majorEvery }),
      ...(material === undefined ? {} : { material }),
      ...(options.name === undefined ? {} : { name: options.name }),
    })
    if (built === null) return false
    lines = built.object
    ownsMaterial = built.ownsMaterial
    cell = layout.cell
    half = layout.half
    divisions = layout.divisions
    segmentCount = built.segmentCount
    generation += 1
    root.add(built.object)
    return true
  }

  if (options.layout !== undefined && options.layout !== null) setLayout(options.layout)
  if (scene !== null) scene.add(root)

  const setVisible = (next: boolean): boolean => {
    if (disposed) return false
    root.visible = next !== false
    return root.visible
  }

  const setTransform = (
    position?: GridVector3 | null,
    quaternion?: GridQuaternion | null,
  ): void => {
    if (disposed) return
    if (Array.isArray(position) && position.length >= 3) {
      const [x, y, z] = position
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        root.position.set(x, y, z)
      }
    }
    if (Array.isArray(quaternion) && quaternion.length >= 4) {
      const [x, y, z, w] = quaternion
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(z) &&
        Number.isFinite(w)
      ) {
        root.quaternion.set(x, y, z, w)
      }
    }
  }

  const info = (): ViewportGridInfo => ({
    present: lines !== null,
    visible: root.visible,
    generation,
    cell,
    half,
    divisions,
    segmentCount,
    axes: axes !== null,
    objectCount: root.children.length,
    name: root.name === '' ? null : root.name,
    position: [root.position.x, root.position.y, root.position.z],
    quaternion: [
      root.quaternion.x,
      root.quaternion.y,
      root.quaternion.z,
      root.quaternion.w,
    ],
    disposed,
  })

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    scene?.remove(root)
    scene = null
    disposeLines()
    if (axes !== null) {
      root.remove(axes)
      axes.geometry.dispose()
      disposeMaterial(axes.material)
      axes = null
    }
    root.clear()
  }

  return {
    object: root,
    get lines() {
      return lines
    },
    get axes() {
      return axes
    },
    setLayout,
    setVisible,
    setTransform,
    info,
    dispose,
  }
}
