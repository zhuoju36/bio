/**
 * 框架端部**释放标记**的纯逻辑测试（需求 8）。
 *
 * 用户要求「框架视图增加“释放”开关，打开则在框架有释放的端部显示释放标记，
 * 可以用绿色箭头表示，不论释放什么自由度都用同一种标记」。所以这里只钉三件事：
 *
 *  1. **哪些端部**要有标记：`releases.i / j` 的数组非空即算，不区分自由度；
 *  2. **标记集合**：每根框架构件最多两个标记，坐标与朝外参考方向由构件轴线给出；
 *  3. **事件 → 状态**：`bio:struct-show-releases` 的 `detail.visible` 只认布尔，
 *     坏事件值返回 `undefined`（调用方忽略），不能被当成"关掉"。
 *
 * 三维圆锥本身在 `scene.js`（依赖 three，Node 里不 import）；这里断言的是
 * 渲染层拿到的"标记集合"，即不依赖 WebGL 也能验证的决策点。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RELEASE_VISIBILITY_EVENT,
  hasReleaseAt,
  releaseConeSpec,
  releaseMarkerRecords,
  releaseVisibilityFromEvent,
} from './releases.js'

function frameDocument() {
  return {
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [3, 0, 4] },
      { id: 4, coords: [3, 0, 0] },
    ],
    members: [
      // i / j 都释放；箭头方向：i 朝 -Z、j 朝 +Z。
      { id: 1, kind: 'frame', joints: [1, 2], releases: { i: ['ry', 'rz'], j: ['ux'] } },
      // 只 i 端释放。
      { id: 2, kind: 'frame', joints: [2, 3], releases: { i: ['ry'] } },
      // 空数组 / 缺字段 = 没有释放，不出标记。
      { id: 3, kind: 'frame', joints: [3, 4], releases: { i: [], j: [] } },
      { id: 4, kind: 'frame', joints: [4, 1] },
      // 非 frame 即使带 releases（畸形文档）也不画。
      { id: 5, kind: 'surface', joints: [1, 2, 3], releases: { i: ['ry'] } },
      // 坏坐标：读不到端点就跳过，不补 [0,0,0]。
      { id: 6, kind: 'frame', joints: [1, 99], releases: { i: ['ry'] } },
    ],
  }
}

test('事件名是逐字契约（与工作台一致）', () => {
  assert.equal(RELEASE_VISIBILITY_EVENT, 'bio:struct-show-releases')
})

test('hasReleaseAt：数组非空才算，与释放了哪些自由度无关', () => {
  assert.equal(hasReleaseAt({ i: ['ry'] }, 'i'), true)
  assert.equal(hasReleaseAt({ i: ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'] }, 'i'), true)
  assert.equal(hasReleaseAt({ i: [] }, 'i'), false)
  assert.equal(hasReleaseAt({ j: ['ry'] }, 'i'), false)
  for (const bad of [null, undefined, {}, [], 'x']) {
    assert.equal(hasReleaseAt(bad, 'i'), false)
  }
})

test('releaseMarkerRecords：每个有释放的框架端部一条，坐标与朝外方向正确', () => {
  const records = releaseMarkerRecords(frameDocument())
  assert.deepEqual(
    records.map((record) => [record.memberId, record.end, record.jointId]),
    [
      [1, 'i', 1],
      [1, 'j', 2],
      [2, 'i', 2],
    ],
  )
  // 构件 1：i 端在 [0,0,0]，箭头朝构件外（-Z）；j 端在 [0,0,4]，朝 +Z。
  const [member1I, member1J, member2I] = records
  assert.deepEqual(member1I.point, [0, 0, 0])
  assert.deepEqual(member1I.direction, [0, 0, -1])
  assert.deepEqual(member1J.point, [0, 0, 4])
  assert.deepEqual(member1J.direction, [0, 0, 1])
  // 构件 2：i 端在 [0,0,4]，朝 2→3 的反方向（-X）。
  assert.deepEqual(member2I.point, [0, 0, 4])
  assert.deepEqual(member2I.direction, [-1, 0, 0])
})

test('releaseMarkerRecords：畸形 / 空文档不抛异常，返回空集合', () => {
  for (const bad of [null, undefined, {}, { members: 'x' }, { members: [null, {}] }]) {
    assert.deepEqual(releaseMarkerRecords(bad), [])
  }
})

test('releaseConeSpec：圆锥尖端钉在框架杆端，锥体朝杆内（底在框架线内）', () => {
  const record = { memberId: 1, end: 'i', point: [1, 2, 3], direction: [0, 0, -1] }
  const cone = releaseConeSpec(record, 0.8)
  assert.ok(cone)
  assert.deepEqual(cone.tip, [1, 2, 3], '尖端与框架杆端完全重合')
  const height = Math.min(0.8 * 0.42, 0.8)
  assert.ok(Math.abs(cone.height - height) < 1e-12)
  assert.ok(
    Math.abs(cone.baseCenter[2] - (3 + height)) < 1e-12,
    '绕尖端翻转 180°，锥体朝杆内（+Z）展开',
  )
  assert.equal(cone.baseCenter[0], 1)
  assert.equal(cone.baseCenter[1], 2)
  assert.deepEqual(cone.direction, [0, 0, 1], '锥体方向指向构件内部')
  assert.ok(cone.radius > 0)
  // 畸形几何不能伪造一个尖端；零长方向也拒绝，避免圆锥“倒欠”在节点里。
  assert.equal(releaseConeSpec(null, 1), null)
  assert.equal(releaseConeSpec({ point: [0, 0], direction: [0, 0, 1] }, 1), null)
  assert.equal(releaseConeSpec({ point: [0, 0, 0], direction: [0, 0, 0] }, 1), null)
})

test('releaseVisibilityFromEvent：只认布尔 visible，坏值给 undefined（忽略事件）', () => {
  assert.equal(releaseVisibilityFromEvent({ visible: true }), true)
  assert.equal(releaseVisibilityFromEvent({ visible: false }), false)
  for (const bad of [
    null,
    undefined,
    {},
    { visible: 'true' },
    { visible: 1 },
    { visible: null },
    true,
  ]) {
    assert.equal(releaseVisibilityFromEvent(bad), undefined, JSON.stringify(bad))
  }
})
