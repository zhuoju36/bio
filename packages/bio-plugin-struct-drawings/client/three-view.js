/**
 * 结构三视图生成核心。
 *
 * 输出一张 A3 竖版图纸：主视图、左视图、俯视图、轴测图按 2×2 排列。
 * 三视图与轴测共用同一投影比例；只绘制所选显式编组中的框架构件，
 * 默认按中心线，也可切换为真实截面外轮廓。本模块不写项目文档。
 */

import {
  A3_PAGE,
  EXPRESSION,
  boxEdges3D,
  cleanDate,
  fitText,
  formatInteger,
  formatLength,
  normalizeExpression,
  prepareLayers,
  projectPoint,
  renderDxf,
  renderSvg,
  wrapText,
} from './composition.js'

export const THREE_VIEW_DRAWING_NAME = '结构三视图'
export const THREE_VIEW_DRAWING_NO = 'S-3V-01'

/** 前左上方正等轴测：与主视图（-Y 向 +Y）和左视图（-X 向 +X）对应。 */
export const THREE_VIEW_AXONOMETRIC_VIEW = Object.freeze({
  azimuth: 225,
  elevation: 35.264,
})

function cleanText(value, fallback = '') {
  const text =
    typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
  const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned === '' ? fallback : cleaned
}

function cleanTitle(value, fallback) {
  return cleanText(value, fallback).slice(0, 80)
}

/**
 * 四个视图的投影定义。
 *
 * - 主视图：自 -Y 看（沿 +Y），X 向右、Z 向上；
 * - 左视图：自 -X 看（沿 +X），-Y 向右、Z 向上；
 * - 俯视图：自 +Z 看（沿 -Z），X 向右、Y 向上；
 * - 轴测图：前左上方正等轴测。
 */
export const THREE_VIEWS = Object.freeze([
  Object.freeze({
    id: 'front',
    title: '主视图',
    hint: '沿 +Y',
    layer: 'FRONT',
    project: (point) => [point[0], point[2]],
  }),
  Object.freeze({
    id: 'left',
    title: '左视图',
    hint: '沿 +X',
    layer: 'LEFT',
    project: (point) => [-point[1], point[2]],
  }),
  Object.freeze({
    id: 'top',
    title: '俯视图',
    hint: '沿 -Z',
    layer: 'TOP',
    project: (point) => [point[0], point[1]],
  }),
  Object.freeze({
    id: 'iso',
    title: '轴测图',
    hint: '前左上方',
    layer: 'ISO',
    project: (point) => {
      const [u, v] = projectPoint(point, THREE_VIEW_AXONOMETRIC_VIEW)
      // 插件的正俯角投影在屏幕 u 方向上与主/左视图的左右关系相反；
      // 取反 u 后，轴测图才与三视图使用同一屏幕右手系（前左上方不镜像）。
      return [-u, v]
    },
  }),
])

const STROKE = Object.freeze({
  frame: 0.6,
  rule: 0.25,
  table: 0.18,
  note: 0.18,
  centerline: 0.45,
  outline: 0.25,
})

const PAGE = Object.freeze({
  frameLeft: 8,
  frameRight: A3_PAGE.widthMm - 8,
  frameTop: 8,
  frameBottom: A3_PAGE.heightMm - 8,
  headerLineY: 31.5,
  panelLeft: 16,
  panelRight: 281,
  panelTop: 36,
  panelBottom: 336,
  panelGap: 4,
  cellPadX: 4,
  cellTitleBand: 12,
  cellPadBottom: 5,
  titleBlockLeft: 180,
  titleBlockRight: 285,
  titleBlockTop: 346,
  titleBlockBottom: 408,
  titleBlockRows: 6,
  noteLeft: 12,
  noteWidth: 163,
  noteBottom: 408,
})

const NOTE_FONT = 2.1
const NOTE_LINE_HEIGHT = 5.2

function panelGrid() {
  const cellWidth = (PAGE.panelRight - PAGE.panelLeft - PAGE.panelGap) / 2
  const cellHeight = (PAGE.panelBottom - PAGE.panelTop - PAGE.panelGap) / 2
  return {
    cellWidth,
    cellHeight,
    contentWidth: cellWidth - PAGE.cellPadX * 2,
    contentHeight: cellHeight - PAGE.cellTitleBand - PAGE.cellPadBottom,
    cells: [
      {
        x: PAGE.panelLeft,
        y: PAGE.panelTop,
      },
      {
        x: PAGE.panelLeft + cellWidth + PAGE.panelGap,
        y: PAGE.panelTop,
      },
      {
        x: PAGE.panelLeft,
        y: PAGE.panelTop + cellHeight + PAGE.panelGap,
      },
      {
        x: PAGE.panelLeft + cellWidth + PAGE.panelGap,
        y: PAGE.panelTop + cellHeight + PAGE.panelGap,
      },
    ],
  }
}

function projectViewLines(members, expression, view) {
  const lines = []
  let uMin = Infinity
  let uMax = -Infinity
  let vMin = Infinity
  let vMax = -Infinity
  const addLine = (from, to) => {
    const [u1, v1] = view.project(from)
    const [u2, v2] = view.project(to)
    lines.push([u1, v1, u2, v2])
    uMin = Math.min(uMin, u1, u2)
    uMax = Math.max(uMax, u1, u2)
    vMin = Math.min(vMin, v1, v2)
    vMax = Math.max(vMax, v1, v2)
  }
  for (const member of members) {
    if (expression === EXPRESSION.outline) {
      for (const [from, to] of boxEdges3D(member.a, member.b, member.width, member.height)) {
        addLine(from, to)
      }
    } else {
      addLine(member.a, member.b)
    }
  }
  return { lines, bbox: { uMin, uMax, vMin, vMax } }
}

function expressionLabel(expression) {
  return expression === EXPRESSION.outline ? '真实截面外轮廓' : '中心线'
}

/**
 * 把准备后的图层排到 A3 图面上。
 *
 * @returns 图元集合 + 统计 + 版面元信息。
 */
export function layoutThreeView(prepared, options = {}) {
  const layers = Array.isArray(prepared?.layers) ? prepared.layers : []
  const totals = prepared?.totals ?? null
  const expression = normalizeExpression(options.expression ?? prepared?.expression)
  const title = cleanTitle(options.title, THREE_VIEW_DRAWING_NAME)
  const drawingNo = cleanTitle(options.drawingNo, THREE_VIEW_DRAWING_NO)
  const date = cleanDate(options.date, options.now instanceof Date ? options.now : new Date())
  const projectName = cleanText(options.projectName ?? totals?.projectName, '未命名项目')

  if (layers.length === 0) {
    return {
      ok: false,
      error: prepared?.error ?? '没有可绘制的框架构件。',
      meta: { title, drawingNo, date, projectName, expression },
      stats: null,
    }
  }

  const members = layers.flatMap((layer) => layer.members)
  const grid = panelGrid()
  const projected = THREE_VIEWS.map((view, index) => ({
    view,
    cell: grid.cells[index],
    ...projectViewLines(members, expression, view),
  }))

  const valid = projected.filter(
    (item) =>
      Number.isFinite(item.bbox.uMin) &&
      Number.isFinite(item.bbox.uMax) &&
      Number.isFinite(item.bbox.vMin) &&
      Number.isFinite(item.bbox.vMax),
  )
  if (valid.length === 0) {
    return {
      ok: false,
      error: '没有可绘制的框架构件。',
      meta: { title, drawingNo, date, projectName, expression },
      stats: null,
    }
  }

  let scale = Infinity
  for (const item of valid) {
    const width = item.bbox.uMax - item.bbox.uMin
    const height = item.bbox.vMax - item.bbox.vMin
    if (width > 1e-9) scale = Math.min(scale, grid.contentWidth / width)
    if (height > 1e-9) scale = Math.min(scale, grid.contentHeight / height)
  }
  if (!Number.isFinite(scale) || !(scale > 0)) scale = 1

  const lineLayers = [
    { name: 'FRAME', width: STROKE.frame, cap: 'butt', lines: [] },
    { name: 'RULE', width: STROKE.rule, cap: 'butt', lines: [] },
    { name: 'TABLE', width: STROKE.table, cap: 'butt', lines: [] },
    { name: 'NOTE', width: STROKE.note, cap: 'butt', lines: [] },
    ...THREE_VIEWS.map((view) => ({
      name: view.layer,
      width: expression === EXPRESSION.outline ? STROKE.outline : STROKE.centerline,
      cap: 'round',
      lines: [],
    })),
  ]
  const circles = []
  const texts = []

  const addText = (x, y, text, size, options = {}) => {
    const item = {
      x,
      y,
      text: String(text ?? ''),
      size,
      bold: options.bold === true,
      anchor: options.anchor ?? 'start',
      dominantBaseline: options.dominantBaseline ?? 'alphabetic',
      layer: 'TEXT',
    }
    texts.push(item)
    return item
  }
  const addFitText = (x, y, text, maxWidth, size, options = {}) => {
    const fitted = fitText(text, maxWidth, size, options.minSize ?? size * 0.75)
    return addText(x, y, fitted.text, fitted.size, options)
  }
  const addNoteLine = (x1, y1, x2, y2) => {
    lineLayers[3].lines.push([x1, y1, x2, y2])
  }
  const addRuleLine = (x1, y1, x2, y2) => {
    lineLayers[1].lines.push([x1, y1, x2, y2])
  }
  const addTableLine = (x1, y1, x2, y2) => {
    lineLayers[2].lines.push([x1, y1, x2, y2])
  }

  /* ── 图框与页眉 ── */
  lineLayers[0].lines.push(
    [PAGE.frameLeft, PAGE.frameTop, PAGE.frameRight, PAGE.frameTop],
    [PAGE.frameRight, PAGE.frameTop, PAGE.frameRight, PAGE.frameBottom],
    [PAGE.frameRight, PAGE.frameBottom, PAGE.frameLeft, PAGE.frameBottom],
    [PAGE.frameLeft, PAGE.frameBottom, PAGE.frameLeft, PAGE.frameTop],
  )
  addRuleLine(12, PAGE.headerLineY, 285, PAGE.headerLineY)

  addFitText(16, 22, title, 250, 7.2, { bold: true, minSize: 5 })
  addFitText(
    16,
    28,
    `${projectName} · 三视图与轴测（2×2） · ${expressionLabel(expression)}`,
    235,
    3,
    { minSize: 2.2 },
  )
  addFitText(284, 17.8, 'A3 竖版 · 黑白工程线稿', 120, 2.8, { anchor: 'end', minSize: 2.2 })
  addFitText(284, 23.4, date, 120, 2.4, { anchor: 'end', minSize: 2 })
  addFitText(284, 28.8, '主视图 / 左视图 / 俯视图 / 轴测图', 120, 2, {
    anchor: 'end',
    minSize: 1.7,
  })

  /* ── 2×2 视图区 ── */
  const contentTopOffset = PAGE.cellTitleBand
  const contentBottomInset = PAGE.cellPadBottom
  for (const item of valid) {
    const { view, cell, bbox } = item
    addRuleLine(cell.x, cell.y, cell.x + grid.cellWidth, cell.y)
    addRuleLine(
      cell.x + grid.cellWidth,
      cell.y,
      cell.x + grid.cellWidth,
      cell.y + grid.cellHeight,
    )
    addRuleLine(
      cell.x + grid.cellWidth,
      cell.y + grid.cellHeight,
      cell.x,
      cell.y + grid.cellHeight,
    )
    addRuleLine(cell.x, cell.y + grid.cellHeight, cell.x, cell.y)

    addText(cell.x + PAGE.cellPadX, cell.y + 7.8, view.title, 3.2, { bold: true })
    addFitText(
      cell.x + grid.cellWidth - PAGE.cellPadX,
      cell.y + 7.6,
      view.hint,
      grid.cellWidth - 50,
      2,
      { anchor: 'end', minSize: 1.6 },
    )
    addNoteLine(
      cell.x + PAGE.cellPadX,
      cell.y + 10.2,
      cell.x + grid.cellWidth - PAGE.cellPadX,
      cell.y + 10.2,
    )

    const contentX = cell.x + PAGE.cellPadX
    const contentY = cell.y + contentTopOffset
    const contentWidth = grid.contentWidth
    const contentHeight = grid.contentHeight
    const width = bbox.uMax - bbox.uMin
    const height = bbox.vMax - bbox.vMin
    const drawnWidth = width * scale
    const drawnHeight = height * scale
    const left = contentX + (contentWidth - drawnWidth) / 2
    const top = contentY + (contentHeight - drawnHeight) / 2
    const xOf = (u) => left + (u - bbox.uMin) * scale
    const yOf = (v) => top + (bbox.vMax - v) * scale
    const layer = lineLayers.find((candidate) => candidate.name === view.layer)
    for (const [u1, v1, u2, v2] of item.lines) {
      layer.lines.push([xOf(u1), yOf(v1), xOf(u2), yOf(v2)])
    }
    item.panel = {
      x: cell.x,
      y: cell.y,
      width: grid.cellWidth,
      height: grid.cellHeight,
      contentX,
      contentY,
      contentWidth,
      contentHeight,
    }
    item.drawn = {
      x: left,
      y: top,
      width: drawnWidth,
      height: drawnHeight,
      scale,
    }
  }

  /* ── 标题栏 ── */
  const titleBlockRowHeight =
    (PAGE.titleBlockBottom - PAGE.titleBlockTop) / PAGE.titleBlockRows
  addTableLine(
    PAGE.titleBlockLeft,
    PAGE.titleBlockTop,
    PAGE.titleBlockRight,
    PAGE.titleBlockTop,
  )
  addTableLine(
    PAGE.titleBlockRight,
    PAGE.titleBlockTop,
    PAGE.titleBlockRight,
    PAGE.titleBlockBottom,
  )
  addTableLine(
    PAGE.titleBlockRight,
    PAGE.titleBlockBottom,
    PAGE.titleBlockLeft,
    PAGE.titleBlockBottom,
  )
  addTableLine(
    PAGE.titleBlockLeft,
    PAGE.titleBlockBottom,
    PAGE.titleBlockLeft,
    PAGE.titleBlockTop,
  )
  addTableLine(204, PAGE.titleBlockTop, 204, PAGE.titleBlockBottom)
  for (let index = 1; index < PAGE.titleBlockRows; index += 1) {
    const y = PAGE.titleBlockTop + titleBlockRowHeight * index
    addTableLine(PAGE.titleBlockLeft, y, PAGE.titleBlockRight, y)
  }

  const titleBlockDisplayName = /三视图/.test(title) ? title : `${title}（三视图）`
  const titleBlockRowsData = [
    ['工程名称', projectName],
    ['图名', titleBlockDisplayName],
    ['图号', drawingNo],
    ['比例', '同比例示意'],
    ['日期', date],
    ['绘制', 'BiO 自动生成'],
  ]
  titleBlockRowsData.forEach(([label, value], index) => {
    const top = PAGE.titleBlockTop + titleBlockRowHeight * index
    const labelBaseline = top + titleBlockRowHeight / 2 + 0.7
    const valueBaseline = top + titleBlockRowHeight / 2 + 0.8
    addFitText(181.5, labelBaseline, label, 20, 2, { minSize: 1.6 })
    addFitText(205.5, valueBaseline, value, 78, 2.3, { minSize: 1.6 })
  })

  /* ── 备注：编组、视图方向、表达方式与统计 ── */
  const groupLine = fitText(
    `编组：${layers.map((layer) => layer.name).join('、')}`,
    PAGE.noteWidth,
    NOTE_FONT,
    1.4,
  )
  const fallbackCount = Number(totals?.fallbackSectionCount ?? 0)
  const paragraphs = [
    `视图：主视图沿 +Y（X→、Z↑）；左视图沿 +X（-Y→、Z↑）；俯视图沿 -Z（X→、Y↑）；轴测为前左上方正等轴测。四视图共用同一投影缩放，示意用。`,
    expression === EXPRESSION.outline
      ? '表达：真实截面外轮廓；按方箱截面 12 条棱线投影、未消隐；未提供绕杆轴转角，按水平/竖向局部轴取方。'
      : '表达：中心线；仅绘制杆件轴线，未表达截面轮廓与节点连接。',
    `统计：已绘制 ${formatInteger(totals?.drawnGroups ?? layers.length)} 个编组（请求 ${formatInteger(totals?.requestedGroups ?? layers.length)} 个）、${formatInteger(totals?.drawnMembers ?? members.length)} 根框架构件，总长 ${formatLength(totals?.totalLengthM ?? 0)}；跳过非框架 ${formatInteger(totals?.nonFrameSkipped ?? 0)} 根、无效 ${formatInteger(totals?.invalidMembers ?? 0)} 根、重叠去重 ${formatInteger(totals?.duplicateMembers ?? 0)} 根${expression === EXPRESSION.outline && fallbackCount > 0 ? `；${formatInteger(fallbackCount)} 种非箱形/缺尺寸截面按外接矩形示意` : ''}。`,
    '本图由 BiO 自动生成，图面示意，不用于量测与施工。',
  ]
  const noteEntries = [
    { text: groupLine.text, size: groupLine.size },
    ...paragraphs.flatMap((paragraph) =>
      wrapText(paragraph, PAGE.noteWidth, NOTE_FONT).map((text) => ({
        text,
        size: NOTE_FONT,
      })),
    ),
  ]
  const noteTop = PAGE.noteBottom - Math.max(0, noteEntries.length - 1) * NOTE_LINE_HEIGHT
  noteEntries.forEach((entry, index) => {
    addText(PAGE.noteLeft, noteTop + index * NOTE_LINE_HEIGHT, entry.text, entry.size)
  })

  const meta = {
    title,
    drawingNo,
    date,
    projectName,
    expression,
    view: THREE_VIEW_AXONOMETRIC_VIEW,
    scale,
    noteTop,
    views: valid.map((item) => ({
      id: item.view.id,
      title: item.view.title,
      hint: item.view.hint,
      cell: item.cell,
      panel: item.panel,
      drawn: item.drawn,
      bbox: item.bbox,
    })),
    svgTitle: `${title}${expression === EXPRESSION.outline ? '（真实截面外轮廓）' : '（中心线）'}`,
    svgDescription: `${projectName} 结构三视图，主视图、左视图、俯视图与轴测图按 2×2 排列，${expressionLabel(expression)}，A3 竖版黑白线稿，四视图同比例示意。`,
  }

  return {
    ok: true,
    lineLayers,
    circles,
    texts,
    stats: {
      ...(totals ?? {}),
      title,
      drawingNo,
      date,
      expression,
      scale,
      noteLines: noteEntries.length,
    },
    meta,
  }
}

/**
 * 生成三视图（SVG + DXF + 统计/诊断）。
 *
 * @param {{
 *   document?: object,
 *   groupOrder?: readonly (string|number)[],
 *   groupIds?: readonly (string|number)[],
 *   expression?: string,
 *   title?: string,
 *   drawingNo?: string,
 *   date?: string,
 *   projectName?: string,
 *   now?: Date,
 * }} input
 */
export function buildThreeView(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const document = source.document ?? null
  const groupOrder = Array.isArray(source.groupOrder)
    ? source.groupOrder
    : Array.isArray(source.groupIds)
      ? source.groupIds
      : []

  if (document === null || typeof document !== 'object') {
    return {
      ok: false,
      error: '当前没有可用的结构项目文档。',
      diagnostics: [],
      stats: null,
    }
  }
  if (groupOrder.length === 0) {
    return {
      ok: false,
      error: '请至少选择一个编组。',
      diagnostics: [],
      stats: null,
    }
  }

  const prepared = prepareLayers(document, groupOrder, {
    expression: source.expression,
    // 三视图不展示分层轴测，重叠构件仍只画一次；提示避免引用“层序”。
    overlapOwnerLabel: '先选中的编组',
  })
  if (prepared.ok !== true) {
    return {
      ok: false,
      error: prepared.error ?? '没有可绘制的框架构件。',
      diagnostics: prepared.diagnostics,
      stats: null,
    }
  }

  const layout = layoutThreeView(prepared, {
    ...source,
    expression: normalizeExpression(source.expression),
    projectName: source.projectName ?? prepared.projectName,
  })
  if (layout.ok !== true) {
    return {
      ok: false,
      error: layout.error ?? '没有可绘制的框架构件。',
      diagnostics: prepared.diagnostics,
      stats: null,
    }
  }

  return {
    ok: true,
    svg: renderSvg(layout),
    dxf: renderDxf(layout),
    stats: layout.stats,
    diagnostics: prepared.diagnostics,
    layout,
    prepared,
  }
}
