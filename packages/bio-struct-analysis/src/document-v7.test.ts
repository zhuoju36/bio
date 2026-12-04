/**
 * v7 文档契约（joints 一等实体）的**校验测试**。
 *
 * v4 / v5 / v6 文件已不再支持打开（ADR-0056）：这些用例只用 v6 **坐标形状**
 * 构造 v7 夹具（`documentV7FromV6Shape`，构造核心），再验证 v7 校验器的引用 /
 * 拓扑规则。迁移对拍与 v6 投影用例已随迁移层删除。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { DocumentMemberV7, ProjectDocument, ProjectDocumentV7 } from './document.ts'
import { documentV7FromV6Shape } from './migrate-document.ts'
import type { DocumentValidationReport } from './validate-document.ts'
import { validateProjectDocumentV7 } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000007')

function v7Report(doc: ProjectDocumentV7): DocumentValidationReport {
  return validateProjectDocumentV7(doc)
}

function codesOf(report: DocumentValidationReport): readonly string[] {
  return report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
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

/* ───────────────────── v7 校验器的负向用例 ───────────────────── */

/**
 * 在构造出的 v7 夹具上打补丁；`id` 之类的联合类型在这里用运行时断言构造坏文档。
 *
 * 夹具仍用 v6 坐标形状描述几何（可读性最好），由构造核心一次性落成 v7。
 */
function migratedDoc(): ProjectDocumentV7 {
  return documentV7FromV6Shape(fixtureV6()).document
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
