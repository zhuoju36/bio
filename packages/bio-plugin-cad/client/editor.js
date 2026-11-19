/**
 * 图纸编辑模型。
 *
 * 撤销/重做**复用 bio-core 的 `CommandStack`** —— 核心里已经有这套机制，
 * 没有必要为图纸再写一套（见 ADR-0011 §6）。
 *
 * 编辑模型只处理**几何**，不知道梁、墙、管。把哪些线解读成构件，
 * 是专业插件的事（见 ADR-0011 §7）。
 */
import { CommandStack, defineCommand } from '@zhuoju36/bio-core'

/** 点到线段的距离（用于选择命中）。 */
function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-12) return Math.hypot(px - x1, py - y1)
  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSq
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

/** 图元到某点的距离（世界坐标；用于命中测试）。 */
function distanceToEntity(entity, x, y) {
  const p = entity.points
  switch (entity.kind) {
    case 'line':
      if (p.length < 4) return Infinity
      return distanceToSegment(x, y, p[0], p[1], p[2], p[3])
    case 'circle':
      if (p.length < 3) return Infinity
      return Math.abs(Math.hypot(x - p[0], y - p[1]) - p[2])
    case 'arc': {
      if (p.length < 5) return Infinity
      const radius = p[2]
      const distance = Math.hypot(x - p[0], y - p[1])
      let angle = Math.atan2(y - p[1], x - p[0])
      if (angle < 0) angle += Math.PI * 2
      const start = ((p[3] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
      const end = ((p[4] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
      const inRange = start <= end ? angle >= start && angle <= end : angle >= start || angle <= end
      return inRange ? Math.abs(distance - radius) : Math.hypot(distance - radius, radius)
    }
    case 'polyline': {
      if (p.length < 4) return Infinity
      let best = Infinity
      for (let i = 0; i + 3 < p.length; i += 2) {
        best = Math.min(best, distanceToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]))
      }
      return best
    }
    case 'point':
    case 'text':
      if (p.length < 2) return Infinity
      return Math.hypot(x - p[0], y - p[1])
    default:
      return Infinity
  }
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
    this.hiddenLayers = new Set()
    this.inkLayer = '梁'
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
    this.entities = drawing.entities.map((entity) => ({
      id: this.nextId++,
      kind: entity.kind,
      layer: entity.layer,
      points: [...entity.points],
      ...(entity.text !== undefined ? { text: entity.text } : {}),
    }))
    this.layers = drawing.layers
    this.selection.clear()
    this.stack.clear()
    this.#changed()
  }

  visibleEntities() {
    return this.entities.filter((entity) => !this.hiddenLayers.has(entity.layer))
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
      defineCommand(`删除 ${removed.length} 个图元`, () => {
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
  addEntities(inputs, label = '绘制') {
    const created = inputs.map((input) => ({
      id: this.nextId++,
      layer: input.layer ?? this.inkLayer,
      kind: input.kind,
      points: [...input.points],
      ...(input.text !== undefined ? { text: input.text } : {}),
    }))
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
    return this.addEntities([{ kind: 'line', layer, points: [x1, y1, x2, y2] }], '画线')[0]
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
        id: this.nextId++,
        kind: 'line',
        layer: target.layer,
        points: [points[i], points[i + 1], points[i + 2], points[i + 3]],
      })
    }
    if (lines.length === 0) return 0

    const addedIds = new Set(lines.map((line) => line.id))
    this.stack.run(
      defineCommand(`炸开 ${lines.length} 段`, () => {
        this.entities = [...this.entities.filter((entity) => entity.id !== target.id), ...lines]
        this.selection.delete(target.id)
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
    this.stack.run(
      defineCommand(`移动 ${moved.length} 个图元`, () => {
        for (const entity of moved) {
          entity.points = entity.points.map((value, index) => value + (index % 2 === 0 ? dx : dy))
        }
        this.#changed()
        return () => {
          for (const entity of moved) {
            entity.points = entity.points.map((value, index) => value - (index % 2 === 0 ? dx : dy))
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
    this.#changed()
    return true
  }

  redo() {
    if (!this.stack.redo()) return false
    this.#changed()
    return true
  }
}
