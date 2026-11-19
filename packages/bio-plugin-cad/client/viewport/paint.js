/**
 * 绘制：把图元、预览、捕捉标记与框选画到 Canvas 上。
 *
 * 只读状态，不修改任何东西——因此可以从面板里独立出来，
 * 参数就是它需要的全部（没有隐藏的闭包依赖）。
 */
import { arcPolyline } from '../geometry.js'
import { TOOLS } from '../tools.js'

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

function colorOf(layer) {
  return LAYER_COLORS[layer] ?? '#8e9aa8'
}

// ── 绘制 ──────────────────────────────────────────────────
/** 画一个图元（共用实体与预览）。 */
export function strokeEntity(context, toScreen, scale, entity, color, dashed) {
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
  } else if (entity.kind === 'text') {
    if (p.length < 2) return
    const [x, y] = toScreen(p[0], p[1])
    context.font = '11px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(entity.text ?? '', x, y)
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
  } else if (snap.type === 'intersection') {
    // 交点：叉（与 AutoCAD 的交叉标记一致）
    const arm = 7
    context.moveTo(x - arm, y - arm)
    context.lineTo(x + arm, y + arm)
    context.moveTo(x + arm, y - arm)
    context.lineTo(x - arm, y + arm)
  } else {
    const arm = 7
    context.moveTo(x, y - arm)
    context.lineTo(x + arm, y + arm)
    context.lineTo(x - arm, y + arm)
    context.closePath()
  }
  context.stroke()
  context.lineWidth = 1.2
}

export function drawScene(deps) {
  const {
    context, width, height, scale, error, drawing, editor, session, hover, lastSnap,
    pendingTarget, selectionBox, drag, tool, snapOptions, toScreen, hud, status,
    statusOverride,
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
    context.fillText('正在读取图纸…', 16, h / 2)
    return
  }

  const visible = editor.visibleEntities()
  // 指针型工具：光标下的图元高亮；圆角/倒角还要把已选的第一条线标出来
  const pointerTool =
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
  for (const entity of visible) {
    const selected = editor.selection.has(entity.id)
    const highlighted = entity.id === pointerTarget || entity.id === pendingTarget
    context.lineWidth = selected || highlighted ? 2.2 : 1.2
    const color =
      entity.id === pendingTarget
        ? SELECTED_COLOR
        : entity.id === pointerTarget
          ? TRIM_COLOR
          : selected
            ? SELECTED_COLOR
            : colorOf(entity.layer)
    strokeEntity(context, toScreen, scale, entity, color, false)
  }

  // 绘制预览
  if (session !== null && session.started) {
    context.lineWidth = 1.4
    for (const preview of session.preview(hover.worldX, hover.worldY)) {
      strokeEntity(context, toScreen, scale, preview, PREVIEW_COLOR, true)
    }
  }

  drawSnapMarker(context, toScreen, lastSnap)

  // 框选矩形：窗口（从左往右）= 蓝，交叉（从右往左）= 绿。
  // 这两个颜色与 AutoCAD 一致，用户靠颜色就能判断"会选中什么"。
  if (selectionBox !== null) {
    const toLeft = drag !== null && drag.mode === 'box' && drag.endWorldX < drag.startWorldX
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

  hud.textContent =
    `${drawing.title} · ${drawing.format.toUpperCase()} · ${drawing.backend}` +
    (tool === 'select' ? '' : ` · ${TOOLS[tool]?.hint ?? ''}`)

  const toolLabel = TOOLS[tool]?.label ?? tool
  const snapLabel =
    [
      snapOptions.endpoint ? '端点' : null,
      snapOptions.midpoint ? '中点' : null,
      snapOptions.intersection ? '交点' : null,
    ]
      .filter(Boolean)
      .join('+') || '关'
  status.textContent =
    statusOverride ??
    `工具 ${toolLabel} · 捕捉 ${snapLabel}` +
      ` · 图元 ${visible.length}/${editor.entities.length}` +
      ` · 选中 ${editor.selection.size} · 可撤销 ${editor.stack.size}`
}
