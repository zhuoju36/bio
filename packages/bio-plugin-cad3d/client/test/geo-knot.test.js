/**
 * NURBS 节点编辑的**文档同步规划**测试（P221，Node，不加载 DOM/three）。
 *
 * 钉住决策点，而不是行覆盖率：
 *  - 插入：前 N 个极点复用 id 并改坐标，新增极点用计数器预测 id，曲线补丁带
 *    新 knots/mults；
 *  - 删除：尾部多余极点从文档删除，但被其它对象共享时只解除本曲线引用；
 *  - 周期/次数变化、坏控制点、旧极点缺失都必须**拒绝整条事务**；
 *  - 定义签名含极点坐标（拖点后必须能发现文档已变）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nurbsKnotCounts, nurbsKnotSignature, planNurbsKnotEdit } from '../geo-knot.js'

function makeDocument({ weights } = {}) {
  return {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    counters: { point: 3, curve: 1, surface: 0 },
    objects: [
      { kind: 'point', id: 'pt-1', point: [0, 0, 0] },
      { kind: 'point', id: 'pt-2', point: [2, 2, 0] },
      { kind: 'point', id: 'pt-3', point: [4, 0, 0] },
      {
        kind: 'nurbs-curve',
        id: 'cv-1',
        degree: 2,
        controlPoints: ['pt-1', 'pt-2', 'pt-3'],
        ...(weights === undefined ? {} : { weights }),
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
    ],
  }
}

/** 3 极点二次曲线插入 u=0.5 后的内核结果（4 极点、knots [0,0.5,1]）。 */
function insertedResult(overrides = {}) {
  return {
    curveId: 'curve-1',
    controlPoints: {
      degree: 2,
      rational: false,
      periodic: false,
      poles: [
        [0, 0, 0],
        [1, 1, 0],
        [2, 1, 0],
        [4, 0, 0],
      ],
      weights: null,
      knots: [0, 0.5, 1],
      multiplicities: [3, 1, 3],
      ...overrides,
    },
    info: {
      length: 12.5,
      bounds: { min: [0, 0, 0], max: [4, 2, 0] },
    },
  }
}

function makeInsertedDocument({ weights } = {}) {
  const document = makeDocument({ weights })
  document.counters.point = 4
  document.objects.push({ kind: 'point', id: 'pt-4', point: [2, 1, 0] })
  const curve = document.objects[3]
  curve.controlPoints = ['pt-1', 'pt-2', 'pt-3', 'pt-4']
  curve.knots = [0, 0.5, 1]
  curve.multiplicities = [3, 1, 3]
  return document
}

test('规划插入：复用前 N 个极点 id 并改坐标，新增极点按计数器预测 id', () => {
  const document = makeDocument()
  const plan = planNurbsKnotEdit(document, 'cv-1', insertedResult())
  assert.equal(plan.ok, true)
  assert.equal(plan.poleCountBefore, 3)
  assert.equal(plan.poleCountAfter, 4)
  assert.equal(plan.knotCountBefore, 2)
  assert.equal(plan.knotCountAfter, 3)
  assert.deepEqual(plan.expectedPointIds, ['pt-4'])
  assert.deepEqual(plan.createPoints, [{ kind: 'point', point: [4, 0, 0] }])
  assert.deepEqual(plan.deleteIds, [])

  // 点补丁在前（每条极点一次），曲线补丁在最后。
  assert.equal(plan.patches.length, 4)
  const pointPatches = plan.patches.slice(0, -1)
  assert.deepEqual(
    pointPatches.map((entry) => entry.id),
    ['pt-1', 'pt-2', 'pt-3'],
  )
  assert.deepEqual(pointPatches[1].patch, { point: [1, 1, 0] })
  assert.deepEqual(pointPatches[2].patch, { point: [2, 1, 0] })
  const curvePatch = plan.patches[plan.patches.length - 1]
  assert.equal(curvePatch.id, 'cv-1')
  assert.deepEqual(curvePatch.patch.controlPoints, ['pt-1', 'pt-2', 'pt-3', 'pt-4'])
  assert.deepEqual(curvePatch.patch.knots, [0, 0.5, 1])
  assert.deepEqual(curvePatch.patch.multiplicities, [3, 1, 3])
  assert.equal('weights' in curvePatch.patch, false, '非有理曲线不带 weights')
})

test('规划删除：尾部多余极点从文档删除；仍被其它对象引用时只解除引用', () => {
  const document = makeInsertedDocument()
  const result = {
    curveId: 'curve-1',
    controlPoints: {
      degree: 2,
      rational: false,
      periodic: false,
      poles: [
        [0, 0, 0],
        [2, 2, 0],
        [4, 0, 0],
      ],
      weights: null,
      knots: [0, 1],
      multiplicities: [3, 3],
    },
    info: { length: 12.5, bounds: { min: [0, 0, 0], max: [4, 2, 0] } },
  }
  const plan = planNurbsKnotEdit(document, 'cv-1', result)
  assert.equal(plan.ok, true)
  assert.equal(plan.poleCountAfter, 3)
  assert.equal(plan.knotCountAfter, 2)
  assert.deepEqual(plan.deleteIds, ['pt-4'])
  assert.deepEqual(plan.removedPointIds, ['pt-4'])
  assert.equal(plan.neighborPointId, 'pt-3')
  assert.deepEqual(plan.patches[plan.patches.length - 1].patch.controlPoints, [
    'pt-1',
    'pt-2',
    'pt-3',
  ])

  // 同一个极点被一条线共享：不能删点对象（否则线的端点凭空消失）。
  const shared = makeInsertedDocument()
  shared.objects.push({ kind: 'line', id: 'cv-2', start: 'pt-4', end: 'pt-1' })
  const sharedPlan = planNurbsKnotEdit(shared, 'cv-1', result)
  assert.equal(sharedPlan.ok, true)
  assert.deepEqual(sharedPlan.deleteIds, [])
  assert.deepEqual(sharedPlan.removedPointIds, ['pt-4'])
})

test('规划：文档带权重但内核判非有理时补全等权，保持文档合法', () => {
  const document = makeDocument({ weights: [1, 1, 1] })
  const plan = planNurbsKnotEdit(document, 'cv-1', insertedResult())
  assert.equal(plan.ok, true)
  const patch = plan.patches[plan.patches.length - 1].patch
  assert.deepEqual(patch.weights, [1, 1, 1, 1])
})

test('规划：次数/周期变化、坏极点、缺旧极点都拒绝整条事务', () => {
  const document = makeDocument()
  const degreeChanged = planNurbsKnotEdit(document, 'cv-1', insertedResult({ degree: 3 }))
  assert.equal(degreeChanged.ok, false)
  assert.match(degreeChanged.reason, /次数/)

  const periodicChanged = planNurbsKnotEdit(document, 'cv-1', insertedResult({ periodic: true }))
  assert.equal(periodicChanged.ok, false)
  assert.match(periodicChanged.reason, /周期/)

  const badPoles = planNurbsKnotEdit(
    document,
    'cv-1',
    insertedResult({ poles: [[0, 0, 0], [1, 1, 0], [Number.NaN, 1, 0], [4, 0, 0]] }),
  )
  assert.equal(badPoles.ok, false)
  assert.match(badPoles.reason, /极点数组不合法/)

  const missingPoint = makeDocument()
  missingPoint.objects = missingPoint.objects.filter((object) => object.id !== 'pt-2')
  const missing = planNurbsKnotEdit(missingPoint, 'cv-1', insertedResult())
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /pt-2/)

  const notNurbs = planNurbsKnotEdit(
    { ...document, objects: [{ kind: 'line', id: 'cv-9', start: 'pt-1', end: 'pt-2' }] },
    'cv-9',
    insertedResult(),
  )
  assert.equal(notNurbs.ok, false)
  assert.match(notNurbs.reason, /不是 NURBS/)
})

test('计数与签名：签名包含极点坐标，拖动极点后必须发现文档已变', () => {
  const document = makeDocument()
  const curve = document.objects[3]
  assert.deepEqual(nurbsKnotCounts(curve), {
    poles: 3,
    knots: 2,
    internalKnots: 0,
    degree: 2,
  })
  const before = nurbsKnotSignature(document, curve)
  assert.equal(typeof before, 'string')
  document.objects[1].point = [2, 5, 0]
  const after = nurbsKnotSignature(document, curve)
  assert.notEqual(after, before, '极点坐标变化必须改变签名')
  curve.knots = [0, 0.5, 1]
  assert.notEqual(nurbsKnotSignature(document, curve), after, '节点变化必须改变签名')
  assert.equal(nurbsKnotSignature(document, { kind: 'spline', id: 'cv-2' }), null)
})
