/**
 * Phase 3：派生层直接消费 **v7 joints**（`deriveAnalysisModelV7`）。
 *
 * 这些用例锁的是"分析结点直接来自 joints"之后的**可观察后果**，而不是实现细节：
 *
 *  1. **对拍**：同一物理模型用 v6 文档（`deriveAnalysisModel`）与 v7 文档
 *     （`deriveAnalysisModelV7`，经 `migrateV6ToV7`）派生，结点 / 单元数、
 *     `memberToElements` / `elementToMember`、约束 / 工况 / 荷载计数逐字段一致；
 *     没有细分内部结点的模型连 `inputHash` 也逐位相同（joint id 与 v6 结点号同序）。
 *  2. **interiorJoints**（T 形 / 中段交点）：1 / 2 / 3 个内部点 → 单元数 = k+1、
 *     分析结点 id = joint id；`memberToElements` 一对多正确。
 *  3. **segments + interiorJoints 叠加**：两者都是单元边界。
 *  4. **`an:<n>` 命名空间**：细分内部结点从 `maxJointId + 1` 起、不与 joint id
 *     冲突、同一输入两次派生编号稳定。
 *  5. **非法输入**：偏离构件直线的内部连接点在校验期被拒绝（派生不猜几何）；
 *     store 写入路径同样拒绝（见 `store-v7.test.ts`，这里再测一次派生入口）。
 *  6. **性能**：10 万构件上 v7 派生不慢于 v6（省掉坐标容差合并）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONVENTIONS,
  FORMAT_VERSION,
  hashAnalysisModel,
  migrateV6ToV7,
  toV6View,
  validateProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentLoadCase,
  DocumentMember,
  DocumentMemberV7,
  FrameSectionDef,
  MaterialDef,
  Point3,
  ProjectDocument,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'

import {
  DEFAULT_RULES,
  deriveAnalysisModel,
  deriveAnalysisModelV7,
} from './derive.ts'
import type { DerivationResult, DerivationResultV7 } from './derive.ts'
import { StructModelStore } from './store.ts'

const FRAME_SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const SLAB_SECTION = {
  id: 2,
  name: '板 t=200',
  params: { thickness: 0.2 },
} as const

const MATERIAL: MaterialDef = {
  id: 1,
  name: 'C30',
  kind: 'concrete',
  E: 3e10,
  density: 2500,
}

const ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

function baseDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: 'vvvvvvvvvvvvvvvvvvvvvvv' as ProjectDocument['guid'],
    name: 'v7 派生',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [],
    frameSections: [FRAME_SECTION],
    surfaceSections: [SLAB_SECTION as unknown as ProjectDocument['surfaceSections'][number]],
    materials: [MATERIAL],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
    ...overrides,
  }
}

function frameMember(
  id: number,
  points: readonly [Point3, Point3],
  extra: Partial<DocumentMember> = {},
): DocumentMember {
  return { id, kind: 'frame', sectionId: FRAME_SECTION.id, materialId: MATERIAL.id, points, ...extra }
}

function surfaceMember(id: number, corners: readonly [Point3, Point3, Point3, Point3]): DocumentMember {
  const [first, , third] = corners
  return {
    id,
    kind: 'surface',
    sectionId: SLAB_SECTION.id,
    materialId: MATERIAL.id,
    points: [first, third],
    corners,
  }
}

/** 结点重合比较（v7 joint 坐标是迁移时原样拷贝的，精确相等即可）。 */
function jointIdAt(document: ProjectDocumentV7, point: Point3): number {
  const joint = document.joints.find(
    (candidate) =>
      candidate.coords[0] === point[0] &&
      candidate.coords[1] === point[1] &&
      candidate.coords[2] === point[2],
  )
  assert.ok(joint, `坐标 ${point.join(',')} 上应有一个 joint`)
  return joint.id
}

/** `Map<number, readonly number[]>` → 可深比较的排序数组。 */
function entriesOf(map: ReadonlyMap<number, readonly number[]>): [number, number[]][] {
  return [...map.entries()]
    .map(([key, values]) => [key, [...values]] as [number, number[]])
    .sort((left, right) => left[0] - right[0])
}

/** 逆映射（element → member），与 `DerivationResultV7.elementToMember` 的构造口径一致。 */
function invertMemberToElements(
  map: ReadonlyMap<number, readonly number[]>,
): [number, number][] {
  const entries: [number, number][] = []
  for (const [member, elements] of map) {
    for (const element of elements) entries.push([element, member])
  }
  return entries.sort((left, right) => left[0] - right[0])
}

/**
 * v6 / v7 派生结果的对拍断言。
 *
 * 只比较**与整型 id 无关**的字段（结点 / 单元数、构件 → 单元、单元 → 构件、
 * 约束 / 工况 / 荷载计数、单元类型）：细分内部结点的编号在两种派生里本来就不同
 * （v6 顺序发号、v7 用 `an:<n>`），把它们算进对拍会逼实现伪造编号。
 */
function assertParity(v6: DerivationResult, v7: DerivationResultV7): void {
  assert.equal(v7.fingerprint, v6.fingerprint, '派生规则指纹必须一致')
  assert.equal(v7.model.dofs, v6.model.dofs, '自由度一致')
  assert.equal(v7.model.nodes.length, v6.model.nodes.length, '结点数一致')
  assert.equal(v7.model.elements.length, v6.model.elements.length, '单元数一致')
  assert.deepEqual(
    entriesOf(v7.memberToElements),
    entriesOf(v6.memberToElements),
    'memberToElements 逐字段一致（构件 → 单元，按沿杆长顺序）',
  )
  assert.deepEqual(
    [...v7.elementToMember.entries()].sort((left, right) => left[0] - right[0]),
    invertMemberToElements(v6.memberToElements),
    'elementToMember 与 v6 的 memberToElements 逆映射一致',
  )
  assert.deepEqual(
    v7.model.elements.map((element) => element.type).sort(),
    v6.model.elements.map((element) => element.type).sort(),
    '单元类型集合一致（同一物理模型选出同一套离散）',
  )
  assert.equal(
    (v7.model.restraints ?? []).length,
    (v6.model.restraints ?? []).length,
    '约束数一致',
  )
  assert.equal((v7.model.cases ?? []).length, (v6.model.cases ?? []).length, '工况数一致')
  assert.equal(
    (v7.model.combinations ?? []).length,
    (v6.model.combinations ?? []).length,
    '组合数一致',
  )
  for (const [index, caseV7] of (v7.model.cases ?? []).entries()) {
    const caseV6 = (v6.model.cases ?? [])[index]
    assert.ok(caseV6, `v6 应有第 ${index + 1} 条工况`)
    assert.equal(caseV7.name, caseV6.name, '工况名一致')
    assert.equal(caseV7.type, caseV6.type, '工况类型一致')
    assert.equal((caseV7.forces ?? []).length, (caseV6.forces ?? []).length, '结点力条数一致')
    assert.equal(
      (caseV7.elementLoads ?? []).length,
      (caseV6.elementLoads ?? []).length,
      '单元荷载条数一致',
    )
    assert.equal(
      (caseV7.equivalentLoads ?? []).length,
      (caseV6.equivalentLoads ?? []).length,
      '等效结点荷载条数一致',
    )
    assert.equal(caseV7.gravity ?? 0, caseV6.gravity ?? 0, '自重系数一致')
  }
}

/* ───────────────────── 1. 对拍（无内部结点 → 连 inputHash 都相同）───────────────────── */

/** 梁 + 柱 + 板 + Link + 支座 + 结点 / 线 / 面荷载 + 工况 + 组合。 */
function furnishedDocument(): ProjectDocument {
  return baseDocument({
    members: [
      frameMember(1, [
        [0, 0, 0],
        [6, 0, 0],
      ]),
      frameMember(2, [
        [0, 0, 0],
        [0, 0, 3],
      ]),
      surfaceMember(3, [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
        [0, 4, 0],
      ]),
    ],
    links: [
      {
        id: 30,
        positions: [
          [6, 0, 0],
          [6, 4, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 1e4, 1e4, 1e4],
      },
    ],
    supports: [
      { id: 10, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
    ],
    patterns: [
      {
        id: 20,
        name: '恒载',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [
          { kind: 'nodal', member: 1, end: 'j', direction: 'gravity', q: 1000 },
          { kind: 'line', member: 1, direction: 'gravity', q: 5000 },
          { kind: 'surface', member: 3, direction: 'gravity', q: 2000 },
        ],
      },
    ],
    loadCases: [
      {
        name: '恒载工况',
        type: 'linear-static',
        loads: [{ pattern: '恒载' }],
        spec: { type: 'linear-static' },
      } satisfies DocumentLoadCase,
    ],
    loadCombinations: [{ name: '组合 1', kind: 'linear-add', factors: { 恒载工况: 1 } }],
  })
}

test('v7 对拍：同一物理模型的 v6 / v7 派生逐字段一致（无细分时 inputHash 也相同）', () => {
  const document = furnishedDocument()
  const migrated = migrateV6ToV7(document)
  assert.deepEqual(
    migrated.issues.filter((issue) => issue.severity === 'error'),
    [],
    '夹具必须能无损迁移到 v7',
  )

  const v6 = deriveAnalysisModel(document)
  const v7 = deriveAnalysisModelV7(migrated.document)
  assertParity(v6, v7)

  // 迁移按 v6 派生遍历顺序分配 joint id，所以没有"内部结点"的模型上两种派生的
  // 结点编号逐位相同——这是 Phase 1 迁移契约的最强回归证据。
  assert.deepEqual(
    v7.model.nodes.map((node) => [node.id, ...node.coords]),
    v6.model.nodes.map((node) => [node.id, ...node.coords]),
    '无细分模型：分析结点 id / 坐标逐位一致',
  )
  assert.equal(hashAnalysisModel(v7.model), hashAnalysisModel(v6.model), 'inputHash 逐位一致')
  assert.deepEqual(
    v7.jointToAnalysisNodes.size,
    migrated.document.joints.length,
    '每个被单元使用的 joint 都登记了分析结点',
  )
})

test('v7 对拍：segments 等分模型（内部结点编号不同，但计数 / 映射 / inputHash 之外的形状一致）', () => {
  const document = baseDocument({
    members: [
      frameMember(1, [
        [0, 0, 0],
        [6, 0, 0],
      ], { segments: 3 }),
      frameMember(2, [
        [6, 0, 0],
        [6, 0, 3],
      ]),
    ],
    supports: [
      { id: 10, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
  })
  const migrated = migrateV6ToV7(document)
  const v6 = deriveAnalysisModel(document)
  const v7 = deriveAnalysisModelV7(migrated.document)
  assertParity(v6, v7)
  assert.equal(v7.memberToElements.get(1)?.length, 3, '被等分构件派生 3 个单元')
})

/* ───────────────────── 2. interiorJoints：k 个内部点 → k+1 个单元 ───────────────────── */

/**
 * 主梁 + k 根立在主梁内部的短柱（T 形）。
 *
 * 迁移按"构件遍历顺序 + 控制点顺序"发 joint id：主梁两端 1 / 2，第 i 根短柱的
 * 两个端点 3+2(i−1) / 4+2(i−1)；短柱下端就是主梁的内部连接点。
 */
function tBeamModel(k: number): ProjectDocument {
  const members: DocumentMember[] = [
    frameMember(1, [
      [0, 0, 0],
      [6, 0, 0],
    ]),
  ]
  for (let index = 0; index < k; index += 1) {
    const x = (6 * (index + 1)) / (k + 1)
    members.push(
      frameMember(2 + index, [
        [x, 0, 0],
        [x, 0, 3],
      ]),
    )
  }
  return baseDocument({ members })
}

/** 迁移 + 在主梁上登记内部连接点，返回 v7 文档与内部 joint id（按 t 升序）。 */
function tBeamV7(k: number): { document: ProjectDocumentV7; interior: number[] } {
  const migrated = migrateV6ToV7(tBeamModel(k))
  const interior: number[] = []
  for (let index = 0; index < k; index += 1) {
    const x = (6 * (index + 1)) / (k + 1)
    interior.push(jointIdAt(migrated.document, [x, 0, 0]))
  }
  const members = migrated.document.members.map((member): DocumentMemberV7 =>
    member.id === 1
      ?({ ...member, interiorJoints: interior } as DocumentMemberV7)
      : member,
  )
  return { document: { ...migrated.document, members }, interior }
}

test('v7 interiorJoints：1 / 2 / 3 个内部点 → 主梁单元数 = k+1，分析结点 id = joint id', () => {
  for (const k of [1, 2, 3]) {
    const { document, interior } = tBeamV7(k)
    // 夹具本身必须是合法 v7 文档（否则测不到派生）。
    assert.ok(validateProjectDocumentV7(document).ok, `k=${k} 的夹具应是合法 v7 文档`)

    const derived = deriveAnalysisModelV7(document)
    const mainElements = derived.memberToElements.get(1)
    assert.equal(mainElements?.length, k + 1, `k=${k}：主梁应切成 k+1 个单元`)
    assert.deepEqual(
      [...(mainElements ?? [])],
      [...(mainElements ?? [])].sort((left, right) => left - right),
      '单元 id 沿杆长升序',
    )

    // 分析结点 id 就是 joint id（内部连接点也一样）。
    for (const joint of interior) {
      const nodes = derived.jointToAnalysisNodes.get(joint)
      assert.ok(nodes, `内部连接点 joint ${joint} 必须有分析结点`)
      assert.deepEqual(nodes, [{ nodeId: joint, weight: 1 }])
      assert.ok(
        (mainElements ?? []).some((element) => {
          const elementNodes = derived.model.elements.find((entry) => entry.id === element)?.nodes ?? []
          return elementNodes.includes(joint)
        }),
        '内部连接点必须成为主梁某个单元的结点',
      )
    }

    // 主梁每段都归属构件 1；短柱各派生 1 个单元。
    for (const element of mainElements ?? []) {
      assert.equal(derived.elementToMember.get(element), 1)
    }
    for (let index = 0; index < k; index += 1) {
      assert.equal(derived.memberToElements.get(2 + index)?.length, 1, '短柱派生 1 个单元')
    }

    // 所有 joint 都被单元使用 → 没有细分内部结点。
    assert.equal(derived.model.nodes.length, 2 + 2 * k, '结点数 = 主梁两端 + 每根短柱两端')
    assert.equal(derived.model.elements.length, k + 1 + k, '单元数 = 主梁 k+1 段 + k 根短柱')
  }
})

test('v7 interiorJoints：segments 等分与内部点**叠加**（两者都是单元边界）', () => {
  // 主梁 0–4 m 等分 2 段（t = 0 / 0.5 / 1），内部点在 t = 0.25 → 共 3 段。
  const document = baseDocument({
    members: [
      frameMember(
        1,
        [
          [0, 0, 0],
          [4, 0, 0],
        ],
        { segments: 2 },
      ),
      frameMember(2, [
        [1, 0, 0],
        [1, 0, 3],
      ]),
    ],
  })
  const migrated = migrateV6ToV7(document)
  const interior = jointIdAt(migrated.document, [1, 0, 0])
  const members = migrated.document.members.map((member): DocumentMemberV7 =>
    member.id === 1 ? ({ ...member, interiorJoints: [interior] } as DocumentMemberV7) : member,
  )
  const v7Document = { ...migrated.document, members }
  assert.ok(validateProjectDocumentV7(v7Document).ok)

  const derived = deriveAnalysisModelV7(v7Document)
  const mainElements = derived.memberToElements.get(1)
  assert.equal(mainElements?.length, 3, '等分 2 段 + 1 个内部点 → 3 个单元')

  // 内部点在 t=0.25，等分点在 t=0.5：后者是细分内部结点（an:<n>），前者是 joint。
  const mainNodes = derived.memberToAnalysisNodes.get(1) ?? []
  assert.ok(mainNodes.includes(interior), '内部连接点必须是主梁结点')
  const internal = mainNodes.filter((node) => node !== 1 && node !== 2 && node !== interior)
  assert.equal(internal.length, 1, '唯一一个等分内部结点')
  const maxJointId = Math.max(...v7Document.joints.map((joint) => joint.id))
  for (const node of internal) {
    assert.ok(node > maxJointId, `细分内部结点 ${node} 必须落在 an:<n> 命名空间（> ${maxJointId}）`)
  }
})

test('v7 interiorJoints：构件级线荷载按单元长度分配到各段（不是整根摊一次）', () => {
  // 主梁 0–6 m，内部点在 2 m（t=1/3）→ 两段 2 m + 4 m。
  const document = baseDocument({
    members: [
      frameMember(1, [
        [0, 0, 0],
        [6, 0, 0],
      ]),
      frameMember(2, [
        [2, 0, 0],
        [2, 0, 3],
      ]),
    ],
    patterns: [
      {
        id: 20,
        name: '线荷载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'gravity', q: 5000 }],
      },
    ],
    loadCases: [
      {
        name: '线荷载工况',
        type: 'linear-static',
        loads: [{ pattern: '线荷载' }],
        spec: { type: 'linear-static' },
      } satisfies DocumentLoadCase,
    ],
  })
  const migrated = migrateV6ToV7(document)
  const interior = jointIdAt(migrated.document, [2, 0, 0])
  const members = migrated.document.members.map((member): DocumentMemberV7 =>
    member.id === 1 ? ({ ...member, interiorJoints: [interior] } as DocumentMemberV7) : member,
  )
  const derived = deriveAnalysisModelV7({ ...migrated.document, members })
  const mainElements = derived.memberToElements.get(1) ?? []
  assert.equal(mainElements.length, 2)
  const loads = derived.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 2, '每个单元一条线荷载（不是整根构件摊一条）')
  const lengths = [2, 4]
  let total = 0
  for (const [index, element] of mainElements.entries()) {
    const load = loads.find((candidate) => candidate.element === element)
    assert.ok(load, `单元 ${element} 应有线荷载`)
    const qz = load.components[2]
    assert.ok(typeof qz === 'number')
    // 水平梁沿 +X：重力（−Z）落到局部 qz，均布 → 每段集度相同。
    assert.equal(qz, -5000)
    total += qz * (lengths[index] ?? 0)
  }
  assert.equal(total, -5000 * 6, '线荷载总量 = 集度 × 构件全长（按段分配后总和不变）')
})

/* ───────────────────── 3. an:<n> 命名空间：不冲突、编号稳定 ───────────────────── */

test('v7 an:<n>：细分内部结点不与 joint id 冲突，同一输入两次派生编号稳定', () => {
  const document = baseDocument({
    members: [
      frameMember(
        1,
        [
          [0, 0, 0],
          [6, 0, 0],
        ],
        { segments: 3 },
      ),
    ],
  })
  const migrated = migrateV6ToV7(document)
  const maxJointId = Math.max(...migrated.document.joints.map((joint) => joint.id))

  const first = deriveAnalysisModelV7(migrated.document)
  const second = deriveAnalysisModelV7(migrated.document)
  assert.equal(first.fingerprint, second.fingerprint)
  assert.deepEqual(
    first.model.nodes.map((node) => [node.id, ...node.coords]),
    second.model.nodes.map((node) => [node.id, ...node.coords]),
    '同一输入两次派生的结点编号 / 坐标逐位稳定',
  )
  assert.deepEqual(
    entriesOf(first.memberToElements),
    entriesOf(second.memberToElements),
    '单元编号稳定',
  )

  const jointNodeIds = new Set(
    [...first.jointToAnalysisNodes.values()].flatMap((nodes) => nodes.map((node) => node.nodeId)),
  )
  const internalNodes = first.model.nodes.filter((node) => !jointNodeIds.has(node.id))
  assert.equal(internalNodes.length, 2, '3 等分产生 2 个细分内部结点')
  for (const node of internalNodes) {
    assert.ok(
      node.id > maxJointId,
      `内部结点 ${node.id} 必须大于最大 joint id ${maxJointId}（an:<n> 命名空间）`,
    )
    assert.ok(!migrated.document.joints.some((joint) => joint.id === node.id))
  }
})

/* ───────────────────── 4. 非法输入：偏离直线的内部点 ───────────────────── */

test('v7 派生入口：内部连接点偏离构件直线时在 v7 校验期显式失败', () => {
  const { document } = tBeamV7(1)
  const badMembers = document.members.map((member): DocumentMemberV7 =>
    member.kind === 'frame' && member.id === 1 && member.interiorJoints !== undefined
      ? { ...member, interiorJoints: member.interiorJoints }
      : member,
  )
  // 把内部连接点 joint 移出主梁直线段（主梁 0→6 m，Y 向偏 1 m）。
  const interiorJoint = badMembers.find((member) => member.id === 1)?.interiorJoints?.[0]
  assert.ok(interiorJoint !== undefined)
  const bad: ProjectDocumentV7 = {
    ...document,
    joints: document.joints.map((joint) =>
      joint.id === interiorJoint ? { ...joint, coords: [3, 1, 0] as Point3 } : joint,
    ),
    members: badMembers,
  }
  assert.equal(validateProjectDocumentV7(bad).ok, false)
  assert.throws(
    () => deriveAnalysisModelV7(bad),
    /v7-derivation-validate-failed[\s\S]*member-interior-joint-not-on-member/,
    '派生入口必须先跑 v7 校验，并用可操作的问题码点名',
  )
})

test('store 写入路径：偏离直线的内部连接点被拒绝（派生只接受合法输入）', () => {
  const document = tBeamModel(1)
  const store = StructModelStore.from(document)
  const offLine = store.addJoint([3, 1, 0])
  assert.throws(
    () => store.addInteriorJoint(1, offLine),
    /不在构件 1 的直线段上/,
    'store 必须在写入时拒绝偏离直线的内部连接点',
  )
})

/* ───────────────────── 4b. 质量源：面荷载角点按坐标解析到 joint 结点 ───────────────────── */

test('v7 质量源：面荷载按角点均分质量时，角点坐标能解析到对应的 joint 分析结点', () => {
  // 回归：v7 的 `nodeIndex` 用精确坐标键，但 `locateNode` 曾经仍按 1 µm 容差键
  // 查 → 质量源把面荷载角点转质量时"结点明明存在却查不到"。这里锁住 v7 / v6
  // 两条派生对同一模型给出**相同**的 nodalMasses。
  const document = baseDocument({
    members: [
      surfaceMember(4, [
        [0, 0, 0],
        [6, 0, 0],
        [6, 4, 0],
        [0, 4, 0],
      ]),
    ],
    patterns: [
      {
        id: 20,
        name: '楼面恒载',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 4, direction: 'global-Z', q: -1000 }],
      },
    ],
    massSources: [
      { id: 10, name: '源', selfWeight: false, loadPatterns: [{ pattern: '楼面恒载' }] },
    ],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 2, method: 'eigen', massSourceName: '源' },
      } satisfies DocumentLoadCase,
    ],
  })
  const migrated = migrateV6ToV7(document)
  const derived = deriveAnalysisModelV7(migrated.document)
  const massSource = derived.model.cases?.[0]?.massSource
  assert.ok(massSource, '模态工况应带解析后的质量源')
  assert.equal(massSource.selfWeight, false)
  assert.equal(massSource.nodalMasses.length, 4, '四个角点各一份质量')

  // 角点 joint id = 迁移按 v6 派生顺序分配的 1..4；分析结点 id 与之一致。
  const cornerJoints = [
    jointIdAt(migrated.document, [0, 0, 0]),
    jointIdAt(migrated.document, [6, 0, 0]),
    jointIdAt(migrated.document, [6, 4, 0]),
    jointIdAt(migrated.document, [0, 4, 0]),
  ].sort((left, right) => left - right)
  assert.deepEqual(
    massSource.nodalMasses.map((entry) => entry.node),
    cornerJoints,
    '质量必须落在四个角点的 joint 分析结点上（按坐标精确解析，不猜结点）',
  )
  for (const entry of massSource.nodalMasses) {
    assert.equal(entry.values.length, 6)
    assert.ok((entry.values[0] ?? 0) > 0, '平动质量应为正')
    assert.equal(entry.values[0], entry.values[1])
    assert.equal(entry.values[0], entry.values[2])
    assert.deepEqual(entry.values.slice(3), [0, 0, 0], '转动惯量不加密')
  }

  // 与 v6 派生逐位一致（同一物理模型、无细分 → 结点编号也相同）。
  const v6 = deriveAnalysisModel(document)
  assert.deepEqual(
    derived.model.cases?.[0]?.massSource,
    v6.model.cases?.[0]?.massSource,
    'v7 与 v6 的质量源解析结果逐位一致',
  )

  // 仓库路径：用户侧的 `derive()` 也必须走通（回归就是从这里抛的）。
  const store = StructModelStore.from(document)
  const fromStore = store.derive()
  assert.deepEqual(
    fromStore.model.cases?.[0]?.massSource,
    v6.model.cases?.[0]?.massSource,
    'store.derive()（v7 内部文档）与 v6 派生结果逐位一致',
  )
})

/* ───────────────────── 5. 性能：10 万构件 v7 不慢于 v6 ───────────────────── */

/** 10 万根首尾相接的梁（每根 0.1 m，共 10 km）。 */
function longChain(count: number): ProjectDocument {
  const members: DocumentMember[] = []
  for (let index = 0; index < count; index += 1) {
    members.push(
      frameMember(index + 1, [
        [index * 0.1, 0, 0],
        [(index + 1) * 0.1, 0, 0],
      ]),
    )
  }
  return baseDocument({ members, nextId: count + 2 })
}

test('v7 性能：10 万构件 v7 派生不慢于 v6（省掉 1 µm 容差合并）', () => {
  const count = 100_000
  const document = longChain(count)
  const migrated = migrateV6ToV7(document)
  assert.equal(migrated.document.joints.length, count + 1)

  // 预热：让两条路径都完成 JIT / 形状初始化（不计时）。
  const warmDocument = longChain(512)
  const warmMigrated = migrateV6ToV7(warmDocument)
  deriveAnalysisModel(warmDocument)
  deriveAnalysisModelV7(warmMigrated.document)

  // 交替测两轮、各取最快值：单轮先后顺序会把上一轮的分配 / GC 算到下一轮头上，
  // 10 万构件的派生本身又要 1 s 量级，不交替会让"快慢"取决于测量顺序。
  let v6Ms = Number.POSITIVE_INFINITY
  let v7Ms = Number.POSITIVE_INFINITY
  let v6: DerivationResult | undefined
  let v7: DerivationResultV7 | undefined
  for (let round = 0; round < 2; round += 1) {
    const startV6 = performance.now()
    const measuredV6 = deriveAnalysisModel(document)
    v6Ms = Math.min(v6Ms, performance.now() - startV6)

    const startV7 = performance.now()
    // 校验与"派生"是两件事：这条用例只比派生链本身；v7 校验的独立成本在
    // 下面单独测量（并在断言消息里报告）。
    const measuredV7 = deriveAnalysisModelV7(migrated.document, DEFAULT_RULES, {
      skipValidation: true,
    })
    v7Ms = Math.min(v7Ms, performance.now() - startV7)
    v6 = measuredV6
    v7 = measuredV7
  }
  assert.ok(v6 !== undefined && v7 !== undefined)

  const startValidateOnly = performance.now()
  validateProjectDocumentV7(migrated.document)
  const validateMs = performance.now() - startValidateOnly

  assert.equal(v7.model.nodes.length, v6.model.nodes.length)
  assert.equal(v7.model.elements.length, v6.model.elements.length)
  assert.deepEqual(entriesOf(v7.memberToElements), entriesOf(v6.memberToElements))

  // 10% 余量吸收调度 / GC 噪声；真正的下降来自"不再按 nodeKey 合并 20 万个坐标"。
  const budget = v6Ms * 1.1 + 25
  assert.ok(
    v7Ms <= budget,
    `v7 派生 ${v7Ms.toFixed(0)} ms 必须不慢于 v6 ${v6Ms.toFixed(0)} ms（预算 ${budget.toFixed(0)} ms）；` +
      `v7 校验单独耗时 ${validateMs.toFixed(0)} ms`,
  )
})

/* ───────────────────── 6. 对照：toV6View 会丢 interiorJoints ───────────────────── */

test('v7 派生不经过 toV6View 的几何投影损失：T 形连接在 v7 里被切开，在 v6 投影里不会', () => {
  const { document } = tBeamV7(1)
  const v7 = deriveAnalysisModelV7(document)
  assert.equal(v7.memberToElements.get(1)?.length, 2, 'v7 按内部连接点切开主梁')

  // 把同一份 v7 投影回 v6（丢弃 interiorJoints）再派生：主梁仍是 1 段。
  // 这正是 Phase 3 必须让 store.derive() 直接消费 v7 的原因。
  const projected = toV6View(document)
  const v6 = deriveAnalysisModel(projected)
  assert.equal(v6.memberToElements.get(1)?.length, 1, 'v6 形状装不下内部连接点')
})
