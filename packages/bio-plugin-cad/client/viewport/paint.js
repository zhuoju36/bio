/**
 * 绘制：把图元、预览、捕捉标记与框选画到 Canvas 上。
 *
 * 只读状态，不修改任何东西——因此可以从面板里独立出来，
 * 参数就是它需要的全部（没有隐藏的闭包依赖）。
 *
 * P314 增加两种空间：
 *  - **模型空间**：原来的画布；外部参照（真实文件引用）以只读虚线画在最上层。
 *  - **布局空间**：先画纸面，再按每个视口的比例/中心把模型几何裁切后画进去；
 *    没有夹点、没有捕捉、没有预览（模型几何在布局里只读）。
 *
 * 纸面/视口的颜色全部来自 `--bio-*` token（经 `getComputedStyle` 读）：
 * 画布不能用 CSS 变量而是 JS 色值，硬编码色值会绕过主题，也会触发样式门禁。
 */
import { dimensionPieces } from '../dimensions.js'
import { fontStackOf, findTextStyle } from '../styles.js'
import { layoutTextEntity, resolveTextHeight } from '../text-layout.js'
import { modelToPaper } from '../layouts.js'
import { arcPolyline } from '../geometry.js'
import { TOOLS } from '../tools.js'
import { t } from '../i18n.js'

const LAYER_COLORS = {
  轴网: '#5f6b78',
  柱: '#ff8080',
  梁: '#4cc2ff',
  标注: '#d8e2ec',
  0: '#8e9aa8',
}
const SELECTED_COLOR = '#ffb454'
const PREVIEW_COLOR = '#4cc2ff'
const SNAP_COLOR = '#7dffa8'
/** 修剪时"将被剪掉的图元"的高亮色 */
const TRIM_COLOR = '#ff8f5a'

/** 选择模式下的悬停预览色（与修剪的橙色区分开）。 */
const SELECT_PREVIEW_COLOR = '#7fb2ff'
const GRID_COLOR = 'rgba(130, 150, 170, 0.16)'
/**
 * 十字光标配色：白线 + 深色描边（AutoCAD 的经典组合）。
 *
 * 画布是固定的深色绘图面（`#10151c`），与外壳明暗无关；因此不用会随主题
 * 变暗的 `--bio-text`（浅色主题下是深灰，落在深色画布上几乎看不见）。
 * 这两个值本文件已有（夹点高亮/描边），复用常量不新增色值。
 */
const CROSSHAIR_LIGHT = '#ffffff'
const CROSSHAIR_DARK = '#0d1117'

/**
 * 读一个 `--bio-*` token 的当前值（跟随主题/切语言后的重绘）。
 *
 * 拿不到样式表（Node 测试桩、canvas 未挂载）时返回 fallback——fallback 一律
 * 用本文件已有的常量，不新增硬编码色值。
 */
function tokenColor(context, name, fallback) {
  try {
    const canvas = context?.canvas
    const view =
      canvas?.ownerDocument?.defaultView ??
      (typeof globalThis.getComputedStyle === 'function' ? globalThis : null)
    if (canvas === undefined || canvas === null || view === null || typeof view.getComputedStyle !== 'function') {
      return fallback
    }
    const value = view.getComputedStyle(canvas).getPropertyValue(name)
    const trimmed = typeof value === 'string' ? value.trim() : ''
    return trimmed === '' ? fallback : trimmed
  } catch {
    return fallback
  }
}

/** 选一个"整"间距，让栅格在屏幕上大约 50–80 像素一格。 */
function gridStep(scale) {
  const target = 60 / scale
  const power = Math.pow(10, Math.floor(Math.log10(target)))
  for (const factor of [1, 2, 5]) {
    if (power * factor >= target) return power * factor
  }
  return power * 10
}

/**
 * 图层实际绘制色：P316 的会话级显示覆盖优先，其次默认色板。
 *
 * `overrides` 来自视口的 `layerColors`（图层行内改色）；缺省时不改变原有
 * 配色，因此旧图纸/旧截图不受影响。
 */
function colorOf(layer, overrides) {
  const custom = overrides?.[layer]
  if (typeof custom === 'string' && custom !== '') return custom
  return LAYER_COLORS[layer] ?? '#8e9aa8'
}

function drawGrid(context, toScreen, width, height, scale) {
  const step = gridStep(scale)
  const [originX, originY] = toScreen(0, 0)
  const worldLeft = (0 - originX) / scale
  const worldRight = (width - originX) / scale
  const worldTop = originY / scale
  const worldBottom = (originY - height) / scale

  context.strokeStyle = GRID_COLOR
  context.lineWidth = 1
  context.setLineDash([])
  context.beginPath()
  for (let x = Math.ceil(worldLeft / step) * step; x <= worldRight; x += step) {
    const [screenX] = toScreen(x, 0)
    context.moveTo(screenX, 0)
    context.lineTo(screenX, height)
  }
  for (let y = Math.ceil(worldBottom / step) * step; y <= worldTop; y += step) {
    const [, screenY] = toScreen(0, y)
    context.moveTo(0, screenY)
    context.lineTo(width, screenY)
  }
  context.stroke()
}

/**
 * 画一条文字图元（TEXT / MTEXT）。
 *
 * 排版（对齐 / 多行 / 换行 / 附着 / 行距）全部交给 `text-layout.js`：绘制、
 * 包围盒、拾取共用同一份规则。这里只做画布相关的事：
 *  - 世界字高 → 画布字号（世界高度 × 视口比例）；
 *  - 世界逆时针 → 画布顺时针（旋转取负角）；
 *  - 用真实字体度量喂给排版（自动换行按实际字宽，不按字数瞎猜）。
 *
 * 变换顺序与 AutoCAD 的语义一致：旋转 → 宽高比（横向缩放）→ 倾斜（剪切）。
 * 顺序写在 Canvas 的变换栈上就是 translate → rotate → scale → transform。
 */
function drawTextEntity(context, toScreen, scale, entity, styles) {
  const points = entity.points ?? []
  if (points.length < 2) return
  const textStyle =
    styles === null ? null : findTextStyle(styles.textStyles ?? [], entity.style)
  const family =
    styles === null
      ? 'system-ui, sans-serif'
      : fontStackOf(entity.fontFamily ?? textStyle?.fontFamily ?? 'txt')
  // 样式表缺失（布局纸面、外部参照、预览）时退回旧的 11px 屏幕字号：
  // 纸面单位不能当模型单位用，但文字仍要看得见。
  //
  // 有样式表时字高严格 = 世界高度 × 视口比例（AutoCAD 语义：缩小后文字跟着
  // 变小，而不是停在某个屏幕字号）。1px 只是防 0/负字号的兜底。
  const worldHeight = styles === null ? null : resolveTextHeight(entity, textStyle)
  const baseSize = worldHeight === null ? 11 : Math.max(worldHeight * scale, 1)
  const measure = (text, fontSize) => {
    context.font = `${Math.max(fontSize, 1)}px ${family}`
    if (typeof context.measureText !== 'function') {
      return { width: 0, ascent: fontSize * 0.8, descent: fontSize * 0.2 }
    }
    const metrics = context.measureText(text)
    return {
      width: Number.isFinite(metrics?.width) ? metrics.width : 0,
      ascent: Number.isFinite(metrics?.actualBoundingBoxAscent)
        ? metrics.actualBoundingBoxAscent
        : fontSize * 0.8,
      descent: Number.isFinite(metrics?.actualBoundingBoxDescent)
        ? metrics.actualBoundingBoxDescent
        : fontSize * 0.2,
    }
  }
  const layout = layoutTextEntity(entity, {
    style: textStyle,
    size: baseSize,
    measure,
    pixelsPerUnit: scale,
  })
  const [anchorX, anchorY] = toScreen(layout.anchor[0], layout.anchor[1])
  // font / textAlign / textBaseline 都进 save/restore：MTEXT 用 'top'，不能
  // 泄漏到后面的 HUD / 错误文字上（Canvas 的这些属性是全局绘状态）。
  context.save()
  context.font = `${Math.max(layout.size, 1)}px ${family}`
  context.textAlign = 'left'
  context.translate(anchorX, anchorY)
  if (layout.rotation !== 0) context.rotate(-layout.rotation)
  if (layout.widthFactor !== 1) context.scale(layout.widthFactor, 1)
  if (layout.oblique !== 0) context.transform(1, 0, Math.tan(-layout.oblique), 1, 0, 0)
  for (const line of layout.lines) {
    context.textBaseline = line.baseline
    context.fillText(line.text, line.x, line.y)
  }
  context.restore()
}

/**
 * 画一个图元（共用实体与预览）。
 *
 * `styles` 是 `{ dimStyles, textStyles }`（视口从图纸里读出的样式表）。
 * 为 `null` 时按旧行为画：文字 11px 屏幕字号、标注用旧的尺寸比例——
 * 布局空间与外部参照走这条（纸面单位不能当模型单位用）。
 */
export function strokeEntity(context, toScreen, scale, entity, color, dashed, styles = null) {
  const p = entity.points
  context.strokeStyle = color
  context.fillStyle = color
  context.setLineDash(dashed ? [5, 4] : [])

  if (entity.kind === 'line') {
    if (p.length < 4) return
    const [x1, y1] = toScreen(p[0], p[1])
    const [x2, y2] = toScreen(p[2], p[3])
    context.beginPath()
    context.moveTo(x1, y1)
    context.lineTo(x2, y2)
    context.stroke()
  } else if (entity.kind === 'circle') {
    if (p.length < 3) return
    const [cx, cy] = toScreen(p[0], p[1])
    context.beginPath()
    context.arc(cx, cy, Math.max(p[2] * scale, 0.5), 0, Math.PI * 2)
    context.stroke()
  } else if (entity.kind === 'arc') {
    if (p.length < 5) return
    const points = arcPolyline(p[0], p[1], p[2], p[3], p[4], 48)
    context.beginPath()
    for (let i = 0; i + 1 < points.length; i += 2) {
      const [x, y] = toScreen(points[i], points[i + 1])
      if (i === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    }
    context.stroke()
  } else if (entity.kind === 'polyline') {
    if (p.length < 4) return
    context.beginPath()
    for (let i = 0; i + 1 < p.length; i += 2) {
      const [x, y] = toScreen(p[i], p[i + 1])
      if (i === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    }
    context.stroke()
  } else if (entity.kind === 'point') {
    if (p.length < 2) return
    const [x, y] = toScreen(p[0], p[1])
    const arm = 4
    context.beginPath()
    context.moveTo(x - arm, y)
    context.lineTo(x + arm, y)
    context.moveTo(x, y - arm)
    context.lineTo(x, y + arm)
    context.stroke()
  } else if (entity.kind === 'text' || entity.kind === 'mtext') {
    drawTextEntity(context, toScreen, scale, entity, styles)
  } else if (entity.kind === 'dimension') {
    // DXF DIMENSION 的显示几何由 dimensions.js 现算（与命中/框选同一份）；
    // 样式参数（字高/箭头/界线/精度/比例/颜色/文字样式）在这里应用。
    for (const piece of dimensionPieces(entity, styles, { scale })) {
      strokeEntity(context, toScreen, scale, piece, piece.color ?? color, dashed, styles)
    }
  } else if (entity.kind === 'insert') {
    // INSERT 的显示几何是块定义的展开（preview 由视口在每次变更后刷新）。
    for (const piece of entity.preview ?? []) {
      strokeEntity(context, toScreen, scale, piece, color, dashed, styles)
    }
  }
  context.setLineDash([])
}

/** 画捕捉标记：端点方框、中点三角（与 AutoCAD 一致）。 */
export function drawSnapMarker(context, toScreen, snap) {
  if (snap === null) return
  const [x, y] = toScreen(snap.x, snap.y)
  context.strokeStyle = SNAP_COLOR
  context.lineWidth = 1.6
  context.beginPath()
  if (snap.type === 'endpoint') {
    const arm = 6
    context.rect(x - arm, y - arm, arm * 2, arm * 2)
  } else if (snap.type === 'midpoint') {
    const arm = 7
    context.moveTo(x, y - arm)
    context.lineTo(x + arm, y + arm)
    context.lineTo(x - arm, y + arm)
    context.closePath()
  } else if (snap.type === 'center') {
    const arm = 6
    context.arc(x, y, arm, 0, Math.PI * 2)
  } else if (snap.type === 'quadrant') {
    const arm = 7
    context.moveTo(x, y - arm)
    context.lineTo(x + arm, y)
    context.lineTo(x, y + arm)
    context.lineTo(x - arm, y)
    context.closePath()
  } else if (snap.type === 'intersection') {
    // 交点：叉（与 AutoCAD 的交叉标记一致）
    const arm = 7
    context.moveTo(x - arm, y - arm)
    context.lineTo(x + arm, y + arm)
    context.moveTo(x + arm, y - arm)
    context.lineTo(x - arm, y + arm)
  } else if (snap.type === 'perpendicular') {
    // 垂足：直角符号
    const arm = 7
    context.moveTo(x - arm, y - arm)
    context.lineTo(x - arm, y + arm)
    context.lineTo(x + arm, y + arm)
    context.moveTo(x - arm, y)
    context.lineTo(x, y)
    context.lineTo(x, y + arm)
  } else if (snap.type === 'tangent') {
    // 切点：圆 + 切线
    const arm = 6
    context.arc(x, y, arm, 0, Math.PI * 2)
    context.moveTo(x - arm, y - arm)
    context.lineTo(x + arm, y + arm)
  } else if (snap.type === 'nearest') {
    // 最近点：沙漏
    const arm = 7
    context.moveTo(x - arm, y - arm)
    context.lineTo(x + arm, y - arm)
    context.lineTo(x - arm, y + arm)
    context.lineTo(x + arm, y + arm)
    context.closePath()
  } else {
    const arm = 7
    context.moveTo(x - arm, y - arm)
    context.lineTo(x + arm, y + arm)
    context.moveTo(x + arm, y - arm)
    context.lineTo(x - arm, y + arm)
  }
  context.stroke()
  context.lineWidth = 1.2
}

/** 拾取框边长（CSS 像素），与 10px 选择容差同口径。 */
export const CROSSHAIR_PICKBOX = 10

/**
 * AutoCAD 十字光标 + 中心拾取框（画在独立的覆盖层画布上）。
 *
 * - 线与框都画两遍：深色粗线打底、白色 1px 覆盖。深/浅背景都能看清
 *   （AutoCAD 白十字 + 黑描边），画布固定的深色底不随主题变。
 * - 坐标 `+ 0.5`：1 CSS px 线落在物理像素中心，Retina 下不发虚。
 * - 全宽/全高，不裁剪；覆盖层 `pointer-events:none`，不参与命中。
 */
export function drawCrosshair(context, { x, y, width, height }) {
  context.clearRect(0, 0, width, height)
  // 屏幕坐标对齐到像素中心；矩形边同样落在 +0.5。
  const cx = Math.round(x) + 0.5
  const cy = Math.round(y) + 0.5
  const half = CROSSHAIR_PICKBOX / 2

  const trace = () => {
    context.beginPath()
    // 十字线：全宽 + 全高
    context.moveTo(0, cy)
    context.lineTo(width, cy)
    context.moveTo(cx, 0)
    context.lineTo(cx, height)
    // 拾取框：中心方框
    context.rect(cx - half, cy - half, CROSSHAIR_PICKBOX, CROSSHAIR_PICKBOX)
  }

  context.save()
  context.setLineDash([])
  // 深色描边：白线压在深色底上仍有轮廓，浅色截图/导出里也分得开
  context.strokeStyle = CROSSHAIR_DARK
  context.globalAlpha = 0.7
  context.lineWidth = 3
  trace()
  context.stroke()
  // 白色主线
  context.strokeStyle = CROSSHAIR_LIGHT
  context.globalAlpha = 0.95
  context.lineWidth = 1
  trace()
  context.stroke()
  context.restore()
}

/** 当前可见的模型图元 + 外部参照（参照以只读虚线画）。 */
function modelEntities(editor, xrefs) {
  return { native: editor.visibleEntities(), references: Array.isArray(xrefs) ? xrefs : [] }
}

/** 布局空间：纸面 + 每个视口里的模型内容 + 边框/把柄。 */
function drawLayoutSpace(context, deps) {
  const {
    layout, layoutView, paperToScreen, editor, xrefs, selectedViewportId, hover, width, height,
    paperEntities,
    layerColors,
  } = deps
  const { native, references } = modelEntities(editor, xrefs)
  const pageFill = tokenColor(context, '--bio-panel', colorOf('0', layerColors))
  const fieldFill = tokenColor(context, '--bio-field', colorOf('0', layerColors))
  const lineColor = tokenColor(context, '--bio-line', colorOf('0', layerColors))
  const [pageLeft, pageTop] = paperToScreen(0, layout.page.height)
  const [pageRight, pageBottom] = paperToScreen(layout.page.width, 0)
  context.save()
  // 纸面
  context.fillStyle = pageFill
  context.fillRect(pageLeft, pageTop, pageRight - pageLeft, pageBottom - pageTop)
  context.strokeStyle = lineColor
  context.lineWidth = 1.4
  context.strokeRect(pageLeft, pageTop, pageRight - pageLeft, pageBottom - pageTop)
  for (const viewport of layout.viewports) {
    const [left, top] = paperToScreen(viewport.x, viewport.y + viewport.height)
    const [right, bottom] = paperToScreen(viewport.x + viewport.width, viewport.y)
    const viewportWidth = right - left
    const viewportHeight = bottom - top
    context.save()
    context.beginPath()
    context.rect(left, top, viewportWidth, viewportHeight)
    context.clip()
    // 视口内容底：与纸面区分开，模型几何才看得清边界
    context.fillStyle = fieldFill
    context.fillRect(left, top, viewportWidth, viewportHeight)
    const scale = layoutView.scale * (viewport.scale > 0 ? viewport.scale : 1)
    const toViewportScreen = (x, y) => {
      const paper = modelToPaper(viewport, x, y)
      return paper === null ? [left, top] : paperToScreen(paper[0], paper[1])
    }
    const selected = selectedViewportId === viewport.id
    // 模型图元：选中集合在视口里同样高亮（只读，但仍看得见选了什么）。
    for (const entity of native) {
      const highlighted = editor.selection.has(entity.id)
      context.lineWidth = highlighted ? 2.2 : 1.2
      strokeEntity(
        context,
        toViewportScreen,
        scale,
        entity,
        highlighted ? SELECTED_COLOR : colorOf(entity.layer, layerColors),
        false,
        // 布局空间也应用样式：模型图元在视口里按同一套字高/箭头画。
        deps.styles ?? null,
      )
    }
    // 外部参照：只读虚线，颜色走 muted token
    const referenceColor = tokenColor(context, '--bio-muted', colorOf('0', layerColors))
    context.lineWidth = 1
    for (const entity of references) {
      strokeEntity(context, toViewportScreen, scale, entity, referenceColor, true, deps.styles ?? null)
    }
    context.restore()
    // 视口边框：选中时加粗 + 右下角把柄
    context.strokeStyle = selected ? SELECTED_COLOR : lineColor
    context.lineWidth = selected ? 2.2 : 1.4
    context.strokeRect(left, top, viewportWidth, viewportHeight)
    if (selected) {
      context.fillStyle = SELECTED_COLOR
      context.fillRect(right - 4, bottom - 4, 8, 8)
    }
  }
  // 图纸空间自己的图元（标题栏、表格线等）：直接按纸面坐标画，不属于任何视口。
  for (const entity of paperEntities ?? []) {
    // 纸面图元（标题栏）用纸面单位，样式参数不适用：保持旧的 11px 口径。
    strokeEntity(context, paperToScreen, layoutView.scale, entity, colorOf(entity.layer), false, null)
  }
  // 悬停提示：布局空间里告诉用户拖拽/缩放怎么用（不画十字光标）
  if (hover !== undefined && hover.worldX !== undefined && layout.viewports.length === 0) {
    context.fillStyle = tokenColor(context, '--bio-muted', colorOf('0', layerColors))
    context.font = '13px system-ui, sans-serif'
    context.fillText(t("cad.paint.there-is-no-viewport-for-this-layout-yet-click-n"), pageLeft + 16, pageTop + 24)
  }
  context.restore()
}

export function drawScene(deps) {
  const {
    context, width, height, scale, error, drawing, editor, session, hover, lastSnap,
    pendingTarget, selectionBox, drag, tool, snapOptions, snapEnabled, gridEnabled,
    hoverGrip, toScreen, hud, status, statusOverride,
    dirty,
    selectionCrossing, boxSelectPending,
    space, layout, layoutView, selectedViewportId, xrefs, paperToScreen, paperEntities,
    layerColors, styles,
  } = deps

  const w = width()
  const h = height()
  context.clearRect(0, 0, w, h)
  context.fillStyle = '#10151c'
  context.fillRect(0, 0, w, h)

  if (error) {
    context.fillStyle = '#ff6b6b'
    context.font = '13px system-ui, sans-serif'
    context.fillText(error, 16, h / 2)
    return
  }
  if (!drawing) {
    context.fillStyle = '#7d8b9a'
    context.font = '13px system-ui, sans-serif'
    context.fillText(t("cad.paint.loading-drawing"), 16, h / 2)
    return
  }

  if (space !== undefined && space !== 'model' && layout !== null && layout !== undefined) {
    drawLayoutSpace(context, {
      layout,
      layoutView: layoutView ?? { scale: 1, offsetX: 0, offsetY: 0 },
      paperToScreen: paperToScreen ?? toScreen,
      editor,
      xrefs,
      selectedViewportId,
      hover,
      width,
      height,
      paperEntities,
      layerColors,
    })
  } else {
    const { native, references } = modelEntities(editor, xrefs)
    if (gridEnabled) drawGrid(context, toScreen, w, h, scale)
    // 指针型工具：光标下的图元高亮；圆角/倒角还要把已选的第一条线标出来
    const pointerTool =
      tool === 'select' ||
      tool === 'trim' ||
      tool === 'extend' ||
      tool === 'fillet' ||
      tool === 'chamfer' ||
      tool === 'divide' ||
      tool === 'measure'
    const pointerTarget =
      pointerTool && hover.worldX !== undefined
        ? editor.hitTest(hover.worldX, hover.worldY, 8 / scale)
        : null
    for (const entity of native) {
      const selected = editor.selection.has(entity.id)
      const highlighted = entity.id === pointerTarget || entity.id === pendingTarget
      context.lineWidth = selected || highlighted ? 2.2 : 1.2
      const color =
        entity.id === pendingTarget
          ? SELECTED_COLOR
          : entity.id === pointerTarget
            ? tool === 'select'
              ? SELECT_PREVIEW_COLOR
              : TRIM_COLOR
            : selected
              ? SELECTED_COLOR
              : colorOf(entity.layer, layerColors)
      strokeEntity(context, toScreen, scale, entity, color, false, styles ?? null)
    }

    // 外部参照：只读虚线（不参与选择/编辑，但看得见、可捕捉）
    if (references.length > 0) {
      const referenceColor = tokenColor(context, '--bio-muted', colorOf('0', layerColors))
      context.lineWidth = 1
      for (const entity of references) {
        strokeEntity(context, toScreen, scale, entity, referenceColor, true, styles ?? null)
      }
    }

    // 绘制预览
    if (session !== null && session.started) {
      context.lineWidth = 1.4
      for (const preview of session.preview(hover.worldX, hover.worldY)) {
        // 预览也带样式：新标注/文字落下来的样子与最终一致。
        strokeEntity(context, toScreen, scale, preview, PREVIEW_COLOR, true, styles ?? null)
      }
    }

    // 夹点：选中图元的蓝色方块；悬停变白，拖动时红块跟着光标
    if (tool === 'select' && (drag === null || drag.mode === 'grip')) {
      const sameGrip = (left, right) =>
        left !== null &&
        left !== undefined &&
        right !== null &&
        right !== undefined &&
        left.entityId === right.entityId &&
        left.kind === right.kind &&
        left.index === right.index
      for (const grip of editor.grips()) {
        if (sameGrip(drag?.mode === 'grip' ? drag.grip : null, grip)) continue
        const [gx, gy] = toScreen(grip.x, grip.y)
        context.fillStyle = sameGrip(hoverGrip, grip) ? CROSSHAIR_LIGHT : '#4cc2ff'
        context.strokeStyle = CROSSHAIR_DARK
        context.lineWidth = 1
        context.fillRect(gx - 4, gy - 4, 8, 8)
        context.strokeRect(gx - 4, gy - 4, 8, 8)
      }
      if (drag?.mode === 'grip') {
        const [hx, hy] = toScreen(hover.worldX, hover.worldY)
        context.fillStyle = '#ff5c5c'
        context.fillRect(hx - 4, hy - 4, 8, 8)
      }
    }

    drawSnapMarker(context, toScreen, lastSnap)

    // 框选矩形：窗口（从左往右）= 蓝，交叉（从右往左）= 绿。
    // 这两个颜色与 AutoCAD 一致，用户靠颜色就能判断"会选中什么"。
    if (selectionBox !== null) {
      // 方向由视口在每次指针移动时算好（点击-点击框选没有拖拽状态）；
      // 旧拖拽字段只作为兼容兜底，正常路径不会走到。
      const toLeft =
        selectionCrossing === true ||
        (selectionCrossing === undefined &&
          drag !== null &&
          drag.mode === 'box' &&
          drag.endWorldX < drag.startWorldX)
      const color = toLeft ? '#7dffa8' : '#4cc2ff'
      const [x1, y1] = toScreen(selectionBox.minX, selectionBox.maxY)
      const [x2, y2] = toScreen(selectionBox.maxX, selectionBox.minY)
      context.save()
      context.fillStyle = toLeft ? 'rgba(125,255,168,0.12)' : 'rgba(76,194,255,0.12)'
      context.fillRect(x1, y1, x2 - x1, y2 - y1)
      context.strokeStyle = color
      context.lineWidth = 1.4
      context.setLineDash([6, 4])
      context.strokeRect(x1, y1, x2 - x1, y2 - y1)
      context.restore()
      context.setLineDash([])
    }
  }

  const inLayout = space !== undefined && space !== 'model'
  hud.textContent =
    inLayout && layout !== null && layout !== undefined
      ? t("cad.paint.p0-layout-p1-p2-viewports", { p0: String(drawing.title), p1: String(layout.name), p2: String(layout.viewports.length) })
      : `${drawing.title} · ${drawing.format.toUpperCase()} · ${drawing.backend}` +
        (tool === 'select' ? '' : ` · ${TOOLS[tool]?.hint ?? ''}`)

  const toolLabel = TOOLS[tool]?.label ?? tool
  const snapLabel = !snapEnabled
    ? t("cad.paint.off-f3")
    : [
        snapOptions.endpoint ? t("cad.commands.endpoint") : null,
        snapOptions.midpoint ? t("cad.commands.midpoint") : null,
        snapOptions.center ? t("cad.commands.center") : null,
        snapOptions.quadrant ? t("cad.paint.quadrant") : null,
        snapOptions.intersection ? t("cad.commands.intersection") : null,
        snapOptions.perpendicular ? t("cad.commands.perpendicular") : null,
        snapOptions.tangent ? t("cad.commands.tangent") : null,
        snapOptions.nearest ? t("cad.paint.recent") : null,
      ]
        .filter(Boolean)
        .join('+') || t("cad.tooltable.off")
  const layoutLabel =
    inLayout && layout !== null && layout !== undefined
      ? t("cad.paint.layout-p0p1", { p0: String(layout.name), p1: String(selectedViewportId === null || selectedViewportId === undefined ? '' : t("cad.paint.viewport-p0", { p0: String(selectedViewportId) })) })
      : t("cad.commands.model-space")
  const unsavedMark = dirty === true ? t("cad.paint.unsaved") : ''
  const baseStatus =
    t("cad.paint.tools-p0-p1-capture-p2", { p0: String(toolLabel), p1: String(layoutLabel), p2: String(snapLabel) }) +
    t("cad.paint.graph-entity-p0-p1", { p0: String(editor.visibleEntities().length), p1: String(editor.entities.length) }) +
    t("cad.paint.selected-p0-undoable-p1", { p0: String(editor.selection.size), p1: String(editor.stack.size) }) +
    // 点击-点击框选的第二步：在画布状态栏也给出提示（命令坞另有 prompt）
    (boxSelectPending === true ? t("cad.paint.specify-opposite-corner") : '')
  status.textContent = unsavedMark + (statusOverride ?? baseStatus)
}
