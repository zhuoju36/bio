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
 * 建筑几何文档版本（P233 起为 4）。
 *
 * v3 的核心变化：**曲线自带坐标**。line/polyline/circle/arc/ellipse/spline/
 * nurbs-curve 不再引用 `point` 对象，端点/圆心/拟合点/极点直接存 `Vec3`。
 *
 * v4 的核心变化：**曲面引用曲线**。planar/extrude/revolve/loft/sweep/patch 不再
 * 引用点数组，而是引用曲线 id（`cv-N`）；曲面几何由曲线坐标在查询时解析，不存
 * B-rep。新增 `trimmed-surface` / `joined-surface` 保存修剪/缝合的来源历史。
 * 注释仍然引用点。`parseArchDocument` 负责把 v1/v2/v3 迁移成 v4。
 *
 * P237/B1 的块对象（`block-definition` / `block-instance`）是 v4 的**纯增量扩展**：
 * 不改变任何既有 kind 的字段语义，旧 v4 文档缺 `counters.block` 时由
 * `parseArchDocument` 补 0；因此不升 `version`（新 kind 只在客户端读到时才出现）。
 */
export const ARCH_DOCUMENT_VERSION = 4

/** 形如 `pt-1` / `cv-1` / `sf-1` / `ms-1`；前缀由对象类型决定。 */
export type GeoObjectId = string

/** 形如 `ly-1`；图层编号与对象编号一样只增不减（见 `counters.layer`）。 */
export type GeoLayerId = string

/**
 * 对象类型。线/折线/圆/弧/椭圆/样条/真 NURBS 都属于“曲线”，共用 `cv-` 前缀与
 * `counters.curve` 计数器；面（平面 + 拉伸/旋转/放样/扫掠/patch）都是 `sf-`，
 * 共用 `counters.surface` 计数器；点是 `pt-`；三角网格是 `ms-`；注释对象
 * （尺寸/文字/引线/标高）共用 `an-` 前缀与 `counters.annotation` 计数器。
 *
 * P237/B1 起新增块族：块定义是 `blk-`、块实例是 `bin-`，两者共用
 * `counters.block` 计数器（见 {@link GeoBlockDefinitionDef} / {@link GeoBlockInstanceDef}）。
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
  | 'nurbs-surface'
  | 'planar-surface'
  | 'extrude-surface'
  | 'revolve-surface'
  | 'loft-surface'
  | 'sweep-surface'
  | 'patch-surface'
  | 'trimmed-surface'
  | 'joined-surface'
  | 'offset-surface'
  | 'shell-surface'
  | 'polysurface'
  | 'mesh'
  | 'linear-dimension'
  | 'text'
  | 'leader'
  | 'level'
  | 'block-definition'
  | 'block-instance'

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
 *
 * @deprecated 曲线统一后直线以 `nurbs-curve`（`primitive: { kind: 'line' }`）存储；
 * 本定义保留是为了不打断尚未迁移的调用方，**Stage 3 删除**。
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
 *
 * @deprecated 曲线统一后折线以 `nurbs-curve`（`primitive: { kind: 'polyline' }`）
 * 存储；本定义保留是为不打断尚未迁移的调用方，**Stage 3 删除**。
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
 *
 * @deprecated 曲线统一后圆以 `nurbs-curve`（`primitive: { kind: 'circle' }`）存储；
 * 本定义保留是为不打断尚未迁移的调用方，**Stage 3 删除**。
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
 *
 * @deprecated 曲线统一后弧以 `nurbs-curve`（`primitive: { kind: 'arc' }`）存储；
 * 本定义保留是为不打断尚未迁移的调用方，**Stage 3 删除**。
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
 *
 * @deprecated 曲线统一后椭圆以 `nurbs-curve`（`primitive: { kind: 'ellipse' }`）
 * 存储；本定义保留是为不打断尚未迁移的调用方，**Stage 3 删除**。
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
 *
 * @deprecated 曲线统一后样条以 `nurbs-curve`（`primitive: { kind: 'spline' }`）存储；
 * 本定义保留是为不打断尚未迁移的调用方，**Stage 3 删除**。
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
 * 初等曲线参数：`nurbs-curve` 的**派生提示**（曲线统一 Stage 1）。
 *
 * 曲线统一后文档只以 `nurbs-curve` 存几何真值；这里的参数**不是**第二份真值，
 * 而是给"知道这是线/折线/圆/弧/椭圆/样条才做得好"的算法一个入口：对象捕捉、
 * 精确 offset、圆弧起止角、导出到 3dm/dxf/IFC，以及用户面板显示。
 *
 * 因此有三条硬约束：
 * - 有提示时加载期必须能被分类器在容差内重新识别成同一组参数，否则报
 *   `geo-nurbs-primitive-mismatch`（见 `validateArchDocument`）；
 * - 几何编辑（拖极点、改权/节点、修剪、布尔）后提示必须重算或删除；丢弃提示
 *   是安全的，`curvePrimitive`/`classifyNurbsCurve` 会从 NURBS 重新识别；
 * - 读取几何一律以 NURBS 为准，提示不能"覆盖"曲线几何。
 *
 * `primitive.kind` 与 `GeoNurbsCurveDef.kind` 是两件事：前者是"这条 NURBS 恰好
 * 是哪种初等曲线"，后者永远是 `'nurbs-curve'`。
 */
export type GeoCurvePrimitive =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | { kind: 'polyline'; vertices: readonly Vec3[]; closed: boolean }
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  | {
      kind: 'arc'
      center: Vec3
      normal: Vec3
      radius: number
      /** 起点角（弧度，绕 normal 逆时针）；与 `endAngle` 一起给出方向与跨度。 */
      startAngle: number
      endAngle: number
    }
  | {
      kind: 'ellipse'
      center: Vec3
      normal: Vec3
      majorRadius: number
      minorRadius: number
      /** 长轴相对 `planeBasis(normal)` 的转角（弧度）。 */
      rotation: number
    }
  | { kind: 'spline'; fitPoints: readonly Vec3[]; closed: boolean }

/** 初等曲线提示的种类（`curveKindOf` 的返回值用；不含自由 NURBS）。 */
export type GeoCurvePrimitiveKind = GeoCurvePrimitive['kind']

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
  /**
   * 初等曲线提示（**派生提示，不是第二份真值**）。
   *
   * 给出时加载期会重分类比对：形状不合法或与 NURBS 识别结果不一致直接报
   * `geo-nurbs-primitive-mismatch`，不做静默修正。几何编辑后由编辑方重算或删除
   * 该字段（删除后 `curvePrimitive` 会用分类结果补上，读几何仍以 NURBS 为准）。
   */
  primitive?: GeoCurvePrimitive
  style?: GeoStyle
}

/**
 * 文档级 NURBS 曲面（P293）：把内核 B 样条曲面的**控制网**落成可保存/撤销的
 * 文档对象。
 *
 * 与 S5 原生临时控制网会话的区别：那个会话只在 sidecar 里存在，不写文档、
 * 不占 undo；本对象是**文档真值**——极点/权/节点随文档保存、重开、撤销，显示与
 * 编辑由 native sidecar 按控制网重建（wasm 后端没有控制网能力，能力表为
 * `surfaceControlNet: false`）。
 *
 * 为什么新增 kind 而不是给现有参数曲面加可选 `controlNet`：planar/extrude/
 * revolve/loft/sweep/patch 的几何真值是**曲线引用 + 生成参数**，加一份控制网会
 * 出现"两套真值谁优先"的问题，并且删除保护/重建链/校验都要按 kind 分叉。新 kind
 * 与 `nurbs-curve` 同构：自包含、可精确重建、不破坏参数曲面。
 *
 * 节点口径与曲线一致（`Geom_BSplineSurface_1`）：非周期
 * `sum(multiplicitiesU) = 极点行数 + degreeU + 1`，V 方向同理。**本阶段只接受
 * clamped 均匀节点**（与 native `createBsplineSurface` 生成的节点一致），因为
 * 内核/原生两侧都还没有任意节点向量的构造入口；节点插入/删除与一般曲面转 NURBS
 * 明确未做（见 docs/p293-nurbs-surface.md）。
 */
export interface GeoNurbsSurfaceDef {
  kind: 'nurbs-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** U 方向次数；1..25（OCCT `MaxDegree()`），且小于极点行数。 */
  degreeU: number
  /** V 方向次数；1..25，且小于极点列数。 */
  degreeV: number
  /** 极点网格 `poles[u][v]`（U 行 × V 列）；行/列数 2..64（native 上限）。 */
  poles: readonly (readonly Vec3[])[]
  /** 有理权值 `weights[u][v]`；缺省 = 非有理。形状必须与 `poles` 一致。 */
  weights?: readonly (readonly number[])[]
  /** U 方向节点值（严格升序，长度 ≥2）；本阶段必须是 clamped 均匀节点。 */
  knotsU: readonly number[]
  /** U 方向节点重数（与 `knotsU` 等长、正整数）。 */
  multiplicitiesU: readonly number[]
  /** V 方向节点值。 */
  knotsV: readonly number[]
  /** V 方向节点重数。 */
  multiplicitiesV: readonly number[]
  /**
   * U 方向几何闭合（首尾极点行重合、曲面在 U 接缝处闭合）。
   *
   * 必须显式写布尔值，不能按"首尾行看着一样"猜：闭合影响内核 `IsUClosed` 与
   * 后续导出/求交语义。`true` 时校验器要求第 0 行与最后一行在容差内逐点重合。
   */
  closedU: boolean
  /** V 方向几何闭合；规则同 `closedU`（第 0 列与最后一列逐点重合）。 */
  closedV: boolean
  style?: GeoStyle
}

/**
 * 曲面生成选项：**扁平 JSON 标量**的键值袋。
 *
 * 为什么要这个字段：曲面由曲线生成，但同一条闭合轮廓在不同内核/导出器里还有
 * 生成参数（是否封口、缝合容差、连续性等级…）。这些参数既不是曲线引用、也不属于
 * 文档层的几何契约，由内核按已知键读取；文档层的责任只是**原样保存、随文档
 * 撤销/保存/重开**，并在 `surface-spec` 响应里透出，避免"UI 上设了、一存就丢"。
 *
 * 只允许扁平标量：嵌套结构在没有具体消费者的阶段无法校验，等内核契约真的出现
 * 嵌套选项再扩展；未知键由内核按"只读已知字段"忽略（既有行为）。
 */
export type GeoSurfaceOptionValue = string | number | boolean

export type GeoSurfaceOptions = Readonly<Record<string, GeoSurfaceOptionValue>>

/**
 * 闭合曲线 kind 的白名单：只有这些 kind 能当曲面轮廓/截面/边界环。
 *
 * `polyline` / `spline` 还要求 `closed === true`；`circle` / `ellipse` 天然闭合。
 * line/arc/trimmed/offset/nurbs 不能单独围出有面积的环：内核的曲面构造只接受
 * 闭合多边形点列，而单段弧/直线没有面积语义。需要它们时先连接/闭合再引用。
 */
export type GeoClosedCurveKind = 'circle' | 'ellipse' | 'polyline' | 'spline'

const GEO_CLOSED_CURVE_KINDS: readonly GeoClosedCurveKind[] = [
  'circle',
  'ellipse',
  'polyline',
  'spline',
]

/** 带 closed 标志的曲线 kind：引用时必须显式 `closed: true` 才能当闭合环。 */
export function needsClosedFlag(kind: GeoObjectKind): boolean {
  return kind === 'polyline' || kind === 'spline'
}

/** kind 是否能表达一条闭合曲线（是否真的闭合还要看 closed 标志）。 */
export function isClosedCurveKind(kind: GeoObjectKind): kind is GeoClosedCurveKind {
  return GEO_CLOSED_CURVE_KINDS.some((candidate) => candidate === kind)
}

/**
 * 平面曲面：由一条或多条**闭合平面曲线**围出。
 *
 * `boundaries[0]` 是外边界，其余是内边界（洞）。文档层保存全部边界；当前内核
 * `planar` spec 只接受一个多边形点列，因此多边界（带洞）在 `resolveSurfaceChain`
 * 里显式报"内核不支持"，而不是静默只画外环。
 *
 * v3 的 `origin/u/v` 三点平行四边形已迁移成一条 4 点闭合 polyline 曲线，见
 * `parseArchDocument` 的 v3→v4 迁移。
 */
export interface GeoPlanarSurfaceDef {
  kind: 'planar-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 闭合平面曲线 id（`cv-N`）；首条是外边界，其余是洞。 */
  boundaries: readonly GeoObjectId[]
  /**
   * 生成/显示选项。平面面原本没有 options；S4 起用于方向翻转
   * （`flipped: true`），与其它曲面共用同一条“options → 重建链”的口径。
   */
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 拉伸曲面：闭合轮廓曲线沿 `vector` 平移扫出的曲面。
 *
 * `profile` 是一条**闭合曲线**（circle/ellipse 或 `closed: true` 的 polyline/spline）；
 * `vector` 同时表达方向与长度，长度必须大于文档容差。
 */
export interface GeoExtrudeSurfaceDef {
  kind: 'extrude-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 闭合轮廓曲线 id。 */
  profile: GeoObjectId
  vector: Vec3
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 旋转曲面：闭合轮廓曲线绕 `(axisOrigin, axisDirection)` 旋转 `angle` 弧度。
 *
 * `axisDirection` 与拉伸向量一样只要求非零（读取几何时归一化）；`angle` 落在
 * (0, 2π]，恰好 2π 表示整圈旋转。
 */
export interface GeoRevolveSurfaceDef {
  kind: 'revolve-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 闭合轮廓曲线 id。 */
  profile: GeoObjectId
  axisOrigin: Vec3
  axisDirection: Vec3
  angle: number
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 放样曲面：至少 2 条闭合截面曲线，按数组顺序一一对应。
 *
 * 内核 `loft` 要求各截面**点数一致**；文档层能精确点数（polyline 顶点数）时在
 * 校验阶段报错，其余 kind（圆/椭圆/样条采样）在解析时由内核口径判定。
 */
export interface GeoLoftSurfaceDef {
  kind: 'loft-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 闭合截面曲线 id 列表（≥2）。 */
  sections: readonly GeoObjectId[]
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 扫掠曲面：闭合轮廓曲线沿 `rail` 曲线扫出。
 *
 * `rail` 是路径曲线（line/polyline/arc/spline/trimmed/offset/nurbs 等开放曲线）；
 * `profile` 是闭合轮廓。路径相邻点重合（零长段）由内核建 wire 时判定，文档层
 * 只校验引用存在与 kind 可解析。
 */
export interface GeoSweepSurfaceDef {
  kind: 'sweep-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 扫掠路径曲线 id（开放曲线）。 */
  rail: GeoObjectId
  /** 闭合轮廓曲线 id。 */
  profile: GeoObjectId
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 四边 patch 曲面：恰好 4 条边界曲线，每条提供 ≥2 个采样点。
 *
 * 四条边界按环顺序给出、首尾相接；文档层只校验数量与 kind（内核判四条边能否
 * 围出可建的 patch）。
 */
export interface GeoPatchSurfaceDef {
  kind: 'patch-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 4 条边界曲线 id（按环顺序）。 */
  boundaries: readonly GeoObjectId[]
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/** 修剪保留侧：`inside` = 保留修剪区域内部，`outside` = 保留外部。 */
export type GeoTrimKeep = 'inside' | 'outside'

/**
 * 修剪曲面：`source` 曲面被若干闭合 `cutters` 曲线修剪，保留一侧。
 *
 * 历史（`sourceIds`）由引用直接推导：`[source, ...cutters]`。内核当前只支持
 * **按平面**修剪已有 B-rep 曲面，按曲线修剪尚未接线，因此 `resolveSurfaceChain`
 * 会给出完整来源链并标注 `trim` 步骤由客户端/内核后续执行，不伪造执行结果。
 */
export interface GeoTrimmedSurfaceDef {
  kind: 'trimmed-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 被修剪的曲面 id（可以是另一种 trimmed/joined，链上不得成环）。 */
  source: GeoObjectId
  /** 修剪边界：闭合曲线 id（≥1）。 */
  cutters: readonly GeoObjectId[]
  keep: GeoTrimKeep
  style?: GeoStyle
}

/**
 * 缝合曲面：把多个曲面缝合成一个复合体。
 *
 * `sources` 至少 2 个、互不重复；历史由引用推导。内核 `sewGeoSurfaces` 已实现，
 * `resolveSurfaceChain` 的 `sew` 步骤对应它；文档层不保存缝合结果。
 */
export interface GeoJoinedSurfaceDef {
  kind: 'joined-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 被缝合的曲面 id（≥2，不得重复、不得成环）。 */
  sources: readonly GeoObjectId[]
  style?: GeoStyle
}

/**
 * 偏移曲面（S4 `OffsetSrf`）：源曲面沿法向平移 `distance`。
 *
 * `distance` 带符号（正 = 沿源曲面法向），非零有限数。历史由引用推导：
 * `[source]`；执行面是重建链上的 `offset` 步骤（OCCT `BRepOffsetAPI_
 * MakeOffsetShape.PerformByJoin`），结果进 `brep-N`，不存 B-rep。
 *
 * 源曲面保留；删除本对象不影响源。与「偏移体」（B-rep 临时结果）的区别：
 * 本 kind 是**文档历史对象**，一条 undo、保存/重开可重放。
 */
export interface GeoOffsetSurfaceDef {
  kind: 'offset-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 被偏移的曲面 id（可以是另一种历史曲面，链上不得成环）。 */
  source: GeoObjectId
  /** 偏移距离（米）；正 = 沿源曲面法向，负 = 反向。 */
  distance: number
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 壳曲面（S4 `Shell`）：把一张面/壳按 `thickness` 加厚成实体。
 *
 * 严格说结果有体积、是实体，但它由一张曲面派生而来，仍归曲面族（`sf-`、
 * `counters.surface`），显示/面积/体积走同一条 `brep-N` 链。`thickness`
 * 必须 > 0；OCCT `MakeThickSolidBySimple` 会按面的实际朝向选正负。
 *
 * 与「抽壳」（实体挖空）的区别：Shell 对**面/壳**加厚；对闭合实体请用
 * `cad3d.brep.shell`。不承诺结果一定是单壳，按内核返回的 faceCount/valid 报告。
 */
export interface GeoShellSurfaceDef {
  kind: 'shell-surface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 被加厚的曲面 id（链上不得成环）。 */
  source: GeoObjectId
  /** 壁厚（米），必须 > 0。 */
  thickness: number
  options?: GeoSurfaceOptions
  style?: GeoStyle
}

/**
 * 多重曲面（Polysurface，P259）：**持久化的多面 B-rep 文档对象**。
 *
 * 与 `joined-surface` 的区别：Join 只保存来源历史，显示/面积靠重建链实时重放；
 * 本对象把执行结果（OCCT BREP 字节 + face/edge 拓扑 + 显示网格）**落进文档**，
 * 保存/重开后不需要来源曲面仍在、也不需要重新执行 Join/Sew。
 *
 * 为什么同时存三份：
 *  - `brepBase64` 是精确的多面 B-rep（OCCT `BRepTools.Write` 字节），是几何的
 *    唯一真值，可交给内核 `restore` 后继续编辑/导出；
 *  - `topology` 是 face/edge 摘要（面积、边折线、相邻面），显示边界线、属性面板
 *    与统计不依赖内核，也能回答"这张多重曲面由几张面/几条边组成"；
 *  - `mesh` 是三角化显示网格（base64），保存/重开直接画，不要求内核在线。
 *
 * 限制（如实）：BRep 是 OCCT 私有文本格式，不是 Rhino/STEP 的交换格式；其它
 * CAD 读不了，3dm 导出目前只能落地三角网格（见 `bio-3dm` 告警）。
 */
export interface GeoPolySurfaceFaceInfo {
  /** 面面积（m²，内核精确积分）。 */
  readonly area: number
  /**
   * 这张面在 `mesh` 里占用的**连续三角形数**（P261 面选择用）。
   *
   * 内核 tessellate 按 `TopExp_Explorer` 的面顺序逐面追加三角形，因此第 i 张面
   * 的三角形区间 = 前面各张 `triangleCount` 的前缀和；存每个面的计数就够把
   * Raycaster 命中的三角形序号映射回 B-Rep 面号，不必再存一整份
   * `faceOfTriangle`（大对象能省 4 字节/三角）。没有三角化的面计数为 0。
   *
   * P259 文档没有这个字段（旧对象）：缺省 = 面/三角形映射不可用，选择层按
   * "未映射"降级，不伪造面号。
   */
  readonly triangleCount?: number
}

/**
 * 一条 B-rep 边：折线点 + 相邻面索引。
 *
 * `points` 至少 2 个点；`faceIndices` 是 `topology.faces` 的 0 基索引，seam 边
 * 会在同一张面上出现两次，因此相邻面数量不一定是 2。
 */
export interface GeoPolySurfaceEdgeInfo {
  readonly points: readonly Vec3[]
  readonly faceIndices: readonly number[]
}

/** 多面 B-rep 的 face/edge 拓扑摘要（从内核结果捕获，随文档持久化）。 */
export interface GeoPolySurfaceTopology {
  /** 内核判定是否为封闭实体（体积 > 容差）。 */
  readonly solid: boolean
  /** 面列表（顺序与内核 `TopExp_Explorer` 的面序号一致）。 */
  readonly faces: readonly GeoPolySurfaceFaceInfo[]
  /** 边列表（带相邻面；用于显示边界与拓扑检查）。 */
  readonly edges: readonly GeoPolySurfaceEdgeInfo[]
}

/** 多重曲面的显示网格（字段与 `GeoMeshDef` 同口径，只是嵌在对象里）。 */
export interface GeoPolySurfaceMesh {
  readonly positionsBase64: string
  readonly indicesBase64: string
  readonly normalsBase64?: string
  readonly triangleCount: number
  readonly vertexCount: number
}

/**
 * 面级编辑的一步（P266）：记录"这张多重曲面是从哪个对象的哪几张面派生的"。
 *
 * 为什么单独存 `editHistory` 而不是复用 `sources`：
 *  - `sources` 是**引用**（`refsOf` 会把它算进删除保护）。ExtractSrf 保留来源
 *    没问题，但 Split/Explode 要在**同一事务**里删除原对象，`sources` 会被
 *    删除保护拦成 409（P261 因此让炸开结果丢掉了来源历史）。
 *  - `editHistory` 是**溯源信息**，不参与引用/删除保护，原对象删掉后仍可读；
 *    面板能回答"它来自谁、由哪几张面派生"，重建命令也能据此复核来源是否还在。
 *
 * 语义限制（如实）：历史是**记录**，不是重放。改来源对象不会自动改本对象
 * （几何真值仍是 `brepBase64`），要跟随来源请重新提取/分割。
 */
export interface GeoPolySurfaceEditStep {
  /**
   * 派生操作。P266 只写这三种（都是面级编辑）；新增操作时同步校验器的白名单，
   * 不提前收录"以后可能要做"的 op（避免能力表/文档宣称不存在的功能）。
   */
  readonly op: 'split' | 'extract' | 'explode'
  /** 派生时的来源对象 id（可为已删除对象；只用于溯源，不参与删除保护）。 */
  readonly sourceId: GeoObjectId
  /** 本对象由来源的哪几张面（0 基、升序）派生；`explode`/`extract`/`split` 记录。 */
  readonly faces?: readonly number[]
}

/**
 * 多重曲面文档对象：多面 B-rep 的持久化快照。
 *
 * `sources` 是捕获时的来源曲面（Join/Sew 的输入）；从 BRep 快照恢复/导入的
 * 对象可以为空。来源只用于历史/删除保护，几何本身以 `brepBase64` 为准——改来源
 * 曲面不会改变本对象（这与 joined-surface 的"实时重放"语义相反，也是本对象
 * 能持久化精确 B-rep 的前提）。
 */
export interface GeoPolySurfaceDef {
  kind: 'polysurface'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 历史来源曲面 id（可为空；不参与几何重算）。 */
  sources: readonly GeoObjectId[]
  /** OCCT `BRepTools.Write` 字节的 base64；多面 B-rep 的精确快照。 */
  brepBase64: string
  /** face/edge 拓扑摘要（显示/统计/选择不依赖内核）。 */
  topology: GeoPolySurfaceTopology
  /** 三角化显示网格（保存/重开直接画）。 */
  mesh: GeoPolySurfaceMesh
  /** 精确表面积（m²，内核 `GProp` 积分）。 */
  area: number
  /** 精确 B-rep 包围盒（m）。 */
  bounds: { readonly min: Vec3; readonly max: Vec3 }
  /** `BRepCheck_Analyzer` 的有效性（不是"没抛异常"）。 */
  valid: boolean
  /**
   * 逐面颜色覆盖（P261）：key = `topology.faces` 的 0 基面号（十进制字符串），
   * value = `#RRGGBB`。没有覆盖的面继续用对象/图层色。
   *
   * 为什么不塞进 `topology.faces[i].color`：拓扑是**几何摘要**，颜色是显示样式；
   * 拆开后 patch 只改 `faceColors`、拓扑保持内核捕获原样，复制/保存/重开时也
   * 不会把样式混进几何校验。
   */
  faceColors?: Readonly<Record<string, string>>
  /**
   * 面级编辑溯源（P266，可选）：ExtractSrf / Explode / Split 等把操作记在这里。
   *
   * 与 `sources` 的区别见 {@link GeoPolySurfaceEditStep}：这里是只读历史，
   * **不**进 `refsOf`，因此同一事务里删掉原对象不会触发删除保护。
   */
  editHistory?: readonly GeoPolySurfaceEditStep[]
  style?: GeoStyle
}

/** 多重曲面 BRep 字节上限（解码后）：8 MB。 */
export const GEO_POLYSURFACE_MAX_BREP_BYTES = 8 * 1024 * 1024

/** 多重曲面边折线点数上限：防止手改坏文档生成超大 JSON。 */
export const GEO_POLYSURFACE_MAX_EDGE_POINTS = 200_000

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
 *
 * `quad`（P288/M4c）是可选的**四边拓扑元数据**：显示/选择/IO 仍然只认三角
 * `indices`（现有渲染一行不改），`quad` 只记录 AutoRemesher 输出的多边形
 * 连通性（3–6 边面），供质量报告、二次重网格与 n-gon 导出使用。
 * 只要顶点顺序不变（平移/缩放），`quad` 仍然有效；几何被别的编辑改过时
 * 写闸门会把它丢掉（见 `GeoStore.updateMesh`），不会留下过期拓扑。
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
  /** 四边拓扑元数据（可选，P288）；不参与三角渲染。 */
  quad?: GeoMeshQuadDef
  style?: GeoStyle
}

/**
 * 四边拓扑元数据（P288/M4c）：与 `QuadMeshData` 同布局，base64 存 Uint32。
 *
 * - `faceOffsetsBase64`：面数 + 1 个 Uint32；`faceOffsets[f]` 是第 f 面在
 *   `faceVertices` 里的起点（首项 0、单调不减、末项 = `faceVertices` 长度）；
 * - `faceVerticesBase64`：面顶点下标（3–6 个一面，顺序即绕序）；
 * - `faceCount` / `quadCount`：由字节重算的计数（服务端不信客户端上报）。
 *
 * 顶点坐标复用 `GeoMeshDef.positionsBase64`（AutoRemesher 的三角化显示网格与
 * 四边网格共享同一份顶点数组），因此 `quad` 不重复存 positions。
 */
export interface GeoMeshQuadDef {
  readonly faceOffsetsBase64: string
  readonly faceVerticesBase64: string
  readonly faceCount: number
  readonly quadCount: number
}

/** 解码后的四边拓扑（写闸门/存储层传值用，不带 base64）。 */
export interface GeoMeshQuadInput {
  readonly faceOffsets: Uint32Array
  readonly faceVertices: Uint32Array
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
 * 曲面族：所有 `sf-` 对象。平面面、五种生成曲面与修剪/缝合历史共用
 * `counters.surface`。
 *
 * v4 起曲面引用**曲线**；`trimmed-surface` / `joined-surface` 还引用其它曲面
 * （来源历史）。引用图必须无环，校验器负责报环。
 */
export type GeoSurfaceObjectDef =
  | GeoNurbsSurfaceDef
  | GeoPlanarSurfaceDef
  | GeoExtrudeSurfaceDef
  | GeoRevolveSurfaceDef
  | GeoLoftSurfaceDef
  | GeoSweepSurfaceDef
  | GeoPatchSurfaceDef
  | GeoTrimmedSurfaceDef
  | GeoJoinedSurfaceDef
  | GeoOffsetSurfaceDef
  | GeoShellSurfaceDef
  | GeoPolySurfaceDef

export type GeoSurfaceKind = GeoSurfaceObjectDef['kind']

/** 全部曲面 kind；`isSurfaceKind` 与统计/查询共用，避免三处清单漂移。 */
const GEO_SURFACE_KINDS: readonly GeoSurfaceKind[] = [
  'nurbs-surface',
  'planar-surface',
  'extrude-surface',
  'revolve-surface',
  'loft-surface',
  'sweep-surface',
  'patch-surface',
  'trimmed-surface',
  'joined-surface',
  'offset-surface',
  'shell-surface',
  'polysurface',
]

/** 全部曲面 kind 的只读清单；客户端标签/过滤器与服务端共用一份顺序。 */
export const SURFACE_KINDS: readonly GeoSurfaceKind[] = GEO_SURFACE_KINDS

/**
 * kind 是否属于曲面族。
 *
 * 接受 `GeoObjectKind` 而不是字符串：调用方（校验器、存储、HTTP）都已经把
 * kind 收窄过一次，这里再接受任意字符串只会让“未知 kind”被误判为曲面。
 */
export function isSurfaceKind(kind: GeoObjectKind): kind is GeoSurfaceKind {
  return GEO_SURFACE_KINDS.some((candidate) => candidate === kind)
}

/**
 * 块定义：一段**局部坐标**几何，实例化时按 `insert/rotation/scale` 变换后显示。
 *
 * 定义本身不是放样到模型空间的实体：它只被 `block-instance` 引用，`documentBounds`
 * 不把定义内部几何算进模型包围盒，视口也不会直接画它。`layerId` 仍必填，是为了
 * 保持“文档对象一律归属图层”的统一契约（P171）：图层面板能统计到定义、删除图层
 * 时不会留下没有归属的对象；显示上的可见性/颜色由**实例**的 ByLayer 求值决定。
 *
 * `objects` 里的对象只允许引用**同一份定义内**的对象（自给自足，见校验器的
 * `geo-block-definition-invalid`）；唯一的外向引用是通过 `block-instance` 的
 * `definitionId` 引用**文档级**的其它块定义（嵌套块）。因此定义可以搬家、复制、
 * 删掉再建，不必担心内部引用被外部对象删掉。
 *
 * 内嵌对象的 id 只需在**这份定义内**唯一：它们是局部编号，不是文档级对象，
 * `findGeoObject` 找不到、也不会占用 `counters.*`。id 前缀仍按 kind 校验，
 * 这样同一份内嵌几何从定义里拿出来就是合法的文档对象。
 */
export interface GeoBlockDefinitionDef {
  kind: 'block-definition'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 块名，1..64 字符、无控制字符，在文档内不区分大小写唯一。 */
  name: string
  /** 局部坐标几何；可包含 block-instance 以嵌套引用其它定义，但不能内嵌块定义。 */
  objects: readonly GeoObjectDef[]
  style?: GeoStyle
}

/** 块实例的缺省缩放（局部三轴都按 1 缩放）。 */
export const GEO_BLOCK_DEFAULT_SCALE: Vec3 = [1, 1, 1]

/**
 * 块实例：把一份块定义按相似变换放到模型空间。
 *
 * 变换口径（与 `blockInstanceBounds` / `expandBlockInstance` 一致）：
 * `p_world = insert + Rz(rotation) · (scale ⊙ p_local)`。`rotation` 是绕**世界 Z 轴**
 * 的弧度（缺省 0），`scale` 是局部三轴缩放（缺省 [1,1,1]）。
 *
 * 只允许**正**缩放（每个分量 > 0）：负缩放等于镜像，会让圆的法向翻转、炸开后的
 * 圆弧方向反转，而文档层当前没有“镜像变换”的统一口径（P210 的镜像走的是
 * 独立的复制工具），所以先在写闸门拒掉，而不是静默产出方向错误的几何。
 *
 * 允许非等比缩放（与 AutoCAD 的块插入一致），包围盒按“局部 AABB 的 8 个角点
 * 变换后取 AABB”计算（旋转时是保守上界）；但 `explode` 只接受等比缩放：非等比
 * 会把圆/弧/椭圆映射成椭圆，而文档层没有“圆 → 椭圆”的精确展开实现，与其静默
 * 产出错误几何，不如显式报 `geo-block-explode-failed`。
 */
export interface GeoBlockInstanceDef {
  kind: 'block-instance'
  id: GeoObjectId
  layerId: GeoLayerId
  /** 被实例化的块定义 id（`blk-N`）。 */
  definitionId: GeoObjectId
  /** 插入点（世界坐标，m）。 */
  insert: Vec3
  /** 绕世界 Z 轴、过插入点的旋转（弧度，缺省 0）。 */
  rotation?: number
  /** 局部三轴缩放（缺省 [1,1,1]；分量必须是大于 0 的有限数）。 */
  scale?: Vec3
  style?: GeoStyle
}

export type GeoBlockKind = 'block-definition' | 'block-instance'

export type GeoBlockDef = GeoBlockDefinitionDef | GeoBlockInstanceDef

const GEO_BLOCK_KINDS: readonly GeoBlockKind[] = ['block-definition', 'block-instance']

/** kind 是否属于块族（定义/实例）。 */
export function isBlockKind(kind: GeoObjectKind): kind is GeoBlockKind {
  return GEO_BLOCK_KINDS.some((candidate) => candidate === kind)
}

export type GeoObjectDef =
  | GeoPointDef
  | GeoCurveDef
  | GeoSurfaceObjectDef
  | GeoMeshDef
  | GeoAnnotationDef
  | GeoBlockDef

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
  /**
   * 块编号（P237/B1）。块定义（`blk-N`）与块实例（`bin-N`）**共用一个计数器**：
   * 两者同属一块“块表”，一次插入占一个编号，保存/重开后编号顺序可复现；
   * 删除块定义或实例都不回收编号。
   *
   * 与 `mesh` 不同，`block` 是必填：块是新的文档对象类型，写出的文档必须带这个
   * 计数器；`parseArchDocument` 对 P237 之前保存的 v4 文档补 0（见
   * `withNewCounterDefaults`），旧文件仍能打开。
   */
  block: number
  /** 已创建的图层数；删除图层也不回退（`ly-N` 不复用）。 */
  layer: number
}

/**
 * 建筑几何文档（v4：曲面引用曲线）。
 *
 * `layers` 非空且 `currentLayerId` 必须指向其中一层：新建对象一律进入当前层
 * （Rhino 语义），对象自身的 `layerId` 必须存在。版本迁移见 `parseArchDocument`：
 * v1 补默认图层、v2/v3 把曲线点引用解析成坐标、v3 把曲面点数组转成曲线对象，
 * 写出永远是 v4。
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
