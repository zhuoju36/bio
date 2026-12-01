/**
 * v4 → v5 迁移测试（ADR-0028，术语 P1）。
 *
 * 覆盖决策点，而不是覆盖行：
 *  - 7 个旧 kind 的映射（beam/column/brace/truss → frame、wall/slab → surface、
 *    foundation → solid）与 `surface.behavior` / `releases` 的附加；
 *  - brace/truss 的**语义补充**（两端补 ry+rz）与它改变 inputHash 的提示；
 *  - foundation → solid 后派生仍 fail-closed 的 warning；
 *  - 未知 kind 原样保留，交给校验器报 `member-kind-unknown`（迁移不猜）；
 *  - v4 的 `behavior: load-only` 在非面构件上是 error（不静默）；
 *  - 模型级 `segmentsPerMember` 丢弃 + warning，`shellTargetSize` 保留；
 *  - 版本门（v3 / v99 拒绝）与 v5 幂等；
 *  - 写出后 JSON 不含旧 kind。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { ProjectDocument } from './document.ts'
import { migrateProjectDocument } from './migrate-document.ts'
import { StructSpecializationRegistry } from './specialization.ts'
import { validateProjectDocument } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000002')

function baseV4(patch: Record<string, unknown> = {}): ProjectDocument {
  return {
    formatVersion: 4,
    guid: GUID,
    name: 'v4 迁移夹具',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      // 一维：beam / column
      { id: 1, kind: 'beam', sectionId: 1, materialId: 1, points: [[0, 0, 4], [6, 0, 4]] },
      { id: 2, kind: 'column', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 4]] },
      // 一维只受轴力：brace / truss
      { id: 3, kind: 'brace', sectionId: 1, materialId: 1, points: [[0, 0, 4], [3, 0, 6]] },
      { id: 4, kind: 'truss', sectionId: 1, materialId: 1, points: [[3, 0, 6], [6, 0, 4]] },
      // 二维：wall / slab（slab 带旧 load-only）
      {
        id: 5,
        kind: 'wall',
        sectionId: 2,
        materialId: 1,
        points: [[0, 0, 0], [6, 4, 0]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]],
      },
      {
        id: 6,
        kind: 'slab',
        behavior: 'load-only',
        sectionId: 2,
        materialId: 1,
        points: [[0, 0, 5], [6, 6, 5]],
        corners: [[0, 0, 5], [6, 0, 5], [6, 6, 5], [0, 6, 5]],
      },
      // 三维：foundation
      { id: 7, kind: 'foundation', sectionId: 1, materialId: 1, points: [[0, 0, -1], [2, 0, -1]] },
    ],
    // v4/v5 是单一 sections 数组；迁移会拆成 frameSections / surfaceSections。
    sections: [
      { id: 1, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
      { id: 2, name: '面 t=200', shape: 'rect', params: { thickness: 0.2 } },
    ],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      // 断言说明：v4 文档的运行时形状；segmentsPerMember 在 v5 已删除，
      // 这里故意保留以测迁移丢弃。
      discretization: { segmentsPerMember: 3, shellTargetSize: 0.5 } as unknown as {
        shellTargetSize?: number
      },
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...patch,
  } as unknown as ProjectDocument
}

function registries(): { specializations: StructSpecializationRegistry } {
  return { specializations: new StructSpecializationRegistry() }
}

test('v4 → v5：7 个旧 kind 逐条映射，surface.behavior / releases / solid 正确', () => {
  const migrated = migrateProjectDocument(baseV4())
  assert.equal(migrated.from, 4)
  const doc = migrated.document
  assert.equal(doc.formatVersion, FORMAT_VERSION)

  const byId = new Map(doc.members.map((member) => [member.id, member]))
  assert.equal(byId.get(1)?.kind, 'frame')
  assert.equal(byId.get(2)?.kind, 'frame')
  assert.equal(byId.get(3)?.kind, 'frame')
  assert.equal(byId.get(4)?.kind, 'frame')
  assert.equal(byId.get(5)?.kind, 'surface')
  assert.equal(byId.get(6)?.kind, 'surface')
  assert.equal(byId.get(7)?.kind, 'solid')

  // brace / truss：默认派生必须仍是"只受轴力"——两端 ry+rz。
  assert.deepEqual(byId.get(3)?.releases, { i: ['ry', 'rz'], j: ['ry', 'rz'] })
  assert.deepEqual(byId.get(4)?.releases, { i: ['ry', 'rz'], j: ['ry', 'rz'] })
  // beam / column 不补释放（受弯构件）。
  assert.equal(byId.get(1)?.releases, undefined)
  assert.equal(byId.get(2)?.releases, undefined)

  // wall：缺省 shell（不写 surface 对象）；slab 的旧 load-only → behavior: 'none'。
  assert.equal(byId.get(5)?.surface, undefined)
  assert.deepEqual(byId.get(6)?.surface, { behavior: 'none' })

  // v4 的 behavior 字段整体删除（包括结构面显式写的 structural）。
  for (const member of doc.members) {
    assert.equal('behavior' in member, false, `构件 ${member.id} 仍带 behavior`)
  }
})

test('v4 → v5：迁移后的文档除 solid 几何外通过校验，补 vertices 后完全通过', () => {
  const { document } = migrateProjectDocument(baseV4())
  const report = validateProjectDocument(document, registries())
  const errors = report.issues.filter((issue) => issue.severity !== 'warning')
  assert.deepEqual(
    errors.map((issue) => issue.code),
    ['member-vertices-required'],
    '迁移不能凭空造出体块几何：solid 只缺 vertices（不会静默按面 / 梁算）',
  )

  // 补齐 8 点体块几何、删掉两个控制点（缺省锚点自动取 vertices[0] / vertices[7]）。
  const hex8: readonly (readonly [number, number, number])[] = [
    [0, 0, -1],
    [2, 0, -1],
    [2, 2, -1],
    [0, 2, -1],
    [0, 0, 0],
    [2, 0, 0],
    [2, 2, 0],
    [0, 2, 0],
  ]
  const withGeometry = {
    ...document,
    members: document.members.map((member) => {
      if (member.id !== 7) return member
      const { points: _points, ...rest } = member
      return { ...rest, vertices: hex8 }
    }),
  } as unknown as ProjectDocument
  const fixed = validateProjectDocument(withGeometry, registries())
  assert.equal(
    fixed.ok,
    true,
    fixed.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'),
  )
})

test('迁移 issue 汇总可见：document-migrated / brace 补释放 / foundation warning', () => {
  const { issues } = migrateProjectDocument(baseV4())
  const byCode = new Map(issues.map((issue) => [issue.code, issue]))

  const migratedInfo = byCode.get('document-migrated')
  assert.ok(migratedInfo, '必须有汇总 info（warning 级，便于问题面板展示）')
  assert.equal(migratedInfo.severity, 'warning')
  assert.match(migratedInfo.message, /beam 1 → frame/)
  assert.match(migratedInfo.message, /brace 1 → frame（两端补 ry\+rz 释放）/)
  assert.match(migratedInfo.message, /wall 1 → surface/)
  assert.match(migratedInfo.message, /foundation 1 → solid/)

  const braceIssue = byCode.get('member-kind-brace-to-frame-releases')
  assert.ok(braceIssue, 'brace/truss 补释放必须点名（它改变 IR / inputHash）')
  assert.equal(braceIssue.severity, 'warning')
  assert.match(braceIssue.message, /构件 3、4/)
  assert.match(braceIssue.message, /inputHash/)

  const foundationIssue = byCode.get('member-kind-foundation-to-solid')
  assert.ok(foundationIssue)
  assert.match(foundationIssue.message, /member-vertices-required/)
})

test('brace/truss 已有释放时合并成 RU 顺序，不重复、不丢未知分量', () => {
  const migrated = migrateProjectDocument(
    baseV4({
      members: [
        {
          id: 1,
          kind: 'brace',
          sectionId: 1,
          materialId: 1,
          points: [[0, 0, 0], [3, 0, 0]],
          releases: { i: ['rz', 'ux'], j: [] },
        },
      ],
    }),
  )
  const [member] = migrated.document.members
  // 固定顺序 ux/uy/uz/rx/ry/rz，并集两端 ry+rz。
  assert.deepEqual(member?.releases, { i: ['ux', 'ry', 'rz'], j: ['ry', 'rz'] })
})

test('未知 kind 原样保留，交给校验器报 member-kind-unknown（迁移不猜）', () => {
  const migrated = migrateProjectDocument(
    baseV4({
      members: [
        {
          id: 1,
          kind: 'girder',
          sectionId: 1,
          materialId: 1,
          points: [[0, 0, 0], [6, 0, 0]],
        },
      ],
    }),
  )
  assert.equal(migrated.document.members[0]?.kind, 'girder')
  const report = validateProjectDocument(migrated.document, registries())
  assert.ok(
    report.issues.some((issue) => issue.code === 'member-kind-unknown'),
    '未知 kind 必须由校验器报告，而不是迁移静默丢弃',
  )
})

test("v4 的 behavior='load-only' 用在框架上：迁移报 error（不静默转刚接）", () => {
  const migrated = migrateProjectDocument(
    baseV4({
      members: [
        {
          id: 1,
          kind: 'beam',
          behavior: 'load-only',
          sectionId: 1,
          materialId: 1,
          points: [[0, 0, 0], [6, 0, 0]],
        },
      ],
    }),
  )
  const issue = migrated.issues.find(
    (candidate) => candidate.code === 'member-behavior-migration-unsupported',
  )
  assert.ok(issue, '必须报 member-behavior-migration-unsupported')
  assert.equal(issue.severity, 'error')
  assert.match(issue.message, /构件 1/)
  assert.match(issue.message, /surface/)
})

test('模型级 segmentsPerMember 丢弃 + warning；shellTargetSize 保留', () => {
  const migrated = migrateProjectDocument(baseV4())
  const issues = migrated.issues.filter(
    (issue) => issue.code === 'analysis-segments-per-member-removed',
  )
  assert.equal(issues.length, 1)
  assert.equal(issues[0]?.severity, 'warning')
  assert.match(issues[0]?.message ?? '', /构件级/)
  assert.match(issues[0]?.message ?? '', /不会.*复制到所有构件/)

  const discretization = migrated.document.analysisConfig.discretization
  assert.deepEqual(discretization, { shellTargetSize: 0.5 })
  assert.deepEqual(
    validateProjectDocument(migrated.document, registries()).issues.filter(
      (issue) => issue.code === 'analysis-segments-per-member-removed',
    ),
    [],
    '迁移后校验器不应再看到该字段',
  )
})

test('版本门：v3 / v99 显式拒绝；v6 幂等且不重复加 issue', () => {
  assert.throws(
    () => migrateProjectDocument({ ...baseV4(), formatVersion: 3 }),
    /format-version-unsupported[\s\S]*v4 \/ v5 \/ v6/,
  )
  assert.throws(
    () => migrateProjectDocument({ ...baseV4(), formatVersion: 99 }),
    /format-version-unsupported/,
  )
  assert.throws(() => migrateProjectDocument(null), /document-malformed/)

  const { document } = migrateProjectDocument(baseV4())
  const again = migrateProjectDocument(document)
  assert.equal(again.from, 6)
  assert.deepEqual(again.issues, [], 'v6 再迁移必须原样返回、不重复加 warning')
  assert.deepEqual(again.document, document)
})

test('v5 → v6：混合 sections 按用途拆两数组，id / nextId / sectionId 都不改', () => {
  const v5 = {
    ...baseV4(),
    formatVersion: 5,
    // v5 里构件已是 frame/surface；sections 是单一数组，含显式 surface 与纯框架。
    members: [
      { id: 1, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 3]] },
      {
        id: 2,
        kind: 'surface',
        sectionId: 2,
        materialId: 1,
        points: [[3, 0, 0], [4, 1, 0]],
        corners: [[3, 0, 0], [4, 0, 0], [4, 1, 0], [3, 1, 0]],
      },
    ],
    sections: [
      { id: 1, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
      { id: 2, name: '板 t=200', shape: 'rect', params: { thickness: 0.2 } },
    ],
  }
  const migrated = migrateProjectDocument(v5)
  assert.equal(migrated.from, 5)
  const document = migrated.document
  assert.equal('sections' in document, false, '写出时删除旧 sections')
  assert.deepEqual(
    document.frameSections.map((section) => section.id),
    [1],
    '框架截面进 frameSections、id 原样保留',
  )
  assert.deepEqual(
    document.surfaceSections.map((section) => section.id),
    [2],
    '面截面进 surfaceSections、id 原样保留',
  )
  assert.deepEqual(document.surfaceSections[0]?.params, { thickness: 0.2 })
  assert.equal('shape' in (document.surfaceSections[0] ?? {}), false, '面截面丢弃形状')
  assert.equal(document.nextId, v5.nextId, 'nextId 不变')
  assert.deepEqual(
    document.members.map((member) => member.sectionId),
    [1, 2],
    '构件 sectionId 不重写',
  )
  assert.ok(
    migrated.issues.some((issue) => issue.code === 'document-migrated'),
    '迁移汇总可见',
  )
})

test('v5 → v6：同一条截面两用 → section-kind-mixed-use（error，留在框架集合）', () => {
  const v5 = {
    ...baseV4(),
    formatVersion: 5,
    members: [
      { id: 1, kind: 'frame', sectionId: 1, materialId: 1, points: [[0, 0, 0], [0, 0, 3]] },
      {
        id: 2,
        kind: 'surface',
        sectionId: 1,
        materialId: 1,
        points: [[3, 0, 0], [4, 1, 0]],
        corners: [[3, 0, 0], [4, 0, 0], [4, 1, 0], [3, 1, 0]],
      },
    ],
    sections: [{ id: 1, name: '两用截面', shape: 'rect', params: { b: 0.4, h: 0.4 } }],
  }
  const migrated = migrateProjectDocument(v5)
  assert.deepEqual(migrated.document.frameSections.map((section) => section.id), [1])
  assert.deepEqual(migrated.document.surfaceSections, [])
  const mixed = migrated.issues.find((issue) => issue.code === 'section-kind-mixed-use')
  assert.ok(mixed, '必须报 section-kind-mixed-use')
  assert.equal(mixed.severity, 'error')
  assert.match(mixed.message, /surface-section-missing/)
})

test('写出即新 kind：迁移后 JSON 不出现任何旧 kind', () => {
  const { document } = migrateProjectDocument(baseV4())
  const json = JSON.stringify(document)
  assert.doesNotMatch(json, /"kind":"(beam|column|brace|truss|wall|slab|foundation)"/)
  assert.doesNotMatch(json, /"behavior":"(structural|load-only)"/)
  assert.doesNotMatch(json, /segmentsPerMember/)
})
