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

  /** 新增一条线（可撤销）。 */
  addLine(x1, y1, x2, y2, layer = this.inkLayer) {
    const entity = {
      id: this.nextId++,
      kind: 'line',
      layer,
      points: [x1, y1, x2, y2],
    }
    this.stack.run(
      defineCommand('画线', () => {
        this.entities = [...this.entities, entity]
        this.#changed()
        return () => {
          this.entities = this.entities.filter((candidate) => candidate.id !== entity.id)
          this.selection.delete(entity.id)
          this.#changed()
        }
      }),
    )
    return entity.id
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
