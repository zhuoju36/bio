/**
 * 轴线叠加层纯逻辑的单元测试（无 three / 无 DOM）。
 *
 * 钉住四件事：
 *  - **三层显隐取与**：文档逐轴 visible / 全局 showAxes / 视图隐藏集合；
 *  - **几何口径**：开放曲线 n-1 段、闭合补最后一段，选中色只在选中轴线上；
 *  - **拾取规则**：最近者胜、同距时构件优先；框选构件优先；
 *  - **诊断字段**：全局关闭时 `count` / `sampleCount` 不变，只有 `drawn` 变。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AXIS_BASE_COLOR,
  AXIS_SELECTED_COLOR,
  AXIS_TIE_EPSILON,
  buildAxesGeometry,
  buildAxisPickSegments,
  buildAxisScreenSegments,
  chooseAxisOrMember,
  chooseBoxSelection,
  isAxisVisible,
  sampleCountOf,
  summarizeAxesGeometry,
  visibleAxes,
} from './axes-overlay.js'

const LINE = {
  id: 1,
  visible: true,
  closed: false,
  points: [
    [0, 0, 0],
    [6, 0, 0],
  ],
}

const POLYLINE = {
  id: 2,
  visible: true,
  closed: false,
  points: [
    [0, 0, 0],
    [3, 0, 0],
    [3, 3, 0],
  ],
}

const CLOSED = {
  id: 3,
  visible: true,
  closed: true,
  points: [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ],
}

const GEOMETRY = [LINE, POLYLINE, CLOSED]

test('isAxisVisible：文档逐轴 / 全局开关 / 视图隐藏三层取与', () => {
  assert.equal(isAxisVisible(LINE), true)
  assert.equal(isAxisVisible({ ...LINE, visible: false }), false, '逐轴 visible=false')
  assert.equal(isAxisVisible(LINE, { showAxes: false }), false, '全局关闭')
  assert.equal(isAxisVisible(LINE, { hiddenAxisIds: new Set([1]) }), false, '视图隐藏')
  assert.equal(isAxisVisible(LINE, { hiddenAxisIds: [2, 3] }), true, '别的轴线隐藏不影响')
  assert.equal(isAxisVisible({ id: 0, points: LINE.points }), false, '坏 id')
  assert.equal(isAxisVisible(null), false)
})

test('visibleAxes：过滤不可见与坏点，保留 closed 标记', () => {
  const axes = visibleAxes(
    [...GEOMETRY, { id: 9, points: [[0, 0, 0], [Number.NaN, 0, 0]] }],
    {},
  )
  assert.deepEqual(
    axes.map((axis) => axis.id),
    [1, 2, 3],
  )
  assert.equal(axes[2].closed, true)
})

test('buildAxesGeometry：线段数 / 顶点色 / 选中高亮 / 闭合补段', () => {
  const built = buildAxesGeometry(GEOMETRY, { selectedAxisIds: [2] })
  // 1 段 + 2 段 + 闭合 4 段 = 7 段。
  assert.equal(built.segmentCount, 7)
  assert.equal(built.positions.length, 7 * 6)
  assert.equal(built.colors.length, 7 * 6)
  assert.deepEqual(built.drawnIds, [1, 2, 3])
  assert.equal(built.sampleCount, 2 + 3 + 4)

  // 顶点色是 Float32Array：按 1e-6 容差比较（README 口径同款）。
  const closeColor = (actual, expected) =>
    actual.every((value, index) => Math.abs(value - expected[index]) <= 1e-6)
  // 第一个顶点的颜色：轴线 1 未选中 → 基础色。
  assert.equal(closeColor([...built.colors.slice(0, 3)], AXIS_BASE_COLOR), true)
  // 轴线 2 的 1 段从第 1 段之后开始（第 2 段 = offset 6）。
  assert.equal(closeColor([...built.colors.slice(6, 9)], AXIS_SELECTED_COLOR), true)
  // 闭合轴线的最后一段 = 末点 → 首点（第 7 段，offset 36）。
  assert.deepEqual([...built.positions.slice(36, 42)], [0, 4, 0, 0, 0, 0])
})

test('buildAxesGeometry：三层显隐都不进批次，但 sampleCount 不因全局关闭而变', () => {
  const hiddenOne = buildAxesGeometry(GEOMETRY, { hiddenAxisIds: [1] })
  assert.deepEqual(hiddenOne.drawnIds, [2, 3])
  assert.equal(hiddenOne.segmentCount, 6)

  const globalOff = buildAxesGeometry(GEOMETRY, { showAxes: false })
  assert.equal(globalOff.segmentCount, 0)
  assert.deepEqual(globalOff.drawnIds, [])
  assert.equal(sampleCountOf(GEOMETRY), 9, '全局关闭不改采样总数')

  const docHidden = buildAxesGeometry(
    GEOMETRY.map((axis) => (axis.id === 1 ? { ...axis, visible: false } : axis)),
  )
  assert.deepEqual(docHidden.drawnIds, [2, 3])
})

test('buildAxisPickSegments：只含可见轴线的实际线段', () => {
  const all = buildAxisPickSegments(GEOMETRY)
  assert.equal(all.length, 7)
  assert.deepEqual(
    all.filter((segment) => segment.id === 3).length,
    4,
    '闭合轴线 4 点 → 4 段',
  )
  const hidden = buildAxisPickSegments(GEOMETRY, { hiddenAxisIds: [3] })
  assert.equal(hidden.some((segment) => segment.id === 3), false)
})

test('buildAxisScreenSegments：逐段投影，坏点只跳过该段', () => {
  const project = (point) => {
    if (point[0] === 3 && point[1] === 3) return null
    return [point[0] * 10, point[1] * 10]
  }
  const segments = buildAxisScreenSegments([POLYLINE], {}, project)
  assert.equal(segments.length, 1, '第二段终点不可投影 → 只剩第一段')
  assert.deepEqual(segments[0].a, [0, 0])
  assert.deepEqual(segments[0].b, [30, 0])
})

test('chooseAxisOrMember：最近者胜，同距构件优先，容差内也算同距', () => {
  assert.equal(chooseAxisOrMember(null, null), null)
  assert.deepEqual(chooseAxisOrMember({ id: 2, distance: 5 }, null), { kind: 'axis', id: 2 })
  assert.deepEqual(chooseAxisOrMember(null, { id: 7, distance: 5 }), { kind: 'member', id: 7 })

  // 构件更近。
  assert.deepEqual(
    chooseAxisOrMember({ id: 2, distance: 8 }, { id: 7, distance: 3 }),
    { kind: 'member', id: 7 },
  )
  // 轴线严格更近。
  assert.deepEqual(
    chooseAxisOrMember({ id: 2, distance: 3 }, { id: 7, distance: 8 }),
    { kind: 'axis', id: 2 },
  )
  // 同距 → 构件。
  assert.deepEqual(
    chooseAxisOrMember({ id: 2, distance: 5 }, { id: 7, distance: 5 }),
    { kind: 'member', id: 7 },
  )
  // 容差内（浮点噪声）→ 构件。
  assert.deepEqual(
    chooseAxisOrMember(
      { id: 2, distance: 5 },
      { id: 7, distance: 5 + AXIS_TIE_EPSILON / 2 },
    ),
    { kind: 'member', id: 7 },
  )
  // 坏 hit 被忽略。
  assert.deepEqual(chooseAxisOrMember({ id: 0, distance: 1 }, null), null)
  assert.deepEqual(chooseAxisOrMember({ id: 2, distance: Number.NaN }, null), null)
})

test('chooseBoxSelection：构件优先，其次轴线，都没有则空', () => {
  assert.deepEqual(chooseBoxSelection({ memberIds: [3, 4], axisIds: [1, 2] }), {
    kind: 'member',
    ids: [3, 4],
  })
  assert.deepEqual(chooseBoxSelection({ memberIds: [], axisIds: [1, 2] }), {
    kind: 'axis',
    ids: [1, 2],
  })
  assert.deepEqual(chooseBoxSelection({}), { kind: 'none', ids: [] })
})

test('summarizeAxesGeometry：全局关闭 count 仍 3、visible=false、drawn=false', () => {
  const on = summarizeAxesGeometry(GEOMETRY, { selectedAxisIds: [2] })
  assert.equal(on.count, 3)
  assert.deepEqual(on.ids, [1, 2, 3])
  assert.deepEqual(on.selected, [2])
  assert.equal(on.visible, true)
  assert.equal(on.sampleCount, 9)
  assert.equal(on.drawn, true)
  assert.equal(on.segmentCount, 7)

  const off = summarizeAxesGeometry(GEOMETRY, { showAxes: false })
  assert.equal(off.count, 3, '关闭全局开关不改变轴线条数')
  assert.equal(off.visible, false)
  assert.equal(off.sampleCount, 9, '采样数据仍在，只是不画')
  assert.equal(off.drawn, false)
  assert.deepEqual(off.drawnIds, [])

  const viewHidden = summarizeAxesGeometry(GEOMETRY, { hiddenAxisIds: [1, 2] })
  assert.deepEqual(viewHidden.drawnIds, [3])
  assert.deepEqual(viewHidden.hiddenIds, [1, 2])
})
