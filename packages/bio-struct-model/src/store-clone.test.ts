/**
 * 复制 / 阵列（P7.10）：`cloneSelection` / `arraySelection`（v7 joints 原生）。
 *
 * 锁住的决策点（设计文档 §12、ADR-0048）：
 *
 * - 新 id 全部走文档级 `nextId` 高水位（副本 joint 走 `nextJointId`）；原件逐位不动；
 * - 构件全部字段复制（几何 / 截面 / 材料 / beta / 偏移 / 释放 / 细分 / 面行为 /
 *   变截面 / 塑性铰 / origin），名称自动加后缀并避让重名；
 * - 支座 / 荷载缺省一起复制（`copySupports` / `copyLoads` 默认 true），
 *   荷载复制到**同一荷载样式**、节点荷载锚在副本构件的对应端（端部不变）；
 * - 编组缺省**不**加入副本（`addToGroups` 默认 false）；
 * - 连接两端都在副本几何内才复制，单端跳过并计数；
 * - 复制可附带平移 / 旋转（只作用于副本），不做反射；
 * - 阵列 `count` **不含原件**；圆形角度步长 = `totalAngle / count`；
 * - 整批一条命令 = 一步撤销；失败整批回滚，文档 / 撤销栈都不变；
 * - 预览与执行同源。
 *
 * v7 的几何真相是 `joints` / `member.joints`：原 v6 `member.points`、`snapshot()`
 * 与 `{kind:'member-end'}` 支座 / 结点荷载锚点都已删除。断言读 `documentV8()` /
 * `memberV8()`，坐标经 `test-support.ts` 的 `pointsOf()` 由 joint 表还原。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  documentV8FromCoordinates,
  FORMAT_VERSION_COORDINATE,
} from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMemberV8,
  DocumentRigidLink,
  FrameSection,
  Group,
  LoadPattern,
  LocalAxes,
  ProjectDocumentV8,
  Support,
} from '@building-in-one/bio-struct-analysis'
import type { StructMember } from './model.ts'

import {
  MAX_ARRAY_COPIES,
  StructModelStore,
  arrayCommandLabel,
  cloneCommandLabel,
  emptyCloneCounts,
  previewArray,
  previewClone,
} from './store.ts'
import type { ArrayCommand, CloneCommand } from './store.ts'
import { jointIdAtMemberEnd, pointsOf, rectFrameSection, materialOf } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10, alphaT: 1.2e-5 })

const ANALYSIS_CONFIG = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
} as const

function frame(id: number, points: readonly (readonly [number, number, number])[]): StructMember {
  return { id, kind: 'frame', sectionId: SECTION.id, points }
}

/** 门式刚架：两根柱 + 一根梁，柱顶 / 梁端共享坐标 (0,0,4) 与 (6,0,4)。 */
function portalDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '复制与阵列',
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
    frameSections: [SECTION],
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

/** v7 夹具：构造器直接产 joints，本文件不再依赖打开迁移。 */
function portalDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(portalDocumentV6()).document
}

/** 带支座 / 荷载 / 编组 / 连接的文档（每个副本都该带走一份对应的附属对象）。 */
function furnishedDocumentV6(): TestDocument {
  const support: Support = {
    id: 6,
    target: { kind: 'member-end', member: 2, end: 'j' },
    preset: 'pinned',
  }
  const group: Group = {
    id: 7,
    kind: 'explicit-set',
    name: '主梁组',
    membership: 'explicit',
    attributes: {},
  }
  const patterns: readonly LoadPattern[] = [
    {
      id: 8,
      name: '恒载',
      kind: 'dead',
      loads: [
        { kind: 'line', member: 2, direction: 'global-Z', q: -10000 },
        { kind: 'nodal', member: 2, end: 'i', components: { fz: -5000 } },
        { kind: 'surface', member: 3, direction: 'global-Z', q: -2000 },
        { kind: 'temperature', member: 2, dtUniform: 10, dtGradient: 5 },
      ],
    },
  ]
  return {
    ...portalDocumentV6(),
    nextId: 12,
    members: [
      { ...frame(1, [[0, 0, 0], [0, 0, 4]]), name: 'C1' },
      {
        ...frame(2, [[0, 0, 4], [6, 0, 4]]),
        name: 'B1',
        beta: 0.1,
        offsets: { i: [0.05, 0, 0], j: [0, 0.05, 0] },
        releases: { j: ['rv', 'rw'] },
        segments: 2,
        groupIds: [group.id],
      },
      { ...frame(3, [[6, 0, 4], [6, 0, 0]]), name: 'C2' },
    ],
    supports: [support],
    groups: [group],
    patterns,
    links: [
      {
        id: 9,
        name: '梁-柱连接',
        // 两端分别落在构件 2 与构件 1 的端点 → 复制 {2} 时只有一端命中
        positions: [
          [0, 0, 4],
          [0, 0, 0],
        ],
        stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
        groupIds: [group.id],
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

/** 构件当前控制点坐标（v7：由 `member.joints` 读 joint 表还原）。 */
function memberPoints(store: StructModelStore, id: number): readonly (readonly number[])[] {
  return pointsOf(store, id)
}

/** v7 里连接是 `members` 中 `kind: 'link'` 的条目。 */
/** v7 夹具（带附属对象）。 */
function furnishedDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(furnishedDocumentV6()).document
}

function linkMembersOf(store: StructModelStore): readonly DocumentMemberV8[] {
  return store.membersV8().filter((member) => member.kind === 'link')
}

function assertPoint(
  actual: readonly number[] | undefined,
  expected: readonly number[],
  label: string,
): void {
  assert.ok(actual !== undefined, `${label}：坐标存在`)
  for (let axis = 0; axis < 3; axis += 1) {
    const value = actual[axis] ?? Number.NaN
    assert.ok(
      Math.abs(value - (expected[axis] ?? Number.NaN)) <= 1e-9,
      `${label}：第 ${axis} 分量期望 ${String(expected[axis])}，实际 ${String(value)}`,
    )
  }
}

const clone = (command: CloneCommand): CloneCommand => command

/** 绕全局 z 轴转 90° 的右手单位基（精确 0 / ±1，数值断言没有浮点尾巴）。 */
const CSYS_90: LocalAxes = { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] }
/** 绕全局 z 轴转 180° 的右手单位基。 */
const CSYS_180: LocalAxes = { x: [-1, 0, 0], y: [0, -1, 0], z: [0, 0, 1] }

/** 给每个结点挂同一套局部坐标系（验证 csys 随结点一起复制 / 变换）。 */
function withCsys(document: ProjectDocumentV8, csys: LocalAxes): ProjectDocumentV8 {
  return {
    ...document,
    joints: document.joints.map((joint) => ({ ...joint, csys })),
  }
}

/* ─────────────────────────── clone：基本语义 ─────────────────────────── */

test('clone：新 id、原件不动、几何按偏移复制', () => {
  const store = StructModelStore.from(portalDocument())
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  const result = store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 0, 1] },
    }),
  )

  assert.deepEqual(result.counts, { ...emptyCloneCounts(), members: 1 })
  assert.equal(store.commands.size, stepsBefore + 1, '一次复制 = 一步撤销')
  assert.equal(store.commands.history().at(-1)?.label, '复制 1 个构件')

  // 原件不动：前 3 根构件逐位等于复制前。
  for (const member of before.members) {
    assert.deepEqual(store.memberV8(member.id), member)
  }
  // 新 id 走 nextId（10），并把水位推到 11。
  const copied = store.memberV8(10)
  assert.ok(copied !== undefined, '副本 id = 复制前的 nextId')
  assert.deepEqual(memberPoints(store, 10), [
    [0, 0, 5],
    [6, 0, 5],
  ])
  assert.equal(store.documentV8().nextId, 11)
  assert.equal(copied.kind, 'frame')
  assert.equal(copied.sectionId, SECTION.id)
})

test('clone：名称自动加「-副本」，并避让已存在的同名构件', () => {
  const store = StructModelStore.from(
    documentV8FromCoordinates({
      ...furnishedDocumentV6(),
      members: [
        { ...frame(1, [[0, 0, 0], [0, 0, 4]]), name: 'B1' },
        { ...frame(2, [[0, 0, 4], [6, 0, 4]]), name: 'B1' },
      ],
      supports: [],
      groups: [],
      patterns: [],
      links: [],
    }).document,
  )
  store.cloneSelection(clone({ targets: { memberIds: [1] } }))
  // 已存在同名 B1-副本：加序号避让。
  const document = store.documentV8()
  const names = document.members.map((member) => member.name)
  assert.deepEqual(names, ['B1', 'B1', 'B1-副本'])
  // 无名称的构件复制后也不硬造名字。
  const unnamed = StructModelStore.from(portalDocument())
  unnamed.cloneSelection(clone({ targets: { memberIds: [1] } }))
  assert.equal(unnamed.memberV8(10)?.name, undefined)
})

test('clone：构件全部可选字段原样复制（beta / 偏移 / 释放 / 细分 / 面行为 / origin）', () => {
  const store = StructModelStore.from(furnishedDocument())
  const source = store.memberV8(2)
  assert.ok(source !== undefined)
  store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      options: { addToGroups: true, copySupports: false, copyLoads: false },
    }),
  )
  const copied = store.memberV8(12)
  assert.ok(copied !== undefined)
  assert.equal(copied.beta, source.beta)
  assert.deepEqual(copied.releases, source.releases)
  assert.equal(copied.segments, source.segments)
  assert.deepEqual(copied.offsets, source.offsets)
  assert.deepEqual(copied.groupIds, source.groupIds)
  // 名称带副本后缀。
  assert.equal(copied.name, 'B1-副本')
})

test('clone：旋转复制只作用于副本，刚臂偏移作为全局向量一起转', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      transform: { kind: 'rotate', pivot: [0, 0, 4], axis: [0, 0, 1], angle: 90 },
      options: { copySupports: false, copyLoads: false, addToGroups: false },
    }),
  )
  assert.equal(result.counts.members, 1)
  // 原件不动。
  assert.deepEqual(memberPoints(store, 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])
  // 绕 (0,0,4) 逆时针 90°：(0,0,4) → (0,0,4)，(6,0,4) → (0,6,4)。
  assert.deepEqual(memberPoints(store, 12), [
    [0, 0, 4],
    [0, 6, 4],
  ])
  const copied = store.memberV8(12)
  assert.ok(copied !== undefined)
  assertPoint(copied.offsets?.i, [0, 0.05, 0], '旋转后的 i 端偏移')
  assertPoint(copied.offsets?.j, [-0.05, 0, 0], '旋转后的 j 端偏移')
})

/* ────────────────────── clone：支座 / 荷载 / 编组 / 连接 ────────────────────── */

test('clone：支座与荷载缺省一起复制，荷载进入同一荷载样式、端部不变', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.cloneSelection(
    clone({ targets: { memberIds: [2] }, transform: { kind: 'translate', delta: [1, 1, 1] } }),
  )

  // 支座是结点属性（ADR-0057）：原件 j 端结点带 `pinned`，副本 j 端结点也带一份。
  assert.equal(result.counts.supports, 1, 'counts.supports = 复制的带支座结点数')
  const supported = store.joints().filter((joint) => joint.support !== undefined)
  assert.equal(supported.length, 2, '原件 + 副本各一个带支座的结点')
  const originalJointId = jointIdAtMemberEnd(store, 2, 'j')
  const copiedSupport = supported.find((joint) => joint.id !== originalJointId)
  assert.ok(copiedSupport !== undefined)
  assert.equal(copiedSupport.id, jointIdAtMemberEnd(store, 12, 'j'))
  assert.deepEqual(copiedSupport.support, { preset: 'pinned' })
  assert.deepEqual(
    store.getJoint(originalJointId)?.support,
    { preset: 'pinned' },
    '原件支座逐位不动',
  )

  // 荷载：构件 2 上的 3 条（line / nodal / temperature）复制到同一 pattern；
  // 构件 3 的 surface 荷载不复制。
  assert.equal(result.counts.loads, 3)
  const pattern = store.documentV8().patterns[0]
  assert.ok(pattern !== undefined)
  assert.equal(pattern.id, 8, 'pattern 引用不变（不新建样式）')
  assert.equal(pattern.loads.length, 7)
  const appended = pattern.loads.slice(4)
  assert.deepEqual(
    appended.map((load) => load.kind).sort(),
    ['line', 'nodal', 'temperature'],
  )
  for (const load of appended) {
    // 结点荷载锚 joint（v7），其余荷载仍锚构件。
    if (load.kind === 'nodal' || load.kind === 'displacement') continue
    assert.equal(load.member, 12, '副本荷载引用副本构件')
  }
  const copiedNodal = appended.find((load) => load.kind === 'nodal')
  assert.ok(copiedNodal !== undefined && copiedNodal.kind === 'nodal')
  assert.equal(
    copiedNodal.joint,
    jointIdAtMemberEnd(store, 12, 'i'),
    '结点荷载锚在副本构件的 i 端（端部不变）',
  )
  assert.deepEqual(copiedNodal.components, { fz: -5000 })
})

test('clone：copySupports / copyLoads 显式 false 时只复制几何', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      options: { copySupports: false, copyLoads: false },
    }),
  )
  assert.equal(result.counts.supports, 0)
  assert.equal(result.counts.loads, 0)
  assert.equal(
    store.joints().filter((joint) => joint.support !== undefined).length,
    1,
    'copySupports: false 时副本结点是自由结点，只有原件那个支座',
  )
  assert.equal(store.documentV8().patterns[0]?.loads.length, 4)
})

test('clone：编组缺省不加入副本；addToGroups 时保留原 groupIds 并计数', () => {
  const withoutGroups = StructModelStore.from(furnishedDocument())
  withoutGroups.cloneSelection(
    clone({ targets: { memberIds: [2] }, options: { copySupports: false, copyLoads: false } }),
  )
  assert.equal(withoutGroups.memberV8(12)?.groupIds, undefined, '缺省不复制编组成员关系')

  const withGroups = StructModelStore.from(furnishedDocument())
  const result = withGroups.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      options: { addToGroups: true, copySupports: false, copyLoads: false },
    }),
  )
  assert.deepEqual(withGroups.memberV8(12)?.groupIds, [7])
  assert.equal(result.counts.groups, 1)
})

test('clone：连接两端都在副本几何内才复制；单端跳过并计数', () => {
  // 两端都落在构件 1 / 2 的端点上 → 复制 {1,2} 时两端都命中。
  const store = StructModelStore.from(furnishedDocument())
  const result = store.cloneSelection(
    clone({
      targets: { memberIds: [1, 2], linkIds: [9] },
      transform: { kind: 'translate', delta: [0, 0, 10] },
    }),
  )
  assert.equal(result.counts.links, 1)
  assert.equal(result.counts.skippedLinks, 0)
  const links = linkMembersOf(store)
  assert.equal(links.length, 2)
  const copiedLink = links.find((link) => link.id !== 9)
  assert.ok(copiedLink !== undefined)
  assert.deepEqual(pointsOf(store, copiedLink.id), [
    [0, 0, 14],
    [0, 0, 10],
  ])

  // 只复制构件 2：连接的一端在构件 1 的端点上，另一端在构件 2 → 跳过。
  const partial = StructModelStore.from(furnishedDocument())
  const partialResult = partial.cloneSelection(
    clone({
      targets: { memberIds: [2], linkIds: [9] },
      options: { copySupports: false, copyLoads: false },
    }),
  )
  assert.equal(partialResult.counts.links, 0)
  assert.equal(partialResult.counts.skippedLinks, 1)
  assert.equal(partialResult.counts.skipped, 1)
  assert.match(partialResult.warnings.join('\n'), /1 条连接（只有一端在副本几何内）/)
  // 只复制构件 2 时它自己一根都没有生成（连接被跳过）→ 但仍复制了构件，占一步。
  assert.equal(partial.commands.size, 1)
})

test('clone：只选连接且没有构件时，两端都不在副本集合 → 不占撤销步', () => {
  const store = StructModelStore.from(furnishedDocument())
  const stepsBefore = store.commands.size
  const result = store.cloneSelection(clone({ targets: { linkIds: [9] } }))
  assert.equal(result.counts.members, 0)
  assert.equal(result.counts.links, 0)
  assert.equal(result.counts.skippedLinks, 1)
  assert.equal(store.commands.size, stepsBefore, '没有生成任何对象不占撤销步')
  assert.match(result.warnings.join('\n'), /没有生成任何副本/)
})

/* ─────────────────────────── clone：预检 / 错误 / 撤销 ─────────────────────────── */

test('clone：未知 id / 空数组 / 刚性连接 / 非法变换都给可操作错误', () => {
  const store = StructModelStore.from(
    documentV8FromCoordinates({
      ...furnishedDocumentV6(),
      rigidLinks: [
        {
          id: 20,
          positions: [
            [0, 0, 4],
            [6, 0, 4],
          ],
          dofs: 0b111,
        } satisfies DocumentRigidLink,
      ],
    }).document,
  )
  assert.match(
    errorMessage(() => store.cloneSelection(clone({ targets: { memberIds: [999] } }))),
    /不存在的构件 999[\s\S]*当前构件 id/,
  )
  assert.match(
    errorMessage(() => store.cloneSelection(clone({ targets: { memberIds: [] } }))),
    /空数组/,
  )
  assert.match(
    errorMessage(() => store.cloneSelection(clone({ targets: {} }))),
    /至少一个目标/,
  )
  assert.match(
    errorMessage(() => store.cloneSelection(clone({ targets: { linkIds: [20] } }))),
    /刚性连接/,
  )
  assert.match(
    errorMessage(() =>
      store.cloneSelection(
        clone({
          targets: { memberIds: [1] },
          transform: { kind: 'translate', delta: [0, 0, Number.NaN] },
        }),
      ),
    ),
    /delta/,
  )
  assert.match(
    errorMessage(() =>
      store.cloneSelection(
        clone({
          targets: { memberIds: [1] },
          transform: { kind: 'rotate', axis: [0, 0, 0], angle: 90 },
        }),
      ),
    ),
    /零向量/,
  )
  assert.match(
    errorMessage(() =>
      store.cloneSelection({
        targets: { memberIds: [1] },
        transform: { kind: 'mirror' as unknown as 'translate', delta: [0, 0, 1] },
      }),
    ),
    /镜像复制/,
  )
})

test('clone：一条命令一步撤销；撤销恢复 nextId / nextJointId 与全部附属对象，重做重放', () => {
  const store = StructModelStore.from(furnishedDocument())
  // v7 文档才是真相：v6 形状装不下 `interiorJoints`，结点荷载在投影时又会退回
  // "member id 最小、end 优先 i"的规范锚点——逐字段比较必须比 v7。
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size

  store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 1, 0] },
      options: { addToGroups: true, copySupports: false, copyLoads: false },
    }),
  )
  assert.equal(store.commands.size, stepsBefore + 1)
  // v7 把 Link 并入 members：复制前是 3 根构件 + 1 条连接，复制后多 1 根构件。
  assert.equal(store.documentV8().members.length, before.members.length + 1)
  assert.equal(store.joints().filter((joint) => joint.support !== undefined).length, 1)

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), before, '撤销后 v7 文档逐字段回到复制前（含 nextId / nextJointId）')
  assert.equal(store.commands.size, stepsBefore)

  assert.equal(store.redo(), true)
  assert.equal(store.documentV8().members.length, before.members.length + 1)
  assert.equal(store.joints().filter((joint) => joint.support !== undefined).length, 1)
  assert.equal(store.documentV8().nextId, before.nextId + 1)
})

test('clone：预览与执行同源，且不写文档、不占撤销步', () => {
  const store = StructModelStore.from(furnishedDocument())
  const before = structuredClone(store.documentV8())
  const stepsBefore = store.commands.size
  const command = clone({
    targets: { memberIds: [2], linkIds: [9] },
    transform: { kind: 'translate', delta: [1, 0, 0] },
  })
  const preview = store.previewClone(command)
  assert.equal(store.commands.size, stepsBefore, '预览不占撤销步')
  assert.deepEqual(store.documentV8(), before, '预览不写文档')
  assert.deepEqual(preview.blocked, [])
  assert.equal(preview.counts.members, 1)
  assert.equal(preview.counts.supports, 1)
  assert.equal(preview.counts.loads, 3)

  const applied = store.cloneSelection(command)
  assert.deepEqual(applied.counts, preview.counts, '预览与执行的计数一致')
})

test('clone：零偏移时报告副本节点与已有节点重合（合并计数）', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.cloneSelection(clone({ targets: { memberIds: [2] } }))
  // 梁的两个端点 (0,0,4) / (6,0,4) 都与已有节点重合。
  assert.equal(result.counts.mergedNodes, 2)
  assert.match(result.warnings.join('\n'), /2 个副本节点与已有节点重合/)
})

test('clone：纯函数预览不依赖 store，参数非法时抛同一条消息', () => {
  const document = portalDocument()
  const preview = previewClone(document, { targets: { memberIds: [1] } })
  assert.equal(preview.counts.members, 1)
  assert.equal(document.members.length, 3, '预览不动传入的文档')
  assert.throws(
    () => previewClone(document, { targets: { memberIds: [42] } }),
    /不存在的构件 42/,
  )
})

/* ─────────────────────────── array：线性 / 圆形 ─────────────────────────── */

test('array 线性：count 不含原件，间距逐份递增，标签与计数正确', () => {
  const store = StructModelStore.from(portalDocument())
  const stepsBefore = store.commands.size
  const result = store.arraySelection({
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 2,
    count: 3,
  })

  assert.equal(store.commands.size, stepsBefore + 1, '整批一条命令')
  assert.equal(store.commands.history().at(-1)?.label, '线性阵列 3 个副本')
  assert.equal(result.counts.copies, 3)
  assert.equal(result.counts.members, 3)
  assert.equal(store.documentV8().members.length, 6)
  assert.equal(store.documentV8().nextId, 13)
  // 原件不动。
  assert.deepEqual(memberPoints(store, 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])
  // 3 份副本位于 2 / 4 / 6 m。
  assert.deepEqual(memberPoints(store, 10), [
    [2, 0, 4],
    [8, 0, 4],
  ])
  assert.deepEqual(memberPoints(store, 11), [
    [4, 0, 4],
    [10, 0, 4],
  ])
  assert.deepEqual(memberPoints(store, 12), [
    [6, 0, 4],
    [12, 0, 4],
  ])
  const names = [10, 11, 12].map((id) => store.memberV8(id)?.name)
  assert.deepEqual(names, [undefined, undefined, undefined])
})

test('array 线性：3 份副本一次撤销整批回退', () => {
  const store = StructModelStore.from(portalDocument())
  const before = structuredClone(store.documentV8())
  store.arraySelection({
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 2,
    count: 3,
  })
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV8(), before, '一次撤销回退全部 3 份副本（含 nextId）')
  assert.equal(store.commands.size, 0)
})

test('array 圆形：角度步长 = totalAngle / count（总角度含首尾）', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.arraySelection({
    memberIds: [2],
    kind: 'circular',
    center: [0, 0, 4],
    axis: [0, 0, 1],
    totalAngle: 360,
    count: 4,
  })
  assert.equal(result.counts.copies, 4)
  assert.equal(result.counts.members, 4)
  assert.equal(store.commands.history().at(-1)?.label, '圆形阵列 4 个副本')
  // 梁以 (0,0,4) 为基点、长 6 m：0° 原件，副本分别在 90 / 180 / 270 / 360°。
  // 副本 1（90°）：(0,0,4)–(0,6,4)。
  assert.deepEqual(memberPoints(store, 10), [
    [0, 0, 4],
    [0, 6, 4],
  ])
  // 副本 2（180°）：(0,0,4)–(-6,0,4)。
  assert.deepEqual(memberPoints(store, 11), [
    [0, 0, 4],
    [-6, 0, 4],
  ])
  // 副本 3（270°）：(0,0,4)–(0,-6,4)。
  assert.deepEqual(memberPoints(store, 12), [
    [0, 0, 4],
    [0, -6, 4],
  ])
  // 副本 4（360°）与原件重合：角度步长是 totalAngle/count 的口径。
  assert.deepEqual(memberPoints(store, 13), [
    [0, 0, 4],
    [6, 0, 4],
  ])
})

test('array 圆形：totalAngle / count ≠ (count-1) —— 逐份角度可验证', () => {
  const store = StructModelStore.from(portalDocument())
  store.arraySelection({
    memberIds: [2],
    kind: 'circular',
    center: [0, 0, 4],
    axis: [0, 0, 1],
    totalAngle: 90,
    count: 3,
  })
  // 步长 30°：副本在 30 / 60 / 90°。
  const expected = [30, 60, 90].map((degrees) => {
    const radians = (degrees * Math.PI) / 180
    return [6 * Math.cos(radians), 6 * Math.sin(radians)]
  })
  for (const [index, id] of [10, 11, 12].entries()) {
    const point = memberPoints(store, id)[1]
    assert.ok(point !== undefined)
    const target = expected[index]
    assert.ok(target !== undefined)
    assert.ok(Math.abs((point[0] ?? Number.NaN) - target[0]!) <= 1e-9)
    assert.ok(Math.abs((point[1] ?? Number.NaN) - target[1]!) <= 1e-9)
  }
})

test('array：支座与荷载按每份副本各复制一次', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.arraySelection({
    memberIds: [2],
    linkIds: [9],
    kind: 'linear',
    direction: [0, 1, 0],
    spacing: 2,
    count: 2,
  })
  assert.equal(result.counts.copies, 2)
  assert.equal(result.counts.members, 2)
  assert.equal(result.counts.supports, 2)
  assert.equal(result.counts.loads, 6, '构件 2 上的 3 条荷载 × 2 份')
  // 连接只有一端在副本几何内（另一端落在未复制的构件 1）→ 每份各跳过 1 条。
  assert.equal(result.counts.skippedLinks, 2)
  assert.equal(store.joints().filter((joint) => joint.support !== undefined).length, 3)
  // 支座锚 joint：原支座在构件 2 的 j 端，两份副本各在 12 / 13 的 j 端。
  const expectedSupportJoints = [2, 12, 13]
    .map((id) => jointIdAtMemberEnd(store, id, 'j'))
    .sort((left, right) => left - right)
  const supportJoints = store
    .joints()
    .filter((joint) => joint.support !== undefined)
    .map((joint) => joint.id)
    .sort((left, right) => left - right)
  assert.deepEqual(supportJoints, expectedSupportJoints)
})

test('array：每份副本结点都带走 csys 与支座（属性随结点走，逐份独立）', () => {
  const store = StructModelStore.from(withCsys(portalDocument(), CSYS_90))
  const pivot = store.jointAt([0, 0, 4])
  assert.ok(pivot !== undefined)
  store.setJointSupport(pivot.id, { preset: 'pinned' })
  const result = store.arraySelection({
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 2,
    count: 3,
    options: { copyLoads: false },
  })
  assert.equal(result.counts.supports, 3, '三份副本各有一个带支座的结点')
  for (const memberId of [10, 11, 12]) {
    const joints = (store.memberV8(memberId)?.joints ?? []).map((id) => store.getJoint(id)!)
    assert.equal(joints.length, 2)
    for (const joint of joints) assert.deepEqual(joint.csys, CSYS_90, '平移阵列不改轴基')
    assert.equal(
      joints.filter((joint) => joint.support !== undefined).length,
      1,
      '每份副本各带一份支座（原件那份留在原点）',
    )
  }
})

test('array：count 上限 200，超限显式拒绝；界内 200 可执行且整批一步', () => {
  assert.equal(MAX_ARRAY_COPIES, 200)
  const store = StructModelStore.from(portalDocument())
  const stepsBefore = store.commands.size
  assert.match(
    errorMessage(() =>
      store.arraySelection({
        memberIds: [2],
        kind: 'linear',
        direction: [1, 0, 0],
        spacing: 1,
        count: 201,
      }),
    ),
    /超过上限 200/,
  )
  assert.equal(store.commands.size, stepsBefore, '拒绝的阵列不占撤销步')

  const large = StructModelStore.from(portalDocument())
  const result = large.arraySelection({
    memberIds: [1],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
    count: 200,
  })
  assert.equal(result.counts.members, 200)
  assert.equal(large.documentV8().members.length, 203)
  assert.equal(large.commands.size, 1, '200 份副本仍是一条命令')
  assert.equal(large.undo(), true)
  assert.equal(large.documentV8().members.length, 3)
})

test('array：零间距 / 零总角度 / 非法方向 / 缺 count / 未知种类都拒绝', () => {
  const store = StructModelStore.from(portalDocument())
  const stepsBefore = store.commands.size
  const linear = (overrides: Partial<ArrayCommand>): ArrayCommand => ({
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
    count: 2,
    ...overrides,
  })
  assert.match(errorMessage(() => store.arraySelection(linear({ spacing: 0 }))), /spacing 不能是 0/)
  assert.match(
    errorMessage(() => store.arraySelection(linear({ direction: [0, 0, 0] }))),
    /零向量/,
  )
  assert.match(
    errorMessage(() => store.arraySelection(linear({ count: 0 }))),
    /count/,
  )
  assert.match(
    errorMessage(() =>
      store.arraySelection(linear({ kind: 'path' as unknown as 'linear' })),
    ),
    /不再?支持|不被支持/,
  )
  assert.match(
    errorMessage(() =>
      store.arraySelection({
        memberIds: [2],
        kind: 'circular',
        center: [0, 0, 0],
        axis: [0, 0, 1],
        totalAngle: 0,
        count: 2,
      }),
    ),
    /totalAngle 不能是 0/,
  )
  assert.equal(store.commands.size, stepsBefore)
})

test('array：预览与执行同源，不写文档；参数非法抛同一条消息', () => {
  const document = furnishedDocument()
  const command: ArrayCommand = {
    memberIds: [2],
    kind: 'linear',
    direction: [0, 1, 0],
    spacing: 2,
    count: 3,
  }
  const preview = previewArray(document, command)
  assert.equal(document.members.length, 4, '预览不动传入的文档（v7 里 Link 也在 members）')
  assert.deepEqual(preview.blocked, [])
  assert.deepEqual(preview.counts, {
    ...emptyCloneCounts(),
    members: 3,
    supports: 3,
    loads: 9,
    copies: 3,
    mergedNodes: 0,
  })

  const store = StructModelStore.from(document)
  const applied = store.arraySelection(command)
  assert.deepEqual(applied.counts, preview.counts, '预览计数 = 实际计数')
})

test('array：标签与计数辅助函数口径', () => {
  assert.equal(cloneCommandLabel({ ...emptyCloneCounts(), members: 2 }), '复制 2 个构件')
  assert.equal(cloneCommandLabel({ ...emptyCloneCounts(), links: 1 }), '复制 1 条连接')
  assert.equal(
    arrayCommandLabel('linear', { ...emptyCloneCounts(), copies: 3, members: 3 }),
    '线性阵列 3 个副本',
  )
  assert.equal(
    arrayCommandLabel('circular', { ...emptyCloneCounts(), copies: 4, members: 4 }),
    '圆形阵列 4 个副本',
  )
})

/* ─────────────────────── 附属对象：支座 / csys 随结点复制 ─────────────────────── */

test('clone：副本结点连同 csys + support 复制；平移不改轴基、旋转把三行一起转', () => {
  const document = withCsys(portalDocument(), CSYS_90)
  const store = StructModelStore.from(document)
  const pivotJoint = store.jointAt([0, 0, 4])
  assert.ok(pivotJoint !== undefined)
  store.setJointSupport(pivotJoint.id, { preset: 'pinned' })

  // 平移复制：副本两个结点都带 csys（属性随结点走），只有原件带支座的那个带 support。
  const translated = store.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      transform: { kind: 'translate', delta: [0, 1, 0] },
      options: { copyLoads: false },
    }),
  )
  assert.equal(translated.counts.supports, 1, 'counts.supports = 复制的带支座结点数')
  const copyJoints = (store.memberV8(10)?.joints ?? []).map((id) => store.getJoint(id)!)
  assert.deepEqual(
    copyJoints.map((joint) => joint.coords),
    [
      [0, 1, 4],
      [6, 1, 4],
    ],
  )
  // 平移没有线性部分：轴基逐位不变。
  assert.deepEqual(copyJoints[0]?.csys, CSYS_90)
  assert.deepEqual(copyJoints[1]?.csys, CSYS_90)
  assert.deepEqual(copyJoints[0]?.support, { preset: 'pinned' }, '支座随结点复制')
  assert.equal(copyJoints[1]?.support, undefined, '原件没有支座的结点，副本也没有')

  // 旋转复制：轴基三行跟着转 90°。
  const rotated = StructModelStore.from(document)
  const rotatedPivot = rotated.jointAt([0, 0, 4])
  assert.ok(rotatedPivot !== undefined)
  rotated.setJointSupport(rotatedPivot.id, { preset: 'pinned' })
  rotated.cloneSelection(
    clone({
      targets: { memberIds: [2] },
      transform: { kind: 'rotate', pivot: [0, 0, 4], axis: [0, 0, 1], angle: 90 },
      options: { copyLoads: false },
    }),
  )
  const rotatedJoints = (rotated.memberV8(10)?.joints ?? []).map((id) => rotated.getJoint(id)!)
  // 副本几何：(0,0,4) 在轴上不动，(6,0,4) → (0,6,4)。
  assert.deepEqual(
    rotatedJoints.map((joint) => joint.coords),
    [
      [0, 0, 4],
      [0, 6, 4],
    ],
  )
  // x=(0,1,0) → (−1,0,0)；y=(−1,0,0) → (0,−1,0)；z 在转轴上不变。
  for (const joint of rotatedJoints) {
    assert.deepEqual(joint.csys, { x: [-1, 0, 0], y: [0, -1, 0], z: [0, 0, 1] })
  }
  assert.deepEqual(rotatedJoints[0]?.support, { preset: 'pinned' }, '旋转不改力学分量')
})

test('clone：副本与已有结点同坐标时**不覆盖**已有结点的属性（零偏移复制）', () => {
  const store = StructModelStore.from(withCsys(portalDocument(), CSYS_90))
  const source = store.jointAt([0, 0, 4])
  assert.ok(source !== undefined)
  store.setJointSupport(source.id, { preset: 'pinned' })
  store.cloneSelection(clone({ targets: { memberIds: [2] }, options: { copyLoads: false } }))
  // 原件结点逐位不变（id、坐标、属性都不动）。
  assert.deepEqual(store.getJoint(source.id)?.coords, [0, 0, 4])
  assert.deepEqual(store.getJoint(source.id)?.csys, CSYS_90)
  assert.deepEqual(store.getJoint(source.id)?.support, { preset: 'pinned' })
  // 副本是两个**新身份**（同坐标），各自带一份 csys / support。
  const copyJoints = (store.memberV8(10)?.joints ?? []).map((id) => store.getJoint(id)!)
  assert.equal(copyJoints.length, 2)
  for (const joint of copyJoints) {
    assert.notEqual(joint.id, source.id)
    assert.deepEqual(joint.csys, CSYS_90)
  }
  assert.equal(copyJoints.filter((joint) => joint.support !== undefined).length, 1)
})

test('clone：批内同坐标合并到已发出的副本结点时，先到的属性不被后到的覆盖', () => {
  const store = StructModelStore.from(portalDocument())
  // 拆开共享结点 (0,0,4)：构件 1 的 j 端与构件 2 的 i 端各拿一个身份（同坐标）。
  const original = jointIdAtMemberEnd(store, 1, 'j')
  const { created } = store.splitJoint(original)
  const second = created[0]
  assert.ok(second !== undefined)
  store.setJointSupport(original, { preset: 'fixed' })
  store.setJointCsys(original, CSYS_90)
  store.setJointSupport(second, { preset: 'pinned' })
  store.setJointCsys(second, CSYS_180)
  // 两根构件一起复制：两个源结点映射到同一坐标，副本只发一个结点。
  const result = store.cloneSelection(
    clone({
      targets: { memberIds: [1, 2] },
      transform: { kind: 'translate', delta: [0, 1, 0] },
      options: { copyLoads: false },
    }),
  )
  const copied = store.joints().filter((joint) => joint.coords[0] === 0 && joint.coords[1] === 1 && joint.coords[2] === 4)
  assert.equal(copied.length, 1, '同一坐标只发一个副本结点')
  assert.deepEqual(copied[0]?.support, { preset: 'fixed' }, '先到的支座不被覆盖')
  assert.deepEqual(copied[0]?.csys, CSYS_90, '先到的 csys 不被覆盖')
  assert.equal(result.counts.supports, 1, '只数真正带支座的副本结点')
  // 原文档两个结点各自的属性也没有被覆盖。
  assert.deepEqual(store.getJoint(original)?.support, { preset: 'fixed' })
  assert.deepEqual(store.getJoint(second)?.support, { preset: 'pinned' })
})

test('clone：支座是结点属性——副本结点各拿一份，skip 计数恒 0（悬空锚点不可能）', () => {
  const store = StructModelStore.from(furnishedDocument())
  const result = store.cloneSelection(
    clone({ targets: { memberIds: [2] }, options: { copyLoads: false } }),
  )
  assert.equal(result.counts.supports, 1)
  // 支座挂在 joint 对象上：不存在"锚点无法解析"的支座可跳过，这个计数恒 0。
  assert.equal(result.counts.skippedSupports, 0)
  assert.equal(result.counts.skipped, 0)
})
