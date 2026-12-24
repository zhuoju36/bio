import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  FORMAT_VERSION_COORDINATE,
  StructSpecializationRegistry,
  analysisOptionsOf,
  responseSpectrumDefinitionIssues,
  responseSpectrumReferenceNames,
  resolveCaseSpectrumSpec,
  validateDocumentForOpen,
  validateProjectDocument,
  validateProjectDocumentV8,
} from './index.ts'
import type {
  AnalysisCase,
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

/**
 * 一份最小 v8 文档：一根柱 + 模态工况 + 一条待测的反应谱工况。
 *
 * `caseSpec` 按 `unknown` 传入，方便构造缺 `spectrum` / 非法 `spectrum` 的
 * 坏文档；`responseSpectra` 固定给一条合法命名谱（id 9），供 `spectrumId` 引用。
 */
function v8DocumentWithSpectrumCase(caseSpec: unknown): ProjectDocumentV8 {
  const modalCase: DocumentLoadCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 10, method: 'eigen' },
  }
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '反应谱方向校验夹具',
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
          {
            id: 'part-1',
            role: 'concrete',
            materialId: 'mat-1',
            shape: 'rect',
            width: 0.4,
            height: 0.4,
          },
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
    loadCases: [
      modalCase,
      {
        name: '反应谱',
        type: 'response-spectrum',
        spec: caseSpec as ResponseSpectrumCaseSpec,
      },
    ],
    loadCombinations: [],
    responseSpectra: [spectrumDef() as never],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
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

/* ─────────────── 方向谱（B-04）：缺省补全与校验兜底 ─────────────── */

test('B-04：仅给 spectrumId + directions 省略 spectrum 时 v8 校验无 error，模型转 IR 补全方向谱', () => {
  const spec = {
    type: 'response-spectrum' as const,
    modalCase: '模态',
    combination: 'srss' as const,
    damping: 0.05,
    spectrumId: 9,
    directions: [{ dir: 0 as const, factor: 1 }],
  }
  const document = v8DocumentWithSpectrumCase(spec)
  const issues = validateDocumentForOpen(document)
  const errors = issues.filter((issue) => issue.severity === 'error')
  assert.deepEqual(
    errors,
    [],
    `有 spectrumId 时省略 directions[].spectrum 不应报错：${errors
      .map((issue) => `${issue.code}: ${issue.message}`)
      .join('\n')}`,
  )

  // 模拟派生：`derive.ts` 先把 spectrumId 解析成内联谱，再进 analysisOptionsOf。
  const resolved = resolveCaseSpectrumSpec(
    { name: '反应谱', type: 'response-spectrum', spec },
    [spectrumDef()],
  )
  assert.equal(resolved.ok, true, '夹具的 spectrumId 必须能解析')
  if (!resolved.ok) return
  const resolvedCase: AnalysisCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      spectrum: {
        kind: 'inline',
        points: resolved.spec.points,
        valueKind: resolved.spec.kind,
        ...(resolved.spec.interpolation === undefined
          ? {}
          : { interpolation: resolved.spec.interpolation }),
      },
      directions: [{ dir: 0, factor: 1 }],
    },
  }
  const options = analysisOptionsOf(resolvedCase, [
    { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 10, method: 'eigen' } },
  ])
  const directions = options.responseSpectrum?.directions
  assert.equal(directions?.length, 1)
  assert.equal(directions?.[0]?.dir, 0)
  assert.equal(directions?.[0]?.factor, 1)
  assert.equal(
    directions?.[0]?.spectrum.kind,
    'acceleration',
    '省略的 directions[].spectrum 必须由顶层解析谱补全',
  )
  assert.deepEqual(directions?.[0]?.spectrum.points, POINTS)
})

test('B-04：directions 缺 spectrum 且顶层 spectrumId 也缺 → case-spectrum-direction-missing（可操作）', () => {
  const document = v8DocumentWithSpectrumCase({
    type: 'response-spectrum',
    modalCase: '模态',
    combination: 'srss',
    damping: 0.05,
    directions: [{ dir: 0, factor: 1 }],
  })
  const issues = validateDocumentForOpen(document)
  const missing = issues.find((issue) => issue.code === 'case-spectrum-direction-missing')
  assert.ok(
    missing,
    `应报 case-spectrum-direction-missing，实际：${issues.map((issue) => issue.code).join('、')}`,
  )
  assert.equal(missing.severity, 'error')
  assert.match(missing.message, /spec\.directions\[0\]/)
  assert.match(missing.message, /spectrumId/)
  assert.match(missing.message, /内联谱|spectrum/, '错误信息必须说明怎么补')
  // 顶层缺谱本身仍然由既有 case-spectrum-missing 报出。
  assert.ok(issues.some((issue) => issue.code === 'case-spectrum-missing'))
})

test('B-04：directions: [] 在校验阶段报 case-spectrum-directions-empty，不只等求解期才 422', () => {
  const document = v8DocumentWithSpectrumCase({
    type: 'response-spectrum',
    modalCase: '模态',
    combination: 'srss',
    damping: 0.05,
    spectrumId: 9,
    directions: [],
  })
  const issues = validateDocumentForOpen(document)
  const errors = issues.filter((issue) => issue.severity === 'error')
  assert.equal(
    errors.length,
    1,
    `合法 spectrumId + 空 directions 只应有这一条 error，实际：${errors
      .map((issue) => issue.code)
      .join('、')}`,
  )
  assert.equal(errors[0]?.code, 'case-spectrum-directions-empty')
  assert.match(errors[0]?.message ?? '', /空数组/)
  assert.match(errors[0]?.message ?? '', /省略 directions/)
})

test('B-04（v6 兼容）：顶层 legacy inline 谱 + directions 缺省 spectrum 校验通过，模型从该谱补全', () => {
  const legacyCase: DocumentLoadCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      combination: 'srss',
      damping: 0.05,
      spectrum: { kind: 'inline', valueKind: 'acceleration', points: POINTS },
      directions: [{ dir: 0, factor: 1 }],
    },
  }
  const report = validateProjectDocument(baseDocument([MODAL_CASE, legacyCase]), REGISTRIES)
  assert.equal(
    report.ok,
    true,
    `v6 兼容文档（顶层 legacy inline 谱兜底）不应被拒：${report.issues
      .map((issue) => `${issue.code}: ${issue.message}`)
      .join('\n')}`,
  )

  const options = analysisOptionsOf(legacyCase, [MODAL_CASE])
  const directions = options.responseSpectrum?.directions
  assert.equal(directions?.length, 1)
  assert.equal(directions?.[0]?.dir, 0)
  assert.equal(
    directions?.[0]?.spectrum.kind,
    'acceleration',
    '模型层必须从顶层 legacy inline 谱补全方向谱（校验与模型同口径）',
  )
  assert.deepEqual(directions?.[0]?.spectrum.points, POINTS)
})

test('B-04：显式 directions[].spectrum 合法通过、非法形状报错（含 legacy inline）', () => {
  const baseSpec = {
    type: 'response-spectrum',
    modalCase: '模态',
    combination: 'srss',
    damping: 0.05,
    spectrumId: 9,
  }
  const valid = v8DocumentWithSpectrumCase({
    ...baseSpec,
    directions: [
      { dir: 0, factor: 1, spectrum: { points: POINTS, kind: 'acceleration' } },
    ],
  })
  assert.deepEqual(
    validateDocumentForOpen(valid).filter((issue) => issue.severity === 'error'),
    [],
    '显式且合法的 directions[].spectrum 必须通过',
  )

  const badKind = v8DocumentWithSpectrumCase({
    ...baseSpec,
    directions: [
      { dir: 0, factor: 1, spectrum: { points: POINTS, kind: 'velocity' } },
    ],
  })
  const badKindIssues = validateDocumentForOpen(badKind)
  const kindIssue = badKindIssues.find((issue) => issue.code === 'case-spectrum-invalid')
  assert.ok(
    kindIssue,
    `非法 kind 应报 case-spectrum-invalid：${badKindIssues.map((issue) => issue.code).join('、')}`,
  )
  assert.equal(kindIssue.severity, 'error')
  assert.match(kindIssue.message, /velocity/)

  const badPoints = v8DocumentWithSpectrumCase({
    ...baseSpec,
    directions: [{ dir: 0, factor: 1, spectrum: { points: [], kind: 'acceleration' } }],
  })
  assert.ok(
    validateDocumentForOpen(badPoints).some(
      (issue) => issue.code === 'analysis-response-spectrum-points-invalid',
    ),
    '空点列应复用既有谱点校验并报错',
  )

  // legacy 文档内联谱写法（`kind:'inline'` + `valueKind`）在方向上也应被接受，
  // 由模型转 IR 时归一化；否则旧文档会出现"校验能过、求解才报 kind 非法"。
  const legacyInline = v8DocumentWithSpectrumCase({
    ...baseSpec,
    directions: [
      {
        dir: 0,
        factor: 1,
        spectrum: { kind: 'inline', valueKind: 'acceleration', points: POINTS },
      },
    ],
  })
  assert.deepEqual(
    validateDocumentForOpen(legacyInline).filter((issue) => issue.severity === 'error'),
    [],
    'legacy 内联方向谱不应在文档校验被拒',
  )

  // 具名谱函数（reference）在派生层没有解析入口：必须在校验阶段明确报错，
  // 不能出现"校验通过、求解才发现解析不了"。
  const reference = v8DocumentWithSpectrumCase({
    ...baseSpec,
    directions: [
      { dir: 0, factor: 1, spectrum: { kind: 'reference', name: 'GB 谱' } },
    ],
  })
  const referenceIssue = validateDocumentForOpen(reference).find(
    (issue) => issue.code === 'case-spectrum-direction-reference-unsupported',
  )
  assert.ok(referenceIssue, 'reference 方向谱应报显式 error')
  assert.equal(referenceIssue.severity, 'error')
  assert.match(referenceIssue.message, /谱函数注册表尚未落地/)
})

test('B-04：模型层归一化 legacy inline 方向谱；畸形 directions / 条目不抛并原样留给 IR 校验', () => {
  const modalCases: readonly AnalysisCase[] = [
    { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 10, method: 'eigen' } },
  ]
  const baseSpec = {
    type: 'response-spectrum' as const,
    modalCase: '模态',
    combination: 'srss' as const,
    damping: 0.05,
    spectrum: { kind: 'inline' as const, valueKind: 'acceleration' as const, points: POINTS },
  }
  const caseWithDirections = (directions: unknown): AnalysisCase =>
    ({
      name: '反应谱',
      type: 'response-spectrum',
      spec: { ...baseSpec, directions },
    }) as unknown as AnalysisCase

  // legacy inline 方向谱 → IR 形状；显式方向谱优先（位移谱不沿用顶层加速度谱）。
  const normalized = analysisOptionsOf(
    caseWithDirections([
      {
        dir: 0,
        factor: 1,
        spectrum: { kind: 'inline', valueKind: 'displacement', points: POINTS },
      },
    ]),
    modalCases,
  )
  const normalizedDirection = normalized.responseSpectrum?.directions?.[0]
  assert.deepEqual(
    normalizedDirection?.spectrum,
    { points: POINTS, kind: 'displacement' },
    'legacy 方向谱必须转成 IR 的 { points, kind } 形状',
  )
  assert.equal(
    'valueKind' in (normalizedDirection?.spectrum ?? {}),
    false,
    'IR 方向谱不应残留 legacy valueKind',
  )

  // directions 非数组：不抛，原样透传给 IR 校验（报 directions-invalid）。
  const nonArray = analysisOptionsOf(caseWithDirections('X'), modalCases)
  const rawNonArray: unknown = nonArray.responseSpectrum?.directions
  assert.equal(rawNonArray, 'X')

  // [null] / 非对象条目：不抛，原样保留；合法的缺谱记录仍由顶层谱补全。
  const malformed = analysisOptionsOf(
    caseWithDirections([null, 42, { dir: 0 }]),
    modalCases,
  )
  const entries: unknown = malformed.responseSpectrum?.directions
  assert.ok(Array.isArray(entries), '坏条目应原样作为数组元素留给 IR 校验')
  assert.equal(entries[0], null)
  assert.equal(entries[1], 42)
  const record = entries[2] as { readonly dir?: unknown; readonly spectrum?: { readonly kind?: unknown } }
  assert.equal(record.dir, 0)
  assert.equal(record.spectrum?.kind, 'acceleration')
})

test('B-04：模型转 IR 时显式方向谱优先于顶层谱，directions 整体省略仍只生成 X 向', () => {
  const modalCases: readonly AnalysisCase[] = [
    { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 10, method: 'eigen' } },
  ]
  const explicitSpectrum = {
    points: [
      { period: 0.2, value: 3 },
      { period: 1.5, value: 0.4 },
    ],
    kind: 'displacement' as const,
  }
  const explicit = analysisOptionsOf(
    {
      name: '反应谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: '模态',
        combination: 'srss',
        damping: 0.05,
        spectrum: { kind: 'inline', valueKind: 'acceleration', points: POINTS },
        directions: [{ dir: 0, factor: 2, spectrum: explicitSpectrum }],
      },
    },
    modalCases,
  )
  assert.equal(explicit.responseSpectrum?.directions?.[0]?.factor, 2)
  assert.deepEqual(
    explicit.responseSpectrum?.directions?.[0]?.spectrum,
    explicitSpectrum,
    '显式 directions[].spectrum 必须优先于顶层解析谱',
  )

  // directions 整体省略：保持既有行为，只生成 dir=0（X 向）的一条方向。
  const omitted = analysisOptionsOf(
    {
      name: '反应谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: '模态',
        combination: 'srss',
        damping: 0.05,
        spectrum: { kind: 'inline', valueKind: 'acceleration', points: POINTS },
      },
    },
    modalCases,
  )
  assert.equal(omitted.responseSpectrum?.directions?.length, 1)
  assert.equal(omitted.responseSpectrum?.directions?.[0]?.dir, 0)
})
