import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import type { ValueSpec } from '@zhuoju36/bio-core'

import { CONVENTIONS, FORMAT_VERSION, NODE_SNAP_TOLERANCE, allocateEntityId } from './document.ts'
import type {
  DocumentLoadCase,
  DocumentLoadCombination,
  DocumentMember,
  Group,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  SectionDef,
  Support,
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
    formatVersion: FORMAT_VERSION,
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
        kind: 'beam',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
      {
        id: 2,
        kind: 'column',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        sectionId: 2,
        materialId: 1,
      },
    ],
    sections: [
      { id: 1, name: 'KL-1 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
      { id: 2, name: 'KZ-1 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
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
      {
        id: 1,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 1, factor: 1.2 },
          { caseId: 2, factor: 1.4 },
        ],
      },
    ],
    analysisConfig: {
      
      // 派生层当前按每构件 1 段计算（segmentsPerMember 尚未参与派生）：
      // 基文档用**有效缺省值**，让不相关的用例继续只检查它们自己的判据。
      discretization: { segmentsPerMember: 1 },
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
): SectionDef {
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

test('v1 文档被显式拒绝，message 告诉用户用 migrateDocumentV1ToV2 迁移', () => {
  const doc = imported({
    formatVersion: 1,
    // 若继续解释，下面这条悬空引用会再报一条；早退意味着它不该出现。
    members: [{ id: 1, kind: 'beam', points: [[0, 0, 0], [1, 0, 0]], sectionId: 99 }],
  })
  const issues = validateProjectIssues(doc, baseRegistries())

  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.code, 'format-version-unsupported')
  assert.equal(issues[0]?.severity, 'error')
  assert.equal(issues[0]?.subject, 'formatVersion')
  assert.match(issues[0]?.message ?? '', /不受支持/)
  assert.match(issues[0]?.message ?? '', /migrateDocumentV1ToV2/)
  assert.match(issues[0]?.message ?? '', /不兼容|v1/)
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
        { id: 1, kind: 'beam', sectionId: 1, materialId: 1 },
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

test('畸形文档不抛异常：缺 loadCases 后仍继续报告组合引用', () => {
  const issues = validateProjectIssues(imported({ loadCases: undefined }), baseRegistries())
  const found = new Set(codes(issues))

  assert.ok(found.has('document-malformed'))
  // 继续检查的证明：组合仍引用不存在的工况 1/2。
  assert.ok(found.has('combination-case-missing'))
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
    imported({ loadCases: [{ ...first(baseDocument().loadCases), id: badScalar }] }),
    baseRegistries(),
  )
  assert.equal(deep.ok, false)
  assert.ok(deep.issues.some((issue) => issue.code === 'loadcase-id-invalid'))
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
    sections: [...doc.sections, { ...first(doc.sections) }],
    materials: [...doc.materials, { ...first(doc.materials) }],
    groups: [...doc.groups, { ...first(doc.groups) }],
    supports: [...doc.supports, { ...first(doc.supports) }],
    patterns: [...doc.patterns, { ...first(doc.patterns) }],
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
    'loadcase-duplicate',
    'combination-duplicate',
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

  const sectionIssue = issues.find((issue) => issue.code === 'section-missing')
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
    kind: 'beam',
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
    sections: [{ ...first(doc.sections), id: -1 }, ...doc.sections.slice(1)],
    materials: [{ ...first(doc.materials), id: 2.5 }],
    groups: [{ ...first(doc.groups), id: Number.NaN }],
    supports: [{ ...first(doc.supports), id: 0 }],
    patterns: [{ ...first(doc.patterns), id: 0 }, ...doc.patterns.slice(1)],
    loadCases: [{ ...first(doc.loadCases), id: -2 }, ...doc.loadCases.slice(1)],
    loadCombinations: [{ ...first(doc.loadCombinations), id: 1.5 }],
  }
  const found = new Set(codes(validateProjectIssues(bad, baseRegistries())))

  for (const code of [
    'member-id-invalid',
    'section-id-invalid',
    'material-id-invalid',
    'group-id-invalid',
    'support-id-invalid',
    'pattern-id-invalid',
    'loadcase-id-invalid',
    'combination-id-invalid',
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
        loads: [{ kind: 'line', member: 1, direction: 'local-w', q: -1 }],
      },
      {
        ...first(live),
        loads: [{ kind: 'nodal', member: 1, end: 'k', components: { fy: -1 } }],
      },
    ],
    loadCombinations: [{ ...first(doc.loadCombinations), kind: 'envelope' }],
    analysisConfig: { ...doc.analysisConfig, type: 'nonlinear' },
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
    'analysis-type-unknown',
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

test('组合系数非有限值被检出', () => {
  const doc = baseDocument()
  const combination = first(doc.loadCombinations)
  const bad: DocumentLoadCombination = {
    ...combination,
    factors: [{ caseId: 1, factor: Number.NaN }],
  }
  const issues = validateProjectIssues({ ...doc, loadCombinations: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'combination-factor-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /有限数值/)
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

test('其余非有限数值也在消息里显示成 NaN / Infinity，而不是 null（q / 组合 factor / group.order）', () => {
  const doc = baseDocument()

  // 线荷载集度 q。
  const badLine: LoadPattern = {
    ...first(doc.patterns),
    loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: Number.NaN }],
  }
  const qIssue = validateProjectIssues(
    { ...doc, patterns: [badLine, ...doc.patterns.slice(1)] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'load-magnitude-invalid')
  assert.match(qIssue?.message ?? '', /q=NaN/)

  // 组合系数：顺带覆盖 Infinity（JSON.stringify 同样会变成 null）。
  const badCombination: DocumentLoadCombination = {
    ...first(doc.loadCombinations),
    factors: [{ caseId: 1, factor: Number.POSITIVE_INFINITY }],
  }
  const combinationIssue = validateProjectIssues(
    { ...doc, loadCombinations: [badCombination] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'combination-factor-invalid')
  assert.match(combinationIssue?.message ?? '', /Infinity/)

  // 分组排序值。
  const badGroup: Group = { ...first(doc.groups), order: Number.NaN }
  const orderIssue = validateProjectIssues(
    { ...doc, groups: [badGroup] },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'group-order-invalid')
  assert.match(orderIssue?.message ?? '', /order=NaN/)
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

  const badTolerance: ProjectDocument = {
    ...doc,
    analysisConfig: {
      ...doc.analysisConfig,
      convergence: { maxIterations: 20, tolerance: Number.NaN },
    },
  }
  const toleranceIssue = validateProjectIssues(badTolerance, baseRegistries()).find(
    (candidate) => candidate.code === 'analysis-tolerance-invalid',
  )
  assert.equal(toleranceIssue?.severity, 'error')
  assert.match(toleranceIssue?.message ?? '', /正数/)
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

test('density 非正数被检出（内核把 <= 0 当零自重）', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), density: 0 }
  const issues = validateProjectIssues({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-density-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /正数/)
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
  const unreferenced = {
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
  const referenced = {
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
  const issues = validateProjectIssues({ ...doc, sections }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-modified'), false)
  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-version-mismatch'), false)
})

test('同一截面库条目被手工改过：section-origin-modified', () => {
  const doc = baseDocument()
  const changed: SectionDef = {
    ...librarySection(2, 'HW300x300'),
    params: { h: 0.35, b: 0.3, tw: 0.01, tf: 0.015 },
  }
  const issues = validateProjectIssues(
    { ...doc, sections: [librarySection(1, 'HW300x300'), changed] },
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
  const issues = validateProjectIssues({ ...doc, sections }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'section-origin-version-mismatch')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 2)
  assert.equal(issues.some((candidate) => candidate.code === 'section-origin-modified'), false)
})

test('F3：非法 origin 报 warning，不静默当成无来源', () => {
  const doc = baseDocument()
  const section2 = first(doc.sections.filter((section) => section.id === 2))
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
      sections: [
        { id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 }, origin: { kind: 'unknown' } },
        section2,
      ],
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

test('SectionDef.properties 缺项或非正被检出，完整正数通过', () => {
  const doc = baseDocument()
  const bad = imported({
    sections: [
      { id: 1, name: 'S1', shape: 'rect', params: { b: 0.3, h: 0.6 }, properties: { A: 0.18 } },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 }, properties: { A: 0, Iu: -1, Iv: 1, J: 1 } },
    ],
  })
  const badIssues = validateProjectIssues(bad, baseRegistries()).filter(
    (candidate) => candidate.code === 'section-properties-invalid',
  )
  assert.equal(badIssues.length, 2)
  assert.equal(badIssues[0]?.severity, 'error')
  assert.equal(badIssues[0]?.subject, 1)
  assert.match(badIssues[0]?.message ?? '', /A\/Iu\/Iv\/J/)

  const good = imported({
    sections: [
      {
        id: 1,
        name: 'S1',
        shape: 'rect',
        params: { b: 0.3, h: 0.6 },
        properties: { A: 0.18, Iu: 0.0054, Iv: 0.00135, J: 0.002 },
      },
      {
        id: 2,
        name: 'S2',
        shape: 'rect',
        params: { b: 0.4, h: 0.4 },
        properties: { A: 0.16, Iu: 0.00213, Iv: 0.00213, J: 0.0036 },
      },
    ],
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
    sections: [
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
  })
  const sectionIssues = validateProjectIssues(doc, baseRegistries()).filter((issue) =>
    issue.code.startsWith('section-'),
  )
  assert.deepEqual(sectionIssues, [], '十个内置形状的合法参数都不应产生问题')
})

test('截面形状：缺必备参数、参数非正、未知参数键分别报 error / error / warning', () => {
  const doc = imported({
    sections: [
      // 缺 tw / tf（形状 h 的腹板厚与翼缘厚）
      { id: 1, name: '缺腹板', shape: 'h', params: { h: 0.3, b: 0.3 } },
      // 尺寸填成负数
      { id: 2, name: '负尺寸', shape: 'rect', params: { b: 0.3, h: -0.6 } },
      // 拼错的键（bf 应是 b 在 rect 里，或 t 在 box 里）
      { id: 3, name: '拼错键', shape: 'box', params: { b: 0.2, h: 0.2, t: 0.012, thickness: 0.01 } },
    ],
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
    sections: [
      {
        id: 1,
        name: '旧形状名',
        shape: 'H' as unknown as SectionDef['shape'],
        params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
        properties: { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 },
      },
      // 构件 2 引用的截面，保持文档其余部分自洽（否则会混进 section-missing）。
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
  })
  const withProperties = validateProjectIssues(computableByProperties, baseRegistries())
  const warning = withProperties.find((issue) => issue.code === 'section-shape-unknown')
  assert.equal(warning?.severity, 'warning', '有显式特性时仍能算，不该拒绝打开')
  assert.equal(withProperties.some((issue) => issue.severity === 'error'), false)
  assert.match(warning?.message ?? '', /rect \/ circle \/ ring/u, '消息给出可用形状清单')

  const withoutProperties = imported({
    sections: [
      {
        id: 1,
        name: '算不出的形状',
        shape: 'I-beam' as unknown as SectionDef['shape'],
        params: { h: 0.3, b: 0.2 },
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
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
    sections: [section as unknown as SectionDef, doc.sections[1]!],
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
        properties: { A: 0.2, Iu: 1e-3, Iv: 1e-3, J: 2e-3 },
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
    sections: [
      {
        id: 1,
        name: '矩形误给分区',
        shape: 'rect',
        params: { b: 0.3, h: 0.6 },
        parts: [{ materialId: 1, shape: 'rect', params: { b: 0.1, h: 0.1 } }],
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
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
    sections: [
      { id: 1, name: '越界', shape: 'rect', params: { b: 0.3, h: 0.6 }, principalAngle: 1.6 },
      { id: 2, name: 'NaN', shape: 'rect', params: { b: 0.3, h: 0.6 }, principalAngle: Number.NaN },
      { id: 3, name: '上边界', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 }, principalAngle: Math.PI / 2 },
      { id: 4, name: '下边界', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 }, principalAngle: -Math.PI / 2 },
    ],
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
    sections: [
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
    sections: [
      {
        id: 1,
        name: '只有特性',
        shape: 'h',
        params: {},
        properties: { A: 0.0117, Iu: 1.9933e-4, Iv: 6.752e-5, J: 7.65e-7 },
      },
      { id: 2, name: 'S2', shape: 'rect', params: { b: 0.4, h: 0.4 } },
    ],
  })
  const issues = validateProjectIssues(doc, baseRegistries()).filter((issue) =>
    issue.code.startsWith('section-'),
  )
  assert.deepEqual(issues, [], 'properties 已给出 A/Iu/Iv/J，缺 params 不影响计算，不该拒绝打开')
})

test('组合引用不存在的工况被检出', () => {
  const doc = baseDocument()
  const combination = first(doc.loadCombinations)
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCombinations: [
        { ...combination, factors: [...combination.factors, { caseId: 99, factor: 1 }] },
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'combination-case-missing')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('同一工况在组合里重复给系数被检出（数组形状才能发现）', () => {
  const doc = baseDocument()
  const combination = first(doc.loadCombinations)
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCombinations: [
        { ...combination, factors: [...combination.factors, { caseId: 1, factor: 9 }] },
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'combination-factor-duplicate')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /重复/)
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
  // 把 id=2 的实体全部删掉：构件 2、截面 2、工况 2，以及锚在构件 2 上的支座，
  // 并把组合里对工况 2 的引用一并去掉。
  const combination = first(doc.loadCombinations)
  const edited: ProjectDocument = {
    ...doc,
    members: doc.members.filter((member) => member.id !== 2),
    sections: doc.sections.filter((section) => section.id !== 2),
    supports: doc.supports.filter((support) => support.target.member !== 2),
    loadCases: doc.loadCases.filter((loadCase) => loadCase.id !== 2),
    loadCombinations: [
      { ...combination, factors: combination.factors.filter((factor) => factor.caseId !== 2) },
    ],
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

test('离散化段数非法被检出（当前尚未参与派生，但仍是文档错误）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      analysisConfig: { ...doc.analysisConfig, discretization: { segmentsPerMember: 0 } },
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'analysis-segments-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'analysisConfig.discretization.segmentsPerMember')
  assert.match(issue?.message ?? '', /尚未参与派生/)
})

test('离散化段数 > 1：明确告警"当前版本不参与派生、不影响结果"', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      analysisConfig: {
        ...doc.analysisConfig,
        discretization: { segmentsPerMember: 4 },
      },
    },
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'analysis-segments-not-applied')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 'analysisConfig.discretization.segmentsPerMember')
  assert.match(issue?.message ?? '', /不参与派生/)
  assert.match(issue?.message ?? '', /不影响结果/)
})

test('壳目标尺寸非法被检出', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      analysisConfig: {
        ...doc.analysisConfig,
        discretization: { segmentsPerMember: 1, shellTargetSize: 0 },
      },
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'analysis-shell-size-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'analysisConfig.discretization.shellTargetSize')
  assert.match(issue?.message ?? '', /正数/)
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
    sections: [],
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

test('工况 patterns 为空被检出（空工况算出来是零，却会占一个"已求解"位置）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'case-patterns-empty')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /删除该工况|补上/)
})

test('工况引用悬空的 patternId 被检出', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ patternId: 99 }], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'case-pattern-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('工况的 patternId 不是正整数被检出', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ patternId: 1.5 }], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'case-pattern-missing')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /正整数/)
})

test('工况系数为 NaN / 0 都被检出（0 等于不引用，会在结果里静默消失）', () => {
  const doc = baseDocument()
  const nan = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: Number.NaN  }], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'case-pattern-factor-invalid')
  assert.equal(nan?.severity, 'error')
  assert.match(nan?.message ?? '', /有限数值/)

  const zero = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 0  }], spec: { type: 'linear-static' } },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  ).find((candidate) => candidate.code === 'case-pattern-factor-invalid')
  assert.equal(zero?.severity, 'error')
  assert.match(zero?.message ?? '', /0/)
})

test('同一工况重复引用同一样式被检出（重复会被静默相加）', () => {
  const doc = baseDocument()
  const issues = validateProjectIssues(
    {
      ...doc,
      loadCases: [
        {
          id: 1,
          name: '恒载',
          patterns: [
            { patternId: 1, factor: 1 },
            { patternId: 1, factor: 2 },
          ],
        },
        ...doc.loadCases.slice(1),
      ],
    },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'case-pattern-duplicate')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /相加/)
})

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
      patterns: [{ ...first(doc.patterns), kind: 'blast' }, ...doc.patterns.slice(1)],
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
    doc.loadCombinations.some((combination) =>
      combination.factors.some((factor) => factor.caseId === 1),
    ),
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

test('v2 工况里残留 v1 的 kind/gravity/loads：warning 并点名迁移函数（不静默忽略）', () => {
  const doc = baseDocument()
  const legacyCase = {
    id: 1,
    name: '恒载',
    kind: 'dead',
    gravity: 1,
    loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
    patterns: [{ patternId: 1, factor: 1 }],
  } as unknown as DocumentLoadCase
  const issues = validateProjectIssues(
    { ...doc, loadCases: [legacyCase, ...doc.loadCases.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'loadcase-legacy-field')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /migrateDocumentV1ToV2/)
  assert.match(issue?.message ?? '', /不会/)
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
  assert.ok(found.has('section-missing'))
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
    sections: [
      ...base.sections,
      { id: 3, name: '板 t=200', shape: 'rect', params: { thickness: 0.2 }, ...sectionOverrides },
    ],
    members: [
      ...base.members,
      {
        id: 3,
        kind: 'slab',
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

test('板/墙：corners 不是 4 个合法点时也报 member-corners-missing', () => {
  const issues = validateProjectIssues(
    docWithSlab({
      corners: [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
      ],
    }),
    baseRegistries(),
  )
  assert.ok(codes(issues).includes('member-corners-missing'))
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

test('板/墙：corners 相邻点重合报 member-corners-degenerate（error）', () => {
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
  assert.ok(codes(issues).includes('member-corners-degenerate'))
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
  assert.match(issue?.message ?? '', /两个\*\*对角角点\*\*/)
})

test('板/墙：非板/墙构件带 corners 时给 warning（不静默接受歧义）', () => {
  const base = baseDocument()
  const beam = { ...first(base.members), corners: [[0, 0, 0], [6, 0, 0], [6, 1, 0], [0, 1, 0]] }
  const issues = validateProjectIssues(
    { ...base, members: [beam, ...base.members.slice(1)] },
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-ignored')

  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /只对板\/墙/)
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

/* ─────────────── 构件刚度行为（behavior）：structural / load-only ─────────────── */

test('behavior：未知值报 error，不静默当成 structural（派生会拒绝它）', () => {
  // 运行时来自更新版本文档 / 手改 JSON：类型系统之外的值也必须被点到名。
  const doc = imported({
    members: [
      { ...first(baseDocument().members), behavior: 'no-stiffness' },
      ...baseDocument().members.slice(1),
    ],
  })
  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'member-behavior-unknown',
  )

  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /structural \/ load-only/)
  assert.match(issue?.message ?? '', /no-stiffness/)
})

test('behavior：null / 数字等畸形值只报问题、不抛异常', () => {
  for (const behavior of [null, 7, {}, []]) {
    const doc = imported({
      members: [
        { ...first(baseDocument().members), behavior },
        ...baseDocument().members.slice(1),
      ],
    })
    const issues = validateProjectIssues(doc, baseRegistries())
    assert.ok(codes(issues).includes('member-behavior-unknown'), `behavior=${String(behavior)}`)
  }
})

test('behavior：load-only 用在杆件上报 error（杆件没有“虚面”概念）', () => {
  const doc = imported({
    members: [
      { ...first(baseDocument().members), behavior: 'load-only' },
      ...baseDocument().members.slice(1),
    ],
  })
  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'member-behavior-not-applicable',
  )

  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /只对板 \/ 墙/)
  assert.match(issue?.message ?? '', /slab \/ wall/)
  assert.match(issue?.message ?? '', /静默忽略/)
})

test('behavior：load-only 缺 corners 报 member-corners-missing，文案说明导荷需要四角点', () => {
  const issues = validateProjectIssues(
    docWithSlab({ behavior: 'load-only', corners: undefined }),
    baseRegistries(),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-corners-missing')

  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /load-only/)
  assert.match(issue?.message ?? '', /四条边/)
  assert.match(issue?.message ?? '', /导荷/)
})

test('behavior：load-only 的截面不要求 params.thickness，结构板仍要求', () => {
  // 同一个只被板引用的截面：虚面能通过，结构板必须补壳厚。
  const loadOnly = validateProjectDocument(
    docWithSlab({ behavior: 'load-only' }, { params: {} }),
    baseRegistries(),
  )
  assert.equal(
    codes(loadOnly.issues).includes('section-thickness-missing'),
    false,
    'load-only 不派生壳，壳厚无意义',
  )
  assert.equal(
    codes(loadOnly.issues).includes('section-params-missing'),
    false,
    '只被板/墙引用的截面本来就不要求形状 b/h',
  )
  assert.equal(loadOnly.ok, true)

  const structural = validateProjectDocument(
    docWithSlab({ behavior: 'structural' }, { params: {} }),
    baseRegistries(),
  )
  const issue = structural.issues.find(
    (candidate) => candidate.code === 'section-thickness-missing',
  )
  assert.equal(issue?.severity, 'error', '显式 structural 与省略 behavior 同口径')
  assert.match(issue?.message ?? '', /load-only/)
})

test('behavior：同一截面同时被结构板与虚面引用时仍要求壳厚（结构板的需求）', () => {
  const base = baseDocument()
  const doc = imported({
    nextId: 5,
    sections: [
      ...base.sections,
      { id: 3, name: '板 t=200', shape: 'rect', params: { thickness: 0.2 } },
      { id: 4, name: '虚面（同截面）', shape: 'rect', params: {} },
    ],
    members: [
      ...base.members,
      {
        id: 3,
        kind: 'slab',
        behavior: 'structural',
        sectionId: 4,
        materialId: 1,
        points: [[0, 0, 0], [6, 4, 0]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
      },
      {
        id: 4,
        kind: 'slab',
        behavior: 'load-only',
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
  assert.equal(issue?.severity, 'error', '截面被 structural 板引用，壳厚仍是必需项')
})

test('behavior：load-only 虚面不要求 materialId（不派生单元、不自重），结构板仍要求', () => {
  // baseDocument 的恒载样式 selfWeightMultiplier=1，缺 materialId 对结构构件是
  // error（自重会变成 0）；虚面不产生自重，不应被这条口径误伤。
  const loadOnly = validateProjectDocument(
    docWithSlab({ behavior: 'load-only', materialId: undefined }),
    baseRegistries(),
  )
  assert.equal(
    codes(loadOnly.issues).includes('member-material-missing'),
    false,
    '虚面没有 E / 密度需求，不该要求 materialId',
  )
  assert.equal(loadOnly.ok, true)

  const structural = validateProjectDocument(
    docWithSlab({ materialId: undefined }),
    baseRegistries(),
  )
  const issue = structural.issues.find(
    (candidate) => candidate.code === 'member-material-missing',
  )
  assert.equal(issue?.severity, 'error', '结构板缺 materialId 仍会取不到 E / 密度')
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
    sections: [
      ...base.sections,
      { id: 3, name: 'KL-2 300×300', shape: 'rect', params: { b: 0.3, h: 0.3 } },
    ],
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
  const missing = dangling.issues.find((candidate) => candidate.code === 'section-missing')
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

/* ───────────────── 文档层时程分析：timeHistory + timeSeries ───────────────── */

/** 时程文档：默认给一组合法积分参数，并只留一条带 timeSeries 的工况。 */
function timeHistoryDocument(patch: {
  readonly settings?: Record<string, unknown> | undefined
  readonly loadCases?: unknown
  readonly analysisType?: string
} = {}): ProjectDocument {
  const base = baseDocument()
  return imported({
    loadCases:
      patch.loadCases ??
      [
        {
          id: 1,
          name: '时程',
          patterns: [],
          timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -10000 }],
        },
      ],
    // 时程分析不按组合叠加，组合清空以免引用被删掉的工况。
    loadCombinations: [],
    analysisConfig: {
      ...base.analysisConfig,
      type: patch.analysisType ?? 'time-history',
      ...(patch.settings === undefined ? { timeHistory: { dt: 0.01, steps: 100 } } : patch.settings === null ? {} : { timeHistory: patch.settings }),
    },
  })
}

test('时程文档：timeHistory 参数 + 一条带 timeSeries 的工况 → 无问题', () => {
  const report = validateProjectDocument(timeHistoryDocument(), baseRegistries())
  assert.deepEqual(report.issues, [], '时程文档的最小合法形态不应报问题')
  assert.equal(report.ok, true)
})

test('时程文档：缺 timeHistory 积分参数 → error（不替你猜默认值）', () => {
  const report = validateProjectDocument(
    timeHistoryDocument({ settings: null }),
    baseRegistries(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-time-history-missing')
  assert.equal(issue?.severity, 'error')
  assert.ok(issue?.message.includes('dt'), '文案要说明缺的是哪组参数')
  assert.equal(report.ok, false)
})

test('时程文档：dt 必须 > 0、steps 必须是正整数', () => {
  for (const settings of [
    { dt: 0, steps: 100 },
    { dt: -0.01, steps: 100 },
    { dt: Number.NaN, steps: 100 },
    { dt: 0.01, steps: 0 },
    { dt: 0.01, steps: 2.5 },
    { dt: 0.01, steps: -1 },
  ]) {
    const report = validateProjectDocument(
      timeHistoryDocument({ settings }),
      baseRegistries(),
    )
    assert.equal(report.ok, false, `settings=${JSON.stringify(settings)} 必须报 error`)
    assert.ok(
      codes(report.issues).some((code) => code.startsWith('analysis-time-history-')),
      `settings=${JSON.stringify(settings)} 要给出时程参数问题码`,
    )
  }
})

test('时程文档：没有任何工况带 timeSeries → error（时程分析需要时间序列荷载）', () => {
  const report = validateProjectDocument(
    timeHistoryDocument({
      loadCases: [{ name: '静力', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
    }),
    baseRegistries(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'time-history-without-timeseries')
  assert.equal(issue?.severity, 'error')
  assert.ok(issue?.message.includes('时间序列荷载'), '文案要说明时程分析需要时间序列荷载')
  assert.equal(report.ok, false)
})

test('时程工况：patterns 为空但给了 timeSeries → 合法（不报 case-patterns-empty）', () => {
  const report = validateProjectDocument(timeHistoryDocument(), baseRegistries())
  assert.ok(
    !codes(report.issues).includes('case-patterns-empty'),
    '时程工况用 timeSeries 表达外载时，patterns 允许为空',
  )
})

test('非时程类型给了 timeHistory / timeSeries → warning（无意义，不阻断）', () => {
  const unusedSettings = validateProjectDocument(
    timeHistoryDocument({ analysisType: 'linear' }),
    baseRegistries(),
  )
  const settingsIssue = unusedSettings.issues.find(
    (candidate) => candidate.code === 'analysis-time-history-unused',
  )
  assert.equal(settingsIssue?.severity, 'warning', '参数不生效要提示，但不阻止打开')
  const seriesIssue = unusedSettings.issues.find(
    (candidate) => candidate.code === 'loadcase-timeseries-unused',
  )
  assert.equal(seriesIssue?.severity, 'warning', '非时程类型下 timeSeries 不会施加，只 warning')
  assert.ok(
    !codes(unusedSettings.issues).includes('case-patterns-empty'),
    '有 timeSeries 时 patterns 为空仍合法',
  )
})

test('时程工况同时给了 patterns 与 timeSeries → warning（静态荷载会被忽略）', () => {
  const report = validateProjectDocument(
    timeHistoryDocument({
      loadCases: [
        {
          id: 1,
          name: '时程 + 静力',
          patterns: [{ patternId: 1, factor: 1 }],
          timeSeries: [{ node: 2, dof: 2, kind: 'const', a: -10000 }],
        },
      ],
    }),
    baseRegistries(),
  )
  const issue = report.issues.find(
    (candidate) => candidate.code === 'loadcase-patterns-in-time-history',
  )
  assert.equal(issue?.severity, 'warning', '静态部分被忽略必须说清，但结果仍可解释')
  assert.ok(issue?.message.includes('忽略'))
})

test('时间序列荷载：每种非法字段都有可操作的问题码，且不抛异常', () => {
  const cases: { label: string; entry: unknown; code: string }[] = [
    { label: 'node 非正整数', entry: { node: 0, dof: 2, kind: 'const', a: 1 }, code: 'timeseries-node-invalid' },
    { label: 'dof 越界', entry: { node: 2, dof: 6, kind: 'const', a: 1 }, code: 'timeseries-dof-invalid' },
    { label: '未知 kind', entry: { node: 2, dof: 2, kind: 'impulse', a: 1 }, code: 'timeseries-kind-invalid' },
    { label: 'a 为 NaN', entry: { node: 2, dof: 2, kind: 'const', a: Number.NaN }, code: 'timeseries-a-invalid' },
    {
      label: 'trig 周期非正',
      entry: { node: 2, dof: 2, kind: 'trig', a: 1, b: 0 },
      code: 'timeseries-period-invalid',
    },
    {
      label: 'linear 斜率非有限',
      entry: { node: 2, dof: 2, kind: 'linear', a: 1, b: Number.POSITIVE_INFINITY },
      code: 'timeseries-slope-invalid',
    },
    {
      label: '相位非有限',
      entry: { node: 2, dof: 2, kind: 'trig', a: 1, b: 1, c: Number.NaN },
      code: 'timeseries-phase-invalid',
    },
    { label: '条目是标量', entry: 42, code: 'document-malformed' },
  ]
  for (const item of cases) {
    const report = validateProjectDocument(
      timeHistoryDocument({
        loadCases: [{ id: 1, name: '时程', patterns: [], timeSeries: [item.entry] }],
      }),
      baseRegistries(),
    )
    assert.equal(report.ok, false, `${item.label}：必须报 error`)
    assert.ok(
      codes(report.issues).includes(item.code),
      `${item.label}：应报 ${item.code}，实际 ${codes(report.issues).join(', ')}`,
    )
  }

  // timeSeries 不是数组：报 document-malformed，不抛异常。
  const notArray = validateProjectDocument(
    timeHistoryDocument({
      loadCases: [{ id: 1, name: '时程', patterns: [], timeSeries: { node: 2 } }],
    }),
    baseRegistries(),
  )
  assert.ok(codes(notArray.issues).includes('document-malformed'))
})

/* ────────────────────── P-Δ（p-delta）文档设置 ────────────────────── */

/** 把 baseDocument 切成 p-delta，并按需挂 pDelta 参数（可传坏值模拟磁盘数据）。 */
function pDeltaDocument(patch: {
  readonly settings?: unknown
  readonly analysisType?: string
} = {}): ProjectDocument {
  const base = baseDocument()
  return imported({
    analysisConfig: {
      ...base.analysisConfig,
      type: patch.analysisType ?? 'p-delta',
      ...(patch.settings === undefined ? {} : { pDelta: patch.settings }),
    },
  })
}

test('P-Δ 文档：type=p-delta 不再报"未实现"，缺省参数合法', () => {
  // 内核 solvePDelta 已具备入口；文档校验不能继续把一个能算的类型判成不可用。
  const report = validateProjectDocument(pDeltaDocument(), baseRegistries())
  assert.ok(
    !codes(report.issues).includes('analysis-type-unknown'),
    `p-delta 是已知类型：${codes(report.issues).join(', ')}`,
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('P-Δ 文档：maxIter / tolerance 非法各报 error（4 类坏值）', () => {
  for (const settings of [
    { maxIter: 0 },
    { maxIter: 2.5 },
    { tolerance: 0 },
    { tolerance: Number.NaN },
    { tolerance: Number.POSITIVE_INFINITY },
  ]) {
    const report = validateProjectDocument(
      pDeltaDocument({ settings }),
      baseRegistries(),
    )
    assert.equal(report.ok, false, `settings=${JSON.stringify(settings)} 必须报 error`)
    assert.ok(
      codes(report.issues).some((code) => code.startsWith('analysis-pdelta-')),
      `settings=${JSON.stringify(settings)} 要给出 P-Δ 参数问题码：${codes(report.issues).join(', ')}`,
    )
  }
})

test('P-Δ 文档：pDelta 不是对象 → error（不抛异常，报问题并继续）', () => {
  const report = validateProjectDocument(pDeltaDocument({ settings: 42 }), baseRegistries())
  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-pdelta-invalid')
  assert.equal(issue?.severity, 'error')
})

test('非 p-delta 类型给了 pDelta → warning（参数无作用，但文档仍能打开与求解）', () => {
  const report = validateProjectDocument(
    pDeltaDocument({ settings: { maxIter: 30 }, analysisType: 'linear' }),
    baseRegistries(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-pdelta-unused')
  assert.equal(issue?.severity, 'warning')
  assert.equal(report.ok, true, '参数无作用只是提示，不阻断')
})

/* ────────────────────── 反应谱（response-spectrum）文档设置 ────────────────────── */

/** 一条合法的加速度谱（linear，两点）。 */
function spectrumSpec(): Record<string, unknown> {
  return {
    points: [
      { period: 0.1, value: 2 },
      { period: 2, value: 0.5 },
    ],
    interpolation: 'linear',
    kind: 'acceleration',
  }
}

/** 把 baseDocument 切成 response-spectrum，并按需挂 responseSpectrum（可传坏值）。 */
function responseSpectrumDocument(settings?: unknown): ProjectDocument {
  const base = baseDocument()
  return imported({
    analysisConfig: {
      ...base.analysisConfig,
      type: 'response-spectrum',
      ...(settings === undefined ? {} : { responseSpectrum: settings }),
    },
  })
}

/** 合法的组合设置（X 向 SRSS）。 */
function spectrumSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    method: 'SRSS',
    directions: [{ dir: 0, spectrum: spectrumSpec() }],
    ...overrides,
  }
}

test('反应谱文档：合法设置通过，type=response-spectrum 是已知类型', () => {
  const report = validateProjectDocument(
    responseSpectrumDocument(spectrumSettings()),
    baseRegistries(),
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
  assert.ok(!codes(report.issues).includes('analysis-type-unknown'))
})

test('反应谱文档：缺 responseSpectrum → error（谱是必填输入）', () => {
  const report = validateProjectDocument(responseSpectrumDocument(), baseRegistries())
  assert.equal(report.ok, false)
  const issue = report.issues.find(
    (candidate) => candidate.code === 'analysis-response-spectrum-missing',
  )
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /不内置任何规范谱/)
})

test('反应谱文档：坏谱数据各报 error，且校验器不抛异常', () => {
  const cases: readonly { readonly label: string; readonly settings: unknown; readonly code: string }[] = [
    { label: 'settings 不是对象', settings: 'SRSS', code: 'analysis-response-spectrum-invalid' },
    { label: 'method 未知', settings: spectrumSettings({ method: 'X' }), code: 'analysis-response-spectrum-method-invalid' },
    { label: 'directions 非数组', settings: spectrumSettings({ directions: 'X' }), code: 'analysis-response-spectrum-directions-invalid' },
    { label: 'directions 空', settings: spectrumSettings({ directions: [] }), code: 'analysis-response-spectrum-directions-empty' },
    {
      label: 'dir 重复',
      settings: spectrumSettings({
        directions: [
          { dir: 0, spectrum: spectrumSpec() },
          { dir: 0, spectrum: spectrumSpec() },
        ],
      }),
      code: 'analysis-response-spectrum-dir-duplicate',
    },
    {
      label: '周期乱序',
      settings: spectrumSettings({
        directions: [
          {
            dir: 0,
            spectrum: {
              points: [
                { period: 2, value: 1 },
                { period: 0.5, value: 2 },
              ],
              interpolation: 'linear',
              kind: 'acceleration',
            },
          },
        ],
      }),
      code: 'analysis-response-spectrum-period-order',
    },
    {
      label: 'log-log 下 0 周期',
      settings: spectrumSettings({
        directions: [
          {
            dir: 0,
            spectrum: {
              points: [
                { period: 0, value: 1 },
                { period: 1, value: 2 },
              ],
              interpolation: 'log-log',
              kind: 'acceleration',
            },
          },
        ],
      }),
      code: 'analysis-response-spectrum-log-log-period',
    },
    {
      label: '谱值为负',
      settings: spectrumSettings({
        directions: [{ dir: 0, spectrum: { points: [{ period: 1, value: -1 }], kind: 'acceleration' } }],
      }),
      code: 'analysis-response-spectrum-value-invalid',
    },
    {
      label: 'maxModes 非法',
      settings: spectrumSettings({ maxModes: 0 }),
      code: 'analysis-response-spectrum-max-modes-invalid',
    },
    {
      label: 'targetMassRatio 越界',
      settings: spectrumSettings({ targetMassRatio: 2 }),
      code: 'analysis-response-spectrum-target-invalid',
    },
  ]
  for (const { label, settings, code } of cases) {
    const report = validateProjectDocument(responseSpectrumDocument(settings), baseRegistries())
    assert.equal(report.ok, false, `${label} 不应通过`)
    assert.ok(codes(report.issues).includes(code), `${label}: ${codes(report.issues).join(', ')}`)
  }
})

test('反应谱文档：非反应谱类型给了 responseSpectrum → warning（文档仍能打开）', () => {
  const base = baseDocument()
  const report = validateProjectDocument(
    imported({
      analysisConfig: {
        ...base.analysisConfig,
        type: 'linear',
        responseSpectrum: spectrumSettings(),
      },
    }),
    baseRegistries(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-response-spectrum-unused')
  assert.equal(issue?.severity, 'warning')
  assert.equal(report.ok, true)
})


/* ────────────────────── 弧长法（arc-length）文档设置 ────────────────────── */

/** 把 baseDocument 切成 arc-length，并按需挂 arcLength 参数 / 构件补丁（可传坏值）。 */
function arcLengthDocument(
  patch: {
    readonly settings?: unknown
    readonly analysisType?: string
    readonly memberPatch?: Record<string, unknown>
  } = {},
): ProjectDocument {
  const base = baseDocument()
  return imported({
    ...(patch.memberPatch === undefined
      ? {}
      : {
          members: [
            { ...first(base.members), ...patch.memberPatch },
            ...base.members.slice(1),
          ],
        }),
    analysisConfig: {
      ...base.analysisConfig,
      type: patch.analysisType ?? 'arc-length',
      ...(patch.settings === undefined ? {} : { arcLength: patch.settings }),
    },
  })
}

test('弧长法文档：type=arc-length 是已知类型，缺省参数合法', () => {
  const report = validateProjectDocument(arcLengthDocument(), baseRegistries())
  assert.ok(
    !codes(report.issues).includes('analysis-type-unknown'),
    `arc-length 是已知类型：${codes(report.issues).join(', ')}`,
  )
  assert.equal(report.ok, true, JSON.stringify(report.issues))
})

test('弧长法文档：maxSteps / maxIter / tolerance / psi 非法各报 error（内核会静默退回缺省）', () => {
  for (const settings of [
    { maxSteps: 0 },
    { maxSteps: 2.5 },
    { maxIter: 0 },
    { tolerance: 0 },
    { tolerance: Number.NaN },
    // psi 是首步载荷因子：0 / 负数 / 非有限在内核里都会被当成"未指定 → 0.1"，
    // 静默替换用户写下的配置，所以文档层必须报 error。
    { psi: 0 },
    { psi: -0.1 },
    { psi: Number.NaN },
    { psi: Number.POSITIVE_INFINITY },
  ]) {
    const report = validateProjectDocument(arcLengthDocument({ settings }), baseRegistries())
    assert.equal(report.ok, false, `settings=${JSON.stringify(settings)} 必须报 error`)
    assert.ok(
      codes(report.issues).some((code) => code.startsWith('analysis-arc-length-')),
      `settings=${JSON.stringify(settings)} 要给出弧长法参数问题码：${codes(report.issues).join(', ')}`,
    )
  }
})

test('弧长法文档：arcLength 不是对象 → error（不抛异常，报问题并继续）', () => {
  const report = validateProjectDocument(arcLengthDocument({ settings: 42 }), baseRegistries())
  assert.equal(report.ok, false)
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-arc-length-invalid')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /maxSteps/)
})

test('非 arc-length 类型给了 arcLength → warning（参数无作用，但文档仍能打开与求解）', () => {
  const report = validateProjectDocument(
    arcLengthDocument({ settings: { maxSteps: 150 }, analysisType: 'linear' }),
    baseRegistries(),
  )
  const issue = report.issues.find((candidate) => candidate.code === 'analysis-arc-length-unused')
  assert.equal(issue?.severity, 'warning')
  assert.equal(report.ok, true, '参数无作用只是提示，不阻断')
})

test('弧长法文档：beta≠0 → error（共旋单元没有 Iyz 耦合）；文案写明是弧长法', () => {
  const issues = issuesOf(arcLengthDocument({ memberPatch: { beta: 0.2 } }))
  const issue = issues.find((candidate) => candidate.code === 'member-beta-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /弧长法分析（arc-length）/)
})

test('弧长法文档：非零 offsets → error（共旋单元没有刚臂偏移）；文案写明是弧长法', () => {
  const issues = issuesOf(
    arcLengthDocument({ memberPatch: { offsets: { j: [0, 0, 0.2] } } }),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-offsets-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.match(issue?.message ?? '', /弧长法分析（arc-length）/)
})

test('弧长法文档：plasticHinge → warning（该分析类型不会用塑性铰，不阻断打开）', () => {
  const issues = issuesOf(
    docWithPlasticHinge(VALID_PLASTIC_HINGE, 'arc-length'),
  )
  const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-unused')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /不会用塑性铰/)
  assert.match(issue?.message ?? '', /arc-length/)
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

test('截面朝向：beta 用在板/墙上 → error（member-beta-on-shell），提示改用 corners', () => {
  for (const beta of [0.2, 0]) {
    const issues = issuesOf(docWithSlab({ beta }))
    const issue = issues.find((candidate) => candidate.code === 'member-beta-on-shell')
    assert.equal(issue?.severity, 'error', `beta=${beta} 用在板上必须报 error`)
    assert.equal(issue?.subject, 3)
    assert.match(issue?.message ?? '', /corners/)
    assert.match(issue?.message ?? '', /板 \/ 墙/)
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

test('端部刚臂：offsets 用在板/墙上 → error（member-offsets-on-shell）', () => {
  const issues = issuesOf(docWithSlab({ offsets: { i: [0.1, 0, 0] } }))
  const issue = issues.find((candidate) => candidate.code === 'member-offsets-on-shell')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /没有.*刚臂|刚臂/)
})

test('端部刚臂：非零 offsets + 几何非线性 → error（共旋单元不支持刚臂）', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, offsets: { i: [0.25, 0, 0] } } : member,
    ),
    analysisConfig: { ...base.analysisConfig, type: 'nonlinear-static' },
  })
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'member-offsets-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /偏移点建节点/)
})

test('端部刚臂：零 offsets + 几何非线性不报错（没有刚臂就不触犯内核限制）', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, offsets: { i: [0, 0, 0], j: [0, 0, 0] } } : member,
    ),
    analysisConfig: { ...base.analysisConfig, type: 'nonlinear-static' },
  })
  assert.equal(codeCount(doc, 'member-offsets-nonlinear'), 0)
})

test('截面朝向：非零 beta + 几何非线性 → error（共旋单元没有 Iyz 耦合）', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, beta: 0.2 } : member,
    ),
    analysisConfig: { ...base.analysisConfig, type: 'nonlinear-static' },
  })
  const issue = issuesOf(doc).find((candidate) => candidate.code === 'member-beta-nonlinear')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /Iyz/)
  assert.match(issue?.message ?? '', /linear/)
})

test('截面朝向：beta=0 + 几何非线性不报错（没有转角就没有 Iyz）', () => {
  const base = baseDocument()
  const doc = imported({
    members: base.members.map((member) => (member.id === 1 ? { ...member, beta: 0 } : member)),
    analysisConfig: { ...base.analysisConfig, type: 'nonlinear-static' },
  })
  assert.equal(codeCount(doc, 'member-beta-nonlinear'), 0)
})

test('截面朝向：beta 与 principalAngle 允许同时出现（派生相加成 sectionAngle）', () => {
  const base = baseDocument()
  const patched = imported({
    sections: [{ ...first(base.sections), principalAngle: 0.1 }, ...base.sections.slice(1)],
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
  return imported({
    members: [
      { ...first(base.members), plasticHinge, ...memberOverrides },
      ...base.members.slice(1),
    ],
    analysisConfig: { ...base.analysisConfig, type: analysisType },
  })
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

test('塑性铰：用在板 / 墙上 → error（member-plastic-hinge-not-applicable）', () => {
  for (const patch of [
    { kind: 'slab' as const },
    { kind: 'wall' as const },
    { kind: 'brace' as const },
    { kind: 'truss' as const },
  ]) {
    const doc = docWithPlasticHinge(
      VALID_PLASTIC_HINGE,
      'nonlinear-static',
      patch,
    )
    const issues = issuesOf(doc)
    const issue = issues.find((candidate) => candidate.code === 'member-plastic-hinge-not-applicable')
    assert.equal(issue?.severity, 'error', `${patch.kind} 上给塑性铰必须报 error`)
    assert.equal(issue?.subject, 1)
    assert.match(issue?.message ?? '', /梁 \/ 柱/)
  }
})

test('塑性铰：linear 分析下只报 warning（被忽略、不阻断打开），nonlinear-static 下不报', () => {
  const linear = issuesOf(docWithPlasticHinge(VALID_PLASTIC_HINGE, 'linear'))
  const unused = linear.find((candidate) => candidate.code === 'member-plastic-hinge-unused')
  assert.equal(unused?.severity, 'warning')
  assert.equal(unused?.subject, 1)
  assert.match(unused?.message ?? '', /nonlinear-static/)

  const nonlinearIssues = issuesOf(docWithPlasticHinge(VALID_PLASTIC_HINGE, 'nonlinear-static'))
  assert.equal(
    nonlinearIssues.filter((candidate) => candidate.code === 'member-plastic-hinge-unused').length,
    0,
    'nonlinear-static 下塑性铰生效，不应报"被忽略"',
  )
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
        id: 3,
        name: '温度组合工况',
        patterns: [
          { patternId: 1, factor: 1 },
          { patternId: 3, factor: 1 },
        ],
      },
    ],
  })

  const issue = validateProjectIssues(doc, baseRegistries()).find(
    (candidate) => candidate.code === 'case-temperature-mixed-with-forces',
  )
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 3)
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
      sections: base.sections.map((section, index) =>
        index === 0
          ? {
              ...section,
              properties: { A: 0.18, Iu: 0.0054, Iv: 0.00135, J: 1e-4, h },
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

/* ─────────────── 分析设置：质量源 / 模态阶数 / 屈曲参考工况 ─────────────── */

test('质量源：dead 合法；非法值报 error；dead+live 报"存着但不生效"warning', () => {
  const doc = baseDocument()
  const withSource = (massSource: unknown): ProjectDocument =>
    imported({
      analysisConfig: { ...doc.analysisConfig, massSource },
    })

  assert.equal(
    issuesOf(withSource('dead')).filter((issue) =>
      issue.code.startsWith('analysis-mass-source'),
    ).length,
    0,
  )

  const invalid = issuesOf(withSource('live-only'))
  const invalidIssue = invalid.find((issue) => issue.code === 'analysis-mass-source-invalid')
  assert.equal(invalidIssue?.severity, 'error')
  assert.equal(invalidIssue?.subject, 'analysisConfig.massSource')
  assert.match(invalidIssue?.message ?? '', /dead/)

  const notApplied = issuesOf(withSource('dead+live'))
  const warning = notApplied.find((issue) => issue.code === 'analysis-mass-source-not-applied')
  assert.equal(warning?.severity, 'warning')
  assert.match(warning?.message ?? '', /不参与派生/)
  assert.match(warning?.message ?? '', /不影响结果/)
  assert.match(warning?.message ?? '', /inputHash/)
})

test('模态设置：合法阶数不报问题；0 / 201 / 小数 / 非数都报 error', () => {
  const doc = baseDocument()
  const withModal = (modal: unknown, type: string = 'modal'): ProjectDocument =>
    imported({
      analysisConfig: { ...doc.analysisConfig, type, modal },
    })

  const ok = issuesOf(withModal({ numModes: 6 }))
  assert.equal(
    ok.filter((issue) => issue.code.startsWith('analysis-modal')).length,
    0,
    'type=modal + numModes=6 不应产生模态设置问题',
  )

  for (const numModes of [0, -1, 1.5, 201, Number.NaN, '6']) {
    const issues = issuesOf(withModal({ numModes }))
    const issue = issues.find((candidate) => candidate.code === 'analysis-modal-num-modes-invalid')
    assert.equal(issue?.severity, 'error', `numModes=${String(numModes)} 必须报 error`)
    assert.equal(issue?.subject, 'analysisConfig.modal.numModes')
    assert.match(issue?.message ?? '', /200/)
  }
})

test('模态设置：缺 numModes / 非对象报 error（不静默按缺省阶数算）', () => {
  const doc = baseDocument()
  const missing = issuesOf(
    imported({ analysisConfig: { ...doc.analysisConfig, type: 'modal', modal: {} } }),
  ).find((issue) => issue.code === 'analysis-modal-num-modes-invalid')
  assert.equal(missing?.severity, 'error')

  const malformed = issuesOf(
    imported({ analysisConfig: { ...doc.analysisConfig, type: 'modal', modal: 'six' } }),
  ).find((issue) => issue.code === 'analysis-modal-not-applied')
  // 非对象时走 document-malformed 分支，不再检查类型是否匹配。
  assert.equal(malformed, undefined)
  const shape = issuesOf(
    imported({ analysisConfig: { ...doc.analysisConfig, type: 'modal', modal: 'six' } }),
  ).find((issue) => issue.code === 'document-malformed')
  assert.match(shape?.message ?? '', /analysisConfig\.modal/)
})

test('模态设置出现在非 modal 类型下：warning（存着但不生效）', () => {
  const doc = baseDocument()
  const issues = issuesOf(
    imported({ analysisConfig: { ...doc.analysisConfig, type: 'linear', modal: { numModes: 6 } } }),
  )
  const issue = issues.find((candidate) => candidate.code === 'analysis-modal-not-applied')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /不生效/)
  // 值本身合法：不因为"没被使用"升级成 error。
  assert.equal(
    issues.filter((candidate) => candidate.code === 'analysis-modal-num-modes-invalid').length,
    0,
  )
})

test('屈曲设置：合法阶数 + 存在的参考工况不报问题；缺 numModes / 非法阶数报 error', () => {
  const doc = baseDocument()
  const withBuckling = (buckling: unknown, type: string = 'buckling'): ProjectDocument =>
    imported({
      analysisConfig: { ...doc.analysisConfig, type, buckling },
    })

  const ok = issuesOf(withBuckling({ numModes: 4, referenceCase: '恒载' }))
  assert.equal(
    ok.filter((issue) => issue.code.startsWith('analysis-buckling') || issue.code === 'buckling-reference-case-missing').length,
    0,
  )

  for (const numModes of [0, 201, Number.NaN]) {
    const issue = issuesOf(withBuckling({ numModes })).find(
      (candidate) => candidate.code === 'analysis-buckling-num-modes-invalid',
    )
    assert.equal(issue?.severity, 'error')
    assert.equal(issue?.subject, 'analysisConfig.buckling.numModes')
  }
})

test('屈曲参考工况不存在：error（不静默取第一条工况）', () => {
  const doc = baseDocument()
  const issues = issuesOf(
    imported({
      analysisConfig: {
        ...doc.analysisConfig,
        type: 'buckling',
        buckling: { numModes: 4, referenceCase: '不存在的工况' },
      },
    }),
  )
  const issue = issues.find((candidate) => candidate.code === 'buckling-reference-case-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 'analysisConfig.buckling.referenceCase')
  assert.match(issue?.message ?? '', /恒载/)
  assert.match(issue?.message ?? '', /临界荷载/)
})

test('屈曲参考工况写空字符串：error（既不是"没指定"也匹配不上任何工况）', () => {
  const doc = baseDocument()
  const issue = issuesOf(
    imported({
      analysisConfig: {
        ...doc.analysisConfig,
        type: 'buckling',
        buckling: { numModes: 4, referenceCase: '' },
      },
    }),
  ).find((candidate) => candidate.code === 'analysis-buckling-reference-case-invalid')
  assert.equal(issue?.severity, 'error')
})

test('屈曲设置出现在非 buckling 类型下：warning（存着但不生效）', () => {
  const doc = baseDocument()
  const issues = issuesOf(
    imported({
      analysisConfig: {
        ...doc.analysisConfig,
        type: 'linear',
        buckling: { numModes: 4, referenceCase: '恒载' },
      },
    }),
  )
  const issue = issues.find((candidate) => candidate.code === 'analysis-buckling-not-applied')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /不生效/)
})
