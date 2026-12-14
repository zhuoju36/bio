/**
 * 网格内核会话（P176/M5b）：**文档网格 → 内核 meshId → 布尔/减面/修复/测量/导出**。
 *
 * ```
 * 文档（/api/geo/state）
 *   └─ 每个需内核操作的网格对象 ── POST /api/mesh                （建内核网格）
 *                                  POST /api/mesh/read           （取几何）
 *                                  POST /api/mesh/boolean        （a/b 两个 meshId；M3 带水密 stats）
 *                                  POST /api/mesh/split          （M3 按平面切成两份）
 *                                  POST /api/mesh/trim           （M3 平面/边界修剪）
 *                                  POST /api/mesh/join           （M3 多网格合并）
 *                                  POST /api/mesh/extract-edges  （M3 边界/特征线，只读）
 *                                  POST /api/mesh/simplify       （减面）
 *                                  POST /api/mesh/remesh         （重网格）
 *                                  POST /api/mesh/repair         （修复）
 *                                  POST /api/mesh/measure        （测量）
 *                                  POST /api/mesh/export         （导出）
 *                                  POST /api/mesh/dispose        （删除对象/定义变化/卸载）
 * ```
 *
 * 为什么单独成会话（而不是塞进视口或命令）：
 *  - 请求序列、缓存与错误映射要能在 Node 里用 mock fetch 单测，不加载 three/DOM；
 *  - 视口只画文档里的 base64 几何（**不依赖内核**），内核只在用户真的做布尔/
 *    减面/修复/测量/导出时才建，省 wasm 内存与首次装载时间；
 *  - 内核是**可选能力**：503/400/422 的 message 原样进状态，绝不伪造结果。
 *
 * 缓存键是 `meshDefinitionSignature`（几何 base64 的哈希）：改颜色/改名/换图层
 * 不重建；改几何才 dispose 旧内核网格。会话的公开方法都按到达顺序串行执行，
 * 连续操作/文档对账不会并发建同一个网格。
 *
 * 本文件不 import three、不碰 DOM。
 */

import {
  computeTriCacheHashHex,
  decodeMeshGeometry,
  encodeMeshGeometry,
  findObject,
  isArchDocument,
  meshDefinitionSignature,
} from './geo-model.js'
import { decodeMeshPolyTopology } from './geo-mesh-poly.js'
import { curveCreateSpec } from './geo-curve-primitive.js'

/** 网格内核端点（与 `examples/bio-demo-web` 的 M5a/M5b 路由一致）。 */
export const GEO_MESH_ENDPOINTS = Object.freeze({
  create: '/api/mesh',
  boolean: '/api/mesh/boolean',
  split: '/api/mesh/split',
  trim: '/api/mesh/trim',
  join: '/api/mesh/join',
  extractEdges: '/api/mesh/extract-edges',
  simplify: '/api/mesh/simplify',
  smooth: '/api/mesh/smooth',
  remesh: '/api/mesh/remesh',
  quadremesh: '/api/mesh/quadremesh',
  repair: '/api/mesh/repair',
  weld: '/api/mesh/weld',
  unweld: '/api/mesh/unweld',
  cleanup: '/api/mesh/cleanup',
  normals: '/api/mesh/normals',
  fillHoles: '/api/mesh/fill-holes',
  boundary: '/api/mesh/boundary',
  analyze: '/api/mesh/analyze',
  measure: '/api/mesh/measure',
  export: '/api/mesh/export',
  import: '/api/mesh/import',
  read: '/api/mesh/read',
  dispose: '/api/mesh/dispose',
})

const BOOLEAN_OPS = Object.freeze(['union', 'difference', 'intersection'])
const EXPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply'])
const IMPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply'])

/**
 * 网格编辑族（M1/P246 + M2/P248，与 `/api/mesh/*` 路由一一对应）。
 *
 * `boundary` 只读、不产生新网格；其余都产生新 meshId，客户端读完结果后
 * `POST /api/geo/update` 替换原对象——一条 undo，失败零写入。
 *
 * M2 的 `simplify` / `smooth` / `remesh` 走同一条"预览 → 应用"通道：
 * 命令层不带参数先在内核算一遍（不写文档），确认后一次 update。
 */
export const MESH_EDIT_OPS = Object.freeze([
  'weld',
  'unweld',
  'cleanup',
  'normals',
  'fillHoles',
  'simplify',
  'smooth',
  'remesh',
  'quadremesh',
  'boundary',
])

/** 编辑操作 → 中文名（通知/提示共用）。 */
export const MESH_EDIT_LABELS = Object.freeze({
  weld: '焊接',
  unweld: '拆分',
  cleanup: '清理',
  normals: '法向',
  fillHoles: '补洞',
  simplify: '减面',
  smooth: '平滑',
  remesh: '重建',
  quadremesh: '四边重网格',
  boundary: '边界',
  // M3/P250：切割 / 修剪 / 合并是「产新网格或替换原对象」的组合操作，
  // 共享 M1/M2 的预览 → 应用通道，但几何结果可能不止一个。
  boolean: '布尔',
  split: '切割',
  trim: '修剪',
  join: '合并',
  extractEdges: '边线',
  // P297：分步修复（Weld / RemoveDegenerate / UnifyNormals 组合）。
  repair: '修复',
})

/**
 * M5/P253 只读分析种类（与 `/api/mesh/analyze` 的 `kind` 一致）。
 *
 * 分析**不产生新网格**：结果只进会话缓存（面板）与视口覆盖层，不写文档、不占
 * undo。`statistics` 是纯数字；`curvature`/`draft` 还带逐顶点/逐面值。
 */
export const MESH_ANALYSIS_KINDS = Object.freeze([
  'curvature',
  'draft',
  'statistics',
  'edges',
])

/** 分析种类 → 中文名（通知/面板共用）。 */
export const MESH_ANALYSIS_LABELS = Object.freeze({
  curvature: '曲率',
  draft: '拔模角',
  statistics: '统计',
  edges: '边界/非流形边',
})

/** 曲率种类 → 中文名。 */
export const MESH_CURVATURE_LABELS = Object.freeze({
  gaussian: '高斯',
  mean: '平均',
})

/** 编辑操作 → 内核端点。 */
const EDIT_ENDPOINTS = Object.freeze({
  weld: GEO_MESH_ENDPOINTS.weld,
  unweld: GEO_MESH_ENDPOINTS.unweld,
  cleanup: GEO_MESH_ENDPOINTS.cleanup,
  normals: GEO_MESH_ENDPOINTS.normals,
  fillHoles: GEO_MESH_ENDPOINTS.fillHoles,
  simplify: GEO_MESH_ENDPOINTS.simplify,
  smooth: GEO_MESH_ENDPOINTS.smooth,
  remesh: GEO_MESH_ENDPOINTS.remesh,
  quadremesh: GEO_MESH_ENDPOINTS.quadremesh,
})

/** 平滑方法白名单（与 `bio-mesh` 的 `MESH_SMOOTH_METHODS` 同值；浏览器不 import TS）。 */
export const MESH_SMOOTH_METHODS = Object.freeze(['laplacian', 'taubin'])

/**
 * 补洞边界环上限的硬上界：与 `bio-mesh` 的 `MAX_FILL_EDGES` 同值。
 *
 * 客户端不 import TS 源码（浏览器直接加载 client/*.js），所以这里复制常量；
 * HTTP 边界与内核纯函数都会再判一次，三处不一致时会以更严格的一侧为准。
 */
export const MESH_FILL_MAX_EDGES = 4096

/** 编辑统计字段（缺失/非有限数按 0 处理，布尔单独收）。 */
const EDIT_STAT_KEYS = Object.freeze([
  // M1 编辑计数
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
  // M2 减面 / 平滑 / 重建统计（与服务端 stats 同名透传）
  'beforeTriangles',
  'afterTriangles',
  'targetTriangles',
  'targetTriangleCount',
  'resultError',
  'targetEdgeLength',
  'iterations',
  'movedVertices',
  'pinnedBoundaryVertices',
  'pinnedFeatureVertices',
  'maxDisplacement',
  'volumeBefore',
  'volumeAfter',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function fail(message, code = 'mesh-request-failed', extra = {}) {
  return { ok: false, code, message, ...extra }
}

/** 文件名 → 交换格式；不认识的扩展名返回 undefined（零请求）。 */
export function meshFormatFromFilename(name) {
  if (typeof name !== 'string') return undefined
  const match = /\.([a-z0-9]+)$/i.exec(name.trim())
  if (match === null) return undefined
  const extension = (match[1] ?? '').toLowerCase()
  return IMPORT_FORMATS.includes(extension) ? extension : undefined
}

/**
 * 非 2xx / `{ok:false}` → 带原文的失败。
 *
 * 内核错误（503 `mesh-unavailable`、400 `mesh-invalid-parameter`、422
 * `mesh-not-manifold` / `mesh-operation-failed`）的 message 是用户能看懂的原因，
 * **原样保留**；只有服务端没给 message 时才按状态码补一句可操作的兜底。
 */
function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `mesh-http-${status}`
        : 'mesh-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? `网格内核暂时不可用（HTTP ${status}）。`
        : status > 0
          ? `网格内核请求失败（HTTP ${status}）。`
          : '网格内核请求失败。'
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/** `MeshInfo` 的形态校验：meshId 是后续所有操作的入口，缺了就当坏响应。 */
function normalizeMeshInfo(value) {
  if (!isRecord(value)) return null
  if (typeof value.meshId !== 'string' || value.meshId === '') return null
  const info = { meshId: value.meshId }
  if (Number.isFinite(value.vertexCount)) info.vertexCount = value.vertexCount
  if (Number.isFinite(value.triangleCount)) info.triangleCount = value.triangleCount
  if (Number.isFinite(value.volume)) info.volume = value.volume
  if (Number.isFinite(value.area)) info.area = value.area
  if (typeof value.manifold === 'boolean') info.manifold = value.manifold
  if (isRecord(value.bounds) && Array.isArray(value.bounds.min) && Array.isArray(value.bounds.max)) {
    info.bounds = { min: [...value.bounds.min], max: [...value.bounds.max] }
  }
  return info
}

/** `MeshMeasure` 的形态校验；坏字段丢弃而不是抛异常。 */
function normalizeMeasure(value) {
  if (!isRecord(value)) return null
  const measure = {}
  if (Number.isFinite(value.volume)) measure.volume = value.volume
  if (Number.isFinite(value.area)) measure.area = value.area
  if (Number.isFinite(value.triangleCount)) measure.triangleCount = value.triangleCount
  if (typeof value.manifold === 'boolean') measure.manifold = value.manifold
  if (isRecord(value.bounds) && Array.isArray(value.bounds.min) && Array.isArray(value.bounds.max)) {
    measure.bounds = { min: [...value.bounds.min], max: [...value.bounds.max] }
  }
  if (!Number.isFinite(measure.volume) && !Number.isFinite(measure.area)) return null
  return measure
}

/** `MeshInfo` 的几何部分当测量结果用（建/布尔/减面后立刻有数字）。 */
function measureFromInfo(info) {
  if (info === null) return null
  const measure = {}
  if (Number.isFinite(info.volume)) measure.volume = info.volume
  if (Number.isFinite(info.area)) measure.area = info.area
  if (Number.isFinite(info.triangleCount)) measure.triangleCount = info.triangleCount
  if (typeof info.manifold === 'boolean') measure.manifold = info.manifold
  if (info.bounds !== undefined) measure.bounds = info.bounds
  return Number.isFinite(measure.volume) || Number.isFinite(measure.area) ? measure : null
}

/**
 * 编辑统计：坏字段丢弃，`manifold` 只认布尔，`warnings` 只保留非空字符串。
 *
 * M1 与 M2 的统计形状不同（同名透传），客户端按 op 解释；这里是唯一的收口点，
 * 不认识的字段不会漏进 pending 快照。
 */
function normalizeEditStats(value) {
  if (!isRecord(value)) return null
  const stats = {}
  for (const key of EDIT_STAT_KEYS) {
    if (Number.isFinite(value[key])) stats[key] = value[key]
  }
  if (typeof value.manifold === 'boolean') stats.manifold = value.manifold
  // 重建统计的 `targetTriangleCount` 按边长模式为 `null`（不是缺失）：显式保留，
  // 让"按边长还是按面数"在 pending 快照里可判定。
  if (value.targetTriangleCount === null) stats.targetTriangleCount = null
  if (typeof value.method === 'string' && MESH_SMOOTH_METHODS.includes(value.method)) {
    stats.method = value.method
  }
  if (Array.isArray(value.warnings)) {
    const warnings = value.warnings.filter(
      (entry) => typeof entry === 'string' && entry.trim() !== '',
    )
    if (warnings.length > 0) stats.warnings = warnings
  }
  return stats
}

/** 四边拓扑响应（P288）：只收服务端回的两份 base64；缺一即坏响应。 */
function normalizeMeshQuad(value) {
  if (!isRecord(value)) return null
  if (
    typeof value.faceOffsetsBase64 !== 'string' ||
    value.faceOffsetsBase64 === '' ||
    typeof value.faceVerticesBase64 !== 'string' ||
    value.faceVerticesBase64 === ''
  ) {
    return null
  }
  const quad = {
    faceOffsetsBase64: value.faceOffsetsBase64,
    faceVerticesBase64: value.faceVerticesBase64,
  }
  if (Number.isFinite(value.faceCount)) quad.faceCount = value.faceCount
  if (Number.isFinite(value.quadCount)) quad.quadCount = value.quadCount
  return quad
}

/** 质量报告里需要展示的数字字段（服务端报告是 JSON；未知字段丢弃）。 */
const QUAD_QUALITY_NUMBER_KEYS = Object.freeze([
  'elapsedMs',
  'targetEdgeLength',
  'targetQuadCount',
  'vertexCount',
  'faceCount',
  'quadCount',
  'triangleCount',
  'nGonCount',
  'quadRatio',
  'interiorVertexCount',
  'irregularInteriorVertices',
  'irregularInteriorRatio',
  'boundaryEdges',
  'boundaryEdgeLength',
  'inputBoundaryEdgeLength',
  'nonManifoldEdges',
  'meanEdgeLength',
  'edgeLengthDeviation',
  'targetDeviation',
  'area',
  'inputArea',
  'areaError',
  'volume',
  'inputVolume',
  'volumeError',
  'faceLoss',
])

/** 四边重网格质量报告：标量 + `checks`（展示用；坏条目丢弃，不抛）。 */
function normalizeQuadQuality(value) {
  if (!isRecord(value)) return null
  const quality = {}
  for (const key of QUAD_QUALITY_NUMBER_KEYS) {
    if (Number.isFinite(value[key])) quality[key] = value[key]
  }
  if (typeof value.backend === 'string') quality.backend = value.backend
  if (typeof value.inputWatertight === 'boolean') quality.inputWatertight = value.inputWatertight
  if (typeof value.manifold === 'boolean') quality.manifold = value.manifold
  if (typeof value.watertight === 'boolean') quality.watertight = value.watertight
  if (Array.isArray(value.checks)) {
    quality.checks = value.checks
      .filter(
        (check) =>
          isRecord(check) &&
          typeof check.id === 'string' &&
          typeof check.label === 'string' &&
          typeof check.pass === 'boolean' &&
          Number.isFinite(check.actual) &&
          Number.isFinite(check.limit),
      )
      .map((check) => ({
        id: check.id,
        label: check.label,
        pass: check.pass,
        actual: check.actual,
        limit: check.limit,
        unit: check.unit === 'count' ? 'count' : 'ratio',
      }))
  }
  return Object.keys(quality).length > 0 ? quality : null
}

/**
 * 边界提取响应：`{boundaryEdges, edges:[[a,b]], loops:[[...]]}`。
 *
 * 只保留形状合法的条目（边是 2 个非负整数、环是非负整数数组），坏条目丢弃；
 * 整份响应不是对象时返回 null。计数优先用服务端 `boundaryEdges`，缺失时用
 * 合法边数兜底——面板/高亮都以这份数据为准。
 */
function normalizeBoundary(value) {
  if (!isRecord(value)) return null
  const edges = []
  if (Array.isArray(value.edges)) {
    for (const entry of value.edges) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !Number.isInteger(entry[0]) ||
        !Number.isInteger(entry[1]) ||
        entry[0] < 0 ||
        entry[1] < 0
      ) {
        continue
      }
      edges.push([entry[0], entry[1]])
    }
  }
  const loops = []
  if (Array.isArray(value.loops)) {
    for (const entry of value.loops) {
      if (!Array.isArray(entry) || entry.length < 3) continue
      if (!entry.every((vertex) => Number.isInteger(vertex) && vertex >= 0)) continue
      loops.push([...entry])
    }
  }
  const boundaryEdges = Number.isFinite(value.boundaryEdges)
    ? value.boundaryEdges
    : edges.length
  return { boundaryEdges, edges, loops }
}

/* ─────────────────────── M3/P250：切割 / 修剪 / 合并 / 边线 ─────────────────────── */

/** 水密检查快照：字段缺失按 false/0 收，避免 pending 快照里出现 undefined。 */
function normalizeWatertight(value) {
  if (!isRecord(value)) return null
  return {
    manifold: value.manifold === true,
    boundaryEdges: Number.isFinite(value.boundaryEdges) ? value.boundaryEdges : 0,
    nonManifoldEdges: Number.isFinite(value.nonManifoldEdges)
      ? value.nonManifoldEdges
      : 0,
    watertight: value.watertight === true,
  }
}

/**
 * M3 组合操作统计：数字字段按白名单收，`watertight`/`positive`/`negative`
 * 是嵌套对象，单独规范化；不认识的字段不放进 pending 快照。
 */
function normalizeCombineStats(value) {
  if (!isRecord(value)) return null
  const stats = {}
  for (const key of [
    'beforeTriangles',
    'afterTriangles',
    'inputTriangles',
    'positiveTriangles',
    'negativeTriangles',
    'cutEdges',
    'cutVertices',
    'cappedLoops',
    'removedTriangles',
    'inputMeshes',
    'inputVertices',
    'outputVertices',
    'outputTriangles',
    'weldedVertices',
  ]) {
    if (Number.isFinite(value[key])) stats[key] = value[key]
  }
  // 布尔统计的 beforeTriangles 是 [a, b] 数组，不是标量；单独收，面板/dock
  // 才能显示 "12 + 12 → 28" 而不是 "?"。
  if (
    Array.isArray(value.beforeTriangles) &&
    value.beforeTriangles.length === 2 &&
    value.beforeTriangles.every((entry) => Number.isFinite(entry))
  ) {
    stats.beforeTriangles = [value.beforeTriangles[0], value.beforeTriangles[1]]
  }
  if (typeof value.op === 'string') stats.op = value.op
  if (typeof value.mode === 'string') stats.mode = value.mode
  if (typeof value.keepSide === 'string') stats.keepSide = value.keepSide
  const watertight = normalizeWatertight(value.watertight)
  if (watertight !== null) stats.watertight = watertight
  const positive = normalizeWatertight(value.positive)
  if (positive !== null) stats.positive = positive
  const negative = normalizeWatertight(value.negative)
  if (negative !== null) stats.negative = negative
  return stats
}

/** 边线提取响应：坏点/坏线段丢弃，不把一条坏数据拖垮整次提取。 */
function normalizeEdgeExtraction(value) {
  if (!isRecord(value)) return null
  const lines = []
  if (Array.isArray(value.lines)) {
    for (const entry of value.lines) {
      if (!isRecord(entry)) continue
      if (entry.kind !== 'boundary' && entry.kind !== 'feature') continue
      if (!Array.isArray(entry.points) || entry.points.length < 2) continue
      const points = []
      for (const point of entry.points) {
        if (!Array.isArray(point) || point.length !== 3) break
        if (!point.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))) {
          break
        }
        points.push([point[0], point[1], point[2]])
      }
      if (points.length < 2) continue
      lines.push({ kind: entry.kind, closed: entry.closed === true, points })
    }
  }
  return {
    boundaryEdges: Number.isFinite(value.boundaryEdges) ? value.boundaryEdges : 0,
    featureEdges: Number.isFinite(value.featureEdges) ? value.featureEdges : 0,
    lines,
  }
}

/** 三个有限数字组成的坐标/向量。 */
function normalizeVec3(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null
  return [value[0], value[1], value[2]]
}

/** 切割/修剪平面：origin + 非零 normal（零法线无法定义保留侧）。 */
function normalizeMeshPlane(value) {
  if (!isRecord(value)) {
    return fail('需要平面 {origin, normal}。', 'mesh-invalid-parameter', { field: 'plane' })
  }
  const origin = normalizeVec3(value.origin)
  if (origin === null) {
    return fail('平面 origin 必须是三个有限数字。', 'mesh-invalid-parameter', {
      field: 'plane.origin',
    })
  }
  const normal = normalizeVec3(value.normal)
  if (normal === null) {
    return fail('平面 normal 必须是三个有限数字。', 'mesh-invalid-parameter', {
      field: 'plane.normal',
    })
  }
  if (Math.hypot(normal[0], normal[1], normal[2]) <= 0) {
    return fail('平面 normal 必须是非零向量。', 'mesh-invalid-parameter', {
      field: 'plane.normal',
    })
  }
  return { ok: true, value: { origin, normal } }
}

/** 切割参数：`{plane, cap?, tolerance?}`。 */
function normalizeSplitRequest(options) {
  const source = options === undefined || options === null ? {} : options
  if (!isRecord(source)) {
    return fail('切割参数必须是对象。', 'mesh-invalid-parameter')
  }
  const plane = normalizeMeshPlane(source.plane)
  if (plane.ok !== true) return plane
  const payload = { plane: plane.value }
  const cap = source.cap
  if (cap !== undefined && cap !== null) {
    if (typeof cap !== 'boolean') {
      return fail('cap 必须是布尔值。', 'mesh-invalid-parameter', { field: 'cap' })
    }
    payload.cap = cap
  }
  const tolerance = source.tolerance
  if (tolerance !== undefined && tolerance !== null) {
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
      return fail('tolerance 必须是非负有限数（米）。', 'mesh-invalid-parameter', {
        field: 'tolerance',
      })
    }
    payload.tolerance = tolerance
  }
  return { ok: true, payload }
}

/** 修剪参数：平面模式或闭合边界模式；两种模式的字段互斥。 */
function normalizeTrimRequest(options) {
  const source = options === undefined || options === null ? {} : options
  if (!isRecord(source)) {
    return fail('修剪参数必须是对象。', 'mesh-invalid-parameter')
  }
  const mode = source.mode === undefined ? 'plane' : source.mode
  if (mode !== 'plane' && mode !== 'boundary') {
    return fail(
      `修剪模式必须是 plane / boundary（当前 ${String(mode)}）。`,
      'mesh-invalid-parameter',
      { field: 'mode' },
    )
  }
  if (mode === 'plane') {
    const plane = normalizeMeshPlane(source.plane)
    if (plane.ok !== true) return plane
    const payload = { mode: 'plane', plane: plane.value }
    const keepSide = source.keepSide
    if (keepSide !== undefined && keepSide !== null) {
      if (keepSide !== 'positive' && keepSide !== 'negative') {
        return fail(
          'keepSide 必须是 positive / negative。',
          'mesh-invalid-parameter',
          { field: 'keepSide' },
        )
      }
      payload.keepSide = keepSide
    }
    const cap = source.cap
    if (cap !== undefined && cap !== null) {
      if (typeof cap !== 'boolean') {
        return fail('cap 必须是布尔值。', 'mesh-invalid-parameter', { field: 'cap' })
      }
      payload.cap = cap
    }
    const tolerance = source.tolerance
    if (tolerance !== undefined && tolerance !== null) {
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
        return fail('tolerance 必须是非负有限数（米）。', 'mesh-invalid-parameter', {
          field: 'tolerance',
        })
      }
      payload.tolerance = tolerance
    }
    return { ok: true, payload }
  }
  const raw = source.boundary
  if (!isRecord(raw) || !Array.isArray(raw.points) || raw.points.length < 3) {
    return fail('按边界修剪需要 boundary:{points:[≥3], closed:true}。', 'mesh-invalid-parameter', {
      field: 'boundary.points',
    })
  }
  if (raw.closed !== true) {
    return fail('按边界修剪需要闭合折线（closed:true）。', 'mesh-invalid-parameter', {
      field: 'boundary.closed',
    })
  }
  const points = []
  for (let index = 0; index < raw.points.length; index += 1) {
    const point = normalizeVec3(raw.points[index])
    if (point === null) {
      return fail(
        `boundary.points[${index}] 必须是三个有限数字。`,
        'mesh-invalid-parameter',
        { field: `boundary.points[${index}]` },
      )
    }
    points.push(point)
  }
  const keepInside = source.keepInside
  const payload = { mode: 'boundary', boundary: { points, closed: true } }
  if (keepInside !== undefined && keepInside !== null) {
    if (typeof keepInside !== 'boolean') {
      return fail('keepInside 必须是布尔值。', 'mesh-invalid-parameter', {
        field: 'keepInside',
      })
    }
    payload.keepInside = keepInside
  }
  return { ok: true, payload }
}

/** 合并目标：至少 2 个互不相同的网格对象 id。 */
function normalizeJoinIds(objectIds) {
  if (!Array.isArray(objectIds) || objectIds.length < 2) {
    return fail(
      `网格合并至少需要 2 个网格（当前 ${Array.isArray(objectIds) ? objectIds.length : 0} 个）。`,
      'mesh-invalid-parameter',
      { field: 'objectIds' },
    )
  }
  const ids = []
  const seen = new Set()
  for (let index = 0; index < objectIds.length; index += 1) {
    const id = objectIds[index]
    if (typeof id !== 'string' || id === '') {
      return fail('合并目标必须是非空对象 id。', 'mesh-invalid-parameter', {
        field: `objectIds[${index}]`,
      })
    }
    if (seen.has(id)) {
      return fail(`合并目标重复：${id}。`, 'mesh-invalid-parameter', { field: 'objectIds' })
    }
    seen.add(id)
    ids.push(id)
  }
  return { ok: true, ids }
}

/**
 * 编辑请求参数校验：与 `/api/mesh/*` 同一口径，非法参数在**零请求**时拒绝。
 *
 * 返回 `{ok:true, payload}` 或 `{ok:false, code, message, field?}`。边下标是否
 * 越界由内核判（客户端不知道内核网格的顶点数，用文档字段猜会漂移）。
 */
function normalizeEditRequest(op, options) {
  const source = options === undefined || options === null ? {} : options
  if (!isRecord(source)) {
    return fail('网格编辑参数必须是对象。', 'mesh-invalid-parameter')
  }
  const payload = {}
  if (op === 'weld') {
    const tolerance = source.tolerance
    if (tolerance !== undefined) {
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
        return fail(
          `焊接容差必须是非负有限数（当前 ${String(tolerance)}）。`,
          'mesh-invalid-parameter',
          { field: 'tolerance' },
        )
      }
      payload.tolerance = tolerance
    }
    const angleDeg = source.angleDeg
    if (angleDeg !== undefined) {
      if (
        typeof angleDeg !== 'number' ||
        !Number.isFinite(angleDeg) ||
        angleDeg <= 0 ||
        angleDeg > 180
      ) {
        return fail(
          `焊接角度必须在 (0, 180] 度内（当前 ${String(angleDeg)}）。`,
          'mesh-invalid-parameter',
          { field: 'angleDeg' },
        )
      }
      payload.angleDeg = angleDeg
    }
    return { ok: true, payload }
  }
  if (op === 'unweld') {
    const mode = source.mode === undefined ? 'angle' : source.mode
    if (mode !== 'angle' && mode !== 'edges') {
      return fail(
        `拆分模式必须是 angle / edges（当前 ${String(mode)}）。`,
        'mesh-invalid-parameter',
        { field: 'mode' },
      )
    }
    payload.mode = mode
    const angleDeg = source.angleDeg
    if (angleDeg !== undefined) {
      if (
        typeof angleDeg !== 'number' ||
        !Number.isFinite(angleDeg) ||
        angleDeg <= 0 ||
        angleDeg > 180
      ) {
        return fail(
          `拆分角度必须在 (0, 180] 度内（当前 ${String(angleDeg)}）。`,
          'mesh-invalid-parameter',
          { field: 'angleDeg' },
        )
      }
      payload.angleDeg = angleDeg
    }
    if (mode === 'edges') {
      const edges = source.edges
      if (!Array.isArray(edges) || edges.length === 0) {
        return fail('按选中边拆分需要至少一条边。', 'mesh-invalid-parameter', {
          field: 'edges',
        })
      }
      const parsed = []
      for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index]
        if (
          !Array.isArray(edge) ||
          edge.length !== 2 ||
          !Number.isInteger(edge[0]) ||
          !Number.isInteger(edge[1]) ||
          edge[0] < 0 ||
          edge[1] < 0
        ) {
          return fail(
            `edges[${index}] 必须是两个非负整数顶点下标。`,
            'mesh-invalid-parameter',
            { field: `edges[${index}]` },
          )
        }
        parsed.push([edge[0], edge[1]])
      }
      payload.edges = parsed
    }
    return { ok: true, payload }
  }
  if (op === 'cleanup') return { ok: true, payload }
  if (op === 'normals') {
    const mode = source.mode
    if (mode !== 'unify' && mode !== 'flip') {
      return fail(
        `法向模式必须是 unify / flip（当前 ${String(mode)}）。`,
        'mesh-invalid-parameter',
        { field: 'mode' },
      )
    }
    payload.mode = mode
    return { ok: true, payload }
  }
  if (op === 'fillHoles') {
    const max = source.maxBoundaryEdges
    if (max !== undefined) {
      if (!Number.isInteger(max) || max < 3 || max > MESH_FILL_MAX_EDGES) {
        return fail(
          `边界环上限必须是 3..${MESH_FILL_MAX_EDGES} 的整数（当前 ${String(max)}）。`,
          'mesh-invalid-parameter',
          { field: 'maxBoundaryEdges' },
        )
      }
      payload.maxBoundaryEdges = max
    }
    return { ok: true, payload }
  }
  if (op === 'simplify') {
    const ratio = source.targetRatio
    const count = source.targetTriangleCount
    const hasRatio = ratio !== undefined && ratio !== null
    const hasCount = count !== undefined && count !== null
    if (hasRatio) {
      if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
        return fail(
          `减面比例必须在 (0,1] 内（当前 ${String(ratio)}）。`,
          'mesh-invalid-parameter',
          { field: 'targetRatio' },
        )
      }
      payload.targetRatio = ratio
    }
    if (hasCount) {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
        return fail(
          `目标面数必须是正整数（当前 ${String(count)}）。`,
          'mesh-invalid-parameter',
          { field: 'targetTriangleCount' },
        )
      }
      payload.targetTriangleCount = count
    }
    if (hasRatio && hasCount) {
      return fail(
        '减面比例与目标面数只能给一个（按百分比或按面数）。',
        'mesh-invalid-parameter',
        { field: 'targetTriangleCount' },
      )
    }
    const targetError = source.targetError
    if (targetError !== undefined && targetError !== null) {
      if (
        typeof targetError !== 'number' ||
        !Number.isFinite(targetError) ||
        targetError < 0
      ) {
        return fail(
          `减面容差必须是非负有限数（当前 ${String(targetError)}）。`,
          'mesh-invalid-parameter',
          { field: 'targetError' },
        )
      }
      payload.targetError = targetError
    }
    if (!hasRatio && !hasCount && payload.targetError === undefined) {
      // 命令不带参数 = 减半（与 HTTP 边界同一缺省，用户不用背参数）。
      payload.targetRatio = 0.5
    }
    return { ok: true, payload }
  }
  if (op === 'smooth') {
    const method = source.method === undefined ? 'laplacian' : source.method
    if (!MESH_SMOOTH_METHODS.includes(method)) {
      return fail(
        `平滑方法必须是 ${MESH_SMOOTH_METHODS.join(' / ')}（当前 ${String(method)}）。`,
        'mesh-invalid-parameter',
        { field: 'method' },
      )
    }
    payload.method = method
    const iterations = source.iterations
    if (iterations !== undefined && iterations !== null) {
      if (
        typeof iterations !== 'number' ||
        !Number.isInteger(iterations) ||
        iterations < 1 ||
        iterations > 100
      ) {
        return fail(
          `平滑轮数必须是 1–100 的整数（当前 ${String(iterations)}）。`,
          'mesh-invalid-parameter',
          { field: 'iterations' },
        )
      }
      payload.iterations = iterations
    }
    const factor = source.factor
    if (factor !== undefined && factor !== null) {
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0 || factor > 1) {
        return fail(
          `平滑步长必须在 (0,1] 内（当前 ${String(factor)}）。`,
          'mesh-invalid-parameter',
          { field: 'factor' },
        )
      }
      payload.factor = factor
    }
    for (const [key, label] of [
      ['preserveBoundary', '保持边界'],
      ['preserveFeatures', '保持特征'],
    ]) {
      const value = source[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'boolean') {
        return fail(`${label}必须是布尔值。`, 'mesh-invalid-parameter', { field: key })
      }
      payload[key] = value
    }
    const featureAngleDeg = source.featureAngleDeg
    if (featureAngleDeg !== undefined && featureAngleDeg !== null) {
      if (
        typeof featureAngleDeg !== 'number' ||
        !Number.isFinite(featureAngleDeg) ||
        featureAngleDeg <= 0 ||
        featureAngleDeg > 180
      ) {
        return fail(
          `特征角必须在 (0,180] 度内（当前 ${String(featureAngleDeg)}）。`,
          'mesh-invalid-parameter',
          { field: 'featureAngleDeg' },
        )
      }
      payload.featureAngleDeg = featureAngleDeg
    }
    return { ok: true, payload }
  }
  if (op === 'remesh') {
    const target = source.targetEdgeLength
    if (target !== undefined && target !== null && target !== 0) {
      if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0) {
        return fail(
          `目标边长必须是有限正数（当前 ${String(target)}）；填 0 或留空表示自动。`,
          'mesh-invalid-parameter',
          { field: 'targetEdgeLength' },
        )
      }
      payload.targetEdgeLength = target
    }
    const count = source.targetTriangleCount
    if (count !== undefined && count !== null) {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
        return fail(
          `目标面数必须是正整数（当前 ${String(count)}）。`,
          'mesh-invalid-parameter',
          { field: 'targetTriangleCount' },
        )
      }
      payload.targetTriangleCount = count
    }
    if (payload.targetEdgeLength !== undefined && payload.targetTriangleCount !== undefined) {
      return fail(
        '目标边长与目标面数只能给一个（按边长或按面数）。',
        'mesh-invalid-parameter',
        { field: 'targetTriangleCount' },
      )
    }
    const iterations = source.iterations
    if (iterations !== undefined && iterations !== null) {
      if (
        typeof iterations !== 'number' ||
        !Number.isInteger(iterations) ||
        iterations < 1 ||
        iterations > 100
      ) {
        return fail(
          `迭代次数必须是 1–100 的整数（当前 ${String(iterations)}）。`,
          'mesh-invalid-parameter',
          { field: 'iterations' },
        )
      }
      payload.iterations = iterations
    }
    for (const [key, label] of [
      ['preserveBoundary', '保持边界'],
      ['projectToSurface', '投影回曲面'],
    ]) {
      const value = source[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'boolean') {
        return fail(`${label}必须是布尔值。`, 'mesh-invalid-parameter', { field: key })
      }
      payload[key] = value
    }
    return { ok: true, payload }
  }
  if (op === 'quadremesh') {
    // 契约是 targetEdgeLength（米）；目标面数只是**提示**，不参与规划、不承诺。
    const target = source.targetEdgeLength
    if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0) {
      return fail(
        `四边重网格需要目标边长（米，> 0；当前 ${String(target)}）。`,
        'mesh-invalid-parameter',
        { field: 'targetEdgeLength' },
      )
    }
    payload.targetEdgeLength = target
    const hint = source.targetQuadCount
    if (hint !== undefined && hint !== null) {
      if (typeof hint !== 'number' || !Number.isInteger(hint) || hint < 1) {
        return fail(
          `目标面数提示必须是 ≥1 的整数（当前 ${String(hint)}）；它只用于对照，不是合同。`,
          'mesh-invalid-parameter',
          { field: 'targetQuadCount' },
        )
      }
      payload.targetQuadCount = hint
    }
    return { ok: true, payload }
  }
  if (op === 'boundary') return { ok: true, payload }
  return fail(`未知网格编辑操作「${String(op)}」。`, 'mesh-invalid-parameter')
}

/** `/api/mesh/read` 的网格 JSON → 可写文档的 TypedArray。
 *
 * 只接受 positions/indices 两个数组；normals 长度不匹配时丢弃（由客户端重算），
 * 不让一条坏法线数组拖垮整个导入/布尔结果。
 */
function normalizeKernelMesh(value) {
  if (!isRecord(value)) return null
  if (!Array.isArray(value.positions) || !Array.isArray(value.indices)) return null
  if (value.positions.length === 0 || value.indices.length === 0) return null
  if (value.positions.length % 3 !== 0 || value.indices.length % 3 !== 0) return null
  const positions = Float32Array.from(value.positions)
  const indices = Uint32Array.from(value.indices)
  if (!positions.every((entry) => Number.isFinite(entry))) return null
  const vertexCount = positions.length / 3
  if (
    !indices.every((entry) => Number.isInteger(entry) && entry >= 0 && entry < vertexCount)
  ) {
    return null
  }
  const mesh = { positions, indices }
  if (Array.isArray(value.normals) && value.normals.length === positions.length) {
    const normals = Float32Array.from(value.normals)
    if (normals.every((entry) => Number.isFinite(entry))) mesh.normals = normals
  }
  return mesh
}

/**
 * 数值数组（分析结果里的逐顶点/逐面值）：非数组返回 `null`，非有限数丢弃并
 * 重新定长（长度不匹配时调用方按"不可用"处理，不硬凑）。
 */
function normalizeNumberArray(value) {
  if (!Array.isArray(value)) return null
  const numbers = []
  for (const entry of value) {
    if (!Number.isFinite(entry)) return null
    numbers.push(entry)
  }
  return numbers
}

/** 三维向量（方向/质心）：3 个有限数才认。 */
function normalizeAnalysisVec3(value) {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every((entry) => Number.isFinite(entry))) return null
  return [value[0], value[1], value[2]]
}

/**
 * 分析响应规范化（M5/P253）：按 kind 收字段，坏字段丢弃而不是抛异常。
 *
 * 为什么不让面板直接读原始 JSON：`values` 可能是几十万个数字，面板/调试钩子只
 * 需要元数据；这里保留完整 `values` 供视口着色，但所有计数/均值都过一遍有限性
 * 检查，避免 NaN 漏进面板与覆盖层。
 */
function normalizeAnalysis(value) {
  if (!isRecord(value)) return null
  const kind = value.kind
  if (kind === 'curvature') {
    const values = normalizeNumberArray(value.values)
    const curvature = value.curvature === 'mean' ? 'mean' : 'gaussian'
    if (values === null) return null
    const analysis = {
      kind,
      curvature,
      values,
      vertexCount: Number.isFinite(value.vertexCount) ? value.vertexCount : values.length,
    }
    for (const key of [
      'min',
      'max',
      'mean',
      'boundaryVertices',
      'interiorVertices',
      'totalAngleDefect',
    ]) {
      if (Number.isFinite(value[key])) analysis[key] = value[key]
    }
    return analysis
  }
  if (kind === 'draft') {
    const values = normalizeNumberArray(value.values)
    const direction = normalizeAnalysisVec3(value.direction)
    if (values === null || direction === null) return null
    const analysis = {
      kind,
      values,
      direction,
      faceCount: Number.isFinite(value.faceCount) ? value.faceCount : values.length,
    }
    for (const key of [
      'min',
      'max',
      'mean',
      'undercutFaces',
      'verticalFaces',
      'horizontalFaces',
      'degenerateFaces',
      'toleranceDeg',
    ]) {
      if (Number.isFinite(value[key])) analysis[key] = value[key]
    }
    return analysis
  }
  if (kind === 'statistics') {
    const analysis = { kind }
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
      if (Number.isFinite(value[key])) analysis[key] = value[key]
    }
    if (isRecord(value.bounds)) {
      const min = normalizeAnalysisVec3(value.bounds.min)
      const max = normalizeAnalysisVec3(value.bounds.max)
      if (min !== null && max !== null) analysis.bounds = { min, max }
    }
    const areaCentroid = normalizeAnalysisVec3(value.areaCentroid)
    analysis.areaCentroid = areaCentroid
    if (isRecord(value.massProperties)) {
      const mass = {}
      if (Number.isFinite(value.massProperties.mass)) mass.mass = value.massProperties.mass
      mass.centroid = normalizeAnalysisVec3(value.massProperties.centroid)
      mass.watertight = value.massProperties.watertight === true
      if (isRecord(value.massProperties.inertia)) {
        const inertia = {}
        for (const key of ['xx', 'yy', 'zz', 'xy', 'xz', 'yz']) {
          if (Number.isFinite(value.massProperties.inertia[key])) {
            inertia[key] = value.massProperties.inertia[key]
          }
        }
        mass.inertia = Number.isFinite(inertia.xx) ? inertia : null
      } else {
        mass.inertia = null
      }
      analysis.massProperties = mass
    }
    analysis.warnings = Array.isArray(value.warnings)
      ? value.warnings.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
      : []
    return analysis
  }
  if (kind === 'edges') {
    return {
      kind,
      boundaryEdges: Number.isFinite(value.boundaryEdges) ? value.boundaryEdges : 0,
      nonManifoldEdges: Number.isFinite(value.nonManifoldEdges) ? value.nonManifoldEdges : 0,
      boundarySegments: normalizeNumberArray(value.boundarySegments),
      nonManifoldSegments: normalizeNumberArray(value.nonManifoldSegments),
    }
  }
  return null
}

/**
 * 分析请求规范化（零请求先拒绝）：kind 白名单、曲率种类、拉拔方向、容差与
 * 两个布尔开关都在客户端先判一次，坏参数不会先打内核。
 */
function normalizeAnalysisRequest(request) {
  if (!isRecord(request)) {
    return { ok: false, code: 'mesh-invalid-parameter', message: '分析参数必须是对象。' }
  }
  const kind = request.kind
  if (typeof kind !== 'string' || !MESH_ANALYSIS_KINDS.includes(kind)) {
    return fail(
      `未知的分析种类「${String(kind)}」；只支持 ${MESH_ANALYSIS_KINDS.join(' / ')}。`,
      'mesh-invalid-parameter',
    )
  }
  if (kind === 'curvature') {
    const curvature = request.curvature ?? 'gaussian'
    if (curvature !== 'gaussian' && curvature !== 'mean') {
      return fail('曲率种类只支持 gaussian / mean。', 'mesh-invalid-parameter')
    }
    return { ok: true, payload: { kind, curvature } }
  }
  if (kind === 'draft') {
    let direction = [0, 0, 1]
    if (request.direction !== undefined) {
      if (Array.isArray(request.direction)) {
        direction = request.direction
      } else {
        return fail('direction 必须是三个有限数字组成的数组。', 'mesh-invalid-parameter')
      }
    }
    if (
      direction.length !== 3 ||
      !direction.every((entry) => Number.isFinite(entry)) ||
      !(Math.hypot(direction[0], direction[1], direction[2]) > 0)
    ) {
      return fail('direction 必须是非零向量（三个有限数字）。', 'mesh-invalid-parameter')
    }
    const payload = { kind, direction }
    if (request.toleranceDeg !== undefined) {
      const tolerance = request.toleranceDeg
      if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 90) {
        return fail('toleranceDeg 必须是 0..90 的有限数（度）。', 'mesh-invalid-parameter')
      }
      payload.toleranceDeg = tolerance
    }
    return { ok: true, payload }
  }
  if (kind === 'statistics') {
    if (request.includeInertia !== undefined && typeof request.includeInertia !== 'boolean') {
      return fail('includeInertia 必须是布尔值。', 'mesh-invalid-parameter')
    }
    return {
      ok: true,
      payload: { kind, includeInertia: request.includeInertia !== false },
    }
  }
  if (request.includeSegments !== undefined && typeof request.includeSegments !== 'boolean') {
    return fail('includeSegments 必须是布尔值。', 'mesh-invalid-parameter')
  }
  return { ok: true, payload: { kind, includeSegments: request.includeSegments === true } }
}

/** 对外可见的状态（不含完整几何，避免调试钩子每帧序列化大数组）。 */
function publicRecord(record) {
  return {
    objectId: record.objectId,
    meshId: record.meshId,
    definitionHash: record.definitionHash,
    info: record.info,
    measure: record.measure,
    analysis: record.analysis ?? null,
    loading: record.loading === true,
    error: record.error,
    errorCode: record.errorCode,
    hasMesh: typeof record.meshId === 'string' && record.meshId !== '',
  }
}

/**
 * 创建网格内核会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(states:object[])=>void} [options.onChange] 每次状态变化回调（测试用）
 * @param {object} [options.geoSession] 几何会话；写入文档的操作（布尔/减面/修复/导入）需要它
 */
export function createGeoMeshSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const geoSession =
    options.geoSession !== null && typeof options.geoSession === 'object'
      ? options.geoSession
      : null
  const listeners = new Set()
  /** objectId → 缓存记录；记录不含完整几何（几何在文档里）。 */
  const records = new Map()
  /** 串行化所有内核操作：文档连续变化/用户连点时按到达顺序执行。 */
  let chain = Promise.resolve()
  let lastDocument = null
  /** 上一次成功对账的文档引用：同一份文档（只有选择变化）不重复算签名。 */
  let lastSyncedDocument = null
  let released = false
  /**
   * M1 待应用的编辑预览（一次只允许一个）。
   *
   * `{objectId, op, options, info, stats, encoded, mesh, definitionHash}`：
   * 预览在核心里算完并读回几何，但**不写文档**；用户确认后 `applyEdit` 直接把
   * 这份编码写进文档（一条 undo）。`definitionHash` 用来发现"预览后文档被别人
   * 改了"，此时拒绝应用并要求重新预览，避免把过期预览覆盖到新几何上。
   */
  let pendingEdit = null

  function emit() {
    const states = state()
    for (const listener of listeners) {
      try {
        listener(states)
      } catch (error) {
        // 一个订阅者（面板）出错不能拖垮内核会话。
        console.warn('[bio-plugin-cad3d] 网格会话订阅者失败', error)
      }
    }
    options.onChange?.(states)
  }

  /** 当前预览的公开快照（不含完整几何；几何由 `getPreviewMesh` 单独取）。 */
  function pendingEditState() {
    if (pendingEdit === null) return null
    const parts = Array.isArray(pendingEdit.parts) ? pendingEdit.parts : []
    const first = parts[0]
    const info = pendingEdit.info ?? first?.info ?? null
    return {
      objectId: pendingEdit.objectId,
      objectIds: Array.isArray(pendingEdit.objectIds) ? [...pendingEdit.objectIds] : undefined,
      op: pendingEdit.op,
      options: { ...pendingEdit.options },
      info,
      stats: pendingEdit.stats,
      triangleCount: info?.triangleCount,
      vertexCount: info?.vertexCount,
      beforeVertexCount: pendingEdit.beforeVertexCount,
      beforeTriangleCount: pendingEdit.beforeTriangleCount,
      // P288：四边重网格的质量报告（其它编辑为 null）随预览一起给面板/提示行。
      quality: pendingEdit.quality ?? null,
      quadFaceCount: Number.isFinite(pendingEdit.quality?.faceCount)
        ? pendingEdit.quality.faceCount
        : null,
      // M3/P250：切割/合并的结果可能有多个部分；UI 预览层按 parts 逐个画。
      parts: parts.map((part) => ({
        info: part.info,
        triangleCount: part.info?.triangleCount,
        vertexCount: part.info?.vertexCount,
      })),
      partCount: parts.length,
    }
  }

  function clearPendingEdit() {
    if (pendingEdit === null) return false
    pendingEdit = null
    emit()
    return true
  }

  /** 预览几何（只读；视口预览层用它画半透明结果）。单结果取第一份。 */
  function getPreviewMesh() {
    return pendingEdit === null ? null : (pendingEdit.parts?.[0]?.mesh ?? pendingEdit.mesh ?? null)
  }

  /** 多结果预览（切割/合并）：返回全部结果网格，供视口逐个画。 */
  function getPreviewMeshes() {
    if (pendingEdit === null) return null
    const parts = Array.isArray(pendingEdit.parts) ? pendingEdit.parts : []
    if (parts.length > 0) return parts.map((part) => part.mesh)
    return pendingEdit.mesh === undefined ? null : [pendingEdit.mesh]
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** 每个已缓存网格对象的内核状态（meshId/loading/error/measure），调试钩子读这个。 */
  function state() {
    return [...records.values()].map(publicRecord)
  }

  function getInfo(objectId) {
    const record = records.get(objectId)
    return record === undefined ? undefined : publicRecord(record)
  }

  function getMeasure(objectId) {
    const record = records.get(objectId)
    return record === undefined || record.measure === null ? undefined : record.measure
  }

  async function requestJson(path, request = {}) {
    const method = request.method ?? 'POST'
    const init = {
      method,
      headers: { accept: 'application/json' },
      ...(request.payload === undefined
        ? {}
        : {
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(request.payload),
          }),
    }
    let response
    try {
      response = await fetchImpl(path, init)
    } catch (error) {
      return fail(`网格内核请求失败：${messageOf(error)}`, 'mesh-network-error')
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) return failureFromResponse(response.status, body)
    if (!isRecord(body) || body.ok !== true) return failureFromResponse(response.status, body)
    return { ok: true, payload: body }
  }

  function queue(task) {
    const runTask = chain.then(task, task)
    chain = runTask.then(
      () => undefined,
      () => undefined,
    )
    return runTask
  }

  /** dispose 失败只告警：记录已从客户端消失，最多泄漏到 worker 重启。 */
  async function disposeKernelMesh(meshId) {
    if (typeof meshId !== 'string' || meshId === '') return
    const result = await requestJson(GEO_MESH_ENDPOINTS.dispose, { payload: { meshId } })
    if (!result.ok) {
      console.warn(`[bio-plugin-cad3d] 释放网格 ${meshId} 失败：${result.message}`)
    }
  }

  function resetRecord(record) {
    record.meshId = null
    record.info = null
    record.measure = null
    record.analysis = null
  }

  async function releaseRecord(record) {
    const meshId = record.meshId
    resetRecord(record)
    await disposeKernelMesh(meshId)
  }

  function requireDocument() {
    if (released) return { error: fail('网格内核会话已释放。', 'mesh-released') }
    if (!isArchDocument(lastDocument)) {
      return { error: fail('几何文档尚未加载。', 'mesh-not-loaded') }
    }
    return { document: lastDocument }
  }

  function meshObjectOf(document, objectId) {
    if (typeof objectId !== 'string' || objectId === '') {
      return { error: fail('网格操作需要对象 id。', 'mesh-invalid-parameter') }
    }
    const object = findObject(document, objectId)
    if (object === undefined) {
      return { error: fail(`未找到几何对象 ${objectId}。`, 'mesh-not-found') }
    }
    if (object.kind !== 'mesh') {
      return {
        error: fail(`对象 ${objectId} 是 ${object.kind}，不是网格。`, 'mesh-not-mesh'),
      }
    }
    return { object }
  }

  /**
   * 保证一个文档网格有最新的内核网格。
   *
   * 签名相同直接命中缓存（零请求）；签名不同才 dispose 旧网格再 POST /api/mesh。
   * 失败把**服务端原文**写进 error，不拿上一版内核网格冒充当前定义。
   */
  async function ensureObjectInDocument(document, object) {
    const signature = meshDefinitionSignature(object)
    if (signature === null) {
      return fail(`网格 ${object.id} 缺少 positionsBase64 / indicesBase64。`, 'mesh-invalid-document')
    }
    const existing = records.get(object.id)
    if (existing !== undefined && existing.definitionHash === signature) {
      if (existing.error !== null) {
        return fail(existing.error, existing.errorCode ?? 'mesh-kernel-failed')
      }
      return { ok: true, meshId: existing.meshId, record: existing }
    }

    const record =
      existing ?? {
        objectId: object.id,
        definitionHash: null,
        meshId: null,
        info: null,
        measure: null,
        analysis: null,
        loading: false,
        error: null,
        errorCode: null,
      }
    record.loading = true
    record.error = null
    record.errorCode = null
    records.set(object.id, record)
    emit()

    // 定义变了：旧内核网格先释放，避免同一对象在 worker 里叠两份。
    if (typeof record.meshId === 'string' && record.meshId !== '') {
      await releaseRecord(record)
      if (released) return fail('网格内核会话已释放。', 'mesh-released')
    }

    const geometry = decodeMeshGeometry(object)
    if (geometry === null) {
      record.loading = false
      record.error = `网格 ${object.id} 的 base64 无法解码。`
      record.errorCode = 'mesh-invalid-document'
      record.definitionHash = signature
      emit()
      return fail(record.error, record.errorCode)
    }

    const payload = {
      positionsBase64: object.positionsBase64,
      indicesBase64: object.indicesBase64,
    }
    if (typeof object.normalsBase64 === 'string') payload.normalsBase64 = object.normalsBase64
    const created = await requestJson(GEO_MESH_ENDPOINTS.create, { payload })
    if (!created.ok) {
      record.loading = false
      record.error = created.message
      record.errorCode = created.code
      record.definitionHash = signature
      emit()
      // 保留服务端的 field，命令层/验收能定位到"哪个字段坏了"。
      return fail(created.message, created.code, created.field === undefined ? {} : { field: created.field })
    }
    const info = normalizeMeshInfo(created.payload.info)
    if (info === null) {
      record.loading = false
      record.error = '网格内核返回的 info 缺少 meshId。'
      record.errorCode = 'mesh-invalid-response'
      record.definitionHash = signature
      emit()
      return fail(record.error, record.errorCode)
    }
    if (released) {
      // 会话已释放（profile 切换/页面卸载）：把刚建的内核网格还回去，不泄漏 wasm 资源。
      await disposeKernelMesh(info.meshId)
      return fail('网格内核会话已释放。', 'mesh-released')
    }
    record.meshId = info.meshId
    record.info = info
    record.measure = measureFromInfo(info)
    record.loading = false
    record.error = null
    record.errorCode = null
    record.definitionHash = signature
    emit()
    return { ok: true, meshId: record.meshId, record }
  }

  function ensureObject(objectId) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      return ensureObjectInDocument(required.document, target.object)
    })
  }

  /** 读内核网格并立刻释放它（布尔/减面/修复/导入的结果网格不会留在 worker 里）。 */
  async function readAndDispose(meshId) {
    const read = await requestJson(GEO_MESH_ENDPOINTS.read, { payload: { meshId } })
    await disposeKernelMesh(meshId)
    if (!read.ok) return read
    const mesh = normalizeKernelMesh(read.payload.mesh)
    if (mesh === null) {
      return fail('网格内核返回的几何无法识别（缺 positions/indices）。', 'mesh-invalid-response')
    }
    const encoded = encodeMeshGeometry(mesh.positions, mesh.indices, mesh.normals)
    if (encoded === null) {
      return fail('网格内核返回的几何无法编码为文档字段。', 'mesh-invalid-response')
    }
    return { ok: true, mesh, encoded }
  }

  /** 结果网格 → 文档字段（带 normals 时一并保存）。 */
  function encodedPayload(encoded) {
    const payload = {
      positionsBase64: encoded.positionsBase64,
      indicesBase64: encoded.indicesBase64,
    }
    if (typeof encoded.normalsBase64 === 'string') payload.normalsBase64 = encoded.normalsBase64
    return payload
  }

  function requireGeoSession() {
    if (geoSession === null) {
      return {
        error: fail('网格会话没有绑定几何文档，无法写入对象。', 'mesh-not-bound'),
      }
    }
    return { session: geoSession }
  }

  /** 把结果写进文档并选中；返回创建/更新的对象 id。 */
  async function writeDocumentMesh(payload, info, extra) {
    const bound = requireGeoSession()
    if (bound.error !== undefined) return bound.error
    const created = await bound.session.create({ kind: 'mesh', ...payload })
    if (!created.ok) return created
    const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
    if (id !== null) bound.session.select(id)
    return { ok: true, id, info, ...extra }
  }

  /**
   * 两个文档网格的内核布尔（不写文档）。
   *
   * a/b 是文档对象 id，内核 meshId 由本会话缓存/创建。返回 `{ok, encoded, info,
   * measure}`；`booleanMeshes` 直接返回它，`booleanToDocument` 再写文档。
   * 调用方必须已经确认文档可用（本函数不再 requireDocument，避免嵌套 queue）。
   */
  async function booleanCore(document, aId, bId, op) {
    if (!BOOLEAN_OPS.includes(op)) {
      return fail(
        `未知的布尔运算「${String(op)}」；只支持 union / difference / intersection。`,
        'mesh-invalid-parameter',
      )
    }
    if (aId === bId) {
      return fail('网格布尔的 a 与 b 不能是同一个对象。', 'mesh-invalid-parameter')
    }
    const first = meshObjectOf(document, aId)
    if (first.error !== undefined) return first.error
    const second = meshObjectOf(document, bId)
    if (second.error !== undefined) return second.error
    const kernelA = await ensureObjectInDocument(document, first.object)
    if (!kernelA.ok) return kernelA
    const kernelB = await ensureObjectInDocument(document, second.object)
    if (!kernelB.ok) return kernelB
    if (released) return fail('网格内核会话已释放。', 'mesh-released')

    const result = await requestJson(GEO_MESH_ENDPOINTS.boolean, {
      payload: { op, a: kernelA.meshId, b: kernelB.meshId },
    })
    if (!result.ok) return result
    const info = normalizeMeshInfo(result.payload.info)
    if (info === null) {
      return fail('网格内核返回的布尔结果缺少 meshId。', 'mesh-invalid-response')
    }
    const read = await readAndDispose(info.meshId)
    if (!read.ok) return read
    return {
      ok: true,
      encoded: read.encoded,
      info,
      measure: measureFromInfo(info),
    }
  }

  /**
   * 两个文档网格的内核布尔（**不写文档**）：命令层据此决定单条/批量创建。
   */
  function booleanMeshes(aId, bId, op) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      return booleanCore(required.document, aId, bId, op)
    })
  }

  /** 布尔结果不偷偷重网格；仅当显式传 `options.quadRemesh` 时才接续四边重网格。 */
  function upgradeQuadToSchemaPoly(quad, meshData) {
    if (quad === undefined || quad === null) return null
    const decoded = decodeMeshPolyTopology(quad)
    const triCacheHash =
      meshData?.indices instanceof Uint32Array ? computeTriCacheHashHex(meshData.indices) : undefined
    return {
      faceOffsetsBase64: quad.faceOffsetsBase64,
      faceVerticesBase64: quad.faceVerticesBase64,
      faceCount: quad.faceCount,
      quadCount: quad.quadCount,
      nGonCount: decoded?.nGonCount ?? 0,
      ...(triCacheHash === undefined ? {} : { triCacheHash }),
    }
  }

  /**
   * 布尔并写入文档：结果为新网格对象（输入对象保留），成功后选中新对象。
   * a/b 的顺序由调用方按“对象列表顺序”给，会话不重排。
   * 默认不重网格（保留精确布尔三角网）；仅当显式传入 `options.quadRemesh` 对象时才
   * 在布尔完成后可选触发 QuadRemesh 并升级为 schema v2 `poly`。
   */
  function booleanToDocument(aId, bId, op, options = {}) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const core = await booleanCore(required.document, aId, bId, op)
      if (!core.ok) return core

      const quadOpt = options?.quadRemesh
      if (quadOpt !== undefined && quadOpt !== null && quadOpt !== false) {
        const targetEdgeLength = Number(quadOpt.targetEdgeLength)
        if (!Number.isFinite(targetEdgeLength) || targetEdgeLength <= 0) {
          return fail('布尔后 QuadRemesh 的 targetEdgeLength 必须大于 0。', 'mesh-invalid-parameter')
        }
        // 用布尔结果创建临时内核网格执行显式 QuadRemesh（源网格不被修改）。
        const payload = encodedPayload(core.encoded)
        const created = await requestJson(GEO_MESH_ENDPOINTS.create, { payload })
        if (!created.ok) return created
        const tempMeshId = normalizeMeshInfo(created.payload?.info)?.meshId
        if (typeof tempMeshId !== 'string' || tempMeshId === '') {
          return fail('布尔后重建临时网格缺少 meshId。', 'mesh-invalid-response')
        }
        const remeshBody = { meshId: tempMeshId, targetEdgeLength }
        if (quadOpt.targetQuadCount !== undefined) {
          remeshBody.targetQuadCount = quadOpt.targetQuadCount
        }
        const remeshed = await requestJson(GEO_MESH_ENDPOINTS.quadremesh, { payload: remeshBody })
        await disposeKernelMesh(tempMeshId)
        if (!remeshed.ok) return remeshed
        const remeshInfo = normalizeMeshInfo(remeshed.payload?.info)
        const quad = normalizeMeshQuad(remeshed.payload?.quad)
        const quality = normalizeQuadQuality(remeshed.payload?.quality)
        if (remeshInfo === null || quad === null) {
          if (remeshInfo !== null) await disposeKernelMesh(remeshInfo.meshId)
          return fail('布尔后 QuadRemesh 缺少 info 或 quad 拓扑。', 'mesh-invalid-response')
        }
        const readRemesh = await readAndDispose(remeshInfo.meshId)
        if (!readRemesh.ok) return readRemesh
        const poly = upgradeQuadToSchemaPoly(quad, readRemesh.mesh)
        const writeMesh = encodedPayload(readRemesh.encoded)
        writeMesh.quad = quad
        if (poly !== null) writeMesh.poly = poly
        const written = await writeDocumentMesh(writeMesh, remeshInfo, {
          measure: measureFromInfo(remeshInfo),
          op,
          sources: [aId, bId],
        })
        if (!written.ok) return written
        return { ...written, remeshed: true, quad, poly, quality }
      }

      return writeDocumentMesh(encodedPayload(core.encoded), core.info, {
        measure: core.measure,
        op,
        sources: [aId, bId],
      })
    })
  }

  /**
   * 减面：结果直接替换原对象（`POST /api/geo/update`，一条 undo）。
   *
   * 用 update 而不是“删旧建新”：对象 id/图层/名称都保留，引用它的地方没有下游
   * （网格不引用其它对象），但对用户来说同一个对象只是变轻了。
   */
  function simplifyToDocument(objectId, ratio) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      if (!Number.isFinite(ratio) || !(ratio > 0) || ratio > 1) {
        return fail(`减面比例必须在 (0,1] 内（当前 ${String(ratio)}）。`, 'mesh-invalid-parameter')
      }
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const beforeTriangleCount = Number.isFinite(target.object.triangleCount)
        ? target.object.triangleCount
        : undefined
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel

      const result = await requestJson(GEO_MESH_ENDPOINTS.simplify, {
        payload: { meshId: kernel.meshId, targetRatio: ratio },
      })
      if (!result.ok) return result
      const info = normalizeMeshInfo(result.payload.info)
      if (info === null) {
        return fail('网格内核返回的减面结果缺少 meshId。', 'mesh-invalid-response')
      }
      const read = await readAndDispose(info.meshId)
      if (!read.ok) return read
      const bound = requireGeoSession()
      if (bound.error !== undefined) return bound.error
      const updated = await bound.session.update(objectId, encodedPayload(read.encoded))
      if (!updated.ok) return updated
      bound.session.select(objectId)
      return {
        ok: true,
        id: objectId,
        info,
        measure: measureFromInfo(info),
        beforeTriangleCount,
        triangleCount: info.triangleCount,
      }
    })
  }

  /**
   * 重网格参数校验：与 `/api/mesh/remesh` 的 HTTP 契约同一口径。
   *
   * `targetEdgeLength` 为 `0` 视同缺省（对话框的「0/留空 = 自动」），负值/
   * 非有限数在客户端就拒绝；`iterations` 必须是 1–100 的整数；两个开关必须
   * 是布尔。非法参数在**建内核网格之前**返回，零请求。
   */
  function normalizeRemeshRequest(options) {
    if (options === undefined || options === null) return { ok: true, payload: {} }
    if (!isRecord(options)) {
      return fail('重网格参数必须是对象。', 'mesh-invalid-parameter')
    }
    const payload = {}
    const target = options.targetEdgeLength
    if (target !== undefined && target !== null && target !== 0) {
      if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0) {
        return fail(
          `目标边长必须是有限正数（当前 ${String(target)}）；` +
            '填 0 或留空表示按当前网格平均边长自动。',
          'mesh-invalid-parameter',
        )
      }
      payload.targetEdgeLength = target
    }
    const iterations = options.iterations
    if (iterations !== undefined && iterations !== null) {
      if (
        typeof iterations !== 'number' ||
        !Number.isInteger(iterations) ||
        iterations < 1 ||
        iterations > 100
      ) {
        return fail(
          `迭代次数必须是 1–100 的整数（当前 ${String(iterations)}）。`,
          'mesh-invalid-parameter',
        )
      }
      payload.iterations = iterations
    }
    for (const [key, label] of [
      ['preserveBoundary', '保持边界'],
      ['projectToSurface', '投影回曲面'],
    ]) {
      const value = options[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'boolean') {
        return fail(`${label}必须是布尔值。`, 'mesh-invalid-parameter', { field: key })
      }
      payload[key] = value
    }
    return { ok: true, payload }
  }

  /** `warnings` 是可选的可读提示（内核纯函数有，HTTP 目前只回 info）；坏条目丢弃。 */
  function normalizeRemeshWarnings(value) {
    if (!Array.isArray(value)) return []
    const warnings = []
    for (const entry of value) {
      if (typeof entry !== 'string') continue
      const text = entry.trim()
      if (text !== '') warnings.push(text)
    }
    return warnings
  }

  /**
   * 重网格：`/api/mesh/remesh` → read → `POST /api/geo/update` 替换原对象。
   *
   * 与减面同一模式（一条 undo、对象 id/图层/名称保留），但内核 remesh 产生
   * **新** meshId 且输入网格保留，所以读完结果立刻 dispose 新网格；输入内核
   * 网格仍按定义签名缓存，供下一次操作命中。
   *
   * 参数非法在客户端先拒绝（零请求）；服务端 400/404/422/503 的 message
   * 原样返回，命令/对话框层不改写。
   *
   * @param {string} objectId 文档网格对象 id
   * @param {{targetEdgeLength?:number, iterations?:number,
   *          preserveBoundary?:boolean, projectToSurface?:boolean}} [options]
   * @returns {Promise<{ok:true, id:string, mesh:object, info:object,
   *   warnings:string[], measure:object|null, beforeTriangleCount?:number,
   *   triangleCount:number, targetEdgeLength?:number}|object>}
   */
  function remeshObject(objectId, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const normalized = normalizeRemeshRequest(options)
      if (!normalized.ok) return normalized
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const beforeTriangleCount = Number.isFinite(target.object.triangleCount)
        ? target.object.triangleCount
        : undefined
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel

      const result = await requestJson(GEO_MESH_ENDPOINTS.remesh, {
        payload: { meshId: kernel.meshId, ...normalized.payload },
      })
      if (!result.ok) return result
      const info = normalizeMeshInfo(result.payload.info)
      if (info === null) {
        return fail('网格内核返回的重网格结果缺少 meshId。', 'mesh-invalid-response')
      }
      // M2：内核把实际目标边长/警告放进 stats；旧服务端只在顶层给 warnings，
      // 两处都读，优先用 stats（按面数重建时顶层没有换算后的边长）。
      const stats = normalizeEditStats(result.payload.stats)
      const warnings = normalizeRemeshWarnings(stats?.warnings ?? result.payload.warnings)
      const read = await readAndDispose(info.meshId)
      if (!read.ok) return read
      const bound = requireGeoSession()
      if (bound.error !== undefined) return bound.error
      const updated = await bound.session.update(objectId, encodedPayload(read.encoded))
      if (!updated.ok) return updated
      bound.session.select(objectId)
      const response = {
        ok: true,
        id: objectId,
        mesh: read.mesh,
        info,
        warnings,
        measure: measureFromInfo(info),
        beforeTriangleCount,
        triangleCount: info.triangleCount,
      }
      const actualTarget = stats?.targetEdgeLength
      if (Number.isFinite(actualTarget)) response.targetEdgeLength = actualTarget
      else if (normalized.payload.targetEdgeLength !== undefined) {
        response.targetEdgeLength = normalized.payload.targetEdgeLength
      }
      return response
    })
  }

  /**
   * 修复：内核 repair 产生**新** meshId；只有几何真的变了才更新文档。
   *
   * “变了”= 焊掉重复顶点 / 去掉退化三角 / 翻转朝向。边界边/非流形边只是统计，
   * 内核 v1 不补洞，所以它们不为 0 不代表要重写几何。
   */
  function repairToDocument(objectId) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel

      const response = await requestJson(GEO_MESH_ENDPOINTS.repair, {
        payload: { meshId: kernel.meshId },
      })
      if (!response.ok) return response
      const raw = isRecord(response.payload.result) ? response.payload.result : null
      if (raw === null || typeof raw.meshId !== 'string' || raw.meshId === '') {
        return fail('网格内核返回的修复结果缺少 meshId。', 'mesh-invalid-response')
      }
      const info = normalizeMeshInfo(raw.info)
      const stats = {
        weldedVertices: Number.isFinite(raw.weldedVertices) ? raw.weldedVertices : 0,
        removedTriangles: Number.isFinite(raw.removedTriangles) ? raw.removedTriangles : 0,
        flippedTriangles: Number.isFinite(raw.flippedTriangles) ? raw.flippedTriangles : 0,
        boundaryEdges: Number.isFinite(raw.boundaryEdges) ? raw.boundaryEdges : 0,
        nonManifoldEdges: Number.isFinite(raw.nonManifoldEdges) ? raw.nonManifoldEdges : 0,
        manifold: raw.manifold === true,
      }
      const changed =
        stats.weldedVertices > 0 || stats.removedTriangles > 0 || stats.flippedTriangles > 0

      let measure = info === null ? null : measureFromInfo(info)
      if (!changed) {
        await disposeKernelMesh(raw.meshId)
        if (measure !== null) {
          const record = records.get(objectId)
          if (record !== undefined) {
            record.measure = measure
            emit()
          }
        }
        return { ok: true, changed: false, result: stats, info, measure }
      }

      const read = await readAndDispose(raw.meshId)
      if (!read.ok) return read
      const bound = requireGeoSession()
      if (bound.error !== undefined) return bound.error
      const updated = await bound.session.update(objectId, encodedPayload(read.encoded))
      if (!updated.ok) return updated
      bound.session.select(objectId)
      if (measure === null) measure = measureFromInfo(info)
      return {
        ok: true,
        changed: true,
        id: objectId,
        result: stats,
        info,
        measure,
      }
    })
  }

  /**
   * 分步修复预览（P297）：`Weld / RemoveDegenerate / UnifyNormals` 三个开关
   * 各对应一条**真实**内核端点；预览只登记 pending，不写文档。
   *
   * 三项全开时直接走内核 `repair` 固定流水线（与旧「修复网格」入口同一语义），
   * 只选其中几项时按 焊接 → 去退化 → 统一朝向 的顺序串接已存在的
   * `weld` / `cleanup` / `normals` 端点——每个开关都真的执行，不是 UI 假开关。
   * 中间结果用完立刻 dispose，不把临时网格留在内核里。
   */
  function previewRepair(objectId, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const source = options === undefined || options === null ? {} : options
      if (!isRecord(source)) return fail('修复参数必须是对象。', 'mesh-invalid-parameter')
      const flags = { weld: true, removeDegenerate: true, unifyNormals: true }
      for (const key of ['weld', 'removeDegenerate', 'unifyNormals']) {
        const value = source[key]
        if (value === undefined || value === null) continue
        if (typeof value !== 'boolean') {
          return fail(`${key} 必须是布尔值。`, 'mesh-invalid-parameter', { field: key })
        }
        flags[key] = value
      }
      if (
        flags.weld !== true &&
        flags.removeDegenerate !== true &&
        flags.unifyNormals !== true
      ) {
        return fail(
          '至少选择一项修复：Weld / RemoveDegenerate / UnifyNormals。',
          'mesh-invalid-parameter',
        )
      }
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const signature = meshDefinitionSignature(target.object)
      if (signature === null) {
        return fail(
          `网格 ${objectId} 缺少 positionsBase64 / indicesBase64。`,
          'mesh-invalid-document',
        )
      }
      const beforeVertexCount = Number.isFinite(target.object.vertexCount)
        ? target.object.vertexCount
        : undefined
      const beforeTriangleCount = Number.isFinite(target.object.triangleCount)
        ? target.object.triangleCount
        : undefined
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel

      const stats = {
        weldedVertices: 0,
        removedTriangles: 0,
        flippedTriangles: 0,
        boundaryEdges: 0,
        nonManifoldEdges: 0,
        manifold: false,
      }
      let currentId = kernel.meshId
      /** 已产生但尚未释放的中间网格；最终一份由 readAndDispose 释放。 */
      let created = null
      let info = null

      const releaseCreated = async () => {
        if (created === null || created === currentId) return
        await disposeKernelMesh(created)
        created = null
      }

      if (flags.weld && flags.removeDegenerate && flags.unifyNormals) {
        const response = await requestJson(GEO_MESH_ENDPOINTS.repair, {
          payload: { meshId: currentId },
        })
        if (!response.ok) return response
        const raw = isRecord(response.payload.result) ? response.payload.result : null
        if (raw === null || typeof raw.meshId !== 'string' || raw.meshId === '') {
          return fail('网格内核返回的修复结果缺少 meshId。', 'mesh-invalid-response')
        }
        info = normalizeMeshInfo(raw.info)
        if (info === null) {
          await disposeKernelMesh(raw.meshId)
          return fail('网格内核返回的修复结果缺少 info。', 'mesh-invalid-response')
        }
        currentId = info.meshId
        created = currentId
        for (const key of [
          'weldedVertices',
          'removedTriangles',
          'flippedTriangles',
          'boundaryEdges',
          'nonManifoldEdges',
        ]) {
          if (Number.isFinite(raw[key])) stats[key] = raw[key]
        }
        if (raw.manifold === true) stats.manifold = true
      } else {
        const steps = []
        if (flags.weld) steps.push({ op: 'weld', endpoint: GEO_MESH_ENDPOINTS.weld })
        if (flags.removeDegenerate) {
          steps.push({ op: 'cleanup', endpoint: GEO_MESH_ENDPOINTS.cleanup })
        }
        if (flags.unifyNormals) {
          steps.push({ op: 'normals', endpoint: GEO_MESH_ENDPOINTS.normals })
        }
        for (const step of steps) {
          const payload = { meshId: currentId }
          if (step.op === 'normals') payload.mode = 'unify'
          const response = await requestJson(step.endpoint, { payload })
          if (!response.ok) {
            await releaseCreated()
            if (created !== null) await disposeKernelMesh(created)
            return response
          }
          const stepInfo = normalizeMeshInfo(response.payload.info)
          const stepStats = normalizeEditStats(response.payload.stats)
          if (stepInfo === null) {
            await releaseCreated()
            if (created !== null) await disposeKernelMesh(created)
            return fail(
              `网格内核返回的${step.op}结果缺少 info。`,
              'mesh-invalid-response',
            )
          }
          // 上一步的新网格用完即弃（输入内核网格由会话缓存，不能删）。
          if (created !== null) {
            await disposeKernelMesh(created)
            created = null
          }
          currentId = stepInfo.meshId
          created = currentId
          info = stepInfo
          if (stepStats !== null) {
            for (const key of [
              'weldedVertices',
              'removedTriangles',
              'flippedTriangles',
              'boundaryEdges',
              'nonManifoldEdges',
            ]) {
              if (Number.isFinite(stepStats[key]) && stepStats[key] > 0) {
                stats[key] = stepStats[key]
              }
            }
            if (stepStats.manifold === true) stats.manifold = true
          }
        }
      }

      if (info === null) return fail('修复没有产生结果网格。', 'mesh-operation-failed')
      const read = await readAndDispose(currentId)
      if (!read.ok) return read
      created = null
      const changed =
        stats.weldedVertices > 0 ||
        stats.removedTriangles > 0 ||
        stats.flippedTriangles > 0
      if (!changed) {
        return {
          ok: true,
          preview: false,
          changed: false,
          objectId,
          op: 'repair',
          info,
          stats,
        }
      }
      pendingEdit = {
        objectId,
        op: 'repair',
        options: { ...flags },
        info,
        stats,
        encoded: read.encoded,
        mesh: read.mesh,
        parts: [{ info, stats, encoded: read.encoded, mesh: read.mesh }],
        definitionHash: signature,
        sources: [{ objectId, signature }],
        beforeVertexCount,
        beforeTriangleCount,
      }
      emit()
      return {
        ok: true,
        preview: true,
        changed: true,
        objectId,
        op: 'repair',
        info,
        stats,
        mesh: read.mesh,
        parts: pendingEdit.parts,
        vertexCount: info.vertexCount,
        triangleCount: info.triangleCount,
        beforeVertexCount,
        beforeTriangleCount,
      }
    })
  }

  /* ─────────────────────── M3/P250：切割 / 修剪 / 合并 / 边线 ─────────────────────── */

  /** 一次内核操作返回 info/stats 后，读回几何并登记 pending（不写文档）。 */
  async function stageSingleResult(objectId, op, options, info, stats, sources) {
    const read = await readAndDispose(info.meshId)
    if (!read.ok) return read
    const record = records.get(objectId)
    pendingEdit = {
      objectId,
      op,
      options,
      info,
      stats,
      encoded: read.encoded,
      mesh: read.mesh,
      parts: [{ info, stats, encoded: read.encoded, mesh: read.mesh }],
      definitionHash: sources[0]?.signature ?? null,
      sources,
      beforeVertexCount: record?.info?.vertexCount,
      beforeTriangleCount: record?.info?.triangleCount,
    }
    emit()
    return {
      ok: true,
      preview: true,
      objectId,
      op,
      info,
      stats,
      mesh: read.mesh,
      parts: pendingEdit.parts,
      vertexCount: info.vertexCount,
      triangleCount: info.triangleCount,
    }
  }

  /**
   * 预览实体布尔（M3/P250）：两个文档网格 → 内核布尔 → 读回结果登记 pending。
   *
   * 布尔与 M1/M2 一样先预览；`keepInput`（P297）决定应用时是否保留两个输入：
   *  - 缺省 / `true`：只**创建**结果对象，输入按契约保留（旧行为，一条 create）；
   *  - `false`：创建结果并在**同一条脚本事务**里删掉 a/b（仍是一条 undo）。
   *
   * 内核布尔本身不删输入，所以"删输入"是客户端写入策略，不是伪造内核选项。
   */
  function previewBoolean(aId, bId, op, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const sourceOptions = options === undefined || options === null ? {} : options
      if (!isRecord(sourceOptions)) {
        return fail('网格布尔参数必须是对象。', 'mesh-invalid-parameter')
      }
      if (
        sourceOptions.keepInput !== undefined &&
        typeof sourceOptions.keepInput !== 'boolean'
      ) {
        return fail('keepInput 必须是布尔值。', 'mesh-invalid-parameter', {
          field: 'keepInput',
        })
      }
      if (!BOOLEAN_OPS.includes(op)) {
        return fail(
          `未知的布尔运算「${String(op)}」；只支持 union / difference / intersection。`,
          'mesh-invalid-parameter',
        )
      }
      if (aId === bId) {
        return fail('网格布尔的 a 与 b 不能是同一个对象。', 'mesh-invalid-parameter')
      }
      const first = meshObjectOf(required.document, aId)
      if (first.error !== undefined) return first.error
      const second = meshObjectOf(required.document, bId)
      if (second.error !== undefined) return second.error
      const firstSignature = meshDefinitionSignature(first.object)
      const secondSignature = meshDefinitionSignature(second.object)
      if (firstSignature === null || secondSignature === null) {
        return fail('网格缺少 positionsBase64 / indicesBase64。', 'mesh-invalid-document')
      }
      const kernelA = await ensureObjectInDocument(required.document, first.object)
      if (!kernelA.ok) return kernelA
      const kernelB = await ensureObjectInDocument(required.document, second.object)
      if (!kernelB.ok) return kernelB
      const response = await requestJson(GEO_MESH_ENDPOINTS.boolean, {
        payload: { op, a: kernelA.meshId, b: kernelB.meshId },
      })
      if (!response.ok) return response
      const info = normalizeMeshInfo(response.payload.info)
      const stats = normalizeCombineStats(response.payload.stats)
      if (info === null || stats === null) {
        if (info !== null) await disposeKernelMesh(info.meshId)
        return fail('网格内核返回的布尔结果缺少 info/stats。', 'mesh-invalid-response')
      }
      const sources = [
        { objectId: aId, signature: firstSignature },
        { objectId: bId, signature: secondSignature },
      ]
      const keepInput = sourceOptions.keepInput !== false
      const staged = await stageSingleResult(
        aId,
        'boolean',
        { op, keepInput },
        info,
        stats,
        sources,
      )
      if (staged.ok !== true) return staged
      pendingEdit.objectIds = [aId, bId]
      pendingEdit.keepInput = keepInput
      const beforeVertexCount =
        (Number.isFinite(first.object.vertexCount) ? first.object.vertexCount : 0) +
        (Number.isFinite(second.object.vertexCount) ? second.object.vertexCount : 0)
      const beforeTriangleCount =
        (Number.isFinite(first.object.triangleCount) ? first.object.triangleCount : 0) +
        (Number.isFinite(second.object.triangleCount) ? second.object.triangleCount : 0)
      pendingEdit.beforeVertexCount = beforeVertexCount
      pendingEdit.beforeTriangleCount = beforeTriangleCount
      emit()
      return {
        ...staged,
        objectIds: [aId, bId],
        keepInput,
        beforeVertexCount,
        beforeTriangleCount,
      }
    })
  }

  /**
   * 预览平面切割（不写文档）：内核切两半 → 读回两份几何登记 pending。
   *
   * 与 M1/M2 的预览同一通道；应用时 `applyEdit` 用一条脚本事务创建两个新对象
   * 并删除原对象（一条 undo）。
   */
  function previewSplit(objectId, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const normalized = normalizeSplitRequest(options)
      if (!normalized.ok) return normalized
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const signature = meshDefinitionSignature(target.object)
      if (signature === null) {
        return fail(`网格 ${objectId} 缺少 positionsBase64 / indicesBase64。`, 'mesh-invalid-document')
      }
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const response = await requestJson(GEO_MESH_ENDPOINTS.split, {
        payload: { meshId: kernel.meshId, ...normalized.payload },
      })
      if (!response.ok) return response
      const positive = normalizeMeshInfo(response.payload.positive)
      const negative = normalizeMeshInfo(response.payload.negative)
      const stats = normalizeCombineStats(response.payload.stats)
      if (positive === null || negative === null || stats === null) {
        if (positive !== null) await disposeKernelMesh(positive.meshId)
        if (negative !== null) await disposeKernelMesh(negative.meshId)
        return fail('网格内核返回的切割结果缺少 positive/negative/stats。', 'mesh-invalid-response')
      }
      if (released) {
        await disposeKernelMesh(positive.meshId)
        await disposeKernelMesh(negative.meshId)
        return fail('网格内核会话已释放。', 'mesh-released')
      }
      // 平面正好贴着一侧（例如 z=0 切放在地面上的立方体）时一侧为空：
      // 这不算切割成功，明确拒绝并提示调整 offset，而不是把原对象换成一个壳。
      if (positive.triangleCount === 0 || negative.triangleCount === 0) {
        await disposeKernelMesh(positive.meshId)
        await disposeKernelMesh(negative.meshId)
        return fail(
          '切割平面没有穿过网格（一侧为空）；请调整 offset 让平面穿过实体。',
          'mesh-operation-failed',
        )
      }
      const positiveRead = await readAndDispose(positive.meshId)
      if (!positiveRead.ok) {
        await disposeKernelMesh(negative.meshId)
        return positiveRead
      }
      const negativeRead = await readAndDispose(negative.meshId)
      if (!negativeRead.ok) return negativeRead
      const record = records.get(objectId)
      pendingEdit = {
        objectId,
        op: 'split',
        options: normalized.payload,
        info: positive,
        stats,
        encoded: positiveRead.encoded,
        mesh: positiveRead.mesh,
        parts: [
          { info: positive, stats, encoded: positiveRead.encoded, mesh: positiveRead.mesh },
          { info: negative, stats, encoded: negativeRead.encoded, mesh: negativeRead.mesh },
        ],
        definitionHash: signature,
        sources: [{ objectId, signature }],
        beforeVertexCount: record?.info?.vertexCount,
        beforeTriangleCount: record?.info?.triangleCount,
      }
      emit()
      return {
        ok: true,
        preview: true,
        objectId,
        op: 'split',
        info: positive,
        stats,
        parts: pendingEdit.parts,
        vertexCount: positive.vertexCount + negative.vertexCount,
        triangleCount: positive.triangleCount + negative.triangleCount,
        beforeVertexCount: pendingEdit.beforeVertexCount,
        beforeTriangleCount: pendingEdit.beforeTriangleCount,
      }
    })
  }

  /** 预览修剪（平面/边界，不写文档）；应用时替换原对象（一条 undo）。 */
  function previewTrim(objectId, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const normalized = normalizeTrimRequest(options)
      if (!normalized.ok) return normalized
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const signature = meshDefinitionSignature(target.object)
      if (signature === null) {
        return fail(`网格 ${objectId} 缺少 positionsBase64 / indicesBase64。`, 'mesh-invalid-document')
      }
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const response = await requestJson(GEO_MESH_ENDPOINTS.trim, {
        payload: { meshId: kernel.meshId, ...normalized.payload },
      })
      if (!response.ok) return response
      const info = normalizeMeshInfo(response.payload.info)
      const stats = normalizeCombineStats(response.payload.stats)
      if (info === null || stats === null) {
        if (info !== null) await disposeKernelMesh(info.meshId)
        return fail('网格内核返回的修剪结果缺少 info/stats。', 'mesh-invalid-response')
      }
      return stageSingleResult(
        objectId,
        'trim',
        normalized.payload,
        info,
        stats,
        [{ objectId, signature }],
      )
    })
  }

  /** 预览合并（不写文档）；应用时创建一个新对象并删除全部输入（一条 undo）。 */
  function previewJoin(objectIds, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const normalized = normalizeJoinIds(objectIds)
      if (normalized.ok !== true) return normalized
      const source = options === undefined || options === null ? {} : options
      if (!isRecord(source)) return fail('合并参数必须是对象。', 'mesh-invalid-parameter')
      const payload = {}
      const tolerance = source.tolerance
      if (tolerance !== undefined && tolerance !== null) {
        if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0) {
          return fail('tolerance 必须是非负有限数（米）。', 'mesh-invalid-parameter', {
            field: 'tolerance',
          })
        }
        payload.tolerance = tolerance
      }
      const sources = []
      const kernelIds = []
      let beforeVertexCount = 0
      let beforeTriangleCount = 0
      for (const objectId of normalized.ids) {
        const target = meshObjectOf(required.document, objectId)
        if (target.error !== undefined) return target.error
        const signature = meshDefinitionSignature(target.object)
        if (signature === null) {
          return fail(`网格 ${objectId} 缺少 positionsBase64 / indicesBase64。`, 'mesh-invalid-document')
        }
        const kernel = await ensureObjectInDocument(required.document, target.object)
        if (!kernel.ok) return kernel
        sources.push({ objectId, signature })
        kernelIds.push(kernel.meshId)
        if (Number.isFinite(target.object.vertexCount)) beforeVertexCount += target.object.vertexCount
        if (Number.isFinite(target.object.triangleCount)) {
          beforeTriangleCount += target.object.triangleCount
        }
      }
      const response = await requestJson(GEO_MESH_ENDPOINTS.join, {
        payload: { meshIds: kernelIds, ...payload },
      })
      if (!response.ok) return response
      const info = normalizeMeshInfo(response.payload.info)
      const stats = normalizeCombineStats(response.payload.stats)
      if (info === null || stats === null) {
        if (info !== null) await disposeKernelMesh(info.meshId)
        return fail('网格内核返回的合并结果缺少 info/stats。', 'mesh-invalid-response')
      }
      const staged = await stageSingleResult(
        normalized.ids[0],
        'join',
        { ...payload, objectIds: normalized.ids },
        info,
        stats,
        sources,
      )
      if (staged.ok !== true) return staged
      pendingEdit.objectIds = normalized.ids
      pendingEdit.beforeVertexCount = beforeVertexCount
      pendingEdit.beforeTriangleCount = beforeTriangleCount
      emit()
      return {
        ...staged,
        objectIds: normalized.ids,
        beforeVertexCount,
        beforeTriangleCount,
      }
    })
  }

  /**
   * 提取边界/特征线并**创建曲线对象**（M3/P250）。
   *
   * 一条 undo：所有折线走 `createBatch` 一次写入；没有可提取的边时零写入并
   * 报 `mesh-no-edges`，不创建空对象。
   */
  function extractEdgesToDocument(objectId, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const source = options === undefined || options === null ? {} : options
      if (!isRecord(source)) return fail('边线提取参数必须是对象。', 'mesh-invalid-parameter')
      const payload = {}
      for (const key of ['boundary', 'feature']) {
        const value = source[key]
        if (value === undefined || value === null) continue
        if (typeof value !== 'boolean') {
          return fail(`${key} 必须是布尔值。`, 'mesh-invalid-parameter', { field: key })
        }
        payload[key] = value
      }
      if (payload.boundary === false && payload.feature === false) {
        return fail('boundary 与 feature 至少一个为 true。', 'mesh-invalid-parameter', {
          field: 'boundary',
        })
      }
      const angleDeg = source.angleDeg
      if (angleDeg !== undefined && angleDeg !== null) {
        if (
          typeof angleDeg !== 'number' ||
          !Number.isFinite(angleDeg) ||
          angleDeg <= 0 ||
          angleDeg > 180
        ) {
          return fail('angleDeg 必须在 (0,180] 度内。', 'mesh-invalid-parameter', {
            field: 'angleDeg',
          })
        }
        payload.angleDeg = angleDeg
      }
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const response = await requestJson(GEO_MESH_ENDPOINTS.extractEdges, {
        payload: { meshId: kernel.meshId, ...payload },
      })
      if (!response.ok) return response
      const extraction = normalizeEdgeExtraction(response.payload.edges)
      if (extraction === null) {
        return fail('网格内核返回的边线结果无法识别。', 'mesh-invalid-response')
      }
      const lines = extraction.lines.filter(
        (line) => (line.closed ? line.points.length >= 3 : line.points.length >= 2),
      )
      if (lines.length === 0) {
        return fail(
          `网格 ${objectId} 没有可提取的边界/特征边（边界边 ${extraction.boundaryEdges}、` +
            `特征边 ${extraction.featureEdges}）。`,
          'mesh-no-edges',
        )
      }
      const bound = requireGeoSession()
      if (bound.error !== undefined) return bound.error
      const specs = lines.map((line) =>
        curveCreateSpec({
          kind: 'polyline',
          vertices: line.points.map((point) => [point[0], point[1], point[2]]),
          closed: line.closed,
        }),
      )
      const created = await bound.session.createBatch(specs)
      if (!created.ok) return created
      if (Array.isArray(created.ids) && created.ids.length > 0) {
        bound.session.select(created.ids[0])
      }
      return {
        ok: true,
        objectId,
        ids: created.ids,
        boundaryEdges: extraction.boundaryEdges,
        featureEdges: extraction.featureEdges,
        created: lines.length,
        closed: lines.filter((line) => line.closed).length,
        lines: lines.map((line) => ({
          kind: line.kind,
          closed: line.closed,
          pointCount: line.points.length,
        })),
      }
    })
  }

  /**
   * M1 编辑公共路径：参数校验 → 建内核网格 → 调编辑端点 → read/dispose。
   *
   * `preview=true` 只把结果读回内存并登记为待应用预览，**不写文档**；否则直接
   * `POST /api/geo/update` 替换原对象（一条 undo）。两种情况失败都零写入：
   * 预览失败不产生 pending，写入失败服务端整批回滚。
   */
  async function editCore(document, objectId, op, options, preview) {
    if (!MESH_EDIT_OPS.includes(op) || op === 'boundary') {
      return fail(`未知网格编辑操作「${String(op)}」。`, 'mesh-invalid-parameter')
    }
    const normalized = normalizeEditRequest(op, options)
    if (!normalized.ok) return normalized
    const target = meshObjectOf(document, objectId)
    if (target.error !== undefined) return target.error
    const signature = meshDefinitionSignature(target.object)
    if (signature === null) {
      return fail(`网格 ${objectId} 缺少 positionsBase64 / indicesBase64。`, 'mesh-invalid-document')
    }
    const beforeVertexCount = Number.isFinite(target.object.vertexCount)
      ? target.object.vertexCount
      : undefined
    const beforeTriangleCount = Number.isFinite(target.object.triangleCount)
      ? target.object.triangleCount
      : undefined
    const kernel = await ensureObjectInDocument(document, target.object)
    if (!kernel.ok) return kernel

    const response = await requestJson(EDIT_ENDPOINTS[op], {
      payload: { meshId: kernel.meshId, ...normalized.payload },
    })
    if (!response.ok) return response
    const info = normalizeMeshInfo(response.payload.info)
    const stats = normalizeEditStats(response.payload.stats)
    if (info === null || stats === null) {
      if (info !== null) await disposeKernelMesh(info.meshId)
      return fail('网格内核返回的编辑结果缺少 info/stats。', 'mesh-invalid-response')
    }
    // P288：四边重网格额外带 quad 拓扑（base64）与质量报告；缺 quad 视为坏响应，
    // 否则写进文档的只有三角化显示网格、四边拓扑会“静默丢失”。
    const quad = op === 'quadremesh' ? normalizeMeshQuad(response.payload.quad) : null
    const quality = op === 'quadremesh' ? normalizeQuadQuality(response.payload.quality) : null
    if (op === 'quadremesh' && quad === null) {
      await disposeKernelMesh(info.meshId)
      return fail(
        '四边重网格结果缺少 quad 拓扑元数据（faceOffsetsBase64 / faceVerticesBase64）。',
        'mesh-invalid-response',
      )
    }
    const read = await readAndDispose(info.meshId)
    if (!read.ok) return read

    const counts = {
      beforeVertexCount,
      beforeTriangleCount,
      vertexCount: info.vertexCount,
      triangleCount: info.triangleCount,
    }
    if (preview) {
      pendingEdit = {
        objectId,
        op,
        options: normalized.payload,
        info,
        stats,
        quad,
        quality,
        encoded: read.encoded,
        mesh: read.mesh,
        parts: [{ info, stats, quad, quality, encoded: read.encoded, mesh: read.mesh }],
        definitionHash: signature,
        beforeVertexCount,
        beforeTriangleCount,
      }
      emit()
      return {
        ok: true,
        preview: true,
        objectId,
        op,
        info,
        stats,
        quad,
        quality,
        mesh: read.mesh,
        ...counts,
      }
    }

    const bound = requireGeoSession()
    if (bound.error !== undefined) return bound.error
    const writePayload = encodedPayload(read.encoded)
    if (quad !== null) writePayload.quad = quad
    const updated = await bound.session.update(objectId, writePayload)
    if (!updated.ok) return updated
    bound.session.select(objectId)
    return {
      ok: true,
      id: objectId,
      op,
      info,
      stats,
      quad,
      quality,
      measure: measureFromInfo(info),
      ...counts,
    }
  }

  /**
   * 预览一次编辑（不写文档）。
   *
   * 命令层先预览、把统计与结果几何给视口/提示行看，用户确认后 `applyEdit`。
   * 同一时刻只保留一个预览；新预览覆盖旧的。
   */
  function previewEdit(objectId, op, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      return editCore(required.document, objectId, op, options, true)
    })
  }

  /** 直接执行一次编辑并写文档（预览确认外的程序化入口：AI/验收/脚本）。 */
  function editObject(objectId, op, options) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      return editCore(required.document, objectId, op, options, false)
    })
  }

  /**
   * 应用待确认的预览：把预览时读回的编码直接写进文档（不再请求内核）。
   *
   * 写前复核 `definitionHash`：预览后文档几何若被别的入口改过，拒绝应用并清空
   * pending，提示重新预览——不能把过期预览覆盖到新几何上。
   */
  function applyEdit(objectId) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      if (pendingEdit === null) {
        return fail('没有待应用的网格编辑预览；先运行预览命令。', 'mesh-no-preview')
      }
      const applied = pendingEdit
      if (applied.op === 'join') {
        const targets = Array.isArray(applied.objectIds) ? applied.objectIds : []
        if (!targets.includes(objectId)) {
          return fail(
            `当前预览属于 ${targets.join('、')}，不是 ${objectId}。`,
            'mesh-preview-mismatch',
          )
        }
      } else if (applied.objectId !== objectId) {
        return fail(
          `当前预览属于 ${applied.objectId}，不是 ${objectId}。`,
          'mesh-preview-mismatch',
        )
      }
      // 预览后任何输入几何被别处改过都拒绝应用：不能把过期结果覆盖到新几何上。
      const sources = Array.isArray(applied.sources)
        ? applied.sources
        : [{ objectId: applied.objectId, signature: applied.definitionHash }]
      for (const source of sources) {
        const target = meshObjectOf(required.document, source.objectId)
        if (target.error !== undefined) {
          clearPendingEdit()
          return fail(`预览后网格 ${source.objectId} 已不存在，请重新预览。`, 'mesh-preview-stale')
        }
        if (meshDefinitionSignature(target.object) !== source.signature) {
          clearPendingEdit()
          return fail('网格几何在预览后已变化，请重新预览。', 'mesh-preview-stale')
        }
      }
      const bound = requireGeoSession()
      if (bound.error !== undefined) return bound.error
      const parts = Array.isArray(applied.parts) ? applied.parts : []
      const firstPart = parts[0]
      if (firstPart === undefined) {
        clearPendingEdit()
        return fail('预览缺少结果几何，请重新预览。', 'mesh-preview-stale')
      }
      const beforeVertexCount = Number.isFinite(applied.beforeVertexCount)
        ? applied.beforeVertexCount
        : undefined
      const beforeTriangleCount = Number.isFinite(applied.beforeTriangleCount)
        ? applied.beforeTriangleCount
        : undefined

      if (applied.op === 'split' || applied.op === 'join' || applied.op === 'boolean') {
        // 两个新对象之间没有引用关系；用一条脚本事务 create + delete，保证
        // 「预览 → 应用」只占一条 undo。
        const creates = parts.map((part) => ({
          kind: 'mesh',
          ...encodedPayload(part.encoded),
        }))
        const deleteIds =
          applied.op === 'join' && Array.isArray(applied.objectIds)
            ? [...applied.objectIds]
            : applied.op === 'boolean'
              ? applied.keepInput === false && Array.isArray(applied.objectIds)
                ? [...applied.objectIds]
                : []
              : [applied.objectId]
        const actions =
          deleteIds.length === 0
            ? [{ op: 'create', objects: creates }]
            : [
                { op: 'create', objects: creates },
                { op: 'delete', ids: deleteIds },
              ]
        const scripted = await bound.session.script(actions)
        if (!scripted.ok) return scripted
        const ids = Array.isArray(scripted.ids) ? scripted.ids : []
        pendingEdit = null
        emit()
        if (ids.length > 0) bound.session.select(ids[0])
        return {
          ok: true,
          applied: true,
          id: ids[0] ?? applied.objectId,
          ids,
          op: applied.op,
          info: firstPart.info,
          parts: parts.map((part) => part.info),
          stats: applied.stats,
          measure: measureFromInfo(firstPart.info),
          beforeVertexCount,
          beforeTriangleCount,
          vertexCount: parts.reduce(
            (total, part) => total + (part.info?.vertexCount ?? 0),
            0,
          ),
          triangleCount: parts.reduce(
            (total, part) => total + (part.info?.triangleCount ?? 0),
            0,
          ),
        }
      }

      const writePayload = encodedPayload(firstPart.encoded)
      let poly = null
      if (firstPart.quad !== undefined && firstPart.quad !== null) {
        writePayload.quad = firstPart.quad
        poly = upgradeQuadToSchemaPoly(firstPart.quad, firstPart.mesh)
        if (poly !== null) writePayload.poly = poly
      }
      const updated = await bound.session.update(objectId, writePayload)
      if (!updated.ok) return updated
      const quality = applied.quality ?? firstPart.quality ?? null
      pendingEdit = null
      emit()
      bound.session.select(objectId)
      return {
        ok: true,
        applied: true,
        id: objectId,
        op: applied.op,
        info: firstPart.info,
        stats: applied.stats,
        quad: firstPart.quad ?? null,
        poly,
        quality,
        measure: measureFromInfo(firstPart.info),
        beforeVertexCount,
        beforeTriangleCount,
        vertexCount: firstPart.info.vertexCount,
        triangleCount: firstPart.info.triangleCount,
      }
    })
  }

  /** 清空待应用预览（命令取消 / Esc / 换文档）。 */
  function clearEdit() {
    return queue(async () => ({ ok: true, cleared: clearPendingEdit() }))
  }

  /**
   * 只读提取边界边/边界环（M1）。
   *
   * 不产生新网格、不写文档；命令层用它高亮边界并报告环数，面板的
   * “边界边/非流形边”点击仍走客户端拓扑（零请求）。
   */
  function boundaryObject(objectId) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const response = await requestJson(GEO_MESH_ENDPOINTS.boundary, {
        payload: { meshId: kernel.meshId },
      })
      if (!response.ok) return response
      const boundary = normalizeBoundary(response.payload.boundary)
      if (boundary === null) {
        return fail('网格内核返回的边界结果无法识别。', 'mesh-invalid-response')
      }
      return { ok: true, objectId, boundary, meshId: kernel.meshId }
    })
  }

  /** 便捷入口：一次直接应用，不经过预览（测试/脚本/AI 工具使用）。 */
  function weldObject(objectId, options) {
    return editObject(objectId, 'weld', options)
  }

  function unweldObject(objectId, options) {
    return editObject(objectId, 'unweld', options)
  }

  function cleanupObject(objectId) {
    return editObject(objectId, 'cleanup', {})
  }

  function normalsObject(objectId, mode) {
    return editObject(objectId, 'normals', { mode })
  }

  function fillHolesObject(objectId, options) {
    return editObject(objectId, 'fillHoles', options)
  }

  /**
   * 内核测量：结果缓存在记录里（面板读 measure，命令发通知）。
   */
  function measureObject(objectId) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const result = await requestJson(GEO_MESH_ENDPOINTS.measure, {
        payload: { meshId: kernel.meshId },
      })
      if (!result.ok) return result
      const measure = normalizeMeasure(result.payload.measure)
      if (measure === null) {
        return fail('网格内核返回的测量结果无法识别。', 'mesh-invalid-response')
      }
      const record = records.get(objectId)
      if (record !== undefined) {
        record.measure = measure
        emit()
      }
      return { ok: true, measure, meshId: kernel.meshId }
    })
  }

  /**
   * 只读分析（M5/P253）：曲率 / 拔模角 / 统计 / 边界与非流形边。
   *
   * 与编辑接口分开（不产新 meshId、不写文档、不占 undo）：结果缓存在记录里，
   * 面板读 `getInfo(id).analysis`，视口由命令层单独画覆盖层。参数在**零请求**时
   * 先校验，坏参数不会先打内核。
   */
  function analyzeObject(objectId, request) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const normalized = normalizeAnalysisRequest(request)
      if (normalized.ok !== true) return normalized
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const response = await requestJson(GEO_MESH_ENDPOINTS.analyze, {
        payload: { meshId: kernel.meshId, ...normalized.payload },
      })
      if (!response.ok) return response
      const analysis = normalizeAnalysis(response.payload.analysis)
      if (analysis === null) {
        return fail('网格内核返回的分析结果无法识别。', 'mesh-invalid-response')
      }
      const record = records.get(objectId)
      if (record !== undefined) {
        record.analysis = analysis
        emit()
      }
      return { ok: true, objectId, analysis, meshId: kernel.meshId }
    })
  }

  /** 内核导出：返回 base64 字节与建议文件名；下载/Blob 由调用方做。 */
  function exportObject(objectId, format) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      if (!EXPORT_FORMATS.includes(format)) {
        return fail(
          `不支持的网格格式：${String(format)}；可选 obj / stl / ply。`,
          'mesh-unsupported-format',
        )
      }
      const target = meshObjectOf(required.document, objectId)
      if (target.error !== undefined) return target.error
      const kernel = await ensureObjectInDocument(required.document, target.object)
      if (!kernel.ok) return kernel
      const result = await requestJson(GEO_MESH_ENDPOINTS.export, {
        payload: { meshId: kernel.meshId, format },
      })
      if (!result.ok) return result
      const filename =
        typeof result.payload.filename === 'string' && result.payload.filename !== ''
          ? result.payload.filename
          : `${objectId}.${format}`
      if (typeof result.payload.bytesBase64 !== 'string') {
        return fail('网格内核返回的导出结果缺少 bytesBase64。', 'mesh-invalid-response')
      }
      return { ok: true, filename, bytesBase64: result.payload.bytesBase64, format }
    })
  }

  /**
   * 导入交换文件并写文档：`/api/mesh/import` → read → `POST /api/geo/objects`。
   *
   * 输入是 `{name, dataBase64}`（`index.js` 用隐藏 file input 读出来）。格式由
   * 扩展名决定；不认识的扩展名在客户端就拒绝（零请求），错误文案说清支持范围。
   */
  function importFileToDocument(file) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const name = typeof file?.name === 'string' ? file.name : ''
      const format = meshFormatFromFilename(name)
      if (format === undefined) {
        return fail(
          `不支持的网格文件「${name === '' ? '（未命名）' : name}」；` +
            '只支持 .obj / .stl / .ply。',
          'mesh-unsupported-format',
        )
      }
      if (typeof file?.dataBase64 !== 'string' || file.dataBase64 === '') {
        return fail(`读取网格文件「${name}」失败：内容为空或不是 base64。`, 'mesh-invalid-parameter')
      }
      const imported = await requestJson(GEO_MESH_ENDPOINTS.import, {
        payload: { format, bytesBase64: file.dataBase64 },
      })
      if (!imported.ok) return imported
      const info = normalizeMeshInfo(imported.payload.info)
      if (info === null) {
        return fail('网格内核返回的导入结果缺少 meshId。', 'mesh-invalid-response')
      }
      const read = await readAndDispose(info.meshId)
      if (!read.ok) return read
      return writeDocumentMesh(encodedPayload(read.encoded), info, {
        measure: measureFromInfo(info),
        format,
        name,
      })
    })
  }

  /**
   * 与文档对账：删除/换文档/几何变化的对象，释放其内核网格。
   *
   * 不预热：视口画文档里的 base64 几何，内核只在用户真的做操作时建。
   * 同一份文档引用（只有选择变化）直接命中上次结果，不重复算签名。
   */
  async function run(document) {
    lastDocument = document
    if (released) return fail('网格内核会话已释放。', 'mesh-released')
    // 预览只对"当时那份几何"有效：对象被删/几何被改，立刻清掉，避免过期预览
    // 在用户确认时覆盖新几何（applyEdit 还会再校验一次签名，双保险）。
    if (pendingEdit !== null) {
      const sources = Array.isArray(pendingEdit.sources)
        ? pendingEdit.sources
        : [{ objectId: pendingEdit.objectId, signature: pendingEdit.definitionHash }]
      for (const source of sources) {
        const previewed = findObject(document, source.objectId)
        if (
          previewed === undefined ||
          previewed.kind !== 'mesh' ||
          meshDefinitionSignature(previewed) !== source.signature
        ) {
          pendingEdit = null
          emit()
          break
        }
      }
    }
    if (document === lastSyncedDocument) return { ok: true, states: state() }
    lastSyncedDocument = document
    const objects = isArchDocument(document)
      ? document.objects.filter((object) => object?.kind === 'mesh')
      : []
    const targets = new Map(objects.map((object) => [object.id, object]))
    for (const [objectId, record] of [...records]) {
      const object = targets.get(objectId)
      const signature = object === undefined ? null : meshDefinitionSignature(object)
      if (object !== undefined && signature !== null && signature === record.definitionHash) continue
      records.delete(objectId)
      emit()
      await releaseRecord(record)
    }
    return { ok: true, states: state() }
  }

  function sync(document) {
    return queue(() => run(document))
  }

  /** 失败重试：清掉错误记录的签名，按最近一次文档重新建。 */
  function retry() {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      for (const record of [...records.values()]) {
        if (record.error === null) continue
        const object = findObject(required.document, record.objectId)
        if (object === undefined || object.kind !== 'mesh') continue
        record.definitionHash = null
        await ensureObjectInDocument(required.document, object)
      }
      return { ok: true, states: state() }
    })
  }

  /** 释放全部内核网格（删除全部对象/插件卸载/换文档）。 */
  async function disposeAll() {
    const pending = [...records.values()]
    records.clear()
    emit()
    for (const record of pending) await releaseRecord(record)
    return { ok: true, disposed: pending.length }
  }

  /** 结束会话：不再接受操作；监听者清空（内核网格由 disposeAll 先行释放）。 */
  function release() {
    released = true
    pendingEdit = null
    listeners.clear()
    records.clear()
    lastSyncedDocument = null
  }

  return {
    subscribe,
    state,
    getInfo,
    getMeasure,
    ensureObject,
    sync,
    retry,
    booleanMeshes,
    booleanToDocument,
    previewBoolean,
    previewSplit,
    previewTrim,
    previewJoin,
    extractEdgesToDocument,
    simplifyToDocument,
    remeshObject,
    repairToDocument,
    previewRepair,
    previewEdit,
    applyEdit,
    clearEdit,
    editObject,
    weldObject,
    unweldObject,
    cleanupObject,
    normalsObject,
    fillHolesObject,
    boundaryObject,
    analyzeObject,
    pendingEdit: pendingEditState,
    getPreviewMesh,
    getPreviewMeshes,
    measureObject,
    exportObject,
    importFileToDocument,
    disposeAll,
    release,
    endpoints: GEO_MESH_ENDPOINTS,
  }
}
