/**
 * 构件级细分段数 `DocumentMember.segments` 的文档校验。
 *
 * 契约：
 *  - 只对 `frame` 有意义；面 / 体块带该字段 → error；
 *  - 合法值 1–64 的整数；1 与省略等价（写入规范化删除，校验不报错）；
 *  - 与 `taper`（变截面自带分段）和**双向板虚面导荷切分**互斥，本期 fail-closed。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  StructSpecializationRegistry,
  validateProjectDocument,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentIssue,
  DocumentLoadCase,
  DocumentMember,
  LoadPattern,
  ProjectDocument,
  FrameSectionDef,
  SurfaceSectionDef,
} from '@building-in-one/bio-struct-analysis'

const FRAME_SECTION: FrameSectionDef = {
  id: 1,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const TIP_SECTION: FrameSectionDef = {
  id: 3,
  name: '梁端 300×300',
  shape: 'rect',
  params: { b: 0.3, h: 0.3 },
}
const SHELL_SECTION: SurfaceSectionDef = {
  id: 4,
  name: '板 t=200',
  params: { thickness: 0.2 },
}

function documentOf(
  members: readonly DocumentMember[],
  options: {
    readonly frameSections?: readonly FrameSectionDef[]
    readonly surfaceSections?: readonly SurfaceSectionDef[]
    readonly patterns?: readonly LoadPattern[]
    readonly loadCases?: readonly DocumentLoadCase[]
  } = {},
): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '构件级细分校验',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members,
    frameSections: options.frameSections ?? [FRAME_SECTION],
    surfaceSections: options.surfaceSections ?? [],
    materials: [{ id: 2, name: 'S355', kind: 'steel', E: 2.1e11, density: 7850 }],
    groups: [],
    supports: [],
    patterns: options.patterns ?? [],
    loadCases: options.loadCases ?? [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function frame(overrides: Partial<DocumentMember> = {}): DocumentMember {
  return {
    id: 1,
    kind: 'frame',
    points: [
      [0, 0, 0],
      [8, 0, 0],
    ],
    sectionId: 1,
    materialId: 2,
    ...overrides,
  }
}

function issuesOf(document: ProjectDocument): readonly DocumentIssue[] {
  return validateProjectDocument(document, {
    specializations: new StructSpecializationRegistry(),
  }).issues
}

function segmentsIssues(document: ProjectDocument): readonly DocumentIssue[] {
  return issuesOf(document).filter((issue) => issue.code.startsWith('member-segments'))
}

function caseOf(patternName: string): DocumentLoadCase {
  return {
    name: '楼面工况',
    type: 'linear-static',
    loads: [{ pattern: patternName, factor: 1 }],
    spec: { type: 'linear-static' },
  } as DocumentLoadCase
}

/* ───────────────────────── 基本值域 ───────────────────────── */

test('segments=4 的 frame：文档自洽，没有 member-segments 问题', () => {
  const report = validateProjectDocument(documentOf([frame({ segments: 4 })]), {
    specializations: new StructSpecializationRegistry(),
  })
  assert.equal(report.ok, true, report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'))
  assert.deepEqual(segmentsIssues(documentOf([frame({ segments: 4 })])), [])
})

test('segments=1 与省略等价：合法，且不报 warning', () => {
  assert.deepEqual(segmentsIssues(documentOf([frame({ segments: 1 })])), [])
  assert.deepEqual(segmentsIssues(documentOf([frame()])), [])
})

test('segments 非整数 / 越界 / NaN / 字符串 → member-segments-invalid（error）', () => {
  for (const value of [0, 65, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '4']) {
    const issues = segmentsIssues(
      documentOf([frame({ segments: value as unknown as number })]),
    )
    const issue = issues.find((candidate) => candidate.code === 'member-segments-invalid')
    assert.equal(issue?.severity, 'error', `segments=${String(value)} 必须报 error`)
    assert.match(issue?.message ?? '', /1.*64|1–64/)
  }
})

test('面 / 体块带 segments → member-segments-not-applicable（error）', () => {
  const surface: DocumentMember = {
    id: 1,
    kind: 'surface',
    points: [
      [0, 0, 0],
      [4, 3, 0],
    ],
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 3, 0],
      [0, 3, 0],
    ],
    sectionId: 4,
    materialId: 2,
    surface: { behavior: 'shell' },
    segments: 2,
  }
  const issue = segmentsIssues(
    documentOf([surface], { surfaceSections: [SHELL_SECTION] }),
  ).find((candidate) => candidate.code === 'member-segments-not-applicable')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /frame/)
})

/* ───────────────────────── 与变截面互斥 ───────────────────────── */

test('taper + segments>1 → member-segments-taper-conflict（error，消息说明只保留一种）', () => {
  const tapered = frame({
    segments: 2,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 1 },
        { at: 1, sectionId: 3 },
      ],
    },
  })
  const issue = segmentsIssues(
    documentOf([tapered], { frameSections: [FRAME_SECTION, TIP_SECTION] }),
  ).find((candidate) => candidate.code === 'member-segments-taper-conflict')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /变截面/)
  assert.match(issue?.message ?? '', /只保留一种/)
})

test('taper + segments=1：不触发冲突（1 与省略等价）', () => {
  const tapered = frame({
    segments: 1,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 1 },
        { at: 1, sectionId: 3 },
      ],
    },
  })
  assert.deepEqual(
    segmentsIssues(documentOf([tapered], { frameSections: [FRAME_SECTION, TIP_SECTION] })),
    [],
  )
})

/* ───────────────────────── 与双向板虚面导荷互斥 ───────────────────────── */

/** 矩形虚面 + 四条边上的梁；`b/a >= 2` 为单向板（不切分），否则双向板。 */
function virtualFaceDocument(options: {
  readonly width: number
    readonly height: number
    readonly segments?: number
    readonly withCase?: boolean
    readonly stageOnly?: boolean
  }): ProjectDocument {
  const { width, height, segments, withCase = true, stageOnly = false } = options
  const face: DocumentMember = {
    id: 20,
    kind: 'surface',
    surface: { behavior: 'none' },
    points: [
      [0, 0, 0],
      [width, height, 0],
    ],
    corners: [
      [0, 0, 0],
      [width, 0, 0],
      [width, height, 0],
      [0, height, 0],
    ],
    sectionId: 4,
    materialId: 2,
  }
  const edges: DocumentMember[] = [
    frame({
      id: 10,
      points: [
        [0, 0, 0],
        [width, 0, 0],
      ],
      ...(segments === undefined ? {} : { segments }),
    }),
    frame({
      id: 11,
      points: [
        [width, 0, 0],
        [width, height, 0],
      ],
    }),
    frame({
      id: 12,
      points: [
        [width, height, 0],
        [0, height, 0],
      ],
    }),
    frame({
      id: 13,
      points: [
        [0, height, 0],
        [0, 0, 0],
      ],
    }),
  ]
  const patterns: readonly LoadPattern[] = [
    {
      id: 30,
      name: '楼面恒载',
      kind: 'dead',
      loads: [{ kind: 'surface', member: 20, direction: 'global-Z', q: -10_000 }],
    },
  ]
  return documentOf([face, ...edges], {
    frameSections: [FRAME_SECTION],
    surfaceSections: [SHELL_SECTION],
    patterns,
    loadCases: !withCase
      ? []
      : stageOnly
        ? [
            {
              name: '施工',
              type: 'staged-construction',
              spec: {
                type: 'staged-construction',
                stages: [
                  {
                    name: '一次建成',
                    activates: [10, 11, 12, 13],
                    loads: [{ pattern: '楼面恒载', factor: 1 }],
                  },
                ],
              },
            } as DocumentLoadCase,
          ]
        : [caseOf('楼面恒载')],
  })
}

test('双向板（b/a = 1）虚面导荷 + 边梁 segments>1 → member-segments-load-only-split-conflict', () => {
  const issue = segmentsIssues(
    virtualFaceDocument({ width: 4, height: 4, segments: 2 }),
  ).find((candidate) => candidate.code === 'member-segments-load-only-split-conflict')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /双向板|虚面导荷/)
  assert.match(issue?.message ?? '', /只保留一种/)
})

test('单向板（b/a >= 2）虚面导荷不切分：边梁 segments>1 不报冲突', () => {
  assert.deepEqual(
    segmentsIssues(virtualFaceDocument({ width: 2, height: 8, segments: 2 })),
    [],
  )
})

test('仅施工阶段引用双向板样式 + 边梁 segments>1 → 仍报切分冲突', () => {
  const issue = segmentsIssues(
    virtualFaceDocument({ width: 4, height: 4, segments: 2, stageOnly: true }),
  ).find((candidate) => candidate.code === 'member-segments-load-only-split-conflict')
  assert.equal(issue?.severity, 'error')
})

test('虚面未被任何工况引用：不参与导荷切分，边上 segments>1 不报冲突', () => {
  assert.deepEqual(
    segmentsIssues(virtualFaceDocument({ width: 4, height: 4, segments: 2, withCase: false })),
    [],
  )
})
