/**
 * 时程结果的**传输边界**测试（`/api/solve` 与 `/api/struct/state` 共用一份序列化器）。
 *
 * 钉住四个决策点：
 *
 *  1. **没有时程结果时字段整个消失**（缺省 ≠ 空对象 / 空数组）；
 *  2. **Float64Array → 普通数组**：JSON 往返后仍是数组，数值不变；
 *  3. **体积保护**：`(steps + 1) × 总自由度` 超过上限时只给峰值 + `truncated` + 原因；
 *  4. **坏结果显式失败**：缺 peak、帧数 / 长度对不上、含非有限值都抛可操作错误，
 *     不拼一份"看起来能用"的错位历史。
 *
 * 体积上限通过 `options.maxScalars` 注入——否则测试要么真的造 2e6 个数（慢且吃内存），
 * 要么把默认上限改小（那会改变生产行为）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { TimeHistoryOutcome } from '@zhuoju36/bio-struct-analysis'
import type { AnalysisRun } from '@zhuoju36/bio-plugin-struct-workbench'

import { serializeAnalysisRun } from './struct-snapshot.ts'
import {
  TIME_HISTORY_MAX_SCALARS,
  findTimeHistory,
  serializeTimeHistory,
} from './time-history.ts'
import { portalFrameDocument, sampleRun } from './struct-wiring-test-helpers.ts'
import { solveRequest } from './solve.ts'
import { fakeAnalysisService } from './struct-wiring-test-helpers.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 3 步 × 4 个自由度：第 0 帧为 0，第 1 帧峰值 -1e-3，第 2 帧 2e-3（带符号）。 */
function sampleOutcome(overrides: Partial<TimeHistoryOutcome> = {}): TimeHistoryOutcome {
  const frames = [
    [0, 0, 0, 0],
    [0, -1e-3, 0, 0],
    [0, 2e-3, 0, 0],
    [0, 5e-4, 0, 0],
  ]
  return {
    dt: 0.25,
    steps: 3,
    times: [0, 0.25, 0.5, 0.75],
    displacements: frames.map((frame) => Float64Array.from(frame)),
    peak: [
      { dof: 0, value: 0, time: 0 },
      { dof: 1, value: 2e-3, time: 0.5 },
      { dof: 2, value: 0, time: 0 },
      { dof: 3, value: 0, time: 0 },
    ],
    ...overrides,
  }
}

/** 一次只带时程结果的运行（时程不按工况叠加：cases 里只有它）。 */
function timeHistoryRun(outcome: TimeHistoryOutcome = sampleOutcome()): AnalysisRun {
  return sampleRun({
    result: {
      cases: { 时程: { kind: 'time-history', timeHistory: outcome } },
      combinations: {},
      statuses: { 时程: 'finished' },
      problems: {},
      provenance: sampleRun().result.provenance,
    },
    caseName: '时程',
  })
}

/* ────────────────────── 序列化：形状与类型边界 ────────────────────── */

test('serializeTimeHistory：位移历史逐帧转普通数组（Float64Array 直接 stringify 会变对象）', () => {
  const serialized = serializeTimeHistory(findTimeHistory(timeHistoryRun().result))
  assert.ok(serialized)
  assert.equal(serialized.caseName, '时程')
  assert.equal(serialized.dt, 0.25)
  assert.equal(serialized.steps, 3)
  assert.equal(serialized.displacements?.length, 4, 'steps + 1 帧（含 t=0）')
  assert.deepEqual(serialized.displacements?.[1], [0, -1e-3, 0, 0])
  assert.deepEqual(serialized.peak.displacements, [0, 2e-3, 0, 0])
  // 反力历史当前内核不导出：缺省，而不是补一串 0。
  assert.equal('reactions' in serialized.peak, false)
  assert.equal(serialized.truncated, undefined)

  // 真正过一遍 JSON：类型数组在这里会变成 {"0":…}，这个断言是那条边界。
  const roundTrip: unknown = JSON.parse(JSON.stringify(serialized))
  assert.ok(Array.isArray((roundTrip as { displacements?: unknown }).displacements))
  assert.deepEqual(
    (roundTrip as { displacements: number[][] }).displacements[1],
    [0, -1e-3, 0, 0],
    'JSON 往返后数值与形状都不变',
  )
})

test('serializeTimeHistory：没有时程结果 → undefined（调用方让键整个消失）', () => {
  assert.equal(findTimeHistory(sampleRun().result), undefined)
  assert.equal(serializeTimeHistory(undefined), undefined)

  const serialized = serializeAnalysisRun(sampleRun())
  assert.equal('timeHistory' in serialized.result, false, '静力结果里不出现 timeHistory')
})

test('serializeAnalysisRun：时程结果进 result.timeHistory，客户端可 JSON 往返', () => {
  const run = timeHistoryRun()
  const serialized = serializeAnalysisRun(run)
  const timeHistory = serialized.result.timeHistory
  assert.ok(timeHistory, '快照必须带 timeHistory')
  assert.equal(timeHistory.caseName, '时程')
  assert.equal(timeHistory.displacements?.[2]?.[1], 2e-3)
  const roundTrip = JSON.parse(JSON.stringify(serialized)) as typeof serialized
  assert.deepEqual(roundTrip.result.timeHistory?.peak.displacements, [0, 2e-3, 0, 0])
})

/* ────────────────────────────── 体积保护 ────────────────────────────── */

test('serializeTimeHistory：标量数超过上限 → 只给峰值 + truncated + 原因（不打爆浏览器）', () => {
  const serialized = serializeTimeHistory(findTimeHistory(timeHistoryRun().result), {
    maxScalars: 10,
  })
  assert.ok(serialized)
  assert.equal(serialized.truncated, true)
  assert.equal('displacements' in serialized, false, '超限时不下发整条历史')
  assert.deepEqual(serialized.peak.displacements, [0, 2e-3, 0, 0], '峰值摘要必须保留')
  assert.match(serialized.truncatedReason ?? '', /4 帧 × 4 自由度 = 16 个数/)
  assert.match(serialized.truncatedReason ?? '', /上限 10/)
  assert.match(serialized.truncatedReason ?? '', /工具表|后处理/)
})

test('serializeTimeHistory：正好等于上限仍下发（阈值判定是">"不是">="）', () => {
  const serialized = serializeTimeHistory(findTimeHistory(timeHistoryRun().result), {
    maxScalars: 16,
  })
  assert.equal(serialized?.truncated, undefined)
  assert.equal(serialized?.displacements?.length, 4)
  assert.equal(TIME_HISTORY_MAX_SCALARS, 2_000_000)
})

/* ──────────────────────── 坏结果：显式失败 ──────────────────────── */

test('serializeTimeHistory：dt / steps 非法 → 显式失败（不序列化一份无法解释的时间轴）', () => {
  assert.throws(
    () => serializeTimeHistory({ caseName: '时程', outcome: sampleOutcome({ dt: 0 }) }),
    /dt=0 非法/,
  )
  assert.throws(
    () => serializeTimeHistory({ caseName: '时程', outcome: sampleOutcome({ steps: 0 }) }),
    /steps=0 非法/,
  )
})

test('serializeTimeHistory：peak 缺失 / dof 与下标不一致 / 峰值非有限 → 显式失败', () => {
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: {
          ...sampleOutcome(),
          peak: undefined as unknown as TimeHistoryOutcome['peak'],
        },
      }),
    /缺少 peak/,
  )
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: {
          ...sampleOutcome(),
          peak: [{ dof: 2, value: 0, time: 0 }],
        },
      }),
    /dof=2 与下标不一致/,
  )
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: {
          ...sampleOutcome(),
          peak: [{ dof: 0, value: Number.NaN, time: 0 }],
        },
      }),
    /不是有限数/,
  )
})

test('serializeTimeHistory：帧数 / 每帧长度与 steps、峰值对不上 → 显式失败（错位历史比缺历史更危险）', () => {
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: { ...sampleOutcome(), displacements: sampleOutcome().displacements.slice(0, 3) },
      }),
    /帧数 3 与 steps=3 不符/,
  )
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: {
          ...sampleOutcome(),
          displacements: [
            Float64Array.from([0, 0]),
            Float64Array.from([0, 0]),
            Float64Array.from([0, 0]),
            Float64Array.from([0, 0]),
          ],
        },
      }),
    /长度 2 与峰值摘要的 4 个自由度不符/,
  )
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '时程',
        outcome: {
          ...sampleOutcome(),
          displacements: [
            Float64Array.from([0, 0, 0, 0]),
            Float64Array.from([0, Number.NaN, 0, 0]),
            Float64Array.from([0, 0, 0, 0]),
            Float64Array.from([0, 0, 0, 0]),
          ],
        },
      }),
    /不是有限数值数组/,
  )
})

/* ───────────────────── /api/solve：同名字段 ───────────────────── */

test('solveRequest：时程结果写进响应 timeHistory（与快照同一份序列化器）', async () => {
  const run = timeHistoryRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => run,
    document: () => portalFrameDocument(),
  })
  const response = await solveRequest(service, { document: portalFrameDocument() })
  assert.ok(response.timeHistory, '／api/solve 必须带 timeHistory')
  assert.equal(response.timeHistory.caseName, '时程')
  assert.equal(response.timeHistory.displacements?.length, 4)
  assert.deepEqual(response.timeHistory.peak.displacements, [0, 2e-3, 0, 0])
  // 时程不按工况叠加：cases 为空是正常状态。
  assert.deepEqual(response.cases, [])
})
