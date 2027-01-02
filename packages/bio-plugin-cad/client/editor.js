/**
 * 图纸编辑模型。
 *
 * 撤销/重做**复用 bio-core 的 `CommandStack`** —— 核心里已经有这套机制，
 * 没有必要为图纸再写一套（见 ADR-0011 §6）。
 *
 * 编辑模型只处理**几何**，不知道梁、墙、管。把哪些线解读成构件，
 * 是专业插件的事（见 ADR-0011 §7）。
 */
import { CommandStack, defineCommand } from '@building-in-one/bio-core'

import {
  chamferLines,
  distance,
  distanceToEntity,
  dividePositions,
  filletLines,
  measurePositions,
  mirrorEntity,
  normalizeAngle,
  translateEntity,
  projectPointOnSegment,
  rotateEntity,
  scaleEntity,
} from './geometry.js'
import { entityIntersections, rayIntersections } from './intersect.js'
import { offsetEntityGeometry } from './geometry/offset.js'
import { t } from './i18n.js'

/** 角度/参数判定的统一容差。 */
const BREAK_EPS = 1e-9
/** 整圆。 */
const TWO_PI = Math.PI * 2

/**
 * 夹点拉伸后的新 `points`；几何退化时返回 `null`。
 *
 * 约定：端点/顶点/象限点直接改坐标；圆心、中点、点对象属于"整体移动"，
 * 由 `gripPreview` 统一按位移处理。
 */
function stretchedPoints(entity, grip, x, y) {
  const p = entity.points
  if (entity.kind === 'line' && p.length >= 4) {
    const next = [...p]
    if (grip.index === 0) {
      next[0] = x
      next[1] = y
    } else {
      next[2] = x
      next[3] = y
    }
    return distance(next[0], next[1], next[2], next[3]) > BREAK_EPS ? next : null
  }
  if (entity.kind === 'circle' && p.length >= 3) {
    const r = distance(p[0], p[1], x, y)
    return r > BREAK_EPS ? [p[0], p[1], r] : null
  }
  if (entity.kind === 'arc' && p.length >= 5) {
    // 端点沿圆周滑动：保留圆心与半径，只改对应角度
    const angle = normalizeAngle(Math.atan2(y - p[1], x - p[0]))
    const next = [...p]
    if (grip.index === 0) next[3] = angle
    else next[4] = angle
    return next
  }
  if (entity.kind === 'polyline' && p.length >= 4) {
    const next = [...p]
    const index = grip.index * 2
    if (index + 1 >= next.length) return null
    next[index] = x
    next[index + 1] = y
    return next
  }
  if (entity.kind === 'point' || entity.kind === 'text') {
    return [x, y]
  }
  return null
}

/** 圆弧的跨度（0 表示整圆，见 `arcPolyline` 的同一约定）。 */
function arcSpan(startAngle, endAngle) {
  const span = normalizeAngle(endAngle - startAngle)
  return span < BREAK_EPS ? TWO_PI : span
}

/** 角度相对起点角的偏移（0..2π）。 */
function arcOffset(angle, startAngle) {
  return normalizeAngle(angle - startAngle)
}

/** 多段线的顶点数。 */
function vertexCount(points) {
  return Math.floor(points.length / 2)
}

/** 多段线第 index 个顶点。 */
function vertexAt(points, index) {
  return [points[index * 2], points[index * 2 + 1]]
}

/**
 * 多段线上"全局参数 u"处的点。
 *
 * `u = 段号 + 段内参数`：u=0 是首顶点，u=n-1 是末顶点，u=1.5 是第 2 段中点。
 * 有了统一参数，单点打断和两点打断可以共用同一套切分逻辑。
 */
function pointAtPolylineParam(points, u) {
  const last = vertexCount(points) - 1
  if (u <= 0) return vertexAt(points, 0)
  if (u >= last) return vertexAt(points, last)
  const segment = Math.floor(u)
  const t = u - segment
  const [ax, ay] = vertexAt(points, segment)
  const [bx, by] = vertexAt(points, segment + 1)
  return [ax + (bx - ax) * t, ay + (by - ay) * t]
}

/** 截取多段线 [uFrom, uTo] 的一段（端点落在段中间时插值补点）。 */
function slicePolyline(points, uFrom, uTo) {
  const last = vertexCount(points) - 1
  const lo = Math.max(0, Math.min(uFrom, uTo))
  const hi = Math.min(last, Math.max(uFrom, uTo))
  if (hi - lo <= BREAK_EPS) return []

  const out = [...pointAtPolylineParam(points, lo)]
  for (let index = Math.floor(lo) + 1; index <= Math.ceil(hi) - 1; index++) {
    out.push(...vertexAt(points, index))
  }
  out.push(...pointAtPolylineParam(points, hi))
  return out
}

/** 在多段线上定位一点：返回最近一段的全局参数 u 与距离。 */
function locateOnPolyline(points, x, y) {
  let best = null
  for (let index = 0; index + 3 < points.length; index += 2) {
    const projection = projectPointOnSegment(
      x,
      y,
      points[index],
      points[index + 1],
      points[index + 2],
      points[index + 3],
    )
    const distance = Math.hypot(x - projection.x, y - projection.y)
    if (best === null || distance < best.distance) {
      best = { distance, u: index / 2 + projection.t }
    }
  }
  return best
}

/**
 * 在一点把图元切开，返回切出的图元（`{ kind, points }[]`）。
 *
 * 返回空数组 = 该位置切不了（落在端点、圆只支持两点打断、图元没有几何）。
 */
function splitEntityAt(target, x, y) {
  const p = target.points
  switch (target.kind) {
    case 'line': {
      const projection = projectPointOnSegment(x, y, p[0], p[1], p[2], p[3])
      if (projection.t <= BREAK_EPS || projection.t >= 1 - BREAK_EPS) return []
      const point = [projection.x, projection.y]
      return [
        { kind: 'line', points: [p[0], p[1], ...point] },
        { kind: 'line', points: [...point, p[2], p[3]] },
      ]
    }
    case 'polyline': {
      const located = locateOnPolyline(p, x, y)
      if (located === null) return []
      const last = vertexCount(p) - 1
      if (located.u <= BREAK_EPS || located.u >= last - BREAK_EPS) return []
      const head = slicePolyline(p, 0, located.u)
      const tail = slicePolyline(p, located.u, last)
      if (head.length < 4 || tail.length < 4) return []
      return [
        { kind: 'polyline', points: head },
        { kind: 'polyline', points: tail },
      ]
    }
    case 'arc': {
      const span = arcSpan(p[3], p[4])
      const offset = arcOffset(Math.atan2(y - p[1], x - p[0]), p[3])
      if (offset <= BREAK_EPS || offset >= span - BREAK_EPS) return []
      const middle = normalizeAngle(p[3] + offset)
      return [
        { kind: 'arc', points: [p[0], p[1], p[2], p[3], middle] },
        { kind: 'arc', points: [p[0], p[1], p[2], middle, p[4]] },
      ]
    }
    default:
      // 圆 / 点 / 文字没有"在一点断开"的语义
      return []
  }
}

/**
 * 删掉两点之间的部分，返回**剩下的**图元。
 *
 * 与 `splitEntityAt` 的差别：这里会丢材料，所以两端都可能为空。
 * 圆只支持这一种打断——断开一个圆就是把它变成一段弧。
 */
function cutEntityBetween(target, ax, ay, bx, by) {
  const p = target.points
  switch (target.kind) {
    case 'line': {
      const first = projectPointOnSegment(ax, ay, p[0], p[1], p[2], p[3])
      const second = projectPointOnSegment(bx, by, p[0], p[1], p[2], p[3])
      const lo = Math.min(first.t, second.t)
      const hi = Math.max(first.t, second.t)
      if (hi - lo <= BREAK_EPS) return null
      const at = (t) => [p[0] + (p[2] - p[0]) * t, p[1] + (p[3] - p[1]) * t]
      const pieces = []
      if (lo > BREAK_EPS) pieces.push({ kind: 'line', points: [p[0], p[1], ...at(lo)] })
      if (hi < 1 - BREAK_EPS) pieces.push({ kind: 'line', points: [...at(hi), p[2], p[3]] })
      return pieces
    }
    case 'polyline': {
      const first = locateOnPolyline(p, ax, ay)
      const second = locateOnPolyline(p, bx, by)
      if (first === null || second === null) return null
      const lo = Math.min(first.u, second.u)
      const hi = Math.max(first.u, second.u)
      if (hi - lo <= BREAK_EPS) return null
      const last = vertexCount(p) - 1
      const pieces = []
      const head = slicePolyline(p, 0, lo)
      const tail = slicePolyline(p, hi, last)
      if (head.length >= 4) pieces.push({ kind: 'polyline', points: head })
      if (tail.length >= 4) pieces.push({ kind: 'polyline', points: tail })
      return pieces
    }
    case 'arc': {
      const span = arcSpan(p[3], p[4])
      const first = arcOffset(Math.atan2(ay - p[1], ax - p[0]), p[3])
      const second = arcOffset(Math.atan2(by - p[1], bx - p[0]), p[3])
      const lo = Math.min(first, second)
      const hi = Math.max(first, second)
      if (hi - lo <= BREAK_EPS) return null
      const pieces = []
      if (lo > BREAK_EPS) {
        pieces.push({ kind: 'arc', points: [p[0], p[1], p[2], p[3], normalizeAngle(p[3] + lo)] })
      }
      if (hi < span - BREAK_EPS) {
        pieces.push({ kind: 'arc', points: [p[0], p[1], p[2], normalizeAngle(p[3] + hi), p[4]] })
      }
      return pieces
    }
    case 'circle': {
      // 圆只有"逆时针去掉两点之间那一段"这一种解释，
      // 剩下的部分是另一个方向的那段弧——正好对应 AutoCAD 把圆打断成弧。
      const first = normalizeAngle(Math.atan2(ay - p[1], ax - p[0]))
      const second = normalizeAngle(Math.atan2(by - p[1], bx - p[0]))
      const removed = normalizeAngle(second - first)
      if (removed <= BREAK_EPS || removed >= TWO_PI - BREAK_EPS) return null
      return [{ kind: 'arc', points: [p[0], p[1], p[2], second, first] }]
    }
    default:
      return null
  }
}

/** 图元的一维参数跨度：线 0..1、多段线 0..n-1、弧/圆按角度。 */
function paramSpan(target) {
  const p = target.points
  switch (target.kind) {
    case 'line':
      return 1
    case 'polyline':
      return vertexCount(p) - 1
    case 'arc':
      return arcSpan(p[3], p[4])
    case 'circle':
      return TWO_PI
    default:
      return 0
  }
}

/**
 * 点在图元上的参数。
 *
 * 修剪要靠它回答"点击落在哪一段"——只比较点的位置是不够的，
 * 必须换算到同一条参数轴上。
 */
function paramAt(target, x, y) {
  const p = target.points
  switch (target.kind) {
    case 'line':
      return projectPointOnSegment(x, y, p[0], p[1], p[2], p[3]).t
    case 'polyline': {
      const located = locateOnPolyline(p, x, y)
      return located === null ? 0 : located.u
    }
    case 'arc':
      return arcOffset(Math.atan2(y - p[1], x - p[0]), p[3])
    case 'circle':
      return normalizeAngle(Math.atan2(y - p[1], x - p[0]))
    default:
      return 0
  }
}

/** 参数处的点（区间端点没有交点时用它补端点）。 */
function paramToPoint(target, param) {
  const p = target.points
  switch (target.kind) {
    case 'line': {
      const t = Math.max(0, Math.min(1, param))
      return [p[0] + (p[2] - p[0]) * t, p[1] + (p[3] - p[1]) * t]
    }
    case 'polyline':
      return pointAtPolylineParam(p, param)
    case 'arc': {
      const angle = p[3] + param
      return [p[0] + p[2] * Math.cos(angle), p[1] + p[2] * Math.sin(angle)]
    }
    case 'circle': {
      const angle = param
      return [p[0] + p[2] * Math.cos(angle), p[1] + p[2] * Math.sin(angle)]
    }
    default:
      return [0, 0]
  }
}

/** 沿射线找最近的边界命中点（`null` = 该方向没有边界）。 */
function firstRayHit(origin, direction, boundaries) {
  let best = null
  for (const boundary of boundaries) {
    const [hit] = rayIntersections(origin, direction, boundary)
    if (hit !== undefined && (best === null || hit.t < best.t)) best = hit
  }
  return best
}

/** 线段延伸：把点击端沿直线延长到最近的边界。 */
function extendLinePoints(target, x, y, boundaries) {
  const [x1, y1, x2, y2] = target.points
  const nearStart = distance(x, y, x1, y1) <= distance(x, y, x2, y2)
  const origin = nearStart ? { x: x1, y: y1 } : { x: x2, y: y2 }
  // 射线朝"外侧"：起点端朝远离终点的方向，终点端反之
  const direction = nearStart ? { x: x1 - x2, y: y1 - y2 } : { x: x2 - x1, y: y2 - y1 }
  const hit = firstRayHit(origin, direction, boundaries)
  if (hit === null) return null
  return nearStart ? [hit.x, hit.y, x2, y2] : [x1, y1, hit.x, hit.y]
}

/** 多段线延伸：沿首/末段方向把端点延长到最近的边界。 */
function extendPolylinePoints(target, x, y, boundaries) {
  const p = target.points
  const count = vertexCount(p)
  if (count < 2) return null

  const first = vertexAt(p, 0)
  const last = vertexAt(p, count - 1)
  const nearStart = distance(x, y, first[0], first[1]) <= distance(x, y, last[0], last[1])
  const origin = nearStart ? first : last
  const neighbor = nearStart ? vertexAt(p, 1) : vertexAt(p, count - 2)
  const direction = { x: origin[0] - neighbor[0], y: origin[1] - neighbor[1] }
  const hit = firstRayHit({ x: origin[0], y: origin[1] }, direction, boundaries)
  if (hit === null) return null

  const points = [...p]
  if (nearStart) {
    points[0] = hit.x
    points[1] = hit.y
  } else {
    points[points.length - 2] = hit.x
    points[points.length - 1] = hit.y
  }
  return points
}

/**
 * 圆弧延伸：把点击端沿**同一个圆**延长到最近的边界。
 *
 * 弧占的角度区间是 `[0, span]`（相对起点角），延伸方向是补集 `(span, 2π)`：
 * 终点端取补集里离 span 最近的角度，起点端取离 2π 最近的角度。
 */
function extendArcPoints(target, x, y, boundaries) {
  const [cx, cy, radius, start, end] = target.points
  const span = arcSpan(start, end)
  const startPoint = [cx + radius * Math.cos(start), cy + radius * Math.sin(start)]
  const endPoint = [cx + radius * Math.cos(end), cy + radius * Math.sin(end)]
  const nearStart = distance(x, y, startPoint[0], startPoint[1]) <= distance(x, y, endPoint[0], endPoint[1])

  // 用"整圆 × 边界"求交，再按角度挑延伸方向上最近的那个
  const fullCircle = { kind: 'circle', points: [cx, cy, radius] }
  let best = null
  for (const boundary of boundaries) {
    for (const point of entityIntersections(fullCircle, boundary)) {
      const offset = normalizeAngle(Math.atan2(point.y - cy, point.x - cx) - start)
      // 落在弧自身区间上的交点不是"延伸目标"
      if (offset <= span + BREAK_EPS || offset >= TWO_PI - BREAK_EPS) continue
      const advance = nearStart ? TWO_PI - offset : offset - span
      if (best === null || advance < best.advance) best = { advance, offset }
    }
  }
  if (best === null) return null

  const targetAngle = normalizeAngle(start + best.offset)
  return nearStart ? [cx, cy, radius, targetAngle, end] : [cx, cy, radius, start, targetAngle]
}

/**
 * 把图元输入规范成编辑器图元：**保留所有字段**，只重写 id/points。
 *
 * P6.2 起图元带可选字段（points3d / loops / …），P317 又加了
 * insert / dimension / viewport 的字段。旧实现只挑 kind/layer/points/text，
 * 会在载入/新增时把新字段悄悄丢掉——保存后就真的没了。这里用展开保留，
 * 只对 `points` 做拷贝（避免调用方数组被原地改）。
 */
function normalizeEntityInput(input, id, defaultLayer) {
  return {
    ...input,
    id,
    layer: input.layer ?? defaultLayer,
    points: Array.isArray(input.points) ? [...input.points] : [],
    ...(input.text !== undefined ? { text: input.text } : {}),
  }
}

/** 图纸单位（DXF `$INSUNITS`）：只接受 0..20 的已定义代码；其它值视为未声明。 */
function normalizeInsunits(value) {
  return Number.isInteger(value) && value >= 0 && value <= 20 ? value : undefined
}

/**
 * 图纸编辑器。
 *
 * 状态变化通过 `version` 递增通知视图，视图不必自己比对数据。
 */
export class DraftEditor {
  constructor() {
    /** @type {Array<{id:number, kind:string, layer:string, points:number[], text?:string}>} */
    this.entities = []
    this.selection = new Set()
    this.stack = new CommandStack()
    this.version = 0
    this.nextId = 1
    /**
     * 图层级隐藏：**视图状态**，不进撤销栈、不写盘（AutoCAD 的图层关/冻结同口径）。
     *
     * 与 `hiddenEntities` 是两条并列真相：显示/隐藏图层不影响对象级隐藏，
     * `cad.show_all` 只清对象级、不动这里。
     */
    this.hiddenLayers = new Set()
    /**
     * 对象级隐藏：同样是**视图状态**（不写 DXF、不进 transaction）。
     *
     * 与三维不同：三维对象的 `style.visible` 是持久化文档数据（可 undo），
     * 二维 DXF 没有对象级显隐通道，所以这里只是"用户眼前不画/不可拾取"，
     * 保存再打开不会残留。隐藏后同时把该对象移出选中集（避免"看不见却能动"）。
     */
    this.hiddenEntities = new Set()
    this.inkLayer = t("cad.editor.beam")
    /**
     * 图纸单位（DXF `$INSUNITS`，0..20；`undefined` = 文件没声明）。
     *
     * 这是**文档级解释语义**，不是图元属性：改它不缩放任何几何。
     */
    this.insunits = undefined
    /** 变化回调 */
    this.listeners = new Set()
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  #changed() {
    this.version++
    for (const fn of [...this.listeners]) {
      try {
        fn(this)
      } catch (error) {
        console.error('[draft] 监听器失败', error)
      }
    }
  }

  /** 载入图纸，清空历史。 */
  load(drawing) {
    this.entities = drawing.entities.map((entity) => normalizeEntityInput(entity, this.nextId++))
    this.layers = drawing.layers
    this.insunits = normalizeInsunits(drawing.insunits)
    this.selection.clear()
    // 新图元会重新编号：旧的对象级隐藏 id 不再有意义，必须丢弃。
    this.hiddenEntities.clear()
    this.stack.clear()
    this.#changed()
  }

  /**
   * 直接替换图元表与选择集（块编辑器进出时用）。
   *
   * 与 `load` 的区别：**保留现有 id 与撤销栈**。块编辑退出时必须原样还原文
   * 档的图元 id（编组、选择集、场景句柄都按 id 引用），不能重新编号。
   */
  replaceEntities(entities, selection = []) {
    this.entities = entities
    this.selection = new Set(selection)
    this.#changed()
  }

  /**
   * 把一段"直接改模型 + 返回逆操作"的逻辑包成一条可撤销命令。
   *
   * 块定义不在 `entities` 里（它是文档级结构），但它的修改同样要进撤销栈。
   * `apply` 自行完成改动并返回撤销函数；这里统一负责通知视图。
   */
  transaction(label, apply) {
    this.stack.run(
      defineCommand(label, () => {
        const undo = apply()
        this.#changed()
        return () => {
          if (typeof undo === 'function') undo()
          this.#changed()
        }
      }),
    )
  }

  /**
   * 设置图纸单位（DXF `$INSUNITS`）。
   *
   * 单位是图纸的**解释语义**：这里只改文档字段，**不缩放任何图元**
   * （要真正换单位请重画或显式缩放）。一次调用 = 一个撤销步；相同值不写历史。
   *
   * @param {number} units 0..20 的 DXF INSUNITS 代码（0 = 无单位）
   * @returns {boolean} 是否真的改了
   */
  setUnits(units) {
    if (!Number.isInteger(units) || units < 0 || units > 20) {
      throw new Error(
        t("cad.editor.invalid-drawing-units-only-standard-drawing-unit"),
      )
    }
    if (this.insunits === units) return false
    const previous = this.insunits
    this.transaction(t("cad.tooltable.set-drawing-units"), () => {
      this.insunits = units
      return () => {
        this.insunits = previous
      }
    })
    return true
  }

  /**
   * 当前**可见**图元：图层未隐藏、且对象自身未被隐藏。
   *
   * 绘制、命中测试、框选、捕捉、全选都走这里——因此两条隐藏真相
   * （图层级 + 对象级）对"能不能看见/选中/捕捉"是同一口径。
   */
  visibleEntities() {
    return this.entities.filter(
      (entity) => !this.hiddenLayers.has(entity.layer) && !this.hiddenEntities.has(entity.id),
    )
  }

  /** 当前被对象级隐藏的图元数（只算仍存在的 id）。 */
  hiddenObjectCount() {
    let count = 0
    for (const entity of this.entities) if (this.hiddenEntities.has(entity.id)) count += 1
    return count
  }

  /** 隐藏集合里仍存在的 id（升序；`hiddenObjectCount()` 的同源读侧）。 */
  hiddenEntityIds() {
    return this.entities
      .filter((entity) => this.hiddenEntities.has(entity.id))
      .map((entity) => entity.id)
      .sort((a, b) => a - b)
  }

  /**
   * 对象级隐藏若干图元（**视图状态**：不写盘、不进撤销栈）。
   *
   * @returns 实际新增隐藏的图元数（已隐藏的不重复计数）
   */
  hideEntities(ids) {
    const known = new Set(this.entities.map((entity) => entity.id))
    let added = 0
    for (const id of new Set(ids)) {
      if (this.hiddenEntities.has(id) || !known.has(id)) continue
      this.hiddenEntities.add(id)
      added += 1
    }
    if (added === 0) return 0
    this.#pruneSelectionToVisible()
    this.#changed()
    return added
  }

  /**
   * 隔离：只保留给定图元可见，其余全部对象级隐藏（视图状态，不进撤销栈）。
   *
   * 与 `hideEntities` 一样会清掉被隐藏对象的选中项；给定目标自身不会被隐藏，
   * 因此"隔离后只显示这些"这条语义可重复调用（幂等）。
   *
   * @returns 隔离后仍被对象级隐藏的图元数
   */
  isolateEntities(ids) {
    const keep = new Set(ids)
    const next = new Set()
    for (const entity of this.entities) if (!keep.has(entity.id)) next.add(entity.id)
    let same = next.size === this.hiddenEntities.size
    if (same) {
      for (const id of next) {
        if (!this.hiddenEntities.has(id)) {
          same = false
          break
        }
      }
    }
    if (!same) {
      this.hiddenEntities = next
      this.#pruneSelectionToVisible()
      this.#changed()
    }
    return this.hiddenObjectCount()
  }

  /**
   * 清空**对象级**隐藏（视图状态，不进撤销栈）。
   *
   * **不动** `hiddenLayers`：图层级显示/隐藏是另一条真相，归图层工具管。
   *
   * @returns 恢复显示的图元数
   */
  showAllHiddenEntities() {
    const restored = this.hiddenObjectCount()
    if (restored === 0) return 0
    this.hiddenEntities.clear()
    this.#changed()
    return restored
  }

  /** 隐藏后清理选中集：与 `setLayerVisible` 隐藏图层时的口径一致。 */
  #pruneSelectionToVisible() {
    if (this.selection.size === 0) return
    const visible = new Set(this.visibleEntities().map((entity) => entity.id))
    const next = new Set([...this.selection].filter((id) => visible.has(id)))
    if (next.size !== this.selection.size) this.selection = next
  }

  /** 图元被删除/撤销后，隐藏集合里可能留下不存在的 id：清掉。 */
  #pruneHiddenEntities() {
    const ids = new Set(this.entities.map((entity) => entity.id))
    for (const id of this.hiddenEntities) {
      if (!ids.has(id)) this.hiddenEntities.delete(id)
    }
  }

  /** 命中测试：返回最接近且在容差内的图元 id。 */
  hitTest(x, y, tolerance) {
    let bestId = null
    let bestDistance = tolerance
    for (const entity of this.visibleEntities()) {
      const distance = distanceToEntity(entity, x, y)
      if (distance <= bestDistance) {
        bestDistance = distance
        bestId = entity.id
      }
    }
    return bestId
  }

  select(id, additive = false) {
    if (!additive) this.selection.clear()
    if (id !== null) {
      if (additive && this.selection.has(id)) this.selection.delete(id)
      else this.selection.add(id)
    }
    this.#changed()
  }

  /** 用给定的 id 替换选择集（框选用）。 */
  setSelection(ids) {
    const next = new Set(ids)
    if (next.size === this.selection.size && [...next].every((id) => this.selection.has(id))) {
      return
    }
    this.selection = next
    this.#changed()
  }

  /** 把给定 id 并入选择集（Shift 框选）。 */
  /** 从选择集中移除（AutoCAD 的 Shift + 选择）。 */
  removeSelection(ids) {
    const next = new Set(this.selection)
    let removed = 0
    for (const id of ids) {
      if (next.delete(id)) removed += 1
    }
    if (removed === 0) return 0
    this.selection = next
    this.#changed()
    return removed
  }

  addSelection(ids) {
    if (ids.length === 0) return
    for (const id of ids) this.selection.add(id)
    this.#changed()
  }

  clearSelection() {
    if (this.selection.size === 0) return
    this.selection.clear()
    this.#changed()
  }

  /** 删除选中图元（可撤销）。 */
  deleteSelected() {
    if (this.selection.size === 0) return 0
    const removed = this.entities.filter((entity) => this.selection.has(entity.id))
    const ids = new Set(removed.map((entity) => entity.id))
    const previousSelection = new Set(this.selection)

    this.stack.run(
      defineCommand(t("cad.editor.delete-p0-entities", { p0: String(removed.length) }), () => {
        this.entities = this.entities.filter((entity) => !ids.has(entity.id))
        this.selection.clear()
        this.#changed()
        return () => {
          // 撤销：按原顺序插回
          const restored = [...this.entities]
          for (const entity of removed) restored.push(entity)
          restored.sort((a, b) => a.id - b.id)
          this.entities = restored
          this.selection = new Set(previousSelection)
          this.#changed()
        }
      }),
    )
    return removed.length
  }

  /**
   * 批量新增图元（一条命令，可撤销）。
   *
   * 矩形会落成四条线，因此必须是**一次**命令——否则撤销一次只回退一条边。
   *
   * @returns 新图元的 id
   */
  addEntities(inputs, label = t("cad.editor.draw")) {
    const created = inputs.map((input) => normalizeEntityInput(input, this.nextId++, this.inkLayer))
    if (created.length === 0) return []

    const ids = new Set(created.map((entity) => entity.id))
    this.stack.run(
      defineCommand(label, () => {
        this.entities = [...this.entities, ...created]
        this.#changed()
        return () => {
          this.entities = this.entities.filter((candidate) => !ids.has(candidate.id))
          for (const id of ids) this.selection.delete(id)
          this.#changed()
        }
      }),
    )
    return created.map((entity) => entity.id)
  }

  /** 新增一条线（可撤销）。 */
  addLine(x1, y1, x2, y2, layer = this.inkLayer) {
    return this.addEntities([{ kind: 'line', layer, points: [x1, y1, x2, y2] }], t("cad.tooltable.draw-line"))[0]
  }

  /**
   * 把选中图元改到指定图层（P314 右栏属性面板 / 「更改图层」命令）。
   *
   * 一次调用 = 一条撤销命令；已经在目标层的图元不产生空操作。
   */
  setLayerForSelected(layer) {
    if (typeof layer !== 'string' || layer.trim() === '') {
      return { changed: false, reason: t("cad.editor.invalid-layer-name") }
    }
    const targets = this.selectedEntities()
    if (targets.length === 0) return { changed: false, reason: t("cad.commands.no-entity-selected") }
    if (targets.every((entity) => entity.layer === layer)) {
      return { changed: false, reason: t("cad.editor.the-selected-entity-is-already-on-layer-p0", { p0: String(layer) }) }
    }
    const previous = targets.map((entity) => ({ entity, layer: entity.layer }))
    this.stack.run(
      defineCommand(t("cad.editor.change-layer-p0", { p0: String(layer) }), () => {
        for (const entity of targets) entity.layer = layer
        this.#changed()
        return () => {
          for (const item of previous) item.entity.layer = item.layer
          this.#changed()
        }
      }),
    )
    return { changed: true, touched: targets.length }
  }

  /**
   * 修改文字内容（单行 TEXT 与多行 MTEXT；一次撤销可还原）。
   *
   * 空文字被拒绝而不是写成空串：空文字图元在画布上不可见、也不可再选中，
   * 等于把图元弄丢。要删除请用 Delete。多行文字允许包含换行。
   */
  setTextContent(id, text) {
    const entity = this.entities.find((candidate) => candidate.id === id)
    if (entity === undefined) return { changed: false, reason: t("cad.editor.primitive-p0-does-not-exist", { p0: String(id) }) }
    if (entity.kind !== 'text' && entity.kind !== 'mtext') {
      return { changed: false, reason: t("cad.editor.the-selected-entity-is-not-text") }
    }
    if (typeof text !== 'string' || text.trim() === '') {
      return { changed: false, reason: t("cad.editor.text-content-cannot-be-empty-please-use-delete-t") }
    }
    const previous = entity.text ?? ''
    if (previous === text) return { changed: false, reason: t("cad.editor.text-content-has-not-changed") }
    this.stack.run(
      defineCommand(t("cad.tooltable.modify-text"), () => {
        entity.text = text
        this.#changed()
        return () => {
          entity.text = previous
          this.#changed()
        }
      }),
    )
    return { changed: true, reason: t("cad.editor.text-modified") }
  }

  /**
   * 修改文字排版参数（TEXT 的对齐 / 字高 / 旋转 / 宽高比 / 倾斜，
   * MTEXT 的附着 / 宽度 / 行距 / 旋转 / 字高）。一次撤销可还原。
   *
   * 白名单 + 逐项校验：非法值**整体拒绝**，不"猜一个值"静默改掉。
   * MTEXT 的宽高比来自文字样式（只读派生），这里不接受修改。
   *
   * @param patch `{ halign?, valign?, alignmentPoint?, attachment?, width?,
   *   lineSpacing?, textHeight?, widthFactor?, oblique?, rotation? }`
   */
  setTextLayout(id, patch) {
    const entity = this.entities.find((candidate) => candidate.id === id)
    if (entity === undefined) return { changed: false, reason: t("cad.editor.primitive-p0-does-not-exist", { p0: String(id) }) }
    if (entity.kind !== 'text' && entity.kind !== 'mtext') {
      return { changed: false, reason: t("cad.editor.the-selected-entity-is-not-text") }
    }
    if (patch === null || typeof patch !== 'object') {
      return { changed: false, reason: t("cad.editor.typesetting-parameters-must-be-objects") }
    }
    const isText = entity.kind === 'text'
    const next = {}
    const reject = (reason) => ({ changed: false, reason })

    if (patch.halign !== undefined) {
      if (!isText) return reject(t("cad.editor.multiline-text-is-not-aligned-horizontally-on-a"))
      const value = Number(patch.halign)
      if (!Number.isInteger(value) || value < 0 || value > 5) {
        return reject(t("cad.editor.horizontal-alignment-must-be-an-integer-from-0-5"))
      }
      next.halign = value
    }
    if (patch.valign !== undefined) {
      if (!isText) return reject(t("cad.editor.multiline-text-does-not-have-per-entity-vertical"))
      const value = Number(patch.valign)
      if (!Number.isInteger(value) || value < 0 || value > 3) {
        return reject(t("cad.editor.vertical-alignment-must-be-an-integer-from-0-3"))
      }
      next.valign = value
    }
    if (patch.alignmentPoint !== undefined) {
      if (!isText) return reject(t("cad.editor.multiline-text-has-no-alignment-points"))
      const point = patch.alignmentPoint
      if (!Array.isArray(point) || point.length < 2 || !point.slice(0, 2).every(Number.isFinite)) {
        return reject(t("cad.editor.the-alignment-point-must-be-x-y-can-include-z"))
      }
      next.alignmentPoint = [point[0], point[1], Number.isFinite(point[2]) ? point[2] : 0]
    }
    if (patch.attachment !== undefined) {
      if (isText) return reject(t("cad.editor.single-line-text-has-no-mtext-attachment-point"))
      const value = Number(patch.attachment)
      if (!Number.isInteger(value) || value < 1 || value > 9) {
        return reject(t("cad.editor.attachment-point-must-be-an-integer-from-1-9"))
      }
      next.attachment = value
    }
    if (patch.width !== undefined) {
      if (isText) return reject(t("cad.editor.single-line-text-has-no-reference-width"))
      const value = Number(patch.width)
      if (!Number.isFinite(value) || value < 0) return reject(t("cad.editor.reference-width-must-be-non-negative"))
      next.width = value
    }
    if (patch.lineSpacing !== undefined) {
      if (isText) return reject(t("cad.editor.single-line-text-has-no-line-spacing"))
      const value = Number(patch.lineSpacing)
      if (!Number.isFinite(value) || value <= 0) return reject(t("cad.editor.line-spacing-must-be-a-positive-number"))
      next.lineSpacing = value
    }
    if (patch.textHeight !== undefined) {
      const value = Number(patch.textHeight)
      if (!Number.isFinite(value) || value <= 0) return reject(t("cad.editor.character-height-must-be-a-positive-number"))
      next.textHeight = value
    }
    if (patch.rotation !== undefined) {
      const value = Number(patch.rotation)
      if (!Number.isFinite(value)) return reject(t("cad.editor.rotation-angle-must-be-a-number-radians"))
      next.rotation = value
    }
    if (patch.widthFactor !== undefined) {
      if (!isText) return reject(t("cad.editor.the-aspect-ratio-of-multiline-text-comes-from-th"))
      const value = Number(patch.widthFactor)
      if (!Number.isFinite(value) || value <= 0) return reject(t("cad.editor.aspect-ratio-must-be-positive"))
      next.widthFactor = value
    }
    if (patch.oblique !== undefined) {
      if (!isText) return reject(t("cad.editor.the-tilt-of-multi-line-text-comes-from-the-text"))
      const value = Number(patch.oblique)
      if (!Number.isFinite(value)) return reject(t("cad.editor.tilt-angle-must-be-numeric-radians"))
      next.oblique = value
    }

    const changedKeys = Object.keys(next).filter(
      (key) => JSON.stringify(entity[key]) !== JSON.stringify(next[key]),
    )
    if (changedKeys.length === 0) {
      return { changed: false, reason: t("cad.editor.text-layout-parameters-have-not-changed") }
    }
    const previous = {}
    for (const key of changedKeys) previous[key] = entity[key]
    this.stack.run(
      defineCommand(t("cad.editor.modify-text-layout"), () => {
        for (const key of changedKeys) entity[key] = next[key]
        this.#changed()
        return () => {
          for (const key of changedKeys) {
            if (previous[key] === undefined) delete entity[key]
            else entity[key] = previous[key]
          }
          this.#changed()
        }
      }),
    )
    return { changed: true, reason: t("cad.editor.text-layout-has-been-modified") }
  }

  /**
   * 修改块插入（INSERT）的某个属性值（ATTRIB；一次撤销可还原）。
   *
   * 属性是文档数据（保存时随 INSERT 写出），所以必须走撤销栈，不能只改
   * 视口的显示缓存。空值允许：清空属性值是合法编辑；要删属性本身目前不在
   * 最小可用范围内（块定义 ATTDEF 只读）。
   */
  setAttributeValue(id, tag, value) {
    const entity = this.entities.find((candidate) => candidate.id === id)
    if (entity === undefined) return { changed: false, reason: t("cad.editor.primitive-p0-does-not-exist", { p0: String(id) }) }
    if (entity.kind !== 'insert') return { changed: false, reason: t("cad.editor.the-selected-entity-is-not-a-block-insertion") }
    if (typeof tag !== 'string' || tag === '') {
      return { changed: false, reason: t("cad.editor.attribute-tag-cannot-be-empty") }
    }
    if (typeof value !== 'string') return { changed: false, reason: t("cad.editor.attribute-value-must-be-text") }
    const attributes = Array.isArray(entity.attributes) ? entity.attributes : []
    const index = attributes.findIndex((attribute) => attribute?.tag === tag)
    if (index < 0) {
      return { changed: false, reason: t("cad.editor.block-insert-has-no-attribute-p0", { p0: String(tag) }) }
    }
    const previous = attributes[index]?.value ?? ''
    if (previous === value) return { changed: false, reason: t("cad.editor.the-attribute-value-has-not-changed") }
    const previousList = entity.attributes
    this.stack.run(
      defineCommand(t("cad.editor.modify-block-properties-p0", { p0: String(tag) }), () => {
        const next = (entity.attributes ?? []).map((attribute, position) =>
          position === index ? { ...attribute, value } : attribute,
        )
        entity.attributes = next
        this.#changed()
        return () => {
          entity.attributes = previousList
          this.#changed()
        }
      }),
    )
    return { changed: true, reason: t("cad.editor.block-properties-modified") }
  }

  /**
   * 炸开一个多段线：相邻顶点之间各生成一条独立线段。
   *
   * 与 AutoCAD 的 EXPLODE 一致——原多段线被替换成线段，**一次撤销可还原**。
   * 非多段线（或点数不足）返回 0，不做任何改动。
   *
   * @returns 生成的线段数
   */
  explode(id) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined || target.kind !== 'polyline') return 0
    const points = target.points
    if (points.length < 4) return 0

    const lines = []
    for (let i = 0; i + 3 < points.length; i += 2) {
      lines.push({
        // 第一段沿用多段线的 id：炸开后"它"还在（只是变成了线段）
        id: i === 0 ? target.id : this.nextId++,
        kind: 'line',
        layer: target.layer,
        points: [points[i], points[i + 1], points[i + 2], points[i + 3]],
      })
    }
    if (lines.length === 0) return 0

    const addedIds = new Set(lines.map((line) => line.id))
    this.stack.run(
      defineCommand(t("cad.editor.explode-segment-p0", { p0: String(lines.length) }), () => {
        this.entities = [...this.entities.filter((entity) => entity.id !== target.id), ...lines]
        // 第一段沿用原 id，选中保留
        this.#changed()
        return () => {
          this.entities = this.entities.filter((entity) => !addedIds.has(entity.id))
          // 按 id 顺序插回原位，撤销后图元顺序保持不变
          this.entities = [...this.entities, target].sort((a, b) => a.id - b.id)
          for (const id of addedIds) this.selection.delete(id)
          this.#changed()
        }
      }),
    )
    return lines.length
  }

  /**
   * 用一组新图元替换一个图元（一条命令，一次撤销）。
   *
   * `pieces` 为空表示整条删掉——两点打断正好覆盖整个图元时就是这种结果，
   * 它与"没打断"必须区分开，所以由调用方先判断再进来。
   *
   * @returns 新图元的数量
   */
  /** 建一个待插入的新图元（id 由编辑器分配）。 */
  #makeEntity(kind, layer, points, id = undefined) {
    return { id: id ?? this.nextId++, kind, layer, points: [...points] }
  }

  /**
   * 用一组新图元替换一组旧图元（一条命令，一次撤销）。
   *
   * 打断/修剪/延伸只换一个图元；圆角/倒角要同时换两条并新增一段，
   * 因此统一走这里，撤销时按 id 顺序把旧图元插回原位。
   *
   * @returns 新图元的数量
   */
  #applyBatch(removed, created, label) {
    if (removed.length === 0) return 0
    const removedIds = new Set(removed.map((entity) => entity.id))
    const createdIds = new Set(created.map((entity) => entity.id))
    const previousSelection = new Set(this.selection)

    this.stack.run(
      defineCommand(label, () => {
        this.entities = [
          ...this.entities.filter((entity) => !removedIds.has(entity.id)),
          ...created,
        ]
        for (const id of removedIds) {
          // 第一段会沿用原 id（见 #replace）：那仍然是"同一个对象"，别把选中丢了
          if (!createdIds.has(id)) this.selection.delete(id)
        }
        this.#changed()
        return () => {
          this.entities = this.entities.filter((entity) => !createdIds.has(entity.id))
          // 按 id 顺序插回原位，撤销后图元顺序保持不变
          this.entities = [...this.entities, ...removed].sort((a, b) => a.id - b.id)
          const ids = new Set(this.entities.map((entity) => entity.id))
          this.selection = new Set([...previousSelection].filter((id) => ids.has(id)))
          this.#changed()
        }
      }),
    )
    return created.length
  }

  /** 用一个图元替换另一个（打断/修剪/延伸用）。 */
  #replace(target, pieces, label) {
    const created = pieces.map((piece, index) =>
      // 第一段沿用原图元 id：修剪/打断之后它仍然是"同一个对象"，
      // 选择集不会丢，后续变换可以直接接着做。
      this.#makeEntity(
        piece.kind,
        piece.layer || target.layer,
        piece.points,
        index === 0 ? target.id : undefined,
      ),
    )
    return this.#applyBatch([target], created, label)
  }

  /**
   * 圆角（FILLET）：把两条线在角点处用一段弧接起来。
   *
   * 半径 0 时只把两条线收到角点（尖角），不产生弧。
   * 弧放在绘图层；两条线保留各自的图层。
   *
   * @returns `{ pieces, changed, reason? }`
   */
  fillet(idA, idB, radius) {
    const left = this.entities.find((entity) => entity.id === idA)
    const right = this.entities.find((entity) => entity.id === idB)
    if (left === undefined || right === undefined || left.id === right.id) {
      return { pieces: 0, changed: false, reason: t("cad.editor.filleting-requires-two-different-lines") }
    }
    if (left.kind !== 'line' || right.kind !== 'line' || left.points.length < 4 || right.points.length < 4) {
      return { pieces: 0, changed: false, reason: t("cad.editor.fillet-currently-only-supports-two-lines") }
    }

    const geometry = filletLines(
      { x: left.points[0], y: left.points[1] },
      { x: left.points[2], y: left.points[3] },
      { x: right.points[0], y: right.points[1] },
      { x: right.points[2], y: right.points[3] },
      radius,
    )
    if (geometry === null) {
      return { pieces: 0, changed: false, reason: t("cad.editor.the-two-lines-are-parallel-or-the-radius-exceeds") }
    }

    // 两条线各自保留原 id：倒完角它们仍然是"同一条线"（只是变短了）
    const created = [
      this.#makeEntity(
        'line',
        left.layer,
        [geometry.tangentA.x, geometry.tangentA.y, geometry.endA.x, geometry.endA.y],
        left.id,
      ),
      this.#makeEntity(
        'line',
        right.layer,
        [geometry.tangentB.x, geometry.tangentB.y, geometry.endB.x, geometry.endB.y],
        right.id,
      ),
    ]
    if (geometry.arc !== null) {
      created.push(
        this.#makeEntity('arc', this.inkLayer, [
          geometry.arc.cx,
          geometry.arc.cy,
          geometry.arc.r,
          geometry.arc.startAngle,
          geometry.arc.endAngle,
        ]),
      )
    }

    this.#applyBatch([left, right], created, geometry.arc === null ? t("cad.editor.close-corner") : t("cad.commands.fillet"))
    return { pieces: created.length, changed: true }
  }

  /**
   * 倒角（CHAMFER）：两条边各退一段距离，再用直线相连。
   *
   * @returns `{ pieces, changed, reason? }`
   */
  chamfer(idA, idB, distanceA, distanceB = distanceA) {
    const left = this.entities.find((entity) => entity.id === idA)
    const right = this.entities.find((entity) => entity.id === idB)
    if (left === undefined || right === undefined || left.id === right.id) {
      return { pieces: 0, changed: false, reason: t("cad.editor.beveling-requires-two-different-lines") }
    }
    if (left.kind !== 'line' || right.kind !== 'line' || left.points.length < 4 || right.points.length < 4) {
      return { pieces: 0, changed: false, reason: t("cad.editor.chamfering-currently-only-supports-two-lines") }
    }

    const geometry = chamferLines(
      { x: left.points[0], y: left.points[1] },
      { x: left.points[2], y: left.points[3] },
      { x: right.points[0], y: right.points[1] },
      { x: right.points[2], y: right.points[3] },
      distanceA,
      distanceB,
    )
    if (geometry === null) {
      return { pieces: 0, changed: false, reason: t("cad.editor.the-two-lines-are-parallel-or-the-chamfer-distan") }
    }

    const created = [
      this.#makeEntity(
        'line',
        left.layer,
        [geometry.tangentA.x, geometry.tangentA.y, geometry.endA.x, geometry.endA.y],
        left.id,
      ),
      this.#makeEntity(
        'line',
        right.layer,
        [geometry.tangentB.x, geometry.tangentB.y, geometry.endB.x, geometry.endB.y],
        right.id,
      ),
    ]
    // 两条边的退让都为 0 时没有斜线可画，等于"收角"
    if (Math.hypot(geometry.tangentA.x - geometry.tangentB.x, geometry.tangentA.y - geometry.tangentB.y) > 1e-9) {
      created.push(
        this.#makeEntity('line', this.inkLayer, [
          geometry.tangentA.x,
          geometry.tangentA.y,
          geometry.tangentB.x,
          geometry.tangentB.y,
        ]),
      )
    }

    this.#applyBatch([left, right], created, t("cad.commands.chamfer"))
    return { pieces: created.length, changed: true }
  }

  /**
   * 在一点打断图元（BREAK 的「只断不删」）。
   *
   * 线段 / 多段线 / 圆弧拆成两段；圆没有单点断开的语义（拆开会得到零长度缺口），
   * 请用 {@link breakBetween}。
   *
   * @returns `{ pieces, changed, reason? }`
   */
  breakAt(id, x, y) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return { pieces: 0, changed: false, reason: t("cad.editor.entity-does-not-exist") }
    if (target.kind === 'circle') {
      return { pieces: 0, changed: false, reason: t("cad.editor.please-interrupt-the-circle-with-two-points-it-w") }
    }
    const pieces = splitEntityAt(target, x, y)
    if (pieces.length === 0) {
      return { pieces: 0, changed: false, reason: t("cad.editor.the-point-falls-on-the-endpoint-no-need-to-inter") }
    }
    return { pieces: this.#replace(target, pieces, t("cad.commands.break")), changed: true }
  }

  /**
   * 删掉两点之间的部分（AutoCAD 的 BREAK 两点）。
   *
   * 圆只支持这种打断：逆时针去掉两点之间那一段，剩下的部分变成弧。
   *
   * @returns `{ pieces, changed, reason? }`
   */
  breakBetween(id, ax, ay, bx, by) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return { pieces: 0, changed: false, reason: t("cad.editor.entity-does-not-exist") }
    const pieces = cutEntityBetween(target, ax, ay, bx, by)
    if (pieces === null) {
      return { pieces: 0, changed: false, reason: t("cad.editor.there-is-no-part-between-two-points-that-can-be") }
    }
    return { pieces: this.#replace(target, pieces, t("cad.commands.break")), changed: true }
  }

  /**
   * 批量替换图元（批量打断用）：一条命令，一次撤销。
   *
   * `replacements` 是几何内核的产出：每个 `sourceId` 换成它的 `pieces`。
   * 只处理真的被切开的图元；没有任何可替换项时不压栈。
   *
   * @returns 被替换的图元数
   */
  applyReplacements(replacements, label = t("cad.editor.batch-break")) {
    const byId = new Map(this.entities.map((entity) => [entity.id, entity]))
    // 被替换的图元马上会消失，它们的 id 可以安全地让第一段继承
    const replacedIds = new Set(replacements.map((replacement) => replacement.sourceId))
    const usedIds = new Set(
      this.entities.filter((entity) => !replacedIds.has(entity.id)).map((entity) => entity.id),
    )
    const removed = []
    const created = []
    for (const replacement of replacements) {
      const target = byId.get(replacement.sourceId)
      if (target === undefined || replacement.pieces.length === 0) continue
      removed.push(target)
      for (const [index, piece] of replacement.pieces.entries()) {
        // 场景会话会分配 id：采用它，客户端与服务端的图元集合才对得上。
        // 没有 id 时第一段沿用原 id（保持"同一个对象"），其余新分配。
        // 万一撞上已有 id（例如服务端重启后计数器回到起点），退回本地分配。
        let id = piece.id
        if (id === undefined && index === 0) id = replacement.sourceId
        if (id === undefined || usedIds.has(id)) id = this.nextId++
        usedIds.add(id)
        created.push({
          id,
          // 空串视为「未带图层」：与插件配置里「空串 = 未设置」的约定一致
          layer: piece.layer || target.layer,
          kind: piece.kind,
          points: [...piece.points],
        })
      }
    }
    if (removed.length === 0) return 0

    const removedIds = new Set(removed.map((entity) => entity.id))
    const createdIds = new Set(created.map((entity) => entity.id))
    const previousSelection = new Set(this.selection)

    this.stack.run(
      defineCommand(label, () => {
        this.entities = [
          ...this.entities.filter((entity) => !removedIds.has(entity.id)),
          ...created,
        ]
        for (const id of removedIds) {
          // 第一段会沿用原 id（见 #replace）：那仍然是"同一个对象"，别把选中丢了
          if (!createdIds.has(id)) this.selection.delete(id)
        }
        this.#changed()
        return () => {
          this.entities = this.entities.filter((entity) => !createdIds.has(entity.id))
          // 按 id 顺序插回原位，撤销后图元顺序保持不变
          this.entities = [...this.entities, ...removed].sort((a, b) => a.id - b.id)
          const ids = new Set(this.entities.map((entity) => entity.id))
          this.selection = new Set([...previousSelection].filter((id) => ids.has(id)))
          this.#changed()
        }
      }),
    )
    return removed.length
  }

  /**
   * 修剪：删掉点击位置所在的那一段（AutoCAD 的 TRIM）。
   *
   * 区间由**边界交点**划分，两侧没有交点时用图元端点补上——
   * 这就是"修剪到端点/边界"的语义。
   *
   * 边界由调用方给（`boundaries`），编辑器不替用户决定"拿谁当剪刀"。
   *
   * @returns `{ pieces, changed, reason? }`
   */
  trim(id, x, y, boundaries = []) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return { pieces: 0, changed: false, reason: t("cad.editor.entity-does-not-exist") }
    if (paramSpan(target) <= 0) {
      return { pieces: 0, changed: false, reason: t("cad.editor.this-type-does-not-support-trim") }
    }

    const span = paramSpan(target)
    const pick = paramAt(target, x, y)

    // 与各边界的交点换算成目标图元上的参数。
    // 线/多段线/弧的端点上的交点切不出材料；**圆没有端点**，
    // 角度 0 是合法的切点，不能按端点排除。
    const ring = target.kind === 'circle'
    const cuts = []
    for (const boundary of boundaries) {
      if (boundary.id === id) continue
      for (const point of entityIntersections(target, boundary)) {
        const param = paramAt(target, point.x, point.y)
        if (!ring && (param <= BREAK_EPS || param >= span - BREAK_EPS)) continue
        cuts.push({ param: ring ? normalizeAngle(param) : param, x: point.x, y: point.y })
      }
    }
    cuts.sort((left, right) => left.param - right.param)
    const unique = []
    for (const cut of cuts) {
      const previous = unique[unique.length - 1]
      if (previous === undefined || cut.param - previous.param > BREAK_EPS) unique.push(cut)
    }
    // 环形参数：0 与 2π 附近是同一个切点
    if (ring && unique.length >= 2) {
      const first = unique[0]
      const last = unique[unique.length - 1]
      if (TWO_PI - last.param + first.param <= BREAK_EPS) unique.pop()
    }

    if (unique.length === 0) {
      return { pieces: 0, changed: false, reason: t("cad.editor.there-is-no-boundary-intersection-at-the-click") }
    }
    if (target.kind === 'circle' && unique.length < 2) {
      return { pieces: 0, changed: false, reason: t("cad.editor.circles-require-at-least-two-intersection-points") }
    }

    // 找包含点击位置的区间；圆是环形参数，越过 0 要绕回
    let lower
    let upper
    if (target.kind === 'circle') {
      const before = unique.filter((cut) => cut.param <= pick)
      const after = unique.filter((cut) => cut.param > pick)
      lower = before.length > 0 ? before[before.length - 1] : unique[unique.length - 1]
      upper = after.length > 0 ? after[0] : unique[0]
    } else {
      const before = unique.filter((cut) => cut.param <= pick)
      const after = unique.filter((cut) => cut.param > pick)
      lower = before.length > 0 ? before[before.length - 1] : null
      upper = after.length > 0 ? after[0] : null
    }

    const lowerPoint = lower === null ? paramToPoint(target, 0) : [lower.x, lower.y]
    const upperPoint = upper === null ? paramToPoint(target, span) : [upper.x, upper.y]
    const pieces = cutEntityBetween(target, lowerPoint[0], lowerPoint[1], upperPoint[0], upperPoint[1])
    if (pieces === null) {
      return { pieces: 0, changed: false, reason: t("cad.editor.no-need-to-trim-this-section") }
    }
    return { pieces: this.#replace(target, pieces, t("cad.commands.trim")), changed: true }
  }

  /**
   * 延伸：把点击的那一端延长到最近的边界（AutoCAD 的 EXTEND）。
   *
   * 点靠近哪一端就延伸哪一端；延伸方向上没有边界时不做改动。
   *
   * @returns `{ changed, reason? }`
   */
  extend(id, x, y, boundaries = []) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return { changed: false, reason: t("cad.editor.entity-does-not-exist") }
    const pool = boundaries.filter((boundary) => boundary.id !== id)

    let points = null
    if (target.kind === 'line') {
      points = extendLinePoints(target, x, y, pool)
    } else if (target.kind === 'polyline') {
      points = extendPolylinePoints(target, x, y, pool)
    } else if (target.kind === 'arc') {
      points = extendArcPoints(target, x, y, pool)
    } else if (target.kind === 'circle') {
      return { changed: false, reason: t("cad.editor.the-circle-is-a-closed-entity-and-cannot-be-exte") }
    } else {
      return { changed: false, reason: t("cad.editor.this-type-does-not-support-extend") }
    }

    if (points === null) return { changed: false, reason: t("cad.editor.there-is-no-boundary-in-the-extension-direction") }
    this.#replace(target, [{ kind: target.kind, points }], t("cad.commands.extend"))
    return { changed: true }
  }

  /**
   * 旋转选中图元（绕基点，逆时针为正）。
   *
   * 与复制/镜像不同，旋转**就地修改**选中对象（AutoCAD 的 ROTATE）。
   *
   * @returns 被旋转的图元数
   */
  rotateSelected(cx, cy, angle) {
    const targets = this.selectedEntities()
    if (targets.length === 0 || !Number.isFinite(angle) || Math.abs(angle) < 1e-12) return 0
    const before = targets.map((entity) => ({ entity, points: [...entity.points] }))

    this.stack.run(
      defineCommand(t("cad.editor.rotate-p0-entities", { p0: String(targets.length) }), () => {
        for (const target of targets) {
          const rotated = rotateEntity(target, cx, cy, angle)
          if (rotated !== null) target.points = rotated.points
        }
        this.#changed()
        return () => {
          for (const saved of before) saved.entity.points = saved.points
          this.#changed()
        }
      }),
    )
    return targets.length
  }

  /**
   * 缩放选中图元（以基点为中心，factor 必须为正）。
   *
   * @returns 被缩放的图元数
   */
  scaleSelected(cx, cy, factor) {
    const targets = this.selectedEntities()
    if (targets.length === 0 || !Number.isFinite(factor) || factor <= 0) return 0
    if (Math.abs(factor - 1) < 1e-12) return 0
    const before = targets.map((entity) => ({ entity, points: [...entity.points] }))

    this.stack.run(
      defineCommand(t("cad.editor.scale-p0-entities", { p0: String(targets.length) }), () => {
        for (const target of targets) {
          const scaled = scaleEntity(target, cx, cy, factor)
          if (scaled !== null) target.points = scaled.points
        }
        this.#changed()
        return () => {
          for (const saved of before) saved.entity.points = saved.points
          this.#changed()
        }
      }),
    )
    return targets.length
  }

  /**
   * 定数等分：沿图元放 N-1 个内部分点（圆放 N 个点）。
   *
   * 分点是**新的点图元**，因此可以撤销；原图元不动。
   *
   * @returns 新点图元的 id
   */
  divideEntity(id, segments) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return []
    const positions = dividePositions(target, segments)
    if (positions.length === 0) return []
    const inputs = positions.map(([x, y]) => ({ kind: 'point', layer: target.layer, points: [x, y] }))
    return this.addEntities(inputs, t("cad.editor.definite-equal-number-p0-points", { p0: String(positions.length) }))
  }

  /**
   * 定距等分：从起点每走 `distance` 放一个点。
   *
   * @returns 新点图元的 id
   */
  measureEntity(id, distance) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return []
    const positions = measurePositions(target, distance)
    if (positions.length === 0) return []
    const inputs = positions.map(([x, y]) => ({ kind: 'point', layer: target.layer, points: [x, y] }))
    return this.addEntities(inputs, t("cad.editor.divide-p0-points-at-regular-intervals", { p0: String(positions.length) }))
  }

  /**
   * 偏移图元：沿参考点 `sidePoint` 所在一侧生成距离为 `distance` 的平行/同心副本。
   *
   * @returns 新图元 id 或 `null`
   */
  offsetEntity(id, distance, sidePoint) {
    const target = this.entities.find((entity) => entity.id === id)
    if (target === undefined) return null
    const next = offsetEntityGeometry(target, distance, sidePoint)
    if (next === null) return null
    const ids = this.addEntities([next], t("cad.commands.offset"))
    return ids[0] ?? null
  }

  /** 选中的图元（批量变换的执行对象）。 */
  /**
   * 选中图元上的夹点（AutoCAD 的蓝色方块）。
   *
   * `role` 决定拖动语义：`move` 移动整个选择集，`stretch` 只改本图元。
   */
  grips() {
    const grips = []
    for (const entity of this.selectedEntities()) {
      const p = entity.points
      if (entity.kind === 'line' && p.length >= 4) {
        grips.push({ entityId: entity.id, role: 'stretch', kind: 'endpoint', index: 0, x: p[0], y: p[1] })
        grips.push({
          entityId: entity.id,
          role: 'move',
          kind: 'midpoint',
          x: (p[0] + p[2]) / 2,
          y: (p[1] + p[3]) / 2,
        })
        grips.push({ entityId: entity.id, role: 'stretch', kind: 'endpoint', index: 1, x: p[2], y: p[3] })
      } else if (entity.kind === 'circle' && p.length >= 3) {
        grips.push({ entityId: entity.id, role: 'move', kind: 'center', x: p[0], y: p[1] })
        for (const [x, y] of [
          [p[0] + p[2], p[1]],
          [p[0] - p[2], p[1]],
          [p[0], p[1] + p[2]],
          [p[0], p[1] - p[2]],
        ]) {
          grips.push({ entityId: entity.id, role: 'stretch', kind: 'quadrant', x, y })
        }
      } else if (entity.kind === 'arc' && p.length >= 5) {
        grips.push({ entityId: entity.id, role: 'move', kind: 'center', x: p[0], y: p[1] })
        grips.push({
          entityId: entity.id,
          role: 'stretch',
          kind: 'endpoint',
          index: 0,
          x: p[0] + p[2] * Math.cos(p[3]),
          y: p[1] + p[2] * Math.sin(p[3]),
        })
        grips.push({
          entityId: entity.id,
          role: 'stretch',
          kind: 'endpoint',
          index: 1,
          x: p[0] + p[2] * Math.cos(p[4]),
          y: p[1] + p[2] * Math.sin(p[4]),
        })
      } else if (entity.kind === 'polyline' && p.length >= 4) {
        for (let i = 0; i + 1 < p.length; i += 2) {
          grips.push({
            entityId: entity.id,
            role: 'stretch',
            kind: 'vertex',
            index: i / 2,
            x: p[i],
            y: p[i + 1],
          })
        }
      } else if ((entity.kind === 'point' || entity.kind === 'text') && p.length >= 2) {
        grips.push({ entityId: entity.id, role: 'move', kind: 'point', x: p[0], y: p[1] })
      }
    }
    return grips
  }

  /**
   * 夹点拖动到 (x, y) 时的预览几何。
   *
   * @returns `[{ id, points, alignmentPoint? }]`；无效几何返回空数组
   */
  gripPreview(grip, x, y) {
    const entity = this.entities.find((candidate) => candidate.id === grip.entityId)
    if (entity === undefined) return []
    if (grip.role === 'move') {
      const dx = x - grip.x
      const dy = y - grip.y
      return this.selectedEntities().map((target) => {
        const moved = translateEntity(target, dx, dy)
        return {
          id: target.id,
          points: [...moved.points],
          // 文字的对齐点随着整体移动一起走（否则居中文字会"留在原地"）。
          ...(moved.alignmentPoint === undefined
            ? {}
            : { alignmentPoint: [...moved.alignmentPoint] }),
        }
      })
    }
    const points = stretchedPoints(entity, grip, x, y)
    return points === null ? [] : [{ id: entity.id, points }]
  }

  /**
   * 提交夹点拖动（一条命令，撤销一次回来）。
   *
   * @returns 实际改动的图元数量；0 表示几何无效
   */
  stretchGrip(grip, x, y) {
    const preview = this.gripPreview(grip, x, y)
    if (preview.length === 0) return 0
    const byId = new Map(this.entities.map((entity) => [entity.id, entity]))
    const before = preview.map(({ id }) => {
      const entity = byId.get(id)
      return {
        id,
        points: [...entity.points],
        ...(entity.alignmentPoint === undefined
          ? {}
          : { alignmentPoint: [...entity.alignmentPoint] }),
      }
    })
    this.stack.run(
      defineCommand(t("cad.editor.grip-stretch"), () => {
        for (const { id, points, alignmentPoint } of preview) {
          const entity = byId.get(id)
          entity.points = [...points]
          if (alignmentPoint !== undefined) entity.alignmentPoint = [...alignmentPoint]
        }
        this.#changed()
        return () => {
          for (const { id, points, alignmentPoint } of before) {
            const entity = byId.get(id)
            entity.points = [...points]
            if (alignmentPoint !== undefined) entity.alignmentPoint = [...alignmentPoint]
          }
          this.#changed()
        }
      }),
    )
    return preview.length
  }

  selectedEntities() {
    return this.entities.filter((entity) => this.selection.has(entity.id))
  }

  /** 平移一组输入的坐标（复制/阵列共用）。 */
  #translated(inputs, dx, dy) {
    return inputs.map((input) => translateEntity(input, dx, dy))
  }

  /**
   * 把图元转成 `addEntities` 的输入（复制 / 阵列 / 镜像共用）。
   *
   * 用展开而不是白名单：文字的对齐 / 字高 / 旋转、块属性、HATCH 边界等
   * 可选字段都会随复制保留；白名单迟早漏一个，漏一个就等于静默丢字段。
   * 只去掉纯客户端字段（id / 显示缓存）。
   */
  #toInputs(entities) {
    return entities.map((entity) => {
      const { id, preview, xrefId, derived, derivedFrom, ...input } = entity
      return { ...input, points: [...(entity.points ?? [])] }
    })
  }

  /**
   * 复制选中图元（按位移生成副本，原图元保留）。
   *
   * @returns 新图元的 id
   */
  copySelected(dx, dy) {
    const targets = this.selectedEntities()
    if (targets.length === 0) return []
    const ids = this.addEntities(this.#translated(this.#toInputs(targets), dx, dy), t("cad.commands.copy"))
    this.setSelection(ids)
    return ids
  }

  /**
   * 矩形阵列：按行列和间距生成副本（原图元保留）。
   *
   * 第 1 行第 1 列就是原对象，因此副本数是 `rows*cols - 1`。
   *
   * @returns 新图元的 id
   */
  arraySelected(rows, cols, stepX, stepY) {
    const targets = this.selectedEntities()
    if (targets.length === 0) return []
    const rowCount = Math.max(1, Math.floor(rows))
    const colCount = Math.max(1, Math.floor(cols))
    if (rowCount === 1 && colCount === 1) return []

    const base = this.#toInputs(targets)
    const inputs = []
    for (let row = 0; row < rowCount; row++) {
      for (let col = 0; col < colCount; col++) {
        if (row === 0 && col === 0) continue
        inputs.push(...this.#translated(base, col * stepX, row * stepY))
      }
    }
    const ids = this.addEntities(inputs, t("cad.editor.array-p0-p1", { p0: String(rowCount), p1: String(colCount) }))
    this.setSelection(ids)
    return ids
  }

  /**
   * 环形阵列：绕圆心按总张角生成副本（原图元保留）。
   *
   * 整圆（≥360°）按 `count` 等分——最后一份不会叠回原处；
   * 非整圆按 `count-1` 等分，首末两份正好落在张角两端（AutoCAD 的约定）。
   *
   * @param angleDegrees 总张角；负值表示顺时针
   * @returns 新图元的 id
   */
  arrayPolarSelected(cx, cy, count, angleDegrees = 360) {
    const targets = this.selectedEntities()
    if (targets.length === 0) return []

    const total = Math.floor(count)
    if (total < 2) return []
    const sweep = Math.min(Math.abs(angleDegrees), 360)
    if (!(sweep > 0)) return []
    const full = sweep >= 360 - 1e-9
    const perStep = (full ? sweep / total : sweep / (total - 1)) * (angleDegrees < 0 ? -1 : 1)
    if (!Number.isFinite(perStep) || Math.abs(perStep) < 1e-9) return []

    const base = this.#toInputs(targets)
    const inputs = []
    for (let index = 1; index < total; index++) {
      const angle = (perStep * Math.PI * index) / 180
      for (const input of base) {
        const rotated = rotateEntity(input, cx, cy, angle)
        if (rotated !== null) inputs.push(rotated)
      }
    }
    if (inputs.length === 0) return []

    const ids = this.addEntities(inputs, t("cad.editor.circular-array-p0", { p0: String(total) }))
    this.setSelection(ids)
    return ids
  }

  /**
   * 镜像：以两点连线为轴生成镜像副本（原图元保留，AutoCAD 的默认行为）。
   *
   * @returns 新图元的 id
   */
  mirrorSelected(x1, y1, x2, y2) {
    const targets = this.selectedEntities()
    if (targets.length === 0) return []
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) return []
    const inputs = []
    for (const entity of targets) {
      const mirrored = mirrorEntity(entity, x1, y1, x2, y2)
      if (mirrored !== null) inputs.push(mirrored)
    }
    if (inputs.length === 0) return []
    const ids = this.addEntities(inputs, t("cad.commands.mirror"))
    this.setSelection(ids)
    return ids
  }

  /** 选中里的多段线数量（ribbon 用它决定「炸开」是否可用）。 */
  selectedPolylines() {
    return this.entities.filter(
      (entity) => this.selection.has(entity.id) && entity.kind === 'polyline',
    ).length
  }

  /** 平移选中图元（可撤销）。 */
  moveSelected(dx, dy) {
    if (this.selection.size === 0 || (dx === 0 && dy === 0)) return 0
    const moved = this.entities.filter((entity) => this.selection.has(entity.id))
    // 先算出目标几何（圆/弧不能按 x、y 交替平移；文字还要动对齐点），
    // 撤销时按原位移逆变换回去。
    const targets = moved.map((entity) => {
      const translated = translateEntity(entity, dx, dy)
      return {
        id: entity.id,
        points: [...translated.points],
        ...(translated.alignmentPoint === undefined
          ? {}
          : { alignmentPoint: [...translated.alignmentPoint] }),
      }
    })
    this.stack.run(
      defineCommand(t("cad.editor.move-p0-entities", { p0: String(moved.length) }), () => {
        for (const target of targets) {
          const entity = moved.find((candidate) => candidate.id === target.id)
          entity.points = [...target.points]
          if (target.alignmentPoint !== undefined) {
            entity.alignmentPoint = [...target.alignmentPoint]
          }
        }
        this.#changed()
        return () => {
          for (const entity of moved) {
            const restored = translateEntity(entity, -dx, -dy)
            entity.points = [...restored.points]
            if (restored.alignmentPoint !== undefined) {
              entity.alignmentPoint = [...restored.alignmentPoint]
            }
          }
          this.#changed()
        }
      }),
    )
    return moved.length
  }

  undo() {
    if (!this.stack.undo()) return false
    // 撤销后选中项可能已不存在，清理掉
    const ids = new Set(this.entities.map((entity) => entity.id))
    this.selection = new Set([...this.selection].filter((id) => ids.has(id)))
    this.#pruneHiddenEntities()
    this.#changed()
    return true
  }

  redo() {
    if (!this.stack.redo()) return false
    this.#pruneHiddenEntities()
    this.#changed()
    return true
  }
}
