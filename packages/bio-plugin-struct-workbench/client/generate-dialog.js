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

import { t } from './i18n.js'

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

/** 材料 / 截面选项（与生成器缺省定义一致；自定义名字通过 API 仍可用）。 */
const MATERIAL_OPTIONS = ['C30']
const COLUMN_SECTION_OPTIONS = ['竖向框架 400×400']
const BEAM_SECTION_OPTIONS = ['水平框架 300×600']

/** 通用元素构造：`text` 走 textContent（不拼 HTML，用户数据不会被当标记执行）。 */
function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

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

/** 数值输入框。 */
function numberInput(doc, className, value, step = '0.1') {
  const input = el(doc, 'input', className)
  input.type = 'number'
  input.step = step
  input.value = String(value)
  return input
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

/**
 * 画预览小图：轴网平面 + 各层楼面轮廓（示意）。
 *
 * 只画"轴网是什么样、有几层"，不画真实截面尺寸——这是给用户确认参数的
 * 缩略图，精确几何在生成后的 3D 画布里看。坐标全部来自服务端预演
 * （`axisX` / `axisY` / `elevations`），不在这里按跨度再推一遍。
 *
 * @param {Element} svg
 * @param {{ axisX: readonly number[], axisY: readonly number[], elevations: readonly number[], stories: number } | null} preview
 */
function renderPreviewSvg(svg, preview) {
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
    placeholder.setAttribute('fill', '#7c8b9a')
    setNumber(placeholder, 'font-size', 12)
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

  // ── 平面：左 16..264，上 12..112 ──
  const left = 16
  const right = 264
  const top = 12
  const bottom = 112
  const mapX = (value) => left + ((value - minX) / spanX) * (right - left)
  const mapY = (value) => top + ((value - minY) / spanY) * (bottom - top)

  const outline = svgEl(doc, 'rect')
  setNumber(outline, 'x', mapX(minX))
  setNumber(outline, 'y', mapY(minY))
  setNumber(outline, 'width', right - left)
  setNumber(outline, 'height', bottom - top)
  outline.setAttribute('fill', 'rgba(76, 194, 255, 0.06)')
  outline.setAttribute('stroke', '#3f7d9c')
  setNumber(outline, 'stroke-width', 1)
  svg.append(outline)

  for (const x of xs) {
    const line = svgEl(doc, 'line')
    setNumber(line, 'x1', mapX(x))
    setNumber(line, 'y1', top)
    setNumber(line, 'x2', mapX(x))
    setNumber(line, 'y2', bottom)
    line.setAttribute('stroke', '#4cc2ff')
    setNumber(line, 'stroke-width', 1)
    line.setAttribute('stroke-dasharray', '3 3')
    svg.append(line)
  }
  for (const y of ys) {
    const line = svgEl(doc, 'line')
    setNumber(line, 'x1', left)
    setNumber(line, 'y1', mapY(y))
    setNumber(line, 'x2', right)
    setNumber(line, 'y2', mapY(y))
    line.setAttribute('stroke', '#4cc2ff')
    setNumber(line, 'stroke-width', 1)
    line.setAttribute('stroke-dasharray', '3 3')
    svg.append(line)
  }
  for (const x of xs) {
    for (const y of ys) {
      const dot = svgEl(doc, 'circle')
      setNumber(dot, 'cx', mapX(x))
      setNumber(dot, 'cy', mapY(y))
      setNumber(dot, 'r', 1.8)
      dot.setAttribute('fill', '#bfe6ff')
      svg.append(dot)
    }
  }

  const planLabel = svgText(doc, t('workbench.generate.plan'), 'gen-svg-label')
  setNumber(planLabel, 'x', 16)
  setNumber(planLabel, 'y', 128)
  planLabel.setAttribute('fill', '#7c8b9a')
  setNumber(planLabel, 'font-size', 10)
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
    setNumber(floor, 'x', floorX)
    setNumber(floor, 'y', y - 3)
    setNumber(floor, 'width', floorWidth)
    setNumber(floor, 'height', 5)
    floor.setAttribute('fill', 'rgba(76, 194, 255, 0.16)')
    floor.setAttribute('stroke', '#3f7d9c')
    setNumber(floor, 'stroke-width', 0.8)
    svg.append(floor)
  }
  // 两根示意柱（首层柱脚到顶层的立面轮廓）。
  for (const x of [floorX + 6, floorX + floorWidth - 6]) {
    const column = svgEl(doc, 'line')
    setNumber(column, 'x1', x)
    setNumber(column, 'y1', baseLineY + 2)
    setNumber(column, 'x2', x)
    setNumber(column, 'y2', baseLineY - (stories - 1) * step - 3)
    column.setAttribute('stroke', '#3f7d9c')
    setNumber(column, 'stroke-width', 0.8)
    svg.append(column)
  }
  const elevationLabel = svgText(
    doc,
    t('workbench.generate.elevation', { count: stories }),
    'gen-svg-label',
  )
  setNumber(elevationLabel, 'x', 16)
  setNumber(elevationLabel, 'y', 196)
  elevationLabel.setAttribute('fill', '#7c8b9a')
  setNumber(elevationLabel, 'font-size', 10)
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
 * }} [options]
 */
export function openGenerateDialog(api, options = {}) {
  if (api === null || typeof api !== 'object' || typeof api.openDialog !== 'function') {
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
  const confirmFn =
    typeof options.confirm === 'function'
      ? options.confirm
      : typeof globalThis.confirm === 'function'
        ? (message) => globalThis.confirm(message)
        : undefined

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

  const handle = api.openDialog({
    id: DIALOG_ID,
    title: t('workbench.generate.title'),
    width: 720,
    height: 560,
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
      // 让迟到的预演响应被丢弃：窗口已经关了，不该再碰已移除的 DOM。
      previewToken += 1
    },
  })

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const refs = {}

  /* ── 骨架 ─────────────────────────────────────────────── */

  const root = el(doc, 'div', 'gen-root')
  root.style.cssText = 'display:flex;flex-direction:column;width:100%;min-height:0;padding:10px 12px 0;box-sizing:border-box'

  const columns = el(doc, 'div', 'gen-columns')
  columns.style.cssText = 'display:flex;gap:14px;flex:1 1 auto;min-height:0'

  const form = el(doc, 'section', 'gen-form')
  form.style.cssText =
    'flex:0 0 360px;width:360px;display:flex;flex-direction:column;gap:6px;overflow:auto;padding-right:4px'

  const previewColumn = el(doc, 'section', 'gen-preview')
  previewColumn.style.cssText =
    'flex:0 0 300px;width:300px;display:flex;flex-direction:column;gap:6px;border-left:1px solid #26313d;padding-left:12px'

  const previewTitle = el(doc, 'h3', 'gen-preview-title', t('workbench.generate.preview-title'))
  previewTitle.style.cssText = 'margin:0;font:12px system-ui,sans-serif;color:#9fb3c6;font-weight:600'

  const svg = svgEl(doc, 'svg')
  svg.setAttribute('width', '280')
  svg.setAttribute('height', '200')
  svg.setAttribute('viewBox', '0 0 280 200')
  svg.style.cssText = 'display:block;background:#0f151c;border:1px solid #26313d;border-radius:4px'

  const previewNote = el(doc, 'div', 'gen-preview-note')
  previewNote.style.cssText = 'font:11px/1.5 system-ui,sans-serif;color:#7c8b9a;min-height:32px'

  previewColumn.append(previewTitle, svg, previewNote)

  /* ── 表单字段 ─────────────────────────────────────────── */

  /** 一行：标签 + 控件 + 单位。 */
  function field(labelText, control, unitText) {
    const row = el(doc, 'div', 'gen-field')
    row.style.cssText = 'display:flex;align-items:center;gap:8px'
    const label = el(doc, 'span', 'gen-label', labelText)
    label.style.cssText = 'flex:0 0 84px;color:#9fb3c6;font:12px system-ui,sans-serif'
    row.append(label, control)
    if (unitText !== undefined) {
      const unit = el(doc, 'span', 'gen-unit', unitText)
      unit.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
      row.append(unit)
    }
    return row
  }

  /** 分组小标题。 */
  function sectionTitle(text) {
    const title = el(doc, 'div', 'gen-section-title', text)
    title.style.cssText =
      'margin-top:6px;padding-top:6px;border-top:1px solid #22303d;color:#7c8b9a;' +
      'font:11px system-ui,sans-serif;letter-spacing:0.04em'
    return title
  }

  /** 复选框 + 文本。 */
  function check(labelText, initial) {
    const row = el(doc, 'label', 'gen-check')
    row.style.cssText = 'display:inline-flex;align-items:center;gap:6px;font:12px system-ui,sans-serif;color:#c6d4e2'
    const input = el(doc, 'input', 'gen-check-input')
    input.type = 'checkbox'
    input.checked = initial
    row.append(input, doc.createTextNode(labelText))
    return { row, input }
  }

  /** 下拉框。 */
  function select(className, choices, initial) {
    const control = el(doc, 'select', className)
    for (const choice of choices) {
      const option = el(doc, 'option', '', choice)
      option.value = choice
      if (choice === initial) option.selected = true
      control.append(option)
    }
    control.value = initial
    return control
  }

  // X / Y 跨数与跨度
  refs.countX = numberInput(doc, 'gen-count', state.countX, '1')
  refs.countY = numberInput(doc, 'gen-count', state.countY, '1')
  refs.countStories = numberInput(doc, 'gen-count', state.countStories, '1')
  for (const input of [refs.countX, refs.countY, refs.countStories]) {
    input.style.cssText = 'width:64px'
  }

  refs.spanInputs = { X: [], Y: [] }
  refs.spanContainers = { X: el(doc, 'div', 'gen-spans'), Y: el(doc, 'div', 'gen-spans') }
  for (const axis of ['X', 'Y']) {
    refs.spanContainers[axis].style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding-left:92px'
  }

  refs.heightInputs = []
  refs.heightContainer = el(doc, 'div', 'gen-heights')
  refs.heightContainer.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;padding-left:92px'

  const baseElevation = numberInput(doc, 'gen-base', state.baseElevation, '0.001')
  baseElevation.style.cssText = 'width:96px'
  refs.baseElevation = baseElevation

  const material = select('gen-material', MATERIAL_OPTIONS, state.materialName)
  const columnSection = select('gen-column-section', COLUMN_SECTION_OPTIONS, state.columnSection)
  const beamSection = select('gen-beam-section', BEAM_SECTION_OPTIONS, state.beamSection)

  const columnsCheck = check(t('workbench.generate.vertical-frame'), state.wantColumns)
  const beamsCheck = check(t('workbench.generate.horizontal-frame'), state.wantBeams)
  const slabsCheck = check(t('workbench.generate.surface'), state.wantSlabs)
  const supportsCheck = check(t('workbench.generate.frame-base-fixed'), state.wantSupports)
  refs.wantColumns = columnsCheck.input
  refs.wantBeams = beamsCheck.input
  refs.wantSlabs = slabsCheck.input
  refs.wantSupports = supportsCheck.input

  const applyFloorDead = check(t('workbench.generate.apply-floor-dead'), state.applyFloorDead)
  applyFloorDead.input.className = 'gen-floor-dead-apply'
  const floorDeadInput = numberInput(doc, 'gen-floor-dead', state.floorDeadKn, '0.1')
  floorDeadInput.style.cssText = 'width:72px'
  refs.floorDead = floorDeadInput
  refs.applyFloorDead = applyFloorDead.input

  const checks = el(doc, 'div', 'gen-checks')
  checks.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;padding:4px 0'
  checks.append(columnsCheck.row, beamsCheck.row, slabsCheck.row, supportsCheck.row)

  const definitions = el(doc, 'div', 'gen-definitions')
  definitions.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:4px 0'
  const definitionsLabel = el(doc, 'span', 'gen-label', t('workbench.generate.material'))
  definitionsLabel.style.cssText = 'color:#9fb3c6;font:12px system-ui,sans-serif'

  const loadRow = el(doc, 'div', 'gen-load')
  loadRow.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 0'
  const loadUnit = el(doc, 'span', 'gen-unit', 'kN/m²')
  loadUnit.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
  const loadHint = el(doc, 'span', 'gen-load-hint', t('workbench.generate.only-with-surfaces'))
  loadHint.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
  loadRow.append(applyFloorDead.row, floorDeadInput, loadUnit, loadHint)

  const clientHint = el(doc, 'div', 'gen-client-hint')
  clientHint.style.cssText = 'color:#ff9d9d;font:11px/1.5 system-ui,sans-serif;min-height:16px'

  // 跨数 / 层数变化后重建输入框（"第 N 跨"标签随长度走）。
  function rebuildSpans(axis) {
    const container = refs.spanContainers[axis]
    const spans = axis === 'X' ? state.spansX : state.spansY
    const defaults = axis === 'X' ? DEFAULT_SPANS_X[0] : DEFAULT_SPANS_Y[0]
    container.replaceChildren()
    const inputs = []
    for (let index = 0; index < spans.length; index += 1) {
      const item = el(doc, 'label', 'gen-span')
      item.style.cssText = 'display:inline-flex;align-items:center;gap:3px;font:11px system-ui,sans-serif;color:#7c8b9a'
      item.append(
        el(doc, 'span', 'gen-span-label', t('workbench.generate.span-label', { index: index + 1 })),
      )
      const input = numberInput(doc, 'gen-span-input', spans[index])
      input.style.cssText = 'width:58px'
      input.value = spans[index] ?? String(defaults)
      item.append(input)
      item.append(el(doc, 'span', 'gen-unit', 'm'))
      container.append(item)
      inputs.push(input)
    }
    refs.spanInputs[axis] = inputs
    // 重新绑监听：旧输入框已被移除，监听随节点一起失去引用。
    for (const [index, input] of inputs.entries()) {
      input.addEventListener('input', () => {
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
      const item = el(doc, 'label', 'gen-height')
      item.style.cssText = 'display:inline-flex;align-items:center;gap:3px;font:11px system-ui,sans-serif;color:#7c8b9a'
      item.append(
        el(
          doc,
          'span',
          'gen-height-label',
          t('workbench.generate.height-label', { index: index + 1 }),
        ),
      )
      const input = numberInput(doc, 'gen-height-input', state.heights[index])
      input.style.cssText = 'width:58px'
      input.value = state.heights[index] ?? String(DEFAULT_HEIGHTS[0])
      item.append(input)
      item.append(el(doc, 'span', 'gen-unit', 'm'))
      refs.heightContainer.append(item)
      inputs.push(input)
    }
    refs.heightInputs = inputs
    for (const [index, input] of inputs.entries()) {
      input.addEventListener('input', () => {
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

  refs.countX.addEventListener('input', () => {
    state.countX = refs.countX.value
    resizeSpans('X')
    touch()
  })
  refs.countY.addEventListener('input', () => {
    state.countY = refs.countY.value
    resizeSpans('Y')
    touch()
  })
  refs.countStories.addEventListener('input', () => {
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
  material.addEventListener('change', () => {
    state.materialName = material.value
    touch()
  })
  columnSection.addEventListener('change', () => {
    state.columnSection = columnSection.value
    touch()
  })
  beamSection.addEventListener('change', () => {
    state.beamSection = beamSection.value
    touch()
  })
  floorDeadInput.addEventListener('input', () => {
    state.floorDeadKn = floorDeadInput.value
    touch()
  })
  baseElevation.addEventListener('input', () => {
    state.baseElevation = baseElevation.value
    touch()
  })

  /** 恒载输入只在"勾了楼板"时可用；勾着恒载时取消楼板 → 恒载一并失效。 */
  function applyLoadAvailability() {
    const enabled = state.wantSlabs === true
    floorDeadInput.disabled = !enabled
    refs.applyFloorDead.disabled = !enabled
    loadHint.textContent = enabled ? '' : t('workbench.generate.only-with-surfaces')
  }

  /* ── 组装左侧表单 ─────────────────────────────────────── */

  form.append(
    field(t('workbench.generate.span-count', { axis: 'X' }), refs.countX, t('workbench.generate.unit-span')),
    refs.spanContainers.X,
    field(t('workbench.generate.span-count', { axis: 'Y' }), refs.countY, t('workbench.generate.unit-span')),
    refs.spanContainers.Y,
    sectionTitle(t('workbench.generate.section-height')),
    field(t('workbench.generate.story-count'), refs.countStories, t('workbench.generate.unit-storey')),
    refs.heightContainer,
    field(t('workbench.generate.base'), refs.baseElevation, 'm'),
    sectionTitle(t('workbench.generate.section-content')),
    checks,
    sectionTitle(t('workbench.generate.section-defaults')),
    definitions,
    loadRow,
    clientHint,
  )
  definitions.append(
    definitionsLabel,
    material,
    el(doc, 'span', 'gen-label', t('workbench.generate.vertical-frame')),
    columnSection,
    el(doc, 'span', 'gen-label', t('workbench.generate.horizontal-frame')),
    beamSection,
  )

  columns.append(form, previewColumn)
  root.append(columns)

  /* ── 统计行（对话框底部、footer 之上） ─────────────────── */

  const summary = el(doc, 'div', 'gen-summary')
  summary.style.cssText =
    'border-top:1px solid #26313d;margin-top:8px;padding:6px 0;font:12px/1.6 system-ui,sans-serif;color:#c6d4e2'
  const summaryCounts = el(doc, 'div', 'gen-summary-counts', t('workbench.generate.previewing'))
  const summaryCreates = el(doc, 'div', 'gen-summary-creates')
  summaryCreates.style.cssText = 'color:#9fb3c6;font-size:11px'
  summary.append(summaryCounts, summaryCreates)
  root.append(summary)

  handle.body.append(root)

  /* ── footer ───────────────────────────────────────────── */

  const footerError = el(doc, 'span', 'gen-footer-error')
  footerError.style.cssText = 'flex:1 1 auto;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
  const cancelButton = el(doc, 'button', 'gen-cancel', t('dialog.cancel'))
  cancelButton.type = 'button'
  const generateButton = el(doc, 'button', 'gen-generate is-primary', t('workbench.dialog.generate'))
  generateButton.type = 'button'
  handle.footer.append(footerError, cancelButton, generateButton)

  cancelButton.addEventListener('click', () => handle.close())
  generateButton.addEventListener('click', () => {
    void submit()
  })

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
    for (const input of inputs) {
      input.className = input.className.replace(/\s*is-invalid/g, '')
      input.style.borderColor = ''
      input.style.outline = ''
    }
    for (const error of errors) {
      if (error.element === undefined) continue
      error.element.className = `${error.element.className} is-invalid`
      // 红框直接写在行内：平台没有通用的"表单校验"样式，客户端插件也不该
      // 往宿主注入全局 CSS（会污染别的对话框）。
      error.element.style.borderColor = '#e05c5c'
      error.element.style.outline = '1px solid rgba(224, 92, 92, 0.35)'
    }
    clientHint.textContent = errors[0]?.message ?? ''
  }

  /** 生成按钮的可用性：本地校验 + 预演状态 + 是否正在提交。 */
  function refreshGenerateButton(errors) {
    const blocked = generating || previewing || previewError !== null || errors.length > 0
    generateButton.disabled = blocked
    generateButton.textContent = generating
      ? t('workbench.generate.generating')
      : t('workbench.dialog.generate')
  }

  function renderPreview() {
    if (previewError !== null) {
      summaryCounts.textContent = t('workbench.generate.preview-rejected')
      summaryCreates.textContent = previewError.message
      previewNote.textContent = previewError.message
      previewNote.style.color = '#ff9d9d'
      renderPreviewSvg(svg, null)
      return
    }
    previewNote.style.color = '#7c8b9a'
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
    previewNote.textContent = t('workbench.generate.summary-note', {
      x: axisXCount,
      y: axisYCount,
      stories: preview.stories,
    })
    renderPreviewSvg(svg, preview)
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
    if (state.wantSlabs && state.applyFloorDead) {
      options.load = { floorDead: parseNumber(state.floorDeadKn) * 1000 }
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
      footerError.textContent =
        result.error?.message ?? t('workbench.generate.failed')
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
  // 打开即预演一次：用户看到的第一帧就该是"这组参数会生成什么"，
  // 而不是一块"尚未预演"的空白。
  timer = setTimeout(() => {
    timer = null
    void runPreview()
  }, debounceMs)

  return handle
}
