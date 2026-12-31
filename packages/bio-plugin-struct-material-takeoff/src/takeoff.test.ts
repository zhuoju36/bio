import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import {
  CONVENTIONS,
  STANDARD_GRAVITY,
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
  StructMaterialKind,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'

import { materialTakeoffCsv } from './csv.ts'
import {
  computeMaterialTakeoff,
  readMaterialTakeoff,
  validateMaterialTakeoffFilters,
} from './takeoff.ts'
import type {
  MaterialTakeoffDetailRow,
  MaterialTakeoffFilters,
  MaterialTakeoffResult,
  MaterialTakeoffSkipped,
} from './takeoff.ts'

const NOW = '2026-12-28T00:00:00.000Z'

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDoc(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '材料统计测试',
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
  kind: StructMaterialKind = 'concrete',
  density: number | null = 25,
): StructMaterial {
  if (density === null) {
    // 断言说明：刻意构造缺 elastic.density 的畸形材料，验证派生不静默按 0。
    return {
      id,
      name,
      kind,
      elastic: { E: 30_000_000, nu: 0.2 },
    } as unknown as StructMaterial
  }
  return { id, name, kind, elastic: { E: 30_000_000, nu: 0.2, density } }
}

function rectFrame(
  id: string,
  name: string,
  materialId: string,
  width: number,
  height: number,
  role: SectionPart['role'] = 'concrete',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width, height }],
  }
}

function compositeFrame(
  id: string,
  name: string,
  concreteMaterialId: string,
  steelMaterialId: string,
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind: 'composite',
    parts: [
      { id: 'part-c', role: 'concrete', materialId: concreteMaterialId, shape: 'rect', width: 0.4, height: 0.4 },
      { id: 'part-s', role: 'steel', materialId: steelMaterialId, shape: 'rect', width: 0.1, height: 0.1 },
    ],
    composite: { type: 'SRC' },
  }
}

function surfaceSection(
  id: string,
  name: string,
  materialId: string,
  thickness: number,
  role: SectionPart['role'] = 'concrete',
): SurfaceSection {
  return {
    id,
    name,
    family: 'surface',
    kind: 'uniform',
    thickness,
    parts: [{ id: 'part-1', role, materialId, shape: 'rect', width: thickness, height: thickness }],
  }
}

function solidSection(id: string, name: string, materialId: string): SolidSection {
  return { id, name, family: 'solid', materialId }
}

function cableSection(id: string, name: string, materialId: string, area: number): CableSection {
  return { id, name, family: 'cable', materialId, area }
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

function withLayout(
  base: ProjectDocumentV8,
  layout: {
    readonly joints: readonly Joint[]
    readonly members: readonly DocumentMemberV8[]
  },
): ProjectDocumentV8 {
  const maxJointId = layout.joints.reduce((max, item) => Math.max(max, item.id), 0)
  const maxMemberId = layout.members.reduce((max, item) => Math.max(max, item.id), 0)
  return {
    ...base,
    joints: layout.joints,
    members: layout.members,
    nextJointId: maxJointId + 1,
    nextId: Math.max(base.nextId, maxMemberId + 1),
  }
}

function compute(
  doc: ProjectDocumentV8,
  filters?: MaterialTakeoffFilters,
): MaterialTakeoffResult {
  const outcome = computeMaterialTakeoff(doc, {
    ...(filters === undefined ? {} : { filters }),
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

function detailOf(
  result: MaterialTakeoffResult,
  memberId: number,
  materialId: string,
): MaterialTakeoffDetailRow {
  const row = result.details.find(
    (candidate) => candidate.memberId === memberId && candidate.materialId === materialId,
  )
  assert.ok(row, `缺少明细 构件#${memberId} / 材料 ${materialId}`)
  return row
}

function skippedCodes(result: MaterialTakeoffResult): readonly string[] {
  return result.skipped.map((item: MaterialTakeoffSkipped) => item.code)
}

/* ─────────────────────────── 四类构件 / link / 组合截面 ─────────────────────────── */

test('四类构件计入、link 排除、组合截面按材料 part 拆开、面 behavior=none 照常计入', () => {
  const base = blankDoc()
  const doc = withLayout(
    {
      ...base,
      materials: [
        material('mat-c', 'C30', 'concrete', 25),
        material('mat-s', 'Q355', 'steel', 78.5),
      ],
      frameSections: [
        rectFrame('sec-rect', '梁 200×400', 'mat-c', 0.2, 0.4),
        compositeFrame('sec-src', 'SRC 400×400', 'mat-c', 'mat-s'),
      ],
      surfaceSections: [surfaceSection('sec-slab', '板 t=200', 'mat-c', 0.2)],
      solidSections: [solidSection('sec-solid', '体块 C30', 'mat-c')],
      cableSections: [cableSection('sec-cable', '索 Φ20', 'mat-s', 0.001)],
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 6, 0, 0),
        joint(3, 0, 2, 0),
        joint(4, 2, 2, 0),
        joint(5, 0, 0, 3),
        joint(6, 4, 0, 3),
        joint(7, 4, 3, 3),
        joint(8, 0, 3, 3),
        joint(9, 10, 0, 0),
        joint(10, 11, 0, 0),
        joint(11, 10, 1, 0),
        joint(12, 10, 0, 1),
        joint(13, 0, 0, 10),
        joint(14, 0, 0, 20),
        joint(15, 30, 0, 0),
        joint(16, 31, 0, 0),
      ],
      members: [
        member(1, 'frame', [1, 2], { sectionId: 'sec-rect' }),
        member(2, 'frame', [3, 4], { sectionId: 'sec-src' }),
        member(3, 'surface', [5, 6, 7, 8], {
          sectionId: 'sec-slab',
          surface: { behavior: 'none' },
        }),
        member(4, 'solid', [9, 10, 11, 12], { sectionId: 'sec-solid' }),
        member(5, 'cable', [13, 14], { sectionId: 'sec-cable' }),
        member(6, 'link', [15, 16], { stiffness: [1000, 0, 0, 0, 0, 0] }),
      ],
    },
  )

  const result = compute(doc)
  assert.equal(result.details.length, 6)
  assert.equal(result.skipped.length, 0)
  assert.equal(result.details.some((row) => row.memberId === 6), false, 'link 不得计入明细')

  // 框架均匀截面：0.2×0.4×6
  const beam = detailOf(result, 1, 'mat-c')
  assert.equal(beam.memberKind, 'frame')
  assert.equal(beam.sectionId, 'sec-rect')
  assert.equal(beam.length, 6)
  close(beam.area ?? Number.NaN, 0.08, '均匀框架 part 面积')
  close(beam.volume, 0.48, '均匀框架体积')
  close(beam.mass ?? Number.NaN, (0.48 * 25) / STANDARD_GRAVITY, '均匀框架质量')

  // 组合截面：混凝土 0.4×0.4×2 + 钢材 0.1×0.1×2
  close(detailOf(result, 2, 'mat-c').volume, 0.32, '组合截面混凝土体积')
  close(detailOf(result, 2, 'mat-s').volume, 0.02, '组合截面钢材体积')
  assert.equal(detailOf(result, 2, 'mat-c').partRole, 'concrete')
  assert.equal(detailOf(result, 2, 'mat-s').partRole, 'steel')

  // 面 behavior='none' 只要有有效截面/材料照常计入：4×3×0.2
  const slab = detailOf(result, 3, 'mat-c')
  assert.equal(slab.memberKind, 'surface')
  assert.equal(slab.length, null)
  assert.equal(slab.area, 12)
  close(slab.volume, 2.4, '面体积')

  // 体块：tet4 体积 1/6
  close(detailOf(result, 4, 'mat-c').volume, 1 / 6, '体块体积')

  // 索：area × length = 0.001 × 10
  const cable = detailOf(result, 5, 'mat-s')
  assert.equal(cable.length, 10)
  assert.equal(cable.area, 0.001)
  close(cable.volume, 0.01, '索体积')

  assert.deepEqual(
    result.summary.map((row) => row.materialId),
    ['mat-c', 'mat-s'],
  )
  const concreteSummary = result.summary.find((row) => row.materialId === 'mat-c')
  const steelSummary = result.summary.find((row) => row.materialId === 'mat-s')
  assert.ok(concreteSummary)
  assert.ok(steelSummary)
  assert.equal(concreteSummary.memberCount, 4, '唯一构件：1 / 2 / 3 / 4')
  assert.equal(steelSummary.memberCount, 2, '唯一构件：2 / 5')
  assert.equal(concreteSummary.partCount, 4)
  assert.equal(steelSummary.partCount, 2)
  close(concreteSummary.volume, 0.48 + 0.32 + 2.4 + 1 / 6, '混凝土汇总体积')
  close(steelSummary.volume, 0.02 + 0.01, '钢材汇总体积')
  close(steelSummary.mass ?? Number.NaN, (0.03 * 78.5) / STANDARD_GRAVITY, '钢材汇总质量')

  assert.equal(result.meta.revision, 7)
  assert.equal(result.meta.generatedAt, NOW)
  assert.equal(result.meta.units.volume, 'm3')
  assert.equal(result.meta.units.mass, 't')
  assert.match(result.meta.units.massFormula, /9\.80665/)
  assert.ok(result.meta.scope.excluded.some((text) => text.includes('钢筋配料')))
  assert.ok(result.meta.scope.excluded.some((text) => text.includes('模板')))
  assert.ok(result.meta.scope.excluded.some((text) => text.includes('造价')))
  assert.ok(result.meta.scope.notes.some((text) => text.includes('不写回项目文档')))
  assert.equal(result.facets.sections.some((section) => section.id === 'sec-slab'), true)
})

/* ─────────────────────────── 未统计 / 警告 ─────────────────────────── */

test('缺截面 / 缺材料 / 缺重度 / 未知截面 / 非法几何 → 结构化 skipped，不静默 0', () => {
  const base = blankDoc()
  const noDensity = material('mat-nodensity', '无重度材料', 'concrete', null)
  const badPartFrame: FrameSection = {
    id: 'sec-badpart',
    name: '坏 part 截面',
    family: 'frame',
    kind: 'uniform',
    // 断言说明：刻意构造未知 shape 的畸形 part，验证 partGeometry 抛错被折成 skipped。
    parts: [{ id: 'part-x', role: 'other', materialId: 'mat-c', shape: 'mystery' } as unknown as SectionPart],
  }
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-c', 'C30', 'concrete', 25), noDensity],
      frameSections: [
        rectFrame('sec-ok', '梁 100×100', 'mat-c', 0.1, 0.1),
        rectFrame('sec-missing-mat', '缺材料截面', 'mat-missing', 0.1, 0.1),
        rectFrame('sec-nodensity', '无重度截面', 'mat-nodensity', 0.1, 0.1),
        badPartFrame,
      ],
      surfaceSections: [surfaceSection('sec-slab', '板', 'mat-c', 0.1)],
      solidSections: [solidSection('sec-solid', '体块', 'mat-c')],
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 1, 0, 0),
        joint(3, 0, 1, 0),
        joint(4, 1, 1, 0),
        joint(5, 2, 0, 0),
        joint(6, 2, 1, 0),
        joint(7, 3, 0, 0),
        // 四面体 7-8-9-10 的 8 / 9 互换 = 有符号体积为负（倒置）。
        joint(8, 4, 1, 0),
        joint(9, 4, 0, 0),
        joint(10, 4, 0, 1),
      ],
      members: [
        // 缺 sectionId
        member(10, 'frame', [1, 2]),
        // 未知截面
        member(11, 'frame', [1, 2], { sectionId: 'sec-missing' }),
        // 截面族不匹配（frame 引用面截面）
        member(12, 'frame', [1, 2], { sectionId: 'sec-slab' }),
        // 截面 part 引用不存在材料
        member(13, 'frame', [1, 2], { sectionId: 'sec-missing-mat' }),
        // 缺重度：体积仍计入，质量不可用 + warning
        member(14, 'frame', [1, 2], { sectionId: 'sec-nodensity' }),
        // 零长度几何
        member(15, 'frame', [1, 1], { sectionId: 'sec-ok' }),
        // 不存在的 joint
        member(16, 'frame', [1, 999], { sectionId: 'sec-ok' }),
        // 共线三角面（非法几何）
        member(17, 'surface', [1, 2, 5], { sectionId: 'sec-slab' }),
        // 倒置四面体（非法几何）
        member(18, 'solid', [7, 8, 9, 10], { sectionId: 'sec-solid' }),
        // 未知 part 形状
        member(19, 'frame', [1, 2], { sectionId: 'sec-badpart' }),
        // 索缺 sectionId
        member(20, 'cable', [1, 2]),
        // face behavior='none' 但没有有效截面：仍未统计（不计入也不静默为 0）
        member(21, 'surface', [1, 2, 3], { surface: { behavior: 'none' } }),
      ],
    },
  )
  const result = compute(doc)
  const codes = skippedCodes(result)
  for (const code of [
    'member-section-missing',
    'section-not-found',
    'section-kind-mismatch',
    'material-not-found',
    'material-density-missing',
    'member-geometry-invalid',
    'member-joint-not-found',
    'section-part-geometry-invalid',
  ]) {
    assert.ok(codes.includes(code), `skipped 应包含 ${code}；实际：${codes.join(', ')}`)
  }
  assert.equal(result.details.length, 1, '只有缺重度那根构件有体积明细')
  const only = result.details[0]
  assert.ok(only)
  assert.equal(only.memberId, 14)
  close(only.volume, 0.1 * 0.1 * 1, '缺重度构件体积仍计入')
  assert.equal(only.massAvailable, false)
  assert.equal(only.mass, null)
  assert.equal(result.summary.length, 1)
  assert.equal(result.summary[0]?.massAvailable, false)
  assert.equal(result.summary[0]?.mass, null)
  const densityWarning = result.skipped.find((item) => item.code === 'material-density-missing')
  assert.ok(densityWarning)
  assert.equal(densityWarning.severity, 'warning')
  assert.equal(densityWarning.partial, true)
  assert.equal(densityWarning.memberId, 14)
  // 明确没有被静默计成 0 质量 / 0 体积的其它行。
  assert.equal(result.details.some((row) => row.memberId === 10 || row.memberId === 11), false)
})

/* ─────────────────────────── 分段 / 变截面 / 内部结点 ─────────────────────────── */

test('segments / interiorJoints / taperSegments 不重复计数；线性变截面按实际分布积分', () => {
  const base = blankDoc()
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-c', 'C30', 'concrete', 25)],
      frameSections: [
        rectFrame('sec-a', '200×400', 'mat-c', 0.2, 0.4),
        rectFrame('sec-b', '400×800', 'mat-c', 0.4, 0.8),
        rectFrame('sec-step1', '100×100', 'mat-c', 0.1, 0.1),
        rectFrame('sec-step2', '200×200', 'mat-c', 0.2, 0.2),
        rectFrame('sec-step3', '400×400', 'mat-c', 0.4, 0.4),
      ],
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 6, 0, 0),
        joint(3, 3, 0, 0),
        joint(4, 0, 5, 0),
        joint(5, 10, 5, 0),
        joint(6, 0, 10, 0),
        joint(7, 8, 10, 0),
      ],
      members: [
        // 常截面 + segments + interiorJoints：仍按整根构件的实际几何计一次
        member(1, 'frame', [1, 2], { sectionId: 'sec-a', segments: 4, interiorJoints: [3] }),
        // 线性变截面：A(t) = 0.08(1+t)^2，积分 = 0.08×7/3，长度 10
        member(2, 'frame', [4, 5], {
          taper: {
            kind: 'linear',
            stations: [
              { at: 0, sectionId: 'sec-a' },
              { at: 1, sectionId: 'sec-b' },
            ],
          },
          taperSegments: 4,
        }),
        // 阶梯变截面：0–0.5 取 0.1×0.1，0.5–1 取 0.2×0.2，长度 8
        member(3, 'frame', [6, 7], {
          taper: {
            kind: 'stepped',
            stations: [
              { at: 0, sectionId: 'sec-step1' },
              { at: 0.5, sectionId: 'sec-step2' },
              { at: 1, sectionId: 'sec-step3' },
            ],
          },
          taperSegments: 1,
        }),
      ],
    },
  )

  const result = compute(doc)
  assert.equal(result.details.length, 3, '每根构件一行，不按分析离散拆成多行')
  close(detailOf(result, 1, 'mat-c').volume, 0.08 * 6, '常截面体积（segments/interiorJoints 不重复）')
  close(
    detailOf(result, 2, 'mat-c').volume,
    10 * 0.08 * (7 / 3),
    '线性变截面实际分布积分',
  )
  close(detailOf(result, 2, 'mat-c').length ?? 0, 10, '变截面构件长度')
  close(detailOf(result, 3, 'mat-c').volume, 8 * (0.5 * 0.01 + 0.5 * 0.04), '阶梯变截面体积')

  // taperSegments 只是分析离散：改为 1 不应改变材料量。
  const coarse = withLayout(doc, {
    joints: doc.joints,
    members: doc.members.map((item) =>
      item.id === 2 ? { ...item, taperSegments: 1 } : item,
    ),
  })
  close(
    detailOf(compute(coarse), 2, 'mat-c').volume,
    detailOf(result, 2, 'mat-c').volume,
    'taperSegments 不改变积分的材料量',
  )

  // 组合截面变截面（无唯一截面分布）必须显式 skipped。
  const compositeBase = withLayout(
    {
      ...base,
      materials: [
        material('mat-c', 'C30', 'concrete', 25),
        material('mat-s', 'Q355', 'steel', 78.5),
      ],
      frameSections: [
        rectFrame('sec-a', '200×400', 'mat-c', 0.2, 0.4),
        compositeFrame('sec-src', 'SRC', 'mat-c', 'mat-s'),
      ],
    },
    {
      joints: [joint(1, 0, 0, 0), joint(2, 4, 0, 0)],
      members: [
        member(1, 'frame', [1, 2], {
          taper: {
            kind: 'linear',
            stations: [
              { at: 0, sectionId: 'sec-a' },
              { at: 1, sectionId: 'sec-src' },
            ],
          },
        }),
      ],
    },
  )
  const composite = compute(compositeBase)
  assert.equal(composite.details.length, 0)
  assert.ok(skippedCodes(composite).includes('taper-section-unsupported'))
})

/* ─────────────────────────── 单位换算 / 密度 0 / 非法重度 ─────────────────────────── */

test('v8 重度 kN/m³ ÷ 9.80665 = 质量 t；density=0 合法为 0，非法重度质量不可用', () => {
  const base = blankDoc()
  const doc = withLayout(
    {
      ...base,
      materials: [
        material('mat-25', '重度25', 'concrete', 25),
        material('mat-zero', '零重度', 'steel', 0),
        material('mat-neg', '负重度', 'steel', -1),
        {
          id: 'mat-nan',
          name: 'NaN 重度',
          kind: 'steel',
          elastic: { E: 30_000_000, nu: 0.2, density: Number.NaN },
        },
        material('mat-785', '钢材785', 'steel', 78.5),
      ],
      frameSections: [
        rectFrame('sec-1', '1×1', 'mat-25', 1, 1),
        rectFrame('sec-2', '1×1', 'mat-zero', 1, 1),
        rectFrame('sec-3', '1×1', 'mat-neg', 1, 1),
        rectFrame('sec-4', '1×1', 'mat-nan', 1, 1),
        rectFrame('sec-5', '1×1', 'mat-785', 1, 1),
      ],
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 1, 0, 0),
        joint(3, 0, 1, 0),
        joint(4, 1, 1, 0),
        joint(5, 0, 2, 0),
        joint(6, 1, 2, 0),
        joint(7, 0, 3, 0),
        joint(8, 1, 3, 0),
        joint(9, 0, 4, 0),
        joint(10, 1, 4, 0),
      ],
      members: [
        member(1, 'frame', [1, 2], { sectionId: 'sec-1' }),
        member(2, 'frame', [3, 4], { sectionId: 'sec-2' }),
        member(3, 'frame', [5, 6], { sectionId: 'sec-3' }),
        member(4, 'frame', [7, 8], { sectionId: 'sec-4' }),
        member(5, 'frame', [9, 10], { sectionId: 'sec-5' }),
      ],
    },
  )
  const result = compute(doc)
  const row25 = detailOf(result, 1, 'mat-25')
  assert.equal(row25.volume, 1)
  close(row25.mass ?? Number.NaN, 25 / STANDARD_GRAVITY, '25 kN/m³ → t', 1e-12)
  const rowZero = detailOf(result, 2, 'mat-zero')
  assert.equal(rowZero.massAvailable, true)
  assert.equal(rowZero.mass, 0)
  close(rowZero.volume, 1, '零重度体积仍计入')
  for (const [memberId, materialId] of [
    [3, 'mat-neg'],
    [4, 'mat-nan'],
  ] as const) {
    const row = detailOf(result, memberId, materialId)
    assert.equal(row.massAvailable, false)
    assert.equal(row.mass, null)
    assert.equal(row.volume, 1)
  }
  assert.ok(skippedCodes(result).includes('material-density-invalid'))
  assert.equal(
    result.skipped.filter((item) => item.code === 'material-density-invalid').length,
    2,
  )
  const row785 = detailOf(result, 5, 'mat-785')
  close(row785.mass ?? Number.NaN, 78.5 / STANDARD_GRAVITY, '78.5 kN/m³ → t', 1e-12)
  assert.equal(result.meta.counts.members, 5)
})

/* ─────────────────────────── 过滤 / 组去重 / 排序 ─────────────────────────── */

test('过滤作用于汇总与明细；组成员共享不重复计数；未知过滤条件报 issues', () => {
  const base = blankDoc()
  const groups: readonly GroupV7[] = [
    { id: 11, kind: 'selection', name: '层1', membership: 'explicit', attributes: {} },
    { id: 12, kind: 'selection', name: '层2', membership: 'explicit', attributes: {} },
  ]
  const doc = withLayout(
    {
      ...base,
      materials: [
        material('mat-c', 'C30', 'concrete', 25),
        material('mat-s', 'Q355', 'steel', 78.5),
      ],
      frameSections: [
        rectFrame('sec-a', 'A', 'mat-c', 1, 1),
        rectFrame('sec-b', 'B', 'mat-s', 1, 1),
      ],
      surfaceSections: [surfaceSection('sec-slab', '板', 'mat-c', 0.1)],
      groups,
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 1, 0, 0),
        joint(3, 0, 1, 0),
        joint(4, 2, 1, 0),
        joint(5, 0, 0, 2),
        joint(6, 1, 0, 2),
        joint(7, 1, 1, 2),
        joint(8, 0, 1, 2),
      ],
      members: [
        // 故意倒序放置，验证输出按 memberId 排序。
        member(2, 'frame', [3, 4], { sectionId: 'sec-b', groupIds: [12] }),
        member(1, 'frame', [1, 2], { sectionId: 'sec-a', groupIds: [11, 12] }),
        member(3, 'surface', [5, 6, 7, 8], { sectionId: 'sec-slab', groupIds: [11] }),
      ],
    },
  )

  const all = compute(doc)
  assert.deepEqual(all.details.map((row) => row.memberId), [1, 2, 3])
  assert.equal(all.meta.counts.members, 3)
  const allC = all.summary.find((row) => row.materialId === 'mat-c')
  assert.ok(allC)
  assert.equal(allC.memberCount, 2) // 构件 1 与 3
  close(allC.volume, 1 + 1 * 1 * 0.1, '全部混凝土体积')

  // 组 11：构件 1（共享）+ 构件 3，各计一次。
  const group11 = compute(doc, { groupId: 11 })
  assert.deepEqual(group11.details.map((row) => row.memberId), [1, 3])
  assert.equal(group11.meta.filters.groupId, 11)
  close(detailOf(group11, 1, 'mat-c').volume, 1, '组过滤不重复计共享成员')
  assert.equal(group11.details.some((row) => row.memberId === 2), false)

  // 组 12：构件 1（共享）+ 构件 2，各计一次。
  const group12 = compute(doc, { groupId: 12 })
  assert.deepEqual(group12.details.map((row) => row.memberId), [1, 2])
  assert.equal(group12.summary.length, 2)

  // 构件种类 / 材料种类 / 截面过滤。
  const surface = compute(doc, { memberKind: 'surface' })
  assert.deepEqual(surface.details.map((row) => row.memberId), [3])
  assert.equal(surface.summary.length, 1)
  const steel = compute(doc, { materialKind: 'steel' })
  assert.deepEqual(steel.details.map((row) => row.memberId), [2])
  assert.equal(steel.summary.length, 1)
  const section = compute(doc, { sectionId: 'sec-slab' })
  assert.deepEqual(section.details.map((row) => row.memberId), [3])
  const noMatch = compute(doc, { memberKind: 'cable' })
  assert.equal(noMatch.details.length, 0)
  assert.equal(noMatch.summary.length, 0)

  // 过滤同样作用于未统计列表（这里没有 skipped；用无效过滤验证 issues）。
  const invalidGroup = computeMaterialTakeoff(doc, {
    filters: { groupId: 99 },
    generatedAt: NOW,
  })
  assert.equal(invalidGroup.ok, false)
  if (!invalidGroup.ok) {
    assert.equal(invalidGroup.issues[0]?.field, 'groupId')
    assert.match(invalidGroup.issues[0]?.message ?? '', /可用组 id/)
  }
  const invalidSection = computeMaterialTakeoff(doc, {
    filters: { sectionId: 'sec-missing' },
    generatedAt: NOW,
  })
  assert.equal(invalidSection.ok, false)
  const invalidKind = validateMaterialTakeoffFilters(doc, { memberKind: 'beam' })
  assert.equal(invalidKind.ok, false)
  if (!invalidKind.ok) assert.equal(invalidKind.issues[0]?.field, 'memberKind')
})

/* ─────────────────────────── CSV / BOM / 转义 / 确定性 ─────────────────────────── */

test('CSV：UTF-8 BOM、CRLF、过滤与范围说明、RFC 4180 转义、确定性排序', () => {
  const base = blankDoc()
  const trickyName = 'C30, "特殊"\n混凝土'
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-1', trickyName, 'concrete', 25)],
      frameSections: [rectFrame('sec-1', '梁, "A"', 'mat-1', 0.2, 0.4)],
      groups: [
        { id: 1, kind: 'selection', name: '组, "A"', membership: 'explicit', attributes: {} },
      ],
    },
    {
      joints: [joint(1, 0, 0, 0), joint(2, 2, 0, 0)],
      members: [member(1, 'frame', [1, 2], { sectionId: 'sec-1', groupIds: [1] })],
    },
  )
  const result = compute(doc, { memberKind: 'frame' })
  const summaryCsv = materialTakeoffCsv(result, 'summary')
  const detailsCsv = materialTakeoffCsv(result, 'details')
  assert.equal(summaryCsv.charCodeAt(0), 0xfeff, 'CSV 必须以 UTF-8 BOM 开头')
  assert.ok(summaryCsv.includes('\r\n'), 'CSV 使用 CRLF 行尾')
  assert.equal(summaryCsv.endsWith('\r\n'), true)
  assert.ok(summaryCsv.includes('# 按材料汇总'))
  assert.ok(summaryCsv.includes('# 元数据'))
  assert.match(summaryCsv, /过滤条件,构件种类=frame/)
  assert.ok(summaryCsv.includes('纳入口径'))
  assert.ok(summaryCsv.includes('排除口径'))
  assert.ok(summaryCsv.includes('钢筋配料'))
  assert.ok(summaryCsv.includes('"C30, ""特殊""\n混凝土"'), '材料名里的逗号/引号/换行必须转义')

  assert.ok(detailsCsv.includes('# 按构件明细'))
  assert.ok(detailsCsv.includes('"梁, ""A"""'))
  assert.ok(detailsCsv.includes('"组, ""A"""'))
  assert.ok(detailsCsv.includes(',0.08,'), '体积列保留 12 位有效数字格式')
  assert.equal(materialTakeoffCsv(result, 'summary'), summaryCsv, 'CSV 生成必须确定性')
  assert.equal(materialTakeoffCsv(result, 'details'), detailsCsv)

  // 缺重度行的质量为空白而不是 0。
  const noDensity = withLayout(
    { ...base, materials: [material('mat-n', '无重度', 'concrete', null)], frameSections: [rectFrame('sec-n', 'N', 'mat-n', 0.1, 0.1)] },
    { joints: [joint(1, 0, 0, 0), joint(2, 1, 0, 0)], members: [member(1, 'frame', [1, 2], { sectionId: 'sec-n' })] },
  )
  const noDensityCsv = materialTakeoffCsv(compute(noDensity), 'summary')
  assert.ok(noDensityCsv.includes('mat-n,无重度,concrete,0.01,,false,'), '缺失质量应为空白且 massAvailable=false')
  assert.ok(noDensityCsv.includes('material-density-missing') === false, 'skipped 以计数与 meta 表达，不在数据行塞原因')
})

/* ─────────────────────────── 畸形输入 / 读取服务 ─────────────────────────── */

test('畸形文档不抛异常；无文档 / 无工作台给出可操作错误', () => {
  const malformed = {
    ...blankDoc(),
    joints: 'not-an-array',
    members: null,
    materials: 'bad',
    frameSections: 42,
    groups: {},
  } as unknown as ProjectDocumentV8
  const outcome = computeMaterialTakeoff(malformed, { generatedAt: NOW })
  assert.equal(outcome.ok, true)
  if (outcome.ok) {
    assert.equal(outcome.result.details.length, 0)
    assert.equal(outcome.result.summary.length, 0)
    assert.equal(outcome.result.skipped.length, 0)
  }

  const noWorkbench = readMaterialTakeoff(undefined, undefined, { generatedAt: NOW })
  assert.equal(noWorkbench.ok, false)
  if (!noWorkbench.ok) {
    assert.equal(noWorkbench.status, 503)
    assert.equal(noWorkbench.issues[0]?.code, 'capability-missing')
  }

  const noDocument = readMaterialTakeoff(
    {
      document() {
        throw new Error('尚未打开项目文档。')
      },
    },
    undefined,
    { generatedAt: NOW },
  )
  assert.equal(noDocument.ok, false)
  if (!noDocument.ok) {
    assert.equal(noDocument.status, 400)
    assert.equal(noDocument.issues[0]?.code, 'material-takeoff-no-document')
    assert.match(noDocument.issues[0]?.message ?? '', /不要求先求解/)
  }

  const provided = readMaterialTakeoff(
    {
      document: () => blankDoc(),
      revision: () => 12,
    },
    undefined,
    { generatedAt: NOW },
  )
  assert.equal(provided.ok, true)
  if (provided.ok) {
    assert.equal(provided.result.meta.revision, 12)
    assert.equal(provided.result.meta.generatedAt, NOW)
    assert.equal(provided.result.meta.documentHash.length, 8)
  }
})

test('general 等效截面在 uniform / stepped / 组合 / 面入口都显式 skipped，不按等效 A 计入', () => {
  const base = blankDoc()
  // 断言说明：general part 只携带显式力学特性（A/I/J），刻意绕过精确的 SectionProperties
  // 可选字段（如 Wv/Asv）来构造夹具；partGeometry 只读取 A/Iv/Iw/J/Asv/Asw。
  const generalPart = (id: string, materialId: string, role: SectionPart['role'] = 'other') =>
    ({
      id,
      role,
      materialId,
      shape: 'general',
      A: 0.5,
      Iv: 1e-4,
      Iw: 1e-4,
      J: 1e-4,
    }) as unknown as SectionPart
  const doc = withLayout(
    {
      ...base,
      materials: [
        material('mat-c', 'C30', 'concrete', 25),
        material('mat-s', 'Q355', 'steel', 78.5),
      ],
      frameSections: [
        {
          id: 'sec-general',
          name: '等效截面',
          family: 'frame',
          kind: 'uniform',
          parts: [generalPart('part-g', 'mat-c')],
        },
        {
          id: 'sec-src-general',
          name: 'SRC + 等效 part',
          family: 'frame',
          kind: 'composite',
          parts: [
            { id: 'part-c', role: 'concrete', materialId: 'mat-c', shape: 'rect', width: 0.4, height: 0.4 },
            generalPart('part-g', 'mat-s', 'steel'),
          ],
          composite: { type: 'SRC' },
        },
        rectFrame('sec-rect', '矩形', 'mat-c', 0.2, 0.4),
      ],
      surfaceSections: [
        {
          id: 'sec-slab-general',
          name: '板等效截面',
          family: 'surface',
          kind: 'uniform',
          thickness: 0.2,
          parts: [generalPart('part-g', 'mat-c', 'concrete')],
        },
      ],
    },
    {
      joints: [
        joint(1, 0, 0, 0),
        joint(2, 1, 0, 0),
        joint(3, 0, 2, 0),
        joint(4, 1, 2, 0),
        joint(5, 0, 0, 3),
        joint(6, 2, 0, 3),
        joint(7, 2, 2, 3),
        joint(8, 0, 2, 3),
        joint(9, 0, 4, 0),
        joint(10, 4, 4, 0),
      ],
      members: [
        member(1, 'frame', [1, 2], { sectionId: 'sec-general' }),
        member(2, 'frame', [3, 4], { sectionId: 'sec-src-general' }),
        member(3, 'surface', [5, 6, 7, 8], { sectionId: 'sec-slab-general' }),
        member(4, 'frame', [9, 10], {
          taper: {
            kind: 'stepped',
            stations: [
              { at: 0, sectionId: 'sec-rect' },
              { at: 1, sectionId: 'sec-general' },
            ],
          },
        }),
      ],
    },
  )

  const result = compute(doc)
  const generalSkips = result.skipped.filter(
    (item) => item.code === 'section-part-equivalent-unsupported',
  )
  assert.equal(generalSkips.length, 4, 'uniform / 组合 / 面 / stepped 四个入口都显式跳过')
  assert.deepEqual(
    generalSkips.map((item) => item.memberId).sort((a, b) => (a ?? 0) - (b ?? 0)),
    [1, 2, 3, 4],
  )
  for (const item of generalSkips) {
    assert.equal(item.partial, false)
    assert.equal(item.severity, 'error')
    assert.match(item.message, /general|等效截面/)
  }

  // 组合截面里的混凝土 part 仍按真实几何计入；general part 不得按 A=0.5 乘长度计入。
  assert.equal(result.details.length, 1)
  const only = result.details[0]
  assert.ok(only)
  assert.equal(only.memberId, 2)
  assert.equal(only.materialId, 'mat-c')
  close(only.volume, 0.4 * 0.4 * 1, '组合截面仅计真实 rect part')
  assert.equal(result.summary.some((row) => row.materialId === 'mat-s'), false)
  close(
    result.summary.find((row) => row.materialId === 'mat-c')?.volume ?? Number.NaN,
    0.16,
    'general 等效面积不得静默进入汇总',
  )
})

test('面截面多 part 不重复计整块面积：显式 section-part-invalid skipped', () => {
  const base = blankDoc()
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-c', 'C30', 'concrete', 25)],
      surfaceSections: [
        {
          id: 'sec-slab-multipart',
          name: '多 part 面截面',
          family: 'surface',
          kind: 'uniform',
          thickness: 0.2,
          parts: [
            { id: 'part-1', role: 'concrete', materialId: 'mat-c', shape: 'rect', width: 0.2, height: 0.2 },
            { id: 'part-2', role: 'concrete', materialId: 'mat-c', shape: 'rect', width: 0.2, height: 0.2 },
          ],
        },
        surfaceSection('sec-slab', '板', 'mat-c', 0.2),
      ],
    },
    {
      joints: [
        joint(1, 0, 0, 3),
        joint(2, 4, 0, 3),
        joint(3, 4, 3, 3),
        joint(4, 0, 3, 3),
      ],
      members: [
        member(1, 'surface', [1, 2, 3, 4], { sectionId: 'sec-slab-multipart' }),
        member(2, 'surface', [1, 2, 3, 4], { sectionId: 'sec-slab' }),
      ],
    },
  )
  const result = compute(doc)
  assert.equal(result.details.some((row) => row.memberId === 1), false, '多 part 面不产生任何明细')
  assert.equal(result.details.length, 1, '只有合法单 part 面计入')
  const valid = result.details[0]
  assert.ok(valid)
  assert.equal(valid.memberId, 2)
  close(valid.volume, 4 * 3 * 0.2, '合法面仍按真实面积 × 厚度计一次')
  const skips = result.skipped.filter((item) => item.memberId === 1)
  assert.equal(skips.length, 1)
  assert.equal(skips[0]?.code, 'section-part-invalid')
  assert.match(skips[0]?.message ?? '', /恰好有 1 个/)
  close(
    result.summary.find((row) => row.materialId === 'mat-c')?.volume ?? Number.NaN,
    2.4,
    '多 part 面不得重复计入汇总',
  )
})

test('线性变截面形状集合与现有派生对齐：tee/channel/angle/zed/rebar-layer 显式 skipped，stepped 支持', () => {
  const base = blankDoc()
  const shapePart = (shape: 'tee' | 'channel' | 'angle' | 'zed'): SectionPart => {
    switch (shape) {
      case 'tee':
        return {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-c',
          shape,
          height: 0.4,
          flangeWidth: 0.2,
          webThickness: 0.02,
          flangeThickness: 0.02,
        }
      case 'angle':
        return {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-c',
          shape,
          legA: 0.1,
          legB: 0.1,
          thickness: 0.01,
        }
      case 'channel':
      case 'zed':
        return {
          id: 'part-1',
          role: 'other',
          materialId: 'mat-c',
          shape,
          height: 0.2,
          flangeWidth: 0.1,
          webThickness: 0.01,
          flangeThickness: 0.01,
        }
    }
  }
  const rebarPart: SectionPart = {
    id: 'part-1',
    role: 'rebar',
    materialId: 'mat-c',
    shape: 'rebar-layer',
    barDiameter: 0.02,
    barCount: 2,
    positions: [
      [0, 0],
      [0.2, 0],
    ],
  }
  const sections = [
    ...(['tee', 'channel', 'angle', 'zed'] as const).map((shape) => ({
      id: `sec-${shape}`,
      name: shape,
      family: 'frame' as const,
      kind: 'uniform' as const,
      parts: [shapePart(shape)],
    })),
    {
      id: 'sec-rebar',
      name: 'rebar-layer',
      family: 'frame' as const,
      kind: 'uniform' as const,
      parts: [rebarPart],
    },
  ]
  const linearIds = ['sec-tee', 'sec-channel', 'sec-angle', 'sec-zed', 'sec-rebar']
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-c', 'C30', 'concrete', 25)],
      frameSections: sections,
    },
    {
      joints: [joint(1, 0, 0, 0), joint(2, 4, 0, 0)],
      members: [
        ...linearIds.map((sectionId, index) =>
          member(index + 1, 'frame', [1, 2], {
            taper: {
              kind: 'linear',
              stations: [
                { at: 0, sectionId },
                { at: 1, sectionId },
              ],
            },
          }),
        ),
        // stepped 仍按区间下侧桩号截面支持 tee（与现有派生一致）。
        member(6, 'frame', [1, 2], {
          taper: {
            kind: 'stepped',
            stations: [
              { at: 0, sectionId: 'sec-tee' },
              { at: 1, sectionId: 'sec-tee' },
            ],
          },
        }),
      ],
    },
  )
  const result = compute(doc)
  const linearSkipped = result.skipped.filter(
    (item) => item.code === 'taper-section-unsupported',
  )
  assert.deepEqual(
    linearSkipped.map((item) => item.memberId).sort((a, b) => (a ?? 0) - (b ?? 0)),
    [1, 2, 3, 4, 5],
    'tee/channel/angle/zed/rebar-layer 线性变截面都必须显式未统计',
  )
  assert.equal(result.details.length, 1, '只有 stepped tee 产生明细')
  const stepped = result.details[0]
  assert.ok(stepped)
  assert.equal(stepped.memberId, 6)
  // tee 面积 = bf·tf + (h−tf)·tw = 0.2×0.02 + (0.4−0.02)×0.02 = 0.0116 m²；长度 4。
  close(stepped.volume, 4 * 0.0116, 'stepped tee 体积')
})

test('v10 不等翼缘 I 的线性变截面：上、下翼缘宽与厚都参与插值', () => {
  const base = blankDoc()
  const iSection = (
    id: string,
    name: string,
    dimensions: {
      readonly height: number
      readonly flangeWidth: number
      readonly webThickness: number
      readonly flangeThickness: number
      readonly bottomFlangeWidth: number
      readonly bottomFlangeThickness: number
    },
  ): FrameSection => ({
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'other',
        materialId: 'mat-c',
        shape: 'I',
        ...dimensions,
      },
    ],
  })
  const doc = withLayout(
    {
      ...base,
      materials: [material('mat-c', 'C30', 'concrete', 25)],
      frameSections: [
        iSection('sec-i0', 'I0', {
          height: 0.4,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.02,
          bottomFlangeWidth: 0.1,
          bottomFlangeThickness: 0.01,
        }),
        iSection('sec-i1', 'I1', {
          height: 0.4,
          flangeWidth: 0.2,
          webThickness: 0.01,
          flangeThickness: 0.02,
          bottomFlangeWidth: 0.3,
          bottomFlangeThickness: 0.03,
        }),
      ],
    },
    {
      joints: [joint(1, 0, 0, 0), joint(2, 10, 0, 0)],
      members: [
        member(1, 'frame', [1, 2], {
          sectionId: 'sec-i0',
          taper: {
            kind: 'linear',
            stations: [
              { at: 0, sectionId: 'sec-i0' },
              { at: 1, sectionId: 'sec-i1' },
            ],
          },
        }),
      ],
    },
  )
  const result = compute(doc)
  assert.equal(result.skipped.length, 0)
  // 上翼缘不变（0.2×0.02）。下翼缘 b(t)=0.1+0.2t、tb(t)=0.01+0.02t，
  // 腹板 hw(t)=0.4−0.02−(0.01+0.02t)=0.37−0.02t、tw=0.01。
  // A(t)=0.004+0.0062+(0.37−0.02t)·0.01+0.004t² = 0.0087+0.0038t+0.004t²。
  // 积分 0..1 = 0.0087+0.0019+0.004/3；长度 10。
  const expected = 10 * (0.0087 + 0.0019 + 0.004 / 3)
  close(detailOf(result, 1, 'mat-c').volume, expected, '上下翼缘都插值的体积')
})
