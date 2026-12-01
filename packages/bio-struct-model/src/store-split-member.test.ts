/**
 * `StructModelStore.splitMember` 的契约测试（P6.6 跨内集中力的存储底座）。
 *
 * 打断是**破坏性**编辑：几何变成两段之后，所有锚在 j 端的引用（支座 / 结点荷载 /
 * 强制位移）都必须跟着走，线荷载要按位置拆开；编组与施工阶段要同时包含两段。
 * 任何一处漏迁移都会得到一份**看起来正常**、实际把荷载放错构件的文档——这正是
 * 这组测试要钉住的地方。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentMember, LoadPattern, ProjectDocument } from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'

const SECTION = { id: 4, name: '梁 300×600', shape: 'rect' as const, params: { b: 0.3, h: 0.6 } }
const MATERIAL = {
  id: 6,
  name: 'C30',
  kind: 'concrete' as const,
  E: 3.0e10,
  alphaT: 1e-5,
}
const SURFACE_SECTION = { id: 5, name: '板 120', params: { thickness: 0.12 } }

function documentWith(member: DocumentMember, extras: Partial<ProjectDocument> = {}): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '打断测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 50,
    members: [member],
    frameSections: [SECTION],
    surfaceSections: [SURFACE_SECTION],
    materials: [MATERIAL],
    groups: [{ id: 30, kind: 'explicit-set', name: 'G', membership: 'explicit', attributes: {} }],
    supports: [],
    patterns,
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...extras,
  }
}

const BEAM: DocumentMember = {
  id: 1,
  kind: 'frame',
  name: 'B1',
  sectionId: 4,
  materialId: 6,
  points: [
    [0, 0, 4],
    [6, 0, 4],
  ],
  beta: 0.2,
  releases: { j: ['ry', 'rz'] },
  offsets: { j: [0.2, 0, 0] },
  groupIds: [30],
}

function serviceFor(member: DocumentMember = BEAM, extras: Partial<ProjectDocument> = {}) {
  return StructModelStore.from(documentWith(member, extras))
}

/* ─────────────────────────── 几何 / 字段迁移 ─────────────────────────── */

test('打断：原 id 保留 i..split，新 id 为 split..j；几何线性插值、beta 相同', () => {
  const store = serviceFor()
  const result = store.splitMember(1, 0.4)
  assert.equal(result.memberId, 1)
  assert.ok(result.newMemberId > 1, '新段用新发号的 id')
  assert.equal(Number(result.point[0].toFixed(6)), 2.4, '打断点按比例线性插值')
  assert.equal(result.point[1], 0)
  assert.equal(result.point[2], 4)
  const first = store.get(1)
  const second = store.get(result.newMemberId)
  assert.ok(first !== undefined && second !== undefined)
  const rounded = (points: readonly (readonly number[])[] | undefined) =>
    (points ?? []).map((point) => point.map((value) => Number(value.toFixed(6))))
  assert.deepEqual(rounded(first?.points), [
    [0, 0, 4],
    [2.4, 0, 4],
  ])
  assert.deepEqual(rounded(second?.points), [
    [2.4, 0, 4],
    [6, 0, 4],
  ])
  assert.equal(first?.beta, 0.2)
  assert.equal(second?.beta, 0.2)
  assert.equal(first?.sectionId, 4)
  assert.equal(second?.sectionId, 4)
  assert.equal(second?.name, `B1#${String(result.newMemberId)}`, '第二段名称带后缀、避让重名')
  assert.equal(first?.name, 'B1')
})

test('打断：释放 / 偏心只留外侧，打断处刚接且无偏心；编组两段都保留', () => {
  const store = serviceFor()
  const { newMemberId } = store.splitMember(1, 0.5)
  const first = store.get(1)
  const second = store.get(newMemberId)
  assert.equal(first?.releases, undefined, 'i 端原无释放；打断处刚接')
  assert.deepEqual(second?.releases, { j: ['ry', 'rz'] }, 'j 端释放留在第二段 j')
  assert.equal(second?.offsets?.i, undefined, '打断处没有偏心')
  assert.deepEqual(second?.offsets?.j, [0.2, 0, 0])
  assert.equal(first?.offsets?.j, undefined)
  assert.deepEqual(first?.groupIds, [30])
  assert.deepEqual(second?.groupIds, [30])
})

test('打断：一条命令、一步撤销（文档、nextId 全部回到打断前）', () => {
  const store = serviceFor()
  const before = store.snapshot()
  store.splitMember(1, 0.5)
  assert.equal(store.members().length, 2)
  assert.equal(store.undo(), true)
  const after = store.snapshot()
  assert.equal(after.members.length, 1)
  assert.equal(after.nextId, before.nextId)
  assert.deepEqual(after.members, before.members)
})

/* ─────────────────────────── 引用迁移 ─────────────────────────── */

test('打断：j 端支座 / 结点荷载 / 强制位移改锚第二段 j，i 端不动', () => {
  const store = serviceFor(BEAM, {
    supports: [{ id: 7, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'pinned' }],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'nodal', member: 1, end: 'j', components: { fz: -10_000 } },
          { kind: 'nodal', member: 1, end: 'i', components: { fx: 5_000 } },
          { kind: 'displacement', member: 1, end: 'j', components: { uz: -0.01 } },
        ],
      },
    ],
  })
  const { newMemberId } = store.splitMember(1, 0.5)
  const support = store.supports().find((candidate) => candidate.id === 7)
  assert.deepEqual(support?.target, { kind: 'member-end', member: newMemberId, end: 'j' })
  const loads = store.getPattern(10)?.loads ?? []
  assert.equal(loads.length, 3)
  assert.deepEqual(loads[0], { kind: 'nodal', member: newMemberId, end: 'j', components: { fz: -10_000 } })
  assert.deepEqual(loads[1], { kind: 'nodal', member: 1, end: 'i', components: { fx: 5_000 } })
  assert.deepEqual(loads[2], {
    kind: 'displacement',
    member: newMemberId,
    end: 'j',
    components: { uz: -0.01 },
  })
})

test('打断：均布线荷载两段都保持均布；梯形按位置线性拆分', () => {
  const store = serviceFor(BEAM, {
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'local-z', q: -10_000 },
          { kind: 'line', member: 1, direction: 'local-y', q: -2_000, q2: -6_000 },
        ],
      },
    ],
  })
  const { newMemberId } = store.splitMember(1, 0.5)
  const loads = store.getPattern(10)?.loads ?? []
  assert.deepEqual(loads[0], { kind: 'line', member: 1, direction: 'local-z', q: -10_000 })
  assert.deepEqual(loads[1], {
    kind: 'line',
    member: newMemberId,
    direction: 'local-z',
    q: -10_000,
  })
  // 梯形：q(a) = -2000 + (-6000 + 2000) × 0.5 = -4000。
  assert.deepEqual(loads[2], { kind: 'line', member: 1, direction: 'local-y', q: -2_000, q2: -4_000 })
  assert.deepEqual(loads[3], {
    kind: 'line',
    member: newMemberId,
    direction: 'local-y',
    q: -4_000,
    q2: -6_000,
  })
})

test('打断：温度 / 应变两段同值', () => {
  const store = serviceFor(BEAM, {
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'temperature', member: 1, dtUniform: 20 },
          { kind: 'strain', member: 1, eps0: -5e-4 },
        ],
      },
    ],
  })
  const { newMemberId } = store.splitMember(1, 0.5)
  const loads = store.getPattern(10)?.loads ?? []
  assert.deepEqual(loads[0], { kind: 'temperature', member: 1, dtUniform: 20 })
  assert.deepEqual(loads[1], { kind: 'temperature', member: newMemberId, dtUniform: 20 })
  assert.deepEqual(loads[2], { kind: 'strain', member: 1, eps0: -5e-4 })
  assert.deepEqual(loads[3], { kind: 'strain', member: newMemberId, eps0: -5e-4 })
})

test('打断：施工阶段 activates / deactivates 里的原 id 换成两段', () => {
  // 施工阶段与端部释放不兼容（共旋单元没有释放入口）；本用例只验证阶段引用迁移。
  const { releases: _releases, ...beamWithoutReleases } = BEAM
  const store = serviceFor(
    beamWithoutReleases,
    {
    loadCases: [
      {
        name: '施工',
        type: 'staged-construction',
        spec: {
          type: 'staged-construction',
          stages: [
            { name: 'S1', activates: [1] },
            { name: 'S2', deactivates: [1], activates: [] },
          ],
        },
      },
    ],
    },
  )
  const { newMemberId } = store.splitMember(1, 0.5)
  const stages = store.getCase('施工')
  const spec = stages?.type === 'staged-construction' ? stages.spec : undefined
  assert.deepEqual(spec?.stages[0]?.activates, [1, newMemberId])
  assert.deepEqual(spec?.stages[1]?.deactivates, [1, newMemberId])
})

/* ─────────────────────────── 显式拒绝 ─────────────────────────── */

test('打断：变截面 / segments>1 / 非框架 / 位置越界 → 可操作拒绝，文档不变', () => {
  const tapered = serviceFor({
    ...BEAM,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 4 },
        { at: 1, sectionId: 4 },
      ],
    },
  })
  assert.throws(() => tapered.splitMember(1, 0.5), /变截面/)
  assert.equal(tapered.members().length, 1)

  const segmented = serviceFor({ ...BEAM, segments: 4 })
  assert.throws(() => segmented.splitMember(1, 0.5), /segments=4/)
  assert.equal(segmented.members().length, 1)

  const surface = serviceFor({
    id: 1,
    kind: 'surface',
    sectionId: 5,
    materialId: 6,
    points: [
      [0, 0, 0],
      [6, 0, 4],
    ],
    corners: [
      [0, 0, 0],
      [6, 0, 0],
      [6, 0, 4],
      [0, 0, 4],
    ],
  })
  assert.throws(() => surface.splitMember(1, 0.5), /面构件/)

  const store = serviceFor()
  assert.throws(() => store.splitMember(1, 0), /0–1/)
  assert.throws(() => store.splitMember(1, 1), /0–1/)
  assert.throws(() => store.splitMember(1, Number.NaN), /0–1/)
  assert.throws(() => store.splitMember(999, 0.5), /不存在/)
  assert.equal(store.members().length, 1)
})
