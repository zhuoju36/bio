/**
 * 模态 / 屈曲结果的**传输边界**测试。
 *
 * 锁住四件事：
 *
 * 1. `Float64Array` 在宿主侧就变成普通数组（`JSON.stringify` 不会把它变成
 *    `{"0":…}` 对象）；
 * 2. 字段缺省时**整个键消失**（旧产物兼容），不补空数组/空对象；
 * 3. 振型过大时不传振型、改给 `modesOmitted` + 原因，绝不把浏览器打爆；
 * 4. 坏数据给可读原因（`problems`），而不是把 NaN 洗成 null。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  BucklingOutcome,
  CaseOutcome,
  CaseResult,
  ModalOutcome,
  ModalParticipation,
} from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import {
  MODES_MAX_SCALARS,
  bucklingResultOf,
  modalResultOf,
} from './modal-results.ts'
import { serializeAnalysisRun } from './struct-snapshot.ts'
import { solveRequest } from './solve.ts'
import {
  fakeAnalysisService,
  portalFrameDocument,
  sampleRun,
} from './struct-wiring-test-helpers.ts'

/** 2 阶、3 自由度的模态结果（数值小是刻意的：显示层归零规则另测）。 */
function sampleModal(): ModalOutcome {
  return {
    frequencies: [1.5, 4.25],
    eigenvalues: [88.826, 713.7],
    modes: [
      new Float64Array([0.1, -0.2, 0.3]),
      new Float64Array([-0.4, 0.5, -0.6]),
    ],
    massParticipation: [
      { direction: 0, ratios: [0.6, 0.25] },
      { direction: 1, ratios: [0.7, 0.15] },
      { direction: 2, ratios: [0.01, 0.02] },
    ],
    participation: sampleParticipation(),
    converged: true,
  }
}

function sampleParticipation(): ModalParticipation {
  return {
    factors: new Float64Array([1.1, 0.5, 0.9, 0.4, 0.05, 0.02]),
    effectiveMass: new Float64Array([1.21, 0.25, 0.81, 0.16, 0.0025, 0.0004]),
    cumulativeRatio: new Float64Array([0.6, 0.7, 0.02]),
    cumulativeRatios: new Float64Array([0.35, 0.4, 0.01, 0.6, 0.7, 0.02]),
    totalMass: new Float64Array([1000, 1000, 1000]),
    numModes: 2,
    numDirs: 3,
  }
}

function sampleBuckling(): BucklingOutcome {
  return {
    factors: [3.2, 7.5],
    modes: [new Float64Array([0.01, 0.02, 0.03]), new Float64Array([0.04, 0.05, 0.06])],
  }
}

/* ────────────────────────────── 模态 ────────────────────────────── */

/**
 * 测试夹具：v3 形状的 SolveResult（顶层 modal/buckling、cases 是 CaseResult）
 * → v4 的逐工况 `CaseOutcome`（ADR-0024 §1）。传输边界测试只关心"序列化后
 * 的形状"，用一层显式投影比在每个夹具里重复写 kind 更不容易漂移。
 */
function legacyResult(input: {
  readonly cases?: Readonly<Record<string, CaseResult>>
  readonly modal?: ModalOutcome
  readonly buckling?: BucklingOutcome
  readonly provenance: AnalysisRun['result']['provenance']
}): AnalysisRun['result'] {
  const cases: Record<string, CaseOutcome> = {}
  for (const [name, result] of Object.entries(input.cases ?? {})) {
    cases[name] = { kind: 'static', result }
  }
  if (input.modal !== undefined) cases['__modal__'] = { kind: 'modal', modal: input.modal }
  if (input.buckling !== undefined) {
    cases['__buckling__'] = { kind: 'buckling', buckling: input.buckling }
  }
  return {
    cases,
    combinations: {},
    statuses: {},
    problems: {},
    provenance: input.provenance,
  }
}

test('modalResultOf：Float64Array 全部转普通数组（JSON 往返仍是数组）', () => {
  const serialized = modalResultOf(sampleModal())
  assert.ok(serialized !== undefined)
  assert.deepEqual(serialized.frequencies, [1.5, 4.25])
  assert.deepEqual(serialized.eigenvalues, [88.826, 713.7])
  assert.deepEqual(serialized.modes, [
    [0.1, -0.2, 0.3],
    [-0.4, 0.5, -0.6],
  ])
  assert.deepEqual(serialized.massParticipation, [
    { direction: 0, ratios: [0.6, 0.25] },
    { direction: 1, ratios: [0.7, 0.15] },
    { direction: 2, ratios: [0.01, 0.02] },
  ])
  assert.deepEqual(serialized.participation?.cumulativeRatio, [0.6, 0.7, 0.02])
  assert.equal(serialized.converged, true)
  assert.equal(serialized.modesOmitted, undefined)

  const roundTrip = JSON.parse(JSON.stringify(serialized)) as typeof serialized
  // 直接 JSON.stringify(Float64Array) 会得到对象；这里必须是真数组。
  assert.ok(Array.isArray(roundTrip.modes?.[0]))
  assert.equal(roundTrip.modes?.[0]?.[0], 0.1)
  assert.ok(Array.isArray(roundTrip.participation?.factors))
})

test('modalResultOf：缺省（内核没给）的字段不出现，不补空数组', () => {
  const serialized = modalResultOf({
    frequencies: [1],
    eigenvalues: [39.48],
    modes: [],
    converged: false,
  })
  assert.ok(serialized !== undefined)
  assert.deepEqual(serialized.frequencies, [1])
  assert.equal('modes' in serialized, false, '空 modes 不是"有 0 阶"，整个键不出现')
  assert.equal('massParticipation' in serialized, false)
  assert.equal('participation' in serialized, false)
  assert.equal(serialized.converged, false)
})

test('modalResultOf：问题字段只在有原因时出现（缺省时整个键消失）', () => {
  const clean = modalResultOf(sampleModal())
  assert.equal('problems' in (clean ?? {}), false)
  const dirty = modalResultOf({
    ...sampleModal(),
    modes: [new Float64Array([Number.NaN, 0, 0])],
  })
  assert.ok(Array.isArray(dirty?.problems))
  assert.match(dirty.problems.join(' '), /第 1 阶振型不是有限数值数组/)
  assert.equal('modes' in (dirty ?? {}), false, '含 NaN 的振型不能部分传输')
})

test('modalResultOf：频率与特征值长度不一致时两者都不给（不能错位配对）', () => {
  const serialized = modalResultOf({
    ...sampleModal(),
    frequencies: [1, 2, 3],
  })
  assert.equal('frequencies' in (serialized ?? {}), false)
  assert.equal('eigenvalues' in (serialized ?? {}), false)
  assert.match((serialized?.problems ?? []).join(' '), /长度不一致/)
})

test('modalResultOf：振型超过标量上限时 modesOmitted + 原因，频率仍照常给', () => {
  const vectorLength = 1000
  const modeCount = Math.floor(MODES_MAX_SCALARS / vectorLength) + 1
  const modes = Array.from({ length: modeCount }, () => new Float64Array(vectorLength))
  const serialized = modalResultOf({
    ...sampleModal(),
    modes,
  })
  assert.equal(serialized?.modesOmitted, true)
  assert.match(serialized?.modesOmittedReason ?? '', /振型数据过大/)
  assert.match(serialized?.modesOmittedReason ?? '', /暂不传输/)
  assert.equal('modes' in (serialized ?? {}), false)
  assert.deepEqual(serialized?.frequencies, [1.5, 4.25], '频率不受振型体积影响')
})

test('modalResultOf：参与系数形状坏掉时只缺这一项并给原因，不抛异常', () => {
  const broken = {
    ...sampleModal(),
    participation: { factors: 'x' },
  } as unknown as ModalOutcome
  const serialized = modalResultOf(broken)
  assert.equal('participation' in (serialized ?? {}), false)
  assert.match((serialized?.problems ?? []).join(' '), /participation\.factors/)
  assert.deepEqual(serialized?.frequencies, [1.5, 4.25])
})

/* ────────────────────────────── 屈曲 ────────────────────────────── */

test('bucklingResultOf：因子与模态转数组，参考工况原样登记', () => {
  const serialized = bucklingResultOf(sampleBuckling(), '恒载')
  assert.deepEqual(serialized?.factors, [3.2, 7.5])
  assert.deepEqual(serialized?.modes, [
    [0.01, 0.02, 0.03],
    [0.04, 0.05, 0.06],
  ])
  assert.equal(serialized?.referenceCase, '恒载')
  assert.equal(serialized?.modesOmitted, undefined)
})

test('bucklingResultOf：没有登记参考工况时不出现 referenceCase（不猜第一条工况）', () => {
  const serialized = bucklingResultOf(sampleBuckling(), undefined)
  assert.equal(serialized === undefined ? undefined : 'referenceCase' in serialized, false)
})

test('bucklingResultOf：非正因子与乱序因子给 reason，不静默按 0 显示', () => {
  const serialized = bucklingResultOf({ factors: [0, 5, 3], modes: [] }, undefined)
  const problems = (serialized?.problems ?? []).join(' ')
  assert.match(problems, /非正值/)
  assert.match(problems, /不是升序/)
  assert.deepEqual(serialized?.factors, [0, 5, 3], '坏数据照样给出原值，由界面决定怎么显示')
})

test('bucklingResultOf：因子数组为空时整个 factors 键不出现并给原因', () => {
  const serialized = bucklingResultOf({ factors: [], modes: [] }, undefined)
  assert.equal('factors' in (serialized ?? {}), false)
  assert.match((serialized?.problems ?? []).join(' '), /数组为空/)
})

test('bucklingResultOf：模态超上限时 modesOmitted，因子仍保留', () => {
  const vectorLength = 1000
  const modeCount = Math.floor(MODES_MAX_SCALARS / vectorLength) + 1
  const modes = Array.from({ length: modeCount }, () => new Float64Array(vectorLength))
  const serialized = bucklingResultOf({ factors: [2], modes }, undefined)
  assert.equal(serialized?.modesOmitted, true)
  assert.deepEqual(serialized?.factors, [2])
})

/* ─────────────────── 两条通道：/api/solve 与快照 ─────────────────── */

test('serializeAnalysisRun：模态结果写入 result.modal，cases 为空不伪造工况', () => {
  const run = sampleRun({
    result: legacyResult({ modal: sampleModal(), provenance: sampleRun().result.provenance }),
  })
  const serialized = serializeAnalysisRun(run)
  assert.deepEqual(serialized.result.cases, {})
  assert.ok(serialized.result.modal !== undefined)
  assert.deepEqual(serialized.result.modal.frequencies, [1.5, 4.25])
  assert.equal('buckling' in serialized.result, false)
})

test('serializeAnalysisRun：没有模态/屈曲时两个键都不出现（旧产物兼容）', () => {
  const serialized = serializeAnalysisRun(sampleRun())
  assert.equal('modal' in serialized.result, false)
  assert.equal('buckling' in serialized.result, false)
})

test('serializeAnalysisRun：屈曲参考工况取 run.caseName，不取"第一个工况"', () => {
  const run = sampleRun({
    caseName: '风载',
    result: legacyResult({ buckling: sampleBuckling(), provenance: sampleRun().result.provenance }),
  })
  const serialized = serializeAnalysisRun(run)
  assert.equal(serialized.result.buckling?.referenceCase, '风载')
})

test('solveRequest：模态响应带 modal、cases 为空数组；Float64Array 已转数组', async () => {
  const modalRun: AnalysisRun = sampleRun({
    result: legacyResult({ modal: sampleModal(), provenance: sampleRun().result.provenance }),
  })
  const service = fakeAnalysisService({ open: () => {}, run: async () => modalRun })
  const response = await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(response.cases, [], '模态没有工况：空数组是正常状态')
  assert.deepEqual(response.modal?.frequencies, [1.5, 4.25])
  assert.equal(ArrayBuffer.isView(response.modal?.modes?.[0]), false)
  assert.equal(ArrayBuffer.isView(response.modal?.participation?.factors), false)
  assert.equal(ArrayBuffer.isView(response.modal?.massParticipation?.[0]?.ratios), false)
  // JSON 往返（HTTP 层实际做的）后仍是数组。
  const roundTrip = JSON.parse(JSON.stringify(response)) as typeof response
  assert.ok(Array.isArray(roundTrip.modal?.modes?.[0]))
})

test('solveRequest：屈曲响应带 buckling 与登记的参考工况', async () => {
  const bucklingRun: AnalysisRun = sampleRun({
    caseName: '恒载',
    result: legacyResult({ buckling: sampleBuckling(), provenance: sampleRun().result.provenance }),
  })
  const service = fakeAnalysisService({ open: () => {}, run: async () => bucklingRun })
  const response = await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(response.cases, [])
  assert.deepEqual(response.buckling?.factors, [3.2, 7.5])
  assert.equal(ArrayBuffer.isView(response.buckling?.modes?.[0]), false)
  assert.equal(response.buckling?.referenceCase, '恒载')
})

test('solveRequest：线性静力响应不出现 modal/buckling 键', async () => {
  const service = fakeAnalysisService({ open: () => {}, run: async () => sampleRun() })
  const response = await solveRequest(service, { workspace: 'portal-frame' })
  assert.equal('modal' in response, false)
  assert.equal('buckling' in response, false)
  assert.equal(response.cases.length > 0, true)
})

/* ─────────── 参考工况：run.caseName 与文档声明的优先级 ─────────── */

/** 在演示文档上声明屈曲参考工况（v4：`buckling` 工况的 `spec.referenceCase`）。 */
function documentWithBucklingReference(referenceCase: string) {
  const base = portalFrameDocument()
  return {
    ...base,
    loadCases: [
      ...base.loadCases,
      {
        name: '屈曲',
        type: 'buckling' as const,
        spec: { type: 'buckling' as const, numModes: 2, referenceCase },
      },
    ],
  }
}

test('serializeAnalysisRun：没有 run.caseName 时用文档声明的参考工况（派生就是按它过滤的）', () => {
  const run = sampleRun({
    result: legacyResult({ buckling: sampleBuckling(), provenance: sampleRun().result.provenance }),
  })
  const serialized = serializeAnalysisRun(run, documentWithBucklingReference('风载'))
  assert.equal(serialized.result.buckling?.referenceCase, '风载')
})

test('serializeAnalysisRun：run.caseName 优先于文档声明（本次显式指定的那条才算数）', () => {
  const run = sampleRun({
    caseName: '恒载',
    result: legacyResult({ buckling: sampleBuckling(), provenance: sampleRun().result.provenance }),
  })
  const serialized = serializeAnalysisRun(run, documentWithBucklingReference('风载'))
  assert.equal(serialized.result.buckling?.referenceCase, '恒载')
})

test('solveRequest：屈曲响应回填文档声明的参考工况', async () => {
  const bucklingRun: AnalysisRun = sampleRun({
    result: legacyResult({ buckling: sampleBuckling(), provenance: sampleRun().result.provenance }),
  })
  const service = fakeAnalysisService({ open: () => {}, run: async () => bucklingRun })
  const response = await solveRequest(service, {
    document: documentWithBucklingReference('恒载'),
  })
  assert.equal(response.buckling?.referenceCase, '恒载')
})
