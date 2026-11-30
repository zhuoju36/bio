/**
 * 曲面只读分析（S5/P258）**客户端纯逻辑层**：目标选择、请求体、结果口径、面板行。
 *
 * 与网格分析（M5/P253）的分工：
 *  - 网格对象自带几何，分析走 `/api/mesh/analyze`（按 meshId 读内核网格）；
 *  - 曲面对象的网格由 `/api/geo/surface|brep` 的 tessellate 产生，缓存在
 *    `geo-surface-session.js` 里（`surface-N` / `brep-N` 是内核句柄，不是文档
 *    对象）。分析请求因此**直接带网格**，服务端（`/api/geo/surface/analyze`）
 *    只跑 `bio-mesh` 纯函数——曲面分析与网格分析用同一份公式，数字必然一致。
 *
 * 三条硬约束（与网格分析一致）：
 *
 *  1. **只读**：不写文档、不占 undo、不产生新对象；分析结果只进覆盖层与面板缓存；
 *  2. **口径唯一**：曲率/拔模/断面/统计都来自 `bio-mesh`；客户端不写第二套公式，
 *     只做请求构造与文案；
 *  3. **失败不伪装**：服务端原文透出（`mesh-*` / `geo-invalid-parameter`），
 *     没有网格就禁用而不是分析一份过期/空网格。
 */

import { formatArea, formatVolume, formatNumber, isSurfaceObject } from './geo-model.js'

/** 分析端点（与 `server.ts` 的路由一致）。 */
export const SURFACE_ANALYSIS_ENDPOINT = '/api/geo/surface/analyze'

/** 分析种类（与 `bio-mesh` / HTTP 白名单一致）。 */
export const SURFACE_ANALYSIS_KINDS = Object.freeze(['curvature', 'draft', 'section', 'statistics'])

/** 命令 id（功能区/验收/调试共用）。 */
export const SURFACE_ANALYSIS_COMMAND_IDS = Object.freeze({
  curvature: 'cad3d.surface.analysis-curvature',
  draft: 'cad3d.surface.analysis-draft',
  section: 'cad3d.surface.analysis-section',
  statistics: 'cad3d.surface.analysis-stats',
  off: 'cad3d.surface.analysis-off',
})

/** 中文标签（通知/对话框标题/按钮 title 共用）。 */
export const SURFACE_ANALYSIS_LABELS = Object.freeze({
  curvature: '曲面曲率',
  draft: '曲面拔模角',
  section: '曲面断面',
  statistics: '曲面面积/体积',
})

/** 拔模方向 token → 世界向量（与网格分析的 MESH_DRAFT_DIRECTIONS 同口径）。 */
export const SURFACE_DRAFT_DIRECTIONS = Object.freeze({
  z: [0, 0, 1],
  '-z': [0, 0, -1],
  x: [1, 0, 0],
  '-x': [-1, 0, 0],
  y: [0, 1, 0],
  '-y': [0, -1, 0],
})

/** 方向 token 白名单（对话框 select 用）。 */
export const SURFACE_DRAFT_DIRECTION_TOKENS = Object.freeze(['z', '-z', 'x', '-x', 'y', '-y'])

/** 方向 token → 可读标签。 */
export const SURFACE_DRAFT_DIRECTION_LABELS = Object.freeze({
  z: '+Z',
  '-z': '−Z',
  x: '+X',
  '-x': '−X',
  y: '+Y',
  '-y': '−Y',
})

/** 断面沿工作平面法向的偏移范围（米），与修剪/剖切同一量级。 */
export const SURFACE_SECTION_OFFSET_LIMIT = 50

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  )
}

/**
 * 分析目标：当前选择必须**恰好 1 个曲面**。
 *
 * 分析是"看这一张面的曲率/拔模/断面/面积"，多选会让"结果对应哪张面"变得含混；
 * 需要比较时逐张跑（覆盖层只保留最近一次，面板按当前选中显示）。
 */
export function surfaceAnalysisTarget(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds)
    ? geoState.selectedIds
    : typeof geoState?.selectedId === 'string'
      ? [geoState.selectedId]
      : []
  if (ids.length === 0) return { error: '先选中 1 张曲面，再做曲面分析。' }
  if (ids.length > 1) return { error: `曲面分析一次只看 1 张曲面（当前选中 ${ids.length} 个对象）。` }
  const objects = Array.isArray(document?.objects) ? document.objects : []
  const object = objects.find((candidate) => candidate?.id === ids[0])
  if (object === undefined) return { error: `选中的对象 ${String(ids[0])} 已不存在，请重新选择。` }
  if (!isSurfaceObject(object)) {
    return { error: `对象 ${String(object.id)} 不是曲面（kind=${String(object.kind)}），曲面分析不接受。` }
  }
  return { objectId: object.id, object }
}

/**
 * 网格输入：曲面的内核网格（positions/indices 普通数组）+ 最小规模检查。
 *
 * 网格未就绪时**不给分析**：拿空网格跑统计会得到"面积 0"，看起来像真结论。
 */
export function surfaceAnalysisMesh(record) {
  if (!isRecord(record) || record.mesh === null || record.mesh === undefined) {
    return { ok: false, message: '曲面网格未就绪：等内核 tessellate 完成后再分析（失败原因见曲面面板）。' }
  }
  const mesh = record.mesh
  // 会话缓存里的网格是 TypedArray（P289：视口 BufferAttribute 需要），而分析
  // 请求体是 JSON：必须摊回普通数组，否则 `JSON.stringify` 会把它写成对象。
  const isArrayLike = (value) =>
    Array.isArray(value) ||
    (value !== null && typeof value === 'object' && ArrayBuffer.isView(value))
  if (!isArrayLike(mesh.positions) || !isArrayLike(mesh.indices)) {
    return { ok: false, message: '曲面网格缺少 positions/indices，无法分析。' }
  }
  if (mesh.positions.length < 9 || mesh.indices.length < 3) {
    return { ok: false, message: '曲面网格为空（<1 个三角形），无法分析。' }
  }
  return { ok: true, mesh: { positions: Array.from(mesh.positions), indices: Array.from(mesh.indices) } }
}

/** 拔模方向 token → `{ok, direction}`；未知 token 报可读原因（不静默取 +Z）。 */
export function normalizeDraftDirection(token) {
  if (typeof token !== 'string' || !Object.prototype.hasOwnProperty.call(SURFACE_DRAFT_DIRECTIONS, token)) {
    return {
      ok: false,
      message:
        `拔模方向必须是 ${SURFACE_DRAFT_DIRECTION_TOKENS.join(' / ')} 之一` +
        `（实际 ${String(token)}）。`,
    }
  }
  return { ok: true, direction: [...SURFACE_DRAFT_DIRECTIONS[token]] }
}

/**
 * 断面平面：由工作平面 + 偏移 + 翻转推导（与「剖切」同一口径）。
 *
 * `normal` 取工作平面法向（翻转取反）；`origin` 沿**未翻转**法向平移 offset。
 * 这样用户在前/右视图下切的就是"当前工作平面那一刀"，与世界坐标轴无关。
 */
export function surfaceSectionPlane(cplane, offset = 0, flipped = false) {
  if (!isRecord(cplane) || !isVec3(cplane.origin) || !isVec3(cplane.normal)) {
    return { ok: false, message: '当前工作平面不可用（缺 origin/normal），无法确定断面平面。' }
  }
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    return { ok: false, message: '断面偏移必须是有限数（米）。' }
  }
  if (Math.abs(offset) > SURFACE_SECTION_OFFSET_LIMIT) {
    return {
      ok: false,
      message: `断面偏移必须在 ±${SURFACE_SECTION_OFFSET_LIMIT} m 以内（当前 ${offset}）。`,
    }
  }
  const length = Math.hypot(cplane.normal[0], cplane.normal[1], cplane.normal[2])
  if (!(length > 0)) {
    return { ok: false, message: '当前工作平面法向长度为 0，无法确定断面平面。' }
  }
  const unit = [
    cplane.normal[0] / length,
    cplane.normal[1] / length,
    cplane.normal[2] / length,
  ]
  const origin = [0, 1, 2].map((axis) => cplane.origin[axis] + unit[axis] * offset)
  const clean = (value) => (Object.is(value, -0) ? 0 : value)
  const normal = flipped === true ? unit.map((value) => clean(-value)) : unit.map(clean)
  return { ok: true, plane: { origin, normal } }
}

/**
 * 构造分析请求体（不含 `mesh`：由 `surfaceSession.analyze` 附加会话里的网格）。
 *
 * - curvature：`{kind, curvature}`；缺省 gaussian；
 * - draft：`{kind, direction, toleranceDeg}`；
 * - section：`{kind, plane}`；
 * - statistics：`{kind, includeInertia}`。
 */
export function buildSurfaceAnalysisRequest(kind, options = {}) {
  // 网格由 `surfaceSession.analyze` 从会话缓存附加（与视口画的是同一份
  // tessellate 结果）；这里只负责 kind 相关字段，避免调用方自己拼 mesh。
  const base = {}
  if (kind === 'curvature') {
    const curvature = options.curvature === 'mean' ? 'mean' : 'gaussian'
    return { ok: true, body: { kind, ...base, curvature } }
  }
  if (kind === 'draft') {
    const token = typeof options.direction === 'string' ? options.direction : 'z'
    const direction = normalizeDraftDirection(token)
    if (!direction.ok) return direction
    const body = { kind, ...base, direction: direction.direction }
    if (typeof options.toleranceDeg === 'number' && Number.isFinite(options.toleranceDeg)) {
      if (options.toleranceDeg < 0 || options.toleranceDeg > 90) {
        return { ok: false, message: '拔模角容差必须在 0..90° 之间。' }
      }
      body.toleranceDeg = options.toleranceDeg
    }
    return { ok: true, body }
  }
  if (kind === 'section') {
    const plane = options.plane
    if (!isRecord(plane) || !isVec3(plane.origin) || !isVec3(plane.normal)) {
      return { ok: false, message: '断面需要 {origin, normal} 平面（由当前工作平面推导）。' }
    }
    return { ok: true, body: { kind, ...base, plane: { origin: [...plane.origin], normal: [...plane.normal] } } }
  }
  if (kind === 'statistics') {
    return { ok: true, body: { kind, ...base, includeInertia: options.includeInertia === true } }
  }
  return {
    ok: false,
    message: `未知的曲面分析种类：${String(kind)}（可选 ${SURFACE_ANALYSIS_KINDS.join(' / ')}）。`,
  }
}

/**
 * 分析响应归一化：只接受与请求 `kind` 一致、且关键数字齐全的结果。
 *
 * 服务端已经把 TypedArray 摊成普通数组；这里仍逐字段校验，避免坏响应让面板
 * 显示 `undefined`/NaN。
 */
export function normalizeSurfaceAnalysis(kind, value) {
  if (!isRecord(value) || value.kind !== kind) return null
  if (kind === 'curvature') {
    if (!Array.isArray(value.values)) return null
    if (!['gaussian', 'mean'].includes(value.curvature)) return null
    if (!Number.isInteger(value.vertexCount) || !Number.isInteger(value.triangleCount)) return null
    for (const field of ['min', 'max', 'mean', 'totalAngleDefect']) {
      if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return null
    }
    return {
      kind,
      curvature: value.curvature,
      vertexCount: value.vertexCount,
      triangleCount: value.triangleCount,
      values: value.values.filter((entry) => typeof entry === 'number' && Number.isFinite(entry)),
      min: value.min,
      max: value.max,
      mean: value.mean,
      boundaryVertices: Number.isInteger(value.boundaryVertices) ? value.boundaryVertices : 0,
      interiorVertices: Number.isInteger(value.interiorVertices) ? value.interiorVertices : 0,
      totalAngleDefect: value.totalAngleDefect,
    }
  }
  if (kind === 'draft') {
    if (!Array.isArray(value.values)) return null
    if (!isVec3(value.direction)) return null
    for (const field of ['min', 'max', 'mean']) {
      if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return null
    }
    return {
      kind,
      direction: [...value.direction],
      faceCount: Number.isInteger(value.faceCount) ? value.faceCount : value.values.length,
      values: value.values.filter((entry) => typeof entry === 'number' && Number.isFinite(entry)),
      min: value.min,
      max: value.max,
      mean: value.mean,
      undercutFaces: Number.isInteger(value.undercutFaces) ? value.undercutFaces : 0,
      verticalFaces: Number.isInteger(value.verticalFaces) ? value.verticalFaces : 0,
      horizontalFaces: Number.isInteger(value.horizontalFaces) ? value.horizontalFaces : 0,
      degenerateFaces: Number.isInteger(value.degenerateFaces) ? value.degenerateFaces : 0,
      toleranceDeg:
        typeof value.toleranceDeg === 'number' && Number.isFinite(value.toleranceDeg)
          ? value.toleranceDeg
          : 0.5,
    }
  }
  if (kind === 'section') {
    if (!Array.isArray(value.segments)) return null
    if (!isRecord(value.plane) || !isVec3(value.plane.origin) || !isVec3(value.plane.normal)) return null
    for (const field of ['segmentCount', 'pointCount', 'totalLength']) {
      if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return null
    }
    return {
      kind,
      plane: { origin: [...value.plane.origin], normal: [...value.plane.normal] },
      segmentCount: value.segmentCount,
      pointCount: value.pointCount,
      totalLength: value.totalLength,
      segments: value.segments.filter(
        (entry) => typeof entry === 'number' && Number.isFinite(entry),
      ),
      closedLoopCount: Number.isInteger(value.closedLoopCount) ? value.closedLoopCount : 0,
      openChainCount: Number.isInteger(value.openChainCount) ? value.openChainCount : 0,
      coplanarTriangles: Number.isInteger(value.coplanarTriangles) ? value.coplanarTriangles : 0,
      bounds:
        isRecord(value.bounds) && isVec3(value.bounds.min) && isVec3(value.bounds.max)
          ? { min: [...value.bounds.min], max: [...value.bounds.max] }
          : null,
    }
  }
  if (kind === 'statistics') {
    for (const field of ['area', 'volume', 'absVolume']) {
      if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) return null
    }
    const mass = isRecord(value.massProperties) ? value.massProperties : {}
    return {
      kind,
      vertexCount: Number.isInteger(value.vertexCount) ? value.vertexCount : 0,
      triangleCount: Number.isInteger(value.triangleCount) ? value.triangleCount : 0,
      area: value.area,
      volume: value.volume,
      absVolume: value.absVolume,
      watertight: mass.watertight === true,
      areaCentroid: isVec3(value.areaCentroid) ? [...value.areaCentroid] : null,
      warnings: Array.isArray(value.warnings)
        ? value.warnings.filter((entry) => typeof entry === 'string')
        : [],
      bounds:
        isRecord(value.bounds) && isVec3(value.bounds.min) && isVec3(value.bounds.max)
          ? { min: [...value.bounds.min], max: [...value.bounds.max] }
          : null,
    }
  }
  return null
}

/** 方向向量 → token 标签（通知里回显；认不出就给坐标）。 */
export function draftDirectionLabel(direction) {
  for (const token of SURFACE_DRAFT_DIRECTION_TOKENS) {
    const value = SURFACE_DRAFT_DIRECTIONS[token]
    if (value[0] === direction[0] && value[1] === direction[1] && value[2] === direction[2]) {
      return SURFACE_DRAFT_DIRECTION_LABELS[token]
    }
  }
  return `(${direction.join(', ')})`
}

/**
 * 分析结果 → 一行可读摘要（通知/dock/面板 title 共用）。
 *
 * 数字单位：高斯曲率 1/m²、平均曲率 1/m、拔模角 °、断面长度 m、面积 m²、体积 m³。
 */
export function describeSurfaceAnalysis(analysis) {
  if (!isRecord(analysis)) return '曲面分析：无结果'
  if (analysis.kind === 'curvature') {
    const label = analysis.curvature === 'mean' ? '平均曲率' : '高斯曲率'
    const unit = analysis.curvature === 'mean' ? '1/m' : '1/m²'
    return (
      `${label}（离散近似）：${formatNumber(analysis.min, 4)} … ` +
      `${formatNumber(analysis.max, 4)} ${unit}，均值 ${formatNumber(analysis.mean, 4)}；` +
      `内部顶点 ${analysis.interiorVertices}/${analysis.vertexCount}。只读，文档未改动。`
    )
  }
  if (analysis.kind === 'draft') {
    return (
      `拔模角（拉拔 ${draftDirectionLabel(analysis.direction)}）：` +
      `${formatNumber(analysis.min, 2)}° … ${formatNumber(analysis.max, 2)}°，` +
      `均值 ${formatNumber(analysis.mean, 2)}°；倒扣 ${analysis.undercutFaces} 面、` +
      `竖直 ${analysis.verticalFaces} 面、水平 ${analysis.horizontalFaces} 面。只读，文档未改动。`
    )
  }
  if (analysis.kind === 'section') {
    const loops =
      analysis.closedLoopCount > 0
        ? `，闭合环 ${analysis.closedLoopCount} 个`
        : ''
    const open = analysis.openChainCount > 0 ? `，开放链 ${analysis.openChainCount} 条` : ''
    return (
      `断面：${analysis.segmentCount} 段、总长 ${formatNumber(analysis.totalLength, 4)} m` +
      `${loops}${open}（共面三角形 ${analysis.coplanarTriangles} 个）。只读，文档未改动。`
    )
  }
  const volume =
    analysis.watertight === true
      ? formatVolume(analysis.absVolume)
      : '—（非闭合面没有体积）'
  const warning =
    Array.isArray(analysis.warnings) && analysis.warnings.length > 0
      ? ` 提示：${analysis.warnings[0]}`
      : ''
  return (
    `面积 ${formatArea(analysis.area)}、体积 ${volume}；` +
    `${analysis.triangleCount} 三角形。只读，文档未改动。${warning}`
  )
}

/**
 * 面板行（纯数据）：`[{label, value, title}]`，面板只负责渲染。
 *
 * 未分析时给"点击计算"入口文案；已分析时给内核数字。全部只读。
 */
export function surfaceAnalysisPanelRows(analysis) {
  const rows = []
  const has = (kind) => isRecord(analysis) && analysis.kind === kind
  rows.push({
    label: '曲率',
    value: has('curvature')
      ? `${analysis.curvature === 'mean' ? '平均' : '高斯'}：` +
        `${formatNumber(analysis.min, 4)} … ${formatNumber(analysis.max, 4)} ` +
        `${analysis.curvature === 'mean' ? '1/m' : '1/m²'}（均值 ${formatNumber(analysis.mean, 4)}）`
      : '点击计算（高斯，离散近似）',
    title: '按顶点离散曲率（角亏 / 余切 Laplace）；点击运行同一只读分析',
    role: 'surface-curvature',
    kind: 'curvature',
  })
  rows.push({
    label: '拔模角',
    value: has('draft')
      ? `${formatNumber(analysis.min, 2)}° … ${formatNumber(analysis.max, 2)}°；` +
        `倒扣 ${analysis.undercutFaces} 面、竖直 ${analysis.verticalFaces} 面`
      : '点击计算（+Z 拉拔，只读）',
    title: '按拉拔方向的面法向夹角（负值 = 倒扣）；点击运行同一只读分析',
    role: 'surface-draft',
    kind: 'draft',
  })
  rows.push({
    label: '断面',
    value: has('section')
      ? `${analysis.segmentCount} 段、总长 ${formatNumber(analysis.totalLength, 3)} m` +
        (analysis.closedLoopCount > 0 ? `、闭合环 ${analysis.closedLoopCount}` : '')
      : '点击按当前工作平面切一刀',
    title: '平面与曲面网格的交线（线段数/总长/闭合环）；只读',
    role: 'surface-section',
    kind: 'section',
  })
  rows.push({
    label: '面积/体积',
    value: has('statistics')
      ? `面积 ${formatArea(analysis.area)}、体积 ` +
        (analysis.watertight === true ? formatVolume(analysis.absVolume) : '—')
      : '点击统计面积/体积',
    title: '面积来自曲面网格三角面积和；体积只在水密闭合时有意义',
    role: 'surface-statistics',
    kind: 'statistics',
  })
  return rows
}

/**
 * 分析覆盖层载荷（视口只认这个结构）：曲率/拔模给逐值着色，断面给线段，
 * 统计不画覆盖层（只进面板）。
 */
export function surfaceAnalysisOverlay(analysis, objectId) {
  if (!isRecord(analysis) || typeof objectId !== 'string' || objectId === '') return null
  if (analysis.kind === 'curvature') {
    return {
      objectId,
      mode: 'curvature',
      curvature: analysis.curvature,
      values: analysis.values,
      min: analysis.min,
      max: analysis.max,
    }
  }
  if (analysis.kind === 'draft') {
    return {
      objectId,
      mode: 'draft',
      direction: analysis.direction,
      values: analysis.values,
      min: analysis.min,
      max: analysis.max,
    }
  }
  if (analysis.kind === 'section') {
    return {
      objectId,
      mode: 'section',
      segments: analysis.segments,
      segmentCount: analysis.segmentCount,
      totalLength: analysis.totalLength,
    }
  }
  return null
}

/**
 * 分析命令的可用性原因（全部只读命令共用）：可用返回 null。
 *
 * `surfaceState` 是曲面会话记录（`getInfo`），`kernelState` 是实体会话快照。
 * 网格未就绪时禁用——分析空网格会得到看起来像结论的 0。
 */
export function surfaceAnalysisReason(geoState, surfaceRecord) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  const target = surfaceAnalysisTarget(geoState)
  if (target.error !== undefined) return target.error
  if (surfaceRecord === null || surfaceRecord === undefined) {
    return `曲面 ${target.objectId} 的内核结果尚未开始（等待文档同步）。`
  }
  if (surfaceRecord.error !== null && surfaceRecord.error !== undefined) {
    return `曲面 ${target.objectId} 的内核结果失败：${String(surfaceRecord.error)}`
  }
  if (surfaceRecord.hasMesh !== true) {
    return `曲面 ${target.objectId} 的网格未就绪（等待内核 tessellate）。`
  }
  return null
}

/** 图标（24×24 stroke；与分析语义对应）。 */
function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  curvature: svg('<path d="M3 16c4-9 14-9 18 0"/><path d="M3 20c4-9 14-9 18 0" opacity="0.45"/><path d="M8 8l1.5 3M15 8l-1.5 3"/>'),
  draft: svg('<path d="M5 20l7-14 7 14"/><path d="M8 14h8"/><path d="M12 3v3"/>'),
  section: svg('<path d="M3 5h18v14H3z"/><path d="M3 12h18" stroke-dasharray="3 3"/><path d="M7 9l3 6"/>'),
  statistics: svg('<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 16v-5M12 16V7M16 16v-8"/>'),
  off: svg('<path d="M4 4l16 16"/><path d="M3 5h18v14H3z" opacity="0.4"/>'),
}

/** 与其它命令表一致的失败播报：动作返回 `{ok:false,message}` 时原文透出。 */
function runAction(action, report, refresh) {
  return (async () => {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '曲面分析失败。'
        report(message, 'error')
        return
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  })()
}

/**
 * 曲面分析命令表（功能区「曲面 → 分析」组）。
 *
 * 五条命令都是**只读**：不写文档、不占 undo；执行结果进视口覆盖层 + 曲面面板
 * 缓存 + dock 提示行。曲率/统计不弹对话框（一眼看结果），拔模角/断面弹对话框
 * （方向、偏移、翻转是用户必须选择的参数）。
 *
 * 可用性统一由 {@link surfaceAnalysisReason} 判：忙/选择不对/网格未就绪时禁用，
 * `disabledReason` 就是可操作原因。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照
 * @param {(objectId:string) => object|undefined} options.getSurfaceInfo 曲面会话记录
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{curvature:Function,draft:Function,section:Function,statistics:Function,off:Function}} options.actions
 */
export function createGeoSurfaceAnalysisCommands({
  getGeoState,
  getSurfaceInfo,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const reason = () => {
    const state = getGeoState()
    const target = surfaceAnalysisTarget(state)
    const record = target.error === undefined ? getSurfaceInfo(target.objectId) : null
    return surfaceAnalysisReason(state, record)
  }
  const command = (id, title, order, icon, action, hint) => ({
    id,
    title,
    tab: 'model',
    group: 'cad3d-surface-analysis',
    groupLabel: '分析',
    order,
    size: 'small',
    icon: ICONS[icon],
    enabled: () => reason() === null,
    disabledReason: () => reason() ?? '',
    // 禁用时只报告原因（网格未就绪/选择不对），不发分析请求。
    run: () => {
      const disabled = reason()
      if (disabled !== null) {
        report(disabled, 'error')
        return
      }
      return runAction(action, report, refresh)
    },
    ...(hint === undefined ? {} : { hint }),
  })
  return [
    command(
      SURFACE_ANALYSIS_COMMAND_IDS.curvature,
      '曲率分析',
      470,
      'curvature',
      () => actions.curvature(),
      '只读：按曲面网格逐顶点算高斯曲率（离散近似）并在视口着色；不写文档',
    ),
    command(
      SURFACE_ANALYSIS_COMMAND_IDS.draft,
      '拔模角…',
      471,
      'draft',
      () => actions.draft(),
      '只读：按拉拔方向算逐面拔模角（负值=倒扣），可选 ±X/±Y/±Z；不写文档',
    ),
    command(
      SURFACE_ANALYSIS_COMMAND_IDS.section,
      '曲面断面…',
      472,
      'section',
      () => actions.section(),
      '只读：按当前工作平面切一刀，求曲面网格的断面线段/总长/闭合环；不写文档',
    ),
    command(
      SURFACE_ANALYSIS_COMMAND_IDS.statistics,
      '面积/体积',
      473,
      'statistics',
      () => actions.statistics(),
      '只读：统计曲面网格的面积/体积（体积只对水密闭合面有意义）；不写文档',
    ),
    command(
      SURFACE_ANALYSIS_COMMAND_IDS.off,
      '关闭分析',
      474,
      'off',
      () => actions.off(),
      '关闭曲面分析覆盖层（文档、选择、面板缓存都不改）',
    ),
  ]
}
