/**
 * 三角形 BVH（`client/analysis/bvh.js`）的语义测试（M2，ADR-0064）。
 *
 * 核心断言只有一条，但必须真的钉住：**BVH 与暴力遍历在随机射线上结果一致**。
 * 为了不让"树没建对但恰好都在场景外"蒙混过关，用例同时检查：
 *
 *  - 200 条随机射线里有足够多的命中（> 40），且逐条 `|t_bvh − t_brute| ≤ 1e-9`；
 *  - 随机集合里**故意混入退化三角形**（重复索引 / 共线顶点），它们既不能
 *    让建树崩，也不能被误命中；
 *  - 空树（0 三角形）任何射线都返回 `Infinity`，不抛错；
 *  - 已知几何的命中距离精确（射线穿平板 `t = 5`）；
 *  - `maxDistance` 是**闭区间**：`t == maxDistance` 算命中，`maxDistance` 更小
 *    就不命中；
 *  - 快照索引越界要抛错（不能静默少算三角形）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildTriangleBvh,
  bruteForceFirstHit,
  collectTriangles,
  firstHit,
  firstHitDistance,
  intersectRay,
} from '@building-in-one/bio-solar'

/** 确定性 LCG（不引随机库；同一 seed 永远同一场景，失败可复现）。 */
function createRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

/**
 * 随机三角形集合：100 个一般三角形 + 5 个退化三角形（重复索引）+ 5 个
 * 共线三角形（三点在同一平面直线上，面积 0）。全部放在 [-10, 10]³。
 */
function createRandomMeshes(seed = 20241221) {
  const random = createRandom(seed)
  const positions = new Float32Array(360 * 3)
  for (let index = 0; index < 360; index += 1) {
    positions[index * 3] = random() * 20 - 10
    positions[index * 3 + 1] = random() * 20 - 10
    positions[index * 3 + 2] = random() * 20 - 10
  }
  const indices = new Uint32Array(110 * 3)
  for (let triangle = 0; triangle < 100; triangle += 1) {
    indices[triangle * 3] = triangle * 3
    indices[triangle * 3 + 1] = triangle * 3 + 1
    indices[triangle * 3 + 2] = triangle * 3 + 2
  }
  // 退化：三个索引相同 → 零面积。
  for (let triangle = 100; triangle < 105; triangle += 1) {
    indices[triangle * 3] = 300
    indices[triangle * 3 + 1] = 300
    indices[triangle * 3 + 2] = 300
  }
  // 共线：300/301/302 三个顶点沿 x 轴排一条线 → 零面积。
  positions[300 * 3] = 0
  positions[300 * 3 + 1] = 0
  positions[300 * 3 + 2] = 0
  positions[301 * 3] = 1
  positions[301 * 3 + 1] = 0
  positions[301 * 3 + 2] = 0
  positions[302 * 3] = 2
  positions[302 * 3 + 1] = 0
  positions[302 * 3 + 2] = 0
  for (let triangle = 105; triangle < 110; triangle += 1) {
    indices[triangle * 3] = 300
    indices[triangle * 3 + 1] = 301
    indices[triangle * 3 + 2] = 302
  }
  return [{ bodyId: 'random-body', positions, indices }]
}

function normalize(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (length === 0) return [0, 0, 1]
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/** 一条水平三角形（z = 5），法线朝上；射线从下往上穿它。 */
function flatTriangle() {
  return [
    {
      bodyId: 'plate',
      positions: new Float32Array([-1, -1, 5, 1, -1, 5, 0, 1, 5]),
      indices: new Uint32Array([0, 1, 2]),
    },
  ]
}

test('BVH 与暴力遍历在 200 条随机射线上一致（含退化三角形）', () => {
  const meshes = createRandomMeshes()
  const bvh = buildTriangleBvh(meshes)
  const stats = bvh.stats()
  assert.equal(stats.triangleCount, 110)
  assert.ok(stats.triangleCount > 0)
  assert.ok(stats.nodeCount >= 1)
  // 110 三角形 / 叶 8 → 至少 14 个叶子、一棵多层树（不是单叶退化）。
  assert.ok(stats.leafCount >= 14, `叶子数 ${stats.leafCount} 太少`)
  assert.ok(stats.depth >= 2, `树深 ${stats.depth} 太浅，可能没真正分裂`)

  const random = createRandom(987654321)
  let hits = 0
  let misses = 0
  for (let index = 0; index < 200; index += 1) {
    const origin = [random() * 20 - 10, random() * 20 - 10, random() * 20 - 10]
    const direction = normalize([random() * 2 - 1, random() * 2 - 1, random() * 2 - 1])
    const bvhDistance = firstHitDistance(bvh, origin, direction)
    const bruteDistance = bruteForceFirstHit(bvh.triangles, origin, direction)
    if (bvhDistance === Infinity || bruteDistance === Infinity) {
      assert.equal(
        bvhDistance,
        bruteDistance,
        `第 ${index} 条射线一边命中一边未命中：BVH=${bvhDistance} 暴力=${bruteDistance}`,
      )
      misses += 1
      continue
    }
    hits += 1
    assert.ok(
      Math.abs(bvhDistance - bruteDistance) <= 1e-9,
      `第 ${index} 条射线距离不一致：BVH=${bvhDistance} 暴力=${bruteDistance}`,
    )
  }
  // 两边都"全不命中"也能通过上面的逐条比较；必须证明用例覆盖了真实命中。
  assert.ok(hits >= 40, `命中数 ${hits} 太少，随机射线没有覆盖到几何`)
  assert.ok(misses >= 1, '至少要有一条未命中射线，覆盖"不命中"分支')
})

test('空 BVH：0 三角形返回 Infinity，不抛错', () => {
  const empty = buildTriangleBvh([])
  assert.equal(empty.stats().triangleCount, 0)
  assert.equal(empty.stats().nodeCount, 0)
  assert.equal(firstHitDistance(empty, [0, 0, 0], [0, 0, 1]), Infinity)
  assert.equal(firstHit(empty, [0, 0, 0], [0, 0, 1]), null)
  // 快照形式（`{meshes: []}`）与裸数组同一语义。
  const emptySnapshot = buildTriangleBvh({ meshes: [] })
  assert.equal(firstHitDistance(emptySnapshot, [0, 0, 0], [0, 0, 1]), Infinity)
})

test('命中距离正确：穿平板 t = 5，偏出三角形不命中，maxDistance 是闭区间', () => {
  const bvh = buildTriangleBvh(flatTriangle())
  assert.equal(firstHitDistance(bvh, [0, 0, 0], [0, 0, 1]), 5)
  assert.equal(firstHitDistance(bvh, [0.25, 0.25, 0], [0, 0, 1]), 5)
  // 三角形外（x=2 在三角形之外）。
  assert.equal(firstHitDistance(bvh, [2, 2, 0], [0, 0, 1]), Infinity)
  // 反方向（向下）不命中。
  assert.equal(firstHitDistance(bvh, [0, 0, 0], [0, 0, -1]), Infinity)
  // 距离闭区间：maxDistance=5 命中，4.999 不命中。
  assert.equal(firstHitDistance(bvh, [0, 0, 0], [0, 0, 1], 5), 5)
  assert.equal(firstHitDistance(bvh, [0, 0, 0], [0, 0, 1], 4.999), Infinity)
  // 起点已经在三角形上：t=0 不算命中（遮挡距离必须 > 0）。
  assert.equal(firstHitDistance(bvh, [0, 0, 5], [0, 0, 1], Infinity, { minT: 0 }), Infinity)
})

test('firstHit 给出三角形下标与 bodyId；intersectRay 的 out 参数同口径', () => {
  const meshes = [
    { bodyId: 'first', positions: new Float32Array([-1, -1, 5, 1, -1, 5, 0, 1, 5]), indices: new Uint32Array([0, 1, 2]) },
    { bodyId: 'second', positions: new Float32Array([-1, -1, 2, 1, -1, 2, 0, 1, 2]), indices: new Uint32Array([0, 1, 2]) },
  ]
  const bvh = buildTriangleBvh(meshes)
  const nearest = firstHit(bvh, [0, 0, 0], [0, 0, 1])
  assert.ok(nearest !== null)
  assert.equal(nearest.distance, 2)
  assert.equal(nearest.bodyId, 'second')

  const out = new Float64Array(2)
  const distance = intersectRay(bvh, 0, 0, 0, 0, 0, 1, Infinity, 0, out)
  assert.equal(distance, 2)
  assert.equal(out[0], 2)
  assert.equal(out[1], nearest.triangleIndex)
})

test('退化三角形不会被误命中（BVH 与暴力都跳过，且不会被当成最近命中）', () => {
  const meshes = createRandomMeshes()
  const bvh = buildTriangleBvh(meshes)
  // 退化三角形都在集合尾部（100…109）；从它们的顶点向上发射线：
  // 射线上可能还有别的真三角形，但**绝不能命中退化三角形自己**。
  for (let triangle = 100; triangle < 110; triangle += 1) {
    const base = triangle * 9
    const origin = [
      bvh.trianglePositions[base],
      bvh.trianglePositions[base + 1],
      bvh.trianglePositions[base + 2],
    ]
    const hit = firstHit(bvh, origin, [0, 0, 1])
    const bruteDistance = bruteForceFirstHit(bvh.triangles, origin, [0, 0, 1])
    assert.equal(hit === null ? Infinity : hit.distance, bruteDistance)
    if (hit !== null) {
      assert.ok(hit.triangleIndex < 100, `射线命中了退化三角形 ${hit.triangleIndex}`)
    }
  }
})

test('快照索引越界抛 RangeError；非法 leafSize 抛 RangeError', () => {
  assert.throws(
    () =>
      buildTriangleBvh([
        { bodyId: 'bad', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 9]) },
      ]),
    /索引越界/,
  )
  assert.throws(() => buildTriangleBvh([], { leafSize: 0 }), /leafSize/)
  assert.throws(() => buildTriangleBvh([], { leafSize: 999 }), /leafSize/)
})

test('collectTriangles 跳过非有限顶点并计数，但保留三角形顺序', () => {
  const meshes = [
    {
      bodyId: 'mixed',
      positions: new Float32Array([
        0, 0, 0,
        1, 0, 0,
        0, 1, 0,
        Number.NaN, 0, 0,
        2, 0, 0,
        0, 2, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    },
  ]
  const set = collectTriangles(meshes)
  assert.equal(set.triangleCount, 1)
  assert.equal(set.skippedTriangles, 1)
  assert.deepEqual(set.bodyIds, ['mixed'])
})
