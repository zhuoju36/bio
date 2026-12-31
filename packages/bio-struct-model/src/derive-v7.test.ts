/**
 * Phase 3：派生层直接消费 **v7 joints**（`deriveAnalysisModelV8`）。
 *
 * 这些用例锁的是"分析结点直接来自 joints"之后的**可观察后果**，而不是实现细节：
 *
 *  1. **interiorJoints**（T 形 / 中段交点）：1 / 2 / 3 个内部点 → 单元数 = k+1、
 *     分析结点 id = joint id；`memberToElements` 一对多正确。
 *  3. **segments + interiorJoints 叠加**：两者都是单元边界。
 *  4. **`an:<n>` 命名空间**：细分内部结点从 `maxJointId + 1` 起、不与 joint id
 *     冲突、同一输入两次派生编号稳定。
 *  5. **非法输入**：偏离构件直线的内部连接点在校验期被拒绝（派生不猜几何）；
 *     store 写入路径同样拒绝（见 `store-v7.test.ts`，这里再测一次派生入口）。
 *  6. **性能**：10 万构件上 v7 派生不慢于 v6（省掉坐标容差合并；v6 基线保留）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  documentV8FromCoordinates,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisConfig,
  DocumentLoadCase,
  CoordinateMemberV8,
  DocumentMemberV8,
  FrameSection,
  Joint,
  Load,
  LocalAxes,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'

import {
  DEFAULT_RULES,
  deriveAnalysisModel,
  deriveAnalysisModelV8,
} from './derive.ts'
import type { DerivationResult } from './derive.ts'
import { StructModelStore } from './store.ts'
import { materialOf, rectFrameSection, rectSurfaceSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const FRAME_SECTION: FrameSection = rectFrameSection('sec-1', '300×600', 'mat-1', 0.3, 0.6)

const SLAB_SECTION = rectSurfaceSection('sec-2', '板 t=200', 'mat-1', 0.2)

const MATERIAL: StructMaterial = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })

const ANALYSIS_CONFIG: AnalysisConfig = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

function baseDocument(overrides: Partial<TestDocument> = {}): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: 'vvvvvvvvvvvvvvvvvvvvvvv' as TestDocument['guid'],
    name: 'v7 派生',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    members: [],
    frameSections: [FRAME_SECTION],
    surfaceSections: [SLAB_SECTION],
    solidSections: [],
    cableSections: [],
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
  extra: Partial<CoordinateMemberV8> = {},
): CoordinateMemberV8 {
  return { id, kind: 'frame', sectionId: FRAME_SECTION.id, points, ...extra }
}

function surfaceMember(id: number, corners: readonly [Point3, Point3, Point3, Point3]): CoordinateMemberV8 {
  const [first, , third] = corners
  return {
    id,
    kind: 'surface',
    sectionId: SLAB_SECTION.id,
    points: [first, third],
    corners,
  }
}

/** 结点重合比较（v7 joint 坐标是迁移时原样拷贝的，精确相等即可）。 */
function jointIdAt(document: ProjectDocumentV8, point: Point3): number {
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

/* ───────────────────── 2. interiorJoints：k 个内部点 → k+1 个单元 ───────────────────── */

/**
 * 主梁 + k 根立在主梁内部的短柱（T 形）。
 *
 * 构造按"构件遍历顺序 + 控制点顺序"发 joint id：主梁两端 1 / 2，第 i 根短柱的
 * 两个端点 3+2(i−1) / 4+2(i−1)；短柱下端就是主梁的内部连接点。
 */
function tBeamModel(k: number): TestDocument {
  const members: CoordinateMemberV8[] = [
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

/** 构造 + 在主梁上登记内部连接点，返回 v7 文档与内部 joint id（按 t 升序）。 */
function tBeamV7(k: number): { document: ProjectDocumentV8; interior: number[] } {
  const migrated = documentV8FromCoordinates(tBeamModel(k))
  const interior: number[] = []
  for (let index = 0; index < k; index += 1) {
    const x = (6 * (index + 1)) / (k + 1)
    interior.push(jointIdAt(migrated.document, [x, 0, 0]))
  }
  const members = migrated.document.members.map((member): DocumentMemberV8 =>
    member.id === 1
      ?({ ...member, interiorJoints: interior } as DocumentMemberV8)
      : member,
  )
  return { document: { ...migrated.document, members }, interior }
}

test('v7 interiorJoints：1 / 2 / 3 个内部点 → 主梁单元数 = k+1，分析结点 id = joint id', () => {
  for (const k of [1, 2, 3]) {
    const { document, interior } = tBeamV7(k)
    // 夹具本身必须是合法 v7 文档（否则测不到派生）。
    assert.ok(validateProjectDocumentV8(document).ok, `k=${k} 的夹具应是合法 v7 文档`)

    const derived = deriveAnalysisModelV8(document)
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
  const migrated = documentV8FromCoordinates(document)
  const interior = jointIdAt(migrated.document, [1, 0, 0])
  const members = migrated.document.members.map((member): DocumentMemberV8 =>
    member.id === 1 ? ({ ...member, interiorJoints: [interior] } as DocumentMemberV8) : member,
  )
  const v7Document = { ...migrated.document, members }
  assert.ok(validateProjectDocumentV8(v7Document).ok)

  const derived = deriveAnalysisModelV8(v7Document)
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
  const migrated = documentV8FromCoordinates(document)
  const interior = jointIdAt(migrated.document, [2, 0, 0])
  const members = migrated.document.members.map((member): DocumentMemberV8 =>
    member.id === 1 ? ({ ...member, interiorJoints: [interior] } as DocumentMemberV8) : member,
  )
  const derived = deriveAnalysisModelV8({ ...migrated.document, members })
  const mainElements = derived.memberToElements.get(1) ?? []
  assert.equal(mainElements.length, 2)
  const loads = derived.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 2, '每个单元一条线荷载（不是整根构件摊一条）')
  const lengths = [2, 4]
  let total = 0
  for (const [index, element] of mainElements.entries()) {
    const load = loads.find((candidate) => candidate.element === element)
    assert.ok(load, `单元 ${element} 应有线荷载`)
    const qv = load.components[1]
    assert.ok(typeof qv === 'number')
    // 水平梁沿 +X：重力（−Z）落到局部 qv（SAP2000 2 轴向下为负），均布 → 每段集度相同。
    assert.equal(qv, -5000)
    total += qv * (lengths[index] ?? 0)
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
  const migrated = documentV8FromCoordinates(document)
  const maxJointId = Math.max(...migrated.document.joints.map((joint) => joint.id))

  const first = deriveAnalysisModelV8(migrated.document)
  const second = deriveAnalysisModelV8(migrated.document)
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
  const badMembers = document.members.map((member): DocumentMemberV8 =>
    member.kind === 'frame' && member.id === 1 && member.interiorJoints !== undefined
      ? { ...member, interiorJoints: member.interiorJoints }
      : member,
  )
  // 把内部连接点 joint 移出主梁直线段（主梁 0→6 m，Y 向偏 1 m）。
  const interiorJoint = badMembers.find((member) => member.id === 1)?.interiorJoints?.[0]
  assert.ok(interiorJoint !== undefined)
  const bad: ProjectDocumentV8 = {
    ...document,
    joints: document.joints.map((joint) =>
      joint.id === interiorJoint ? { ...joint, coords: [3, 1, 0] as Point3 } : joint,
    ),
    members: badMembers,
  }
  assert.equal(validateProjectDocumentV8(bad).ok, false)
  assert.throws(
    () => deriveAnalysisModelV8(bad),
    /v7-derivation-validate-failed[\s\S]*member-interior-joint-not-on-member/,
    '派生入口必须先跑 v7 校验，并用可操作的问题码点名',
  )
})

test('store 写入路径：偏离直线的内部连接点被拒绝（派生只接受合法输入）', () => {
  const document = documentV8FromCoordinates(tBeamModel(1)).document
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
  const derivedDocument = documentV8FromCoordinates(document).document
  const derived = deriveAnalysisModelV8(derivedDocument)
  const massSource = derived.model.cases?.[0]?.massSource
  assert.ok(massSource, '模态工况应带解析后的质量源')
  assert.equal(massSource.selfWeight, false)
  assert.equal(massSource.nodalMasses.length, 4, '四个角点各一份质量')

  // 角点 joint id = 构造按派生顺序分配的 1..4；分析结点 id 与之一致。
  const cornerJoints = [
    jointIdAt(derivedDocument, [0, 0, 0]),
    jointIdAt(derivedDocument, [6, 0, 0]),
    jointIdAt(derivedDocument, [6, 4, 0]),
    jointIdAt(derivedDocument, [0, 4, 0]),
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
  const store = StructModelStore.from(derivedDocument)
  const fromStore = store.derive()
  assert.deepEqual(
    fromStore.model.cases?.[0]?.massSource,
    v6.model.cases?.[0]?.massSource,
    'store.derive()（v7 内部文档）与 v6 派生结果逐位一致',
  )
})

/* ───────────────────── 5. 性能：10 万构件 v7 不慢于 v6 ───────────────────── */

/** 10 万根首尾相接的梁（每根 0.1 m，共 10 km）。 */
function longChain(count: number): TestDocument {
  const members: CoordinateMemberV8[] = []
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

test('v7 性能：10 万构件 v7 派生不慢于 v6（省掉 1 µm 容差合并）', (t) => {
  // 这是 wall-clock 性能用例：全量套件里 `node --test` 会并发跑几十个文件，
  // 10 万构件的派生被 CPU 抢占后 v6/v7 的相对耗时不再可比（实测 v7 3664 ms
  // vs 单跑 ~1 s）。性能断言必须在串行环境单独跑，否则它只会制造假红。
  // CI 的 ci.yml 有专门一步 `BIO_PERF=1 node --test <本文件>`。
  if (process.env.BIO_PERF !== '1') {
    t.skip('性能用例需串行环境：BIO_PERF=1 单独运行（见 ci.yml 的 perf 步骤）')
    return
  }
  const count = 100_000
  const document = longChain(count)
  const v7Document = documentV8FromCoordinates(document).document
  assert.equal(v7Document.joints.length, count + 1)

  // 预热：让两条路径都完成 JIT / 形状初始化（不计时）。
  const warmDocument = longChain(512)
  const warmV7 = documentV8FromCoordinates(warmDocument).document
  deriveAnalysisModel(warmDocument)
  deriveAnalysisModelV8(warmV7)

  // 交替顺序测三轮、各取最快值，且每轮先释放上一轮 10 万构件的大对象再计时：
  // 单一先后顺序 + 持有上轮结果会让 V8 Major GC 稳定落在后测的 v7 上（CI 共享核尤为明显）。
  let v6Ms = Number.POSITIVE_INFINITY
  let v7Ms = Number.POSITIVE_INFINITY
  let v6: DerivationResult | undefined
  let v7: DerivationResult | undefined
  for (let round = 0; round < 3; round += 1) {
    v6 = undefined
    v7 = undefined
    const measureV6 = () => {
      const start = performance.now()
      const res = deriveAnalysisModel(document)
      v6Ms = Math.min(v6Ms, performance.now() - start)
      return res
    }
    const measureV7 = () => {
      const start = performance.now()
      // 校验与"派生"是两件事：这条用例只比派生链本身；v7 校验的独立成本在
      // 下面单独测量（并在断言消息里报告）。
      const res = deriveAnalysisModelV8(v7Document, DEFAULT_RULES, {
        skipValidation: true,
      })
      v7Ms = Math.min(v7Ms, performance.now() - start)
      return res
    }
    if (round % 2 === 0) {
      const measuredV6 = measureV6()
      const measuredV7 = measureV7()
      if (round === 2) {
        v6 = measuredV6
        v7 = measuredV7
      }
    } else {
      measureV7()
      measureV6()
    }
  }
  assert.ok(v6 !== undefined && v7 !== undefined)

  const startValidateOnly = performance.now()
  validateProjectDocumentV8(v7Document)
  const validateMs = performance.now() - startValidateOnly

  assert.equal(v7.model.nodes.length, v6.model.nodes.length)
  assert.equal(v7.model.elements.length, v6.model.elements.length)
  assert.deepEqual(entriesOf(v7.memberToElements), entriesOf(v6.memberToElements))

  // 25% 余量吸收共享 CI 机型的调度 / GC 噪声；真正退化（如回到坐标合并或 O(N²)）会慢数倍。
  const budget = v6Ms * 1.25 + 50
  assert.ok(
    v7Ms <= budget,
    `v7 派生 ${v7Ms.toFixed(0)} ms 必须不慢于 v6 ${v6Ms.toFixed(0)} ms（预算 ${budget.toFixed(0)} ms）；` +
      `v7 校验单独耗时 ${validateMs.toFixed(0)} ms`,
  )
})

/* ═════════════ 结点局部坐标系（ADR-0057）：旋转 / nodeAxes / 守卫 ═════════════ */

/** 绕全局 Z 转 45° 的右手单位正交基（行 = 局部轴在全局中的方向余弦）。 */
const AXES_45: LocalAxes = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}

/** 单根 3 m 悬臂梁 + 一套 v6 结点荷载，迁移成 v7 文档（joints[].support/csys 齐全）。 */
function axesV7Document(loads: readonly Load[]): ProjectDocumentV8 {
  const migrated = documentV8FromCoordinates(
    baseDocument({
      members: [
        frameMember(1, [
          [0, 0, 0],
          [3, 0, 0],
        ]),
      ],
      patterns: [{ id: 10, name: '恒载', kind: 'dead', loads }],
      loadCases: [
        {
          name: '恒载工况',
          type: 'linear-static',
          loads: [{ pattern: '恒载' }],
          spec: { type: 'linear-static' },
        } as DocumentLoadCase,
      ],
    }),
  )
  assert.deepEqual(migrated.issues, [], '夹具本身必须能无损迁移到 v7')
  return migrated.document
}

/** 给 i 端（joint 1）挂局部坐标系。 */
function withIEndCsys(document: ProjectDocumentV8, csys: LocalAxes): ProjectDocumentV8 {
  return {
    ...document,
    joints: document.joints.map((joint) => (joint.id === 1 ? { ...joint, csys } : joint)),
  }
}

/** 数值断言：浮点旋转结果按 1e-15 相对/绝对容差比较。 */
function closeTo(actual: number | undefined, expected: number, label: string): void {
  assert.ok(actual !== undefined, `${label} 缺失`)
  assert.ok(
    Math.abs(actual - expected) <= 1e-15,
    `${label} = ${String(actual)}，期望 ${String(expected)}`,
  )
}

test('v7 结点荷载分量在 45° csys 下旋转到全局：局部 fx=1 → (√2/2, √2/2, 0)，力矩同一变换', () => {
  const document = withIEndCsys(
    axesV7Document([{ kind: 'nodal', member: 1, end: 'i', components: { fx: 1, mx: 1 } }]),
    AXES_45,
  )
  assert.ok(validateProjectDocumentV8(document).ok, '夹具应是合法 v7 文档')
  const derived = deriveAnalysisModelV8(document)
  const forces = derived.model.cases?.[0]?.forces ?? []
  const byDof = new Map(forces.map((entry) => [entry.dof, entry.value]))
  closeTo(byDof.get(0), Math.SQRT1_2, '全局 FX')
  closeTo(byDof.get(1), Math.SQRT1_2, '全局 FY')
  assert.equal(byDof.get(2), undefined, '局部 FZ=0，全局 FZ 也必须是 0')
  closeTo(byDof.get(3), Math.SQRT1_2, '全局 MX（力矩与力同一变换）')
  closeTo(byDof.get(4), Math.SQRT1_2, '全局 MY（力矩与力同一变换）')
  assert.equal(byDof.get(5), undefined, '局部 MZ=0，全局 MZ 也必须是 0')
})

test('v7 结点荷载 direction: gravity 不受 csys 影响（恒全局）', () => {
  const document = withIEndCsys(
    axesV7Document([{ kind: 'nodal', member: 1, end: 'i', direction: 'gravity', q: 10 }]),
    AXES_45,
  )
  assert.ok(validateProjectDocumentV8(document).ok)
  const derived = deriveAnalysisModelV8(document)
  const forces = derived.model.cases?.[0]?.forces ?? []
  const byDof = new Map(forces.map((entry) => [entry.dof, entry.value]))
  closeTo(byDof.get(2), -10, '重力结点荷载必须沿全局 −Z')
  assert.equal(byDof.get(0), undefined, '重力形式不能被旋转出水平分量')
  assert.equal(byDof.get(1), undefined, '重力形式不能被旋转出水平分量')
})

test('v7 强制位移分量不被旋转：局部透传，方向交给内核按 nodeAxes 解释', () => {
  const document = withIEndCsys(
    axesV7Document([{ kind: 'displacement', member: 1, end: 'i', components: { ux: 0.01 } }]),
    AXES_45,
  )
  assert.ok(validateProjectDocumentV8(document).ok)
  const derived = deriveAnalysisModelV8(document)
  const prescribed = derived.model.cases?.[0]?.prescribedDisplacements ?? []
  assert.equal(prescribed.length, 1)
  const values = prescribed[0]?.values ?? []
  assert.equal(values[0], 0.01, '局部 ux 必须原样进 IR.values[0]')
  for (let dof = 1; dof < values.length; dof += 1) {
    assert.equal(values[dof], 0, `第 ${dof} 个分量不能被旋转出来`)
  }
})

test('v7 有 csys 的 joint → model.nodeAxes（node == joint id）', () => {
  const document = withIEndCsys(
    axesV7Document([{ kind: 'nodal', member: 1, end: 'i', components: { fx: 1 } }]),
    AXES_45,
  )
  assert.ok(validateProjectDocumentV8(document).ok)
  const derived = deriveAnalysisModelV8(document)
  assert.deepEqual(derived.model.nodeAxes, [{ node: 1, axes: AXES_45 }])
  assert.equal(derived.jointToAnalysisNodes.get(1)?.[0]?.nodeId, 1, '分析结点编号 == joint id')
})

test('v7 支座锚在非构件端点的 joint 上：跳过并给警告，其余构件照常派生', () => {
  const base = axesV7Document([])
  const extraJointId = Math.max(...base.joints.map((joint) => joint.id)) + 1
  const extra: Joint = {
    id: extraJointId,
    coords: [9, 9, 9],
    support: { preset: 'fixed' },
  }
  const document: ProjectDocumentV8 = {
    ...base,
    joints: [...base.joints, extra],
    nextJointId: extraJointId + 1,
  }
  assert.ok(validateProjectDocumentV8(document).ok, '文档层允许支座挂在孤立 joint 上')
  const result = deriveAnalysisModelV8(document)
  // 孤立结点不进分析 IR：这条支座没有自由度可约束 → 跳过，但**必须**留警告
  // （跳过而不报 = 静默降级，契约禁止）。文档里的支座属性一个字都不丢。
  assert.equal(
    (result.model.restraints ?? []).some((restraint) => restraint.node === extraJointId),
    false,
    '孤立 joint 上的支座不产生 IR 约束',
  )
  const warning = result.warnings.find((entry) => entry.code === 'anchor-not-on-member-endpoint')
  assert.ok(warning !== undefined, '必须给出 anchor-not-on-member-endpoint 警告')
  assert.match(warning.message, new RegExp(`结点 ${extraJointId} 的支座`))
})

test('v7 分析假定：rigidDiaphragm=true 派生给出未实现警告（不静默按非刚性楼板算）', () => {
  const document = documentV8FromCoordinates(
    baseDocument({
      members: [frameMember(1, [[0, 0, 0], [0, 0, 3]])],
      supports: [
        { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      ],
      analysisConfig: {
        discretization: {},
        assumptions: { rigidDiaphragm: true, planeSection: true, slabInplaneStiffness: false },
      },
    }),
  ).document
  assert.ok(
    validateProjectDocumentV8(document).ok,
    '非阶段模型仍应能打开（不能因为未实现的假定把已有文档全部拒绝）',
  )

  const derived = deriveAnalysisModelV8(document)
  const warnings = derived.warnings.filter((entry) => entry.code === 'rigid-diaphragm-unimplemented')
  assert.equal(warnings.length, 1, '必须恰好给出一次未实现提示')
  const message = warnings[0]?.message ?? ''
  assert.match(message, /刚性楼板/)
  assert.match(message, /非刚性/)
  assert.match(message, /rigidDiaphragm/)
})
