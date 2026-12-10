/**
 * 曲面内核会话（P172/M3）：**文档曲面 → 内核 surface → 显示网格**的纯逻辑层。
 *
 * ```
 * 文档（/api/geo/state）
 *   └─ 每个曲面对象 ── GET  /api/geo/surface-spec?objectId=sf-1
 *                     POST /api/geo/surface           （请求体就是 spec）
 *                     POST /api/geo/surface/tessellate（取 mesh + 面积）
 *                     POST /api/geo/surface/dispose   （删除对象/定义变化/退出）
 * ```
 *
 * 拆成独立会话（而不是塞进 `geo-viewport.js`）的理由：
 *  - 请求序列、缓存与错误映射要能在 Node 里用 mock fetch 单测，不加载 three/DOM；
 *  - 视口与面板共享同一份内核状态，面积（面板）与网格（视口）不会各拉一次；
 *  - 内核是**可选能力**：503/网络错误只进 `error` 字段并如实显示，不伪造网格或面积。
 *
 * 缓存键是 `surfaceDefinitionSignature`（几何签名，含引用点坐标）：引用点没动、
 * 参数没变时一个请求都不发；定义变了才 dispose 旧面并重建。改颜色/改名/换图层
 * 不触发重建——那些不是内核几何。
 *
 * **P293 文档级 NURBS 曲面**走第三条路径：`surface-spec` 返回
 * `steps:[{type:'control-net', surface}]`，本会话把它送到 **native sidecar**
 * 的 `/api/native/surface/create`（clamped 均匀节点由极点数量/次数决定）。
 * 只改极点时用 `setPole` 增量重建（不新建 sidecar 曲面，避免 256 张上限被拖拽
 * 刷满）；次数/极点数量/权变化才重新建面。native 不可用时错误原样进 `error`，
 * 不画网格、不伪造面积。
 *
 * 本文件不 import three、不碰 DOM。
 */

import {
  isArchDocument,
  isKernelSurfaceObject,
  surfaceDefinitionSignature,
} from './geo-model.js'
import { GEO_BREP_ENDPOINTS } from './geo-brep-session.js'
import {
  CONTROL_NET_ENDPOINTS,
  normalizeControlNet,
  normalizeUntrimmedFace,
} from './geo-control-net.js'
import {
  SURFACE_ANALYSIS_ENDPOINT,
  normalizeSurfaceAnalysis,
  surfaceAnalysisMesh,
} from './geo-surface-analysis.js'

/** 曲面内核端点（与 `examples/bio-demo-web/server.ts` 的 P172 路由一致）。 */
export const GEO_SURFACE_ENDPOINTS = Object.freeze({
  spec: '/api/geo/surface-spec',
  create: '/api/geo/surface',
  tessellate: '/api/geo/surface/tessellate',
  dispose: '/api/geo/surface/dispose',
})

/**
 * 修剪/缝合历史面的内核结果走 B-rep 命名空间（`brep-N`）。
 *
 * 基础曲面仍是 `surface-N`；`trimmed-surface` / `joined-surface` 的执行面是
 * 一条重建链，最终只注册一个 `brep-N`（中间形状由内核在单次调用内释放）。
 * 端点复用 `geo-brep-session` 的常量，避免两处字符串漂移。
 */
export const GEO_SURFACE_CHAIN_ENDPOINTS = Object.freeze({
  chain: GEO_BREP_ENDPOINTS.chain,
  tessellate: GEO_BREP_ENDPOINTS.tessellate,
  dispose: GEO_BREP_ENDPOINTS.dispose,
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function specPath(objectId) {
  return `${GEO_SURFACE_ENDPOINTS.spec}?objectId=${encodeURIComponent(objectId)}`
}

/**
 * 非 2xx / `{ok:false}` → 带原文的失败。
 *
 * 内核错误（503、solid-*）的 message 是用户能看懂的原因，**原样保留**；
 * 只有服务端没给 message 时才按状态码补一句可操作的兜底。
 */
function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `geo-http-${status}`
        : 'surface-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? `曲面内核暂时不可用（HTTP ${status}）。`
        : status > 0
          ? `曲面内核请求失败（HTTP ${status}）。`
          : '曲面内核请求失败。'
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/**
 * 网格的 HTTP 形态校验：positions/indices 是绘制的硬前提，缺了就不画；
 * normals/edges 可选（视图层可自己算法线）。坏响应落到 `error`，不抛异常。
 *
 * 输出**统一转成 TypedArray**：HTTP JSON 解出来是普通数组，而视口
 * `addSurfaceMesh` 的 `new THREE.BufferAttribute(indices, 1)` 只接受 TypedArray
 * （three r187 会抛 `array should be a Typed Array`）。不转的话，一张生成曲面
 * 入库后视口 rebuild 直接抛错——整层曲线一起消失（P289 实测：后续命令连曲线
 * 都点不中）。归一化放在这一层，视口与预览拿到的就是同一形态。
 */
function normalizeMesh(value) {
  if (!isRecord(value)) return null
  if (!Array.isArray(value.positions) || !Array.isArray(value.indices)) return null
  if (value.indices.length === 0 || value.positions.length < 9) return null
  const edges = []
  if (Array.isArray(value.edges)) {
    for (const edge of value.edges) {
      if (!isRecord(edge) || !Array.isArray(edge.points)) continue
      if (edge.points.length < 6) continue
      const item = { points: edge.points }
      if (Array.isArray(edge.faceIds)) item.faceIds = edge.faceIds
      edges.push(item)
    }
  }
  return {
    positions: Float32Array.from(value.positions),
    normals: Array.isArray(value.normals) ? Float32Array.from(value.normals) : new Float32Array(0),
    indices: Uint32Array.from(value.indices),
    faceOfTriangle: Array.isArray(value.faceOfTriangle) ? value.faceOfTriangle : [],
    edges,
  }
}

/**
 * `GET /api/geo/surface-spec` 的响应 → 内核重建链步骤。
 *
 * 基础曲面没有 `steps`，等价于一条 `{type:'surface', spec}`；
 * trimmed/joined 把服务端步骤映射成内核只需要的最小字段（丢弃 objectId /
 * 曲线链等文档层信息），结构变化时返回 `null` 而不是猜。
 */
export function surfaceChainSteps(payload) {
  if (!isRecord(payload)) return null
  if (!Array.isArray(payload.steps)) {
    return isRecord(payload.spec) ? [{ type: 'surface', spec: payload.spec }] : null
  }
  const steps = []
  for (const step of payload.steps) {
    if (!isRecord(step)) return null
    if (step.type === 'surface') {
      if (!isRecord(step.spec)) return null
      steps.push({ type: 'surface', spec: step.spec })
      continue
    }
    if (step.type === 'brep') {
      // P266：多重曲面的链底（持久化 B-Rep 快照）；S4 偏移/壳直接作用在它上面。
      // codec 原样透传：内核在还原前判它是不是本后端写的，不匹配明确 422。
      if (typeof step.codec !== 'string' || step.codec === '') return null
      if (typeof step.dataBase64 !== 'string' || step.dataBase64 === '') return null
      steps.push({ type: 'brep', codec: step.codec, dataBase64: step.dataBase64 })
      continue
    }
    if (step.type === 'trim') {
      if (!Array.isArray(step.cutters)) return null
      const cutters = []
      for (const cutter of step.cutters) {
        if (!isRecord(cutter) || !Array.isArray(cutter.points)) return null
        cutters.push({ points: cutter.points })
      }
      steps.push({ type: 'trim', keep: step.keep, cutters })
      continue
    }
    if (step.type === 'sew') {
      steps.push({ type: 'sew', sourceCount: step.sourceCount })
      continue
    }
    if (step.type === 'offset') {
      const distance = step.distance
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0) return null
      steps.push({ type: 'offset', distance })
      continue
    }
    if (step.type === 'shell') {
      const thickness = step.thickness
      if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) return null
      steps.push({ type: 'shell', thickness })
      continue
    }
    if (step.type === 'flip') {
      steps.push({ type: 'flip' })
      continue
    }
    if (step.type === 'control-net') {
      // P293：文档级 NURBS 曲面。只做形状校验（极点是矩形、次数是整数）；
      // 节点/权/闭合的完整校验在服务端与 `nurbsSurfaceNativeSpec` 里。
      const surface = isRecord(step.surface) ? step.surface : null
      if (surface === null) return null
      if (!Array.isArray(surface.poles) || surface.poles.length < 2) return null
      const rows = surface.poles
      if (!rows.every((row) => Array.isArray(row) && row.length >= 2)) return null
      if (new Set(rows.map((row) => row.length)).size !== 1) return null
      steps.push({ type: 'control-net', surface })
      continue
    }
    return null
  }
  return steps
}

/** 对外可见的状态（不含 mesh，避免调试钩子每帧序列化大数组）。 */
function publicRecord(record) {
  return {
    objectId: record.objectId,
    kind: record.kind,
    definitionHash: record.definitionHash,
    kernelKind: record.kernelKind,
    // 基础曲面是 surfaceId；历史面是 brepId（两者互斥，另一个为 null）。
    surfaceId: record.surfaceId,
    brepId: record.brepId,
    area: Number.isFinite(record.area) ? record.area : null,
    info: record.info,
    faceCount: Number.isFinite(record.faceCount) ? record.faceCount : null,
    seamCount: Number.isFinite(record.seamCount) ? record.seamCount : null,
    loading: record.loading === true,
    error: record.error,
    hasMesh: record.mesh !== null,
    // S5/P258：最近一次只读分析（曲率/拔模/断面/统计）。分析不产生新内核结果，
    // 只是对当前网格的读数；网格重建（定义变化）时一并清空，避免面板显示
    // 上一版几何的结论。
    analysis: record.analysis ?? null,
  }
}

/**
 * 创建曲面内核会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(states:object[])=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoSurfaceSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()
  /** objectId → 缓存记录；记录里带 mesh（大数组），对外只给 publicRecord。 */
  const records = new Map()
  /** 串行化 sync：文档连续变化时按到达顺序对账，避免同一对象并发建两次。 */
  let chain = Promise.resolve()
  let lastDocument = null
  let released = false

  function emit() {
    const states = state()
    for (const listener of listeners) {
      try {
        listener(states)
      } catch (error) {
        // 一个订阅者（视口/面板）出错不能拖垮内核会话。
        console.warn('[bio-plugin-cad3d] 曲面会话订阅者失败', error)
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

  /** 每个曲面对象的内核状态（surfaceId/area/loading/error），调试钩子即读这个。 */
  function state() {
    return [...records.values()].map(publicRecord)
  }

  /** 单个对象的完整记录（含 mesh）；视图层按 id 取网格。 */
  function get(objectId) {
    return records.get(objectId)
  }

  /** 单个对象的元数据（面板/调试用，不含 mesh）。 */
  function getInfo(objectId) {
    const record = records.get(objectId)
    return record === undefined ? undefined : publicRecord(record)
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
      return {
        ok: false,
        code: 'surface-network-error',
        message: `曲面内核请求失败：${messageOf(error)}`,
        status: 0,
      }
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

  /**
   * 释放一个内核曲面。dispose 是幂等的（不存在回 `disposed:false`），
   * 失败也不该阻塞文档对账——记录已经从客户端消失，最多泄漏到 worker 重启。
   */
  async function disposeKernelResult(kernelKind, kernelId) {
    if (typeof kernelId !== 'string' || kernelId === '') return
    // P293：native sidecar 没有"逐张曲面 dispose"的端点；关掉整个 sidecar 会连带
    // 其它会话（控制网命令/曲线网建面）。旧 native 面留在 session 里，由 close
    // 统一释放；次数/极点数量变化才会新建，坐标变化走 setPole，不会无限增长。
    if (kernelKind === 'native') return
    const result = await requestJson(
      kernelKind === 'brep'
        ? GEO_SURFACE_CHAIN_ENDPOINTS.dispose
        : GEO_SURFACE_ENDPOINTS.dispose,
      {
        method: 'POST',
        payload: kernelKind === 'brep' ? { brepId: kernelId } : { surfaceId: kernelId },
      },
    )
    if (!result.ok) {
      console.warn(`[bio-plugin-cad3d] 释放 ${kernelKind} ${kernelId} 失败：${result.message}`)
    }
  }

  function resetGeometry(record) {
    record.kernelKind = null
    record.kernelId = null
    record.surfaceId = null
    record.brepId = null
    record.mesh = null
    record.area = undefined
    record.info = null
    record.faceCount = undefined
    record.analysis = null
    // P293：上次送往 native 的控制网快照（用于只改极点时的 setPole 增量重建）。
    record.nativePoles = null
    record.nativeWeights = null
    record.nativeDegreeU = null
    record.nativeDegreeV = null
  }

  /** 两次极点网格是否有相同的行列形状。 */
  function sameGridShape(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false
    if (a.length !== b.length) return false
    for (let index = 0; index < a.length; index += 1) {
      if (!Array.isArray(a[index]) || !Array.isArray(b[index])) return false
      if (a[index].length !== b[index].length) return false
    }
    return true
  }

  /** 权值网格是否逐项相同（缺省视为非有理）。 */
  function sameWeightGrid(a, b) {
    const left = a === undefined ? null : a
    const right = b === undefined ? null : b
    if (left === null || right === null) return left === right
    if (!sameGridShape(left, right)) return false
    for (let u = 0; u < left.length; u += 1) {
      for (let v = 0; v < left[u].length; v += 1) {
        if (left[u][v] !== right[u][v]) return false
      }
    }
    return true
  }

  /** 极点坐标差异（只改坐标时用 setPole 增量重建，不新建曲面）。 */
  function changedPoles(previous, next) {
    const moves = []
    for (let u = 0; u < next.length; u += 1) {
      for (let v = 0; v < next[u].length; v += 1) {
        const before = previous[u][v]
        const after = next[u][v]
        if (
          before === undefined ||
          after === undefined ||
          before[0] !== after[0] ||
          before[1] !== after[1] ||
          before[2] !== after[2]
        ) {
          moves.push({ u, v, point: [after[0], after[1], after[2]] })
        }
      }
    }
    return moves
  }

  /**
   * 控制网面 → native 请求体；畸形返回 null（由调用方给可读错误）。
   *
   * 只发 native 认识的字段：节点不传，因为 native 按极点数量/次数生成 clamped
   * 均匀节点，而文档校验器要求文档 knots/mults 与它一致。
   */
  function nativeControlNetSpec(surface) {
    if (!isRecord(surface)) return null
    const poles = surface.poles
    if (!Array.isArray(poles) || poles.length < 2) return null
    const columns = Array.isArray(poles[0]) ? poles[0].length : 0
    if (columns < 2) return null
    for (const row of poles) {
      if (!Array.isArray(row) || row.length !== columns) return null
      for (const point of row) {
        if (
          !Array.isArray(point) ||
          point.length !== 3 ||
          !point.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
        ) {
          return null
        }
      }
    }
    const degreeU = surface.degreeU
    const degreeV = surface.degreeV
    if (!Number.isInteger(degreeU) || degreeU < 1 || degreeU >= poles.length) return null
    if (!Number.isInteger(degreeV) || degreeV < 1 || degreeV >= columns) return null
    const spec = {
      poles: poles.map((row) => row.map((point) => [point[0], point[1], point[2]])),
      degreeU,
      degreeV,
    }
    if (Array.isArray(surface.weights)) {
      if (!sameGridShape(surface.weights, poles)) {
        return null
      }
      for (const row of surface.weights) {
        for (const weight of row) {
          if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) return null
        }
      }
      spec.weights = surface.weights.map((row) => [...row])
    }
    return spec
  }

  /**
   * 保证一张控制网面有 native 未修剪面与网格。
   *
   * 复用策略（P293）：
   *  - 形状/次数/权相同、只有极点坐标变 → 每个变化极点一次 `setPole`（响应同时
   *    带回控制网与重建后的面）；
   *  - 其它变化（极点数量/次数/权/闭合）→ 重新 `create` 一张面；
   *  - 无 native（503）→ 错误原文写进 record，视口不画、面板显示原因。
   */
  async function ensureNativeControlNet(record, surface, signature) {
    const spec = nativeControlNetSpec(surface)
    if (spec === null) {
      record.loading = false
      record.error =
        'NURBS 曲面的控制网无法识别（极点网格/次数/权不合法），无法送 native sidecar 重建。'
      record.definitionHash = signature
      emit()
      return record
    }
    const reusable =
      record.kernelKind === 'native' &&
      typeof record.surfaceId === 'string' &&
      record.surfaceId !== '' &&
      sameGridShape(record.nativePoles, spec.poles) &&
      record.nativeDegreeU === spec.degreeU &&
      record.nativeDegreeV === spec.degreeV &&
      sameWeightGrid(record.nativeWeights, spec.weights)
    let net = null
    let face = null
    if (reusable) {
      const moves = changedPoles(record.nativePoles, spec.poles)
      if (moves.length === 0) {
        // 定义签名变了但极点/次数/权都没变（例如只改了 closed 标志）：native
        // 面没有变化，保留网格并把签名更新掉即可，不需要任何请求。
        record.definitionHash = signature
        record.loading = false
        record.error = null
        emit()
        return record
      }
      for (const move of moves) {
        const moved = await requestJson(CONTROL_NET_ENDPOINTS.pole, {
          method: 'POST',
          payload: {
            surfaceId: record.surfaceId,
            u: move.u,
            v: move.v,
            point: move.point,
          },
        })
        if (!moved.ok) {
          record.loading = false
          record.error = moved.message
          record.definitionHash = signature
          emit()
          return record
        }
        net = normalizeControlNet(moved.payload.controlNet)
        face = normalizeUntrimmedFace(moved.payload.face)
        if (net === null || face === null) {
          record.loading = false
          record.error = '原生 sidecar 返回的极点更新结果无法识别（缺控制网/网格）。'
          record.definitionHash = signature
          emit()
          return record
        }
      }
    } else {
      const created = await requestJson(CONTROL_NET_ENDPOINTS.create, {
        method: 'POST',
        payload: spec,
      })
      if (!created.ok) {
        record.loading = false
        record.error = created.message
        record.definitionHash = signature
        emit()
        return record
      }
      net = normalizeControlNet(created.payload.controlNet)
      face = normalizeUntrimmedFace(created.payload.face)
      if (net === null || face === null) {
        record.loading = false
        record.error = '原生 sidecar 返回的控制网面无法识别（缺控制网/网格）。'
        record.definitionHash = signature
        emit()
        return record
      }
      record.kernelKind = 'native'
      record.kernelId = net.surfaceId
      record.surfaceId = net.surfaceId
      record.brepId = null
    }
    const mesh = normalizeMesh(face.mesh)
    if (mesh === null) {
      record.loading = false
      record.error = '原生 sidecar 返回的未修剪面网格无法识别（缺 positions/indices）。'
      record.definitionHash = signature
      emit()
      return record
    }
    record.mesh = mesh
    record.area = Number.isFinite(face.area) ? face.area : undefined
    record.faceCount = Number.isFinite(face.faceCount) ? face.faceCount : 1
    record.seamCount = undefined
    record.info = {
      surfaceId: net.surfaceId,
      degreeU: net.degreeU,
      degreeV: net.degreeV,
      rational: net.rational === true,
      poles: net.poles.length,
      ...(Number.isFinite(face.area) ? { area: face.area } : {}),
      ...(face.bounds === null || face.bounds === undefined ? {} : { bounds: face.bounds }),
      ...(Number.isFinite(face.triangleCount) ? { triangleCount: face.triangleCount } : {}),
    }
    record.nativePoles = spec.poles
    record.nativeWeights = spec.weights === undefined ? null : spec.weights
    record.nativeDegreeU = spec.degreeU
    record.nativeDegreeV = spec.degreeV
    record.loading = false
    record.error = null
    record.definitionHash = signature
    emit()
    return record
  }

  /**
   * 保证一个曲面对象有最新的内核面与网格。
   *
   * 签名相同直接命中缓存（零请求）；签名不同才 dispose 旧面并重建。两条路径：
   *  - 基础曲面：`spec → POST /api/geo/surface → POST /api/geo/surface/tessellate`；
   *  - 修剪/缝合历史（trimmed/joined）：服务端给 `steps`，客户端映射成内核重建链
   *    `POST /api/solid/brep/chain` → `POST /api/solid/brep/tessellate`。最终结果在
   *    `brep-N`（中间曲面由内核在单次调用内释放）。
   *
   * 每一步失败都把**服务端原文**写进 error 并结束，不拿上一版网格冒充当前定义。
   */
  async function ensureSurface(document, object) {
    const signature = surfaceDefinitionSignature(document, object)
    const existing = records.get(object.id)
    if (existing !== undefined && existing.definitionHash === signature) return existing

    const record =
      existing ?? {
        objectId: object.id,
        kind: object.kind,
        definitionHash: null,
        kernelKind: null,
        kernelId: null,
        surfaceId: null,
        brepId: null,
        mesh: null,
        area: undefined,
        info: null,
        faceCount: undefined,
        seamCount: undefined,
        loading: false,
        error: null,
        analysis: null,
        nativePoles: null,
        nativeWeights: null,
        nativeDegreeU: null,
        nativeDegreeV: null,
      }
    record.kind = object.kind
    record.loading = true
    record.error = null
    records.set(object.id, record)
    emit()

    // 定义变了：旧内核结果先释放，避免视口叠着两张不同定义的网格。
    // P293：控制网面的 native 曲面要**保留**上次极点快照，供 setPole 增量重建
    // 判断形状是否相同；只有非 native 路径才在这里统一释放（顺序与既有契约一致：
    // dispose → GET spec）。
    const keepNativeSnapshot = object.kind === 'nurbs-surface' && record.kernelKind === 'native'
    if (
      typeof record.kernelId === 'string' &&
      record.kernelId !== '' &&
      !keepNativeSnapshot
    ) {
      const previousKind = record.kernelKind
      const previousId = record.kernelId
      resetGeometry(record)
      await disposeKernelResult(previousKind, previousId)
      if (released) return record
    }

    const spec = await requestJson(specPath(object.id), { method: 'GET' })
    if (!spec.ok) {
      record.loading = false
      record.error = spec.message
      // 失败也记签名：同一份坏文档不要在每个会话事件上重试成请求风暴；
      // 文档一改签名就变，会自然重试。
      record.definitionHash = signature
      emit()
      return record
    }
    if (released) return record

    const steps = surfaceChainSteps(spec.payload)
    if (steps === null) {
      record.loading = false
      record.error = 'surface-spec 响应既没有 spec 也没有可重放的 steps，无法建内核面。'
      record.definitionHash = signature
      emit()
      return record
    }

    const isControlNet = steps.length === 1 && steps[0].type === 'control-net'
    if (isControlNet) {
      // P293：文档级 NURBS 曲面走 native sidecar（wasm 没有 B 样条构造入口）。
      return ensureNativeControlNet(record, steps[0].surface, signature)
    }

    let kernelKind
    let kernelId
    if (Array.isArray(spec.payload.steps)) {
      // 历史面：单次 chain 调用重放整条链，最终只注册一个 brep-N。
      const chained = await requestJson(GEO_SURFACE_CHAIN_ENDPOINTS.chain, {
        method: 'POST',
        payload: { steps },
      })
      if (!chained.ok) {
        record.loading = false
        record.error = chained.message
        record.definitionHash = signature
        emit()
        return record
      }
      const result = isRecord(chained.payload.result) ? chained.payload.result : null
      if (result === null || typeof result.brepId !== 'string' || result.brepId === '') {
        record.loading = false
        record.error = '重建链返回的结果缺少 brepId。'
        record.definitionHash = signature
        emit()
        return record
      }
      kernelKind = 'brep'
      kernelId = result.brepId
      record.brepId = result.brepId
      record.info = result
      if (Number.isFinite(result.area)) record.area = result.area
      if (Number.isFinite(result.faceCount)) record.faceCount = result.faceCount
    } else {
      const created = await requestJson(GEO_SURFACE_ENDPOINTS.create, {
        method: 'POST',
        payload: spec.payload.spec,
      })
      if (!created.ok) {
        record.loading = false
        record.error = created.message
        record.definitionHash = signature
        emit()
        return record
      }
      const surface = isRecord(created.payload.surface) ? created.payload.surface : null
      if (surface === null || typeof surface.surfaceId !== 'string' || surface.surfaceId === '') {
        record.loading = false
        record.error = '曲面内核返回的 surface 缺少 surfaceId。'
        record.definitionHash = signature
        emit()
        return record
      }
      kernelKind = 'surface'
      kernelId = surface.surfaceId
      record.surfaceId = surface.surfaceId
      record.info = surface
      if (Number.isFinite(surface.area)) record.area = surface.area
      if (Number.isFinite(surface.faceCount)) record.faceCount = surface.faceCount
    }

    record.kernelKind = kernelKind
    record.kernelId = kernelId
    if (released) {
      // 会话已释放（profile 切换/页面卸载）：把刚建的结果还回去，不泄漏内核资源。
      resetGeometry(record)
      await disposeKernelResult(kernelKind, kernelId)
      return record
    }

    const tessellated = await requestJson(
      kernelKind === 'brep'
        ? GEO_SURFACE_CHAIN_ENDPOINTS.tessellate
        : GEO_SURFACE_ENDPOINTS.tessellate,
      {
        method: 'POST',
        payload: kernelKind === 'brep' ? { brepId: kernelId } : { surfaceId: kernelId },
      },
    )
    if (!tessellated.ok) {
      // 面积已经拿到：保留 info/area（面板能显示），只是没有网格可画。
      record.loading = false
      record.error = tessellated.message
      record.definitionHash = signature
      emit()
      return record
    }
    const mesh = normalizeMesh(tessellated.payload.mesh)
    if (mesh === null) {
      record.loading = false
      record.error = '曲面内核返回的网格无法识别（缺 positions/indices）。'
      record.definitionHash = signature
      emit()
      return record
    }
    record.mesh = mesh
    if (Number.isFinite(tessellated.payload.faceCount)) {
      record.faceCount = tessellated.payload.faceCount
    }
    if (Number.isFinite(tessellated.payload.seamCount)) {
      record.seamCount = tessellated.payload.seamCount
    }
    record.loading = false
    record.error = null
    record.definitionHash = signature
    emit()
    return record
  }

  async function run(document) {
    lastDocument = document
    if (released) {
      return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
    }
    const objects = isArchDocument(document)
      ? document.objects.filter((object) => isKernelSurfaceObject(object))
      : []
    const targetIds = new Set(objects.map((object) => object.id))

    // 对象删除/换文档：释放它占的内核面。先删记录再发请求，避免对账中途
    // 又把已删除对象当成缓存命中。
    for (const [objectId, record] of [...records]) {
      if (targetIds.has(objectId)) continue
      records.delete(objectId)
      emit()
      if (typeof record.kernelId === 'string' && record.kernelId !== '') {
        await disposeKernelResult(record.kernelKind, record.kernelId)
      }
    }

    for (const object of objects) {
      if (released) break
      await ensureSurface(document, object)
    }
    return { ok: true, states: state() }
  }

  /**
   * 与文档对账（视口/面板由会话事件触发；测试直接 await）。
   * 连续调用按顺序串行执行，最后一个快照决定最终状态。
   */
  function sync(document) {
    const task = chain.then(() => run(document))
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /** 失败重试：清掉错误记录的签名，再用最近一次文档重跑（面板/命令可调）。 */
  function retry() {
    for (const record of records.values()) {
      if (record.error !== null) record.definitionHash = null
    }
    return sync(lastDocument)
  }

  /**
   * 保证**指定**文档曲面已有内核面，返回它的 `surface-N`（命令入口用）。
   *
   * 与 `sync` 共用串行链和缓存：签名没变时零请求；记录处于错误态时清签名重试
   * ——用户显式点了命令，不应被上一次瞬时失败一直挡住。失败返回 `{ok:false}`，
   * `message` 是服务端原文，命令层直接显示，不伪造 surfaceId。
   *
   * 传入 `document` 是因为命令可能先于首次 `sync` 到达；没有文档时按未找到处理，
   * 不缓存在 `lastDocument` 里制造假状态。
   *
   * @param {string} objectId 文档曲面对象 id（`sf-N`）
   * @param {object} [document] 当前文档快照；缺省用最近一次 sync 的文档
   */
  function ensure(objectId, document = lastDocument) {
    const task = chain.then(async () => {
      if (released) {
        return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
      }
      if (typeof objectId !== 'string' || objectId === '') {
        return {
          ok: false,
          code: 'surface-invalid-parameter',
          message: '需要非空的曲面对象 id（sf-N）。',
        }
      }
      const snapshot = isArchDocument(document) ? document : null
      const object = snapshot?.objects.find((candidate) => candidate.id === objectId)
      if (object === undefined) {
        return {
          ok: false,
          code: 'surface-not-found',
          message: `未找到曲面对象 ${objectId}（可能已被删除）。`,
        }
      }
      if (!isKernelSurfaceObject(object)) {
        return {
          ok: false,
          code: 'surface-not-found',
          message: `对象 ${objectId} 不是曲面（kind=${String(object.kind)}），不能送内核。`,
        }
      }
      const existing = records.get(objectId)
      // 显式 ensure 视为一次重试：上次失败留下的定义签名不应继续命中缓存。
      if (existing !== undefined && existing.error !== null) existing.definitionHash = null
      lastDocument = snapshot
      const record = await ensureSurface(snapshot, object)
      if (record.error !== null) {
        return { ok: false, code: 'surface-ensure-failed', message: record.error }
      }
      if (typeof record.kernelId !== 'string' || record.kernelId === '') {
        return {
          ok: false,
          code: 'surface-ensure-failed',
          message: `曲面 ${objectId} 尚未在内核就绪。`,
        }
      }
      return {
        ok: true,
        objectId,
        kernelKind: record.kernelKind,
        kernelId: record.kernelId,
        // 基础曲面沿用 surfaceId（旧调用方/测试），历史面额外给 brepId。
        surfaceId: record.kernelKind === 'surface' ? record.kernelId : null,
        brepId: record.kernelKind === 'brep' ? record.kernelId : null,
        area: Number.isFinite(record.area) ? record.area : null,
        faceCount: Number.isFinite(record.faceCount) ? record.faceCount : null,
        seamCount: Number.isFinite(record.seamCount) ? record.seamCount : null,
        hasMesh: record.mesh !== null,
      }
    })
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /**
   * 读取一个曲面对象的**重建链步骤**（不建内核对象；命令预览用）。
   *
   * 基础曲面返回单步 `[{type:'surface',spec}]`；trimmed/joined 返回服务端
   * `steps` 映射后的内核步骤。命令层在写文档之前用它 + 新的 trim/sew 步骤拼出
   * "如果写入会发生什么"，交给内核预览（失败零写入）。
   */
  function chainSteps(objectId) {
    return (async () => {
      if (released) {
        return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
      }
      if (typeof objectId !== 'string' || objectId === '') {
        return { ok: false, code: 'surface-invalid-parameter', message: '需要曲面对象 id（sf-N）。' }
      }
      const spec = await requestJson(specPath(objectId), { method: 'GET' })
      if (!spec.ok) return spec
      const steps = surfaceChainSteps(spec.payload)
      if (steps === null) {
        return {
          ok: false,
          code: 'surface-invalid-response',
          message: `曲面 ${objectId} 的 surface-spec 既没有 spec 也没有可重放的 steps。`,
        }
      }
      return { ok: true, objectId, steps, history: Array.isArray(spec.payload.steps) }
    })()
  }

  /**
   * 重建选中曲面的内核结果（S4「重建曲面…」）：先释放旧 surface/brep，再按当前
   * 文档定义重新 ensure + tessellate。
   *
   * 这是**维护/显示**命令：不改文档、不写历史。失败只进各自记录的 `error`，
   * 不清空上一版网格之外的状态；返回成功/失败计数供命令层如实播报。
   */
  function rebuild(objectIds, document = lastDocument) {
    const task = chain.then(async () => {
      if (released) {
        return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
      }
      const snapshot = isArchDocument(document) ? document : null
      if (snapshot === null) {
        return { ok: false, code: 'surface-no-document', message: '几何文档尚未加载。' }
      }
      lastDocument = snapshot
      let rebuilt = 0
      let failed = 0
      for (const objectId of Array.isArray(objectIds) ? objectIds : []) {
        const object = snapshot.objects.find((candidate) => candidate.id === objectId)
        if (object === undefined || !isKernelSurfaceObject(object)) {
          failed += 1
          continue
        }
        const existing = records.get(objectId)
        if (existing !== undefined && typeof existing.kernelId === 'string' && existing.kernelId !== '') {
          const previousKind = existing.kernelKind
          const previousId = existing.kernelId
          resetGeometry(existing)
          // 签名必须一并清掉：否则 ensureSurface 会把“同一份定义”当成缓存命中，
          // 重建变成空操作（只释放旧结果、不重建新的）。
          existing.definitionHash = null
          await disposeKernelResult(previousKind, previousId)
        }
        const record = await ensureSurface(snapshot, object)
        if (record.error !== null) failed += 1
        else rebuilt += 1
      }
      return { ok: true, rebuilt, failed, states: state() }
    })
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /**
   * 只读分析（S5/P258）：把当前网格交给 `/api/geo/surface/analyze` 算纯几何。
   *
   * 统一在这里做三件事，命令层/面板不再各写一遍：
   *  1. 从**会话缓存**取网格（与视口画的是同一份 tessellate 结果）；
   *  2. 网格未就绪时直接失败——分析空网格会得到看起来像结论的 0；
   *  3. 结果按请求 kind 归一化后写进 `record.analysis` 并 emit（面板自动刷新）。
   *
   * 分析**只读**：不 dispose/重建内核结果、不写文档、不占 undo。失败保留服务端
   * 原文，且不把上一次结果冒充成本次结果（`record.analysis` 不变）。
   *
   * @param {string} objectId 文档曲面对象 id（`sf-N`）
   * @param {object} request `{kind, ...}`（不含 mesh；mesh 由本方法附加）
   */
  function analyze(objectId, request) {
    const task = chain.then(async () => {
      if (released) {
        return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
      }
      if (typeof objectId !== 'string' || objectId === '') {
        return {
          ok: false,
          code: 'surface-invalid-parameter',
          message: '需要非空的曲面对象 id（sf-N）。',
        }
      }
      const record = records.get(objectId)
      const mesh = surfaceAnalysisMesh(record)
      if (mesh.ok !== true) {
        return { ok: false, code: 'surface-analysis-not-ready', message: mesh.message }
      }
      const kind = request !== null && typeof request === 'object' ? request.kind : undefined
      const response = await fetchImpl(SURFACE_ANALYSIS_ENDPOINT, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ ...request, mesh: mesh.mesh }),
      }).catch((error) => {
        return { failure: `曲面分析请求失败：${messageOf(error)}` }
      })
      if (response !== null && typeof response.json === 'function') {
        let body = null
        try {
          body = await response.json()
        } catch {
          body = null
        }
        if (!response.ok) return failureFromResponse(response.status, body)
        if (!isRecord(body) || body.ok !== true) return failureFromResponse(response.status, body)
        const analysis = normalizeSurfaceAnalysis(kind, body.analysis)
        if (analysis === null) {
          return {
            ok: false,
            code: 'surface-analysis-invalid',
            message: '曲面分析响应无法识别（kind 不匹配或缺关键数字）。',
          }
        }
        record.analysis = analysis
        emit()
        return { ok: true, analysis }
      }
      return {
        ok: false,
        code: 'surface-network-error',
        message: response?.failure ?? '曲面分析请求失败。',
      }
    })
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /**
   * 预览一张**还没写文档**的内核曲面（P289 命令行实时预览）。
   *
   * 链路与文档曲面的显示完全一致：`POST /api/geo/surface`（请求体就是 spec）
   * → `POST /api/geo/surface/tessellate` → `POST /api/geo/surface/dispose`。
   * 预览面**不登记**到 `records`（不显示状态、不参与对账），用完立刻释放；
   * 调用方拿 `mesh` 画半透明预览，失败原文写在返回里、由提示行显示。
   *
   * 为什么不让调用方自己发三条请求：临时面的生命周期（尤其失败路径上的
   * dispose）只有放在会话里才不会漏——漏一次就是内核里永久一张孤儿曲面。
   *
   * @param {object} spec 内核 `GeoSurfaceSpec`（planar/extrude/revolve/loft/sweep/patch）
   */
  async function preview(spec) {
    if (released) {
      return { ok: false, code: 'surface-released', message: '曲面内核会话已释放。' }
    }
    if (!isRecord(spec) || typeof spec.kind !== 'string') {
      return {
        ok: false,
        code: 'surface-invalid-parameter',
        message: '曲面预览需要内核 GeoSurfaceSpec（kind + 几何）。',
      }
    }
    const created = await requestJson(GEO_SURFACE_ENDPOINTS.create, {
      method: 'POST',
      payload: spec,
    })
    if (!created.ok) return created
    const surface = isRecord(created.payload.surface) ? created.payload.surface : null
    const surfaceId = surface === null ? undefined : surface.surfaceId
    if (typeof surfaceId !== 'string' || surfaceId === '') {
      return {
        ok: false,
        code: 'surface-invalid-response',
        message: '曲面预览的内核响应缺少 surfaceId。',
      }
    }
    try {
      const tessellated = await requestJson(GEO_SURFACE_ENDPOINTS.tessellate, {
        method: 'POST',
        payload: { surfaceId },
      })
      if (!tessellated.ok) return tessellated
      const mesh = normalizeMesh(tessellated.payload.mesh)
      if (mesh === null) {
        return {
          ok: false,
          code: 'surface-invalid-response',
          message: '曲面预览的网格无法识别（缺 positions/indices）。',
        }
      }
      return {
        ok: true,
        mesh,
        area: Number.isFinite(surface.area) ? surface.area : null,
        faceCount: Number.isFinite(surface.faceCount) ? surface.faceCount : null,
      }
    } finally {
      // 预览失败也要释放：临时面不归还，内核内存会随每次输入增长。
      const disposed = await requestJson(GEO_SURFACE_ENDPOINTS.dispose, {
        method: 'POST',
        payload: { surfaceId },
      })
      if (!disposed.ok) {
        console.warn(`[bio-plugin-cad3d] 释放预览曲面 ${surfaceId} 失败：${disposed.message}`)
      }
    }
  }

  /** 释放全部内核曲面（删除全部对象/插件卸载/新文档）。 */
  async function disposeAll() {
    const pending = [...records.values()]
    records.clear()
    emit()
    for (const record of pending) {
      if (typeof record.kernelId === 'string' && record.kernelId !== '') {
        await disposeKernelResult(record.kernelKind, record.kernelId)
      }
    }
    return { ok: true, disposed: pending.length }
  }

  /** 结束会话：不再接受 sync；监听者清空（内核面由 disposeAll 先行释放）。 */
  function release() {
    released = true
    listeners.clear()
    records.clear()
  }

  return {
    subscribe,
    state,
    get,
    getInfo,
    sync,
    ensure,
    chainSteps,
    retry,
    rebuild,
    preview,
    analyze,
    disposeAll,
    release,
    endpoints: GEO_SURFACE_ENDPOINTS,
  }
}
