import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import {
  CASE_TYPES,
  COMBINATION_KINDS,
  CONVENTIONS,
  FORMAT_VERSION,
  NODE_SNAP_TOLERANCE,
  NOT_IMPLEMENTED_CASE_TYPES,
  allocateEntityId,
  displayValue,
  isCaseType,
  isDerivedValueOverridden,
  isNotImplementedCaseType,
  nodeKey,
  recomputeDerivedValue,
  sectionHeight,
} from './document.ts'
import type {
  CaseType,
  DerivedValue,
  DocumentLoadCase,
  DocumentLoadCombination,
  FrameSectionDef,
} from './document.ts'

test('格式版本与约定版本是固定常量', () => {
  // v5 → v6（截面拆两类，ADR-0045）：读 4 | 5 | 6、写 6；v3 及更早仍显式拒绝。
  assert.equal(FORMAT_VERSION, 6)
  assert.equal(CONVENTIONS, 'bio/v1')
})

test('schema v4：工况类型白名单与 NOT_IMPLEMENTED 子集是固定常量', () => {
  assert.deepEqual(
    [...CASE_TYPES],
    [
      'linear-static',
      'nonlinear-static',
      'staged-construction',
      'modal',
      'response-spectrum',
      'buckling',
      'time-history',
      'moving-load',
      'steady-state',
      'psd',
      'hyperstatic',
    ],
  )
  assert.deepEqual(
    [...NOT_IMPLEMENTED_CASE_TYPES],
    ['moving-load', 'steady-state', 'psd', 'hyperstatic'],
  )
  // 运行时的类型守卫（外部文档的 type 不受类型约束）。
  assert.equal(isCaseType('modal'), true)
  assert.equal(isCaseType('p-delta'), false, 'v3 的模型级分析类型不再是工况类型')
  assert.equal(isNotImplementedCaseType('moving-load'), true)
  assert.equal(isNotImplementedCaseType('modal'), false)
})

test('schema v4：每条工况自带 type / spec / loads / continuesFrom（没有 id）', () => {
  const loadCase: DocumentLoadCase = {
    name: '恒载',
    type: 'linear-static',
    loads: [{ pattern: '恒载', factor: 1 }],
    spec: { type: 'linear-static' },
  }
  assert.equal('id' in loadCase, false, 'v4 的工况按名字识别，没有实体 id')
  assert.equal('patterns' in loadCase, false, 'v4 引用样式名，不是 patternId')

  // 判别联合：`type` 收窄后 spec 的字段由类型检查保证（这里用运行时断言表达）。
  const modal: DocumentLoadCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
  }
  assert.equal(modal.type, 'modal')
  if (modal.type === 'modal') assert.equal(modal.spec.numModes, 10)
})

test('schema v4：组合声明数学种类 + 按工况名的系数对象', () => {
  assert.deepEqual([...COMBINATION_KINDS], ['linear-add', 'envelope', 'absolute-add', 'srss'])
  const combination: DocumentLoadCombination = {
    name: '基本组合',
    kind: 'linear-add',
    factors: { 恒载: 1.2, 风载: 1.4 },
  }
  assert.equal(combination.kind, 'linear-add')
  assert.deepEqual(combination.factors, { 恒载: 1.2, 风载: 1.4 })
})

test('schema v4：11 类工况的 spec 类型都要求与工况 type 一致（类型层面）', () => {
  // 这段代码唯一的目的是让类型检查证明判别联合可用；运行时只做一个弱断言。
  const specs: Record<CaseType, DocumentLoadCase> = {
    'linear-static': { name: 'a', type: 'linear-static', spec: { type: 'linear-static' } },
    'nonlinear-static': {
      name: 'b',
      type: 'nonlinear-static',
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
      },
    },
    'staged-construction': {
      name: 'c',
      type: 'staged-construction',
      spec: { type: 'staged-construction', stages: [{ name: 's1', activates: [1] }] },
    },
    modal: {
      name: 'd',
      type: 'modal',
      spec: { type: 'modal', numModes: 3, massSource: 'dead+live', method: 'ritz' },
    },
    'response-spectrum': {
      name: 'e',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: 'd',
        combination: 'srss',
        damping: 0.05,
        spectrum: {
          kind: 'inline',
          valueKind: 'acceleration',
          points: [{ period: 0.1, value: 1 }],
        },
      },
    },
    buckling: {
      name: 'f',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 3, referenceCase: 'a' },
    },
    'time-history': {
      name: 'g',
      type: 'time-history',
      spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
    },
    'moving-load': { name: 'h', type: 'moving-load', spec: { type: 'moving-load' } },
    'steady-state': { name: 'i', type: 'steady-state', spec: { type: 'steady-state' } },
    psd: { name: 'j', type: 'psd', spec: { type: 'psd' } },
    hyperstatic: { name: 'k', type: 'hyperstatic', spec: { type: 'hyperstatic', fromCase: 'a' } },
  }
  for (const [type, loadCase] of Object.entries(specs)) {
    assert.equal(loadCase.type, type)
    assert.equal(loadCase.spec.type, type)
  }
})

test('派生值展示：有 manual 时展示 manual', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 120 }
  assert.equal(displayValue(value), 120)
})

test('派生值展示：没有 manual 时展示 auto', () => {
  const value: DerivedValue<number> = { auto: 100 }
  assert.equal(displayValue(value), 100)
})

test('派生值展示：manual 为 0 是合法覆盖，不能用真值判断丢掉它', () => {
  const value: DerivedValue<number> = { auto: 100, manual: 0 }
  assert.equal(isDerivedValueOverridden(value), true)
  assert.equal(displayValue(value), 0)
})

test('人工覆盖标记：只有 manual 才算覆盖', () => {
  assert.equal(isDerivedValueOverridden({ auto: 1 }), false)
  assert.equal(isDerivedValueOverridden({ auto: 1, manual: 1 }), true)
})

test('manual 为 null 视为未覆盖（与省略同义）', () => {
  const value: DerivedValue<number> = { auto: 1, manual: null }

  assert.equal(displayValue(value), 1)
  assert.equal(isDerivedValueOverridden(value), false, 'null 不能标记为已覆盖')
  // 重算也不把 null 变成“已覆盖”。
  const recomputed = recomputeDerivedValue(value, 2)
  assert.equal(displayValue(recomputed), 2)
  assert.equal(isDerivedValueOverridden(recomputed), false)
})

test('重算只更新 auto，manual 与 overriddenBy 原样保留', () => {
  const before: DerivedValue<number> = { auto: 4, manual: 6, overriddenBy: '张工 2026-11-20' }
  const after = recomputeDerivedValue(before, 5)

  assert.equal(after.auto, 5)
  assert.equal(after.manual, 6, '重算不得清除人工值')
  assert.equal(after.overriddenBy, '张工 2026-11-20')
  assert.equal(displayValue(after), 6, '展示仍以人工值为准')
})

test('连续重算后人工值仍在：自动值变化只更新 auto', () => {
  const first = recomputeDerivedValue<number>({ auto: 4, manual: 6 }, 5)
  const second = recomputeDerivedValue(first, 9)

  assert.equal(second.auto, 9)
  assert.equal(second.manual, 6)
})

test('重算返回新对象，不修改原派生值（文档层不可变）', () => {
  const before: DerivedValue<string> = { auto: 'Φ20', manual: 'Φ25', overriddenBy: '李工' }
  const after = recomputeDerivedValue(before, 'Φ22')

  assert.notEqual(after, before)
  assert.equal(before.auto, 'Φ20')
  assert.equal(after.auto, 'Φ22')
})

test('分配 id：发出 nextId 并推进计数器，不修改原文档', () => {
  const doc = { nextId: 3 }
  const allocation = allocateEntityId(doc)

  assert.deepEqual(allocation, { id: 3, nextId: 4 })
  assert.equal(doc.nextId, 3, '分配是纯函数，写回由调用方完成')
})

test('分配 id：删除最高编号后不回退，已删除的编号不会再发出', () => {
  // 假设实体 2 已被删除，但计数器顶在 3；下一次分配必须是 3，而不是 2。
  const afterDeletion = allocateEntityId({ nextId: 3 })

  assert.equal(afterDeletion.id, 3)
  assert.notEqual(afterDeletion.id, 2)
  // 连续分配继续单调递增。
  assert.deepEqual(allocateEntityId({ nextId: afterDeletion.nextId }), { id: 4, nextId: 5 })
})

test('分配 id：文档计数器非法时显式失败，不发出可能重号的 id', () => {
  assert.throws(() => allocateEntityId({ nextId: 0 }), /计数器非法/)
  assert.throws(() => allocateEntityId({ nextId: 1.5 }), /计数器非法/)
})

test('nodeKey 逐轴量化，与派生规则同形', () => {
  assert.equal(nodeKey([0, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000004, 0, 0]), '0,0,0')
  assert.equal(nodeKey([0.0000006, 0, 0]), '1,0,0')
})

test('nodeKey 在欧氏距离很近但跨量化边界时给出不同键（这正是不能用欧氏距离的原因）', () => {
  const a: readonly [number, number, number] = [0.0000004, 0, 0]
  const b: readonly [number, number, number] = [0.0000006, 0, 0]

  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < NODE_SNAP_TOLERANCE)
  assert.notEqual(nodeKey(a), nodeKey(b))
})

test('nodeKey 拒绝非正容差', () => {
  assert.throws(() => nodeKey([0, 0, 0], 0), /容差必须是正数/)
  assert.throws(() => nodeKey([0, 0, 0], Number.NaN), /容差必须是正数/)
})


/* ─────────────── 温度梯度用的截面高度（sectionHeight） ─────────────── */

function section(shape: FrameSectionDef['shape'], params: Record<string, number> = {}): FrameSectionDef {
  return { id: 1, name: 'S', shape, params }
}

test('sectionHeight：形状参数能算高度（rect / h / box / circle / ring / angle）', () => {
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: 0.6 })), 0.6)
  assert.equal(sectionHeight(section('h', { h: 0.4, b: 0.2, tw: 0.01, tf: 0.02 })), 0.4)
  assert.equal(sectionHeight(section('box', { h: 0.5, b: 0.3, t: 0.01 })), 0.5)
  assert.equal(sectionHeight(section('circle', { d: 0.8 })), 0.8)
  assert.equal(sectionHeight(section('ring', { d: 0.8, t: 0.02 })), 0.8)
  assert.equal(sectionHeight(section('angle', { a: 0.1, b: 0.1, t: 0.01 })), 0.1)
})

test('sectionHeight：properties.h 优先于形状参数（显式特性是权威）', () => {
  const withExplicit = section('rect', { b: 0.3, h: 0.6 })
  assert.equal(sectionHeight({ ...withExplicit, properties: { A: 0.18, Iu: 0.005, Iv: 0.001, J: 0.0001, h: 0.45 } }), 0.45)
})

test('sectionHeight：只给显式特性时从 properties.h 取；没给则为 undefined（不按矩形等效反算）', () => {
  const base: FrameSectionDef = { ...section('h'), params: {} }
  const properties = { A: 0.01, Iu: 1e-4, Iv: 2e-5, J: 1e-6 }
  assert.equal(sectionHeight({ ...base, properties }), undefined)
  // 矩形等效 sqrt(12·Iu/A) ≈ 0.346 与真实 H 型钢高度完全不同；函数不能返回它。
  assert.equal(sectionHeight({ ...base, properties: { ...properties, h: 0.3 } }), 0.3)
})

test('sectionHeight：polygon 用轮廓在 h 方向的包围盒高度', () => {
  const polygon: FrameSectionDef = {
    id: 1,
    name: 'P',
    shape: 'polygon',
    params: {},
    outline: [
      [0, 0],
      [0.2, 0],
      [0.2, 0.5],
      [0, 0.5],
    ],
  }
  assert.equal(sectionHeight(polygon), 0.5)
})

test('sectionHeight：composite / 缺参数 / 畸形输入返回 undefined，不抛异常', () => {
  assert.equal(sectionHeight(section('composite')), undefined)
  assert.equal(sectionHeight(section('rect')), undefined)
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: Number.NaN })), undefined)
  assert.equal(sectionHeight(section('rect', { b: 0.3, h: 0 })), undefined)
  assert.equal(sectionHeight({ ...section('polygon'), outline: 'bad' as never }), undefined)
  assert.equal(
    sectionHeight({ ...section('rect', { b: 0.3, h: 0.6 }), properties: 'bad' as never }),
    0.6,
    'properties 畸形时退回形状参数，而不是崩掉',
  )
})

