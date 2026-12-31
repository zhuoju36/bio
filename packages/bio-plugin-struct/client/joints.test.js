/**
 * v7 节点换算与编辑请求体的单测。
 *
 * 这里钉的是**请求体形状**：P21 之后客户端不得再发 v6 的 `points` /
 * `{action:'move'}` / `{action:'remove', index}`。请求体是跨进程契约，
 * 只靠集成测试很容易在"看起来能画"的界面上漏掉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createJointRequest,
  deleteJointRequest,
  deleteJointsBatchRequest,
  isolatedJointsOf,
  jointIdAtPoint,
  jointIsReferenced,
  jointPointOf,
  linkSegmentsOf,
  memberEndPointsOf,
  memberJointIds,
  memberPointList,
  visibleIsolatedJointsOf,
} from './joints.js'

function sampleDocument() {
  return {
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 0, 3] },
      { id: 4, coords: [9, 9, 9] },
      { id: 5, coords: [Number.NaN, 0, 0] },
    ],
    members: [
      { id: 10, kind: 'frame', joints: [1, 2] },
      { id: 11, kind: 'surface', joints: [1, 2, 3] },
      { id: 12, kind: 'link', joints: [2, 3], groupIds: [7] },
    ],
  }
}

test('memberJointIds / memberPointList：按 joints 顺序取坐标，坏 id 与坏坐标跳过', () => {
  const document = sampleDocument()
  assert.deepEqual(memberJointIds({ joints: [3, 0, -1, 1.5, '2', 2] }), [3, 2])
  assert.deepEqual(memberPointList(document, { kind: 'frame', joints: [1, 2, 5] }), [
    [0, 0, 0],
    [6, 0, 0],
  ])
})

test('memberEndPointsOf：面构件的 j 端取 joints[2]（v6 锚点口径）', () => {
  const document = sampleDocument()
  assert.deepEqual(memberEndPointsOf(document, { kind: 'frame', joints: [1, 2] }), {
    i: [0, 0, 0],
    j: [6, 0, 0],
  })
  assert.deepEqual(memberEndPointsOf(document, { kind: 'surface', joints: [1, 2, 3] }), {
    i: [0, 0, 0],
    j: [6, 0, 3],
  })
  assert.equal(memberEndPointsOf(document, { kind: 'frame', joints: [1] }), undefined)
})

test('孤立节点：只收没有被任何构件（含内部连接点）引用的 joint', () => {
  const document = sampleDocument()
  document.members.push({ id: 13, kind: 'frame', joints: [1, 2], interiorJoints: [4] })
  assert.deepEqual(isolatedJointsOf(document), [])
  assert.equal(jointIsReferenced(document, 3), true)
  assert.equal(jointIsReferenced(document, 4), true)
  const withoutInterior = sampleDocument()
  assert.deepEqual(isolatedJointsOf(withoutInterior), [{ id: 4, coords: [9, 9, 9] }])
  assert.equal(jointIsReferenced(withoutInterior, 4), false)
})

test('visibleIsolatedJointsOf：点显示隐藏时整类不画；逐节点隐藏集合仍按 id 过滤', () => {
  const document = sampleDocument()
  document.joints.push({ id: 6, coords: [1, 1, 1] })
  assert.deepEqual(
    visibleIsolatedJointsOf(document).map((joint) => joint.id),
    [4, 6],
  )
  assert.deepEqual(visibleIsolatedJointsOf(document, { showNodes: false }), [])
  assert.deepEqual(
    visibleIsolatedJointsOf(document, { hiddenJointIds: new Set([4]) }).map(
      (joint) => joint.id,
    ),
    [6],
  )
  assert.deepEqual(
    visibleIsolatedJointsOf(document, { showNodes: true, hiddenJointIds: [4] }).map(
      (joint) => joint.id,
    ),
    [6],
  )
})

test('jointIdAtPoint / jointPointOf：1 µm 容差；坏坐标不猜', () => {
  const document = sampleDocument()
  assert.equal(jointIdAtPoint(document, [6.0000004, 0, 0]), 2)
  assert.equal(jointIdAtPoint(document, [6.001, 0, 0]), undefined)
  assert.deepEqual(jointPointOf(document, 3), [6, 0, 3])
  assert.equal(jointPointOf(document, 5), undefined)
  assert.equal(jointPointOf(document, 99), undefined)
})

test('linkSegmentsOf：v7 连接 = members[].kind:"link"，两端由 joint id 解析', () => {
  assert.deepEqual(linkSegmentsOf(sampleDocument()), [
    { id: 12, from: [6, 0, 0], to: [6, 0, 3], groupIds: [7] },
  ])
})

test('请求体：建点 / 按 id 删除，绝不退回 v6 的 points / action+index', () => {
  assert.deepEqual(createJointRequest([1, 2, 3]), {
    url: '/api/struct/joints',
    method: 'POST',
    body: { coords: [[1, 2, 3]] },
  })
  assert.deepEqual(deleteJointRequest(7), {
    url: '/api/struct/joints/7',
    method: 'DELETE',
    body: {},
  })
  // 非法 id / 坐标在发送前就拒绝，不生成半截请求。
  assert.throws(() => deleteJointRequest(1.5), /正整数 joint id/)
  assert.throws(() => createJointRequest([0, 0, Number.NaN]), /有限数坐标/)
})

test('批量删除节点：一个 POST body 带全部 id（去重保序），不是每根一条 DELETE', () => {
  assert.deepEqual(deleteJointsBatchRequest([4, 2, 4, 9]), {
    url: '/api/struct/joints/batch-remove',
    method: 'POST',
    body: { ids: [4, 2, 9] },
  })
  // 非法 / 空批量在发送前就拒绝，不生成半截请求。
  assert.throws(() => deleteJointsBatchRequest([1, 0]), /正整数 joint id/)
  assert.throws(() => deleteJointsBatchRequest(['1']), /正整数 joint id/)
  assert.throws(() => deleteJointsBatchRequest([]), /至少需要一个 joint id/)
  assert.throws(() => deleteJointsBatchRequest(null), /joint id 数组/)
})
