import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
} from '@building-in-one/bio-struct-analysis'
import type {
  CableSection,
  DocumentMemberV8,
  DocumentV8CoordinateSource,
  FrameSection,
  GroupV7,
  Joint,
  ProjectDocumentV8,
  SectionPart,
  SolidSection,
  StructMaterial,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import {
  computeQuantityTakeoff,
  readQuantityTakeoff,
  sectionPartPerimeters,
  validateQuantityTakeoffFilters,
} from './quantity.ts'
import type { QuantityTakeoffMemberRow, QuantityTakeoffResult } from './quantity.ts'

const NOW = '2027-01-02T00:00:00.000Z'
const G = 9.80665

function blankDoc(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '工程量统计测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    members: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source).document
}

function material(
  id: string,
  name: string,
  kind: StructMaterial['kind'],
  density: number,
): StructMaterial {
  return { id, name, kind, elastic: { E: 30_000_000, nu: 0.2, density } }
}

function joint(id: number, x: number, y: number, z: number): Joint {
  return { id, coords: [x, y, z] }
}

function member(
  id: number,
  kind: DocumentMemberV8['kind'],
  joints: readonly number[],
  extra: Partial<Omit<DocumentMemberV8, 'id' | 'kind' | 'joints'>> = {},
): DocumentMemberV8 {
  return { id, kind, joints, ...extra }
}

function group(id: number, name: string): GroupV7 {
  return { id, kind: 'zone', name, membership: 'explicit', attributes: {} }
}

function withLayout(
  base: ProjectDocumentV8,
  layout: {
    readonly joints: readonly Joint[]
    readonly members: readonly DocumentMemberV8[]
    readonly groups: readonly GroupV7[]
    readonly frameSections: readonly FrameSection[]
    readonly surfaceSections: readonly SurfaceSection[]
    readonly solidSections: readonly SolidSection[]
    readonly cableSections: readonly CableSection[]
    readonly materials: readonly StructMaterial[]
  },
): ProjectDocumentV8 {
  const maxJointId = layout.joints.reduce((max, item) => Math.max(max, item.id), 0)
  const maxMemberId = layout.members.reduce((max, item) => Math.max(max, item.id), 0)
  return {
    ...base,
    joints: layout.joints,
    members: layout.members,
    groups: layout.groups,
    frameSections: layout.frameSections,
    surfaceSections: layout.surfaceSections,
    solidSections: layout.solidSections,
    cableSections: layout.cableSections,
    materials: layout.materials,
    nextJointId: maxJointId + 1,
    nextId: Math.max(base.nextId, maxMemberId + 1),
  }
}

function rectPart(id: string, materialId: string, width: number, height: number): SectionPart {
  return { id, role: 'concrete', materialId, shape: 'rect', width, height }
}

function frameSection(
  id: string,
  name: string,
  parts: readonly SectionPart[],
  kind: FrameSection['kind'] = 'uniform',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind,
    parts,
    ...(kind === 'composite' ? { composite: { type: 'SRC' as const } } : {}),
  }
}

function slabSection(id: string, materialId: string, thickness: number): SurfaceSection {
  return {
    id,
    name: '板',
    family: 'surface',
    kind: 'uniform',
    thickness,
    parts: [{ id: 'slab-part', role: 'concrete', materialId, shape: 'rect', width: thickness, height: thickness }],
  }
}

function richDoc(): ProjectDocumentV8 {
  const concrete = material('mat-c', 'C30 混凝土', 'concrete', 25)
  const steel = material('mat-s', 'Q355 钢材', 'steel', 78.5)
  const rect = frameSection('sec-rect', '矩形 400×600', [rectPart('p1', concrete.id, 0.4, 0.6)])
  const tube = frameSection('sec-tube', '圆管 200×10', [
    {
      id: 'p1',
      role: 'steel',
      materialId: steel.id,
      shape: 'circle-tube',
      outer: 0.2,
      thickness: 0.01,
    },
  ])
  const box = frameSection('sec-box', '箱形 200×300×10', [
    {
      id: 'p1',
      role: 'steel',
      materialId: steel.id,
      shape: 'box',
      width: 0.2,
      height: 0.3,
      wallThickness: 0.01,
    },
  ])
  const composite = frameSection(
    'sec-composite',
    '组合截面',
    [rectPart('p-c', concrete.id, 0.4, 0.4), rectPart('p-s', steel.id, 0.1, 0.1)],
    'composite',
  )
  const taperA = frameSection('sec-taper-a', '变截面 A', [rectPart('p1', concrete.id, 0.2, 0.3)])
  const taperB = frameSection('sec-taper-b', '变截面 B', [rectPart('p1', concrete.id, 0.4, 0.5)])
  return withLayout(blankDoc(), {
    materials: [concrete, steel],
    frameSections: [rect, tube, box, composite, taperA, taperB],
    surfaceSections: [slabSection('sec-slab', concrete.id, 0.1)],
    solidSections: [{ id: 'sec-solid', name: '体块', family: 'solid', materialId: concrete.id }],
    cableSections: [{ id: 'sec-cable', name: '索', family: 'cable', materialId: steel.id, area: 0.0001 }],
    groups: [group(1, '首层'), group(2, '二层'), group(3, '空组')],
    joints: [
      joint(1, 0, 0, 0),
      joint(2, 5, 0, 0),
      joint(3, 0, 2, 0),
      joint(4, 2, 2, 0),
      joint(5, 0, 4, 0),
      joint(6, 1, 4, 0),
      joint(7, 0, 6, 0),
      joint(8, 2, 6, 0),
      joint(9, 0, 0, 0),
      joint(10, 0, 0, 2),
      joint(11, 2, 0, 2),
      joint(12, 2, 0, 0),
      joint(13, 0, 10, 0),
      joint(14, 1, 10, 0),
      joint(15, 1, 11, 0),
      joint(16, 0, 11, 0),
      joint(17, 0, 10, 1),
      joint(18, 1, 10, 1),
      joint(19, 1, 11, 1),
      joint(20, 0, 11, 1),
      joint(21, 0, 20, 0),
      joint(22, 10, 20, 0),
      joint(23, 0, 30, 0),
      joint(24, 4, 30, 0),
      joint(25, 0, 40, 0),
      joint(26, 2, 40, 0),
      joint(27, 0, 50, 0),
      joint(28, 5, 50, 0),
    ],
    members: [
      member(1, 'frame', [1, 2], { sectionId: rect.id, groupIds: [1] }),
      member(2, 'frame', [3, 4], { sectionId: tube.id, groupIds: [1, 2] }),
      member(3, 'frame', [5, 6], { sectionId: box.id, groupIds: [2] }),
      member(4, 'frame', [7, 8], { sectionId: composite.id, groupIds: [1] }),
      member(5, 'surface', [9, 10, 11, 12], { sectionId: 'sec-slab', groupIds: [1] }),
      member(6, 'solid', [13, 14, 15, 16, 17, 18, 19, 20], { sectionId: 'sec-solid', groupIds: [1] }),
      member(7, 'cable', [21, 22], { sectionId: 'sec-cable' }),
      member(8, 'link', [27, 28], { groupIds: [1, 2] }),
      member(9, 'frame', [23, 24], {
        sectionId: taperA.id,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: taperA.id },
            { at: 1, sectionId: taperB.id },
          ],
        },
      }),
    ],
  })
}

function compute(doc: ProjectDocumentV8, groupId?: number): QuantityTakeoffResult {
  const outcome = computeQuantityTakeoff(doc, {
    ...(groupId === undefined ? {} : { filters: { groupId } }),
    revision: 7,
    generatedAt: NOW,
  })
  assert.equal(outcome.ok, true, outcome.ok ? '' : JSON.stringify(outcome.issues))
  return outcome.result
}

function close(actual: number, expected: number, label: string, tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${label}: ${actual} ≠ ${expected}`,
  )
}

function rowOf(result: QuantityTakeoffResult, memberId: number): QuantityTakeoffMemberRow {
  const row = result.details.find((candidate) => candidate.memberId === memberId)
  assert.ok(row, `缺少构件 #${memberId} 的工程量行`)
  return row
}

/* ─────────────────────────── 截面周长 ─────────────────────────── */

test('sectionPartPerimeters：实心 / 空心 / 开口 / 钢筋层与各型钢的解析周长', () => {
  const rect = sectionPartPerimeters({ shape: 'rect', width: 0.4, height: 0.6 })
  assert.deepEqual(rect, { ok: true, value: { outer: 2, inner: 0 } })

  const circle = sectionPartPerimeters({ shape: 'circle', diameter: 0.2 })
  assert.equal(circle.ok, true)
  if (circle.ok) close(circle.value.outer, 0.2 * Math.PI, '圆周长')

  const ring = sectionPartPerimeters({ shape: 'circle-tube', outer: 0.2, thickness: 0.01 })
  assert.equal(ring.ok, true)
  if (ring.ok) {
    close(ring.value.outer, 0.2 * Math.PI, '圆管外周长')
    close(ring.value.inner, 0.18 * Math.PI, '圆管内周长')
  }

  const box = sectionPartPerimeters({ shape: 'box', width: 0.2, height: 0.3, wallThickness: 0.01 })
  assert.equal(box.ok, true)
  if (box.ok) {
    close(box.value.outer, 1.0, '箱形外周长')
    close(box.value.inner, 0.92, '箱形内周长')
  }

  const i = sectionPartPerimeters({
    shape: 'I',
    height: 0.3,
    flangeWidth: 0.2,
    flangeThickness: 0.012,
    webThickness: 0.01,
    bottomFlangeWidth: 0.15,
    bottomFlangeThickness: 0.01,
  })
  assert.equal(i.ok, true)
  if (i.ok) close(i.value.outer, 1.28, '不等翼缘工字形周长')

  const tee = sectionPartPerimeters({
    shape: 'tee',
    height: 0.3,
    flangeWidth: 0.2,
    webThickness: 0.01,
    flangeThickness: 0.012,
  })
  assert.equal(tee.ok, true)
  if (tee.ok) close(tee.value.outer, 1.0, 'T 形周长')

  const channel = sectionPartPerimeters({
    shape: 'channel',
    height: 0.2,
    flangeWidth: 0.1,
    webThickness: 0.01,
    flangeThickness: 0.01,
  })
  assert.equal(channel.ok, true)
  if (channel.ok) close(channel.value.outer, 0.78, '槽钢周长')

  const angle = sectionPartPerimeters({ shape: 'angle', legA: 0.1, legB: 0.08, thickness: 0.01 })
  assert.equal(angle.ok, true)
  if (angle.ok) close(angle.value.outer, 0.36, '角钢周长')

  const zed = sectionPartPerimeters({
    shape: 'zed',
    height: 0.2,
    flangeWidth: 0.1,
    webThickness: 0.01,
    flangeThickness: 0.01,
  })
  assert.equal(zed.ok, true)
  if (zed.ok) close(zed.value.outer, 0.78, 'Z 形周长')

  const rebar = sectionPartPerimeters({ shape: 'rebar-layer', barDiameter: 0.02, barCount: 4 })
  assert.equal(rebar.ok, true)
  if (rebar.ok) close(rebar.value.outer, 4 * 0.02 * Math.PI, '钢筋层总周长')

  assert.equal(sectionPartPerimeters({ shape: 'general', A: 1 }).ok, false)
  assert.equal(sectionPartPerimeters({ shape: 'circle-tube', outer: 0.01, thickness: 0.01 }).ok, false)
  assert.equal(sectionPartPerimeters({ shape: 'unknown' }).ok, false)
})

/* ─────────────────────────── 构件级四量 ─────────────────────────── */

test('按组统计：内/外表面积、体积、重量与质量逐构件正确，且不重复计数', () => {
  const doc = richDoc()
  const result = compute(doc, 1)
  assert.equal(result.details.length, 5, '首层有效构件：矩形梁、圆管、组合柱、板、体块')
  assert.deepEqual(result.details.map((row) => row.memberId), [1, 2, 4, 5, 6])
  assert.equal(result.details.some((row) => row.memberId === 8), false, 'link 不计入')

  const beam = rowOf(result, 1)
  close(beam.outerSurfaceArea ?? Number.NaN, 10, '矩形梁外表面积')
  assert.equal(beam.innerSurfaceArea, 0)
  close(beam.volume, 1.2, '矩形梁体积')
  close(beam.weight ?? Number.NaN, 30, '矩形梁重量 kN')
  close(beam.mass ?? Number.NaN, 30 / G, '矩形梁质量 t')
  assert.deepEqual(beam.groupIds, [1])

  const tube = rowOf(result, 2)
  close(tube.outerSurfaceArea ?? Number.NaN, 0.4 * Math.PI, '圆管外表面积')
  close(tube.innerSurfaceArea ?? Number.NaN, 0.36 * Math.PI, '圆管内表面积')
  const tubeArea = (Math.PI * (0.2 ** 2 - 0.18 ** 2)) / 4
  close(tube.volume, tubeArea * 2, '圆管体积')
  close(tube.weight ?? Number.NaN, tubeArea * 2 * 78.5, '圆管重量')
  close(tube.mass ?? Number.NaN, (tubeArea * 2 * 78.5) / G, '圆管质量')

  const slab = rowOf(result, 5)
  close(slab.volume, 0.4, '板体积')
  close(slab.outerSurfaceArea ?? Number.NaN, 8.8, '板体外表面积')
  assert.equal(slab.innerSurfaceArea, 0)
  close(slab.weight ?? Number.NaN, 10, '板重量')

  const solid = rowOf(result, 6)
  close(solid.volume, 1, '体块体积')
  close(solid.outerSurfaceArea ?? Number.NaN, 6, '体块外表面积')
  assert.equal(solid.innerSurfaceArea, 0)
  close(solid.weight ?? Number.NaN, 25, '体块重量')
  assert.equal(solid.length, null)

  // 组合截面：体积/重量保留，但表面积不可用并带 warning；不能把各 part 周长相加伪装成外轮廓。
  const composite = rowOf(result, 4)
  close(composite.volume, 0.34, '组合柱体积')
  close(composite.weight ?? Number.NaN, 8 + 1.57, '组合柱重量')
  assert.equal(composite.outerSurfaceArea, null)
  assert.equal(composite.innerSurfaceArea, null)
  assert.equal(composite.surfaceAreaAvailable, false)
  const surfaceWarning = result.skipped.find(
    (item) => item.memberId === 4 && item.code === 'quantity-surface-unavailable',
  )
  assert.ok(surfaceWarning, '组合截面的表面积不可用必须显式进入 skipped')
  assert.equal(surfaceWarning.severity, 'warning')
  assert.equal(surfaceWarning.partial, true)

  assert.equal(result.totals.memberCount, 5)
  assert.equal(result.totals.surfaceAreaAvailable, false, '有组合截面时合计表面积不完整')
  assert.equal(result.meta.counts.surfaceUnavailableMembers, 1)
  close(
    result.totals.outerSurfaceArea,
    10 + 0.4 * Math.PI + 8.8 + 6,
    '首层可用外表面积合计（不把组合截面当 0 计入）',
  )
  close(result.totals.innerSurfaceArea, 0.36 * Math.PI, '首层内表面积合计')
  close(result.totals.volume, 1.2 + tubeArea * 2 + 0.34 + 0.4 + 1, '首层体积合计')
  assert.equal(result.summary.length, 1)
  assert.equal(result.summary[0]?.groupId, 1)
  assert.equal(result.summary[0]?.groupName, '首层')
  assert.equal(result.meta.filters.groupId, 1)
  assert.equal(result.meta.revision, 7)
  assert.equal(result.meta.generatedAt, NOW)
  assert.equal(result.meta.units.weight, 'kN')
  assert.equal(result.meta.units.mass, 't')
})

test('未选组：按组汇总可重叠但单组内去重；合计按全部构件去重，未分组单列', () => {
  const doc = richDoc()
  const result = compute(doc)
  assert.equal(result.summary.length, 4, '首层、二层、空组、未分组')
  assert.equal(result.details.length, 8, '全部有效构件：7 个分组/未分组构件 + 1 根变截面，不含 link')
  assert.equal(result.totals.memberCount, 8)
  assert.deepEqual(
    result.summary.map((row) => [row.groupId, row.groupName, row.memberCount]),
    [
      [1, '首层', 5],
      [2, '二层', 2],
      [3, '空组', 0],
      [null, '未分组', 2],
    ],
  )
  // 圆管同时属于首层与二层：分别出现在两个组行中，但合计只计一次。
  const first = result.summary[0]
  const second = result.summary[1]
  assert.ok(first !== undefined && second !== undefined)
  assert.equal(first.memberCount + second.memberCount, 7)
  assert.equal(result.totals.memberCount, 8)
  const tube = rowOf(result, 2)
  assert.deepEqual(tube.groupIds, [1, 2])

  // 二层：圆管 + 箱形，均有完整表面积；组行不等于全模型合计。
  const secondOnly = compute(doc, 2)
  assert.equal(secondOnly.details.length, 2)
  assert.equal(secondOnly.totals.surfaceAreaAvailable, true)
  const box = rowOf(secondOnly, 3)
  close(box.outerSurfaceArea ?? Number.NaN, 1.0, '箱形外表面')
  close(box.innerSurfaceArea ?? Number.NaN, 0.92, '箱形内表面')
  close(secondOnly.totals.outerSurfaceArea, 0.4 * Math.PI + 1.0, '二层外表面合计')
})

test('索、线性变截面与退化组：重量/质量与表面积口径明确', () => {
  const doc = richDoc()
  const result = compute(doc)
  const cable = rowOf(result, 7)
  close(cable.outerSurfaceArea ?? Number.NaN, 2 * Math.sqrt(Math.PI * 0.0001) * 10, '索外表面积')
  assert.equal(cable.innerSurfaceArea, 0)
  close(cable.volume, 0.001, '索体积')
  close(cable.weight ?? Number.NaN, 0.0785, '索重量')
  close(cable.mass ?? Number.NaN, 0.0785 / G, '索质量')

  const taper = rowOf(result, 9)
  close(
    taper.outerSurfaceArea ?? Number.NaN,
    (0.2 + 0.4) * Math.hypot(4, (0.5 - 0.3) / 2) + (0.3 + 0.5) * Math.hypot(4, (0.4 - 0.2) / 2),
    '矩形线性变截面外表面积（含棱台斜长）',
  )
  assert.equal(taper.innerSurfaceArea, 0)
  close(taper.volume, (4 * (0.06 + 4 * 0.12 + 0.2)) / 6, '矩形线性变截面体积')
  assert.deepEqual(taper.sectionIds, ['sec-taper-a', 'sec-taper-b'])

  const empty = compute(doc, 3)
  assert.equal(empty.details.length, 0)
  assert.equal(empty.summary[0]?.memberCount, 0)
  assert.equal(empty.totals.volume, 0)
  assert.equal(empty.totals.outerSurfaceArea, 0)
  assert.equal(empty.totals.surfaceAreaAvailable, true)
})

test('阶梯变截面按区间下侧桩号积分；截面族/组输入错误返回 issues 不抛', () => {
  const doc = richDoc()
  const base = doc.frameSections.find((section) => section.id === 'sec-tube')
  const wider = frameSection('sec-tube-wide', '圆管 300×10', [
    {
      id: 'p1',
      role: 'steel',
      materialId: 'mat-s',
      shape: 'circle-tube',
      outer: 0.3,
      thickness: 0.01,
    },
  ])
  assert.ok(base !== undefined)
  const steppedDoc: ProjectDocumentV8 = {
    ...doc,
    frameSections: [...doc.frameSections, wider],
    members: [
      ...doc.members,
      member(10, 'frame', [23, 24], {
        sectionId: base.id,
        taper: {
          kind: 'stepped',
          stations: [
            { at: 0, sectionId: base.id },
            { at: 0.25, sectionId: wider.id },
            { at: 1, sectionId: base.id },
          ],
        },
        groupIds: [3],
      }),
    ],
  }
  const result = compute(steppedDoc, 3)
  assert.equal(result.details.length, 1)
  const row = result.details[0]
  assert.ok(row)
  close(
    row.outerSurfaceArea ?? Number.NaN,
    4 * (0.25 * 0.2 * Math.PI + 0.75 * 0.3 * Math.PI),
    '阶梯变截面外表面积',
  )
  close(
    row.innerSurfaceArea ?? Number.NaN,
    4 * (0.25 * 0.18 * Math.PI + 0.75 * 0.28 * Math.PI),
    '阶梯变截面内表面积',
  )

  const invalid = computeQuantityTakeoff(doc, { filters: { groupId: 999 } })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.equal(invalid.issues[0]?.code, 'quantity-takeoff-filter-invalid')
    assert.equal(invalid.issues[0]?.field, 'groupId')
  }
  const invalidType = validateQuantityTakeoffFilters(doc, { groupId: '1' })
  assert.equal(invalidType.ok, false)
  const malformed = validateQuantityTakeoffFilters(doc, null)
  assert.equal(malformed.ok, true)
})

test('readQuantityTakeoff：无文档 / 无工作台返回可操作 issue，不抛异常', () => {
  const missing = readQuantityTakeoff(undefined, undefined, { generatedAt: NOW })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.status, 503)
    assert.equal(missing.issues[0]?.code, 'capability-missing')
  }
  const noDoc = readQuantityTakeoff(
    {
      document() {
        throw new Error('尚未打开')
      },
    },
    { groupId: 1 },
    { generatedAt: NOW },
  )
  assert.equal(noDoc.ok, false)
  if (!noDoc.ok) {
    assert.equal(noDoc.status, 400)
    assert.equal(noDoc.issues[0]?.code, 'quantity-takeoff-no-document')
  }
})

test('重度缺失：表面积与体积保留，重量/质量不可用并进入 skipped，不静默按 0', () => {
  const base = richDoc()
  const materials = base.materials.map((item) => {
    if (item.id !== 'mat-c') return item
    // 断言说明：刻意去掉 material.elastic.density 构造畸形材料，验证不静默按 0。
    return {
      ...item,
      elastic: { E: item.elastic.E, nu: item.elastic.nu },
    } as unknown as StructMaterial
  })
  const doc: ProjectDocumentV8 = { ...base, materials }
  const result = compute(doc, 1)
  const beam = rowOf(result, 1)
  assert.equal(beam.surfaceAreaAvailable, true)
  close(beam.outerSurfaceArea ?? Number.NaN, 10, '缺重度仍可算外表面积')
  close(beam.volume, 1.2, '缺重度仍可算体积')
  assert.equal(beam.weight, null)
  assert.equal(beam.mass, null)
  assert.equal(beam.massAvailable, false)
  assert.equal(result.totals.massAvailable, false)
  assert.equal(result.totals.weight, null)
  assert.equal(result.totals.mass, null)
  assert.equal(result.totals.surfaceAreaAvailable, false, '组合截面仍使表面积合计不完整')
  assert.equal(
    result.skipped.some((item) => item.memberId === 1 && item.code === 'material-density-missing'),
    true,
  )
})

test('畸形 groups 条目：校验器跳过坏条目并继续，未知组返回 issue 而不抛异常', () => {
  const base = richDoc()
  // 断言说明：直接向 groups 注入 null / 非整数 / 缺字段条目，覆盖运行时畸形输入。
  const malformed = {
    ...base,
    groups: [null, { id: 'bad', name: 1 }, { id: 1, name: '首层', kind: 'zone', attributes: {} }],
  } as unknown as ProjectDocumentV8
  const valid = validateQuantityTakeoffFilters(malformed, { groupId: 1 })
  assert.equal(valid.ok, true)
  if (valid.ok) assert.equal(valid.filters.groupId, 1)
  const unknown = validateQuantityTakeoffFilters(malformed, { groupId: 2 })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.issues[0]?.code, 'quantity-takeoff-filter-invalid')
  const wrong = validateQuantityTakeoffFilters(malformed, { groupId: Number.NaN })
  assert.equal(wrong.ok, false)
  const nonObject = validateQuantityTakeoffFilters(malformed, 42)
  assert.equal(nonObject.ok, false)
  if (!nonObject.ok) assert.equal(nonObject.issues[0]?.field, 'filters')
})

test('B3-H6：组合截面任一 part 失败/不支持（general / 缺材料）→ 整根构件不进入 details/summary/totals', () => {
  const concrete = material('mat-c', 'C30 混凝土', 'concrete', 25)
  const steel = material('mat-s', 'Q355 钢材', 'steel', 78.5)
  const noDensity = {
    id: 'mat-nodensity',
    name: '无重度混凝土',
    kind: 'concrete' as const,
    elastic: { E: 30_000_000, nu: 0.2 },
  } as unknown as StructMaterial
  const generalPart = {
    id: 'part-g',
    role: 'steel' as const,
    materialId: steel.id,
    shape: 'general' as const,
    A: 0.2,
    Iv: 1e-4,
    Iw: 1e-4,
    J: 1e-4,
  } as unknown as SectionPart

  const validRect = frameSection('sec-rect', '矩形 400×600', [rectPart('p1', concrete.id, 0.4, 0.6)])
  const compositeWithGeneral = frameSection(
    'sec-comp-general',
    'SRC 含等效 part',
    [rectPart('p-c', concrete.id, 0.4, 0.4), generalPart],
    'composite',
  )
  const compositeWithMissingMat = frameSection(
    'sec-comp-missing-mat',
    'SRC 缺材料 part',
    [rectPart('p-c', concrete.id, 0.4, 0.4), rectPart('p-missing', 'mat-does-not-exist', 0.1, 0.1)],
    'composite',
  )
  const compositeNoDensityAndGeneral = frameSection(
    'sec-comp-nodensity-general',
    'SRC 无重度 + 等效 part',
    [rectPart('p-c', noDensity.id, 0.4, 0.4), generalPart],
    'composite',
  )

  const doc = withLayout(blankDoc(), {
    materials: [concrete, steel, noDensity],
    frameSections: [
      validRect,
      compositeWithGeneral,
      compositeWithMissingMat,
      compositeNoDensityAndGeneral,
    ],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    groups: [group(1, '首层')],
    joints: [
      joint(1, 0, 0, 0),
      joint(2, 5, 0, 0),
      joint(3, 0, 2, 0),
      joint(4, 2, 2, 0),
      joint(5, 0, 4, 0),
      joint(6, 2, 4, 0),
      joint(7, 0, 6, 0),
      joint(8, 2, 6, 0),
    ],
    members: [
      member(1, 'frame', [1, 2], { sectionId: validRect.id, groupIds: [1] }),
      member(2, 'frame', [3, 4], { sectionId: compositeWithGeneral.id, groupIds: [1] }),
      member(3, 'frame', [5, 6], { sectionId: compositeWithMissingMat.id, groupIds: [1] }),
      member(4, 'frame', [7, 8], { sectionId: compositeNoDensityAndGeneral.id, groupIds: [1] }),
    ],
  })

  const result = compute(doc, 1)
  // 只有完整有效的构件 #1 进入 details/summary/totals；3 根残缺组合构件不得按部分体积混入合计。
  assert.deepEqual(
    result.details.map((row) => row.memberId),
    [1],
  )
  assert.equal(result.totals.memberCount, 1)
  close(result.totals.volume, 0.4 * 0.6 * 5, '合计体积只含完整构件 #1，不混入残缺组合构件')
  close(result.totals.weight ?? Number.NaN, 0.4 * 0.6 * 5 * 25, '合计重量只含完整构件 #1')
  assert.equal(result.totals.massAvailable, true)
  assert.equal(result.summary[0]?.memberCount, 1)
  close(result.summary[0]?.volume ?? Number.NaN, 1.2, '组汇总体积只含完整构件 #1')

  // 每根残缺组合构件都在 skipped 中保留原始失败原因 + member-composite-incomplete。
  for (const memberId of [2, 3, 4]) {
    assert.equal(
      result.skipped.some(
        (item) =>
          item.memberId === memberId &&
          item.code === 'member-composite-incomplete' &&
          item.partial === false &&
          item.severity === 'error',
      ),
      true,
      `构件 #${memberId} 应有 member-composite-incomplete 错误项`,
    )
    assert.equal(
      result.skipped.some(
        (item) => item.memberId === memberId && item.code === 'quantity-surface-unavailable',
      ),
      false,
      `已整根排除的构件 #${memberId} 不应再发表面积警告`,
    )
  }
  assert.equal(
    result.skipped.some(
      (item) => item.memberId === 2 && item.code === 'section-part-equivalent-unsupported',
    ),
    true,
  )
  assert.equal(
    result.skipped.some((item) => item.memberId === 3 && item.code === 'material-not-found'),
    true,
  )
  assert.equal(
    result.skipped.some((item) => item.memberId === 4 && item.code === 'material-density-missing'),
    false,
    '整根排除的构件 #4 不应保留矛盾的 partial:true 缺重度提示',
  )
})

test('B3-M7：readQuantityTakeoff 只调用一次 analysis.document()，防止 TOCTOU 分裂快照', () => {
  const firstDoc = richDoc()
  const mutatedDoc: ProjectDocumentV8 = { ...firstDoc, members: [] }
  let docCalls = 0
  let revCalls = 0
  const outcome = readQuantityTakeoff(
    {
      document() {
        docCalls += 1
        // 若被调用第二次就返回被修改后的空构件文档，检验不会发生分裂快照。
        return docCalls === 1 ? firstDoc : mutatedDoc
      },
      revision() {
        revCalls += 1
        return 42
      },
    },
    { groupId: 1 },
    { generatedAt: NOW },
  )
  assert.equal(docCalls, 1, 'readQuantityTakeoff 必须只读一次 analysis.document()')
  assert.equal(revCalls, 1, 'readQuantityTakeoff 必须只读一次 analysis.revision()')
  assert.equal(outcome.ok, true)
  if (outcome.ok) {
    assert.equal(outcome.result.details.length, 5)
    assert.equal(outcome.result.meta.revision, 42)
    assert.equal(
      outcome.result.skipped.some((item) => item.code === 'quantity-member-changed'),
      false,
    )
  }
})

test('B3-M8：工字形截面上/下翼缘宽小于腹板厚时 sectionPartPerimeters 显式拒绝', () => {
  const narrowTop = sectionPartPerimeters({
    shape: 'I',
    height: 0.3,
    flangeWidth: 0.008,
    flangeThickness: 0.012,
    webThickness: 0.01,
    bottomFlangeWidth: 0.2,
    bottomFlangeThickness: 0.012,
  })
  assert.equal(narrowTop.ok, false, '上翼缘宽 < 腹板厚必须返回失败')

  const narrowBottom = sectionPartPerimeters({
    shape: 'I',
    height: 0.3,
    flangeWidth: 0.2,
    flangeThickness: 0.012,
    webThickness: 0.01,
    bottomFlangeWidth: 0.008,
    bottomFlangeThickness: 0.012,
  })
  assert.equal(narrowBottom.ok, false, '下翼缘宽 < 腹板厚必须返回失败')
})

test('B3-M9：线性变截面侧表面积按圆台 / 棱台斜长精确计算（陡锥圆台、圆管、箱形、工字形）', () => {
  const steel = material('mat-s', 'Q355', 'steel', 78.5)
  const coneA = frameSection('sec-cone-a', '圆 D=0.2', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'circle', diameter: 0.2 },
  ])
  const coneB = frameSection('sec-cone-b', '圆 D=2.2', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'circle', diameter: 2.2 },
  ])
  const tubeA = frameSection('sec-tube-a', '圆管 D=0.2 t=0.02', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'circle-tube', outer: 0.2, thickness: 0.02 },
  ])
  const tubeB = frameSection('sec-tube-b', '圆管 D=1.0 t=0.04', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'circle-tube', outer: 1.0, thickness: 0.04 },
  ])
  const boxA = frameSection('sec-box-a', '箱形 A', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'box', width: 0.4, height: 0.6, wallThickness: 0.02 },
  ])
  const boxB = frameSection('sec-box-b', '箱形 B', [
    { id: 'p1', role: 'steel', materialId: steel.id, shape: 'box', width: 1.0, height: 1.4, wallThickness: 0.04 },
  ])
  const iA = frameSection('sec-i-a', '工字 A', [
    {
      id: 'p1',
      role: 'steel',
      materialId: steel.id,
      shape: 'I',
      height: 0.4,
      flangeWidth: 0.2,
      flangeThickness: 0.02,
      webThickness: 0.01,
      bottomFlangeWidth: 0.2,
      bottomFlangeThickness: 0.02,
    },
  ])
  const iB = frameSection('sec-i-b', '工字 B', [
    {
      id: 'p1',
      role: 'steel',
      materialId: steel.id,
      shape: 'I',
      height: 1.0,
      flangeWidth: 0.4,
      flangeThickness: 0.02,
      webThickness: 0.01,
      bottomFlangeWidth: 0.4,
      bottomFlangeThickness: 0.02,
    },
  ])

  const doc = withLayout(blankDoc(), {
    materials: [steel],
    frameSections: [coneA, coneB, tubeA, tubeB, boxA, boxB, iA, iB],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    groups: [],
    joints: [
      joint(1, 0, 0, 0),
      joint(2, 1, 0, 0), // L = 1.0（陡锥：ΔR = 1.0, slant = √2）
      joint(3, 0, 5, 0),
      joint(4, 2, 5, 0), // L = 2.0
    ],
    members: [
      member(1, 'frame', [1, 2], {
        sectionId: coneA.id,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: coneA.id },
            { at: 1, sectionId: coneB.id },
          ],
        },
      }),
      member(2, 'frame', [3, 4], {
        sectionId: tubeA.id,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: tubeA.id },
            { at: 1, sectionId: tubeB.id },
          ],
        },
      }),
      member(3, 'frame', [3, 4], {
        sectionId: boxA.id,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: boxA.id },
            { at: 1, sectionId: boxB.id },
          ],
        },
      }),
      member(4, 'frame', [3, 4], {
        sectionId: iA.id,
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: iA.id },
            { at: 1, sectionId: iB.id },
          ],
        },
      }),
    ],
  })

  const result = compute(doc)
  // 1. 陡锥圆台：D1=0.2, D2=2.2, L=1.0 -> slant = √(1² + 1²) = √2，面积 = π·1.2·√2
  const cone = rowOf(result, 1)
  const expectedCone = Math.PI * 0.5 * (0.2 + 2.2) * Math.hypot(1, (2.2 - 0.2) / 2)
  close(cone.outerSurfaceArea ?? Number.NaN, expectedCone, '陡锥圆台精确侧面积')
  assert.equal(cone.innerSurfaceArea, 0)

  // 2. 变截面圆管：外圆台 + 内圆台（id1=0.16, id2=0.92, L=2）
  const tube = rowOf(result, 2)
  close(
    tube.outerSurfaceArea ?? Number.NaN,
    Math.PI * 0.5 * (0.2 + 1.0) * Math.hypot(2, (1.0 - 0.2) / 2),
    '变截面圆管外侧面积',
  )
  close(
    tube.innerSurfaceArea ?? Number.NaN,
    Math.PI * 0.5 * (0.16 + 0.92) * Math.hypot(2, (0.92 - 0.16) / 2),
    '变截面圆管内侧面积',
  )

  // 3. 变截面箱形：外棱台 + 内棱台（ib1=0.36, ih1=0.56 -> ib2=0.92, ih2=1.32, L=2）
  const box = rowOf(result, 3)
  close(
    box.outerSurfaceArea ?? Number.NaN,
    (0.4 + 1.0) * Math.hypot(2, (1.4 - 0.6) / 2) + (0.6 + 1.4) * Math.hypot(2, (1.0 - 0.4) / 2),
    '变截面箱形外侧面积',
  )
  close(
    box.innerSurfaceArea ?? Number.NaN,
    (0.36 + 0.92) * Math.hypot(2, (1.32 - 0.56) / 2) + (0.56 + 1.32) * Math.hypot(2, (0.92 - 0.36) / 2),
    '变截面箱形内侧面积',
  )

  // 4. 变截面工字形（h: 0.4→1.0, bf: 0.2→0.4, tf=0.02, tw=0.01, L=2）
  const iRow = rowOf(result, 4)
  const expectedI =
    0.5 * (0.2 + 0.4 + 0.2 + 0.4) * Math.hypot(2, 0.3) +
    (0.02 + 0.02) * Math.hypot(2, 0.1) +
    (0.02 + 0.02) * Math.hypot(2, 0.1) +
    0.5 * (0.19 + 0.39) * Math.hypot(2, 0.3) +
    0.5 * (0.19 + 0.39) * Math.hypot(2, 0.3) +
    (0.36 + 0.96) * Math.hypot(2, 0)
  close(iRow.outerSurfaceArea ?? Number.NaN, expectedI, '变截面工字形精确侧面积')
  assert.equal(iRow.innerSurfaceArea, 0)
})

test('B3-M10：只含悬空 / 已删除 groupIds 的构件归入 summary「未分组」行，不静默漏计', () => {
  const concrete = material('mat-c', 'C30', 'concrete', 25)
  const rect = frameSection('sec-rect', '矩形 400×600', [rectPart('p1', concrete.id, 0.4, 0.6)])
  const doc = withLayout(blankDoc(), {
    materials: [concrete],
    frameSections: [rect],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    groups: [group(1, '现存组')],
    joints: [
      joint(1, 0, 0, 0),
      joint(2, 2, 0, 0),
      joint(3, 0, 2, 0),
      joint(4, 2, 2, 0),
      joint(5, 0, 4, 0),
      joint(6, 2, 4, 0),
    ],
    members: [
      member(1, 'frame', [1, 2], { sectionId: rect.id, groupIds: [1, 999] }),
      member(2, 'frame', [3, 4], { sectionId: rect.id, groupIds: [999] }),
      member(3, 'frame', [5, 6], { sectionId: rect.id }),
    ],
  })

  const result = compute(doc)
  assert.equal(result.totals.memberCount, 3)
  const existingRow = result.summary.find((row) => row.groupId === 1)
  const ungroupedRow = result.summary.find((row) => row.groupId === null)
  assert.ok(existingRow, '应有现存组行')
  assert.ok(ungroupedRow, '应有未分组行')
  assert.equal(existingRow.memberCount, 1, '构件 #1 命中现存组 1')
  assert.equal(ungroupedRow.memberCount, 2, '构件 #2（悬空组 999）与 #3（无组）均归入未分组，构件 #1 不重复进入')
  close(ungroupedRow.volume, 2 * 0.4 * 0.6 * 2, '未分组体积包含悬空组构件 #2 与无组构件 #3')
})
