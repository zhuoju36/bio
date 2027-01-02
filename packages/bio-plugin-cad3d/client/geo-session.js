/**
 * 几何文档的**客户端会话**：数据在服务端，选择/忙闲/错误在这里。
 *
 * ```
 * 命令 / 对话框 / 面板 ─┐
 *                      ├─ geoSession ── /api/geo/* ── bio-geo-model
 * 视口覆盖层（three）  ─┘   ├─ document（服务端返回的整份文档）
 *                          ├─ history（canUndo / canRedo / depth）
 *                          ├─ selectedId（视口与列表共享同一份选择）
 *                          └─ 失败原文（命令/对话框直接显示，不加工）
 * ```
 *
 * 本文件不 import three、不碰 DOM，因此能在 Node 里用 mock fetch 直接测。
 * 所有动作返回 `{ok:false, code, message}` 而不是抛异常；409 额外带
 * `referrers`，命令据此把"被谁引用"原样告诉用户。
 *
 * 关键约束：
 *  - **没有文档不伪造对象**：未加载时写操作直接拒绝；
 *  - 每次成功写入都用响应里的 `document` 整体替换，不在客户端做增量合并——
 *    服务端才是 id/计数器/引用的唯一事实来源；
 *  - undo/redo 后如果选中的对象已不存在，选择自动清空。
 */

import {
  GEO_KIND_LABELS,
  effectiveGeoStyle,
  findLayer,
  findObject,
  isArchDocument,
  objectCount,
} from './geo-model.js'
import { controlPointGroups } from './geo-controlpoints.js'
import {
  controlPointSelectionKey,
  normalizeControlPointSelectionSet,
} from './geo-controlpoint-edit.js'
import { t } from './i18n.js'

/** `/api/geo/*` 端点（与 docs/p169-geo-foundation.md §4、P171 图层路由一致）。 */
export const GEO_ENDPOINTS = Object.freeze({
  state: '/api/geo/state',
  objects: '/api/geo/objects',
  objectsBatch: '/api/geo/objects/batch',
  update: '/api/geo/update',
  /** 批量更新（M7）：一次提交多个 patch，服务端写成一条 undo。 */
  updateBatch: '/api/geo/update/batch',
  /** 文档级元数据（阶段 2）：{userStrings?, userData?}，一次写 = 一条 undo。 */
  document: '/api/geo/document',
  /** R6：几何组 / 命名选择集（一次动作数组 = 一条 undo；响应是 full document）。 */
  groups: '/api/geo/groups',
  selectionSets: '/api/geo/selection-sets',
  delete: '/api/geo/delete',
  layers: '/api/geo/layers',
  layerUpdate: '/api/geo/layers/update',
  layerDelete: '/api/geo/layers/delete',
  layerCurrent: '/api/geo/layers/current',
  layerAssign: '/api/geo/layers/assign',
  undo: '/api/geo/undo',
  redo: '/api/geo/redo',
  save: '/api/geo/save',
  saveAs: '/api/geo/save-as',
  open: '/api/geo/open',
  new: '/api/geo/new',
  /** 3dm 交换（M6/P183）：导入替换当前文档，导出当前文档。 */
  import3dm: '/api/geo/import-3dm',
  export3dm: '/api/geo/export-3dm',
  importDxf: '/api/geo/import-dxf',
  exportDxf: '/api/geo/export-dxf',
  /** 块实例炸开（P237/B1）：{id} → {created, deleted, warnings, document, history}。 */
  blockExplode: '/api/geo/block/explode',
  /** 块定义编辑（P251/B3）：打开/保存/取消；保存 = 真实文档的一条 undo。 */
  blockEditOpen: '/api/geo/block/edit/open',
  blockEditSave: '/api/geo/block/edit/save',
  blockEditCancel: '/api/geo/block/edit/cancel',
  /** 脚本事务（M8/P185）：{actions} 原子执行、一条 undo。 */
  // 多重曲面重建（P266）：面级编辑后把内核重新捕获的完整快照写回同一个对象。
  recapturePolySurface: '/api/geo/polysurfaces/recapture',
  script: '/api/geo/script',
  /** AI 工具表 / 调用（M8/P185）。 */
  aiTools: '/api/geo/ai/tools',
  aiCall: '/api/geo/ai/call',
})

const EMPTY_HISTORY = Object.freeze({ canUndo: false, canRedo: false, depth: 0 })

const BASE64_CHUNK_BYTES = 0x8000

/** 字节 → 标准 base64（分块编码；大 3dm 不走 `String.fromCharCode(...all)`）。 */
function bytesToBase64(bytes) {
  if (bytes.length === 0) return ''
  const parts = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.length))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

/**
 * 导入入参 → `POST /api/geo/import-*` 的请求载荷（M0 统一文件 IO）。
 *
 * 接受四种形态（向后兼容）：
 *  - 旧：base64 字符串；
 *  - 旧：`{ bytesBase64 }`；
 *  - 新：`{ kind:'path', path, name? }` → `{source:{kind:'path',…}}`；
 *  - 新：`{ kind:'upload', name, bytes | bytesBase64 }` → `{source:{kind:'upload',…}}`。
 *
 * @returns {{ok:true,payload:object} | {ok:false,message:string}}
 */
export function fileSourcePayloadOf(input) {
  if (typeof input === 'string') {
    if (input === '') {
      return { ok: false, message: t('cad3d.session.import-requires-file-bytes-base64') }
    }
    return { ok: true, payload: { bytesBase64: input } }
  }
  if (!isRecord(input)) {
    return { ok: false, message: t('cad3d.session.import-requires-a-file-source-base64-or-kind') }
  }
  if (input.kind === 'path') {
    if (typeof input.path !== 'string' || input.path.trim() === '') {
      return { ok: false, message: t('cad3d.session.the-path-source-is-missing-path-an-absolute') }
    }
    const source = { kind: 'path', path: input.path.trim() }
    if (typeof input.name === 'string' && input.name.trim() !== '') {
      source.name = input.name.trim()
    }
    return { ok: true, payload: { source } }
  }
  if (input.kind === 'upload') {
    let bytesBase64 = typeof input.bytesBase64 === 'string' ? input.bytesBase64 : ''
    if (bytesBase64 === '' && input.bytes instanceof Uint8Array) {
      bytesBase64 = bytesToBase64(input.bytes)
    }
    if (bytesBase64 === '') {
      return { ok: false, message: t('cad3d.session.the-upload-source-is-missing-file-bytes-bytes') }
    }
    const name =
      typeof input.name === 'string' && input.name.trim() !== ''
        ? input.name.trim()
        : 'upload.bin'
    return { ok: true, payload: { source: { kind: 'upload', name, bytesBase64 } } }
  }
  if (typeof input.bytesBase64 === 'string' && input.bytesBase64 !== '') {
    return { ok: true, payload: { bytesBase64: input.bytesBase64 } }
  }
  return { ok: false, message: t('cad3d.session.import-requires-file-bytes-base64') }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 初等提示里可以写成“点 id”的字段：命令层习惯先选点再建曲线，HTTP 的
 * `primitive` 只接受坐标，所以发请求前在这里统一解析。
 *
 * 注意弧/椭圆：圆心字段可解析，但半径/法向/角度必须由命令层算好——提示里
 * 不接受点 id 之外的占位值，解析不到就原样下发，让服务端返回 422 原文。
 */
const PRIMITIVE_POINT_FIELDS = Object.freeze({
  line: ['start', 'end'],
  polyline: ['vertices'],
  circle: ['center'],
  arc: ['center'],
  ellipse: ['center'],
  spline: ['fitPoints'],
})

function pointCoordinates(document, value) {
  if (typeof value !== 'string' || !Array.isArray(document?.objects)) return undefined
  const object = findObject(document, value)
  if (object?.kind !== 'point' || !Array.isArray(object.point)) return undefined
  const point = object.point
  if (point.length !== 3 || !point.every((entry) => Number.isFinite(entry))) return undefined
  return [point[0], point[1], point[2]]
}

/**
 * 曲线创建请求的点 id 归一化（曲线统一后唯一形态是 `nurbs-curve + primitive`）。
 *
 * 旧命令的 `{kind:'line'}` 已不存在；`primitive` 里的坐标/点 id 都在这里统一成
 * 坐标。解析不到的点保持原样，让服务端 422，客户端不伪造坐标。
 */
function resolveCurvePayload(document, payload) {
  if (!isRecord(payload) || payload.kind !== 'nurbs-curve') return payload
  if (!isRecord(payload.primitive)) return payload
  const primitive = payload.primitive
  const fields = PRIMITIVE_POINT_FIELDS[primitive.kind]
  if (fields === undefined) return payload
  const nextPrimitive = { ...primitive }
  for (const field of fields) {
    const value = primitive[field]
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every((entry) => Array.isArray(entry))) continue
      const resolved = value.map((entry) => pointCoordinates(document, entry))
      if (resolved.every((entry) => entry !== undefined)) nextPrimitive[field] = resolved
      continue
    }
    const coordinates = pointCoordinates(document, value)
    if (coordinates !== undefined) nextPrimitive[field] = coordinates
  }
  return { ...payload, primitive: nextPrimitive }
}

/**
 * 虚拟控制点选中态归一化：曲线/组/序号必须在当前文档里仍存在。
 *
 * v3 曲线的控制点没有对象 id，不能放进 `selectedIds` 冒充可选对象；这个
 * 独立选中态只描述“哪条曲线的第几组第几个控制点”，文档变化/undo 后按同一
 * 规则重新校验，失效就清空。
 */
export function normalizeControlPointSelection(document, selection) {
  if (!isRecord(selection)) return null
  const curveId = selection.curveId
  if (typeof curveId !== 'string' || curveId === '') return null
  const info = controlPointGroups(document, curveId)
  const groupIndex = Number.isInteger(selection.groupIndex) ? selection.groupIndex : 0
  const group = info.groups[groupIndex]
  if (group === undefined) return null
  const pointIndex = Number.isInteger(selection.pointIndex) ? selection.pointIndex : null
  if (pointIndex === null || pointIndex < 0 || pointIndex >= (group.pointCount ?? 0)) {
    return null
  }
  return { curveId, groupIndex, pointIndex }
}

/** 两个控制点选中态是否相同（避免无意义 emit）。 */
function sameControlPointSelection(a, b) {
  if (a === null || b === null) return a === b
  return (
    a.curveId === b.curveId && a.groupIndex === b.groupIndex && a.pointIndex === b.pointIndex
  )
}

/** 两个多选集合是否相同（按顺序比较）。 */
function sameControlPointSelectionSet(a, b) {
  if (a.length !== b.length) return false
  return a.every((entry, index) => sameControlPointSelection(entry, b[index]))
}

/**
 * 多选集合在对象选择里的“锚点”：虚拟控制点 = 所属曲线 id，点引用控制点 =
 * 底层 point id（与旧单选行为一致，属性面板/Gumball 都按它认对象）。
 */
function controlPointOwnerIds(document, entries) {
  const ids = []
  for (const entry of entries) {
    if (typeof entry?.curveId !== 'string') continue
    const info = controlPointGroups(document, entry.curveId)
    const group = info.groups[entry.groupIndex]
    const owner =
      group?.virtual === true
        ? entry.curveId
        : group?.pointIds?.[entry.pointIndex] ?? entry.curveId
    if (!ids.includes(owner)) ids.push(owner)
  }
  return ids
}

/** 这个控制点是否属于 v3 虚拟控制点组（曲线自带坐标）。 */
function entryVirtual(document, entry) {
  if (typeof entry?.curveId !== 'string') return false
  const info = controlPointGroups(document, entry.curveId)
  return info.groups[entry.groupIndex]?.virtual === true
}

/**
 * 选择换成别的对象时，控制点集合必须跟着失效；否则面板会拿旧曲线/旧点号的
 * 控制点坐标配新对象的属性。
 *
 * 保留条件：新对象选择里仍包含集合的每个“锚点”（虚拟点是曲线，点引用是点）。
 */
function controlPointSelectionKept(document, entries, nextIds) {
  if (entries.length === 0) return true
  const owners = controlPointOwnerIds(document, entries)
  if (owners.length === 0) return false
  return owners.every((id) => nextIds.includes(id))
}

function emptyState() {
  return {
    document: null,
    /** 服务端文档修订号（P1）：客户端用它丢弃过期/重复的增量响应。 */
    revision: 0,
    history: { ...EMPTY_HISTORY },
    selectedId: null,
    selectedIds: [],
    controlPointSelection: null,
    /** 多选控制点集合（P292）：顺序 = 用户加选顺序，第一项不一定等于焦点。 */
    controlPointSelectionSet: [],
    selectedLayerId: null,
    /** 块定义编辑会话（P251）：`null` = 普通文档模式。 */
    blockEdit: null,
    loaded: false,
    busy: false,
    status: 'idle',
    lastError: null,
    /**
     * 最近一次成功写入的**形状提示**（P301）。只在客户端内部用于“删除只脏更新”
     * 优化：`{kind:'delete', ids}` 告诉视口“新文档 = 旧文档减掉这些对象”，
     * 视口据此跳过全量重建。其它写操作/undo/load 都置 null，退化为通用重建。
     */
    lastMutation: null,
    /**
     * 最近一次 delta 落地的增量摘要（P2 场景增量）：`{revision, changedIds,
     * deletedIds, structural, structuralReason}`。视口据此只更新变化对象；
     * full 响应/load/import/undo 之外的非 delta 路径都置 null。
     */
    lastDelta: null,
  }
}

/** 服务端 `blockEdit` → 客户端视图；形状不合法一律当“不在块编辑”。 */
function normalizeBlockEdit(value) {
  if (!isRecord(value)) return null
  if (typeof value.definitionId !== 'string' || value.definitionId === '') return null
  return {
    definitionId: value.definitionId,
    name: typeof value.name === 'string' ? value.name : '',
    layerId: typeof value.layerId === 'string' ? value.layerId : '',
    objectCount: Number.isInteger(value.objectCount) && value.objectCount >= 0 ? value.objectCount : 0,
  }
}

/** 块编辑会话是否变化（进入/离开/切定义/对象数变化都要让视口走全量）。 */
function sameBlockEdit(a, b) {
  if (a === null || b === null) return a === b
  return (
    a.definitionId === b.definitionId &&
    a.name === b.name &&
    a.layerId === b.layerId &&
    a.objectCount === b.objectCount
  )
}

/**
 * 服务端 revision → 非负整数。full 响应缺 revision（旧服务端/旧测试替身）时
 * 保留当前值：换文档的 open/import 不会因为缺字段把客户端退回 0，下一次
 * delta 的“比当前旧”判断也不会误伤。
 */
function normalizeRevision(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

function normalizeHistory(value) {
  if (!isRecord(value)) return { ...EMPTY_HISTORY }
  const history = {
    canUndo: value.canUndo === true,
    canRedo: value.canRedo === true,
    depth: Number.isInteger(value.depth) && value.depth >= 0 ? value.depth : 0,
  }
  if (typeof value.undoLabel === 'string' && value.undoLabel !== '') history.undoLabel = value.undoLabel
  if (typeof value.redoLabel === 'string' && value.redoLabel !== '') history.redoLabel = value.redoLabel
  return history
}

/**
 * 3dm 响应里的 warnings → 非空字符串数组。
 *
 * 服务端保证是字符串数组，但客户端不把“形状可信”当成前提：界面只显示
 * 真正可读的条目，`null`/空串进了 toast 只会变成一句没头没尾的“告警：”。
 */
function normalizeWarnings(value) {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string' && item.trim() !== '')
}

/** 引用者列表 → `cv-1 直线、sf-3 面`（没有名称时用类型名）。 */
export function formatReferrers(referrers) {
  if (!Array.isArray(referrers)) return ''
  const parts = []
  for (const referrer of referrers) {
    if (!isRecord(referrer) || typeof referrer.id !== 'string' || referrer.id === '') continue
    if (typeof referrer.name === 'string' && referrer.name.trim() !== '') {
      parts.push(`${referrer.id}（${referrer.name.trim()}）`)
      continue
    }
    const kind = typeof referrer.kind === 'string' ? referrer.kind : ''
    const label = GEO_KIND_LABELS[kind] ?? kind
    parts.push(label === '' ? referrer.id : `${referrer.id} ${label}`)
  }
  return parts.join('、')
}

/**
 * 创建几何会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {(snapshot:object)=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()

  let state = emptyState()

  function snapshot() {
    return {
      document: state.document,
      revision: state.revision,
      history: { ...state.history },
      selectedId: state.selectedId,
      selectedIds: [...state.selectedIds],
      controlPointSelection:
        state.controlPointSelection === null ? null : { ...state.controlPointSelection },
      controlPointSelectionSet: state.controlPointSelectionSet.map((entry) => ({ ...entry })),
      selectedLayerId: state.selectedLayerId,
      blockEdit: state.blockEdit === null ? null : { ...state.blockEdit },
      loaded: state.loaded,
      busy: state.busy,
      status: state.status,
      lastError: state.lastError,
      lastMutation:
        state.lastMutation === null
          ? null
          : { kind: state.lastMutation.kind, ids: [...state.lastMutation.ids] },
      lastDelta:
        state.lastDelta === null
          ? null
          : {
              ...state.lastDelta,
              changedIds: [...state.lastDelta.changedIds],
              deletedIds: [...state.lastDelta.deletedIds],
              addedIds: [...state.lastDelta.addedIds],
            },
      objectCount: objectCount(state.document),
    }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        // 一个订阅者（视口/面板）出错不能拖垮其它订阅者与命令。
        console.warn('[bio-plugin-cad3d] 几何会话订阅者失败', error)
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

  function fail(message, code = 'geo-request-failed', extra = {}) {
    const text =
      typeof message === 'string' && message.trim() !== '' ? message.trim() : t('cad3d.session.geometry-operation-failed')
    state.lastError = text
    return { ok: false, code, message: text, ...extra }
  }

  /** 把非 2xx / `{ok:false}` 折成带原文的失败；409 额外保留 referrers。 */
  function failureFromResponse(status, body, path = '') {
    const error = isRecord(body) && isRecord(body.error) ? body.error : {}
    const code =
      typeof error.code === 'string' && error.code !== ''
        ? error.code
        : status > 0
          ? `geo-http-${status}`
          : 'geo-request-failed'
    let message =
      typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
    if (message === '') {
      message =
        status >= 500
          ? t('cad3d.session.geometry-service-is-temporarily-unavailable', { p0: status })
          : status > 0
            ? t('cad3d.session.geometry-request-failed-http-p0', { p0: status })
            : t('cad3d.session.geometry-request-failed')
    }
    const referrers =
      isRecord(error) && Array.isArray(error.referrers)
        ? error.referrers
            .filter((item) => isRecord(item) && typeof item.id === 'string')
            .map((item) => ({
              id: item.id,
              kind: typeof item.kind === 'string' ? item.kind : '',
              ...(typeof item.name === 'string' && item.name !== '' ? { name: item.name } : {}),
            }))
        : []
    // 图层 409 带 layerId / objectIds：面板要能直接列出“哪一层、哪些对象”。
    const objectIds =
      isRecord(error) && Array.isArray(error.objectIds)
        ? error.objectIds.filter((item) => typeof item === 'string' && item !== '')
        : []
    const layerId =
      isRecord(error) && typeof error.layerId === 'string' && error.layerId !== ''
        ? error.layerId
        : undefined
    // 服务端可能只给码不给引用者文案；客户端统一补一句，验收能直接读到 id。
    if (code === 'geo-in-use') {
      const list = formatReferrers(referrers)
      if (list !== '' && !message.includes(list)) message = t('cad3d.session.p0-referenced-by-p1', { p0: message, p1: list })
    }
    // geo-layer-in-use 的 message 正常已含 objectIds；缺了才补，避免重复一大串 id。
    if (code === 'geo-layer-in-use' && objectIds.length > 0 && !message.includes(objectIds[0])) {
      message = t('cad3d.session.p0-objects-p1', { p0: message, p1: objectIds.join(', ') })
    }
    // P301：旧服务端（P294 之前）没有 `/api/geo/import-dxf`，会回 404
    // `geo-unknown-route`。原文“接口不存在”对用户没有可操作性，且很容易被
    // 当成“功能没做”；DXF 端点单独换成可执行的排查说明（重启服务端）。
    if (
      status === 404 &&
      (path === GEO_ENDPOINTS.importDxf || path === GEO_ENDPOINTS.exportDxf)
    ) {
      const action = path === GEO_ENDPOINTS.importDxf ? t('cad3d.session.import') : t('cad3d.dialog.export')
      message =
        t('cad3d.session.dxf-p0-endpoint-is-unavailable-the-server-has', { p0: action, p1: path }) +
        t('cad3d.session.or-the-current-profile-does-not-mount-that')
    }
    const result = { ok: false, code, message, status, referrers }
    if (objectIds.length > 0) result.objectIds = objectIds
    if (layerId !== undefined) result.layerId = layerId
    if (typeof error.field === 'string' && error.field !== '') result.field = error.field
    return result
  }

  /**
   * 统一请求入口。
   *
   * `delta=true` 时带 `X-Bio-Delta: 1`：只对**写端点**开启；读端点与 open/
   * import/load 仍走 full（一次请求拿整份文档）。旧服务端会忽略这个头并回
   * full，`applyWritePayload` 两种形状都能落地。
   *
   * @param {string} path
   * @param {{method?:string, payload?:object, delta?:boolean}} [request]
   */
  async function requestJson(path, request = {}) {
    const method = request.method ?? 'POST'
    const baseHeaders = { accept: 'application/json' }
    if (request.delta === true) baseHeaders['x-bio-delta'] = '1'
    const init = {
      method,
      headers: baseHeaders,
      ...(request.payload === undefined
        ? {}
        : {
            headers: { ...baseHeaders, 'content-type': 'application/json' },
            body: JSON.stringify(request.payload),
          }),
    }
    let response
    try {
      response = await fetchImpl(path, init)
    } catch (error) {
      return fail(t('cad3d.session.geometry-service-request-failed-p0', { p0: messageOf(error) }), 'geo-network-error')
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok) return failureFromResponse(response.status, body, path)
    if (!isRecord(body) || body.ok !== true) {
      return failureFromResponse(response.status, body, path)
    }
    return { ok: true, payload: body }
  }

  /**
   * 可选中对象：存在、ByLayer 可见、未锁定。隐藏/锁定后选择要被清掉——
   * 否则属性面板会显示一个用户其实点不中、也编辑不了的对象。
   */
  function isSelectable(document, id) {
    if (id === null || !isArchDocument(document)) return false
    const object = findObject(document, id)
    if (object === undefined) return false
    const style = effectiveGeoStyle(document, object)
    return style.visible && !style.locked
  }

  /** 过滤/去重选中 id；顺序保留（第一个成为主选择 selectedId）。 */
  function normalizeSelection(document, ids) {
    const result = []
    const seen = new Set()
    for (const id of ids) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue
      if (!isSelectable(document, id)) continue
      seen.add(id)
      result.push(id)
    }
    return result
  }

  /** 把选择写进状态；只有真的变化才 emit（避免面板无意义重绘）。 */
  function commitSelection(next) {
    const previous = state.selectedIds
    // 选择换成别的对象时，控制点集合必须跟着失效；否则面板会拿旧曲线的
    // 控制点坐标配新对象的属性。
    const cleared =
      !controlPointSelectionKept(state.document, state.controlPointSelectionSet, next)
    if (cleared) {
      state.controlPointSelection = null
      state.controlPointSelectionSet = []
    }
    const changed =
      previous.length !== next.length || previous.some((id, index) => id !== next[index])
    if (!changed) {
      if (cleared) emit()
      return state.selectedId
    }
    state.selectedIds = next
    state.selectedId = next[0] ?? null
    emit()
    return state.selectedId
  }

  /**
   * 用一份**完整文档**替换状态（full 响应 / state / open / import 共用）。
   *
   * @param {object} payload
   * @param {{select?:string|null, keepSelection?:boolean,
   *   mutation?:{kind:string, ids:string[]}}} [selection]
   */
  function applyDocument(payload, selection = {}) {
    if (!isArchDocument(payload?.document)) {
      return fail(t('cad3d.session.the-document-returned-by-the-geometry-service'), 'geo-invalid-response')
    }
    return commitDocument(payload.document, payload, selection)
  }

  /**
   * 状态落地的唯一出口：full 与 delta 只在“怎么得到 document”上不同，选择/
   * 控制点/块编辑/lastMutation 的归一化必须走同一份代码，否则两条路径迟早漂移。
   */
  function commitDocument(document, payload, selection = {}, delta = null) {
    // 形状提示只对“这次响应”有效：任何其它写入/undo/load 都不能让视口继续
    // 按上一次删除做增量更新（否则会少画刚恢复/新建的对象）。
    state.lastDelta = delta
    state.lastMutation =
      selection.mutation !== undefined &&
      Array.isArray(selection.mutation.ids) &&
      selection.mutation.ids.every((id) => typeof id === 'string')
        ? { kind: selection.mutation.kind, ids: [...selection.mutation.ids] }
        : null
    const previousSelection = [...state.selectedIds]
    state.document = document
    state.history = normalizeHistory(payload.history)
    state.revision = normalizeRevision(payload.revision, state.revision)
    state.loaded = true
    state.status = 'ready'
    state.lastError = null
    let nextSelection
    if (selection.select !== undefined) {
      nextSelection = selection.select === null ? [] : [selection.select]
    } else if (selection.keepSelection !== true) {
      nextSelection = []
    } else {
      nextSelection = previousSelection
    }
    state.selectedIds = normalizeSelection(document, nextSelection)
    state.selectedId = state.selectedIds[0] ?? null
    // 控制点可能因 undo/换文档/节点编辑消失；失效就清空，避免指向幽灵控制点。
    // 多选集合逐项归一化；焦点必须仍在集合里，否则回落到集合最后一项。
    state.controlPointSelectionSet = normalizeControlPointSelectionSet(
      document,
      state.controlPointSelectionSet,
    )
    let focus = normalizeControlPointSelection(document, state.controlPointSelection)
    if (focus === null && state.controlPointSelectionSet.length > 0) {
      focus = { ...state.controlPointSelectionSet[state.controlPointSelectionSet.length - 1] }
    }
    if (
      focus !== null &&
      !state.controlPointSelectionSet.some((entry) => sameControlPointSelection(entry, focus))
    ) {
      state.controlPointSelectionSet.push({ ...focus })
    }
    state.controlPointSelection = focus
    // 选中的图层被删/被换文档时也要清掉，避免“选中层”指向一个不存在的 id。
    state.selectedLayerId =
      state.selectedLayerId !== null && findLayer(document, state.selectedLayerId)
        ? state.selectedLayerId
        : null
    // 块编辑是会话态：打开/保存/取消都会在响应里带回，客户端不自己推断。
    state.blockEdit = normalizeBlockEdit(payload.blockEdit)
    emit()
    return { ok: true, document: state.document, history: state.history }
  }

  /**
   * 是否走 delta 落地：没有 document，且带 revision / changed / deleted 任一
   * 增量标记。形状不完整（例如缺 revision）也归 delta，让 applyDelta 报
   * `geo-invalid-delta` 并触发全量兜底，而不是被误判成“坏 full 响应”。
   */
  function isDeltaPayload(payload) {
    return (
      isRecord(payload) &&
      !isRecord(payload.document) &&
      (Number.isInteger(payload.revision) ||
        Array.isArray(payload.changed) ||
        Array.isArray(payload.deleted))
    )
  }

  /** delta 里的 changed 项：id 必须与对象 id 相同，index 必须是非负整数。 */
  function readDeltaChange(entry) {
    if (!isRecord(entry)) return null
    const id = entry.id
    const index = entry.index
    const object = entry.object
    if (typeof id !== 'string' || id === '') return null
    if (!Number.isInteger(index) || index < 0) return null
    if (!isRecord(object) || object.id !== id) return null
    return { id, index, object }
  }

  /**
   * 在本地文档上应用一次增量（P1 增量文档协议）。
   *
   * 顺序约定与服务端一致：
   *  - `changed[].index` 是**新数组里的最终位置**，同一次响应内按升序给出；
   *  - 先按 `deleted` 过滤，再按 index 升序 splice（已存在 = 更新，不存在 = 插入）；
   *  - `layers/currentLayerId/counters` 不是 GeoObject，服务端只在变化时下发；
   *    这里按“有就覆盖、缺就沿用”patch，保证结果与 full document 逐字段相等。
   *
   * 失败（revision 缺失/过期、index 非法、缺对象、patch 后文档形状不合法）一律
   * 返回 `geo-invalid-delta`，**不 emit、不改状态**；由 `applyWritePayload` 负责
   * 拉取 `/api/geo/state` 全量兜底。revision 相同视为重复响应，直接忽略。
   *
   * @param {object} payload
   * @param {{select?:string|null, keepSelection?:boolean,
   *   mutation?:{kind:string, ids:string[]}}} [selection]
   */
  function applyDelta(payload, selection = {}) {
    const invalid = (message) => fail(message, 'geo-invalid-delta')
    if (!isRecord(payload)) return invalid(t('cad3d.session.the-delta-response-is-not-a-json-object'))
    if (!Number.isInteger(payload.revision) || payload.revision < 0) {
      return invalid(t('cad3d.session.the-delta-response-is-missing-a-valid-revision'))
    }
    if (!state.loaded || !isArchDocument(state.document)) {
      return invalid(t('cad3d.session.there-is-no-geometry-document-to-which-the'))
    }
    if (payload.revision < state.revision) {
      return fail(
        t('cad3d.session.geometry-response-revision-p0-is-older-than-the', { p0: payload.revision, p1: state.revision }),
        'geo-stale-revision',
      )
    }
    if (payload.revision === state.revision) {
      // 同一 revision 的重复响应：文档已经是最新的，不重复 emit。
      return { ok: true, ignored: true, document: state.document, history: state.history }
    }
    if (!Array.isArray(payload.changed) || !Array.isArray(payload.deleted)) {
      return invalid(t('cad3d.session.the-delta-response-must-carry-both-changed-and'))
    }
    const changed = []
    const changedIds = new Set()
    for (const raw of payload.changed) {
      const entry = readDeltaChange(raw)
      if (entry === null) return invalid(t('cad3d.session.a-changed-item-in-the-delta-response-is-missing'))
      if (changedIds.has(entry.id)) return invalid(t('cad3d.session.object-p0-appears-more-than-once-in-the-delta', { p0: entry.id }))
      changedIds.add(entry.id)
      changed.push(entry)
    }
    const deleted = []
    const deletedSet = new Set()
    for (const id of payload.deleted) {
      if (typeof id !== 'string' || id === '') {
        return invalid(t('cad3d.session.deleted-in-the-delta-response-must-be-an-array'))
      }
      if (deletedSet.has(id)) return invalid(t('cad3d.session.deleted-object-p0-appears-more-than-once-in-the', { p0: id }))
      if (changedIds.has(id)) return invalid(t('cad3d.session.object-p0-appears-in-both-changed-and-deleted', { p0: id }))
      deletedSet.add(id)
      deleted.push(id)
    }
    const previousObjects = Array.isArray(state.document.objects) ? state.document.objects : []
    const previousIndexById = new Map()
    const previousObjectById = new Map()
    for (let index = 0; index < previousObjects.length; index += 1) {
      const object = previousObjects[index]
      const id = object?.id
      if (typeof id !== 'string') continue
      previousIndexById.set(id, index)
      previousObjectById.set(id, object)
    }
    const objects = previousObjects.slice()
    for (const id of deleted) {
      const index = objects.findIndex((object) => object?.id === id)
      if (index < 0) return invalid(t('cad3d.session.the-object-p0-to-delete-is-not-in-the-current', { p0: id }))
      objects.splice(index, 1)
    }
    // 服务端保证升序；这里再排一次，客户端不依赖对端顺序（但同 index 视为非法）。
    changed.sort((a, b) => a.index - b.index)
    for (let i = 1; i < changed.length; i += 1) {
      if (changed[i - 1].index === changed[i].index) {
        return invalid(t('cad3d.session.multiple-changed-items-in-the-delta-response', { p0: changed[i].index }))
      }
    }
    for (const entry of changed) {
      const existing = objects.findIndex((object) => object?.id === entry.id)
      if (existing >= 0) {
        if (entry.index >= objects.length) {
          return invalid(t('cad3d.session.object-p0-index-p1-exceeds-the-document-length', { p0: entry.id, p1: entry.index }))
        }
        if (existing !== entry.index) {
          // 更新通常不改位置；真改了位置也按“先移走、再插到最终位置”处理。
          objects.splice(existing, 1)
          if (entry.index > objects.length) {
            return invalid(t('cad3d.session.object-p0-index-p1-exceeds-the-document-length', { p0: entry.id, p1: entry.index }))
          }
          objects.splice(entry.index, 0, entry.object)
        } else {
          objects[entry.index] = entry.object
        }
      } else {
        if (entry.index > objects.length) {
          return invalid(t('cad3d.session.new-object-p0-index-p1-exceeds-the-document', { p0: entry.id, p1: entry.index }))
        }
        objects.splice(entry.index, 0, entry.object)
      }
    }
    const document = { ...state.document, objects }
    // 图层/当前层/计数器：不是 GeoObject，随 delta 整份下发；缺省字段不覆盖。
    const layersChanged = Array.isArray(payload.layers) && payload.layers.length > 0
    const currentLayerChanged =
      typeof payload.currentLayerId === 'string' && payload.currentLayerId !== ''
    if (layersChanged) document.layers = payload.layers
    if (currentLayerChanged) document.currentLayerId = payload.currentLayerId
    if (isRecord(payload.counters)) document.counters = payload.counters
    if (!isArchDocument(document)) {
      return invalid(t('cad3d.session.the-document-shape-after-applying-the-delta'))
    }
    // 增量摘要（P2）：视口只按这些 id 更新；凡是“整份重排/整层样式可能变”的
    // 情况都打 structural，由视口回退全量重建。判断必须用**patch 前**的文档：
    //  - 图层数组/当前层变化：ByLayer 颜色与可见性可能影响所有对象；
    //  - 块编辑会话变化：活动文档可能整份替换；
    //  - 顺序变化（同一响应里没有删除时才能用旧下标判断）：合批分块/框选索引
    //    都按文档顺序组织；
    //  - 数量突变：一次改超过 1/4 对象时逐个增量不如全量重建；
    //  - 块定义/块实例变化：实例展开依赖定义，增量复杂（显式回退）。
    const changedKinds = new Map()
    for (const entry of changed) {
      const before = previousObjectById.get(entry.id)
      if (before !== undefined) changedKinds.set(entry.id, before.kind)
    }
    const addedIds = []
    let orderChanged = false
    for (const entry of changed) {
      if (!previousIndexById.has(entry.id)) {
        addedIds.push(entry.id)
        continue
      }
      if (deleted.length === 0 && previousIndexById.get(entry.id) !== entry.index) {
        orderChanged = true
        continue
      }
      const kind = changedKinds.get(entry.id)
      if (kind === 'block-definition' || kind === 'block-instance') orderChanged = true
    }
    const blockEditChanged = payload.blockEdit !== undefined
      ? !sameBlockEdit(state.blockEdit, normalizeBlockEdit(payload.blockEdit))
      : false
    const mutationKind = selection.mutation?.kind
    const changedCount = changed.length + deleted.length
    const bulkLimit = Math.max(64, Math.ceil(previousObjects.length / 4))
    const structuralReasons = []
    if (layersChanged) structuralReasons.push('layers')
    if (currentLayerChanged) structuralReasons.push('current-layer')
    if (blockEditChanged) structuralReasons.push('block-edit')
    if (mutationKind === 'import' || mutationKind === 'block') structuralReasons.push(String(mutationKind))
    if (orderChanged) structuralReasons.push('order-or-block')
    if (changedCount > bulkLimit) structuralReasons.push('bulk')
    const delta = {
      revision: payload.revision,
      changedIds: changed.map((entry) => entry.id),
      deletedIds: deleted,
      addedIds,
      structural: structuralReasons.length > 0,
      structuralReason: structuralReasons.length > 0 ? structuralReasons.join(',') : null,
    }
    return commitDocument(document, payload, selection, delta)
  }

  /**
   * 写响应落地：有 document 走 full；是 delta 就 patch；patch 失败时拉一次
   * `/api/geo/state` 全量兜底（安全网），并保留显式 `geo-invalid-delta` 错误。
   *
   * 兜底是**异步**的，因此所有写入口都 `await` 这个 helper（它们本来就在
   * `withBusy` 的 async 任务里）。兜底失败时只把原错误返回，下一次 load/重试
   * 仍会给出网络/服务端原文。
   */
  async function applyWritePayload(payload, selection = {}) {
    if (!isDeltaPayload(payload)) return applyDocument(payload, selection)
    const applied = applyDelta(payload, selection)
    if (applied.ok) return applied
    // revision 过期是“响应乱序”，不是 delta 内容坏；拉全量反而可能把更新的
    // 本地状态覆盖成一次较旧的服务端快照。只把错误透出，让调用方重试/重载。
    if (applied.code !== 'geo-invalid-delta') return applied
    const result = await requestJson(GEO_ENDPOINTS.state, { method: 'GET' })
    if (!result.ok) return { ...applied, recovered: false }
    const reloaded = applyDocument(result.payload, selection)
    if (!reloaded.ok) return { ...applied, recovered: false }
    state.lastError = applied.message
    emit()
    return { ...applied, recovered: true }
  }

  function requireDocument() {
    if (!state.loaded || !isArchDocument(state.document)) {
      return fail(t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet'), 'geo-not-loaded')
    }
    return null
  }

  /** 所有写操作前的公共检查：未加载 / 忙时直接拒绝，不发请求。 */
  function guardWrite() {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return null
  }

  async function withBusy(task) {
    state.busy = true
    emit()
    try {
      return await task()
    } finally {
      state.busy = false
      emit()
    }
  }

  /** `GET /api/geo/state`：首屏/重试读取。失败时保留上一份文档（如果有）。 */
  async function load() {
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    state.status = state.loaded ? 'ready' : 'loading'
    emit()
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.state, { method: 'GET' })
      if (!result.ok) {
        state.status = state.loaded ? 'ready' : 'error'
        state.lastError = result.message
        emit()
        return result
      }
      return applyDocument(result.payload, { keepSelection: true })
    })
  }

  /**
   * 创建对象。
   *
   * 请求体直接由调用方给，与 `POST /api/geo/objects` 的字段白名单一一对应
   * （曲线统一后曲线只有 `nurbs-curve`；初等曲线用 `primitive` 表达）：
   *  - `{kind:'point', point:[x,y,z]}`；
   *  - `{kind:'nurbs-curve', primitive:{kind:'line'|'polyline'|'circle'|'arc'|
   *    'ellipse'|'spline', ...}}`（客户端不构造极点）；
   *  - `{kind:'planar-surface', origin, u, v}`。
   *
   * 成功后就地选中服务端返回的新 id；响应缺 id 时用"写入前后差集"兜底。
   */
  async function create(payload) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!isRecord(payload) || typeof payload.kind !== 'string' || payload.kind === '') {
      return fail(t('cad3d.session.creating-a-geometry-object-requires-a-kind'), 'geo-invalid-parameter')
    }
    const normalized = resolveCurvePayload(state.document, payload)
    const before = new Set((state.document?.objects ?? []).map((object) => object?.id))
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.objects, {
        payload: normalized,
        delta: true,
      })
      if (!result.ok) return result
      const responseId =
        typeof result.payload.id === 'string' && result.payload.id !== '' ? result.payload.id : null
      const applied = await applyWritePayload(result.payload, {
        select: responseId ?? findNewObjectId(result.payload, before),
        keepSelection: false,
      })
      if (!applied.ok) return applied
      return { ok: true, id: state.selectedId, document: state.document, history: state.history }
    })
  }

  /**
   * 批量创建（P174）：`POST /api/geo/objects/batch`，服务端把整批写成**一条 undo**。
   *
   * 请求体是 `{objects:[spec...]}`，每项与 `create` 的 payload 同形。成功后选中
   * 第一个新对象（分割曲线选中第一段）；求交需要多选点，由调用方再 `selectMany`。
   * 任一条非法时服务端整批回滚，这里不维护半批状态。
   *
   * @param {object[]} payloads
   */
  async function createBatch(payloads) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(payloads) || payloads.length === 0) {
      return fail(t('cad3d.session.batch-creation-requires-at-least-one-object-spec'), 'geo-invalid-parameter')
    }
    for (const payload of payloads) {
      if (!isRecord(payload) || typeof payload.kind !== 'string' || payload.kind === '') {
        return fail(t('cad3d.session.each-object-in-a-batch-creation-requires-a-kind'), 'geo-invalid-parameter')
      }
    }
    const normalized = payloads.map((payload) => resolveCurvePayload(state.document, payload))
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.objectsBatch, {
        payload: { objects: normalized },
        delta: true,
      })
      if (!result.ok) return result
      const ids = Array.isArray(result.payload.ids)
        ? result.payload.ids.filter((id) => typeof id === 'string' && id !== '')
        : []
      const applied = await applyWritePayload(result.payload, { select: ids[0] ?? null })
      if (!applied.ok) return applied
      return { ok: true, ids, document: state.document, history: state.history }
    })
  }

  /**
   * 响应缺 `id` 时从“写入前后差集”兜底找新对象：full 响应看 document，
   * delta 响应看 changed。多于一个新增对象时返回 null（不猜该选哪个）。
   */
  function findNewObjectId(payload, before) {
    const ids = []
    if (isArchDocument(payload?.document)) {
      for (const object of payload.document.objects) {
        if (typeof object?.id === 'string' && !before.has(object.id)) ids.push(object.id)
      }
    } else if (Array.isArray(payload?.changed)) {
      for (const entry of payload.changed) {
        const id = entry?.id
        if (typeof id === 'string' && !before.has(id)) ids.push(id)
      }
    }
    return ids.length === 1 ? ids[0] : null
  }

  /* ─────────────────────────── 图层写操作 ─────────────────────────── */

  /**
   * `POST /api/geo/layers`：请求体只带 name/color/visible/locked/parentId，
   * 与 geo-api 的白名单一致（未知字段服务端 400，客户端不维护第二份白名单）。
   *
   * @param {{name:string, color?:string}} input
   */
  async function createLayer(input) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!isRecord(input) || typeof input.name !== 'string' || input.name.trim() === '') {
      return fail(t('cad3d.session.creating-a-layer-requires-a-name-parameter'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.layers, { payload: input, delta: true })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      const id = typeof result.payload.id === 'string' ? result.payload.id : null
      if (id !== null) {
        state.selectedLayerId = id
        // applyDocument 已 emit 过一次；选中新层是第二次状态变化，需要再通知面板。
        emit()
      }
      return { ok: true, id, document: state.document, history: state.history }
    })
  }

  /** `POST /api/geo/layers/update`：patch 只带要改的字段。 */
  async function updateLayer(id, patch) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.updating-a-layer-requires-an-id'), 'geo-invalid-parameter')
    }
    if (!isRecord(patch)) return fail(t('cad3d.session.updating-a-layer-requires-a-patch-object'), 'geo-invalid-parameter')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.layerUpdate, {
        payload: { id, patch },
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return { ok: true, document: state.document, history: state.history }
    })
  }

  /**
   * `POST /api/geo/layers/delete`：有对象时必须显式 `moveTo`，否则服务端 409
   * `geo-layer-in-use`（带 objectIds）；当前层/最后一层同样 409。
   * 这里**不自动 moveTo**：迁移到哪一层是用户的决定。
   */
  async function deleteLayer(id, options = {}) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.deleting-a-layer-requires-an-id'), 'geo-invalid-parameter')
    }
    const payload = { id }
    if (typeof options.moveTo === 'string' && options.moveTo !== '') payload.moveTo = options.moveTo
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.layerDelete, { payload, delta: true })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return {
        ok: true,
        deleted: result.payload.deleted ?? id,
        moved: Array.isArray(result.payload.moved) ? result.payload.moved : [],
        document: state.document,
        history: state.history,
      }
    })
  }

  /** `POST /api/geo/layers/current`：新对象一律进入该层（服务端语义）。 */
  async function setCurrentLayer(id) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.switching-the-current-layer-requires-an-id'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.layerCurrent, {
        payload: { id },
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return { ok: true, document: state.document, history: state.history }
    })
  }

  /**
   * `POST /api/geo/layers/assign`：批量改归属，一次 undo。
   * 空列表直接拒绝（零请求），避免发一条必然 400 的 ids:[]。
   */
  async function assignLayer(ids, layerId) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(ids) || ids.filter((id) => typeof id === 'string' && id !== '').length === 0) {
      return fail(t('cad3d.session.moving-to-a-layer-requires-at-least-one-object'), 'geo-invalid-parameter')
    }
    if (typeof layerId !== 'string' || layerId === '') {
      return fail(t('cad3d.session.moving-to-a-layer-requires-a-target-layer-id'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.layerAssign, {
        payload: { ids, layerId },
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      const assigned = Array.isArray(result.payload.ids) ? result.payload.ids : ids
      return { ok: true, ids: assigned, document: state.document, history: state.history }
    })
  }

  /**
   * `POST /api/geo/update`：patch 只带要改的字段。
   *
   * 移动点用 `{ point:[x,y,z] }`；曲线族按 kind 传各自字段（circle：
   * center/normal/radius；arc：start/through/end；ellipse：center/normal/
   * majorRadius/minorRadius/rotation；spline：fitPoints/closed），
   * 白名单由服务端按 kind 校验，前端只负责把值原样送过去。
   */
  async function update(id, patch) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.updating-a-geometry-object-requires-an-id'), 'geo-invalid-parameter')
    }
    if (!isRecord(patch)) return fail(t('cad3d.session.an-update-requires-a-patch-object'), 'geo-invalid-parameter')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.update, {
        payload: { id, patch },
        delta: true,
      })
      if (!result.ok) return result
      return applyWritePayload(result.payload, { keepSelection: true })
    })
  }

  /**
   * 多重曲面重建（P266）：`POST /api/geo/polysurfaces/recapture`。
   *
   * 与 `update` 分开是刻意的：`update` 的 patch 白名单里没有几何字段（改几何
   * 只能重新 capture），重建是那条 capture 路径的文档侧终点，请求体必须带
   * **完整**快照（brep{codec, dataBase64}/topology/mesh/area/bounds/valid）。服务端再做一次
   * 全量文档校验，失败时零写入（一条 undo 都没有）。
   *
   * @param {string} id 多重曲面 id（`sf-N`）
   * @param {object} snapshot 内核快照（HTTP 形态：mesh 是 base64）
   */
  async function recapturePolySurface(id, snapshot) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.rebuilding-a-polysurface-requires-an-object-id'), 'geo-invalid-parameter')
    }
    if (!isRecord(snapshot) || !isRecord(snapshot.brep)) {
      return fail(t('cad3d.session.rebuilding-requires-a-kernel-snapshot-brep'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.recapturePolySurface, {
        delta: true,
        payload: {
          id,
          brep: snapshot.brep,
          topology: snapshot.topology,
          mesh: snapshot.mesh,
          area: snapshot.area,
          bounds: snapshot.bounds,
          valid: snapshot.valid === true,
        },
      })
      if (!result.ok) return result
      return applyWritePayload(result.payload, { keepSelection: true })
    })
  }

  /**
   * 批量更新（M7）：`POST /api/geo/update/batch`，服务端把整批写成**一条 undo**。
   *
   * 这是 Gumball 拖拽、移动/旋转/缩放对话框、复制命令共用的写入口：
   *  - 空数组/形状不对在客户端就拦下（零请求），避免发一条必然 400 的补丁；
   *  - 任一 patch 非法时服务端整批回滚，这里不维护半批状态；
   *  - 成功后保留选择（对象 id 不变，选择仍然有效）——变换完继续拖下一次。
   *
   * @param {Array<{id:string, patch:object}>} patches
   */
  async function updateBatch(patches) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(patches) || patches.length === 0) {
      return fail(t('cad3d.session.batch-update-requires-at-least-one-id-patch'), 'geo-invalid-parameter')
    }
    for (const entry of patches) {
      if (
        !isRecord(entry) ||
        typeof entry.id !== 'string' ||
        entry.id === '' ||
        !isRecord(entry.patch)
      ) {
        return fail(t('cad3d.session.every-batch-update-entry-requires-id-patch'), 'geo-invalid-parameter')
      }
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.updateBatch, {
        payload: { patches },
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      const ids = Array.isArray(result.payload.ids)
        ? result.payload.ids.filter((id) => typeof id === 'string' && id !== '')
        : patches.map((entry) => entry.id)
      return { ok: true, ids, document: state.document, history: state.history }
    })
  }

  /**
   * 文档级元数据（阶段 2）：`POST /api/geo/document`，`{userStrings?, userData?}`。
   *
   * 与对象补丁同一口径：键存在 = 整体替换，`{}` / `[]` = 清空；缺键保持原值。
   * 一次调用 = 服务端一条 undo。文档级字段不是 GeoObject，增量协议表达不了，
   * 服务端固定回整份 document，因此这里不发 delta 头。
   */
  async function updateDocument(patch) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!isRecord(patch)) {
      return fail(t('cad3d.session.the-document-metadata-patch-must-be-an-object'), 'geo-invalid-parameter')
    }
    if (Object.keys(patch).length === 0) {
      return fail(t('cad3d.session.the-document-metadata-patch-must-provide-at'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.document, { payload: patch })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return { ok: true, document: state.document, history: state.history }
    })
  }

  /**
   * 几何组批量写（R6）：`actions` 与 `/api/geo/groups` 同形。
   *
   * 组不是 GeoObject，增量响应的 changed/deleted 表达不了它，所以这里**不发
   * delta 头**，直接吃服务端的 full document。`clearLegacyObjectIds` 用于旧
   * `style.group` 迁移：与组写在同一条 undo 里清空旧字段。
   */
  async function applyGroups(actions, clearLegacyObjectIds = []) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(actions)) {
      return fail(t('cad3d.session.group-writes-require-an-actions-array'), 'geo-invalid-parameter')
    }
    if (!Array.isArray(clearLegacyObjectIds)) {
      return fail(t('cad3d.session.clearlegacyobjectids-must-be-an-array-of-object'), 'geo-invalid-parameter')
    }
    if (actions.length === 0 && clearLegacyObjectIds.length === 0) {
      return fail(t('cad3d.session.group-writes-require-at-least-one-action-or'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.groups, {
        payload: { actions, clearLegacyObjectIds },
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return {
        ok: true,
        id: Array.isArray(result.payload.created) ? result.payload.created[0] ?? null : null,
        created: Array.isArray(result.payload.created) ? result.payload.created : [],
        updated: Array.isArray(result.payload.updated) ? result.payload.updated : [],
        deleted: Array.isArray(result.payload.deleted) ? result.payload.deleted : [],
        document: state.document,
        history: state.history,
      }
    })
  }

  /** 命名选择集批量写（R6）：形状与 {@link applyGroups} 相同，无旧字段清理。 */
  async function applySelectionSets(actions) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(actions) || actions.length === 0) {
      return fail(t('cad3d.session.selection-set-writes-require-at-least-one-action'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.selectionSets, {
        payload: { actions },
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: true })
      if (!applied.ok) return applied
      return {
        ok: true,
        id: Array.isArray(result.payload.created) ? result.payload.created[0] ?? null : null,
        created: Array.isArray(result.payload.created) ? result.payload.created : [],
        updated: Array.isArray(result.payload.updated) ? result.payload.updated : [],
        deleted: Array.isArray(result.payload.deleted) ? result.payload.deleted : [],
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * 删除对象；被引用时服务端 409（`geo-in-use`），**不自动 force**。
   * 命令据此把引用者列给用户，让用户先删引用者。
   */
  async function remove(id, options = {}) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.deleting-a-geometry-object-requires-an-id'), 'geo-invalid-parameter')
    }
    const payload = { id }
    if (options.force === true) payload.force = true
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.delete, { payload, delta: true })
      if (!result.ok) {
        if (result.code === 'geo-in-use' && result.referrers.length > 0 && !result.message.includes(t('cad3d.session.referenced-by'))) {
          const list = formatReferrers(result.referrers)
          if (list !== '') result.message = t('cad3d.session.p0-referenced-by-p1', { p0: result.message, p1: list })
        }
        return result
      }
      // 服务端 full 响应的 deleted 是数组（级联删除会带多个），delta 响应也是
      // 数组；旧替身可能给单个字符串。这里统一成字符串数组，lastMutation 的
      // ids 才是逐项 id，而不是 String(['a','b']) 这种逗号串。
      const deletedIds = Array.isArray(result.payload.deleted)
        ? result.payload.deleted.filter((entry) => typeof entry === 'string' && entry !== '')
        : typeof result.payload.deleted === 'string' && result.payload.deleted !== ''
          ? [result.payload.deleted]
          : [id]
      const deleted = deletedIds.length === 1 ? deletedIds[0] : deletedIds
      const applied = await applyWritePayload(result.payload, {
        keepSelection: true,
        mutation: { kind: 'delete', ids: deletedIds },
      })
      if (!applied.ok) return applied
      return { ok: true, deleted, document: state.document, history: state.history }
    })
  }

  async function undo() {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.undo, { delta: true })
      if (!result.ok) return result
      return applyWritePayload(result.payload, { keepSelection: true })
    })
  }

  async function redo() {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.redo, { delta: true })
      if (!result.ok) return result
      return applyWritePayload(result.payload, { keepSelection: true })
    })
  }

  /** `POST /api/geo/save`：响应只有 path/savedAt，不动文档与历史。 */
  async function save() {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.save)
      if (!result.ok) return result
      const path = typeof result.payload.path === 'string' ? result.payload.path : ''
      const savedAt = typeof result.payload.savedAt === 'string' ? result.payload.savedAt : ''
      state.lastError = null
      return { ok: true, path, savedAt, document: state.document, history: state.history }
    })
  }

  /**
   * `POST /api/geo/save-as`：把当前文档写到服务端数据目录下的用户命名文件。
   *
   * 响应带**真实绝对路径**（path）与 savedAt；文件名非法或磁盘写失败时
   * 服务端原文返回，命令层不伪造“已保存”。
   */
  async function saveAs(name) {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (typeof name !== 'string' || name.trim() === '') {
      return fail(t('cad3d.session.save-as-requires-a-file-name'), 'geo-invalid-parameter')
    }
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.saveAs, { payload: { name: name.trim() } })
      if (!result.ok) return result
      const path = typeof result.payload.path === 'string' ? result.payload.path : ''
      const savedAt = typeof result.payload.savedAt === 'string' ? result.payload.savedAt : ''
      if (path === '') {
        return fail(t('cad3d.session.the-server-did-not-return-a-saved-path-the'), 'geo-save-failed')
      }
      state.lastError = null
      return { ok: true, path, savedAt, document: state.document, history: state.history }
    })
  }

  /** `POST /api/geo/open`：读文件并清历史；失败保留当前文档。 */
  async function open() {
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.open)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: false })
    })
  }

  /** `POST /api/geo/new`：空文档、清历史；成功后清空选择。 */
  async function newDocument() {
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.new)
      if (!result.ok) return result
      return applyDocument(result.payload, { keepSelection: false })
    })
  }

  /**
   * `POST /api/geo/import-3dm`：3dm 字节（base64）→ 服务端解析并**替换**当前文档。
   *
   * 与 `open` 同一类动作：不需要先有文档（未加载时也能导入），成功时用响应里的
   * document/history 整体替换，并清空选择——旧 id 在新文档里没有意义。
   * `warnings` 原样带回（部分对象不支持导入时仍算成功），由命令层决定提示哪条。
   *
   * @param {string | {bytesBase64?: string, kind?: 'path'|'upload', path?: string, name?: string, bytes?: Uint8Array}} input
   *   旧调用传 base64 字符串；M0 起可传统一来源（路径交给服务端读）。
   */
  async function import3dm(input) {
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    const body = fileSourcePayloadOf(input)
    if (body.ok !== true) {
      return fail(t('cad3d.session.import-3dm-p0', { p0: body.message }), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.import3dm, {
        payload: body.payload,
      })
      if (!result.ok) return result
      const applied = applyDocument(result.payload, { keepSelection: false })
      if (!applied.ok) return applied
      return {
        ok: true,
        warnings: normalizeWarnings(result.payload.warnings),
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * `POST /api/geo/export-3dm`：当前文档 → 3dm 字节。
   *
   * 只读文档、不动历史；`filename` 缺省时回退 `model.3dm`（与服务端契约一致），
   * 但空字节按非法响应处理——下载一个 0 字节文件比报错更难排查。
   *
   * M1：传 `sink={kind:'path',path}` 时由**服务端**写本机路径，响应改为
   * `{ok:true,savedPath,bytes}`（没有可下载字节）。
   *
   * @param {{kind:'path', path:string}} [sink]
   */
  async function export3dm(sink) {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    const target =
      sink !== null &&
      typeof sink === 'object' &&
      sink.kind === 'path' &&
      typeof sink.path === 'string' &&
      sink.path.trim() !== ''
        ? { kind: 'path', path: sink.path.trim() }
        : undefined
    return withBusy(async () => {
      const result = await requestJson(
        GEO_ENDPOINTS.export3dm,
        target === undefined ? {} : { payload: { sink: target } },
      )
      if (!result.ok) return result
      const filename =
        typeof result.payload.filename === 'string' && result.payload.filename !== ''
          ? result.payload.filename
          : 'model.3dm'
      const savedPath =
        typeof result.payload.savedPath === 'string' ? result.payload.savedPath.trim() : ''
      if (savedPath !== '') {
        return {
          ok: true,
          saved: true,
          savedPath,
          filename,
          warnings: normalizeWarnings(result.payload.warnings),
          document: state.document,
          history: state.history,
        }
      }
      const bytesBase64 =
        typeof result.payload.bytesBase64 === 'string' ? result.payload.bytesBase64 : ''
      if (bytesBase64 === '') {
        return fail(t('cad3d.session.the-3dm-export-response-is-missing-file-bytes'), 'geo-invalid-response')
      }
      return {
        ok: true,
        filename,
        bytesBase64,
        warnings: normalizeWarnings(result.payload.warnings),
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * `POST /api/geo/import-dxf`（P294）：DXF 曲线 → 当前文档。
   *
   * 与 3dm 导入不同，这**不是**整份替换：服务端把整张 DXF 转成一批曲线，
   * `createObjects` 一次提交 = 一条 undo，旧对象保留。成功后选中新对象
   * （`ids`），命令层再 fit；失败（坏文件/单位不支持/无可导入曲线）零写入。
   *
   * @param {string | {bytesBase64?: string, kind?: 'path'|'upload', path?: string, name?: string, bytes?: Uint8Array}} input
   *   旧调用传 base64 字符串；M0 起可传统一来源（路径交给服务端读）。
   */
  async function importDxf(input) {
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    const body = fileSourcePayloadOf(input)
    if (body.ok !== true) {
      return fail(t('cad3d.session.import-dxf-p0', { p0: body.message }), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.importDxf, {
        payload: body.payload,
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { keepSelection: false })
      if (!applied.ok) return applied
      const ids = Array.isArray(result.payload.ids)
        ? result.payload.ids.filter((id) => typeof id === 'string')
        : []
      selectMany(ids)
      return {
        ok: true,
        ids,
        count: typeof result.payload.count === 'number' ? result.payload.count : ids.length,
        skipped: Array.isArray(result.payload.skipped) ? result.payload.skipped : [],
        notes: normalizeWarnings(result.payload.notes),
        insunits: result.payload.insunits ?? null,
        // delta 响应的 `layers` 是文档 LayerDef（已 patch 进 state），DXF 源
        // 图层名改由 `sourceLayers` 带回；full 响应仍读旧的 `layers`。
        layers: Array.isArray(result.payload.sourceLayers)
          ? result.payload.sourceLayers
          : Array.isArray(result.payload.layers)
            ? result.payload.layers
            : [],
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * `POST /api/geo/export-dxf`（P294）：当前文档曲线 → DXF 字节。
   *
   * 只读文档、不动历史；无 draft wasm 时服务端回 503，这里把原文透传。
   * 空字节按非法响应处理（下载 0 字节文件比报错更难排查）。
   *
   * M1：传 `sink={kind:'path',path}` 时由**服务端**写本机路径。
   *
   * @param {{kind:'path', path:string}} [sink]
   */
  async function exportDxf(sink) {
    const missing = requireDocument()
    if (missing !== null) return missing
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    const target =
      sink !== null &&
      typeof sink === 'object' &&
      sink.kind === 'path' &&
      typeof sink.path === 'string' &&
      sink.path.trim() !== ''
        ? { kind: 'path', path: sink.path.trim() }
        : undefined
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.exportDxf, {
        payload: target === undefined ? {} : { sink: target },
      })
      if (!result.ok) return result
      const filename =
        typeof result.payload.filename === 'string' && result.payload.filename !== ''
          ? result.payload.filename
          : 'model.dxf'
      const savedPath =
        typeof result.payload.savedPath === 'string' ? result.payload.savedPath.trim() : ''
      if (savedPath !== '') {
        return {
          ok: true,
          saved: true,
          savedPath,
          filename,
          bytes: typeof result.payload.bytes === 'number' ? result.payload.bytes : 0,
          skipped: Array.isArray(result.payload.skipped) ? result.payload.skipped : [],
          notes: normalizeWarnings(result.payload.notes),
          stats: result.payload.stats ?? null,
          layers: Array.isArray(result.payload.layers) ? result.payload.layers : [],
          document: state.document,
          history: state.history,
        }
      }
      const bytesBase64 =
        typeof result.payload.bytesBase64 === 'string' ? result.payload.bytesBase64 : ''
      if (bytesBase64 === '') {
        return fail(t('cad3d.session.the-dxf-export-response-is-missing-file-bytes'), 'geo-invalid-response')
      }
      return {
        ok: true,
        filename,
        bytesBase64,
        bytes: typeof result.payload.bytes === 'number' ? result.payload.bytes : 0,
        skipped: Array.isArray(result.payload.skipped) ? result.payload.skipped : [],
        notes: normalizeWarnings(result.payload.notes),
        stats: result.payload.stats ?? null,
        layers: Array.isArray(result.payload.layers) ? result.payload.layers : [],
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * `POST /api/geo/block/explode`（P237/B1）：把一个块实例替换成展开后的普通对象。
   *
   * 一次事务 = 一条 undo；失败按原文透出（非等比缩放/缺定义/成环 → 422）。
   * 成功时响应带 `created`/`deleted`，选择集切换到新对象（炸开后用户接着编辑
   * 的就是这些普通几何）。返回的 warnings 原样带给命令层。
   */
  async function explodeBlock(id) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.exploding-a-block-instance-requires-an-id'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.blockExplode, {
        payload: { id },
        delta: true,
      })
      if (!result.ok) return result
      const created = Array.isArray(result.payload.created)
        ? result.payload.created.filter((entry) => typeof entry === 'string' && entry !== '')
        : []
      const deleted = typeof result.payload.deleted === 'string' ? result.payload.deleted : id
      const applied = await applyWritePayload(result.payload, { select: null })
      if (!applied.ok) return applied
      if (created.length > 0) commitSelection(normalizeSelection(state.document, created))
      return {
        ok: true,
        created,
        deleted,
        warnings: normalizeWarnings(result.payload.warnings),
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * 打开块定义编辑（P251/B3）：`POST /api/geo/block/edit/open`，`{id}`。
   *
   * 成功后响应里的 document 是**定义内部几何**（提升为顶层对象），
   * `blockEdit` 非空、历史 depth=0——客户端后续所有编辑命令都落在临时文档上，
   * 真实文档不受影响。定义含嵌套实例时服务端 422，原文透出。
   */
  async function openBlockDefinition(id) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof id !== 'string' || id === '') {
      return fail(t('cad3d.session.opening-a-block-definition-requires-an-id'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.blockEditOpen, {
        payload: { id },
        delta: true,
      })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { select: null })
      if (!applied.ok) return applied
      return {
        ok: true,
        blockEdit: state.blockEdit,
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * 保存块定义编辑：`POST /api/geo/block/edit/save`，`{name?}`。
   *
   * 写回定义属于真实文档的一次 undo（标签「编辑块定义」）；成功后响应回到真实
   * 文档、`blockEdit` 为 null。校验失败时响应仍带编辑中的 document/blockEdit，
   * 本方法保持编辑态并把原文透出。
   */
  async function saveBlockEdit(name) {
    if (state.blockEdit === null) return fail(t('cad3d.session.not-currently-in-block-edit-mode'), 'geo-block-edit-inactive')
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    const payload = {}
    if (typeof name === 'string' && name.trim() !== '') payload.name = name.trim()
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.blockEditSave, { payload, delta: true })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { select: null })
      if (!applied.ok) return applied
      return {
        ok: true,
        definitionId:
          typeof result.payload.definitionId === 'string' ? result.payload.definitionId : '',
        name: typeof result.payload.name === 'string' ? result.payload.name : '',
        objectCount: Number.isInteger(result.payload.objectCount) ? result.payload.objectCount : 0,
        document: state.document,
        history: state.history,
      }
    })
  }

  /** 取消块编辑：`POST /api/geo/block/edit/cancel`，丢弃临时文档，不产生 undo。 */
  async function cancelBlockEdit() {
    if (state.blockEdit === null) return fail(t('cad3d.session.not-currently-in-block-edit-mode'), 'geo-block-edit-inactive')
    if (state.busy) return fail(t('cad3d.session.another-geometry-operation-is-running-please'), 'geo-busy')
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.blockEditCancel, { delta: true })
      if (!result.ok) return result
      const applied = await applyWritePayload(result.payload, { select: null })
      if (!applied.ok) return applied
      return { ok: true, document: state.document, history: state.history }
    })
  }

  /**
   * 脚本事务（M8/P185）：`POST /api/geo/script`，`{actions}` 整段原子执行。
   *
   * 成功响应带 `ids`（本次新建对象）与 `results`（逐动作触及的 id）；文档与
   * 历史仍以响应里的整份 document 为准。任一动作失败时服务端零写入，这里只
   * 透出原文并保持当前文档——不维护“半批已生效”的假状态。
   *
   * @param {object[]} actions 与 `/api/geo/script` 的 actions 同形
   */
  async function script(actions) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (!Array.isArray(actions) || actions.length === 0) {
      return fail(t('cad3d.session.a-script-requires-at-least-one-action'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.script, {
        payload: { actions },
        delta: true,
      })
      if (!result.ok) return result
      // 纯删除脚本（多选删除）同样给视口一个增量提示；混合脚本/其它 op 退回
      // 通用重建，避免把“删除 + 新建”误当成只有删除。
      const deleteIds = []
      let pureDelete = true
      for (const action of actions) {
        if (action?.op !== 'delete') {
          pureDelete = false
          break
        }
        const list = Array.isArray(action.ids) ? action.ids : []
        deleteIds.push(...list.filter((entry) => typeof entry === 'string'))
      }
      const applied = await applyWritePayload(result.payload, {
        keepSelection: true,
        ...(pureDelete && deleteIds.length > 0
          ? { mutation: { kind: 'delete', ids: deleteIds } }
          : {}),
      })
      if (!applied.ok) return applied
      const ids = Array.isArray(result.payload.ids)
        ? result.payload.ids.filter((id) => typeof id === 'string' && id !== '')
        : []
      const results = Array.isArray(result.payload.results) ? result.payload.results : []
      return { ok: true, ids, results, document: state.document, history: state.history }
    })
  }

  /**
   * `GET /api/geo/ai/tools`：AI 工具表（name/description/inputSchema/impact）。
   *
   * 只读，不改文档、不占忙闲；工具表是对话框的 select 数据源，服务端是唯一
   * 事实来源（客户端不维护第二份工具清单）。
   */
  async function aiTools() {
    if (!state.loaded) return fail(t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet'), 'geo-not-loaded')
    const result = await requestJson(GEO_ENDPOINTS.aiTools, { method: 'GET' })
    if (!result.ok) return result
    const tools = Array.isArray(result.payload.tools)
      ? result.payload.tools.filter(
          (tool) =>
            isRecord(tool) &&
            typeof tool.name === 'string' &&
            typeof tool.description === 'string' &&
            typeof tool.impact === 'string' &&
            isRecord(tool.inputSchema),
        )
      : []
    return { ok: true, tools }
  }

  /**
   * `POST /api/geo/ai/call`：`{tool,args,confirm}`。
   *
   * - read 工具不返回 document，状态保持当前文档；
   * - create / destructive 成功时用响应整体替换文档（与其它写入口一致）；
   * - destructive 未确认由服务端返回 409 `geo-confirm-required`，这里不拦截、
   *   只把原文透出——确认是服务端的闸门，客户端不能用“没勾选就不发请求”绕过。
   *
   * @param {string} tool 工具表里的 name
   * @param {object} args 工具参数 JSON
   * @param {boolean} [confirm] destructive 工具必须为 true
   */
  async function aiCall(tool, args, confirm) {
    const blocked = guardWrite()
    if (blocked !== null) return blocked
    if (typeof tool !== 'string' || tool === '') {
      return fail(t('cad3d.session.an-ai-call-requires-a-tool-name'), 'geo-invalid-parameter')
    }
    if (!isRecord(args)) {
      return fail(t('cad3d.session.ai-call-args-must-be-a-json-object'), 'geo-invalid-parameter')
    }
    return withBusy(async () => {
      const result = await requestJson(GEO_ENDPOINTS.aiCall, {
        payload: { tool, args, confirm: confirm === true },
        delta: true,
      })
      if (!result.ok) return result
      if (isArchDocument(result.payload.document) || isDeltaPayload(result.payload)) {
        const applied = await applyWritePayload(result.payload, { keepSelection: true })
        if (!applied.ok) return applied
      }
      return {
        ok: true,
        ...result.payload,
        document: state.document,
        history: state.history,
      }
    })
  }

  /**
   * 设置当前选择（视口点选 / 列表点击共用）。无效/隐藏/锁定 id 按清空处理，
   * 避免属性面板展示一个用户点不中也编辑不了的幽灵对象。
   */
  function select(id) {
    return commitSelection(
      normalizeSelection(state.document, [typeof id === 'string' ? id : null]),
    )
  }

  /** 覆盖式多选（按入参顺序，第一个是主选择）。 */
  function selectMany(ids) {
    return commitSelection(
      normalizeSelection(state.document, Array.isArray(ids) ? ids : []),
    )
  }

  /**
   * 选中一个**虚拟控制点**（v3 曲线）：不创建 point 对象，只记
   * `{curveId, groupIndex, pointIndex}` 并把曲线设为主选择。
   *
   * 返回生效的选中态；曲线/组/序号不存在时返回 null（面板与视口都按空处理）。
   */
  function selectControlPoint(curveId, groupIndex, pointIndex) {
    const next = selectControlPoints([{ curveId, groupIndex, pointIndex }], {
      mode: 'replace',
    })
    return next.length === 0 ? null : { ...next[next.length - 1] }
  }

  /**
   * 多选控制点（P292）：跨曲线、跨组。
   *
   * - `mode='replace'`：覆盖为入参集合（单击默认）；
   * - `mode='append'`：Shift 加选（已存在的不重复）；
   * - `mode='remove'`：Ctrl 减选（只移除入参里已在集合中的项）；
   * - `mode='toggle'`：Ctrl 点击语义（有则减、无则加）。
   *
   * 对象选择同步为集合的“锚点”：虚拟控制点选所属曲线、点引用控制点选底层
   * point 对象（保持旧单选行为），因此属性面板/Gumball/控制网都还能定位。
   * 全部被减光时**保持原对象选择**（Rhino 点空白才清对象选择）。
   *
   * @param {Array<{curveId:string, groupIndex:number, pointIndex:number}>} entries
   * @param {{mode?:'replace'|'append'|'remove'|'toggle'}} [options]
   * @returns {Array<{curveId:string, groupIndex:number, pointIndex:number}>}
   */
  function selectControlPoints(entries, options = {}) {
    if (!isArchDocument(state.document)) return []
    const document = state.document
    const normalized = normalizeControlPointSelectionSet(document, entries)
    const mode = options.mode ?? 'replace'
    const current = state.controlPointSelectionSet
    let next
    if (mode === 'append') {
      next = normalizeControlPointSelectionSet(document, [...current, ...normalized])
    } else if (mode === 'remove') {
      const removeKeys = new Set(normalized.map((entry) => controlPointSelectionKey(entry)))
      next = current.filter((entry) => !removeKeys.has(controlPointSelectionKey(entry)))
    } else if (mode === 'toggle') {
      const currentKeys = new Set(current.map((entry) => controlPointSelectionKey(entry)))
      next = [...current]
      for (const entry of normalized) {
        const key = controlPointSelectionKey(entry)
        const at = next.findIndex((candidate) => controlPointSelectionKey(candidate) === key)
        if (at >= 0) next.splice(at, 1)
        else if (!currentKeys.has(key)) next.push(entry)
      }
      next = normalizeControlPointSelectionSet(document, next)
    } else {
      next = normalized
    }

    const previousFocus = state.controlPointSelection
    let focus = null
    if (next.length > 0) {
      focus =
        previousFocus !== null &&
        next.some((entry) => sameControlPointSelection(entry, previousFocus))
          ? { ...previousFocus }
          : { ...next[next.length - 1] }
    }
    const ownerIds = controlPointOwnerIds(document, next)
    let nextSelectedIds
    if (ownerIds.length === 0) {
      nextSelectedIds = [...state.selectedIds]
    } else if (next.some((entry) => entryVirtual(document, entry))) {
      // 虚拟控制点（v3 曲线）跨曲线多选：对象选择**保留**已有非点对象并把
      // 所有控制点所属曲线并进来，否则选 B 曲线控制点会把 A 曲线取消选择，
      // B 的控制点标记也就没机会显示（框选/Shift 跨曲线都依赖这一点）。
      const preserved = state.selectedIds.filter((id) => {
        const object = findObject(document, id)
        return object !== undefined && object.kind !== 'point'
      })
      nextSelectedIds = normalizeSelection(document, [...preserved, ...ownerIds])
    } else {
      // 点引用控制点保持旧单选行为：对象选择就是底层 pt 对象。
      nextSelectedIds = normalizeSelection(document, ownerIds)
    }

    const setChanged = !sameControlPointSelectionSet(current, next)
    const focusChanged = !sameControlPointSelection(previousFocus, focus)
    const selectionChanged =
      state.selectedIds.length !== nextSelectedIds.length ||
      state.selectedIds.some((id, index) => id !== nextSelectedIds[index])
    state.controlPointSelectionSet = next
    state.controlPointSelection = focus
    if (selectionChanged) {
      state.selectedIds = nextSelectedIds
      state.selectedId = nextSelectedIds[0] ?? null
    }
    if (setChanged || focusChanged || selectionChanged) emit()
    return next.map((entry) => ({ ...entry }))
  }

  /** 清空多选控制点集合与焦点；不动对象选择。 */
  function clearControlPointSelection() {
    if (state.controlPointSelectionSet.length === 0 && state.controlPointSelection === null) {
      return false
    }
    state.controlPointSelection = null
    state.controlPointSelectionSet = []
    emit()
    return true
  }

  /** 当前虚拟控制点选中态（副本）；没有时为 null。 */
  function getControlPointSelection() {
    return state.controlPointSelection === null ? null : { ...state.controlPointSelection }
  }

  /** 当前多选控制点集合（副本；顺序 = 加选顺序）。 */
  function getControlPointSelectionSet() {
    return state.controlPointSelectionSet.map((entry) => ({ ...entry }))
  }

  /** Shift 点击：追加到选择末尾（已选中则保持不动，不做取消）。 */
  function appendSelect(id) {
    if (typeof id !== 'string' || id === '') return state.selectedId
    if (state.selectedIds.includes(id)) return state.selectedId
    return commitSelection(
      normalizeSelection(state.document, [...state.selectedIds, id]),
    )
  }

  /** Ctrl/⌘ 点击：已选则去掉，否则追加到选择末尾。 */
  function toggleSelect(id) {
    if (typeof id !== 'string' || id === '') return state.selectedId
    const current = [...state.selectedIds]
    const at = current.indexOf(id)
    if (at >= 0) {
      current.splice(at, 1)
      return commitSelection(normalizeSelection(state.document, current))
    }
    return commitSelection(normalizeSelection(state.document, [...current, id]))
  }

  /** 当前选中的对象 id；没有选中时 null。 */
  function getSelectedId() {
    return state.selectedId
  }

  /** 当前全部选中的对象 id（多选；第一项与 `selectedId` 相同）。 */
  function getSelectedIds() {
    return [...state.selectedIds]
  }

  /** 面板“选中层”（重命名/改色/删除命令的默认目标）；不存在时清空。 */
  function selectLayer(id) {
    const next =
      typeof id === 'string' && findLayer(state.document, id) !== undefined ? id : null
    if (next === state.selectedLayerId) return next
    state.selectedLayerId = next
    emit()
    return next
  }

  function getSelectedLayerId() {
    return state.selectedLayerId
  }

  function release() {
    listeners.clear()
  }

  return {
    subscribe,
    getState,
    load,
    // P1 增量协议：两个入口都暴露出来，命令/宿主可直接吃服务端响应。
    applyDocument,
    applyDelta,
    create,
    createBatch,
    update,
    updateBatch,
    updateDocument,
    applyGroups,
    applySelectionSets,
    recapturePolySurface,
    remove,
    // 图层：新建/改名改色/删除/当前层/改归属（P171）。
    createLayer,
    updateLayer,
    deleteLayer,
    setCurrentLayer,
    assignLayer,
    undo,
    redo,
    save,
    saveAs,
    open,
    new: newDocument,
    newDocument,
    // 3dm 交换（M6/P183）：导入替换文档、导出字节（下载由命令层做）。
    import3dm,
    export3dm,
    importDxf,
    exportDxf,
    // 块实例炸开（P237/B1；P241 UI 入口）。
    explodeBlock,
    // 块定义编辑（P251/B3）：打开/保存/取消。
    openBlockDefinition,
    saveBlockEdit,
    cancelBlockEdit,
    // 脚本事务 + AI 工具（M8/P185）。
    script,
    aiTools,
    aiCall,
    select,
    selectMany,
    toggleSelect,
    appendSelect,
    // v3 虚拟控制点：独立选中态（不创建 point 对象）；P292 起支持多选集合。
    selectControlPoint,
    selectControlPoints,
    clearControlPointSelection,
    getControlPointSelection,
    getControlPointSelectionSet,
    selectLayer,
    getSelectedId,
    getSelectedIds,
    getSelectedLayerId,
    release,
    // 供命令外的宿主/验收读原文；不参与 UI 文案。
    endpoints: GEO_ENDPOINTS,
  }
}
