/**
 * 三维内核（`/api/solid/*`）的**客户端契约纯函数**。
 *
 * 这个文件不 import three、不碰 DOM：请求体构造、响应校验/归一化、状态文案
 * 都在这里，因此可以在 Node 里直接测（`client/test/*.test.js`）。
 * 内核本身由 P8.0 实现（ADR-0054）；**响应字段缺失/畸形时只返回可读原因，
 * 不抛异常**——视口宁可不画一块坏网格，也不能让整个面板炸掉。
 *
 * ## 请求体（本客户端对 P8.0 的调用口径）
 *
 * | 端点 | 请求体 |
 * |---|---|
 * | `POST /api/solid/create` | `{ kind: 'box' \| 'cylinder', size: [...], position: [...] }` |
 * | `POST /api/solid/boolean` | `{ op, a, b }` |
 * | `POST /api/solid/tessellate` | `{ bodyId, chord?, angle? }` |
 * | `POST /api/solid/dispose` | `{ bodyId }` |
 *
 * 尺寸以**米**为单位（文档层 SI，ADR-0017）；box 的 `size` 是 `[dx,dy,dz]`，
 * cylinder 是 `[radius,height]`（P8.0 kernel 契约）。`position` 是新体中心 `[x,y,z]`（米），用于让多个
 * 新建体不重叠——视口仍只画内核返回的网格，不在客户端"补"或"摆"几何。
 *
 * 导入/导出 STEP 的端点（`/api/solid/import`、`/api/solid/export`）不在
 * P8.0 已给出的最小契约里，是**本 UI 先接的下一步口径**：内核未提供时命令
 * 如实显示服务端原文 / 404，不假装成功。
 */

import { t } from './i18n.js'

/** `/api/solid/*` 端点（唯一来源；测试与命令都从这里取）。 */
export const SOLID_ENDPOINTS = Object.freeze({
  status: '/api/solid/status',
  create: '/api/solid/create',
  boolean: '/api/solid/boolean',
  transform: '/api/solid/transform',
  tessellate: '/api/solid/tessellate',
  dispose: '/api/solid/dispose',
  importStep: '/api/solid/import',
  exportStep: '/api/solid/export',
})

/** 立方体尺寸：1 m × 1 m × 1 m（命令「立方体 1m」）。 */
export const BOX_SIZE = Object.freeze([1, 1, 1])

/** 圆柱尺寸：⌀1 m × 高 1 m（命令「圆柱 ⌀1m×1m」）。 */
export const CYLINDER_SIZE = Object.freeze([0.5, 1])

/**
 * 新体的初始位置：沿 X 轴排开，避免多个新建立方体完全重叠（重叠后
 * 颜色区分与 fit 都失去意义）。第一个体仍在原点。
 */
export function positionForIndex(index) {
  const safe = Number.isInteger(index) && index >= 0 ? index : 0
  return [safe * 1.5, 0, 0]
}

/**
 * 构造 `POST /api/solid/create` 的请求体。
 *
 * @param {'box'|'cylinder'} kind
 * @param {number} [index] 当前已有体数（决定初始位置）
 * @returns {{kind:string,size:number[],position:number[]}}
 */
export function createBodyPayload(kind, index = 0) {
  if (kind === 'box') {
    return { kind, size: [...BOX_SIZE], position: positionForIndex(index) }
  }
  if (kind === 'cylinder') {
    return { kind, size: [...CYLINDER_SIZE], position: positionForIndex(index) }
  }
  throw new Error(`未知实体类型：${String(kind)}`)
}

/** 构造布尔请求体（本 UI 暂无按钮；留给拾取/后续命令与测试）。 */
export function buildBooleanPayload(op, a, b) {
  return { op, a, b }
}

/** 构造网格化请求体；`chord` / `angle` 只在显式给出时发送。 */
export function buildTessellatePayload(bodyId, options = {}) {
  return {
    bodyId,
    ...(Number.isFinite(options.chord) ? { chord: options.chord } : {}),
    ...(Number.isFinite(options.angle) ? { angle: options.angle } : {}),
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isFiniteArray(value) {
  return Array.isArray(value) && value.every((item) => finiteNumber(item) !== undefined)
}

/**
 * 从 `{ok:false,error:{code,message}}`（或字符串 error）取可读原因。
 *
 * 服务端 message 是**原文**：调用方原样显示，不改写成"操作失败"。
 */
export function describeHttpFailure(status, payload) {
  let code = ''
  let message = ''
  if (isRecord(payload)) {
    const error = payload.error
    if (typeof error === 'string') {
      message = error
    } else if (isRecord(error)) {
      if (typeof error.code === 'string') code = error.code
      if (typeof error.message === 'string') message = error.message
    }
  }
  if (message.trim() === '') {
    message =
      status === 503
        ? t('cad3d.kernel.n-3d-kernel-not-ready-http-503')
        : status === 404
          ? t('cad3d.kernel.n-3d-kernel-endpoint-not-found-http-404-the')
          : t('cad3d.kernel.n-3d-kernel-request-failed-http-p0', { p0: status })
  }
  if (code.trim() === '') code = status === 503 ? 'solid-kernel-not-ready' : `http-${status}`
  return { ok: false, code, status, message }
}

/** `{ok:false,...}` 的响应（HTTP 200 但业务失败）也走同一套原因提取。 */
function describePayloadFailure(payload) {
  return describeHttpFailure(200, payload)
}

function invalid(reason) {
  return { ok: false, code: 'invalid-tessellation', message: reason }
}

/**
 * 归一化边线。
 *
 * 内核可能给三种形态（尚未在 P8.0 契约里固定）：
 *  - 扁平坐标数组（每 6 个数 = 一条线段）；
 *  - 点数组（每两个点成一段）；
 *  - 线段数组（每项 6 个数或两个点）。
 *
 * 认不出时返回 null（不画边线），**不**让整块网格失败。
 *
 * @returns {Float32Array|null}
 */
export function normalizeEdges(edges) {
  if (!Array.isArray(edges) || edges.length === 0) return null
  if (isFiniteArray(edges)) {
    return edges.length % 6 === 0 ? Float32Array.from(edges) : null
  }
  const flat = []
  for (const item of edges) {
    if (!Array.isArray(item)) return null
    if (isFiniteArray(item) && item.length % 3 === 0) {
      flat.push(...item)
    } else {
      return null
    }
  }
  return flat.length >= 6 && flat.length % 6 === 0 ? Float32Array.from(flat) : null
}

/**
 * 校验并归一化 `POST /api/solid/tessellate` 的响应。
 *
 * @param {unknown} payload
 * @returns {{ok:true, mesh:{positions:Float32Array,normals:Float32Array|null,indices:Uint32Array|null,edges:Float32Array|null}, faceCount:number|null, triangleCount:number}} | {ok:false,code:string,message:string}
 */
export function normalizeTessellation(payload) {
  if (!isRecord(payload)) return invalid(t('cad3d.kernel.mesh-response-is-not-an-object'))
  if (payload.ok !== true) return { ...describePayloadFailure(payload), code: 'tessellation-failed' }
  const mesh = payload.mesh
  if (!isRecord(mesh)) return invalid(t('cad3d.kernel.mesh-response-is-missing-mesh'))
  if (!isFiniteArray(mesh.positions)) return invalid(t('cad3d.kernel.mesh-positions-is-not-an-array-of-finite-numbers'))
  if (mesh.positions.length < 9 || mesh.positions.length % 3 !== 0) {
    return invalid(t('cad3d.kernel.mesh-positions-length-p0-is-not-a-triple-array', { p0: mesh.positions.length }))
  }
  const vertexCount = mesh.positions.length / 3

  let normals = null
  // `null` 与"缺字段"同义：内核可能显式返回 null（没有法线时由客户端计算）。
  if (mesh.normals !== undefined && mesh.normals !== null) {
    if (!isFiniteArray(mesh.normals) || mesh.normals.length !== mesh.positions.length) {
      return invalid(t('cad3d.kernel.mesh-normals-length-does-not-match-positions'))
    }
    normals = Float32Array.from(mesh.normals)
  }

  let indices = null
  if (mesh.indices !== undefined && mesh.indices !== null) {
    if (
      !Array.isArray(mesh.indices) ||
      mesh.indices.length === 0 ||
      mesh.indices.length % 3 !== 0 ||
      mesh.indices.some(
        (item) => !Number.isInteger(item) || item < 0 || item >= vertexCount,
      )
    ) {
      return invalid(t('cad3d.kernel.mesh-indices-must-be-triangle-indices-within'))
    }
    indices = Uint32Array.from(mesh.indices)
  }

  const faceCount = finiteNumber(payload.faceCount) ?? null
  const triangleCount =
    finiteNumber(payload.triangleCount) ??
    (indices === null ? mesh.positions.length / 9 : indices.length / 3)

  // faceOfTriangle 是 shell 面选择的唯一依据（P181/M4），但它是可选字段：
  // 缺了只影响"点面"，不该让整块网格失败。长度/范围不符才判坏响应，
  // 以免把错位的面号当成用户点中的面。
  let faceOfTriangle = null
  if (mesh.faceOfTriangle !== undefined && mesh.faceOfTriangle !== null) {
    if (
      !Array.isArray(mesh.faceOfTriangle) ||
      mesh.faceOfTriangle.length !== triangleCount ||
      mesh.faceOfTriangle.some(
        (item) =>
          !Number.isInteger(item) ||
          item < 0 ||
          (faceCount !== null && item >= faceCount),
      )
    ) {
      return invalid(t('cad3d.kernel.mesh-faceoftriangle-must-provide-one-face-index'))
    }
    faceOfTriangle = Uint32Array.from(mesh.faceOfTriangle)
  }

  return {
    ok: true,
    mesh: {
      positions: Float32Array.from(mesh.positions),
      normals,
      indices,
      faceOfTriangle,
      edges: normalizeEdges(mesh.edges),
    },
    faceCount,
    triangleCount,
  }
}

/**
 * 归一化 status 响应里的 `bodies`。
 *
 * 契约只写了 `bodies`，没规定元素形态：这里接受数组（元素是 id 或对象）
 * 与纯数字（体数）。**没有 bodyId 的条目仍计入总数**，只是无法据此重拉网格。
 */
function normalizeBodies(input) {
  if (Array.isArray(input)) {
    const items = input.map((item, index) => {
      if (typeof item === 'string' || typeof item === 'number') {
        return { bodyId: item, volume: null, mass: null, index }
      }
      if (isRecord(item)) {
        const id = item.bodyId ?? item.id
        const bodyId =
          typeof id === 'string' || typeof id === 'number' ? id : null
        return {
          bodyId,
          volume: finiteNumber(item.volume) ?? null,
          mass: finiteNumber(item.mass) ?? null,
          index,
        }
      }
      return { bodyId: null, volume: null, mass: null, index }
    })
    return {
      count: input.length,
      ids: items.filter((item) => item.bodyId !== null).map((item) => item.bodyId),
      items,
    }
  }
  if (typeof input === 'number' && Number.isFinite(input) && input >= 0) {
    return { count: Math.floor(input), ids: [], items: [] }
  }
  if (isRecord(input)) {
    if (Array.isArray(input.items)) return normalizeBodies(input.items)
    const count = finiteNumber(input.count)
    if (count !== undefined && count >= 0) return { count: Math.floor(count), ids: [], items: [] }
  }
  return { count: 0, ids: [], items: [] }
}

/**
 * 归一化 `GET /api/solid/status`。
 *
 * @returns {{
 *   ready:boolean, message:string, code:string,
 *   version:string|null, heapBytes:number|null,
 *   bodyCount:number, bodyIds:(string|number)[], bodies:object[]
 * }}
 */
export function normalizeStatus(payload) {
  const base = {
    ready: false,
    message: '',
    code: '',
    version: null,
    heapBytes: null,
    bodyCount: 0,
    bodyIds: [],
    bodies: [],
    backend: null,
    features: [],
  }
  if (!isRecord(payload)) {
    return { ...base, code: 'invalid-status', message: t('cad3d.kernel.n-3d-kernel-status-response-is-not-an-object') }
  }
  if (payload.ok !== true) {
    const failure = describePayloadFailure(payload)
    return { ...base, code: failure.code, message: failure.message }
  }
  const bodies = normalizeBodies(payload.bodies)
  // P8.0 status 的 `bodies` 是**数量**，`bodyIds` 才是 id 列表（可选字段）。
  // 只按 `bodies` 归一化时，清空/验收拿不到内核里实际存在的 id。
  const explicitIds = Array.isArray(payload.bodyIds)
    ? payload.bodyIds.filter((id) => typeof id === 'string' || typeof id === 'number').map(String)
    : null
  const heapBytes =
    finiteNumber(isRecord(payload.memory) ? payload.memory.heapBytes : undefined) ??
    finiteNumber(payload.wasmBytes) ??
    null
  return {
    ready: true,
    message: '',
    code: '',
    version: typeof payload.version === 'string' ? payload.version : null,
    heapBytes,
    bodyCount: explicitIds === null ? bodies.count : explicitIds.length,
    bodyIds: explicitIds === null ? bodies.ids : explicitIds,
    bodies: bodies.items,
    backend: payload.backend === 'wasm' || payload.backend === 'native' ? payload.backend : null,
    features: normalizeCapabilityFeatures(payload.features),
  }
}

/**
 * 能力表视图归一化（`GET /api/solid/status` 的 `features`）。
 *
 * 只保留契约字段 `{feature, available, nativeOnly}`；坏项丢弃而不是伪造 true。
 * UI 用它明确告诉用户"哪些能力是 native-only / 当前后端不可用"，而不是让命令
 * 静默失败。
 */
function normalizeCapabilityFeatures(value) {
  if (!Array.isArray(value)) return []
  const features = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (typeof entry.feature !== 'string' || entry.feature === '') continue
    features.push({
      feature: entry.feature,
      available: entry.available === true,
      nativeOnly: entry.nativeOnly === true,
    })
  }
  return features
}

/**
 * 能力表的一句话说明（对话框/通知用）。
 *
 * 明确两层限制：
 *  - **native-only**：`trimHistory` / `untrim` / `surfaceControlNet` / `surfaceBlend`
 *    / `surfaceFillet` / `surfaceMatch` / `surfaceNetwork` / `brepFillet` /
 *    `brepBlend` / `brepUntrim` 在 wasm 后端恒不可用（能力表静态分类，不是
 *    "暂未实现"；P266 的面级 B-rep 三项同属这一类）；
 *  - **wasm 有限**：按曲线修剪要求闭合且共面的边界（内核用棱柱布尔实现）。
 *
 * 文档级 trim/join/untrim 不依赖内核 trimHistory/untrim：历史是文档对象，
 * 恢复是删除对象，所以这两个能力在 wasm 上仍可用。
 */
export function kernelCapabilitySummary(kernel) {
  const backend = kernel?.backend ?? 'unknown'
  const features = Array.isArray(kernel?.features) ? kernel.features : []
  const unavailableNativeOnly = features
    .filter((entry) => entry.nativeOnly === true && entry.available !== true)
    .map((entry) => entry.feature)
  const nativeOnlyText =
    unavailableNativeOnly.length > 0
      ? t('cad3d.kernel.p0-is-native-only-the-current-p1-backend-is', { p0: unavailableNativeOnly.join(' / '), p1: backend })
      : t('cad3d.kernel.native-only-capability-list-is-unavailable')
  return (
    t('cad3d.kernel.kernel-p0-trim-by-curve-requires-a-closed', { p0: backend }) +
    t('cad3d.kernel.p0-document-level-trim-join-restore-does-not', { p0: nativeOnlyText }) +
    t('cad3d.kernel.polygon-meshes-support-3-n-native-face-tables')
  )
}

/** 字节 → `12.3`（MB，一位小数）；未知时用 `—`。 */
export function formatMegabytes(bytes) {
  const value = finiteNumber(bytes)
  if (value === undefined || value < 0) return '—'
  return (value / 1024 / 1024).toFixed(1)
}

/**
 * 状态栏文案：「三维内核 · N 体 · X MB」；未就绪时「三维内核未就绪」。
 *
 * 未就绪**不显示 N=0**：那会被读成"内核可用、只是没有体"，与"内核没起来"
 * 是两件事。点状态项会重试 status（见插件 apply）。
 */
export function formatKernelStatusText(kernel) {
  if (kernel?.ready !== true) return t('cad3d.kernel.n-3d-kernel-not-ready')
  const count = Number.isInteger(kernel.bodyCount) && kernel.bodyCount >= 0 ? kernel.bodyCount : 0
  return t('cad3d.kernel.n-3d-kernel-p0-bodies-p1-mb', { p0: count, p1: formatMegabytes(kernel.heapBytes) })
}

/** 状态项颜色：未就绪时 muted；可用时让外壳用普通色。 */
export function kernelStatusTone(kernel) {
  return kernel?.ready === true ? undefined : 'muted'
}
