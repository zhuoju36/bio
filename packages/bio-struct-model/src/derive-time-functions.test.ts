/**
 * 派生层：「荷载样式 + 时程函数」→ IR 时程荷载 / 地面运动的映射测试。
 *
 * 锁的是**数值语义**（不是实现细节）：
 *  - 幅值 = 荷载分量 × 函数波形 × scale（trig 只缩幅值、不缩周期 / 相位）；
 *  - 表格函数逐点乘幅值；
 *  - 同一结点 / 自由度被多条绑定命中时产生多条 IR（内核 addPattern 叠加）；
 *  - 地面加速度函数与旧内联地面运动同口径（m/s²，只缩幅值）；
 *  - 新式输入与旧内联在同一波形 / 幅值下产生**逐位相同**的 IR；
 *  - 函数缺失 / 非法、样式含非节点荷载、新旧混用都显式失败；
 *  - 函数幅值进 `hashAnalysisModel`（影响结果就必须影响缓存键）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel } from '@building-in-one/bio-struct-analysis'
import type { DocumentLoadCase, LoadPattern, TimeFunction } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { rectFrameSection, materialOf } from './test-support.ts'

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

function baseModel(overrides: Partial<StructModel> = {}): StructModel {
  const nodalPattern: LoadPattern = {
    id: 40,
    name: '节点样式',
    kind: 'seismic',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 1000, fz: 2000 } }],
  }
  return {
    name: '时程函数派生',
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        sectionId: 'sec-10',
      },
    ],
    frameSections: [rectFrameSection('sec-10', 'S1', 'mat-20', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    materials: [materialOf({ id: 'mat-20', name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 })],
    patterns: [nodalPattern],
    timeFunctions: [{ id: 60, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0.1 }],
    loadCases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 100,
          timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 2 }],
        },
      },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
}

function withCase(spec: Record<string, unknown>, overrides: Partial<StructModel> = {}): StructModel {
  const loadCase = { name: '时程', type: 'time-history', spec: { type: 'time-history', ...spec } } as DocumentLoadCase
  return baseModel({ ...overrides, loadCases: [loadCase] })
}

function derivedCase(model: StructModel) {
  return deriveAnalysisModel(model).model.cases?.[0]
}

/* ─────────────────────────── 样式 + 函数 ─────────────────────────── */

test('派生：结点荷载分量 × 函数波形 × scale（trig 只缩幅值）', () => {
  const loadCase = derivedCase(baseModel())
  assert.ok(loadCase)
  assert.deepEqual(loadCase.timeSeries, [
    { node: 2, dof: 0, kind: 'trig', a: 2000, b: 0.5, c: 0.1 },
    { node: 2, dof: 2, kind: 'trig', a: 4000, b: 0.5, c: 0.1 },
  ])
})

test('派生：table 函数逐点乘幅值（荷载分量 × scale）', () => {
  const timeFunction: TimeFunction = {
    id: 60,
    name: '记录',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 1, a: 2 },
    ],
  }
  const model = withCase(
    {
      timeHistoryLoads: [{ pattern: '节点样式', function: '记录', scale: 0.5 }],
    },
    { timeFunctions: [timeFunction] },
  )
  assert.deepEqual(derivedCase(model)?.timeSeries, [
    {
      node: 2,
      dof: 0,
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 1, a: 1000 },
      ],
    },
    {
      node: 2,
      dof: 2,
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 1, a: 2000 },
      ],
    },
  ])
})

test('派生：linear 的 a 与 b 同乘 scale（a + b·t 整体缩放）', () => {
  const timeFunction: TimeFunction = { id: 60, name: '斜坡', kind: 'linear', a: 2, b: 0.5 }
  const model = withCase(
    { timeHistoryLoads: [{ pattern: '节点样式', function: '斜坡', scale: 3 }] },
    { timeFunctions: [timeFunction] },
  )
  assert.deepEqual(derivedCase(model)?.timeSeries, [
    { node: 2, dof: 0, kind: 'linear', a: 6000, b: 1500 },
    { node: 2, dof: 2, kind: 'linear', a: 12000, b: 3000 },
  ])
})

test('派生：多个样式 / 多条绑定命中同一结点自由度 → 多条 IR（内核叠加）', () => {
  const second: LoadPattern = {
    id: 41,
    name: '第二个样式',
    kind: 'seismic',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 500 } }],
  }
  const model = withCase(
    {
      timeHistoryLoads: [
        { pattern: '节点样式', function: '正弦', scale: 1 },
        { pattern: '第二个样式', function: '正弦', scale: 2 },
      ],
    },
    { patterns: [...(baseModel().patterns ?? []), second] },
  )
  const timeSeries = derivedCase(model)?.timeSeries ?? []
  assert.equal(timeSeries.length, 3)
  const fx = timeSeries.filter((load) => load.dof === 0)
  assert.deepEqual(fx.map((load) => load.a), [1000, 1000])
})

/* ─────────────────────────── 地面加速度函数 ─────────────────────────── */

test('派生：groundMotionFunction → IR GroundMotion（scale 只缩幅值）', () => {
  const model = withCase({
    groundMotionFunction: { dof: 'UY', function: '正弦', scale: 0.5 },
  })
  assert.deepEqual(derivedCase(model)?.groundMotion, {
    dof: 'UY',
    kind: 'trig',
    a: 0.5,
    b: 0.5,
    c: 0.1,
  })
})

test('派生：表格地面加速度函数逐点乘 scale', () => {
  const timeFunction: TimeFunction = {
    id: 60,
    name: '记录',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.5, a: 2 },
    ],
  }
  const model = withCase(
    { groundMotionFunction: { dof: 'UZ', function: '记录', scale: 3 } },
    { timeFunctions: [timeFunction] },
  )
  assert.deepEqual(derivedCase(model)?.groundMotion, {
    dof: 'UZ',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.5, a: 6 },
    ],
  })
})

/* ─────────────────────────── 与 legacy 的等价性 ─────────────────────────── */

test('派生对拍：同一 trig 波形，新旧输入产生逐位相同的 IR', () => {
  const legacy = withCase({
    loads: [{ target: { member: 1, end: 'j' }, dof: 0, kind: 'trig', a: 2000, b: 0.5, c: 0.1 }],
    groundMotion: { dof: 'UX', kind: 'trig', a: 0.5, b: 0.5, c: 0.1 },
  })
  const modern = withCase({
    timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 2 }],
    groundMotionFunction: { dof: 'UX', function: '正弦', scale: 0.5 },
  })
  // legacy 只给了 fx 一条；modern 的样式还有 fz，所以比较第一条 + 地面运动。
  assert.deepEqual(derivedCase(modern)?.timeSeries?.[0], derivedCase(legacy)?.timeSeries?.[0])
  assert.deepEqual(derivedCase(modern)?.groundMotion, derivedCase(legacy)?.groundMotion)
})

test('派生对拍：同一 table 波形，新旧输入产生逐位相同的 IR', () => {
  const timeFunction: TimeFunction = {
    id: 60,
    name: '记录',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 1, a: 2 },
    ],
  }
  const legacy = withCase(
    {
      loads: [
        {
          target: { member: 1, end: 'j' },
          dof: 0,
          kind: 'table',
          points: [
            { t: 0, a: 0 },
            { t: 1, a: 1000 },
          ],
        },
      ],
    },
    { timeFunctions: [timeFunction] },
  )
  const modern = withCase(
    { timeHistoryLoads: [{ pattern: '节点样式', function: '记录', scale: 0.5 }] },
    { timeFunctions: [timeFunction] },
  )
  assert.deepEqual(derivedCase(modern)?.timeSeries?.[0], derivedCase(legacy)?.timeSeries?.[0])
})

/* ─────────────────────────── 显式失败 ─────────────────────────── */

test('派生：函数不存在 → time-history-function-missing', () => {
  const model = withCase({ timeHistoryLoads: [{ pattern: '节点样式', function: '不存在' }] })
  assert.throws(() => deriveAnalysisModel(model), /time-history-function-missing/)
})

test('派生：函数本身非法（trig 周期 0）→ time-function-period-invalid', () => {
  const model = withCase(
    { timeHistoryLoads: [{ pattern: '节点样式', function: '坏正弦' }] },
    { timeFunctions: [{ id: 60, name: '坏正弦', kind: 'trig', a: 1, b: 0 }] },
  )
  assert.throws(() => deriveAnalysisModel(model), /time-function-period-invalid/)
})

test('派生：样式含线荷载 → 明确拒绝（不静默忽略）', () => {
  const linePattern: LoadPattern = {
    id: 41,
    name: '线样式',
    kind: 'live',
    loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -5 }],
  }
  const model = withCase(
    { timeHistoryLoads: [{ pattern: '线样式', function: '正弦' }] },
    { patterns: [...(baseModel().patterns ?? []), linePattern] },
  )
  assert.throws(() => deriveAnalysisModel(model), /time-history-pattern-kind-unsupported/)
})

test('派生：新旧字段同时存在 → case-time-history-input-mode-mixed', () => {
  const model = withCase({
    loads: [{ target: { member: 1, end: 'j' }, dof: 0, kind: 'const', a: 1 }],
    timeHistoryLoads: [{ pattern: '节点样式', function: '正弦' }],
  })
  assert.throws(() => deriveAnalysisModel(model), /case-time-history-input-mode-mixed/)
})

test('派生：scale 为 0 / 非有限 → time-history-scale-invalid', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        withCase({ timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 0 }] }),
      ),
    /time-history-scale-invalid/,
  )
})

/* ─────────────────────────── 哈希 ─────────────────────────── */

test('哈希：函数幅值变化必须改变 inputHash（影响结果就影响缓存键）', () => {
  const base = hashAnalysisModel(deriveAnalysisModel(baseModel()).model)
  const changed = withCase(
    { timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 3 }] },
  )
  assert.notEqual(hashAnalysisModel(deriveAnalysisModel(changed).model), base)
})
