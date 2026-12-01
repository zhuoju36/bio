/**
 * SAP2000 `.s2k` 导出（P7.18）的**决策点测试**。
 *
 * 覆盖四层：
 *
 *  1. 文本格式：表顺序 / 表名 / 列名 / 行数 / 单位（m 与 mm）与数值反算；
 *  2. 映射：材料、五种原生截面与 SD 回退、支座掩码、释放、beta、三类荷载、
 *     编组；体块 / 变截面 / 只导荷面 / Link / 全局方向荷载的 warning + 计数；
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
  FORMAT_VERSION,
  createBuiltinSectionShapeRegistry,
  nodeKey,
} from '@building-in-one/bio-struct-analysis'
import type {
  ComputedSection,
  DocumentLink,
  DocumentMember,
  DocumentRigidLink,
  FrameSectionDef,
  Group,
  LoadPattern,
  MaterialDef,
  Point3,
  ProjectDocument,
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
    releases: { i: ['ry', 'rz'], j: ['ry', 'rz'] },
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
      { kind: 'line', member: 1001, direction: 'local-y', q: -1000, q2: -2000 },
      { kind: 'line', member: 1002, direction: 'local-z', q: 5000 },
      { kind: 'line', member: 1005, direction: 'local-z', q: 2000 },
      // 全局方向线荷载：本期不导出（应计入 skipped，不静默丢分量）。
      { kind: 'line', member: 1005, direction: 'global-Z', q: -500 },
      { kind: 'surface', member: 1011, direction: 'global-Z', q: -5000 },
      { kind: 'surface', member: 1011, direction: 'local-z', q: 2000 },
    ],
  },
  {
    id: 2,
    name: 'L',
    kind: 'live',
    loads: [
      { kind: 'nodal', member: 1004, end: 'j', components: { fy: 500 } },
      { kind: 'line', member: 1001, direction: 'local-y', q: 100 },
      // 只导荷面上的面荷载：随面一起跳过。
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
    formatVersion: FORMAT_VERSION,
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

const shapeRegistry = createBuiltinSectionShapeRegistry()

function computedOf(shape: FrameSectionDef['shape'], params: Readonly<Record<string, number>>): ComputedSection {
  const spec = shapeRegistry.get(shape)
  assert.ok(spec !== undefined, `形状 ${shape} 未注册`)
  return spec.compute(params)
}

function memberById(document: ProjectDocument, id: number): DocumentMember | undefined {
  return document.members.find((member) => member.id === id)
}

/** 构件端点坐标（与文档契约一致：面用 points[0] / points[last]）。 */
function anchorPointOf(document: ProjectDocument, memberId: number, end: 'i' | 'j'): Point3 | undefined {
  const member = memberById(document, memberId)
  if (member === undefined) return undefined
  const points = member.points
  if (!Array.isArray(points) || points.length === 0) return undefined
  const point = end === 'i' ? points[0] : points[points.length - 1]
  return point === undefined ? undefined : [point[0], point[1], point[2]]
}

function roundTrip(units: 'm' | 'mm' = 'm') {
  const document = makeDocument()
  const exported = documentToS2k(document, { units })
  const parsed = parseS2k(exported.text)
  const plan = planS2kImport(parsed, { name: 'roundtrip' })
  return { document, exported, parsed, imported: plan.document, report: plan.report }
}

/* ─────────────────────────── 文本格式 ─────────────────────────── */

test('表：19 张表按设计顺序写出，PROGRAM CONTROL 最先，完整表名可被导入器前缀匹配', () => {
  const result = documentToS2k(makeDocument())
  const parsed = parseS2k(result.text)
  assert.deepEqual(parsed.tableNames, [
    'PROGRAM CONTROL',
    'JOINT COORDINATES',
    'CONNECTIVITY - FRAME',
    'CONNECTIVITY - AREA',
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
    'GROUPS 1 - DEFINITIONS',
    'GROUPS 2 - ASSIGNMENTS',
  ])
  assert.equal(result.stats.tables, 19)
  assert.equal(parsed.units?.raw, 'N, m, C')
  // 表序 / 表名都要能被导入器（按 `名字 - 后缀` 前缀）读回。
  assert.ok(s2kTableOf(parsed, 'MATERIAL PROPERTIES 01') !== undefined)
  assert.ok(s2kTableOf(parsed, 'FRAME RELEASE ASSIGNMENTS 1') !== undefined)
  assert.ok(s2kTableOf(parsed, 'GROUPS 2') !== undefined)
})

test('表：行数 / 列名与导入器读取的键一致；空表也写出', () => {
  const result = documentToS2k(makeDocument())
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
  const emptyDoc = makeDocument({
    patterns: [],
    supports: [],
    groups: [],
  })
  const empty = documentToS2k(emptyDoc)
  assert.equal(rowsOf(empty.text, 'JOINT RESTRAINT ASSIGNMENTS').length, 0)
  assert.equal(rowsOf(empty.text, 'GROUPS 1 - DEFINITIONS').length, 0)
})

test('单位 m：坐标 / E / 密度 / α / 面积 / 线荷载按 SI 原值写', () => {
  const result = documentToS2k(makeDocument(), { units: 'm' })
  assert.equal(result.stats.joints, 11)
  assert.equal(result.stats.frames, 9)
  assert.equal(result.stats.areas, 1)
  assert.equal(result.stats.members, 10)
  assert.equal(result.stats.materials, 2)
  assert.equal(result.stats.frameSections, 8)
  assert.equal(result.stats.surfaceSections, 1)
  assert.equal(result.stats.supports, 3)
  assert.equal(result.stats.releases, 1)
  assert.equal(result.stats.localAxes, 1)
  assert.equal(result.stats.patterns, 3)
  assert.equal(result.stats.loads, 10)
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
  // 竖向杆的 SAP 默认局部轴是 SAP2=+u、SAP3=+v；文档 local-z（=v）对应 Dir=3。
  assertRel(num(line, 'FOverLA'), 5000, '竖向构件 local-z 线荷载（SAP Local 3）')
  assert.equal(field(line, 'CoordSys'), 'Local')

  const bbox = result.bbox
  assertPoint(bbox.min, [0, 0, 0], 'bbox.min')
  assertPoint(bbox.max, [12, 4, 6], 'bbox.max')
})

test('单位 mm：坐标 ×1000、E 用 N/mm²、密度用 N·s²/mm⁴、线荷载 N/mm', () => {
  const result = documentToS2k(makeDocument(), { units: 'mm' })
  assert.equal(result.stats.joints, 11)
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
  assertRel(num(line, 'FOverLA'), 5, '竖向构件 local-z 线荷载（N/mm）', 1e-9)

  const nodal = rowsOf(result.text, 'JOINT LOADS - FORCE')[0]
  assert.ok(nodal !== undefined)
  assert.equal(num(nodal, 'F3'), -25000, '力不随长度单位变化')
  assert.equal(num(nodal, 'M2'), 500e3, '力矩 N·mm = N·m ×1000')
})

test('文本：同一份文档两次导出逐字节一致（文件头不写时间戳）', () => {
  const first = documentToS2k(makeDocument())
  const second = documentToS2k(makeDocument())
  // guid 不参与导出（实体按 id 引用），所以只有文档内容影响文本。
  assert.equal(first.text, second.text)
})

/* ─────────────────────────── 形状映射 ─────────────────────────── */

test('截面：ring→Pipe、box→Box/Tube、rect→Rectangular、circle→Circle、等翼缘 h→I/Wide Flange', () => {
  const result = documentToS2k(makeDocument())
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
})

test('截面：channel / tee / angle 写 SD Section + 完整特性，并有降级警告', () => {
  const result = documentToS2k(makeDocument())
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

test('截面：原生几何不成立时回退 SD；无特性可算则跳过并计数', () => {
  const badRing: FrameSectionDef = { id: 20, name: 'BAD-RING', shape: 'ring', params: { d: 0.1, t: 0.06 } }
  const goodRing: FrameSectionDef = {
    id: 21,
    name: 'PROP-RING',
    shape: 'ring',
    params: { d: 0.1, t: 0.06 },
    properties: { A: 0.01, Iu: 1e-6, Iv: 1e-6, J: 2e-6 },
  }
  const result = documentToS2k(
    makeDocument({
      frameSections: [badRing, goodRing],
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
  assert.equal(field(rows[0] as S2kRow, 'SectionName'), 'PROP-RING')
  assert.equal(field(rows[0] as S2kRow, 'Shape'), 'SD Section')
  assert.equal(result.skipped.find((group) => group.code === 'frame-section-not-exported')?.count, 1)
})

test('截面：不等翼缘 H（bb/tb）走 SD 并警告（SAP 行没有 bb/tb 列）', () => {
  const unequal: FrameSectionDef = {
    id: 22,
    name: 'H-UNEQUAL',
    shape: 'h',
    params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.012, bb: 0.25, tb: 0.016 },
  }
  const result = documentToS2k(
    makeDocument({
      frameSections: [unequal],
      members: [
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
    }),
  )
  const row = rowsOf(result.text, 'FRAME SECTION PROPERTIES 01')[0]
  assert.ok(row !== undefined)
  assert.equal(field(row, 'Shape'), 'SD Section')
  assert.ok(result.warnings.some((warning) => warning.code === 'section-sd-fallback'))
})

/* ───────────────────── 支座 / 释放 / β ───────────────────── */

test('支座：按结点合并掩码，写 U1…R3=Yes/No；弹簧支座跳过并计数', () => {
  const result = documentToS2k(makeDocument())
  const rows = rowsOf(result.text, 'JOINT RESTRAINT ASSIGNMENTS')
  assert.equal(rows.length, 3)
  const fixed = rowBy(rows, 'Joint', '1')
  for (const key of ['U1', 'U2', 'U3', 'R1', 'R2', 'R3']) assert.equal(field(fixed, key), 'Yes')
  const pinned = rowBy(rows, 'Joint', '3')
  assert.deepEqual(['U1', 'U2', 'U3', 'R1', 'R2', 'R3'].map((key) => field(pinned, key)), [
    'Yes',
    'Yes',
    'Yes',
    'No',
    'No',
    'No',
  ])
  const roller = rowBy(rows, 'Joint', '4')
  assert.equal(field(roller, 'U3'), 'Yes')
  assert.equal(field(roller, 'U1'), 'No')
  assert.ok(result.warnings.some((warning) => warning.code === 'support-springs-not-exported'))
  assert.equal(result.skipped.find((group) => group.code === 'support-not-exported')?.count, 2)
})

test('释放：两端 6 自由度按导入器 RELEASE_KEYS 写 Yes/No', () => {
  const result = documentToS2k(makeDocument())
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
  const mechanism = makeDocument({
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
        releases: { i: ['ux'], j: ['ux'] },
      },
    ],
    supports: [],
    patterns: [],
    groups: [],
  })
  const result = documentToS2k(mechanism)
  assert.equal(rowsOf(result.text, 'FRAME RELEASE ASSIGNMENTS 1').length, 0)
  assert.equal(result.skipped.find((group) => group.code === 'release-mechanism-not-exported')?.count, 1)
})

test('β：只对 β≠0 的框架写 FRAME LOCAL AXES，角度从弧度换算为度', () => {
  const result = documentToS2k(makeDocument())
  const rows = rowsOf(result.text, 'FRAME LOCAL AXES ASSIGNMENTS 1')
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.ok(row !== undefined)
  assert.equal(field(row, 'Frame'), '1001')
  assertRel(num(row, 'Angle'), (0.5 * 180) / Math.PI, 'Angle（度）', 1e-9)
  assert.equal(field(row, 'AdvanceAxes'), 'No')
})

/* ─────────────────────────── 荷载 ─────────────────────────── */

test('结点力：六个分量直写 GLOBAL；全零 / 锚在未导出构件 → 计数跳过', () => {
  const result = documentToS2k(makeDocument())
  const rows = rowsOf(result.text, 'JOINT LOADS - FORCE')
  assert.equal(rows.length, 2)
  const nodal = rows.find((row) => field(row, 'LoadPat') === 'D')
  assert.ok(nodal !== undefined)
  assert.equal(field(nodal, 'CoordSys'), 'GLOBAL')
  assert.equal(num(nodal, 'F1'), 1000)
  assert.equal(num(nodal, 'F3'), -25000)
  assert.equal(num(nodal, 'M2'), 500)
  assert.equal(num(nodal, 'M1'), 0)
  // W 样式的结点力锚在被跳过的变截面构件上。
  assert.equal(result.skipped.find((group) => group.code === 'nodal-load-not-exported')?.count, 1)
})

test('线荷载：局部 y / z 反解为 SAP Local 2 / 3；beta≠0 拆两行；全局方向跳过', () => {
  const result = documentToS2k(makeDocument())
  const rows = rowsOf(result.text, 'FRAME LOADS - DISTRIBUTED')
  const forFrame = (id: string) => rows.filter((row) => field(row, 'Frame') === id)

  // beta=0.5 的构件 1001（local-y −1000/−2000）：两个方向分量都非零 → 两行。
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

  // 竖向构件 1002（local-z 5000）：SAP 默认局部轴是 SAP2=+u、SAP3=+v，
  // 所以 beta=0 时只有 Dir=3 一行。
  const vertical = forFrame('1002')
  assert.equal(vertical.length, 1)
  const verticalRow = vertical[0]
  assert.ok(verticalRow !== undefined)
  assert.equal(field(verticalRow, 'Dir'), '3')
  assertRel(num(verticalRow, 'FOverLA'), 5000, '竖向构件线荷载')

  // 水平构件 1005（local-z 2000）→ Dir=2。
  const horizontal = forFrame('1005')
  assert.equal(horizontal.length, 1)
  const horizontalRow = horizontal[0]
  assert.ok(horizontalRow !== undefined)
  assert.equal(field(horizontalRow, 'Dir'), '2')

  // global-Z 线荷载不导出（计入 skipped）。
  assert.equal(result.skipped.find((group) => group.code === 'line-load-direction-not-exported')?.count, 1)
})

test('面荷载：global-Z → Gravity（符号反解）；local-z → Local 3；其它方向跳过', () => {
  const result = documentToS2k(makeDocument())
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
  // 只导荷面上的面荷载随面一起跳过。
  assert.equal(result.skipped.find((group) => group.code === 'area-load-not-exported')?.count, 1)
})

test('荷载样式：Dead/Live/Wind 映射 DesignType；prestress 整条跳过并计数', () => {
  const result = documentToS2k(makeDocument())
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

test('编组：GROUPS 1 写全部组名，GROUPS 2 只写 Frame / Area 成员；节点成员警告', () => {
  const result = documentToS2k(makeDocument())
  const definitions = rowsOf(result.text, 'GROUPS 1 - DEFINITIONS')
  assert.deepEqual(
    definitions.map((row) => field(row, 'GroupName')),
    ['结构主体', '屋面', '节点组', '空组'],
  )
  const assignments = rowsOf(result.text, 'GROUPS 2 - ASSIGNMENTS')
  const pairs = assignments.map((row) => [field(row, 'GroupName'), field(row, 'ObjectType'), field(row, 'ObjectLabel')])
  // 变截面构件 1009 被跳过，它的编组归属也随之跳过（skipped 里计数）。
  assert.deepEqual(pairs, [
    ['结构主体', 'Frame', '1001'],
    ['结构主体', 'Area', '1011'],
    ['屋面', 'Frame', '1001'],
    ['屋面', 'Frame', '1008'],
  ])
  assert.ok(result.warnings.some((warning) => warning.code === 'group-node-members-not-exported'))
  assert.equal(result.skipped.find((group) => group.code === 'group-member-not-exported')?.count, 1)
})

/* ───────────────────── 排除项 / 错误路径 ───────────────────── */

test('排除项：体块 / 变截面 / 只导荷面 / Link / 刚性连接 / 孤立节点逐类计数', () => {
  const result = documentToS2k(makeDocument())
  const skipped = new Map(result.skipped.map((group) => [group.code, group.count]))
  assert.equal(skipped.get('member-solid-not-exported'), 1)
  assert.equal(skipped.get('frame-taper-not-exported'), 1)
  assert.equal(skipped.get('surface-load-only-not-exported'), 1)
  assert.equal(skipped.get('link-not-exported'), 1)
  assert.equal(skipped.get('rigid-link-not-exported'), 1)
  assert.equal(skipped.get('isolated-node-not-exported'), 1)
  // 刚臂偏移不是"跳过构件"，而是保留几何 + 明确警告。
  assert.ok(result.warnings.some((warning) => warning.code === 'member-offsets-not-exported'))
  assert.equal(result.stats.members, 10)
})

test('空模型：只有体块 / 只导荷面 → S2kExportError s2k-nothing-to-export（含 skipped）', () => {
  const document = makeDocument({
    members: MEMBERS.filter((member) => member.id === 1010 || member.id === 1012),
    supports: [],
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

test('请求：units 非法 400、无 service 503、读不到文档 409、非对象 400', async () => {
  const document = makeDocument()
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
  const document = makeDocument({ name: '门式刚架/方案 A' })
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
  assert.equal(body.stats.members, 10)
  assert.equal(body.stats.tables, 19)
  assert.ok(body.warnings.length > 0)
  assert.ok(body.notes.some((note) => note.includes('SD Section')))
  // 导出文本必须能被本仓库导入器读回（请求层的核心契约）。
  assert.ok(parseS2k(body.text).tables.size === 19)
})

test('请求：空模型 422 并带 skipped 明细', async () => {
  const onlySolid = makeDocument({
    members: MEMBERS.filter((member) => member.id === 1010),
    supports: [],
    patterns: [],
    groups: [],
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
  assert.equal(imported.members.length, exported.stats.members)
  assert.equal(imported.frameSections.length, exported.stats.frameSections)
  assert.equal(imported.surfaceSections.length, exported.stats.surfaceSections)
  assert.equal(imported.materials.length, exported.stats.materials)
  assert.equal(imported.supports.length, exported.stats.supports)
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
  // SD 回退的显示降级是已知行为（形状 → 等效圆），必须显式可见。
  assert.ok(warningCodes.has('frame-section-sd-display-circle'))

  // 坐标（几何保真，绝对 1e-9 m）。
  for (const id of [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1013]) {
    const original = memberById(document, id)
    const reimported = imported.members.find((member) => member.name === `Frame ${id}`)
    assert.ok(original !== undefined && reimported !== undefined, `缺少构件 ${id}`)
    assertPoint(reimported.points[0], original.points[0] ?? [], `Frame ${id} i 端`)
    assertPoint(reimported.points[1], original.points[1] ?? [], `Frame ${id} j 端`)
    const importedSection = imported.frameSections.find((section) => section.id === reimported.sectionId)
    const originalSection = document.frameSections.find((section) => section.id === original.sectionId)
    assert.equal(importedSection?.name, originalSection?.name, `Frame ${id} 截面引用`)
    const importedMaterial = imported.materials.find((material) => material.id === reimported.materialId)
    const originalMaterial = document.materials.find((material) => material.id === original.materialId)
    assert.equal(importedMaterial?.name, originalMaterial?.name, `Frame ${id} 材料引用`)
  }
  const area = imported.members.find((member) => member.name === 'Area 1011')
  const areaOriginal = memberById(document, 1011)
  assert.ok(area !== undefined && areaOriginal !== undefined)
  for (let index = 0; index < 4; index += 1) {
    assertPoint(area.corners?.[index], areaOriginal.corners?.[index] ?? [], `Area 1011 角点 ${index}`)
  }

  // 材料：E / ν / 密度 / αT（相对 1e-6）。
  for (const original of document.materials) {
    const reimported = imported.materials.find((material) => material.name === original.name)
    assert.ok(reimported !== undefined, `缺少材料 ${original.name}`)
    assertRel(reimported.E, original.E, `${original.name} E`)
    if (original.nu !== undefined) assertRel(reimported.nu, original.nu, `${original.name} ν`, 1e-9)
    if (original.density !== undefined) assertRel(reimported.density, original.density, `${original.name} 密度`)
    if (original.alphaT !== undefined) assertRel(reimported.alphaT, original.alphaT, `${original.name} αT`)
  }

  // 截面：原生形状参数保真；SD 回退形状降级为 circle 但特性保真。
  const nativeShapes: Readonly<Record<number, string>> = {
    10: 'ring',
    11: 'box',
    12: 'rect',
    13: 'circle',
    14: 'h',
  }
  for (const original of document.frameSections) {
    const reimported = imported.frameSections.find((section) => section.name === original.name)
    assert.ok(reimported !== undefined, `缺少截面 ${original.name}`)
    const expected = computedOf(original.shape, original.params)
    assert.equal(reimported.shape, nativeShapes[original.id] ?? 'circle', `${original.name} 形状`)
    if (nativeShapes[original.id] !== undefined) {
      for (const [key, value] of Object.entries(original.params)) {
        assertRel(reimported.params[key], value, `${original.name}.${key}`)
      }
    }
    const properties = reimported.properties
    assert.ok(properties !== undefined, `${original.name} 应带显式特性`)
    assertRel(properties.A, expected.A, `${original.name} A`)
    assertRel(properties.J, expected.J, `${original.name} J`)
    assertRel(properties.Iu, expected.Iu, `${original.name} Iu`)
    assertRel(properties.Iv, expected.Iv, `${original.name} Iv`)
    if (expected.Wu !== undefined) assertRel(properties.Wu, expected.Wu, `${original.name} Wu`)
    if (expected.WplU !== undefined) assertRel(properties.WplU, expected.WplU, `${original.name} WplU`)
    if (expected.Asu !== undefined) assertRel(properties.Asu, expected.Asu, `${original.name} Asu`)
  }
  const slab = imported.surfaceSections.find((section) => section.name === 'SLAB')
  assert.ok(slab !== undefined)
  assertRel(slab.params['thickness'], 0.12, '面厚度')

  // 支座：按结点坐标 + 掩码比较（导入器把锚点规范到最小构件 id / i 端）。
  const importedSupports = imported.supports.map((support) => {
    const point = anchorPointOf(imported, support.target.member, support.target.end)
    return { key: point === undefined ? '?' : nodeKey(point), mask: support.fixed ?? 0 }
  })
  const originalSupports = document.supports
    .filter((support) => support.id <= 3)
    .map((support) => {
      const point = anchorPointOf(document, support.target.member, support.target.end)
      return { key: point === undefined ? '?' : nodeKey(point), mask: support.fixed ?? 0 }
    })
  assert.deepEqual(importedSupports, originalSupports)

  // 释放 / β。
  const released = imported.members.find((member) => member.name === 'Frame 1001')
  assert.ok(released !== undefined)
  assert.deepEqual([...(released.releases?.i ?? [])].sort(), ['ry', 'rz'])
  assert.deepEqual([...(released.releases?.j ?? [])].sort(), ['ry', 'rz'])
  assertRel(released.beta, 0.5, 'Frame 1001 β', 1e-9)
  assert.equal(imported.members.find((member) => member.name === 'Frame 1002')?.beta, undefined)

  // 编组：201 / 202 的成员关系保真；空组与节点组不建空组（导入器既有行为）。
  const groupNames = new Map(imported.groups.map((group) => [group.id, group.name]))
  const groupsOf = (memberName: string): string[] => {
    const member = imported.members.find((candidate) => candidate.name === memberName)
    return (member?.groupIds ?? []).map((id) => groupNames.get(id) ?? `#${id}`).sort()
  }
  assert.deepEqual(groupsOf('Frame 1001'), ['屋面', '结构主体'].sort())
  assert.deepEqual(groupsOf('Area 1011'), ['结构主体'])

  // 荷载：按 pattern + member/结点 + direction 聚合后比较（beta≠0 会拆成两条 SAP 行）。
  // 只比较"本应导出"的荷载：全局方向 / 未导出构件 / 未导出样式的原始条目本来就会被跳过。
  const expectedSet: ExportFilter = {
    frameIds: new Set([1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1013]),
    surfaceIds: new Set([1011]),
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
    for (let index = 0; index < 2; index += 1) {
      assertPoint(member.points[index], reference.points[index] ?? [], `${member.name} 点 ${index}`)
    }
  }
  const q355 = millimetres.imported.materials.find((material) => material.name === 'Q355')
  assert.ok(q355 !== undefined)
  assertRel(q355.E, 2.06e11, 'mm 导出重导入 E')
  assertRel(q355.density, 7850, 'mm 导出重导入密度')
  const rect = millimetres.imported.frameSections.find((section) => section.name === 'R-RECT')
  assert.ok(rect !== undefined)
  assertRel(rect.properties?.A, 0.15, 'mm 导出重导入矩形面积')
})

/* ───────────────────── gravity 往返（P286） ───────────────────── */

/** 只有 gravity 荷载的最小文档：水平 / 竖杆 / 斜杆线荷载 + 水平板 / 竖墙面荷载。 */
function gravityDocument(): ProjectDocument {
  return makeDocument({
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
    supports: [],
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

  // ── 重导入：方向回到 gravity，q / q2 保真（按构件几何匹配，id 会重发） ──
  const importedLoads = imported.patterns[0]?.loads ?? []
  const byMember = new Map(
    importedLoads.map((load) => {
      const member = imported.members.find((candidate) => candidate.id === load.member)
      assert.ok(member !== undefined)
      return [memberKeyOf(imported, member.id), load] as const
    }),
  )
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

/** 构件在聚合键里的稳定身份：用两端坐标而不是 id（重导入会重发 id）。 */
function memberKeyOf(document: ProjectDocument, memberId: number): string {
  const member = memberById(document, memberId)
  if (member === undefined) return `#${memberId}`
  if (member.kind === 'surface' && Array.isArray(member.corners)) {
    return member.corners.map((corner) => nodeKey(corner)).join('~')
  }
  const points = member.points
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
  document: ProjectDocument,
  filter?: ExportFilter,
): Map<string, LineAggregate> {
  const map = new Map<string, LineAggregate>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'line') continue
      if (load.direction === 'global-Z') continue
      if (load.direction !== 'local-y' && load.direction !== 'local-z' && load.direction !== 'gravity') {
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
  document: ProjectDocument,
  filter?: ExportFilter,
): Map<string, NodalComponents> {
  const map = new Map<string, NodalComponents>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'nodal') continue
      if (filter !== undefined && !filter.frameIds.has(load.member) && !filter.surfaceIds.has(load.member)) {
        continue
      }
      const point = anchorPointOf(document, load.member, load.end)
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
  document: ProjectDocument,
  filter?: ExportFilter,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const pattern of document.patterns) {
    if (filter !== undefined && !filter.patternIds.has(pattern.id)) continue
    for (const load of pattern.loads) {
      if (load.kind !== 'surface') continue
      let direction: 'gravity' | 'local-z'
      let q: number
      if (load.direction === 'gravity') {
        direction = 'gravity'
        q = load.q
      } else if (load.direction === 'global-Z') {
        // global-Z 的正向是 +Z；重力口径向下为正，所以取负。
        direction = 'gravity'
        q = -load.q
      } else if (load.direction === 'local-z') {
        direction = 'local-z'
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

