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

/**
 * 矩形虚面 + 四条边上的梁；`b/a >= 2` 为自动单向板（不切分），否则双向板。
 * `distribution` 可显式指定单向 / 双向（ADR-0077 按荷载指派）。
 */
function virtualFaceDocument(options: {
  readonly width: number
    readonly height: number
    readonly segments?: number
    readonly withCase?: boolean
    readonly stageOnly?: boolean
    readonly distribution?: 'one-way' | 'two-way'
  }): ProjectDocument {
  const { width, height, segments, withCase = true, stageOnly = false, distribution } = options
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
      loads: [
        {
          kind: 'surface',
          member: 20,
          direction: 'global-Z',
          q: -10_000,
          ...(distribution === undefined
            ? {}
            : { transfer: { target: 'frames' as const, distribution } }),
        },
      ],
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

/* ─────────────── 单向（one-way）条带法内部折点（B-02） ─────────────── */

/**
 * 非矩形凸虚面（梯形）+ 四条边上的梁；`segmentsOn` 指定哪些边梁声明 segments>1。
 *
 * 角点 `[(0,0),(4,0),(4,4),(1,3)]` 在局部 `v`（Y）轴下：边 11（(4,0)→(4,4)）
 * 的 `v` 区间含角点 `(1,3)`，所以 one-way 条带法在 t=0.75 处给边 11 一个内部折点；
 * 其余三条边的 `v` 区间只含端点，不产生内部折点。
 */
function oneWayTrapezoidDocument(
  options: { readonly segmentsOn?: readonly number[] } = {},
): ProjectDocument {
  const segmentIds = new Set(options.segmentsOn ?? [])
  const face: DocumentMember = {
    id: 20,
    kind: 'surface',
    surface: { behavior: 'none' },
    points: [
      [0, 0, 0],
      [4, 4, 0],
    ],
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [1, 3, 0],
    ],
    sectionId: 4,
    materialId: 2,
  }
  const withSegments = (id: number, points: [[number, number, number], [number, number, number]]): DocumentMember =>
    frame({
      id,
      points,
      ...(segmentIds.has(id) ? { segments: 2 } : {}),
    })
  const edges: readonly DocumentMember[] = [
    withSegments(10, [
      [0, 0, 0],
      [4, 0, 0],
    ]),
    withSegments(11, [
      [4, 0, 0],
      [4, 4, 0],
    ]),
    withSegments(12, [
      [4, 4, 0],
      [1, 3, 0],
    ]),
    withSegments(13, [
      [1, 3, 0],
      [0, 0, 0],
    ]),
  ]
  const patterns: readonly LoadPattern[] = [
    {
      id: 30,
      name: '楼面恒载',
      kind: 'dead',
      loads: [
        {
          kind: 'surface',
          member: 20,
          direction: 'global-Z',
          q: -10_000,
          transfer: { target: 'frames', distribution: 'one-way' },
        },
      ],
    },
  ]
  return documentOf([face, ...edges], {
    frameSections: [FRAME_SECTION],
    surfaceSections: [SHELL_SECTION],
    patterns,
    loadCases: [caseOf('楼面恒载')],
  })
}

test('非矩形 one-way（梯形，边 11 内部折点 t=0.75）+ 边梁 segments>1 → 报切分冲突', () => {
  const issues = segmentsIssues(oneWayTrapezoidDocument({ segmentsOn: [11] }))
  const conflict = issues.find(
    (candidate) => candidate.code === 'member-segments-load-only-split-conflict',
  )
  assert.equal(conflict?.severity, 'error')
  assert.equal(conflict?.subject, 11, '只有带内部折点的边 11 应被标记')
  assert.match(conflict?.message ?? '', /虚面导荷|单向/)
})

test('非矩形 one-way：只标记确有内部折点的边梁，其余边 segments>1 不报冲突', () => {
  // 边 10 / 12 / 13 没有内部折点，即使声明 segments 也不应报冲突。
  assert.deepEqual(segmentsIssues(oneWayTrapezoidDocument({ segmentsOn: [10, 12, 13] })), [])
  // 四条边都声明 segments：仍只有边 11 被标记（集合不因边上无折点而扩大）。
  const all = segmentsIssues(oneWayTrapezoidDocument({ segmentsOn: [10, 11, 12, 13] }))
  assert.deepEqual(
    all.map((issue) => issue.subject),
    [11],
  )
})

test('矩形 one-way 无内部折点：边梁 segments>1 不报切分冲突', () => {
  assert.deepEqual(
    segmentsIssues(
      virtualFaceDocument({
        width: 4,
        height: 4,
        segments: 2,
        distribution: 'one-way',
      }),
    ),
    [],
  )
})

test('矩形 two-way 原行为不变：显式 two-way + 边梁 segments>1 仍报切分冲突', () => {
  const issue = segmentsIssues(
    virtualFaceDocument({
      width: 4,
      height: 4,
      segments: 2,
      distribution: 'two-way',
    }),
  ).find((candidate) => candidate.code === 'member-segments-load-only-split-conflict')
  assert.equal(issue?.severity, 'error')
})

test('同一双向板样式被多个工况重复引用：切分集合与冲突构件语义不变', () => {
  const base = virtualFaceDocument({
    width: 4,
    height: 4,
    segments: 2,
    distribution: 'two-way',
  })
  const firstCase = base.loadCases[0]
  assert.ok(firstCase)
  const repeated: ProjectDocument = {
    ...base,
    loadCases: [
      firstCase,
      {
        name: '工况 2',
        type: 'linear-static',
        loads: [{ pattern: '楼面恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
      {
        name: '工况 3',
        type: 'linear-static',
        loads: [{ pattern: '楼面恒载', factor: 2 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
  const conflictMemberIds = (document: ProjectDocument): readonly number[] =>
    issuesOf(document)
      .filter((issue) => issue.code === 'member-segments-load-only-split-conflict')
      .map((issue) => Number(issue.subject))
      .sort((left, right) => left - right)
  assert.deepEqual(
    conflictMemberIds(repeated),
    conflictMemberIds(base),
    '重复引用同一样式不应改变切分集合（语义不变）',
  )
})

test('虚面导荷切分的空间预筛：AABB 重叠但不在边上的杆、远端杆、超长 always 桶杆均不误判', () => {
  const base = virtualFaceDocument({ width: 4, height: 4, segments: 2 })
  const conflictIds = (document: ProjectDocument): readonly number[] =>
    issuesOf(document)
      .filter((issue) => issue.code === 'member-segments-load-only-split-conflict')
      .map((issue) => Number(issue.subject))
      .sort((left, right) => left - right)
  const baseIds = conflictIds(base)
  assert.ok(baseIds.length > 0, '基础双向板周边梁应被识别为切分构件')

  const decoys: readonly DocumentMember[] = [
    // 1. 远离板区域（包围盒与板完全不相交）
    frame({ id: 101, points: [[500, 500, 0], [508, 500, 0]], segments: 2 }),
    // 2. 平面外抬高 2 m：AABB 的 x/y 与面内部重叠，但垂直距离 2 m 远超容差
    frame({ id: 102, points: [[1, 2, 2], [3, 2, 2]], segments: 2 }),
    // 3. 超长杆（可能跨格超限进入 always 桶）：AABB 跨全模型但远离任何面边
    frame({ id: 103, points: [[-2000, 100, 0], [2000, 100, 0]], segments: 2 }),
  ]
  const augmented: ProjectDocument = {
    ...base,
    members: [...base.members, ...decoys],
    nextId: 200,
  }
  assert.deepEqual(conflictIds(augmented), baseIds)
})
