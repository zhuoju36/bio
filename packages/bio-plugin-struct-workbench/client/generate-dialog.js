/**
 * **轴网生成**对话框：参数 → 服务端预演 → 生成 → 交给工作台刷新。
 *
 * 这是用户裁决里"参数化生成 → 3D 点画"的第一入口：规则框架 90% 的模型
 * 可以由"几跨 × 几层"描述，逐根点画要上百次点击。对话框只做三件事：
 *
 *  1. **收集参数**（轴网跨度 / 层高 / 生成内容 / 缺省定义 / 楼面恒载）；
 *  2. **预演**（防抖 300 ms 请求 `POST /api/struct/preview-generate`）：
 *     数量与"将新建哪些定义"由**服务端**回答，前端不复制公式；
 *  3. **生成**（`api.structWorkbench.generate`）：成功后关闭窗口、让工作台
 *     载入新文档并刷面板/画布，底部状态栏给出统计。
 *
 * ## 为什么预览也必须走服务端
 *
 * 轴网 → 节点/构件的公式只有一份（`bio-struct-model` 的 `generate-frame.ts`）。
 * 如果前端按 spans 自己算"将生成 48 节点 / 87 构件"，生成器改一次计数口径，
 * 对话框就会预览 44、生成 48，而用户无从判断哪个是真的。所以统计与小图都
 * 来自服务端预演；前端只负责把参数摆成输入框。
 *
 * ## 校验分两层
 *
 *  - **即时本地校验**：跨度/层高 ≤ 0、首层标高非数、跨数越界、恒载 ≤ 0
 *    立刻标红并禁用「生成」。这类输入连生成器都不必调用——**但错误文案与
 *    生成器保持同一措辞**（"必须为正（米）"），避免同一个问题两套说法；
 *  - **服务端校验**：生成器对定义名不存在、板厚冲突等更深的规则给出错误，
 *    显示在底部**且不关闭窗口**——用户改完参数可以直接重试。
 *
 * ## 关闭守卫
 *
 * `onBeforeClose` 是平台提供的唯一关闭前钩子：参数已改但未生成时问一句
 * "参数未应用，确定关闭？"。确认方式用浏览器 `confirm`（不引入新依赖；
 * 测试可注入 `options.confirm`）。**生成成功后**（`applied`）不再询问，
 * 由 `handle.close()` 正常关闭——否则用户点了生成还要再点一次确认。
 */

import { canOpenDialog, openWorkbenchDialog } from './dialog-open.js'
import { t } from './i18n.js'

import { createDialogKit } from './load-editor-dialog.js'
import { resolveConfirm } from './dialog-confirm.js'
import { toSISurfaceLoad } from './units.js'

/** 缺省轴网：X 三跨 6 m、Y 两跨 5 m——任务里的示例。 */
const DEFAULT_SPANS_X = [6, 6, 6]
const DEFAULT_SPANS_Y = [5, 5]
/** 缺省层高 / 层数（3.6 m × 3 层）。 */
const DEFAULT_HEIGHTS = [3.6, 3.6, 3.6]
/** 缺省楼面恒载（kN/m²，转 N/m² 后交给生成器）。 */
const DEFAULT_FLOOR_DEAD_KN = '2.0'
/** 跨度 / 层数上限：防止误输入 99999 把对话框卡死（也为服务端挡掉巨型请求）。 */
const MAX_SPANS = 20
const MAX_STORIES = 50
/** 预演防抖：参数连续变化时不要每个按键都打一次服务端。 */
const DEFAULT_DEBOUNCE_MS = 300
const DIALOG_ID = 'struct-workbench.generate-frame'

/**
 * 轴线参照的只读数据（ADR-0070 M3）。
 *
 * 生成预览仍然只回答"这组参数会生成什么"，轴线只作为用户确认参数时的
 * **参照底图**：不参与生成、不改请求、不写文档。数据来自两条只读端点：
 *
 *  - `GET /api/struct/axes`：文档里的轴线对象（用来确认逐轴可见性）；
 *  - `GET /api/struct/state.axesGeometry`：服务端已采样好的折线（客户端
 *    不重复实现曲线采样）。
 *
 * 任一条读不到（旧宿主 / 未打开文档 / 网络失败）时没有参照层，对话框
 * 其余行为不变——参照是增强，不是生成的前置条件。
 */
const AXES_ENDPOINT = '/api/struct/axes'
const STATE_ENDPOINT = '/api/struct/state'

/** 预览里的平面区域（与世界坐标的映射边界，见 `renderPreviewSvg`）。 */
const PLAN_LEFT = 16
const PLAN_RIGHT = 264
const PLAN_TOP = 12
const PLAN_BOTTOM = 112

/** SVG `clipPath` 的 id 序号：同一文档反复打开对话框也不会撞 id。 */
let axisClipSequence = 0

/** 材料 / 截面选项（与生成器缺省定义一致；自定义名字通过 API 仍可用）。 */
const MATERIAL_OPTIONS = ['C30']
const COLUMN_SECTION_OPTIONS = ['竖向框架 400×400']
const BEAM_SECTION_OPTIONS = ['水平框架 300×600']

/** SVG 元素：真实浏览器必须用命名空间创建；测试替身没有该方法时退回 createElement。 */
function svgEl(doc, tag) {
  if (typeof doc.createElementNS === 'function') {
    return doc.createElementNS('http://www.w3.org/2000/svg', tag)
  }
  return doc.createElement(tag)
}

/** 写一个数值属性（SVG 的属性名是字符串，统一转一次）。 */
function setNumber(node, name, value) {
  node.setAttribute(name, String(value))
}

/** SVG 文本元素：必须用 SVG 命名空间创建，否则浏览器里不渲染。 */
function svgText(doc, text, className) {
  const node = svgEl(doc, 'text')
  // SVGElement.className 是 SVGAnimatedString（只读），不能像 HTML 那样赋值；
  // 统一走 setAttribute('class')。
  if (className) node.setAttribute('class', className)
  node.textContent = text
  return node
}

/** 文本输入里的数字：空串 / 非数一律 `NaN`（不把 `''` 当 0）。 */
function parseNumber(text) {
  if (typeof text !== 'string') return Number.NaN
  const trimmed = text.trim()
  if (trimmed === '') return Number.NaN
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : Number.NaN
}

/** 跨数 / 层数：只收 1..max 的整数。 */
function parseCount(text, max) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1 || value > max) return undefined
  return value
}

/** 把若干跨度 / 层高收成数字数组；坏值保留 `NaN`，交给校验统一报错。 */
function toNumbers(texts) {
  return texts.map(parseNumber)
}

/**
 * 校验参数。
 *
 * 返回 `{ errors, element }`：`element` 是第一条错误对应的输入框（用来标红），
 * `errors` 是按出现顺序的中文提示（只显示第一条，避免同时刷一屏）。
 */
function validate(state, refs) {
  const errors = []

  const countX = parseCount(state.countX, MAX_SPANS)
  if (countX === undefined) {
    errors.push({
      message: t('workbench.generate.span-count-invalid', { axis: 'X', max: MAX_SPANS }),
      element: refs.countX,
    })
  }
  const countY = parseCount(state.countY, MAX_SPANS)
  if (countY === undefined) {
    errors.push({
      message: t('workbench.generate.span-count-invalid', { axis: 'Y', max: MAX_SPANS }),
      element: refs.countY,
    })
  }
  const stories = parseCount(state.countStories, MAX_STORIES)
  if (stories === undefined) {
    errors.push({
      message: t('workbench.generate.story-count-invalid', { max: MAX_STORIES }),
      element: refs.countStories,
    })
  }

  for (const [axis, spans, inputs] of [
    ['X', state.spansX, refs.spanInputs.X],
    ['Y', state.spansY, refs.spanInputs.Y],
  ]) {
    for (const [index, value] of toNumbers(spans).entries()) {
      if (Number.isFinite(value) && value > 0) continue
      errors.push({
        message: t('workbench.generate.span-invalid', { axis, index: index + 1 }),
        element: inputs[index],
      })
    }
  }

  for (const [index, value] of toNumbers(state.heights).entries()) {
    if (Number.isFinite(value) && value > 0) continue
    errors.push({
      message: t('workbench.generate.height-invalid', { index: index + 1 }),
      element: refs.heightInputs[index],
    })
  }

  if (!Number.isFinite(parseNumber(state.baseElevation))) {
    errors.push({ message: t('workbench.generate.base-invalid'), element: refs.baseElevation })
  }

  // 恒载只在"勾了楼板 + 勾了施加恒载"时参与生成；未参与时不校验，
  // 否则用户会看到一条对本次生成毫无影响的错误。
  if (state.wantSlabs && state.applyFloorDead) {
    const floorDead = parseNumber(state.floorDeadKn)
    if (!(Number.isFinite(floorDead) && floorDead > 0)) {
      errors.push({
        message: t('workbench.generate.floor-dead-invalid'),
        element: refs.floorDead,
      })
    }
  }

  return { errors, element: errors[0]?.element }
}

/** 一个 SVG 数值：保留两位小数，避免 `98.66666666666666` 这种长尾。 */
function svgNumber(value) {
  return Number(value.toFixed(2))
}

/**
 * 轴线采样点 → SVG path 的 `d`（只取平面的 x/y；z 不参与平面图）。
 *
 * 坐标映射由调用方传入，必须与网格线**同一份** `mapX` / `mapY`：世界 y
 * 在 SVG 里向下增长（网格的既有口径），所以轴线和网格不会错位。
 * 少于两个有限点时返回空串（这条轴线不画）。
 */
function axisPathData(points, mapX, mapY) {
  if (!Array.isArray(points)) return ''
  const parts = []
  for (const point of points) {
    if (!Array.isArray(point) || point.length < 2) continue
    const x = Number(point[0])
    const y = Number(point[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    parts.push(`${parts.length === 0 ? 'M' : 'L'} ${svgNumber(mapX(x))} ${svgNumber(mapY(y))}`)
  }
  return parts.length >= 2 ? parts.join(' ') : ''
}

/**
 * 把 `axesGeometry` + `axes` 合成"要画的参照轴线"。
 *
 * 只保留**文档里可见**且采样点足够画一条线的轴线；隐藏（`visible=false`，
 * 文档字段）的轴线不画、也不计入图例。列表读不到时退回采样自带的
 * `visible`（同一份文档字段的另一种投影），不因为一个端点失败就整层消失。
 *
 * @param {{ body: any } | null} axesResult
 * @param {{ body: any } | null} stateResult
 * @returns {{ count: number, axes: { id: number, closed: boolean, points: any[] }[] }}
 */
function collectAxisReference(axesResult, stateResult) {
  const geometries = stateResult?.body?.axesGeometry
  if (!Array.isArray(geometries)) return { count: 0, axes: [] }
  const visibleById = new Map()
  const axisList = axesResult?.body?.axes
  if (Array.isArray(axisList)) {
    for (const axis of axisList) {
      if (Number.isInteger(axis?.id)) visibleById.set(axis.id, axis.visible !== false)
    }
  }
  const axes = []
  for (const geometry of geometries) {
    if (geometry === null || typeof geometry !== 'object') continue
    if (geometry.visible === false) continue
    if (visibleById.get(geometry.id) === false) continue
    if (!Array.isArray(geometry.points) || geometry.points.length < 2) continue
    axes.push({
      id: geometry.id,
      closed: geometry.closed === true,
      points: geometry.points,
    })
  }
  return { count: axes.length, axes }
}

/** 读一个 JSON 端点：坏 JSON / 非 2xx 都不抛，由调用方决定降级。 */
async function requestJson(fetchImpl, url) {
  let response
  try {
    response = await fetchImpl(url, { headers: { accept: 'application/json' } })
  } catch {
    return null
  }
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { ok: response.ok === true, body }
}

/**
 * 解析可用的 fetch：浏览器默认用全局 fetch；Node 单测没有 `location`，
 * 不拿相对 URL 去打真实网络（测试要显式注入 `fetchImpl`）。
 */
function resolveFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl
  if (typeof globalThis.fetch !== 'function') return null
  if (typeof globalThis.location === 'undefined') return null
  return globalThis.fetch.bind(globalThis)
}

/**
 * 画预览小图：轴网平面 + 各层楼面轮廓（示意）+ 可选的轴线参照。
 *
 * 只画"轴网是什么样、有几层"，不画真实截面尺寸——这是给用户确认参数的
 * 缩略图，精确几何在生成后的 3D 画布里看。坐标全部来自服务端预演
 * （`axisX` / `axisY` / `elevations`），不在这里按跨度再推一遍。
 *
 * 轴线参照是**只读叠加层**：只多画几条虚线路径，不改任何由预演决定的
 * 节点 / 构件 / 支座 / 面计数。
 *
 * @param {Element} svg
 * @param {{ axisX: readonly number[], axisY: readonly number[], elevations: readonly number[], stories: number } | null} preview
 * @param {{ count: number, axes: { id: number, closed: boolean, points: readonly (readonly number[])[] }[] } | null} [axisReference]
 */
function renderPreviewSvg(svg, preview, axisReference = null) {
  const doc = svg.ownerDocument
  svg.replaceChildren()
  svg.setAttribute('viewBox', '0 0 280 200')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', t('workbench.generate.aria-preview'))

  if (preview === null) {
    const placeholder = svgText(doc, t('workbench.generate.preview-invalid'), 'gen-svg-placeholder')
    setNumber(placeholder, 'x', 140)
    setNumber(placeholder, 'y', 100)
    placeholder.setAttribute('text-anchor', 'middle')
    svg.append(placeholder)
    return
  }

  const xs = Array.isArray(preview.axisX) ? preview.axisX : []
  const ys = Array.isArray(preview.axisY) ? preview.axisY : []
  if (xs.length < 2 || ys.length < 2) return
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = maxX - minX || 1
  const spanY = maxY - minY || 1

  // ── 平面：左 16..264，上 12..112（与 `PLAN_*` 同一份边界）──
  const left = PLAN_LEFT
  const right = PLAN_RIGHT
  const top = PLAN_TOP
  const bottom = PLAN_BOTTOM
  // 网格与轴线参照共用这一对映射：世界 x 向右、世界 y 在 SVG 里向下
  // （网格既有口径），轴线只按同一映射采样，不做第二套平面变换。
  const mapX = (value) => left + ((value - minX) / spanX) * (right - left)
  const mapY = (value) => top + ((value - minY) / spanY) * (bottom - top)

  // 颜色/描边全部走 `.gen-svg-*` 类（DIALOG_FORM_STYLES 里的 token），
  // 这里只写几何坐标：`check:styles` 的 color / inlineStyle 计数不再增长。
  const outline = svgEl(doc, 'rect')
  outline.setAttribute('class', 'gen-svg-outline')
  setNumber(outline, 'x', mapX(minX))
  setNumber(outline, 'y', mapY(minY))
  setNumber(outline, 'width', right - left)
  setNumber(outline, 'height', bottom - top)
  svg.append(outline)

  for (const x of xs) {
    const line = svgEl(doc, 'line')
    line.setAttribute('class', 'gen-svg-grid')
    setNumber(line, 'x1', mapX(x))
    setNumber(line, 'y1', top)
    setNumber(line, 'x2', mapX(x))
    setNumber(line, 'y2', bottom)
    svg.append(line)
  }
  for (const y of ys) {
    const line = svgEl(doc, 'line')
    line.setAttribute('class', 'gen-svg-grid')
    setNumber(line, 'x1', left)
    setNumber(line, 'y1', mapY(y))
    setNumber(line, 'x2', right)
    setNumber(line, 'y2', mapY(y))
    svg.append(line)
  }
  for (const x of xs) {
    for (const y of ys) {
      const dot = svgEl(doc, 'circle')
      dot.setAttribute('class', 'gen-svg-dot')
      setNumber(dot, 'cx', mapX(x))
      setNumber(dot, 'cy', mapY(y))
      setNumber(dot, 'r', 1.8)
      svg.append(dot)
    }
  }

  // ── 轴线参照（只读叠加）：虚线、低饱和；闭合曲线用 `Z` 收口 ──
  //
  // 路径只落在平面区域内：导入轴线可能超出生成轴网的跨度，不裁剪就会画到
  // 下面的立面示意图上。SVG 的 `clipPath` 是纯几何裁剪，不属于设计 token
  // 管控的"内联样式"；颜色走 `var(--bio-muted)`，不新增裸色值。
  if (axisReference !== null && Array.isArray(axisReference.axes) && axisReference.axes.length > 0) {
    axisClipSequence += 1
    const clipId = `${DIALOG_ID}-axis-clip-${axisClipSequence}`
    const defs = svgEl(doc, 'defs')
    const clip = svgEl(doc, 'clipPath')
    clip.setAttribute('id', clipId)
    const clipRect = svgEl(doc, 'rect')
    setNumber(clipRect, 'x', left)
    setNumber(clipRect, 'y', top)
    setNumber(clipRect, 'width', right - left)
    setNumber(clipRect, 'height', bottom - top)
    clip.append(clipRect)
    defs.append(clip)
    svg.append(defs)
    for (const axis of axisReference.axes) {
      const data = axisPathData(axis.points, mapX, mapY)
      if (data === '') continue
      const path = svgEl(doc, 'path')
      path.setAttribute('class', 'gen-svg-axis-reference')
      path.setAttribute('data-role', 'axis-reference')
      path.setAttribute('data-axis-id', String(axis.id))
      path.setAttribute('d', axis.closed ? `${data} Z` : data)
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', 'var(--bio-muted)')
      path.setAttribute('stroke-width', '0.9')
      path.setAttribute('stroke-dasharray', '4 3')
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      path.setAttribute('opacity', '0.55')
      path.setAttribute('clip-path', `url(#${clipId})`)
      svg.append(path)
    }
  }

  const planLabel = svgText(doc, t('workbench.generate.plan'), 'gen-svg-label')
  setNumber(planLabel, 'x', 16)
  setNumber(planLabel, 'y', 128)
  svg.append(planLabel)

  // ── 立面：每层楼面轮廓（示意），从下往上叠 ──
  const stories = Number.isInteger(preview.stories) && preview.stories > 0 ? preview.stories : 1
  const floorWidth = 150
  const floorX = (280 - floorWidth) / 2
  const step = Math.min(14, 52 / Math.max(stories, 1))
  const baseLineY = 186
  for (let index = 0; index < stories; index += 1) {
    const y = baseLineY - index * step
    const floor = svgEl(doc, 'rect')
    floor.setAttribute('class', 'gen-svg-floor')
    setNumber(floor, 'x', floorX)
    setNumber(floor, 'y', y - 3)
    setNumber(floor, 'width', floorWidth)
    setNumber(floor, 'height', 5)
    svg.append(floor)
  }
  // 两根示意柱（首层柱脚到顶层的立面轮廓）。
  for (const x of [floorX + 6, floorX + floorWidth - 6]) {
    const column = svgEl(doc, 'line')
    column.setAttribute('class', 'gen-svg-column')
    setNumber(column, 'x1', x)
    setNumber(column, 'y1', baseLineY + 2)
    setNumber(column, 'x2', x)
    setNumber(column, 'y2', baseLineY - (stories - 1) * step - 3)
    svg.append(column)
  }
  const elevationLabel = svgText(
    doc,
    t('workbench.generate.elevation', { count: stories }),
    'gen-svg-label',
  )
  setNumber(elevationLabel, 'x', 16)
  setNumber(elevationLabel, 'y', 196)
  svg.append(elevationLabel)
}

/**
 * 打开对话框。
 *
 * @param {object} api 客户端插件 facade（必须提供 `openDialog`）
 * @param {{
 *   source?: object,
 *   confirm?: (message: string) => boolean,
 *   debounceMs?: number,
 *   onGenerated?: (result: object) => void,
 *   fetchImpl?: typeof fetch,
 * }} [options] `fetchImpl` 供单测 / 嵌入式宿主注入；缺省用浏览器全局
 *   fetch（Node 测试没有 `location` 时不打相对 URL）。
 */
export function openGenerateDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.generate.no-facade'))
  }

  const source =
    options.source ??
    (typeof api.structWorkbench === 'object' && api.structWorkbench !== null
      ? api.structWorkbench
      : undefined)
  if (
    source === undefined ||
    typeof source.previewGeneration !== 'function' ||
    typeof source.generate !== 'function'
  ) {
    api.notify?.(
      t('workbench.generate.no-source'),
      'error',
    )
    return undefined
  }

  const debounceMs = Number.isFinite(options.debounceMs)
    ? Math.max(0, Number(options.debounceMs))
    : DEFAULT_DEBOUNCE_MS
  // P155：确认统一走平台消息对话框（api.ui.confirm），不再退回浏览器原生。
  const confirmFn = resolveConfirm(api, options.confirm)

  /** 可变的表单状态：输入框里是**字符串**（保留用户键入的原文，校验时才转数）。 */
  const state = {
    countX: String(DEFAULT_SPANS_X.length),
    countY: String(DEFAULT_SPANS_Y.length),
    countStories: String(DEFAULT_HEIGHTS.length),
    spansX: DEFAULT_SPANS_X.map(String),
    spansY: DEFAULT_SPANS_Y.map(String),
    heights: DEFAULT_HEIGHTS.map(String),
    baseElevation: '0.000',
    wantColumns: true,
    wantBeams: true,
    wantSlabs: false,
    wantSupports: true,
    materialName: MATERIAL_OPTIONS[0],
    columnSection: COLUMN_SECTION_OPTIONS[0],
    beamSection: BEAM_SECTION_OPTIONS[0],
    applyFloorDead: true,
    floorDeadKn: DEFAULT_FLOOR_DEAD_KN,
  }

  let applied = false
  let dirty = false
  let generating = false
  let preview = null
  let previewError = null
  let previewing = false
  let previewToken = 0
  let timer = null
  /** 轴线参照数据；`null` = 还没读到，`{count:0}` = 读了但没有可画的轴线。 */
  let axisReference = null
  /** 每次读轴线自增：关窗 / 重开时旧响应不能碰已经移除的 DOM。 */
  let axisReferenceToken = 0

  const handle = openWorkbenchDialog(api, {
    id: DIALOG_ID,
    title: t('workbench.generate.title'),
    size: 'wide',
    // 平台只支持"同步返回 false 阻止关闭"的守卫；确认用浏览器 confirm，
    // 是本仓库已有的"平台能力不新增依赖"口径。
    onBeforeClose: () => {
      if (applied || !dirty) return true
      if (confirmFn === undefined) return true
      return confirmFn(t('workbench.generate.confirm-close')) === true
    },
    onClose: () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
      // 让迟到的预演 / 轴线响应被丢弃：窗口已经关了，不该再碰已移除的 DOM。
      previewToken += 1
      axisReferenceToken += 1
    },
  })

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const refs = {}

  /* ── 骨架 ─────────────────────────────────────────────── */

  const root = kit.element('div', 'gen-root')

  const columns = kit.element('div', 'gen-columns')

  const form = kit.element('section', 'gen-form')

  const previewColumn = kit.element('section', 'gen-preview')

  const previewTitle = kit.element(
    'h3',
    'gen-preview-title',
    t('workbench.generate.preview-title'),
  )

  const svg = svgEl(doc, 'svg')
  svg.setAttribute('class', 'gen-svg')
  svg.setAttribute('width', '280')
  svg.setAttribute('height', '200')
  svg.setAttribute('viewBox', '0 0 280 200')

  const previewNote = kit.element('div', 'gen-preview-note')

  previewColumn.append(previewTitle, svg, previewNote)

  /* ── 表单字段 ─────────────────────────────────────────── */

  /**
   * 一行：标签 + 控件 + 单位。
   *
   * 走 `FormRow` 原语（横向两列）：label 的 `for`、hint 的 `aria-describedby`
   * 由原语负责关联，这里只摆控件。`gen-field` 保留旧类名供样式/验收定位。
   */
  function field(labelText, control, unitText) {
    return kit.field({
      label: labelText,
      control,
      unit: unitText,
      row: true,
      className: 'gen-field',
    })
  }

  /** 分组小标题（几何区；其余分组用 Card 原语）。 */
  function sectionTitle(text) {
    return kit.element('div', 'gen-section-title', text)
  }

  /** 复选框 + 文本（Checkbox 原语；`className` 记在原生 input 上）。 */
  function check(labelText, initial, className) {
    const handle = kit.checkbox({
      label: labelText,
      checked: initial,
      ...(className === undefined ? {} : { className }),
    })
    handle.element.className = `${handle.element.className} gen-check`.trim()
    return handle
  }

  // X / Y 跨数与跨度
  refs.countX = kit.number({ className: 'gen-count', value: state.countX })
  refs.countY = kit.number({ className: 'gen-count', value: state.countY })
  refs.countStories = kit.number({ className: 'gen-count', value: state.countStories })
  for (const input of [refs.countX, refs.countY, refs.countStories]) input.native.step = '1'

  refs.spanInputs = { X: [], Y: [] }
  refs.spanContainers = {
    X: kit.element('div', 'gen-spans'),
    Y: kit.element('div', 'gen-spans'),
  }

  refs.heightInputs = []
  refs.heightContainer = kit.element('div', 'gen-heights')

  const baseElevation = kit.number({ className: 'gen-base', value: state.baseElevation })
  baseElevation.native.step = '0.001'
  refs.baseElevation = baseElevation

  const material = kit.select({
    className: 'gen-material',
    options: MATERIAL_OPTIONS.map((value) => ({ value, label: value })),
    value: state.materialName,
  })
  const columnSection = kit.select({
    className: 'gen-column-section',
    options: COLUMN_SECTION_OPTIONS.map((value) => ({ value, label: value })),
    value: state.columnSection,
  })
  const beamSection = kit.select({
    className: 'gen-beam-section',
    options: BEAM_SECTION_OPTIONS.map((value) => ({ value, label: value })),
    value: state.beamSection,
  })

  const columnsCheck = check(t('workbench.generate.vertical-frame'), state.wantColumns, 'gen-check-input')
  const beamsCheck = check(t('workbench.generate.horizontal-frame'), state.wantBeams, 'gen-check-input')
  const slabsCheck = check(t('workbench.generate.surface'), state.wantSlabs, 'gen-check-input')
  const supportsCheck = check(t('workbench.generate.frame-base-fixed'), state.wantSupports, 'gen-check-input')
  refs.wantColumns = columnsCheck.native
  refs.wantBeams = beamsCheck.native
  refs.wantSlabs = slabsCheck.native
  refs.wantSupports = supportsCheck.native

  const applyFloorDead = check(
    t('workbench.generate.apply-floor-dead'),
    state.applyFloorDead,
    'gen-floor-dead-apply',
  )
  const floorDeadInput = kit.number({ className: 'gen-floor-dead', value: state.floorDeadKn })
  floorDeadInput.native.step = '0.1'
  refs.floorDead = floorDeadInput
  refs.applyFloorDead = applyFloorDead.native

  const checks = kit.element('div', 'gen-checks')
  checks.append(
    columnsCheck.element,
    beamsCheck.element,
    slabsCheck.element,
    supportsCheck.element,
  )

  const definitions = kit.element('div', 'gen-definitions')
  definitions.append(
    kit.element('span', 'gen-label', t('workbench.generate.material')),
    material.element,
    kit.element('span', 'gen-label', t('workbench.generate.vertical-frame')),
    columnSection.element,
    kit.element('span', 'gen-label', t('workbench.generate.horizontal-frame')),
    beamSection.element,
  )

  const loadRow = kit.element('div', 'gen-load')
  const loadUnit = kit.element('span', 'gen-unit', 'kN/m²')
  const loadHint = kit.element('span', 'gen-load-hint', t('workbench.generate.only-with-surfaces'))
  loadRow.append(applyFloorDead.element, floorDeadInput.element, loadUnit, loadHint)

  const clientHint = kit.element('div', 'gen-client-hint')

  // 跨数 / 层数变化后重建输入框（"第 N 跨"标签随长度走）。
  function rebuildSpans(axis) {
    const container = refs.spanContainers[axis]
    const spans = axis === 'X' ? state.spansX : state.spansY
    const defaults = axis === 'X' ? DEFAULT_SPANS_X[0] : DEFAULT_SPANS_Y[0]
    container.replaceChildren()
    const inputs = []
    for (let index = 0; index < spans.length; index += 1) {
      const item = kit.element('label', 'gen-span')
      item.append(
        kit.element(
          'span',
          'gen-span-label',
          t('workbench.generate.span-label', { index: index + 1 }),
        ),
      )
      const input = kit.number({
        className: 'gen-span-input',
        value: spans[index] ?? String(defaults),
      })
      input.native.step = '0.1'
      item.append(input.element, kit.element('span', 'gen-unit', 'm'))
      container.append(item)
      inputs.push(input)
    }
    refs.spanInputs[axis] = inputs
    for (const [index, input] of inputs.entries()) {
      input.native.addEventListener('input', () => {
        const spansNow = axis === 'X' ? state.spansX : state.spansY
        spansNow[index] = input.value
        touch()
      })
    }
  }

  function rebuildHeights() {
    refs.heightContainer.replaceChildren()
    const inputs = []
    for (let index = 0; index < state.heights.length; index += 1) {
      const item = kit.element('label', 'gen-height')
      item.append(
        kit.element(
          'span',
          'gen-height-label',
          t('workbench.generate.height-label', { index: index + 1 }),
        ),
      )
      const input = kit.number({
        className: 'gen-height-input',
        value: state.heights[index] ?? String(DEFAULT_HEIGHTS[0]),
      })
      input.native.step = '0.1'
      item.append(input.element, kit.element('span', 'gen-unit', 'm'))
      refs.heightContainer.append(item)
      inputs.push(input)
    }
    refs.heightInputs = inputs
    for (const [index, input] of inputs.entries()) {
      input.native.addEventListener('input', () => {
        state.heights[index] = input.value
        touch()
      })
    }
  }

  /** 把跨数输入同步成数组长度（默认新跨 6 m / 5 m）。 */
  function resizeSpans(axis) {
    const count = parseCount(axis === 'X' ? state.countX : state.countY, MAX_SPANS)
    if (count === undefined) return
    const spans = axis === 'X' ? state.spansX : state.spansY
    const fallback = axis === 'X' ? DEFAULT_SPANS_X[0] : DEFAULT_SPANS_Y[0]
    while (spans.length < count) spans.push(String(fallback))
    if (spans.length > count) spans.length = count
    rebuildSpans(axis)
  }

  function resizeHeights() {
    const count = parseCount(state.countStories, MAX_STORIES)
    if (count === undefined) return
    while (state.heights.length < count) state.heights.push(String(DEFAULT_HEIGHTS[0]))
    if (state.heights.length > count) state.heights.length = count
    rebuildHeights()
  }

  refs.countX.native.addEventListener('input', () => {
    state.countX = refs.countX.value
    resizeSpans('X')
    touch()
  })
  refs.countY.native.addEventListener('input', () => {
    state.countY = refs.countY.value
    resizeSpans('Y')
    touch()
  })
  refs.countStories.native.addEventListener('input', () => {
    state.countStories = refs.countStories.value
    resizeHeights()
    touch()
  })
  for (const input of [
    refs.wantColumns,
    refs.wantBeams,
    refs.wantSlabs,
    refs.wantSupports,
    refs.applyFloorDead,
  ]) {
    input.addEventListener('change', () => {
      state.wantColumns = refs.wantColumns.checked === true
      state.wantBeams = refs.wantBeams.checked === true
      state.wantSlabs = refs.wantSlabs.checked === true
      state.wantSupports = refs.wantSupports.checked === true
      state.applyFloorDead = refs.applyFloorDead.checked === true
      applyLoadAvailability()
      touch()
    })
  }
  material.native.addEventListener('change', () => {
    state.materialName = material.value
    touch()
  })
  columnSection.native.addEventListener('change', () => {
    state.columnSection = columnSection.value
    touch()
  })
  beamSection.native.addEventListener('change', () => {
    state.beamSection = beamSection.value
    touch()
  })
  floorDeadInput.native.addEventListener('input', () => {
    state.floorDeadKn = floorDeadInput.value
    touch()
  })
  baseElevation.native.addEventListener('input', () => {
    state.baseElevation = baseElevation.value
    touch()
  })

  /** 恒载输入只在"勾了楼板"时可用；勾着恒载时取消楼板 → 恒载一并失效。 */
  function applyLoadAvailability() {
    const enabled = state.wantSlabs === true
    floorDeadInput.setDisabled(!enabled)
    refs.applyFloorDead.disabled = !enabled
    loadHint.textContent = enabled ? '' : t('workbench.generate.only-with-surfaces')
  }

  /* ── 组装左侧表单 ─────────────────────────────────────── */

  // 分组用 Card 原语（P2c2）：标题/边框/内边距由卡片提供，不再手写分隔线。
  const contentCard = kit.card({
    title: t('workbench.generate.section-content'),
    className: 'gen-group',
  })
  contentCard.body.append(checks, loadRow)

  const defaultsCard = kit.card({
    title: t('workbench.generate.section-defaults'),
    className: 'gen-group',
  })
  defaultsCard.body.append(definitions)

  form.append(
    field(
      t('workbench.generate.span-count', { axis: 'X' }),
      refs.countX,
      t('workbench.generate.unit-span'),
    ).element,
    refs.spanContainers.X,
    field(
      t('workbench.generate.span-count', { axis: 'Y' }),
      refs.countY,
      t('workbench.generate.unit-span'),
    ).element,
    refs.spanContainers.Y,
    sectionTitle(t('workbench.generate.section-height')),
    field(
      t('workbench.generate.story-count'),
      refs.countStories,
      t('workbench.generate.unit-storey'),
    ).element,
    refs.heightContainer,
    field(t('workbench.generate.base'), refs.baseElevation, 'm').element,
    contentCard.element,
    defaultsCard.element,
    clientHint,
  )

  columns.append(form, previewColumn)
  root.append(columns)

  /* ── 统计行（对话框底部、footer 之上） ─────────────────── */

  const summary = kit.element('div', 'gen-summary')
  const summaryCounts = kit.element(
    'div',
    'gen-summary-counts',
    t('workbench.generate.previewing'),
  )
  const summaryCreates = kit.element('div', 'gen-summary-creates')
  summary.append(summaryCounts, summaryCreates)
  root.append(summary)

  handle.body.append(root)

  // P155：焦点给正文第一个输入（不是标题栏的 ✕）。几何/生成类多字段表单
  // 不绑 Enter 提交——误按一次就移动/生成，代价太大。
  handle.focusInitial?.()

  /* ── footer ───────────────────────────────────────────── */

  const footerError = kit.element('span', 'gen-footer-error')
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'gen-cancel',
    variant: 'secondary',
    size: 'sm',
    onClick: () => handle.close(),
  })
  const generateButton = kit.button({
    label: t('workbench.dialog.generate'),
    className: 'gen-generate is-primary',
    variant: 'primary',
    size: 'sm',
    onClick: () => {
      void submit()
    },
  })
  handle.footer.append(footerError, cancelButton.element, generateButton.element)

  /* ── 状态刷新 ─────────────────────────────────────────── */

  function currentValidation() {
    return validate(state, refs)
  }

  /** 清掉所有红框，再按当前校验结果标红。 */
  function paintValidation(errors) {
    const inputs = [
      refs.countX,
      refs.countY,
      refs.countStories,
      refs.baseElevation,
      refs.floorDead,
      ...refs.spanInputs.X,
      ...refs.spanInputs.Y,
      ...refs.heightInputs,
    ]
    for (const input of inputs) input.setInvalid(false)
    for (const error of errors) {
      if (error.element === undefined) continue
      // `setInvalid` 同时写 aria-invalid 与 is-invalid 类；不再往行内写 borderColor。
      error.element.setInvalid(true)
    }
    clientHint.textContent = errors[0]?.message ?? ''
  }

  /** 生成按钮的可用性：本地校验 + 预演状态 + 是否正在提交。 */
  function refreshGenerateButton(errors) {
    const blocked = generating || previewing || previewError !== null || errors.length > 0
    generateButton.setDisabled(blocked)
    generateButton.setLabel(
      generating ? t('workbench.generate.generating') : t('workbench.dialog.generate'),
    )
  }

  /** 预览注脚：在有预演结果时追加只读参照图例（0 条轴线不显示）。 */
  function noteWithAxisReference(text) {
    if (preview === null) return text
    const count = axisReference?.count ?? 0
    if (count <= 0) return text
    return `${text} · ${t('workbench.generate.axis-reference', { count })}`
  }

  function renderPreview() {
    if (previewError !== null) {
      summaryCounts.textContent = t('workbench.generate.preview-rejected')
      summaryCreates.textContent = previewError.message
      previewNote.textContent = previewError.message
      previewNote.dataset.tone = 'error'
      renderPreviewSvg(svg, null)
      return
    }
    delete previewNote.dataset.tone
    if (preview === null) {
      summaryCounts.textContent = previewing
        ? t('workbench.generate.previewing')
        : t('workbench.generate.preview-not-yet')
      summaryCreates.textContent = ''
      previewNote.textContent = t('workbench.generate.preview-auto-note')
      renderPreviewSvg(svg, null)
      return
    }
    summaryCounts.textContent = t('workbench.generate.summary-counts', {
      nodes: preview.nodes,
      members: preview.members,
      supports: preview.supports,
      surfaces: preview.slabs,
    })
    const creates = Array.isArray(preview.creates) ? preview.creates : []
    summaryCreates.textContent =
      creates.length > 0
        ? t('workbench.generate.summary-creates', {
            list: creates.join(t('workbench.list-separator')),
          })
        : t('workbench.generate.summary-creates-none')
    const axisXCount = Array.isArray(preview.axisX) ? preview.axisX.length - 1 : 0
    const axisYCount = Array.isArray(preview.axisY) ? preview.axisY.length - 1 : 0
    previewNote.textContent = noteWithAxisReference(
      t('workbench.generate.summary-note', {
        x: axisXCount,
        y: axisYCount,
        stories: preview.stories,
      }),
    )
    renderPreviewSvg(svg, preview, axisReference)
  }

  /** 构造请求参数（与服务端 `FrameGenerationOptions` 同形）。 */
  function buildOptions() {
    const options = {
      axisX: { spans: toNumbers(state.spansX) },
      axisY: { spans: toNumbers(state.spansY) },
      stories: {
        heights: toNumbers(state.heights),
        baseElevation: parseNumber(state.baseElevation),
      },
      defaults: {
        materialName: state.materialName,
        columnSection: state.columnSection,
        beamSection: state.beamSection,
      },
      want: {
        columns: state.wantColumns === true,
        beams: state.wantBeams === true,
        slabs: state.wantSlabs === true,
        supports: state.wantSupports === true,
      },
    }
    // 恒载只在"生成了楼板 + 勾选施加"时出现；否则不传，生成器不会写面荷载。
    // kN/m² → N/m² 的换算只在 units.js（与显示侧共用同一份）。
    if (state.wantSlabs && state.applyFloorDead) {
      options.load = { floorDead: toSISurfaceLoad(parseNumber(state.floorDeadKn)) }
    }
    return options
  }

  /** 参数变化后的统一入口：脏标记 → 校验 → 防抖预演。 */
  function touch() {
    dirty = true
    // 参数一变，正在飞的预演就作废：它对应的是旧参数，晚到的响应不能覆盖
    // 新参数的统计（否则会出现"输入 8，显示的是 7 的结果"）。
    previewToken += 1
    const { errors } = currentValidation()
    paintValidation(errors)
    refreshGenerateButton(errors)
    if (timer !== null) clearTimeout(timer)
    if (errors.length > 0) {
      // 本地就非法：不发请求，把上一次的预演结果作废（别让旧数字配新参数）。
      preview = null
      previewError = null
      previewing = false
      previewToken += 1
      renderPreview()
      return
    }
    timer = setTimeout(() => {
      timer = null
      void runPreview()
    }, debounceMs)
  }

  async function runPreview() {
    const { errors } = currentValidation()
    if (errors.length > 0) return
    const token = ++previewToken
    previewing = true
    previewError = null
    refreshGenerateButton(errors)
    renderPreview()
    let result
    try {
      result = await source.previewGeneration(buildOptions())
    } catch (error) {
      result = {
        ok: false,
        error: { code: 'preview-failed', message: String(error?.message ?? error), field: 'options' },
      }
    }
    if (token !== previewToken) return
    previewing = false
    if (result.ok === true) {
      preview = result.preview
      previewError = null
    } else {
      preview = null
      previewError = result.error ?? {
        code: 'preview-failed',
        message: t('workbench.generate.preview-failed'),
        field: 'options',
      }
    }
    const latest = currentValidation()
    paintValidation(latest.errors)
    refreshGenerateButton(latest.errors)
    renderPreview()
  }

  /**
   * 读轴线参照（只读）。
   *
   * 与预演并发：参数预览不必等轴线；轴线晚到时只触发一次重画。读不到就
   * 保持"没有参照层"，不弹错误——用户打开生成对话框的目的不是调轴线。
   */
  async function loadAxisReference() {
    const fetchImpl = resolveFetch(options.fetchImpl)
    if (fetchImpl === null) return
    const token = ++axisReferenceToken
    const [axesResult, stateResult] = await Promise.all([
      requestJson(fetchImpl, AXES_ENDPOINT),
      requestJson(fetchImpl, STATE_ENDPOINT),
    ])
    if (token !== axisReferenceToken) return
    axisReference = collectAxisReference(axesResult, stateResult)
    // 只重画预览：不重跑预演、不改生成参数，参照层不进入生成路径。
    renderPreview()
  }

  async function submit() {
    const { errors } = currentValidation()
    paintValidation(errors)
    if (errors.length > 0 || generating) return
    generating = true
    footerError.textContent = ''
    refreshGenerateButton(errors)
    let result
    try {
      result = await source.generate(buildOptions())
    } catch (error) {
      result = {
        ok: false,
        error: { code: 'generate-failed', message: String(error?.message ?? error), field: 'options' },
      }
    }
    if (result.ok !== true) {
      generating = false
      refreshGenerateButton(currentValidation().errors)
      // 生成失败**不关窗口**：用户改完参数可以直接重试，错误原因留在底部。
      footerError.textContent = result.error?.message ?? t('workbench.generate.failed')
      return
    }

    applied = true
    const report = result.report ?? {}
    const text = t('workbench.generate.done', { nodes: report.nodes, members: report.members })
    api.setStatus?.(text)
    // 演示宿主的 `api.setStatus` 会被"工作台状态"（派生指纹/求解耗时）优先覆盖
    // （见 public/struct-workspace-open.js 的 selectStatusText）。生成结果是对
    // 用户的**直接反馈**，所以再显式写一次外壳状态栏；下一次工作台状态事件会
    // 正常覆盖它。没有 shell 的宿主（测试替身）跳过。
    api.shell?.setStatus?.(text)
    api.notify?.(text, 'info')
    options.onGenerated?.(result)
    handle.close()
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  rebuildSpans('X')
  rebuildSpans('Y')
  rebuildHeights()
  applyLoadAvailability()
  renderPreview()
  const initial = currentValidation()
  paintValidation(initial.errors)
  refreshGenerateButton(initial.errors)
  // 轴线参照与预演并发：只读、失败静默；成功时在预演结果上补一层虚线。
  void loadAxisReference()
  // 打开即预演一次：用户看到的第一帧就该是"这组参数会生成什么"，
  // 而不是一块"尚未预演"的空白。
  timer = setTimeout(() => {
    timer = null
    void runPreview()
  }, debounceMs)

  return handle
}
