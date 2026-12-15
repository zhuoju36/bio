import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMember,
  MaterialDef,
  ProjectDocument,
  ProjectDocumentV8,
  FrameSectionDef,
} from '@building-in-one/bio-struct-analysis'

import { proposePlasticHinges } from './capacity-proposals.ts'
import { v8Fixture } from './test-support.ts'

/**
 * 提案的**决策点**：
 *
 *  - 牌号只来自 `gradeByMaterial`：材料名里的 `Q355` / `C30` **不解析**，
 *    改文案不改变任何数字；
 *  - 拿不到牌号 / 非钢 / 变截面 / 主轴不重合 → 进 `notes`，不猜；
 *  - 已有容量非法 → `problems`（整批拒绝回填）；
 *  - `status` 三态与 0.1% 容差。
 *
 * 参照值独立手算（与 `capacity.test.ts` 同一组算例）：
 *  - HW300×300 + Q355（tf=15 mm → ≤16 档，fy=355 MPa）：
 *    `WplV = 6.8175e-4 m³` → `my = 2.4202125e5 N·m`；
 *    `WplW = 1.46475e-3 m³` → `mz = 5.1998625e5 N·m`；
 *  - 矩形 20×100 + Q235（厚度 20 mm → >16~40 档，fy=225 MPa）：
 *    `my = 2250`、`mz = 11250 N·m`。
 */

const HW300: FrameSectionDef = {
  id: 11,
  name: 'HW300×300',
  shape: 'h',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
}

const RECT_20x100: FrameSectionDef = {
  id: 12,
  name: '板 20×100',
  shape: 'rect',
  params: { b: 0.02, h: 0.1 },
}

/** 材料名只是文案：故意写成一个"看起来像牌号"的名字，证明它不会被解析。 */
const STEEL: MaterialDef = { id: 2, name: '结构钢（Q355B）', kind: 'steel', E: 2.06e11, nu: 0.3 }
const CONCRETE: MaterialDef = { id: 3, name: 'C30', kind: 'concrete', E: 3.0e10 }
const COMPOSITE: MaterialDef = { id: 4, name: '钢-混凝土组合', kind: 'composite', E: 3.45e10 }
const STEEL_235: MaterialDef = { id: 5, name: 'Q235', kind: 'steel', E: 2.0e11 }

const HW300_MPL = { my: 2.4202125e5, mz: 5.1998625e5 } as const
const RECT235_MPL = { my: 2250, mz: 11250 } as const

function beam(overrides: Partial<DocumentMember> = {}): DocumentMember {
  return {
    id: 1,
    kind: 'frame',
    name: 'B1',
    sectionId: 11,
    materialId: 2,
    points: [
      [0, 0, 0],
      [6, 0, 0],
    ],
    ...overrides,
  }
}

function documentWith(
  members: readonly DocumentMember[],
  overrides: Partial<ProjectDocument> = {},
): ProjectDocumentV8 {
  // 夹具仍用 v6 坐标写法（可读性最好），进产品前由构造核心 `v8Fixture` 落成 v7（不经过打开迁移入口）。
  const document: ProjectDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '塑性铰容量提案测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 30,
    members,
    frameSections: [HW300, RECT_20x100],
    surfaceSections: [],
    materials: [STEEL, CONCRETE, COMPOSITE, STEEL_235],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
  return v8Fixture(document)
}

function relative(actual: number | undefined, expected: number, label: string): void {
  assert.ok(actual !== undefined && Number.isFinite(actual), `${label} 应存在且有限`)
  assert.ok(
    Math.abs((actual - expected) / expected) <= 1e-12,
    `${label}：实际 ${actual}、期望 ${expected}`,
  )
}

/* ───────────────────── 牌号来源：只认显式映射 ───────────────────── */

test('材料名里的 Q355 不被解析：没有 gradeByMaterial → notes 且不给提案', () => {
  const report = proposePlasticHinges(documentWith([beam()]))
  assert.deepEqual(report.proposals, [])
  assert.equal(report.problems.length, 0)
  assert.equal(report.notes.length, 1)
  const note = report.notes[0] ?? ''
  assert.match(note, /没有显式钢牌号/)
  assert.match(note, /不从材料名解析/)
  assert.match(note, /gradeByMaterial\["mat-2"\]/)
})

test('显式 gradeByMaterial 给出两端容量（my/mz 手算对齐）', () => {
  const report = proposePlasticHinges(documentWith([beam()]), {
    gradeByMaterial: { 2: 'Q355' },
  })
  assert.equal(report.proposals.length, 1)
  assert.equal(report.problems.length, 0)
  const proposal = report.proposals[0]
  assert.ok(proposal)
  assert.equal(proposal.memberId, 1)
  assert.equal(proposal.memberName, 'B1')
  assert.equal(proposal.sectionName, 'HW300×300')
  assert.equal(proposal.grade, 'Q355')
  assert.equal(proposal.status, 'unset')
  assert.equal(proposal.existing, undefined)
  relative(proposal.capacity.myI, HW300_MPL.my, 'myI')
  relative(proposal.capacity.mzI, HW300_MPL.mz, 'mzI')
  relative(proposal.capacity.myJ, HW300_MPL.my, 'myJ')
  relative(proposal.capacity.mzJ, HW300_MPL.mz, 'mzJ')
})

test('改材料名文案（含看起来像牌号的字符串）→ 输出与全部容量数字完全不变', () => {
  const options = { gradeByMaterial: { 2: 'Q355' } }
  const original = proposePlasticHinges(
    documentWith([beam()]),
    options,
  )
  const renamed = proposePlasticHinges(
    documentWith([beam()], {
      materials: [
        { ...STEEL, name: 'Q235（这是文案，不是牌号）' },
        CONCRETE,
        COMPOSITE,
        STEEL_235,
      ],
    }),
    options,
  )
  assert.deepEqual(renamed, original)
})

test('gradeByMaterial 优先于材料名：材料写着 Q235，映射给 Q355 → 按 Q355 算', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ materialId: 5 })]),
    { gradeByMaterial: { 5: 'Q355' } },
  )
  const proposal = report.proposals[0]
  assert.ok(proposal)
  assert.equal(proposal.grade, 'Q355')
  relative(proposal.capacity.mzI, HW300_MPL.mz, 'mzI 用 Q355 而非 Q235')
})

test('牌号允许质量等级 / 小写，规范化结果写进 grade 字段', () => {
  const report = proposePlasticHinges(documentWith([beam()]), {
    gradeByMaterial: { 2: ' q355b ' },
  })
  assert.equal(report.proposals[0]?.grade, 'Q355')
})

test('显式牌号按 strengths.ts 唯一规则解析（与 strength-checks 同一张表）', () => {
  // 同一组写法在 `strength-checks.test.ts` 的材料名解析上也必须得到同一个
  // 基牌号；任何一处另写正则，这两条用例会同时失败。
  const spellings: readonly (readonly [input: string, base: string])[] = [
    ['q355b', 'Q355'],
    [' Q355 ', 'Q355'],
    ['Q 355 C', 'Q355'],
    ['Q390D', 'Q390'],
    ['q460e', 'Q460'],
  ]
  for (const [input, base] of spellings) {
    const report = proposePlasticHinges(documentWith([beam()]), {
      gradeByMaterial: { 2: input },
    })
    assert.equal(report.problems.length, 0, `${JSON.stringify(input)} 不应记 problems`)
    assert.equal(report.proposals.length, 1, `${JSON.stringify(input)} 应给出提案`)
    assert.equal(report.proposals[0]?.grade, base, `${JSON.stringify(input)} 的基牌号`)
  }
})

test('gradeByMaterial 指向未知牌号 → notes 带表号与修法，不给提案', () => {
  const report = proposePlasticHinges(documentWith([beam()]), {
    gradeByMaterial: { 2: 'Q999' },
  })
  assert.deepEqual(report.proposals, [])
  const note = report.notes.join('\n')
  assert.match(note, /GB 50017-2017 表 4\.4\.1/)
  assert.match(note, /Q999/)
})

/* ───────────────────── 不给提案的情形 ───────────────────── */

test('混凝土材料：notes 说明 M_u 需要配筋，不给提案', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ materialId: 3 })]),
    { gradeByMaterial: { 3: 'C30' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.equal(report.problems.length, 0)
  assert.match(report.notes.join('\n'), /配筋/)
})

test('复合 / 未知材料种类：notes 说明没有单一 fy，不给提案', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ materialId: 4 })]),
    { gradeByMaterial: { 4: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.match(report.notes.join('\n'), /复合截面没有单一 fy/)
})

test('变截面（taper）：notes 说明按桩号拆分，不给提案', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 11 },
            { at: 1, sectionId: 12 },
          ],
        },
      }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.match(report.notes.join('\n'), /变截面（taper）/)
  assert.match(report.notes.join('\n'), /按桩号拆成常截面构件/)
})

test('截面 / 材料引用悬空：各自一条 notes，不抛异常', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({ id: 1, sectionId: 999 }),
      beam({ id: 2, materialId: 999 }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.equal(report.notes.length, 2)
  assert.match(report.notes[0] ?? '', /找不到截面/)
  assert.match(report.notes[1] ?? '', /找不到材料/)
})

test('beta ≠ 0：截面主轴与单元局部轴不重合，不给提案', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ beta: Math.PI / 2 })]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.match(report.notes.join('\n'), /beta=/)
})

test('非框架（面 / 体块）：静默跳过（既不提案也不产生 notes）', () => {
  const report = proposePlasticHinges(
    documentWith([
      { id: 1, kind: 'surface', name: 'S1', sectionId: 12, materialId: 3, points: [[0, 0, 0], [3, 0, 0]], corners: [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]] },
      { id: 2, kind: 'solid', name: 'F1', sectionId: 12, materialId: 3, points: [[0, 0, 0], [3, 0, 0]] },
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.deepEqual(report.notes, [])
  assert.deepEqual(report.problems, [])
})

test('只受轴力框架（两端释放 ry+rz）：不提案，并给可操作 note', () => {
  const report = proposePlasticHinges(
    documentWith([
      {
        id: 1,
        kind: 'frame',
        name: 'BR1',
        sectionId: 11,
        materialId: 2,
        points: [[0, 0, 0], [3, 0, 0]],
        releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] },
      },
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.equal(report.notes.length, 1)
  assert.match(report.notes[0] ?? '', /只受轴力/)
  assert.deepEqual(report.problems, [])
})

test('proposals 顺序 = 文档构件顺序（便于 diff / 按构件 id 回填）', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({ id: 7 }),
      { id: 8, kind: 'frame', name: 'C1', sectionId: 11, materialId: 2, points: [[0, 0, 0], [0, 0, 3]] },
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals.map((proposal) => proposal.memberId), [7, 8])
})

/* ───────────────────── status 三态 ───────────────────── */

test('status：两端都设且在 0.1% 容差内 → consistent（existing 四值齐全）', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({
        plasticHinge: {
          i: { my: HW300_MPL.my * 1.0005, mz: HW300_MPL.mz * 0.9995 },
          j: { my: HW300_MPL.my * 0.9995, mz: HW300_MPL.mz * 1.0005 },
        },
      }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  const proposal = report.proposals[0]
  assert.ok(proposal)
  assert.equal(proposal.status, 'consistent')
  assert.equal(proposal.existing?.myI, HW300_MPL.my * 1.0005)
  assert.equal(proposal.existing?.mzI, HW300_MPL.mz * 0.9995)
})

test('status：超出 0.1% 容差 → differs（Q235 的容量填进 Q355 构件）', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({
        plasticHinge: {
          i: { my: RECT235_MPL.my, mz: RECT235_MPL.mz },
          j: { my: RECT235_MPL.my, mz: RECT235_MPL.mz },
        },
      }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.equal(report.proposals[0]?.status, 'differs')
})

test('status：只设一端 → differs，existing 只含声明的端（不补 NaN）', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({
        plasticHinge: { i: { my: HW300_MPL.my, mz: HW300_MPL.mz } },
      }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  const proposal = report.proposals[0]
  assert.ok(proposal)
  assert.equal(proposal.status, 'differs', '半套容量不是一致陈述；回填应补齐两端')
  assert.equal(proposal.existing?.myI, HW300_MPL.my)
  assert.equal(Object.hasOwn(proposal.existing ?? {}, 'myJ'), false)
  assert.equal(Object.hasOwn(proposal.existing ?? {}, 'mzJ'), false)
})

test('status：plasticHinge 只有 alpha、两端都没容量 → unset', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ plasticHinge: { alpha: 0.02 } })]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.equal(report.proposals[0]?.status, 'unset')
  assert.equal(report.proposals[0]?.existing, undefined)
})

/* ───────────────────── problems（整批不可信） ───────────────────── */

test('已有容量是 NaN / 0 / 字符串 → problems；该构件不提案，其它构件照常提案', () => {
  const report = proposePlasticHinges(
    documentWith([
      beam({
        id: 1,
        plasticHinge: {
          // 运行时坏值：类型层看不到，但文档可能被手工改坏。
          i: { my: Number.NaN, mz: 1 },
        },
      }),
      beam({ id: 2 }),
    ]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.equal(report.problems.length, 1)
  assert.match(report.problems[0] ?? '', /plasticHinge\.i/)
  assert.deepEqual(report.proposals.map((proposal) => proposal.memberId), [2])
})

test('plasticHinge 不是对象 → problems（回填不得覆盖无法读取的旧值）', () => {
  const report = proposePlasticHinges(
    documentWith([beam({ plasticHinge: 42 as unknown as NonNullable<DocumentMember['plasticHinge']> })]),
    { gradeByMaterial: { 2: 'Q355' } },
  )
  assert.deepEqual(report.proposals, [])
  assert.equal(report.problems.length, 1)
  assert.match(report.problems[0] ?? '', /不是对象/)
})

test('members 不是数组 / members 项不是对象 → problems，不抛异常', () => {
  const malformed = {
    ...documentWith([]),
    members: [null],
  } as unknown as ProjectDocumentV8
  const report = proposePlasticHinges(malformed, { gradeByMaterial: { 2: 'Q355' } })
  assert.equal(report.problems.length, 1)
  assert.match(report.problems[0] ?? '', /members\[0\] 不是构件对象/)

  const broken = { ...documentWith([]), members: '不是数组' } as unknown as ProjectDocumentV8
  const brokenReport = proposePlasticHinges(broken)
  assert.equal(brokenReport.problems.length, 1)
  assert.match(brokenReport.problems[0] ?? '', /不是数组/)
})

test('gradeByMaterial 不是对象 / 含非法项 → problems，合法项仍然生效', () => {
  const broken = {
    gradeByMaterial: { 2: 'Q355', abc: 'Q235', 3: '' },
  } as unknown as Parameters<typeof proposePlasticHinges>[1]
  const report = proposePlasticHinges(documentWith([beam()]), broken)
  assert.equal(report.problems.length, 2)
  assert.equal(report.proposals.length, 1, '合法的 2 → Q355 仍然生效')
})

/* ───────────────────── 纯函数：不改文档 ───────────────────── */

test('proposePlasticHinges 不修改传入文档（含 plasticHinge 未被写入）', () => {
  const document = documentWith([beam(), beam({ id: 2, materialId: 5 })])
  const before = structuredClone(document)
  proposePlasticHinges(document, { gradeByMaterial: { 2: 'Q355', 5: 'Q235' } })
  assert.deepEqual(document, before)
  assert.equal(document.members[0]?.plasticHinge, undefined)
  assert.equal(document.members[1]?.plasticHinge, undefined)
})
