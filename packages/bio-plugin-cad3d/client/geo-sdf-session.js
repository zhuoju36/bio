/**
 * SDF 客户端会话（P245）：**只在当前页面里**维护 SDF 对象树、预览与转网格。
 *
 * 边界（用户已确认的取舍）：
 *  - SDF 树**不进入几何文档 schema**：没有 `/api/geo` 写入、没有 undo、刷新即丢。
 *    这样做的原因是文档 schema 一旦加 `sdf` 节点，就要同时改校验/序列化/撤销/
 *    AI 工具/3dm 交换；P245 先验证"UI 能搭树、能出预览、能落成网格对象"这条链路。
 *    后续接入文档时，把 `objects[].node` 换成文档字段即可，会话的公开方法不变；
 *  - **预览由服务端 SDF 内核生成**（ADR-0054 同一口径：wasm 在内核侧跑，浏览器
 *    只收网格）。浏览器不加载 libfive wasm，也不需要 COOP/COEP；
 *  - 转成网格对象走既有 `POST /api/geo/objects`（`kind:'mesh'`），从这一刻起它才
 *    是真正的文档对象：可选中、可撤销、可导出。转换不删除 SDF 树；
 *  - 失败原文（服务端 `sdf-*` 错误的 message/field）原样保留，不伪造几何。
 *
 * 本文件不 import three / DOM，可在 Node 里用 mock fetch 单测。
 */

import { encodeMeshGeometry } from './geo-model.js'
import {
  SDF_COMBINE_LABELS,
  SDF_DEFAULT_BOUNDS,
  SDF_DEFAULT_RESOLUTION,
  SDF_PRIMITIVE_LABELS,
  SDF_RESOLUTION_MAX,
  SDF_RESOLUTION_MIN,
  SDF_TRANSFORM_LABELS,
  parseSdfResolution,
  resolveSdfBounds,
  sdfCombineNode,
  sdfNodeBounds,
  sdfNodeStats,
  sdfNodeSummary,
  sdfPreviewKey,
  sdfPrimitiveNode,
  sdfTransformNode,
  validateSdfBounds,
} from './geo-sdf-model.js'

/** SDF 网格端点（与 `examples/bio-demo-web` 的 P245 路由一致）。 */
export const GEO_SDF_ENDPOINTS = Object.freeze({
  mesh: '/api/sdf/mesh',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function fail(message, code = 'sdf-request-failed', extra = {}) {
  return { ok: false, code, message, ...extra }
}

function cloneBounds(bounds) {
  return { min: [...bounds.min], max: [...bounds.max] }
}

/**
 * `/api/sdf/mesh` 的成功响应 → 可渲染/可编码的网格。
 *
 * 与 `bio-sdf` 的 `SdfMesh` 同口径，但只保留客户端用得到的字段：预览渲染要
 * positions/normals/indices，状态栏/通知要统计值。坏响应返回 `null`，由调用方
 * 折成 `sdf-invalid-response`，不让一条脏数据把整棵会话搞崩。
 */
function normalizeSdfMesh(payload) {
  if (!isRecord(payload)) return null
  const mesh = payload.mesh
  if (!isRecord(mesh)) return null
  if (!Array.isArray(mesh.positions) || !Array.isArray(mesh.indices)) return null
  if (mesh.positions.length === 0 || mesh.indices.length === 0) return null
  if (mesh.positions.length % 3 !== 0 || mesh.indices.length % 3 !== 0) return null
  const positions = Float32Array.from(mesh.positions)
  const indices = Uint32Array.from(mesh.indices)
  if (!positions.every((entry) => Number.isFinite(entry))) return null
  const vertexCount = positions.length / 3
  if (!indices.every((entry) => Number.isInteger(entry) && entry >= 0 && entry < vertexCount)) {
    return null
  }
  const result = { mesh: { positions, indices } }
  if (Array.isArray(mesh.normals) && mesh.normals.length === positions.length) {
    const normals = Float32Array.from(mesh.normals)
    if (normals.every((entry) => Number.isFinite(entry))) result.mesh.normals = normals
  }
  result.info = {
    vertexCount,
    triangleCount: indices.length / 3,
  }
  for (const key of ['cells', 'meshMs', 'minFeature', 'resolution', 'padding']) {
    if (Number.isFinite(payload[key])) result.info[key] = payload[key]
  }
  if (typeof payload.key === 'string' && payload.key !== '') result.info.key = payload.key
  if (typeof payload.cached === 'boolean') result.info.cached = payload.cached
  if (isRecord(payload.bounds)) {
    const min = Array.isArray(payload.bounds.min) ? payload.bounds.min : null
    const max = Array.isArray(payload.bounds.max) ? payload.bounds.max : null
    if (min !== null && max !== null) result.info.bounds = { min: [...min], max: [...max] }
  }
  return result
}

/**
 * 服务端响应 → 失败对象。
 *
 * 内核错误码（`sdf-invalid-tree` / `sdf-mesh-empty` / `sdf-mesh-timeout` /
 * `sdf-kernel-error`）以及 HTTP 边界码（`sdf-unavailable`）都保留原文；只在
 * 服务端没给 message 时补一句可操作的兜底。
 */
function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `sdf-http-${status}`
        : 'sdf-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? `SDF 内核暂时不可用（HTTP ${status}）。`
        : status > 0
          ? `SDF 请求失败（HTTP ${status}）。`
          : 'SDF 请求失败。'
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/**
 * 创建 SDF 客户端会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {object} [options.geoSession] 几何会话；只有"转为网格对象"需要
 * @param {(state:object)=>void} [options.onChange] 状态变化回调（测试/装配用）
 */
export function createGeoSdfSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const geoSession =
    options.geoSession !== null && typeof options.geoSession === 'object'
      ? options.geoSession
      : null
  const listeners = new Set()
  const onChanged = typeof options.onChange === 'function' ? options.onChange : null
  let counter = 0
  /** 串行化预览/转网格：连点按钮或"转网格时自动补预览"不能并发打同一棵树。 */
  let chain = Promise.resolve()

  const state = {
    /** SDF 树只在本会话里；`objects` 顺序即创建顺序。 */
    objects: [],
    /** 当前选中的 SDF 对象；预览/转网格都作用于它。 */
    selectedId: null,
    /** 目标最长轴 cell 数；改变后旧预览失效。 */
    resolution: SDF_DEFAULT_RESOLUTION,
    /** 无界树（单独平面等）的求解范围（米）。 */
    bounds: cloneBounds(SDF_DEFAULT_BOUNDS),
    /** 当前预览：`{objectId,key,mesh,info,bounds,resolution,at}`。 */
    preview: null,
    previewBusy: false,
    previewError: null,
    /** 串行队列之外的轻量状态：是否正在写文档。 */
    converting: false,
    /** 最近一次成功转换（历史，不随选择变化）。 */
    lastMesh: null,
    /** 单调递增的 revision：订阅方据此判断"树真的变了"。 */
    revision: 0,
  }

  function emit() {
    const snapshot = getState()
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] SDF 状态订阅失败', error)
      }
    }
    if (onChanged !== null) {
      try {
        onChanged(snapshot)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] SDF 状态回调失败', error)
      }
    }
  }

  function queue(task) {
    const run = chain.then(task, task)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function objectSummary(object) {
    return {
      id: object.id,
      name: object.name,
      node: object.node,
      summary: sdfNodeSummary(object.node),
      stats: sdfNodeStats(object.node),
      visible: object.visible !== false,
      createdAt: object.createdAt,
    }
  }

  function getState() {
    return {
      ...state,
      objects: state.objects.map(objectSummary),
      selectedId: state.selectedId,
    }
  }

  function selectedObject() {
    if (state.selectedId === null) return null
    return state.objects.find((object) => object.id === state.selectedId) ?? null
  }

  function findObject(id) {
    return state.objects.find((object) => object.id === id) ?? null
  }

  /** 任何树变化都让旧预览失效：不能拿上一棵树的结果冒充当前树。 */
  function invalidatePreview() {
    if (state.preview !== null) state.preview = null
    state.previewError = null
  }

  function createObject(label, node) {
    counter += 1
    const id = `sdf-${counter}`
    const object = {
      id,
      name: `${label} ${id}`,
      node,
      visible: true,
      createdAt: Date.now(),
    }
    state.objects = [...state.objects, object]
    state.selectedId = id
    invalidatePreview()
    state.revision += 1
    emit()
    return object
  }

  /**
   * 新增一个基元（作为独立 SDF 对象，不与当前树自动合并）。
   *
   * 为什么独立：自动 union 会让用户无法单独预览/删除某个基元；组合显式走
   * 「组合」组，两个源对象保留下来，符合"树是用户搭出来的"而不是黑盒堆积。
   */
  function addPrimitive(kind, params = {}) {
    const built = sdfPrimitiveNode(kind, params)
    if (built.ok !== true) return fail(built.message, 'sdf-invalid-parameter')
    const label = SDF_PRIMITIVE_LABELS[kind] ?? kind
    const object = createObject(label, built.node)
    return { ok: true, id: object.id, object: objectSummary(object) }
  }

  /** 用两个已有 SDF 对象组成新对象；源对象保留（可继续用于别的组合）。 */
  function addCombine(op, firstId, secondId, params = {}) {
    const first = findObject(firstId)
    if (first === null) return fail(`没有找到 SDF 对象 ${String(firstId)}。`, 'sdf-not-found')
    const second = findObject(secondId)
    if (second === null) return fail(`没有找到 SDF 对象 ${String(secondId)}。`, 'sdf-not-found')
    if (first.id === second.id) {
      return fail('组合的两个 SDF 对象不能是同一个。', 'sdf-invalid-parameter')
    }
    const built = sdfCombineNode(op, first.node, second.node, params)
    if (built.ok !== true) return fail(built.message, 'sdf-invalid-parameter')
    const label = SDF_COMBINE_LABELS[op] ?? op
    const object = createObject(label, built.node)
    return { ok: true, id: object.id, object: objectSummary(object) }
  }

  /**
   * 对指定 SDF 对象做一元变换：**替换该对象的根节点**（不是新建对象）。
   *
   * 变换是"同一棵树的根换掉一层"，替换比复制更符合用户预期（对象列表不会
   * 因为连续平移而膨胀）；旧节点被包在新节点里，没有丢失信息。
   */
  function applyTransform(op, id, params = {}) {
    const object = findObject(id)
    if (object === null) return fail(`没有找到 SDF 对象 ${String(id)}。`, 'sdf-not-found')
    const built = sdfTransformNode(op, object.node, params)
    if (built.ok !== true) return fail(built.message, 'sdf-invalid-parameter')
    state.objects = state.objects.map((entry) =>
      entry.id === object.id ? { ...entry, node: built.node } : entry,
    )
    invalidatePreview()
    state.revision += 1
    emit()
    const updated = findObject(object.id)
    return { ok: true, id: object.id, object: updated === null ? null : objectSummary(updated) }
  }

  /** 设置分辨率（会清掉旧预览，避免"数值变了但画面没变"）。 */
  function setResolution(value) {
    const parsed =
      typeof value === 'number' ? { ok: true, value } : parseSdfResolution(String(value ?? ''))
    if (parsed.ok !== true) return fail(parsed.message, 'sdf-invalid-parameter')
    if (!Number.isInteger(parsed.value) || parsed.value < SDF_RESOLUTION_MIN || parsed.value > SDF_RESOLUTION_MAX) {
      return fail(
        `分辨率必须是 ${SDF_RESOLUTION_MIN}–${SDF_RESOLUTION_MAX} 的整数。`,
        'sdf-invalid-parameter',
      )
    }
    if (parsed.value === state.resolution) return { ok: true, resolution: state.resolution }
    state.resolution = parsed.value
    invalidatePreview()
    state.revision += 1
    emit()
    return { ok: true, resolution: state.resolution }
  }

  /** 设置无界树的求解范围（有限树仍用自动推导的包围盒）。 */
  function setBounds(bounds) {
    const problem = validateSdfBounds(bounds)
    if (problem !== null) return fail(problem, 'sdf-invalid-parameter')
    state.bounds = cloneBounds(bounds)
    invalidatePreview()
    state.revision += 1
    emit()
    return { ok: true, bounds: cloneBounds(state.bounds) }
  }

  /** 选择当前 SDF 对象；换成别的对象时旧预览清掉（画面必须对应当前选择）。 */
  function select(id) {
    if (id === null || id === undefined || id === '') {
      if (state.selectedId === null) return { ok: true, selectedId: null }
      state.selectedId = null
      invalidatePreview()
      state.revision += 1
      emit()
      return { ok: true, selectedId: null }
    }
    if (typeof id !== 'string' || findObject(id) === null) {
      return fail(`没有找到 SDF 对象 ${String(id)}。`, 'sdf-not-found')
    }
    if (state.selectedId === id) return { ok: true, selectedId: id }
    state.selectedId = id
    invalidatePreview()
    state.revision += 1
    emit()
    return { ok: true, selectedId: id }
  }

  /**
   * 显示/隐藏一个 SDF 对象（树里的眼睛）。
   *
   * SDF 树只在客户端；隐藏只影响预览显示，不删除树、不写文档。隐藏当前
   * 选中对象时预览跟着消失（`state.preview` 保留，重新显示即可恢复）。
   */
  function setVisible(id, visible) {
    if (typeof id !== 'string' || id === '') {
      return fail('设置 SDF 可见性需要对象 id。', 'sdf-invalid-parameter')
    }
    const object = findObject(id)
    if (object === null) return fail(`没有找到 SDF 对象 ${id}。`, 'sdf-not-found')
    const next = visible === true
    if ((object.visible !== false) === next) return { ok: true, id, visible: next }
    state.objects = state.objects.map((entry) =>
      entry.id === id ? { ...entry, visible: next } : entry,
    )
    state.revision += 1
    emit()
    return { ok: true, id, visible: next }
  }

  /** 删除 SDF 对象（只动客户端会话，不碰文档；已转换的网格对象保留）。 */
  function remove(id) {
    if (typeof id !== 'string' || id === '') {
      return fail('删除 SDF 对象需要对象 id。', 'sdf-invalid-parameter')
    }
    const object = findObject(id)
    if (object === null) return fail(`没有找到 SDF 对象 ${id}。`, 'sdf-not-found')
    state.objects = state.objects.filter((entry) => entry.id !== id)
    if (state.preview !== null && state.preview.objectId === id) state.preview = null
    if (state.selectedId === id) {
      state.selectedId = state.objects.length > 0 ? state.objects[state.objects.length - 1].id : null
    }
    state.previewError = null
    state.revision += 1
    emit()
    return { ok: true, id }
  }

  /** 清空会话（新文档/卸载；已转换的文档网格不受影响）。 */
  function clear() {
    state.objects = []
    state.selectedId = null
    state.preview = null
    state.previewError = null
    state.lastMesh = null
    state.revision += 1
    emit()
    return { ok: true }
  }

  /** `fetch` 的薄封装：JSON 请求/响应，非 2xx 与 `{ok:false}` 都折成失败对象。 */
  async function requestJson(path, payload) {
    let response
    try {
      response = await fetchImpl(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch (error) {
      return fail(`SDF 请求失败：${messageOf(error)}`, 'sdf-request-failed')
    }
    let text = ''
    try {
      text = await response.text()
    } catch (error) {
      return fail(`SDF 响应读取失败：${messageOf(error)}`, 'sdf-request-failed')
    }
    let body = null
    if (text.trim() !== '') {
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
    }
    if (response.ok !== true) return failureFromResponse(response.status, body)
    if (isRecord(body) && body.ok === false) return failureFromResponse(response.status, body)
    return { ok: true, payload: body }
  }

  /**
   * 对指定对象请求预览（调用方已保证串行）。
   *
   * 预览的包围盒是**内容包围盒**（无界树退回求解范围）；内核自己再补 padding。
   */
  async function requestPreviewLocked(object) {
    const bounds = cloneBounds(resolveSdfBounds(object.node, state.bounds))
    const resolution = state.resolution
    const key = sdfPreviewKey(object.node, bounds, resolution)
    state.previewBusy = true
    state.previewError = null
    emit()

    const response = await requestJson(GEO_SDF_ENDPOINTS.mesh, {
      node: object.node,
      bounds,
      resolution,
    })
    if (response.ok !== true) {
      state.previewBusy = false
      state.preview = null
      state.previewError = {
        code: response.code ?? 'sdf-request-failed',
        message: response.message,
        ...(response.field === undefined ? {} : { field: response.field }),
      }
      emit()
      return fail(response.message, response.code ?? 'sdf-request-failed', {
        ...(response.field === undefined ? {} : { field: response.field }),
      })
    }
    const normalized = normalizeSdfMesh(response.payload)
    if (normalized === null) {
      const message = 'SDF 内核返回的网格无法识别（缺 positions/indices 或索引越界）。'
      state.previewBusy = false
      state.preview = null
      state.previewError = { code: 'sdf-invalid-response', message }
      emit()
      return fail(message, 'sdf-invalid-response')
    }
    state.previewBusy = false
    state.preview = {
      objectId: object.id,
      key,
      mesh: normalized.mesh,
      info: normalized.info,
      bounds,
      resolution,
      at: Date.now(),
    }
    emit()
    return { ok: true, objectId: object.id, preview: state.preview }
  }

  /** 预览当前选中的 SDF 对象（串行；失败原文进 `previewError`）。 */
  function preview() {
    return queue(async () => {
      const object = selectedObject()
      if (object === null) {
        return fail('先选中一个 SDF 对象再预览。', 'sdf-no-selection')
      }
      return requestPreviewLocked(object)
    })
  }

  /**
   * 把当前选中 SDF 对象转成**文档网格对象**。
   *
   * 已有同树/同参数预览就复用，否则先补一次预览；成功后写入
   * `POST /api/geo/objects {kind:'mesh', ...}`，从此刻起可撤销/可导出。
   * 返回 `{ok,id,triangleCount,vertexCount,objectId}`。
   */
  function toMesh() {
    return queue(async () => {
      const object = selectedObject()
      if (object === null) {
        return fail('先选中一个 SDF 对象再转网格。', 'sdf-no-selection')
      }
      if (geoSession === null || typeof geoSession.create !== 'function') {
        return fail('几何文档会话未绑定，无法创建网格对象。', 'sdf-no-geo-session')
      }
      const geoState = typeof geoSession.getState === 'function' ? geoSession.getState() : null
      if (geoState === null || geoState.loaded !== true) {
        return fail('几何文档尚未加载，无法创建网格对象。', 'sdf-geo-not-loaded')
      }
      const bounds = resolveSdfBounds(object.node, state.bounds)
      const key = sdfPreviewKey(object.node, bounds, state.resolution)
      if (
        state.preview === null ||
        state.preview.objectId !== object.id ||
        state.preview.key !== key
      ) {
        const generated = await requestPreviewLocked(object)
        if (generated.ok !== true) return generated
      }
      const preview = state.preview
      if (preview === null) return fail('SDF 预览不可用，无法转网格。', 'sdf-preview-missing')
      const encoded = encodeMeshGeometry(preview.mesh.positions, preview.mesh.indices, preview.mesh.normals)
      if (encoded === null) {
        return fail('SDF 预览网格无法编码为文档字段。', 'sdf-invalid-response')
      }
      state.converting = true
      emit()
      const created = await geoSession.create({ kind: 'mesh', ...encoded })
      state.converting = false
      if (created.ok !== true) {
        emit()
        return fail(
          typeof created.message === 'string' && created.message !== ''
            ? created.message
            : '创建网格对象失败。',
          created.code ?? 'sdf-write-failed',
        )
      }
      const id = typeof created.id === 'string' && created.id !== '' ? created.id : null
      state.lastMesh = {
        objectId: object.id,
        id,
        vertexCount: preview.info.vertexCount,
        triangleCount: preview.info.triangleCount,
        resolution: preview.resolution,
        at: Date.now(),
      }
      // 转换成功后清掉预览：文档网格已经能自己画出来，留着绿色预览会把它盖住，
      // 而且同一份三角网在场景里存两份。需要再转换时重新预览即可。
      state.preview = null
      state.previewError = null
      state.revision += 1
      emit()
      return {
        ok: true,
        id,
        objectId: object.id,
        vertexCount: preview.info.vertexCount,
        triangleCount: preview.info.triangleCount,
        resolution: preview.resolution,
      }
    })
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    state: getState,
    getState,
    subscribe,
    addPrimitive,
    addCombine,
    applyTransform,
    setResolution,
    setBounds,
    select,
    setVisible,
    remove,
    clear,
    preview,
    toMesh,
    /** 调试/验收：当前树的解析包围盒（`null` = 无界）。 */
    boundsOf: (id) => {
      const object = findObject(typeof id === 'string' ? id : state.selectedId)
      return object === null ? null : sdfNodeBounds(object.node)
    },
  }
}
