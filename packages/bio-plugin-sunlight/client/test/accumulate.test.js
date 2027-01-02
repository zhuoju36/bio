/**
 * 逐点累计日照（`client/analysis/accumulate.js` + `sun-samples.js`）的
 * **解析对照**测试（M2 的核心验收，ADR-0064）。
 *
 * 三个解析算例（几何/时间都手工可推）：
 *
 * 1. **无遮挡水平面**：采样点在地面 z=0 上，时间窗 8:00–16:00、步长 10 min、
 *    北京冬至。日出 07:32:30、日落 16:52:35 完整覆盖窗口 → 每个点
 *    **480 分钟**（48 个时刻 × 10 min）。
 * 2. **顶上有平板**：同一批点上方 1 m 处一块水平三角形平板 → 所有向太阳的
 *    射线都先撞平板 → **0 分钟**。
 * 3. **正交立面遮挡**：南向立面（y=0 平面）上的点，东侧 2 m 处一道与立面
 *    正交的垂直墙。北京冬至的正午（太阳正南）在**当地 12:12:33**；正午前
 *    太阳偏东（方位角 < 180°），射线朝东撞墙 → 被挡；正午后太阳偏西 →
 *    射线朝西 → 不被挡。于是有效日照 ≈ 窗口的一半：
 *
 *    ```text
 *    连续解析值 = 16:00 − 12:12:33 = 227.45 min（窗口的 47.4%）
 *    离散步长 10 min：8:00…12:10 共 26 个时刻被挡
 *    离散期望  = (48 − 26) × 10 = 220 min
 *      └ 与连续值差 7.45 min（< 半个步长 × 2），与"一半"240 min 差 20 min
 *    断言容差：实测必须等于离散期望（±0 容许；几何是确定的），
 *              同时与连续值差 ≤ 1 个步长（10 min）。
 *    ```
 *
 * 另外钉住：
 *  - 太阳高度 ≤ 0 的时刻记 0（窗口 6:00–8:00 只有 7:40/7:50 两个时刻在地平线上
 *    → 20 分钟）；
 *  - 步长变化时结果按步长粒度变化：同一遮挡用 10 min 得 220、30 min 得 210，
 *    差 10 min（= 1 个步长，容差 ≥ 半个步长）；
 *  - `occluder: null` 与空 BVH 等价；
 *  - 太阳方向向量口径 = `solarPosition` + `directionFromAltAz`（float32 精度）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildTriangleBvh } from '@building-in-one/bio-solar'
import {
  accumulateSunlightMinutes,
  computeSunlightStats,
  countAboveHorizon,
  DEFAULT_SUNLIGHT_EPSILON,
} from '@building-in-one/bio-solar'
import {
  SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES,
  SUNLIGHT_STEP_CHOICES,
  defaultWindowForDay,
  sunVectorsForWindow,
  windowTimeCount,
} from '@building-in-one/bio-solar'
import { normalizeDegrees, solarPosition } from '@building-in-one/bio-solar'
import { directionFromAltAz } from '@building-in-one/bio-solar'

/** 北京（东八区）。 */
const BEIJING = Object.freeze({
  latitude: 39.9,
  longitude: 116.4,
  trueNorthDeg: 0,
  timeZoneOffsetMinutes: 480,
})

/** 2024 冬至日：日出 07:32:30 / 日落 16:52:35 / 正午（当地）12:12:33。 */
const WINTER_SOLSTICE = Object.freeze({ year: 2024, month: 12, day: 21 })

/** 时间窗 → 太阳方向（与面板走的同一条函数）。 */
function sunFor(startMinutes, endMinutes, stepMinutes) {
  return sunVectorsForWindow({
    ...BEIJING,
    ...WINTER_SOLSTICE,
    startMinutes,
    endMinutes,
    stepMinutes,
  })
}

/** 网格构造小工具：positions 用 world 坐标，indices 两个三角形拼矩形。 */
function quadMesh(bodyId, corners) {
  const [a, b, c, d] = corners
  return {
    bodyId,
    positions: new Float32Array([...a, ...b, ...c, ...d]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
}

/** 水平地面（z = z0），覆盖 [-half, half]²。 */
function floorMesh(z0 = 0, half = 1000) {
  return quadMesh('floor', [
    [-half, -half, z0],
    [half, -half, z0],
    [half, half, z0],
    [-half, half, z0],
  ])
}

/** 水平平板（z = z0），覆盖 [-half, half]²（顶板遮挡）。 */
function slabMesh(z0, half = 1000) {
  return quadMesh('slab', [
    [-half, -half, z0],
    [half, -half, z0],
    [half, half, z0],
    [-half, half, z0],
  ])
}

/** 垂直立面：y = 0 平面，x ∈ [-half, half]，z ∈ [0, height]（南向）。 */
function facadeMesh(half = 1000, height = 1000) {
  return quadMesh('facade', [
    [-half, 0, 0],
    [half, 0, 0],
    [half, 0, height],
    [-half, 0, height],
  ])
}

/** 垂直东墙：x = x0 平面，y ∈ [yMin, yMax]，z ∈ [0, height]。 */
function eastWallMesh(x0 = 2, yMin = -1000, yMax = 0, height = 1000) {
  return quadMesh('east-wall', [
    [x0, yMin, 0],
    [x0, yMax, 0],
    [x0, yMax, height],
    [x0, yMin, height],
  ])
}

/** 当地分钟（含秒的小数），用于从 `solarPosition().solarNoon` 推导解析值。 */
function localMinutesOf(utcMs) {
  const shifted = new Date(utcMs + BEIJING.timeZoneOffsetMinutes * 60000)
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes() + shifted.getUTCSeconds() / 60
}

test('时间窗口径：48 个时刻 = 480 分钟（8:00–16:00、步长 10，首尾不含 16:00）', () => {
  const sun = sunFor(480, 960, 10)
  assert.equal(sun.count, 48)
  assert.equal(sun.windowMinutes, 480)
  assert.equal(sun.stepMinutes, 10)
  assert.equal(sun.aboveHorizonCount, 48)
  // 第一个/最后一个时刻：08:00 / 15:50，不是 16:00。
  const first = new Date(sun.instants[0] + BEIJING.timeZoneOffsetMinutes * 60000)
  const last = new Date(
    sun.instants[sun.count - 1] + BEIJING.timeZoneOffsetMinutes * 60000,
  )
  assert.equal(first.getUTCHours(), 8)
  assert.equal(first.getUTCMinutes(), 0)
  assert.equal(last.getUTCHours(), 15)
  assert.equal(last.getUTCMinutes(), 50)
})

test('规范日默认窗口：大寒 8:00–16:00、冬至 9:00–15:00、其它 8:00–16:00', () => {
  assert.deepEqual(defaultWindowForDay(1, 20), {
    startMinutes: 480,
    endMinutes: 960,
    presetId: 'dahan',
  })
  assert.deepEqual(defaultWindowForDay(12, 21), {
    startMinutes: 540,
    endMinutes: 900,
    presetId: 'winter',
  })
  assert.deepEqual(defaultWindowForDay(6, 21), {
    startMinutes: 480,
    endMinutes: 960,
    presetId: null,
  })
  assert.deepEqual(SUNLIGHT_STEP_CHOICES, [1, 5, 10, 15, 30])
  assert.equal(SUNLIGHT_ANALYSIS_DEFAULT_MAX_SAMPLES, 20000)
  // 不整除 → 抛错，不静默取整。
  assert.throws(() => windowTimeCount(480, 960, 7), /整数倍/)
  assert.throws(() => windowTimeCount(960, 480, 10), /0 ≤ start < end/)
})

test('解析算例 1：无遮挡水平面 = 480 分钟（冬至、8:00–16:00、步长 10）', () => {
  const sun = sunFor(480, 960, 10)
  // 日出 7:32 / 日落 16:52 完整覆盖 8:00–16:00。
  const bvh = buildTriangleBvh([floorMesh(0)])
  const samples = new Float32Array([
    0, 0, 0,
    10, 10, 0,
    -5, 5, 0,
  ])
  const result = accumulateSunlightMinutes({
    samples,
    occluder: bvh,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutesPerSample), [480, 480, 480])
  const stats = result.stats
  assert.equal(stats.sampleCount, 3)
  assert.equal(stats.sunDirectionCount, 48)
  assert.equal(stats.aboveHorizonCount, 48)
  assert.equal(stats.windowMinutes, 480)
  assert.equal(stats.sampledMinutes, 480)
  assert.equal(stats.aboveHorizonMinutes, 480)
  assert.equal(stats.min, 480)
  assert.equal(stats.max, 480)
  assert.equal(stats.mean, 480)
  assert.equal(stats.fullSampleCount, 3)
  assert.equal(stats.zeroSampleCount, 0)
  assert.equal(stats.castRayCount, 3 * 48)
  assert.equal(stats.epsilon, DEFAULT_SUNLIGHT_EPSILON)
})

test('解析算例 2：顶上有 1 m 平板 → 0 分钟', () => {
  const sun = sunFor(480, 960, 10)
  const bvh = buildTriangleBvh([floorMesh(0), slabMesh(1)])
  const samples = new Float32Array([0, 0, 0, 10, 10, 0, -5, 5, 0])
  const result = accumulateSunlightMinutes({
    samples,
    occluder: bvh,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(result.minutesPerSample), [0, 0, 0])
  assert.equal(result.stats.min, 0)
  assert.equal(result.stats.max, 0)
  assert.equal(result.stats.mean, 0)
  assert.equal(result.stats.zeroSampleCount, 3)
  assert.equal(result.stats.fullSampleCount, 0)
})

test('解析算例 3：南向立面 + 东侧正交墙 → 正午前被挡，有效时长 = 220 分钟', () => {
  const sun = sunFor(480, 960, 10)
  const bvh = buildTriangleBvh([facadeMesh(), eastWallMesh(2)])
  const samples = new Float32Array([
    0, 0, 5,
    1, 0, 5,
    -1, 0, 5,
  ])
  const result = accumulateSunlightMinutes({
    samples,
    occluder: bvh,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  const actual = result.minutesPerSample[0]
  assert.equal(result.minutesPerSample[1], actual, '同一立面上的点结果应相同')
  assert.equal(result.minutesPerSample[2], actual)

  // ── 解析期望：正午（当地 12:12:33）之前的时刻朝东，射线撞东墙 ──────
  const noonPosition = solarPosition({
    ...BEIJING,
    ...WINTER_SOLSTICE,
    date: WINTER_SOLSTICE,
  })
  const noonLocalMinutes = localMinutesOf(noonPosition.solarNoon)
  assert.ok(
    noonLocalMinutes > 732 && noonLocalMinutes < 733,
    `冬至正午应在 12:12–12:13（实测 ${noonLocalMinutes}）`,
  )
  let blockedInstants = 0
  for (let index = 0; index < sun.count; index += 1) {
    if (480 + index * 10 < noonLocalMinutes) blockedInstants += 1
  }
  const discreteExpected = (sun.count - blockedInstants) * 10
  assert.equal(blockedInstants, 26, '8:00…12:10 共 26 个时刻在正午前')
  assert.equal(actual, discreteExpected, `实测 ${actual} 应等于离散期望 ${discreteExpected}`)
  assert.equal(actual, 220)

  // 与连续解析值的差不超过 1 个步长（离散化误差）。
  const continuousExpected = 960 - noonLocalMinutes
  assert.ok(
    Math.abs(actual - continuousExpected) <= 10,
    `离散步长误差：实测 ${actual} vs 连续 ${continuousExpected}`,
  )
  // "约为窗口一半"：220 与 240 差 20 min，容差取 1.5 个步长。
  assert.ok(Math.abs(actual - 240) <= 15 + 10, `实测 ${actual} 应约为窗口一半 240`)
})

test('太阳高度 ≤ 0 的时刻记 0：6:00–8:00 只有 7:40/7:50 两个时刻在地平线上', () => {
  const sun = sunFor(360, 480, 10)
  assert.equal(sun.count, 12)
  assert.equal(sun.aboveHorizonCount, 2, '冬至北京 6:00–8:00 只有 7:40、7:50 在地平线上')
  const bvh = buildTriangleBvh([floorMesh(0)])
  const result = accumulateSunlightMinutes({
    samples: new Float32Array([0, 0, 0]),
    occluder: bvh,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.equal(result.minutesPerSample[0], 20)
  assert.equal(result.stats.windowMinutes, 120)
  assert.equal(result.stats.aboveHorizonMinutes, 20)
  assert.equal(result.stats.castRayCount, 2, '地平线以下的时刻不发射射线')
  assert.equal(countAboveHorizon(sun.vectors), 2)
})

test('步长变化按步长粒度变化：10 min → 220、30 min → 210，差 ≤ 1 个步长', () => {
  const geometry = buildTriangleBvh([facadeMesh(), eastWallMesh(2)])
  const samples = new Float32Array([0, 0, 5])
  const noonPosition = solarPosition({
    ...BEIJING,
    ...WINTER_SOLSTICE,
    date: WINTER_SOLSTICE,
  })
  const noonLocalMinutes = localMinutesOf(noonPosition.solarNoon)
  const measured = {}
  for (const step of [10, 30]) {
    const sun = sunFor(480, 960, step)
    const result = accumulateSunlightMinutes({
      samples,
      occluder: geometry,
      sunVectors: sun.vectors,
      stepMinutes: step,
    })
    const value = result.minutesPerSample[0]
    assert.equal(value % step, 0, `结果 ${value} 必须是步长 ${step} 的整数倍`)
    let blocked = 0
    for (let index = 0; index < sun.count; index += 1) {
      if (480 + index * step < noonLocalMinutes) blocked += 1
    }
    assert.equal(
      value,
      (sun.count - blocked) * step,
      `步长 ${step} 的离散期望对不上`,
    )
    measured[step] = value
  }
  assert.equal(measured[10], 220)
  assert.equal(measured[30], 210)
  assert.ok(
    Math.abs(measured[10] - measured[30]) <= 30,
    '两种步长的差不应超过一个步长（粒度变化，不是语义差异）',
  )
  assert.ok(Math.abs(measured[10] - measured[30]) >= 1)
})

test('occluder: null 与空 BVH 等价；stats 对空采样点安全', () => {
  const sun = sunFor(540, 900, 10)
  const samples = new Float32Array([0, 0, 0, 1, 1, 0])
  const noOccluder = accumulateSunlightMinutes({
    samples,
    occluder: null,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  const emptyBvh = accumulateSunlightMinutes({
    samples,
    occluder: buildTriangleBvh([]),
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.deepEqual(Array.from(noOccluder.minutesPerSample), [360, 360])
  assert.deepEqual(
    Array.from(noOccluder.minutesPerSample),
    Array.from(emptyBvh.minutesPerSample),
  )

  const empty = accumulateSunlightMinutes({
    samples: new Float32Array(0),
    occluder: null,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.equal(empty.minutesPerSample.length, 0)
  assert.equal(empty.stats.sampleCount, 0)
  assert.equal(empty.stats.min, 0)
  assert.equal(empty.stats.max, 0)
  assert.equal(empty.stats.mean, 0)
  assert.equal(empty.stats.windowMinutes, 360)
})

test('太阳方向口径与 solarPosition 一致（float32 精度内）', () => {
  // 12:00 当地 → 窗口里唯一一个时刻。
  const sun = sunFor(720, 730, 10)
  assert.equal(sun.count, 1)
  const position = solarPosition({
    ...BEIJING,
    ...WINTER_SOLSTICE,
    date: { ...WINTER_SOLSTICE, hour: 12, minute: 0 },
  })
  const expected = directionFromAltAz(position.altitude, normalizeDegrees(position.azimuth))
  assert.ok(Math.abs(sun.vectors[0] - expected[0]) <= 1e-6)
  assert.ok(Math.abs(sun.vectors[1] - expected[1]) <= 1e-6)
  assert.ok(Math.abs(sun.vectors[2] - expected[2]) <= 1e-6)
  // z = sin(高度角)：accumulate 的"高度 ≤ 0"判定与天文算法严格同号。
  assert.ok(Math.abs(sun.vectors[2] - Math.sin((position.altitude * Math.PI) / 180)) <= 1e-6)
  assert.ok(sun.vectors[2] > 0)
})

test('输入校验：非法 samples / stepMinutes / epsilon / maxDistance 抛可读错误', () => {
  const sun = sunFor(540, 900, 10)
  assert.throws(
    () => accumulateSunlightMinutes({ samples: [0, 0], occluder: null, sunVectors: sun.vectors, stepMinutes: 10 }),
    /3 的倍数/,
  )
  assert.throws(
    () => accumulateSunlightMinutes({ samples: [0, 0, 0], occluder: null, sunVectors: [0, 0], stepMinutes: 10 }),
    /3 的倍数/,
  )
  assert.throws(
    () => accumulateSunlightMinutes({ samples: [0, 0, 0], occluder: null, sunVectors: sun.vectors, stepMinutes: 0 }),
    /stepMinutes/,
  )
  assert.throws(
    () =>
      accumulateSunlightMinutes({
        samples: [0, 0, 0],
        occluder: null,
        sunVectors: sun.vectors,
        stepMinutes: 10,
        epsilon: -1,
      }),
    /epsilon/,
  )
  assert.throws(
    () =>
      accumulateSunlightMinutes({
        samples: [0, 0, 0],
        occluder: null,
        sunVectors: sun.vectors,
        stepMinutes: 10,
        maxDistance: Number.NaN,
      }),
    /maxDistance/,
  )
  // computeSunlightStats 单独调用也可用（runner 分块合并复用）。
  const stats = computeSunlightStats(new Float32Array([0, 10]), {
    stepMinutes: 10,
    sunCount: 2,
    aboveHorizonCount: 1,
  })
  assert.equal(stats.min, 0)
  assert.equal(stats.max, 10)
  assert.equal(stats.mean, 5)
  assert.equal(stats.windowMinutes, 20)
})

/* ── M3：逐时刻命中序列（recordHits）───────────────────────────── */

test('recordHits：命中位数 × 步长 == 累计分钟数，且地平线以下时刻是 0', () => {
  const sun = sunFor(8 * 60, 16 * 60, 10)
  const samples = new Float32Array([0, 0, 0, 0, 5, 0])
  const withoutHits = accumulateSunlightMinutes({
    samples,
    occluder: null,
    sunVectors: sun.vectors,
    stepMinutes: 10,
  })
  assert.equal(withoutHits.hits, null, '不请求时不分配命中序列')

  const withHits = accumulateSunlightMinutes({
    samples,
    occluder: null,
    sunVectors: sun.vectors,
    stepMinutes: 10,
    recordHits: true,
  })
  assert.ok(withHits.hits instanceof Uint8Array)
  assert.equal(withHits.hits.length, 2 * sun.count)
  assert.deepEqual(Array.from(withHits.minutesPerSample), [480, 480])

  // 每一行的 1 的个数 × 步长 = 该点的累计分钟数（两条口径互相对得上）。
  for (let sample = 0; sample < 2; sample += 1) {
    let ones = 0
    for (let sunIndex = 0; sunIndex < sun.count; sunIndex += 1) {
      const value = withHits.hits[sample * sun.count + sunIndex]
      assert.ok(value === 0 || value === 1)
      ones += value
    }
    assert.equal(ones * 10, withHits.minutesPerSample[sample])
  }

  // 地平线以下时刻的命中位必须是 0（不能被当成"有日照"连成一段）。
  // 窗口 6:00–7:00 全部在地平线以下（北京冬至日出 07:32）。
  const earlySun = sunFor(6 * 60, 7 * 60, 10)
  assert.equal(earlySun.aboveHorizonCount, 0)
  const early = accumulateSunlightMinutes({
    samples: new Float32Array([0, 0, 0]),
    occluder: null,
    sunVectors: earlySun.vectors,
    stepMinutes: 10,
    recordHits: true,
  })
  assert.deepEqual(Array.from(early.minutesPerSample), [0])
  assert.deepEqual(Array.from(early.hits), new Array(earlySun.count).fill(0))
})

test('recordHits：有遮挡时命中位与分钟数同源（顶板下全 0）', async () => {
  const sun = sunFor(8 * 60, 16 * 60, 10)
  // 用足够大的顶板（half=1000）：窗口末端的太阳几乎贴地平线，窄板会"漏"过去。
  const occluder = buildTriangleBvh([slabMesh(1)])
  const result = accumulateSunlightMinutes({
    samples: new Float32Array([0, 0, 0]),
    occluder,
    sunVectors: sun.vectors,
    stepMinutes: 10,
    recordHits: true,
  })
  assert.deepEqual(Array.from(result.minutesPerSample), [0])
  assert.deepEqual(Array.from(result.hits), new Array(sun.count).fill(0))
})
