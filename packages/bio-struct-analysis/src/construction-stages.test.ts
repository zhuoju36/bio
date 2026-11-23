/**
 * 施工阶段（ADR-0022 T1）：文档契约、迁移、校验与阶段哈希。
 *
 * 这里只测**文档层 + 哈希**，不接求解器、不派生（派生在
 * `bio-struct-model` 的 `derive.test.ts`）。每个用例对应 ADR-0022 的一条决策：
 *
 *  - §一：阶段是文档里的施工计划，`documentStages` 缺省 = 一次性分析；
 *  - §五：阶段引用样式、阶段结果不进组合、阶段哈希与一次性哈希分开；
 *  - §七：v1 的校验规则与"显式拒绝"清单；
 *  - §九 T1：`FORMAT_VERSION` 升 3 与 v2 → v3 迁移。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@zhuoju36/bio-core'

import {
  ANALYSIS_TYPES,
  CONVENTIONS,
  FORMAT_VERSION,
  hashAnalysisModel,
  hashStagedAnalysis,
  migrateDocumentV1ToV2,
  migrateDocumentV2ToV3,
  validateProjectDocument,
} from './index.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import type {
  AnalysisConfig,
  AnalysisModel,
  DocumentStage,
  LoadPattern,
  ProjectDocument,
  SectionDef,
  MaterialDef,
} from './index.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const SECTION: SectionDef = {
  id: 4,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const WALL_SECTION: SectionDef = {
  id: 5,
  name: '墙 200',
  shape: 'rect',
  params: { b: 0.2, h: 0.2, thickness: 0.2 },
}

const C30: MaterialDef = {
  id: 6,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  density: 2500,
}

const LINEAR_CONFIG: AnalysisConfig = {
  type: 'linear',
  discretization: { segmentsPerMember: 1 },
  assumptions: {
    rigidDiaphragm: false,
    planeSection: true,
    slabInplaneStiffness: true,
  },
}

function members(): ProjectDocument['members'] {
  return [
    { id: 1, kind: 'beam', sectionId: 4, materialId: 6, points: [[0, 0, 0], [3, 0, 0]] },
    { id: 2, kind: 'beam', sectionId: 4, materialId: 6, points: [[3, 0, 0], [6, 0, 0]] },
    { id: 3, kind: 'beam', sectionId: 4, materialId: 6, points: [[6, 0, 0], [9, 0, 0]] },
  ]
}

function patterns(): readonly LoadPattern[] {
  return [
    { id: 20, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
    {
      id: 21,
      name: '施工荷载',
      kind: 'live',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }],
    },
  ]
}

/** 合法的三段悬臂文档；测试按需覆盖单个字段。 */
function baseDocument(): ProjectDocument {
  const doc: ProjectDocument = {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '三段悬臂',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: members(),
    sections: [SECTION],
    materials: [C30],
    groups: [],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    patterns: patterns(),
    loadCases: [{ name: '使用阶段', type: 'linear-static', loads: [{ pattern: '自重' }, { pattern: '施工荷载' }], spec: { type: 'linear-static' } }],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { '使用阶段': 1.2 } },
    ],
    analysisConfig: LINEAR_CONFIG,
  }
  return doc
}

/** 三个阶段的默认计划：每个阶段激活一段，第 1 阶段引用自重样式。 */
function defaultStages(): readonly DocumentStage[] {
  return [
    { id: 51, name: '第 1 段', activates: [1], loads: [{ patternId: 20 }] },
    { id: 52, name: '第 2 段', activates: [2], loads: [] },
    { id: 53, name: '第 3 段', activates: [3], loads: [] },
  ]
}

function withStages(
  stages: readonly DocumentStage[] | undefined,
): ProjectDocument {
  const doc = baseDocument()
  return stages === undefined ? doc : { ...doc, documentStages: stages }
}

function validate(doc: ProjectDocument): readonly string[] {
  const report = validateProjectDocument(doc, {
    specializations: new StructSpecializationRegistry(),
  })
  return report.issues.map((issue) => issue.code)
}

function requireIssueMessage(doc: ProjectDocument, code: string): string {
  const report = validateProjectDocument(doc, {
    specializations: new StructSpecializationRegistry(),
  })
  const issue = report.issues.find((candidate) => candidate.code === code)
  assert.ok(issue !== undefined, `期望出现 ${code}，实际 ${report.issues.map((i) => i.code).join('、')}`)
  return issue.message
}

/** 在 `baseDocument` 上把 `documentStages` 换成给定值（`as unknown` 用于构造坏数据）。 */
function documentWithStages(raw: unknown): ProjectDocument {
  return { ...baseDocument(), documentStages: raw } as unknown as ProjectDocument
}

/* ─────────────────── 文档契约：缺省 = 一次性分析 ─────────────────── */

test('阶段：documentStages 缺省时校验与改造前完全一致（不出现任何 stage-* 问题）', () => {
  const doc = withStages(undefined)
  assert.equal('documentStages' in doc, false)
  const codes = validate(doc)
  assert.equal(
    codes.some((code) => code.startsWith('stage-')),
    false,
    '没有阶段时不允许冒出阶段相关的问题',
  )
  assert.equal(codes.includes('stage-member-unassigned'), false)
})

test('阶段：documentStages 为空数组等价于不分阶段（ADR-0022 §一）', () => {
  const codes = validate(withStages([]))
  assert.equal(codes.some((code) => code.startsWith('stage-')), false)
})

test('阶段：合法的三段计划没有任何 error，且无 stage-* 问题', () => {
  const report = validateProjectDocument(withStages(defaultStages()), {
    specializations: new StructSpecializationRegistry(),
  })
  assert.equal(report.ok, true, report.issues.map((i) => `${i.code}: ${i.message}`).join('\n'))
  assert.equal(
    report.issues.some((issue) => issue.code.startsWith('stage-')),
    false,
  )
})

/* ─────────────────── 格式版本 v2 → v3 与迁移 ─────────────────── */

test('迁移 v2 → v3：只改版本号，原样保留其它字段、不凭空造 documentStages', () => {
  const v2 = { ...baseDocument(), formatVersion: 2 } as unknown
  const migrated = migrateDocumentV2ToV3(v2)
  assert.equal(migrated.formatVersion, FORMAT_VERSION)
  assert.equal('documentStages' in migrated, false, '阶段是可选字段，迁移不猜一个空数组出来')
  assert.equal(migrated.name, '三段悬臂')
  assert.equal(migrated.patterns.length, 2)
  // 迁移结果仍是合法文档。
  assert.equal(
    validateProjectDocument(migrated, {
      specializations: new StructSpecializationRegistry(),
    }).ok,
    true,
  )
})

test('迁移 v2 → v3：非 v2 文档显式拒绝，说明该走哪个迁移函数', () => {
  assert.throws(() => migrateDocumentV2ToV3(null), /文档根必须是对象/)
  assert.throws(
    () => migrateDocumentV2ToV3({ ...baseDocument(), formatVersion: 1 }),
    /只能迁移 formatVersion=2.*migrateDocumentV1ToV2/,
  )
  assert.throws(
    () => migrateDocumentV2ToV3({ ...baseDocument(), formatVersion: FORMAT_VERSION }),
    /只能迁移 formatVersion=2/,
  )
})

test('迁移 v2 → v3：v2 文档却已带 documentStages 时拒绝（版本号与结构不一致）', () => {
  assert.throws(
    () =>
      migrateDocumentV2ToV3({
        ...baseDocument(),
        formatVersion: 2,
        documentStages: defaultStages(),
      }),
    /formatVersion=2 的文档不应已有 documentStages/,
  )
})

test('迁移 v1 → 当前版本：直接落到 v3，且没有阶段字段', () => {
  // 最小 v1 文档：工况内联 loads / kind / gravity。
  const v1 = {
    formatVersion: 1,
    guid: newGuid(),
    name: 'v1',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 9,
    members: members().slice(0, 1),
    sections: [SECTION],
    materials: [C30],
    groups: [],
    supports: [],
    loadCases: [{ id: 8, name: '恒载', kind: 'dead', gravity: 1, loads: [] }],
    loadCombinations: [],
    analysisConfig: LINEAR_CONFIG,
  }
  const migrated = migrateDocumentV1ToV2(v1)
  assert.equal(migrated.formatVersion, FORMAT_VERSION)
  assert.equal('documentStages' in migrated, false)
})

test('版本门：v2 文档被拒绝，文案指向 migrateDocumentV2ToV3', () => {
  const v2 = { ...baseDocument(), formatVersion: 2 } as unknown as ProjectDocument
  const message = requireIssueMessage(v2, 'format-version-unsupported')
  assert.match(message, /migrateDocumentV2ToV3/)
  assert.match(message, /v2/)
})

/* ─────────────────── 校验：id / name / 阶段空 ─────────────────── */

test('校验：stage-id-duplicate', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 2 ? { ...stage, id: 51 } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-id-duplicate'))
})

test('校验：stage-id-invalid / stage-name-empty', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 1 ? { ...stage, id: 0, name: '' } : stage,
  )
  const codes = validate(withStages(stages))
  assert.ok(codes.includes('stage-id-invalid'))
  assert.ok(codes.includes('stage-name-empty'))
})

test('校验：stage-name-duplicate（结果是按阶段名索引的）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 2 ? { ...stage, name: '第 1 段' } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-name-duplicate'))
})

test('校验：stage-empty-activates（第 1 阶段必须激活至少一根构件）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 0 ? { ...stage, activates: [] } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-empty-activates'))
})

test('校验：stage-empty（后续阶段既不激活也不加载）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 1 ? { ...stage, activates: [], loads: [] } : stage,
  )
  const codes = validate(withStages(stages))
  assert.ok(codes.includes('stage-empty'))
  // 后续阶段允许是纯加载阶段：只加载不激活不报 stage-empty。
  const reloadOnly = defaultStages().map((stage, index) =>
    index === 1 ? { ...stage, activates: [], loads: [{ patternId: 20 }] } : stage,
  )
  assert.equal(validate(withStages(reloadOnly)).includes('stage-empty'), false)
})

/* ─────────────── 校验：构件引用 / 分配完整性 ─────────────── */

test('校验：stage-member-missing（激活不存在的构件）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 2 ? { ...stage, activates: [99] } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-member-missing'))
})

test('校验：stage-member-duplicate（同一构件在两个阶段激活）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 1 ? { ...stage, activates: [1, 2] } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-member-duplicate'))
})

test('校验：stage-member-unassigned（结构构件漏分配）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 2 ? { ...stage, activates: [] } : stage,
  )
  const codes = validate(withStages(stages))
  assert.ok(codes.includes('stage-member-unassigned'))
  // stage-empty 会先挡"既不激活也不加载"，但漏分配的构件仍必须被点名。
  assert.ok(codes.includes('stage-empty'))
})

test('校验：stage-member-not-structural（load-only 虚面不能被激活）', () => {
  const doc = withStages(defaultStages())
  const virtualMember = {
    id: 9,
    kind: 'slab' as const,
    behavior: 'load-only' as const,
    sectionId: 5,
    materialId: 6,
    points: [[0, 0, 0], [3, 0, 3]] as const,
    corners: [[0, 0, 0], [3, 0, 0], [3, 0, 3], [0, 0, 3]] as const,
  }
  const withVirtual = {
    ...doc,
    members: [...doc.members, virtualMember],
    documentStages: [
      { id: 51, name: '第 1 段', activates: [1, 9], loads: [{ patternId: 20 }] },
      { id: 52, name: '第 2 段', activates: [2], loads: [] },
      { id: 53, name: '第 3 段', activates: [3], loads: [] },
    ],
  } as ProjectDocument
  assert.ok(validate(withVirtual).includes('stage-member-not-structural'))
})

/* ─────────────── 校验：荷载样式引用 ─────────────── */

test('校验：stage-pattern-missing（阶段引用悬空样式）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 0 ? { ...stage, loads: [{ patternId: 99 }] } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-pattern-missing'))
})

test('校验：stage-pattern-duplicate（同一阶段重复引用样式）', () => {
  const stages = defaultStages().map((stage, index) =>
    index === 0 ? { ...stage, loads: [{ patternId: 20 }, { patternId: 20, factor: 2 }] } : stage,
  )
  assert.ok(validate(withStages(stages)).includes('stage-pattern-duplicate'))
})

test('校验：stage-pattern-factor-invalid（系数为 0 / NaN）', () => {
  const zero = defaultStages().map((stage, index) =>
    index === 0 ? { ...stage, loads: [{ patternId: 20, factor: 0 }] } : stage,
  )
  assert.ok(validate(withStages(zero)).includes('stage-pattern-factor-invalid'))
  const nan = defaultStages().map((stage, index) =>
    index === 0 ? { ...stage, loads: [{ patternId: 20, factor: Number.NaN }] } : stage,
  )
  assert.ok(validate(withStages(nan)).includes('stage-pattern-factor-invalid'))
})

test('校验：stage-load-inactive-member（荷载落在尚未激活的构件上）', () => {
  // 施工荷载样式（21）里有一条作用在构件 1 的线荷载。第 1 阶段只激活构件 2、
  // 却引用了这个样式：荷载会作用在"尚不存在的构件 1"上，必须报出来。
  const stages: readonly DocumentStage[] = [
    { id: 51, name: '第 1 段', activates: [2], loads: [{ patternId: 21 }] },
    { id: 52, name: '第 2 段', activates: [1], loads: [] },
    { id: 53, name: '第 3 段', activates: [3], loads: [] },
  ]
  assert.ok(validate(withStages(stages)).includes('stage-load-inactive-member'))

  // 反过来：样式放到构件 1 已激活的阶段就合法。
  const afterActivation: readonly DocumentStage[] = [
    { id: 51, name: '第 1 段', activates: [1, 2, 3], loads: [] },
    { id: 52, name: '第 2 段', activates: [], loads: [{ patternId: 21 }] },
  ]
  assert.equal(
    validate(withStages(afterActivation)).includes('stage-load-inactive-member'),
    false,
  )
})

test('校验：阶段引用未实现种类只报 warning（两级处理：文档 warning + 派生 error）', () => {
  const doc = withStages(defaultStages())
  const prestress: LoadPattern = { id: 22, name: '预应力', kind: 'prestress', loads: [] }
  const withPrestress = {
    ...doc,
    patterns: [...doc.patterns, prestress],
    documentStages: [
      { id: 51, name: '第 1 段', activates: [1], loads: [{ patternId: 22 }] },
      { id: 52, name: '第 2 段', activates: [2], loads: [] },
      { id: 53, name: '第 3 段', activates: [3], loads: [] },
    ],
  } as ProjectDocument
  const report = validateProjectDocument(withPrestress, {
    specializations: new StructSpecializationRegistry(),
  })
  const issue = report.issues.find((candidate) => candidate.code === 'pattern-kind-not-implemented')
  assert.ok(issue !== undefined)
  assert.equal(issue.severity, 'warning', '文档层只 warning，派生层才 error')
  assert.match(issue.message, /施工阶段 第 1 段/, '消息要点名是阶段引用、不是工况引用')
  assert.equal(report.ok, true, 'warning 不阻止打开文档')
})

/* ─────────────── 校验：与既有概念的冲突（§五/§七） ─────────────── */

test('校验：stage-shell-member（板 / 墙必须第 1 阶段激活）', () => {
  const doc = baseDocument()
  const wall = {
    id: 8,
    kind: 'wall' as const,
    sectionId: 5,
    materialId: 6,
    points: [[6, 0, 0], [9, 0, 3]] as const,
    corners: [[6, 0, 0], [9, 0, 0], [9, 0, 3], [6, 0, 3]] as const,
  }
  const withWall = {
    ...doc,
    sections: [SECTION, WALL_SECTION],
    members: [...doc.members, wall],
    documentStages: [
      { id: 51, name: '第 1 段', activates: [1], loads: [{ patternId: 20 }] },
      { id: 52, name: '第 2 段', activates: [2, 3, 8], loads: [] },
    ],
  } as ProjectDocument
  assert.ok(validate(withWall).includes('stage-shell-member'))
})

test('校验：stage-support-inactive（支座锚固构件不在第 1 阶段）', () => {
  const doc = withStages([
    { id: 51, name: '第 1 段', activates: [2], loads: [] },
    { id: 52, name: '第 2 段', activates: [1], loads: [{ patternId: 20 }] },
    { id: 53, name: '第 3 段', activates: [3], loads: [] },
  ])
  // 支座 7 锚在构件 1 上，而构件 1 在第 2 阶段才激活。
  assert.ok(validate(doc).includes('stage-support-inactive'))
})

test('校验：stage-settlement（非零沉降在阶段模型里显式拒绝）', () => {
  const doc = withStages(defaultStages())
  const withSettlement = {
    ...doc,
    supports: [
      {
        id: 7,
        target: { kind: 'member-end' as const, member: 1, end: 'i' as const },
        preset: 'fixed' as const,
        settlement: [-0.01, 0, 0, 0, 0, 0] as const,
      },
    ],
  } as ProjectDocument
  assert.ok(validate(withSettlement).includes('stage-settlement'))
})

test('校验：stage-link-inactive（Link 结点必须由第 1 阶段活动构件提供）', () => {
  const doc = withStages(defaultStages())
  const withLink = {
    ...doc,
    links: [
      {
        id: 60,
        positions: [
          [6, 0, 0],
          [6, 0, 1],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
  } as ProjectDocument
  // 构件 2 的端点 (6,0,0) 在第 2 阶段才激活，构件 3 的 (6,0,0) 也一样；
  // 所以 Link 的结点不是第 1 阶段活动构件提供的。
  assert.ok(validate(withLink).includes('stage-link-inactive'))
})

test('校验：stage-with-rigid-diaphragm（MPC 阶段化未实现，v1 拒绝）', () => {
  const doc = withStages(defaultStages())
  const withDiaphragm: ProjectDocument = {
    ...doc,
    analysisConfig: {
      ...LINEAR_CONFIG,
      assumptions: {
        rigidDiaphragm: true,
        planeSection: true,
        slabInplaneStiffness: true,
      },
    },
  }
  assert.ok(validate(withDiaphragm).includes('stage-with-rigid-diaphragm'))
})

test('校验：nonlinear-static + 阶段不再报错（T3 内核已提供阶段语义）', () => {
  const withType: ProjectDocument = {
    ...withStages(defaultStages()),
    analysisConfig: { ...LINEAR_CONFIG, type: 'nonlinear-static' },
  }
  const codes = validate(withType)
  assert.equal(
    codes.includes('stage-analysis-type-unsupported'),
    false,
    `非线性静力 + 阶段必须放开，实际问题：${codes.join('、')}`,
  )
  assert.equal(
    codes.some((code) => code.startsWith('stage-nonlinear-')),
    false,
    '本夹具只有杆系构件 / 零位移支座，没有非线性阶段的禁项',
  )
})

test('校验：stage-analysis-type-unsupported（无阶段语义的分析类型仍拒绝）', () => {
  // 内核只为 nonlinear-static 提供了阶段入口（`solve_staged_nonlinear`）；
  // p-Δ / 弧长 / 模态 / 屈曲 / 时程 / 反应谱 的结果都不是"某一阶段末的状态"。
  for (const type of [
    'arc-length',
    'modal',
    'buckling',
    'p-delta',
    'time-history',
    'response-spectrum',
  ] as const) {
    const withType: ProjectDocument = {
      ...withStages(defaultStages()),
      analysisConfig: { ...LINEAR_CONFIG, type },
    }
    const message = requireIssueMessage(withType, 'stage-analysis-type-unsupported')
    assert.match(message, /linear/, `${type}：文案必须给出可用分析类型`)
    assert.match(message, /nonlinear-static/, `${type}：文案必须给出可用分析类型`)
  }
  assert.ok(ANALYSIS_TYPES.includes('nonlinear-static'))
})

test('校验：非线性阶段拒绝壳（内核不支持壳的阶段化，文案给出路）', () => {
  const doc: ProjectDocument = {
    ...withStages(defaultStages()),
    members: [
      ...members(),
      {
        id: 9,
        kind: 'wall',
        sectionId: 5,
        materialId: 6,
        points: [
          [0, 0, 0],
          [3, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [3, 0, 0],
          [3, 0, 3],
          [0, 0, 3],
        ],
      },
    ],
    sections: [SECTION, WALL_SECTION],
    documentStages: [
      { id: 51, name: '第 1 段', activates: [1, 9], loads: [{ patternId: 20 }] },
      { id: 52, name: '第 2 段', activates: [2], loads: [] },
      { id: 53, name: '第 3 段', activates: [3], loads: [] },
    ],
    analysisConfig: { ...LINEAR_CONFIG, type: 'nonlinear-static' },
  }
  const codes = validate(doc)
  assert.ok(codes.includes('stage-nonlinear-shell-unsupported'), codes.join('、'))
  // 同一份文档在 linear 下是合法的（壳在第 1 阶段）——证明拒绝的是"非线性阶段"而不是"壳"。
  const linear: ProjectDocument = { ...doc, analysisConfig: LINEAR_CONFIG }
  assert.equal(
    validate(linear).includes('stage-nonlinear-shell-unsupported'),
    false,
    '线性阶段允许壳（且壳在第 1 阶段），不应出现非线性专属的拒绝',
  )
})

test('校验：非线性阶段拒绝 Link 与节点弹簧（内核阶段装配不接受它们）', () => {
  const base: ProjectDocument = {
    ...withStages(defaultStages()),
    analysisConfig: { ...LINEAR_CONFIG, type: 'nonlinear-static' },
  }
  const withLink = {
    ...base,
    links: [
      { id: 60, positions: [[0, 0, 0], [0, 0, 1]], stiffness: [1e6, 1e6, 1e6, 0, 0, 0] },
    ],
  } as ProjectDocument
  assert.ok(validate(withLink).includes('stage-nonlinear-link-unsupported'))

  const withSpring: ProjectDocument = {
    ...base,
    supports: [
      {
        id: 7,
        target: { kind: 'member-end', member: 1, end: 'i' },
        preset: 'fixed',
        springs: [0, 0, 0, 1e6, 1e6, 1e6],
      },
    ],
  }
  assert.ok(validate(withSpring).includes('stage-nonlinear-spring-unsupported'))
  // 线性阶段化支持节点弹簧（T2 的逐阶段解走内核装配），不应被误伤。
  const linearSpring: ProjectDocument = { ...withSpring, analysisConfig: LINEAR_CONFIG }
  assert.equal(validate(linearSpring).includes('stage-nonlinear-spring-unsupported'), false)
})

test('校验：非线性阶段仍拒绝非零沉降与刚性隔板（MPC / 支座变化的阶段化内核不支持）', () => {
  const base: ProjectDocument = {
    ...withStages(defaultStages()),
    analysisConfig: { ...LINEAR_CONFIG, type: 'nonlinear-static' },
  }
  const withSettlement = {
    ...base,
    supports: [
      {
        id: 7,
        target: { kind: 'member-end', member: 1, end: 'i' },
        preset: 'fixed',
        settlement: [0, -0.01, 0, 0, 0, 0],
      },
    ],
  } as ProjectDocument
  assert.ok(validate(withSettlement).includes('stage-settlement'))
  const withDiaphragm: ProjectDocument = {
    ...base,
    analysisConfig: {
      ...LINEAR_CONFIG,
      type: 'nonlinear-static',
      assumptions: { rigidDiaphragm: true, planeSection: true, slabInplaneStiffness: true },
    },
  }
  assert.ok(validate(withDiaphragm).includes('stage-with-rigid-diaphragm'))
})

/* ─────────────────── 校验：阶段自重与材料密度 ─────────────────── */

test('校验：stage-selfweight-no-density（阶段自重作用到的材料缺 density）', () => {
  const doc = withStages(defaultStages())
  const withoutDensity = {
    ...doc,
    materials: [{ id: 6, name: 'C30', kind: 'concrete' as const, E: 3.0e10 }],
  } as ProjectDocument
  assert.ok(validate(withoutDensity).includes('stage-selfweight-no-density'))
})

test('校验：stage-selfweight-no-members（纯加载阶段引用自重样式是空操作，warning）', () => {
  const doc = withStages([
    { id: 51, name: '第 1 段', activates: [1, 2, 3], loads: [{ patternId: 20 }] },
    { id: 52, name: '第 2 段', activates: [], loads: [{ patternId: 20 }] },
  ])
  const report = validateProjectDocument(doc, {
    specializations: new StructSpecializationRegistry(),
  })
  const issue = report.issues.find((candidate) => candidate.code === 'stage-selfweight-no-members')
  assert.ok(issue !== undefined)
  assert.equal(issue.severity, 'warning')
})

/* ─────────────────── 校验：畸形输入不抛异常 ─────────────────── */

test('校验：畸形 documentStages（null / 标量 / 非数组字段）只报问题、不抛 TypeError', () => {
  const registries = { specializations: new StructSpecializationRegistry() }
  const badStages: readonly unknown[] = [
    null,
    42,
    'not-an-array',
    { id: 'x', name: 5, activates: 'no', loads: 7 },
    { id: 51, name: 'ok', activates: [1, null, 'x'], loads: [{ patternId: null }] },
    { id: 52, name: '', activates: [], loads: [null, 3] },
  ]
  for (const raw of badStages) {
    const doc = documentWithStages(raw)
    assert.doesNotThrow(() => validateProjectDocument(doc, registries), `raw=${String(raw)}`)
    const report = validateProjectDocument(doc, registries)
    assert.equal(report.ok, false, '畸形阶段必须产生 error')
  }
  // 非数组的 documentStages 明确报 document-malformed（不是静默当作"没有阶段"）。
  const scalars = documentWithStages('x')
  assert.ok(validate(scalars).includes('document-malformed'))
})

/* ─────────────────── 组合：阶段结果不进组合 ─────────────────── */

test('校验：组合误把阶段 id 当工况 id 时，文案指明"施工阶段不进组合"', () => {
  const doc = withStages(defaultStages())
  const withBadCombination: ProjectDocument = {
    ...doc,
    loadCombinations: [
      { id: 40, name: '基本组合', kind: 'fundamental', factors: [{ caseId: 51, factor: 1 }] },
    ],
  }
  const message = requireIssueMessage(withBadCombination, 'combination-case-missing')
  assert.match(message, /施工阶段/)
  assert.match(message, /不进组合/)
})

/* ─────────────────── 阶段哈希：敏感性矩阵 ─────────────────── */

/** 最小可独立哈希的阶段子 IR（stage 1）。 */
function stageOneModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 3.0e10, A: 0.18 } },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '第 1 段', gravity: 1, gravityElements: [1] }],
  }
}

/** 最小可独立哈希的阶段子 IR（stage 2，多一个单元 / 结点）。 */
function stageTwoModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [6, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 3.0e10, A: 0.18 } },
      { id: 2, type: 'frame3d', nodes: [2, 3], props: { E: 3.0e10, A: 0.18 } },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    loadCases: [{ name: '第 2 段', gravity: 1, gravityElements: [2] }],
  }
}

test('阶段哈希：同一阶段序列重复哈希逐位相同', () => {
  const stages = [
    { name: '第 1 段', model: stageOneModel() },
    { name: '第 2 段', model: stageTwoModel() },
  ]
  const first = hashStagedAnalysis(stages)
  assert.match(first, /^[0-9a-f]{8}$/)
  assert.equal(
    hashStagedAnalysis([
      { name: '第 1 段', model: stageOneModel() },
      { name: '第 2 段', model: stageTwoModel() },
    ]),
    first,
  )
})

test('阶段哈希：交换阶段顺序 → 哈希变（数组顺序 = 施工顺序）', () => {
  const one = { name: '第 1 段', model: stageOneModel() }
  const two = { name: '第 2 段', model: stageTwoModel() }
  assert.notEqual(hashStagedAnalysis([one, two]), hashStagedAnalysis([two, one]))
})

test('阶段哈希：激活集合变化 → 哈希变', () => {
  const base = { name: '第 1 段', model: stageOneModel() }
  const one = stageOneModel()
  const moreActive: AnalysisModel = {
    ...one,
    nodes: [...one.nodes, { id: 3, coords: [6, 0, 0] }],
    elements: [
      ...(one.elements ?? []),
      { id: 2, type: 'frame3d', nodes: [2, 3], props: { E: 3.0e10, A: 0.18 } },
    ],
  }
  assert.notEqual(
    hashStagedAnalysis([base]),
    hashStagedAnalysis([{ name: '第 1 段', model: moreActive }]),
  )
})

test('阶段哈希：阶段荷载（系数 / gravityElements）变化 → 哈希变', () => {
  const base = stageOneModel()
  const heavier: AnalysisModel = {
    ...base,
    loadCases: [{ name: '第 1 段', gravity: 2, gravityElements: [1] }],
  }
  const widerScope: AnalysisModel = {
    ...base,
    loadCases: [{ name: '第 1 段', gravity: 1, gravityElements: [1, 2] }],
  }
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: heavier }]),
  )
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: widerScope }]),
  )
})

test('阶段哈希：阶段名变化 → 哈希变', () => {
  const model = stageOneModel()
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model }]),
    hashStagedAnalysis([{ name: '改名', model }]),
  )
})

test('阶段哈希：阶段 id 不参与哈希（元组里只有 name + 子模型哈希）', () => {
  // 哈希输入里根本没有 id 字段：额外携带 stage 对象（含 id）不改变结果。
  const model = stageOneModel()
  const withId = {
    name: '第 1 段',
    model,
    // 断言说明：这些字段不在 hashStagedAnalysis 的入参类型里，运行时多传会被忽略。
    stage: { id: 51, name: '第 1 段', activates: [1], loads: [] },
  } as unknown as { readonly name: string; readonly model: AnalysisModel }
  assert.equal(
    hashStagedAnalysis([withId]),
    hashStagedAnalysis([{ name: '第 1 段', model }]),
  )
})

test('阶段哈希：与一次性模型哈希不同槽（阶段化 ≠ 一次性的 inputHash）', () => {
  const model = stageOneModel()
  assert.notEqual(hashStagedAnalysis([{ name: '第 1 段', model }]), hashAnalysisModel(model))
})

test('阶段哈希：子模型变化（任意影响结果的字段）都会传导到阶段哈希', () => {
  const base = stageOneModel()
  const changed: AnalysisModel = {
    ...base,
    elements: [{ id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 4.0e10, A: 0.18 } }],
  }
  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(changed))
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: changed }]),
  )
})
