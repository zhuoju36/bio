/**
 * P5.1 体块（solid）的**文档层**契约：`vertices` 的六条校验 / 告警（ADR-0030 D2）
 * 与分析路径门禁（D5）。
 *
 * 文档校验的契约是"报问题并继续"：所有畸形输入（null / 标量 / NaN / 未知结构）
 * 都必须返回问题清单，而不是抛 TypeError——只读打开一份坏文档时，用户需要看到
 * "哪里坏了"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from './document.ts'
import type { DocumentMember, DocumentRegistries, ProjectDocument } from './index.ts'
import { StructSpecializationRegistry, validateForAnalysis, validateProjectDocument } from './index.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000030')

/** 标准单位立方体的 hex8 顶点（顺序 = 内核 HEX_SIGNS，体积 +1）。 */
const HEX_CUBE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

/** 标准四面体（体积 +1/6）。 */
const TET: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

function registries(): DocumentRegistries {
  return { specializations: new StructSpecializationRegistry() }
}

function solidMember(patch: Readonly<Record<string, unknown>> = {}): DocumentMember {
  // points 省略 = 锚点自动取 vertices[0] / vertices[last]（ADR-0030 D2）。
  return {
    id: 1,
    kind: 'solid',
    materialId: 1,
    vertices: HEX_CUBE,
    ...patch,
  } as unknown as DocumentMember
}

function docWith(members: readonly unknown[]): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: 'solid 文档',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members,
    frameSections: [],
    surfaceSections: [],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  } as unknown as ProjectDocument
}

function issuesOf(member: unknown): readonly { code: string; message: string; severity: string }[] {
  return validateProjectDocument(docWith([member]), registries()).issues as readonly {
    code: string
    message: string
    severity: string
  }[]
}

function codesOf(member: unknown): readonly string[] {
  return issuesOf(member).map((issue) => issue.code)
}

test('solid 文档：hex8（8 点）/ tet4（4 点）合法，不报 vertices 问题', () => {
  for (const vertices of [HEX_CUBE, TET]) {
    const issues = issuesOf(solidMember({ vertices }))
    assert.deepEqual(
      issues.map((issue) => issue.code),
      [],
      `合法实体几何不应报问题：${issues.map((issue) => issue.message).join('\n')}`,
    )
  }
})

test('solid 文档：缺 vertices → member-vertices-required（点名 4 / 8 点与替代方案）', () => {
  const issues = issuesOf(solidMember({ vertices: undefined }))
  const issue = issues.find((candidate) => candidate.code === 'member-vertices-required')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /4 个/)
  assert.match(issue?.message ?? '', /8 个/)
  assert.match(issue?.message ?? '', /tet4/)
  assert.match(issue?.message ?? '', /hex8/)
})

test('solid 文档：顶点数不是 4 / 8 → member-vertices-count-invalid', () => {
  for (const count of [3, 5, 6, 9, 0]) {
    const vertices = Array.from({ length: count }, (_, index) => [index, 0, 0])
    const issue = issuesOf(solidMember({ vertices })).find(
      (candidate) => candidate.code === 'member-vertices-count-invalid',
    )
    assert.equal(issue?.severity, 'error', `${count} 点必须报 count-invalid`)
    assert.match(issue?.message ?? '', /4 或 8/)
  }
})

test('solid 文档：vertices 不是数组 / 顶点不是有限三维点 → 报问题且不抛异常', () => {
  for (const vertices of [null, 7, 'hex8', {}, [null], [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, NaN]]]) {
    assert.doesNotThrow(() => issuesOf(solidMember({ vertices })), `vertices=${String(vertices)} 不应抛异常`)
    const codes = codesOf(solidMember({ vertices }))
    assert.ok(
      codes.includes('member-vertices-count-invalid') || codes.includes('member-vertices-invalid'),
      `vertices=${String(vertices)} 必须报 vertices 问题，实际 ${codes.join(', ')}`,
    )
  }
})

test('solid 文档：顶点两两重合 → member-vertices-duplicate', () => {
  const vertices = HEX_CUBE.map((point) => [...point])
  vertices[1] = [...HEX_CUBE[0]!]
  const issue = issuesOf(solidMember({ vertices })).find(
    (candidate) => candidate.code === 'member-vertices-duplicate',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /第 1 个与第 2 个/)
  assert.match(issue?.message ?? '', /合并成同一结点/)
})

test('solid 文档：tet4 四点共面 → member-vertices-degenerate（零体积）', () => {
  const vertices = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
  ]
  const issue = issuesOf(solidMember({ vertices })).find(
    (candidate) => candidate.code === 'member-vertices-degenerate',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /体积为零|近零/)
  assert.match(issue?.message ?? '', /右手法则/)
})

test('solid 文档：结点顺序反了（负体积）→ member-vertices-degenerate 并点名顺序反了', () => {
  // 把顶面/底面整体互换：映射仍可逆，但 ζ 轴反向 ⇒ det J 处处为负、体积 = −1。
  // （整体倒序只是换了一套结点标签，手性不变，体积仍为正。）
  const reversed = [...HEX_CUBE.slice(4), ...HEX_CUBE.slice(0, 4)]
  const issue = issuesOf(solidMember({ vertices: reversed })).find(
    (candidate) => candidate.code === 'member-vertices-degenerate',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /负/)
  assert.match(issue?.message ?? '', /顺序反了|左手系/)
  assert.match(issue?.message ?? '', /底面 1-2-3-4/)
})

test('solid 文档：points 可省略；省略时锚点取首末顶点，不报问题', () => {
  const member = solidMember()
  const { points: _points, ...withoutPoints } = member
  assert.deepEqual(
    issuesOf(withoutPoints).map((issue) => issue.code),
    [],
    'solid 省略 points 是合法契约（锚点回退到 vertices[0] / vertices[last]）',
  )
})

test('solid 文档：显式 points 与首末顶点不一致 → member-points-vertices-mismatch', () => {
  const issue = issuesOf(
    solidMember({
      points: [
        [0, 0, 0],
        [9, 9, 9],
      ],
    }),
  ).find((candidate) => candidate.code === 'member-points-vertices-mismatch')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /vertices\[0\]/)
  assert.match(issue?.message ?? '', /vertices\[7\]/)
})

test('solid 文档：显式 points 超过 2 个 → member-points-invalid', () => {
  const issue = issuesOf(
    solidMember({
      points: [
        [0, 0, 0],
        [0, 0, 0],
        [1, 1, 1],
      ],
    }),
  ).find((candidate) => candidate.code === 'member-points-invalid')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /恰好 2 个/)
})

test('solid 文档：非 solid 带 vertices → member-vertices-ignored（warning，不阻断）', () => {
  const frame = {
    id: 2,
    kind: 'frame',
    materialId: 1,
    points: [
      [0, 0, 0],
      [1, 0, 0],
    ],
    vertices: HEX_CUBE,
  }
  const issue = issuesOf(frame).find((candidate) => candidate.code === 'member-vertices-ignored')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /kind=solid/)
  assert.equal(validateProjectDocument(docWith([frame]), registries()).ok, true)
})

test('solid 文档：带 sectionId → member-section-ignored（warning，不参与刚度）', () => {
  const issue = issuesOf(solidMember({ sectionId: 99 })).find(
    (candidate) => candidate.code === 'member-section-ignored',
  )
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /不会读取截面/)
})

test('分析级校验：8 顶点 solid + 非线性静力 → 允许（派生 hex8-tl）', () => {
  const doc = {
    ...docWith([solidMember()]),
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [],
        spec: { type: 'nonlinear-static' },
      },
    ],
  } as unknown as ProjectDocument
  const codes = validateForAnalysis(doc, registries()).issues.map((issue) => issue.code)
  assert.equal(codes.includes('solid-analysis-unsupported'), false)
  assert.equal(codes.includes('solid-tet4-nonlinear-unsupported'), false)
})

test('分析级校验：4 顶点 solid + 非线性静力 → solid-tet4-nonlinear-unsupported（给替代）', () => {
  const tet = {
    ...solidMember(),
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0.5, 0.5, 1],
    ],
  }
  const doc = {
    ...docWith([tet]),
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [],
        spec: { type: 'nonlinear-static' },
      },
    ],
  } as unknown as ProjectDocument
  const issue = validateForAnalysis(doc, registries()).issues.find(
    (candidate) => candidate.code === 'solid-tet4-nonlinear-unsupported',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /六面体/)
  assert.match(issue?.message ?? '', /linear-static|线性静力/)
})

test('分析级校验：solid + P-Δ / 屈曲 / 时程 → solid-analysis-unsupported（点名 P5.2）', () => {
  for (const type of ['buckling', 'time-history']) {
    const doc = {
      ...docWith([solidMember()]),
      loadCases: [{ name: type, type, loads: [], spec: { type } }],
    } as unknown as ProjectDocument
    const issue = validateForAnalysis(doc, registries()).issues.find(
      (candidate) => candidate.code === 'solid-analysis-unsupported',
    )
    assert.equal(issue?.severity, 'error', `${type} 必须拒绝实体`)
    assert.match(issue?.message ?? '', /P5\.2/)
  }
  // p-delta 是 nonlinear-static 的一种 solution：文档层也要拒绝。
  const pDelta = {
    ...docWith([solidMember()]),
    loadCases: [
      {
        name: 'p-delta',
        type: 'nonlinear-static',
        loads: [],
        spec: { type: 'nonlinear-static', solution: 'p-delta' },
      },
    ],
  } as unknown as ProjectDocument
  assert.ok(
    validateForAnalysis(pDelta, registries()).issues.some(
      (candidate) => candidate.code === 'solid-analysis-unsupported',
    ),
    'p-delta 没有实体装配路径',
  )
})

test('分析级校验：solid + 线性静力 / 模态不报路径问题', () => {
  for (const type of ['linear-static', 'modal']) {
    const doc = {
      ...docWith([solidMember()]),
      loadCases: [
        {
          name: type,
          type,
          loads: [],
          spec: type === 'modal' ? { type: 'modal', numModes: 3 } : { type: 'linear-static' },
        },
      ],
    } as unknown as ProjectDocument
    const codes = validateForAnalysis(doc, registries()).issues.map((issue) => issue.code)
    assert.equal(codes.includes('solid-analysis-unsupported'), false, `${type} 不应报路径问题`)
  }
})
