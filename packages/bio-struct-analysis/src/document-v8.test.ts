/**
 * v8 文档契约（joints 一等实体 + 材料对象 / 截面 parts）的**校验测试**。
 *
 * v7 及更早文件已不再支持打开（ADR-0059：不做迁移）：这些用例用 v8 的材料 /
 * 截面定义 + 坐标几何构造 v8 夹具（`documentV8FromCoordinates`），再验证 v8
 * 校验器的引用 / 拓扑 / 材料 / parts 规则。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION, FORMAT_VERSION_COORDINATE } from './document.ts'
import type {
  DocumentMemberV8,
  LocalAxes,
  ProjectDocumentV8,
  Support,
} from './document.ts'
import type { DocumentV8CoordinateSource } from './construct-document-v8.ts'
import { documentV8FromCoordinates } from './construct-document-v8.ts'
import { toV6View } from './construct-document-v8.ts'
import type { DocumentIssue, DocumentValidationReport } from './validate-document.ts'
import {
  validateDocumentForOpen,
  validateProjectDocument,
  validateProjectDocumentV8,
} from './validate-document.ts'
import { StructSpecializationRegistry } from './specialization.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000007')

function v8Report(doc: ProjectDocumentV8): DocumentValidationReport {
  return validateProjectDocumentV8(doc)
}

function codesOf(report: DocumentValidationReport): readonly string[] {
  return report.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)
}

function assertV8Ok(doc: ProjectDocumentV8, context: string): void {
  const report = v8Report(doc)
  assert.equal(report.ok, true, `${context}：v8 不应有 error，实际 ${JSON.stringify(codesOf(report))}`)
}

function codesInV8(doc: ProjectDocumentV8): readonly string[] {
  return v8Report(doc).issues.map((issue) => issue.code)
}

/* ─────────────────────────── v8 夹具 ─────────────────────────── */

/**
 * 一份覆盖全部几何种类的 v8 文档（构件仍用坐标描述几何，交给构造核心落 joints）：
 *
 *  - frame 1 / 2 / 3：与旧夹具相同，覆盖共享端点 / 0.2 µm 尾差合并；
 *  - surface 4（四角面 shell）：4 个角点；
 *  - solid 5（tet4）：4 个顶点，引用体块截面 sec-4（只有 materialId）；
 *  - link 6：两个端点，分别与两个孤立结点坐标重合；
 *  - 材料 3 条（混凝土 / 钢材 / 钢筋），截面 4 条
 *    （frame uniform / SRC composite / surface / solid）；
 *  - 支座 7 / 8、显式编组 9（合法 nodeRefs）/ 10（悬空 nodeRefs）、样式 11
 *    （nodal / displacement / line / surface / face-pressure 五种锚点）。
 */
function fixture(options: { readonly tailDifference?: boolean } = {}): DocumentV8CoordinateSource {
  const tailDifference = options.tailDifference ?? true
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: 'v8 构造夹具',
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
        sectionId: 'sec-1',
        beta: 0.2,
      },
      {
        id: 2,
        kind: 'frame',
        points: [
          [6, 0, 0],
          [6, 4, 0],
        ],
        sectionId: 'sec-1',
        releases: { j: ['rv'] },
      },
      {
        id: 3,
        kind: 'frame',
        points: [
          // 尾差用例：与 frame 2 的终点只差 0.2 µm（必须按 1 µm 合并）。
          // 对拍需要**逐位相同**的 IR 时传 tailDifference:false。
          tailDifference ? [6, 4, 0.0000002] : [6, 4, 0],
          [0, 4, 0],
        ],
        sectionId: 'sec-1',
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
        sectionId: 'sec-3',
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
        sectionId: 'sec-4',
      },
    ],
    frameSections: [
      {
        id: 'sec-1',
        name: 'KL-1 300×600',
        family: 'frame',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 },
        ],
      },
      {
        id: 'sec-2',
        name: 'SRC 柱 600×600',
        family: 'frame',
        kind: 'composite',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.6, height: 0.6 },
          {
            id: 'part-2',
            role: 'steel',
            materialId: 'mat-2',
            shape: 'I',
            height: 0.4,
            flangeWidth: 0.2,
            webThickness: 0.01,
            flangeThickness: 0.02,
            bottomFlangeWidth: 0.2,
            bottomFlangeThickness: 0.02,
          },
        ],
        composite: { type: 'SRC' },
      },
    ],
    surfaceSections: [
      {
        id: 'sec-3',
        name: '楼板 120',
        family: 'surface',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.12, height: 0.12 },
        ],
        thickness: 0.12,
      },
    ],
    solidSections: [
      {
        id: 'sec-4',
        name: '体块 C30',
        family: 'solid',
        materialId: 'mat-1',
      },
    ],
    materials: [
      {
        id: 'mat-1',
        name: 'C30',
        kind: 'concrete',
        grade: 'C30',
        elastic: { E: 3e7, nu: 0.2, density: 24, alpha: 1.2e-5 },
      },
      {
        id: 'mat-2',
        name: 'Q355',
        kind: 'steel',
        grade: 'Q355',
        elastic: { E: 2.06e8, nu: 0.3, density: 78.5 },
      },
      {
        id: 'mat-3',
        name: 'HRB400',
        kind: 'rebar',
        grade: 'HRB400',
        elastic: { E: 2e8, nu: 0.3, density: 78.5 },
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

/* ───────────────────── v8 校验器的负向用例 ───────────────────── */

/**
 * 在构造出的 v8 夹具上打补丁；`id` 之类的联合类型在这里用运行时断言构造坏文档。
 *
 * 夹具仍用坐标描述几何（可读性最好），由构造核心一次性落成 v8。
 */
function constructedDoc(): ProjectDocumentV8 {
  return documentV8FromCoordinates(fixture()).document
}

/** B-11 单位防呆测试用：追加一条材料（不参与截面引用，只测材料校验）。 */
function unitGuardMaterial(
  kind: 'concrete' | 'steel' | 'rebar' | 'aluminum' | 'timber' | 'other',
  elastic: { readonly E: number; readonly density: number },
  design?: NonNullable<ProjectDocumentV8['materials'][number]['design']>,
): ProjectDocumentV8['materials'][number] {
  return {
    id: `mat-unit-${kind}`,
    name: `单位防呆 ${kind}`,
    kind,
    elastic: { E: elastic.E, nu: 0.3, density: elastic.density },
    ...(design === undefined ? {} : { design }),
  }
}

function withMembers(
  doc: ProjectDocumentV8,
  patch: (member: DocumentMemberV8) => DocumentMemberV8,
): ProjectDocumentV8 {
  return { ...doc, members: doc.members.map(patch) }
}

test('版本门禁：FORMAT_VERSION = 10；v9 / v8 / v7 / bio/v1 文档在打开边界直接拒绝', () => {
  assert.equal(FORMAT_VERSION, 10)
  assert.equal(CONVENTIONS, 'bio/v2')
  const makeLegacyDoc = (version: number, conventions = CONVENTIONS) =>
    ({
      formatVersion: version,
      guid: GUID,
      name: `v${version} 旧文档`,
      units: 'SI',
      conventions,
      specializations: [],
      codes: [],
      nextId: 1,
      nextJointId: 1,
      joints: [],
      members: [],
      frameSections: [],
      surfaceSections: [],
      materials: [],
      groups: [],
      patterns: [],
      loadCases: [],
      loadCombinations: [],
      analysisConfig: {
        discretization: {},
        assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
      },
    }) as unknown as ProjectDocumentV8

  for (const oldVersion of [7, 8, 9]) {
    const oldDoc = makeLegacyDoc(oldVersion)
    const direct = v8Report(oldDoc)
    assert.equal(direct.ok, false)
    assert.ok(
      direct.issues.some((issue) => issue.code === 'format-version-unsupported'),
      `validateProjectDocumentV8 必须拒绝 v${oldVersion}`,
    )

    const openIssues = validateDocumentForOpen(oldDoc)
    assert.ok(
      openIssues.some((issue) => issue.code === 'format-version-unsupported'),
      `打开边界必须拒绝 v${oldVersion}（ADR-0021 不做迁移）`,
    )
  }

  const v1ConventionsDoc = makeLegacyDoc(FORMAT_VERSION, 'bio/v1')
  const v1Report = v8Report(v1ConventionsDoc)
  assert.equal(v1Report.ok, false)
  const v1Issue = v1Report.issues.find((issue) => issue.code === 'conventions-mismatch')
  assert.equal(v1Issue?.severity, 'error', '打开边界必须以 error 拒绝 bio/v1')
})

test('v8 校验：构件引用不存在的 joint → member-joint-missing', () => {
  const doc = withMembers(constructedDoc(), (member) =>
    member.id === 1 ? { ...member, joints: [1, 99] } : member,
  )
  const report = v8Report(doc)
  assert.equal(report.ok, false)
  assert.ok(codesOf(report).includes('member-joint-missing'))
})

test('v8 校验：结点荷载 / 编组引用不存在的 joint → 各自的可操作错误码', () => {
  const base = constructedDoc()
  const pattern = base.patterns[0]
  assert.ok(pattern !== undefined)
  const nodal = pattern.loads.find((load) => load.kind === 'nodal')
  assert.ok(nodal !== undefined && nodal.kind === 'nodal')
  const withBadLoad: ProjectDocumentV8 = {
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
  assert.ok(codesInV8(withBadLoad).includes('load-joint-missing'))

  const group = base.groups.find((entry) => entry.id === 9)
  assert.ok(group !== undefined)
  const withBadGroup: ProjectDocumentV8 = {
    ...base,
    groups: base.groups.map((entry) =>
      entry.id === 9 ? { ...entry, jointIds: [1, 999] } : entry,
    ),
  }
  assert.ok(codesInV8(withBadGroup).includes('group-joint-missing'))
})

test('v8 校验：joint 坐标 NaN / joint id 重复 → 报问题且不抛异常', () => {
  const base = constructedDoc()
  const badCoords = {
    ...base,
    joints: base.joints.map((joint) =>
      joint.id === 1 ? { ...joint, coords: [Number.NaN, 0, 0] } : joint,
    ),
  } as ProjectDocumentV8
  assert.ok(codesInV8(badCoords).includes('joint-coords-invalid'))

  const duplicate = {
    ...base,
    joints: [...base.joints, { id: 1, coords: [0, 0, 0] }],
  } as ProjectDocumentV8
  assert.ok(codesInV8(duplicate).includes('joint-duplicate'))
})

test('v8 校验：interiorJoints 落在线段上 + t 递增 → 通过；不在线上 / 端点 / 乱序 → 各自错误码', () => {
  const base = constructedDoc()
  const member1 = base.members.find((member) => member.id === 1)
  assert.ok(member1 !== undefined)
  // (3,0,0) 落在 frame1 (0,0,0)→(6,0,0) 的内部。
  const onLine: ProjectDocumentV8 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [3, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15] } : member,
    ),
  }
  assertV8Ok(onLine, '合法内部连接点')

  const offLine: ProjectDocumentV8 = {
    ...onLine,
    joints: [...base.joints, { id: 15, coords: [3, 1, 0] }],
  }
  assert.ok(codesInV8(offLine).includes('member-interior-joint-not-on-member'))

  const atEndpoint: ProjectDocumentV8 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [0, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15] } : member,
    ),
  }
  assert.ok(codesInV8(atEndpoint).includes('member-interior-joint-at-endpoint'))

  const unsorted: ProjectDocumentV8 = {
    ...base,
    nextJointId: 17,
    joints: [...base.joints, { id: 15, coords: [4, 0, 0] }, { id: 16, coords: [2, 0, 0] }],
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, interiorJoints: [15, 16] } : member,
    ),
  }
  assert.ok(codesInV8(unsorted).includes('member-interior-joint-unsorted'))
})

test('v8 校验：双水位线各自独立，nextJointId 过小只报 next-joint-id-too-small', () => {
  const base = constructedDoc()
  assert.equal(base.nextJointId, 15)
  assert.equal(base.nextId, 12)
  assertV8Ok(base, '迁移夹具')

  const badJoint = { ...base, nextJointId: 3 }
  const report = v8Report(badJoint)
  assert.ok(codesOf(report).includes('next-joint-id-too-small'))
  assert.equal(codesOf(report).includes('next-id-too-small'), false, '两条水位线互不牵连')

  const badEntity = { ...base, nextId: 5 }
  const report2 = v8Report(badEntity)
  assert.ok(codesOf(report2).includes('next-id-too-small'))
  assert.equal(codesOf(report2).includes('next-joint-id-too-small'), false)
})

test('v8 校验：非法 / 缺失输入只报问题，不抛异常（畸形文档）', () => {
  const report = validateProjectDocumentV8({
    formatVersion: FORMAT_VERSION,
    joints: null,
    members: {},
    groups: [null],
    patterns: [{ id: 'bad', loads: [null, { kind: 'nodal', joint: 'x' }] }],
    nextId: Number.NaN,
    nextJointId: 0,
  } as unknown as ProjectDocumentV8)
  assert.equal(report.ok, false)
  const codes = report.issues.map((issue) => issue.code)
  assert.ok(codes.includes('document-malformed'))
  assert.ok(codes.includes('next-id-invalid'))
  assert.ok(codes.includes('next-joint-id-invalid'))
})

test('v8 校验：构件 sectionId 存在性 + family 匹配 + solid 不读截面', () => {
  const base = constructedDoc()

  // 框架构件引用不存在的框架截面。
  const dangling = withMembers(base, (member) =>
    member.id === 1 ? { ...member, sectionId: 'sec-999' } : member,
  )
  const danglingReport = v8Report(dangling)
  const missing = danglingReport.issues.find((issue) => issue.code === 'member-section-missing')
  assert.ok(missing, '引用了不存在的截面必须报 member-section-missing')
  assert.equal(missing.severity, 'error')
  assert.equal(missing.subject, 1)
  assert.match(missing.message, /sec-999/u)

  // 框架构件引用**面截面** sec-3 → 类型不匹配（不是"不存在"）。
  const wrongKind = withMembers(base, (member) =>
    member.id === 1 ? { ...member, sectionId: 'sec-3' } : member,
  )
  const mismatch = codesInV8(wrongKind)
  assert.ok(mismatch.includes('section-kind-mismatch'), `实际 ${mismatch.join('、')}`)
  assert.equal(mismatch.includes('member-section-missing'), false, '找到了但类别不对，不能报成"不存在"')

  // 面构件引用框架截面 sec-1 → 同一条规则的另一侧。
  const surfaceWrong = withMembers(base, (member) =>
    member.id === 4 ? { ...member, sectionId: 'sec-1' } : member,
  )
  assert.ok(codesInV8(surfaceWrong).includes('section-kind-mismatch'))

  // solid 引用**另一族**截面（框架 sec-1）→ family 不匹配（不是"不存在"）。
  const solidWrongFamily = withMembers(base, (member) =>
    member.id === 5 ? { ...member, sectionId: 'sec-1' } : member,
  )
  const solidMismatch = codesInV8(solidWrongFamily)
  assert.ok(solidMismatch.includes('section-kind-mismatch'), `实际 ${solidMismatch.join('、')}`)
  assert.equal(
    solidMismatch.includes('member-section-missing'),
    false,
    'solid 引用 frame 截面是 family 错，不能报成"不存在"',
  )

  // solid 缺 sectionId → 取不到材料（v8 删掉了 member.materialId）。
  const solidWithoutSection = withMembers(base, (member) => {
    if (member.id !== 5) return member
    const { sectionId: _sectionId, ...rest } = member
    return rest
  })
  const solidMissing = v8Report(solidWithoutSection).issues.find(
    (issue) => issue.code === 'member-section-missing' && issue.subject === 5,
  )
  assert.ok(solidMissing, 'solid 缺 sectionId 必须报 member-section-missing')
  assert.equal(solidMissing.severity, 'error')

  // solid 引用**不存在的体块截面** → 报"不存在体块截面"。
  const solidDangling = withMembers(base, (member) =>
    member.id === 5 ? { ...member, sectionId: 'sec-none' } : member,
  )
  const solidDanglingReport = v8Report(solidDangling)
  const solidDanglingIssue = solidDanglingReport.issues.find(
    (issue) => issue.code === 'member-section-missing' && issue.subject === 5,
  )
  assert.ok(solidDanglingIssue)
  assert.match(solidDanglingIssue.message, /体块截面/u)

  // frame 构件缺 sectionId：v8 没有 member.materialId，没有截面就取不到 E。
  const withoutSection = withMembers(base, (member) => {
    if (member.id !== 1) return member
    const { sectionId: _sectionId, ...rest } = member
    return rest
  })
  const noSection = v8Report(withoutSection).issues.find(
    (issue) => issue.code === 'member-section-missing' && issue.subject === 1,
  )
  assert.ok(noSection, 'frame 构件缺 sectionId 必须报 member-section-missing')
  assert.equal(noSection.severity, 'error')

  // 数字 id（v7 口径）必须被显式拒绝，而不是静默当成不存在。
  const numeric = withMembers(base, (member) =>
    member.id === 1 ? ({ ...member, sectionId: 1 } as unknown as DocumentMemberV8) : member,
  )
  assert.ok(codesInV8(numeric).includes('member-section-id-invalid'))
})

test('v8 校验：solidSections family / materialId 引用（体块的材料来源）', () => {
  const base = constructedDoc()
  assertV8Ok(base, '体块截面 sec-4 指向 mat-1')

  const withSolidSections = (
    solidSections: ProjectDocumentV8['solidSections'],
  ): ProjectDocumentV8 => ({ ...base, solidSections, cableSections: [] })

  // 不存在的材料 → section-material-missing（体块没有别的 E 来源）。
  const danglingMaterial = withSolidSections([
    { id: 'sec-4', name: '体块', family: 'solid', materialId: 'mat-999' },
  ])
  const materialIssue = v8Report(danglingMaterial).issues.find(
    (issue) => issue.code === 'section-material-missing',
  )
  assert.ok(materialIssue, 'solidSections 引用不存在的材料必须报 section-material-missing')
  assert.equal(materialIssue.severity, 'error')

  // family 写错（把 frame 截面放进 solidSections）→ section-family-invalid。
  const wrongFamily = withSolidSections([
    {
      id: 'sec-4',
      name: '体块',
      family: 'solid',
      materialId: 'mat-1',
    },
    { ...base.frameSections[0]!, id: 'sec-5' } as unknown as ProjectDocumentV8['solidSections'][number],
  ])
  assert.ok(codesInV8(wrongFamily).includes('section-family-invalid'))

  // id 与 frame 截面重复 → section-duplicate（三族共享一个 id 空间）。
  const duplicate = withSolidSections([
    { id: 'sec-1', name: '体块', family: 'solid', materialId: 'mat-1' },
  ])
  assert.ok(codesInV8(duplicate).includes('section-duplicate'))

  // materialId 缺失 / 非字符串 → section-material-missing。
  const noMaterial = withSolidSections([
    { id: 'sec-4', name: '体块', family: 'solid' } as unknown as ProjectDocumentV8['solidSections'][number],
  ])
  assert.ok(codesInV8(noMaterial).includes('section-material-missing'))
})

test('v8 校验：材料 id 唯一 / kind 合法 / elastic 数值有限', () => {
  const base = constructedDoc()
  const withMaterials = (materials: ProjectDocumentV8['materials']): ProjectDocumentV8 => ({
    ...base,
    materials,
  })

  const duplicate = withMaterials([...base.materials, { ...base.materials[0]! }])
  assert.ok(codesInV8(duplicate).includes('material-duplicate'))

  const badKind = withMaterials([
    { ...base.materials[0]!, kind: 'plastic' as never },
  ])
  assert.ok(codesInV8(badKind).includes('material-kind-invalid'))

  const badE = withMaterials([
    { ...base.materials[0]!, elastic: { ...base.materials[0]!.elastic, E: 0 } },
  ])
  assert.ok(codesInV8(badE).includes('material-elastic-invalid'))

  const badNu = withMaterials([
    { ...base.materials[0]!, elastic: { ...base.materials[0]!.elastic, nu: 0.5 } },
  ])
  assert.ok(codesInV8(badNu).includes('material-elastic-invalid'))

  const massless = withMaterials([
    { ...base.materials[0]!, elastic: { ...base.materials[0]!.elastic, density: 0 } },
  ])
  assert.equal(
    codesInV8(massless).includes('material-elastic-invalid'),
    false,
    'density=0 是显式无质量材料，不能报错',
  )

  const badDensity = withMaterials([
    { ...base.materials[0]!, elastic: { ...base.materials[0]!.elastic, density: -1 } },
  ])
  assert.ok(codesInV8(badDensity).includes('material-elastic-invalid'))

  // 错误路径可读：subject 指向 materials[i].elastic.E。
  const report = v8Report(badE)
  const issue = report.issues.find((candidate) => candidate.code === 'material-elastic-invalid')
  assert.equal(issue?.subject, 'materials[0].elastic.E')
})

test('B-11：E 按 Pa 填入（≥1e9 kPa）报 error；other 不误伤', () => {
  const base = constructedDoc()
  const suspects = [
    ['concrete', 3e10],
    ['steel', 2.06e11],
    ['rebar', 2e11],
    ['aluminum', 7e10],
    ['timber', 1e10],
  ] as const
  const document: ProjectDocumentV8 = {
    ...base,
    materials: [
      ...base.materials,
      ...suspects.map(([kind, E]) => unitGuardMaterial(kind, { E, density: 24 })),
      // other 不按任何单位防呆口径拦截（自定义材料可能来自别的单位体系）。
      unitGuardMaterial('other', { E: 3e10, density: 2500 }),
    ],
  }
  const report = v8Report(document)
  const issues = report.issues.filter((issue) => issue.code === 'material-elastic-E-pa-suspect')
  assert.equal(
    issues.length,
    suspects.length,
    `应报 ${suspects.length} 条 E 量级错误，实际：${report.issues.map((i) => i.code).join('、')}`,
  )
  assert.ok(issues.every((issue) => issue.severity === 'error'))

  // 基材 3 条之后依次追加：concrete=3、steel=4、rebar=5、aluminum=6、timber=7、other=8。
  assert.equal(
    report.issues.some(
      (issue) => issue.code === 'material-elastic-E-pa-suspect' && issue.subject === 'materials[8].elastic.E',
    ),
    false,
    'other 的 E 不应被单位防呆拦截',
  )
  const steelIssue = issues.find((issue) => issue.subject === 'materials[4].elastic.E')
  assert.ok(steelIssue)
  assert.match(steelIssue.message, /206000000000/, '消息必须给出实际值')
  assert.match(steelIssue.message, /206000000/, '消息必须给出 ÷1000 后的建议值')
  assert.match(steelIssue.message, /kPa/)
  assert.match(steelIssue.message, /ADR-0059/)
})

test('B-11：density 按 kg/m³ 填入（重度字段）报 error；other 不误伤', () => {
  const base = constructedDoc()
  const suspects = [
    ['concrete', 2500],
    ['steel', 7850],
    ['rebar', 7850],
    ['aluminum', 2700],
    ['timber', 500],
  ] as const
  const document: ProjectDocumentV8 = {
    ...base,
    materials: [
      ...base.materials,
      ...suspects.map(([kind, density]) => unitGuardMaterial(kind, { E: 3e7, density })),
      unitGuardMaterial('other', { E: 3e7, density: 2500 }),
    ],
  }
  const report = v8Report(document)
  const issues = report.issues.filter(
    (issue) => issue.code === 'material-elastic-density-kg-suspect',
  )
  assert.equal(
    issues.length,
    suspects.length,
    `应报 ${suspects.length} 条 density 量级错误，实际：${report.issues.map((i) => i.code).join('、')}`,
  )
  assert.ok(issues.every((issue) => issue.severity === 'error'))
  assert.equal(
    report.issues.some(
      (issue) =>
        issue.code === 'material-elastic-density-kg-suspect' &&
        issue.subject === 'materials[8].elastic.density',
    ),
    false,
    'other 的 density 不应被单位防呆拦截',
  )
  const concreteIssue = issues.find(
    (issue) => issue.subject === 'materials[3].elastic.density',
  )
  assert.ok(concreteIssue)
  assert.match(concreteIssue.message, /2500/, '消息必须给出实际值')
  assert.match(concreteIssue.message, /24\.5166/, '消息必须给出 kg/m³ → kN/m³ 的换算值')
  assert.match(concreteIssue.message, /kg\/m³/)
  assert.match(concreteIssue.message, /kN\/m³/)
  assert.match(concreteIssue.message, /ADR-0059/)
  // 合法重度（基材 concrete 24 / steel 78.5 / rebar 78.5）不得被误报。
  assert.equal(
    issues.some((issue) =>
      /^materials\[[0-2]\]\.elastic\.density$/.test(String(issue.subject ?? '')),
    ),
    false,
  )
})

test('B-11：design 强度按 Pa 填入报 error；合法 kPa 值不误伤', () => {
  const base = constructedDoc()
  const suspectDocument: ProjectDocumentV8 = {
    ...base,
    materials: [
      ...base.materials,
      unitGuardMaterial('concrete', { E: 3e7, density: 25 }, { fc: 1.43e7 }),
      unitGuardMaterial('steel', { E: 2.06e8, density: 78.5 }, { fy: 3.55e8 }),
      unitGuardMaterial('timber', { E: 1e7, density: 5 }, { fm: 1.7e7 }),
      // other 不检查。
      unitGuardMaterial('other', { E: 3e7, density: 25 }, { fy: 3.55e8 }),
    ],
  }
  const suspectReport = v8Report(suspectDocument)
  const suspectIssues = suspectReport.issues.filter(
    (issue) => issue.code === 'material-design-strength-pa-suspect',
  )
  assert.equal(
    suspectIssues.length,
    3,
    `应报 3 条 design 强度量级错误，实际：${suspectReport.issues.map((i) => i.code).join('、')}`,
  )
  assert.ok(suspectIssues.every((issue) => issue.severity === 'error'))
  assert.match(suspectIssues[0]!.message, /kPa/)
  assert.match(suspectIssues[0]!.message, /ADR-0059/)
  assert.match(suspectIssues[0]!.message, /÷ 1000|Pa/)

  const legalDocument: ProjectDocumentV8 = {
    ...base,
    materials: [
      ...base.materials,
      unitGuardMaterial('concrete', { E: 3e7, density: 25 }, { fc: 1.43e4 }),
      unitGuardMaterial('steel', { E: 2.06e8, density: 78.5 }, { fy: 3.55e5 }),
      unitGuardMaterial('timber', { E: 1e7, density: 5 }, { fm: 1.7e4 }),
      unitGuardMaterial('aluminum', { E: 7e7, density: 27 }, { fy: 2.4e5 }),
    ],
  }
  const legalReport = v8Report(legalDocument)
  assert.equal(
    legalReport.issues.some((issue) => issue.code === 'material-design-strength-pa-suspect'),
    false,
    '合法 kPa 设计强度不应被误报',
  )
  assert.equal(
    legalReport.issues.some((issue) => issue.code === 'material-elastic-E-pa-suspect'),
    false,
    '合法 kPa 弹性模量不应被误报',
  )
  assert.equal(
    legalReport.issues.some((issue) => issue.code === 'material-elastic-density-kg-suspect'),
    false,
    '合法重度不应被误报',
  )
})

test('v8 校验：timber 材料、顺纹设计强度与 role=other 兼容', () => {
  const base = constructedDoc()
  const timber = {
    id: 'mat-timber',
    name: 'TC17',
    kind: 'timber' as const,
    grade: 'TC17',
    elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 },
    design: { ft0: 10e3, fc0: 16e3, fm: 17e3, fv: 1.7e3 },
  }
  const baseFrame = base.frameSections[0]!
  const timberPart = {
    id: 'part-1',
    role: 'other' as const,
    materialId: 'mat-timber',
    shape: 'rect' as const,
    width: 0.3,
    height: 0.6,
  }
  const withTimber: ProjectDocumentV8 = {
    ...base,
    materials: [...base.materials, timber],
    frameSections: [
      { ...baseFrame, id: 'sec-timber', name: '木梁 300×600', parts: [timberPart] },
      ...base.frameSections,
    ],
  }
  assertV8Ok(withTimber, 'timber 材料 + role=other')

  // 木材顺纹设计强度同样必须是非负有限数（kPa）。
  const badStrength: ProjectDocumentV8 = {
    ...withTimber,
    materials: [
      ...base.materials,
      { ...timber, design: { ...timber.design, fm: -1 } },
    ],
  }
  assert.ok(codesInV8(badStrength).includes('material-design-invalid'))

  // role=steel 只能引用 steel；timber 不能借其它角色绕过 role↔kind 校验。
  const badRole: ProjectDocumentV8 = {
    ...withTimber,
    frameSections: [
      { ...baseFrame, id: 'sec-timber', name: '木梁 300×600', parts: [{ ...timberPart, role: 'steel' }] },
      ...base.frameSections,
    ],
  }
  assert.ok(codesInV8(badRole).includes('part-role-material-mismatch'))
})

test('v8 校验：part 非空 / id 截面内唯一 / 材料引用 / role↔kind 兼容 / 几何正数', () => {
  const base = constructedDoc()
  const frameSection = base.frameSections[0]!
  const uniformPart = frameSection.parts[0]!
  const withParts = (parts: ProjectDocumentV8['frameSections'][number]['parts']): ProjectDocumentV8 => ({
    ...base,
    frameSections: [{ ...frameSection, parts }, ...base.frameSections.slice(1)],
  })

  assert.ok(codesInV8(withParts([])).includes('section-parts-invalid'))
  assert.ok(
    codesInV8(withParts([uniformPart, { ...uniformPart }])).includes('part-duplicate'),
  )

  const danglingMaterial = withParts([{ ...uniformPart, materialId: 'mat-999' }])
  const materialIssue = v8Report(danglingMaterial).issues.find(
    (candidate) => candidate.code === 'part-material-missing',
  )
  assert.ok(materialIssue, 'part 引用不存在的材料必须报 part-material-missing')
  assert.equal(materialIssue.subject, 'frameSections[0].parts[0].materialId')

  // role=concrete 只能引用 concrete 材料；mat-2 是 steel。
  const badRole = withParts([{ ...uniformPart, materialId: 'mat-2' }])
  assert.ok(codesInV8(badRole).includes('part-role-material-mismatch'))

  const badGeometry = withParts([{ ...uniformPart, width: 0 } as never])
  assert.ok(codesInV8(badGeometry).includes('part-geometry-invalid'))

  // rebar-layer：positions 长度必须 = barCount。
  const rebarPart = {
    id: 'part-1',
    role: 'rebar' as const,
    materialId: 'mat-3',
    shape: 'rebar-layer' as const,
    barDiameter: 0.02,
    barCount: 4,
    positions: [[0, 0]] as const,
  }
  const rebarBad = withParts([rebarPart] as never)
  assert.ok(codesInV8(rebarBad).includes('part-rebar-positions-invalid'))
})

test('v8 校验：T / 槽钢 / 角钢 / Z 形 part 合法；壁厚交叠与 polygon 显式拒绝', () => {
  const base = constructedDoc()
  const frameSection = base.frameSections[0]!
  const withParts = (parts: ProjectDocumentV8['frameSections'][number]['parts']): ProjectDocumentV8 => ({
    ...base,
    frameSections: [{ ...frameSection, parts }, ...base.frameSections.slice(1)],
  })
  const steel = { id: 'part-1', role: 'steel' as const, materialId: 'mat-2' }

  const validParts = [
    { ...steel, shape: 'tee' as const, height: 0.3, flangeWidth: 0.2, webThickness: 0.01, flangeThickness: 0.015 },
    { ...steel, shape: 'channel' as const, height: 0.2, flangeWidth: 0.073, webThickness: 0.007, flangeThickness: 0.011 },
    { ...steel, shape: 'angle' as const, legA: 0.1, legB: 0.08, thickness: 0.01 },
    { ...steel, shape: 'zed' as const, height: 0.2, flangeWidth: 0.07, webThickness: 0.0025, flangeThickness: 0.0025 },
  ] as const
  for (const part of validParts) {
    assert.deepEqual(
      codesOf(v8Report(withParts([part]))),
      [],
      `${part.shape} 的合法几何不应报 error`,
    )
  }

  // 壁厚交叠：T 的 tf ≥ h、槽/Z 的 2tf ≥ h 都让腹板净高为 0 / 负。
  const teeOverlap = withParts([
    { ...steel, shape: 'tee', height: 0.3, flangeWidth: 0.2, webThickness: 0.01, flangeThickness: 0.3 },
  ])
  const teeIssue = v8Report(teeOverlap).issues.find((candidate) => candidate.code === 'part-geometry-invalid')
  assert.ok(teeIssue, 'T 形翼缘厚 ≥ 截面高必须报 part-geometry-invalid')
  assert.match(teeIssue.message, /h − tf/u)

  const channelOverlap = withParts([
    { ...steel, shape: 'channel', height: 0.2, flangeWidth: 0.073, webThickness: 0.007, flangeThickness: 0.1 },
  ])
  assert.ok(codesInV8(channelOverlap).includes('part-geometry-invalid'))

  const zedOverlap = withParts([
    { ...steel, shape: 'zed', height: 0.2, flangeWidth: 0.07, webThickness: 0.0025, flangeThickness: 0.1 },
  ])
  assert.ok(codesInV8(zedOverlap).includes('part-geometry-invalid'))

  // 翼缘伸不出腹板。
  const shortFlange = withParts([
    { ...steel, shape: 'channel', height: 0.2, flangeWidth: 0.005, webThickness: 0.007, flangeThickness: 0.011 },
  ])
  assert.ok(codesInV8(shortFlange).includes('part-geometry-invalid'))

  // 角钢肢厚 > 肢长 → 两肢交叠。
  const angleOverlap = withParts([
    { ...steel, shape: 'angle', legA: 0.1, legB: 0.08, thickness: 0.09 },
  ])
  assert.ok(codesInV8(angleOverlap).includes('part-geometry-invalid'))

  // polygon：v8 明确不支持，错误必须点名且说明不会静默当矩形 / 箱形。
  const polygon = withParts([
    { ...steel, shape: 'polygon' } as never,
  ])
  const polygonIssue = v8Report(polygon).issues.find(
    (candidate) => candidate.code === 'part-polygon-unsupported',
  )
  assert.ok(polygonIssue, 'polygon 必须报 part-polygon-unsupported')
  assert.match(polygonIssue.message, /不会静默按矩形 \/ 箱形处理/u)
})

test('v10 校验：I 截面六尺寸必填 / 正数 / 翼缘≥腹板 / 腹板净高 > 0（不等翼缘合法）', () => {
  const base = constructedDoc()
  const frameSection = base.frameSections[0]!
  const withParts = (parts: ProjectDocumentV8['frameSections'][number]['parts']): ProjectDocumentV8 => ({
    ...base,
    frameSections: [{ ...frameSection, parts }, ...base.frameSections.slice(1)],
  })
  const steel = { id: 'part-1', role: 'steel' as const, materialId: 'mat-2' }
  const validI = {
    ...steel,
    shape: 'I' as const,
    height: 0.4,
    flangeWidth: 0.3,
    webThickness: 0.01,
    flangeThickness: 0.02,
    bottomFlangeWidth: 0.15,
    bottomFlangeThickness: 0.03,
  }
  assert.deepEqual(
    codesOf(v8Report(withParts([validI]))),
    [],
    '六尺寸齐全的不等翼缘 I 应合法',
  )

  // 缺下翼缘宽 / 厚（v9 旧字段）被拒绝：每个字段都报。
  const { bottomFlangeWidth: _missingWidth, ...withoutWidth } = validI
  void _missingWidth
  const missingWidthCodes = codesOf(v8Report(withParts([withoutWidth] as never)))
  assert.ok(missingWidthCodes.includes('part-geometry-invalid'))
  const { bottomFlangeThickness: _missingThickness, ...withoutThickness } = validI
  void _missingThickness
  assert.ok(
    codesOf(v8Report(withParts([withoutThickness] as never))).includes('part-geometry-invalid'),
  )

  // 六个尺寸任一非正（0 / 负数）都报。
  for (const field of [
    'height',
    'flangeWidth',
    'webThickness',
    'flangeThickness',
    'bottomFlangeWidth',
    'bottomFlangeThickness',
  ] as const) {
    for (const bad of [0, -0.01]) {
      const codes = codesOf(v8Report(withParts([{ ...validI, [field]: bad }] as never)))
      assert.ok(
        codes.includes('part-geometry-invalid'),
        `${field}=${bad} 必须报 part-geometry-invalid`,
      )
    }
  }

  // 上 / 下翼缘宽必须 ≥ 腹板厚。
  assert.ok(
    codesOf(v8Report(withParts([{ ...validI, flangeWidth: 0.005 }] as never))).includes(
      'part-geometry-invalid',
    ),
  )
  assert.ok(
    codesOf(v8Report(withParts([{ ...validI, bottomFlangeWidth: 0.005 }] as never))).includes(
      'part-geometry-invalid',
    ),
  )

  // 腹板净高 h − tf − tfb 必须 > 0。
  const overlap = withParts([
    { ...validI, height: 0.03, flangeThickness: 0.02, bottomFlangeThickness: 0.015 },
  ] as never)
  const overlapIssue = v8Report(overlap).issues.find(
    (candidate) => candidate.code === 'part-geometry-invalid',
  )
  assert.ok(overlapIssue, '腹板净高 ≤ 0 必须报 part-geometry-invalid')
  assert.match(overlapIssue.message, /h − tf − tfb/u)
})

test('v8 校验：通用 part 用显式 A/J/Iv/Iw，非正特性被拒', () => {
  const base = constructedDoc()
  const frameSection = base.frameSections[0]!
  const uniformPart = frameSection.parts[0]!
  const withParts = (parts: ProjectDocumentV8['frameSections'][number]['parts']): ProjectDocumentV8 => ({
    ...base,
    frameSections: [{ ...frameSection, parts }, ...base.frameSections.slice(1)],
  })
  const general = {
    id: 'part-1',
    role: uniformPart.role,
    materialId: uniformPart.materialId,
    shape: 'general' as const,
    A: 0.72,
    Iv: 0.02,
    Iw: 0.04,
    J: 0.03,
    Asv: 0.6,
    Asw: 0.6,
    h: 0.6,
  }
  assert.deepEqual(codesOf(v8Report(withParts([general]))), [])
  const badJ = withParts([{ ...general, J: 0 }])
  assert.ok(codesInV8(badJ).includes('part-geometry-invalid'))
})

test('v8 校验：uniform 恰好 1 part / composite ≥2 part 且 type 与构成一致', () => {
  const base = constructedDoc()
  const uniform = base.frameSections[0]!
  const composite = base.frameSections[1]!

  // uniform 两个 part。
  const uniformTwo = {
    ...base,
    frameSections: [{ ...uniform, parts: [...uniform.parts, uniform.parts[0]!] }, composite],
  }
  assert.ok(codesInV8(uniformTwo).includes('section-parts-count-invalid'))

  // composite 只有 1 个 part。
  const compositeOne = {
    ...base,
    frameSections: [uniform, { ...composite, parts: [composite.parts[0]!] }],
  }
  assert.ok(codesInV8(compositeOne).includes('section-parts-count-invalid'))

  // composite 缺 meta。
  const { composite: _omitted, ...noMetaSection } = composite
  void _omitted
  const noMeta = {
    ...base,
    frameSections: [uniform, noMetaSection],
  }
  assert.ok(codesInV8(noMeta).includes('section-composite-meta-missing'))

  // SRC 缺混凝土 part。
  const srcNoConcrete = {
    ...base,
    frameSections: [
      uniform,
      { ...composite, parts: [{ ...composite.parts[1]! }] },
    ],
  }
  assert.ok(codesInV8(srcNoConcrete).includes('section-composite-composition-invalid'))

  // CFST 至少 tube + concrete。
  const cfstWrong = {
    ...base,
    frameSections: [uniform, { ...composite, composite: { type: 'CFST' as const } }],
  }
  assert.ok(codesInV8(cfstWrong).includes('section-composite-composition-invalid'))
})

test('v8 校验：组合截面参考材料悬空 → error；省略 → 可见 warning（派生回退 parts[0]）', () => {
  const base = constructedDoc()
  const uniform = base.frameSections[0]!
  const composite = base.frameSections[1]!

  // 参考材料悬空：换算基准不存在，派生无法算 n_i = E_i/E_ref。
  const dangling = {
    ...base,
    frameSections: [
      uniform,
      {
        ...composite,
        composite: { type: 'SRC' as const, referenceMaterialId: 'mat-999' },
      },
    ],
  }
  const missing = v8Report(dangling).issues.find(
    (candidate) => candidate.code === 'section-reference-material-missing',
  )
  assert.ok(missing, '悬空参考材料必须报 section-reference-material-missing')
  assert.equal(missing.severity, 'error')

  // 省略 referenceMaterialId 是类型契约允许的回退（parts[0]），但必须可见：
  // 换算基准会改变 EA/EI 的数值，不能让用户以为"没填 = 没基准"。
  const defaulted = v8Report(base).issues.find(
    (candidate) => candidate.code === 'section-reference-material-defaulted',
  )
  assert.ok(defaulted, '省略参考材料必须给 section-reference-material-defaulted')
  assert.equal(defaulted.severity, 'warning')
  assert.match(defaulted.message, /parts\[0\]\.materialId/u)

  // parts 材料 kind 与 role 错配：steel role 指向混凝土材料。
  const wrongKind = {
    ...base,
    frameSections: [
      uniform,
      {
        ...composite,
        parts: [composite.parts[0]!, { ...composite.parts[1]!, materialId: 'mat-1' }],
      },
    ],
  }
  assert.ok(
    codesInV8(wrongKind).includes('part-role-material-mismatch'),
    'role=steel 引用 concrete 材料必须报 part-role-material-mismatch',
  )
})

test('v8 校验：surface 恰好 1 个 rect/circle part，且 thickness 与几何一致', () => {
  const base = constructedDoc()
  const surface = base.surfaceSections[0]!
  assertV8Ok(base, '合法 surface 截面')

  const twoParts = {
    ...base,
    surfaceSections: [{ ...surface, parts: [...surface.parts, surface.parts[0]!] }],
  }
  assert.ok(codesInV8(twoParts).includes('section-parts-count-invalid'))

  const wrongShape = {
    ...base,
    surfaceSections: [
      {
        ...surface,
        parts: [
          {
            id: 'part-1',
            role: 'steel' as const,
            materialId: 'mat-2',
            shape: 'I' as const,
            height: 0.2,
            flangeWidth: 0.1,
            webThickness: 0.01,
            flangeThickness: 0.01,
            bottomFlangeWidth: 0.1,
            bottomFlangeThickness: 0.01,
          },
        ],
      },
    ],
  }
  assert.ok(codesInV8(wrongShape).includes('surface-part-shape-invalid'))

  const badThickness = {
    ...base,
    surfaceSections: [{ ...surface, thickness: 0.2 }],
  }
  assert.ok(codesInV8(badThickness).includes('surface-thickness-mismatch'))

  // circle：thickness 必须等于直径。
  const circle = {
    ...base,
    surfaceSections: [
      {
        ...surface,
        parts: [
          { id: 'part-1', role: 'concrete' as const, materialId: 'mat-1', shape: 'circle' as const, diameter: 0.3 },
        ],
        thickness: 0.2,
      },
    ],
  }
  assert.ok(codesInV8(circle).includes('surface-thickness-mismatch'))
})

test('v8 校验：变截面桩号引用不存在的框架截面 → member-section-missing', () => {
  const base = constructedDoc()
  const doc = withMembers(base, (member) =>
    member.id === 1
      ? {
          ...member,
          taper: {
            kind: 'linear' as const,
            stations: [
              { at: 0, sectionId: 'sec-999' },
              { at: 1, sectionId: 'sec-1' },
            ],
          },
        }
      : member,
  )
  const report = v8Report(doc)
  const issue = report.issues.find((candidate) => candidate.code === 'member-section-missing')
  assert.ok(issue, '变截面桩号引用悬空截面必须报 member-section-missing')
  assert.match(issue.message, /taper\.stations\[0\]/u)
})

test('v8 校验：合法 taper 的构件不需要顶层 sectionId', () => {
  const base = constructedDoc()
  const doc = withMembers(base, (member) => {
    if (member.id !== 1) return member
    const { sectionId: _sectionId, ...rest } = member
    return {
      ...rest,
      taper: {
        kind: 'linear' as const,
        stations: [
          { at: 0, sectionId: 'sec-1' },
          { at: 1, sectionId: 'sec-1' },
        ],
      },
    }
  })
  const issues = v8Report(doc).issues
  assert.equal(
    issues.some((issue) => issue.code === 'member-section-missing'),
    false,
    'taper.stations 已是截面来源，缺顶层 sectionId 不能报缺截面',
  )
})

test('v8 校验：刚性连接锚到孤立 joint → rigid-link-anchor-missing（派生建不出结点）', () => {
  const base = constructedDoc()
  const doc: ProjectDocumentV8 = {
    ...base,
    nextJointId: 16,
    // joint 15 不属于任何构件 → 派生不会给它建结点，MPC 无处可落。
    joints: [...base.joints, { id: 15, coords: [50, 50, 50] }],
    rigidLinks: [{ id: 12, master: base.joints[0]!.id, slave: 15 }],
    nextId: 13,
  }
  const codes = codesInV8(doc)
  assert.ok(codes.includes('rigid-link-anchor-missing'), `实际 ${codes.join('、')}`)
})

test('v8 校验：Link 两端同 joint（自连接）只 warning，不是 error', () => {
  const base = constructedDoc()
  const link = base.members.find((member) => member.kind === 'link')
  assert.ok(link, '夹具包含一条 link')
  const first = link.joints[0]
  assert.ok(first !== undefined)
  const doc = withMembers(base, (member) =>
    member.kind === 'link' ? { ...member, joints: [first, first] } : member,
  )
  const report = v8Report(doc)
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

test('v8 校验：solid 6 个 joint 是计划预留的楔形个数，契约层接受（派生层尚未接通）', () => {
  const base = constructedDoc()
  const solid = base.members.find((member) => member.id === 5)
  assert.ok(solid !== undefined)
  // 追加两个结点，把 tet4 变成"6 点"（几何本身不再有意义，本用例只验个数契约）。
  const doc: ProjectDocumentV8 = {
    ...base,
    nextJointId: 17,
    joints: [...base.joints, { id: 15, coords: [20, 0, 0] }, { id: 16, coords: [20, 1, 0] }],
    members: base.members.map((member) =>
      member.id === 5 ? { ...member, joints: [...member.joints, 15, 16] } : member,
    ),
  }
  const report = v8Report(doc)
  assert.equal(
    report.issues.some((issue) => issue.code === 'member-joints-count-invalid'),
    false,
    '6 点是契约层预留值，不应报个数错误',
  )
})

/* ═══════════════════ ADR-0057：支座 = 结点属性 + 结点局部轴 ═══════════════════ */

/** R45 基：绕全局 Z 转 45° 的右手单位正交基。 */
function r45Axes(): LocalAxes {
  return {
    x: [Math.SQRT1_2, Math.SQRT1_2, 0],
    y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
    z: [0, 0, 1],
  }
}

function v8Registries() {
  return { specializations: new StructSpecializationRegistry() }
}

test('v8 校验：残留 supports 字段 → joint-support-attribute-required（空数组也拒绝）', () => {
  const base = constructedDoc()
  for (const supports of [[], [{ id: 7, joint: 1, preset: 'fixed' }]] as const) {
    const doc = { ...base, supports } as unknown as ProjectDocumentV8
    const issue = v8Report(doc).issues.find(
      (candidate) => candidate.code === 'joint-support-attribute-required',
    )
    assert.ok(issue, `supports=${JSON.stringify(supports)} 必须被显式拒绝，不能静默忽略`)
    assert.equal(issue.severity, 'error')
    assert.equal(issue.subject, 'supports')
    assert.match(issue.message, /支座已改为结点属性/u)
  }
})

test('v8 校验：Joint.mass 必须是 6 个有限非负数且至少一个非零', () => {
  const base = constructedDoc()
  const withMass = (mass: unknown): ProjectDocumentV8 =>
    ({
      ...base,
      joints: base.joints.map((joint) =>
        joint.id === 1 ? { ...joint, mass: mass as never } : joint,
      ),
    })
  const valid = codesInV8(withMass([1000, 0, 0, 0, 0, 0]))
  assert.equal(valid.includes('joint-mass-invalid'), false)
  assert.equal(valid.includes('joint-mass-zero'), false)
  assert.ok(codesInV8(withMass([1, -1, 0, 0, 0, 0])).includes('joint-mass-invalid'))
  assert.ok(codesInV8(withMass([0, 0, 0, 0, 0, 0])).includes('joint-mass-zero'))
  assert.ok(codesInV8(withMass([1, 0, 0])).includes('joint-mass-invalid'))
})

test('v8 校验：节点荷载 / 强制位移带位置键 → nodal-load-position-removed / displacement-load-position-removed', () => {
  const base = constructedDoc()
  const pattern = base.patterns[0]
  assert.ok(pattern !== undefined)
  const doc = {
    ...base,
    patterns: [
      {
        ...pattern,
        loads: [
          { kind: 'nodal', joint: 1, components: { fz: -1000 }, member: 1, end: 'j' },
          { kind: 'displacement', joint: 1, components: { ux: 0.001 }, at: 0.5 },
        ],
      },
    ],
  } as unknown as ProjectDocumentV8
  const codes = codesInV8(doc)
  assert.ok(codes.includes('nodal-load-position-removed'), `实际 ${codes.join('、')}`)
  assert.ok(codes.includes('displacement-load-position-removed'), `实际 ${codes.join('、')}`)
})

test('v8 校验：joint csys 形状 / 单位 / 正交 / 右手 → joint-csys-* 四类错误', () => {
  const base = constructedDoc()
  const withCsys = (csys: unknown): ProjectDocumentV8 =>
    ({
      ...base,
      joints: base.joints.map((joint) =>
        joint.id === 1 ? { ...joint, csys: csys as LocalAxes } : joint,
      ),
    }) as ProjectDocumentV8

  const malformed = codesInV8(withCsys({ x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] }))
  assert.ok(malformed.includes('joint-csys-invalid'), `实际 ${malformed.join('、')}`)

  const axes = r45Axes()
  const scaled = { ...axes, x: [axes.x[0] * (1 + 1e-6), axes.x[1] * (1 + 1e-6), axes.x[2]] }
  const notUnit = codesInV8(withCsys(scaled))
  assert.ok(notUnit.includes('joint-csys-not-unit'), `实际 ${notUnit.join('、')}`)
  assert.equal(notUnit.includes('joint-csys-not-orthogonal'), false, '等比例放大不改变点积')

  const skewed = { ...axes, y: [0, 1, 0] as const }
  assert.ok(codesInV8(withCsys(skewed)).includes('joint-csys-not-orthogonal'))

  const leftHanded = { ...axes, y: [Math.SQRT1_2, -Math.SQRT1_2, 0] as const }
  const left = codesInV8(withCsys(leftHanded))
  assert.ok(left.includes('joint-csys-left-handed'), `实际 ${left.join('、')}`)
  assert.equal(left.includes('joint-csys-not-orthogonal'), false, '取反一轴不破坏正交性')
})

test('v8 校验：纯板 / 纯膜 + joint csys → joint-csys-plate-membrane-unsupported', () => {
  const base = constructedDoc()
  const doc: ProjectDocumentV8 = {
    ...base,
    members: base.members.map((member) =>
      member.id === 4 ? { ...member, surface: { behavior: 'plate' as const } } : member,
    ),
    joints: base.joints.map((joint) =>
      joint.id === 1 ? { ...joint, csys: r45Axes() } : joint,
    ),
  }
  const codes = codesInV8(doc)
  assert.ok(codes.includes('joint-csys-plate-membrane-unsupported'), `实际 ${codes.join('、')}`)
})

test('documentV8FromCoordinates：产出 v10；I part 缺下翼缘按等翼缘补齐，显式下翼缘保留', () => {
  const base = fixture()
  const iPartWithoutBottom = {
    id: 'part-1',
    role: 'steel',
    materialId: 'mat-2',
    shape: 'I',
    height: 0.4,
    flangeWidth: 0.25,
    webThickness: 0.01,
    flangeThickness: 0.02,
  }
  const iPartWithBottom = {
    ...iPartWithoutBottom,
    bottomFlangeWidth: 0.15,
    bottomFlangeThickness: 0.03,
  }
  const source = {
    ...base,
    frameSections: [
      ...base.frameSections,
      {
        id: 'sec-i1',
        name: 'I 等翼缘默认',
        family: 'frame',
        kind: 'uniform',
        parts: [iPartWithoutBottom],
      },
      {
        id: 'sec-i2',
        name: 'I 不等翼缘',
        family: 'frame',
        kind: 'uniform',
        parts: [iPartWithBottom],
      },
    ],
  } as unknown as DocumentV8CoordinateSource

  const result = documentV8FromCoordinates(source)
  assert.equal(result.document.formatVersion, FORMAT_VERSION)
  assert.equal(result.document.formatVersion, 10)
  const sections = new Map(result.document.frameSections.map((section) => [section.id, section]))
  const defaultedPart = sections.get('sec-i1')!.parts[0] as unknown as Record<string, unknown>
  assert.equal(defaultedPart['bottomFlangeWidth'], 0.25, '缺下翼缘宽 → 等翼缘默认')
  assert.equal(defaultedPart['bottomFlangeThickness'], 0.02, '缺下翼缘厚 → 等翼缘默认')
  const explicitPart = sections.get('sec-i2')!.parts[0] as unknown as Record<string, unknown>
  assert.equal(explicitPart['bottomFlangeWidth'], 0.15, '显式下翼缘宽不被覆盖')
  assert.equal(explicitPart['bottomFlangeThickness'], 0.03, '显式下翼缘厚不被覆盖')
})

test('documentV8FromCoordinates：v6 supports 折叠成 joint.support / joint.csys，产出不再有 supports', () => {
  const v6 = fixture()
  const axes = r45Axes()
  const withAxes: DocumentV8CoordinateSource = {
    ...v6,
    supports: (v6.supports ?? []).map((support: Support) =>
      support.id === 7 ? { ...support, axes } : support,
    ),
  }
  const result = documentV8FromCoordinates(withAxes)
  assert.equal(
    Object.hasOwn(result.document as unknown as object, 'supports'),
    false,
    '产出不得再带 supports 字段',
  )
  assert.deepEqual(
    result.issues.filter((issue) => issue.severity === 'error'),
    [],
    '合法 v6 支座的折叠不应产生 error',
  )
  const fixedJoint = result.document.joints.find((joint) => joint.support?.preset === 'fixed')
  assert.ok(fixedJoint, 'fixed 支座必须折叠到目标 joint')
  assert.deepEqual(fixedJoint.support, { preset: 'fixed' })
  assert.deepEqual(fixedJoint.csys, axes, 'v6 的 axes 上移成该 joint 的 csys')
  const pinnedJoint = result.document.joints.find((joint) => joint.support?.preset === 'pinned')
  assert.ok(pinnedJoint, 'pinned 支座必须折叠到目标 joint')
  assert.equal(pinnedJoint.csys, undefined, '没有 axes 的支座不给 joint 造 csys')
})

test('documentV8FromCoordinates：同一 joint 多条 v6 支座 → support-target-duplicate（不静默取其一）', () => {
  const v6 = fixture()
  const first = (v6.supports ?? [])[0]
  assert.ok(first !== undefined)
  const duplicate: Support = { id: 99, target: first.target, preset: 'pinned' }
  const result = documentV8FromCoordinates({
    ...v6,
    nextId: 100,
    supports: [first, duplicate],
  })
  const issue = result.issues.find((candidate) => candidate.code === 'support-target-duplicate')
  assert.ok(issue, '同一 joint 的两条 v6 支座必须显式报告')
  assert.equal(issue.severity, 'error')
  assert.match(issue.message, /不.*静默合并|不会.*静默合并/u)
  const folded = result.document.joints.filter((joint) => joint.support !== undefined)
  assert.equal(folded.length, 1, '一个结点只能有一条 support')
  assert.deepEqual(folded[0]?.support, { preset: 'fixed' }, '保留先出现的一条并显式报告')
})

test('toV6View：joints[].support 展开成 supports[]（反查构件端点），csys → axes', () => {
  const base = constructedDoc()
  const axes = r45Axes()
  // joint 1 有支座（fixed）→ 展开成 supports[]；joint 2 只有 csys → 不可表达 warning。
  const doc: ProjectDocumentV8 = {
    ...base,
    joints: base.joints.map((joint) => {
      if (joint.id === 1) return { ...joint, csys: axes }
      if (joint.id === 2) return { ...joint, csys: axes }
      return joint
    }),
  }
  const issues: DocumentIssue[] = []
  const view = toV6View(doc, { onIssue: (issue) => issues.push(issue) })

  const fixedSupport = view.supports.find((support) => support.preset === 'fixed')
  assert.ok(fixedSupport, 'joint.support 必须展开成 v6 支座')
  assert.deepEqual(fixedSupport.target, { kind: 'member-end', member: 1, end: 'i' })
  assert.deepEqual(fixedSupport.axes, axes, 'joint.csys 写进该支座的 axes')

  const warning = issues.find((issue) => issue.code === 'view-joint-csys-not-representable')
  assert.ok(warning, '有 csys 无 support 的 joint 必须报 warning')
  assert.equal(warning.severity, 'warning')
  assert.equal(warning.subject, 2)

  const maxSupportId = Math.max(...view.supports.map((support) => support.id))
  assert.ok(view.nextId > maxSupportId, '视图 nextId 必须抬到新支座号之上')
})

test('toV6View：有 support 但反查不到构件端点 → warning view-support-anchor-missing（不造假锚点）', () => {
  const base = constructedDoc()
  const doc: ProjectDocumentV8 = {
    ...base,
    nextJointId: 16,
    joints: [...base.joints, { id: 15, coords: [50, 50, 50], support: { preset: 'fixed' } }],
  }
  const issues: DocumentIssue[] = []
  const view = toV6View(doc, { onIssue: (issue) => issues.push(issue) })
  const issue = issues.find((candidate) => candidate.code === 'view-support-anchor-missing')
  assert.ok(issue, '反查不到端点必须报问题（不静默丢）')
  // v7 允许支座挂在暂时不属于任何构件的结点上（删构件后必然出现）。
  // 这只是 v6 视图表达不了 → warning；v7 派生会跳过并给警告，接回构件后自动生效。
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.subject, 15)
  assert.equal(
    view.supports.some((support) => support.target.member === 15),
    false,
    '不能为了展开而造一个假锚点',
  )
})

test('nodal-load-conflict：每条分量先按各自 joint 的 csys 旋转到全局再求和', () => {
  const base = constructedDoc()
  const pattern = base.patterns[0]
  assert.ok(pattern !== undefined)
  // 两个**坐标重合、身份不同**的 joint：joint 1（全局基）与 joint 15（R45 基）。
  // 两者都是构件端点，v6 视图能把它们各自锚回 member-end；v6 校验器按坐标键
  // 把它们并成同一物理结点，合力必须按旋转后的全局分量求和。
  const doc: ProjectDocumentV8 = {
    ...base,
    nextId: 19,
    nextJointId: 17,
    joints: [
      ...base.joints.map((joint) =>
        joint.id === 1
          ? { ...joint, csys: { x: [1, 0, 0] as const, y: [0, 1, 0] as const, z: [0, 0, 1] as const } }
          : joint,
      ),
      { id: 15, coords: [0, 0, 0], csys: r45Axes() },
      { id: 16, coords: [0, 1, 0] },
    ],
    members: [
      ...base.members,
      { id: 18, kind: 'frame', joints: [15, 16], sectionId: 'sec-1' },
    ],
    patterns: [
      {
        ...pattern,
        selfWeightMultiplier: 0,
        loads: [
          { kind: 'nodal', joint: 1, components: { fx: 1 } },
          { kind: 'nodal', joint: 15, components: { fy: 1 } },
        ],
      },
    ],
  }
  const view = toV6View(doc)
  const report = validateProjectDocument(view, v8Registries())
  const conflict = report.issues.find((issue) => issue.code === 'nodal-load-conflict')
  assert.ok(conflict, `实际 ${report.issues.map((issue) => issue.code).join('、')}`)
  // 全局 fx=1；R45 基下的局部 fy=1 → 全局 (−√½, √½, 0)；合力 (0.292893, 0.707107, 0)。
  // 若忘了旋转，会得到 (1, 1, 0)——方向就错了。
  assert.match(conflict.message, /\(0\.292893, 0\.707107, 0\)/u)

  // 原生 v8 打开校验不经 toV6View 也必须保留同一旋转口径
  const openConflict = validateDocumentForOpen(doc, v8Registries()).find(
    (issue) => issue.code === 'nodal-load-conflict',
  )
  assert.ok(openConflict)
  assert.match(openConflict.message, /\(0\.292893, 0\.707107, 0\)/u)
})
