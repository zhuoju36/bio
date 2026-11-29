/**
 * P255 C3 网格子对象删除计划单元测试（Node，不加载 DOM / three）。
 *
 * 钉住：
 *  - 面 / 边 / 顶点三档删除各自删掉哪些三角；
 *  - 删完后的顶点压缩/重排与计数；
 *  - 全部删光 / 越界 / 非法对象给出可操作原因（命令层零写入）；
 *  - 多对象计划按对象分组，任一失败整体不写。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  meshDeletionPatchForObject,
  meshSubObjectDeletionPlan,
} from '../geo-mesh-subobject-edit.js'
import { decodeMeshGeometry, encodeMeshGeometry } from '../geo-model.js'

const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function meshObject(id = 'ms-1', positions = CUBE_POSITIONS, indices = CUBE_INDICES, extra = {}) {
  return {
    kind: 'mesh',
    id,
    layerId: 'ly-1',
    ...encodeMeshGeometry(new Float32Array(positions), new Uint32Array(indices)),
    ...extra,
  }
}

function documentWith(objects) {
  return {
    format: 'bio-arch',
    units: 'm',
    version: 4,
    layers: [
      { id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 },
    ],
    currentLayerId: 'ly-1',
    objects,
  }
}

test('删除计划：删一个面只少一个三角，顶点仍被使用时不压缩', () => {
  const object = meshObject()
  const plan = meshDeletionPatchForObject(object, [
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
  ])
  assert.equal(plan.ok, true)
  assert.equal(plan.removedTriangles, 1)
  assert.equal(plan.removedVertices, 0)
  assert.equal(plan.afterTriangleCount, 11)
  assert.equal(plan.afterVertexCount, 8)
  const geometry = decodeMeshGeometry({ ...object, ...plan.patch })
  assert.equal(geometry.indices.length, 33)
  assert.equal(geometry.positions.length, 24)
})

test('删除计划：删边删除共享该边的三角；删顶点删除所有引用它的三角并压缩孤立顶点', () => {
  const object = meshObject()
  // 立方体边 0-1 出现在三角 (0,2,1) 与 (0,1,5)，共 2 个。
  const edgePlan = meshDeletionPatchForObject(object, [
    { objectId: 'ms-1', kind: 'mesh-edge', edgeIndex: 0, vertexA: 0, vertexB: 1 },
  ])
  assert.equal(edgePlan.ok, true)
  assert.equal(edgePlan.removedTriangles, 2)
  assert.equal(edgePlan.afterTriangleCount, 10)

  // 只用一个四顶点/两三角的四边形验证“删除顶点 → 压缩顶点表”。
  const quad = meshObject(
    'ms-quad',
    [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    [0, 1, 2, 0, 2, 3],
  )
  // 顶点 0 被两个三角引用：删光，拒绝。
  const allPlan = meshDeletionPatchForObject(quad, [
    { objectId: 'ms-quad', kind: 'mesh-vertex', vertexIndex: 0 },
  ])
  assert.equal(allPlan.ok, false)
  assert.match(allPlan.message, /全部/)
  // 顶点 1 只被三角 0 引用：删 1 个三角，顶点 0/2/3 仍在用，顶点 1 被丢弃。
  const vertexPlan = meshDeletionPatchForObject(quad, [
    { objectId: 'ms-quad', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(vertexPlan.ok, true)
  assert.equal(vertexPlan.removedTriangles, 1)
  assert.equal(vertexPlan.removedVertices, 1)
  assert.equal(vertexPlan.afterVertexCount, 3)
  assert.equal(vertexPlan.afterTriangleCount, 1)
  const geometry = decodeMeshGeometry({ ...quad, ...vertexPlan.patch })
  assert.deepEqual([...geometry.indices], [0, 1, 2])
  assert.deepEqual([...geometry.positions], [0, 0, 0, 1, 1, 0, 0, 1, 0])
})

test('删除计划：越界 / 非网格 / 空选择 / 全部删光都返回原因而不抛异常', () => {
  const object = meshObject()
  assert.match(
    meshDeletionPatchForObject(object, [{ objectId: 'ms-1', kind: 'mesh-face', faceIndex: 99, triangleIndex: 99 }]).message,
    /超出/,
  )
  assert.match(
    meshDeletionPatchForObject({ ...object, kind: 'point' }, []).message,
    /只支持网格/,
  )
  assert.match(meshDeletionPatchForObject(object, []).message, /没有属于/)
  assert.match(
    meshDeletionPatchForObject(object, [
      { objectId: 'other', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
    ]).message,
    /没有属于/,
  )
})

test('多对象删除计划：按对象分组、共享一个 patch 列表；不存在对象整体失败', () => {
  const second = meshObject('ms-2')
  const document = documentWith([meshObject(), second])
  const plan = meshSubObjectDeletionPlan(document, [
    { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
    { objectId: 'ms-2', kind: 'mesh-face', faceIndex: 1, triangleIndex: 1 },
  ])
  assert.equal(plan.ok, true)
  assert.equal(plan.patches.length, 2)
  assert.deepEqual(plan.objectIds, ['ms-1', 'ms-2'])
  assert.equal(plan.removedTriangles, 2)
  assert.equal(plan.details.length, 2)

  const missing = meshSubObjectDeletionPlan(document, [
    { objectId: 'ms-x', kind: 'mesh-face', faceIndex: 0, triangleIndex: 0 },
  ])
  assert.equal(missing.ok, false)
  assert.match(missing.message, /已不存在/)
})

test('删除计划：有法向时同步压缩法向，非法法向拒绝改写', () => {
  const normals = new Float32Array(CUBE_POSITIONS.length).fill(0)
  for (let index = 0; index < normals.length; index += 3) normals[index + 2] = 1
  const object = meshObject('ms-n', CUBE_POSITIONS, CUBE_INDICES, {
    normalsBase64: encodeMeshGeometry(
      new Float32Array(CUBE_POSITIONS),
      new Uint32Array(CUBE_INDICES),
      normals,
    ).normalsBase64,
  })
  const plan = meshDeletionPatchForObject(object, [
    { objectId: 'ms-n', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(plan.ok, true)
  const decoded = decodeMeshGeometry({ ...object, ...plan.patch })
  assert.equal(decoded.normals.length, plan.afterVertexCount * 3)

  // 没有 normalsBase64 时按“无法向”处理，不因旧法向残留而失败。
  const { normalsBase64, ...withoutNormals } = object
  const plain = meshDeletionPatchForObject(withoutNormals, [
    { objectId: 'ms-n', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(plain.ok, true)
  assert.equal(plain.patch.normalsBase64, undefined)

  // 声称有法向但数据坏：拒绝改写，避免把旧法向留给新顶点表。
  const broken = { ...withoutNormals, normalsBase64: 'AAAA' }
  const bad = meshDeletionPatchForObject(broken, [
    { objectId: 'ms-n', kind: 'mesh-vertex', vertexIndex: 1 },
  ])
  assert.equal(bad.ok, false)
})
