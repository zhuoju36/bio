/**
 * P4-A 索（cable）UI 数据层：截面草稿 / 校验、模型树独立组、结果表轴力。
 *
 * 只测纯函数（不挂 DOM）：对话框、树的渲染层只是消费这些结果。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SECTION_KIND_OPTIONS,
  blankSectionDraft,
  sectionDraftOf,
  validateSectionDraft,
} from '../definitions-model.js'
import { buildModelTree } from '../model-tree.js'
import {
  RESULT_COMPONENTS,
  componentExtremesReport,
} from '../results-components.js'

const MATERIAL = {
  id: 'mat-1',
  name: '索钢',
  kind: 'steel',
  elastic: { E: 2.0e8, nu: 0.3, density: 78.5 },
}

const CABLE_SECTION = {
  id: 'sec-1',
  name: '主索 φ50',
  family: 'cable',
  materialId: 'mat-1',
  area: 0.0019635,
}

function cableDocument() {
  return {
    formatVersion: 8,
    guid: '00000000-0000-4000-8000-0000000000a1',
    name: '索 UI',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 2,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [10, 0, 0], support: { preset: 'fixed' } },
    ],
    members: [
      { id: 1, kind: 'cable', joints: [1, 2], sectionId: 'sec-1', prestrain: -0.002 },
    ],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [CABLE_SECTION],
    materials: [MATERIAL],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test('定义类别：索截面是第四个入口', () => {
  assert.deepEqual(
    SECTION_KIND_OPTIONS.map((item) => item.value),
    ['frame', 'surface', 'solid', 'cable'],
  )
})

test('索截面草稿：只有材料 + 面积（无 parts / 厚度 / I / J）', () => {
  const draft = blankSectionDraft('cable')
  assert.deepEqual(draft, {
    name: '',
    category: 'cable',
    materialId: '',
    areaMm2: '',
  })
  assert.equal('parts' in draft, false)
  assert.equal('thickness' in draft, false)
})

test('索截面校验：面积 mm² → m²；材料必选；面积必须为正', () => {
  const ok = validateSectionDraft(
    { name: '主索', category: 'cable', materialId: 'mat-1', areaMm2: '1963.5' },
    { materials: [MATERIAL], sections: [], category: 'cable' },
  )
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.values.family, 'cable')
  assert.equal(ok.values.materialId, 'mat-1')
  // 1963.5 mm² = 0.0019635 m²
  assert.ok(Math.abs(ok.values.area - 0.0019635) < 1e-12)
  assert.equal('parts' in ok.values, false)

  const noMaterial = validateSectionDraft(
    { name: '主索', category: 'cable', materialId: '', areaMm2: '1500' },
    { materials: [MATERIAL], category: 'cable' },
  )
  assert.ok(noMaterial.errors.some((error) => error.field === 'materialId'))

  for (const areaMm2 of ['', '0', '-1', 'abc']) {
    const invalid = validateSectionDraft(
      { name: '主索', category: 'cable', materialId: 'mat-1', areaMm2 },
      { materials: [MATERIAL], category: 'cable' },
    )
    assert.ok(
      invalid.errors.some((error) => error.field === 'areaMm2'),
      `面积 ${JSON.stringify(areaMm2)} 必须是 areaMm2 错误`,
    )
  }
})

test('索截面草稿往返：v8 截面 → 草稿 → 校验值（area 保持 m²）', () => {
  const draft = sectionDraftOf(CABLE_SECTION, 'cable')
  assert.equal(draft.category, 'cable')
  assert.equal(draft.materialId, 'mat-1')
  assert.equal(draft.areaMm2, '1963.5')
  const validation = validateSectionDraft(
    { ...draft, name: '主索 φ50' },
    { materials: [MATERIAL], sections: [], category: 'cable' },
  )
  assert.deepEqual(validation.errors, [])
  assert.ok(Math.abs(validation.values.area - CABLE_SECTION.area) < 1e-12)
})

test('索截面草稿往返：默认 Φ20 的 π·0.01² 面积不因显示精度改变', () => {
  const area = Math.PI * 0.01 ** 2
  const draft = sectionDraftOf(
    { id: 'sec-4', name: '索 Φ20', family: 'cable', materialId: 'mat-1', area },
    'cable',
  )
  const validation = validateSectionDraft(
    { ...draft, name: '索 Φ20' },
    { materials: [MATERIAL], sections: [], category: 'cable' },
  )
  assert.deepEqual(validation.errors, [])
  assert.ok(
    Math.abs(validation.values.area - area) < 1e-15,
    `面积往返不应失真：${validation.values.area} vs ${area}`,
  )
})

test('索截面校验：未选材料与材料引用缺失给出不同提示', () => {
  const missingSelection = validateSectionDraft(
    { name: '主索', category: 'cable', materialId: '', areaMm2: '1000' },
    { materials: [MATERIAL], category: 'cable' },
  )
  assert.match(
    missingSelection.errors.find((error) => error.field === 'materialId')?.message ?? '',
    /必须选择材料/u,
  )
  const dangling = validateSectionDraft(
    { name: '主索', category: 'cable', materialId: 'mat-missing', areaMm2: '1000' },
    { materials: [MATERIAL], category: 'cable' },
  )
  assert.match(
    dangling.errors.find((error) => error.field === 'materialId')?.message ?? '',
    /材料 #mat-missing 不存在，请重新选择/u,
  )
})

test('模型树：索独立成「索」组（与框架分开），行显示面积 / 预应变', () => {
  const tree = buildModelTree({ document: cableDocument() })
  const cables = tree.groups.find((group) => group.key === 'cables')
  assert.ok(cables, '必须有 cables 组')
  assert.equal(cables.count, 1)
  assert.equal(
    tree.groups.find((group) => group.key === 'members').count,
    0,
    '索不进框架组',
  )
  const row = cables.items[0]
  assert.equal(row.kind, 'member')
  assert.equal(row.memberKind, 'cable')
  assert.match(row.label, /索/)
  assert.match(row.detail, /mm²/)
  assert.match(row.detail, /ε0 -0\.002/)
})

test('模型树：索截面行读取 cableSections 的引用数', () => {
  const tree = buildModelTree({
    document: cableDocument(),
    definitionsUsage: {
      materials: {},
      frameSections: {},
      surfaceSections: {},
      solidSections: {},
      cableSections: { 'sec-1': 1 },
    },
  })
  const group = tree.groups.find((item) => item.key === 'cable-sections')
  assert.ok(group, '必须有 cable-sections 组')
  assert.equal(group.items[0].detail, '被 1 次引用')
})

test('结果表「按分量」N：把 cable 段的 j 端平动分量范数作为轴力', () => {
  // 3D cable：j 端平动 = N·n；取 n=(1,0,0)、N=12345 N ⇒ 段值 [0,0,0, 12345,0,0]。
  const caseResult = {
    globalEndForces: {
      values: new Float64Array([0, 0, 0, 12345, 0, 0]),
      offsets: new Uint32Array([0, 6]),
      elementIds: new Uint32Array([7]),
      bases: ['global'],
      types: ['cable'],
    },
  }
  const report = componentExtremesReport(caseResult, new Map([[3, [7]]]), 'N')
  assert.equal(report.problem, null)
  assert.equal(report.rows.length, 1)
  assert.equal(report.rows[0].memberId, 3)
  assert.equal(report.rows[0].elementId, 7)
  assert.ok(Math.abs(report.rows[0].value - 12345) < 1e-9)
})

test('结果表：cable 段不影响其它分量（M / V 对索不适用，不硬凑）', () => {
  const caseResult = {
    globalEndForces: {
      values: new Float64Array([0, 0, 0, 12345, 0, 0]),
      offsets: new Uint32Array([0, 6]),
      elementIds: new Uint32Array([7]),
      bases: ['global'],
      types: ['cable'],
    },
  }
  const report = componentExtremesReport(caseResult, new Map([[3, [7]]]), 'M_w')
  assert.equal(report.rows.length, 0, '索没有弯矩，不产生 M_w 行')
  assert.ok(RESULT_COMPONENTS.includes('N'))
})
