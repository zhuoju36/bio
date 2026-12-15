/**
 * `StructModelStore.splitMember` 的契约测试（P6.6 跨内集中力的存储底座）。
 *
 * 打断是**破坏性**编辑：几何变成两段之后，所有锚在 j 端的引用（支座 / 结点荷载 /
 * 强制位移）都必须跟着走，线荷载要按位置拆开；编组与施工阶段要同时包含两段。
 * 任何一处漏迁移都会得到一份**看起来正常**、实际把荷载放错构件的文档——这正是
 * 这组测试要钉住的地方。
 *
 * P21 口径：v6 编辑视图与 `snapshot()` 已删除；`splitMember` 仍工作在内核的 v7
 * 文档上。夹具仍用 v6 坐标形状（由构造核心落成 v7），断言读
 * `memberV8` / `pointsOf` / `patternsV8` / `documentV8`：
 * 支座是 `joints[].support`（ADR-0057），强制位移荷载锚 **joint id**，
 * 不再写 `{member, end}`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION_COORDINATE, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type { CoordinateMemberV8, LoadPattern, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { StructModelStore } from './store.ts'
import { jointIdAtMemberEnd, pointsOf, rectSurfaceSection, materialOf, rectFrameSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION = rectFrameSection('sec-4', '梁 300×600', 'mat-6', 0.3, 0.6)
const MATERIAL = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10, alphaT: 1e-5 })
const SURFACE_SECTION = rectSurfaceSection('sec-5', '板 120', 'mat-6', 0.12)

/** v7 夹具：构件 / 荷载仍按 v6 坐标写法给，进 store 前由构造核心落成 v7。 */
function documentWith(
  member: CoordinateMemberV8,
  extras: Partial<TestDocument> = {},
): ProjectDocumentV8 {
  return documentV8FromCoordinates(documentWithV6(member, extras)).document
}

function documentWithV6(
  member: CoordinateMemberV8,
  extras: Partial<TestDocument> = {},
): TestDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
    },
  ]
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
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
    solidSections: [],
    cableSections: [],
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

const BEAM: CoordinateMemberV8 = {
  id: 1,
  kind: 'frame',
  name: 'B1',
  sectionId: 'sec-4',
  points: [
    [0, 0, 4],
    [6, 0, 4],
  ],
  beta: 0.2,
  releases: { j: ['rv', 'rw'] },
  offsets: { j: [0.2, 0, 0] },
  groupIds: [30],
}

function serviceFor(member: CoordinateMemberV8 = BEAM, extras: Partial<TestDocument> = {}) {
  return StructModelStore.from(documentWith(member, extras))
}

/** 按 id 读 v7 构件；不存在直接让测试失败。 */
function memberOf(store: StructModelStore, id: number) {
  const member = store.memberV8(id)
  assert.ok(member !== undefined, `构件 #${id} 应存在`)
  return member
}

/** 某荷载样式当前的 v7 荷载行。 */
function loadsOf(store: StructModelStore, patternId: number) {
  const pattern = store.patternsV8().find((candidate) => candidate.id === patternId)
  assert.ok(pattern !== undefined, `荷载样式 #${patternId} 应存在`)
  return pattern.loads
}

/** v7 文档的独立副本（`documentV8()` 交出内部对象）。 */
function documentOf(store: StructModelStore): ReturnType<StructModelStore['documentV8']> {
  return structuredClone(store.documentV8())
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
  const first = memberOf(store, 1)
  const second = memberOf(store, result.newMemberId)
  const rounded = (points: readonly (readonly number[])[]) =>
    points.map((point) => point.map((value) => Number(value.toFixed(6))))
  // v7 几何：`member.joints` → `joints[].coords`（经 test-support 的 `pointsOf`）。
  assert.deepEqual(rounded(pointsOf(store, 1)), [
    [0, 0, 4],
    [2.4, 0, 4],
  ])
  assert.deepEqual(rounded(pointsOf(store, result.newMemberId)), [
    [2.4, 0, 4],
    [6, 0, 4],
  ])
  assert.equal(first.beta, 0.2)
  assert.equal(second.beta, 0.2)
  assert.equal(first.sectionId, 'sec-4')
  assert.equal(second.sectionId, 'sec-4')
  assert.equal(second.name, `B1#${String(result.newMemberId)}`, '第二段名称带后缀、避让重名')
  assert.equal(first.name, 'B1')
})

test('打断：释放 / 偏心只留外侧，打断处刚接且无偏心；编组两段都保留', () => {
  const store = serviceFor()
  const { newMemberId } = store.splitMember(1, 0.5)
  const first = memberOf(store, 1)
  const second = memberOf(store, newMemberId)
  assert.equal(first.releases, undefined, 'i 端原无释放；打断处刚接')
  assert.deepEqual(second.releases, { j: ['rv', 'rw'] }, 'j 端释放留在第二段 j')
  assert.equal(second.offsets?.i, undefined, '打断处没有偏心')
  assert.deepEqual(second.offsets?.j, [0.2, 0, 0])
  assert.equal(first.offsets?.j, undefined)
  assert.deepEqual(first.groupIds, [30])
  assert.deepEqual(second.groupIds, [30])
})

test('打断：一条命令、一步撤销（文档、nextId 全部回到打断前）', () => {
  const store = serviceFor()
  const before = documentOf(store)
  store.splitMember(1, 0.5)
  assert.equal(store.membersV8().length, 2)
  assert.equal(store.undo(), true)
  const after = documentOf(store)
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
  // v7 的引用锚点是 joint id：第二段 j 端就是原构件的 j 端结点。
  const secondEnd = jointIdAtMemberEnd(store, newMemberId, 'j')
  const firstStart = jointIdAtMemberEnd(store, 1, 'i')
  assert.deepEqual(
    store.getJoint(secondEnd)?.support,
    { preset: 'pinned' },
    'j 端支座（v7 是结点属性）跟随到第二段 j 端结点',
  )
  const loads = loadsOf(store, 10)
  assert.equal(loads.length, 3)
  assert.deepEqual(loads[0], { kind: 'nodal', joint: secondEnd, components: { fz: -10_000 } })
  assert.deepEqual(loads[1], { kind: 'nodal', joint: firstStart, components: { fx: 5_000 } })
  assert.deepEqual(loads[2], {
    kind: 'displacement',
    joint: secondEnd,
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
          { kind: 'line', member: 1, direction: 'local-v', q: -10_000 },
          { kind: 'line', member: 1, direction: 'local-w', q: -2_000, q2: -6_000 },
        ],
      },
    ],
  })
  const { newMemberId } = store.splitMember(1, 0.5)
  const loads = loadsOf(store, 10)
  assert.deepEqual(loads[0], { kind: 'line', member: 1, direction: 'local-v', q: -10_000 })
  assert.deepEqual(loads[1], {
    kind: 'line',
    member: newMemberId,
    direction: 'local-v',
    q: -10_000,
  })
  // 梯形：q(a) = -2000 + (-6000 + 2000) × 0.5 = -4000。
  assert.deepEqual(loads[2], { kind: 'line', member: 1, direction: 'local-w', q: -2_000, q2: -4_000 })
  assert.deepEqual(loads[3], {
    kind: 'line',
    member: newMemberId,
    direction: 'local-w',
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
  const loads = loadsOf(store, 10)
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
        { at: 0, sectionId: 'sec-4' },
        { at: 1, sectionId: 'sec-4' },
      ],
    },
  })
  assert.throws(() => tapered.splitMember(1, 0.5), /变截面/)
  assert.equal(tapered.membersV8().length, 1)

  const segmented = serviceFor({ ...BEAM, segments: 4 })
  assert.throws(() => segmented.splitMember(1, 0.5), /segments=4/)
  assert.equal(segmented.membersV8().length, 1)

  const surface = serviceFor({
    id: 1,
    kind: 'surface',
    sectionId: 'sec-5',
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
  assert.equal(store.membersV8().length, 1)
})
