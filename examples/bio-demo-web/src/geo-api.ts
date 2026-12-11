/**
 * `/api/geo/*` 的请求处理层：**纯函数 + `GeoStore`**，不碰 `request` / `response`。
 *
 * 这样拆开的原因是：HTTP 帧（读 body、状态码）只是传输细节，真正会出错的决策
 * 是"这个 body 能不能变成一个几何对象"、"删除被引用对象该回什么"。把这些放在
 * 可单测的同步函数里，`server.ts` 就只剩能力门禁与三行适配，验收脚本与单测看到
 * 的是同一套错误码与响应体。
 *
 * 本模块只做**字段形状**校验；几何有效性（端点重合、面退化、引用缺失、id 前缀）
 * 交给 `bio-geo` 的校验器与 `GeoStore` 的写闸门——那里已经有一份逐条 issue 的
 * 实现，这里再抄一遍必然漂移。
 *
 * 曲线统一后（Stage 3b）`nurbs-curve` 是唯一的曲线 kind：初等曲线用请求里的
 * `primitive` 提示表达，本模块调用 `bio-geo` 的 `lineToNurbs` 等构造器写成**精确**
 * 有理 NURBS 后再交给 store（提示随对象落盘，读几何仍以极点/权/节点为准）。
 * 构造器对退化输入返回 undefined，这里翻成 422 `geo-nurbs-curve-invalid`——
 * 与写闸门同档，不把"换一组几何参数"伪装成"字段写错了"。
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  arcToNurbs,
  circleToNurbs,
  cloneArchDocument,
  cloneGeoObject,
  decodeMeshBase64,
  decodeMeshQuadBase64,
  ellipseToNurbs,
  emptyArchDocument,
  findGeoObject,
  geoCounterFieldOf,
  hasGeoErrors,
  isSurfaceKind,
  lineToNurbs,
  nextGeoObjectId,
  parseArchDocument,
  polylineToNurbs,
  resolveCurveChain,
  resolvePoint,
  resolveSurfaceChain,
  serializeArchDocument,
  GEO_POLYSURFACE_BREP_CODECS,
  splineToNurbs,
  validateArchDocument,
  withCounterBumped,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoCounters,
  GeoCurvePrimitiveInput,
  GeoCurveShape,
  GeoIssue,
  GeoLayerId,
  GeoMeshInput,
  GeoMeshQuadInput,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoObjectId,
  GeoObjectKind,
  GeoPolySurfaceBrep,
  GeoPolySurfaceEditStep,
  GeoPolySurfaceTopology,
  GeoStyle,
  GeoSurfaceOptions,
  GeoTrimKeep,
  GeoUserDataEntry,
  Vec3,
} from '@building-in-one/bio-geo'
import { GeoStore, GeoStoreError, UPDATE_LABELS } from '@building-in-one/bio-geo-model'
import type {
  CreateLayerInput,
  GeoDocumentMetadataPatch,
  GeoGroupAction,
  GeoObjectUpdate,
  GeoObjectUpdatePatch,
  GeoPointInput,
  GeoSelectionSetAction,
  PlanarSurfaceInput,
  SurfaceCurveInput,
  UpdateLayerPatch,
} from '@building-in-one/bio-geo-model'
import {
  Bio3dmError,
  export3dm as export3dmFile,
  import3dm as import3dmFile,
} from '@building-in-one/bio-3dm'
import type { Export3dmResult, Import3dmResult } from '@building-in-one/bio-3dm'
import {
  errorFromUnknown,
  httpStatusOf,
  parseGeoCurveDivideRequest,
  parseGeoCurveKnotInsert,
  parseGeoCurveKnotRemoval,
  parseGeoCurveOffsetDistance,
  parseGeoCurveSpec,
  parseGeoCurveTrimRange,
  parseGeoNurbsCurveSpec,
  requireKernelFeature,
  solidError,
} from '@building-in-one/bio-solid'
import type {
  GeoCurveKernel,
  GeoCurveKnotEditResult,
  GeoCurveSelfIntersectKernel,
  GeoCurveSelfIntersectPoint,
  KernelCapabilities,
} from '@building-in-one/bio-solid'

import type { GeoDxfCreateInput } from './geo-dxf.ts'

/** 几何文档在 `DATA_DIR` 下的文件名（保存/打开共用，测试也按它定位）。 */
export const GEO_DOCUMENT_FILENAME = 'arch-geo.json'

export interface GeoApiResponse {
  status: number
  body: Record<string, unknown>
}

export interface GeoApiOptions {
  readonly dataDir: string
}

/**
 * 写入响应的**增量模式**选项（P1 增量文档协议）。
 *
 * `delta=true` 时成功响应只带 `{revision, changed, deleted, ...}`，不再带整份
 * `document`；请求层（`server.ts`）按 `X-Bio-Delta: 1` 请求头统一传入。未开启
 * 时保持旧响应 `{document}`，其它客户端/旧测试不受影响。
 *
 * 无 body 的写动作（undo/redo/open/new）也要显式传这个选项：它们同样会改变
 * 文档与 revision。
 */
export interface GeoWriteOptions {
  readonly delta?: boolean
}

/**
 * 增量响应里的一项：对象在新数组中的**最终位置** + 完整对象。
 *
 * 同一次响应内的 `index` 按新数组升序给出；客户端按升序 splice 就能一次到位。
 */
export interface GeoDeltaChange {
  readonly id: GeoObjectId
  readonly index: number
  readonly object: GeoObjectDef
}

/**
 * 增量响应的公共形状。
 *
 * 除协议要求的 `revision/changed/deleted/history` 外，这里额外带**文档级小字段**
 * （layers/currentLayerId/counters）：图层写、新建对象都会改它们，而它们不是
 * GeoObject，只靠 changed/deleted 无法让客户端与 full document 逐字段一致。
 * 它们是整份小数组/小对象（图标量级），不违背“不返回 document”。
 */
export interface GeoDeltaPayload {
  ok: true
  revision: number
  changed: GeoDeltaChange[]
  deleted: GeoObjectId[]
  history: unknown
  layers?: readonly unknown[]
  currentLayerId?: string
  counters?: unknown
}

/** 块编辑会话的只读视图（随状态响应下发；`objectCount` 是定义内部对象数）。 */
export interface BlockEditView {
  readonly definitionId: GeoObjectId
  readonly name: string
  readonly layerId: GeoLayerId
  readonly objectCount: number
}

/**
 * `createGeoService` 的返回类型。
 *
 * `store` 暴露出来是为了让 cad3d 的后续接线（M1b 内核）能复用同一份内存文档，
 * 而不是每个请求各自 new 一个 store——撤销历史属于会话，必须跨请求累积。
 */
export interface GeoService {
  /** 当前活动 store：块编辑模式下是“定义局部几何”的临时 store（P251）。 */
  readonly store: GeoStore
  /**
   * 当前块编辑模式；`null` = 普通文档模式。
   *
   * 块编辑是**会话态**而不是文档字段：进入时服务把活动文档换成定义内部几何，
   * 保存/取消后换回原文档。状态随每份响应下发，客户端不需要自己记。
   */
  readonly blockEdit: BlockEditView | null
  state(): GeoApiResponse
  /**
   * `POST /api/geo/block/edit/open`：`{id}`，进入块定义编辑模式。
   *
   * 定义含嵌套实例时明确拒绝（422 `geo-block-edit-nested`）：嵌套定义在块编辑器
   * 里只读/不可编辑是 B2 的明确范围限制，不做半吊子支持。
   */
  beginBlockEdit(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/block/edit/save`：`{name?}`，把编辑中的局部几何写回定义。
   *
   * 一次保存 = 真实文档的一条 undo（标签「编辑块定义」）；实例通过文档层查询
   * 立即随动。校验失败留在编辑模式（改动不丢），返回服务端原文。
   */
  saveBlockEdit(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /** `POST /api/geo/block/edit/cancel`：丢弃编辑改动，回到真实文档（不产生 undo）。 */
  cancelBlockEdit(options?: GeoWriteOptions): GeoApiResponse
  create(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/objects/batch`：一次提交多个创建 spec，**只产生一条 undo**；
   * 任一 spec 非法/引用的对象不存在时整批回滚（零写入）。
   */
  createBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  update(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/update/batch`：`{patches:[{id, patch}]}`，整批一次写入
   * （一条 undo）；任一条非法时整批回滚（零写入）。
   */
  updateBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/document`：`{userStrings?, userData?}`，文档级元数据
   * （3dm document user strings / user data）。一次调用 = 一条 undo；
   * 键存在 = 整体替换，`{}` / `[]` = 清空。
   */
  updateDocument(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/groups`：`{actions:[{op:'create'|'update'|'delete', …}],
   * clearLegacyObjectIds?:[…]}`，一次动作数组 = 一条 undo。
   *
   * 组是文档结构（R5 `document.groups`）。`clearLegacyObjectIds` 是旧
   * `style.group` 的兼容迁移：与组写在同一个提交里清空旧字段，避免 UI 里
   * 出现“文档组 + 旧虚拟组”两份。
   */
  groupBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /** `POST /api/geo/selection-sets`：`{actions:[…]}`，一次动作数组 = 一条 undo。 */
  selectionSetBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/polysurfaces/recapture`：`{id, brep, topology, mesh, area,
   * bounds, valid}`。
   *
   * 面级编辑后的**重建**入口（P266）：用内核重新捕获的完整快照替换多重曲面的
   * 几何字段，一条 undo。为什么不复用 `update`：几何字段在 `update` 里刻意 400
   * （改几何只能重新 capture），重建是那条 capture 路径的文档侧终点，必须自带
   * 完整快照而不是增量补丁。
   */
  recapturePolySurface(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `GET /api/geo/surface-spec?objectId=sf-1`：把文档曲面的点引用解析成与内核
   * `GeoSurfaceSpec` 结构相同的纯对象，供 UI 调 `/api/geo/surface`。
   */
  surfaceSpec(objectId: string | null): GeoApiResponse
  /**
   * `GET /api/geo/curve-spec?objectId=cv-3`：把 trimmed/offset 的来源链解成
   * 内核可直接执行的 spec + 步骤序列（base → trim → offset）。
   */
  curveSpec(objectId: string | null): GeoApiResponse
  remove(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /** 新建图层（`POST /api/geo/layers`）；对象新建时归属当前层。 */
  createLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  updateLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  deleteLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  setCurrentLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  assignLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/block/explode`：`{id}`，把块实例炸开成普通几何。
   *
   * 一次写入 = 一条 undo；缺定义/成环，以及**偏移曲线**遇非等比缩放（距离是标量，
   * 没有精确定义）→ 422 `geo-block-explode-failed`。NURBS 曲线本身在非等比缩放下
   * 精确：炸开对极点做仿射变换并丢弃 primitive 提示。
   */
  explodeBlock(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  undo(options?: GeoWriteOptions): GeoApiResponse
  redo(options?: GeoWriteOptions): GeoApiResponse
  /** 空文档 + 清历史（`/api/geo/new`）。 */
  reset(options?: GeoWriteOptions): GeoApiResponse
  /** 原子写 `dataDir/arch-geo.json`；不改文档、不改历史。 */
  save(): GeoApiResponse
  /**
   * `POST /api/geo/save-as`：把当前文档原子写到 `dataDir/<name>.json`。
   *
   * 这是用户命名的真实落盘（返回绝对 path）；非法文件名/磁盘写失败走
   * 400/422 可读错误，不返回假成功。
   */
  saveAs(body: unknown): GeoApiResponse
  /** 读文件、校验、`load`（清历史）。 */
  open(options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/import-3dm`：请求体 `{bytesBase64}`，3dm 字节 → ArchDocument，
   * **整体替换**当前文档（一条历史都不留：导入不是可撤销的编辑）。
   * 成功体 `{ok, document, history, warnings}`；坏文件 400 `geo-3dm-invalid`。
   */
  import3dm(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /**
   * 原生 3dm 按路径导入的写入终点（`/api/geo/import-3dm-path`）：
   * 已解析好的文档 → 整体替换当前文档。替换成功同样 +1 revision 并更新缓存，
   * 失败保持当前文档不变（与 `import3dm` 同一口径）。
   */
  importParsedDocument(
    document: ArchDocument,
    options?: GeoWriteOptions,
  ): GeoApiResponse
  /**
   * `POST /api/geo/export-3dm`：当前文档 → 3dm 字节。
   * 成功体 `{ok, filename, bytesBase64, warnings}`；生成失败 422
   * `geo-3dm-export-failed`（文档本身由 store 保证合法，失败只可能是编码层）。
   *
   * `brepBytes`：原生 sidecar（`--write-brep-json`）预生成的 Brep 3dm；文档含
   * `brep` 对象时由路由层先算好再传进来（服务层本身不 spawn 进程）。缺省时
   * 文档含 brep 会由 `bio-3dm` 显式报 `bio-3dm-brep-writer-missing`。
   */
  export3dm(brepBytes?: Uint8Array): GeoApiResponse
  /**
   * 当前文档的**只读引用**（不深拷贝）：导出 brep 时路由层需要把整份文档交给
   * `bio-3dm-native`，而 `state()` 会深拷贝约 200 MB（30k brep）的文档。
   * 调用方不得修改。
   */
  documentRef(): ArchDocument
  /**
   * `POST /api/geo/import-dxf` 的写入终点：把转换好的曲线**一次批量创建**
   * （一条 undo）。转换/单位/解析由 `geo-dxf-api.ts` 先做完；这里只负责
   * store 写入与快照，失败时整批零写入（`createObjects` 的既有语义）。
   */
  importDxf(objects: readonly GeoDxfCreateInput[], options?: GeoWriteOptions): GeoApiResponse
  /**
   * `POST /api/geo/script`：`{actions:[create|update|delete...]}`，原子执行、
   * 一条 undo；任一动作失败零写入。
   */
  script(body: unknown, options?: GeoWriteOptions): GeoApiResponse
  /** `GET /api/geo/ai/tools`：工具表（名称/说明/JSON Schema/影响面）。 */
  aiTools(): GeoApiResponse
  /**
   * `POST /api/geo/ai/call`：`{tool,args,confirm?}`。read 返回状态/对象摘要；
   * create 走批量创建（一条 undo）；destructive 未传 `confirm:true` 时 409
   * `geo-confirm-required`（消息列出将删 id/数量）。
   */
  aiCall(body: unknown, options?: GeoWriteOptions): GeoApiResponse
}

/**
 * AI 工具的影响面（ADR-0016 的确认闸门级别）：
 *  - `read`：只读，不写文档、不产生历史；
 *  - `create`：写文档，产生一条 undo，可撤销；
 *  - `destructive`：删除数据，必须由调用方显式 `confirm: true`，否则 409。
 */
export type GeoAiToolImpact = 'read' | 'create' | 'destructive'

/** 工具参数的简单 JSON Schema：只用到 type/properties/required。 */
export interface GeoAiInputSchema {
  readonly type: 'object'
  readonly properties: Readonly<Record<string, unknown>>
  readonly required: readonly string[]
}

/** 工具表的一项。客户端对话框、LLM 工具声明与验收脚本共用这一份。 */
export interface GeoAiToolDefinition {
  readonly name: string
  readonly description: string
  readonly impact: GeoAiToolImpact
  readonly inputSchema: GeoAiInputSchema
}

/**
 * delta 写响应的内部标记：`writeSnapshot` 提前省掉 document 深拷贝时打上，
 * `finishWrite` 据此确认“没有 document 是设计如此”，而不是读工具没文档。
 * Symbol 随对象展开复制、不会被 JSON.stringify 序列化。
 */
const DELTA_SNAPSHOT = Symbol('bio-geo-delta-snapshot')

/** Symbol 标记的读取（TS 不允许用 unique symbol 直接索引 string 记录）。 */
function readSnapshotMarker(body: Record<string, unknown>): boolean {
  return (body as Record<PropertyKey, unknown>)[DELTA_SNAPSHOT] === true
}

const AI_VEC3 = Object.freeze({
  type: 'array',
  items: { type: 'number' },
  minItems: 3,
  maxItems: 3,
  description: '[x, y, z]（米）',
})

const AI_LAYER_ID = Object.freeze({
  type: 'string',
  description: '目标图层 id（缺省 = 当前图层，如 ly-1）',
})

/**
 * M8 几何 AI 工具表。
 *
 * 这些工具是几何编排的**唯一稳定入口**：HTTP 路由、cad3d 对话框与后续 LLM
 * 调用都从这里取 name/description/inputSchema/impact，避免三处各维护一份清单。
 * 工具本身只描述“要什么参数”，语义校验在 service 里复用 store 的写闸门。
 */
export const GEO_AI_TOOLS: readonly GeoAiToolDefinition[] = [
  {
    name: 'cad.get_state',
    description: '读取当前几何文档摘要：对象数、各类型计数、图层数与撤销历史。',
    impact: 'read',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'cad.list_objects',
    description: '列出几何对象摘要（id/kind/layerId/名称），可按 kind 过滤。',
    impact: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '可选的对象类型，如 point / nurbs-curve / nurbs-surface' },
      },
      required: [],
    },
  },
  {
    name: 'cad.create_point',
    description: '按坐标创建一个点对象。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: { point: AI_VEC3, layerId: AI_LAYER_ID },
      required: ['point'],
    },
  },
  {
    name: 'cad.create_line',
    description:
      '创建直线：start/end 传 [x,y,z] 坐标，也兼容已有点 id（服务端解析成坐标）；' +
      '落盘为 nurbs-curve + line 提示（精确一次 NURBS），不会额外创建端点 point。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        start: {
          type: ['array', 'string'],
          items: { type: 'number' },
          description: '[x,y,z] 坐标或已有点 id（如 pt-1）',
        },
        end: {
          type: ['array', 'string'],
          items: { type: 'number' },
          description: '[x,y,z] 坐标或已有点 id（如 pt-2）',
        },
        layerId: AI_LAYER_ID,
      },
      required: ['start', 'end'],
    },
  },
  {
    name: 'cad.create_circle',
    description:
      '创建圆：圆心坐标 + 法向 + 半径；法向缺省 +Z。落盘为 nurbs-curve + circle 提示' +
      '（4 段 90° 的精确有理二次圆，不建 point）。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        center: AI_VEC3,
        normal: { ...AI_VEC3, description: '平面法向，缺省 [0,0,1]' },
        radius: { type: 'number', description: '半径（m，必须 > 容差）' },
        layerId: AI_LAYER_ID,
      },
      required: ['center', 'radius'],
    },
  },
  {
    name: 'cad.create_spline',
    description:
      '过拟合点创建样条：fitPoints 是坐标数组，closed 表示首尾闭合；落盘为 nurbs-curve + ' +
      'spline 提示（向心 Catmull-Rom 转三次 NURBS），不建 point。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        fitPoints: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          minItems: 2,
          description: '拟合点坐标数组 [[x,y,z], ...]',
        },
        closed: { type: 'boolean', description: '是否首尾闭合（缺省 false）' },
        layerId: AI_LAYER_ID,
      },
      required: ['fitPoints'],
    },
  },
  {
    name: 'cad.create_planar_surface',
    description:
      '创建平面面：可给闭合曲线边界（boundaries，曲线 id 数组），或给三个点坐标（origin/u/v，' +
      '自动生成 4 角闭合 nurbs-curve 轮廓）。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        boundaries: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: '闭合平面曲线 id 数组（cv-N；首条是外边界）',
        },
        origin: AI_VEC3,
        u: { ...AI_VEC3, description: 'u 方向的邻点坐标（不是向量；旧格式）' },
        v: { ...AI_VEC3, description: 'v 方向的邻点坐标（不是向量；旧格式）' },
        layerId: AI_LAYER_ID,
      },
      required: [],
    },
  },
  {
    name: 'cad.create_extrude_surface',
    description:
      '把闭合轮廓曲线（曲线 id）沿 vector 拉伸成曲面；也接受点 id 数组（按闭合折线轮廓曲线处理）。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          anyOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 3 },
          ],
          description: '闭合轮廓曲线 id（cv-N），或旧点 id 数组（≥3、互不重复）',
        },
        vector: { ...AI_VEC3, description: '拉伸向量（同时表达方向与长度）' },
        layerId: AI_LAYER_ID,
      },
      required: ['profile', 'vector'],
    },
  },
  {
    name: 'cad.delete_objects',
    description:
      '删除多个几何对象；必须传 confirm:true，未确认时服务端 409 并列出将删 id/数量。',
    impact: 'destructive',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: '要删除的对象 id 数组',
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'cad.run_script',
    description: '执行一段脚本事务（create/update/delete），原子写入且只产生一条 undo。',
    impact: 'create',
    inputSchema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          items: { type: 'object' },
          description: '脚本动作数组，与 POST /api/geo/script 的 actions 同形',
        },
      },
      required: ['actions'],
    },
  },
]

/** 按 name 查工具表；未知名字返回 undefined（HTTP 层据此 404）。 */
export function geoAiTool(name: string): GeoAiToolDefinition | undefined {
  return GEO_AI_TOOLS.find((tool) => tool.name === name)
}

/**
 * 创建请求只接受这些顶层字段；多余字段报 400，不静默忽略。
 *
 * 曲线统一后只剩 `nurbs-curve` 一种曲线 kind：初等曲线（线/折线/圆/弧/椭圆/
 * 样条）用 `primitive` 字段表达，服务端用 `lineToNurbs` 等构造器写成精确 NURBS；
 * 也可以直接给 degree/controlPoints/knots/multiplicities/periodic 由调用方算好。
 */
const CREATE_FIELDS: Readonly<Record<GeoObjectKind, readonly string[]>> = {
  point: ['kind', 'point', 'style'],
  // R4：六种类型化曲线可直接创建（UI 绘制走这条路径，不再绕 primitive → NURBS）。
  line: ['kind', 'start', 'end', 'style'],
  arc: ['kind', 'center', 'normal', 'radius', 'xAxis', 'startAngle', 'endAngle', 'style'],
  ellipse: [
    'kind',
    'center',
    'normal',
    'xAxis',
    'majorRadius',
    'minorRadius',
    'startAngle',
    'endAngle',
    'style',
  ],
  polyline: ['kind', 'vertices', 'closed', 'style'],
  polycurve: ['kind', 'segments', 'segmentDomains', 'continuity', 'closed', 'style'],
  'trimmed-curve': ['kind', 'source', 'start', 'end', 'style'],
  'offset-curve': ['kind', 'source', 'distance', 'style'],
  'nurbs-curve': [
    'kind',
    'degree',
    'controlPoints',
    'weights',
    'knots',
    'multiplicities',
    'periodic',
    'primitive',
    'style',
  ],
  'nurbs-surface': [
    'kind',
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
  'planar-surface': ['kind', 'boundaries', 'origin', 'u', 'v', 'style'],
  'extrude-surface': ['kind', 'profile', 'vector', 'options', 'style'],
  'revolve-surface': ['kind', 'profile', 'axisOrigin', 'axisDirection', 'angle', 'options', 'style'],
  'loft-surface': ['kind', 'sections', 'options', 'style'],
  // 扫掠同时接受 rail（v4）与 path（旧字段名，同义）。
  'sweep-surface': ['kind', 'profile', 'rail', 'path', 'options', 'style'],
  'patch-surface': ['kind', 'boundaries', 'options', 'style'],
  'trimmed-surface': ['kind', 'source', 'cutters', 'keep', 'style'],
  'joined-surface': ['kind', 'sources', 'style'],
  'offset-surface': ['kind', 'source', 'distance', 'options', 'style'],
  'shell-surface': ['kind', 'source', 'thickness', 'options', 'style'],
  // 多重曲面（P259）：几何是内核 capture 的 BRep 快照；mesh 以 base64 传输。
  polysurface: [
    'kind',
    'sources',
    'brep',
    'topology',
    'mesh',
    'area',
    'bounds',
    'valid',
    // P266：面级编辑溯源（Split/Extract/Explode 写入；只记录，不是引用）。
    'editHistory',
    'style',
  ],
  // 中性 B-Rep（M1-B2）：目前只由 3dm 导入产生，创建接口只接受样式；
  // 完整几何通过导入/打开写入（避免脚本手拼拓扑绕过校验）。
  brep: ['kind', 'style'],
  // 网格服务端从 base64 推算计数；triangleCount/vertexCount 允许传但**不信任**。
  mesh: [
    'kind',
    'positionsBase64',
    'indicesBase64',
    'normalsBase64',
    'quad',
    'triangleCount',
    'vertexCount',
    'style',
  ],
  'linear-dimension': ['kind', 'start', 'end', 'offset', 'textOverride', 'precision', 'style'],
  text: ['kind', 'position', 'text', 'height', 'rotation', 'style'],
  leader: ['kind', 'points', 'text', 'height', 'style'],
  level: ['kind', 'point', 'textOverride', 'precision', 'style'],
  // 块定义（P237/B1）：objects 是现有文档对象 id；内嵌几何由 store 取依赖闭包复制。
  'block-definition': ['kind', 'name', 'objects', 'style'],
  'block-instance': ['kind', 'definitionId', 'insert', 'rotation', 'scale', 'style'],
}

/** 更新 patch 的字段白名单：按 kind 区分，跨类型字段一律报 400。 */
const PATCH_FIELDS: Readonly<Record<GeoObjectKind, readonly string[]>> = {
  point: ['point', 'style'],
  // R4：类型化曲线整条 shape 替换（可跨曲线 kind，用于显式降级 NURBS）。
  line: ['shape', 'style'],
  arc: ['shape', 'style'],
  ellipse: ['shape', 'style'],
  polyline: ['shape', 'style'],
  polycurve: ['shape', 'style'],
  // source 不在 patch 里：改来源等于换曲线且可能成环，只能删掉重建。
  'trimmed-curve': ['start', 'end', 'style'],
  'offset-curve': ['distance', 'style'],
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
  // 来源不可改（换来源等于换曲面，可能成环）：只改修剪边界/保留侧/样式。
  'trimmed-surface': ['cutters', 'keep', 'style'],
  'joined-surface': ['sources', 'style'],
  // S4：来源不可改（换来源可能成环）；偏移距离/壳壁厚与翻转选项可改。
  'offset-surface': ['distance', 'options', 'style'],
  'shell-surface': ['thickness', 'options', 'style'],
  // 多重曲面的几何是 BRep 快照，改几何必须重新 capture；patch 只改样式与
  // 逐面颜色（P261，颜色不改 BRep/拓扑）。
  polysurface: ['style', 'faceColors'],
  // 中性 B-Rep 的几何是内核参数化结构；patch 只允许样式（三角化/编辑在 M2）。
  brep: ['style'],
  // 计数由服务端从 base64 重算，patch 不接受 triangleCount/vertexCount。
  // `quad`（P288）是可选四边拓扑元数据：只随几何更新一起给，服务端重算计数。
  mesh: ['positionsBase64', 'indicesBase64', 'normalsBase64', 'quad', 'style'],
  'linear-dimension': ['start', 'end', 'offset', 'textOverride', 'precision', 'style'],
  text: ['position', 'text', 'height', 'rotation', 'style'],
  leader: ['points', 'text', 'height', 'style'],
  // 标高的锚点线上字段名是 point；到 store 并集补丁里换成 levelPoint。
  level: ['point', 'textOverride', 'precision', 'style'],
  // 块定义：改名字 / 重取内嵌几何（现有对象 id）/ 样式；id、图层走独立入口。
  'block-definition': ['name', 'objects', 'style'],
  // 块实例：换定义 / 移动插入点 / 旋转 / 缩放 / 样式。
  'block-instance': ['definitionId', 'insert', 'rotation', 'scale', 'style'],
}

/**
 * 对象级元数据补丁字段（R5）：所有 kind 共享，不写进上面的逐 kind 白名单——
 * 否则新增 kind 会忘记带上它们。语义是**整体替换**（`{}` / `[]` = 清空）。
 */
const META_PATCH_FIELDS = ['userStrings', 'userData'] as const

/** 某 kind 的 patch 字段全集：逐 kind 字段 + 共享元数据。 */
function patchFieldsOf(kind: GeoObjectKind): readonly string[] {
  return [...PATCH_FIELDS[kind], ...META_PATCH_FIELDS]
}

const STYLE_FIELDS = ['name', 'color', 'group', 'visible', 'locked'] as const
const STYLE_STRING_FIELDS = ['name', 'color', 'group'] as const
const STYLE_BOOLEAN_FIELDS = ['visible', 'locked'] as const

/** 图层请求的字段白名单；多余字段 400，不静默忽略。 */
const CREATE_LAYER_FIELDS = ['name', 'color', 'visible', 'locked', 'parentId', 'order'] as const
const UPDATE_LAYER_PATCH_FIELDS = [
  'name',
  'color',
  'visible',
  'locked',
  'parentId',
  'order',
] as const

const GEO_OBJECT_KINDS = [
  'point',
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'trimmed-curve',
  'offset-curve',
  'nurbs-curve',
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
  'mesh',
  'linear-dimension',
  'text',
  'leader',
  'level',
  'block-definition',
  'block-instance',
] as const

/**
 * 解析失败：默认 400（字段形状错误）。
 *
 * `status` / `code` 只在「形状合法、但几何退化到构造不出精确曲线」时用：
 * 此时错误语义与 store 的写闸门同档（422 + `geo-nurbs-curve-invalid`），不能被
 * 伪装成 400，否则客户端会把「换个半径」和「字段名写错」当成同一类问题。
 */
type ParseFailure = {
  readonly ok: false
  readonly message: string
  readonly field?: string
  readonly status?: number
  readonly code?: string
}
type ParseResult<T> = { readonly ok: true; readonly value: T } | ParseFailure

/**
 * 创建规格：字段与 `GeoStore.createObjects` 的输入**同形**。
 *
 * 曲线统一后没有 line/polyline/circle/arc/ellipse/spline 六种 kind：初等曲线以
 * `nurbs-curve` + `primitive` 提示表达，`parseCreateBody` 会把提示用 `*ToNurbs`
 * 构造成精确 NURBS，所以走到这里的曲线规格一定是「极点/权/节点齐全」的。
 */
type CreateSpec =
  | { readonly kind: 'point'; readonly point: Vec3; readonly style?: GeoStyle }
  | {
      readonly kind: 'line'
      readonly start: Vec3
      readonly end: Vec3
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'arc'
      readonly center: Vec3
      readonly normal: Vec3
      readonly radius: number
      readonly xAxis?: Vec3
      readonly startAngle: number
      readonly endAngle: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'ellipse'
      readonly center: Vec3
      readonly normal: Vec3
      readonly xAxis: Vec3
      readonly majorRadius: number
      readonly minorRadius: number
      readonly startAngle: number
      readonly endAngle: number
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polyline'
      readonly vertices: readonly Vec3[]
      readonly closed: boolean
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'polycurve'
      readonly segments: readonly GeoCurveShape[]
      readonly segmentDomains?: readonly (readonly [number, number])[]
      readonly continuity: 'g0' | 'g1'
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
      /** 初等曲线提示（可选，派生数据；读几何以极点/权/节点为准）。 */
      readonly primitive?: GeoCurvePrimitiveInput
      readonly style?: GeoStyle
    }
  | {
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
      readonly brep: GeoPolySurfaceBrep
      readonly topology: GeoPolySurfaceTopology
      readonly mesh: GeoMeshInput
      readonly area: number
      readonly bounds: { readonly min: Vec3; readonly max: Vec3 }
      readonly valid: boolean
      readonly editHistory?: readonly GeoPolySurfaceEditStep[]
      readonly style?: GeoStyle
    }
  | {
      readonly kind: 'mesh'
      readonly positions: Float32Array
      readonly indices: Uint32Array
      readonly normals?: Float32Array
      /** 四边拓扑元数据（P288）；复制/变换时随几何一起带过去。 */
      readonly quad?: GeoMeshQuadInput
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
 * 更新补丁的中间形态：先按字段类型收齐，再按对象 kind 分派给 store。
 *
 * 曲线统一后这里**没有** start/end/through/points/closed/center/normal/radius/
 * majorRadius/minorRadius/fitPoints 这些初等曲线字段：它们属于已删除的旧 kind。
 * 改曲线几何只走 `controlPoints` / `weights` / `knots` / `multiplicities` /
 * `periodic`（store 会丢弃已过期的 primitive 提示，读取端按几何重分类）。
 * `start` / `end` / `points` 仍保留给注释对象与修剪曲线（同名字段不同语义）。
 */
interface UpdatePatch {
  point?: Vec3
  /** 注释对象的端点/引线点、修剪曲线的区间端点（见下）。 */
  start?: GeoPointInput
  end?: GeoPointInput
  points?: readonly GeoPointInput[]
  /** 文字/块实例的旋转（弧度）。 */
  rotation?: number
  /**
   * trimmed-curve 的区间端点。不能沿用 `start`/`end`：注释/曲面的同名字段是
   * 点引用或向量，合并进同一个 patch 包会让类型收窄变成运行期猜测。
   */
  trimStart?: number
  trimEnd?: number
  /** offset-curve 的带符号距离（米，正 = 外扩）。 */
  offsetDistance?: number
  /** NURBS 曲线：次数/极点/权/节点/重数/周期标志（字段缺省 = 保留原值）。 */
  degree?: number
  controlPoints?: readonly GeoPointInput[]
  /** 有理权值：曲线 1D 数组、曲面（P293）2D 网格。 */
  weights?: readonly number[] | readonly (readonly number[])[]
  knots?: readonly number[]
  multiplicities?: readonly number[]
  periodic?: boolean
  /** 类型化曲线（R4）：整条 shape 替换（保型编辑 / 显式降级）。 */
  shape?: GeoCurveShape
  /** 文档级 NURBS 曲面（P293）。 */
  degreeU?: number
  degreeV?: number
  poles?: readonly (readonly Vec3[])[]
  knotsU?: readonly number[]
  multiplicitiesU?: readonly number[]
  knotsV?: readonly number[]
  multiplicitiesV?: readonly number[]
  closedU?: boolean
  closedV?: boolean
  origin?: GeoObjectId
  u?: GeoObjectId
  v?: GeoObjectId
  boundaries?: readonly SurfaceCurveInput[]
  profile?: SurfaceCurveInput
  vector?: Vec3
  axisOrigin?: Vec3
  axisDirection?: Vec3
  angle?: number
  sections?: readonly SurfaceCurveInput[]
  rail?: SurfaceCurveInput
  path?: SurfaceCurveInput
  options?: GeoSurfaceOptions
  cutters?: readonly SurfaceCurveInput[]
  keep?: GeoTrimKeep
  sources?: readonly GeoObjectId[]
  /** S4 偏移面的距离 / 壳面的壁厚（与曲线 offsetDistance 分开，避免语义串线）。 */
  distance?: number
  thickness?: number
  /** 网格的 base64 补丁：省略 = 不改；服务端合并现有字节后交给 store 重编码。 */
  positionsBase64?: string
  indicesBase64?: string
  normalsBase64?: string
  /** 四边拓扑（P288）：HTTP 收两份 base64，这里解码成 TypedArray 交给 store。 */
  quad?: GeoMeshQuadInput
  /** 注释对象（P216）：尺寸位移 / 覆盖文字 / 精度 / 文字锚点 / 文本 / 字高。 */
  offset?: Vec3
  textOverride?: string
  precision?: number
  position?: GeoObjectId
  text?: string
  height?: number
  /** 标高的锚点；线上字段名是 point，这里用别名避免与点坐标冲突。 */
  levelPoint?: GeoObjectId
  /** 块定义（P237/B1）：块名与内嵌几何（现有文档对象 id）。 */
  name?: string
  objects?: readonly GeoObjectId[]
  /** 块实例：被引用定义、插入点、缩放（旋转复用 rotation）。 */
  definitionId?: GeoObjectId
  insert?: Vec3
  scale?: Vec3
  /** 多重曲面逐面颜色（P261）：完整替换表，空对象 = 清除全部覆盖。 */
  faceColors?: Readonly<Record<string, string>>
  /** 对象级用户字符串（R5）：整体替换，`{}` = 清空。 */
  userStrings?: Readonly<Record<string, string>>
  /** 对象级不透明用户数据（R5）：整体替换，`[]` = 清空。 */
  userData?: readonly GeoUserDataEntry[]
  style?: GeoStyle
}

/**
 * 脚本事务的动作（`POST /api/geo/script` 的 actions 项）。
 *
 * 字段形状与 store 的 `GeoTransactionAction` 一一对应；HTTP 层负责把 JSON
 * 解析成它，store 负责顺序试算与唯一一次提交。
 */
type ScriptAction =
  | { readonly op: 'create'; readonly objects: readonly CreateSpec[] }
  | { readonly op: 'update'; readonly patches: readonly GeoObjectUpdate[] }
  | { readonly op: 'delete'; readonly ids: readonly GeoObjectId[] }

/** 脚本解析失败沿用 HTTP 错误帧，便于把嵌套字段路径原样透出。 */
type ScriptParseResult =
  | { readonly ok: true; readonly actions: readonly ScriptAction[] }
  | { readonly ok: false; readonly response: GeoApiResponse }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value: unknown): value is Vec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

function isGeoObjectKind(value: unknown): value is GeoObjectKind {
  return typeof value === 'string' && GEO_OBJECT_KINDS.some((kind) => kind === value)
}

function fail(message: string, field?: string): ParseFailure {
  const failure: { ok: false; message: string; field?: string } = { ok: false, message }
  if (field !== undefined) failure.field = field
  return failure
}

/**
 * 形状合法、几何退化（半径/法向/点数不足）的失败：422 + `geo-nurbs-curve-invalid`。
 *
 * 与 400 分开是因为用户改法不同：400 是「把字段写对」，422 是「换一组几何参数」。
 * 错误码与 `bio-geo` 校验器同档，客户端不需要按来源分流。
 */
function semanticFailure(message: string, field: string): ParseFailure {
  return { ok: false, message, field, status: 422, code: 'geo-nurbs-curve-invalid' }
}

/** 多重曲面快照 import 失败（422 `solid-import-failed`）：codec/数据不是参数语法问题。 */
function brepImportFailure(message: string, field?: string): ParseFailure {
  const failure: { ok: false; message: string; field?: string; status: number; code: string } = {
    ok: false,
    message,
    status: 422,
    code: 'solid-import-failed',
  }
  if (field !== undefined) failure.field = field
  return failure
}

/**
 * 多重曲面快照 `{codec, dataBase64}` 的 HTTP 形状校验。
 *
 * 只判"能不能读"（codec 已知、base64 非空且解得出）；字节里是不是合法 B-rep、
 * 几何是否有效由内核与文档校验器判。旧文档的裸 `brepBase64`（没有 codec）
 * 在这里明确 422，**不做**"没有 codec 就当 occt-brep@1"的隐式兜底。
 */
function parsePolySurfaceBrep(value: unknown): ParseResult<GeoPolySurfaceBrep> {
  if (!isRecord(value)) {
    return fail('brep 必须是 {codec, dataBase64} 对象（B-rep 快照）', 'brep')
  }
  const codec = value['codec']
  if (codec === undefined) {
    return brepImportFailure(
      `brep 缺少 codec（可选 ${GEO_POLYSURFACE_BREP_CODECS.join(' / ')}）；旧快照不做隐式迁移`,
      'brep.codec',
    )
  }
  if (
    typeof codec !== 'string' ||
    !(GEO_POLYSURFACE_BREP_CODECS as readonly string[]).includes(codec)
  ) {
    return brepImportFailure(
      `brep.codec=${String(codec)} 不是已知的 B-rep codec（可选 ${GEO_POLYSURFACE_BREP_CODECS.join(' / ')}）`,
      'brep.codec',
    )
  }
  const dataBase64 = value['dataBase64']
  if (typeof dataBase64 !== 'string' || dataBase64.length === 0) {
    return brepImportFailure(
      '快照数据损坏：brep.dataBase64 必须是非空字符串（B-rep 快照字节的 base64）',
      'brep.dataBase64',
    )
  }
  return okay({
    codec: codec as GeoPolySurfaceBrep['codec'],
    dataBase64,
  })
}

function okay<T>(value: T): ParseResult<T> {
  return { ok: true, value }
}

/** 字段白名单：返回第一个多余字段名（`exactOptionalPropertyTypes` 下不能靠展开吞掉）。 */
function firstUnknownKey(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return key
  }
  return undefined
}

/** 类型化曲线 shape 的字段白名单（R4；`kind` 之外每类只允许这些键）。 */
const CURVE_SHAPE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  line: ['start', 'end'],
  arc: ['center', 'normal', 'radius', 'xAxis', 'startAngle', 'endAngle'],
  ellipse: ['center', 'normal', 'xAxis', 'majorRadius', 'minorRadius', 'startAngle', 'endAngle'],
  polyline: ['vertices', 'closed'],
  polycurve: ['segments', 'segmentDomains', 'continuity', 'closed'],
  'nurbs-curve': ['degree', 'controlPoints', 'weights', 'knots', 'multiplicities', 'periodic'],
}

function parseVec3Array(value: unknown, field: string): ParseResult<readonly Vec3[]> {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(`${field} 必须是非空坐标数组`, field)
  }
  const points: Vec3[] = []
  for (let index = 0; index < value.length; index += 1) {
    const parsed = parseVec3(value[index], `${field}[${index}]`)
    if (!parsed.ok) return parsed
    points.push(parsed.value)
  }
  return okay(points)
}

/**
 * 解析一条类型化曲线 shape（R4）。
 *
 * 这里只做**字段形状**校验：几何退化（端点重合、半径 ≤0、长短轴写反、节点
 * 不合法）交给 store 的 `#commit` 全量校验 → 422 带 `geo-*-invalid`，与既有
 * 写闸门共用一份判据。`shape` 允许跨曲线 kind（显式降级），但仍必须是曲线。
 */
function parseCurveShape(value: unknown, field: string): ParseResult<GeoCurveShape> {
  if (!isRecord(value)) return fail(`${field} 必须是对象`, field)
  const kindValue = value['kind']
  if (typeof kindValue !== 'string' || CURVE_SHAPE_FIELDS[kindValue] === undefined) {
    return fail(
      `${field}.kind 必须是 ${Object.keys(CURVE_SHAPE_FIELDS).join(' / ')}（收到 ${String(kindValue)}）`,
      `${field}.kind`,
    )
  }
  const kind = kindValue
  const allowedFields = CURVE_SHAPE_FIELDS[kind]
  if (allowedFields === undefined) {
    return fail(`${field}.kind 未知`, `${field}.kind`)
  }
  const unknown = firstUnknownKey(value, ['kind', ...allowedFields])
  if (unknown !== undefined) {
    return fail(
      `${field}（${kind}）不接受字段 ${unknown}；只接受 kind, ${allowedFields.join(', ')}`,
      `${field}.${unknown}`,
    )
  }
  switch (kind) {
    case 'line': {
      const start = parseVec3(value['start'], `${field}.start`)
      if (!start.ok) return start
      const end = parseVec3(value['end'], `${field}.end`)
      if (!end.ok) return end
      return okay({ kind: 'line', start: start.value, end: end.value })
    }
    case 'arc': {
      const center = parseVec3(value['center'], `${field}.center`)
      if (!center.ok) return center
      const normal = parseVec3(value['normal'], `${field}.normal`)
      if (!normal.ok) return normal
      const radius = parseNumber(value['radius'], `${field}.radius`)
      if (!radius.ok) return radius
      const startAngle = parseNumber(value['startAngle'], `${field}.startAngle`)
      if (!startAngle.ok) return startAngle
      const endAngle = parseNumber(value['endAngle'], `${field}.endAngle`)
      if (!endAngle.ok) return endAngle
      let xAxis: Vec3 | undefined
      if (value['xAxis'] !== undefined) {
        const parsed = parseVec3(value['xAxis'], `${field}.xAxis`)
        if (!parsed.ok) return parsed
        xAxis = parsed.value
      }
      return okay({
        kind: 'arc',
        center: center.value,
        normal: normal.value,
        radius: radius.value,
        ...(xAxis === undefined ? {} : { xAxis }),
        startAngle: startAngle.value,
        endAngle: endAngle.value,
      })
    }
    case 'ellipse': {
      const center = parseVec3(value['center'], `${field}.center`)
      if (!center.ok) return center
      const normal = parseVec3(value['normal'], `${field}.normal`)
      if (!normal.ok) return normal
      const xAxis = parseVec3(value['xAxis'], `${field}.xAxis`)
      if (!xAxis.ok) return xAxis
      const majorRadius = parseNumber(value['majorRadius'], `${field}.majorRadius`)
      if (!majorRadius.ok) return majorRadius
      const minorRadius = parseNumber(value['minorRadius'], `${field}.minorRadius`)
      if (!minorRadius.ok) return minorRadius
      const startAngle = parseNumber(value['startAngle'], `${field}.startAngle`)
      if (!startAngle.ok) return startAngle
      const endAngle = parseNumber(value['endAngle'], `${field}.endAngle`)
      if (!endAngle.ok) return endAngle
      return okay({
        kind: 'ellipse',
        center: center.value,
        normal: normal.value,
        xAxis: xAxis.value,
        majorRadius: majorRadius.value,
        minorRadius: minorRadius.value,
        startAngle: startAngle.value,
        endAngle: endAngle.value,
      })
    }
    case 'polyline': {
      const vertices = parseVec3Array(value['vertices'], `${field}.vertices`)
      if (!vertices.ok) return vertices
      if (typeof value['closed'] !== 'boolean') {
        return fail(`${field}.closed 必须是布尔值`, `${field}.closed`)
      }
      return okay({ kind: 'polyline', vertices: vertices.value, closed: value['closed'] })
    }
    case 'polycurve': {
      if (!Array.isArray(value['segments']) || value['segments'].length === 0) {
        return fail(`${field}.segments 必须是非空段数组`, `${field}.segments`)
      }
      const segments: GeoCurveShape[] = []
      for (let index = 0; index < value['segments'].length; index += 1) {
        const parsed = parseCurveShape(value['segments'][index], `${field}.segments[${index}]`)
        if (!parsed.ok) return parsed
        if (parsed.value.kind === 'polycurve') {
          return fail(`${field}.segments[${index}] 不能嵌套 polycurve`, `${field}.segments[${index}]`)
        }
        segments.push(parsed.value)
      }
      const continuity = value['continuity'] ?? 'g0'
      if (continuity !== 'g0' && continuity !== 'g1') {
        return fail(`${field}.continuity 必须是 g0 / g1`, `${field}.continuity`)
      }
      if (typeof value['closed'] !== 'boolean') {
        return fail(`${field}.closed 必须是布尔值`, `${field}.closed`)
      }
      let segmentDomains: (readonly [number, number])[] | undefined
      if (value['segmentDomains'] !== undefined) {
        if (!Array.isArray(value['segmentDomains'])) {
          return fail(`${field}.segmentDomains 必须是数组`, `${field}.segmentDomains`)
        }
        const domains: (readonly [number, number])[] = []
        for (let index = 0; index < value['segmentDomains'].length; index += 1) {
          const entry = value['segmentDomains'][index]
          if (!Array.isArray(entry) || entry.length !== 2) {
            return fail(`${field}.segmentDomains[${index}] 必须是 [from,to]`, `${field}.segmentDomains[${index}]`)
          }
          const from = parseNumber(entry[0], `${field}.segmentDomains[${index}][0]`)
          if (!from.ok) return from
          const to = parseNumber(entry[1], `${field}.segmentDomains[${index}][1]`)
          if (!to.ok) return to
          domains.push([from.value, to.value] as const)
        }
        segmentDomains = domains
      }
      return okay({
        kind: 'polycurve',
        segments,
        ...(segmentDomains === undefined ? {} : { segmentDomains }),
        continuity,
        closed: value['closed'],
      })
    }
    case 'nurbs-curve': {
      const degree = parseNumber(value['degree'], `${field}.degree`)
      if (!degree.ok) return degree
      const controlPoints = parseVec3Array(value['controlPoints'], `${field}.controlPoints`)
      if (!controlPoints.ok) return controlPoints
      const knots = parseNumberArray(value['knots'], `${field}.knots`)
      if (!knots.ok) return knots
      const multiplicities = parseNumberArray(value['multiplicities'], `${field}.multiplicities`)
      if (!multiplicities.ok) return multiplicities
      let weights: readonly number[] | undefined
      if (value['weights'] !== undefined) {
        const parsed = parseNumberArray(value['weights'], `${field}.weights`)
        if (!parsed.ok) return parsed
        weights = parsed.value
      }
      const periodic = value['periodic'] ?? false
      if (typeof periodic !== 'boolean') {
        return fail(`${field}.periodic 必须是布尔值`, `${field}.periodic`)
      }
      return okay({
        kind: 'nurbs-curve',
        degree: degree.value,
        controlPoints: controlPoints.value,
        ...(weights === undefined ? {} : { weights }),
        knots: knots.value,
        multiplicities: multiplicities.value,
        periodic,
      })
    }
    default:
      return fail(`${field}.kind 未知`, `${field}.kind`)
  }
}

/** shape → 创建规格（顶层字段与 create 请求同形；扣掉 style 已单独解析）。 */
function createSpecOfCurveShape(shape: GeoCurveShape, style: GeoStyle | undefined): CreateSpec {
  const withStyle = <T extends object>(value: T): T =>
    style === undefined ? value : { ...value, style }
  switch (shape.kind) {
    case 'line':
      return withStyle({ kind: 'line' as const, start: shape.start, end: shape.end })
    case 'arc':
      return withStyle({
        kind: 'arc' as const,
        center: shape.center,
        normal: shape.normal,
        radius: shape.radius,
        ...(shape.xAxis === undefined ? {} : { xAxis: shape.xAxis }),
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      })
    case 'ellipse':
      return withStyle({
        kind: 'ellipse' as const,
        center: shape.center,
        normal: shape.normal,
        xAxis: shape.xAxis,
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      })
    case 'polyline':
      return withStyle({ kind: 'polyline' as const, vertices: shape.vertices, closed: shape.closed })
    case 'polycurve':
      return withStyle({
        kind: 'polycurve' as const,
        segments: shape.segments,
        ...(shape.segmentDomains === undefined ? {} : { segmentDomains: shape.segmentDomains }),
        continuity: shape.continuity,
        closed: shape.closed,
      })
    case 'nurbs-curve':
      return withStyle({
        kind: 'nurbs-curve' as const,
        degree: shape.degree,
        controlPoints: shape.controlPoints,
        ...(shape.weights === undefined ? {} : { weights: shape.weights }),
        knots: shape.knots,
        multiplicities: shape.multiplicities,
        periodic: shape.periodic,
      })
    default: {
      const exhaustive: never = shape
      throw new Error(`未知曲线形状 ${String(exhaustive)}`)
    }
  }
}

function parseId(value: unknown, field: string): ParseResult<GeoObjectId> {
  if (value === undefined) return fail(`缺少 ${field}（几何对象 id）`, field)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串 id`, field)
  }
  return okay(value)
}

function parseVec3(value: unknown, field: string): ParseResult<Vec3> {
  if (value === undefined) return fail(`缺少 ${field}（三个有限数字组成的坐标）`, field)
  if (!isVec3(value)) {
    return fail(`${field} 必须是三个有限数字组成的数组 [x, y, z]`, field)
  }
  return okay(value)
}

/**
 * 数字字段：这里只判“是不是有限数字”，**不判几何有效性**。
 * 半径 ≤ 容差、长短轴写反、法向为零都交给 `bio-geo` 校验器 → 422 带 issues，
 * HTTP 层若先入为主地报 400，错误码就会和 store 的写闸门分叉。
 */
function parseNumber(value: unknown, field: string): ParseResult<number> {
  if (value === undefined) return fail(`缺少 ${field}（有限数字）`, field)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(`${field} 必须是有限数字`, field)
  }
  return okay(value)
}

/**
 * 有限数字数组（NURBS 的 knots/multiplicities/weights）。
 *
 * 只判“是不是有限数字数组”：knots 严格升序、重数为正整数、weights 为正、
 * 以及重数之和与极点数的关系都是几何契约，交给 `bio-geo` 校验器 → 422，
 * HTTP 层不重复判据（与 radius ≤ 容差、长短轴写反同一口径）。
 */
function parseNumberArray(value: unknown, field: string): ParseResult<readonly number[]> {
  if (value === undefined) return fail(`缺少 ${field}（有限数字数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是有限数字数组`, field)
  const items: readonly unknown[] = value
  const numbers: number[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      return fail(`${field}[${index}] 必须是有限数字`, `${field}[${index}]`)
    }
    numbers.push(item)
  }
  return okay(numbers)
}

/**
 * Vec3 网格（NURBS 曲面的 poles）：行是数组、列是 [x,y,z]。
 *
 * 与 `parseNumberArray` 同口径：只判形状（非空矩形 + 每项三个有限数），
 * 行/列数下限、次数与极点数的关系交给 `bio-geo` 校验器 → 422。
 */
function parseVec3Grid(
  value: unknown,
  field: string,
): ParseResult<readonly (readonly Vec3[])[]> {
  if (value === undefined) return fail(`缺少 ${field}（[x,y,z] 网格）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是 [x,y,z] 的二维数组`, field)
  const rows = value as readonly unknown[]
  if (rows.length === 0) return fail(`${field} 不能是空数组`, field)
  const grid: Vec3[][] = []
  let columns = -1
  for (let u = 0; u < rows.length; u += 1) {
    const row = rows[u]
    if (!Array.isArray(row)) return fail(`${field}[${u}] 必须是 [x,y,z] 数组`, `${field}[${u}]`)
    const cells = row as readonly unknown[]
    if (columns === -1) columns = cells.length
    else if (cells.length !== columns) {
      return fail(
        `${field} 必须是矩形网格：第 0 行 ${columns} 项，第 ${u} 行 ${cells.length} 项`,
        `${field}[${u}]`,
      )
    }
    const parsedRow: Vec3[] = []
    for (let v = 0; v < cells.length; v += 1) {
      const cell = cells[v]
      if (!isVec3(cell)) {
        return fail(
          `${field}[${u}][${v}] 必须是三个有限数字组成的坐标 [x, y, z]`,
          `${field}[${u}][${v}]`,
        )
      }
      parsedRow.push(cell)
    }
    grid.push(parsedRow)
  }
  return okay(grid)
}

/** 数字网格（NURBS 曲面的 weights）：矩形、每项有限数（正数由校验器判 422）。 */
function parseNumberGrid(
  value: unknown,
  field: string,
): ParseResult<readonly (readonly number[])[]> {
  if (value === undefined) return fail(`缺少 ${field}（数字网格）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是数字二维数组`, field)
  const rows = value as readonly unknown[]
  if (rows.length === 0) return fail(`${field} 不能是空数组`, field)
  const grid: number[][] = []
  let columns = -1
  for (let u = 0; u < rows.length; u += 1) {
    const row = rows[u]
    if (!Array.isArray(row)) return fail(`${field}[${u}] 必须是数字数组`, `${field}[${u}]`)
    const cells = row as readonly unknown[]
    if (columns === -1) columns = cells.length
    else if (cells.length !== columns) {
      return fail(
        `${field} 必须是矩形网格：第 0 行 ${columns} 项，第 ${u} 行 ${cells.length} 项`,
        `${field}[${u}]`,
      )
    }
    const parsedRow: number[] = []
    for (let v = 0; v < cells.length; v += 1) {
      const cell = cells[v]
      if (typeof cell !== 'number' || !Number.isFinite(cell)) {
        return fail(`${field}[${u}][${v}] 必须是有限数字`, `${field}[${u}][${v}]`)
      }
      parsedRow.push(cell)
    }
    grid.push(parsedRow)
  }
  return okay(grid)
}

function parseIdArray(value: unknown, field: string): ParseResult<readonly GeoObjectId[]> {
  if (value === undefined) return fail(`缺少 ${field}（点引用数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是点引用数组`, field)
  const items: readonly unknown[] = value
  const ids: GeoObjectId[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (typeof item !== 'string' || item === '') {
      return fail(`${field}[${index}] 必须是非空字符串 id`, `${field}[${index}]`)
    }
    ids.push(item)
  }
  return okay(ids)
}

/**
 * 曲线点入参：同时接受 `[x, y, z]`（v3 新格式）与 `pt-N` 点 id（旧客户端）。
 *
 * 只判形状：坐标必须三个有限数；字符串必须非空。点 id 是否存在/是不是 point
 * 由 store 解析时报 `geo-ref-*`（HTTP 422），与旧版行为一致。
 */
function parsePointInput(value: unknown, field: string): ParseResult<GeoPointInput> {
  if (isVec3(value)) return okay(value)
  if (typeof value === 'string' && value !== '') return okay(value)
  return fail(
    `${field} 必须是三个有限数字组成的坐标 [x, y, z]，或已有点 id（如 pt-1）`,
    field,
  )
}

/** 曲线点入参数组：折线顶点/样条拟合点/NURBS 极点。 */
function parsePointInputArray(
  value: unknown,
  field: string,
): ParseResult<readonly GeoPointInput[]> {
  if (value === undefined) return fail(`缺少 ${field}（坐标或点 id 数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是坐标或点 id 数组`, field)
  const items: readonly unknown[] = value
  const points: GeoPointInput[] = []
  for (let index = 0; index < items.length; index += 1) {
    const parsed = parsePointInput(items[index], `${field}[${index}]`)
    if (!parsed.ok) return parsed
    points.push(parsed.value)
  }
  return okay(points)
}

/** 曲面曲线的单条入参：曲线 id（v4）或旧点 id 数组（store 解析成坐标）。 */
function parseSurfaceCurveInput(
  value: unknown,
  field: string,
): ParseResult<SurfaceCurveInput> {
  if (typeof value === 'string' && value !== '') return okay(value)
  if (Array.isArray(value)) {
    const ids = parseIdArray(value, field)
    if (!ids.ok) return ids
    if (ids.value.length === 0) return fail(`${field} 不能是空数组`, field)
    return okay(ids.value)
  }
  return fail(`${field} 必须是曲线 id（cv-N）或旧点 id 数组`, field)
}

/** 曲面曲线入参数组（放样截面 / patch 边界 / 修剪边界）。 */
function parseSurfaceCurveInputArray(
  value: unknown,
  field: string,
): ParseResult<readonly SurfaceCurveInput[]> {
  if (value === undefined) return fail(`缺少 ${field}（曲线 id 或其数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是数组`, field)
  const items: readonly unknown[] = value
  const result: SurfaceCurveInput[] = []
  for (let index = 0; index < items.length; index += 1) {
    const parsed = parseSurfaceCurveInput(items[index], `${field}[${index}]`)
    if (!parsed.ok) return parsed
    result.push(parsed.value)
  }
  return okay(result)
}

/** 平面面入参：v4 边界曲线（id 或 id 数组）。旧 origin/u/v 由调用方另路解析。 */
function parsePlanarSurfaceBoundaries(
  value: unknown,
  field: string,
): ParseResult<PlanarSurfaceInput> {
  if (typeof value === 'string' && value !== '') return okay(value)
  if (Array.isArray(value)) {
    const ids = parseIdArray(value, field)
    if (!ids.ok) return ids
    if (ids.value.length === 0) return fail(`${field} 不能是空数组（平面面至少一条闭合边界）`, field)
    return okay(ids.value)
  }
  return fail(`${field} 必须是闭合曲线 id 或曲线 id 数组`, field)
}

/**
 * 曲面 options：形状只判“扁平标量键值袋”；键长/项数上限与数值有限性由
 * bio-geo 校验器统一判断（避免 HTTP 与写闸门两套判据漂移）。
 */
function parseSurfaceOptions(
  value: unknown,
  field: string,
): ParseResult<GeoSurfaceOptions | undefined> {
  if (value === undefined) return okay(undefined)
  if (!isRecord(value)) return fail(`${field} 必须是对象（扁平键值袋）`, field)
  const options: Record<string, string | number | boolean> = {}
  for (const key of Object.keys(value)) {
    const entry = value[key]
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      options[key] = entry
      continue
    }
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      options[key] = entry
      continue
    }
    return fail(
      `${field}.${key} 只能是字符串/布尔/有限数字（嵌套结构等内核契约明确后再支持）`,
      `${field}.${key}`,
    )
  }
  return okay(options)
}

/**
 * 组/选择集写动作的**形状**解析（R6）。
 *
 * 只判字段类型与必填项；成员是否存在、组名重复、块定义不能入组等语义仍由
 * store 的全量校验器给逐条 issue（HTTP 400/422 的同一套口径）。
 */
function parseLibraryActions(
  value: unknown,
  field: string,
  kind: 'group' | 'selection-set',
): ParseResult<readonly (GeoGroupAction | GeoSelectionSetAction)[]> {
  if (!Array.isArray(value)) return fail(`${field} 必须是动作数组`, field)
  const actions: (GeoGroupAction | GeoSelectionSetAction)[] = []
  for (let index = 0; index < value.length; index += 1) {
    const label = `${field}[${index}]`
    const entry = value[index]
    if (!isRecord(entry)) return fail(`${label} 必须是 {op, …} 对象`, label)
    const op = entry['op']
    if (op === 'create') {
      const unknown = firstUnknownKey(entry, ['op', 'name', 'objectIds'])
      if (unknown !== undefined) return fail(`${label} 不接受字段 ${unknown}`, `${label}.${unknown}`)
      const name = entry['name']
      if (typeof name !== 'string' || name === '') {
        return fail(`${label}.name 必须是非空字符串`, `${label}.name`)
      }
      const objectIds = parseObjectIdArray(entry['objectIds'], `${label}.objectIds`)
      if (!objectIds.ok) return objectIds
      actions.push({ op: 'create', name, objectIds: objectIds.value })
      continue
    }
    if (op === 'update' || op === 'delete') {
      const allowed = op === 'update' ? ['op', 'id', 'name', 'objectIds'] : ['op', 'id']
      const unknown = firstUnknownKey(entry, allowed)
      if (unknown !== undefined) return fail(`${label} 不接受字段 ${unknown}`, `${label}.${unknown}`)
      const id = entry['id']
      if (typeof id !== 'string' || id === '') {
        return fail(`${label}.id 必须是非空字符串`, `${label}.id`)
      }
      if (op === 'delete') {
        actions.push({ op: 'delete', id })
        continue
      }
      const action: {
        op: 'update'
        id: string
        name?: string
        objectIds?: readonly GeoObjectId[]
      } = { op: 'update', id }
      if (entry['name'] !== undefined) {
        if (typeof entry['name'] !== 'string' || entry['name'] === '') {
          return fail(`${label}.name 必须是非空字符串`, `${label}.name`)
        }
        action.name = entry['name']
      }
      if (entry['objectIds'] !== undefined) {
        const objectIds = parseObjectIdArray(entry['objectIds'], `${label}.objectIds`)
        if (!objectIds.ok) return objectIds
        action.objectIds = objectIds.value
      }
      if (action.name === undefined && action.objectIds === undefined) {
        return fail(`${label} 的 update 至少要给 name 或 objectIds`, label)
      }
      actions.push(action)
      continue
    }
    return fail(`${label}.op 只能是 create / update / delete（${kind}）`, `${label}.op`)
  }
  return okay(actions)
}

/** `clearLegacyObjectIds`（R6 兼容迁移）：可选、只判字符串 id 数组。 */
function parseClearLegacyObjectIds(value: unknown, field: string): ParseResult<readonly GeoObjectId[]> {
  if (value === undefined) return okay([])
  return parseObjectIdArray(value, field)
}

function parseLayerId(value: unknown, field: string): ParseResult<GeoLayerId> {
  if (value === undefined) return fail(`缺少 ${field}（图层 id）`, field)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串 id`, field)
  }
  return okay(value)
}

function parseObjectIdArray(value: unknown, field: string): ParseResult<readonly GeoObjectId[]> {
  if (value === undefined) return fail(`缺少 ${field}（对象 id 数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是对象 id 数组`, field)
  const items: readonly unknown[] = value
  const ids: GeoObjectId[] = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (typeof item !== 'string' || item === '') {
      return fail(`${field}[${index}] 必须是非空字符串 id`, `${field}[${index}]`)
    }
    ids.push(item)
  }
  return okay(ids)
}

/**
 * 图层字段的“形状”校验：只判类型，名称规则/颜色格式/order 是否整数交给
 * `bio-geo` 校验器（失败会映射成 400 的 `geo-layer-invalid`），避免两处规则漂移。
 */
function parseLayerName(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串（1–64 字符）`, field)
  }
  return okay(value)
}

/**
 * 块名：这里只判“非空字符串”，长度/控制字符/重复交给 bio-geo 校验器（422）。
 * 与图层名同口径，避免 HTTP 与校验器两套命名规则漂移。
 */
function parseBlockName(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串（块名，1–64 字符）`, field)
  }
  return okay(value)
}

/** 块实例的可选缩放：形状只判 Vec3；分量 > 0 属于文档语义（校验器 422）。 */
function parseOptionalBlockScale(
  value: unknown,
  field: string,
): ParseResult<Vec3 | undefined> {
  if (value === undefined) return okay(undefined)
  if (value === null) return fail(`${field} 必须是三个数字组成的缩放向量`, field)
  return parseVec3(value, field)
}

function parseOptionalLayerString(
  value: unknown,
  field: string,
): ParseResult<string | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串`, field)
  }
  return okay(value)
}

function parseOptionalLayerBoolean(
  value: unknown,
  field: string,
): ParseResult<boolean | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'boolean') return fail(`${field} 必须是布尔值`, field)
  return okay(value)
}

function parseOptionalLayerOrder(value: unknown, field: string): ParseResult<number | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail(`${field} 必须是有限整数`, field)
  }
  return okay(value)
}

/**
 * 样式：允许整体缺省；给了就逐字段校验。
 *
 * 未知样式字段报 400 而不是丢弃：静默丢弃会让客户端以为"改名成功了"，
 * 而服务端根本没存。
 */
function parseStyle(value: unknown, field: string): ParseResult<GeoStyle | undefined> {
  if (value === undefined) return okay(undefined)
  if (!isRecord(value)) return fail(`${field} 必须是对象`, field)
  const unknownKey = firstUnknownKey(value, STYLE_FIELDS)
  if (unknownKey !== undefined) {
    return fail(`${field} 含未知字段 ${unknownKey}；只接受 ${STYLE_FIELDS.join(', ')}`, `${field}.${unknownKey}`)
  }
  const style: GeoStyle = {}
  for (const key of STYLE_STRING_FIELDS) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== 'string') return fail(`${field}.${key} 必须是字符串`, `${field}.${key}`)
    style[key] = entry
  }
  for (const key of STYLE_BOOLEAN_FIELDS) {
    const entry = value[key]
    if (entry === undefined) continue
    if (typeof entry !== 'boolean') return fail(`${field}.${key} 必须是布尔值`, `${field}.${key}`)
    style[key] = entry
  }
  return okay(Object.keys(style).length === 0 ? undefined : style)
}

function parseMeshGeometry(body: Record<string, unknown>): ParseResult<GeoMeshInput> {
  const positionsBase64 = body['positionsBase64']
  if (typeof positionsBase64 !== 'string') {
    return fail('缺少 positionsBase64（Float32Array 小端字节的 base64）', 'positionsBase64')
  }
  const indicesBase64 = body['indicesBase64']
  if (typeof indicesBase64 !== 'string') {
    return fail('缺少 indicesBase64（Uint32Array 小端字节的 base64）', 'indicesBase64')
  }
  const normalsBase64 = body['normalsBase64']
  if (normalsBase64 !== undefined && typeof normalsBase64 !== 'string') {
    return fail('normalsBase64 必须是 base64 字符串', 'normalsBase64')
  }
  /*
   * 计数（triangleCount / vertexCount）即使传了也**不用**：长度由解码后的数组
   * 决定，写闸门再校验一次。客户端给错计数只会误导，服务端不应把它当输入。
   */
  const decoded =
    normalsBase64 === undefined
      ? decodeMeshBase64(positionsBase64, indicesBase64)
      : decodeMeshBase64(positionsBase64, indicesBase64, normalsBase64)
  if (decoded === undefined) {
    return fail(
      'positionsBase64 / indicesBase64 / normalsBase64 不是合法 base64，' +
        '或解码后字节长度不是 4 的倍数',
      'positionsBase64',
    )
  }
  return okay(decoded)
}

/**
 * 注释文本的**形状**校验：只要求字符串，长度 1..512 属于文档契约，交给
 * `bio-geo` 校验器 → 422；HTTP 层越界报 400 会让同一份错误在两处口径不一。
 */
function parseAnnotationString(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string') return fail(`${field} 必须是字符串`, field)
  return okay(value)
}

/** 可选注释文本：缺省合法；给出时必须是字符串（长度仍归文档校验器）。 */
function parseOptionalAnnotationString(
  value: unknown,
  field: string,
): ParseResult<string | undefined> {
  if (value === undefined) return okay(undefined)
  return parseAnnotationString(value, field)
}

/** 可选注释数字（precision / rotation）：缺省合法；给出时必须是有限数字。 */
function parseOptionalAnnotationNumber(
  value: unknown,
  field: string,
): ParseResult<number | undefined> {
  if (value === undefined) return okay(undefined)
  const number = parseNumber(value, field)
  if (!number.ok) return number
  return okay(number.value)
}

/**
 * 逐面颜色表（P261）：`{面号: #RRGGBB}`。形状/颜色格式在此拒成 400，
 * 面号是否落在 `topology.faces` 范围内由文档校验器判（它知道面数）。
 */
function parseFaceColors(
  value: unknown,
  field: string,
): ParseResult<Readonly<Record<string, string>>> {
  if (!isRecord(value)) {
    return fail(`${field} 必须是 {面号: #RRGGBB} 对象（空对象 = 清除覆盖）`, field)
  }
  const result: Record<string, string> = {}
  for (const [key, color] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) {
      return fail(`${field} 的键 ${key} 必须是十进制面号`, `${field}.${key}`)
    }
    if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) {
      return fail(`${field}[${key}] 必须是 #RRGGBB 颜色`, `${field}.${key}`)
    }
    result[key] = color.toUpperCase()
  }
  return okay(result)
}

/**
 * 多重曲面拓扑（P259）：`{solid, faces:[{area, triangleCount?}], edges:[{points, faceIndices}]}`。
 *
 * 只做**形状**校验；面面积与包围盒的数值合法性/边索引越界由文档校验器统一判
 * 422（那里能给出对象 id 与字段路径）。这里提前拒绝"解不开的 JSON 形状"，
 * 避免把 `topology: "..."` 这种输入带进 store。
 */
/**
 * 面级编辑溯源解析（P266）：只做**形状**校验。
 *
 * 语义校验（已知 op、非重复面号、步数上限）归文档校验器（`geo-polysurface-invalid`
 * → 422）：两处各写一份必然漂移，而"哪个面号越界""op 拼错"这类问题需要与
 * 打开旧文档时同一条错误路径。这里只保证结构不会让后续代码抛异常。
 */
function parsePolySurfaceEditHistory(
  value: unknown,
): ParseResult<readonly GeoPolySurfaceEditStep[] | undefined> {
  if (value === undefined) return okay(undefined)
  if (!Array.isArray(value)) {
    return fail('editHistory 必须是编辑步骤数组（缺省 = 没有溯源）', 'editHistory')
  }
  const steps: GeoPolySurfaceEditStep[] = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    const label = `editHistory[${index}]`
    if (!isRecord(entry)) {
      return fail(`${label} 必须是 {op, sourceId, faces?} 对象`, label)
    }
    const op = entry['op']
    if (typeof op !== 'string' || op === '') {
      return fail(`${label}.op 必须是非空字符串`, `${label}.op`)
    }
    const sourceId = entry['sourceId']
    if (typeof sourceId !== 'string' || sourceId === '') {
      return fail(`${label}.sourceId 必须是非空对象 id`, `${label}.sourceId`)
    }
    const facesValue = entry['faces']
    let faces: number[] | undefined
    if (facesValue !== undefined) {
      if (!Array.isArray(facesValue)) {
        return fail(`${label}.faces 必须是面号数组`, `${label}.faces`)
      }
      faces = []
      for (let faceIndex = 0; faceIndex < facesValue.length; faceIndex += 1) {
        const face = facesValue[faceIndex]
        if (typeof face !== 'number' || !Number.isInteger(face) || face < 0) {
          return fail(
            `${label}.faces[${faceIndex}] 必须是非负整数面号`,
            `${label}.faces[${faceIndex}]`,
          )
        }
        faces.push(face)
      }
    }
    steps.push(
      faces === undefined
        // 断言安全的理由：上面已逐个确认 op/sourceId 是字符串，faces 是数字数组。
        ? ({ op: op as GeoPolySurfaceEditStep['op'], sourceId } as GeoPolySurfaceEditStep)
        : ({ op: op as GeoPolySurfaceEditStep['op'], sourceId, faces } as GeoPolySurfaceEditStep),
    )
  }
  return okay(steps)
}

function parsePolySurfaceTopology(
  value: unknown,
  field: string,
): ParseResult<GeoPolySurfaceTopology> {
  if (!isRecord(value)) {
    return fail(`${field} 必须是 {solid, faces, edges} 对象`, field)
  }
  if (typeof value['solid'] !== 'boolean') {
    return fail(`${field}.solid 必须是布尔值`, `${field}.solid`)
  }
  const facesValue = value['faces']
  if (!Array.isArray(facesValue) || facesValue.length === 0) {
    return fail(`${field}.faces 必须是非空数组（至少 1 张面）`, `${field}.faces`)
  }
  const faces: { area: number; triangleCount?: number }[] = []
  for (let index = 0; index < facesValue.length; index += 1) {
    const face = facesValue[index]
    if (!isRecord(face) || typeof face['area'] !== 'number' || !Number.isFinite(face['area'])) {
      return fail(`${field}.faces[${index}].area 必须是有限数`, `${field}.faces[${index}].area`)
    }
    // P261 逐面三角计数（可选）：有就透传，面/三角形映射靠它；没有保持“未映射”。
    const triangleCount = face['triangleCount']
    if (triangleCount === undefined) {
      faces.push({ area: face['area'] })
      continue
    }
    if (
      typeof triangleCount !== 'number' ||
      !Number.isInteger(triangleCount) ||
      triangleCount < 0
    ) {
      return fail(
        `${field}.faces[${index}].triangleCount 必须是非负整数`,
        `${field}.faces[${index}].triangleCount`,
      )
    }
    faces.push({ area: face['area'], triangleCount })
  }
  const edgesValue = value['edges']
  if (!Array.isArray(edgesValue)) {
    return fail(`${field}.edges 必须是边数组`, `${field}.edges`)
  }
  const edges: { points: Vec3[]; faceIndices: number[] }[] = []
  for (let index = 0; index < edgesValue.length; index += 1) {
    const edge = edgesValue[index]
    if (!isRecord(edge)) {
      return fail(`${field}.edges[${index}] 必须是 {points, faceIndices} 对象`, `${field}.edges[${index}]`)
    }
    const pointsValue = edge['points']
    if (!Array.isArray(pointsValue) || pointsValue.length < 2) {
      return fail(
        `${field}.edges[${index}].points 至少需要 2 个点`,
        `${field}.edges[${index}].points`,
      )
    }
    const points: Vec3[] = []
    for (let pointIndex = 0; pointIndex < pointsValue.length; pointIndex += 1) {
      const point = parseVec3(pointsValue[pointIndex], `${field}.edges[${index}].points[${pointIndex}]`)
      if (!point.ok) return point
      points.push(point.value)
    }
    const facesField = edge['faceIndices']
    if (!Array.isArray(facesField)) {
      return fail(
        `${field}.edges[${index}].faceIndices 必须是面索引数组`,
        `${field}.edges[${index}].faceIndices`,
      )
    }
    const faceIndices: number[] = []
    for (let faceIndex = 0; faceIndex < facesField.length; faceIndex += 1) {
      const current = facesField[faceIndex]
      if (
        typeof current !== 'number' ||
        !Number.isInteger(current) ||
        current < 0 ||
        current >= faces.length
      ) {
        return fail(
          `${field}.edges[${index}].faceIndices[${faceIndex}] 必须是 [0, ${faces.length}) 的整数`,
          `${field}.edges[${index}].faceIndices[${faceIndex}]`,
        )
      }
      faceIndices.push(current)
    }
    edges.push({ points, faceIndices })
  }
  return okay({ solid: value['solid'], faces, edges })
}

/* ─────────────── 初等曲线提示（nurbs-curve 的 primitive） ─────────────── */

/** primitive 各 kind 的字段白名单；多余字段 400（与顶层白名单同口径）。 */
const PRIMITIVE_FIELDS: Readonly<Record<GeoCurvePrimitiveInput['kind'], readonly string[]>> = {
  line: ['kind', 'start', 'end'],
  polyline: ['kind', 'vertices', 'closed'],
  circle: ['kind', 'center', 'normal', 'radius'],
  arc: ['kind', 'center', 'normal', 'radius', 'startAngle', 'endAngle'],
  ellipse: ['kind', 'center', 'normal', 'majorRadius', 'minorRadius', 'rotation'],
  spline: ['kind', 'fitPoints', 'closed'],
}

/** 可选布尔字段：缺省取 fallback（`closed` 对折线/样条的语义是「首尾相连」）。 */
function parseOptionalBoolean(
  value: unknown,
  field: string,
  fallback: boolean,
): ParseResult<boolean> {
  if (value === undefined) return okay(fallback)
  if (typeof value !== 'boolean') return fail(`${field} 必须是布尔值`, field)
  return okay(value)
}

/** primitive 的点数组（折线顶点 / 样条拟合点）；只接受坐标。 */
function parsePrimitivePointArray(
  value: unknown,
  field: string,
): ParseResult<readonly Vec3[]> {
  if (value === undefined) return fail(`缺少 ${field}（坐标数组）`, field)
  if (!Array.isArray(value)) return fail(`${field} 必须是坐标数组 [[x,y,z], ...]`, field)
  const items: readonly unknown[] = value
  const points: Vec3[] = []
  for (let index = 0; index < items.length; index += 1) {
    const parsed = parseVec3(items[index], `${field}[${index}]`)
    if (!parsed.ok) return parsed
    points.push(parsed.value)
  }
  return okay(points)
}

/**
 * 初等曲线提示（创建入参的 `primitive`）。
 *
 * 点字段**只接受坐标**：提示描述的是几何参数，不是文档引用。需要按点 id 建曲线
 * 请改用 NURBS 极点入参（`controlPoints`，由 store 解析 id 并报 `geo-ref-*`）。
 * 这样服务端构造精确 NURBS 时不必回查文档，批量创建也不会出现「同批前向引用」
 * 的时序问题（极点路径已由 store 的试算文档覆盖）。
 */
function parseCurvePrimitive(value: unknown, field: string): ParseResult<GeoCurvePrimitiveInput> {
  if (!isRecord(value)) return fail(`${field} 必须是 {kind,...} 对象`, field)
  const kindValue = value['kind']
  if (
    kindValue !== 'line' &&
    kindValue !== 'polyline' &&
    kindValue !== 'circle' &&
    kindValue !== 'arc' &&
    kindValue !== 'ellipse' &&
    kindValue !== 'spline'
  ) {
    return fail(
      `${field}.kind 必须是 line / polyline / circle / arc / ellipse / spline，` +
        `实际是 ${String(kindValue)}`,
      `${field}.kind`,
    )
  }
  const kind = kindValue
  const unknownKey = firstUnknownKey(value, PRIMITIVE_FIELDS[kind])
  if (unknownKey !== undefined) {
    return fail(
      `${field}（${kind}）不接受字段 ${unknownKey}；只接受 ${PRIMITIVE_FIELDS[kind].join(', ')}`,
      `${field}.${unknownKey}`,
    )
  }
  switch (kind) {
    case 'line': {
      const start = parseVec3(value['start'], `${field}.start`)
      if (!start.ok) return start
      const end = parseVec3(value['end'], `${field}.end`)
      if (!end.ok) return end
      return okay({ kind, start: start.value, end: end.value })
    }
    case 'polyline': {
      const vertices = parsePrimitivePointArray(value['vertices'], `${field}.vertices`)
      if (!vertices.ok) return vertices
      const closed = parseOptionalBoolean(value['closed'], `${field}.closed`, false)
      if (!closed.ok) return closed
      return okay({ kind, vertices: vertices.value, closed: closed.value })
    }
    case 'circle': {
      const center = parseVec3(value['center'], `${field}.center`)
      if (!center.ok) return center
      const normal = parseVec3(value['normal'], `${field}.normal`)
      if (!normal.ok) return normal
      const radius = parseNumber(value['radius'], `${field}.radius`)
      if (!radius.ok) return radius
      return okay({ kind, center: center.value, normal: normal.value, radius: radius.value })
    }
    case 'arc': {
      const center = parseVec3(value['center'], `${field}.center`)
      if (!center.ok) return center
      const normal = parseVec3(value['normal'], `${field}.normal`)
      if (!normal.ok) return normal
      const radius = parseNumber(value['radius'], `${field}.radius`)
      if (!radius.ok) return radius
      const startAngle = parseNumber(value['startAngle'], `${field}.startAngle`)
      if (!startAngle.ok) return startAngle
      const endAngle = parseNumber(value['endAngle'], `${field}.endAngle`)
      if (!endAngle.ok) return endAngle
      return okay({
        kind,
        center: center.value,
        normal: normal.value,
        radius: radius.value,
        startAngle: startAngle.value,
        endAngle: endAngle.value,
      })
    }
    case 'ellipse': {
      const center = parseVec3(value['center'], `${field}.center`)
      if (!center.ok) return center
      const normal = parseVec3(value['normal'], `${field}.normal`)
      if (!normal.ok) return normal
      const majorRadius = parseNumber(value['majorRadius'], `${field}.majorRadius`)
      if (!majorRadius.ok) return majorRadius
      const minorRadius = parseNumber(value['minorRadius'], `${field}.minorRadius`)
      if (!minorRadius.ok) return minorRadius
      // rotation 缺省 0（与旧 ellipse kind 同口径）。
      let rotation = 0
      if (value['rotation'] !== undefined) {
        const parsed = parseNumber(value['rotation'], `${field}.rotation`)
        if (!parsed.ok) return parsed
        rotation = parsed.value
      }
      return okay({
        kind,
        center: center.value,
        normal: normal.value,
        majorRadius: majorRadius.value,
        minorRadius: minorRadius.value,
        rotation,
      })
    }
    case 'spline': {
      const fitPoints = parsePrimitivePointArray(value['fitPoints'], `${field}.fitPoints`)
      if (!fitPoints.ok) return fitPoints
      const closed = parseOptionalBoolean(value['closed'], `${field}.closed`, false)
      if (!closed.ok) return closed
      return okay({ kind, fitPoints: fitPoints.value, closed: closed.value })
    }
  }
}

/**
 * 初等曲线提示 → **精确** NURBS（`bio-geo` 的构造器，不是采样拟合）。
 *
 * 退化输入（半径/法向为零、点数不足、闭合折线少于 3 点、长短轴写反…）返回
 * undefined，由调用方报 422 `geo-nurbs-curve-invalid`——构造器不抛异常，与
 * `bio-3dm` 的 `buildConicNurbs` 同口径。
 */
function nurbsShapeFromPrimitive(primitive: GeoCurvePrimitiveInput): GeoNurbsCurveShape | undefined {
  switch (primitive.kind) {
    case 'line':
      return lineToNurbs(primitive.start, primitive.end)
    case 'polyline':
      return polylineToNurbs(primitive.vertices, primitive.closed)
    case 'circle':
      return circleToNurbs(primitive.center, primitive.normal, primitive.radius)
    case 'arc':
      return arcToNurbs(
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.startAngle,
        primitive.endAngle,
      )
    case 'ellipse':
      return ellipseToNurbs(
        primitive.center,
        primitive.normal,
        primitive.majorRadius,
        primitive.minorRadius,
        primitive.rotation,
      )
    case 'spline':
      return splineToNurbs(primitive.fitPoints, primitive.closed)
  }
}

/** 初等提示 → 创建规格（服务端构造精确 NURBS）；退化输入返回 undefined。 */
function curveSpecFromPrimitive(
  primitive: GeoCurvePrimitiveInput,
  style?: GeoStyle,
): CreateSpec | undefined {
  const shape = nurbsShapeFromPrimitive(primitive)
  if (shape === undefined) return undefined
  // 创建入参同时带显式 NURBS 与 primitive：store 会按 primitive 落成类型化曲线，
  // 并用显式 NURBS 做几何一致性核对。
  return { ...shape, primitive, ...(style === undefined ? {} : { style }) }
}

function parseCreateBody(body: unknown): ParseResult<CreateSpec> {
  if (!isRecord(body)) return fail('请求体必须是 JSON 对象', 'body')
  // 明确拒绝而不是忽略：客户端若传 layerId，说明它期待“直接建到某层”，
  // 但契约是“新对象进当前层”。静默忽略会让它以为生效了。
  if (body['layerId'] !== undefined) {
    return fail(
      '创建对象一律进入当前图层（currentLayerId），不接受 layerId；' +
        '改图层归属请用 POST /api/geo/layers/assign',
      'layerId',
    )
  }
  const kindValue = body['kind']
  if (!isGeoObjectKind(kindValue)) {
    return fail(
      `kind 必须是 ${GEO_OBJECT_KINDS.join(' / ')}，实际是 ${String(kindValue)}；` +
        '初等曲线（线/折线/圆/弧/椭圆/样条）请用 nurbs-curve + primitive',
      'kind',
    )
  }
  const kind = kindValue
  const unknownKey = firstUnknownKey(body, CREATE_FIELDS[kind])
  if (unknownKey !== undefined) {
    return fail(
      `创建 ${kind} 不接受字段 ${unknownKey}；只接受 ${CREATE_FIELDS[kind].join(', ')}`,
      unknownKey,
    )
  }
  const styleResult = parseStyle(body['style'], 'style')
  if (!styleResult.ok) return styleResult
  const style = styleResult.value

  switch (kind) {
    case 'brep':
      // 中性 B-Rep 只能由 3dm 导入产生（或打开合法文档）；脚本拼拓扑会绕过
      // 几何校验，因此创建入口显式拒绝，而不是接受一个半懂的 brep 字段。
      return fail(
        'brep 对象只能由 3dm 导入产生，不能通过创建接口写入；' +
          '导入后用 PATCH 只能改样式（三角化/编辑在 M2）',
        'kind',
      )
    case 'point': {
      const point = parseVec3(body['point'], 'point')
      if (!point.ok) return point
      return okay(
        style === undefined
          ? { kind, point: point.value }
          : { kind, point: point.value, style },
      )
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      // 顶层 body 就是一条 shape（kind + 几何字段 + style 已单独解析）。
      const shape = parseCurveShape(body, 'body')
      if (!shape.ok) return shape
      return okay(createSpecOfCurveShape(shape.value, style))
    }
    case 'trimmed-curve': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      // 只判“是不是有限数字”；[0,1] 与 start<end 属于内核/文档契约，交给
      // bio-geo 校验器 → 422 带新错误码，避免 HTTP 与写闸门两套判据。
      const start = parseNumber(body['start'], 'start')
      if (!start.ok) return start
      const end = parseNumber(body['end'], 'end')
      if (!end.ok) return end
      return okay(
        style === undefined
          ? { kind, source: source.value, start: start.value, end: end.value }
          : { kind, source: source.value, start: start.value, end: end.value, style },
      )
    }
    case 'offset-curve': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      const distance = parseNumber(body['distance'], 'distance')
      if (!distance.ok) return distance
      return okay(
        style === undefined
          ? { kind, source: source.value, distance: distance.value }
          : { kind, source: source.value, distance: distance.value, style },
      )
    }
    case 'nurbs-curve': {
      // 曲线统一：只有一种曲线 kind。两种入参形态，二选一：
      //  1) 显式 NURBS —— degree/controlPoints/knots/multiplicities/periodic 齐全，
      //     可选 primitive 提示（store 会校验提示与几何一致）；
      //  2) 初等提示 —— 只给 primitive，服务端用 `lineToNurbs` 等构造成精确 NURBS。
      // 两者同时给时以显式字段为准，primitive 原样透传。
      const explicitFields = [
        'degree',
        'controlPoints',
        'knots',
        'multiplicities',
        'periodic',
      ] as const
      const explicitCount = explicitFields.filter((field) => body[field] !== undefined).length

      let primitive: GeoCurvePrimitiveInput | undefined
      if (body['primitive'] !== undefined) {
        const parsed = parseCurvePrimitive(body['primitive'], 'primitive')
        if (!parsed.ok) return parsed
        primitive = parsed.value
      }
      if (explicitCount === 0) {
        if (primitive === undefined) {
          return fail(
            '创建曲线需要 degree/controlPoints/knots/multiplicities/periodic，' +
              '或给 primitive 由服务端构造精确 NURBS（线/折线/圆/弧/椭圆/样条）',
            'primitive',
          )
        }
        const built = curveSpecFromPrimitive(primitive, style)
        if (built === undefined) {
          return semanticFailure(
            `${primitive.kind} 提示构造不出精确 NURBS：半径/法向为零、点数不足、` +
              '闭合折线少于 3 点或长短轴写反；请修正 primitive 参数',
            'primitive',
          )
        }
        return okay(built)
      }
      if (explicitCount < explicitFields.length) {
        const missing = explicitFields.find((field) => body[field] === undefined)
        return fail(
          `创建曲线缺 ${String(missing)}；显式 NURBS 的 ${explicitFields.join('/')} 必须同时给，` +
            '或只给 primitive 让服务端构造',
          String(missing),
        )
      }
      const degree = parseNumber(body['degree'], 'degree')
      if (!degree.ok) return degree
      const controlPoints = parsePointInputArray(body['controlPoints'], 'controlPoints')
      if (!controlPoints.ok) return controlPoints
      const knots = parseNumberArray(body['knots'], 'knots')
      if (!knots.ok) return knots
      const multiplicities = parseNumberArray(body['multiplicities'], 'multiplicities')
      if (!multiplicities.ok) return multiplicities
      const periodicValue = body['periodic']
      if (typeof periodicValue !== 'boolean') {
        return fail('periodic 必须是布尔值（周期曲线写 true；不能猜）', 'periodic')
      }
      let weights: readonly number[] | undefined
      if (body['weights'] !== undefined) {
        const parsed = parseNumberArray(body['weights'], 'weights')
        if (!parsed.ok) return parsed
        weights = parsed.value
      }
      const base = {
        kind,
        degree: degree.value,
        controlPoints: controlPoints.value,
        knots: knots.value,
        multiplicities: multiplicities.value,
        periodic: periodicValue,
      } as const
      const withWeights = weights === undefined ? base : { ...base, weights }
      const withPrimitive = primitive === undefined ? withWeights : { ...withWeights, primitive }
      return okay(style === undefined ? withPrimitive : { ...withPrimitive, style })
    }
    case 'nurbs-surface': {
      const degreeU = parseNumber(body['degreeU'], 'degreeU')
      if (!degreeU.ok) return degreeU
      const degreeV = parseNumber(body['degreeV'], 'degreeV')
      if (!degreeV.ok) return degreeV
      const poles = parseVec3Grid(body['poles'], 'poles')
      if (!poles.ok) return poles
      const knotsU = parseNumberArray(body['knotsU'], 'knotsU')
      if (!knotsU.ok) return knotsU
      const multiplicitiesU = parseNumberArray(body['multiplicitiesU'], 'multiplicitiesU')
      if (!multiplicitiesU.ok) return multiplicitiesU
      const knotsV = parseNumberArray(body['knotsV'], 'knotsV')
      if (!knotsV.ok) return knotsV
      const multiplicitiesV = parseNumberArray(body['multiplicitiesV'], 'multiplicitiesV')
      if (!multiplicitiesV.ok) return multiplicitiesV
      const closedUValue = body['closedU']
      if (typeof closedUValue !== 'boolean') {
        return fail('closedU 必须是布尔值（不闭合写 false）', 'closedU')
      }
      const closedVValue = body['closedV']
      if (typeof closedVValue !== 'boolean') {
        return fail('closedV 必须是布尔值（不闭合写 false）', 'closedV')
      }
      let weights: readonly (readonly number[])[] | undefined
      if (body['weights'] !== undefined) {
        const parsed = parseNumberGrid(body['weights'], 'weights')
        if (!parsed.ok) return parsed
        weights = parsed.value
      }
      const base = {
        kind,
        degreeU: degreeU.value,
        degreeV: degreeV.value,
        poles: poles.value,
        knotsU: knotsU.value,
        multiplicitiesU: multiplicitiesU.value,
        knotsV: knotsV.value,
        multiplicitiesV: multiplicitiesV.value,
        closedU: closedUValue,
        closedV: closedVValue,
      } as const
      if (style === undefined) {
        return okay(weights === undefined ? base : { ...base, weights })
      }
      return okay(weights === undefined ? { ...base, style } : { ...base, weights, style })
    }
    case 'planar-surface': {
      // v4：boundaries 是闭合曲线 id（或数组）；旧 origin/u/v 三点定义继续接受。
      const boundariesValue = body['boundaries']
      if (boundariesValue !== undefined) {
        const boundaries = parsePlanarSurfaceBoundaries(boundariesValue, 'boundaries')
        if (!boundaries.ok) return boundaries
        return okay(
          style === undefined
            ? { kind, boundaries: boundaries.value }
            : { kind, boundaries: boundaries.value, style },
        )
      }
      const origin = parseId(body['origin'], 'origin')
      if (!origin.ok) return origin
      const u = parseId(body['u'], 'u')
      if (!u.ok) return u
      const v = parseId(body['v'], 'v')
      if (!v.ok) return v
      const legacy = { origin: origin.value, u: u.value, v: v.value } as const
      return okay(
        style === undefined
          ? { kind, boundaries: legacy }
          : { kind, boundaries: legacy, style },
      )
    }
    case 'extrude-surface': {
      const profile = parseSurfaceCurveInput(body['profile'], 'profile')
      if (!profile.ok) return profile
      const vector = parseVec3(body['vector'], 'vector')
      if (!vector.ok) return vector
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, profile: profile.value, vector: vector.value } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'revolve-surface': {
      const profile = parseSurfaceCurveInput(body['profile'], 'profile')
      if (!profile.ok) return profile
      const axisOrigin = parseVec3(body['axisOrigin'], 'axisOrigin')
      if (!axisOrigin.ok) return axisOrigin
      const axisDirection = parseVec3(body['axisDirection'], 'axisDirection')
      if (!axisDirection.ok) return axisDirection
      const angle = parseNumber(body['angle'], 'angle')
      if (!angle.ok) return angle
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = {
        kind,
        profile: profile.value,
        axisOrigin: axisOrigin.value,
        axisDirection: axisDirection.value,
        angle: angle.value,
      } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'loft-surface': {
      const sections = parseSurfaceCurveInputArray(body['sections'], 'sections')
      if (!sections.ok) return sections
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, sections: sections.value } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'sweep-surface': {
      const profile = parseSurfaceCurveInput(body['profile'], 'profile')
      if (!profile.ok) return profile
      // 新字段 rail 与旧字段 path 同义；同时给两个时拒绝，避免静默丢掉一个。
      if (body['rail'] !== undefined && body['path'] !== undefined) {
        return fail('扫掠面只接受 rail 或 path 之一（path 是 rail 的旧字段名）', 'path')
      }
      const railValue = body['rail'] === undefined ? body['path'] : body['rail']
      const rail = parseSurfaceCurveInput(railValue, body['rail'] === undefined ? 'path' : 'rail')
      if (!rail.ok) return rail
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, profile: profile.value, rail: rail.value } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'patch-surface': {
      const boundaries = parseSurfaceCurveInputArray(body['boundaries'], 'boundaries')
      if (!boundaries.ok) return boundaries
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, boundaries: boundaries.value } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'trimmed-surface': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      const cutters = parseSurfaceCurveInputArray(body['cutters'], 'cutters')
      if (!cutters.ok) return cutters
      const keepValue = body['keep']
      if (keepValue !== 'inside' && keepValue !== 'outside') {
        return fail(`keep 必须是 'inside' 或 'outside'（当前 ${String(keepValue)}）`, 'keep')
      }
      const base = { kind, source: source.value, cutters: cutters.value, keep: keepValue } as const
      return okay(style === undefined ? base : { ...base, style })
    }
    case 'joined-surface': {
      const sources = parseObjectIdArray(body['sources'], 'sources')
      if (!sources.ok) return sources
      const base = { kind, sources: sources.value } as const
      return okay(style === undefined ? base : { ...base, style })
    }
    case 'offset-surface': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      const distance = body['distance']
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
        return fail('distance 必须是非零有限数（正 = 沿源曲面法向）', 'distance')
      }
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, source: source.value, distance } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'shell-surface': {
      const source = parseId(body['source'], 'source')
      if (!source.ok) return source
      const thickness = body['thickness']
      if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
        return fail('thickness 必须是大于 0 的有限数', 'thickness')
      }
      const options = parseSurfaceOptions(body['options'], 'options')
      if (!options.ok) return options
      const base = { kind, source: source.value, thickness } as const
      return okay({
        ...base,
        ...(options.value === undefined ? {} : { options: options.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'polysurface': {
      const sourcesValue = body['sources']
      let sources: readonly GeoObjectId[] = []
      if (sourcesValue !== undefined) {
        const parsedSources = parseObjectIdArray(sourcesValue, 'sources')
        if (!parsedSources.ok) return parsedSources
        sources = parsedSources.value
      }
      const brep = parsePolySurfaceBrep(body['brep'])
      if (!brep.ok) return brep
      const topology = parsePolySurfaceTopology(body['topology'], 'topology')
      if (!topology.ok) return topology
      const meshRecord = body['mesh']
      if (!isRecord(meshRecord)) {
        return fail('mesh 必须是包含 positionsBase64/indicesBase64 的对象', 'mesh')
      }
      const mesh = parseMeshGeometry(meshRecord)
      if (!mesh.ok) return mesh
      const area = body['area']
      if (typeof area !== 'number' || !Number.isFinite(area) || area < 0) {
        return fail('area 必须是大于等于 0 的有限数（m²）', 'area')
      }
      const boundsValue = body['bounds']
      if (!isRecord(boundsValue)) {
        return fail('bounds 必须是 {min, max} 包围盒对象', 'bounds')
      }
      const min = parseVec3(boundsValue['min'], 'bounds.min')
      if (!min.ok) return min
      const max = parseVec3(boundsValue['max'], 'bounds.max')
      if (!max.ok) return max
      if (body['valid'] !== undefined && typeof body['valid'] !== 'boolean') {
        return fail('valid 必须是布尔值（缺省按 false 处理）', 'valid')
      }
      const editHistory = parsePolySurfaceEditHistory(body['editHistory'])
      if (!editHistory.ok) return editHistory
      const base = {
        kind,
        sources,
        brep: brep.value,
        topology: topology.value,
        mesh: mesh.value,
        area,
        bounds: { min: min.value, max: max.value },
        valid: body['valid'] === true,
      } as const
      if (style === undefined && editHistory.value === undefined) return okay(base)
      return okay({
        ...base,
        ...(editHistory.value === undefined ? {} : { editHistory: editHistory.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'linear-dimension': {
      const start = parseId(body['start'], 'start')
      if (!start.ok) return start
      const end = parseId(body['end'], 'end')
      if (!end.ok) return end
      const offset = parseVec3(body['offset'], 'offset')
      if (!offset.ok) return offset
      const textOverride = parseOptionalAnnotationString(body['textOverride'], 'textOverride')
      if (!textOverride.ok) return textOverride
      const precision = parseOptionalAnnotationNumber(body['precision'], 'precision')
      if (!precision.ok) return precision
      const base = {
        kind,
        start: start.value,
        end: end.value,
        offset: offset.value,
      } as const
      if (style === undefined && textOverride.value === undefined && precision.value === undefined) {
        return okay(base)
      }
      return okay({
        ...base,
        ...(textOverride.value === undefined ? {} : { textOverride: textOverride.value }),
        ...(precision.value === undefined ? {} : { precision: precision.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'text': {
      const position = parseId(body['position'], 'position')
      if (!position.ok) return position
      const text = parseAnnotationString(body['text'], 'text')
      if (!text.ok) return text
      const height = parseNumber(body['height'], 'height')
      if (!height.ok) return height
      const rotation = parseOptionalAnnotationNumber(body['rotation'], 'rotation')
      if (!rotation.ok) return rotation
      const base = { kind, position: position.value, text: text.value, height: height.value } as const
      if (style === undefined && rotation.value === undefined) return okay(base)
      return okay({
        ...base,
        ...(rotation.value === undefined ? {} : { rotation: rotation.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'leader': {
      const points = parseIdArray(body['points'], 'points')
      if (!points.ok) return points
      const text = parseAnnotationString(body['text'], 'text')
      if (!text.ok) return text
      const height = parseNumber(body['height'], 'height')
      if (!height.ok) return height
      return okay(
        style === undefined
          ? { kind, points: points.value, text: text.value, height: height.value }
          : { kind, points: points.value, text: text.value, height: height.value, style },
      )
    }
    case 'level': {
      const point = parseId(body['point'], 'point')
      if (!point.ok) return point
      const textOverride = parseOptionalAnnotationString(body['textOverride'], 'textOverride')
      if (!textOverride.ok) return textOverride
      const precision = parseOptionalAnnotationNumber(body['precision'], 'precision')
      if (!precision.ok) return precision
      const base = { kind, point: point.value } as const
      if (style === undefined && textOverride.value === undefined && precision.value === undefined) {
        return okay(base)
      }
      return okay({
        ...base,
        ...(textOverride.value === undefined ? {} : { textOverride: textOverride.value }),
        ...(precision.value === undefined ? {} : { precision: precision.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'block-definition': {
      const name = parseBlockName(body['name'], 'name')
      if (!name.ok) return name
      // objects 只收现有对象 id：内嵌几何由 store 复制（与“创建块”从选区发起一致）。
      const objects = parseObjectIdArray(body['objects'], 'objects')
      if (!objects.ok) return objects
      const base = { kind, name: name.value, objects: objects.value } as const
      return okay(style === undefined ? base : { ...base, style })
    }
    case 'block-instance': {
      const definitionId = parseId(body['definitionId'], 'definitionId')
      if (!definitionId.ok) return definitionId
      const insert = parseVec3(body['insert'], 'insert')
      if (!insert.ok) return insert
      const base = { kind, definitionId: definitionId.value, insert: insert.value } as const
      const rotation = parseOptionalAnnotationNumber(body['rotation'], 'rotation')
      if (!rotation.ok) return rotation
      const scale = parseOptionalBlockScale(body['scale'], 'scale')
      if (!scale.ok) return scale
      if (style === undefined && rotation.value === undefined && scale.value === undefined) {
        return okay(base)
      }
      return okay({
        ...base,
        ...(rotation.value === undefined ? {} : { rotation: rotation.value }),
        ...(scale.value === undefined ? {} : { scale: scale.value }),
        ...(style === undefined ? {} : { style }),
      })
    }
    case 'mesh': {
      const mesh = parseMeshGeometry(body)
      if (!mesh.ok) return mesh
      const decoded = mesh.value
      let quad
      if (body['quad'] !== undefined) {
        const parsedQuad = parsePatchMeshQuad(body['quad'])
        if (!parsedQuad.ok) return parsedQuad
        quad = parsedQuad.value
      }
      const base = {
        kind: 'mesh' as const,
        positions: decoded.positions,
        indices: decoded.indices,
        ...(decoded.normals === undefined ? {} : { normals: decoded.normals }),
        ...(quad === undefined ? {} : { quad }),
      }
      return okay(style === undefined ? base : { ...base, style })
    }
    default:
      return fail(
        `暂不支持直接创建 ${kind}；类型化曲线由导入/迁移产生，` +
          '创建请用 nurbs-curve + primitive（R4 再开放逐类型创建表单）',
        'kind',
      )
  }
}

/**
 * 批量创建请求体：`{objects:[spec...]}`，每个 spec 与 `POST /api/geo/objects`
 * 完全同形（含 style；`layerId` 仍按“新对象进当前层”拒绝）。
 *
 * 先整批解析、再一次性写入：任何一条形状非法都在这里回 400，`GeoStore` 连
 * 不可变副本都不会构造；形状合法但几何/引用不合法时由写闸门的全量校验回 422。
 * 两条路径都保证**零写入**，不会出现“前几条成功、后几条失败”的半批。
 */
function parseBatchBody(body: unknown): ParseResult<readonly CreateSpec[]> {
  if (!isRecord(body)) return fail('请求体必须是 JSON 对象', 'body')
  const unknownKey = firstUnknownKey(body, ['objects'])
  if (unknownKey !== undefined) {
    return fail(`批量创建不接受字段 ${unknownKey}；只接受 objects`, unknownKey)
  }
  const objects = body['objects']
  if (!Array.isArray(objects)) {
    return fail('objects 必须是创建规格数组', 'objects')
  }
  if (objects.length === 0) {
    return fail('objects 不能是空数组（没有对象可创建）', 'objects')
  }
  const specs: CreateSpec[] = []
  for (let index = 0; index < objects.length; index += 1) {
    const parsed = parseCreateBody(objects[index])
    if (!parsed.ok) {
      // 字段路径重定基到数组位置：客户端能直接定位到 objects[2].radius，
      // 而不是拿到一个看起来像单条创建的错误。
      const prefix = `objects[${index}]`
      // 字段路径重定基，同时保留失败档位（几何退化的 422 不能被降级成 400）。
      return {
        ok: false,
        message: `${prefix}：${parsed.message}`,
        ...(parsed.field === undefined ? {} : { field: `${prefix}.${parsed.field}` }),
        ...(parsed.status === undefined ? {} : { status: parsed.status }),
        ...(parsed.code === undefined ? {} : { code: parsed.code }),
      }
    }
    specs.push(parsed.value)
  }
  return okay(specs)
}

function parseUpdatePatchFields(
  kind: GeoObjectKind,
  value: Record<string, unknown>,
): ParseResult<UpdatePatch> {
  const patch: UpdatePatch = {}
  switch (kind) {
    case 'point': {
      if (value['point'] !== undefined) {
        const point = parseVec3(value['point'], 'patch.point')
        if (!point.ok) return point
        patch.point = point.value
      }
      break
    }
    case 'trimmed-curve': {
      for (const [field, key] of [
        ['start', 'trimStart'],
        ['end', 'trimEnd'],
      ] as const) {
        if (value[field] === undefined) continue
        const number = parseNumber(value[field], `patch.${field}`)
        if (!number.ok) return number
        patch[key] = number.value
      }
      break
    }
    case 'offset-curve': {
      if (value['distance'] !== undefined) {
        const distance = parseNumber(value['distance'], 'patch.distance')
        if (!distance.ok) return distance
        patch.offsetDistance = distance.value
      }
      break
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve': {
      if (value['shape'] !== undefined) {
        const shape = parseCurveShape(value['shape'], 'patch.shape')
        if (!shape.ok) return shape
        patch.shape = shape.value
      }
      break
    }
    case 'nurbs-curve': {
      if (value['degree'] !== undefined) {
        const degree = parseNumber(value['degree'], 'patch.degree')
        if (!degree.ok) return degree
        patch.degree = degree.value
      }
      if (value['controlPoints'] !== undefined) {
        const controlPoints = parsePointInputArray(value['controlPoints'], 'patch.controlPoints')
        if (!controlPoints.ok) return controlPoints
        patch.controlPoints = controlPoints.value
      }
      for (const field of ['weights', 'knots', 'multiplicities'] as const) {
        if (value[field] === undefined) continue
        const numbers = parseNumberArray(value[field], `patch.${field}`)
        if (!numbers.ok) return numbers
        patch[field] = numbers.value
      }
      if (value['periodic'] !== undefined) {
        if (typeof value['periodic'] !== 'boolean') {
          return fail('patch.periodic 必须是布尔值', 'patch.periodic')
        }
        patch.periodic = value['periodic']
      }
      break
    }
    case 'nurbs-surface': {
      for (const field of ['degreeU', 'degreeV'] as const) {
        if (value[field] === undefined) continue
        const number = parseNumber(value[field], `patch.${field}`)
        if (!number.ok) return number
        patch[field] = number.value
      }
      if (value['poles'] !== undefined) {
        const poles = parseVec3Grid(value['poles'], 'patch.poles')
        if (!poles.ok) return poles
        patch.poles = poles.value
      }
      if (value['weights'] !== undefined) {
        const weights = parseNumberGrid(value['weights'], 'patch.weights')
        if (!weights.ok) return weights
        patch.weights = weights.value
      }
      for (const field of [
        'knotsU',
        'multiplicitiesU',
        'knotsV',
        'multiplicitiesV',
      ] as const) {
        if (value[field] === undefined) continue
        const numbers = parseNumberArray(value[field], `patch.${field}`)
        if (!numbers.ok) return numbers
        patch[field] = numbers.value
      }
      for (const field of ['closedU', 'closedV'] as const) {
        if (value[field] === undefined) continue
        if (typeof value[field] !== 'boolean') {
          return fail(`patch.${field} 必须是布尔值`, `patch.${field}`)
        }
        patch[field] = value[field]
      }
      break
    }
    case 'planar-surface': {
      if (value['boundaries'] !== undefined) {
        const boundaries = parsePlanarSurfaceBoundaries(value['boundaries'], 'patch.boundaries')
        if (!boundaries.ok) return boundaries
        if (typeof boundaries.value === 'string' || Array.isArray(boundaries.value)) {
          const ids = typeof boundaries.value === 'string' ? [boundaries.value] : boundaries.value
          patch.boundaries = ids.map((id) => id as SurfaceCurveInput)
        }
      }
      for (const field of ['origin', 'u', 'v'] as const) {
        if (value[field] === undefined) continue
        const ref = parseId(value[field], `patch.${field}`)
        if (!ref.ok) return ref
        patch[field] = ref.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'extrude-surface': {
      if (value['profile'] !== undefined) {
        const profile = parseSurfaceCurveInput(value['profile'], 'patch.profile')
        if (!profile.ok) return profile
        patch.profile = profile.value
      }
      if (value['vector'] !== undefined) {
        const vector = parseVec3(value['vector'], 'patch.vector')
        if (!vector.ok) return vector
        patch.vector = vector.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'revolve-surface': {
      if (value['profile'] !== undefined) {
        const profile = parseSurfaceCurveInput(value['profile'], 'patch.profile')
        if (!profile.ok) return profile
        patch.profile = profile.value
      }
      for (const field of ['axisOrigin', 'axisDirection'] as const) {
        if (value[field] === undefined) continue
        const vector = parseVec3(value[field], `patch.${field}`)
        if (!vector.ok) return vector
        patch[field] = vector.value
      }
      if (value['angle'] !== undefined) {
        const angle = parseNumber(value['angle'], 'patch.angle')
        if (!angle.ok) return angle
        patch.angle = angle.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'loft-surface': {
      if (value['sections'] !== undefined) {
        const sections = parseSurfaceCurveInputArray(value['sections'], 'patch.sections')
        if (!sections.ok) return sections
        patch.sections = sections.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'sweep-surface': {
      for (const field of ['profile', 'rail', 'path'] as const) {
        if (value[field] === undefined) continue
        const refs = parseSurfaceCurveInput(value[field], `patch.${field}`)
        if (!refs.ok) return refs
        patch[field] = refs.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'patch-surface': {
      if (value['boundaries'] !== undefined) {
        const boundaries = parseSurfaceCurveInputArray(value['boundaries'], 'patch.boundaries')
        if (!boundaries.ok) return boundaries
        patch.boundaries = boundaries.value
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'trimmed-surface': {
      if (value['cutters'] !== undefined) {
        const cutters = parseSurfaceCurveInputArray(value['cutters'], 'patch.cutters')
        if (!cutters.ok) return cutters
        patch.cutters = cutters.value
      }
      if (value['keep'] !== undefined) {
        const keep = value['keep']
        if (keep !== 'inside' && keep !== 'outside') {
          return fail(`patch.keep 必须是 'inside' 或 'outside'（当前 ${String(keep)}）`, 'patch.keep')
        }
        patch.keep = keep
      }
      break
    }
    case 'joined-surface': {
      if (value['sources'] !== undefined) {
        const sources = parseObjectIdArray(value['sources'], 'patch.sources')
        if (!sources.ok) return sources
        patch.sources = sources.value
      }
      break
    }
    case 'offset-surface': {
      if (value['distance'] !== undefined) {
        const distance = value['distance']
        if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
          return fail('patch.distance 必须是非零有限数（正 = 沿源曲面法向）', 'patch.distance')
        }
        patch.distance = distance
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'shell-surface': {
      if (value['thickness'] !== undefined) {
        const thickness = value['thickness']
        if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
          return fail('patch.thickness 必须是大于 0 的有限数', 'patch.thickness')
        }
        patch.thickness = thickness
      }
      if (value['options'] !== undefined) {
        const options = parseSurfaceOptions(value['options'], 'patch.options')
        if (!options.ok) return options
        if (options.value !== undefined) patch.options = options.value
      }
      break
    }
    case 'linear-dimension': {
      for (const field of ['start', 'end'] as const) {
        if (value[field] === undefined) continue
        const ref = parseId(value[field], `patch.${field}`)
        if (!ref.ok) return ref
        patch[field] = ref.value
      }
      if (value['offset'] !== undefined) {
        const offset = parseVec3(value['offset'], 'patch.offset')
        if (!offset.ok) return offset
        patch.offset = offset.value
      }
      if (value['textOverride'] !== undefined) {
        const textOverride = parseAnnotationString(value['textOverride'], 'patch.textOverride')
        if (!textOverride.ok) return textOverride
        patch.textOverride = textOverride.value
      }
      if (value['precision'] !== undefined) {
        const precision = parseNumber(value['precision'], 'patch.precision')
        if (!precision.ok) return precision
        patch.precision = precision.value
      }
      break
    }
    case 'text': {
      if (value['position'] !== undefined) {
        const position = parseId(value['position'], 'patch.position')
        if (!position.ok) return position
        patch.position = position.value
      }
      if (value['text'] !== undefined) {
        const text = parseAnnotationString(value['text'], 'patch.text')
        if (!text.ok) return text
        patch.text = text.value
      }
      if (value['height'] !== undefined) {
        const height = parseNumber(value['height'], 'patch.height')
        if (!height.ok) return height
        patch.height = height.value
      }
      if (value['rotation'] !== undefined) {
        const rotation = parseNumber(value['rotation'], 'patch.rotation')
        if (!rotation.ok) return rotation
        patch.rotation = rotation.value
      }
      break
    }
    case 'leader': {
      if (value['points'] !== undefined) {
        const points = parseIdArray(value['points'], 'patch.points')
        if (!points.ok) return points
        patch.points = points.value
      }
      if (value['text'] !== undefined) {
        const text = parseAnnotationString(value['text'], 'patch.text')
        if (!text.ok) return text
        patch.text = text.value
      }
      if (value['height'] !== undefined) {
        const height = parseNumber(value['height'], 'patch.height')
        if (!height.ok) return height
        patch.height = height.value
      }
      break
    }
    case 'level': {
      if (value['point'] !== undefined) {
        const point = parseId(value['point'], 'patch.point')
        if (!point.ok) return point
        patch.levelPoint = point.value
      }
      if (value['textOverride'] !== undefined) {
        const textOverride = parseAnnotationString(value['textOverride'], 'patch.textOverride')
        if (!textOverride.ok) return textOverride
        patch.textOverride = textOverride.value
      }
      if (value['precision'] !== undefined) {
        const precision = parseNumber(value['precision'], 'patch.precision')
        if (!precision.ok) return precision
        patch.precision = precision.value
      }
      break
    }
    case 'block-definition': {
      if (value['name'] !== undefined) {
        const name = parseBlockName(value['name'], 'patch.name')
        if (!name.ok) return name
        patch.name = name.value
      }
      if (value['objects'] !== undefined) {
        const objects = parseObjectIdArray(value['objects'], 'patch.objects')
        if (!objects.ok) return objects
        patch.objects = objects.value
      }
      break
    }
    case 'block-instance': {
      if (value['definitionId'] !== undefined) {
        const definitionId = parseId(value['definitionId'], 'patch.definitionId')
        if (!definitionId.ok) return definitionId
        patch.definitionId = definitionId.value
      }
      if (value['insert'] !== undefined) {
        const insert = parseVec3(value['insert'], 'patch.insert')
        if (!insert.ok) return insert
        patch.insert = insert.value
      }
      if (value['rotation'] !== undefined) {
        const rotation = parseNumber(value['rotation'], 'patch.rotation')
        if (!rotation.ok) return rotation
        patch.rotation = rotation.value
      }
      if (value['scale'] !== undefined) {
        const scale = parseOptionalBlockScale(value['scale'], 'patch.scale')
        if (!scale.ok) return scale
        if (scale.value !== undefined) patch.scale = scale.value
      }
      break
    }
    case 'polysurface': {
      // P261：逐面颜色是显示样式，和几何 patch 分开；只改颜色不改 BRep/拓扑。
      if (value['faceColors'] !== undefined) {
        const faceColors = parseFaceColors(value['faceColors'], 'patch.faceColors')
        if (!faceColors.ok) return faceColors
        patch.faceColors = faceColors.value
      }
      break
    }
    case 'mesh': {
      for (const field of ['positionsBase64', 'indicesBase64', 'normalsBase64'] as const) {
        if (value[field] === undefined) continue
        if (typeof value[field] !== 'string') {
          return fail(`patch.${field} 必须是 base64 字符串`, `patch.${field}`)
        }
        patch[field] = value[field]
      }
      if (value['quad'] !== undefined) {
        const quad = parsePatchMeshQuad(value['quad'])
        if (!quad.ok) return quad
        patch.quad = quad.value
      }
      break
    }
  }
  const userStrings = parsePatchUserStrings(value['userStrings'], 'patch.userStrings')
  if (!userStrings.ok) return userStrings
  if (userStrings.value !== undefined) patch.userStrings = userStrings.value
  const userData = parsePatchUserData(value['userData'], 'patch.userData')
  if (!userData.ok) return userData
  if (userData.value !== undefined) patch.userData = userData.value
  const style = parseStyle(value['style'], 'patch.style')
  if (!style.ok) return style
  if (style.value !== undefined) {
    if (style.value.color !== undefined && !HEX_COLOR_PATTERN.test(style.value.color)) {
      return fail('patch.style.color 必须是 #rrggbb（6 位十六进制）', 'patch.style.color')
    }
    patch.style = style.value
  }
  return okay(patch)
}

/** 与 bio-geo 图层/对象样式同口径：`#rrggbb`（大小写不敏感）。 */
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/** 与 bio-geo `validateUserData` 同口径的 base64 形状（字节内容不解释）。 */
const USER_DATA_BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * 对象级用户字符串（R5）：只校验形状（扁平字符串表）；条数 / 键 / 值长度上限
 * 由 `bio-geo` 的 `validateUserStrings` 在写闸门统一判（422
 * `geo-user-strings-invalid`），HTTP 层不复制第二套阈值。
 */
function parsePatchUserStrings(
  value: unknown,
  field: string,
): ParseResult<Readonly<Record<string, string>> | undefined> {
  if (value === undefined) return okay(undefined)
  if (!isRecord(value)) return fail(`${field} 必须是扁平字符串表 {key: string}`, field)
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      return fail(`${field}.${key} 必须是字符串（用户字符串只有字符串值）`, `${field}.${key}`)
    }
    result[key] = entry
  }
  return okay(result)
}

/**
 * 对象级不透明用户数据（R5）：`pluginId` 必填，`classId`/`className`/`dataBase64`/
 * `archiveVersion` 可选。形状与 base64 编码在这里判（400）；条数/字节上限仍归
 * 写闸门（422 `geo-user-data-invalid`），避免 HTTP 层复制第二套阈值。
 */
function parsePatchUserData(
  value: unknown,
  field: string,
): ParseResult<readonly GeoUserDataEntry[] | undefined> {
  if (value === undefined) return okay(undefined)
  if (!Array.isArray(value)) return fail(`${field} 必须是数组`, field)
  const entries: GeoUserDataEntry[] = []
  for (let index = 0; index < value.length; index += 1) {
    const raw: unknown = value[index]
    const entryField = `${field}[${index}]`
    if (!isRecord(raw)) return fail(`${entryField} 必须是 {pluginId, …} 对象`, entryField)
    const pluginId = raw['pluginId']
    if (typeof pluginId !== 'string' || pluginId === '') {
      return fail(`${entryField}.pluginId 必须是非空字符串`, `${entryField}.pluginId`)
    }
    const entry: {
      pluginId: string
      classId?: string
      className?: string
      dataBase64?: string
      archiveVersion?: number
    } = { pluginId }
    for (const key of ['classId', 'className', 'dataBase64'] as const) {
      const fieldValue = raw[key]
      if (fieldValue === undefined) continue
      if (typeof fieldValue !== 'string') {
        return fail(`${entryField}.${key} 必须是字符串`, `${entryField}.${key}`)
      }
      if (
        key === 'dataBase64' &&
        (!USER_DATA_BASE64_PATTERN.test(fieldValue) || fieldValue.length % 4 !== 0)
      ) {
        return fail(
          `${entryField}.dataBase64 不是合法 base64（长度必须是 4 的倍数）`,
          `${entryField}.dataBase64`,
        )
      }
      entry[key] = fieldValue
    }
    const archiveVersion = raw['archiveVersion']
    if (archiveVersion !== undefined) {
      if (typeof archiveVersion !== 'number' || !Number.isInteger(archiveVersion)) {
        return fail(`${entryField}.archiveVersion 必须是非负整数`, `${entryField}.archiveVersion`)
      }
      entry.archiveVersion = archiveVersion
    }
    entries.push(entry)
  }
  return okay(entries)
}

/**
 * `patch.quad` 的形状与解码（P288）：只接受两份 base64 字符串。
 *
 * 计数（faceCount/quadCount）不由客户端给：服务端从字节重算，避免“声明 vs
 * 实际”漂移；结构合法性（偏移/面大小/索引）交给 store 的写闸门。
 */
function parsePatchMeshQuad(value: unknown): ParseResult<GeoMeshQuadInput> {
  if (!isRecord(value)) {
    return fail('patch.quad 必须是 {faceOffsetsBase64, faceVerticesBase64} 对象', 'patch.quad')
  }
  const offsets = value['faceOffsetsBase64']
  const vertices = value['faceVerticesBase64']
  if (typeof offsets !== 'string') {
    return fail('patch.quad.faceOffsetsBase64 必须是 base64 字符串', 'patch.quad.faceOffsetsBase64')
  }
  if (typeof vertices !== 'string') {
    return fail('patch.quad.faceVerticesBase64 必须是 base64 字符串', 'patch.quad.faceVerticesBase64')
  }
  const decoded = decodeMeshQuadBase64(offsets, vertices)
  if (decoded === undefined) {
    return fail(
      'patch.quad 的 base64 无法解码，或解码后字节长度不是 4 的倍数',
      'patch.quad.faceOffsetsBase64',
    )
  }
  return okay(decoded)
}

/** 409 的引用者摘要：客户端列表只用到 id/kind/name，不必回传整个对象定义。 */
function referrerSummary(object: GeoObjectDef): Record<string, unknown> {
  const summary: Record<string, unknown> = { id: object.id, kind: object.kind }
  if (object.style?.name !== undefined) summary['name'] = object.style.name
  return summary
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function badRequest(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/**
 * 解析失败 → HTTP 响应。
 *
 * 默认 400（字段形状错误）；`ParseFailure.status` 只在「形状合法、几何退化到
 * 构造不出精确 NURBS」时出现，按 422 + `geo-nurbs-curve-invalid` 下发——与 store
 * 的写闸门同档，客户端不必按「是 HTTP 层拒的还是 store 拒的」分流。
 */
function parseFailureResponse(failure: ParseFailure): GeoApiResponse {
  if (failure.status === undefined) return badRequest(failure.message, failure.field)
  const error: Record<string, unknown> = {
    code: failure.code ?? 'geo-invalid-parameter',
    message: failure.message,
  }
  if (failure.field !== undefined) error['field'] = failure.field
  return { status: failure.status, body: { ok: false, error } }
}

/** AI 调用的失败帧：码/状态由调用点决定（400 参数、409 确认、422 语义）。 */
function aiFailure(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): GeoApiResponse {
  return { status, body: { ok: false, error: { code, message, ...extra } } }
}

/**
 * 引用语义错误（422）：参数形状合法，但引用的对象不存在/不是点。
 *
 * 与 400 分开是因为用户改法不同：400 是“把参数写对”，422 是“先建/先改引用目标”。
 */
function aiSemanticError(message: string, field: string): GeoApiResponse {
  return aiFailure(422, 'geo-invalid-reference', message, { field })
}

/** AI 工具可选的 target layer：形状错误 400，存在性由 store 的写闸门判（404）。 */
function readAiLayerId(args: Record<string, unknown>): ParseResult<GeoLayerId | undefined> {
  if (args['layerId'] === undefined) return okay(undefined)
  return parseLayerId(args['layerId'], 'args.layerId')
}

/**
 * AI 读取工具的对象摘要：id/kind/layerId + 可选名称。
 * 不回传完整定义：列表工具给 LLM 的是“可引用的 id”，细节读文档本身。
 */
function aiObjectSummary(object: GeoObjectDef): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: object.id,
    kind: object.kind,
    layerId: object.layerId,
  }
  if (object.style?.name !== undefined) summary['name'] = object.style.name
  return summary
}

/**
 * 3dm 交换的硬失败：`geo-3dm-invalid`（400）。
 *
 * 与 `geo-invalid-parameter` 区分开：客户端按 code 分流，"这个文件不是 3dm/
 * 已损坏"要给用户换文件的操作入口（重新选文件），而不是让他去改请求字段。
 */
function threeDmInvalid(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-3dm-invalid', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/**
 * 存储层错误 → HTTP 状态。图层码按“客户端能不能自己修”分档：
 * 404 引用不存在（含 layer-not-found）；400 字段/命名/父环错误（改参数可修）；
 * 409 与文档状态冲突（最后一层、当前层、层上还有对象）；422 其余文档问题。
 */
function statusOfStoreError(code: GeoStoreError['code']): number {
  switch (code) {
    case 'geo-not-found':
    case 'geo-layer-not-found':
      return 404
    case 'geo-layer-invalid':
    case 'geo-layer-name-duplicate':
    case 'geo-layer-cycle':
      return 400
    case 'geo-in-use':
    case 'geo-layer-last':
    case 'geo-layer-current':
    case 'geo-layer-in-use':
      return 409
    default:
      return 422
  }
}

function storeErrorResponse(error: unknown): GeoApiResponse {
  if (!(error instanceof GeoStoreError)) throw error
  const detail: Record<string, unknown> = { code: error.code, message: error.message }
  if (error.issues !== undefined) detail['issues'] = error.issues
  if (error.referrers !== undefined) {
    detail['referrers'] = error.referrers.map(referrerSummary)
  }
  // 图层冲突/引用错误要带“是哪一层、有哪些对象”，客户端才能直接给操作入口。
  if (error.layerId !== undefined) detail['layerId'] = error.layerId
  if (error.objectIds !== undefined) detail['objectIds'] = error.objectIds
  return { status: statusOfStoreError(error.code), body: { ok: false, error: detail } }
}

function openFailed(path: string, message: string, issues?: readonly GeoIssue[]): GeoApiResponse {
  const error: Record<string, unknown> = {
    code: 'geo-open-failed',
    message: `打开几何文档失败：${path}；${message}`,
  }
  if (issues !== undefined) error['issues'] = issues
  return { status: 422, body: { ok: false, error } }
}

/**
 * 「另存为」文件名解析：只接受**单个文件名**，不接受路径。
 *
 * 为什么不允许路径：写盘终点固定为服务端的 `dataDir`，让浏览器传 `/tmp/x`
 * 会绕过数据目录的边界；需要换目录时应改数据目录配置，而不是让一次 UI
 * 操作把文件写到任意位置。
 *
 * 规则：1–80 字符、非空、不含 `/` `\\` 与控制字符、不能是 `.` / `..`；
 * 没有 `.json` 后缀时自动补上。坏输入返回可读原因，不抛异常。
 */
export function parseSaveAsName(
  body: unknown,
): { readonly ok: true; readonly fileName: string } | { readonly ok: false; readonly message: string } {
  const value =
    body !== null && typeof body === 'object' ? (body as { readonly name?: unknown }).name : undefined
  if (typeof value !== 'string') {
    return { ok: false, message: '另存为需要文件名：请求体为 {"name":"<文件名>"}。' }
  }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: false, message: '文件名不能为空。' }
  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, message: '文件名不能是 "." 或 ".."。' }
  }
  if (trimmed.length > 80) return { ok: false, message: '文件名最长 80 个字符。' }
  // 控制字符（含 NUL）会被文件系统拒绝或截断；路径分隔符越出 dataDir。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f/\\]/.test(trimmed)) {
    return { ok: false, message: '文件名不能包含路径分隔符或控制字符。' }
  }
  return { ok: true, fileName: trimmed.endsWith('.json') ? trimmed : `${trimmed}.json` }
}

/**
 * 两个 JSON 值是否逐字段相等（只为增量 diff 用）。
 *
 * 为什么不直接比引用：`GeoStore.document` 每次返回深拷贝，未改动的对象引用
 * 也一定不同；为什么不用 JSON.stringify：一次写要扫 6,700 个对象，字符串化
 * 会多分配几 MB，而这里的递归比较只读字段。
 */
function sameDeltaValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!sameDeltaValue(a[index], b[index])) return false
    }
    return true
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false
      if (!sameDeltaValue(a[key], b[key])) return false
    }
    return true
  }
  return false
}

/**
 * 前后文档对象数组 → 增量 `{changed, deleted}`。
 *
 * - `index` 是对象在**新数组**里的最终位置；changed 按 index 升序；
 * - 新增/字段变化都进 changed（完整对象，客户端直接替换）；
 * - 旧数组里有、新数组里没有的 id 进 deleted（保持旧数组顺序）。
 *
 * O(N) 引用扫描：`GeoStore` 的文档不可变，未改动的对象在前后两版里是**同一个
 * 引用**（`#commit` 的 build 只替换改到的对象），所以先比引用、只有引用不同时
 * 才逐字段比较。1.73 GiB / 5,574 对象一次单点 update 的 diff 从 ~50 ms 降到
 * < 1 ms；撤销/重做交换的是整份文档引用，回退到逐字段路径，仍保持正确。
 */
function deltaBetweenObjects(
  previous: readonly GeoObjectDef[],
  next: readonly GeoObjectDef[],
): { changed: GeoDeltaChange[]; deleted: GeoObjectId[] } {
  const previousById = new Map<GeoObjectId, GeoObjectDef>()
  for (const object of previous) previousById.set(object.id, object)
  const nextIds = new Set<GeoObjectId>()
  const changed: GeoDeltaChange[] = []
  for (let index = 0; index < next.length; index += 1) {
    const object = next[index]
    if (object === undefined) continue
    nextIds.add(object.id)
    const before = previousById.get(object.id)
    if (before === undefined || (before !== object && !sameDeltaValue(before, object))) {
      changed.push({ id: object.id, index, object })
    }
  }
  const deleted: GeoObjectId[] = []
  for (const object of previous) {
    if (!nextIds.has(object.id)) deleted.push(object.id)
  }
  return { changed, deleted }
}

/**
 * 构造几何服务：一个实例 = 一份内存文档 + 一条撤销历史 + `dataDir`。
 *
 * 保存/打开用**同步** fs：文档很小（对象层，不含网格），同步写让"写临时文件 →
 * rename"在同一轮事件循环里完成，不会与并发的另一个保存交错；同时让单测不必
 * 引入轮询等待。
 */
export function createGeoService(options: GeoApiOptions): GeoService {
  /**
   * 活动 store。块编辑模式下换成定义内部几何的临时 store；`realStore` 保存
   * 进入编辑前的真实文档与会话历史，保存/取消时原样换回。
   */
  let store = new GeoStore()
  let realStore: GeoStore | null = null
  let blockEdit: BlockEditView | null = null
  const documentPath = join(options.dataDir, GEO_DOCUMENT_FILENAME)
  /**
   * 文档修订号（P1 增量协议）：**单调递增**，每次成功写入 +1。
   *
   * 初始 0（空文档）；打开/导入/新建同样 +1——客户端只拿 revision 判断快照
   * 新鲜度，不要求它能反推“内容完全相同的旧版本”。undo/redo 也继续递增：
   * 回到旧内容仍是一个新快照，避免与已被客户端丢弃的 revision 撞号。
   */
  let revision = 0
  /**
   * 上一次成功写入后的对象数组（增量 diff 的“前态”）。
   *
   * 不缓存整份文档，只缓存对象数组；layers/currentLayerId/counters 很小，
   * 每次增量响应直接整份下发。缓存只在服务端内部使用，不随响应暴露。
   */
  let committedObjects: readonly GeoObjectDef[] = []
  /**
   * 上一次写入后的文档级小字段。增量响应只在它们**真的变化**时才下发：
   * 一个 1.73 GiB 来源的文档有 177 个图层，每次写都重发整份图层数组会让
   * 单次 delta 从 ~1 KB 膨胀到 20 KB。
   */
  const initialDocument = store.document
  let committedLayers: ArchDocument['layers'] = initialDocument.layers
  let committedCurrentLayerId: string = initialDocument.currentLayerId
  let committedCounters: ArchDocument['counters'] = initialDocument.counters

  /** 块编辑视图：`objectCount` 随编辑实时变化，不缓存成进入时的快照。 */
  function blockEditView(): BlockEditView | null {
    if (blockEdit === null) return null
    return { ...blockEdit, objectCount: store.document.objects.length }
  }

  /** 成功响应统一携带文档、历史与 revision：客户端据一份响应就能重画。 */
  function snapshot(): Record<string, unknown> {
    return {
      document: store.document,
      history: store.history,
      blockEdit: blockEditView(),
      revision,
    }
  }

  /**
   * 写响应快照：delta 模式**不深拷贝整份文档**（P2 写校验优化）。
   *
   * `snapshot()` 的 `document: store.document` 对 5.5 MB 文档要 13–16 ms；delta
   * 响应本来就会在 `finishWrite` 里删掉 document，只保留 changed/deleted，所以
   * 这里在 delta 模式下只拼历史/块编辑/revision。`finishWrite` 用
   * `store.documentRef` 读同一份内部文档做 diff，不依赖响应体里的克隆。
   *
   * `DELTA_SNAPSHOT` 是给 `finishWrite` 的内部标记（Symbol 会随对象展开一起
   * 复制、且不会被 JSON.stringify 序列化）：没有 document 的成功响应只有在
   * 这个标记下才允许推进 revision，避免把“读工具没有文档”误当成写成功。
   */
  function writeSnapshot(options?: GeoWriteOptions): Record<string, unknown> {
    if (options?.delta === true) {
      return {
        [DELTA_SNAPSHOT]: true,
        history: store.history,
        blockEdit: blockEditView(),
        revision,
      }
    }
    return snapshot()
  }

  /**
   * 写响应收尾：+1 revision、更新 diff 缓存；`delta` 时删掉整份 document，
   * 改成 `{changed, deleted}` + 文档级小字段。
   *
   * 只处理 `status=200 && ok=true && 带 document` 的成功写；校验失败/零写入
   * 的响应原样返回（不 +1，也不动缓存），这样“任何写入后 revision 与 history
   * 一致”在失败路径上不会被假成功污染。
   */
  function finishWrite(
    response: GeoApiResponse,
    options?: GeoWriteOptions,
  ): GeoApiResponse {
    if (response.status !== 200 || response.body['ok'] !== true) return response
    // delta 模式由 `writeSnapshot` 提前省掉了 document 深拷贝（见上）。
    const deltaSnapshot = readSnapshotMarker(response.body)
    const responseDocument = response.body['document']
    if (
      !deltaSnapshot &&
      (!isRecord(responseDocument) || !Array.isArray(responseDocument['objects']))
    ) {
      return response
    }
    // 用内部只读引用做 diff/小字段缓存：写成功后 `#document` 已是新版，未改对象
    // 保留旧引用，`deltaBetweenObjects` 因此可以按引用跳过（O(N) 而不是 O(N×字段)）。
    const next = store.documentRef
    revision += 1
    // 只有 delta 响应需要 diff；full 响应本来就把整份 document 交出去，
    // 不为了没人看的 changed 再扫一遍 6,700 个对象。
    const delta =
      options?.delta === true
        ? deltaBetweenObjects(committedObjects, next.objects)
        : { changed: [] as GeoDeltaChange[], deleted: [] as GeoObjectId[] }
    const layersChanged =
      options?.delta === true &&
      committedLayers !== next.layers &&
      !sameDeltaValue(committedLayers, next.layers)
    const currentLayerChanged =
      options?.delta === true && committedCurrentLayerId !== next.currentLayerId
    const countersChanged =
      options?.delta === true &&
      committedCounters !== next.counters &&
      !sameDeltaValue(committedCounters, next.counters)
    // 保存对象数组的引用（不是克隆）：下一次写的引用比较靠它。
    committedObjects = next.objects
    committedLayers = next.layers
    committedCurrentLayerId = next.currentLayerId
    committedCounters = next.counters
    const body: Record<string, unknown> = { ...response.body, revision }
    delete (body as Record<PropertyKey, unknown>)[DELTA_SNAPSHOT]
    if (options?.delta === true) {
      delete body['document']
      body['changed'] = delta.changed
      body['deleted'] = delta.deleted
      // 图层/当前层/计数器不是 GeoObject，只在变化时整份下发（都是图标量级）：
      // 图层数组/计数器的引用没变就说明内容没变，省掉逐字段比较。
      if (layersChanged) body['layers'] = next.layers
      if (currentLayerChanged) body['currentLayerId'] = next.currentLayerId
      if (countersChanged) body['counters'] = next.counters
    }
    return { status: response.status, body }
  }

  /** 块编辑进行中：除“保存/取消/编辑内部几何”外的文档级动作一律拒绝。 */
  function blockEditActive(): GeoApiResponse | undefined {
    if (blockEdit === null) return undefined
    return {
      status: 409,
      body: {
        ok: false,
        error: {
          code: 'geo-block-edit-active',
          message:
            `正在编辑块定义「${blockEdit.name}」（${blockEdit.definitionId}）；` +
            '请先保存或取消块编辑，再执行该操作。',
        },
      },
    }
  }

  /** 编辑会话的局部计数器：从定义内已有 id 的最大编号继续，避免新建对象撞 id。 */
  function editCountersFor(objects: readonly GeoObjectDef[], layerCount: number): GeoCounters {
    const counters: GeoCounters = {
      point: 0,
      curve: 0,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: layerCount,
    }
    for (const object of objects) {
      const match = /-(\d+)$/.exec(object.id)
      const number = match === null ? 0 : Number(match[1] ?? 0)
      if (!Number.isFinite(number)) continue
      const field = geoCounterFieldOf(object.kind)
      if (number > (counters[field] ?? 0)) counters[field] = number
    }
    return counters
  }

  /** 块编辑中不允许再创建块定义/实例（定义内嵌定义本来就不合法，实例没有定义可引）。 */
  function specCreatesBlock(spec: CreateSpec): boolean {
    return spec.kind === 'block-definition' || spec.kind === 'block-instance'
  }

  /**
   * 进入块编辑模式（`POST /api/geo/block/edit/open`）。
   *
   * 临时文档 = 真实文档的图层 + 定义内部几何提升为顶层对象；定义里的相关 id
   * 原样保留（它们只在定义内唯一），计数器从最大编号继续。嵌套实例明确拒绝：
   * 临时文档里没有它的目标定义，硬放进去只会得到一个悬空引用。
   */
  function beginBlockEdit(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id'])
    if (unknownKey !== undefined) {
      return badRequest(`打开块定义不接受字段 ${unknownKey}；只接受 id`, unknownKey)
    }
    const id = parseId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    try {
      const object = findGeoObject(store.document, id.value)
      if (object === undefined) {
        return {
          status: 404,
          body: {
            ok: false,
            error: {
              code: 'geo-not-found',
              message: `未找到块定义 ${id.value}；请先在左栏「块」页签选择定义。`,
            },
          },
        }
      }
      if (object.kind !== 'block-definition') {
        return {
          status: 404,
          body: {
            ok: false,
            error: {
              code: 'geo-not-found',
              message: `几何对象 ${id.value} 是 ${object.kind}，不是块定义；块编辑器只能打开 block-definition。`,
            },
          },
        }
      }
      const nested = object.objects.filter((inner) => inner.kind === 'block-instance')
      if (nested.length > 0) {
        const names = nested
          .map((inner) => (inner.kind === 'block-instance' ? inner.definitionId : ''))
          .filter((name) => name !== '')
        return {
          status: 422,
          body: {
            ok: false,
            error: {
              code: 'geo-block-edit-nested',
              message:
                `块定义「${object.name}」（${object.id}）含 ${nested.length} 个嵌套实例` +
                `${names.length === 0 ? '' : `（${names.join('、')}）`}；` +
                '块编辑器暂不支持嵌套定义（嵌套实例只读）。请先编辑内层定义，' +
                '或炸开嵌套实例后重建外层定义。',
            },
          },
        }
      }
      const base = store.document
      const objects = object.objects.map(cloneGeoObject)
      const editDocument = {
        ...cloneArchDocument(base),
        objects,
        counters: editCountersFor(objects, base.layers.length),
        currentLayerId: object.layerId,
      }
      const issues = validateArchDocument(editDocument)
      if (hasGeoErrors(issues)) {
        return {
          status: 422,
          body: {
            ok: false,
            error: {
              code: 'geo-block-edit-failed',
              message: `块定义「${object.name}」的内部几何无法作为独立文档编辑（校验失败），未进入块编辑模式。`,
              issues,
            },
          },
        }
      }
      realStore = store
      store = new GeoStore(editDocument)
      blockEdit = {
        definitionId: object.id,
        name: object.name,
        layerId: object.layerId,
        objectCount: objects.length,
      }
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /** 保存块编辑（`POST /api/geo/block/edit/save`）：写回定义 = 真实文档的一条 undo。 */
  function saveBlockEdit(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (blockEdit === null || realStore === null) {
      return {
        status: 409,
        body: {
          ok: false,
          error: {
            code: 'geo-block-edit-inactive',
            message: '当前不在块编辑模式；先打开一个块定义。',
          },
        },
      }
    }
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['name'])
    if (unknownKey !== undefined) {
      return badRequest(`保存块定义不接受字段 ${unknownKey}；只接受 name`, unknownKey)
    }
    const nameValue = body['name']
    if (nameValue !== undefined && (typeof nameValue !== 'string' || nameValue.trim() === '')) {
      return badRequest('name 必须是非空字符串', 'name')
    }
    const state = blockEdit
    const edited = store.document.objects.map(cloneGeoObject)
    try {
      realStore.editBlockDefinition(state.definitionId, {
        ...(nameValue === undefined ? {} : { name: nameValue.trim() }),
        objects: edited,
      })
    } catch (error) {
      // 校验失败留在编辑模式：用户刚画的几何不能因为一次非法改名被丢掉。
      // 失败响应也带 snapshot，客户端据此继续显示编辑中的文档（不换回真实文档）。
      const response = storeErrorResponse(error)
      return { status: response.status, body: { ...response.body, ...snapshot() } }
    }
    const saved = realStore
    store = saved
    realStore = null
    blockEdit = null
    return finishWrite(
      {
        status: 200,
        body: {
          ok: true,
          ...writeSnapshot(options),
          definitionId: state.definitionId,
          name: nameValue === undefined ? state.name : nameValue.trim(),
          objectCount: edited.length,
        },
      },
      options,
    )
  }

  /** 取消块编辑：丢弃临时 store，不产生 undo。 */
  function cancelBlockEdit(options?: GeoWriteOptions): GeoApiResponse {
    if (blockEdit === null || realStore === null) {
      return {
        status: 409,
        body: {
          ok: false,
          error: {
            code: 'geo-block-edit-inactive',
            message: '当前不在块编辑模式；没有可取消的块编辑。',
          },
        },
      }
    }
    const cancelled = blockEdit
    store = realStore
    realStore = null
    blockEdit = null
    return finishWrite(
      {
        status: 200,
        body: { ok: true, ...writeSnapshot(options), cancelledDefinitionId: cancelled.definitionId },
      },
      options,
    )
  }

  function state(): GeoApiResponse {
    return { status: 200, body: { ok: true, ...snapshot() } }
  }

  function documentRef(): ArchDocument {
    return store.documentRef
  }

  function createFromSpec(spec: CreateSpec): GeoObjectId {
    switch (spec.kind) {
      case 'point':
        return store.createPoint(spec.point, spec.style)
      case 'line':
      case 'arc':
      case 'ellipse':
      case 'polyline':
      case 'polycurve': {
        // R4：typed create 走 store 的批量输入（一条 undo；id/图层由 store 分配）。
        const ids = store.createObjects([spec])
        return ids[0] as GeoObjectId
      }
      case 'trimmed-curve':
        return store.createTrimmedCurve(spec.source, spec.start, spec.end, spec.style)
      case 'offset-curve':
        return store.createOffsetCurve(spec.source, spec.distance, spec.style)
      case 'nurbs-surface':
        return store.createNurbsSurface({
          degreeU: spec.degreeU,
          degreeV: spec.degreeV,
          poles: spec.poles,
          ...(spec.weights === undefined ? {} : { weights: spec.weights }),
          knotsU: spec.knotsU,
          multiplicitiesU: spec.multiplicitiesU,
          knotsV: spec.knotsV,
          multiplicitiesV: spec.multiplicitiesV,
          closedU: spec.closedU,
          closedV: spec.closedV,
          ...(spec.style === undefined ? {} : { style: spec.style }),
        })
      case 'nurbs-curve':
        // 初等曲线（线/折线/圆/弧/椭圆/样条）的 primitive 提示随对象一起落盘；
        // 几何真值仍是极点/权/节点，读端用 `curvePrimitive` 按几何重分类。
        return store.createNurbsCurve({
          degree: spec.degree,
          controlPoints: spec.controlPoints,
          ...(spec.weights === undefined ? {} : { weights: spec.weights }),
          knots: spec.knots,
          multiplicities: spec.multiplicities,
          periodic: spec.periodic,
          ...(spec.primitive === undefined ? {} : { primitive: spec.primitive }),
          ...(spec.style === undefined ? {} : { style: spec.style }),
        })
      case 'planar-surface':
        return store.createPlanarSurface(spec.boundaries, spec.style)
      case 'extrude-surface':
        return store.createExtrudeSurface(
          spec.profile,
          spec.vector,
          spec.style,
          spec.options,
        )
      case 'revolve-surface':
        return store.createRevolveSurface(
          spec.profile,
          spec.axisOrigin,
          spec.axisDirection,
          spec.angle,
          spec.style,
          spec.options,
        )
      case 'loft-surface':
        return store.createLoftSurface(spec.sections, spec.style, spec.options)
      case 'sweep-surface':
        return store.createSweepSurface(spec.profile, spec.rail, spec.style, spec.options)
      case 'patch-surface':
        return store.createPatchSurface(spec.boundaries, spec.style, spec.options)
      case 'trimmed-surface':
        return store.createTrimmedSurface(spec.source, spec.cutters, spec.keep, spec.style)
      case 'joined-surface':
        return store.createJoinedSurface(spec.sources, spec.style)
      case 'offset-surface':
        return store.createOffsetSurface(spec.source, spec.distance, spec.style, spec.options)
      case 'shell-surface':
        return store.createShellSurface(spec.source, spec.thickness, spec.style, spec.options)
      case 'polysurface':
        return store.createPolySurface({
          sources: spec.sources,
          brep: spec.brep,
          topology: spec.topology,
          mesh: spec.mesh,
          area: spec.area,
          bounds: spec.bounds,
          valid: spec.valid,
          ...(spec.editHistory === undefined ? {} : { editHistory: spec.editHistory }),
          ...(spec.style === undefined ? {} : { style: spec.style }),
        })
      case 'linear-dimension':
      case 'text':
      case 'leader':
      case 'level':
        return store.createAnnotation(spec)
      case 'block-definition':
        return store.createBlockDefinition(spec.name, spec.objects, spec.style)
      case 'block-instance': {
        const options: { rotation?: number; scale?: Vec3; style?: GeoStyle } = {}
        if (spec.rotation !== undefined) options.rotation = spec.rotation
        if (spec.scale !== undefined) options.scale = spec.scale
        if (spec.style !== undefined) options.style = spec.style
        return store.createBlockInstance(spec.definitionId, spec.insert, options)
      }
      case 'mesh':
        return store.createMesh(
          {
            positions: spec.positions,
            indices: spec.indices,
            ...(spec.normals === undefined ? {} : { normals: spec.normals }),
          },
          spec.style,
          spec.quad,
        )
    }
  }

  function create(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const parsed = parseCreateBody(body)
    if (!parsed.ok) return parseFailureResponse(parsed)
    const blocked = blockEditActive()
    if (blocked !== undefined && specCreatesBlock(parsed.value)) return blocked
    try {
      const id = createFromSpec(parsed.value)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options), id } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * DXF 导入的写入终点（P294）：整批曲线一次 `createObjects` = 一条 undo。
   *
   * 对象落在**当前图层**（DXF 图层名未映射，导入响应会把原始图层名作为 note
   * 带回）；空数组是幂等空操作，但调用方已在转换层挡掉"没有可导入曲线"。
   */
  function importDxf(
    objects: readonly GeoDxfCreateInput[],
    options?: GeoWriteOptions,
  ): GeoApiResponse {
    if (!Array.isArray(objects) || objects.length === 0) {
      return badRequest('DXF 导入没有可创建的曲线。', 'objects')
    }
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    try {
      const ids = store.createObjects(objects)
      return finishWrite({ status: 200, body: { ok: true, ids, ...writeSnapshot(options) } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 批量创建（P174）：响应体是 `{ok, ids, document, history}`——`ids` 与请求
   * `objects` 顺序一一对应，客户端据此选中第一段/全部交点。
   *
   * 与单条创建共用 `parseCreateBody`，不维护第二套字段白名单；写入走
   * `GeoStore.createObjects`，它内部只 push 一条历史。
   */
  function createBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const parsed = parseBatchBody(body)
    if (!parsed.ok) return parseFailureResponse(parsed)
    const blocked = blockEditActive()
    if (blocked !== undefined && parsed.value.some(specCreatesBlock)) return blocked
    try {
      const ids = store.createObjects(parsed.value)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options), ids } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 单条 patch → store 的并集补丁（单条与批量更新共用）。
   *
   * 为什么不让两条路由各自写一遍字段映射：批量更新的语义是“先全部校验、再一次
   * 写入”，如果字段合并规则与单条不同，同一个 patch 在两条路由上会得到不同的
   * 文档。这里只做字段转写（含网格 base64 的合并/解码），几何合法性仍归 store
   * 的全量校验。
   */
  function buildStorePatch(
    object: GeoObjectDef,
    patch: UpdatePatch,
  ):
    | { readonly ok: true; readonly patch: GeoObjectUpdatePatch }
    | { readonly ok: false; readonly response: GeoApiResponse } {
    const target: GeoObjectUpdatePatch = {}
    switch (object.kind) {
      case 'point':
        if (patch.point !== undefined) target.point = patch.point
        break
      case 'line':
      case 'arc':
      case 'ellipse':
      case 'polyline':
      case 'polycurve':
        // R4：整条 shape 替换（同类型参数编辑与显式降级共用）。
        if (patch.shape !== undefined) target.shape = patch.shape
        break
      case 'trimmed-curve':
        if (patch.trimStart !== undefined) target.trimStart = patch.trimStart
        if (patch.trimEnd !== undefined) target.trimEnd = patch.trimEnd
        break
      case 'offset-curve':
        if (patch.offsetDistance !== undefined) target.offsetDistance = patch.offsetDistance
        break
      case 'nurbs-curve':
        if (patch.degree !== undefined) target.degree = patch.degree
        if (patch.controlPoints !== undefined) target.controlPoints = patch.controlPoints
        if (patch.weights !== undefined) target.weights = patch.weights
        if (patch.knots !== undefined) target.knots = patch.knots
        if (patch.multiplicities !== undefined) target.multiplicities = patch.multiplicities
        if (patch.periodic !== undefined) target.periodic = patch.periodic
        break
      case 'nurbs-surface':
        if (patch.degreeU !== undefined) target.degreeU = patch.degreeU
        if (patch.degreeV !== undefined) target.degreeV = patch.degreeV
        if (patch.poles !== undefined) target.poles = patch.poles
        if (patch.weights !== undefined) target.weights = patch.weights
        if (patch.knotsU !== undefined) target.knotsU = patch.knotsU
        if (patch.multiplicitiesU !== undefined) {
          target.multiplicitiesU = patch.multiplicitiesU
        }
        if (patch.knotsV !== undefined) target.knotsV = patch.knotsV
        if (patch.multiplicitiesV !== undefined) {
          target.multiplicitiesV = patch.multiplicitiesV
        }
        if (patch.closedU !== undefined) target.closedU = patch.closedU
        if (patch.closedV !== undefined) target.closedV = patch.closedV
        break
      case 'planar-surface':
        if (patch.boundaries !== undefined) target.boundaries = patch.boundaries
        if (patch.origin !== undefined) target.origin = patch.origin
        if (patch.u !== undefined) target.u = patch.u
        if (patch.v !== undefined) target.v = patch.v
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'extrude-surface':
        if (patch.profile !== undefined) target.profile = patch.profile
        if (patch.vector !== undefined) target.vector = patch.vector
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'revolve-surface':
        if (patch.profile !== undefined) target.profile = patch.profile
        if (patch.axisOrigin !== undefined) target.axisOrigin = patch.axisOrigin
        if (patch.axisDirection !== undefined) target.axisDirection = patch.axisDirection
        if (patch.angle !== undefined) target.angle = patch.angle
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'loft-surface':
        if (patch.sections !== undefined) target.sections = patch.sections
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'sweep-surface':
        if (patch.profile !== undefined) target.profile = patch.profile
        // path 是 rail 的旧字段名；两个都给时只取 rail（HTTP 层已拒绝同时给）。
        if (patch.rail !== undefined) target.rail = patch.rail
        else if (patch.path !== undefined) target.rail = patch.path
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'patch-surface':
        if (patch.boundaries !== undefined) target.boundaries = patch.boundaries
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'trimmed-surface':
        if (patch.cutters !== undefined) target.cutters = patch.cutters
        if (patch.keep !== undefined) target.keep = patch.keep
        break
      case 'joined-surface':
        if (patch.sources !== undefined) target.sources = patch.sources
        break
      case 'offset-surface':
        if (patch.distance !== undefined) target.distance = patch.distance
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'shell-surface':
        if (patch.thickness !== undefined) target.thickness = patch.thickness
        if (patch.options !== undefined) target.options = patch.options
        break
      case 'polysurface':
        // P261：逐面颜色走 store 的同一份完整替换语义；几何仍只能重新 capture。
        if (patch.faceColors !== undefined) target.faceColors = patch.faceColors
        break
      case 'linear-dimension':
        if (patch.start !== undefined) target.start = patch.start
        if (patch.end !== undefined) target.end = patch.end
        if (patch.offset !== undefined) target.offset = patch.offset
        if (patch.textOverride !== undefined) target.textOverride = patch.textOverride
        if (patch.precision !== undefined) target.precision = patch.precision
        break
      case 'text':
        if (patch.position !== undefined) target.position = patch.position
        if (patch.text !== undefined) target.text = patch.text
        if (patch.height !== undefined) target.height = patch.height
        if (patch.rotation !== undefined) target.rotation = patch.rotation
        break
      case 'leader':
        if (patch.points !== undefined) target.points = patch.points
        if (patch.text !== undefined) target.text = patch.text
        if (patch.height !== undefined) target.height = patch.height
        break
      case 'level':
        if (patch.levelPoint !== undefined) target.levelPoint = patch.levelPoint
        if (patch.textOverride !== undefined) target.textOverride = patch.textOverride
        if (patch.precision !== undefined) target.precision = patch.precision
        break
      case 'block-definition':
        if (patch.name !== undefined) target.name = patch.name
        if (patch.objects !== undefined) target.objects = patch.objects
        break
      case 'block-instance':
        if (patch.definitionId !== undefined) target.definitionId = patch.definitionId
        if (patch.insert !== undefined) target.insert = patch.insert
        if (patch.rotation !== undefined) target.rotation = patch.rotation
        if (patch.scale !== undefined) target.scale = patch.scale
        break
      case 'mesh': {
        /*
         * 补丁可能只给一部分 base64：positions/indices 先与现有文档合并成完整
         * 两份再解码，交给 store 重编码；这样“只换 indices”也基于原 positions。
         * normals 只解码补丁显式给出的那份（合并语义交给 store）。
         */
        const geometryChanged =
          patch.positionsBase64 !== undefined ||
          patch.indicesBase64 !== undefined ||
          patch.normalsBase64 !== undefined
        if (geometryChanged) {
          const positionsBase64 = patch.positionsBase64 ?? object.positionsBase64
          const indicesBase64 = patch.indicesBase64 ?? object.indicesBase64
          const decoded =
            patch.normalsBase64 === undefined
              ? decodeMeshBase64(positionsBase64, indicesBase64)
              : decodeMeshBase64(positionsBase64, indicesBase64, patch.normalsBase64)
          if (decoded === undefined) {
            return {
              ok: false,
              response: badRequest(
                '网格 base64 无法解码，或解码后字节长度不是 4 的倍数',
                'patch.positionsBase64',
              ),
            }
          }
          target.positions = decoded.positions
          target.indices = decoded.indices
          if (decoded.normals !== undefined) target.normals = decoded.normals
        }
        if (patch.quad !== undefined) target.quad = patch.quad
        break
      }
    }
    // R5：对象级元数据对所有 kind 通用，不参与上面的逐 kind 分派。
    if (patch.userStrings !== undefined) target.userStrings = patch.userStrings
    if (patch.userData !== undefined) target.userData = patch.userData
    if (patch.style !== undefined) target.style = patch.style
    return { ok: true, patch: target }
  }

  /** 字段路径前缀：单条更新不带前缀（保持 `patch.colour` 的历史口径），批量带 `patches[i]`。 */
  function fieldPath(label: string, field: string): string {
    return label === '' ? field : `${label}.${field}`
  }

  /**
   * 校验一条更新载荷 `{id, patch}` 并解析成 store 补丁。
   *
   * 单条 `update` 与批量 `updateBatch` 共用：两条路由必须对同一个 patch 给出
   * 同一份字段白名单/类型判定，否则“先校验再写”的批量语义会被绕过。
   */
  function parseUpdateTarget(
    entry: unknown,
    label: string,
  ):
    | { readonly ok: true; readonly object: GeoObjectDef; readonly patch: GeoObjectUpdatePatch }
    | { readonly ok: false; readonly response: GeoApiResponse } {
    if (!isRecord(entry)) {
      return {
        ok: false,
        response: badRequest(
          `${label === '' ? '请求体' : label}必须是对象 {id, patch}`,
          label === '' ? 'body' : label,
        ),
      }
    }
    const unknownKey = firstUnknownKey(entry, ['id', 'patch'])
    if (unknownKey !== undefined) {
      return {
        ok: false,
        response: badRequest(
          `更新请求不接受字段 ${unknownKey}；只接受 id, patch`,
          fieldPath(label, unknownKey),
        ),
      }
    }
    const id = parseId(entry['id'], fieldPath(label, 'id'))
    if (!id.ok) return { ok: false, response: badRequest(id.message, id.field) }
    const patchValue = entry['patch']
    if (!isRecord(patchValue)) {
      return {
        ok: false,
        response: badRequest('patch 必须是对象', fieldPath(label, 'patch')),
      }
    }
    // 明确拒绝而不是忽略：客户端若试图改 id/kind，说明它按错误的契约在写入。
    if (patchValue['id'] !== undefined || patchValue['kind'] !== undefined) {
      return {
        ok: false,
        response: badRequest('patch 不允许修改 id 或 kind', fieldPath(label, 'patch')),
      }
    }
    // 图层归属是独立写操作（一条 undo），不能混进对象 patch。
    if (patchValue['layerId'] !== undefined) {
      return {
        ok: false,
        response: badRequest(
          'patch 不接受 layerId；改图层归属请用 POST /api/geo/layers/assign',
          fieldPath(label, 'patch.layerId'),
        ),
      }
    }

    // 只读查找用内部引用：`store.document` 对 5.5 MB 文档要深拷贝一次，
    // 单点 update 的请求解析不应把它算进写入延迟（P2 写校验优化）。
    const object = findGeoObject(store.documentRef, id.value)
    if (object === undefined) {
      return {
        ok: false,
        response: storeErrorResponse(
          new GeoStoreError('geo-not-found', `未找到几何对象 ${id.value}`),
        ),
      }
    }
    const unknownPatchKey = firstUnknownKey(patchValue, patchFieldsOf(object.kind))
    if (unknownPatchKey !== undefined) {
      return {
        ok: false,
        response: badRequest(
          `${object.kind} 的 patch 不接受字段 ${unknownPatchKey}；只接受 ${patchFieldsOf(object.kind).join(', ')}`,
          fieldPath(label, `patch.${unknownPatchKey}`),
        ),
      }
    }
    const parsed = parseUpdatePatchFields(object.kind, patchValue)
    if (!parsed.ok) {
      return {
        ok: false,
        response: badRequest(parsed.message, fieldPath(label, parsed.field ?? 'patch')),
      }
    }
    const built = buildStorePatch(object, parsed.value)
    if (!built.ok) return { ok: false, response: built.response }
    return { ok: true, object, patch: built.patch }
  }

  function update(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const parsed = parseUpdateTarget(body, '')
    if (!parsed.ok) return parsed.response
    try {
      // 单条更新也走 `updateObjects`：字段合并只有一份实现；撤销标签按 kind
      // 精确到“更新点/更新圆”，与历史版本一致。
      store.updateObjects(
        [{ id: parsed.object.id, patch: parsed.patch }],
        UPDATE_LABELS[parsed.object.kind],
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  /**
   * 多重曲面重建（P266）：把内核重新捕获的快照整体写回同一个对象。
   *
   * 顺序与 `update` 一致：先做形状 400（缺字段/坏 base64/坏拓扑），再由 store
   * 写闸门做文档全量校验（422），失败**零写入**（几何/撤销栈都不变）。
   * 与 `update` 的差别只有一个：这里允许写几何字段，且必须给全。
   */
  function recapturePolySurface(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    const unknownKey = firstUnknownKey(body, [
      'id',
      'brep',
      'topology',
      'mesh',
      'area',
      'bounds',
      'valid',
    ])
    if (unknownKey !== undefined) {
      return badRequest(
        `重建多重曲面不接受字段 ${unknownKey}；只接受 id/brep/topology/mesh/area/bounds/valid`,
        unknownKey,
      )
    }
    const parsedId = parseId(body['id'], 'id')
    if (!parsedId.ok) return badRequest(parsedId.message, parsedId.field)
    const object = findGeoObject(store.document, parsedId.value)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${parsedId.value}`),
      )
    }
    if (object.kind !== 'polysurface') {
      return badRequest(
        `对象 ${object.id} 是 ${object.kind}，不是多重曲面；重建只接受 polysurface`,
        'id',
      )
    }
    const brep = parsePolySurfaceBrep(body['brep'])
    if (!brep.ok) return parseFailureResponse(brep)
    const topology = parsePolySurfaceTopology(body['topology'], 'topology')
    if (!topology.ok) return badRequest(topology.message, topology.field)
    const meshRecord = body['mesh']
    if (!isRecord(meshRecord)) {
      return badRequest('mesh 必须是包含 positionsBase64/indicesBase64 的对象', 'mesh')
    }
    const mesh = parseMeshGeometry(meshRecord)
    if (!mesh.ok) return badRequest(mesh.message, mesh.field)
    const area = body['area']
    if (typeof area !== 'number' || !Number.isFinite(area) || area < 0) {
      return badRequest('area 必须是大于等于 0 的有限数（m²）', 'area')
    }
    const boundsValue = body['bounds']
    if (!isRecord(boundsValue)) {
      return badRequest('bounds 必须是 {min, max} 包围盒对象', 'bounds')
    }
    const min = parseVec3(boundsValue['min'], 'bounds.min')
    if (!min.ok) return badRequest(min.message, min.field)
    const max = parseVec3(boundsValue['max'], 'bounds.max')
    if (!max.ok) return badRequest(max.message, max.field)
    if (body['valid'] !== undefined && typeof body['valid'] !== 'boolean') {
      return badRequest('valid 必须是布尔值（缺省按 false 处理）', 'valid')
    }
    try {
      store.recapturePolySurface(parsedId.value, {
        brep: brep.value,
        topology: topology.value,
        mesh: mesh.value,
        area,
        bounds: { min: min.value, max: max.value },
        valid: body['valid'] === true,
      })
    } catch (error) {
      return storeErrorResponse(error)
    }
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  /**
   * `POST /api/geo/groups`：`{actions:[…], clearLegacyObjectIds?:[…]}`。
   *
   * 组 CRUD 一次动作数组 = 一条 undo；`clearLegacyObjectIds` 让“迁移旧
   * `style.group`”与组创建在同一提交里完成，用户一次撤销即可整体回退。
   * 响应永远是 full document（组不是对象，增量 changed/deleted 表达不了它）。
   */
  function groupBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknown = firstUnknownKey(body, ['actions', 'clearLegacyObjectIds'])
    if (unknown !== undefined) {
      return badRequest(`组写不接受字段 ${unknown}；只接受 actions / clearLegacyObjectIds`, unknown)
    }
    const actions = parseLibraryActions(body['actions'], 'actions', 'group')
    if (!actions.ok) return parseFailureResponse(actions)
    const legacy = parseClearLegacyObjectIds(body['clearLegacyObjectIds'], 'clearLegacyObjectIds')
    if (!legacy.ok) return parseFailureResponse(legacy)
    if (actions.value.length === 0 && legacy.value.length === 0) {
      return badRequest('actions 不能是空数组（没有组操作可执行）', 'actions')
    }
    try {
      const result = store.applyGroupActions(actions.value, {
        clearLegacyObjectIds: legacy.value,
      })
      return finishWrite(
        {
          status: 200,
          body: { ok: true, ...writeSnapshot(options), ...result },
        },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /** `POST /api/geo/selection-sets`：`{actions:[…]}`，一次动作数组 = 一条 undo。 */
  function selectionSetBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknown = firstUnknownKey(body, ['actions'])
    if (unknown !== undefined) {
      return badRequest(`选择集写不接受字段 ${unknown}；只接受 actions`, unknown)
    }
    const actions = parseLibraryActions(body['actions'], 'actions', 'selection-set')
    if (!actions.ok) return parseFailureResponse(actions)
    if (actions.value.length === 0) {
      return badRequest('actions 不能是空数组（没有选择集操作可执行）', 'actions')
    }
    try {
      const result = store.applySelectionSetActions(actions.value)
      return finishWrite(
        {
          status: 200,
          body: { ok: true, ...writeSnapshot(options), ...result },
        },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 批量更新（M7）：`{patches:[{id, patch}]}` → 一条 undo。
   *
   * 先整批校验（形状 400 / 对象不存在 404 / 字段不属于该 kind 400），再交给
   * `GeoStore.updateObjects` 一次性写入；store 再做一次全量校验（几何退化、
   * 引用缺失 → 422）。任一条失败都**零写入**，不会出现“前几条移了、后几条没移”
   * 的半批状态——这是“一次变换 = 一条 undo”的写闸门保证。
   */
  function updateBatch(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['patches'])
    if (unknownKey !== undefined) {
      return badRequest(`批量更新不接受字段 ${unknownKey}；只接受 patches`, unknownKey)
    }
    const patches = body['patches']
    if (!Array.isArray(patches)) {
      return badRequest('patches 必须是 [{id, patch}] 数组', 'patches')
    }
    if (patches.length === 0) {
      // 空批不产生“什么都没改”的撤销条目；显式 400 让客户端别把空请求当成功。
      return badRequest('patches 不能是空数组（没有对象可更新）', 'patches')
    }
    const updates: GeoObjectUpdate[] = []
    const seen = new Set<string>()
    for (let index = 0; index < patches.length; index += 1) {
      const label = `patches[${index}]`
      const parsed = parseUpdateTarget(patches[index], label)
      if (!parsed.ok) return parsed.response
      if (seen.has(parsed.object.id)) {
        return badRequest(
          `patches 里对象 ${parsed.object.id} 出现了多次；同一对象请合并成一条补丁`,
          `${label}.id`,
        )
      }
      seen.add(parsed.object.id)
      updates.push({ id: parsed.object.id, patch: parsed.patch })
    }
    try {
      const ids = store.updateObjects(updates)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options), ids } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 文档级元数据（`POST /api/geo/document`）：`{userStrings?, userData?}`。
   *
   * 形状错误 400（未知字段/空补丁/值类型/base64 形状），值上限等语义错误
   * 交给 store 的 `#commit`（422 `geo-invalid-document` + issues）；一次调用
   * 只产生一条 undo，失败零写入。
   */
  function updateDocument(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    const unknownKey = firstUnknownKey(body, ['userStrings', 'userData'])
    if (unknownKey !== undefined) {
      return badRequest(
        `文档元数据补丁不接受字段 ${unknownKey}；只接受 userStrings, userData`,
        unknownKey,
      )
    }
    const hasStrings = body['userStrings'] !== undefined
    const hasData = body['userData'] !== undefined
    if (!hasStrings && !hasData) {
      return badRequest(
        '文档元数据补丁至少要给 userStrings 或 userData（空补丁不会产生改动）',
        'body',
      )
    }
    const patch: GeoDocumentMetadataPatch = {}
    if (hasStrings) {
      const userStrings = parsePatchUserStrings(body['userStrings'], 'userStrings')
      if (!userStrings.ok) return badRequest(userStrings.message, userStrings.field)
      if (userStrings.value !== undefined) patch.userStrings = userStrings.value
    }
    if (hasData) {
      const userData = parsePatchUserData(body['userData'], 'userData')
      if (!userData.ok) return badRequest(userData.message, userData.field)
      if (userData.value !== undefined) patch.userData = userData.value
    }
    try {
      store.updateDocumentMetadata(patch)
    } catch (error) {
      return storeErrorResponse(error)
    }
    // 文档级元数据不是 GeoObject，当前增量协议（changed/deleted）表达不了它；
    // 这里**固定回整份 document**，避免客户端按 delta 落地时把 userStrings/
    // userData 留成旧值。一次写只有几 MB，且元数据写本来就不频繁。
    return finishWrite({ status: 200, body: { ok: true, ...snapshot() } })
  }

  /**
   * 曲面文档对象 → 内核 spec / 重建链。
   *
   * 只做映射，不调内核、不创建曲面：UI 先拿这份 spec 再 `POST /api/geo/surface`，
   * 两条路由的输入形状完全一致。未知对象 404；存在但不是曲面 400（请求参数
   * objectId 指错了类型，客户端改一个 id 就能修）。
   *
   * 基础六种曲面返回 `{spec, sourceIds, options?}`（曲线坐标在解析时现算，
   * 改曲线后同一请求立即得到新 spec）；`trimmed-surface` / `joined-surface`
   * 没有单一 spec，返回 `{steps, sourceIds}` 供客户端按链重放（当前内核只支持
   * 按平面修剪/缝合 B-rep，按曲线修剪尚未接线，客户端必须如实提示）。
   */
  function surfaceSpec(objectId: string | null): GeoApiResponse {
    if (objectId === null || objectId === '') {
      return badRequest('缺少 objectId 查询参数（形如 sf-1）', 'objectId')
    }
    const document = store.document
    const object = findGeoObject(document, objectId)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${objectId}`),
      )
    }
    if (!isSurfaceKind(object.kind)) {
      return badRequest(
        `几何对象 ${objectId} 是 ${object.kind}，不是曲面；surface-spec 只解析曲面对象`,
        'objectId',
      )
    }
    const chain = resolveSurfaceChain(document, objectId)
    if (!chain.ok) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-invalid-document',
            message: `曲面 ${objectId} 无法解析为内核 spec：${chain.reason}`,
          },
        },
      }
    }
    const base = chain.steps[0]
    if (chain.steps.length === 1 && base !== undefined && base.type === 'surface') {
      return {
        status: 200,
        body: {
          ok: true,
          objectId,
          spec: base.spec,
          sourceIds: chain.sourceIds,
          ...(chain.options === undefined ? {} : { options: chain.options }),
        },
      }
    }
    return {
      status: 200,
      body: { ok: true, objectId, steps: chain.steps, sourceIds: chain.sourceIds },
    }
  }

  /**
   * 曲线链 spec（P173）：只读解析来源链，不调内核、不产对象。
   *
   * 成功体是 `{ok, objectId, steps}`：`steps[0]` 一定是 base 的 nurbs spec
   * （曲线统一后 base 只有 `{kind:'nurbs', degree, poles, weights?, knots,
   * multiplicities, periodic}`），后面按从内到外的顺序是 trim/offset；UI 依次调
   * `createGeoNurbsCurve` → `trimGeoCurve` / `offsetGeoCurve` 即可得到内核曲线。
   * 缺参 400、未知对象 404；链不可解（非曲线/坏引用）400，message 直接透出中文
   * 原因，客户端能提示改法。
   */
  function curveSpec(objectId: string | null): GeoApiResponse {
    if (objectId === null || objectId === '') {
      return badRequest('缺少 objectId 查询参数（形如 cv-3）', 'objectId')
    }
    const document = store.document
    const object = findGeoObject(document, objectId)
    if (object === undefined) {
      return storeErrorResponse(
        new GeoStoreError('geo-not-found', `未找到几何对象 ${objectId}`),
      )
    }
    const resolved = resolveCurveChain(document, objectId)
    if (!resolved.ok) {
      return badRequest(`几何对象 ${objectId} 不能生成 curve spec：${resolved.reason}`, 'objectId')
    }
    return { status: 200, body: { ok: true, objectId, steps: resolved.steps } }
  }

  function remove(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'force'])
    if (unknownKey !== undefined) {
      return badRequest(`删除请求不接受字段 ${unknownKey}；只接受 id, force`, unknownKey)
    }
    const id = parseId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const forceValue = body['force']
    if (forceValue !== undefined && typeof forceValue !== 'boolean') {
      return badRequest('force 必须是布尔值', 'force')
    }
    try {
      const result = store.deleteObject(id.value, forceValue === true ? { force: true } : {})
      return finishWrite(
        {
          status: 200,
          body: { ok: true, ...writeSnapshot(options), deleted: result.deleted },
        },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  // ─────────────────────────── 脚本事务（M8/P185） ───────────────────────────

  /**
   * 解析 `actions` 数组（`POST /api/geo/script` 与 AI 的 `cad.run_script` 共用）。
   *
   * 字段形状在这里判 400；几何/引用合法性仍交给 store 的全量校验（422）。update
   * 的目标对象按**当前文档**解析——脚本里新建的对象要等事务提交后才有 id，
   * 因此同一脚本不能 update 本次 create 的对象（先建后改请分两次脚本）。
   */
  function parseScriptActions(value: unknown, field: string): ScriptParseResult {
    if (!Array.isArray(value)) {
      return { ok: false, response: badRequest(`${field} 必须是动作数组`, field) }
    }
    const items: readonly unknown[] = value
    const actions: ScriptAction[] = []
    for (let index = 0; index < items.length; index += 1) {
      const label = `${field}[${index}]`
      const raw = items[index]
      if (!isRecord(raw)) {
        return { ok: false, response: badRequest(`${label} 必须是对象 {op,...}`, label) }
      }
      const op = raw['op']
      if (op !== 'create' && op !== 'update' && op !== 'delete') {
        return {
          ok: false,
          response: badRequest(`${label}.op 必须是 create/update/delete`, `${label}.op`),
        }
      }
      if (op === 'create') {
        const unknownKey = firstUnknownKey(raw, ['op', 'objects'])
        if (unknownKey !== undefined) {
          return {
            ok: false,
            response: badRequest(
              `create 动作不接受字段 ${unknownKey}；只接受 op, objects`,
              `${label}.${unknownKey}`,
            ),
          }
        }
        const objectsValue = raw['objects']
        if (!Array.isArray(objectsValue)) {
          return {
            ok: false,
            response: badRequest(`${label}.objects 必须是对象规格数组`, `${label}.objects`),
          }
        }
        if (objectsValue.length === 0) {
          return {
            ok: false,
            response: badRequest(`${label}.objects 不能是空数组`, `${label}.objects`),
          }
        }
        const objects: CreateSpec[] = []
        for (let objectIndex = 0; objectIndex < objectsValue.length; objectIndex += 1) {
          const parsed = parseCreateBody(objectsValue[objectIndex])
          if (!parsed.ok) {
            const objectField = `${label}.objects[${objectIndex}]`
            const nested =
              parsed.field === undefined ? objectField : `${objectField}.${parsed.field}`
            return {
              ok: false,
              response: parseFailureResponse({ ...parsed, field: nested }),
            }
          }
          objects.push(parsed.value)
        }
        actions.push({ op: 'create', objects })
        continue
      }
      if (op === 'update') {
        const unknownKey = firstUnknownKey(raw, ['op', 'patches'])
        if (unknownKey !== undefined) {
          return {
            ok: false,
            response: badRequest(
              `update 动作不接受字段 ${unknownKey}；只接受 op, patches`,
              `${label}.${unknownKey}`,
            ),
          }
        }
        const patchesValue = raw['patches']
        if (!Array.isArray(patchesValue)) {
          return {
            ok: false,
            response: badRequest(`${label}.patches 必须是 [{id, patch}] 数组`, `${label}.patches`),
          }
        }
        if (patchesValue.length === 0) {
          return {
            ok: false,
            response: badRequest(`${label}.patches 不能是空数组`, `${label}.patches`),
          }
        }
        const patches: GeoObjectUpdate[] = []
        for (let patchIndex = 0; patchIndex < patchesValue.length; patchIndex += 1) {
          const parsed = parseUpdateTarget(
            patchesValue[patchIndex],
            `${label}.patches[${patchIndex}]`,
          )
          if (!parsed.ok) return { ok: false, response: parsed.response }
          patches.push({ id: parsed.object.id, patch: parsed.patch })
        }
        actions.push({ op: 'update', patches })
        continue
      }
      const unknownKey = firstUnknownKey(raw, ['op', 'ids'])
      if (unknownKey !== undefined) {
        return {
          ok: false,
          response: badRequest(
            `delete 动作不接受字段 ${unknownKey}；只接受 op, ids`,
            `${label}.${unknownKey}`,
          ),
        }
      }
      const ids = parseObjectIdArray(raw['ids'], `${label}.ids`)
      if (!ids.ok) return { ok: false, response: badRequest(ids.message, ids.field) }
      if (ids.value.length === 0) {
        return {
          ok: false,
          response: badRequest(`${label}.ids 不能是空数组`, `${label}.ids`),
        }
      }
      actions.push({ op: 'delete', ids: ids.value })
    }
    return { ok: true, actions }
  }

  /** 执行脚本动作并拼响应；脚本路由与 AI `cad.run_script` 共用这一份提交逻辑。 */
  function runScriptActions(
    actions: readonly ScriptAction[],
    tool?: string,
  ): GeoApiResponse {
    try {
      const result = store.runTransaction(actions)
      const body: Record<string, unknown> = {
        ok: true,
        ...snapshot(),
        ids: result.ids,
        results: result.results,
      }
      if (tool !== undefined) body['tool'] = tool
      return { status: 200, body }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function script(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['actions'])
    if (unknownKey !== undefined) {
      return badRequest(`脚本请求不接受字段 ${unknownKey}；只接受 actions`, unknownKey)
    }
    const parsed = parseScriptActions(body['actions'], 'actions')
    if (!parsed.ok) return parsed.response
    const blocked = blockEditActive()
    if (
      blocked !== undefined &&
      parsed.actions.some(
        (action) => action.op === 'create' && action.objects.some(specCreatesBlock),
      )
    ) {
      return blocked
    }
    return finishWrite(runScriptActions(parsed.actions), options)
  }

  // ─────────────────────────── AI 工具（M8/P185） ───────────────────────────

  function aiTools(): GeoApiResponse {
    return { status: 200, body: { ok: true, tools: GEO_AI_TOOLS } }
  }

  function aiGetState(): GeoApiResponse {
    const document = store.document
    const byKind: Record<string, number> = {}
    for (const object of document.objects) {
      byKind[object.kind] = (byKind[object.kind] ?? 0) + 1
    }
    return {
      status: 200,
      body: {
        ok: true,
        tool: 'cad.get_state',
        summary: {
          objectCount: document.objects.length,
          byKind,
          counters: document.counters,
          layerCount: document.layers.length,
          currentLayerId: document.currentLayerId,
        },
        layers: document.layers.map((layer) => ({
          id: layer.id,
          name: layer.name,
          visible: layer.visible,
          locked: layer.locked,
        })),
        history: store.history,
      },
    }
  }

  function aiListObjects(args: Record<string, unknown>): GeoApiResponse {
    const kindValue = args['kind']
    let filter: GeoObjectKind | undefined
    if (kindValue !== undefined) {
      if (!isGeoObjectKind(kindValue)) {
        return badRequest(
          `args.kind 必须是已知对象类型（${GEO_OBJECT_KINDS.join(', ')}）`,
          'args.kind',
        )
      }
      filter = kindValue
    }
    const objects = store.document.objects
      .filter((object) => filter === undefined || object.kind === filter)
      .map(aiObjectSummary)
    return {
      status: 200,
      body: { ok: true, tool: 'cad.list_objects', objects, count: objects.length },
    }
  }

  /**
   * AI 创建工具的统一提交：所有对象在**一次** `store.createObjects` 里写入，
   * 因此只产生一条 undo；`layerId` 也在这同一次提交里生效。
   */
  function aiCreate(
    tool: string,
    specs: readonly CreateSpec[],
    layerId: GeoLayerId | undefined,
  ): GeoApiResponse {
    try {
      const ids = store.createObjects(
        specs,
        layerId === undefined ? undefined : { layerId },
      )
      return {
        status: 200,
        body: { ok: true, tool, ids, document: store.document, history: store.history },
      }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  /**
   * 创建工具里对“已有点 id”的引用检查：缺对象/不是点 → 422。
   * 几何退化（重复点、零长向量）仍由 store 的全量校验给 422。
   */
  function requirePointRefs(
    ids: readonly GeoObjectId[],
    field: string,
  ): GeoApiResponse | undefined {
    const document = store.document
    for (const id of ids) {
      const object = findGeoObject(document, id)
      if (object === undefined) {
        return aiSemanticError(`${field} 引用的对象 ${id} 不存在；请先创建它。`, field)
      }
      if (object.kind !== 'point') {
        return aiSemanticError(`${field} 引用的 ${id} 是 ${object.kind}，不是点对象。`, field)
      }
    }
    return undefined
  }

  /**
   * 已校验的点入参 → 坐标：坐标原样返回，点 id 解析成该点坐标（找不到 → undefined）。
   *
   * 初等曲线提示只接受坐标（几何参数，不是引用），所以 AI 工具若收到点 id，
   * 必须先在这里换成坐标再构造 NURBS。
   */
  function pointCoordinates(input: GeoPointInput): Vec3 | undefined {
    if (typeof input !== 'string') return input
    return resolvePoint(store.document, input)
  }

  /** 按文档当前计数器试算新建 id（供“先建点、再让曲线引用新点”的创建工具用）。 */
  function aiIdPlanner(): { reserve: (kind: GeoObjectKind) => GeoObjectId } {
    let counters = store.document.counters
    return {
      reserve(kind) {
        const id = nextGeoObjectId(kind, counters)
        counters = withCounterBumped(counters, kind)
        return id
      },
    }
  }

  function aiCreatePoint(args: Record<string, unknown>): GeoApiResponse {
    const point = parseVec3(args['point'], 'args.point')
    if (!point.ok) return badRequest(point.message, point.field)
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    return aiCreate('cad.create_point', [{ kind: 'point', point: point.value }], layerId.value)
  }

  function aiCreateLine(args: Record<string, unknown>): GeoApiResponse {
    const start = args['start']
    const end = args['end']
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)

    // 旧参数（两个点 id）与新参数（两个坐标）都接受；混合形式仍拒绝，避免
    // “一半引用、一半坐标”的隐式解释。点 id 在这里解析成坐标：曲线提示只接受
    // 坐标（几何参数，不是引用），缺对象 → 422 geo-invalid-reference。
    const startIsId = typeof start === 'string'
    const endIsId = typeof end === 'string'
    if (startIsId !== endIsId) {
      return badRequest(
        'start/end 必须同时是坐标 [x,y,z]，或同时是已有点 id',
        'args.start',
      )
    }
    // 旧参数是点 id 时先做“存在且是 point”的 422 检查，保持 AI 工具的
    // geo-invalid-reference 错误码；新坐标形式不引用任何对象。
    if (startIsId && endIsId) {
      const referenceError = requirePointRefs(
        [String(start), String(end)],
        'args.start',
      )
      if (referenceError !== undefined) return referenceError
    }
    const startPoint = parsePointInput(start, 'args.start')
    if (!startPoint.ok) return badRequest(startPoint.message, startPoint.field)
    const endPoint = parsePointInput(end, 'args.end')
    if (!endPoint.ok) return badRequest(endPoint.message, endPoint.field)
    // 曲线统一：AI 工具也走 nurbs-curve + primitive（构造器写成精确 NURBS）。
    const startVec = pointCoordinates(startPoint.value)
    const endVec = pointCoordinates(endPoint.value)
    if (startVec === undefined || endVec === undefined) {
      return aiSemanticError('start/end 引用的点不存在；请先创建它。', 'args.start')
    }
    const spec = curveSpecFromPrimitive({ kind: 'line', start: startVec, end: endVec })
    if (spec === undefined) {
      return aiFailure(
        422,
        'geo-nurbs-curve-invalid',
        '直线两端点重合，构造不出一次 NURBS；请给两个不同的点。',
        { field: 'args.start' },
      )
    }
    return aiCreate('cad.create_line', [spec], layerId.value)
  }

  function aiCreateCircle(args: Record<string, unknown>): GeoApiResponse {
    // 圆心的旧参数一直是坐标；v3 直接把坐标写进曲线，不再顺带建圆心 point。
    const center = parseVec3(args['center'], 'args.center')
    if (!center.ok) return badRequest(center.message, center.field)
    const radius = parseNumber(args['radius'], 'args.radius')
    if (!radius.ok) return badRequest(radius.message, radius.field)
    let normal: Vec3 = [0, 0, 1]
    if (args['normal'] !== undefined) {
      const parsed = parseVec3(args['normal'], 'args.normal')
      if (!parsed.ok) return badRequest(parsed.message, parsed.field)
      normal = parsed.value
    }
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    const spec = curveSpecFromPrimitive({
      kind: 'circle',
      center: center.value,
      normal,
      radius: radius.value,
    })
    if (spec === undefined) {
      return aiFailure(
        422,
        'geo-nurbs-curve-invalid',
        '圆心法向为零或半径非正，构造不出精确圆 NURBS；请修正 center/normal/radius。',
        { field: 'args.radius' },
      )
    }
    return aiCreate('cad.create_circle', [spec], layerId.value)
  }

  function aiCreateSpline(args: Record<string, unknown>): GeoApiResponse {
    const fitPointsValue = args['fitPoints']
    if (!Array.isArray(fitPointsValue)) {
      return badRequest('args.fitPoints 必须是坐标数组 [[x,y,z], ...]', 'args.fitPoints')
    }
    const closedValue = args['closed']
    if (closedValue !== undefined && typeof closedValue !== 'boolean') {
      return badRequest('args.closed 必须是布尔值', 'args.closed')
    }
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    const fitPoints: Vec3[] = []
    for (let index = 0; index < fitPointsValue.length; index += 1) {
      const parsed = parseVec3(fitPointsValue[index], `args.fitPoints[${index}]`)
      if (!parsed.ok) return badRequest(parsed.message, parsed.field)
      fitPoints.push(parsed.value)
    }
    const spec = curveSpecFromPrimitive({
      kind: 'spline',
      fitPoints,
      closed: closedValue === true,
    })
    if (spec === undefined) {
      return aiFailure(
        422,
        'geo-nurbs-curve-invalid',
        '拟合点少于 2 个、相邻点重合或闭合样条少于 3 点，构造不出三次 NURBS；请补点或去重。',
        { field: 'args.fitPoints' },
      )
    }
    return aiCreate('cad.create_spline', [spec], layerId.value)
  }

  function aiCreatePlanarSurface(args: Record<string, unknown>): GeoApiResponse {
    const origin = parseVec3(args['origin'], 'args.origin')
    if (!origin.ok) return badRequest(origin.message, origin.field)
    const u = parseVec3(args['u'], 'args.u')
    if (!u.ok) return badRequest(u.message, u.field)
    const v = parseVec3(args['v'], 'args.v')
    if (!v.ok) return badRequest(v.message, v.field)
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    // v4：平面面引用一条 4 角闭合轮廓曲线（不再建 3 个点再引用它们）。
    // 曲线统一后这条轮廓是 nurbs-curve + 闭合 polyline 提示（精确一次 NURBS）。
    const diagonal: Vec3 = [
      origin.value[0] + (u.value[0] - origin.value[0]) + (v.value[0] - origin.value[0]),
      origin.value[1] + (u.value[1] - origin.value[1]) + (v.value[1] - origin.value[1]),
      origin.value[2] + (u.value[2] - origin.value[2]) + (v.value[2] - origin.value[2]),
    ]
    const boundary = curveSpecFromPrimitive({
      kind: 'polyline',
      vertices: [origin.value, u.value, diagonal, v.value],
      closed: true,
    })
    if (boundary === undefined) {
      return aiFailure(
        422,
        'geo-nurbs-curve-invalid',
        'origin/u/v 退化成重复点，构造不出闭合轮廓；请给三个不同的点。',
        { field: 'args.origin' },
      )
    }
    const planner = aiIdPlanner()
    const boundaryId = planner.reserve('nurbs-curve')
    return aiCreate(
      'cad.create_planar_surface',
      [boundary, { kind: 'planar-surface', boundaries: [boundaryId] }],
      layerId.value,
    )
  }

  function aiCreateExtrudeSurface(args: Record<string, unknown>): GeoApiResponse {
    const profile = parseSurfaceCurveInput(args['profile'], 'args.profile')
    if (!profile.ok) return badRequest(profile.message, profile.field)
    // 旧点数组入参仍先做引用语义检查：缺 id 时给 422 而不是等 store 报错；
    // 新格式（曲线 id）由 store 的写闸门校验存在性与用途。
    if (Array.isArray(profile.value)) {
      const referenceError = requirePointRefs(profile.value, 'args.profile')
      if (referenceError !== undefined) return referenceError
    }
    const vector = parseVec3(args['vector'], 'args.vector')
    if (!vector.ok) return badRequest(vector.message, vector.field)
    const layerId = readAiLayerId(args)
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    return aiCreate(
      'cad.create_extrude_surface',
      [{ kind: 'extrude-surface', profile: profile.value, vector: vector.value }],
      layerId.value,
    )
  }

  function aiDeleteObjects(
    args: Record<string, unknown>,
    confirm: boolean,
  ): GeoApiResponse {
    const ids = parseObjectIdArray(args['ids'], 'args.ids')
    if (!ids.ok) return badRequest(ids.message, ids.field)
    if (ids.value.length === 0) return badRequest('args.ids 不能是空数组', 'args.ids')
    if (!confirm) {
      return aiFailure(
        409,
        'geo-confirm-required',
        `删除 ${ids.value.length} 个对象需要确认：${ids.value.join('、')}。` +
          '请在调用参数里传 confirm: true 后重试；未确认时不会写入文档。',
        { ids: ids.value, confirmRequired: true },
      )
    }
    try {
      const result = store.runTransaction([{ op: 'delete', ids: ids.value }])
      const deleted = result.results.flatMap((entry) => entry.ids)
      return {
        status: 200,
        body: {
          ok: true,
          tool: 'cad.delete_objects',
          ids: deleted,
          deleted,
          document: store.document,
          history: store.history,
        },
      }
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function aiCallRaw(body: unknown): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['tool', 'args', 'confirm'])
    if (unknownKey !== undefined) {
      return badRequest(`AI 调用不接受字段 ${unknownKey}；只接受 tool, args, confirm`, unknownKey)
    }
    const name = body['tool']
    if (typeof name !== 'string' || name === '') {
      return badRequest('tool 必须是非空字符串', 'tool')
    }
    const tool = geoAiTool(name)
    if (tool === undefined) {
      return aiFailure(
        404,
        'geo-ai-unknown-tool',
        `未知 AI 工具 ${name}；可用工具：${GEO_AI_TOOLS.map((entry) => entry.name).join('、')}。`,
        { field: 'tool' },
      )
    }
    const argsValue = body['args'] === undefined ? {} : body['args']
    if (!isRecord(argsValue)) return badRequest('args 必须是 JSON 对象', 'args')
    const confirmValue = body['confirm']
    if (confirmValue !== undefined && typeof confirmValue !== 'boolean') {
      return badRequest('confirm 必须是布尔值', 'confirm')
    }
    const allowed = Object.keys(tool.inputSchema.properties)
    const unknownArg = firstUnknownKey(argsValue, allowed)
    if (unknownArg !== undefined) {
      return badRequest(
        `工具 ${name} 的参数不接受字段 ${unknownArg}；只接受 ${allowed.join(', ') || '（无参数）'}`,
        `args.${unknownArg}`,
      )
    }
    switch (tool.name) {
      case 'cad.get_state':
        return aiGetState()
      case 'cad.list_objects':
        return aiListObjects(argsValue)
      case 'cad.create_point':
        return aiCreatePoint(argsValue)
      case 'cad.create_line':
        return aiCreateLine(argsValue)
      case 'cad.create_circle':
        return aiCreateCircle(argsValue)
      case 'cad.create_spline':
        return aiCreateSpline(argsValue)
      case 'cad.create_planar_surface':
        return aiCreatePlanarSurface(argsValue)
      case 'cad.create_extrude_surface':
        return aiCreateExtrudeSurface(argsValue)
      case 'cad.delete_objects':
        return aiDeleteObjects(argsValue, confirmValue === true)
      case 'cad.run_script': {
        const actionsValue = argsValue['actions']
        const parsed = parseScriptActions(actionsValue, 'args.actions')
        if (!parsed.ok) return parsed.response
        return runScriptActions(parsed.actions, 'cad.run_script')
      }
      default:
        return aiFailure(404, 'geo-ai-unknown-tool', `未知 AI 工具 ${name}。`, {
          field: 'tool',
        })
    }
  }

  /**
   * `POST /api/geo/ai/call` 的公开入口：写工具（create/destructive）成功后
   * 走与其它写端点同一套 revision/delta 收尾；read 工具没有 document，原样返回。
   */
  function aiCall(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    return finishWrite(aiCallRaw(body), options)
  }

  // ─────────────────────────── 图层路由 ───────────────────────────

  function createLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, CREATE_LAYER_FIELDS)
    if (unknownKey !== undefined) {
      return badRequest(
        `创建图层不接受字段 ${unknownKey}；只接受 ${CREATE_LAYER_FIELDS.join(', ')}`,
        unknownKey,
      )
    }
    const name = parseLayerName(body['name'], 'name')
    if (!name.ok) return badRequest(name.message, name.field)
    const color = parseOptionalLayerString(body['color'], 'color')
    if (!color.ok) return badRequest(color.message, color.field)
    const visible = parseOptionalLayerBoolean(body['visible'], 'visible')
    if (!visible.ok) return badRequest(visible.message, visible.field)
    const locked = parseOptionalLayerBoolean(body['locked'], 'locked')
    if (!locked.ok) return badRequest(locked.message, locked.field)
    const parentId = parseOptionalLayerString(body['parentId'], 'parentId')
    if (!parentId.ok) return badRequest(parentId.message, parentId.field)
    const order = parseOptionalLayerOrder(body['order'], 'order')
    if (!order.ok) return badRequest(order.message, order.field)

    const input: CreateLayerInput = { name: name.value }
    if (color.value !== undefined) input.color = color.value
    if (visible.value !== undefined) input.visible = visible.value
    if (locked.value !== undefined) input.locked = locked.value
    if (parentId.value !== undefined) input.parentId = parentId.value
    if (order.value !== undefined) input.order = order.value
    try {
      const id = store.createLayer(input)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options), id } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function updateLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'patch'])
    if (unknownKey !== undefined) {
      return badRequest(`更新图层不接受字段 ${unknownKey}；只接受 id, patch`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const patchValue = body['patch']
    if (!isRecord(patchValue)) return badRequest('patch 必须是对象', 'patch')
    const unknownPatchKey = firstUnknownKey(patchValue, UPDATE_LAYER_PATCH_FIELDS)
    if (unknownPatchKey !== undefined) {
      return badRequest(
        `图层 patch 不接受字段 ${unknownPatchKey}；只接受 ${UPDATE_LAYER_PATCH_FIELDS.join(', ')}`,
        `patch.${unknownPatchKey}`,
      )
    }
    const patch: UpdateLayerPatch = {}
    if (patchValue['name'] !== undefined) {
      const name = parseLayerName(patchValue['name'], 'patch.name')
      if (!name.ok) return badRequest(name.message, name.field)
      patch.name = name.value
    }
    for (const field of ['color', 'parentId'] as const) {
      if (patchValue[field] === undefined) continue
      const value = parseOptionalLayerString(patchValue[field], `patch.${field}`)
      if (!value.ok) return badRequest(value.message, value.field)
      if (value.value !== undefined) patch[field] = value.value
    }
    for (const field of ['visible', 'locked'] as const) {
      if (patchValue[field] === undefined) continue
      const value = parseOptionalLayerBoolean(patchValue[field], `patch.${field}`)
      if (!value.ok) return badRequest(value.message, value.field)
      if (value.value !== undefined) patch[field] = value.value
    }
    if (patchValue['order'] !== undefined) {
      const order = parseOptionalLayerOrder(patchValue['order'], 'patch.order')
      if (!order.ok) return badRequest(order.message, order.field)
      if (order.value !== undefined) patch.order = order.value
    }
    try {
      store.updateLayer(id.value, patch)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function deleteLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id', 'moveTo'])
    if (unknownKey !== undefined) {
      return badRequest(`删除图层不接受字段 ${unknownKey}；只接受 id, moveTo`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    const moveTo = parseOptionalLayerString(body['moveTo'], 'moveTo')
    if (!moveTo.ok) return badRequest(moveTo.message, moveTo.field)
    try {
      const result = store.deleteLayer(
        id.value,
        moveTo.value === undefined ? undefined : { moveTo: moveTo.value },
      )
      return finishWrite(
        {
          status: 200,
          body: { ok: true, ...writeSnapshot(options), deleted: result.deleted, moved: result.moved },
        },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function setCurrentLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id'])
    if (unknownKey !== undefined) {
      return badRequest(`切换当前图层不接受字段 ${unknownKey}；只接受 id`, unknownKey)
    }
    const id = parseLayerId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    try {
      store.setCurrentLayer(id.value)
      return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function assignLayer(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['ids', 'layerId'])
    if (unknownKey !== undefined) {
      return badRequest(`对象改图层不接受字段 ${unknownKey}；只接受 ids, layerId`, unknownKey)
    }
    const ids = parseObjectIdArray(body['ids'], 'ids')
    if (!ids.ok) return badRequest(ids.message, ids.field)
    const layerId = parseLayerId(body['layerId'], 'layerId')
    if (!layerId.ok) return badRequest(layerId.message, layerId.field)
    try {
      const assigned = store.assignLayer(ids.value, layerId.value)
      return finishWrite(
        { status: 200, body: { ok: true, ...writeSnapshot(options), ids: assigned } },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  function undo(options?: GeoWriteOptions): GeoApiResponse {
    store.undo()
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  function redo(options?: GeoWriteOptions): GeoApiResponse {
    store.redo()
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  function reset(options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    try {
      // `load` 校验后替换并清空两个历史栈；空文档必然合法，因此这里不会失败。
      store.load(emptyArchDocument())
    } catch (error) {
      return storeErrorResponse(error)
    }
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  /**
   * 原子写一份文档 JSON：先写同目录临时文件再 rename（同分区 rename 原子，
   * 进程被杀也不会留下写了一半的文件）。
   *
   * 保存与另存为共用这一份实现：两处的失败/清理语义必须完全一致，否则
   * “另存为失败留下 .tmp”这种差异只会在磁盘满的时候才暴露。
   */
  function writeDocumentFile(targetPath: string): GeoApiResponse | null {
    const tempPath =
      `${targetPath}.${process.pid}-${Date.now()}-` +
      `${Math.floor(Math.random() * 1_000_000)}.tmp`
    try {
      mkdirSync(options.dataDir, { recursive: true })
      writeFileSync(tempPath, serializeArchDocument(store.document), 'utf8')
      renameSync(tempPath, targetPath)
      return null
    } catch (error) {
      try {
        unlinkSync(tempPath)
      } catch {
        // 临时文件可能根本没创建；清理失败不改变主错误。
      }
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-save-failed',
            message: `保存几何文档失败：${targetPath}；原始错误：${errorMessageOf(error)}`,
          },
        },
      }
    }
  }

  function save(): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    const failure = writeDocumentFile(documentPath)
    if (failure !== null) return failure
    return {
      status: 200,
      body: {
        ok: true,
        ...snapshot(),
        path: documentPath,
        savedAt: new Date().toISOString(),
      },
    }
  }

  function saveAs(body: unknown): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    const name = parseSaveAsName(body)
    if (!name.ok) {
      return {
        status: 400,
        body: {
          ok: false,
          error: {
            code: 'geo-invalid-parameter',
            message: name.message,
            field: 'name',
          },
        },
      }
    }
    const targetPath = join(options.dataDir, name.fileName)
    const failure = writeDocumentFile(targetPath)
    if (failure !== null) return failure
    return {
      status: 200,
      body: {
        ok: true,
        ...snapshot(),
        path: targetPath,
        savedAt: new Date().toISOString(),
      },
    }
  }

  function open(options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    let text: string
    try {
      text = readFileSync(documentPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          status: 404,
          body: {
            ok: false,
            error: {
              code: 'geo-not-found',
              message: `几何文档不存在：${documentPath}（请先保存）`,
            },
          },
        }
      }
      return openFailed(documentPath, `读取失败：${errorMessageOf(error)}`)
    }

    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      return openFailed(documentPath, `文件不是合法 JSON：${errorMessageOf(error)}`, [
        {
          code: 'geo-document-invalid',
          message: `arch-geo.json 不是合法 JSON：${errorMessageOf(error)}`,
          severity: 'error',
        },
      ])
    }

    const parsed = parseArchDocument(value)
    if (!parsed.ok) {
      const errors = parsed.issues.filter((issue) => issue.severity === 'error').length
      return openFailed(documentPath, `文档校验未通过（${errors} 项错误）`, parsed.issues)
    }
    try {
      store.load(parsed.document)
    } catch (error) {
      if (error instanceof GeoStoreError) {
        return openFailed(documentPath, `载入失败：${error.message}`, error.issues)
      }
      return openFailed(documentPath, `载入失败：${errorMessageOf(error)}`)
    }
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  /* ───────────────────── 3dm 交换（M6/P183） ───────────────────── */

  /**
   * `POST /api/geo/import-3dm`：请求体 `{bytesBase64}`。
   *
   * 顺序是“先完整解析 → 再整体替换”：`import3dm` 自己会校验生成的文档，
   * `store.replaceDocument` 再校验一次并把历史重置为空。任一步失败都不碰
   * 当前文档与历史——用户不会遇到“导入失败但文档已经被清了一半”。
   *
   * 非 cad3d profile 的 503 在 `server.ts` 的能力门禁里先于本函数返回，
   * 这里不考虑插件装配。
   */
  function import3dm(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['bytesBase64'])
    if (unknownKey !== undefined) {
      return badRequest(`导入 3dm 不接受字段 ${unknownKey}；只接受 bytesBase64`, unknownKey)
    }
    const bytesBase64 = body['bytesBase64']
    if (typeof bytesBase64 !== 'string' || bytesBase64.trim() === '') {
      return badRequest('缺少 bytesBase64（3dm 文件字节的 base64）', 'bytesBase64')
    }
    // base64 形状不在这儿判：解出来的字节最终要过 rhino3dm，非法/截断的
    // base64 得到的字节会让 import3dm 抛 bio-3dm-invalid，与“坏文件”同一出口。
    const bytes = new Uint8Array(Buffer.from(bytesBase64, 'base64'))
    let imported: Import3dmResult
    try {
      imported = import3dmFile(bytes)
    } catch (error) {
      return threeDmInvalid(
        error instanceof Bio3dmError ? error.message : `导入 3dm 失败：${errorMessageOf(error)}`,
        'bytesBase64',
      )
    }
    try {
      store.replaceDocument(imported.document)
    } catch (error) {
      // import3dm 已校验过一次，走到这里说明替换阶段仍拒绝：对用户而言仍是
      // “这个文件不能用”，归入同一错误码，客户端只需换一个文件。
      return threeDmInvalid(`3dm 导入结果无法写入当前文档：${errorMessageOf(error)}`)
    }
    return finishWrite(
      { status: 200, body: { ok: true, ...writeSnapshot(options), warnings: imported.warnings } },
      options,
    )
  }

  /**
   * 原生 3dm 按路径导入的写入终点：调用方（`server.ts`）已把 sidecar 的
   * NDJSON 解析成合法 `ArchDocument`，这里只负责“整体替换 + 会话收尾”。
   *
   * 单独一个方法而不是让路由直接 `store.replaceDocument` + `state()`：那样
   * revision 不会 +1、diff 缓存会停留在旧文档，下一次 delta 会把整份新文档
   * 误报成 changed（虽然仍正确，但失去增量意义）。失败语义与 `import3dm`
   * 一致：校验不过 → 422 `geo-3dm-invalid`，当前文档与历史零改动。
   */
  function importParsedDocument(
    document: ArchDocument,
    options?: GeoWriteOptions,
  ): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    try {
      store.replaceDocument(document)
    } catch (error) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-3dm-invalid',
            message: `原生 3dm 导入结果无法写入当前文档：${errorMessageOf(error)}`,
          },
        },
      }
    }
    return finishWrite({ status: 200, body: { ok: true, ...writeSnapshot(options) } }, options)
  }

  /**
   * `POST /api/geo/export-3dm`：当前文档 → 3dm 字节（base64）。
   *
   * 文档合法性由 store 的写闸门保证，理论上导出失败只可能是编码层；这类
   * 失败不是客户端的参数问题，用 422 `geo-3dm-export-failed` 而不是 400。
   */
  function export3dm(brepBytes?: Uint8Array): GeoApiResponse {
    const blocked = blockEditActive()
    if (blocked !== undefined) return blocked
    let exported: Export3dmResult
    try {
      exported = export3dmFile(
        store.document,
        brepBytes === undefined ? {} : { brepBytes },
      )
    } catch (error) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'geo-3dm-export-failed',
            message:
              error instanceof Bio3dmError
                ? error.message
                : `导出 3dm 失败：${errorMessageOf(error)}`,
          },
        },
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        filename: 'model.3dm',
        bytesBase64: Buffer.from(exported.bytes).toString('base64'),
        warnings: exported.warnings,
      },
    }
  }

  /**
   * `POST /api/geo/block/explode`（P237/B1）：`{id}` → 展开成普通几何。
   *
   * 展开/变换/引用重写都在 store 的一次 `#commit` 里完成，因此成功时只有**一条**
   * undo、失败时零写入。响应体带 `created`（新对象 id，按展开顺序）与 `deleted`
   * （被替换的实例 id），客户端据此更新选择集。
   */
  function explodeBlock(body: unknown, options?: GeoWriteOptions): GeoApiResponse {
    if (!isRecord(body)) return badRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['id'])
    if (unknownKey !== undefined) {
      return badRequest(`炸开请求不接受字段 ${unknownKey}；只接受 id`, unknownKey)
    }
    const id = parseId(body['id'], 'id')
    if (!id.ok) return badRequest(id.message, id.field)
    try {
      const result = store.explodeBlockInstance(id.value)
      return finishWrite(
        {
          status: 200,
          body: {
            ok: true,
            created: result.created,
            deleted: result.deleted,
            warnings: result.warnings,
            ...writeSnapshot(options),
          },
        },
        options,
      )
    } catch (error) {
      return storeErrorResponse(error)
    }
  }

  return {
    get store() {
      return store
    },
    get blockEdit() {
      return blockEditView()
    },
    state,
    beginBlockEdit,
    saveBlockEdit,
    cancelBlockEdit,
    create,
    createBatch,
    update,
    updateBatch,
    updateDocument,
    groupBatch,
    selectionSetBatch,
    recapturePolySurface,
    surfaceSpec,
    curveSpec,
    remove,
    createLayer,
    updateLayer,
    deleteLayer,
    setCurrentLayer,
    assignLayer,
    explodeBlock,
    undo,
    redo,
    reset,
    save,
    saveAs,
    open,
    import3dm,
    importParsedDocument,
    documentRef,
    export3dm,
    importDxf,
    script,
    aiTools,
    aiCall,
  }
}


/* ─────────────────── 曲线内核桥（P174/M2b） ───────────────────
 *
 * 文档层的 trimmed/offset 只是“源 + 参数”；求交必须在内核里执行。浏览器不直接
 * 碰 OCCT，所以这里把 `GeoCurveKernel` 的五个方法映射成 HTTP：
 *
 * | 方法 + 路径 | 内核调用 |
 * |---|---|
 * | `POST /api/geo/curve` | `createGeoCurve`（请求体就是 GeoCurveSpec） |
 * | `POST /api/geo/curve/trim` | `trimGeoCurve` |
 * | `POST /api/geo/curve/offset` | `offsetGeoCurve` |
 * | `POST /api/geo/curve/intersect` | `intersectGeoCurves` |
 * | `POST /api/geo/curve/project` | `projectPointToGeoCurve` |
 * | `POST /api/geo/curve/dispose` | `disposeGeoCurve` |
 *
 * 与 surface 路由同一定位：请求形状错误回 400 `geo-invalid-parameter`（客户端
 * 按 code 分流），spec/参数语义复用 `bio-solid` 的解析器（与 worker 同一份），
 * 内核错误（503/422）原样保留 `solid-*` code 与 message，不伪造结果。
 */

/** 请求形状/参数错误：400 `geo-invalid-parameter`（与文档路由同一错误码）。 */
function curveBadRequest(message: string, field?: string): GeoApiResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

/** 内核错误 → HTTP 帧：code 决定状态码（503/422…），message 原样透出。 */
function curveKernelFailure(error: unknown): GeoApiResponse {
  const failure = errorFromUnknown(error, 'solid-operation-failed', '曲线内核操作失败')
  return { status: httpStatusOf(failure.code), body: { ok: false, error: failure } }
}

/**
 * 解析器给的是 worker 的 payload 路径（`spec.center`）；本路由的请求体**就是**
 * spec，原样透出会让客户端去 body 里找一个不存在的 `spec` 键。
 */
function rebaseCurveSpecField(field: string | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field === 'spec') return 'body'
  return field.startsWith('spec.') ? field.slice('spec.'.length) : field
}

/** 非空字符串 id（curveId / a / b 共用）。 */
function readCurveId(value: unknown, field: string): ParseResult<string> {
  if (typeof value !== 'string' || value === '') {
    return fail(`${field} 必须是非空字符串的曲线 id（例如 curve-1）`, field)
  }
  return okay(value)
}

/**
 * 内核投影结果 → 三个有限字段（否则 null）。
 *
 * 内核/worker 版本不匹配时可能给出坏形状；这里只接受能安全交给客户端的值，
 * 让路由报 422，而不是把 NaN 写进文档坐标。parameter 是归一化参数，内核浮点
 * 误差可能给出 -1e-16 / 1.0000000000000002，夹紧后再返回。
 */
function normalizeCurveProjection(
  value: unknown,
): { readonly point: Vec3; readonly distance: number; readonly parameter: number } | null {
  if (!isRecord(value)) return null
  const point = value['point']
  if (!isVec3(point)) return null
  const distance = value['distance']
  const parameter = value['parameter']
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return null
  if (typeof parameter !== 'number' || !Number.isFinite(parameter)) return null
  return { point, distance, parameter: Math.min(1, Math.max(0, parameter)) }
}

/**
 * 自交检测的可选容差：缺省合法；给定时必须是有限正数（与协议 §12 同口径）。
 */
function readCurveSelfIntersectTolerance(value: unknown): ParseResult<number | undefined> {
  if (value === undefined) return okay(undefined)
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fail('tolerance 必须是有限正数（单位与模型一致，米）', 'tolerance')
  }
  return okay(value)
}

/**
 * 自交交点 → 可安全交给客户端的字段（否则 null）。
 *
 * 与投影一样做一次防御性归一化：内核/服务端版本错配时不能把 NaN 参数或
 * 缺 transverse 的点写进响应；`parameterA < parameterB` 由内核保证，这里
 * 只校验不重排。
 */
function normalizeSelfIntersectPoints(value: unknown): GeoCurveSelfIntersectPoint[] | null {
  if (!Array.isArray(value)) return null
  const points: GeoCurveSelfIntersectPoint[] = []
  for (const item of value) {
    if (!isRecord(item)) return null
    const point = item['point']
    const parameterA = item['parameterA']
    const parameterB = item['parameterB']
    const transverse = item['transverse']
    if (!isVec3(point)) return null
    if (typeof parameterA !== 'number' || !Number.isFinite(parameterA)) return null
    if (typeof parameterB !== 'number' || !Number.isFinite(parameterB)) return null
    if (typeof transverse !== 'boolean') return null
    points.push({ point, parameterA, parameterB, transverse })
  }
  return points
}

/**
 * 自交 warnings → 字符串数组（否则 null）。
 *
 * **原样返回**，不按关键词过滤、不改写：相切/重合说明是调用方要展示给用户的
 * 诊断信息，路由层吞掉它就等于把"结果不完整"藏起来。
 */
function normalizeSelfIntersectWarnings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const warnings: string[] = []
  for (const warning of value) {
    if (typeof warning !== 'string') return null
    warnings.push(warning)
  }
  return warnings
}

/**
 * 内核节点编辑结果 → 可安全写进文档的控制点结构（否则 null）。
 *
 * 内核返回的是完整 `GeoCurveKnotEditResult`，但它是**跨线程/跨版本**的数据：
 * 缺 degree、poles 里混进 NaN、weights 长度与 poles 不符都会让客户端写下一条
 * 坏 NURBS。这里按客户端真正要用的字段逐项归一化，坏形状统一报 422；只有
 * `weights === null` 是合法的“非有理”语义，不能当成坏数据。
 *
 * 不在这里校验 `sum(mults) = poles + degree + 1`：周期曲线的压缩表示另有公式，
 * 重复实现一份只会和内核口径漂移；该不变量由 worker 的 `replaceStoredCurve`
 * 与内核契约保证。
 */
function normalizeCurveKnotEditResult(value: unknown): {
  readonly controlPoints: {
    readonly degree: number
    readonly rational: boolean
    readonly periodic: boolean
    readonly poles: readonly Vec3[]
    readonly weights: readonly number[] | null
    readonly knots: readonly number[]
    readonly multiplicities: readonly number[]
  }
  readonly info: { readonly length: number; readonly bounds: { min: Vec3; max: Vec3 } }
} | null {
  if (!isRecord(value)) return null
  const degree = value['degree']
  const rational = value['rational']
  const periodic = value['periodic']
  if (typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1) return null
  if (typeof rational !== 'boolean' || typeof periodic !== 'boolean') return null

  const polesValue = value['poles']
  if (!Array.isArray(polesValue) || polesValue.length < degree + 1) return null
  const poles: Vec3[] = []
  for (const pole of polesValue) {
    if (!isVec3(pole)) return null
    poles.push([pole[0], pole[1], pole[2]])
  }

  const knotsValue = value['knots']
  const multiplicitiesValue = value['multiplicities']
  if (!Array.isArray(knotsValue) || !Array.isArray(multiplicitiesValue)) return null
  if (knotsValue.length < 2 || knotsValue.length !== multiplicitiesValue.length) return null
  const knots: number[] = []
  const multiplicities: number[] = []
  for (let index = 0; index < knotsValue.length; index += 1) {
    const knot = knotsValue[index]
    const multiplicity = multiplicitiesValue[index]
    if (typeof knot !== 'number' || !Number.isFinite(knot)) return null
    const previous = knots[index - 1]
    if (previous !== undefined && !(knot > previous)) return null
    if (typeof multiplicity !== 'number' || !Number.isInteger(multiplicity) || multiplicity < 1) {
      return null
    }
    knots.push(knot)
    multiplicities.push(multiplicity)
  }

  const weightsValue = value['weights']
  let weights: number[] | null = null
  if (weightsValue !== null) {
    if (!Array.isArray(weightsValue) || weightsValue.length !== poles.length) return null
    weights = []
    for (const weight of weightsValue) {
      if (typeof weight !== 'number' || !Number.isFinite(weight) || !(weight > 0)) return null
      weights.push(weight)
    }
  }

  const infoValue = value['info']
  if (!isRecord(infoValue)) return null
  const length = infoValue['length']
  const bounds = infoValue['bounds']
  if (typeof length !== 'number' || !Number.isFinite(length) || length < 0) return null
  if (!isRecord(bounds)) return null
  const min = bounds['min']
  const max = bounds['max']
  if (!isVec3(min) || !isVec3(max)) return null

  return {
    controlPoints: {
      degree,
      rational,
      periodic,
      poles,
      weights,
      knots,
      multiplicities,
    },
    info: { length, bounds: { min, max } },
  }
}

/**
 * 节点编辑成功帧：把内核结果摊平成文档同步要的两个块。
 *
 * `curveId` 用**请求的 id**：节点编辑是同一 id 的重建（内核契约），结果里没有
 * 再带一个新 id；返回它让客户端不必假设“我传的就是它”而写进错误的曲线。
 */
function knotEditResponse(curveId: string, result: GeoCurveKnotEditResult): GeoApiResponse {
  const normalized = normalizeCurveKnotEditResult(result)
  if (normalized === null) {
    return {
      status: 422,
      body: {
        ok: false,
        error: {
          code: 'solid-operation-failed',
          message: `曲线 ${curveId} 的节点编辑结果不完整（缺控制点/knots/mults/info，或坐标不是有限数）。`,
        },
      },
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      curveId,
      controlPoints: normalized.controlPoints,
      info: normalized.info,
    },
  }
}

/** 曲线内核服务：一个实例 = 一个 `GeoCurveKernel`（与实体/shape/曲面共用 worker）。 */
export interface GeoCurveService {
  create(body: unknown): Promise<GeoApiResponse>
  trim(body: unknown): Promise<GeoApiResponse>
  offset(body: unknown): Promise<GeoApiResponse>
  intersect(body: unknown): Promise<GeoApiResponse>
  /**
   * `POST /api/geo/curve/project`：`{curveId, point:[x,y,z]}` → 最近点投影。
   *
   * 成功体 `{ok, point, distance, parameter}`（与 `GeoCurveProjection` 同字段）；
   * 曲线不存在由内核的 `solid-body-not-found` 映射成 404，内核返回 null 或
   * 操作失败映射成 422。请求形状错误仍是 400（与其它曲线路由同一口径）。
   */
  project(body: unknown): Promise<GeoApiResponse>
  /**
   * `POST /api/geo/curve/insert-knot`：`{curveId, u, times?}`。
   *
   * `u` 是**内核曲线参数**（OCCT 参数空间，不是归一化 0..1）；成功体展开为
   * `{ok, curveId, controlPoints:{degree,rational,periodic,poles,weights,knots,multiplicities}, info}`
   * ——文档同步需要一次拿到新极点与节点，不能只回 length/bounds。
   *
   * 形状错误（缺 curveId / u 非有限数 / times 非正整数）回 400；
   * 内核层「不是 spline/NURBS」等 `solid-invalid-parameter` 也是 400，
   * 不能保形的删除等操作失败是 422，code/message/field 原样透出。
   */
  insertKnot(body: unknown): Promise<GeoApiResponse>
  /** `POST /api/geo/curve/remove-knot`：`{curveId, index, times?}`（index 1 基 distinct 节点）。 */
  removeKnot(body: unknown): Promise<GeoApiResponse>
  /**
   * `POST /api/geo/curve/divide`：`{curveId, request:{segments}|{distance}}`。
   *
   * **只读**：等分只返回点（世界坐标 + 归一化参数），不注册新曲线。段数/间距
   * 的形状问题回 400；曲线不存在回 404（内核 `solid-body-not-found`）。
   */
  divide(body: unknown): Promise<GeoApiResponse>
  /**
   * `POST /api/geo/curve/self-intersect`：`{curveId, tolerance?}`（P5）。
   *
   * **只读**：返回 `{ok, points, warnings}`，`warnings` 是后端对相切/重合/降级
   * 的原文说明，原样透出。能力位 `curveSelfIntersect` 为 false 的后端一律
   * 503 `solid-kernel-unavailable`（与其它可选能力同口径），不伪造空点集。
   */
  selfIntersect(body: unknown): Promise<GeoApiResponse>
  dispose(body: unknown): Promise<GeoApiResponse>
}

/** 曲线服务的可选扩展装配（缺省 = 只有基础 curve 契约）。 */
export interface GeoCurveServiceExtensions {
  /**
   * 当前后端能力表。提供时用它做 `curveSelfIntersect` 的能力闸门：
   * false → 503，不进入内核（wasm/native 没有该方法）。
   */
  readonly capabilities?: KernelCapabilities
  /**
   * 可选自交接口（geom 后端的 `GeomCurveKernel`）。能力位为 true 但这里没给，
   * 视为装配错误并回 503，绝不返回空结果冒充"没有自交"。
   */
  readonly selfIntersect?: GeoCurveSelfIntersectKernel
}

/**
 * 构造曲线内核服务。
 *
 * 不在客户端做“这条曲线能不能求交”的预判：`curve-spec` 已经把文档链解成内核
 * 可执行的步骤，内核才是唯一知道样条/直线能不能参与求交的地方；预判只会制造
 * 第二套口径。
 *
 * 自交检测是**可选接口**（`GeoCurveSelfIntersectKernel`），所以这里额外接受
 * `capabilities` / `selfIntersect`：wasm/native 的能力位是 false，路由在进内核
 * 之前就回 503，不需要给每个后端写"抛不支持"的桩。
 */
export function createGeoCurveService(
  kernel: GeoCurveKernel,
  extensions: GeoCurveServiceExtensions = {},
): GeoCurveService {
  const capabilities = extensions.capabilities
  const selfIntersectKernel = extensions.selfIntersect

  /** 能力位门禁：false / 未装配都回 503（与 `requireKernelFeature` 同码）。 */
  function selfIntersectGate(): GeoApiResponse | null {
    if (capabilities !== undefined) {
      const gate = requireKernelFeature(capabilities, 'curveSelfIntersect')
      if (gate !== null) {
        return { status: httpStatusOf(gate.code), body: { ok: false, error: gate } }
      }
    }
    if (selfIntersectKernel === undefined) {
      const error = solidError(
        'solid-kernel-unavailable',
        '当前内核未装配曲线自交接口（curveSelfIntersect）；' +
          'wasm/native 后端没有该能力，请使用 geom 后端或显式注入实现。',
        'feature',
      )
      return { status: httpStatusOf(error.code), body: { ok: false, error } }
    }
    return null
  }
  async function create(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象（GeoCurveSpec）', 'body')
    // 同一个 `POST /api/geo/curve` 承载两种 spec：圆/弧/椭圆/样条用
    // `createGeoCurve`，真 NURBS 用 `createGeoNurbsCurve`。按 kind 分流而不是
    // 让解析器互相“兼容”，否则 NURBS 的 poles/weights 会落进拟合点语义。
    if (body['kind'] === 'nurbs') {
      const nurbs = parseGeoNurbsCurveSpec(body)
      if (!nurbs.ok) {
        return curveBadRequest(nurbs.error.message, rebaseCurveSpecField(nurbs.error.field))
      }
      try {
        return {
          status: 200,
          body: { ok: true, curve: await kernel.createGeoNurbsCurve(nurbs.spec) },
        }
      } catch (error) {
        return curveKernelFailure(error)
      }
    }
    const parsed = parseGeoCurveSpec(body)
    if (!parsed.ok) {
      return curveBadRequest(parsed.error.message, rebaseCurveSpecField(parsed.error.field))
    }
    try {
      return { status: 200, body: { ok: true, curve: await kernel.createGeoCurve(parsed.spec) } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function trim(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const range = parseGeoCurveTrimRange(body['start'], body['end'])
    if (!range.ok) return curveBadRequest(range.error.message, range.error.field)
    try {
      const segment = await kernel.trimGeoCurve(curveId.value, range.value.start, range.value.end)
      return { status: 200, body: { ok: true, segment } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function offset(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const distance = parseGeoCurveOffsetDistance(body['distance'])
    if (!distance.ok) return curveBadRequest(distance.error.message, distance.error.field)
    try {
      const curve = await kernel.offsetGeoCurve(curveId.value, distance.value)
      return { status: 200, body: { ok: true, curve } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function intersect(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const a = readCurveId(body['a'], 'a')
    if (!a.ok) return curveBadRequest(a.message, a.field)
    const b = readCurveId(body['b'], 'b')
    if (!b.ok) return curveBadRequest(b.message, b.field)
    try {
      const intersections = await kernel.intersectGeoCurves(a.value, b.value)
      return { status: 200, body: { ok: true, intersections } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  /**
   * 点到曲线投影（P190/M2b 收尾）：`{curveId, point:[x,y,z]}`。
   *
   * 内核 `projectPointToGeoCurve` 的 `null` 是**正常契约**（例如最近点不唯一/退化），
   * 但 UI 侧需要一个可解释的失败，因此映射成 422 而不是 200 空壳；曲线不存在
   * 由内核抛 `solid-body-not-found` → 404。响应把 `GeoCurveProjection` 摊平到
   * body（`point/distance/parameter`），客户端不必再解一层 `projection` 键。
   */
  async function project(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['curveId', 'point'])
    if (unknownKey !== undefined) {
      return curveBadRequest(
        `投影请求不接受字段 ${unknownKey}；只接受 curveId, point`,
        unknownKey,
      )
    }
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    // 这里只判“是不是三个有限数字”；点是否在曲线附近不是错误——最近点投影
    // 对任意点都有定义（U 值/参数由内核归一化）。
    const point = parseVec3(body['point'], 'point')
    if (!point.ok) return curveBadRequest(point.message, point.field)
    let projection: unknown
    try {
      projection = await kernel.projectPointToGeoCurve(curveId.value, point.value)
    } catch (error) {
      return curveKernelFailure(error)
    }
    if (projection === null || projection === undefined) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'solid-operation-failed',
            message: `曲线 ${curveId.value} 上找不到投影点（内核未返回最近点）。`,
          },
        },
      }
    }
    const normalized = normalizeCurveProjection(projection)
    if (normalized === null) {
      return {
        status: 422,
        body: {
          ok: false,
          error: {
            code: 'solid-operation-failed',
            message: `曲线 ${curveId.value} 的投影结果不完整（缺坐标/距离/参数）。`,
          },
        },
      }
    }
    return { status: 200, body: { ok: true, ...normalized } }
  }

  /**
   * 插入节点（P221）：形状/参数在进内核前判掉，内核错误原文透出。
   *
   * 只接受 `curveId`：文档对象 id 与内核 curve id 是两套命名空间，本层没有
   * `GeoStore`，不能把 `objectId` 猜成内核 id；客户端必须先 `curve-spec`
   * 把文档曲线变成内核曲线，再过 `curveId` 调这里。是否允许编辑（只对
   * `nurbs-curve`）由客户端文档层判定，内核仍会对圆/弧/段报 400。
   */
  async function insertKnot(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const parsed = parseGeoCurveKnotInsert(body['u'], body['times'])
    if (!parsed.ok) return curveBadRequest(parsed.error.message, parsed.error.field)
    try {
      const result = await kernel.insertGeoCurveKnot(
        curveId.value,
        parsed.value.u,
        parsed.value.times,
      )
      return knotEditResponse(curveId.value, result)
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  /** 删除节点（P221）：`index` 是 1 基 distinct 节点下标，首尾节点由内核拒绝。 */
  async function removeKnot(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const parsed = parseGeoCurveKnotRemoval(body['index'], body['times'])
    if (!parsed.ok) return curveBadRequest(parsed.error.message, parsed.error.field)
    try {
      const result = await kernel.removeGeoCurveKnot(
        curveId.value,
        parsed.value.index,
        parsed.value.times,
      )
      return knotEditResponse(curveId.value, result)
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  /**
   * 定数/定距等分（P298）：`{curveId, request}`。
   *
   * 请求体只接受 `curveId` 与 `request`；`request` 的二选一规则由
   * `parseGeoCurveDivideRequest` 判定。内核只回点，不建曲线——创建点对象
   * 由客户端命令层用一条事务提交（一条 undo）。
   */
  async function divide(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const unknownKey = firstUnknownKey(body, ['curveId', 'request'])
    if (unknownKey !== undefined) {
      return curveBadRequest(
        `等分请求不接受字段 ${unknownKey}；只接受 curveId, request`,
        unknownKey,
      )
    }
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const parsed = parseGeoCurveDivideRequest(body['request'])
    if (!parsed.ok) {
      return curveBadRequest(parsed.error.message, parsed.error.field)
    }
    try {
      const division = await kernel.divideGeoCurve(curveId.value, parsed.request)
      return { status: 200, body: { ok: true, division } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  /**
   * 曲线自交检测（P5）：`{curveId, tolerance?}`。
   *
   * 先过能力闸门再解析 body：能力位 false 的后端（wasm/native）对任何请求都
   * 回 503 `solid-kernel-unavailable`，与其它可选能力同口径；能力位 true 时
   * body 形状错误仍是 400，内核错误（404/422/503）原样透出。成功体只含
   * `points` / `warnings`，响应结构按任务契约摊平，不套 `result` 键。
   */
  async function selfIntersect(body: unknown): Promise<GeoApiResponse> {
    const gate = selfIntersectGate()
    if (gate !== null) return gate
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    const tolerance = readCurveSelfIntersectTolerance(body['tolerance'])
    if (!tolerance.ok) return curveBadRequest(tolerance.message, tolerance.field)
    try {
      const result = await selfIntersectKernel!.selfIntersectGeoCurve(
        curveId.value,
        tolerance.value === undefined ? undefined : { tolerance: tolerance.value },
      )
      const points = normalizeSelfIntersectPoints(result.points)
      const warnings = normalizeSelfIntersectWarnings(result.warnings)
      if (points === null || warnings === null) {
        return {
          status: 422,
          body: {
            ok: false,
            error: {
              code: 'solid-operation-failed',
              message: `曲线 ${curveId.value} 的自交检测结果不完整（点缺坐标/参数/transverse，或 warnings 非字符串数组）。`,
            },
          },
        }
      }
      return { status: 200, body: { ok: true, points, warnings } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  async function dispose(body: unknown): Promise<GeoApiResponse> {
    if (!isRecord(body)) return curveBadRequest('请求体必须是 JSON 对象', 'body')
    const curveId = readCurveId(body['curveId'], 'curveId')
    if (!curveId.ok) return curveBadRequest(curveId.message, curveId.field)
    try {
      // 与曲面一致：不存在时返回 false，dispose 幂等，不是错误。
      return { status: 200, body: { ok: true, disposed: await kernel.disposeGeoCurve(curveId.value) } }
    } catch (error) {
      return curveKernelFailure(error)
    }
  }

  return {
    create,
    trim,
    offset,
    intersect,
    project,
    insertKnot,
    removeKnot,
    divide,
    selfIntersect,
    dispose,
  }
}

/** 曲线内核路由的基础路径。 */
const CURVE_PATH = '/api/geo/curve'

function curveUnknownRoute(message: string): GeoApiResponse {
  return {
    status: 404,
    body: { ok: false, error: { code: 'geo-curve-unknown-route', message } },
  }
}

export type GeoCurveAction =
  | 'create'
  | 'trim'
  | 'offset'
  | 'intersect'
  | 'project'
  | 'insert-knot'
  | 'remove-knot'
  | 'divide'
  | 'self-intersect'
  | 'dispose'

export type GeoCurveRoute =
  | { readonly kind: 'action'; readonly action: GeoCurveAction }
  | { readonly kind: 'response'; readonly response: GeoApiResponse }

/**
 * 路径 + 方法 → 动作或 404。
 *
 * 必须与 `GET /api/geo/curve-spec` 区分开：后者是**文档层只读查询**，路径不是
 * `CURVE_PATH + '/'` 前缀，因此不会落进本路由。
 */
export function resolveGeoCurveRoute(method: string, pathname: string): GeoCurveRoute {
  if (method !== 'POST') {
    return {
      kind: 'response',
      response: curveUnknownRoute(
        `接口不存在：${method} ${pathname}。` +
          '曲线内核路由只接受 POST /api/geo/curve、/trim、/offset、/intersect、/project、/insert-knot、/remove-knot、/divide、/self-intersect、/dispose。',
      ),
    }
  }
  if (pathname === CURVE_PATH) return { kind: 'action', action: 'create' }
  if (pathname.startsWith(`${CURVE_PATH}/`)) {
    const action = pathname.slice(`${CURVE_PATH}/`.length)
    if (
      action === 'trim' ||
      action === 'offset' ||
      action === 'intersect' ||
      action === 'project' ||
      action === 'insert-knot' ||
      action === 'remove-knot' ||
      action === 'divide' ||
      action === 'self-intersect' ||
      action === 'dispose'
    ) {
      return { kind: 'action', action }
    }
    return {
      kind: 'response',
      response: curveUnknownRoute(
        `未知的曲线内核操作：${action}。只提供 POST /api/geo/curve、/trim、/offset、/intersect、/project、/insert-knot、/remove-knot、/divide、/self-intersect、/dispose。`,
      ),
    }
  }
  return {
    kind: 'response',
    response: curveUnknownRoute(`接口不存在：${method} ${pathname}。`),
  }
}

/** action 名 → service 方法；未知 action 回 404（与 `resolveGeoCurveRoute` 双保险）。 */
export async function dispatchGeoCurveAction(
  service: GeoCurveService,
  action: string,
  body: unknown,
): Promise<GeoApiResponse> {
  switch (action) {
    case 'create':
      return service.create(body)
    case 'trim':
      return service.trim(body)
    case 'offset':
      return service.offset(body)
    case 'intersect':
      return service.intersect(body)
    case 'project':
      return service.project(body)
    case 'insert-knot':
      return service.insertKnot(body)
    case 'remove-knot':
      return service.removeKnot(body)
    case 'divide':
      return service.divide(body)
    case 'self-intersect':
      return service.selfIntersect(body)
    case 'dispose':
      return service.dispose(body)
    default:
      return curveUnknownRoute(
        `未知的曲线内核操作：${action}。只提供 POST /api/geo/curve、/trim、/offset、/intersect、/project、/insert-knot、/remove-knot、/divide、/self-intersect、/dispose。`,
      )
  }
}
