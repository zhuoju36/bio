/**
 * 文档 v7 契约（joints 一等实体）的**契约测试**：校验 / 迁移 / 只读视图。
 *
 * 覆盖计划 `docs/schema-v3-joints-refactor-plan.md` Phase 1 的 Gate：
 *  1. v6 文档迁移后 `validateProjectDocumentV7` 通过；
 *  2. `toV6View(migrated)` 能通过**现有 v6 校验器**；
 *  3. 迁移前后 `deriveAnalysisModel` 的 IR 逐字段一致（fingerprint / hash /
 *     结点数 / 单元数 / memberToElements / 支座与荷载计数）；
 *  4. joint id 顺序与 v6 派生结点编号一致（逐 id 比坐标）；
 *  5. 迁移报告的 `mergedPointCount` 与预期一致，重复迁移幂等；
 *  6. 边界：只有孤立结点 / 只有 link / 悬空 group.nodeRefs / 空文档 /
 *     surface 三角 / solid tet 与 hex / 双 id 水位线独立。
 *
 * 落点选在 `bio-struct-analysis`（契约包）：v7 类型、校验、迁移都在这里；
 * 派生对拍需要 `bio-struct-model`，但本包**不依赖**它（契约不反向依赖实现），
 * 所以与 `stress.test.ts` 同法——动态 import 其 dist 产物（只声明用到的形状），
 * 未构建时显式 skip 而不是假装通过。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION, NODE_SNAP_TOLERANCE, nodeKey } from './document.ts'
import type {
  DocumentMemberV7,
  LoadV7,
  ProjectDocument,
  ProjectDocumentV7,
} from './document.ts'
import { migrateV6ToV7, toV6View } from './migrate-document.ts'
import type { DocumentIssue, DocumentValidationReport } from './validate-document.ts'
import { validateProjectDocument, validateProjectDocumentV7 } from './validate-document.ts'
import type { AnalysisModel } from './model.ts'
import { hashAnalysisModel } from './solver.ts'
import { StructSpecializationRegistry } from './specialization.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000007')

function emptyRegistries(): { readonly specializations: StructSpecializationRegistry } {
  return { specializations: new StructSpecializationRegistry() }
}

function v6Report(doc: ProjectDocument): DocumentValidationReport {
  return validateProjectDocument(doc, emptyRegistries())
}

function v7Report(doc: ProjectDocumentV7): DocumentValidationReport {
  return validateProjectDocumentV7(doc)
}

function codesOf(report: DocumentValidationReport): readonly string[] {
  return report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
}

function assertV6Ok(doc: ProjectDocument, context: string): void {
  const report = v6Report(doc)
  assert.equal(report.ok, true, `${context}：v6 不应有 error，实际 ${JSON.stringify(codesOf(report))}`)
}

function assertV7Ok(doc: ProjectDocumentV7, context: string): void {
  const report = v7Report(doc)
  assert.equal(report.ok, true, `${context}：v7 不应有 error，实际 ${JSON.stringify(codesOf(report))}`)
}

function codesInV7(doc: ProjectDocumentV7): readonly string[] {
  return v7Report(doc).issues.map((issue) => issue.code)
}

/* ─────────────────────────── v6 夹具 ─────────────────────────── */

/**
 * 一份覆盖全部几何种类的 v6 文档：
 *
 *  - frame 1：`(0,0,0)` → `(6,0,0)`
 *  - frame 2：`(6,0,0)` → `(6,4,0)`（与 frame 1 共享端点）
 *  - frame 3：`(6,4,0.0000002)` → `(0,4,0)`（起点与 frame 2 终点只差 0.2 µm，
 *    必须按 1 µm 合并；这正是"重复坐标尾差"的用例）
 *  - surface 4（四角面 shell）：4 个角点
 *  - solid 5（tet4）：4 个顶点
 *  - link 6：两个端点，分别与两个孤立结点坐标重合
 *  - 支座 7 / 8、显式编组 9（合法 nodeRefs）/ 10（悬空 nodeRefs）、样式 11
 *    （nodal / displacement / line / surface / face-pressure 五种锚点）
 *
 * 孤立结点全部与 link 端点重合（派生会剔除孤立结点，因此 joint 数 = 派生
 * 结点数；孤立结点边界另有用例）。
 */
function fixtureV6(options: { readonly tailDifference?: boolean } = {}): ProjectDocument {
  const tailDifference = options.tailDifference ?? true
  return {
    formatVersion: FORMAT_VERSION,
    guid: GUID,
    name: 'v7 迁移夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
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
        beta: 0.2,
      },
      {
        id: 2,
        kind: 'frame',
        points: [
          [6, 0, 0],
          [6, 4, 0],
        ],
        sectionId: 1,
        materialId: 1,
        releases: { j: ['ry'] },
      },
      {
        id: 3,
        kind: 'frame',
        points: [
          // 尾差用例：与 frame 2 的终点只差 0.2 µm（必须按 1 µm 合并）。
          // 对拍需要**逐位相同**的 IR 时传 tailDifference:false（合并本身会让
          // v6 视图取到唯一 joint 的代表坐标，0.2 µm 的倾角无法在 v7 里保留）。
          tailDifference ? [6, 4, 0.0000002] : [6, 4, 0],
          [0, 4, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
      {
        id: 4,
        kind: 'surface',
        points: [
          [0, 0, 3],
          [4, 3, 3],
        ],
        corners: [
          [0, 0, 3],
          [4, 0, 3],
          [4, 3, 3],
          [0, 3, 3],
        ],
        surface: { behavior: 'shell' },
        sectionId: 2,
        materialId: 1,
      },
      {
        id: 5,
        kind: 'solid',
        points: [
          [10, 0, 0],
          [10, 0, 1],
        ],
        vertices: [
          [10, 0, 0],
          [11, 0, 0],
          [10, 1, 0],
          [10, 0, 1],
        ],
        materialId: 1,
      },
    ],
    frameSections: [{ id: 1, name: 'KL-1 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    surfaceSections: [{ id: 2, name: '楼板 120', params: { thickness: 0.12 } }],
    materials: [
      {
        id: 1,
        name: 'C30',
        kind: 'concrete',
        E: 3e10,
        nu: 0.2,
        density: 2500,
        alphaT: 1.2e-5,
      },
    ],
    groups: [
      {
        id: 9,
        kind: 'zone',
        name: '边梁',
        membership: 'explicit',
        nodeRefs: [
          [0, 0, 0],
          [0, 0, 6],
        ],
        attributes: { color: '#4CC2FF' },
      },
      {
        id: 10,
        kind: 'zone',
        name: '悬空引用',
        membership: 'explicit',
        nodeRefs: [[99, 99, 99]],
        attributes: {},
      },
    ],
    links: [
      {
        id: 6,
        positions: [
          [0, 0, 5],
          [0, 0, 6],
        ],
        stiffness: [1e7, 1e7, 1e7, 0, 0, 0],
        groupIds: [9],
      },
    ],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 8, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
    ],
    isolatedNodes: [
      [0, 0, 5],
      [0, 0, 5.0000004],
      [0, 0, 6],
    ],
    patterns: [
      {
        id: 11,
        name: '恒载',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [
          { kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } },
          { kind: 'displacement', member: 2, end: 'i', components: { ux: 0.001 } },
          { kind: 'line', member: 1, direction: 'gravity', q: 5000 },
          { kind: 'surface', member: 4, direction: 'gravity', q: 2000 },
          { kind: 'face-pressure', member: 5, face: 1, q: 1000 },
        ],
      },
    ],
    loadCases: [
      {
        name: '恒载工况',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/* ─────────────────────── 迁移：校验通过 + 幂等 ─────────────────── */

test('迁移：v7 校验通过，v6 只读视图也通过现有 v6 校验器（无视图 issue）', () => {
  const v6 = fixtureV6()
  const migrated = migrateV6ToV7(v6)
  assertV7Ok(migrated.document, '迁移后 v7')

  const viewIssues: DocumentIssue[] = []
  const view = toV6View(migrated.document, { onIssue: (issue) => viewIssues.push(issue) })
  // 夹具的支座 / 结点荷载都锚在构件端点上，投影不应有任何"找不到锚点"的问题。
  assert.deepEqual(
    viewIssues.map((issue) => issue.code),
    [],
    `toV6View 不应报投影问题，实际 ${JSON.stringify(viewIssues)}`,
  )
  assert.equal(view.formatVersion, 6)
  assertV6Ok(view, 'toV6View')
})

test('迁移：joint 数与 v6 派生结点数一致，且 id 顺序逐 id 比坐标一致', () => {
  const v6 = fixtureV6()
  const migrated = migrateV6ToV7(v6)
  // 夹具的孤立结点全部与 link 端点重合，所以唯一 joint 数 = 派生结点数。
  const expectedJoints = 14
  assert.equal(migrated.report.jointCount, expectedJoints)
  assert.equal(migrated.report.mergedPointCount, 5, '重复坐标：frame2 i、frame3 i、2 个孤立结点尾差、1 个孤立结点与 link 端点重合')
  assert.deepEqual(
    migrated.document.joints.map((joint) => joint.id),
    Array.from({ length: expectedJoints }, (_, index) => index + 1),
  )
  // 逐 id 比坐标（v6 派生的结点编号从 1 开始）。
  const byId = new Map(migrated.document.joints.map((joint) => [joint.id, joint.coords]))
  for (const [index, joint] of migrated.document.joints.entries()) {
    assert.equal(joint.id, index + 1)
    assert.deepEqual(byId.get(joint.id), joint.coords)
  }
})

test('迁移：重复调用幂等（同一输入逐位相同）', () => {
  const v6 = fixtureV6()
  const first = migrateV6ToV7(v6)
  const second = migrateV6ToV7(v6)
  assert.deepEqual(first.document, second.document)
  assert.deepEqual(first.report, second.report)
})

test('迁移：v6 出现面应变荷载 → strain-surface-in-v6 warning，原样保留为 v7 形态', () => {
  const v6 = fixtureV6()
  const withStrains: ProjectDocument = {
    ...v6,
    patterns: v6.patterns.map((pattern) => ({
      ...pattern,
      loads: [
        ...pattern.loads,
        { kind: 'strain', member: 1, eps0: -5e-4 },
        { kind: 'strain', member: 4, eps: [1e-3, -2e-4, 0] },
      ],
    })),
  }
  const migrated = migrateV6ToV7(withStrains)
  const issue = migrated.issues.find((candidate) => candidate.code === 'strain-surface-in-v6')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /v6/)
  const loads = migrated.document.patterns[0]?.loads ?? []
  // frame 标量逐位不变；面形态保留三个分量（v7 能表达）。
  assert.deepEqual(loads.at(-2), { kind: 'strain', member: 1, eps0: -5e-4 })
  assert.deepEqual(loads.at(-1), { kind: 'strain', member: 4, eps: [1e-3, -2e-4, 0] })
})

test('迁移：悬空 Group.nodeRefs 报 issue 并丢弃该引用（不挡 v7 校验）', () => {
  const migrated = migrateV6ToV7(fixtureV6())
  const dangling = migrated.issues.filter((issue) => issue.code === 'group-node-ref-missing')
  assert.equal(dangling.length, 1, '99,99,99 是悬空坐标')
  assert.match(dangling[0]?.message ?? '', /99/)

  const group = migrated.document.groups.find((entry) => entry.id === 10)
  assert.ok(group !== undefined)
  assert.equal(group.jointIds, undefined, '悬空引用不应被投影成 jointIds:[]')
  // 合法编组 9 的两个坐标各自解析成 joint（(0,0,0) → 1、(0,0,6) → 14）。
  const valid = migrated.document.groups.find((entry) => entry.id === 9)
  assert.deepEqual(valid?.jointIds, [1, 14])
})

test('迁移：v6 的 links / isolatedNodes / member-end 锚点全部改写', () => {
  const migrated = migrateV6ToV7(fixtureV6())
  const doc = migrated.document
  const kinds = doc.members.map((member) => member.kind)
  assert.deepEqual(kinds, ['frame', 'frame', 'frame', 'surface', 'solid', 'link'])
  assert.equal('links' in doc, false, 'v7 没有独立 links 字段')
  assert.equal('isolatedNodes' in doc, false, 'v7 取消 isolatedNodes')
  assert.equal(doc.supports[0]?.joint, 1)
  assert.equal(doc.supports[1]?.joint, 3)
  // 支座 / 荷载的旧字段被删除，不残留 member-end。
  assert.equal('target' in (doc.supports[0] as object), false)
  const loads = doc.patterns[0]?.loads ?? []
  const nodal = loads.find((load): load is Extract<LoadV7, { kind: 'nodal' }> => load.kind === 'nodal')
  assert.ok(nodal !== undefined)
  assert.equal('member' in nodal, false)
  assert.equal('end' in nodal, false)
  assert.equal(nodal.joint, 2)
  const displacement = loads.find(
    (load): load is Extract<LoadV7, { kind: 'displacement' }> => load.kind === 'displacement',
  )
  assert.ok(displacement !== undefined)
  assert.equal(displacement.joint, 2)
})

/* ───────────── 迁移：Link 与构件撞号 → 从水位线重发号 ───────────── */

/** 把夹具里唯一那条 Link 的 id 改成 `id`（模拟手写 v6 的两套命名空间）。 */
function fixtureWithLinkId(id: number, options: { readonly nextId?: number } = {}): ProjectDocument {
  const base = fixtureV6()
  const link = base.links?.[0]
  assert.ok(link !== undefined, '夹具必须有 Link')
  return {
    ...base,
    ...(options.nextId === undefined ? {} : { nextId: options.nextId }),
    links: [{ ...link, id }],
  }
}

function linkMemberOf(doc: ProjectDocumentV7): DocumentMemberV7 {
  const link = doc.members.find((member) => member.kind === 'link')
  assert.ok(link !== undefined, '迁移后应有 kind=link 的构件')
  return link
}

function coordsOfJoints(
  doc: ProjectDocumentV7,
  jointIds: readonly number[],
): readonly (readonly number[])[] {
  const byId = new Map(doc.joints.map((joint) => [joint.id, joint.coords] as const))
  return jointIds.map((id) => {
    const coords = byId.get(id)
    assert.ok(coords !== undefined, `joint ${id} 不存在`)
    return coords
  })
}

test('迁移：Link id 与构件撞号 → 从 nextId 水位线重发号，v7 / v6 视图都能通过校验', () => {
  // 夹具 Link 原 id 是 6；改成 1 与 frame 1 撞号。nextId 故意写成 1（非法水位线，
  // 低于现有最大 id 11），验证新号从"现有最大 id + 1"起发而不是从声明值起发。
  const migrated = migrateV6ToV7(fixtureWithLinkId(1, { nextId: 1 }))
  const doc = migrated.document

  // ① 重发号：新 id 是 max(现有最大 11, 声明 1) + 1 = 12；构件 1 保持原 id。
  assert.deepEqual(migrated.report.remappedLinkIds, [{ from: 1, to: 12 }])
  const link = linkMemberOf(doc)
  assert.equal(link.id, 12, '撞号的 Link 必须拿到新号，不能覆盖同号的框架构件')
  assert.equal(doc.members.find((member) => member.id === 1)?.kind, 'frame')
  // ② v7 校验通过（这正是 bug 的判定：旧实现会报 member-duplicate）。
  assertV7Ok(doc, '撞号 Link 迁移后')
  assert.equal(doc.nextId, 13, '重发号后水位线必须推进，下一次分配不会复用新号')
  // ③ 几何 / 刚度 / 编组成员关系原样保留。
  assert.deepEqual(coordsOfJoints(doc, link.joints as readonly number[]), [
    [0, 0, 5],
    [0, 0, 6],
  ])
  assert.deepEqual(link.stiffness, [1e7, 1e7, 1e7, 0, 0, 0])
  assert.deepEqual(link.groupIds, [9])
  const group = doc.groups.find((entry) => entry.id === 9)
  assert.ok(group !== undefined)
  assert.deepEqual(group.jointIds, [1, 14], '编组的节点成员不受 Link 重发号影响')
  // ④ 报告里点名旧 → 新，用户能追溯外部引用。
  const issue = migrated.issues.find((candidate) => candidate.code === 'link-id-remapped')
  assert.equal(issue?.severity, 'warning')
  assert.match(issue?.message ?? '', /1 → 12/)

  // ⑤ 可逆投影：toV6View 把 Link 放回 links[]，几何 / 刚度 / 编组逐项保留，
  //    且投影结果仍是合法 v6 文档（Link 与构件在 v6 里本来就是两套数组）。
  const viewIssues: DocumentIssue[] = []
  const view = toV6View(doc, { onIssue: (issue) => viewIssues.push(issue) })
  assert.deepEqual(viewIssues.map((issue) => issue.code), [])
  assertV6Ok(view, '撞号 Link 迁移后的 v6 视图')
  const viewLink = view.links?.find((candidate) => candidate.id === 12)
  assert.ok(viewLink !== undefined, '投影必须保留重发号后的 Link')
  assert.deepEqual(viewLink.positions, [
    [0, 0, 5],
    [0, 0, 6],
  ])
  assert.deepEqual(viewLink.stiffness, [1e7, 1e7, 1e7, 0, 0, 0])
  assert.deepEqual(viewLink.groupIds, [9])

  // ⑥ 把投影再迁移一次：新 id 不与构件撞号，不再重发，编号稳定（可逆往返）。
  const remigrated = migrateV6ToV7(view)
  assert.deepEqual(remigrated.report.remappedLinkIds, [])
  assert.equal(linkMemberOf(remigrated.document).id, 12)
})

test('迁移：连续多条 Link 撞号时按输入顺序发号，且不互相覆盖', () => {
  const base = fixtureV6()
  const link = base.links?.[0]
  assert.ok(link !== undefined)
  // 三条 Link：2 与 frame 2 撞号、3 与 frame 3 撞号、4 与 frame 4 撞号。
  const migrated = migrateV6ToV7({
    ...base,
    links: [2, 3, 4].map((id) => ({ ...link, id })),
  })
  assert.deepEqual(migrated.report.remappedLinkIds, [
    { from: 2, to: 12 },
    { from: 3, to: 13 },
    { from: 4, to: 14 },
  ])
  const ids = migrated.document.members.filter((member) => member.kind === 'link').map((member) => member.id)
  assert.deepEqual(ids, [12, 13, 14])
  assertV7Ok(migrated.document, '多条撞号 Link 迁移后')
  assert.equal(migrated.document.nextId, 15)
})


/* ───────────────────────── 派生对拍 ───────────────────────── */

const HERE = dirname(fileURLToPath(import.meta.url))
const MODEL_MODULE_PATH = resolve(HERE, '../../bio-struct-model/dist/index.js')
const MODEL_MODULE_AVAILABLE = existsSync(MODEL_MODULE_PATH)

/** 动态 import 的 dist 产物只用到的成员（结构化声明，不把实现包拉进本包 tsc 项目）。 */
interface DeriveModule {
  readonly deriveAnalysisModel: (document: unknown) => {
    readonly model: AnalysisModel
    readonly memberToElements: ReadonlyMap<number, readonly number[]>
    readonly fingerprint: string
  }
}

function loadCount(model: AnalysisModel): number {
  let count = 0
  for (const analysisCase of model.cases ?? []) {
    count += analysisCase.forces?.length ?? 0
    count += analysisCase.elementLoads?.length ?? 0
    count += analysisCase.equivalentLoads?.length ?? 0
    count += analysisCase.temperatureLoads?.length ?? 0
    count += analysisCase.initialStrainLoads?.length ?? 0
    count += analysisCase.prescribedDisplacements?.length ?? 0
  }
  return count
}

test(
  '迁移对拍：fingerprint / 结点 / 单元 / memberToElements / 支座 / 荷载逐字段一致',
  {
    skip: MODEL_MODULE_AVAILABLE ? false : '未找到 bio-struct-model/dist（先跑 pnpm exec tsc -b）',
  },
  async () => {
    const modelModule = (await import(pathToFileURL(MODEL_MODULE_PATH).href)) as DeriveModule

    // ① 带 0.2 µm 尾差的夹具：合并是**有意**的，v7 只保留唯一 joint 的代表坐标，
    //    因此 element props 里 1e-8 级的倾角无法逐位保留；按任务口径对拍
    //    fingerprint、拓扑（结点 / 单元）、memberToElements 与支座 / 荷载计数。
    const tailV6 = fixtureV6()
    const tailMigrated = migrateV6ToV7(tailV6)
    const tailBefore = modelModule.deriveAnalysisModel(tailV6)
    const tailAfter = modelModule.deriveAnalysisModel(toV6View(tailMigrated.document))
    assert.equal(tailAfter.fingerprint, tailBefore.fingerprint)
    assert.equal(tailAfter.model.nodes.length, tailBefore.model.nodes.length)
    assert.equal(tailAfter.model.elements.length, tailBefore.model.elements.length)
    assert.deepEqual(tailAfter.memberToElements, tailBefore.memberToElements)
    assert.deepEqual(tailAfter.model.restraints, tailBefore.model.restraints)
    assert.equal(loadCount(tailAfter.model), loadCount(tailBefore.model))
    assert.equal(
      tailMigrated.report.jointCount,
      tailBefore.model.nodes.length,
      '夹具没有"只被孤立结点引用"的 joint',
    )

    // ② 无尾差的夹具：迁移是**无损**的（v7 的代表坐标就是原坐标），
    //    此时 IR 必须逐位相同——包括 hashAnalysisModel 与整个 AnalysisModel。
    const v6 = fixtureV6({ tailDifference: false })
    const migrated = migrateV6ToV7(v6)
    const before = modelModule.deriveAnalysisModel(v6)
    const after = modelModule.deriveAnalysisModel(toV6View(migrated.document))
    assert.equal(after.fingerprint, before.fingerprint)
    assert.equal(hashAnalysisModel(after.model), hashAnalysisModel(before.model), '迁移前后 IR 必须逐位等价')
    assert.deepEqual(after.model, before.model)
    assert.deepEqual(after.memberToElements, before.memberToElements)
    assert.equal(loadCount(after.model), loadCount(before.model))

    // ③ joint id 顺序 == v6 派生结点编号（逐 id 比坐标）。
    const nodeCount = before.model.nodes.length
    assert.equal(migrated.report.jointCount, nodeCount)
    for (const node of before.model.nodes) {
      const joint = migrated.document.joints[node.id - 1]
      assert.ok(joint !== undefined, `缺少 joint ${node.id}`)
      assert.deepEqual([...joint.coords], [...node.coords], `joint ${node.id} 坐标与派生结点不一致`)
    }
    assert.deepEqual(
      before.model.nodes.map((node) => node.id),
      Array.from({ length: nodeCount }, (_, index) => index + 1),
    )
  },
)

/* ───────────────────────── 边界：空 / 孤立 / link ───────────── */

function minimalDocument(patch: Partial<ProjectDocument>): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: GUID,
    name: '最小文档',
    units: 'SI',
    conventions: CONVENTIONS,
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
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...patch,
  }
}

test('边界：空文档迁移后 v7 / v6 都通过，双水位线都是 1', () => {
  const migrated = migrateV6ToV7(minimalDocument({}))
  assert.equal(migrated.document.joints.length, 0)
  assert.equal(migrated.document.nextJointId, 1)
  assert.equal(migrated.document.nextId, 1)
  assert.equal(migrated.report.mergedPointCount, 0)
  assertV7Ok(migrated.document, '空文档 v7')
  assertV6Ok(toV6View(migrated.document), '空文档 v6 视图')
})

test('边界：只有孤立结点——全部是"无构件引用"的 joint，视图还原 isolatedNodes', () => {
  const v6 = minimalDocument({
    isolatedNodes: [
      [1, 2, 3],
      [1, 2, 3],
      [4, 5, 6],
    ],
  })
  const migrated = migrateV6ToV7(v6)
  assert.equal(migrated.report.jointCount, 2)
  assert.equal(migrated.report.mergedPointCount, 1)
  assert.equal(migrated.document.nextJointId, 3)
  assertV7Ok(migrated.document, '只有孤立结点 v7')
  // 没有构件引用 → 全是孤立结点；视图按坐标还原（顺序规范化）。
  const view = toV6View(migrated.document)
  assert.deepEqual(view.isolatedNodes, [
    [1, 2, 3],
    [4, 5, 6],
  ])
  assertV6Ok(view, '只有孤立结点 v6 视图')
})

test('边界：只有 link——v7 是 kind=link 构件，视图还原 links 数组', () => {
  const v6 = minimalDocument({
    nextId: 2,
    links: [
      {
        id: 1,
        positions: [
          [0, 0, 0],
          [0, 0, 1],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      },
    ],
  })
  const migrated = migrateV6ToV7(v6)
  assert.deepEqual(
    migrated.document.members.map((member) => ({
      id: member.id,
      kind: member.kind,
      joints: member.joints,
    })),
    [{ id: 1, kind: 'link', joints: [1, 2] }],
  )
  assertV7Ok(migrated.document, '只有 link v7')
  const view = toV6View(migrated.document)
  assert.deepEqual(view.links, v6.links)
  assertV6Ok(view, '只有 link v6 视图')
})

test('边界：rigidLinks 两端坐标 → master / slave joint，视图还原 positions', () => {
  const v6 = minimalDocument({
    nextId: 4,
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
      {
        id: 2,
        kind: 'frame',
        points: [
          [1, 0, 0],
          [2, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
    ],
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
    rigidLinks: [
      {
        id: 3,
        positions: [
          [0, 0, 0],
          [2, 0, 0],
        ],
        dofs: 7,
      },
    ],
  })
  const migrated = migrateV6ToV7(v6)
  assert.deepEqual(migrated.document.rigidLinks, [{ id: 3, master: 1, slave: 3, dofs: 7 }])
  assert.equal(migrated.report.jointCount, 3)
  assertV7Ok(migrated.document, 'rigidLinks v7')
  const view = toV6View(migrated.document)
  assert.deepEqual(view.rigidLinks, v6.rigidLinks)
  assertV6Ok(view, 'rigidLinks v6 视图')
})

test('边界：surface 三角面 3 角点 / solid hex8 8 顶点都能迁移与投影', () => {
  const triangle = minimalDocument({
    nextId: 2,
    members: [
      {
        id: 1,
        kind: 'surface',
        points: [
          [0, 0, 0],
          [2, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [2, 0, 0],
          [0, 2, 0],
        ],
        surface: { behavior: 'shell' },
        sectionId: 1,
        materialId: 1,
      },
    ],
    surfaceSections: [{ id: 1, name: '板 120', params: { thickness: 0.12 } }],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
  })
  const triangleMigrated = migrateV6ToV7(triangle)
  assert.equal(triangleMigrated.document.members[0]?.joints.length, 3)
  assertV7Ok(triangleMigrated.document, '三角面 v7')
  assertV6Ok(toV6View(triangleMigrated.document), '三角面 v6 视图')

  const hex = minimalDocument({
    nextId: 2,
    members: [
      {
        id: 1,
        kind: 'solid',
        points: [
          [0, 0, 0],
          [0, 1, 1],
        ],
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
          [0, 0, 1],
          [1, 0, 1],
          [1, 1, 1],
          [0, 1, 1],
        ],
        materialId: 1,
      },
    ],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
  })
  const hexMigrated = migrateV6ToV7(hex)
  assert.equal(hexMigrated.document.members[0]?.joints.length, 8)
  assertV7Ok(hexMigrated.document, 'hex8 v7')
  assertV6Ok(toV6View(hexMigrated.document), 'hex8 v6 视图')
})

test('边界：迁移出来的 nextId 不低于现有最大实体 id + 1（原值过小时修正）', () => {
  const v6 = minimalDocument({
    nextId: 2,
    members: [
      {
        id: 7,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
    ],
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
  })
  const migrated = migrateV6ToV7(v6)
  assert.equal(migrated.document.nextId, 8)
  assert.equal(migrated.document.nextJointId, 3)
})

/* ───────────────────── v7 校验器的负向用例 ───────────────────── */

/** 在迁移结果上打补丁；`id` 之类的联合类型在这里用运行时断言构造坏文档。 */
function migratedDoc(): ProjectDocumentV7 {
  return migrateV6ToV7(fixtureV6()).document
}

function withMembers(
  doc: ProjectDocumentV7,
  patch: (member: DocumentMemberV7) => DocumentMemberV7,
): ProjectDocumentV7 {
  return { ...doc, members: doc.members.map(patch) }
}

test('v7 校验：构件引用不存在的 joint → member-joint-missing', () => {
  const doc = withMembers(migratedDoc(), (member) =>
    member.id === 1 ? { ...member, joints: [1, 99] } : member,
  )
  const report = v7Report(doc)
  assert.equal(report.ok, false)
  assert.ok(codesOf(report).includes('member-joint-missing'))
})

test('v7 校验：支座 / 结点荷载 / 编组引用不存在的 joint → 各自的可操作错误码', () => {
  const base = migratedDoc()
  const support = base.supports[0]
  assert.ok(support !== undefined)
  const withBadSupport: ProjectDocumentV7 = {
    ...base,
    supports: [{ ...support, joint: 999 }, ...base.supports.slice(1)],
  }
  assert.ok(codesInV7(withBadSupport).includes('support-joint-missing'))

  const pattern = base.patterns[0]
  assert.ok(pattern !== undefined)
  const nodal = pattern.loads.find((load) => load.kind === 'nodal')
  assert.ok(nodal !== undefined && nodal.kind === 'nodal')
  const withBadLoad: ProjectDocumentV7 = {
    ...base,
    patterns: [
      {
        ...pattern,
        loads: pattern.loads.map((load) =>
          load.kind === 'nodal' ? { ...load, joint: 999 } : load,
        ),
      },
    ],
  }
  assert.ok(codesInV7(withBadLoad).includes('load-joint-missing'))

  const group = base.groups.find((entry) => entry.id === 9)
  assert.ok(group !== undefined)
  const withBadGroup: ProjectDocumentV7 = {
    ...base,
    groups: base.groups.map((entry) =>
      entry.id === 9 ? { ...entry, jointIds: [1, 999] } : entry,
    ),
  }
  assert.ok(codesInV7(withBadGroup).includes('group-joint-missing'))
})

test('v7 校验：joint 坐标 NaN / joint id 重复 → 报问题且不抛异常', () => {
  const base = migratedDoc()
  const badCoords = {
    ...base,
    joints: base.joints.map((joint) =>
      joint.id === 1 ? { ...joint, coords: [Number.NaN, 0, 0] } : joint,
    ),
  } as ProjectDocumentV7
  assert.ok(codesInV7(badCoords).includes('joint-coords-invalid'))

  const duplicate = {
    ...base,
    joints: [...base.joints, { id: 1, coords: [0, 0, 0] }],
  } as ProjectDocumentV7
  assert.ok(codesInV7(duplicate).includes('joint-duplicate'))
})

test('v7 校验：interiorJoints 落在线段上 + t 递增 → 通过；不在线上 / 端点 / 乱序 → 各自错误码', () => {
  const base = migratedDoc()
  const member1 = base.members.find((member) => member.id === 1)
  assert.ok(member1 !== undefined)
  // (3,0,0) 落在 frame1 (0,0,0)→(6,0,0) 的内部。
  const onLine: ProjectDocumentV7 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [3, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15] } : member,
    ),
  }
  assertV7Ok(onLine, '合法内部连接点')

  const offLine: ProjectDocumentV7 = {
    ...onLine,
    joints: [...base.joints, { id: 15, coords: [3, 1, 0] }],
  }
  assert.ok(codesInV7(offLine).includes('member-interior-joint-not-on-member'))

  const atEndpoint: ProjectDocumentV7 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [0, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15] } : member,
    ),
  }
  assert.ok(codesInV7(atEndpoint).includes('member-interior-joint-at-endpoint'))

  const unsorted: ProjectDocumentV7 = {
    ...base,
    nextJointId: 17,
    joints: [...base.joints, { id: 15, coords: [4, 0, 0] }, { id: 16, coords: [2, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15, 16] } : member,
    ),
  }
  assert.ok(codesInV7(unsorted).includes('member-interior-joint-unsorted'))
})

test('v7 校验：双水位线各自独立，nextJointId 过小只报 next-joint-id-too-small', () => {
  const base = migratedDoc()
  assert.equal(base.nextJointId, 15)
  assert.equal(base.nextId, 12)
  assertV7Ok(base, '迁移夹具')

  const badJoint = { ...base, nextJointId: 3 }
  const report = v7Report(badJoint)
  assert.ok(codesOf(report).includes('next-joint-id-too-small'))
  assert.equal(codesOf(report).includes('next-id-too-small'), false, '两条水位线互不牵连')

  const badEntity = { ...base, nextId: 5 }
  const report2 = v7Report(badEntity)
  assert.ok(codesOf(report2).includes('next-id-too-small'))
  assert.equal(codesOf(report2).includes('next-joint-id-too-small'), false)
})

test('v7 校验：非法 / 缺失输入只报问题，不抛异常（畸形文档）', () => {
  const report = validateProjectDocumentV7({
    formatVersion: 7,
    joints: null,
    members: {},
    supports: 'x',
    groups: [null],
    patterns: [{ id: 'bad', loads: [null, { kind: 'nodal', joint: 'x' }] }],
    nextId: Number.NaN,
    nextJointId: 0,
  } as unknown as ProjectDocumentV7)
  assert.equal(report.ok, false)
  const codes = report.issues.map((issue) => issue.code)
  assert.ok(codes.includes('document-malformed'))
  assert.ok(codes.includes('next-id-invalid'))
  assert.ok(codes.includes('next-joint-id-invalid'))
})

test('v7 校验：截面引用存在性 + 类型兼容（框架 / 面不能互换）+ solid 不读截面', () => {
  const base = migratedDoc()

  // 框架构件引用不存在的框架截面。
  const dangling = withMembers(base, (member) =>
    member.id === 1 ? { ...member, sectionId: 999 } : member,
  )
  const danglingReport = v7Report(dangling)
  const missing = danglingReport.issues.find((issue) => issue.code === 'member-section-missing')
  assert.ok(missing, '引用了不存在的截面必须报 member-section-missing')
  assert.equal(missing.severity, 'error')
  assert.equal(missing.subject, 1)
  assert.match(missing.message, /999/u)

  // 框架构件引用**面截面** 2 → 类型不匹配（不是"不存在"）。
  const wrongKind = withMembers(base, (member) =>
    member.id === 1 ? { ...member, sectionId: 2 } : member,
  )
  const mismatch = codesInV7(wrongKind)
  assert.ok(mismatch.includes('section-kind-mismatch'), `实际 ${mismatch.join('、')}`)
  assert.equal(mismatch.includes('member-section-missing'), false, '找到了但类别不对，不能报成"不存在"')

  // 面构件引用框架截面 1 → 同一条规则的另一侧。
  const surfaceWrong = withMembers(base, (member) =>
    member.id === 4 ? { ...member, sectionId: 1 } : member,
  )
  assert.ok(codesInV7(surfaceWrong).includes('section-kind-mismatch'))

  // solid 不读截面：带 sectionId 只警告（不静默忽略，也不能当成引用错误）。
  const solidSection = withMembers(base, (member) =>
    member.id === 5 ? { ...member, sectionId: 1 } : member,
  )
  const solidReport = v7Report(solidSection)
  const ignored = solidReport.issues.find((issue) => issue.code === 'member-section-ignored')
  assert.ok(ignored, 'solid 带 sectionId 必须报 member-section-ignored')
  assert.equal(ignored.severity, 'warning')
})

test('v7 校验：材料引用缺失 / 悬空，以及与自重联动的级别', () => {
  const base = migratedDoc()
  // 去掉构件 1 的 materialId（exactOptionalPropertyTypes 下不能显式写 undefined）。
  const withoutMaterial = (member: DocumentMemberV7): DocumentMemberV7 => {
    if (member.id !== 1) return member
    const { materialId: _materialId, ...rest } = member
    return rest
  }

  // 夹具里「恒载」selfWeightMultiplier=1 且被工况引用 → 缺材料是 error。
  const noMaterial = withMembers(base, withoutMaterial)
  const missing = v7Report(noMaterial).issues.find(
    (issue) => issue.code === 'member-material-missing',
  )
  assert.ok(missing, '缺 materialId 必须报 member-material-missing')
  assert.equal(missing.severity, 'error', '启用自重时缺材料密度会让自重变成 0，必须 error')

  // 没有启用自重的文档里，缺材料仍是 warning（派生会在求解时报，但文档本身可打开）。
  const withoutGravity = { ...migratedDoc(), loadCases: [] }
  const noMaterialNoGravity = v7Report(withMembers(withoutGravity, withoutMaterial)).issues.find(
    (issue) => issue.code === 'member-material-missing',
  )
  assert.equal(noMaterialNoGravity?.severity, 'warning')

  // 引用了不存在的材料 → material-missing（error）；link 不需要材料，不误报。
  const danglingMaterial = withMembers(base, (member) =>
    member.id === 1 ? { ...member, materialId: 999 } : member,
  )
  assert.ok(codesInV7(danglingMaterial).includes('material-missing'))
  const link = base.members.find((member) => member.kind === 'link')
  assert.ok(link, '夹具包含一条 link')
  assert.equal(
    v7Report(base).issues.some(
      (issue) => issue.code === 'member-material-missing' && issue.subject === link.id,
    ),
    false,
    'link 没有材料不是问题',
  )
})

test('v7 校验：变截面桩号引用不存在的框架截面 → member-section-missing', () => {
  const base = migratedDoc()
  const doc = withMembers(base, (member) =>
    member.id === 1
      ? {
          ...member,
          taper: {
            kind: 'linear' as const,
            stations: [
              { at: 0, sectionId: 999 },
              { at: 1, sectionId: 1 },
            ],
          },
        }
      : member,
  )
  const report = v7Report(doc)
  const issue = report.issues.find((candidate) => candidate.code === 'member-section-missing')
  assert.ok(issue, '变截面桩号引用悬空截面必须报 member-section-missing')
  assert.match(issue.message, /taper\.stations\[0\]/u)
})

test('v7 校验：刚性连接锚到孤立 joint → rigid-link-anchor-missing（派生建不出结点）', () => {
  const base = migratedDoc()
  const doc: ProjectDocumentV7 = {
    ...base,
    nextJointId: 16,
    // joint 15 不属于任何构件 → 派生不会给它建结点，MPC 无处可落。
    joints: [...base.joints, { id: 15, coords: [50, 50, 50] }],
    rigidLinks: [{ id: 12, master: base.joints[0]!.id, slave: 15 }],
    nextId: 13,
  }
  const codes = codesInV7(doc)
  assert.ok(codes.includes('rigid-link-anchor-missing'), `实际 ${codes.join('、')}`)
})

test('v7 校验：Link 两端同 joint（自连接）只 warning，不是 error', () => {
  const base = migratedDoc()
  const link = base.members.find((member) => member.kind === 'link')
  assert.ok(link, '夹具包含一条 link')
  const first = link.joints[0]
  assert.ok(first !== undefined)
  const doc = withMembers(base, (member) =>
    member.kind === 'link' ? { ...member, joints: [first, first] } : member,
  )
  const report = v7Report(doc)
  assert.equal(report.ok, true, '自连接不能让整份文档不可派生')
  const warning = report.issues.find((issue) => issue.code === 'link-self-connection')
  assert.ok(warning, '自连接必须报 link-self-connection')
  assert.equal(warning.severity, 'warning')
  assert.equal(
    report.issues.some((issue) => issue.code === 'member-joint-duplicate'),
    false,
    '自连接不能同时报成"重复 joint" error',
  )
})

/* ─────────────────── 只读视图：找不到锚点不造假 ─────────────────── */

test('toV6View：支座锚在孤立 joint 上时报 issue 并丢弃，不造假锚点', () => {
  const base = migratedDoc()
  const support = base.supports[0]
  assert.ok(support !== undefined)
  // joint 15 是孤立的（没有构件引用它）。
  const doc: ProjectDocumentV7 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [50, 50, 50] }],
    supports: [{ ...support, joint: 15 }],
  }
  assertV7Ok(doc, '孤立 joint 上的支座在 v7 里是合法的')
  const issues: DocumentIssue[] = []
  const view = toV6View(doc, { onIssue: (issue) => issues.push(issue) })
  assert.ok(issues.some((issue) => issue.code === 'view-support-anchor-missing'))
  assert.equal(view.supports?.length ?? 0, 0, '找不到构件端点时必须丢弃，不能造 member-end')
  assertV6Ok(view, '丢弃支座后的 v6 视图')
})

/* ─────────────────── 6 点体块：契约层预留 ─────────────────── */

test('v7 校验：solid 6 个 joint 是计划预留的楔形个数，契约层接受（派生层尚未接通）', () => {
  const base = migratedDoc()
  const solid = base.members.find((member) => member.id === 5)
  assert.ok(solid !== undefined)
  // 追加两个结点，把 tet4 变成"6 点"（几何本身不再有意义，本用例只验个数契约）。
  const doc: ProjectDocumentV7 = {
    ...base,
    nextJointId: 17,
    joints: [...base.joints, { id: 15, coords: [20, 0, 0] }, { id: 16, coords: [20, 1, 0] }],
    members: base.members.map((member) =>
      member.id === 5 ? { ...member, joints: [...member.joints, 15, 16] } : member,
    ),
  }
  const report = v7Report(doc)
  assert.equal(
    report.issues.some((issue) => issue.code === 'member-joints-count-invalid'),
    false,
    '6 点是契约层预留值，不应报个数错误',
  )
})

/* ─────────────────── nodeKey 容差在本用例里的可见性 ─────────────────── */

test('迁移：1 µm 内的尾差合并成同一 joint（nodeKey 同一口径）', () => {
  const v6 = minimalDocument({
    nextId: 3,
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0.30000000000000004, 0, 0],
          [1, 0, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
      {
        id: 2,
        kind: 'frame',
        points: [
          [0.3, 0, 0],
          [0, 1, 0],
        ],
        sectionId: 1,
        materialId: 1,
      },
    ],
    frameSections: [{ id: 1, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10 }],
  })
  const migrated = migrateV6ToV7(v6)
  assert.equal(migrated.report.jointCount, 3, '0.30000000000000004 与 0.3 必须合并')
  assert.equal(migrated.report.mergedPointCount, 1)
  assert.equal(
    nodeKey(migrated.document.joints[0]?.coords ?? [0, 0, 0]),
    nodeKey([0.3, 0, 0]),
  )
  // 容差边界：2 µm 的差不能合并（否则 joint 会吞掉真实间距）。
  assert.notEqual(nodeKey([0, 0, 0]), nodeKey([0, 0, 2e-6]))
  assert.ok(NODE_SNAP_TOLERANCE > 0)
})
