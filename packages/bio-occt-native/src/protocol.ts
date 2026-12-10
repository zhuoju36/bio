/**
 * 原生 OCCT sidecar 的 **NDJSON 线协议**（K2）。
 *
 * ## 形态
 *
 * 一个长驻子进程，stdin/stdout 各一行一条 JSON（NDJSON）：
 *
 * ```text
 * 客户端 ──{"id":1,"method":"handshake","params":{}}──▶ sidecar
 * 客户端 ◀──{"id":1,"ok":true,"result":{…}}────────────── sidecar
 * ```
 *
 * 为什么是 NDJSON + 进程内句柄，而不是 HTTP / 本地 socket：
 *
 *  - 与 `solve-sidecar` 同一套"子进程边界"语义，原生 Rust / 远程进程可以复用；
 *  - 只走 stdio，**不监听任何端口**，默认没有网络攻击面；
 *  - 句柄（session / shape）留在 sidecar 进程内，JSON 只传几何结果，避免每次
 *    调用都把整张 B-Rep 序列化过去（K2 的最小几何够用，K3 可扩展）。
 *
 * ## 严格校验
 *
 * sidecar 是**另一个程序**的边界（将来可能被替换成别的实现），所以每条入站行
 * 都经过结构校验：畸形 JSON、未知消息、缺字段、超长行都变成可操作的
 * `NativeOcctSidecarError`，而不是让客户端读到半截对象再在别处 TypeError。
 *
 * 数值用普通 JSON number；`NaN` / `±Infinity` 在协议里**非法**（几何结果不应
 * 出现，出现即视为 sidecar 缺陷），客户端直接报协议错误。
 *
 * ## 版本
 *
 * {@link NATIVE_SIDECAR_PROTOCOL_VERSION} 是线协议版本，握手时双方必须相等；
 * 不等于就拒绝启动（K3 换协议时宁可明确失败，也不要按旧字段猜）。
 */

import { messageOf, OCCT_BREP_CODEC } from '@building-in-one/bio-solid'
import type {
  GeoBrepCodec,
  MassProperties,
  MeshData,
  MeshEdge,
  RayHit,
  SolidBBox,
  Vec3,
} from '@building-in-one/bio-solid'

import { NativeOcctSidecarError } from './errors.ts'
import { NATIVE_SIDECAR_PROTOCOL_VERSION } from './protocol-version.ts'

/**
 * 线协议版本（握手不一致直接失败）。
 *
 * 常量本体在 `protocol-version.ts`：发布打包脚本要在没有 `dist/` 的机器上
 * 读取同一个值，不能依赖本模块（本模块 import 了 `bio-solid`）。这里再导出
 * 一次，保持 `@building-in-one/bio-occt-native` 的公开出口不变。
 */
export { NATIVE_SIDECAR_PROTOCOL_VERSION } from './protocol-version.ts'

/**
 * 单行上限（字符数）。64 M 与 `solve-sidecar` 同口径：足够放下大网格，
 * 但能挡住"对端 bug 把客户端内存吃满"。
 */
export const NATIVE_SIDECAR_MAX_LINE_CHARS = 64 * 1024 * 1024

/** 单次调用缺省超时（毫秒）。OCCT 同步计算无法协作取消，超时只能杀进程。 */
export const NATIVE_SIDECAR_DEFAULT_TIMEOUT_MS = 30_000

/** 启动 + 握手缺省超时（毫秒）。原生库加载比 wasm 快，10 秒足够。 */
export const NATIVE_SIDECAR_DEFAULT_STARTUP_TIMEOUT_MS = 10_000

/** 协议方法名（K2 最小闭环）。 */
export const NATIVE_SIDECAR_METHODS = [
  'handshake',
  'shutdown',
  'createSession',
  'disposeSession',
  'disposeShape',
  'disposeSurface',
  'status',
  'tessellateBox',
  'tessellateSphere',
  'filletBox',
  'createBsplineSurface',
  'readSurfaceControlNet',
  'setSurfacePole',
  'rebuildFace',
  'meshToBrep',
  'importBrepJson',
  'filletBrepEdges',
  'untrimBrepFace',
  'blendBrepEdges',
  'blendBrepSurfaces',
  'networkSurface',
  'matchSurface',
  'createBody',
  'booleanBody',
  'transformBody',
  'tessellateBody',
  'queryBody',
  'disposeBody',
  'importBody',
  'exportBody',
] as const
export type NativeSidecarMethod = (typeof NATIVE_SIDECAR_METHODS)[number]

/**
 * MeshToNURBS 输入三角形上限（P262）。
 *
 * 与 sidecar 的 `kMaxMeshToBrepTriangles` 同值：客户端提前拒绝能给出更早的
 * 可读错误；sidecar 仍会再判一次（它才是资源上限的权威）。**它不是可落库
 * 上限**——P259 的 `brep.dataBase64` 上限是 8 MB，不合并共面的网格约 5,500 三角
 * 就到顶，见 `docs/p262-mesh-to-nurbs.md`。
 */
export const NATIVE_SIDECAR_MAX_MESH_TO_BREP_TRIANGLES = 10_000

/**
 * 曲线网单条曲线的采样点上限（P274）。
 *
 * 与 sidecar 的 `kMaxNetworkCurvePoints` 同值：插值曲线是稠密求解，客户端
 * 先拒绝能给出更早的可读错误；sidecar 仍会再判一次。建筑边界曲线的采样点
 * 通常远小于 5000。
 */
export const NATIVE_SIDECAR_MAX_NETWORK_CURVE_POINTS = 5000

/**
 * 单次 BRep 响应的字节上限（32 MB）。
 *
 * 这是**协议层**上限：sidecar 在 10,000 三角时约写 10 MB 文本，编码成 base64
 * 约 14 MB，仍在 64 M 字符的单行预算内。文档层 `polysurface.brep.dataBase64` 的
 * 8 MB 上限更严，两者不要混为一谈。
 */
export const NATIVE_MESH_BREP_MAX_BYTES = 32 * 1024 * 1024

/**
 * STL 导出三角形上限（P322）：与 sidecar 的 `kMaxStlExportTriangles` 同值。
 *
 * 二进制 STL 每三角 50 B，base64 后约 4/3；900,000 三角 ≈ 60 M 字符，给 64 Mi
 * 协议单行留出 7 M 字符余量。`exportBody(..., 'stl')` 可以传更低的
 * `maxTriangles`（例如 UI 想更早挡住大导出），但不能高于本值。
 */
export const NATIVE_SIDECAR_MAX_STL_EXPORT_TRIANGLES = 900_000

/**
 * body 导入字节上限（32 MiB，编码成 base64 约 43 MiB 字符）。
 *
 * 仍然低于单行 64 M 字符预算；BREP 是文本，正常零件远小于这个值。上限的
 * 意义是挡住"把整个外部文件塞进一行 JSON"的误用，而不是产品级导入预算。
 */
export const NATIVE_BODY_IMPORT_MAX_BYTES = 32 * 1024 * 1024

/**
 * sidecar 自报能力（K3）。
 *
 * 能力项分三层：
 *  - 传输/最小几何（status、tessellateBox…）；
 *  - 完整 `SolidKernel` 核心（`bodyCreate` / `bodyBoolean` / …）；
 *  - 交换格式（BREP/STL 可用；STEP/IGES 在最小构建里明确 false）。
 *
 * 旧 sidecar 不报 K3 新增项时按 false 处理：协议信封不变，客户端在调用前
 * 就报 `sidecar-capability-missing`，不会把未知方法发过去。
 */
export interface NativeSidecarCapabilities {
  readonly status: boolean
  readonly tessellateBox: boolean
  readonly tessellateSphere: boolean
  readonly filletBox: boolean
  readonly createBsplineSurface: boolean
  readonly readSurfaceControlNet: boolean
  readonly setSurfacePole: boolean
  readonly rebuildFace: boolean
  readonly brepImport: boolean
  /** BREP 文本导出（`BRepTools::Write`，不依赖 DataExchange）。 */
  readonly brepExport: boolean
  /** 二进制 STL 导出（由 BRepMesh 三角化直接写）。 */
  readonly stlExport: boolean
  /**
   * 3dm Brep 描述 → 精确 B-Rep 快照（P362，`importBrepJson`）。
   *
   * 与 `brepImport`（BRep 文本字节）不同：输入是 {faces:[...]} 的曲面/trim
   * JSON，由 3dm sidecar 从 ON_Brep 抽出。缺失按 false 处理：旧 sidecar 没有
   * 该方法，`bio-3dm-native` 会跳过 Brep 并给出明确原因。
   */
  readonly importBrepJson: boolean
  /** STEP/IGES 属于 DataExchange；最小构建没编，明确 false。 */
  readonly stepImport: boolean
  readonly igesImport: boolean
  readonly stepExport: boolean
  readonly igesExport: boolean
  /**
   * 三角网格 → 多面 B-Rep（P262）。缺失按 false 处理：能力项是加法，
   * 旧 sidecar 不需要为此改协议版本；客户端在调用前就报
   * `sidecar-capability-missing`，不会发出未知方法。
   */
  readonly meshToBrep: boolean
  /**
   * 任意 B-Rep 的**选定边倒圆角**（P269，FilletEdge）。
   *
   * 与 `filletBox` 不同：本项接受 BRep 字节 + 边号/全选 + 半径，结果返回完整
   * 新 BRep 快照（`topology`/`mesh`/`area`/`valid`），供 polysurface 写回。
   * 缺失按 false 处理（旧 sidecar 没有该方法）。
   */
  readonly filletBrepEdges: boolean
  /**
   * B-Rep **单张面的反修剪**（P307，Untrim 面）。
   *
   * 与 `rebuildFace`（K3，控制网语义"从未修剪曲面重建面"）是两件事：本项
   * 接受 BRep 字节 + 0 基面号，取该面底层 B 样条曲面（`BRep_Tool::Surface`），
   * 用 `BRepBuilderAPI_MakeFace` 按自然参数域重建，再用 `BRepTools_ReShape`
   * 替换单面并尽量缝合；结果返回完整新快照供 polysurface 写回。缺失按 false
   * 处理（旧 sidecar 没有该方法）。
   */
  readonly untrimBrepFace: boolean
  /**
   * 边混接（P305，BlendEdge）：`BRepFilletAPI_MakeFillet` 的变半径/两端不同
   * 半径与 G1/G2 内部连续性。缺失按 false 处理。
   */
  readonly blendBrepEdges: boolean
  /**
   * 面混接（P305，Surface Blend）：两条开放边界边之间的 G0/G1 过渡面，
   * 由 `BRepOffsetAPI_MakeFilling` 真正计算。缺失按 false 处理。
   */
  readonly blendBrepSurfaces: boolean
  /**
   * 2–4 条曲线的曲线网建面（P274，NetworkSrf）。
   *
   * 输入是 U/V 两组折线（2–4 条）；sidecar 用 `GeomFill_NSections`（2 条）
   * / `GeomFill_ConstrainedFilling`（3–4 条）生成 B 样条面，返回完整 BRep
   * 快照。缺失按 false 处理：旧 sidecar 没有该方法，客户端在调用前就报
   * `sidecar-capability-missing`，不会发未知方法。
   */
  readonly networkSurface: boolean
  /**
   * 两张非有理 B 样条面的边界匹配（P306，MatchSrf）。
   *
   * 输入是两侧控制网 + 边界侧（u0/u1/v0/v1）+ 连续级别（G0/G1/G2）；sidecar
   * 只做**可精确匹配**的范围（沿边/跨边界同规格），返回匹配后的极点、BRep
   * 快照与实测偏差。缺失按 false 处理（旧 sidecar 没有该方法）。
   */
  readonly matchSurface: boolean
  /** `SolidKernel` 的 body 构造/布尔/变换/网格/查询/dispose 是否已绑定。 */
  readonly bodyCreate: boolean
  readonly bodyBoolean: boolean
  readonly bodyTransform: boolean
  readonly bodyTessellate: boolean
  readonly bodyQuery: boolean
  readonly bodyDispose: boolean
  /** 完整 `SolidKernel` 核心契约是否已绑定（K2 恒 false，K3 起 true）。 */
  readonly solidKernel: boolean
}

/** sidecar 自报资源上限（客户端据此给出可读错误，不靠猜）。 */
export interface NativeSidecarLimits {
  readonly maxSessions: number
  readonly maxShapesPerSession: number
  readonly maxLineChars: number
  readonly maxTriangles: number
}

/** 握手结果。 */
export interface NativeSidecarHandshake {
  readonly protocolVersion: number
  /** OCCT 构建标识，例如 `7.9.1`。 */
  readonly occtVersion: string
  /** sidecar 进程 pid（诊断 / 测试）。 */
  readonly pid: number
  /** 编译器 / 构建信息（可选，写进溯源）。 */
  readonly build?: string
  readonly capabilities: NativeSidecarCapabilities
  readonly limits: NativeSidecarLimits
}

/** sidecar 运行状态（`status` 方法）。 */
export interface NativeSidecarStatus {
  readonly occtVersion: string
  readonly uptimeMs: number
  readonly sessions: number
  readonly shapes: number
}

/** sidecar 线协议里的网格（数组；客户端转成 TypedArray）。 */
export interface NativeWireMesh {
  readonly positions: readonly number[]
  readonly normals: readonly number[]
  readonly indices: readonly number[]
  readonly faceOfTriangle: readonly number[]
}

/** 网格 + 包围盒 + 精确面积/体积（`tessellateBox` 等方法的返回）。 */
export interface NativeTessellation {
  readonly shapeId: string
  readonly faceCount: number
  readonly triangleCount: number
  readonly mesh: MeshData
  readonly bounds: SolidBBox
  readonly area: number
  readonly volume?: number
}

/** 未修剪面重建结果（`rebuildFace`）。 */
export interface NativeFaceResult extends NativeTessellation {
  readonly faceId: string
}

/** body 建/布尔/变换/导入的返回（K3）。 */
export interface NativeBodyInfo {
  readonly bodyId: string
  readonly faceCount: number
  readonly mass: MassProperties
}

/** body 网格化结果（K3）：比形状网格多 `bodyId` 与边折线。 */
export interface NativeBodyTessellation {
  readonly bodyId: string
  readonly faceCount: number
  readonly triangleCount: number
  readonly mesh: MeshData
  readonly bounds: SolidBBox
  readonly area: number
}

/** body 查询结果（与 `SolidQuery` 一一对应）。 */
export type NativeBodyQueryResult =
  | { readonly kind: 'mass'; readonly mass: MassProperties }
  | { readonly kind: 'bbox'; readonly bounds: SolidBBox }
  | { readonly kind: 'valid'; readonly valid: boolean }
  | { readonly kind: 'ray'; readonly hit: RayHit | null }

/** body 导出结果（K3）：字节在协议里是 base64。 */
export interface NativeExportResult {
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly filename: string
}

/** 多面 B-Rep 拓扑里的一条边（P262；与 P259 `GeoBrepEdgeInfo` 同口径）。 */
export interface NativeMeshBrepEdge {
  /** 边折线（世界坐标、米；flat xyz）。 */
  readonly points: Float32Array
  /** 相邻面在 `topology.faceAreas` 里的 0 基下标（闭壳为 2 项）。 */
  readonly faceIndices: Uint32Array
}

/** 多面 B-Rep 拓扑摘要（P262）。 */
export interface NativeMeshBrepTopology {
  /** 是否提升为 OCCT `TopoDS_Solid`（闭合且只有一张壳）。 */
  readonly solid: boolean
  /** 逐面精确面积（GProp 积分，与面遍历顺序一致）。 */
  readonly faceAreas: readonly number[]
  /** 唯一边折线（去重后；长度 = `edgeCount`）。 */
  readonly edges: readonly NativeMeshBrepEdge[]
}

/**
 * 三角网格 → 多面 B-Rep 的结果（`meshToBrep`，P262）。
 *
 * `bytes` 是 OCCT `BRepTools::Write` 文本字节；sidecar 返回前已用
 * `BRepTools::Read` 读回校验，可直接交给 P259 的 `restoreGeoBrep` 落库。
 * `mesh` 是**结果 B-Rep** 的三角化显示网格（不是输入网格的拷贝）；合并共面后
 * `faceOfTriangle` 指向合并后的面。
 */
export interface NativeMeshBrepResult {
  readonly shapeId: string
  /** 快照 codec：native sidecar 落的也是 OCCT BREP 文本。 */
  readonly codec: GeoBrepCodec
  /** OCCT BREP 字节（文本格式）。 */
  readonly bytes: Uint8Array
  /** 字节数（= bytes.length；wire 上是 `byteLength`）。 */
  readonly byteLength: number
  /** 输入三角形数（合并前）。 */
  readonly inputTriangleCount: number
  /** 是否请求并执行了共面合并。 */
  readonly mergeCoplanar: boolean
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  /** 是否提升成 Solid（闭合单壳）。 */
  readonly solid: boolean
  /** 拓扑封闭：每条边恰好 2 张相邻面（开口网格为 false）。 */
  readonly closed: boolean
  readonly freeEdgeCount: number
  readonly nonManifoldEdgeCount: number
  /** `BRepCheck_Analyzer` 的结论（不是"没抛异常"）。 */
  readonly valid: boolean
  /**
   * 输入三角形绕向朝内时，sidecar 是否把实体朝向翻成外向。
   *
   * 翻转只改面/壳的 orientation，不改几何；不翻转的话 GProp 体积为负，
   * P259 的 `captureGeoBrep` 会把 `volume > 0` 判成 false（实体被读成壳）。
   */
  readonly windingNormalized: boolean
  readonly area: number
  /** 仅实体（solid）给出；GProp 体积。 */
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeMeshBrepTopology
}

/**
 * `importBrepJson` 的输入（P362）：3dm Brep 的精确描述。
 *
 * 坐标系是**源文件单位**；`unitScale`（如 mm→m 的 0.001）由 sidecar 在最后
 * 统一缩放，所以 2D trim 的 (u,v) 仍是源曲面参数，不需要调用方换算。
 *
 * 曲面种类只列能精确表达的那些：plane/cylinder/cone/sphere/torus/revolution/
 * extrusion/bspline。3dm 里 Rhino 存成 NURBS 的圆柱/球/圆环会以 bspline 出现
 * （几何仍然精确），不会为了"看起来支持"而伪造解析面。
 */
export interface NativeBrepCurveLine2d {
  readonly kind: 'line'
  readonly start: readonly number[]
  readonly end: readonly number[]
  readonly domain?: readonly number[]
  readonly reversed?: boolean
}

export interface NativeBrepCurveBspline2d {
  readonly kind: 'bspline'
  readonly degree: number
  readonly poles: readonly (readonly number[])[]
  readonly weights?: readonly number[]
  /** distinct 结点（配合 multiplicities）或完整 flat 结点向量。 */
  readonly knots?: readonly number[]
  readonly multiplicities?: readonly number[]
  readonly domain?: readonly number[]
  readonly reversed?: boolean
}

export type NativeBrepCurve2d = NativeBrepCurveLine2d | NativeBrepCurveBspline2d

export interface NativeBrepCurveLine3d {
  readonly kind: 'line'
  readonly start: readonly number[]
  readonly end: readonly number[]
  readonly domain?: readonly number[]
  readonly reversed?: boolean
}

export interface NativeBrepCurveBspline3d {
  readonly kind: 'bspline'
  readonly degree: number
  readonly poles: readonly (readonly number[])[]
  readonly weights?: readonly number[]
  readonly knots?: readonly number[]
  readonly multiplicities?: readonly number[]
  readonly domain?: readonly number[]
  readonly reversed?: boolean
}

export type NativeBrepCurve3d = NativeBrepCurveLine3d | NativeBrepCurveBspline3d

export interface NativeBrepTrim {
  readonly curve2d?: NativeBrepCurve2d
  readonly edge3d?: NativeBrepCurve3d
  /** 源 B-Rep 顶点（loop 方向）；缺省时从 edge3d 端点推。 */
  readonly start?: readonly number[]
  readonly end?: readonly number[]
  readonly tolerance?: number
}

export interface NativeBrepLoop {
  readonly kind: 'outer' | 'inner'
  readonly trims: readonly NativeBrepTrim[]
}

export interface NativeBrepPlaneSurface {
  readonly kind: 'plane'
  readonly origin: readonly number[]
  readonly normal: readonly number[]
  readonly xAxis?: readonly number[]
}

export interface NativeBrepCylinderSurface {
  readonly kind: 'cylinder'
  readonly origin: readonly number[]
  readonly axis: readonly number[]
  readonly xAxis?: readonly number[]
  readonly radius: number
}

export interface NativeBrepConeSurface {
  readonly kind: 'cone'
  readonly apex: readonly number[]
  readonly axis: readonly number[]
  readonly xAxis?: readonly number[]
  readonly radius: number
  readonly halfAngle: number
}

export interface NativeBrepSphereSurface {
  readonly kind: 'sphere'
  readonly center: readonly number[]
  readonly axis: readonly number[]
  readonly xAxis?: readonly number[]
  readonly radius: number
}

export interface NativeBrepTorusSurface {
  readonly kind: 'torus'
  readonly center: readonly number[]
  readonly axis: readonly number[]
  readonly xAxis?: readonly number[]
  readonly majorRadius: number
  readonly minorRadius: number
}

export interface NativeBrepRevolutionSurface {
  readonly kind: 'revolution'
  readonly curve: NativeBrepCurve3d
  readonly axis: { readonly origin: readonly number[]; readonly direction: readonly number[] }
}

export interface NativeBrepExtrusionSurface {
  readonly kind: 'extrusion'
  readonly profile: NativeBrepCurve3d
  readonly vector: readonly number[]
}

export interface NativeBrepBsplineSurface {
  readonly kind: 'bspline'
  readonly degreeU: number
  readonly degreeV: number
  readonly poles: readonly (readonly (readonly number[])[])[]
  readonly weights?: readonly (readonly number[])[]
  /** distinct 结点 + 重数，或完整 flat 结点向量。 */
  readonly knotsU?: readonly number[]
  readonly multiplicitiesU?: readonly number[]
  readonly knotsV?: readonly number[]
  readonly multiplicitiesV?: readonly number[]
}

export type NativeBrepSurface =
  | NativeBrepPlaneSurface
  | NativeBrepCylinderSurface
  | NativeBrepConeSurface
  | NativeBrepSphereSurface
  | NativeBrepTorusSurface
  | NativeBrepRevolutionSurface
  | NativeBrepExtrusionSurface
  | NativeBrepBsplineSurface

export interface NativeBrepFace {
  readonly surface: NativeBrepSurface
  readonly orientation?: 'forward' | 'reversed'
  readonly tolerance?: number
  readonly loops: readonly NativeBrepLoop[]
}

export interface NativeBrepImportSpec {
  readonly faces: readonly NativeBrepFace[]
  /** 源单位 → 米（3dm 的 metersPerUnit）；缺省 1。 */
  readonly unitScale?: number
  /** 逐面缺省 tolerance（源单位）。 */
  readonly tolerance?: number
  /** 缝合容差（源单位）；缺省由 sidecar 取 tolerance 的保守倍数。 */
  readonly sewTolerance?: number
}

export interface NativeBrepImportOptions {
  /** 弦高（米；缺省 0.5，与 3dm 导入需求一致）。 */
  readonly deflection?: number
  /** 角度容差（弧度；缺省 0.5）。 */
  readonly angle?: number
  readonly maxTriangles?: number
  readonly timeoutMs?: number
}

export interface NativeBrepImportFaceInfo {
  readonly index: number
  readonly area: number
  readonly triangleCount: number
}

export interface NativeBrepImportEdgeInfo {
  readonly index: number
  /** 边长度（米）。 */
  readonly length: number
  /** 边折线（世界坐标、米；flat xyz）。 */
  readonly points: Float32Array
  /** 相邻面在 topology.faces 里的 0 基下标。 */
  readonly faceIndices: Uint32Array
}

/**
 * `importBrepJson` 的结果（P362）。
 *
 * `bytes` 是 `BRepTools::Write` 文本字节，可直接写进文档 `polysurface.brep.dataBase64`
 * （解码后即是 `bytes`）。`topology.faces[i].triangleCount` 与 `mesh` 的自洽性
 * 由解析器校验，保证面选择用的前缀和不会指错面。
 */
export interface NativeBrepImportResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  /** 输入 JSON 的面数（含失败面）。 */
  readonly inputFaceCount: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: boolean
  readonly closed: boolean
  readonly freeEdgeCount: number
  readonly nonManifoldEdgeCount: number
  readonly valid: boolean
  readonly area: number
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: {
    readonly faceCount: number
    readonly edgeCount: number
    readonly faces: readonly NativeBrepImportFaceInfo[]
    readonly edges: readonly NativeBrepImportEdgeInfo[]
  }
  /** 逐面失败/近似的可读说明（不静默吞掉）。 */
  readonly warnings: readonly string[]
}

/**
 * 边圆角结果拓扑（P269）：在 P262 拓扑上多给**逐面三角数**。
 *
 * `faceTriangleCounts[i]` 与 `faceAreas[i]` 一一对应，二者相加必须分别等于
 * 显示网格的三角形数/面数；P261 的面选择靠它把三角形映射回面号。
 */
export interface NativeBrepFilletTopology extends NativeMeshBrepTopology {
  readonly faceTriangleCounts: readonly number[]
}

/**
 * 任意 B-Rep 选定边倒圆角的结果（`filletBrepEdges`，P269）。
 *
 * 语义与 `meshToBrep` 的结果同口径：`bytes` 是可被 `restoreGeoBrep` 读回的
 * OCCT BREP 文本，`mesh`/`topology` 是**新形状**的显示网格与拓扑摘要。客户端
 * 可以把整个结果直接当 `polysurface` 的几何部分写回（一条 undo）。
 *
 * `selectedEdgeCount` / `radius` 原样回传，用于通知与验收（"选了几条边、半径
 * 多大"），不是结果几何的一部分。
 */
export interface NativeBrepFilletResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  /** 结果是否含 solid（实体或含实体的 compound）。 */
  readonly solid: boolean
  readonly valid: boolean
  readonly area: number
  /** 仅实体给出；GProp 体积。 */
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  /** 实际参与倒圆角的边数（`selectAll` 时为输入形状的全部唯一边）。 */
  readonly selectedEdgeCount: number
  readonly radius: number
}

/**
 * 面级反修剪结果（`untrimBrepFace`，P307）。
 *
 * 与 `NativeBrepFilletResult` 同口径：`bytes` 是可被 `restoreGeoBrep` 读回的
 * OCCT BREP 文本，`mesh`/`topology` 是结果形状的显示网格与拓扑摘要，可直接
 * 写回 `polysurface`（一条 undo）。
 *
 * 额外字段说明：
 *  - `faceId` 是输入里的 0 基面号（目标面）；`previousFaceArea` / `newFaceArea`
 *    是替换前后目标面的精确面积，用来说明"确实换成了自然域面"，不是同一张面；
 *  - `naturalBounds` 是该面底层 B 样条曲面的自然 UV 界；
 *  - `closed=false` + `freeEdgeCount>0` 是正常结果：自然域超出原修剪边界时，
 *    无法与相邻面缝合的边会成为自由边（壳开放）；`sewApplied` 说明是否用了
 *    缝合结果（面序变化时退回单面替换，保证其它面/逐面颜色不变）。
 */
export interface NativeBrepUntrimResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: boolean
  readonly valid: boolean
  readonly area: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  /** 输入的 0 基面号（目标面）。 */
  readonly faceId: number
  /** 替换前目标面的精确面积（m²）。 */
  readonly previousFaceArea: number
  /** 自然参数域面的精确面积（m²）。 */
  readonly newFaceArea: number
  /** 底层 B 样条曲面的自然 UV 界。 */
  readonly naturalBounds: {
    readonly u: readonly [number, number]
    readonly v: readonly [number, number]
  }
  readonly surfaceType: 'bspline'
  readonly degreeU: number
  readonly degreeV: number
  /** 结果壳是否拓扑封闭（每条边恰好两面）。 */
  readonly closed: boolean
  readonly freeEdgeCount: number
  readonly nonManifoldEdgeCount: number
  readonly sewTolerance: number
  /** 是否采用缝合后的形状（false = 面序会变化，退回单面替换结果）。 */
  readonly sewApplied: boolean
}

/** BlendEdge 的半径规律（P305；与 sidecar 的 `radiusMode` 一致）。 */
export type NativeBlendRadiusMode = 'constant' | 'two-radii' | 'variable'

/**
 * 边混接结果（`blendBrepEdges`，P305 BlendEdge）。
 *
 * 与 `NativeBrepFilletResult` 同形（可直接写回 `polysurface`），额外把
 * 连续性/半径规律原样带回：`continuity` 是请求的 `G1`/`G2`（G2 指 fillet
 * 曲面**内部** C2，不是到支撑面的曲率连续），`radiusMode` 区分常量/两端
 * 不同/沿边变半径。sidecar 失败时不会返回半个结果。
 */
export interface NativeBrepBlendEdgeResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: boolean
  readonly valid: boolean
  readonly area: number
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  readonly selectedEdgeCount: number
  readonly continuity: 'G1' | 'G2'
  readonly angularTolerance: number
  readonly radiusMode: NativeBlendRadiusMode
  readonly radius?: number
  readonly startRadius?: number
  readonly endRadius?: number
  readonly radiusLaw?: {
    readonly type: 'variable'
    readonly points: readonly { readonly t: number; readonly radius: number }[]
  }
}

/**
 * 面混接结果（`blendBrepSurfaces`，P305 Surface Blend）。
 *
 * `output="shell"` 时 `bytes` 是混接面与输入形状缝合后的壳/实体；
 * `output="face"` 时只是混接面。`blendFaceCount` 是新生成的混接面数；
 * `g0Error`/`g1Error` 是 OCCT 实测最大边界距离/法向角误差（rad），
 * 不是"请求了 G1 就一定满足"的声明——sidecar 在超阈值时已经拒绝。
 */
export interface NativeBrepBlendSurfaceResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: boolean
  readonly valid: boolean
  readonly area: number
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  readonly continuity: 'G0' | 'G1'
  readonly output: 'face' | 'shell'
  readonly blendFaceCount: number
  readonly g0Error: number
  readonly g1Error: number
  readonly sewn: boolean
  readonly boundaryEdgeCount: number
  readonly sourceFaceCount: number
  readonly tolerance: number
}

/** 曲线网建面的输入分组模式（P274；与 sidecar 返回的 `mode` 同口径）。 */
export type NativeNetworkSurfaceMode =
  | 'loft-2'
  | 'boundary-3'
  | 'boundary-4'
  | 'network-2x2'

/**
 * 曲线网建面结果（`networkSurface`，P274 NetworkSrf）。
 *
 * `bytes` 是 OCCT BREP 文本，可直接交给 `restoreGeoBrep` / 写成
 * `polysurface` 文档对象；`mesh`/`topology` 是**结果面**的显示网格与拓扑。
 * `solid` 恒为 false（曲线网建的是一张面，不是实体），因此没有体积。
 */
export interface NativeNetworkSurfaceResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: false
  /** 曲线网必须返回有效面；sidecar 无效时已经 422，不会返回 valid=false。 */
  readonly valid: boolean
  readonly area: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  /** 输入曲线数（2–4）。 */
  readonly curveCount: number
  /** U 方向曲线数（`uCount`；2 条截面时是 2）。 */
  readonly uCurveCount: number
  /** V 方向曲线数（`curveCount - uCurveCount`）。 */
  readonly vCurveCount: number
  readonly mode: NativeNetworkSurfaceMode
  /** 3/4 条按单闭环建面时为 true；2 条截面放样为 false。 */
  readonly closed: boolean
  /** OCCT 曲面类型；当前实现固定是 B 样条面。 */
  readonly surfaceType: 'bspline'
  readonly degreeU: number
  readonly degreeV: number
}

/** 曲面边界的四条自然等参边（P306：未修剪 B 样条面没有任意裁剪边）。 */
export type NativeMatchSurfaceSide = 'u0' | 'u1' | 'v0' | 'v1'

/** 匹配连续级别（G2 只在两侧跨边界规格相同时可精确做到）。 */
export type NativeMatchSurfaceContinuity = 'G0' | 'G1' | 'G2'

/**
 * 匹配边界的方向映射。
 *
 * `reversed` 表示源边界与目标边界的参数方向相反（按端点距离自动选择）；
 * 第二/第三行极点用同一映射，所以 G1/G2 与 G0 的对应关系一致。
 */
export type NativeMatchSurfaceOrientation = 'forward' | 'reversed'

/**
 * 匹配偏差的**实测**值（不是假设值）。
 *
 * `maxPosition` 是匹配边界采样点到目标曲面的最大正交投影距离
 * （`GeomAPI_ProjectPointOnSurf`），`maxNormalAngleDeg` 是 `GeomLProp_SLProps`
 * 法向夹角，`maxCurvatureDelta` 是主曲率最大差。容差是 sidecar 内部校验阈值：
 * 超过即报 422，不会返回"匹配了但有缝"的面。
 */
export interface NativeMatchSurfaceDeviation {
  readonly samples: number
  readonly maxPosition: number
  readonly maxNormalAngleDeg: number
  readonly maxCurvatureDelta: number
  readonly positionTolerance: number
  readonly angleToleranceDeg: number
  readonly curvatureTolerance: number
}

/**
 * 曲面匹配结果（`matchSurface`，P306 MatchSrf）。
 *
 * `poles` 是**匹配后**的源曲面控制网（行列数/次数与源相同），文档层用它做
 * 一条 update 即可写回（一条 undo）。`matchedEdge`/`targetEdge` 是两条边界
 * 的采样折线（同一方向映射），用于界面核对；`bytes`/`mesh`/`topology` 是
 * 结果面的完整快照（valid 面已由 sidecar 校验）。
 */
export interface NativeMatchSurfaceResult {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: false
  readonly valid: boolean
  readonly area: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
  readonly surfaceType: 'bspline'
  readonly degreeU: number
  readonly degreeV: number
  readonly poles: readonly (readonly Vec3[])[]
  readonly sourceSide: NativeMatchSurfaceSide
  readonly targetSide: NativeMatchSurfaceSide
  readonly continuity: NativeMatchSurfaceContinuity
  readonly orientation: NativeMatchSurfaceOrientation
  /** 匹配是否真的改动了极点（源/目标边界本来就一致时为 false）。 */
  readonly changed: boolean
  readonly deviation: NativeMatchSurfaceDeviation
  readonly matchedEdge: readonly Vec3[]
  readonly targetEdge: readonly Vec3[]
}

/**
 * B 样条曲面的控制网（`readSurfaceControlNet` / `setSurfacePole` 的返回）。
 *
 * `poles[u][v]` 的 u/v 是 **0 基**下标，与 OCCT 的 1 基数组不同——协议层面
 * 统一 0 基，K3 映射到 `GeoSurfaceKernel` 时不用再让调用方换算。
 */
export interface NativeControlNet {
  readonly surfaceId: string
  readonly degreeU: number
  readonly degreeV: number
  /** `poles[u][v]`；u 行数 >= degreeU+1，v 列数 >= degreeV+1。 */
  readonly poles: readonly (readonly Vec3[])[]
  /** 有理曲面的权值；非有理为 `null`。 */
  readonly weights: readonly (readonly number[])[] | null
  readonly rational: boolean
  readonly knotsU: readonly number[]
  readonly knotsV: readonly number[]
  readonly multiplicitiesU: readonly number[]
  readonly multiplicitiesV: readonly number[]
  readonly periodic: boolean
}

/** `createBsplineSurface` 的返回。 */
export interface NativeSurfaceResult {
  readonly surfaceId: string
  readonly controlNet: NativeControlNet
}

/* ─────────────────────────── 请求/响应 ─────────────────────────── */

/** 客户端 → sidecar 的请求行。 */
export interface NativeSidecarRequest {
  readonly id: number
  readonly method: NativeSidecarMethod
  readonly params: Record<string, unknown>
}

/** sidecar → 客户端的成功响应。 */
export interface NativeSidecarOkResponse {
  readonly id: number
  readonly ok: true
  readonly result: unknown
}

/** sidecar → 客户端的失败响应。`code` 是稳定英文标识，`message` 中文原文。 */
export interface NativeSidecarErrorResponse {
  readonly id: number
  readonly ok: false
  readonly error: { readonly code: string; readonly message: string }
}

export type NativeSidecarResponse = NativeSidecarOkResponse | NativeSidecarErrorResponse

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function protocolError(message: string): NativeOcctSidecarError {
  return new NativeOcctSidecarError('sidecar-protocol-invalid', message)
}

function requireRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw protocolError(`${what} 必须是 JSON 对象（收到 ${describe(value)}）。`)
  return value
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw protocolError(`${what} 必须是非空字符串（收到 ${describe(value)}）。`)
  }
  return value
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') {
    throw protocolError(`${what} 必须是布尔值（收到 ${describe(value)}）。`)
  }
  return value
}

function requireInteger(value: unknown, what: string, min: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw protocolError(`${what} 必须是 >= ${min} 的整数（收到 ${describe(value)}）。`)
  }
  if (max !== undefined && value > max) {
    throw protocolError(`${what} 必须 <= ${max}（收到 ${value}）。`)
  }
  return value
}

function requireFinite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw protocolError(`${what} 必须是有限数值（收到 ${describe(value)}）。`)
  }
  return value
}

function requireNumberArray(value: unknown, what: string): number[] {
  if (!Array.isArray(value)) {
    throw protocolError(`${what} 必须是数值数组（收到 ${describe(value)}）。`)
  }
  const numbers: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    numbers.push(requireFinite(value[index], `${what}[${index}]`))
  }
  return numbers
}

function requireVec3(value: unknown, what: string): Vec3 {
  const numbers = requireNumberArray(value, what)
  const [x, y, z] = numbers
  if (numbers.length !== 3 || x === undefined || y === undefined || z === undefined) {
    throw protocolError(`${what} 必须是 3 个有限数值（收到长度 ${numbers.length}）。`)
  }
  return [x, y, z]
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `数组（长度 ${value.length}）`
  return typeof value
}

/* ─────────────────────────── 编码 ─────────────────────────── */

/** 编码一行请求（含换行符）。 */
export function encodeRequestLine(
  id: number,
  method: NativeSidecarMethod,
  params: Record<string, unknown> = {},
): string {
  return `${JSON.stringify({ id, method, params })}\n`
}

/** 编码一行响应（含换行符）。sidecar 的 C++ 端也遵守同一格式。 */
export function encodeResponseLine(response: NativeSidecarResponse): string {
  return `${JSON.stringify(response)}\n`
}

/* ─────────────────────────── 解析请求（测试替身/未来 Node 实现用） ─────────────────────────── */

/** 解析一行请求；畸形输入抛 `sidecar-protocol-invalid`。 */
export function parseRequestLine(
  line: string,
  maxChars: number = NATIVE_SIDECAR_MAX_LINE_CHARS,
): NativeSidecarRequest {
  const text = stripLine(line)
  assertLineSize(text, maxChars)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw protocolError(
      `sidecar 请求不是合法 JSON：${messageOf(error)}。该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
  const record = requireRecord(value, 'sidecar 请求')
  const id = requireInteger(record['id'], '请求 id', 1)
  const method = record['method']
  if (typeof method !== 'string' || !(NATIVE_SIDECAR_METHODS as readonly string[]).includes(method)) {
    throw protocolError(
      `sidecar 请求 method 未知：${describe(method)}（可选 ${NATIVE_SIDECAR_METHODS.join(' / ')}）。`,
    )
  }
  const params = record['params'] ?? {}
  if (!isRecord(params)) throw protocolError('sidecar 请求 params 必须是 JSON 对象。')
  return { id, method: method as NativeSidecarMethod, params }
}

/* ─────────────────────────── 解析响应 ─────────────────────────── */

/** 解析一行响应；畸形/未知/超长都抛 `sidecar-protocol-invalid`。 */
export function parseResponseLine(
  line: string,
  maxChars: number = NATIVE_SIDECAR_MAX_LINE_CHARS,
): NativeSidecarResponse {
  const text = stripLine(line)
  if (text === '') {
    throw protocolError(
      'sidecar 输出了空行：NDJSON 一行一条消息；日志必须写 stderr（stdout 只走协议）。',
    )
  }
  assertLineSize(text, maxChars)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw protocolError(
      `sidecar 输出的不是合法 NDJSON：${messageOf(error)}。该行前 160 字符：${text.slice(0, 160)}`,
    )
  }
  const record = requireRecord(value, 'sidecar 响应')
  const id = requireInteger(record['id'], '响应 id', 1)
  const ok = record['ok']
  if (ok === true) {
    return { id, ok: true, result: record['result'] }
  }
  if (ok === false) {
    const error = requireRecord(record['error'], '响应 error')
    return {
      id,
      ok: false,
      error: {
        code: requireString(error['code'], '响应 error.code'),
        message: requireString(error['message'], '响应 error.message'),
      },
    }
  }
  throw protocolError(`sidecar 响应 ok 必须是 true / false（收到 ${describe(ok)}）。`)
}

function stripLine(line: string): string {
  return line.replace(/\r$/, '')
}

function assertLineSize(text: string, maxChars: number): void {
  if (text.length <= maxChars) return
  throw protocolError(
    `sidecar 单行超过 ${maxChars} 字符上限：` +
      '本次调用没有结果。若网格确实很大，请降低细分或改走 wasm 后端。',
  )
}

/* ─────────────────────────── 结果校验 ─────────────────────────── */

function parseCapabilities(value: unknown): NativeSidecarCapabilities {
  const record = requireRecord(value, '握手 capabilities')
  const requiredKeys = [
    'status',
    'tessellateBox',
    'tessellateSphere',
    'filletBox',
    'createBsplineSurface',
    'readSurfaceControlNet',
    'setSurfacePole',
    'rebuildFace',
    'brepImport',
    'solidKernel',
  ] as const
  const result: Record<string, boolean> = {}
  for (const key of requiredKeys) {
    result[key] = requireBoolean(record[key], `握手 capabilities.${key}`)
  }
  // K3/P262 都是**加法**能力项：旧 sidecar 不报它们时按 false 处理。信封
  // （id/ok/result）与既有字段没有变，因此 protocolVersion 保持 1；客户端在
  // 调用前查能力项，不会把未知方法发给旧 binary。
  const optionalKeys = [
    'meshToBrep',
    'filletBrepEdges',
    'untrimBrepFace',
    'blendBrepEdges',
    'blendBrepSurfaces',
    'networkSurface',
    'matchSurface',
    'importBrepJson',
    'brepExport',
    'stlExport',
    'stepImport',
    'igesImport',
    'stepExport',
    'igesExport',
    'bodyCreate',
    'bodyBoolean',
    'bodyTransform',
    'bodyTessellate',
    'bodyQuery',
    'bodyDispose',
  ] as const
  for (const key of optionalKeys) {
    result[key] =
      record[key] === undefined
        ? false
        : requireBoolean(record[key], `握手 capabilities.${key}`)
  }
  // 断言说明：requiredKeys + optionalKeys 与 NativeSidecarCapabilities 的字段
  // 逐一对应；逐项校验后形状已确定。
  return result as unknown as NativeSidecarCapabilities
}

function parseLimits(value: unknown): NativeSidecarLimits {
  const record = requireRecord(value, '握手 limits')
  return {
    maxSessions: requireInteger(record['maxSessions'], 'limits.maxSessions', 1),
    maxShapesPerSession: requireInteger(
      record['maxShapesPerSession'],
      'limits.maxShapesPerSession',
      1,
    ),
    maxLineChars: requireInteger(record['maxLineChars'], 'limits.maxLineChars', 1),
    maxTriangles: requireInteger(record['maxTriangles'], 'limits.maxTriangles', 1),
  }
}

/** 校验握手结果；协议版本不等直接失败（不按旧字段猜）。 */
export function parseHandshakeResult(value: unknown): NativeSidecarHandshake {
  const record = requireRecord(value, '握手结果')
  const protocolVersion = requireInteger(
    record['protocolVersion'],
    '握手 protocolVersion',
    1,
  )
  if (protocolVersion !== NATIVE_SIDECAR_PROTOCOL_VERSION) {
    throw protocolError(
      `sidecar 协议版本 ${protocolVersion} 与客户端 ${NATIVE_SIDECAR_PROTOCOL_VERSION} 不一致；` +
        '请升级 sidecar 或客户端到同一版本。',
    )
  }
  const build = record['build']
  if (build !== undefined && (typeof build !== 'string' || build.length === 0)) {
    throw protocolError('握手 build 给出时必须是字符串。')
  }
  return {
    protocolVersion,
    occtVersion: requireString(record['occtVersion'], '握手 occtVersion'),
    pid: requireInteger(record['pid'], '握手 pid', 1),
    ...(build === undefined ? {} : { build }),
    capabilities: parseCapabilities(record['capabilities']),
    limits: parseLimits(record['limits']),
  }
}

/** 校验 `status` 结果。 */
export function parseStatusResult(value: unknown): NativeSidecarStatus {
  const record = requireRecord(value, 'status 结果')
  return {
    occtVersion: requireString(record['occtVersion'], 'status.occtVersion'),
    uptimeMs: requireFinite(record['uptimeMs'], 'status.uptimeMs'),
    sessions: requireInteger(record['sessions'], 'status.sessions', 0),
    shapes: requireInteger(record['shapes'], 'status.shapes', 0),
  }
}

/** 校验 `createSession` 结果。 */
export function parseSessionResult(value: unknown): string {
  const record = requireRecord(value, 'createSession 结果')
  return requireString(record['sessionId'], 'createSession.sessionId')
}

/** 校验 `disposeSession` 结果。 */
export function parseDisposedResult(value: unknown, what: string): boolean {
  const record = requireRecord(value, `${what} 结果`)
  return requireBoolean(record['disposed'], `${what}.disposed`)
}

function parseBounds(value: unknown): SolidBBox {
  const record = requireRecord(value, 'bounds')
  return {
    min: requireVec3(record['min'], 'bounds.min'),
    max: requireVec3(record['max'], 'bounds.max'),
  }
}

function parseWireMesh(value: unknown, faceCount: number, maxTriangles: number): MeshData {
  const record = requireRecord(value, 'mesh')
  const positions = requireNumberArray(record['positions'], 'mesh.positions')
  if (positions.length % 3 !== 0) {
    throw protocolError(`mesh.positions 长度必须是 3 的倍数（收到 ${positions.length}）。`)
  }
  const normals = requireNumberArray(record['normals'], 'mesh.normals')
  if (normals.length !== positions.length) {
    throw protocolError(
      `mesh.normals 长度必须等于 positions（${normals.length} ≠ ${positions.length}）。`,
    )
  }
  const indices = requireNumberArray(record['indices'], 'mesh.indices')
  if (indices.length % 3 !== 0) {
    throw protocolError(`mesh.indices 长度必须是 3 的倍数（收到 ${indices.length}）。`)
  }
  const faceOfTriangle = requireNumberArray(record['faceOfTriangle'], 'mesh.faceOfTriangle')
  const triangleCount = indices.length / 3
  if (triangleCount > maxTriangles) {
    throw protocolError(
      `sidecar 返回 ${triangleCount} 个三角形，超过上限 ${maxTriangles}；` +
        '请降低细分或改走 wasm 后端。',
    )
  }
  if (faceOfTriangle.length !== triangleCount) {
    throw protocolError(
      `mesh.faceOfTriangle 长度必须等于三角形数（${faceOfTriangle.length} ≠ ${triangleCount}）。`,
    )
  }
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= positions.length / 3) {
      throw protocolError(
        `mesh.indices 含非法顶点下标 ${index}（顶点数 ${positions.length / 3}）。`,
      )
    }
  }
  for (const face of faceOfTriangle) {
    if (!Number.isInteger(face) || face < 0 || face >= faceCount) {
      throw protocolError(`mesh.faceOfTriangle 含非法 faceId ${face}（faceCount=${faceCount}）。`)
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from(indices),
    faceOfTriangle: Uint32Array.from(faceOfTriangle),
    edges: parseWireEdges(record['edges'], faceCount),
  }
}

/**
 * 边折线（可选）。K2 的网格化结果没有 `edges`，按空数组处理；K3 的
 * `tessellateBody` 会带 12 条箱棱这样的真实边。
 */
function parseWireEdges(value: unknown, faceCount: number): MeshEdge[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw protocolError('mesh.edges 必须是数组。')
  return value.map((item, index) => {
    const record = requireRecord(item, `mesh.edges[${index}]`)
    const points = requireNumberArray(record['points'], `mesh.edges[${index}].points`)
    if (points.length < 6 || points.length % 3 !== 0) {
      throw protocolError(
        `mesh.edges[${index}].points 必须是至少 2 个顶点的 flat xyz（当前长度 ${points.length}）。`,
      )
    }
    const rawFaces = record['faceIds']
    if (rawFaces === undefined) {
      return { points: Float32Array.from(points) }
    }
    const faces = requireNumberArray(rawFaces, `mesh.edges[${index}].faceIds`).map(
      (face, corner) => {
        if (!Number.isInteger(face) || face < 0 || face >= faceCount) {
          throw protocolError(
            `mesh.edges[${index}].faceIds 含非法 faceId ${face}（faceCount=${faceCount}）。`,
          )
        }
        return face
      },
    )
    return { points: Float32Array.from(points), faceIds: Uint32Array.from(faces) }
  })
}

/**
 * 校验网格化结果并转成 TypedArray。
 *
 * `maxTriangles` 由握手 limits 提供；这里给缺省值是为了单测能直接调。
 */
export function parseTessellationResult(
  value: unknown,
  maxTriangles = 5_000_000,
): NativeTessellation {
  const record = requireRecord(value, '网格化结果')
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 0)
  const triangleCount = requireInteger(record['triangleCount'], 'triangleCount', 0)
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  if (triangleCount !== mesh.indices.length / 3) {
    throw protocolError(
      `triangleCount ${triangleCount} 与 mesh.indices 不一致（${mesh.indices.length / 3}）。`,
    )
  }
  const area = requireFinite(record['area'], 'area')
  if (area < 0) throw protocolError(`area 不能为负（收到 ${area}）。`)
  const volume = record['volume']
  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    faceCount,
    triangleCount,
    mesh,
    bounds: parseBounds(record['bounds']),
    area,
    ...(volume === undefined
      ? {}
      : { volume: requireNonNegativeFinite(volume, 'volume') }),
  }
}

function requireNonNegativeFinite(value: unknown, what: string): number {
  const number = requireFinite(value, what)
  if (number < 0) throw protocolError(`${what} 不能为负（收到 ${number}）。`)
  return number
}

/** 校验未修剪面重建结果。 */
export function parseFaceResult(value: unknown, maxTriangles = 5_000_000): NativeFaceResult {
  const record = requireRecord(value, 'rebuildFace 结果')
  return {
    ...parseTessellationResult(record, maxTriangles),
    faceId: requireString(record['faceId'], 'rebuildFace.faceId'),
  }
}

/** 质量属性：volume/area 非负、centroid 有限、惯性 9 个数（可选）。 */
function parseMassProperties(value: unknown): MassProperties {
  const record = requireRecord(value, 'mass')
  const volume = requireNonNegativeFinite(record['volume'], 'mass.volume')
  const area = requireNonNegativeFinite(record['area'], 'mass.area')
  const centroid = requireVec3(record['centroid'], 'mass.centroid')
  const bounds = parseBounds(record['bounds'])
  const inertiaRaw = record['inertia']
  if (inertiaRaw === undefined) {
    return { volume, area, centroid, bounds }
  }
  const inertia = requireNumberArray(inertiaRaw, 'mass.inertia')
  if (inertia.length !== 9) {
    throw protocolError(`mass.inertia 必须是 9 个数（收到 ${inertia.length}）。`)
  }
  return { volume, area, centroid, bounds, inertia }
}

/** 校验 `createBody` / `booleanBody` / `transformBody` / `importBody` 的结果。 */
export function parseBodyInfoResult(value: unknown, what: string): NativeBodyInfo {
  const record = requireRecord(value, `${what} 结果`)
  return {
    bodyId: requireString(record['bodyId'], `${what}.bodyId`),
    faceCount: requireInteger(record['faceCount'], `${what}.faceCount`, 1),
    mass: parseMassProperties(record['mass']),
  }
}

/** 校验 `tessellateBody` 结果（bodyId + 带边的网格）。 */
export function parseBodyTessellationResult(
  value: unknown,
  maxTriangles = 5_000_000,
): NativeBodyTessellation {
  const record = requireRecord(value, 'tessellateBody 结果')
  const faceCount = requireInteger(record['faceCount'], 'tessellateBody.faceCount', 1)
  const triangleCount = requireInteger(record['triangleCount'], 'tessellateBody.triangleCount', 1)
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  if (triangleCount !== mesh.indices.length / 3) {
    throw protocolError(
      `tessellateBody.triangleCount ${triangleCount} 与 mesh.indices 不一致` +
        `（${mesh.indices.length / 3}）。`,
    )
  }
  return {
    bodyId: requireString(record['bodyId'], 'tessellateBody.bodyId'),
    faceCount,
    triangleCount,
    mesh,
    bounds: parseBounds(record['bounds']),
    area: requireNonNegativeFinite(record['area'], 'tessellateBody.area'),
  }
}

/** 校验 `queryBody` 结果（按 kind 的判别联合）。 */
export function parseBodyQueryResult(value: unknown): NativeBodyQueryResult {
  const record = requireRecord(value, 'queryBody 结果')
  const kind = requireString(record['kind'], 'queryBody.kind')
  if (kind === 'mass') {
    return { kind, mass: parseMassProperties(record['mass']) }
  }
  if (kind === 'bbox') {
    return { kind, bounds: parseBounds(record['bounds']) }
  }
  if (kind === 'valid') {
    return { kind, valid: requireBoolean(record['valid'], 'queryBody.valid') }
  }
  if (kind === 'ray') {
    const hitRaw = record['hit']
    if (hitRaw === undefined) {
      throw protocolError('queryBody.hit 必须存在（未命中用 null）。')
    }
    if (hitRaw === null) return { kind, hit: null }
    const hitRecord = requireRecord(hitRaw, 'queryBody.hit')
    const faceId = requireInteger(hitRecord['faceId'], 'queryBody.hit.faceId', 0)
    const point = requireVec3(hitRecord['point'], 'queryBody.hit.point')
    const distance = requireNonNegativeFinite(hitRecord['distance'], 'queryBody.hit.distance')
    return { kind, hit: { faceId, point, distance } }
  }
  throw protocolError(`queryBody.kind 未知：${kind}（可选 mass / bbox / valid / ray）。`)
}

/** 校验 `exportBody` 结果。 */
export function parseExportResult(value: unknown): NativeExportResult {
  const record = requireRecord(value, 'exportBody 结果')
  const bytes = decodeBase64(requireString(record['bytesBase64'], 'exportBody.bytesBase64'), 'bytesBase64')
  const byteLength = requireInteger(record['byteLength'], 'exportBody.byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `exportBody.byteLength ${byteLength} 与 bytesBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  return {
    bytes,
    byteLength,
    filename: requireString(record['filename'], 'exportBody.filename'),
  }
}

function parseNumberGrid(value: unknown, what: string): number[][] {
  if (!Array.isArray(value)) throw protocolError(`${what} 必须是二维数组。`)
  return value.map((row, index) => requireNumberArray(row, `${what}[${index}]`))
}

function parseVecGrid(value: unknown, what: string): Vec3[][] {
  if (!Array.isArray(value)) throw protocolError(`${what} 必须是二维数组（poles[u][v]）。`)
  return value.map((row, index) => {
    if (!Array.isArray(row)) throw protocolError(`${what}[${index}] 必须是 Vec3 数组。`)
    return row.map((point, column) => requireVec3(point, `${what}[${index}][${column}]`))
  })
}

/** 校验控制网（行数/列数一致，权值形状与极点一致）。 */
export function parseControlNet(value: unknown): NativeControlNet {
  const record = requireRecord(value, '控制网')
  const degreeU = requireInteger(record['degreeU'], 'controlNet.degreeU', 1, 25)
  const degreeV = requireInteger(record['degreeV'], 'controlNet.degreeV', 1, 25)
  const poles = parseVecGrid(record['poles'], 'controlNet.poles')
  if (poles.length < degreeU + 1) {
    throw protocolError(
      `controlNet.poles 行数 ${poles.length} 少于 degreeU+1（${degreeU + 1}）。`,
    )
  }
  const columns = poles[0]?.length ?? 0
  if (columns < degreeV + 1) {
    throw protocolError(
      `controlNet.poles 列数 ${columns} 少于 degreeV+1（${degreeV + 1}）。`,
    )
  }
  for (let u = 1; u < poles.length; u += 1) {
    if ((poles[u]?.length ?? 0) !== columns) {
      throw protocolError(`controlNet.poles 第 ${u} 行列数不一致（应为 ${columns}）。`)
    }
  }
  const weightsRaw = record['weights']
  let weights: number[][] | null = null
  if (weightsRaw !== null) {
    const grid = parseNumberGrid(weightsRaw, 'controlNet.weights')
    if (grid.length !== poles.length) {
      throw protocolError('controlNet.weights 行数必须等于 poles 行数。')
    }
    for (let u = 0; u < grid.length; u += 1) {
      if ((grid[u]?.length ?? 0) !== columns) {
        throw protocolError(`controlNet.weights 第 ${u} 行列数不一致（应为 ${columns}）。`)
      }
      for (const weight of grid[u] ?? []) {
        if (!(weight > 0)) throw protocolError(`controlNet.weights 必须 > 0（收到 ${weight}）。`)
      }
    }
    weights = grid
  }
  const knotsU = requireNumberArray(record['knotsU'], 'controlNet.knotsU')
  const knotsV = requireNumberArray(record['knotsV'], 'controlNet.knotsV')
  const multiplicitiesU = requireNumberArray(
    record['multiplicitiesU'],
    'controlNet.multiplicitiesU',
  ).map((item) => requireInteger(item, 'controlNet.multiplicitiesU 项', 1))
  const multiplicitiesV = requireNumberArray(
    record['multiplicitiesV'],
    'controlNet.multiplicitiesV',
  ).map((item) => requireInteger(item, 'controlNet.multiplicitiesV 项', 1))
  if (knotsU.length !== multiplicitiesU.length || knotsV.length !== multiplicitiesV.length) {
    throw protocolError('controlNet 的 knots 与 multiplicities 长度必须一一对应。')
  }
  return {
    surfaceId: requireString(record['surfaceId'], 'controlNet.surfaceId'),
    degreeU,
    degreeV,
    poles,
    weights,
    rational: requireBoolean(record['rational'], 'controlNet.rational'),
    knotsU,
    knotsV,
    multiplicitiesU,
    multiplicitiesV,
    periodic: requireBoolean(record['periodic'], 'controlNet.periodic'),
  }
}

/** 校验 `createBsplineSurface` 结果。 */
export function parseSurfaceResult(value: unknown): NativeSurfaceResult {
  const record = requireRecord(value, 'createBsplineSurface 结果')
  return {
    surfaceId: requireString(record['surfaceId'], 'createBsplineSurface.surfaceId'),
    controlNet: parseControlNet(record['controlNet']),
  }
}

/** 严格 base64 解码：字符集/长度不对就报协议错误，不让 Buffer 静默截断。 */
function decodeBase64(value: string, what: string): Uint8Array {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw protocolError(`${what} 不是合法 base64（长度 ${value.length}）。`)
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0) throw protocolError(`${what} 解码后为空字节。`)
  return Uint8Array.from(bytes)
}

/** 边拓扑：折线坐标平铺 + 相邻面 0 基下标。 */
function parseMeshBrepEdges(value: unknown, faceCount: number, edgeCount: number): NativeMeshBrepEdge[] {
  if (!Array.isArray(value)) {
    throw protocolError('topology.edges 必须是数组。')
  }
  if (value.length !== edgeCount) {
    throw protocolError(
      `topology.edges 长度 ${value.length} 与 edgeCount ${edgeCount} 不一致。`,
    )
  }
  return value.map((item, index) => {
    const record = requireRecord(item, `topology.edges[${index}]`)
    const points = requireNumberArray(record['points'], `topology.edges[${index}].points`)
    if (points.length < 6 || points.length % 3 !== 0) {
      throw protocolError(
        `topology.edges[${index}].points 必须是至少 2 个顶点的 flat xyz（当前长度 ${points.length}）。`,
      )
    }
    const rawFaces = requireNumberArray(
      record['faceIndices'],
      `topology.edges[${index}].faceIndices`,
    )
    const faces = rawFaces.map((face, corner) => {
      const parsed = requireInteger(
        face,
        `topology.edges[${index}].faceIndices[${corner}]`,
        0,
      )
      if (parsed >= faceCount) {
        throw protocolError(
          `topology.edges[${index}].faceIndices 含越界面 ${parsed}（faceCount=${faceCount}）。`,
        )
      }
      return parsed
    })
    return { points: Float32Array.from(points), faceIndices: Uint32Array.from(faces) }
  })
}

/**
 * 校验 `meshToBrep` 结果（P262）。
 *
 * 和网格化结果一样，sidecar 是另一个程序的边界：字节长度/拓扑计数/面下标/
 * 网格自洽都在这里判；`valid` 只是旁证，不能替代客户端自己的长度校验。
 */
export function parseMeshBrepResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeMeshBrepResult {
  const record = requireRecord(value, 'meshToBrep 结果')
  const brepBase64 = requireString(record['brepBase64'], 'brepBase64')
  const bytes = decodeBase64(brepBase64, 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `meshToBrep 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；` +
        '请先合并共面或降低三角数。',
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 0)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 3)
  const inputTriangleCount = requireInteger(record['inputTriangleCount'], 'inputTriangleCount', 1)
  const mergeCoplanar = requireBoolean(record['mergeCoplanar'], 'mergeCoplanar')
  const solid = requireBoolean(record['solid'], 'solid')
  const closed = requireBoolean(record['closed'], 'closed')
  const valid = requireBoolean(record['valid'], 'valid')
  // 旧 sidecar 没有这一项：按"未规范化"处理（它当时也不会翻）。
  const windingNormalized =
    record['windingNormalized'] === undefined
      ? false
      : requireBoolean(record['windingNormalized'], 'windingNormalized')
  const freeEdgeCount = requireInteger(record['freeEdgeCount'], 'freeEdgeCount', 0)
  const nonManifoldEdgeCount = requireInteger(
    record['nonManifoldEdgeCount'],
    'nonManifoldEdgeCount',
    0,
  )
  if (closed !== (freeEdgeCount === 0 && nonManifoldEdgeCount === 0)) {
    throw protocolError('closed 与 freeEdgeCount/nonManifoldEdgeCount 不一致。')
  }
  const area = requireNonNegativeFinite(record['area'], 'area')

  const topologyRecord = requireRecord(record['topology'], 'topology')
  const topologySolid = requireBoolean(topologyRecord['solid'], 'topology.solid')
  if (topologySolid !== solid) {
    throw protocolError(`topology.solid ${String(topologySolid)} 与 solid ${String(solid)} 不一致。`)
  }
  const faceAreas = requireNumberArray(topologyRecord['faceAreas'], 'topology.faceAreas').map(
    (faceArea, index) => requireNonNegativeFinite(faceArea, `topology.faceAreas[${index}]`),
  )
  if (faceAreas.length !== faceCount) {
    throw protocolError(
      `topology.faceAreas 长度 ${faceAreas.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const edges = parseMeshBrepEdges(topologyRecord['edges'], faceCount, edgeCount)

  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  if (mesh.indices.length / 3 === 0) {
    throw protocolError('meshToBrep 的显示网格为空（结果 B-Rep 应该可三角化）。')
  }
  const volumeRaw = record['volume']
  if (volumeRaw !== undefined && !solid) {
    throw protocolError('volume 只在 solid=true 时给出（开口 shell 没有体积）。')
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    inputTriangleCount,
    mergeCoplanar,
    faceCount,
    edgeCount,
    vertexCount,
    solid,
    closed,
    freeEdgeCount,
    nonManifoldEdgeCount,
    valid,
    windingNormalized,
    area,
    ...(volumeRaw === undefined
      ? {}
      : { volume: requireNonNegativeFinite(volumeRaw, 'volume') }),
    bounds: parseBounds(record['bounds']),
    mesh,
    topology: { solid, faceAreas, edges },
  }
}

/**
 * 校验 `importBrepJson` 结果（P362）。
 *
 * `topology.faces` 的 0 基下标必须连续、逐面 `triangleCount` 之和必须等于显示
 * 网格三角形数；`topology.edges` 的 `faceIndices` 必须落在面表内。这是面选择
 * （前缀和映射）与文档 `polysurface` 写闸门依赖的不变量，解析阶段就拒绝畸形
 * 快照，而不是等到渲染/保存时表现成"选错面"。
 */
export function parseBrepImportResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeBrepImportResult {
  const record = requireRecord(value, 'importBrepJson 结果')
  const bytes = decodeBase64(requireString(record['brepBase64'], 'brepBase64'), 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `importBrepJson 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；该 Brep 过大，` +
        '文档 polysurface.brep.dataBase64 上限为 8 MB，请拆分后再导入。',
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  const inputFaceCount = requireInteger(record['inputFaceCount'], 'inputFaceCount', 1)
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  if (faceCount > inputFaceCount) {
    throw protocolError(
      `faceCount ${faceCount} 大于 inputFaceCount ${inputFaceCount}（缝合不会增加面数）。`,
    )
  }
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 0)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 0)
  const solid = requireBoolean(record['solid'], 'solid')
  const closed = requireBoolean(record['closed'], 'closed')
  const freeEdgeCount = requireInteger(record['freeEdgeCount'], 'freeEdgeCount', 0)
  const nonManifoldEdgeCount = requireInteger(
    record['nonManifoldEdgeCount'],
    'nonManifoldEdgeCount',
    0,
  )
  if (closed !== (freeEdgeCount === 0 && nonManifoldEdgeCount === 0)) {
    throw protocolError('closed 与 freeEdgeCount/nonManifoldEdgeCount 不一致。')
  }
  const valid = requireBoolean(record['valid'], 'valid')
  const area = requireNonNegativeFinite(record['area'], 'area')
  const volumeRaw = record['volume']
  if (volumeRaw !== undefined && !solid) {
    throw protocolError('volume 只在 solid=true 时给出。')
  }
  const bounds = parseBounds(record['bounds'])
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  const triangleCount = mesh.indices.length / 3
  if (triangleCount === 0) {
    throw protocolError('importBrepJson 的显示网格为空（成功导入的 B-Rep 应该可三角化）。')
  }

  const topology = requireRecord(record['topology'], 'topology')
  const topologyFaceCount = requireInteger(topology['faceCount'], 'topology.faceCount', 1)
  const topologyEdgeCount = requireInteger(topology['edgeCount'], 'topology.edgeCount', 0)
  if (topologyFaceCount !== faceCount || topologyEdgeCount !== edgeCount) {
    throw protocolError(
      `topology 计数 ${topologyFaceCount}/${topologyEdgeCount} 与 faceCount/edgeCount ` +
        `${faceCount}/${edgeCount} 不一致。`,
    )
  }
  const rawFaces = topology['faces']
  if (!Array.isArray(rawFaces) || rawFaces.length !== faceCount) {
    throw protocolError('topology.faces 必须是长度等于 faceCount 的数组。')
  }
  const faces = rawFaces.map((item, index) => {
    const face = requireRecord(item, `topology.faces[${index}]`)
    const faceIndex = requireInteger(face['index'], `topology.faces[${index}].index`, 0)
    if (faceIndex !== index) {
      throw protocolError(
        `topology.faces[${index}].index 必须是 ${index}（收到 ${faceIndex}）。`,
      )
    }
    return {
      index,
      area: requireNonNegativeFinite(face['area'], `topology.faces[${index}].area`),
      triangleCount: requireInteger(
        face['triangleCount'],
        `topology.faces[${index}].triangleCount`,
        0,
      ),
    }
  })
  const countedTriangles = faces.reduce((sum, face) => sum + face.triangleCount, 0)
  if (countedTriangles !== triangleCount) {
    throw protocolError(
      `topology.faces 的 triangleCount 之和 ${countedTriangles} 与网格三角形数 ` +
        `${triangleCount} 不一致。`,
    )
  }

  const rawEdges = topology['edges']
  if (!Array.isArray(rawEdges) || rawEdges.length !== edgeCount) {
    throw protocolError('topology.edges 必须是长度等于 edgeCount 的数组。')
  }
  const edges = rawEdges.map((item, index) => {
    const edge = requireRecord(item, `topology.edges[${index}]`)
    const edgeIndex = requireInteger(edge['index'], `topology.edges[${index}].index`, 0)
    if (edgeIndex !== index) {
      throw protocolError(
        `topology.edges[${index}].index 必须是 ${index}（收到 ${edgeIndex}）。`,
      )
    }
    const points = requireNumberArray(edge['points'], `topology.edges[${index}].points`)
    if (points.length < 6 || points.length % 3 !== 0) {
      throw protocolError(
        `topology.edges[${index}].points 必须是至少 2 个顶点的 flat xyz` +
          `（当前长度 ${points.length}）。`,
      )
    }
    const rawFaceIndices = requireNumberArray(
      edge['faceIndices'],
      `topology.edges[${index}].faceIndices`,
    )
    const faceIndices = rawFaceIndices.map((face, corner) => {
      if (!Number.isInteger(face) || face < 0 || face >= faceCount) {
        throw protocolError(
          `topology.edges[${index}].faceIndices 含非法面号 ${face}（faceCount=${faceCount}）。`,
        )
      }
      return face
    })
    return {
      index,
      length: requireNonNegativeFinite(edge['length'], `topology.edges[${index}].length`),
      points: Float32Array.from(points),
      faceIndices: Uint32Array.from(faceIndices),
    }
  })

  const rawWarnings = record['warnings']
  const warnings: string[] = []
  if (rawWarnings !== undefined) {
    if (!Array.isArray(rawWarnings)) {
      throw protocolError('warnings 必须是字符串数组。')
    }
    for (const [index, item] of rawWarnings.entries()) {
      if (typeof item !== 'string') {
        throw protocolError(`warnings[${index}] 必须是字符串。`)
      }
      warnings.push(item)
    }
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    inputFaceCount,
    faceCount,
    edgeCount,
    vertexCount,
    solid,
    closed,
    freeEdgeCount,
    nonManifoldEdgeCount,
    valid,
    area,
    ...(volumeRaw === undefined
      ? {}
      : { volume: requireNonNegativeFinite(volumeRaw, 'volume') }),
    bounds,
    mesh,
    topology: { faceCount, edgeCount, faces, edges },
    warnings,
  }
}

/**
 * B-Rep 编辑快照的公共校验（P269 FilletEdge / P305 BlendEdge / Surface Blend）。
 *
 * sidecar 是另一个程序的边界：BRep 字节长度、面/边/顶点计数、逐面面积与
 * 逐面三角数、网格自洽、边拓扑都在这里判。`valid` 只是旁证，不能替代客户端的
 * 长度/索引校验；任何一项对不上都按协议错误拒绝，宁可失败也不把畸形快照
 * 写进 `polysurface`。
 */
interface NativeBrepSnapshotCore {
  readonly shapeId: string
  readonly codec: GeoBrepCodec
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly faceCount: number
  readonly edgeCount: number
  readonly vertexCount: number
  readonly solid: boolean
  readonly valid: boolean
  readonly area: number
  readonly volume?: number
  readonly bounds: SolidBBox
  readonly mesh: MeshData
  readonly topology: NativeBrepFilletTopology
}

function parseBrepSnapshotCore(
  value: unknown,
  label: string,
  maxTriangles: number,
  maxBytes: number,
): NativeBrepSnapshotCore {
  const record = requireRecord(value, `${label} 结果`)
  const brepBase64 = requireString(record['brepBase64'], 'brepBase64')
  const bytes = decodeBase64(brepBase64, 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `${label} 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；` +
        '请减小输入形状或减少所选边。',
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 0)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 3)
  const solid = requireBoolean(record['solid'], 'solid')
  const valid = requireBoolean(record['valid'], 'valid')
  const area = requireNonNegativeFinite(record['area'], 'area')

  const topologyRecord = requireRecord(record['topology'], 'topology')
  const topologySolid = requireBoolean(topologyRecord['solid'], 'topology.solid')
  if (topologySolid !== solid) {
    throw protocolError(`topology.solid ${String(topologySolid)} 与 solid ${String(solid)} 不一致。`)
  }
  const faceAreas = requireNumberArray(topologyRecord['faceAreas'], 'topology.faceAreas').map(
    (faceArea, index) => requireNonNegativeFinite(faceArea, `topology.faceAreas[${index}]`),
  )
  if (faceAreas.length !== faceCount) {
    throw protocolError(
      `topology.faceAreas 长度 ${faceAreas.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const faceTriangleCounts = requireNumberArray(
    topologyRecord['faceTriangleCounts'],
    'topology.faceTriangleCounts',
  ).map((count, index) =>
    requireInteger(count, `topology.faceTriangleCounts[${index}]`, 0),
  )
  if (faceTriangleCounts.length !== faceCount) {
    throw protocolError(
      `topology.faceTriangleCounts 长度 ${faceTriangleCounts.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const edges = parseMeshBrepEdges(topologyRecord['edges'], faceCount, edgeCount)

  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  const triangleCount = mesh.indices.length / 3
  if (triangleCount === 0) {
    throw protocolError(`${label} 的显示网格为空（结果 B-Rep 应该可三角化）。`)
  }
  const countedTriangles = faceTriangleCounts.reduce((sum, count) => sum + count, 0)
  if (countedTriangles !== triangleCount) {
    throw protocolError(
      `topology.faceTriangleCounts 之和 ${countedTriangles} 与网格三角形数 ${triangleCount} 不一致。`,
    )
  }
  const volumeRaw = record['volume']
  if (volumeRaw !== undefined && !solid) {
    throw protocolError('volume 只在 solid=true 时给出（开口 shell 没有体积）。')
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    faceCount,
    edgeCount,
    vertexCount,
    solid,
    valid,
    area,
    ...(volumeRaw === undefined
      ? {}
      : { volume: requireNonNegativeFinite(volumeRaw, 'volume') }),
    bounds: parseBounds(record['bounds']),
    mesh,
    topology: { solid, faceAreas, faceTriangleCounts, edges },
  }
}

/** 校验 `filletBrepEdges` 结果（P269 FilletEdge）。 */
export function parseBrepFilletResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeBrepFilletResult {
  const core = parseBrepSnapshotCore(value, 'filletBrepEdges', maxTriangles, maxBytes)
  const record = requireRecord(value, 'filletBrepEdges 结果')
  const selectedEdgeCount = requireInteger(record['selectedEdgeCount'], 'selectedEdgeCount', 1)
  if (selectedEdgeCount > core.edgeCount) {
    throw protocolError(
      `selectedEdgeCount ${selectedEdgeCount} 超过输入形状的边数 ${core.edgeCount}。`,
    )
  }
  const radius = requireNonNegativeFinite(record['radius'], 'radius')
  if (!(radius > 0)) {
    throw protocolError(`filletBrepEdges.radius 必须是正有限数（收到 ${String(radius)}）。`)
  }
  return { ...core, selectedEdgeCount, radius }
}

/** 校验 `blendBrepEdges` 结果（P305 BlendEdge）。 */
export function parseBrepBlendEdgeResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeBrepBlendEdgeResult {
  const core = parseBrepSnapshotCore(value, 'blendBrepEdges', maxTriangles, maxBytes)
  const record = requireRecord(value, 'blendBrepEdges 结果')
  const continuityRaw = requireString(record['continuity'], 'continuity')
  if (continuityRaw !== 'G1' && continuityRaw !== 'G2') {
    throw protocolError(
      `blendBrepEdges.continuity 必须是 G1/G2（收到 ${String(continuityRaw)}）。`,
    )
  }
  const selectedEdgeCount = requireInteger(record['selectedEdgeCount'], 'selectedEdgeCount', 1)
  if (selectedEdgeCount > core.edgeCount) {
    throw protocolError(
      `selectedEdgeCount ${selectedEdgeCount} 超过输入形状的边数 ${core.edgeCount}。`,
    )
  }
  const angularTolerance = requireNonNegativeFinite(
    record['angularTolerance'],
    'angularTolerance',
  )
  if (!(angularTolerance > 0)) {
    throw protocolError(
      `blendBrepEdges.angularTolerance 必须是正有限数（收到 ${String(angularTolerance)}）。`,
    )
  }
  const modeRaw = requireString(record['radiusMode'], 'radiusMode')
  if (modeRaw !== 'constant' && modeRaw !== 'two-radii' && modeRaw !== 'variable') {
    throw protocolError(
      `blendBrepEdges.radiusMode 未知：${String(modeRaw)}（只支持 constant / two-radii / variable）。`,
    )
  }
  const radiusMode = modeRaw as NativeBlendRadiusMode
  if (radiusMode === 'constant') {
    const radius = requireNonNegativeFinite(record['radius'], 'radius')
    if (!(radius > 0)) {
      throw protocolError(`blendBrepEdges.radius 必须是正有限数（收到 ${String(radius)}）。`)
    }
    return { ...core, selectedEdgeCount, continuity: continuityRaw, angularTolerance, radiusMode, radius }
  }
  if (radiusMode === 'two-radii') {
    const startRadius = requireNonNegativeFinite(record['startRadius'], 'startRadius')
    const endRadius = requireNonNegativeFinite(record['endRadius'], 'endRadius')
    if (!(startRadius > 0) || !(endRadius > 0)) {
      throw protocolError('blendBrepEdges 的 startRadius/endRadius 必须是正有限数。')
    }
    return {
      ...core,
      selectedEdgeCount,
      continuity: continuityRaw,
      angularTolerance,
      radiusMode,
      startRadius,
      endRadius,
    }
  }
  const law = requireRecord(record['radiusLaw'], 'radiusLaw')
  if (law['type'] !== 'variable') {
    throw protocolError('blendBrepEdges.radiusLaw.type 必须是 "variable"。')
  }
  const rawPoints = law['points']
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) {
    throw protocolError('blendBrepEdges.radiusLaw.points 至少需要 2 个 {t, radius}。')
  }
  const points = rawPoints.map((entry, index) => {
    const point = requireRecord(entry, `radiusLaw.points[${index}]`)
    const t = requireNonNegativeFinite(point['t'], `radiusLaw.points[${index}].t`)
    const radius = requireNonNegativeFinite(point['radius'], `radiusLaw.points[${index}].radius`)
    if (t > 1 || !(radius > 0)) {
      throw protocolError(
        `radiusLaw.points[${index}] 的 t 必须在 [0,1]、radius 必须 > 0。`,
      )
    }
    return { t, radius }
  })
  return {
    ...core,
    selectedEdgeCount,
    continuity: continuityRaw,
    angularTolerance,
    radiusMode,
    radiusLaw: { type: 'variable', points },
  }
}

/** 校验 `blendBrepSurfaces` 结果（P305 Surface Blend）。 */
export function parseBrepBlendSurfaceResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeBrepBlendSurfaceResult {
  const core = parseBrepSnapshotCore(value, 'blendBrepSurfaces', maxTriangles, maxBytes)
  const record = requireRecord(value, 'blendBrepSurfaces 结果')
  const continuityRaw = requireString(record['continuity'], 'continuity')
  if (continuityRaw !== 'G0' && continuityRaw !== 'G1') {
    throw protocolError(
      `blendBrepSurfaces.continuity 必须是 G0/G1（收到 ${String(continuityRaw)}）。`,
    )
  }
  const outputRaw = requireString(record['output'], 'output')
  if (outputRaw !== 'face' && outputRaw !== 'shell') {
    throw protocolError(
      `blendBrepSurfaces.output 必须是 face/shell（收到 ${String(outputRaw)}）。`,
    )
  }
  const output = outputRaw as 'face' | 'shell'
  const blendFaceCount = requireInteger(record['blendFaceCount'], 'blendFaceCount', 1)
  const g0Error = requireNonNegativeFinite(record['g0Error'], 'g0Error')
  const g1Error = requireNonNegativeFinite(record['g1Error'], 'g1Error')
  const sewn = requireBoolean(record['sewn'], 'sewn')
  if (output === 'shell' && sewn !== true) {
    throw protocolError('blendBrepSurfaces output="shell" 时 sewn 必须为 true。')
  }
  if (output === 'face' && sewn !== false) {
    throw protocolError('blendBrepSurfaces output="face" 时 sewn 必须为 false。')
  }
  const boundaryEdgeCount = requireInteger(record['boundaryEdgeCount'], 'boundaryEdgeCount', 2)
  const sourceFaceCount = requireInteger(record['sourceFaceCount'], 'sourceFaceCount', 1)
  const tolerance = requireNonNegativeFinite(record['tolerance'], 'tolerance')
  if (!(tolerance > 0)) {
    throw protocolError(`blendBrepSurfaces.tolerance 必须是正有限数（收到 ${String(tolerance)}）。`)
  }
  return {
    ...core,
    continuity: continuityRaw,
    output,
    blendFaceCount,
    g0Error,
    g1Error,
    sewn,
    boundaryEdgeCount,
    sourceFaceCount,
    tolerance,
  }
}

/**
 * 校验 `untrimBrepFace` 结果（P307）。
 *
 * sidecar 是另一个程序的边界：BRep 字节长度、面/边/顶点计数、逐面面积与
 * 逐面三角数、边拓扑、自然界、目标面面积都在这里判；任何一项对不上都按协议
 * 错误拒绝，宁可失败也不把畸形快照写进 `polysurface`。
 */
export function parseBrepUntrimResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeBrepUntrimResult {
  const record = requireRecord(value, 'untrimBrepFace 结果')
  const brepBase64 = requireString(record['brepBase64'], 'brepBase64')
  const bytes = decodeBase64(brepBase64, 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `untrimBrepFace 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；` +
        '请减小输入形状。',
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 0)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 1)
  const solid = requireBoolean(record['solid'], 'solid')
  const valid = requireBoolean(record['valid'], 'valid')
  const area = requireNonNegativeFinite(record['area'], 'area')
  const faceId = requireInteger(record['faceId'], 'faceId', 0)
  const previousFaceArea = requireNonNegativeFinite(
    record['previousFaceArea'],
    'previousFaceArea',
  )
  const newFaceArea = requireNonNegativeFinite(record['newFaceArea'], 'newFaceArea')
  if (!(newFaceArea > 0)) {
    throw protocolError(`untrimBrepFace.newFaceArea 必须是正有限数（收到 ${String(newFaceArea)}）。`)
  }
  const naturalBoundsRecord = requireRecord(record['naturalBounds'], 'naturalBounds')
  const naturalU = requireNumberArray(naturalBoundsRecord['u'], 'naturalBounds.u')
  const naturalV = requireNumberArray(naturalBoundsRecord['v'], 'naturalBounds.v')
  if (naturalU.length !== 2 || naturalV.length !== 2) {
    throw protocolError('naturalBounds.u / naturalBounds.v 必须各是 2 个数。')
  }
  const u: [number, number] = [
    requireFinite(naturalU[0], 'naturalBounds.u[0]'),
    requireFinite(naturalU[1], 'naturalBounds.u[1]'),
  ]
  const v: [number, number] = [
    requireFinite(naturalV[0], 'naturalBounds.v[0]'),
    requireFinite(naturalV[1], 'naturalBounds.v[1]'),
  ]
  if (!(u[1] > u[0]) || !(v[1] > v[0])) {
    throw protocolError(
      `naturalBounds 必须是递增区间（收到 u=[${String(u[0])}, ${String(u[1])}]，` +
        `v=[${String(v[0])}, ${String(v[1])}]）。`,
    )
  }
  const surfaceType = record['surfaceType']
  if (surfaceType !== 'bspline') {
    throw protocolError(`untrimBrepFace.surfaceType 必须是 'bspline'（收到 ${String(surfaceType)}）。`)
  }
  const degreeU = requireInteger(record['degreeU'], 'degreeU', 1)
  const degreeV = requireInteger(record['degreeV'], 'degreeV', 1)
  const closed = requireBoolean(record['closed'], 'closed')
  const freeEdgeCount = requireInteger(record['freeEdgeCount'], 'freeEdgeCount', 0)
  const nonManifoldEdgeCount = requireInteger(
    record['nonManifoldEdgeCount'],
    'nonManifoldEdgeCount',
    0,
  )
  const sewTolerance = requireNonNegativeFinite(record['sewTolerance'], 'sewTolerance')
  if (!(sewTolerance > 0)) {
    throw protocolError('untrimBrepFace.sewTolerance 必须是正有限数。')
  }
  const sewApplied = requireBoolean(record['sewApplied'], 'sewApplied')
  if (closed !== (freeEdgeCount === 0 && nonManifoldEdgeCount === 0)) {
    throw protocolError(
      `closed ${String(closed)} 与 freeEdgeCount/nonManifoldEdgeCount 不一致。`,
    )
  }

  const topologyRecord = requireRecord(record['topology'], 'topology')
  const topologySolid = requireBoolean(topologyRecord['solid'], 'topology.solid')
  if (topologySolid !== solid) {
    throw protocolError(`topology.solid ${String(topologySolid)} 与 solid ${String(solid)} 不一致。`)
  }
  const faceAreas = requireNumberArray(topologyRecord['faceAreas'], 'topology.faceAreas').map(
    (faceArea, index) => requireNonNegativeFinite(faceArea, `topology.faceAreas[${index}]`),
  )
  if (faceAreas.length !== faceCount) {
    throw protocolError(
      `topology.faceAreas 长度 ${faceAreas.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const faceTriangleCounts = requireNumberArray(
    topologyRecord['faceTriangleCounts'],
    'topology.faceTriangleCounts',
  ).map((count, index) =>
    requireInteger(count, `topology.faceTriangleCounts[${index}]`, 0),
  )
  if (faceTriangleCounts.length !== faceCount) {
    throw protocolError(
      `topology.faceTriangleCounts 长度 ${faceTriangleCounts.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const edges = parseMeshBrepEdges(topologyRecord['edges'], faceCount, edgeCount)

  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  const triangleCount = mesh.indices.length / 3
  if (triangleCount === 0) {
    throw protocolError('untrimBrepFace 的显示网格为空（结果 B-Rep 应该可三角化）。')
  }
  const countedTriangles = faceTriangleCounts.reduce((sum, count) => sum + count, 0)
  if (countedTriangles !== triangleCount) {
    throw protocolError(
      `topology.faceTriangleCounts 之和 ${countedTriangles} 与网格三角形数 ${triangleCount} 不一致。`,
    )
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    faceCount,
    edgeCount,
    vertexCount,
    solid,
    valid,
    area,
    bounds: parseBounds(record['bounds']),
    mesh,
    topology: { solid, faceAreas, faceTriangleCounts, edges },
    faceId,
    previousFaceArea,
    newFaceArea,
    naturalBounds: { u, v },
    surfaceType: 'bspline',
    degreeU,
    degreeV,
    closed,
    freeEdgeCount,
    nonManifoldEdgeCount,
    sewTolerance,
    sewApplied,
  }
}

/**
 * 校验 `networkSurface` 结果（P274）。
 *
 * 与 `parseBrepFilletResult` 同口径：sidecar 是另一个进程，字节长度/拓扑
 * 计数/面下标/网格自洽都在客户端再判一次；`valid` 只作旁证。曲线网建的是一张
 * 面，`solid` 必须为 false；模式/分组计数必须自洽，不接受"4 条曲线却报
 * network-2x2 但 U/V=3/1"这种前后矛盾的结果。
 */
export function parseNetworkSurfaceResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeNetworkSurfaceResult {
  const record = requireRecord(value, 'networkSurface 结果')
  const modeRaw = requireString(record['mode'], 'mode')
  if (modeRaw !== 'loft-2' && modeRaw !== 'boundary-3' && modeRaw !== 'boundary-4' && modeRaw !== 'network-2x2') {
    throw protocolError(
      `networkSurface.mode 未知：${modeRaw}（只支持 loft-2 / boundary-3 / boundary-4 / network-2x2）。`,
    )
  }
  const mode = modeRaw
  const curveCount = requireInteger(record['curveCount'], 'curveCount', 2)
  if (curveCount > 4) {
    throw protocolError(`curveCount ${curveCount} 超过 4（曲线网只接受 2–4 条曲线）。`)
  }
  const uCurveCount = requireInteger(record['uCurveCount'], 'uCurveCount', 0)
  const vCurveCount = requireInteger(record['vCurveCount'], 'vCurveCount', 0)
  if (uCurveCount + vCurveCount !== curveCount) {
    throw protocolError(
      `uCurveCount ${uCurveCount} + vCurveCount ${vCurveCount} 不等于 curveCount ${curveCount}。`,
    )
  }
  const closed = requireBoolean(record['closed'], 'closed')
  if (mode === 'loft-2') {
    if (curveCount !== 2 || uCurveCount !== 2 || vCurveCount !== 0 || closed !== false) {
      throw protocolError(
        `loft-2 结果必须满足 curveCount=2 / U=2 / V=0 / closed=false（收到 ${curveCount}/${uCurveCount}/${vCurveCount}/${String(closed)}）。`,
      )
    }
  } else {
    if (closed !== true) {
      throw protocolError(`${mode} 结果必须 closed=true。`)
    }
    if (mode === 'boundary-3' && curveCount !== 3) {
      throw protocolError(`boundary-3 的 curveCount 必须是 3（收到 ${curveCount}）。`)
    }
    if (mode === 'boundary-4' && curveCount !== 4) {
      throw protocolError(`boundary-4 的 curveCount 必须是 4（收到 ${curveCount}）。`)
    }
    if (mode === 'network-2x2' && (curveCount !== 4 || uCurveCount !== 2 || vCurveCount !== 2)) {
      throw protocolError(
        `network-2x2 结果必须满足 curveCount=4 / U=2 / V=2（收到 ${curveCount}/${uCurveCount}/${vCurveCount}）。`,
      )
    }
  }
  const surfaceType = requireString(record['surfaceType'], 'surfaceType')
  if (surfaceType !== 'bspline') {
    throw protocolError(`networkSurface.surfaceType 必须是 bspline（收到 ${surfaceType}）。`)
  }
  const degreeU = requireInteger(record['degreeU'], 'degreeU', 1)
  const degreeV = requireInteger(record['degreeV'], 'degreeV', 1)

  const brepBase64 = requireString(record['brepBase64'], 'brepBase64')
  const bytes = decodeBase64(brepBase64, 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `networkSurface 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；` +
        '请减少曲线采样点或简化输入。',
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(
      `byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`,
    )
  }
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 1)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 2)
  const solid = requireBoolean(record['solid'], 'solid')
  if (solid) {
    throw protocolError('networkSurface 结果是一张面，solid 必须为 false。')
  }
  const valid = requireBoolean(record['valid'], 'valid')
  if (!valid) {
    throw protocolError('networkSurface 返回 valid=false；sidecar 本应报 422，不能把无效面当成功。')
  }
  const area = requireNonNegativeFinite(record['area'], 'area')
  if (!(area > 0)) {
    throw protocolError(`networkSurface.area 必须是正有限数（收到 ${String(area)}）。`)
  }

  const topologyRecord = requireRecord(record['topology'], 'topology')
  const topologySolid = requireBoolean(topologyRecord['solid'], 'topology.solid')
  if (topologySolid) {
    throw protocolError('networkSurface.topology.solid 必须为 false。')
  }
  const faceAreas = requireNumberArray(topologyRecord['faceAreas'], 'topology.faceAreas').map(
    (faceArea, index) => requireNonNegativeFinite(faceArea, `topology.faceAreas[${index}]`),
  )
  if (faceAreas.length !== faceCount) {
    throw protocolError(
      `topology.faceAreas 长度 ${faceAreas.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const faceTriangleCounts = requireNumberArray(
    topologyRecord['faceTriangleCounts'],
    'topology.faceTriangleCounts',
  ).map((count, index) =>
    requireInteger(count, `topology.faceTriangleCounts[${index}]`, 0),
  )
  if (faceTriangleCounts.length !== faceCount) {
    throw protocolError(
      `topology.faceTriangleCounts 长度 ${faceTriangleCounts.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const edges = parseMeshBrepEdges(topologyRecord['edges'], faceCount, edgeCount)
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  const triangleCount = mesh.indices.length / 3
  if (triangleCount === 0) {
    throw protocolError('networkSurface 的显示网格为空（结果面应该可三角化）。')
  }
  const countedTriangles = faceTriangleCounts.reduce((sum, count) => sum + count, 0)
  if (countedTriangles !== triangleCount) {
    throw protocolError(
      `topology.faceTriangleCounts 之和 ${countedTriangles} 与网格三角形数 ${triangleCount} 不一致。`,
    )
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    faceCount,
    edgeCount,
    vertexCount,
    solid: false,
    valid,
    area,
    bounds: parseBounds(record['bounds']),
    mesh,
    topology: { solid: false, faceAreas, faceTriangleCounts, edges },
    curveCount,
    uCurveCount,
    vCurveCount,
    mode,
    closed,
    surfaceType: 'bspline',
    degreeU,
    degreeV,
  }
}

/** 解析一个有限 Vec3（protocol 结果里的边界采样点）。 */
function parseFiniteVec3(value: unknown, what: string): Vec3 {
  const point = requireVec3(value, what)
  for (const component of point) {
    if (!Number.isFinite(component)) {
      throw protocolError(`${what} 含非有限坐标。`)
    }
  }
  return point
}

/**
 * 校验 `matchSurface` 结果（P306 MatchSrf）。
 *
 * 与 `parseNetworkSurfaceResult` 同口径：sidecar 是另一个进程，BRep 长度、
 * 拓扑计数、极点网格、边界采样与偏差都在客户端再判一次。匹配**只改极点**，
 * 所以返回的 `poles` 必须矩形、行列数 >= 次数+1，且与 `degreeU/degreeV` 自洽；
 * 偏差字段必须是有限非负数（sidecar 已按内部容差判定，超过就不会返回成功）。
 */
export function parseMatchSurfaceResult(
  value: unknown,
  maxTriangles = 5_000_000,
  maxBytes = NATIVE_MESH_BREP_MAX_BYTES,
): NativeMatchSurfaceResult {
  const record = requireRecord(value, 'matchSurface 结果')
  const parseSide = (raw: unknown, what: string): NativeMatchSurfaceSide => {
    const side = requireString(raw, what)
    if (side !== 'u0' && side !== 'u1' && side !== 'v0' && side !== 'v1') {
      throw protocolError(`${what} 必须是 u0/u1/v0/v1（收到 ${side}）。`)
    }
    return side
  }
  const sourceSide = parseSide(record['sourceSide'], 'sourceSide')
  const targetSide = parseSide(record['targetSide'], 'targetSide')
  const continuityRaw = requireString(record['continuity'], 'continuity')
  if (continuityRaw !== 'G0' && continuityRaw !== 'G1' && continuityRaw !== 'G2') {
    throw protocolError(`matchSurface.continuity 未知：${continuityRaw}（只支持 G0/G1/G2）。`)
  }
  const continuity = continuityRaw
  const orientationRaw = requireString(record['orientation'], 'orientation')
  if (orientationRaw !== 'forward' && orientationRaw !== 'reversed') {
    throw protocolError(`matchSurface.orientation 未知：${orientationRaw}（只支持 forward/reversed）。`)
  }
  const changed = requireBoolean(record['changed'], 'changed')
  const surfaceType = requireString(record['surfaceType'], 'surfaceType')
  if (surfaceType !== 'bspline') {
    throw protocolError(`matchSurface.surfaceType 必须是 bspline（收到 ${surfaceType}）。`)
  }
  const degreeU = requireInteger(record['degreeU'], 'degreeU', 1, 25)
  const degreeV = requireInteger(record['degreeV'], 'degreeV', 1, 25)

  const rawPoles = record['poles']
  if (!Array.isArray(rawPoles) || rawPoles.length < 2) {
    throw protocolError('matchSurface.poles 必须是至少 2 行的二维 Vec3 数组。')
  }
  const poles: Vec3[][] = []
  let columns = -1
  for (let u = 0; u < rawPoles.length; u += 1) {
    const row = rawPoles[u]
    if (!Array.isArray(row) || row.length < 2) {
      throw protocolError(`matchSurface.poles[${u}] 必须是至少 2 列的 Vec3 数组。`)
    }
    if (columns === -1) columns = row.length
    else if (row.length !== columns) {
      throw protocolError(
        `matchSurface.poles 不是矩形网格：第 0 行 ${columns} 列，第 ${u} 行 ${row.length} 列。`,
      )
    }
    const parsedRow: Vec3[] = []
    for (let v = 0; v < row.length; v += 1) {
      parsedRow.push(parseFiniteVec3(row[v], `poles[${u}][${v}]`))
    }
    poles.push(parsedRow)
  }
  if (poles.length < degreeU + 1) {
    throw protocolError(
      `matchSurface.poles 只有 ${poles.length} 行，少于 degreeU=${degreeU}+1。`,
    )
  }
  if (columns < degreeV + 1) {
    throw protocolError(
      `matchSurface.poles 只有 ${columns} 列，少于 degreeV=${degreeV}+1。`,
    )
  }

  const deviationRecord = requireRecord(record['deviation'], 'deviation')
  const deviation: NativeMatchSurfaceDeviation = {
    samples: requireInteger(deviationRecord['samples'], 'deviation.samples', 1),
    maxPosition: requireNonNegativeFinite(deviationRecord['maxPosition'], 'deviation.maxPosition'),
    maxNormalAngleDeg: requireNonNegativeFinite(
      deviationRecord['maxNormalAngleDeg'],
      'deviation.maxNormalAngleDeg',
    ),
    maxCurvatureDelta: requireNonNegativeFinite(
      deviationRecord['maxCurvatureDelta'],
      'deviation.maxCurvatureDelta',
    ),
    positionTolerance: requireFinite(
      deviationRecord['positionTolerance'],
      'deviation.positionTolerance',
    ),
    angleToleranceDeg: requireFinite(
      deviationRecord['angleToleranceDeg'],
      'deviation.angleToleranceDeg',
    ),
    curvatureTolerance: requireFinite(
      deviationRecord['curvatureTolerance'],
      'deviation.curvatureTolerance',
    ),
  }
  for (const [key, tolerance] of [
    ['positionTolerance', deviation.positionTolerance],
    ['angleToleranceDeg', deviation.angleToleranceDeg],
    ['curvatureTolerance', deviation.curvatureTolerance],
  ] as const) {
    if (!(tolerance > 0)) throw protocolError(`deviation.${key} 必须是正数。`)
  }
  if (deviation.maxPosition > deviation.positionTolerance) {
    throw protocolError('matchSurface.deviation.maxPosition 超过容差；sidecar 本应报 422。')
  }
  if (continuity !== 'G0' && deviation.maxNormalAngleDeg > deviation.angleToleranceDeg) {
    throw protocolError('matchSurface G1/G2 的法向夹角超过容差；sidecar 本应报 422。')
  }

  const edgePoints = (raw: unknown, what: string): Vec3[] => {
    const edge = requireRecord(raw, what)
    const points = requireNumberArray(edge['points'], `${what}.points`)
    if (points.length < 6 || points.length % 3 !== 0) {
      throw protocolError(`${what}.points 必须是至少 2 个 Vec3 的扁平数组（当前 ${points.length} 个数值）。`)
    }
    const result: Vec3[] = []
    for (let index = 0; index < points.length; index += 3) {
      const x = points[index]
      const y = points[index + 1]
      const z = points[index + 2]
      if (x === undefined || y === undefined || z === undefined) {
        throw protocolError(`${what}.points 越界。`)
      }
      result.push([x, y, z])
    }
    return result
  }
  const matchedEdge = edgePoints(record['matchedEdge'], 'matchedEdge')
  const targetEdge = edgePoints(record['targetEdge'], 'targetEdge')
  if (matchedEdge.length !== targetEdge.length) {
    throw protocolError('matchSurface 的 matchedEdge 与 targetEdge 采样点数不一致。')
  }

  const brepBase64 = requireString(record['brepBase64'], 'brepBase64')
  const bytes = decodeBase64(brepBase64, 'brepBase64')
  if (bytes.length > maxBytes) {
    throw protocolError(
      `matchSurface 返回 ${bytes.length} B BRep（上限 ${maxBytes} B）；请降低控制网规模。`,
    )
  }
  const byteLength = requireInteger(record['byteLength'], 'byteLength', 1)
  if (byteLength !== bytes.length) {
    throw protocolError(`byteLength ${byteLength} 与 brepBase64 解码长度 ${bytes.length} 不一致。`)
  }
  const faceCount = requireInteger(record['faceCount'], 'faceCount', 1)
  const edgeCount = requireInteger(record['edgeCount'], 'edgeCount', 1)
  const vertexCount = requireInteger(record['vertexCount'], 'vertexCount', 2)
  const solid = requireBoolean(record['solid'], 'solid')
  if (solid) throw protocolError('matchSurface 结果是一张面，solid 必须为 false。')
  const valid = requireBoolean(record['valid'], 'valid')
  if (!valid) {
    throw protocolError('matchSurface 返回 valid=false；sidecar 本应报 422，不能把无效面当成功。')
  }
  const area = requireNonNegativeFinite(record['area'], 'area')
  if (!(area > 0)) {
    throw protocolError(`matchSurface.area 必须是正有限数（收到 ${String(area)}）。`)
  }

  const topologyRecord = requireRecord(record['topology'], 'topology')
  if (requireBoolean(topologyRecord['solid'], 'topology.solid')) {
    throw protocolError('matchSurface.topology.solid 必须为 false。')
  }
  const faceAreas = requireNumberArray(topologyRecord['faceAreas'], 'topology.faceAreas').map(
    (faceArea, index) => requireNonNegativeFinite(faceArea, `topology.faceAreas[${index}]`),
  )
  if (faceAreas.length !== faceCount) {
    throw protocolError(
      `topology.faceAreas 长度 ${faceAreas.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const faceTriangleCounts = requireNumberArray(
    topologyRecord['faceTriangleCounts'],
    'topology.faceTriangleCounts',
  ).map((count, index) => requireInteger(count, `topology.faceTriangleCounts[${index}]`, 0))
  if (faceTriangleCounts.length !== faceCount) {
    throw protocolError(
      `topology.faceTriangleCounts 长度 ${faceTriangleCounts.length} 与 faceCount ${faceCount} 不一致。`,
    )
  }
  const edges = parseMeshBrepEdges(topologyRecord['edges'], faceCount, edgeCount)
  const mesh = parseWireMesh(record['mesh'], faceCount, maxTriangles)
  const triangleCount = mesh.indices.length / 3
  if (triangleCount === 0) {
    throw protocolError('matchSurface 的显示网格为空（结果面应该可三角化）。')
  }
  const countedTriangles = faceTriangleCounts.reduce((sum, count) => sum + count, 0)
  if (countedTriangles !== triangleCount) {
    throw protocolError(
      `topology.faceTriangleCounts 之和 ${countedTriangles} 与网格三角形数 ${triangleCount} 不一致。`,
    )
  }

  return {
    shapeId: requireString(record['shapeId'], 'shapeId'),
    codec: OCCT_BREP_CODEC,
    bytes,
    byteLength,
    faceCount,
    edgeCount,
    vertexCount,
    solid: false,
    valid,
    area,
    bounds: parseBounds(record['bounds']),
    mesh,
    topology: { solid: false, faceAreas, faceTriangleCounts, edges },
    surfaceType: 'bspline',
    degreeU,
    degreeV,
    poles,
    sourceSide,
    targetSide,
    continuity,
    orientation: orientationRaw,
    changed,
    deviation,
    matchedEdge,
    targetEdge,
  }
}
