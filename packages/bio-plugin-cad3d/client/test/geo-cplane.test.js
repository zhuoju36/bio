/**
 * 工作平面（CPlane）纯函数测试（M7）。
 *
 * 钉住的契约：
 *  - 四个预设都是右手正交系（normal = x × y，轴单位且两两垂直）；
 *  - 三点构造对重合/共线输入返回 `{ok:false, message}`，不静默回退；
 *  - 世界点 ↔ (u,v) 往返一致；投影点落在平面上（w 只反映离面高度）；
 *  - 射线求交：正面命中、平行/背后返回 null；
 *  - 网格线段口径与 GridHelper 一致（count+1 条线、对称、中线标记）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CPLANE_PRESETS,
  FRONT_CPLANE,
  RIGHT_CPLANE,
  TOP_CPLANE,
  WORLD_CPLANE,
  cplaneDetailText,
  cplaneFromPoints,
  cplaneGridSegments,
  cplaneLabel,
  cplaneStatusText,
  cplaneToWorld,
  isCPlaneLike,
  normalizeCPlane,
  pickRayToCPlane,
  projectPointToCPlane,
} from '../geo-cplane.js'

const EPS = 1e-9

function near(actual, expected, tolerance = EPS) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${actual} ≈ ${expected}（容差 ${tolerance}）`,
  )
}

function nearPoint(actual, expected, tolerance = EPS) {
  assert.equal(actual.length, 3)
  for (let axis = 0; axis < 3; axis += 1) near(actual[axis], expected[axis], tolerance)
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** 预设的共同断言：单位正交、右手（normal = x × y）。 */
function assertOrthonormalFrame(plane) {
  near(Math.hypot(...plane.xAxis), 1)
  near(Math.hypot(...plane.yAxis), 1)
  near(Math.hypot(...plane.normal), 1)
  near(dot(plane.xAxis, plane.yAxis), 0)
  near(dot(plane.xAxis, plane.normal), 0)
  near(dot(plane.yAxis, plane.normal), 0)
  const expected = [
    plane.xAxis[1] * plane.yAxis[2] - plane.xAxis[2] * plane.yAxis[1],
    plane.xAxis[2] * plane.yAxis[0] - plane.xAxis[0] * plane.yAxis[2],
    plane.xAxis[0] * plane.yAxis[1] - plane.xAxis[1] * plane.yAxis[0],
  ]
  nearPoint(plane.normal, expected)
}

test('预设：四个正交右手系，常量被冻结', () => {
  for (const plane of [WORLD_CPLANE, TOP_CPLANE, FRONT_CPLANE, RIGHT_CPLANE]) {
    assertOrthonormalFrame(plane)
    assert.ok(Object.isFrozen(plane))
    assert.ok(Object.isFrozen(plane.xAxis))
  }
  assert.equal(WORLD_CPLANE.name, 'World XY')
  assert.equal(TOP_CPLANE.name, 'Top')
  assert.equal(FRONT_CPLANE.name, 'Front')
  assert.equal(RIGHT_CPLANE.name, 'Right')
  assert.equal(CPLANE_PRESETS.world, WORLD_CPLANE)
  assert.equal(CPLANE_PRESETS.right, RIGHT_CPLANE)
})

test('normalizeCPlane：缺省补 World、斜轴正交化、畸形回退不抛异常', () => {
  assertOrthonormalFrame(normalizeCPlane(undefined))
  assertOrthonormalFrame(normalizeCPlane(null))
  assertOrthonormalFrame(normalizeCPlane({ origin: [1, 2, 3] }))
  assertOrthonormalFrame(normalizeCPlane({ xAxis: [0, 0, '坏'], yAxis: [NaN, 0, 1] }))

  // 斜 Y 轴被投影回与 X 垂直的方向，normal 仍由右手系重算。
  const skewed = normalizeCPlane({
    name: '斜轴',
    origin: [0, 0, 0],
    xAxis: [2, 0, 0],
    yAxis: [1, 3, 0],
  })
  assertOrthonormalFrame(skewed)
  near(dot(skewed.yAxis, skewed.xAxis), 0)
  assert.equal(skewed.name, '斜轴')

  // THREE.Vector3 形状（{x,y,z}）与数组一样接受。
  const record = normalizeCPlane({
    origin: { x: 0, y: 0, z: 0 },
    xAxis: { x: 1, y: 0, z: 0 },
    yAxis: { x: 0, y: 0, z: 1 },
  })
  nearPoint(record.normal, [0, -1, 0])
})

test('三点构造：World XY / Front / RIGHT 等价帧', () => {
  const world = cplaneFromPoints([0, 0, 0], [1, 0, 0], [0, 1, 0])
  assert.equal(world.ok, true)
  assertOrthonormalFrame(world.cplane)
  nearPoint(world.cplane.xAxis, [1, 0, 0])
  nearPoint(world.cplane.yAxis, [0, 1, 0])
  nearPoint(world.cplane.normal, [0, 0, 1])
  assert.equal(world.cplane.name, '自定义')

  const front = cplaneFromPoints([0, 0, 0], [2, 0, 0], [0, 0, 4])
  assert.equal(front.ok, true)
  assertOrthonormalFrame(front.cplane)
  nearPoint(front.cplane.normal, [0, -1, 0])

  // Y 方向点不垂直也接受：Y 轴投影到平面内（保持右手）。
  const slanted = cplaneFromPoints([0, 0, 0], [1, 0, 0], [1, 1, 1])
  assert.equal(slanted.ok, true)
  assertOrthonormalFrame(slanted.cplane)
  near(dot(slanted.cplane.yAxis, slanted.cplane.xAxis), 0)
})

test('三点构造：重合/共线/非法坐标返回 ok:false 与原因', () => {
  const coincident = cplaneFromPoints([0, 0, 0], [0, 0, 0], [0, 1, 0])
  assert.equal(coincident.ok, false)
  assert.match(coincident.message, /重合/)

  const collinear = cplaneFromPoints([0, 0, 0], [1, 0, 0], [2, 0, 0])
  assert.equal(collinear.ok, false)
  assert.match(collinear.message, /共线/)

  const bad = cplaneFromPoints([0, 0, 0], [Number.NaN, 0, 0], [0, 1, 0])
  assert.equal(bad.ok, false)
  assert.match(bad.message, /有限坐标/)

  const missing = cplaneFromPoints(null, [1, 0, 0], [0, 1, 0])
  assert.equal(missing.ok, false)
})

test('projectPointToCPlane / cplaneToWorld：投影与往返', () => {
  const projected = projectPointToCPlane(WORLD_CPLANE, [2, 3, 5])
  assert.deepEqual([projected.u, projected.v, projected.w], [2, 3, 5])
  nearPoint(projected.point, [2, 3, 0])

  const front = projectPointToCPlane(FRONT_CPLANE, [2, -4, 3])
  assert.deepEqual([front.u, front.v, front.w], [2, 3, 4])
  nearPoint(front.point, [2, 0, 3])

  // 世界 → (u,v) → 世界（含平面原点）与投影点一致。
  const custom = cplaneFromPoints([1, 2, 3], [2, 2, 3], [1, 3, 3]).cplane
  const roundTrip = projectPointToCPlane(custom, [5, -1, 0])
  nearPoint(cplaneToWorld(custom, roundTrip.u, roundTrip.v), roundTrip.point)

  assert.equal(projectPointToCPlane(WORLD_CPLANE, [1, 2]), null)
  assert.equal(cplaneToWorld(WORLD_CPLANE, Number.NaN, 0), null)
})

test('pickRayToCPlane：正面命中、平行与背后为 null', () => {
  const down = { origin: [2, 3, 10], direction: [0, 0, -2] }
  const hit = pickRayToCPlane(WORLD_CPLANE, down)
  assert.notEqual(hit, null)
  nearPoint(hit.point, [2, 3, 0])
  assert.deepEqual([hit.u, hit.v], [2, 3])
  near(hit.distance, 10)

  // 世界射线与 Front 平面（Y=0）相交：方向沿 +Y，从 y=-4 射向 y=0。
  const frontHit = pickRayToCPlane(FRONT_CPLANE, {
    origin: [2, -4, 3],
    direction: [0, 1, 0],
  })
  nearPoint(frontHit.point, [2, 0, 3])
  near(frontHit.distance, 4)

  // 平行（射线方向在平面内）。
  assert.equal(
    pickRayToCPlane(WORLD_CPLANE, { origin: [0, 0, 1], direction: [1, 0, 0] }),
    null,
  )
  // 平面在射线背后：World 平面 z=0，射线从 z=1 朝 +Z。
  assert.equal(
    pickRayToCPlane(WORLD_CPLANE, { origin: [0, 0, 1], direction: [0, 0, 1] }),
    null,
  )
  // 畸形射线。
  assert.equal(pickRayToCPlane(WORLD_CPLANE, null), null)
  assert.equal(pickRayToCPlane(WORLD_CPLANE, { origin: [0, 0, 1] }), null)
  assert.equal(
    pickRayToCPlane(WORLD_CPLANE, { origin: [0, 0, 1], direction: [0, 0, 0] }),
    null,
  )
})

test('cplaneGridSegments：口径同 GridHelper、对称、中线标记', () => {
  const segments = cplaneGridSegments(1, 20)
  // 21 条竖线 + 21 条横线。
  assert.equal(segments.length, 42)
  const centers = segments.filter((segment) => segment.center)
  assert.equal(centers.length, 2)

  // 所有端点落在 ±10 m 的方形边界内，且网格线端点都在边界上。
  let minU = Number.POSITIVE_INFINITY
  let maxU = Number.NEGATIVE_INFINITY
  for (const segment of segments) {
    for (const point of [segment.a, segment.b]) {
      minU = Math.min(minU, point[0])
      maxU = Math.max(maxU, point[0])
      assert.ok(Math.abs(point[1]) <= 10 + EPS)
    }
  }
  near(minU, -10)
  near(maxU, 10)

  // 0.5 m 间距：仍 21 条线，但半跨 5 m。
  const half = cplaneGridSegments(0.5, 20)
  const u = half.reduce((max, segment) => Math.max(max, segment.a[0]), 0)
  near(u, 5)

  assert.deepEqual(cplaneGridSegments(0, 20), [])
  assert.deepEqual(cplaneGridSegments(-1, 20), [])
  assert.deepEqual(cplaneGridSegments(1, 0), [])
  assert.deepEqual(cplaneGridSegments(1, 2.5), [])
  assert.deepEqual(cplaneGridSegments(Number.NaN, 20), [])
})

test('cplaneLabel / cplaneStatusText：预设名、Top 与 World 区分、自定义', () => {
  assert.equal(cplaneLabel(WORLD_CPLANE), 'World XY')
  assert.equal(cplaneLabel(TOP_CPLANE), 'Top')
  assert.equal(cplaneLabel(FRONT_CPLANE), 'Front')
  assert.equal(cplaneLabel(RIGHT_CPLANE), 'Right')
  assert.equal(cplaneStatusText(RIGHT_CPLANE), '工作平面：Right')

  const custom = cplaneFromPoints([0, 0, 0], [1, 1, 0], [-1, 1, 0]).cplane
  assert.equal(cplaneLabel(custom), '自定义')
  assert.equal(cplaneStatusText(custom), '工作平面：自定义')

  // 同方向但原点偏移 = 自定义（不能把每个平行平面都当成预设）。
  const shifted = normalizeCPlane({ ...WORLD_CPLANE, origin: [0, 0, 2] })
  assert.equal(cplaneLabel(shifted), '自定义')

  // 名字与轴不一致时以轴为准。
  assert.equal(cplaneLabel({ ...FRONT_CPLANE, name: 'World XY' }), 'Front')
})

test('isCPlaneLike：只认 origin/xAxis/yAxis 有限的平面描述', () => {
  assert.equal(isCPlaneLike(WORLD_CPLANE), true)
  assert.equal(isCPlaneLike({ origin: { x: 0, y: 0, z: 0 }, xAxis: [1, 0, 0], yAxis: [0, 1, 0] }), true)
  // normal 存坏不影响判断：它永远由右手系重算。
  assert.equal(isCPlaneLike({ origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: null }), true)

  assert.equal(isCPlaneLike(null), false)
  assert.equal(isCPlaneLike(undefined), false)
  assert.equal(isCPlaneLike('plane'), false)
  assert.equal(isCPlaneLike({}), false)
  assert.equal(isCPlaneLike({ origin: [0, 0, 0], xAxis: [1, 0, 0] }), false)
  assert.equal(isCPlaneLike({ origin: [0, 0, NaN], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }), false)
  assert.equal(isCPlaneLike({ origin: [0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }), false)
})

test('cplaneLabel/cplaneStatusText：命名平面显示保存名，预设优先', () => {
  const custom = cplaneFromPoints([0, 0, 0], [1, 1, 0], [-1, 1, 0]).cplane
  assert.equal(cplaneLabel(custom, '斜屋面'), '自定义（斜屋面）')
  assert.equal(cplaneStatusText(custom, '斜屋面'), '工作平面：自定义（斜屋面）')
  // 名称首尾空白被 trim；空串/非字符串退回「自定义」。
  assert.equal(cplaneLabel(custom, '  斜屋面  '), '自定义（斜屋面）')
  assert.equal(cplaneLabel(custom, ''), '自定义')
  assert.equal(cplaneLabel(custom, null), '自定义')
  assert.equal(cplaneLabel(custom, 42), '自定义')

  // 预设方向仍然说预设：保存名不能把 World 冒充成自定义平面。
  assert.equal(cplaneLabel(WORLD_CPLANE, '基准'), 'World XY')
  assert.equal(cplaneLabel(TOP_CPLANE, '基准'), 'Top')
  assert.equal(cplaneLabel(FRONT_CPLANE, '基准'), 'Front')
  assert.equal(cplaneLabel(RIGHT_CPLANE, '基准'), 'Right')
  assert.equal(cplaneStatusText(FRONT_CPLANE, '基准'), '工作平面：Front')
})

test('cplaneDetailText：原点/X/Y/法向数字可读，畸形输入回退 World', () => {
  const text = cplaneDetailText(WORLD_CPLANE)
  assert.match(text, /原点 \(0, 0, 0\)/)
  assert.match(text, /X \(1, 0, 0\)/)
  assert.match(text, /Y \(0, 1, 0\)/)
  assert.match(text, /法向 \(0, 0, 1\)/)

  // 斜平面保留 6 位有效显示；-0 归一成 0。
  const tilted = cplaneFromPoints([1, 2, 3], [2, 2, 3], [1, 3, 4]).cplane
  const tiltedText = cplaneDetailText(tilted)
  assert.match(tiltedText, /原点 \(1, 2, 3\)/)
  assert.match(tiltedText, /法向 \(0, -0\.707107, 0\.707107\)/)
  // -0 归一成 0：状态栏/提示里不出现 "-0"。
  const zero = cplaneDetailText({ ...WORLD_CPLANE, origin: [-0, 0, -0] })
  assert.match(zero, /原点 \(0, 0, 0\)/)
  assert.equal(cplaneDetailText(null), cplaneDetailText(normalizeCPlane(undefined)))
})

test('三点构造补强：定义点落面（w=0）、极小夹角判共线', () => {
  const built = cplaneFromPoints([1, 2, 3], [4, 2, 5], [1, 5, 3])
  assert.equal(built.ok, true)
  for (const point of [
    [1, 2, 3],
    [4, 2, 5],
    [1, 5, 3],
  ]) {
    const projected = projectPointToCPlane(built.cplane, point)
    near(projected.w, 0, 1e-9)
    nearPoint(projected.point, point, 1e-9)
  }

  // 方向点与原点相距 1e-12（数值退化）必须报重合，不能构造出噪声法向。
  const tiny = cplaneFromPoints([0, 0, 0], [1e-12, 0, 0], [0, 1, 0])
  assert.equal(tiny.ok, false)
  assert.match(tiny.message, /重合/)

  // 第三点几乎在 X 轴上（1e-12 的偏离）仍按共线处理。
  const almost = cplaneFromPoints([0, 0, 0], [1, 0, 0], [2, 1e-12, 0])
  assert.equal(almost.ok, false)
  assert.match(almost.message, /共线/)
})
