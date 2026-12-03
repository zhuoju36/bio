/**
 * 局部坐标轴显示（P361）的纯函数测试。
 *
 * 钉住四件事：
 *  1. u/v/w 与数据层 x/y/z / 顶点顺序的对应（方向不能画反）；
 *  2. 每条记录 6 个顶点、一个类别一个批次（1000 个对象仍是一个数组）；
 *  3. 屏幕长度换算：透视下世界长度与相机距离成正比、投影像素恒定；
 *  4. 坏输入只跳过自己，不让整批轴消失。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GLOBAL_LOCAL_AXIS_BASIS,
  LOCAL_AXIS_CATEGORIES,
  LOCAL_AXIS_COLORS,
  LOCAL_AXIS_PIXEL_LENGTH,
  createLocalAxisBatch,
  fillLocalAxisPositions,
  isLocalAxisBasis,
  isLocalAxisCategory,
  localAxisSegment,
  orthographicAxisLength,
  perspectiveAxisLength,
  solidVertexBasis,
} from './local-axes.js'

const close = (actual, expected, tolerance = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`)

test('局部轴：类别白名单与 u/v/w 颜色（红 / 绿 / 蓝）', () => {
  assert.deepEqual([...LOCAL_AXIS_CATEGORIES], ['node', 'frame', 'surface', 'solid'])
  assert.equal(isLocalAxisCategory('node'), true)
  assert.equal(isLocalAxisCategory('frame'), true)
  assert.equal(isLocalAxisCategory('nope'), false)
  assert.equal(isLocalAxisCategory(null), false)
  assert.deepEqual(LOCAL_AXIS_COLORS, { u: 0xff5a5a, v: 0x4dd25a, w: 0x5a9bff })
  assert.equal(LOCAL_AXIS_PIXEL_LENGTH, 18)
})

test('局部轴：全局缺省基是 u=X / v=Y / w=Z（右手）', () => {
  assert.equal(isLocalAxisBasis(GLOBAL_LOCAL_AXIS_BASIS), true)
  assert.deepEqual(GLOBAL_LOCAL_AXIS_BASIS.u, [1, 0, 0])
  assert.deepEqual(GLOBAL_LOCAL_AXIS_BASIS.v, [0, 1, 0])
  assert.deepEqual(GLOBAL_LOCAL_AXIS_BASIS.w, [0, 0, 1])
  // 左手基 / 非单位 / 非正交都不认。
  assert.equal(
    isLocalAxisBasis({ u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, -1] }),
    false,
  )
  assert.equal(isLocalAxisBasis({ u: [2, 0, 0], v: [0, 1, 0], w: [0, 0, 1] }), false)
  assert.equal(isLocalAxisBasis({ u: [1, 0, 0], v: [1, 1, 0], w: [0, 0, 1] }), false)
})

test('局部轴：支撑轴（任意斜向）保持数据层三行，不重新构造', () => {
  const s = Math.SQRT1_2
  const basis = { u: [s, s, 0], v: [-s, s, 0], w: [0, 0, 1] }
  assert.equal(isLocalAxisBasis(basis), true)
})

test('局部轴：体块顶点 → u 沿 1→2，v 底面内，w=u×v', () => {
  const vertices = [
    [20, 0, 0],
    [21, 0, 0],
    [21, 1, 0],
    [20, 1, 0],
    [20, 0, 1],
    [21, 0, 1],
    [21, 1, 1],
    [20, 1, 1],
  ]
  const built = solidVertexBasis(vertices)
  assert.notEqual(built, null)
  assert.deepEqual(built.origin, [20.5, 0.5, 0.5])
  assert.deepEqual(built.basis.u, [1, 0, 0])
  assert.deepEqual(built.basis.v, [0, 1, 0])
  assert.deepEqual(built.basis.w, [0, 0, 1])
  assert.equal(isLocalAxisBasis(built.basis), true)

  // 4 顶点 tet4 同样给出右手基。
  const tet = [
    [0, 0, 0],
    [2, 0, 0],
    [0, 3, 0],
    [0, 0, 5],
  ]
  const builtTet = solidVertexBasis(tet)
  assert.notEqual(builtTet, null)
  assert.deepEqual(builtTet.basis.u, [1, 0, 0])
  assert.deepEqual(builtTet.basis.v, [0, 1, 0])
  assert.deepEqual(builtTet.basis.w, [0, 0, 1])
  assert.deepEqual(builtTet.origin, [0.5, 0.75, 1.25])
})

test('局部轴：坏体块顶点（数量 / 重合 / 共线）返回 null，不造方向', () => {
  assert.equal(solidVertexBasis(undefined), null)
  assert.equal(solidVertexBasis([]), null)
  assert.equal(solidVertexBasis([[0, 0, 0], [1, 0, 0], [1, 1, 0]]), null)
  assert.equal(
    solidVertexBasis([
      [0, 0, 0],
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ]),
    null,
  )
  assert.equal(
    solidVertexBasis([
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [3, 0, 0],
    ]),
    null,
  )
})

test('局部轴：批处理每条 6 顶点；1000 条仍是一份数组', () => {
  const entries = Array.from({ length: 1000 }, (_value, index) => ({
    origin: [index, 0, 0],
    basis: GLOBAL_LOCAL_AXIS_BASIS,
  }))
  const batch = createLocalAxisBatch(entries)
  assert.equal(batch.count, 1000)
  assert.equal(batch.positions.length, 1000 * 18)
  assert.equal(batch.directions.length, 1000 * 9)
  assert.equal(batch.lengths.length, 1000)
  // 第一条：u 红段 = 中心 → 中心 + (18 px 对应的世界长度) 的 +X。
  const length = batch.lengths[0]
  assert.ok(length > 0)
  assert.deepEqual([...batch.positions.slice(0, 3)], [0, 0, 0])
  close(batch.positions[3], length)
  close(batch.positions[4], 0)
  // v 段沿 +Y、w 段沿 +Z。
  close(batch.positions[6 + 4], length)
  close(batch.positions[12 + 5], length)
})

test('局部轴：fillLocalAxisPositions 支持单条长度与逐条长度', () => {
  const batch = createLocalAxisBatch([
    { origin: [0, 0, 0], basis: GLOBAL_LOCAL_AXIS_BASIS },
    { origin: [10, 0, 0], basis: GLOBAL_LOCAL_AXIS_BASIS },
  ])
  assert.equal(fillLocalAxisPositions(batch, 0.5), true)
  close(batch.positions[3], 0.5)
  close(batch.positions[28], 0.5)
  assert.equal(fillLocalAxisPositions(batch, [0.25, 0.75]), true)
  close(batch.positions[3], 0.25)
  close(batch.positions[28], 0.75)
  // 非法长度写 0（不写 NaN）：至少方向仍可见为点。
  assert.equal(fillLocalAxisPositions(batch, Number.NaN), true)
  assert.equal(batch.positions[3], 0)
  assert.equal(fillLocalAxisPositions({ count: 0 }, 1), false)
})

test('局部轴：坏记录只跳过自己（一条坏对象不能清空整批）', () => {
  const batch = createLocalAxisBatch([
    { origin: [0, 0, 0], basis: GLOBAL_LOCAL_AXIS_BASIS },
    null,
    { origin: [1, 2, 3], basis: { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, -1] } },
    { origin: [4, 5, 6], u: [0, 1, 0], v: [-1, 0, 0], w: [0, 0, 1] },
  ])
  assert.equal(batch.count, 2)
  assert.deepEqual([...batch.centers.slice(0, 3)], [0, 0, 0])
  assert.deepEqual([...batch.centers.slice(3, 6)], [4, 5, 6])
})

test('局部轴：透视世界长度与距离成正比（屏幕像素恒定）', () => {
  const near = perspectiveAxisLength(10, 45, 800)
  const far = perspectiveAxisLength(20, 45, 800)
  assert.ok(near > 0)
  close(far / near, 2, 1e-12)
  // 像素目标翻倍，世界长度翻倍。
  close(perspectiveAxisLength(10, 45, 800, 36) / near, 2, 1e-12)
  // 视口更高 → 每个像素对应的世界长度更小。
  assert.ok(perspectiveAxisLength(10, 45, 1600) < near)
  assert.equal(perspectiveAxisLength(10, 0, 800), 0)
  assert.equal(perspectiveAxisLength(10, 45, 0), 0)
})

test('局部轴：正交世界长度只由视野高度和像素目标决定', () => {
  const value = orthographicAxisLength(10, 500)
  close(value, (10 * 18) / 500)
  close(orthographicAxisLength(10, 500, 36), (10 * 36) / 500)
  assert.equal(orthographicAxisLength(0, 500), 0)
  assert.equal(orthographicAxisLength(10, 0), 0)
})

test('局部轴：端点算式（short line from object center）', () => {
  const segment = localAxisSegment([1, 2, 3], [0, 1, 0], 0.5)
  assert.deepEqual(segment.from, [1, 2, 3])
  assert.deepEqual(segment.to, [1, 2.5, 3])
})
