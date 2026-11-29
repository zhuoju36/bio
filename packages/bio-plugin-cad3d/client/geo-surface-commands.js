/**
 * 曲面命令（P238：按曲线创建 + P192 曲面编辑）。
 *
 * 创建（曲面页「创建」组，主入口）：
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.planar` | 平面面… | 1 条闭合平面曲线（v4 boundaries） |
 * | `cad3d.surface.extrude` | 拉伸面… | 1 条闭合曲线；方向 + 距离 → profile/vector |
 * | `cad3d.surface.revolve` | 旋转面… | 1 条闭合曲线；轴 + 角度 |
 * | `cad3d.surface.loft` | 放样面… | ≥2 条闭合截面曲线，按选择顺序 |
 * | `cad3d.surface.sweep` | 扫掠面… | 1 条开放轨道 + 1 条闭合轮廓 |
 * | `cad3d.surface.patch` | 四边补面… | 2–4 条边界曲线（创建需恰好 4 条，见下） |
 *
 * 编辑（曲面页「编辑」组，P192）：
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.surface.sew` | 缝合曲面… | ≥2 个生成曲面文档对象（拉伸/旋转/放样/扫掠/补面/矩形面） |
 * | `cad3d.surface.trim` | 修剪曲面… | 恰好 1 个生成曲面文档对象 |
 *
 * 本文件是**纯描述符 + 纯 builder**：不碰 DOM、不发请求。命令层判断
 * "为什么点不了"；真正的选择复核、`session.create` 与结果选中由 `index.js`
 * 注入的 actions 完成。失败原文由 `notify` 原样显示（不加工服务端 message）。
 *
 * 为什么创建命令读**当前选择**而不是进入点选模式：v4 曲面的输入就是曲线引用，
 * 用户已经在视口/项目浏览器里选好了 1..N 条曲线；再点一次会丢掉选择顺序
 * （loft/patch 的顺序有语义），也会让"选择"和"命令"出现两份事实来源。
 *
 * 为什么命令 id 用 `cad3d.surface.*` 而不是 `cad3d.brep.*`：编辑操作编辑的是
 * **曲面**（输入是文档曲面对象），结果恰好与 B-rep 编辑共用 `brep-N` 结果列表；
 * id 表达输入域，分组表达能力域。
 */

import {
  GEO_CURVE_KINDS,
  closedCurvePolygon,
  findObject,
  formatNumber,
  isSurfaceObject,
  polygonArea,
  sampleCurveObject,
} from './geo-model.js'
import { normalizeCPlane } from './geo-cplane.js'

/** 曲面编辑操作（与内核 `GeoBrepSurfaceOpKind` 一致）。 */
export const SURFACE_EDIT_KINDS = Object.freeze(['sew', 'trim'])

/** 通知里的操作名（命令标题另有稳定文案）。 */
export const SURFACE_EDIT_LABELS = Object.freeze({
  sew: '缝合曲面',
  trim: '修剪曲面',
})

/**
 * 修剪平面沿当前工作平面法向的偏移范围（米）。
 *
 * 与「剖切」的 offset 同一量级：±50 m 足够覆盖民用建筑单层尺度，同时让
 * 误输入（比如把毫米当米）在对话框里就被拦住。
 */
export const SURFACE_TRIM_OFFSET_LIMIT = 50

/** 修剪保留侧（与内核 `GeoTrimKeepSide` 一致）。 */
export const SURFACE_TRIM_KEEP_SIDES = Object.freeze(['positive', 'negative'])

/** 保留侧的中文标签（对话框 select 用；值仍是契约枚举）。 */
export const SURFACE_TRIM_KEEP_SIDE_LABELS = Object.freeze({
  positive: '保留法向一侧（+）',
  negative: '保留反向一侧（−）',
})

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  sew: svg('<path d="M3 7h8v10H3z"/><path d="M13 7h8v10h-8z"/><path d="M11 9v6"/><path d="M9 11h4M9 13h4"/>'),
  trim: svg('<path d="M4 5h16v14H4z"/><path d="M12 3v18"/><path d="M8 9l4 3-4 3"/>'),
}

function fail(message, code = 'surface-edit-unavailable') {
  return { ok: false, code, message }
}

/**
 * 生成曲面文档对象：六种曲面 kind 都算。
 *
 * 复用 `geo-model` 的 `isSurfaceObject`（与曲面内核会话同一份 kind 表），不在命令
 * 层再维护一份——两处清单漂移会让"能显示但不能编辑"或反之。
 */
export function isGeneratedSurfaceObject(object) {
  return isSurfaceObject(object)
}

/** 从 `geoSession.getState()` 取选中对象（保持选择顺序；已删除的 id 被过滤掉）。 */
export function selectedSurfaceObjects(geoState) {
  const document = geoState?.document
  const ids = Array.isArray(geoState?.selectedIds) ? geoState.selectedIds : []
  const objects = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(String(id))
    else objects.push(object)
  }
  return { objects, missing }
}

/**
 * 命令为什么不可用；可用时返回 null。
 *
 * 顺序按用户最容易先撞到的原因：内核忙/未就绪 → 文档未加载 → 没选/类型不对 →
 * 数量不对。文案要能直接行动（"先选中…"而不是"选择无效"）。
 *
 * @param {object} geoState `geoSession.getState()` 快照
 * @param {object} kernelState `solidSession.getState()` 快照（内核 ready/busy）
 * @param {'sew'|'trim'} mode
 */
export function surfaceEditReason(geoState, kernelState, mode) {
  if (kernelState?.busy === true) return '正在执行三维操作，请稍候。'
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (kernelState?.kernel?.ready !== true) {
    const message = kernelState?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const { objects, missing } = selectedSurfaceObjects(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (objects.length === 0) {
    return mode === 'sew'
      ? '先选中至少 2 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。'
      : '先选中 1 个曲面（拉伸/旋转/放样/扫掠/补面/矩形面）。'
  }
  const notSurface = objects.find((object) => !isGeneratedSurfaceObject(object))
  if (notSurface !== undefined) {
    return `只接受曲面对象；选中的 ${String(notSurface.id)} 不是曲面（kind=${String(notSurface.kind)}）。`
  }
  if (mode === 'sew' && objects.length < 2) {
    return `缝合至少需要 2 个曲面（当前选中 ${objects.length} 个）。`
  }
  if (mode === 'trim' && objects.length !== 1) {
    return `修剪需要恰好 1 个曲面（当前选中 ${objects.length} 个）。`
  }
  return null
}

/**
 * 构造 `POST /api/solid/brep/sew` 的请求体。
 *
 * 本地先拦"不可能被内核接受"的形态（<2、重复、空 id、坏容差）；能不能缝成壳
 * 交给内核——这里不替内核猜结果。
 *
 * @param {readonly string[]} surfaceIds 内核 `surface-N`（不是文档 sf id）
 * @param {number} [tolerance] 缺省时不写字段（内核用 OCCT 默认 1e-6）
 */
export function buildSewPayload(surfaceIds, tolerance) {
  if (!Array.isArray(surfaceIds)) {
    return fail('缝合需要 surfaceIds 数组。', 'brep-invalid-parameter')
  }
  const ids = []
  for (const current of surfaceIds) {
    if (typeof current !== 'string' || current.trim() === '') {
      return fail('surfaceIds 必须是非空字符串（surface-N）。', 'brep-invalid-parameter')
    }
    if (ids.includes(current)) {
      return fail(`surfaceIds 不能重复（${current} 出现了两次）。`, 'brep-invalid-parameter')
    }
    ids.push(current)
  }
  if (ids.length < 2) {
    return fail(
      `缝合至少需要 2 个曲面（当前 ${ids.length} 个）。`,
      'brep-invalid-parameter',
    )
  }
  if (tolerance === undefined) return { ok: true, payload: { surfaceIds: ids } }
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
    return fail('缝合容差必须是大于 0 的有限数（米）。', 'brep-invalid-parameter')
  }
  return { ok: true, payload: { surfaceIds: ids, tolerance } }
}

/**
 * 由当前工作平面 + 偏移构造内核修剪平面：`origin = CPlane.origin + normal*offset`，
 * `normal = CPlane.normal`，保留侧原样。
 *
 * 用 `normalizeCPlane` 而不是直接读字段：CPlane 可能来自调试钩子/脚本的半成品，
 * 缺轴时回退到 World XY 比把 `undefined` 发给内核好；范围与枚举仍在这里拒。
 *
 * @param {object} cplane 当前工作平面（`activeCPlane` 或 `geo.cplane()`）
 * @param {number} offset 沿法向的偏移（米，−50..50）
 * @param {'positive'|'negative'} keepSide
 */
export function trimPlaneOf(cplane, offset, keepSide) {
  const plane = normalizeCPlane(cplane)
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    return fail('修剪平面偏移必须是有限数（米）。', 'brep-invalid-parameter')
  }
  if (Math.abs(offset) > SURFACE_TRIM_OFFSET_LIMIT) {
    return fail(
      `修剪平面偏移必须在 ±${SURFACE_TRIM_OFFSET_LIMIT} m 以内（当前 ${offset}）。`,
      'brep-invalid-parameter',
    )
  }
  if (!SURFACE_TRIM_KEEP_SIDES.includes(keepSide)) {
    return fail(
      `保留侧必须是 ${SURFACE_TRIM_KEEP_SIDES.join(' / ')}（当前 ${String(keepSide)}）。`,
      'brep-invalid-parameter',
    )
  }
  const origin = [0, 1, 2].map((axis) => plane.origin[axis] + plane.normal[axis] * offset)
  return {
    ok: true,
    plane: {
      origin,
      normal: [...plane.normal],
      keepSide,
    },
  }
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
            : '曲面编辑失败。'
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
 * 构造曲面编辑命令表。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照（document/selectedIds/loaded/busy）
 * @param {() => object} options.getKernelState 实体会话快照（kernel.ready/busy）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {{sew: () => Promise<object>, trim: () => Promise<object>}} options.actions
 */
export function createGeoSurfaceCommands({
  getGeoState,
  getKernelState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const reasonFor = (mode) => () => surfaceEditReason(getGeoState(), getKernelState(), mode)

  const command = (id, title, order, icon, mode, action, hint) => {
    const reason = reasonFor(mode)
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-surface',
      groupLabel: '曲面编辑',
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => reason() === null,
      // 功能区只在禁用时读 disabledReason，但命令表测试/命令行也要拿到稳定字符串。
      disabledReason: () => reason() ?? '',
      run: () => runAction(action, report, refresh),
      ...(hint === undefined ? {} : { hint }),
    }
  }

  return [
    command(
      'cad3d.surface.sew',
      '缝合曲面…',
      445,
      'sew',
      'sew',
      () => actions.sew(),
      '选中 ≥2 个曲面，按内核容差缝成壳/复合体；结果进 B-rep 结果列表',
    ),
    command(
      'cad3d.surface.trim',
      '修剪曲面…',
      446,
      'trim',
      'trim',
      () => actions.trim(),
      '选中 1 个曲面，按当前工作平面（可沿法向偏移）修剪；结果进 B-rep 结果列表',
    ),
  ]
}

/* ─────────────────────── 按曲线创建曲面（P238） ─────────────────────── */

/** 六种按曲线创建的曲面；顺序即「创建」组显示顺序（ribbon-layout 另管版式）。 */
export const SURFACE_CREATE_KINDS = Object.freeze([
  'planar',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'patch',
])

/** 命令 id / 对话框 kind / 对象 kind 的稳定映射。 */
export const SURFACE_CREATE_COMMAND_IDS = Object.freeze({
  planar: 'cad3d.surface.planar',
  extrude: 'cad3d.surface.extrude',
  revolve: 'cad3d.surface.revolve',
  loft: 'cad3d.surface.loft',
  sweep: 'cad3d.surface.sweep',
  patch: 'cad3d.surface.patch',
})

/** 中文名（对话框标题 / 通知 / 按钮 title 共用一份，避免两处漂移）。 */
export const SURFACE_CREATE_LABELS = Object.freeze({
  planar: '平面面',
  extrude: '拉伸面',
  revolve: '旋转面',
  loft: '放样面',
  sweep: '扫掠面',
  patch: '四边补面',
})

/** 闭合轮廓的 kind 口径（与 bio-geo `GeoClosedCurveKind` 一致）。 */
const CLOSED_CURVE_KINDS = Object.freeze(['circle', 'ellipse', 'polyline', 'spline'])

function createFail(message, code = 'surface-create-invalid') {
  return { ok: false, code, message }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 有限三元坐标（避免畸形坐标把 Newell 面积算成 NaN 后静默通过）。 */
function isFiniteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((entry) => Number.isFinite(entry))
}

/**
 * 当前选择（保留顺序、去重；兼容只有 `selectedId` 的旧快照）。
 *
 * 顺序有语义：loft 的截面顺序、patch 的边界环顺序都直接来自这里；选择集在
 * 视口/项目浏览器里点选的先后就是 `selectedIds` 的先后（`normalizeSelection`
 * 保序，见 geo-session.js）。
 */
function rawSelectionIds(geoState) {
  const source =
    Array.isArray(geoState?.selectedIds) && geoState.selectedIds.length > 0
      ? geoState.selectedIds
      : typeof geoState?.selectedId === 'string'
        ? [geoState.selectedId]
        : []
  const ids = []
  const seen = new Set()
  for (const id of source) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** 从 `geoSession.getState()` 取选中的曲线对象（保持选择顺序；缺失对象单列）。 */
export function selectedCurveObjects(geoState) {
  const document = geoState?.document
  const ids = rawSelectionIds(geoState)
  const objects = []
  const missing = []
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) missing.push(id)
    else objects.push(object)
  }
  return { ids, objects, missing }
}

/** 闭合曲线 → 多边形顶点；不闭合/不可解析返回 null。 */
function closedPolygonOf(document, object) {
  if (!isRecord(object) || !CLOSED_CURVE_KINDS.includes(object.kind)) return null
  return closedCurvePolygon(document, object)
}

/**
 * 开放曲线 → 采样顶点；闭合曲线返回 null。
 *
 * 扫掠轨道、patch 边界都走这个口径：能解析出 ≥2 个顶点即可（内核建 wire 的
 * 最低要求），不承诺几何光顺/相接——那由内核判。
 */
function openWirePointsOf(document, object) {
  if (!isRecord(object) || !GEO_CURVE_KINDS.includes(object.kind)) return null
  const sampled = sampleCurveObject(document, object)
  if (sampled.closed === true || !Array.isArray(sampled.points) || sampled.points.length < 2) {
    return null
  }
  return sampled.points
}

/**
 * 闭合多边形是否共面（Newell 法向 + 最大点面距）。
 *
 * 平面面必须落在单一平面上：内核 planar 用点列建平面；不共面的闭合折线能通过
 * 文档校验，但 surface-spec/内核会失败，用户只会在画面上看到"建了但不显示"。
 * 在对话框里提前给出偏差，用户能回去改曲线。
 *
 * @returns {{planar:boolean, deviation:number}} deviation 单位为米。
 */
export function boundaryPlanarity(points) {
  if (!Array.isArray(points) || points.length < 3) {
    return { planar: false, deviation: Number.POSITIVE_INFINITY }
  }
  let nx = 0
  let ny = 0
  let nz = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    if (!isFiniteVec3(current) || !isFiniteVec3(next)) {
      return { planar: false, deviation: Number.POSITIVE_INFINITY }
    }
    nx += (current[1] - next[1]) * (current[2] + next[2])
    ny += (current[2] - next[2]) * (current[0] + next[0])
    nz += (current[0] - next[0]) * (current[1] + next[1])
  }
  const length = Math.hypot(nx, ny, nz)
  if (!(length > 0) || !Number.isFinite(length)) {
    return { planar: false, deviation: Number.POSITIVE_INFINITY }
  }
  const normal = [nx / length, ny / length, nz / length]
  const origin = points[0]
  let deviation = 0
  for (const point of points) {
    const distance = Math.abs(
      (point[0] - origin[0]) * normal[0] +
        (point[1] - origin[1]) * normal[1] +
        (point[2] - origin[2]) * normal[2],
    )
    if (distance > deviation) deviation = distance
  }
  return { planar: true, deviation }
}

/** 空选择的提示：每条命令只教用户这一次该选什么。 */
export function surfaceCreateEmptySelectionMessage(kind) {
  switch (kind) {
    case 'planar':
      return '先选中 1 条闭合平面曲线（圆/椭圆/闭合多段线/闭合样条）。'
    case 'extrude':
    case 'revolve':
      return `先选中 1 条闭合轮廓曲线（圆/椭圆/闭合多段线/闭合样条），再${SURFACE_CREATE_LABELS[kind]}。`
    case 'loft':
      return '先按顺序选中至少 2 条闭合截面曲线（放样按选择顺序一一对应）。'
    case 'sweep':
      return '先选中 1 条开放轨道 + 1 条闭合轮廓（顺序不限，按闭合性识别）。'
    case 'patch':
      return '先按环顺序选中 2–4 条边界曲线（创建需要恰好 4 条）。'
    default:
      return '先选中曲线。'
  }
}

/**
 * 命令能否打开对话框：只拦"根本无从下手"的状态（忙/未加载/没选/对象已删）。
 *
 * 选中了非曲线、曲线不闭合、截面点数不一致等**具体非法选择**不在命令层拦：
 * 命令打开对话框并在表单里内联说明（零写入），用户不用猜为什么按钮是灰的。
 */
export function surfaceCreateReadyReason(geoState, kind) {
  if (geoState?.busy === true) return '正在执行几何操作，请稍候。'
  if (geoState?.loaded !== true) {
    if (typeof geoState?.lastError === 'string' && geoState.lastError !== '') {
      return geoState.lastError
    }
    return '几何文档尚未加载。'
  }
  const { ids, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) return '选中的对象已不存在，请重新选择。'
  if (ids.length === 0) return surfaceCreateEmptySelectionMessage(kind)
  return null
}

/**
 * 复核一次选择能否生成指定曲面；非法时给可操作原因（不抛异常）。
 *
 * @returns {{ok:true, selection:object} | {ok:false, message:string}}
 */
export function resolveSurfaceCreateSelection(geoState, kind) {
  const document = geoState?.document
  if (geoState?.loaded !== true) return createFail('几何文档尚未加载。')
  const { ids, objects, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) {
    return createFail(`选中的对象已不存在（${missing.join('、')}），请重新选择。`)
  }
  if (ids.length === 0) return createFail(surfaceCreateEmptySelectionMessage(kind))
  const notCurve = objects.find((object) => !GEO_CURVE_KINDS.includes(object.kind))
  if (notCurve !== undefined) {
    return createFail(
      `只接受曲线对象；选中的 ${String(notCurve.id)} 是 ${String(notCurve.kind)}。`,
    )
  }
  const tolerance =
    Number.isFinite(document?.tolerance) && document.tolerance > 0 ? document.tolerance : 1e-6

  switch (kind) {
    case 'planar': {
      if (ids.length !== 1) {
        return createFail(
          `平面面需要恰好 1 条闭合平面曲线（当前 ${ids.length} 条）：内核 planar 只支持` +
            '单条外边界，带洞面请用修剪曲面表达。',
        )
      }
      const boundary = objects[0]
      const polygon = closedPolygonOf(document, boundary)
      if (polygon === null) {
        return createFail(
          `平面面的边界 ${String(boundary.id)} 不是闭合曲线：只接受 circle / ellipse，或` +
            ' closed:true 的 polyline / spline；请先闭合或改用闭合曲线。',
        )
      }
      if (!(polygonArea(polygon) > 1e-12)) {
        return createFail(`平面面的边界 ${String(boundary.id)} 面积退化，无法围出平面。`)
      }
      const planarity = boundaryPlanarity(polygon)
      const limit = Math.max(tolerance, 1e-9)
      if (planarity.planar !== true || planarity.deviation > limit) {
        return createFail(
          `平面面的边界 ${String(boundary.id)} 不在同一平面上（最大偏差 ` +
            `${formatNumber(planarity.deviation, 6)} m）；请先把它投影到工作平面上。`,
        )
      }
      return {
        ok: true,
        selection: { kind, boundaries: [boundary.id], polygons: [polygon] },
      }
    }
    case 'extrude':
    case 'revolve': {
      if (ids.length !== 1) {
        return createFail(
          `${SURFACE_CREATE_LABELS[kind]}需要恰好 1 条闭合轮廓曲线（当前 ${ids.length} 条）。`,
        )
      }
      const profile = objects[0]
      const polygon = closedPolygonOf(document, profile)
      if (polygon === null) {
        return createFail(
          `${SURFACE_CREATE_LABELS[kind]}的轮廓 ${String(profile.id)} 不是闭合曲线：只接受` +
            ' circle / ellipse，或 closed:true 的 polyline / spline。',
        )
      }
      if (!(polygonArea(polygon) > 1e-12)) {
        return createFail(`${SURFACE_CREATE_LABELS[kind]}的轮廓 ${String(profile.id)} 面积退化。`)
      }
      return { ok: true, selection: { kind, profile: profile.id, polygon } }
    }
    case 'loft': {
      if (ids.length < 2) {
        return createFail(
          `放样面至少需要 2 条闭合截面曲线（当前 ${ids.length} 条）：请按住 Ctrl/⌘ 连续选择，` +
            '选择顺序就是截面顺序。',
        )
      }
      const sections = []
      const counts = []
      for (let index = 0; index < objects.length; index += 1) {
        const section = objects[index]
        const polygon = closedPolygonOf(document, section)
        if (polygon === null) {
          return createFail(
            `放样面的第 ${index + 1} 条截面 ${String(section.id)} 不是闭合曲线：只接受` +
              ' circle / ellipse，或 closed:true 的 polyline / spline。',
          )
        }
        if (!(polygonArea(polygon) > 1e-12)) {
          return createFail(`放样面的第 ${index + 1} 条截面 ${String(section.id)} 面积退化。`)
        }
        sections.push(polygon)
        counts.push(polygon.length)
      }
      const expected = counts[0]
      for (let index = 1; index < counts.length; index += 1) {
        if (counts[index] !== expected) {
          return createFail(
            `放样面各截面顶点数必须一致（第 1 条 ${expected} 个，第 ${index + 1} 条 ` +
              `${counts[index]} 个）：内核 loft 按序号一一对应，请改用点数相同的截面。`,
          )
        }
      }
      return { ok: true, selection: { kind, sections: objects.map((object) => object.id), polygons: sections } }
    }
    case 'sweep': {
      if (ids.length !== 2) {
        return createFail(
          `扫掠面需要 1 条开放轨道 + 1 条闭合轮廓（当前 ${ids.length} 条）；` +
            '请按任意顺序选中这两条曲线。',
        )
      }
      const closed = []
      const open = []
      for (const object of objects) {
        if (closedPolygonOf(document, object) !== null) closed.push(object)
        else if (openWirePointsOf(document, object) !== null) open.push(object)
        else {
          return createFail(
            `扫掠面的 ${String(object.id)} 既不是闭合轮廓，也解析不出至少 2 个路径顶点。`,
          )
        }
      }
      if (closed.length !== 1 || open.length !== 1) {
        return createFail(
          `扫掠面需要恰好 1 条闭合轮廓 + 1 条开放轨道（当前闭合 ${closed.length} 条、` +
            `开放 ${open.length} 条）。`,
        )
      }
      return {
        ok: true,
        selection: {
          kind,
          rail: open[0].id,
          profile: closed[0].id,
          profilePolygon: closedPolygonOf(document, closed[0]),
        },
      }
    }
    case 'patch': {
      if (ids.length < 2 || ids.length > 4) {
        return createFail(
          `四边补面需要 2–4 条边界曲线（当前 ${ids.length} 条）；创建时需要恰好 4 条。`,
        )
      }
      for (let index = 0; index < objects.length; index += 1) {
        const boundary = objects[index]
        if (openWirePointsOf(document, boundary) === null) {
          return createFail(
            `四边补面的第 ${index + 1} 条边界 ${String(boundary.id)} 解析不出至少 2 个顶点。`,
          )
        }
      }
      if (ids.length !== 4) {
        return createFail(
          `四边补面创建需要恰好 4 条边界曲线（当前 ${ids.length} 条）：v4 契约与内核只支持` +
            '四边；请再选边界（选择顺序就是环顺序）。',
        )
      }
      return { ok: true, selection: { kind, boundaries: objects.map((object) => object.id) } }
    }
    default:
      return createFail(`未知的曲面创建 kind：${String(kind)}。`)
  }
}

/** 对话框里的选择摘要：明确顺序，避免"圈选了一堆但不知道哪条是第 1 段"。 */
export function describeSurfaceCreateSelection(geoState, kind) {
  const { ids, objects, missing } = selectedCurveObjects(geoState)
  if (missing.length > 0) return `选择已失效：${missing.join('、')} 不存在。`
  if (ids.length === 0) return '尚未选中曲线。'
  const rows = objects.map(
    (object, index) => `${index + 1}. ${String(object.id)}（${String(object.kind)}）`,
  )
  if (kind === 'loft') return `截面顺序：${rows.join('；')}`
  if (kind === 'patch') return `边界环顺序：${rows.join('；')}`
  return `选中曲线：${rows.join('；')}`
}

/** 解析 & 校验曲面 options（扁平 JSON 标量键值袋，与 bio-geo 校验同口径）。 */
export function normalizeSurfaceOptions(value) {
  if (value === undefined || value === null) return { ok: true, options: {} }
  if (!isRecord(value)) return createFail('options 必须是扁平对象（键值袋）。')
  const entries = Object.entries(value)
  if (entries.length > 32) {
    return createFail(`options 最多 32 项（当前 ${entries.length} 项）。`)
  }
  const options = {}
  for (const [key, entry] of entries) {
    if (key.length === 0 || key.length > 64) {
      return createFail('options 的键长度必须在 1..64 字符之间。')
    }
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      options[key] = entry
      continue
    }
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      options[key] = entry
      continue
    }
    return createFail(
      `options.${key} 的值只能是字符串/布尔/有限数字（嵌套结构等内核契约明确后再支持）。`,
    )
  }
  return { ok: true, options }
}

/** 解析「额外选项」文本框：空/`{}` 合法；非法 JSON / 嵌套/数组给原文式原因。 */
export function parseSurfaceOptionsText(text) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: true, options: {} }
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return createFail(
      `额外选项不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!isRecord(raw)) return createFail('额外选项必须是 JSON 对象（例如 {"cap":true}）。')
  return normalizeSurfaceOptions(raw)
}

/**
 * 把对话框字段（闭合/实体复选框 + 额外 JSON）合成 options。
 *
 * 闭合/实体目前**只透传**：文档层与内核契约还没有这两个键的语义，先随对象保存
 * 并在 surface-spec 里透出，避免"UI 上设了、一存就丢"。额外 JSON 里的同名键
 * 被复选框覆盖（复选框是更显式的意图）。
 */
export function surfaceOptionsFromFields(fields = {}) {
  const extra = parseSurfaceOptionsText(
    typeof fields.extraOptions === 'string' ? fields.extraOptions : '',
  )
  if (!extra.ok) return extra
  const options = { ...extra.options }
  if (fields.closed === true) options.closed = true
  if (fields.solid === true) options.solid = true
  return normalizeSurfaceOptions(options)
}

/** 拉伸：方向向量归一化 × 距离；方向为零/距离非正都内联报错（不静默夹值）。 */
export function buildExtrudeVector(values = {}) {
  const { dx, dy, dz, distance } = values
  for (const [field, value] of [
    ['dx', dx],
    ['dy', dy],
    ['dz', dz],
  ]) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: 'surface-create-invalid', field, message: '拉伸方向必须是有限数。' }
    }
  }
  const length = Math.hypot(dx, dy, dz)
  if (!(length > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'dx',
      message: '拉伸方向向量不能为零（dx/dy/dz 不能全为 0）。',
    }
  }
  if (typeof distance !== 'number' || !Number.isFinite(distance) || !(distance > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'distance',
      message: '拉伸距离必须大于 0（米）。',
    }
  }
  const scale = distance / length
  return { ok: true, vector: [dx * scale, dy * scale, dz * scale] }
}

/** 旋转：轴原点/方向 + 角度（度，对话框口径）→ 文档口径（米、弧度）。 */
export function buildRevolveAxis(values = {}) {
  for (const field of ['ox', 'oy', 'oz', 'dx', 'dy', 'dz']) {
    const value = values[field]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        ok: false,
        code: 'surface-create-invalid',
        field,
        message: '旋转轴原点/方向必须是有限数。',
      }
    }
  }
  const length = Math.hypot(values.dx, values.dy, values.dz)
  if (!(length > 0)) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'dx',
      message: '旋转轴方向向量不能为零（dx/dy/dz 不能全为 0）。',
    }
  }
  const angle = values.angleDegrees
  if (typeof angle !== 'number' || !Number.isFinite(angle) || !(angle > 0) || angle > 360) {
    return {
      ok: false,
      code: 'surface-create-invalid',
      field: 'angle',
      message: '旋转角必须在 (0, 360] 度之间（360 表示整圈）。',
    }
  }
  return {
    ok: true,
    axisOrigin: [values.ox, values.oy, values.oz],
    axisDirection: [values.dx, values.dy, values.dz],
    angle: (angle * Math.PI) / 180,
  }
}

/**
 * 选择 + 对话框参数 → `POST /api/geo/objects` 的请求体。
 *
 * 只做本地确定性校验（方向/轴/角度/options）；引用存在性、闭合性、共面性已在
 * `resolveSurfaceCreateSelection` 复核。返回体与 v4 字段一一对应，**不改 schema**。
 */
export function buildSurfaceCreatePayload(kind, selection, values = {}) {
  if (!isRecord(selection) || selection.kind !== kind) {
    return createFail('曲面选择已失效，请重新选择。')
  }
  const optionsResult = normalizeSurfaceOptions(values.options)
  if (!optionsResult.ok) return optionsResult
  const options = optionsResult.options
  const withOptions = (payload) =>
    Object.keys(options).length > 0 ? { ...payload, options } : payload
  switch (kind) {
    case 'planar':
      if (!Array.isArray(selection.boundaries) || selection.boundaries.length === 0) {
        return createFail('平面面缺少边界曲线。')
      }
      // v4 的 GeoPlanarSurfaceDef 没有 options 字段（HTTP 白名单也不收）：
      // 平面面的生成选项无处保存，显式拒绝而不是发出必 400 的请求。
      if (Object.keys(options).length > 0) {
        return createFail('平面面 v4 schema 没有 options 字段；closed/solid/额外选项对它不适用。')
      }
      return { ok: true, payload: { kind: 'planar-surface', boundaries: [...selection.boundaries] } }
    case 'extrude': {
      if (typeof selection.profile !== 'string') return createFail('拉伸面缺少闭合轮廓曲线。')
      const vector = buildExtrudeVector(values)
      if (!vector.ok) return vector
      return {
        ok: true,
        payload: withOptions({
          kind: 'extrude-surface',
          profile: selection.profile,
          vector: vector.vector,
        }),
      }
    }
    case 'revolve': {
      if (typeof selection.profile !== 'string') return createFail('旋转面缺少闭合轮廓曲线。')
      // 对话框传 angleDegrees；直接调用方用 angle 也认（同一份输入，不另造契约）。
      const axis = buildRevolveAxis({ ...values, angleDegrees: values.angleDegrees ?? values.angle })
      if (!axis.ok) return axis
      return {
        ok: true,
        payload: withOptions({
          kind: 'revolve-surface',
          profile: selection.profile,
          axisOrigin: axis.axisOrigin,
          axisDirection: axis.axisDirection,
          angle: axis.angle,
        }),
      }
    }
    case 'loft':
      if (!Array.isArray(selection.sections) || selection.sections.length < 2) {
        return createFail('放样面至少需要 2 条截面曲线。')
      }
      return { ok: true, payload: withOptions({ kind: 'loft-surface', sections: [...selection.sections] }) }
    case 'sweep':
      if (typeof selection.rail !== 'string' || typeof selection.profile !== 'string') {
        return createFail('扫掠面需要 1 条轨道 + 1 条闭合轮廓。')
      }
      return {
        ok: true,
        payload: withOptions({
          kind: 'sweep-surface',
          rail: selection.rail,
          profile: selection.profile,
        }),
      }
    case 'patch':
      if (!Array.isArray(selection.boundaries) || selection.boundaries.length !== 4) {
        return createFail('四边补面创建需要恰好 4 条边界曲线。')
      }
      return {
        ok: true,
        payload: withOptions({ kind: 'patch-surface', boundaries: [...selection.boundaries] }),
      }
    default:
      return createFail(`未知的曲面创建 kind：${String(kind)}。`)
  }
}

/* ──────────────── 按曲线创建的命令表（P238） ──────────────── */

function createIcons() {
  return {
    surface: svg('<path d="M4 16l4-9 12 3-4 9-12-3z"/><path d="M8 7l12 3M4 16l12 3"/>'),
    extrude: svg('<path d="M4 15l4-8h9l-4 8H4z"/><path d="M8 7v8M17 7v8M4 15l3-2M17 7l-3 2"/>'),
    revolve: svg('<path d="M12 3v18"/><path d="M7 7c4-2 8-2 10 0M7 17c4 2 8 2 10 0"/><path d="M17 5l2 2-2 2M17 15l2 2-2 2"/>'),
    loft: svg('<path d="M4 8h8l4 3H8L4 8z"/><path d="M4 8v10h8v-7M12 8l4 3v10l-4-3M8 18l4 3 4-3"/>'),
    sweep: svg('<path d="M3 17c4-1 5-9 9-9s5 6 9 5"/><path d="M8 13l-2 4 4 1M16 8l3-1 1 4"/>'),
    patch: svg('<path d="M4 18c2-8 6-12 16-14"/><path d="M4 18c6 1 12 0 16-14"/><path d="M12 3v15"/>'),
  }
}

const SURFACE_CREATE_HINTS = Object.freeze({
  planar: '选中 1 条闭合平面曲线，创建平面面（引用曲线，改曲线后重建）；一条 undo',
  extrude: '选中 1 条闭合轮廓曲线，给方向与距离；生成 extrude-surface（profile/vector）；一条 undo',
  revolve: '选中 1 条闭合轮廓曲线，给轴与角度；生成 revolve-surface；一条 undo',
  loft: '按顺序选中 ≥2 条闭合截面曲线；生成 loft-surface（sections）；一条 undo',
  sweep: '选中 1 条开放轨道 + 1 条闭合轮廓；生成 sweep-surface（rail/profile）；一条 undo',
  patch: '按环顺序选中 4 条边界曲线；生成 patch-surface（boundaries）；一条 undo',
})

/**
 * 构造按曲线创建曲面的命令表（P238）。
 *
 * @param {object} options
 * @param {() => object} options.getGeoState 几何文档会话快照（document/selectedIds/loaded/busy）
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {Record<string, () => Promise<object>|object>} options.actions 每条 kind 的对话框入口
 */
export function createGeoSurfaceCreateCommands({
  getGeoState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const icons = createIcons()

  async function run(kind) {
    try {
      const result = await actions[kind]()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : `${SURFACE_CREATE_LABELS[kind] ?? '曲面'}创建失败。`,
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  return SURFACE_CREATE_KINDS.map((kind, index) => ({
    id: SURFACE_CREATE_COMMAND_IDS[kind],
    title: `${SURFACE_CREATE_LABELS[kind]}…`,
    tab: 'model',
    group: 'cad3d-surface-create',
    groupLabel: '创建',
    order: 430 + index,
    size: 'small',
    icon: icons[kind],
    enabled: () => surfaceCreateReadyReason(getGeoState(), kind) === null,
    disabledReason: () => surfaceCreateReadyReason(getGeoState(), kind) ?? '',
    run: () => run(kind),
    hint: SURFACE_CREATE_HINTS[kind],
  }))
}
