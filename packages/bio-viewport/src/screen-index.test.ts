/**
 * 屏幕空间 BVH 的**正确性对拍**与**查询性能比**。
 *
 * 正确性不是"挑几个点看看"，而是同一批随机查询、同一套距离/深度/下标
 * tie-break，逐条断言索引结果与全量扫描 `deepEqual`。这样任何一处剪枝写错
 * （盒子少扩、叶子漏项、等距时取错）都会在这些断言里暴露。
 *
 * 性能断言用**时间比**而不是绝对毫秒：机器快慢不影响结论，只有"索引是否
 * 真的把每次查询的 O(n) 变成 O(log n + k)"才有意义。索引构建只发生在几何
 * 变化时，因此基准把构建与 1000 次查询分开计时。
 */

import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'

import {
  bruteForceNearest,
  buildScreenPointIndex,
  buildScreenSegmentIndex,
} from './screen-index.ts'
import type { ScreenProject } from './screen-index.ts'

/** 可复现的伪随机（LCG）：失败时同一组数据能重跑。 */
function makeRandom(seed = 0x9e3779b9): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** 测试用投影：把 3D 压到一张 1200×900 的画布；第三个分量保留深度。 */
const project = (point: readonly number[]): readonly number[] => [
  (point[0] ?? 0) * 60 + (point[1] ?? 0) * 12 + 300,
  (point[2] ?? 0) * 45 - (point[1] ?? 0) * 7 + 450,
  point[1] ?? 0,
]

interface TestSegment {
  readonly id: number
  readonly from: readonly number[]
  readonly to: readonly number[]
}

function randomSegments(count: number, random: () => number): TestSegment[] {
  const segments: TestSegment[] = []
  for (let index = 0; index < count; index += 1) {
    const x = random() * 8
    const y = random() * 8
    const z = random() * 6
    segments.push({
      id: index + 1,
      from: [x, y, z],
      to: [x + random() * 2 - 1, y + random() * 2 - 1, z + random() * 2 - 1],
    })
  }
  return segments
}

test('线段索引：1000 次随机查询与全量扫描逐条一致（含距离/深度/下标 tie-break）', () => {
  const random = makeRandom(12345)
  const segments = randomSegments(2250, random)
  const index = buildScreenSegmentIndex(segments, project)
  assert.equal(index.count, 2250, '所有合法线段都应进入索引')

  for (let query = 0; query < 1000; query += 1) {
    const cursor = [random() * 1200, random() * 900]
    // 容差在 2–18 px 之间来回变：太小的容差会让大多数查询都返回 null，
    // 测不出剪枝；18 px 又足以覆盖多个候选。
    const radius = 2 + random() * 16
    const indexed = index.nearest(cursor, radius)
    const brute = bruteForceNearest(segments, project, cursor, radius, 'segment')
    assert.deepEqual(
      indexed === null
        ? null
        : {
            index: indexed.index,
            distance: indexed.distance,
            screen: indexed.screen,
            z: indexed.z,
            segment: indexed.segment,
          },
      brute === null
        ? null
        : {
            index: brute.index,
            distance: brute.distance,
            screen: brute.screen,
            z: brute.z,
            segment: brute.segment,
          },
      `第 ${query} 次查询 cursor=${cursor.join(',')} radius=${radius}`,
    )
  }
})

test('线段索引：阈值边界恰好命中、略超不命中', () => {
  const segments = [{ id: 1, from: [0, 0, 0], to: [10, 0, 0] }]
  const flat: ScreenProject = (point) => [point[0], point[1], point[2]]
  const index = buildScreenSegmentIndex(segments, flat)
  const atBoundary = index.nearest([5, 6], 6)
  assert.notEqual(atBoundary, null, '距离恰好等于容差应当命中')
  assert.equal(atBoundary?.distance, 6)
  assert.equal(index.nearest([5, 6.000001], 6), null, '超过容差 1e-6 不应命中')
  assert.equal(index.nearest([5, 6], 5.999999), null, '容差略小不应命中')
})

test('线段索引：等距时取更靠近相机的一根；深度也相等时取原始下标更小的', () => {
  const flat: ScreenProject = (point) => [point[0], point[1], point[2]]
  // A 与 B 在屏幕上完全重合，B 的 z 更小（更靠近相机）。
  const overlapping = [
    { id: 1, from: [0, 0, 3], to: [10, 0, 3] },
    { id: 2, from: [0, 0, -3], to: [10, 0, -3] },
  ]
  const index = buildScreenSegmentIndex(overlapping, flat)
  const hit = index.nearest([5, 0], 10)
  assert.equal(hit?.index, 1, '屏幕等距时应当选 z 更小的（更近的相机）')
  assert.deepEqual(hit?.segment, overlapping[1])

  // 两份完全相同的线段：只能靠原始下标分胜负。
  const identical = [
    { id: 1, from: [0, 0, 0], to: [10, 0, 0] },
    { id: 2, from: [0, 0, 0], to: [10, 0, 0] },
  ]
  const tied = buildScreenSegmentIndex(identical, flat)
  assert.equal(tied.nearest([5, 0], 10)?.index, 0)
})

test('点索引：queryWithin 按原始下标升序返回，便于调用方保持旧 tie-break', () => {
  const points = [
    { id: 'a', point: [0, 0, 0] },
    { id: 'b', point: [1, 0, 0] },
    { id: 'c', point: [0, 1, 0] },
    { id: 'd', point: [100, 100, 0] },
  ]
  const flat: ScreenProject = (point) => [point[0], point[1], point[2]]
  const index = buildScreenPointIndex(points, flat)
  const hits = index.queryWithin([0, 0], 5)
  assert.deepEqual(
    hits.map((hit) => hit.item.id),
    ['a', 'b', 'c'],
  )
  assert.equal(index.nearest([0, 0], 5)?.item.id, 'a')
})

test('投影返回 NaN / 缺字段 / 抛异常：跳过而不是让索引或查询抛异常', () => {
  const broken = [
    { id: 1, from: [0, 0, 0], to: [Number.NaN, 0, 0] },
    { id: 2, from: null, to: [1, 1, 1] },
    null,
    { id: 4, from: [0, 0, 0], to: [4, 0, 0] },
  ] as unknown as readonly { readonly id: number; readonly from: unknown; readonly to: unknown }[]
  const index = buildScreenSegmentIndex(broken, (point) => [point[0], point[1], point[2]])
  assert.equal(index.count, 1, '只有第 4 条是完整线段')
  assert.equal(index.nearest([2, 0], 5)?.segment.id, 4)
  const throwing = buildScreenSegmentIndex(broken, () => {
    throw new Error('boom')
  })
  assert.equal(throwing.count, 0)
  assert.equal(throwing.nearest([0, 0], 1), null)
})

/**
 * 2250 段 + 1000 次随机查询的查询性能比。
 *
 * 合成模型刻意做成"屏幕上稀疏铺开的小线段"：这正是线框模式下 2250 根构件
 * 的样子，也让全量扫描的每次投影都有活干。暴力路径带投影后的数组分配，
 * 与改动前的 `projectToCanvas` + `Raycaster.intersectObject` 同一成本结构。
 */
test('查询性能：2250 段 / 1000 次随机查询，索引路径比全量扫描快 ≥ 100×', () => {
  const segments: TestSegment[] = []
  const columns = 50
  const rows = 45
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const y = row * 20 + 10
      const x = column * 20 + 5
      segments.push({ id: row * columns + column + 1, from: [x, 0, y], to: [x + 10, 0, y] })
    }
  }
  assert.equal(segments.length, 2250)

  // 与 `Vector3.project(camera)` 同成本结构：4×4 矩阵乘 + 透视除法。
  // 这不是"为了让比值好看"而加戏——改动前的 `projectToCanvas` 就是每根构件
  // 两个端点各做一次矩阵投影；索引路径把这些投影挪到构建期（一次），查询期
  // 不再投影任何东西。
  const matrix = [
    0.0009, 0, 0, 0, 0, 0, 0.0012, 0, 0, 0, 0, 0.04, 0.35, 0.62, 0.6, 22,
  ]
  const screenProject: ScreenProject = (point) => {
    const x = point[0] ?? 0
    const y = point[1] ?? 0
    const z = point[2] ?? 0
    const w = (matrix[12] ?? 0) * x + (matrix[13] ?? 0) * y + (matrix[14] ?? 0) * z + (matrix[15] ?? 0)
    if (!(Math.abs(w) > 1e-12)) return undefined
    const sx =
      ((matrix[0] ?? 0) * x + (matrix[1] ?? 0) * y + (matrix[2] ?? 0) * z + (matrix[3] ?? 0)) / w
    const sy =
      ((matrix[4] ?? 0) * x + (matrix[5] ?? 0) * y + (matrix[6] ?? 0) * z + (matrix[7] ?? 0)) / w
    const sz =
      ((matrix[8] ?? 0) * x + (matrix[9] ?? 0) * y + (matrix[10] ?? 0) * z + (matrix[11] ?? 0)) / w
    return [sx * 1200 + 600, sy * 900 + 450, sz]
  }
  const random = makeRandom(777)
  const queries: number[][] = []
  for (let index = 0; index < 1000; index += 1) {
    queries.push([random() * 1100, random() * 950, 2 + random() * 10])
  }

  const buildStarted = performance.now()
  const index = buildScreenSegmentIndex(segments, screenProject)
  const buildMs = performance.now() - buildStarted

  // 预热：让 V8 编译两条路径，避免把首次 JIT 算进比值。
  for (let warm = 0; warm < 5; warm += 1) {
    const query = queries[warm]
    if (query === undefined) continue
    index.nearest([query[0] ?? 0, query[1] ?? 0], query[2] ?? 0)
    bruteForceNearest(
      segments,
      screenProject,
      [query[0] ?? 0, query[1] ?? 0],
      query[2] ?? 0,
      'segment',
    )
  }

  /**
   * 计时取**三轮最小值**：单次 `performance.now()` 差值会被 GC、CPU 调度、
   * 共享机器负载污染（这条断言曾在同一台机器上 600× / 300× 各出现一次）。
   * 最小值是对"这条路径本身有多快"更稳的估计，不是放宽判据。
   */
  const indexNearest = (query: readonly number[]): unknown =>
    index.nearest([query[0] ?? 0, query[1] ?? 0], query[2] ?? 0)
  const bruteNearest = (query: readonly number[]): unknown =>
    bruteForceNearest(segments, screenProject, [query[0] ?? 0, query[1] ?? 0], query[2] ?? 0, 'segment')
  const measure = (fn: (query: readonly number[]) => unknown): { ms: number; hits: number } => {
    let best = Number.POSITIVE_INFINITY
    let hits = 0
    for (let run = 0; run < 3; run += 1) {
      let count = 0
      const started = performance.now()
      for (const query of queries) if (fn(query) !== null) count += 1
      const elapsed = performance.now() - started
      if (elapsed < best) best = elapsed
      hits = count
    }
    return { ms: best, hits }
  }
  const indexRun = measure(indexNearest)
  const bruteRun = measure(bruteNearest)
  assert.equal(indexRun.hits, bruteRun.hits, '索引命中的查询数必须与暴力一致')
  assert.ok(bruteRun.ms > 0 && indexRun.ms > 0, '计时必须为正，否则比值无意义')
  const ratio = bruteRun.ms / indexRun.ms
  /**
   * 阈值取 100×（实测 477–2569×；477× 出现在机器 loadavg≈18 时）。
   *
   * 判据目的：证明索引把 O(n) 变成亚线性；若退化成全量扫描，比值会落到 1×
   * 量级。100× 仍能抓住这种退化，同时对负载抖动留 4.7× 余量。
   */
  assert.ok(
    ratio >= 100,
    `查询加速比 ${ratio.toFixed(1)}×（索引 ${indexRun.ms.toFixed(2)} ms / 暴力 ${bruteRun.ms.toFixed(2)} ms，` +
      `构建 ${buildMs.toFixed(2)} ms）；要求 ≥ 100×（实测 477–2569×）`,
  )
})
