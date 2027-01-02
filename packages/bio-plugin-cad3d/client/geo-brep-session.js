/**
 * B-rep 编辑内核会话（P181/M4 + P192/M3 收尾）：**body / 曲面 → /api/solid/brep → 结果网格**。
 *
 * ```
 * 源实体（/api/solid） ── POST /api/solid/brep              （圆角/倒角/抽壳/偏移/加厚/截面）
 * 源曲面（/api/geo）   ── POST /api/solid/brep/sew          （缝合多个 surface-N）
 *                        POST /api/solid/brep/trim         （按平面修剪一个 surface-N）
 *                        POST /api/solid/brep/tessellate    （取显示网格 + faceOfTriangle/边线）
 *                        POST /api/solid/brep/dispose       （清空结果/卸载）
 * ```
 *
 * 曲面级结果与实体 B-rep 结果共用 `brep-N` 命名空间与这一个会话：面板/视口/清空
 * 命令只有一份实现（`kind` 区分 `sew` / `trim` 与六种实体编辑）。`adopt` 是
 * "HTTP 以外的调用方（如未来的 AI 工具/脚本）已经有结果对象"时登记结果的入口；
 * `sew` / `trim` 是同一套登记逻辑 + 对应 POST。
 *
 * 为什么单独成会话（而不是塞进视口或命令）：
 *  - 请求顺序、缓存、错误映射要能在 Node 里用 mock fetch 单测，不加载 three/DOM；
 *  - 结果**不替换源 body**：brep 是独立命名空间（`brep-N`），源仍保留在
 *    `session.js` 的体列表里，视口可切换显示源/结果；
 *  - 内核错误（400/404/422/503）的 message 原样进结果，绝不伪造体积/面数。
 *
 * 与 `/api/solid/tessellate` 的区别：B-rep 结果可能是**纯边**（section：
 * positions/indices 为空、只有 edges），所以这里用独立的归一化函数，
 * 不套"必须至少 3 个顶点"的 body 网格校验。
 *
 * 本文件不 import three、不碰 DOM。
 */

/** B-rep 内核端点（与 `examples/bio-demo-web/src/geo-brep-api.ts` 的路由一致）。 */
import { t } from './i18n.js'
export const GEO_BREP_ENDPOINTS = Object.freeze({
  apply: '/api/solid/brep',
  tessellate: '/api/solid/brep/tessellate',
  dispose: '/api/solid/brep/dispose',
  sew: '/api/solid/brep/sew',
  trim: '/api/solid/brep/trim',
  trimCurves: '/api/solid/brep/trim-curves',
  chain: '/api/solid/brep/chain',
  snapshot: '/api/solid/brep/snapshot',
  extractFace: '/api/solid/brep/extract-face',
  extractFaces: '/api/solid/brep/extract-faces',
  split: '/api/solid/brep/split',
  restore: '/api/solid/brep/restore',
})

/**
 * 原生 B-rep 编辑端点（P269）。
 *
 * 与 `/api/solid/brep/*`（wasm 内核）分开：边圆角走原生 sidecar 的
 * `BRepFilletAPI_MakeFillet`，是否可用只取决于 `BIO_OCCT_NATIVE_BIN` 与握手
 * 能力（`filletBrepEdges`）。没有 binary 时 POST 回 503，status 回
 * `available:false` + 原因；命令层据此禁用，不伪造结果。
 */
export const GEO_BREP_NATIVE_ENDPOINTS = Object.freeze({
  status: '/api/native/brep/status',
  filletEdges: '/api/native/brep/fillet-edges',
  // P307：B-Rep 单张面的反修剪（Untrim 面）。
  untrimFace: '/api/native/brep/untrim-face',
  blendEdges: '/api/native/brep/blend-edges',
  blendSurfaces: '/api/native/brep/blend-surfaces',
})

/** 六种实体 B-rep 编辑（内核 `GeoBrepOp['kind']`；`apply` 只接受这些）。 */
export const BREP_KINDS = Object.freeze([
  'fillet',
  'chamfer',
  'shell',
  'offset',
  'thicken',
  'section',
])

/**
 * 曲面级 B-rep 操作（M3 收尾）。
 *
 * 与 {@link BREP_KINDS} 分开：它们不是 `GeoBrepOp`（输入是 surface-N / 修剪平面），
 * 由独立的 `/sew`、`/trim` 产生，但结果同样进 `brep-N` 并由本会话显示/清空。
 */
export const BREP_SURFACE_KINDS = Object.freeze(['sew', 'trim', 'offset', 'shell', 'flip'])

/** 会话能接受的全部结果 kind（实体编辑 + 曲面级操作）。 */
export const BREP_RESULT_KINDS = Object.freeze([...BREP_KINDS, ...BREP_SURFACE_KINDS])

/** 面板/通知用的中文名；命令标题不从这里取（命令表要稳定）。 */
export const BREP_KIND_LABELS = Object.freeze({
  get fillet() { return t('cad3d.session.fillet') },
  get chamfer() { return t('cad3d.session.chamfer') },
  get shell() { return t('cad3d.session.shell-shell-surface') },
  get offset() { return t('cad3d.session.offset-body-offset-surface') },
  get thicken() { return t('cad3d.session.thicken') },
  get section() { return t('cad3d.dialog.section') },
  get sew() { return t('cad3d.session.sew-surfaces') },
  get trim() { return t('cad3d.dialog.trim-surface') },
  get flip() { return t('cad3d.session.flip-direction') },
})

/** 修剪保留侧（与内核 `GeoTrimKeepSide` 一致）。 */
export const BREP_KEEP_SIDES = Object.freeze(['positive', 'negative'])

/** 按闭合曲线修剪的保留侧（与内核 `GeoTrimCurveKeep` 一致）。 */
export const BREP_TRIM_CURVE_KEEPS = Object.freeze(['inside', 'outside'])

/** 按闭合曲线修剪的保留侧中文名（对话框/通知共用一份）。 */
export const BREP_TRIM_CURVE_KEEP_LABELS = Object.freeze({
  get inside() { return t('cad3d.session.keep-boundary-inside') },
  get outside() { return t('cad3d.session.keep-boundary-outside') },
})

/** 显示模式：只看结果 / 源+结果 / 只看源。 */
export const BREP_DISPLAY_MODES = Object.freeze(['result', 'both', 'source'])

export const BREP_DISPLAY_LABELS = Object.freeze({
  get result() { return t('cad3d.panel.result') },
  get both() { return t('cad3d.session.source-result') },
  get source() { return t('cad3d.session.source') },
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function fail(message, code = 'brep-request-failed', extra = {}) {
  return { ok: false, code, message, ...extra }
}

/**
 * 面号列表规范化（P266）：非空、非负整数、不重复，返回**升序**副本。
 *
 * 升序是刻意约定：内核按升序缝合、`editHistory.faces` 也按升序记录，界面
 * 与文档里"同一组面"的表示不会因为用户点选顺序不同而变化。
 */
function normalizeFaceIndexList(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(t('cad3d.session.the-face-number-list-must-be-a-non-empty-array'), 'brep-invalid-parameter', { field: 'faceIds' })
  }
  const seen = new Set()
  const faceIds = []
  for (const item of value) {
    if (!Number.isInteger(item) || item < 0) {
      return fail(
        t('cad3d.session.face-numbers-must-be-non-negative-integers', { p0: String(item) }),
        'brep-invalid-parameter',
        { field: 'faceIds' },
      )
    }
    if (seen.has(item)) {
      return fail(t('cad3d.session.face-numbers-cannot-repeat-p0-appears-twice', { p0: item }), 'brep-invalid-parameter', {
        field: 'faceIds',
      })
    }
    seen.add(item)
    faceIds.push(item)
  }
  faceIds.sort((left, right) => left - right)
  return { ok: true, faceIds }
}

/**
 * 文档快照 `{codec, dataBase64}` 的形状复核。
 *
 * 快照字节不自描述：没有 codec 就不知道归哪个后端读。客户端只做形状检查，
 * `codec` 是否被当前后端支持由服务端/内核判（明确 422，不猜）。
 */
function isBrepSnapshot(value) {
  return (
    isRecord(value) &&
    typeof value.codec === 'string' &&
    value.codec !== '' &&
    typeof value.dataBase64 === 'string' &&
    value.dataBase64 !== ''
  )
}

/** 快照响应形状复核：缺 brep`{codec, dataBase64}`/topology 不能当成功写入文档。 */
function normalizeSnapshotResponse(payload) {
  if (!isRecord(payload) || !isBrepSnapshot(payload.brep) || !isRecord(payload.topology)) {
    return fail(
      t('cad3d.session.the-snapshot-response-is-missing-brep-codec'),
      'brep-invalid-response',
    )
  }
  return { ok: true, snapshot: payload }
}

/**
 * 三角形下标 → B-Rep 面号（`tessellate.faceOfTriangle` 同口径）。
 *
 * 返回 `null` 表示"这个三角形没有面号"（缺字段/越界/非整数），调用方应当
 * 当作没点中面，而不是回落到 0——0 是一个合法的面。
 */
export function faceIdOfTriangle(faceOfTriangle, triangleIndex) {
  if (faceOfTriangle === null || faceOfTriangle === undefined) return null
  if (typeof faceOfTriangle.length !== 'number') return null
  if (!Number.isInteger(triangleIndex) || triangleIndex < 0) return null
  if (triangleIndex >= faceOfTriangle.length) return null
  const value = faceOfTriangle[triangleIndex]
  return Number.isInteger(value) && value >= 0 ? value : null
}

/** 面号集合 → 命中的三角形下标（视口高亮选中面时用；纯函数便于单测）。 */
export function trianglesOfFaces(faceOfTriangle, faceIds) {
  if (faceOfTriangle === null || faceOfTriangle === undefined) return []
  if (typeof faceOfTriangle.length !== 'number') return []
  const wanted = new Set(
    (Array.isArray(faceIds) ? faceIds : []).filter(
      (faceId) => Number.isInteger(faceId) && faceId >= 0,
    ),
  )
  if (wanted.size === 0) return []
  const triangles = []
  for (let index = 0; index < faceOfTriangle.length; index += 1) {
    if (wanted.has(faceOfTriangle[index])) triangles.push(index)
  }
  return triangles
}

/**
 * 归一化抽壳的 faceIds：去重、升序、只接受非负整数。
 *
 * `null`/空数组表示"不指定面"＝封闭空腔（内核口径），不是错误。
 */
export function normalizeFaceIds(faceIds) {
  if (faceIds === null || faceIds === undefined) {
    return { ok: true, faceIds: null }
  }
  if (!Array.isArray(faceIds)) {
    return fail(t('cad3d.session.shell-faceids-must-be-an-array-of-face-numbers'), 'brep-invalid-parameter', { field: 'faceIds' })
  }
  const unique = []
  for (const value of faceIds) {
    if (!Number.isInteger(value) || value < 0) {
      return fail(
        t('cad3d.session.shell-faceids-must-be-non-negative-integers', { p0: String(value) }),
        'brep-invalid-parameter',
        { field: 'faceIds' },
      )
    }
    if (!unique.includes(value)) unique.push(value)
  }
  unique.sort((a, b) => a - b)
  return { ok: true, faceIds: unique.length === 0 ? null : unique }
}

/**
 * 校验并规范化一个 B-rep op。
 *
 * 本地只拦"不可能被内核接受"的形态（未知 kind、缺 id、非正参数）；几何
 * 能不能做出来交给内核——这里不替内核猜结果，失败时服务端 message 才是
 * 用户看到的原文。
 */
export function validateBrepOp(op) {
  if (!isRecord(op)) {
    return fail(t('cad3d.session.a-b-rep-operation-must-be-an-object-geobrepop'), 'brep-invalid-parameter', { field: 'body' })
  }
  const kind = op.kind
  if (!BREP_KINDS.includes(kind)) {
    return fail(
      t('cad3d.session.unknown-b-rep-operation-p0-only-p1-are-supported', { p0: String(kind), p1: BREP_KINDS.join(' / ') }),
      'brep-invalid-parameter',
      { field: 'kind' },
    )
  }
  const bodyId = op.bodyId
  if (
    (typeof bodyId !== 'string' && typeof bodyId !== 'number') ||
    String(bodyId) === ''
  ) {
    return fail(t('cad3d.session.the-b-rep-operation-is-missing-bodyid'), 'brep-invalid-parameter', { field: 'bodyId' })
  }
  const positive = (value, field, label) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) {
      return fail(t('cad3d.session.p0-must-be-a-finite-number-greater-than-0', { p0: label }), 'brep-invalid-parameter', { field })
    }
    return null
  }
  const positiveField = (field, label) => {
    const problem = positive(op[field], field, label)
    if (problem !== null) return problem
    return null
  }
  const normalized = { kind, bodyId }
  if (kind === 'fillet') {
    const problem = positiveField('radius', t('cad3d.session.fillet-radius'))
    if (problem !== null) return problem
    normalized.radius = op.radius
  } else if (kind === 'chamfer') {
    const problem = positiveField('distance', t('cad3d.session.chamfer-distance'))
    if (problem !== null) return problem
    normalized.distance = op.distance
  } else if (kind === 'shell') {
    const problem = positiveField('thickness', t('cad3d.session.shell-thickness'))
    if (problem !== null) return problem
    normalized.thickness = op.thickness
    const faceIds = normalizeFaceIds(op.faceIds)
    if (!faceIds.ok) return faceIds
    // 空数组＝封闭空腔：连 faceIds 字段都不发，避免两种"没有面"的口径。
    if (faceIds.faceIds !== null) normalized.faceIds = faceIds.faceIds
  } else if (kind === 'offset') {
    if (typeof op.distance !== 'number' || !Number.isFinite(op.distance) || op.distance === 0) {
      return fail(t('cad3d.session.offset-distance-must-be-a-non-zero-finite-number'), 'brep-invalid-parameter', { field: 'distance' })
    }
    normalized.distance = op.distance
  } else if (kind === 'thicken') {
    const problem = positiveField('thickness', t('cad3d.session.thicken-thickness'))
    if (problem !== null) return problem
    normalized.thickness = op.thickness
  } else {
    const otherBodyId = op.otherBodyId
    if (
      (typeof otherBodyId !== 'string' && typeof otherBodyId !== 'number') ||
      String(otherBodyId) === ''
    ) {
      return fail(t('cad3d.session.the-section-operation-is-missing-otherbodyid'), 'brep-invalid-parameter', { field: 'otherBodyId' })
    }
    if (String(otherBodyId) === String(bodyId)) {
      return fail(t('cad3d.session.the-two-solids-of-a-section-cannot-be-the-same'), 'brep-invalid-parameter', { field: 'otherBodyId' })
    }
    normalized.otherBodyId = otherBodyId
  }
  return { ok: true, op: normalized }
}

/**
 * 校验缝合的 surface id 列表：≥2 个、非空、不重复。
 *
 * 与内核 `parseGeoBrepSew` 同一口径，但客户端提前拦下"注定 400"的请求：命令层的
 * 选择错误应当在发请求前变成可改的原因，而不是让用户等一次往返。语义合法性
 * （能不能缝成壳）仍归内核，不在这里猜。
 */
export function validateSewSurfaceIds(value) {
  if (!Array.isArray(value)) {
    return fail(t('cad3d.session.sewing-requires-a-surfaceids-array'), 'brep-invalid-parameter', { field: 'surfaceIds' })
  }
  const surfaceIds = []
  for (const current of value) {
    if (typeof current !== 'string' || current.trim() === '') {
      return fail(t('cad3d.session.surfaceids-must-be-non-empty-strings-surface-n'), 'brep-invalid-parameter', {
        field: 'surfaceIds',
      })
    }
    if (surfaceIds.includes(current)) {
      return fail(
        t('cad3d.session.surfaceids-cannot-repeat-p0-appears-twice', { p0: current }),
        'brep-invalid-parameter',
        { field: 'surfaceIds' },
      )
    }
    surfaceIds.push(current)
  }
  if (surfaceIds.length < 2) {
    return fail(
      t('cad3d.session.sewing-requires-at-least-2-surfaces-currently', { p0: surfaceIds.length }),
      'brep-invalid-parameter',
      { field: 'surfaceIds' },
    )
  }
  return { ok: true, surfaceIds }
}

/** 校验修剪平面：origin/normal 各 3 个有限数，keepSide 是契约枚举。 */
export function validateTrimPlane(value) {
  if (!isRecord(value)) {
    return fail(t('cad3d.session.the-trim-plane-must-be-an-object-origin-normal'), 'brep-invalid-parameter', {
      field: 'plane',
    })
  }
  const vector = (raw, field, label) => {
    if (!Array.isArray(raw) || raw.length !== 3) {
      return fail(t('cad3d.session.p0-must-be-three-finite-numbers-x-y-z', { p0: label }), 'brep-invalid-parameter', { field })
    }
    if (!raw.every((item) => typeof item === 'number' && Number.isFinite(item))) {
      return fail(t('cad3d.session.p0-must-be-three-finite-numbers', { p0: label }), 'brep-invalid-parameter', { field })
    }
    return { ok: true, value: [raw[0], raw[1], raw[2]] }
  }
  const origin = vector(value.origin, 'plane.origin', 'origin')
  if (!origin.ok) return origin
  const normal = vector(value.normal, 'plane.normal', 'normal')
  if (!normal.ok) return normal
  if (!BREP_KEEP_SIDES.includes(value.keepSide)) {
    return fail(
      t('cad3d.session.keepside-must-be-p0-currently-p1', { p0: BREP_KEEP_SIDES.join(' / '), p1: String(value.keepSide) }),
      'brep-invalid-parameter',
      { field: 'plane.keepSide' },
    )
  }
  return {
    ok: true,
    plane: { origin: origin.value, normal: normal.value, keepSide: value.keepSide },
  }
}

/**
 * 非 2xx / `{ok:false}` → 带原文的失败（与 surface/mesh 会话同一族错误口径）。
 */
/**
 * 校验按闭合曲线修剪的边界：≥1 条、每条是 ≥3 个有限坐标的点列。
 *
 * 只拦"注定 400"的形态；边界是否共面/是否与曲面相交由内核判（422）。
 */
export function validateTrimCutters(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(t('cad3d.session.trim-by-curve-requires-at-least-1-closed'), 'brep-invalid-parameter', {
      field: 'cutters',
    })
  }
  const cutters = []
  for (let index = 0; index < value.length; index += 1) {
    const cutter = value[index]
    const points = isRecord(cutter) ? cutter.points : undefined
    if (!Array.isArray(points) || points.length < 3) {
      return fail(
        t('cad3d.session.cutters-p0-points-requires-at-least-3-points', { p0: index }),
        'brep-invalid-parameter',
        { field: `cutters[${index}].points` },
      )
    }
    const normalized = []
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const point = points[pointIndex]
      if (
        !Array.isArray(point) ||
        point.length !== 3 ||
        !point.every((item) => typeof item === 'number' && Number.isFinite(item))
      ) {
        return fail(
          t('cad3d.session.cutters-p0-points-p1-must-be-three-finite', { p0: index, p1: pointIndex }),
          'brep-invalid-parameter',
          { field: `cutters[${index}].points[${pointIndex}]` },
        )
      }
      normalized.push([point[0], point[1], point[2]])
    }
    cutters.push({ points: normalized })
  }
  return { ok: true, cutters }
}

/** 按曲线修剪的保留侧：契约枚举。 */
export function validateTrimCurveKeep(value) {
  if (!BREP_TRIM_CURVE_KEEPS.includes(value)) {
    return fail(
      t('cad3d.session.keep-must-be-p0-currently-p1', { p0: BREP_TRIM_CURVE_KEEPS.join(' / '), p1: String(value) }),
      'brep-invalid-parameter',
      { field: 'keep' },
    )
  }
  return { ok: true, keep: value }
}

/**
 * 校验重建链：非空、每步 type 合法；surface 步的 spec 若是对象就原样透传，
 * 结构合法性由内核解析器判（HTTP 400 与 worker 同一口径）。
 */
export function validateChainSteps(value) {
  if (!Array.isArray(value) || value.length === 0) {
    return fail(t('cad3d.session.the-rebuild-chain-steps-must-be-a-non-empty'), 'brep-invalid-parameter', { field: 'steps' })
  }
  for (let index = 0; index < value.length; index += 1) {
    const step = value[index]
    if (!isRecord(step)) {
      return fail(t('cad3d.session.steps-p0-must-be-an-object', { p0: index }), 'brep-invalid-parameter', {
        field: `steps[${index}]`,
      })
    }
    if (step.type === 'surface') {
      if (!isRecord(step.spec)) {
        return fail(t('cad3d.session.steps-p0-spec-must-be-a-surface-spec-object', { p0: index }), 'brep-invalid-parameter', {
          field: `steps[${index}].spec`,
        })
      }
      continue
    }
    if (step.type === 'trim') {
      const cutters = validateTrimCutters(step.cutters)
      if (!cutters.ok) return cutters
      const keep = validateTrimCurveKeep(step.keep)
      if (!keep.ok) return keep
      continue
    }
    if (step.type === 'sew') {
      if (
        typeof step.sourceCount !== 'number' ||
        !Number.isInteger(step.sourceCount) ||
        step.sourceCount < 2
      ) {
        return fail(
          t('cad3d.session.steps-p0-sourcecount-must-be-an-integer-2', { p0: index }),
          'brep-invalid-parameter',
          { field: `steps[${index}].sourceCount` },
        )
      }
      continue
    }
    if (step.type === 'offset') {
      if (typeof step.distance !== 'number' || !Number.isFinite(step.distance) || step.distance === 0) {
        return fail(
          t('cad3d.session.steps-p0-distance-must-be-a-non-zero-finite', { p0: index }),
          'brep-invalid-parameter',
          { field: `steps[${index}].distance` },
        )
      }
      continue
    }
    if (step.type === 'shell') {
      if (typeof step.thickness !== 'number' || !Number.isFinite(step.thickness) || step.thickness <= 0) {
        return fail(
          t('cad3d.session.steps-p0-thickness-must-be-a-finite-number', { p0: index }),
          'brep-invalid-parameter',
          { field: `steps[${index}].thickness` },
        )
      }
      continue
    }
    if (step.type === 'flip') continue
    return fail(
      t('cad3d.session.steps-p0-type-must-be-surface-trim-sew-offset', { p0: index }),
      'brep-invalid-parameter',
      { field: `steps[${index}].type` },
    )
  }
  const last = value[value.length - 1]
  const lastType = isRecord(last) ? last.type : undefined
  if (
    lastType !== 'trim' &&
    lastType !== 'sew' &&
    lastType !== 'offset' &&
    lastType !== 'shell' &&
    lastType !== 'flip'
  ) {
    return fail(
      t('cad3d.session.the-rebuild-chain-must-end-with-trim-sew-offset'),
      'brep-invalid-parameter',
      { field: 'steps' },
    )
  }
  return { ok: true, steps: value }
}

function failureFromResponse(status, body) {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const code =
    typeof error.code === 'string' && error.code !== ''
      ? error.code
      : status > 0
        ? `brep-http-${status}`
        : 'brep-request-failed'
  let message =
    typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : ''
  if (message === '') {
    message =
      status >= 500
        ? t('cad3d.session.the-b-rep-kernel-is-temporarily-unavailable', { p0: status })
        : status > 0
          ? t('cad3d.session.b-rep-kernel-request-failed-http-p0', { p0: status })
          : t('cad3d.session.b-rep-kernel-request-failed')
  }
  const result = { ok: false, code, message, status }
  if (typeof error.field === 'string' && error.field !== '') result.field = error.field
  return result
}

/**
 * 边线对象/数组 → `LineSegments` 可直接消费的扁平线段坐标。
 *
 * 内核给的是 `{points:[x0,y0,z0, x1,y1,z1, …]}`（一条边可能是多段折线），
 * three 的 `LineSegments` 要的是"每两个点一段"，所以折线要展开成相邻点对。
 * 认不出的边跳过，不让一条坏边拖垮整个结果（截面没有面、边就是全部内容）。
 */
export function flattenBrepEdges(edges) {
  if (!Array.isArray(edges)) return { segments: new Float32Array(0), edgeCount: 0 }
  const segments = []
  let edgeCount = 0
  for (const edge of edges) {
    const points = isRecord(edge) ? edge.points : edge
    if (!Array.isArray(points)) continue
    if (points.length < 6 || points.length % 3 !== 0) continue
    if (!points.every((value) => typeof value === 'number' && Number.isFinite(value))) continue
    edgeCount += 1
    for (let index = 0; index + 5 < points.length; index += 3) {
      segments.push(
        points[index],
        points[index + 1],
        points[index + 2],
        points[index + 3],
        points[index + 4],
        points[index + 5],
      )
    }
  }
  return { segments: Float32Array.from(segments), edgeCount }
}

/**
 * 校验并归一化 `POST /api/solid/brep/tessellate` 的响应。
 *
 * 与 body 网格校验的关键差别：允许 `positions/indices` 为空（截面只有边），
 * 但"既没有三角形也没有边"仍是坏响应。`faceOfTriangle` 用于面选择。
 *
 * @returns {{ok:true, mesh:{positions:Float32Array,normals:Float32Array|null,indices:Uint32Array|null,faceOfTriangle:Uint32Array|null,edges:Float32Array}, faceCount:number|null, triangleCount:number, edgeCount:number} | {ok:false,code:string,message:string}}
 */
export function normalizeBrepTessellation(payload) {
  if (!isRecord(payload)) {
    return fail(t('cad3d.session.the-b-rep-mesh-response-is-not-an-object'), 'brep-invalid-response')
  }
  if (payload.ok !== true) {
    return failureFromResponse(200, payload)
  }
  const mesh = payload.mesh
  if (!isRecord(mesh)) return fail(t('cad3d.session.the-b-rep-mesh-response-is-missing-mesh'), 'brep-invalid-response')
  if (!Array.isArray(mesh.positions)) {
    return fail(t('cad3d.session.mesh-positions-is-not-an-array'), 'brep-invalid-response')
  }
  if (
    mesh.positions.length % 3 !== 0 ||
    !mesh.positions.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    return fail(t('cad3d.session.mesh-positions-is-not-triplets-of-finite-numbers'), 'brep-invalid-response')
  }
  const vertexCount = mesh.positions.length / 3

  let normals = null
  if (Array.isArray(mesh.normals) && mesh.normals.length === mesh.positions.length) {
    if (mesh.normals.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      normals = Float32Array.from(mesh.normals)
    }
  }

  let indices = null
  if (mesh.indices !== undefined && mesh.indices !== null) {
    if (!Array.isArray(mesh.indices) || mesh.indices.length % 3 !== 0) {
      return fail(t('cad3d.session.mesh-indices-must-be-an-array-of-triangle'), 'brep-invalid-response')
    }
    if (
      mesh.indices.some(
        (value) => !Number.isInteger(value) || value < 0 || value >= vertexCount,
      )
    ) {
      return fail(t('cad3d.session.mesh-indices-is-outside-the-vertex-range'), 'brep-invalid-response')
    }
    indices = Uint32Array.from(mesh.indices)
  }
  const triangleCount = indices === null ? 0 : indices.length / 3

  const faceCount =
    typeof payload.faceCount === 'number' && Number.isFinite(payload.faceCount)
      ? payload.faceCount
      : null
  let faceOfTriangle = null
  if (Array.isArray(mesh.faceOfTriangle)) {
    if (
      mesh.faceOfTriangle.length !== triangleCount ||
      mesh.faceOfTriangle.some(
        (value) =>
          !Number.isInteger(value) ||
          value < 0 ||
          (faceCount !== null && value >= faceCount),
      )
    ) {
      return fail(t('cad3d.session.mesh-faceoftriangle-does-not-match-the-triangle'), 'brep-invalid-response')
    }
    faceOfTriangle = Uint32Array.from(mesh.faceOfTriangle)
  }

  const edges = flattenBrepEdges(mesh.edges)
  if (triangleCount === 0 && edges.edgeCount === 0) {
    return fail(t('cad3d.session.the-b-rep-result-has-neither-triangles-nor-edges'), 'brep-invalid-response')
  }

  const seamCount =
    typeof payload.seamCount === 'number' && Number.isFinite(payload.seamCount) && payload.seamCount >= 0
      ? payload.seamCount
      : null
  return {
    ok: true,
    seamCount,
    mesh: {
      positions: Float32Array.from(mesh.positions),
      normals,
      indices,
      faceOfTriangle,
      edges: edges.segments,
    },
    faceCount,
    triangleCount,
    edgeCount: edges.edgeCount,
    seamCount,
  }
}

/**
 * `GeoBrepResult` 的形态校验：brepId 是后续操作的入口，缺了就当坏响应。
 *
 * kind 接受实体编辑与曲面级操作两类：同一个 `brep-N` 命名空间共用 tessellate /
 * dispose，若这里只认六种实体 kind，缝合过的结果会以"无法识别"被丢掉。
 */
function normalizeBrepResult(value) {
  if (!isRecord(value)) return null
  if (typeof value.brepId !== 'string' || value.brepId === '') return null
  if (!BREP_RESULT_KINDS.includes(value.kind)) return null
  if (typeof value.area !== 'number' || !Number.isFinite(value.area)) return null
  if (!Number.isInteger(value.faceCount) || value.faceCount < 0) return null
  if (typeof value.valid !== 'boolean') return null
  if (
    !isRecord(value.bounds) ||
    !Array.isArray(value.bounds.min) ||
    !Array.isArray(value.bounds.max) ||
    value.bounds.min.length < 3 ||
    value.bounds.max.length < 3 ||
    !value.bounds.min.slice(0, 3).every((item) => typeof item === 'number' && Number.isFinite(item)) ||
    !value.bounds.max.slice(0, 3).every((item) => typeof item === 'number' && Number.isFinite(item))
  ) {
    return null
  }
  const result = {
    brepId: value.brepId,
    kind: value.kind,
    area: value.area,
    bounds: { min: value.bounds.min.slice(0, 3), max: value.bounds.max.slice(0, 3) },
    faceCount: value.faceCount,
    valid: value.valid,
  }
  if (typeof value.volume === 'number' && Number.isFinite(value.volume)) {
    result.volume = value.volume
  }
  return result
}

/** 对外可见的结果（不含大数组 mesh；视口/调试钩子按需要再 `get`）。 */
function publicRecord(record) {
  return {
    brepId: record.brepId,
    kind: record.kind,
    volume: Number.isFinite(record.volume) ? record.volume : null,
    area: record.area,
    faceCount: record.faceCount,
    valid: record.valid,
    bounds: record.bounds,
    sourceBodyId: record.sourceBodyId,
    sourceBodyIds: [...record.sourceBodyIds],
    // 曲面级结果（sew/trim）没有源 body：记录 surface-N 供面板/验收区分来源。
    sourceSurfaceIds: [...record.sourceSurfaceIds],
    loading: record.loading === true,
    selected: record.selected === true,
    hasMesh: record.mesh !== null,
    triangleCount: record.triangleCount,
    edgeCount: record.edgeCount,
    meshError: record.meshError,
  }
}

/**
 * 创建 B-rep 编辑会话。
 *
 * @param {object} [options]
 * @param {(path:string, init?:object)=>Promise<Response>} [options.fetchImpl]
 * @param {(state:object)=>void} [options.onChange] 每次状态变化回调（测试用）
 */
export function createGeoBrepSession(options = {}) {
  const fetchImpl =
    typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (path, init) => globalThis.fetch(path, init)
  const listeners = new Set()
  /** brepId → 记录；mesh 是大数组，对外 state 只给 publicRecord。 */
  const records = new Map()
  /** 结果顺序（先做的在前；面板显示"最近"用最后一项）。 */
  let order = []
  /** 串行化所有内核操作：连点命令/apply 后立刻 tessellate 都按到达顺序执行。 */
  let chain = Promise.resolve()
  let released = false

  const ui = {
    displayMode: 'both',
    selectedBrepId: null,
    lastError: null,
    /**
     * 原生 B-rep 能力状态（P269）：`null` = 还没查过。
     *
     * 形状：`{available, reason?, brepFillet?, meshToBrep?, occtVersion?}`。
     * 命令禁用原因直接读它；没查过时显示"正在读取…"，不假装可用。
     */
    nativeStatus: null,
    nativeLoading: false,
    nativeError: null,
  }

  function emit() {
    const value = state()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        // 一个订阅者（视口/面板）出错不能拖垮会话。
        console.warn('[bio-plugin-cad3d] B-rep 会话订阅者失败', error)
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

  function state() {
    return {
      results: order
        .map((brepId) => records.get(brepId))
        .filter((record) => record !== undefined)
        .map(publicRecord),
      displayMode: ui.displayMode,
      selectedBrepId: ui.selectedBrepId,
      lastError: ui.lastError,
      nativeStatus: ui.nativeStatus,
      nativeLoading: ui.nativeLoading,
      nativeError: ui.nativeError,
    }
  }

  function get(brepId) {
    return records.get(String(brepId))
  }

  function lastResult() {
    const id = order.at(-1)
    const record = id === undefined ? undefined : records.get(id)
    return record === undefined ? null : publicRecord(record)
  }

  function setLastError(message) {
    ui.lastError = typeof message === 'string' && message !== '' ? message : null
  }

  function requestJson(path, payload) {
    return (async () => {
      let response
      try {
        response = await fetchImpl(path, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      } catch (error) {
        return fail(t('cad3d.session.b-rep-kernel-request-failed-p0', { p0: messageOf(error) }), 'brep-network-error')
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
    })()
  }

  function queue(task) {
    const runTask = chain.then(task, task)
    chain = runTask.then(
      () => undefined,
      () => undefined,
    )
    return runTask
  }

  /** 本地拒绝：与 apply 的口径一致，错误原文进 `lastError` 并广播（面板可显示）。 */
  function rejectLocal(failure) {
    setLastError(failure.message)
    emit()
    return failure
  }

  /** 无法识别的内核结果（缺字段/未知 kind）统一文案，避免四处漂移。 */
  function invalidResult() {
    const message =
      t('cad3d.session.the-b-rep-kernel-result-is-unrecognized-missing')
    setLastError(message)
    emit()
    return fail(message, 'brep-invalid-response')
  }

  /**
   * 把一次内核结果登记进会话（apply 与 adopt / sew / trim 共用的唯一入口）。
   *
   * 成功后的 UI 口径只有这里一份：选中新结果、切到「结果」显示、播发变更。
   * `sources` 只用于面板/视口区分来源（实体编辑记 body id，曲面操作记 surface id）。
   */
  function registerResult(result, sources = {}) {
    const previous = records.get(result.brepId)
    const record = {
      brepId: result.brepId,
      kind: result.kind,
      volume: Number.isFinite(result.volume) ? result.volume : null,
      area: result.area,
      bounds: result.bounds,
      faceCount: result.faceCount,
      valid: result.valid,
      sourceBodyId:
        typeof sources.sourceBodyId === 'string' ? sources.sourceBodyId : null,
      sourceBodyIds: Array.isArray(sources.sourceBodyIds) ? sources.sourceBodyIds.map(String) : [],
      sourceSurfaceIds: Array.isArray(sources.sourceSurfaceIds)
        ? sources.sourceSurfaceIds.map(String)
        : [],
      mesh: previous?.mesh ?? null,
      triangleCount: previous?.triangleCount ?? null,
      edgeCount: previous?.edgeCount ?? null,
      meshError: previous?.meshError ?? null,
      loading: false,
      selected: ui.selectedBrepId === result.brepId,
    }
    if (previous === undefined) order = [...order, result.brepId]
    records.set(result.brepId, record)
    setLastError(null)
    // 刚做完的操作结果就是用户想看的：选中它，并默认切到「结果」，
    // 源保留为半透明参考。历史结果仍在列表里，但视口只画当前选中的一个
    // ——多个结果几何叠在同一位置会互相遮挡，看不出是哪次编辑的结果。
    ui.selectedBrepId = result.brepId
    ui.displayMode = 'result'
    emit()
    return record
  }

  function apply(op) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      const validated = validateBrepOp(op)
      if (!validated.ok) {
        setLastError(validated.message)
        emit()
        return validated
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.apply, validated.op)
      if (!response.ok) {
        setLastError(response.message)
        emit()
        return response
      }
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()

      const record = registerResult(result, {
        sourceBodyId: validated.op.bodyId,
        sourceBodyIds:
          validated.op.kind === 'section'
            ? [validated.op.bodyId, validated.op.otherBodyId]
            : [validated.op.bodyId],
      })
      return { ok: true, brepId: result.brepId, result, record: publicRecord(record) }
    })
  }

  /**
   * 采纳一个**已经由别处产生**的 B-rep 结果（M3 收尾）。
   *
   * 用途：缝合/修剪的内核调用与登记解耦——调用方拿到 `GeoBrepResult` 后只需
   * `adopt(result)`，网格化/显示/清空全部复用本会话；脚本或未来的 AI 工具也能
   * 用同一条路径登记结果，不必再实现一套结果列表。
   *
   * @param {object} result `GeoBrepResult`（kind 属于实体编辑或 sew/trim）
   * @param {{sourceBodyId?:string|null, sourceBodyIds?:string[], sourceSurfaceIds?:string[]}} [sources]
   */
  function adopt(result, sources = {}) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      const normalized = normalizeBrepResult(result)
      if (normalized === null) return invalidResult()
      const record = registerResult(normalized, sources)
      return {
        ok: true,
        brepId: normalized.brepId,
        result: normalized,
        record: publicRecord(record),
      }
    })
  }

  /**
   * 缝合多个内核曲面：`POST /sew` → 登记结果（不自动 tessellate，调用方按需取）。
   *
   * @param {readonly string[]} surfaceIds 内核 `surface-N`（不是文档对象 id）
   * @param {number} [tolerance] 缝合容差（米）；缺省由内核用 OCCT 的 1e-6
   */
  function sew(surfaceIds, tolerance) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      const ids = validateSewSurfaceIds(surfaceIds)
      if (!ids.ok) return rejectLocal(ids)
      const payload = { surfaceIds: ids.surfaceIds }
      if (tolerance !== undefined) {
        if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
          return rejectLocal(
            fail(t('cad3d.session.sew-tolerance-must-be-a-finite-number-greater'), 'brep-invalid-parameter', {
              field: 'tolerance',
            }),
          )
        }
        payload.tolerance = tolerance
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.sew, payload)
      if (!response.ok) return rejectLocal(response)
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()
      // 路由与 kind 必须自洽：/sew 返回别的 kind 说明路由/内核错位，不能当成功显示。
      if (result.kind !== 'sew') {
        return rejectLocal(
          fail(
            t('cad3d.session.the-sew-endpoint-returned-a-p0-result-expected', { p0: result.kind }),
            'brep-invalid-response',
          ),
        )
      }
      const record = registerResult(result, { sourceSurfaceIds: ids.surfaceIds })
      return { ok: true, brepId: result.brepId, result, record: publicRecord(record) }
    })
  }

  /**
   * 按平面修剪一个内核曲面：`POST /trim` → 登记结果（不自动 tessellate）。
   *
   * @param {string} surfaceId 内核 `surface-N`
   * @param {{origin:number[], normal:number[], keepSide:'positive'|'negative'}} plane
   */
  function trim(surfaceId, plane) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (typeof surfaceId !== 'string' || surfaceId === '') {
        return rejectLocal(
          fail(t('cad3d.session.trimming-requires-a-non-empty-surfaceid-surface'), 'brep-invalid-parameter', {
            field: 'surfaceId',
          }),
        )
      }
      const normalizedPlane = validateTrimPlane(plane)
      if (!normalizedPlane.ok) return rejectLocal(normalizedPlane)
      const response = await requestJson(GEO_BREP_ENDPOINTS.trim, {
        surfaceId,
        plane: normalizedPlane.plane,
      })
      if (!response.ok) return rejectLocal(response)
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()
      if (result.kind !== 'trim') {
        return rejectLocal(
          fail(
            t('cad3d.session.the-trim-endpoint-returned-a-p0-result-expected', { p0: result.kind }),
            'brep-invalid-response',
          ),
        )
      }
      const record = registerResult(result, { sourceSurfaceIds: [surfaceId] })
      return { ok: true, brepId: result.brepId, result, record: publicRecord(record) }
    })
  }

  /**
   * 按闭合边界修剪一个内核曲面：`POST /trim-curves` → 登记结果。
   *
   * @param {string} surfaceId 内核 `surface-N`
   * @param {Array<{points:number[][]}>} cutters 闭合边界（每条 ≥3 点）
   * @param {'inside'|'outside'} keep
   */
  function trimByCurves(surfaceId, cutters, keep) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (typeof surfaceId !== 'string' || surfaceId === '') {
        return rejectLocal(
          fail(t('cad3d.session.trim-by-curve-requires-a-non-empty-surfaceid'), 'brep-invalid-parameter', {
            field: 'surfaceId',
          }),
        )
      }
      const normalizedCutters = validateTrimCutters(cutters)
      if (!normalizedCutters.ok) return rejectLocal(normalizedCutters)
      const normalizedKeep = validateTrimCurveKeep(keep)
      if (!normalizedKeep.ok) return rejectLocal(normalizedKeep)
      const response = await requestJson(GEO_BREP_ENDPOINTS.trimCurves, {
        surfaceId,
        cutters: normalizedCutters.cutters,
        keep: normalizedKeep.keep,
      })
      if (!response.ok) return rejectLocal(response)
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()
      // 按曲线修剪复用小内核 kind 'trim'（与按平面修剪同一结果族）。
      if (result.kind !== 'trim') {
        return rejectLocal(
          fail(
            t('cad3d.session.the-trim-by-curve-endpoint-returned-a-p0-result', { p0: result.kind }),
            'brep-invalid-response',
          ),
        )
      }
      const record = registerResult(result, { sourceSurfaceIds: [surfaceId] })
      return { ok: true, brepId: result.brepId, result, record: publicRecord(record) }
    })
  }

  /**
   * 重放曲面重建链：`POST /chain` → 一个最终 brep 结果（display/area 来源）。
   *
   * @param {Array<object>} steps 内核 `GeoBrepChainStep`（surface/trim/sew）
   */
  function buildChain(steps) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      const normalized = validateChainSteps(steps)
      if (!normalized.ok) return rejectLocal(normalized)
      const response = await requestJson(GEO_BREP_ENDPOINTS.chain, {
        steps: normalized.steps,
      })
      if (!response.ok) return rejectLocal(response)
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()
      const record = registerResult(result)
      return { ok: true, brepId: result.brepId, result, record: publicRecord(record) }
    })
  }

  /**
   * 预览一条重建链：`POST /chain` 成功即释放结果并返回 `{ok,result}`。
   *
   * 用于"写文档之前先确认内核做得出来"（S3 的按曲线修剪/连接）：预览**不登记**
   * 到结果列表、不改显示状态，失败时调用方零写入。释放失败只记 lastError，
   * 不影响预览结论（内核资源最多泄漏到 worker 重启）。
   */
  function previewChain(steps) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      const normalized = validateChainSteps(steps)
      if (!normalized.ok) return rejectLocal(normalized)
      const response = await requestJson(GEO_BREP_ENDPOINTS.chain, {
        steps: normalized.steps,
      })
      if (!response.ok) return rejectLocal(response)
      const result = normalizeBrepResult(response.payload.result)
      if (result === null) return invalidResult()
      const disposed = await requestJson(GEO_BREP_ENDPOINTS.dispose, { brepId: result.brepId })
      if (!disposed.ok) setLastError(disposed.message)
      return { ok: true, result }
    })
  }

  /**
   * 重建用的一体化捕获（P266）：`restore → snapshot → dispose` 三步。
   *
   * 为什么收成一个方法：三步都走同一个串行队列，调用方（「重建多重曲面…」）
   * 只关心"这份 B-Rep 字节现在被捕获成什么"，不该自己管理临时 `brep-N` 的
   * 生命周期——漏一次 dispose 就会永久占住内核内存。临时结果**不登记**到
   * 结果列表（不显示、不参与 tessellate 缓存）。
   *
   * 失败时同样释放临时结果；返回与 `/snapshot` 同形的 HTTP 快照。
   */
  function recaptureSnapshot(brep) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.rebuilding-requires-the-polysurface-s-brep'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      const restored = await requestJson(GEO_BREP_ENDPOINTS.restore, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
      })
      if (!restored.ok) return rejectLocal(restored)
      const brepId = restored.payload?.result?.brepId
      if (typeof brepId !== 'string' || brepId === '') {
        return fail(t('cad3d.session.the-restore-response-is-missing-brepid-the'), 'brep-invalid-response')
      }
      try {
        const response = await requestJson(GEO_BREP_ENDPOINTS.snapshot, { brepId })
        if (!response.ok) return rejectLocal(response)
        return normalizeSnapshotResponse(response.payload)
      } finally {
        const disposed = await requestJson(GEO_BREP_ENDPOINTS.dispose, { brepId })
        if (!disposed.ok) setLastError(disposed.message)
      }
    })
  }

  /**
   * 捕获多重曲面快照（P259）：`{brepId}` 或 `{surfaceId}` → BRep/拓扑/网格。
   *
   * 不登记结果、不改显示状态；成功时返回服务端 payload（含 base64），命令层
   * 直接把它转成 `polysurface` 创建请求。失败原文透出，不伪造快照。
   */
  function snapshot(body) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isRecord(body)) {
        return fail(t('cad3d.session.a-snapshot-requires-brepid-or-surfaceid'), 'brep-invalid-parameter', {
          field: 'body',
        })
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.snapshot, body)
      if (!response.ok) return rejectLocal(response)
      const payload = response.payload
      if (!isBrepSnapshot(payload.brep) || !isRecord(payload.topology)) {
        return fail(
          t('cad3d.session.the-snapshot-response-is-missing-brep-codec-2'),
          'brep-invalid-response',
        )
      }
      return { ok: true, ...payload }
    })
  }

  /**
   * 原生 B-rep 能力状态（P269）：一次 GET，失败也是值（命令应被禁用）。
   *
   * 与 `/api/solid/status` 分开：文档后端可以是 wasm，而边圆角只存在于原生
   * sidecar。这里把"有没有 native binary / 该构建是否声明 filletBrepEdges"
   * 归一化成 `{available, brepFillet, reason}`；没查过时 `nativeStatus:null`。
   */
  function refreshNativeStatus() {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      ui.nativeLoading = true
      ui.nativeError = null
      emit()
      let response
      try {
        response = await fetchImpl(GEO_BREP_NATIVE_ENDPOINTS.status, {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        })
      } catch (error) {
        ui.nativeLoading = false
        ui.nativeStatus = {
          available: false,
          brepFillet: false,
          brepUntrim: false,
          brepBlend: false,
          surfaceBlend: false,
          reason: t('cad3d.session.native-b-rep-status-request-failed-p0', { p0: messageOf(error) }),
        }
        ui.nativeError = ui.nativeStatus.reason
        emit()
        return fail(ui.nativeStatus.reason, 'brep-network-error')
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      ui.nativeLoading = false
      if (!response.ok || !isRecord(body) || body.ok !== true) {
        const reason =
          isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string'
            ? body.error.message
            : t('cad3d.session.native-b-rep-status-request-failed-http-p0', { p0: String(response.status) })
        ui.nativeStatus = {
          available: false,
          brepFillet: false,
          brepUntrim: false,
          brepBlend: false,
          surfaceBlend: false,
          reason,
        }
        ui.nativeError = reason
        emit()
        return fail(reason, 'brep-native-unavailable')
      }
      const status = {
        available: body.available === true,
        brepFillet: body.brepFillet === true,
        // P307：面级反修剪能力（brepUntrim）由 native 握手声明推导。
        brepUntrim: body.brepUntrim === true,
        brepBlend: body.brepBlend === true,
        surfaceBlend: body.surfaceBlend === true,
        meshToBrep: body.meshToBrep === true,
        ...(typeof body.reason === 'string' && body.reason !== ''
          ? { reason: body.reason }
          : {}),
        ...(typeof body.occtVersion === 'string' ? { occtVersion: body.occtVersion } : {}),
        ...(typeof body.binPath === 'string' ? { binPath: body.binPath } : {}),
      }
      ui.nativeStatus = status
      ui.nativeError = null
      emit()
      return { ok: true, status }
    })
  }

  /**
   * 原生选定边倒圆角（P269）：BRep 字节 + 边号 + 半径 → 新快照。
   *
   * 服务端不写文档：返回的 `snapshot` 与 `/api/solid/brep/snapshot` 同形，
   * 命令层拿到后自己走 `geoSession.recapturePolySurface`（一条 undo）。失败
   * （半径过大/开放边/无 binary）原文透出，**零写入**，原对象保留。
   *
   * @param {{codec: string, dataBase64: string}} brep 多重曲面的 BRep 快照（文档对象字段）
   * @param {{edgeIndices?: number[], edgeSelectors?: {points:number[][], tolerance?:number}[],
   *   radius: number, deflection?: number}} request
   */
  function filletEdges(brep, request) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.edge-fillet-requires-the-polysurface-s-brep'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      if (!isRecord(request)) {
        return fail(t('cad3d.session.edge-fillet-requires-edgeindices-edgeselectors'), 'brep-invalid-parameter', {
          field: 'request',
        })
      }
      const hasEdges = Array.isArray(request.edgeIndices) && request.edgeIndices.length > 0
      const hasSelectors =
        Array.isArray(request.edgeSelectors) && request.edgeSelectors.length > 0
      if (hasEdges === hasSelectors) {
        return fail(
          t('cad3d.session.edge-fillet-requires-edgeindices-or'),
          'brep-invalid-parameter',
          { field: hasEdges ? 'edgeSelectors' : 'edgeIndices' },
        )
      }
      if (
        typeof request.radius !== 'number' ||
        !Number.isFinite(request.radius) ||
        request.radius <= 0
      ) {
        return fail(t('cad3d.session.fillet-radius-must-be-a-positive-finite-number'), 'brep-invalid-parameter', {
          field: 'radius',
        })
      }
      const response = await requestJson(GEO_BREP_NATIVE_ENDPOINTS.filletEdges, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        ...(hasEdges ? { edgeIndices: [...request.edgeIndices] } : {}),
        ...(hasSelectors ? { edgeSelectors: request.edgeSelectors } : {}),
        radius: request.radius,
        ...(request.deflection === undefined ? {} : { deflection: request.deflection }),
      })
      if (!response.ok) return rejectLocal(response)
      const snapshot = response.payload?.snapshot
      const normalized = normalizeSnapshotResponse(snapshot)
      if (normalized.ok !== true) return rejectLocal(normalized)
      return normalized
    })
  }

  /**
   * 原生边混接（P305 BlendEdge）：BRep 字节 + 边选择 + 连续/半径规律 → 新快照。
   *
   * 与 `filletEdges` 同一契约：服务端不写文档，返回的 `snapshot` 与
   * `/api/solid/brep/snapshot` 同形，命令层拿到后自己 recapture（一条 undo）。
   *
   * @param {{codec: string, dataBase64: string}} brep
   * @param {{edgeIndices?: number[], edgeSelectors?: {points:number[][], tolerance?:number}[],
   *   continuity: 'G1'|'G2', radius?: number,
   *   radiusLaw?: {type:'two-radii',startRadius:number,endRadius:number}
   *     | {type:'variable',points:{t:number,radius:number}[]},
   *   angularTolerance?: number, deflection?: number}} request
   */
  function blendEdges(brep, request) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.edge-blend-requires-the-polysurface-s-brep'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      if (!isRecord(request)) {
        return fail(t('cad3d.session.edge-blend-requires-edgeselectors-continuity'), 'brep-invalid-parameter', {
          field: 'request',
        })
      }
      const hasEdges = Array.isArray(request.edgeIndices) && request.edgeIndices.length > 0
      const hasSelectors =
        Array.isArray(request.edgeSelectors) && request.edgeSelectors.length > 0
      if (hasEdges === hasSelectors) {
        return fail(
          t('cad3d.session.edge-blend-requires-edgeindices-or'),
          'brep-invalid-parameter',
          { field: hasEdges ? 'edgeSelectors' : 'edgeIndices' },
        )
      }
      if (request.continuity !== 'G1' && request.continuity !== 'G2') {
        return fail(t('cad3d.session.edge-blend-continuity-supports-only-g1-g2'), 'brep-invalid-parameter', {
          field: 'continuity',
        })
      }
      const hasRadius = typeof request.radius === 'number'
      const hasLaw = isRecord(request.radiusLaw)
      if (hasRadius === hasLaw) {
        return fail(t('cad3d.session.edge-blend-must-provide-exactly-one-of-radius'), 'brep-invalid-parameter', {
          field: 'radius',
        })
      }
      if (hasRadius && !(request.radius > 0)) {
        return fail(t('cad3d.session.edge-blend-radius-must-be-positive-meters'), 'brep-invalid-parameter', { field: 'radius' })
      }
      const response = await requestJson(GEO_BREP_NATIVE_ENDPOINTS.blendEdges, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        ...(hasEdges ? { edgeIndices: [...request.edgeIndices] } : {}),
        ...(hasSelectors ? { edgeSelectors: request.edgeSelectors } : {}),
        continuity: request.continuity,
        ...(hasRadius ? { radius: request.radius } : {}),
        ...(hasLaw ? { radiusLaw: request.radiusLaw } : {}),
        ...(request.angularTolerance === undefined
          ? {}
          : { angularTolerance: request.angularTolerance }),
        ...(request.deflection === undefined ? {} : { deflection: request.deflection }),
      })
      if (!response.ok) return rejectLocal(response)
      const snapshot = response.payload?.snapshot
      const normalized = normalizeSnapshotResponse(snapshot)
      if (normalized.ok !== true) return rejectLocal(normalized)
      return normalized
    })
  }

  /**
   * 原生面混接（P305 Surface Blend）：两条开放边界边 + G0/G1 → 新快照。
   *
   * `output` 缺省 shell（与输入形状缝合）；`face` 只返回混接面。失败（G1 未达
   * 相切阈值/G2/不在同一自由边界环）原文透出，命令层零写入。
   *
   * @param {{codec: string, dataBase64: string}} brep
   * @param {{edgeIndices?: number[], edgeSelectors?: {points:number[][], tolerance?:number}[],
   *   continuity: 'G0'|'G1', output?: 'face'|'shell', tolerance?: number,
   *   deflection?: number}} request
   */
  function blendSurfaces(brep, request) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.face-blend-requires-the-polysurface-s-brep'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      if (!isRecord(request)) {
        return fail(t('cad3d.session.face-blend-requires-edgeselectors-continuity'), 'brep-invalid-parameter', {
          field: 'request',
        })
      }
      const hasEdges = Array.isArray(request.edgeIndices) && request.edgeIndices.length === 2
      const hasSelectors =
        Array.isArray(request.edgeSelectors) && request.edgeSelectors.length === 2
      if (hasEdges === hasSelectors) {
        return fail(
          t('cad3d.session.face-blend-requires-exactly-2-edges-either'),
          'brep-invalid-parameter',
          { field: hasEdges ? 'edgeSelectors' : 'edgeIndices' },
        )
      }
      if (request.continuity !== 'G0' && request.continuity !== 'G1') {
        return fail(t('cad3d.session.face-blend-continuity-supports-only-g0-g1-g2'), 'brep-invalid-parameter', {
          field: 'continuity',
        })
      }
      const output = request.output ?? 'shell'
      if (output !== 'face' && output !== 'shell') {
        return fail(t('cad3d.session.face-blend-output-supports-only-face-shell'), 'brep-invalid-parameter', {
          field: 'output',
        })
      }
      const response = await requestJson(GEO_BREP_NATIVE_ENDPOINTS.blendSurfaces, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        ...(hasEdges ? { edgeIndices: [...request.edgeIndices] } : {}),
        ...(hasSelectors ? { edgeSelectors: request.edgeSelectors } : {}),
        continuity: request.continuity,
        output,
        ...(request.tolerance === undefined ? {} : { tolerance: request.tolerance }),
        ...(request.deflection === undefined ? {} : { deflection: request.deflection }),
      })
      if (!response.ok) return rejectLocal(response)
      const snapshot = response.payload?.snapshot
      const normalized = normalizeSnapshotResponse(snapshot)
      if (normalized.ok !== true) return rejectLocal(normalized)
      return normalized
    })
  }

  /**
   * 面级反修剪（P307）：BRep 字节 + 0 基面号 → 新快照。
   *
   * 原生 sidecar 取该面底层 B 样条曲面按自然参数域重建，替换单面并尽量缝合。
   * 服务端不写文档：返回的 `snapshot` 与 `/api/solid/brep/snapshot` 同形，
   * 命令层拿到后走 `geoSession.recapturePolySurface`（一条 undo）。非 B 样条
   * 面/已未修剪/面号越界/结果无效时原文透出，**零写入**，原对象保留。
   *
   * @param {{codec: string, dataBase64: string}} brep 多重曲面的 BRep 快照（文档对象字段）
   * @param {number} faceId 0 基面号（`topology.faces` 口径）
   * @param {{tolerance?: number, deflection?: number}} [request]
   */
  function untrimFace(brep, faceId, request = {}) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(
          t('cad3d.session.face-level-untrim-requires-the-polysurface-s'),
          'brep-invalid-parameter',
          { field: 'brep' },
        )
      }
      if (!Number.isInteger(faceId) || faceId < 0) {
        return fail(t('cad3d.session.face-level-untrim-requires-a-non-negative'), 'brep-invalid-parameter', {
          field: 'faceId',
        })
      }
      if (request !== undefined && request !== null && !isRecord(request)) {
        return fail(t('cad3d.session.face-level-untrim-options-must-be-an-object'), 'brep-invalid-parameter', {
          field: 'request',
        })
      }
      const options = isRecord(request) ? request : {}
      const response = await requestJson(GEO_BREP_NATIVE_ENDPOINTS.untrimFace, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        faceId,
        ...(options.tolerance === undefined ? {} : { tolerance: options.tolerance }),
        ...(options.deflection === undefined ? {} : { deflection: options.deflection }),
      })
      if (!response.ok) return rejectLocal(response)
      const snapshot = response.payload?.snapshot
      const normalized = normalizeSnapshotResponse(snapshot)
      if (normalized.ok !== true) return rejectLocal(normalized)
      return normalized
    })
  }

  /**
   * 从多重曲面的 BRep 字节提取**一张面**的快照（P261 ExtractSrf / Explode）。
   *
   * 服务端负责 restore → 捕获指定面 → dispose 临时结果；一次 POST，不在
   * 客户端维护临时 `brep-N`。`brep`（`{codec, dataBase64}`）来自文档对象，**不经过**结果列表，
   * 因此不受内核会话重启影响。
   */
  function extractFace(brep, faceIndex) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.extracting-a-face-requires-the-polysurface-s'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      if (!Number.isInteger(faceIndex) || faceIndex < 0) {
        return fail(t('cad3d.session.extracting-a-face-requires-a-non-negative'), 'brep-invalid-parameter', {
          field: 'faceIndex',
        })
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.extractFace, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        faceId: faceIndex,
      })
      if (!response.ok) return rejectLocal(response)
      const payload = response.payload
      if (!isBrepSnapshot(payload.brep) || !isRecord(payload.topology)) {
        return fail(
          t('cad3d.session.the-face-extraction-response-is-missing-brep'),
          'brep-invalid-response',
        )
      }
      return { ok: true, ...payload }
    })
  }

  /**
   * 提取**一组面**（P266）：`POST /api/solid/brep/extract-faces`。
   *
   * 面号集合在本地先做形态校验（非空、非负整数、不重复、升序），让"空组/
   * 重复面号"零请求就被拒；越界面号交给内核（它知道 B-Rep 实际有几张面）。
   */
  function extractFaces(brep, faceIndices) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.extracting-a-face-group-requires-the'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      const normalized = normalizeFaceIndexList(faceIndices)
      if (!normalized.ok) return normalized
      const response = await requestJson(GEO_BREP_ENDPOINTS.extractFaces, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        faceIds: normalized.faceIds,
      })
      if (!response.ok) return rejectLocal(response)
      return normalizeSnapshotResponse(response.payload)
    })
  }

  /**
   * 面级分割（P266）：`POST /api/solid/brep/split`。
   *
   * 一次请求拿回所有分组的快照（服务端只 restore 一次）；`parts[i].faceIds`
   * 原样回显请求的面号，客户端据此写 `editHistory`。分组在本地先判形态。
   */
  function splitFaces(brep, faceGroups) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (!isBrepSnapshot(brep)) {
        return fail(t('cad3d.session.splitting-a-polysurface-requires-its-brep-codec'), 'brep-invalid-parameter', {
          field: 'brep',
        })
      }
      if (!Array.isArray(faceGroups) || faceGroups.length === 0) {
        return fail(t('cad3d.session.splitting-requires-at-least-1-face-group'), 'brep-invalid-parameter', { field: 'faceGroups' })
      }
      const groups = []
      for (let index = 0; index < faceGroups.length; index += 1) {
        const normalized = normalizeFaceIndexList(faceGroups[index])
        if (!normalized.ok) return normalized
        groups.push(normalized.faceIds)
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.split, {
        codec: brep.codec,
        dataBase64: brep.dataBase64,
        faceGroups: groups,
      })
      if (!response.ok) return rejectLocal(response)
      const partsValue = response.payload.parts
      if (!Array.isArray(partsValue)) {
        return fail(t('cad3d.session.the-split-response-is-missing-the-parts-array'), 'brep-invalid-response')
      }
      const parts = []
      for (const part of partsValue) {
        if (!isRecord(part) || !Array.isArray(part.faceIds)) {
          return fail(t('cad3d.session.a-part-in-the-split-response-is-missing-faceids'), 'brep-invalid-response')
        }
        const normalized = normalizeSnapshotResponse(part.snapshot)
        if (normalized.ok !== true) return normalized
        parts.push({ faceIds: part.faceIds.map((value) => Number(value)), ...normalized.snapshot })
      }
      return { ok: true, parts }
    })
  }

  /**
   * 取结果网格（`faceOfTriangle` / `edges` 用于面选择与显示）。
   *
   * 成功一次就缓存：同一结果的视口重绘/面板查询不再发请求。失败的网格
   * 不缓存，`force:true` 可重试；失败原文写进 `meshError`，结果本身保留。
   */
  function tessellate(brepId, request = {}) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (typeof brepId !== 'string' || brepId === '') {
        return fail(t('cad3d.session.tessellation-requires-a-non-empty-brepid'), 'brep-invalid-parameter', { field: 'brepId' })
      }
      const record = records.get(brepId)
      if (record !== undefined && record.mesh !== null && request.force !== true) {
        return {
          ok: true,
          mesh: record.mesh,
          faceCount: record.faceCount,
          triangleCount: record.triangleCount,
          edgeCount: record.edgeCount,
          cached: true,
        }
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.tessellate, { brepId })
      if (!response.ok) {
        if (record !== undefined) {
          record.loading = false
          record.meshError = response.message
          emit()
        }
        setLastError(response.message)
        return response
      }
      const normalized = normalizeBrepTessellation(response.payload)
      if (!normalized.ok) {
        if (record !== undefined) {
          record.loading = false
          record.meshError = normalized.message
          emit()
        }
        setLastError(normalized.message)
        return normalized
      }
      if (record !== undefined) {
        record.mesh = normalized.mesh
        record.triangleCount = normalized.triangleCount
        record.edgeCount = normalized.edgeCount
        record.meshError = null
        record.loading = false
        emit()
      }
      return {
        ok: true,
        mesh: normalized.mesh,
        faceCount: normalized.faceCount ?? record?.faceCount ?? null,
        triangleCount: normalized.triangleCount,
        edgeCount: normalized.edgeCount,
      }
    })
  }

  function dispose(brepId) {
    return queue(async () => {
      if (released) return fail(t('cad3d.session.the-b-rep-session-has-been-released'), 'brep-released')
      if (typeof brepId !== 'string' || brepId === '') {
        return fail(t('cad3d.session.releasing-requires-a-non-empty-brepid'), 'brep-invalid-parameter', { field: 'brepId' })
      }
      const response = await requestJson(GEO_BREP_ENDPOINTS.dispose, { brepId })
      if (!response.ok) {
        setLastError(response.message)
        return response
      }
      records.delete(brepId)
      order = order.filter((id) => id !== brepId)
      if (ui.selectedBrepId === brepId) ui.selectedBrepId = null
      emit()
      return { ok: true, brepId, disposed: response.payload.disposed !== false }
    })
  }

  /**
   * 清空全部结果（命令 `cad3d.brep.clear` / 卸载）。
   *
   * 与 `session.deleteAll` 同一取舍：即使某个 dispose 失败，本地结果列表也
   * 照样清空（否则用户无法继续），返回**第一条服务端原文**；内核里残留的
   * brep 会在下次操作/内核重启时消失，不在这里掩饰。
   */
  function clearAll() {
    // 先同步快照：plugin 卸载时是 `disposeAll()` 后立刻 `release()`，队列任务
    // 要到下一次微任务才跑；若那时再读 `order`，release 已经把它清空，内核里
    // 的结果就永远没人 dispose 了。
    const pending = [...order]
    return queue(async () => {
      const problems = []
      for (const brepId of pending) {
        const response = await requestJson(GEO_BREP_ENDPOINTS.dispose, { brepId })
        if (!response.ok) problems.push(response.message)
        records.delete(brepId)
      }
      const removed = new Set(pending)
      order = order.filter((brepId) => !removed.has(brepId))
      if (ui.selectedBrepId !== null && removed.has(ui.selectedBrepId)) {
        ui.selectedBrepId = null
      }
      setLastError(problems.length > 0 ? problems[0] : null)
      emit()
      if (problems.length > 0) {
        return fail(problems[0], 'brep-dispose-failed', { cleared: pending.length })
      }
      return { ok: true, cleared: pending.length }
    })
  }

  function select(brepId) {
    if (brepId === null || brepId === undefined) {
      ui.selectedBrepId = null
      emit()
      return { ok: true, selectedBrepId: null }
    }
    const key = String(brepId)
    if (!records.has(key)) {
      return fail(t('cad3d.session.b-rep-result-p0-not-found', { p0: key }), 'brep-not-found')
    }
    ui.selectedBrepId = key
    emit()
    return { ok: true, selectedBrepId: key }
  }

  function setDisplayMode(mode) {
    if (!BREP_DISPLAY_MODES.includes(mode)) {
      return fail(
        t('cad3d.session.unknown-display-mode-p0-only-p1-are-supported', { p0: String(mode), p1: BREP_DISPLAY_MODES.join(' / ') }),
        'brep-invalid-parameter',
      )
    }
    ui.displayMode = mode
    emit()
    return { ok: true, displayMode: mode }
  }

  function cycleDisplayMode() {
    const index = BREP_DISPLAY_MODES.indexOf(ui.displayMode)
    const next = BREP_DISPLAY_MODES[(index + 1) % BREP_DISPLAY_MODES.length]
    ui.displayMode = next
    emit()
    return next
  }

  function release() {
    released = true
    listeners.clear()
    records.clear()
    order = []
  }

  return {
    subscribe,
    state,
    get,
    lastResult,
    apply,
    adopt,
    sew,
    trim,
    trimByCurves,
    buildChain,
    previewChain,
    snapshot,
    extractFace,
    extractFaces,
    splitFaces,
    recaptureSnapshot,
    refreshNativeStatus,
    filletEdges,
    untrimFace,
    blendEdges,
    blendSurfaces,
    tessellate,
    dispose,
    clearAll,
    disposeAll: clearAll,
    select,
    setDisplayMode,
    cycleDisplayMode,
    release,
    endpoints: GEO_BREP_ENDPOINTS,
  }
}
