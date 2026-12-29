import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import type { ValueSpec } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE, NODE_SNAP_TOLERANCE, allocateEntityId } from './document.ts'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  DiscretizationSettings,
  DocumentMember,
  Group,
  Load,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  FrameSectionDef,
  SurfaceSectionDef,
  Support,
  LocalAxes,
} from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue, DocumentRegistries } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000001')

/**
 * 一份自洽的最小文档：门式刚架（梁 + 柱）。
 *
 * v2 起荷载分两级：`patterns` 持有实际荷载（一个恒载线荷载样式、一个活载结点荷载样式），
 * `loadCases` 只按系数引用样式。组合、分组、支座各一个。
 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: '门式刚架示例',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: ['multistory'],
    codes: ['gb-building'],
    // 现有最大 id 是 2；nextId 指向"下一个可用"。
    nextId: 3,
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
      {
        id: 2,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        sectionId: 2,
        materialId: 1,
      },
    ],
    frameSections: [
      { id: 1, name: 'KL-1 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
      { id: 2, name: 'KZ-1 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [],
    materials: [
      {
        id: 1,
        name: 'C30',
        kind: 'concrete',
        E: 3e10,
        nu: 0.2,
        density: 2500,
        origin: { kind: 'manual', note: 'GB 50010-2010 表 4.1.5（示例，仅溯源）' },
      },
    ],
    groups: [{ id: 1, kind: 'storey', name: '1F', order: 0, attributes: { elevation: 0 } }],
    supports: [
      {
        id: 1,
        target: { kind: 'member-end', member: 2, end: 'i' },
        preset: 'fixed',
        fixed: 0b111111,
      },
    ],
    patterns: [
      {
        id: 1,
        name: '恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
      },
      {
        id: 2,
        name: '活载样式',
        kind: 'live',
        // 锚在梁的 j 端；派生时与共享该端点的构件合并到同一结点。
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } }],
      },
    ],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '活载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
    ],
    analysisConfig: {
      
      // 模型级只保留壳网格目标边长（`segmentsPerMember` 已在 v5 删除，
      // 构件细分将来是构件级设置）：基文档用空对象，让不相关的用例继续只检查
      // 它们自己的判据。
      discretization: {},
      assumptions: { rigidDiaphragm: true, planeSection: true, slabInplaneStiffness: true },
    },
  }
}

/** 装好多高层特化（认识 `storey`）的 profile。 */
function baseRegistries(): DocumentRegistries {
  const specializations = new StructSpecializationRegistry()
  specializations.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: { elevation: { type: 'number', description: '层标高（米）' } },
        resolve: () => [1, 2],
      },
    ],
  })
  return { specializations }
}

/** 一条来自材料库的快照（导入即快照：物理量已完整写入文档）。 */
function libraryMaterial(
  id: number,
  entryId: string,
  E: number,
  libraryVersion = '2024-11',
): MaterialDef {
  return {
    id,
    name: entryId,
    kind: 'concrete',
    E,
    nu: 0.2,
    density: 2500,
    origin: { kind: 'library', libraryId: 'gb-basic', libraryVersion, entryId },
  }
}

/** 一条来自截面库的快照（导入即快照：形状/参数已完整写入文档）。 */
function librarySection(
  id: number,
  entryId: string,
  libraryVersion = '2024-11',
): FrameSectionDef {
  return {
    id,
    name: entryId,
    shape: 'h',
    params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
    origin: { kind: 'library', libraryId: 'gb-steel', libraryVersion, entryId },
  }
}

/** 装一个带 attributes 声明的楼层种类，用于校验 `Group.attributes`。 */
function registriesWithAttributes(attributes: Record<string, ValueSpec>): DocumentRegistries {
  const specializations = new StructSpecializationRegistry()
  specializations.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [{ kind: 'storey', label: '楼层', attributes, resolve: () => [] }],
  })
  return { specializations }
}

function codes(issues: readonly DocumentIssue[]): string[] {
  return issues.map((issue) => issue.code)
}

function first<T>(items: readonly T[]): T {
  const [value] = items
  if (value === undefined) throw new Error('测试夹具为空')
  return value
}

/**
 * 模拟"从磁盘读到的、类型系统之外的文档"：运行时字段不受 TS 约束，
 * 校验器必须自己判断，而不能依赖类型标注。
 */
function imported(patch: Record<string, unknown>): ProjectDocument {
  return { ...baseDocument(), ...patch } as unknown as ProjectDocument
}

/**
 * v4 的分析类型按**工况**声明。构件级非线性检查（beta / offsets / 塑性铰）
 * 按"任一 nonlinear-static 工况存在"的口径触发，所以测试夹具要在文档里
 * 追加一条这样的工况，而不是改模型级 analysisConfig（那个字段已删除）。
 */
function nonlinearAnalysisCase(
  solution: 'standard' | 'arc-length',
  specPatch: Record<string, unknown> = {},
): DocumentLoadCase {
  // 断言说明：`specPatch` 是测试故意注入的畸形 / 额外参数（非有限数、错误类型），
  // 类型系统不允许，但校验器必须能处理运行时数据。
  const spec = {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full',
    ...(solution === 'standard' ? {} : { solution }),
    ...specPatch,
  }
  return {
    name: '非线性校核',
    type: 'nonlinear-static',
    loads: [{ pattern: '恒载样式', factor: 1 }],
    spec,
  } as unknown as DocumentLoadCase
}

/** 追加一条 nonlinear-static 工况（构件级非线性检查的触发条件）。 */
function withNonlinear(
  doc: ProjectDocument,
  solution: 'standard' | 'arc-length' = 'standard',
): ProjectDocument {
  return { ...doc, loadCases: [...doc.loadCases, nonlinearAnalysisCase(solution)] }
}

/** 多数测试只关心问题清单；返回形状单独由下面的用例覆盖。 */
function validateProjectIssues(
  doc: ProjectDocument,
  registries: DocumentRegistries,
): readonly DocumentIssue[] {
  return validateProjectDocument(doc, registries).issues
}

test('自洽的文档返回空问题清单', () => {
  assert.deepEqual(validateProjectIssues(baseDocument(), baseRegistries()), [])
})

test('返回 { ok, issues }：warning 不阻止打开，有 error 才 ok=false', () => {
  const warning = validateProjectDocument(
    { ...baseDocument(), conventions: 'bio/v0' },
    baseRegistries(),
  )
  assert.equal(warning.ok, true, '只有 warning 时仍可只读打开')
  assert.equal(warning.issues[0]?.severity, 'warning')

  const error = validateProjectDocument(imported({ units: 'mm' }), baseRegistries())
  assert.equal(error.ok, false)
  assert.equal(error.issues[0]?.severity, 'error')
})

test('旧版本（v1 / v3）文档被显式拒绝，文案说明迁移入口与重建要求', () => {
  const doc = imported({
    formatVersion: 1,
    // 若继续解释，下面这条悬空引用会再报一条；早退意味着它不该出现。
    members: [{ id: 1, kind: 'frame', points: [[0, 0, 0], [1, 0, 0]], sectionId: 99 }],
  })
  const issues = validateProjectIssues(doc, baseRegistries())

  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.code, 'format-version-unsupported')
  assert.equal(issues[0]?.severity, 'error')
  assert.equal(issues[0]?.subject, 'formatVersion')
  assert.match(issues[0]?.message ?? '', /不受支持/)
  assert.match(issues[0]?.message ?? '', /已不再支持打开/)
  assert.match(issues[0]?.message ?? '', /v9/)
})

test('畸形文档不抛异常：支座缺 target', () => {
  const issues = validateProjectIssues(
    imported({ supports: [{ id: 1, preset: 'fixed' }] }),
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'document-malformed')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /target/)
})

test('畸形文档不抛异常：target 为 null', () => {
  const issues = validateProjectIssues(
    imported({ supports: [{ id: 1, target: null, preset: 'fixed' }] }),
    baseRegistries(),
  )

  assert.ok(codes(issues).includes('document-malformed'))
})

test('畸形文档不抛异常：结点荷载缺 components', () => {
  const base = baseDocument()
  const issues = validateProjectIssues(
    imported({
      patterns: [
        first(base.patterns),
        {
          ...base.patterns[1]!,
          loads: [{ kind: 'nodal', member: 1, end: 'j' }],
        },
      ],
    }),
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'document-malformed')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /components/)
})

test('畸形文档不抛异常：构件缺 points', () => {
  const base = baseDocument()
  const issues = validateProjectIssues(
    imported({
      members: [
        { id: 1, kind: 'frame', sectionId: 1, materialId: 1 },
        ...base.members.slice(1),
      ],
    }),
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'document-malformed')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /points/)
})

test('畸形文档不抛异常：缺 analysisConfig', () => {
  const issues = validateProjectIssues(imported({ analysisConfig: undefined }), baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'document-malformed')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /analysisConfig/)
})

test('F1：JSON 可表示的坏值不会让格式化抛异常', () => {
  // JSON.parse 的结果是普通对象，但 toString 被显式置为 null：
  // 模板插值 / String() 会走 ToPrimitive 并抛 TypeError。
  const badScalar: unknown = JSON.parse('{"toString":null}')

  const early = validateProjectDocument(
    imported({ formatVersion: badScalar }),
    baseRegistries(),
  )
  assert.equal(early.ok, false)
  assert.ok(early.issues.some((issue) => issue.code === 'format-version-unsupported'))

  const deep = validateProjectDocument(
    imported({ patterns: [{ ...first(baseDocument().patterns), id: badScalar }] }),
    baseRegistries(),
  )
  assert.equal(deep.ok, false)
  assert.ok(deep.issues.some((issue) => issue.code === 'pattern-id-invalid'))
})

test('F1：Symbol 作为字段值不会让格式化抛异常', () => {
  const report = validateProjectDocument(
    imported({ units: Symbol('mm') }),
    baseRegistries(),
  )

  assert.equal(report.ok, false)
  assert.ok(report.issues.some((issue) => issue.code === 'units-unsupported'))
})

test('F1：Object.create(null) 的自引用对象不会让格式化抛异常', () => {
  const cyclic: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  cyclic['self'] = cyclic

  const badMaterial = validateProjectDocument(
    imported({
      materials: [{ ...first(baseDocument().materials), E: cyclic }],
    }),
    baseRegistries(),
  )
  assert.equal(badMaterial.ok, false)
  assert.ok(badMaterial.issues.some((issue) => issue.code === 'material-E-invalid'))

  const badGravity = validateProjectDocument(
    imported({
      patterns: [{ ...first(baseDocument().patterns), selfWeightMultiplier: cyclic }],
    }),
    baseRegistries(),
  )
  assert.equal(badGravity.ok, false)
  assert.ok(badGravity.issues.some((issue) => issue.code === 'pattern-self-weight-invalid'))
})

test('单位制不是 SI 被拒绝（数值会差若干个数量级）', () => {
  const issues = validateProjectIssues(imported({ units: 'mm' }), baseRegistries())

  assert.deepEqual(codes(issues), ['units-unsupported'])
  assert.equal(issues[0]?.severity, 'error')
  assert.equal(issues[0]?.subject, 'units')
})

test('约定版本不一致只报 warning，不阻止打开', () => {
  const issues = validateProjectIssues(
    { ...baseDocument(), conventions: 'bio/v0' },
    baseRegistries(),
  )

  assert.deepEqual(codes(issues), ['conventions-mismatch'])
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /迁移/)
})

test('每类实体的 id 重复都被检出', () => {
  const doc = baseDocument()
  const bad: ProjectDocument = {
    ...doc,
    members: [...doc.members, { ...first(doc.members) }],
    frameSections: [...doc.frameSections, { ...first(doc.frameSections) }],
    surfaceSections: [],
    materials: [...doc.materials, { ...first(doc.materials) }],
    groups: [...doc.groups, { ...first(doc.groups) }],
    supports: [...doc.supports, { ...first(doc.supports) }],
    patterns: [...doc.patterns, { ...first(doc.patterns) }],
    // v4 的工况 / 组合没有实体 id：重名由 case-name-duplicate /
    // combination-name-duplicate 检查（覆盖在 validate-cases.test.ts）。
    loadCases: [...doc.loadCases, { ...first(doc.loadCases) }],
    loadCombinations: [...doc.loadCombinations, { ...first(doc.loadCombinations) }],
  }
  const found = new Set(codes(validateProjectIssues(bad, baseRegistries())))

  for (const code of [
    'member-duplicate',
    'section-duplicate',
    'material-duplicate',
    'group-duplicate',
    'support-duplicate',
    'pattern-duplicate',
    'case-name-duplicate',
    'combination-name-duplicate',
  ]) {
    assert.ok(found.has(code), `未检出 ${code}`)
  }
})

test('构件引用不存在的截面与材料被检出（subject 指向引用方）', () => {
  const doc = baseDocument()
  const bad: ProjectDocument = {
    ...doc,
    members: [
      { ...first(doc.members), sectionId: 99, materialId: 88 },
      ...doc.members.slice(1),
    ],
  }
  const issues = validateProjectIssues(bad, baseRegistries())

  const sectionIssue = issues.find((issue) => issue.code === 'frame-section-missing')
  assert.equal(sectionIssue?.subject, 1)
  assert.match(sectionIssue?.message ?? '', /99/)
  const materialIssue = issues.find((issue) => issue.code === 'material-missing')
  assert.equal(materialIssue?.subject, 1)
  assert.match(materialIssue?.message ?? '', /88/)
})

test('构件控制点不足 2 个被检出', () => {
  const doc = baseDocument()
  const bad: DocumentMember = { ...first(doc.members), points: [[0, 0, 0]] }
  const issues = validateProjectIssues(
    { ...doc, members: [bad, ...doc.members.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'member-points-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /至少需要 2 个控制点/)
})

test('构件控制点含非有限值被检出', () => {
  const doc = baseDocument()
  const bad: DocumentMember = {
    ...first(doc.members),
    points: [
      [0, 0, 0],
      [6, Number.NaN, 0],
    ],
  }
  const issues = validateProjectIssues(
    { ...doc, members: [bad, ...doc.members.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'member-points-invalid')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /有限数值/)
})

test('构件两端在容差内重合被检出（member-degenerate）', () => {
  const doc = baseDocument()
  const bad: DocumentMember = {
    ...first(doc.members),
    points: [
      [0, 0, 0],
      [0, 0, 0],
    ],
  }
  const issues = validateProjectIssues(
    { ...doc, members: [bad, ...doc.members.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'member-degenerate')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /重合/)
})

test('构件没有 materialId：无自重时 warning，有自重时 error', () => {
  const doc = baseDocument()
  const withoutMaterial: DocumentMember = {
    id: 1,
    kind: 'frame',
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    sectionId: 1,
  }
  const members = [withoutMaterial, ...doc.members.slice(1)]

  const withGravity = validateProjectIssues({ ...doc, members }, baseRegistries()).find(
    (candidate) => candidate.code === 'member-material-missing',
  )
  assert.equal(withGravity?.severity, 'error')
  assert.equal(withGravity?.subject, 1)
  assert.match(withGravity?.message ?? '', /求解会失败/)

  const deadPattern = first(doc.patterns)
  const noGravity = validateProjectIssues(
    {
      ...doc,
      members,
      patterns: [{ ...deadPattern, selfWeightMultiplier: 0 }, ...doc.patterns.slice(1)],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'member-material-missing')
  assert.equal(noGravity?.severity, 'warning')
})

test('每类实体 id 必须是正整数', () => {
  const doc = baseDocument()
  const bad: ProjectDocument = {
    ...doc,
    members: [{ ...first(doc.members), id: 0 }, ...doc.members.slice(1)],
    frameSections: [{ ...first(doc.frameSections), id: -1 }, ...doc.frameSections.slice(1)],
    surfaceSections: [],
    materials: [{ ...first(doc.materials), id: 2.5 }],
    groups: [{ ...first(doc.groups), id: Number.NaN }],
    supports: [{ ...first(doc.supports), id: 0 }],
    patterns: [{ ...first(doc.patterns), id: 0 }, ...doc.patterns.slice(1)],
    // v4 的工况 / 组合没有实体 id（按名字识别），所以这里不再构造它们的非法 id。
  }
  const found = new Set(codes(validateProjectIssues(bad, baseRegistries())))

  for (const code of [
    'member-id-invalid',
    'section-id-invalid',
    'material-id-invalid',
    'group-id-invalid',
    'support-id-invalid',
    'pattern-id-invalid',
  ]) {
    assert.ok(found.has(code), `未检出 ${code}`)
  }
})

test('未知枚举值按降级报告，不静默按默认值解释', () => {
  const doc = baseDocument()
  const live = doc.patterns.filter((pattern) => pattern.id === 2).map((pattern) => ({ ...pattern }))
  const bad = imported({
    members: [{ ...first(doc.members), kind: 'cable' }, ...doc.members.slice(1)],
    materials: [{ ...first(doc.materials), kind: 'wood' }, ...doc.materials.slice(1)],
    supports: [
      {
        id: 1,
        target: { kind: 'member-end', member: 2, end: 'k' },
        preset: 'slider',
        fixed: 0b111111,
      },
    ],
    patterns: [
      {
        ...first(doc.patterns),
        kind: 'blast',
        loads: [{ kind: 'line', member: 1, direction: 'local-n', q: -1 }],
      },
      {
        ...first(live),
        loads: [{ kind: 'nodal', member: 1, end: 'k', components: { fy: -1 } }],
      },
    ],
    loadCombinations: [
      // 断言说明：'magic' 是运行时可能出现的未知组合种类，类型上先按 unknown 塞入。
      { ...first(doc.loadCombinations), kind: 'magic' as unknown as DocumentLoadCombination['kind'] },
    ],
  })
  const found = new Set(codes(validateProjectIssues(bad, baseRegistries())))

  for (const code of [
    'member-kind-unknown',
    'material-kind-unknown',
    'support-preset-unknown',
    'support-end-invalid',
    'pattern-kind-unknown',
    'load-direction-unknown',
    'load-end-invalid',
    'combination-kind-unknown',
  ]) {
    assert.ok(found.has(code), `未检出 ${code}`)
  }
})

test('E 缺失被检出（防止把 E 改回可选而没人发现）', () => {
  const doc = validateProjectIssues(
    imported({ materials: [{ id: 1, name: 'C30', kind: 'concrete', density: 2500 }] }),
    baseRegistries(),
  )

  const issue = doc.find((candidate) => candidate.code === 'material-E-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /Pa/)
})

test('支座锚定不存在的构件被检出', () => {
  const doc = baseDocument()
  const bad: Support = {
    ...first(doc.supports),
    target: { kind: 'member-end', member: 99, end: 'i' },
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-member-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('同一构件端点声明两个支座报冲突，不静默取其一', () => {
  const doc = baseDocument()
  const firstSupport = first(doc.supports)
  const second: Support = { id: 3, target: firstSupport.target, preset: 'pinned' }
  const issues = validateProjectIssues(
    { ...doc, nextId: 4, supports: [firstSupport, second] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-target-duplicate')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /冲突/)
})

test('不同构件共享同一物理结点时支座冲突（按坐标键，不是 member:end 键）', () => {
  const doc = baseDocument()
  // 构件 1 的 i 端与构件 2 的 i 端都在 [0,0,0]：是同一物理结点。
  const second: Support = {
    id: 3,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'pinned',
  }
  const issues = validateProjectIssues(
    { ...doc, nextId: 4, supports: [...doc.supports, second] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-target-duplicate')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /\(构件 1, i 端 \/ 支座 3\)/)
  assert.match(issue?.message ?? '', /\(构件 2, i 端 \/ 支座 1\)/)
  assert.match(issue?.message ?? '', /\(0, 0, 0\) m/)
})

test('preset 与 fixed 掩码不一致被检出（唯一映射）', () => {
  const doc = baseDocument()
  const support = first(doc.supports)

  // preset=fixed 应为 0b111111，给 0 是"看起来有支座、实际没约束"。
  const wrongFixed: Support = { ...support, fixed: 0 }
  const fixedIssue = validateProjectIssues(
    { ...doc, supports: [wrongFixed] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'support-mask-preset-mismatch')
  assert.equal(fixedIssue?.severity, 'error')
  assert.equal(fixedIssue?.subject, 1)
  assert.match(fixedIssue?.message ?? '', /0b111111/)

  // preset=pinned 应为 0b111，给 0b111111 是"铰接却全固接"。
  const wrongPinned: Support = {
    id: 1,
    target: support.target,
    preset: 'pinned',
    fixed: 0b111111,
  }
  const pinnedIssue = validateProjectIssues(
    { ...doc, supports: [wrongPinned] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'support-mask-preset-mismatch')
  assert.equal(pinnedIssue?.severity, 'error')
  assert.match(pinnedIssue?.message ?? '', /0b000111/)
})

test('自定义预设（custom）：任意 6 位掩码都合法（含仅转动 / 单平动 / 混合）', () => {
  const doc = baseDocument()
  const target = first(doc.supports).target
  for (const mask of [0b000001, 0b100000, 0b001000, 0b101001, 0b111111, 0b010010]) {
    const support: Support = { id: 1, target, preset: 'custom', fixed: mask }
    const issues = validateProjectIssues({ ...doc, supports: [support] }, baseRegistries())
    assert.deepEqual(
      issues.filter((issue) => issue.severity === 'error'),
      [],
      `custom fixed=${mask} 应合法`,
    )
    assert.equal(
      issues.some((issue) => issue.code === 'support-mask-preset-mismatch'),
      false,
      'custom 没有预设默认掩码，不应报 mismatch',
    )
  }
})

test('自定义预设：缺 fixed 报 support-custom-mask-missing（可操作）', () => {
  const doc = baseDocument()
  const bad = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'custom',
  } as Support
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())
  const issue = issues.find((candidate) => candidate.code === 'support-custom-mask-missing')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /没有默认映射/)
  assert.match(issue?.message ?? '', /fixed: 0/)
})

test('自定义预设：fixed=0 且无弹簧 / 沉降报 support-custom-empty；给正弹簧或沉降则合法', () => {
  const doc = baseDocument()
  const target = first(doc.supports).target
  const empty: Support = { id: 1, target, preset: 'custom', fixed: 0 }
  const emptyIssue = validateProjectIssues({ ...doc, supports: [empty] }, baseRegistries()).find(
    (candidate) => candidate.code === 'support-custom-empty',
  )
  assert.equal(emptyIssue?.severity, 'error')
  assert.match(emptyIssue?.message ?? '', /空支座/)

  // fixed=0 + 正弹簧：自定义弹簧组合合法。
  const springOnly: Support = {
    id: 1,
    target,
    preset: 'custom',
    fixed: 0,
    springs: [0, 0, 1e6, 0, 0, 0],
  }
  assert.deepEqual(
    validateProjectIssues({ ...doc, supports: [springOnly] }, baseRegistries()).filter(
      (issue) => issue.severity === 'error',
    ),
    [],
  )

  // fixed=0 + 非零沉降也是有效约束。
  const settlementOnly: Support = {
    id: 1,
    target,
    preset: 'custom',
    fixed: 0,
    settlement: [0, 0, -0.01, 0, 0, 0],
  }
  assert.deepEqual(
    validateProjectIssues({ ...doc, supports: [settlementOnly] }, baseRegistries()).filter(
      (issue) => issue.severity === 'error',
    ),
    [],
  )
})

test('自定义预设：同一自由度固定 + 弹簧报 support-springs-conflict；不同自由度允许', () => {
  const doc = baseDocument()
  const target = first(doc.supports).target
  const sameDof: Support = {
    id: 1,
    target,
    preset: 'custom',
    fixed: 0b000001,
    springs: [1e6, 0, 0, 0, 0, 0],
  }
  const conflict = validateProjectIssues({ ...doc, supports: [sameDof] }, baseRegistries()).find(
    (candidate) => candidate.code === 'support-springs-conflict',
  )
  assert.equal(conflict?.severity, 'error')
  assert.match(conflict?.message ?? '', /自由度 0/)

  const differentDof: Support = {
    id: 1,
    target,
    preset: 'custom',
    fixed: 0b000001,
    springs: [0, 0, 1e6, 0, 0, 0],
  }
  assert.deepEqual(
    validateProjectIssues({ ...doc, supports: [differentDof] }, baseRegistries()).filter(
      (issue) => issue.severity === 'error',
    ),
    [],
  )
})

test('F2：支座按 nodeKey 合并，容差边界钉死（4e-7 同 bin / 6e-7 跨 bin）', () => {
  // 必须与 derive.ts 的 DEFAULT_RULES.nodeTolerance 一致；跨包断言留给 T4。
  assert.equal(NODE_SNAP_TOLERANCE, 1e-6)

  const doc = baseDocument()
  const beam = first(doc.members)
  const column = first(doc.members.filter((member) => member.id === 2))
  const firstSupport = first(doc.supports)
  const secondSupport: Support = {
    id: 3,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'pinned',
  }

  // 4e-7 与 0 在同一量化 bin（Math.round(0.4)=0）→ 必须冲突。
  const sameBinColumn: DocumentMember = {
    ...column,
    points: [
      [4e-7, 0, 0],
      [0, 4, 0],
    ],
  }
  const sameBin = validateProjectIssues(
    {
      ...doc,
      nextId: 4,
      members: [beam, sameBinColumn],
      supports: [firstSupport, secondSupport],
    },
    baseRegistries(),
  )
  assert.ok(sameBin.some((issue) => issue.code === 'support-target-duplicate'))

  // 6e-7 跨到下一个 bin（Math.round(0.6)=1）→ 不冲突。
  const crossBinColumn: DocumentMember = {
    ...column,
    points: [
      [6e-7, 0, 0],
      [0, 4, 0],
    ],
  }
  const crossBin = validateProjectIssues(
    {
      ...doc,
      nextId: 4,
      members: [beam, crossBinColumn],
      supports: [firstSupport, secondSupport],
    },
    baseRegistries(),
  )
  assert.equal(
    crossBin.some((issue) => issue.code === 'support-target-duplicate'),
    false,
  )
})

test('支座固定掩码超出 6 位范围被检出', () => {
  const doc = baseDocument()
  const bad: Support = { ...first(doc.supports), fixed: 0b1000000 }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-mask-out-of-range')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /0–63/)
})

test('弹性支座没给弹簧刚度被检出', () => {
  const doc = baseDocument()
  const bad: Support = { id: 1, target: first(doc.supports).target, preset: 'spring' }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-springs-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /6 个分量/)
})

test('弹簧刚度含负值被检出（负刚度会自激失稳）', () => {
  const doc = baseDocument()
  const bad: Support = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'spring',
    springs: [0, -1000, 0, 0, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-springs-negative')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /负刚度/)
  assert.match(issue?.message ?? '', /≥ 0/)
})

test('弹簧刚度非有限 / 长度不足被检出，且不抛异常', () => {
  const doc = baseDocument()
  const badNaN: Support = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'spring',
    springs: [0, 0, Number.NaN, 0, 0, 0],
  }
  const nanIssue = validateProjectIssues({ ...doc, supports: [badNaN] }, baseRegistries()).find(
    (candidate) => candidate.code === 'support-springs-invalid',
  )
  assert.equal(nanIssue?.severity, 'error')

  // 类型之外的输入：null / 短数组都必须报问题并继续，而不是 TypeError。
  const malformed = {
    ...doc,
    supports: [
      {
        id: 1,
        target: first(doc.supports).target,
        preset: 'spring',
        springs: null,
      },
    ],
  } as unknown as ProjectDocument
  const issues = validateProjectIssues(malformed, baseRegistries())
  assert.equal(
    issues.find((candidate) => candidate.code === 'support-springs-invalid')?.severity,
    'error',
  )
})

test('spring 预设的弹簧刚度全为 0 被检出（六向不连接 = 空支座）', () => {
  const doc = baseDocument()
  const bad: Support = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'spring',
    springs: [0, 0, 0, 0, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-springs-missing')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /全为 0/)
})

test('沉降非有限被检出，消息说明"沿全局正方向、向下沉降写负值"', () => {
  const doc = baseDocument()
  const bad: Support = {
    ...first(doc.supports),
    settlement: [0, 0, Number.POSITIVE_INFINITY, 0, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-settlement-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /全局正方向/)
  assert.match(issue?.message ?? '', /-δ/)
})

test('沉降落在固定自由度上被允许（指定位移覆盖 0 值约束，内核同上）', () => {
  const doc = baseDocument()
  // fixed 预设 0b111111 与沉降 z 重叠：允许，内核 setConstraint 会覆盖 0。
  const allowed: Support = {
    ...first(doc.supports),
    settlement: [0, 0, -0.01, 0, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [allowed] }, baseRegistries())
  assert.deepEqual(
    issues.filter((issue) => issue.severity === 'error'),
    [],
    '指定位移优先于 0 值固定：不能把它当成冲突',
  )
  assert.equal(
    issues.some((issue) => issue.code === 'support-springs-conflict'),
    false,
  )
})

/* ─────────── 支座局部坐标轴（ADR-0027）─────────── */

/**
 * 绕全局 Z 转 45° 的右手单位正交基：局部 x = (1/√2, 1/√2, 0)。
 *
 * 这正是"45° 斜面滚动支座"的轴基（ADR-0027 的验收判据用它），
 * 三行是**局部轴在全局中的方向余弦**（R 的行 = 局部轴）。
 */
function r45Axes(): LocalAxes {
  const c = Math.SQRT1_2
  return { x: [c, c, 0], y: [-c, c, 0], z: [0, 0, 1] }
}

test('局部轴：合法 R45 基通过校验（45° 滚动支座可表达）', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  const issues = validateProjectIssues(
    { ...doc, supports: [{ ...support, axes: r45Axes() }] },
    baseRegistries(),
  )

  assert.deepEqual(
    issues.filter((issue) => issue.code.startsWith('support-axes')),
    [],
    '单位、正交、右手的 R45 基不得报任何 support-axes-*',
  )
  assert.deepEqual(
    issues.filter((issue) => issue.severity === 'error'),
    [],
    '合法轴基不应引入其它 error',
  )
})

test('局部轴：非单位基报 support-axes-not-unit，文案含支座号与判据', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  const axes = r45Axes()
  // 只把 x 行放大 1e-6：归一化偏差恰好越过 1e-9 的容差。
  const scaled: LocalAxes = {
    ...axes,
    x: [axes.x[0] * (1 + 1e-6), axes.x[1] * (1 + 1e-6), axes.x[2]],
  }
  const issues = validateProjectIssues(
    { ...doc, supports: [{ ...support, axes: scaled }] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-axes-not-unit')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /支座 1/)
  assert.match(issue?.message ?? '', /1e-9/)
  assert.match(issue?.message ?? '', /x 行长度/)
  assert.equal(
    issues.some((candidate) => candidate.code === 'support-axes-not-orthogonal'),
    false,
    '等比例放大 x 行不改变与 y 的点积，不应误报非正交',
  )
})

test('局部轴：非正交基报 support-axes-not-orthogonal，文案给出点积', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  // y 直接用全局 Y：|y| = 1，但 x·y = 1/√2 ≈ 0.707 > 1e-9。
  const skewed: LocalAxes = { ...r45Axes(), y: [0, 1, 0] }
  const issues = validateProjectIssues(
    { ...doc, supports: [{ ...support, axes: skewed }] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-axes-not-orthogonal')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /支座 1/)
  assert.match(issue?.message ?? '', /x·y/)
  assert.match(issue?.message ?? '', /1e-9/)
})

test('局部轴：左手基报 support-axes-left-handed，文案给出 det 与容差', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  // 右手基把 y 取反 → det = −1，但三行仍单位且两两正交：只有"手性"坏了。
  const leftHanded: LocalAxes = { ...r45Axes(), y: [Math.SQRT1_2, -Math.SQRT1_2, 0] }
  const issues = validateProjectIssues(
    { ...doc, supports: [{ ...support, axes: leftHanded }] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-axes-left-handed')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /支座 1/)
  assert.match(issue?.message ?? '', /det/)
  assert.match(issue?.message ?? '', /1e-9/)
  assert.equal(
    issues.some((candidate) => candidate.code === 'support-axes-not-orthogonal'),
    false,
    '取反一个轴不破坏正交性，只应报左手',
  )
})

test('局部轴：形状错 / NaN / 缺分量都报 support-axes-invalid 且不抛异常', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  const malformedCases: readonly unknown[] = [
    { x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] },
    { x: [1, 0, 0], y: [0, 1, 0] },
    { x: [Number.NaN, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
    { x: [1, 0, Number.POSITIVE_INFINITY], y: [0, 1, 0], z: [0, 0, 1] },
    null,
    'R45',
  ]

  for (const axes of malformedCases) {
    const issues = validateProjectIssues(
      {
        ...doc,
        supports: [{ ...support, axes } as unknown as Support],
      },
      baseRegistries(),
    )
    const issue = issues.find((candidate) => candidate.code === 'support-axes-invalid')
    assert.equal(issue?.severity, 'error', `形状 ${JSON.stringify(axes)} 必须报 error`)
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /支座 1/)
    assert.equal(
      issues.some((candidate) => candidate.code === 'support-axes-not-unit'),
      false,
      '形状不对时不得继续算几何残差（NaN 比较会静默放行）',
    )
  }
})

test('局部轴：容差边界钉死——偏差 1e-10 通过、1e-6 报错', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  const axes = r45Axes()

  const scaledBy = (factor: number): Support => {
    const scaledX: [number, number, number] = [
      axes.x[0] * factor,
      axes.x[1] * factor,
      axes.x[2],
    ]
    return { ...support, axes: { ...axes, x: scaledX } }
  }

  const withinTolerance = validateProjectIssues(
    { ...doc, supports: [scaledBy(1 + 1e-10)] },
    baseRegistries(),
  )
  assert.deepEqual(
    withinTolerance.filter((issue) => issue.code.startsWith('support-axes')),
    [],
    '偏差 1e-10 < 1e-9：在容差内，必须通过',
  )

  const overTolerance = validateProjectIssues(
    { ...doc, supports: [scaledBy(1 + 1e-6)] },
    baseRegistries(),
  )
  assert.equal(
    overTolerance.some((issue) => issue.code === 'support-axes-not-unit'),
    true,
    '偏差 1e-6 > 1e-9：必须报非单位基',
  )
})

test('局部轴：正交性容差边界——点积 1e-10 通过、1e-6 报错', () => {
  const doc = baseDocument()
  const support = first(doc.supports)
  // 保持单位、破坏正交：y 从与 x 垂直的 135° 偏 1e-10 / 1e-6 rad（x 仍沿 45°）。
  const skewBy = (angle: number): Support => {
    const yAngle = (3 * Math.PI) / 4 + angle
    const y: [number, number, number] = [Math.cos(yAngle), Math.sin(yAngle), 0]
    // x 沿 45°：与 y 的点积 = cos(45° − yAngle) = −sin(angle)。
    return { ...support, axes: { x: r45Axes().x, y, z: [0, 0, 1] } }
  }

  const within = validateProjectIssues({ ...doc, supports: [skewBy(1e-10)] }, baseRegistries())
  assert.deepEqual(
    within.filter((issue) => issue.code.startsWith('support-axes')),
    [],
    '点积 1e-10 < 1e-9：在容差内，必须通过',
  )

  const over = validateProjectIssues({ ...doc, supports: [skewBy(1e-6)] }, baseRegistries())
  assert.equal(
    over.some((issue) => issue.code === 'support-axes-not-orthogonal'),
    true,
    '点积 1e-6 > 1e-9：必须报非正交',
  )
})

test('同一自由度既固定又有非零弹簧 → 打开文档即报 error（不等求解）', () => {
  const doc = baseDocument()
  const bad: Support = {
    ...first(doc.supports),
    springs: [0, 0, 0, 1e7, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-springs-conflict')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /自由度 3/)
  assert.match(issue?.message ?? '', /INVALID_MODEL/)
  assert.match(issue?.message ?? '', /二选一/)
})

test('同一自由度既有非零沉降又有非零弹簧 → error（与内核同口径）', () => {
  const doc = baseDocument()
  const bad: Support = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'spring',
    springs: [0, 0, 5e6, 0, 0, 0],
    settlement: [0, 0, -0.01, 0, 0, 0],
  }
  const issues = validateProjectIssues({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-springs-conflict')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /沉降/)
  assert.match(issue?.message ?? '', /自由度 2/)
})

test('非 spring 预设 + 弹簧落在未固定自由度 → 只 warning（半刚性支座是允许的）', () => {
  const doc = baseDocument()
  // pinned 固定三个平动；绕 z 的转动自由度给弹簧 = 半刚性，内核支持。
  const semiRigid: Support = {
    id: 1,
    target: first(doc.supports).target,
    preset: 'pinned',
    springs: [0, 0, 0, 0, 0, 1e7],
  }
  const issues = validateProjectIssues({ ...doc, supports: [semiRigid] }, baseRegistries())

  assert.deepEqual(
    issues.filter((issue) => issue.severity === 'error'),
    [],
    '未固定自由度上的弹簧不与约束冲突，不应报 error',
  )
  const warning = issues.find(
    (candidate) => candidate.code === 'support-springs-with-fixed-preset',
  )
  assert.equal(warning?.severity, 'warning')
  assert.match(warning?.message ?? '', /预设是 pinned/)
  assert.match(warning?.message ?? '', /support-springs-conflict/)
})

test('荷载引用不存在的构件被检出（subject 指向荷载样式）', () => {
  const doc = baseDocument()
  const badPattern: LoadPattern = {
    ...first(doc.patterns),
    loads: [{ kind: 'line', member: 99, direction: 'global-Z', q: -1 }],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [badPattern, ...doc.patterns.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-member-missing')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
  assert.match(issue?.message ?? '', /恒载样式/)
})

test('同一样式里共享结点上的多处结点荷载被检出（给出合力与端点）', () => {
  const doc = baseDocument()
  // 构件 1 的 i 端与构件 2 的 i 端都在 [0,0,0]：按容差合并后是同一物理结点。
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'i', components: { fy: -20000 } },
      { kind: 'nodal', member: 2, end: 'i', components: { fy: -10000 } },
    ],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'nodal-load-conflict')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /\(构件 1, i 端\)/)
  assert.match(issue?.message ?? '', /\(构件 2, i 端\)/)
  assert.match(issue?.message ?? '', /合力/)
  assert.match(issue?.message ?? '', /-30000/)
  // R14：措辞统一为"校验器列冲突、派生显式失败"，不能再说"派生会累加"。
  assert.match(issue?.message ?? '', /校验器负责在派生前列出冲突/)
  assert.doesNotMatch(issue?.message ?? '', /派生会把它们累加/)
})

test('同一构件端点的重复声明同样报冲突', () => {
  const doc = baseDocument()
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } },
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -10000 } },
    ],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  )

  assert.ok(codes(issues).includes('nodal-load-conflict'))
})

test('不同工况在同一结点声明结点荷载不算冲突（校验按样式各自分组）', () => {
  const doc = baseDocument()
  const dead = first(doc.patterns)
  const live = doc.patterns[1]!
  // 每个样式内部只有一条结点荷载；两条声明落在同一结点但分属不同样式/工况。
  const deadWithNodal: LoadPattern = {
    ...dead,
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
  }
  const liveWithNodal: LoadPattern = {
    ...live,
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -2000 } }],
  }
  // 工况 1 引用恒载样式、工况 2 引用活载样式；两个样式的声明落在同一结点，
  // 但分属不同工况，是正常用法（恒载一条、活载一条）。
  const issues = validateProjectIssues(
    { ...doc, patterns: [deadWithNodal, liveWithNodal] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'nodal-load-conflict'), false)
})

test('落在不同物理结点的结点荷载不报冲突', () => {
  const doc = baseDocument()
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } },
      { kind: 'nodal', member: 2, end: 'j', components: { fz: -10000 } },
    ],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'nodal-load-conflict'), false)
})

test('结点荷载引用不存在的构件被检出', () => {
  const doc = baseDocument()
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 99, end: 'i', components: { fy: -1 } }],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-member-missing')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /99/)
})

test('结点荷载锚在没有控制点的构件上被检出', () => {
  const doc = baseDocument()
  const member: DocumentMember = { ...first(doc.members), points: [] }
  const issues = validateProjectIssues(
    { ...doc, members: [member, ...doc.members.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-endpoint-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
})

test('六个分量全空或全零的结点荷载被检出', () => {
  const doc = baseDocument()
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: {} }],
  }
  const issues = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'nodal-load-empty')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 2)
})

test('结点荷载分量/线荷载集度非有限值被检出', () => {
  const doc = baseDocument()
  const livePattern: LoadPattern = {
    id: 2,
    name: '活载样式',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fy: Number.NaN } }],
  }
  const nodalIssue = validateProjectIssues(
    { ...doc, patterns: [first(doc.patterns), livePattern] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'nodal-load-component-invalid')
  assert.equal(nodalIssue?.severity, 'error')
  assert.equal(nodalIssue?.subject, 2)

  const badLine: LoadPattern = {
    ...first(doc.patterns),
    loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: Number.NaN }],
  }
  const lineIssue = validateProjectIssues(
    { ...doc, patterns: [badLine, ...doc.patterns.slice(1)] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'load-magnitude-invalid')
  assert.equal(lineIssue?.severity, 'error')
  assert.equal(lineIssue?.subject, 1)
  assert.match(lineIssue?.message ?? '', /有限数值/)
})

test('弹簧刚度/沉降含非有限值被检出', () => {
  const doc = baseDocument()
  const support = first(doc.supports)

  const badSprings: Support = {
    ...support,
    preset: 'spring',
    springs: [Number.NaN, 0, 0, 0, 0, 0],
  }
  const springsIssue = validateProjectIssues(
    { ...doc, supports: [badSprings] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'support-springs-invalid')
  assert.equal(springsIssue?.severity, 'error')
  assert.equal(springsIssue?.subject, 1)

  const badSettlement: Support = {
    ...support,
    settlement: [0, 0, Number.NaN, 0, 0, 0],
  }
  const settlementIssue = validateProjectIssues(
    { ...doc, supports: [badSettlement] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'support-settlement-invalid')
  assert.equal(settlementIssue?.severity, 'error')
  assert.equal(settlementIssue?.subject, 1)
})

test('自重系数/材料密度非有限值被检出', () => {
  const doc = baseDocument()
  const badPattern: LoadPattern = { ...first(doc.patterns), selfWeightMultiplier: Number.NaN }
  const gravityIssue = validateProjectIssues(
    { ...doc, patterns: [badPattern, ...doc.patterns.slice(1)] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'pattern-self-weight-invalid')
  assert.equal(gravityIssue?.severity, 'error')
  assert.equal(gravityIssue?.subject, 1)

  const badMaterial: MaterialDef = { ...first(doc.materials), density: Number.NaN }
  const densityIssue = validateProjectIssues(
    { ...doc, materials: [badMaterial] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'material-density-invalid')
  assert.equal(densityIssue?.severity, 'error')
  assert.equal(densityIssue?.subject, 1)
})

test('NaN 在消息里显示成 NaN，而不是被 JSON.stringify 成 null', () => {
  const doc = baseDocument()
  const nanMultiplier = validateProjectIssues(
    {
      ...doc,
      patterns: [
        { ...first(doc.patterns), selfWeightMultiplier: Number.NaN },
        ...doc.patterns.slice(1),
      ],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'pattern-self-weight-invalid')
  assert.match(nanMultiplier?.message ?? '', /selfWeightMultiplier=NaN/)

  const nanFactor = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: Number.NaN  }], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'case-pattern-factor-invalid')
  assert.match(nanFactor?.message ?? '', /factor=NaN/)
})

test('分组 order 与收敛 tolerance 非有限值被检出', () => {
  const doc = baseDocument()
  const badGroup: Group = { ...first(doc.groups), order: Number.NaN }
  const orderIssue = validateProjectIssues(
    { ...doc, groups: [badGroup] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'group-order-invalid')
  assert.equal(orderIssue?.severity, 'error')
  assert.equal(orderIssue?.subject, 1)

  // (分析级的 tolerance 已搬进工况 spec；本用例只保留 group.order 的数值检查。)
})

test('启用自重但被引用材料缺 density：error（自重会静默变成 0）', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'gravity-without-density')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /自重将为 0/)
  assert.match(issue?.message ?? '', /看起来正常/)
})

test('density 非负合法（0 = 显式无质量）；负值被检出', () => {
  const doc = baseDocument()
  const massless: MaterialDef = { ...first(doc.materials), density: 0 }
  const masslessIssues = validateProjectIssues(
    { ...doc, materials: [massless] },
    baseRegistries(),
  )
  assert.equal(
    masslessIssues.some((candidate) => candidate.code === 'material-density-invalid'),
    false,
    'density=0 是显式无质量，不应被当成非法',
  )

  const negative: MaterialDef = { ...first(doc.materials), density: -1 }
  const issues = validateProjectIssues(
    { ...doc, materials: [negative] },
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'material-density-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /非负数/)
})

test('没有样式启用自重时不要求 material.density', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density
  const dead: LoadPattern = { ...first(doc.patterns), selfWeightMultiplier: 0 }
  const issues = validateProjectIssues(
    { ...doc, materials: [material], patterns: [dead, ...doc.patterns.slice(1)] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'gravity-without-density'), false)
})

test('只有被工况引用的自重样式才要求 density（与派生同口径）', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density

  // 未被任何工况引用的自重样式：派生不会施加它，校验器也不该因此拒绝打开。
  // 已引用的样式在这里置 0，确保唯一"启用了自重"的就是那个未引用的样式。
  const orphan: LoadPattern = {
    id: 3,
    name: '未引用的自重样式',
    kind: 'dead',
    selfWeightMultiplier: 1,
    loads: [],
  }
  const unreferenced: ProjectDocument = {
    ...doc,
    nextId: 4,
    materials: [material],
    patterns: [
      { ...first(doc.patterns), selfWeightMultiplier: 0 },
      ...doc.patterns.slice(1),
      orphan,
    ],
  }
  const report = validateProjectDocument(unreferenced, baseRegistries())
  assert.equal(report.ok, true, '未被引用的自重样式不该阻止打开文档')
  assert.equal(
    report.issues.some((issue) => issue.code === 'gravity-without-density'),
    false,
  )

  // 被引用的自重样式：仍然 error，且消息同时点名工况与样式。
  const referenced: ProjectDocument = {
    ...doc,
    materials: [material],
    loadCases: [
      { name: '恒载工况甲', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } },
      ...doc.loadCases.slice(1),
    ],
  }
  const issue = validateProjectIssues(referenced, baseRegistries()).find(
    (candidate) => candidate.code === 'gravity-without-density',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /恒载工况甲/)
  assert.match(issue?.message ?? '', /恒载样式/)
})

test('材料 E 非正被检出（没有 E 的材料无法参与刚度计算）', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), E: 0 }
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-E-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /Pa/)
})

test('材料泊松比越界被检出', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), nu: 0.5 }
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-poisson-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /\(0, 0\.5\)/)
})

test('材料线膨胀系数非正被检出', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), alphaT: 0 }
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-alphaT-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /1\/K/)
})

test('同一材料库条目、物理量一致时视为复用，不报警', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10),
    libraryMaterial(2, 'C30', 3e10),
  ]
  const issues = validateProjectIssues({ ...doc, materials }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'material-origin-modified'), false)
})

test('同一材料库条目但物理量被手工改过：warning，指出库与条目', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10),
    libraryMaterial(2, 'C30', 2.9e10),
  ]
  const issues = validateProjectIssues({ ...doc, materials }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-origin-modified')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /手工修改/)
  assert.match(issue?.message ?? '', /gb-basic/)
})

test('不同材料库条目互不比较', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10),
    libraryMaterial(2, 'C35', 3.1e10),
  ]
  const issues = validateProjectIssues({ ...doc, materials }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'material-origin-modified'), false)
})

test('同一材料库条目但库版本不同：独立的 version-mismatch，不说成手工修改', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10, '2024-11'),
    libraryMaterial(2, 'C30', 3e10, '2024-12'),
  ]
  const issues = validateProjectIssues({ ...doc, materials }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-origin-version-mismatch')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /库版本不同/)
  assert.equal(issues.some((candidate) => candidate.code === 'material-origin-modified'), false)
})

test('同一截面库条目、定义一致时视为复用，不报警', () => {
  const doc = baseDocument()
  const sections = [librarySection(1, 'HW300x300'), librarySection(2, 'HW300x300')]
  const issues = validateProjectIssues({ ...doc, frameSections: sections }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-modified'), false)
  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-version-mismatch'), false)
})

test('同一截面库条目被手工改过：section-origin-modified', () => {
  const doc = baseDocument()
  const changed: FrameSectionDef = {
    ...librarySection(2, 'HW300x300'),
    params: { h: 0.35, b: 0.3, tw: 0.01, tf: 0.015 },
  }
  const issues = validateProjectIssues(
    { ...doc, frameSections: [librarySection(1, 'HW300x300'), changed] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'section-origin-modified')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /手工修改/)
})

test('同一截面库条目但库版本不同：section-origin-version-mismatch', () => {
  const doc = baseDocument()
  const sections = [
    librarySection(1, 'HW300x300', '2024-11'),
    librarySection(2, 'HW300x300', '2024-12'),
  ]
  const issues = validateProjectIssues({ ...doc, frameSections: sections }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'section-origin-version-mismatch')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 2)
  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-modified'), false)
})

test('F3：非法 origin 报 warning，不静默当成无来源', () => {
  const doc = baseDocument()
  const section2 = first(doc.frameSections.filter((section) => section.id === 2))
  const report = validateProjectDocument(
    imported({
      materials: [
        {
          id: 1,
          name: 'C30',
          kind: 'concrete',
          E: 3e10,
          density: 2500,
          // library 缺 libraryVersion / entryId：形状非法。
          origin: { kind: 'library', libraryId: 'gb-basic' },
        },
      ],
      frameSections: [
        { id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 }, origin: { kind: 'unknown' } },
        section2,
      ],
      surfaceSections: [],
    }),
    baseRegistries(),
  )

  const materialIssue = report.issues.find((issue) => issue.code === 'material-origin-invalid')
  assert.equal(materialIssue?.severity, 'warning')
  assert.equal(materialIssue?.subject, 1)
  assert.match(materialIssue?.message ?? '', /libraryVersion/)

  const sectionIssue = report.issues.find((issue) => issue.code === 'section-origin-invalid')
  assert.equal(sectionIssue?.severity, 'warning')
  assert.equal(sectionIssue?.subject, 1)
  assert.match(sectionIssue?.message ?? '', /kind/)

  // 只有 warning：仍然可只读打开。
  assert.equal(report.ok, true)
  // 合法的最小文档不得被这条守卫误判。
  assert.equal(
    validateProjectIssues(baseDocument(), baseRegistries()).some(
      (issue) => issue.code === 'material-origin-invalid' || issue.code === 'section-origin-invalid',
    ),
    false,
  )
})

test('FrameSectionDef.properties 缺项或非正被检出，完整正数通过', () => {
  const bad = imported({
    frameSections: [
      { id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 }, properties: { A: 0.18 } },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 }, properties: { A: 0, Iw: -1, Iv: 1, J: 1 } },
    ],
    surfaceSections: [],
  })
  const badIssues = validateProjectIssues(bad, baseRegistries()).filter(
    (candidate) => candidate.code === 'section-properties-invalid',
  )
  assert.equal(badIssues.length, 2)
  assert.equal(badIssues[0]?.severity, 'error')
  assert.equal(badIssues[0]?.subject, 1)
  assert.match(badIssues[0]?.message ?? '', /A \/ Iv \/ Iw \/ J|Iv \/ Iw \/ J/)

  const good = imported({
    frameSections: [
      {
        id: 1,
        name: 'S1',
        shape: 'rect',
        params: { b: 0.3, h: 0.6 },
        properties: { A: 0.18, Iw: 0.0054, Iv: 0.00135, J: 0.002 },
      },
      {
        id: 2,
        name: 'S2',
        shape: 'rect',
        params: { b: 0.4, h: 0.4 },
        properties: { A: 0.16, Iw: 0.00213, Iv: 0.00213, J: 0.0036 },
      },
    ],
    surfaceSections: [],
  })
  assert.equal(
    validateProjectIssues(good, baseRegistries()).some(
      (candidate) => candidate.code === 'section-properties-invalid',
    ),
    false,
  )
})

test('截面形状：已知形状的完整参数通过校验（不需要 properties）', () => {
  const doc = imported({
    frameSections: [
      // 十个形状各来一条合法参数：校验不能把"有公式可算"的形状误报成缺特性。
      { id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 } },
      { id: 2, name: 'S2', shape: 'circle', params: { d: 0.5 } },
      { id: 3, name: 'S3', shape: 'ring', params: { d: 0.4, t: 0.012 } },
      { id: 4, name: 'S4', shape: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } },
      { id: 5, name: 'S5', shape: 'box', params: { b: 0.2, h: 0.2, t: 0.012 } },
      { id: 6, name: 'S6', shape: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } },
      { id: 7, name: 'S7', shape: 'channel', params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 } },
      { id: 8, name: 'S8', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 } },
      { id: 9, name: 'S9', shape: 'zed', params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 } },
      {
        id: 10,
        name: 'S10',
        shape: 'polygon',
        params: {},
        outline: [
          [0, 0],
          [0.3, 0],
          [0.3, 0.6],
          [0, 0.6],
        ],
      },
    ],
    surfaceSections: [],
  })
  const sectionIssues = validateProjectIssues(doc, baseRegistries()).filter((issue) =>
    issue.code.startsWith('section-'),
  )
  assert.deepEqual(sectionIssues, [], '十个内置形状的合法参数都不应产生问题')
})

test('截面形状：缺必备参数、参数非正、未知参数键分别报 error / error / warning', () => {
  const doc = imported({
    frameSections: [
      // 缺 tw / tf（形状 h 的腹板厚与翼缘厚）
      { id: 1, name: '缺腹板', shape: 'h', params: { h: 0.3, b: 0.3 } },
      // 尺寸填成负数
      { id: 2, name: '负尺寸', shape: 'rect', params: { b: 0.3, h: -0.6 } },
      // 拼错的键（bf 应是 b 在 rect 里，或 t 在 box 里）
      { id: 3, name: '拼错键', shape: 'box', params: { b: 0.2, h: 0.2, t: 0.012, thickness: 0.01 } },
    ],
    surfaceSections: [],
  })
  const issues = validateProjectIssues(doc, baseRegistries())
  const missing = issues.find((issue) => issue.code === 'section-params-missing')
  assert.equal(missing?.severity, 'error')
  assert.equal(missing?.subject, 1)
  assert.match(missing?.message ?? '', /tw/u)
  assert.match(missing?.message ?? '', /tf/u)
  assert.match(missing?.message ?? '', /腹板厚/u, '消息必须点名中文参数名，而不是只给键名')

  const invalid = issues.find((issue) => issue.code === 'section-params-invalid')
  assert.equal(invalid?.severity, 'error')
  assert.equal(invalid?.subject, 2)
  assert.match(invalid?.message ?? '', /h/u)

  const unknown = issues.find((issue) => issue.code === 'section-params-unknown')
  assert.equal(unknown?.severity, 'warning', '未知键只警告：不影响计算，但要点出拼写问题')
  assert.equal(unknown?.subject, 3)
  assert.match(unknown?.message ?? '', /thickness/u)
})

test('截面形状：未知形状在"没有 properties"时是 error、"有 properties"时降级为 warning', () => {
  const computableByProperties = imported({
    frameSections: [
      {
        id: 1,
        name: '旧形状名',
        shape: 'H' as unknown as FrameSectionDef['shape'],
        params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
        properties: { A: 0.0117, Iv: 6.752e-5, Iw: 1.9933e-4, J: 7.65e-7 },
      },
      // 构件 2 引用的截面，保持文档其余部分自洽（否则会混进 section-missing）。
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [],
  })
  const withProperties = validateProjectIssues(computableByProperties, baseRegistries())
  const warning = withProperties.find((issue) => issue.code === 'section-shape-unknown')
  assert.equal(warning?.severity, 'warning', '有显式特性时仍能算，不该拒绝打开')
  assert.equal(withProperties.some((issue) => issue.severity === 'error'), false)
  assert.match(warning?.message ?? '', /rect \/ circle \/ ring/u, '消息给出可用形状清单')

  const withoutProperties = imported({
    frameSections: [
      {
        id: 1,
        name: '算不出的形状',
        shape: 'I-beam' as unknown as FrameSectionDef['shape'],
        params: { h: 0.3, b: 0.2 },
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [],
  })
  const error = validateProjectIssues(withoutProperties, baseRegistries()).find(
    (issue) => issue.code === 'section-shape-unknown',
  )
  assert.equal(error?.severity, 'error')
  assert.match(error?.message ?? '', /properties/u, '消息说明补 properties 也能算')
})

/* ─────────────────────── 组合截面（parts） ─────────────────────── */

/** 材料夹具：Q355（id 2）。baseDocument 只有 C30（id 1）。 */
const STEEL_MATERIAL: MaterialDef = {
  id: 2,
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
}

/** 一条合法的 CFST 截面：钢管 Φ400×12（钢，id 2）+ C40 核心（混凝土，id 1）。 */
function cfstSection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    name: 'CFST Φ400×12',
    shape: 'composite',
    params: {},
    parts: [
      { materialId: 2, shape: 'ring', params: { d: 0.4, t: 0.012 }, role: 'steel' },
      {
        materialId: 1,
        shape: 'circle',
        params: { d: 0.376 },
        role: 'concrete',
        offset: [0, 0],
      },
    ],
    ...overrides,
  }
}

/** 把文档的截面 1 换成给定 composite（截面 2 保持矩形，构件 2 引用它）。 */
function compositeDocument(section: Record<string, unknown>): ProjectDocument {
  const doc = baseDocument()
  return {
    ...doc,
    frameSections: [section as unknown as FrameSectionDef, doc.frameSections[1]!],
    surfaceSections: [],
    materials: [...doc.materials, STEEL_MATERIAL],
  }
}

test('组合截面：合法的 parts 通过校验（校验器不调用 compute、也不误报 params）', () => {
  const issues = validateProjectIssues(compositeDocument(cfstSection()), baseRegistries()).filter(
    (issue) => issue.code.startsWith('section-'),
  )
  assert.deepEqual(issues, [])
})

test('组合截面：parts 缺失、少于 2 块都被检出（error，且给出怎么补）', () => {
  const missing = validateProjectIssues(
    compositeDocument(cfstSection({ parts: undefined })),
    baseRegistries(),
  ).find((issue) => issue.code === 'section-parts-missing')
  assert.equal(missing?.severity, 'error')
  assert.equal(missing?.subject, 1)
  assert.match(missing?.message ?? '', /parts/u)
  assert.match(missing?.message ?? '', /至少 2 个分区/u)

  // 只有一块：组合截面没有"多材料"可言，直接用该形状的单材料截面即可。
  const single = validateProjectIssues(
    compositeDocument(
      cfstSection({ parts: [{ materialId: 2, shape: 'ring', params: { d: 0.4, t: 0.012 } }] }),
    ),
    baseRegistries(),
  ).find((issue) => issue.code === 'section-parts-too-few')
  assert.equal(single?.severity, 'error')
  assert.match(single?.message ?? '', /只有 1 个分区/u)

  // 给了 properties 也照样要求 parts：契约把"有构成"当作 composite 的定义。
  const withProperties = validateProjectIssues(
    compositeDocument(
      cfstSection({
        parts: undefined,
        properties: { A: 0.2, Iv: 1e-3, Iw: 1e-3, J: 2e-3 },
      }),
    ),
    baseRegistries(),
  ).find((issue) => issue.code === 'section-parts-missing')
  assert.equal(withProperties?.severity, 'error')
})

test('组合截面：分区材料缺失 / 材料 id 非法被检出', () => {
  const issues = validateProjectIssues(
    compositeDocument(
      cfstSection({
        parts: [
          { materialId: 99, shape: 'ring', params: { d: 0.4, t: 0.012 } },
          { materialId: 0, shape: 'circle', params: { d: 0.376 } },
        ],
      }),
    ),
    baseRegistries(),
  )
  const missing = issues.find((issue) => issue.code === 'section-part-material-missing')
  assert.equal(missing?.severity, 'error')
  assert.match(missing?.message ?? '', /不存在的材料 99/u)
  assert.match(missing?.message ?? '', /MaterialDef/u, '消息要说明去哪里补')
  const invalid = issues.find((issue) => issue.code === 'section-part-material-invalid')
  assert.equal(invalid?.severity, 'error')
  assert.match(invalid?.message ?? '', /正整数/u)
})

test('组合截面：分区形状不允许嵌套 composite', () => {
  const issues = validateProjectIssues(
    compositeDocument(
      cfstSection({
        parts: [
          { materialId: 2, shape: 'composite', params: {} },
          { materialId: 1, shape: 'circle', params: { d: 0.376 } },
        ],
      }),
    ),
    baseRegistries(),
  )
  const nested = issues.find((issue) => issue.code === 'section-part-nested-composite')
  assert.equal(nested?.severity, 'error')
  assert.match(nested?.message ?? '', /嵌套/u)
  assert.match(nested?.message ?? '', /摊平/u, '消息要给出具体修法')
})

test('组合截面：分区形状未知、分区参数缺失/非正/拼错分别报 error / error / warning', () => {
  const issues = validateProjectIssues(
    compositeDocument(
      cfstSection({
        parts: [
          // 未知形状
          { materialId: 2, shape: 'I-beam', params: { h: 0.3 } },
          // 参数缺失（ring 缺 t）+ 非正 + 拼错键
          { materialId: 1, shape: 'ring', params: { d: 0.4, tk: 0.01 } },
          { materialId: 2, shape: 'box', params: { b: 0.3, h: 0.4, t: -0.02 } },
        ],
      }),
    ),
    baseRegistries(),
  )
  const unknownShape = issues.find((issue) => issue.code === 'section-part-shape-unknown')
  assert.equal(unknownShape?.severity, 'error')
  assert.match(unknownShape?.message ?? '', /rect \/ circle \/ ring/u, '给出可用分区形状')
  assert.match(unknownShape?.message ?? '', /不允许嵌套/u)

  const missingParams = issues.find((issue) => issue.code === 'section-part-params-missing')
  assert.equal(missingParams?.severity, 'error')
  assert.match(missingParams?.message ?? '', /t（壁厚）/u)

  const invalidParams = issues.find((issue) => issue.code === 'section-part-params-invalid')
  assert.equal(invalidParams?.severity, 'error')
  assert.match(invalidParams?.message ?? '', /t/u)

  const unknownParam = issues.find((issue) => issue.code === 'section-part-params-unknown')
  assert.equal(unknownParam?.severity, 'warning', '拼错的键只警告：不影响按形状计算')
  assert.match(unknownParam?.message ?? '', /tk/u)
})

test('组合截面：offset 必须是两个有限数；polygon 分区要有合法 outline', () => {
  const issues = validateProjectIssues(
    compositeDocument(
      cfstSection({
        parts: [
          { materialId: 2, shape: 'ring', params: { d: 0.4, t: 0.012 }, offset: [0.1] },
          {
            materialId: 1,
            shape: 'circle',
            params: { d: 0.376 },
            offset: [0.1, Number.NaN],
          },
          { materialId: 2, shape: 'polygon', params: {}, outline: [[0, 0], [0.2, 0]] },
        ],
      }),
    ),
    baseRegistries(),
  )
  const offsets = issues.filter((issue) => issue.code === 'section-part-offset-invalid')
  assert.equal(offsets.length, 2, '长度不是 2 与含 NaN 都要检出')
  assert.equal(offsets[0]?.severity, 'error')
  assert.match(offsets[0]?.message ?? '', /\[Δb, Δh\]/u)

  const outline = issues.find((issue) => issue.code === 'section-part-outline-invalid')
  assert.equal(outline?.severity, 'error')
  assert.match(outline?.message ?? '', /至少 3 个点/u)
})

test('组合截面：非 composite 却给了 parts 报 error（避免分区被静默忽略）', () => {
  const doc = imported({
    frameSections: [
      {
        id: 1,
        name: '矩形误给分区',
        shape: 'rect',
        params: { b: 0.3, h: 0.6 },
        parts: [{ materialId: 1, shape: 'rect', params: { b: 0.1, h: 0.1 } }],
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [],
  })
  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'section-parts-unexpected',
  )
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /静默忽略/u)
  assert.match(issue?.message ?? '', /composite/u)
})

test('组合截面：principalAngle 必须为 0（本期假定双轴对称）', () => {
  const issues = validateProjectIssues(
    compositeDocument(cfstSection({ principalAngle: 0.2 })),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'section-composite-principal-angle')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /双轴对称/u)
  assert.match(issue?.message ?? '', /properties/u, '给出替代方案')

  // 显式 0 是合法的，不应被这条守卫误伤。
  const ok = validateProjectIssues(
    compositeDocument(cfstSection({ principalAngle: 0 })),
    baseRegistries(),
  ).filter((candidate) => candidate.code.startsWith('section-'))
  assert.deepEqual(ok, [])
})

test('组合截面：顶层 params 给尺寸时报 warning（尺寸在分区 params，不在顶层）', () => {
  const issues = validateProjectIssues(
    compositeDocument(cfstSection({ params: { d: 0.4 } })),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'section-composite-params-ignored')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /parts/u)
})

test('组合截面：畸形 parts（不是数组 / 分区是 null）只报问题、不抛异常', () => {
  const notArray = validateProjectIssues(
    compositeDocument(cfstSection({ parts: 'nope' })),
    baseRegistries(),
  ).find((issue) => issue.code === 'section-parts-missing')
  assert.equal(notArray?.severity, 'error')

  let issues: readonly DocumentIssue[] = []
  assert.doesNotThrow(() => {
    issues = validateProjectIssues(
      compositeDocument(
        cfstSection({
          parts: [null, { materialId: 1, shape: 'circle', params: { d: 0.376 } }],
        }),
      ),
      baseRegistries(),
    )
  }, '校验器面对畸形输入不能抛 TypeError')
  const invalidPart = issues.find((issue) => issue.code === 'section-part-invalid')
  assert.equal(invalidPart?.severity, 'error')
  assert.match(invalidPart?.message ?? '', /必须是对象/u)
})

test('截面主轴转角：非有限数或越界被检出，π/2 合法、−π/2 不合法', () => {
  const doc = imported({
    frameSections: [
      { id: 1, name: '越界', shape: 'rect', params: { b: 0.3, h: 0.6 }, principalAngle: 1.6 },
      { id: 2, name: 'NaN', shape: 'rect', params: { b: 0.3, h: 0.6 }, principalAngle: Number.NaN },
      { id: 3, name: '上边界', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 }, principalAngle: Math.PI / 2 },
      { id: 4, name: '下边界', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 }, principalAngle: -Math.PI / 2 },
    ],
    surfaceSections: [],
  })
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-principal-angle-invalid',
  )
  assert.deepEqual(
    issues.map((issue) => issue.subject),
    [1, 2, 4],
    'π/2 属于 (−π/2, π/2]，−π/2 不属于',
  )
  assert.equal(issues[0]?.severity, 'error')
  assert.match(issues[0]?.message ?? '', /\(−π\/2, π\/2\]/u)
})

test('截面形状：多边形缺轮廓或轮廓点非法被检出', () => {
  const doc = imported({
    frameSections: [
      { id: 1, name: '缺轮廓', shape: 'polygon', params: {} },
      {
        id: 2,
        name: '点非法',
        shape: 'polygon',
        params: {},
        outline: [
          [0, 0],
          [0.3, 0],
          [0.3, Number.NaN],
        ],
      },
      {
        id: 3,
        name: '点太少',
        shape: 'polygon',
        params: {},
        outline: [
          [0, 0],
          [0.3, 0],
        ],
      },
    ],
    surfaceSections: [],
  })
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-outline-invalid',
  )
  assert.deepEqual(
    issues.map((issue) => issue.subject),
    [1, 2, 3],
  )
  assert.equal(issues[0]?.severity, 'error')
  assert.match(issues[0]?.message ?? '', /outline/u)
})

test('截面形状：给了 properties 时不再要求 params 齐全（显式特性是权威值）', () => {
  const doc = imported({
    frameSections: [
      {
        id: 1,
        name: '只有特性',
        shape: 'h',
        params: {},
        properties: { A: 0.0117, Iv: 6.752e-5, Iw: 1.9933e-4, J: 7.65e-7 },
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
    surfaceSections: [],
  })
  const issues = validateProjectIssues(doc, baseRegistries()).filter((issue) =>
    issue.code.startsWith('section-'),
  )
  assert.deepEqual(issues, [], 'properties 已给出 A/Iu/Iv/J，缺 params 不影响计算，不该拒绝打开')
})

test('分组父引用不存在被检出', () => {
  const doc = baseDocument()
  const groups: Group[] = [
    { id: 1, kind: 'storey', name: '1F', parentId: 99, attributes: {} },
  ]
  const issues = validateProjectIssues({ ...doc, groups }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'group-parent-missing')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('分组父链成环被检出，每个环只报一次', () => {
  const doc = baseDocument()
  const groups: Group[] = [
    { id: 1, kind: 'storey', name: 'A', parentId: 2, attributes: {} },
    { id: 2, kind: 'storey', name: 'B', parentId: 1, attributes: {} },
  ]
  const issues = validateProjectIssues({ ...doc, groups }, baseRegistries())

  assert.equal(issues.filter((issue) => issue.code === 'group-parent-cycle').length, 2)
})

test('未注册的分组种类按降级报告：warning、指出要装配哪个插件、不抛错', () => {
  const doc = baseDocument()
  const groups: Group[] = [{ id: 1, kind: 'span', name: '第 1 跨', attributes: {} }]
  const issues = validateProjectIssues(
    // 项目声明了 bridge 却没装：降级提示应能指出它，而不是只说"缺东西"。
    { ...doc, specializations: ['multistory', 'bridge'], groups },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'group-kind-unknown')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /span/)
  assert.match(issue?.message ?? '', /bridge/)
  assert.match(issue?.message ?? '', /装配/)
  // 未注册种类连字段含义都不知道：只报降级，不拿 attributes 去猜。
  assert.equal(issues.some((candidate) => candidate.code === 'group-attributes-invalid'), false)
})

test('已注册种类的 attributes 类型不符被检出', () => {
  const doc = baseDocument()
  const groups: Group[] = [{ id: 1, kind: 'storey', name: '1F', attributes: { elevation: '1F' } }]
  const issues = validateProjectIssues(
    { ...doc, groups },
    registriesWithAttributes({ elevation: { type: 'number' } }),
  )

  const issue = issues.find((candidate) => candidate.code === 'group-attributes-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /attributes\.elevation/)
  assert.match(issue?.message ?? '', /数值/)
})

test('已注册种类的必填 attributes 缺失被检出', () => {
  const doc = baseDocument()
  const groups: Group[] = [{ id: 1, kind: 'storey', name: '1F', attributes: {} }]
  const issues = validateProjectIssues(
    { ...doc, groups },
    registriesWithAttributes({ elevation: { type: 'number', required: true } }),
  )

  const issue = issues.find((candidate) => candidate.code === 'group-attributes-invalid')
  assert.match(issue?.message ?? '', /必填/)
})

test('未声明的额外 attributes 不拒绝（旧插件读新文档的降级路径）', () => {
  const doc = baseDocument()
  const groups: Group[] = [
    { id: 1, kind: 'storey', name: '1F', attributes: { elevation: 0, futureField: 'x' } },
  ]
  const issues = validateProjectIssues(
    { ...doc, groups },
    registriesWithAttributes({ elevation: { type: 'number' } }),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'group-attributes-invalid'), false)
})

test('项目声明了未装配的特化：warning，并说明可只读打开', () => {
  const issues = validateProjectIssues(
    { ...baseDocument(), specializations: ['multistory', 'bridge'] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'specialization-missing')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 'bridge')
  assert.match(issue?.message ?? '', /只读/)
})

test('nextId 不大于现有最大 id 被检出（下一次分配会撞号）', () => {
  const issues = validateProjectIssues({ ...baseDocument(), nextId: 2 }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'next-id-too-small')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'nextId')
  assert.match(issue?.message ?? '', /已删除的编号/)
  assert.match(issue?.message ?? '', /旧引用/)
})

test('删除最高 id 后 nextId 不回退：已删除的编号不会被重新发出', () => {
  const doc = baseDocument()
  // 把 id=2 的实体全部删掉：构件 2、截面 2，以及锚在构件 2 上的支座；
  // 同时删掉引用工况「活载」的组合分项（v4 组合按工况名索引）。
  const combination = first(doc.loadCombinations)
  const { 活载: _removed, ...remainingFactors } = combination.factors
  const edited: ProjectDocument = {
    ...doc,
    members: doc.members.filter((member) => member.id !== 2),
    frameSections: doc.frameSections.filter((section) => section.id !== 2),
    supports: doc.supports.filter((support) => support.target.member !== 2),
    loadCases: doc.loadCases.filter((loadCase) => loadCase.name !== '活载'),
    loadCombinations: [{ ...combination, factors: remainingFactors }],
  }

  const issues = validateProjectIssues(edited, baseRegistries())
  assert.deepEqual(issues, [])

  // 删除不回退计数器：下一次分配仍是 3，已删除的 2 永远不再出现。
  assert.equal(edited.nextId, 3)
  assert.deepEqual(allocateEntityId(edited), { id: 3, nextId: 4 })
})

test('id 允许有空洞（删除留下的编号不再发出，计数器只增不减）', () => {
  const issues = validateProjectIssues({ ...baseDocument(), nextId: 10 }, baseRegistries())

  assert.deepEqual(issues, [])
})

test('nextId 不是正整数被检出', () => {
  const issues = validateProjectIssues(imported({ nextId: 0 }), baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'next-id-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'nextId')
  assert.match(issue?.message ?? '', /≥1/)
})

test('v5 删除的模型级 segmentsPerMember：残留时 warning（不静默）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      analysisConfig: {
        ...doc.analysisConfig,
        // 断言说明：这是"v5 文档里残留已删除字段"的运行时输入，类型系统不允许，
        // 但校验器必须能处理磁盘/手改数据。
        discretization: { segmentsPerMember: 4 } as unknown as DiscretizationSettings,
      },
    },
    baseRegistries(),
  )

  const issue = issues.find(
    (candidate) => candidate.code === 'analysis-segments-per-member-removed',
  )
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 'analysisConfig.discretization.segmentsPerMember')
  assert.match(issue?.message ?? '', /v5 删除/)
  assert.match(issue?.message ?? '', /构件级/)
  assert.match(issue?.message ?? '', /不生效/)
})

test('壳目标尺寸非法被检出（合法时不报）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      analysisConfig: {
        ...doc.analysisConfig,
        discretization: { shellTargetSize: 0 },
      },
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'analysis-shell-size-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'analysisConfig.discretization.shellTargetSize')
  assert.match(issue?.message ?? '', /正数/)

  const valid = validateProjectIssues(
    {
      ...doc,
      analysisConfig: { ...doc.analysisConfig, discretization: { shellTargetSize: 0.5 } },
    },
    baseRegistries(),
  )
  assert.deepEqual(valid, [])
})

test('将来才有的支座目标种类按未知报告，不按 member-end 解释', () => {
  const doc = imported({
    supports: [{ id: 1, target: { kind: 'joint', joint: 9 }, preset: 'pinned' }],
  })
  const issues = validateProjectIssues(doc, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-target-unknown')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
})

test('空文档是合法的（没有任何实体时 nextId 可以是 1）', () => {
  const doc: ProjectDocument = {
    ...baseDocument(),
    specializations: [],
    codes: [],
    nextId: 1,
    members: [],
    frameSections: [],
    surfaceSections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }

  assert.deepEqual(validateProjectIssues(doc, baseRegistries()), [])
})

/* ──────────────────── 荷载样式 / 工况引用（v2 新增规则） ──────────────────── */

test('样式的 selfWeightMultiplier 为负被检出；0 与非负有限值通过', () => {
  const doc = baseDocument()
  const negative = validateProjectIssues(
    {
      ...doc,
      patterns: [{ ...first(doc.patterns), selfWeightMultiplier: -1 }, ...doc.patterns.slice(1)],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'pattern-self-weight-invalid')
  assert.equal(negative?.severity, 'error')
  assert.equal(negative?.subject, 1)
  assert.match(negative?.message ?? '', /≥ 0/)

  for (const value of [0, 1.2]) {
    const issues = validateProjectIssues(
      {
        ...doc,
        patterns: [{ ...first(doc.patterns), selfWeightMultiplier: value }, ...doc.patterns.slice(1)],
      },
      baseRegistries(),
    )
    assert.equal(issues.some((candidate) => candidate.code === 'pattern-self-weight-invalid'), false)
  }
})

test('样式的 kind 未知只报 warning（不影响派生，但要点出来）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      patterns: [
        // 断言说明：'blast' 是运行时可能出现的未知种类，类型上先按 unknown 塞入。
        { ...first(doc.patterns), kind: 'blast' as unknown as LoadPattern['kind'] },
        ...doc.patterns.slice(1),
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'pattern-kind-unknown')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /blast/)
})

/* ──────────────── 有枚举、无荷载机制的 kind（校验层显式拒绝） ──────────────── */

/**
 * 把恒载样式（id 1，被工况 1 引用）的种类改成给定值，其余保持自洽。
 *
 * 走 `imported()` 是因为类型层不允许任意 string 当 kind——而被工况引用的
 * 外部文档恰恰可能是任意值，校验器必须自己判断。
 */
function docWithPatternKind(kind: string): ProjectDocument {
  const base = baseDocument()
  return imported({
    patterns: [
      {
        ...first(base.patterns),
        kind,
        // 让 temperature 样式带**真正的**温度荷载：测试的是"kind 能不能被接受"，
        // 不该被"缺少温度荷载 / 没有 α"之类的字段问题干扰。
        ...(kind === 'temperature'
          ? { loads: [{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1e-5 }] }
          : {}),
      },
      ...base.patterns.slice(1),
    ],
  })
}

test('temperature 样式被工况引用 → 不再报"未实现"，文档正常可打开', () => {
  const report = validateProjectDocument(docWithPatternKind('temperature'), baseRegistries())

  assert.equal(
    report.issues.some((issue) => issue.code === 'pattern-kind-not-implemented'),
    false,
    '温度已接通（约束应变 → IR temperatureLoads），不再是"有词无实现"',
  )
  assert.equal(
    report.issues.some((issue) => issue.code.startsWith('temperature-')),
    false,
    `温度字段本身也应合法，实际：${codes(report.issues).join(', ')}`,
  )
  assert.equal(report.ok, true)
})

test('prestress 样式被工况引用 → warning，文案说明需要初应变 / 索单元', () => {
  const report = validateProjectDocument(docWithPatternKind('prestress'), baseRegistries())
  const issue = report.issues.find((candidate) => candidate.code === 'pattern-kind-not-implemented')

  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /初应变/)
  assert.match(issue?.message ?? '', /索单元/)
  assert.match(issue?.message ?? '', /等效结点力/, '仍要给出可执行的替代路径')
  assert.equal(report.ok, true)
})

test('moving 样式被工况引用 → warning，文案说明需要影响线 / 移动荷载工况', () => {
  const report = validateProjectDocument(docWithPatternKind('moving'), baseRegistries())
  const issue = report.issues.find((candidate) => candidate.code === 'pattern-kind-not-implemented')

  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /影响线/)
  assert.match(issue?.message ?? '', /移动荷载工况/)
  assert.equal(report.ok, true)
})

test('两种未实现 kind 使用同一个稳定 warning code，且各自只报一条', () => {
  for (const kind of ['prestress', 'moving']) {
    const warnings = validateProjectIssues(docWithPatternKind(kind), baseRegistries()).filter(
      (candidate) => candidate.code === 'pattern-kind-not-implemented',
    )
    assert.equal(warnings.length, 1, `${kind} 应恰好报一条`)
    assert.equal(warnings[0]?.severity, 'warning', kind)
  }
})

test('两种未实现 kind 的文案都区分"能否打开"与"能否算"（两级分层的可读契约）', () => {
  for (const kind of ['prestress', 'moving']) {
    const issue = validateProjectIssues(docWithPatternKind(kind), baseRegistries()).find(
      (candidate) => candidate.code === 'pattern-kind-not-implemented',
    )
    assert.match(issue?.message ?? '', /仍可打开与编辑/, kind)
    assert.match(issue?.message ?? '', /任何求解都会被派生层拒绝/, kind)
    assert.match(issue?.message ?? '', /当前算不了/, kind)
    assert.match(issue?.message ?? '', /dead/, `${kind}：出路必须可执行`)
  }
})

test('seismic 样式被工况引用只报 warning（可手动施加等效地震力），不阻断计算', () => {
  const report = validateProjectDocument(docWithPatternKind('seismic'), baseRegistries())
  const issue = report.issues.find(
    (candidate) => candidate.code === 'pattern-kind-seismic-manual-only',
  )

  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /底部剪力法/)
  assert.match(issue?.message ?? '', /NodalLoad/)
  assert.match(issue?.message ?? '', /反应谱/)
  assert.equal(report.ok, true, '只有 warning，仍可按只读方式打开')
  assert.equal(
    report.issues.some((candidate) => candidate.code === 'pattern-kind-not-implemented'),
    false,
    'seismic 不能报成 error 级的未实现',
  )
})

test('dead / live / wind / snow 有荷载机制，被引用时不报种类问题', () => {
  for (const kind of ['dead', 'live', 'wind', 'snow']) {
    const issues = validateProjectIssues(docWithPatternKind(kind), baseRegistries())
    assert.deepEqual(issues, [], `${kind} 是有机制的荷载种类，不应产生问题`)
  }
})

test('未被任何工况引用的 temperature 样式不报错（它不参与派生）', () => {
  const base = baseDocument()
  const doc = imported({
    patterns: [{ ...first(base.patterns), kind: 'temperature' }, ...base.patterns.slice(1)],
    // 工况 1 改引活载样式（id 2），让 temperature 样式（id 1）不被任何工况引用；
    // 工况仍非空，不会顺带触发 case-patterns-empty。
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '活载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
    ],
  })

  assert.deepEqual(
    validateProjectIssues(doc, baseRegistries()),
    [],
    '先建样式、后接工况是正常编辑流程，未参与计算的样式不该拦',
  )
})

test('未被引用的 seismic / prestress / moving 样式同样不报（口径一致）', () => {
  for (const kind of ['seismic', 'prestress', 'moving']) {
    const base = baseDocument()
    const doc = imported({
      patterns: [{ ...first(base.patterns), kind }, ...base.patterns.slice(1)],
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
        { name: '活载', type: 'linear-static', loads: [{ pattern: '活载样式', factor: 1  }], spec: { type: 'linear-static' } },
      ],
    })
    assert.deepEqual(validateProjectIssues(doc, baseRegistries()), [], `${kind} 不应被拦`)
  }
})

test('组合引用了含 temperature 样式的工况：不再报"未实现"（温度正常参与计算）', () => {
  const doc = docWithPatternKind('temperature')
  // 基本组合（id 1）引用工况 1，工况 1 引用样式 1——链路成立才有意义。
  assert.ok(
    doc.loadCombinations.some((combination) => combination.factors['恒载'] !== undefined),
  )

  const report = validateProjectDocument(doc, baseRegistries())
  assert.equal(
    report.issues.some((issue) => issue.code === 'pattern-kind-not-implemented'),
    false,
  )
  assert.equal(report.ok, true, '温度样式的文档必须能正常打开')
})

test('多个工况引用同一个未实现样式只报一条，message 点名所有引用工况', () => {
  const base = baseDocument()
  const doc = imported({
    patterns: [{ ...first(base.patterns), kind: 'prestress' }, ...base.patterns.slice(1)],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '活载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } },
    ],
  })

  const warnings = validateProjectIssues(doc, baseRegistries()).filter(
    (candidate) => candidate.code === 'pattern-kind-not-implemented',
  )
  assert.equal(warnings.length, 1, '同一份调用链不该重复刷屏')
  assert.equal(warnings[0]?.severity, 'warning')
  assert.match(warnings[0]?.message ?? '', /恒载/)
  assert.match(warnings[0]?.message ?? '', /活载/)
})

test('未知 kind 仍只报 pattern-kind-unknown，不会被误判成未实现', () => {
  const issues = validateProjectIssues(docWithPatternKind('blast'), baseRegistries())

  const unknown = issues.find((candidate) => candidate.code === 'pattern-kind-unknown')
  assert.equal(unknown?.severity, 'warning')
  assert.equal(
    issues.some((candidate) => candidate.code === 'pattern-kind-not-implemented'),
    false,
  )
})

test('样式缺名字被检出', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      patterns: [{ ...first(doc.patterns), name: '' }, ...doc.patterns.slice(1)],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'pattern-name-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
})

test('样式的 loads 不是数组被报 document-malformed 而不是崩掉', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    imported({
      patterns: [
        { ...first(doc.patterns), loads: 'not-an-array' },
        ...doc.patterns.slice(1),
      ],
    }),
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'document-malformed')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /patterns\[1\]\.loads/)
})

test('启用自重的样式名出现在 density 缺失的 message 里', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'gravity-without-density')
  assert.match(issue?.message ?? '', /恒载样式/)
  assert.match(issue?.message ?? '', /selfWeightMultiplier/)
})

test('多个问题一次性全部返回，而不是只报第一个', () => {
  const doc = baseDocument()
  const bad: ProjectDocument = {
    ...doc,
    conventions: 'bio/v0',
    members: [{ ...first(doc.members), sectionId: 99 }, ...doc.members.slice(1)],
    groups: [{ id: 1, kind: 'span', name: '第 1 跨', attributes: {} }],
  }
  const found = new Set(codes(validateProjectIssues(bad, baseRegistries())))

  assert.ok(found.has('conventions-mismatch'))
  assert.ok(found.has('frame-section-missing'))
  assert.ok(found.has('group-kind-unknown'))
})

/* ─────────────── 板 / 墙：四角点（corners）与壳厚度 ─────────────── */

/**
 * 在自洽文档上追加一块水平板（id 3）。
 *
 * 板的 `points` 是两个**对角角点**（corners[0] / corners[2]），壳的 4 个结点
 * 在 `corners` 上；截面用 `params.thickness`（壳厚），只被板引用时不要求 b/h。
 */
function docWithSlab(
  memberOverrides: Record<string, unknown> = {},
  sectionOverrides: Record<string, unknown> = {},
): ProjectDocument {
  const base = baseDocument()
  return imported({
    nextId: 4,
    frameSections: [...base.frameSections],
    // 板用的截面进 surfaceSections（面截面只有厚度，没有 shape）。
    surfaceSections: [
      { id: 3, name: '板 t=200', params: { thickness: 0.2 }, ...sectionOverrides },
    ],
    members: [
      ...base.members,
      {
        id: 3,
        kind: 'surface',
        sectionId: 3,
        materialId: 1,
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 4, 0],
          [0, 4, 0],
        ],
        ...memberOverrides,
      },
    ],
  })
}

test('板/墙：合法四角点 + params.thickness 的文档自洽，壳截面不要求形状 b/h', () => {
  // 该截面只被板引用：壳只用厚度，不按形状算 A/Iu/Iv/J，所以 params 可以只有 thickness。
  const report = validateProjectDocument(docWithSlab(), baseRegistries())
  assert.deepEqual(report.issues, [], '不应出现 section-params-missing / corners 问题')
  assert.equal(report.ok, true)
})

test('板/墙：缺 corners 时报 member-corners-missing（error），不拿 points 猜', () => {
  const issues = validateProjectIssues(docWithSlab({ corners: undefined }), baseRegistries())
  const issue = issues.find((candidate) => candidate.code === 'member-corners-missing')

  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /4 个角点/)
  assert.match(issue?.message ?? '', /矩形/)
})

test('板/墙：3 个合法角点就是三角面（P6.2），不报 member-corners-*', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      // 三角面：锚点 = corners[0] / corners[2]（最后一点恰好也是 corners[2]）。
      points: [
        [0, 0, 0],
        [6, 4, 0],
      ],
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  const cornerIssues = codes(issues).filter((code) => code.startsWith('member-corners'))
  assert.deepEqual(cornerIssues, [], '三角面是合法面，不应有 corners 问题')
  assert.equal(issues.some((issue) => issue.code === 'member-points-invalid'), false)
})

test('板/墙：corners 是 5 个点（既非三角面也非四角面）时报 member-corners-missing', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
        [0, 4, 0],
        [0, 2, 0],
      ],
    }),
    baseRegistries(),
  )
  assert.ok(codes(issues).includes('member-corners-missing'))
})

test('板/墙：三角面 + none（只导荷）在文档层仍 fail-closed；plate / membrane 合法（P4.2b）', () => {
  const triangleSlab = (behavior: 'plate' | 'membrane' | 'none') =>
    docWithSlab({
      points: [
        [0, 0, 0],
        [6, 4, 0],
      ],
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
      ],
      surface: { behavior },
    })
  // 只导荷的 45° 屈服线按矩形四边推导，三角面没有对应规则。
  for (const behavior of ['none'] as const) {
    const issues = validateProjectIssues(triangleSlab(behavior), baseRegistries())
    const issue = issues.find(
      (candidate) => candidate.code === 'member-corners-triangle-behavior-unsupported',
    )
    assert.ok(issue !== undefined, `${behavior} 在三角面上必须报错`)
    assert.equal(issue?.severity, 'error')
    assert.match(issue?.message ?? '', /三角面/)
    assert.match(issue?.message ?? '', /plate3|membrane3/)
  }
  // plate / membrane（P4.2b）是合法组合：文档校验不再报"只允许 shell"。
  for (const behavior of ['plate', 'membrane'] as const) {
    const issues = validateProjectIssues(triangleSlab(behavior), baseRegistries())
    assert.equal(
      issues.some((candidate) => candidate.code === 'member-corners-triangle-behavior-unsupported'),
      false,
      `${behavior} 在三角面上不应再报"只允许 shell"`,
    )
  }
})

test('板/墙：三角面三点自然共面，不报 member-corners-non-planar', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      points: [
        [0, 0, 0],
        [6, 4, 0.8],
      ],
      corners: [
        [0, 0, 0],
        [6, 0, 0.4],
        [6, 4, 0.8],
      ],
    }),
    baseRegistries(),
  )
  assert.equal(
    issues.some((issue) => issue.code === 'member-corners-non-planar'),
    false,
    '三个点总是共面，没有"翘曲"这回事',
  )
})

test('板/墙：三角面退化（共线 / 相邻点重合）报 member-corners-degenerate / -duplicate', () => {
  const collinear = validateProjectIssues(
    docWithSlab({
      points: [
        [0, 0, 0],
        [6, 0, 0],
      ],
      corners: [
        [0, 0, 0],
        [3, 0, 0],
        [6, 0, 0],
      ],
    }),
    baseRegistries(),
  )
  assert.ok(codes(collinear).includes('member-corners-degenerate'), '三点共线面积为零')

  const duplicate = validateProjectIssues(
    docWithSlab({
      points: [
        [0, 0, 0],
        [6, 4, 0],
      ],
      corners: [
        [0, 0, 0],
        [0, 0, 0],
        [6, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  assert.ok(
    codes(duplicate).includes('member-corners-duplicate'),
    '相邻角点重合：两条路径同码（编辑入口也是 member-corners-duplicate）',
  )
})

test('板/墙：corners 与 points 不一致时报 member-corners-inconsistent（error）', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      // 相邻角点（应为对角 corners[0] / corners[2]）。
      points: [
        [0, 0, 0],
        [0, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-inconsistent')

  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /corners\[0\]/)
  assert.match(issue?.message ?? '', /corners\[2\]/)
})

test('板/墙：四角点不共面时给 warning（内核会投影到局部平面，是近似）', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
        [0, 4, 0.5],
      ],
    }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-non-planar')

  assert.equal(issue?.severity, 'warning', '不阻断派生，但必须让用户看到这不是精确曲面壳')
  assert.match(issue?.message ?? '', /不共面/)
  assert.match(issue?.message ?? '', /投影/)
  assert.equal(
    issues.some((candidate) => candidate.code === 'member-corners-inconsistent'),
    false,
  )
})

test('板/墙：corners 相邻点重合报 member-corners-duplicate（error）', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      corners: [
        [0, 0, 0],
        [0, 0, 0],
        [6, 4, 0],
        [0, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  assert.ok(codes(issues).includes('member-corners-duplicate'))
})

test('板/墙：points 不是两个对角角点时报 member-points-invalid', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      points: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
        [0, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-points-invalid')
  assert.match(issue?.message ?? '', /两个\*\*锚点角点\*\*/)
})

test('板/墙：非板/墙构件带 corners 时给 warning（不静默接受歧义）', () => {
  const base = baseDocument()
  const beam = { ...first(base.members), corners: [[0, 0, 0], [6, 0, 0], [6, 1, 0], [0, 1, 0]] as const }
  const issues = validateProjectIssues(
    { ...base, members: [beam, ...base.members.slice(1)] },
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-ignored')

  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /只对面/)
})

test('板/墙：截面缺 params.thickness 时报 section-thickness-missing（error）', () => {
  const issues = validateProjectIssues(
    docWithSlab({}, { params: { b: 0.3, h: 0.6 } }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'section-thickness-missing')

  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /params 缺少 thickness/)
})

test('板/墙：params.thickness 非正时报 section-thickness-invalid（error）', () => {
  const issues = validateProjectIssues(
    docWithSlab({}, { params: { thickness: 0 } }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'section-thickness-invalid')

  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /正的有限数/)
})

/* ─────────────── 面的刚度行为（surface.behavior）─────────────── */

test('surface.behavior：未知值报 error，不静默当成 shell', () => {
  // 运行时来自更新版本文档 / 手改 JSON：类型系统之外的值也必须被点到名。
  const doc = imported({
    members: [
      { ...first(baseDocument().members), surface: { behavior: 'no-stiffness' } },
      ...baseDocument().members.slice(1),
    ],
  })
  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'member-surface-behavior-not-applicable',
  )
  // frame 上出现 surface 本来就是 error；这里确认它不会被静默当成缺省。
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
})

test('surface.behavior：面上给未知值 → member-surface-behavior-unknown', () => {
  for (const behavior of ['no-stiffness', null, 7, {}, []]) {
    const doc = docWithSlab({ surface: { behavior } })
    const issues = validateProjectIssues(doc, baseRegistries())
    assert.ok(
      codes(issues).includes('member-surface-behavior-unknown') ||
        codes(issues).includes('member-surface-behavior-invalid'),
      `surface.behavior=${String(behavior)} 必须报问题`,
    )
  }
})

test('surface：畸形输入（非对象）只报问题、不抛异常', () => {
  for (const surface of [null, 7, 'shell', []]) {
    const doc = docWithSlab({ surface })
    const issues = validateProjectIssues(doc, baseRegistries())
    assert.ok(codes(issues).includes('member-surface-behavior-invalid'), `surface=${String(surface)}`)
  }
})

test('surface：框架 / 体块上出现 surface → member-surface-behavior-not-applicable（error）', () => {
  for (const kind of ['frame', 'solid'] as const) {
    const doc = imported({
      members: [
        { ...first(baseDocument().members), kind, surface: { behavior: 'shell' } },
        ...baseDocument().members.slice(1),
      ],
    })
    const issue = validateProjectIssues(doc, baseRegistries()).find(
      (candidate) => candidate.code === 'member-surface-behavior-not-applicable',
    )
    assert.equal(issue?.severity, 'error')
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /只对 kind=surface 有意义/)
  }
})

test('v4 的 behavior 字段残留在 v5 文档：warning（派生会显式失败）', () => {
  const doc = imported({
    members: [
      { ...first(baseDocument().members), behavior: 'load-only' },
      ...baseDocument().members.slice(1),
    ],
  })
  const issues = validateProjectIssues(doc, baseRegistries())
  const issue = issues.find((candidate) => candidate.code === 'member-behavior-removed')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /v4 文档不再支持打开/)
  assert.match(issue?.message ?? '', /surface.behavior/)
})

test('surface.behavior = none：缺 corners 报 member-corners-missing（导荷需要四角点）', () => {
  const issues = validateProjectIssues(
    docWithSlab({ surface: { behavior: 'none' }, corners: undefined }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-missing')

  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /只导荷面/)
  assert.match(issue?.message ?? '', /四条边/)
  assert.match(issue?.message ?? '', /导荷/)
})

test('surface.behavior = none：截面不要求 thickness，shell 面仍要求', () => {
  // 同一个只被面引用的截面：只导荷面能通过，shell 面必须补厚度。
  const loadOnly = validateProjectDocument(
    docWithSlab({ surface: { behavior: 'none' } }, { params: {} }),
    baseRegistries(),
  )
  assert.equal(
    codes(loadOnly.issues).includes('section-thickness-missing'),
    false,
    'none 不派生单元，厚度无意义',
  )
  assert.equal(
    codes(loadOnly.issues).includes('section-params-missing'),
    false,
    '只被面引用的截面本来就不要求形状 b/h',
  )
  assert.equal(loadOnly.ok, true)

  const structural = validateProjectDocument(
    docWithSlab({}, { params: {} }),
    baseRegistries(),
  )
  const issue = structural.issues.find(
    (candidate) => candidate.code === 'section-thickness-missing',
  )
  assert.equal(issue?.severity, 'error', '缺省 shell 必须要求厚度')
  assert.match(issue?.message ?? '', /surface.behavior 改成 none/)
})

test('surface.behavior = none：同一截面同时被 shell 面与只导荷面引用时仍要求厚度', () => {
  const base = baseDocument()
  const doc = imported({
    nextId: 5,
    frameSections: [...base.frameSections],
    // 同一条面截面（id 4，缺厚度）同时被 shell 面与只导荷面引用：
    // shell 侧需要厚度，所以仍要报 section-thickness-missing。
    surfaceSections: [{ id: 4, name: '面（缺厚度）', params: {} }],
    members: [
      ...base.members,
      {
        id: 3,
        kind: 'surface',
        sectionId: 4,
        materialId: 1,
        points: [[0, 0, 0], [6, 4, 0]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
      },
      {
        id: 4,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 4,
        materialId: 1,
        points: [[0, 0, 0], [6, 4, 0]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
      },
    ],
  })
  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'section-thickness-missing',
  )
  assert.equal(issue?.severity, 'error', '截面被 shell 面引用，厚度仍是必需项')
})

test('surface.behavior = none：不要求 materialId（不派生单元、不自重），shell 面仍要求', () => {
  // baseDocument 的恒载样式 selfWeightMultiplier=1，缺 materialId 对结构构件是
  // error（自重会变成 0）；只导荷面不产生自重，不应被这条口径误伤。
  const loadOnly = validateProjectDocument(
    docWithSlab({ surface: { behavior: 'none' }, materialId: undefined }),
    baseRegistries(),
  )
  assert.equal(
    codes(loadOnly.issues).includes('member-material-missing'),
    false,
    '只导荷面没有 E / 密度需求，不该要求 materialId',
  )
  assert.equal(loadOnly.ok, true)

  const structural = validateProjectDocument(
    docWithSlab({ materialId: undefined }),
    baseRegistries(),
  )
  const issue = structural.issues.find(
    (candidate) => candidate.code === 'member-material-missing',
  )
  assert.equal(issue?.severity, 'error', 'shell 面缺 materialId 仍会取不到 E / 密度')
})


/* ───────────────────────── 变截面（taper）───────────────────────── */

/**
 * 给梁（构件 1）加一份变截面定义，并**默认去掉 sectionId**（两者互斥，同时给出
 * 只会得到一条 warning）。截面表补一个 `KL-2 300×300`（id 3）供端部桩号引用。
 */
function docWithTaper(
  memberPatch: Record<string, unknown> = {},
  documentPatch: Record<string, unknown> = {},
): ProjectDocument {
  const base = baseDocument()
  const beam = base.members[0]
  if (beam === undefined) throw new Error('测试夹具缺梁')
  return imported({
    nextId: 4,
    frameSections: [
      ...base.frameSections,
      { id: 3, name: 'KL-2 300×300', shape: 'rect', params: { b: 0.3, h: 0.3 } },
    ],
    surfaceSections: [],
    members: [
      {
        ...beam,
        sectionId: undefined,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 1 },
            { at: 1, sectionId: 3 },
          ],
        },
        ...memberPatch,
      },
      base.members[1]!,
    ],
    ...documentPatch,
  })
}

/** 变截面桩号（at=0 → 截面 1，at=1 → 截面 3）；测试按需替换。 */
const TAPER_STATIONS = [
  { at: 0, sectionId: 1 },
  { at: 1, sectionId: 3 },
] as const

test('变截面：合法 taper（含两端、升序、引用存在的截面）不产生任何问题', () => {
  const report = validateProjectDocument(docWithTaper(), baseRegistries())
  assert.deepEqual(report.issues, [])
  assert.equal(report.ok, true)

  // taperSegments 合法（1 / 64 两个端点）同样不应产生问题。
  for (const segments of [1, 4, 64]) {
    const withSegments = validateProjectDocument(
      docWithTaper({ taperSegments: segments }),
      baseRegistries(),
    )
    assert.deepEqual(withSegments.issues, [], `taperSegments=${segments} 应当合法`)
  }
})

test('变截面：taper 与 sectionId 同时给出只报 warning（taper 优先），不阻止计算', () => {
  const report = validateProjectDocument(docWithTaper({ sectionId: 1 }), baseRegistries())
  const issue = report.issues.find((candidate) => candidate.code === 'member-taper-section-conflict')
  assert.equal(issue?.severity, 'warning', '过渡期写法不该阻断计算')
  assert.ok(issue?.message.includes('sectionId 被**忽略**'), '文案必须说清哪个字段不生效')
  assert.equal(report.ok, true)
  assert.equal(report.issues.length, 1, '不应再产生别的 error')
})

test('变截面：stations 少于 2 / 未含 0 与 1 / 非升序 / 重复 at 都报 error', () => {
  const cases: { label: string; stations: unknown; code: string }[] = [
    { label: '只有一个桩号', stations: [{ at: 0, sectionId: 1 }], code: 'member-taper-stations-invalid' },
    {
      label: '缺少 at=1',
      stations: [
        { at: 0, sectionId: 1 },
        { at: 0.5, sectionId: 3 },
      ],
      code: 'member-taper-stations-endpoints',
    },
    {
      label: '缺少 at=0',
      stations: [
        { at: 0.5, sectionId: 1 },
        { at: 1, sectionId: 3 },
      ],
      code: 'member-taper-stations-endpoints',
    },
    {
      label: '倒序',
      stations: [
        { at: 0, sectionId: 1 },
        { at: 0.8, sectionId: 3 },
        { at: 0.4, sectionId: 1 },
        { at: 1, sectionId: 3 },
      ],
      code: 'member-taper-stations-order',
    },
    {
      label: '重复 at',
      stations: [
        { at: 0, sectionId: 1 },
        { at: 0.5, sectionId: 3 },
        { at: 0.5, sectionId: 1 },
        { at: 1, sectionId: 3 },
      ],
      code: 'member-taper-station-at-duplicate',
    },
  ]
  for (const item of cases) {
    const report = validateProjectDocument(
      docWithTaper({ taper: { kind: 'linear', stations: item.stations } }),
      baseRegistries(),
    )
    const issue = report.issues.find((candidate) => candidate.code === item.code)
    assert.equal(issue?.severity, 'error', `${item.label}：应报 ${item.code}`)
    assert.equal(report.ok, false)
  }
})

test('变截面：at 非有限 / 越界报 error，且不因一个坏桩号漏掉后面的检查', () => {
  const invalidAt: unknown[] = [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, '0.5']
  for (const at of invalidAt) {
    const report = validateProjectDocument(
      docWithTaper({
        taper: {
          kind: 'linear',
          stations: [
            { at, sectionId: 1 },
            { at: 1, sectionId: 3 },
          ],
        },
      }),
      baseRegistries(),
    )
    const issue = report.issues.find(
      (candidate) => candidate.code === 'member-taper-station-at-invalid',
    )
    assert.equal(issue?.severity, 'error', `at=${String(at)} 必须报 at-invalid`)
    assert.equal(report.ok, false)
  }

  // 桩号截面引用悬空是**另一条**独立问题，不能被 at 的错误掩盖。
  const dangling = validateProjectDocument(
    docWithTaper({
      taper: {
        kind: 'linear',
        stations: [
          { at: 0, sectionId: 1 },
          { at: 1, sectionId: 99 },
        ],
      },
    }),
    baseRegistries(),
  )
  const missing = dangling.issues.find((candidate) => candidate.code === 'frame-section-missing')
  assert.equal(missing?.severity, 'error')
  assert.ok(missing?.message.includes('taper.stations[1]'), '文案必须指出是哪个桩号悬空')
})

test('变截面：未知 kind / 桩号 sectionId 非正整数都报 error', () => {
  const unknownKind = validateProjectDocument(
    docWithTaper({ taper: { kind: 'cubic', stations: TAPER_STATIONS } }),
    baseRegistries(),
  )
  const kindIssue = unknownKind.issues.find(
    (candidate) => candidate.code === 'member-taper-kind-unknown',
  )
  assert.equal(kindIssue?.severity, 'error', '未知插值方式不能被静默当成 linear')

  for (const sectionId of [0, -1, 1.5, '1']) {
    const report = validateProjectDocument(
      docWithTaper({
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId },
            { at: 1, sectionId: 3 },
          ],
        },
      }),
      baseRegistries(),
    )
    assert.ok(
      codes(report.issues).includes('member-taper-station-section-invalid'),
      `sectionId=${String(sectionId)} 必须报桩号截面非法`,
    )
  }
})

test('变截面：taperSegments 必须是 1–64 的整数；没有 taper 时给出 warning', () => {
  for (const segments of [0, -1, 65, 2.5, Number.NaN, '4']) {
    const report = validateProjectDocument(
      docWithTaper({ taperSegments: segments }),
      baseRegistries(),
    )
    const issue = report.issues.find(
      (candidate) => candidate.code === 'member-taper-segments-invalid',
    )
    assert.equal(issue?.severity, 'error', `taperSegments=${String(segments)} 必须报 error`)
  }

  const withoutTaper = validateProjectDocument(
    docWithTaper({ taper: undefined, taperSegments: 8 }),
    baseRegistries(),
  )
  const issue = withoutTaper.issues.find(
    (candidate) => candidate.code === 'member-taper-segments-without-taper',
  )
  assert.equal(issue?.severity, 'warning', '字段不生效要显式提示，而不是静默忽略')
  assert.equal(withoutTaper.ok, true)
})

test('变截面：只对梁 / 柱有意义，板 / 墙上报 error', () => {
  const report = validateProjectDocument(
    docWithSlab({
      taper: { kind: 'linear', stations: TAPER_STATIONS },
    }),
    baseRegistries(),
  )
  const issue = report.issues.find(
    (candidate) => candidate.code === 'member-taper-not-applicable',
  )
  assert.equal(issue?.severity, 'error', '板 / 墙没有"沿杆长变截面"，必须显式拒绝')
  assert.equal(report.ok, false)
})

test('变截面：畸形输入（null / 非数组 / 非对象桩号）只报问题、不抛异常', () => {
  const malformed: { label: string; taper: unknown }[] = [
    { label: 'taper=null', taper: null },
    { label: 'taper=字符串', taper: 'linear' },
    { label: 'stations=null', taper: { kind: 'linear', stations: null } },
    { label: 'stations=对象', taper: { kind: 'linear', stations: { at: 0 } } },
    {
      label: '桩号是 null',
      taper: { kind: 'linear', stations: [null, { at: 1, sectionId: 3 }] },
    },
    {
      label: '桩号是标量',
      taper: { kind: 'linear', stations: [0.5, { at: 1, sectionId: 3 }] },
    },
    {
      label: 'at 是字符串',
      taper: {
        kind: 'linear',
        stations: [
          { at: '0', sectionId: 1 },
          { at: 1, sectionId: 3 },
        ],
      },
    },
  ]
  for (const item of malformed) {
    const report = validateProjectDocument(docWithTaper({ taper: item.taper }), baseRegistries())
    assert.equal(report.ok, false, `${item.label}：必须报 error`)
    assert.ok(
      report.issues.some((candidate) => candidate.code === 'document-malformed') ||
        report.issues.some((candidate) => candidate.code.startsWith('member-taper')),
      `${item.label}：必须给出可诊断的问题码`,
    )
  }
})

/* ──────────────── 变截面总段数上限（桩号数 / 总段数）─────────────── */

/** 生成 `count` 个升序桩号（0..1 均分），截面在 1 / 3 之间交替。 */
function taperStations(count: number): { at: number; sectionId: number }[] {
  return Array.from({ length: count }, (_, index) => ({
    at: index / (count - 1),
    sectionId: index % 2 === 0 ? 1 : 3,
  }))
}

test('变截面：桩号数上限 64 —— 64 个合法，65 个报 error（只限份数挡不住总段数）', () => {
  const atLimit = validateProjectDocument(
    docWithTaper({ taper: { kind: 'linear', stations: taperStations(64) } }),
    baseRegistries(),
  )
  assert.deepEqual(atLimit.issues, [], '64 个桩号 × 缺省 4 份 = 252 段，应在两道上限之内')

  const overLimit = validateProjectDocument(
    docWithTaper({ taper: { kind: 'linear', stations: taperStations(65) } }),
    baseRegistries(),
  )
  const issue = overLimit.issues.find(
    (candidate) => candidate.code === 'member-taper-stations-too-many',
  )
  assert.equal(issue?.severity, 'error', '桩号数超限必须显式失败，而不是派生出上千单元')
  assert.ok(issue?.message.includes('65'), '文案要给出实际桩号数')
  assert.equal(overLimit.ok, false)
})

test('变截面：单构件总段数上限 256 —— 256 段合法，超出报 error', () => {
  // 5 桩号 × 64 份 = 256，正好在上限上。
  const atLimit = validateProjectDocument(
    docWithTaper({ taper: { kind: 'linear', stations: taperStations(5) }, taperSegments: 64 }),
    baseRegistries(),
  )
  assert.deepEqual(atLimit.issues, [], '正好 256 段是允许的边界')

  // 6 桩号 × 64 份 = 320 > 256：桩号与每段份数各自都合法，只有总段数超限。
  const overLimit = validateProjectDocument(
    docWithTaper({ taper: { kind: 'linear', stations: taperStations(6) }, taperSegments: 64 }),
    baseRegistries(),
  )
  const issue = overLimit.issues.find(
    (candidate) => candidate.code === 'member-taper-total-segments-exceeded',
  )
  assert.equal(issue?.severity, 'error')
  assert.ok(issue?.message.includes('320'), '文案要给出实际总段数')
  assert.equal(overLimit.ok, false)
})

/* ────────────────────── 弧长法（arc-length）文档设置 ────────────────────── */

/** 把 baseDocument 切成 arc-length，并按需挂 arcLength 参数 / 构件补丁（可传坏值）。 */
function arcLengthDocument(
  patch: {
    readonly memberPatch?: Record<string, unknown>
  } = {},
): ProjectDocument {
  const base = baseDocument()
  const doc = imported({
    ...(patch.memberPatch === undefined
      ? {}
      : {
          members: [
            { ...first(base.members), ...patch.memberPatch },
            ...base.members.slice(1),
          ],
        }),
  })
  return withNonlinear(doc, 'arc-length')
}

test('弧长法文档：beta≠0 → error（共旋单元没有 Iyz 耦合）；文案写明是弧长法', () => {
  const issues = issuesOf(arcLengthDocument({ memberPatch: { beta: 0.2 } }))
  const issue = issues.find((candidate) => candidate.code === 'member-beta-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /几何非线性分析/)
})

test('弧长法文档：非零 offsets → error（共旋单元没有刚臂偏移）；文案写明是弧长法', () => {
  const issues = issuesOf(
    arcLengthDocument({ memberPatch: { offsets: { j: [0, 0, 0.2] } } }),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-offsets-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /几何非线性分析/)
})

function withFirstMember(patch: Record<string, unknown>): ProjectDocument {
  const base = baseDocument()
  return imported({
    members: [{ ...first(base.members), ...patch }, ...base.members.slice(1)],
  })
}

function issuesOf(doc: ProjectDocument): readonly DocumentIssue[] {
  return validateProjectIssues(doc, baseRegistries())
}

function codeCount(doc: ProjectDocument, code: string): number {
  return codes(issuesOf(doc)).filter((candidate) => candidate === code).length
}

test('截面朝向：beta 非有限数 → error（member-beta-invalid），不静默当 0', () => {
  for (const beta of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const issues = issuesOf(withFirstMember({ beta }))
    const issue = issues.find((candidate) => candidate.code === 'member-beta-invalid')
    assert.equal(issue?.severity, 'error', `beta=${String(beta)} 必须报 error`)
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /有限数/)
  }
})

test('截面朝向：beta 用在面上 → error（member-beta-not-applicable），提示改用 corners', () => {
  for (const beta of [0.2, 0]) {
    const issues = issuesOf(docWithSlab({ beta }))
    const issue = issues.find((candidate) => candidate.code === 'member-beta-not-applicable')
    assert.equal(issue?.severity, 'error', `beta=${beta} 用在面上必须报 error`)
    assert.equal(issue?.subject, 3)
    assert.match(issue?.message ?? '', /corners/)
    assert.match(issue?.message ?? '', /只有框架/)
  }
})

test('端部刚臂：offsets 形状/分量非法 → error（member-offsets-invalid）', () => {
  for (const offsets of [
    { i: [0, Number.NaN, 0] },
    { j: [0, 0, Number.POSITIVE_INFINITY] },
    { i: [0, 0] },
    { i: 'up' },
    3,
  ]) {
    const issues = issuesOf(withFirstMember({ offsets }))
    const issue = issues.find((candidate) => candidate.code === 'member-offsets-invalid')
    assert.equal(issue?.severity, 'error', `offsets=${JSON.stringify(offsets)} 必须报 error`)
    assert.match(issue?.message ?? '', /offsets/)
  }
})

test('端部刚臂：offsets 用在面上 → error（member-offsets-not-applicable）', () => {
  const issues = issuesOf(docWithSlab({ offsets: { i: [0.1, 0, 0] } }))
  const issue = issues.find((candidate) => candidate.code === 'member-offsets-not-applicable')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /没有.*刚臂|刚臂/)
})

test('端部刚臂：非零 offsets + 几何非线性 → error（共旋单元不支持刚臂）', () => {
  const base = baseDocument()
  const doc = withNonlinear(
    imported({
      members: base.members.map((member) =>
        member.id === 1 ? { ...member, offsets: { i: [0.25, 0, 0] } } : member,
      ),
    }),
  )
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'member-offsets-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /偏移点建节点/)
})

test('端部刚臂：零 offsets + 几何非线性不报错（没有刚臂就不触犯内核限制）', () => {
  const base = baseDocument()
  const doc = withNonlinear(
    imported({
      members: base.members.map((member) =>
        member.id === 1 ? { ...member, offsets: { i: [0, 0, 0], j: [0, 0, 0] } } : member,
      ),
    }),
  )
  assert.equal(codeCount(doc, 'member-offsets-nonlinear'), 0)
})

/* ────────────────────── 端部释放（releases） ────────────────────── */

test('端部释放：合法的 12 个分量通过校验（同端顺序不构成语义）', () => {
  const legal: readonly Record<string, unknown>[] = [
    { i: ['rv', 'rw'] },
    { j: ['rv', 'rw'] },
    // 两端同时释放弯曲 = 标准两端铰接
    { i: ['rv', 'rw'], j: ['rv', 'rw'] },
    // 单端释放任一平动 / 扭转都合法（另一端刚接就没有机构）
    { i: ['du'] },
    { i: ['dv'] },
    { i: ['dw'] },
    { i: ['ru'] },
    // 一端 6 个 = 该端完全铰
    { i: ['du', 'dv', 'dw', 'ru', 'rv', 'rw'] },
    // 顺序不构成语义
    { j: ['rw', 'rv'] },
    // 空 / 只有一端空 = 没有释放
    {},
    { i: [] },
    { i: [], j: [] },
    { i: ['rv', 'rw'], j: [] },
  ]
  for (const releases of legal) {
    const doc = withFirstMember({ releases })
    const issues = issuesOf(doc).filter((issue) => issue.code.startsWith('member-release'))
    assert.deepEqual(issues, [], `${JSON.stringify(releases)} 必须合法：${JSON.stringify(issues)}`)
  }
})

test('端部释放：未知分量 / 重复 / 非数组 → error，且不因畸形输入抛 TypeError', () => {
  const cases: readonly { readonly releases: unknown; readonly code: string }[] = [
    { releases: { i: ['rz'] }, code: 'member-release-invalid' },
    { releases: { j: ['rv', 'rv'] }, code: 'member-release-duplicate' },
    { releases: { i: 'rv' }, code: 'member-release-invalid' },
    { releases: { i: null }, code: 'member-release-invalid' },
    { releases: { i: [42] }, code: 'member-release-invalid' },
    { releases: 3, code: 'member-release-invalid' },
  ]
  for (const entry of cases) {
    const issues = issuesOf(withFirstMember({ releases: entry.releases })).filter((issue) =>
      issue.code.startsWith('member-release'),
    )
    assert.ok(
      issues.some((issue) => issue.code === entry.code),
      `${JSON.stringify(entry.releases)} 应报 ${entry.code}，实际 ${JSON.stringify(issues)}`,
    )
    for (const issue of issues) assert.equal(issue.severity, 'error')
  }
})

test('端部释放：非 frame 构件（板）带释放 → error（member-release-type-unsupported）', () => {
  const issues = validateProjectIssues(
    docWithSlab({ releases: { i: ['rv'] } }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-release-type-unsupported')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  // 可操作性：点名可用构件种类与"删除 releases / 改 kind"两条改法
  for (const kind of ['frame', 'frame', 'frame', 'frame']) {
    assert.match(issue?.message ?? '', new RegExp(kind))
  }
  assert.match(issue?.message ?? '', /删除 releases/)
})

test('端部释放：两端同名平动 / 扭转 → 机构 error；两端弯曲允许', () => {
  for (const dof of ['du', 'dv', 'dw', 'ru'] as const) {
    const issue = issuesOf(withFirstMember({ releases: { i: [dof], j: [dof] } })).find(
      (candidate) => candidate.code === 'member-release-mechanism',
    )
    assert.equal(issue?.severity, 'error', `${dof} 两端释放必须被拒绝`)
    assert.match(issue?.message ?? '', new RegExp(dof))
    assert.match(issue?.message ?? '', /机构/)
    assert.match(issue?.message ?? '', /只释放一端/)
  }
  for (const dof of ['rv', 'rw'] as const) {
    const issues = issuesOf(withFirstMember({ releases: { i: [dof], j: [dof] } })).filter(
      (issue) => issue.code.startsWith('member-release'),
    )
    assert.deepEqual(issues, [], `两端释放 ${dof} 是标准两端铰接，必须允许`)
  }
})

test('端部释放：几何非线性 → error（共旋单元没有释放入口），文案给可行改法', () => {
  const doc = withNonlinear(withFirstMember({ releases: { i: ['rv', 'rw'] } }))
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'member-release-in-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /非线性|共旋/)
  assert.match(issue?.message ?? '', /错开大于结点容差/)
  assert.match(issue?.message ?? '', /Link 单元/)
  assert.match(issue?.message ?? '', /会被派生合并/)
})

test('端部释放：P-Δ（solution: p-delta）走线性 frame3d，不按共旋路径拒绝', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, releases: { i: ['rv', 'rw'] } } : member,
    ),
    loadCases: [...base.loadCases, nonlinearAnalysisCase('standard', { solution: 'p-delta' })],
  })
  assert.equal(
    codeCount(doc, 'member-release-in-nonlinear'),
    0,
    'P-Δ 用线性 frame3d + K_g，释放入口存在；混合释放由内核 fail-closed，不在文档层一刀切',
  )
})

test('端部释放：写出 → 读回仍是同一份释放', () => {
  const doc = withFirstMember({ releases: { i: ['rv', 'rw'] } })
  assert.equal(doc.formatVersion, 6, 'releases 形状不变')
  const roundTripped = JSON.parse(JSON.stringify(doc)) as ProjectDocument
  assert.deepEqual(
    roundTripped.members[0]?.releases,
    { i: ['rv', 'rw'] },
    'JSON 往返必须原样带上 releases',
  )
  assert.deepEqual(issuesOf(roundTripped), [], '往返后的文档仍自洽')
  // 老文档没有 releases = 两端刚接，读取行为不变。
  const legacy = imported({})
  assert.equal('releases' in first(legacy.members), false)
  assert.deepEqual(issuesOf(legacy), [])
})

test('截面朝向：非零 beta + 几何非线性 → error（共旋单元没有 Iyz 耦合）', () => {
  const base = baseDocument()
  const doc = withNonlinear(
    imported({
      members: base.members.map((member) =>
        member.id === 1 ? { ...member, beta: 0.2 } : member,
      ),
    }),
  )
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'member-beta-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /Iyz/)
  assert.match(issue?.message ?? '', /linear/)
})

test('截面朝向：beta=0 + 几何非线性不报错（没有转角就没有 Iyz）', () => {
  const base = baseDocument()
  const doc = withNonlinear(
    imported({
      members: base.members.map((member) => (member.id === 1 ? { ...member, beta: 0 } : member)),
    }),
  )
  assert.equal(codeCount(doc, 'member-beta-nonlinear'), 0)
})

test('截面朝向：beta 与 principalAngle 允许同时出现（派生相加成 sectionAngle）', () => {
  const base = baseDocument()
  const patched = imported({
    frameSections: [{ ...first(base.frameSections), principalAngle: 0.1 }, ...base.frameSections.slice(1)],
    surfaceSections: [],
    members: [{ ...first(base.members), beta: 0.2 }, ...base.members.slice(1)],
  })
  const issues = issuesOf(patched)
  assert.equal(
    issues.filter((issue) => issue.code.startsWith('member-beta') || issue.code.startsWith('member-offsets'))
      .length,
    0,
    'beta 与 principalAngle 同时存在是允许的（相加，不是冲突）',
  )
})

test('端部刚臂：非零 offsets 与变截面（taper）允许同时出现（刚臂只作用于构件两端）', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) =>
      member.id === 1
        ? {
            ...member,
            offsets: { i: [0.25, 0, 0], j: [0, 0, -0.1] },
            taper: {
              kind: 'linear',
              stations: [
                { at: 0, sectionId: 1 },
                { at: 1, sectionId: 1 },
              ],
            },
          }
        : member,
    ),
  })
  const issues = issuesOf(doc)
  assert.equal(codeCount(doc, 'member-offsets-nonlinear'), 0)
  assert.equal(
    issues.filter((issue) => issue.code.startsWith('member-offsets')).length,
    0,
    '变截面 + 刚臂是允许组合，不应报错',
  )
})

/* ─────────────────────────── Link（两结点线性连接） ─────────────────────────── */

/**
 * 在最小文档上挂 `links`。
 *
 * `nextId: 10` 让 Link id（3 起）不撞高水位线——`nextId` 是**单一**计数器，
 * Link 与构件共用；id 空间按集合分别查重（引用字段自带类型）。
 */
function docWithLinks(links: readonly unknown[]): ProjectDocument {
  return imported({ links, nextId: 10 })
}

test('Link：合法的两结点连接不报问题；缺省 links（旧文档）同样不报问题', () => {
  assert.deepEqual(issuesOf(imported({ links: [] })), [])
  // 隔震垫：两端有实际距离，k1..k3 平动刚度、k4..k6 转动刚度为 0。
  const doc = docWithLinks([
    {
      id: 3,
      name: '隔震垫',
      positions: [
        [0, 0, 0],
        [0, 0, 0.2],
      ],
      stiffness: [1.5e7, 1.5e7, 2.0e7, 0, 0, 0],
    },
  ])
  assert.deepEqual(issuesOf(doc), [])
})

test('Link：负刚度 → error（link-stiffness-negative），不按"很软的弹簧"放过', () => {
  const issues = issuesOf(
    docWithLinks([
      {
        id: 3,
        positions: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        stiffness: [1e7, 0, 0, 0, 0, -2e6],
      },
    ]),
  )
  const issue = issues.find((candidate) => candidate.code === 'link-stiffness-negative')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /第 6 个刚度为负/)
  assert.match(issue?.message ?? '', /自激失稳/)
})

test('Link：六个刚度全为 0 → error（link-stiffness-all-zero），等于没建', () => {
  const issues = issuesOf(
    docWithLinks([
      {
        id: 3,
        positions: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        stiffness: [0, 0, 0, 0, 0, 0],
      },
    ]),
  )
  const issue = issues.find((candidate) => candidate.code === 'link-stiffness-all-zero')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /不连接任何自由度/)
})

test('Link：NaN / Infinity 刚度 → error（link-stiffness-nonfinite），不当 0 处理', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const issues = issuesOf(
      docWithLinks([
        {
          id: 3,
          positions: [
            [0, 0, 0],
            [1, 0, 0],
          ],
          stiffness: [1e7, bad, 0, 0, 0, 0],
        },
      ]),
    )
    const issue = issues.find((candidate) => candidate.code === 'link-stiffness-nonfinite')
    assert.equal(issue?.severity, 'error', `刚度=${String(bad)} 必须报 error`)
    assert.equal(issue?.subject, 3)
    assert.match(issue?.message ?? '', /第 2 个刚度/)
  }
})

test('Link：刚度不是 6 个数 → error（link-stiffness-invalid），不猜缺的分量', () => {
  for (const stiffness of [
    [1e7, 0, 0, 0, 0],
    [1e7, 0, 0, 0, 0, 0, 0],
    'hard',
    null,
  ]) {
    const issues = issuesOf(
      docWithLinks([
        {
          id: 3,
          positions: [
            [0, 0, 0],
            [1, 0, 0],
          ],
          stiffness,
        },
      ]),
    )
    const issue = issues.find((candidate) => candidate.code === 'link-stiffness-invalid')
    assert.equal(issue?.severity, 'error', `stiffness=${JSON.stringify(stiffness)} 必须报 error`)
    assert.match(issue?.message ?? '', /必须恰好是 6 个数/)
  }
})

/* ───────────────────────── 塑性铰（plasticHinge） ───────────────────────── */

/** 一份两端都有铰的合法容量；只在一端设铰的用例另外构造。 */
const VALID_PLASTIC_HINGE = {
  i: { my: 1e5, mz: 1.2e5 },
  j: { my: 1e5, mz: 1.2e5 },
  alpha: 0.02,
} as const

/** 在梁（id=1）上挂一个 plasticHinge，并指定分析类型；其余字段取最小自洽文档。 */
function docWithPlasticHinge(
  plasticHinge: unknown,
  analysisType: 'linear' | 'nonlinear-static' | 'arc-length' = 'nonlinear-static',
  memberOverrides: Record<string, unknown> = {},
): ProjectDocument {
  const base = baseDocument()
  const doc = imported({
    members: [
      { ...first(base.members), plasticHinge, ...memberOverrides },
      ...base.members.slice(1),
    ],
  })
  if (analysisType === 'linear') return doc
  return withNonlinear(doc, analysisType === 'arc-length' ? 'arc-length' : 'standard')
}

test('塑性铰：容量为 0 / 负数 / 非有限数 → error（member-plastic-hinge-capacity-invalid）', () => {
  for (const capacity of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    // my 与 mz 各错一次，两根轴都必须被检查（只查一个会让"另一根轴没写"漏过去）。
    for (const [end, axis] of [
      ['i', 'my'],
      ['j', 'mz'],
    ] as const) {
      const hinge = {
        [end]: { my: 1e5, mz: 1.2e5, [axis]: capacity },
      }
      const issues = issuesOf(docWithPlasticHinge(hinge))
      const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-capacity-invalid')
      assert.equal(
        issue?.severity,
        'error',
        `${end}.${axis}=${String(capacity)} 必须报 error`,
      )
      assert.equal(issue?.subject, 1)
      assert.match(issue?.message ?? '', /正的有限数/)
      assert.match(issue?.message ?? '', new RegExp(`plasticHinge\\.${end}\\.${axis}`))
    }
  }
})

test('塑性铰：端点缺 my / mz 分量 → error（不当作 0，也不猜）', () => {
  for (const hinge of [{ i: { my: 1e5 } }, { j: {} }, { i: { mz: 2e5 } }]) {
    const issues = issuesOf(docWithPlasticHinge(hinge))
    const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-capacity-invalid')
    assert.equal(issue?.severity, 'error', `${JSON.stringify(hinge)} 缺分量必须报 error`)
    assert.match(issue?.message ?? '', /undefined/)
  }
})

test('塑性铰：alpha 不在 [0, 0.5) → error（member-plastic-hinge-alpha-invalid）', () => {
  for (const alpha of [-0.01, 0.5, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const issues = issuesOf(docWithPlasticHinge({ ...VALID_PLASTIC_HINGE, alpha }))
    const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-alpha-invalid')
    assert.equal(issue?.severity, 'error', `alpha=${String(alpha)} 必须报 error`)
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /\[0, 0\.5\)/)
  }
})

test('塑性铰：alpha 取 0（理想弹塑）或工程常用值合法，不报 alpha 问题', () => {
  for (const alpha of [undefined, 0, 0.02, 0.05, 0.499]) {
    const hinge =
      alpha === undefined ? VALID_PLASTIC_HINGE : { ...VALID_PLASTIC_HINGE, alpha }
    const issues = issuesOf(docWithPlasticHinge(hinge))
    assert.equal(
      issues.filter((candidate) => candidate.code.startsWith('member-plastic-hinge-alpha')).length,
      0,
      `alpha=${String(alpha)} 应是合法值`,
    )
  }
})

test('塑性铰：用在面 / 体块上 → error（member-plastic-hinge-not-applicable）', () => {
  for (const patch of [{ kind: 'surface' as const }, { kind: 'solid' as const }]) {
    const doc = docWithPlasticHinge(
      VALID_PLASTIC_HINGE,
      'nonlinear-static',
      patch,
    )
    const issues = issuesOf(doc)
    const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-not-applicable')
    assert.equal(issue?.severity, 'error', `${patch.kind} 上给塑性铰必须报 error`)
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /只对框架/)
  }
})

test('塑性铰：合法的 nonlinear-static 文档完全不报问题（一端设铰也合法）', () => {
  for (const hinge of [
    VALID_PLASTIC_HINGE,
    // 柱底铰 / 梁端铰常见做法：另一端省略 = 容量无穷大、永不屈服。
    { i: { my: 1e5, mz: 1.2e5 } },
    { j: { my: 1e5, mz: 1.2e5 } },
    { ...VALID_PLASTIC_HINGE, alpha: 0 },
  ]) {
    const report = validateProjectDocument(docWithPlasticHinge(hinge), baseRegistries())
    assert.deepEqual(report.issues, [], `${JSON.stringify(hinge)} 不应产生任何问题`)
    assert.equal(report.ok, true)
  }
})

test('塑性铰：两端都不给容量 → warning（等价于纯弹性，提示漏填）', () => {
  const issues = issuesOf(docWithPlasticHinge({}, 'nonlinear-static'))
  const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-empty')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /永不屈服/)
  // 空对象不是"非法形状"，不应同时报 error。
  assert.equal(
    issues.filter((candidate) => candidate.code === 'member-plastic-hinge-invalid').length,
    0,
  )
})

test('塑性铰：非零 beta → error（member-plastic-hinge-beta），不给"共旋单元"的错位文案', () => {
  const issues = issuesOf(
    docWithPlasticHinge(VALID_PLASTIC_HINGE, 'nonlinear-static', { beta: 0.2 }),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-beta')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /Iyz/)
  assert.match(issue?.message ?? '', /frame3d_plastic/)
  assert.equal(
    issues.filter((candidate) => candidate.code === 'member-beta-nonlinear').length,
    0,
    '塑性铰生效时派生的是 frame3d-plastic 而不是共旋单元，不能复用共旋文案',
  )
})

test('塑性铰：非零 offsets → error（member-plastic-hinge-offsets）；零 offsets 不报', () => {
  const withOffset = issuesOf(
    docWithPlasticHinge(VALID_PLASTIC_HINGE, 'nonlinear-static', {
      offsets: { i: [0.1, 0, 0] },
    }),
  )
  const issue = withOffset.find((candidate) => candidate.code === 'member-plastic-hinge-offsets')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /偏移点建节点/)
  assert.equal(
    withOffset.filter((candidate) => candidate.code === 'member-offsets-nonlinear').length,
    0,
    '同理不能复用共旋单元的文案',
  )

  // 零偏移不会进 IR（派生删掉零分量），与"没给偏移"等价，不应报错。
  const zero = issuesOf(
    docWithPlasticHinge(VALID_PLASTIC_HINGE, 'nonlinear-static', {
      offsets: { i: [0, 0, 0] },
    }),
  )
  assert.equal(
    zero.filter((candidate) => candidate.code === 'member-plastic-hinge-offsets').length,
    0,
  )
})

test('塑性铰：与变截面（taper）同时给 → error（member-plastic-hinge-taper）', () => {
  const issues = issuesOf(
    docWithPlasticHinge(VALID_PLASTIC_HINGE, 'nonlinear-static', {
      taper: {
        kind: 'linear',
        stations: [
          { at: 0, sectionId: 1 },
          { at: 1, sectionId: 1 },
        ],
      },
    }),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-taper')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /常截面/)
})

test('塑性铰：畸形输入（非对象 / 坏端点）→ 报问题而不是抛 TypeError', () => {
  for (const malformed of [5, 'hinge', true, null, [], { i: 5 }, { j: { my: {} } }]) {
    const doc = docWithPlasticHinge(malformed)
    let issues: readonly DocumentIssue[] = []
    assert.doesNotThrow(() => {
      issues = validateProjectIssues(doc, baseRegistries())
    }, `plasticHinge=${JSON.stringify(malformed)} 不能让校验器崩溃`)
    assert.ok(
      issues.some(
        (issue) =>
          issue.code === 'member-plastic-hinge-invalid' ||
          issue.code === 'member-plastic-hinge-capacity-invalid',
      ),
      `${JSON.stringify(malformed)} 必须报一条可操作的形状问题，实际：${codes(issues).join(', ')}`,
    )
  }
})

/* ────────────────────────── 温度荷载（文档层） ────────────────────────── */

/**
 * 把恒载样式（id 1，被工况 1 引用）的荷载替换成给定数组。
 *
 * 种类暂时仍用 `dead`：本段只验"字段本身是否可解释"，与 kind 是否已接通无关；
 * 这样即使样式种类以后从 dead 改成 temperature，这些用例也不用改。
 */
function docWithLoads(loads: readonly unknown[]): ProjectDocument {
  const base = baseDocument()
  return imported({
    patterns: [{ ...first(base.patterns), loads }, ...base.patterns.slice(1)],
  })
}

function withMaterialAlphaT(doc: ProjectDocument, alphaT: number | undefined): ProjectDocument {
  return {
    ...doc,
    materials: doc.materials.map((material, index) =>
      index === 0 ? { ...material, ...(alphaT === undefined ? {} : { alphaT }) } : material,
    ),
  }
}

/**
 * 在恒载样式上放一条荷载，并给文档补一块 6×4 m 的四角面（id 3）。
 *
 * 用于锁"面构件能不能作为温度 / 应变目标"——文档层只判字段可解释性，目标
 * 种类的能力边界（壳温度支持、壳初应变不支持）分别由派生 / IR 校验兜底，
 * 但文档层**也不能**把面构件的温度荷载误报成非法。
 */
function docWithSurfaceLoads(
  loads: readonly unknown[],
  behavior?: 'shell' | 'plate' | 'membrane' | 'none',
): ProjectDocument {
  const base = baseDocument()
  return imported({
    // 新加的面 / 面截面占 id 3，水位线必须抬到 4（否则会多报 next-id 问题）。
    nextId: 4,
    members: [
      ...base.members,
      {
        id: 3,
        kind: 'surface',
        sectionId: 3,
        materialId: 1,
        points: [
          [0, 0, 0],
          [6, 0, 4],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
        ...(behavior === undefined ? {} : { surface: { behavior } }),
      },
    ],
    surfaceSections: [{ id: 3, name: '板 t=150', params: { thickness: 0.15 } }],
    patterns: [{ ...first(base.patterns), loads }, ...base.patterns.slice(1)],
  })
}

test('温度荷载：字段合法且显式给 alpha → 无温度相关 error', () => {
  const issues = validateProjectIssues(
    docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 20, dtGradient: 10, alpha: 1.2e-5 }]),
    baseRegistries(),
  )
  assert.equal(
    issues.filter((issue) => issue.code.startsWith('temperature-')).length,
    0,
    `不应有温度字段问题，实际：${codes(issues).join(', ')}`,
  )
})

test('温度荷载：dtUniform / dtGradient 非有限 → error（NaN 会流进求解）', () => {
  const issues = validateProjectIssues(
    docWithLoads([
      { kind: 'temperature', member: 1, dtUniform: Number.NaN, alpha: 1.2e-5 },
      { kind: 'temperature', member: 1, dtUniform: 0, dtGradient: Number.POSITIVE_INFINITY, alpha: 1.2e-5 },
    ]),
    baseRegistries(),
  )
  const invalid = issues.filter((issue) => issue.code === 'temperature-dt-invalid')
  assert.equal(invalid.length, 2)
  for (const issue of invalid) assert.equal(issue.severity, 'error')
})

test('温度荷载：dtUniform 与 dtGradient 同时为 0 → error（这条荷载不产生作用）', () => {
  const issue = validateProjectIssues(
    docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 0, dtGradient: 0, alpha: 1.2e-5 }]),
    baseRegistries(),
  ).find((candidate) => candidate.code === 'temperature-empty')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /非零/)
})

test('温度荷载：alpha ≤ 0 / NaN → error（α 必须为正的有限数）', () => {
  for (const alpha of [0, -1.2e-5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const issue = validateProjectIssues(
      docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 20, alpha }]),
      baseRegistries(),
    ).find((candidate) => candidate.code === 'temperature-alpha-invalid')
    assert.equal(issue?.severity, 'error', `alpha=${String(alpha)}`)
  }
})

test('温度荷载：荷载与材料都没有 alpha → error，文案点名两条出路（不猜）', () => {
  const issue = validateProjectIssues(
    docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 20 }]),
    baseRegistries(),
  ).find((candidate) => candidate.code === 'temperature-alpha-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /alphaT/)
  assert.match(issue?.message ?? '', /不猜/)
})

test('温度荷载：缺省取材料 alphaT（材料有 α 时不要求荷载显式给）', () => {
  const issues = validateProjectIssues(
    withMaterialAlphaT(
      docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 20 }]),
      1.0e-5,
    ),
    baseRegistries(),
  )
  assert.equal(
    issues.some((issue) => issue.code === 'temperature-alpha-missing'),
    false,
  )
})

test('温度荷载：荷载 alpha 与材料 alphaT 不同 → warning（派生以荷载值为准）', () => {
  const issue = validateProjectIssues(
    withMaterialAlphaT(
      docWithLoads([{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 }]),
      1.0e-5,
    ),
    baseRegistries(),
  ).find((candidate) => candidate.code === 'temperature-alpha-overridden')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /以荷载值为准/)
})

test('温度荷载：面构件（壳 / 板）字段合法 → 不再要求目标必须是框架', () => {
  const issues = validateProjectIssues(
    docWithSurfaceLoads([
      { kind: 'temperature', member: 3, dtUniform: 20, dtGradient: 10, alpha: 1.2e-5 },
    ]),
    baseRegistries(),
  )
  assert.equal(
    issues.filter((issue) => issue.code.startsWith('temperature-')).length,
    0,
    `面构件的温度荷载不应有温度字段问题，实际：${codes(issues).join(', ')}`,
  )
})

test('温度 / 应变 ignored：文档校验给 warning；纯板应变不再报目标能力 error', () => {
  const temperatureIssues = validateProjectIssues(
    docWithSurfaceLoads(
      [
        {
          kind: 'temperature',
          member: 3,
          dtUniform: 20,
          dtGradient: 0,
          alpha: 1.2e-5,
          ignored: true,
        },
      ],
      'plate',
    ),
    baseRegistries(),
  )
  const temperatureWarning = temperatureIssues.find(
    (issue) => issue.code === 'temperature-load-ignored',
  )
  assert.equal(temperatureWarning?.severity, 'warning')
  assert.match(temperatureWarning?.message ?? '', /不参与任何工况/)
  assert.equal(
    temperatureIssues.some((issue) => issue.code === 'load-ignored-invalid'),
    false,
  )

  const strainBefore = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3, eps: [1e-4, 0, 0] }], 'plate'),
    baseRegistries(),
  )
  assert.ok(
    strainBefore.some((issue) => issue.code === 'strain-surface-plate-unsupported'),
    '未忽略时纯板表面应变仍应显式拒绝',
  )
  const strainAfter = validateProjectIssues(
    docWithSurfaceLoads(
      [{ kind: 'strain', member: 3, eps: [1e-4, 0, 0], ignored: true }],
      'plate',
    ),
    baseRegistries(),
  )
  assert.equal(
    strainAfter.some((issue) => issue.code === 'strain-surface-plate-unsupported'),
    false,
  )
  assert.equal(
    strainAfter.find((issue) => issue.code === 'strain-load-ignored')?.severity,
    'warning',
  )
})

test('ignored 字段只允许温度 / 应变荷载，且必须是布尔值', () => {
  const onLine = validateProjectIssues(
    docWithLoads([
      { kind: 'line', member: 1, direction: 'local-v', q: -1000, ignored: true },
    ]),
    baseRegistries(),
  )
  assert.ok(
    onLine.some(
      (issue) => issue.code === 'load-ignored-unsupported' && issue.severity === 'error',
    ),
  )
  const badType = validateProjectIssues(
    docWithLoads([
      { kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5, ignored: 'yes' },
    ]),
    baseRegistries(),
  )
  assert.ok(
    badType.some((issue) => issue.code === 'load-ignored-invalid' && issue.severity === 'error'),
    'ignored 非布尔值必须报 error',
  )
})

test('面荷载 transfer：到框架（含单向 / 双向）与到角点的合法设置不报 transfer error', () => {
  const issues = validateProjectIssues(
    docWithSurfaceLoads(
      [
        {
          kind: 'surface',
          member: 3,
          direction: 'gravity',
          q: 1,
          transfer: { target: 'frames', distribution: 'one-way' },
        },
        {
          kind: 'surface',
          member: 3,
          direction: 'gravity',
          q: 1,
          transfer: { target: 'joints' },
        },
      ],
      'none',
    ),
    baseRegistries(),
  )
  assert.equal(
    issues.filter((issue) => issue.code === 'surface-load-transfer-invalid').length,
    0,
    `合法的 transfer 不应报错，实际：${codes(issues).join(', ')}`,
  )
})

test('面荷载 transfer：只导荷虚面不能 target=shell，distribution 不能挂在 joints 上', () => {
  const shell = validateProjectIssues(
    docWithSurfaceLoads(
      [
        {
          kind: 'surface',
          member: 3,
          direction: 'global-Z',
          q: 1,
          transfer: { target: 'shell' },
        },
      ],
      'none',
    ),
    baseRegistries(),
  )
  assert.ok(shell.some((issue) => issue.code === 'surface-load-transfer-invalid'))

  const joints = validateProjectIssues(
    docWithSurfaceLoads([
      {
        kind: 'surface',
        member: 3,
        direction: 'global-Z',
        q: 1,
        transfer: { target: 'joints', distribution: 'two-way' },
      },
    ]),
    baseRegistries(),
  )
  assert.ok(joints.some((issue) => issue.code === 'surface-load-transfer-invalid'))
})

test('面荷载 transfer：非对象 / 未知 target / 未知 distribution 都报问题并继续，不抛异常', () => {
  const cases = [
    { transfer: 'frames' },
    { transfer: { target: 'roof' } },
    { transfer: { target: 'frames', distribution: 'diagonal' } },
  ]
  for (const transfer of cases) {
    const issues = validateProjectIssues(
      docWithSurfaceLoads([
        {
          kind: 'surface',
          member: 3,
          direction: 'gravity',
          q: 1,
          ...transfer,
        },
      ]),
      baseRegistries(),
    )
    const issue = issues.find((candidate) => candidate.code === 'surface-load-transfer-invalid')
    assert.ok(issue !== undefined, `transfer=${JSON.stringify(transfer)} 应报问题`)
    assert.match(issue?.message ?? '', /transfer/)
    assert.equal(issue?.severity, 'error')
  }
})

test('温度与外力在同一样式里混用 → warning（允许，但明说结果会叠加）', () => {
  const issue = validateProjectIssues(
    docWithLoads([
      { kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 },
      { kind: 'line', member: 1, direction: 'global-Z', q: -10000 },
    ]),
    baseRegistries(),
  ).find((candidate) => candidate.code === 'pattern-temperature-mixed-with-forces')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /线性叠加/)
})

test('温度与外力跨样式混在同一工况 → warning（结果会叠加，但明说）', () => {
  const base = baseDocument()
  const doc = imported({
    nextId: 4,
    patterns: [
      ...base.patterns,
      {
        id: 3,
        name: '温度样式',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1e-5 }],
      },
    ],
    loadCases: [
      ...base.loadCases,
      {
        name: '温度组合工况',
        type: 'linear-static',
        loads: [
          { pattern: '恒载样式', factor: 1 },
          { pattern: '温度样式', factor: 1 },
        ],
        spec: { type: 'linear-static' },
      },
    ],
  })

  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'case-temperature-mixed-with-forces',
  )
  assert.equal(issue?.severity, 'warning')
  // v4 的 subject 是工况名（���字就是身份键），不再是数字 id。
  assert.equal(issue?.subject, '温度组合工况')
  assert.match(issue?.message ?? '', /恒载样式/)
  assert.match(issue?.message ?? '', /温度样式/)
  assert.match(issue?.message ?? '', /线性叠加/)
  assert.equal(
    validateProjectIssues(doc, baseRegistries()).some(
      (candidate) => candidate.code === 'pattern-temperature-mixed-with-forces',
    ),
    false,
    '不是同一样式内的混用，不应重复报 pattern 级警告',
  )
})

test('温度荷载：畸形条目（null / 标量）不抛 TypeError，报 document-malformed 后继续', () => {
  let issues: readonly DocumentIssue[] = []
  assert.doesNotThrow(() => {
    issues = validateProjectIssues(docWithLoads([null, 5, 'x']), baseRegistries())
  }, '校验器承诺对畸形输入不抛异常')
  assert.equal(
    issues.filter((issue) => issue.code === 'document-malformed').length,
    3,
    `三条坏荷载应各报一条，实际：${codes(issues).join(', ')}`,
  )
})

test('properties.h：非正 / 非有限 → error（温度梯度用的高度必须有效）', () => {
  const base = baseDocument()
  for (const h of [0, -0.3, Number.NaN]) {
    const doc: ProjectDocument = {
      ...base,
      frameSections: base.frameSections.map((section, index) =>
        index === 0
          ? {
              ...section,
              properties: { A: 0.18, Iv: 0.00135, Iw: 0.0054, J: 1e-4, h },
            }
          : section,
      ),
    }
    const issue = validateProjectIssues(doc, baseRegistries()).find(
      (candidate) => candidate.code === 'section-properties-h-invalid',
    )
    assert.equal(issue?.severity, 'error', `h=${String(h)}`)
  }
})

/* ────────────────────────── 应变荷载（文档层） ────────────────────────── */

test('应变荷载：字段合法（负值 = 预张）→ 无 strain 相关 error', () => {
  const issues = validateProjectIssues(
    docWithLoads([{ kind: 'strain', member: 1, eps0: -5e-4 }]),
    baseRegistries(),
  )
  assert.equal(
    issues.filter((issue) => issue.code.startsWith('strain-')).length,
    0,
    `合法应变荷载不应报 strain 问题，实际：${codes(issues).join(', ')}`,
  )
})

test('应变荷载：非 frame → warning（派生自动忽略）；非有限 / 0 → error', () => {
  const base = baseDocument()
  const surfaceDoc: ProjectDocument = imported({
    ...base,
    members: base.members.map((member, index) =>
      index === 0
        ? {
            ...member,
            kind: 'surface',
            points: [
              [0, 0, 0],
              [6, 0, 0],
              [6, 0, 1],
              [0, 0, 1],
            ],
          }
        : member,
    ),
    patterns: [{ ...first(base.patterns), loads: [{ kind: 'strain', member: 1, eps0: -1e-4 }] }, ...base.patterns.slice(1)],
  })
  const notFrame = validateProjectIssues(surfaceDoc, baseRegistries()).find(
    (issue) => issue.code === 'strain-member-not-frame',
  )
  assert.equal(notFrame?.severity, 'warning')
  assert.match(notFrame?.message ?? '', /frame/)
  assert.match(notFrame?.message ?? '', /自动忽略/)
  // 面构件上不给应变入口的原因必须落到内核能力边界（不是"暂未实现 UI"）：
  // setElementInitialStrain 只实现到 Frame2D / Frame3D / Truss / Cable。
  assert.match(notFrame?.message ?? '', /setElementInitialStrain/)
  assert.match(notFrame?.message ?? '', /setElementInitialStrain2D/)

  const issues = validateProjectIssues(
    docWithLoads([
      { kind: 'strain', member: 1, eps0: Number.NaN },
      { kind: 'strain', member: 1, eps0: 0 },
    ]),
    baseRegistries(),
  )
  assert.ok(issues.some((issue) => issue.code === 'strain-eps0-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'strain-empty'))
})

test('面应变荷载：壳 / 膜上的 eps 三分量合法（无量纲，壳单元局部轴）', () => {
  for (const behavior of ['shell', 'membrane'] as const) {
    const issues = validateProjectIssues(
      docWithSurfaceLoads([{ kind: 'strain', member: 3, eps: [1e-3, -2e-4, 0] }], behavior),
      baseRegistries(),
    )
    assert.equal(
      issues.filter((issue) => issue.code.startsWith('strain-')).length,
      0,
      `${behavior} 面应接受面应变，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('面应变荷载：纯弯板 / 只导荷面 / 框架目标 → warning（自动忽略）；形态混用仍 error', () => {
  const plate = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3, eps: [1e-3, 0, 0] }], 'plate'),
    baseRegistries(),
  ).find((issue) => issue.code === 'strain-surface-plate-unsupported')
  assert.equal(plate?.severity, 'warning')
  assert.match(plate?.message ?? '', /膜自由度|纯弯板/)
  assert.match(plate?.message ?? '', /自动忽略/)

  const none = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3, eps: [1e-3, 0, 0] }], 'none'),
    baseRegistries(),
  ).find((issue) => issue.code === 'strain-surface-none-unsupported')
  assert.equal(none?.severity, 'warning')
  assert.match(none?.message ?? '', /只导荷/)

  // eps 给在框架构件上 → 只接受 surface。
  const frameTarget = validateProjectIssues(
    docWithLoads([{ kind: 'strain', member: 1, eps: [1e-3, 0, 0] }]),
    baseRegistries(),
  ).find((issue) => issue.code === 'strain-surface-kind-invalid')
  assert.equal(frameTarget?.severity, 'warning')
  assert.match(frameTarget?.message ?? '', /surface/)

  // eps0 给在面上 → 只接受 frame（仍走 setElementInitialStrain 能力边界）。
  const surfaceTarget = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3, eps0: -1e-4 }], 'shell'),
    baseRegistries(),
  ).find((issue) => issue.code === 'strain-member-not-frame')
  assert.equal(surfaceTarget?.severity, 'warning')
  assert.match(surfaceTarget?.message ?? '', /setElementInitialStrain2D/)

  // 两种形态同时给出 / 都没给 → 判别式缺失。
  const conflict = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3, eps0: -1e-4, eps: [1e-3, 0, 0] }]),
    baseRegistries(),
  )
  assert.ok(conflict.some((issue) => issue.code === 'strain-form-conflict'))
  const missing = validateProjectIssues(
    docWithSurfaceLoads([{ kind: 'strain', member: 3 }]),
    baseRegistries(),
  )
  assert.ok(missing.some((issue) => issue.code === 'strain-form-missing'))
})

test('面应变荷载：分量非有限 / 个数不对 / 全零 → error；畸形输入不抛 TypeError', () => {
  const invalid = validateProjectIssues(
    docWithSurfaceLoads([
      { kind: 'strain', member: 3, eps: [Number.NaN, 0, 0] },
      { kind: 'strain', member: 3, eps: [1e-3, 0] },
      { kind: 'strain', member: 3, eps: [0, 0, 0] },
    ]),
    baseRegistries(),
  )
  assert.ok(invalid.some((issue) => issue.code === 'strain-eps-invalid'))
  assert.ok(invalid.some((issue) => issue.code === 'strain-eps-empty'))

  for (const eps of [null, 'x', 5, { a: 1 }] as const) {
    const doc = docWithSurfaceLoads([{ kind: 'strain', member: 3, eps }])
    assert.doesNotThrow(() => validateProjectIssues(doc, baseRegistries()))
    assert.ok(
      validateProjectIssues(doc, baseRegistries()).some(
        (issue) => issue.code === 'strain-eps-invalid',
      ),
      `eps=${JSON.stringify(eps)} 必须报问题`,
    )
  }
})

test('应变与外力混用 → warning（pattern 级与跨样式 case 级各一条）', () => {
  const patternIssue = validateProjectIssues(
    docWithLoads([
      { kind: 'strain', member: 1, eps0: -1e-4 },
      { kind: 'line', member: 1, direction: 'global-Z', q: -10000 },
    ]),
    baseRegistries(),
  ).find((candidate) => candidate.code === 'pattern-strain-mixed-with-forces')
  assert.equal(patternIssue?.severity, 'warning')
  assert.match(patternIssue?.message ?? '', /线性叠加/)

  const base = baseDocument()
  const doc = imported({
    nextId: 4,
    patterns: [
      ...base.patterns,
      {
        id: 3,
        name: '应变样式',
        kind: 'dead',
        loads: [{ kind: 'strain', member: 1, eps0: -1e-4 }],
      },
    ],
    loadCases: [
      ...base.loadCases,
      {
        name: '应变组合工况',
        type: 'linear-static',
        loads: [
          { pattern: '恒载样式', factor: 1 },
          { pattern: '应变样式', factor: 1 },
        ],
        spec: { type: 'linear-static' },
      },
    ],
  })
  const caseIssue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'case-strain-mixed-with-forces',
  )
  assert.equal(caseIssue?.severity, 'warning')
  assert.match(caseIssue?.message ?? '', /应变/)
})

test('应变荷载：畸形条目（null / 标量）不抛 TypeError，报 document-malformed 后继续', () => {
  let issues: readonly DocumentIssue[] = []
  assert.doesNotThrow(() => {
    issues = validateProjectIssues(docWithLoads([null, 5, 'x']), baseRegistries())
  }, '校验器承诺对畸形输入不抛异常')
  assert.equal(
    issues.filter((issue) => issue.code === 'document-malformed').length,
    3,
    `三条坏荷载应各报一条，实际：${codes(issues).join(', ')}`,
  )
})

/* ──────────────────────── 强制节点位移（文档层） ──────────────────────── */

test('强制节点位移：合法（六分量 / 只给一个）→ 无 displacement-load-* error', () => {
  for (const components of [
    { ux: 0.01 },
    { uy: -0.005, rz: 0.002 },
    { ux: 0.01, uy: 0.02, uz: 0.03, rx: 0.001, ry: 0.002, rz: 0.003 },
  ]) {
    const issues = validateProjectIssues(
      docWithLoads([{ kind: 'displacement', member: 1, end: 'i', components }]),
      baseRegistries(),
    )
    assert.equal(
      issues.filter((issue) => issue.code.startsWith('displacement-load-')).length,
      0,
      `合法强制位移不应报 displacement-load 问题，实际：${codes(issues).join(', ')}`,
    )
  }
})

test('强制节点位移：非 frame / 缺构件 / 非法端 / 非有限 / 全零 → 可操作 error', () => {
  const base = baseDocument()
  const surfaceDoc: ProjectDocument = imported({
    ...base,
    members: base.members.map((member, index) =>
      index === 0
        ? {
            ...member,
            kind: 'surface',
            points: [
              [0, 0, 0],
              [6, 0, 0],
              [6, 0, 1],
              [0, 0, 1],
            ],
          }
        : member,
    ),
    patterns: [
      {
        ...first(base.patterns),
        loads: [{ kind: 'displacement', member: 1, end: 'i', components: { ux: 0.01 } }],
      },
      ...base.patterns.slice(1),
    ],
  })
  const notFrame = validateProjectIssues(surfaceDoc, baseRegistries()).find(
    (issue) => issue.code === 'displacement-load-not-frame',
  )
  assert.equal(notFrame?.severity, 'error')
  assert.match(notFrame?.message ?? '', /frame/)

  const issues = validateProjectIssues(
    docWithLoads([
      { kind: 'displacement', member: 999, end: 'i', components: { ux: 0.01 } },
      { kind: 'displacement', member: 1, end: 'x', components: { ux: 0.01 } },
      { kind: 'displacement', member: 1, end: 'i', components: { ux: Number.NaN } },
      { kind: 'displacement', member: 1, end: 'i', components: { ux: 0, uy: 0 } },
      { kind: 'displacement', member: 1, end: 'i', components: {} },
    ]),
    baseRegistries(),
  )
  assert.ok(issues.some((issue) => issue.code === 'load-member-missing'))
  assert.ok(issues.some((issue) => issue.code === 'load-end-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'displacement-load-component-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'displacement-load-empty'))
})

test('强制节点位移：同一样式内重复不报冲突（按结点/自由度线性累加）', () => {
  const issues = validateProjectIssues(
    docWithLoads([
      { kind: 'displacement', member: 1, end: 'i', components: { ux: 0.01 } },
      { kind: 'displacement', member: 1, end: 'i', components: { ux: 0.005 } },
    ]),
    baseRegistries(),
  )
  assert.equal(
    issues.filter((issue) => issue.code === 'nodal-load-conflict').length,
    0,
    '强制位移是线性边条件，同结点多来源应累加而不是报冲突',
  )
})

test('强制节点位移：畸形条目（null / 缺 components）不抛 TypeError，报错后继续', () => {
  let issues: readonly DocumentIssue[] = []
  assert.doesNotThrow(() => {
    issues = validateProjectIssues(
      docWithLoads([
        null,
        { kind: 'displacement', member: 1, end: 'i' },
        { kind: 'displacement', member: 1, end: 'i', components: [] },
      ]),
      baseRegistries(),
    )
  }, '校验器承诺对畸形输入不抛异常')
  assert.ok(issues.some((issue) => issue.code === 'document-malformed'))
  assert.ok(issues.some((issue) => issue.code === 'displacement-load-components-invalid'))
})

/* ─────────────── 分析设置：质量源 / 模态阶数 / 屈曲参考工况 ─────────────── */


test('组合的规范类别：未知值在**文档层**就被拒绝（编辑入口之外也拦得住）', () => {
  // 之前只在编辑入口（store / HTTP 端点）拒绝，手改一份带非法 category 的坏文档
  // 仍能打开——文档层必须自己兜住。
  const document = {
    ...baseDocument(),
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', category: 'fundamental', factors: { 恒载: 1.2 } },
      { name: '可疑组合', kind: 'linear-add', category: '极限组合', factors: { 恒载: 1.2 } },
    ],
  } as unknown as ProjectDocument
  const report = validateProjectDocument(document, baseRegistries())
  assert.ok(
    report.issues.some(
      (issue) => issue.code === 'combination-category-unknown' && issue.subject === '可疑组合',
    ),
    '未知规范类别必须报 combination-category-unknown',
  )
  assert.ok(
    !report.issues.some((issue) => issue.code === 'combination-category-unknown' && issue.subject === '基本组合'),
    '合法规范类别不能误报',
  )
})

test('组合缺少规范类别：不报问题（未分类是合法状态）', () => {
  const document = {
    ...baseDocument(),
    loadCombinations: [{ name: '自定组合', kind: 'linear-add', factors: { 恒载: 1 } }],
  } as unknown as ProjectDocument
  const report = validateProjectDocument(document, baseRegistries())
  assert.equal(
    report.issues.filter((issue) => issue.code.startsWith('combination-category')).length,
    0,
    '缺省 category 不应产生任何问题',
  )
})

/* ─────────────── B-09：组合级 RSA 合成规则与频遇类别 ─────────────── */

function rsaCombinationDocument(combinations: readonly unknown[]): ProjectDocument {
  const directionSpec = (directions: readonly number[]) => ({
    type: 'response-spectrum',
    modalCase: '模态',
    spectrumId: 5,
    combination: 'srss',
    damping: 0.05,
    directions: directions.map((dir) => ({ dir })),
  })
  return {
    ...baseDocument(),
    nextId: 6,
    responseSpectra: [
      {
        id: 5,
        name: '测试谱',
        points: [
          { period: 0.1, value: 1 },
          { period: 2, value: 0.5 },
        ],
        damping: 0.05,
        unit: 'm/s²',
      },
    ],
    loadCases: [
      ...baseDocument().loadCases,
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
      { name: '谱X', type: 'response-spectrum', spec: directionSpec([0]) },
      { name: '谱XX', type: 'response-spectrum', spec: directionSpec([0]) },
      { name: '谱Y', type: 'response-spectrum', spec: directionSpec([1]) },
      { name: '谱Z', type: 'response-spectrum', spec: directionSpec([2]) },
      { name: '谱XY', type: 'response-spectrum', spec: directionSpec([0, 1]) },
      { name: '谱YY', type: 'response-spectrum', spec: directionSpec([1]) },
    ],
    loadCombinations: combinations,
  } as unknown as ProjectDocument
}

function ruleCodes(document: ProjectDocument): readonly string[] {
  return validateProjectDocument(document, baseRegistries())
    .issues.filter((issue) => issue.code.startsWith('combination-response-spectrum-rule'))
    .map((issue) => issue.code)
}

test('B-09 文档校验：合法的 srss / srss-0.85 / 频遇类别不误报', () => {
  const document = rsaCombinationDocument([
    { name: '正交', kind: 'linear-add', category: 'frequent', factors: { 谱X: 1, 谱Y: 1, 谱Z: 1 }, responseSpectrumRule: 'srss' },
    { name: '双向', kind: 'linear-add', category: 'frequent', factors: { 谱X: 1.4, 谱Y: 1.4 }, responseSpectrumRule: 'srss-0.85' },
  ])
  const report = validateProjectDocument(document, baseRegistries())
  assert.deepEqual(
    report.issues.filter((issue) => issue.code.startsWith('combination-response-spectrum-rule')).map((issue) => issue.code),
    [],
  )
  assert.equal(report.issues.some((issue) => issue.code === 'combination-category-unknown'), false)
  assert.equal(
    report.issues.some((issue) => issue.subject === '正交' && issue.code === 'combination-response-spectrum-rule-not-linear-add'),
    false,
  )
})

test('B-09 文档校验：非法规则 / 非 linear-add / 无 RSA 显式报错', () => {
  const unknown = rsaCombinationDocument([
    { name: '未知规则', kind: 'linear-add', factors: { 谱X: 1 }, responseSpectrumRule: 'magic' },
  ])
  assert.ok(ruleCodes(unknown).includes('combination-response-spectrum-rule-unknown'))

  const notLinear = rsaCombinationDocument([
    { name: '非线性', kind: 'envelope', factors: { 谱X: 1 }, responseSpectrumRule: 'srss' },
  ])
  assert.ok(ruleCodes(notLinear).includes('combination-response-spectrum-rule-not-linear-add'))
  assert.ok(ruleCodes(notLinear).includes('combination-response-spectrum-rule-source-count') === false)

  const noRsa = rsaCombinationDocument([
    { name: '纯静力', kind: 'linear-add', factors: { 恒载: 1 }, responseSpectrumRule: 'srss' },
  ])
  assert.ok(ruleCodes(noRsa).includes('combination-response-spectrum-rule-without-response-spectrum'))
})

test('B-09 文档校验：srss-0.85 的来源数 / 方向 / 多方向 L1 冒充都给出可操作错误', () => {
  const three = rsaCombinationDocument([
    { name: '三个方向', kind: 'linear-add', factors: { 谱X: 1, 谱Y: 1, 谱Z: 1 }, responseSpectrumRule: 'srss-0.85' },
  ])
  assert.ok(ruleCodes(three).includes('combination-response-spectrum-rule-source-count'))

  const sameDir = rsaCombinationDocument([
    { name: '同向', kind: 'linear-add', factors: { 谱X: 1, 谱XX: 1 }, responseSpectrumRule: 'srss-0.85' },
  ])
  assert.ok(ruleCodes(sameDir).includes('combination-response-spectrum-rule-direction-pair'))

  const vertical = rsaCombinationDocument([
    { name: '含竖向', kind: 'linear-add', factors: { 谱X: 1, 谱Z: 1 }, responseSpectrumRule: 'srss-0.85' },
  ])
  assert.ok(ruleCodes(vertical).includes('combination-response-spectrum-rule-direction-type'))

  const multi = rsaCombinationDocument([
    { name: '多方向冒充', kind: 'linear-add', factors: { 谱XY: 1 }, responseSpectrumRule: 'srss' },
  ])
  assert.ok(ruleCodes(multi).includes('combination-response-spectrum-rule-direction-multi'))

  // factors 是未折减基准系数：1.19 已含 0.85，会被规则再乘一次，必须显式拒绝。
  const preReduced = rsaCombinationDocument([
    { name: '预折减', kind: 'linear-add', factors: { 谱X: 1.4, 谱Y: 1.19 }, responseSpectrumRule: 'srss-0.85' },
  ])
  assert.ok(ruleCodes(preReduced).includes('combination-response-spectrum-rule-factor-pair'))

  const multi85 = rsaCombinationDocument([
    { name: '多方向冒充85', kind: 'linear-add', factors: { 谱XY: 1, 谱Y: 1 }, responseSpectrumRule: 'srss-0.85' },
  ])
  const codes = ruleCodes(multi85)
  assert.ok(codes.includes('combination-response-spectrum-rule-direction-multi'))
})

/* ───────────── 时程荷载的施加点：必须锚在构件端点（target）───────────── */

/**
 * v4 的时程工况：积分参数 + 一条可替换的 `spec.loads`（可另给 `groundMotion`）。
 *
 * `groundMotion` 是测试故意构造的畸形 / 合法运行时值，所以按 unknown 塞进 spec。
 */
function timeHistoryV4(loads: unknown, groundMotion?: unknown): ProjectDocument {
  return imported({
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
          loads,
          ...(groundMotion === undefined ? {} : { groundMotion }),
        },
      },
    ],
    loadCombinations: [],
  })
}

/** 只挑时程荷载相关的问题码（夹具里别的 warning 不干扰判定）。 */
function timeSeriesIssuesOf(doc: ProjectDocument): readonly DocumentIssue[] {
  return issuesOf(doc).filter((issue) => issue.code.startsWith('timeseries-'))
}

/** 只挑地面运动相关的问题码（不混入 timeseries-* 与夹具里的其它 warning）。 */
function groundMotionIssuesOf(doc: ProjectDocument): readonly DocumentIssue[] {
  return issuesOf(doc).filter((issue) => issue.code.startsWith('groundmotion-'))
}

test('时程荷载：target 锚在构件端点上 → 不报 timeseries 问题（v4 的正确形状）', () => {
  const doc = timeHistoryV4([
    { target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: -1000 },
    { target: { member: 2, end: 'i' }, dof: 0, kind: 'trig', a: 200, b: 0.5 },
  ])
  assert.deepEqual(timeSeriesIssuesOf(doc), [])
})

test('时程荷载：只有旧结点号 node、没有 target → error，文案给出"由结点号改成构件端点"的做法', () => {
  const doc = timeHistoryV4([{ node: 2, dof: 2, kind: 'const', a: -1000 }])
  const issue = timeSeriesIssuesOf(doc).find(
    (candidate) => candidate.code === 'timeseries-target-missing',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /node=2/)
  assert.match(issue?.message ?? '', /target/)
  assert.match(issue?.message ?? '', /可用构件/)
  // 列出可用构件，用户不必去别处查 id。
  assert.match(issue?.message ?? '', /#1/)
  assert.match(issue?.message ?? '', /#2/)
})

test('时程荷载：target 引用不存在的构件 → error，列出可用构件（可操作）', () => {
  const doc = timeHistoryV4([
    { target: { member: 99, end: 'i' }, dof: 2, kind: 'const', a: 1 },
  ])
  const issue = timeSeriesIssuesOf(doc).find(
    (candidate) => candidate.code === 'timeseries-target-member-missing',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /99/)
  assert.match(issue?.message ?? '', /#1/)
  assert.match(issue?.message ?? '', /#2/)
})

test('时程荷载：target.end 不是 i / j → error；member 不是正整数 → error', () => {
  const badEnd = timeSeriesIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'k' }, dof: 2, kind: 'const', a: 1 }]),
  )
  assert.ok(
    badEnd.some((issue) => issue.code === 'timeseries-target-end-invalid'),
    '未知端部必须报 timeseries-target-end-invalid',
  )
  const badMember = timeSeriesIssuesOf(
    timeHistoryV4([{ target: { member: 0, end: 'i' }, dof: 2, kind: 'const', a: 1 }]),
  )
  assert.ok(
    badMember.some((issue) => issue.code === 'timeseries-target-member-invalid'),
    '非正整数构件 id 必须报 timeseries-target-member-invalid',
  )
})

test('时程荷载：target 落在只导荷面上 → error（没有可作用的结点）', () => {
  const base = docWithSlab({ surface: { behavior: 'none' } })
  const doc = {
    ...base,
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
          loads: [{ target: { member: 3, end: 'i' }, dof: 2, kind: 'const', a: 1 }],
        },
      },
    ],
    loadCombinations: [],
  } as unknown as ProjectDocument
  const issue = timeSeriesIssuesOf(doc).find(
    (candidate) => candidate.code === 'timeseries-target-load-only',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /只导荷面/)
})

test('时程荷载：dof 越界 / trig 周期非正 / a 非有限 / kind 未知 → 各自报 error', () => {
  const cases: { readonly loads: unknown; readonly code: string }[] = [
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 6, kind: 'const', a: 1 }],
      code: 'timeseries-dof-invalid',
    },
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'trig', a: 1, b: 0 }],
      code: 'timeseries-period-invalid',
    },
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'const', a: Number.NaN }],
      code: 'timeseries-a-invalid',
    },
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'impulse', a: 1 }],
      code: 'timeseries-kind-invalid',
    },
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'linear', a: 1, b: Number.NaN }],
      code: 'timeseries-slope-invalid',
    },
    {
      loads: [{ target: { member: 1, end: 'i' }, dof: 2, kind: 'trig', a: 1, b: 1, c: Number.NaN }],
      code: 'timeseries-phase-invalid',
    },
  ]
  for (const item of cases) {
    const issues = timeSeriesIssuesOf(timeHistoryV4(item.loads))
    assert.ok(
      issues.some((issue) => issue.code === item.code && issue.severity === 'error'),
      `${item.code} 必须报 error，实际：${issues.map((issue) => issue.code).join('、') || '（无）'}`,
    )
  }
})

test('时程荷载：node 只作为映射备忘时值坏了 → warning（不阻断，但也不静默忽略）', () => {
  const doc = timeHistoryV4([
    { target: { member: 1, end: 'i' }, node: -3, dof: 2, kind: 'const', a: 1 },
  ])
  const issue = timeSeriesIssuesOf(doc).find(
    (candidate) => candidate.code === 'timeseries-node-invalid',
  )
  assert.equal(issue?.severity, 'warning')
})

/* ───────────── 表格波形（ADR-0026 §①）与地面运动（§②）───────────── */

const TABLE_LOAD = { target: { member: 1, end: 'j' }, dof: 2, kind: 'table' } as const

test('表格波形：合法的 2 点表格 → 不报 timeseries 问题（a / b / c 不需要）', () => {
  const doc = timeHistoryV4([
    {
      ...TABLE_LOAD,
      points: [
        { t: 0, a: 0 },
        { t: 0.5, a: -1000 },
      ],
    },
  ])
  assert.deepEqual(timeSeriesIssuesOf(doc), [])
})

test('表格波形：缺 points → timeseries-points-missing（不是"没有 a"）', () => {
  const issues = timeSeriesIssuesOf(timeHistoryV4([TABLE_LOAD]))
  const issue = issues.find((candidate) => candidate.code === 'timeseries-points-missing')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /points/)
  assert.ok(
    !issues.some((candidate) => candidate.code === 'timeseries-a-invalid'),
    '表格波形不应再要求 a（只报 points 缺省）',
  )
})

test('表格波形：只剩 1 点 → timeseries-points-too-few', () => {
  const issue = timeSeriesIssuesOf(
    timeHistoryV4([{ ...TABLE_LOAD, points: [{ t: 0, a: 1 }] }]),
  ).find((candidate) => candidate.code === 'timeseries-points-too-few')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /至少需要 2/)
})

test('表格波形：时间非严格递增 → 报出第一处逆序的相邻两点', () => {
  const issue = timeSeriesIssuesOf(
    timeHistoryV4([
      {
        ...TABLE_LOAD,
        points: [
          { t: 0, a: 1 },
          { t: 0.5, a: 2 },
          { t: 0.4, a: 3 },
          { t: 0.2, a: 4 },
        ],
      },
    ]),
  ).find((candidate) => candidate.code === 'timeseries-points-order')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /第 3 点 t=0\.4/)
  assert.match(issue?.message ?? '', /第 2 点 t=0\.5/)
  assert.match(issue?.message ?? '', /第一处逆序/)
})

test('表格波形：t 或 a 非有限 → timeseries-points-invalid（NaN 会污染整条历史）', () => {
  const badT = timeSeriesIssuesOf(
    timeHistoryV4([
      { ...TABLE_LOAD, points: [{ t: 0, a: 1 }, { t: Number.NaN, a: 2 }] },
    ]),
  )
  assert.ok(
    badT.some((issue) => issue.code === 'timeseries-points-invalid'),
    't=NaN 必须报 timeseries-points-invalid',
  )
  const badA = timeSeriesIssuesOf(
    timeHistoryV4([
      { ...TABLE_LOAD, points: [{ t: 0, a: 1 }, { t: 1, a: Number.POSITIVE_INFINITY }] },
    ]),
  )
  assert.ok(
    badA.some((issue) => issue.code === 'timeseries-points-invalid'),
    'a=Infinity 必须报 timeseries-points-invalid',
  )
})

test('表格波形：超过 10000 点 → timeseries-points-too-many，并提示重采样', () => {
  const points = Array.from({ length: 10_001 }, (_, index) => ({ t: index * 0.01, a: 0 }))
  const issue = timeSeriesIssuesOf(timeHistoryV4([{ ...TABLE_LOAD, points }])).find(
    (candidate) => candidate.code === 'timeseries-points-too-many',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /10001/)
  assert.match(issue?.message ?? '', /重采样/)
})

test('表格波形：与 a / b / c 混填 → timeseries-table-params（明确说"不看 a/b/c"）', () => {
  const issue = timeSeriesIssuesOf(
    timeHistoryV4([
      {
        ...TABLE_LOAD,
        a: 100,
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
        ],
      },
    ]),
  ).find((candidate) => candidate.code === 'timeseries-table-params')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /不看 a\/b\/c/)
})

test('非表格波形给了 points → timeseries-points-unexpected（不静默忽略）', () => {
  const issue = timeSeriesIssuesOf(
    timeHistoryV4([
      {
        target: { member: 1, end: 'j' },
        dof: 2,
        kind: 'const',
        a: 1,
        points: [{ t: 0, a: 0 }],
      },
    ]),
  ).find((candidate) => candidate.code === 'timeseries-points-unexpected')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /会被忽略/)
})

test('地面运动：合法的表格地面运动 → 不报 groundmotion 问题，且不影响 timeseries 判定', () => {
  const doc = timeHistoryV4(
    [{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: -1000 }],
    {
      dof: 'UX',
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 0.5, a: 1 },
        { t: 1, a: 0 },
      ],
    },
  )
  assert.deepEqual(groundMotionIssuesOf(doc), [])
  assert.deepEqual(timeSeriesIssuesOf(doc), [])
})

test('地面运动：只有地面运动、没有结点力时程 → 合法（不是 case-loads-empty）', () => {
  const doc = timeHistoryV4(undefined, {
    dof: 'UZ',
    kind: 'const',
    a: 1,
  })
  assert.deepEqual(groundMotionIssuesOf(doc), [])
  assert.ok(
    !issuesOf(doc).some((issue) => issue.code === 'case-loads-empty'),
    '地面运动本身就是激励，不能报成"没有荷载"',
  )
})

test('地面运动：dof 非 UX/UY/UZ（含转动）→ groundmotion-dof-invalid，文案列出可用方向', () => {
  for (const dof of ['RX', 'ux', 0, undefined]) {
    const issue = groundMotionIssuesOf(
      timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], {
        dof,
        kind: 'const',
        a: 1,
      }),
    ).find((candidate) => candidate.code === 'groundmotion-dof-invalid')
    assert.equal(issue?.severity, 'error', `dof=${String(dof)} 必须报 error`)
    assert.match(issue?.message ?? '', /UX \/ UY \/ UZ/)
    assert.match(issue?.message ?? '', /转动/)
  }
})

test('地面运动：表格点数不足 / 时间逆序 / 非有限 → groundmotion-points-*', () => {
  const cases: { readonly groundMotion: unknown; readonly code: string }[] = [
    {
      groundMotion: { dof: 'UX', kind: 'table', points: [{ t: 0, a: 0 }] },
      code: 'groundmotion-points-too-few',
    },
    {
      groundMotion: {
        dof: 'UX',
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
          { t: 0.5, a: 2 },
        ],
      },
      code: 'groundmotion-points-order',
    },
    {
      groundMotion: {
        dof: 'UX',
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 1, a: Number.NaN },
        ],
      },
      code: 'groundmotion-points-invalid',
    },
    {
      groundMotion: { dof: 'UX', kind: 'table' },
      code: 'groundmotion-points-missing',
    },
    {
      groundMotion: {
        dof: 'UX',
        kind: 'table',
        a: 1,
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
        ],
      },
      code: 'groundmotion-table-params',
    },
  ]
  for (const item of cases) {
    const issues = groundMotionIssuesOf(
      timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], item.groundMotion),
    )
    assert.ok(
      issues.some((issue) => issue.code === item.code && issue.severity === 'error'),
      `${item.code} 必须报 error，实际：${issues.map((issue) => issue.code).join('、') || '（无）'}`,
    )
  }
})

test('地面运动：闭式缺参数 → a 缺失 / trig 周期非法各报 error', () => {
  const missingA = groundMotionIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], {
      dof: 'UX',
      kind: 'linear',
    }),
  )
  assert.ok(
    missingA.some((issue) => issue.code === 'groundmotion-a-invalid'),
    'linear 地面运动缺 a 必须报 groundmotion-a-invalid',
  )
  const badPeriod = groundMotionIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], {
      dof: 'UX',
      kind: 'trig',
      a: 1,
      b: 0,
    }),
  )
  assert.ok(
    badPeriod.some((issue) => issue.code === 'groundmotion-period-invalid'),
    'trig 地面运动周期 0 必须报 groundmotion-period-invalid',
  )
  const closedWithPoints = groundMotionIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], {
      dof: 'UX',
      kind: 'const',
      a: 1,
      points: [{ t: 0, a: 0 }],
    }),
  )
  assert.ok(
    closedWithPoints.some((issue) => issue.code === 'groundmotion-points-unexpected'),
    '闭式地面运动给 points 必须报 groundmotion-points-unexpected',
  )
})

test('地面运动：kind 未知 / 整个字段不是对象 → groundmotion-kind-invalid / groundmotion-invalid', () => {
  const badKind = groundMotionIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], {
      dof: 'UX',
      kind: 'impulse',
      a: 1,
    }),
  )
  assert.ok(badKind.some((issue) => issue.code === 'groundmotion-kind-invalid'))
  const notObject = groundMotionIssuesOf(
    timeHistoryV4([{ target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 1 }], 42),
  )
  assert.ok(notObject.some((issue) => issue.code === 'groundmotion-invalid'))
})

test('地面运动：静态样式引用与地面运动并存 → case-patterns-in-time-history warning', () => {
  const doc = imported({
    loadCases: [
      {
        name: '时程',
        type: 'time-history',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 100,
          groundMotion: { dof: 'UX', kind: 'const', a: 1 },
        },
      },
    ],
    loadCombinations: [],
  })
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'case-patterns-in-time-history')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /groundMotion/)
})

/* ───────────────────── 命名质量源 + 附加质量 ───────────────────── */

/** 一个节点荷载样式（竖向 fz），以及一条可引用它的模态工况。 */
function massSourceDocument(
  overrides: Partial<ProjectDocument> = {},
): ProjectDocument {
  const base = baseDocument()
  return {
    ...base,
    patterns: [
      ...base.patterns,
      {
        id: 3,
        name: '设备荷载',
        kind: 'dead',
        loads: [
          {
            kind: 'nodal',
            member: 1,
            end: 'j',
            components: { fz: -9810 },
          },
        ],
      },
    ],
    massSources: [
      {
        id: 4,
        name: '设备质量源',
        selfWeight: false,
        loadPatterns: [{ pattern: '设备荷载', factor: 1 }],
        addedMasses: [
          { target: { member: 1, end: 'j' }, components: [1000, 1000, 1000, 0, 0, 0] },
        ],
      },
    ],
    loadCases: [
      ...base.loadCases,
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备质量源' },
      },
    ],
    nextId: 10,
    ...overrides,
  } as ProjectDocument
}

test('质量源：合法定义 + 工况引用不报问题（旧文档缺省字段也照常）', () => {
  assert.deepEqual(issuesOf(massSourceDocument()), [])
})

test('质量源：名字空 / 重复 / 保留名各自报可操作 error', () => {
  const empty = massSourceDocument({
    massSources: [{ id: 4, name: ' ' }],
  })
  assert.equal(
    issuesOf(empty).find((issue) => issue.code === 'mass-source-name-invalid')?.severity,
    'error',
  )

  const duplicate = massSourceDocument({
    massSources: [
      { id: 4, name: '设备质量源' },
      { id: 5, name: '设备质量源' },
    ],
  })
  assert.equal(
    issuesOf(duplicate).find((issue) => issue.code === 'mass-source-name-duplicate')?.severity,
    'error',
  )

  for (const name of ['dead', 'dead+live']) {
    const reserved = massSourceDocument({ massSources: [{ id: 4, name }] })
    assert.equal(
      issuesOf(reserved).find((issue) => issue.code === 'mass-source-name-reserved')?.severity,
      'error',
      `${name} 必须被拒绝（与 legacy 取值歧义）`,
    )
  }
})

test('质量源：线 / 面 global-Z 可转质量；其它方向与其它种类显式拒绝（不静默忽略）', () => {
  const missing = massSourceDocument({
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '不存在' }] }],
  })
  assert.equal(
    issuesOf(missing).find((issue) => issue.code === 'mass-source-pattern-missing')?.severity,
    'error',
  )

  // 恒载样式里是 global-Z 的 LineLoad：按 |q|×长度/g 转质量，不再拒绝。
  const line = massSourceDocument({
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '恒载样式' }] }],
  })
  assert.equal(
    issuesOf(line).some(
      (issue) =>
        issue.code === 'mass-source-pattern-kind-unsupported' ||
        issue.code === 'mass-source-pattern-direction-unsupported',
    ),
    false,
    'global-Z 线荷载应被接受（合力按 /g 转质量）',
  )

  // 面荷载同样只接受 global-Z；local-z（墙面风压）显式拒绝并给出 global-Z 指引。
  const surfaceDocument = massSourceDocument({
    patterns: [
      ...baseDocument().patterns,
      {
        id: 3,
        name: '墙面风压',
        kind: 'wind',
        loads: [{ kind: 'surface', member: 1, direction: 'local-w', q: -500 }],
      },
    ],
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '墙面风压' }] }],
  })
  const directionIssue = issuesOf(surfaceDocument).find(
    (issue) => issue.code === 'mass-source-pattern-direction-unsupported',
  )
  assert.equal(directionIssue?.severity, 'error')
  assert.match(directionIssue?.message ?? '', /global-Z/)
  assert.match(directionIssue?.message ?? '', /local-w/)

  // 温度 / 应变不是重量，仍按种类拒绝。
  const temperatureDocument = massSourceDocument({
    patterns: [
      ...baseDocument().patterns,
      {
        id: 3,
        name: '温度',
        kind: 'dead',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 10 }],
      },
    ],
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '温度' }] }],
  })
  const kindIssue = issuesOf(temperatureDocument).find(
    (issue) => issue.code === 'mass-source-pattern-kind-unsupported',
  )
  assert.equal(kindIssue?.severity, 'error')
  assert.match(kindIssue?.message ?? '', /不是重量/)

  const empty = massSourceDocument({
    patterns: [...baseDocument().patterns, { id: 3, name: '空样式', kind: 'dead', loads: [] }],
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '空样式' }] }],
  })
  assert.equal(
    issuesOf(empty).find((issue) => issue.code === 'mass-source-pattern-empty')?.severity,
    'error',
  )
})

test('质量源：附加质量必须锚在存在的构件端点、6 个有限非负分量且至少一个非零', () => {
  const memberMissing = massSourceDocument({
    massSources: [
      {
        id: 4,
        name: '源',
        addedMasses: [{ target: { member: 999, end: 'j' }, components: [1, 0, 0, 0, 0, 0] }],
      },
    ],
  })
  assert.equal(
    issuesOf(memberMissing).find((issue) => issue.code === 'mass-source-added-member-missing')?.severity,
    'error',
  )

  const negative = massSourceDocument({
    massSources: [
      {
        id: 4,
        name: '源',
        addedMasses: [{ target: { member: 1, end: 'j' }, components: [1, -1, 0, 0, 0, 0] }],
      },
    ],
  })
  assert.equal(
    issuesOf(negative).find((issue) => issue.code === 'mass-source-added-components-invalid')?.severity,
    'error',
  )

  const allZero = massSourceDocument({
    massSources: [
      {
        id: 4,
        name: '源',
        addedMasses: [{ target: { member: 1, end: 'j' }, components: [0, 0, 0, 0, 0, 0] }],
      },
    ],
  })
  assert.equal(
    issuesOf(allZero).find((issue) => issue.code === 'mass-source-added-components-zero')?.severity,
    'error',
  )

  const badLength = massSourceDocument({
    massSources: [
      {
        id: 4,
        name: '源',
        addedMasses: [
          {
            target: { member: 1, end: 'j' },
            components: [1, 0, 0] as unknown as readonly [number, number, number, number, number, number],
          },
        ],
      },
    ],
  })
  assert.equal(
    issuesOf(badLength).find((issue) => issue.code === 'mass-source-added-components-invalid')?.severity,
    'error',
  )
})

test('质量源：工况引用不存在 → error；legacy 与命名源同时给 → error', () => {
  const missing = massSourceDocument({
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '不存在' },
      },
    ],
  })
  assert.equal(
    issuesOf(missing).find((issue) => issue.code === 'mass-source-not-found')?.severity,
    'error',
  )

  const conflict = massSourceDocument({
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          method: 'eigen',
          massSource: 'dead',
          massSourceName: '设备质量源',
        },
      },
    ],
  })
  const issue = issuesOf(conflict).find((candidate) => candidate.code === 'mass-source-conflict')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /只保留一种/)
})

test('质量源：模态不再要求 legacy massSource；给了非法 legacy 才报错', () => {
  const noLegacy = massSourceDocument({
    loadCases: [{ name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen' } }],
  })
  assert.equal(
    issuesOf(noLegacy).some((issue) => issue.code === 'case-field-invalid'),
    false,
    '旧字段可选：没给 legacy 也没给命名源时按材料密度质量',
  )

  const badLegacy = massSourceDocument({
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          // 运行时坏值：类型断言只为构造坏文档。
          massSource: 'dead+wind' as unknown as 'dead',
          method: 'eigen',
        },
      },
    ],
  })
  assert.equal(
    issuesOf(badLegacy).find((issue) => issue.code === 'case-field-invalid')?.severity,
    'error',
  )
})

test('质量源：静力工况上给 massSourceName → warning（不改变静力结果，但要能看见）', () => {
  const doc = massSourceDocument({
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        // 运行时坏用法：静力工况不该带质量源。
        spec: { type: 'linear-static', massSourceName: '设备质量源' } as unknown as {
          readonly type: 'linear-static'
        },
      },
    ],
  })
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'masssource-not-applicable')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /质量源只影响/)
})

test('质量源：畸形输入（缺字段 / null / NaN）报问题而不抛 TypeError', () => {
  const malformed = massSourceDocument({
    massSources: [
      {
        id: 4,
        name: 42 as unknown as string,
        selfWeight: 'yes' as unknown as boolean,
        loadPatterns: 'nope' as unknown as [],
        addedMasses: [null as unknown as never],
      },
    ],
  })
  const issues = issuesOf(malformed)
  assert.ok(issues.some((issue) => issue.code === 'mass-source-name-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'mass-source-self-weight-invalid'))
  assert.ok(issues.some((issue) => issue.code === 'mass-source-patterns-invalid'))
})

/* ─────────────── 截面分两类（框架 / 面）与面厚度口径 ─────────────── */

/** 面构件（4 角点，沿周边顺序）：派生 shell4，需要带 thickness 的截面。 */
function surfaceMember(id: number, sectionId: number, behavior?: 'none'): DocumentMember {
  return {
    id,
    kind: 'surface',
    name: `面 ${id}`,
    points: [
      [0, 0, 0],
      [3, 0, 3],
    ],
    corners: [
      [0, 0, 0],
      [3, 0, 0],
      [3, 3, 0],
      [0, 3, 0],
    ],
    sectionId,
    materialId: 1,
    ...(behavior === undefined ? {} : { surface: { behavior } }),
  }
}

/**
 * baseDocument + 一块面，并允许整表给出面截面。
 *
 * 框架截面与面截面是**两个独立集合**（ADR-0045）：这个夹具让调用方分别给出
 * 两个集合，用来测"混用 / 悬空 / 重复"三种错误。
 */
function surfaceDocument(
  extraSurfaceSections: readonly SurfaceSectionDef[],
  members: readonly DocumentMember[] = [surfaceMember(3, 3)],
  extraFrameSections: readonly FrameSectionDef[] = [],
): ProjectDocument {
  const base = baseDocument()
  return {
    ...base,
    nextId: 10,
    members: [...base.members, ...members],
    frameSections: [...base.frameSections, ...extraFrameSections],
    surfaceSections: [...base.surfaceSections, ...extraSurfaceSections],
  }
}

test('面截面：合法厚度 → 无截面问题（不要求任何形状尺寸）', () => {
  const doc = surfaceDocument([{ id: 3, name: '面 150', params: { thickness: 0.15 } }])
  const issues = validateProjectIssues(doc, baseRegistries()).filter((issue) =>
    issue.code.startsWith('section-'),
  )
  assert.deepEqual(issues, [])
})

test('面截面：被参与刚度的面引用但缺厚度 → section-thickness-missing', () => {
  const doc = surfaceDocument([{ id: 3, name: '面 150', params: {} }])
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-thickness-missing',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.subject, 3)
  assert.match(issues[0]?.message ?? '', /params 缺少 thickness/u)
})

test('面截面：只被只导荷面（behavior=none）引用时缺厚度不报错', () => {
  const doc = surfaceDocument(
    [{ id: 3, name: '只导荷面', params: {} }],
    [surfaceMember(3, 3, 'none')],
  )
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-thickness-missing',
  )
  assert.deepEqual(issues, [])
})

test('面截面：params 里有多余形状参数 → section-params-unknown（提示建框架截面）', () => {
  const doc = surfaceDocument([
    { id: 3, name: '面 150', params: { thickness: 0.15, b: 0.3, h: 0.6 } },
  ])
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-params-unknown',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /b \/ h/u)
  assert.match(issues[0]?.message ?? '', /框架截面/u)
})

test('面截面：厚度非正 → section-thickness-invalid', () => {
  const doc = surfaceDocument([{ id: 3, name: '面 150', params: { thickness: 0 } }])
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-thickness-invalid',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.subject, 3)
})

test('引用解析：框架构件引用面截面 → frame-section-missing（编辑期就报，不等求解）', () => {
  const doc = surfaceDocument([{ id: 3, name: '楼板 150', params: { thickness: 0.15 } }])
  // 让梁 1 也引用这个面截面：两个集合不能互换。
  const members = doc.members.map((member) =>
    member.id === 1 ? { ...member, sectionId: 3 } : member,
  )
  const issues = validateProjectIssues({ ...doc, members }, baseRegistries())
  const error = issues.find((issue) => issue.code === 'frame-section-missing')
  assert.ok(error, '应当报 frame-section-missing')
  assert.equal(error.subject, 1)
  assert.match(error.message, /该 id 是面截面/u)
  assert.match(error.message, /框架构件只能引用框架截面/u)
})

test('引用解析：面构件引用框架截面 → surface-section-missing（提示新建面截面）', () => {
  const doc = surfaceDocument([], [surfaceMember(3, 2)])
  const issues = validateProjectIssues(doc, baseRegistries())
  const error = issues.find((issue) => issue.code === 'surface-section-missing')
  assert.ok(error, '应当报 surface-section-missing')
  assert.equal(error.subject, 3)
  assert.match(error.message, /该 id 是框架截面/u)
  assert.match(error.message, /新建一条面截面/u)
})

test('重复 id：同一个 id 出现在两个集合 → section-duplicate（跨集合共享 id 空间）', () => {
  const doc = surfaceDocument(
    [{ id: 2, name: '面 150', params: { thickness: 0.15 } }],
    [surfaceMember(3, 2)],
  )
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-duplicate',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.subject, 2)
  assert.match(issues[0]?.message ?? '', /共享 id 空间/u)
})

test('框架截面：params 里出现 thickness → section-params-unknown，提示改到面截面', () => {
  const doc = surfaceDocument(
    [],
    [],
    [{ id: 9, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6, thickness: 0.15 } }],
  )
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-params-unknown',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /面截面/u)
})

test('面截面：类型上不存在 shape / properties，校验不要求形状尺寸', () => {
  const section: SurfaceSectionDef = { id: 3, name: '面 150', params: { thickness: 0.15 } }
  assert.equal('shape' in section, false)
  const doc = surfaceDocument([section])
  const issues = validateProjectIssues(doc, baseRegistries()).filter(
    (issue) => issue.code === 'section-params-missing',
  )
  assert.deepEqual(issues, [])
})

/* ───────────────────── gravity 方向（点 / 线 / 面） ───────────────────── */

/** 用一条荷载替换恒载样式的 `loads`，返回可校验的文档。 */
function documentWithLoad(load: Load): ProjectDocument {
  const base = baseDocument()
  return {
    ...base,
    patterns: [
      { ...base.patterns[0]!, loads: [load] },
      ...base.patterns.slice(1),
    ],
  } as ProjectDocument
}

test('gravity：点 / 线 / 面三种荷载都是合法方向，不报 load-direction-unknown', () => {
  const nodal = issuesOf(
    documentWithLoad({ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 1000 }),
  )
  assert.equal(nodal.some((issue) => issue.code === 'nodal-load-direction-unsupported'), false)
  assert.equal(nodal.some((issue) => issue.code === 'nodal-load-magnitude-invalid'), false)

  const line = issuesOf(documentWithLoad({ kind: 'line', member: 1, direction: 'gravity', q: 10_000 }))
  assert.equal(line.some((issue) => issue.code === 'load-direction-unknown'), false)
  assert.equal(line.some((issue) => issue.code === 'load-magnitude-invalid'), false)

  const surface = issuesOf(documentWithLoad({ kind: 'surface', member: 1, direction: 'gravity', q: 2000 }))
  assert.equal(surface.some((issue) => issue.code === 'load-direction-unknown'), false)
})

test('gravity：结点荷载的方向只允许 gravity，其它方向报 nodal-load-direction-unsupported', () => {
  const issues = issuesOf(
    documentWithLoad({
      kind: 'nodal',
      member: 1,
      end: 'j',
      direction: 'local-w',
      q: 1000,
    } as unknown as Load),
  )
  const issue = issues.find((candidate) => candidate.code === 'nodal-load-direction-unsupported')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /gravity/)
})

test('gravity：结点荷载 components 与 gravity 同时给出 → nodal-load-form-conflict', () => {
  const issues = issuesOf(
    documentWithLoad({
      kind: 'nodal',
      member: 1,
      end: 'j',
      direction: 'gravity',
      q: 1000,
      components: { fz: -1000 },
    } as unknown as Load),
  )
  const issue = issues.find((candidate) => candidate.code === 'nodal-load-form-conflict')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /互斥/)
})

test('gravity：结点 q 没有 direction / q=0 / q 非有限 各自报可操作 error', () => {
  const missingDirection = issuesOf(
    documentWithLoad({ kind: 'nodal', member: 1, end: 'j', q: 1000 } as unknown as Load),
  ).find((issue) => issue.code === 'nodal-load-magnitude-invalid')
  assert.equal(missingDirection?.severity, 'error')
  assert.match(missingDirection?.message ?? '', /direction: gravity/)

  const zero = issuesOf(
    documentWithLoad({ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 0 }),
  ).find((issue) => issue.code === 'nodal-load-empty')
  assert.equal(zero?.severity, 'error')

  const nan = issuesOf(
    documentWithLoad({ kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: Number.NaN }),
  ).find((issue) => issue.code === 'nodal-load-magnitude-invalid')
  assert.equal(nan?.severity, 'error')
})

test('gravity：温度 / 应变 / 强制位移 / 面压力带 direction → load-direction-kind-unsupported', () => {
  const cases: Load[] = [
    { kind: 'temperature', member: 1, dtUniform: 10, direction: 'gravity' } as unknown as Load,
    { kind: 'strain', member: 1, eps0: 0.001, direction: 'gravity' } as unknown as Load,
    {
      kind: 'displacement',
      member: 1,
      end: 'i',
      components: { uz: 0.01 },
      direction: 'gravity',
    } as unknown as Load,
    { kind: 'face-pressure', member: 1, face: 1, q: 100, direction: 'gravity' } as unknown as Load,
  ]
  for (const load of cases) {
    const issue = issuesOf(documentWithLoad(load)).find(
      (candidate) => candidate.code === 'load-direction-kind-unsupported',
    )
    assert.equal(issue?.severity, 'error', `${(load as { kind: string }).kind} 应拒绝 direction`)
    assert.match(issue?.message ?? '', /方向字段只适用于结点 \/ 线 \/ 面荷载/)
  }
})

test('gravity：未知方向仍是 warning，但废弃的 bio/v1 local-x/y/z 显式以 error 拒绝', () => {
  const unknownIssues = issuesOf(
    documentWithLoad({ kind: 'line', member: 1, direction: 'gravity-x', q: 1 } as unknown as Load),
  )
  const unknownIssue = unknownIssues.find((candidate) => candidate.code === 'load-direction-unknown')
  assert.equal(unknownIssue?.severity, 'warning')
  assert.match(unknownIssue?.message ?? '', /gravity/)

  for (const legacyDir of ['local-x', 'local-y', 'local-z']) {
    const legacyIssues = issuesOf(
      documentWithLoad({ kind: 'line', member: 1, direction: legacyDir, q: -1 } as unknown as Load),
    )
    const legacyIssue = legacyIssues.find((candidate) => candidate.code === 'load-direction-unknown')
    assert.equal(legacyIssue?.severity, 'error', `${legacyDir} 必须以 error 显式拒绝`)
  }
})

test('gravity：质量源接受 gravity 的线 / 面 / 结点荷载（质量与方向无关）', () => {
  const base = baseDocument()
  const patterns: LoadPattern[] = [
    {
      id: 3,
      name: '重力荷载',
      kind: 'dead',
      loads: [
        { kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 9810 },
        { kind: 'line', member: 1, direction: 'gravity', q: 10_000 },
        { kind: 'surface', member: 1, direction: 'gravity', q: 2000 },
      ],
    },
  ]
  const doc = {
    ...base,
    patterns: [...base.patterns, ...patterns],
    massSources: [{ id: 4, name: '源', loadPatterns: [{ pattern: '重力荷载' }] }],
    loadCases: [
      ...base.loadCases,
      { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' } },
    ],
  } as ProjectDocument
  const issues = issuesOf(doc)
  assert.equal(
    issues.some(
      (issue) =>
        issue.code === 'mass-source-pattern-direction-unsupported' ||
        issue.code === 'mass-source-pattern-kind-unsupported',
    ),
    false,
    'gravity 的三种荷载都应能转质量',
  )
})

/* ─────────────── B-06 模态收敛参数（文档层） ─────────────── */

function modalOptionsDocument(spec: Record<string, unknown>): ProjectDocument {
  const base = massSourceDocument()
  return {
    ...base,
    loadCases: (base.loadCases ?? []).map((loadCase) =>
      loadCase.name === '模态'
        ? {
            name: '模态',
            type: 'modal',
            spec: {
              type: 'modal',
              numModes: 3,
              method: 'eigen',
              ...spec,
            } as never,
          }
        : loadCase,
    ),
  } as ProjectDocument
}

test('模态收敛参数：合法值不报问题；非法 tolerance / maxIter / subspaceExtra 逐项报 error', () => {
  assert.deepEqual(
    issuesOf(modalOptionsDocument({ tolerance: 1e-8, maxIter: 120, subspaceExtra: 12 })),
    [],
    '三项合法可选值不应报任何问题',
  )

  const badCases: readonly [Record<string, unknown>, RegExp][] = [
    [{ tolerance: 0 }, /spec\.tolerance/],
    [{ tolerance: -1e-8 }, /spec\.tolerance/],
    [{ tolerance: Number.NaN }, /spec\.tolerance/],
    [{ tolerance: Number.POSITIVE_INFINITY }, /spec\.tolerance/],
    [{ tolerance: '1e-6' }, /spec\.tolerance/],
    [{ maxIter: 0 }, /spec\.maxIter/],
    [{ maxIter: 1.5 }, /spec\.maxIter/],
    [{ maxIter: Number.NaN }, /spec\.maxIter/],
    [{ maxIter: 10_001 }, /spec\.maxIter/],
    [{ subspaceExtra: -1 }, /spec\.subspaceExtra/],
    [{ subspaceExtra: 1.5 }, /spec\.subspaceExtra/],
    [{ subspaceExtra: Number.NaN }, /spec\.subspaceExtra/],
    [{ subspaceExtra: 1_001 }, /spec\.subspaceExtra/],
  ]
  for (const [spec, pattern] of badCases) {
    const issues = issuesOf(modalOptionsDocument(spec))
    const issue = issues.find(
      (candidate) =>
        candidate.code === 'case-field-invalid' && pattern.test(candidate.message),
    )
    assert.equal(issue?.severity, 'error', `${JSON.stringify(spec)} 应报 case-field-invalid`)
  }
})

test('模态收敛参数：snake_case 拼写与反应谱 spec 上的重复声明都显式拒绝（不静默忽略）', () => {
  const snake = issuesOf(modalOptionsDocument({ subspace_extra: 12, max_iter: 250 }))
  assert.ok(
    snake.some(
      (issue) =>
        issue.code === 'case-field-invalid' && /spec\.subspace_extra/.test(issue.message),
    ),
  )
  assert.ok(
    snake.some(
      (issue) => issue.code === 'case-field-invalid' && /spec\.max_iter/.test(issue.message),
    ),
  )

  const base = massSourceDocument()
  const withRsa = {
    ...base,
    loadCases: (base.loadCases ?? []).map((loadCase) =>
      loadCase.name === '模态'
        ? {
            name: '模态',
            type: 'modal',
            spec: {
              type: 'modal',
              numModes: 3,
              method: 'eigen',
              tolerance: 1e-7,
              maxIter: 250,
              subspaceExtra: 12,
            } as never,
          }
        : loadCase,
    ),
  }
  const document = {
    ...withRsa,
    responseSpectra: [
      {
        id: 1,
        name: '谱',
        points: [
          { period: 0.1, value: 2 },
          { period: 1, value: 0.5 },
        ],
        damping: 0.05,
        unit: 'm/s²',
      },
    ],
    loadCases: [
      ...(withRsa.loadCases ?? []),
      {
        name: '反应谱-重复参数',
        type: 'response-spectrum',
        spec: {
          type: 'response-spectrum',
          modalCase: '模态',
          spectrumId: 1,
          combination: 'srss',
          damping: 0.05,
          tolerance: 1e-6,
          subspaceExtra: 4,
        } as never,
      },
    ],
  } as ProjectDocument
  const issues = issuesOf(document)
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === 'case-field-invalid' &&
        /反应谱不重复声明模态收敛参数/.test(issue.message),
    ),
    '反应谱 spec 上写模态参数必须报错而非静默忽略',
  )
})
