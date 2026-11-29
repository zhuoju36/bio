/**
 * 三维几何对象层的**唯一契约**：文档结构、对象定义、图层、样式与计数器。
 *
 * 这一层刻意不依赖 DOM / Node / OCCT / cordis：内核 worker、HTTP 路由和
 * cad3d 客户端都从这里取类型，序列化格式才能保持一致。字段名一旦发布就是
 * 外部协议的一部分，改动必须同步升级 `version`。
 */

/** 米制坐标（右手系，单位 m）。 */
export type Vec3 = readonly [number, number, number]

/**
 * 建筑几何文档版本（P231 起为 3）。
 *
 * v3 的核心变化：**曲线自带坐标**。line/polyline/circle/arc/ellipse/spline/
 * nurbs-curve 不再引用 `point` 对象，端点/圆心/拟合点/极点直接存 `Vec3`；
 * 曲面与注释仍然引用点。`parseArchDocument` 负责把 v1/v2 迁移成 v3。
 */
export const ARCH_DOCUMENT_VERSION = 3

/** 形如 `pt-1` / `cv-1` / `sf-1` / `ms-1`；前缀由对象类型决定。 */
export type GeoObjectId = string

/** 形如 `ly-1`；图层编号与对象编号一样只增不减（见 `counters.layer`）。 */
export type GeoLayerId = string

/**
 * 对象类型。线/折线/圆/弧/椭圆/样条/真 NURBS 都属于“曲线”，共用 `cv-` 前缀与
 * `counters.curve` 计数器；面（平面 + 拉伸/旋转/放样/扫掠/patch）都是 `sf-`，
 * 共用 `counters.surface` 计数器；点是 `pt-`；三角网格是 `ms-`；注释对象
 * （尺寸/文字/引线/标高）共用 `an-` 前缀与 `counters.annotation` 计数器。
 */
export type GeoObjectKind =
  | 'point'
  | 'line'
  | 'polyline'
  | 'circle'
  | 'arc'
  | 'ellipse'
  | 'spline'
  | 'trimmed-curve'
  | 'offset-curve'
  | 'nurbs-curve'
  | 'planar-surface'
  | 'extrude-surface'
  | 'revolve-surface'
  | 'loft-surface'
  | 'sweep-surface'
  | 'patch-surface'
  | 'mesh'
  | 'linear-dimension'
  | 'text'
  | 'leader'
  | 'level'

/**
 * 对象级样式：**覆盖**图层（ByLayer）而不是替代它。
 *
 * `visible` / `locked` / `color` 的语义见 `effectiveGeoStyle`：
 * 图层隐藏/锁定优先，对象只能进一步关闭可见、进一步锁定、覆盖颜色。
 *
 * `group` 已废弃：分组不再承担“图层”职责（P171 起按图层归属），保留字段只为
 * 不破坏既有文档与客户端序列化；新代码不要写它。
 */
export interface GeoStyle {
  name?: string
  color?: string
  visible?: boolean
  locked?: boolean
  /** @deprecated 用对象归属的 `layerId` 组织图层；该字段不参与任何图层语义。 */
  group?: string
}

/**
 * 图层定义。颜色缺省表示“继承主题”，不是默认黑；`visible` / `locked` 是
 * ByLayer 的权威值，对象级样式只能在其之上收紧。
 *
 * `parentId` 是预留的嵌套关系：P171 的面板仍是平级列表，但校验器已经要求
 * 父引用存在且无环，等 UI 支持树形时不需要再改文档格式。
 */
export interface LayerDef {
  id: GeoLayerId
  /** 1–64 字符、非空、无控制字符，且在文档内不区分大小写唯一。 */
  name: string
  /** `#RRGGBB`；缺省（不写键）= 继承主题。 */
  color?: string
  visible: boolean
  locked: boolean
  /** 有限整数，面板顺序（不要求连续）。 */
  order: number
  parentId?: GeoLayerId
}

export interface GeoPointDef {
  kind: 'point'
  id: GeoObjectId
  layerId: GeoLayerId
  point: Vec3
  style?: GeoStyle
}

/**
 * 直线：两端点自带坐标（P231/v3）。
 *
 * 端点不得在容差内重合。曲线不再引用 point 对象，因此移动/删除点是纯粹的
 * 点操作，不会让直线跟着变，也不会被引用保护挡住。
 */
export interface GeoLineDef {
  kind: 'line'
  id: GeoObjectId
  layerId: GeoLayerId
  start: Vec3
  end: Vec3
  style?: GeoStyle
}

/**
 * 折线：顶点自带坐标（P231/v3）。`closed` 表示首尾自动闭合，**不要**在 `points`
 * 里重复第一个点（首尾坐标重合会被校验判为重复点）。闭合折线至少 3 点
 * （2 点闭合等于原路折返，没有面积语义）。
 */
export interface GeoPolylineDef {
  kind: 'polyline'
  id: GeoObjectId
  layerId: GeoLayerId
  points: readonly Vec3[]
  closed: boolean
  style?: GeoStyle
}

/**
 * 圆：圆心自带坐标（P231/v3），法向决定圆所在平面。`normal` 在文档里可以不是
 * 单位向量，校验只要求非零且长度 > tolerance；读取几何时一律归一化，这样
 * 客户端不必为“保存的向量被缩放”写兼容分支。
 */
export interface GeoCircleDef {
  kind: 'circle'
  id: GeoObjectId
  layerId: GeoLayerId
  center: Vec3
  normal: Vec3
  /** 半径（m），必须有限且 > tolerance。 */
  radius: number
  style?: GeoStyle
}

/**
 * 三点弧：起点、经过点、终点自带坐标（P231/v3），三点不得共线/重合。
 * 弧的平面/圆心/半径由三点唯一确定，不需要另存；方向由 `through` 决定
 * （从 start 到 end 的弧必须经过 through）。
 */
export interface GeoArcDef {
  kind: 'arc'
  id: GeoObjectId
  layerId: GeoLayerId
  start: Vec3
  through: Vec3
  end: Vec3
  style?: GeoStyle
}

/**
 * 椭圆：圆心自带坐标（P231/v3）+ 平面法向 + 长短半轴。`rotation` 是绕法向的
 * 弧度，0 表示使用自动正交基（与圆/椭圆的采样基一致）。文档约束
 * `majorRadius ≥ minorRadius`。
 */
export interface GeoEllipseDef {
  kind: 'ellipse'
  id: GeoObjectId
  layerId: GeoLayerId
  center: Vec3
  normal: Vec3
  majorRadius: number
  minorRadius: number
  rotation: number
  style?: GeoStyle
}

/**
 * 过拟合点的样条：`fitPoints` 是自带坐标的拟合点序列（P231/v3），曲线必须经过
 * 每个点。`closed` 时首尾自动相接，不要在数组里重复第一个点。
 */
export interface GeoSplineDef {
  kind: 'spline'
  id: GeoObjectId
  layerId: GeoLayerId
  fitPoints: readonly Vec3[]
  closed: boolean
  style?: GeoStyle
}

/**
 * 修剪曲线：把内核的修剪结果落成**可保存的文档对象**。
 *
 * `source` 必须是“可内核化”的曲线（圆/弧/椭圆/样条/NURBS，或另一条修剪/偏移
 * 曲线）。**不接受 line/polyline**：M2b 的内核没有精确直线/折线曲线，链式 spec
 * 也换不出内核能执行的 base；这类输入在校验阶段报 `geo-trimmed-curve-invalid`
 * 并给出改法。
 *
 * `start` / `end` 是**归一化参数**（`0 <= start < end <= 1`），与内核
 * `trimGeoCurve` 同口径。几何长度/端点的精确值以内核为准，文档层不重算。
 */
export interface GeoTrimmedCurveDef {
  kind: 'trimmed-curve'
  id: GeoObjectId
  layerId: GeoLayerId
  source: GeoObjectId
  start: number
  end: number
  style?: GeoStyle
}

/**
 * 偏移曲线：把内核的平面偏移结果落成文档对象。`distance` 单位米、有限且非零：
 * 正 = 离心/外扩（圆/弧/椭圆半径增大），负 = 向心/内缩，与内核 `offsetGeoCurve` 一致。
 *
 * 与 {@link GeoTrimmedCurveDef} 的 source 白名单**不同**：偏移只接受圆/弧/椭圆，
 * 或最终回溯到它们的 trimmed/offset 链；样条/直线/折线与 NURBS 没有可用的平面
 * 法向，内核 `offsetGeoCurve` 接不住。偏移后的精确长度/包围盒以内核为准，
 * 文档层只保存“源 + 距离”。
 */
export interface GeoOffsetCurveDef {
  kind: 'offset-curve'
  id: GeoObjectId
  layerId: GeoLayerId
  source: GeoObjectId
  distance: number
  style?: GeoStyle
}

/**
 * 真 NURBS 控制点曲线（P206/阶段 B）：把内核 `createGeoNurbsCurve` 的输入
 * 落成**可保存/撤销/图层化**的文档对象。
 *
 * 与 {@link GeoSplineDef} 的分工：样条只保存“必须经过的拟合点”，曲线是内核逼近
 * 的结果；这里保存**极点 + 权 + 节点**，曲线由这四者唯一确定，读回即可精确重建。
 *
 * `controlPoints` 是**极点坐标**（P231/v3 起自带坐标）：曲线是自包含几何，移动
 * 极点不再通过 point 对象、而是改这个数组。`weights` 缺省 = 非有理曲线；给出时
 * 长度必须等于极点数，全部为正有限数（全相等时 OCCT 会退化成非有理，这是数学
 * 定义而非数据丢失）。
 *
 * 节点口径与内核 `Geom_BSplineCurve_1` 完全一致：非周期
 * `sum(multiplicities) = poles + degree + 1`，周期
 * `sum(multiplicities) - multiplicities[0] = poles`（首尾重数相等且 ≤ degree）。
 */
export interface GeoNurbsCurveDef {
  kind: 'nurbs-curve'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 曲线次数；1..25（OCCT 的 `MaxDegree()`）。 */
  degree: number
  /** 极点坐标（按顺序，不重复）；至少 degree+1 个。 */
  controlPoints: readonly Vec3[]
  /** 有理权值；缺省 = 非有理。长度 = controlPoints。 */
  weights?: readonly number[]
  /** 节点值：长度 ≥ 2、有限且严格升序。 */
  knots: readonly number[]
  /** 节点重数：与 knots 等长、正整数，上限见内核同口径校验。 */
  multiplicities: readonly number[]
  /** 周期曲线标志；必须原样传给内核，不能按数据“猜”。 */
  periodic: boolean
  style?: GeoStyle
}

/**
 * 平行四边形：origin、origin+u、origin+u+v、origin+v。
 * `u` / `v` 是**点引用**（向量 = 该点 − origin），不是向量本身。
 */
export interface GeoPlanarSurfaceDef {
  kind: 'planar-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  origin: GeoObjectId
  u: GeoObjectId
  v: GeoObjectId
  style?: GeoStyle
}

/**
 * 拉伸曲面：闭合轮廓沿 `vector` 平移扫出的曲面。
 *
 * `profile` 是**闭合轮廓的点引用**（≥3、互不重复，首点不要重复——闭合由曲面语义
 * 自动完成）；`vector` 同时表达方向与长度，长度必须大于文档容差。
 */
export interface GeoExtrudeSurfaceDef {
  kind: 'extrude-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  profile: readonly GeoObjectId[]
  vector: Vec3
  style?: GeoStyle
}

/**
 * 旋转曲面：闭合轮廓绕 `(axisOrigin, axisDirection)` 旋转 `angle` 弧度。
 *
 * `axisDirection` 与拉伸向量一样只要求非零（读取几何时归一化）；`angle` 落在
 * (0, 2π]，恰好 2π 表示整圈旋转。
 */
export interface GeoRevolveSurfaceDef {
  kind: 'revolve-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  profile: readonly GeoObjectId[]
  axisOrigin: Vec3
  axisDirection: Vec3
  angle: number
  style?: GeoStyle
}

/**
 * 放样曲面：至少 2 个闭合截面，每个 ≥3 点且**点数一致**（截面按顺序一一对应）。
 *
 * 同一放样内所有截面的点 id 互不重复：M3 不做跨截面拓扑合并，一个点同时出现在
 * 两个截面只会得到零厚度过渡；等内核支持共享截面边时再放宽。
 */
export interface GeoLoftSurfaceDef {
  kind: 'loft-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  sections: readonly (readonly GeoObjectId[])[]
  style?: GeoStyle
}

/**
 * 扫掠曲面：闭合轮廓沿路径点序列平移/旋转扫出。
 *
 * `path` 是路径**控制点**（≥2），相邻点可以重合：文档层只保存引用，不在这里
 * 判“零长段”——那是内核建的 wire，能否使用由内核决定（与 `GeoSurfaceSpec` 的
 * 分工一致）。`profile` 与 `path` 各自不得重复引用同一个点。
 */
export interface GeoSweepSurfaceDef {
  kind: 'sweep-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  profile: readonly GeoObjectId[]
  path: readonly GeoObjectId[]
  style?: GeoStyle
}

/**
 * 四边 patch 曲面：恰好 4 条边界折线，每条 ≥2 点。
 *
 * 四条边界的点 id 在对象内互不重复（相邻边界的共享角点需要另建 point），
 * 因为 M3 的 patch 不做修剪/共享边；由内核判断四条边能否围出可建的 patch。
 */
export interface GeoPatchSurfaceDef {
  kind: 'patch-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  boundaries: readonly (readonly GeoObjectId[])[]
  style?: GeoStyle
}

/**
 * 单对象网格的解码字节上限（positions + indices + normals 之和）：16 MB。
 *
 * 文档/HTTP 以 base64 传输，膨胀约 4/3；限制的是**解码后**的字节数，因为
 * 内存与渲染成本由解码结果决定。超限报 `geo-mesh-too-large`。
 */
export const GEO_MESH_MAX_BYTES = 16 * 1024 * 1024

/**
 * 三角网格文档对象（P176/M5b）：把 M5a 的 `MeshData` 存成可保存/撤销/图层化的
 * 文档对象。
 *
 * 存储形态刻意用**小端 TypedArray 字节的 base64**，而不是数字数组：
 *  - 三角网格动辄上万顶点，JSON 数字数组体积是二进制 base64 的 3–5 倍；
 *  - base64 是字符串，能直接进现有 JSON 文档与 HTTP，不需要新的二进制帧；
 *  - 端序固定为小端，Node 与浏览器解码结果一致（编解码见 `query.ts`）。
 *
 * `positions` 是 x,y,z 连续（顶点数 = 长度/3），`indices` 每 3 个一三角，
 * `normals` 可选但给了就必须与顶点数匹配。网格**不引用任何其它对象**：
 * `refsOf` 返回空数组，删除保护/级联对它没有下游。
 */
export interface GeoMeshDef {
  kind: 'mesh'
  id: GeoObjectId
  layerId: GeoLayerId
  /** Float32Array 小端字节的 base64（x,y,z 连续）。 */
  positionsBase64: string
  /** Uint32Array 小端字节的 base64（每 3 个一三角）。 */
  indicesBase64: string
  /** Float32Array 小端字节，长度 = 顶点数*3；可缺省。 */
  normalsBase64?: string
  triangleCount: number
  vertexCount: number
  style?: GeoStyle
}

/**
 * 存储/HTTP 边界之间传递的**解码后**网格。
 *
 * 文档里是 base64 字符串，写闸门与内核需要 TypedArray；两者在
 * `encodeMesh` / `decodeMeshDef` 之间转换，避免每次操作都重新解析 JSON。
 */
export interface GeoMeshInput {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly normals?: Float32Array
}

/**
 * 注释对象族（P216）：线性尺寸、文字、引线、标高。
 *
 * 注释只保存**引用与标注参数**，不保存渲染结果（文字轮廓、尺寸箭头、引线箭头
 * 都由客户端按样式绘制）。因此移动被引用的点后，尺寸测量值、文字/标高的锚点
 * 与包围盒自动跟随，不需要重算文档对象。
 *
 * 四个 kind 共用 `an-` 前缀与 `counters.annotation` 计数器，和曲线/曲面各自
 * 共用计数器同一口径；删除不回收编号。
 */
export type GeoAnnotationKind = 'linear-dimension' | 'text' | 'leader' | 'level'

/** 尺寸/标高文字的缺省小数位（与 UI 显示同口径）。 */
export const GEO_ANNOTATION_DEFAULT_PRECISION = 3

/** 尺寸/标高 `precision` 的合法范围：0..6 位小数。 */
export const GEO_ANNOTATION_MAX_PRECISION = 6

/** 文字/引线文本与 `textOverride` 的长度上限（字符数）。 */
export const GEO_ANNOTATION_MAX_TEXT_LENGTH = 512

/**
 * 线性尺寸：测量两个点引用之间的直线距离，尺寸线相对测量线平移 `offset`。
 *
 * `offset` 是**米制位移向量**（不是距离标量）：它决定尺寸线往哪个方向偏、
 * 偏多少。`textOverride` 缺省时由客户端用 `precision` 格式化测量值；
 * `precision` 缺省 3、合法范围 0..6。
 */
export interface GeoLinearDimensionDef {
  kind: 'linear-dimension'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 测量起点（point 引用）。 */
  start: GeoObjectId
  /** 测量终点（point 引用）；不得与 start 是同一个点。 */
  end: GeoObjectId
  /** 尺寸线相对测量线的位移（米，分量都是有限数）。 */
  offset: Vec3
  /** 覆盖自动测量文字；长度 1..512。 */
  textOverride?: string
  /** 测量值小数位，0..6，缺省 3。 */
  precision?: number
  style?: GeoStyle
}

/** 单行文字：锚点引用 + 内容 + 字高（米）。 */
export interface GeoTextDef {
  kind: 'text'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 文字锚点（point 引用）。 */
  position: GeoObjectId
  /** 文字内容，长度 1..512。 */
  text: string
  /** 字高（米），有限且 > 0。 */
  height: number
  /** 绕文字平面法向的旋转弧度，缺省 0。 */
  rotation?: number
  style?: GeoStyle
}

/** 引线：至少 2 个点引用组成的折线，末端显示文字。 */
export interface GeoLeaderDef {
  kind: 'leader'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 引线折线顶点（point 引用，≥2、同一引线内不重复）。 */
  points: readonly GeoObjectId[]
  /** 引线文字，长度 1..512。 */
  text: string
  /** 字高（米），有限且 > 0。 */
  height: number
  style?: GeoStyle
}

/**
 * 标高：锚点引用 + 自动取该点 Z 坐标作标高值。
 *
 * 建筑专业的“标高”默认显示锚点的绝对高程（米）；`textOverride` 可覆盖成
 * “±0.000”等本地写法，`precision` 缺省 3、合法 0..6。
 */
export interface GeoLevelDef {
  kind: 'level'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 标高所在点（point 引用）。 */
  point: GeoObjectId
  /** 覆盖自动标高文字；长度 1..512。 */
  textOverride?: string
  /** 标高值小数位，0..6，缺省 3。 */
  precision?: number
  style?: GeoStyle
}

export type GeoAnnotationDef =
  | GeoLinearDimensionDef
  | GeoTextDef
  | GeoLeaderDef
  | GeoLevelDef

/** 注释 kind 的历史清单；统计/查询共用，避免多处枚举漂移。 */
const GEO_ANNOTATION_KINDS: readonly GeoAnnotationKind[] = [
  'linear-dimension',
  'text',
  'leader',
  'level',
]

export function isAnnotationKind(kind: GeoObjectKind): kind is GeoAnnotationKind {
  return GEO_ANNOTATION_KINDS.some((candidate) => candidate === kind)
}

/** 曲线族：所有 `cv-` 对象。查询函数按 kind 分派，不要在这里做联合假设。 */
export type GeoCurveDef =
  | GeoLineDef
  | GeoPolylineDef
  | GeoCircleDef
  | GeoArcDef
  | GeoEllipseDef
  | GeoSplineDef
  | GeoTrimmedCurveDef
  | GeoOffsetCurveDef
  | GeoNurbsCurveDef

/**
 * 可被内核直接建出精确曲线的 kind，也是 **trimmed 的 source 白名单**与
 * `resolveCurveChain` 能解出 base 的 kind 集合。
 *
 * `line` / `polyline` 不在其中：M2b 没有精确直线/折线曲线；把它们放进链里会让
 * `resolveCurveChain` 走到一个内核接不住的 base，所以在文档层就拒掉。
 *
 * **offset 的白名单更窄**（只接受圆/弧/椭圆及其 trimmed/offset 链）：NURBS 是
 * 有控制点的自由曲线，内核没有平面法向可用，`offsetGeoCurve` 接不住。这一点由
 * 校验器按“链上最内层 base kind”单独判断，不能复用本清单。
 */
export type GeoKernelCurveKind =
  | 'circle'
  | 'arc'
  | 'ellipse'
  | 'spline'
  | 'nurbs-curve'
  | 'trimmed-curve'
  | 'offset-curve'

const GEO_KERNEL_CURVE_KINDS: readonly GeoKernelCurveKind[] = [
  'circle',
  'arc',
  'ellipse',
  'spline',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
]

/** 可内核化 curve kind 的完整清单；校验器拼错误信息用（避免手写枚举漂移）。 */
export const KERNEL_CURVE_KINDS: readonly GeoKernelCurveKind[] = GEO_KERNEL_CURVE_KINDS

/** kind 是否能作为 trimmed/offset 的 source，或链式解出内核曲线 spec。 */
export function isKernelCurveKind(kind: GeoObjectKind): kind is GeoKernelCurveKind {
  return GEO_KERNEL_CURVE_KINDS.some((candidate) => candidate === kind)
}

/**
 * 曲面族：所有 `sf-` 对象。平面面与五种生成曲面共用 `counters.surface`。
 *
 * 曲面之间**不互相引用**（M3 不做修剪/布尔），引用只到 point；查询与存储可以
 * 把这一族当成“带一组/多组点引用的对象”统一处理。
 */
export type GeoSurfaceObjectDef =
  | GeoPlanarSurfaceDef
  | GeoExtrudeSurfaceDef
  | GeoRevolveSurfaceDef
  | GeoLoftSurfaceDef
  | GeoSweepSurfaceDef
  | GeoPatchSurfaceDef

export type GeoSurfaceKind = GeoSurfaceObjectDef['kind']

/** 全部曲面 kind；`isSurfaceKind` 与统计/查询共用，避免三处清单漂移。 */
const GEO_SURFACE_KINDS: readonly GeoSurfaceKind[] = [
  'planar-surface',
  'extrude-surface',
  'revolve-surface',
  'loft-surface',
  'sweep-surface',
  'patch-surface',
]

/**
 * kind 是否属于曲面族。
 *
 * 接受 `GeoObjectKind` 而不是字符串：调用方（校验器、存储、HTTP）都已经把
 * kind 收窄过一次，这里再接受任意字符串只会让“未知 kind”被误判为曲面。
 */
export function isSurfaceKind(kind: GeoObjectKind): kind is GeoSurfaceKind {
  return GEO_SURFACE_KINDS.some((candidate) => candidate === kind)
}

export type GeoObjectDef =
  | GeoPointDef
  | GeoCurveDef
  | GeoSurfaceObjectDef
  | GeoMeshDef
  | GeoAnnotationDef

/**
 * 已用编号（每个类型独立）。删除对象/图层**不回收**编号，保存/重开后 id 必须稳定，
 * 因此计数器随文档持久化。所有曲线共用一个 `curve` 计数器。
 */
export interface GeoCounters {
  point: number
  curve: number
  surface: number
  /** 网格对象数（`ms-N`，P176/M5b）；删除也不回收编号。 */
  mesh: number
  /**
   * 注释对象数（`an-N`，P216）。尺寸/文字/引线/标高共用一个计数器。
   *
   * 类型上保留可选：P216 之前的 v2 文档没有这个字段，`parseArchDocument`
   * 打开时补 0（与 `mesh` 同口径）；但校验器仍要求文档**写出**时字段齐全，
   * 直接调用 `validateArchDocument` 对缺字段报 `geo-counters-invalid`。
   * 这样老文档能打开、新代码却不会误以为可以漏写计数器。
   */
  annotation?: number
  /** 已创建的图层数；删除图层也不回退（`ly-N` 不复用）。 */
  layer: number
}

/**
 * 建筑几何文档（v3：曲线自带坐标）。
 *
 * `layers` 非空且 `currentLayerId` 必须指向其中一层：新建对象一律进入当前层
 * （Rhino 语义），对象自身的 `layerId` 必须存在。版本迁移见 `parseArchDocument`：
 * v1 补默认图层、v2 把曲线点引用解析成坐标，写出永远是 v3。
 */
export interface ArchDocument {
  readonly format: 'bio-arch'
  readonly version: typeof ARCH_DOCUMENT_VERSION
  readonly units: 'm'
  /** 几何容差（m），默认 1e-6；必须有限且 > 0。 */
  readonly tolerance: number
  /** 至少一层；默认文档只有 `ly-1`「默认图层」。 */
  readonly layers: readonly LayerDef[]
  readonly currentLayerId: GeoLayerId
  readonly counters: GeoCounters
  readonly objects: readonly GeoObjectDef[]
}
