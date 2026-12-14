/**
 * 网格子对象删除（P255 C3）：把“选中的顶点 / 边 / 三角面”换算成一次网格更新补丁。
 *
 * 为什么在客户端算：这是**拓扑选择 → 数据删减**，不涉及 B-Rep 或内核算法——
 *  - 顶点：删掉所有引用该顶点的三角形，再丢弃孤立顶点并重排索引；
 *  - 边：删掉所有共享该边的三角形（与“删边 = 删相邻面”的 CAD 惯例一致）；
 *  - 面：删掉该三角形。
 *
 * 结果仍走 `geoSession.updateBatch` 落文档（服务端校验 + 一条 undo），本文件只
 * 负责纯函数计划，不请求、不写文档、不 import three；坏输入返回带原因的对象，
 * 由命令层原样播报。
 */

import {
  decodeMeshGeometry,
  encodeMeshGeometry,
  findObject,
  isArchDocument,
} from './geo-model.js'
import { buildMeshTopology } from './geo-mesh-topology.js'
import { polyMeshDeletePatch } from './geo-mesh-poly-edit.js'
import {
  MESH_EDGE_SUB_SELECTION,
  MESH_FACE_SUB_SELECTION,
  MESH_VERTEX_SUB_SELECTION,
  normalizeSubSelection,
  normalizeSubSelectionList,
} from './geo-subobject.js'

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0
}

function fail(message) {
  return { ok: false, message }
}

function triangleVertices(indices, triangleIndex) {
  return [
    indices[triangleIndex * 3],
    indices[triangleIndex * 3 + 1],
    indices[triangleIndex * 3 + 2],
  ]
}

function triangleUsesVertex(indices, triangleIndex, vertexIndex) {
  return (
    indices[triangleIndex * 3] === vertexIndex ||
    indices[triangleIndex * 3 + 1] === vertexIndex ||
    indices[triangleIndex * 3 + 2] === vertexIndex
  )
}

function triangleUsesEdge(indices, triangleIndex, vertexA, vertexB) {
  const triangle = triangleVertices(indices, triangleIndex)
  return triangle.includes(vertexA) && triangle.includes(vertexB)
}

/**
 * 计算一个网格对象的删除补丁。
 *
 * @param {object} object 网格文档对象
 * @param {object[]} selections 规范化前的子选择（同一对象）
 * @returns {{ok:true, patch:object, removedTriangles:number, removedVertices:number,
 *   beforeTriangleCount:number, beforeVertexCount:number, afterTriangleCount:number,
 *   afterVertexCount:number} | {ok:false, message:string}}
 */
export function meshDeletionPatchForObject(object, selections) {
  if (object === null || typeof object !== 'object' || object.kind !== 'mesh') {
    return fail('子对象删除只支持网格对象。')
  }
  // ADR-0069 M2：含 poly/quad 面表的网格按整张多边形面删除并重建 poly + triCacheHash。
  if (object.poly !== undefined || object.quad !== undefined) {
    return polyMeshDeletePatch(object, selections)
  }
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) {
    return fail(`网格 ${String(object.id)} 的几何数据无法解码。`)
  }
  const { positions, indices } = geometry
  const vertexCount = Math.floor(positions.length / 3)
  const triangleCount = Math.floor(indices.length / 3)
  if (triangleCount === 0) return fail(`网格 ${String(object.id)} 没有三角面可删除。`)
  const list = normalizeSubSelectionList(selections).filter(
    (selection) => selection.objectId === object.id,
  )
  if (list.length === 0) return fail(`没有属于网格 ${String(object.id)} 的子对象。`)

  const remove = new Set()
  for (const selection of list) {
    if (selection.kind === MESH_VERTEX_SUB_SELECTION) {
      if (selection.vertexIndex >= vertexCount) {
        return fail(`顶点 ${selection.vertexIndex} 超出网格 ${object.id} 的顶点范围。`)
      }
      for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
        if (triangleUsesVertex(indices, triangleIndex, selection.vertexIndex)) {
          remove.add(triangleIndex)
        }
      }
      continue
    }
    if (selection.kind === MESH_EDGE_SUB_SELECTION) {
      let vertexA = selection.vertexA
      let vertexB = selection.vertexB
      if ((!isNonNegativeInteger(vertexA) || !isNonNegativeInteger(vertexB)) &&
          isNonNegativeInteger(selection.edgeIndex)) {
        // 只有 edgeIndex 时按当前几何重算端点；几何已变则该索引不能再用。
        const topology = buildMeshTopology(positions, indices)
        const edge = topology?.edges?.[selection.edgeIndex]
        if (edge === undefined) {
          return fail(`边 ${selection.edgeIndex} 超出网格 ${object.id} 的边范围。`)
        }
        vertexA = edge.a
        vertexB = edge.b
      }
      if (!isNonNegativeInteger(vertexA) || !isNonNegativeInteger(vertexB)) {
        return fail('边子对象缺少端点，无法删除。')
      }
      if (vertexA >= vertexCount || vertexB >= vertexCount) {
        return fail(`边 ${vertexA}-${vertexB} 超出网格 ${object.id} 的顶点范围。`)
      }
      for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
        if (triangleUsesEdge(indices, triangleIndex, vertexA, vertexB)) {
          remove.add(triangleIndex)
        }
      }
      continue
    }
    if (selection.kind === MESH_FACE_SUB_SELECTION) {
      if (selection.triangleIndex >= triangleCount) {
        return fail(`三角面 ${selection.triangleIndex} 超出网格 ${object.id} 的三角范围。`)
      }
      remove.add(selection.triangleIndex)
    }
  }

  if (remove.size === 0) {
    return fail(`选中的子对象在网格 ${object.id} 上没有可删除的三角面。`)
  }
  if (remove.size >= triangleCount) {
    return fail(
      `这会删除网格 ${object.id} 的全部 ${triangleCount} 个三角面；请保留至少一个面。`,
    )
  }

  const nextIndices = []
  const used = new Set()
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
    if (remove.has(triangleIndex)) continue
    const [a, b, c] = triangleVertices(indices, triangleIndex)
    nextIndices.push(a, b, c)
    used.add(a)
    used.add(b)
    used.add(c)
  }
  const remap = new Map()
  const keptVertices = [...used].sort((left, right) => left - right)
  for (let index = 0; index < keptVertices.length; index += 1) {
    remap.set(keptVertices[index], index)
  }
  const nextPositions = new Float32Array(keptVertices.length * 3)
  for (let index = 0; index < keptVertices.length; index += 1) {
    const source = keptVertices[index] * 3
    nextPositions[index * 3] = positions[source]
    nextPositions[index * 3 + 1] = positions[source + 1]
    nextPositions[index * 3 + 2] = positions[source + 2]
  }
  const nextIndexArray = new Uint32Array(nextIndices.length)
  for (let index = 0; index < nextIndices.length; index += 1) {
    nextIndexArray[index] = remap.get(nextIndices[index])
  }

  let nextNormals
  if (typeof object.normalsBase64 === 'string') {
    if (geometry.normals === undefined || geometry.normals.length !== positions.length) {
      return fail(`网格 ${object.id} 的法向数据无效，不能用删除子对象改写几何。`)
    }
    nextNormals = new Float32Array(keptVertices.length * 3)
    for (let index = 0; index < keptVertices.length; index += 1) {
      const source = keptVertices[index] * 3
      nextNormals[index * 3] = geometry.normals[source]
      nextNormals[index * 3 + 1] = geometry.normals[source + 1]
      nextNormals[index * 3 + 2] = geometry.normals[source + 2]
    }
  }

  const encoded = encodeMeshGeometry(nextPositions, nextIndexArray, nextNormals)
  if (encoded === null) {
    return fail(`网格 ${object.id} 的删除结果无法编码。`)
  }
  // 服务端 patch 白名单不接受 vertexCount/triangleCount（从 base64 重算），
  // 因此只提交两份几何字段；计数由服务端写回后的快照给出。
  const patch = {
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
  }
  if (encoded.normalsBase64 !== undefined) patch.normalsBase64 = encoded.normalsBase64
  return {
    ok: true,
    patch,
    removedTriangles: remove.size,
    removedVertices: vertexCount - keptVertices.length,
    beforeTriangleCount: triangleCount,
    beforeVertexCount: vertexCount,
    afterTriangleCount: nextIndexArray.length / 3,
    afterVertexCount: nextPositions.length / 3,
  }
}

/**
 * 整份文档的子对象删除计划：按对象分组做校验/算补丁，任一对象失败则整体不写。
 *
 * @param {object} document
 * @param {object[]} selections
 * @returns {{ok:true, patches:Array<{id:string, patch:object}>, objectIds:string[],
 *   removedTriangles:number, removedVertices:number, details:object[]} | {ok:false, message:string}}
 */
export function meshSubObjectDeletionPlan(document, selections) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  const list = normalizeSubSelectionList(selections)
  if (list.length === 0) return fail('没有选中网格子对象。')
  const byObject = new Map()
  for (const selection of list) {
    const rows = byObject.get(selection.objectId) ?? []
    rows.push(selection)
    byObject.set(selection.objectId, rows)
  }
  const patches = []
  const details = []
  let removedTriangles = 0
  let removedVertices = 0
  for (const [objectId, rows] of byObject) {
    const object = findObject(document, objectId)
    if (object === undefined) return fail(`网格 ${objectId} 已不存在。`)
    const plan = meshDeletionPatchForObject(object, rows)
    if (plan.ok !== true) return plan
    patches.push({ id: objectId, patch: plan.patch })
    details.push({
      objectId,
      selected: rows.length,
      removedTriangles: plan.removedTriangles,
      removedVertices: plan.removedVertices,
      beforeTriangleCount: plan.beforeTriangleCount,
      afterTriangleCount: plan.afterTriangleCount,
    })
    removedTriangles += plan.removedTriangles
    removedVertices += plan.removedVertices
  }
  return {
    ok: true,
    patches,
    objectIds: patches.map((entry) => entry.id),
    removedTriangles,
    removedVertices,
    details,
  }
}

/** 删除后仍指向旧三角序号的子选择一律失效：返回空列表（调用方据此清空）。 */
export function subSelectionsAfterMeshEdit() {
  return []
}

/** 单个子选择的 kind 是否可用于“删除子对象”命令（三档都支持）。 */
export function isDeletableSubSelection(selection) {
  const normalized = normalizeSubSelection(selection)
  if (normalized === null) return false
  return (
    normalized.kind === MESH_VERTEX_SUB_SELECTION ||
    normalized.kind === MESH_EDGE_SUB_SELECTION ||
    normalized.kind === MESH_FACE_SUB_SELECTION
  )
}
