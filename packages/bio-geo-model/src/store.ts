/**
 * 建筑几何文档的**存储层**：所有写操作都按“构造新文档 → 全量校验 → 快照入栈”
 * 的顺序执行，校验不过就零写入。撤销栈保存的是完整文档快照，因此 undo/redo
 * 能还原 id、计数器、图层与引用关系，而不需要为每种对象写反向操作。
 *
 * 图层语义按 Rhino：新建对象一律进入 `currentLayerId`；删除图层不删对象，
 * 有对象时必须显式 `moveTo`，且当前层/最后一层受保护。一次公开写 = 一条 undo，
 * 图层写与对象写共用同一套历史。
 */

import {
  cloneArchDocument,
  cloneGeoObject,
  decodeMeshDef,
  emptyArchDocument,
  encodeMesh,
  encodeMeshQuad,
  expandBlockInstance,
  findGeoObject,
  isAnnotationKind,
  findLayer,
  hasGeoErrors,
  nextGeoObjectId,
  nextLayerId,
  parseArchDocument,
  referrersOf,
  refsOf,
  validateArchDocument,
  withCounterBumped,
  withLayerCounterBumped,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  BlockExpansion,
  GeoAnnotationDef,
  GeoArcDef,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoCircleDef,
  GeoEllipseDef,
  GeoExtrudeSurfaceDef,
  GeoIssue,
  GeoIssueCode,
  GeoCounters,
  GeoJoinedSurfaceDef,
  GeoLayerId,
  GeoLeaderDef,
  GeoLevelDef,
  GeoLineDef,
  GeoLinearDimensionDef,
  GeoLoftSurfaceDef,
  GeoMeshDef,
  GeoMeshInput,
  GeoMeshQuadDef,
  GeoMeshQuadInput,
  GeoNurbsCurveDef,
  GeoNurbsSurfaceDef,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoOffsetCurveDef,
  GeoOffsetSurfaceDef,
  GeoPatchSurfaceDef,
  GeoPlanarSurfaceDef,
  GeoPointDef,
  GeoPolylineDef,
  GeoPolySurfaceDef,
  GeoPolySurfaceEditStep,
  GeoPolySurfaceMesh,
  GeoPolySurfaceTopology,
  GeoRevolveSurfaceDef,
  GeoShellSurfaceDef,
  GeoSplineDef,
  GeoStyle,
  GeoSurfaceKind,
  GeoSurfaceObjectDef,
  GeoSurfaceOptions,
  GeoSweepSurfaceDef,
  GeoTextDef,
  GeoTrimKeep,
  GeoTrimmedCurveDef,
  GeoTrimmedSurfaceDef,
  LayerDef,
  Vec3,
} from '@building-in-one/bio-geo'

/**
 * 曲线几何点的新旧两种输入（P231）。
 *
 * - 新格式：直接给 `Vec3` 坐标（cad3d 客户端、AI 工具按坐标创建）；
 * - 旧格式：给 `pt-N` 点 id（旧客户端/旧脚本的“先选点再建曲线”）。
 *
 * 两种都只是**入参**：store 在构造定义前把点 id 解析成坐标，文档里只存 v3 的
 * 自带坐标。解析失败复用校验器的 `geo-ref-missing` / `geo-ref-kind-invalid`，
 * HTTP 仍按 422 返回 issues，与旧版“引用坏点”的语义一致。
 */
export type GeoPointInput = Vec3 | GeoObjectId

/**
 * 曲面曲线引用入参（P233/v4）。
 *
 * - 新格式：一条曲线 id（`cv-N`），曲面直接引用它；
 * - 旧格式：点 id 数组（v3 的轮廓/截面/边界），store 在同一个提交里追加一条
 *   折线曲线再引用，旧客户端不必先建曲线。
 *
 * 两种都只是**入参**：文档里永远只存 v4 的曲线引用。解析失败复用校验器的
 * `geo-ref-missing` / `geo-ref-kind-invalid`（HTTP 422），与旧版行为一致。
 */
export type SurfaceCurveInput = GeoObjectId | readonly GeoObjectId[]

/**
 * 平面面入参：新格式是闭合边界曲线（一条或数组），旧格式是 3 个点引用
 * （origin/u/v，v3 的平行四边形定义）。
 */
export type PlanarSurfaceInput =
  | GeoObjectId
  | readonly GeoObjectId[]
  | { readonly origin: GeoObjectId; readonly u: GeoObjectId; readonly v: GeoObjectId }

/**
 * 存储层错误码。图层相关码前四个与 `geo-geo` 校验器共用词表：
 * - `geo-layer-invalid` / `geo-layer-name-duplicate` / `geo-layer-ref-missing` /
 *   `geo-layer-cycle`：文档校验不通过（HTTP 归 400/404，见 `geo-api.ts`）；
 * - `geo-layer-last` / `geo-layer-current` / `geo-layer-in-use` / `geo-layer-not-found`：
 *   只有写闸门才知道的操作上下文（HTTP 归 409/404）。
 */
export type GeoStoreErrorCode =
  | 'geo-not-found'
  | 'geo-in-use'
  | 'geo-invalid-document'
  /** 批量更新的补丁与该对象 kind 不符（没有可更新字段 / id 重复）。 */
  | 'geo-invalid-patch'
  /** 预留：M1 尚未实现锁定语义，等 UI 的锁定/解锁交互落地后再启用。 */
  | 'geo-locked'
  | 'geo-layer-not-found'
  | 'geo-layer-last'
  | 'geo-layer-current'
  | 'geo-layer-in-use'
  | 'geo-layer-invalid'
  | 'geo-layer-name-duplicate'
  | 'geo-layer-ref-missing'
  | 'geo-layer-cycle'
  /**
   * 炸开块实例失败（P237/B1）：缺定义 / 嵌套成环 / 非等比缩放。请求本身形状
   * 合法，是文档内容不支持这次炸开；HTTP 归 422，消息给出具体改法。
   */
  | 'geo-block-explode-failed'

/** 由文档校验器产生、但语义上属于“图层参数错误”的码。 */
const LAYER_CONTRACT_CODES = [
  'geo-layer-invalid',
  'geo-layer-name-duplicate',
  'geo-layer-ref-missing',
  'geo-layer-cycle',
] as const

type LayerContractCode = (typeof LAYER_CONTRACT_CODES)[number]

function isLayerContractCode(code: GeoIssueCode): code is LayerContractCode {
  return LAYER_CONTRACT_CODES.some((candidate) => candidate === code)
}

export class GeoStoreError extends Error {
  readonly code: GeoStoreErrorCode
  readonly issues?: GeoIssue[]
  readonly referrers?: GeoObjectDef[]
  /** 出错的图层 id（layer-not-found / last / current / in-use 都会带）。 */
  readonly layerId?: GeoLayerId
  /** `geo-layer-in-use` 时该层上的对象 id，客户端据此提示“先迁移哪些对象”。 */
  readonly objectIds?: GeoObjectId[]

  constructor(
    code: GeoStoreErrorCode,
    message: string,
    options?: {
      issues?: GeoIssue[]
      referrers?: GeoObjectDef[]
      layerId?: GeoLayerId
      objectIds?: GeoObjectId[]
    },
  ) {
    super(message)
    this.name = 'GeoStoreError'
    this.code = code
    if (options?.issues !== undefined) this.issues = options.issues
    if (options?.referrers !== undefined) this.referrers = options.referrers
    if (options?.layerId !== undefined) this.layerId = options.layerId
    if (options?.objectIds !== undefined) this.objectIds = options.objectIds
  }
}

export interface GeoHistoryState {
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  depth: number
}

/** 新建图层的输入。`order` 缺省时追加到面板末尾（max(order) + 1）。 */
export interface CreateLayerInput {
  name: string
  color?: string
  visible?: boolean
  locked?: boolean
  parentId?: GeoLayerId
  order?: number
}

/**
 * 更新图层的补丁。字段缺省 = 不改；`color`/`parentId` 也**不支持清空**
 * （P171 没有“恢复主题色/提升到根层”的 UI，等需要时再加显式 null 语义）。
 */
export interface UpdateLayerPatch {
  name?: string
  color?: string
  visible?: boolean
  locked?: boolean
  parentId?: GeoLayerId
  order?: number
}

export interface DeleteLayerOptions {
  /** 把该层上的对象迁到这一层；缺省且有对象时报 `geo-layer-in-use`。 */
  moveTo?: GeoLayerId
}

/**
 * NURBS 曲线的新建输入（P206/阶段 B）。
 *
 * 与内核 `GeoNurbsCurveSpec` 同字段，只是把 `poles` 换成 `controlPoints`：
 * P231 起文档保存**极点坐标**；入参仍接受点 id（旧客户端），store 解析后存坐标。
 * `weights` 缺省 = 非有理；`id` / `layerId` / `style` 的分配与其它对象一致。
 */
export interface CreateNurbsCurveInput {
  degree: number
  controlPoints: readonly GeoPointInput[]
  weights?: readonly number[]
  knots: readonly number[]
  multiplicities: readonly number[]
  periodic: boolean
  style?: GeoStyle
}

/**
 * NURBS 曲线的更新补丁。字段省略 = 保留原值；一次更新可以同时改次数、极点、
 * 权、节点与周期标志（例如插点后必须同时改 controlPoints/knots/multiplicities，
 * 否则重数之和与新极点数对不上——这个约束交给写闸门统一报 422，不在补丁合并处
 * 猜调用方意图）。
 */
export interface UpdateNurbsCurvePatch {
  degree?: number
  controlPoints?: readonly GeoPointInput[]
  weights?: readonly number[]
  knots?: readonly number[]
  multiplicities?: readonly number[]
  periodic?: boolean
  style?: Partial<GeoStyle>
}

/**
 * 文档级 NURBS 曲面（P293）的新建输入。
 *
 * 与 `nurbs-curve` 同构：控制网自包含，极点直接存坐标；`weights` 缺省 = 非有理。
 * 节点/重数由调用方给（客户端/工具按 clamped 均匀生成），写闸门统一校验。
 */
export interface CreateNurbsSurfaceInput {
  degreeU: number
  degreeV: number
  poles: readonly (readonly Vec3[])[]
  weights?: readonly (readonly number[])[]
  knotsU: readonly number[]
  multiplicitiesU: readonly number[]
  knotsV: readonly number[]
  multiplicitiesV: readonly number[]
  closedU: boolean
  closedV: boolean
  style?: GeoStyle
}

/**
 * NURBS 曲面的更新补丁。字段省略 = 保留原值；`poles` / `weights` / 节点是**整体
 * 替换**（移动一个极点请先算完整网格，写闸门会校验极点数量与重数是否对得上）。
 */
export interface UpdateNurbsSurfacePatch {
  degreeU?: number
  degreeV?: number
  poles?: readonly (readonly Vec3[])[]
  weights?: readonly (readonly number[])[]
  knotsU?: readonly number[]
  multiplicitiesU?: readonly number[]
  knotsV?: readonly number[]
  multiplicitiesV?: readonly number[]
  closedU?: boolean
  closedV?: boolean
  style?: Partial<GeoStyle>
}

/**
 * 注释对象的新建输入（P216）：按 `kind` 区分字段，与 HTTP 创建规格同形。
 *
 * 一次调用建一条注释；`id` 由 `counters.annotation` 分配（`an-N`），进入当前
 * 图层。四个 kind 共用同一个计数器与同一套引用校验——尺寸/文字/引线/标高的
 * 引用全部是 point，删除保护与“移动点后跟随”因此不需要分支。
 */
export type CreateAnnotationInput =
  | {
      readonly kind: 'linear-dimension'
      readonly start: GeoObjectId
      readonly end: GeoObjectId
      readonly offset: Vec3
      readonly textOverride?: string
      readonly precision?: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'text'
      readonly position: GeoObjectId
      readonly text: string
      readonly height: number
      readonly rotation?: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'leader'
      readonly points: readonly GeoObjectId[]
      readonly text: string
      readonly height: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'level'
      readonly point: GeoObjectId
      readonly textOverride?: string
      readonly precision?: number
      readonly style?: GeoStyle
    }

/**
 * 网格更新补丁（P176）。
 *
 * 字段省略 = 保留原值；`positions`/`indices` 是**整体替换**，写闸门会重新编码
 * 并按新长度校验。`normals` 显式传 `undefined` 表示删除法向：
 *  - 省略且顶点数不变：保留原法向；
 *  - 省略且顶点数变化：旧法向长度必然不匹配，自动丢弃（要法向就同时给）。
 */
export interface UpdateMeshPatch {
  positions?: Float32Array
  indices?: Uint32Array
  normals?: Float32Array | undefined
  /**
   * 四边拓扑元数据（P288）：整体替换；显式 `undefined`（键存在）表示删除。
   * 省略时只在几何未变的情况下保留原 `quad`——positions/indices 改了还留旧
   * 拓扑会指向错的顶点，所以变化即丢弃。
   */
  quad?: GeoMeshQuadInput | undefined
  style?: Partial<GeoStyle>
}

/**
 * 批量更新的单条补丁：字段是所有 kind 字段的**并集**，按对象自身 kind 取用。
 *
 * 为什么不做成按 kind 收窄的联合：HTTP 契约是 `{id, patch}`（`kind` 由服务端
 * 按文档查出来），客户端不需要也不应该再报一次 kind；这里用一张字段并集就能
 * 让同一份补丁结构穿过 HTTP → store，而“哪些字段属于这个 kind”由各 kind 的
 * builder 决定（补丁里只要有一个该 kind 的字段就算有效）。
 *
 * 冲突字段用别名区分（与 `geo-api` 的 patch 口径一致）：
 *  - `start` / `end` 是点引用（line/arc）；trimmed-curve 的归一化参数用
 *    `trimStart` / `trimEnd`；
 *  - offset-curve 的带符号距离用 `offsetDistance`；
 *  - 网格几何直接收 TypedArray（由调用方把 base64 解码/合并好）。
 */
/** 并集补丁里的有理权值：曲线 1D、曲面 2D（由各 kind 的 builder 收窄）。 */
export type GeoNurbsWeightsPatch =
  | readonly number[]
  | readonly (readonly number[])[]

export interface GeoObjectUpdatePatch {
  point?: Vec3
  /**
   * 直线/弧的端点。兼容旧客户端：`GeoPointInput` 同时接受坐标与点 id，
   * store 统一解析成坐标后写 v3 文档。曲面的点引用仍用 `GeoObjectId`。
   */
  start?: GeoPointInput
  through?: GeoPointInput
  end?: GeoPointInput
  points?: readonly GeoPointInput[]
  closed?: boolean
  center?: GeoPointInput
  normal?: Vec3
  radius?: number
  majorRadius?: number
  minorRadius?: number
  rotation?: number
  fitPoints?: readonly GeoPointInput[]
  trimStart?: number
  trimEnd?: number
  offsetDistance?: number
  /** NURBS 曲线：次数/极点/权/节点/重数/周期标志（字段缺省 = 保留原值）。 */
  degree?: number
  controlPoints?: readonly GeoPointInput[]
  /**
   * 有理权值。并集补丁里曲线是 1D 数组、曲面（P293）是 2D 网格；各 kind 的
   * builder 自己收窄——`nurbs-curve` 收到 2D 会报 `geo-invalid-patch`，反之亦然。
   */
  weights?: GeoNurbsWeightsPatch
  knots?: readonly number[]
  multiplicities?: readonly number[]
  periodic?: boolean
  /** 文档级 NURBS 曲面（P293）：U/V 次数、极点网格、节点/重数、闭合标志。 */
  degreeU?: number
  degreeV?: number
  poles?: readonly (readonly Vec3[])[]
  knotsU?: readonly number[]
  multiplicitiesU?: readonly number[]
  knotsV?: readonly number[]
  multiplicitiesV?: readonly number[]
  closedU?: boolean
  closedV?: boolean
  /**
   * 平面面：v4 用 `boundaries`（曲线 id 或旧点数组）；`origin/u/v` 是 v3 旧补丁
   * 的三点定义，三项必须同时给。
   */
  origin?: GeoObjectId
  u?: GeoObjectId
  v?: GeoObjectId
  boundaries?: readonly SurfaceCurveInput[]
  /** v4 单轮廓曲面（extrude/revolve/sweep）的轮廓。 */
  profile?: SurfaceCurveInput
  vector?: Vec3
  axisOrigin?: Vec3
  axisDirection?: Vec3
  angle?: number
  /** 放样截面：每项是曲线 id 或旧点数组。 */
  sections?: readonly SurfaceCurveInput[]
  /** v4 扫掠路径（新字段名）。 */
  rail?: SurfaceCurveInput
  /** 旧扫掠路径字段；store/HTTP 把它当 `rail` 的别名。 */
  path?: SurfaceCurveInput
  /** 曲面生成选项（缺省 = 保留原值）。 */
  options?: GeoSurfaceOptions
  /** 修剪面：来源曲面、闭合修剪边界、保留侧。 */
  source?: GeoObjectId
  cutters?: readonly SurfaceCurveInput[]
  keep?: GeoTrimKeep
  /** 缝合面的来源曲面。 */
  sources?: readonly GeoObjectId[]
  /** 偏移面的距离（S4）；正 = 沿源曲面法向。 */
  distance?: number
  /** 壳面的壁厚（S4）。 */
  thickness?: number
  positions?: Float32Array
  indices?: Uint32Array
  /** 显式 `undefined`（键存在）表示删除法向；键不存在表示按顶点数规则保留。 */
  normals?: Float32Array | undefined
  /** 网格四边拓扑元数据（P288）：键存在 = 整体替换/删除，键不存在 = 保留规则。 */
  quad?: GeoMeshQuadInput | undefined
  /** 注释对象（P216）：尺寸位移 / 覆盖文字 / 精度 / 文字锚点 / 文本 / 字高 / 引线点。 */
  offset?: Vec3
  textOverride?: string
  precision?: number
  position?: GeoObjectId
  text?: string
  height?: number
  /**
   * 标高的锚点。文档字段名是 `point`，但并集补丁里的 `point` 已是点的坐标
   * （Vec3），这里用 `levelPoint` 别名避免同名字段类型冲突；HTTP 仍用 `point`。
   */
  levelPoint?: GeoObjectId
  /** 块定义（P237/B1）：块名与内嵌几何（`objects` 是文档对象 id 数组）。 */
  name?: string
  objects?: readonly GeoObjectId[]
  /** 块实例：被引用的定义、插入点、缩放（旋转复用 `rotation`）。 */
  definitionId?: GeoObjectId
  insert?: Vec3
  scale?: Vec3
  /**
   * 多重曲面逐面颜色（P261）：key = 面号，value = `#RRGGBB`。
   *
   * `undefined`（键不存在）= 保持原覆盖；空对象 = 清除全部覆盖。整份替换而不是
   * 逐面增量：HTTP/撤销栈传的是一份完整样式表，增量合并会让“清掉某一面颜色”
   * 没有表达方式。
   */
  faceColors?: Readonly<Record<string, string>>
  style?: Partial<GeoStyle>
}

/** 批量更新的一条：对象 id + 该对象的补丁。 */
export interface GeoObjectUpdate {
  readonly id: GeoObjectId
  readonly patch: GeoObjectUpdatePatch
}

/**
 * 注释对象的更新补丁：只允许改标注参数与样式。
 *
 * `kind` / `id` / `layerId` 不在其中（改类型或换层是删除重建/assignLayer 的事）；
 * 标高的锚点字段在 store 内部叫 `levelPoint`，HTTP 层仍以文档字段名 `point` 收发。
 */
export type UpdateAnnotationPatch = Pick<
  GeoObjectUpdatePatch,
  | 'start'
  | 'end'
  | 'offset'
  | 'textOverride'
  | 'precision'
  | 'position'
  | 'text'
  | 'height'
  | 'rotation'
  | 'points'
  | 'levelPoint'
  | 'style'
>

/**
 * 块定义的更新补丁（P237/B1）：改块名 / 重取内嵌几何 / 样式。
 *
 * `objects` 是**现有文档对象 id**（与创建同口径，store 负责取依赖闭包）；
 * `layerId` 不在其中——换层走 `assignLayer`，保持“对象写与图层写各一条 undo”。
 */
export interface UpdateBlockDefinitionPatch {
  name?: string
  objects?: readonly GeoObjectId[]
  style?: Partial<GeoStyle>
}

/** 块实例的更新补丁：换定义 / 移动插入点 / 旋转 / 缩放 / 样式。 */
export interface UpdateBlockInstancePatch {
  definitionId?: GeoObjectId
  insert?: Vec3
  rotation?: number
  scale?: Vec3
  style?: Partial<GeoStyle>
}

/** 炸开块实例的结果：新建对象 id、被删实例 id 与展开警告。 */
export interface BlockExplodeResult {
  readonly created: readonly GeoObjectId[]
  readonly deleted: GeoObjectId
  readonly warnings: readonly string[]
}

/* ─────────────────────────── 脚本事务（M8/P185） ─────────────────────────── */

/**
 * 脚本事务的一个动作。三种 op 对应脚本路由 `POST /api/geo/script` 的
 * `actions` 数组：
 *
 *  - `create`：对象规格与 `createObjects` 同形（id/计数器/当前图层由 store
 *    分配，字段白名单在 HTTP 层）；
 *  - `update`：与 `updateObjects` 同形（同一对象出现两次仍报 invalid-patch）；
 *  - `delete`：仅 id 列表，复用单条删除的引用保护（被删集合内部互相引用不算
 *    “仍被引用”，否则同一事务里删点+删线永远不可能成立）。
 *
 * 事务是**顺序试算**的：后一个动作看见前一个动作的结果。这样脚本可以先建点、
 * 再用这些 id 建线/面——所有动作仍只在最后一次 `#commit` 里落盘。
 */
export type GeoTransactionAction =
  | { readonly op: 'create'; readonly objects: readonly GeoObjectCreateInput[] }
  | { readonly op: 'update'; readonly patches: readonly GeoObjectUpdate[] }
  | { readonly op: 'delete'; readonly ids: readonly GeoObjectId[] }

export type GeoTransactionOp = GeoTransactionAction['op']

/**
 * 一个动作的执行结果。`ids` 是该动作实际触及的对象 id：
 * create 是新建的 id、update 是改动的 id、delete 是真正删掉的 id。
 * 空动作（empty array）保留一条 `{op, ids: []}`，便于调用方按入参顺序对账。
 */
export interface GeoTransactionActionResult {
  readonly op: GeoTransactionOp
  readonly ids: readonly GeoObjectId[]
}

/** 事务结果：`ids` 只汇总 create 的新建对象；`results` 与入参动作一一对应。 */
export interface GeoTransactionResult {
  readonly ids: readonly GeoObjectId[]
  readonly results: readonly GeoTransactionActionResult[]
}

/**
 * 批量创建的单条输入：字段与 `POST /api/geo/objects` 的某个 spec **同形**。
 *
 * 与各 `createX` 方法的分工：这里只负责按 kind 组装定义、分配 id，几何/引用
 * 合法性统一交给 `#commit` 的全量校验。批量写要么全部成立，要么一条都不写——
 * 不能因为第 5 条坏掉而让前 4 条留在文档里。
 */
export type GeoObjectCreateInput =
  | { readonly kind: 'point'; readonly point: Vec3; readonly style?: GeoStyle }
  | {
      readonly kind: 'line'
      readonly start: GeoPointInput
      readonly end: GeoPointInput
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polyline'
      readonly points: readonly GeoPointInput[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'circle'
      readonly center: GeoPointInput
      readonly normal: Vec3
      readonly radius: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'arc'
      readonly start: GeoPointInput
      readonly through: GeoPointInput
      readonly end: GeoPointInput
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'ellipse'
      readonly center: GeoPointInput
      readonly normal: Vec3
      readonly majorRadius: number
      readonly minorRadius: number
      readonly rotation: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'spline'
      readonly fitPoints: readonly GeoPointInput[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'trimmed-curve'
      readonly source: GeoObjectId
      readonly start: number
      readonly end: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'offset-curve'
      readonly source: GeoObjectId
      readonly distance: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'nurbs-curve'
      readonly degree: number
      readonly controlPoints: readonly GeoPointInput[]
      readonly weights?: readonly number[]
      readonly knots: readonly number[]
      readonly multiplicities: readonly number[]
      readonly periodic: boolean
      readonly style?: GeoStyle
    }
  | {
      /**
       * 文档级 NURBS 曲面（P293）：控制网自包含、不引用曲线。
       *
       * `poles` 必须已按 clamped 均匀节点建好（`knotsU/multiplicitiesU/...` 由
       * 调用方给出，通常是客户端/工具用 `clampedUniformKnots` 生成）；写闸门会
       * 逐项校验（含"节点必须是 clamped 均匀"这一本阶段限制）。
       */
      readonly kind: 'nurbs-surface'
      readonly degreeU: number
      readonly degreeV: number
      readonly poles: readonly (readonly Vec3[])[]
      readonly weights?: readonly (readonly number[])[]
      readonly knotsU: readonly number[]
      readonly multiplicitiesU: readonly number[]
      readonly knotsV: readonly number[]
      readonly multiplicitiesV: readonly number[]
      readonly closedU: boolean
      readonly closedV: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'planar-surface'
      readonly boundaries: PlanarSurfaceInput
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'extrude-surface'
      readonly profile: SurfaceCurveInput
      readonly vector: Vec3
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'revolve-surface'
      readonly profile: SurfaceCurveInput
      readonly axisOrigin: Vec3
      readonly axisDirection: Vec3
      readonly angle: number
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'loft-surface'
      readonly sections: readonly SurfaceCurveInput[]
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'sweep-surface'
      readonly profile: SurfaceCurveInput
      readonly rail: SurfaceCurveInput
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'patch-surface'
      readonly boundaries: readonly SurfaceCurveInput[]
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'trimmed-surface'
      readonly source: GeoObjectId
      readonly cutters: readonly SurfaceCurveInput[]
      readonly keep: GeoTrimKeep
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'joined-surface'
      readonly sources: readonly GeoObjectId[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'offset-surface'
      readonly source: GeoObjectId
      readonly distance: number
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'shell-surface'
      readonly source: GeoObjectId
      readonly thickness: number
      readonly options?: GeoSurfaceOptions
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polysurface'
      readonly sources: readonly GeoObjectId[]
      readonly brepBase64: string
      readonly topology: GeoPolySurfaceTopology
      readonly mesh: GeoMeshInput
      readonly area: number
      readonly bounds: { readonly min: Vec3; readonly max: Vec3 }
      readonly valid: boolean
      /** 面级编辑溯源（P266，可选）：只记录，不进引用/删除保护。 */
      readonly editHistory?: readonly GeoPolySurfaceEditStep[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'mesh'
      readonly positions: Float32Array
      readonly indices: Uint32Array
      readonly normals?: Float32Array
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'linear-dimension'
      readonly start: GeoObjectId
      readonly end: GeoObjectId
      readonly offset: Vec3
      readonly textOverride?: string
      readonly precision?: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'text'
      readonly position: GeoObjectId
      readonly text: string
      readonly height: number
      readonly rotation?: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'leader'
      readonly points: readonly GeoObjectId[]
      readonly text: string
      readonly height: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'level'
      readonly point: GeoObjectId
      readonly textOverride?: string
      readonly precision?: number
      readonly style?: GeoStyle
    }
  | {
      /**
       * 块定义（P237/B1）：`objects` 是**现有文档对象**的 id 数组，store 把它们
       * （连同它们引用的依赖，如曲面的轮廓曲线）复制成局部坐标几何。选择现有
       * 对象而不是让调用方手写内嵌定义，是因为 UI 的“创建块”就是从选区发起；
       * 文档里存的是自给自足的 `GeoObjectDef[]`（见 `GeoBlockDefinitionDef`）。
       */
      readonly kind: 'block-definition'
      readonly name: string
      readonly objects: readonly GeoObjectId[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'block-instance'
      readonly definitionId: GeoObjectId
      readonly insert: Vec3
      readonly rotation?: number
      readonly scale?: Vec3
      readonly style?: GeoStyle
    }

/**
 * 单条创建输入 → 对象定义（批量创建的组装步骤）。
 *
 * 只做两件各 createX 方法也在做的事：按当前图层落 `layerId`、把外部数组/向量
 * 复制成新数组（批量返回后调用方改自己的入参不能污染文档）。id 由调用方给，
 * 因此同一批里能连续分配而不必反复读 `#document`。
 */
type SurfaceCreateInput = Extract<GeoObjectCreateInput, { readonly kind: GeoSurfaceKind }>

type BasicCreateInput = Exclude<GeoObjectCreateInput, SurfaceCreateInput>

/** 单条创建结果：曲面旧点数组输入会附带新追加的折线曲线。 */
interface BuiltCreateDefinition {
  readonly definition: GeoObjectDef
  readonly extraCurves: readonly GeoPolylineDef[]
}

function firstCurveId(resolution: CurveRefsResolution): GeoObjectId {
  const [first] = resolution.ids
  if (first === undefined) {
    // 解析器保证至少一个 id；这里兜底是为了不把 undefined 写进文档。
    throw new GeoStoreError('geo-invalid-document', '曲面曲线引用解析失败：缺少曲线 id')
  }
  return first
}

function buildCreateDefinitionSingle(
  input: BasicCreateInput,
  id: GeoObjectId,
  layerId: GeoLayerId,
  document: ArchDocument,
): GeoObjectDef {
  const style = mergeStyle(undefined, input.style)
  switch (input.kind) {
    case 'point':
      return withStyle<GeoPointDef>(
        { kind: 'point', id, layerId, point: cloneVec(input.point) },
        style,
      )
    case 'line':
      return withStyle<GeoLineDef>(
        {
          kind: 'line',
          id,
          layerId,
          start: resolvePointInput(document, input.start, 'line.start'),
          end: resolvePointInput(document, input.end, 'line.end'),
        },
        style,
      )
    case 'polyline':
      return withStyle<GeoPolylineDef>(
        {
          kind: 'polyline',
          id,
          layerId,
          points: resolvePointInputs(document, input.points, 'polyline.points'),
          closed: input.closed,
        },
        style,
      )
    case 'circle':
      return withStyle<GeoCircleDef>(
        {
          kind: 'circle',
          id,
          layerId,
          center: resolvePointInput(document, input.center, 'circle.center'),
          normal: cloneVec(input.normal),
          radius: input.radius,
        },
        style,
      )
    case 'arc':
      return withStyle<GeoArcDef>(
        {
          kind: 'arc',
          id,
          layerId,
          start: resolvePointInput(document, input.start, 'arc.start'),
          through: resolvePointInput(document, input.through, 'arc.through'),
          end: resolvePointInput(document, input.end, 'arc.end'),
        },
        style,
      )
    case 'ellipse':
      return withStyle<GeoEllipseDef>(
        {
          kind: 'ellipse',
          id,
          layerId,
          center: resolvePointInput(document, input.center, 'ellipse.center'),
          normal: cloneVec(input.normal),
          majorRadius: input.majorRadius,
          minorRadius: input.minorRadius,
          rotation: input.rotation,
        },
        style,
      )
    case 'spline':
      return withStyle<GeoSplineDef>(
        {
          kind: 'spline',
          id,
          layerId,
          fitPoints: resolvePointInputs(document, input.fitPoints, 'spline.fitPoints'),
          closed: input.closed,
        },
        style,
      )
    case 'trimmed-curve':
      return withStyle<GeoTrimmedCurveDef>(
        { kind: 'trimmed-curve', id, layerId, source: input.source, start: input.start, end: input.end },
        style,
      )
    case 'offset-curve':
      return withStyle<GeoOffsetCurveDef>(
        { kind: 'offset-curve', id, layerId, source: input.source, distance: input.distance },
        style,
      )
    case 'nurbs-curve': {
      const base: GeoNurbsCurveDef = {
        kind: 'nurbs-curve',
        id,
        layerId,
        degree: input.degree,
        controlPoints: resolvePointInputs(
          document,
          input.controlPoints,
          'nurbs-curve.controlPoints',
        ),
        knots: [...input.knots],
        multiplicities: [...input.multiplicities],
        periodic: input.periodic,
      }
      if (input.weights !== undefined) base.weights = [...input.weights]
      return withStyle<GeoNurbsCurveDef>(base, style)
    }
    case 'mesh': {
      // 网格只在文档里存 base64；这里重新编码一次，与 createMesh 走同一份实现。
      const encoded = encodeMesh(input.positions, input.indices, input.normals)
      return withStyle<GeoMeshDef>({ kind: 'mesh', id, layerId, ...encoded }, style)
    }
    case 'linear-dimension': {
      const base: GeoLinearDimensionDef = {
        kind: 'linear-dimension',
        id,
        layerId,
        start: input.start,
        end: input.end,
        offset: cloneVec(input.offset),
      }
      if (input.textOverride !== undefined) base.textOverride = input.textOverride
      if (input.precision !== undefined) base.precision = input.precision
      return withStyle<GeoLinearDimensionDef>(base, style)
    }
    case 'text': {
      const base: GeoTextDef = {
        kind: 'text',
        id,
        layerId,
        position: input.position,
        text: input.text,
        height: input.height,
      }
      if (input.rotation !== undefined) base.rotation = input.rotation
      return withStyle<GeoTextDef>(base, style)
    }
    case 'leader':
      return withStyle<GeoLeaderDef>(
        {
          kind: 'leader',
          id,
          layerId,
          points: cloneRefs(input.points),
          text: input.text,
          height: input.height,
        },
        style,
      )
    case 'level': {
      const base: GeoLevelDef = { kind: 'level', id, layerId, point: input.point }
      if (input.textOverride !== undefined) base.textOverride = input.textOverride
      if (input.precision !== undefined) base.precision = input.precision
      return withStyle<GeoLevelDef>(base, style)
    }
    case 'block-definition':
      return withStyle<GeoBlockDefinitionDef>(
        {
          kind: 'block-definition',
          id,
          layerId,
          name: input.name,
          objects: collectBlockDefinitionObjects(document, input.objects),
        },
        style,
      )
    case 'block-instance': {
      const base: GeoBlockInstanceDef = {
        kind: 'block-instance',
        id,
        layerId,
        definitionId: input.definitionId,
        insert: cloneVec(input.insert),
      }
      if (input.rotation !== undefined) base.rotation = input.rotation
      if (input.scale !== undefined) base.scale = cloneVec(input.scale)
      return withStyle<GeoBlockInstanceDef>(base, style)
    }
  }
}

/**
 * 创建输入 → 对象定义（批量创建与脚本共用的组装步骤）。
 *
 * 与 `buildCreateDefinitionSingle` 的分工：曲面在 v4 引用曲线，旧点数组入参需要
 * 在同一个提交里**追加折线曲线**；把这段放在包装层，非曲面 kind 的组装保持原样。
 */
function buildCreateDefinition(
  input: GeoObjectCreateInput,
  id: GeoObjectId,
  layerId: GeoLayerId,
  document: ArchDocument,
  counters: GeoCounters,
): BuiltCreateDefinition {
  const style = mergeStyle(undefined, input.style)
  switch (input.kind) {
    case 'nurbs-surface': {
      // 控制网自包含：没有曲线要解析，直接深拷贝网格/权（撤销快照不能共享数组）。
      const base: GeoNurbsSurfaceDef = {
        kind: 'nurbs-surface',
        id,
        layerId,
        degreeU: input.degreeU,
        degreeV: input.degreeV,
        poles: input.poles.map((row) => row.map(cloneVec)),
        knotsU: [...input.knotsU],
        multiplicitiesU: [...input.multiplicitiesU],
        knotsV: [...input.knotsV],
        multiplicitiesV: [...input.multiplicitiesV],
        closedU: input.closedU,
        closedV: input.closedV,
      }
      const definition =
        input.weights === undefined
          ? withStyle<GeoNurbsSurfaceDef>(base, style)
          : withStyle<GeoNurbsSurfaceDef>(
              { ...base, weights: input.weights.map((row) => [...row]) },
              style,
            )
      return { definition, extraCurves: [] }
    }
    case 'planar-surface': {
      const boundaries = resolvePlanarSurfaceInput(
        document,
        input.boundaries,
        layerId,
        counters,
        'planar-surface.boundaries',
      )
      return {
        definition: withStyle<GeoPlanarSurfaceDef>(
          { kind: 'planar-surface', id, layerId, boundaries: boundaries.ids },
          style,
        ),
        extraCurves: boundaries.curves,
      }
    }
    case 'extrude-surface': {
      const profile = resolveSurfaceCurveInput(
        document,
        input.profile,
        true,
        layerId,
        counters,
        0,
        'extrude-surface.profile',
      )
      const base: GeoExtrudeSurfaceDef = {
        kind: 'extrude-surface',
        id,
        layerId,
        profile: firstCurveId(profile),
        vector: cloneVec(input.vector),
      }
      const definition =
        input.options === undefined
          ? withStyle<GeoExtrudeSurfaceDef>(base, style)
          : withStyle<GeoExtrudeSurfaceDef>({ ...base, options: cloneOptions(input.options) }, style)
      return { definition, extraCurves: profile.curves }
    }
    case 'revolve-surface': {
      const profile = resolveSurfaceCurveInput(
        document,
        input.profile,
        true,
        layerId,
        counters,
        0,
        'revolve-surface.profile',
      )
      const base: GeoRevolveSurfaceDef = {
        kind: 'revolve-surface',
        id,
        layerId,
        profile: firstCurveId(profile),
        axisOrigin: cloneVec(input.axisOrigin),
        axisDirection: cloneVec(input.axisDirection),
        angle: input.angle,
      }
      const definition =
        input.options === undefined
          ? withStyle<GeoRevolveSurfaceDef>(base, style)
          : withStyle<GeoRevolveSurfaceDef>({ ...base, options: cloneOptions(input.options) }, style)
      return { definition, extraCurves: profile.curves }
    }
    case 'loft-surface': {
      const sections = resolveSurfaceCurveInputList(
        document,
        input.sections,
        true,
        layerId,
        counters,
        'loft-surface.sections',
      )
      const base: GeoLoftSurfaceDef = { kind: 'loft-surface', id, layerId, sections: sections.ids }
      const definition =
        input.options === undefined
          ? withStyle<GeoLoftSurfaceDef>(base, style)
          : withStyle<GeoLoftSurfaceDef>({ ...base, options: cloneOptions(input.options) }, style)
      return { definition, extraCurves: sections.curves }
    }
    case 'sweep-surface': {
      // 先轮廓（闭合）再路径（开放），曲线 id 按这个顺序顺延。
      const profile = resolveSurfaceCurveInput(
        document,
        input.profile,
        true,
        layerId,
        counters,
        0,
        'sweep-surface.profile',
      )
      const rail = resolveSurfaceCurveInput(
        document,
        input.rail,
        false,
        layerId,
        counters,
        profile.curves.length,
        'sweep-surface.rail',
      )
      const base: GeoSweepSurfaceDef = {
        kind: 'sweep-surface',
        id,
        layerId,
        rail: firstCurveId(rail),
        profile: firstCurveId(profile),
      }
      const definition =
        input.options === undefined
          ? withStyle<GeoSweepSurfaceDef>(base, style)
          : withStyle<GeoSweepSurfaceDef>({ ...base, options: cloneOptions(input.options) }, style)
      return { definition, extraCurves: [...profile.curves, ...rail.curves] }
    }
    case 'patch-surface': {
      const boundaries = resolveSurfaceCurveInputList(
        document,
        input.boundaries,
        false,
        layerId,
        counters,
        'patch-surface.boundaries',
      )
      const base: GeoPatchSurfaceDef = {
        kind: 'patch-surface',
        id,
        layerId,
        boundaries: boundaries.ids,
      }
      const definition =
        input.options === undefined
          ? withStyle<GeoPatchSurfaceDef>(base, style)
          : withStyle<GeoPatchSurfaceDef>({ ...base, options: cloneOptions(input.options) }, style)
      return { definition, extraCurves: boundaries.curves }
    }
    case 'trimmed-surface': {
      const cutters = resolveSurfaceCurveInputList(
        document,
        input.cutters,
        true,
        layerId,
        counters,
        'trimmed-surface.cutters',
      )
      return {
        definition: withStyle<GeoTrimmedSurfaceDef>(
          {
            kind: 'trimmed-surface',
            id,
            layerId,
            source: input.source,
            cutters: cutters.ids,
            keep: input.keep,
          },
          style,
        ),
        extraCurves: cutters.curves,
      }
    }
    case 'joined-surface':
      return {
        definition: withStyle<GeoJoinedSurfaceDef>(
          {
            kind: 'joined-surface',
            id,
            layerId,
            sources: cloneRefs(input.sources),
          },
          style,
        ),
        extraCurves: [],
      }
    case 'polysurface': {
      const encoded = encodeMesh(
        input.mesh.positions,
        input.mesh.indices,
        input.mesh.normals,
      )
      const mesh: GeoPolySurfaceMesh =
        encoded.normalsBase64 === undefined
          ? {
              positionsBase64: encoded.positionsBase64,
              indicesBase64: encoded.indicesBase64,
              triangleCount: encoded.triangleCount,
              vertexCount: encoded.vertexCount,
            }
          : {
              positionsBase64: encoded.positionsBase64,
              indicesBase64: encoded.indicesBase64,
              normalsBase64: encoded.normalsBase64,
              triangleCount: encoded.triangleCount,
              vertexCount: encoded.vertexCount,
            }
      return {
        definition: withStyle<GeoPolySurfaceDef>(
          {
            kind: 'polysurface',
            id,
            layerId,
            sources: cloneRefs(input.sources),
            brepBase64: input.brepBase64,
            topology: clonePolySurfaceTopology(input.topology),
            mesh,
            area: input.area,
            bounds: { min: cloneVec(input.bounds.min), max: cloneVec(input.bounds.max) },
            valid: input.valid,
            ...(input.editHistory === undefined
              ? {}
              : { editHistory: clonePolySurfaceEditHistory(input.editHistory) }),
          },
          style,
        ),
        extraCurves: [],
      }
    }
    case 'offset-surface': {
      const base: GeoOffsetSurfaceDef = {
        kind: 'offset-surface',
        id,
        layerId,
        source: input.source,
        distance: input.distance,
      }
      return {
        definition:
          input.options === undefined
            ? withStyle<GeoOffsetSurfaceDef>(base, style)
            : withStyle<GeoOffsetSurfaceDef>(
                { ...base, options: cloneOptions(input.options) },
                style,
              ),
        extraCurves: [],
      }
    }
    case 'shell-surface': {
      const base: GeoShellSurfaceDef = {
        kind: 'shell-surface',
        id,
        layerId,
        source: input.source,
        thickness: input.thickness,
      }
      return {
        definition:
          input.options === undefined
            ? withStyle<GeoShellSurfaceDef>(base, style)
            : withStyle<GeoShellSurfaceDef>(
                { ...base, options: cloneOptions(input.options) },
                style,
              ),
        extraCurves: [],
      }
    }
    default:
      return {
        definition: buildCreateDefinitionSingle(input, id, layerId, document),
        extraCurves: [],
      }
  }
}

interface Snapshot {
  label: string
  document: ArchDocument
}

/** 历史深度上限：快照是整份文档，防内存无界增长。 */
const HISTORY_LIMIT = 100

function cloneVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

function cloneRefs(refs: readonly GeoObjectId[]): GeoObjectId[] {
  return [...refs]
}

function isVec3Value(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function pointRefIssue(ref: GeoObjectId, path: string, kind: GeoObjectKind | undefined): GeoStoreError {
  const issue: GeoIssue =
    kind === undefined
      ? {
          code: 'geo-ref-missing',
          message: `曲线点输入引用的 ${ref} 在文档中不存在；旧格式点 id 必须指向已存在的 point`,
          severity: 'error',
          path,
        }
      : {
          code: 'geo-ref-kind-invalid',
          message: `曲线点输入引用的 ${ref} 是 ${kind}，不是 point；请给坐标或改引正确的点`,
          severity: 'error',
          path,
        }
  return new GeoStoreError('geo-invalid-document', issue.message, { issues: [issue] })
}

/**
 * 曲线点输入 → 坐标（P231 兼容层）。
 *
 * 新格式（Vec3）直接复制；旧格式（`pt-N`）在当前文档里解析成坐标。解析失败
 * 返回与校验器同词的 `geo-ref-*` issue，包成 `geo-invalid-document`（HTTP 422），
 * 这样旧客户端的“引用坏点”行为不变，而文档里永远只落 v3 坐标。
 */
function resolvePointInput(
  document: ArchDocument,
  value: GeoPointInput,
  path: string,
): Vec3 {
  if (isVec3Value(value)) return cloneVec(value)
  const object = typeof value === 'string' ? findGeoObject(document, value) : undefined
  if (object === undefined) {
    throw pointRefIssue(String(value), path, undefined)
  }
  if (object.kind !== 'point') {
    throw pointRefIssue(String(value), path, object.kind)
  }
  return cloneVec(object.point)
}

function resolvePointInputs(
  document: ArchDocument,
  values: readonly GeoPointInput[],
  path: string,
): Vec3[] {
  return values.map((value, index) => resolvePointInput(document, value, `${path}[${index}]`))
}

/**
 * 块定义的内嵌几何：选中对象 + 依赖闭包 → 自给自足的局部对象数组（P237/B1）。
 *
 * 为什么带上依赖：块定义内部引用必须在**定义内**能解析（校验器按独立作用域查
 * `geo-ref-missing`）。用户选中一个拉伸曲面时，意图显然是“把这块几何做成块”，
 * 而不是保存一份引用外部曲线的半成品；这里沿 `refsOf` 把轮廓/截面/边界/注释
 * 锚点等依赖一起复制进来。
 *
 * 块**定义**本身不作为内嵌几何：嵌套块的正确表达是块实例（实例的 definitionId
 * 继续指向文档级定义），复制一份定义会产生“复制里的定义”这种第二份真相。
 * 直接选中定义会报错；作为依赖被带出来时跳过。
 */
function collectBlockDefinitionObjects(
  document: ArchDocument,
  objectIds: readonly GeoObjectId[],
): GeoObjectDef[] {
  const objects: GeoObjectDef[] = []
  const seen = new Set<GeoObjectId>()
  const queue: { readonly id: GeoObjectId; readonly direct: boolean }[] = objectIds.map((id) => ({
    id,
    direct: true,
  }))
  while (queue.length > 0) {
    const entry = queue.shift()
    if (entry === undefined) break
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    const object = findGeoObject(document, entry.id)
    if (object === undefined) {
      throw new GeoStoreError(
        'geo-not-found',
        `块定义引用的对象 ${entry.id} 在文档中不存在；请先创建它，或从 objects 里去掉`,
      )
    }
    if (object.kind === 'block-definition') {
      if (entry.direct) {
        throw new GeoStoreError(
          'geo-invalid-patch',
          `块定义的 objects 不能直接包含另一个块定义 ${entry.id}；` +
            '嵌套块请先创建该定义的块实例，再选中实例',
        )
      }
      // 嵌套实例的 definitionId 继续指向文档级定义，不复制进局部几何。
      continue
    }
    objects.push(cloneGeoObject(object))
    for (const ref of refsOf(object)) queue.push({ id: ref, direct: false })
  }
  return objects
}

/** 曲面生成选项：值是标量，浅拷贝即可（缺省不落键，保持“有无”语义）。 */
function cloneOptions(options: GeoSurfaceOptions): GeoSurfaceOptions {
  return { ...options }
}

/** 旧点数组输入要追加的折线曲线 + 解析后的曲线引用。 */
interface CurveRefsResolution {
  readonly ids: GeoObjectId[]
  readonly curves: readonly GeoPolylineDef[]
}

/** 更新时的解析结果：除新增曲线外，还要删除被替换下来的孤儿折线。 */
interface CurveUpdateResolution extends CurveRefsResolution {
  readonly removedIds: readonly GeoObjectId[]
}

/** 计数器 + 追加曲线数（旧点数组入参新建的曲线与曲面共用一条 undo）。 */
function bumpCurveCounter(counters: GeoCounters, count: number): GeoCounters {
  if (count <= 0) return counters
  return { ...counters, curve: counters.curve + count }
}

function makePolylineCurve(
  id: GeoObjectId,
  layerId: GeoLayerId,
  points: readonly Vec3[],
  closed: boolean,
): GeoPolylineDef {
  return { kind: 'polyline', id, layerId, points: points.map(cloneVec), closed }
}

/**
 * 单条曲面曲线入参 → 曲线引用。
 *
 * `offset` 是本次提交里已经分配的新曲线数量（同一曲面要建多条曲线时避免 id 撞车）。
 * 新格式（curve id）原样返回；旧格式（点 id 数组）解析坐标并新建折线曲线。
 */
function resolveSurfaceCurveInput(
  document: ArchDocument,
  input: SurfaceCurveInput,
  closed: boolean,
  layerId: GeoLayerId,
  counters: GeoCounters,
  offset: number,
  label: string,
): CurveRefsResolution {
  if (typeof input === 'string') return { ids: [input], curves: [] }
  const points = resolvePointInputs(document, input, label)
  const id = `cv-${counters.curve + offset + 1}`
  return { ids: [id], curves: [makePolylineCurve(id, layerId, points, closed)] }
}

function resolveSurfaceCurveInputList(
  document: ArchDocument,
  inputs: readonly SurfaceCurveInput[],
  closed: boolean,
  layerId: GeoLayerId,
  counters: GeoCounters,
  label: string,
): CurveRefsResolution {
  const ids: GeoObjectId[] = []
  const curves: GeoPolylineDef[] = []
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]
    if (input === undefined) continue
    const resolved = resolveSurfaceCurveInput(
      document,
      input,
      closed,
      layerId,
      counters,
      curves.length,
      `${label}[${index}]`,
    )
    ids.push(...resolved.ids)
    curves.push(...resolved.curves)
  }
  return { ids, curves }
}

/** 平面面入参：墙线 id、边界 id 数组，或 v3 的 origin/u/v 三点定义。 */
function resolvePlanarSurfaceInput(
  document: ArchDocument,
  input: PlanarSurfaceInput,
  layerId: GeoLayerId,
  counters: GeoCounters,
  label: string,
): CurveRefsResolution {
  if (typeof input === 'string') return { ids: [input], curves: [] }
  if (!('origin' in input)) return { ids: [...input], curves: [] }
  const legacy: { readonly origin: GeoObjectId; readonly u: GeoObjectId; readonly v: GeoObjectId } =
    input
  const origin = resolvePointInput(document, legacy.origin, `${label}.origin`)
  const u = resolvePointInput(document, legacy.u, `${label}.u`)
  const v = resolvePointInput(document, legacy.v, `${label}.v`)
  const diagonal: Vec3 = [u[0] + v[0] - origin[0], u[1] + v[1] - origin[1], u[2] + v[2] - origin[2]]
  const id = `cv-${counters.curve + 1}`
  return { ids: [id], curves: [makePolylineCurve(id, layerId, [origin, u, diagonal, v], true)] }
}

/**
 * 被替换下来的折线是否已成孤儿：只有当前曲面引用它，且它确实是折线。
 *
 * 只在“旧点数组被新点数组替换”时删除：用户显式改引用（新格式曲线 id）不删，
 * 因为那条曲线可能是用户自己的绘图对象，不能因为换引用就被悄悄清掉。
 */
function isOrphanCurve(
  document: ArchDocument,
  surfaceId: GeoObjectId,
  curveId: GeoObjectId,
): boolean {
  const object = findGeoObject(document, curveId)
  if (object === undefined || object.kind !== 'polyline') return false
  const referrers = referrersOf(document, curveId)
  return referrers.length === 1 && referrers[0]?.id === surfaceId
}

function resolveSurfaceCurveUpdate(
  document: ArchDocument,
  surfaceId: GeoObjectId,
  input: SurfaceCurveInput,
  current: GeoObjectId | undefined,
  closed: boolean,
  layerId: GeoLayerId,
  counters: GeoCounters,
  offset: number,
  label: string,
): CurveUpdateResolution {
  const resolved = resolveSurfaceCurveInput(document, input, closed, layerId, counters, offset, label)
  if (typeof input === 'string') return { ...resolved, removedIds: [] }
  const removedIds =
    current !== undefined && isOrphanCurve(document, surfaceId, current) ? [current] : []
  return { ...resolved, removedIds }
}

function resolveSurfaceCurveUpdateList(
  document: ArchDocument,
  surfaceId: GeoObjectId,
  inputs: readonly SurfaceCurveInput[],
  currents: readonly GeoObjectId[],
  closed: boolean,
  layerId: GeoLayerId,
  counters: GeoCounters,
  label: string,
): CurveUpdateResolution {
  const ids: GeoObjectId[] = []
  const curves: GeoPolylineDef[] = []
  const removedIds: GeoObjectId[] = []
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]
    if (input === undefined) continue
    const resolved = resolveSurfaceCurveUpdate(
      document,
      surfaceId,
      input,
      currents[index],
      closed,
      layerId,
      counters,
      curves.length,
      `${label}[${index}]`,
    )
    ids.push(...resolved.ids)
    curves.push(...resolved.curves)
    removedIds.push(...resolved.removedIds)
  }
  // 截面/边界数量变少时，末尾不再被引用的旧折线也一并清掉（同样是孤儿）。
  for (let index = inputs.length; index < currents.length; index += 1) {
    const current = currents[index]
    if (current !== undefined && isOrphanCurve(document, surfaceId, current)) {
      removedIds.push(current)
    }
  }
  return { ids, curves, removedIds }
}

/**
 * 可选样式只在有值时落键：`exactOptionalPropertyTypes` 下 `style: undefined`
 * 不是一个合法的“无样式”，会污染序列化与 `deepEqual` 的字段有无语义。
 */
function withStyle<T extends { style?: GeoStyle }>(def: T, style: GeoStyle | undefined): T {
  return style === undefined ? def : { ...def, style }
}

/**
 * 合并样式补丁：只在补丁里出现过的字段才覆盖，未出现的保留。
 * 逐字段复制而不是对象展开，是为了让 `undefined` 不落键（exactOptionalPropertyTypes
 * 的语义），也避免空 style 对象污染序列化结果。
 */
function mergeStyle(
  base: GeoStyle | undefined,
  patch: Partial<GeoStyle> | undefined,
): GeoStyle | undefined {
  const merged: GeoStyle = {}
  let hasField = false
  for (const source of [base, patch]) {
    if (source === undefined) continue
    if (source.name !== undefined) {
      merged.name = source.name
      hasField = true
    }
    if (source.color !== undefined) {
      merged.color = source.color
      hasField = true
    }
    if (source.visible !== undefined) {
      merged.visible = source.visible
      hasField = true
    }
    if (source.locked !== undefined) {
      merged.locked = source.locked
      hasField = true
    }
    if (source.group !== undefined) {
      merged.group = source.group
      hasField = true
    }
  }
  return hasField ? merged : undefined
}

/**
 * 换图层归属。对象定义是联合类型，逐个分支重建才能保持 `kind` 与其余字段的类型；
 * 这里只改一个字段，用展开会被 `exactOptionalPropertyTypes` 卡住可选字段的语义。
 */
function withLayerId(object: GeoObjectDef, layerId: GeoLayerId): GeoObjectDef {
  switch (object.kind) {
    case 'point':
      return { ...object, layerId }
    case 'line':
      return { ...object, layerId }
    case 'polyline':
      return { ...object, layerId }
    case 'circle':
      return { ...object, layerId }
    case 'arc':
      return { ...object, layerId }
    case 'ellipse':
      return { ...object, layerId }
    case 'spline':
      return { ...object, layerId }
    case 'trimmed-curve':
      return { ...object, layerId }
    case 'offset-curve':
      return { ...object, layerId }
    case 'nurbs-curve':
      return { ...object, layerId }
    case 'nurbs-surface':
      return { ...object, layerId }
    case 'planar-surface':
      return { ...object, layerId }
    case 'extrude-surface':
      return { ...object, layerId }
    case 'revolve-surface':
      return { ...object, layerId }
    case 'loft-surface':
      return { ...object, layerId }
    case 'sweep-surface':
      return { ...object, layerId }
    case 'patch-surface':
      return { ...object, layerId }
    case 'trimmed-surface':
      return { ...object, layerId }
    case 'joined-surface':
      return { ...object, layerId }
    case 'offset-surface':
      return { ...object, layerId }
    case 'shell-surface':
      return { ...object, layerId }
    case 'polysurface':
      return { ...object, layerId }
    case 'mesh':
      return { ...object, layerId }
    case 'linear-dimension':
      return { ...object, layerId }
    case 'text':
      return { ...object, layerId }
    case 'leader':
      return { ...object, layerId }
    case 'level':
      return { ...object, layerId }
    case 'block-definition':
      // 定义本身不渲染，换图层只改归属统计；内嵌几何的 layerId 保留原样。
      return { ...object, layerId }
    case 'block-instance':
      // 实例的图层决定显示/可见性；炸开后新对象进入同一个图层。
      return { ...object, layerId }
  }
}

/**
 * 换对象 id（炸开时把展开器的 `exp-N` 占位 id 换成文档 id）。
 *
 * 与 `withLayerId` 同一写法：联合类型的每个分支都重建一次，避免展开后
 * `kind` 与其它字段的收窄关系丢失。
 */
function withObjectId(object: GeoObjectDef, id: GeoObjectId): GeoObjectDef {
  switch (object.kind) {
    case 'point':
      return { ...object, id }
    case 'line':
      return { ...object, id }
    case 'polyline':
      return { ...object, id }
    case 'circle':
      return { ...object, id }
    case 'arc':
      return { ...object, id }
    case 'ellipse':
      return { ...object, id }
    case 'spline':
      return { ...object, id }
    case 'trimmed-curve':
      return { ...object, id }
    case 'offset-curve':
      return { ...object, id }
    case 'nurbs-curve':
      return { ...object, id }
    case 'nurbs-surface':
      return { ...object, id }
    case 'planar-surface':
      return { ...object, id }
    case 'extrude-surface':
      return { ...object, id }
    case 'revolve-surface':
      return { ...object, id }
    case 'loft-surface':
      return { ...object, id }
    case 'sweep-surface':
      return { ...object, id }
    case 'patch-surface':
      return { ...object, id }
    case 'trimmed-surface':
      return { ...object, id }
    case 'joined-surface':
      return { ...object, id }
    case 'offset-surface':
      return { ...object, id }
    case 'shell-surface':
      return { ...object, id }
    case 'polysurface':
      return { ...object, id }
    case 'mesh':
      return { ...object, id }
    case 'linear-dimension':
      return { ...object, id }
    case 'text':
      return { ...object, id }
    case 'leader':
      return { ...object, id }
    case 'level':
      return { ...object, id }
    case 'block-definition':
      return { ...object, id }
    case 'block-instance':
      return { ...object, id }
  }
}

/**
 * 把展开对象的**占位引用**换成真正的文档 id（P237/B1 炸开）。
 *
 * 展开器（bio-geo `expandBlockInstance`）不碰计数器，只产出 `exp-N` 占位 id；
 * 真正的 id 由 store 按 kind 计数器分配。这一步必须覆盖所有引用字段——漏掉
 * 一个字段就会留下指向占位 id 的悬空引用，写闸门会以 422 拒绝（而不是静默
 * 写坏文档），但用户看到的是难懂的 `geo-ref-missing`，所以这里逐 kind 列全。
 */
function withRemappedObjectRefs(
  object: GeoObjectDef,
  ids: ReadonlyMap<GeoObjectId, GeoObjectId>,
): GeoObjectDef {
  const ref = (id: GeoObjectId): GeoObjectId => {
    const mapped = ids.get(id)
    if (mapped === undefined) {
      throw new GeoStoreError(
        'geo-block-explode-failed',
        `炸开结果里的对象 ${object.id} 引用了 ${id}，但它不在本次展开的对象集合里；` +
          '块定义必须自给自足（内嵌几何只能引用同一份定义内的对象）',
      )
    }
    return mapped
  }
  switch (object.kind) {
    case 'point':
    case 'line':
    case 'polyline':
    case 'circle':
    case 'arc':
    case 'ellipse':
    case 'spline':
    case 'nurbs-curve':
    case 'nurbs-surface':
    case 'mesh':
    case 'block-definition':
    case 'block-instance':
      return object
    case 'trimmed-curve':
      return { ...object, source: ref(object.source) }
    case 'offset-curve':
      return { ...object, source: ref(object.source) }
    case 'planar-surface':
      return { ...object, boundaries: object.boundaries.map(ref) }
    case 'extrude-surface':
      return { ...object, profile: ref(object.profile) }
    case 'revolve-surface':
      return { ...object, profile: ref(object.profile) }
    case 'loft-surface':
      return { ...object, sections: object.sections.map(ref) }
    case 'sweep-surface':
      return { ...object, rail: ref(object.rail), profile: ref(object.profile) }
    case 'patch-surface':
      return { ...object, boundaries: object.boundaries.map(ref) }
    case 'trimmed-surface':
      return { ...object, source: ref(object.source), cutters: object.cutters.map(ref) }
    case 'joined-surface':
      return { ...object, sources: object.sources.map(ref) }
    case 'offset-surface':
    case 'shell-surface':
      return { ...object, source: ref(object.source) }
    case 'polysurface':
      return { ...object, sources: object.sources.map(ref) }
    case 'linear-dimension':
      return { ...object, start: ref(object.start), end: ref(object.end) }
    case 'text':
      return { ...object, position: ref(object.position) }
    case 'leader':
      return { ...object, points: object.points.map(ref) }
    case 'level':
      return { ...object, point: ref(object.point) }
  }
}

/** 重建图层定义（只改父引用），同样保持可选字段“不落键”。 */
function withParentId(layer: LayerDef, parentId: GeoLayerId | undefined): LayerDef {  const next: LayerDef = {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    order: layer.order,
  }
  if (layer.color !== undefined) next.color = layer.color
  if (parentId !== undefined) next.parentId = parentId
  return next
}

function validationMessage(prefix: string, issues: readonly GeoIssue[]): string {
  const errors = issues.filter((issue) => issue.severity === 'error')
  const first = errors[0]
  const detail = first === undefined ? '未知校验错误' : first.message
  return `${prefix}校验未通过（${errors.length} 项错误）：${detail}`
}

function kindMismatch(id: GeoObjectId, expected: string): GeoStoreError {
  return new GeoStoreError('geo-not-found', `几何对象 ${id} 不是${expected}`)
}

function replaceObject(
  document: ArchDocument,
  id: GeoObjectId,
  replacement: GeoObjectDef,
): ArchDocument {
  return {
    ...document,
    objects: document.objects.map((object) => (object.id === id ? replacement : object)),
  }
}

/* ─────────────────── 补丁 → 新定义（单条与批量更新共用） ───────────────────
 *
 * 每个 builder 只做“拿目标对象 + 合并补丁字段 → 重建完整定义”，**不提交**；
 * 提交由调用方决定是单条 `#commit`（撤销标签精确到 kind）还是批量一次
 * `#commit`（M7：一次变换 = 一条 undo）。这样两条路径不可能出现“字段合并
 * 规则不一样”的漂移。
 */

function pointDefOf(target: GeoPointDef, patch: { point?: Vec3; style?: Partial<GeoStyle> }): GeoPointDef {
  const point = patch.point === undefined ? target.point : cloneVec(patch.point)
  return withStyle<GeoPointDef>(
    { kind: 'point', id: target.id, layerId: target.layerId, point },
    mergeStyle(target.style, patch.style),
  )
}

function lineDefOf(
  target: GeoLineDef,
  patch: { start?: GeoPointInput; end?: GeoPointInput; style?: Partial<GeoStyle> },
  document: ArchDocument,
): GeoLineDef {
  const start = resolvePointInput(document, patch.start ?? target.start, 'line.start')
  const end = resolvePointInput(document, patch.end ?? target.end, 'line.end')
  return withStyle<GeoLineDef>(
    { kind: 'line', id: target.id, layerId: target.layerId, start, end },
    mergeStyle(target.style, patch.style),
  )
}

function polylineDefOf(
  target: GeoPolylineDef,
  patch: { points?: readonly GeoPointInput[]; closed?: boolean; style?: Partial<GeoStyle> },
  document: ArchDocument,
): GeoPolylineDef {
  const points =
    patch.points === undefined
      ? target.points.map(cloneVec)
      : resolvePointInputs(document, patch.points, 'polyline.points')
  const closed = patch.closed ?? target.closed
  return withStyle<GeoPolylineDef>(
    { kind: 'polyline', id: target.id, layerId: target.layerId, points, closed },
    mergeStyle(target.style, patch.style),
  )
}

function circleDefOf(
  target: GeoCircleDef,
  patch: { center?: GeoPointInput; normal?: Vec3; radius?: number; style?: Partial<GeoStyle> },
  document: ArchDocument,
): GeoCircleDef {
  const center = resolvePointInput(document, patch.center ?? target.center, 'circle.center')
  const normal = patch.normal === undefined ? target.normal : cloneVec(patch.normal)
  const radius = patch.radius ?? target.radius
  return withStyle<GeoCircleDef>(
    { kind: 'circle', id: target.id, layerId: target.layerId, center, normal, radius },
    mergeStyle(target.style, patch.style),
  )
}

function arcDefOf(
  target: GeoArcDef,
  patch: {
    start?: GeoPointInput
    through?: GeoPointInput
    end?: GeoPointInput
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): GeoArcDef {
  const start = resolvePointInput(document, patch.start ?? target.start, 'arc.start')
  const through = resolvePointInput(document, patch.through ?? target.through, 'arc.through')
  const end = resolvePointInput(document, patch.end ?? target.end, 'arc.end')
  return withStyle<GeoArcDef>(
    { kind: 'arc', id: target.id, layerId: target.layerId, start, through, end },
    mergeStyle(target.style, patch.style),
  )
}

function ellipseDefOf(
  target: GeoEllipseDef,
  patch: {
    center?: GeoPointInput
    normal?: Vec3
    majorRadius?: number
    minorRadius?: number
    rotation?: number
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): GeoEllipseDef {
  return withStyle<GeoEllipseDef>(
    {
      kind: 'ellipse',
      id: target.id,
      layerId: target.layerId,
      center: resolvePointInput(document, patch.center ?? target.center, 'ellipse.center'),
      normal: patch.normal === undefined ? target.normal : cloneVec(patch.normal),
      majorRadius: patch.majorRadius ?? target.majorRadius,
      minorRadius: patch.minorRadius ?? target.minorRadius,
      rotation: patch.rotation ?? target.rotation,
    },
    mergeStyle(target.style, patch.style),
  )
}

function splineDefOf(
  target: GeoSplineDef,
  patch: {
    fitPoints?: readonly GeoPointInput[]
    closed?: boolean
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): GeoSplineDef {
  const fitPoints =
    patch.fitPoints === undefined
      ? target.fitPoints.map(cloneVec)
      : resolvePointInputs(document, patch.fitPoints, 'spline.fitPoints')
  return withStyle<GeoSplineDef>(
    {
      kind: 'spline',
      id: target.id,
      layerId: target.layerId,
      fitPoints,
      closed: patch.closed ?? target.closed,
    },
    mergeStyle(target.style, patch.style),
  )
}

function trimmedCurveDefOf(
  target: GeoTrimmedCurveDef,
  patch: { start?: number; end?: number; style?: Partial<GeoStyle> },
): GeoTrimmedCurveDef {
  return withStyle<GeoTrimmedCurveDef>(
    {
      kind: 'trimmed-curve',
      id: target.id,
      layerId: target.layerId,
      source: target.source,
      start: patch.start ?? target.start,
      end: patch.end ?? target.end,
    },
    mergeStyle(target.style, patch.style),
  )
}

function offsetCurveDefOf(
  target: GeoOffsetCurveDef,
  patch: { distance?: number; style?: Partial<GeoStyle> },
): GeoOffsetCurveDef {
  return withStyle<GeoOffsetCurveDef>(
    {
      kind: 'offset-curve',
      id: target.id,
      layerId: target.layerId,
      source: target.source,
      distance: patch.distance ?? target.distance,
    },
    mergeStyle(target.style, patch.style),
  )
}

/**
 * 合并 NURBS 补丁：只覆盖补丁里出现过的字段。
 *
 * `weights` 的“有无”是语义：补丁不给就保留原状态（有理仍有理、非有理仍非有理）；
 * 想改成非有理曲线请删掉重建，或用全等权值让 OCCT 退化成非有理。`controlPoints`
 * 换了个数但没同时给 weights/knots/multiplicities 时，这里不自动伸缩（猜错只会
 * 产生一条“看起来能用”的曲线），交给写闸门的重数/长度校验报错。
 */
/**
 * 并集补丁的 `weights` → 曲线 1D 权值。
 *
 * 曲面（`nurbs-surface`）的权是 2D 网格；把它更新到曲线上是调用方错误，必须显式
 * 拒绝（静默取第一行会得到一条形状不同的曲线）。
 */
function curveWeightsOf(weights: GeoNurbsWeightsPatch | undefined): number[] | undefined {
  if (weights === undefined) return undefined
  if (weights.some((entry) => Array.isArray(entry))) {
    throw new GeoStoreError(
      'geo-invalid-patch',
      'nurbs-curve.weights 必须是 1D 数组；2D 网格只属于 nurbs-surface',
    )
  }
  return [...(weights as readonly number[])]
}

function nurbsCurveDefOf(
  target: GeoNurbsCurveDef,
  patch: UpdateNurbsCurvePatch,
  document: ArchDocument,
): GeoNurbsCurveDef {
  const base: GeoNurbsCurveDef = {
    kind: 'nurbs-curve',
    id: target.id,
    layerId: target.layerId,
    degree: patch.degree ?? target.degree,
    controlPoints:
      patch.controlPoints === undefined
        ? target.controlPoints.map(cloneVec)
        : resolvePointInputs(document, patch.controlPoints, 'nurbs-curve.controlPoints'),
    knots: patch.knots === undefined ? target.knots : [...patch.knots],
    multiplicities:
      patch.multiplicities === undefined ? target.multiplicities : [...patch.multiplicities],
    periodic: patch.periodic ?? target.periodic,
  }
  const weights = curveWeightsOf(patch.weights)
  if (weights !== undefined) base.weights = weights
  else if (target.weights !== undefined) base.weights = [...target.weights]
  return withStyle<GeoNurbsCurveDef>(base, mergeStyle(target.style, patch.style))
}

/**
 * 合并文档级 NURBS 曲面补丁（P293）：字段省略 = 保留原值。
 *
 * 极点/权/节点是**整体替换**（不是逐点增量）：移动一个极点的调用方给出完整网格，
 * 写闸门按同一份口径校验"极点数量与重数是否对得上"。只想改一个极点请用
 * `updateNurbsSurface` 的便捷路径或客户端纯函数先算完整网格。
 *
 * `weights` 的"有无"仍是语义：补丁不给就保留原状态；给了 2D 网格就整体替换。
 */
function nurbsSurfaceDefOf(
  target: GeoNurbsSurfaceDef,
  patch: GeoObjectUpdatePatch,
): GeoNurbsSurfaceDef {
  const poles =
    patch.poles === undefined
      ? target.poles.map((row) => row.map(cloneVec))
      : patch.poles.map((row) => row.map(cloneVec))
  const weightsPatch = patch.weights as GeoNurbsWeightsPatch | undefined
  let weights: readonly (readonly number[])[] | undefined
  if (weightsPatch !== undefined) {
    if (!weightsPatch.every((entry) => Array.isArray(entry))) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        'nurbs-surface.weights 必须是 2D 网格（number[][]）；1D 数组只属于 nurbs-curve',
      )
    }
    weights = (weightsPatch as readonly (readonly number[])[]).map((row) => [...row])
  } else if (target.weights !== undefined) {
    weights = target.weights.map((row) => [...row])
  }
  const base: GeoNurbsSurfaceDef = {
    kind: 'nurbs-surface',
    id: target.id,
    layerId: target.layerId,
    degreeU: patch.degreeU ?? target.degreeU,
    degreeV: patch.degreeV ?? target.degreeV,
    poles,
    knotsU: patch.knotsU === undefined ? [...target.knotsU] : [...patch.knotsU],
    multiplicitiesU:
      patch.multiplicitiesU === undefined
        ? [...target.multiplicitiesU]
        : [...patch.multiplicitiesU],
    knotsV: patch.knotsV === undefined ? [...target.knotsV] : [...patch.knotsV],
    multiplicitiesV:
      patch.multiplicitiesV === undefined
        ? [...target.multiplicitiesV]
        : [...patch.multiplicitiesV],
    closedU: patch.closedU ?? target.closedU,
    closedV: patch.closedV ?? target.closedV,
  }
  if (weights !== undefined) base.weights = weights
  return withStyle<GeoNurbsSurfaceDef>(base, mergeStyle(target.style, patch.style))
}

/** 更新结果：新定义 + 旧点数组替换时新建的曲线 / 被替换下来的孤儿折线。 */
interface UpdatedObject {
  readonly definition: GeoObjectDef
  readonly extraCurves: readonly GeoPolylineDef[]
  readonly removedIds: readonly GeoObjectId[]
}

/** 非曲面（以及没有旧点数组的补丁）不需要额外曲线。 */
function plainUpdate(definition: GeoObjectDef): UpdatedObject {
  return { definition, extraCurves: [], removedIds: [] }
}

/** 曲面 options 的“有无”语义：补丁不给 = 保留原选项；给了整体替换。 */
function mergeOptions(
  target: GeoSurfaceOptions | undefined,
  patch: GeoSurfaceOptions | undefined,
): GeoSurfaceOptions | undefined {
  if (patch !== undefined) return cloneOptions(patch)
  return target === undefined ? undefined : cloneOptions(target)
}

function withSurfaceOptions<T extends { options?: GeoSurfaceOptions }>(
  base: T,
  options: GeoSurfaceOptions | undefined,
): T {
  return options === undefined ? base : { ...base, options }
}

function planarSurfaceDefOf(
  target: GeoPlanarSurfaceDef,
  patch: {
    boundaries?: readonly SurfaceCurveInput[]
    origin?: GeoObjectId
    u?: GeoObjectId
    v?: GeoObjectId
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const layerId = target.layerId
  const counters = document.counters
  let resolution: CurveUpdateResolution
  if (patch.boundaries !== undefined) {
    if (patch.origin !== undefined || patch.u !== undefined || patch.v !== undefined) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        '平面面的补丁不能同时给 boundaries 与 origin/u/v（新旧两种定义只能选一种）',
      )
    }
    const boundaryIds: GeoObjectId[] = []
    for (const item of patch.boundaries) {
      if (typeof item !== 'string') {
        throw new GeoStoreError(
          'geo-invalid-patch',
          '平面面的 boundaries 只能是曲线 id 数组；v3 的点定义请用 origin/u/v 补丁',
        )
      }
      boundaryIds.push(item)
    }
    resolution = { ids: boundaryIds, curves: [], removedIds: [] }
  } else if (patch.origin !== undefined || patch.u !== undefined || patch.v !== undefined) {
    if (patch.origin === undefined || patch.u === undefined || patch.v === undefined) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        '平面面的旧格式补丁必须同时给 origin / u / v（只改一个点定义不出新的平行四边形）',
      )
    }
    const resolved = resolvePlanarSurfaceInput(
      document,
      { origin: patch.origin, u: patch.u, v: patch.v },
      layerId,
      counters,
      'planar-surface',
    )
    const current = target.boundaries[0]
    const removedIds =
      current !== undefined && isOrphanCurve(document, target.id, current) ? [current] : []
    resolution = { ...resolved, removedIds }
  } else {
    resolution = { ids: [...target.boundaries], curves: [], removedIds: [] }
  }
  const base: GeoPlanarSurfaceDef = {
    kind: 'planar-surface',
    id: target.id,
    layerId,
    boundaries: resolution.ids,
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: resolution.curves,
    removedIds: resolution.removedIds,
  }
}

function extrudeSurfaceDefOf(
  target: GeoExtrudeSurfaceDef,
  patch: {
    profile?: SurfaceCurveInput
    vector?: Vec3
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const profile: CurveUpdateResolution =
    patch.profile === undefined
      ? { ids: [target.profile], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdate(
          document,
          target.id,
          patch.profile,
          target.profile,
          true,
          target.layerId,
          document.counters,
          0,
          'extrude-surface.profile',
        )
  const base: GeoExtrudeSurfaceDef = {
    kind: 'extrude-surface',
    id: target.id,
    layerId: target.layerId,
    profile: firstCurveId(profile),
    vector: patch.vector === undefined ? cloneVec(target.vector) : cloneVec(patch.vector),
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: profile.curves,
    removedIds: profile.removedIds,
  }
}

function revolveSurfaceDefOf(
  target: GeoRevolveSurfaceDef,
  patch: {
    profile?: SurfaceCurveInput
    axisOrigin?: Vec3
    axisDirection?: Vec3
    angle?: number
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const profile: CurveUpdateResolution =
    patch.profile === undefined
      ? { ids: [target.profile], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdate(
          document,
          target.id,
          patch.profile,
          target.profile,
          true,
          target.layerId,
          document.counters,
          0,
          'revolve-surface.profile',
        )
  const base: GeoRevolveSurfaceDef = {
    kind: 'revolve-surface',
    id: target.id,
    layerId: target.layerId,
    profile: firstCurveId(profile),
    axisOrigin: patch.axisOrigin === undefined ? cloneVec(target.axisOrigin) : cloneVec(patch.axisOrigin),
    axisDirection:
      patch.axisDirection === undefined
        ? cloneVec(target.axisDirection)
        : cloneVec(patch.axisDirection),
    angle: patch.angle ?? target.angle,
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: profile.curves,
    removedIds: profile.removedIds,
  }
}

function loftSurfaceDefOf(
  target: GeoLoftSurfaceDef,
  patch: {
    sections?: readonly SurfaceCurveInput[]
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const sections: CurveUpdateResolution =
    patch.sections === undefined
      ? { ids: [...target.sections], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdateList(
          document,
          target.id,
          patch.sections,
          target.sections,
          true,
          target.layerId,
          document.counters,
          'loft-surface.sections',
        )
  const base: GeoLoftSurfaceDef = {
    kind: 'loft-surface',
    id: target.id,
    layerId: target.layerId,
    sections: sections.ids,
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: sections.curves,
    removedIds: sections.removedIds,
  }
}

function sweepSurfaceDefOf(
  target: GeoSweepSurfaceDef,
  patch: {
    profile?: SurfaceCurveInput
    rail?: SurfaceCurveInput
    /** 旧字段名：与 rail 同义（旧客户端/旧脚本）。 */
    path?: SurfaceCurveInput
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const profile: CurveUpdateResolution =
    patch.profile === undefined
      ? { ids: [target.profile], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdate(
          document,
          target.id,
          patch.profile,
          target.profile,
          true,
          target.layerId,
          document.counters,
          0,
          'sweep-surface.profile',
        )
  const railInput = patch.rail ?? patch.path
  const rail: CurveUpdateResolution =
    railInput === undefined
      ? { ids: [target.rail], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdate(
          document,
          target.id,
          railInput,
          target.rail,
          false,
          target.layerId,
          document.counters,
          profile.curves.length,
          'sweep-surface.rail',
        )
  const base: GeoSweepSurfaceDef = {
    kind: 'sweep-surface',
    id: target.id,
    layerId: target.layerId,
    rail: firstCurveId(rail),
    profile: firstCurveId(profile),
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: [...profile.curves, ...rail.curves],
    removedIds: [...profile.removedIds, ...rail.removedIds],
  }
}

function patchSurfaceDefOf(
  target: GeoPatchSurfaceDef,
  patch: {
    boundaries?: readonly SurfaceCurveInput[]
    options?: GeoSurfaceOptions
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const boundaries: CurveUpdateResolution =
    patch.boundaries === undefined
      ? { ids: [...target.boundaries], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdateList(
          document,
          target.id,
          patch.boundaries,
          target.boundaries,
          false,
          target.layerId,
          document.counters,
          'patch-surface.boundaries',
        )
  const base: GeoPatchSurfaceDef = {
    kind: 'patch-surface',
    id: target.id,
    layerId: target.layerId,
    boundaries: boundaries.ids,
  }
  return {
    definition: withStyle(
      withSurfaceOptions(base, mergeOptions(target.options, patch.options)),
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: boundaries.curves,
    removedIds: boundaries.removedIds,
  }
}

function trimmedSurfaceDefOf(
  target: GeoTrimmedSurfaceDef,
  patch: {
    cutters?: readonly SurfaceCurveInput[]
    keep?: GeoTrimKeep
    style?: Partial<GeoStyle>
  },
  document: ArchDocument,
): UpdatedObject {
  const cutters: CurveUpdateResolution =
    patch.cutters === undefined
      ? { ids: [...target.cutters], curves: [], removedIds: [] }
      : resolveSurfaceCurveUpdateList(
          document,
          target.id,
          patch.cutters,
          target.cutters,
          true,
          target.layerId,
          document.counters,
          'trimmed-surface.cutters',
        )
  return {
    definition: withStyle<GeoTrimmedSurfaceDef>(
      {
        kind: 'trimmed-surface',
        id: target.id,
        layerId: target.layerId,
        source: target.source,
        cutters: cutters.ids,
        keep: patch.keep ?? target.keep,
      },
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: cutters.curves,
    removedIds: cutters.removedIds,
  }
}

function joinedSurfaceDefOf(
  target: GeoJoinedSurfaceDef,
  patch: {
    sources?: readonly GeoObjectId[]
    style?: Partial<GeoStyle>
  },
): UpdatedObject {
  return {
    definition: withStyle<GeoJoinedSurfaceDef>(
      {
        kind: 'joined-surface',
        id: target.id,
        layerId: target.layerId,
        sources: patch.sources === undefined ? cloneRefs(target.sources) : cloneRefs(patch.sources),
      },
      mergeStyle(target.style, patch.style),
    ),
    extraCurves: [],
    removedIds: [],
  }
}

/** 任一曲面 kind 的更新：六个基础曲面 + 修剪/缝合历史。 */
function updateSurfaceOf(
  target: GeoSurfaceObjectDef,
  patch: GeoObjectUpdatePatch,
  document: ArchDocument,
): UpdatedObject {
  switch (target.kind) {
    case 'nurbs-surface':
      return {
        definition: nurbsSurfaceDefOf(target, {
          ...(patch.degreeU === undefined ? {} : { degreeU: patch.degreeU }),
          ...(patch.degreeV === undefined ? {} : { degreeV: patch.degreeV }),
          ...(patch.poles === undefined ? {} : { poles: patch.poles }),
          ...(patch.weights === undefined ? {} : { weights: patch.weights }),
          ...(patch.knotsU === undefined ? {} : { knotsU: patch.knotsU }),
          ...(patch.multiplicitiesU === undefined
            ? {}
            : { multiplicitiesU: patch.multiplicitiesU }),
          ...(patch.knotsV === undefined ? {} : { knotsV: patch.knotsV }),
          ...(patch.multiplicitiesV === undefined
            ? {}
            : { multiplicitiesV: patch.multiplicitiesV }),
          ...(patch.closedU === undefined ? {} : { closedU: patch.closedU }),
          ...(patch.closedV === undefined ? {} : { closedV: patch.closedV }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        }),
        extraCurves: [],
        removedIds: [],
      }
    case 'planar-surface':
      return planarSurfaceDefOf(
        target,
        {
          ...(patch.boundaries === undefined ? {} : { boundaries: patch.boundaries }),
          ...(patch.origin === undefined ? {} : { origin: patch.origin }),
          ...(patch.u === undefined ? {} : { u: patch.u }),
          ...(patch.v === undefined ? {} : { v: patch.v }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'extrude-surface':
      return extrudeSurfaceDefOf(
        target,
        {
          ...(patch.profile === undefined ? {} : { profile: patch.profile }),
          ...(patch.vector === undefined ? {} : { vector: patch.vector }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'revolve-surface':
      return revolveSurfaceDefOf(
        target,
        {
          ...(patch.profile === undefined ? {} : { profile: patch.profile }),
          ...(patch.axisOrigin === undefined ? {} : { axisOrigin: patch.axisOrigin }),
          ...(patch.axisDirection === undefined ? {} : { axisDirection: patch.axisDirection }),
          ...(patch.angle === undefined ? {} : { angle: patch.angle }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'loft-surface':
      return loftSurfaceDefOf(
        target,
        {
          ...(patch.sections === undefined ? {} : { sections: patch.sections }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'sweep-surface':
      return sweepSurfaceDefOf(
        target,
        {
          ...(patch.profile === undefined ? {} : { profile: patch.profile }),
          ...(patch.rail === undefined ? {} : { rail: patch.rail }),
          ...(patch.path === undefined ? {} : { path: patch.path }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'patch-surface':
      return patchSurfaceDefOf(
        target,
        {
          ...(patch.boundaries === undefined ? {} : { boundaries: patch.boundaries }),
          ...(patch.options === undefined ? {} : { options: patch.options }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'trimmed-surface':
      return trimmedSurfaceDefOf(
        target,
        {
          ...(patch.cutters === undefined ? {} : { cutters: patch.cutters }),
          ...(patch.keep === undefined ? {} : { keep: patch.keep }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
        document,
      )
    case 'joined-surface':
      return joinedSurfaceDefOf(target, {
        ...(patch.sources === undefined ? {} : { sources: patch.sources }),
        ...(patch.style === undefined ? {} : { style: patch.style }),
      })
    case 'offset-surface':
      return {
        definition: withStyle<GeoOffsetSurfaceDef>(
          withSurfaceOptions<GeoOffsetSurfaceDef>(
            {
              kind: 'offset-surface',
              id: target.id,
              layerId: target.layerId,
              source: target.source,
              distance: patch.distance ?? target.distance,
            },
            mergeOptions(target.options, patch.options),
          ),
          mergeStyle(target.style, patch.style),
        ),
        extraCurves: [],
        removedIds: [],
      }
    case 'shell-surface':
      return {
        definition: withStyle<GeoShellSurfaceDef>(
          withSurfaceOptions<GeoShellSurfaceDef>(
            {
              kind: 'shell-surface',
              id: target.id,
              layerId: target.layerId,
              source: target.source,
              thickness: patch.thickness ?? target.thickness,
            },
            mergeOptions(target.options, patch.options),
          ),
          mergeStyle(target.style, patch.style),
        ),
        extraCurves: [],
        removedIds: [],
      }
    case 'polysurface':
      return {
        definition: withStyle<GeoPolySurfaceDef>(
          {
            ...target,
            sources: cloneRefs(target.sources),
            topology: clonePolySurfaceTopology(target.topology),
            mesh: clonePolySurfaceMesh(target.mesh),
            bounds: { min: cloneVec(target.bounds.min), max: cloneVec(target.bounds.max) },
            ...(target.editHistory === undefined
              ? {}
              : { editHistory: clonePolySurfaceEditHistory(target.editHistory) }),
            ...(patch.faceColors === undefined
              ? {}
              : { faceColors: cloneFaceColors(patch.faceColors) }),
          },
          mergeStyle(target.style, patch.style),
        ),
        extraCurves: [],
        removedIds: [],
      }
  }
}

/** 多重曲面拓扑深拷贝（写闸门/撤销栈不能共享可变数组）。 */
function clonePolySurfaceTopology(topology: GeoPolySurfaceTopology): GeoPolySurfaceTopology {
  return {
    solid: topology.solid,
    faces: topology.faces.map((face) => ({
      area: face.area,
      ...(face.triangleCount === undefined ? {} : { triangleCount: face.triangleCount }),
    })),
    edges: topology.edges.map((edge) => ({
      points: edge.points.map(cloneVec),
      faceIndices: [...edge.faceIndices],
    })),
  }
}

/** 逐面颜色表深拷贝：写闸门/撤销栈不能共享同一份可变对象。 */
function cloneFaceColors(
  faceColors: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...faceColors }
}

/** 面级编辑溯源深拷贝（撤销栈/写入不能共享可变数组）。 */
function clonePolySurfaceEditHistory(
  steps: readonly GeoPolySurfaceEditStep[],
): readonly GeoPolySurfaceEditStep[] {
  return steps.map((step) => ({
    op: step.op,
    sourceId: step.sourceId,
    ...(step.faces === undefined ? {} : { faces: [...step.faces] }),
  }))
}

/** 多重曲面显示网格深拷贝（base64 是不可变字符串，计数是标量）。 */
function clonePolySurfaceMesh(mesh: GeoPolySurfaceMesh): GeoPolySurfaceMesh {
  return {
    positionsBase64: mesh.positionsBase64,
    indicesBase64: mesh.indicesBase64,
    ...(mesh.normalsBase64 === undefined ? {} : { normalsBase64: mesh.normalsBase64 }),
    triangleCount: mesh.triangleCount,
    vertexCount: mesh.vertexCount,
  }
}

function meshDefOf(target: GeoMeshDef, patch: UpdateMeshPatch): GeoMeshDef {
  const decoded = decodeMeshDef(target)
  const positions = patch.positions ?? decoded.positions
  const indices = patch.indices ?? decoded.indices
  const vertexCount = Math.floor(positions.length / 3)
  const geometryChanged = patch.positions !== undefined || patch.indices !== undefined

  let normals: Float32Array | undefined
  if ('normals' in patch) {
    normals = patch.normals
  } else if (vertexCount === target.vertexCount) {
    // 顶点数没变才保留原法向；变了旧法向长度必然不匹配，交给补丁决定。
    normals = decoded.normals
  }

  // 四边拓扑同理：键存在 = 补丁显式给（含 undefined 删除）；省略时几何没变
  // 才保留旧值。positions/indices 变了还留旧拓扑会指向错顶点。
  let quad: GeoMeshQuadDef | undefined
  if ('quad' in patch) {
    quad = patch.quad === undefined ? undefined : encodeMeshQuad(patch.quad.faceOffsets, patch.quad.faceVertices)
  } else if (!geometryChanged) {
    quad = target.quad
  }

  const encoded = encodeMesh(positions, indices, normals)
  const base: GeoMeshDef = {
    kind: 'mesh',
    id: target.id,
    layerId: target.layerId,
    ...encoded,
  }
  if (quad !== undefined) base.quad = quad
  return withStyle<GeoMeshDef>(base, mergeStyle(target.style, patch.style))
}

/**
 * 合并注释补丁：字段省略 = 保留原值；数组/向量复制成新数组。
 *
 * 覆盖文字（`textOverride`）只支持设置，不支持改回自动文字——这与图层颜色
 * “不能清空”同一口径：清空需要显式 null 语义，等 UI 有恢复默认的交互再加。
 */
/** 注释补丁的点引用：并集补丁的 `start/end` 也允许 Vec3，这里只接受字符串 id。 */
function annotationRefOf(value: GeoPointInput | undefined, fallback: GeoObjectId): GeoObjectId {
  if (value === undefined) return fallback
  if (typeof value !== 'string') {
    throw new GeoStoreError(
      'geo-invalid-patch',
      '注释对象的点引用必须是几何对象 id 字符串；曲线才接受坐标',
    )
  }
  return value
}

function annotationRefsOf(
  values: readonly GeoPointInput[],
): GeoObjectId[] {
  return values.map((value) => {
    if (typeof value !== 'string') {
      throw new GeoStoreError(
        'geo-invalid-patch',
        '注释对象的点引用必须是几何对象 id 字符串；曲线才接受坐标',
      )
    }
    return value
  })
}

function annotationDefOf(
  target: GeoAnnotationDef,
  patch: GeoObjectUpdatePatch,
): GeoAnnotationDef {
  switch (target.kind) {
    case 'linear-dimension': {
      const base: GeoLinearDimensionDef = {
        kind: 'linear-dimension',
        id: target.id,
        layerId: target.layerId,
        start: annotationRefOf(patch.start, target.start),
        end: annotationRefOf(patch.end, target.end),
        offset: patch.offset === undefined ? target.offset : cloneVec(patch.offset),
      }
      const textOverride = patch.textOverride ?? target.textOverride
      if (textOverride !== undefined) base.textOverride = textOverride
      const precision = patch.precision ?? target.precision
      if (precision !== undefined) base.precision = precision
      return withStyle<GeoLinearDimensionDef>(base, mergeStyle(target.style, patch.style))
    }
    case 'text': {
      const base: GeoTextDef = {
        kind: 'text',
        id: target.id,
        layerId: target.layerId,
        position: patch.position ?? target.position,
        text: patch.text ?? target.text,
        height: patch.height ?? target.height,
      }
      const rotation = patch.rotation ?? target.rotation
      if (rotation !== undefined) base.rotation = rotation
      return withStyle<GeoTextDef>(base, mergeStyle(target.style, patch.style))
    }
    case 'leader':
      return withStyle<GeoLeaderDef>(
        {
          kind: 'leader',
          id: target.id,
          layerId: target.layerId,
          points: patch.points === undefined ? target.points : annotationRefsOf(patch.points),
          text: patch.text ?? target.text,
          height: patch.height ?? target.height,
        },
        mergeStyle(target.style, patch.style),
      )
    case 'level': {
      const base: GeoLevelDef = {
        kind: 'level',
        id: target.id,
        layerId: target.layerId,
        point: patch.levelPoint ?? target.point,
      }
      const textOverride = patch.textOverride ?? target.textOverride
      if (textOverride !== undefined) base.textOverride = textOverride
      const precision = patch.precision ?? target.precision
      if (precision !== undefined) base.precision = precision
      return withStyle<GeoLevelDef>(base, mergeStyle(target.style, patch.style))
    }
  }
}

/**
 * 块定义补丁 → 新定义。`objects` 缺省保留原几何（深拷贝）；给出时按文档对象 id
 * 重新取依赖闭包，语义与创建时一致（选中哪些几何 = 复制哪些几何）。
 */
function blockDefinitionDefOf(
  target: GeoBlockDefinitionDef,
  patch: GeoObjectUpdatePatch,
  document: ArchDocument,
): GeoBlockDefinitionDef {
  return withStyle<GeoBlockDefinitionDef>(
    {
      kind: 'block-definition',
      id: target.id,
      layerId: target.layerId,
      name: patch.name ?? target.name,
      objects:
        patch.objects === undefined
          ? target.objects.map(cloneGeoObject)
          : collectBlockDefinitionObjects(document, patch.objects),
    },
    mergeStyle(target.style, patch.style),
  )
}

/** 块实例补丁 → 新实例；可选字段的“有无”语义保留（缺省仍是 0 旋转/1 缩放）。 */
function blockInstanceDefOf(
  target: GeoBlockInstanceDef,
  patch: GeoObjectUpdatePatch,
): GeoBlockInstanceDef {
  const base: GeoBlockInstanceDef = {
    kind: 'block-instance',
    id: target.id,
    layerId: target.layerId,
    definitionId: patch.definitionId ?? target.definitionId,
    insert: patch.insert === undefined ? cloneVec(target.insert) : cloneVec(patch.insert),
  }
  const rotation = patch.rotation ?? target.rotation
  if (rotation !== undefined) base.rotation = rotation
  const scale = patch.scale ?? target.scale
  if (scale !== undefined) base.scale = cloneVec(scale)
  return withStyle<GeoBlockInstanceDef>(base, mergeStyle(target.style, patch.style))
}

/**
 * 补丁里“属于该 kind”的字段清单（键名与 {@link GeoObjectUpdatePatch} 一致）。
 * 用来拒绝“对线应用 point 字段”这类调用方错误，而不是静默忽略。
 */
const UPDATE_FIELDS: Readonly<Record<GeoObjectKind, readonly string[]>> = {
  point: ['point', 'style'],
  line: ['start', 'end', 'style'],
  polyline: ['points', 'closed', 'style'],
  circle: ['center', 'normal', 'radius', 'style'],
  arc: ['start', 'through', 'end', 'style'],
  ellipse: ['center', 'normal', 'majorRadius', 'minorRadius', 'rotation', 'style'],
  spline: ['fitPoints', 'closed', 'style'],
  'trimmed-curve': ['trimStart', 'trimEnd', 'style'],
  'offset-curve': ['offsetDistance', 'style'],
  'nurbs-curve': [
    'degree',
    'controlPoints',
    'weights',
    'knots',
    'multiplicities',
    'periodic',
    'style',
  ],
  'nurbs-surface': [
    'degreeU',
    'degreeV',
    'poles',
    'weights',
    'knotsU',
    'multiplicitiesU',
    'knotsV',
    'multiplicitiesV',
    'closedU',
    'closedV',
    'style',
  ],
  'planar-surface': ['boundaries', 'origin', 'u', 'v', 'options', 'style'],
  'extrude-surface': ['profile', 'vector', 'options', 'style'],
  'revolve-surface': ['profile', 'axisOrigin', 'axisDirection', 'angle', 'options', 'style'],
  'loft-surface': ['sections', 'options', 'style'],
  'sweep-surface': ['profile', 'rail', 'path', 'options', 'style'],
  'patch-surface': ['boundaries', 'options', 'style'],
  'trimmed-surface': ['cutters', 'keep', 'style'],
  'joined-surface': ['sources', 'style'],
  'offset-surface': ['distance', 'options', 'style'],
  'shell-surface': ['thickness', 'options', 'style'],
  // 多重曲面的几何是 BRep 快照，改几何必须重新捕获；patch 只允许样式与
  // 逐面颜色（P261，颜色是显示属性，不改变 BRep/拓扑）。
  polysurface: ['style', 'faceColors'],
  mesh: ['positions', 'indices', 'normals', 'quad', 'style'],
  'linear-dimension': ['start', 'end', 'offset', 'textOverride', 'precision', 'style'],
  text: ['position', 'text', 'height', 'rotation', 'style'],
  leader: ['points', 'text', 'height', 'style'],
  // 标高的锚点在 store 内部叫 levelPoint（`point` 已用于点坐标）。
  level: ['levelPoint', 'textOverride', 'precision', 'style'],
  // 块定义：改块名 / 重取内嵌几何 / 样式；id 与图层归属不走 patch。
  'block-definition': ['name', 'objects', 'style'],
  // 块实例：换定义、移动插入点、旋转、缩放、样式。
  'block-instance': ['definitionId', 'insert', 'rotation', 'scale', 'style'],
}

/** 补丁是否至少给出一个该 kind 的字段；`normals` 显式 undefined 也算。 */
function hasApplicableField(kind: GeoObjectKind, patch: GeoObjectUpdatePatch): boolean {
  for (const field of UPDATE_FIELDS[kind]) {
    if (field === 'normals') {
      if ('normals' in patch) return true
      continue
    }
    if ((patch as Record<string, unknown>)[field] !== undefined) return true
  }
  return false
}

/**
 * 按目标 kind 把并集补丁写成完整定义。调用方必须先用 `hasApplicableField`
 * 检查过（否则这里返回的是“字段全都没变”的同值定义）。
 */
function updateDefOf(
  target: GeoObjectDef,
  patch: GeoObjectUpdatePatch,
  document: ArchDocument,
): UpdatedObject {
  switch (target.kind) {
    case 'point':
      return plainUpdate(pointDefOf(target, patch))
    case 'line':
      return plainUpdate(lineDefOf(target, patch, document))
    case 'polyline':
      return plainUpdate(polylineDefOf(target, patch, document))
    case 'circle':
      return plainUpdate(circleDefOf(target, patch, document))
    case 'arc':
      return plainUpdate(arcDefOf(target, patch, document))
    case 'ellipse':
      return plainUpdate(ellipseDefOf(target, patch, document))
    case 'spline':
      return plainUpdate(splineDefOf(target, patch, document))
    case 'trimmed-curve':
      return plainUpdate(
        trimmedCurveDefOf(target, {
          ...(patch.trimStart === undefined ? {} : { start: patch.trimStart }),
          ...(patch.trimEnd === undefined ? {} : { end: patch.trimEnd }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        }),
      )
    case 'offset-curve':
      return plainUpdate(
        offsetCurveDefOf(target, {
          ...(patch.offsetDistance === undefined ? {} : { distance: patch.offsetDistance }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        }),
      )
    case 'nurbs-curve':
      return plainUpdate(
        nurbsCurveDefOf(target, {
          ...(patch.degree === undefined ? {} : { degree: patch.degree }),
          ...(patch.controlPoints === undefined ? {} : { controlPoints: patch.controlPoints }),
          ...(patch.weights === undefined
            ? {}
            : { weights: (patch.weights as readonly number[]) }),
          ...(patch.knots === undefined ? {} : { knots: patch.knots }),
          ...(patch.multiplicities === undefined
            ? {}
            : { multiplicities: patch.multiplicities }),
          ...(patch.periodic === undefined ? {} : { periodic: patch.periodic }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        }, document),
      )
    case 'nurbs-surface':
    case 'planar-surface':
    case 'extrude-surface':
    case 'revolve-surface':
    case 'loft-surface':
    case 'sweep-surface':
    case 'patch-surface':
    case 'trimmed-surface':
    case 'joined-surface':
    case 'offset-surface':
    case 'shell-surface':
    case 'polysurface':
      return updateSurfaceOf(target, patch, document)
    case 'mesh':
      return plainUpdate(
        meshDefOf(target, {
          ...(patch.positions === undefined ? {} : { positions: patch.positions }),
          ...(patch.indices === undefined ? {} : { indices: patch.indices }),
          ...('normals' in patch ? { normals: patch.normals } : {}),
          // P288：四边拓扑与 normals 一样按“键存在”区分替换/删除；
          // 省略时 meshDefOf 只在几何未变时保留旧值。
          ...('quad' in patch ? { quad: patch.quad } : {}),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        }),
      )
    case 'linear-dimension':
    case 'text':
    case 'leader':
    case 'level':
      return plainUpdate(annotationDefOf(target, patch))
    case 'block-definition':
      return plainUpdate(blockDefinitionDefOf(target, patch, document))
    case 'block-instance':
      return plainUpdate(blockInstanceDefOf(target, patch))
  }
}

/** 单条更新的撤销标签：批量路径用统一标签，单条路径保持“更新<类型>”。 */
export const UPDATE_LABELS: Readonly<Record<GeoObjectKind, string>> = {
  point: '更新点',
  line: '更新线',
  polyline: '更新折线',
  circle: '更新圆',
  arc: '更新弧',
  ellipse: '更新椭圆',
  spline: '更新样条',
  'trimmed-curve': '更新修剪曲线',
  'offset-curve': '更新偏移曲线',
  'nurbs-curve': '更新 NURBS 曲线',
  'nurbs-surface': '更新 NURBS 曲面',
  'planar-surface': '更新面',
  'extrude-surface': '更新拉伸曲面',
  'revolve-surface': '更新旋转曲面',
  'loft-surface': '更新放样曲面',
  'sweep-surface': '更新扫掠曲面',
  'patch-surface': '更新 patch 曲面',
  'trimmed-surface': '更新修剪曲面',
  'joined-surface': '更新缝合曲面',
  'offset-surface': '更新偏移曲面',
  'shell-surface': '更新壳曲面',
  polysurface: '更新多重曲面',
  mesh: '更新网格',
  'linear-dimension': '更新线性尺寸',
  text: '更新文字',
  leader: '更新引线',
  level: '更新标高',
  'block-definition': '更新块定义',
  'block-instance': '更新块实例',
}

/** 面板顺序：追加到当前最大 order 之后；没有图层时从 0 开始。 */
function nextLayerOrder(document: ArchDocument): number {
  let max = -1
  for (const layer of document.layers) {
    if (layer.order > max) max = layer.order
  }
  return max + 1
}

export class GeoStore {
  #document: ArchDocument
  #undoStack: Snapshot[] = []
  #redoStack: Snapshot[] = []

  constructor(document?: ArchDocument) {
    const initial = document ?? emptyArchDocument()
    const issues = validateArchDocument(initial)
    if (hasGeoErrors(issues)) {
      throw new GeoStoreError('geo-invalid-document', validationMessage('初始文档', issues), {
        issues,
      })
    }
    this.#document = cloneArchDocument(initial)
  }

  /** 深拷贝：调用方改返回值不会影响内部状态与历史快照。 */
  get document(): ArchDocument {
    return cloneArchDocument(this.#document)
  }

  get history(): GeoHistoryState {
    const undo = this.#undoStack[this.#undoStack.length - 1]
    const redo = this.#redoStack[this.#redoStack.length - 1]
    const state: GeoHistoryState = {
      canUndo: undo !== undefined,
      canRedo: redo !== undefined,
      depth: this.#undoStack.length,
    }
    if (undo !== undefined) state.undoLabel = undo.label
    if (redo !== undefined) state.redoLabel = redo.label
    return state
  }

  // ─────────────────────────── 图层 ───────────────────────────

  createLayer(input: CreateLayerInput): GeoLayerId {
    const id = nextLayerId(this.#document.counters)
    // 先查父层：不存在时给 geo-layer-not-found（404），而不是让校验器报成
    // geo-layer-ref-missing 这种“文档坏了”的错误。
    if (input.parentId !== undefined) this.#requireLayer(input.parentId)
    const layer: LayerDef = {
      id,
      name: input.name,
      visible: input.visible ?? true,
      locked: input.locked ?? false,
      order: input.order ?? nextLayerOrder(this.#document),
    }
    if (input.color !== undefined) layer.color = input.color
    if (input.parentId !== undefined) layer.parentId = input.parentId
    this.#commit('创建图层', (document) => ({
      ...document,
      layers: [...document.layers, layer],
      counters: withLayerCounterBumped(document.counters),
    }))
    return id
  }

  updateLayer(id: GeoLayerId, patch: UpdateLayerPatch): void {
    const target = this.#requireLayer(id)
    if (patch.parentId !== undefined) {
      if (patch.parentId === id) {
        throw new GeoStoreError('geo-layer-cycle', `图层 ${id} 不能把自己作为父图层`, {
          layerId: id,
        })
      }
      this.#requireLayer(patch.parentId)
    }
    const next: LayerDef = {
      id: target.id,
      name: patch.name ?? target.name,
      visible: patch.visible ?? target.visible,
      locked: patch.locked ?? target.locked,
      order: patch.order ?? target.order,
    }
    const color = patch.color ?? target.color
    if (color !== undefined) next.color = color
    const parentId = patch.parentId ?? target.parentId
    if (parentId !== undefined) next.parentId = parentId
    // 跨层成环由 `#commit` 的全量校验兜住（geo-layer-cycle → 400）。
    this.#commit('更新图层', (document) => ({
      ...document,
      layers: document.layers.map((layer) => (layer.id === id ? next : layer)),
    }))
  }

  setCurrentLayer(id: GeoLayerId): void {
    this.#requireLayer(id)
    this.#commit('切换当前图层', (document) => ({ ...document, currentLayerId: id }))
  }

  /**
   * 删除图层：不删对象。
   *
   * 规则顺序：最后一层 → 当前层 → 有对象没 moveTo。默认图层**没有**特殊保护，
   * 同样受前两条约束。删除时把直接子层的 parentId 提升到被删层的父层（或根），
   * 否则会留下悬空父引用、让整份文档校验失败。
   */
  deleteLayer(
    id: GeoLayerId,
    options?: DeleteLayerOptions,
  ): { deleted: GeoLayerId; moved: GeoObjectId[] } {
    const target = this.#requireLayer(id)
    if (this.#document.layers.length <= 1) {
      throw new GeoStoreError('geo-layer-last', `图层 ${id} 是文档中最后一个图层，不能删除`, {
        layerId: id,
      })
    }
    if (this.#document.currentLayerId === id) {
      throw new GeoStoreError(
        'geo-layer-current',
        `图层 ${id} 是当前图层，不能删除；请先切换到其它图层`,
        { layerId: id },
      )
    }
    const moveTo = options?.moveTo
    if (moveTo !== undefined) {
      if (moveTo === id) {
        throw new GeoStoreError('geo-layer-invalid', `moveTo 不能是被删除的图层 ${id}`, {
          layerId: id,
        })
      }
      this.#requireLayer(moveTo)
    }
    const moved = this.#document.objects
      .filter((object) => object.layerId === id)
      .map((object) => object.id)
    if (moved.length > 0 && moveTo === undefined) {
      throw new GeoStoreError(
        'geo-layer-in-use',
        `图层 ${id} 上还有 ${moved.length} 个对象（${moved.join(', ')}），不能删除；` +
          '请用 moveTo 指定迁移图层，或先移动这些对象',
        { layerId: id, objectIds: moved },
      )
    }
    const movedSet = new Set(moved)
    const parentId = target.parentId
    this.#commit('删除图层', (document) => ({
      ...document,
      layers: document.layers
        .filter((layer) => layer.id !== id)
        .map((layer) => (layer.parentId === id ? withParentId(layer, parentId) : layer)),
      objects:
        moveTo === undefined
          ? document.objects
          : document.objects.map((object) =>
              movedSet.has(object.id) ? withLayerId(object, moveTo) : object,
            ),
    }))
    return { deleted: id, moved }
  }

  /**
   * 批量改图层归属：一次 undo。返回去重后的对象 id（按入参顺序）。
   * 空列表是幂等空操作——不产生“什么都没改”的撤销条目。
   */
  assignLayer(objectIds: readonly GeoObjectId[], layerId: GeoLayerId): GeoObjectId[] {
    this.#requireLayer(layerId)
    const assigned: GeoObjectId[] = []
    const seen = new Set<GeoObjectId>()
    for (const objectId of objectIds) {
      this.#require(objectId)
      if (seen.has(objectId)) continue
      seen.add(objectId)
      assigned.push(objectId)
    }
    if (assigned.length === 0) return []
    const assignedSet = new Set(assigned)
    this.#commit('移动对象到图层', (document) => ({
      ...document,
      objects: document.objects.map((object) =>
        assignedSet.has(object.id) ? withLayerId(object, layerId) : object,
      ),
    }))
    return assigned
  }

  // ─────────────────────────── 对象 ───────────────────────────

  /**
   * 批量创建：所有对象在**一次** `#commit` 里写入，因此只产生一条 undo。
   *
   * 入参按顺序分配 id（各自计数器连续递增，和逐条创建结果一致）；任一对象
   * 不合法（缺引用、几何退化、trimmed/offset 的 source 类型不符…）时整批回滚：
   * `#commit` 在不可变副本上全量校验，失败不触碰 `#document` 与历史栈。
   *
   * 空数组是幂等空操作：不产生“什么都没改”的撤销条目（与 `assignLayer` 同口径）。
   *
   * @param options.layerId 目标图层（缺省 = 当前图层）。M8 的 AI 创建工具用它把
   *   一组点+曲线/曲面落进指定层；整批仍只有一条 undo，不走“先建再 assignLayer”
   *   的两条历史。
   */
  createObjects(
    inputs: readonly GeoObjectCreateInput[],
    options?: { readonly layerId?: GeoLayerId },
  ): GeoObjectId[] {
    if (inputs.length === 0) return []
    if (options?.layerId !== undefined) this.#requireLayer(options.layerId)
    const layerId = options?.layerId ?? this.#document.currentLayerId
    let counters = this.#document.counters
    const definitions: GeoObjectDef[] = []
    const ids: GeoObjectId[] = []
    // 逐条累加一份“试算文档”：同一批里先建的点可以被后面的曲线按 id 引用，
    // 这与旧版“先全量插入、最后统一校验引用”的语义一致。
    let working: ArchDocument = this.#document
    for (const input of inputs) {
      const id = nextGeoObjectId(input.kind, counters)
      const built = buildCreateDefinition(input, id, layerId, working, counters)
      // 旧点数组输入的曲面会附带新建的轮廓曲线：曲线在前、曲面在后。
      definitions.push(...built.extraCurves, built.definition)
      ids.push(id)
      counters = withCounterBumped(counters, input.kind)
      counters = bumpCurveCounter(counters, built.extraCurves.length)
      working = { ...working, objects: [...working.objects, ...built.extraCurves, built.definition] }
    }
    this.#commit('批量创建几何对象', (document) => ({
      ...document,
      objects: [...document.objects, ...definitions],
      counters,
    }))
    return ids
  }

  createPoint(point: Vec3, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('point', this.#document.counters)
    const normalized = mergeStyle(undefined, style)
    const def: GeoPointDef =
      normalized === undefined
        ? { kind: 'point', id, layerId: this.#document.currentLayerId, point: cloneVec(point) }
        : {
            kind: 'point',
            id,
            layerId: this.#document.currentLayerId,
            point: cloneVec(point),
            style: normalized,
          }
    this.#commit('创建点', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'point'),
    }))
    return id
  }

  updatePoint(
    id: GeoObjectId,
    patch: { point?: Vec3; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'point') throw kindMismatch(id, '点')
    this.#commit(UPDATE_LABELS.point, (document) =>
      replaceObject(document, id, pointDefOf(target, patch)),
    )
  }

  createLine(start: GeoPointInput, end: GeoPointInput, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('line', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      { kind: 'line', start, end, ...(style === undefined ? {} : { style }) },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'line'),
    }))
    return id
  }

  updateLine(
    id: GeoObjectId,
    patch: { start?: GeoPointInput; end?: GeoPointInput; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'line') throw kindMismatch(id, '线')
    this.#commit(UPDATE_LABELS.line, (document) =>
      replaceObject(document, id, lineDefOf(target, patch, this.#document)),
    )
  }

  createPolyline(
    points: readonly GeoPointInput[],
    closed = false,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('polyline', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      { kind: 'polyline', points, closed, ...(style === undefined ? {} : { style }) },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建折线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'polyline'),
    }))
    return id
  }

  updatePolyline(
    id: GeoObjectId,
    patch: {
      points?: readonly GeoPointInput[]
      closed?: boolean
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'polyline') throw kindMismatch(id, '折线')
    this.#commit(UPDATE_LABELS.polyline, (document) =>
      replaceObject(document, id, polylineDefOf(target, patch, this.#document)),
    )
  }

  /**
   * 曲面写的统一提交通道：替换定义 + 追加旧点数组转出的曲线 + 删除孤儿折线。
   *
   * 单条 updateX 与批量更新（`updateDefOf` 的曲面分支）都走这里，确保“改曲面”
   * 只有一份提交语义：一条 undo、一次全量校验、曲线与曲面同生共死。
   */
  #commitSurfaceUpdate(target: GeoSurfaceObjectDef, patch: GeoObjectUpdatePatch): void {
    const updated = updateSurfaceOf(target, patch, this.#document)
    const remove = new Set(updated.removedIds)
    this.#commit(UPDATE_LABELS[target.kind], (document) => ({
      ...document,
      objects: [
        ...document.objects
          .filter((object) => !remove.has(object.id))
          .map((object) => (object.id === target.id ? updated.definition : object)),
        ...updated.extraCurves,
      ],
      counters: bumpCurveCounter(document.counters, updated.extraCurves.length),
    }))
  }

  createPlanarSurface(boundaries: PlanarSurfaceInput, style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('planar-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolvePlanarSurfaceInput(
      this.#document,
      boundaries,
      layerId,
      this.#document.counters,
      'planar-surface.boundaries',
    )
    const def = withStyle<GeoPlanarSurfaceDef>(
      { kind: 'planar-surface', id, layerId, boundaries: resolved.ids },
      mergeStyle(undefined, style),
    )
    this.#commit('创建面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'planar-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updatePlanarSurface(
    id: GeoObjectId,
    patch: {
      boundaries?: readonly SurfaceCurveInput[]
      origin?: GeoObjectId
      u?: GeoObjectId
      v?: GeoObjectId
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'planar-surface') throw kindMismatch(id, '平面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.boundaries === undefined ? {} : { boundaries: patch.boundaries }),
      ...(patch.origin === undefined ? {} : { origin: patch.origin }),
      ...(patch.u === undefined ? {} : { u: patch.u }),
      ...(patch.v === undefined ? {} : { v: patch.v }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  // ─────────────────────── 生成曲面（P172） ───────────────────────
  //
  // 曲面共用 `counters.surface` 与 `sf-` 前缀。v4 起轮廓/截面/边界/路径都是
  // **曲线引用**；旧客户端的点 id 数组入参会在同一提交里追加折线曲线（一条 undo）。

  createExtrudeSurface(
    profile: SurfaceCurveInput,
    vector: Vec3,
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('extrude-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolveSurfaceCurveInput(
      this.#document,
      profile,
      true,
      layerId,
      this.#document.counters,
      0,
      'extrude-surface.profile',
    )
    const base: GeoExtrudeSurfaceDef = {
      kind: 'extrude-surface',
      id,
      layerId,
      profile: firstCurveId(resolved),
      vector: cloneVec(vector),
    }
    const def =
      options === undefined
        ? withStyle<GeoExtrudeSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoExtrudeSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建拉伸曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'extrude-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updateExtrudeSurface(
    id: GeoObjectId,
    patch: {
      profile?: SurfaceCurveInput
      vector?: Vec3
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'extrude-surface') throw kindMismatch(id, '拉伸曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.profile === undefined ? {} : { profile: patch.profile }),
      ...(patch.vector === undefined ? {} : { vector: patch.vector }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  createRevolveSurface(
    profile: SurfaceCurveInput,
    axisOrigin: Vec3,
    axisDirection: Vec3,
    angle: number,
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('revolve-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolveSurfaceCurveInput(
      this.#document,
      profile,
      true,
      layerId,
      this.#document.counters,
      0,
      'revolve-surface.profile',
    )
    const base: GeoRevolveSurfaceDef = {
      kind: 'revolve-surface',
      id,
      layerId,
      profile: firstCurveId(resolved),
      axisOrigin: cloneVec(axisOrigin),
      axisDirection: cloneVec(axisDirection),
      angle,
    }
    const def =
      options === undefined
        ? withStyle<GeoRevolveSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoRevolveSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建旋转曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'revolve-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updateRevolveSurface(
    id: GeoObjectId,
    patch: {
      profile?: SurfaceCurveInput
      axisOrigin?: Vec3
      axisDirection?: Vec3
      angle?: number
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'revolve-surface') throw kindMismatch(id, '旋转曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.profile === undefined ? {} : { profile: patch.profile }),
      ...(patch.axisOrigin === undefined ? {} : { axisOrigin: patch.axisOrigin }),
      ...(patch.axisDirection === undefined ? {} : { axisDirection: patch.axisDirection }),
      ...(patch.angle === undefined ? {} : { angle: patch.angle }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  createLoftSurface(
    sections: readonly SurfaceCurveInput[],
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('loft-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolveSurfaceCurveInputList(
      this.#document,
      sections,
      true,
      layerId,
      this.#document.counters,
      'loft-surface.sections',
    )
    const base: GeoLoftSurfaceDef = { kind: 'loft-surface', id, layerId, sections: resolved.ids }
    const def =
      options === undefined
        ? withStyle<GeoLoftSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoLoftSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建放样曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'loft-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updateLoftSurface(
    id: GeoObjectId,
    patch: {
      sections?: readonly SurfaceCurveInput[]
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'loft-surface') throw kindMismatch(id, '放样曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.sections === undefined ? {} : { sections: patch.sections }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  createSweepSurface(
    profile: SurfaceCurveInput,
    rail: SurfaceCurveInput,
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('sweep-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const profileResolved = resolveSurfaceCurveInput(
      this.#document,
      profile,
      true,
      layerId,
      this.#document.counters,
      0,
      'sweep-surface.profile',
    )
    const railResolved = resolveSurfaceCurveInput(
      this.#document,
      rail,
      false,
      layerId,
      this.#document.counters,
      profileResolved.curves.length,
      'sweep-surface.rail',
    )
    const base: GeoSweepSurfaceDef = {
      kind: 'sweep-surface',
      id,
      layerId,
      rail: firstCurveId(railResolved),
      profile: firstCurveId(profileResolved),
    }
    const def =
      options === undefined
        ? withStyle<GeoSweepSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoSweepSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    const curves = [...profileResolved.curves, ...railResolved.curves]
    this.#commit('创建扫掠曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'sweep-surface'),
        curves.length,
      ),
    }))
    return id
  }

  updateSweepSurface(
    id: GeoObjectId,
    patch: {
      profile?: SurfaceCurveInput
      rail?: SurfaceCurveInput
      /** 旧字段名：与 rail 同义。 */
      path?: SurfaceCurveInput
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'sweep-surface') throw kindMismatch(id, '扫掠曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.profile === undefined ? {} : { profile: patch.profile }),
      ...(patch.rail === undefined ? {} : { rail: patch.rail }),
      ...(patch.path === undefined ? {} : { path: patch.path }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  createPatchSurface(
    boundaries: readonly SurfaceCurveInput[],
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('patch-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolveSurfaceCurveInputList(
      this.#document,
      boundaries,
      false,
      layerId,
      this.#document.counters,
      'patch-surface.boundaries',
    )
    const base: GeoPatchSurfaceDef = {
      kind: 'patch-surface',
      id,
      layerId,
      boundaries: resolved.ids,
    }
    const def =
      options === undefined
        ? withStyle<GeoPatchSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoPatchSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建 patch 曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'patch-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updatePatchSurface(
    id: GeoObjectId,
    patch: {
      boundaries?: readonly SurfaceCurveInput[]
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'patch-surface') throw kindMismatch(id, 'patch 曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.boundaries === undefined ? {} : { boundaries: patch.boundaries }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  // ─────────────────── 修剪 / 缝合历史（P233/v4） ───────────────────

  createTrimmedSurface(
    source: GeoObjectId,
    cutters: readonly SurfaceCurveInput[],
    keep: GeoTrimKeep,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('trimmed-surface', this.#document.counters)
    const layerId = this.#document.currentLayerId
    const resolved = resolveSurfaceCurveInputList(
      this.#document,
      cutters,
      true,
      layerId,
      this.#document.counters,
      'trimmed-surface.cutters',
    )
    const def = withStyle<GeoTrimmedSurfaceDef>(
      { kind: 'trimmed-surface', id, layerId, source, cutters: resolved.ids, keep },
      mergeStyle(undefined, style),
    )
    this.#commit('创建修剪曲面', (document) => ({
      ...document,
      objects: [...document.objects, ...resolved.curves, def],
      counters: bumpCurveCounter(
        withCounterBumped(document.counters, 'trimmed-surface'),
        resolved.curves.length,
      ),
    }))
    return id
  }

  updateTrimmedSurface(
    id: GeoObjectId,
    patch: {
      cutters?: readonly SurfaceCurveInput[]
      keep?: GeoTrimKeep
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'trimmed-surface') throw kindMismatch(id, '修剪曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.cutters === undefined ? {} : { cutters: patch.cutters }),
      ...(patch.keep === undefined ? {} : { keep: patch.keep }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  createJoinedSurface(sources: readonly GeoObjectId[], style?: GeoStyle): GeoObjectId {
    const id = nextGeoObjectId('joined-surface', this.#document.counters)
    const def = withStyle<GeoJoinedSurfaceDef>(
      {
        kind: 'joined-surface',
        id,
        layerId: this.#document.currentLayerId,
        sources: cloneRefs(sources),
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建缝合曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'joined-surface'),
    }))
    return id
  }

  updateJoinedSurface(
    id: GeoObjectId,
    patch: {
      sources?: readonly GeoObjectId[]
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'joined-surface') throw kindMismatch(id, '缝合曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.sources === undefined ? {} : { sources: patch.sources }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  /** 偏移曲面（S4）：源曲面 + 非零距离，一条 undo；失败由校验器拒绝、零写入。 */
  createOffsetSurface(
    source: GeoObjectId,
    distance: number,
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('offset-surface', this.#document.counters)
    const base: GeoOffsetSurfaceDef = {
      kind: 'offset-surface',
      id,
      layerId: this.#document.currentLayerId,
      source,
      distance,
    }
    const def =
      options === undefined
        ? withStyle<GeoOffsetSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoOffsetSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建偏移曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'offset-surface'),
    }))
    return id
  }

  updateOffsetSurface(
    id: GeoObjectId,
    patch: {
      distance?: number
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'offset-surface') throw kindMismatch(id, '偏移曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.distance === undefined ? {} : { distance: patch.distance }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  /** 壳曲面（S4）：面/壳 + 正壁厚，一条 undo。 */
  createShellSurface(
    source: GeoObjectId,
    thickness: number,
    style?: GeoStyle,
    options?: GeoSurfaceOptions,
  ): GeoObjectId {
    const id = nextGeoObjectId('shell-surface', this.#document.counters)
    const base: GeoShellSurfaceDef = {
      kind: 'shell-surface',
      id,
      layerId: this.#document.currentLayerId,
      source,
      thickness,
    }
    const def =
      options === undefined
        ? withStyle<GeoShellSurfaceDef>(base, mergeStyle(undefined, style))
        : withStyle<GeoShellSurfaceDef>(
            { ...base, options: cloneOptions(options) },
            mergeStyle(undefined, style),
          )
    this.#commit('创建壳曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'shell-surface'),
    }))
    return id
  }

  updateShellSurface(
    id: GeoObjectId,
    patch: {
      thickness?: number
      options?: GeoSurfaceOptions
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'shell-surface') throw kindMismatch(id, '壳曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.thickness === undefined ? {} : { thickness: patch.thickness }),
      ...(patch.options === undefined ? {} : { options: patch.options }),
      ...(patch.style === undefined ? {} : { style: patch.style }),
    })
  }

  /**
   * 多重曲面（P259）：把内核 capture 的多面 B-rep 快照写成**可保存**的文档对象。
   *
   * 输入已经是校验过形状的 BRep/拓扑/网格；这里只负责编码网格、分配 `sf-N` 与
   * 一条 undo。几何有效性（`valid`）由调用方从内核带回，文档层不重算。
   */
  createPolySurface(input: {
    sources?: readonly GeoObjectId[]
    brepBase64: string
    topology: GeoPolySurfaceTopology
    mesh: GeoMeshInput
    area: number
    bounds: { readonly min: Vec3; readonly max: Vec3 }
    valid: boolean
    /** 面级编辑溯源（P266，可选）：只记录，不进引用/删除保护。 */
    editHistory?: readonly GeoPolySurfaceEditStep[]
    style?: GeoStyle
  }): GeoObjectId {
    const id = nextGeoObjectId('polysurface', this.#document.counters)
    const encoded = encodeMesh(input.mesh.positions, input.mesh.indices, input.mesh.normals)
    const mesh: GeoPolySurfaceMesh =
      encoded.normalsBase64 === undefined
        ? {
            positionsBase64: encoded.positionsBase64,
            indicesBase64: encoded.indicesBase64,
            triangleCount: encoded.triangleCount,
            vertexCount: encoded.vertexCount,
          }
        : {
            positionsBase64: encoded.positionsBase64,
            indicesBase64: encoded.indicesBase64,
            normalsBase64: encoded.normalsBase64,
            triangleCount: encoded.triangleCount,
            vertexCount: encoded.vertexCount,
          }
    const def = withStyle<GeoPolySurfaceDef>(
      {
        kind: 'polysurface',
        id,
        layerId: this.#document.currentLayerId,
        sources: cloneRefs(input.sources ?? []),
        brepBase64: input.brepBase64,
        topology: clonePolySurfaceTopology(input.topology),
        mesh,
        area: input.area,
        bounds: { min: cloneVec(input.bounds.min), max: cloneVec(input.bounds.max) },
        valid: input.valid,
        ...(input.editHistory === undefined
          ? {}
          : { editHistory: clonePolySurfaceEditHistory(input.editHistory) }),
      },
      mergeStyle(undefined, input.style),
    )
    this.#commit('创建多重曲面', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'polysurface'),
    }))
    return id
  }

  updatePolySurface(
    id: GeoObjectId,
    patch: { style?: Partial<GeoStyle>; faceColors?: Readonly<Record<string, string>> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'polysurface') throw kindMismatch(id, '多重曲面')
    this.#commitSurfaceUpdate(target, {
      ...(patch.style === undefined ? {} : { style: patch.style }),
      ...(patch.faceColors === undefined ? {} : { faceColors: patch.faceColors }),
    })
  }

  /**
   * 面级编辑后**重建**多重曲面的几何（P266）：用内核重新捕获的快照替换
   * `brepBase64` / `topology` / `mesh` / `area` / `bounds` / `valid`，一条 undo。
   *
   * 为什么是独立方法而不是让 `updatePolySurface` 收几何：P1/P2 的 patch 只允许
   * 样式与逐面颜色（几何字段一律 400），"改几何必须重新 capture"是刻意的约束；
   * 重建正是那条 capture 路径的文档入口，必须自己携带**完整的**快照（不合并、
   * 不猜测缺字段），并保留样式、逐面颜色与溯源历史。
   *
   * 逐面颜色按**新面数**裁剪：重建后面数可以变（例如 B-Rep 被内核重写），保留
   * 越界面号会让文档立刻变成非法文档；裁剪规则是"面号仍存在就保留原色"。
   * `sources` 与 `editHistory` 不动——重建不改派生关系，只刷新几何。
   */
  recapturePolySurface(
    id: GeoObjectId,
    snapshot: {
      brepBase64: string
      topology: GeoPolySurfaceTopology
      mesh: GeoMeshInput
      area: number
      bounds: { readonly min: Vec3; readonly max: Vec3 }
      valid: boolean
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'polysurface') throw kindMismatch(id, '多重曲面')
    const encoded = encodeMesh(snapshot.mesh.positions, snapshot.mesh.indices, snapshot.mesh.normals)
    const mesh: GeoPolySurfaceMesh =
      encoded.normalsBase64 === undefined
        ? {
            positionsBase64: encoded.positionsBase64,
            indicesBase64: encoded.indicesBase64,
            triangleCount: encoded.triangleCount,
            vertexCount: encoded.vertexCount,
          }
        : {
            positionsBase64: encoded.positionsBase64,
            indicesBase64: encoded.indicesBase64,
            normalsBase64: encoded.normalsBase64,
            triangleCount: encoded.triangleCount,
            vertexCount: encoded.vertexCount,
          }
    const faceCount = snapshot.topology.faces.length
    const faceColors =
      target.faceColors === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(target.faceColors).filter(([key]) => {
              const faceIndex = /^\d+$/.test(key) ? Number.parseInt(key, 10) : -1
              return faceIndex >= 0 && faceIndex < faceCount
            }),
          )
    const def: GeoPolySurfaceDef = {
      kind: 'polysurface',
      id: target.id,
      layerId: target.layerId,
      sources: cloneRefs(target.sources),
      brepBase64: snapshot.brepBase64,
      topology: clonePolySurfaceTopology(snapshot.topology),
      mesh,
      area: snapshot.area,
      bounds: { min: cloneVec(snapshot.bounds.min), max: cloneVec(snapshot.bounds.max) },
      valid: snapshot.valid,
      ...(target.editHistory === undefined
        ? {}
        : { editHistory: clonePolySurfaceEditHistory(target.editHistory) }),
      ...(faceColors === undefined ? {} : { faceColors: cloneFaceColors(faceColors) }),
    }
    this.#commit('重建多重曲面', (document) =>
      replaceObject(document, id, withStyle(def, mergeStyle(undefined, target.style))),
    )
  }

  createCircle(
    center: GeoPointInput,
    normal: Vec3,
    radius: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('circle', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      { kind: 'circle', center, normal, radius, ...(style === undefined ? {} : { style }) },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建圆', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'circle'),
    }))
    return id
  }

  updateCircle(
    id: GeoObjectId,
    patch: {
      center?: GeoPointInput
      normal?: Vec3
      radius?: number
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'circle') throw kindMismatch(id, '圆')
    this.#commit(UPDATE_LABELS.circle, (document) =>
      replaceObject(document, id, circleDefOf(target, patch, this.#document)),
    )
  }

  createArc(
    start: GeoPointInput,
    through: GeoPointInput,
    end: GeoPointInput,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('arc', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      { kind: 'arc', start, through, end, ...(style === undefined ? {} : { style }) },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建弧', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'arc'),
    }))
    return id
  }

  updateArc(
    id: GeoObjectId,
    patch: {
      start?: GeoPointInput
      through?: GeoPointInput
      end?: GeoPointInput
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'arc') throw kindMismatch(id, '弧')
    this.#commit(UPDATE_LABELS.arc, (document) =>
      replaceObject(document, id, arcDefOf(target, patch, this.#document)),
    )
  }

  createEllipse(
    center: GeoPointInput,
    normal: Vec3,
    majorRadius: number,
    minorRadius: number,
    rotation = 0,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('ellipse', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      {
        kind: 'ellipse',
        center,
        normal,
        majorRadius,
        minorRadius,
        rotation,
        ...(style === undefined ? {} : { style }),
      },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建椭圆', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'ellipse'),
    }))
    return id
  }

  updateEllipse(
    id: GeoObjectId,
    patch: {
      center?: GeoPointInput
      normal?: Vec3
      majorRadius?: number
      minorRadius?: number
      rotation?: number
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'ellipse') throw kindMismatch(id, '椭圆')
    this.#commit(UPDATE_LABELS.ellipse, (document) =>
      replaceObject(document, id, ellipseDefOf(target, patch, this.#document)),
    )
  }

  createSpline(
    fitPoints: readonly GeoPointInput[],
    closed = false,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('spline', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      { kind: 'spline', fitPoints, closed, ...(style === undefined ? {} : { style }) },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建样条', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'spline'),
    }))
    return id
  }

  updateSpline(
    id: GeoObjectId,
    patch: {
      fitPoints?: readonly GeoPointInput[]
      closed?: boolean
      style?: Partial<GeoStyle>
    },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'spline') throw kindMismatch(id, '样条')
    this.#commit(UPDATE_LABELS.spline, (document) =>
      replaceObject(document, id, splineDefOf(target, patch, this.#document)),
    )
  }

  // ─────────────────── 文档曲线编辑（P173） ───────────────────
  //
  // 修剪/偏移曲线把内核结果落成可保存的文档对象：source 是另一条曲线，
  // 语义（start/end 归一化参数、distance 正=外扩）与 M2b 内核完全一致。
  // `update` 有意**不接受 source**：引用关系只在创建时确定，从结构上排除成环；
  // 与内核一样，一次公开写 = 一条 undo，校验失败零写入。

  createTrimmedCurve(
    source: GeoObjectId,
    start: number,
    end: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('trimmed-curve', this.#document.counters)
    const def = withStyle<GeoTrimmedCurveDef>(
      {
        kind: 'trimmed-curve',
        id,
        layerId: this.#document.currentLayerId,
        source,
        start,
        end,
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建修剪曲线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'trimmed-curve'),
    }))
    return id
  }

  /**
   * 更新修剪参数/样式。`source` 不在 patch 里：改来源等于换一条曲线，而且可能
   * 成环；要换来源请删掉重建（引用保护会让调用方先处理下游）。
   */
  updateTrimmedCurve(
    id: GeoObjectId,
    patch: { start?: number; end?: number; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'trimmed-curve') throw kindMismatch(id, '修剪曲线')
    this.#commit(UPDATE_LABELS['trimmed-curve'], (document) =>
      replaceObject(document, id, trimmedCurveDefOf(target, patch)),
    )
  }

  createOffsetCurve(
    source: GeoObjectId,
    distance: number,
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('offset-curve', this.#document.counters)
    const def = withStyle<GeoOffsetCurveDef>(
      {
        kind: 'offset-curve',
        id,
        layerId: this.#document.currentLayerId,
        source,
        distance,
      },
      mergeStyle(undefined, style),
    )
    this.#commit('创建偏移曲线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'offset-curve'),
    }))
    return id
  }

  /** 更新偏移距离/样式；`distance` 必须有限且非零（0 就是源曲线）。 */
  updateOffsetCurve(
    id: GeoObjectId,
    patch: { distance?: number; style?: Partial<GeoStyle> },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'offset-curve') throw kindMismatch(id, '偏移曲线')
    this.#commit(UPDATE_LABELS['offset-curve'], (document) =>
      replaceObject(document, id, offsetCurveDefOf(target, patch)),
    )
  }

  // ─────────────────────── 真 NURBS 曲线（P206/阶段 B） ───────────────────────
  //
  // 与内核 `Geom_BSplineCurve_1` 同一份字段口径：degree / 极点引用 / 权 / 节点 /
  // 重数 / periodic。文档保存**点引用**，所以移动极点、删除保护、撤销快照都与
  // 其它引用型对象共用一条路径；一次公开写 = 一条 undo，校验失败零写入。

  /** 新建 NURBS 曲线；id 是 `cv-N`，共用 `counters.curve`。 */
  createNurbsCurve(input: CreateNurbsCurveInput): GeoObjectId {
    const id = nextGeoObjectId('nurbs-curve', this.#document.counters)
    const def = buildCreateDefinitionSingle(
      {
        kind: 'nurbs-curve',
        degree: input.degree,
        controlPoints: input.controlPoints,
        ...(input.weights === undefined ? {} : { weights: input.weights }),
        knots: input.knots,
        multiplicities: input.multiplicities,
        periodic: input.periodic,
        ...(input.style === undefined ? {} : { style: input.style }),
      },
      id,
      this.#document.currentLayerId,
      this.#document,
    )
    this.#commit('创建 NURBS 曲线', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'nurbs-curve'),
    }))
    return id
  }

  /** 更新 NURBS 曲线字段;补丁语义见 {@link UpdateNurbsCurvePatch}。 */
  updateNurbsCurve(id: GeoObjectId, patch: UpdateNurbsCurvePatch): void {
    const target = this.#require(id)
    if (target.kind !== 'nurbs-curve') throw kindMismatch(id, 'NURBS 曲线')
    this.#commit(UPDATE_LABELS['nurbs-curve'], (document) =>
      replaceObject(document, id, nurbsCurveDefOf(target, patch, this.#document)),
    )
  }

  // ───────────────────── 文档级 NURBS 曲面（P293） ─────────────────────
  //
  // 与 nurbs-curve 同一份取舍：控制网自包含，一次公开写 = 一条 undo，校验失败
  // 零写入。区别是显示/编辑走 native sidecar（wasm 没有控制网能力），但**文档
  // 语义不依赖内核**：没有 sidecar 也能保存/重开/撤销这份控制网。

  /** 新建 NURBS 曲面；id 是 `sf-N`，共用 `counters.surface`。 */
  createNurbsSurface(input: CreateNurbsSurfaceInput): GeoObjectId {
    const id = nextGeoObjectId('nurbs-surface', this.#document.counters)
    const built = buildCreateDefinition(
      {
        kind: 'nurbs-surface',
        degreeU: input.degreeU,
        degreeV: input.degreeV,
        poles: input.poles,
        ...(input.weights === undefined ? {} : { weights: input.weights }),
        knotsU: input.knotsU,
        multiplicitiesU: input.multiplicitiesU,
        knotsV: input.knotsV,
        multiplicitiesV: input.multiplicitiesV,
        closedU: input.closedU,
        closedV: input.closedV,
        ...(input.style === undefined ? {} : { style: input.style }),
      },
      id,
      this.#document.currentLayerId,
      this.#document,
      this.#document.counters,
    )
    this.#commit('创建 NURBS 曲面', (document) => ({
      ...document,
      objects: [...document.objects, built.definition],
      counters: withCounterBumped(document.counters, 'nurbs-surface'),
    }))
    return id
  }

  /** 更新 NURBS 曲面字段；补丁语义见 {@link UpdateNurbsSurfacePatch}。 */
  updateNurbsSurface(id: GeoObjectId, patch: UpdateNurbsSurfacePatch): void {
    const target = this.#require(id)
    if (target.kind !== 'nurbs-surface') throw kindMismatch(id, 'NURBS 曲面')
    this.#commit(UPDATE_LABELS['nurbs-surface'], (document) =>
      replaceObject(document, id, nurbsSurfaceDefOf(target, patch)),
    )
  }

  // ─────────────────────── 三角网格（P176/M5b） ───────────────────────
  //
  // 文档里的网格是 base64 字节；这里收 TypedArray、写闸门前统一用 `encodeMesh`
  // 重新编码，因此 `triangleCount` / `vertexCount` 永远由实际数组长度推出，
  // 调用方伪造的计数不可能落进文档。一次公开写 = 一条 undo，校验失败零写入。

  /**
   * 新建网格；id 是 `ms-N`，共用 `counters.mesh`。
   *
   * `quad`（P288）是可选的“四边拓扑元数据”：复制/变换一个四边重网格结果时
   * 几何不变、顶点顺序不变，拓扑可以原样带过去；不传就不写这个字段。
   */
  createMesh(
    input: GeoMeshInput,
    style?: GeoStyle,
    quad?: GeoMeshQuadInput,
  ): GeoObjectId {
    const id = nextGeoObjectId('mesh', this.#document.counters)
    const encoded = encodeMesh(input.positions, input.indices, input.normals)
    const base: GeoMeshDef = {
      kind: 'mesh',
      id,
      layerId: this.#document.currentLayerId,
      ...encoded,
    }
    if (quad !== undefined) {
      base.quad = encodeMeshQuad(quad.faceOffsets, quad.faceVertices)
    }
    const def = withStyle<GeoMeshDef>(base, mergeStyle(undefined, style))
    this.#commit('创建网格', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, 'mesh'),
    }))
    return id
  }

  /**
   * 更新网格几何/样式：先解码现有 base64，再合并补丁、重新编码、全量校验。
   *
   * 语义见 {@link UpdateMeshPatch}；只改 style 时也应走这里，保证“一次公开写
   * = 一条 undo”的口径与其它对象一致。
   */
  updateMesh(id: GeoObjectId, patch: UpdateMeshPatch): void {
    const target = this.#require(id)
    if (target.kind !== 'mesh') throw kindMismatch(id, '网格')
    this.#commit(UPDATE_LABELS.mesh, (document) =>
      replaceObject(document, id, meshDefOf(target, patch)),
    )
  }

  /**
   * 新建注释对象（P216）：按 `kind` 组装尺寸/文字/引线/标高，id 是 `an-N`，
   * 共用 `counters.annotation`，进入当前图层。
   *
   * 一次调用 = 一条 undo；引用缺失/退化等几何问题由 `#commit` 的全量校验报错，
   * 失败零写入（与其它 create* 同口径）。
   */
  createAnnotation(input: CreateAnnotationInput): GeoObjectId {
    const id = nextGeoObjectId(input.kind, this.#document.counters)
    const def = buildCreateDefinitionSingle(input, id, this.#document.currentLayerId, this.#document)
    this.#commit('创建标注', (document) => ({
      ...document,
      objects: [...document.objects, def],
      counters: withCounterBumped(document.counters, input.kind),
    }))
    return id
  }

  /**
   * 更新注释参数/样式（字段白名单见 {@link UpdateAnnotationPatch}）。
   *
   * 只接受注释对象：对点/曲线调用会得到 `geo-not-found`（不是标注），避免
   * `updateAnnotation` 变成可以绕过 kind 校验的万能入口。没有可更新字段时
   * 报 `geo-invalid-patch`，不会产生“什么都没改”的撤销条目。
   */
  updateAnnotation(id: GeoObjectId, patch: UpdateAnnotationPatch): void {
    const target = this.#require(id)
    if (!isAnnotationKind(target.kind)) throw kindMismatch(id, '标注对象')
    if (!hasApplicableField(target.kind, patch)) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        `标注对象 ${id}（${target.kind}）的补丁没有任何可更新字段`,
      )
    }
    const updated = updateDefOf(target, patch, this.#document)
    const remove = new Set(updated.removedIds)
    this.#commit(UPDATE_LABELS[target.kind], (document) => ({
      ...document,
      objects: [
        ...document.objects
          .filter((object) => !remove.has(object.id))
          .map((object) => (object.id === id ? updated.definition : object)),
        ...updated.extraCurves,
      ],
      counters: bumpCurveCounter(document.counters, updated.extraCurves.length),
    }))
  }

  // ─────────────────────────── 块定义 / 块实例（P237/B1） ───────────────────────────

  /**
   * 创建块定义：`objectIds` 是现有文档对象，store 取依赖闭包复制成局部几何。
   *
   * 定义占用 `counters.block`（`blk-N`），与实例共用同一个计数器；创建后原对象
   * **保留在模型空间**（“创建块”不等于“替换成实例”，替换是 UI 的另一条命令，
   * 需要用户确认是否删除原对象）。名字重复/objects 空/依赖缺失在 `#commit`
   * 的全量校验里报出，零写入。
   */
  createBlockDefinition(
    name: string,
    objectIds: readonly GeoObjectId[],
    style?: GeoStyle,
  ): GeoObjectId {
    const id = nextGeoObjectId('block-definition', this.#document.counters)
    const styleValue = mergeStyle(undefined, style)
    const definition: GeoBlockDefinitionDef = {
      kind: 'block-definition',
      id,
      layerId: this.#document.currentLayerId,
      name,
      objects: collectBlockDefinitionObjects(this.#document, objectIds),
    }
    this.#commit('创建块定义', (document) => ({
      ...document,
      objects: [...document.objects, withStyle(definition, styleValue)],
      counters: withCounterBumped(document.counters, 'block-definition'),
    }))
    return id
  }

  /**
   * 编辑块定义内部几何（P251/B3）：用一份**完整局部几何**整体替换定义内容，
   * 可同时改名；一次调用 = 一条 undo，失败零写入。
   *
   * 与 {@link updateBlockDefinition} 的区别：后者的 `objects` 是**模型空间对象
   * id**（创建块时复制依赖闭包）；块编辑器里编辑的是定义自己的局部对象，它们
   * 不在文档里、没有可引用的 id，只能整份交回。两者都走 `#commit` 的全量校验，
   * 所以“空 objects / 内嵌定义 / 引用越出定义 / 嵌套成环”仍会被写闸门拒绝。
   */
  editBlockDefinition(
    id: GeoObjectId,
    input: { name?: string; objects?: readonly GeoObjectDef[] },
  ): void {
    const target = this.#require(id)
    if (target.kind !== 'block-definition') throw kindMismatch(id, '块定义')
    if (input.name === undefined && input.objects === undefined) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        `块定义 ${id} 的编辑没有任何改动字段（name / objects）`,
      )
    }
    const name = input.name ?? target.name
    const objects =
      input.objects === undefined
        ? target.objects.map(cloneGeoObject)
        : input.objects.map(cloneGeoObject)
    const edited = withStyle<GeoBlockDefinitionDef>(
      { kind: 'block-definition', id, layerId: target.layerId, name, objects },
      target.style,
    )
    this.#commit('编辑块定义', (document) => replaceObject(document, id, edited))
  }

  /** 更新块定义：块名 / 重取内嵌几何 / 样式；`objects` 与创建同口径（现有对象 id）。 */
  updateBlockDefinition(id: GeoObjectId, patch: UpdateBlockDefinitionPatch): void {
    const target = this.#require(id)
    if (target.kind !== 'block-definition') throw kindMismatch(id, '块定义')
    if (!hasApplicableField(target.kind, patch)) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        `块定义 ${id} 的补丁没有任何可更新字段（name / objects / style）`,
      )
    }
    this.updateObjects([{ id, patch }], UPDATE_LABELS['block-definition'])
  }

  /**
   * 创建块实例：引用一份块定义，按 `insert/rotation/scale` 放到模型空间。
   *
   * 先查定义（不存在/不是定义 → `geo-not-found` 404），再交给 `#commit` 做形状
   * 与缩放校验；实例占用 `counters.block`（`bin-N`），删除不回收编号。
   */
  createBlockInstance(
    definitionId: GeoObjectId,
    insert: Vec3,
    options?: { rotation?: number; scale?: Vec3; style?: GeoStyle },
  ): GeoObjectId {
    const definition = this.#requireBlockDefinition(definitionId)
    const id = nextGeoObjectId('block-instance', this.#document.counters)
    const base: GeoBlockInstanceDef = {
      kind: 'block-instance',
      id,
      layerId: this.#document.currentLayerId,
      definitionId: definition.id,
      insert: cloneVec(insert),
    }
    if (options?.rotation !== undefined) base.rotation = options.rotation
    if (options?.scale !== undefined) base.scale = cloneVec(options.scale)
    const definitionWithStyle = withStyle(base, mergeStyle(undefined, options?.style))
    this.#commit('创建块实例', (document) => ({
      ...document,
      objects: [...document.objects, definitionWithStyle],
      counters: withCounterBumped(document.counters, 'block-instance'),
    }))
    return id
  }

  /** 更新块实例：换定义 / 移动插入点 / 旋转 / 缩放 / 样式。 */
  updateBlockInstance(id: GeoObjectId, patch: UpdateBlockInstancePatch): void {
    const target = this.#require(id)
    if (target.kind !== 'block-instance') throw kindMismatch(id, '块实例')
    if (!hasApplicableField(target.kind, patch)) {
      throw new GeoStoreError(
        'geo-invalid-patch',
        `块实例 ${id} 的补丁没有任何可更新字段（definitionId / insert / rotation / scale / style）`,
      )
    }
    this.updateObjects([{ id, patch }], UPDATE_LABELS['block-instance'])
  }

  /**
   * 炸开块实例（P237/B1）：把定义几何变换到模型空间，替换实例为普通对象。
   *
   * 语义（一次 `#commit` = 一条 undo）：
   *  - 嵌套块**递归展平**，结果里不再有 block-instance/block-definition；
   *  - 新对象进入**实例所在图层**（炸开后显示与炸开前一致），保留定义内样式；
   *  - 新对象按各自 kind 计数器分配 id；实例本身删除但 `counters.block` 不回退；
   *  - 非等比缩放/缺定义/嵌套成环时抛 `geo-block-explode-failed`（HTTP 422），
   *    文档与历史零写入。
   */
  explodeBlockInstance(id: GeoObjectId): BlockExplodeResult {
    const target = this.#require(id)
    if (target.kind !== 'block-instance') throw kindMismatch(id, '块实例')
    const expansion: BlockExpansion = expandBlockInstance(this.#document, target)
    if (!expansion.ok) {
      throw new GeoStoreError('geo-block-explode-failed', expansion.message)
    }
    let counters = this.#document.counters
    const idMap = new Map<GeoObjectId, GeoObjectId>()
    for (const expanded of expansion.objects) {
      const newId = nextGeoObjectId(expanded.object.kind, counters)
      counters = withCounterBumped(counters, expanded.object.kind)
      idMap.set(expanded.object.id, newId)
    }
    const created = [...idMap.values()]
    const objects = expansion.objects.map((expanded) => {
      const newId = idMap.get(expanded.object.id)
      if (newId === undefined) {
        // 展开器为每个叶子分配了占位 id；缺一个说明内部契约被破坏，宁可 422 也不写坏文档。
        throw new GeoStoreError(
          'geo-block-explode-failed',
          `炸开结果里的对象 ${expanded.sourceId} 没有分配文档 id`,
        )
      }
      return withLayerId(
        withObjectId(withRemappedObjectRefs(expanded.object, idMap), newId),
        target.layerId,
      )
    })
    this.#commit('炸开块实例', (document) => ({
      ...document,
      objects: [
        ...document.objects.filter((object) => object.id !== target.id),
        ...objects,
      ],
      counters,
    }))
    return { created, deleted: target.id, warnings: [...expansion.warnings] }
  }

  /**
   * 批量更新（M7）：所有补丁在**一次** `#commit` 里写入，因此一次变换 =
   * 一条 undo（与批量创建同一口径）。
   *
   * - 先在当前文档上把每条补丁建成完整定义（不写），再一次性替换；补丁之间
   *   互不影响，同一个引用点被多条补丁同时改动也只落一次；
   * - 任一 id 不存在、补丁与对象 kind 不符、补丁没有任何该 kind 的字段时整批
   *   拒绝（`geo-not-found` / `geo-invalid-patch`），文档与历史零写入；
   * - 空数组直接返回空：不产生“什么都没改”的撤销条目（与 `createObjects`、
   *   `assignLayer` 同口径）；
   * - 全量校验仍由 `#commit` 执行：移动点导致引用它的曲线退化时整批回滚，
   *   不会留下“点移了、线还是旧的”半批状态。
   *
   * @param updates 每条 `{id, patch}`，patch 字段见 {@link GeoObjectUpdatePatch}
   * @param label 撤销标签（默认“批量更新几何对象”；单条更新传“更新<类型>”）
   * @returns 实际写入的对象 id（按入参顺序）
   */
  updateObjects(updates: readonly GeoObjectUpdate[], label = '批量更新几何对象'): GeoObjectId[] {
    if (updates.length === 0) return []
    const seen = new Set<GeoObjectId>()
    const replacements: UpdatedObject[] = []
    const ids: GeoObjectId[] = []
    for (const update of updates) {
      if (seen.has(update.id)) {
        throw new GeoStoreError(
          'geo-invalid-patch',
          `批量更新里对象 ${update.id} 出现了多次；同一对象请合并成一条补丁`,
        )
      }
      seen.add(update.id)
      const target = this.#require(update.id)
      if (!hasApplicableField(target.kind, update.patch)) {
        throw new GeoStoreError(
          'geo-invalid-patch',
          `对象 ${update.id}（${target.kind}）的补丁没有任何可更新字段`,
        )
      }
      replacements.push(updateDefOf(target, update.patch, this.#document))
      ids.push(update.id)
    }
    const replacementMap = new Map(
      replacements.map((replacement) => [replacement.definition.id, replacement.definition]),
    )
    const extraCurves = replacements.flatMap((replacement) => [...replacement.extraCurves])
    const removedIds = new Set(replacements.flatMap((replacement) => [...replacement.removedIds]))
    this.#commit(label, (document) => ({
      ...document,
      objects: [
        ...document.objects
          .filter((object) => !removedIds.has(object.id))
          .map((object) => replacementMap.get(object.id) ?? object),
        ...extraCurves,
      ],
      counters: bumpCurveCounter(document.counters, extraCurves.length),
    }))
    return ids
  }

  /**
   * 脚本事务（M8/P185）：把 create / update / delete 串成**一次**写入。
   *
   * 为什么要顺序试算而不是逐动作调现有方法：现有每个公开写都会立刻 `#commit`
   * 并压一条 undo；脚本要求“任一动作失败零写入、整次只有一条 undo”。这里先在
   * 一份局部文档上按顺序应用动作，全部成功后才把最终文档交给唯一一次 `#commit`
   * 做全量校验与快照。
   *
   * 关键语义：
   *  - 动作按顺序看见前一个动作的结果：先建点、再用新点 id 建线；
   *  - create 复用 `createObjects` 的 id 分配/字段组装/当前图层规则；
   *  - update 复用 `updateObjects` 的补丁合并与重复 id 校验；
   *  - delete 复用删除保护：引用者不在同一删除集合里就报 `geo-in-use`；
   *  - 空 actions / 只有空动作时不写文档、不产生历史（与 `createObjects([])`
   *    同口径）；“建了又删”会推进计数器，因此仍是一条真实撤销。
   */
  runTransaction(actions: readonly GeoTransactionAction[]): GeoTransactionResult {
    if (actions.length === 0) return { ids: [], results: [] }

    let document = this.#document
    const created: GeoObjectId[] = []
    const results: GeoTransactionActionResult[] = []

    for (const action of actions) {
      switch (action.op) {
        case 'create': {
          if (action.objects.length === 0) {
            results.push({ op: 'create', ids: [] })
            break
          }
          const layerId = document.currentLayerId
          let counters = document.counters
          const definitions: GeoObjectDef[] = []
          const ids: GeoObjectId[] = []
          // 与 createObjects 相同：本动作内先建的点可被后建的曲线按 id 引用。
          let working = document
          for (const input of action.objects) {
            const id = nextGeoObjectId(input.kind, counters)
            const built = buildCreateDefinition(input, id, layerId, working, counters)
            definitions.push(...built.extraCurves, built.definition)
            ids.push(id)
            counters = withCounterBumped(counters, input.kind)
            counters = bumpCurveCounter(counters, built.extraCurves.length)
            working = { ...working, objects: [...working.objects, ...built.extraCurves, built.definition] }
          }
          document = {
            ...document,
            objects: [...document.objects, ...definitions],
            counters,
          }
          created.push(...ids)
          results.push({ op: 'create', ids })
          break
        }
        case 'update': {
          if (action.patches.length === 0) {
            results.push({ op: 'update', ids: [] })
            break
          }
          const byId = new Map(document.objects.map((object) => [object.id, object]))
          const seen = new Set<GeoObjectId>()
          const replacements = new Map<GeoObjectId, GeoObjectDef>()
          const extraCurves: GeoPolylineDef[] = []
          const removedIds = new Set<GeoObjectId>()
          const ids: GeoObjectId[] = []
          for (const update of action.patches) {
            if (seen.has(update.id)) {
              throw new GeoStoreError(
                'geo-invalid-patch',
                `脚本 update 里对象 ${update.id} 出现了多次；同一对象请合并成一条补丁`,
              )
            }
            seen.add(update.id)
            const target = byId.get(update.id)
            if (target === undefined) {
              throw new GeoStoreError('geo-not-found', `未找到几何对象 ${update.id}`)
            }
            if (!hasApplicableField(target.kind, update.patch)) {
              throw new GeoStoreError(
                'geo-invalid-patch',
                `对象 ${update.id}（${target.kind}）的补丁没有任何可更新字段`,
              )
            }
            const updated = updateDefOf(target, update.patch, document)
            replacements.set(update.id, updated.definition)
            extraCurves.push(...updated.extraCurves)
            for (const removed of updated.removedIds) removedIds.add(removed)
            ids.push(update.id)
          }
          document = {
            ...document,
            objects: [
              ...document.objects
                .filter((object) => !removedIds.has(object.id))
                .map((object) => replacements.get(object.id) ?? object),
              ...extraCurves,
            ],
            counters: bumpCurveCounter(document.counters, extraCurves.length),
          }
          results.push({ op: 'update', ids })
          break
        }
        case 'delete': {
          const deduped: GeoObjectId[] = []
          const seen = new Set<GeoObjectId>()
          for (const id of action.ids) {
            if (seen.has(id)) continue
            seen.add(id)
            deduped.push(id)
          }
          if (deduped.length === 0) {
            results.push({ op: 'delete', ids: [] })
            break
          }
          const existing = new Set(document.objects.map((object) => object.id))
          for (const id of deduped) {
            if (!existing.has(id)) {
              throw new GeoStoreError('geo-not-found', `未找到几何对象 ${id}`)
            }
          }
          const removeSet = new Set(deduped)
          for (const id of deduped) {
            // 同一删除集合内部互相引用不算“仍被引用”：一次脚本删点+删线必须成立。
            const referrers = referrersOf(document, id).filter(
              (referrer) => !removeSet.has(referrer.id),
            )
            if (referrers.length > 0) {
              throw new GeoStoreError(
                'geo-in-use',
                `几何对象 ${id} 仍被 ${referrers.length} 个对象引用，不能删除；` +
                  '请在同一脚本里一并删除引用它的对象',
                { referrers },
              )
            }
          }
          document = {
            ...document,
            objects: document.objects.filter((object) => !removeSet.has(object.id)),
          }
          results.push({ op: 'delete', ids: deduped })
          break
        }
        default: {
          const unknown: never = action
          throw new GeoStoreError(
            'geo-invalid-patch',
            `未知的脚本动作：${JSON.stringify(unknown)}`,
          )
        }
      }
    }

    // 只有全部动作都是空动作时 document 才会仍是同一对象；此时不写快照。
    if (document === this.#document) return { ids: [], results }
    const next = document
    this.#commit('运行几何脚本', () => next)
    return { ids: created, results }
  }

  deleteObject(id: GeoObjectId, options?: { force?: boolean }): { deleted: GeoObjectId[] } {
    this.#require(id)
    const referrers = referrersOf(this.#document, id)
    const force = options?.force === true
    if (referrers.length > 0 && !force) {
      throw new GeoStoreError(
        'geo-in-use',
        `几何对象 ${id} 仍被 ${referrers.length} 个对象引用，不能删除；请先删除引用它的对象，或使用级联删除`,
        { referrers },
      )
    }
    const deleted: GeoObjectId[] = []
    if (force) this.#collectCascade(id, deleted)
    else deleted.push(id)
    const removeSet = new Set(deleted)
    this.#commit('删除几何对象', (document) => ({
      ...document,
      objects: document.objects.filter((object) => !removeSet.has(object.id)),
    }))
    return { deleted }
  }

  // ─────────────────────────── 历史 / 持久化 ───────────────────────────

  undo(): void {
    const entry = this.#undoStack.pop()
    if (entry === undefined) return
    this.#redoStack.push({ label: entry.label, document: cloneArchDocument(this.#document) })
    this.#document = cloneArchDocument(entry.document)
  }

  redo(): void {
    const entry = this.#redoStack.pop()
    if (entry === undefined) return
    this.#undoStack.push({ label: entry.label, document: cloneArchDocument(this.#document) })
    if (this.#undoStack.length > HISTORY_LIMIT) this.#undoStack.shift()
    this.#document = cloneArchDocument(entry.document)
  }

  /**
   * 用一份外部文档整体替换当前文档（3dm 导入等“换文档”入口）。
   *
   * 语义：校验通过才写入、一次替换、清空两个历史栈。导入不是一次可撤销的
   * 编辑——旧文档已经不存在，把它压进撤销栈只会让“撤销”跳回另一份文档。
   *
   * 为什么不让调用方自己 `new GeoStore(...)`：撤销历史属于会话，替换必须
   * 发生在同一个 store 上，HTTP 的 `/api/geo/state` 才能继续读到新文档。
   *
   * 失败时抛 `geo-invalid-document`，当前文档与历史都不动（零写入）。
   */
  replaceDocument(document: ArchDocument): void {
    const parsed = parseArchDocument(document)
    if (!parsed.ok) {
      throw new GeoStoreError('geo-invalid-document', validationMessage('替换文档', parsed.issues), {
        issues: parsed.issues,
      })
    }
    this.#document = parsed.document
    this.#undoStack = []
    this.#redoStack = []
  }

  /**
   * 载入文档：校验通过后替换并清空历史；load 本身不进入撤销栈。
   * v1 文档经 `parseArchDocument` 迁移为 v2 后载入（打开旧文件的兼容入口）。
   *
   * 实现委托 `replaceDocument`：两者行为必须完全一致，复制一份“校验 → 替换
   * → 清历史”只会让日后的修改漂移。
   */
  load(document: ArchDocument): void {
    this.replaceDocument(document)
  }

  toJSON(): ArchDocument {
    return this.document
  }

  #require(id: GeoObjectId): GeoObjectDef {
    const object = findGeoObject(this.#document, id)
    if (object === undefined) {
      throw new GeoStoreError('geo-not-found', `未找到几何对象 ${id}`)
    }
    return object
  }

  #requireLayer(id: GeoLayerId): LayerDef {
    const layer = findLayer(this.#document, id)
    if (layer === undefined) {
      throw new GeoStoreError('geo-layer-not-found', `未找到图层 ${id}`, { layerId: id })
    }
    return layer
  }

  /** 块实例必须引用**块定义**：不存在或引用到别的 kind 都按 404 处理。 */
  #requireBlockDefinition(id: GeoObjectId): GeoBlockDefinitionDef {
    const object = findGeoObject(this.#document, id)
    if (object === undefined) {
      throw new GeoStoreError(
        'geo-not-found',
        `未找到块定义 ${id}；请先创建块定义（blk-N）再插入实例`,
      )
    }
    if (object.kind !== 'block-definition') {
      throw new GeoStoreError(
        'geo-not-found',
        `几何对象 ${id} 是 ${object.kind}，不是块定义；definitionId 只能指向 block-definition`,
      )
    }
    return object
  }

  /** 级联收集：引用者先删、被引用者后删；M1 引用图无环，但仍用 seen 防御。 */
  #collectCascade(id: GeoObjectId, deleted: GeoObjectId[]): void {
    if (deleted.includes(id)) return
    for (const referrer of referrersOf(this.#document, id)) {
      this.#collectCascade(referrer.id, deleted)
    }
    deleted.push(id)
  }

  /**
   * 写操作的唯一入口：先在不可变副本上构造，再整体校验；失败时
   * `#document` 与两个历史栈都未被触碰，保证零写入。
   *
   * 校验失败时把“图层字段类”问题翻译成具体错误码（HTTP 归 400/404），
   * 其余归 `geo-invalid-document`（422）；这样一个入口就能同时服务对象写与图层写。
   */
  #commit(label: string, build: (document: ArchDocument) => ArchDocument): void {
    const next = build(this.#document)
    const issues = validateArchDocument(next)
    if (hasGeoErrors(issues)) {
      for (const issue of issues) {
        if (!isLayerContractCode(issue.code)) continue
        throw new GeoStoreError(issue.code, issue.message, { issues })
      }
      throw new GeoStoreError('geo-invalid-document', validationMessage(`${label}后文档`, issues), {
        issues,
      })
    }
    this.#undoStack.push({ label, document: cloneArchDocument(this.#document) })
    if (this.#undoStack.length > HISTORY_LIMIT) this.#undoStack.shift()
    this.#redoStack.length = 0
    this.#document = next
  }
}
