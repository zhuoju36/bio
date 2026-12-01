/**
 * 布局与视口模型（纯逻辑，不碰 DOM、不发请求）。
 *
 * 为什么是客户端模型而不是 DXF 布局：draft-rs 的读写只覆盖模型空间图元
 * （LINE/CIRCLE/ARC/LWPOLYLINE/…），DXF 的 LAYOUT / VIEWPORT 表既读不出也
 * 写不出。把布局**画在 DXF 里**就是伪造——所以这里如实做成"当前会话的
 * 布局视图"：
 *
 *  - 布局页（图纸）与视口是真实可编辑、可切换的，视口按比例显示模型几何；
 *  - 布局不参与 DXF 写出（`save`/`export` 只写模型空间），界面与 AI 工具都
 *    把这个限制写清楚（`layoutDxfWriteReason()`），不静默丢弃。
 *
 * 坐标系：布局页用**图纸单位**（A3 横向 420×297），原点在页面左下角，
 * 与模型空间的 y 轴方向一致（向上为正），这样渲染与夹点逻辑可以共用一套
 * 变换；视口矩形同样是左下角 + 宽高。
 */

/** 纸张预设（图纸单位 mm）。 */
export const PAGE_PRESETS = Object.freeze({
  a3: Object.freeze({ id: 'a3', label: 'A3 横向', width: 420, height: 297 }),
  a4: Object.freeze({ id: 'a4', label: 'A4 横向', width: 297, height: 210 }),
})

/** 默认纸张。 */
export const DEFAULT_PAGE = PAGE_PRESETS.a3

/** 新视口默认内缩（页面四周留 10 的边）。 */
const VIEWPORT_MARGIN = 10

/** 布局名称上限（避免面板/标签被超长名字撑爆）。 */
export const LAYOUT_NAME_LIMIT = 24

let layoutSequence = 0

/** 下一个布局 id（进程内唯一；布局不写盘，不需要持久 id）。 */
function nextLayoutId() {
  layoutSequence += 1
  return `layout-${layoutSequence}`
}

/** 新建布局页。 */
export function createLayout(name, page = DEFAULT_PAGE) {
  return {
    id: nextLayoutId(),
    name: normalizeLayoutName(name) ?? `布局${layoutSequence}`,
    page: { width: page.width, height: page.height },
    viewports: [],
  }
}

/** 名称规整：去首尾空白、压掉换行；空串返回 null（调用方给可读错误）。 */
export function normalizeLayoutName(name) {
  if (typeof name !== 'string') return null
  const trimmed = name.replace(/\s+/g, ' ').trim()
  if (trimmed === '') return null
  return trimmed.slice(0, LAYOUT_NAME_LIMIT)
}

/** 名称是否与同页之外的布局重名（不区分大小写，AutoCAD 同口径）。 */
export function layoutNameTaken(pages, name, exceptId = null) {
  const target = normalizeLayoutName(name)
  if (target === null) return false
  return pages.some(
    (page) => page.id !== exceptId && page.name.toLowerCase() === target.toLowerCase(),
  )
}

/** 找到布局页；没有返回 null。 */
export function findLayout(pages, id) {
  if (!Array.isArray(pages)) return null
  return pages.find((page) => page.id === id) ?? null
}

/** 当前激活的布局 id 是否有效（模型空间用 'model'）。 */
export function resolveSpace(pages, spaceId) {
  if (spaceId === 'model') return 'model'
  return findLayout(pages, spaceId) === null ? 'model' : spaceId
}

/**
 * 新建视口（矩形在页面内夹取）。
 *
 * `autoFit: true` 表示"第一次显示时按模型包围盒算比例与中心"，由视口在渲染
 * 前解析（纯模型不知道模型几何）。
 */
export function createViewport(layout, rect = null) {
  const page = layout.page
  const fallback = {
    x: VIEWPORT_MARGIN,
    y: VIEWPORT_MARGIN,
    width: Math.max(page.width - VIEWPORT_MARGIN * 2, 10),
    height: Math.max(page.height - VIEWPORT_MARGIN * 2, 10),
  }
  const source = rect ?? fallback
  const width = clampNumber(source.width, 5, page.width)
  const height = clampNumber(source.height, 5, page.height)
  const x = clampNumber(source.x, 0, Math.max(page.width - width, 0))
  const y = clampNumber(source.y, 0, Math.max(page.height - height, 0))
  const nextId = layout.viewports.reduce((max, viewport) => Math.max(max, viewport.id), 0) + 1
  return {
    id: nextId,
    x,
    y,
    width,
    height,
    /** 视口中心对应的模型点；`autoFit` 时第一次渲染前为空。 */
    centerX: 0,
    centerY: 0,
    /** 图纸单位 / 模型单位；`autoFit` 时第一次渲染前为空。 */
    scale: 0,
    autoFit: source.autoFit !== false,
  }
}

/** 把 `layout.viewports` 换成一个新数组（删除/替换都走这里，调用方拿到新布局）。 */
export function replaceLayout(layout, patch) {
  return { ...layout, ...patch }
}

/** 更新一个视口；不存在返回 null（调用方把 null 当"视口不见了"处理）。 */
export function updateViewport(layout, viewportId, patch) {
  let found = false
  const viewports = layout.viewports.map((viewport) => {
    if (viewport.id !== viewportId) return viewport
    found = true
    const merged = { ...viewport, ...patch }
    // 矩形始终夹在页面内：越界的视口在布局上会画到纸外，视觉上像 bug。
    const width = clampNumber(merged.width, 5, layout.page.width)
    const height = clampNumber(merged.height, 5, layout.page.height)
    return {
      ...merged,
      width,
      height,
      x: clampNumber(merged.x, 0, Math.max(layout.page.width - width, 0)),
      y: clampNumber(merged.y, 0, Math.max(layout.page.height - height, 0)),
    }
  })
  if (!found) return null
  return replaceLayout(layout, { viewports })
}

/** 删除视口；不存在返回 null。 */
export function removeViewport(layout, viewportId) {
  const viewports = layout.viewports.filter((viewport) => viewport.id !== viewportId)
  if (viewports.length === layout.viewports.length) return null
  return replaceLayout(layout, { viewports })
}

/** 视口命中的纸面点；后建的视口在上层，从后往前找。 */
export function viewportAt(layout, x, y) {
  for (let index = layout.viewports.length - 1; index >= 0; index--) {
    const viewport = layout.viewports[index]
    if (
      x >= viewport.x &&
      x <= viewport.x + viewport.width &&
      y >= viewport.y &&
      y <= viewport.y + viewport.height
    ) {
      return viewport
    }
  }
  return null
}

/**
 * 按模型包围盒给视口算比例与中心（AutoCAD 的"视口缩放至范围"）。
 *
 * @returns 更新后的视口；包围盒无效（空图）时按 1:1 居中原点。
 */
export function fitViewportToBounds(layout, viewport, bbox, padding = 0.92) {
  if (bbox === null || bbox === undefined) {
    return { ...viewport, centerX: 0, centerY: 0, scale: 1, autoFit: false }
  }
  const spanX = Math.max(bbox.maxX - bbox.minX, 1e-6)
  const spanY = Math.max(bbox.maxY - bbox.minY, 1e-6)
  const scale = Math.min((viewport.width / spanX) * padding, (viewport.height / spanY) * padding)
  return {
    ...viewport,
    centerX: (bbox.minX + bbox.maxX) / 2,
    centerY: (bbox.minY + bbox.maxY) / 2,
    scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    autoFit: false,
  }
}

/**
 * 视口里的模型坐标 → 图纸坐标。
 *
 * 返回 `null` 表示视口还没解析比例（autoFit 尚未执行）或比例非法。
 */
export function modelToPaper(viewport, x, y) {
  if (!(viewport.scale > 0)) return null
  return [
    viewport.x + viewport.width / 2 + (x - viewport.centerX) * viewport.scale,
    viewport.y + viewport.height / 2 + (y - viewport.centerY) * viewport.scale,
  ]
}

/** 图纸坐标 → 模型坐标（与 `modelToPaper` 互逆）。 */
export function paperToModel(viewport, x, y) {
  if (!(viewport.scale > 0)) return null
  return [
    viewport.centerX + (x - viewport.x - viewport.width / 2) / viewport.scale,
    viewport.centerY + (y - viewport.y - viewport.height / 2) / viewport.scale,
  ]
}

/** 视口当前比例的文字表示（`1:100`；比例非法时给 `—`）。 */
export function viewportScaleLabel(viewport) {
  if (!(viewport.scale > 0)) return '—'
  // 模型单位是图纸单位（mm），视口比例 1:n 表示"图上 1 对应模型 n"。
  const inverse = 1 / viewport.scale
  const rounded = Math.abs(inverse - Math.round(inverse)) < 1e-6 ? Math.round(inverse) : inverse
  return `1:${rounded}`
}

/** 比例输入（`1:100` / `100` / `0.01`）→ 视口 scale（图纸/模型）。 */
export function parseViewportScale(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null
  const match = /^1\s*:\s*([0-9]*\.?[0-9]+)$/.exec(trimmed)
  if (match !== null) {
    const denominator = Number(match[1])
    return denominator > 0 ? 1 / denominator : null
  }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) return null
  // 大于 1 的裸数字按"1:n"解释；0..1 按真实比例解释（与 AutoCAD 输入习惯一致）。
  return value > 1 ? 1 / value : value
}

/** 边框/纸张的夹取：非有限数按缺省值处理，避免 NaN 传进 canvas。 */
function clampNumber(value, min, max) {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : min
  return Math.min(Math.max(numeric, min), max)
}

/**
 * 布局/视口不写 DXF 的原因：所有"导出/保存"路径共用这一句，避免两处漂移。
 */
export function layoutDxfWriteReason() {
  return '布局与视口只存在于当前会话：draft-rs 没有 DXF LAYOUT / VIEWPORT 读写能力，保存只写模型空间（不伪造布局）'
}

/** 组不写 DXF 的原因（编组是选择集，不是 DXF 实体）。 */
export function groupDxfWriteReason() {
  return '编组只存在于当前会话：draft-rs 没有 DXF GROUP 字典读写能力，保存只写图元'
}
