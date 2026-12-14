/**
 * 三维 CAD 的**客户端 AI 工具表**：把几何文档的读写入口声明成一张可调用的表，
 * 由插件在 `apply()` 时登记进应用的客户端注册表（`api.tools`），AI 助手
 * （`bio-plugin-ai`）再把这张表与服务端 `/api/tools` 合成**一张** function 表。
 *
 * ## 为什么客户端还要一张表
 *
 * 服务端已经有一张几何 AI 工具表（`examples/bio-demo-web/src/geo-api.ts` 的
 * `GEO_AI_TOOLS`，M8/P185）。两张表分工不同，不是重复：
 *
 * | | 服务端 `/api/geo/ai/*` | 客户端（这里） |
 * |---|---|---|
 * | 文档 | 服务端内存里那一份 | **用户眼前这一份** |
 * | 选择集 | 服务端保存的选中 id | 视口/面板当前选择 |
 * | 执行位置 | Node | 浏览器（`geo-session.js` → `/api/geo/*`） |
 * | 不可撤销 | 服务端 409 要求 `confirm:true` | 注册表按 `impact` 拦，AI agent 问用户 |
 *
 * 两边的工具名故意同名（`cad.*`）：服务端表与客户端表同时存在时，合并层会
 * 报“同名冲突”，但**客户端优先**（见 `bio-plugin-ai/client/tools.js`）。
 * 这是有意的：AI 面板面向的是用户眼前的文档，应当由客户端实现回答；
 * 服务端表留给无头脚本与 HTTP 调用方。若宿主没有客户端注册表（旧宿主），
 * 这张表根本不会出现，服务端那半边照常工作。
 *
 * ## 纯逻辑，可直接单测
 *
 * 本文件不 import three / DOM / fetch，也不直接读 `window`：全部副作用都经
 * `options.session`（`createGeoSession()` 的实例）发生。因此可以在 Node 里用
 * 一个假 session 断言“调了什么 API、请求体长什么样、返回值是什么”。
 *
 * ## 参数 DSL
 *
 * 参数表用 `bio-core` 的 `ParamShape`（`{type, required, description, items}`），
 * 与注册表的 `argsJsonSchema` 投影规则一致，**不手写 JSON Schema**。但本文件
 * 不 import `@building-in-one/bio-core`：`bio-plugin-cad3d` 的客户端模块由服务端原样
 * 下发，包依赖里没有 `bio-core`，import 它会让浏览器解析失败。参数校验因此用
 * 下面的小校验器，语义与 `runTool` 一致：缺参数/坏类型返回**问题清单**，不抛异常。
 *
 * ## handler 返回约定（与 `ClientToolDescriptor` 一致）
 *
 *  - 成功：`{ ok: true, value: {...} }`（只回模型需要的摘要，不回整份文档）；
 *  - 参数/语义错误：`{ ok: false, error: '可操作中文', issues?: [...] }`；
 *  - 服务端失败：把 `geo-session` 的 `message` **原文透传**，不改写成“操作失败”。
 *
 * ## 一条 undo
 *
 * 所有创建都走 `session.createBatch()` / `session.create()`：端点先建、曲线/面
 * 在同一次批量请求里引用它们，服务端把整批写成**一条 undo**。批量创建无法预知
 * 服务端分配的 id，因此这里按文档的 `counters` 试算 id——与服务端
 * `aiCreate` 的 `aiIdPlanner` 同一套规则（`pt-N`/`cv-N`/`sf-N` 取自计数器）。
 * 试算只用于“同一批里互相引用”；若期间文档被别处改过，服务端会以 422
 * “引用不存在”原文拒绝，不会静默建出一条指向错点的线。
 *
 * ## 阶段 1（P194）：曲线编辑 / 变换 / 图层 / 选择
 *
 * 工具表从 10 条扩到 29 条，新增的四组都**复用现有会话 API 与纯函数**，不重写
 * 业务：
 *  - 曲线：`geo-commands.js` 的 `curveEditUnavailableReason` / `joinPolylines` /
 *    `buildSplitPayloads` / `projectToCurveTarget` / `buildProjectPointPayload` /
 *    `buildIntersectionPointPayloads` / `buildJoinScriptActions`；
 *  - 内核：`geo-curve-session.js` 的 `intersectObjects` / `projectPointToCurve`
 *    （经 `options.curveSession` 注入，Node 单测用假会话断言调用参数）；
 *  - 变换：`geo-transform.js` 的 `buildTransformPatches` / `buildCopyPayload`；
 *  - 图层：`geo-session.js` 的 `createLayer/updateLayer/deleteLayer/setCurrentLayer/
 *    assignLayer`，读侧复用 `geo-model.js` 的 `layerRows`。
 *
 * 两组“按 id 点名”的工具（曲线编辑、变换）把 id 临时拼成一次选择快照，交给
 * 命令层同一份可用性判定——这样“AI 能不能做”和“按钮能不能点”不会给出两种答案。
 *
 * 图层删除标 `reversible`：服务端删除图层也是可 undo 的写事务（与删除对象不同），
 * 因此不能借用 `cad.delete_objects` 的 `irreversible`。当前层/最后层/在用层的
 * 拒绝文案由服务端给出，这里**原文透传**，不改写成泛泛的“删除失败”。
 *
 * ## 阶段 2（P202）：曲面 + B-rep
 *
 * 工具表从 29 条扩到 43 条，新增三组，仍然只复用现有会话与纯函数：
 *  - 曲面创建（5 条）：复用 `buildLoftPayload` / `buildSweepPayload` /
 *    `buildPatchPayload` 的点引用校验，平面面按服务端同规则在一条批量里建
 *    3 点 + 1 面（试算 id），全部一条 undo；
 *  - 曲面编辑（2 条）：`surfaceSession.ensure` 把文档 `sf-N` 换成内核
 *    `surface-N`，再 `brepSession.sew/trim`；修剪平面由
 *    `trimPlaneOf(当前 CPlane, offset, keepSide)` 构造，与「修剪曲面」对话框
 *    同一份规则（±50 m、保留侧枚举）；
 *  - B-rep（7 条，含 `list_bodies`）：`bodyId` 来自**实体会话**（`session.getState()`
 *    的 `bodies/bodyIds`），不是文档对象 id；`brepSession.apply` 生成 `brep-N`
 *    结果后统一 `tessellate` 以便视口显示。
 *
 * **impact 口径**：`brep-N` 结果不写文档（源 body/曲面都保留，结果只活在
 * `brepSession`），因此 6 条 B-rep 编辑与 2 条曲面编辑都是 `reversible`
 * ——可 `dispose/clearAll` 释放；创建曲面的 5 条与其它创建工具一样是一条 undo
 * 的 `reversible`。`list_bodies` 只读。
 *
 * **不伪造数字**：`{brepId, area?, volume?, faceCount, valid}` 全部来自内核
 * 结果的原文；截面没有体积时就不写 `volume`，不补 0；失败把内核 `message`
 * 原文透传（例如对实体加厚的 422 “thicken 需要面/壳体”）。
 *
 * ## 阶段 3（P203）：网格 + 3dm 交换
 *
 * 工具表从 43 条扩到 52 条，新增两组，仍然只复用现有会话与纯函数：
 *  - 网格（7 条）：`options.meshSession`（`createGeoMeshSession`）的
 *    `measureObject` / `booleanToDocument` / `simplifyToDocument` /
 *    `repairToDocument` / `remeshObject` / `exportObject` /
 *    `importFileToDocument`。参数是**文档网格 id**（`ms-*`，见
 *    `cad.list_objects`），不是 B-rep 工具的 `bodyId`；每条工具先按文档校验
 *    “id 存在且 kind=mesh”，非法输入零内核请求。
 *  - 3dm（2 条）：`geo-session` 的 `export3dm` / `import3dm`。导出只读文档，
 *    `reversible`；导入**整份替换当前文档**（服务端清空历史），标
 *    `irreversible`，未带 `confirmed:true` 的调用由客户端注册表拦下。
 *
 * **impact 口径**：`mesh_measure` 只读；网格编辑与导入都是 `POST /api/geo/*`
 * 的一条 undo（布尔源对象保留），导出只读文档，因此 6 条写网格 + 网格导出 +
 * 3dm 导出都是 `reversible`。`cad.import_3dm` 是唯一 `irreversible`：旧文档
 * 被替换后 undo 回不去。
 *
 * **下载不进上下文**：网格/3dm 导出把字节交给注入的 `options.download`
 * （`index.js` 用与命令层同一个 `downloadFile` 落成 Blob + anchor），工具只回
 * `{filename, bytes}`，base64 不进入模型上下文——一份 STL 的 base64 就能把
 * 一个 8k 上下文塞满。
 *
 * **参数校验**：格式/布尔 op 用枚举（`MESH_BOOLEAN_OP_OPTIONS` /
 * `MESH_EXPORT_FORMATS`，与命令层同一份清单）；交换字节按解码后的长度限
 * 8 MB（与 server 的 `bytesBase64` 契约同一上限，超限零请求）。
 *
 * ## 阶段 4（P281）：网格编辑/切割/分析 + SDF 客户端树
 *
 * 工具表从 52 条扩到 77 条，**全部复用已有的真实实现**：
 *  - 网格编辑（6 条）：`meshSession.editObject`（weld/unweld/cleanup/normals/
 *    fillHoles/smooth），每次只写一次文档 = 一条 undo；统计与前后三角数来自
 *    内核返回，不补 0。
 *  - 网格切割/修剪/合并（3 条）：复用命令层同一条「预览 → 应用」通道
 *    （`previewSplit` / `previewTrim` / `previewJoin` + `applyEdit`）。预览不写
 *    文档；应用只写一次（split 产两个新对象替换原对象、join 产一个新对象替换
 *    全部输入、trim 更新原对象），失败清掉刚登记的预览、零写入。
 *  - 边线/边界（2 条）：`extractEdgesToDocument` 一条 undo 建多段线；
 *    `boundaryObject` 只读，只回计数与少量边下标，不把整份环数组塞进上下文。
 *  - 只读分析（4 条）：`analyzeObject` 的曲率/拔模角/统计/边；逐顶点/逐面
 *    `values` 与 `segments` 留给视口，工具只回 min/max/mean 与计数。
 *  - SDF（10 条）：`options.sdfSession`（`createGeoSdfSession`）的
 *    `addPrimitive` / `addCombine` / `applyTransform` / `setResolution` /
 *    `setBounds` / `select` / `remove` / `preview` / `toMesh`。**SDF 树是页面
 *    会话状态，不在几何文档 schema 里、没有 undo、刷新即丢**——这正是 P245
 *    已确认的边界；只有 `cad.sdf_to_mesh` 会写文档（一条 undo）。因此树编辑的
 *    impact 是 `reversible`（只改内存，可再建），`cad.sdf_delete` 是
 *    `irreversible`（会话内没有撤销栈，删掉只能重建）。转出的网格是 Dual
 *    Contouring 近似网格，不是 B-rep。
 *
 * ## 阶段 5（P280）：曲面历史编辑 / 多重曲面 / 块
 *
 * 工具表从 77 条扩到 97 条，新增三组，仍然只复用现有会话与纯函数：
 *  - 曲面历史编辑（7 条）：`geo-surface-commands.js` 的
 *    `buildJoinPayload` / `buildTrimCurvePayload` / `buildOffsetSurfacePayload` /
 *    `buildShellSurfacePayload` / `resolveTrimCutterPolygons` /
 *    `resolveNetworkSurfaceSpec` / `buildNetworkSurfacePayload`，加上
 *    `surfaceSession.chainSteps` + `brepSession.previewChain`（写文档前预览、
 *    失败零写入）。`cad.untrim_surface` 走 `session.remove`（来源曲面不动）。
 *    曲线网建面经注入的 `options.nativeSurfaceSession`（原生 sidecar），
 *    边圆角经 `brepSession.filletEdges`（native-only）；能力未握手时返回
 *    原文原因，不伪造结果。
 *  - 多重曲面（5 条写 + 1 条读）：`brepSession.snapshot/buildChain/extractFace/
 *    splitFaces/recaptureSnapshot` + `geo-polysurface-subobject.js` 的 payload
 *    构造与面组拆分。提取/炸开/分割都先在内核算出快照，再一次性写文档：
 *    提取走 `createBatch`，炸开/分割走 `script([create, delete])`，一条 undo。
 *  - 块（6 条写 + 1 条读）：`geo-session` 的 `explodeBlock` / `openBlockDefinition`
 *    / `saveBlockEdit` / `cancelBlockEdit`，创建块沿用命令层「同一脚本事务建
 *    定义 + 实例再删原对象」的规则，并按 `counters.block` 预测 id 对账。
 *
 * **impact 口径**：写文档的 17 条都是 `reversible`（一条 undo / 可再次翻转）；
 * `get_polysurface` / `list_blocks` 只读。没有新增 `irreversible`——块定义编辑
 * 的保存是一条 undo，曲线网/边圆角失败零写入。
 *
 * **不伪造数字/能力**：面积、面数、valid、volume 都来自内核或文档原文；
 * `network_surface` / `fillet_polysurface_edges` 在 wasm 或 native 能力未声明时
 * 直接把能力阻塞原因返回给模型（与命令 disabledReason 同一句），不发假请求。
 *
 * ## 阶段 6（P216 收尾）：三维标注
 *
 * 工具表从 111 条扩到 112 条，只新增 `cad.create_annotation`：
 *  - 文档层早已支持 4 种注释（`linear-dimension` / `text` / `leader` / `level`，
 *    `createAnnotation` + 写闸门），UI 也有命令，但 AI 侧 0 工具；这里只做
 *    参数分派，不复制校验：坐标端点在同一批里建点（试算 `pt-N`），注释引用
 *    这些 id，整批一条 undo。缺参/未知 kind 在客户端先给**稳定错误码**
 *    （`annotation-*`），几何/引用合法性仍由服务端写闸门原文拒绝。
 *  - 读回：`cad.list_objects` 对注释对象带关键字段（端点/锚点/文字/字高/偏移/
 *    精度），`cad.get_state` 的 `byKind` 给计数；这是三维侧没有 `query_entities`
 *    时的等价读法。
 *  - 改文字：`cad.update_objects` 的 patch 新增 `text`（整体替换，store 的
 *    `GeoObjectUpdatePatch.text` 早已存在、`UPDATE_FIELDS` 对 text/leader 也
 *    早白名单，此前只是工具层没暴露）。删除仍走 `cad.delete_objects`。
 *  - STEP 导入/导出**不提供** AI 工具：导入需要用户选本地文件、导出是字节流
 *    下载，二者都不是“一条 undo 的文档层写”，做法见 `docs/ai-tools/cad-geometry.md`
 *    的 9.3 节。
 */

import {
  MESH_BOOLEAN_OP_OPTIONS,
  MESH_EXPORT_FORMATS,
  buildIntersectionPointPayloads,
  buildJoinScriptActions,
  buildLoftPayload,
  buildPatchPayload,
  buildProjectPointPayload,
  buildSplitPayloads,
  buildSweepPayload,
  curveEditUnavailableReason,
  findCoincidentPoint,
  joinPolylines,
  joinUnavailableReason,
  projectToCurveTarget,
} from './geo-commands.js'
import {
  GEO_CURVE_KINDS,
  GEO_KERNEL_CURVE_KINDS,
  GEO_KIND_LABELS,
  blockDefinitionInstanceCount,
  blockDefinitionsIn,
  blockInstancesIn,
  decodeMeshGeometry,
  decodeMeshPolyGeometry,
  effectiveGeoStyle,
  findBlockDefinition,
  findObject as findGeoObject,
  isBlockDefinition,
  isBlockInstance,
  isMeshObject,
  isSurfaceObject,
  layerRows,
  meshStatsOf,
  surfaceArea,
} from './geo-model.js'
import {
  extractPolyMeshState,
  polyMeshCapabilitySummary,
  polyMeshExplodePlan,
  polyMeshExtrudePatch,
  polyMeshMergeFacesPatch,
} from './geo-mesh-poly-edit.js'
import { buildPolyMeshData } from './geo-mesh-poly.js'
import {
  polyMeshCollapseEdgePatch,
  polyMeshLoopCutPatch,
  polyMeshSplitFacePatch,
} from './geo-mesh-poly-m3.js'
import {
  curveCreateSpec,
  curvePrimitive,
  primitiveClosed,
} from './geo-curve-primitive.js'
import { arcPrimitiveFromPoints } from './geo-model.js'
import { brepSelectionReason } from './geo-brep-commands.js'
import {
  buildNurbsSurfaceFields,
  isNurbsSurfaceObject,
  movedPoles,
  nurbsSurfaceSummary,
} from './geo-nurbs-surface.js'
import { normalizeFaceIds } from './geo-brep-session.js'
import { MESH_FILL_MAX_EDGES, MESH_SMOOTH_METHODS } from './geo-mesh-session.js'
import {
  SDF_COMBINE_OPS,
  SDF_PRIMITIVE_KINDS,
  SDF_RESOLUTION_MAX,
  SDF_RESOLUTION_MIN,
  SDF_TRANSFORM_OPS,
} from './geo-sdf-model.js'
import {
  buildExtractedPolySurfacePayload,
  buildPolyEdgeSelectors,
  buildSplitPolySurfacePayload,
  checkPolySurfaceRebuild,
  splitFaceGroupsByEdges,
  splitFaceGroupsByFace,
} from './geo-polysurface-subobject.js'
import {
  SURFACE_TRIM_CURVE_KEEPS,
  buildJoinPayload,
  buildNetworkSurfacePayload,
  buildOffsetSurfacePayload,
  buildMatchSurfacePatch,
  buildPolySurfacePayload,
  buildSewPayload,
  buildShellSurfacePayload,
  buildTrimCurvePayload,
  matchSurfaceReport,
  resolveNetworkSurfaceSpec,
  resolveSurfaceMatchSpec,
  resolveTrimCutterPolygons,
  surfaceEditReason,
  surfaceBlendReason,
  surfaceMatchReason,
  surfaceHistoryReason,
  surfaceNetworkReason,
  surfacePolyBlendReason,
  surfacePolyFilletReason,
  surfacePolyRebuildReason,
  surfacePolySurfaceReason,
  surfacePolyUntrimReason,
  surfaceSplitReason,
  trimPlaneOf,
} from './geo-surface-commands.js'
import {
  buildCopyPayload,
  buildTransformPatches,
  selectionCenter,
} from './geo-transform.js'

/**
 * 参数：三维坐标。只声明形状；长度=3 与有限数由 handler 再判（ParamShape
 * 没有 `minItems`/`maxItems`，在 DSL 里硬塞一个近似字段只会制造两份真相）。
 */
const vec3 = (description) => ({
  type: 'array',
  items: { type: 'number' },
  description,
})

/**
 * `cad.create_line` 的端点参数：参数表按数组声明，但 handler 也接受已有点 id。
 *
 * ParamShape 没有 union 类型，而服务端契约（`GEO_AI_TOOLS`）确实允许
 * `start`/`end` 是 `[x,y,z]` 或 `pt-N`。这里保留数组声明（模型侧看到的是
 * 坐标，符合"让模型先建点"的推荐路径），再用 `acceptsId` 让本文件的校验器
 * 放行字符串；`argsJsonSchema` 不读这个扩展字段，投影仍是数组。
 */
const pointRef = (description) => ({
  type: 'array',
  items: { type: 'number' },
  acceptsId: true,
  description,
})

/**
 * 实体 id（B-rep 工具用）。
 *
 * 内核 body id 可能是字符串（`body-1`）或数字（导入 STEP 后的序号），而
 * ParamShape 没有 union：这里按 `string` 声明、用 `acceptsNumber` 让本文件的
 * 校验器放行有限数字（与 `pointRef` 的 `acceptsId` 同一处理思路）。
 */
const bodyRef = (description) => ({
  type: 'string',
  acceptsNumber: true,
  description,
})

/** 目标图层。 */
const layerRef = {
  type: 'string',
  description: '目标图层 id；缺省 = 当前图层。服务端只允许写入当前图层（见 handler 说明）。',
}

/** 网格对象 id（文档里的 `ms-*`，不是 B-rep 的 bodyId）。 */
const meshObjectIdRef = {
  type: 'string',
  required: true,
  description: '网格对象 id（ms-*，见 cad.list_objects）',
}

/** 切割/修剪平面：`{origin, normal}`（米；normal 非零）。 */
const meshPlaneRef = {  type: 'object',
  required: true,
  properties: {
    origin: { ...vec3('平面上一点 [x, y, z]（米）'), required: true },
    normal: { ...vec3('平面法向 [x, y, z]（非零向量）'), required: true },
  },
  description: '平面 {origin, normal}：origin 是平面上一点，normal 决定正/负侧',
}

/** 按闭合折线修剪时的边界（points 在平面内、closed=true）。 */
const meshBoundaryRef = {
  type: 'object',
  properties: {
    points: {
      type: 'array',
      items: { type: 'array', items: { type: 'number' } },
      required: true,
      description: '闭合折线顶点 [[x,y,z], …]（≥3 个，米）',
    },
    closed: { type: 'boolean', required: true, description: '必须为 true' },
  },
  description: '闭合边界折线 {points, closed:true}（按边界修剪模式用）',
}

/** 对象是否是普通记录（与注册表同口径）。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 对象是否是一条可引用的点定义。 */
function isPointObject(object) {
  return isRecord(object) && object.kind === 'point' && typeof object.id === 'string'
}

/**
 * 参数校验：缺必填、类型不对都变成问题清单。
 *
 * 只校验声明过的字段，未声明的键忽略——与 `bio-core` 的 `validateArgs`
 * 和注册表投影的 `additionalProperties: true` 同口径。
 */
function validateArgsShape(parameters, args) {
  if (!isRecord(args)) return ['参数必须是 JSON 对象']
  const issues = []
  for (const [key, spec] of Object.entries(parameters)) {
    const present = Object.hasOwn(args, key) && args[key] !== undefined
    if (!present) {
      if (spec.required === true) issues.push(`${key}：必填`)
      continue
    }
    validateSpec(key, args[key], spec, issues)
  }
  return issues
}

function validateSpec(path, value, spec, issues) {
  if (!isRecord(spec)) return
  switch (spec.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(`${path}：应为有限数字`)
      }
      return
    case 'string':
      // `acceptsNumber`：body id 可能是数字（ParamShape 无 union，见 bodyRef）。
      if (spec.acceptsNumber === true && typeof value === 'number' && Number.isFinite(value)) {
        return
      }
      if (typeof value !== 'string' || value.trim() === '') {
        issues.push(`${path}：应为非空字符串`)
      }
      return
    case 'boolean':
      if (typeof value !== 'boolean') issues.push(`${path}：应为布尔值`)
      return
    case 'array':
      // `acceptsId`：数组参数也接受已有点 id（ParamShape 无 union，见 pointRef）。
      if (spec.acceptsId === true && typeof value === 'string' && value !== '') return
      if (!Array.isArray(value)) {
        issues.push(`${path}：应为数组`)
        return
      }
      value.forEach((item, index) => validateSpec(`${path}[${index}]`, item, spec.items, issues))
      return
    case 'object': {
      if (!isRecord(value)) {
        issues.push(`${path}：应为对象`)
        return
      }
      const properties = isRecord(spec.properties) ? spec.properties : {}
      for (const [key, child] of Object.entries(properties)) {
        const present = Object.hasOwn(value, key) && value[key] !== undefined
        if (!present) {
          if (child.required === true) issues.push(`${path}.${key}：必填`)
          continue
        }
        validateSpec(`${path}.${key}`, value[key], child, issues)
      }
      return
    }
    default:
      return
  }
}

/** 成功结果。 */
function ok(value) {
  return { ok: true, value }
}

/** 失败结果；`issues` 只在“参数/语义可逐条修正”时给。 */
function fail(error, issues) {
  return issues === undefined || issues.length === 0
    ? { ok: false, error }
    : { ok: false, error, issues }
}

/** 读会话快照；没有会话/读失败都按“未就绪”处理，不抛给模型循环。 */
function stateOf(session) {
  if (session === null || session === undefined) return null
  if (typeof session.getState !== 'function') return null
  try {
    const state = session.getState()
    return isRecord(state) ? state : null
  } catch {
    return null
  }
}

/**
 * 取已加载的文档；没有就返回可操作错误。
 *
 * 写操作在 `geo-session` 里也会拒绝并给 `geo-not-loaded`，这里提前拦一次是为了
 * 让错误文案对模型更直接（“先打开/新建一份几何文档”），而不是一串英文码。
 */
function requireDocument(session) {
  const state = stateOf(session)
  if (state === null) {
    return { error: '几何会话尚未就绪：三维视口还在加载，请稍后重试。' }
  }
  if (state.loaded !== true || !isRecord(state.document)) {
    return { error: '几何文档尚未加载：请先打开或新建一份几何文档，再重试。' }
  }
  return { state, document: state.document }
}

/** 文档里的对象数组（坏文档按空数组，不抛）。 */
function objectsOf(document) {
  return Array.isArray(document.objects) ? document.objects : []
}

/**
 * 注释对象四族（与 bio-geo 的 `GeoAnnotationKind` 同一份清单）。
 *
 * 注释只存引用与标注参数（起点/终点/锚点/折线顶点/文字/字高/偏移/精度），
 * 不存渲染结果；因此列表读回这些字段就足以核对“建出来的是哪一种、引用了谁”。
 */
const ANNOTATION_KINDS = Object.freeze(['linear-dimension', 'text', 'leader', 'level'])

/** 注释对象的关键字段 → 列表摘要（只带文档里真实存在的字段，不补默认值）。 */
function annotationSummaryFields(object) {
  const fields = {}
  for (const key of [
    'start',
    'end',
    'points',
    'position',
    'point',
    'offset',
    'text',
    'textOverride',
    'height',
    'rotation',
    'precision',
  ]) {
    const value = object[key]
    if (value === undefined) continue
    fields[key] = Array.isArray(value) ? [...value] : value
  }
  return fields
}

/**
 * 对象摘要：id/kind/layerId + 可选名称。
 *
 * 刻意不回整份定义——列表工具要回答的是“有哪些 id 可以引用”，
 * 几何细节应当读文档本身，不占模型的上下文。注释对象是例外：它们没有几何
 * 可以“读文档细看”，关键字段（文字/端点/偏移/字高）就是全部语义，不带回来
 * 模型无法确认自己建的是什么；因此按 {@link ANNOTATION_KINDS} 回关键字段。
 */
function objectSummary(object, includeUserData = false) {
  const summary = {
    id: object.id,
    kind: object.kind,
    layerId: object.layerId,
  }
  const name = isRecord(object.style) && typeof object.style.name === 'string' ? object.style.name : ''
  if (name !== '') summary.name = name
  if (ANNOTATION_KINDS.includes(object.kind)) {
    Object.assign(summary, annotationSummaryFields(object))
  }
  // 块定义的名字是顶层 `name`（不是 style.name）：插入块要先按名字认出定义，
  // 列表里不带名字会让模型只能盲选 blk-N。
  if (isBlockDefinition(object) && typeof object.name === 'string' && object.name !== '') {
    summary.name = object.name
  }
  // 块实例必须带定义 id，否则“插入/炸开/编辑定义”之间没有可引用的关系。
  if (isBlockInstance(object) && typeof object.definitionId === 'string') {
    summary.definitionId = object.definitionId
  }
  // R5 元数据：列表默认只给布尔提示。`query_entities` 一类的结果可能上千条，
  // 每条带 userData 的 base64 会把上下文直接塞满；全量必须用 includeUserData
  // 显式请求（单对象详情工具则默认给全量）。
  if (hasUserMeta(object)) {
    summary.hasUserData = true
    if (includeUserData === true) {
      const userStrings = normalizedUserStrings(object.userStrings)
      if (userStrings !== undefined) summary.userStrings = userStrings
      const userData = normalizedUserData(object.userData)
      if (userData !== undefined) summary.userData = userData
    }
  }
  return summary
}

/* ─────────────────────── 对象级元数据（R5）─────────────────────── */

/** 对象 userStrings 的安全副本：只保留字符串值；空表返回 undefined。 */
function normalizedUserStrings(value) {
  if (!isRecord(value)) return undefined
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') continue
    result[key] = entry
  }
  return Object.keys(result).length === 0 ? undefined : result
}

/** 对象 userData 的安全副本：只保留有 pluginId 的条目；坏输入不伪造。 */
function normalizedUserData(value) {
  if (!Array.isArray(value)) return undefined
  const result = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.pluginId !== 'string' || entry.pluginId === '') continue
    const row = { pluginId: entry.pluginId }
    if (typeof entry.classId === 'string' && entry.classId !== '') row.classId = entry.classId
    if (typeof entry.className === 'string' && entry.className !== '') {
      row.className = entry.className
    }
    if (typeof entry.dataBase64 === 'string' && entry.dataBase64 !== '') {
      row.dataBase64 = entry.dataBase64
    }
    if (Number.isInteger(entry.archiveVersion)) row.archiveVersion = entry.archiveVersion
    result.push(row)
  }
  return result.length === 0 ? undefined : result
}

/** 对象是否带非空元数据（列表提示用）。 */
function hasUserMeta(object) {
  return (
    normalizedUserStrings(object?.userStrings) !== undefined ||
    normalizedUserData(object?.userData) !== undefined
  )
}

/**
 * 元数据 → 输出字段（单对象详情用）：`hasUserData` 恒给，全量按需。
 *
 * 与 `objectSummary` 不同，这里是“详情”路径（`cad.get_polysurface`），
 * 单条结果不会撑爆上下文，因此默认给全量。
 */
function userMetaFields(object) {
  const fields = { hasUserData: hasUserMeta(object) }
  if (fields.hasUserData !== true) return fields
  const userStrings = normalizedUserStrings(object.userStrings)
  if (userStrings !== undefined) fields.userStrings = userStrings
  const userData = normalizedUserData(object.userData)
  if (userData !== undefined) fields.userData = userData
  return fields
}

/** 文档里按 id 找对象。 */
function findObject(document, id) {
  return objectsOf(document).find((object) => isRecord(object) && object.id === id)
}

/** 地址文本：[x, y, z]；坏值原样 JSON。 */
function formatVec(value) {
  if (!Array.isArray(value) || value.length !== 3) return JSON.stringify(value)
  return `[${value.map((item) => (typeof item === 'number' ? item : String(item))).join(', ')}]`
}

/** 三维坐标：必须是 3 个有限数字。 */
function parseVec3(value) {
  if (!Array.isArray(value) || value.length !== 3) {
    return { error: `应为 [x, y, z] 三个数字，收到 ${formatVec(value)}` }
  }
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      return { error: `坐标必须是有限数字，收到 ${formatVec(value)}` }
    }
  }
  return { value: [value[0], value[1], value[2]] }
}

/** id 数组：非空、元素非空字符串。 */
function parseIds(value, field, label) {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `${field} 必须是非空的${label}数组。` }
  }
  for (const id of value) {
    if (typeof id !== 'string' || id.trim() === '') {
      return { error: `${field} 的每一项都必须是${label}字符串，收到 ${JSON.stringify(id)}。` }
    }
  }
  return { value: [...value] }
}

/**
 * 服务端写入只允许进入**当前图层**（`/api/geo/objects*` 明确拒绝 `layerId`）。
 *
 * 客户端工具的 `layerId` 参数因此只能“点名当前图层”；点名别的层时给可操作
 * 错误，而不是静默忽略——后者会让模型以为“建到了 A 层”，实际进了 B 层。
 */
function checkLayer(document, layerId) {
  if (layerId === undefined) return null
  const layers = Array.isArray(document.layers) ? document.layers : []
  const layer = layers.find((entry) => isRecord(entry) && entry.id === layerId)
  if (layer === undefined) {
    const available = layers
      .filter((entry) => isRecord(entry) && typeof entry.id === 'string')
      .map((entry) => entry.id)
      .join('、')
    return `图层 ${layerId} 不存在；可用图层：${available === '' ? '（无）' : available}。`
  }
  const currentId =
    typeof document.currentLayerId === 'string' && document.currentLayerId !== ''
      ? document.currentLayerId
      : null
  if (currentId !== null && layerId !== currentId) {
    return (
      `服务端契约规定新对象一律进入当前图层（${currentId}），不能直接写入 ${layerId}；` +
      `请先切换当前图层，或不传 layerId。`
    )
  }
  return null
}

/* ───────────────────────── 批量创建时的 id 试算 ───────────────────────── */

/**
 * 各 kind 的 id 前缀与计数器字段（与 `bio-geo/src/query.ts` 的
 * `ID_PREFIX`/`COUNTER_FIELD` 同一套规则，只列本文件用得到的 kind）。
 */
const ID_RULES = Object.freeze({
  point: { prefix: 'pt', field: 'point' },
  line: { prefix: 'cv', field: 'curve' },
  circle: { prefix: 'cv', field: 'curve' },
  arc: { prefix: 'cv', field: 'curve' },
  ellipse: { prefix: 'cv', field: 'curve' },
  spline: { prefix: 'cv', field: 'curve' },
  'planar-surface': { prefix: 'sf', field: 'surface' },
  'extrude-surface': { prefix: 'sf', field: 'surface' },
  'revolve-surface': { prefix: 'sf', field: 'surface' },
  'loft-surface': { prefix: 'sf', field: 'surface' },
  'sweep-surface': { prefix: 'sf', field: 'surface' },
  'patch-surface': { prefix: 'sf', field: 'surface' },
  'nurbs-surface': { prefix: 'sf', field: 'surface' },
  // 注释四族共用 `an-` 前缀与 `counters.annotation`（见 bio-geo types）。
  'linear-dimension': { prefix: 'an', field: 'annotation' },
  text: { prefix: 'an', field: 'annotation' },
  leader: { prefix: 'an', field: 'annotation' },
  level: { prefix: 'an', field: 'annotation' },
})

/** 文档计数器副本；缺字段按 0（坏文档也不让试算崩）。 */
function countersOf(document) {
  const counters = isRecord(document.counters) ? document.counters : {}
  return {
    point: Number.isInteger(counters.point) && counters.point >= 0 ? counters.point : 0,
    curve: Number.isInteger(counters.curve) && counters.curve >= 0 ? counters.curve : 0,
    surface: Number.isInteger(counters.surface) && counters.surface >= 0 ? counters.surface : 0,
    mesh: Number.isInteger(counters.mesh) && counters.mesh >= 0 ? counters.mesh : 0,
    // 注释对象有独立计数器（四族共用），试算 `an-N` 时必须一起推进。
    annotation:
      Number.isInteger(counters.annotation) && counters.annotation >= 0 ? counters.annotation : 0,
    layer: Number.isInteger(counters.layer) && counters.layer >= 0 ? counters.layer : 0,
  }
}

/** 造一个“按批内顺序试算 id”的规划器（与服务端 `aiIdPlanner` 同规则）。 */
function createIdPlanner(document) {
  const counters = countersOf(document)
  return {
    reserve(kind) {
      const rule = ID_RULES[kind]
      counters[rule.field] += 1
      return `${rule.prefix}-${counters[rule.field]}`
    },
  }
}

/* ───────────────────────────── 各工具的执行体 ───────────────────────────── */

/** 写操作共用的返回摘要：新建 id + 版本/历史（不回整份文档）。 */
function changeValue(document, history, ids, extra) {
  const value = {
    ids,
    created: ids.length,
    history: isRecord(history) ? { ...history } : { canUndo: false, canRedo: false, depth: 0 },
    ...(extra === undefined ? {} : extra),
  }
  // 版本只在真的读到时才写：凭空补一个 undefined 字段会让“没有文档”和
  // “版本未知”在序列化后长得一样。
  if (isRecord(document) && document.version !== undefined) value.version = document.version
  return value
}

/** 服务端失败 → 原文透传（`geo-session` 的 `message` 已经是可读中文）。 */
function passthrough(result) {
  return fail(typeof result.message === 'string' && result.message !== '' ? result.message : '几何请求失败。')
}

function getState(session, args = {}) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { state, document } = loaded
  const byKind = {}
  let objectsWithUserData = 0
  for (const object of objectsOf(document)) {
    if (!isRecord(object) || typeof object.kind !== 'string') continue
    byKind[object.kind] = (byKind[object.kind] ?? 0) + 1
    if (hasUserMeta(object)) objectsWithUserData += 1
  }
  // 文档级元数据（R5）：默认只给一个布尔提示；全量必须 includeUserData:true。
  const documentUserStrings = normalizedUserStrings(document.userStrings)
  const documentUserData = normalizedUserData(document.userData)
  const hasDocumentUserData =
    documentUserStrings !== undefined || documentUserData !== undefined
  const layers = (Array.isArray(document.layers) ? document.layers : [])
    .filter((layer) => isRecord(layer) && typeof layer.id === 'string')
    .map((layer) => ({
      id: layer.id,
      name: typeof layer.name === 'string' ? layer.name : '',
      visible: layer.visible !== false,
      locked: layer.locked === true,
      order: Number.isInteger(layer.order) ? layer.order : 0,
    }))
  const value = {
    loaded: true,
    version: document.version,
    units: document.units,
    objectCount: objectsOf(document).length,
    // R5：只给“有多少对象带元数据”的计数；具体键值与二进制走
    // cad.list_objects(includeUserData:true) 或 cad.get_polysurface。
    objectsWithUserData,
    // 文档级元数据：默认只有布尔提示，全量由 includeUserData 显式请求。
    hasDocumentUserData,
    byKind,
    layers,
    currentLayerId:
      typeof document.currentLayerId === 'string' ? document.currentLayerId : null,
    selectedIds: Array.isArray(state.selectedIds) ? [...state.selectedIds] : [],
    selectedId:
      typeof state.selectedId === 'string'
        ? state.selectedId
        : Array.isArray(state.selectedIds) && state.selectedIds.length > 0
          ? state.selectedIds[0]
          : null,
    history: isRecord(state.history) ? { ...state.history } : { canUndo: false, canRedo: false, depth: 0 },
  }
  if (args.includeUserData === true) {
    if (documentUserStrings !== undefined) value.documentUserStrings = documentUserStrings
    if (documentUserData !== undefined) value.documentUserData = documentUserData
  }
  return ok(value)
}

function listObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const kind = args.kind
  if (kind !== undefined) {
    // 用静态 kind 清单而不是“当前文档里出现过的 kind”：空文档里按 point 过滤
    // 应当返回 count=0，而不是“类型不存在”这种误导性错误（与服务端
    // `aiListObjects` 的 GEO_OBJECT_KINDS 同口径）。
    const known = Object.keys(GEO_KIND_LABELS)
    if (typeof kind !== 'string' || !known.includes(kind)) {
      return fail(
        `kind=${JSON.stringify(kind)} 不是已知对象类型；可用类型：${known.join('、')}。`,
      )
    }
  }
  const includeUserData = args.includeUserData === true
  const objects = objectsOf(document)
    .filter((object) => isRecord(object) && (kind === undefined || object.kind === kind))
    .map((object) => objectSummary(object, includeUserData))
  return ok({ count: objects.length, objects })
}

function readSelection(session, selectionGetter, includeUserData = false) {
  const state = stateOf(session)
  const selected = typeof selectionGetter === 'function' ? selectionGetter() : state?.selectedIds
  const ids = Array.isArray(selected)
    ? selected.filter((id) => typeof id === 'string' && id !== '')
    : []
  const document = isRecord(state?.document) ? state.document : null
  const objects =
    document === null
      ? []
      : ids
          .map((id) => findObject(document, id))
          .filter((object) => object !== undefined)
          .map((object) => objectSummary(object, includeUserData === true))
  return ok({ count: ids.length, ids: [...ids], objects })
}

async function createPoint(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const point = parseVec3(args.point)
  if (point.error !== undefined) return fail(`point ${point.error}。`, ['point：应为 [x, y, z]'])
  const layerIssue = checkLayer(loaded.document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const result = await session.createBatch([{ kind: 'point', point: point.value }])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.ids ?? []))
}

async function createLine(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const startIsId = typeof args.start === 'string' && args.start !== ''
  const endIsId = typeof args.end === 'string' && args.end !== ''
  // 两个端点必须同形（都坐标或都 id）：混着传时“哪一端是坐标”没有唯一解释，
  // 与服务端 `aiCreateLine` 同口径，直接给可操作错误。
  if (startIsId !== endIsId) {
    return fail(
      'start/end 必须同时是坐标 [x,y,z]，或同时是已有点 id（如 pt-1）；不能一端坐标一端 id。',
      ['start/end：形状不一致'],
    )
  }

  if (startIsId && endIsId) {
    const ids = [args.start, args.end]
    for (const id of ids) {
      const object = findObject(document, id)
      if (object === undefined) {
        return fail(`端点引用的对象 ${id} 不存在；请先创建点，或直接传坐标。`, [
          `start/end：${id} 不存在`,
        ])
      }
      if (!isPointObject(object)) {
        return fail(`端点引用的 ${id} 是 ${object.kind}，不是点对象。`, [
          `start/end：${id} 不是点`,
        ])
      }
    }
    // P231：曲线自带坐标，客户端先把点 id 解析成坐标再提交，不新建点引用。
    const startCoordinates = pointCoordinatesOf(document, args.start)
    const endCoordinates = pointCoordinatesOf(document, args.end)
    if (startCoordinates === undefined || endCoordinates === undefined) {
      return fail('端点引用的点坐标非法；请先修复点对象，或直接传坐标。', [
        'start/end：点坐标非法',
      ])
    }
    const result = await session.create(
      curveCreateSpec({ kind: 'line', start: startCoordinates, end: endCoordinates }),
    )
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
  }

  const start = parseVec3(args.start)
  if (start.error !== undefined) return fail(`start ${start.error}。`, ['start：应为 [x, y, z]'])
  const end = parseVec3(args.end)
  if (end.error !== undefined) return fail(`end ${end.error}。`, ['end：应为 [x, y, z]'])

  // v3：直接把两个端点坐标写进直线，不再为端点创建 point 对象。
  const result = await session.create(
    curveCreateSpec({ kind: 'line', start: start.value, end: end.value }),
  )
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

async function createCircle(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const center = parseVec3(args.center)
  if (center.error !== undefined) return fail(`center ${center.error}。`, ['center：应为 [x, y, z]'])
  const radius = args.radius
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    return fail(`radius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(radius)}。`, [
      'radius：应 > 0',
    ])
  }
  let normal = [0, 0, 1]
  if (args.normal !== undefined) {
    const parsed = parseVec3(args.normal)
    if (parsed.error !== undefined) return fail(`normal ${parsed.error}。`, ['normal：应为 [x, y, z]'])
    // 零向量没有平面方向；服务端会以校验失败拒绝，这里给出更直白的错误。
    if (parsed.value.every((item) => item === 0)) {
      return fail('normal 不能是零向量 [0, 0, 0]；缺省为 [0, 0, 1]。', ['normal：不能为零向量'])
    }
    normal = parsed.value
  }

  // v3：圆心坐标直接写进圆，不再创建圆心 point。
  const result = await session.create(curveCreateSpec({ kind: 'circle', center: center.value, normal, radius }))
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

async function createSpline(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layerIssue = checkLayer(document, args.layerId)
  if (layerIssue !== null) return fail(layerIssue, ['layerId：不是当前图层'])

  const points = []
  const issues = []
  args.fitPoints.forEach((value, index) => {
    const parsed = parseVec3(value)
    if (parsed.error !== undefined) issues.push(`fitPoints[${index}]：${parsed.error}`)
    else points.push(parsed.value)
  })
  if (issues.length > 0) {
    return fail(`fitPoints 有 ${issues.length} 个坐标不合法：${issues.join('；')}。`, issues)
  }
  if (points.length < 2) {
    return fail('fitPoints 至少需要 2 个坐标，才能定义一条样条。', ['fitPoints：至少 2 个点'])
  }

  // v3：拟合点坐标直接写进样条，不再创建控制点对象。
  const result = await session.create(
    curveCreateSpec({ kind: 'spline', fitPoints: points, closed: args.closed === true }),
  )
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

/* ───────────────────── 三维标注（P216 文档层，阶段 5 补齐） ───────────────────── */

/** 四族标注的中文名（错误文案与提示共用）。 */
const ANNOTATION_KIND_LABELS = Object.freeze({
  'linear-dimension': '线性尺寸',
  text: '文字',
  leader: '引线',
  level: '标高',
})

/** 文字/引线文本长度上限（与 bio-geo `GEO_ANNOTATION_MAX_TEXT_LENGTH` 同值）。 */
const ANNOTATION_MAX_TEXT_LENGTH = 512

/**
 * 标注失败：与其它工具的 `{ok:false,error,issues}` 同形，另带稳定 `code`。
 *
 * 任务书要求“缺 text / 未知 kind / 缺端点”各自有可判定的错误码；如果只在
 * 一句中文里描述，调用方与测试都只能靠子串猜。`code` 同时写进 `error` 前缀，
 * 模型看文本、脚本看字段，两边是同一份事实。
 */
function annotationFail(code, message, issues) {
  return {
    ...fail(`${code}：${message}`, issues),
    code,
  }
}

/** 单条注释点引用：坐标 → 同批新建点（试算 id）；点 id → 校验后引用。 */
function annotationPointRef(document, planner, value, field) {
  if (typeof value === 'string' && value !== '') {
    const object = findObject(document, value)
    if (object === undefined) {
      return { error: `${field}：引用的点 ${value} 不存在` }
    }
    if (!isPointObject(object)) {
      return { error: `${field}：${value} 是 ${object.kind}，不是点对象` }
    }
    return { id: value, payload: null }
  }
  const parsed = parseVec3(value)
  if (parsed.error !== undefined) return { error: `${field}：${parsed.error}` }
  return {
    id: planner.reserve('point'),
    payload: { kind: 'point', point: parsed.value },
  }
}

/** 标注文字：非空、≤512 字符（与写闸门同一上限）；首尾空格裁掉、内部保留。 */
function annotationTextOf(value) {
  if (typeof value !== 'string') {
    return {
      failure: annotationFail(
        'annotation-text-missing',
        '缺少 text（标注文字）；文字/引线必须有非空文字。',
        ['text：必填'],
      ),
    }
  }
  const text = value.trim()
  if (text === '') {
    return {
      failure: annotationFail(
        'annotation-text-missing',
        'text 不能为空；文字/引线必须有非空文字（要删除标注请用 cad.delete_objects）。',
        ['text：不能为空'],
      ),
    }
  }
  if (text.length > ANNOTATION_MAX_TEXT_LENGTH) {
    return {
      failure: annotationFail(
        'annotation-text-too-long',
        `text 超过 ${ANNOTATION_MAX_TEXT_LENGTH} 字符（当前 ${text.length} 个）。`,
        [`text：≤ ${ANNOTATION_MAX_TEXT_LENGTH} 字符`],
      ),
    }
  }
  return { value: text }
}

/** 字高：缺省 0.25 m（与「文字/引线」对话框同一默认值）；给了必须 > 0。 */
function annotationHeightOf(value) {
  if (value === undefined) return { value: 0.25 }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return {
      failure: annotationFail(
        'annotation-height-invalid',
        `height 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(value)}。`,
        ['height：应 > 0'],
      ),
    }
  }
  return { value }
}

/**
 * `cad.create_annotation`：按 kind 组装一条注释 + 同批新建缺坐标的引用点。
 *
 * 语义全部落在文档层已有的 `POST /api/geo/objects/batch` 上（`store.
 * createObjects` 顺序建、批内可互相引用）：坐标端点先建点、注释再引用试算 id，
 * 整批一条 undo。半径/字高/精度等“参数”不在客户端算，交给写闸门校验；
 * 这里只拦三类**形状错误**，并给稳定错误码。
 */
async function createAnnotation(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded

  const kind = args.kind
  if (typeof kind !== 'string' || !ANNOTATION_KINDS.includes(kind)) {
    const available = ANNOTATION_KINDS.map(
      (item) => `${item}（${ANNOTATION_KIND_LABELS[item]}）`,
    ).join('、')
    return annotationFail(
      'annotation-kind-unknown',
      `未知的标注 kind=${JSON.stringify(kind)}；可用：${available}。`,
      ['kind：未知标注类型'],
    )
  }

  const planner = createIdPlanner(document)
  const pointPayloads = []

  /** 取一个点引用；缺参/坏引用转成带 code 的失败结果。 */
  const pointOf = (value, field, missingCode, missingLabel) => {
    if (value === undefined) {
      return {
        failure: annotationFail(
          missingCode,
          `缺少 ${field}（${missingLabel}）。`,
          [`${field}：必填`],
        ),
      }
    }
    const ref = annotationPointRef(document, planner, value, field)
    if (ref.error !== undefined) {
      return {
        failure: annotationFail('annotation-point-invalid', `${ref.error}。`, [
          `${field}：点引用不合法`,
        ]),
      }
    }
    if (ref.payload !== null) pointPayloads.push(ref.payload)
    return { id: ref.id }
  }

  let payload
  if (kind === 'linear-dimension') {
    const start = pointOf(
      args.start,
      'start',
      'annotation-endpoints-missing',
      '测量起点坐标或点 id',
    )
    if (start.failure !== undefined) return start.failure
    const end = pointOf(
      args.end,
      'end',
      'annotation-endpoints-missing',
      '测量终点坐标或点 id',
    )
    if (end.failure !== undefined) return end.failure
    let offset = [0, 0, 0.5]
    if (args.offset !== undefined) {
      const parsed = parseVec3(args.offset)
      if (parsed.error !== undefined) {
        return annotationFail('annotation-offset-invalid', `offset ${parsed.error}。`, [
          'offset：应为 [x, y, z]',
        ])
      }
      offset = parsed.value
    }
    payload = { kind, start: start.id, end: end.id, offset }
  } else if (kind === 'text') {
    const position = pointOf(
      args.position,
      'position',
      'annotation-position-missing',
      '文字锚点坐标或点 id',
    )
    if (position.failure !== undefined) return position.failure
    const text = annotationTextOf(args.text)
    if (text.failure !== undefined) return text.failure
    const height = annotationHeightOf(args.height)
    if (height.failure !== undefined) return height.failure
    payload = { kind, position: position.id, text: text.value, height: height.value }
    if (args.rotation !== undefined) {
      if (typeof args.rotation !== 'number' || !Number.isFinite(args.rotation)) {
        return annotationFail('annotation-rotation-invalid', 'rotation 必须是有限数字（度）。', [
          'rotation：应为有限数字',
        ])
      }
      // 与其它三维工具一致：参数用度，文档存弧度。
      payload.rotation = (args.rotation * Math.PI) / 180
    }
  } else if (kind === 'leader') {
    if (args.points === undefined) {
      return annotationFail('annotation-points-missing', '引线缺少 points（≥2 个顶点）。', [
        'points：必填',
      ])
    }
    if (!Array.isArray(args.points) || args.points.length < 2) {
      const count = Array.isArray(args.points) ? args.points.length : 0
      return annotationFail(
        'annotation-points-missing',
        `引线 points 至少需要 2 个顶点（当前 ${count} 个）。`,
        ['points：至少 2 个'],
      )
    }
    const ids = []
    for (let index = 0; index < args.points.length; index += 1) {
      const point = pointOf(
        args.points[index],
        `points[${index}]`,
        'annotation-points-missing',
        '引线顶点坐标或点 id',
      )
      if (point.failure !== undefined) return point.failure
      ids.push(point.id)
    }
    if (new Set(ids).size !== ids.length) {
      return annotationFail('annotation-points-duplicate', '引线顶点不能重复引用同一个点。', [
        'points：id 重复',
      ])
    }
    const text = annotationTextOf(args.text)
    if (text.failure !== undefined) return text.failure
    const height = annotationHeightOf(args.height)
    if (height.failure !== undefined) return height.failure
    payload = { kind, points: ids, text: text.value, height: height.value }
  } else {
    // level：锚点 + 可选覆盖文字（文档字段名是 textOverride）。
    const position = pointOf(
      args.position,
      'position',
      'annotation-position-missing',
      '标高锚点坐标或点 id',
    )
    if (position.failure !== undefined) return position.failure
    payload = { kind, point: position.id }
    if (args.text !== undefined) {
      const text = annotationTextOf(args.text)
      if (text.failure !== undefined) return text.failure
      payload.textOverride = text.value
    }
  }

  // 注释 id 与点 id 来自不同计数器：先试算注释 id 仅用于“响应缺 ids 时兜底”。
  const fallbackId = planner.reserve(kind)
  const result = await session.createBatch([...pointPayloads, payload])
  if (result?.ok !== true) return passthrough(result ?? {})
  const ids = Array.isArray(result.ids)
    ? result.ids.filter((id) => typeof id === 'string' && id !== '')
    : []
  const annotationId = ids.length > 0 ? ids.at(-1) : fallbackId
  return ok(
    changeValue(result.document, result.history, ids, {
      annotationId,
      kind,
      createdPoints: pointPayloads.length,
    }),
  )
}

async function createExtrudeSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded

  // v4：profile 可以是闭合曲线 id；旧点 id 数组仍接受（服务端转曲线）。
  let profileRef
  if (typeof args.profile === 'string') {
    const parsed = parseCurveRef(document, args.profile, 'profile', { closed: true })
    if (parsed.error !== undefined) return fail(parsed.error, parsed.issues)
    profileRef = parsed.id
  } else {
    const profile = parseIds(args.profile, 'profile', '点 id')
    if (profile.error !== undefined) return fail(profile.error, ['profile：应为曲线 id 或点 id 数组'])
    if (profile.value.length < 3) {
      return fail('profile 至少需要 3 个点 id（闭合轮廓），当前只有 ' + `${profile.value.length} 个。`, [
        'profile：至少 3 个点',
      ])
    }
    if (new Set(profile.value).size !== profile.value.length) {
      return fail('profile 里的点 id 有重复；闭合轮廓的点必须互不重复。', ['profile：id 重复'])
    }
    const issues = []
    for (const id of profile.value) {
      const object = findObject(document, id)
      if (object === undefined) issues.push(`profile：引用的对象 ${id} 不存在`)
      else if (!isPointObject(object)) issues.push(`profile：${id} 是 ${object.kind}，不是点对象`)
    }
    if (issues.length > 0) return fail(`${issues.join('；')}。请先创建这些点，再建拉伸面。`, issues)
    profileRef = profile.value
  }

  const vector = parseVec3(args.vector)
  if (vector.error !== undefined) {
    return fail(`vector ${vector.error}。`, ['vector：应为 [x, y, z]'])
  }
  if (vector.value.every((item) => item === 0)) {
    return fail('vector 不能是零向量 [0, 0, 0]；拉伸方向与长度都由它表达。', [
      'vector：不能为零向量',
    ])
  }

  const result = await session.create({
    kind: 'extrude-surface',
    profile: profileRef,
    vector: vector.value,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

/**
 * 删除对象（`impact: 'irreversible'`）。
 *
 * handler **看不到** `execution.confirmed`——注册表只把 args 交给 handler，
 * 确认闸门在注册表/AI agent：`impact: 'irreversible'` 的调用未带
 * `{ confirmed: true }` 时注册表直接拒绝，问过用户后才重试到这里。
 * 因此这里只管删，并把服务端结果（含被引用 409 的原文）透传。
 *
 * 走 `session.script([{op:'delete', ids}])` 而不是逐个 `remove`：整批一条 undo，
 * 且同一批内互相引用（点+线）可以一起删，不会被“仍被引用”误挡。
 */
async function deleteObjects(session, notify, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])

  const result = await session.script([{ op: 'delete', ids: ids.value }])
  if (result?.ok !== true) return passthrough(result ?? {})
  const action = Array.isArray(result.results) ? result.results[0] : undefined
  const deleted =
    isRecord(action) && Array.isArray(action.ids) && action.ids.length > 0
      ? action.ids
      : ids.value
  notify?.(`已删除 ${deleted.length} 个几何对象。`, 'info')
  const value = {
    deleted,
    count: deleted.length,
    history: isRecord(result.history) ? { ...result.history } : { canUndo: false, canRedo: false, depth: 0 },
  }
  if (isRecord(result.document) && result.document.version !== undefined) {
    value.version = result.document.version
  }
  return ok(value)
}

async function runScript(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (args.actions.length === 0) {
    return fail('actions 不能是空数组；脚本至少需要一个 create/update/delete 动作。', [
      'actions：至少 1 个动作',
    ])
  }
  const result = await session.script(args.actions)
  if (result?.ok !== true) return passthrough(result ?? {})
  const value = {
    ids: Array.isArray(result.ids) ? [...result.ids] : [],
    results: Array.isArray(result.results) ? result.results : [],
    history: isRecord(result.history) ? { ...result.history } : { canUndo: false, canRedo: false, depth: 0 },
  }
  if (isRecord(result.document) && result.document.version !== undefined) {
    value.version = result.document.version
  }
  return ok(value)
}

/* ───────────────────── 阶段 1：曲线编辑 / 变换 / 图层（P194） ───────────────────── */

/** 会话快照里的历史；没有会话/坏快照时给空历史（与 `geo-session` 同形）。 */
function currentHistory(session) {
  const state = stateOf(session)
  return isRecord(state?.history)
    ? { ...state.history }
    : { canUndo: false, canRedo: false, depth: 0 }
}

/** 曲线点入参（旧点 id 或 Vec3）→ 坐标；解析不到返回 undefined。 */
function pointCoordinatesOf(document, value) {
  if (Array.isArray(value)) return parseVec3(value).value
  const object = findObject(document, value)
  if (object === undefined || !isPointObject(object)) return undefined
  return Array.isArray(object.point) ? parseVec3(object.point).value : undefined
}

/**
 * 把“按 id 点名”的一组对象拼成一次选择快照，交给命令层同一份可用性判定。
 *
 * 曲线编辑 / 变换的 UI 命令都以“当前选择”为输入；AI 工具按 id 点名。临时拼
 * 快照而不是复制一套 kind/锁定/内核判断，保证“AI 能不能做”与“按钮能不能点”
 * 不会给出两种答案。快照只读，不写回会话。
 */
function selectionState(document, ids) {
  return {
    loaded: true,
    busy: false,
    document,
    selectedIds: [...ids],
    selectedId: ids[0] ?? null,
    selectedLayerId: null,
  }
}

/** 按 id 找对象；找不到给可操作错误，不伪造。 */
function requireObject(document, id) {
  const object = findGeoObject(document, id)
  if (object === undefined) {
    return { error: `未找到几何对象 ${id}；请先用 cad.list_objects 查看可用 id。` }
  }
  return { object }
}

/**
 * 曲线编辑目标：存在性 + 命令层可用性（是否曲线、是否锁定、能否进内核）。
 *
 * `mode` 与 `curveEditUnavailableReason` 同口径：'offset' / 'trim' / 'split' /
 * 'intersect'。offset 还会检查基础曲线是不是圆/弧/椭圆（样条不支持）。
 */
function requireCurveTarget(document, id, mode) {
  const found = requireObject(document, id)
  if (found.error !== undefined) return found
  const reason = curveEditUnavailableReason(selectionState(document, [id]), 1, mode)
  return reason === null ? found : { error: reason }
}

/** 三点弧：坐标与点 id 两种形式不能混用（与 cad.create_line 同口径）。 */
async function createArc(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const fields = ['start', 'through', 'end']
  const forms = fields.map((field) =>
    typeof args[field] === 'string' && args[field] !== '' ? 'id' : 'point',
  )
  if (new Set(forms).size !== 1) {
    return fail(
      'start/through/end 必须同时是坐标 [x,y,z]，或同时是已有点 id（如 pt-1）；不能混用。',
      ['start/through/end：形状不一致'],
    )
  }

  if (forms[0] === 'id') {
    const ids = fields.map((field) => args[field])
    const issues = []
    for (const id of ids) {
      const found = requireObject(document, id)
      if (found.error !== undefined) issues.push(found.error)
      else if (!isPointObject(found.object)) {
        issues.push(`引用的 ${id} 是 ${found.object.kind}，不是点对象。`)
      }
    }
    if (issues.length > 0) return fail(`${issues.join('；')}请先创建这三个点。`, issues)
    const coordinates = ids.map((id) => pointCoordinatesOf(document, id))
    if (coordinates.some((point) => point === undefined)) {
      return fail('三点弧引用的点坐标非法；请先修复点对象，或直接传坐标。', ['start/through/end：点坐标非法'])
    }
    const arcPrimitive = arcPrimitiveFromPoints(
      coordinates[0],
      coordinates[1],
      coordinates[2],
    )
    if (arcPrimitive === undefined) {
      return fail('三点共线或重合，无法确定弧；请换一个经过点。', ['start/through/end：退化'])
    }
    const result = await session.create(curveCreateSpec(arcPrimitive))
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(
      changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]),
    )
  }

  const points = []
  const issues = []
  fields.forEach((field, index) => {
    const parsed = parseVec3(args[field])
    if (parsed.error !== undefined) issues.push(`${field}：${parsed.error}`)
    else points[index] = parsed.value
  })
  if (issues.length > 0) return fail(`三点弧的坐标不合法：${issues.join('；')}。`, issues)

  // v3：三点坐标直接写进弧，不再创建点对象。
  const arcPrimitive = arcPrimitiveFromPoints(points[0], points[1], points[2])
  if (arcPrimitive === undefined) {
    return fail('三点共线或重合，无法确定弧；请换一个经过点。', ['start/through/end：退化'])
  }
  const result = await session.create(curveCreateSpec(arcPrimitive))
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

/** 椭圆：中心坐标会自动建点；rotation 输入用度，文档/服务端存弧度。 */
async function createEllipse(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded

  const majorRadius = args.majorRadius
  const minorRadius = args.minorRadius
  if (typeof majorRadius !== 'number' || !Number.isFinite(majorRadius) || majorRadius <= 0) {
    return fail(`majorRadius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(majorRadius)}。`, [
      'majorRadius：应 > 0',
    ])
  }
  if (typeof minorRadius !== 'number' || !Number.isFinite(minorRadius) || minorRadius <= 0) {
    return fail(`minorRadius 必须是大于 0 的有限数字（米），收到 ${JSON.stringify(minorRadius)}。`, [
      'minorRadius：应 > 0',
    ])
  }
  // 与「创建椭圆」对话框、服务端校验同一口径：长短轴写反了在客户端先拦下。
  if (majorRadius < minorRadius) {
    return fail('majorRadius 必须大于等于 minorRadius（长短轴写反了）。', [
      'majorRadius：应 ≥ minorRadius',
    ])
  }

  let normal = [0, 0, 1]
  if (args.normal !== undefined) {
    const parsed = parseVec3(args.normal)
    if (parsed.error !== undefined) return fail(`normal ${parsed.error}。`, ['normal：应为 [x, y, z]'])
    if (parsed.value.every((item) => item === 0)) {
      return fail('normal 不能是零向量 [0, 0, 0]；缺省为 [0, 0, 1]。', ['normal：不能为零向量'])
    }
    normal = parsed.value
  }
  let rotation = 0
  if (args.rotation !== undefined) {
    if (typeof args.rotation !== 'number' || !Number.isFinite(args.rotation)) {
      return fail(`rotation 必须是有限数字（度），收到 ${JSON.stringify(args.rotation)}。`, [
        'rotation：应为有限数字',
      ])
    }
    rotation = (args.rotation * Math.PI) / 180
  }

  const centerIsId = typeof args.center === 'string' && args.center !== ''
  if (centerIsId) {
    const found = requireObject(document, args.center)
    if (found.error !== undefined) return fail(found.error, ['center：引用的点不存在'])
    if (!isPointObject(found.object)) {
      return fail(`center 引用的 ${args.center} 是 ${found.object.kind}，不是点对象。`, [
        'center：不是点',
      ])
    }
    const centerCoordinates = pointCoordinatesOf(document, args.center)
    if (centerCoordinates === undefined) {
      return fail('center 引用的点坐标非法；请先修复点对象，或直接传坐标。', ['center：点坐标非法'])
    }
    const result = await session.create(
      curveCreateSpec({
        kind: 'ellipse',
        center: centerCoordinates,
        normal,
        majorRadius,
        minorRadius,
        rotation,
      }),
    )
    if (result?.ok !== true) return passthrough(result ?? {})
    return ok(
      changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]),
    )
  }

  const center = parseVec3(args.center)
  if (center.error !== undefined) return fail(`center ${center.error}。`, ['center：应为 [x, y, z]'])
  // v3：中心坐标直接写进椭圆，不再创建圆心 point。
  const result = await session.create(
    curveCreateSpec({
      kind: 'ellipse',
      center: center.value,
      normal,
      majorRadius,
      minorRadius,
      rotation,
    }),
  )
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(changeValue(result.document, result.history, result.id === undefined ? [] : [result.id]))
}

/** 偏移圆/弧/椭圆（含其修剪/偏移结果）；样条/直线/折线不支持。 */
async function offsetCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'offset')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能偏移`])
  const distance = args.distance
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) {
    return fail(`distance 必须是非零有限数字（米，正=外扩、负=内缩），收到 ${JSON.stringify(distance)}。`, [
      'distance：应非零',
    ])
  }
  const result = await session.create({
    kind: 'offset-curve',
    source: args.id,
    distance,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      source: args.id,
      distance,
    }),
  )
}

/** 修剪曲线：归一化区间 0..1，start < end；源曲线不被修改。 */
async function trimCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'trim')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能修剪`])

  const start = args.start
  const end = args.end
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > 1) {
    return fail(`start 必须是 0..1 的归一化参数（0 是曲线起点），收到 ${JSON.stringify(start)}。`, [
      'start：应在 0..1',
    ])
  }
  if (typeof end !== 'number' || !Number.isFinite(end) || end < 0 || end > 1) {
    return fail(`end 必须是 0..1 的归一化参数（1 是曲线终点），收到 ${JSON.stringify(end)}。`, [
      'end：应在 0..1',
    ])
  }
  if (!(end > start)) {
    return fail(`end 必须大于 start（当前 start=${start}、end=${end}）。`, ['end：应大于 start'])
  }

  const result = await session.create({
    kind: 'trimmed-curve',
    source: args.id,
    start,
    end,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      source: args.id,
      interval: [start, end],
    }),
  )
}

/** 分割曲线：N 个内部分割点 → N+1 段 trimmed-curve，批量一条 undo。 */
async function splitCurve(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const target = requireCurveTarget(document, args.id, 'split')
  if (target.error !== undefined) return fail(target.error, [`id：${args.id} 不能分割`])

  const built = buildSplitPayloads(args.id, args.parameters)
  if (!built.ok) return fail(built.message, ['parameters：应为 (0,1) 内的内部分割点'])
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  const ids = Array.isArray(result.ids) ? result.ids : []
  return ok(
    changeValue(result.document, result.history, ids, {
      source: args.id,
      segments: built.payloads.length,
    }),
  )
}

/** 连接直线/多段线：纯函数排链 → 同一条脚本事务建 polyline 并删源线。 */
async function joinCurves(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  if (ids.value.length < 2) {
    return fail(`连接至少需要 2 条直线/多段线（当前 ${ids.value.length} 个）。`, ['ids：至少 2 个'])
  }
  const issues = []
  for (const id of ids.value) {
    const found = requireObject(document, id)
    if (found.error !== undefined) issues.push(found.error)
  }
  if (issues.length > 0) return fail(issues.join('；'), issues)

  const reason = joinUnavailableReason(selectionState(document, ids.value))
  if (reason !== null) return fail(reason)
  const sources = ids.value.map((id) => findGeoObject(document, id))
  const joined = joinPolylines(sources, objectsOf(document))
  if (!joined.ok) return fail(joined.message)
  const scripted = buildJoinScriptActions(joined, ids.value)
  if (!scripted.ok) return fail(scripted.message)
  // 先建后删同一事务：任一步失败整段回滚，不会留下“线删了、折线没建”的半成品。
  const result = await session.script(scripted.actions)
  if (result?.ok !== true) return passthrough(result ?? {})
  const created = Array.isArray(result.ids) ? result.ids : []
  return ok(
    changeValue(result.document, result.history, created, {
      id: created[0] ?? null,
      sourceIds: [...ids.value],
      pointCount: Array.isArray(joined.points) ? joined.points.length : 0,
      closed: joined.closed === true,
    }),
  )
}

/** 点到曲线投影：内核最近点 → 与已有点重合（<1e-6）时不新增。 */
async function projectPoint(session, curveSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  if (args.pointId === args.curveId) {
    return fail('pointId 与 curveId 不能是同一个对象：投影需要 1 个点和 1 条曲线。', [
      'pointId/curveId：不能相同',
    ])
  }
  const pointExists = requireObject(document, args.pointId)
  if (pointExists.error !== undefined) return fail(pointExists.error, ['pointId：对象不存在'])
  if (!isPointObject(pointExists.object)) {
    return fail(`pointId 引用的 ${args.pointId} 是 ${pointExists.object.kind}，不是点对象。`, [
      'pointId：不是点',
    ])
  }
  const curveExists = requireObject(document, args.curveId)
  if (curveExists.error !== undefined) return fail(curveExists.error, ['curveId：对象不存在'])

  const target = projectToCurveTarget(selectionState(document, [args.pointId, args.curveId]))
  if (!target.ok) return fail(target.message)
  if (curveSession === null || typeof curveSession.projectPointToCurve !== 'function') {
    return fail('曲线内核会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const coordinates = parseVec3(target.point.point)
  if (coordinates.error !== undefined) {
    return fail(`点 ${args.pointId} 的坐标无效：${coordinates.error}。`)
  }

  // 内核会话的“当前文档”由订阅对账更新；AI 调用可能紧跟 load() 之后，这里
  // 显式同步一次（签名相同 = 零请求），避免首次投影读到“文档未加载”。
  if (typeof curveSession.sync === 'function') await curveSession.sync(document)
  const projected = await curveSession.projectPointToCurve(args.curveId, coordinates.value)
  if (projected?.ok !== true) return passthrough(projected ?? {})
  const built = buildProjectPointPayload(projected.projection)
  if (!built.ok) return fail(built.message)

  const existing = findCoincidentPoint(document, built.payload.point)
  if (existing !== null) {
    return ok({
      id: existing.id,
      created: false,
      reused: true,
      distance: built.distance,
      parameter: built.parameter,
      point: built.payload.point,
      history: currentHistory(session),
    })
  }
  const result = await session.create(built.payload)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.id === undefined ? [] : [result.id], {
      id: result.id ?? null,
      reused: false,
      distance: built.distance,
      parameter: built.parameter,
      point: built.payload.point,
    }),
  )
}

/** 两曲线求交：内核交点按 1e-6 去重后批量建点；无交点不写文档。 */
async function intersectCurves(session, curveSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  if (args.idA === args.idB) {
    return fail('不能对同一条曲线求交：idA 与 idB 必须是两条不同的曲线。', [
      'idA/idB：不能相同',
    ])
  }
  const issues = []
  for (const id of [args.idA, args.idB]) {
    const found = requireObject(document, id)
    if (found.error !== undefined) issues.push(found.error)
  }
  if (issues.length > 0) return fail(issues.join('；'), issues)
  const reason = curveEditUnavailableReason(
    selectionState(document, [args.idA, args.idB]),
    2,
    'intersect',
  )
  if (reason !== null) return fail(reason)
  if (curveSession === null || typeof curveSession.intersectObjects !== 'function') {
    return fail('曲线内核会话尚未就绪：三维视口还在加载，请稍后重试。')
  }

  // 同投影：先与内核会话对账一次，避免首次求交读到“文档未加载”。
  if (typeof curveSession.sync === 'function') await curveSession.sync(document)
  const intersected = await curveSession.intersectObjects(args.idA, args.idB)
  if (intersected?.ok !== true) return passthrough(intersected ?? {})
  const built = buildIntersectionPointPayloads(intersected.intersections)
  if (!built.ok) return fail(built.message)
  // 无交点不写文档：不能为了让用户“看到点什么”而创建假点。
  if (built.payloads.length === 0) {
    return ok({
      ids: [],
      created: 0,
      count: 0,
      points: [],
      message: '两条曲线没有交点；未写入文档。',
      history: currentHistory(session),
    })
  }
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, result.ids ?? [], {
      points: built.payloads.map((payload) => payload.point),
    }),
  )
}

/**
 * 曲线自交检测（P5）：**只读**，返回交点与后端 warnings，不写文档。
 *
 * 与两曲线求交不同：自交不创建点对象，因为它是诊断结果（用户通常先看"有没有
 * 自交"再决定怎么改）。需要落点时可继续用 `cad.intersect_curves` 或手工建点。
 * `warnings`（相切/重合说明）必须原样返回，不能吞成"没有交点"。
 */
async function selfIntersectCurve(session, curveSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requireObject(document, args.id)
  if (found.error !== undefined) return fail(found.error)
  if (!GEO_KERNEL_CURVE_KINDS.includes(found.object.kind)) {
    return fail(
      `对象 ${found.object.id} 是 ${found.object.kind}：不是内核曲线，不能做自交检测。`,
      ['id：需要圆/弧/椭圆/样条/NURBS 曲线'],
    )
  }
  if (curveSession === null || typeof curveSession.selfIntersectObject !== 'function') {
    return fail('曲线内核会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  if (typeof curveSession.sync === 'function') await curveSession.sync(document)
  const result = await curveSession.selfIntersectObject(args.id, args.tolerance)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok({
    curveId: result.curveId,
    points: result.points,
    warnings: result.warnings,
    count: result.points.length,
    message:
      result.points.length === 0
        ? '曲线没有自交点。'
        : `检测到 ${result.points.length} 个自交点。`,
  })
}

/** 变换的公共写入口：一批 `{id, patch}` → 一次批量更新（一条 undo）。 */
async function transformObjects(session, ids, op) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const built = buildTransformPatches(loaded.document, ids, op)
  if (!built.ok) return fail(built.message)
  const result = await session.updateBatch(built.patches)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(
      result.document,
      result.history,
      Array.isArray(result.ids) ? result.ids : built.patchedIds,
      { count: built.selectedCount, pointIds: built.pointIds },
    ),
  )
}

async function moveObjects(session, args) {
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const delta = parseVec3(args.delta)
  if (delta.error !== undefined) return fail(`delta ${delta.error}。`, ['delta：应为 [x, y, z]'])
  return transformObjects(session, ids.value, { kind: 'move', delta: delta.value })
}

/** 旋转：绕世界 Z 轴，角度用度；中心缺省 = 包围盒中心。 */
async function rotateObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const angle = args.angle
  if (typeof angle !== 'number' || !Number.isFinite(angle)) {
    return fail(`angle 必须是有限数字（度），收到 ${JSON.stringify(angle)}。`, [
      'angle：应为有限数字',
    ])
  }
  let center
  if (args.center !== undefined) {
    const parsed = parseVec3(args.center)
    if (parsed.error !== undefined) return fail(`center ${parsed.error}。`, ['center：应为 [x, y, z]'])
    center = parsed.value
  } else {
    center = selectionCenter(loaded.document, ids.value)
    if (center === null) {
      return fail('无法确定旋转中心：这些对象没有可见几何；请显式传 center。')
    }
  }
  return transformObjects(session, ids.value, {
    kind: 'rotate',
    angle: (angle * Math.PI) / 180,
    axis: [0, 0, 1],
    center,
  })
}

/** 缩放：以包围盒中心（或显式 center）等比缩放，scale > 0。 */
async function scaleObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const scale = args.scale
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    return fail(`scale 必须是大于 0 的有限数字，收到 ${JSON.stringify(scale)}。`, [
      'scale：应 > 0',
    ])
  }
  let center
  if (args.center !== undefined) {
    const parsed = parseVec3(args.center)
    if (parsed.error !== undefined) return fail(`center ${parsed.error}。`, ['center：应为 [x, y, z]'])
    center = parsed.value
  } else {
    center = selectionCenter(loaded.document, ids.value)
    if (center === null) {
      return fail('无法确定缩放中心：这些对象没有可见几何；请显式传 center。')
    }
  }
  return transformObjects(session, ids.value, { kind: 'scale', factor: scale, center })
}

/** 复制：新点 + 副本一次批量创建（一条 undo）；id 与预测不符时撤销并报错。 */
async function copyObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const delta = parseVec3(args.delta)
  if (delta.error !== undefined) return fail(`delta ${delta.error}。`, ['delta：应为 [x, y, z]'])

  const built = buildCopyPayload(loaded.document, ids.value, delta.value)
  if (!built.ok) return fail(built.message)
  const result = await session.createBatch(built.payloads)
  if (result?.ok !== true) return passthrough(result ?? {})
  const createdIds = Array.isArray(result.ids) ? result.ids : []
  const mismatch =
    createdIds.length !== built.expectedIds.length ||
    createdIds.some((id, index) => id !== built.expectedIds[index])
  if (mismatch) {
    if (typeof session.undo === 'function') await session.undo()
    return fail(
      '复制期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次复制，请重试。',
    )
  }
  const copies = built.selectedCopyIds.filter((id) => typeof id === 'string' && id !== '')
  return ok(
    changeValue(result.document, result.history, copies, {
      payloadCount: built.payloads.length,
    }),
  )
}

/* ───────────────────── 通用对象属性 patch（R5） ───────────────────── */

/** 3D `cad.update_objects` 接受的 patch 字段（二维没有本工具，见手册能力矩阵）。 */
// `text`：标注（text/leader）的文字内容**整体替换**。文档层 `GeoObjectUpdatePatch`
// 早已有 `text`（`UPDATE_FIELDS.text/leader` 都收它），此前只是工具层没暴露，
// 于是“标注能建不能改”。这里补上，与 store 的白名单一起构成增/改/删闭环。
const UPDATE_PATCH_FIELDS = ['name', 'style', 'userStrings', 'userData', 'text']
const UPDATE_STYLE_FIELDS = ['color', 'visible', 'locked']
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
/** 与 bio-geo 校验器同口径的上限（先在这里给可操作错误，非法输入零请求）。 */
const USER_STRING_MAX_ENTRIES = 256
const USER_STRING_KEY_MAX = 256
const USER_STRING_VALUE_MAX = 8192
const USER_CONTROL = /[\u0000-\u001F\u007F]/
const USER_DATA_MAX_ENTRIES = 64
const USER_DATA_BASE64_MAX = 8 * 1024 * 1024
const USER_DATA_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * 补丁里的 userStrings（R5）：键值都必须是字符串；键 1..256、值 ≤8192、≤256 条。
 * 整体替换语义，空对象 = 清空。
 */
function patchUserStringsOf(value) {
  if (!isRecord(value)) return { error: 'userStrings 必须是扁平字符串表 {key: string}。' }
  const keys = Object.keys(value)
  if (keys.length > USER_STRING_MAX_ENTRIES) {
    return { error: `userStrings 最多 ${USER_STRING_MAX_ENTRIES} 项（当前 ${keys.length}）。` }
  }
  const result = {}
  for (const key of keys) {
    const entry = value[key]
    if (key.length === 0 || key.length > USER_STRING_KEY_MAX) {
      return { error: `userStrings 的键长度必须在 1..${USER_STRING_KEY_MAX} 字符之间（收到 ${JSON.stringify(key)}）。` }
    }
    if (USER_CONTROL.test(key)) {
      return { error: `userStrings 的键不能包含控制字符（收到 ${JSON.stringify(key)}）。` }
    }
    if (typeof entry !== 'string') {
      return { error: `userStrings.${key} 必须是字符串（收到 ${JSON.stringify(entry)}）。` }
    }
    if (entry.length > USER_STRING_VALUE_MAX) {
      return { error: `userStrings.${key} 的值最长 ${USER_STRING_VALUE_MAX} 字符。` }
    }
    result[key] = entry
  }
  return { value: result }
}

/**
 * 补丁里的 userData（R5）：每项必须给 pluginId；classId/className/dataBase64/
 * archiveVersion 可选，但给了就要合法。整体替换语义，空数组 = 清空。
 */
function patchUserDataOf(value) {
  if (!Array.isArray(value)) return { error: 'userData 必须是数组。' }
  if (value.length > USER_DATA_MAX_ENTRIES) {
    return { error: `userData 最多 ${USER_DATA_MAX_ENTRIES} 条（当前 ${value.length}）。` }
  }
  const result = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    const label = `userData[${index}]`
    if (!isRecord(entry)) return { error: `${label} 必须是对象。` }
    if (typeof entry.pluginId !== 'string' || entry.pluginId === '') {
      return { error: `${label}.pluginId 必须是非空字符串。` }
    }
    if (entry.pluginId.length > 128) return { error: `${label}.pluginId 最长 128 字符。` }
    const row = { pluginId: entry.pluginId }
    for (const key of ['classId', 'className']) {
      if (entry[key] === undefined) continue
      if (typeof entry[key] !== 'string') return { error: `${label}.${key} 必须是字符串。` }
      const limit = key === 'classId' ? 128 : 256
      if (entry[key].length > limit) return { error: `${label}.${key} 最长 ${limit} 字符。` }
      row[key] = entry[key]
    }
    if (entry.dataBase64 !== undefined) {
      if (typeof entry.dataBase64 !== 'string') {
        return { error: `${label}.dataBase64 必须是 base64 字符串。` }
      }
      if (entry.dataBase64.length > USER_DATA_BASE64_MAX) {
        return { error: `${label}.dataBase64 超过 ${USER_DATA_BASE64_MAX} 字符上限。` }
      }
      if (!USER_DATA_BASE64.test(entry.dataBase64) || entry.dataBase64.length % 4 !== 0) {
        return { error: `${label}.dataBase64 不是合法 base64（长度必须是 4 的倍数）。` }
      }
      row.dataBase64 = entry.dataBase64
    }
    if (entry.archiveVersion !== undefined) {
      if (!Number.isInteger(entry.archiveVersion) || entry.archiveVersion < 0) {
        return { error: `${label}.archiveVersion 必须是非负整数。` }
      }
      row.archiveVersion = entry.archiveVersion
    }
    result.push(row)
  }
  return { value: result }
}

/** 服务端失败 → 带错误码的原文透传（`geo-*` 码对模型可操作）。 */
function passthroughCode(result) {
  const message =
    typeof result.message === 'string' && result.message !== '' ? result.message : '几何请求失败。'
  const code = typeof result.code === 'string' && result.code !== '' ? result.code : ''
  return fail(code === '' ? message : `${code}：${message}`)
}

/**
 * 批量修改对象属性（补丁语义）。
 *
 * 一次调用 = **一条 undo**：所有对象合成一批 `{id, patch}` 交给
 * `session.updateBatch`，服务端 store 在一次 `#commit` 里写入。
 *
 * 校验顺序：参数形状 → id 非空/不重复/存在 → patch 字段白名单 → 逐字段类型
 * → 空补丁。任何一步失败都**不发请求**；服务端仍会再校验一次（写闸门）。
 */
async function updateObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id ')
  if (ids.error !== undefined) {
    return fail(`cad-invalid-ids：${ids.error}`, ['ids：应为非空对象 id 数组'])
  }
  const seen = new Set()
  const duplicates = []
  for (const id of ids.value) {
    if (seen.has(id)) duplicates.push(id)
    seen.add(id)
  }
  if (duplicates.length > 0) {
    return fail(
      `cad-duplicate-ids：ids 里重复出现 ${[...new Set(duplicates)].join('、')}；同一对象只能出现一次。`,
      ['ids：不能重复'],
    )
  }
  const missing = ids.value.filter((id) => findObject(loaded.document, id) === undefined)
  if (missing.length > 0) {
    const available = objectsOf(loaded.document)
      .map((object) => object.id)
      .filter((id) => typeof id === 'string')
      .slice(0, 20)
    return fail(
      `cad-object-not-found：对象不存在：${missing.join('、')}。` +
        `可用 id 示例：${available.length === 0 ? '（文档里还没有对象）' : available.join('、')}。`,
      ['ids：应为文档中存在的对象 id'],
    )
  }

  const patchValue = args.patch
  if (!isRecord(patchValue)) {
    return fail('cad-invalid-patch：patch 必须是对象 {name?, style?, userStrings?, userData?}。')
  }
  const unknownPatchKey = Object.keys(patchValue).find(
    (key) => !UPDATE_PATCH_FIELDS.includes(key),
  )
  if (unknownPatchKey !== undefined) {
    return fail(
      `patch-field-unsupported：patch 不接受字段 ${unknownPatchKey}；` +
        `只接受 ${UPDATE_PATCH_FIELDS.join(', ')}。`,
      [`patch.${unknownPatchKey}：未声明的字段`],
    )
  }

  const style = {}
  if (patchValue.style !== undefined) {
    if (!isRecord(patchValue.style)) {
      return fail('cad-invalid-patch：patch.style 必须是对象 {color?, visible?, locked?}。')
    }
    const unknownStyleKey = Object.keys(patchValue.style).find(
      (key) => !UPDATE_STYLE_FIELDS.includes(key),
    )
    if (unknownStyleKey !== undefined) {
      return fail(
        `style-field-unsupported：style 不接受字段 ${unknownStyleKey}；` +
          `只接受 ${UPDATE_STYLE_FIELDS.join(', ')}。`,
        [`patch.style.${unknownStyleKey}：未声明的字段`],
      )
    }
    if (patchValue.style.color !== undefined) {
      if (typeof patchValue.style.color !== 'string' || !HEX_COLOR.test(patchValue.style.color)) {
        return fail(
          `cad-invalid-color：style.color 必须是 #rrggbb（6 位十六进制），` +
            `收到 ${JSON.stringify(patchValue.style.color)}。`,
          ['patch.style.color：应为 #rrggbb'],
        )
      }
      style.color = patchValue.style.color
    }
    for (const key of ['visible', 'locked']) {
      if (patchValue.style[key] === undefined) continue
      if (typeof patchValue.style[key] !== 'boolean') {
        return fail(`cad-invalid-style：style.${key} 必须是布尔值。`, [
          `patch.style.${key}：应为布尔值`,
        ])
      }
      style[key] = patchValue.style[key]
    }
  }
  if (patchValue.name !== undefined) {
    if (typeof patchValue.name !== 'string') {
      return fail('cad-invalid-name：patch.name 必须是字符串。', ['patch.name：应为字符串'])
    }
    // 对象名是 GeoStyle.name（与块定义的顶层 name 不是同一字段）。
    style.name = patchValue.name
  }

  const storePatch = {}
  if (Object.keys(style).length > 0) storePatch.style = style
  if (patchValue.userStrings !== undefined) {
    const userStrings = patchUserStringsOf(patchValue.userStrings)
    if (userStrings.error !== undefined) {
      return fail(`cad-invalid-user-strings：${userStrings.error}`, [
        'patch.userStrings：扁平字符串表',
      ])
    }
    storePatch.userStrings = userStrings.value
  }
  if (patchValue.userData !== undefined) {
    const userData = patchUserDataOf(patchValue.userData)
    if (userData.error !== undefined) {
      return fail(`cad-invalid-user-data：${userData.error}`, ['patch.userData：合法条目数组'])
    }
    storePatch.userData = userData.value
  }
  if (patchValue.text !== undefined) {
    if (typeof patchValue.text !== 'string') {
      return fail('cad-invalid-text：patch.text 必须是字符串。', ['patch.text：应为字符串'])
    }
    // 与「文字/引线」对话框同一口径：裁掉首尾空格，空文字没有意义。
    const text = patchValue.text.trim()
    if (text === '') {
      return fail(
        'cad-invalid-text：patch.text 不能为空；要删除标注请用 cad.delete_objects。',
        ['patch.text：不能为空'],
      )
    }
    if (text.length > ANNOTATION_MAX_TEXT_LENGTH) {
      return fail(
        `cad-invalid-text：patch.text 不能超过 ${ANNOTATION_MAX_TEXT_LENGTH} 个字符（当前 ${text.length}）。`,
        [`patch.text：≤ ${ANNOTATION_MAX_TEXT_LENGTH} 字符`],
      )
    }
    // 文档白名单里只有 text / leader 两种注释有 `text`（标高用 textOverride）；
    // 提前说清楚，避免一次 422 往返后模型仍不知道换哪个字段。
    const unsupported = ids.value.filter((id) => {
      const object = findObject(loaded.document, id)
      return object === undefined || (object.kind !== 'text' && object.kind !== 'leader')
    })
    if (unsupported.length > 0) {
      return fail(
        `patch-text-unsupported：text 只能改文字/引线标注；${unsupported.join('、')} 不是。` +
          '标高改文字请用 textOverride（本工具暂不暴露）。',
        ['patch.text：目标必须是 text / leader 标注'],
      )
    }
    storePatch.text = text
  }
  if (Object.keys(storePatch).length === 0) {
    return fail(
      'cad-empty-patch：patch 至少要给一个字段（name / style / userStrings / userData / text），' +
        '否则调用不会产生任何改动。',
    )
  }

  const result = await session.updateBatch(
    ids.value.map((id) => ({ id, patch: storePatch })),
  )
  if (result?.ok !== true) return passthroughCode(result ?? {})
  const document = isRecord(result.document) ? result.document : null
  return ok({
    ids: Array.isArray(result.ids) ? result.ids : ids.value,
    count: ids.value.length,
    changedFields: Object.keys(storePatch),
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
    ...(document !== null && document.version !== undefined ? { version: document.version } : {}),
  })
}

/* ───────────────────── 可见性便捷包装（阶段 3） ───────────────────── */

/**
 * 三维的隐藏/隔离/全显是**持久化文档数据**（`style.visible`）：
 * 一次批量 = 一条 undo，与 `cad.update_objects` 共用同一份历史。
 *
 * 三个工具只是 `cad.update_objects` 的便捷包装，不引入新的写入通道：
 * 参数化补丁（同一 patch 应用到一批 id）表达不了"保留这些、其余隐藏"，
 * 因此这里直接构造**每条 id 自己的 patch**，仍然只发一次 `updateBatch`。
 */

/** 文档里对象级可见（`style.visible !== false`）与隐藏的计数。 */
function hiddenObjectCountOf(document) {
  let count = 0
  for (const object of objectsOf(document)) {
    if (isRecord(object.style) && object.style.visible === false) count += 1
  }
  return count
}

/**
 * 可见性工具的目标：显式 ids 优先，否则当前选中。
 *
 * 返回 `{document, ids}` 或 `{error}`。校验顺序与 `updateObjects` 一致：
 * 空/类型（`cad-invalid-ids`）→ 重复（`cad-duplicate-ids`）→ 不存在
 * （`cad-object-not-found`）；任何一步失败都**零请求**。
 */
function visibilityTargets(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return { error: loaded.error }
  const explicit = Array.isArray(args.ids) ? args.ids : []
  if (explicit.length > 0) {
    const parsed = parseIds(explicit, 'ids', '对象 id ')
    if (parsed.error !== undefined) return { error: `cad-invalid-ids：${parsed.error}` }
    const seen = new Set()
    const duplicates = []
    for (const id of parsed.value) {
      if (seen.has(id)) duplicates.push(id)
      seen.add(id)
    }
    if (duplicates.length > 0) {
      return {
        error:
          `cad-duplicate-ids：ids 里重复出现 ${[...new Set(duplicates)].join('、')}；` +
          '同一对象只能出现一次。',
      }
    }
    const missing = parsed.value.filter((id) => findObject(loaded.document, id) === undefined)
    if (missing.length > 0) {
      return { error: `cad-object-not-found：对象不存在：${missing.join('、')}。` }
    }
    return { document: loaded.document, ids: parsed.value }
  }
  const selected = Array.isArray(loaded.state.selectedIds)
    ? loaded.state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  if (selected.length === 0) {
    return {
      error:
        '没有给 ids，当前也没有选中任何对象。先用 cad.select_objects 选中要处理的对象，' +
        '或在 ids 里点名。',
    }
  }
  return { document: loaded.document, ids: [...selected] }
}

/** `updateBatch` 结果 → 可见性工具的统一返回值（含历史，便于确认一条 undo）。 */
function visibilityValue(result, requested, extra = {}) {
  const document = isRecord(result.document) ? result.document : null
  return ok({
    ids: Array.isArray(result.ids) ? result.ids : requested,
    count: requested.length,
    hiddenObjectCount: document === null ? 0 : hiddenObjectCountOf(document),
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
    ...(document !== null && document.version !== undefined ? { version: document.version } : {}),
    ...extra,
  })
}

/** 隐藏：给 ids 写 `style.visible=false`（一批 = 一条 undo）。 */
async function hideObjects(session, args) {
  const resolved = visibilityTargets(session, args)
  if (resolved.error !== undefined) return fail(resolved.error)
  const result = await session.updateBatch(
    resolved.ids.map((id) => ({ id, patch: { style: { visible: false } } })),
  )
  if (result?.ok !== true) return passthroughCode(result ?? {})
  return visibilityValue(result, resolved.ids)
}

/**
 * 隔离：只让 ids 可见，其余全部 `style.visible=false`；目标显式写 `true`，
 * 让隔离可重复调用（不依赖它们原来的 style）。
 */
async function isolateObjects(session, args) {
  const resolved = visibilityTargets(session, args)
  if (resolved.error !== undefined) return fail(resolved.error)
  const keep = new Set(resolved.ids)
  const updates = []
  for (const object of objectsOf(resolved.document)) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    updates.push({ id: object.id, patch: { style: { visible: keep.has(object.id) } } })
  }
  if (updates.length === 0) {
    return fail('cad-object-not-found：当前文档没有可隔离的对象。')
  }
  const result = await session.updateBatch(updates)
  if (result?.ok !== true) return passthroughCode(result ?? {})
  return visibilityValue(result, resolved.ids, { kept: resolved.ids.length })
}

/**
 * 全显：把所有 `style.visible === false` 的对象恢复 `true`（一批 = 一条 undo）。
 *
 * **只碰对象级**：图层 `visible` 是另一层文档字段，归 `cad.update_layer` 管。
 */
async function showAllObjects(session) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const targets = objectsOf(loaded.document).filter(
    (object) => isRecord(object) && isRecord(object.style) && object.style.visible === false,
  )
  if (targets.length === 0) {
    const state = loaded.state
    return ok({
      ids: [],
      count: 0,
      hiddenObjectCount: 0,
      unchanged: true,
      history: isRecord(state.history)
        ? { ...state.history }
        : { canUndo: false, canRedo: false, depth: 0 },
    })
  }
  const ids = targets.map((object) => object.id)
  const result = await session.updateBatch(
    ids.map((id) => ({ id, patch: { style: { visible: true } } })),
  )
  if (result?.ok !== true) return passthroughCode(result ?? {})
  return visibilityValue(result, ids)
}

/* ───────────────────── 文档级元数据（阶段 2） ───────────────────── */

/** 文档级 patch 接受的字段（与 store `updateDocumentMetadata` 同口径）。 */
const DOCUMENT_PATCH_FIELDS = ['userStrings', 'userData']

/**
 * 更新文档级元数据（3dm document user strings / user data）。
 *
 * 一次调用 = **一条 undo**；键存在 = 整体替换，`{}` / `[]` = 清空。
 * 校验顺序与 `cad.update_objects` 一致：patch 形状 → 字段白名单 → 逐字段类型
 * → 空补丁。任何一步失败都**不发请求**；服务端写闸门仍会再校验一次
 * （值上限/base64 形状 → 422 `geo-invalid-document` + issues）。
 */
async function updateDocument(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const patchValue = args.patch
  if (!isRecord(patchValue)) {
    return fail('cad-invalid-patch：patch 必须是对象 {userStrings?, userData?}。')
  }
  const unknownPatchKey = Object.keys(patchValue).find(
    (key) => !DOCUMENT_PATCH_FIELDS.includes(key),
  )
  if (unknownPatchKey !== undefined) {
    return fail(
      `patch-field-unsupported：文档 patch 不接受字段 ${unknownPatchKey}；` +
        `只接受 ${DOCUMENT_PATCH_FIELDS.join(', ')}。`,
      [`patch.${unknownPatchKey}：未声明的字段`],
    )
  }
  const storePatch = {}
  if (patchValue.userStrings !== undefined) {
    const userStrings = patchUserStringsOf(patchValue.userStrings)
    if (userStrings.error !== undefined) {
      return fail(`cad-invalid-user-strings：${userStrings.error}`, [
        'patch.userStrings：扁平字符串表',
      ])
    }
    storePatch.userStrings = userStrings.value
  }
  if (patchValue.userData !== undefined) {
    const userData = patchUserDataOf(patchValue.userData)
    if (userData.error !== undefined) {
      return fail(`cad-invalid-user-data：${userData.error}`, ['patch.userData：合法条目数组'])
    }
    storePatch.userData = userData.value
  }
  if (Object.keys(storePatch).length === 0) {
    return fail(
      'cad-empty-patch：patch 至少要给 userStrings 或 userData，' +
        '否则调用不会产生任何改动。',
    )
  }
  if (typeof session.updateDocument !== 'function') {
    return fail('cad-update-document-unavailable：当前几何会话不支持文档级元数据写入。')
  }
  const result = await session.updateDocument(storePatch)
  if (result?.ok !== true) return passthroughCode(result ?? {})
  const document = isRecord(result.document) ? result.document : null
  return ok({
    changedFields: Object.keys(storePatch),
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
    ...(document !== null && document.version !== undefined ? { version: document.version } : {}),
  })
}

/* ─────────────────────────── 图层 / 选择（P194） ─────────────────────────── */

/** 图层写操作的公共摘要：图层行 + 当前层 + 历史/版本。 */
function layerValue(result, extra) {
  const document = isRecord(result.document) ? result.document : null
  const value = {
    layers: document === null ? [] : layerRows(document),
    currentLayerId:
      document !== null && typeof document.currentLayerId === 'string'
        ? document.currentLayerId
        : null,
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
    ...(extra ?? {}),
  }
  if (document !== null && document.version !== undefined) value.version = document.version
  return ok(value)
}

function listLayers(session) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const layers = layerRows(document)
  return ok({
    count: layers.length,
    currentLayerId:
      typeof document.currentLayerId === 'string' ? document.currentLayerId : null,
    layers,
  })
}

async function createLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const input = { name: args.name }
  if (args.color !== undefined) input.color = args.color
  if (args.visible !== undefined) input.visible = args.visible
  if (args.locked !== undefined) input.locked = args.locked
  const result = await session.createLayer(input)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: typeof result.id === 'string' ? result.id : null })
}

/** 图层 patch 允许的字段（与服务端 `UPDATE_LAYER_PATCH_FIELDS` 的常用子集一致）。 */
const LAYER_PATCH_FIELDS = Object.freeze(['name', 'color', 'visible', 'locked'])

async function updateLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const patch = args.patch
  if (!isRecord(patch)) return fail('patch 必须是对象。', ['patch：应为对象'])
  const unknown = Object.keys(patch).filter((key) => !LAYER_PATCH_FIELDS.includes(key))
  if (unknown.length > 0) {
    return fail(
      `patch 不接受字段 ${unknown.join('、')}；只接受 ${LAYER_PATCH_FIELDS.join('、')}。`,
      unknown.map((key) => `patch.${key}：不支持`),
    )
  }
  if (Object.keys(patch).length === 0) {
    return fail('patch 至少要改一个字段（name/color/visible/locked）。', [
      'patch：至少 1 个字段',
    ])
  }
  const result = await session.updateLayer(args.id, patch)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: args.id })
}

async function setCurrentLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const result = await session.setCurrentLayer(args.id)
  if (result?.ok !== true) return passthrough(result ?? {})
  return layerValue(result, { id: args.id })
}

async function assignLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])
  const result = await session.assignLayer(ids.value, args.layerId)
  if (result?.ok !== true) return passthrough(result ?? {})
  const assigned = Array.isArray(result.ids) ? result.ids : ids.value
  return layerValue(result, { ids: [...assigned], count: assigned.length, layerId: args.layerId })
}

/**
 * 删除图层（可撤销）。
 *
 * 不在客户端“自动迁移”或预判当前层/最后层：这些是服务端写闸门的判断，
 * 原文透传（`geo-layer-current`/`geo-layer-last`/`geo-layer-in-use`）才能让
 * 用户看到真实原因与对象 id。
 */
async function deleteLayer(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const options = {}
  if (typeof args.moveTo === 'string' && args.moveTo !== '') options.moveTo = args.moveTo
  const result = await session.deleteLayer(args.id, options)
  if (result?.ok !== true) return passthrough(result ?? {})
  const moved = Array.isArray(result.moved)
    ? result.moved.filter((id) => typeof id === 'string' && id !== '')
    : []
  return layerValue(result, {
    deleted: typeof result.deleted === 'string' ? result.deleted : args.id,
    moved,
    movedCount: moved.length,
  })
}

/**
 * 只改选择、不改文档。
 *
 * 隐藏/锁定/不存在的 id 不静默丢掉：逐个记进 `ignored` 并说明原因。全部不可选
 * 时直接失败（`session.selectMany` 会把它们过滤成空选择，那种“成功但什么都没
 * 选中”的结果对模型没有信息量）。
 */
async function selectObjects(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.ids, 'ids', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['ids：应为对象 id 数组'])

  const selectable = []
  const ignored = []
  for (const id of new Set(ids.value)) {
    const object = findGeoObject(document, id)
    if (object === undefined) {
      ignored.push({ id, reason: '对象不存在' })
      continue
    }
    const style = effectiveGeoStyle(document, object)
    if (!style.visible) {
      ignored.push({ id, reason: '对象已隐藏' })
      continue
    }
    if (style.locked) {
      ignored.push({ id, reason: '对象在锁定图层上' })
      continue
    }
    selectable.push(id)
  }
  if (selectable.length === 0) {
    return fail(
      `没有可被选中的对象：${ignored.map((entry) => `${entry.id}（${entry.reason}）`).join('、')}。`,
      ignored.map((entry) => `${entry.id}：${entry.reason}`),
    )
  }
  if (typeof session.selectMany === 'function') session.selectMany(selectable)
  const state = stateOf(session)
  const selected = Array.isArray(state?.selectedIds)
    ? state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : [...selectable]
  return ok({
    ids: selected,
    count: selected.length,
    ignored,
    selectedId: selected[0] ?? null,
    history: isRecord(state?.history)
      ? { ...state.history }
      : { canUndo: false, canRedo: false, depth: 0 },
  })
}

/* ───────────────── 阶段 2：曲面创建 / 曲面编辑 / B-rep（P202） ───────────────── */

/** 失败结果里的可读原文；拿不到就返回空串（调用方再给兜底文案）。 */
function resultMessage(result) {
  return isRecord(result) && typeof result.message === 'string' && result.message !== ''
    ? result.message
    : ''
}

/** 点引用数组的本地校验：非空 id、数量下限、数组内不重复、对象存在且是点。 */
function parsePointIdList(document, value, field, minimum) {
  const ids = parseIds(value, field, '点 id')
  if (ids.error !== undefined) return { error: ids.error, issues: [`${field}：应为点 id 数组`] }
  if (ids.value.length < minimum) {
    return {
      error: `${field} 至少需要 ${minimum} 个点（当前 ${ids.value.length} 个）。`,
      issues: [`${field}：至少 ${minimum} 个点`],
    }
  }
  if (new Set(ids.value).size !== ids.value.length) {
    return { error: `${field} 里的点 id 有重复；轮廓点必须互不重复。`, issues: [`${field}：id 重复`] }
  }
  const issues = checkPointRefs(document, ids.value, field)
  if (issues.length > 0) return { error: `${issues.join('；')}。请先创建这些点。`, issues }
  return { ids: ids.value }
}

/**
 * 曲面曲线引用校验（v4）：曲线存在、是曲线 kind；闭合轮廓还要求 closed。
 *
 * 服务端写闸门会再校验一次；客户端先拦是为了把“这条曲线是开放的”变成一句
 * 可操作提示，而不是一次 422 + issues 往返。
 */
function parseCurveRef(document, value, field, options = {}) {
  if (typeof value !== 'string' || value === '') {
    return { error: `${field} 必须是曲线 id 字符串（cv-N），收到 ${JSON.stringify(value)}。`, issues: [`${field}：应为曲线 id`] }
  }
  const object = findObject(document, value)
  if (object === undefined) {
    return { error: `${field}：引用的曲线 ${value} 不存在。`, issues: [`${field}：${value} 不存在`] }
  }
  if (!GEO_CURVE_KINDS.includes(object.kind)) {
    return { error: `${field}：${value} 是 ${object.kind}，不是曲线。`, issues: [`${field}：${value} 不是曲线`] }
  }
  if (options.closed === true && !primitiveClosed(curvePrimitive(object))) {
    return {
      error: `${field}：${value} 是开放曲线，闭合轮廓需要先把 closed 设为 true。`,
      issues: [`${field}：${value} 未闭合`],
    }
  }
  return { id: value }
}

/** 一组曲线 id（loft 截面 / patch 边界）：全部存在且是曲线。 */
function parseCurveRefList(document, value, field, options = {}) {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `${field} 必须是非空的曲线 id 数组。`, issues: [`${field}：应为曲线 id 数组`] }
  }
  const ids = []
  for (const item of value) {
    const parsed = parseCurveRef(document, item, field, options)
    if (parsed.error !== undefined) return parsed
    ids.push(parsed.id)
  }
  if (new Set(ids).size !== ids.length) {
    return { error: `${field} 里的曲线 id 有重复。`, issues: [`${field}：id 重复`] }
  }
  return { ids }
}

/** 一组点 id 是否都指向现存的点对象；返回问题清单（不抛）。 */
function checkPointRefs(document, ids, field) {
  const issues = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) issues.push(`${field}：引用的对象 ${id} 不存在`)
    else if (!isPointObject(object)) issues.push(`${field}：${id} 是 ${object.kind}，不是点对象`)
  }
  return issues
}

/** 曲面创建结果摘要：新 id 列表 + 文档曲面 id（最后一个新建对象）。 */
function surfaceCreateValue(result, surfaceId, extra) {
  return ok(
    changeValue(result.document, result.history, Array.isArray(result.ids) ? result.ids : [], {
      surfaceId,
      ...(extra ?? {}),
    }),
  )
}

/** 单对象曲面创建（旋转/放样/扫掠/补面）：只建面，引用已有点。 */
async function createSurfaceObject(session, payload) {
  const result = await session.create(payload)
  if (result?.ok !== true) return passthrough(result ?? {})
  const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
  return surfaceCreateValue(
    { document: result.document, history: result.history, ids: id === null ? [] : [id] },
    id,
  )
}

/**
 * 文档级 NURBS 曲面（P293）：极点网格 + 次数 → clamped 均匀节点 → 一条 undo。
 *
 * 与 S5 临时控制网不同：本工具**写文档**（可保存/重开/撤销），显示/重建由 native
 * sidecar 完成。节点不手填：由 `buildNurbsSurfaceFields` 按极点数量/次数生成，
 * 保证与服务端校验器、native 生成口径一致。
 */
async function createNurbsSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const poles = args.poles
  const rows = Array.isArray(poles) ? poles.length : 0
  const columns = Array.isArray(poles?.[0]) ? poles[0].length : 0
  const degreeU =
    args.degreeU === undefined ? Math.min(2, Math.max(0, rows - 1)) : args.degreeU
  const degreeV =
    args.degreeV === undefined ? Math.min(2, Math.max(0, columns - 1)) : args.degreeV
  const built = buildNurbsSurfaceFields({
    poles,
    degreeU,
    degreeV,
    ...(args.weights === undefined ? {} : { weights: args.weights }),
    closedU: args.closedU === true,
    closedV: args.closedV === true,
  })
  if (built.ok !== true) return fail(built.message, [built.message])
  const result = await session.create({ kind: 'nurbs-surface', ...built.fields })
  if (result?.ok !== true) return passthrough(result ?? {})
  const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
  return surfaceCreateValue(
    { document: result.document, history: result.history, ids: id === null ? [] : [id] },
    id,
    { kind: 'nurbs-surface', poleRows: rows, poleColumns: columns },
  )
}

/**
 * 移动 NURBS 曲面极点（P293）：每个 {u,v,point} 都是 0 基下标；整批只产生**一条
 * undo**。越界/非有限坐标整批拒绝（不静默 clamp），返回可逐条修正的问题清单。
 */
async function editSurfacePoles(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const objectId = typeof args.objectId === 'string' ? args.objectId : ''
  const object = objectsOf(document).find((candidate) => candidate?.id === objectId)
  if (object === undefined) {
    return fail(`对象 ${objectId} 不存在；先用 cad.list_objects 查看可用 id。`, [
      `objectId：${objectId} 不存在`,
    ])
  }
  if (!isNurbsSurfaceObject(object)) {
    return fail(`对象 ${objectId} 是 ${String(object.kind)}，不是 NURBS 曲面（nurbs-surface）。`, [
      'objectId：不是 nurbs-surface',
    ])
  }
  const moves = Array.isArray(args.moves) ? args.moves : []
  if (moves.length === 0) {
    return fail('moves 不能为空：每项 {u, v, point} 表示把一个极点移到 point。', ['moves：空'])
  }
  const issues = []
  const normalized = []
  for (let index = 0; index < moves.length; index += 1) {
    const move = moves[index]
    if (!isRecord(move)) {
      issues.push(`moves[${index}]：必须是对象 {u,v,point}`)
      continue
    }
    if (!Number.isInteger(move.u) || move.u < 0) {
      issues.push(`moves[${index}].u：必须是 >=0 的整数（0 基极点行）`)
      continue
    }
    if (!Number.isInteger(move.v) || move.v < 0) {
      issues.push(`moves[${index}].v：必须是 >=0 的整数（0 基极点列）`)
      continue
    }
    const point = move.point
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
    ) {
      issues.push(`moves[${index}].point：必须是 [x, y, z] 三个有限数（米）`)
      continue
    }
    normalized.push({ u: move.u, v: move.v, position: [point[0], point[1], point[2]] })
  }
  if (issues.length > 0) return fail(`极点移动参数有误：${issues.join('；')}。`, issues)
  const poles = movedPoles(object.poles, normalized)
  if (poles === null) {
    return fail('极点下标越界（超出当前极点网格）；先用 cad.get_state 或 list_objects 确认对象。', [
      'moves：下标越界',
    ])
  }
  const result = await session.update(objectId, { poles })
  if (result?.ok !== true) return passthrough(result ?? {})
  const fresh = objectsOf(result.document ?? document).find(
    (candidate) => candidate?.id === objectId,
  )
  return ok(
    changeValue(result.document, result.history, [objectId], {
      objectId,
      moved: normalized.length,
      poles,
      summary: fresh === undefined ? null : nurbsSurfaceSummary(fresh),
    }),
  )
}

/** 平面面：一条批量里建 3 个引用点 + 1 个 `planar-surface`（一条 undo）。
 *
 * 退化（origin/u/v 共线或过近）在客户端先拦：服务端 `geo-surface-degenerate`
 * 会整批回滚，但错误里没有“哪三点”的上下文；这里用文档容差同一口径判断。
 */
async function createPlanarSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  // v4：boundaries 是闭合平面曲线（id 或 id 数组）；旧 origin/u/v 仍接受。
  if (args.boundaries !== undefined) {
    const parsed = Array.isArray(args.boundaries)
      ? parseCurveRefList(document, args.boundaries, 'boundaries', { closed: true })
      : parseCurveRef(document, args.boundaries, 'boundaries', { closed: true })
    if (parsed.error !== undefined) return fail(parsed.error, parsed.issues)
    const ids = Array.isArray(parsed.ids) ? parsed.ids : [parsed.id]
    return createSurfaceObject(session, { kind: 'planar-surface', boundaries: ids })
  }
  const origin = parseVec3(args.origin)
  if (origin.error !== undefined) return fail(`origin ${origin.error}。`, ['origin：应为 [x, y, z]'])
  const u = parseVec3(args.u)
  if (u.error !== undefined) return fail(`u ${u.error}。`, ['u：应为 [x, y, z]'])
  const v = parseVec3(args.v)
  if (v.error !== undefined) return fail(`v ${v.error}。`, ['v：应为 [x, y, z]'])
  const tolerance =
    Number.isFinite(document.tolerance) && document.tolerance > 0 ? document.tolerance : 1e-6
  if (!(surfaceArea(origin.value, u.value, v.value) > tolerance)) {
    return fail('origin/u/v 共线或长度不足：三点必须构成非退化平行四边形。', [
      'origin/u/v：三点共线或过近',
    ])
  }
  const planner = createIdPlanner(document)
  const originId = planner.reserve('point')
  const uId = planner.reserve('point')
  const vId = planner.reserve('point')
  const surfaceId = planner.reserve('planar-surface')
  const result = await session.createBatch([
    { kind: 'point', point: origin.value },
    { kind: 'point', point: u.value },
    { kind: 'point', point: v.value },
    { kind: 'planar-surface', origin: originId, u: uId, v: vId },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  // 服务端按提交顺序返回 id：最后一个就是新建的曲面；缺 id 时从试算值兜底。
  const ids = Array.isArray(result.ids) ? result.ids : []
  return surfaceCreateValue(
    result,
    typeof ids.at(-1) === 'string' ? ids.at(-1) : surfaceId,
    { createdPoints: 3 },
  )
}

/** 旋转面：轮廓点引用 + 旋转轴 + 角度（度 → 弧度）。 */
async function createRevolveSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  let profileRef
  if (typeof args.profile === 'string') {
    const parsed = parseCurveRef(document, args.profile, 'profile', { closed: true })
    if (parsed.error !== undefined) return fail(parsed.error, parsed.issues)
    profileRef = parsed.id
  } else {
    const profile = parsePointIdList(document, args.profile, 'profile', 3)
    if (profile.error !== undefined) return fail(profile.error, profile.issues)
    profileRef = profile.ids
  }
  const axisOrigin = parseVec3(args.axisOrigin)
  if (axisOrigin.error !== undefined) {
    return fail(`axisOrigin ${axisOrigin.error}。`, ['axisOrigin：应为 [x, y, z]'])
  }
  const axisDirection = parseVec3(args.axisDirection)
  if (axisDirection.error !== undefined) {
    return fail(`axisDirection ${axisDirection.error}。`, ['axisDirection：应为 [x, y, z]'])
  }
  if (axisDirection.value.every((item) => item === 0)) {
    return fail('axisDirection 不能是零向量 [0, 0, 0]；旋转轴必须有方向。', [
      'axisDirection：不能为零向量',
    ])
  }
  const angleDeg = args.angleDeg
  if (
    typeof angleDeg !== 'number' ||
    !Number.isFinite(angleDeg) ||
    !(angleDeg > 0) ||
    angleDeg > 360
  ) {
    return fail(`angleDeg 必须在 (0, 360] 度内（360 表示整圈），收到 ${JSON.stringify(angleDeg)}。`, [
      'angleDeg：应在 (0, 360]',
    ])
  }
  return createSurfaceObject(session, {
    kind: 'revolve-surface',
    profile: profileRef,
    axisOrigin: axisOrigin.value,
    axisDirection: axisDirection.value,
    angle: (angleDeg * Math.PI) / 180,
  })
}

/**
 * 放样面：`sections` 是 ≥2 个等点数截面。
 *
 * 两截面直接复用命令层 `buildLoftPayload`（与「放样面」同一份规则）；更多截面
 * 按服务端 `bio-geo` 的同一口径补一条通用校验（每截面 ≥3、跨截面不复用点、
 * 各截面点数一致），不复制两截面那份文案。
 */
function buildLoftSectionsPayload(sections) {
  if (!Array.isArray(sections) || sections.length < 2) {
    const count = Array.isArray(sections) ? sections.length : 0
    return { ok: false, message: `放样至少需要 2 个截面（当前 ${count} 个）。` }
  }
  if (sections.length === 2) return buildLoftPayload(sections[0], sections[1])
  const used = new Set()
  const result = []
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]
    if (!Array.isArray(section)) {
      return { ok: false, message: `第 ${index + 1} 个截面必须是点引用数组。` }
    }
    if (section.length < 3) {
      return {
        ok: false,
        message: `第 ${index + 1} 个截面至少需要 3 个点（当前 ${section.length} 个）。`,
      }
    }
    const ids = []
    for (const id of section) {
      if (typeof id !== 'string' || id === '') {
        return { ok: false, message: `第 ${index + 1} 个截面包含无效的点引用。` }
      }
      if (used.has(id)) {
        return { ok: false, message: `截面之间不能复用同一个点 ${id}；请为后续截面另建点。` }
      }
      used.add(id)
      ids.push(id)
    }
    result.push(ids)
  }
  const expected = result[0].length
  const mismatch = result.findIndex((ids) => ids.length !== expected)
  if (mismatch > 0) {
    return {
      ok: false,
      message: `各截面点数必须一致（第 1 个截面 ${expected} 点，第 ${mismatch + 1} 个 ${result[mismatch].length} 点）。`,
    }
  }
  return { ok: true, payload: { kind: 'loft-surface', sections: result } }
}

/** 放样面：点引用校验后只建面。 */
async function createLoftSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  // v4：sections 可以是闭合曲线 id 数组；旧点 id 矩阵仍接受。
  if (Array.isArray(args.sections) && args.sections.every((item) => typeof item === 'string')) {
    const curves = parseCurveRefList(document, args.sections, 'sections', { closed: true })
    if (curves.error !== undefined) return fail(curves.error, curves.issues)
    if (curves.ids.length < 2) {
      return fail(`放样至少需要 2 个截面（当前 ${curves.ids.length} 个）。`, ['sections：至少 2 个截面'])
    }
    return createSurfaceObject(session, { kind: 'loft-surface', sections: curves.ids })
  }
  const built = buildLoftSectionsPayload(args.sections)
  if (!built.ok) return fail(built.message, ['sections：至少 2 个等点数截面'])
  const allIds = built.payload.sections.flat()
  const issues = checkPointRefs(document, allIds, 'sections')
  if (issues.length > 0) return fail(`${issues.join('；')}。请先创建这些点。`, issues)
  return createSurfaceObject(session, built.payload)
}

/** 扫掠面：闭合轮廓（≥3）沿路径（≥2）；两条序列各自去重、允许交叉复用点。 */
async function createSweepSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  // v4：profile/rail 可以是曲线 id（rail 兼容旧字段名 path）。
  const railArg = args.rail === undefined ? args.path : args.rail
  if (typeof args.profile === 'string' || typeof railArg === 'string') {
    const profile = parseCurveRef(document, args.profile, 'profile', { closed: true })
    if (profile.error !== undefined) return fail(profile.error, profile.issues)
    const rail = parseCurveRef(document, railArg, 'rail')
    if (rail.error !== undefined) return fail(rail.error, rail.issues)
    return createSurfaceObject(session, {
      kind: 'sweep-surface',
      profile: profile.id,
      rail: rail.id,
    })
  }
  const built = buildSweepPayload(args.profile, railArg)
  if (!built.ok) return fail(built.message, ['profile/path：点引用不合法'])
  const issues = [
    ...checkPointRefs(document, built.payload.profile, 'profile'),
    ...checkPointRefs(document, built.payload.path, 'path'),
  ]
  if (issues.length > 0) return fail(`${issues.join('；')}。请先创建这些点。`, issues)
  return createSurfaceObject(session, built.payload)
}

/** 四边补面：恰好 4 条边界折线、每条 ≥2 点、跨边界不复用点 id。 */
async function createPatchSurface(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  // v4：boundaries 可以是曲线 id 数组（恰好 4 条）；旧点 id 矩阵仍接受。
  if (Array.isArray(args.boundaries) && args.boundaries.every((item) => typeof item === 'string')) {
    const curves = parseCurveRefList(document, args.boundaries, 'boundaries')
    if (curves.error !== undefined) return fail(curves.error, curves.issues)
    if (curves.ids.length !== 4) {
      return fail(`patch 需要恰好 4 条边界曲线（当前 ${curves.ids.length} 条）。`, ['boundaries：恰好 4 条'])
    }
    return createSurfaceObject(session, { kind: 'patch-surface', boundaries: curves.ids })
  }
  const built = buildPatchPayload(args.boundaries)
  if (!built.ok) return fail(built.message, ['boundaries：4 条边界的点引用不合法'])
  const allIds = built.payload.boundaries.flat()
  const issues = checkPointRefs(document, allIds, 'boundaries')
  if (issues.length > 0) return fail(`${issues.join('；')}。请先创建这些点。`, issues)
  return createSurfaceObject(session, built.payload)
}

/** 按 id 找**曲面**对象；非曲面给出可操作错误。 */
function requireSurfaceObject(document, id, field) {
  const object = findObject(document, id)
  if (object === undefined) {
    return { error: `${field} 引用的对象 ${id} 不存在；请先用 cad.list_objects 查看可用 id。` }
  }
  if (!isSurfaceObject(object)) {
    return { error: `${field} 引用的 ${id} 是 ${object.kind}，不是曲面对象（sf-* 曲面才可编辑）。` }
  }
  return { object }
}

/**
 * 确保文档曲面在内核有 `surface-N`（复用 `surfaceSession.ensure`）。
 *
 * 与命令层同一取舍：没有内核会话/ensure 失败都返回可操作错误，不伪造 surfaceId；
 * 服务端原文（例如内核 503）原样透传。
 */
async function ensureKernelSurfaceId(surfaceSession, document, object) {
  if (surfaceSession === null || typeof surfaceSession.ensure !== 'function') {
    return { error: '曲面内核会话尚未就绪：三维视口还在加载，请稍后重试。' }
  }
  const ensured = await surfaceSession.ensure(object.id, document)
  if (ensured?.ok !== true) {
    return { error: resultMessage(ensured) || `曲面 ${object.id} 尚未在内核就绪。` }
  }
  if (typeof ensured.surfaceId !== 'string' || ensured.surfaceId === '') {
    // trimmed/joined 的显示结果是 brep-N（重建链重放），不是 surface-N：
    // 内核 sew/按平面 trim 只接受 surface-N，明确让 AI 改用文档命令而不是拿 null。
    if (ensured.kernelKind === 'brep') {
      return {
        error:
          `曲面 ${object.id} 是修剪/缝合历史（trimmed/joined），内核结果是 brep-N；` +
          '内核 sew / 按平面 trim 只接受 surface-N，请改用按曲线修剪 / 连接曲面 / 恢复修剪的命令或文档 API。',
      }
    }
    return { error: `曲面 ${object.id} 尚未在内核就绪（没有 surfaceId）。` }
  }
  return { surfaceId: ensured.surfaceId }
}

/** B-rep 结果摘要：只回内核给的字段；没有体积时不补 0。 */
function brepOutcomeValue(outcome) {
  const result = isRecord(outcome.result) ? outcome.result : {}
  const value = {
    brepId: outcome.brepId,
    area: result.area,
    faceCount: result.faceCount,
    valid: result.valid,
  }
  if (Number.isFinite(result.volume)) value.volume = result.volume
  return ok(value)
}

/**
 * 结果已登记进 `brepSession` 后补一次网格化（视口只画有 mesh 的结果），
 * 再按统一契约返回。网格化失败时结果仍在会话里，错误里带 brepId，不丢来源。
 */
async function completeBrepOutcome(brepSession, outcome) {
  const tessellated = await brepSession.tessellate(outcome.brepId)
  if (tessellated?.ok !== true) {
    return fail(
      `B-rep 结果 ${outcome.brepId} 已生成，但网格化失败：` +
        `${resultMessage(tessellated) || '未知原因'}。`,
    )
  }
  return brepOutcomeValue(outcome)
}

/** 缝合：≥2 个文档曲面 → ensure surfaceId → `brepSession.sew` → 展示。 */
async function sewSurfaces(session, surfaceSession, brepSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.objectIds, 'objectIds', '曲面对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['objectIds：应为曲面对象 id 数组'])
  if (ids.value.length < 2) {
    return fail(`缝合至少需要 2 个曲面（当前 ${ids.value.length} 个）。`, [
      'objectIds：至少 2 个',
    ])
  }
  if (new Set(ids.value).size !== ids.value.length) {
    return fail('objectIds 不能重复：每个曲面只缝合一次。', ['objectIds：id 重复'])
  }
  const objects = []
  const issues = []
  for (const id of ids.value) {
    const found = requireSurfaceObject(document, id, 'objectIds')
    if (found.error !== undefined) issues.push(found.error)
    else objects.push(found.object)
  }
  if (issues.length > 0) return fail(`${issues.join('；')}`, issues)
  if (brepSession === null || typeof brepSession.sew !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }

  const surfaceIds = []
  for (const object of objects) {
    const ensured = await ensureKernelSurfaceId(surfaceSession, document, object)
    if (ensured.error !== undefined) return fail(ensured.error)
    surfaceIds.push(ensured.surfaceId)
  }
  const built = buildSewPayload(surfaceIds)
  if (!built.ok) return fail(built.message)
  const outcome = await brepSession.sew(built.payload.surfaceIds, built.payload.tolerance)
  if (outcome?.ok !== true) return fail(resultMessage(outcome) || '缝合曲面失败。')
  return completeBrepOutcome(brepSession, outcome)
}

/** 修剪：当前 CPlane（法向/原点）+ offset → 平面 → `brepSession.trim` → 展示。 */
async function trimSurface(session, surfaceSession, brepSession, getCPlane, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requireSurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error, [`objectId：${args.objectId} 不是曲面`])

  if (typeof getCPlane !== 'function') {
    return fail('当前工作平面不可用：请先设置工作平面，再修剪曲面。')
  }
  let cplane
  try {
    cplane = getCPlane()
  } catch {
    return fail('读取当前工作平面失败：请重新设置工作平面后再修剪。')
  }
  const plane = trimPlaneOf(cplane, args.offset, args.keepSide)
  if (!plane.ok) return fail(plane.message)

  if (brepSession === null || typeof brepSession.trim !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const ensured = await ensureKernelSurfaceId(surfaceSession, document, found.object)
  if (ensured.error !== undefined) return fail(ensured.error)
  const outcome = await brepSession.trim(ensured.surfaceId, plane.plane)
  if (outcome?.ok !== true) return fail(resultMessage(outcome) || '修剪曲面失败。')
  return completeBrepOutcome(brepSession, outcome)
}

/** 实体会话快照；没有注入/读失败都按“未就绪”处理，不抛给模型循环。 */
function bodyStateOf(getBodies) {
  if (typeof getBodies !== 'function') return null
  try {
    const state = getBodies()
    return isRecord(state) ? state : null
  } catch {
    return null
  }
}

/** B-rep 编辑前置检查：内核就绪 + 目标 body 存在（借用命令层同一份规则）。 */
function prepareBrepTarget(getBodies, bodyIds, required) {
  const state = bodyStateOf(getBodies)
  if (state === null) {
    return { error: '实体会话尚未就绪：三维视口还在加载，请稍后重试。' }
  }
  const reason = brepSelectionReason(state, { bodyIds }, required)
  if (reason !== null) return { error: reason }
  return { state }
}

/** 六种实体 B-rep 编辑的公共执行体：apply → tessellate → 摘要。 */
async function runBrepOperation(brepSession, getBodies, op, bodyIds) {
  if (brepSession === null || typeof brepSession.apply !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const target = prepareBrepTarget(getBodies, bodyIds, bodyIds.length)
  if (target.error !== undefined) return fail(target.error)
  const outcome = await brepSession.apply(op)
  if (outcome?.ok !== true) return fail(resultMessage(outcome) || 'B-rep 操作失败。')
  return completeBrepOutcome(brepSession, outcome)
}

/** bodyId 允许字符串或数字（内核 body id 两种形态都有；ParamShape 无 union）。 */
function normalizeBodyId(value) {
  if (typeof value === 'string' && value.trim() !== '') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

/** 正数参数（半径/壁厚/距离）；失败时给可操作中文。 */
function requirePositiveNumber(value, field, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) {
    return { error: `${label}必须是大于 0 的有限数字，收到 ${JSON.stringify(value)}。`, issues: [`${field}：应 > 0`] }
  }
  return { value }
}

async function filletBody(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  const radius = requirePositiveNumber(args.radius, 'radius', '圆角半径')
  if (radius.error !== undefined) return fail(radius.error, radius.issues)
  return runBrepOperation(
    brepSession,
    getBodies,
    { kind: 'fillet', bodyId, radius: radius.value },
    [bodyId],
  )
}

async function chamferBody(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  const distance = requirePositiveNumber(args.distance, 'distance', '倒角距离')
  if (distance.error !== undefined) return fail(distance.error, distance.issues)
  return runBrepOperation(
    brepSession,
    getBodies,
    { kind: 'chamfer', bodyId, distance: distance.value },
    [bodyId],
  )
}

async function shellBody(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  const thickness = requirePositiveNumber(args.thickness, 'thickness', '抽壳壁厚')
  if (thickness.error !== undefined) return fail(thickness.error, thickness.issues)
  const faceIds = normalizeFaceIds(args.faceIds)
  if (!faceIds.ok) return fail(faceIds.message, ['faceIds：应为非负整数数组'])
  const op = { kind: 'shell', bodyId, thickness: thickness.value }
  // 空数组＝封闭空腔：与命令层同口径，连 faceIds 字段都不发。
  if (faceIds.faceIds !== null) op.faceIds = faceIds.faceIds
  return runBrepOperation(brepSession, getBodies, op, [bodyId])
}

async function offsetBody(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  if (
    typeof args.distance !== 'number' ||
    !Number.isFinite(args.distance) ||
    args.distance === 0
  ) {
    return fail(`偏移距离必须是非零有限数字，收到 ${JSON.stringify(args.distance)}。`, [
      'distance：应非零',
    ])
  }
  return runBrepOperation(
    brepSession,
    getBodies,
    { kind: 'offset', bodyId, distance: args.distance },
    [bodyId],
  )
}

async function thickenBody(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  const thickness = requirePositiveNumber(args.thickness, 'thickness', '加厚厚度')
  if (thickness.error !== undefined) return fail(thickness.error, thickness.issues)
  // 对实体加厚可能被内核以 422 拒绝：这是明确错误，原文透传，不提前伪造结果。
  return runBrepOperation(
    brepSession,
    getBodies,
    { kind: 'thicken', bodyId, thickness: thickness.value },
    [bodyId],
  )
}

async function sectionBodies(brepSession, getBodies, args) {
  const bodyId = normalizeBodyId(args.bodyId)
  if (bodyId === null) return fail('bodyId 必须是非空字符串或数字（见 cad.list_bodies）。', ['bodyId：无效'])
  const otherBodyId = normalizeBodyId(args.otherBodyId)
  if (otherBodyId === null) {
    return fail('otherBodyId 必须是非空字符串或数字（见 cad.list_bodies）。', [
      'otherBodyId：无效',
    ])
  }
  if (String(bodyId) === String(otherBodyId)) {
    return fail('截面的两个实体不能是同一个：bodyId 与 otherBodyId 必须不同。', [
      'otherBodyId：不能与 bodyId 相同',
    ])
  }
  return runBrepOperation(
    brepSession,
    getBodies,
    { kind: 'section', bodyId, otherBodyId },
    [bodyId, otherBodyId],
  )
}

/** 列出实体会话里的 bodyId（B-rep 工具的输入来源），带体积/质量/面数摘要。 */
function listBodies(getBodies) {
  const state = bodyStateOf(getBodies)
  if (state === null) {
    return fail('实体会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const order = []
  const byKey = new Map()
  const add = (bodyId) => {
    if (typeof bodyId !== 'string' && typeof bodyId !== 'number') return
    if (String(bodyId) === '') return
    const key = String(bodyId)
    if (byKey.has(key)) return
    byKey.set(key, { bodyId })
    order.push(key)
  }
  const patch = (bodyId, extra) => {
    const key = String(bodyId)
    if (!byKey.has(key)) return
    const entry = byKey.get(key)
    for (const [field, value] of Object.entries(extra)) {
      if (value !== undefined && value !== null && !(field in entry)) entry[field] = value
    }
  }
  for (const body of Array.isArray(state.bodies) ? state.bodies : []) {
    if (!isRecord(body)) continue
    add(body.bodyId)
    patch(body.bodyId, {
      mass: Number.isFinite(body.mass) ? body.mass : undefined,
      faceCount: Number.isInteger(body.faceCount) ? body.faceCount : undefined,
      triangleCount: Number.isInteger(body.triangleCount) ? body.triangleCount : undefined,
    })
  }
  const kernel = isRecord(state.kernel) ? state.kernel : {}
  for (const body of Array.isArray(kernel.bodies) ? kernel.bodies : []) {
    if (!isRecord(body)) continue
    add(body.bodyId)
    patch(body.bodyId, {
      volume: Number.isFinite(body.volume) ? body.volume : undefined,
      mass: Number.isFinite(body.mass) ? body.mass : undefined,
    })
  }
  for (const bodyId of Array.isArray(kernel.bodyIds) ? kernel.bodyIds : []) {
    add(bodyId)
  }
  const bodies = order.map((key) => {
    const entry = byKey.get(key)
    const summary = { bodyId: entry.bodyId }
    for (const field of ['volume', 'mass']) {
      if (Number.isFinite(entry[field])) summary[field] = entry[field]
    }
    for (const field of ['faceCount', 'triangleCount']) {
      if (Number.isInteger(entry[field])) summary[field] = entry[field]
    }
    return summary
  })
  const value = {
    count: bodies.length,
    bodies,
    selectedBodyIds: Array.isArray(state.selectedBodyIds)
      ? state.selectedBodyIds.filter((id) => typeof id === 'string' || typeof id === 'number')
      : [],
    kernel: {
      ready: kernel.ready === true,
      ...(typeof kernel.message === 'string' && kernel.message !== ''
        ? { message: kernel.message }
        : {}),
      ...(typeof kernel.version === 'string' ? { version: kernel.version } : {}),
    },
  }
  return ok(value)
}

/* ─────────── 阶段 4（P280）：曲面历史编辑 / 多重曲面 / 块 ─────────── */

/**
 * 三维内核状态快照（`solidSession.getState()` 的 `kernel`/`busy`）。
 *
 * Join / 按曲线修剪 / 偏移 / 壳 / 多重曲面捕获这些命令在“选对没有”之外还有
 * “内核能不能算”的前提；命令层用 `surfaceHistoryReason` / `surfaceEditReason`
 * 判它。AI 工具按 id 点名，同样把快照交给那**同一份**判定，避免按钮与工具
 * 给出两种结论。未注入时返回 undefined，reason 会给出“三维内核未就绪”，
 * 不伪造 ready。
 */
function kernelStateOf(getKernelState) {
  if (typeof getKernelState !== 'function') return undefined
  try {
    const state = getKernelState()
    return isRecord(state) ? state : undefined
  } catch {
    return undefined
  }
}

/** 原生曲线网会话快照：命令层读 `controlNetSession.getState().status`。 */
function nativeSurfaceStateOf(getNativeSurfaceState) {
  if (typeof getNativeSurfaceState !== 'function') return null
  try {
    const state = getNativeSurfaceState()
    if (!isRecord(state)) return null
    return { nativeStatus: isRecord(state.status) ? state.status : null }
  } catch {
    return null
  }
}

/** 原生 B-rep 能力快照：命令层读 `brepSession.state().nativeStatus`。 */
function nativeBrepStateOf(brepSession) {
  if (brepSession === null || brepSession === undefined) return { nativeStatus: null }
  if (typeof brepSession.state !== 'function') return { nativeStatus: null }
  try {
    const state = brepSession.state()
    return { nativeStatus: isRecord(state) ? state.nativeStatus : null }
  } catch {
    return { nativeStatus: null }
  }
}

/** 历史曲面编辑需要两条内核会话：重建链（surface）与预览/捕获链（brep）。 */
function surfaceChainSessionsReason(surfaceSession, brepSession) {
  if (surfaceSession === null || typeof surfaceSession.chainSteps !== 'function') {
    return '曲面内核会话尚未就绪：三维视口还在加载，请稍后重试。'
  }
  if (
    brepSession === null ||
    (typeof brepSession.previewChain !== 'function' && typeof brepSession.buildChain !== 'function')
  ) {
    return 'B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。'
  }
  return null
}

/** 曲面重建链步骤；失败原文透传（不把内核 503 改写成“操作失败”）。 */
async function chainStepsOf(surfaceSession, objectId) {
  const chain = await surfaceSession.chainSteps(objectId)
  if (chain?.ok !== true) {
    return { error: resultMessage(chain) || `曲面 ${objectId} 的内核重建链不可用。` }
  }
  if (!Array.isArray(chain.steps) || chain.steps.length === 0) {
    return { error: `曲面 ${objectId} 的内核重建链为空，无法继续。` }
  }
  return { steps: chain.steps }
}

/** 写文档前先用内核预览一条重建链；失败时调用方零写入。 */
async function previewChainOf(brepSession, steps, label) {
  const preview = await brepSession.previewChain(steps)
  if (preview?.ok !== true) {
    const message = resultMessage(preview)
    return {
      error:
        message === '' ? `${label}预览失败：内核没有返回结果。` : `${label}预览失败：${message}`,
    }
  }
  return { result: isRecord(preview.result) ? preview.result : {} }
}

/** 历史曲面编辑成功：新建 1 个文档对象 + 内核预览摘要（不带整份文档）。 */
function surfaceHistoryValue(result, id, extra) {
  return ok(
    changeValue(result.document, result.history, id === null ? [] : [id], {
      ...(id === null ? {} : { id }),
      ...(extra ?? {}),
    }),
  )
}

/** 多重曲面读数：只回 id + 面/边索引，不回 B-Rep 字节与整张点表。 */
function requirePolysurfaceObject(document, id, field) {
  if (typeof id !== 'string' || id === '') {
    return { error: `${field} 必须是非空的多重曲面 id。` }
  }
  const object = findObject(document, id)
  if (object === undefined) {
    return { error: `${field} 引用的对象 ${id} 不存在；请先用 cad.list_objects 查看可用 id。` }
  }
  if (object.kind !== 'polysurface') {
    return { error: `${field} 引用的 ${id} 是 ${object.kind}，不是多重曲面（polysurface）。` }
  }
  return { object }
}

/**
 * 面号/边号数组：非负整数、去重、升序、可选上界。
 *
 * 多重曲面的面/边号是 0 基拓扑索引（来自 `cad.get_polysurface`），不是文档
 * 对象 id；这里先拦“负数/小数/越界”，让内核请求要么合法、要么根本发不出去。
 */
function parseIndexList(value, field, label, max) {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: `${field} 必须是非空的${label}数组。` }
  }
  const indices = []
  for (const item of value) {
    if (!Number.isInteger(item) || item < 0) {
      return {
        error: `${field} 的每一项都必须是非负整数（${label}，0 基），收到 ${JSON.stringify(item)}。`,
        issues: [`${field}：应为非负整数数组`],
      }
    }
    if (max !== undefined && item >= max) {
      return {
        error: `${field} 含越界${label} ${item}（该对象共 ${max} 个，0 基）。`,
        issues: [`${field}：${item} 越界`],
      }
    }
    if (!indices.includes(item)) indices.push(item)
  }
  indices.sort((left, right) => left - right)
  return { indices }
}

/**
 * 把一组「按 id 点名」的曲面拼成选择快照，复用命令层的历史编辑判定。
 *
 * 与阶段 1 的曲线工具同一思路：不复制一套“这个选择够不够/是不是曲面”的规则，
 * 让 AI 与按钮对同一个输入给同一个答案。
 */
function surfaceSelectionState(document, ids) {
  return selectionState(document, ids)
}

/** 打开文档 + 解析 id 的公共前缀（参数错误一次说清，不逐个发请求）。 */
function documentForTool(session) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return { error: loaded.error }
  return { document: loaded.document }
}

/* ── 曲面历史编辑（Join / 按曲线修剪 / 恢复修剪 / 偏移 / 壳 / 曲线网 / 边圆角） ── */

async function joinSurfaces(session, surfaceSession, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.objectIds, 'objectIds', '曲面对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['objectIds：应为曲面对象 id 数组'])
  const reason = surfaceHistoryReason(
    surfaceSelectionState(document, ids.value),
    kernelStateOf(getKernelState),
    'join',
  )
  if (reason !== null) return fail(reason)
  const sessions = surfaceChainSessionsReason(surfaceSession, brepSession)
  if (sessions !== null) return fail(sessions)
  const payload = buildJoinPayload(ids.value)
  if (payload.ok !== true) return fail(payload.message)

  const steps = []
  for (const id of ids.value) {
    const chain = await chainStepsOf(surfaceSession, id)
    if (chain.error !== undefined) return fail(chain.error)
    steps.push(...chain.steps)
  }
  steps.push({ type: 'sew', sourceCount: ids.value.length })
  const preview = await previewChainOf(brepSession, steps, '连接曲面')
  if (preview.error !== undefined) return fail(preview.error)

  const created = await session.create(payload.payload)
  if (created?.ok !== true) return passthrough(created ?? {})
  const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
  const extra = { kind: 'joined-surface', sources: ids.value }
  if (Number.isFinite(preview.result.area)) extra.area = preview.result.area
  if (Number.isInteger(preview.result.faceCount)) extra.faceCount = preview.result.faceCount
  return surfaceHistoryValue(created, id, extra)
}

async function trimSurfaceByCurve(session, surfaceSession, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const surface = requireSurfaceObject(document, args.objectId, 'objectId')
  if (surface.error !== undefined) return fail(surface.error)
  const cutterIds = parseIds(args.cutterIds, 'cutterIds', '闭合边界曲线 id')
  if (cutterIds.error !== undefined) {
    return fail(cutterIds.error, ['cutterIds：应为闭合曲线 id 数组'])
  }
  if (!SURFACE_TRIM_CURVE_KEEPS.includes(args.keep)) {
    return fail(
      `keep 必须是 ${SURFACE_TRIM_CURVE_KEEPS.join(' / ')}（当前 ${JSON.stringify(args.keep)}）。`,
      [`keep：应为 ${SURFACE_TRIM_CURVE_KEEPS.join(' 或 ')}`],
    )
  }
  // 命令层同一份“恰好 1 个曲面 + ≥1 条闭合曲线”判定。
  const synthetic = surfaceSelectionState(document, [args.objectId, ...cutterIds.value])
  const reason = surfaceHistoryReason(synthetic, kernelStateOf(getKernelState), 'trim-curve')
  if (reason !== null) return fail(reason)
  const polygons = resolveTrimCutterPolygons(synthetic)
  if (polygons.ok !== true) return fail(polygons.message)
  const payload = buildTrimCurvePayload(args.objectId, cutterIds.value, args.keep)
  if (payload.ok !== true) return fail(payload.message)
  const sessions = surfaceChainSessionsReason(surfaceSession, brepSession)
  if (sessions !== null) return fail(sessions)

  const chain = await chainStepsOf(surfaceSession, args.objectId)
  if (chain.error !== undefined) return fail(chain.error)
  const steps = [
    ...chain.steps,
    {
      type: 'trim',
      keep: args.keep,
      cutters: polygons.polygons.map((points) => ({ points })),
    },
  ]
  const preview = await previewChainOf(brepSession, steps, '按曲线修剪')
  if (preview.error !== undefined) return fail(preview.error)

  const created = await session.create(payload.payload)
  if (created?.ok !== true) return passthrough(created ?? {})
  const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
  const extra = {
    kind: 'trimmed-surface',
    source: args.objectId,
    cutters: cutterIds.value,
    keep: args.keep,
  }
  if (Number.isFinite(preview.result.area)) extra.area = preview.result.area
  return surfaceHistoryValue(created, id, extra)
}

async function untrimSurface(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requireObject(document, args.objectId)
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  if (object.kind !== 'trimmed-surface') {
    return fail(
      `恢复修剪只接受修剪面（trimmed-surface）；${object.id} 是 ${String(object.kind)}。`,
    )
  }
  const source = typeof object.source === 'string' && object.source !== '' ? object.source : null
  const removed = await session.remove(object.id)
  if (removed?.ok !== true) return passthrough(removed ?? {})
  return ok(
    changeValue(removed.document, removed.history, [], {
      deleted: typeof removed.deleted === 'string' ? removed.deleted : object.id,
      source,
    }),
  )
}

/** OffsetSrf / Shell 共用的“链尾追加一步 + 预览 + 写历史对象”流程。 */
async function scalarSurfaceEdit(
  session,
  surfaceSession,
  brepSession,
  getKernelState,
  args,
  spec,
) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const value = args[spec.param]
  const reason = surfaceEditReason(
    surfaceSelectionState(document, [args.objectId]),
    kernelStateOf(getKernelState),
    'scalar',
  )
  if (reason !== null) return fail(reason)
  const payload = spec.build(args.objectId, value)
  if (payload.ok !== true) return fail(payload.message)
  const sessions = surfaceChainSessionsReason(surfaceSession, brepSession)
  if (sessions !== null) return fail(sessions)

  const chain = await chainStepsOf(surfaceSession, args.objectId)
  if (chain.error !== undefined) return fail(chain.error)
  const steps = [...chain.steps, spec.step(value)]
  const preview = await previewChainOf(brepSession, steps, spec.label)
  if (preview.error !== undefined) return fail(preview.error)

  const created = await session.create(payload.payload)
  if (created?.ok !== true) return passthrough(created ?? {})
  const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
  const extra = { kind: payload.payload.kind, source: args.objectId, [spec.param]: value }
  if (Number.isFinite(preview.result.area)) extra.area = preview.result.area
  if (Number.isFinite(preview.result.volume)) extra.volume = preview.result.volume
  return surfaceHistoryValue(created, id, extra)
}

async function offsetSurface(session, surfaceSession, brepSession, getKernelState, args) {
  return scalarSurfaceEdit(session, surfaceSession, brepSession, getKernelState, args, {
    param: 'distance',
    label: '偏移曲面',
    build: buildOffsetSurfacePayload,
    step: (distance) => ({ type: 'offset', distance }),
  })
}

async function shellSurface(session, surfaceSession, brepSession, getKernelState, args) {
  return scalarSurfaceEdit(session, surfaceSession, brepSession, getKernelState, args, {
    param: 'thickness',
    label: '壳曲面',
    build: buildShellSurfacePayload,
    step: (thickness) => ({ type: 'shell', thickness }),
  })
}

async function networkSurface(session, nativeSurfaceSession, getKernelState, getNativeSurfaceState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.curveIds, 'curveIds', '开放曲线 id')
  if (ids.error !== undefined) return fail(ids.error, ['curveIds：应为曲线 id 数组'])
  const synthetic = surfaceSelectionState(document, ids.value)
  const reason = surfaceNetworkReason(
    synthetic,
    kernelStateOf(getKernelState),
    nativeSurfaceStateOf(getNativeSurfaceState),
  )
  if (reason !== null) return fail(reason)
  const resolved = resolveNetworkSurfaceSpec(synthetic)
  if (resolved.ok !== true) return fail(resolved.message)
  if (nativeSurfaceSession === null || typeof nativeSurfaceSession.networkSurface !== 'function') {
    return fail('原生曲面会话尚未就绪：无法执行曲线网建面，请稍后重试。')
  }
  const result = await nativeSurfaceSession.networkSurface(resolved.spec)
  if (result?.ok !== true) return passthrough(result ?? {})
  const snapshot = result.snapshot
  const payload = buildNetworkSurfacePayload(snapshot)
  if (payload.ok !== true) return fail(payload.message)
  const created = await session.create(payload.payload)
  if (created?.ok !== true) return passthrough(created ?? {})
  const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
  const extra = { kind: 'polysurface', curveCount: resolved.curves.length }
  if (Number.isFinite(snapshot.area)) extra.area = snapshot.area
  if (snapshot.valid === true) extra.valid = true
  if (typeof snapshot.mode === 'string') extra.mode = snapshot.mode
  return surfaceHistoryValue(created, id, extra)
}

async function matchSurface(
  session,
  nativeSurfaceSession,
  getKernelState,
  getNativeSurfaceState,
  args,
) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  for (const [field, value] of [
    ['sourceId', args.sourceId],
    ['targetId', args.targetId],
  ]) {
    if (typeof value !== 'string' || value === '') return fail(`${field} 必须是非空对象 id。`)
    const object = findObject(document, value)
    if (object === undefined) {
      return fail(`${field} 引用的对象 ${value} 不存在；请先用 cad.list_objects 查看可用 id。`)
    }
    if (!isNurbsSurfaceObject(object)) {
      return fail(
        `${field} 引用的 ${value} 是 ${object.kind}，不是 NURBS 控制网面（nurbs-surface）；` +
          '曲面匹配只改控制网极点，不接受参数曲面/多重曲面。',
      )
    }
  }
  if (args.sourceId === args.targetId) {
    return fail('sourceId 与 targetId 不能是同一个对象（匹配需要一条目标边）。')
  }
  const synthetic = surfaceSelectionState(document, [args.sourceId, args.targetId])
  const reason = surfaceMatchReason(
    synthetic,
    kernelStateOf(getKernelState),
    nativeSurfaceStateOf(getNativeSurfaceState),
  )
  if (reason !== null) return fail(reason)
  const resolved = resolveSurfaceMatchSpec(synthetic, {
    continuity: args.continuity,
    sourceSide: args.sourceSide,
    targetSide: args.targetSide,
  })
  if (resolved.ok !== true) return fail(resolved.message)
  if (nativeSurfaceSession === null || typeof nativeSurfaceSession.matchSurface !== 'function') {
    return fail('原生曲面会话尚未就绪：无法执行曲面匹配，请稍后重试。')
  }
  const result = await nativeSurfaceSession.matchSurface(resolved.spec)
  if (result?.ok !== true) return passthrough(result ?? {})
  const snapshot = result.snapshot
  const patch = buildMatchSurfacePatch(resolved.source, snapshot)
  if (patch.ok !== true) return fail(patch.message)
  const deviation = isRecord(snapshot.deviation) ? snapshot.deviation : {}
  const extra = {
    sourceId: resolved.source.id,
    targetId: resolved.target.id,
    continuity: resolved.spec.continuity,
    sourceSide: resolved.spec.sourceSide,
    targetSide: resolved.spec.targetSide,
    orientation: snapshot.orientation,
    changed: snapshot.changed === true,
    ...(Number.isFinite(deviation.maxPosition) ? { maxPosition: deviation.maxPosition } : {}),
    ...(Number.isFinite(deviation.maxNormalAngleDeg)
      ? { maxNormalAngleDeg: deviation.maxNormalAngleDeg }
      : {}),
    ...(Number.isFinite(deviation.maxCurvatureDelta)
      ? { maxCurvatureDelta: deviation.maxCurvatureDelta }
      : {}),
    summary: matchSurfaceReport(snapshot),
  }
  if (snapshot.changed === false) {
    const state = stateOf(session)
    return ok(changeValue(state?.document, state?.history, [], extra))
  }
  // keepTarget=false：在同一条 undo 里更新源面并删除目标对象。删除受引用保护，
  // 被其它对象引用时服务端拒绝，整条事务零写入（不会出现"源面改了、目标没删"）。
  const keepTarget = args.keepTarget !== false
  const result2 = keepTarget
    ? await session.update(resolved.source.id, patch.patch)
    : await session.script([
        { op: 'update', patches: [{ id: resolved.source.id, patch: patch.patch }] },
        { op: 'delete', ids: [resolved.target.id] },
      ])
  if (result2?.ok !== true) return passthrough(result2 ?? {})
  if (typeof session.select === 'function' && keepTarget) session.select(resolved.source.id)
  return surfaceHistoryValue(result2, resolved.source.id, extra)
}

async function filletPolysurfaceEdges(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requirePolysurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
  if (edgeCount === 0) {
    return fail(`多重曲面 ${object.id} 没有边拓扑，无法倒圆角；请先 cad.rebuild_polysurface。`)
  }
  const edges = parseIndexList(args.edgeIndices, 'edgeIndices', '边号', edgeCount)
  if (edges.error !== undefined) return fail(edges.error, edges.issues)
  if (typeof args.radius !== 'number' || !Number.isFinite(args.radius) || args.radius <= 0) {
    return fail('radius 必须是大于 0 的有限数（米）。', ['radius：应为正有限数'])
  }
  if (brepSession === null || typeof brepSession.filletEdges !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  // 能力判据与命令层同一句：wasm 恒不支持，只有 native sidecar 声明 filletBrepEdges 才可用。
  const capability = surfacePolyFilletReason(
    surfaceSelectionState(document, [object.id]),
    kernelStateOf(getKernelState),
    nativeBrepStateOf(brepSession),
  )
  if (capability !== null) return fail(capability)

  // 与命令层一致：把文档边号换算成首/中/尾几何选择器，让 sidecar 在本地形状上
  // 匹配；文档 topology.edges 可能把一条几何边按相邻面重复成两条，直接传边号会错位。
  const edgeSelectors = []
  for (const edgeIndex of edges.indices) {
    const edge = object.topology?.edges?.[edgeIndex]
    const points = Array.isArray(edge?.points) ? edge.points : []
    if (points.length < 2) {
      return fail(
        `边 ${edgeIndex} 缺少折线端点，无法在原生侧定位；请先 cad.rebuild_polysurface 再试。`,
      )
    }
    const sample = (index) => {
      const point = points[index]
      return [point[0], point[1], point[2]]
    }
    const selectorPoints = [sample(0)]
    if (points.length > 2) selectorPoints.push(sample(Math.floor(points.length / 2)))
    selectorPoints.push(sample(points.length - 1))
    edgeSelectors.push({ points: selectorPoints, tolerance: 0.02 })
  }

  const computed = await brepSession.filletEdges(object.brep, {
    edgeSelectors,
    radius: args.radius,
  })
  if (computed?.ok !== true) return passthrough(computed ?? {})
  const snapshot = computed.snapshot
  const checked = checkPolySurfaceRebuild(object, snapshot)
  if (checked.ok !== true) return fail(checked.message)
  const rebuilt = await session.recapturePolySurface(object.id, snapshot)
  if (rebuilt?.ok !== true) return passthrough(rebuilt ?? {})
  const extra = {
    objectId: object.id,
    edgeCount: edges.indices.length,
    radius: args.radius,
    faceCount: checked.nextFaceCount,
    area: checked.nextArea,
    faceCountChanged: checked.faceCountChanged,
  }
  if (Number.isFinite(snapshot.volume)) extra.volume = snapshot.volume
  return ok(
    changeValue(rebuilt.document, rebuilt.history, [object.id], {
      id: object.id,
      ...extra,
    }),
  )
}

/** 解析 BlendEdge 的半径参数：常量 / 两端不同 / 变半径控制点三者恰好一组。 */
function resolveBlendRadiusArgs(args) {
  const hasRadius = typeof args.radius === 'number'
  const hasTwo = typeof args.startRadius === 'number' || typeof args.endRadius === 'number'
  const hasPoints = Array.isArray(args.radiusPoints) && args.radiusPoints.length > 0
  if ((hasRadius ? 1 : 0) + (hasTwo ? 1 : 0) + (hasPoints ? 1 : 0) !== 1) {
    return {
      error:
        '半径需要 radius（常量）、startRadius+endRadius（两端不同）或 radiusPoints（变半径）恰好一组。',
    }
  }
  if (hasRadius) {
    if (!Number.isFinite(args.radius) || args.radius <= 0) {
      return { error: 'radius 必须是大于 0 的有限数（米）。' }
    }
    return { radius: args.radius }
  }
  if (hasTwo) {
    if (
      !Number.isFinite(args.startRadius) ||
      args.startRadius <= 0 ||
      !Number.isFinite(args.endRadius) ||
      args.endRadius <= 0
    ) {
      return { error: 'startRadius/endRadius 必须是大于 0 的有限数（米）。' }
    }
    return {
      radiusLaw: {
        type: 'two-radii',
        startRadius: args.startRadius,
        endRadius: args.endRadius,
      },
    }
  }
  const points = []
  for (let index = 0; index < args.radiusPoints.length; index += 1) {
    const point = args.radiusPoints[index]
    if (
      !isRecord(point) ||
      typeof point.t !== 'number' ||
      !Number.isFinite(point.t) ||
      point.t < 0 ||
      point.t > 1 ||
      typeof point.radius !== 'number' ||
      !Number.isFinite(point.radius) ||
      point.radius <= 0
    ) {
      return {
        error: `radiusPoints[${index}] 必须是 {t ∈ [0,1], radius > 0}。`,
      }
    }
    points.push({ t: point.t, radius: point.radius })
  }
  return { radiusLaw: { type: 'variable', points } }
}

async function blendPolysurfaceEdges(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requirePolysurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
  if (edgeCount === 0) {
    return fail(`多重曲面 ${object.id} 没有边拓扑，无法边混接；请先 cad.rebuild_polysurface。`)
  }
  const edges = parseIndexList(args.edgeIndices, 'edgeIndices', '边号', edgeCount)
  if (edges.error !== undefined) return fail(edges.error, edges.issues)
  const continuity = args.continuity ?? 'G1'
  if (continuity !== 'G1' && continuity !== 'G2') {
    return fail('continuity 只支持 G1 / G2。', ['continuity：应为 G1/G2'])
  }
  const radiusArgs = resolveBlendRadiusArgs(args)
  if (radiusArgs.error !== undefined) return fail(radiusArgs.error)
  if (brepSession === null || typeof brepSession.blendEdges !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const capability = surfacePolyBlendReason(
    surfaceSelectionState(document, [object.id]),
    kernelStateOf(getKernelState),
    nativeBrepStateOf(brepSession),
  )
  if (capability !== null) return fail(capability)

  const selectorResult = buildPolyEdgeSelectors(object, edges.indices)
  if (selectorResult.ok !== true) return fail(selectorResult.message)
  const computed = await brepSession.blendEdges(object.brep, {
    edgeSelectors: selectorResult.selectors,
    continuity,
    ...(radiusArgs.radius === undefined ? {} : { radius: radiusArgs.radius }),
    ...(radiusArgs.radiusLaw === undefined ? {} : { radiusLaw: radiusArgs.radiusLaw }),
  })
  if (computed?.ok !== true) return passthrough(computed ?? {})
  const snapshot = computed.snapshot
  const checked = checkPolySurfaceRebuild(object, snapshot)
  if (checked.ok !== true) return fail(checked.message)
  const rebuilt = await session.recapturePolySurface(object.id, snapshot)
  if (rebuilt?.ok !== true) return passthrough(rebuilt ?? {})
  const extra = {
    objectId: object.id,
    edgeCount: edges.indices.length,
    continuity,
    faceCount: checked.nextFaceCount,
    area: checked.nextArea,
    faceCountChanged: checked.faceCountChanged,
    radiusMode: radiusArgs.radius !== undefined ? 'constant' : radiusArgs.radiusLaw.type,
  }
  if (Number.isFinite(snapshot.volume)) extra.volume = snapshot.volume
  return ok(
    changeValue(rebuilt.document, rebuilt.history, [object.id], {
      id: object.id,
      ...extra,
    }),
  )
}

async function blendPolysurfaceSurfaces(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requirePolysurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
  if (edgeCount === 0) {
    return fail(`多重曲面 ${object.id} 没有边拓扑，无法面混接；请先 cad.rebuild_polysurface。`)
  }
  const edges = parseIndexList(args.edgeIndices, 'edgeIndices', '边号', edgeCount)
  if (edges.error !== undefined) return fail(edges.error, edges.issues)
  if (edges.indices.length !== 2) {
    return fail('面混接需要恰好 2 条边（同一个自由边界环上的开放边界边）。')
  }
  const continuity = args.continuity ?? 'G0'
  if (continuity !== 'G0' && continuity !== 'G1') {
    return fail('continuity 只支持 G0 / G1；G2 面混接明确不支持。', ['continuity：应为 G0/G1'])
  }
  const output = args.output ?? 'shell'
  if (output !== 'face' && output !== 'shell') {
    return fail('output 只支持 face / shell。')
  }
  if (brepSession === null || typeof brepSession.blendSurfaces !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const capability = surfaceBlendReason(
    surfaceSelectionState(document, [object.id]),
    kernelStateOf(getKernelState),
    nativeBrepStateOf(brepSession),
  )
  if (capability !== null) return fail(capability)

  const selectorResult = buildPolyEdgeSelectors(object, edges.indices)
  if (selectorResult.ok !== true) return fail(selectorResult.message)
  const computed = await brepSession.blendSurfaces(object.brep, {
    edgeSelectors: selectorResult.selectors,
    continuity,
    output,
  })
  if (computed?.ok !== true) return passthrough(computed ?? {})
  const snapshot = computed.snapshot
  const checked = checkPolySurfaceRebuild(object, snapshot)
  if (checked.ok !== true) return fail(checked.message)
  const rebuilt = await session.recapturePolySurface(object.id, snapshot)
  if (rebuilt?.ok !== true) return passthrough(rebuilt ?? {})
  const extra = {
    objectId: object.id,
    edgeCount: 2,
    continuity,
    output,
    faceCount: checked.nextFaceCount,
    area: checked.nextArea,
    faceCountChanged: checked.faceCountChanged,
  }
  if (Number.isFinite(snapshot.volume)) extra.volume = snapshot.volume
  if (Number.isFinite(snapshot.g1Error)) extra.g1Error = snapshot.g1Error
  return ok(
    changeValue(rebuilt.document, rebuilt.history, [object.id], {
      id: object.id,
      ...extra,
    }),
  )
}

/**
 * 面级反修剪（P307）：对 1 个多重曲面的 1 张面恢复自然参数域。
 *
 * 与命令层同一判据（`surfacePolyUntrimReason`：文档后端 + 原生 `brepUntrim`）
 * 和同一条写回路径（`recapturePolySurface`，一条 undo）。只支持 B 样条面：
 * 解析面由 sidecar 明确拒绝；结果壳开放是几何事实，原样返回 `closed`/
 * `freeEdgeCount`，不伪造"已恢复"。
 */
async function untrimPolysurfaceFace(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requirePolysurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const faceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
  if (faceCount === 0) {
    return fail(`多重曲面 ${object.id} 没有面拓扑，无法反修剪；请先 cad.rebuild_polysurface。`)
  }
  if (!Number.isInteger(args.faceIndex) || args.faceIndex < 0 || args.faceIndex >= faceCount) {
    return fail(
      `faceIndex 必须是 0..${faceCount - 1} 的整数（${object.id} 共 ${faceCount} 张面，0 基；` +
        '见 cad.get_polysurface）。',
      [`faceIndex：应为 0..${faceCount - 1} 的整数`],
    )
  }
  if (brepSession === null || typeof brepSession.untrimFace !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  // 能力判据与命令层同一句：wasm 恒不支持，只有 native sidecar 声明 untrimBrepFace 才可用。
  const capability = surfacePolyUntrimReason(
    surfaceSelectionState(document, [object.id]),
    kernelStateOf(getKernelState),
    nativeBrepStateOf(brepSession),
  )
  if (capability !== null) return fail(capability)

  const computed = await brepSession.untrimFace(object.brep, args.faceIndex)
  if (computed?.ok !== true) return passthrough(computed ?? {})
  const snapshot = computed.snapshot
  const checked = checkPolySurfaceRebuild(object, snapshot)
  if (checked.ok !== true) return fail(checked.message)
  const rebuilt = await session.recapturePolySurface(object.id, snapshot)
  if (rebuilt?.ok !== true) return passthrough(rebuilt ?? {})
  const extra = {
    objectId: object.id,
    faceIndex: args.faceIndex,
    faceCount: checked.nextFaceCount,
    area: checked.nextArea,
    faceCountChanged: checked.faceCountChanged,
    closed: snapshot.closed === true,
  }
  if (Number.isFinite(snapshot.previousFaceArea)) extra.previousFaceArea = snapshot.previousFaceArea
  if (Number.isFinite(snapshot.newFaceArea)) extra.newFaceArea = snapshot.newFaceArea
  if (Number.isFinite(snapshot.freeEdgeCount)) extra.freeEdgeCount = snapshot.freeEdgeCount
  return ok(
    changeValue(rebuilt.document, rebuilt.history, [object.id], {
      id: object.id,
      ...extra,
    }),
  )
}

/* ── 多重曲面（读 / 捕获 / 提取面 / 炸开 / 分割 / 重建） ── */

function getPolysurface(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const found = requirePolysurfaceObject(loaded.document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const topology = isRecord(object.topology) ? object.topology : {}
  const faces = Array.isArray(topology.faces)
    ? topology.faces.map((face, index) => {
        const entry = { index }
        if (Number.isFinite(face?.area)) entry.area = face.area
        return entry
      })
    : []
  const edges = Array.isArray(topology.edges)
    ? topology.edges.map((edge, index) => ({
        index,
        faceIndices: Array.isArray(edge?.faceIndices)
          ? edge.faceIndices.filter((value) => Number.isInteger(value) && value >= 0)
          : [],
        pointCount: Array.isArray(edge?.points) ? edge.points.length : 0,
      }))
    : []
  const value = {
    id: object.id,
    layerId: object.layerId,
    area: object.area,
    valid: object.valid === true,
    solid: topology.solid === true,
    faceCount: faces.length,
    edgeCount: edges.length,
    faces,
    edges,
    sources: Array.isArray(object.sources)
      ? object.sources.filter((id) => typeof id === 'string' && id !== '')
      : [],
    // 单对象详情：默认带全量元数据（一条结果不会撑爆上下文）。
    ...userMetaFields(object),
  }
  if (Array.isArray(object.editHistory) && object.editHistory.length > 0) {
    value.editHistory = object.editHistory.map((step) => ({
      op: typeof step?.op === 'string' ? step.op : 'edit',
      sourceId: typeof step?.sourceId === 'string' ? step.sourceId : null,
      faces: Array.isArray(step?.faces) ? [...step.faces] : [],
    }))
  }
  if (isRecord(object.bounds)) value.bounds = { min: object.bounds.min, max: object.bounds.max }
  return ok(value)
}

async function capturePolysurface(session, surfaceSession, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.objectIds, 'objectIds', '曲面对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['objectIds：应为曲面对象 id 数组'])
  const reason = surfacePolySurfaceReason(
    surfaceSelectionState(document, ids.value),
    kernelStateOf(getKernelState),
  )
  if (reason !== null) return fail(reason)
  const sessions = surfaceChainSessionsReason(surfaceSession, brepSession)
  if (sessions !== null) return fail(sessions)
  if (typeof brepSession.snapshot !== 'function' || typeof brepSession.buildChain !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }

  let chainedBrepId = null
  try {
    let snapshotBody
    if (ids.value.length === 1) {
      const ensured = await surfaceSession.ensure(ids.value[0], document)
      if (ensured?.ok !== true) return passthrough(ensured ?? {})
      if (ensured.kernelKind === 'brep' && typeof ensured.brepId === 'string') {
        snapshotBody = { brepId: ensured.brepId }
      } else if (typeof ensured.surfaceId === 'string' && ensured.surfaceId !== '') {
        snapshotBody = { surfaceId: ensured.surfaceId }
      } else {
        return fail(`曲面 ${ids.value[0]} 尚未在内核就绪（没有 surfaceId/brepId）。`)
      }
    } else {
      const steps = []
      for (const id of ids.value) {
        const chain = await chainStepsOf(surfaceSession, id)
        if (chain.error !== undefined) return fail(chain.error)
        steps.push(...chain.steps)
      }
      steps.push({ type: 'sew', sourceCount: ids.value.length })
      const chained = await brepSession.buildChain(steps)
      if (chained?.ok !== true) return passthrough(chained ?? {})
      chainedBrepId = chained.brepId
      snapshotBody = { brepId: chained.brepId }
    }
    const snapshot = await brepSession.snapshot(snapshotBody)
    if (snapshot?.ok !== true) return passthrough(snapshot ?? {})
    const payload = buildPolySurfacePayload(ids.value, snapshot)
    if (payload.ok !== true) return fail(payload.message)
    const created = await session.create(payload.payload)
    if (created?.ok !== true) return passthrough(created ?? {})
    const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
    const extra = {
      kind: 'polysurface',
      sources: ids.value,
      faceCount: Array.isArray(snapshot.topology?.faces) ? snapshot.topology.faces.length : 0,
      edgeCount: Array.isArray(snapshot.topology?.edges) ? snapshot.topology.edges.length : 0,
    }
    if (Number.isFinite(snapshot.area)) extra.area = snapshot.area
    if (snapshot.valid === true) extra.valid = true
    return surfaceHistoryValue(created, id, extra)
  } finally {
    // 临时缝合结果只用于捕获；快照成功与否都不留在 B-rep 结果列表里。
    if (chainedBrepId !== null && typeof brepSession.dispose === 'function') {
      await brepSession.dispose(chainedBrepId)
    }
  }
}

async function extractPolysurfaceFaces(session, brepSession, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const found = requirePolysurfaceObject(loaded.document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const faceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
  if (faceCount === 0) return fail(`多重曲面 ${object.id} 没有面拓扑，无法提取面。`)
  const faces = parseIndexList(args.faceIndices, 'faceIndices', '面号', faceCount)
  if (faces.error !== undefined) return fail(faces.error, faces.issues)
  if (brepSession === null || typeof brepSession.extractFace !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  if (typeof session.createBatch !== 'function') {
    return fail('几何会话尚未就绪：无法批量创建面对象，请稍后重试。')
  }
  const payloads = []
  for (const faceIndex of faces.indices) {
    const snapshot = await brepSession.extractFace(object.brep, faceIndex)
    if (snapshot?.ok !== true) return passthrough(snapshot ?? {})
    const built = buildExtractedPolySurfacePayload(object.id, snapshot, {
      op: 'extract',
      faces: [faceIndex],
      historySourceId: object.id,
    })
    if (built.ok !== true) return fail(built.message)
    payloads.push(built.payload)
  }
  const created = await session.createBatch(payloads)
  if (created?.ok !== true) return passthrough(created ?? {})
  return ok(
    changeValue(created.document, created.history, Array.isArray(created.ids) ? created.ids : [], {
      kind: 'polysurface',
      sourceId: object.id,
      faceIndices: faces.indices,
    }),
  )
}

async function explodePolysurface(session, brepSession, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const ids = parseIds(args.objectIds, 'objectIds', '多重曲面 id')
  if (ids.error !== undefined) return fail(ids.error, ['objectIds：应为多重曲面 id 数组'])
  if (brepSession === null || typeof brepSession.extractFace !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const objects = []
  for (const id of ids.value) {
    const found = requirePolysurfaceObject(document, id, 'objectIds')
    if (found.error !== undefined) return fail(found.error)
    const faceCount = Array.isArray(found.object.topology?.faces)
      ? found.object.topology.faces.length
      : 0
    if (faceCount === 0) return fail(`多重曲面 ${id} 没有面拓扑，无法炸开。`)
    objects.push(found.object)
  }
  const payloads = []
  for (const object of objects) {
    const faceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
    for (let faceIndex = 0; faceIndex < faceCount; faceIndex += 1) {
      const snapshot = await brepSession.extractFace(object.brep, faceIndex)
      if (snapshot?.ok !== true) return passthrough(snapshot ?? {})
      const built = buildExtractedPolySurfacePayload('', snapshot, {
        op: 'explode',
        faces: [faceIndex],
        historySourceId: object.id,
      })
      if (built.ok !== true) return fail(built.message)
      payloads.push(built.payload)
    }
  }
  // 同一事务：建面对象 + 删原对象（sources 为空，删除保护不拦），一条 undo。
  const result = await session.script([
    { op: 'create', objects: payloads },
    { op: 'delete', ids: ids.value },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(
      result.document,
      result.history,
      Array.isArray(result.ids) ? result.ids : [],
      {
        kind: 'polysurface',
        sources: ids.value,
        count: payloads.length,
      },
    ),
  )
}

async function splitPolysurface(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const found = requirePolysurfaceObject(document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const hasFaces = Array.isArray(args.faceIndices) && args.faceIndices.length > 0
  const hasEdges = Array.isArray(args.edgeIndices) && args.edgeIndices.length > 0
  if (hasFaces === hasEdges) {
    return fail(
      '分割必须恰好给一种输入：faceIndices（按面）或 edgeIndices（按边），不能同时给/都不给。',
      ['faceIndices / edgeIndices：恰好给一个'],
    )
  }
  const reason = surfaceSplitReason(
    surfaceSelectionState(document, [object.id]),
    kernelStateOf(getKernelState),
  )
  if (reason !== null) return fail(reason)
  if (brepSession === null || typeof brepSession.splitFaces !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const split = hasFaces
    ? splitFaceGroupsByFace(object, args.faceIndices)
    : splitFaceGroupsByEdges(object, args.edgeIndices)
  if (split.ok !== true) return fail(split.message)
  const captured = await brepSession.splitFaces(
    object.brep,
    split.groups.map((group) => group.faceIndices),
  )
  if (captured?.ok !== true) return passthrough(captured ?? {})
  if (!Array.isArray(captured.parts) || captured.parts.length !== split.groups.length) {
    return fail(
      `内核只返回 ${Array.isArray(captured.parts) ? captured.parts.length : 0} 块` +
        `（请求 ${split.groups.length} 块），结果不完整，未写文档。`,
    )
  }
  const payloads = []
  for (const part of captured.parts) {
    const built = buildSplitPolySurfacePayload(
      { sourceId: object.id, op: 'split' },
      part.faceIds,
      part,
    )
    if (built.ok !== true) return fail(built.message)
    payloads.push(built.payload)
  }
  const result = await session.script([
    { op: 'create', objects: payloads },
    { op: 'delete', ids: [object.id] },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  const extra = {
    kind: 'polysurface',
    sourceId: object.id,
    count: payloads.length,
  }
  if (Array.isArray(split.rejected) && split.rejected.length > 0) {
    extra.rejectedIndices = split.rejected
  }
  return ok(
    changeValue(result.document, result.history, Array.isArray(result.ids) ? result.ids : [], extra),
  )
}

async function rebuildPolysurface(session, brepSession, getKernelState, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const found = requirePolysurfaceObject(loaded.document, args.objectId, 'objectId')
  if (found.error !== undefined) return fail(found.error)
  const object = found.object
  const reason = surfacePolyRebuildReason(
    surfaceSelectionState(loaded.document, [object.id]),
    kernelStateOf(getKernelState),
  )
  if (reason !== null) return fail(reason)
  if (brepSession === null || typeof brepSession.recaptureSnapshot !== 'function') {
    return fail('B-rep 会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const captured = await brepSession.recaptureSnapshot(object.brep)
  if (captured?.ok !== true) return passthrough(captured ?? {})
  const checked = checkPolySurfaceRebuild(object, captured.snapshot)
  if (checked.ok !== true) return fail(checked.message)
  const rebuilt = await session.recapturePolySurface(object.id, captured.snapshot)
  if (rebuilt?.ok !== true) return passthrough(rebuilt ?? {})
  return ok(
    changeValue(rebuilt.document, rebuilt.history, [object.id], {
      id: object.id,
      faceCount: checked.nextFaceCount,
      previousFaceCount: checked.previousFaceCount,
      faceCountChanged: checked.faceCountChanged,
      area: checked.nextArea,
      previousArea: checked.previousArea,
    }),
  )
}

/* ── 块（读 / 创建 / 插入 / 炸开 / 定义编辑） ── */

/**
 * 块编辑进行中：块库级命令（创建/插入/炸开/打开另一个定义）统一拒绝。
 *
 * 与命令层 `blockEditActiveReason` 同一句话。为什么要在 AI 侧也拦：块编辑时
 * 当前文档是**定义的局部几何**，把“创建块/插入块”作用在它上面会得到一份
 * 嵌套进定义里的块库对象，这不是用户要的“编辑这个定义”。几何编辑工具不拦
 * ——那正是块编辑期间要做的事。
 */
function blockEditActiveMessage(session) {
  const editing = stateOf(session)?.blockEdit
  if (!isRecord(editing)) return null
  const name =
    typeof editing.name === 'string' && editing.name !== ''
      ? editing.name
      : typeof editing.definitionId === 'string' && editing.definitionId !== ''
        ? editing.definitionId
        : '（未命名）'
  return `正在编辑块定义「${name}」；先保存或取消块编辑，再执行该操作。`
}

function listBlocks(session) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  const definitions = blockDefinitionsIn(document).map((definition) => ({
    id: definition.id,
    layerId: definition.layerId,
    name: typeof definition.name === 'string' ? definition.name : '',
    objectCount: Array.isArray(definition.objects) ? definition.objects.length : 0,
    instanceCount: blockDefinitionInstanceCount(document, definition.id),
  }))
  const instances = blockInstancesIn(document).map((instance) => {
    const summary = {
      id: instance.id,
      layerId: instance.layerId,
      definitionId: typeof instance.definitionId === 'string' ? instance.definitionId : '',
      insert: Array.isArray(instance.insert) ? instance.insert : null,
    }
    if (typeof instance.rotation === 'number' && Number.isFinite(instance.rotation)) {
      summary.rotation = instance.rotation
    }
    if (Array.isArray(instance.scale)) summary.scale = instance.scale
    return summary
  })
  const editing = isRecord(stateOf(session)?.blockEdit) ? stateOf(session).blockEdit : null
  return ok({
    definitionCount: definitions.length,
    instanceCount: instances.length,
    definitions,
    instances,
    editing: editing === null ? null : editing,
  })
}

async function createBlock(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editing = blockEditActiveMessage(session)
  if (editing !== null) return fail(editing)
  const { document } = loaded
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (name === '') {
    return fail('name 必须是非空块名（1–64 字符）。', ['name：必填'])
  }
  if (name.length > 64) {
    return fail(`块名最长 64 字符（当前 ${name.length}）；请缩短后再试。`, ['name：超过 64 字符'])
  }
  const ids = parseIds(args.objectIds, 'objectIds', '对象 id')
  if (ids.error !== undefined) return fail(ids.error, ['objectIds：应为对象 id 数组'])
  const issues = []
  for (const id of ids.value) {
    const object = findObject(document, id)
    if (object === undefined) {
      issues.push(`objectIds：引用的对象 ${id} 不存在`)
      continue
    }
    if (isBlockDefinition(object)) {
      issues.push(`objectIds：${id} 是块定义，不能直接再做成块（块定义只装模型空间对象/块实例）`)
    }
  }
  if (issues.length > 0) return fail(`${issues.join('；')}。`, issues)

  // 保留：只建定义（原对象仍在模型空间），一条 undo。
  if (args.replace !== true) {
    const created = await session.create({
      kind: 'block-definition',
      name,
      objects: ids.value,
    })
    if (created?.ok !== true) return passthrough(created ?? {})
    const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
    return ok(
      changeValue(created.document, created.history, id === null ? [] : [id], {
        ...(id === null ? {} : { id }),
        definitionId: id,
        instanceId: null,
        name,
        replaced: false,
      }),
    )
  }

  // 替换：同一脚本事务里建“定义 + 实例”再删原对象，一条 undo。定义/实例 id
  // 按共享 counters.block 预测；响应逐项核对，不一致就 undo，避免留下引用错
  // 定义的实例（与命令层 `createBlockFromSelectionAction` 同一套规则）。
  const counters = isRecord(document.counters) ? document.counters : {}
  const base = Number.isInteger(counters.block) && counters.block >= 0 ? counters.block : 0
  const definitionId = `blk-${base + 1}`
  const instanceId = `bin-${base + 2}`
  const result = await session.script([
    {
      op: 'create',
      objects: [
        { kind: 'block-definition', name, objects: ids.value },
        { kind: 'block-instance', definitionId, insert: [0, 0, 0] },
      ],
    },
    { op: 'delete', ids: ids.value },
  ])
  if (result?.ok !== true) return passthrough(result ?? {})
  const createdIds = Array.isArray(result.ids) ? result.ids : []
  if (!createdIds.includes(definitionId) || !createdIds.includes(instanceId)) {
    if (typeof session.undo === 'function') await session.undo()
    return fail(
      `创建块时文档被其它操作改动（预测 ${definitionId}/${instanceId}，实际 ` +
        `${createdIds.join('、') || '无'}）；已撤销，请重试。`,
    )
  }
  return ok(
    changeValue(result.document, result.history, [definitionId, instanceId], {
      definitionId,
      instanceId,
      name,
      replaced: true,
      replacedObjects: ids.value,
    }),
  )
}

async function insertBlock(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editing = blockEditActiveMessage(session)
  if (editing !== null) return fail(editing)
  const { document } = loaded
  const definition = findBlockDefinition(document, args.definitionId)
  if (definition === undefined) {
    const available = blockDefinitionsIn(document)
      .map((entry) => entry.id)
      .join('、')
    return fail(
      `块定义 ${args.definitionId} 不存在；可用定义：${available === '' ? '（无）' : available}。` +
        '先用 cad.list_blocks 查看，或用 cad.create_block 建一个。',
    )
  }
  const insert = parseVec3(args.insert)
  if (insert.error !== undefined) return fail(insert.error, ['insert：应为 [x, y, z]'])
  if (
    args.rotation !== undefined &&
    (typeof args.rotation !== 'number' || !Number.isFinite(args.rotation))
  ) {
    return fail('rotation 必须是有限数字（度）。', ['rotation：应为有限数字'])
  }
  let scale
  if (args.scale !== undefined) {
    const parsed = parseVec3(args.scale)
    if (parsed.error !== undefined) return fail(parsed.error, ['scale：应为 [x, y, z]'])
    scale = parsed.value
  }
  const payload = {
    kind: 'block-instance',
    definitionId: definition.id,
    insert: insert.value,
  }
  if (args.rotation !== undefined) payload.rotation = args.rotation
  if (scale !== undefined) payload.scale = scale
  const created = await session.create(payload)
  if (created?.ok !== true) return passthrough(created ?? {})
  const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
  return ok(
    changeValue(created.document, created.history, id === null ? [] : [id], {
      ...(id === null ? {} : { id }),
      definitionId: definition.id,
      name: typeof definition.name === 'string' ? definition.name : '',
      insert: insert.value,
    }),
  )
}

async function explodeBlock(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editing = blockEditActiveMessage(session)
  if (editing !== null) return fail(editing)
  const found = requireObject(loaded.document, args.objectId)
  if (found.error !== undefined) return fail(found.error)
  if (!isBlockInstance(found.object)) {
    return fail(`炸开块实例需要块实例（block-instance）；${found.object.id} 是 ${String(found.object.kind)}。`)
  }
  if (typeof session.explodeBlock !== 'function') {
    return fail('几何会话尚未就绪：无法炸开块实例，请稍后重试。')
  }
  const result = await session.explodeBlock(found.object.id)
  if (result?.ok !== true) return passthrough(result ?? {})
  const created = Array.isArray(result.created) ? result.created : []
  return ok(
    changeValue(result.document, result.history, created, {
      deleted: typeof result.deleted === 'string' ? result.deleted : found.object.id,
      count: created.length,
      warnings: Array.isArray(result.warnings) ? [...result.warnings] : [],
    }),
  )
}

async function openBlockDefinition(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editingMessage = blockEditActiveMessage(session)
  if (editingMessage !== null) return fail(editingMessage)
  const definition = findBlockDefinition(loaded.document, args.definitionId)
  if (definition === undefined) {
    return fail(
      `块定义 ${args.definitionId} 不存在；只能打开 block-definition。先用 cad.list_blocks 查看。`,
    )
  }
  if (typeof session.openBlockDefinition !== 'function') {
    return fail('几何会话尚未就绪：无法打开块定义，请稍后重试。')
  }
  const result = await session.openBlockDefinition(definition.id)
  if (result?.ok !== true) return passthrough(result ?? {})
  const editing = isRecord(result.blockEdit) ? result.blockEdit : null
  return ok(
    changeValue(result.document, result.history, [], {
      definitionId: definition.id,
      name: typeof definition.name === 'string' ? definition.name : '',
      objectCount: editing === null ? 0 : editing.objectCount,
      blockEdit: editing,
    }),
  )
}

async function saveBlockEdit(session, args) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editing = isRecord(stateOf(session)?.blockEdit) ? stateOf(session).blockEdit : null
  if (editing === null) {
    return fail('当前不在块编辑模式；先用 cad.open_block_definition 打开一个块定义。')
  }
  if (args.name !== undefined && (typeof args.name !== 'string' || args.name.trim() === '')) {
    return fail('name 若提供必须是非空块名。', ['name：应为非空字符串'])
  }
  if (typeof session.saveBlockEdit !== 'function') {
    return fail('几何会话尚未就绪：无法保存块定义，请稍后重试。')
  }
  const result = await session.saveBlockEdit(
    typeof args.name === 'string' ? args.name.trim() : undefined,
  )
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, [], {
      definitionId: typeof result.definitionId === 'string' ? result.definitionId : '',
      name: typeof result.name === 'string' ? result.name : '',
      objectCount: Number.isInteger(result.objectCount) ? result.objectCount : 0,
      blockEdit: null,
    }),
  )
}

async function cancelBlockEdit(session) {
  const loaded = documentForTool(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const editing = isRecord(stateOf(session)?.blockEdit) ? stateOf(session).blockEdit : null
  if (editing === null) {
    return fail('当前不在块编辑模式，没有可取消的编辑。')
  }
  if (typeof session.cancelBlockEdit !== 'function') {
    return fail('几何会话尚未就绪：无法取消块编辑，请稍后重试。')
  }
  const result = await session.cancelBlockEdit()
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(
    changeValue(result.document, result.history, [], {
      cancelled: true,
      definitionId: typeof editing.definitionId === 'string' ? editing.definitionId : '',
      blockEdit: null,
    }),
  )
}

/* ─────────────── 阶段 3：网格 + 3dm 交换（P203） ─────────────── */

/** 交换文件解码后的上限（字节）：与 server 的 `bytesBase64` 契约同一口径。 */
const MAX_EXCHANGE_BYTES = 8 * 1024 * 1024

/**
 * base64 文本 → 解码后字节数（不真的解码）。
 *
 * 只做“够不够小”这笔账：把一份 8 MB 的 base64 解成字节再丢掉纯属浪费内存，
 * 而长度与 padding 已经把字节数算准了。形状不合法（空白/换行/长度不对）返回
 * `null`：这种输入交给内核只会得到一条更难读的解析错误。
 */
function base64ByteLength(text) {
  if (typeof text !== 'string' || text === '') return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null
  if (text.length % 4 !== 0) return null
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  return (text.length / 4) * 3 - padding
}

/** 交换文件的 base64 参数校验：非空、形状合法、解码后 ≤ 8 MB。 */
function readExchangeBase64(value, field) {
  const bytes = base64ByteLength(value)
  if (bytes === null) {
    return {
      error: `${field} 必须是标准 base64 字符串（不能为空，不能有空白/换行，长度应是 4 的倍数）。`,
    }
  }
  if (bytes > MAX_EXCHANGE_BYTES) {
    return {
      error:
        `${field} 解码后 ${bytes} 字节，超过 ${MAX_EXCHANGE_BYTES} 字节（8 MB）上限；` +
        '请拆分文件或先减面后重试。',
    }
  }
  return { value, bytes }
}

/** 网格内核会话是否具备某个方法；缺失时给与其它内核工具一致的“稍后重试”。 */
function meshSessionMissingReason(meshSession, method) {
  if (
    meshSession === null ||
    meshSession === undefined ||
    typeof meshSession[method] !== 'function'
  ) {
    return '网格内核会话尚未就绪：三维视口还在加载，请稍后重试。'
  }
  return null
}

/** 按 id 找**文档网格**对象；不存在/非网格给出可操作错误（零内核请求）。 */
function requireMeshObject(document, objectId, field) {
  const object = findObject(document, objectId)
  if (object === undefined) {
    return {
      error: `${field} 引用的对象 ${objectId} 不存在；请先用 cad.list_objects（kind=mesh）查看可用网格 id。`,
    }
  }
  if (!isMeshObject(object)) {
    return {
      error: `${field} 引用的 ${objectId} 是 ${object.kind}，不是网格；本工具只接受 kind=mesh 的文档对象。`,
    }
  }
  return { object }
}

/** 内核测量 → 模型侧摘要：只写内核真给了的字段，不补 0。 */
function measureValue(measure, extra) {
  const value = { ...(extra ?? {}) }
  if (Number.isFinite(measure?.volume)) value.volume = measure.volume
  if (Number.isFinite(measure?.area)) value.area = measure.area
  if (Number.isFinite(measure?.triangleCount)) value.triangleCount = measure.triangleCount
  if (typeof measure?.manifold === 'boolean') value.manifold = measure.manifold
  if (isRecord(measure?.bounds)) value.bounds = measure.bounds
  return value
}

/** 内核 `MeshInfo` → 模型侧摘要（布尔/减面/重网格/导入共用）。 */
function meshInfoValue(info, extra) {
  const value = { ...(extra ?? {}) }
  if (Number.isFinite(info?.vertexCount)) value.vertexCount = info.vertexCount
  if (Number.isFinite(info?.triangleCount)) value.triangleCount = info.triangleCount
  if (Number.isFinite(info?.volume)) value.volume = info.volume
  if (Number.isFinite(info?.area)) value.area = info.area
  if (typeof info?.manifold === 'boolean') value.manifold = info.manifold
  return value
}

/** 内核/服务端 warnings → 非空字符串数组（3dm 与网格共用同一口径）。 */
function warningList(value) {
  if (!Array.isArray(value)) return []
  const warnings = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const text = entry.trim()
    if (text !== '') warnings.push(text)
  }
  return warnings
}

/** 调用注入的下载函数；抛错 → 可操作中文（不回吞、不假装导出成功）。 */
function runDownload(download, result) {
  if (typeof download !== 'function') {
    return { error: '当前宿主没有下载能力（未注入下载函数），无法导出文件。' }
  }
  try {
    download(result)
  } catch (error) {
    return {
      error: `下载 ${result.filename} 失败：${error instanceof Error ? error.message : String(error)}。`,
    }
  }
  return { ok: true }
}

/** 网格测量：文档网格 → 内核 measure；只回内核数字。 */
async function meshMeasure(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'measureObject')
  if (missing !== null) return fail(missing)
  const result = await meshSession.measureObject(args.objectId)
  if (result?.ok !== true) return passthrough(result ?? {})
  if (!isRecord(result.measure)) {
    return fail(`网格内核没有返回 ${args.objectId} 的测量结果。`)
  }
  return ok(measureValue(result.measure, { objectId: args.objectId }))
}

/**
 * 网格布尔：两个文档网格 → 内核布尔 → **新建**一个文档网格（源对象保留）。
 *
 * op 与 idA/idB 在客户端先按命令层同一份枚举/网格口径校验：非法值零内核请求，
 * 报错文案能直接照着改。布尔结果写文档的那一条 undo 由 `meshSession` 负责。
 */
async function meshBoolean(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const { document } = loaded
  if (!MESH_BOOLEAN_OP_OPTIONS.some((option) => option.value === args.op)) {
    return fail(
      `op 必须是 union / difference / intersection（收到 ${JSON.stringify(args.op)}）。`,
      ['op：非法枚举值'],
    )
  }
  if (args.idA === args.idB) {
    return fail('idA 与 idB 不能是同一个网格；布尔需要两个不同的文档对象。', [
      'idA/idB：不能相同',
    ])
  }
  const first = requireMeshObject(document, args.idA, 'idA')
  if (first.error !== undefined) return fail(first.error)
  const second = requireMeshObject(document, args.idB, 'idB')
  if (second.error !== undefined) return fail(second.error)
  const missing = meshSessionMissingReason(meshSession, 'booleanToDocument')
  if (missing !== null) return fail(missing)
  const result =
    args.quadRemesh === true
      ? await meshSession.booleanToDocument(args.idA, args.idB, args.op, { quadRemesh: true })
      : await meshSession.booleanToDocument(args.idA, args.idB, args.op)
  if (result?.ok !== true) return passthrough(result ?? {})
  if (typeof result.id !== 'string' || result.id === '') {
    return fail('网格布尔完成，但没有返回新建网格的 id（布尔结果未写入文档）。')
  }
  return ok(
    meshInfoValue(result.info, {
      objectId: result.id,
      op: args.op,
      sources: [args.idA, args.idB],
    }),
  )
}

/** 减面：更新原对象（`meshSession` 用一次 update 写文档 = 一条 undo）。 */
async function meshSimplify(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  if (
    typeof args.ratio !== 'number' ||
    !Number.isFinite(args.ratio) ||
    args.ratio < 0.05 ||
    args.ratio > 0.95
  ) {
    return fail(
      `ratio 必须在 0.05–0.95 之间（当前 ${JSON.stringify(args.ratio)}）；0.5 表示三角数减半。`,
      ['ratio：应在 0.05–0.95'],
    )
  }
  const missing = meshSessionMissingReason(meshSession, 'simplifyToDocument')
  if (missing !== null) return fail(missing)
  const result = await meshSession.simplifyToDocument(args.objectId, args.ratio)
  if (result?.ok !== true) return passthrough(result ?? {})
  const value = meshInfoValue(result.info, { objectId: args.objectId, ratio: args.ratio })
  if (Number.isFinite(result.beforeTriangleCount)) {
    value.beforeTriangleCount = result.beforeTriangleCount
  }
  return ok(value)
}

/** 修复：统计原样返回；`changed=false` 时文档没写（也就没有新的 undo）。 */
async function meshRepair(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'repairToDocument')
  if (missing !== null) return fail(missing)
  const result = await meshSession.repairToDocument(args.objectId)
  if (result?.ok !== true) return passthrough(result ?? {})
  const stats = isRecord(result.result) ? result.result : {}
  const value = { objectId: args.objectId, changed: result.changed === true }
  for (const field of [
    'weldedVertices',
    'removedTriangles',
    'flippedTriangles',
    'boundaryEdges',
    'nonManifoldEdges',
  ]) {
    if (Number.isFinite(stats[field])) value[field] = stats[field]
  }
  if (typeof stats.manifold === 'boolean') value.manifold = stats.manifold
  return ok(value)
}

/** 重网格：可选参数只在真给了才下发（缺省交给内核/服务端同一套默认）。 */
async function meshRemesh(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'remeshObject')
  if (missing !== null) return fail(missing)
  const options = {}
  for (const field of ['targetEdgeLength', 'iterations', 'preserveBoundary', 'projectToSurface']) {
    if (args[field] !== undefined) options[field] = args[field]
  }
  const result = await meshSession.remeshObject(args.objectId, options)
  if (result?.ok !== true) return passthrough(result ?? {})
  const value = meshInfoValue(result.info, { objectId: args.objectId })
  if (Number.isFinite(result.beforeTriangleCount)) {
    value.beforeTriangleCount = result.beforeTriangleCount
  }
  if (Number.isFinite(result.targetEdgeLength)) value.targetEdgeLength = result.targetEdgeLength
  value.warnings = warningList(result.warnings)
  return ok(value)
}

/**
 * 四边重网格（P288）：直接应用并更新原对象（一条 undo）。
 *
 * 契约是 `targetEdgeLength`；`targetQuadCount` 只是提示，不参与规划。客户端
 * 不缓存质量报告的大数组——只回计数/覆盖率/耗时/警告，避免把整份报告塞进上下文。
 */
async function meshQuadremesh(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  if (
    typeof args.targetEdgeLength !== 'number' ||
    !Number.isFinite(args.targetEdgeLength) ||
    args.targetEdgeLength <= 0
  ) {
    return fail(
      `targetEdgeLength 必须是 >0 的有限数（米；当前 ${JSON.stringify(args.targetEdgeLength)}）。`,
      ['targetEdgeLength：必须是正数'],
    )
  }
  const options = { targetEdgeLength: args.targetEdgeLength }
  if (args.targetQuadCount !== undefined && args.targetQuadCount !== null) {
    if (
      typeof args.targetQuadCount !== 'number' ||
      !Number.isInteger(args.targetQuadCount) ||
      args.targetQuadCount < 1
    ) {
      return fail(
        `targetQuadCount 必须是 ≥1 的整数（当前 ${JSON.stringify(args.targetQuadCount)}；只作提示）。`,
        ['targetQuadCount：≥1 的整数'],
      )
    }
    options.targetQuadCount = args.targetQuadCount
  }
  const missing = meshSessionMissingReason(meshSession, 'editObject')
  if (missing !== null) return fail(missing)
  const result = await meshSession.editObject(args.objectId, 'quadremesh', options)
  if (result?.ok !== true) return passthrough(result ?? {})
  const quality = isRecord(result.quality) ? result.quality : {}
  const value = { objectId: args.objectId }
  for (const field of [
    'targetEdgeLength',
    'targetQuadCount',
    'faceCount',
    'quadCount',
    'triangleCount',
    'quadRatio',
    'boundaryEdges',
    'nonManifoldEdges',
    'elapsedMs',
    'volumeError',
    'areaError',
  ]) {
    if (Number.isFinite(quality[field])) value[field] = quality[field]
  }
  if (Number.isFinite(result.beforeTriangleCount)) {
    value.beforeTriangleCount = result.beforeTriangleCount
  }
  if (Number.isFinite(result.triangleCount)) value.triangleCount = result.triangleCount
  if (Number.isFinite(result.info?.triangleCount)) {
    value.triangleCount = result.info.triangleCount
  }
  value.warnings = warningList(result.warnings)
  if (Number.isFinite(args.targetQuadCount) && Number.isFinite(value.quadCount)) {
    value.hintDeviation = Math.abs(value.quadCount - args.targetQuadCount) / args.targetQuadCount
  }
  return ok(value)
}

/** 网格导出：内核产出字节 → 注入的下载函数落成文件；只回 {filename,bytes}。 */
async function meshExport(session, meshSession, download, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (!MESH_EXPORT_FORMATS.includes(args.format)) {
    return fail(
      `format 必须是 ${MESH_EXPORT_FORMATS.join(' / ')}（收到 ${JSON.stringify(args.format)}）。`,
      ['format：非法枚举值'],
    )
  }
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'exportObject')
  if (missing !== null) return fail(missing)
  if (typeof download !== 'function') {
    return fail('当前宿主没有下载能力（未注入下载函数），无法导出网格文件。')
  }
  const result = await meshSession.exportObject(args.objectId, args.format)
  if (result?.ok !== true) return passthrough(result ?? {})
  const bytes = base64ByteLength(result.bytesBase64)
  if (bytes === null || bytes === 0) {
    return fail('网格内核返回的导出内容无法识别（缺少合法的 bytesBase64）。')
  }
  const filename =
    typeof result.filename === 'string' && result.filename !== ''
      ? result.filename
      : `${args.objectId}.${args.format}`
  const downloaded = runDownload(download, {
    filename,
    bytesBase64: result.bytesBase64,
    format: args.format,
    bytes,
    mime: 'application/octet-stream',
  })
  if (downloaded.error !== undefined) return fail(downloaded.error)
  return ok({ objectId: args.objectId, format: args.format, filename, bytes })
}

/** 网格导入：base64（≤8 MB）→ 内核导入 → 新建文档网格（一条 undo）。 */
async function meshImport(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (!MESH_EXPORT_FORMATS.includes(args.format)) {
    return fail(
      `format 必须是 ${MESH_EXPORT_FORMATS.join(' / ')}（收到 ${JSON.stringify(args.format)}）。`,
      ['format：非法枚举值'],
    )
  }
  const read = readExchangeBase64(args.bytesBase64, 'bytesBase64')
  if (read.error !== undefined) return fail(read.error)
  const missing = meshSessionMissingReason(meshSession, 'importFileToDocument')
  if (missing !== null) return fail(missing)
  const result = await meshSession.importFileToDocument({
    // 会话按扩展名认格式；工具已把 format 收窄成枚举，这里不依赖用户文件名。
    name: `import.${args.format}`,
    dataBase64: read.value,
  })
  if (result?.ok !== true) return passthrough(result ?? {})
  if (typeof result.id !== 'string' || result.id === '') {
    return fail('网格导入完成，但没有返回新建网格的 id（导入结果未写入文档）。')
  }
  return ok(meshInfoValue(result.info, { objectId: result.id, format: args.format, bytes: read.bytes }))
}

/** 3dm 导出：只读文档；字节交给下载函数，回 {filename,bytes,warnings}。 */
async function export3dm(session, download) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (session === null || session === undefined || typeof session.export3dm !== 'function') {
    return fail('几何会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  if (typeof download !== 'function') {
    return fail('当前宿主没有下载能力（未注入下载函数），无法导出 3dm。')
  }
  const result = await session.export3dm()
  if (result?.ok !== true) return passthrough(result ?? {})
  const bytes = base64ByteLength(result.bytesBase64)
  if (bytes === null || bytes === 0) {
    return fail('3dm 导出响应缺少可识别的文件字节（bytesBase64 非法或为空）。')
  }
  const filename =
    typeof result.filename === 'string' && result.filename !== '' ? result.filename : 'model.3dm'
  const downloaded = runDownload(download, {
    filename,
    bytesBase64: result.bytesBase64,
    format: '3dm',
    bytes,
    mime: 'application/octet-stream',
  })
  if (downloaded.error !== undefined) return fail(downloaded.error)
  return ok({ filename, bytes, warnings: warningList(result.warnings) })
}

/**
 * 3dm 导入：base64（≤8 MB）→ 服务端解析并**替换**当前文档。
 *
 * 这是本表唯一的 `irreversible` 工具：旧文档与历史都会被替换掉，undo 回不去。
 * 确认由注册表/AI agent 负责（`impact` + `confirmed`），handler 不自己弹窗；
 * 失败把服务端原文透传（例如“不是合法的 3dm 文件”）。
 */
async function import3dm(session, args) {
  const read = readExchangeBase64(args.bytesBase64, 'bytesBase64')
  if (read.error !== undefined) return fail(read.error)
  if (session === null || session === undefined || typeof session.import3dm !== 'function') {
    return fail('几何会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const result = await session.import3dm(read.value)
  if (result?.ok !== true) return passthrough(result ?? {})
  const document = isRecord(result.document) ? result.document : {}
  return ok({
    bytes: read.bytes,
    objectCount: Array.isArray(document.objects) ? document.objects.length : 0,
    layerCount: Array.isArray(document.layers) ? document.layers.length : 0,
    units: typeof document.units === 'string' && document.units !== '' ? document.units : 'm',
    warnings: warningList(result.warnings),
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
  })
}

/**
 * DXF 导出（P294）：只读文档；字节交给下载函数，回 `{filename, bytes, skipped, notes}`。
 *
 * 与 3dm 导出的区别：DXF 只承载曲线，点/曲面/网格/注释/块不会写进文件——
 * 服务端把逐条原因放在 `skipped` 里，这里原样带回模型，不丢成"导出成功"。
 */
async function exportDxf(session, download) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (session === null || session === undefined || typeof session.exportDxf !== 'function') {
    return fail('几何会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  if (typeof download !== 'function') {
    return fail('当前宿主没有下载能力（未注入下载函数），无法导出 DXF。')
  }
  const result = await session.exportDxf()
  if (result?.ok !== true) return passthrough(result ?? {})
  const bytes = base64ByteLength(result.bytesBase64)
  if (bytes === null || bytes === 0) {
    return fail('DXF 导出响应缺少可识别的文件字节（bytesBase64 非法或为空）。')
  }
  const filename =
    typeof result.filename === 'string' && result.filename !== '' ? result.filename : 'model.dxf'
  const downloaded = runDownload(download, {
    filename,
    bytesBase64: result.bytesBase64,
    format: 'dxf',
    bytes,
    mime: 'application/dxf',
  })
  if (downloaded.error !== undefined) return fail(downloaded.error)
  return ok({
    filename,
    bytes,
    skipped: Array.isArray(result.skipped) ? result.skipped : [],
    notes: warningList(result.notes),
  })
}

/**
 * DXF 导入（P294）：base64 → 服务端解析并**追加**曲线（一条 undo）。
 *
 * 与 `cad.import_3dm` 不同，这**不替换**旧文档、不需要确认闸门；失败
 * （坏文件/单位不支持/无可导入曲线）零写入，服务端原文（含 `skipped` 原因）
 * 原样透传。
 */
async function importDxf(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const read = readExchangeBase64(args.bytesBase64, 'bytesBase64')
  if (read.error !== undefined) return fail(read.error)
  if (session === null || session === undefined || typeof session.importDxf !== 'function') {
    return fail('几何会话尚未就绪：三维视口还在加载，请稍后重试。')
  }
  const result = await session.importDxf(read.value)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok({
    bytes: read.bytes,
    count: typeof result.count === 'number' ? result.count : 0,
    ids: Array.isArray(result.ids) ? result.ids : [],
    layers: Array.isArray(result.layers) ? result.layers : [],
    insunits: result.insunits ?? null,
    skipped: Array.isArray(result.skipped) ? result.skipped : [],
    notes: warningList(result.notes),
    history: isRecord(result.history)
      ? { ...result.history }
      : { canUndo: false, canRedo: false, depth: 0 },
  })
}

/* ───────────────── 阶段 4（P281）：网格编辑 / 切割 / 分析 ───────────────── */

/** 编辑统计白名单（与 `geo-mesh-session` 的 pending 快照同一口径，只多不少）。 */
const MESH_STAT_FIELDS = Object.freeze([
  'weldedVertices',
  'unweldedVertices',
  'removedVertices',
  'removedTriangles',
  'duplicateTriangles',
  'flippedTriangles',
  'filledHoles',
  'skippedHoles',
  'addedTriangles',
  'boundaryEdges',
  'nonManifoldEdges',
  'beforeTriangles',
  'afterTriangles',
  'targetTriangles',
  'targetTriangleCount',
  'targetEdgeLength',
  'iterations',
  'movedVertices',
  'pinnedBoundaryVertices',
  'pinnedFeatureVertices',
  'maxDisplacement',
  'volumeBefore',
  'volumeAfter',
  'cutEdges',
  'cutVertices',
  'cappedLoops',
  'inputMeshes',
  'inputVertices',
  'outputVertices',
  'outputTriangles',
])

/** 编辑操作 → 允许下发的可选字段（与 `normalizeEditRequest` 的白名单一致）。 */
const MESH_EDIT_REQUEST_FIELDS = Object.freeze({
  weld: ['tolerance', 'angleDeg'],
  unweld: ['mode', 'angleDeg', 'edges'],
  cleanup: [],
  normals: ['mode'],
  fillHoles: ['maxBoundaryEdges'],
  smooth: [
    'method',
    'iterations',
    'factor',
    'preserveBoundary',
    'preserveFeatures',
    'featureAngleDeg',
  ],
})

/**
 * 枚举参数校验：`ParamShape` 的 enum 只用于 schema 投影，本文件的
 * `validateSpec` 不校验取值，所以每个枚举工具都要自己再判一次。
 */
function requireEnumParam(value, allowed, field, label) {
  if (typeof value === 'string' && allowed.includes(value)) return { value }
  return {
    error: `${label}必须是 ${allowed.join(' / ')}（收到 ${JSON.stringify(value)}）。`,
    issues: [`${field}：非法枚举值`],
  }
}

/** 三个有限数字的向量（切割平面/基元尺寸共用；与各会话同一口径）。 */
function readVec3(value, field, label) {
  if (!Array.isArray(value) || value.length !== 3) {
    return {
      error: `${label}必须是三个有限数字组成的数组（收到 ${JSON.stringify(value)}）。`,
      issues: [`${field}：应为 [x, y, z]`],
    }
  }
  if (!value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
    return { error: `${label}必须全部是有限数字。`, issues: [`${field}：含非有限数字`] }
  }
  return { value: [value[0], value[1], value[2]] }
}

/** 切割/修剪平面参数（`{origin, normal}`）；normal 非零由会话再判一次。 */
function meshPlaneOf(args) {
  const plane = args.plane
  if (!isRecord(plane)) {
    return { error: 'plane 必须是 {origin, normal} 对象。', issues: ['plane：应为对象'] }
  }
  const origin = readVec3(plane.origin, 'plane.origin', '平面 origin')
  if (origin.error !== undefined) return origin
  const normal = readVec3(plane.normal, 'plane.normal', '平面 normal')
  if (normal.error !== undefined) return normal
  return { value: { origin: origin.value, normal: normal.value } }
}

/** 网格统计 → 模型侧摘要：只保留已知数字/布尔，不把整套内部 stats 漏出去。 */
function meshStatsValue(stats) {
  const value = {}
  if (!isRecord(stats)) return value
  for (const key of MESH_STAT_FIELDS) {
    if (Number.isFinite(stats[key])) value[key] = stats[key]
  }
  if (typeof stats.manifold === 'boolean') value.manifold = stats.manifold
  if (isRecord(stats.watertight)) value.watertight = { ...stats.watertight }
  if (typeof stats.method === 'string') value.method = stats.method
  const warnings = warningList(stats.warnings)
  if (warnings.length > 0) value.warnings = warnings
  return value
}

/** 编辑/应用结果 → 摘要：`info` 里的几何数字 + 编辑统计 + 前后计数。 */
function meshEditValue(result, extra) {
  const value = meshInfoValue(result?.info, extra)
  for (const key of ['beforeVertexCount', 'beforeTriangleCount', 'vertexCount', 'triangleCount']) {
    if (Number.isFinite(result?.[key])) value[key] = result[key]
  }
  Object.assign(value, meshStatsValue(result?.stats))
  if (Array.isArray(result?.ids)) value.ids = [...result.ids]
  if (typeof result?.id === 'string' && result.id !== '') value.objectId = result.id
  if (result?.applied === true) value.applied = true
  return value
}

/** 编辑类工具公共路径：文档/对象/内核会话检查 → `editObject`（一条 undo）。 */
async function meshEditOperation(session, meshSession, op, args, extra) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'editObject')
  if (missing !== null) return fail(missing)
  const request = {}
  for (const field of MESH_EDIT_REQUEST_FIELDS[op] ?? []) {
    if (args[field] !== undefined) request[field] = args[field]
  }
  // 命令层对法向缺省 `unify`，工具沿用同一缺省：不传 mode 不等于“无操作”。
  if (op === 'normals' && request.mode === undefined) request.mode = 'unify'
  const result = await meshSession.editObject(args.objectId, op, request)
  if (result?.ok !== true) return passthrough(result ?? {})
  return ok(meshEditValue(result, { objectId: args.objectId, op, ...(extra ?? {}) }))
}

/**
 * 预览 → 应用两段式（切割/修剪/合并）：预览不写文档，应用只写一次。
 *
 * 失败时清掉刚登记的预览，避免一个过期 pending 占住后续 `applyEdit`；清预览
 * 本身不写文档，不影响用户已有的文档内容。
 */
async function meshPreviewApply(meshSession, preview, objectId, extra) {
  if (preview?.ok !== true) return passthrough(preview ?? {})
  const applied = await meshSession.applyEdit(objectId)
  if (applied?.ok !== true) {
    if (typeof meshSession.clearEdit === 'function') await meshSession.clearEdit()
    return passthrough(applied ?? {})
  }
  const value = meshEditValue(applied, extra)
  if (Array.isArray(preview.parts)) {
    value.parts = preview.parts.map((part) => ({
      vertexCount: part?.info?.vertexCount,
      triangleCount: part?.info?.triangleCount,
    }))
  }
  return ok(value)
}

async function meshSplit(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const plane = meshPlaneOf(args)
  if (plane.error !== undefined) return fail(plane.error, plane.issues)
  const missing = meshSessionMissingReason(meshSession, 'previewSplit')
  if (missing !== null) return fail(missing)
  const request = { plane: plane.value }
  if (args.cap !== undefined) request.cap = args.cap
  if (args.tolerance !== undefined) request.tolerance = args.tolerance
  const preview = await meshSession.previewSplit(args.objectId, request)
  return meshPreviewApply(meshSession, preview, args.objectId, {
    objectId: args.objectId,
    op: 'split',
    plane: plane.value,
  })
}

async function meshTrim(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const mode = requireEnumParam(args.mode ?? 'plane', ['plane', 'boundary'], 'mode', '修剪模式')
  if (mode.error !== undefined) return fail(mode.error, mode.issues)
  const request = { mode: mode.value }
  if (mode.value === 'plane') {
    const plane = meshPlaneOf(args)
    if (plane.error !== undefined) return fail(plane.error, plane.issues)
    request.plane = plane.value
    for (const field of ['keepSide', 'cap', 'tolerance']) {
      if (args[field] !== undefined) request[field] = args[field]
    }
  } else {
    if (!isRecord(args.boundary)) {
      return fail('按边界修剪需要 boundary: {points: [[x,y,z]…], closed: true}。', [
        'boundary：应为对象',
      ])
    }
    request.boundary = args.boundary
    if (args.keepInside !== undefined) request.keepInside = args.keepInside
  }
  const missing = meshSessionMissingReason(meshSession, 'previewTrim')
  if (missing !== null) return fail(missing)
  const preview = await meshSession.previewTrim(args.objectId, request)
  return meshPreviewApply(meshSession, preview, args.objectId, {
    objectId: args.objectId,
    op: 'trim',
    mode: mode.value,
  })
}

async function meshJoin(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  if (!Array.isArray(args.objectIds) || args.objectIds.length < 2) {
    return fail('objectIds 至少需要 2 个网格对象 id（合并是多份网格焊接成一份）。', [
      'objectIds：至少 2 个',
    ])
  }
  for (const objectId of args.objectIds) {
    const target = requireMeshObject(loaded.document, objectId, 'objectIds')
    if (target.error !== undefined) return fail(target.error)
  }
  const missing = meshSessionMissingReason(meshSession, 'previewJoin')
  if (missing !== null) return fail(missing)
  const request = {}
  if (args.tolerance !== undefined) request.tolerance = args.tolerance
  const preview = await meshSession.previewJoin(args.objectIds, request)
  return meshPreviewApply(meshSession, preview, args.objectIds[0], {
    objectId: args.objectIds[0],
    op: 'join',
    sources: [...args.objectIds],
  })
}

/** 边界只读提取：只回计数与少量边下标，绝不把整份环数组塞进上下文。 */
async function meshBoundary(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'boundaryObject')
  if (missing !== null) return fail(missing)
  const result = await meshSession.boundaryObject(args.objectId)
  if (result?.ok !== true) return passthrough(result ?? {})
  const boundary = isRecord(result.boundary) ? result.boundary : {}
  const edges = Array.isArray(boundary.edges) ? boundary.edges : []
  const loops = Array.isArray(boundary.loops) ? boundary.loops : []
  const value = {
    objectId: args.objectId,
    boundaryEdges: Number.isFinite(boundary.boundaryEdges) ? boundary.boundaryEdges : edges.length,
    loopCount: loops.length,
    loopVertexCounts: loops.slice(0, 12).map((loop) => loop.length),
    edgeCount: edges.length,
  }
  if (edges.length > 0) value.edges = edges.slice(0, 12).map((edge) => [edge[0], edge[1]])
  if (edges.length > 12) value.edgesTruncated = true
  if (loops.length > 12) value.loopsTruncated = true
  return ok(value)
}

/**
 * 边界/特征线提取并写成文档多段线（一条 undo）。
 *
 * 内核一条边可能由几十个顶点组成；模型只需要知道“提取了几条、闭合几条”，
 * 因此只回计数与新建 id，不回逐点坐标。
 */
async function meshExtractEdges(session, meshSession, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'extractEdgesToDocument')
  if (missing !== null) return fail(missing)
  const request = {}
  for (const key of ['boundary', 'feature', 'angleDeg']) {
    if (args[key] !== undefined) request[key] = args[key]
  }
  const result = await meshSession.extractEdgesToDocument(args.objectId, request)
  if (result?.ok !== true) return passthrough(result ?? {})
  const value = {
    objectId: args.objectId,
    created: Number.isFinite(result.created) ? result.created : 0,
    closed: Number.isFinite(result.closed) ? result.closed : 0,
    boundaryEdges: Number.isFinite(result.boundaryEdges) ? result.boundaryEdges : 0,
    featureEdges: Number.isFinite(result.featureEdges) ? result.featureEdges : 0,
  }
  if (Array.isArray(result.ids)) value.ids = [...result.ids]
  return ok(value)
}

function meshPolyInfo(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const stats = meshStatsOf(target.object)
  const state = extractPolyMeshState(target.object)
  const value = {
    objectId: args.objectId,
    hasPoly: stats?.poly !== undefined,
    vertexCount: stats?.vertexCount ?? 0,
    triangleCount: stats?.triangleCount ?? 0,
    ...(stats?.poly !== undefined ? { poly: stats.poly } : {}),
    ...(stats?.edgeCount !== undefined ? { edgeCount: stats.edgeCount } : {}),
    ...(stats?.boundaryEdgeCount !== undefined
      ? { boundaryEdgeCount: stats.boundaryEdgeCount }
      : {}),
    ...(stats?.nonManifoldEdgeCount !== undefined
      ? { nonManifoldEdgeCount: stats.nonManifoldEdgeCount }
      : {}),
    ...(typeof stats?.manifold === 'boolean' ? { manifold: stats.manifold } : {}),
    ...(typeof stats?.watertight === 'boolean' ? { watertight: stats.watertight } : {}),
    ...(stats?.bounds !== undefined ? { bounds: stats.bounds } : {}),
    ...(Number.isFinite(stats?.volume) ? { volume: stats.volume } : {}),
    ...(Number.isFinite(stats?.area) ? { area: stats.area } : {}),
    capabilitySummary: polyMeshCapabilitySummary(),
  }
  if (args.includeFaces === true && state !== null) {
    value.faces = state.faces.slice(0, 64).map((face, index) => ({ index, vertices: [...face] }))
    if (state.faces.length > 64) value.facesTruncated = true
  }
  return ok(value)
}

function readIndexList(value, field, label, minLen) {
  if (!Array.isArray(value) || value.length < minLen) {
    return { error: `${label} 至少需要 ${minLen} 个非负整数索引。`, issues: [`${field}：至少 ${minLen} 项`] }
  }
  const indices = []
  for (let i = 0; i < value.length; i += 1) {
    const n = value[i]
    if (!Number.isInteger(n) || n < 0) {
      return {
        error: `${label} 第 ${i} 项必须是非负整数（收到 ${JSON.stringify(n)}）。`,
        issues: [`${field}[${i}]：应为非负整数`],
      }
    }
    indices.push(n)
  }
  return { value: indices }
}

function readEdgePair(value, field, label) {
  const parsed = readIndexList(value, field, label, 2)
  if (parsed.error !== undefined) return parsed
  if (parsed.value.length !== 2) {
    return { error: `${label} 必须恰好包含 2 个顶点下标 [u, v]。`, issues: [`${field}：需恰好 2 项`] }
  }
  return parsed
}

async function applyPolyPatchBatch(session, objectId, built, extra = {}) {
  if (built?.ok !== true) return fail(built?.message ?? '多边形网格编辑失败。')
  if (typeof session?.updateBatch !== 'function') {
    return fail('当前会话不支持批量写入几何对象（updateBatch）。')
  }
  const res = await session.updateBatch([{ id: objectId, patch: built.patch }])
  if (res?.ok !== true) return passthrough(res ?? {})
  return ok({ objectId, ...(built.stats ?? {}), ...extra })
}

function buildPolyFaceSelections(object, faceIndices) {
  const geo = decodeMeshGeometry(object)
  const poly = decodeMeshPolyGeometry(object)
  const polyData =
    geo !== null && poly !== null
      ? buildPolyMeshData(geo.positions, geo.indices, poly, object.faceOfTriangle)
      : null
  const firstTriByFace = new Map()
  if (polyData !== null) {
    for (let tri = 0; tri < polyData.faceOfTriangle.length; tri += 1) {
      const f = polyData.faceOfTriangle[tri]
      if (!firstTriByFace.has(f)) firstTriByFace.set(f, tri)
    }
  }
  const faceCount = poly?.faceCount ?? (geo !== null ? Math.floor(geo.indices.length / 3) : 0)
  const selections = []
  for (const faceIndex of faceIndices) {
    if (faceIndex >= faceCount) {
      return { error: `面索引 ${faceIndex} 越界（共 ${faceCount} 个面）。` }
    }
    selections.push({
      kind: 'mesh-face',
      objectId: object.id,
      faceIndex,
      triangleIndex: firstTriByFace.get(faceIndex) ?? faceIndex,
    })
  }
  return { selections }
}

async function meshExtrudeFace(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const faces = readIndexList(args.faceIndices, 'faceIndices', '面索引列表', 1)
  if (faces.error !== undefined) return fail(faces.error, faces.issues)
  const options = {}
  if (args.vector !== undefined) {
    const vec = readVec3(args.vector, 'vector', '挤出向量')
    if (vec.error !== undefined) return fail(vec.error, vec.issues)
    options.vector = vec.value
  } else {
    if (typeof args.distance !== 'number' || !Number.isFinite(args.distance)) {
      return fail('挤出需要有限数值 distance（或 vector: [dx,dy,dz]）。', ['distance：需为有限数值'])
    }
    options.distance = args.distance
  }
  const resolved = buildPolyFaceSelections(target.object, faces.value)
  if (resolved.error !== undefined) return fail(resolved.error)
  const built = polyMeshExtrudePatch(target.object, resolved.selections, options)
  return applyPolyPatchBatch(session, args.objectId, built, { op: 'extrude_face' })
}

async function meshMergeFaces(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const faces = readIndexList(args.faceIndices, 'faceIndices', '面索引列表', 2)
  if (faces.error !== undefined) return fail(faces.error, faces.issues)
  const resolved = buildPolyFaceSelections(target.object, faces.value)
  if (resolved.error !== undefined) return fail(resolved.error)
  const built = polyMeshMergeFacesPatch(target.object, resolved.selections)
  return applyPolyPatchBatch(session, args.objectId, built, { op: 'merge_faces' })
}

async function meshExplode(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  if (typeof session?.script !== 'function') {
    return fail('当前会话不支持事务脚本（script），无法炸开网格。')
  }
  const plan = polyMeshExplodePlan(target.object, { byFaces: args.byFaces === true })
  if (plan?.ok !== true) return fail(plan?.message ?? '网格炸开失败。')
  const res = await session.script([
    ...plan.createPayloads.map((object) => ({ op: 'create', object })),
    { op: 'delete', ids: [plan.deleteId] },
  ])
  if (res?.ok !== true) return passthrough(res ?? {})
  return ok({
    objectId: args.objectId,
    op: 'explode',
    count: plan.count,
    ids: Array.isArray(res.ids) ? [...res.ids] : [],
  })
}

async function meshSplitFace(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  if (!Number.isInteger(args.faceIndex) || args.faceIndex < 0) {
    return fail('faceIndex 必须是非负整数。', ['faceIndex：应为非负整数'])
  }
  const options = { faceIndex: args.faceIndex }
  if (args.vertices !== undefined) {
    const pair = readEdgePair(args.vertices, 'vertices', '劈面顶点对')
    if (pair.error !== undefined) return fail(pair.error, pair.issues)
    options.vertices = pair.value
  } else if (args.plane !== undefined) {
    const plane = meshPlaneOf(args)
    if (plane.error !== undefined) return fail(plane.error, plane.issues)
    options.planeOrigin = plane.value.origin
    options.planeNormal = plane.value.normal
  } else {
    return fail('split_face 需要 vertices: [u, v] 或 plane: { origin, normal }。', [
      'vertices/plane：至少提供一组',
    ])
  }
  const built = polyMeshSplitFacePatch(target.object, options)
  return applyPolyPatchBatch(session, args.objectId, built, { op: 'split_face' })
}

async function meshLoopCut(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const edge = readEdgePair(args.edge, 'edge', '起始边')
  if (edge.error !== undefined) return fail(edge.error, edge.issues)
  const options = {
    edge: edge.value,
    ...(args.factor === undefined ? {} : { factor: args.factor }),
  }
  const built = polyMeshLoopCutPatch(target.object, options)
  return applyPolyPatchBatch(session, args.objectId, built, { op: 'loop_cut' })
}

async function meshCollapseEdge(session, args) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const edge = readEdgePair(args.edge, 'edge', '目标边')
  if (edge.error !== undefined) return fail(edge.error, edge.issues)
  const options = {
    edge: edge.value,
    ...(args.keepFactor === undefined ? {} : { keepFactor: args.keepFactor }),
  }
  const built = polyMeshCollapseEdgePatch(target.object, options)
  return applyPolyPatchBatch(session, args.objectId, built, { op: 'collapse_edge' })
}

/** 分析结果的模型侧摘要：去掉 `values` / `segments` 这类大数组，只留数字与元数据。 */
function meshAnalysisValue(analysis, extra) {
  const value = { ...(extra ?? {}) }
  if (!isRecord(analysis)) return value
  if (typeof analysis.kind === 'string') value.kind = analysis.kind
  if (analysis.kind === 'curvature') {
    if (typeof analysis.curvature === 'string') value.curvature = analysis.curvature
    for (const key of ['vertexCount', 'min', 'max', 'mean', 'boundaryVertices', 'interiorVertices', 'totalAngleDefect']) {
      if (Number.isFinite(analysis[key])) value[key] = analysis[key]
    }
    return value
  }
  if (analysis.kind === 'draft') {
    if (Array.isArray(analysis.direction)) value.direction = [...analysis.direction]
    for (const key of [
      'faceCount',
      'min',
      'max',
      'mean',
      'undercutFaces',
      'verticalFaces',
      'horizontalFaces',
      'degenerateFaces',
      'toleranceDeg',
    ]) {
      if (Number.isFinite(analysis[key])) value[key] = analysis[key]
    }
    return value
  }
  if (analysis.kind === 'statistics') {
    for (const key of [
      'vertexCount',
      'triangleCount',
      'edgeCount',
      'boundaryEdges',
      'nonManifoldEdges',
      'area',
      'volume',
      'absVolume',
    ]) {
      if (Number.isFinite(analysis[key])) value[key] = analysis[key]
    }
    if (isRecord(analysis.bounds)) value.bounds = { ...analysis.bounds }
    if (Array.isArray(analysis.areaCentroid)) value.areaCentroid = [...analysis.areaCentroid]
    if (isRecord(analysis.massProperties)) {
      const mass = analysis.massProperties
      const copy = {}
      if (Number.isFinite(mass.mass)) copy.mass = mass.mass
      if (Array.isArray(mass.centroid)) copy.centroid = [...mass.centroid]
      if (typeof mass.watertight === 'boolean') copy.watertight = mass.watertight
      if (isRecord(mass.inertia)) copy.inertia = { ...mass.inertia }
      value.massProperties = copy
    }
    const warnings = warningList(analysis.warnings)
    if (warnings.length > 0) value.warnings = warnings
    return value
  }
  // edges：段数组只回数量，不回逐段顶点下标（几千条边会撑爆上下文）。
  value.boundaryEdges = Number.isFinite(analysis.boundaryEdges) ? analysis.boundaryEdges : 0
  value.nonManifoldEdges = Number.isFinite(analysis.nonManifoldEdges)
    ? analysis.nonManifoldEdges
    : 0
  if (Array.isArray(analysis.boundarySegments)) {
    value.boundarySegmentCount = Math.floor(analysis.boundarySegments.length / 2)
  }
  if (Array.isArray(analysis.nonManifoldSegments)) {
    value.nonManifoldSegmentCount = Math.floor(analysis.nonManifoldSegments.length / 2)
  }
  return value
}

/** 分析公共路径：文档/对象/会话检查 → `analyzeObject`（只读，不写文档）。 */
async function meshAnalyze(session, meshSession, args, request, label) {
  const loaded = requireDocument(session)
  if (loaded.error !== undefined) return fail(loaded.error)
  const target = requireMeshObject(loaded.document, args.objectId, 'objectId')
  if (target.error !== undefined) return fail(target.error)
  const missing = meshSessionMissingReason(meshSession, 'analyzeObject')
  if (missing !== null) return fail(missing)
  const result = await meshSession.analyzeObject(args.objectId, request)
  if (result?.ok !== true) return passthrough(result ?? {})
  if (!isRecord(result.analysis)) {
    return fail(`网格内核没有返回 ${args.objectId} 的${label}结果。`)
  }
  return ok(meshAnalysisValue(result.analysis, { objectId: args.objectId }))
}

/* ───────────────────── 阶段 4（P281）：SDF 客户端树 ───────────────────── */

/** SDF 会话状态读取；缺失/抛错都折成可操作中文，不打断模型循环。 */
function sdfStateOf(sdfSession) {
  if (
    sdfSession === null ||
    sdfSession === undefined ||
    typeof sdfSession.getState !== 'function'
  ) {
    return { error: 'SDF 会话尚未就绪：三维视口还在加载，请稍后重试。' }
  }
  try {
    const state = sdfSession.getState()
    if (!isRecord(state)) return { error: 'SDF 会话状态不可读，请稍后重试。' }
    return { state }
  } catch (error) {
    return { error: `读取 SDF 会话状态失败：${error instanceof Error ? error.message : String(error)}。` }
  }
}

/** SDF 对象摘要：node 树不进上下文（预览/转网格只需要 id 与统计）。 */
function sdfObjectValue(object, extra) {
  const value = { ...(extra ?? {}) }
  if (!isRecord(object)) return value
  if (typeof object.id === 'string') value.objectId = object.id
  if (typeof object.name === 'string') value.name = object.name
  if (typeof object.summary === 'string') value.summary = object.summary
  if (isRecord(object.stats)) {
    if (Number.isFinite(object.stats.nodes)) value.nodes = object.stats.nodes
    if (Number.isFinite(object.stats.depth)) value.depth = object.stats.depth
    if (Array.isArray(object.stats.ops)) value.ops = [...object.stats.ops]
  }
  return value
}

/** 树快照：对象摘要 + 选择/分辨率/预览/最近转换；不返回任何几何数组。 */
function sdfStateValue(state) {
  const objects = Array.isArray(state.objects) ? state.objects : []
  const value = {
    documentBacked: false,
    objectCount: objects.length,
    objects: objects.slice(0, 100).map((object) => sdfObjectValue(object)),
    selectedId: typeof state.selectedId === 'string' ? state.selectedId : null,
    resolution: Number.isFinite(state.resolution) ? state.resolution : null,
    bounds: isRecord(state.bounds) ? { ...state.bounds } : null,
    previewBusy: state.previewBusy === true,
    converting: state.converting === true,
    preview: null,
    lastMesh: isRecord(state.lastMesh) ? { ...state.lastMesh } : null,
  }
  if (isRecord(state.preview)) {
    const preview = state.preview
    value.preview = {
      objectId: typeof preview.objectId === 'string' ? preview.objectId : null,
      vertexCount: Number.isFinite(preview.info?.vertexCount) ? preview.info.vertexCount : null,
      triangleCount: Number.isFinite(preview.info?.triangleCount) ? preview.info.triangleCount : null,
      resolution: Number.isFinite(preview.resolution) ? preview.resolution : null,
      bounds: isRecord(preview.bounds) ? { ...preview.bounds } : null,
    }
  }
  if (isRecord(state.previewError)) {
    value.previewError = {
      code: typeof state.previewError.code === 'string' ? state.previewError.code : null,
      message: typeof state.previewError.message === 'string' ? state.previewError.message : '',
    }
  }
  if (objects.length > 100) value.objectsTruncated = true
  return value
}

/** 可选 id：给了就切到该对象（预览/转网格都作用于当前选中对象）。 */
function sdfSelectFor(args, sdfSession) {
  if (args.id === undefined) return { selectedId: null }
  const selected = sdfSession.select(args.id)
  if (selected?.ok !== true) return { error: selected?.message ?? `没有找到 SDF 对象 ${args.id}。` }
  return { selectedId: args.id }
}

async function sdfPreview(sdfSession, args) {
  const state = sdfStateOf(sdfSession)
  if (state.error !== undefined) return fail(state.error)
  const selected = sdfSelectFor(args, sdfSession)
  if (selected.error !== undefined) return fail(selected.error)
  const result = await sdfSession.preview()
  if (result?.ok !== true) return fail(result?.message ?? 'SDF 预览失败。')
  const preview = isRecord(result.preview) ? result.preview : {}
  const value = {
    objectId: typeof result.objectId === 'string' ? result.objectId : selected.selectedId,
    vertexCount: Number.isFinite(preview.info?.vertexCount) ? preview.info.vertexCount : null,
    triangleCount: Number.isFinite(preview.info?.triangleCount) ? preview.info.triangleCount : null,
    resolution: Number.isFinite(preview.resolution) ? preview.resolution : null,
    cells: Number.isFinite(preview.info?.cells) ? preview.info.cells : null,
    meshMs: Number.isFinite(preview.info?.meshMs) ? preview.info.meshMs : null,
    cached: preview.info?.cached === true,
  }
  return ok(value)
}

async function sdfToMesh(sdfSession, args) {
  const state = sdfStateOf(sdfSession)
  if (state.error !== undefined) return fail(state.error)
  const selected = sdfSelectFor(args, sdfSession)
  if (selected.error !== undefined) return fail(selected.error)
  const result = await sdfSession.toMesh()
  if (result?.ok !== true) return fail(result?.message ?? 'SDF 转网格失败。')
  const value = {
    objectId: typeof result.objectId === 'string' ? result.objectId : selected.selectedId,
    documentBacked: true,
    undoable: true,
  }
  if (typeof result.id === 'string' && result.id !== '') value.id = result.id
  for (const key of ['vertexCount', 'triangleCount', 'resolution']) {
    if (Number.isFinite(result[key])) value[key] = result[key]
  }
  return ok(value)
}

/* ───────────────────────────── 工具表定义 ───────────────────────────── */

/**
 * 造客户端 AI 工具表。
 *
 * @param {object} options
 * @param {object} options.session `createGeoSession()` 实例（create/createBatch/updateBatch/
 *   script/图层写入口/getState）
 * @param {object} [options.curveSession] `createGeoCurveSession()` 实例；求交/投影经它
 *   访问曲线内核（缺省时这两条工具给“内核会话未就绪”，不会伪造结果）
 * @param {object} [options.surfaceSession] `createGeoSurfaceSession()` 实例；曲面编辑
 *   经它把文档 `sf-N` 换成内核 `surface-N`（缺省时 sew/trim 给“内核会话未就绪”）
 * @param {object} [options.brepSession] `createGeoBrepSession()` 实例；缝合/修剪与六种
 *   实体编辑的结果（`brep-N`）都登记在它里面，并经它 `tessellate` 以便视口显示
 * @param {() => object} [options.getBodies] 实体会话快照（`getState()`）；B-rep 工具的
 *   bodyId 来源，`cad.list_bodies` 读它。缺省时 B-rep 工具给“实体会话未就绪”
 * @param {() => object} [options.getCPlane] 当前工作平面（`activeCPlane`）；修剪平面
 *   用它 + offset 构造。缺省时 `cad.trim_surface` 拒绝执行
 * @param {object} [options.meshSession] `createGeoMeshSession()` 实例；网格测量/布尔/
 *   减面/修复/重网格/导出/导入经它串行执行（缺省时 7 条网格工具给“内核会话未就绪”）
 * @param {object} [options.sdfSession] `createGeoSdfSession()` 实例；SDF 客户端树
 *   （基元/布尔/变换/分辨率/预览/转文档网格）经它执行。树只在页面会话里，
 *   与几何文档无关；缺省时 10 条 SDF 工具给“SDF 会话未就绪”
 * @param {object} [options.nativeSurfaceSession] `createControlNetSession()` 实例；
 *   曲线网建面（`cad.network_surface`）走它的 native sidecar `networkSurface`。
 *   缺省时工具给“原生曲面会话尚未就绪”，不伪造结果
 * @param {() => object} [options.getKernelState] 三维内核快照（`solidSession.getState()`）；
 *   曲面历史编辑与多重曲面捕获用它复用命令层的“内核就绪/忙”判定
 * @param {() => object} [options.getNativeSurfaceState] 原生曲面会话快照
 *   （`controlNetSession.getState()`）；`cad.network_surface` 读它的 `status` 能力握手
 * @param {(file: {filename: string, bytesBase64: string, format: string,
 *   bytes: number, mime: string}) => void} [options.download] 导出下载出口
 *   （网格 + 3dm）。`index.js` 传 `downloadFile` 同一份实现；缺省时导出工具
 *   明确报“没有下载能力”，不假装写出文件
 * @param {() => string[]} [options.getSelection] 当前选中 id（缺省读会话快照）
 * @param {(message: string, kind?: string) => void} [options.notify] 成功提示出口（删除用）
 * @returns {object[]} `ClientToolDescriptor[]`，按本数组顺序稳定登记
 */
export function createCadClientTools(options = {}) {
  const session = options.session ?? null
  const curveSession = options.curveSession ?? null
  const surfaceSession = options.surfaceSession ?? null
  const brepSession = options.brepSession ?? null
  const meshSession = options.meshSession ?? null
  const sdfSession = options.sdfSession ?? null
  /**
   * 原生曲线网会话（P274/P280）：`createControlNetSession()`。曲线网建面完全走
   * native sidecar，wasm 没有该能力；缺省时 `cad.network_surface` 给可操作错误，
   * 与命令层“能力未声明就禁用”同一口径。
   */
  const nativeSurfaceSession = options.nativeSurfaceSession ?? null
  const download = typeof options.download === 'function' ? options.download : null
  const getBodies = typeof options.getBodies === 'function' ? options.getBodies : null
  const getCPlane = typeof options.getCPlane === 'function' ? options.getCPlane : null
  /** 三维内核状态（`solidSession.getState()`）：曲面历史命令的同一份可用性判定。 */
  const getKernelState =
    typeof options.getKernelState === 'function' ? options.getKernelState : null
  /** 原生曲面会话状态（`controlNetSession.getState()`）：曲线网能力握手。 */
  const getNativeSurfaceState =
    typeof options.getNativeSurfaceState === 'function' ? options.getNativeSurfaceState : null
  const selectionOf =
    typeof options.getSelection === 'function' ? options.getSelection : undefined
  const notify = typeof options.notify === 'function' ? options.notify : undefined

  /** 一条工具：统一参数校验 + 执行体。 */
  const define = ({ name, title, description, parameters, impact, execute }) => ({
    name,
    namespace: 'cad',
    title,
    description,
    parameters,
    impact,
    handler: async (args) => {
      const issues = validateArgsShape(parameters, args)
      if (issues.length > 0) return fail(`参数有误：${issues.join('；')}。`, issues)
      return execute(args)
    },
  })

  return [
    define({
      name: 'cad.get_state',
      title: '几何文档状态',
      description:
        '读取当前几何文档摘要：版本、单位、对象总数与各类型计数、图层、当前选中 id、撤销历史、' +
        '文档级元数据提示（hasDocumentUserData）。要读全量文档级 userStrings/userData 传 includeUserData:true。改图前先读它。',
      parameters: {
        includeUserData: {
          type: 'boolean',
          description:
            'true 时额外返回 documentUserStrings / documentUserData 全量（缺省只给 hasDocumentUserData 布尔）',
        },
      },
      impact: 'read',
      execute: (args) => getState(session, args),
    }),
    define({
      name: 'cad.list_objects',
      title: '列出几何对象',
      description:
        '列出当前文档里的几何对象摘要（id/kind/layerId/名称），可按 kind 过滤（如 point/line/circle/extrude-surface）。列表只给可引用的 id，细节请读文档；带 userStrings/userData 的对象只标记 hasUserData，要全量请传 includeUserData:true（对象多时上下文会明显变大）。',
      parameters: {
        kind: {
          type: 'string',
          description: '可选的对象类型过滤，如 point/line/circle/spline/extrude-surface',
        },
        includeUserData: {
          type: 'boolean',
          description: 'true 时每条对象带上完整 userStrings/userData（缺省只给 hasUserData 布尔提示）',
        },
      },
      impact: 'read',
      execute: (args) => listObjects(session, args),
    }),
    define({
      name: 'cad.create_point',
      title: '创建点',
      description:
        '按坐标创建一个点对象（单位米）。创建的端点可以被 cad.create_line / cad.create_spline 等工具引用。',
      parameters: {
        point: { ...vec3('[x, y, z]（米）'), required: true },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createPoint(session, args),
    }),
    define({
      name: 'cad.create_line',
      title: '创建直线',
      description:
        '创建直线：start/end 都传 [x,y,z] 时同时创建两个端点；都传已有点 id 时只建线。整批只产生一条 undo。',
      parameters: {
        start: {
          ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-1）'),
          required: true,
        },
        end: {
          ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-2）'),
          required: true,
        },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createLine(session, args),
    }),
    define({
      name: 'cad.create_circle',
      title: '创建圆',
      description:
        '创建圆：圆心坐标 + 半径（米）；normal 缺省 [0,0,1]。会自动创建圆心点，整批只产生一条 undo。',
      parameters: {
        center: { ...vec3('圆心 [x, y, z]（米）'), required: true },
        normal: vec3('圆所在平面的法向，缺省 [0, 0, 1]'),
        radius: { type: 'number', required: true, description: '半径（米，必须 > 0）' },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createCircle(session, args),
    }),
    define({
      name: 'cad.create_spline',
      title: '创建样条',
      description:
        '过拟合点创建样条：fitPoints 是 [[x,y,z], ...] 坐标数组，closed 表示首尾闭合。会自动创建拟合点，整批只产生一条 undo。',
      parameters: {
        fitPoints: {
          type: 'array',
          items: { ...vec3('[x, y, z]（米）'), required: true },
          required: true,
          description: '拟合点坐标数组 [[x,y,z], ...]，至少 2 个',
        },
        closed: { type: 'boolean', description: '是否首尾闭合（缺省 false）' },
        layerId: layerRef,
      },
      impact: 'reversible',
      execute: (args) => createSpline(session, args),
    }),
    define({
      name: 'cad.create_annotation',
      title: '创建三维标注',
      description:
        '创建一条三维标注（P216 文档层）：' +
        '`kind=linear-dimension` 用 `start`/`end`（坐标或点 id）+ 可选 `offset`（米制位移，缺省 [0,0,0.5]）；' +
        '`kind=text` 用 `position` + `text` + 可选 `rotation`（**度**）/`height`（米，缺省 0.25）；' +
        '`kind=leader` 用 `points`（≥2 个坐标或点 id）+ `text` + 可选 `height`；' +
        '`kind=level` 用 `position` + 可选 `text`（写入文档 textOverride）。' +
        '坐标端点在同一批里建点，整批只产生一条 undo。读回用 cad.list_objects（注释对象带关键字段）。' +
        '错误码：annotation-kind-unknown / annotation-text-missing / annotation-text-too-long / ' +
        'annotation-endpoints-missing / annotation-points-missing / annotation-points-duplicate / ' +
        'annotation-position-missing / annotation-point-invalid / annotation-offset-invalid / ' +
        'annotation-height-invalid / annotation-rotation-invalid。',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: [...ANNOTATION_KINDS],
          description: '标注类型：linear-dimension（线性尺寸）/ text（文字）/ leader（引线）/ level（标高）',
        },
        start: { ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-1）'), description: 'linear-dimension 的测量起点' },
        end: { ...pointRef('[x, y, z] 坐标；或已有点 id（如 pt-2）'), description: 'linear-dimension 的测量终点' },
        offset: vec3('linear-dimension 的尺寸线位移 [dx, dy, dz]（米），缺省 [0, 0, 0.5]'),
        position: {
          ...pointRef('[x, y, z] 坐标；或已有点 id'),
          description: 'text / level 的锚点',
        },
        points: {
          type: 'array',
          items: pointRef('[x, y, z] 坐标；或已有点 id'),
          description: 'leader 的折线顶点（≥2 个，坐标或点 id）',
        },
        text: {
          type: 'string',
          description:
            'text / leader 的文字内容（1..512 字符）；level 用它在 textOverride 里覆盖自动标高值',
        },
        height: { type: 'number', description: 'text / leader 的字高（米，> 0；缺省 0.25）' },
        rotation: { type: 'number', description: 'text 的旋转角（度；文档存弧度，缺省 0）' },
      },
      impact: 'reversible',
      execute: (args) => createAnnotation(session, args),
    }),
    define({
      name: 'cad.create_extrude_surface',
      title: '创建拉伸面',
      description:
        '把闭合轮廓曲线沿 vector 拉伸成曲面。profile 是闭合曲线 id（cv-N），也接受旧点 id 数组（自动转闭合折线）；vector 同时表达方向与长度。',
      parameters: {
        profile: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          required: true,
          description: '闭合轮廓曲线 id（cv-N），或旧点 id 数组（≥3）',
        },
        vector: { ...vec3('拉伸向量 [x, y, z]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => createExtrudeSurface(session, args),
    }),
    define({
      name: 'cad.delete_objects',
      title: '删除几何对象',
      description:
        '删除多个几何对象（不可撤销：调用前必须由用户确认）。被其它对象引用时服务端拒绝并列出引用者。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要删除的对象 id 数组（至少 1 个）',
        },
      },
      impact: 'irreversible',
      execute: (args) => deleteObjects(session, notify, args),
    }),
    define({
      name: 'cad.run_script',
      title: '运行几何脚本',
      description:
        '执行一段脚本事务（create/update/delete），整段原子写入且只产生一条 undo；后一个动作能看到前一个动作的结果。actions 与 POST /api/geo/script 同形。',
      parameters: {
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['create', 'update', 'delete'],
                required: true,
                description: '动作类型',
              },
            },
          },
          required: true,
          description:
            '脚本动作数组：create 带 objects、update 带 patches、delete 带 ids（与 POST /api/geo/script 同形）',
        },
      },
      impact: 'reversible',
      execute: (args) => runScript(session, args),
    }),
    define({
      name: 'cad.get_selection',
      title: '当前选择',
      description:
        '读取用户当前选中的几何对象（id 与摘要）。用户说“这个/选中的”时先读它，不要猜 id。默认只标记 hasUserData；要完整 userStrings/userData 请传 includeUserData:true。',
      parameters: {
        includeUserData: {
          type: 'boolean',
          description: 'true 时每条对象带上完整 userStrings/userData（缺省只给 hasUserData 布尔提示）',
        },
      },
      impact: 'read',
      execute: (args) => readSelection(session, selectionOf, args.includeUserData === true),
    }),
    /* ── 阶段 1：曲线编辑（P194） ── */
    define({
      name: 'cad.create_arc',
      title: '创建三点弧',
      description:
        '创建三点弧。start/through/end 同时传 [x,y,z] 时自动创建三个点再建弧；同时传已有点 id（如 pt-1）时只建弧。两种形式不能混用；三点共线/重合由服务端拒绝并原文返回。整批一条 undo，新对象进入当前图层。',
      parameters: {
        start: { ...pointRef('弧起点：[x, y, z] 或已有点 id'), required: true },
        through: { ...pointRef('弧上中间点：[x, y, z] 或已有点 id'), required: true },
        end: { ...pointRef('弧终点：[x, y, z] 或已有点 id'), required: true },
      },
      impact: 'reversible',
      execute: (args) => createArc(session, args),
    }),
    define({
      name: 'cad.create_ellipse',
      title: '创建椭圆',
      description:
        '创建椭圆。center 传 [x,y,z] 时自动创建中心点，传点 id 时只建椭圆；normal 缺省 [0,0,1]；majorRadius 必须 ≥ minorRadius（米）；rotation 是绕法向的角度（度，输入用度、文档存弧度）。整批一条 undo。',
      parameters: {
        center: { ...pointRef('椭圆中心：[x, y, z] 或已有点 id'), required: true },
        normal: vec3('椭圆所在平面的法向，缺省 [0, 0, 1]'),
        majorRadius: { type: 'number', required: true, description: '长半轴（米，> 0）' },
        minorRadius: { type: 'number', required: true, description: '短半轴（米，> 0 且 ≤ 长半轴）' },
        rotation: { type: 'number', description: '绕法向的旋转角（度，缺省 0）' },
      },
      impact: 'reversible',
      execute: (args) => createEllipse(session, args),
    }),
    define({
      name: 'cad.offset_curve',
      title: '偏移曲线',
      description:
        '偏移圆/弧/椭圆（含它们的修剪/偏移结果）：distance 单位米，正 = 外扩、负 = 内缩，不能为 0；样条/直线/折线没有内核偏移，直接拒绝。创建一条 offset-curve，一条 undo。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id（圆/弧/椭圆及其修剪/偏移结果）' },
        distance: { type: 'number', required: true, description: '偏移距离（米，非零；正=外扩、负=内缩）' },
      },
      impact: 'reversible',
      execute: (args) => offsetCurve(session, args),
    }),
    define({
      name: 'cad.trim_curve',
      title: '修剪曲线',
      description:
        '按归一化参数 start/end（0..1，start < end）修剪曲线，创建一条 trimmed-curve；源曲线不被修改。一条 undo。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id' },
        start: { type: 'number', required: true, description: '起点归一化参数（0..1）' },
        end: { type: 'number', required: true, description: '终点归一化参数（0..1，且 > start）' },
      },
      impact: 'reversible',
      execute: (args) => trimCurve(session, args),
    }),
    define({
      name: 'cad.split_curve',
      title: '分割曲线',
      description:
        '按内部分割点 parameters（(0,1) 开区间，可乱序，自动升序去重）把曲线切成 N+1 段 trimmed-curve；批量一条 undo，返回全部分段 id。',
      parameters: {
        id: { type: 'string', required: true, description: '源曲线 id' },
        parameters: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '内部分割点数组（每项在 (0,1) 内，如 [0.25, 0.5] 切成 3 段）',
        },
      },
      impact: 'reversible',
      execute: (args) => splitCurve(session, args),
    }),
    define({
      name: 'cad.join_curves',
      title: '连接曲线',
      description:
        '把 ≥2 条直线/多段线按端点容差（≤1e-6 m）连成一条 polyline；分叉/断口/闭合多段线带原因拒绝。先建新折线再删源线，同一事务一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要连接的直线/多段线 id 数组（至少 2 条）',
        },
      },
      impact: 'reversible',
      execute: (args) => joinCurves(session, args),
    }),
    define({
      name: 'cad.project_point',
      title: '点投影到曲线',
      description:
        '把点投影到曲线（圆/弧/椭圆/样条及其修剪/偏移结果）上的最近点。投影点与已有点重合（<1e-6 m）时不新增，直接返回已有点 id；否则新建一个点（一条 undo）。返回 id、距离与曲线参数。',
      parameters: {
        pointId: { type: 'string', required: true, description: '待投影的点 id' },
        curveId: { type: 'string', required: true, description: '目标曲线 id（内核可建曲线种类）' },
      },
      impact: 'reversible',
      execute: (args) => projectPoint(session, curveSession, args),
    }),
    define({
      name: 'cad.intersect_curves',
      title: '两曲线求交',
      description:
        '求两条曲线（圆/弧/椭圆/样条及其修剪/偏移结果）的交点，坐标按 1e-6 去重后批量建点，返回 ids 与坐标；没有交点时不写文档。一条 undo。',
      parameters: {
        idA: { type: 'string', required: true, description: '第一条曲线 id' },
        idB: { type: 'string', required: true, description: '第二条曲线 id（不能与 idA 相同）' },
      },
      impact: 'reversible',
      execute: (args) => intersectCurves(session, curveSession, args),
    }),
    define({
      name: 'cad.self_intersect_curve',
      title: '曲线自交检测',
      description:
        '检测一条曲线（圆/弧/椭圆/样条/NURBS 及其修剪/偏移结果）与自身的交点，返回 points（坐标 + 两处参数 + transverse）与 warnings（相切/重合说明）。只读：不写文档、不建点；没有自交时 points 为空数组。',
      parameters: {
        id: { type: 'string', required: true, description: '要检测的曲线 id' },
        tolerance: {
          type: 'number',
          description: '可选的 3D 残差容差（米，有限正数）；缺省由内核决定',
        },
      },
      impact: 'read',
      execute: (args) => selfIntersectCurve(session, curveSession, args),
    }),
    /* ── 阶段 1：变换（P194） ── */
    define({
      name: 'cad.move_objects',
      title: '移动对象',
      description:
        '按 delta [dx,dy,dz]（米）移动指定对象；对象引用的点一起移动。整批一条 undo，选择不受影响。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要移动的对象 id 数组（至少 1 个）',
        },
        delta: { ...vec3('位移 [dx, dy, dz]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => moveObjects(session, args),
    }),
    define({
      name: 'cad.rotate_objects',
      title: '旋转对象',
      description:
        '绕世界 Z 轴旋转指定对象，angle 单位度；center 缺省为对象包围盒中心。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要旋转的对象 id 数组（至少 1 个）',
        },
        angle: { type: 'number', required: true, description: '旋转角（度，逆时针为正）' },
        center: vec3('旋转中心 [x, y, z]（米），缺省为包围盒中心'),
      },
      impact: 'reversible',
      execute: (args) => rotateObjects(session, args),
    }),
    define({
      name: 'cad.scale_objects',
      title: '缩放对象',
      description:
        '以 center（缺省为对象包围盒中心）为中心等比缩放指定对象，scale 必须 > 0。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要缩放的对象 id 数组（至少 1 个）',
        },
        scale: { type: 'number', required: true, description: '等比缩放系数（> 0）' },
        center: vec3('缩放中心 [x, y, z]（米），缺省为包围盒中心'),
      },
      impact: 'reversible',
      execute: (args) => scaleObjects(session, args),
    }),
    define({
      name: 'cad.copy_objects',
      title: '复制对象',
      description:
        '复制指定对象并偏移 delta [dx,dy,dz]（米）；被引用的点和 trimmed/offset 来源链一起复制。返回副本 id，副本进入当前图层。整批一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要复制的对象 id 数组（至少 1 个）',
        },
        delta: { ...vec3('副本位移 [dx, dy, dz]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => copyObjects(session, args),
    }),
    define({
      name: 'cad.update_objects',
      title: '修改对象属性',
      description:
        '批量修改对象属性（补丁语义）：name / style{color,visible,locked} / userStrings / userData / text。' +
        '缺字段保持原值；userStrings 与 userData 是整体替换，{} 与 [] 表示清空；' +
        'text 是标注（text/leader）文字内容整体替换，配合 cad.create_annotation 构成“增/改/删”闭环。' +
        '一次调用 = 一条 undo（所有 id 在一次历史提交里写入）。校验失败零写入，' +
        '错误码：cad-invalid-ids / cad-duplicate-ids / cad-object-not-found / ' +
        'patch-field-unsupported / style-field-unsupported / cad-invalid-color / ' +
        'cad-invalid-user-strings / cad-invalid-user-data / cad-invalid-text / ' +
        'patch-text-unsupported / cad-empty-patch。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要修改的对象 id 数组（至少 1 个，不能重复）',
        },
        patch: {
          type: 'object',
          required: true,
          properties: {
            name: { type: 'string', description: '对象显示名称（写入 GeoStyle.name）' },
            style: {
              type: 'object',
              properties: {
                color: { type: 'string', description: '对象颜色 #rrggbb（覆盖图层颜色）' },
                visible: { type: 'boolean', description: '对象自身是否可见（只能进一步关闭）' },
                locked: { type: 'boolean', description: '对象自身是否锁定（只能进一步锁定）' },
              },
              description: '对象样式覆盖 {color?, visible?, locked?}',
            },
            userStrings: {
              type: 'object',
              properties: {},
              description:
                '对象用户字符串 {key: string}：整体替换，{} = 清空；键 1..256 字符、值 ≤8192、≤256 条',
            },
            userData: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  pluginId: { type: 'string', required: true, description: '写数据的应用/插件 uuid' },
                  classId: { type: 'string', description: '3dm 用户数据类 uuid' },
                  className: { type: 'string', description: '类名/描述（仅排障）' },
                  dataBase64: { type: 'string', description: '原始记录字节的 base64' },
                  archiveVersion: { type: 'number', description: '3dm archive 版本（非负整数）' },
                },
              },
              description: '对象级不透明用户数据：整体替换，[] = 清空；≤64 条',
            },
            text: {
              type: 'string',
              description:
                '标注文字内容（整体替换，1..512 字符；只用于 text / leader 标注，标高用 textOverride）',
            },
          },
          description: '要改的字段（只接受 name/style/userStrings/userData/text）',
        },
      },
      impact: 'reversible',
      execute: (args) => updateObjects(session, args),
    }),
    /* ── 阶段 3：对象可见性便捷包装（持久化 style.visible，一批一条 undo） ── */
    define({
      name: 'cad.hide_objects',
      title: '隐藏对象',
      description:
        '隐藏对象：把 ids（省略 = 当前选中）的 style.visible 写成 false。' +
        '这是**持久化文档数据**（与二维的视图状态不同）：随文档保存/读回，' +
        '一次批量 = 一条 undo，cad.undo 可恢复。只改对象级，图层 visible 不受影响。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要隐藏的对象 id 数组；省略表示当前选中的对象',
        },
      },
      impact: 'reversible',
      execute: (args) => hideObjects(session, args),
    }),
    define({
      name: 'cad.isolate_objects',
      title: '隔离对象',
      description:
        '隔离：只让 ids（省略 = 当前选中）可见，其余对象的 style.visible 全部写成 false。' +
        '持久化文档数据，整批一次写入 = 一条 undo（一次 cad.undo 全部恢复）；' +
        '目标对象显式写 visible=true，因此可重复隔离。图层 visible 不受影响。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要保留显示的对象 id 数组；省略表示当前选中的对象',
        },
      },
      impact: 'reversible',
      execute: (args) => isolateObjects(session, args),
    }),
    define({
      name: 'cad.show_all',
      title: '显示全部对象',
      description:
        '把所有 style.visible=false 的对象恢复为 visible=true（持久化文档数据；' +
        '一次批量 = 一条 undo）。**只清对象级隐藏**，图层 visible 是另一层字段，' +
        '用 cad.update_layer 管；没有隐藏对象时不写历史。',
      parameters: {},
      impact: 'reversible',
      execute: () => showAllObjects(session),
    }),
    /* ── 阶段 2：文档级元数据（3dm document user strings / user data） ── */
    define({
      name: 'cad.update_document',
      title: '修改文档元数据',
      description:
        '写文档级元数据（不是对象级）：userStrings / userData。缺字段保持原值；两个字段都是整体替换，' +
        '{} 与 [] 表示清空。一次调用 = 一条 undo（与对象写共用同一份历史）。校验失败零写入，' +
        '错误码：cad-invalid-patch / patch-field-unsupported / cad-invalid-user-strings / ' +
        'cad-invalid-user-data / cad-empty-patch；服务端写闸门另有 geo-invalid-document（含 issues）。',
      parameters: {
        patch: {
          type: 'object',
          required: true,
          properties: {
            userStrings: {
              type: 'object',
              properties: {},
              description:
                '文档用户字符串 {key: string}：整体替换，{} = 清空；键 1..256 字符、值 ≤8192、≤256 条',
            },
            userData: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  pluginId: { type: 'string', required: true, description: '写数据的应用/插件 uuid' },
                  classId: { type: 'string', description: '3dm 用户数据类 uuid' },
                  className: { type: 'string', description: '类名/描述（仅排障）' },
                  dataBase64: { type: 'string', description: '原始记录字节的 base64' },
                  archiveVersion: { type: 'number', description: '3dm archive 版本（非负整数）' },
                },
              },
              description: '文档级不透明用户数据：整体替换，[] = 清空；≤64 条',
            },
          },
          description: '要写的文档元数据（只接受 userStrings/userData）',
        },
      },
      impact: 'reversible',
      execute: (args) => updateDocument(session, args),
    }),
    /* ── 阶段 1：图层 / 选择（P194） ── */
    define({
      name: 'cad.list_layers',
      title: '列出图层',
      description:
        '列出全部图层：id、名称、颜色、可见/锁定、对象数、是否当前层，以及当前图层 id。',
      parameters: {},
      impact: 'read',
      execute: () => listLayers(session),
    }),
    define({
      name: 'cad.create_layer',
      title: '新建图层',
      description:
        '新建图层（name 必填，可带 color/visible/locked）。新对象仍进入当前图层，切换用 cad.set_current_layer。一条 undo，可撤销。',
      parameters: {
        name: { type: 'string', required: true, description: '图层名称（非空，不能与已有图层重名）' },
        color: { type: 'string', description: '图层颜色（十六进制色值字符串）' },
        visible: { type: 'boolean', description: '是否可见（缺省 true）' },
        locked: { type: 'boolean', description: '是否锁定（缺省 false）' },
      },
      impact: 'reversible',
      execute: (args) => createLayer(session, args),
    }),
    define({
      name: 'cad.update_layer',
      title: '修改图层',
      description:
        '修改图层字段：patch 只接受 name/color/visible/locked 中的项（至少一项）。一条 undo，可撤销。',
      parameters: {
        id: { type: 'string', required: true, description: '图层 id' },
        patch: {
          type: 'object',
          required: true,
          properties: {
            name: { type: 'string', description: '新名称（非空，不能重名）' },
            color: { type: 'string', description: '新颜色（十六进制色值字符串）' },
            visible: { type: 'boolean', description: '是否可见' },
            locked: { type: 'boolean', description: '是否锁定' },
          },
          description: '要改的字段（只接受 name/color/visible/locked）',
        },
      },
      impact: 'reversible',
      execute: (args) => updateLayer(session, args),
    }),
    define({
      name: 'cad.set_current_layer',
      title: '切换当前图层',
      description: '把指定图层设为当前图层；之后新建的对象进入该层。一条 undo，可撤销。',
      parameters: {
        id: { type: 'string', required: true, description: '目标图层 id' },
      },
      impact: 'reversible',
      execute: (args) => setCurrentLayer(session, args),
    }),
    define({
      name: 'cad.assign_layer',
      title: '对象改图层',
      description: '把一批对象移到指定图层，一次批量写入、一条 undo。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要迁移的对象 id 数组（至少 1 个）',
        },
        layerId: { type: 'string', required: true, description: '目标图层 id' },
      },
      impact: 'reversible',
      execute: (args) => assignLayer(session, args),
    }),
    define({
      name: 'cad.delete_layer',
      title: '删除图层',
      description:
        '删除图层（可 undo，与删除对象不同）。当前图层/最后一个图层/层上仍有对象时服务端拒绝，错误原文返回；层上仍有对象时必须显式给 moveTo，不会自动迁移。',
      parameters: {
        id: { type: 'string', required: true, description: '要删除的图层 id' },
        moveTo: { type: 'string', description: '层上对象的迁移目标图层 id（层为空时不需要）' },
      },
      impact: 'reversible',
      execute: (args) => deleteLayer(session, args),
    }),
    define({
      name: 'cad.select_objects',
      title: '设置当前选择',
      description:
        '把指定对象设为当前选择（只改选择、不改文档、不入 undo）。隐藏/锁定/不存在的 id 不静默丢弃，会在 ignored 里逐个说明原因。',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要选中的对象 id 数组（至少 1 个）',
        },
      },
      impact: 'reversible',
      execute: (args) => selectObjects(session, args),
    }),
    /* ── 阶段 2：曲面创建（P202） ── */
    define({
      name: 'cad.create_planar_surface',
      title: '创建平面面',
      description:
        '创建平面面：boundaries 给闭合平面曲线 id（首条外边界），或给 origin/u/v 三点坐标（自动生成闭合折线）。两条路径都只产生一条 undo。',
      parameters: {
        boundaries: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          description: '闭合平面曲线 id（cv-N）或 id 数组；首条是外边界',
        },
        origin: vec3('origin [x, y, z]（米；旧格式）'),
        u: vec3('u 方向邻点 [x, y, z]（米；旧格式）'),
        v: vec3('v 方向邻点 [x, y, z]（米；旧格式）'),
      },
      impact: 'reversible',
      execute: (args) => createPlanarSurface(session, args),
    }),
    define({
      name: 'cad.create_revolve_surface',
      title: '创建旋转面',
      description:
        '把闭合轮廓曲线绕轴旋转成曲面。profile 是闭合曲线 id（cv-N）或旧点 id 数组；axisOrigin/axisDirection 表达旋转轴（方向不能为零向量）；angleDeg 单位度、范围 (0, 360]。只建面、一条 undo。',
      parameters: {
        profile: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          required: true,
          description: '闭合轮廓曲线 id（cv-N），或旧点 id 数组（≥3）',
        },
        axisOrigin: { ...vec3('旋转轴原点 [x, y, z]（米）'), required: true },
        axisDirection: { ...vec3('旋转轴方向 [x, y, z]（不能为零向量）'), required: true },
        angleDeg: { type: 'number', required: true, description: '旋转角（度，(0, 360]；360 = 整圈）' },
      },
      impact: 'reversible',
      execute: (args) => createRevolveSurface(session, args),
    }),
    define({
      name: 'cad.create_loft_surface',
      title: '创建放样面',
      description:
        '由 ≥2 个等点数闭合截面放样成曲面：sections 是闭合曲线 id 数组，或旧点 id 矩阵（每截面 ≥3 点、各截面点数一致）。只建面、一条 undo。',
      parameters: {
        sections: {
          type: 'array',
          items: { type: 'array', items: { type: 'string' }, acceptsId: true },
          required: true,
          description: '闭合截面曲线 id 数组（≥2），或旧点 id 数组的数组',
        },
      },
      impact: 'reversible',
      execute: (args) => createLoftSurface(session, args),
    }),
    define({
      name: 'cad.create_sweep_surface',
      title: '创建扫掠面',
      description:
        '闭合轮廓曲线沿路径曲线扫掠成曲面：profile/rail 给曲线 id（rail 是 v4 字段名，path 是旧别名），也接受旧点 id 数组。只建面、一条 undo。',
      parameters: {
        profile: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          required: true,
          description: '闭合轮廓曲线 id（cv-N），或旧点 id 数组',
        },
        rail: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          description: '扫掠路径曲线 id（cv-N；path 是旧别名）',
        },
        path: {
          type: 'array',
          items: { type: 'string' },
          acceptsId: true,
          description: '旧字段名：与 rail 同义',
        },
      },
      impact: 'reversible',
      execute: (args) => createSweepSurface(session, args),
    }),
    define({
      name: 'cad.create_patch_surface',
      title: '创建四边补面',
      description:
        '由恰好 4 条边界曲线补面：boundaries 给 4 条曲线 id，也接受旧点 id 矩阵（每条 ≥2 点）。只建面、一条 undo。',
      parameters: {
        boundaries: {
          type: 'array',
          items: { type: 'array', items: { type: 'string' }, acceptsId: true },
          required: true,
          description: '4 条边界曲线 id 数组，或旧点 id 数组的数组',
        },
      },
      impact: 'reversible',
      execute: (args) => createPatchSurface(session, args),
    }),
    /* ── 阶段 2：曲面编辑（P202） ── */
    define({
      name: 'cad.create_nurbs_surface',
      title: '创建 NURBS 曲面',
      description:
        '创建**文档级** NURBS 曲面（可保存/重开/撤销）：poles 是 [x,y,z] 的二维网格（poles[u][v]，至少 2×2），' +
        'degreeU/degreeV 缺省 2（必须小于对应方向极点数）；节点不手填，按 clamped 均匀规则由极点数/次数生成。' +
        '写文档、一条 undo；显示/重建由原生 sidecar 完成（wasm 没有 B 样条构造入口）。',
      parameters: {
        poles: {
          type: 'array',
          required: true,
          items: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          description: '极点网格 [[[x,y,z], ...], ...]：poles[u][v]，至少 2 行 × 2 列',
        },
        degreeU: {
          type: 'number',
          description: 'U 方向次数（1..3，缺省 2；必须小于极点行数）',
        },
        degreeV: {
          type: 'number',
          description: 'V 方向次数（1..3，缺省 2；必须小于极点列数）',
        },
        weights: {
          type: 'array',
          items: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          description: '有理权值网格（与 poles 同形、全为正数；缺省 = 非有理曲面）',
        },
        closedU: {
          type: 'boolean',
          description: 'U 方向闭合（要求第 0 行与最后一行极点重合；缺省 false）',
        },
        closedV: {
          type: 'boolean',
          description: 'V 方向闭合（要求第 0 列与最后一列极点重合；缺省 false）',
        },
      },
      impact: 'reversible',
      execute: (args) => createNurbsSurface(session, args),
    }),
    define({
      name: 'cad.edit_surface_poles',
      title: '移动 NURBS 曲面极点',
      description:
        '移动 1 张文档级 NURBS 曲面的极点：moves 每项 {u, v, point}（u/v 是 0 基下标，point 是 [x,y,z] 米）；' +
        '整批只产生一条 undo，越界/非有限坐标整批拒绝。写文档后由原生 sidecar 重建面（只改坐标走 setPole，不新建曲面）。',
      parameters: {
        objectId: {
          type: 'string',
          required: true,
          acceptsId: true,
          description: 'NURBS 曲面对象 id（sf-*，见 cad.list_objects）',
        },
        moves: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            properties: {
              u: { type: 'number', required: true, description: '极点行下标（0 基）' },
              v: { type: 'number', required: true, description: '极点列下标（0 基）' },
              point: {
                type: 'array',
                required: true,
                items: { type: 'number' },
                description: '新坐标 [x, y, z]（米）',
              },
            },
          },
          description: '极点移动列表 [{u, v, point}, ...]（至少 1 项）',
        },
      },
      impact: 'reversible',
      execute: (args) => editSurfacePoles(session, args),
    }),
    define({
      name: 'cad.sew_surfaces',
      title: '缝合曲面',
      description:
        '把 ≥2 个文档曲面缝成 B-rep 结果：先把每个曲面 ensure 成内核 surface-N，再 POST /brep/sew，结果登记进 B-rep 结果列表（brep-N）并在视口显示。结果不是文档对象、源曲面保留；返回 brepId/area/faceCount/valid（缝合结果没有体积就不写 volume）。可释放（reversible）。',
      parameters: {
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要缝合的曲面对象 id 数组（≥2 个 sf-* 曲面）',
        },
      },
      impact: 'reversible',
      execute: (args) => sewSurfaces(session, surfaceSession, brepSession, args),
    }),
    define({
      name: 'cad.trim_surface',
      title: '修剪曲面',
      description:
        '按当前工作平面（法向/原点）沿法向偏移 offset 后修剪一个曲面，keepSide 选择保留正/反一侧；结果登记进 B-rep 结果列表（brep-N）并在视口显示。源曲面保留；offset 必须在 ±50 m 内。可释放（reversible）。',
      parameters: {
        objectId: { type: 'string', required: true, description: '要修剪的单个曲面对象 id（sf-*）' },
        offset: { type: 'number', required: true, description: '沿当前工作平面法向的偏移（米，±50 内）' },
        keepSide: {
          type: 'string',
          required: true,
          description: "保留侧：'positive'（法向一侧）或 'negative'（反向一侧）",
        },
      },
      impact: 'reversible',
      execute: (args) => trimSurface(session, surfaceSession, brepSession, getCPlane, args),
    }),
    /* ── 阶段 4（P280）：曲面历史编辑 ── */
    define({
      name: 'cad.join_surfaces',
      title: '连接曲面（保留历史）',
      description:
        '把 ≥2 个曲面写成 joined-surface 文档对象：sources 记录来源曲面，删除保护仍生效；写文档前先用内核预览同一条重建链，失败零写入。返回新对象 id/来源/面积/面数与一条 undo。与缝合（cad.sew_surfaces，只产生临时 brep-N）不同，这是持久的文档历史对象。',
      parameters: {
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要连接的曲面对象 id 数组（≥2 个 sf-* 曲面）',
        },
      },
      impact: 'reversible',
      execute: (args) => joinSurfaces(session, surfaceSession, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.trim_surface_by_curve',
      title: '按曲线修剪曲面',
      description:
        '用 ≥1 条闭合边界曲线（圆/椭圆/闭合多段线/闭合样条，必须共面）修剪 1 个曲面，写成 trimmed-surface 文档对象（记录 source/cutters 历史）；keep 选择保留 inside（边界内）或 outside（边界外）。写文档前内核预览，失败零写入；一条 undo，可用 cad.untrim_surface 恢复。',
      parameters: {
        objectId: { type: 'string', required: true, description: '被修剪的单个曲面对象 id（sf-*）' },
        cutterIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '闭合边界曲线 id 数组（≥1 条，如圆 cv-N）',
        },
        keep: {
          type: 'string',
          required: true,
          description: "保留侧：'inside'（边界内）或 'outside'（边界外）",
        },
      },
      impact: 'reversible',
      execute: (args) =>
        trimSurfaceByCurve(session, surfaceSession, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.untrim_surface',
      title: '恢复修剪',
      description:
        '删除一个 trimmed-surface 的修剪历史并恢复来源曲面：只删除修剪面对象本身，来源曲面从未被修改、原样保留。一条 undo；返回被删除 id 与恢复的 source。',
      parameters: {
        objectId: { type: 'string', required: true, description: '要恢复的 trimmed-surface id（sf-*）' },
      },
      impact: 'reversible',
      execute: (args) => untrimSurface(session, args),
    }),
    define({
      name: 'cad.offset_surface',
      title: '偏移曲面',
      description:
        '沿法向把 1 个曲面或多重曲面偏移 distance，写成 offset-surface 文档对象（source/distance 历史）；正距离沿源法向、负距离反向，不能为 0。写文档前内核预览，失败零写入；一条 undo。',
      parameters: {
        objectId: {
          type: 'string',
          required: true,
          description: '来源曲面或多重曲面对象 id（sf-*）',
        },
        distance: { type: 'number', required: true, description: '偏移距离（米，非零；正=沿法向）' },
      },
      impact: 'reversible',
      execute: (args) =>
        offsetSurface(session, surfaceSession, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.shell_surface',
      title: '壳曲面',
      description:
        '把 1 个面/壳（或多重曲面）按壁厚加厚成实体，写成 shell-surface 文档对象（source/thickness 历史）；thickness 必须 > 0。写文档前内核预览，失败零写入；一条 undo。对实体请用 cad.shell_body。',
      parameters: {
        objectId: {
          type: 'string',
          required: true,
          description: '来源曲面或多重曲面对象 id（sf-*）',
        },
        thickness: { type: 'number', required: true, description: '壁厚（米，> 0）' },
      },
      impact: 'reversible',
      execute: (args) =>
        shellSurface(session, surfaceSession, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.network_surface',
      title: '曲线网建面（原生）',
      description:
        '用 2–4 条开放曲线建 B 样条面，写成 polysurface 文档对象：2 条按截面放样、3–4 条按闭环 Coons 填充（native sidecar 的 GeomFill）。只接受开放曲线；能力 surfaceNetwork 未握手时返回原文原因、不伪造结果。一条 undo。',
      parameters: {
        curveIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '2–4 条开放曲线 id 数组（cv-*，顺序决定 U/V 分组）',
        },
      },
      impact: 'reversible',
      execute: (args) =>
        networkSurface(session, nativeSurfaceSession, getKernelState, getNativeSurfaceState, args),
    }),
    define({
      name: 'cad.match_surface',
      title: '曲面匹配（原生 MatchSrf）',
      description:
        '把 1 个非有理 NURBS 控制网面（sourceId）的边界按 G0/G1/G2 精确匹配到另一个 NURBS 面（targetId）的边界。' +
        '两侧沿边次数/极点数目必须相同（G1/G2 还需跨边界方向同规格），否则返回原文原因、不做近似；' +
        '成功后只改源面极点（一条 undo），keepTarget=false 时同一条 undo 里删除目标对象。' +
        '结果带实测偏差：最大缝隙（米）、法向夹角（度）、主曲率差（1/m）。',
      parameters: {
        sourceId: {
          type: 'string',
          required: true,
          description: '被匹配/修改的 NURBS 控制网面 id（nurbs-surface）',
        },
        targetId: {
          type: 'string',
          required: true,
          description: '目标 NURBS 控制网面 id（nurbs-surface，保持不改）',
        },
        sourceSide: {
          type: 'string',
          enum: ['u0', 'u1', 'v0', 'v1'],
          required: true,
          description: '源面的边界边：四条自然等参边之一',
        },
        targetSide: {
          type: 'string',
          enum: ['u0', 'u1', 'v0', 'v1'],
          required: true,
          description: '目标面的边界边：四条自然等参边之一',
        },
        continuity: {
          type: 'string',
          enum: ['G0', 'G1', 'G2'],
          required: true,
          description: '连续级别：G0 位置 / G1 切向 / G2 曲率',
        },
        keepTarget: {
          type: 'boolean',
          description: '是否保留目标面（缺省 true；false = 同一条 undo 里删除目标对象）',
        },
      },
      impact: 'reversible',
      execute: (args) =>
        matchSurface(session, nativeSurfaceSession, getKernelState, getNativeSurfaceState, args),
    }),
    define({
      name: 'cad.fillet_polysurface_edges',
      title: '多重曲面边圆角（原生）',
      description:
        '对 1 个多重曲面选中的边倒圆角：edgeIndices 是 0 基边号（见 cad.get_polysurface），radius 单位米、必须 > 0；原生 sidecar 预览成功后写回同一个对象（保留样式/来源，一条 undo），失败保留原对象。能力 brepFillet 未握手时返回原文原因、不伪造结果。',
      parameters: {
        objectId: { type: 'string', required: true, description: '多重曲面 id（polysurface）' },
        edgeIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要倒圆角的边号数组（0 基，≥1 条）',
        },
        radius: { type: 'number', required: true, description: '圆角半径（米，> 0）' },
      },
      impact: 'reversible',
      execute: (args) => filletPolysurfaceEdges(session, brepSession, getKernelState, args),
    }),
    /* ── 阶段 2：B-rep 编辑（P202） ── */
    define({
      name: 'cad.blend_polysurface_edges',
      title: '多重曲面边混接（原生 BlendEdge）',
      description:
        '对 1 个多重曲面选中的边做边混接（BlendEdge）：continuity G1/G2 映射为原生 BRepFilletAPI_MakeFillet 的曲面内部连续性（G2 不承诺与支撑面曲率连续）；半径可用 radius（常量）、startRadius+endRadius（两端不同）或 radiusPoints（沿边变半径，{t∈[0,1], radius}，首末 t 必须 0/1）。原生预览成功后写回同一个对象（一条 undo），失败保留原对象。能力 brepBlend 未握手时返回原文原因。',
      parameters: {
        objectId: { type: 'string', required: true, description: '多重曲面 id（polysurface）' },
        edgeIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要混接的边号数组（0 基，≥1 条）',
        },
        continuity: {
          type: 'string',
          enum: ['G1', 'G2'],
          description: 'G1（缺省，相切）/ G2（fillet 曲面内部 C2）',
        },
        radius: { type: 'number', description: '常量半径（米，> 0）' },
        startRadius: { type: 'number', description: '两端不同时的起点半径（米，> 0）' },
        endRadius: { type: 'number', description: '两端不同时的终点半径（米，> 0）' },
        radiusPoints: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              t: { type: 'number' },
              radius: { type: 'number' },
            },
            required: ['t', 'radius'],
          },
          description: '沿边变半径控制点 [{t, radius}, …]（首 t=0、末 t=1）',
        },
      },
      impact: 'reversible',
      execute: (args) => blendPolysurfaceEdges(session, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.blend_polysurface_surfaces',
      title: '多重曲面面混接（原生 Surface Blend）',
      description:
        '在同一个多重曲面的同一个自由边界环上选 2 条开放边界边，用原生 BRepOffsetAPI_MakeFilling 生成过渡面：continuity G0/G1（G2 明确不支持），output face（只有混接面）或 shell（缺省，与输入缝合；闭合时成为实体）。G1 实测法向角误差超阈值时 sidecar 明确失败，不把“接近”说成“相切”。写回同一个对象（一条 undo）。能力 surfaceBlend 未握手时返回原文原因。',
      parameters: {
        objectId: { type: 'string', required: true, description: '多重曲面 id（polysurface）' },
        edgeIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '恰好 2 条开放边界边的 0 基边号',
        },
        continuity: {
          type: 'string',
          enum: ['G0', 'G1'],
          description: 'G0（只贴合）/ G1（与支撑面相切）',
        },
        output: {
          type: 'string',
          enum: ['face', 'shell'],
          description: 'face 只返回混接面；shell（缺省）与输入缝合',
        },
      },
      impact: 'reversible',
      execute: (args) => blendPolysurfaceSurfaces(session, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.untrim_surface_face',
      title: '多重曲面面反修剪（原生）',
      description:
        '对 1 个多重曲面的 1 张面做 Untrim：原生 sidecar 取该面底层 B 样条曲面，按自然参数域重建未修剪面并替换，其它面/逐面颜色不变；写回同一个对象（一条 undo），失败保留原对象。只支持 B 样条面（平面/圆柱/球面等解析面会被拒绝，不伪造"已恢复"）；自然域超出相邻面时壳会开放，返回 closed/freeEdgeCount。能力 brepUntrim 未握手时返回原文原因。',
      parameters: {
        objectId: { type: 'string', required: true, description: '多重曲面 id（polysurface）' },
        faceIndex: {
          type: 'number',
          required: true,
          description: '要反修剪的面号（0 基，见 cad.get_polysurface）',
        },
      },
      impact: 'reversible',
      execute: (args) => untrimPolysurfaceFace(session, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.fillet_body',
      title: '实体倒圆角',
      description:
        '对实体全部边倒圆角（内核 v1 不支持单边选择）。bodyId 来自 3D 实体会话（见 cad.list_bodies），不是文档对象 id；radius 单位米、必须 > 0。结果进 B-rep 结果列表并在视口显示，源实体保留；可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('实体 id（bodyId，见 cad.list_bodies）'), required: true },
        radius: { type: 'number', required: true, description: '圆角半径（米，> 0）' },
      },
      impact: 'reversible',
      execute: (args) => filletBody(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.chamfer_body',
      title: '实体倒角',
      description:
        '对实体全部边倒角（内核 v1 不支持单边选择）。bodyId 来自 3D 实体会话；distance 单位米、必须 > 0。结果进 B-rep 结果列表，源实体保留；可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('实体 id（bodyId，见 cad.list_bodies）'), required: true },
        distance: { type: 'number', required: true, description: '倒角距离（米，> 0）' },
      },
      impact: 'reversible',
      execute: (args) => chamferBody(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.shell_body',
      title: '实体抽壳',
      description:
        '按壁厚抽壳。bodyId 来自 3D 实体会话；faceIds 可选（开口面号，缺省/空数组 = 封闭空腔）。结果进 B-rep 结果列表，源实体保留；可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('实体 id（bodyId，见 cad.list_bodies）'), required: true },
        thickness: { type: 'number', required: true, description: '壁厚（米，> 0）' },
        faceIds: {
          type: 'array',
          items: { type: 'number' },
          description: '开口面号数组（非负整数；缺省或空 = 封闭空腔）',
        },
      },
      impact: 'reversible',
      execute: (args) => shellBody(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.offset_body',
      title: '实体偏移',
      description:
        '把实体表面沿法向偏移出新的 B-rep 结果。bodyId 来自 3D 实体会话；distance 非零（正向外、负向内）。结果进 B-rep 结果列表，源实体保留；可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('实体 id（bodyId，见 cad.list_bodies）'), required: true },
        distance: { type: 'number', required: true, description: '偏移距离（米，非零；正=向外）' },
      },
      impact: 'reversible',
      execute: (args) => offsetBody(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.thicken_body',
      title: '实体加厚',
      description:
        '按厚度把实体加厚为 B-rep 结果。内核 v1 的加厚面向面/壳，对实体可能返回明确的 422（如“thicken 需要面/壳体”），该错误原文返回、不伪造结果。bodyId 来自 3D 实体会话；thickness 单位米、必须 > 0。可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('实体 id（bodyId，见 cad.list_bodies）'), required: true },
        thickness: { type: 'number', required: true, description: '加厚厚度（米，> 0）' },
      },
      impact: 'reversible',
      execute: (args) => thickenBody(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.section_bodies',
      title: '两实体截面',
      description:
        '求两个实体的截面/交线（纯边结果）。bodyId 与 otherBodyId 都来自 3D 实体会话且必须不同；结果进 B-rep 结果列表并在视口显示，源实体保留；可释放（reversible）。',
      parameters: {
        bodyId: { ...bodyRef('第一个实体 id（见 cad.list_bodies）'), required: true },
        otherBodyId: { ...bodyRef('第二个实体 id（不能与 bodyId 相同）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => sectionBodies(brepSession, getBodies, args),
    }),
    define({
      name: 'cad.list_bodies',
      title: '列出三维实体',
      description:
        '列出 3D 实体会话里的实体（bodyId、体积/质量/面数/三角形数）与当前选中实体。B-rep 工具的 bodyId 来自这张表；bodyId 不是几何文档对象 id。',
      parameters: {},
      impact: 'read',
      execute: () => listBodies(getBodies),
    }),
    /* ── 阶段 4（P280）：多重曲面 ── */
    define({
      name: 'cad.get_polysurface',
      title: '读取多重曲面拓扑',
      description:
        '读取一个多重曲面的持久化摘要：面积、valid、是否实体、面数与逐面面积、边数与逐边相邻面号（0 基），以及 sources/editHistory/bounds。面号/边号是 cad.extract_polysurface_faces / cad.split_polysurface / cad.fillet_polysurface_edges 的输入；只读，不回 B-Rep 字节。',
      parameters: {
        objectId: { type: 'string', required: true, description: '多重曲面 id（polysurface）' },
      },
      impact: 'read',
      execute: (args) => getPolysurface(session, args),
    }),
    define({
      name: 'cad.capture_polysurface',
      title: '捕获多重曲面',
      description:
        '把 ≥1 个曲面（含 Join/修剪历史面）的精确 B-Rep、face/edge 拓扑与显示网格存成 polysurface 文档对象；多张曲面先用 Join 同一条重建链缝成 brep-N 再整体捕获。保存/重开不依赖内核会话；来源保留，一条 undo。已经是 polysurface 的对象会被拒绝（无需重复捕获）。',
      parameters: {
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要捕获的曲面对象 id 数组（≥1 个 sf-* 曲面，不能是 polysurface）',
        },
      },
      impact: 'reversible',
      execute: (args) =>
        capturePolysurface(session, surfaceSession, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.extract_polysurface_faces',
      title: '提取多重曲面面',
      description:
        '把多重曲面选中的面逐一提取成新的 polysurface 文档对象（每张面一个对象，Rhino ExtractSrf 语义）；来源对象保留，新对象 sources 记录它。faceIndices 是 0 基面号（见 cad.get_polysurface）。每张面都经内核捕获成功才整批写入，一条 undo。',
      parameters: {
        objectId: { type: 'string', required: true, description: '来源多重曲面 id（polysurface）' },
        faceIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要提取的面号数组（0 基，≥1 张）',
        },
      },
      impact: 'reversible',
      execute: (args) => extractPolysurfaceFaces(session, brepSession, args),
    }),
    define({
      name: 'cad.explode_polysurface',
      title: '炸开多重曲面',
      description:
        '把 ≥1 个多重曲面按面炸开成多个 polysurface 对象，并在同一事务里删除原对象；结果用 editHistory 记录 explode 溯源（sources 为空，避免删除保护 409）。整批一条 undo，可整体恢复。',
      parameters: {
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要炸开的多重曲面 id 数组（≥1 个）',
        },
      },
      impact: 'reversible',
      execute: (args) => explodePolysurface(session, brepSession, args),
    }),
    define({
      name: 'cad.split_polysurface',
      title: '分割多重曲面',
      description:
        '把 1 个多重曲面沿面或边拆成多个 polysurface：faceIndices = 选中面一块/其余一块（给全部面等于没分割，拒绝）；edgeIndices = 把选中边当剪口、按面邻接图取连通分量。faceIndices 与 edgeIndices 恰好给一种。结果与炸开一样同事务删除原对象、记录 editHistory，一条 undo。',
      parameters: {
        objectId: { type: 'string', required: true, description: '要分割的多重曲面 id（polysurface）' },
        faceIndices: {
          type: 'array',
          items: { type: 'number' },
          description: '按面分割：选中面号数组（0 基）；与 edgeIndices 二选一',
        },
        edgeIndices: {
          type: 'array',
          items: { type: 'number' },
          description: '按边分割：剪开的边号数组（0 基）；与 faceIndices 二选一',
        },
      },
      impact: 'reversible',
      execute: (args) => splitPolysurface(session, brepSession, getKernelState, args),
    }),
    define({
      name: 'cad.rebuild_polysurface',
      title: '重建多重曲面',
      description:
        '用内核重新捕获 1 个多重曲面的 B-Rep/拓扑/网格并写回同一个对象（面级编辑后刷新）；保留样式/逐面颜色/溯源，面数变化会如实报告。一条 undo；一次只处理 1 个对象（保证一条 undo）。',
      parameters: {
        objectId: { type: 'string', required: true, description: '要重建的多重曲面 id（polysurface）' },
      },
      impact: 'reversible',
      execute: (args) => rebuildPolysurface(session, brepSession, getKernelState, args),
    }),
    /* ── 阶段 4（P280）：块 ── */
    define({
      name: 'cad.list_blocks',
      title: '列出块定义与实例',
      description:
        '列出当前文档的块定义（id/名称/对象数/被实例引用数）与块实例（id/definitionId/insert/rotation/scale），以及当前是否正在编辑某个定义。创建/插入/炸开块前先读它拿真实 id。',
      parameters: {},
      impact: 'read',
      execute: () => listBlocks(session),
    }),
    define({
      name: 'cad.create_block',
      title: '创建块',
      description:
        '由 ≥1 个模型空间对象创建块定义并命名。replace=false（缺省）= 只建定义、原对象留在模型空间；replace=true = 同一事务里建定义 + 插入实例并删除原对象（一条 undo）。块定义不能直接再做成块（嵌套请选块实例）。',
      parameters: {
        name: { type: 'string', required: true, description: '块名（1–64 字符，非空）' },
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '组成块定义的对象 id 数组（≥1 个模型空间对象/块实例）',
        },
        replace: {
          type: 'boolean',
          description: '是否用块实例替换原对象（缺省 false = 只建定义、保留原对象）',
        },
      },
      impact: 'reversible',
      execute: (args) => createBlock(session, args),
    }),
    define({
      name: 'cad.insert_block',
      title: '插入块实例',
      description:
        '在文档里插入一个块实例：definitionId 必须是已存在的 block-definition（见 cad.list_blocks），insert 是插入点 [x,y,z]（米），rotation 单位度、scale 是三轴比例（分量 > 0）。一条 undo。',
      parameters: {
        definitionId: { type: 'string', required: true, description: '块定义 id（blk-N）' },
        insert: { ...vec3('插入点 [x, y, z]（米）'), required: true },
        rotation: { type: 'number', description: '绕插入点的旋转（度；缺省 0）' },
        scale: vec3('三轴等比/非等比缩放，缺省 [1, 1, 1]；分量必须 > 0'),
      },
      impact: 'reversible',
      execute: (args) => insertBlock(session, args),
    }),
    define({
      name: 'cad.explode_block',
      title: '炸开块实例',
      description:
        '把一个块实例炸开成展开后的普通几何对象，并删除实例；整批一条 undo。非等比缩放/缺定义/成环的实例会被服务端 422 拒绝并给原文，不伪造结果。',
      parameters: {
        objectId: { type: 'string', required: true, description: '块实例 id（bin-N）' },
      },
      impact: 'reversible',
      execute: (args) => explodeBlock(session, args),
    }),
    define({
      name: 'cad.open_block_definition',
      title: '打开块定义编辑',
      description:
        '进入块定义编辑模式：文档切换为该定义的局部几何（提升为顶层对象），供后续编辑；此时不能用普通写工具改真实文档，需 cad.save_block_edit 保存或 cad.cancel_block_edit 取消。不产生 undo。',
      parameters: {
        definitionId: { type: 'string', required: true, description: '要编辑的块定义 id（blk-N）' },
      },
      impact: 'reversible',
      execute: (args) => openBlockDefinition(session, args),
    }),
    define({
      name: 'cad.save_block_edit',
      title: '保存块定义编辑',
      description:
        '把块编辑模式下的局部几何写回定义（可选同时改名），回到真实文档；写回属于真实文档的一次 undo（标签「编辑块定义」）。当前不在块编辑模式时拒绝。',
      parameters: {
        name: { type: 'string', description: '可选：保存时同时重命名块定义（非空）' },
      },
      impact: 'reversible',
      execute: (args) => saveBlockEdit(session, args),
    }),
    define({
      name: 'cad.cancel_block_edit',
      title: '取消块定义编辑',
      description:
        '丢弃块编辑模式下的改动并回到真实文档；不产生 undo。当前不在块编辑模式时拒绝。',
      parameters: {},
      impact: 'reversible',
      execute: () => cancelBlockEdit(session),
    }),
    /* ── 阶段 3：网格（P203） ── */
    define({
      name: 'cad.mesh_measure',
      title: '测量网格',
      description:
        '测量一个文档网格：体积、面积、三角数、是否流形（内核测量，只读、不写文档）。objectId 必须是 kind=mesh 的文档对象（ms-*，见 cad.list_objects），不是 3D 实体会话的 bodyId。',
      parameters: {
        objectId: { type: 'string', required: true, description: '网格对象 id（ms-*）' },
      },
      impact: 'read',
      execute: (args) => meshMeasure(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_boolean',
      title: '网格布尔',
      description:
        '对两个文档网格做并集/差集/交集（a − b 指 idA − idB），结果写入文档为一个**新网格**对象，两个源对象保留；一条 undo。op 只接受 union / difference / intersection。',
      parameters: {
        idA: { type: 'string', required: true, description: '第一个网格对象 id（a）' },
        idB: { type: 'string', required: true, description: '第二个网格对象 id（b）' },
        op: {
          type: 'string',
          required: true,
          enum: ['union', 'difference', 'intersection'],
          description: '布尔运算：union 并集 / difference 差集（a − b） / intersection 交集',
        },
        quadRemesh: {
          type: 'boolean',
          description: '布尔后是否显式执行四边重网格升级为 schema v2 poly（缺省 false）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshBoolean(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_simplify',
      title: '网格减面',
      description:
        '按比例减面并**更新原网格对象**（id/图层/名称保留），一条 undo。ratio 是保留比例，必须在 0.05–0.95 之间（0.5 = 三角数减半）。',
      parameters: {
        objectId: { type: 'string', required: true, description: '网格对象 id（ms-*）' },
        ratio: {
          type: 'number',
          required: true,
          description: '保留比例 0.05–0.95（0.5 = 三角数减半）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshSimplify(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_repair',
      title: '修复网格',
      description:
        '修复网格（焊接重复顶点、去退化三角、统一朝向）并更新原对象；几何真的变了才写文档（一条 undo），没变就只回统计。',
      parameters: {
        objectId: { type: 'string', required: true, description: '网格对象 id（ms-*）' },
      },
      impact: 'reversible',
      execute: (args) => meshRepair(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_remesh',
      title: '网格重网格',
      description:
        '各向同性重网格并更新原对象（一条 undo）。targetEdgeLength 单位米（缺省/0 = 按当前平均边长自动），iterations 1–100（缺省由内核定），两个开关缺省由内核定。',
      parameters: {
        objectId: { type: 'string', required: true, description: '网格对象 id（ms-*）' },
        targetEdgeLength: {
          type: 'number',
          description: '目标边长（米，> 0；缺省/0 = 自动）',
        },
        iterations: { type: 'number', description: '迭代次数 1–100（整数）' },
        preserveBoundary: { type: 'boolean', description: '是否保持边界（缺省由内核定）' },
        projectToSurface: { type: 'boolean', description: '是否投影回原曲面（缺省由内核定）' },
      },
      impact: 'reversible',
      execute: (args) => meshRemesh(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_quadremesh',
      title: '网格四边重网格',
      description:
        '按目标边长做 quad-dominant 重网格并**更新原对象**（一条 undo），保留 3–6 边面与四边拓扑元数据。targetEdgeLength 是主参数（米，>0，必填）；targetQuadCount 只作对照提示，**不承诺**面数。返回四边/面数、覆盖率、边界边、耗时与 warnings；未部署 wasm 时返回 503 原文。',
      parameters: {
        objectId: meshObjectIdRef,
        targetEdgeLength: {
          type: 'number',
          required: true,
          description: '目标边长（米，> 0；必填）',
        },
        targetQuadCount: {
          type: 'number',
          description: '目标面数提示（≥1 的整数；只用于对照，不承诺）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshQuadremesh(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_export',
      title: '导出网格',
      description:
        '把一个文档网格导出为 OBJ/STL/PLY 并触发浏览器下载；只回 {filename, bytes}，不把文件字节放进上下文。只读文档，可重复执行。',
      parameters: {
        objectId: { type: 'string', required: true, description: '网格对象 id（ms-*）' },
        format: {
          type: 'string',
          required: true,
          enum: ['obj', 'stl', 'ply'],
          description: '交换格式：obj / stl / ply',
        },
      },
      impact: 'reversible',
      execute: (args) => meshExport(session, meshSession, download, args),
    }),
    define({
      name: 'cad.mesh_import',
      title: '导入网格',
      description:
        '把 OBJ/STL/PLY 文件（base64，解码后 ≤ 8 MB）导入为**新的文档网格**对象，一条 undo；源文件不在服务端留存。bytesBase64 用标准 base64，不要带 data: 前缀。',
      parameters: {
        format: {
          type: 'string',
          required: true,
          enum: ['obj', 'stl', 'ply'],
          description: '交换格式：obj / stl / ply',
        },
        bytesBase64: {
          type: 'string',
          required: true,
          description: '文件字节的标准 base64（解码后 ≤ 8 MB）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshImport(session, meshSession, args),
    }),
    /* ── 阶段 4（P281）：网格编辑 / 切割 / 分析 ── */
    define({
      name: 'cad.mesh_weld',
      title: '焊接网格顶点',
      description:
        '焊接网格里的重合/近重合顶点并**更新原对象**（id/图层/名称保留），一条 undo。tolerance 单位米（缺省由内核定），angleDeg 是顶点法向夹角阈值（度）。返回焊接顶点数与被移除的退化三角数。',
      parameters: {
        objectId: meshObjectIdRef,
        tolerance: { type: 'number', description: '焊接容差（米，≥0；缺省由内核定）' },
        angleDeg: { type: 'number', description: '按法向夹角才焊接的角度阈值（度，0–180）' },
      },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'weld', args),
    }),
    define({
      name: 'cad.mesh_unweld',
      title: '拆分网格顶点',
      description:
        '把共享顶点拆开（按法向夹角或按指定边），**更新原对象**，一条 undo。mode=angle 用 angleDeg 决定哪些顶点按硬边拆开；mode=edges 需要给 edges（内核顶点下标对 [[a,b],…]，用于已经选中边的场景）。',
      parameters: {
        objectId: meshObjectIdRef,
        mode: {
          type: 'string',
          enum: ['angle', 'edges'],
          description: '拆分模式：angle 按角度 / edges 按指定边（缺省 angle）',
        },
        angleDeg: { type: 'number', description: '拆分角度阈值（度，0–180）' },
        edges: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: 'mode=edges 时的内核顶点下标对 [[a,b], …]（非负整数）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'unweld', args),
    }),
    define({
      name: 'cad.mesh_cleanup',
      title: '清理网格',
      description:
        '清理网格的退化三角、重复三角、孤立顶点并统一朝向，**更新原对象**，一条 undo。返回移除/翻转的三角数与剩余边界边数。',
      parameters: { objectId: meshObjectIdRef },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'cleanup', args),
    }),
    define({
      name: 'cad.mesh_normals',
      title: '统一/翻转网格法向',
      description:
        '统一网格三角朝向（unify）或整体翻转（flip），**更新原对象**，一条 undo。mode 缺省 unify；翻转后体积符号会改变，可用 cad.mesh_measure 核对。',
      parameters: {
        objectId: meshObjectIdRef,
        mode: {
          type: 'string',
          enum: ['unify', 'flip'],
          description: '法向模式：unify 统一朝向（缺省） / flip 整体翻转',
        },
      },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'normals', args),
    }),
    define({
      name: 'cad.mesh_fill_holes',
      title: '补洞',
      description:
        '填补网格上的小洞（按边界环三角化），**更新原对象**，一条 undo。maxBoundaryEdges 是单个洞允许的最大边界边数（3–4096，缺省由内核定）；返回填充/跳过的洞数与新增三角数。',
      parameters: {
        objectId: meshObjectIdRef,
        maxBoundaryEdges: {
          type: 'number',
          description: `单个边界环上限（3–${MESH_FILL_MAX_EDGES} 的整数；缺省由内核定）`,
        },
      },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'fillHoles', args),
    }),
    define({
      name: 'cad.mesh_smooth',
      title: '平滑网格',
      description:
        '对网格做拉普拉斯/陶宾平滑，**更新原对象**，一条 undo。method 缺省 laplacian；iterations 1–100；factor 是步长（0–1，缺省由内核定）；两个 preserve 开关保护边界/特征，featureAngleDeg 是特征角阈值。',
      parameters: {
        objectId: meshObjectIdRef,
        method: {
          type: 'string',
          enum: MESH_SMOOTH_METHODS,
          description: '平滑方法：laplacian（缺省） / taubin',
        },
        iterations: { type: 'number', description: '迭代次数（1–100 的整数）' },
        factor: { type: 'number', description: '平滑步长（0–1；缺省由内核定）' },
        preserveBoundary: { type: 'boolean', description: '是否保持边界' },
        preserveFeatures: { type: 'boolean', description: '是否保持特征边' },
        featureAngleDeg: { type: 'number', description: '特征角阈值（度，0–180）' },
      },
      impact: 'reversible',
      execute: (args) => meshEditOperation(session, meshSession, 'smooth', args),
    }),
    define({
      name: 'cad.mesh_split',
      title: '按平面切割网格',
      description:
        '用平面把一个网格切成两半：原对象被**两个新网格**替换（正/负侧各一个），一条 undo。plane.origin 是平面上一点、plane.normal 决定正负侧（米）；cap=true 封口。平面没穿过网格时拒绝且零写入。',
      parameters: {
        objectId: meshObjectIdRef,
        plane: meshPlaneRef,
        cap: { type: 'boolean', description: '是否给切面封口（缺省由内核定）' },
        tolerance: { type: 'number', description: '切割容差（米，≥0）' },
      },
      impact: 'reversible',
      execute: (args) => meshSplit(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_trim',
      title: '修剪网格',
      description:
        '按平面或闭合边界修剪网格，**更新原对象**，一条 undo。mode=plane 需要 plane（origin/normal）与 keepSide；mode=boundary 需要 boundary（points/closed:true）与 keepInside。cap=true 给切面封口。',
      parameters: {
        objectId: meshObjectIdRef,
        mode: {
          type: 'string',
          enum: ['plane', 'boundary'],
          description: '修剪模式：plane（缺省）/ boundary',
        },
        plane: {
          type: 'object',
          properties: {
            origin: { ...vec3('平面上一点 [x, y, z]（米）'), required: true },
            normal: { ...vec3('平面法向 [x, y, z]（非零向量）'), required: true },
          },
          description: 'mode=plane 时的平面 {origin, normal}',
        },
        keepSide: {
          type: 'string',
          enum: ['positive', 'negative'],
          description: '保留法向正侧或负侧（plane 模式；缺省 positive）',
        },
        boundary: meshBoundaryRef,
        keepInside: { type: 'boolean', description: '边界模式保留内侧（缺省 true）' },
        cap: { type: 'boolean', description: '平面模式是否封口' },
        tolerance: { type: 'number', description: '修剪容差（米，≥0）' },
      },
      impact: 'reversible',
      execute: (args) => meshTrim(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_join',
      title: '合并网格',
      description:
        '把多个网格焊接成一份：**全部输入被一个新网格替换**，一条 undo。objectIds 至少 2 个且互不相同；tolerance 是焊接容差（米，缺省由内核定）。',
      parameters: {
        objectIds: {
          type: 'array',
          items: { type: 'string' },
          required: true,
          description: '要合并的网格 id 列表（≥2，互不相同）',
        },
        tolerance: { type: 'number', description: '焊接容差（米，≥0）' },
      },
      impact: 'reversible',
      execute: (args) => meshJoin(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_extract_edges',
      title: '提取网格边线',
      description:
        '把网格的边界边/特征边提取成**文档多段线**，一条 undo；网格本身不动。boundary/feature 至少一个为 true（缺省都取内核默认），angleDeg 是特征角阈值（度，0–180）。返回新建多段线 id 与边界/特征边计数。',
      parameters: {
        objectId: meshObjectIdRef,
        boundary: { type: 'boolean', description: '提取边界边（缺省由内核定）' },
        feature: { type: 'boolean', description: '提取特征边（缺省由内核定）' },
        angleDeg: { type: 'number', description: '特征角阈值（度，0–180）' },
      },
      impact: 'reversible',
      execute: (args) => meshExtractEdges(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_boundary',
      title: '读取网格边界',
      description:
        '只读：报告网格的边界边数/边界环数，并回前 12 条边下标与各环顶点数（超过 12 条标 truncated）。不写文档、不占 undo；要生成可编辑曲线请用 cad.mesh_extract_edges。',
      parameters: { objectId: meshObjectIdRef },
      impact: 'read',
      execute: (args) => meshBoundary(session, meshSession, args),
    }),
    define({
      name: 'cad.mesh_curvature',
      title: '网格曲率分析',
      description:
        '只读：用内核算离散高斯/平均曲率，回 min/max/mean 与边界/内部顶点数（单位 1/m² 或 1/m）。逐顶点 values 只留在会话里给视口着色，不进上下文。',
      parameters: {
        objectId: meshObjectIdRef,
        curvature: {
          type: 'string',
          enum: ['gaussian', 'mean'],
          description: '曲率种类：gaussian（缺省）/ mean',
        },
      },
      impact: 'read',
      execute: (args) =>
        meshAnalyze(
          session,
          meshSession,
          args,
          {
            kind: 'curvature',
            curvature: args.curvature ?? 'gaussian',
          },
          '曲率',
        ),
    }),
    define({
      name: 'cad.mesh_draft',
      title: '网格拔模角分析',
      description:
        '只读：按指定拉拔方向算每个面的拔模角，回 min/max/mean 与倒扣/竖直/水平/退化面数。direction 是六个轴向 token（缺省 z），toleranceDeg 0–90。逐面 values 不进上下文。',
      parameters: {
        objectId: meshObjectIdRef,
        direction: {
          type: 'string',
          enum: ['z', '-z', 'x', '-x', 'y', '-y'],
          description: '拉拔方向 token（缺省 z = +Z）',
        },
        toleranceDeg: { type: 'number', description: '拔模不足容差（度，0–90）' },
      },
      impact: 'read',
      execute: (args) => {
        const direction = requireEnumParam(
          args.direction ?? 'z',
          ['z', '-z', 'x', '-x', 'y', '-y'],
          'direction',
          '拉拔方向',
        )
        if (direction.error !== undefined) return fail(direction.error, direction.issues)
        const vectors = {
          z: [0, 0, 1],
          '-z': [0, 0, -1],
          x: [1, 0, 0],
          '-x': [-1, 0, 0],
          y: [0, 1, 0],
          '-y': [0, -1, 0],
        }
        const request = { kind: 'draft', direction: vectors[direction.value] }
        if (args.toleranceDeg !== undefined) request.toleranceDeg = args.toleranceDeg
        return meshAnalyze(session, meshSession, args, request, '拔模角')
      },
    }),
    define({
      name: 'cad.mesh_stats',
      title: '网格统计',
      description:
        '只读：回网格的顶点/三角/边数、边界/非流形边数、面积、体积（含符号）、包围盒、面积质心、质量属性（质心/惯性矩/水密）。includeInertia=false 跳过惯性矩。',
      parameters: {
        objectId: meshObjectIdRef,
        includeInertia: { type: 'boolean', description: '是否计算惯性矩（缺省 true）' },
      },
      impact: 'read',
      execute: (args) =>
        meshAnalyze(
          session,
          meshSession,
          args,
          { kind: 'statistics', includeInertia: args.includeInertia !== false },
          '统计',
        ),
    }),
    define({
      name: 'cad.mesh_analysis',
      title: '网格边分析',
      description:
        '只读：统计网格的边界边与非流形边数量（两者都回）。只回计数与段数，不回逐段顶点下标；要可编辑曲线用 cad.mesh_extract_edges。',
      parameters: {
        objectId: meshObjectIdRef,
      },
      impact: 'read',
      execute: (args) =>
        meshAnalyze(session, meshSession, args, { kind: 'edges' }, '边分析'),
    }),
    /* ── ADR-0069 M4：原生多边形网格读取与拓扑编辑 ── */
    define({
      name: 'cad.mesh_poly_info',
      title: '读取多边形面表摘要',
      description:
        '只读：返回文档网格的多边形面数、四边/n-gon/三角面统计、多边形真边数、折痕法向标志、triCacheHash 及多边形能力摘要（AI 可读面表摘要）。includeFaces=true 时附带前 64 个面的顶点序列。',
      parameters: {
        objectId: meshObjectIdRef,
        includeFaces: {
          type: 'boolean',
          description: '是否附带前 64 个多边形面的顶点下标列表（缺省 false）',
        },
      },
      impact: 'read',
      execute: (args) => meshPolyInfo(session, args),
    }),
    define({
      name: 'cad.mesh_extrude_face',
      title: '挤出多边形面',
      description:
        '对多边形网格的指定面列表沿平均法向（distance）或给定向量（vector）挤出并生成四边侧壁，保留选区内部共享边，一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        faceIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要挤出的多边形面下标列表（非负整数，至少 1 个）',
        },
        distance: {
          type: 'number',
          description: '沿选区平均法向的挤出距离（米，非零；与 vector 二选一）',
        },
        vector: vec3('直接指定挤出位移向量 [dx,dy,dz]（米；与 distance 二选一）'),
      },
      impact: 'reversible',
      execute: (args) => meshExtrudeFace(session, args),
    }),
    define({
      name: 'cad.mesh_merge_faces',
      title: '合并多边形面',
      description:
        '在同一多边形网格上将至少 2 个连通流形面合并为一个单一多边形面（自动拒绝非连通或产生内洞的合并），一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        faceIndices: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要合并的相连多边形面下标列表（非负整数，至少 2 个）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshMergeFaces(session, args),
    }),
    define({
      name: 'cad.mesh_explode',
      title: '炸开多边形网格',
      description:
        '将一个多边形网格按连通壳/未焊合折痕（byFaces=false，缺省）或逐个多边形面（byFaces=true）拆分为多个独立网格对象并替换原对象，一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        byFaces: {
          type: 'boolean',
          description: 'true 按逐个多边形面炸开；false（缺省）按连通壳/拆痕缝炸开',
        },
      },
      impact: 'reversible',
      execute: (args) => meshExplode(session, args),
    }),
    define({
      name: 'cad.mesh_split_face',
      title: '劈分多边形面',
      description:
        '沿给定两顶点（vertices: [u,v]）或平面（plane: {origin, normal}）劈分单个多边形面，并在必要时升边剖分相邻面以保证零 T-junction，一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        faceIndex: {
          type: 'number',
          required: true,
          description: '要劈分的多边形面下标（非负整数）',
        },
        vertices: {
          type: 'array',
          items: { type: 'number' },
          description: '面上的两顶点下标 [u, v]（与 plane 二选一）',
        },
        plane: {
          type: 'object',
          properties: {
            origin: {
              type: 'array',
              items: { type: 'number' },
              required: true,
              description: '平面原点 [x,y,z]（米）',
            },
            normal: {
              type: 'array',
              items: { type: 'number' },
              required: true,
              description: '平面法向 [nx,ny,nz]（非零）',
            },
          },
          description: '切割平面 {origin, normal}（与 vertices 二选一）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshSplitFace(session, args),
    }),
    define({
      name: 'cad.mesh_loop_cut',
      title: '环切多边形网格边',
      description:
        '从给定四边面邻接边 edge=[u,v] 出发沿对边追踪整条四边环并按 factor∈(0,1)（缺省 0.5）插入环切边，相邻非四边面自动退化收口，一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        edge: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '起始四边环边的两个顶点下标 [u, v]',
        },
        factor: {
          type: 'number',
          description: '插点比例 (0, 1)（缺省 0.5）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshLoopCut(session, args),
    }),
    define({
      name: 'cad.mesh_collapse_edge',
      title: '坍缩多边形边',
      description:
        '坍缩网格上指定顶点对 edge=[u,v]，先验 Link Condition 与重面保护防止非流形，一条 undo。',
      parameters: {
        objectId: meshObjectIdRef,
        edge: {
          type: 'array',
          items: { type: 'number' },
          required: true,
          description: '要坍缩的边顶点下标 [u, v]',
        },
        keepFactor: {
          type: 'number',
          description: '新顶点在 u→v 上的插值比例 [0, 1]（缺省 0.5）',
        },
      },
      impact: 'reversible',
      execute: (args) => meshCollapseEdge(session, args),
    }),
    /* ── 阶段 3：3dm 交换（P203） ── */
    define({
      name: 'cad.export_3dm',
      title: '导出 3dm',
      description:
        '把当前几何文档导出为 model.3dm 并触发浏览器下载；返回 {filename, bytes, warnings}。只读文档、不动历史，可重复执行。',
      parameters: {},
      impact: 'reversible',
      execute: () => export3dm(session, download),
    }),
    define({
      name: 'cad.import_3dm',
      title: '导入 3dm（替换文档）',
      description:
        '把 3dm 文件（base64，解码后 ≤ 8 MB）解析为几何文档并**整份替换当前文档**（旧文档与撤销历史都会丢失，不可撤销：调用前必须由用户确认）。返回对象数/图层数/单位/warnings，失败原因原文返回。',
      parameters: {
        bytesBase64: {
          type: 'string',
          required: true,
          description: '3dm 文件字节的标准 base64（解码后 ≤ 8 MB）',
        },
      },
      impact: 'irreversible',
      execute: (args) => import3dm(session, args),
    }),
    /* ── 阶段 6（P294）：DXF 曲线交换 ── */
    define({
      name: 'cad.export_dxf',
      title: '导出 DXF',
      description:
        '把当前文档的曲线导出为 model.dxf 并触发浏览器下载；返回 {filename, bytes, skipped, notes}。只读文档、可重复执行。DXF 只承载 line/polyline/circle/arc 等曲线：spline/ellipse/NURBS/修剪/偏移按折线近似，点/曲面/网格/注释/块逐条进 skipped（不静默丢）；无 draft wasm 时服务端 503、不伪造文件。',
      parameters: {},
      impact: 'read',
      execute: () => exportDxf(session, download),
    }),
    define({
      name: 'cad.import_dxf',
      title: '导入 DXF（追加曲线）',
      description:
        '把 .dxf 文件（base64，解码后 ≤ 8 MB）解析成曲线并**追加**到当前文档：LINE/LWPOLYLINE/POLYLINE/CIRCLE/ARC/SPLINE，一条 undo、保留 Z 并按 $INSUNITS 换算成米。返回 {count, ids, skipped, notes, history}；不支持的实体在 skipped 里给原因，解析失败零写入。不替换旧文档。',
      parameters: {
        bytesBase64: {
          type: 'string',
          required: true,
          description: 'DXF 文件字节的标准 base64（解码后 ≤ 8 MB）',
        },
      },
      impact: 'reversible',
      execute: (args) => importDxf(session, args),
    }),
    /* ── 阶段 4（P281）：SDF 客户端会话树 ── */
    define({
      name: 'cad.sdf_get_state',
      title: 'SDF 树状态',
      description:
        '只读：列出当前页面 SDF 会话里的对象（id/名称/单行摘要/节点数/用到的 op）、选中对象、分辨率、求解范围、当前预览与最近一次转网格记录。**SDF 树只在当前页面会话里，不进几何文档、没有 undo、刷新即丢**；要落到文档请用 cad.sdf_to_mesh。',
      parameters: {},
      impact: 'read',
      execute: () => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        return ok(sdfStateValue(state.state))
      },
    }),
    define({
      name: 'cad.sdf_create_primitive',
      title: '创建 SDF 基元',
      description:
        '在当前页面 SDF 树里新建一个基元对象（不进文档、无 undo），返回对象 id 与摘要。kind 决定必填参数：sphere 要 r；box 要 size=[x,y,z] 全尺寸；cylinder 要 r/h；cone 要 r1/r2/h（r1、r2 不能同时 0）；torus 要 R/r；plane 要 normal（offset 可选）。',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: SDF_PRIMITIVE_KINDS,
          description: '基元类型：sphere / box / cylinder / cone / torus / plane',
        },
        r: { type: 'number', description: '球/圆柱/圆环管半径（米，>0）' },
        size: vec3('盒的全尺寸 [x, y, z]（米，各 >0）'),
        h: { type: 'number', description: '圆柱/圆锥高（米，>0）' },
        r1: { type: 'number', description: '圆锥底半径（米，≥0）' },
        r2: { type: 'number', description: '圆锥顶半径（米，≥0）' },
        R: { type: 'number', description: '圆环大半径（米，>0）' },
        normal: vec3('平面法向 [x, y, z]（非零）'),
        offset: { type: 'number', description: '平面偏移（米，缺省 0）' },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const params = {}
        for (const key of ['r', 'h', 'r1', 'r2', 'R', 'offset']) {
          if (args[key] !== undefined) params[key] = args[key]
        }
        if (args.size !== undefined) {
          const size = readVec3(args.size, 'size', '盒的全尺寸')
          if (size.error !== undefined) return fail(size.error, size.issues)
          params.size = size.value
        }
        if (args.normal !== undefined) {
          const normal = readVec3(args.normal, 'normal', '平面法向')
          if (normal.error !== undefined) return fail(normal.error, normal.issues)
          params.normal = normal.value
        }
        const result = sdfSession.addPrimitive(args.kind, params)
        if (result?.ok !== true) return fail(result?.message ?? '创建 SDF 基元失败。')
        return ok(
          sdfObjectValue(result.object, {
            objectId: result.id,
            kind: args.kind,
            documentBacked: false,
          }),
        )
      },
    }),
    define({
      name: 'cad.sdf_combine',
      title: '组合 SDF 对象',
      description:
        '用两个已有 SDF 对象生成一个新的组合对象（**源对象保留**；不进文档、无 undo）。op=union/intersect/subtract 或 smoothUnion；smoothUnion 必须给过渡带宽 k（米，>0）。subtract 是 a − b（a 保留、b 挖掉）。',
      parameters: {
        op: {
          type: 'string',
          required: true,
          enum: SDF_COMBINE_OPS,
          description: '组合方式：union / smoothUnion / subtract / intersect',
        },
        idA: {
          type: 'string',
          required: true,
          description: '第一个 SDF 对象 id（见 cad.sdf_get_state）',
        },
        idB: {
          type: 'string',
          required: true,
          description: '第二个 SDF 对象 id（不能与 idA 相同）',
        },
        k: { type: 'number', description: '平滑并集过渡带宽（米，>0；仅 smoothUnion 需要）' },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const params = args.k === undefined ? {} : { k: args.k }
        const result = sdfSession.addCombine(args.op, args.idA, args.idB, params)
        if (result?.ok !== true) return fail(result?.message ?? '组合 SDF 对象失败。')
        return ok(
          sdfObjectValue(result.object, {
            objectId: result.id,
            op: args.op,
            sources: [args.idA, args.idB],
            documentBacked: false,
          }),
        )
      },
    }),
    define({
      name: 'cad.sdf_transform',
      title: '变换 SDF 对象',
      description:
        '对指定 SDF 对象包一层变换（**替换该对象的根节点**，不新建对象；不进文档、无 undo）。translate 要 by；rotate 要 eulerDeg（度，按 Rz·Ry·Rx）；scale 要 scale（均匀）或 by=[x,y,z]（各 >0）；offset 要 amount（米，正外扩/负内缩）。',
      parameters: {
        op: {
          type: 'string',
          required: true,
          enum: SDF_TRANSFORM_OPS,
          description: '变换类型：translate / rotate / scale / offset',
        },
        id: { type: 'string', required: true, description: '目标 SDF 对象 id' },
        by: vec3('平移量（米）或非均匀缩放系数 [x,y,z]（按 op 解释）'),
        eulerDeg: vec3('旋转欧拉角 [rx, ry, rz]（度）'),
        scale: { type: 'number', description: '均匀缩放系数（>0；与 by 二选一）' },
        amount: { type: 'number', description: '偏移量（米；正外扩/负内缩）' },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const params = {}
        if (args.op === 'translate') {
          const by = readVec3(args.by, 'by', '平移量')
          if (by.error !== undefined) return fail(by.error, by.issues)
          params.by = by.value
        } else if (args.op === 'rotate') {
          const euler = readVec3(args.eulerDeg, 'eulerDeg', '旋转角')
          if (euler.error !== undefined) return fail(euler.error, euler.issues)
          params.euler = euler.value.map((value) => (value * Math.PI) / 180)
        } else if (args.op === 'scale') {
          if (args.scale !== undefined) {
            if (!(args.scale > 0)) {
              return fail('均匀缩放系数必须是大于 0 的有限数字。', ['scale：应 > 0'])
            }
            params.by = args.scale
          } else {
            const by = readVec3(args.by, 'by', '非均匀缩放系数')
            if (by.error !== undefined) return fail(by.error, by.issues)
            if (!by.value.every((value) => value > 0)) {
              return fail('非均匀缩放的 X/Y/Z 系数都必须大于 0。', ['by：各分量应 > 0'])
            }
            params.by = by.value
          }
        } else if (args.op === 'offset') {
          if (typeof args.amount !== 'number' || !Number.isFinite(args.amount)) {
            return fail('offset 需要 amount（有限数字，米）。', ['amount：必填'])
          }
          params.amount = args.amount
        }
        const result = sdfSession.applyTransform(args.op, args.id, params)
        if (result?.ok !== true) return fail(result?.message ?? '变换 SDF 对象失败。')
        return ok(sdfObjectValue(result.object, { objectId: args.id, op: args.op }))
      },
    }),
    define({
      name: 'cad.sdf_set_resolution',
      title: '设置 SDF 分辨率',
      description: `设置转网格的目标最长轴 cell 数（${SDF_RESOLUTION_MIN}–${SDF_RESOLUTION_MAX} 的整数），会清掉旧预览（数值变了画面必须重算）。交互预览建议 64–96；转正式网格再调高。只改会话，不进文档。`,
      parameters: {
        resolution: {
          type: 'number',
          required: true,
          description: `目标最长轴 cell 数（${SDF_RESOLUTION_MIN}–${SDF_RESOLUTION_MAX}）`,
        },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const result = sdfSession.setResolution(args.resolution)
        if (result?.ok !== true) return fail(result?.message ?? '设置 SDF 分辨率失败。')
        return ok({ resolution: result.resolution, documentBacked: false })
      },
    }),
    define({
      name: 'cad.sdf_set_bounds',
      title: '设置 SDF 求解范围',
      description:
        '设置无界树（例如单独平面）的求解包围盒（米）；有限树仍用自动推导的内容包围盒。min 的三个分量必须小于 max。只改会话，不进文档。',
      parameters: {
        min: { ...vec3('包围盒最小角 [x, y, z]（米）'), required: true },
        max: { ...vec3('包围盒最大角 [x, y, z]（米）'), required: true },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const min = readVec3(args.min, 'min', '包围盒 min')
        if (min.error !== undefined) return fail(min.error, min.issues)
        const max = readVec3(args.max, 'max', '包围盒 max')
        if (max.error !== undefined) return fail(max.error, max.issues)
        const result = sdfSession.setBounds({ min: min.value, max: max.value })
        if (result?.ok !== true) return fail(result?.message ?? '设置 SDF 求解范围失败。')
        return ok({ bounds: { ...result.bounds }, documentBacked: false })
      },
    }),
    define({
      name: 'cad.sdf_select',
      title: '选择 SDF 对象',
      description:
        '把会话当前选中对象切换为指定 id（预览/转网格都作用于选中对象）。不写文档；id 不存在时返回可操作错误。',
      parameters: {
        id: { type: 'string', required: true, description: 'SDF 对象 id（sdf-N）' },
      },
      impact: 'reversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const result = sdfSession.select(args.id)
        if (result?.ok !== true) return fail(result?.message ?? `没有找到 SDF 对象 ${args.id}。`)
        return ok({ selectedId: result.selectedId, documentBacked: false })
      },
    }),
    define({
      name: 'cad.sdf_delete',
      title: '删除 SDF 对象',
      description:
        '从当前页面 SDF 会话里删除一个对象。**SDF 树没有 undo**，删除后只能重新创建；已转成文档网格的对象不受影响（那是文档对象，可用 cad.delete_objects 删）。',
      parameters: {
        id: { type: 'string', required: true, description: '要删除的 SDF 对象 id' },
      },
      impact: 'irreversible',
      execute: (args) => {
        const state = sdfStateOf(sdfSession)
        if (state.error !== undefined) return fail(state.error)
        const result = sdfSession.remove(args.id)
        if (result?.ok !== true) return fail(result?.message ?? `没有找到 SDF 对象 ${args.id}。`)
        return ok({ objectId: args.id, documentBacked: false })
      },
    }),
    define({
      name: 'cad.sdf_preview',
      title: '预览 SDF 网格',
      description:
        '对当前选中（或给定 id）的 SDF 对象做 Dual Contouring 预览，返回顶点/三角/分辨率/cells/耗时；**近似网格，不是 B-rep**。只读：结果只进会话预览与视口，不写文档、不占 undo。',
      parameters: {
        id: { type: 'string', description: '要预览的 SDF 对象 id；缺省用当前选中对象' },
      },
      impact: 'read',
      execute: (args) => sdfPreview(sdfSession, args),
    }),
    define({
      name: 'cad.sdf_to_mesh',
      title: 'SDF 转文档网格',
      description:
        '把当前选中（或给定 id）的 SDF 对象转成**文档网格对象**：先按需复用/生成预览，再一次性写入文档（一条 undo，可撤销）。SDF 树保留，可再转换；转出的是 Dual Contouring 近似网格，不是 B-rep 实体。',
      parameters: {
        id: { type: 'string', description: '要转换的 SDF 对象 id；缺省用当前选中对象' },
      },
      impact: 'reversible',
      execute: (args) => sdfToMesh(sdfSession, args),
    }),
  ]
}
