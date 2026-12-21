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

import type { TimeHistoryOutcome } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { serializeAnalysisRun } from './struct-snapshot.ts'
import type { SerializedCaseOutcome } from './serialized-result.ts'
import {
  TIME_HISTORY_MAX_SCALARS,
  findTimeHistories,
  serializeTimeHistory,
  serializeTimeHistories,
} from './time-history.ts'
import { portalFrameDocument, sampleRun } from './struct-wiring-test-helpers.ts'
import { solveRequest } from './solve.ts'
import { fakeAnalysisService } from './struct-wiring-test-helpers.ts'

type TimeHistoryCase = Extract<SerializedCaseOutcome, { readonly kind: 'time-history' }>

function timeHistoryCaseOf(
  cases: Readonly<Record<string, SerializedCaseOutcome>>,
  name: string,
): TimeHistoryCase {
  const entry = cases[name]
  assert.ok(entry !== undefined, `结果里没有工况「${name}」`)
  assert.equal(entry.kind, 'time-history', `工况「${name}」不是时程结果`)
  return entry as TimeHistoryCase
}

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

/**
 * 两条时程工况（P47：第二条不能消失）。
 *
 * 用**不同幅值**造差异：只看"有两个键"不够，第二条若被第一条覆盖，
 * 键数仍是 1；两条峰值都断言才能钉住"内容各不相同"。
 */
function twoTimeHistoryRun(): AnalysisRun {
  const doubled = sampleOutcome({
    displacements: sampleOutcome().displacements?.map((frame) =>
      Float64Array.from(Array.from(frame, (value) => value * 2)),
    ),
    peak: [
      { dof: 0, value: 0, time: 0 },
      { dof: 1, value: 4e-3, time: 0.5 },
      { dof: 2, value: 0, time: 0 },
      { dof: 3, value: 0, time: 0 },
    ],
  })
  return sampleRun({
    result: {
      cases: {
        恒载: {
          kind: 'static',
          result: {
            displacements: Float64Array.from([0, 0, 0, 0]),
            reactions: Float64Array.from([0, 0, 0, 0]),
          },
        },
        '时程-A': { kind: 'time-history', timeHistory: sampleOutcome() },
        '时程-B': { kind: 'time-history', timeHistory: doubled },
      },
      combinations: {},
      statuses: { 恒载: 'finished', '时程-A': 'finished', '时程-B': 'finished' },
      problems: {},
      provenance: sampleRun().result.provenance,
    },
  }) as AnalysisRun
}

/* ────────────────────── 序列化：形状与类型边界 ────────────────────── */

test('serializeTimeHistory：位移历史逐帧转普通数组（Float64Array 直接 stringify 会变对象）', () => {
  const serialized = serializeTimeHistory(findTimeHistories(timeHistoryRun().result)[0])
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

test('serializeTimeHistories：没有时程结果 → undefined（调用方让键整个消失）', () => {
  assert.deepEqual(findTimeHistories(sampleRun().result), [])
  assert.equal(serializeTimeHistory(undefined), undefined)
  assert.equal(serializeTimeHistories(sampleRun().result), undefined)

  const serialized = serializeAnalysisRun(sampleRun())
  assert.equal('timeHistories' in serialized.result, false, '静力结果里不出现 timeHistories')
  // 写侧不再产出旧单条字段：两份数据同时存在时无法判断哪份该信。
  assert.equal('timeHistory' in serialized.result, false, '写侧不再输出旧 timeHistory')
})

test('serializeTimeHistories：一条时程工况 → 单键，键 = 工况名', () => {
  const serialized = serializeTimeHistories(timeHistoryRun().result)
  assert.ok(serialized)
  assert.deepEqual(Object.keys(serialized), ['时程'])
  assert.equal(serialized['时程']?.peak.displacements[1], 2e-3)
})

test('serializeTimeHistories：两条时程工况 → 两个键，内容各不相同（第二条不能被第一条覆盖）', () => {
  const run = twoTimeHistoryRun()
  const found = findTimeHistories(run.result)
  assert.deepEqual(
    found.map((item) => item.caseName),
    ['时程-A', '时程-B'],
    '按 cases 键序返回全部时程结果',
  )
  const serialized = serializeTimeHistories(run.result)
  assert.ok(serialized)
  assert.deepEqual(Object.keys(serialized).sort(), ['时程-A', '时程-B'])
  assert.equal(serialized['时程-A']?.peak.displacements[1], 2e-3)
  assert.equal(serialized['时程-B']?.peak.displacements[1], 4e-3, '第二条幅值必须是自己的 2 倍')
  assert.equal(serialized['时程-A']?.caseName, '时程-A')
  assert.equal(serialized['时程-B']?.caseName, '时程-B')
  // 静态工况不混进时程表：表里只有时程结果。
  assert.equal('恒载' in serialized, false)
})

test('serializeAnalysisRun：时程结果进 result.cases（每工况判别联合），客户端可 JSON 往返', () => {
  const run = timeHistoryRun()
  const serialized = serializeAnalysisRun(run)
  const entry = timeHistoryCaseOf(serialized.result.cases, '时程')
  assert.equal(entry.timeHistory.caseName, '时程')
  assert.equal(entry.timeHistory.displacements?.[2]?.[1], 2e-3)
  assert.equal('timeHistories' in serialized.result, false, '写侧不再输出旁路表')
  const roundTrip = JSON.parse(JSON.stringify(serialized)) as typeof serialized
  const roundTripEntry = timeHistoryCaseOf(roundTrip.result.cases, '时程')
  assert.deepEqual(roundTripEntry.timeHistory.peak.displacements, [0, 2e-3, 0, 0])
})

test('serializeAnalysisRun：两条时程工况在快照里都保留（刷新页面不依赖重算）', () => {
  const serialized = serializeAnalysisRun(twoTimeHistoryRun())
  assert.deepEqual(Object.keys(serialized.result.cases).sort(), ['恒载', '时程-A', '时程-B'])
  const roundTrip = JSON.parse(JSON.stringify(serialized)) as typeof serialized
  assert.deepEqual(
    timeHistoryCaseOf(roundTrip.result.cases, '时程-A').timeHistory.peak.displacements,
    [0, 2e-3, 0, 0],
  )
  assert.deepEqual(
    timeHistoryCaseOf(roundTrip.result.cases, '时程-B').timeHistory.peak.displacements,
    [0, 4e-3, 0, 0],
  )
})

/* ────────────────────────────── 体积保护 ────────────────────────────── */

test('serializeTimeHistory：标量数超过上限 → 只给峰值 + truncated + 原因（不打爆浏览器）', () => {
  const serialized = serializeTimeHistory(findTimeHistories(timeHistoryRun().result)[0], {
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
  const serialized = serializeTimeHistory(findTimeHistories(timeHistoryRun().result)[0], {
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

test('solveRequest：时程结果写进响应 timeHistories（与快照同一份序列化器）', async () => {
  const run = timeHistoryRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => run,
    document: () => portalFrameDocument(),
  })
  const response = await solveRequest(service, { document: portalFrameDocument() })
  const entry = timeHistoryCaseOf(response.cases, '时程')
  assert.equal(entry.timeHistory.caseName, '时程')
  assert.equal(entry.timeHistory.displacements?.length, 4)
  assert.deepEqual(entry.timeHistory.peak.displacements, [0, 2e-3, 0, 0])
  assert.equal('timeHistories' in response, false, '响应不再写旁路表')
  // 时程就按工况落在 cases 里。
  assert.deepEqual(Object.keys(response.cases), ['时程'])
})

test('solveRequest：两条时程工况都进响应（第二条不再被丢弃）', async () => {
  const run = twoTimeHistoryRun()
  const service = fakeAnalysisService({
    open: () => {},
    run: async () => run,
    document: () => portalFrameDocument(),
  })
  const response = await solveRequest(service, { document: portalFrameDocument() })
  assert.deepEqual(Object.keys(response.cases).sort(), ['恒载', '时程-A', '时程-B'])
  assert.equal(response.cases['恒载']?.kind, 'static')
  assert.deepEqual(
    timeHistoryCaseOf(response.cases, '时程-A').timeHistory.peak.displacements,
    [0, 2e-3, 0, 0],
  )
  assert.deepEqual(
    timeHistoryCaseOf(response.cases, '时程-B').timeHistory.peak.displacements,
    [0, 4e-3, 0, 0],
  )
})

test('serializeTimeHistory：地面运动摘要带出方向/波形/点数，坏形状显式报错', () => {
  // 3 个自由度：位移历史每帧长度必须与峰值摘要的自由度数一致。
  const zero = () => new Float64Array([0, 0, 0])
  const base = {
    dt: 0.01,
    steps: 4,
    times: [0, 0.01, 0.02, 0.03, 0.04],
    displacements: [zero(), zero(), zero(), zero(), zero()],
    peak: [
      { dof: 0, value: 1, time: 0.01 },
      { dof: 1, value: 2, time: 0.02 },
      { dof: 2, value: 3, time: 0.03 },
    ],
  }
  const withGround = serializeTimeHistory({
    caseName: '地震',
    outcome: { ...base, groundMotion: { dof: 'UZ', kind: 'table', pointCount: 2001 } },
  })
  assert.deepEqual(withGround?.groundMotion, { dof: 'UZ', kind: 'table', pointCount: 2001 })

  const withoutGround = serializeTimeHistory({ caseName: '恒载时程', outcome: base })
  assert.equal(Object.hasOwn(withoutGround ?? {}, 'groundMotion'), false)

  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '坏方向',
        outcome: {
          ...base,
          // 故意造畸形：dof 类型上只有 UX/UY/UZ，这里用运行时非法值验证序列化会显式报错。
          groundMotion: { dof: 'RX' as unknown as 'UZ', kind: 'table' },
        },
      }),
    /groundMotion.dof=RX 非法/,
  )
  assert.throws(
    () =>
      serializeTimeHistory({
        caseName: '坏点数',
        outcome: { ...base, groundMotion: { dof: 'UZ', kind: 'table', pointCount: -1 } },
      }),
    /pointCount=-1 非法/,
  )
})
