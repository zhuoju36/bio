/**
 * 时程函数（SAP2000 风格）与「样式 + 函数」时程工况的文档校验测试。
 *
 * 锁的是**决策点**：
 *  - 函数 id / 名字唯一、kind 合法、四种波形的参数规则；
 *  - 表格点的时间严格递增 / 有限 / ≥2 / ≤10000；
 *  - 工况引用的样式 / 函数必须存在，样式必须只含节点荷载；
 *  - 新旧字段（spec.loads / spec.groundMotion vs timeHistoryLoads /
 *    groundMotionFunction）不能同时出现；
 *  - 没有任何激励 → error；
 *  - `timeFunctions` 占 nextId 高水位（漏掉会发出重复编号）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from './document.ts'
import type { ProjectDocument } from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000097')
const REGISTRIES = { specializations: new StructSpecializationRegistry() }

function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: '时程函数测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
    ],
    frameSections: [{ id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [],
    supports: [],
    patterns: [
      {
        id: 2,
        name: '节点样式',
        kind: 'seismic',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: 1000 } }],
      },
    ],
    timeFunctions: [{ id: 3, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0 }],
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
          groundMotionFunction: { dof: 'UX', function: '正弦', scale: 0.5 },
        },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

function issuesOf(document: ProjectDocument): readonly DocumentIssue[] {
  return validateProjectDocument(document, REGISTRIES).issues
}

function codesOf(document: ProjectDocument): string[] {
  return issuesOf(document).map((issue) => issue.code)
}

function withFunction(overrides: Record<string, unknown>): ProjectDocument {
  const document = baseDocument()
  return {
    ...document,
    timeFunctions: [{ id: 3, name: '正弦', kind: 'trig', a: 1, b: 0.5, ...overrides }],
  } as ProjectDocument
}

/* ─────────────────────────── 函数定义 ─────────────────────────── */

test('时程函数：合法的四种波形都不报问题', () => {
  assert.deepEqual(issuesOf(baseDocument()), [])
  for (const timeFunction of [
    { id: 3, name: '正弦', kind: 'const', a: 2 },
    { id: 3, name: '正弦', kind: 'linear', a: 1, b: 0.5 },
    { id: 3, name: '正弦', kind: 'trig', a: 1, b: 0.5, c: 0.1 },
    {
      id: 3,
      name: '正弦',
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 0.5, a: 2 },
      ],
    },
  ]) {
    const document = { ...baseDocument(), timeFunctions: [timeFunction] } as ProjectDocument
    assert.deepEqual(issuesOf(document), [], `${timeFunction.kind} 应合法`)
  }
})

test('时程函数：id / 名字重复、空名、非法 kind 都报 error', () => {
  const document = baseDocument()
  const duplicated = {
    ...document,
    timeFunctions: [
      { id: 3, name: '正弦', kind: 'trig', a: 1, b: 1 },
      { id: 3, name: '正弦', kind: 'trig', a: 1, b: 1 },
    ],
  } as ProjectDocument
  const codes = codesOf(duplicated)
  assert.ok(codes.includes('time-function-duplicate'))
  assert.ok(codes.includes('time-function-name-duplicate'))

  const unnamed = { ...document, timeFunctions: [{ id: 3, name: ' ', kind: 'const', a: 1 }] }
  assert.ok(codesOf(unnamed as ProjectDocument).includes('time-function-name-invalid'))

  assert.ok(
    codesOf(withFunction({ kind: 'sine' })).includes('time-function-kind-invalid'),
  )
})

test('时程函数：const 缺 a / linear 缺 b / trig 周期非正都报 error', () => {
  assert.ok(
    codesOf(withFunction({ kind: 'const', a: undefined })).includes('time-function-a-invalid'),
  )
  assert.ok(
    codesOf(withFunction({ kind: 'linear', a: 1, b: undefined })).includes(
      'time-function-b-invalid',
    ),
  )
  const trig = codesOf(withFunction({ kind: 'trig', a: 1, b: 0 }))
  assert.ok(trig.includes('time-function-period-invalid'))
})

test('时程函数：表格点不足 / 时间逆序 / 非有限 / 混填 a 都报 error', () => {
  assert.ok(
    codesOf(
      withFunction({ kind: 'table', points: [{ t: 0, a: 0 }], a: undefined, b: undefined }),
    ).includes('time-function-points-too-few'),
  )
  assert.ok(
    codesOf(
      withFunction({
        kind: 'table',
        points: [
          { t: 1, a: 0 },
          { t: 0, a: 1 },
        ],
        a: undefined,
        b: undefined,
      }),
    ).includes('time-function-points-order'),
  )
  assert.ok(
    codesOf(
      withFunction({
        kind: 'table',
        points: [
          { t: 0, a: Number.NaN },
          { t: 1, a: 1 },
        ],
        a: undefined,
        b: undefined,
      }),
    ).includes('time-function-points-invalid'),
  )
  assert.ok(
    codesOf(
      withFunction({
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
        ],
        a: 2,
      }),
    ).includes('time-function-table-params'),
  )
})

test('时程函数：id 占 nextId 高水位（漏掉会发出重复编号）', () => {
  const document = { ...baseDocument(), nextId: 3 } // 最大 id 是 3
  assert.ok(codesOf(document as ProjectDocument).includes('next-id-too-small'))
})

/* ─────────────────────────── 工况：新式输入 ─────────────────────────── */

test('时程工况：新式输入合法（样式 + 函数 + 地面加速度函数）', () => {
  assert.deepEqual(issuesOf(baseDocument()), [])
})

test('时程工况：样式 / 函数不存在时报 error 并点名', () => {
  const document = baseDocument()
  const spec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    timeHistoryLoads: [{ pattern: '不存在', function: '也不在', scale: 1 }],
  }
  const bad = {
    ...document,
    loadCases: [{ name: '时程', type: 'time-history', spec }],
  } as ProjectDocument
  const issues = issuesOf(bad)
  assert.ok(issues.some((issue) => issue.code === 'time-history-pattern-missing'))
  assert.ok(issues.some((issue) => issue.code === 'time-history-function-missing'))
})

test('时程工况：样式含线荷载 / 没有节点荷载 → 明确拒绝', () => {
  const document = {
    ...baseDocument(),
    patterns: [
      ...baseDocument().patterns,
      {
        id: 4,
        name: '线样式',
        kind: 'live',
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -5 }],
      },
      { id: 5, name: '空样式', kind: 'live', loads: [] },
    ],
  }
  const spec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    timeHistoryLoads: [
      { pattern: '线样式', function: '正弦', scale: 1 },
      { pattern: '空样式', function: '正弦', scale: 1 },
    ],
  }
  const bad = {
    ...document,
    loadCases: [{ name: '时程', type: 'time-history', spec }],
  } as ProjectDocument
  const codes = codesOf(bad)
  assert.ok(codes.includes('time-history-pattern-kind-unsupported'))
  assert.ok(codes.includes('time-history-pattern-no-nodal'))
})

test('时程工况：新旧字段同时出现 → case-time-history-input-mode-mixed', () => {
  const document = baseDocument()
  const spec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    loads: [{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }],
    timeHistoryLoads: [{ pattern: '节点样式', function: '正弦', scale: 1 }],
  }
  const bad = {
    ...document,
    loadCases: [{ name: '时程', type: 'time-history', spec }],
  } as ProjectDocument
  assert.ok(codesOf(bad).includes('case-time-history-input-mode-mixed'))
})

test('时程工况：没有任何激励 → case-loads-empty', () => {
  const document = baseDocument()
  const spec = { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 }
  const bad = {
    ...document,
    loadCases: [{ name: '空时程', type: 'time-history', spec }],
  } as ProjectDocument
  assert.ok(codesOf(bad).includes('case-loads-empty'))
})

test('时程工况：只有地面加速度函数也是合法激励', () => {
  const document = baseDocument()
  const spec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    groundMotionFunction: { dof: 'UY', function: '正弦', scale: 1 },
  }
  const good = {
    ...document,
    loadCases: [{ name: '地震', type: 'time-history', spec }],
  } as ProjectDocument
  assert.deepEqual(issuesOf(good), [])
})

test('时程工况：地面加速度函数方向非法 / scale 为 0 都报 error', () => {
  const document = baseDocument()
  const spec = {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    groundMotionFunction: { dof: 'RX', function: '正弦', scale: 0 },
  }
  const bad = {
    ...document,
    loadCases: [{ name: '地震', type: 'time-history', spec }],
  } as ProjectDocument
  const codes = codesOf(bad)
  assert.ok(codes.includes('groundmotion-function-dof-invalid'))
  assert.ok(codes.includes('time-history-scale-invalid'))
})
