import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  StructSpecializationRegistry,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
  resolveCaseSpectrumSpec,
  validateDocumentForOpen,
  validateProjectDocument,
  validateProjectDocumentV8,
} from './index.ts'
import type {
  DocumentLoadCase,
  ProjectDocument,
  ProjectDocumentV8,
  ResponseSpectrumCaseSpec,
} from './index.ts'

/**
 * 命名反应谱库（P315）的**定义校验 / 引用解析**单测。
 *
 * 三条不变量是这里要钉住的：
 *  1. 定义只认一种规则（`responseSpectrumDefinitionIssues`）——点列升序、值非负、
 *     阻尼 0 ≤ ζ < 1、单位 m/s² / m；
 *  2. 工况 `spec.spectrumId` **必须解析到一条谱**，缺失是 error，不静默空谱；
 *  3. v7 文档里的 legacy 内联谱**被显式拒绝**（`case-spectrum-legacy-unsupported`），
 *     不再静默迁移；工况只能用 `spec.spectrumId` 引用命名谱。
 */

const REGISTRIES = { specializations: new StructSpecializationRegistry() }

function baseDocument(
  loadCases: readonly DocumentLoadCase[],
  responseSpectra?: ProjectDocument['responseSpectra'],
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '反应谱库夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 2,
        materialId: 3,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [{ id: 2, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }],
    surfaceSections: [],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3.0e10, density: 2500 }],
    groups: [],
    supports: [
      { id: 4, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [],
    loadCases,
    loadCombinations: [],
    ...(responseSpectra === undefined ? {} : { responseSpectra }),
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

const MODAL_CASE: DocumentLoadCase = {
  name: '模态',
  type: 'modal',
  spec: { type: 'modal', numModes: 10, method: 'eigen' },
}

const POINTS = [
  { period: 0.1, value: 2 },
  { period: 1, value: 0.5 },
] as const

function spectrumDef(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9,
    name: '规范谱',
    points: POINTS,
    damping: 0.05,
    unit: 'm/s²',
    ...overrides,
  }
}

function spectrumCase(overrides: Record<string, unknown> = {}): DocumentLoadCase {
  return {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'cqc',
      damping: 0.05,
      spectrumId: 9,
      ...overrides,
    } as ResponseSpectrumCaseSpec,
  }
}

function codesOf(document: ProjectDocument): string[] {
  return validateProjectDocument(document, REGISTRIES).issues.map((issue) => issue.code)
}

/* ─────────────────────────── 定义校验 ─────────────────────────── */

test('定义校验：合法谱无问题；单位 / 阻尼 / 点列 / 插值逐项有可操作错误', () => {
  assert.deepEqual(responseSpectrumDefinitionIssues(spectrumDef(), '谱A', 'responseSpectra[0]'), [])

  const badUnit = responseSpectrumDefinitionIssues(spectrumDef({ unit: 'N' }), '谱A', 'p')
  assert.deepEqual(badUnit.map((issue) => issue.code), ['response-spectrum-unit-invalid'])
  assert.match(badUnit[0]!.message, /m\/s²/)

  const badDamping = responseSpectrumDefinitionIssues(spectrumDef({ damping: 1 }), '谱A', 'p')
  assert.deepEqual(badDamping.map((issue) => issue.code), ['response-spectrum-damping-invalid'])

  const unordered = responseSpectrumDefinitionIssues(
    spectrumDef({ points: [{ period: 1, value: 1 }, { period: 0.5, value: 2 }] }),
    '谱A',
    'p',
  )
  assert.ok(unordered.some((issue) => issue.code === 'response-spectrum-period-order'))

  const negative = responseSpectrumDefinitionIssues(
    spectrumDef({ points: [{ period: 0.1, value: -1 }] }),
    '谱A',
    'p',
  )
  assert.ok(negative.some((issue) => issue.code === 'response-spectrum-value-invalid'))

  const logLogZero = responseSpectrumDefinitionIssues(
    spectrumDef({
      interpolation: 'log-log',
      points: [{ period: 0, value: 1 }],
    }),
    '谱A',
    'p',
  )
  assert.ok(logLogZero.some((issue) => issue.code === 'response-spectrum-log-log-period'))

  const empty = responseSpectrumDefinitionIssues(spectrumDef({ points: [] }), '谱A', 'p')
  assert.deepEqual(empty.map((issue) => issue.code), ['response-spectrum-points-invalid'])
})

test('文档校验：定义 id / 名字唯一，引用缺失报 case-spectrum-not-found（不静默）', () => {
  const valid = baseDocument([MODAL_CASE, spectrumCase()], [spectrumDef() as never])
  assert.equal(validateProjectDocument(valid, REGISTRIES).ok, true)

  const duplicateName = baseDocument(
    [MODAL_CASE, spectrumCase()],
    [spectrumDef() as never, spectrumDef({ id: 8 }) as never],
  )
  assert.ok(codesOf(duplicateName).includes('response-spectrum-name-duplicate'))

  const duplicateId = baseDocument(
    [MODAL_CASE, spectrumCase()],
    [spectrumDef() as never, spectrumDef({ id: 9, name: '另一条' }) as never],
  )
  assert.ok(codesOf(duplicateId).includes('response-spectrum-duplicate'))

  const dangling = baseDocument([MODAL_CASE, spectrumCase({ spectrumId: 98 })], [
    spectrumDef() as never,
  ])
  const danglingCodes = codesOf(dangling)
  assert.ok(danglingCodes.includes('case-spectrum-not-found'))

  const conflict = baseDocument(
    [
      MODAL_CASE,
      spectrumCase({
        spectrum: { kind: 'inline', points: POINTS, valueKind: 'acceleration' },
      }),
    ],
    [spectrumDef() as never],
  )
  assert.ok(codesOf(conflict).includes('case-spectrum-conflict'))
})

/* ─────────────────────────── 引用解析 ─────────────────────────── */

test('解析：spectrumId → 内联谱（单位映射到量纲），缺失 / 非法 / 冲突都显式失败', () => {
  const spectra = [spectrumDef()]
  const resolved = resolveCaseSpectrumSpec(
    { name: '反应谱', type: 'response-spectrum', spec: { type: 'response-spectrum', spectrumId: 9 } },
    spectra,
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.spec.kind, 'acceleration')
    assert.deepEqual(resolved.spec.points, POINTS)
    assert.equal(resolved.spec.interpolation, undefined)
  }

  const displacement = resolveCaseSpectrumSpec(
    { name: '反应谱', spec: { type: 'response-spectrum', spectrumId: 9 } },
    [spectrumDef({ unit: 'm' })],
  )
  assert.equal(displacement.ok, true)
  if (displacement.ok) assert.equal(displacement.spec.kind, 'displacement')

  const missing = resolveCaseSpectrumSpec(
    { name: '反应谱', spec: { type: 'response-spectrum', spectrumId: 98 } },
    spectra,
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.code, 'case-spectrum-not-found')
    assert.match(missing.message, /规范谱/)
  }

  const badId = resolveCaseSpectrumSpec(
    { name: '反应谱', spec: { type: 'response-spectrum', spectrumId: '9' } },
    spectra,
  )
  assert.equal(badId.ok, false)
  if (!badId.ok) assert.equal(badId.code, 'case-spectrum-id-invalid')

  const conflict = resolveCaseSpectrumSpec(
    {
      name: '反应谱',
      spec: {
        type: 'response-spectrum',
        spectrumId: 9,
        spectrum: { kind: 'inline', points: POINTS, valueKind: 'acceleration' },
      },
    },
    spectra,
  )
  assert.equal(conflict.ok, false)
  if (!conflict.ok) assert.equal(conflict.code, 'case-spectrum-conflict')

  // legacy 内联谱仍可解析（打开路径会迁移，但派生层也必须能直接读旧文档）。
  const legacy = resolveCaseSpectrumSpec(
    {
      name: '旧工况',
      spec: {
        type: 'response-spectrum',
        spectrum: { kind: 'inline', points: POINTS, valueKind: 'displacement', interpolation: 'log-log' },
      },
    },
    [],
  )
  assert.equal(legacy.ok, true)
  if (legacy.ok) {
    assert.equal(legacy.spec.kind, 'displacement')
    assert.equal(legacy.spec.interpolation, 'log-log')
  }

  const reference = resolveCaseSpectrumSpec(
    { name: '旧工况', spec: { type: 'response-spectrum', spectrum: { kind: 'reference', name: '规范' } } },
    [],
  )
  assert.equal(reference.ok, false)
  if (!reference.ok) assert.equal(reference.code, 'spectrum-reference-not-implemented')
})

test('引用清单：只统计 spectrumId 引用，legacy 内联谱不计入', () => {
  const cases: DocumentLoadCase[] = [
    spectrumCase(),
    { ...spectrumCase(), name: '反应谱 2' },
    {
      name: '内联旧工况',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: '模态',
        combination: 'cqc',
        damping: 0.05,
        spectrum: { kind: 'inline', points: POINTS, valueKind: 'acceleration' },
      },
    },
  ]
  assert.deepEqual(responseSpectrumReferenceNames(cases, 9), ['反应谱', '反应谱 2'])
  assert.deepEqual(responseSpectrumReferenceNames(cases, 9 + 1), [])
})

/* ───────────────── 迁移层删除：legacy 内联谱被拒绝 ───────────────── */

test('v7 校验：legacy 内联谱不再被接受，报可操作错误码', () => {
  const legacyCase: DocumentLoadCase = {
    name: '旧反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.08,
      spectrum: {
        kind: 'inline',
        valueKind: 'acceleration',
        interpolation: 'log-log',
        points: [
          { period: 0.05, value: 3 },
          { period: 2, value: 0.2 },
        ],
      },
    },
  }
  // 直接构造一份 v8 文档（几何走 joints）；loadCases 仍带 legacy 内联谱。
  const document: ProjectDocumentV8 = {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: 'legacy 内联谱夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
    ],
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' }],
    frameSections: [
      {
        id: 'sec-1',
        name: '柱 400×400',
        family: 'frame',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.4, height: 0.4 },
        ],
      },
    ],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [
      { id: 'mat-1', name: 'C30', kind: 'concrete', elastic: { E: 3e7, nu: 0.2, density: 24 } },
    ],
    groups: [],
    patterns: [],
    loadCases: [MODAL_CASE, legacyCase],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  const report = validateProjectDocumentV8(document)
  assert.equal(report.ok, false, 'v7 文档带 legacy 内联谱必须不可打开')
  const issue = report.issues.find((candidate) => candidate.code === 'case-spectrum-legacy-unsupported')
  assert.ok(issue, `实际：${report.issues.map((candidate) => candidate.code).join('、')}`)
  assert.equal(issue.severity, 'error')
  assert.match(issue.message, /spectrumId/, '错误信息必须告诉用户改成命名谱引用')
  assert.match(issue.message, /旧反应谱/, '错误信息必须点名是哪条工况')

  // 打开边界（store.open → validateDocumentForOpen）也必须拒绝：v7 校验器与
  // 只读投影后的 v6 内容规则都跑到这条错误。
  const openIssues = validateDocumentForOpen(document)
  assert.ok(
    openIssues.some((candidate) => candidate.code === 'case-spectrum-legacy-unsupported'),
    '打开边界必须把 legacy 内联谱报成 error（不再静默迁移）',
  )
})
