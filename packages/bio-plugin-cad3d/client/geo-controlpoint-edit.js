/**
 * 控制点**多选 / 批量编辑**纯函数层（P292）。
 *
 * 覆盖 Rhino 式控制点编辑里与 DOM/three 无关的部分：
 *  - 多选集合归一化（跨曲线、去重、坏序号丢弃）；
 *  - 选中集合的质心（Gumball 中心 / 相对坐标 / 方向键 nudge 的参考点）；
 *  - 框选判定（窗口 / 交叉，屏幕坐标由视口投影后传入）；
 *  - 平移 / 旋转 / 缩放规格：虚拟控制点写曲线字段、点引用控制点写 point 对象，
 *    所有补丁合并成一次 `script(update)`（一条 undo）；
 *  - 批量删除（多选、跨曲线、按组倒序删、共享点只解引用）；
 *  - 命令行坐标解析（`dx,dy,dz` / `@dx,dy` / `w x,y,z` 绝对坐标）与 nudge 方向。
 *
 * 边界：本模块只计算“应该写什么补丁”，不改文档、不发请求、不碰 UI。调用方
 * 提交成功后自行刷新选择/状态；失败返回 `{ok:false, reason}`，零写入。
 */

import { findObject, planeBasis } from './geo-model.js'
import {
  controlPointGroups,
  deleteControlPointSpec,
  groupPositions,
  referencedElsewhere,
} from './geo-controlpoints.js'
import {
  buildTransformPatches,
  normalizeTransformOp,
  transformPoint,
} from './geo-transform.js'
import { normalizeCPlane } from './geo-cplane.js'
import { parseDrawPoint } from './geo-draw.js'

/** 方向键 nudge 默认步长（米）：与网格捕捉最小格 0.1 m 对齐。 */
export const CONTROL_POINT_NUDGE_STEP = 0.1

/** 可选步长（命令/调试 API 可设任意正数；这里只列常用档位）。 */
export const CONTROL_POINT_NUDGE_STEPS = Object.freeze([0.01, 0.1, 0.5, 1])

/** 框选判定时控制点小方块的半宽（px）：交叉窗口“碰到方块”就算选中。 */
export const CONTROL_POINT_MARKER_HALF_PX = 6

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

function fail(reason) {
  return { ok: false, reason }
}

function copyPoint(point) {
  return [point[0], point[1], point[2]]
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function unit(value) {
  const length = Math.hypot(value[0], value[1], value[2])
  if (!(length > 0)) return undefined
  return [value[0] / length, value[1] / length, value[2] / length]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function midpoint(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

/** 半径/半轴最小值：与单点拖动同一口径（文档容差的两倍，至少 1e-9）。 */
function minimumRadius(document) {
  const tolerance = Number.isFinite(document?.tolerance) ? document.tolerance : 1e-6
  return Math.max(tolerance * 2, 1e-9)
}

/** 控制点唯一键：曲线 + 组 + 组内序号。 */
export function controlPointSelectionKey(entry) {
  if (!isRecord(entry)) return ''
  if (typeof entry.curveId !== 'string' || entry.curveId === '') return ''
  if (!Number.isInteger(entry.groupIndex) || !Number.isInteger(entry.pointIndex)) return ''
  return `${entry.curveId}|${entry.groupIndex}|${entry.pointIndex}`
}

/** 两个控制点引用是否相同。 */
export function sameControlPointSelection(a, b) {
  return controlPointSelectionKey(a) !== '' && controlPointSelectionKey(a) === controlPointSelectionKey(b)
}

/**
 * 解析一个控制点引用：曲线/组/序号必须真实存在。
 *
 * @returns {{ok:true, object:object, group:object, pointIndex:number, position:number[],
 *   point:object|null, pointId:string|null, virtual:boolean}|{ok:false, reason:string}}
 */
export function resolveControlPointEntry(document, entry) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return fail('几何文档尚未加载。')
  }
  if (!isRecord(entry) || typeof entry.curveId !== 'string' || entry.curveId === '') {
    return fail('控制点引用缺少曲线 id。')
  }
  const object = findObject(document, entry.curveId)
  if (object === undefined) return fail(`未找到几何对象 ${entry.curveId}。`)
  const info = controlPointGroups(document, object.id)
  if (!Number.isInteger(entry.groupIndex) || entry.groupIndex < 0) {
    return fail('控制点组序号必须是整数。')
  }
  const group = info.groups[entry.groupIndex]
  if (group === undefined) {
    return fail(`控制点组序号 ${String(entry.groupIndex)} 超出范围。`)
  }
  const count = group.pointCount ?? group.pointIds.length
  if (!Number.isInteger(entry.pointIndex) || entry.pointIndex < 0 || entry.pointIndex >= count) {
    return fail(`控制点序号 ${String(entry.pointIndex)} 超出范围（0..${Math.max(count - 1, 0)}）。`)
  }
  const positions = groupPositions(document, group)
  const position = positions[entry.pointIndex]
  if (!isVec3(position)) {
    return fail(`控制点 ${entry.curveId} ${entry.groupIndex}:${entry.pointIndex} 缺少坐标。`)
  }
  const virtual = group.virtual === true
  return {
    ok: true,
    object,
    group,
    groupIndex: entry.groupIndex,
    pointIndex: entry.pointIndex,
    position: copyPoint(position),
    point: virtual ? group.points?.[entry.pointIndex] ?? null : null,
    pointId: virtual ? null : group.pointIds[entry.pointIndex] ?? null,
    virtual,
    readOnly: group.readOnly === true,
  }
}

/** 归一化单个引用；坏引用返回 null（多选里静默丢弃坏项）。 */
export function normalizeControlPointEntry(document, entry) {
  const resolved = resolveControlPointEntry(document, entry)
  if (resolved.ok !== true) return null
  return {
    curveId: resolved.object.id,
    groupIndex: resolved.groupIndex,
    pointIndex: resolved.pointIndex,
  }
}

/**
 * 归一化多选集合：跨曲线、按输入顺序、去重；不存在的点丢弃。
 *
 * @param {object} document
 * @param {unknown} entries
 * @returns {Array<{curveId:string, groupIndex:number, pointIndex:number}>}
 */
export function normalizeControlPointSelectionSet(document, entries) {
  if (!Array.isArray(entries)) return []
  const result = []
  const seen = new Set()
  for (const entry of entries) {
    const normalized = normalizeControlPointEntry(document, entry)
    if (normalized === null) continue
    const key = controlPointSelectionKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

/**
 * 选中控制点的质心（Gumball 中心、相对坐标基准）。
 *
 * @returns {{ok:true, center:number[], count:number, entries:Array}|{ok:false, reason:string}}
 */
export function controlPointCentroid(document, entries) {
  const normalized = normalizeControlPointSelectionSet(document, entries)
  if (normalized.length === 0) return fail('没有选中控制点。')
  const sum = [0, 0, 0]
  for (const entry of normalized) {
    const resolved = resolveControlPointEntry(document, entry)
    if (resolved.ok !== true) return resolved
    for (let index = 0; index < 3; index += 1) sum[index] += resolved.position[index]
  }
  return {
    ok: true,
    center: sum.map((value) => value / normalized.length),
    count: normalized.length,
    entries: normalized,
  }
}

/** 选中控制点的包围盒（调试/验收读“这组点占多大”）。 */
export function controlPointBounds(document, entries) {
  const normalized = normalizeControlPointSelectionSet(document, entries)
  if (normalized.length === 0) return null
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const entry of normalized) {
    const resolved = resolveControlPointEntry(document, entry)
    if (resolved.ok !== true) continue
    for (let index = 0; index < 3; index += 1) {
      min[index] = Math.min(min[index], resolved.position[index])
      max[index] = Math.max(max[index], resolved.position[index])
    }
  }
  if (!min.every((value) => Number.isFinite(value))) return null
  return { min, max, center: midpoint(min, max), count: normalized.length }
}

/** 两个屏幕点是否在矩形里（含边界）。 */
function insideRect(x, y, left, top, right, bottom) {
  return x >= left && x <= right && y >= top && y <= bottom
}

/**
 * 控制点框选：窗口（左 → 右）严格在框内；交叉（右 → 左）包含标记方块
 * 与窗口边界接触的点（半宽 `markerHalfPx`，与视觉方块一致）。
 *
 * @param {Array<{curveId:string, groupIndex:number, pointIndex:number, x:number, y:number}>} entries
 *   视口投影后的可见控制点标记（隐藏/锁定曲线不在列表里）。
 * @param {{start:{x:number,y:number}, end:{x:number,y:number}}} rect
 * @param {{markerHalfPx?:number}} [options]
 * @returns {{ok:true, mode:'window'|'crossing', entries:Array, count:number}|{ok:false, reason:string}}
 */
export function controlPointScreenBoxSelect(entries, rect, options = {}) {
  if (!Array.isArray(entries)) return fail('控制点框选需要标记列表。')
  if (!isRecord(rect) || !isRecord(rect.start) || !isRecord(rect.end)) {
    return fail('框选需要起点/终点。')
  }
  const values = [rect.start.x, rect.start.y, rect.end.x, rect.end.y]
  if (!values.every((value) => Number.isFinite(value))) return fail('框选坐标不合法。')
  const mode = rect.end.x < rect.start.x ? 'crossing' : 'window'
  const left = Math.min(rect.start.x, rect.end.x)
  const right = Math.max(rect.start.x, rect.end.x)
  const top = Math.min(rect.start.y, rect.end.y)
  const bottom = Math.max(rect.start.y, rect.end.y)
  const half =
    Number.isFinite(options.markerHalfPx) && options.markerHalfPx >= 0
      ? options.markerHalfPx
      : CONTROL_POINT_MARKER_HALF_PX
  const margin = mode === 'crossing' ? half : 0
  const hits = []
  const seen = new Set()
  for (const entry of entries) {
    if (!isRecord(entry) || !Number.isFinite(entry.x) || !Number.isFinite(entry.y)) continue
    if (
      !insideRect(entry.x, entry.y, left - margin, top - margin, right + margin, bottom + margin)
    ) {
      continue
    }
    const identity = {
      curveId: entry.curveId,
      groupIndex: entry.groupIndex,
      pointIndex: entry.pointIndex,
    }
    const key = controlPointSelectionKey(identity)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    hits.push(identity)
  }
  return { ok: true, mode, entries: hits, count: hits.length }
}

/**
 * 每个选中控制点按变换 op 算出的新坐标（视口实时预览用）。
 *
 * @returns {{ok:true, op:object, entries:Array<{curveId,groupIndex,pointIndex,position:number[]}>,
 *   count:number}|{ok:false, reason:string}}
 */
export function controlPointTransformPositions(document, entries, rawOp) {
  const normalized = normalizeControlPointSelectionSet(document, entries)
  if (normalized.length === 0) return fail('没有选中控制点。')
  const opResult = normalizeTransformOp(rawOp)
  if (opResult.ok !== true) return fail(opResult.message)
  const op = opResult.op
  const moved = []
  for (const entry of normalized) {
    const resolved = resolveControlPointEntry(document, entry)
    if (resolved.ok !== true) return resolved
    const position = transformPoint(resolved.position, op)
    if (position === null) return fail(`控制点 ${entry.curveId} 的坐标无法变换。`)
    moved.push({ ...entry, position: copyPoint(position) })
  }
  return { ok: true, op, entries: moved, count: moved.length }
}

/* ─────────────────────── 虚拟控制点：曲线字段补丁 ─────────────────────── */

function vec3(value) {
  if (!isVec3(value)) return undefined
  return [value[0], value[1], value[2]]
}

/** 把一组 (组,序号) → 新坐标写进曲线字段补丁。 */
function virtualObjectPatch(document, target) {
  const { object, updates } = target
  const patch = {}
  const original = new Map()
  const positionOf = (groupIndex, pointIndex, group) => {
    const key = `${groupIndex}:${pointIndex}`
    if (updates.has(key)) return updates.get(key).position
    if (!original.has(key)) {
      const positions = groupPositions(document, group)
      original.set(key, positions[pointIndex])
    }
    return original.get(key)
  }
  const updateOf = (groupIndex, pointIndex) => updates.get(`${groupIndex}:${pointIndex}`)

  switch (object.kind) {
    case 'line':
    case 'arc': {
      for (const update of updates.values()) {
        const field = update.point?.field
        if (typeof field === 'string' && isVec3(update.position)) patch[field] = copyPoint(update.position)
      }
      break
    }
    case 'polyline':
    case 'spline':
    case 'nurbs-curve': {
      const fields = new Set()
      for (const update of updates.values()) {
        if (typeof update.point?.field === 'string') fields.add(update.point.field)
      }
      for (const field of fields) {
        const source = Array.isArray(object[field]) ? object[field] : []
        const next = source.map((value, index) => vec3(value) ?? value)
        for (const update of updates.values()) {
          if (update.point?.field !== field) continue
          const index = update.point.index
          if (!Number.isInteger(index) || index < 0 || index >= next.length) continue
          next[index] = copyPoint(update.position)
        }
        patch[field] = next
      }
      break
    }
    case 'circle': {
      const group = target.groups[0]
      const centerUpdate = updateOf(0, 0)
      const radiusUpdate = updateOf(0, 1)
      const center = centerUpdate?.position ?? positionOf(0, 0, group)
      const normal = unit(vec3(object.normal) ?? [0, 0, 1]) ?? [0, 0, 1]
      const basis = planeBasis(normal)
      const radiusHandle = radiusUpdate?.position ??
        [
          center[0] + basis.u[0] * (object.radius ?? 0),
          center[1] + basis.u[1] * (object.radius ?? 0),
          center[2] + basis.u[2] * (object.radius ?? 0),
        ]
      if (centerUpdate !== undefined && isVec3(centerUpdate.position)) {
        patch.center = copyPoint(centerUpdate.position)
      }
      if (radiusUpdate !== undefined) {
        patch.radius = Math.max(distance(center, radiusHandle), minimumRadius(document))
      } else if (centerUpdate !== undefined) {
        // 只动圆心时半径不变；这里不写 radius，避免无意义的补丁字段。
      }
      break
    }
    case 'ellipse': {
      const group = target.groups[0]
      const centerUpdate = updateOf(0, 0)
      const majorUpdate = updateOf(0, 1)
      const minorUpdate = updateOf(0, 2)
      const center = centerUpdate?.position ?? positionOf(0, 0, group)
      const normal = unit(vec3(object.normal) ?? [0, 0, 1]) ?? [0, 0, 1]
      const basis = planeBasis(normal)
      const rotation = Number.isFinite(object.rotation) ? object.rotation : 0
      const cos = Math.cos(rotation)
      const sin = Math.sin(rotation)
      const majorDirection =
        unit([
          basis.u[0] * cos + basis.v[0] * sin,
          basis.u[1] * cos + basis.v[1] * sin,
          basis.u[2] * cos + basis.v[2] * sin,
        ]) ?? basis.u
      const minorDirection = unit([
        normal[1] * majorDirection[2] - normal[2] * majorDirection[1],
        normal[2] * majorDirection[0] - normal[0] * majorDirection[2],
        normal[0] * majorDirection[1] - normal[1] * majorDirection[0],
      ]) ?? basis.v
      const majorHandle = majorUpdate?.position ??
        [
          center[0] + majorDirection[0] * (object.majorRadius ?? 0),
          center[1] + majorDirection[1] * (object.majorRadius ?? 0),
          center[2] + majorDirection[2] * (object.majorRadius ?? 0),
        ]
      const minorHandle = minorUpdate?.position ??
        [
          center[0] + minorDirection[0] * (object.minorRadius ?? 0),
          center[1] + minorDirection[1] * (object.minorRadius ?? 0),
          center[2] + minorDirection[2] * (object.minorRadius ?? 0),
        ]
      if (centerUpdate !== undefined && isVec3(centerUpdate.position)) {
        patch.center = copyPoint(centerUpdate.position)
      }
      if (majorUpdate !== undefined || minorUpdate !== undefined) {
        const minimum = minimumRadius(document)
        const majorRadius = Math.max(distance(center, majorHandle), minimum)
        const minorRadius = Math.min(Math.max(distance(center, minorHandle), minimum), majorRadius)
        patch.majorRadius = majorRadius
        patch.minorRadius = minorRadius
        if (majorUpdate !== undefined) {
          const direction = unit([
            majorHandle[0] - center[0],
            majorHandle[1] - center[1],
            majorHandle[2] - center[2],
          ])
          if (direction !== undefined) {
            patch.rotation = Math.atan2(dot(direction, basis.v), dot(direction, basis.u))
          }
        }
      }
      break
    }
    default:
      return fail(`对象类型 ${String(object.kind)} 的虚拟控制点无法变换。`)
  }
  return { ok: true, patch }
}

/* ─────────────────────────── 变换 / 移动规格 ─────────────────────────── */

/**
 * 变换选中控制点：虚拟点改曲线字段，点引用点改 point 对象；所有补丁合并。
 *
 * 只读源链（trimmed/offset）里的控制点整批拒绝（不做“部分写入”）；半径/半轴
 * 手柄变换后仍满足最小值与 major ≥ minor 约束。
 *
 * @returns {{ok:true, patches:Array<{id:string,patch:object}>, pointIds:string[],
 *   affectedIds:string[], count:number, entries:Array}|{ok:false, reason:string}}
 */
export function controlPointTransformSpec(document, entries, rawOp) {
  const normalized = normalizeControlPointSelectionSet(document, entries)
  if (normalized.length === 0) return fail('没有选中控制点。')
  const opResult = normalizeTransformOp(rawOp)
  if (opResult.ok !== true) return fail(opResult.message)
  const op = opResult.op

  const virtualTargets = new Map()
  const pointIds = []
  const affected = new Set()
  for (const entry of normalized) {
    const resolved = resolveControlPointEntry(document, entry)
    if (resolved.ok !== true) return resolved
    if (resolved.readOnly) {
      return fail(`控制点属于只读源链（${resolved.object.id} ${resolved.group.label}），请直接编辑源曲线。`)
    }
    affected.add(resolved.object.id)
    if (resolved.virtual !== true) {
      if (typeof resolved.pointId !== 'string' || resolved.pointId === '') {
        return fail(`控制点 ${entry.curveId} ${entry.groupIndex}:${entry.pointIndex} 缺少点对象。`)
      }
      if (!pointIds.includes(resolved.pointId)) pointIds.push(resolved.pointId)
      continue
    }
    const key = `${entry.curveId}|${resolved.groupIndex}`
    let target = virtualTargets.get(key)
    if (target === undefined) {
      target = {
        object: resolved.object,
        groups: controlPointGroups(document, resolved.object.id).groups,
        updates: new Map(),
      }
      virtualTargets.set(key, target)
    }
    target.updates.set(`${resolved.groupIndex}:${resolved.pointIndex}`, {
      position: transformPoint(resolved.position, op),
      point: resolved.point,
    })
  }

  const patches = []
  const patchedIds = new Set()

  // 点引用控制点：直接变换 point 对象（曲线自动跟随）。
  if (pointIds.length > 0) {
    const pointResult = buildTransformPatches(document, pointIds, op)
    if (pointResult.ok !== true) return pointResult
    for (const patch of pointResult.patches) {
      patches.push(patch)
      patchedIds.add(patch.id)
    }
    // 点引用圆/椭圆只有圆心一个控制点：缩放时半径/半轴必须一起缩放。
    if (op.kind === 'scale') {
      if (op.axis !== undefined) {
        return fail('轴向缩放不能作用于点引用圆/椭圆的半径（需要真 NURBS 或对象级变换）。')
      }
      for (const entry of normalized) {
        const resolved = resolveControlPointEntry(document, entry)
        if (resolved.ok !== true || resolved.virtual === true) continue
        if (resolved.object.kind !== 'circle' && resolved.object.kind !== 'ellipse') continue
        if (resolved.point?.kind !== 'center' && resolved.groupIndex !== 0) continue
        if (resolved.point !== null && resolved.point.kind !== 'center') continue
        const id = resolved.object.id
        const existing = patches.find((patch) => patch.id === id)
        if (resolved.object.kind === 'circle') {
          const radius = Math.max(
            (Number.isFinite(resolved.object.radius) ? resolved.object.radius : 0) * op.factor,
            minimumRadius(document),
          )
          if (existing === undefined) patches.push({ id, patch: { radius } })
          else existing.patch = { ...existing.patch, radius }
        } else {
          const majorRadius = Math.max(
            (Number.isFinite(resolved.object.majorRadius) ? resolved.object.majorRadius : 0) *
              op.factor,
            minimumRadius(document),
          )
          const minorRadius = Math.max(
            (Number.isFinite(resolved.object.minorRadius) ? resolved.object.minorRadius : 0) *
              op.factor,
            minimumRadius(document),
          )
          const value = { majorRadius, minorRadius }
          if (existing === undefined) patches.push({ id, patch: value })
          else existing.patch = { ...existing.patch, ...value }
        }
      }
    }
  }

  // 虚拟控制点：按曲线合并成一条曲线字段 patch。
  for (const target of virtualTargets.values()) {
    const result = virtualObjectPatch(document, target)
    if (result.ok !== true) return result
    const existing = patches.find((patch) => patch.id === target.object.id)
    if (existing === undefined) patches.push({ id: target.object.id, patch: result.patch })
    else existing.patch = { ...existing.patch, ...result.patch }
    patchedIds.add(target.object.id)
  }

  if (patches.length === 0) return fail('没有产生任何控制点补丁。')
  return {
    ok: true,
    patches,
    pointIds,
    affectedIds: [...affected],
    count: normalized.length,
    entries: normalized,
    op,
  }
}

/** 平移选中控制点（拖拽/方向键/坐标输入共用；`delta` 单位米）。 */
export function controlPointMoveSpec(document, entries, delta) {
  if (!isVec3(delta)) return fail('移动需要三个有限数字 [dx, dy, dz]（米）。')
  return controlPointTransformSpec(document, entries, { kind: 'move', delta })
}

/* ─────────────────────────── 批量删除 ─────────────────────────── */

function cloneForEdit(document) {
  return {
    ...document,
    objects: document.objects.map((object) => ({ ...object })),
  }
}

function applyPatchToDocument(document, patch) {
  const object = document.objects.find((candidate) => candidate?.id === patch.id)
  if (object === undefined) return
  Object.assign(object, patch.patch)
}

/**
 * 批量删除控制点：按对象/组倒序删，跨曲线、跨组；所有 update 合并成一条
 * 脚本事务。共享点只解除被编辑对象的引用，仍被其它对象引用的点对象保留。
 *
 * @returns {{ok:true, patches:Array<{id:string,patch:object}>, deleteIds:string[],
 *   removedPointIds:string[], count:number, virtual:boolean, objectIds:string[]}
 *   |{ok:false, reason:string}}
 */
export function deleteControlPointsSpec(document, entries) {
  const normalized = normalizeControlPointSelectionSet(document, entries)
  if (normalized.length === 0) return fail('没有选中控制点。')
  const work = cloneForEdit(document)
  const patchesById = new Map()
  const removed = new Set()
  const objectIds = []
  let count = 0
  let virtual = true

  // 每个对象内按组倒序、组内按序号倒序：删除高序号不会让低序号失效。
  const byObject = new Map()
  for (const entry of normalized) {
    const list = byObject.get(entry.curveId) ?? []
    list.push(entry)
    byObject.set(entry.curveId, list)
  }
  for (const [objectId, list] of byObject) {
    objectIds.push(objectId)
    const ordered = [...list].sort((a, b) => {
      if (a.groupIndex !== b.groupIndex) return b.groupIndex - a.groupIndex
      return b.pointIndex - a.pointIndex
    })
    for (const entry of ordered) {
      const spec = deleteControlPointSpec(
        work,
        entry.curveId,
        entry.groupIndex,
        entry.pointIndex,
      )
      if (spec.ok !== true) return spec
      for (const patch of spec.patches) {
        const previous = patchesById.get(patch.id)
        patchesById.set(
          patch.id,
          previous === undefined ? patch.patch : { ...previous, ...patch.patch },
        )
        applyPatchToDocument(work, patch)
      }
      for (const pointId of spec.removedPointIds) removed.add(pointId)
      if (spec.virtual !== true) virtual = false
      count += 1
    }
  }

  // 删除后仍在 work 文档里被引用的点保留（只解除本对象引用）。
  const deleteIds = [...removed].filter((pointId) => !referencedElsewhere(work, '', pointId))
  const patches = [...patchesById].map(([id, patch]) => ({ id, patch }))
  return {
    ok: true,
    patches,
    deleteIds,
    removedPointIds: [...removed],
    count,
    virtual,
    objectIds,
  }
}

/* ─────────────────────────── 命令行坐标 / nudge ─────────────────────────── */

/**
 * 解析控制点移动输入。
 *
 * 三种写法（与需求一致）：
 *  - `dx,dy,dz`（也可 2 个数）→ 相对增量，方向沿当前工作平面 X/Y/法向；
 *  - `@dx,dy` → 同上（Rhino 相对坐标写法）；
 *  - `w x,y,z` / `w0,0,0` → **绝对世界坐标**（选中集合的质心移动到这里）；
 *  - `a x,y,z` → 绝对工作平面坐标（u,v,w），质心移动到这里。
 *
 * @param {unknown} text
 * @param {{cplane?:unknown, centroid?:unknown}} [options]
 * @returns {{ok:true, mode:'delta'|'absolute', delta?:number[], target?:number[],
 *   relative:boolean, values:number[], text:string}|{ok:false, reason:string}}
 */
export function parseControlPointMoveInput(text, options = {}) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') {
    return fail('请输入坐标：dx,dy,dz / @dx,dy / w x,y,z（绝对坐标）。')
  }
  const plane = normalizeCPlane(options.cplane)
  const centroid = isVec3(options.centroid) ? copyPoint(options.centroid) : null
  if (centroid === null) return fail('当前没有选中控制点，无法移动。')

  const absoluteMatch = /^([wa])\s*(.*)$/i.exec(raw)
  if (absoluteMatch !== null) {
    const kind = absoluteMatch[1].toLowerCase()
    const body = absoluteMatch[2].trim()
    const tokens = body.split(/[\s,]+/).filter((token) => token !== '')
    if (tokens.length < 2 || tokens.length > 3) {
      return fail(`坐标需要 2–3 个数（当前 ${tokens.length} 个）；写法：w x,y,z。`)
    }
    const values = []
    for (const token of tokens) {
      const value = Number(token)
      if (!Number.isFinite(value)) return fail(`「${token}」不是有效数字；坐标只接受有限数值。`)
      values.push(Object.is(value, -0) ? 0 : value)
    }
    const u = values[0]
    const v = values[1]
    const w = values[2] ?? 0
    const target =
      kind === 'w'
        ? [u, v, w]
        : [
            plane.origin[0] + plane.xAxis[0] * u + plane.yAxis[0] * v + plane.normal[0] * w,
            plane.origin[1] + plane.xAxis[1] * u + plane.yAxis[1] * v + plane.normal[1] * w,
            plane.origin[2] + plane.xAxis[2] * u + plane.yAxis[2] * v + plane.normal[2] * w,
          ]
    return {
      ok: true,
      mode: 'absolute',
      target,
      delta: [target[0] - centroid[0], target[1] - centroid[1], target[2] - centroid[2]],
      relative: false,
      values,
      text: raw,
    }
  }

  const relativeText = raw.startsWith('@') ? raw : `@${raw}`
  const parsed = parseDrawPoint(relativeText, { lastPoint: centroid, cplane: plane })
  if (parsed.ok !== true) return fail(parsed.message)
  return {
    ok: true,
    mode: 'delta',
    delta: [
      parsed.point[0] - centroid[0],
      parsed.point[1] - centroid[1],
      parsed.point[2] - centroid[2],
    ],
    relative: true,
    values: parsed.values,
    text: raw,
  }
}

/** 一行输入是否像控制点坐标（命令栏直接输入时用来抢在命令解析之前）。 */
export function looksLikeControlPointCoordinates(text) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return false
  if (raw.startsWith('@')) return true
  if (/^[wa]\s*[-+.\d]/i.test(raw)) return true
  return /^[-+]?[\d.]/.test(raw) && /^[-+.\d\s,eE]+$/.test(raw)
}

/**
 * 方向键 nudge 的世界增量（米）：沿当前工作平面 X/Y/法向。
 *
 * 方向接受 `ArrowLeft/ArrowRight/ArrowUp/ArrowDown/PageUp/PageDown`
 * 与 `left/right/up/down/in/out/-x/+x/-y/+y/-z/+z`。
 *
 * @returns {number[]|null} 增量；方向无法识别时 null。
 */
export function controlPointNudgeDelta(cplane, direction, step) {
  const plane = normalizeCPlane(cplane)
  const size = Number.isFinite(step) && step > 0 ? step : CONTROL_POINT_NUDGE_STEP
  const normalized = typeof direction === 'string' ? direction.trim() : ''
  const table = {
    arrowleft: [-1, 0, 0],
    left: [-1, 0, 0],
    '-x': [-1, 0, 0],
    arrowright: [1, 0, 0],
    right: [1, 0, 0],
    '+x': [1, 0, 0],
    x: [1, 0, 0],
    arrowdown: [0, -1, 0],
    down: [0, -1, 0],
    '-y': [0, -1, 0],
    arrowup: [0, 1, 0],
    up: [0, 1, 0],
    '+y': [0, 1, 0],
    y: [0, 1, 0],
    pageup: [0, 0, 1],
    in: [0, 0, 1],
    '+z': [0, 0, 1],
    pagedown: [0, 0, -1],
    out: [0, 0, -1],
    '-z': [0, 0, -1],
  }
  const coords = table[normalized.toLowerCase()]
  if (coords === undefined) return null
  return [
    (plane.xAxis[0] * coords[0] + plane.yAxis[0] * coords[1] + plane.normal[0] * coords[2]) * size,
    (plane.xAxis[1] * coords[0] + plane.yAxis[1] * coords[1] + plane.normal[1] * coords[2]) * size,
    (plane.xAxis[2] * coords[0] + plane.yAxis[2] * coords[1] + plane.normal[2] * coords[2]) * size,
  ]
}

/** 解析 nudge 步长输入（≥0.0001 且有限）；非法返回 null。 */
export function parseControlPointNudgeStep(value) {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 1e6) return null
  return numeric
}

/** 选中集合摘要文案（状态栏/通知共用）：`3 个控制点（2 条曲线）`。 */
export function controlPointSelectionText(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '未选中控制点'
  const curves = new Set()
  for (const entry of entries) {
    if (typeof entry?.curveId === 'string') curves.add(entry.curveId)
  }
  return `${entries.length} 个控制点（${curves.size} 条曲线）`
}
