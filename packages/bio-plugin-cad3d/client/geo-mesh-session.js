/**
 * 网格内核会话（P176/M5b）：**文档网格 → 内核 meshId → 布尔/减面/修复/测量/导出**。
 *
 * ```
 * 文档（/api/geo/state）
 *   └─ 每个需内核操作的网格对象 ── POST /api/mesh                （建内核网格）
 *                                  POST /api/mesh/read           （取几何）
 *                                  POST /api/mesh/boolean        （a/b 两个 meshId）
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
  decodeMeshGeometry,
  encodeMeshGeometry,
  findObject,
  isArchDocument,
  meshDefinitionSignature,
} from './geo-model.js'

/** 网格内核端点（与 `examples/bio-demo-web` 的 M5a/M5b 路由一致）。 */
export const GEO_MESH_ENDPOINTS = Object.freeze({
  create: '/api/mesh',
  boolean: '/api/mesh/boolean',
  simplify: '/api/mesh/simplify',
  remesh: '/api/mesh/remesh',
  repair: '/api/mesh/repair',
  measure: '/api/mesh/measure',
  export: '/api/mesh/export',
  import: '/api/mesh/import',
  read: '/api/mesh/read',
  dispose: '/api/mesh/dispose',
})

const BOOLEAN_OPS = Object.freeze(['union', 'difference', 'intersection'])
const EXPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply'])
const IMPORT_FORMATS = Object.freeze(['obj', 'stl', 'ply'])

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
 * `/api/mesh/read` 的网格 JSON → 可写文档的 TypedArray。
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

/** 对外可见的状态（不含完整几何，避免调试钩子每帧序列化大数组）。 */
function publicRecord(record) {
  return {
    objectId: record.objectId,
    meshId: record.meshId,
    definitionHash: record.definitionHash,
    info: record.info,
    measure: record.measure,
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

  /**
   * 布尔并写入文档：结果为新网格对象（输入对象保留），成功后选中新对象。
   * a/b 的顺序由调用方按“对象列表顺序”给，会话不重排。
   */
  function booleanToDocument(aId, bId, op) {
    return queue(async () => {
      const required = requireDocument()
      if (required.error !== undefined) return required.error
      const core = await booleanCore(required.document, aId, bId, op)
      if (!core.ok) return core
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
      const warnings = normalizeRemeshWarnings(result.payload.warnings)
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
      if (normalized.payload.targetEdgeLength !== undefined) {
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

  /** 内核测量：结果缓存在记录里（面板读 measure，命令发通知）。 */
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
    simplifyToDocument,
    remeshObject,
    repairToDocument,
    measureObject,
    exportObject,
    importFileToDocument,
    disposeAll,
    release,
    endpoints: GEO_MESH_ENDPOINTS,
  }
}
