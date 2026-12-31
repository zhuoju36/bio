/**
 * 镜像复制（P7.11）：`mirrorCopySelection` / `previewMirrorCopy`（v7 joints 原生）。
 *
 * 锁住的决策点（设计文档 §10、ADR-0050）：
 *
 * - 反射只作用于**副本**：原件逐位不动，新 id 走文档级 `nextId`（副本 joint 走
 *   `nextJointId`）；
 * - `frame` 交换 i/j：`joints` 反序、`releases` / `offsets` / `plasticHinge` 换端、
 *   `taper` 桩号反序、`beta` 保持；刚臂偏移先反射向量再换端；
 * - `surface` 反转角点序（以原 `joints[0]` 的镜像为起点）；v7 的支座 / 结点荷载
 *   锚 joint id，所以三角面的每个角点都能跟着**同一个物理角点**复制；
 * - `solid` 显式拒绝（Jacobian 变负），文档与撤销栈都不动；
 * - 非双对称截面（channel / tee / angle / zed / polygon / 不等翼缘 h）给 warning
 *   并在 `counts.asymmetricMembers` 计数；双对称截面（rect / circle / ring / box /
 *   等翼缘 h）不报；
 * - 支座 / 荷载 / 编组选项与 clone 一致；连接两端都在副本几何内才复制；
 * - 一条命令 = 一步撤销；失败整条回滚；预览与执行同源。
 *
 * P21 删除了 v6 编辑视图与 `snapshot()`：断言读 `documentV8()` / `memberV8()`，
 * 几何坐标经 `test-support.ts` 的 `pointsOf()` 由 `member.joints` + `joints[].coords`
 * 还原。夹具仍用坐标描述几何（可读性最好），打开时由迁移一次落成 joints。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION_COORDINATE,
  documentV8FromCoordinates,
  localAxesResiduals,
} from '@building-in-one/bio-struct-analysis'
import type {
  FrameSection,
  Group,
  LoadPattern,
  LocalAxes,
  ProjectDocumentV8,
  Support,
} from '@building-in-one/bio-struct-analysis'

import {
  StructModelStore,
  emptyCloneCounts,
  mirrorCommandLabel,
  previewMirrorCopy,
} from './store.ts'
import type { MirrorCommand, MirrorCounts, MirrorPlane } from './store.ts'
import { jointIdAtMemberEnd, pointsOf, rectSurfaceSection, rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const RECT: FrameSection = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
/** v8 只能用 parts 表达截面：带 offset 的 part = 单轴不对称（镜像后形状不同）。 */
const CHANNEL: FrameSection = {
  id: 'sec-7',
  name: '偏置矩形 300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-5',
      shape: 'rect',
      width: 0.3,
      height: 0.6,
      offset: [0.15, 0],
    },
  ],
}
const H_EQUAL: FrameSection = {
  id: 'sec-8',
  name: 'H 400×200',
  family: 'frame',
  kind: 'uniform',
  parts: [
    {
      id: 'part-1',
      role: 'concrete',
      materialId: 'mat-5',
      shape: 'I',
      height: 0.4,
      flangeWidth: 0.2,
      webThickness: 0.008,
      flangeThickness: 0.013,
      bottomFlangeWidth: 0.2,
      bottomFlangeThickness: 0.013,
    },
  ],
}
const TEE: FrameSection = CHANNEL
const H_UNEQUAL: FrameSection = CHANNEL
const C30 = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10, alphaT: 1.2e-5 })
const SLAB = rectSurfaceSection('sec-6', '板 120', 'mat-5', 0.12)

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
): TestDocument['members'][number] {
  return { id, kind: 'frame', sectionId, points }
}

/** v6 坐标形状夹具（构造输入；产品路径不产生它）。 */
function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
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
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
  }
}

/** v7 文档（构造核心把坐标落成 joints）。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

/** 带手性字段 / 支座 / 荷载 / 编组的构件（梁 #2 上有全部端部信息）。 */
function furnishedDocument(): ProjectDocumentV8 {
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
  return documentV8FromCoordinates({
    ...baseDocumentV6(),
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
        releases: { i: ['du'], j: ['rv', 'rw'] },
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
  }).document
}

/** 绕全局 z 轴转 90° 的右手单位基（精确 0 / ±1，数值断言没有浮点尾巴）。 */
const CSYS_90: LocalAxes = { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] }

/** 给每个结点挂同一套局部坐标系（验证 csys 随结点一起镜像）。 */
function withCsys(document: ProjectDocumentV8, csys: LocalAxes): ProjectDocumentV8 {
  return {
    ...document,
    joints: document.joints.map((joint) => ({ ...joint, csys })),
  }
}

/** 面构件文档：四角面（可镜像并保持两个对角锚点）。 */
function surfaceDocumentV6(): TestDocument {
  return {
    ...baseDocumentV6(),
    nextId: 30,
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: SLAB.id,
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
    solidSections: [],
    cableSections: [],
  }
}

/** 面构件文档（v7）。 */
function surfaceDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(surfaceDocumentV6()).document
}

/** 面构件文档：三角面（反转角点后原 j 端不再是端点）。 */
function triangleDocument(): ProjectDocumentV8 {
  const document = surfaceDocumentV6()
  const support: Support = {
    id: 40,
    target: { kind: 'member-end', member: 1, end: 'j' },
    preset: 'pinned',
  }
  return documentV8FromCoordinates({
    ...document,
    nextId: 50,
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: SLAB.id,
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
  }).document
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
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  const result = store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 }))

  // 关于 X=0 镜像时副本 j 端落到 (0,0,4)，与原件 i 端重合 → mergedNodes 1。
  assert.deepEqual(result.counts, mirrorCounts({ members: 1, mergedNodes: 1 }))
  assert.equal(store.commands.size, stepsBefore + 1, '一次镜像复制 = 一步撤销')
  assert.equal(store.commands.history().at(-1)?.label, '镜像复制 1 个构件')
  // 原件逐位不动。
  for (const member of before.members) {
    assert.deepEqual(store.memberV8(member.id), member)
  }
  assert.deepEqual(store.documentV8().nextId, 11)
  // 原件 i=(0,0,4) / j=(6,0,4)；反射后 i/j 交换 → 副本 (0,0,4)–(-6,0,4) 读作 i→j。
  const copyPoints = pointsOf(store, 10)
  assert.ok(
    pointsClose(copyPoints, [
      [-6, 0, 4],
      [0, 0, 4],
    ]),
    `副本几何 = [R(j), R(i)]，实际 ${JSON.stringify(copyPoints)}`,
  )
  assert.equal(store.memberV8(10)?.beta, undefined, 'beta 缺省仍是缺省（不被镜像塞值）')
})

test('mirror：frame 交换 i/j —— 释放 / 刚臂偏移 / 塑性铰换端、taper 桩号反序、beta 保持', () => {
  const store = StructModelStore.from(furnishedDocument())
  const source = store.memberV8(2)
  assert.ok(source !== undefined)

  const result = store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false, addToGroups: false },
    }),
  )
  assert.equal(result.counts.members, 1)
  const copy = store.memberV8(30)
  assert.ok(copy !== undefined)

  // beta 是"截面相对杆件的安装角"，镜像不改变它（非对称截面由 warning 说明）。
  assert.equal(copy.beta, 0.3)
  // 释放换端：原 i=[ux] → 副本 j=[ux]；原 j=[ry,rz] → 副本 i=[ry,rz]。
  assert.deepEqual(copy.releases, { i: ['rv', 'rw'], j: ['du'] })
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
  const document = documentV8FromCoordinates({
    ...baseDocumentV6(),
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
  }).document
  const store = StructModelStore.from(document)
  store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false },
    }),
  )
  const copy = store.memberV8(30)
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
  const copy = store.memberV8(30)
  assert.ok(copy !== undefined)
  // 原角点 [c0,c1,c2,c3]；副本 = [c0, c3, c2, c1] 的镜像（以原 joints[0] 的镜像为起点）。
  const expectedCorners = [
    [0, 0, 0],
    [0, 3, 0],
    [4, 3, 0],
    [4, 0, 0],
  ]
  // v7 的面几何就是角点顺序（`member.joints`），没有 v6 的 points 锚点投影。
  const corners = pointsOf(store, copy.id)
  assert.equal(corners.length, 4)
  assert.ok(
    corners.every((point, index) => pointsClose([point], [expectedCorners[index] ?? []])),
    JSON.stringify(corners),
  )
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
  const before = structuredClone(store.documentV8())
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [1] }, plane: Z0 }),
  )
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.supports, 1, '角点上的支座复制到副本')
  assert.equal(result.counts.skippedSupports, 0)
  assert.equal(result.counts.loads, 2, '节点荷载与面荷载都复制（没有端部语义损失）')
  assert.equal(result.counts.skippedLoads, 0)
  assert.equal(result.counts.skipped, 0)
  // 原件支座 / 荷载不动：文档里新增的是副本条目，原条目前缀逐位相同。
  const originalLoads = before.patterns[0]?.loads ?? []
  assert.deepEqual(
    store.documentV8().patterns[0]?.loads.slice(0, originalLoads.length),
    originalLoads,
    '原荷载条目逐位不变（副本条目追加在后面）',
  )
  // 副本支座锚在**同一个物理角点**上（原 j 角点 = 三角面的 joints[2]）。
  const originalCorner = store.memberV8(1)?.joints[2]
  const supported = store.joints().filter((joint) => joint.support !== undefined)
  assert.equal(supported.length, 2, '原件 + 副本各一个带支座的结点')
  const copySupportJoint = supported.find((joint) => joint.id !== originalCorner)
  assert.ok(copySupportJoint !== undefined)
  assert.equal(
    copySupportJoint.id,
    store.memberV8(50)?.joints[1],
    'v7 没有"反转后找不到 j 端"的问题：副本支座跟着被镜像的那个角点',
  )
  assert.deepEqual(copySupportJoint.support, { preset: 'pinned' })
})

test('mirror：csys 三行反射后取反 z 行恢复右手性（det=+1），并显式 warning', () => {
  const store = StructModelStore.from(withCsys(furnishedDocument(), CSYS_90))
  const originalJointId = jointIdAtMemberEnd(store, 2, 'i')
  const result = store.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X_FAR,
      options: { copyLoads: false },
    }),
  )
  const copyJoint = store
    .joints()
    .find((joint) => joint.support !== undefined && joint.id !== originalJointId)
  assert.ok(copyJoint !== undefined, '副本结点带着支座（支座随结点走）')
  // 平面 x = −10 的法向是 +x：三行逐行反射 (x → −x)，再把 z 行取反恢复右手性。
  // x=(0,1,0) 不动；y=(−1,0,0) → (1,0,0)；z=(0,0,1) → 反射后取反 = (0,0,−1)。
  assert.deepEqual(copyJoint.csys, { x: [0, 1, 0], y: [1, 0, 0], z: [0, 0, -1] })
  const residuals = localAxesResiduals(copyJoint.csys!)
  assert.ok(
    Math.abs(residuals.determinant - 1) <= 1e-9,
    `镜像副本的轴基必须是右手基 det=+1（实际 ${String(residuals.determinant)}）`,
  )
  // 原件轴基逐位不动。
  assert.deepEqual(store.getJoint(originalJointId)?.csys, CSYS_90)
  // 局部 z 的符号与原件相反是**必须说出来**的：不静默假装镜像后局部方向也对。
  assert.match(result.warnings.join('\n'), /局部 z 分量符号与原件相反/)
  assert.equal(result.counts.supports, 1)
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
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size
  const message = errorMessage(() =>
    store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 })),
  )
  assert.match(message, /体块|solid/)
  assert.match(message, /Jacobian/)
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, stepsBefore)
})

test('mirror：非双对称截面给 warning 并计数；双对称截面不报', () => {
  // 偏置 part（单轴对称）两根构件 → warning 一次、计数 2。
  const channelDocument = documentV8FromCoordinates({
    ...baseDocumentV6(),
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
  }).document
  const store = StructModelStore.from(channelDocument)
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [1, 2] }, plane: X0, options: { copySupports: false, copyLoads: false } }),
  )
  assert.equal(result.counts.asymmetricMembers, 2)
  const warnings = result.warnings.join('\n')
  assert.match(warnings, /非双对称/)
  assert.match(warnings, /偏置矩形 300×600/)
  assert.match(warnings, /新建一个镜像截面定义/)
  // warning 按截面去重：只出现一次截面名。
  assert.equal(warnings.split('偏置矩形 300×600').length - 1, 1)

  // 偏置 part → warning；rect / 等翼缘 H 不报。
  const cases: readonly { section: FrameSection; unsafe: boolean }[] = [
    { section: TEE, unsafe: true },
    { section: H_UNEQUAL, unsafe: true },
    { section: H_EQUAL, unsafe: false },
    { section: RECT, unsafe: false },
  ]
  for (const entry of cases) {
    const document = documentV8FromCoordinates({
      ...baseDocumentV6(),
      nextId: 30,
      members: [
        frame(2, [
          [0, 0, 4],
          [6, 0, 4],
        ], entry.section.id),
      ],
      frameSections: [entry.section],
    }).document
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

test('mirror：支座 / 节点荷载 / 强制位移随物理端点换端，线 / 温度荷载原样复制', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV8())
  const result = store.mirrorCopySelection(
    mirror({ targets: { memberIds: [2] }, plane: X_FAR }),
  )
  const copyMemberId = 30
  assert.equal(result.counts.supports, 1)
  // 0 个连接（只复制构件 2，连接一端在构件 3），1 支座；荷载 4 条引用构件 2
  // （line / nodal / displacement / temperature）全部复制。
  assert.equal(result.counts.loads, 4)
  assert.equal(result.counts.skippedLoads, 0)

  const originalSupportJoint = jointIdAtMemberEnd(store, 2, 'i')
  const copySupportJoint = store
    .joints()
    .find((joint) => joint.support !== undefined && joint.id !== originalSupportJoint)
  assert.ok(copySupportJoint !== undefined)
  // 原支座在 i 端 → 镜像交换 i/j 后落在副本 j 端（同一物理端点）。
  assert.equal(
    copySupportJoint.id,
    jointIdAtMemberEnd(store, copyMemberId, 'j'),
    '副本支座在副本 j 端（= 原件 i 端的反射）',
  )
  assert.deepEqual(copySupportJoint.support, { preset: 'pinned' }, '支座力学分量原样复制')

  const copyJoints = new Set(store.memberV8(copyMemberId)?.joints ?? [])
  const copiedLoads = store
    .documentV8()
    .patterns.flatMap((pattern) => pattern.loads)
    .filter(
      (load) =>
        ('member' in load && load.member === copyMemberId) ||
        ('joint' in load && copyJoints.has(load.joint)),
    )
  assert.equal(copiedLoads.length, 4)
  const copiedNodal = copiedLoads.find((load) => load.kind === 'nodal')
  assert.ok(copiedNodal !== undefined && copiedNodal.kind === 'nodal')
  assert.equal(
    copiedNodal.joint,
    jointIdAtMemberEnd(store, copyMemberId, 'j'),
    '锚在 i 端的节点荷载换到副本 j 端',
  )
  const copiedDisplacement = copiedLoads.find((load) => load.kind === 'displacement')
  assert.ok(copiedDisplacement !== undefined && copiedDisplacement.kind === 'displacement')
  assert.equal(
    copiedDisplacement.joint,
    jointIdAtMemberEnd(store, copyMemberId, 'i'),
    '锚在 j 端的强制位移换到副本 i 端',
  )
  const copiedTemperature = copiedLoads.find((load) => load.kind === 'temperature')
  assert.ok(copiedTemperature !== undefined && copiedTemperature.kind === 'temperature')
  assert.equal(copiedTemperature.dtGradient, 5, '温度梯度原样复制（不静默改号）')
  // 原件不受影响。
  assert.deepEqual(
    store.getJoint(originalSupportJoint)?.support,
    before.joints.find((joint) => joint.id === originalSupportJoint)?.support,
  )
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
  assert.equal(bare.memberV8(30)?.groupIds, undefined)

  const grouped = StructModelStore.from(furnishedDocument())
  const groupedResult = grouped.mirrorCopySelection(
    mirror({
      targets: { memberIds: [2] },
      plane: X0,
      options: { copySupports: false, copyLoads: false, addToGroups: true },
    }),
  )
  assert.deepEqual(grouped.memberV8(30)?.groupIds, [21])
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
  // v7 里连接是 `members` 中 `kind: 'link'` 的条目。
  const copyLink = store
    .documentV8()
    .members.find((member) => member.kind === 'link' && member.id !== 23)
  assert.ok(copyLink !== undefined)
  const copyLinkPoints = pointsOf(store, copyLink.id)
  assert.equal(copyLinkPoints.length, 2)
  assert.ok(
    pointsClose(copyLinkPoints, [
      [-6, 0, 4],
      [-6, 0, 0],
    ]),
    JSON.stringify(copyLinkPoints),
  )
})

/* ─────────────────────────── 撤销 / 预览 / 错误 ─────────────────────────── */

test('mirror：一条命令一步撤销（恢复 nextId 与全部附属对象），重做重放', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size
  store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X_FAR }))
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), before, '撤销后 v7 文档逐字段回到镜像前（含 nextId / nextJointId）')
  assert.equal(store.commands.size, stepsBefore)
  assert.equal(store.redo(), true)
  assert.equal(store.documentV8().members.length, before.members.length + 1)
  // 新 id：只有构件 30 —— 支座是副本结点的属性，不再单独发号（ADR-0057）。
  assert.equal(store.documentV8().nextId, before.nextId + 1)
})

test('mirror：预览与执行同源，不写文档、不占撤销步', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size
  const command = mirror({ targets: { memberIds: [2], linkIds: [23] }, plane: X_FAR })
  const preview = store.previewMirrorCopy(command)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(store.documentV8(), before)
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
  const document = documentV8FromCoordinates({
    ...baseDocumentV6(),
    members: [frame(2, [
      [0, 0, 4],
      [6, 0, 4],
    ], 'sec-999')],
    frameSections: [RECT],
  }).document
  const opened = StructModelStore.open(document, { mode: 'editable' })
  const store = opened.store
  const preview = store.previewMirrorCopy(mirror({ targets: { memberIds: [2] }, plane: X0 }))
  assert.ok(preview.blocked.length > 0, '预览 blocked 应列出新引入的 error')
  const stepsBefore = store.commands.size
  const before = structuredClone(store.documentV8())
  assert.match(
    errorMessage(() => store.mirrorCopySelection(mirror({ targets: { memberIds: [2] }, plane: X0 }))),
    /镜像复制[\s\S]*被拒绝/,
  )
  assert.deepEqual(store.documentV8(), before)
  assert.equal(store.commands.size, stepsBefore)
})

test('mirror：平面 / 目标 / 连接错误都可操作，且不改文档', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV8())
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
  assert.deepEqual(store.documentV8(), before)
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
  const store = StructModelStore.from(
    documentV8FromCoordinates({
      ...baseDocumentV6(),
      members: [
        frame(2, [
          [0, 0, 0],
          [6, 0, 0],
        ]),
      ],
    }).document,
  )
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

  // 纯函数口径：v7 文档可以直接交给预览（`documentV8()` 是唯一文档出口）。
  const document = StructModelStore.from(baseDocument()).documentV8()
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
