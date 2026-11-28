/**
 * 框选与选择集合的**纯函数层**（M7）。
 *
 * 规则（Rhino 式）：
 *  - 左 → 右拖出矩形 = **窗口选择**：对象完全落在矩形内才选中；
 *  - 右 → 左拖出矩形 = **交叉选择**：对象与矩形相交（或有点落在矩形内）即选中；
 *  - 只处理 ByLayer 可见、未锁定对象；
 *  - 对象几何用 `objectOutline`（点/曲线采样/面角点/网格包围盒）近似：
 *    曲线被采样成折线，窗口选择因此是“采样点全部包含”，与真实曲线的差异远小于
 *    一个像素；网格用包围盒而不是逐顶点投影，避免大网格每次框选都卡。
 *
 * 投影用 `projectPointToScreen`（与视口/验收同一份口径）；相机后方的点（w<=0）
 * 直接跳过该对象——不能证明“完全包含”的对象不该被窗口选中。
 *
 * 本文件不碰 DOM/three，窗口/交叉判定可在 Node 里直接断言。
 */

import {
  effectiveGeoStyle,
  findObject,
  isArchDocument,
  objectOutline,
  projectPointToScreen,
} from './geo-model.js'

/** 屏幕坐标容差（px）：矩形边界上的点算命中，避免浮点把擦边对象漏掉。 */
const RECT_TOLERANCE_PX = 0.5

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFinitePoint(point) {
  return isRecord(point) && Number.isFinite(point.x) && Number.isFinite(point.y)
}

/**
 * 拖拽起止点 → 规范化矩形 + 选择模式。
 *
 * @param {{x:number,y:number}} start
 * @param {{x:number,y:number}} end
 * @returns {{left:number,right:number,top:number,bottom:number,crossing:boolean,width:number,height:number}|null}
 */
export function rectFromDrag(start, end) {
  if (!isFinitePoint(start) || !isFinitePoint(end)) return null
  const left = Math.min(start.x, end.x)
  const right = Math.max(start.x, end.x)
  const top = Math.min(start.y, end.y)
  const bottom = Math.max(start.y, end.y)
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    // 右 → 左拖拽 = 交叉选择；左 → 右（含竖直拖拽）= 窗口选择。
    crossing: end.x < start.x,
  }
}

function pointInRect(x, y, rect, tolerance) {
  return (
    x >= rect.left - tolerance &&
    x <= rect.right + tolerance &&
    y >= rect.top - tolerance &&
    y <= rect.bottom + tolerance
  )
}

function orientation(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** 线段相交（含共线重叠/端点接触）。 */
function segmentsIntersect(a, b, c, d) {
  const o1 = orientation(a, b, c)
  const o2 = orientation(a, b, d)
  const o3 = orientation(c, d, a)
  const o4 = orientation(c, d, b)
  if (o1 === 0 || o2 === 0 || o3 === 0 || o4 === 0) {
    // 共线时用包围盒重叠判断（退化线段也不漏）。
    const overlap = (p, q, r) =>
      Math.min(p.x, q.x) <= r.x + 1e-9 &&
      r.x <= Math.max(p.x, q.x) + 1e-9 &&
      Math.min(p.y, q.y) <= r.y + 1e-9 &&
      r.y <= Math.max(p.y, q.y) + 1e-9
    if (o1 === 0 && overlap(a, b, c)) return true
    if (o2 === 0 && overlap(a, b, d)) return true
    if (o3 === 0 && overlap(c, d, a)) return true
    if (o4 === 0 && overlap(c, d, b)) return true
    return false
  }
  return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0
}

/** 线段是否与矩形相交（端点在内、或穿过四条边之一）。 */
function segmentIntersectsRect(a, b, rect, tolerance) {
  if (pointInRect(a.x, a.y, rect, tolerance) || pointInRect(b.x, b.y, rect, tolerance)) {
    return true
  }
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ]
  for (let index = 0; index < corners.length; index += 1) {
    const from = corners[index]
    const to = corners[(index + 1) % corners.length]
    if (segmentsIntersect(a, b, from, to)) return true
  }
  return false
}

/**
 * 矩形框选：返回命中的对象 id（文档顺序）。
 *
 * @param {object} document
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width 画布 CSS 宽
 * @param {number} height 画布 CSS 高
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} drag 画布内 CSS 坐标
 * @param {{tolerance?:number}} [options]
 * @returns {{ids:string[], mode:'window'|'crossing', rect:object|null}}
 */
export function selectInRect(document, viewProjection, width, height, drag, options = {}) {
  const rect = rectFromDrag(drag?.start, drag?.end)
  if (!isArchDocument(document) || rect === null) {
    return { ids: [], mode: 'window', rect }
  }
  const tolerance = Number.isFinite(options.tolerance) ? options.tolerance : RECT_TOLERANCE_PX
  const ids = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const style = effectiveGeoStyle(document, object)
    if (!style.visible || style.locked) continue
    const outline = objectOutline(document, object)
    if (outline === null || outline.points.length === 0) continue
    const projected = []
    let behindCamera = false
    for (const point of outline.points) {
      const screen = projectPointToScreen(point, viewProjection, width, height)
      if (screen === null) {
        behindCamera = true
        break
      }
      projected.push(screen)
    }
    // 相机后方：无法判断“完全包含”，窗口选择跳过；交叉选择也没有可靠投影，一起跳过。
    if (behindCamera || projected.length === 0) continue
    if (rect.crossing) {
      let selected = projected.some((screen) => pointInRect(screen.x, screen.y, rect, tolerance))
      if (!selected) {
        const vertices = outline.closed === true ? [...projected, projected[0]] : projected
        for (let index = 1; index < vertices.length; index += 1) {
          if (segmentIntersectsRect(vertices[index - 1], vertices[index], rect, tolerance)) {
            selected = true
            break
          }
        }
      }
      if (selected) ids.push(object.id)
      continue
    }
    if (projected.every((screen) => pointInRect(screen.x, screen.y, rect, tolerance))) {
      ids.push(object.id)
    }
  }
  return { ids, mode: rect.crossing ? 'crossing' : 'window', rect }
}

/**
 * 全选目标：ByLayer 可见且未锁定的对象 id（文档顺序）。
 *
 * @param {object} document
 * @returns {string[]}
 */
export function selectableObjectIds(document) {
  if (!isArchDocument(document)) return []
  const ids = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    const style = effectiveGeoStyle(document, object)
    if (style.visible && !style.locked) ids.push(object.id)
  }
  return ids
}

/**
 * 反选：可见未锁定对象里、不在当前选择中的那些（文档顺序）。
 *
 * 只反选“可被选择”的对象：隐藏/锁定对象既不能选也不该出现在反选结果里。
 */
export function invertSelection(document, selectedIds) {
  const selected = new Set(
    Array.isArray(selectedIds)
      ? selectedIds.filter((id) => typeof id === 'string' && id !== '')
      : [],
  )
  return selectableObjectIds(document).filter((id) => !selected.has(id))
}

/** 选择里第一个仍存在于文档中的对象 id（主选择兜底，命令层用）。 */
export function firstExistingId(document, ids) {
  if (!isArchDocument(document) || !Array.isArray(ids)) return null
  for (const id of ids) {
    if (typeof id === 'string' && findObject(document, id) !== undefined) return id
  }
  return null
}
