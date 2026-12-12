/**
 * 逐采样点累计日照时长（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M2）。
 *
 * 纯计算：不碰 DOM、不 import three、不读时钟。输入是采样点、遮挡 BVH、
 * **主线程算好的太阳方向序列**与步长；输出每个采样点的有效日照分钟数。
 *
 * ## 为什么太阳方向由主线程给
 *
 * 太阳位置是天文算法（`solar-position.js` + `sun-path.js`），一次分析只需要
 * 几十/几百个时刻，算一次就够；worker 里再算一遍既浪费又会让"界面上的太阳
 * 方向"和"分析用的太阳方向"出现两套口径。所以口径是：
 *
 * ```text
 * 主线程：window → [t0, t1, …] → 单位方向向量（世界坐标、Z 向上、朝向太阳）
 * worker/inline：方向向量 × 采样点 × 遮挡 BVH → 分钟数
 * ```
 *
 * ## 时间口径（与 M1 太阳光一致）
 *
 * - 时间窗 `[startMinutes, endMinutes)`（当地分钟，0–1440），按 `stepMinutes`
 *   取**离散时刻**：`t_i = start + i·step`，`i = 0 … count−1`，
 *   `count = (end − start) / step`（必须整除）。
 * - 每个时刻代表 `stepMinutes` 分钟；因此"窗口 8:00–16:00、步长 10min"是
 *   **48 个时刻 × 10 = 480 分钟**，正好等于窗口长度（不会因为"两端都算"
 *   多出 10 分钟）。这也让"无遮挡 = 480 分钟"成为可断言的解析结果。
 * - 太阳高度 ≤ 0 的时刻**记 0 分钟**（不计入有效时长）。方向向量是单位
 *   向量且世界 Z 向上，所以 `direction[2] = sin(高度角)`；判定就是
 *   `direction[2] > 0`，与 `solar-position.js` 的符号严格一致，不需要再
 *   反算一次 `asin`。
 * - 时间单位是**分钟**；不对 `lengthUnit` 做任何换算（与快照同单位）。
 *
 * ## 射线口径
 *
 * 每个采样点 × 每个有效时刻发射一条"向太阳"的射线：
 *
 * ```text
 * origin = sample + epsilon · dir        // 沿射线方向偏移，避开自身所在三角形
 * dir    = 单位太阳方向
 * hit    = BVH.firstHitDistance(origin, dir, maxDistance)
 * 无命中 → 该时刻计 stepMinutes；命中 → 0
 * ```
 *
 * - `epsilon` 默认 **1e-6 世界单位**（mm 场景下 1 nm，m 场景下 1 µm）：
 *   顶点恰好落在三角形上，不偏移时 Möller–Trumbore 会以浮点误差给出
 *   `t≈0` 的"自遮挡"；沿射线方向偏移保证自身三角形在射线**后方**；
 * - `maxDistance` 默认 `Infinity`（太阳在无穷远，只问"这条线上有没有遮挡"）；
 *   传入有限值时距离超过它的遮挡物不算遮挡（调试/局部分析用）；
 * - 遮挡只由 BVH 决定，不看采样点的法线：**背面命中也算遮挡**（遮挡体
 *   是封闭体块，双面求交更保守）；法线留给 M3 的"朝向过滤"。
 *
 * ## 逐时刻命中序列（M3 的 `recordHits`）
 *
 * `recordHits: true` 时额外返回 `hits`：长度 `sampleCount × sunCount` 的
 * `Uint8Array`（行优先，1 = 该时刻有日照）。它是**连续日照**判定的唯一
 * 合法输入（见 `standards.js` 的 `maxContinuousMinutes`）：累计分钟数会丢掉
 * "哪几分钟"的信息——`[1,1,0,1,1,1]` 与 `[1,0,1,1,0,1]` 累计都是 4 步，
 * 最长连续段却分别是 3 与 2，用累计值永远反推不出来。
 *
 * 默认**不记录**：序列大小是 采样点 × 时刻（2 万点 × 48 时刻 = 960 KB），
 * 面板只在"点 × 时刻 ≤ 400 万"时才要（`analysis-session.js` 的
 * `SUNLIGHT_MAX_HIT_SERIES_CELLS`），超过就只给累计值并在界面写明。
 * 地平线以下的时刻不发射射线、命中位保持 0：它们天然打断连续段。
 *
 * ## 与 runner 的关系
 *
 * 本函数是**同步、单块**的；worker 与 inline 都按采样点分块调用它
 * （每块独立，结果按块拼接，和一次算完完全一致）。进度/取消在 `runner.js`。
 */

import { intersectRay } from './bvh.js'

const F32 = Float32Array
const F64 = Float64Array

/** 默认自遮挡偏移（世界单位；与快照 lengthUnit 同单位）。 */
export const DEFAULT_SUNLIGHT_EPSILON = 1e-6

function toFloat32(values, name) {
  if (values === null || values === undefined) {
    throw new TypeError(`${name} 不能为空。`)
  }
  if (values instanceof F32) return values
  if (typeof values.length !== 'number') {
    throw new TypeError(`${name} 必须是可索引的数值序列（Float32Array/数组）。`)
  }
  const out = new F32(values.length)
  for (let index = 0; index < values.length; index += 1) out[index] = values[index]
  return out
}

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

/** 太阳方向序列里 `z > 0`（高度角 > 0）的时刻数。 */
export function countAboveHorizon(sunVectors) {
  const vectors = sunVectors instanceof F32 ? sunVectors : toFloat32(sunVectors, 'sunVectors')
  let count = 0
  for (let offset = 2; offset < vectors.length; offset += 3) {
    if (vectors[offset] > 0) count += 1
  }
  return count
}

/**
 * 由逐点分钟数算统计量（runner 分块合并后复用，避免两套口径）。
 *
 * @param {Float32Array} minutesPerSample
 * @param {{
 *   stepMinutes:number, sunCount:number, aboveHorizonCount:number,
 *   epsilon?:number, castRayCount?:number,
 * }} context
 */
export function computeSunlightStats(minutesPerSample, context) {
  const minutes = minutesPerSample instanceof F32
    ? minutesPerSample
    : toFloat32(minutesPerSample, 'minutesPerSample')
  const stepMinutes = assertFiniteNumber(context?.stepMinutes, 'stepMinutes')
  const sunCount = assertFiniteNumber(context?.sunCount, 'sunCount')
  const aboveHorizonCount = assertFiniteNumber(
    context?.aboveHorizonCount,
    'aboveHorizonCount',
  )
  const sampleCount = minutes.length
  const windowMinutes = sunCount * stepMinutes
  const aboveHorizonMinutes = aboveHorizonCount * stepMinutes

  let min = Infinity
  let max = -Infinity
  let sum = 0
  let zeroSampleCount = 0
  let fullSampleCount = 0
  for (let index = 0; index < sampleCount; index += 1) {
    const value = minutes[index]
    if (value < min) min = value
    if (value > max) max = value
    sum += value
    if (value === 0) zeroSampleCount += 1
    if (value === windowMinutes) fullSampleCount += 1
  }
  const hasSamples = sampleCount > 0
  return {
    sampleCount,
    sunDirectionCount: sunCount,
    aboveHorizonCount,
    stepMinutes,
    /** 时间窗代表的分钟数（= sunDirectionCount × stepMinutes）。 */
    windowMinutes,
    /** 别名：界面上的"采样时长"。与 windowMinutes 同值，保留语义名。 */
    sampledMinutes: windowMinutes,
    /** 太阳在地平线以上的分钟数上限（任何采样点都不可能超过它）。 */
    aboveHorizonMinutes,
    min: hasSamples ? min : 0,
    max: hasSamples ? max : 0,
    mean: hasSamples ? sum / sampleCount : 0,
    zeroSampleCount,
    fullSampleCount,
    /** 本块实际发射的射线数（地平线以下时刻不发射）。 */
    castRayCount: context?.castRayCount === undefined
      ? sampleCount * aboveHorizonCount
      : context.castRayCount,
    epsilon: context?.epsilon === undefined ? DEFAULT_SUNLIGHT_EPSILON : context.epsilon,
  }
}

/**
 * 累计逐采样点日照分钟数。
 *
 * @param {{
 *   samples: Float32Array | number[] | {positions?: Float32Array | number[]},
 *   occluder: ReturnType<typeof import('./bvh.js').buildTriangleBvh> | null,
 *   sunVectors: Float32Array | number[],
 *   stepMinutes: number,
 *   epsilon?: number,
 *   maxDistance?: number,
 *   recordHits?: boolean,
 * }} input
 * @returns {{
 *   minutesPerSample: Float32Array,
 *   hits: Uint8Array|null,
 *   stats: ReturnType<typeof computeSunlightStats>,
 * }}
 */
export function accumulateSunlightMinutes(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('accumulateSunlightMinutes 需要一个对象参数。')
  }
  const rawSamples = input.samples
  const sampleValues =
    rawSamples !== null &&
    typeof rawSamples === 'object' &&
    !(rawSamples instanceof F32) &&
    typeof rawSamples.length !== 'number' &&
    rawSamples.positions !== undefined
      ? rawSamples.positions
      : rawSamples
  const positions = toFloat32(sampleValues, 'samples')
  if (positions.length % 3 !== 0) {
    throw new RangeError(`samples 长度必须是 3 的倍数（收到 ${positions.length}）。`)
  }
  const sunVectors = toFloat32(input.sunVectors, 'sunVectors')
  if (sunVectors.length % 3 !== 0) {
    throw new RangeError(`sunVectors 长度必须是 3 的倍数（收到 ${sunVectors.length}）。`)
  }
  const stepMinutes = assertFiniteNumber(input.stepMinutes, 'stepMinutes')
  if (!(stepMinutes > 0)) throw new RangeError(`stepMinutes 必须 > 0（收到 ${stepMinutes}）。`)
  const epsilon =
    input.epsilon === undefined
      ? DEFAULT_SUNLIGHT_EPSILON
      : assertFiniteNumber(input.epsilon, 'epsilon')
  if (epsilon < 0) throw new RangeError(`epsilon 必须 ≥ 0（收到 ${epsilon}）。`)
  const maxDistance = input.maxDistance === undefined ? Infinity : input.maxDistance
  if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
    throw new RangeError(`maxDistance 必须是 ≥ 0 的数（收到 ${String(maxDistance)}）。`)
  }

  const occluder = input.occluder ?? null
  if (occluder !== null) {
    if (typeof occluder !== 'object' || !(occluder.triangles !== undefined)) {
      throw new TypeError('occluder 必须是 buildTriangleBvh() 的返回值（或 null 表示无遮挡）。')
    }
  }

  const sampleCount = positions.length / 3
  const sunCount = sunVectors.length / 3
  const minutesPerSample = new F32(sampleCount)
  /**
   * 可选：长度 sampleCount × sunCount 的逐时刻命中位。M3 的连续日照判定要它；
   * 不给就只算累计值（默认，省内存）。
   */
  const hits = input.recordHits === true ? new Uint8Array(sampleCount * sunCount) : null
  const scratch = new F64(2)
  let aboveHorizonCount = 0
  for (let sun = 0; sun < sunCount; sun += 1) {
    if (sunVectors[sun * 3 + 2] > 0) aboveHorizonCount += 1
  }
  let castRayCount = 0

  for (let sample = 0; sample < sampleCount; sample += 1) {
    const base = sample * 3
    const px = positions[base]
    const py = positions[base + 1]
    const pz = positions[base + 2]
    const hitRow = hits === null ? -1 : sample * sunCount
    let minutes = 0
    for (let sun = 0; sun < sunCount; sun += 1) {
      const vector = sun * 3
      const dz = sunVectors[vector + 2]
      // 高度角 ≤ 0（或 NaN）的时刻不计入有效时长，也不发射射线。
      if (!(dz > 0)) continue
      const dx = sunVectors[vector]
      const dy = sunVectors[vector + 1]
      castRayCount += 1
      if (occluder === null) {
        minutes += stepMinutes
        if (hitRow >= 0) hits[hitRow + sun] = 1
        continue
      }
      const distance = intersectRay(
        occluder,
        px + epsilon * dx,
        py + epsilon * dy,
        pz + epsilon * dz,
        dx,
        dy,
        dz,
        maxDistance,
        0,
        scratch,
      )
      if (distance === Infinity) {
        minutes += stepMinutes
        if (hitRow >= 0) hits[hitRow + sun] = 1
      }
    }
    minutesPerSample[sample] = minutes
  }

  return {
    minutesPerSample,
    hits,
    stats: computeSunlightStats(minutesPerSample, {
      stepMinutes,
      sunCount,
      aboveHorizonCount,
      epsilon,
      castRayCount,
    }),
  }
}
