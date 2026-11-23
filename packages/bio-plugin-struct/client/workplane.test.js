/**
 * 工作平面纯函数的单元测试（node --test，无 DOM、无 three）。
 *
 * 这些断言只钉**决策点**：单位正交校验、法向与预设定向、射线求交的三种
 * 退化（平行 / 反向 / 零方向）、正投影往返、楼层锁定的默认网格间距。
 * 真机外观（网格朝向、过渡动画）由视口截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  WORKPLANE_PRESETS,
  createWorkplane,
  floorWorkplane,
  intersectRay,
  pointOnPlane,
  projectToPlane,
  workplaneGridLayout,
} from './workplane.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const closeVec = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Array.isArray(actual), `期望数组，实际 ${String(actual)}`)
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    close(actual[index], expected[index], tolerance)
  }
}

const dotOf = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const normOf = (a) => Math.hypot(a[0], a[1], a[2])
const crossOf = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

test('createWorkplane：单位正交输入给出 unit 的 u/v/normal，且 normal = u × v', () => {
  const plane = createWorkplane([1, 2, 3], [0, 1, 0], [0, 0, 1])
  assert.ok(plane !== undefined)
  closeVec(plane.origin, [1, 2, 3])
  closeVec(plane.u, [0, 1, 0])
  closeVec(plane.v, [0, 0, 1])
  closeVec(plane.normal, [1, 0, 0])
  close(normOf(plane.normal), 1, 1e-12)
  closeVec(plane.normal, crossOf(plane.u, plane.v), 1e-12)
})

test('createWorkplane：非单位 / 非正交 / 零向量 / 畸形输入返回 undefined（不抛异常）', () => {
  const invalid = [
    // 零向量
    () => createWorkplane([0, 0, 0], [0, 0, 0], [0, 1, 0]),
    // 非单位
    () => createWorkplane([0, 0, 0], [2, 0, 0], [0, 1, 0]),
    () => createWorkplane([0, 0, 0], [1, 0, 0], [0, 1.001, 0]),
    // 单位但非正交
    () => createWorkplane([0, 0, 0], [1, 0, 0], [Math.SQRT1_2, Math.SQRT1_2, 0]),
    // 畸形：缺项 / 长度不对 / NaN / null
    () => createWorkplane(null, [1, 0, 0], [0, 1, 0]),
    () => createWorkplane([0, 0], [1, 0, 0], [0, 1, 0]),
    () => createWorkplane([0, 0, 0], [1, 0, 0], [0, 1, Number.NaN]),
    () => createWorkplane([0, 0, 0], [1, 0, 0], undefined),
  ]
  for (const build of invalid) {
    // 若函数抛异常，这里会直接让用例失败——这正是"畸形输入不抛"的断言。
    assert.equal(build(), undefined)
  }
})

test('WORKPLANE_PRESETS：三者都是单位正交右手基，法向分别是 +Z / +Y / +X', () => {
  const expected = [
    ['worldXY', [0, 0, 1]],
    ['worldXZ', [0, 1, 0]],
    ['worldYZ', [1, 0, 0]],
  ]
  for (const [name, normal] of expected) {
    const plane = WORKPLANE_PRESETS[name]
    assert.ok(plane !== undefined, `预设 ${name} 缺失`)
    close(normOf(plane.u), 1, 1e-12)
    close(normOf(plane.v), 1, 1e-12)
    close(dotOf(plane.u, plane.v), 0, 1e-12)
    closeVec(plane.normal, normal, 1e-12)
    closeVec(plane.normal, crossOf(plane.u, plane.v), 1e-12)
  }
  // worldXZ 的 u 必须是 −X：否则 u × v = −Y，与"法向 +Y"矛盾。
  closeVec(WORKPLANE_PRESETS.worldXZ.u, [-1, 0, 0], 1e-12)
})

test('intersectRay：正射命中（XY 平面，Z = 0）', () => {
  const hit = intersectRay([0, 0, 10], [0, 0, -1], WORKPLANE_PRESETS.worldXY)
  assert.ok(hit !== undefined)
  closeVec(hit.point, [0, 0, 0])
  close(hit.distance, 10)
})

test('intersectRay：平行返回 undefined（不返回 NaN 点）', () => {
  assert.equal(intersectRay([0, 0, 10], [1, 0, 0], WORKPLANE_PRESETS.worldXY), undefined)
  // 与平面法向垂直的任意方向都算平行；贴边值用单位化后的余弦判断。
  assert.equal(intersectRay([0, 0, 0], [1, 1e-15, 0], WORKPLANE_PRESETS.worldXY), undefined)
  assert.equal(intersectRay([0, 0, 0], [1, 0, 1e-12], WORKPLANE_PRESETS.worldXY), undefined)
})

test('intersectRay：交点在射线背后（t < 0）返回 undefined', () => {
  assert.equal(intersectRay([0, 0, -5], [0, 0, -1], WORKPLANE_PRESETS.worldXY), undefined)
  // 从平面上朝"外侧"射：t = 0 仍算命中（点在平面上），不是反向。
  const onPlane = intersectRay([1, 2, 0], [0, 0, 1], WORKPLANE_PRESETS.worldXY)
  assert.ok(onPlane !== undefined)
  close(onPlane.distance, 0)
  closeVec(onPlane.point, [1, 2, 0])
})

test('intersectRay：斜射坐标与长度正确（方向不必是单位向量）', () => {
  // 平面 z = 0；方向 (3, 0, -4) 长度 5；t = 2.5 → 点 (7.5, 0, 0)，沿射线长度 12.5。
  const hit = intersectRay([0, 0, 10], [3, 0, -4], WORKPLANE_PRESETS.worldXY)
  assert.ok(hit !== undefined)
  closeVec(hit.point, [7.5, 0, 0])
  close(hit.distance, 12.5)

  // 法向 +Y 的立面上斜射：x、z 都由平面参数承载。
  const front = intersectRay([2, 8, 3], [0, -2, -1], WORKPLANE_PRESETS.worldXZ)
  assert.ok(front !== undefined)
  closeVec(front.point, [2, 0, -1])
  close(front.distance, 4 * Math.hypot(2, 1))
})

test('intersectRay：楼层平面 Z = 3000 上命中', () => {
  const hit = intersectRay([0, 0, 5000], [0, 0, -1], floorWorkplane(3000))
  assert.ok(hit !== undefined)
  closeVec(hit.point, [0, 0, 3000])
  close(hit.distance, 2000)
})

test('intersectRay：畸形输入返回 undefined（不抛异常）', () => {
  const plane = WORKPLANE_PRESETS.worldXY
  const invalid = [
    () => intersectRay(null, [0, 0, -1], plane),
    () => intersectRay([0, 0, 10], [0, 0], plane),
    () => intersectRay([0, 0, 10], [0, 0, Number.NaN], plane),
    () => intersectRay([0, 0, 10], [0, 0, 0], plane),
    () => intersectRay([0, 0, 10], [0, 0, -1], null),
    () => intersectRay([0, 0, 10], [0, 0, -1], {}),
    () => intersectRay([0, 0, 10], [0, 0, -1], { origin: [0, 0, 0] }),
  ]
  for (const call of invalid) assert.equal(call(), undefined)
})

test('projectToPlane：世界点 → 平面坐标 → 世界点，平面上往返误差为 0', () => {
  const planes = [
    WORKPLANE_PRESETS.worldXY,
    WORKPLANE_PRESETS.worldXZ,
    WORKPLANE_PRESETS.worldYZ,
    floorWorkplane(3000),
  ]
  // 只用二进整齐的数：若实现里混入除法/取整，往返误差会在这里暴露。
  const coordinates = [
    [0, 0],
    [1.5, -2.25],
    [-3.75, 4.5],
    [12.75, 0.125],
  ]
  for (const plane of planes) {
    assert.ok(plane !== undefined)
    for (const [a, b] of coordinates) {
      const world = pointOnPlane(plane, a, b)
      assert.ok(world !== undefined)
      const projected = projectToPlane(world, plane)
      assert.ok(projected !== undefined)
      close(projected.a, a, 1e-12)
      close(projected.b, b, 1e-12)
      const back = pointOnPlane(plane, projected.a, projected.b)
      assert.ok(back !== undefined)
      for (let index = 0; index < 3; index += 1) close(back[index], world[index], 1e-12)
    }
  }
})

test('projectToPlane：平面外的点按正投影丢法向分量', () => {
  const projected = projectToPlane([1.5, -2.25, 5], WORKPLANE_PRESETS.worldXY)
  assert.ok(projected !== undefined)
  close(projected.a, 1.5)
  close(projected.b, -2.25)
  const onPlane = pointOnPlane(WORKPLANE_PRESETS.worldXY, projected.a, projected.b)
  assert.ok(onPlane !== undefined)
  closeVec(onPlane, [1.5, -2.25, 0])

  // XZ 平面的 u = −X：平面坐标 a 是"−X"，b 是竖直 +Z。
  const front = projectToPlane([3, 0, 2], WORKPLANE_PRESETS.worldXZ)
  assert.ok(front !== undefined)
  close(front.a, -3)
  close(front.b, 2)
})

test('projectToPlane / pointOnPlane：畸形输入返回 undefined（不抛异常）', () => {
  assert.equal(projectToPlane(null, WORKPLANE_PRESETS.worldXY), undefined)
  assert.equal(projectToPlane([0, 0, 0], null), undefined)
  assert.equal(projectToPlane([0, 0, 0], { origin: [0, 0, 0], u: [1, 0, 0] }), undefined)
  assert.equal(pointOnPlane(null, 0, 0), undefined)
  assert.equal(pointOnPlane(WORKPLANE_PRESETS.worldXY, Number.NaN, 0), undefined)
})

test('floorWorkplane(3000)：原点 (0,0,3000)、法向 +Z、默认网格间距 1000（mm）', () => {
  const floor = floorWorkplane(3000)
  assert.ok(floor !== undefined)
  closeVec(floor.origin, [0, 0, 3000])
  closeVec(floor.normal, [0, 0, 1], 1e-12)
  closeVec(floor.u, [1, 0, 0], 1e-12)
  closeVec(floor.v, [0, 1, 0], 1e-12)
  assert.equal(floor.floorZ, 3000)
  assert.equal(floor.gridSpacing, 1000)
})

test('floorWorkplane：网格间距可传，非法输入返回 undefined', () => {
  const floor = floorWorkplane(0, 500)
  assert.ok(floor !== undefined)
  assert.equal(floor.gridSpacing, 500)
  assert.equal(floorWorkplane(Number.NaN), undefined)
  assert.equal(floorWorkplane(0, 0), undefined)
  assert.equal(floorWorkplane(0, -1000), undefined)
  assert.equal(floorWorkplane(0, Number.POSITIVE_INFINITY), undefined)
})

test('workplaneGridLayout：默认 1 m 格距随模型跨度取整，格距保持 1→2→5→10 序列', () => {
  const small = workplaneGridLayout(6, 1)
  assert.equal(small.cell, 1)
  assert.equal(small.divisions, 5)
  close(small.half, small.cell * small.divisions)

  // 120 m 的模型在 60 格上限下必须放粗到 2 m 格，否则一条线一根像素。
  const large = workplaneGridLayout(120, 1)
  assert.equal(large.cell, 2)
  assert.ok(large.divisions <= 60)
  close(large.half, large.cell * large.divisions)
  assert.ok(large.half >= 120 * 0.8)

  // 600 m 时格距沿 1 → 2 → 5 → 10 走，不是任意浮点数。
  assert.equal(workplaneGridLayout(600, 1).cell, 10)
  // 0.5 m 格距（gridSpacing = 500 mm）保持半米格。
  assert.equal(workplaneGridLayout(6, 0.5).cell, 0.5)
})

test('workplaneGridLayout：maxDivisions 是硬上限，畸形输入不抛异常', () => {
  const tight = workplaneGridLayout(1000, 1, 10)
  assert.ok(tight.divisions <= 10)
  close(tight.half, tight.cell * tight.divisions)
  assert.ok(tight.half >= 1000 * 0.8)

  const fallback = workplaneGridLayout(Number.NaN, Number.NaN)
  assert.ok(fallback.cell > 0)
  assert.ok(fallback.half > 0)
  assert.ok(fallback.divisions >= 4)
})
