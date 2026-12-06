/**
 * 中性 B-Rep 的 TS 契约（对应 geom-rs `geom-core` schema v1）。
 *
 * 与 `geom-rs/docs/schema.md` 逐字段对齐：扁平数组 + 索引（surfaces/curves/
 * trims/loops/faces/edges/vertices/shells），字段一律 camelCase。这里只描述
 * 数据形状，不做求值；校验、序列化与 3dm sidecar 互转分别在
 * `validate.ts`、`document.ts`、`three-dm.ts`。
 *
 * 为什么单独成包：`bio-geo` 是文档层（kind/id/layer/style），中性 B-Rep 是
 * 几何内核与 3dm sidecar 的共同交换格式；把几何结构放在文档层会让内核侧
 * 反向依赖文档 API。`bio-geom` 零依赖，两端都能用。
 */

/** 三维点/向量（米）。 */
export type Vec3 = readonly [number, number, number]

/** 二维参数点（trim 的 (u,v)）。 */
export type Vec2 = readonly [number, number]

/** 环类型：outer（外环，每面唯一）/ inner（内环/洞）。 */
export type LoopKind = 'outer' | 'inner'

/**
 * 曲线：以 `kind` 区分。中性层统一成 3D 结构，2D trim 曲线 `z = 0`。
 *
 * R3 起 `line`/`arc`/`ellipse`/`polyline` 都是**一等类型**（与 geom-rs
 * `Curve` 变体一一对应）；只有无法精确识别的曲线才落成 `nurbs`。
 */
export type BioGeomCurve =
  | BioGeomLineCurve
  | BioGeomArcCurve
  | BioGeomEllipseCurve
  | BioGeomPolylineCurve
  | BioGeomNurbsCurve

/**
 * 直线段。
 *
 * `reversed` 表示**使用方向**与几何自然方向相反，不改变曲线自身参数化；
 * 消费方导出/回写时按该标志交换起止点。
 */
export interface BioGeomLineCurve {
  readonly kind: 'line'
  readonly start: Vec3
  readonly end: Vec3
  readonly reversed?: boolean
}

/** 圆弧：角度为弧度，平面由 `normal` 与 `xAxis` 确定（`y = normal × xAxis`）。 */
export interface BioGeomArcCurve {
  readonly kind: 'arc'
  readonly center: Vec3
  readonly radius: number
  readonly normal: Vec3
  readonly xAxis: Vec3
  readonly startAngle: number
  readonly endAngle: number
  readonly reversed?: boolean
}

/**
 * 椭圆 / 椭圆弧（R3）。
 *
 * B-Rep 的 3D 边和 2D pcurve 都可能落在椭圆上（Rhino 的圆孔/椭圆孔 trim）。
 * 与 geom-rs `Curve::Ellipse` / 文档层 `GeoEllipseCurveShape` 同口径：
 * `xAxis` 是**长轴方向**（单位向量），角度绕 `normal` 逆时针；整椭圆是
 * `[0, 2π)`。2D 时 `normal` 恒为 +Z、点为 (u, v)。
 */
export interface BioGeomEllipseCurve {
  readonly kind: 'ellipse'
  readonly center: Vec3
  readonly normal: Vec3
  readonly xAxis: Vec3
  readonly majorRadius: number
  readonly minorRadius: number
  readonly startAngle: number
  readonly endAngle: number
  readonly reversed?: boolean
}

/** 折线。 */
export interface BioGeomPolylineCurve {
  readonly kind: 'polyline'
  readonly points: readonly Vec3[]
  readonly closed: boolean
  readonly reversed?: boolean
}

/**
 * 真 NURBS 曲线。
 *
 * `knots` 是**完整**结点向量（长度 = 控制点数 + degree + 1），不是
 * distinct + multiplicities 压缩形式；3dm sidecar 的压缩形式由
 * `three-dm.ts` 展开/压缩。`controlPoints` 是**欧氏坐标**；`weights` 仅在
 * `rational === true` 时存在（3dm sidecar 的齐次极点在导入时已除以权）。
 */
export interface BioGeomNurbsCurve {
  readonly kind: 'nurbs'
  readonly degree: number
  readonly knots: readonly number[]
  readonly controlPoints: readonly Vec3[]
  readonly weights?: readonly number[]
  readonly rational: boolean
  readonly closed: boolean
  readonly periodic: boolean
  readonly reversed?: boolean
}

/** 曲面：以 `kind` 区分。3dm sidecar 实际只产出 plane / nurbs / revolution / extrusion。 */
export type BioGeomSurface =
  | BioGeomPlaneSurface
  | BioGeomCylinderSurface
  | BioGeomConeSurface
  | BioGeomSphereSurface
  | BioGeomTorusSurface
  | BioGeomNurbsSurface
  | BioGeomRevolutionSurface
  | BioGeomExtrusionSurface

/** 平面：`origin + u*xAxis + v*yAxis`，`yAxis = normal × xAxis`。 */
export interface BioGeomPlaneSurface {
  readonly kind: 'plane'
  readonly origin: Vec3
  readonly normal: Vec3
  readonly xAxis: Vec3
}

/** 无限圆柱：`origin` 为轴上一点，`axis` 为单位轴。 */
export interface BioGeomCylinderSurface {
  readonly kind: 'cylinder'
  readonly origin: Vec3
  readonly axis: Vec3
  readonly xAxis: Vec3
  readonly radius: number
}

/** 圆锥：`apex` 为顶点，`axis` 为从顶点向外的轴，`halfAngle` 为半顶角（弧度）。 */
export interface BioGeomConeSurface {
  readonly kind: 'cone'
  readonly apex: Vec3
  readonly axis: Vec3
  readonly xAxis: Vec3
  readonly halfAngle: number
}

/** 球。 */
export interface BioGeomSphereSurface {
  readonly kind: 'sphere'
  readonly center: Vec3
  readonly radius: number
}

/** 圆环。 */
export interface BioGeomTorusSurface {
  readonly kind: 'torus'
  readonly center: Vec3
  readonly axis: Vec3
  readonly xAxis: Vec3
  readonly majorRadius: number
  readonly minorRadius: number
}

/** NURBS 曲面（张量积）；`controlPoints[u][v]` 行优先，欧氏坐标。 */
export interface BioGeomNurbsSurface {
  readonly kind: 'nurbs'
  readonly degreeU: number
  readonly degreeV: number
  readonly knotsU: readonly number[]
  readonly knotsV: readonly number[]
  readonly controlPoints: readonly (readonly Vec3[])[]
  readonly weights?: readonly (readonly number[])[]
  readonly rational: boolean
  readonly periodicU: boolean
  readonly periodicV: boolean
}

/** 旋转曲面（3dm sidecar 适配变体，原样保留以便无损 round-trip）。 */
export interface BioGeomRevolutionSurface {
  readonly kind: 'revolution'
  readonly curve: BioGeomCurve
  readonly axisOrigin: Vec3
  readonly axisDirection: Vec3
}

/** 线性拉伸曲面（3dm sidecar 适配变体）。 */
export interface BioGeomExtrusionSurface {
  readonly kind: 'extrusion'
  readonly profile: BioGeomCurve
  readonly vector: Vec3
}

/**
 * 一条 trim：2D 参数曲线、3D 边曲线、所属 edge 与使用方向。
 *
 * `reversed` 是**相对曲线参数方向**（neutral 口径）；3dm sidecar 的
 * `topology.trims[].reversed` 是相对 edge 方向（`m_bRev3d`），互转时异或
 * `edge.domain` 是否递减。
 */
export interface BioGeomTrim {
  /** `curves` 表下标，2D (u,v) 参数曲线。 */
  readonly curve2d?: number
  /** `curves` 表下标，3D 边曲线（完整拓扑里等于 `edges[edge].curve`）。 */
  readonly curve3d?: number
  /** `edges` 表下标；旧 faces-only 行不填。 */
  readonly edge?: number
  readonly reversed: boolean
  readonly tolerance: number
  /** 3dm 旧行提供的 3D 端点；完整拓扑行不带端点。 */
  readonly start?: Vec3
  readonly end?: Vec3
}

/** 环：引用若干 trim（顺序即环的走向）。 */
export interface BioGeomLoop {
  readonly kind: LoopKind
  readonly trims: readonly number[]
}

/** 面：一张曲面 + 若干环。 */
export interface BioGeomFace {
  readonly surface: number
  readonly loops: readonly number[]
  readonly reversed: boolean
}

/** 边：一条 3D 曲线 + 可选起止顶点。 */
export interface BioGeomEdge {
  readonly curve: number
  readonly vertexStart?: number
  readonly vertexEnd?: number
  readonly tolerance: number
  /**
   * 边在曲线参数空间的区间，**按 edge 自身方向排列**：递增表示与曲线参数
   * 同向，递减表示反向。
   */
  readonly domain?: readonly [number, number]
}

/** 顶点。 */
export interface BioGeomVertex {
  readonly point: Vec3
  readonly tolerance: number
}

/** 壳：一组通过共享边连通的面；`closed` 由上游（3dm）提供。 */
export interface BioGeomShell {
  readonly faces: readonly number[]
  readonly closed: boolean
}

/** Brep 级标志。 */
export interface BioGeomBrepFlags {
  readonly solid: boolean
  readonly closed: boolean
  /** 是否有完整 edges/vertices/shells；旧 3dm 行为 false。 */
  readonly topologyComplete: boolean
  /** 上游未提供时缺省（不猜）。 */
  readonly periodicU?: boolean
  readonly periodicV?: boolean
}

/** 中性 B-Rep：拓扑采用扁平数组 + 索引，与 ON_Brep 的 m_S/m_C/m_T/m_L/m_F/m_E/m_V 一致。 */
export interface BioGeomBrep {
  readonly surfaces: readonly BioGeomSurface[]
  readonly curves: readonly BioGeomCurve[]
  readonly trims: readonly BioGeomTrim[]
  readonly loops: readonly BioGeomLoop[]
  readonly faces: readonly BioGeomFace[]
  readonly edges: readonly BioGeomEdge[]
  readonly vertices: readonly BioGeomVertex[]
  /** 空表不序列化（保持旧 JSON 不变）。 */
  readonly shells: readonly BioGeomShell[]
  readonly tolerance: number
  readonly flags: BioGeomBrepFlags
}

/** 中性文档格式号（与 geom-core 一致；不匹配报 unknown-format）。 */
export const BIO_GEOM_FORMAT = 'bio-geom'
/** 中性文档版本（与 geom-core 一致；升级时两端一起改）。 */
export const BIO_GEOM_VERSION = 1

/** 单个 Brep 的中性文档包装。 */
export interface BioGeomDocument {
  readonly format: typeof BIO_GEOM_FORMAT
  readonly version: typeof BIO_GEOM_VERSION
  readonly brep: BioGeomBrep
}

/** 索引计数摘要（属性面板/验收断言用）。 */
export interface BioGeomCounts {
  readonly surfaces: number
  readonly curves: number
  readonly trims: number
  readonly loops: number
  readonly faces: number
  readonly edges: number
  readonly vertices: number
  readonly shells: number
}

/** 轴对齐包围盒（米）。 */
export interface BioGeomBounds {
  readonly min: Vec3
  readonly max: Vec3
}
