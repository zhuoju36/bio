import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_V8 } from './document.ts'
import type { CableSection, ProjectDocumentV8, StructMaterial } from './document.ts'
import { validateProjectDocumentV8 } from './validate-document.ts'

/**
 * P4-A 索（Cable）契约：`kind: 'cable'` + `CableSection` + `prestrain`。
 *
 * 这些用例锁的是**文档层**的判定，不是求解：
 *  - cable 必须恰好 2 结点、引用 `cableSections`（不能借用 frame 截面）；
 *  - 索截面只有 materialId + area（无 I / J / parts / thickness）；
 *  - 预应变 ε0 只属于 cable，必须有限且 > −1；
 *  - 框架专属字段（释放 / 刚臂 / 变截面 / 塑性铰 / beta / 分段 / 内部连接点）
 *    出现在 cable 上必须是 error，不能静默忽略。
 */

const MATERIAL: StructMaterial = {
  id: 'mat-1',
  name: '索钢',
  kind: 'steel',
  elastic: { E: 2.0e8, nu: 0.3, density: 78.5 },
}

const FRAME_SECTION = {
  id: 'sec-1',
  name: '梁',
  family: 'frame' as const,
  kind: 'uniform' as const,
  parts: [
    { id: 'part-1', role: 'steel' as const, materialId: 'mat-1', shape: 'rect' as const, width: 0.3, height: 0.6 },
  ],
}

const CABLE_SECTION: CableSection = {
  id: 'sec-2',
  name: '主索',
  family: 'cable',
  materialId: 'mat-1',
  area: 0.002,
}

function documentWith(
  overrides: Partial<ProjectDocumentV8> = {},
  cableOverrides: Partial<CableSection> = {},
  memberOverrides: Record<string, unknown> = {},
): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: encodeIfcGuid('00000000-0000-4000-8000-0000000000a1'),
    name: '索契约',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [10, 0, 0] },
    ],
    members: [
      { id: 1, kind: 'cable', joints: [1, 2], sectionId: 'sec-2', ...memberOverrides },
    ],
    frameSections: [FRAME_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [{ ...CABLE_SECTION, ...cableOverrides }],
    materials: [MATERIAL],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

function codes(doc: ProjectDocumentV8): readonly string[] {
  return validateProjectDocumentV8(doc).issues.map((issue) => issue.code)
}

test('合法索文档：2 结点 + cableSections + 预应变通过校验', () => {
  const report = validateProjectDocumentV8(
    documentWith({}, {}, { prestrain: -0.002 }),
  )
  assert.deepEqual(report.issues, [])
  assert.equal(report.ok, true)
})

test('索截面 area 必须为正的有限数（m²）', () => {
  assert.ok(codes(documentWith({}, { area: 0 })).includes('section-area-invalid'))
  assert.ok(codes(documentWith({}, { area: Number.NaN })).includes('section-area-invalid'))
  assert.ok(codes(documentWith({}, { area: -1 })).includes('section-area-invalid'))
})

test('索截面不能带 I / J / parts / thickness 字段', () => {
  const section = { ...CABLE_SECTION, parts: [] } as unknown as CableSection
  const doc = documentWith({ cableSections: [section] })
  assert.ok(codes(doc).includes('cable-section-field-not-applicable'))
})

test('索构件引用框架截面 → section-kind-mismatch（不能借用 I / J）', () => {
  const doc = documentWith({}, {}, { sectionId: 'sec-1' })
  assert.ok(codes(doc).includes('section-kind-mismatch'))
})

test('索构件引用不存在的索截面 → member-section-missing', () => {
  const doc = documentWith({}, {}, { sectionId: 'sec-404' })
  assert.ok(codes(doc).includes('member-section-missing'))
})

test('索截面 id 与框架截面重复 → section-duplicate（四族共享 id 空间）', () => {
  const doc = documentWith({ cableSections: [{ ...CABLE_SECTION, id: 'sec-1' }] }, {}, { sectionId: 'sec-1' })
  assert.ok(codes(doc).includes('section-duplicate'))
})

test('预应变：只属于 cable；非 cable 上出现 → prestrain-not-applicable', () => {
  const base = documentWith()
  const frameMember = { id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1', prestrain: -0.001 }
  const doc = { ...base, members: [frameMember] } as unknown as ProjectDocumentV8
  assert.ok(codes(doc).includes('prestrain-not-applicable'))
})

test('预应变：ε0 ≤ −1 非法（无应力长度 ≤ 0）', () => {
  assert.ok(codes(documentWith({}, {}, { prestrain: -1 })).includes('cable-prestrain-out-of-range'))
  assert.ok(codes(documentWith({}, {}, { prestrain: -1.5 })).includes('cable-prestrain-out-of-range'))
})

test('预应变：NaN / Infinity / 字符串 → cable-prestrain-invalid', () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, '0.001']) {
    assert.ok(
      codes(documentWith({}, {}, { prestrain: value })).includes('cable-prestrain-invalid'),
      `prestrain=${String(value)} 必须报 cable-prestrain-invalid`,
    )
  }
})

test('索上的框架专属字段逐项显式拒绝（不静默忽略）', () => {
  const forbidden: readonly [string, unknown][] = [
    ['releases', { j: ['ry'] }],
    ['offsets', { i: [0.1, 0, 0] }],
    ['taper', { kind: 'linear', stations: [] }],
    ['taperSegments', 3],
    ['segments', 2],
    ['beta', 0.3],
    ['plasticHinge', { i: { my: 1 } }],
    ['surface', { behavior: 'shell' }],
    ['interiorJoints', [2]],
    ['stiffness', [1, 1, 1, 1, 1, 1]],
  ]
  for (const [key, value] of forbidden) {
    const doc = documentWith({}, {}, { [key]: value })
    assert.ok(
      codes(doc).includes('cable-field-not-applicable'),
      `cable.${key} 必须报 cable-field-not-applicable`,
    )
  }
})

test('索必须是 2 个结点（多段请拆成多根索构件）', () => {
  const base = documentWith()
  const doc = {
    ...base,
    nextJointId: 4,
    joints: [...base.joints, { id: 3, coords: [5, 0, 0] }],
    members: [{ id: 1, kind: 'cable', joints: [1, 2, 3], sectionId: 'sec-2' }],
  } as ProjectDocumentV8
  assert.ok(codes(doc).includes('member-joints-count-invalid'))
})

test('索两端坐标重合 → member-degenerate（零长度单元）', () => {
  const base = documentWith()
  const doc = {
    ...base,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 0] },
    ],
  } as ProjectDocumentV8
  assert.ok(codes(doc).includes('member-degenerate'))
})
