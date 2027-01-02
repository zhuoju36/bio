/**
 * SAP2000 `.s2k` 导出（P7.18）的**决策点测试**。
 *
 * 覆盖四层：
 *
 *  1. 文本格式：表顺序 / 表名 / 列名 / 行数 / 单位（m 与 mm）与数值反算；
 *  2. 映射：材料、五种原生截面与 SD 回退、支座掩码、释放、beta、三类荷载、
 *     编组；体块 / 变截面 / Link / 全局方向荷载的 warning + 计数，
 *     以及只导荷面 `Section=None` 与 U2F 荷载；
 *  3. 请求：400 / 409 / 422 / 503、locked=true 仍 200、filename / bytes；
 *  4. **round-trip**：`documentToS2k` → `parseS2k` + `planS2kImport`，逐项对比
 *     坐标、材料、截面形状与特性、支座、释放、beta、荷载、编组。
 *
 * 容差：坐标 1e-9 m 绝对；其余相对 1e-6（导出写 12 位有效数字，实际误差
 * 通常 ~1e-12）。线荷载在 beta ≠ 0 时会被拆成两条 SAP 行，重导入后按
 * `pattern + member + direction` **按分量求和**再比，而不是比条数。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  migrateDocumentToCurrent,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  DocumentMember,
  DocumentMemberV8,
  DocumentRigidLink,
  FrameSectionDef,
  Group,
  LoadPattern,
  MaterialDef,
  Point3,
  ProjectDocument,
  ProjectDocumentV8,
  SectionPart,
  Support,
  SurfaceSectionDef,
} from '@building-in-one/bio-struct-analysis'

import {
  S2K_EXPORT_ENDPOINT,
  S2kExportError,
  documentToS2k,
  s2kExportRequest,
} from './s2k-export.ts'
import type { S2kExportRequestOptions, S2kExportSuccessBody } from './s2k-export.ts'
import { field, parseS2k, planS2kImport, s2kTableOf } from './s2k-import.ts'
import type { S2kRow } from './s2k-import.ts'
import { v8Document } from './test-support.ts'
import { adaptLegacyDefinitions } from './struct-v8.ts'
import { frameSectionDerived, sectionMaterialName } from './struct-v8.ts'

/* ───────────────────────────── 夹具 ───────────────────────────── */

const Q355: MaterialDef = {
  id: 1,
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
}
const C30: MaterialDef = {
  id: 2,
  name: 'C30',
  kind: 'concrete',
  E: 3e10,
  nu: 0.2,
  density: 2500,
  alphaT: 1e-5,
}

const FRAME_SECTIONS: readonly FrameSectionDef[] = [
  { id: 10, name: 'P-RING', shape: 'ring', params: { d: 0.3, t: 0.01 } },
  { id: 11, name: 'B-BOX', shape: 'box', params: { b: 0.2, h: 0.4, t: 0.008 } },
  { id: 12, name: 'R-RECT', shape: 'rect', params: { b: 0.3, h: 0.5 } },
  { id: 13, name: 'C-CIRCLE', shape: 'circle', params: { d: 0.2 } },
  { id: 14, name: 'H-WIDE', shape: 'h', params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 } },
  { id: 15, name: 'CH', shape: 'channel', params: { h: 0.3, b: 0.1, tw: 0.006, tf: 0.01 } },
  { id: 16, name: 'TEE', shape: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } },
  { id: 17, name: 'ANG', shape: 'angle', params: { a: 0.1, b: 0.08, t: 0.008 } },
]

const SURFACE_SECTIONS: readonly SurfaceSectionDef[] = [
  { id: 18, name: 'SLAB', params: { thickness: 0.12 } },
]

const MEMBERS: readonly DocumentMember[] = [
  {
    id: 1001,
    kind: 'frame',
    name: '梁1',
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    sectionId: 10,
    materialId: 1,
    beta: 0.5,
    releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] },
    groupIds: [201, 202],
  },
  {
    id: 1002,
    kind: 'frame',
    points: [
      [6, 0, 0],
      [6, 0, 3],
    ],
    sectionId: 11,
    materialId: 1,
  },
  {
    id: 1003,
    kind: 'frame',
    points: [
      [6, 0, 3],
      [12, 0, 3],
    ],
    sectionId: 12,
    materialId: 2,
  },
  {
    id: 1004,
    kind: 'frame',
    points: [
      [12, 0, 3],
      [12, 4, 3],
    ],
    sectionId: 13,
    materialId: 2,
  },
  {
    id: 1005,
    kind: 'frame',
    points: [
      [12, 4, 3],
      [6, 4, 3],
    ],
    sectionId: 14,
    materialId: 1,
  },
  {
    id: 1006,
    kind: 'frame',
    points: [
      [6, 4, 3],
      [6, 4, 6],
    ],
    sectionId: 15,
    materialId: 1,
  },
  {
    id: 1007,
    kind: 'frame',
    points: [
      [0, 0, 0],
      [0, 4, 0],
    ],
    sectionId: 16,
    materialId: 1,
  },
  {
    id: 1008,
    kind: 'frame',
    points: [
      [0, 4, 0],
      [0, 4, 3],
    ],
    sectionId: 17,
    materialId: 1,
    groupIds: [202],
  },
  {
    id: 1009,
    kind: 'frame',
    name: '变截面梁',
    points: [
      [0, 0, 6],
      [6, 0, 6],
    ],
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 12 },
        { at: 1, sectionId: 13 },
      ],
    },
    materialId: 1,
    groupIds: [201],
  },
  {
    id: 1010,
    kind: 'solid',
    name: '体块',
    points: [
      [0, 0, 0],
      [1, 0, 0],
    ],
    vertices: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  },
  {
    id: 1011,
    kind: 'surface',
    name: '楼板',
    points: [
      [0, 0, 3],
      [6, 4, 3],
    ],
    corners: [
      [0, 0, 3],
      [6, 0, 3],
      [6, 4, 3],
      [0, 4, 3],
    ],
    sectionId: 18,
    materialId: 2,
    groupIds: [201],
  },
  {
    id: 1012,
    kind: 'surface',
    name: '只导荷面',
    points: [
      [0, 0, 6],
      [6, 4, 6],
    ],
    corners: [
      [0, 0, 6],
      [6, 0, 6],
      [6, 4, 6],
      [0, 4, 6],
    ],
    surface: { behavior: 'none' },
    sectionId: 18,
    materialId: 2,
  },
  {
    id: 1013,
    kind: 'frame',
    name: '带刚臂的柱',
    points: [
      [12, 0, 0],
      [12, 0, 3],
    ],
    sectionId: 10,
    materialId: 1,
    offsets: { i: [0.1, 0, 0] },
  },
]

const SUPPORTS: readonly Support[] = [
  {
    id: 1,
    target: { kind: 'member-end', member: 1001, end: 'i' },
    preset: 'fixed',
    fixed: 0b111111,
  },
  {
    id: 2,
    target: { kind: 'member-end', member: 1002, end: 'j' },
    preset: 'pinned',
    fixed: 0b111,
  },
  {
    id: 3,
    target: { kind: 'member-end', member: 1004, end: 'i' },
    preset: 'roller',
    fixed: 0b100,
  },
  {
    // 纯弹簧：固定掩码为 0，s2k 表达不了 → 跳过并警告。
    id: 4,
    target: { kind: 'member-end', member: 1005, end: 'i' },
    preset: 'spring',
    springs: [1e6, 1e6, 1e6, 0, 0, 0],
  },
  {
    // 锚在被跳过的变截面构件上 → 跳过并计数。
    id: 5,
    target: { kind: 'member-end', member: 1009, end: 'i' },
    preset: 'fixed',
    fixed: 0b111111,
  },
]

const PATTERNS: readonly LoadPattern[] = [
  {
    id: 1,
    name: 'D',
    kind: 'dead',
    selfWeightMultiplier: 1,
    loads: [
      { kind: 'nodal', member: 1002, end: 'j', components: { fx: 1000, fz: -25000, my: 500 } },
      { kind: 'line', member: 1001, direction: 'local-w', q: -1000, q2: -2000 },
      { kind: 'line', member: 1002, direction: 'local-w', q: 5000 },
      { kind: 'line', member: 1005, direction: 'local-v', q: 2000 },
      // 全局方向线荷载：本期不导出（应计入 skipped，不静默丢分量）。
      { kind: 'line', member: 1005, direction: 'global-Z', q: -500 },
      { kind: 'surface', member: 1011, direction: 'global-Z', q: -5000 },
      { kind: 'surface', member: 1011, direction: 'local-w', q: 2000 },
    ],
  },
  {
    id: 2,
    name: 'L',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1004, end: 'j', components: { fy: 500 } },
      { kind: 'line', member: 1001, direction: 'local-w', q: 100 },
      // 只导荷面上的面荷载：写 AREA LOADS - UNIFORM TO FRAME。
      { kind: 'surface', member: 1012, direction: 'global-Z', q: -100 },
    ],
  },
  {
    id: 3,
    name: 'W',
    kind: 'wind',
    loads: [
      // 面荷载方向不受支持（只支持 global-Z / local-z）。
      { kind: 'surface', member: 1011, direction: 'global-X', q: 1000 },
      // 结点力锚在被跳过的变截面构件上。
      { kind: 'nodal', member: 1009, end: 'i', components: { fx: 1 } },
    ],
  },
  {
    id: 4,
    name: 'PRESTRESS',
    kind: 'prestress',
    loads: [{ kind: 'nodal', member: 1001, end: 'i', components: { fx: 10 } }],
  },
]

const GROUPS: readonly Group[] = [
  { id: 201, kind: 's2k', name: '结构主体', membership: 'explicit', attributes: {} },
  { id: 202, kind: 's2k', name: '屋面', membership: 'explicit', attributes: {} },
  { id: 203, kind: 's2k', name: '节点组', membership: 'explicit', nodeRefs: [[0, 0, 0]], attributes: {} },
  { id: 204, kind: 's2k', name: '空组', membership: 'explicit', attributes: {} },
]

const LINKS: readonly DocumentLink[] = [
  {
    id: 900,
    positions: [
      [0, 0, 0],
      [0, 0, 0.5],
    ],
    stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
  },
]

const RIGID_LINKS: readonly DocumentRigidLink[] = [
  {
    id: 901,
    positions: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    dofs: 0b111,
  },
]

/** 覆盖各形状 / 支座 / 释放 / β / 荷载 / 编组的文档夹具。 */
function makeDocument(overrides: Partial<ProjectDocument> = {}): ProjectDocument {
  const base: ProjectDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '门式刚架',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 5000,
    members: MEMBERS,
    frameSections: FRAME_SECTIONS,
    surfaceSections: SURFACE_SECTIONS,
    materials: [Q355, C30],
    groups: GROUPS,
    supports: SUPPORTS,
    links: LINKS,
    rigidLinks: RIGID_LINKS,
    isolatedNodes: [[0, 0, 10]],
    patterns: PATTERNS,
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return { ...base, ...overrides }
}

/**
 * 同一份夹具的 **v7** 形状。
 *
 * 导出只接受 v7（joints 一等实体）；夹具仍按坐标写（可读性），经
 * `documentV8FromCoordinates` 落成 v7——这与导出器内部"先投影 v6 再合并坐标"
 * 是两件事：构造只发生在测试夹具边界，导出读到的就是真实的 joints 表。
 */
function makeDocumentV7(overrides: Partial<ProjectDocument> = {}): ProjectDocumentV8 {
  // 夹具仍是 v6 形状；经当前迁移入口归一，旧 Link 的六刚度在**迁移**阶段
  // 变成 linkProperties / linkPropertyId，导出器本身不消费成员级 stiffness。
  return migrateDocumentToCurrent(v8Document(makeDocument(overrides)))
}

/* ───────────────────────────── 小工具 ───────────────────────────── */

function rowsOf(text: string, table: string) {
  const parsed = parseS2k(text)
  const found = s2kTableOf(parsed, table)
  assert.ok(found !== undefined, `缺少表 ${table}`)
  return found.rows
}

function rowBy(rows: readonly S2kRow[], key: string, value: string) {
  const found = rows.find((row) => field(row, key) === value)
  assert.ok(found !== undefined, `找不到 ${key}=${value} 的行`)
  return found
}

function num(row: S2kRow, key: string): number {
  const raw = field(row, key)
  assert.ok(raw !== undefined, `缺少字段 ${key}`)
  const value = Number(raw)
  assert.ok(Number.isFinite(value), `${key}=${raw} 不是有限数`)
  return value
}

function assertRel(actual: number | undefined, expected: number, label: string, rel = 1e-6): void {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${label} 应为有限数，实际 ${String(actual)}`)
  const tolerance = rel * Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}：实际 ${actual}，期望 ${expected}（容差 ${tolerance}）`,
  )
}

function assertPoint(actual: readonly number[] | undefined, expected: readonly number[], label: string): void {
  assert.ok(actual !== undefined, `${label} 缺失`)
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(
      Math.abs((actual[axis] ?? NaN) - (expected[axis] ?? NaN)) <= 1e-9,
      `${label}[${axis}]：实际 ${String(actual[axis])}，期望 ${String(expected[axis])}`,
    )
  }
}

function memberById(document: ProjectDocumentV8, id: number): DocumentMemberV8 | undefined {
  return document.members.find((member) => member.id === id)
}

/** 构件的控制点坐标（v7：按 `member.joints` 从 joints 表解析）。 */
function memberPointsOf(document: ProjectDocumentV8, memberId: number): readonly Point3[] {
  const member = memberById(document, memberId)
  if (member === undefined) return []
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint] as const))
  const points: Point3[] = []
  for (const jointId of member.joints) {
    const joint = jointById.get(jointId)
    if (joint === undefined) return []
    points.push(joint.coords)
  }
  return points
}

/** 结点荷载的锚点坐标（v7 直接给 joint id）。 */
function nodalPointOf(
  document: ProjectDocumentV8,
  load: { readonly joint: number },
): Point3 | undefined {
  return document.joints.find((joint) => joint.id === load.joint)?.coords
}

function roundTrip(units: 'm' | 'mm' = 'm') {
  const document = makeDocumentV7()
  const exported = documentToS2k(document, { units })
  const parsed = parseS2k(exported.text)
  const plan = planS2kImport(parsed, { name: 'roundtrip' })
  return { document, exported, parsed, imported: plan.document, report: plan.report }
}

/* ─────────────────────────── 材料映射 ─────────────────────────── */

test('材料：rebar→Rebar、aluminum→Aluminum；timber 写 Other 并明确警告（不冒充 composite）', () => {
  const base = makeDocumentV7()
  const byName = new Map(base.materials.map((material) => [material.name, material] as const))
  const steel = byName.get('Q355')
  const concrete = byName.get('C30')
  assert.ok(steel !== undefined && concrete !== undefined)
  const withKinds: ProjectDocumentV8 = {
    ...base,
    materials: [
      { ...steel, kind: 'rebar' },
      { ...concrete, kind: 'aluminum' },
      {
        id: 'mat-timber',
        name: 'TC17',
        kind: 'timber',
        grade: 'TC17',
        elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 },
      },
    ],
  }
  const result = documentToS2k(withKinds)
  const general = rowsOf(result.text, 'MATERIAL PROPERTIES 01 - GENERAL')
  assert.equal(field(rowBy(general, 'Material', 'Q355'), 'Type'), 'Rebar')
  assert.equal(field(rowBy(general, 'Material', 'C30'), 'Type'), 'Aluminum')
  assert.equal(field(rowBy(general, 'Material', 'TC17'), 'Type'), 'Other')

  const timberWarnings = result.warnings.filter(
    (warning) => warning.code === 'material-kind-timber-unsupported',
  )
  assert.equal(timberWarnings.length, 1, '木材必须给出明确的类型降级警告')
  assert.match(timberWarnings[0]?.message ?? '', /kind=timber/)
  assert.match(timberWarnings[0]?.message ?? '', /Other/)
  assert.doesNotMatch(timberWarnings[0]?.message ?? '', /composite/i)
  assert.equal(
    result.warnings.some((warning) => warning.code === 'material-kind-composite-roundtrip'),
    false,
    'rebar / aluminum / timber 都不应再被说成 composite',
  )
})

/* ─────────────────────────── 文本格式 ─────────────────────────── */

test('表：24 张表按设计顺序写出，PROGRAM CONTROL 最先，完整表名可被导入器前缀匹配', () => {
  const result = documentToS2k(makeDocumentV7())
  const parsed = parseS2k(result.text)
  assert.deepEqual(parsed.tableNames, [
    'PROGRAM CONTROL',
    'JOINT COORDINATES',
    'CONNECTIVITY - FRAME',
    'CONNECTIVITY - AREA',
    'CONNECTIVITY - LINK',
    'LINK PROPERTY DEFINITIONS 01 - GENERAL',
    'LINK PROPERTY DEFINITIONS 02 - LINEAR',
    'LINK PROPERTY ASSIGNMENTS',
    'MATERIAL PROPERTIES 01 - GENERAL',
    'MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES',
    'FRAME SECTION PROPERTIES 01 - GENERAL',
    'AREA SECTION PROPERTIES',
    'FRAME SECTION ASSIGNMENTS',
    'AREA SECTION ASSIGNMENTS',
    'JOINT RESTRAINT ASSIGNMENTS',
    'FRAME RELEASE ASSIGNMENTS 1 - GENERAL',
    'FRAME LOCAL AXES ASSIGNMENTS 1 - TYPICAL',
    'LOAD PATTERN DEFINITIONS',
    'JOINT LOADS - FORCE',
    'FRAME LOADS - DISTRIBUTED',
    'AREA LOADS - UNIFORM',
    'AREA LOADS - UNIFORM TO FRAME',
    'GROUPS 1 - DEFINITIONS',
    'GROUPS 2 - ASSIGNMENTS',
  ])
  assert.equal(result.stats.tables, 24)
  assert.equal(parsed.units?.raw, 'N, m, C')
  // 表序 / 表名都要能被导入器（按 `名字 - 后缀` 前缀）读回。
  assert.ok(s2kTableOf(parsed, 'MATERIAL PROPERTIES 01') !== undefined)
  assert.ok(s2kTableOf(parsed, 'FRAME RELEASE ASSIGNMENTS 1') !== undefined)
  assert.ok(s2kTableOf(parsed, 'GROUPS 2') !== undefined)
})

test('表：行数 / 列名与导入器读取的键一致；空表也写出', () => {
  const result = documentToS2k(makeDocumentV7())
  const joints = rowsOf(result.text, 'JOINT COORDINATES')
  assert.equal(joints.length, result.stats.joints)
  const first = joints[0]
  assert.ok(first !== undefined)
  for (const key of ['Joint', 'CoordSys', 'GlobalX', 'GlobalY', 'GlobalZ']) {
    assert.notEqual(field(first, key), undefined, `JOINT COORDINATES 缺列 ${key}`)
  }

  const frames = rowsOf(result.text, 'CONNECTIVITY - FRAME')
  assert.equal(frames.length, result.stats.frames)
  const frame = rowBy(frames, 'Frame', '1001')
  assert.equal(field(frame, 'JointI'), '1')
  assert.equal(field(frame, 'JointJ'), '2')
  assert.ok(field(frame, 'Length') !== undefined)

  const materials = rowsOf(result.text, 'MATERIAL PROPERTIES 02')
  const q355 = rowBy(materials, 'Material', 'Q355')
  for (const key of ['E1', 'G12', 'U12', 'A1', 'UnitMass', 'UnitWeight']) {
    assert.notEqual(field(q355, key), undefined, `MATERIAL PROPERTIES 02 缺列 ${key}`)
  }

  const section = rowBy(rowsOf(result.text, 'FRAME SECTION PROPERTIES 01'), 'SectionName', 'P-RING')
  for (const key of ['Material', 'Shape', 't3', 'tw', 'Area', 'TorsConst', 'I33', 'I22', 'AS2', 'AS3']) {
    assert.notEqual(field(section, key), undefined, `FRAME SECTION PROPERTIES 01 缺列 ${key}`)
  }

  assert.equal(rowsOf(result.text, 'AREA LOADS - UNIFORM').length > 0, true)
  // 空表（如某类荷载没有）仍写出表头，导入器不会报"缺表"。
  const empty = documentToS2k(makeDocumentV7({ patterns: [], supports: [], groups: [] }))
  assert.equal(rowsOf(empty.text, 'JOINT RESTRAINT ASSIGNMENTS').length, 0)
  assert.equal(rowsOf(empty.text, 'GROUPS 1 - DEFINITIONS').length, 0)
})

test('单位 m：坐标 / E / 密度 / α / 面积 / 线荷载按 SI 原值写', () => {
  const result = documentToS2k(makeDocumentV7(), { units: 'm' })
  assert.equal(result.stats.joints, 19)
  assert.equal(result.stats.frames, 9)
  assert.equal(result.stats.areas, 2)
  assert.equal(result.stats.members, 11)
  assert.equal(result.stats.materials, 2)
  assert.equal(result.stats.frameSections, 8)
  assert.equal(result.stats.surfaceSections, 1)
  assert.equal(result.stats.supports, 4)
  assert.equal(result.stats.releases, 1)
  assert.equal(result.stats.localAxes, 1)
  assert.equal(result.stats.patterns, 3)
  assert.equal(result.stats.loads, 12)
  assert.equal(result.stats.groups, 4)

  const program = rowsOf(result.text, 'PROGRAM CONTROL')[0]
  assert.ok(program !== undefined)
  assert.equal(field(program, 'CurrUnits'), 'N, m, C')

  const joints = rowsOf(result.text, 'JOINT COORDINATES')
  assert.equal(num(rowBy(joints, 'Joint', '2'), 'GlobalX'), 6)

  const q355 = rowBy(rowsOf(result.text, 'MATERIAL PROPERTIES 02'), 'Material', 'Q355')
  assertRel(num(q355, 'E1'), 2.06e11, 'E1')
  assertRel(num(q355, 'UnitMass'), 7850, 'UnitMass')
  assertRel(num(q355, 'UnitWeight'), 7850 * 9.80665, 'UnitWeight')
  assertRel(num(q355, 'A1'), 1.2e-5, 'A1')
  assertRel(num(q355, 'U12'), 0.3, 'U12')

  const rect = rowBy(rowsOf(result.text, 'FRAME SECTION PROPERTIES 01'), 'SectionName', 'R-RECT')
  assertRel(num(rect, 'Area'), 0.3 * 0.5, '矩形面积')
  assertRel(num(rect, 'I33'), (0.3 * 0.5 ** 3) / 12, '矩形 I33')
  assertRel(num(rect, 'I22'), (0.5 * 0.3 ** 3) / 12, '矩形 I22')

  const line = rowsOf(result.text, 'FRAME LOADS - DISTRIBUTED').find(
    (candidate) => field(candidate, 'Frame') === '1002' && field(candidate, 'Dir') === '3',
  )
  assert.ok(line !== undefined)
  // 竖向杆的 SAP 默认局部轴是 SAP2=v=+X、SAP3=w=+Y；文档 local-w 对应 Dir=3。
  assertRel(num(line, 'FOverLA'), 5000, '竖向构件 local-w 线荷载（SAP Local 3）')
  assert.equal(field(line, 'CoordSys'), 'Local')

  const bbox = result.bbox
  assertPoint(bbox.min, [0, 0, 0], 'bbox.min')
  // v7 的孤立结点（原 isolatedNodes 的 [0,0,10]）也是 joint，进 JOINT 表与 bbox。
  assertPoint(bbox.max, [12, 4, 10], 'bbox.max')
})

test('单位 mm：坐标 ×1000、E 用 N/mm²、密度用 N·s²/mm⁴、线荷载 N/mm', () => {
  const result = documentToS2k(makeDocumentV7(), { units: 'mm' })
  assert.equal(result.stats.joints, 19)
  const program = rowsOf(result.text, 'PROGRAM CONTROL')[0]
  assert.ok(program !== undefined)
  assert.equal(field(program, 'CurrUnits'), 'N, mm, C')

  const joints = rowsOf(result.text, 'JOINT COORDINATES')
  assert.equal(num(rowBy(joints, 'Joint', '2'), 'GlobalX'), 6000)

  const q355 = rowBy(rowsOf(result.text, 'MATERIAL PROPERTIES 02'), 'Material', 'Q355')
  assertRel(num(q355, 'E1'), 206000, 'E1（N/mm²）', 1e-9)
  // UnitMass：kg/m³ ÷ (forceToN / lengthToM⁴) = 7850 / 1e12
  assertRel(num(q355, 'UnitMass'), 7.85e-9, 'UnitMass（N·s²/mm⁴）', 1e-9)

  const rect = rowBy(rowsOf(result.text, 'FRAME SECTION PROPERTIES 01'), 'SectionName', 'R-RECT')
  assertRel(num(rect, 't3'), 500, '矩形高（mm）', 1e-9)
  assertRel(num(rect, 't2'), 300, '矩形宽（mm）', 1e-9)
  assertRel(num(rect, 'Area'), 150000, '矩形面积（mm²）', 1e-9)
  assertRel(num(rect, 'I33'), 3.125e9, '矩形 I33（mm⁴）', 1e-9)
  const pipe = rowBy(rowsOf(result.text, 'FRAME SECTION PROPERTIES 01'), 'SectionName', 'P-RING')
  assertRel(num(pipe, 't3'), 300, '圆管外径（mm）', 1e-9)
  assertRel(num(pipe, 'Area'), Math.PI * (0.15 ** 2 - 0.14 ** 2) * 1e6, '圆管面积（mm²）', 1e-9)

  const slab = rowBy(rowsOf(result.text, 'AREA SECTION PROPERTIES'), 'Section', 'SLAB')
  assert.equal(num(slab, 'Thickness'), 120)

  const line = rowsOf(result.text, 'FRAME LOADS - DISTRIBUTED').find(
    (candidate) => field(candidate, 'Frame') === '1002' && field(candidate, 'Dir') === '3',
  )
  assert.ok(line !== undefined)
  assertRel(num(line, 'FOverLA'), 5, '竖向构件 local-w 线荷载（N/mm）', 1e-9)

  const nodal = rowsOf(result.text, 'JOINT LOADS - FORCE')[0]
  assert.ok(nodal !== undefined)
  assert.equal(num(nodal, 'F3'), -25000, '力不随长度单位变化')
  assert.equal(num(nodal, 'M2'), 500e3, '力矩 N·mm = N·m ×1000')
})

test('文本：同一份文档两次导出逐字节一致（文件头不写时间戳）', () => {
  const first = documentToS2k(makeDocumentV7())
  const second = documentToS2k(makeDocumentV7())
  // guid 不参与导出（实体按 id 引用），所以只有文档内容影响文本。
  assert.equal(first.text, second.text)
})

/* ─────────────────────────── 形状映射 ─────────────────────────── */

test('截面：ring→Pipe、box→Box/Tube、rect→Rectangular、circle→Circle、等翼缘 h→I/Wide Flange（含 t2b/tfb）', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'FRAME SECTION PROPERTIES 01')
  const byName = (name: string) => rowBy(rows, 'SectionName', name)

  const pipe = byName('P-RING')
  assert.equal(field(pipe, 'Shape'), 'Pipe')
  assert.equal(num(pipe, 't3'), 0.3)
  assert.equal(num(pipe, 'tw'), 0.01)

  const box = byName('B-BOX')
  assert.equal(field(box, 'Shape'), 'Box/Tube')
  assert.equal(num(box, 't3'), 0.4)
  assert.equal(num(box, 't2'), 0.2)
  assert.equal(num(box, 'tw'), 0.008)
  assert.equal(num(box, 'tf'), 0.008)

  const rect = byName('R-RECT')
  assert.equal(field(rect, 'Shape'), 'Rectangular')
  assert.equal(num(rect, 't3'), 0.5)
  assert.equal(num(rect, 't2'), 0.3)

  const circle = byName('C-CIRCLE')
  assert.equal(field(circle, 'Shape'), 'Circle')
  assert.equal(num(circle, 't3'), 0.2)

  const wide = byName('H-WIDE')
  assert.equal(field(wide, 'Shape'), 'I/Wide Flange')
  assert.equal(num(wide, 't3'), 0.4)
  assert.equal(num(wide, 't2'), 0.2)
  assert.equal(num(wide, 'tw'), 0.008)
  assert.equal(num(wide, 'tf'), 0.012)
  // SAP 的 I/Wide Flange 行还带下翼缘列；等翼缘截面也必须显式补齐，
  // 不能只写上翼缘 t2/tf。
  assert.equal(num(wide, 't2b'), 0.2)
  assert.equal(num(wide, 'tfb'), 0.012)
})

test('截面：channel / tee / angle 写 SD Section + 完整特性，并有降级警告', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'FRAME SECTION PROPERTIES 01')
  for (const name of ['CH', 'TEE', 'ANG']) {
    const row = rowBy(rows, 'SectionName', name)
    assert.equal(field(row, 'Shape'), 'SD Section')
    for (const key of ['Area', 'TorsConst', 'I33', 'I22', 'I23']) {
      assert.notEqual(field(row, key), undefined, `${name} 的 SD 行缺 ${key}`)
    }
    assert.ok(num(row, 'Area') > 0)
  }
  const fallbacks = result.warnings.filter((warning) => warning.code === 'section-sd-fallback')
  assert.equal(fallbacks.length, 3)
})

test('截面：原生几何不成立时跳过并计数；非原生形状回退 SD', () => {
  // v8：截面没有显式 properties，特性一律由 parts 现算。
  //  - BAD-RING 的 d / t 不成立（内径 ≤ 0）→ 算不出特性 → 整条跳过；
  //  - CH-SD 是槽钢（SAP 行没有槽钢列）→ SD Section + 换算截面特性。
  const badRing: FrameSectionDef = { id: 20, name: 'BAD-RING', shape: 'ring', params: { d: 0.1, t: 0.06 } }
  const channel: FrameSectionDef = {
    id: 21,
    name: 'CH-SD',
    shape: 'channel',
    params: { h: 0.3, b: 0.1, tw: 0.006, tf: 0.01 },
  }
  const result = documentToS2k(
    makeDocumentV7({
      frameSections: [badRing, channel],
      members: [
        {
          id: 1030,
          kind: 'frame',
          points: [
            [0, 0, 0],
            [3, 0, 0],
          ],
          sectionId: 21,
          materialId: 1,
        },
      ],
    }),
  )
  const rows = rowsOf(result.text, 'FRAME SECTION PROPERTIES 01')
  assert.equal(rows.length, 1)
  assert.equal(field(rows[0] as S2kRow, 'SectionName'), 'CH-SD')
  assert.equal(field(rows[0] as S2kRow, 'Shape'), 'SD Section')
  for (const key of ['Area', 'TorsConst', 'I33', 'I22']) {
    assert.notEqual(field(rows[0] as S2kRow, key), undefined, `SD 行缺 ${key}`)
  }
  assert.ok(result.warnings.some((warning) => warning.code === 'section-sd-fallback'))
  assert.equal(result.skipped.find((group) => group.code === 'frame-section-not-exported')?.count, 1)
})

test('截面：不等翼缘 H（bb/tb）适配到 v10 I part 的真实下翼缘（不再拒绝 / 不再取平均）', () => {
  // v10 的 I part 有独立 bottomFlangeWidth / bottomFlangeThickness；v7 旧插件 /
  // 旧夹具里的 bb / tb 现在应直接落成下翼缘，而不是被拒绝或复制成等翼缘。
  const unequal: FrameSectionDef = {
    id: 22,
    name: 'H-UNEQUAL',
    shape: 'h',
    params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.012, bb: 0.25, tb: 0.016 },
  }
  const adapted = adaptLegacyDefinitions(
    { materials: [Q355], frameSections: [unequal], surfaceSections: [] },
    [
      {
        id: 1031,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [3, 0, 0],
        ],
        sectionId: 22,
        materialId: 1,
      },
    ],
  )
  assert.equal(adapted.frameSections.length, 1, '不等翼缘截面应产出 v10 I 截面')
  const part = adapted.frameSections[0]?.parts[0]
  assert.equal(part?.shape, 'I')
  if (part?.shape !== 'I') throw new Error('unreachable')
  assert.equal(part.height, 0.4)
  assert.equal(part.flangeWidth, 0.2)
  assert.equal(part.flangeThickness, 0.012)
  assert.equal(part.webThickness, 0.008)
  assert.equal(part.bottomFlangeWidth, 0.25)
  assert.equal(part.bottomFlangeThickness, 0.016)
  // 引用它的构件仍保留 sectionId（映射到新截面）。
  assert.notEqual(adapted.members[0]?.['sectionId'], undefined)
})

/* ───────────────────── 支座 / 释放 / β ───────────────────── */

test('支座：v7 直接写 Joint=<joint id>，掩码 U1…R3=Yes/No；弹簧支座跳过并计数', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'JOINT RESTRAINT ASSIGNMENTS')
  assert.equal(rows.length, 4, '固定 / 铰接 / 滚动 / 锚在变截面端点上的固定支座都写出')
  const jointRows = rowsOf(result.text, 'JOINT COORDINATES')
  const jointAt = (x: number, y: number, z: number): string => {
    const found = jointRows.find(
      (joint) =>
        num(joint, 'GlobalX') === x && num(joint, 'GlobalY') === y && num(joint, 'GlobalZ') === z,
    )
    assert.ok(found !== undefined, `缺少坐标 (${x}, ${y}, ${z}) 的 joint`)
    const label = field(found, 'Joint')
    assert.ok(label !== undefined)
    return label
  }
  const fixed = rowBy(rows, 'Joint', jointAt(0, 0, 0))
  for (const key of ['U1', 'U2', 'U3', 'R1', 'R2', 'R3']) assert.equal(field(fixed, key), 'Yes')
  const pinned = rowBy(rows, 'Joint', jointAt(6, 0, 3))
  assert.deepEqual(['U1', 'U2', 'U3', 'R1', 'R2', 'R3'].map((key) => field(pinned, key)), [
    'Yes',
    'Yes',
    'Yes',
    'No',
    'No',
    'No',
  ])
  const roller = rowBy(rows, 'Joint', jointAt(12, 0, 3))
  assert.equal(field(roller, 'U3'), 'Yes')
  assert.equal(field(roller, 'U1'), 'No')
  // 锚在变截面构件端点上的支座：joint 本身在 JOINT 表里（只是构件被跳过），
  // v7 支座直接锚 joint，所以可以写出；旧 v6 锚点规则会连它一起丢。
  const taperEnd = rowBy(rows, 'Joint', jointAt(0, 0, 6))
  assert.equal(field(taperEnd, 'U1'), 'Yes')
  assert.ok(result.warnings.some((warning) => warning.code === 'support-springs-not-exported'))
  assert.equal(result.skipped.find((group) => group.code === 'support-not-exported')?.count, 1)
})

test('释放：两端 6 自由度按导入器 RELEASE_KEYS 写 Yes/No', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'FRAME RELEASE ASSIGNMENTS 1')
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.ok(row !== undefined)
  assert.equal(field(row, 'Frame'), '1001')
  const expected: Record<string, string> = {
    PI: 'No',
    V2I: 'No',
    V3I: 'No',
    TI: 'No',
    M2I: 'Yes',
    M3I: 'Yes',
    PJ: 'No',
    V2J: 'No',
    V3J: 'No',
    TJ: 'No',
    M2J: 'Yes',
    M3J: 'Yes',
  }
  for (const [key, value] of Object.entries(expected)) assert.equal(field(row, key), value, key)
  assert.equal(field(row, 'PartialFix'), 'No')
})

test('释放：两端同时释放同一平动 / 扭转（机构）跳过并计数，不写半截释放', () => {
  const mechanism = makeDocumentV7({
    members: [
      {
        id: 1040,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [3, 0, 0],
        ],
        sectionId: 10,
        materialId: 1,
        releases: { i: ['du'], j: ['du'] },
      },
    ],
    patterns: [],
    groups: [],
  })
  const result = documentToS2k(mechanism)
  assert.equal(rowsOf(result.text, 'FRAME RELEASE ASSIGNMENTS 1').length, 0)
  assert.equal(result.skipped.find((group) => group.code === 'release-mechanism-not-exported')?.count, 1)
})

test('β：只对 β≠0 的框架写 FRAME LOCAL AXES，角度从弧度换算为度', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'FRAME LOCAL AXES ASSIGNMENTS 1')
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.ok(row !== undefined)
  assert.equal(field(row, 'Frame'), '1001')
  assertRel(num(row, 'Angle'), (0.5 * 180) / Math.PI, 'Angle（度）', 1e-9)
  assert.equal(field(row, 'AdvanceAxes'), 'No')
})

/* ─────────────────────────── 荷载 ─────────────────────────── */

test('结点力：v7 直接写 Joint=<joint id>，六个分量直写 GLOBAL', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'JOINT LOADS - FORCE')
  assert.equal(rows.length, 3, 'D / L / W 三条结点力都锚在存在的 joint 上，可以写出')
  const nodal = rows.find((row) => field(row, 'LoadPat') === 'D')
  assert.ok(nodal !== undefined)
  assert.equal(field(nodal, 'CoordSys'), 'GLOBAL')
  assert.equal(num(nodal, 'F1'), 1000)
  assert.equal(num(nodal, 'F3'), -25000)
  assert.equal(num(nodal, 'M2'), 500)
  assert.equal(num(nodal, 'M1'), 0)
  // W 样式的结点力原先锚在被跳过的变截面构件上；v7 里 joint 是独立实体，
  // 支座 / 荷载直接锚 joint，所以该力保留（不再随构件一起丢）。
  const wind = rows.find((row) => field(row, 'LoadPat') === 'W')
  assert.ok(wind !== undefined)
  assert.equal(num(wind, 'F1'), 1)
  assert.equal(result.skipped.find((group) => group.code === 'nodal-load-not-exported'), undefined)
})

test('线荷载：局部 y / z 反解为 SAP Local 2 / 3；beta≠0 拆两行；全局方向跳过', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'FRAME LOADS - DISTRIBUTED')
  const forFrame = (id: string) => rows.filter((row) => field(row, 'Frame') === id)

  // beta=0.5 的构件 1001（local-w −1000/−2000）：两个方向分量都非零 → 两行。
  const tilted = forFrame('1001')
  assert.equal(tilted.length, 4) // D（2 行）+ L（2 行）
  for (const row of tilted) {
    assert.equal(field(row, 'CoordSys'), 'Local')
    assert.equal(field(row, 'Type'), 'Force')
    assert.equal(field(row, 'DistType'), 'RelDist')
    assert.equal(field(row, 'RelDistA'), '0')
    assert.equal(field(row, 'RelDistB'), '1')
    assert.ok(['2', '3'].includes(field(row, 'Dir') ?? ''))
  }

  // 竖向构件 1002（local-w 5000）：SAP 默认局部轴 SAP3=w，
  // 所以 beta=0 时只有 Dir=3 一行。
  const vertical = forFrame('1002')
  assert.equal(vertical.length, 1)
  const verticalRow = vertical[0]
  assert.ok(verticalRow !== undefined)
  assert.equal(field(verticalRow, 'Dir'), '3')
  assertRel(num(verticalRow, 'FOverLA'), 5000, '竖向构件线荷载')

  // 水平构件 1005（local-v 2000）→ Dir=2。
  const horizontal = forFrame('1005')
  assert.equal(horizontal.length, 1)
  const horizontalRow = horizontal[0]
  assert.ok(horizontalRow !== undefined)
  assert.equal(field(horizontalRow, 'Dir'), '2')

  // global-Z 线荷载不导出（计入 skipped）。
  assert.equal(result.skipped.find((group) => group.code === 'line-load-direction-not-exported')?.count, 1)
})

test('面荷载：global-Z → Gravity（符号反解）；local-w → Local 3；其它方向跳过', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'AREA LOADS - UNIFORM')
  const gravity = rows.find((row) => field(row, 'Dir') === 'Gravity')
  assert.ok(gravity !== undefined)
  assert.equal(field(gravity, 'CoordSys'), 'GLOBAL')
  // 文档 q=-5000（向下）→ SAP Gravity 正值 5000。
  assertRel(num(gravity, 'UnifLoad'), 5000, 'Gravity 面荷载')
  const local = rows.find((row) => field(row, 'Dir') === '3')
  assert.ok(local !== undefined)
  assert.equal(field(local, 'CoordSys'), 'Local')
  assertRel(num(local, 'UnifLoad'), 2000, 'Local 3 面荷载')
  assert.equal(result.skipped.find((group) => group.code === 'area-load-direction-not-exported')?.count, 1)
  // 只导荷面上的面荷载不再丢：写进 Uniform to Frame，按缺省 auto 几何映射为 Two way。
  const toFrame = rowsOf(result.text, 'AREA LOADS - UNIFORM TO FRAME')
  assert.equal(toFrame.length, 1)
  const toFrameRow = toFrame[0]
  assert.ok(toFrameRow !== undefined)
  assert.equal(field(toFrameRow, 'Area'), '1012')
  assert.equal(field(toFrameRow, 'DistType'), 'Two way')
  assert.equal(result.skipped.find((group) => group.code === 'area-load-not-exported'), undefined)
})

test('面荷载 transfer：frames 写 UNIFORM TO FRAME，shell 写 UNIFORM（不互串）', () => {
  const base = makeDocumentV7()
  const baseRows = rowsOf(documentToS2k(base).text, 'AREA LOADS - UNIFORM').length
  const baseToFrameRows = rowsOf(documentToS2k(base).text, 'AREA LOADS - UNIFORM TO FRAME').length
  const document = {
    ...base,
    patterns: base.patterns.map((pattern) =>
      pattern.id === 1
        ? {
            ...pattern,
            loads: [
              ...pattern.loads,
              {
                kind: 'surface',
                member: 1011,
                direction: 'global-Z',
                q: -3000,
                transfer: { target: 'frames' as const, distribution: 'one-way' as const },
              } as const,
              {
                kind: 'surface',
                member: 1011,
                direction: 'global-Z',
                q: -4000,
                transfer: { target: 'shell' as const },
              } as const,
            ],
          }
        : pattern,
    ),
  }
  const result = documentToS2k(document)
  assert.equal(
    result.skipped.find((group) => group.code === 'area-load-transfer-not-exported'),
    undefined,
    '到框架的面荷载现在有对应表，不应再跳过',
  )
  const toFrame = rowsOf(result.text, 'AREA LOADS - UNIFORM TO FRAME')
  assert.equal(toFrame.length, baseToFrameRows + 1)
  const frameLoad = rowBy(toFrame, 'Area', '1011')
  assert.ok(frameLoad !== undefined)
  assert.equal(field(frameLoad, 'Area'), '1011')
  assert.equal(field(frameLoad, 'CoordSys'), 'GLOBAL')
  assert.equal(field(frameLoad, 'Dir'), 'Gravity')
  assert.equal(field(frameLoad, 'DistType'), 'One way')
  assertRel(num(frameLoad, 'UnifLoad'), 3000, '到框架的面荷载')
  assert.equal(
    rowsOf(result.text, 'AREA LOADS - UNIFORM').length,
    baseRows + 1,
    '到壳的面荷载照常导出；到框架的写入 U2F，不按壳荷载误导出',
  )
})

test('荷载样式：Dead/Live/Wind 映射 DesignType；prestress 整条跳过并计数', () => {
  const result = documentToS2k(makeDocumentV7())
  const rows = rowsOf(result.text, 'LOAD PATTERN DEFINITIONS')
  assert.deepEqual(
    rows.map((row) => [field(row, 'LoadPat'), field(row, 'DesignType')]),
    [
      ['D', 'Dead'],
      ['L', 'Live'],
      ['W', 'Wind'],
    ],
  )
  assert.equal(num(rowBy(rows, 'LoadPat', 'D'), 'SelfWtMult'), 1)
  assert.equal(result.skipped.find((group) => group.code === 'pattern-kind-not-exported')?.count, 1)
  assert.equal(result.skipped.find((group) => group.code === 'load-not-exported')?.count, 1)
})

test('编组：GROUPS 1 写全部组名，GROUPS 2 写 Frame / Area / Joint 成员', () => {
  const result = documentToS2k(makeDocumentV7())
  const definitions = rowsOf(result.text, 'GROUPS 1 - DEFINITIONS')
  assert.deepEqual(
    definitions.map((row) => field(row, 'GroupName')),
    ['结构主体', '屋面', '节点组', '空组'],
  )
  const assignments = rowsOf(result.text, 'GROUPS 2 - ASSIGNMENTS')
  const pairs = assignments.map((row) => [field(row, 'GroupName'), field(row, 'ObjectType'), field(row, 'ObjectLabel')])
  // 变截面构件 1009 被跳过，它的编组归属也随之跳过（skipped 里计数）。
  // v7 的 group.jointIds 与 SAP 的 ObjectType=Joint 同构，节点成员不再丢失。
  assert.deepEqual(pairs.slice(0, 4), [
    ['结构主体', 'Frame', '1001'],
    ['结构主体', 'Area', '1011'],
    ['屋面', 'Frame', '1001'],
    ['屋面', 'Frame', '1008'],
  ])
  const jointMembers = pairs.filter((pair) => pair[1] === 'Joint')
  assert.deepEqual(jointMembers.map((pair) => pair[0]), ['节点组'])
  assert.equal(jointMembers[0]?.[2], '1', '节点组成员写 joint id')
  assert.equal(result.skipped.find((group) => group.code === 'group-member-not-exported')?.count, 1)
})

/* ───────────────────── 排除项 / 错误路径 ───────────────────── */

test('排除项：体块 / 变截面 / 刚性连接逐类计数；Link 导出为 LINK 表；只导荷面按 None 导出', () => {
  const result = documentToS2k(makeDocumentV7())
  const skipped = new Map(result.skipped.map((group) => [group.code, group.count]))
  assert.equal(skipped.get('member-solid-not-exported'), 1)
  assert.equal(skipped.get('frame-taper-not-exported'), 1)
  assert.equal(skipped.get('rigid-link-not-exported'), 1)
  // 夹具里的旧六刚度 Link 经迁移归一为 linkPropertyId 后导出（不是导出器 fallback）。
  assert.equal(skipped.get('link-not-exported'), undefined)
  assert.equal(result.stats.links, 1)
  assert.equal(result.stats.linkProperties, 1)
  assert.equal(rowsOf(result.text, 'CONNECTIVITY - LINK').length, 1)
  assert.equal(rowsOf(result.text, 'LINK PROPERTY ASSIGNMENTS').length, 1)
  // v7 的孤立结点就是"没有被任何构件引用的 joint"，照常写进 JOINT 表；
  // 不再有 isolated-node-not-exported 这一类跳过。
  assert.equal(skipped.get('isolated-node-not-exported'), undefined)
  assert.ok(result.text.includes('GlobalZ'))
  // 刚臂偏移不是"跳过构件"，而是保留几何 + 明确警告。
  assert.ok(result.warnings.some((warning) => warning.code === 'member-offsets-not-exported'))
  assert.equal(result.stats.members, 11)
  const assignments = rowsOf(result.text, 'AREA SECTION ASSIGNMENTS')
  const loadOnly = rowBy(assignments, 'Area', '1012')
  assert.equal(field(loadOnly, 'Section'), 'None')
  assert.equal(field(loadOnly, 'MatProp'), 'Default')
})

test('Link 无 linkPropertyId：不从内联 stiffness 合成属性，跳过并计数', () => {
  const base = makeDocumentV7()
  const legacy: ProjectDocumentV8 = {
    ...base,
    linkProperties: [],
    members: base.members.map((member) => {
      if (member.kind !== 'link') return member
      const { linkPropertyId: _linkPropertyId, ...rest } = member
      void _linkPropertyId
      return {
        ...rest,
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
      } as unknown as DocumentMemberV8
    }),
  }

  const result = documentToS2k(legacy)
  assert.equal(result.stats.links, 0, '没有 linkPropertyId 的 Link 不得被导出')
  assert.equal(result.stats.linkProperties, 0, '不得为内联 stiffness 合成 Link 属性')
  assert.equal(result.skipped.find((group) => group.code === 'link-property-missing')?.count, 1)
  assert.equal(result.text.includes('CONNECTIVITY - LINK'), false, '没有可导出的 Link 时不写 Link 表')
})

test('空模型：只有体块 / 变截面 → S2kExportError s2k-nothing-to-export（含 skipped）', () => {
  const document = makeDocumentV7({
    members: MEMBERS.filter((member) => member.id === 1009 || member.id === 1010),
    patterns: [],
    groups: [],
    links: [],
    rigidLinks: [],
    isolatedNodes: [],
  })
  assert.throws(
    () => documentToS2k(document),
    (error: unknown) => {
      assert.ok(error instanceof S2kExportError)
      assert.equal(error.code, 's2k-nothing-to-export')
      assert.equal(error.field, 'document')
      assert.ok(error.skipped.length >= 2)
      return true
    },
  )
})

test('只导荷面：Section=None 可单独导出；auto 按局部 1 轴映射 One way / Two way', () => {
  const onlyLoadOnly = makeDocumentV7({
    members: MEMBERS.filter((member) => member.id === 1012),
    patterns: [
      {
        id: 1,
        name: 'D',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'surface', member: 1012, direction: 'gravity', q: 5000 }],
      },
    ],
    supports: [],
    groups: [],
    links: [],
    rigidLinks: [],
    isolatedNodes: [],
  })
  const single = documentToS2k(onlyLoadOnly)
  assert.equal(single.stats.areas, 1)
  assert.equal(single.stats.members, 1)
  assert.equal(single.skipped.find((group) => group.code === 'surface-load-only-not-exported'), undefined)
  assert.equal(field(rowBy(rowsOf(single.text, 'AREA SECTION ASSIGNMENTS'), 'Area', '1012'), 'Section'), 'None')
  const singleRows = rowsOf(single.text, 'AREA LOADS - UNIFORM TO FRAME')
  assert.equal(singleRows.length, 1)
  const singleRow = singleRows[0]
  assert.ok(singleRow !== undefined)
  assert.equal(field(singleRow, 'DistType'), 'Two way')

  const loadOnlyDocument = (corners: readonly [Point3, Point3, Point3, Point3]): ProjectDocumentV8 =>
    makeDocumentV7({
      members: [
        {
          id: 3001,
          kind: 'surface',
          name: '只导荷面',
          points: [corners[0], corners[2]],
          corners,
          surface: { behavior: 'none' },
        },
      ],
      patterns: [
        {
          id: 1,
          name: 'D',
          kind: 'dead',
          selfWeightMultiplier: 0,
          loads: [{ kind: 'surface', member: 3001, direction: 'gravity', q: 1000 }],
        },
      ],
      supports: [],
      groups: [],
      links: [],
      rigidLinks: [],
      isolatedNodes: [],
    })

  const shortFirst = loadOnlyDocument([
    [0, 0, 0],
    [2, 0, 0],
    [2, 6, 0],
    [0, 6, 0],
  ])
  const shortRows = rowsOf(documentToS2k(shortFirst).text, 'AREA LOADS - UNIFORM TO FRAME')
  const shortRow = shortRows[0]
  assert.ok(shortRow !== undefined)
  assert.equal(field(shortRow, 'DistType'), 'One way')

  const longFirst = loadOnlyDocument([
    [0, 0, 0],
    [6, 0, 0],
    [6, 2, 0],
    [0, 2, 0],
  ])
  const approximated = documentToS2k(longFirst)
  const longRows = rowsOf(approximated.text, 'AREA LOADS - UNIFORM TO FRAME')
  const longRow = longRows[0]
  assert.ok(longRow !== undefined)
  assert.equal(field(longRow, 'DistType'), 'Two way')
  assert.ok(
    approximated.warnings.some((warning) => warning.code === 'area-load-auto-distribution-approximated'),
    '局部 1 轴为长边的自动单向荷载需要明确提示已按 Two way 近似',
  )
})

test('三角只导荷面：Section=None + U2F 可导出，并 round-trip 回三角只导荷面', () => {
  const document = makeDocumentV7({
    members: [
      {
        id: 3002,
        kind: 'surface',
        name: '三角只导荷面',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [0, 4, 0],
        ],
        surface: { behavior: 'none' },
      },
    ],
    patterns: [
      {
        id: 1,
        name: 'D',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [
          { kind: 'surface', member: 3002, direction: 'gravity', q: 1000 },
          {
            kind: 'surface',
            member: 3002,
            direction: 'global-Z',
            q: -500,
            transfer: { target: 'frames', distribution: 'one-way' },
          },
        ],
      },
    ],
    supports: [],
    groups: [],
    links: [],
    rigidLinks: [],
    isolatedNodes: [],
  })
  const exported = documentToS2k(document)
  assert.equal(exported.stats.areas, 1)
  assert.equal(exported.stats.members, 1)

  const connectivity = rowsOf(exported.text, 'CONNECTIVITY - AREA')
  assert.equal(connectivity.length, 1)
  const areaRow = connectivity[0]
  assert.ok(areaRow !== undefined)
  assert.equal(field(areaRow, 'NumJoints'), '3')
  assert.equal(field(areaRow, 'Joint4'), undefined)
  assert.equal(field(rowBy(rowsOf(exported.text, 'AREA SECTION ASSIGNMENTS'), 'Area', '3002'), 'Section'), 'None')

  const toFrame = rowsOf(exported.text, 'AREA LOADS - UNIFORM TO FRAME')
  assert.equal(toFrame.length, 2)
  const autoRow = toFrame.find((row) => field(row, 'DistType') === 'Two way')
  const oneWayRow = toFrame.find((row) => field(row, 'DistType') === 'One way')
  assert.ok(autoRow !== undefined && oneWayRow !== undefined)
  assertRel(num(autoRow, 'UnifLoad'), 1000, '三角只导荷面 auto 双向集度')
  assertRel(num(oneWayRow, 'UnifLoad'), 500, '三角只导荷面显式单向集度')

  const parsed = parseS2k(exported.text)
  const imported = planS2kImport(parsed, { name: 'triangle-load-only-roundtrip' }).document
  const surface = imported.members.find((member) => member.kind === 'surface')
  assert.ok(surface !== undefined)
  assert.equal(surface.joints.length, 3)
  assert.equal(surface.surface?.behavior, 'none')
  assert.equal(surface.sectionId, undefined)
  const loads = imported.patterns[0]?.loads ?? []
  assert.equal(loads.length, 2)
  const autoLoad = loads.find((load) => load.kind === 'surface' && load.transfer?.distribution === 'two-way')
  const oneWayLoad = loads.find((load) => load.kind === 'surface' && load.transfer?.distribution === 'one-way')
  assert.ok(autoLoad !== undefined && autoLoad.kind === 'surface')
  assert.equal(autoLoad.direction, 'gravity')
  assertRel(autoLoad.q, 1000, '三角只导荷面 auto 重导入集度')
  assert.ok(oneWayLoad !== undefined && oneWayLoad.kind === 'surface')
  assert.equal(oneWayLoad.direction, 'gravity')
  assertRel(oneWayLoad.q, 500, '三角只导荷面显式单向重导入集度')
})

test('请求：units 非法 400、无 service 503、读不到文档 409、非对象 400', async () => {
  const document = makeDocumentV7()
  const service = { document: () => document }

  const badUnits = await s2kExportRequest({ payload: { units: 'ft' }, service })
  assert.equal(badUnits.status, 400)
  assert.equal(badUnits.body.ok, false)
  if (!badUnits.body.ok) assert.equal(badUnits.body.error.code, 's2k-export-units-invalid')

  const noService = await s2kExportRequest({ payload: {}, service: undefined })
  assert.equal(noService.status, 503)
  if (!noService.body.ok) assert.equal(noService.body.error.code, 'capability-missing')

  const missing = await s2kExportRequest({
    payload: {},
    service: {
      document: () => {
        throw new Error('未打开项目')
      },
    },
  })
  assert.equal(missing.status, 409)
  if (!missing.body.ok) assert.equal(missing.body.error.code, 'document-missing')

  const malformed = await s2kExportRequest({ payload: null, service })
  assert.equal(malformed.status, 400)
  if (!malformed.body.ok) assert.equal(malformed.body.error.code, 'request-invalid')
})

test('请求：成功 200 返回 text / bytes / filename / stats / bbox；locked=true 仍然 200（只读）', async () => {
  const document = makeDocumentV7({ name: '门式刚架/方案 A' })
  const options: S2kExportRequestOptions = {
    payload: { units: 'mm' },
    service: { document: () => document },
    locked: true,
  }
  const response = await s2kExportRequest(options)
  assert.equal(response.status, 200)
  const body = response.body as S2kExportSuccessBody
  assert.equal(body.ok, true)
  assert.equal(body.format, 's2k')
  assert.equal(body.filename, '门式刚架_方案 A.s2k')
  assert.equal(body.bytes, new TextEncoder().encode(body.text).byteLength)
  assert.ok(body.text.startsWith('File 门式刚架_方案 A.s2k was saved on'))
  assert.equal(body.stats.members, 11)
  assert.equal(body.stats.links, 1)
  assert.equal(body.stats.tables, 24)
  assert.ok(body.warnings.length > 0)
  assert.ok(body.notes.some((note) => note.includes('SD Section')))
  // 导出文本必须能被本仓库导入器读回（请求层的核心契约）。
  assert.ok(parseS2k(body.text).tables.size === 24)
})

test('请求：空模型 422 并带 skipped 明细', async () => {
  const onlySolid = makeDocumentV7({
    members: MEMBERS.filter((member) => member.id === 1010),
    patterns: [],
    groups: [],
    links: [],
  })
  const response = await s2kExportRequest({
    payload: {},
    service: { document: () => onlySolid },
  })
  assert.equal(response.status, 422)
  assert.equal(response.body.ok, false)
  if (!response.body.ok) {
    assert.equal(response.body.error.code, 's2k-nothing-to-export')
    assert.ok((response.body.skipped ?? []).some((group) => group.code === 'member-solid-not-exported'))
  }
})

test('端点常量：与客户端 / 服务端约定一致', () => {
  assert.equal(S2K_EXPORT_ENDPOINT, '/api/struct/export-s2k')
})

/* ───────────────────────────── round-trip ───────────────────────────── */

test('round-trip（m）：计数 / 坐标 / 材料 / 截面 / 支座 / 释放 / β / 荷载 / 编组逐项保真', () => {
  const { document, exported, imported, report } = roundTrip('m')

  // 规模：导入器的 counts 必须等于导出器的 rows 级实体数。
  assert.equal(imported.members.length, exported.stats.members + exported.stats.links)
  assert.equal(imported.frameSections.length, exported.stats.frameSections)
  assert.equal(imported.surfaceSections.length, exported.stats.surfaceSections)
  assert.equal(imported.materials.length, exported.stats.materials)
  // ADR-0057：支座是结点属性——统计"带支座的结点数"。
  assert.equal(
    imported.joints.filter((joint) => joint.support !== undefined).length,
    exported.stats.supports,
  )
  assert.equal(imported.patterns.length, exported.stats.patterns)
  assert.equal(report.counts.joints, exported.stats.joints)
  assert.equal(report.counts.frames, exported.stats.frames)
  assert.equal(report.counts.areas, exported.stats.areas)
  assert.deepEqual(report.tables.missing, [])
  const warningCodes = new Set(report.warnings.map((warning) => warning.code))
  for (const unexpected of [
    's2k-table-unknown',
    's2k-table-missing',
    'frame-section-shape-not-imported',
    'frame-section-properties-missing',
    'frame-section-invalid-geometry',
    's2k-joint-coordinates-invalid',
    'material-kind-unknown',
    'support-no-member',
    'frame-load-axial',
    'frame-load-partial',
    'frame-load-direction',
  ]) {
    assert.equal(warningCodes.has(unexpected), false, `重导入出现非预期 warning：${unexpected}`)
  }
  // SD 回退重导入为等效 General：A/J/I 保真，但真实轮廓不恢复，必须显式可见。
  assert.ok(warningCodes.has('frame-section-sd-equivalent-general'))

  // 坐标（几何保真，绝对 1e-9 m）。
  for (const id of [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1013]) {
    const original = memberById(document, id)
    const reimported = imported.members.find((member) => member.name === `Frame ${id}`)
    assert.ok(original !== undefined && reimported !== undefined, `缺少构件 ${id}`)
    const originalPoints = memberPointsOf(document, id)
    const reimportedPoints = memberPointsOf(imported, reimported.id)
    assertPoint(reimportedPoints[0], originalPoints[0] ?? [], `Frame ${id} i 端`)
    assertPoint(reimportedPoints[1], originalPoints[1] ?? [], `Frame ${id} j 端`)
    const importedSection = imported.frameSections.find((section) => section.id === reimported.sectionId)
    const originalSection = document.frameSections.find((section) => section.id === original.sectionId)
    assert.equal(importedSection?.name, originalSection?.name, `Frame ${id} 截面引用`)
    assert.equal(
      sectionMaterialName(importedSection, imported.materials),
      sectionMaterialName(originalSection, document.materials),
      `Frame ${id} 材料引用`,
    )
  }
  const area = imported.members.find((member) => member.name === 'Area 1011')
  const areaOriginal = memberById(document, 1011)
  assert.ok(area !== undefined && areaOriginal !== undefined)
  const areaPoints = memberPointsOf(imported, area.id)
  const areaOriginalPoints = memberPointsOf(document, areaOriginal.id)
  for (let index = 0; index < 4; index += 1) {
    assertPoint(areaPoints[index], areaOriginalPoints[index] ?? [], `Area 1011 角点 ${index}`)
  }
  const loadOnlyArea = imported.members.find((member) => member.name === 'Area 1012')
  assert.ok(loadOnlyArea !== undefined, 'Section=None 的面积对象也应导入')
  assert.equal(loadOnlyArea.sectionId, undefined, '只导荷面不残留真实面截面')
  assert.equal(loadOnlyArea.surface?.behavior, 'none', 'Section=None 重导入为只导荷面')

  // 材料：v8 口径（E kPa / density kN/m³ / alpha），相对 1e-6。
  for (const original of document.materials) {
    const reimported = imported.materials.find((material) => material.name === original.name)
    assert.ok(reimported !== undefined, `缺少材料 ${original.name}`)
    assertRel(reimported.elastic.E, original.elastic.E, `${original.name} E`)
    assertRel(reimported.elastic.nu, original.elastic.nu, `${original.name} ν`, 1e-9)
    assertRel(reimported.elastic.density, original.elastic.density, `${original.name} 密度`)
    if (original.elastic.alpha !== undefined) {
      assertRel(reimported.elastic.alpha, original.elastic.alpha, `${original.name} α`)
    }
  }

  // 截面：native part 几何逐字段保真；SD 回退重导入为等效 General，
  // 显式 A/J/Iv/Iw 保真，但真实轮廓不恢复。
  const nativeShapes: Readonly<Record<string, string>> = {
    'sec-10': 'circle-tube',
    'sec-11': 'box',
    'sec-12': 'rect',
    'sec-13': 'circle',
    'sec-14': 'I',
  }
  const stripPart = (part: SectionPart): Record<string, unknown> => {
    const copy = { ...part } as Record<string, unknown>
    delete copy['id']
    delete copy['materialId']
    return copy
  }
  for (const original of document.frameSections) {
    const reimported = imported.frameSections.find((section) => section.name === original.name)
    assert.ok(reimported !== undefined, `缺少截面 ${original.name}`)
    const originalPart = original.parts[0]
    const importedPart = reimported.parts[0]
    assert.ok(originalPart !== undefined && importedPart !== undefined, `${original.name} 缺 part`)
    const expectedShape = nativeShapes[original.id] ?? 'general'
    assert.equal(importedPart.shape, expectedShape, `${original.name} 形状`)
    if (nativeShapes[original.id] !== undefined) {
      assert.deepEqual(stripPart(importedPart), stripPart(originalPart), `${original.name} 几何保真`)
    } else {
      const originalDerived = frameSectionDerived(original, document.materials)
      const importedDerived = frameSectionDerived(reimported, imported.materials)
      assertRel(importedDerived.A, originalDerived.A, `${original.name} 面积（SD 回退）`, 1e-6)
      assertRel(importedDerived.Iv, originalDerived.Iv, `${original.name} Iv（SD 回退）`, 1e-6)
      assertRel(importedDerived.Iw, originalDerived.Iw, `${original.name} Iw（SD 回退）`, 1e-6)
      assertRel(importedDerived.J, originalDerived.J, `${original.name} J（SD 回退）`, 1e-6)
    }
  }
  const slab = imported.surfaceSections.find((section) => section.name === 'SLAB')
  assert.ok(slab !== undefined)
  assertRel(slab.thickness, 0.12, '面厚度')

  // 支座：v7 直接锚 joint，按结点坐标 + 掩码比较（joint id 也可能原样保真）。
  const supportsOf = (doc: ProjectDocumentV8) =>
    doc.joints
      .filter((joint) => joint.support !== undefined)
      .map((joint) => ({
        key: nodeKey(joint.coords),
        mask: joint.support?.fixed ?? 0,
      }))
  // 纯弹簧（固定掩码 0）导出时跳过；其余（含锚在变截面构件端点上的那条，
  // 现在 joint 在 JOINT 表里，支座可以写出）都应往返。
  const importedSupports = supportsOf(imported)
  const originalSupports = supportsOf(document).filter((entry) => entry.mask !== 0)
  assert.deepEqual(importedSupports, originalSupports)

  // 释放 / β。
  const released = imported.members.find((member) => member.name === 'Frame 1001')
  assert.ok(released !== undefined)
  assert.deepEqual([...(released.releases?.i ?? [])].sort(), ['rv', 'rw'])
  assert.deepEqual([...(released.releases?.j ?? [])].sort(), ['rv', 'rw'])
  assertRel(released.beta, 0.5, 'Frame 1001 β', 1e-9)
  assert.equal(imported.members.find((member) => member.name === 'Frame 1002')?.beta, undefined)

  // 编组：201 / 202 的构件成员与 203 的 joint 成员都保真；空组不建。
  const groupNames = new Map(imported.groups.map((group) => [group.id, group.name]))
  const groupsOf = (memberName: string): string[] => {
    const member = imported.members.find((candidate) => candidate.name === memberName)
    return (member?.groupIds ?? []).map((id) => groupNames.get(id) ?? `#${id}`).sort()
  }
  assert.deepEqual(groupsOf('Frame 1001'), ['屋面', '结构主体'].sort())
  assert.deepEqual(groupsOf('Area 1011'), ['结构主体'])
  const jointGroup = imported.groups.find((group) => group.name === '节点组')
  assert.ok(jointGroup !== undefined, '只含 joint 成员的编组也应导入')
  assert.equal(jointGroup.jointIds?.length, 1)
  const jointOfOrigin = document.joints.find(
    (joint) => nodeKey(joint.coords) === nodeKey([0, 0, 0]),
  )
  assert.equal(jointGroup.jointIds?.[0], jointOfOrigin?.id, '编组 joint 成员按 id 原样保真')

  // 荷载：按 pattern + member/结点 + direction 聚合后比较（beta≠0 会拆成两条 SAP 行）。
  // 只比较"本应导出"的荷载：全局方向 / 未导出构件 / 未导出样式的原始条目本来就会被跳过。
  const expectedSet: ExportFilter = {
    frameIds: new Set([1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1013]),
    surfaceIds: new Set([1011, 1012]),
    patternIds: new Set([1, 2, 3]),
  }
  const originalLine = lineAggregates(document, expectedSet)
  const importedLine = lineAggregates(imported)
  const lineKeys = new Set([...originalLine.keys(), ...importedLine.keys()])
  for (const key of lineKeys) {
    const expected = originalLine.get(key) ?? { q: 0, q2: 0 }
    const actual = importedLine.get(key) ?? { q: 0, q2: 0 }
    assertRel(actual.q, expected.q, `${key} q`)
    assertRel(actual.q2, expected.q2, `${key} q2`)
  }

  const originalNodal = nodalAggregates(document, expectedSet)
  const importedNodal = nodalAggregates(imported)
  const nodalKeys = new Set([...originalNodal.keys(), ...importedNodal.keys()])
  for (const key of nodalKeys) {
    const expected = originalNodal.get(key) ?? { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }
    const actual = importedNodal.get(key) ?? { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }
    for (const component of ['fx', 'fy', 'fz', 'mx', 'my', 'mz'] as const) {
      assertRel(actual[component], expected[component], `${key} ${component}`)
    }
  }

  const originalSurface = surfaceAggregates(document, expectedSet)
  const importedSurface = surfaceAggregates(imported)
  const surfaceKeys = new Set([...originalSurface.keys(), ...importedSurface.keys()])
  for (const key of surfaceKeys) {
    assertRel(importedSurface.get(key) ?? 0, originalSurface.get(key) ?? 0, `面荷载 ${key}`)
  }

  // 自重力 / 样式种类。
  for (const original of document.patterns) {
    if (original.id === 4) continue
    const reimported = imported.patterns.find((pattern) => pattern.name === original.name)
    assert.ok(reimported !== undefined, `缺少样式 ${original.name}`)
    assert.equal(reimported.kind, original.kind, `${original.name} kind`)
    assert.equal(reimported.selfWeightMultiplier, original.selfWeightMultiplier, `${original.name} 自重系数`)
  }
})

test('round-trip（mm）：坐标 / 材料 / 截面 / 荷载与 m 单位导出一致', () => {
  const metres = roundTrip('m')
  const millimetres = roundTrip('mm')
  assert.equal(millimetres.imported.members.length, metres.imported.members.length)
  assert.equal(millimetres.report.counts.joints, metres.report.counts.joints)
  assert.equal(millimetres.report.counts.loads, metres.report.counts.loads)
  for (const member of millimetres.imported.members) {
    const reference = metres.imported.members.find((candidate) => candidate.name === member.name)
    assert.ok(reference !== undefined)
    const points = memberPointsOf(millimetres.imported, member.id)
    const referencePoints = memberPointsOf(metres.imported, reference.id)
    for (let index = 0; index < 2; index += 1) {
      assertPoint(points[index], referencePoints[index] ?? [], `${member.name} 点 ${index}`)
    }
  }
  const q355 = millimetres.imported.materials.find((material) => material.name === 'Q355')
  assert.ok(q355 !== undefined)
  assertRel(q355.elastic.E, 2.06e8, 'mm 导出重导入 E（kPa）')
  assertRel(q355.elastic.density, (7850 * 9.80665) / 1000, 'mm 导出重导入密度（kN/m³）')
  const rect = millimetres.imported.frameSections.find((section) => section.name === 'R-RECT')
  assert.ok(rect !== undefined)
  assertRel(frameSectionDerived(rect, millimetres.imported.materials).A, 0.15, 'mm 导出重导入矩形面积')
})

/* ───────────────────── gravity 往返（P286） ───────────────────── */

/** 只有 gravity 荷载的最小文档：水平 / 竖杆 / 斜杆线荷载 + 水平板 / 竖墙面荷载。 */
function gravityDocument(): ProjectDocumentV8 {
  return makeDocumentV7({
    members: [
      { id: 2001, kind: 'frame', points: [[0, 0, 0], [6, 0, 0]], sectionId: 10, materialId: 1 },
      { id: 2002, kind: 'frame', points: [[0, 0, 0], [0, 0, 4]], sectionId: 10, materialId: 1 },
      { id: 2003, kind: 'frame', points: [[0, 0, 0], [3, 0, 4]], sectionId: 10, materialId: 1 },
      {
        id: 2011,
        kind: 'surface',
        points: [[0, 0, 3], [6, 4, 3]],
        corners: [[0, 0, 3], [6, 0, 3], [6, 4, 3], [0, 4, 3]],
        sectionId: 18,
        materialId: 2,
      },
      {
        id: 2012,
        kind: 'surface',
        points: [[0, 0, 0], [6, 0, 4]],
        corners: [[0, 0, 0], [6, 0, 0], [6, 0, 4], [0, 0, 4]],
        sectionId: 18,
        materialId: 2,
      },
    ],
    patterns: [
      {
        id: 1,
        name: 'D',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [
          { kind: 'line', member: 2001, direction: 'gravity', q: 10_000, q2: 20_000 },
          { kind: 'line', member: 2002, direction: 'gravity', q: 12_000 },
          { kind: 'line', member: 2003, direction: 'gravity', q: 15_000 },
          { kind: 'surface', member: 2011, direction: 'gravity', q: 5000 },
          { kind: 'surface', member: 2012, direction: 'gravity', q: 3000 },
        ],
      },
    ],
    groups: [],
    links: [],
    rigidLinks: [],
    isolatedNodes: [],
  })
}

test('gravity 往返：线 / 面荷载都写 Dir=Gravity（正集度），重导入回到 gravity 且 q 保真', () => {
  const document = gravityDocument()
  const exported = documentToS2k(document)
  const parsed = parseS2k(exported.text)
  const plan = planS2kImport(parsed, { name: 'gravity-roundtrip' })
  const imported = plan.document

  // ── 导出文本：5 条 Dir=Gravity，全部 CoordSys=GLOBAL 且集度为正 ──
  const frameRows = rowsOf(exported.text, 'FRAME LOADS - DISTRIBUTED')
  assert.equal(frameRows.length, 3)
  for (const row of frameRows) {
    assert.equal(field(row, 'CoordSys'), 'GLOBAL')
    assert.equal(field(row, 'Dir'), 'Gravity', 'gravity 不再伪装成 Local 2/3 或 global-Z')
    assert.ok(num(row, 'FOverLA') > 0, 'SAP Gravity 正值向下')
  }
  const areaRows = rowsOf(exported.text, 'AREA LOADS - UNIFORM')
  assert.equal(areaRows.length, 2)
  for (const row of areaRows) {
    assert.equal(field(row, 'CoordSys'), 'GLOBAL')
    assert.equal(field(row, 'Dir'), 'Gravity')
    assert.ok(num(row, 'UnifLoad') > 0)
  }

  // ── 重导入：方向回到 gravity，q / q2 保真（按构件几何匹配） ──
  const importedLoads = imported.patterns[0]?.loads ?? []
  const byMember = new Map<string, (typeof importedLoads)[number]>()
  for (const load of importedLoads) {
    if (load.kind !== 'line' && load.kind !== 'surface') continue
    byMember.set(memberKeyOf(imported, load.member), load)
  }
  const originalLine = document.patterns[0]?.loads.filter((load) => load.kind === 'line') ?? []
  for (const original of originalLine) {
    if (original.kind !== 'line') continue
    const key = memberKeyOf(document, original.member)
    const load = byMember.get(key)
    assert.ok(load !== undefined && load.kind === 'line', `缺少 ${key} 的线荷载`)
    assert.equal(load.direction, 'gravity', 'gravity 线荷载往返后仍是 gravity')
    assertRel(load.q, original.q, `${key} q`)
    assertRel(load.q2 ?? load.q, original.q2 ?? original.q, `${key} q2`)
  }
  const originalSurface = document.patterns[0]?.loads.filter((load) => load.kind === 'surface') ?? []
  for (const original of originalSurface) {
    if (original.kind !== 'surface') continue
    const key = memberKeyOf(document, original.member)
    const load = byMember.get(key)
    assert.ok(load !== undefined && load.kind === 'surface', `缺少 ${key} 的面荷载`)
    assert.equal(load.direction, 'gravity', 'gravity 面荷载往返后仍是 gravity')
    assertRel(load.q, original.q, `${key} q`)
  }
  // 竖墙 / 竖杆的 gravity 不再被跳过：计数里没有方向类 warning。
  const codes = new Set(plan.report.skipped.map((group) => group.code))
  assert.equal(codes.has('frame-load-axial'), false)
  assert.equal(codes.has('area-load-unsupported'), false)
})

/* ───────────────────── round-trip 辅助（内部） ───────────────────── */

interface LineAggregate {
  q: number
  q2: number
}

/** 只统计"本应导出"的荷载时用的过滤器（原始文档用；重导入结果不需要）。 */
interface ExportFilter {
  readonly frameIds: ReadonlySet<number>
  readonly surfaceIds: ReadonlySet<number>
  readonly patternIds: ReadonlySet<number>
}

/** 构件在聚合键里的稳定身份：用控制点坐标而不是 id（导入会重新发构件 id）。 */
function memberKeyOf(document: ProjectDocumentV8, memberId: number): string {
  const points = memberPointsOf(document, memberId)
  if (points.length === 0) return `#${memberId}`
  return points.map((point) => nodeKey(point)).join('~')
}

/**
 * 线荷载按 `pattern + 构件几何 + direction` 求和（beta≠0 的 SAP 拆分会被合并回来）。
 *
 * `gravity` 归一成 `global-Z` 的符号约定（q 向下为负）再比较：导出把
 * `gravity` 写成 `Dir=Gravity`、`global-Z` 也写 `Dir=Gravity`，重导入后
 * **两者都回到 `gravity`**——物理荷载相同，方向名以 gravity 为准。
 */
function lineAggregates(
  document: ProjectDocumentV8,
  filter?: ExportFilter,
): Map<string, LineAggregate> {
  const map = new Map<string, LineAggregate>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'line') continue
      if (load.direction === 'global-Z') continue
      if (load.direction !== 'local-v' && load.direction !== 'local-w' && load.direction !== 'gravity') {
        continue
      }
      if (filter !== undefined && !filter.frameIds.has(load.member)) continue
      // gravity 与 global-Z 是同一物理方向的两种写法：都归一成 gravity，
      // 且 q 在文档里已经同口径（gravity 向下为正）。
      const direction = load.direction
      const q = load.q
      const q2 = load.q2 ?? load.q
      const key = `${pattern.name}|${memberKeyOf(document, load.member)}|${direction}`
      const existing = map.get(key) ?? { q: 0, q2: 0 }
      existing.q += q
      existing.q2 += q2
      map.set(key, existing)
    }
  }
  return map
}

type NodalComponents = Record<'fx' | 'fy' | 'fz' | 'mx' | 'my' | 'mz', number>

/** 结点力按 `pattern + 物理结点` 求和（导入器把锚点规范到最小构件 id / i 端）。 */
function nodalAggregates(
  document: ProjectDocumentV8,
  filter?: ExportFilter,
): Map<string, NodalComponents> {
  const map = new Map<string, NodalComponents>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'nodal') continue
      const point = nodalPointOf(document, load)
      if (point === undefined) continue
      const key = `${pattern.name}|${nodeKey(point)}`
      const existing =
        map.get(key) ?? { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }
      existing.fx += load.components?.fx ?? 0
      existing.fy += load.components?.fy ?? 0
      existing.fz += load.components?.fz ?? 0
      existing.mx += load.components?.mx ?? 0
      existing.my += load.components?.my ?? 0
      existing.mz += load.components?.mz ?? 0
      map.set(key, existing)
    }
  }
  return map
}

/**
 * 面荷载按 `pattern + area + 归一方向` 求和（同一样式同方向多条会累加）。
 *
 * `gravity` 与 `global-Z` 都导出成 `Dir=Gravity`、重导入后都回到 `gravity`，
 * 所以统一按 `gravity` 的符号口径（向下为正）聚合；`local-z` 单独保留。
 */
function surfaceAggregates(
  document: ProjectDocumentV8,
  filter?: ExportFilter,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'surface') continue
      let direction: 'gravity' | 'local-w'
      let q: number
      if (load.direction === 'gravity') {
        direction = 'gravity'
        q = load.q
      } else if (load.direction === 'global-Z') {
        // global-Z 的正向是 +Z；重力口径向下为正，所以取负。
        direction = 'gravity'
        q = -load.q
      } else if (load.direction === 'local-w') {
        direction = 'local-w'
        q = load.q
      } else {
        continue
      }
      if (filter !== undefined && !filter.surfaceIds.has(load.member)) continue
      const key = `${pattern.name}|${memberKeyOf(document, load.member)}|${direction}`
      map.set(key, (map.get(key) ?? 0) + q)
    }
  }
  return map
}

/* ───────────────────── Link / 不等翼缘 I round-trip ───────────────────── */

test('round-trip（Link / 不等翼缘 I）：t2b/tfb、Link 表、1-joint SingleJoint、beta 与属性参数', () => {
  const base = makeDocumentV7()
  const adapted = adaptLegacyDefinitions(
    {
      materials: [Q355],
      frameSections: [
        {
          id: 22,
          name: 'H-UNEQ',
          shape: 'h',
          params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.012, bb: 0.25, tb: 0.016 },
        },
      ],
      surfaceSections: [],
    },
    [],
  )
  const unequal = adapted.frameSections[0]
  assert.ok(unequal !== undefined, '不等翼缘 H 应适配成 v10 I 截面')
  const j0 = base.joints[0]?.id
  const j1 = base.joints[1]?.id
  assert.ok(j0 !== undefined && j1 !== undefined)
  const zeroMatrix = (): number[] => Array.from({ length: 36 }, () => 0)
  const fdK1 = zeroMatrix()
  fdK1[0] = 100_000
  fdK1[7] = 200_000
  fdK1[1] = 50_000
  fdK1[6] = 50_000
  const fdK2 = zeroMatrix()
  fdK2[0] = 1_000_000
  const fdC1 = zeroMatrix()
  fdC1[0] = 1_000
  fdC1[7] = 2_000
  const fdC2 = zeroMatrix()
  fdC2[0] = 10_000
  const linkProperties: NonNullable<ProjectDocumentV8['linkProperties']> = [
    {
      id: 'linkprop-rigid',
      name: 'rigid',
      type: 'linear',
      mass: 0,
      weight: 0,
      rotInertia: [0, 0, 0],
      defLength: 0.001,
      defArea: 1e-6,
      pDelta: [0, 0, 0, 0],
      frequencyDependent: {
        frequencies: [1, 10],
        stiffness: [fdK1, fdK2],
        damping: [fdC1, fdC2],
      },
      directions: {
        U1: { fixed: true, effectiveStiffness: 0 },
        U2: { fixed: true, effectiveStiffness: 0 },
        U3: { fixed: true, effectiveStiffness: 0 },
        R1: { fixed: true, effectiveStiffness: 0 },
        R2: { fixed: true, effectiveStiffness: 0 },
        R3: { fixed: true, effectiveStiffness: 0 },
      },
    },
    {
      id: 'linkprop-damper',
      name: 'VDWX',
      type: 'damper',
      directions: {
        U2: {
          effectiveStiffness: 0,
          damping: 134005093.75,
          stiffness: 300000000,
          dampingExponent: 0.45,
          nonlinear: true,
        },
      },
    },
  ]
  const linkMembers: readonly DocumentMemberV8[] = [
    {
      id: 4000,
      kind: 'link',
      name: 'Link 4000',
      joints: [j0, j1],
      linkPropertyId: 'linkprop-rigid',
      beta: 0.5,
    },
    {
      id: 4001,
      kind: 'link',
      name: 'Link 4001',
      joints: [j0],
      linkPropertyId: 'linkprop-rigid',
      linkGround: true,
    },
  ]
  const document: ProjectDocumentV8 = {
    ...base,
    frameSections: [...base.frameSections, unequal],
    members: [...base.members.filter((member) => member.kind !== 'link'), ...linkMembers],
    linkProperties,
  }

  const exported = documentToS2k(document, { units: 'm' })
  assert.equal(exported.stats.links, 2)
  assert.equal(exported.stats.linkProperties, 2)

  const unequalRow = rowBy(rowsOf(exported.text, 'FRAME SECTION PROPERTIES 01'), 'SectionName', 'H-UNEQ')
  assert.equal(field(unequalRow, 'Shape'), 'I/Wide Flange')
  assert.equal(num(unequalRow, 't2'), 0.2)
  assert.equal(num(unequalRow, 'tf'), 0.012)
  assert.equal(num(unequalRow, 't2b'), 0.25)
  assert.equal(num(unequalRow, 'tfb'), 0.016)

  const connectivity = rowsOf(exported.text, 'CONNECTIVITY - LINK')
  assert.equal(connectivity.length, 2)
  const link4000 = rowBy(connectivity, 'Link', '4000')
  assert.equal(field(link4000, 'JointI'), String(j0))
  assert.equal(field(link4000, 'JointJ'), String(j1))
  const link4001 = rowBy(connectivity, 'Link', '4001')
  assert.equal(field(link4001, 'JointI'), String(j0))
  assert.equal(field(link4001, 'JointJ'), undefined, '1-joint 不写 JointJ')

  const assignments = rowsOf(exported.text, 'LINK PROPERTY ASSIGNMENTS')
  const assignment4000 = rowBy(assignments, 'Link', '4000')
  assert.equal(field(assignment4000, 'LinkJoints'), 'TwoJoint')
  assert.equal(field(assignment4000, 'LinkProp'), 'rigid')
  assert.equal(field(assignment4000, 'LinkType'), 'Linear')
  assert.equal(field(assignment4000, 'LinkFDProp'), 'rigid-FD')
  const assignment4001 = rowBy(assignments, 'Link', '4001')
  assert.equal(field(assignment4001, 'LinkJoints'), 'SingleJoint')
  assert.equal(field(assignment4001, 'LinkProp'), 'rigid')

  const general = rowsOf(exported.text, 'LINK PROPERTY DEFINITIONS 01')
  assert.ok(general.some((entry) => field(entry, 'Link') === 'rigid' && field(entry, 'LinkType') === 'Linear'))
  assert.ok(
    general.some((entry) => field(entry, 'Link') === 'VDWX' && field(entry, 'LinkType') === 'Damper - Exponential'),
  )
  const linearRows = rowsOf(exported.text, 'LINK PROPERTY DEFINITIONS 02')
  assert.equal(linearRows.filter((entry) => field(entry, 'Link') === 'rigid').length, 6)
  assert.ok(
    linearRows
      .filter((entry) => field(entry, 'Link') === 'rigid')
      .every((entry) => field(entry, 'Fixed') === 'Yes'),
  )
  const damperRows = rowsOf(exported.text, 'LINK PROPERTY DEFINITIONS 04')
  assert.equal(damperRows.length, 1)
  assert.equal(field(damperRows[0] as S2kRow, 'DOF'), 'U2')
  assertRel(num(damperRows[0] as S2kRow, 'TransC'), 134005093.75, 'damper TransC')
  assertRel(num(damperRows[0] as S2kRow, 'TransK'), 300000000, 'damper TransK')
  assertRel(num(damperRows[0] as S2kRow, 'CExp'), 0.45, 'damper CExp')

  const axesRows = rowsOf(exported.text, 'LINK LOCAL AXES ASSIGNMENTS 1')
  assert.equal(axesRows.length, 1)
  assertRel(num(rowBy(axesRows, 'Link', '4000'), 'Angle'), (0.5 * 180) / Math.PI, 'Link beta 导出角')

  const frequencyGeneral = rowsOf(exported.text, 'LINK FREQUENCY DEPENDENT PROPERTIES 01')
  assert.equal(frequencyGeneral.length, 1)
  assert.equal(field(frequencyGeneral[0] as S2kRow, 'Link'), 'rigid-FD')
  const frequencyDetails = rowsOf(exported.text, 'LINK FREQUENCY DEPENDENT PROPERTIES 02')
  assert.ok(frequencyDetails.length >= 2)
  const frequency1U1 = frequencyDetails.find(
    (entry) => field(entry, 'DOF') === 'U1' && num(entry, 'Frequency') === 1,
  )
  assert.ok(frequency1U1 !== undefined)
  assertRel(num(frequency1U1, 'TransK'), 100_000, 'FD TransK')
  assertRel(num(frequency1U1, 'TransC'), 1_000, 'FD TransC')

  const parsed = parseS2k(exported.text)
  const imported = planS2kImport(parsed, { name: 'roundtrip-link' }).document
  const importedLinks = imported.members.filter((member) => member.kind === 'link')
  assert.equal(importedLinks.length, 2)
  const imported4000 = importedLinks.find((member) => member.name === 'Link 4000')
  assert.ok(imported4000 !== undefined)
  assert.deepEqual(imported4000.joints, [j0, j1])
  assert.equal(imported4000.linkPropertyId, 'linkprop-rigid')
  assertRel(imported4000.beta ?? 0, 0.5, '重导入 Link beta')
  const imported4001 = importedLinks.find((member) => member.name === 'Link 4001')
  assert.ok(imported4001 !== undefined)
  assert.deepEqual(imported4001.joints, [j0])
  assert.equal(imported4001.linkGround, true)
  assert.equal(imported4001.linkPropertyId, 'linkprop-rigid')

  const importedRigid = imported.linkProperties?.find((property) => property.name === 'rigid')
  assert.equal(importedRigid?.type, 'linear')
  assert.equal(importedRigid?.id, 'linkprop-rigid')
  assert.deepEqual(importedRigid?.frequencyDependent?.frequencies, [1, 10])
  assertRel(importedRigid?.frequencyDependent?.stiffness[0]?.[0], 100_000, '重导入 FD K11')
  assertRel(importedRigid?.frequencyDependent?.stiffness[0]?.[7], 200_000, '重导入 FD K22')
  assertRel(importedRigid?.frequencyDependent?.stiffness[0]?.[1], 50_000, '重导入 FD K12')
  assertRel(importedRigid?.frequencyDependent?.stiffness[1]?.[0], 1_000_000, '重导入 FD K11 高频')
  assertRel(importedRigid?.frequencyDependent?.damping[0]?.[0], 1_000, '重导入 FD C11')
  for (const dof of ['U1', 'U2', 'U3', 'R1', 'R2', 'R3'] as const) {
    assert.equal(importedRigid?.directions[dof]?.fixed, true)
    assert.equal(importedRigid?.directions[dof]?.effectiveStiffness, 0)
  }
  const importedDamper = imported.linkProperties?.find((property) => property.name === 'VDWX')
  assert.equal(importedDamper?.type, 'damper')
  assertRel(importedDamper?.directions.U2?.damping, 134005093.75, '重导入 damper damping')
  assertRel(importedDamper?.directions.U2?.stiffness, 300000000, '重导入 damper stiffness')
  assertRel(importedDamper?.directions.U2?.dampingExponent, 0.45, '重导入 damper CExp')

  const importedSection = imported.frameSections.find((section) => section.name === 'H-UNEQ')
  const importedPart = importedSection?.parts[0]
  assert.equal(importedPart?.shape, 'I')
  if (importedPart?.shape !== 'I') throw new Error('H-UNEQ 重导入应为 I part')
  assertRel(importedPart.flangeWidth, 0.2, '重导入 I 上翼缘宽')
  assertRel(importedPart.bottomFlangeWidth, 0.25, '重导入 I 下翼缘宽')
  assertRel(importedPart.flangeThickness, 0.012, '重导入 I 上翼缘厚')
  assertRel(importedPart.bottomFlangeThickness, 0.016, '重导入 I 下翼缘厚')
})

test('round-trip（coupled-linear）：02 - LINEAR 耦合对行写 6×6 矩阵并重导入为 coupled-linear', () => {
  const base = makeDocumentV7()
  const j0 = base.joints[0]?.id
  const j1 = base.joints[1]?.id
  assert.ok(j0 !== undefined && j1 !== undefined)
  const K = Array.from({ length: 36 }, () => 0)
  K[0] = 1_000_000
  K[7] = 2_000_000
  K[1] = 50_000
  K[6] = 50_000
  K[3] = 300
  K[18] = 300
  const C = Array.from({ length: 36 }, () => 0)
  C[0] = 10_000
  C[1] = 5_000
  C[6] = 5_000
  C[3] = 30
  C[18] = 30
  const linkProperties: NonNullable<ProjectDocumentV8['linkProperties']> = [
    {
      id: 'linkprop-coupled',
      name: 'COUPLED',
      type: 'coupled-linear',
      coupledStiffness: K,
      coupledDamping: C,
      directions: {
        U1: { effectiveStiffness: 1_000_000, effectiveDamping: 10_000 },
        U2: { effectiveStiffness: 2_000_000 },
        U3: { fixed: true, effectiveStiffness: 0 },
        R1: { fixed: true, effectiveStiffness: 0 },
        R2: { fixed: true, effectiveStiffness: 0 },
        R3: { fixed: true, effectiveStiffness: 0 },
      },
    },
  ]
  const document: ProjectDocumentV8 = {
    ...base,
    members: [
      ...base.members.filter((member) => member.kind !== 'link'),
      {
        id: 4002,
        kind: 'link',
        name: 'Link 4002',
        joints: [j0, j1],
        linkPropertyId: 'linkprop-coupled',
      },
    ],
    linkProperties,
  }
  const exported = documentToS2k(document, { units: 'm' })
  assert.equal(exported.stats.links, 1)
  assert.equal(exported.stats.linkProperties, 1)
  const general = rowsOf(exported.text, 'LINK PROPERTY DEFINITIONS 01')
  assert.equal(field(rowBy(general, 'Link', 'COUPLED'), 'LinkType'), 'Linear')
  const linear = rowsOf(exported.text, 'LINK PROPERTY DEFINITIONS 02')
  const coupled = linear.filter((entry) => field(entry, 'Link') === 'COUPLED')
  assert.ok(coupled.some((entry) => field(entry, 'DOF') === 'U1U2' && num(entry, 'TransKE') === 50_000))
  assert.ok(coupled.some((entry) => field(entry, 'DOF') === 'U1R1' && num(entry, 'TransRotKE') === 300))
  assert.ok(coupled.some((entry) => field(entry, 'DOF') === 'R1' && field(entry, 'Fixed') === 'Yes'))
  assert.equal(coupled.length, 6 + 15, '6 个对角行 + 15 个耦合对行')

  const imported = planS2kImport(parseS2k(exported.text), { name: 'roundtrip-coupled' }).document
  const property = imported.linkProperties?.find((candidate) => candidate.name === 'COUPLED')
  assert.equal(property?.type, 'coupled-linear')
  assertRel(property?.coupledStiffness?.[0], 1_000_000, '重导入 U1 对角刚度')
  assertRel(property?.coupledStiffness?.[7], 2_000_000, '重导入 U2 对角刚度')
  assertRel(property?.coupledStiffness?.[1], 50_000, '重导入 U1U2 耦合刚度')
  assertRel(property?.coupledStiffness?.[3], 300, '重导入 U1R1 耦合刚度')
  assertRel(property?.coupledDamping?.[3], 30, '重导入 U1R1 耦合阻尼')
  assert.equal(property?.directions.R1?.fixed, true)
  assert.equal(imported.members.find((member) => member.kind === 'link')?.linkPropertyId, 'linkprop-COUPLED')
})

test('S2K Link 表编号：tc-friction 与 plastic-wen 不再共用 09 表号，且可无损往返', () => {
  const base = makeDocumentV7()
  const j0 = base.joints[0]?.id
  const j1 = base.joints[1]?.id
  assert.ok(j0 !== undefined && j1 !== undefined)
  const doc: ProjectDocumentV8 = {
    ...base,
    linkProperties: [
      {
        id: 'lp-wen',
        name: 'WEN1',
        type: 'plastic-wen',
        directions: {
          U1: { effectiveStiffness: 1e6, nonlinear: true, stiffness: 2e6, yieldStrength: 5e4, postYieldStiffnessRatio: 0.05, yieldExponent: 2 },
        },
      },
      {
        id: 'lp-tc',
        name: 'TCFP1',
        type: 'tc-friction-isolator',
        directions: {
          U1: { effectiveStiffness: 1e7, nonlinear: true, stiffness: 1e7, tensionStiffness: 5e5, uplift: true, upliftClearance: 0.002 },
          U2: { effectiveStiffness: 2e5, nonlinear: true, stiffness: 2e5, frictionCoefficientSlow: 0.04, frictionCoefficientFast: 0.08, rateParameter: 20, radius: 1.5 },
        },
      },
    ],
    members: [
      ...base.members.filter((member) => member.kind !== 'link'),
      { id: 4101, kind: 'link', name: 'Link 4101', joints: [j0], linkGround: true, linkPropertyId: 'lp-wen' },
      { id: 4102, kind: 'link', name: 'Link 4102', joints: [j1], linkGround: true, linkPropertyId: 'lp-tc' },
    ],
  }
  const exported = documentToS2k(doc, { units: 'm' })
  assert.match(exported.text, /TABLE:\s+"LINK PROPERTY DEFINITIONS 09 - PLASTIC \(WEN\)"/)
  assert.match(exported.text, /TABLE:\s+"LINK PROPERTY DEFINITIONS 11 - TC SLIDING ISOLATOR"/)
  assert.doesNotMatch(exported.text, /LINK PROPERTY DEFINITIONS 09 - TC SLIDING ISOLATOR/)
  const imported = planS2kImport(parseS2k(exported.text), { name: 'roundtrip-tc-wen' }).document
  assert.equal(imported.linkProperties?.find((p) => p.name === 'WEN1')?.type, 'plastic-wen')
  assert.equal(imported.linkProperties?.find((p) => p.name === 'TCFP1')?.type, 'tc-friction-isolator')
})
