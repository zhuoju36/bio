/**
 * **编辑轴网**对话框（ADR-0070 之后的第一等轴线对象）：选一条轴线 → 按曲线
 * 种类编辑名称 / 可见性 / 曲线参数 → 保存或删除。
 *
 * 与「导入轴网」同一套形态：DOM 由本模块搭（宿主只给 `openDialogShell` 的
 * 壳），样式经 `api.injectStylesOnce` 注入 token，不 import bio-ui、不新增
 * `.css` 文件。
 *
 * ## 为什么不自己算几何写文档
 *
 * 唯一写入口是服务端轴线端点：
 *
 * ```
 * GET    /api/struct/axes
 * PATCH  /api/struct/axes/:id    { name?, curve?, visible? }   一条 undo
 * DELETE /api/struct/axes/:id                                   一条 undo
 * ```
 *
 * 前端只做"曲线 ↔ 表单值"的换算、本地校验与字段 diff（只发改动字段）；
 * 曲线合法性、名称规则、id 是否存在仍由服务端 `validateAxes` 判定。失败时
 * 显示**服务端原文**（`error.message` + issues + hints）且不关窗，用户改完
 * 可直接重试。
 *
 * ## 度 / 弧度
 *
 * 文档里 `arc.startAngle` / `endAngle` 与椭圆的 `xAxis` 都是**弧度**；界面
 * 一律用**度**（工程习惯）。换算只发生在 `curveToForm` / `formToPatch`，
 * 注释见 `radToDeg` / `degToRad`。
 *
 * ## 支持的曲线（本轮）
 *
 * | kind | 可编辑 | 说明 |
 * |---|---|---|
 * | `line` | 起点 / 终点 | 米 |
 * | `arc` | 圆心 / 半径 / 起止角 | 法向只读（保存时原样保留） |
 * | `polyline` | 顶点 / 闭合 | ≥ 2 点，每行 `x, y, z` |
 * | `ellipse` | 中心 / 长半轴 / 短半轴 / 绕法向旋转 | 法向只读；起止角保留 |
 * | `nurbs-curve` / `polycurve` | **只读参数表** | 由 `axes-curve-view.js` 折成摘要；不拖点、不改参数 |
 *
 * 只读视图的字段判据与截断口径在 `axes-curve-view.js`（纯函数、可单测）；本
 * 文件只负责把描述对象渲染成 DOM。`describeCurve` 报错时退回只读 JSON +
 * 解析原因，窗口不会因此打不开。
 *
 * 重建曲线时一律 `{ ...原曲线, 改动字段 }`：`parameterization` / `xAxis` /
 * `weights` 等本轮没有表单的字段不会被悄悄丢掉；没有改动的几何字段也**不会**
 * 被重写（避免 `radToDeg` 往返的浮点尾巴）。
 *
 * ## 为什么 Ribbon「轴网」组命令工厂也在这个文件
 *
 * `index.js` 的 import 图里有 `three` 与浏览器绝对路径 `/vendor/jsm/…`，
 * `node --test` 无法 import 它；把纯描述符工厂放在这里，`ribbon-axes.test.js`
 * 才能在 Node 里钉住按钮的 id / tab / group / order / enabled 与 run 行为。
 * `index.js` 只负责把它接到 `api.registerRibbonCommand` 与真正的命令服务上。
 */

import { t } from './i18n.js'
import { serverMessageOf } from './axes-import-dialog.js'
import {
  AXES_CURVE_VIEW_LABELS,
  describeCurve,
  describeCurveSegment,
} from './axes-curve-view.js'

/** 平台对话框 id（同一时刻只开一个）。 */
export const AXES_EDIT_DIALOG_ID = 'struct.axes.edit'

/**
 * 曲线种类 → 词条 key。
 *
 * 只做**映射**不存中文：语言切换后 `axisKindLabel()` 现取 `t()`，列表与
 * 表单不会停在启动语言。
 */
export const AXES_EDIT_KIND_LABELS = Object.freeze({
  line: 'struct.axesEdit.kind.line',
  arc: 'struct.axesEdit.kind.arc',
  polyline: 'struct.axesEdit.kind.polyline',
  ellipse: 'struct.axesEdit.kind.ellipse',
  'nurbs-curve': 'struct.axesEdit.kind.nurbs-curve',
  polycurve: 'struct.axesEdit.kind.polycurve',
})

/** 本轮**不支持参数编辑**的曲线种类：只读参数表（坏数据退回 JSON），不伪造输入框。 */
export const AXES_EDIT_READONLY_KINDS = Object.freeze(['nurbs-curve', 'polycurve'])

/** 本轮支持参数编辑的曲线种类。 */
export const AXES_EDIT_EDITABLE_KINDS = Object.freeze(['line', 'arc', 'polyline', 'ellipse'])

/** 曲线种类显示名；未知种类原样返回（不吞掉服务端数据）。 */
export function axisKindLabel(kind) {
  const key = AXES_EDIT_KIND_LABELS[kind]
  return key === undefined ? String(kind ?? '') : t(key)
}

/** 是否为只读曲线（NURBS / 复合曲线）。 */
export function isReadonlyKind(kind) {
  return AXES_EDIT_READONLY_KINDS.includes(kind)
}

/* ─────────────────────────── 纯函数：数值 / 坐标 ─────────────────────────── */

/** 弧度 → 度（界面展示用）。 */
export function radToDeg(radians) {
  return (Number(radians) * 180) / Math.PI
}

/** 度 → 弧度（写文档用）。 */
export function degToRad(degrees) {
  return (Number(degrees) * Math.PI) / 180
}

/**
 * 数值 → 输入框字符串：最多 9 位小数、去掉浮点尾巴（`0.30000000000000004`
 * → `0.3`），`-0` 写成 `0`。
 */
export function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  if (value === 0) return '0'
  const rounded = Number(value.toFixed(9))
  return String(rounded)
}

/** 三维点 → `x, y, z`（输入框格式）。 */
export function formatPoint(point) {
  if (!Array.isArray(point) || point.length < 3) return ''
  return `${formatNumber(point[0])}, ${formatNumber(point[1])}, ${formatNumber(point[2])}`
}

/** 文本数组 → 多行顶点文本（一行一个点）。 */
export function formatVertices(vertices) {
  if (!Array.isArray(vertices)) return ''
  return vertices.map((point) => formatPoint(point)).join('\n')
}

/** 解析单个有限数字；空串 / 非数 / `NaN` 都拒绝。 */
export function parseNumberText(text, label = t('struct.axesEdit.numberLabel')) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed === '') {
    return { ok: false, message: t('struct.axesEdit.invalidNumber', { label }) }
  }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) {
    return { ok: false, message: t('struct.axesEdit.invalidNumber', { label }) }
  }
  return { ok: true, value }
}

/**
 * 解析 `x, y, z`（逗号分隔；也容忍空格分隔，方便从别处粘贴）。
 *
 * @param {string} text
 * @param {string} [label]
 * @returns {{ok:true, value:number[]} | {ok:false, message:string}}
 */
export function parseVec3Text(text, label = t('struct.axesEdit.pointLabel')) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  const parts = trimmed === '' ? [] : trimmed.split(/[,，\s]+/u).filter((part) => part !== '')
  if (parts.length !== 3) {
    return { ok: false, message: t('struct.axesEdit.invalidPoint', { label }) }
  }
  const value = []
  for (const part of parts) {
    const parsed = Number(part)
    if (!Number.isFinite(parsed)) {
      return { ok: false, message: t('struct.axesEdit.invalidPoint', { label }) }
    }
    value.push(parsed)
  }
  return { ok: true, value }
}

/**
 * 解析多行顶点（每行 `x, y, z`）。空行忽略；不要求 ≥2（由调用方给出面向
 * 字段的错误文案）。
 *
 * @param {string} text
 * @returns {{ok:true, value:number[][]} | {ok:false, message:string}}
 */
export function parseVerticesText(text) {
  const source = typeof text === 'string' ? text : ''
  const lines = source.split('\n')
  const vertices = []
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const parsed = parseVec3Text(trimmed, t('struct.axesEdit.vertexLabel', { line: index + 1 }))
    if (!parsed.ok) {
      return {
        ok: false,
        message: t('struct.axesEdit.invalidVertex', { line: index + 1 }),
      }
    }
    vertices.push(parsed.value)
  }
  return { ok: true, value: vertices }
}

/* ─────────────────────── 纯函数：曲线 ↔ 表单值 ─────────────────────── */

function normalizeVector(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const x = Number(value[0])
  const y = Number(value[1])
  const z = Number(value[2])
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  const length = Math.hypot(x, y, z)
  if (!(length > 0)) return null
  return [x / length, y / length, z / length]
}

function dot(left, right) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

function cross(left, right) {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ]
}

/**
 * 平面基（与 `curveToForm` / `formToPatch` 共用）。
 *
 * `normal = [0,0,1]` 时固定得到 `u=[1,0,0]`、`v=[0,1,0]`——这是用户在
 * XY 平面画椭圆/圆弧时"角度 0 指向 +X"的直觉口径。其它法向用确定性兜底，
 * 保证"读出的角度 ↔ 写回的 xAxis"在同一套基里闭合。
 */
function planeBasis(normal) {
  const n = normalizeVector(normal) ?? [0, 0, 1]
  const helper = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const projection = dot(helper, n)
  const rawU = [helper[0] - n[0] * projection, helper[1] - n[1] * projection, helper[2] - n[2] * projection]
  const u = normalizeVector(rawU) ?? [1, 0, 0]
  const v = cross(n, u)
  return { u, v }
}

/** 椭圆 `xAxis` 绕法向的旋转角（弧度）。 */
export function ellipseRotationRadians(curve) {
  const xAxis = normalizeVector(curve?.xAxis)
  if (xAxis === null) return 0
  const { u, v } = planeBasis(curve?.normal)
  return Math.atan2(dot(xAxis, v), dot(xAxis, u))
}

/** 旋转角（度）→ 平面内 `xAxis`（保存椭圆用）。 */
export function rotationXAxis(normal, degrees) {
  const { u, v } = planeBasis(normal)
  const radians = degToRad(degrees)
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return [
    u[0] * cos + v[0] * sin,
    u[1] * cos + v[1] * sin,
    u[2] * cos + v[2] * sin,
  ]
}

/**
 * 曲线 → 表单值（输入框字符串）。
 *
 * 返回值同时是"保存时判断字段有没有改动"的基线：`formToPatch` 把当前表单
 * 与它逐字段比较，只把**真的变了**的字段写进 PATCH。
 *
 * @param {object} axis `{ id, name?, curve, visible? }`
 * @returns {object}
 */
export function curveToForm(axis) {
  const curve = axis !== null && typeof axis === 'object' ? axis.curve : null
  const kind = curve !== null && typeof curve === 'object' && typeof curve.kind === 'string'
    ? curve.kind
    : ''
  const form = {
    kind,
    name: axis !== null && typeof axis === 'object' && typeof axis.name === 'string' ? axis.name : '',
    visible: axis === null || typeof axis !== 'object' ? true : axis.visible !== false,
  }
  if (curve === null || typeof curve !== 'object') {
    form.readonly = true
    form.json = ''
    return form
  }
  if (kind === 'line') {
    form.start = formatPoint(curve.start)
    form.end = formatPoint(curve.end)
  } else if (kind === 'arc') {
    form.center = formatPoint(curve.center)
    form.radius = formatNumber(curve.radius)
    form.startAngle = formatNumber(radToDeg(curve.startAngle))
    form.endAngle = formatNumber(radToDeg(curve.endAngle))
    form.normal = normalizeVector(curve.normal) ?? [0, 0, 1]
  } else if (kind === 'polyline') {
    form.vertices = formatVertices(curve.vertices)
    form.closed = curve.closed === true
  } else if (kind === 'ellipse') {
    form.center = formatPoint(curve.center)
    form.majorRadius = formatNumber(curve.majorRadius)
    form.minorRadius = formatNumber(curve.minorRadius)
    form.rotation = formatNumber(radToDeg(ellipseRotationRadians(curve)))
    form.normal = normalizeVector(curve.normal) ?? [0, 0, 1]
  } else {
    form.readonly = true
    form.json = JSON.stringify(curve, null, 2)
  }
  return form
}

/** 逐字段比较：输入框格式不同（`0,0,0` vs `0, 0, 0`）不算改动。 */
function sameFormValue(left, right) {
  return formatFormValue(left) === formatFormValue(right)
}

function formatFormValue(value) {
  if (typeof value === 'number') return formatNumber(value)
  if (Array.isArray(value)) return value.map(formatFormValue).join(', ')
  return String(value ?? '')
}

/**
 * 当前表单 → PATCH 补丁（**只含改动字段**）。
 *
 * 纯函数、无 DOM：单测直接喂 `curveToForm(axis)` 的返回值再改几个字段即可。
 * 返回 `{ ok:true, patch, changed }` 或 `{ ok:false, message }`（本地校验
 * 失败，调用方就地显示、不发请求）。`changed=false` 表示没有任何字段改动，
 * 调用方不应发空补丁（服务端会以 `axis-patch-empty` 拒绝且白占一次撤销步）。
 *
 * @param {object} axis 文档里的轴线（原始值）
 * @param {object} form `curveToForm` 形状的表单值
 * @returns {{ok:true, patch:object, changed:boolean} | {ok:false, message:string}}
 */
export function formToPatch(axis, form) {
  if (axis === null || typeof axis !== 'object' || axis.curve === null || typeof axis.curve !== 'object') {
    return { ok: false, message: t('struct.axesEdit.noAxis') }
  }
  const curve = axis.curve
  const kind = typeof curve.kind === 'string' ? curve.kind : ''
  const initial = curveToForm(axis)
  const source = form !== null && typeof form === 'object' ? form : {}
  const patch = {}

  const name = typeof source.name === 'string' ? source.name : initial.name
  if (name !== initial.name) patch.name = name
  const visible = typeof source.visible === 'boolean' ? source.visible : initial.visible
  if (visible !== initial.visible) patch.visible = visible

  if (isReadonlyKind(kind) || !AXES_EDIT_EDITABLE_KINDS.includes(kind)) {
    return { ok: true, patch, changed: Object.keys(patch).length > 0 }
  }

  const next = { ...curve }
  let curveChanged = false
  /** 改动判定 + 记录：返回 true 表示该字段真的变了。 */
  const changed = (field, value) => {
    if (sameFormValue(value, initial[field])) return false
    curveChanged = true
    return true
  }

  if (kind === 'line') {
    const start = parseVec3Text(source.start, t('struct.axesEdit.start'))
    if (!start.ok) return start
    const end = parseVec3Text(source.end, t('struct.axesEdit.end'))
    if (!end.ok) return end
    if (changed('start', formatPoint(start.value))) next.start = start.value
    if (changed('end', formatPoint(end.value))) next.end = end.value
  } else if (kind === 'arc') {
    const center = parseVec3Text(source.center, t('struct.axesEdit.center'))
    if (!center.ok) return center
    const radius = parseNumberText(source.radius, t('struct.axesEdit.radius'))
    if (!radius.ok) return radius
    if (!(radius.value > 0)) {
      return { ok: false, message: t('struct.axesEdit.radiusPositive') }
    }
    const startAngle = parseNumberText(source.startAngle, t('struct.axesEdit.startAngle'))
    if (!startAngle.ok) return startAngle
    const endAngle = parseNumberText(source.endAngle, t('struct.axesEdit.endAngle'))
    if (!endAngle.ok) return endAngle
    if (changed('center', formatPoint(center.value))) next.center = center.value
    if (changed('radius', radius.value)) next.radius = radius.value
    if (changed('startAngle', startAngle.value)) next.startAngle = degToRad(startAngle.value)
    if (changed('endAngle', endAngle.value)) next.endAngle = degToRad(endAngle.value)
  } else if (kind === 'polyline') {
    const vertices = parseVerticesText(source.vertices)
    if (!vertices.ok) return vertices
    if (vertices.value.length < 2) {
      return { ok: false, message: t('struct.axesEdit.polylineMinPoints') }
    }
    const closed = source.closed === true
    if (changed('vertices', formatVertices(vertices.value))) next.vertices = vertices.value
    if (changed('closed', closed)) next.closed = closed
  } else if (kind === 'ellipse') {
    const center = parseVec3Text(source.center, t('struct.axesEdit.center'))
    if (!center.ok) return center
    const major = parseNumberText(source.majorRadius, t('struct.axesEdit.majorRadius'))
    if (!major.ok) return major
    const minor = parseNumberText(source.minorRadius, t('struct.axesEdit.minorRadius'))
    if (!minor.ok) return minor
    if (!(major.value > 0) || !(minor.value > 0)) {
      return { ok: false, message: t('struct.axesEdit.ellipseRadiusPositive') }
    }
    if (major.value < minor.value) {
      return { ok: false, message: t('struct.axesEdit.ellipseRadii') }
    }
    const rotation = parseNumberText(source.rotation, t('struct.axesEdit.rotation'))
    if (!rotation.ok) return rotation
    if (changed('center', formatPoint(center.value))) next.center = center.value
    if (changed('majorRadius', major.value)) next.majorRadius = major.value
    if (changed('minorRadius', minor.value)) next.minorRadius = minor.value
    // 只在旋转角真的变了时才重写 xAxis：否则读出的角度再来回换算会动到
    // 用户没碰的几何（尤其是导入进来的、xAxis 不是整单位向量的椭圆）。
    if (changed('rotation', rotation.value)) {
      next.xAxis = rotationXAxis(curve.normal, rotation.value)
    }
  }

  if (curveChanged) patch.curve = next
  return { ok: true, patch, changed: Object.keys(patch).length > 0 }
}

/* ─────────────────────────── HTTP 薄封装 ─────────────────────────── */

/** 坏 JSON 也给出可读正文，不抛。 */
async function readJsonResponse(response) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let body = null
  try {
    body = text.trim() === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { body, text }
}

function fetchOf(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null
}

/** `GET /api/struct/axes`：读轴线列表。 */
export async function requestAxesList(fetchImpl) {
  const impl = fetchOf(fetchImpl)
  if (impl === null) return { ok: false, message: t('struct.axesEdit.noFetch') }
  let response
  try {
    response = await impl('/api/struct/axes', { headers: { accept: 'application/json' } })
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: serverMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/** `PATCH /api/struct/axes/:id`：只发改动字段（一条 undo）。 */
export async function requestAxisPatch(id, patch, fetchImpl) {
  const impl = fetchOf(fetchImpl)
  if (impl === null) return { ok: false, message: t('struct.axesEdit.noFetch') }
  let response
  try {
    response = await impl(`/api/struct/axes/${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(patch ?? {}),
    })
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: serverMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/** `DELETE /api/struct/axes/:id`：删一条（一条 undo，不级联构件 / 节点）。 */
export async function requestAxisDelete(id, fetchImpl) {
  const impl = fetchOf(fetchImpl)
  if (impl === null) return { ok: false, message: t('struct.axesEdit.noFetch') }
  let response
  try {
    response = await impl(`/api/struct/axes/${encodeURIComponent(String(id))}`, {
      method: 'DELETE',
      headers: { accept: 'application/json' },
    })
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  const { body, text } = await readJsonResponse(response)
  if (response.ok !== true || body?.ok !== true) {
    return { ok: false, message: serverMessageOf(body, text, response.status) }
  }
  return { ok: true, body }
}

/* ─────────────────────────── 对话框样式（token） ─────────────────────────── */

export const AXES_EDIT_STYLES = `
.bio-axes-edit {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--bio-space-3) 14px;
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1.5 system-ui, sans-serif;
}
.bio-axes-edit-columns {
  display: grid;
  grid-template-columns: minmax(180px, 240px) minmax(0, 1fr);
  gap: var(--bio-space-4);
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}
.bio-axes-edit-side {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
}
.bio-axes-edit-list-title,
.bio-axes-edit-status,
.bio-axes-edit-hint,
.bio-axes-edit-empty {
  margin: 0;
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}
.bio-axes-edit-list-title { color: var(--bio-text-dim); }
.bio-axes-edit-status { color: var(--bio-text-dim); }
.bio-axes-edit-status[data-tone='error'] { color: var(--bio-error); }
.bio-axes-edit-status[data-tone='warn'] { color: var(--bio-warn); }
.bio-axes-edit-hint { color: var(--bio-text-dim); }
.bio-axes-edit-empty { color: var(--bio-text-dim); white-space: pre-line; }
.bio-axes-edit-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow: auto;
  min-height: 0;
}
.bio-axes-edit-item {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  text-align: left;
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  cursor: pointer;
}
.bio-axes-edit-item:hover { background: var(--bio-hover); }
.bio-axes-edit-item.is-active {
  border-color: var(--bio-accent);
  background: var(--bio-sel);
}
.bio-axes-edit-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
}
.bio-axes-edit-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.bio-axes-edit-label {
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-axes-edit-row input[type='text'],
.bio-axes-edit-row textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 4px 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
}
.bio-axes-edit-row textarea { resize: vertical; }
.bio-axes-edit-check {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-axes-edit-readonly {
  margin: 0;
  padding: var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-control-bg);
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 ui-monospace, monospace;
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.bio-axes-edit-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  margin: 0;
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}
.bio-axes-edit-summary span { white-space: nowrap; }
.bio-axes-edit-truncated {
  margin: 0;
  color: var(--bio-warn);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
}
.bio-axes-edit-table-wrap {
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.bio-axes-edit-table {
  width: 100%;
  border-collapse: collapse;
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.4 ui-monospace, monospace;
}
.bio-axes-edit-table th,
.bio-axes-edit-table td {
  padding: 3px 8px;
  border-bottom: 1px solid var(--bio-line);
  text-align: right;
  white-space: nowrap;
}
.bio-axes-edit-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bio-control-bg);
  color: var(--bio-text-dim);
  font-weight: 500;
}
.bio-axes-edit-table th:first-child,
.bio-axes-edit-table td:first-child {
  color: var(--bio-text-dim);
  text-align: left;
}
.bio-axes-edit-table tr:last-child td { border-bottom: none; }
.bio-axes-edit-segments {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.bio-axes-edit-segment {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.bio-axes-edit-segment-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bio-space-2);
  min-width: 0;
}
.bio-axes-edit-segment-label {
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.45 system-ui, sans-serif;
  overflow-wrap: anywhere;
}
.bio-axes-edit-segment-button {
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: transparent;
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
  cursor: pointer;
}
.bio-axes-edit-segment-button:hover { background: var(--bio-hover); }
.bio-axes-edit [hidden] { display: none !important; }
`

/* ─────────────────────────── DOM 小工具 ─────────────────────────── */

function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className !== undefined) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function inputOf(doc, role, value) {
  const node = doc.createElement('input')
  node.type = 'text'
  node.dataset.role = role
  node.value = value ?? ''
  return node
}

function checkOf(doc, role, checked) {
  const node = doc.createElement('input')
  node.type = 'checkbox'
  node.dataset.role = role
  node.checked = checked === true
  return node
}

function rowOf(doc, labelText, control, hintText) {
  const row = element(doc, 'label', 'bio-axes-edit-row')
  row.append(element(doc, 'span', 'bio-axes-edit-label', labelText), control)
  if (typeof hintText === 'string' && hintText !== '') {
    row.append(element(doc, 'span', 'bio-axes-edit-hint', hintText))
  }
  return row
}

/** 列表一行文字：`#id · 名称 · 种类 · 可见性`。 */
function axisItemText(axis) {
  const name = typeof axis?.name === 'string' && axis.name.trim() !== ''
    ? axis.name.trim()
    : t('struct.axesEdit.unnamed')
  return t('struct.axesEdit.item', {
    id: axis?.id ?? '?',
    name,
    kind: axisKindLabel(axis?.curve?.kind),
    visibility: axis?.visible === false ? t('struct.axesEdit.hidden') : t('struct.axesEdit.shown'),
  })
}

/* ─────────────────────────── 对话框 ─────────────────────────── */

/**
 * 打开「编辑轴网」对话框。
 *
 * @param {object} api 客户端插件 facade（`openDialogShell` / `openDialog` 必需）
 * @param {{
 *   store?: object | null,
 *   notify?: (message: string, tone?: string) => void,
 *   fetchImpl?: typeof fetch,
 *   refresh?: (() => Promise<unknown> | unknown) | null,
 *   confirm?: ((options: object) => Promise<boolean>) | null,
 * }} [options]
 * @returns {object | null} 对话框句柄；宿主没有对话框能力时 `null`
 */
export function openAxesEditDialog(api, options = {}) {
  const canOpenShell = typeof api?.openDialogShell === 'function'
  const canOpenLegacy = typeof api?.openDialog === 'function'
  if (!canOpenShell && !canOpenLegacy) return null
  const source = options !== null && typeof options === 'object' ? options : {}
  const notify =
    typeof source.notify === 'function'
      ? source.notify
      : (message, tone) => api?.notify?.(message, tone)
  const fetchImpl = fetchOf(source.fetchImpl)
  const refresh =
    typeof source.refresh === 'function'
      ? source.refresh
      : source.store !== null && typeof source.store === 'object' &&
          typeof source.store.refreshDocument === 'function'
        ? () => source.store.refreshDocument()
        : null
  const confirm =
    typeof source.confirm === 'function'
      ? source.confirm
      : typeof api?.ui?.confirm === 'function'
        ? (dialogOptions) => api.ui.confirm(dialogOptions)
        : null

  const handle = canOpenShell
    ? api.openDialogShell({
        id: AXES_EDIT_DIALOG_ID,
        title: t('struct.axesEdit.title'),
        description: t('struct.axesEdit.description'),
        size: 'large',
      })
    : api.openDialog({
        id: AXES_EDIT_DIALOG_ID,
        title: t('struct.axesEdit.title'),
        width: 820,
        height: 640,
      })
  const doc = handle?.body?.ownerDocument ?? handle?.root?.ownerDocument
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return handle

  const state = {
    axes: [],
    selectedId: null,
    controls: null,
    busy: false,
    /** polycurve 已展开的段序号（切换轴线时清空）。 */
    expandedSegments: new Set(),
  }

  const root = element(doc, 'div', 'bio-axes-edit')
  const columns = element(doc, 'div', 'bio-axes-edit-columns')
  const side = element(doc, 'div', 'bio-axes-edit-side')
  const listTitle = element(doc, 'p', 'bio-axes-edit-list-title', '')
  listTitle.dataset.role = 'list-title'
  const list = element(doc, 'div', 'bio-axes-edit-list')
  list.dataset.role = 'axis-list'
  side.append(listTitle, list)
  const form = element(doc, 'div', 'bio-axes-edit-form')
  form.dataset.role = 'form'
  columns.append(side, form)
  const status = element(doc, 'p', 'bio-axes-edit-status')
  status.dataset.role = 'status'
  status.dataset.tone = ''
  root.append(columns, status)
  handle.body.append(root)

  const setStatus = (message, tone) => {
    status.textContent = message ?? ''
    status.dataset.tone = tone ?? ''
  }
  const setError = (message) => {
    if (typeof handle.setError === 'function') handle.setError(message ?? null)
  }
  const setBusy = (busy) => {
    state.busy = busy === true
    if (typeof handle.setBusy === 'function') {
      handle.setBusy(busy, busy === true ? t('struct.axesEdit.saving') : undefined)
    }
  }

  /** 当前选中的轴线（没有选中 → null）。 */
  const currentAxis = () =>
    state.axes.find((axis) => axis.id === state.selectedId) ?? null

  const updateButtons = () => {
    const enabled = currentAxis() !== null && state.busy !== true
    deleteButton.disabled = !enabled
    saveButton.disabled = !enabled
  }

  /* ── 左侧列表 ─────────────────────────────────────────────── */

  const renderList = () => {
    list.replaceChildren()
    listTitle.textContent = t('struct.axesEdit.listTitle', { count: state.axes.length })
    if (state.axes.length === 0) {
      list.append(
        element(doc, 'p', 'bio-axes-edit-empty', t('struct.axesEdit.empty')),
      )
      return
    }
    for (const axis of state.axes) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className =
        axis.id === state.selectedId ? 'bio-axes-edit-item is-active' : 'bio-axes-edit-item'
      button.dataset.axisId = String(axis.id)
      button.textContent = axisItemText(axis)
      button.addEventListener('click', () => {
        if (state.busy) return
        selectAxis(axis.id)
      })
      list.append(button)
    }
  }

  /* ── 右侧表单 ─────────────────────────────────────────────── */

  const addInput = (labelText, role, value, hintText) => {
    const input = inputOf(doc, role, value)
    form.append(rowOf(doc, labelText, input, hintText))
    return input
  }

  const addCheck = (labelText, role, checked) => {
    const check = checkOf(doc, role, checked)
    const label = element(doc, 'label', 'bio-axes-edit-check')
    label.append(check, element(doc, 'span', undefined, labelText))
    form.append(label)
    return check
  }

  /* ── 只读参数视图（NURBS / polycurve） ──────────────────────── */

  /** 一行 `序号 | x | y | z | w` 的只读表；w 列始终存在（无权重显示 —）。 */
  const appendControlPointTable = (host, described) => {
    const wrap = element(doc, 'div', 'bio-axes-edit-table-wrap')
    const table = doc.createElement('table')
    table.className = 'bio-axes-edit-table'
    table.dataset.role = 'curve-control-point-table'
    const headRow = doc.createElement('tr')
    for (const label of [
      AXES_CURVE_VIEW_LABELS.tableIndex,
      AXES_CURVE_VIEW_LABELS.tableX,
      AXES_CURVE_VIEW_LABELS.tableY,
      AXES_CURVE_VIEW_LABELS.tableZ,
      AXES_CURVE_VIEW_LABELS.tableW,
    ]) {
      headRow.append(element(doc, 'th', undefined, label))
    }
    const thead = doc.createElement('thead')
    thead.append(headRow)
    const tbody = doc.createElement('tbody')
    for (const [index, point] of described.controlPoints.entries()) {
      const row = doc.createElement('tr')
      row.dataset.role = 'curve-control-point-row'
      row.dataset.pointIndex = String(index)
      const cells = [
        String(index + 1),
        formatNumber(point.x),
        formatNumber(point.y),
        formatNumber(point.z),
        point.w === undefined ? '—' : formatNumber(point.w),
      ]
      for (const text of cells) row.append(element(doc, 'td', undefined, text))
      tbody.append(row)
    }
    table.append(thead, tbody)
    wrap.append(table)
    host.append(wrap)
    return table
  }

  /** 截断说明（没有截断就不渲染）；role 供测试 / 真机验收定位。 */
  const appendTruncationNote = (host, text, role) => {
    if (typeof text !== 'string' || text === '') return
    const note = element(doc, 'p', 'bio-axes-edit-truncated', text)
    if (typeof role === 'string' && role !== '') note.dataset.role = role
    host.append(note)
  }

  /** 只读文本块（节点 / 权重）：`pre` + 可选截断说明。 */
  const appendReadonlyList = (host, labelText, role, text, truncatedText, truncatedRole) => {
    const pre = element(doc, 'pre', 'bio-axes-edit-readonly', text)
    pre.dataset.role = role
    host.append(rowOf(doc, labelText, pre))
    appendTruncationNote(host, truncatedText, truncatedRole)
  }

  /** 头部摘要：每项一个 span（`data-role` 供真机验收定位）。 */
  const appendSummary = (host, entries) => {
    const line = element(doc, 'p', 'bio-axes-edit-summary')
    line.dataset.role = 'curve-summary'
    for (const [role, text] of entries) {
      const span = element(doc, 'span', undefined, text)
      span.dataset.role = role
      line.append(span)
    }
    host.append(line)
  }

  const renderNurbsView = (host, described) => {
    appendSummary(host, [
      ['curve-summary-degree', `${AXES_CURVE_VIEW_LABELS.degree} ${described.degree}`],
      [
        'curve-summary-points',
        `${AXES_CURVE_VIEW_LABELS.controlPoint} ${described.controlPointCount}`,
      ],
      ['curve-summary-knots', `${AXES_CURVE_VIEW_LABELS.knot} ${described.knotCount}`],
      [
        'curve-summary-weights',
        `${AXES_CURVE_VIEW_LABELS.weight} ${
          described.hasWeights ? described.weightCount : AXES_CURVE_VIEW_LABELS.none
        }`,
      ],
      [
        'curve-summary-periodic',
        `${AXES_CURVE_VIEW_LABELS.periodic} ${
          described.periodic ? AXES_CURVE_VIEW_LABELS.yes : AXES_CURVE_VIEW_LABELS.no
        }`,
      ],
      [
        'curve-summary-closed',
        `${AXES_CURVE_VIEW_LABELS.closed} ${
          described.closed ? AXES_CURVE_VIEW_LABELS.yes : AXES_CURVE_VIEW_LABELS.no
        }`,
      ],
    ])
    appendControlPointTable(host, described)
    appendTruncationNote(
      host,
      described.controlPointsTruncated
        ? AXES_CURVE_VIEW_LABELS.pointsTruncated(
            described.shownControlPointCount,
            described.controlPointCount,
          )
        : '',
      'curve-points-truncated',
    )
    appendReadonlyList(
      host,
      AXES_CURVE_VIEW_LABELS.knotsBlock,
      'curve-knots',
      described.knots.map((knot) => formatNumber(knot)).join(', '),
      described.knotsTruncated
        ? AXES_CURVE_VIEW_LABELS.knotsTruncated(described.shownKnotCount, described.knotCount)
        : '',
      'curve-knots-truncated',
    )
    appendReadonlyList(
      host,
      AXES_CURVE_VIEW_LABELS.weightsBlock,
      'curve-weights',
      described.hasWeights
        ? described.weights.map((weight) => formatNumber(weight)).join(', ')
        : AXES_CURVE_VIEW_LABELS.noWeights,
      described.weightsTruncated === true
        ? AXES_CURVE_VIEW_LABELS.weightsTruncated(
            described.shownWeightCount,
            described.weightCount,
          )
        : '',
      'curve-weights-truncated',
    )
  }

  /** 复合曲线：段列表；展开时现算该段详情（不缓存、不写文档）。 */
  const renderPolycurveSegments = (host, curve, described) => {
    host.replaceChildren()
    for (const segment of described.segments) {
      const card = element(doc, 'div', 'bio-axes-edit-segment')
      card.dataset.role = 'polycurve-segment'
      card.dataset.segmentIndex = String(segment.index)
      const head = element(doc, 'div', 'bio-axes-edit-segment-head')
      const parts = [
        AXES_CURVE_VIEW_LABELS.segment(segment.index),
        axisKindLabel(segment.kind),
      ]
      if (segment.degree !== null) {
        parts.push(`${AXES_CURVE_VIEW_LABELS.degree} ${segment.degree}`)
      }
      if (segment.controlPointCount !== null) {
        parts.push(`${AXES_CURVE_VIEW_LABELS.controlPoint} ${segment.controlPointCount}`)
      }
      if (Array.isArray(segment.domain)) {
        parts.push(
          t('struct.auto.2cb8624cb8', { p0: formatNumber(segment.domain[0]), p1: formatNumber(segment.domain[1]) }),
        )
      }
      const summary = element(doc, 'span', 'bio-axes-edit-segment-label', parts.join(' · '))
      summary.dataset.role = 'polycurve-segment-summary'

      const expanded = state.expandedSegments.has(segment.index)
      const button = element(
        doc,
        'button',
        'bio-axes-edit-segment-button',
        expanded ? AXES_CURVE_VIEW_LABELS.collapse : AXES_CURVE_VIEW_LABELS.expand,
      )
      button.type = 'button'
      button.dataset.role = 'polycurve-segment-expand'
      button.dataset.segmentIndex = String(segment.index)
      button.addEventListener('click', () => {
        if (state.expandedSegments.has(segment.index)) {
          state.expandedSegments.delete(segment.index)
        } else {
          state.expandedSegments.add(segment.index)
        }
        renderPolycurveSegments(host, curve, described)
      })
      head.append(summary, button)

      const detail = element(doc, 'div', 'bio-axes-edit-segment-detail')
      detail.dataset.role = 'polycurve-segment-detail'
      detail.hidden = !expanded
      if (expanded) {
        const segmentView = describeCurveSegment(curve, segment.index)
        if (segmentView.error !== undefined) {
          detail.append(
            element(
              doc,
              'p',
              'bio-axes-edit-hint',
              AXES_CURVE_VIEW_LABELS.segmentError(segmentView.error),
            ),
          )
        } else if (segmentView.kind === 'nurbs-curve') {
          appendControlPointTable(detail, segmentView)
          appendTruncationNote(
            detail,
            segmentView.controlPointsTruncated
              ? AXES_CURVE_VIEW_LABELS.pointsTruncated(
                  segmentView.shownControlPointCount,
                  segmentView.controlPointCount,
                )
              : '',
            'curve-segment-points-truncated',
          )
        } else {
          detail.append(
            element(doc, 'p', 'bio-axes-edit-hint', AXES_CURVE_VIEW_LABELS.segmentNoTable),
          )
        }
      }
      card.append(head, detail)
      host.append(card)
    }
  }

  const renderPolycurveView = (host, curve, described) => {
    appendSummary(host, [
      [
        'curve-summary-segments',
        `${AXES_CURVE_VIEW_LABELS.segmentCount} ${described.segmentCount}`,
      ],
      [
        'curve-summary-continuity',
        `${AXES_CURVE_VIEW_LABELS.continuity} ${described.continuity ?? '—'}`,
      ],
      [
        'curve-summary-closed',
        `${AXES_CURVE_VIEW_LABELS.closed} ${
          described.closed ? AXES_CURVE_VIEW_LABELS.yes : AXES_CURVE_VIEW_LABELS.no
        }`,
      ],
    ])
    const segmentsHost = element(doc, 'div', 'bio-axes-edit-segments')
    segmentsHost.dataset.role = 'polycurve-segments'
    host.append(segmentsHost)
    renderPolycurveSegments(segmentsHost, curve, described)
  }

  /** 描述失败 / 未知 kind：退回旧的只读 JSON（窗口仍可用）。 */
  const renderReadonlyFallback = (initial, error) => {
    form.append(element(doc, 'p', 'bio-axes-edit-hint', t('struct.axesEdit.readonlyHint')))
    if (typeof error === 'string' && error !== '') {
      const reason = element(
        doc,
        'p',
        'bio-axes-edit-hint',
        AXES_CURVE_VIEW_LABELS.describeFailed(error),
      )
      reason.dataset.role = 'curve-describe-error'
      form.append(reason)
    }
    const pre = element(doc, 'pre', 'bio-axes-edit-readonly', initial.json ?? '')
    pre.dataset.role = 'axis-readonly-json'
    form.append(rowOf(doc, t('struct.axesEdit.readonlyJson'), pre))
  }

  /** NURBS / polycurve：只读参数表；名称 / 可见性仍是上面的可编辑控件。 */
  const renderReadonlyCurve = (axis, initial) => {
    const described = describeCurve(axis.curve)
    if (described.error !== undefined) {
      renderReadonlyFallback(initial, described.error)
      return
    }
    const hint = element(doc, 'p', 'bio-axes-edit-hint', AXES_CURVE_VIEW_LABELS.readonlyHint)
    hint.dataset.role = 'curve-readonly-hint'
    form.append(hint)
    if (described.kind === 'nurbs-curve') renderNurbsView(form, described)
    else renderPolycurveView(form, axis.curve, described)
  }

  const renderForm = () => {
    form.replaceChildren()
    state.controls = null
    const axis = currentAxis()
    if (axis === null) {
      form.append(
        element(doc, 'p', 'bio-axes-edit-empty', t('struct.axesEdit.selectPrompt')),
      )
      updateButtons()
      return
    }
    const initial = curveToForm(axis)
    const controls = {
      name: inputOf(doc, 'axis-name', initial.name),
      visible: checkOf(doc, 'axis-visible', initial.visible),
    }
    form.append(
      rowOf(doc, t('struct.axesEdit.name'), controls.name, t('struct.axesEdit.nameHint')),
    )
    const visibleLabel = element(doc, 'label', 'bio-axes-edit-check')
    visibleLabel.append(controls.visible, element(doc, 'span', undefined, t('struct.axesEdit.visible')))
    form.append(visibleLabel)

    const kind = initial.kind
    if (isReadonlyKind(kind)) {
      renderReadonlyCurve(axis, initial)
    } else if (!AXES_EDIT_EDITABLE_KINDS.includes(kind)) {
      renderReadonlyFallback(initial, undefined)
    } else if (kind === 'line') {
      controls.start = addInput(t('struct.axesEdit.start'), 'axis-start', initial.start)
      controls.end = addInput(t('struct.axesEdit.end'), 'axis-end', initial.end)
    } else if (kind === 'arc') {
      controls.center = addInput(t('struct.axesEdit.center'), 'axis-center', initial.center)
      controls.radius = addInput(t('struct.axesEdit.radius'), 'axis-radius', initial.radius)
      controls.startAngle = addInput(
        t('struct.axesEdit.startAngle'),
        'axis-start-angle',
        initial.startAngle,
      )
      controls.endAngle = addInput(
        t('struct.axesEdit.endAngle'),
        'axis-end-angle',
        initial.endAngle,
        t('struct.axesEdit.angleHint'),
      )
      form.append(
        element(doc, 'p', 'bio-axes-edit-hint', normalHint(initial.normal)),
      )
    } else if (kind === 'polyline') {
      const vertices = doc.createElement('textarea')
      vertices.dataset.role = 'axis-vertices'
      vertices.rows = 8
      vertices.value = initial.vertices
      form.append(
        rowOf(doc, t('struct.axesEdit.vertices'), vertices, t('struct.axesEdit.verticesHint')),
      )
      controls.vertices = vertices
      controls.closed = addCheck(t('struct.axesEdit.closed'), 'axis-closed', initial.closed)
    } else if (kind === 'ellipse') {
      controls.center = addInput(t('struct.axesEdit.center'), 'axis-center', initial.center)
      controls.majorRadius = addInput(
        t('struct.axesEdit.majorRadius'),
        'axis-major-radius',
        initial.majorRadius,
      )
      controls.minorRadius = addInput(
        t('struct.axesEdit.minorRadius'),
        'axis-minor-radius',
        initial.minorRadius,
      )
      controls.rotation = addInput(
        t('struct.axesEdit.rotation'),
        'axis-rotation',
        initial.rotation,
        t('struct.axesEdit.angleHint'),
      )
      form.append(
        element(doc, 'p', 'bio-axes-edit-hint', normalHint(initial.normal)),
      )
    }
    state.controls = controls
    updateButtons()
  }

  /** 法向只读提示：XY 平面给"固定 [0,0,1]"，其它法向如实显示并说明保留。 */
  const normalHint = (normal) => {
    const value = Array.isArray(normal) ? normal : [0, 0, 1]
    const fixed =
      Math.abs(value[0]) < 1e-9 && Math.abs(value[1]) < 1e-9 && Math.abs(value[2] - 1) < 1e-9
    if (fixed) return t('struct.axesEdit.normalFixed')
    return t('struct.axesEdit.normalPreserved', {
      x: formatNumber(value[0]),
      y: formatNumber(value[1]),
      z: formatNumber(value[2]),
    })
  }

  /** 读取当前表单值（缺失的控件保留初值 → 不会被误判为改动）。 */
  const readForm = (axis) => {
    const form0 = curveToForm(axis)
    const controls = state.controls
    if (controls === null) return form0
    form0.name = controls.name.value
    form0.visible = controls.visible.checked === true
    for (const field of [
      'start',
      'end',
      'center',
      'radius',
      'startAngle',
      'endAngle',
      'vertices',
      'closed',
      'majorRadius',
      'minorRadius',
      'rotation',
    ]) {
      const control = controls[field]
      if (control === undefined) continue
      form0[field] = control.type === 'checkbox' ? control.checked === true : control.value
    }
    return form0
  }

  const selectAxis = (id) => {
    state.selectedId = id
    state.expandedSegments.clear()
    renderList()
    renderForm()
  }

  /* ── 刷新 ─────────────────────────────────────────────────── */

  const refreshDocument = async () => {
    if (refresh === null) return null
    try {
      await refresh()
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  /**
   * 读列表并保持选择。
   *
   * @param {{ selectId?: number | null, silent?: boolean }} [options]
   */
  const loadAxes = async (options = {}) => {
    if (options.silent !== true) setStatus(t('struct.axesEdit.loading'))
    const result = await requestAxesList(fetchImpl)
    if (!result.ok) {
      setStatus(t('struct.axesEdit.loadFailed', { message: result.message }), 'error')
      setError(result.message)
      return false
    }
    const axes = Array.isArray(result.body?.axes)
      ? [...result.body.axes].filter((axis) => Number.isInteger(axis?.id)).sort((a, b) => a.id - b.id)
      : []
    state.axes = axes
    const wanted = options.selectId === undefined ? state.selectedId : options.selectId
    const next = axes.find((axis) => axis.id === wanted) ?? axes[0] ?? null
    selectAxis(next === null ? null : next.id)
    setError(null)
    if (options.silent !== true) {
      setStatus(t('struct.axesEdit.loaded', { count: axes.length }))
    }
    return true
  }

  /* ── 保存 ─────────────────────────────────────────────────── */

  const isLocked = () =>
    source.store !== null && typeof source.store === 'object' && source.store.locked === true

  const save = async () => {
    if (state.busy) return
    if (isLocked()) {
      const message = t('struct.viewport.locked') ?? t('struct.auto.b4fd352191')
      setStatus(message, 'warn')
      setError(message)
      return
    }
    const axis = currentAxis()
    if (axis === null) return
    const built = formToPatch(axis, readForm(axis))
    if (!built.ok) {
      setStatus(built.message, 'error')
      setError(built.message)
      return
    }
    if (!built.changed) {
      setStatus(t('struct.axesEdit.noChanges'))
      setError(null)
      return
    }
    setBusy(true)
    updateButtons()
    setStatus(t('struct.axesEdit.saving'))
    setError(null)
    try {
      const result = await requestAxisPatch(axis.id, built.patch, fetchImpl)
      if (!result.ok) {
        setStatus(t('struct.axesEdit.saveFailed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      const refreshError = await refreshDocument()
      await loadAxes({ selectId: axis.id, silent: true })
      const message = t('struct.axesEdit.saved', { id: axis.id })
      if (refreshError === null) {
        setStatus(message)
        notify(message, 'info')
      } else {
        const warning = t('struct.axesEdit.refreshFailed', { message: refreshError })
        setStatus(`${message}；${warning}`, 'warn')
        notify(`${message}；${warning}`, 'warn')
      }
    } finally {
      setBusy(false)
      updateButtons()
    }
  }

  /* ── 删除 ─────────────────────────────────────────────────── */

  const confirmDelete = async (axis) => {
    if (confirm === null) {
      const message = t('struct.axesEdit.deleteUnavailable')
      setStatus(message, 'error')
      setError(message)
      return false
    }
    try {
      return (
        (await confirm({
          title: t('struct.axesEdit.deleteTitle'),
          message: t('struct.axesEdit.deleteMessage', { id: axis.id }),
          detail: t('struct.axesEdit.deleteDetail'),
          confirmLabel: t('struct.axesEdit.delete'),
          cancelLabel: t('dialog.cancel'),
          tone: 'danger',
          id: 'struct.axes.delete.confirm',
        })) === true
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setStatus(message, 'error')
      setError(message)
      return false
    }
  }

  const remove = async () => {
    if (state.busy) return
    if (isLocked()) {
      const message = t('struct.viewport.locked') ?? t('struct.auto.b4fd352191')
      setStatus(message, 'warn')
      setError(message)
      return
    }
    const axis = currentAxis()
    if (axis === null) return
    if (!(await confirmDelete(axis))) return
    setBusy(true)
    updateButtons()
    setStatus(t('struct.axesEdit.deleting'))
    setError(null)
    try {
      const result = await requestAxisDelete(axis.id, fetchImpl)
      if (!result.ok) {
        setStatus(t('struct.axesEdit.deleteFailed', { message: result.message }), 'error')
        setError(result.message)
        return
      }
      const refreshError = await refreshDocument()
      const remaining = state.axes.filter((item) => item.id !== axis.id)
      const nextId = remaining.length > 0 ? remaining[0].id : null
      await loadAxes({ selectId: nextId, silent: true })
      const message = t('struct.axesEdit.deleted', { id: axis.id })
      if (refreshError === null) {
        setStatus(message)
        notify(message, 'info')
      } else {
        const warning = t('struct.axesEdit.refreshFailed', { message: refreshError })
        setStatus(`${message}；${warning}`, 'warn')
        notify(`${message}；${warning}`, 'warn')
      }
    } finally {
      setBusy(false)
      updateButtons()
    }
  }

  /* ── 页脚按钮 ─────────────────────────────────────────────── */

  const deleteButton = element(doc, 'button', 'is-danger', t('struct.axesEdit.delete'))
  deleteButton.type = 'button'
  deleteButton.dataset.action = 'delete'
  deleteButton.disabled = true
  deleteButton.addEventListener('click', () => {
    void remove()
  })
  const saveButton = element(doc, 'button', 'is-primary', t('struct.axesEdit.save'))
  saveButton.type = 'button'
  saveButton.dataset.role = 'axis-save'
  saveButton.dataset.action = 'save'
  saveButton.disabled = true
  saveButton.addEventListener('click', () => {
    void save()
  })
  if (typeof handle.footer?.append === 'function') {
    handle.footer.append(deleteButton, saveButton)
  } else if (typeof handle.body?.append === 'function') {
    handle.body.append(deleteButton, saveButton)
  }
  if (typeof handle.setOnSubmit === 'function') handle.setOnSubmit(() => void save())
  if (typeof handle.focusInitial === 'function') handle.focusInitial()

  void loadAxes()
  return handle
}

/* ─────────────────────── Ribbon「轴网」组命令 ─────────────────────── */

/** 「导入轴网」图标（与其它轴网按钮同一族线条风格）。 */
export const AXES_IMPORT_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7"/></svg>'

const ICON_LINE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 20L21 4"/><circle cx="4.5" cy="18.5" r="1.2"/><circle cx="19.5" cy="5.5" r="1.2"/></svg>'

const ICON_POLYLINE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 19L9 7l5 8 7-11"/><circle cx="3" cy="19" r="1.2"/>' +
  '<circle cx="9" cy="7" r="1.2"/><circle cx="14" cy="15" r="1.2"/>' +
  '<circle cx="21" cy="4" r="1.2"/></svg>'

const ICON_ARC =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 19a9 9 0 0 1 18 0"/><circle cx="3" cy="19" r="1.2"/>' +
  '<circle cx="21" cy="19" r="1.2"/></svg>'

const ICON_EDIT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 5h9M3 12h6M3 19h4"/><path d="M13 20.5l7-7-2.5-2.5-7 7-.6 3z"/></svg>'

const ICON_DELETE =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>'

/** 「轴网」组的按钮 order：21 是上一个任务已占用的「导入轴网」。 */
export const AXES_RIBBON_ORDER = Object.freeze({
  import: 21,
  line: 22,
  polyline: 23,
  arc: 24,
  edit: 25,
  delete: 26,
})

/**
 * 构造 Ribbon「轴网」组的 6 条命令（导入 / 直线 / 折线 / 圆弧 / 编辑 / 删除）。
 *
 * 纯描述符：不注册、不执行；`index.js` 交给 `createRibbonCommandRegistrar`
 * 注册。每条 `run` 都先用 `commandAvailable()` 自检，禁用态被"绕过"直接调用
 * 时也只报告可读原因，不会假装执行。
 *
 * @param {{
 *   store?: object | null,
 *   viewport?: object | null,
 *   submitCommand?: (text: string) => (Promise<object> | object | null),
 *   openImport?: () => unknown,
 *   openEdit?: () => unknown,
 *   commandAvailable?: () => boolean,
 *   report?: (message: string, tone?: string) => void,
 * }} [options]
 * @returns {object[]}
 */
export function createAxesRibbonCommands(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const store = source.store ?? null
  const viewport = source.viewport ?? null
  const submitCommand = typeof source.submitCommand === 'function' ? source.submitCommand : null
  const openImport = typeof source.openImport === 'function' ? source.openImport : () => null
  const openEdit = typeof source.openEdit === 'function' ? source.openEdit : () => null
  const commandAvailable =
    typeof source.commandAvailable === 'function' ? source.commandAvailable : () => false
  const report = typeof source.report === 'function' ? source.report : () => {}

  const documentOpen = () => {
    try {
      return store !== null && typeof store === 'object' && store.document !== null && store.document !== undefined
    } catch {
      return false
    }
  }
  const drawing = () => {
    try {
      const state = typeof viewport?.drawState === 'function' ? viewport.drawState() : null
      if (state !== null && typeof state === 'object' && state.mode !== null) return true
      const axisState =
        typeof viewport?.axisDrawState === 'function' ? viewport.axisDrawState() : null
      return axisState !== null && typeof axisState === 'object' && axisState.active === true
    } catch {
      return false
    }
  }
  const drawingReason = () => {
    if (!commandAvailable()) return t('struct.axes.disabled.noCommandService')
    if (!documentOpen()) return t('struct.axes.disabled.noDocument')
    return t('struct.axes.disabled.drawing')
  }
  /** 「编辑轴网」不依赖命令服务：原因只可能是没有文档 / 正在绘制。 */
  const editDisabledReason = () => {
    if (!documentOpen()) return t('struct.axes.disabled.noDocument')
    return t('struct.axes.disabled.drawing')
  }

  /** 命令按钮的 run：送进命令坞，失败时把服务端 / 命令原文报出来。 */
  const runCommand = (text) => {
    if (!commandAvailable()) {
      report(t('struct.axes.disabled.noCommandService'), 'error')
      return
    }
    if (submitCommand === null) {
      report(t('struct.axes.disabled.noCommandService'), 'error')
      return
    }
    let result = null
    try {
      result = submitCommand(text)
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
      return
    }
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      result.then(
        (outcome) => {
          if (outcome !== null && typeof outcome === 'object' && outcome.ok === false) {
            report(outcome.message ?? t('struct.axes.runFailed'), 'error')
          }
        },
        (error) => report(error instanceof Error ? error.message : String(error), 'error'),
      )
      return
    }
    if (result !== null && typeof result === 'object' && result.ok === false) {
      report(result.message ?? t('struct.axes.runFailed'), 'error')
    }
  }

  const drawEnabled = () => commandAvailable() && documentOpen() && !drawing()
  const editEnabled = () => documentOpen() && !drawing()
  const deleteEnabled = () => commandAvailable() && documentOpen() && !drawing()

  return [
    {
      id: 'struct.axes.import',
      title: () => t('struct.axesImport.command'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.import,
      size: 'large',
      icon: AXES_IMPORT_ICON,
      hint: t('struct.axes.hint.import'),
      run: () => {
        openImport()
      },
    },
    {
      id: 'struct.axes.line',
      title: () => t('struct.axes.line'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.line,
      size: 'small',
      icon: ICON_LINE,
      hint: t('struct.axes.hint.line'),
      enabled: drawEnabled,
      disabledReason: drawingReason,
      run: () => runCommand('AX'),
    },
    {
      id: 'struct.axes.polyline',
      title: () => t('struct.axes.polyline'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.polyline,
      size: 'small',
      icon: ICON_POLYLINE,
      hint: t('struct.axes.hint.polyline'),
      enabled: drawEnabled,
      disabledReason: drawingReason,
      run: () => runCommand('AXP'),
    },
    {
      id: 'struct.axes.arc',
      title: () => t('struct.axes.arc'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.arc,
      size: 'small',
      icon: ICON_ARC,
      hint: t('struct.axes.hint.arc'),
      enabled: drawEnabled,
      disabledReason: drawingReason,
      run: () => runCommand('AXA'),
    },
    {
      id: 'struct.axes.edit',
      title: () => t('struct.axes.edit'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.edit,
      size: 'large',
      icon: ICON_EDIT,
      hint: t('struct.axes.hint.edit'),
      enabled: editEnabled,
      disabledReason: editDisabledReason,
      run: () => {
        openEdit()
      },
    },
    {
      id: 'struct.axes.delete',
      title: () => t('struct.axes.delete'),
      tab: 'define',
      group: 'axes',
      groupLabel: () => t('struct.group.axes'),
      order: AXES_RIBBON_ORDER.delete,
      size: 'small',
      icon: ICON_DELETE,
      hint: t('struct.axes.hint.delete'),
      enabled: deleteEnabled,
      disabledReason: drawingReason,
      run: () => runCommand('AXD'),
    },
  ]
}

