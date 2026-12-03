/**
 * 镜像复制（P7.11）：`mirrorCopySelection` / `previewMirrorCopy`。
 *
 * 锁住的决策点（设计文档 §10、ADR-0050）：
 *
 * - 反射只作用于**副本**：原件逐位不动，新 id 走文档级 `nextId`；
 * - `frame` 交换 i/j：`points` 反序、`releases` / `offsets` / `plasticHinge` 换端、
 *   `taper` 桩号反序、`beta` 保持；刚臂偏移先反射向量再换端；
 * - `surface` 反转角点序（以原 `points[0]` 的镜像为起点），四角锚点位置不变、
 *   三角面 j 端锚点无法保持 → 端部支座 / 荷载跳过并计数；
 * - `solid` 显式拒绝（Jacobian 变负），文档与撤销栈都不动；
 * - 非双对称截面（channel / tee / angle / zed / polygon / 不等翼缘 h）给 warning
 *   并在 `counts.asymmetricMembers` 计数；双对称截面（rect / circle / ring / box /
 *   等翼缘 h）不报；
 * - 支座 / 荷载 / 编组选项与 clone 一致；连接两端都在副本几何内才复制；
 * - 一条命令 = 一步撤销；失败整条回滚；预览与执行同源。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type {
  FrameSectionDef,
  Group,
  LoadPattern,
  ProjectDocument,
  Support,
} from '@building-in-one/bio-struct-analysis'

import {
  StructModelStore,
  emptyCloneCounts,
  mirrorCommandLabel,
  previewMirrorCopy,
} from './store.ts'
import type { MirrorCommand, MirrorCounts, MirrorPlane } from './store.ts'

const RECT: FrameSectionDef = {
  id: 4,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const CHANNEL: FrameSectionDef = {
  id: 7,
  name: '槽钢 C200',
  shape: 'channel',
  params: { h: 0.2, b: 0.075, tw: 0.009, tf: 0.011 },
}
const H_EQUAL: FrameSectionDef = {
  id: 8,
  name: 'H 400×200',
  shape: 'h',
  params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.013 },
}
const H_UNEQUAL: FrameSectionDef = {
  id: 9,
  name: 'H 400×200/150',
  shape: 'h',
  params: { h: 0.4, b: 0.2, tw: 0.008, tf: 0.013, bb: 0.15, tb: 0.01 },
}
const TEE: FrameSectionDef = {
  id: 11,
  name: 'T 形 T200',
  shape: 'tee',
  params: { h: 0.2, bf: 0.15, tf: 0.012, tw: 0.01 },
}
const C30 = { id: 5, name: 'C30', kind: 'concrete' as const, E: 3e10, alphaT: 1.2e-5 }
const SLAB = { id: 6, name: '板 120', params: { thickness: 0.12 } }

const ANALYSIS_CONFIG = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
} as const

const X0: MirrorPlane = { point: [0, 0, 0], normal: [1, 0, 0] }
const Z0: MirrorPlane = { point: [0, 0, 0], normal: [0, 0, 1] }
/**
 * 远离模型的竖直平面 x = −10：镜像副本落在 x ∈ [−26, −20]，不会与原有结点
 * 重合（重合会触发"同结点多支座 / 多结点荷载"的既有校验，把测试变成预检测试）。
 */
const X_FAR: MirrorPlane = { point: [-10, 0, 0], normal: [1, 0, 0] }

function frame(
  id: number,
  points: readonly (readonly [number, number, number])[],
  sectionId = RECT.id,
): ProjectDocument['members'][number] {
  return { id, kind: 'frame', sectionId, materialId: C30.id, points }
}

function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '镜像复制',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      frame(1, [
        [0, 0, 0],
        [0, 0, 4],
      ]),
      frame(2, [
        [0, 0, 4],
        [6, 0, 4],
      ]),
      frame(3, [
        [6, 0, 4],
        [6, 0, 0],
      ]),
    ],
    frameSections: [RECT],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
  }
}

/** 带手性字段 / 支座 / 荷载 / 编组的构件（梁 #2 上有全部端部信息）。 */
function furnishedDocument(): ProjectDocument {
  const support: Support = {
    id: 20,
    target: { kind: 'member-end', member: 2, end: 'i' },
    preset: 'pinned',
  }
  const group: Group = {
    id: 21,
    kind: 'explicit-set',
    name: '主梁组',
    membership: 'explicit',
    attributes: {},
  }
  const patterns: readonly LoadPattern[] = [
    {
      id: 22,
      name: '恒载',
      kind: 'dead',
      loads: [
        { kind: 'line', member: 2, direction: 'global-Z', q: -10000 },
        { kind: 'nodal', member: 2, end: 'i', components: { fz: -5000 } },
        { kind: 'displacement', member: 2, end: 'j', components: { uz: -0.01 } },
        { kind: 'temperature', member: 2, dtUniform: 10, dtGradient: 5 },
        { kind: 'surface', member: 3, direction: 'global-Z', q: -2000 },
      ],
    },
  ]
  return {
    ...baseDocument(),
    nextId: 30,
    members: [
      frame(1, [
        [0, 0, 0],
        [0, 0, 4],
      ]),
      {
        ...frame(2, [
          [0, 0, 4],
          [6, 0, 4],
        ]),
        name: 'B1',
        beta: 0.3,
        offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] },
        releases: { i: ['ux'], j: ['ry', 'rz'] },
        plasticHinge: { i: { my: 100, mz: 120 }, j: { my: 200, mz: 240 } },
        segments: 2,
        groupIds: [group.id],
      },
      {
        ...frame(3, [
          [6, 0, 4],
          [6, 0, 0],
        ]),
        name: 'C2',
      },
    ],
    supports: [support],
    groups: [group],
    patterns,
    links: [
      {
        id: 23,
        name: '梁-柱连接',
        // 两端分别落在构件 2 与构件 3 的端点 → 复制 {2,3} 时两端都命中。
        positions: [
          [6, 0, 4],
          [6, 0, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
        groupIds: [group.id],
      },
    ],
  }
}

/** 面构件文档：四角面（可镜像并保持两个对角锚点）。 */
function surfaceDocument(): ProjectDocument {
  return {
    ...baseDocument(),
    nextId: 30,
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: SLAB.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [4, 3, 0],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 3, 0],
          [0, 3, 0],
        ],
      },
    ],
    surfaceSections: [SLAB],
  }
}

/** 面构件文档：三角面（反转角点后原 j 端不再是端点）。 */
function triangleDocument(): ProjectDocument {
  const document = surfaceDocument()
  const support: Support = {
    id: 40,
    target: { kind: 'member-end', member: 1, end: 'j' },
    preset: 'pinned',
  }
  return {
    ...document,
    nextId: 50,
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: SLAB.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [0, 3, 0],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [0, 3, 0],
        ],
      },
    ],
    supports: [support],
    patterns: [
      {
        id: 41,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } },
          { kind: 'surface', member: 1, direction: 'global-Z', q: -2000 },
        ],
      },
    ],
  }
}

function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

const mirror = (command: MirrorCommand): MirrorCommand => command

const mirrorCounts = (overrides: Partial<MirrorCounts>): MirrorCounts => ({
  ...emptyCloneCounts(),
  asymmetricMembers: 0,
  ...overrides,
})

function pointsClose(
  actual: readonly (readonly number[])[] | undefined,
  expected: readonly (readonly number[])[],
  tolerance = 1e-9,
): boolean {
  if (actual === undefined || actual.length !== expected.length) return false
  return actual.every((point, index) => {
    const target = expected[index]
    return (
      target !== undefined &&
      point.length === 3 &&
      point.every(
        (value, axis) =>
          typeof value === 'number' && Math.abs(value - (target[axis] ?? Number.NaN)) <= tolerance,
      )
    )
  })
}

/* ─────────────────────────── 基本语义 / 手性 ─────────────────────────── */

test('mirror：新 id、原件不动、几何按平面 X=0 反射且 i/j 交换', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  const result = store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 }))

  // 关于 X=0 镜像时副本 j 端落到 (0,0,4)，与原件 i 端重合 → mergedNodes 1。
  assert.deepEqual(result.counts, mirrorCounts({ members: 1, mergedNodes: 1 }))
  assert.equal(store.commands.size, stepsBefore + 1, '一次镜像复制 = 一步撤销')
  assert.equal(store.commands.history().at(-1)?.label, '镜像复制 1 个构件')
  // 原件逐位不动。
  for (const member of before.members) {
    assert.deepEqual(store.get(member.id), member)
  }
  assert.deepEqual(store.snapshot().nextId, 11)
  // 原件 i=(0,0,4) / j=(6,0,4)；反射后 i/j 交换 → 副本 (0,0,4)–(-6,0,4) 读作 i→j。
  assert.ok(
    pointsClose(store.get(10)?.points, [
      [-6, 0, 4],
      [0, 0, 4],
    ]),
    `副本几何 = [R(j), R(i)]，实际 ${JSON.stringify(store.get(10)?.points)}`,
  )
  assert.equal(store.get(10)?.beta, undefined, 'beta 缺省仍是缺省（不被镜像塞值）')
})

test('mirror：frame 交换 i/j —— 释放 / 刚臂偏移 / 塑性铰换端、taper 桩号反序、beta 保持', () => {
  const store = StructModelStore.from(furnishedDocument())
  const source = store.get(2)
  assert.ok(source !== undefined)

  const result = store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false, addToGroups: false },
    }),
  )
  assert.equal(result.counts.members, 1)
  const copy = store.get(30)
  assert.ok(copy !== undefined)

  // beta 是"截面相对杆件的安装角"，镜像不改变它（非对称截面由 warning 说明）。
  assert.equal(copy.beta, 0.3)
  // 释放换端：原 i=[ux] → 副本 j=[ux]；原 j=[ry,rz] → 副本 i=[ry,rz]。
  assert.deepEqual(copy.releases, { i: ['ry', 'rz'], j: ['ux'] })
  // 刚臂偏移：先反射向量（x → −x），再换端（原 j → 副本 i）。
  // 原 offsets.i = [0.1,0,0] → 反射 [-0.1,0,0]；原 offsets.j = [0,0.2,0] → 反射 [0,0.2,0]。
  // 副本 i = 原 j 的反射 = [0,0.2,0]；副本 j = 原 i 的反射 = [-0.1,0,0]。
  assert.ok(pointsClose([copy.offsets?.i ?? []], [[0, 0.2, 0]]), JSON.stringify(copy.offsets))
  assert.ok(pointsClose([copy.offsets?.j ?? []], [[-0.1, 0, 0]]), JSON.stringify(copy.offsets))
  // 塑性铰同步换端。
  assert.deepEqual(copy.plasticHinge, { i: { my: 200, mz: 240 }, j: { my: 100, mz: 120 } })
  assert.equal(copy.segments, 2)
  assert.equal(copy.name, 'B1-副本')
  assert.equal(copy.groupIds, undefined, '默认不加入原编组')
})

test('mirror：变截面桩号反序（at′ = 1 − at，截面列表同步反序）', () => {
  const document = {
    ...baseDocument(),
    nextId: 30,
    members: [
      {
        ...frame(2, [
          [0, 0, 6],
          [4, 0, 6],
        ]),
        taper: {
          kind: 'linear' as const,
          stations: [
            { at: 0, sectionId: RECT.id },
            { at: 0.4, sectionId: CHANNEL.id },
            { at: 1, sectionId: RECT.id },
          ],
        },
      },
    ],
    frameSections: [RECT, CHANNEL],
  }
  const store = StructModelStore.from(document)
  store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false },
    }),
  )
  const copy = store.get(30)
  assert.ok(copy !== undefined)
  const stations = copy.taper?.stations ?? []
  assert.equal(stations.length, 3)
  assert.ok(Math.abs((stations[0]?.at ?? -1) - 0) <= 1e-12)
  assert.ok(Math.abs((stations[1]?.at ?? -1) - 0.6) <= 1e-12)
  assert.ok(Math.abs((stations[2]?.at ?? -1) - 1) <= 1e-12)
  assert.deepEqual(
    stations.map((station) => station.sectionId),
    [RECT.id, CHANNEL.id, RECT.id],
  )
})

test('mirror：面构件反转角点序，法向 = 原法向的镜像（Z=0 平面 → 法向翻向）', () => {
  const store = StructModelStore.from(surfaceDocument())
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [1] }, plane: Z0 }),
  )
  assert.equal(result.counts.members, 1)
  const copy = store.get(30)
  assert.ok(copy !== undefined)
  // 原角点 [c0,c1,c2,c3]；副本 = [c0, c3, c2, c1] 的镜像（以原 points[0] 的镜像为起点）。
  const expectedCorners = [
    [0, 0, 0],
    [0, 3, 0],
    [4, 3, 0],
    [4, 0, 0],
  ]
  const corners = copy.corners ?? []
  assert.equal(corners.length, 4)
  assert.ok(
    corners.every((point, index) => pointsClose([point], [expectedCorners[index] ?? []])),
    JSON.stringify(corners),
  )
  // 锚点口径：points[0] = corners[0]、points[last] = corners[2]。
  assert.ok(pointsClose(copy.points, [
    [0, 0, 0],
    [4, 3, 0],
  ]))
  // 法向：原 +Z（c0→c1 = +X、c1→c2 = +Y），副本 c0→c1 = +Y、c1→c2 = +X → −Z。
  const component = (point: readonly number[], axis: number): number => point[axis] ?? Number.NaN
  const c0 = corners[0] ?? [0, 0, 0]
  const c1 = corners[1] ?? [0, 0, 0]
  const c2 = corners[2] ?? [0, 0, 0]
  const edge1 = [component(c1, 0) - component(c0, 0), component(c1, 1) - component(c0, 1)]
  const edge2 = [component(c2, 0) - component(c1, 0), component(c2, 1) - component(c1, 1)]
  const normalZ = (edge1[0] ?? Number.NaN) * (edge2[1] ?? Number.NaN) -
    (edge1[1] ?? Number.NaN) * (edge2[0] ?? Number.NaN)
  assert.ok(normalZ < 0, `副本法向应是 −Z（镜像后），实际 z 分量 ${String(normalZ)}`)
})

test('mirror：三角面反转角点后，角点上的支座 / 节点荷载仍锚到同一个物理角点', () => {
  // v7 的支座 / 结点荷载锚 joint id。三角面镜像时角点序反转，但每个角点仍然
  // 有对应的新 joint，所以锚在 j 角点上的支座 / 荷载会跟着**同一个物理角点**
  // 复制过去（v6 的 member-end 锚点在反转后会"找不到 j 端"，v7 不再有这个问题）。
  const store = StructModelStore.from(triangleDocument())
  const before = store.snapshot()
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [1] }, plane: Z0 }),
  )
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.supports, 1, '角点上的支座复制到副本')
  assert.equal(result.counts.skippedSupports, 0)
  assert.equal(result.counts.loads, 2, '节点荷载与面荷载都复制（没有端部语义损失）')
  assert.equal(result.counts.skippedLoads, 0)
  assert.equal(result.counts.skipped, 0)
  // 原件支座 / 荷载不动：快照里新增的是副本条目，原条目前缀逐位相同。
  const originalLoads = before.patterns[0]?.loads ?? []
  assert.deepEqual(
    store.snapshot().patterns[0]?.loads.slice(0, originalLoads.length),
    originalLoads,
    '原荷载条目逐位不变（副本条目追加在后面）',
  )
  // v6 投影表达不了"支座锚在三角面的一个非对角角点"，会丢弃副本支座；
  // v7 文档里它确实存在（派生直接消费 v7）。
  assert.equal(store.documentV7().supports.length, 2)
})

/* ─────────────────────────── 拒绝 / warning ─────────────────────────── */

test('mirror：实体内镜像显式拒绝，文档 / 撤销栈都不动', () => {
  const document = {
    ...baseDocument(),
    members: [
      {
        id: 2,
        kind: 'solid' as const,
        materialId: C30.id,
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      },
    ],
  }
  const opened = StructModelStore.open(document, { mode: 'editable' })
  const store = opened.store
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  const message = errorMessage(() =>
    store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 })),
  )
  assert.match(message, /体块|solid/)
  assert.match(message, /Jacobian/)
  assert.deepEqual(store.snapshot(), before)
  assert.equal(store.commands.size, stepsBefore)
})

test('mirror：非双对称截面给 warning 并计数；双对称截面不报', () => {
  // channel（单轴对称）两根构件 → warning 一次、计数 2。
  const channelDocument = {
    ...baseDocument(),
    nextId: 30,
    members: [
      frame(1, [
        [0, 0, 0],
        [0, 0, 4],
      ], CHANNEL.id),
      frame(2, [
        [0, 0, 4],
        [6, 0, 4],
      ], CHANNEL.id),
    ],
    frameSections: [RECT, CHANNEL],
  }
  const store = StructModelStore.from(channelDocument)
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [1, 2] }, plane: X0, options: { copySupports: false, copyLoads: false } }),
  )
  assert.equal(result.counts.asymmetricMembers, 2)
  const warnings = result.warnings.join('\n')
  assert.match(warnings, /非双对称/)
  assert.match(warnings, /槽钢 C200/)
  assert.match(warnings, /新建一个镜像截面定义/)
  // warning 按截面去重：只出现一次截面名。
  assert.equal(warnings.split('槽钢 C200').length - 1, 1)

  // tee / 不等翼缘 h / 多边形 → warning；rect / 等翼缘 h 不报。
  const cases: readonly { section: FrameSectionDef; unsafe: boolean }[] = [
    { section: TEE, unsafe: true },
    { section: H_UNEQUAL, unsafe: true },
    { section: H_EQUAL, unsafe: false },
    { section: RECT, unsafe: false },
  ]
  for (const entry of cases) {
    const document = {
      ...baseDocument(),
      nextId: 30,
      members: [
        frame(2, [
          [0, 0, 4],
          [6, 0, 4],
        ], entry.section.id),
      ],
      frameSections: [entry.section],
    }
    const opened = StructModelStore.from(document)
    const outcome = opened.mirrorCopySelection(
      mirror({ targets: { memberIds: [2] }, plane: X0, options: { copySupports: false, copyLoads: false } }),
    )
    assert.equal(
      outcome.counts.asymmetricMembers,
      entry.unsafe ? 1 : 0,
      `截面 ${entry.section.name} 的 warning 计数`,
    )
  }
})

/* ─────────────────────── 附属对象 / 连接 / 编组 ─────────────────────── */

test('mirror：支座 / 节点荷载 / 强制位移端部换端，线 / 温度荷载原样复制', () => {
  const store = StructModelStore.from(furnishedDocument())
  // v6 快照在 v7 上是**投影**：同一坐标上的冻结锚点按"member id 最小、end 优先 i"
  // 规范化。逐字段比较原件要用投影后的视图（构造后第一次编辑前的原始输入与
  // 编辑后的投影可能不同，这是 v6 形状装不下 joint 身份造成的，不是本次编辑
  // 改了原件）。
  const before = StructModelStore.from(store.documentV7()).snapshot()
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [2] }, plane: X_FAR }),
  )
  const copyMemberId = 30
  assert.equal(result.counts.supports, 1)
  // 0 个连接（只复制构件 2，连接一端在构件 3），1 支座；荷载 4 条引用构件 2
  // （line / nodal / displacement / temperature）全部复制。
  assert.equal(result.counts.loads, 4)
  assert.equal(result.counts.skippedLoads, 0)

  const copySupport = store.snapshot().supports.find((candidate) => candidate.id !== 20)
  assert.ok(copySupport !== undefined)
  // 原支座锚在 i 端 → 镜像交换 i/j 后锚在副本 j 端（同一物理端点）。
  assert.deepEqual(copySupport.target, { kind: 'member-end', member: copyMemberId, end: 'j' })

  const copiedLoads = store
    .snapshot()
    .patterns.flatMap((pattern) => pattern.loads)
    .filter((load) => load.member === copyMemberId)
  assert.equal(copiedLoads.length, 4)
  const copiedNodal = copiedLoads.find((load) => load.kind === 'nodal')
  assert.ok(copiedNodal !== undefined && copiedNodal.kind === 'nodal')
  assert.equal(copiedNodal.end, 'j', '锚在 i 端的节点荷载换到副本 j 端')
  const copiedDisplacement = copiedLoads.find((load) => load.kind === 'displacement')
  assert.ok(copiedDisplacement !== undefined && copiedDisplacement.kind === 'displacement')
  assert.equal(copiedDisplacement.end, 'i', '锚在 j 端的强制位移换到副本 i 端')
  const copiedTemperature = copiedLoads.find((load) => load.kind === 'temperature')
  assert.ok(copiedTemperature !== undefined && copiedTemperature.kind === 'temperature')
  assert.equal(copiedTemperature.dtGradient, 5, '温度梯度原样复制（不静默改号）')
  // 原件不受影响。
  const originalSupport = store.snapshot().supports.find((candidate) => candidate.id === 20)
  assert.deepEqual(originalSupport, before.supports[0])
})

test('mirror：copySupports / copyLoads 关闭时只复制几何；addToGroups 时保留编组', () => {
  const bare = StructModelStore.from(furnishedDocument())
  const bareResult = bare.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false },
    }),
  )
  assert.equal(bareResult.counts.supports, 0)
  assert.equal(bareResult.counts.loads, 0)
  assert.equal(bare.get(30)?.groupIds, undefined)

  const grouped = StructModelStore.from(furnishedDocument())
  const groupedResult = grouped.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false, addToGroups: true },
    }),
  )
  assert.deepEqual(grouped.get(30)?.groupIds, [21])
  assert.equal(groupedResult.counts.groups, 1)
})

test('mirror：连接两端都在副本几何内才复制（端点按反射坐标重定位）', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2, 3], linkIds: [23] },
      plane: X0,
      options: { copySupports: false, copyLoads: false },
    }),
  )
  assert.equal(result.counts.links, 1)
  assert.equal(result.counts.skippedLinks, 0)
  const copyLink = (store.snapshot().links ?? []).find((link) => link.id !== 23)
  assert.ok(copyLink !== undefined)
  assert.equal(copyLink.positions.length, 2)
  assert.ok(
    pointsClose(copyLink.positions, [
      [-6, 0, 4],
      [-6, 0, 0],
    ]),
    JSON.stringify(copyLink.positions),
  )
})

/* ─────────────────────────── 撤销 / 预览 / 错误 ─────────────────────────── */

test('mirror：一条命令一步撤销（恢复 nextId 与全部附属对象），重做重放', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV7())
  const stepsBefore = store.commands.size
  store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X_FAR }))
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV7(), before, '撤销后 v7 文档逐字段回到镜像前（含 nextId / nextJointId）')
  assert.equal(store.commands.size, stepsBefore)
  assert.equal(store.redo(), true)
  assert.equal(store.documentV7().members.length, before.members.length + 1)
  // 新 id：构件 30 + 复制到副本 i 端的支座 31 → nextId 32。
  assert.equal(store.documentV7().nextId, before.nextId + 2)
})

test('mirror：预览与执行同源，不写文档、不占撤销步', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  const command = mirror({ targets: { memberIds: [2], linkIds: [23] }, plane: X_FAR })
  const preview = store.previewMirrorCopy(command)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(store.snapshot(), before)
  assert.deepEqual(preview.blocked, [])
  assert.equal(preview.counts.members, 1)
  assert.equal(preview.counts.supports, 1)
  assert.equal(preview.counts.loads, 4)
  assert.equal(preview.counts.skippedLinks, 1, '连接一端在未复制的构件 3 上')

  const applied = store.mirrorCopySelection(command)
  assert.deepEqual(applied.counts, preview.counts, '预览计数 = 实际计数')
  assert.deepEqual(applied.warnings, preview.warnings)
})

test('mirror：预览能报出"写入会被拒绝"的新引入 error', () => {
  // 源构件引用不存在的截面：该 error 已经存在（原件），镜像副本会再引入一个。
  const document = {
    ...baseDocument(),
    members: [frame(2, [
      [0, 0, 4],
      [6, 0, 4],
    ], 999)],
    frameSections: [RECT],
  }
  const opened = StructModelStore.open(document, { mode: 'editable' })
  const store = opened.store
  const preview = store.previewMirrorCopy(mirror({ targets: { memberIds: [2] }, plane: X0 }))
  assert.ok(preview.blocked.length > 0, '预览 blocked 应列出新引入的 error')
  const stepsBefore = store.commands.size
  const before = store.snapshot()
  assert.match(
    errorMessage(() => store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 }))),
    /镜像复制[\s\S]*被拒绝/,
  )
  assert.deepEqual(store.snapshot(), before)
  assert.equal(store.commands.size, stepsBefore)
})

test('mirror：平面 / 目标 / 连接错误都可操作，且不改文档', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  const zeroNormal = errorMessage(() =>
    store.mirrorCopySelection(
      mirror({ targets: { memberIds: [2] }, plane: { point: [0, 0, 0], normal: [0, 0, 0] } }),
    ),
  )
  assert.match(zeroNormal, /零向量/)
  assert.match(zeroNormal, /\[1,0,0\]/)

  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(
        mirror({
          targets: { memberIds: [2] },
          plane: { point: [0, 0, Number.NaN], normal: [1, 0, 0] },
        }),
      ),
    ),
    /point/,
  )
  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: { point: [0, 0, 0], normal: [1, 0, Number.POSITIVE_INFINITY] } as MirrorPlane })),
    ),
    /normal/,
  )
  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(
        mirror({ targets: { memberIds: [999] }, plane: X0 }),
      ),
    ),
    /镜像复制被拒绝[\s\S]*不存在的构件 999/,
  )
  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(
        mirror({ targets: { memberIds: [] }, plane: X0 }),
      ),
    ),
    /空数组/,
  )
  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(
        mirror({ targets: {}, plane: X0 }),
      ),
    ),
    /至少一个目标/,
  )
  assert.match(
    errorMessage(() =>
      store.mirrorCopySelection(
        mirror({ targets: { linkIds: [999] }, plane: X0 }),
      ),
    ),
    /不存在的连接/,
  )
  assert.equal(store.commands.size, stepsBefore, '全部拒绝都不占撤销步')
  assert.deepEqual(store.snapshot(), before)
})

test('mirror：非对象命令 / 缺 plane 给出可操作说明（镜像只是复制方式）', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size
  const notObject = errorMessage(() =>
    store.mirrorCopySelection(null as unknown as MirrorCommand),
  )
  assert.match(notObject, /镜像复制需要/)
  assert.match(notObject, /原件不动|不做原地镜像/)
  const missingPlane = errorMessage(() =>
    store.mirrorCopySelection({ targets: { memberIds: [2] } } as unknown as MirrorCommand),
  )
  assert.match(missingPlane, /plane/)
  assert.equal(store.commands.size, stepsBefore)
})

test('mirror：镜像平面上的构件与原件重合时给 warning（mergedNodes 计数）', () => {
  // 梁位于 Z=0 平面内 → 关于 Z=0 镜像后坐标不变（两份几何重叠）。
  const store = StructModelStore.from({
    ...baseDocument(),
    members: [
      frame(2, [
        [0, 0, 0],
        [6, 0, 0],
      ]),
    ],
  })
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [2] }, plane: Z0, options: { copySupports: false, copyLoads: false } }),
  )
  assert.equal(result.counts.mergedNodes, 2)
  assert.match(result.warnings.join('\n'), /镜像平面上的构件与原件重合/)
})

test('mirror：只选连接且没有构件在副本集合内 → 不占撤销步并说明', () => {
  const store = StructModelStore.from(furnishedDocument())
  const stepsBefore = store.commands.size
  const result = store.mirrorCopySelection(mirror({ targets: { linkIds: [23] }, plane: X0 }))
  assert.equal(result.counts.members, 0)
  assert.equal(result.counts.links, 0)
  assert.equal(result.counts.skippedLinks, 1)
  assert.equal(store.commands.size, stepsBefore)
  assert.match(result.warnings.join('\n'), /没有生成任何副本/)
})

test('mirror：标签与纯函数预览口径', () => {
  assert.equal(mirrorCommandLabel(mirrorCounts({ members: 2 })), '镜像复制 2 个构件')
  assert.equal(mirrorCommandLabel(mirrorCounts({ links: 1 })), '镜像复制 1 条连接')
  assert.equal(mirrorCommandLabel(mirrorCounts({})), '镜像复制')

  const document = baseDocument()
  const preview = previewMirrorCopy(document, {
    targets: { memberIds: [2] },
    plane: X0,
  })
  assert.equal(preview.counts.members, 1)
  assert.equal(preview.counts.asymmetricMembers, 0)
  assert.equal(document.members.length, 3, '纯函数预览不动传入的文档')
  assert.throws(
    () => previewMirrorCopy(document, { targets: { memberIds: [42] }, plane: X0 }),
    /不存在的构件 42/,
  )
})
