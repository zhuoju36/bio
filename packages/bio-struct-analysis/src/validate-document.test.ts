import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@zhuoju36/bio-core'

import type { ValueSpec } from '@zhuoju36/bio-core'

import { CONVENTIONS, FORMAT_VERSION, allocateEntityId } from './document.ts'
import type {
  DocumentLoadCase,
  DocumentMember,
  Group,
  MaterialDef,
  ProjectDocument,
  Support,
} from './document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type { DocumentIssue, DocumentRegistries } from './validate-document.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000001')

/**
 * 一份自洽的最小文档：门式刚架（梁 + 柱），一根梁上有线荷载，一点荷载，
 * 一个基本组合，一个楼层分组，一个固定支座。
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
        fixed: 0b111,
      },
    ],
    loadCases: [
      {
        id: 1,
        name: '恒载',
        kind: 'dead',
        gravity: 1,
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
      },
      {
        id: 2,
        name: '活载',
        kind: 'live',
        // 锚在梁的 j 端；派生时与共享该端点的构件合并到同一结点。
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } }],
      },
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
      type: 'linear',
      discretization: { segmentsPerMember: 2 },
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
function libraryMaterial(id: number, entryId: string, E: number): MaterialDef {
  return {
    id,
    name: entryId,
    kind: 'concrete',
    E,
    nu: 0.2,
    density: 2500,
    origin: { kind: 'library', libraryId: 'gb-basic', libraryVersion: '2024-11', entryId },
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

test('自洽的文档返回空问题清单', () => {
  assert.deepEqual(validateProjectDocument(baseDocument(), baseRegistries()), [])
})

test('不支持的格式版本被显式拒绝，且不再解释其余字段', () => {
  const doc = imported({
    formatVersion: 2,
    // 若继续解释，下面这条悬空引用会再报一条；早退意味着它不该出现。
    members: [{ id: 1, kind: 'beam', points: [[0, 0, 0], [1, 0, 0]], sectionId: 99 }],
  })
  const issues = validateProjectDocument(doc, baseRegistries())

  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.code, 'format-version-unsupported')
  assert.equal(issues[0]?.severity, 'error')
  assert.match(issues[0]?.message ?? '', /不受支持/)
})

test('单位制不是 SI 被拒绝（数值会差若干个数量级）', () => {
  const issues = validateProjectDocument(imported({ units: 'mm' }), baseRegistries())

  assert.deepEqual(codes(issues), ['units-unsupported'])
  assert.equal(issues[0]?.severity, 'error')
})

test('约定版本不一致只报 warning，不阻止打开', () => {
  const issues = validateProjectDocument(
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
    loadCases: [...doc.loadCases, { ...first(doc.loadCases) }],
    loadCombinations: [...doc.loadCombinations, { ...first(doc.loadCombinations) }],
  }
  const found = new Set(codes(validateProjectDocument(bad, baseRegistries())))

  for (const code of [
    'member-duplicate',
    'section-duplicate',
    'material-duplicate',
    'group-duplicate',
    'support-duplicate',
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
  const issues = validateProjectDocument(bad, baseRegistries())

  const sectionIssue = issues.find((issue) => issue.code === 'section-missing')
  assert.equal(sectionIssue?.subject, 1)
  assert.match(sectionIssue?.message ?? '', /99/)
  const materialIssue = issues.find((issue) => issue.code === 'material-missing')
  assert.equal(materialIssue?.subject, 1)
  assert.match(materialIssue?.message ?? '', /88/)
})

test('支座锚定不存在的构件被检出', () => {
  const doc = baseDocument()
  const bad: Support = {
    ...first(doc.supports),
    target: { kind: 'member-end', member: 99, end: 'i' },
  }
  const issues = validateProjectDocument({ ...doc, supports: [bad] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'support-member-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('同一构件端点声明两个支座报冲突，不静默取其一', () => {
  const doc = baseDocument()
  const firstSupport = first(doc.supports)
  const second: Support = { id: 3, target: firstSupport.target, preset: 'pinned' }
  const issues = validateProjectDocument(
    { ...doc, nextId: 4, supports: [firstSupport, second] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'support-target-duplicate')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 3)
  assert.match(issue?.message ?? '', /冲突/)
})

test('支座固定掩码超出 6 位范围被检出', () => {
  const doc = baseDocument()
  const bad: Support = { ...first(doc.supports), fixed: 0b1000000 }
  const issues = validateProjectDocument({ ...doc, supports: [bad] }, baseRegistries())

  assert.ok(codes(issues).includes('support-mask-out-of-range'))
})

test('弹性支座没给弹簧刚度被检出', () => {
  const doc = baseDocument()
  const bad: Support = { id: 1, target: first(doc.supports).target, preset: 'spring' }
  const issues = validateProjectDocument({ ...doc, supports: [bad] }, baseRegistries())

  assert.ok(codes(issues).includes('support-springs-missing'))
})

test('荷载引用不存在的构件被检出（subject 指向工况）', () => {
  const doc = baseDocument()
  const badCase: DocumentLoadCase = {
    ...first(doc.loadCases),
    loads: [{ kind: 'line', member: 99, direction: 'global-Z', q: -1 }],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [badCase, ...doc.loadCases.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-member-missing')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /99/)
})

test('同一工况里共享结点上的多处结点荷载被检出（给出合力与端点）', () => {
  const doc = baseDocument()
  // 构件 1 的 i 端与构件 2 的 i 端都在 [0,0,0]：按容差合并后是同一物理结点。
  const live: DocumentLoadCase = {
    id: 2,
    name: '活载',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'i', components: { fy: -20000 } },
      { kind: 'nodal', member: 2, end: 'i', components: { fy: -10000 } },
    ],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [first(doc.loadCases), live] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'nodal-load-conflict')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /\(构件 1, i 端\)/)
  assert.match(issue?.message ?? '', /\(构件 2, i 端\)/)
  assert.match(issue?.message ?? '', /合力/)
  assert.match(issue?.message ?? '', /-30000/)
})

test('同一构件端点的重复声明同样报冲突', () => {
  const doc = baseDocument()
  const live: DocumentLoadCase = {
    id: 2,
    name: '活载',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } },
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -10000 } },
    ],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [first(doc.loadCases), live] },
    baseRegistries(),
  )

  assert.ok(codes(issues).includes('nodal-load-conflict'))
})

test('不同工况在同一结点声明结点荷载不算冲突', () => {
  const doc = baseDocument()
  const deadCase = first(doc.loadCases)
  const dead: DocumentLoadCase = {
    ...deadCase,
    loads: [...deadCase.loads, { kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [dead, ...doc.loadCases.slice(1)] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'nodal-load-conflict'), false)
})

test('落在不同物理结点的结点荷载不报冲突', () => {
  const doc = baseDocument()
  const live: DocumentLoadCase = {
    id: 2,
    name: '活载',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1, end: 'j', components: { fy: -20000 } },
      { kind: 'nodal', member: 2, end: 'j', components: { fz: -10000 } },
    ],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [first(doc.loadCases), live] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'nodal-load-conflict'), false)
})

test('结点荷载引用不存在的构件被检出', () => {
  const doc = baseDocument()
  const live: DocumentLoadCase = {
    id: 2,
    name: '活载',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 99, end: 'i', components: { fy: -1 } }],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [first(doc.loadCases), live] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-member-missing')
  assert.equal(issue?.subject, 2)
  assert.match(issue?.message ?? '', /99/)
})

test('结点荷载锚在没有控制点的构件上被检出', () => {
  const doc = baseDocument()
  const member: DocumentMember = { ...first(doc.members), points: [] }
  const issues = validateProjectDocument(
    { ...doc, members: [member, ...doc.members.slice(1)] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'load-endpoint-missing')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
})

test('六个分量全空或全零的结点荷载被检出', () => {
  const doc = baseDocument()
  const live: DocumentLoadCase = {
    id: 2,
    name: '活载',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: {} }],
  }
  const issues = validateProjectDocument(
    { ...doc, loadCases: [first(doc.loadCases), live] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'nodal-load-empty')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 2)
})

test('启用自重但被引用材料缺 density：error（自重会静默变成 0）', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density
  const issues = validateProjectDocument({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'gravity-without-density')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
  assert.match(issue?.message ?? '', /自重将为 0/)
  assert.match(issue?.message ?? '', /看起来正常/)
})

test('density 非正数也按缺密度处理（内核把 <= 0 当零自重）', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), density: 0 }
  const issues = validateProjectDocument({ ...doc, materials: [material] }, baseRegistries())

  assert.ok(codes(issues).includes('gravity-without-density'))
})

test('没有工况启用自重时不要求 material.density', () => {
  const doc = baseDocument()
  const material = { ...first(doc.materials) }
  delete material.density
  const dead: DocumentLoadCase = { ...first(doc.loadCases), gravity: 0 }
  const issues = validateProjectDocument(
    { ...doc, materials: [material], loadCases: [dead, ...doc.loadCases.slice(1)] },
    baseRegistries(),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'gravity-without-density'), false)
})

test('材料 E 非正被检出（没有 E 的材料无法参与刚度计算）', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), E: 0 }
  const issues = validateProjectDocument({ ...doc, materials: [material] }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'material-E-invalid')
  assert.equal(issue?.severity, 'error')
  assert.equal(issue?.subject, 1)
})

test('材料泊松比越界被检出', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), nu: 0.5 }
  const issues = validateProjectDocument({ ...doc, materials: [material] }, baseRegistries())

  assert.ok(codes(issues).includes('material-poisson-invalid'))
})

test('材料线膨胀系数非正被检出', () => {
  const doc = baseDocument()
  const material: MaterialDef = { ...first(doc.materials), alphaT: 0 }
  const issues = validateProjectDocument({ ...doc, materials: [material] }, baseRegistries())

  assert.ok(codes(issues).includes('material-alphaT-invalid'))
})

test('同一材料库条目、物理量一致时视为复用，不报警', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10),
    libraryMaterial(2, 'C30', 3e10),
  ]
  const issues = validateProjectDocument({ ...doc, materials }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'material-origin-modified'), false)
})

test('同一材料库条目但物理量被手工改过：warning，指出库与条目', () => {
  const doc = baseDocument()
  const materials = [
    libraryMaterial(1, 'C30', 3e10),
    libraryMaterial(2, 'C30', 2.9e10),
  ]
  const issues = validateProjectDocument({ ...doc, materials }, baseRegistries())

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
  const issues = validateProjectDocument({ ...doc, materials }, baseRegistries())

  assert.equal(issues.some((candidate) => candidate.code === 'material-origin-modified'), false)
})

test('组合引用不存在的工况被检出', () => {
  const doc = baseDocument()
  const combination = first(doc.loadCombinations)
  const issues = validateProjectDocument(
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
  const issues = validateProjectDocument(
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
  const issues = validateProjectDocument({ ...doc, groups }, baseRegistries())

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
  const issues = validateProjectDocument({ ...doc, groups }, baseRegistries())

  assert.equal(issues.filter((issue) => issue.code === 'group-parent-cycle').length, 2)
})

test('未注册的分组种类按降级报告：warning、指出要装配哪个插件、不抛错', () => {
  const doc = baseDocument()
  const groups: Group[] = [{ id: 1, kind: 'span', name: '第 1 跨', attributes: {} }]
  const issues = validateProjectDocument(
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
  const issues = validateProjectDocument(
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
  const issues = validateProjectDocument(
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
  const issues = validateProjectDocument(
    { ...doc, groups },
    registriesWithAttributes({ elevation: { type: 'number' } }),
  )

  assert.equal(issues.some((candidate) => candidate.code === 'group-attributes-invalid'), false)
})

test('项目声明了未装配的特化：warning，并说明可只读打开', () => {
  const issues = validateProjectDocument(
    { ...baseDocument(), specializations: ['multistory', 'bridge'] },
    baseRegistries(),
  )

  const issue = issues.find((candidate) => candidate.code === 'specialization-missing')
  assert.equal(issue?.severity, 'warning')
  assert.equal(issue?.subject, 'bridge')
  assert.match(issue?.message ?? '', /只读/)
})

test('nextId 不大于现有最大 id 被检出（下一次分配会撞号）', () => {
  const issues = validateProjectDocument({ ...baseDocument(), nextId: 2 }, baseRegistries())

  const issue = issues.find((candidate) => candidate.code === 'next-id-too-small')
  assert.equal(issue?.severity, 'error')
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

  const issues = validateProjectDocument(edited, baseRegistries())
  assert.deepEqual(issues, [])

  // 删除不回退计数器：下一次分配仍是 3，已删除的 2 永远不再出现。
  assert.equal(edited.nextId, 3)
  assert.deepEqual(allocateEntityId(edited), { id: 3, nextId: 4 })
})

test('id 允许有空洞（删除留下的编号不再发出，计数器只增不减）', () => {
  const issues = validateProjectDocument({ ...baseDocument(), nextId: 10 }, baseRegistries())

  assert.deepEqual(issues, [])
})

test('nextId 不是正整数被检出', () => {
  const issues = validateProjectDocument(imported({ nextId: 0 }), baseRegistries())

  assert.ok(codes(issues).includes('next-id-invalid'))
})

test('离散化段数非法被检出（它直接进入 inputHash）', () => {
  const doc = baseDocument()
  const issues = validateProjectDocument(
    {
      ...doc,
      analysisConfig: { ...doc.analysisConfig, discretization: { segmentsPerMember: 0 } },
    },
    baseRegistries(),
  )

  assert.ok(codes(issues).includes('analysis-segments-invalid'))
})

test('壳目标尺寸非法被检出', () => {
  const doc = baseDocument()
  const issues = validateProjectDocument(
    {
      ...doc,
      analysisConfig: {
        ...doc.analysisConfig,
        discretization: { segmentsPerMember: 2, shellTargetSize: 0 },
      },
    },
    baseRegistries(),
  )

  assert.ok(codes(issues).includes('analysis-shell-size-invalid'))
})

test('将来才有的支座目标种类按未知报告，不按 member-end 解释', () => {
  const doc = imported({
    supports: [{ id: 1, target: { kind: 'joint', joint: 9 }, preset: 'pinned' }],
  })
  const issues = validateProjectDocument(doc, baseRegistries())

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
    loadCases: [],
    loadCombinations: [],
  }

  assert.deepEqual(validateProjectDocument(doc, baseRegistries()), [])
})

test('多个问题一次性全部返回，而不是只报第一个', () => {
  const doc = baseDocument()
  const bad: ProjectDocument = {
    ...doc,
    conventions: 'bio/v0',
    members: [{ ...first(doc.members), sectionId: 99 }, ...doc.members.slice(1)],
    groups: [{ id: 1, kind: 'span', name: '第 1 跨', attributes: {} }],
  }
  const found = new Set(codes(validateProjectDocument(bad, baseRegistries())))

  assert.ok(found.has('conventions-mismatch'))
  assert.ok(found.has('section-missing'))
  assert.ok(found.has('group-kind-unknown'))
})
