/**
 * 原生曲面控制网（S5/P258）**客户端纯逻辑层**：能力原因、控制网几何、会话。
 *
 * 分工与边界：
 *  - 本文件不 import three、不碰 DOM：控制网线段/极点坐标、摘要文案、请求/
 *    响应归一化都在这里，可以在 Node 里用假 `fetch` 单测；
 *  - 视口只消费 `controlNetSegments` / `controlNetPoles` 画覆盖层；
 *  - 真正的控制网来自原生 sidecar（`/api/native/surface/*`）。文档曲面的 wasm
 *    内核**没有**控制网能力（`capabilities.surfaceControlNet` 恒 false），所以
 *    这不是"文档曲面的第二套显示"，而是一条独立的原生临时曲面会话：结果画在
 *    覆盖层上，不写文档、不占 undo；
 *  - 能力不可用时**只显示原因**：命令禁用、原生会话不发请求；失败消息原样
 *    保留服务端原文，绝不返回默认控制网/默认网格。
 *
 * 坐标口径：极点 `[x,y,z]`（米），与 `GeoSurfaceControlNet` 的 0 基 `poles[u][v]`
 * 一致；`surface-N` 是 sidecar session 内的曲面 id，不是文档对象 id。
 */

import { curvePrimitive } from './geo-curve-primitive.js'

/** 默认控制网的建面 spec（3×3 极点、双 3 度；见 {@link DEFAULT_CONTROL_NET_POLES}）。 */
export function buildDefaultControlNetSpec() {
  return {
    poles: DEFAULT_CONTROL_NET_POLES.map((row) => row.map((point) => [...point])),
  }
}

/** 原生曲面端点（唯一来源；会话与测试都从这里取）。 */
export const CONTROL_NET_ENDPOINTS = Object.freeze({
  status: '/api/native/surface/status',
  create: '/api/native/surface',
  read: '/api/native/surface/read',
  pole: '/api/native/surface/pole',
  untrim: '/api/native/surface/untrim',
  /** P274：2–4 条曲线的曲线网建面（NetworkSrf）。 */
  network: '/api/native/surface/network',
  /** P306：两张非有理 NURBS 控制网面的边界匹配（MatchSrf）。 */
  match: '/api/native/surface/match',
  close: '/api/native/surface/close',
})

/** 控制网相关命令 id（功能区/验收/调试共用）。 */
export const CONTROL_NET_COMMAND_IDS = Object.freeze({
  show: 'cad3d.surface.control-net',
  pole: 'cad3d.surface.control-pole',
  rebuild: 'cad3d.surface.control-net-rebuild',
  off: 'cad3d.surface.control-net-off',
})

/** 控制网极点的默认网格（没有选中四角曲面时用）：3×3 于 4 m × 2 m 区域。 */
export const DEFAULT_CONTROL_NET_POLES = Object.freeze([
  [[0, 0, 0], [0, 1, 0], [0, 2, 0]],
  [[2, 0, 0], [2, 1, 0], [2, 2, 0]],
  [[4, 0, 0], [4, 1, 0], [4, 2, 0]],
])

import { isSurfaceObject } from './geo-model.js'

/** 文档快照 `{codec, dataBase64}` 的形状复核（没有 codec 不猜）。 */
function isBrepSnapshot(value) {
  return (
    isRecord(value) &&
    typeof value.codec === 'string' &&
    value.codec !== '' &&
    typeof value.dataBase64 === 'string' &&
    value.dataBase64 !== ''
  )
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function isFiniteVec3(value) {
  if (!Array.isArray(value) || value.length !== 3) return false
  return value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
}

function isFiniteNumberArray(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
}

/**
 * 控制网响应 → 干净的控制网对象；畸形返回 null（调用方给出可读错误，不画坏几何）。
 *
 * 只保留绘制/摘要需要的字段；`poles` 必须是矩形网格（每行列数一致），
 * 任一极点坐标非有限即拒绝（宁可不画，也不把 NaN 塞进 BufferGeometry）。
 */
export function normalizeControlNet(value) {
  if (!isRecord(value)) return null
  if (typeof value.surfaceId !== 'string' || value.surfaceId === '') return null
  const degreeU = value.degreeU
  const degreeV = value.degreeV
  if (!Number.isInteger(degreeU) || degreeU < 1) return null
  if (!Number.isInteger(degreeV) || degreeV < 1) return null
  if (!Array.isArray(value.poles) || value.poles.length < 2) return null
  const poles = []
  let columns = -1
  for (const row of value.poles) {
    if (!Array.isArray(row) || row.length < 2) return null
    if (columns === -1) columns = row.length
    else if (row.length !== columns) return null
    const parsedRow = []
    for (const point of row) {
      if (!isFiniteVec3(point)) return null
      parsedRow.push([point[0], point[1], point[2]])
    }
    poles.push(parsedRow)
  }
  let weights = null
  if (value.weights !== null && value.weights !== undefined) {
    if (!Array.isArray(value.weights) || value.weights.length !== poles.length) return null
    weights = []
    for (let u = 0; u < value.weights.length; u += 1) {
      const row = value.weights[u]
      if (!Array.isArray(row) || row.length !== poles[u].length) return null
      if (!row.every((entry) => typeof entry === 'number' && Number.isFinite(entry) && entry > 0)) {
        return null
      }
      weights.push([...row])
    }
  }
  return {
    surfaceId: value.surfaceId,
    degreeU,
    degreeV,
    poles,
    weights,
    rational: value.rational === true || weights !== null,
    knotsU: isFiniteNumberArray(value.knotsU) ? [...value.knotsU] : [],
    knotsV: isFiniteNumberArray(value.knotsV) ? [...value.knotsV] : [],
    multiplicitiesU: isFiniteNumberArray(value.multiplicitiesU) ? [...value.multiplicitiesU] : [],
    multiplicitiesV: isFiniteNumberArray(value.multiplicitiesV) ? [...value.multiplicitiesV] : [],
    periodic: value.periodic === true,
  }
}

/**
 * 未修剪面响应 → 干净的显示面；畸形返回 null（视口不画、面板报原因）。
 *
 * `mesh.positions/indices` 是绘制硬前提；面积/包围盒可选（数字只在有限时保留）。
 */
export function normalizeUntrimmedFace(value) {
  if (!isRecord(value)) return null
  if (typeof value.surfaceId !== 'string' || value.surfaceId === '') return null
  if (typeof value.faceId !== 'string' || value.faceId === '') return null
  const mesh = isRecord(value.mesh) ? value.mesh : null
  if (mesh === null) return null
  const positions = mesh.positions
  const indices = mesh.indices
  if (!Array.isArray(positions) || !Array.isArray(indices)) return null
  if (positions.length < 9 || indices.length < 3) return null
  if (
    !positions.every((entry) => typeof entry === 'number' && Number.isFinite(entry)) ||
    !indices.every((entry) => Number.isInteger(entry) && entry >= 0)
  ) {
    return null
  }
  const bounds =
    isRecord(value.bounds) && isFiniteVec3(value.bounds.min) && isFiniteVec3(value.bounds.max)
      ? { min: [...value.bounds.min], max: [...value.bounds.max] }
      : null
  return {
    surfaceId: value.surfaceId,
    faceId: value.faceId,
    faceCount: Number.isInteger(value.faceCount) ? value.faceCount : 0,
    triangleCount: Number.isInteger(value.triangleCount) ? value.triangleCount : indices.length / 3,
    area: typeof value.area === 'number' && Number.isFinite(value.area) ? value.area : null,
    bounds,
    mesh: { positions: [...positions], indices: [...indices] },
  }
}

/** 拖动预览：`{u,v,position}` 覆盖对应极点的坐标（其余仍读控制网）。 */
function polePosition(net, u, v, override) {
  if (override !== null && override.u === u && override.v === v) return override.position
  return net.poles[u][v]
}

/**
 * 控制网线段（u 方向：固定 u、连相邻 v；v 方向：固定 v、连相邻 u）。
 *
 * 返回 `[[x0,y0,z0],[x1,y1,z1]]` 数组。拖动时传 `override` 只改被拖极点，
 * 视口据此画本地预览（不写服务端）。
 */
export function controlNetSegments(net, override = null) {
  if (!isRecord(net) || !Array.isArray(net.poles)) return []
  const segments = []
  const rows = net.poles.length
  const columns = rows === 0 ? 0 : net.poles[0]?.length ?? 0
  for (let u = 0; u < rows; u += 1) {
    for (let v = 0; v + 1 < columns; v += 1) {
      segments.push([
        polePosition(net, u, v, override),
        polePosition(net, u, v + 1, override),
      ])
    }
  }
  for (let v = 0; v < columns; v += 1) {
    for (let u = 0; u + 1 < rows; u += 1) {
      segments.push([
        polePosition(net, u, v, override),
        polePosition(net, u + 1, v, override),
      ])
    }
  }
  return segments
}

/** 极点列表（带 0 基 u/v 下标），视口画笔标记/拾取都用它。 */
export function controlNetPoles(net, override = null) {
  if (!isRecord(net) || !Array.isArray(net.poles)) return []
  const poles = []
  for (let u = 0; u < net.poles.length; u += 1) {
    const row = net.poles[u]
    for (let v = 0; v < row.length; v += 1) {
      const position = polePosition(net, u, v, override)
      poles.push({ u, v, position: [position[0], position[1], position[2]] })
    }
  }
  return poles
}

/** 控制网摘要（面板/通知共用一份文案）。 */
export function controlNetSummary(net) {
  if (!isRecord(net) || !Array.isArray(net.poles)) return '控制网：无'
  const rows = net.poles.length
  const columns = rows === 0 ? 0 : net.poles[0]?.length ?? 0
  const kind = net.rational === true ? '有理 B 样条' : '非有理 B 样条'
  return (
    `${kind}曲面 ${String(net.surfaceId)}：` +
    `${rows}×${columns} 极点（度 u=${String(net.degreeU)} / v=${String(net.degreeV)}）`
  )
}

/** 未修剪面摘要（面积来自 sidecar 的 GProp 积分，不是网格估算）。 */
export function untrimmedFaceSummary(face) {
  if (!isRecord(face)) return '未修剪面：未重建'
  const triangles = Number.isFinite(face.triangleCount) ? face.triangleCount : 0
  const area =
    typeof face.area === 'number' && Number.isFinite(face.area)
      ? `${face.area.toFixed(6)} m²`
      : '面积未知'
  return `未修剪面 ${String(face.faceId)}：${area}、${triangles} 三角形`
}

/**
 * 能力原因：可用返回 null，否则返回可直接显示的文案（命令 disabledReason）。
 *
 * `status` 是 `/api/native/surface/status` 的归一化结果；`null` 表示还没查过。
 * **不猜**：没查过就说在查，查过不可用就显示服务端原因原文。
 */
export function controlNetReason(status) {
  if (status === null || status === undefined) return '正在读取原生曲面能力（首次查询可能启动 sidecar）…'
  if (status.available === true) return null
  const reason =
    typeof status.reason === 'string' && status.reason.trim() !== ''
      ? status.reason.trim()
      : '原生曲面能力不可用（原因未知）。'
  return `原生控制网不可用：${reason}`
}

/**
 * 当前选择 → 原生 B 样条 poles（2×2，度 1/1）。
 *
 * 只接受**恰好 4 个角点的曲面向量**（平面四边面）：2×2 极点 + 双 1 度是双线性
 * 曲面，它**精确等于**这四个角围出的四边形，不是插值近似。其它曲面（拉伸/旋转/
 * 放样/扫掠/补丁）没有"角点"这一说，硬造一个控制网会得到与文档曲面不一致的
 * 形状——所以显式拒绝并说明为什么，而不是猜。
 */
export function buildControlNetSpecFromSelection(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  if (ids.length === 0) {
    return {
      ok: false,
      message:
        '先选中 1 张四角曲面（平面四边面），或用默认 3×3 控制网建临时 B 样条面；' +
        '原生控制网只支持 B 样条曲面，文档曲面不会自动变成控制网。',
    }
  }
  if (ids.length > 1) {
    return { ok: false, message: `控制网一次只处理 1 张曲面（当前选中 ${ids.length} 个对象）。` }
  }
  const object = findSurfaceObject(document, ids[0])
  if (object == null) {
    return { ok: false, message: `选中的对象 ${String(ids[0])} 已不存在，请重新选择。` }
  }
  if (!isSurfaceObject(object)) {
    return { ok: false, message: `选中的对象 ${String(ids[0])} 不是曲面，控制网只接受曲面。` }
  }
  const corners = surfaceCornersOf(document, object)
  if (corners === null) {
    return {
      ok: false,
      message:
        `曲面 ${String(object.id)}（${String(object.kind)}）没有 4 个角点，无法精确转成 2×2 控制网；` +
        '控制网只对 B 样条曲面有意义（平面四边面可精确转换）。',
    }
  }
  // 顺序：外边界环 c0→c1→c2→c3。u 沿 c0→c1，v 沿 c0→c3。
  const poles = [
    [corners[0], corners[3]],
    [corners[1], corners[2]],
  ]
  return {
    ok: true,
    objectId: object.id,
    spec: { poles, degreeU: 1, degreeV: 1 },
    corners,
  }
}

/** 选中的单个曲面对象（找不到返回 null；不做异常处理的两层判断）。 */
function findSurfaceObject(document, id) {
  if (document === null || typeof document !== 'object') return null
  const objects = Array.isArray(document.objects) ? document.objects : []
  const object = objects.find((candidate) => candidate?.id === id)
  if (object === undefined) return null
  return object
}

/**
 * 4 个角点：只有平面四边面（`planar-surface`，v4 外边界恰好 4 点）能精确转
 * 2×2 控制网。其余曲面返回 null（原因由调用方给）。
 *
 * 为什么不用 `surfaceGeometryOf`：它需要解析曲线引用，且对不可见/坏引用返回
 * null；这里只需要"文档里明确写着四个角"的简单事实，避免把坏引用误判成曲面。
 */
function surfaceCornersOf(document, object) {
  if (object?.kind !== 'planar-surface') return null
  if (!Array.isArray(object.boundaries) || object.boundaries.length !== 1) return null
  const boundary = object.boundaries[0]
  if (typeof boundary !== 'string') return null
  const objects = Array.isArray(document?.objects) ? document.objects : []
  const curve = objects.find((candidate) => candidate?.id === boundary)
  if (curve === undefined) return null
  const primitive = curvePrimitive(curve)
  if (primitive === undefined || primitive.kind !== 'polyline') return null
  const points = primitive.vertices
  if (points.length !== 4) return null
  const corners = []
  for (const point of points) {
    if (!isFiniteVec3(point)) return null
    corners.push([point[0], point[1], point[2]])
  }
  return corners
}

/** SetPole 请求体校验（u/v 非负整数、point 有限）；不合法返回可读原因。 */
export function buildPoleEditPayload(surfaceId, u, v, point) {
  if (typeof surfaceId !== 'string' || surfaceId === '') {
    return { ok: false, message: '控制网曲面 id 为空；先建/显示控制网后再移动极点。' }
  }
  if (!Number.isInteger(u) || u < 0) return { ok: false, message: `极点行下标 u 必须是 >=0 的整数（实际 ${String(u)}）。` }
  if (!Number.isInteger(v) || v < 0) return { ok: false, message: `极点列下标 v 必须是 >=0 的整数（实际 ${String(v)}）。` }
  if (!isFiniteVec3(point)) return { ok: false, message: '极点坐标必须是 3 个有限数值（米）。' }
  return { ok: true, payload: { surfaceId, u, v, point: [point[0], point[1], point[2]] } }
}

/** 摘要：当前控制网 + 未修剪面的可读状态（面板/通知共用）。 */
export function describeControlNetState(state) {
  if (state === null || state === undefined) return '控制网：未创建'
  if (state.error !== null && state.error !== undefined) return `控制网错误：${String(state.error)}`
  if (state.net === null || state.net === undefined) {
    return state.status !== null && state.status.available === false
      ? controlNetReason(state.status) ?? '控制网：不可用'
      : '控制网：未创建'
  }
  const parts = [controlNetSummary(state.net)]
  if (state.face !== null && state.face !== undefined) parts.push(untrimmedFaceSummary(state.face))
  return parts.join('；')
}

function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `native-surface-http-${status}`
        : 'native-surface-request-failed'
  const message =
    typeof error.message === 'string' && error.message.trim() !== ''
      ? error.message.trim()
      : status === 503
        ? '原生曲面暂不可用（HTTP 503）；检查 BIO_OCCT_NATIVE_BIN 与 sidecar 构建。'
        : status > 0
          ? `原生曲面请求失败（HTTP ${status}）。`
          : '原生曲面请求失败。'
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/**
 * 原生控制网会话：能力查询 → 建面/读网/改极点/重建未修剪面/关闭。
 *
 * 状态只有一份（`net` / `face` / `status`），订阅者（视口/面板）读同一份快照；
 * 失败原样保留服务端 message，不拿上一版控制网冒充新结果。所有操作串行化：
 * 拖动时连续拖会快速发请求，乱序响应会让画面跳回旧极点。
 */
export function createControlNetSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()
  const state = {
    status: null,
    loading: false,
    busy: false,
    net: null,
    face: null,
    error: null,
    lastPole: null,
  }
  let chain = Promise.resolve()
  let released = false

  function snapshot() {
    return {
      status: state.status,
      loading: state.loading,
      busy: state.busy,
      net: state.net,
      face: state.face,
      error: state.error,
      lastPole: state.lastPole === null ? null : { ...state.lastPole },
      text: describeControlNetState(state),
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 控制网会话订阅者失败', error)
      }
    }
    options.onChange?.(value)
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function getState() {
    return snapshot()
  }

  /** 视口用：未修剪面的网格（大数组不放进公开快照，避免每帧序列化）。 */
  function getFace() {
    return state.face
  }

  function getNet() {
    return state.net
  }

  function serialize(task) {
    const run = chain.then(task)
    chain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async function requestJson(path, request = {}) {
    let response
    try {
      response = await fetchImpl(path, {
        method: request.method ?? 'GET',
        headers: { accept: 'application/json' },
        ...(request.body === undefined
          ? {}
          : {
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify(request.body),
            }),
      })
    } catch (error) {
      return {
        ok: false,
        code: 'native-surface-network-error',
        message: `原生曲面请求失败：${messageOf(error)}`,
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

  function setError(message, code = 'native-surface-failed') {
    state.error = message
    state.busy = false
    emit()
    return { ok: false, code, message }
  }

  function applyResult(payload) {
    const net = normalizeControlNet(payload?.controlNet)
    if (net === null) {
      return setError(
        '原生 sidecar 返回的控制网无法识别（缺 poles/degree 或坐标非法）。',
        'native-surface-invalid',
      )
    }
    const face = normalizeUntrimmedFace(payload?.face)
    if (face === null) {
      return setError(
        '原生 sidecar 返回的未修剪面无法识别（缺 mesh.positions/indices）。',
        'native-surface-invalid',
      )
    }
    state.net = net
    state.face = face
    state.error = null
    state.busy = false
    emit()
    return { ok: true, net, face }
  }

  /** 查询能力；不可用是**值**，不抛（状态栏/命令禁用都靠它）。 */
  function refreshStatus() {
    return serialize(async () => {
      state.loading = true
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.status, { method: 'GET' })
      state.loading = false
      if (!result.ok) {
        // 查询失败也记成"不可用 + 原文原因"：命令应被禁用，而不是假装可用。
        state.status = { available: false, reason: result.message }
        emit()
        return { ok: false, code: result.code, message: result.message }
      }
      const payload = result.payload
      state.status = {
        available: payload.available === true,
        ...(typeof payload.reason === 'string' && payload.reason !== ''
          ? { reason: payload.reason }
          : {}),
        ...(typeof payload.binPath === 'string' ? { binPath: payload.binPath } : {}),
        ...(typeof payload.occtVersion === 'string' ? { occtVersion: payload.occtVersion } : {}),
        // P274：命令层要按**实际绑定**的能力项启用/禁用，不拿 available
        // 代替。缺字段一律按 false（旧 sidecar 没有该能力）。
        meshToBrep: payload.meshToBrep === true,
        brepFillet: payload.brepFillet === true,
        surfaceNetwork: payload.surfaceNetwork === true,
        surfaceMatch: payload.surfaceMatch === true,
      }
      emit()
      return { ok: true, status: state.status }
    })
  }

  /** 建 B 样条曲面（create + 读控制网 + 未修剪面，一条请求）。 */
  function create(spec) {
    return serialize(async () => {
      state.busy = true
      state.error = null
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.create, {
        method: 'POST',
        body: spec,
      })
      if (!result.ok) return setError(result.message, result.code)
      const applied = applyResult(result.payload)
      if (applied.ok === true) state.lastPole = null
      return applied
    })
  }

  /**
   * 曲线网建面（P274 NetworkSrf）：2–4 条曲线 → 一张 B 样条面快照。
   *
   * 不写入文档，也不改控制网状态：调用方拿到 `snapshot` 后自己建成
   * `polysurface`（一条 undo）。失败（端点不接/面无效/无 binary）原样返回
   * 服务端 message，不返回空网格或近似面。
   */
  function networkSurface(spec) {
    return serialize(async () => {
      state.busy = true
      state.error = null
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.network, {
        method: 'POST',
        body: spec,
      })
      state.busy = false
      if (!result.ok) return setError(result.message, result.code)
      const snapshot = result.payload?.snapshot
      if (!isRecord(snapshot) || !isBrepSnapshot(snapshot.brep)) {
        return setError(
          '原生 sidecar 返回的曲线网结果无法识别（缺 brep{codec, dataBase64}/网格快照）。',
          'native-surface-invalid',
        )
      }
      state.error = null
      emit()
      return { ok: true, snapshot }
    })
  }

  /**
   * 曲面匹配（P306 MatchSrf）：两张非有理 NURBS 控制网面 → 匹配后的源极点快照。
   *
   * 不写文档：调用方拿到 `snapshot` 后把 `poles` 写回源曲面（一条 undo）。
   * 两侧规格无法精确匹配（沿边/跨边界次数或极点数目不同、有理曲面）由
   * sidecar 返回可操作 422 原文，客户端不做近似。
   */
  function matchSurface(spec) {
    return serialize(async () => {
      state.busy = true
      state.error = null
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.match, {
        method: 'POST',
        body: spec,
      })
      state.busy = false
      if (!result.ok) return setError(result.message, result.code)
      const snapshot = result.payload?.snapshot
      if (
        !isRecord(snapshot) ||
        !isBrepSnapshot(snapshot.brep) ||
        !Array.isArray(snapshot.poles)
      ) {
        return setError(
          '原生 sidecar 返回的匹配结果无法识别（缺 brep{codec, dataBase64}/poles 快照）。',
          'native-surface-invalid',
        )
      }
      state.error = null
      emit()
      return { ok: true, snapshot }
    })
  }

  /** 改一个极点（服务端同时重建未修剪面）。 */
  function setPole(u, v, point) {
    return serialize(async () => {
      const surfaceId = state.net?.surfaceId
      const built = buildPoleEditPayload(surfaceId, u, v, point)
      if (!built.ok) return setError(built.message, 'native-surface-invalid')
      state.busy = true
      state.error = null
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.pole, {
        method: 'POST',
        body: built.payload,
      })
      if (!result.ok) return setError(result.message, result.code)
      const applied = applyResult(result.payload)
      if (applied.ok === true) state.lastPole = { u, v, position: [...point] }
      return applied
    })
  }

  /** 重建未修剪面（只刷新显示；控制网不变）。 */
  function untrim() {
    return serialize(async () => {
      const surfaceId = state.net?.surfaceId
      if (typeof surfaceId !== 'string' || surfaceId === '') {
        return setError(
          '还没有控制网曲面；先「控制网曲面…」建一张。',
          'native-surface-not-created',
        )
      }
      state.busy = true
      state.error = null
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.untrim, {
        method: 'POST',
        body: { surfaceId, tessellation: { lod: 'medium' } },
      })
      if (!result.ok) return setError(result.message, result.code)
      const face = normalizeUntrimmedFace(result.payload?.face)
      if (face === null) {
        return setError(
          '原生 sidecar 返回的未修剪面无法识别（缺 mesh）。',
          'native-surface-invalid',
        )
      }
      state.face = face
      state.error = null
      state.busy = false
      emit()
      return { ok: true, face }
    })
  }

  /** 读控制网（不重建面）；用于刷新/诊断。 */
  function read() {
    return serialize(async () => {
      const surfaceId = state.net?.surfaceId
      if (typeof surfaceId !== 'string' || surfaceId === '') {
        return setError(
          '还没有控制网曲面；先「控制网曲面…」建一张。',
          'native-surface-not-created',
        )
      }
      state.busy = true
      emit()
      const result = await requestJson(CONTROL_NET_ENDPOINTS.read, {
        method: 'POST',
        body: { surfaceId },
      })
      if (!result.ok) return setError(result.message, result.code)
      const net = normalizeControlNet(result.payload?.controlNet)
      if (net === null) {
        return setError(
          '原生 sidecar 返回的控制网无法识别（缺 poles/degree）。',
          'native-surface-invalid',
        )
      }
      state.net = net
      state.error = null
      state.busy = false
      emit()
      return { ok: true, net }
    })
  }

  /** 关闭原生内核（释放 session/进程）并清空覆盖层数据。 */
  function close() {
    return serialize(async () => {
      // 先清本地：即使服务端 close 失败，画面也不该留着一张"已关"的控制网。
      state.net = null
      state.face = null
      state.lastPole = null
      const result = await requestJson(CONTROL_NET_ENDPOINTS.close, {
        method: 'POST',
        body: {},
      })
      state.busy = false
      if (!result.ok) {
        state.error = result.message
        emit()
        return { ok: false, code: result.code, message: result.message }
      }
      state.error = null
      emit()
      return { ok: true, closed: result.payload?.closed === true }
    })
  }

  /** 结束会话（插件卸载/切 profile）：不再接受请求，监听清空。 */
  function release() {
    released = true
    listeners.clear()
  }

  /** 会话已释放时所有操作都失败（不留悬挂的覆盖层数据）。 */
  function guard(run) {
    return (...args) => {
      if (released) {
        return Promise.resolve({
          ok: false,
          code: 'native-surface-released',
          message: '控制网会话已释放。',
        })
      }
      return run(...args)
    }
  }

  return {
    subscribe,
    getState,
    getNet,
    getFace,
    refreshStatus: guard(refreshStatus),
    create: guard(create),
    networkSurface: guard(networkSurface),
    matchSurface: guard(matchSurface),
    setPole: guard(setPole),
    untrim: guard(untrim),
    read: guard(read),
    close: guard(close),
    release,
    endpoints: CONTROL_NET_ENDPOINTS,
  }
}
