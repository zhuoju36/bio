/**
 * 文档校验：把任意外部输入（文件、HTTP、LLM）转成一条条可操作的错误，
 * **绝不抛异常**。校验是存储层写操作的唯一闸门，因此宁可多报几条，
 * 也不能在畸形输入上中断、更不能静默修复。
 */

import type {
  GeoArcCurveShape,
  GeoCurveKind,
  GeoCurveShape,
  GeoEllipseCurveShape,
  GeoLayerId,
  GeoLineCurveShape,
  GeoNurbsCurveShape,
  GeoObjectId,
  GeoObjectKind,
  GeoPolyCurveShape,
  GeoPolylineCurveShape,
  Vec3,
} from './types.ts'
import {
  ARCH_DOCUMENT_VERSION,
  GEO_ANNOTATION_MAX_PRECISION,
  GEO_ANNOTATION_MAX_TEXT_LENGTH,
  GEO_MESH_MAX_BYTES,
  GEO_POLYSURFACE_BREP_CODECS,
  GEO_POLYSURFACE_MAX_BREP_BYTES,
  GEO_POLYSURFACE_MAX_EDGE_POINTS,
  isKernelCurveKind,
  isSurfaceKind,
  KERNEL_CURVE_KINDS,
} from './types.ts'
import { validateBrep } from '@building-in-one/bio-geom'

import { decodeBase64 } from './base64.ts'
import { classifyNurbsCurve, curveShapeIsClosed } from './curve-access.ts'

/**
 * 错误码词表。前四个 `geo-layer-last/current/in-use/not-found` 只由存储层的写闸门
 * 产生（校验器看不到“当前层被删”“最后一层”这种操作上下文）；其余图层码由校验器
 * 产生。两处共用同一套词汇，HTTP 客户端不需要按层翻译错误码。
 */
export const GEO_ISSUE_CODES = [
  'geo-document-invalid',
  'geo-format-unsupported',
  'geo-version-unsupported',
  'geo-units-unsupported',
  'geo-tolerance-invalid',
  'geo-objects-invalid',
  'geo-counters-invalid',
  'geo-layer-invalid',
  'geo-layer-name-duplicate',
  'geo-layer-ref-missing',
  'geo-layer-cycle',
  'geo-layer-last',
  'geo-layer-current',
  'geo-layer-in-use',
  'geo-layer-not-found',
  'geo-object-kind-unknown',
  /** 曲线/对象字段形状错误（不是已知 kind、不是对象）。 */
  'geo-object-invalid',
  'geo-duplicate-id',
  'geo-id-invalid',
  'geo-point-invalid',
  'geo-style-invalid',
  'geo-ref-missing',
  'geo-ref-kind-invalid',
  'geo-surface-degenerate',
  /**
   * 旧曲线 kind 的错误码：曲线统一后校验器**不再产生**这些码，但 examples（3c）
   * 仍按公开词表引用，本阶段先保留常量，3c 迁移完再删。
   */
  'geo-polyline-too-short',
  'geo-circle-invalid',
  'geo-ellipse-invalid',
  'geo-spline-invalid',
  'geo-trimmed-curve-invalid',
  'geo-offset-curve-invalid',
  /** 真 NURBS 曲线的次数/极点/权/节点/重数不满足 `Geom_BSplineCurve_1` 的口径。 */
  'geo-nurbs-curve-invalid',
  /** 类型化直线：端点缺失/非有限/重合。 */
  'geo-line-curve-invalid',
  /** 类型化圆弧：半径/法向/参考轴/角度不合法。 */
  'geo-arc-curve-invalid',
  /** 类型化椭圆：长短轴/法向/参考轴/角度不合法。 */
  'geo-ellipse-curve-invalid',
  /** 类型化折线：顶点不足/重合/闭合标志不合法。 */
  'geo-polyline-curve-invalid',
  /** 类型化复合曲线：段为空/嵌套/接点不连续/闭合标志不合法。 */
  'geo-polycurve-curve-invalid',
  /**
   * 文档级 NURBS 曲面的控制网不合法：次数/极点网格/权/节点重数/闭合标志不满足
   * `Geom_BSplineSurface_1` 的口径，或节点不是本阶段支持的 clamped 均匀节点。
   */
  'geo-nurbs-surface-invalid',
  'geo-extrude-surface-invalid',
  'geo-revolve-surface-invalid',
  'geo-loft-surface-invalid',
  'geo-sweep-surface-invalid',
  'geo-patch-surface-invalid',
  /** 平面面的边界曲线缺失/不是闭合曲线/多边形退化（v4 曲面引用曲线）。 */
  'geo-planar-surface-invalid',
  /** 修剪曲面的来源不是曲面、边界不是曲线、或来源链成环。 */
  'geo-trimmed-surface-invalid',
  /** 缝合曲面的来源不足 2 个、不是曲面、重复或成环。 */
  'geo-joined-surface-invalid',
  /** 偏移曲面的来源不是曲面、距离为零/非有限或成环（S4）。 */
  'geo-offset-surface-invalid',
  /** 壳曲面的来源不是曲面、壁厚非正/非有限或成环（S4）。 */
  'geo-shell-surface-invalid',
  /** 多重曲面的 BRep/拓扑/网格/包围盒字段不合法（P259）。 */
  'geo-polysurface-invalid',
  /**
   * 多重曲面的 B-rep 快照缺失/未知 codec，或快照数据损坏。
   *
   * 与 `bio-solid` 的 `solid-import-failed` 同一个错误码：文档层读旧字段
   * （`brepBase64`）或读到一个本层不认识的 codec 时，必须明确失败，不能按
   * "看起来像 OCCT BREP" 兜底。HTTP 层保持 422。
   */
  'solid-import-failed',
  /** 多重曲面的 BRep 或显示网格解码后超过上限（P259）。 */
  'geo-polysurface-too-large',
  /** 中性 B-Rep 对象（M1-B2）的结构/包围盒/显示网格不合法。 */
  'geo-brep-invalid',
  /** 曲面生成选项不是扁平的有限标量键值袋。 */
  'geo-surface-options-invalid',
  /**
   * 参数化（R7，v6 加法）不合法：domain/domainV 不是有限递增区间、周期标志
   * 不是布尔、seam 非有限/超出域、或曲线误用曲面专用字段。
   */
  'geo-parameterization-invalid',
  /** 网格 base64/长度/索引/计数不合法（HTTP 422，带 issues）。 */
  'geo-mesh-invalid',
  /** 单个网格解码后超过 16 MB 上限（HTTP 422）。 */
  'geo-mesh-too-large',
  /**
   * 注释对象（尺寸/文字/引线/标高）的标注参数不合法：测量点同一、offset
   * 非有限、文本长度越界、字高非正、precision 越界、引线点少于 2/重复等。
   * 引用缺失/类型不符仍复用 `geo-ref-missing` / `geo-ref-kind-invalid`。
   */
  'geo-annotation-invalid',
  /**
   * 块定义（P237/B1）的 name/objects 不合法：名字空/超长/含控制字符、objects
   * 不是数组或为空、内嵌对象不能是块定义、内嵌对象缺 id/layerId 等。
   */
  'geo-block-definition-invalid',
  /** 块实例的 insert/rotation/scale 不合法（缺字段、非有限数、缩放非正）。 */
  'geo-block-instance-invalid',
  /** 块实例的 definitionId 不存在，或引用到的不是块定义。 */
  'geo-block-ref-missing',
  /** 块定义互相嵌套成环（A 里放 B 的实例、B 里又放 A 的实例）。 */
  'geo-block-cycle',
  /** 块名在文档内不区分大小写重复。 */
  'geo-block-name-duplicate',
  /**
   * 对象组（R5）：id/name/members 形状不合法。成员引用不存在仍复用
   * `geo-group-ref-missing`，成员不能是块定义（库对象不在模型空间）。
   */
  'geo-group-invalid',
  /** 组名在文档内不区分大小写重复。 */
  'geo-group-name-duplicate',
  /** 组里的对象 id 不存在，或指向块定义。 */
  'geo-group-ref-missing',
  /** 命名选择集（R5）id/name/members 形状不合法。 */
  'geo-selection-set-invalid',
  /** 选择集名在文档内不区分大小写重复。 */
  'geo-selection-set-name-duplicate',
  /** 选择集里的对象 id 不存在。 */
  'geo-selection-set-ref-missing',
  /** 用户字符串不是“键 1..256 字符、值 <=8192 字符”的扁平字符串表。 */
  'geo-user-strings-invalid',
  /** 不透明用户数据的 pluginId/classId/dataBase64 形状或大小不合法。 */
  'geo-user-data-invalid',
] as const

export type GeoIssueCode = (typeof GEO_ISSUE_CODES)[number]

export interface GeoIssue {
  code: GeoIssueCode
  message: string
  severity: 'error' | 'warning'
  path?: string
  objectId?: GeoObjectId
}

const ID_PATTERN = /^(pt|cv|sf|ms|an|blk|bin)-[1-9]\d*$/
const LAYER_ID_PATTERN = /^ly-[1-9]\d*$/
/** 图层颜色只接受 `#RRGGBB`（不含 alpha）：主题 alpha 由渲染层决定，不写进文档。 */
const LAYER_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/
const LAYER_NAME_MAX_LENGTH = 64
/** 名称里的控制字符（含换行/制表）会破坏面板与导出格式，一律拒绝。 */
const LAYER_NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/

/** 块名长度上限：与图层名同口径，避免面板/导出格式被超长名字撑坏。 */
const BLOCK_NAME_MAX_LENGTH = 64
const BLOCK_NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/

/**
 * 组/选择集（R5）的 id 与名称口径。
 *
 * 组没有几何，不占 `counters.*`；编号只要求文档内唯一（`grp-1`/`sel-1`）。
 * 名称与图层/块名同口径（1..64、无控制字符、不区分大小写唯一），面板与
 * 3dm 导出才有稳定的比较键。
 */
const GROUP_ID_PATTERN = /^grp-[1-9]\d*$/
const SELECTION_SET_ID_PATTERN = /^sel-[1-9]\d*$/
const LIBRARY_NAME_MAX_LENGTH = 64
const LIBRARY_NAME_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/

/**
 * 用户字符串上限。
 *
 * 3dm 本身不限制数量，但文档层如果把“任意大”的键值表收进来，HTTP/内存与
 * 序列化都会被单个恶意对象拖垮。256 条 × 8 KiB 对真实 Rhino 模型足够宽裕。
 */
const USER_STRING_MAX_ENTRIES = 256
const USER_STRING_KEY_MAX_LENGTH = 256
const USER_STRING_VALUE_MAX_LENGTH = 8192
const USER_STRING_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/

/** 不透明用户数据：条数/单条 base64 长度上限（避免把 3dm 附件级字节塞进文档）。 */
const USER_DATA_MAX_ENTRIES = 64
const USER_DATA_BASE64_MAX_LENGTH = 8 * 1024 * 1024
const USER_DATA_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

/** 所有曲线共用 `cv-`；面是 `sf-`，点是 `pt-`，网格是 `ms-`，注释是 `an-`。 */
const KIND_PREFIX: Record<GeoObjectKind, 'pt' | 'cv' | 'sf' | 'ms' | 'an' | 'blk' | 'bin'> = {
  point: 'pt',
  line: 'cv',
  arc: 'cv',
  ellipse: 'cv',
  polyline: 'cv',
  polycurve: 'cv',
  'trimmed-curve': 'cv',
  'offset-curve': 'cv',
  'nurbs-curve': 'cv',
  'nurbs-surface': 'sf',
  'planar-surface': 'sf',
  'extrude-surface': 'sf',
  'revolve-surface': 'sf',
  'loft-surface': 'sf',
  'sweep-surface': 'sf',
  'patch-surface': 'sf',
  'trimmed-surface': 'sf',
  'joined-surface': 'sf',
  'offset-surface': 'sf',
  'shell-surface': 'sf',
  polysurface: 'sf',
  brep: 'sf',
  mesh: 'ms',
  'linear-dimension': 'an',
  text: 'an',
  leader: 'an',
  level: 'an',
  'block-definition': 'blk',
  'block-instance': 'bin',
}

const GEO_OBJECT_KINDS = [
  'point',
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'planar-surface',
  'trimmed-curve',
  'offset-curve',
  'nurbs-curve',
  'nurbs-surface',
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
  'brep',
  'mesh',
  'linear-dimension',
  'text',
  'leader',
  'level',
  'block-definition',
  'block-instance',
] as const

const COUNTER_KEYS = ['point', 'curve', 'surface', 'mesh', 'annotation', 'block', 'layer'] as const

/** 文档自身容差非法时，退化判定仍需要一个可用值，否则会跟着一起抛错。 */
const FALLBACK_TOLERANCE = 1e-6

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => isFiniteNumber(entry))
}

function isGeoObjectKind(value: unknown): value is GeoObjectKind {
  return typeof value === 'string' && GEO_OBJECT_KINDS.some((kind) => kind === value)
}

function pushIssue(
  issues: GeoIssue[],
  code: GeoIssueCode,
  message: string,
  path?: string,
  objectId?: GeoObjectId,
): void {
  const issue: GeoIssue = { code, message, severity: 'error' }
  if (path !== undefined) issue.path = path
  if (objectId !== undefined) issue.objectId = objectId
  issues.push(issue)
}

function validateStyle(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-style-invalid', 'style 必须是对象', path, objectId)
    return
  }
  for (const key of ['name', 'color', 'group'] as const) {
    const field = value[key]
    if (field !== undefined && typeof field !== 'string') {
      pushIssue(issues, 'geo-style-invalid', `style.${key} 必须是字符串`, `${path}.${key}`, objectId)
    }
  }
  for (const key of ['visible', 'locked'] as const) {
    const field = value[key]
    if (field !== undefined && typeof field !== 'boolean') {
      pushIssue(issues, 'geo-style-invalid', `style.${key} 必须是布尔值`, `${path}.${key}`, objectId)
    }
  }
}

function validateCounters(value: Record<string, unknown>, issues: GeoIssue[]): void {
  for (const key of COUNTER_KEYS) {
    const entry = value[key]
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0) {
      pushIssue(issues, 'geo-counters-invalid', `counters.${key} 必须是大于等于 0 的整数`, `counters.${key}`)
    }
  }
}

interface RefCheck {
  ref: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
}

/**
 * 曲线引用检查（v4 曲面引用曲线）。
 *
 * `requirement` 区分两种用途：
 * - `closed`：曲面轮廓/截面/修剪边界必须是闭合曲线（曲线统一后由 nurbs-curve 的
 *   primitive 或首尾重合判定，见 `CurveShapeInfo`）；
 * - `wire`：扫掠路径/patch 边界只要求是曲线（内核能从中采样 ≥2 个顶点）。
 *
 * 错误码用**具体曲面 kind** 的码，而不是通用的 `geo-ref-kind-invalid`：修法不同
 * （换闭合曲线 vs. 换任意曲线），错误信息必须能直接指导改法。
 */
interface CurveRefCheck {
  ref: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
  code: GeoIssueCode
  label: string
  requirement: 'closed' | 'wire'
  /** 平面面外边界：解析出来是折线时做面积/共面退化判定。 */
  planarBoundary?: true
}

/** 曲面之间的引用（trimmed.source / joined.sources）：必须存在且是曲面。 */
interface SurfaceRefCheck {
  ref: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
  code: GeoIssueCode
  label: string
}

/** 放样截面组：等点数是内核硬约束，能在文档层精确判定时先报出来。 */
interface LoftSectionCheck {
  sections: readonly GeoObjectId[]
  path: string
  objectId: GeoObjectId | undefined
}

/** 曲面来源链上的一条边（id → 被引用的曲面 id 列表）；成环检测只需要这个映射。 */
interface SurfaceSourceLink {
  refs: readonly GeoObjectId[]
  path: string
  code: GeoIssueCode
}

/**
 * 曲线 id → 可精确判定的结构信息（曲线统一后由 nurbs-curve 的 primitive 派生）。
 *
 * - `closed`：能否当闭合轮廓。primitive 为 circle/ellipse 天然闭合；polyline/
 *   spline 看 `closed`；自由 NURBS 用首尾端点是否重合判定；
 * - `pointCount`：能精确点数时的顶点数（polyline 顶点数 / spline 拟合点数），
 *   圆/椭圆/自由 NURBS 没有精确值（采样点数由节点决定）；
 * - `vertices`：primitive 为 polyline 时的顶点坐标（平面面退化判定用）；
 * - `primitiveKind`：初等提示种类，offset 白名单据此判断“基础曲线是不是圆/弧/椭圆”。
 */
interface CurveShapeInfo {
  closed: boolean
  /** 曲线类型（nurbs 也算 `nurbs-curve`；offset 白名单据此判断）。 */
  curveKind?: GeoCurveKind
  pointCount?: number
  vertices?: readonly Vec3[]
}

/**
 * trimmed/offset 的 source 引用。
 *
 * 与 {@link RefCheck} 分开：点引用只接受 `point`，而 source 接受一组 curve kind；
 * 错误码也属于具体曲线类型（`geo-trimmed-curve-invalid` / `geo-offset-curve-invalid`），
 * 不能借用点的 `geo-ref-kind-invalid`。
 */
interface CurveSourceCheck {
  source: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
  code: 'geo-trimmed-curve-invalid' | 'geo-offset-curve-invalid'
}

/** source 链上的一条边（id → source）；成环检测只需要这一个映射。 */
interface CurveSourceLink {
  source: GeoObjectId
  path: string
  code: 'geo-trimmed-curve-invalid' | 'geo-offset-curve-invalid'
}

/**
 * 块实例的 definitionId 引用检查（P237/B1）。
 *
 * `ownerDefinitionId` 记录“这个实例写在哪个块定义里”：顶层实例为 undefined；
 * 嵌套实例的 owner 是外层定义 id，成环检测只沿这些边向上走。存在性/类型统一
 * 在第二轮判，那时才见过全部对象（定义可能排在实例后面）。
 */
interface BlockInstanceCheck {
  ref: GeoObjectId
  path: string
  objectId: GeoObjectId | undefined
  ownerDefinitionId: GeoObjectId | undefined
}

/**
 * collectObjects 的作用域：非空表示正在校验某块定义的 `objects`。
 *
 * 块定义的内嵌几何必须自给自足：引用只能落在**同一份定义**内，所以递归调用
 * 会拿到一份只含内嵌对象的独立 collection，而不是顶层对象表。
 */
interface CollectScope {
  readonly definitionId?: GeoObjectId
  /** 报错路径前缀：顶层是 `objects`，内嵌几何是 `objects[i].objects`。 */
  readonly pathPrefix?: string
  /**
   * 是否复用**单对象校验结果**缓存。只有存储层写闸门（文档不可变、未改对象
   * 保留引用）可以开启；外部任意输入校验必须每次全量，避免调用方原地改对象
   * 后拿到过期结果。
   */
  readonly objectCache?: boolean
}

interface BlockNameEntry {
  id: GeoObjectId
  path: string
}

interface ObjectCollection {
  /** 第一次出现的 id → kind；重复 id 保留首个定义，避免引用解析结果随输入顺序漂移。 */
  kinds: Map<GeoObjectId, GeoObjectKind>
  points: Map<GeoObjectId, Vec3>
  refChecks: RefCheck[]
  curveRefChecks: CurveRefCheck[]
  surfaceRefChecks: SurfaceRefCheck[]
  loftSectionChecks: LoftSectionCheck[]
  /** trimmed/joined 的 id → 被引用曲面；按第一次出现的定义登记，供环检测向上走。 */
  surfaceSourceLinks: Map<GeoObjectId, SurfaceSourceLink>
  /** 曲线 id → closed/顶点信息（引用检查用）。 */
  curveShapes: Map<GeoObjectId, CurveShapeInfo>
  curveSourceChecks: CurveSourceCheck[]
  /** trimmed/offset 的 id → source；按第一次出现的定义登记，供环检测向上走。 */
  curveSourceLinks: Map<GeoObjectId, CurveSourceLink>
  /** 块实例的 definitionId 检查（含嵌套实例）；存在性/成环在第二轮统一判。 */
  blockInstanceChecks: BlockInstanceCheck[]
  /** 块名（小写）→ 首次出现的定义；用于“不区分大小写唯一”。 */
  blockNames: Map<string, BlockNameEntry>
}

function emptyCollection(): ObjectCollection {
  return {
    kinds: new Map(),
    points: new Map(),
    refChecks: [],
    curveRefChecks: [],
    surfaceRefChecks: [],
    loftSectionChecks: [],
    surfaceSourceLinks: new Map(),
    curveShapes: new Map(),
    curveSourceChecks: [],
    curveSourceLinks: new Map(),
    blockInstanceChecks: [],
    blockNames: new Map(),
  }
}

/** 引用字段缺失或非字符串时按“引用缺失”报错；存在性在第二轮统一判断。 */
function readRef(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): GeoObjectId | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    pushIssue(issues, 'geo-ref-missing', '引用必须是几何对象 id 字符串', path, objectId)
    return undefined
  }
  return value
}

/**
 * 闭合曲线引用（单条）：结构上必须是 id 字符串，存在性/kind/closed 标志由
 * `validateCurveRefs` 统一判断（那时才见过全部对象）。
 */
function readClosedCurveRef(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  label: string,
  issues: GeoIssue[],
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
  planarBoundary?: boolean,
): GeoObjectId | undefined {
  const ref = readRef(value, path, issues, objectId)
  if (ref === undefined) return undefined
  const check: CurveRefCheck = { ref, path, objectId, code, label, requirement: 'closed' }
  if (planarBoundary === true) check.planarBoundary = true
  collection.curveRefChecks.push(check)
  return ref
}

/** 开放曲线引用（扫掠路径 / patch 边界）：存在性与 kind 在第二轮判断。 */
function readWireCurveRef(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  label: string,
  issues: GeoIssue[],
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
): GeoObjectId | undefined {
  const ref = readRef(value, path, issues, objectId)
  if (ref === undefined) return undefined
  collection.curveRefChecks.push({ ref, path, objectId, code, label, requirement: 'wire' })
  return ref
}

/**
 * 曲线引用数组：结构 + 数量下限 + 数组内去重。
 *
 * 去重放在这里（而不是第二轮）是因为“同一条闭合曲线同时当两个截面/边界”没有
 * 几何意义（会得到零厚度过渡），能在写闸门直接给出可操作的路径。
 */
function readCurveRefArray(
  value: unknown,
  path: string,
  minimum: number,
  code: GeoIssueCode,
  label: string,
  requirement: 'closed' | 'wire',
  issues: GeoIssue[],
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
  planarBoundary?: boolean,
): GeoObjectId[] {
  if (!Array.isArray(value)) {
    pushIssue(
      issues,
      code,
      `${label} 必须是曲线 id 数组（形如 ["cv-1", ...]；v4 曲面引用曲线，不再引用点数组）`,
      path,
      objectId,
    )
    return []
  }
  if (value.length < minimum) {
    pushIssue(issues, code, `${label} 至少需要 ${minimum} 条曲线（当前 ${value.length} 条）`, path, objectId)
  }
  const refs: GeoObjectId[] = []
  const seen = new Set<GeoObjectId>()
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`
    const ref =
      requirement === 'closed'
        ? readClosedCurveRef(
            value[index],
            itemPath,
            code,
            `${label}[${index}]`,
            issues,
            collection,
            objectId,
            planarBoundary,
          )
        : readWireCurveRef(value[index], itemPath, code, `${label}[${index}]`, issues, collection, objectId)
    if (ref === undefined) continue
    if (seen.has(ref)) {
      pushIssue(
        issues,
        code,
        `${label} 里 ${ref} 重复；同一条曲线不能同时当两个截面/边界`,
        itemPath,
        objectId,
      )
      continue
    }
    seen.add(ref)
    refs.push(ref)
  }
  return refs
}

/** 曲面引用（trimmed.source / joined.sources）：存在性/kind 在第二轮判断。 */
function readSurfaceRef(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  label: string,
  issues: GeoIssue[],
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
): GeoObjectId | undefined {
  const ref = readRef(value, path, issues, objectId)
  if (ref === undefined) return undefined
  collection.surfaceRefChecks.push({ ref, path, objectId, code, label })
  return ref
}

/** 曲面引用数组（joined.sources）：结构 + 数量下限（≥2）+ 数组内去重。 */
function readSurfaceRefArray(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  label: string,
  issues: GeoIssue[],
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
): GeoObjectId[] {
  if (!Array.isArray(value)) {
    pushIssue(issues, code, `${label} 必须是曲面 id 数组（形如 ["sf-1", ...]）`, path, objectId)
    return []
  }
  if (value.length < 2) {
    pushIssue(issues, code, `${label} 至少需要 2 个曲面（当前 ${value.length} 个）`, path, objectId)
  }
  const refs: GeoObjectId[] = []
  const seen = new Set<GeoObjectId>()
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`
    const ref = readSurfaceRef(value[index], itemPath, code, `${label}[${index}]`, issues, collection, objectId)
    if (ref === undefined) continue
    if (seen.has(ref)) {
      pushIssue(issues, code, `${label} 里 ${ref} 重复；同一个曲面只缝合一次`, itemPath, objectId)
      continue
    }
    seen.add(ref)
    refs.push(ref)
  }
  return refs
}

/** 曲面生成选项：扁平 JSON 标量键值袋（键 1..64 字符、最多 32 项、数值有限）。 */
function readSurfaceOptions(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-surface-options-invalid', 'options 必须是对象（扁平键值袋）', path, objectId)
    return
  }
  const keys = Object.keys(value)
  if (keys.length > 32) {
    pushIssue(issues, 'geo-surface-options-invalid', `options 最多 32 项（当前 ${keys.length} 项）`, path, objectId)
  }
  for (const key of keys) {
    const entryPath = `${path}.${key}`
    if (key.length === 0 || key.length > 64) {
      pushIssue(issues, 'geo-surface-options-invalid', 'options 的键长度必须在 1..64 字符之间', entryPath, objectId)
      continue
    }
    const entry = value[key]
    if (typeof entry === 'string' || typeof entry === 'boolean') continue
    if (typeof entry === 'number' && Number.isFinite(entry)) continue
    pushIssue(
      issues,
      'geo-surface-options-invalid',
      'options 的值只能是字符串/布尔/有限数字（嵌套结构等内核契约明确后再支持）',
      entryPath,
      objectId,
    )
  }
}

/**
 * 曲线自带的点坐标（P231/v3）：必须是三个有限数字组成的 `Vec3`。
 *
 * 与点引用不同，这里不再允许字符串 id：内部存储的曲线一律是坐标；旧客户端的
 * 点 id 输入由 store/HTTP 层先解析成坐标，校验器只认识最终格式。
 */
function readCurvePoint(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): Vec3 | undefined {
  if (!isVec3(value)) {
    pushIssue(
      issues,
      code,
      `${label} 必须是三个有限数字组成的坐标 [x, y, z]（v3 曲线自带坐标，不再引用点对象）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 容差内两点重合：曲线内部不允许连续/任意重复坐标（与旧“重复点引用”同口径）。 */
function samePoint(a: Vec3, b: Vec3, tolerance: number): boolean {
  return distance(a, b) <= tolerance
}

/**
 * 注释文本（文字/引线内容与尺寸/标高的 `textOverride`）：1..512 个字符。
 *
 * 只判长度，不裁剪空白：用户可能故意用空格排版，静默 trim 会让保存前后
 * 的显示不同。空串没有可渲染内容，和“缺字段”一样按不合法处理。
 */
function readAnnotationText(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): string | undefined {
  if (typeof value !== 'string') {
    pushIssue(issues, 'geo-annotation-invalid', `${label}必须是字符串`, path, objectId)
    return undefined
  }
  if (value.length === 0 || value.length > GEO_ANNOTATION_MAX_TEXT_LENGTH) {
    pushIssue(
      issues,
      'geo-annotation-invalid',
      `${label}长度必须在 1..${GEO_ANNOTATION_MAX_TEXT_LENGTH} 个字符之间（当前 ${value.length}）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 尺寸/标高的精度：缺省合法，给出时必须是 0..6 的整数（小数位）。 */
function readAnnotationPrecision(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > GEO_ANNOTATION_MAX_PRECISION) {
    pushIssue(
      issues,
      'geo-annotation-invalid',
      `precision 必须是 0..${GEO_ANNOTATION_MAX_PRECISION} 的整数（当前 ${String(value)}）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 字高（米）：有限且 > 0；NaN/Infinity/0 都会让文字无法绘制。 */
function readAnnotationHeight(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): number | undefined {
  if (!isFiniteNumber(value) || !(value > 0)) {
    pushIssue(
      issues,
      'geo-annotation-invalid',
      'height 必须是有限且大于 0 的米制字高',
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 角度上界常量：2π 是整圈旋转的上界（含）。 */
const TWO_PI = Math.PI * 2

/**
 * 方向向量（拉伸 `vector` / 旋转 `axisDirection`）：三个有限数字且长度大于容差。
 *
 * 与 `readNormal` 分开是因为文案不同（法向说“定不出平面”，向量说“方向无效”），
 * 且这里的错误码属于具体曲面类型，不能借用曲线码。
 */
function readDirectionVector(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  tolerance: number,
  label: string,
): Vec3 | undefined {
  if (!isVec3(value)) {
    pushIssue(issues, code, `${label} 必须是三个有限数字组成的向量`, path, objectId)
    return undefined
  }
  const vectorLength = Math.hypot(value[0], value[1], value[2])
  if (!(vectorLength > tolerance)) {
    pushIssue(
      issues,
      code,
      `${label} 长度 ${vectorLength} 不大于容差 ${tolerance}，方向无效`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 旋转角：有限且落在 (0, 2π]；2π 是整圈，0 与超过整圈都没有建模语义。 */
function readAngle(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): number | undefined {
  if (!isFiniteNumber(value)) {
    pushIssue(issues, code, 'angle 必须是有限数字（弧度）', path, objectId)
    return undefined
  }
  if (value <= 0 || value > TWO_PI) {
    pushIssue(
      issues,
      code,
      `angle 必须在 (0, 2π] 内（当前 ${value} rad；整圈是 ${TWO_PI}）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/**
 * 归一化参数（修剪区间端点）：有限数且落在闭区间 `[0,1]`。
 *
 * 端点只能落在 `[0,1]`：内核 `parseGeoCurveTrimRange` 同样是硬约束，文档层放进去
 * 只会在调内核时变成一次 400，不如在写闸门就问清楚。
 */
function readUnitParameter(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): number | undefined {
  if (!isFiniteNumber(value)) {
    pushIssue(
      issues,
      code,
      `${label} 必须是 [0,1] 内的有限归一化参数，实际是 ${String(value)}`,
      path,
      objectId,
    )
    return undefined
  }
  if (value < 0 || value > 1) {
    pushIssue(
      issues,
      code,
      `${label} 必须落在 [0,1]（归一化参数，当前 ${value}；0/1 是曲线两端）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 偏移距离：有限且非零（0 就是源曲线，静默接受会让调用方以为偏移生效）。 */
function readOffsetDistance(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): number | undefined {
  if (!isFiniteNumber(value)) {
    pushIssue(
      issues,
      'geo-offset-curve-invalid',
      `偏移距离 distance 必须是有限数字（米），实际是 ${String(value)}`,
      path,
      objectId,
    )
    return undefined
  }
  if (value === 0) {
    pushIssue(
      issues,
      'geo-offset-curve-invalid',
      '偏移距离 distance 不能为 0（零偏移就是源曲线）；请给非零距离或直接引用源曲线',
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** OCCT `Geom_BSplineCurve` 的次数上限（`MaxDegree()`）；超限的 spec 内核会 400。 */
const NURBS_MAX_DEGREE = 25

/** 读一个整数次数：非整数/越界都报一条，坏值不参与后续重数求和。 */
function readNurbsDegree(
  value: unknown,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    pushIssue(
      issues,
      'geo-nurbs-curve-invalid',
      `nurbs-curve.degree 必须是整数次数（1..${NURBS_MAX_DEGREE}），实际是 ${String(value)}`,
      path,
      objectId,
    )
    return undefined
  }
  if (value < 1 || value > NURBS_MAX_DEGREE) {
    pushIssue(
      issues,
      'geo-nurbs-curve-invalid',
      `nurbs-curve.degree 必须在 1..${NURBS_MAX_DEGREE} 内（当前 ${value}；` +
        `${NURBS_MAX_DEGREE} 是 OCCT 的 MaxDegree，超过后 Geom_BSplineCurve 构造不了）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** 有限数字数组（knots 用）；`strictlyIncreasing` 时检查严格升序。 */
function readNurbsNumberArray(
  value: unknown,
  path: string,
  field: string,
  minimum: number,
  strictlyIncreasing: boolean,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  code: GeoIssueCode = 'geo-nurbs-curve-invalid',
  labelPrefix = 'nurbs-curve',
): number[] | undefined {
  if (!Array.isArray(value)) {
    pushIssue(
      issues,
      code,
      `${labelPrefix}.${field} 必须是数字数组`,
      path,
      objectId,
    )
    return undefined
  }
  if (value.length < minimum) {
    pushIssue(
      issues,
      code,
      `${labelPrefix}.${field} 至少需要 ${minimum} 项（当前 ${value.length} 项）`,
      path,
      objectId,
    )
    // 长度不足的数组不能拿去求和：否则“少写节点”可能碰巧凑出正确重数和。
    return undefined
  }
  const numbers: number[] = []
  let allValid = true
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index]
    if (!isFiniteNumber(entry)) {
      pushIssue(
        issues,
        code,
        `${labelPrefix}.${field}[${index}] 必须是有限数字，实际是 ${String(entry)}`,
        `${path}[${index}]`,
        objectId,
      )
      allValid = false
      continue
    }
    const previous = numbers[numbers.length - 1]
    if (strictlyIncreasing && previous !== undefined && !(entry > previous)) {
      pushIssue(
        issues,
        code,
        `${labelPrefix}.${field} 必须严格升序：${field}[${index}]=${entry} 不大于前一个节点 ${previous}`,
        `${path}[${index}]`,
        objectId,
      )
      allValid = false
    }
    numbers.push(entry)
  }
  return allValid ? numbers : undefined
}



/** 读一个有限数字（类型化曲线的半径/角度）。 */
function readCurveNumber(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    pushIssue(issues, code, `${label} 必须是有限数字，实际是 ${String(value)}`, path, objectId)
    return undefined
  }
  return value
}

/** 类型化曲线的方向/参考轴：有限、非零。 */
function readCurveDirection(
  value: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): Vec3 | undefined {
  const point = readCurvePoint(value, path, code, issues, objectId, label)
  if (point === undefined) return undefined
  if (!(Math.hypot(point[0], point[1], point[2]) > 0)) {
    pushIssue(issues, code, `${label} 不能是零向量`, path, objectId)
    return undefined
  }
  return point
}

/** 角度区间：有限、end > start、扫角 ≤ 2π。 */
function readAngleRange(
  startRaw: unknown,
  endRaw: unknown,
  path: string,
  code: GeoIssueCode,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  label: string,
): boolean {
  const start = readCurveNumber(startRaw, `${path}.startAngle`, code, issues, objectId, `${label}.startAngle`)
  const end = readCurveNumber(endRaw, `${path}.endAngle`, code, issues, objectId, `${label}.endAngle`)
  if (start === undefined || end === undefined) return false
  if (!(end > start)) {
    pushIssue(
      issues,
      code,
      `${label} 的 endAngle 必须大于 startAngle（当前 ${start} → ${end}；` +
        '跨 0 时用 350° → 370°，整圈是 [0, 2π)）',
      path,
      objectId,
    )
    return false
  }
  if (end - start > 2 * Math.PI + 1e-9) {
    pushIssue(
      issues,
      code,
      `${label} 的扫角不能超过 2π（当前 ${end - start} rad）；整圈请写 [0, 2π)`,
      path,
      objectId,
    )
    return false
  }
  return true
}

/**
 * 校验可选的 `parameterization`（R7，v6 加法）。
 *
 * 它只描述参数域/周期/接缝，不改变几何；缺省 = 类型自然域。这里只做形状与
 * 自洽性检查，不要求域等于自然域——3dm 源曲线的域可以与类型自然域不同，
 * 导出时会按域精确重参数化（几何不变）而不是丢弃。
 */
function readParameterization(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  surface: boolean,
): void {
  const code: GeoIssueCode = 'geo-parameterization-invalid'
  if (!isRecord(value)) {
    pushIssue(issues, code, 'parameterization 必须是对象', path, objectId)
    return
  }
  const readRange = (raw: unknown, label: string): [number, number] | undefined => {
    if (!Array.isArray(raw) || raw.length !== 2) {
      pushIssue(issues, code, `${label} 必须是 [from, to] 两个数字`, `${path}.${label}`, objectId)
      return undefined
    }
    const from = raw[0]
    const to = raw[1]
    if (
      typeof from !== 'number' ||
      typeof to !== 'number' ||
      !Number.isFinite(from) ||
      !Number.isFinite(to) ||
      !(to > from)
    ) {
      pushIssue(
        issues,
        code,
        `${label} 必须是有限且 to > from 的区间（当前 ${String(from)} → ${String(to)}）`,
        `${path}.${label}`,
        objectId,
      )
      return undefined
    }
    return [from, to]
  }
  const domain = value['domain'] === undefined ? undefined : readRange(value['domain'], 'domain')
  const domainV =
    value['domainV'] === undefined ? undefined : readRange(value['domainV'], 'domainV')
  for (const key of ['periodic', 'periodicV'] as const) {
    const flag = value[key]
    if (flag !== undefined && typeof flag !== 'boolean') {
      pushIssue(issues, code, `${key} 必须是布尔值`, `${path}.${key}`, objectId)
    }
  }
  const readSeam = (
    raw: unknown,
    label: string,
    range: [number, number] | undefined,
    periodic: unknown,
  ): void => {
    if (raw === undefined) return
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      pushIssue(issues, code, `${label} 必须是有限数字`, `${path}.${label}`, objectId)
      return
    }
    if (periodic !== true) {
      pushIssue(
        issues,
        code,
        `${label} 只在对应方向 periodic=true 时有效`,
        `${path}.${label}`,
        objectId,
      )
      return
    }
    if (range !== undefined && (raw < range[0] || raw > range[1])) {
      pushIssue(
        issues,
        code,
        `${label} 必须落在参数域 [${range[0]}, ${range[1]}] 内`,
        `${path}.${label}`,
        objectId,
      )
    }
  }
  readSeam(value['seam'], 'seam', domain, value['periodic'])
  readSeam(value['seamV'], 'seamV', domainV, value['periodicV'])
  if (!surface) {
    for (const key of ['domainV', 'periodicV', 'seamV']) {
      if (value[key] !== undefined) {
        pushIssue(
          issues,
          code,
          `曲线参数化不接受 ${key}（曲面专用；曲线只有 t ∈ domain）`,
          `${path}.${key}`,
          objectId,
        )
      }
    }
  }
}

/**
 * 读一条**纯几何**曲线（无 id/layerId），供类型化曲线对象与 `polycurve` 段共用。
 *
 * 只做字段形状与几何合法性检查；`nurbs-curve` 段直接复用 NURBS 校验（不登记）。
 * 嵌套 `polycurve` 一律拒绝（段必须先摊平）。
 */
function readCurveShape(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
  tolerance: number,
  collection: ObjectCollection,
  allowPolyCurve: boolean,
): GeoCurveShape | undefined {
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-object-invalid', '曲线必须是对象', path, objectId)
    return undefined
  }
  const kind = value['kind']
  const kindPath = `${path}.kind`
  switch (kind) {
    case 'line': {
      const code: GeoIssueCode = 'geo-line-curve-invalid'
      const start = readCurvePoint(value['start'], `${path}.start`, code, issues, objectId, 'line.start')
      const end = readCurvePoint(value['end'], `${path}.end`, code, issues, objectId, 'line.end')
      if (start === undefined || end === undefined) return undefined
      if (samePoint(start, end, tolerance)) {
        pushIssue(issues, code, 'line 的两端点重合（零长直线）', path, objectId)
        return undefined
      }
      const line: GeoLineCurveShape = { kind: 'line', start, end }
      return line
    }
    case 'arc': {
      const code: GeoIssueCode = 'geo-arc-curve-invalid'
      const center = readCurvePoint(value['center'], `${path}.center`, code, issues, objectId, 'arc.center')
      const normal = readCurveDirection(value['normal'], `${path}.normal`, code, issues, objectId, 'arc.normal')
      const radius = readCurveNumber(value['radius'], `${path}.radius`, code, issues, objectId, 'arc.radius')
      if (center === undefined || normal === undefined || radius === undefined) return undefined
      if (!(radius > tolerance)) {
        pushIssue(issues, code, `arc.radius 必须大于文档容差（当前 ${radius}）`, `${path}.radius`, objectId)
        return undefined
      }
      if (!readAngleRange(value['startAngle'], value['endAngle'], path, code, issues, objectId, 'arc')) {
        return undefined
      }
      const arc: GeoArcCurveShape = {
        kind: 'arc',
        center,
        normal,
        radius,
        startAngle: value['startAngle'] as number,
        endAngle: value['endAngle'] as number,
      }
      if (value['xAxis'] !== undefined) {
        const xAxis = readCurveDirection(value['xAxis'], `${path}.xAxis`, code, issues, objectId, 'arc.xAxis')
        if (xAxis === undefined) return undefined
        // 参考轴必须落在法向决定的平面内（归一化后与 normal 正交）。
        const unitNormal = normalizeDirection(normal)
        const unitXAxis = normalizeDirection(xAxis)
        if (unitNormal !== undefined && unitXAxis !== undefined) {
          const dot = unitNormal[0] * unitXAxis[0] + unitNormal[1] * unitXAxis[1] + unitNormal[2] * unitXAxis[2]
          if (Math.abs(dot) > 1e-6) {
            pushIssue(
              issues,
              code,
              `arc.xAxis 必须垂直于 normal（当前点积 ${dot}）；参考轴是平面内单位向量`,
              `${path}.xAxis`,
              objectId,
            )
            return undefined
          }
        }
        arc.xAxis = xAxis
      }
      return arc
    }
    case 'ellipse': {
      const code: GeoIssueCode = 'geo-ellipse-curve-invalid'
      const center = readCurvePoint(value['center'], `${path}.center`, code, issues, objectId, 'ellipse.center')
      const normal = readCurveDirection(value['normal'], `${path}.normal`, code, issues, objectId, 'ellipse.normal')
      const xAxis = readCurveDirection(value['xAxis'], `${path}.xAxis`, code, issues, objectId, 'ellipse.xAxis')
      const majorRadius = readCurveNumber(value['majorRadius'], `${path}.majorRadius`, code, issues, objectId, 'ellipse.majorRadius')
      const minorRadius = readCurveNumber(value['minorRadius'], `${path}.minorRadius`, code, issues, objectId, 'ellipse.minorRadius')
      if (
        center === undefined || normal === undefined || xAxis === undefined ||
        majorRadius === undefined || minorRadius === undefined
      ) {
        return undefined
      }
      if (!(minorRadius > tolerance)) {
        pushIssue(issues, code, `ellipse.minorRadius 必须大于文档容差（当前 ${minorRadius}）`, `${path}.minorRadius`, objectId)
        return undefined
      }
      if (majorRadius < minorRadius) {
        pushIssue(
          issues,
          code,
          `ellipse.majorRadius (${majorRadius}) 必须大于等于 minorRadius (${minorRadius})；` +
            '长短轴定义反了会改变 xAxis 的语义',
          `${path}.majorRadius`,
          objectId,
        )
        return undefined
      }
      if (!readAngleRange(value['startAngle'], value['endAngle'], path, code, issues, objectId, 'ellipse')) {
        return undefined
      }
      const unitNormal = normalizeDirection(normal)
      const unitXAxis = normalizeDirection(xAxis)
      if (unitNormal !== undefined && unitXAxis !== undefined) {
        const dot = unitNormal[0] * unitXAxis[0] + unitNormal[1] * unitXAxis[1] + unitNormal[2] * unitXAxis[2]
        if (Math.abs(dot) > 1e-6) {
          pushIssue(
            issues,
            code,
            `ellipse.xAxis 必须垂直于 normal（当前点积 ${dot}）；xAxis 是长轴方向`,
            `${path}.xAxis`,
            objectId,
          )
          return undefined
        }
      }
      const ellipse: GeoEllipseCurveShape = {
        kind: 'ellipse',
        center,
        normal,
        xAxis,
        majorRadius,
        minorRadius,
        startAngle: value['startAngle'] as number,
        endAngle: value['endAngle'] as number,
      }
      return ellipse
    }
    case 'polyline': {
      const code: GeoIssueCode = 'geo-polyline-curve-invalid'
      const raw = value['vertices']
      const closedValue = value['closed']
      if (typeof closedValue !== 'boolean') {
        pushIssue(issues, code, 'polyline.closed 必须是布尔值', `${path}.closed`, objectId)
        return undefined
      }
      if (!Array.isArray(raw)) {
        pushIssue(issues, code, 'polyline.vertices 必须是坐标数组', `${path}.vertices`, objectId)
        return undefined
      }
      if (raw.length < 2 || (closedValue && raw.length < 3)) {
        pushIssue(
          issues,
          code,
          `polyline 至少需要 ${closedValue ? 3 : 2} 个顶点（当前 ${raw.length} 个）`,
          `${path}.vertices`,
          objectId,
        )
        return undefined
      }
      const vertices: Vec3[] = []
      for (let index = 0; index < raw.length; index += 1) {
        const point = readCurvePoint(
          raw[index],
          `${path}.vertices[${index}]`,
          code,
          issues,
          objectId,
          `polyline.vertices[${index}]`,
        )
        if (point === undefined) return undefined
        const previous = vertices[vertices.length - 1]
        if (previous !== undefined && samePoint(previous, point, tolerance)) {
          pushIssue(
            issues,
            code,
            `polyline 顶点 ${index - 1} 与 ${index} 重合；零长段会让显示/长度/导出不稳定`,
            `${path}.vertices[${index}]`,
            objectId,
          )
          return undefined
        }
        vertices.push(point)
      }
      if (closedValue) {
        const first = vertices[0]
        const last = vertices[vertices.length - 1]
        if (first !== undefined && last !== undefined && samePoint(first, last, tolerance)) {
          pushIssue(
            issues,
            code,
            '闭合 polyline 不能重复首点：closed 已表示首尾相连，去掉末尾重复顶点',
            `${path}.vertices`,
            objectId,
          )
          return undefined
        }
      }
      const polyline: GeoPolylineCurveShape = { kind: 'polyline', vertices, closed: closedValue }
      return polyline
    }
    case 'polycurve': {
      if (!allowPolyCurve) {
        pushIssue(issues, 'geo-polycurve-curve-invalid', 'polycurve 不能嵌套；请把段摊平', kindPath, objectId)
        return undefined
      }
      const code: GeoIssueCode = 'geo-polycurve-curve-invalid'
      const raw = value['segments']
      const closedValue = value['closed']
      const continuity = value['continuity']
      if (continuity !== 'g0' && continuity !== 'g1') {
        pushIssue(issues, code, 'polycurve.continuity 必须是 "g0" 或 "g1"', `${path}.continuity`, objectId)
        return undefined
      }
      if (typeof closedValue !== 'boolean') {
        pushIssue(issues, code, 'polycurve.closed 必须是布尔值', `${path}.closed`, objectId)
        return undefined
      }
      if (!Array.isArray(raw) || raw.length === 0) {
        pushIssue(issues, code, 'polycurve.segments 必须是非空数组', `${path}.segments`, objectId)
        return undefined
      }
      const segments: GeoCurveShape[] = []
      for (let index = 0; index < raw.length; index += 1) {
        const segment = readCurveShape(
          raw[index],
          `${path}.segments[${index}]`,
          issues,
          objectId,
          tolerance,
          collection,
          false,
        )
        if (segment === undefined) return undefined
        segments.push(segment)
      }
      const polycurve: GeoPolyCurveShape = {
        kind: 'polycurve',
        segments,
        continuity,
        closed: closedValue,
      }
      const domainsValue = value['segmentDomains']
      if (domainsValue !== undefined) {
        if (!Array.isArray(domainsValue) || domainsValue.length !== segments.length) {
          pushIssue(
            issues,
            code,
            `polycurve.segmentDomains 必须与段数等长（${segments.length} 段）`,
            `${path}.segmentDomains`,
            objectId,
          )
          return undefined
        }
        const domains: (readonly [number, number])[] = []
        let previousEnd = -Infinity
        for (let index = 0; index < domainsValue.length; index += 1) {
          const domain = domainsValue[index]
          if (!Array.isArray(domain) || domain.length !== 2) {
            pushIssue(issues, code, 'polycurve.segmentDomains[i] 必须是 [from, to]', `${path}.segmentDomains[${index}]`, objectId)
            return undefined
          }
          const from = domain[0]
          const to = domain[1]
          if (
            typeof from !== 'number' || !Number.isFinite(from) ||
            typeof to !== 'number' || !Number.isFinite(to) ||
            !(to > from)
          ) {
            pushIssue(issues, code, 'polycurve.segmentDomains[i] 必须是有限且 to > from 的区间', `${path}.segmentDomains[${index}]`, objectId)
            return undefined
          }
          if (!(from >= previousEnd)) {
            pushIssue(issues, code, 'polycurve.segmentDomains 必须首尾相接、严格递增', `${path}.segmentDomains[${index}]`, objectId)
            return undefined
          }
          previousEnd = to
          domains.push([from, to])
        }
        polycurve.segmentDomains = domains
      }
      return polycurve
    }
    case 'nurbs-curve': {
      // 段里的 NURBS：走同一份 NURBS 字段校验，但不登记/不递归（objectId=undefined）。
      validateNurbsCurveObjectUncached(value, path, undefined, issues, tolerance, collection)
      // 校验通过与否都返回形状，闭合/点数信息由上层登记逻辑用 classify 兜底。
      return readLooseNurbsShape(value)
    }
    default:
      pushIssue(issues, 'geo-object-kind-unknown', `未知的曲线 kind：${String(kind)}`, kindPath, objectId)
      return undefined
  }
}

function normalizeDirection(vector: Vec3): Vec3 | undefined {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 0) || !Number.isFinite(length)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/** 读 NURBS 形状（宽松；调用方已做过字段校验）。 */
function readLooseNurbsShape(value: Record<string, unknown>): GeoNurbsCurveShape | undefined {
  const degree = value['degree']
  const controlPoints = value['controlPoints']
  const knots = value['knots']
  const multiplicities = value['multiplicities']
  const periodic = value['periodic']
  if (
    typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1 ||
    !Array.isArray(controlPoints) || !Array.isArray(knots) ||
    !Array.isArray(multiplicities) || typeof periodic !== 'boolean'
  ) {
    return undefined
  }
  const poles: Vec3[] = []
  for (const raw of controlPoints) {
    if (!isVec3(raw)) return undefined
    poles.push(raw)
  }
  const knotValues: number[] = []
  for (const raw of knots) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
    knotValues.push(raw)
  }
  const multValues: number[] = []
  for (const raw of multiplicities) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return undefined
    multValues.push(raw)
  }
  const base: GeoNurbsCurveShape = {
    kind: 'nurbs-curve',
    degree,
    controlPoints: poles,
    knots: knotValues,
    multiplicities: multValues,
    periodic,
  }
  const weights = value['weights']
  if (weights === undefined) return base
  if (!Array.isArray(weights)) return undefined
  const weightValues: number[] = []
  for (const raw of weights) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || !(raw > 0)) return undefined
    weightValues.push(raw)
  }
  return { ...base, weights: weightValues }
}

/**
 * 单条 NURBS 曲线校验结果缓存（P2 写校验优化）。
 *
 * 服务端写闸门每次都校验整份文档；1.73 GiB 场景的 5,777 条 NURBS 曲线里绝大多数
 * 在两次写之间没有变。文档对象是不可变的（写操作产新对象、未改对象保留引用），
 * 因此用 WeakMap 以对象引用为键缓存上一次的校验结果：
 *  - `issues`：对象级 issue（路径/对象 id 都已带好，命中时原样重放）；
 *  - `shape`：`registerNurbsCurveShape` 算出的闭合/点数信息，命中时补回 collection。
 *
 * 曲线校验只依赖对象自身字段 + 文档容差，不依赖其它对象/图层，因此缓存安全；
 * `path` 也参与命中条件——对象在数组里的下标变了（插入/删除）就重新校验，保证
 * 错误里的 `objects[i]` 路径永远对应当前文档。
 */
interface NurbsCurveValidationCache {
  readonly path: string
  readonly tolerance: number
  readonly issues: readonly GeoIssue[]
  readonly shape: CurveShapeInfo | undefined
}

const nurbsCurveValidationCache = new WeakMap<object, NurbsCurveValidationCache>()

/**
 * 极点重复的快速预判（P2 写校验优化）。
 *
 * 原实现逐极点 `seenPoles.find(...)`，是 O(p²)：1.73 GiB 场景里一条 1315 极点的
 * 曲线单次校验就要 ~0.9 M 次距离计算，整份 6.7 万极点文档一次写校验约 500 ms。
 * 这里先按 x 排序 + 扫描窗口（窗口内 |dx| ≤ 容差）判断**是否存在**近重复点：
 * 合法文档的窗口只有寥寥几个点，复杂度接近 O(p log p)，命中即返回 true。
 *
 * 只做“有没有”的预判，不产出 issue：调用方在 true 时才回退原来的在线扫描，
 * 保证错误码/错误路径/重复点坐标与旧实现一致（坏输入是罕见路径，慢一次
 * 无所谓；合法文档才是每次写都要跑的热路径）。
 */
function hasNearDuplicatePoles(poles: readonly Vec3[], tolerance: number): boolean {
  const count = poles.length
  if (count < 2) return false
  const order = new Array<number>(count)
  for (let index = 0; index < count; index += 1) order[index] = index
  // 三个轴都参与排序：竖向曲线（x 全相同）只按 x 排会让窗口退化成 O(p²)。
  order.sort((a, b) => {
    const pa = poles[a]
    const pb = poles[b]
    if (pa === undefined || pb === undefined) return 0
    return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]
  })
  for (let left = 0; left < count; left += 1) {
    const a = poles[order[left] as number]
    if (a === undefined) continue
    for (let right = left + 1; right < count; right += 1) {
      const b = poles[order[right] as number]
      if (b === undefined) continue
      // 排序后同一前缀的差值单调不减：任一轴超出容差都不可能有近重复点。
      if (b[0] - a[0] > tolerance) break
      if (b[0] === a[0] && b[1] - a[1] > tolerance) break
      if (b[0] === a[0] && b[1] === a[1] && b[2] - a[2] > tolerance) break
      if (samePoint(a, b, tolerance)) return true
    }
  }
  return false
}

/**
 * NURBS 曲线对象校验：字段形状 + 与内核 `Geom_BSplineCurve_1` **同口径**。
 *
 * 逐项检查：degree 1..25 整数、极点数 ≥ degree+1、极点引用不重复、weights 长度
 * 匹配且全为正有限数、knots ≥2 且严格升序、multiplicities 与 knots 等长且为正
 * 整数、重数上限（非周期首尾 ≤ degree+1、内部 ≤ degree；周期首尾相等且 ≤ degree）、
 * 以及重数之和公式（非周期 = poles+degree+1；周期 = poles+mults[0]）。
 *
 * v6 起 `nurbs-curve` 是**自由 NURBS 兜底**，不再带 `primitive` 提示；类型化
 * 曲线由各自的 kind 校验（见 `readCurveShape`）。
 *
 * 极点是否存在/是否为 point 由第二轮 `validateRefs` 统一判断（复用 `geo-ref-*`），
 * 与其余引用型对象同一条路径。函数对畸形输入**只报问题、不抛异常**。
 */
function validateNurbsCurveObject(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  tolerance: number,
  collection: ObjectCollection,
  cacheEnabled = false,
): void {
  const cached = cacheEnabled ? nurbsCurveValidationCache.get(raw) : undefined
  if (cached !== undefined && cached.path === path && cached.tolerance === tolerance) {
    // 命中：上次的 issue 原样重放，上次算出的闭合/点数信息补回 collection 即可，
    // 不再解析这条曲线（5,777 条曲线里绝大多数在两次写之间没有变）。
    for (const issue of cached.issues) issues.push(issue)
    if (
      cached.shape !== undefined &&
      objectId !== undefined &&
      !collection.curveShapes.has(objectId)
    ) {
      collection.curveShapes.set(objectId, cached.shape)
    }
    return
  }
  const issueStart = issues.length
  const shapeBefore = objectId === undefined ? undefined : collection.curveShapes.get(objectId)
  validateNurbsCurveObjectUncached(raw, path, objectId, issues, tolerance, collection)
  if (!cacheEnabled) return
  const shapeAfter = objectId === undefined ? undefined : collection.curveShapes.get(objectId)
  nurbsCurveValidationCache.set(raw, {
    path,
    tolerance,
    // 用拷贝：调用方后续 push 的 issue 不能污染缓存。
    issues: issues.slice(issueStart),
    shape: shapeBefore === undefined ? shapeAfter : undefined,
  })
}

/** `validateNurbsCurveObject` 的未缓存实现（见上面的引用缓存说明）。 */
function validateNurbsCurveObjectUncached(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  tolerance: number,
  collection: ObjectCollection,
): void {
  const code: GeoIssueCode = 'geo-nurbs-curve-invalid'
  const degree = readNurbsDegree(raw['degree'], `${path}.degree`, objectId, issues)

  let poleCount: number | undefined
  const parsedPoles: Vec3[] = []
  let polesAllValid = true
  const controlValue = raw['controlPoints']
  if (!Array.isArray(controlValue)) {
    polesAllValid = false
    pushIssue(
      issues,
      code,
      'nurbs-curve.controlPoints 必须是极点坐标数组（Vec3[]；v3 曲线自带坐标）',
      `${path}.controlPoints`,
      objectId,
    )
  } else {
    poleCount = controlValue.length
    if (degree !== undefined && controlValue.length < degree + 1) {
      pushIssue(
        issues,
        code,
        `NURBS 曲线至少需要 degree+1 = ${degree + 1} 个极点（当前 ${controlValue.length} 个）`,
        `${path}.controlPoints`,
        objectId,
      )
    }
    // 极点先按顺序读入；重复检测拆成两步：先 O(p log p) 预判“有没有”，
    // 只有真的存在近重复点时才回退旧的 O(p²) 在线扫描来产出**逐条 issue**。
    // 合法文档（每次写都要校验）走快路径，坏输入仍拿到与旧实现完全一致
    // 的错误码/路径/重复点坐标。
    const parsedPoleIndices: number[] = []
    for (let index = 0; index < controlValue.length; index += 1) {
      const pole = readCurvePoint(
        controlValue[index],
        `${path}.controlPoints[${index}]`,
        code,
        issues,
        objectId,
        `nurbs-curve.controlPoints[${index}]`,
      )
      if (pole === undefined) {
        polesAllValid = false
        continue
      }
      parsedPoles.push(pole)
      parsedPoleIndices.push(index)
    }
    if (hasNearDuplicatePoles(parsedPoles, tolerance)) {
      const seenPoles: Vec3[] = []
      for (let at = 0; at < parsedPoles.length; at += 1) {
        const pole = parsedPoles[at] as Vec3
        const duplicate = seenPoles.find((candidate) => samePoint(candidate, pole, tolerance))
        if (duplicate !== undefined) {
          pushIssue(
            issues,
            code,
            `NURBS 极点 [${duplicate.join(', ')}] 重复；同一极点只能出现一次` +
              '（周期/闭合由 periodic + 首尾重数表达，不是复制首点）',
            `${path}.controlPoints[${parsedPoleIndices[at]}]`,
            objectId,
          )
        } else {
          seenPoles.push(pole)
        }
      }
    }
  }

  const weightsValue = raw['weights']
  let parsedWeights: number[] | undefined
  let weightsInvalid = false
  if (weightsValue !== undefined) {
    if (!Array.isArray(weightsValue)) {
      weightsInvalid = true
      pushIssue(
        issues,
        code,
        'nurbs-curve.weights 必须是正数数组（不给键 = 非有理曲线）',
        `${path}.weights`,
        objectId,
      )
    } else {
      if (poleCount !== undefined && weightsValue.length !== poleCount) {
        weightsInvalid = true
        pushIssue(
          issues,
          code,
          `nurbs-curve.weights 必须与极点等长（极点 ${poleCount} 个，weights ${weightsValue.length} 个）`,
          `${path}.weights`,
          objectId,
        )
      }
      const parsed: number[] = []
      for (let index = 0; index < weightsValue.length; index += 1) {
        const weight: unknown = weightsValue[index]
        if (!isFiniteNumber(weight) || !(weight > 0)) {
          weightsInvalid = true
          pushIssue(
            issues,
            code,
            `nurbs-curve.weights[${index}] 必须是正有限数，实际是 ${String(weight)}；` +
              '0/负数/NaN 会让 OCCT 的有理曲线构造失败',
            `${path}.weights[${index}]`,
            objectId,
          )
        } else {
          parsed.push(weight)
        }
      }
      if (!weightsInvalid) parsedWeights = parsed
    }
  }

  const periodicValue = raw['periodic']
  let periodic: boolean | undefined
  if (typeof periodicValue !== 'boolean') {
    pushIssue(
      issues,
      code,
      'nurbs-curve.periodic 必须是布尔值（周期曲线写 true；不能按数据猜）',
      `${path}.periodic`,
      objectId,
    )
  } else {
    periodic = periodicValue
  }

  const knots = readNurbsNumberArray(
    raw['knots'],
    `${path}.knots`,
    'knots',
    2,
    true,
    objectId,
    issues,
  )

  const multiplicitiesValue = raw['multiplicities']
  let multiplicities: number[] | undefined
  if (!Array.isArray(multiplicitiesValue)) {
    pushIssue(
      issues,
      code,
      'nurbs-curve.multiplicities 必须是正整数数组（与 knots 等长）',
      `${path}.multiplicities`,
      objectId,
    )
  } else {
    if (knots !== undefined && multiplicitiesValue.length !== knots.length) {
      pushIssue(
        issues,
        code,
        `nurbs-curve.multiplicities 必须与 knots 等长（knots ${knots.length} 项，` +
          `multiplicities ${multiplicitiesValue.length} 项）`,
        `${path}.multiplicities`,
        objectId,
      )
    }
    const parsed: number[] = []
    let allValid = true
    for (let index = 0; index < multiplicitiesValue.length; index += 1) {
      const entry: unknown = multiplicitiesValue[index]
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 1) {
        pushIssue(
          issues,
          code,
          `nurbs-curve.multiplicities[${index}] 必须是正整数，实际是 ${String(entry)}`,
          `${path}.multiplicities[${index}]`,
          objectId,
        )
        allValid = false
        continue
      }
      parsed.push(entry)
    }
    if (allValid) multiplicities = parsed
    else multiplicities = undefined
  }

  if (
    degree === undefined ||
    poleCount === undefined ||
    periodic === undefined ||
    knots === undefined ||
    multiplicities === undefined ||
    multiplicities.length !== knots.length ||
    multiplicities.length === 0
  ) {
    return
  }

  // 重数上限：周期首尾 ≤ degree；非周期首尾 ≤ degree+1、内部 ≤ degree（OCCT NbPoles 口径）。
  const lastIndex = multiplicities.length - 1
  for (let index = 0; index < multiplicities.length; index += 1) {
    const multiplicity = multiplicities[index]
    if (multiplicity === undefined) continue
    const isEnd = index === 0 || index === lastIndex
    const limit = periodic ? degree : isEnd ? degree + 1 : degree
    if (multiplicity > limit) {
      pushIssue(
        issues,
        code,
        `nurbs-curve.multiplicities[${index}] = ${multiplicity} 超过上限 ${limit}` +
          `（${isEnd ? '首尾' : '内部'}节点重数：周期曲线不得超过 degree，` +
          `非周期首尾不得超过 degree+1、内部不得超过 degree）`,
        `${path}.multiplicities[${index}]`,
        objectId,
      )
    }
  }

  let total = 0
  for (const multiplicity of multiplicities) total += multiplicity
  if (periodic) {
    const first = multiplicities[0]
    const last = multiplicities[lastIndex]
    if (first !== undefined && last !== undefined && first !== last) {
      pushIssue(
        issues,
        code,
        `周期 NURBS 的首尾节点重数必须相等（首 ${first}，尾 ${last}）：` +
          'OCCT 把周期曲线的首尾节点视为同一个',
        `${path}.multiplicities[${lastIndex}]`,
        objectId,
      )
    }
    if (first !== undefined && total - first !== poleCount) {
      pushIssue(
        issues,
        code,
        `周期 NURBS 的极点/重数不匹配：sum(multiplicities) - multiplicities[0] 应等于极点数 ` +
          `${poleCount}，当前 sum=${total}、multiplicities[0]=${first}` +
          `（差 ${total - first - poleCount}）；请检查是否漏写/多写了节点`,
        `${path}.multiplicities`,
        objectId,
      )
    }
  } else if (total !== poleCount + degree + 1) {
    pushIssue(
      issues,
      code,
      `非周期 NURBS 的极点/重数不匹配：sum(multiplicities) 应等于 poles + degree + 1 = ` +
        `${poleCount + degree + 1}，当前 ${total}` +
        `（差 ${total - (poleCount + degree + 1)}）；请检查是否漏写/多写了节点`,
      `${path}.multiplicities`,
      objectId,
    )
  }

  // 曲面引用所需的闭合/点数信息：曲线字段都解析成功、权/极点形状都对时才登记。
  if (polesAllValid && !weightsInvalid && degree !== undefined && knots !== undefined) {
    const curve: GeoNurbsCurveShape =
      parsedWeights === undefined
        ? {
            kind: 'nurbs-curve',
            degree,
            controlPoints: parsedPoles,
            knots,
            multiplicities,
            periodic,
          }
        : {
            kind: 'nurbs-curve',
            degree,
            controlPoints: parsedPoles,
            weights: parsedWeights,
            knots,
            multiplicities,
            periodic,
          }
    registerCurveShape(collection, objectId, curve, tolerance)
  }
}

/**
 * 登记曲线给曲面引用检查用的结构信息（类型化曲线与 NURBS 共用）。
 *
 * 闭合性以**几何**为准（`curveShapeIsClosed`）；`pointCount`/`vertices` 只在
 * 折线有精确顶点时登记（放样等点数、平面面退化判定）；`curveKind` 是曲线自身
 * 类型，NURBS 在容差内能识别出初等曲线时用识别结果（只用于 offset 白名单）。
 */
function registerCurveShape(
  collection: ObjectCollection,
  objectId: GeoObjectId | undefined,
  curve: GeoCurveShape,
  tolerance: number,
): void {
  if (objectId === undefined || collection.curveShapes.has(objectId)) return
  const info: CurveShapeInfo = { closed: curveShapeIsClosed(curve, tolerance), curveKind: curve.kind }
  if (curve.kind === 'nurbs-curve') {
    const classified = classifyNurbsCurve(curve, tolerance)
    if (classified !== undefined) {
      info.curveKind = classified.kind
      if (classified.kind === 'polyline') {
        info.pointCount = classified.vertices.length
        info.vertices = classified.vertices
      }
    }
  } else if (curve.kind === 'polyline') {
    info.pointCount = curve.vertices.length
    info.vertices = curve.vertices
  }
  collection.curveShapes.set(objectId, info)
}

/** 曲面次数：整数 1..25（OCCT `MaxDegree()`），且必须小于对应方向极点数。 */
function readNurbsSurfaceDegree(
  value: unknown,
  field: 'degreeU' | 'degreeV',
  poleCount: number | undefined,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    pushIssue(
      issues,
      'geo-nurbs-surface-invalid',
      `nurbs-surface.${field} 必须是整数次数（1..${NURBS_MAX_DEGREE}），实际是 ${String(value)}`,
      path,
      objectId,
    )
    return undefined
  }
  if (value < 1 || value > NURBS_MAX_DEGREE) {
    pushIssue(
      issues,
      'geo-nurbs-surface-invalid',
      `nurbs-surface.${field} 必须在 1..${NURBS_MAX_DEGREE} 内（当前 ${value}）`,
      path,
      objectId,
    )
    return undefined
  }
  if (poleCount !== undefined && poleCount < value + 1) {
    pushIssue(
      issues,
      'geo-nurbs-surface-invalid',
      `nurbs-surface.${field}=${value} 要求该方向至少 ${value + 1} 个极点（当前 ${poleCount} 个）`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/**
 * clamped 均匀节点：degree p、极点数 n → 不同节点 0..n-p（共 n-p+1 个），首尾
 * 重数 p+1、中间 1。这是 native `createBsplineSurface` 的节点口径，也是本阶段
 * 文档唯一接受的节点向量（任意节点向量还没有构造入口）。
 */
function clampedUniformKnotsOf(
  poleCount: number,
  degree: number,
): { readonly knots: number[]; readonly multiplicities: number[] } | undefined {
  const distinct = poleCount - degree
  if (!Number.isInteger(distinct) || distinct < 1) return undefined
  const knots: number[] = []
  for (let index = 0; index <= distinct; index += 1) knots.push(index)
  const multiplicities = knots.map((_knot, index) =>
    index === 0 || index === knots.length - 1 ? degree + 1 : 1,
  )
  return { knots, multiplicities }
}

/**
 * 文档级 NURBS 曲面校验（P293）：字段形状 + 与内核 `Geom_BSplineSurface_1` 同口径。
 *
 * 逐项检查：degreeU/V（1..25、小于极点数）、极点网格（矩形、每项 Vec3、行/列
 * 2..64）、weights 形状与正数、knots/mults 严格升序且为正整数、重数上限
 * （首尾 ≤ degree+1、内部 ≤ degree）、**非周期**重数之和 = 极点数 + degree + 1、
 * 以及节点必须是 clamped 均匀节点（本阶段限制，原因见类型注释）。
 *
 * `closedU` / `closedV` 必须显式给布尔值；`true` 时要求首尾极点行/列在容差内
 * 逐点重合——闭合是几何事实，不能只靠一个标志位。
 *
 * 与曲线校验器一样：畸形输入**只报问题、不抛异常**。
 */
function validateNurbsSurfaceObject(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  tolerance: number,
): void {
  const code: GeoIssueCode = 'geo-nurbs-surface-invalid'
  const polesValue = raw['poles']
  let rows: number | undefined
  let columns: number | undefined
  let poles: Vec3[][] | undefined
  if (!Array.isArray(polesValue)) {
    pushIssue(
      issues,
      code,
      'nurbs-surface.poles 必须是极点坐标网格（Vec3[][]；poles[u][v]）',
      `${path}.poles`,
      objectId,
    )
  } else if (polesValue.length < 2) {
    rows = polesValue.length
    pushIssue(
      issues,
      code,
      `nurbs-surface.poles 至少需要 2 行极点（当前 ${polesValue.length} 行）`,
      `${path}.poles`,
      objectId,
    )
  } else if (polesValue.length > 64) {
    rows = polesValue.length
    pushIssue(
      issues,
      code,
      `nurbs-surface.poles 行数不能超过 64（native sidecar 上限；当前 ${polesValue.length} 行）`,
      `${path}.poles`,
      objectId,
    )
  } else {
    rows = polesValue.length
    const parsed: Vec3[][] = []
    let gridValid = true
    for (let u = 0; u < polesValue.length; u += 1) {
      const rowValue: unknown = polesValue[u]
      if (!Array.isArray(rowValue)) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.poles[${u}] 必须是 Vec3 数组（一行极点）`,
          `${path}.poles[${u}]`,
          objectId,
        )
        gridValid = false
        continue
      }
      if (columns === undefined) columns = rowValue.length
      if (rowValue.length < 2) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.poles[${u}] 至少需要 2 个极点（当前 ${rowValue.length} 个）`,
          `${path}.poles[${u}]`,
          objectId,
        )
        gridValid = false
        continue
      }
      if (rowValue.length > 64) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.poles[${u}] 列数不能超过 64（当前 ${rowValue.length} 列）`,
          `${path}.poles[${u}]`,
          objectId,
        )
        gridValid = false
        continue
      }
      if (rowValue.length !== columns) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.poles 必须是矩形网格：第 0 行 ${columns} 个极点，` +
            `第 ${u} 行 ${rowValue.length} 个`,
          `${path}.poles[${u}]`,
          objectId,
        )
        gridValid = false
        continue
      }
      const parsedRow: Vec3[] = []
      for (let v = 0; v < rowValue.length; v += 1) {
        const pole = readCurvePoint(
          rowValue[v],
          `${path}.poles[${u}][${v}]`,
          code,
          issues,
          objectId,
          `nurbs-surface.poles[${u}][${v}]`,
        )
        if (pole === undefined) gridValid = false
        else parsedRow.push(pole)
      }
      parsed.push(parsedRow)
    }
    if (gridValid && parsed.length === rows) poles = parsed
  }

  const degreeU = readNurbsSurfaceDegree(
    raw['degreeU'],
    'degreeU',
    rows,
    `${path}.degreeU`,
    objectId,
    issues,
  )
  const degreeV = readNurbsSurfaceDegree(
    raw['degreeV'],
    'degreeV',
    columns,
    `${path}.degreeV`,
    objectId,
    issues,
  )

  const weightsValue = raw['weights']
  if (weightsValue !== undefined) {
    if (!Array.isArray(weightsValue)) {
      pushIssue(
        issues,
        code,
        'nurbs-surface.weights 必须是正数网格（number[][]；不给键 = 非有理曲面）',
        `${path}.weights`,
        objectId,
      )
    } else {
      if (rows !== undefined && weightsValue.length !== rows) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.weights 行数必须等于极点行数（极点 ${rows} 行，weights ${weightsValue.length} 行）`,
          `${path}.weights`,
          objectId,
        )
      }
      for (let u = 0; u < weightsValue.length; u += 1) {
        const rowValue: unknown = weightsValue[u]
        if (!Array.isArray(rowValue)) {
          pushIssue(
            issues,
            code,
            `nurbs-surface.weights[${u}] 必须是数字数组`,
            `${path}.weights[${u}]`,
            objectId,
          )
          continue
        }
        if (columns !== undefined && rowValue.length !== columns) {
          pushIssue(
            issues,
            code,
            `nurbs-surface.weights[${u}] 列数必须等于极点列数（极点 ${columns} 列，` +
              `weights ${rowValue.length} 列）`,
            `${path}.weights[${u}]`,
            objectId,
          )
        }
        for (let v = 0; v < rowValue.length; v += 1) {
          const weight: unknown = rowValue[v]
          if (!isFiniteNumber(weight) || !(weight > 0)) {
            pushIssue(
              issues,
              code,
              `nurbs-surface.weights[${u}][${v}] 必须是正有限数，实际是 ${String(weight)}；` +
                '0/负数/NaN 会让 OCCT 的有理曲面构造失败',
              `${path}.weights[${u}][${v}]`,
              objectId,
            )
          }
        }
      }
    }
  }

  let closedU: boolean | undefined
  if (typeof raw['closedU'] !== 'boolean') {
    pushIssue(
      issues,
      code,
      'nurbs-surface.closedU 必须是布尔值（不闭合写 false；不能按极点猜）',
      `${path}.closedU`,
      objectId,
    )
  } else {
    closedU = raw['closedU']
  }
  let closedV: boolean | undefined
  if (typeof raw['closedV'] !== 'boolean') {
    pushIssue(
      issues,
      code,
      'nurbs-surface.closedV 必须是布尔值（不闭合写 false；不能按极点猜）',
      `${path}.closedV`,
      objectId,
    )
  } else {
    closedV = raw['closedV']
  }

  // 节点/重数：U、V 各一遍，检查形状 + 与极点数/次数的求和口径 + clamped 均匀。
  const readKnots = (
    direction: 'U' | 'V',
    poleCount: number | undefined,
    degree: number | undefined,
  ): void => {
    const knotField = `knots${direction}`
    const multField = `multiplicities${direction}`
    const knots = readNurbsNumberArray(
      raw[knotField],
      `${path}.${knotField}`,
      knotField,
      2,
      true,
      objectId,
      issues,
      'geo-nurbs-surface-invalid',
      'nurbs-surface',
    )
    const multsValue = raw[multField]
    let multiplicities: number[] | undefined
    if (!Array.isArray(multsValue)) {
      pushIssue(
        issues,
        code,
        `nurbs-surface.${multField} 必须是正整数数组（与 ${knotField} 等长）`,
        `${path}.${multField}`,
        objectId,
      )
    } else {
      if (knots !== undefined && multsValue.length !== knots.length) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.${multField} 必须与 ${knotField} 等长（${knotField} ${knots.length} 项，` +
            `${multField} ${multsValue.length} 项）`,
          `${path}.${multField}`,
          objectId,
        )
      }
      const parsed: number[] = []
      let valid = true
      for (let index = 0; index < multsValue.length; index += 1) {
        const entry: unknown = multsValue[index]
        if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 1) {
          pushIssue(
            issues,
            code,
            `nurbs-surface.${multField}[${index}] 必须是正整数，实际是 ${String(entry)}`,
            `${path}.${multField}[${index}]`,
            objectId,
          )
          valid = false
          continue
        }
        parsed.push(entry)
      }
      if (valid) multiplicities = parsed
    }
    if (
      knots === undefined ||
      multiplicities === undefined ||
      knots.length !== multiplicities.length ||
      multiplicities.length === 0 ||
      poleCount === undefined ||
      degree === undefined
    ) {
      return
    }
    const lastIndex = multiplicities.length - 1
    for (let index = 0; index < multiplicities.length; index += 1) {
      const multiplicity = multiplicities[index]
      if (multiplicity === undefined) continue
      const isEnd = index === 0 || index === lastIndex
      const limit = isEnd ? degree + 1 : degree
      if (multiplicity > limit) {
        pushIssue(
          issues,
          code,
          `nurbs-surface.${multField}[${index}] = ${multiplicity} 超过上限 ${limit}` +
            `（${isEnd ? '首尾' : '内部'}节点重数：首尾不得超过 degree+1、内部不得超过 degree）`,
          `${path}.${multField}[${index}]`,
          objectId,
        )
      }
    }
    let total = 0
    for (const multiplicity of multiplicities) total += multiplicity
    if (total !== poleCount + degree + 1) {
      pushIssue(
        issues,
        code,
        `非周期 NURBS 曲面的 ${direction} 方向极点/重数不匹配：` +
          `sum(${multField}) 应等于 极点${direction === 'U' ? '行' : '列'}数 + degree${direction} + 1 = ` +
          `${poleCount + degree + 1}，当前 ${total}（差 ${total - (poleCount + degree + 1)}）`,
        `${path}.${multField}`,
        objectId,
      )
      return
    }
    const expected = clampedUniformKnotsOf(poleCount, degree)
    if (expected === undefined) return
    const sameKnots =
      knots.length === expected.knots.length &&
      knots.every((knot, index) => Math.abs(knot - (expected.knots[index] ?? NaN)) < 1e-12)
    const sameMults =
      multiplicities.length === expected.multiplicities.length &&
      multiplicities.every((entry, index) => entry === expected.multiplicities[index])
    if (!sameKnots || !sameMults) {
      pushIssue(
        issues,
        code,
        `nurbs-surface.${direction} 方向只支持 clamped 均匀节点：` +
          `应为 knots=[${expected.knots.join(', ')}]、mults=[${expected.multiplicities.join(', ')}]，` +
          `实际 knots=[${knots.join(', ')}]、mults=[${multiplicities.join(', ')}]；` +
          '任意节点向量与节点插入/删除明确未做（见 docs/p293-nurbs-surface.md）',
        `${path}.${knotField}`,
        objectId,
      )
    }
  }
  readKnots('U', rows, degreeU)
  readKnots('V', columns, degreeV)

  // 闭合标志必须与极点一致（首尾行/列逐点重合）。
  if (poles !== undefined && rows !== undefined && columns !== undefined) {
    if (closedU === true) {
      for (let v = 0; v < columns; v += 1) {
        const first = poles[0]?.[v]
        const last = poles[rows - 1]?.[v]
        if (first === undefined || last === undefined) continue
        if (!samePoint(first, last, tolerance)) {
          pushIssue(
            issues,
            code,
            `nurbs-surface.closedU=true 要求第 0 行与第 ${rows - 1} 行极点重合，` +
              `但 poles[0][${v}] 与 poles[${rows - 1}][${v}] 相距 ` +
              `${distance(first, last).toPrecision(6)} m（容差 ${tolerance}）`,
            `${path}.poles[${rows - 1}][${v}]`,
            objectId,
          )
        }
      }
    }
    if (closedV === true) {
      for (let u = 0; u < rows; u += 1) {
        const first = poles[u]?.[0]
        const last = poles[u]?.[columns - 1]
        if (first === undefined || last === undefined) continue
        if (!samePoint(first, last, tolerance)) {
          pushIssue(
            issues,
            code,
            `nurbs-surface.closedV=true 要求第 0 列与第 ${columns - 1} 列极点重合，` +
              `但 poles[${u}][0] 与 poles[${u}][${columns - 1}] 相距 ` +
              `${distance(first, last).toPrecision(6)} m（容差 ${tolerance}）`,
            `${path}.poles[${u}][${columns - 1}]`,
            objectId,
          )
        }
      }
    }
  }
}

/** source 类型不符时的可操作文案：曲线统一后只有 nurbs/trimmed/offset 可内核化。 */
function curveSourceKindMessage(
  label: string,
  source: GeoObjectId,
  kind: GeoObjectKind,
): string {
  return (
    `${label} 的 source ${source} 是 ${kind}，不是可内核化的曲线；` +
    `只能引用 ${KERNEL_CURVE_KINDS.join(' / ')}`
  )
}

/** 网格计数（vertexCount / triangleCount）：非负整数，否则报 geo-mesh-invalid。 */
function readMeshCount(
  value: unknown,
  label: string,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `${label} 必须是大于等于 0 的整数，实际是 ${String(value)}`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/** base64 字段必须是字符串；是否真能解码由 {@link decodeMeshBytes} 判断。 */
function readMeshBase64Field(
  value: unknown,
  label: string,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): string | undefined {
  if (typeof value !== 'string') {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `${label} 必须是 base64 字符串，实际是 ${typeof value}`,
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/**
 * 解码一份网格 base64；解不开或字节长度不是 4 的倍数时报 `geo-mesh-invalid`。
 *
 * 刻意不让非法字符被“跳过”：Node 的 `Buffer.from(..., 'base64')` 会静默忽略
 * 非法字符，直接用它会让一份坏文档解出一个看似合法的小网格。
 */
function decodeMeshBytes(
  text: string,
  label: string,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): Uint8Array | undefined {
  const bytes = decodeBase64(text)
  if (bytes === undefined) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `${label} 不是合法 base64（只接受标准字母表，可选 '=' padding，不能有空白/换行）`,
      path,
      objectId,
    )
    return undefined
  }
  if (bytes.byteLength % 4 !== 0) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `${label} 解码后 ${bytes.byteLength} 字节，不是 4 的倍数（Float32/Uint32 按 4 字节对齐）`,
      path,
      objectId,
    )
    return undefined
  }
  return bytes
}

/** 多重曲面的 Vec3 字段（边折线点）：只校验形状，不要求非零。 */
function readPolySurfacePoint(
  value: unknown,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): Vec3 | undefined {
  if (!isVec3(value)) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      '点必须是三个有限数字组成的 [x,y,z]（米）',
      path,
      objectId,
    )
    return undefined
  }
  return value
}

/**
 * 中性 B-Rep 文档对象校验（M1-B2）。
 *
 * 复用 `@building-in-one/bio-geom` 的结构校验（surfaces/curves/trims/... 的
 * 索引、NURBS 结点/权重、环闭合、shell 覆盖），再补文档层约束：
 *  - `topologyComplete` 必须与 `brep.flags.topologyComplete` 一致；
 *  - `bounds` 必须是有限且 min ≤ max 的包围盒；
 *  - 可选 `mesh.positions/indices` 的计数/索引/范围自洽，且顶点必须落在
 *    `bounds` 内（bounds 是控制点凸包上界，三角化网格不会越界）。
 *
 * 对畸形输入只报问题、不抛异常；几何求值（trim 是否真在曲面上）不做。
 */
function validateBrepObject(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): void {
  const brepValue = raw['brep']
  if (!isRecord(brepValue)) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      'brep 必须是中性 B-Rep 对象（surfaces/curves/trims/loops/faces/...）',
      `${path}.brep`,
      objectId,
    )
    return
  }
  for (const issue of validateBrep(brepValue)) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      `${issue.code}：${issue.message}`,
      `${path}.brep.${issue.path}`,
      objectId,
    )
  }

  const topologyComplete = raw['topologyComplete']
  const flagsValue = brepValue['flags']
  const flagTopology =
    isRecord(flagsValue) && typeof flagsValue['topologyComplete'] === 'boolean'
      ? flagsValue['topologyComplete']
      : undefined
  if (typeof topologyComplete !== 'boolean') {
    pushIssue(
      issues,
      'geo-brep-invalid',
      'topologyComplete 必须是布尔值（与 brep.flags.topologyComplete 一致）',
      `${path}.topologyComplete`,
      objectId,
    )
  } else if (flagTopology !== undefined && topologyComplete !== flagTopology) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      `topologyComplete=${topologyComplete} 与 brep.flags.topologyComplete=${flagTopology} 不一致；` +
        '两处必须表达同一事实（完整拓扑 = true）',
      `${path}.topologyComplete`,
      objectId,
    )
  }

  const bounds = readBrepBounds(raw['bounds'], `${path}.bounds`, objectId, issues)
  if (bounds !== undefined) {
    readBrepMesh(raw['mesh'], `${path}.mesh`, objectId, issues, bounds)
  } else {
    // bounds 坏了也要继续检查 mesh（否则手改坏文档会少报一类问题）。
    readBrepMesh(raw['mesh'], `${path}.mesh`, objectId, issues, undefined)
  }
}

function readBrepBounds(
  value: unknown,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): { min: Vec3; max: Vec3 } | undefined {
  if (!isRecord(value)) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      'bounds 必须是 {min:[x,y,z], max:[x,y,z]} 包围盒（米）',
      path,
      objectId,
    )
    return undefined
  }
  const min = value['min']
  const max = value['max']
  if (!isVec3(min) || !isVec3(max)) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      'bounds.min / bounds.max 必须是三个有限数字组成的坐标',
      path,
      objectId,
    )
    return undefined
  }
  let ordered = true
  for (const axis of [0, 1, 2] as const) {
    if (min[axis] > max[axis]) ordered = false
  }
  if (!ordered) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      `bounds.min 不能大于 bounds.max（min=${JSON.stringify(min)}, max=${JSON.stringify(max)}）`,
      path,
      objectId,
    )
    return undefined
  }
  return { min, max }
}

function readBrepMesh(
  value: unknown,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  bounds: { min: Vec3; max: Vec3 } | undefined,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-brep-invalid', 'mesh 必须是 {positions, indices} 对象', path, objectId)
    return
  }
  const positions = value['positions']
  const indices = value['indices']
  if (!Array.isArray(positions)) {
    pushIssue(issues, 'geo-brep-invalid', 'mesh.positions 必须是数字数组（x,y,z 连续）', `${path}.positions`, objectId)
    return
  }
  if (positions.length % 3 !== 0) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      `mesh.positions 长度 ${positions.length} 不是 3 的倍数（顶点数 = 长度/3）`,
      `${path}.positions`,
      objectId,
    )
    return
  }
  const vertexCount = positions.length / 3
  for (let index = 0; index < positions.length; index += 1) {
    if (!isFiniteNumber(positions[index])) {
      pushIssue(issues, 'geo-brep-invalid', `mesh.positions[${index}] 必须是有限数字`, `${path}.positions[${index}]`, objectId)
      return
    }
  }
  if (!Array.isArray(indices)) {
    pushIssue(issues, 'geo-brep-invalid', 'mesh.indices 必须是数字数组（每 3 个一三角）', `${path}.indices`, objectId)
    return
  }
  if (indices.length % 3 !== 0) {
    pushIssue(
      issues,
      'geo-brep-invalid',
      `mesh.indices 长度 ${indices.length} 不是 3 的倍数（三角形数 = 长度/3）`,
      `${path}.indices`,
      objectId,
    )
    return
  }
  for (let index = 0; index < indices.length; index += 1) {
    const triangleIndex = indices[index]
    if (!Number.isInteger(triangleIndex) || triangleIndex < 0 || triangleIndex >= vertexCount) {
      pushIssue(
        issues,
        'geo-brep-invalid',
        `mesh.indices[${index}]=${String(triangleIndex)} 越界（顶点数 ${vertexCount}）`,
        `${path}.indices[${index}]`,
        objectId,
      )
      return
    }
  }
  if (bounds === undefined) return
  // 网格顶点必须落在保守包围盒内：越界说明 mesh 与 brep/bounds 不是同一份几何。
  const epsilon = 1e-6
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    for (const axis of [0, 1, 2] as const) {
      const coordinate = positions[vertex * 3 + axis]
      if (coordinate === undefined) continue
      if (coordinate < bounds.min[axis] - epsilon || coordinate > bounds.max[axis] + epsilon) {
        pushIssue(
          issues,
          'geo-brep-invalid',
          `mesh 顶点 ${vertex} 的坐标超出 bounds（坐标 ${coordinate}，bounds ` +
            `[${bounds.min[axis]}, ${bounds.max[axis]}]）；mesh 与 brep/bounds 不是同一份几何`,
          `${path}.positions[${vertex * 3 + axis}]`,
          objectId,
        )
        return
      }
    }
  }
}

/**
 * 多重曲面校验（P259）：BRep 字节/拓扑/显示网格/包围盒逐项检查。
 *
 * BRep 是**不可解释的二进制快照**：文档层只能校验"是可解码的非空 base64、
 * 不超过上限"，几何有效性以内核 `valid` 字段与 restore 结果为准。拓扑/网格
 * 是文档层可完全校验的部分，坏字段直接报可定位的 issue，不静默丢弃。
 */
function validatePolySurfaceObject(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
  collection: ObjectCollection,
): void {
  const sourcesValue = raw['sources']
  const sources: GeoObjectId[] = []
  if (!Array.isArray(sourcesValue)) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.sources 必须是曲面 id 数组（可为空；从 BRep 快照恢复时没有来源）',
      `${path}.sources`,
      objectId,
    )
  } else {
    const seen = new Set<GeoObjectId>()
    for (let index = 0; index < sourcesValue.length; index += 1) {
      const ref = readRef(sourcesValue[index], `${path}.sources[${index}]`, issues, objectId)
      if (ref === undefined) continue
      if (ref === objectId) {
        pushIssue(
          issues,
          'geo-polysurface-invalid',
          `多重曲面 ${String(objectId)} 不能把自己作为来源（会形成自引用环）`,
          `${path}.sources[${index}]`,
          objectId,
        )
        continue
      }
      if (seen.has(ref)) {
        pushIssue(
          issues,
          'geo-polysurface-invalid',
          `polysurface.sources 里 ${ref} 重复；同一个来源只记录一次`,
          `${path}.sources[${index}]`,
          objectId,
        )
        continue
      }
      seen.add(ref)
      collection.surfaceRefChecks.push({
        ref,
        path: `${path}.sources[${index}]`,
        objectId,
        code: 'geo-polysurface-invalid',
        label: `多重曲面来源[${index}]`,
      })
      sources.push(ref)
    }
    if (sources.length > 0 && objectId !== undefined && !collection.surfaceSourceLinks.has(objectId)) {
      collection.surfaceSourceLinks.set(objectId, {
        refs: sources,
        path: `${path}.sources`,
        code: 'geo-polysurface-invalid',
      })
    }
  }

  // 精确几何快照：`{codec, dataBase64}`。旧文档的裸 `brepBase64` **明确拒绝**，
  // 不做"没有 codec 就当 occt-brep@1"的隐式迁移（那正是本契约要拆掉的约定）。
  const brepValue = raw['brep']
  if (brepValue === undefined) {
    const legacy = raw['brepBase64'] !== undefined
    pushIssue(
      issues,
      'solid-import-failed',
      legacy
        ? 'polysurface.brep 缺失：旧版文档只有 brepBase64，没有 codec；本版本不做隐式迁移，' +
            '请用内核重新捕获（codec + dataBase64）后写回'
        : 'polysurface.brep 必须是 {codec, dataBase64} 对象（B-rep 快照）',
      `${path}.brep`,
      objectId,
    )
  } else if (!isRecord(brepValue)) {
    pushIssue(
      issues,
      'solid-import-failed',
      'polysurface.brep 必须是 {codec, dataBase64} 对象',
      `${path}.brep`,
      objectId,
    )
  } else {
    const codec = brepValue['codec']
    if (codec === undefined) {
      pushIssue(
        issues,
        'solid-import-failed',
        `polysurface.brep 缺少 codec（可选 ${GEO_POLYSURFACE_BREP_CODECS.join(' / ')}）；` +
          '旧快照不做隐式迁移',
        `${path}.brep.codec`,
        objectId,
      )
    } else if (
      typeof codec !== 'string' ||
      !(GEO_POLYSURFACE_BREP_CODECS as readonly string[]).includes(codec)
    ) {
      pushIssue(
        issues,
        'solid-import-failed',
        `polysurface.brep.codec=${String(codec)} 不是已知的 B-rep codec（可选 ` +
          `${GEO_POLYSURFACE_BREP_CODECS.join(' / ')}）`,
        `${path}.brep.codec`,
        objectId,
      )
    }
    const dataValue = brepValue['dataBase64']
    if (typeof dataValue !== 'string' || dataValue.length === 0) {
      pushIssue(
        issues,
        'solid-import-failed',
        'polysurface.brep.dataBase64 必须是非空字符串（B-rep 快照字节的 base64）',
        `${path}.brep.dataBase64`,
        objectId,
      )
    } else {
      const bytes = decodeBase64(dataValue)
      if (bytes === undefined) {
        pushIssue(
          issues,
          'solid-import-failed',
          'polysurface.brep.dataBase64 不是合法 base64（只接受标准字母表，可选 = padding，不能有空白）',
          `${path}.brep.dataBase64`,
          objectId,
        )
      } else if (bytes.byteLength === 0) {
        pushIssue(
          issues,
          'solid-import-failed',
          'polysurface.brep.dataBase64 解码后为空；B-rep 快照不能是 0 字节',
          `${path}.brep.dataBase64`,
          objectId,
        )
      } else if (bytes.byteLength > GEO_POLYSURFACE_MAX_BREP_BYTES) {
        pushIssue(
          issues,
          'geo-polysurface-too-large',
          `polysurface.brep.dataBase64 解码后 ${bytes.byteLength} 字节超过上限 ` +
            `${GEO_POLYSURFACE_MAX_BREP_BYTES} 字节；请拆分或改用来源历史对象（joined-surface）`,
          `${path}.brep.dataBase64`,
          objectId,
        )
      }
    }
  }

  const topologyValue = raw['topology']
  let faceCount: number | undefined
  /**
   * 逐面 triangleCount 之和；只有**每一张面都给了**计数时才有意义。
   *
   * undefined = 这是 P259 旧对象（或半份数据），不校验面/三角形总数；否则必须
   * 与 `mesh.triangleCount` 一致，否则按计数前缀和做的面选择会指到别的面上。
   */
  let mappedTriangleTotal: number | undefined
  if (!isRecord(topologyValue)) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.topology 必须是 {solid, faces, edges} 对象',
      `${path}.topology`,
      objectId,
    )
  } else {
    if (typeof topologyValue['solid'] !== 'boolean') {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        'polysurface.topology.solid 必须是布尔值（内核判定是否封闭实体）',
        `${path}.topology.solid`,
        objectId,
      )
    }
    const facesValue = topologyValue['faces']
    if (!Array.isArray(facesValue) || facesValue.length === 0) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        'polysurface.topology.faces 必须是非空数组（至少 1 张面）',
        `${path}.topology.faces`,
        objectId,
      )
    } else {
      faceCount = facesValue.length
      mappedTriangleTotal = 0
      for (let index = 0; index < facesValue.length; index += 1) {
        const face = facesValue[index]
        if (!isRecord(face) || !isFiniteNumber(face['area']) || face['area'] < 0) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `topology.faces[${index}].area 必须是大于等于 0 的有限数`,
            `${path}.topology.faces[${index}].area`,
            objectId,
          )
        }
        // P261 逐面三角形计数（可选；P259 旧对象没有）：面/三角形映射要靠它。
        const triangleCountValue = isRecord(face) ? face['triangleCount'] : undefined
        if (triangleCountValue !== undefined) {
          if (
            !Number.isInteger(triangleCountValue) ||
            (triangleCountValue as number) < 0
          ) {
            pushIssue(
              issues,
              'geo-polysurface-invalid',
              `topology.faces[${index}].triangleCount 必须是非负整数（当前 ${String(triangleCountValue)}）`,
              `${path}.topology.faces[${index}].triangleCount`,
              objectId,
            )
          } else {
            mappedTriangleTotal = (mappedTriangleTotal ?? 0) + (triangleCountValue as number)
          }
        } else {
          mappedTriangleTotal = undefined
        }
      }
    }

    const edgesValue = topologyValue['edges']
    if (!Array.isArray(edgesValue)) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        'polysurface.topology.edges 必须是边数组',
        `${path}.topology.edges`,
        objectId,
      )
    } else {
      let totalPoints = 0
      for (let index = 0; index < edgesValue.length; index += 1) {
        const edge = edgesValue[index]
        if (!isRecord(edge)) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `topology.edges[${index}] 必须是 {points, faceIndices} 对象`,
            `${path}.topology.edges[${index}]`,
            objectId,
          )
          continue
        }
        const pointsValue = edge['points']
        if (!Array.isArray(pointsValue) || pointsValue.length < 2) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `topology.edges[${index}].points 至少需要 2 个点（当前 ` +
              `${Array.isArray(pointsValue) ? pointsValue.length : '非数组'}）`,
            `${path}.topology.edges[${index}].points`,
            objectId,
          )
        } else {
          totalPoints += pointsValue.length
          if (totalPoints > GEO_POLYSURFACE_MAX_EDGE_POINTS) {
            pushIssue(
              issues,
              'geo-polysurface-too-large',
              `topology 边折线总点数超过上限 ${GEO_POLYSURFACE_MAX_EDGE_POINTS}；` +
                '请降低捕获精度或拆分对象',
              `${path}.topology.edges`,
              objectId,
            )
            break
          }
          for (let pointIndex = 0; pointIndex < pointsValue.length; pointIndex += 1) {
            readPolySurfacePoint(
              pointsValue[pointIndex],
              `${path}.topology.edges[${index}].points[${pointIndex}]`,
              objectId,
              issues,
            )
          }
        }
        const facesField = edge['faceIndices']
        if (!Array.isArray(facesField)) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `topology.edges[${index}].faceIndices 必须是面索引数组`,
            `${path}.topology.edges[${index}].faceIndices`,
            objectId,
          )
          continue
        }
        for (let faceIndex = 0; faceIndex < facesField.length; faceIndex += 1) {
          const value = facesField[faceIndex]
          if (
            !Number.isInteger(value) ||
            (faceCount !== undefined && (value < 0 || value >= faceCount))
          ) {
            pushIssue(
              issues,
              'geo-polysurface-invalid',
              `topology.edges[${index}].faceIndices[${faceIndex}] 必须是 [0, ` +
                `${faceCount ?? '?'}) 的整数（实际 ${String(value)}）`,
              `${path}.topology.edges[${index}].faceIndices[${faceIndex}]`,
              objectId,
            )
          }
        }
      }
    }
  }

  const meshValue = raw['mesh']
  if (!isRecord(meshValue)) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.mesh 必须是 {positionsBase64, indicesBase64, triangleCount, vertexCount} 对象',
      `${path}.mesh`,
      objectId,
    )
  } else {
    // 复用网格契约（base64/计数/索引/上限），错误码仍是 geo-mesh-*：它确实是
    // 一份网格，只是嵌在多重曲面里。
    validateMeshObject(meshValue, `${path}.mesh`, objectId, issues)
    // 面三角形计数必须铺满整份显示网格：前缀和一旦对不上，点中的三角形就会
    // 被算到相邻面上，选择/提取都会指错对象。
    const meshTriangles = meshValue['triangleCount']
    if (
      mappedTriangleTotal !== undefined &&
      Number.isInteger(meshTriangles) &&
      mappedTriangleTotal !== (meshTriangles as number)
    ) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        `topology.faces 的 triangleCount 之和 ${mappedTriangleTotal} 与 ` +
          `mesh.triangleCount ${String(meshTriangles)} 不一致；面/三角形映射会指错面`,
        `${path}.topology.faces`,
        objectId,
      )
    }
  }

  const area = raw['area']
  if (!isFiniteNumber(area) || area < 0) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      `polysurface.area 必须是大于等于 0 的有限数（m²，当前 ${String(area)}）`,
      `${path}.area`,
      objectId,
    )
  }
  const boundsValue = raw['bounds']
  if (!isRecord(boundsValue) || !isVec3(boundsValue['min']) || !isVec3(boundsValue['max'])) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.bounds 必须是 {min:[x,y,z], max:[x,y,z]} 的有限包围盒（m）',
      `${path}.bounds`,
      objectId,
    )
  } else {
    const min = boundsValue['min'] as Vec3
    const max = boundsValue['max'] as Vec3
    if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        `polysurface.bounds 的 min 不能大于 max（当前 min=[${min.join(', ')}]、max=[${max.join(', ')}]）`,
        `${path}.bounds`,
        objectId,
      )
    }
  }
  if (typeof raw['valid'] !== 'boolean') {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.valid 必须是布尔值（BRepCheck_Analyzer 的结果）',
      `${path}.valid`,
      objectId,
    )
  }

  // P261 逐面颜色覆盖：key 是 [0, faceCount) 的十进制面号，value 是 #RRGGBB。
  // 缺省 = 没有覆盖（旧对象/未设置），合法；空对象 = 全部恢复对象色。
  const faceColorsValue = raw['faceColors']
  if (faceColorsValue !== undefined) {
    if (!isRecord(faceColorsValue)) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        'polysurface.faceColors 必须是 {面号: #RRGGBB} 对象（缺省 = 不覆盖）',
        `${path}.faceColors`,
        objectId,
      )
    } else {
      for (const [key, value] of Object.entries(faceColorsValue)) {
        const faceIndex = /^\d+$/.test(key) ? Number.parseInt(key, 10) : -1
        if (
          faceIndex < 0 ||
          (faceCount !== undefined && faceIndex >= faceCount) ||
          !Number.isSafeInteger(faceIndex)
        ) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `faceColors 的键 ${key} 必须是 [0, ${faceCount ?? '?'}) 的面号（十进制字符串）`,
            `${path}.faceColors.${key}`,
            objectId,
          )
          continue
        }
        if (typeof value !== 'string' || !LAYER_COLOR_PATTERN.test(value)) {
          pushIssue(
            issues,
            'geo-polysurface-invalid',
            `faceColors[${key}] 必须是 #RRGGBB 颜色（当前 ${String(value)}）`,
            `${path}.faceColors.${key}`,
            objectId,
          )
        }
      }
    }
  }

  readPolySurfaceEditHistory(raw['editHistory'], `${path}.editHistory`, issues, objectId)
}

/** `editHistory[].op` 的取值（校验与错误文案共用，防止拼错被静默接受）。 */
const POLYSURFACE_EDIT_OPS = ['split', 'extract', 'explode'] as const

/** `editHistory` 上限：每一步都是一次真实编辑，超过通常是坏文档/脚本爆炸。 */
const POLYSURFACE_MAX_EDIT_STEPS = 32

/**
 * 面级编辑溯源校验（P266）：畸形输入只报 issue，不抛。
 *
 * 刻意**不**校验 `sourceId` 是否仍存在，也不把它登记成引用：这是溯源记录，
 * Split/Explode 在同一个事务里删掉原对象是正常语义（见
 * {@link GeoPolySurfaceEditStep}）。校验只保证"能被面板/脚本安全读取"的形状：
 * 数组、已知 op、非空 sourceId、faces 是非负整数数组且不含重复。
 */
function readPolySurfaceEditHistory(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      'polysurface.editHistory 必须是编辑步骤数组（缺省 = 没有面级编辑溯源）',
      path,
      objectId,
    )
    return
  }
  if (value.length > POLYSURFACE_MAX_EDIT_STEPS) {
    pushIssue(
      issues,
      'geo-polysurface-invalid',
      `polysurface.editHistory 最多 ${POLYSURFACE_MAX_EDIT_STEPS} 步（当前 ${value.length} 步）；` +
        '更长的链通常意味着文档被脚本写坏',
      path,
      objectId,
    )
  }
  for (let index = 0; index < value.length; index += 1) {
    const stepPath = `${path}[${index}]`
    const step = value[index]
    if (!isRecord(step)) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        `editHistory[${index}] 必须是 {op, sourceId, faces?} 对象`,
        stepPath,
        objectId,
      )
      continue
    }
    const op = step['op']
    if (typeof op !== 'string' || !(POLYSURFACE_EDIT_OPS as readonly string[]).includes(op)) {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        `editHistory[${index}].op 必须是 ${POLYSURFACE_EDIT_OPS.join(' / ')} 之一（当前 ${String(op)}）`,
        `${stepPath}.op`,
        objectId,
      )
    }
    const sourceId = step['sourceId']
    if (typeof sourceId !== 'string' || sourceId.trim() === '') {
      pushIssue(
        issues,
        'geo-polysurface-invalid',
        `editHistory[${index}].sourceId 必须是非空对象 id（派生来源）`,
        `${stepPath}.sourceId`,
        objectId,
      )
    }
    const faces = step['faces']
    if (faces !== undefined) {
      if (!Array.isArray(faces)) {
        pushIssue(
          issues,
          'geo-polysurface-invalid',
          `editHistory[${index}].faces 必须是面号数组（0 基）`,
          `${stepPath}.faces`,
          objectId,
        )
      } else {
        const seen = new Set<number>()
        for (let faceIndex = 0; faceIndex < faces.length; faceIndex += 1) {
          const face = faces[faceIndex]
          if (typeof face !== 'number' || !Number.isSafeInteger(face) || face < 0) {
            pushIssue(
              issues,
              'geo-polysurface-invalid',
              `editHistory[${index}].faces[${faceIndex}] 必须是非负整数面号（当前 ${String(face)}）`,
              `${stepPath}.faces[${faceIndex}]`,
              objectId,
            )
            continue
          }
          if (seen.has(face)) {
            pushIssue(
              issues,
              'geo-polysurface-invalid',
              `editHistory[${index}].faces 里 ${face} 重复；同一张面只记录一次`,
              `${stepPath}.faces[${faceIndex}]`,
              objectId,
            )
            continue
          }
          seen.add(face)
        }
      }
    }
  }
}

/**
 * 扫一段小端 Float32 字节，返回第一个非有限数的下标与值（P322）。
 *
 * 数据量已由 `GEO_MESH_MAX_BYTES` 封顶（16 MB → 最多 4M 个 float），一次线性
 * 扫描是常数级成本；命中即停，不收集全部坏值。
 */
function firstNonFiniteFloat32(
  bytes: Uint8Array,
): { readonly index: number; readonly value: string } | undefined {
  const count = Math.floor(bytes.byteLength / 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index += 1) {
    const value = view.getFloat32(index * 4, true)
    if (!Number.isFinite(value)) {
      return { index, value: String(value) }
    }
  }
  return undefined
}

/**
 * 网格对象校验（畸形输入不抛）。
 *
 * 逐项检查：base64 可解码 + 4 字节对齐、计数是非负整数、positions 长度 =
 * vertexCount*3、indices 长度 = triangleCount*3 且每个索引 < vertexCount、
 * normals 长度 = vertexCount*3、三份解码字节合计 ≤ 16 MB。
 * 上限命中后提前返回：超大网格再逐索引扫描只会放大内存/CPU 代价。
 */
function validateMeshObject(
  raw: Record<string, unknown>,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): void {
  const vertexCount = readMeshCount(
    raw['vertexCount'],
    'mesh.vertexCount',
    `${path}.vertexCount`,
    issues,
    objectId,
  )
  const triangleCount = readMeshCount(
    raw['triangleCount'],
    'mesh.triangleCount',
    `${path}.triangleCount`,
    issues,
    objectId,
  )
  const positionsText = readMeshBase64Field(
    raw['positionsBase64'],
    'mesh.positionsBase64',
    `${path}.positionsBase64`,
    issues,
    objectId,
  )
  const indicesText = readMeshBase64Field(
    raw['indicesBase64'],
    'mesh.indicesBase64',
    `${path}.indicesBase64`,
    issues,
    objectId,
  )
  let normalsText: string | undefined
  if (raw['normalsBase64'] !== undefined) {
    normalsText = readMeshBase64Field(
      raw['normalsBase64'],
      'mesh.normalsBase64',
      `${path}.normalsBase64`,
      issues,
      objectId,
    )
  }

  const positionsBytes =
    positionsText === undefined
      ? undefined
      : decodeMeshBytes(
          positionsText,
          'mesh.positionsBase64',
          `${path}.positionsBase64`,
          issues,
          objectId,
        )
  const indicesBytes =
    indicesText === undefined
      ? undefined
      : decodeMeshBytes(
          indicesText,
          'mesh.indicesBase64',
          `${path}.indicesBase64`,
          issues,
          objectId,
        )
  const normalsBytes =
    normalsText === undefined
      ? undefined
      : decodeMeshBytes(
          normalsText,
          'mesh.normalsBase64',
          `${path}.normalsBase64`,
          issues,
          objectId,
        )

  let quadFaceCount: number | undefined
  let quadQuadCount: number | undefined
  let quadOffsetsBytes: Uint8Array | undefined
  let quadVerticesBytes: Uint8Array | undefined
  if (raw['quad'] !== undefined) {
    if (!isRecord(raw['quad'])) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        'mesh.quad 必须是 {faceOffsetsBase64, faceVerticesBase64, faceCount, quadCount} 对象',
        `${path}.quad`,
        objectId,
      )
    } else {
      const quad = raw['quad']
      quadFaceCount = readMeshCount(
        quad['faceCount'],
        'mesh.quad.faceCount',
        `${path}.quad.faceCount`,
        issues,
        objectId,
      )
      quadQuadCount = readMeshCount(
        quad['quadCount'],
        'mesh.quad.quadCount',
        `${path}.quad.quadCount`,
        issues,
        objectId,
      )
      const offsetsText = readMeshBase64Field(
        quad['faceOffsetsBase64'],
        'mesh.quad.faceOffsetsBase64',
        `${path}.quad.faceOffsetsBase64`,
        issues,
        objectId,
      )
      const verticesText = readMeshBase64Field(
        quad['faceVerticesBase64'],
        'mesh.quad.faceVerticesBase64',
        `${path}.quad.faceVerticesBase64`,
        issues,
        objectId,
      )
      if (offsetsText !== undefined) {
        quadOffsetsBytes = decodeMeshBytes(
          offsetsText,
          'mesh.quad.faceOffsetsBase64',
          `${path}.quad.faceOffsetsBase64`,
          issues,
          objectId,
        )
      }
      if (verticesText !== undefined) {
        quadVerticesBytes = decodeMeshBytes(
          verticesText,
          'mesh.quad.faceVerticesBase64',
          `${path}.quad.faceVerticesBase64`,
          issues,
          objectId,
        )
      }
    }
  }

  let polyFaceCount: number | undefined
  let polyQuadCount: number | undefined
  let polyNGonCount: number | undefined
  let polyTriCacheHash: string | undefined
  let polyOffsetsBytes: Uint8Array | undefined
  let polyVerticesBytes: Uint8Array | undefined
  if (raw['poly'] !== undefined) {
    if (!isRecord(raw['poly'])) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        'mesh.poly 必须是 {faceOffsetsBase64, faceVerticesBase64, faceCount, quadCount, nGonCount} 对象',
        `${path}.poly`,
        objectId,
      )
    } else {
      const poly = raw['poly']
      polyFaceCount = readMeshCount(
        poly['faceCount'],
        'mesh.poly.faceCount',
        `${path}.poly.faceCount`,
        issues,
        objectId,
      )
      polyQuadCount = readMeshCount(
        poly['quadCount'],
        'mesh.poly.quadCount',
        `${path}.poly.quadCount`,
        issues,
        objectId,
      )
      polyNGonCount = readMeshCount(
        poly['nGonCount'],
        'mesh.poly.nGonCount',
        `${path}.poly.nGonCount`,
        issues,
        objectId,
      )
      if (poly['triCacheHash'] !== undefined) {
        if (typeof poly['triCacheHash'] !== 'string' || !/^[0-9a-f]{16}$/i.test(poly['triCacheHash'])) {
          pushIssue(
            issues,
            'geo-mesh-invalid',
            'mesh.poly.triCacheHash 必须是 16 位十六进制 FNV-1a 哈希字符串',
            `${path}.poly.triCacheHash`,
            objectId,
          )
        } else {
          polyTriCacheHash = poly['triCacheHash'].toLowerCase()
        }
      }
      const offsetsText = readMeshBase64Field(
        poly['faceOffsetsBase64'],
        'mesh.poly.faceOffsetsBase64',
        `${path}.poly.faceOffsetsBase64`,
        issues,
        objectId,
      )
      const verticesText = readMeshBase64Field(
        poly['faceVerticesBase64'],
        'mesh.poly.faceVerticesBase64',
        `${path}.poly.faceVerticesBase64`,
        issues,
        objectId,
      )
      let polyCornerNormalsBytes: Uint8Array | undefined
      if (poly['cornerNormalsBase64'] !== undefined) {
        const cnText = readMeshBase64Field(
          poly['cornerNormalsBase64'],
          'mesh.poly.cornerNormalsBase64',
          `${path}.poly.cornerNormalsBase64`,
          issues,
          objectId,
        )
        if (cnText !== undefined) {
          polyCornerNormalsBytes = decodeMeshBytes(
            cnText,
            'mesh.poly.cornerNormalsBase64',
            `${path}.poly.cornerNormalsBase64`,
            issues,
            objectId,
          )
        }
      }
      if (offsetsText !== undefined) {
        polyOffsetsBytes = decodeMeshBytes(
          offsetsText,
          'mesh.poly.faceOffsetsBase64',
          `${path}.poly.faceOffsetsBase64`,
          issues,
          objectId,
        )
      }
      if (verticesText !== undefined) {
        polyVerticesBytes = decodeMeshBytes(
          verticesText,
          'mesh.poly.faceVerticesBase64',
          `${path}.poly.faceVerticesBase64`,
          issues,
          objectId,
        )
      }
      if (
        polyCornerNormalsBytes !== undefined &&
        polyVerticesBytes !== undefined &&
        polyCornerNormalsBytes.byteLength !== polyVerticesBytes.byteLength * 3
      ) {
        pushIssue(
          issues,
          'geo-mesh-invalid',
          `mesh.poly.cornerNormalsBase64 字节长度 ${polyCornerNormalsBytes.byteLength} 与角数不匹配（应为 ${polyVerticesBytes.byteLength * 3}）`,
          `${path}.poly.cornerNormalsBase64`,
          objectId,
        )
      }
    }
  }

  const totalBytes =
    (positionsBytes?.byteLength ?? 0) +
    (indicesBytes?.byteLength ?? 0) +
    (normalsBytes?.byteLength ?? 0) +
    (quadOffsetsBytes?.byteLength ?? 0) +
    (quadVerticesBytes?.byteLength ?? 0) +
    (polyOffsetsBytes?.byteLength ?? 0) +
    (polyVerticesBytes?.byteLength ?? 0)
  if (totalBytes > GEO_MESH_MAX_BYTES) {
    pushIssue(
      issues,
      'geo-mesh-too-large',
      `网格解码后 ${totalBytes} 字节超过单对象上限 ${GEO_MESH_MAX_BYTES} 字节` +
        '（positions + indices + normals + quad；请减面或拆成多个网格对象）',
      path,
      objectId,
    )
    return
  }

  if (positionsBytes !== undefined && vertexCount !== undefined) {
    const actual = positionsBytes.byteLength / 4
    const expected = vertexCount * 3
    if (actual !== expected) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.positionsBase64 解码后有 ${actual} 个 Float32（${positionsBytes.byteLength} 字节），` +
          `应等于 vertexCount*3 = ${expected}`,
        `${path}.positionsBase64`,
        objectId,
      )
    }
  }

  if (indicesBytes !== undefined && triangleCount !== undefined) {
    const actual = indicesBytes.byteLength / 4
    const expected = triangleCount * 3
    if (actual !== expected) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.indicesBase64 解码后有 ${actual} 个 Uint32（${indicesBytes.byteLength} 字节），` +
          `应等于 triangleCount*3 = ${expected}`,
        `${path}.indicesBase64`,
        objectId,
      )
    }
  }

  if (normalsBytes !== undefined && vertexCount !== undefined) {
    const actual = normalsBytes.byteLength / 4
    const expected = vertexCount * 3
    if (actual !== expected) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.normalsBase64 解码后有 ${actual} 个 Float32（${normalsBytes.byteLength} 字节），` +
          `应等于 vertexCount*3 = ${expected}`,
        `${path}.normalsBase64`,
        objectId,
      )
    }
  }

  // P322：Float32 的 NaN / ±Infinity 必须在文档层拒绝。它们能通过长度/索引
  // 校验，却会让渲染、包围盒、体积统计全部变成 NaN（而且 NaN 会沿着任何
  // 下游计算传播）。只报第一条并带下标，避免一个坏网格刷出上千条 issue。
  if (positionsBytes !== undefined) {
    const bad = firstNonFiniteFloat32(positionsBytes)
    if (bad !== undefined) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.positionsBase64 第 ${bad.index} 个 Float32 不是有限数（${bad.value}）；` +
          '网格顶点坐标必须是有限数值，NaN/Infinity 会被所有下游几何计算传播',
        `${path}.positionsBase64`,
        objectId,
      )
    }
  }

  if (normalsBytes !== undefined) {
    const bad = firstNonFiniteFloat32(normalsBytes)
    if (bad !== undefined) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.normalsBase64 第 ${bad.index} 个 Float32 不是有限数（${bad.value}）；` +
          '法向必须是有限数值',
        `${path}.normalsBase64`,
        objectId,
      )
    }
  }

  // 索引越界：只报第一条并带上下标，足够定位；逐条报会把一个坏网格刷成上千条 issue。
  if (indicesBytes !== undefined && vertexCount !== undefined) {
    const count = indicesBytes.byteLength / 4
    const view = new DataView(indicesBytes.buffer, indicesBytes.byteOffset, indicesBytes.byteLength)
    for (let index = 0; index < count; index += 1) {
      const value = view.getUint32(index * 4, true)
      if (value >= vertexCount) {
        pushIssue(
          issues,
          'geo-mesh-invalid',
          `mesh.indicesBase64 第 ${index} 个索引 ${value} 不小于 vertexCount ${vertexCount}；` +
            '索引必须落在 [0, vertexCount)',
          `${path}.indicesBase64`,
          objectId,
        )
        break
      }
    }
  }

  validateMeshFaceTable(
    'quad',
    quadOffsetsBytes,
    quadVerticesBytes,
    quadFaceCount,
    quadQuadCount,
    undefined,
    undefined,
    indicesBytes,
    vertexCount,
    path,
    objectId,
    issues,
  )
  validateMeshFaceTable(
    'poly',
    polyOffsetsBytes,
    polyVerticesBytes,
    polyFaceCount,
    polyQuadCount,
    polyNGonCount,
    polyTriCacheHash,
    indicesBytes,
    vertexCount,
    path,
    objectId,
    issues,
  )
}

function fnv1a64Hex(bytes: Uint8Array): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x0100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i] ?? 0)
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * 多边形/四边拓扑面表校验（ADR-0069 schema v2 与 P288 共用）：
 * 偏移单调且首 0 末 = 顶点数组长度、每面至少 3 个角（poly 支持任意 3..=N 边）、
 * 索引 < 顶点数、`faceCount`/`quadCount`/`nGonCount` 与实际一致，且 `triCacheHash`
 * 与当前三角缓存一致（不一致拒绝加载并要求重建）。
 */
function validateMeshFaceTable(
  field: 'quad' | 'poly',
  offsetsBytes: Uint8Array | undefined,
  verticesBytes: Uint8Array | undefined,
  faceCount: number | undefined,
  quadCount: number | undefined,
  nGonCount: number | undefined,
  triCacheHash: string | undefined,
  indicesBytes: Uint8Array | undefined,
  vertexCount: number | undefined,
  path: string,
  objectId: GeoObjectId | undefined,
  issues: GeoIssue[],
): void {
  if (offsetsBytes === undefined || verticesBytes === undefined) return
  if (field === 'poly' && triCacheHash !== undefined && indicesBytes !== undefined) {
    const actualHash = fnv1a64Hex(indicesBytes)
    if (actualHash !== triCacheHash) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.poly.triCacheHash (${triCacheHash}) 与当前三角缓存不一致 (${actualHash})；请重建网格缓存`,
        `${path}.poly.triCacheHash`,
        objectId,
      )
    }
  }
  const offsetCount = Math.floor(offsetsBytes.byteLength / 4)
  const vertexEntryCount = Math.floor(verticesBytes.byteLength / 4)
  const offsetsView = new DataView(
    offsetsBytes.buffer,
    offsetsBytes.byteOffset,
    offsetsBytes.byteLength,
  )
  const verticesView = new DataView(
    verticesBytes.buffer,
    verticesBytes.byteOffset,
    verticesBytes.byteLength,
  )
  const readOffset = (index: number): number => offsetsView.getUint32(index * 4, true)
  const readVertex = (index: number): number => verticesView.getUint32(index * 4, true)

  if (offsetCount < 1) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.${field}.faceOffsetsBase64 至少要有 1 项（0 个面时为 [0]）`,
      `${path}.${field}.faceOffsetsBase64`,
      objectId,
    )
    return
  }
  const derivedFaceCount = offsetCount - 1
  if (faceCount !== undefined && faceCount !== derivedFaceCount) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.${field}.faceCount 声称 ${faceCount}，但 faceOffsets 有 ${derivedFaceCount} 项（应为 faceCount+1）`,
      `${path}.${field}.faceCount`,
      objectId,
    )
  }
  if (readOffset(0) !== 0) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.${field}.faceOffsetsBase64[0] 必须是 0，实际 ${String(readOffset(0))}`,
      `${path}.${field}.faceOffsetsBase64`,
      objectId,
    )
  }
  const last = readOffset(derivedFaceCount)
  if (last !== vertexEntryCount) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.${field}.faceOffsetsBase64 末项 ${last} ≠ faceVertices 长度 ${vertexEntryCount}`,
      `${path}.${field}.faceOffsetsBase64`,
      objectId,
    )
    return
  }

  let quads = 0
  let ngons = 0
  for (let face = 0; face < derivedFaceCount; face += 1) {
    const start = readOffset(face)
    const end = readOffset(face + 1)
    if (end < start) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        `mesh.${field}.faceOffsetsBase64 第 ${face + 1} 项 ${end} 小于前一项 ${start}（必须单调不减）`,
        `${path}.${field}.faceOffsetsBase64`,
        objectId,
      )
      return
    }
    const size = end - start
    if (size < 3 || (field === 'quad' && size > 6)) {
      pushIssue(
        issues,
        'geo-mesh-invalid',
        field === 'quad'
          ? `mesh.quad 第 ${face} 个面有 ${size} 个顶点，允许 3–6（四边主导网格）`
          : `mesh.poly 第 ${face} 个面只有 ${size} 个顶点，至少需要 3 个顶点`,
        `${path}.${field}.faceOffsetsBase64`,
        objectId,
      )
      return
    }
    if (size === 4) quads += 1
    else if (size >= 5) ngons += 1
    if (vertexCount !== undefined) {
      for (let corner = start; corner < end; corner += 1) {
        const index = readVertex(corner)
        if (index >= vertexCount) {
          pushIssue(
            issues,
            'geo-mesh-invalid',
            `mesh.${field}.faceVerticesBase64 第 ${corner} 个顶点下标 ${index} 不小于 vertexCount ${vertexCount}`,
            `${path}.${field}.faceVerticesBase64`,
            objectId,
          )
          return
        }
      }
    }
  }
  if (quadCount !== undefined && quadCount !== quads) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.${field}.quadCount 声称 ${quadCount}，实际有 ${quads} 个四边形面`,
      `${path}.${field}.quadCount`,
      objectId,
    )
  }
  if (field === 'poly' && nGonCount !== undefined && nGonCount !== ngons) {
    pushIssue(
      issues,
      'geo-mesh-invalid',
      `mesh.poly.nGonCount 声称 ${nGonCount}，实际有 ${ngons} 个 N-gon 面`,
      `${path}.poly.nGonCount`,
      objectId,
    )
  }
}

interface LayerCollection {
  ids: Set<GeoLayerId>
}

/**
 * 图层校验：字段形状、名称唯一（不区分大小写）、父引用存在且无环。
 *
 * 与对象校验一样**绝不抛异常**：`layers` 可能是任意脏数据，逐条报问题后继续，
 * 让只读打开坏文档时能看到“哪一层坏了”，而不是 TypeError。
 */
function collectLayers(value: unknown, issues: GeoIssue[]): LayerCollection {
  const ids = new Set<GeoLayerId>()
  if (value === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 layers 字段', 'layers')
    return { ids }
  }
  if (!Array.isArray(value)) {
    pushIssue(issues, 'geo-layer-invalid', 'layers 必须是数组', 'layers')
    return { ids }
  }
  if (value.length === 0) {
    // 空图层面板没有“新建对象去哪层”的答案，文档必须至少有一层。
    pushIssue(issues, 'geo-layer-invalid', 'layers 不能为空；文档至少需要一个图层', 'layers')
    return { ids }
  }

  const nameOwners = new Map<string, string>()
  const parentOf = new Map<GeoLayerId, GeoLayerId>()
  const paths = new Map<GeoLayerId, string>()

  for (let index = 0; index < value.length; index += 1) {
    const path = `layers[${index}]`
    const raw: unknown = value[index]
    if (!isRecord(raw)) {
      pushIssue(issues, 'geo-layer-invalid', '图层必须是对象', path)
      continue
    }

    const idValue = raw['id']
    let id: GeoLayerId | undefined
    if (typeof idValue !== 'string' || !LAYER_ID_PATTERN.test(idValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 id 必须形如 ly-1', `${path}.id`)
    } else {
      id = idValue
      if (ids.has(idValue)) {
        pushIssue(issues, 'geo-layer-invalid', `图层 id ${idValue} 在文档内重复`, `${path}.id`)
      } else {
        ids.add(idValue)
        paths.set(idValue, path)
      }
    }

    const nameValue = raw['name']
    if (typeof nameValue !== 'string' || nameValue.length === 0) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 必须是非空字符串', `${path}.name`)
    } else if (nameValue.length > LAYER_NAME_MAX_LENGTH) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `图层 name 最长 ${LAYER_NAME_MAX_LENGTH} 字符，实际 ${nameValue.length}`,
        `${path}.name`,
      )
    } else if (LAYER_NAME_CONTROL_PATTERN.test(nameValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 不能包含控制字符（换行/制表等）', `${path}.name`)
    } else if (nameValue.trim().length === 0) {
      pushIssue(issues, 'geo-layer-invalid', '图层 name 不能只有空白字符', `${path}.name`)
    } else {
      const nameKey = nameValue.toLowerCase()
      const owner = nameOwners.get(nameKey)
      if (owner !== undefined) {
        const detail =
          owner === nameValue
            ? `图层名称 ${nameValue} 在文档内重复`
            : `图层名称 ${nameValue} 与 ${owner} 重复（不区分大小写）`
        pushIssue(issues, 'geo-layer-name-duplicate', detail, `${path}.name`)
      } else {
        nameOwners.set(nameKey, nameValue)
      }
    }

    const colorValue = raw['color']
    if (
      colorValue !== undefined &&
      (typeof colorValue !== 'string' || !LAYER_COLOR_PATTERN.test(colorValue))
    ) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `图层 color 必须是 #RRGGBB（6 位十六进制），实际是 ${String(colorValue)}`,
        `${path}.color`,
      )
    }

    for (const key of ['visible', 'locked'] as const) {
      if (typeof raw[key] !== 'boolean') {
        pushIssue(issues, 'geo-layer-invalid', `图层 ${key} 必须是布尔值`, `${path}.${key}`)
      }
    }

    const orderValue = raw['order']
    if (typeof orderValue !== 'number' || !Number.isInteger(orderValue)) {
      pushIssue(issues, 'geo-layer-invalid', '图层 order 必须是有限整数', `${path}.order`)
    }

    const parentValue = raw['parentId']
    if (parentValue !== undefined) {
      if (typeof parentValue !== 'string' || !LAYER_ID_PATTERN.test(parentValue)) {
        pushIssue(issues, 'geo-layer-invalid', '图层 parentId 必须形如 ly-1', `${path}.parentId`)
      } else if (id !== undefined) {
        if (parentValue === id) {
          pushIssue(issues, 'geo-layer-cycle', `图层 ${id} 不能把自己作为父图层`, `${path}.parentId`)
        } else {
          parentOf.set(id, parentValue)
        }
      }
    }

    // R5：图层用户字符串（3dm ON_Layer 的 ON_UserStringList）；缺省合法。
    validateUserStrings(raw['userStrings'], `${path}.userStrings`, issues, undefined)
  }

  // 父引用存在性：不存在就无法得到一棵面板树。
  for (const [id, parentId] of parentOf) {
    if (!ids.has(parentId)) {
      pushIssue(
        issues,
        'geo-layer-ref-missing',
        `图层 ${id} 的父图层 ${parentId} 在文档中不存在`,
        `${paths.get(id) ?? 'layers'}.parentId`,
      )
    }
  }

  // 环检测：从每层向上走，`checked` 保证同一个环只报一次（而不是每个环内节点各报一条）。
  const checked = new Set<GeoLayerId>()
  for (const id of ids) {
    let current: GeoLayerId | undefined = id
    const trail = new Set<GeoLayerId>()
    while (current !== undefined) {
      if (trail.has(current)) {
        pushIssue(
          issues,
          'geo-layer-cycle',
          `图层父子关系成环：${[...trail].join(' → ')} → ${current}`,
          paths.get(current),
        )
        break
      }
      if (checked.has(current)) break
      trail.add(current)
      current = parentOf.get(current)
    }
    for (const visited of trail) checked.add(visited)
  }

  return { ids }
}

/** 块名：非空、≤64 字符、无控制字符；返回规范化（小写）后的比较键。 */
function readBlockName(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    pushIssue(
      issues,
      'geo-block-definition-invalid',
      '块名 name 必须是非空字符串（1..64 字符）',
      path,
      objectId,
    )
    return undefined
  }
  if (value.length > BLOCK_NAME_MAX_LENGTH) {
    pushIssue(
      issues,
      'geo-block-definition-invalid',
      `块名 name 最多 ${BLOCK_NAME_MAX_LENGTH} 字符（当前 ${value.length} 字符）`,
      path,
      objectId,
    )
    return undefined
  }
  if (BLOCK_NAME_CONTROL_PATTERN.test(value)) {
    pushIssue(
      issues,
      'geo-block-definition-invalid',
      '块名 name 不能包含控制字符（换行/制表等）',
      path,
      objectId,
    )
    return undefined
  }
  return value.toLowerCase()
}

/**
 * 对象/图层/文档级用户字符串（R5）。
 *
 * 只做结构与上限校验，不改变值：Rhino 的键值可以含空格/Unicode，静默 trim 会
 * 让保存前后对不上。返回 `undefined` 表示“字段缺省”；返回对象表示“有内容”，
 * 空对象也合法（3dm 写回时会自然消失）。
 */
function validateUserStrings(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    pushIssue(
      issues,
      'geo-user-strings-invalid',
      'userStrings 必须是扁平字符串表（Record<string,string>）',
      path,
      objectId,
    )
    return
  }
  const keys = Object.keys(value)
  if (keys.length > USER_STRING_MAX_ENTRIES) {
    pushIssue(
      issues,
      'geo-user-strings-invalid',
      `userStrings 最多 ${USER_STRING_MAX_ENTRIES} 项（当前 ${keys.length}）`,
      path,
      objectId,
    )
  }
  for (const key of keys) {
    const entryPath = `${path}.${key}`
    if (key.length === 0 || key.length > USER_STRING_KEY_MAX_LENGTH) {
      pushIssue(
        issues,
        'geo-user-strings-invalid',
        `userStrings 的键长度必须在 1..${USER_STRING_KEY_MAX_LENGTH} 字符之间`,
        entryPath,
        objectId,
      )
      continue
    }
    if (USER_STRING_CONTROL_PATTERN.test(key)) {
      pushIssue(
        issues,
        'geo-user-strings-invalid',
        'userStrings 的键不能包含控制字符',
        entryPath,
        objectId,
      )
      continue
    }
    const entry = value[key]
    if (typeof entry !== 'string') {
      pushIssue(
        issues,
        'geo-user-strings-invalid',
        'userStrings 的值必须是字符串（3dm 用户字符串只有字符串值）',
        entryPath,
        objectId,
      )
      continue
    }
    if (entry.length > USER_STRING_VALUE_MAX_LENGTH) {
      pushIssue(
        issues,
        'geo-user-strings-invalid',
        `userStrings 的值最长 ${USER_STRING_VALUE_MAX_LENGTH} 字符（当前 ${entry.length}）`,
        entryPath,
        objectId,
      )
    }
  }
}

/**
 * 不透明用户数据（R5）。
 *
 * 只在字段确实存在时校验；`dataBase64` 缺失是合法的“只有类信息、没有可安全
 * 保留的字节”，读 3dm 时已知类就是这种状态，不能因此报错——但也绝不能给它
 * 编一段字节。
 */
function validateUserData(
  value: unknown,
  path: string,
  issues: GeoIssue[],
  objectId: GeoObjectId | undefined,
): void {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    pushIssue(
      issues,
      'geo-user-data-invalid',
      'userData 必须是数组（每条含 pluginId，可选 classId/dataBase64）',
      path,
      objectId,
    )
    return
  }
  if (value.length > USER_DATA_MAX_ENTRIES) {
    pushIssue(
      issues,
      'geo-user-data-invalid',
      `userData 最多 ${USER_DATA_MAX_ENTRIES} 条（当前 ${value.length}）`,
      path,
      objectId,
    )
  }
  for (let index = 0; index < value.length; index += 1) {
    const entryPath = `${path}[${index}]`
    const raw: unknown = value[index]
    if (!isRecord(raw)) {
      pushIssue(issues, 'geo-user-data-invalid', 'userData 的每一项必须是对象', entryPath, objectId)
      continue
    }
    const pluginId = raw['pluginId']
    if (typeof pluginId !== 'string' || pluginId.length === 0 || pluginId.length > 128) {
      pushIssue(
        issues,
        'geo-user-data-invalid',
        'userData.pluginId 必须是 1..128 字符的非空字符串（写数据的应用/插件 uuid）',
        `${entryPath}.pluginId`,
        objectId,
      )
    }
    for (const key of ['classId', 'className'] as const) {
      const entry = raw[key]
      if (entry === undefined) continue
      const limit = key === 'classId' ? 128 : 256
      if (typeof entry !== 'string' || entry.length > limit) {
        pushIssue(
          issues,
          'geo-user-data-invalid',
          `userData.${key} 必须是不超过 ${limit} 字符的字符串`,
          `${entryPath}.${key}`,
          objectId,
        )
      }
    }
    const data = raw['dataBase64']
    if (data !== undefined) {
      if (typeof data !== 'string') {
        pushIssue(
          issues,
          'geo-user-data-invalid',
          'userData.dataBase64 必须是 base64 字符串（未知类原始字节）',
          `${entryPath}.dataBase64`,
          objectId,
        )
      } else if (data.length > USER_DATA_BASE64_MAX_LENGTH) {
        pushIssue(
          issues,
          'geo-user-data-invalid',
          `userData.dataBase64 最长 ${USER_DATA_BASE64_MAX_LENGTH} 字符`,
          `${entryPath}.dataBase64`,
          objectId,
        )
      } else if (!USER_DATA_BASE64_PATTERN.test(data) || data.length % 4 !== 0) {
        pushIssue(
          issues,
          'geo-user-data-invalid',
          'userData.dataBase64 不是合法 base64（长度必须是 4 的倍数）',
          `${entryPath}.dataBase64`,
          objectId,
        )
      }
    }
    const archiveVersion = raw['archiveVersion']
    if (
      archiveVersion !== undefined &&
      (typeof archiveVersion !== 'number' ||
        !Number.isInteger(archiveVersion) ||
        archiveVersion < 0)
    ) {
      pushIssue(
        issues,
        'geo-user-data-invalid',
        'userData.archiveVersion 必须是非负整数（3dm archive 版本）',
        `${entryPath}.archiveVersion`,
        objectId,
      )
    }
  }
}

/** 组/选择集名称：与图层/块名同口径（1..64、无控制字符、非纯空白）。 */
function readLibraryName(
  value: unknown,
  path: string,
  code: 'geo-group-invalid' | 'geo-selection-set-invalid',
  label: string,
  issues: GeoIssue[],
): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    pushIssue(issues, code, `${label} name 必须是非空字符串（1..64 字符）`, path)
    return undefined
  }
  if (value.length > LIBRARY_NAME_MAX_LENGTH) {
    pushIssue(
      issues,
      code,
      `${label} name 最多 ${LIBRARY_NAME_MAX_LENGTH} 字符（当前 ${value.length}）`,
      path,
    )
    return undefined
  }
  if (LIBRARY_NAME_CONTROL_PATTERN.test(value)) {
    pushIssue(issues, code, `${label} name 不能包含控制字符（换行/制表等）`, path)
    return undefined
  }
  if (value.trim().length === 0) {
    pushIssue(issues, code, `${label} name 不能只有空白字符`, path)
    return undefined
  }
  return value
}

/**
 * 组/选择集的公共校验：id、名称唯一、成员存在且不是库对象。
 *
 * 成员只允许**模型空间对象**：块定义是库（不在模型空间、也没有独立显示），
 * 把它放进组/选择集在 3dm 里没有对应语义，文档层直接拒绝而不是写出时再丢。
 */
function validateMembers(
  value: unknown,
  path: string,
  code: 'geo-group-ref-missing' | 'geo-selection-set-ref-missing',
  invalidCode: 'geo-group-invalid' | 'geo-selection-set-invalid',
  label: string,
  collection: ObjectCollection,
  issues: GeoIssue[],
): void {
  if (!Array.isArray(value)) {
    pushIssue(
      issues,
      invalidCode,
      `${label} objectIds 必须是对象 id 数组`,
      path,
    )
    return
  }
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`
    const item = value[index]
    if (typeof item !== 'string' || item.length === 0) {
      pushIssue(issues, code, `${label} 成员必须是对象 id 字符串`, itemPath)
      continue
    }
    if (seen.has(item)) {
      pushIssue(issues, code, `${label} 里的 ${item} 重复（成员只记一次）`, itemPath)
      continue
    }
    seen.add(item)
    const kind = collection.kinds.get(item)
    if (kind === undefined) {
      pushIssue(issues, code, `${label} 的成员 ${item} 在文档中不存在`, itemPath)
    } else if (kind === 'block-definition') {
      pushIssue(
        issues,
        code,
        `${label} 的成员 ${item} 是块定义（库对象，不在模型空间）；请放块实例`,
        itemPath,
      )
    }
  }
}

/** 文档级组/选择集/用户字符串/用户数据（R5）。 */
function validateDocumentLibraries(
  value: Record<string, unknown>,
  collection: ObjectCollection,
  issues: GeoIssue[],
): void {
  for (const [key, idPattern, label, code, nameCode, refCode, duplicateCode] of [
    [
      'groups',
      GROUP_ID_PATTERN,
      '组',
      'geo-group-invalid',
      'geo-group-invalid',
      'geo-group-ref-missing',
      'geo-group-name-duplicate',
    ],
    [
      'selectionSets',
      SELECTION_SET_ID_PATTERN,
      '选择集',
      'geo-selection-set-invalid',
      'geo-selection-set-invalid',
      'geo-selection-set-ref-missing',
      'geo-selection-set-name-duplicate',
    ],
  ] as const) {
    const rawValue = value[key]
    if (rawValue === undefined) continue
    if (!Array.isArray(rawValue)) {
      pushIssue(issues, code, `${key} 必须是数组（缺省 = 空）`, key)
      continue
    }
    const seenIds = new Set<string>()
    const nameOwners = new Map<string, string>()
    for (let index = 0; index < rawValue.length; index += 1) {
      const path = `${key}[${index}]`
      const raw: unknown = rawValue[index]
      if (!isRecord(raw)) {
        pushIssue(issues, code, `${label}必须是对象`, path)
        continue
      }
      const idValue = raw['id']
      if (typeof idValue !== 'string' || !idPattern.test(idValue)) {
        pushIssue(
          issues,
          code,
          `${label} id 必须形如 ${key === 'groups' ? 'grp-1' : 'sel-1'}（正整数）`,
          `${path}.id`,
        )
      } else if (seenIds.has(idValue)) {
        pushIssue(issues, code, `${label} id ${idValue} 在文档内重复`, `${path}.id`)
      } else {
        seenIds.add(idValue)
      }
      const name = readLibraryName(raw['name'], `${path}.name`, nameCode, label, issues)
      if (name !== undefined) {
        const nameKey = name.toLowerCase()
        const owner = nameOwners.get(nameKey)
        if (owner !== undefined) {
          pushIssue(
            issues,
            duplicateCode,
            `${label}名称 ${name} 与 ${owner} 重复（不区分大小写）`,
            `${path}.name`,
          )
        } else {
          nameOwners.set(nameKey, name)
        }
      }
      validateMembers(raw['objectIds'], `${path}.objectIds`, refCode, code, label, collection, issues)
    }
  }
  validateUserStrings(value['userStrings'], 'userStrings', issues, undefined)
  validateUserData(value['userData'], 'userData', issues, undefined)
}

/**
 * 块定义：名字唯一性与内嵌几何校验。
 *
 * 内嵌几何用一份**独立的** collection 校验：引用只能在定义内部解析（自给自足），
 * 顶层对象表不参与。内嵌实例的 definitionId 检查合并回外层 collection，由
 * `validateBlockRefs` 统一按“文档级块定义”判存在/类型/成环。
 */
function readBlockDefinition(
  raw: Record<string, unknown>,
  path: string,
  id: GeoObjectId | undefined,
  issues: GeoIssue[],
  collection: ObjectCollection,
  tolerance: number,
  layerIds: ReadonlySet<GeoLayerId>,
  objectCache: boolean,
): void {
  const nameKey = readBlockName(raw['name'], `${path}.name`, issues, id)
  if (nameKey !== undefined && id !== undefined) {
    const existing = collection.blockNames.get(nameKey)
    if (existing !== undefined) {
      pushIssue(
        issues,
        'geo-block-name-duplicate',
        `块名「${String(raw['name'])}」与 ${existing.id} 重复（块名不区分大小写）；` +
          '请改用另一个名字，或先重命名已有定义',
        `${path}.name`,
        id,
      )
    } else {
      collection.blockNames.set(nameKey, { id, path: `${path}.name` })
    }
  }

  // R5：说明是可选文本；只限长度与类型，不参与任何派生。
  const description = raw['description']
  if (description !== undefined) {
    if (typeof description !== 'string') {
      pushIssue(
        issues,
        'geo-block-definition-invalid',
        '块定义 description 必须是字符串（3dm 的实例定义说明）',
        `${path}.description`,
        id,
      )
    } else if (description.length > 1024) {
      pushIssue(
        issues,
        'geo-block-definition-invalid',
        `块定义 description 最长 1024 字符（当前 ${description.length}）`,
        `${path}.description`,
        id,
      )
    }
  }

  const objectsValue = raw['objects']
  if (!Array.isArray(objectsValue)) {
    pushIssue(
      issues,
      'geo-block-definition-invalid',
      '块定义 objects 必须是对象数组（局部坐标几何）',
      `${path}.objects`,
      id,
    )
    return
  }
  if (objectsValue.length === 0) {
    pushIssue(
      issues,
      'geo-block-definition-invalid',
      '块定义 objects 至少需要 1 个对象（没有几何的块实例化后不可见、也无法炸开）',
      `${path}.objects`,
      id,
    )
    return
  }

  const inner = collectObjects(objectsValue, tolerance, issues, layerIds, {
    ...(id === undefined ? {} : { definitionId: id }),
    pathPrefix: `${path}.objects`,
    objectCache,
  })
  validateRefs(inner, issues)
  validateCurveRefs(inner, tolerance, issues)
  validateSurfaceRefs(inner, issues)
  validateCurveSources(inner, issues)

  // 内嵌实例引用的是**文档级**定义：把检查交给外层（它见过全部顶层对象后才判）。
  collection.blockInstanceChecks.push(...inner.blockInstanceChecks)
}

/** 块实例：insert/rotation/scale 的形状校验；definitionId 的存在性留到第二轮。 */
function readBlockInstance(
  raw: Record<string, unknown>,
  path: string,
  id: GeoObjectId | undefined,
  issues: GeoIssue[],
  collection: ObjectCollection,
  ownerDefinitionId: GeoObjectId | undefined,
): void {
  const definitionId = readRef(raw['definitionId'], `${path}.definitionId`, issues, id)
  if (definitionId !== undefined) {
    collection.blockInstanceChecks.push({
      ref: definitionId,
      path: `${path}.definitionId`,
      objectId: id,
      ownerDefinitionId,
    })
  }

  if (!isVec3(raw['insert'])) {
    pushIssue(
      issues,
      'geo-block-instance-invalid',
      '块实例 insert 必须是三个有限数字组成的插入点坐标（m）',
      `${path}.insert`,
      id,
    )
  }

  const rotation = raw['rotation']
  if (rotation !== undefined && !isFiniteNumber(rotation)) {
    pushIssue(
      issues,
      'geo-block-instance-invalid',
      '块实例 rotation 必须是有限数字（绕世界 Z 轴的弧度，缺省 0）',
      `${path}.rotation`,
      id,
    )
  }

  const scaleValue = raw['scale']
  if (scaleValue !== undefined) {
    if (!isVec3(scaleValue)) {
      pushIssue(
        issues,
        'geo-block-instance-invalid',
        '块实例 scale 必须是三个数字组成的缩放向量（缺省 [1,1,1]）',
        `${path}.scale`,
        id,
      )
    } else if (!scaleValue.every((entry) => entry > 0)) {
      pushIssue(
        issues,
        'geo-block-instance-invalid',
        `块实例 scale 的每个分量都必须大于 0（当前 [${scaleValue.join(', ')}]）；` +
          '负缩放等于镜像，请用镜像/复制工具而不是块缩放',
        `${path}.scale`,
        id,
      )
    }
  }
}

function collectObjects(
  value: readonly unknown[],
  tolerance: number,
  issues: GeoIssue[],
  layerIds: ReadonlySet<GeoLayerId>,
  scope: CollectScope = {},
): ObjectCollection {
  const collection = emptyCollection()
  const seenIds = new Set<GeoObjectId>()
  const rootPath = scope.pathPrefix ?? 'objects'

  for (let index = 0; index < value.length; index += 1) {
    const path = `${rootPath}[${index}]`
    const raw: unknown = value[index]
    if (!isRecord(raw)) {
      pushIssue(issues, 'geo-objects-invalid', '对象必须是对象', path)
      continue
    }

    const kindValue = raw['kind']
    const kind = isGeoObjectKind(kindValue) ? kindValue : undefined
    if (kind === undefined) {
      pushIssue(
        issues,
        'geo-object-kind-unknown',
        `未知对象类型：${String(kindValue)}（支持 point / line / arc / ellipse / polyline / polycurve / planar-surface / ` +
          'circle / arc / ellipse / spline / trimmed-curve / offset-curve / nurbs-curve / ' +
          'nurbs-surface / extrude-surface / revolve-surface / loft-surface / sweep-surface / patch-surface / ' +
          'trimmed-surface / joined-surface / offset-surface / shell-surface / polysurface / brep / ' +
          'mesh / linear-dimension / text / leader / level / block-definition / block-instance）',
        `${path}.kind`,
      )
    } else if (kind === 'block-definition' && scope.definitionId !== undefined) {
      // 内嵌块定义会让“定义内几何自给自足”的约束失效：内层定义的内部引用落到
      // 谁的命名空间将无法判定。嵌套请用 block-instance 引用文档级定义。
      pushIssue(
        issues,
        'geo-block-definition-invalid',
        `块定义 ${scope.definitionId} 的 objects 里不能再放块定义；` +
          '嵌套块请改用 block-instance 引用文档里的定义（definitionId）',
        path,
      )
    }

    const idValue = raw['id']
    let id: GeoObjectId | undefined
    const idScope = scope.definitionId === undefined ? '文档内' : `块定义 ${scope.definitionId} 内`
    if (typeof idValue !== 'string' || !ID_PATTERN.test(idValue)) {
      pushIssue(
        issues,
        'geo-id-invalid',
        'id 必须形如 pt-1 / cv-1 / sf-1 / blk-1 / bin-1',
        `${path}.id`,
      )
    } else {
      id = idValue
      if (seenIds.has(idValue)) {
        pushIssue(issues, 'geo-duplicate-id', `id ${idValue} 在${idScope}重复`, `${path}.id`, id)
      } else {
        seenIds.add(idValue)
      }
      if (kind !== undefined) {
        const expectedPrefix = KIND_PREFIX[kind]
        if (!idValue.startsWith(`${expectedPrefix}-`)) {
          pushIssue(
            issues,
            'geo-id-invalid',
            `${kind} 的 id 前缀必须是 ${expectedPrefix}-，实际是 ${idValue}`,
            `${path}.id`,
            id,
          )
        }
        if (!collection.kinds.has(idValue)) collection.kinds.set(idValue, kind)
      }
    }

    validateStyle(raw['style'], `${path}.style`, issues, id)
    // R5：对象级用户字符串/不透明用户数据是共享元数据，所有 kind 同一口径。
    validateUserStrings(raw['userStrings'], `${path}.userStrings`, issues, id)
    validateUserData(raw['userData'], `${path}.userData`, issues, id)

    /*
     * 对象归属图层：v2 起必填。缺字段与“引用不存在的层”分开报——前者是写代码/迁移
     * 漏了字段，后者是删层时没迁对象，修法完全不同。
     */
    const layerIdValue = raw['layerId']
    if (typeof layerIdValue !== 'string' || layerIdValue === '') {
      pushIssue(
        issues,
        'geo-layer-invalid',
        '对象缺少 layerId（每个对象必须归属一个图层）',
        `${path}.layerId`,
        id,
      )
    } else if (!LAYER_ID_PATTERN.test(layerIdValue)) {
      pushIssue(
        issues,
        'geo-layer-invalid',
        `对象 layerId 必须形如 ly-1，实际是 ${layerIdValue}`,
        `${path}.layerId`,
        id,
      )
    } else if (!layerIds.has(layerIdValue)) {
      pushIssue(
        issues,
        'geo-layer-ref-missing',
        `对象引用的图层 ${layerIdValue} 在文档中不存在`,
        `${path}.layerId`,
        id,
      )
    }

    if (kind === undefined) continue

    // R7：参数化是曲线/曲面的可选加法字段；在这里统一校验，避免每个 kind
    // 各写一份（形状/自洽性规则完全相同）。其它 kind 上的同名字段按未知字段忽略。
    if (raw['parameterization'] !== undefined && (isKernelCurveKind(kind) || isSurfaceKind(kind))) {
      readParameterization(
        raw['parameterization'],
        `${path}.parameterization`,
        issues,
        id,
        isSurfaceKind(kind),
      )
    }

    switch (kind) {
      case 'point': {
        const pointValue = raw['point']
        if (!isVec3(pointValue)) {
          pushIssue(
            issues,
            'geo-point-invalid',
            'point 必须是三个有限数字组成的坐标',
            `${path}.point`,
            id,
          )
        } else if (id !== undefined && !collection.points.has(id)) {
          collection.points.set(id, pointValue)
        }
        break
      }
      case 'trimmed-curve': {
        const source = readRef(raw['source'], `${path}.source`, issues, id)
        if (source !== undefined) {
          collection.curveSourceChecks.push({
            source,
            path: `${path}.source`,
            objectId: id,
            code: 'geo-trimmed-curve-invalid',
          })
        }
        const start = readUnitParameter(
          raw['start'],
          `${path}.start`,
          'geo-trimmed-curve-invalid',
          issues,
          id,
          'trimmed-curve.start',
        )
        const end = readUnitParameter(
          raw['end'],
          `${path}.end`,
          'geo-trimmed-curve-invalid',
          issues,
          id,
          'trimmed-curve.end',
        )
        if (start !== undefined && end !== undefined && !(end > start)) {
          pushIssue(
            issues,
            'geo-trimmed-curve-invalid',
            `trimmed-curve 的 end 必须大于 start（当前 start=${start}, end=${end}；` +
              '区间是归一化参数 [0,1]）',
            `${path}.end`,
            id,
          )
        }
        if (source !== undefined && id !== undefined) {
          if (source === id) {
            pushIssue(
              issues,
              'geo-trimmed-curve-invalid',
              `trimmed-curve ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.source`,
              id,
            )
          } else if (!collection.curveSourceLinks.has(id)) {
            collection.curveSourceLinks.set(id, {
              source,
              path: `${path}.source`,
              code: 'geo-trimmed-curve-invalid',
            })
          }
        }
        break
      }
      case 'offset-curve': {
        const source = readRef(raw['source'], `${path}.source`, issues, id)
        if (source !== undefined) {
          collection.curveSourceChecks.push({
            source,
            path: `${path}.source`,
            objectId: id,
            code: 'geo-offset-curve-invalid',
          })
        }
        readOffsetDistance(raw['distance'], `${path}.distance`, issues, id)
        if (source !== undefined && id !== undefined) {
          if (source === id) {
            pushIssue(
              issues,
              'geo-offset-curve-invalid',
              `offset-curve ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.source`,
              id,
            )
          } else if (!collection.curveSourceLinks.has(id)) {
            collection.curveSourceLinks.set(id, {
              source,
              path: `${path}.source`,
              code: 'geo-offset-curve-invalid',
            })
          }
        }
        break
      }
      case 'planar-surface': {
        readCurveRefArray(
          raw['boundaries'],
          `${path}.boundaries`,
          1,
          'geo-planar-surface-invalid',
          '平面面的边界 boundaries',
          'closed',
          issues,
          collection,
          id,
          true,
        )
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'extrude-surface': {
        readClosedCurveRef(
          raw['profile'],
          `${path}.profile`,
          'geo-extrude-surface-invalid',
          '拉伸轮廓 profile',
          issues,
          collection,
          id,
        )
        readDirectionVector(
          raw['vector'],
          `${path}.vector`,
          'geo-extrude-surface-invalid',
          issues,
          id,
          tolerance,
          '拉伸向量 vector',
        )
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'revolve-surface': {
        readClosedCurveRef(
          raw['profile'],
          `${path}.profile`,
          'geo-revolve-surface-invalid',
          '旋转轮廓 profile',
          issues,
          collection,
          id,
        )
        if (!isVec3(raw['axisOrigin'])) {
          pushIssue(
            issues,
            'geo-revolve-surface-invalid',
            '旋转轴原点 axisOrigin 必须是三个有限数字组成的坐标',
            `${path}.axisOrigin`,
            id,
          )
        }
        readDirectionVector(
          raw['axisDirection'],
          `${path}.axisDirection`,
          'geo-revolve-surface-invalid',
          issues,
          id,
          tolerance,
          '旋转轴方向 axisDirection',
        )
        readAngle(raw['angle'], `${path}.angle`, 'geo-revolve-surface-invalid', issues, id)
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'loft-surface': {
        const sections = readCurveRefArray(
          raw['sections'],
          `${path}.sections`,
          2,
          'geo-loft-surface-invalid',
          '放样截面 sections',
          'closed',
          issues,
          collection,
          id,
        )
        // 等点数只能对"精确点数"的曲线判断（polyline 顶点数）；圆/椭圆/样条的
        // 采样点数由解析器/kernel 判，文档层不猜。
        if (sections.length >= 2) {
          collection.loftSectionChecks.push({ sections, path: `${path}.sections`, objectId: id })
        }
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'sweep-surface': {
        // 轮廓与路径用途不同：轮廓必须闭合，路径只要求可采样；两个字段各自查重。
        readClosedCurveRef(
          raw['profile'],
          `${path}.profile`,
          'geo-sweep-surface-invalid',
          '扫掠轮廓 profile',
          issues,
          collection,
          id,
        )
        readWireCurveRef(
          raw['rail'],
          `${path}.rail`,
          'geo-sweep-surface-invalid',
          '扫掠路径 rail',
          issues,
          collection,
          id,
        )
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'patch-surface': {
        readCurveRefArray(
          raw['boundaries'],
          `${path}.boundaries`,
          2,
          'geo-patch-surface-invalid',
          'patch 边界 boundaries',
          'wire',
          issues,
          collection,
          id,
        )
        if (
          Array.isArray(raw['boundaries']) &&
          (raw['boundaries'].length < 2 || raw['boundaries'].length > 4)
        ) {
          pushIssue(
            issues,
            'geo-patch-surface-invalid',
            `patch 需要 2–4 条边界曲线（当前 ${raw['boundaries'].length} 条）；2 条建直纹面，3–4 条建填充面`,
            `${path}.boundaries`,
            id,
          )
        }
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        break
      }
      case 'trimmed-surface': {
        const source = readSurfaceRef(
          raw['source'],
          `${path}.source`,
          'geo-trimmed-surface-invalid',
          '修剪来源 source',
          issues,
          collection,
          id,
        )
        readCurveRefArray(
          raw['cutters'],
          `${path}.cutters`,
          1,
          'geo-trimmed-surface-invalid',
          '修剪边界 cutters',
          'closed',
          issues,
          collection,
          id,
        )
        const keepValue = raw['keep']
        if (keepValue !== 'inside' && keepValue !== 'outside') {
          pushIssue(
            issues,
            'geo-trimmed-surface-invalid',
            `修剪保留侧 keep 必须是 'inside' 或 'outside'（当前 ${String(keepValue)}）`,
            `${path}.keep`,
            id,
          )
        }
        if (source !== undefined && id !== undefined) {
          if (source === id) {
            pushIssue(
              issues,
              'geo-trimmed-surface-invalid',
              `修剪面 ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.source`,
              id,
            )
          } else if (!collection.surfaceSourceLinks.has(id)) {
            collection.surfaceSourceLinks.set(id, {
              refs: [source],
              path: `${path}.source`,
              code: 'geo-trimmed-surface-invalid',
            })
          }
        }
        break
      }
      case 'joined-surface': {
        const sources = readSurfaceRefArray(
          raw['sources'],
          `${path}.sources`,
          'geo-joined-surface-invalid',
          '缝合来源 sources',
          issues,
          collection,
          id,
        )
        if (id !== undefined && sources.length > 0 && !collection.surfaceSourceLinks.has(id)) {
          if (sources.includes(id)) {
            pushIssue(
              issues,
              'geo-joined-surface-invalid',
              `缝合面 ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.sources`,
              id,
            )
          } else {
            collection.surfaceSourceLinks.set(id, {
              refs: sources,
              path: `${path}.sources`,
              code: 'geo-joined-surface-invalid',
            })
          }
        }
        break
      }
      case 'offset-surface': {
        const source = readSurfaceRef(
          raw['source'],
          `${path}.source`,
          'geo-offset-surface-invalid',
          '偏移来源 source',
          issues,
          collection,
          id,
        )
        const distance = raw['distance']
        if (!isFiniteNumber(distance) || distance === 0) {
          pushIssue(
            issues,
            'geo-offset-surface-invalid',
            `偏移距离 distance 必须是非零有限数（正 = 沿源曲面法向，当前 ${String(distance)}）`,
            `${path}.distance`,
            id,
          )
        }
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        if (source !== undefined && id !== undefined) {
          if (source === id) {
            pushIssue(
              issues,
              'geo-offset-surface-invalid',
              `偏移面 ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.source`,
              id,
            )
          } else if (!collection.surfaceSourceLinks.has(id)) {
            collection.surfaceSourceLinks.set(id, {
              refs: [source],
              path: `${path}.source`,
              code: 'geo-offset-surface-invalid',
            })
          }
        }
        break
      }
      case 'shell-surface': {
        const source = readSurfaceRef(
          raw['source'],
          `${path}.source`,
          'geo-shell-surface-invalid',
          '壳来源 source',
          issues,
          collection,
          id,
        )
        const thickness = raw['thickness']
        if (!isFiniteNumber(thickness) || thickness <= 0) {
          pushIssue(
            issues,
            'geo-shell-surface-invalid',
            `壳壁厚 thickness 必须是大于 0 的有限数（当前 ${String(thickness)}）`,
            `${path}.thickness`,
            id,
          )
        }
        readSurfaceOptions(raw['options'], `${path}.options`, issues, id)
        if (source !== undefined && id !== undefined) {
          if (source === id) {
            pushIssue(
              issues,
              'geo-shell-surface-invalid',
              `壳面 ${id} 不能把自己作为 source（会形成自引用环）`,
              `${path}.source`,
              id,
            )
          } else if (!collection.surfaceSourceLinks.has(id)) {
            collection.surfaceSourceLinks.set(id, {
              refs: [source],
              path: `${path}.source`,
              code: 'geo-shell-surface-invalid',
            })
          }
        }
        break
      }
      case 'polysurface': {
        validatePolySurfaceObject(raw, path, id, issues, collection)
        break
      }
      case 'brep': {
        validateBrepObject(raw, path, id, issues)
        break
      }
      case 'linear-dimension': {
        const start = readRef(raw['start'], `${path}.start`, issues, id)
        const end = readRef(raw['end'], `${path}.end`, issues, id)
        if (start !== undefined) collection.refChecks.push({ ref: start, path: `${path}.start`, objectId: id })
        if (end !== undefined) collection.refChecks.push({ ref: end, path: `${path}.end`, objectId: id })
        // start/end 是点引用：同一 id 代表零长度测量，尺寸线没有方向，必须在文档层拒掉。
        if (start !== undefined && end !== undefined && start === end) {
          pushIssue(
            issues,
            'geo-annotation-invalid',
            `线性尺寸的测量起点和终点不能引用同一个点 ${start}`,
            `${path}.end`,
            id,
          )
        }
        if (!isVec3(raw['offset'])) {
          pushIssue(
            issues,
            'geo-annotation-invalid',
            'offset 必须是三个有限数字组成的位移向量（米）',
            `${path}.offset`,
            id,
          )
        }
        if (raw['textOverride'] !== undefined) {
          readAnnotationText(raw['textOverride'], `${path}.textOverride`, issues, id, 'textOverride ')
        }
        readAnnotationPrecision(raw['precision'], `${path}.precision`, issues, id)
        break
      }
      case 'text': {
        const position = readRef(raw['position'], `${path}.position`, issues, id)
        if (position !== undefined) {
          collection.refChecks.push({ ref: position, path: `${path}.position`, objectId: id })
        }
        readAnnotationText(raw['text'], `${path}.text`, issues, id, '文字内容 ')
        readAnnotationHeight(raw['height'], `${path}.height`, issues, id)
        if (raw['rotation'] !== undefined && !isFiniteNumber(raw['rotation'])) {
          pushIssue(
            issues,
            'geo-annotation-invalid',
            'rotation 必须是有限数字（弧度，缺省 0）',
            `${path}.rotation`,
            id,
          )
        }
        break
      }
      case 'leader': {
        const pointsValue = raw['points']
        if (!Array.isArray(pointsValue)) {
          pushIssue(
            issues,
            'geo-annotation-invalid',
            '引线 points 必须是点引用数组',
            `${path}.points`,
            id,
          )
        } else {
          if (pointsValue.length < 2) {
            pushIssue(
              issues,
              'geo-annotation-invalid',
              `引线至少需要 2 个点（当前 ${pointsValue.length} 个）`,
              `${path}.points`,
              id,
            )
          }
          const seen = new Set<GeoObjectId>()
          for (let pointIndex = 0; pointIndex < pointsValue.length; pointIndex += 1) {
            const ref = readRef(pointsValue[pointIndex], `${path}.points[${pointIndex}]`, issues, id)
            if (ref === undefined) continue
            collection.refChecks.push({
              ref,
              path: `${path}.points[${pointIndex}]`,
              objectId: id,
            })
            if (seen.has(ref)) {
              pushIssue(
                issues,
                'geo-annotation-invalid',
                `引线点 ${ref} 在同一引线内重复；请在数组里只保留一次`,
                `${path}.points[${pointIndex}]`,
                id,
              )
            } else {
              seen.add(ref)
            }
          }
        }
        readAnnotationText(raw['text'], `${path}.text`, issues, id, '引线文字 ')
        readAnnotationHeight(raw['height'], `${path}.height`, issues, id)
        break
      }
      case 'level': {
        const point = readRef(raw['point'], `${path}.point`, issues, id)
        if (point !== undefined) {
          collection.refChecks.push({ ref: point, path: `${path}.point`, objectId: id })
        }
        if (raw['textOverride'] !== undefined) {
          readAnnotationText(raw['textOverride'], `${path}.textOverride`, issues, id, 'textOverride ')
        }
        readAnnotationPrecision(raw['precision'], `${path}.precision`, issues, id)
        break
      }
      case 'block-definition': {
        readBlockDefinition(
          raw,
          path,
          id,
          issues,
          collection,
          tolerance,
          layerIds,
          scope.objectCache === true,
        )
        break
      }
      case 'block-instance': {
        readBlockInstance(raw, path, id, issues, collection, scope.definitionId)
        break
      }
      case 'mesh': {
        // 网格不引用其它对象：没有 refChecks/sourceChecks，几何字节在本函数里自校验。
        validateMeshObject(raw, path, id, issues)
        break
      }
      case 'line':
      case 'arc':
      case 'ellipse':
      case 'polyline':
      case 'polycurve': {
        const shape = readCurveShape(raw, path, issues, id, tolerance, collection, true)
        if (shape !== undefined) registerCurveShape(collection, id, shape, tolerance)
        break
      }
      case 'nurbs-curve': {
        validateNurbsCurveObject(
          raw,
          path,
          id,
          issues,
          tolerance,
          collection,
          scope.objectCache === true,
        )
        break
      }
      case 'nurbs-surface': {
        validateNurbsSurfaceObject(raw, path, id, issues, tolerance)
        break
      }
    }
  }

  return collection
}

function validateRefs(collection: ObjectCollection, issues: GeoIssue[]): void {
  for (const check of collection.refChecks) {
    const kind = collection.kinds.get(check.ref)
    if (kind === undefined) {
      pushIssue(issues, 'geo-ref-missing', `引用 ${check.ref} 在文档中不存在`, check.path, check.objectId)
    } else if (kind !== 'point') {
      pushIssue(
        issues,
        'geo-ref-kind-invalid',
        `引用 ${check.ref} 是 ${kind}，这里只能引用 point`,
        check.path,
        check.objectId,
      )
    }
  }
}

/** 内核能从其采样出 wire（≥2 个顶点）的曲线 kind。 */
function isWireCurveKind(kind: GeoObjectKind): boolean {
  return (
    kind === 'line' ||
    kind === 'arc' ||
    kind === 'ellipse' ||
    kind === 'polyline' ||
    kind === 'polycurve' ||
    kind === 'nurbs-curve' ||
    kind === 'trimmed-curve' ||
    kind === 'offset-curve'
  )
}

/** Newell 向量的原始值：方向是平面法向，长度 = 2 × 多边形面积。 */
function newellVectorOf(points: readonly Vec3[]): Vec3 {
  let x = 0
  let y = 0
  let z = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (current === undefined || next === undefined) continue
    x += (current[1] - next[1]) * (current[2] + next[2])
    y += (current[2] - next[2]) * (current[0] + next[0])
    z += (current[0] - next[0]) * (current[1] + next[1])
  }
  return [x, y, z]
}

/**
 * v4 曲面引用的**曲线**校验：存在、用途匹配（闭合/开放）、平面面不退化。
 *
 * 用途不匹配用具体曲面 kind 的错误码：修法完全不同（换成闭合曲线 vs. 换成任意
 * 曲线），不能借用点的 `geo-ref-kind-invalid`。
 */
function validateCurveRefs(
  collection: ObjectCollection,
  tolerance: number,
  issues: GeoIssue[],
): void {
  for (const check of collection.curveRefChecks) {
    const kind = collection.kinds.get(check.ref)
    if (kind === undefined) {
      pushIssue(issues, 'geo-ref-missing', `引用 ${check.ref} 在文档中不存在`, check.path, check.objectId)
      continue
    }
    if (check.requirement === 'wire') {
      if (!isWireCurveKind(kind)) {
        pushIssue(
          issues,
          check.code,
          `${check.label} 引用的 ${check.ref} 是 ${kind}，不能当曲线使用：` +
            '只接受 nurbs-curve / trimmed-curve / offset-curve',
          check.path,
          check.objectId,
        )
      }
      continue
    }
    if (!isWireCurveKind(kind)) {
      pushIssue(
        issues,
        check.code,
        `${check.label} 引用的 ${check.ref} 是 ${kind}，不能当闭合轮廓：` +
          '只接受曲线对象（line/arc/ellipse/polyline/polycurve/nurbs-curve 及其 trimmed/offset）',
        check.path,
        check.objectId,
      )
      continue
    }
    const shape = collection.curveShapes.get(check.ref)
    if (shape?.closed !== true) {
      pushIssue(
        issues,
        check.code,
        `${check.label} 引用的 ${check.ref} 是开放曲线：` +
          '请把曲线闭合（polyline/polycurve 的 closed 置 true，或让首尾端点重合）',
        check.path,
        check.objectId,
      )
      continue
    }
    // 平面面：外边界能精确点数（类型化折线）时用 Newell 面积判退化。
    if (check.planarBoundary === true && shape.curveKind === 'polyline') {
      const vertices = shape.vertices
      if (vertices !== undefined) {
        const area = Math.hypot(...newellVectorOf(vertices)) / 2
        if (!(area > tolerance)) {
          pushIssue(
            issues,
            'geo-surface-degenerate',
            `平面面 ${check.objectId ?? '(无 id)'} 的边界 ${check.ref} 围不出面积` +
              `（Newell 面积 ${area} ≤ 容差 ${tolerance}）：顶点共线或重合`,
            check.path,
            check.objectId,
          )
        }
      }
    }
  }

  /*
   * 放样截面等点数：只对"精确点数"的曲线（primitive 为 polyline 的顶点数 /
   * spline 的拟合点数）判定；圆/椭圆/自由 NURBS 的采样点数由节点与内核口径决定，
   * 文档层不猜。
   */
  for (const group of collection.loftSectionChecks) {
    const counts: number[] = []
    let allExact = true
    for (const ref of group.sections) {
      const shape = collection.curveShapes.get(ref)
      const count = shape?.pointCount
      if (count === undefined) {
        allExact = false
        break
      }
      counts.push(count)
    }
    if (!allExact || counts.length < 2) continue
    const expected = counts[0]
    if (expected === undefined) continue
    for (let index = 1; index < counts.length; index += 1) {
      const actual = counts[index]
      if (actual !== undefined && actual !== expected) {
        pushIssue(
          issues,
          'geo-loft-surface-invalid',
          `放样各截面点数必须一致（第 0 个截面 ${expected} 点，第 ${index} 个截面 ${actual} 点）`,
          `${group.path}[${index}]`,
          group.objectId,
        )
      }
    }
  }
}

/**
 * v4 曲面之间的引用校验：trimmed.source / joined.sources 必须存在、是曲面、无环。
 *
 * 环检测与曲线来源链同一套做法：来源只能指向"更内层"的曲面，合法文档是一棵
 * 森林；每个环只报一次，避免环内每个节点各报一条。
 */
function validateSurfaceRefs(collection: ObjectCollection, issues: GeoIssue[]): void {
  for (const check of collection.surfaceRefChecks) {
    const kind = collection.kinds.get(check.ref)
    if (kind === undefined) {
      pushIssue(issues, 'geo-ref-missing', `引用 ${check.ref} 在文档中不存在`, check.path, check.objectId)
      continue
    }
    if (!isSurfaceKind(kind)) {
      pushIssue(
        issues,
        check.code,
        `${check.label} 引用的 ${check.ref} 是 ${kind}，不是曲面：` +
          'trimmed/joined 只能引用 planar/extrude/revolve/loft/sweep/patch/trimmed/joined 曲面',
        check.path,
        check.objectId,
      )
    }
  }

  const checked = new Set<GeoObjectId>()
  for (const [id, link] of collection.surfaceSourceLinks) {
    const trail: GeoObjectId[] = []
    const inTrail = new Set<GeoObjectId>()
    let current: GeoObjectId | undefined = id
    while (current !== undefined) {
      if (checked.has(current)) break
      if (inTrail.has(current)) {
        const cycleStart = trail.indexOf(current)
        const cycle = [...trail.slice(cycleStart), current]
        const cycleLink = collection.surfaceSourceLinks.get(current) ?? link
        pushIssue(
          issues,
          cycleLink.code,
          `曲面来源链成环：${cycle.join(' → ')}；trimmed/joined 只能引用更内层的曲面`,
          cycleLink.path,
          current,
        )
        break
      }
      inTrail.add(current)
      trail.push(current)
      const next = collection.surfaceSourceLinks.get(current)
      // 一条边可能有多个来源（joined）；成环检测只沿第一条走，环仍会被任一路径发现。
      current = next?.refs[0]
    }
    for (const visited of trail) checked.add(visited)
  }
}

/**
 * trimmed/offset 的 source 校验：存在、可内核化、无环。
 *
 * 存在性复用 `geo-ref-missing`（客户端只要知道“引用的对象没了”）；类型不符走
 * 具体曲线码，错误信息必须给出可操作改法。
 */
/** 沿 trimmed/offset 的 source 链找到最内层 base 曲线的种类；成环/缺失返回 undefined。 */
function baseCurveKindOf(
  collection: ObjectCollection,
  source: GeoObjectId,
): GeoCurveKind | undefined {
  let current: GeoObjectId | undefined = source
  const seen = new Set<GeoObjectId>()
  while (current !== undefined) {
    if (seen.has(current)) return undefined
    seen.add(current)
    const kind = collection.kinds.get(current)
    if (kind === undefined) return undefined
    if (kind === 'trimmed-curve' || kind === 'offset-curve') {
      const link = collection.curveSourceLinks.get(current)
      current = link?.source
      continue
    }
    return collection.curveShapes.get(current)?.curveKind
  }
  return undefined
}

function validateCurveSources(collection: ObjectCollection, issues: GeoIssue[]): void {
  for (const check of collection.curveSourceChecks) {
    const kind = collection.kinds.get(check.source)
    if (kind === undefined) {
      pushIssue(
        issues,
        'geo-ref-missing',
        `引用 ${check.source} 在文档中不存在`,
        check.path,
        check.objectId,
      )
      continue
    }
    if (!isKernelCurveKind(kind)) {
      const label = check.code === 'geo-trimmed-curve-invalid' ? 'trimmed-curve' : 'offset-curve'
      pushIssue(
        issues,
        check.code,
        curveSourceKindMessage(label, check.source, kind),
        check.path,
        check.objectId,
      )
      continue
    }
    // offset 的内核实现只支持圆/弧/椭圆；自由 NURBS/样条可以 trim，但 offset 会 422。
    // 文档层提前拒绝，避免“能保存、一调内核就失败”的假成功。
    if (check.code === 'geo-offset-curve-invalid') {
      const baseKind = baseCurveKindOf(collection, check.source)
      if (baseKind !== 'arc' && baseKind !== 'ellipse') {
        pushIssue(
          issues,
          'geo-offset-curve-invalid',
          `offset-curve ${check.objectId} 的 source ${check.source} 基础曲线是 ` +
            `${baseKind ?? '自由 NURBS'}：内核 offset 只支持圆/弧/椭圆` +
            '（弧与整圆都是 arc）；请改用圆/弧/椭圆作为源',
          check.path,
          check.objectId,
        )
      }
    }
  }

  /*
   * 成环检测：source 只可能指向更内层的曲线，合法文档的引用图是一棵森林。
   * 从每个 trimmed/offset 向上走，撞到已检查节点就停；撞回本次路径说明成环。
   * 同一个环只报一次（`checked` 收掉整条访问路径），否则环里每个节点各报一条。
   */
  const checked = new Set<GeoObjectId>()
  for (const [id, link] of collection.curveSourceLinks) {
    let current: GeoObjectId | undefined = id
    const trail: GeoObjectId[] = []
    const inTrail = new Set<GeoObjectId>()
    while (current !== undefined) {
      if (checked.has(current)) break
      if (inTrail.has(current)) {
        const cycleStart = trail.indexOf(current)
        const cycle = [...trail.slice(cycleStart), current]
        const cycleLink = collection.curveSourceLinks.get(current) ?? link
        pushIssue(
          issues,
          cycleLink.code,
          `曲线来源链成环：${cycle.join(' → ')}；trimmed/offset 只能引用更内层的曲线`,
          cycleLink.path,
          current,
        )
        break
      }
      inTrail.add(current)
      trail.push(current)
      current = collection.curveSourceLinks.get(current)?.source
    }
    for (const visited of trail) checked.add(visited)
  }
}

/**
 * 块实例的 definitionId 校验（存在、必须是块定义）与**嵌套成环**检测。
 *
 * 合法文档里“定义 → 内嵌实例 → 另一个定义”是一条 DAG 的边：定义可以嵌套定义，
 * 但不能绕回自己（否则实例化会无限递归、包围盒/炸开也没有终止点）。成环只可能
 * 沿定义内部的实例边发生，因此邻接表只收 `ownerDefinitionId !== undefined` 的
 * 检查；顶层实例的引用不参与环（它只是文档里的一个叶节点）。
 *
 * 一个定义里可以放多个嵌套实例，所以这里用 DFS 而不是像图层父链那样单指针爬；
 * `visited` 收掉整棵子树，同一个环只报一次。
 */
function validateBlockRefs(collection: ObjectCollection, issues: GeoIssue[]): void {
  for (const check of collection.blockInstanceChecks) {
    const kind = collection.kinds.get(check.ref)
    if (kind === undefined) {
      pushIssue(
        issues,
        'geo-block-ref-missing',
        `块实例引用的定义 ${check.ref} 在文档中不存在；请先创建块定义，或改正 definitionId`,
        check.path,
        check.objectId,
      )
      continue
    }
    if (kind !== 'block-definition') {
      pushIssue(
        issues,
        'geo-block-ref-missing',
        `块实例引用的 ${check.ref} 是 ${kind}，不是块定义；` +
          'definitionId 只能指向 block-definition（blk-N）',
        check.path,
        check.objectId,
      )
    }
  }

  const edges = new Map<GeoObjectId, { ref: GeoObjectId; path: string; objectId?: GeoObjectId }[]>()
  for (const check of collection.blockInstanceChecks) {
    if (check.ownerDefinitionId === undefined) continue
    if (collection.kinds.get(check.ref) !== 'block-definition') continue
    const list = edges.get(check.ownerDefinitionId)
    const edge: { ref: GeoObjectId; path: string; objectId?: GeoObjectId } = {
      ref: check.ref,
      path: check.path,
    }
    if (check.objectId !== undefined) edge.objectId = check.objectId
    if (list === undefined) edges.set(check.ownerDefinitionId, [edge])
    else list.push(edge)
  }

  const visited = new Set<GeoObjectId>()
  const stack: GeoObjectId[] = []
  const inStack = new Set<GeoObjectId>()

  const visit = (node: GeoObjectId): void => {
    if (visited.has(node)) return
    if (inStack.has(node)) {
      const cycleStart = stack.indexOf(node)
      const cycle = [...stack.slice(cycleStart), node]
      const tail = stack[stack.length - 1]
      const closing =
        tail === undefined ? undefined : edges.get(tail)?.find((edge) => edge.ref === node)
      pushIssue(
        issues,
        'geo-block-cycle',
        `块定义嵌套成环：${cycle.join(' → ')}；块实例只能引用不回到自身的定义`,
        closing?.path,
        // 报在“回边”的实例上：用户要从那条嵌套实例改起。
        closing?.objectId ?? node,
      )
      return
    }
    inStack.add(node)
    stack.push(node)
    for (const edge of edges.get(node) ?? []) visit(edge.ref)
    stack.pop()
    inStack.delete(node)
    visited.add(node)
  }

  for (const owner of edges.keys()) visit(owner)
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function validateDocument(value: unknown, objectCache = false): GeoIssue[] {
  const issues: GeoIssue[] = []
  if (!isRecord(value)) {
    pushIssue(issues, 'geo-document-invalid', '文档必须是对象')
    return issues
  }

  const format = value['format']
  if (format === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 format 字段', 'format')
  } else if (format !== 'bio-arch') {
    pushIssue(issues, 'geo-format-unsupported', `不支持的文档格式：${String(format)}（只支持 bio-arch）`, 'format')
  }

  const version = value['version']
  if (version === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 version 字段', 'version')
  } else if (version !== ARCH_DOCUMENT_VERSION) {
    pushIssue(
      issues,
      'geo-version-unsupported',
      `不支持的文档版本：${String(version)}（只支持 ${ARCH_DOCUMENT_VERSION}；` +
        '曲线统一后不提供旧版本迁移，请用旧版客户端重新导出）',
      'version',
    )
    // 版本不是 5 时旧版图层/对象结构都不适用，继续检查只会产生“缺少 layers /
    // layerId / 旧曲线 kind”的噪声，掩盖真正该做的事（重新导出）。
    return issues
  }

  const units = value['units']
  if (units === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 units 字段', 'units')
  } else if (units !== 'm') {
    pushIssue(issues, 'geo-units-unsupported', `不支持的单位：${String(units)}（只支持 m）`, 'units')
  }

  let tolerance = FALLBACK_TOLERANCE
  const toleranceValue = value['tolerance']
  if (toleranceValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 tolerance 字段', 'tolerance')
  } else if (
    typeof toleranceValue !== 'number' ||
    !Number.isFinite(toleranceValue) ||
    toleranceValue <= 0
  ) {
    pushIssue(issues, 'geo-tolerance-invalid', 'tolerance 必须是有限且大于 0 的米制容差', 'tolerance')
  } else {
    tolerance = toleranceValue
  }

  const layers = collectLayers(value['layers'], issues)

  const currentLayerValue = value['currentLayerId']
  if (typeof currentLayerValue !== 'string' || currentLayerValue === '') {
    pushIssue(
      issues,
      'geo-layer-invalid',
      '缺少 currentLayerId（新建对象进入的图层，必须是图层 id 字符串）',
      'currentLayerId',
    )
  } else if (!LAYER_ID_PATTERN.test(currentLayerValue)) {
    pushIssue(
      issues,
      'geo-layer-invalid',
      `currentLayerId 必须形如 ly-1，实际是 ${currentLayerValue}`,
      'currentLayerId',
    )
  } else if (!layers.ids.has(currentLayerValue)) {
    pushIssue(
      issues,
      'geo-layer-ref-missing',
      `currentLayerId ${currentLayerValue} 在 layers 中不存在`,
      'currentLayerId',
    )
  }

  const countersValue = value['counters']
  if (countersValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 counters 字段', 'counters')
  } else if (!isRecord(countersValue)) {
    pushIssue(issues, 'geo-counters-invalid', 'counters 必须是对象', 'counters')
  } else {
    validateCounters(countersValue, issues)
  }

  const objectsValue = value['objects']
  let collection = emptyCollection()
  if (objectsValue === undefined) {
    pushIssue(issues, 'geo-document-invalid', '缺少 objects 字段', 'objects')
  } else if (!Array.isArray(objectsValue)) {
    pushIssue(issues, 'geo-objects-invalid', 'objects 必须是数组', 'objects')
  } else {
    collection = collectObjects(objectsValue, tolerance, issues, layers.ids, { objectCache })
  }

  validateRefs(collection, issues)
  validateCurveRefs(collection, tolerance, issues)
  validateSurfaceRefs(collection, issues)
  validateCurveSources(collection, issues)
  validateBlockRefs(collection, issues)
  // R5：组/选择集/文档级用户字符串必须在对象表建好后判成员存在性。
  validateDocumentLibraries(value, collection, issues)
  return issues
}

/**
 * 校验任意输入；**不抛异常**。畸形到连字段访问都会抛错时（如恶意 Proxy），
 * 退化为一条 `geo-document-invalid`，而不是让调用方崩溃。
 */
export function validateArchDocument(
  value: unknown,
  options?: { readonly objectCache?: boolean },
): GeoIssue[] {
  try {
    return validateDocument(value, options?.objectCache === true)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return [
      {
        code: 'geo-document-invalid',
        message: `文档校验遇到无法读取的输入：${detail}`,
        severity: 'error',
      },
    ]
  }
}

export function hasGeoErrors(issues: readonly GeoIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error')
}
