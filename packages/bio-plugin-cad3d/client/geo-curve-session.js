/**
 * 曲线内核会话（P174/M2b）：**文档曲线 → 内核 curveId** 的纯逻辑层。
 *
 * ```
 * 文档（/api/geo/state）
 *   └─ 每个需要内核操作的曲线对象 ── GET  /api/geo/curve-spec?objectId=cv-3
 *                                   POST /api/geo/curve          （建 base）
 *                                   POST /api/geo/curve/trim     （重放 trim）
 *                                   POST /api/geo/curve/offset   （重放 offset）
 *                                   POST /api/geo/curve/intersect（求交）
 *                                   POST /api/geo/curve/self-intersect（自交）
 *                                   POST /api/geo/curve/project  （点到曲线投影）
 *                                   POST /api/geo/curve/dispose  （删除对象/卸载）
 * ```
 *
 * 为什么单独成会话（而不是塞进 `geo-viewport.js` 或命令）：
 *  - 请求序列、缓存与错误映射要能在 Node 里用 mock fetch 单测，不加载 three/DOM；
 *  - base 曲线可能被多条 trimmed/offset 共享：**base 建一次**、按引用计数释放，
 *    修修剪参数只重放修饰步骤，不重复建圆/弧；
 *  - 内核是**可选能力**：503/网络错误只进 `error` 字段并如实显示，绝不伪造交点。
 *
 * 缓存键是 `curveDefinitionSignature`（来源链 + 解析后的引用点坐标）：改颜色/改名/
 * 换图层不重建；点移动、trim 区间/offset 距离变化才 dispose 旧内核曲线再重建。
 * 会话只对**被用到**的曲线建内核对象（求交前 ensure），不做全文档预热。
 *
 * 本文件不 import three、不碰 DOM。
 */

import { GEO_KERNEL_CURVE_KINDS, findObject, isArchDocument } from './geo-model.js'

/** 曲线内核端点（与 `examples/bio-demo-web` 的 P174 路由一致）。 */
export const GEO_CURVE_ENDPOINTS = Object.freeze({
  /** 文档层只读查询：来源链 → 内核可执行步骤。 */
  spec: '/api/geo/curve-spec',
  create: '/api/geo/curve',
  trim: '/api/geo/curve/trim',
  offset: '/api/geo/curve/offset',
  intersect: '/api/geo/curve/intersect',
  selfIntersect: '/api/geo/curve/self-intersect',
  divide: '/api/geo/curve/divide',
  project: '/api/geo/curve/project',
  insertKnot: '/api/geo/curve/insert-knot',
  removeKnot: '/api/geo/curve/remove-knot',
  dispose: '/api/geo/curve/dispose',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function specPath(objectId) {
  return `${GEO_CURVE_ENDPOINTS.spec}?objectId=${encodeURIComponent(objectId)}`
}

/**
 * 非 2xx / `{ok:false}` → 带原文的失败。
 *
 * 内核错误（503 `solid-kernel-unavailable`、422 `solid-operation-failed`…）的
 * message 是用户能看懂的原因，**原样保留**；只有服务端没给 message 时才按状态码
 * 补一句可操作的兜底。
 */
function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `curve-http-${status}`
        : 'curve-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? `曲线内核暂时不可用（HTTP ${status}）。`
        : status > 0
          ? `曲线内核请求失败（HTTP ${status}）。`
          : '曲线内核请求失败。'
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

function fail(message, code = 'curve-request-failed') {
  return { ok: false, code, message }
}

/**
 * 曲线字段坐标：v3 直接是 `[x,y,z]`，旧文档是 `pt-N` 点引用。
 *
 * 内核会话的签名/交点/投影都走这个入口；v3 曲线不再引用点对象，但旧文档
 * 仍能打开，所以两种形态都认，坏坐标返回 null（调用方报不可内核化）。
 */
function pointOf(document, value) {
  if (Array.isArray(value)) {
    if (value.length < 3) return null
    if (!value.slice(0, 3).every((entry) => Number.isFinite(entry))) return null
    return [value[0], value[1], value[2]]
  }
  if (typeof value !== 'string' || value === '') return null
  const object = findObject(document, value)
  if (object === undefined || object.kind !== 'point') return null
  const point = object.point
  if (!Array.isArray(point) || point.length < 3) return null
  if (!point.slice(0, 3).every((entry) => Number.isFinite(entry))) return null
  return [point[0], point[1], point[2]]
}

function formatVector(vector) {
  if (!Array.isArray(vector)) return 'null'
  return `[${vector.join(',')}]`
}

/**
 * base 曲线签名：包含**解析后的引用点坐标**。
 *
 * 只把文档 id 放进去会在“点移动、圆没变”时命中旧缓存，得到过期的交点；
 * 把坐标展开又需要与 `curve-spec` 同源的解析逻辑——这里只为缓存服务，
 * 精度到 `String(number)` 即可（服务端最终会返回权威步骤）。
 */
function baseSignatureOf(document, object) {
  if (object.kind !== 'nurbs-curve') return null
  // 极点坐标 + 权 + 节点/重数 + 周期全进签名：任一变化都要重建内核曲线。
  if (!Array.isArray(object.controlPoints)) return null
  const points = []
  for (const value of object.controlPoints) {
    const point = pointOf(document, value)
    if (point === null) return null
    points.push(formatVector(point))
  }
  const weights = Array.isArray(object.weights) ? object.weights.join(',') : 'none'
  return (
    `nurbs|${object.degree}|${points.join(',')}|${weights}|` +
    `${formatVector(object.knots)}|${formatVector(object.multiplicities)}|` +
    `${object.periodic === true}`
  )
}

/**
 * 整条来源链的定义签名；不可内核化（line/polyline、坏引用、成环）时返回 null。
 *
 * 顺序与 `resolveCurveChain` 的步骤一致（内层 base 在前），trim/offset 参数
 * 发生变化会得到不同签名 → 下次 ensure 重建。
 */
export function curveDefinitionSignature(document, object) {
  if (!isRecord(object) || typeof object.id !== 'string') return null
  const modifiers = []
  const seen = new Set()
  let current = object
  for (let depth = 0; depth <= 32; depth += 1) {
    if (!isRecord(current) || typeof current.id !== 'string') return null
    if (seen.has(current.id)) return null
    seen.add(current.id)
    if (current.kind === 'trimmed-curve') {
      modifiers.push(`trim|${current.start}|${current.end}`)
      current = findObject(document, current.source)
      continue
    }
    if (current.kind === 'offset-curve') {
      modifiers.push(`offset|${current.distance}`)
      current = findObject(document, current.source)
      continue
    }
    const base = baseSignatureOf(document, current)
    if (base === null) return null
    return [base, ...modifiers.reverse()].join('>')
  }
  return null
}

/**
 * 服务端 `steps` 的形态校验：`[base, trim|offset...]`。
 *
 * 与 `curve-spec` 契约一致，但客户端仍按不可信输入处理——内核/服务端版本不匹配
 * 时不能把一个坏数组当步骤重放。
 */
function normalizeSteps(value) {
  if (!Array.isArray(value) || value.length === 0) return null
  const first = value[0]
  if (!isRecord(first) || first.type !== 'base' || !isRecord(first.spec)) return null
  const steps = [{ type: 'base', spec: first.spec }]
  for (let index = 1; index < value.length; index += 1) {
    const step = value[index]
    if (!isRecord(step)) return null
    if (step.type === 'trim') {
      if (!Number.isFinite(step.start) || !Number.isFinite(step.end)) return null
      steps.push({ type: 'trim', start: step.start, end: step.end })
      continue
    }
    if (step.type === 'offset') {
      if (!Number.isFinite(step.distance)) return null
      steps.push({ type: 'offset', distance: step.distance })
      continue
    }
    return null
  }
  return steps
}

/** 交点数组的形态校验：point 必须是三个有限数；坏项直接丢弃（不画假点）。 */
function normalizeIntersections(value) {
  if (!Array.isArray(value)) return []
  const intersections = []
  for (const item of value) {
    if (!isRecord(item) || !Array.isArray(item.point) || item.point.length < 3) continue
    const [x, y, z] = item.point
    if (![x, y, z].every((coordinate) => Number.isFinite(coordinate))) continue
    const intersection = { point: [x, y, z] }
    if (Number.isFinite(item.parameterA)) intersection.parameterA = item.parameterA
    if (Number.isFinite(item.parameterB)) intersection.parameterB = item.parameterB
    if (Number.isFinite(item.separation)) intersection.separation = item.separation
    intersections.push(intersection)
  }
  return intersections
}

/**
 * 自交结果的形态校验：`points[{point,parameterA,parameterB,transverse}]` +
 * `warnings`（字符串数组）。
 *
 * 与交点一样，坏点直接丢弃（不画假点）；warnings 只保留字符串原文。内核/服务端
 * 版本不匹配时该数组可能是 undefined，按空数组处理而不是伪造一条 warning。
 */
function normalizeSelfIntersections(value) {
  const points = []
  const warnings = []
  if (isRecord(value)) {
    if (Array.isArray(value.points)) {
      for (const item of value.points) {
        if (!isRecord(item) || !Array.isArray(item.point) || item.point.length < 3) continue
        const [x, y, z] = item.point
        if (![x, y, z].every((coordinate) => Number.isFinite(coordinate))) continue
        if (!Number.isFinite(item.parameterA) || !Number.isFinite(item.parameterB)) continue
        if (typeof item.transverse !== 'boolean') continue
        points.push({
          point: [x, y, z],
          parameterA: item.parameterA,
          parameterB: item.parameterB,
          transverse: item.transverse,
        })
      }
    }
    if (Array.isArray(value.warnings)) {
      for (const warning of value.warnings) {
        if (typeof warning === 'string') warnings.push(warning)
      }
    }
  }
  return { points, warnings }
}

/**
 * 投影结果的形态校验：`{point:[x,y,z], distance, parameter}` 三个有限值。
 *
 * 内核/服务端版本不匹配时不能把 NaN 或缺失参数当成投影点交给命令层，因此
 * 任一项不合法就整体判失败（`curve-invalid-response`），由命令提示重试。
 */
function normalizeProjection(payload) {
  if (!isRecord(payload) || !Array.isArray(payload.point) || payload.point.length < 3) return null
  const [x, y, z] = payload.point
  if (![x, y, z].every((coordinate) => Number.isFinite(coordinate))) return null
  if (!Number.isFinite(payload.distance) || !Number.isFinite(payload.parameter)) return null
  return { point: [x, y, z], distance: payload.distance, parameter: payload.parameter }
}

/**
 * 节点编辑响应 → `{controlPoints, info}`（坏形状返回 null）。
 *
 * 与 HTTP 层各校验一份是刻意的：客户端不假设“服务端一定按新契约返回”，
 * 内核/服务端版本错配时把 NaN 极点或长度不符的 weights 直接写进文档，
 * 比报一条 `curve-invalid-response` 难诊断得多。
 */
function normalizeKnotEditPayload(payload) {
  if (!isRecord(payload) || !isRecord(payload.controlPoints)) return null
  const source = payload.controlPoints
  const degree = source.degree
  if (!Number.isInteger(degree) || degree < 1) return null
  if (typeof source.rational !== 'boolean' || typeof source.periodic !== 'boolean') return null
  if (!Array.isArray(source.poles) || source.poles.length < degree + 1) return null
  const poles = []
  for (const pole of source.poles) {
    if (!Array.isArray(pole) || pole.length < 3) return null
    if (!pole.slice(0, 3).every((value) => Number.isFinite(value))) return null
    poles.push([pole[0], pole[1], pole[2]])
  }
  if (!Array.isArray(source.knots) || !Array.isArray(source.multiplicities)) return null
  if (source.knots.length < 2 || source.knots.length !== source.multiplicities.length) return null
  for (let index = 0; index < source.knots.length; index += 1) {
    const knot = source.knots[index]
    const multiplicity = source.multiplicities[index]
    if (!Number.isFinite(knot)) return null
    if (index > 0 && !(knot > source.knots[index - 1])) return null
    if (!Number.isInteger(multiplicity) || multiplicity < 1) return null
  }
  let weights = null
  if (source.weights !== null) {
    if (!Array.isArray(source.weights) || source.weights.length !== poles.length) return null
    if (!source.weights.every((weight) => Number.isFinite(weight) && weight > 0)) return null
    weights = [...source.weights]
  }
  const info = isRecord(payload.info) ? payload.info : null
  if (info === null || !Number.isFinite(info.length)) return null
  return {
    controlPoints: {
      degree,
      rational: source.rational,
      periodic: source.periodic,
      poles,
      weights,
      knots: [...source.knots],
      multiplicities: [...source.multiplicities],
    },
    info: {
      length: info.length,
      ...(isRecord(info.bounds) ? { bounds: info.bounds } : {}),
    },
  }
}

/** 对外可见的状态（不含 chainIds 等内部字段）。 */
function publicRecord(record) {
  return {
    objectId: record.objectId,
    kind: record.kind,
    definitionHash: record.definitionHash,
    curveId: record.curveId,
    hasCurve: typeof record.curveId === 'string' && record.curveId !== '',
    loading: record.loading === true,
    error: record.error,
    errorCode: record.errorCode,
  }
}

/**
 * 创建曲线内核会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(states:object[])=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoCurveSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()
  /** objectId → 缓存记录（含 chainIds：重放产生的中间/最终内核曲线）。 */
  const records = new Map()
  /** base 签名 → 共享的 base 内核曲线（refs 引用计数）。 */
  const bases = new Map()
  /** 串行化所有内核操作：文档连续变化/求交与对账并发时按到达顺序执行。 */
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
        console.warn('[bio-plugin-cad3d] 曲线会话订阅者失败', error)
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

  /** 每个已缓存曲线对象的内核状态（curveId/loading/error），调试钩子即读这个。 */
  function state() {
    return [...records.values()].map(publicRecord)
  }

  function getInfo(objectId) {
    const record = records.get(objectId)
    return record === undefined ? undefined : publicRecord(record)
  }

  /** 内核 curveId（未建/失败时 null）；求交调试用。 */
  function getKernelCurveId(objectId) {
    const record = records.get(objectId)
    return record === undefined ? null : record.curveId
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
      return fail(`曲线内核请求失败：${messageOf(error)}`, 'curve-network-error')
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
   * 释放一个内核曲线；失败只告警。
   *
   * 记录已经从客户端消失，最多泄漏到 worker 重启——不能因为一次 dispose 失败
   * 让文档对账卡住。
   */
  async function disposeCurve(curveId) {
    if (typeof curveId !== 'string' || curveId === '') return
    const result = await requestJson(GEO_CURVE_ENDPOINTS.dispose, { payload: { curveId } })
    if (!result.ok) {
      console.warn(`[bio-plugin-cad3d] 释放曲线 ${curveId} 失败：${result.message}`)
    }
  }

  /** 释放记录占的全部内核曲线，并把它从 base 的引用计数里摘掉。 */
  async function releaseRecord(record) {
    const chainIds = [...record.chainIds]
    record.chainIds = []
    record.curveId = null
    for (const curveId of chainIds) await disposeCurve(curveId)

    const baseSignature = record.baseSignature
    record.baseSignature = null
    if (typeof baseSignature !== 'string') return
    const base = bases.get(baseSignature)
    if (base === undefined) return
    base.refs.delete(record.objectId)
    if (base.refs.size > 0) return
    bases.delete(baseSignature)
    if (typeof base.curveId === 'string') await disposeCurve(base.curveId)
  }

  /**
   * 取得（或创建）一个 base 内核曲线；同一签名只建一次。
   *
   * 失败时 `base.error` 带服务端原文、`curveId` 保持 null，调用方据此失败并用
   * 同一条 message，不伪造曲线。
   */
  async function ensureBase(spec) {
    const signature = JSON.stringify(spec)
    const existing = bases.get(signature)
    if (existing !== undefined) return existing

    const base = {
      signature,
      curveId: null,
      refs: new Set(),
      loading: true,
      error: null,
      errorCode: null,
    }
    bases.set(signature, base)
    emit()
    const created = await requestJson(GEO_CURVE_ENDPOINTS.create, { payload: spec })
    if (!created.ok) {
      base.loading = false
      base.error = created.message
      base.errorCode = created.code
      emit()
      return base
    }
    const curve = isRecord(created.payload.curve) ? created.payload.curve : null
    if (curve === null || typeof curve.curveId !== 'string' || curve.curveId === '') {
      base.loading = false
      base.error = '曲线内核返回的 curve 缺少 curveId。'
      base.errorCode = 'curve-invalid-response'
      emit()
      return base
    }
    base.curveId = curve.curveId
    base.loading = false
    base.error = null
    base.errorCode = null
    emit()
    return base
  }

  /** 重放 trim/offset：每一步用上一步的 curveId 调内核，源曲线不被修改。 */
  async function replay(steps, curveId, chainIds) {
    let current = curveId
    for (let index = 1; index < steps.length; index += 1) {
      const step = steps[index]
      const result =
        step.type === 'trim'
          ? await requestJson(GEO_CURVE_ENDPOINTS.trim, {
              payload: { curveId: current, start: step.start, end: step.end },
            })
          : await requestJson(GEO_CURVE_ENDPOINTS.offset, {
              payload: { curveId: current, distance: step.distance },
            })
      if (!result.ok) {
        // 已建出的中间曲线要还回去，避免失败重试时在 worker 里越堆越多。
        for (const created of chainIds) await disposeCurve(created)
        return result
      }
      const info =
        step.type === 'trim'
          ? isRecord(result.payload.segment)
            ? result.payload.segment
            : null
          : isRecord(result.payload.curve)
            ? result.payload.curve
            : null
      if (info === null || typeof info.curveId !== 'string' || info.curveId === '') {
        for (const created of chainIds) await disposeCurve(created)
        return fail('曲线内核返回的曲线缺少 curveId。', 'curve-invalid-response')
      }
      current = info.curveId
      chainIds.push(current)
    }
    return { ok: true, curveId: current }
  }

  /**
   * 保证一个文档曲线对象有最新的内核曲线。
   *
   * 签名相同直接命中缓存（零请求）；不同才 dispose 旧链、取 curve-spec、建 base、
   * 重放修饰步骤。每一步失败都把**服务端原文**写进 error 并结束，不拿上一版
   * 内核曲线冒充当前定义。
   */
  async function ensureInDocument(document, object) {
    const signature = curveDefinitionSignature(document, object)
    if (signature === null) {
      return fail(
        `曲线 ${object.id} 无法生成内核 curve spec（line/polyline 或引用不完整）。`,
        'curve-not-kernelizable',
      )
    }
    const existing = records.get(object.id)
    if (existing !== undefined && existing.definitionHash === signature) {
      if (existing.error !== null) {
        return fail(existing.error, existing.errorCode ?? 'curve-kernel-failed')
      }
      return { ok: true, curveId: existing.curveId, record: existing }
    }

    const record =
      existing ?? {
        objectId: object.id,
        kind: object.kind,
        definitionHash: null,
        baseSignature: null,
        chainIds: [],
        curveId: null,
        loading: false,
        error: null,
        errorCode: null,
      }
    record.kind = object.kind
    record.loading = true
    record.error = null
    records.set(object.id, record)
    emit()

    // 定义变了：先释放旧链（含 base 引用），再重建。
    if (existing !== undefined) await releaseRecord(record)

    const spec = await requestJson(specPath(object.id), { method: 'GET' })
    if (!spec.ok) {
      record.loading = false
      record.error = spec.message
      record.errorCode = spec.code
      record.definitionHash = signature
      emit()
      return fail(spec.message, spec.code)
    }
    const steps = normalizeSteps(spec.payload.steps)
    if (steps === null) {
      record.loading = false
      record.error = '曲线内核返回的 curve-spec 无法识别（缺 base 或步骤参数非法）。'
      record.errorCode = 'curve-invalid-response'
      record.definitionHash = signature
      emit()
      return fail(record.error, record.errorCode)
    }

    const base = await ensureBase(steps[0].spec)
    if (base.error !== null || base.curveId === null) {
      record.loading = false
      record.error = base.error ?? '曲线内核未返回 base curveId。'
      record.errorCode = base.errorCode ?? 'curve-kernel-failed'
      record.definitionHash = signature
      emit()
      return fail(record.error, record.errorCode)
    }
    base.refs.add(record.objectId)
    record.baseSignature = base.signature

    const chainIds = []
    const replayed = await replay(steps, base.curveId, chainIds)
    if (!replayed.ok) {
      // base 引用也要还掉：否则一条坏链会让共享 base 永远不被释放。
      await releaseRecord(record)
      record.loading = false
      record.error = replayed.message
      record.errorCode = replayed.code
      record.definitionHash = signature
      emit()
      return replayed
    }

    record.chainIds = chainIds
    record.curveId = replayed.curveId
    record.loading = false
    record.error = null
    record.errorCode = null
    record.definitionHash = signature
    emit()
    return { ok: true, curveId: record.curveId, record }
  }

  /**
   * 求交：两条文档曲线各自 ensure（base + trim/offset 重放），再调内核精确求交。
   *
   * 返回值 `{ok:true, intersections}`；内核失败（503/422/网络）原样返回
   * `{ok:false, code, message}`。**不写文档**——创建交点点对象由命令层决定。
   */
  function intersectObjects(idA, idB) {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      if (typeof idA !== 'string' || typeof idB !== 'string' || idA === '' || idB === '') {
        return fail('求交需要两条曲线的对象 id。', 'curve-invalid-parameter')
      }
      if (idA === idB) return fail('不能对同一条曲线求交。', 'curve-invalid-parameter')
      const objectA = findObject(document, idA)
      const objectB = findObject(document, idB)
      if (objectA === undefined) return fail(`未找到几何对象 ${idA}。`, 'curve-not-found')
      if (objectB === undefined) return fail(`未找到几何对象 ${idB}。`, 'curve-not-found')
      for (const object of [objectA, objectB]) {
        if (!GEO_KERNEL_CURVE_KINDS.includes(object.kind)) {
          return fail(
            `曲线 ${object.id} 是 ${object.kind}：内核没有精确直线/折线曲线（M2b），不能求交。`,
            'curve-not-kernelizable',
          )
        }
      }

      const first = await ensureInDocument(document, objectA)
      if (!first.ok) return first
      const second = await ensureInDocument(document, objectB)
      if (!second.ok) return second
      if (released) return fail('曲线内核会话已释放。', 'curve-released')

      const result = await requestJson(GEO_CURVE_ENDPOINTS.intersect, {
        payload: { a: first.curveId, b: second.curveId },
      })
      if (!result.ok) return result
      return {
        ok: true,
        intersections: normalizeIntersections(result.payload.intersections),
        curveA: first.curveId,
        curveB: second.curveId,
      }
    })
  }

  /**
   * 曲线自交检测（P5）：文档曲线 ensure（base + trim/offset 重放）后调内核
   * `curve.self_intersect`。
   *
   * 返回值 `{ok:true, points, warnings, curveId}`；内核失败（503/422/网络）原样
   * 返回 `{ok:false, code, message}`。**只读**：不写文档、不注册新曲线。
   * `warnings` 是后端对相切/重合的原文说明，原样交给调用方展示。
   */
  function selfIntersectObject(objectId, tolerance) {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      if (typeof objectId !== 'string' || objectId === '') {
        return fail('自交检测需要一个曲线对象 id。', 'curve-invalid-parameter')
      }
      if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance <= 0)) {
        return fail('自交检测容差必须是有限正数。', 'curve-invalid-parameter')
      }
      const object = findObject(document, objectId)
      if (object === undefined) return fail(`未找到几何对象 ${objectId}。`, 'curve-not-found')
      if (!GEO_KERNEL_CURVE_KINDS.includes(object.kind)) {
        return fail(
          `对象 ${object.id} 是 ${object.kind}：不是内核曲线，不能做自交检测。`,
          'curve-not-kernelizable',
        )
      }
      const ensured = await ensureInDocument(document, object)
      if (!ensured.ok) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const result = await requestJson(GEO_CURVE_ENDPOINTS.selfIntersect, {
        payload: {
          curveId: ensured.curveId,
          ...(tolerance === undefined ? {} : { tolerance }),
        },
      })
      if (!result.ok) return result
      const normalized = normalizeSelfIntersections(result.payload)
      return {
        ok: true,
        curveId: ensured.curveId,
        points: normalized.points,
        warnings: normalized.warnings,
      }
    })
  }

  /**
   * 内核曲线 × 文档直线/折线（解析曲线）的精确求交（P298）。
   *
   * line/polyline 没有内核对象，按段生成 **2 点样条**（OCCT 上就是一条精确
   * 直线段）临时建内核曲线，逐段与目标内核曲线求交，再把段内参数映射回整条
   * 解析曲线的归一化弧长参数。临时曲线在 finally 里全部 dispose，不进文档。
   *
   * @param {string} objectId 内核曲线对象 id
   * @param {Array<{spec: object, startParameter: number, endParameter: number}>} segments
   *   解析曲线分段（按顺序，参数是整条曲线上的归一化弧长参数）
   */
  function intersectObjectWithSegments(objectId, segments) {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      const object = findObject(document, objectId)
      if (object === undefined) return fail(`未找到几何对象 ${objectId}。`, 'curve-not-found')
      if (!GEO_KERNEL_CURVE_KINDS.includes(object.kind)) {
        return fail(
          `曲线 ${object.id} 是 ${object.kind}：这条路径要求一侧是内核曲线。`,
          'curve-not-kernelizable',
        )
      }
      const list = Array.isArray(segments) ? segments : []
      if (list.length === 0) return fail('解析曲线没有可求交的线段。', 'curve-invalid-parameter')
      const ensured = await ensureInDocument(document, object)
      if (!ensured.ok) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const temporary = []
      const intersections = []
      try {
        for (const segment of list) {
          const spec = segment?.spec
          if (spec === null || typeof spec !== 'object') {
            return fail('解析曲线分段缺少内核 spec。', 'curve-invalid-parameter')
          }
          const created = await requestJson(GEO_CURVE_ENDPOINTS.create, { payload: spec })
          if (!created.ok) return created
          const curve = isRecord(created.payload.curve) ? created.payload.curve : null
          if (curve === null || typeof curve.curveId !== 'string' || curve.curveId === '') {
            return fail('临时曲线缺少 curveId。', 'curve-invalid-response')
          }
          temporary.push(curve.curveId)
          const result = await requestJson(GEO_CURVE_ENDPOINTS.intersect, {
            payload: { a: ensured.curveId, b: curve.curveId },
          })
          if (!result.ok) return result
          const startParameter = Number(segment.startParameter)
          const endParameter = Number(segment.endParameter)
          for (const hit of normalizeIntersections(result.payload.intersections)) {
            const local = hit.parameterB
            const parameterAnalytic =
              startParameter + local * (endParameter - startParameter)
            intersections.push({
              point: hit.point,
              parameterKernel: hit.parameterA,
              parameterAnalytic: Math.min(1, Math.max(0, parameterAnalytic)),
              separation: hit.separation,
            })
          }
        }
      } finally {
        for (const curveId of temporary) await disposeCurve(curveId)
      }
      // 相邻段共享端点：同一位置的交点只保留一次。
      const seen = new Set()
      const deduped = []
      for (const hit of intersections) {
        const key = hit.point.map((value) => Math.round(value * 1e6) / 1e6).join(',')
        if (seen.has(key)) continue
        seen.add(key)
        deduped.push(hit)
      }
      deduped.sort((left, right) => left.parameterKernel - right.parameterKernel)
      return { ok: true, intersections: deduped }
    })
  }

  /**
   * 定数/定距等分（P298）：只读，返回点 + 归一化参数，不写文档。
   *
   * 与 `intersectObjects` 同一前置：line/polyline 没有内核曲线，明确回
   * `curve-not-kernelizable`（由命令层用文档几何做解析等分）；其余 kind 先
   * `ensureInDocument` 再调 `POST /api/geo/curve/divide`。内核失败原样返回。
   */
  function divideObject(objectId, request) {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      if (typeof objectId !== 'string' || objectId === '') {
        return fail('等分需要曲线的对象 id。', 'curve-invalid-parameter')
      }
      if (request === null || typeof request !== 'object') {
        return fail('等分需要 {segments} 或 {distance} 之一。', 'curve-invalid-parameter')
      }
      const hasSegments = request.segments !== undefined
      const hasDistance = request.distance !== undefined
      if (hasSegments === hasDistance) {
        return fail(
          'segments 与 distance 必须且只能给一个（定数等分或定距等分）。',
          'curve-invalid-parameter',
        )
      }
      if (hasSegments) {
        const segments = request.segments
        if (!Number.isInteger(segments) || segments < 2) {
          return fail('等分段的 segments 必须是 ≥2 的整数。', 'curve-invalid-parameter')
        }
      } else if (!(Number.isFinite(request.distance) && request.distance > 0)) {
        return fail('定距等分的 distance 必须是 >0 的有限数（米）。', 'curve-invalid-parameter')
      }
      const object = findObject(document, objectId)
      if (object === undefined) return fail(`未找到几何对象 ${objectId}。`, 'curve-not-found')
      if (!GEO_KERNEL_CURVE_KINDS.includes(object.kind)) {
        return fail(
          `曲线 ${object.id} 是 ${object.kind}：内核没有精确直线/折线曲线，不能走内核等分。`,
          'curve-not-kernelizable',
        )
      }
      const ensured = await ensureInDocument(document, object)
      if (!ensured.ok) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const result = await requestJson(GEO_CURVE_ENDPOINTS.divide, {
        payload: { curveId: ensured.curveId, request },
      })
      if (!result.ok) return result
      const division = isRecord(result.payload.division) ? result.payload.division : null
      if (division === null || !Array.isArray(division.points)) {
        return fail(
          '曲线内核返回的等分结果不完整（缺 points）。',
          'curve-invalid-response',
        )
      }
      return { ok: true, division, curveId: ensured.curveId }
    })
  }

  /**
   * 点到曲线投影（P190/M2b 收尾）：先 `ensureInDocument` 把文档曲线变成内核
   * curveId（复用 base 缓存），再 `POST /api/geo/curve/project`。
   *
   * 返回 `{ok:true, projection:{point,distance,parameter}, curveId}`；内核失败
   * （503/422/网络）原样返回 `{ok:false, code, message}`。**不写文档**——创建
   * 投影点由命令层决定（含与已有点的 1e-6 去重）。
   */
  function projectPointToCurve(objectId, point) {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      if (typeof objectId !== 'string' || objectId === '') {
        return fail('投影需要曲线的对象 id。', 'curve-invalid-parameter')
      }
      if (
        !Array.isArray(point) ||
        point.length < 3 ||
        !point.slice(0, 3).every((coordinate) => Number.isFinite(coordinate))
      ) {
        return fail('投影需要一个三维坐标 [x, y, z]（米）。', 'curve-invalid-parameter')
      }
      const object = findObject(document, objectId)
      if (object === undefined) return fail(`未找到几何对象 ${objectId}。`, 'curve-not-found')
      if (!GEO_KERNEL_CURVE_KINDS.includes(object.kind)) {
        return fail(
          `曲线 ${object.id} 是 ${object.kind}：内核没有精确直线/折线曲线（M2b），不能投影。`,
          'curve-not-kernelizable',
        )
      }

      const ensured = await ensureInDocument(document, object)
      if (!ensured.ok) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')

      const result = await requestJson(GEO_CURVE_ENDPOINTS.project, {
        payload: { curveId: ensured.curveId, point: [point[0], point[1], point[2]] },
      })
      if (!result.ok) return result
      const projection = normalizeProjection(result.payload)
      if (projection === null) {
        return fail(
          '曲线内核返回的投影结果不完整（缺坐标/距离/参数）。',
          'curve-invalid-response',
        )
      }
      return { ok: true, projection, curveId: ensured.curveId }
    })
  }

  /**
   * 节点编辑的公共前置：会话未释放、文档已加载、对象存在且是 **NURBS 曲线**。
   *
   * 只在 `nurbs-curve` 上开放：曲线统一后样条也只是带 `primitive` 的
   * NURBS 曲线，节点编辑写回的极点不会改变“这条曲线是样条”的提示语义
   * （提示会被 store 按几何编辑丢弃，读取端重新分类）。
   */
  async function ensureNurbsForKnotEdit(objectId, actionText) {
    const document = lastDocument
    if (released) return fail('曲线内核会话已释放。', 'curve-released')
    if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
    if (typeof objectId !== 'string' || objectId === '') {
      return fail(`${actionText}需要曲线的对象 id。`, 'curve-invalid-parameter')
    }
    const object = findObject(document, objectId)
    if (object === undefined) return fail(`未找到几何对象 ${objectId}。`, 'curve-not-found')
    if (object.kind !== 'nurbs-curve') {
      return fail(
        `曲线 ${object.id} 是 ${object.kind}：节点编辑只支持 NURBS 曲线。`,
        'curve-not-nurbs',
      )
    }
    return ensureInDocument(document, object)
  }

  /**
   * 插入节点：`POST /api/geo/curve/insert-knot`，内核同一个 curveId 重建曲线。
   *
   * 返回 `{ok:true, curveId, controlPoints, info}`；HTTP/内核错误（400/422/503/
   * 网络）原样作为 `{ok:false, code, message, field?}` 返回，由命令层显示原文。
   * **不写文档**——极点增删与曲线补丁由 `index.js` 用一条脚本事务提交。
   *
   * @param {string} objectId `nurbs-curve` 对象 id
   * @param {number} u 曲线参数（OCCT 参数空间，不是归一化 0..1）
   * @param {number} [times] 插入次数（缺省 1）
   */
  function insertKnot(objectId, u, times) {
    return queue(async () => {
      if (!Number.isFinite(u)) {
        return fail('插入参数 u 必须是有限数（曲线参数，不是归一化参数）。', 'curve-invalid-parameter')
      }
      if (times !== undefined && (!Number.isInteger(times) || times < 1)) {
        return fail('插入次数 times 必须是正整数。', 'curve-invalid-parameter')
      }
      const ensured = await ensureNurbsForKnotEdit(objectId, '插入节点')
      if (ensured.ok !== true) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const payload = { curveId: ensured.curveId, u }
      if (times !== undefined) payload.times = times
      const result = await requestJson(GEO_CURVE_ENDPOINTS.insertKnot, { payload })
      if (!result.ok) return result
      const normalized = normalizeKnotEditPayload(result.payload)
      if (normalized === null) {
        return fail(
          '曲线内核返回的节点插入结果不完整（缺控制点/knots/info）。',
          'curve-invalid-response',
        )
      }
      return { ok: true, curveId: ensured.curveId, ...normalized }
    })
  }

  /**
   * 删除节点：`POST /api/geo/curve/remove-knot`（index 1 基 distinct 节点）。
   *
   * 契约与 {@link insertKnot} 相同：只负责内核 + 响应归一化，不写文档。
   */
  function removeKnot(objectId, index, times) {
    return queue(async () => {
      if (!Number.isInteger(index) || index < 1) {
        return fail('节点序号 index 必须是 ≥1 的整数（1 基 distinct 节点）。', 'curve-invalid-parameter')
      }
      if (times !== undefined && (!Number.isInteger(times) || times < 1)) {
        return fail('删除次数 times 必须是正整数。', 'curve-invalid-parameter')
      }
      const ensured = await ensureNurbsForKnotEdit(objectId, '删除节点')
      if (ensured.ok !== true) return ensured
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const payload = { curveId: ensured.curveId, index }
      if (times !== undefined) payload.times = times
      const result = await requestJson(GEO_CURVE_ENDPOINTS.removeKnot, { payload })
      if (!result.ok) return result
      const normalized = normalizeKnotEditPayload(result.payload)
      if (normalized === null) {
        return fail(
          '曲线内核返回的节点删除结果不完整（缺控制点/knots/info）。',
          'curve-invalid-response',
        )
      }
      return { ok: true, curveId: ensured.curveId, ...normalized }
    })
  }

  async function run(document) {
    lastDocument = document
    if (released) return fail('曲线内核会话已释放。', 'curve-released')
    const objects = isArchDocument(document)
      ? document.objects.filter((object) => GEO_KERNEL_CURVE_KINDS.includes(object?.kind))
      : []
    const targets = new Map(objects.map((object) => [object.id, object]))

    for (const [objectId, record] of [...records]) {
      if (released) break
      const object = targets.get(objectId)
      const signature = object === undefined ? null : curveDefinitionSignature(document, object)
      // 对象删除、换文档、点移动/参数变化：旧内核曲线都不再代表当前文档。
      if (object !== undefined && signature !== null && signature === record.definitionHash) continue
      records.delete(objectId)
      emit()
      await releaseRecord(record)
    }
    return { ok: true, states: state() }
  }

  /**
   * 与文档对账：删除已消失/定义已变的缓存与内核曲线。
   *
   * 不预热：只有被求交/投影（`intersectObjects` / `projectPointToCurve`）用到的
   * 曲线才会 `ensure` 建内核对象。连续调用按顺序串行执行，最后一个快照决定最终状态。
   */
  function sync(document) {
    const task = chain.then(() => run(document))
    chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  /** 失败重试：把出错的记录重新 ensure 一次（命令/面板可调）。 */
  function retry() {
    return queue(async () => {
      const document = lastDocument
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'curve-not-loaded')
      for (const record of [...records.values()]) {
        if (record.error === null) continue
        const object = findObject(document, record.objectId)
        if (object === undefined) continue
        record.definitionHash = null
        await ensureInDocument(document, object)
      }
      return { ok: true, states: state() }
    })
  }

  /**
   * 丢弃一个对象的缓存内核曲线（不删文档对象）。
   *
   * 节点编辑在 worker 里是**原地重建**：一旦内核调用成功、后续文档事务却失败
   * （签名过期/服务端拒绝），这条缓存已不再代表旧文档。下次操作若命中旧
   * `definitionHash` 就会拿编辑过的曲线去投影/求交，因此必须显式释放、迫使
   * `ensure` 重建。
   */
  function invalidate(objectId) {
    return queue(async () => {
      if (released) return fail('曲线内核会话已释放。', 'curve-released')
      const record = records.get(objectId)
      if (record === undefined) return { ok: true, invalidated: false }
      records.delete(objectId)
      emit()
      await releaseRecord(record)
      return { ok: true, invalidated: true }
    })
  }

  /** 释放全部内核曲线（删除全部对象/插件卸载/换文档）。 */
  async function disposeAll() {
    for (const record of records.values()) await releaseRecord(record)
    records.clear()
    for (const base of bases.values()) {
      if (typeof base.curveId === 'string') await disposeCurve(base.curveId)
    }
    bases.clear()
    emit()
    return { ok: true }
  }

  /** 结束会话：不再接受任何操作；监听者清空（内核曲线由 disposeAll 先行释放）。 */
  function release() {
    released = true
    listeners.clear()
    records.clear()
    bases.clear()
  }

  return {
    subscribe,
    state,
    getInfo,
    getKernelCurveId,
    sync,
    retry,
    intersectObjects,
    intersectObjectWithSegments,
    selfIntersectObject,
    divideObject,
    projectPointToCurve,
    insertKnot,
    removeKnot,
    invalidate,
    disposeAll,
    release,
    endpoints: GEO_CURVE_ENDPOINTS,
  }

  function queue(task) {
    const runTask = chain.then(task, task)
    chain = runTask.then(
      () => undefined,
      () => undefined,
    )
    return runTask
  }
}
