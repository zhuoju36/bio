/**
 * 对象捕捉（M7）：**纯函数层** + 一个很小的捕捉开关状态机。
 *
 * 分工：
 *  - 候选生成（{@link snapCandidates}）：从文档里算出“端点/中点/中心”候选；
 *  - 最近命中（{@link pickSnapCandidate}）：候选投影到屏幕，按**屏幕 10 px**
 *    阈值取最近的一个（阈值是世界尺寸时，远近距离下会时松时紧，Rhino 也用
 *    屏幕像素口径）；
 *  - 网格吸附（{@link snapPointToGrid}）：把光标在构造平面上的落点按 0.1/1 m
 *    网格取整；
 *  - 开关状态（{@link createSnapSettings}）：状态栏与命令共用一份，视口只读。
 *
 * “端点”只来自**点对象**：文档模型里线/弧/面的端点本来就是点对象，点对象
 * 单独遍历一次即可覆盖，不需要从每条曲线重复推端点（重复候选会让同一个屏幕
 * 位置出现两条记录，命中类型也不稳定）。中点/中心不是点对象，只给坐标；命中
 * 后由命令层决定“是否在该坐标建一个构造点”（见 geo-commands 的 ensurePoint）。
 *
 * 锁定对象仍可捕捉：捕捉是只读引用，不像选择/编辑那样受锁限制；但锁定点对象
 * 的 `objectId` 不给（不能把它当可拾取的构造点），点击会建一个新点。
 */

import {
  arcGeometry,
  findObject,
  isArchDocument,
  isObjectLocked,
  isObjectVisible,
  objectOutline,
  projectPointToScreen,
} from './geo-model.js'

/** 捕捉类型 → 中文名（标记文字、验收脚本共用）。 */
export const SNAP_TYPE_LABELS = Object.freeze({
  endpoint: '端点',
  midpoint: '中点',
  center: '中心',
  grid: '网格',
})

/** 网格吸附可选的间距（米）；建筑几何 0.1 m 与 1 m 两档够用。 */
export const SNAP_GRID_SIZES = Object.freeze([0.1, 1])

/** 命中阈值：屏幕像素（与 Rhino 的默认捕捉半径同量级）。 */
export const SNAP_THRESHOLD_PX = 10

/** 候选优先级：同屏距时端点 > 中心 > 中点（端点最不可替代）。 */
const TYPE_PRIORITY = Object.freeze({ endpoint: 0, center: 1, midpoint: 2, grid: 3 })

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function roundCoordinate(value) {
  const rounded = Number(value.toFixed(9))
  return rounded === 0 ? 0 : rounded
}

function roundPoint(point) {
  return [roundCoordinate(point[0]), roundCoordinate(point[1]), roundCoordinate(point[2])]
}

function coordinateKey(point) {
  return point.map(roundCoordinate).join(',')
}

/** 候选去重：同一坐标只留优先级最高的一条（端点先遍历，天然留下 objectId）。 */
function dedupe(candidates) {
  const seen = new Map()
  for (const candidate of candidates) {
    const key = coordinateKey(candidate.point)
    const previous = seen.get(key)
    if (previous === undefined) {
      seen.set(key, candidate)
      continue
    }
    const current = TYPE_PRIORITY[candidate.type] ?? 9
    const before = TYPE_PRIORITY[previous.type] ?? 9
    // 同类型时保留“带 objectId”的那条（可直接拾取，不必新建构造点）。
    if (current < before || (current === before && previous.objectId === undefined && candidate.objectId !== undefined)) {
      seen.set(key, candidate)
    }
  }
  return [...seen.values()]
}

function pushCandidate(list, type, point, objectId) {
  if (!isVec3(point)) return
  const candidate = { type, point: roundPoint(point) }
  if (typeof objectId === 'string' && objectId !== '') candidate.objectId = objectId
  list.push(candidate)
}

function resolvePointOf(document, ref) {
  const object = findObject(document, ref)
  if (object === undefined || object.kind !== 'point') return undefined
  return isVec3(object.point) ? object.point : undefined
}

/**
 * 从文档生成捕捉候选（可见对象；锁定对象只给坐标）。
 *
 * @param {object} document
 * @returns {Array<{type:string, point:number[], objectId?:string}>}
 */
export function snapCandidates(document) {
  if (!isArchDocument(document)) return []
  const candidates = []
  for (const object of document.objects) {
    if (!isRecord(object) || typeof object.id !== 'string') continue
    if (!isObjectVisible(document, object)) continue
    const locked = isObjectLocked(document, object)
    switch (object.kind) {
      case 'point': {
        // 点对象本身就是端点；未锁定才给 objectId（可直接被拾取命令使用）。
        pushCandidate(candidates, 'endpoint', object.point, locked ? undefined : object.id)
        continue
      }
      case 'line': {
        const start = resolvePointOf(document, object.start)
        const end = resolvePointOf(document, object.end)
        if (start === undefined || end === undefined) continue
        pushCandidate(candidates, 'midpoint', [
          (start[0] + end[0]) / 2,
          (start[1] + end[1]) / 2,
          (start[2] + end[2]) / 2,
        ])
        continue
      }
      case 'polyline': {
        if (!Array.isArray(object.points)) continue
        let previous
        for (const ref of object.points) {
          const point = resolvePointOf(document, ref)
          if (point === undefined) {
            previous = undefined
            continue
          }
          if (previous !== undefined) {
            pushCandidate(candidates, 'midpoint', [
              (previous[0] + point[0]) / 2,
              (previous[1] + point[1]) / 2,
              (previous[2] + point[2]) / 2,
            ])
          }
          previous = point
        }
        // 闭合折线的回边中点也算（否则最后一段没有中点候选）。
        if (object.closed === true && previous !== undefined) {
          const first = resolvePointOf(document, object.points[0])
          if (first !== undefined) {
            pushCandidate(candidates, 'midpoint', [
              (previous[0] + first[0]) / 2,
              (previous[1] + first[1]) / 2,
              (previous[2] + first[2]) / 2,
            ])
          }
        }
        continue
      }
      case 'circle': {
        pushCandidate(candidates, 'center', resolvePointOf(document, object.center))
        continue
      }
      case 'ellipse': {
        pushCandidate(candidates, 'center', resolvePointOf(document, object.center))
        continue
      }
      case 'arc': {
        const geometry = arcGeometry(document, object)
        if (geometry !== undefined) pushCandidate(candidates, 'center', geometry.center)
        continue
      }
      case 'mesh': {
        const outline = objectOutline(document, object)
        if (outline !== null) {
          // 网格只给包围盒中心（8 个角点对捕捉来说噪声太大）。
          let minX = Infinity
          let minY = Infinity
          let minZ = Infinity
          let maxX = -Infinity
          let maxY = -Infinity
          let maxZ = -Infinity
          for (const point of outline.points) {
            if (point[0] < minX) minX = point[0]
            if (point[1] < minY) minY = point[1]
            if (point[2] < minZ) minZ = point[2]
            if (point[0] > maxX) maxX = point[0]
            if (point[1] > maxY) maxY = point[1]
            if (point[2] > maxZ) maxZ = point[2]
          }
          pushCandidate(candidates, 'center', [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2])
        }
        continue
      }
      default:
        continue
    }
  }
  return dedupe(candidates)
}

/**
 * 屏幕最近命中。
 *
 * @param {Array<{type:string, point:number[], objectId?:string}>} candidates
 * @param {readonly number[]|{elements:number[]}} viewProjection 列主序 4×4
 * @param {number} width 画布 CSS 宽
 * @param {number} height 画布 CSS 高
 * @param {{x:number, y:number}} pointer 画布内 CSS 坐标
 * @param {number} [thresholdPx]
 * @returns {{type:string, point:number[], objectId?:string, screen:{x:number,y:number}, distance:number}|null}
 */
export function pickSnapCandidate(
  candidates,
  viewProjection,
  width,
  height,
  pointer,
  thresholdPx = SNAP_THRESHOLD_PX,
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null
  if (!isRecord(pointer) || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return null
  const threshold = Number.isFinite(thresholdPx) && thresholdPx > 0 ? thresholdPx : SNAP_THRESHOLD_PX
  let best = null
  for (const candidate of candidates) {
    if (!isRecord(candidate) || !isVec3(candidate.point)) continue
    const screen = projectPointToScreen(candidate.point, viewProjection, width, height)
    if (screen === null) continue
    const distance = Math.hypot(pointer.x - screen.x, pointer.y - screen.y)
    if (distance > threshold) continue
    const priority = TYPE_PRIORITY[candidate.type] ?? 9
    if (
      best === null ||
      distance < best.distance - 1e-9 ||
      (Math.abs(distance - best.distance) <= 1e-9 && priority < best.priority)
    ) {
      best = {
        type: candidate.type,
        point: [...candidate.point],
        ...(candidate.objectId === undefined ? {} : { objectId: candidate.objectId }),
        screen: { x: screen.x, y: screen.y },
        distance,
        priority,
      }
    }
  }
  if (best === null) return null
  const { priority, ...hit } = best
  return hit
}

/**
 * 网格吸附：把点按间距取整（只动 X/Y，Z 保持——构造平面由调用方给）。
 *
 * @param {readonly number[]} point
 * @param {number} spacing 0.1 / 1（米）
 * @returns {number[]|null}
 */
export function snapPointToGrid(point, spacing) {
  if (!isVec3(point)) return null
  if (!Number.isFinite(spacing) || !(spacing > 0)) return null
  return [
    roundCoordinate(Math.round(point[0] / spacing) * spacing),
    roundCoordinate(Math.round(point[1] / spacing) * spacing),
    roundCoordinate(point[2]),
  ]
}

/** Shift 约束：屏幕位移取主导方向（水平/垂直），用于 Gumball 中心方块拖拽。 */
export function constrainScreenDelta(deltaX, deltaY, enabled = true) {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return [0, 0]
  if (enabled !== true) return [deltaX, deltaY]
  return Math.abs(deltaX) >= Math.abs(deltaY) ? [deltaX, 0] : [0, deltaY]
}

/**
 * 捕捉开关状态（状态栏/命令/视口共用）。
 *
 * 为什么不做成会话：捕捉是纯客户端偏好，没有服务端契约；一个订阅者集合就够，
 * 不需要进 `/api/geo/*` 的快照。
 *
 * @param {{enabled?:boolean, gridSize?:number}} [initial]
 */
export function createSnapSettings(initial = {}) {
  let enabled = initial.enabled !== false
  const initialGrid = SNAP_GRID_SIZES.includes(initial.gridSize) ? initial.gridSize : 1
  let gridSize = initialGrid
  const listeners = new Set()

  const snapshot = () => ({
    enabled,
    gridSize,
    /** 状态栏字样：「捕捉：开」/「捕捉：关」。 */
    text: enabled ? '捕捉：开' : '捕捉：关',
    /** 命令提示里的完整说明：类型 + 网格间距。 */
    detail: enabled
      ? `捕捉：开（端点/中点/中心，网格 ${gridSize} m，Shift 约束水平/垂直）`
      : '捕捉：关',
  })

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 捕捉状态订阅者失败', error)
      }
    }
  }

  return {
    get: snapshot,
    /** 切换开关，返回新状态。 */
    toggle() {
      enabled = !enabled
      emit()
      return snapshot()
    },
    setEnabled(value) {
      const next = value === true
      if (next === enabled) return snapshot()
      enabled = next
      emit()
      return snapshot()
    },
    /** 网格间距循环：1 m → 0.1 m → 1 m。 */
    cycleGridSize() {
      const index = SNAP_GRID_SIZES.indexOf(gridSize)
      gridSize = SNAP_GRID_SIZES[(index + 1) % SNAP_GRID_SIZES.length]
      emit()
      return snapshot()
    },
    setGridSize(value) {
      if (!SNAP_GRID_SIZES.includes(value)) return snapshot()
      gridSize = value
      emit()
      return snapshot()
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    release() {
      listeners.clear()
    },
  }
}

/** 给定候选类型，给“建构造点”提示用的标记文字。 */
export function snapLabel(type) {
  return SNAP_TYPE_LABELS[type] ?? String(type)
}
