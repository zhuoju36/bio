/**
 * NURBS 节点插入/删除的**文档同步规划层**（P221）。
 *
 * 分工（与 `geo-controlpoints.js` 同一定位）：
 *  - 内核只在 worker 里改它自己的曲线对象，返回编辑后的 poles/knots/mults；
 *  - 文档仍以**点引用**表达极点，必须把“新控制点数组”翻译成一个原子事务：
 *    更新被重算的已有点、创建新增极点、删除不再被引用的旧极点、更新曲线本身；
 *  - 本文件只做这份纯计算（Node 单测可直接断言补丁），不发请求、不碰 DOM/three。
 *
 * 下标映射采用**按 index 复用**（任务口径）：前 `min(旧,新)` 个极点沿用原点 id，
 * 只改坐标；新增极点追加在尾部；`新 < 旧` 时尾部多余的点从文档删除（仍被其它
 * 对象引用时保留点对象，只解除本曲线的引用）。节点插入会重算一部分已有极点的
 * 坐标，所以“已有点也要更新”不是冗余写。
 */

import { findObject, isArchDocument } from './geo-model.js'
import { referencedElsewhere } from './geo-controlpoints.js'
import { predictCreatedIds } from './geo-transform.js'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.slice(0, 3).every((component) => typeof component === 'number' && Number.isFinite(component))
  )
}

function fail(reason) {
  return { ok: false, reason }
}

/** 文档里的点坐标；缺失/坏坐标返回 null（坏文档不能抛异常）。 */
function pointPosition(document, pointId) {
  const object = findObject(document, pointId)
  if (object === undefined || object.kind !== 'point') return null
  return isVec3(object.point) ? [object.point[0], object.point[1], object.point[2]] : null
}

/** 极点坐标：v3 曲线自带数组，旧文档是 `pt-N` 点引用。 */
function polePosition(document, value) {
  if (isVec3(value)) return [value[0], value[1], value[2]]
  if (typeof value === 'string' && value !== '') return pointPosition(document, value)
  return null
}

/** 曲线是否已用 v3 坐标极点（数组）而不是点引用。 */
function hasCoordinatePoles(object) {
  return (
    Array.isArray(object?.controlPoints) &&
    object.controlPoints.some((entry) => Array.isArray(entry))
  )
}

/** 极点/节点计数：通知与验收共用一份口径（内部节点 = distinct 节点数 - 2）。 */
export function nurbsKnotCounts(object) {
  const poleCount = Array.isArray(object?.controlPoints) ? object.controlPoints.length : 0
  const knotCount = Array.isArray(object?.knots) ? object.knots.length : 0
  return {
    poles: poleCount,
    knots: knotCount,
    internalKnots: Math.max(0, knotCount - 2),
    degree: Number.isInteger(object?.degree) ? object.degree : 0,
  }
}

/**
 * 曲线定义签名：用于在“内核编辑耗时”与“写文档”之间发现文档已被改过。
 *
 * 必须含**解析后的极点坐标**：只比较 id 数组时，拖动极点（坐标变了、id 不变）
 * 会被误判成“没变化”，把基于旧几何算出的控制点写进新文档。
 */
export function nurbsKnotSignature(document, object) {
  if (!isArchDocument(document) || !isRecord(object) || object.kind !== 'nurbs-curve') return null
  const ids = Array.isArray(object.controlPoints) ? object.controlPoints : []
  const poles = ids.map((entry) => polePosition(document, entry))
  if (poles.some((pole) => pole === null)) return null
  return JSON.stringify([
    Number.isInteger(object.degree) ? object.degree : null,
    object.periodic === true,
    ids,
    poles,
    Array.isArray(object.knots) ? object.knots : null,
    Array.isArray(object.multiplicities) ? object.multiplicities : null,
    Array.isArray(object.weights) ? object.weights : null,
  ])
}

/**
 * 把内核节点编辑结果翻译成一条脚本事务。
 *
 * @param {object} document 当前几何文档
 * @param {string} curveId `nurbs-curve` 对象 id
 * @param {{controlPoints:unknown, info?:unknown}} edit 内核/HTTP 的编辑结果
 * @returns {{ok:true, objectId:string, createPoints:number[][], expectedPointIds:string[],
 *   patches:Array<{id:string, patch:object}>, deleteIds:string[],
 *   poleCountBefore:number, poleCountAfter:number, knotCountBefore:number,
 *   knotCountAfter:number, neighborPointId:string|null,
 *   updatedPointIds:string[], removedPointIds:string[]}|{ok:false, reason:string}}
 */
export function planNurbsKnotEdit(document, curveId, edit) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  const object = findObject(document, curveId)
  if (object === undefined) return fail(`未找到几何对象 ${String(curveId)}。`)
  if (object.kind !== 'nurbs-curve') {
    return fail(`${String(object.id)} 不是 NURBS 曲线，不能同步节点编辑。`)
  }
  if (!isRecord(edit) || !isRecord(edit.controlPoints)) {
    return fail('内核节点编辑结果缺少控制点；未写入文档。')
  }
  const controlPoints = edit.controlPoints
  const degree = controlPoints.degree
  const periodic = controlPoints.periodic
  const rational = controlPoints.rational
  if (typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1) {
    return fail('内核节点编辑结果的次数不合法；未写入文档。')
  }
  if (typeof periodic !== 'boolean' || typeof rational !== 'boolean') {
    return fail('内核节点编辑结果缺少 periodic/rational；未写入文档。')
  }
  if (degree !== object.degree) {
    return fail(`节点编辑改变了次数（${String(object.degree)} → ${degree}）；未写入文档。`)
  }
  if (periodic !== (object.periodic === true)) {
    return fail('节点编辑改变了周期标志；未写入文档。')
  }
  const poles = controlPoints.poles
  if (!Array.isArray(poles) || poles.length < degree + 1 || !poles.every(isVec3)) {
    return fail('内核节点编辑结果的极点数组不合法；未写入文档。')
  }
  const knots = controlPoints.knots
  const multiplicities = controlPoints.multiplicities
  if (!Array.isArray(knots) || !Array.isArray(multiplicities)) {
    return fail('内核节点编辑结果缺少 knots/multiplicities；未写入文档。')
  }
  if (knots.length < 2 || knots.length !== multiplicities.length) {
    return fail('内核节点编辑结果的 knots 与重数长度不一致；未写入文档。')
  }
  if (
    !knots.every((knot) => typeof knot === 'number' && Number.isFinite(knot)) ||
    !multiplicities.every(
      (multiplicity) => Number.isInteger(multiplicity) && multiplicity >= 1,
    )
  ) {
    return fail('内核节点编辑结果的 knots/重数不是有限数或正整数；未写入文档。')
  }

  const oldIds = object.controlPoints
  if (!Array.isArray(oldIds) || oldIds.length === 0) {
    return fail(`NURBS 曲线 ${object.id} 没有极点；未写入文档。`)
  }

  const newCount = poles.length
  const oldCount = oldIds.length

  // v3（P231 起）：极点自带坐标，节点编辑只写曲线自身的 controlPoints，
  // 不创建/删除 point 对象——曲线不再引用点，点数变化与对象数无关。
  if (hasCoordinatePoles(object)) {
    let weights
    if (rational === true) {
      if (!Array.isArray(controlPoints.weights) || controlPoints.weights.length !== newCount) {
        return fail('有理曲线的 weights 与极点数量不一致；未写入文档。')
      }
      if (
        !controlPoints.weights.every(
          (weight) => typeof weight === 'number' && Number.isFinite(weight) && weight > 0,
        )
      ) {
        return fail('有理曲线的 weights 含非法值；未写入文档。')
      }
      weights = [...controlPoints.weights]
    } else if (Array.isArray(object.weights)) {
      weights = new Array(newCount).fill(1)
    }
    const patch = {
      controlPoints: poles.map((position) => [position[0], position[1], position[2]]),
      knots: [...knots],
      multiplicities: [...multiplicities],
    }
    if (weights !== undefined) patch.weights = weights
    return {
      ok: true,
      objectId: object.id,
      virtual: true,
      createPoints: [],
      expectedPointIds: [],
      createCount: 0,
      patches: [{ id: object.id, patch }],
      deleteIds: [],
      poleCountBefore: oldCount,
      poleCountAfter: newCount,
      knotCountBefore: Array.isArray(object.knots) ? object.knots.length : 0,
      knotCountAfter: knots.length,
      neighborPointId: null,
      neighborPointIndex: newCount === 0 ? null : newCount - 1,
      updatedPointIds: [],
      removedPointIds: [],
      newPoleCoordinates: poles.map((position) => [position[0], position[1], position[2]]),
    }
  }

  if (!oldIds.every((id) => typeof id === 'string' && id !== '')) {
    return fail(`NURBS 曲线 ${object.id} 的极点引用不合法；未写入文档。`)
  }

  const createdCount = Math.max(0, newCount - oldCount)
  const expectedPointIds = predictCreatedIds(
    document,
    Array.from({ length: createdCount }, () => 'point'),
  )
  if (expectedPointIds.length !== createdCount) {
    return fail('无法按文档计数器预测新极点 id，请刷新文档后重试。')
  }

  const pointPatches = new Map()
  const newControlPoints = []
  const newPoleCoordinates = []
  const kept = Math.min(oldCount, newCount)
  for (let index = 0; index < kept; index += 1) {
    const pointId = oldIds[index]
    const position = poles[index]
    const existing = pointPosition(document, pointId)
    if (existing === null) {
      return fail(`极点 ${pointId} 在文档里不存在或坐标不完整；未写入文档。`)
    }
    newControlPoints.push(pointId)
    newPoleCoordinates.push([position[0], position[1], position[2]])
    pointPatches.set(pointId, {
      id: pointId,
      patch: { point: [position[0], position[1], position[2]] },
    })
  }
  const createPoints = []
  for (let index = kept; index < newCount; index += 1) {
    const position = poles[index]
    const pointId = expectedPointIds[index - kept]
    if (typeof pointId !== 'string' || pointId === '') {
      return fail('预测的新极点 id 不合法；未写入文档。')
    }
    newControlPoints.push(pointId)
    newPoleCoordinates.push([position[0], position[1], position[2]])
    createPoints.push({ kind: 'point', point: [position[0], position[1], position[2]] })
  }

  // 被淘汰的旧极点：从尾部开始解除引用。仍被其它对象引用（或在本曲线新数组里
  // 复用了同一个点 id）时不删点对象，只让本曲线不再引用它。
  const removedPointIds = []
  const deleteIds = []
  for (let index = oldCount - 1; index >= newCount; index -= 1) {
    const pointId = oldIds[index]
    if (removedPointIds.includes(pointId)) continue
    removedPointIds.push(pointId)
    if (newControlPoints.includes(pointId)) continue
    if (referencedElsewhere(document, object.id, pointId)) continue
    deleteIds.push(pointId)
  }
  deleteIds.reverse()

  let weights
  if (rational === true) {
    if (!Array.isArray(controlPoints.weights) || controlPoints.weights.length !== newCount) {
      return fail('有理曲线的 weights 与极点数量不一致；未写入文档。')
    }
    if (
      !controlPoints.weights.every(
        (weight) => typeof weight === 'number' && Number.isFinite(weight) && weight > 0,
      )
    ) {
      return fail('有理曲线的 weights 含非法值；未写入文档。')
    }
    weights = [...controlPoints.weights]
  } else if (Array.isArray(object.weights)) {
    // 文档原本带权重、内核却判成非有理：OCCT 只在权重全等时退化，等权与
    // “补全为 1”表达同一条曲线。补成全 1 让文档保持合法形状（否则旧权重长度
    // 与新极点数量不一致，写闸门会拒绝整条事务）。
    weights = new Array(newCount).fill(1)
  }

  const patch = {
    controlPoints: newControlPoints,
    knots: [...knots],
    multiplicities: [...multiplicities],
  }
  if (weights !== undefined) patch.weights = weights

  return {
    ok: true,
    objectId: object.id,
    createPoints,
    expectedPointIds,
    createCount: createdCount,
    patches: [...pointPatches.values(), { id: object.id, patch }],
    deleteIds,
    poleCountBefore: oldCount,
    poleCountAfter: newCount,
    knotCountBefore: Array.isArray(object.knots) ? object.knots.length : 0,
    knotCountAfter: knots.length,
    neighborPointId: newControlPoints[newControlPoints.length - 1] ?? null,
    updatedPointIds: [...pointPatches.keys()],
    removedPointIds,
    newPoleCoordinates,
  }
}
