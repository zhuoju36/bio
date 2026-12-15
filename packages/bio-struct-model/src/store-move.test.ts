/**
 * 几何移动命令（P7.5）：`moveJoint` / `translateMembers`——v7 口径。
 *
 * P21 删除了 v6 编辑视图与 `snapshot()`：几何读 `member.joints` + `joints[].coords`
 * （经 `test-support.ts` 的 `pointsOf`），文档比较读 `documentV8()`。
 *
 * 锁住的决策点：
 *
 * - **结点 = 身份（joint id）**：移动一个结点要同时改所有引用它的对象（四根共享
 *   结点的构件端点、Link / 刚性连接端点），否则共享结点会裂成两个；
 * - 一条命令 = 一步撤销；撤销后 v7 文档逐字段回到调用前（含 joint id）；
 * - **整体平移 vs 子集平移**：省略 ids 才移动连接与无引用结点；给了 ids 只动
 *   构件几何（共享结点按 `detach` 拆开，未选中的引用留在原 joint）；
 * - 移动会新引入 error（零长度构件 / 刚性连接锚点悬空等）时整条拒绝，文档与
 *   撤销栈都不变；
 * - 结点不存在时错误必须可操作（列坐标 + 指向 struct.list_joints）。
 *
 * 迁移后的口径差异（v6 夹具中的重复身份在 v7 合并）：
 *  - v6 的 `isolatedNodes` 里与构件端点同坐标的那一条，迁移后就是同一个 joint，
 *    不再是独立实体；所以 (0,0,4) 上没有"额外的孤立结点"可计数；
 *  - `GeometryMoveCounts.isolatedNodes` 数的是**没有任何构件引用**的 joint。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  documentV8FromCoordinates, CONVENTIONS, FORMAT_VERSION_COORDINATE } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  DocumentRigidLink,
  Point3,
  FrameSection,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type { StructMember } from './model.ts'

import { StructModelStore } from './store.ts'
import { pointsOf, rectFrameSection, materialOf, solidSection } from './test-support.ts'
import type { TestDocument } from './test-support.ts'

const SECTION: FrameSection = rectFrameSection('sec-4', '梁 300×600', 'mat-5', 0.3, 0.6)
const C30 = materialOf({ id: 'mat-5', name: 'C30', kind: 'concrete', E: 3e10 })

const LINK: DocumentLink = {
  id: 6,
  positions: [
    [0, 0, 4],
    [0, 0, 4.001],
  ],
  stiffness: [0, 0, 1e6, 0, 0, 0],
}

/** 刚性连接两端都落在真实节点上（(0,0,4) 与 (6,0,4) 都是构件端点）。 */
const RIGID_LINK: DocumentRigidLink = {
  id: 7,
  positions: [
    [0, 0, 4],
    [6, 0, 4],
  ],
  dofs: 0b111,
}

/**
 * 四根构件共享节点 (0,0,4)：两根柱、一根 X 向梁、一根 Y 向梁。
 * 另有 Link / 刚性连接 / 一个与共享端点同坐标的 v6 孤立锚点 / 一个真正的孤立结点。
 * 同坐标的孤立锚点迁移后并入端点 joint（v7 同一坐标只有一个身份），
 * 所以 (0,0,4) 上仍然是同一个 joint，`(9,9,9)` 是唯一无引用结点。
 */
function baseDocumentV6(): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '几何移动',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [0, 6, 4],
        ],
      },
      {
        id: 4,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 4],
          [0, 0, 8],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [solidSection('sec-solid-1', '体块 C30', C30.id)],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    links: [LINK],
    rigidLinks: [RIGID_LINK],
    isolatedNodes: [
      [0, 0, 4],
      [9, 9, 9],
    ],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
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

/** v7 文档的独立副本（`documentV8()` 交出内部对象）。 */
function documentOf(store: StructModelStore): ReturnType<StructModelStore['documentV8']> {
  return structuredClone(store.documentV8())
}

/** 构件第 `index` 个控制点的坐标（`member.joints` → `joints[].coords`）。 */
function pointAt(store: StructModelStore, id: number, index: 0 | 1): readonly number[] {
  const point = pointsOf(store, id)[index]
  assert.ok(point !== undefined, `构件 #${id} 的第 ${index} 个控制点存在`)
  return point
}

/** Link 构件的两端坐标（v7 里 Link 是 `members` 中的 `kind: 'link'`）。 */
function linkPositions(
  store: StructModelStore,
  id: number,
): readonly (Point3 | undefined)[] | undefined {
  const member = store.membersV8().find((candidate) => candidate.id === id && candidate.kind === 'link')
  if (member === undefined) return undefined
  return member.joints.map((jointId) => store.getJoint(jointId)?.coords)
}

/** 刚性连接两端坐标（v7 存 `master` / `slave` joint id）。 */
function rigidLinkPositions(
  store: StructModelStore,
  id: number,
): readonly (Point3 | undefined)[] | undefined {
  const link = store.rigidLinksV8().find((candidate) => candidate.id === id)
  if (link === undefined) return undefined
  return [store.getJoint(link.master)?.coords, store.getJoint(link.slave)?.coords]
}

/** v7 的"孤立结点"：没有任何文档实体引用的 joint（按文档顺序）。 */
function isolatedCoords(store: StructModelStore): readonly Point3[] {
  return store
    .joints()
    .filter((joint) => store.jointReferences(joint.id).length === 0)
    .map((joint) => joint.coords)
}

/** v7 夹具：构造器直接产 joints，不再走打开迁移。 */
function baseDocument(): ProjectDocumentV8 {
  return documentV8FromCoordinates(baseDocumentV6()).document
}

test('moveJoint：四根共享节点的构件端点 + Link / 刚性连接一起平移，一步撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size

  const counts = store.moveJoint({ from: [0, 0, 4], delta: [0, 0, 1] })
  // v7 的 (0,0,4) 上只有构件引用（迁移把同坐标的 v6 孤立锚点并进端点 joint），
  // 所以 isolatedNodes 为 0；无引用结点 (9,9,9) 没被这个坐标命中。
  assert.deepEqual(counts, { members: 4, points: 4, links: 1, rigidLinks: 1, isolatedNodes: 0 })
  assert.equal(store.commands.size, stepsBefore + 1, '一次移动 = 一步撤销')

  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(pointAt(store, 2, 0), [0, 0, 5])
  assert.deepEqual(pointAt(store, 3, 0), [0, 0, 5])
  assert.deepEqual(pointAt(store, 4, 0), [0, 0, 5])
  // 只移动命中结点的那一端：Link 的另一端与另一根梁的远端不动。
  assert.deepEqual(linkPositions(store, 6), [
    [0, 0, 5],
    [0, 0, 4.001],
  ])
  assert.deepEqual(rigidLinkPositions(store, 7), [
    [0, 0, 5],
    [6, 0, 4],
  ])
  assert.deepEqual(isolatedCoords(store), [[9, 9, 9]], '无引用结点没有随这个坐标移动')

  assert.equal(store.undo(), true)
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 4])
  assert.deepEqual(linkPositions(store, 6), LINK.positions)
  assert.deepEqual(rigidLinkPositions(store, 7), RIGID_LINK.positions)
  assert.deepEqual(isolatedCoords(store), [[9, 9, 9]])

  assert.equal(store.redo(), true)
  assert.deepEqual(pointAt(store, 4, 0), [0, 0, 5], '重做复用同一条命令')
})

test('moveJoint：from 按 nodeKey 容差匹配（浮点尾差也算同一节点）', () => {
  const store = StructModelStore.from(baseDocument())
  const counts = store.moveJoint({ from: [0, 0, 4.0000001], delta: [-1, 0, 0] })
  assert.equal(counts.members, 4)
  assert.deepEqual(pointAt(store, 2, 0), [-1, 0, 4])
  assert.deepEqual(linkPositions(store, 6), [
    [-1, 0, 4],
    [0, 0, 4.001],
  ])
})

test('moveJoint：节点不存在 → 可操作错误（列出可用节点并指向 struct.list_joints）', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  const stepsBefore = store.commands.size

  const message = errorMessage(() => store.moveJoint({ from: [1, 2, 3], delta: [0, 0, 1] }))
  assert.match(message, /不存在/)
  assert.match(message, /可用节点坐标/)
  assert.match(message, /\(0, 0, 4\) m/)
  assert.match(message, /struct\.list_joints/)
  assert.equal(store.commands.size, stepsBefore, '失败的移动不占撤销步')
  assert.deepEqual(documentOf(store), before, '失败的移动不改文档')
})

test('moveJoint：移动后产生零长度构件 → 整条拒绝并回滚（文档与撤销栈不变）', () => {
  const light: TestDocument = {
    ...baseDocumentV6(),
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ],
  }
  // 去掉可选字段而不是留 `undefined`：文档比较不把"键存在且 undefined"当成没有。
  delete (light as { links?: unknown }).links
  delete (light as { rigidLinks?: unknown }).rigidLinks
  delete (light as { isolatedNodes?: unknown }).isolatedNodes
  const store = StructModelStore.from(documentV8FromCoordinates(light).document)
  const before = documentOf(store)
  const stepsBefore = store.commands.size

  const message = errorMessage(() => store.moveJoint({ from: [0, 0, 0], delta: [0, 0, 0] }))
  assert.equal(message, '', '零增量不是错误（无变化）')

  // 把 i 端移到 j 端：两个 joint 按容差合并 → 构件退化成零长度，整条拒绝。
  const moved = errorMessage(() => store.moveJoint({ from: [0, 0, 0], delta: [1, 0, 0] }))
  assert.match(moved, /被拒绝/)
  assert.match(moved, /member-degenerate|零长度/)
  assert.equal(store.commands.size, stepsBefore, '拒绝的移动不占撤销步')
  assert.deepEqual(documentOf(store), before, '拒绝的移动不改文档')
})

test('moveJoint：参数畸形（缺 from / delta 非有限数）显式报错，不写文档', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  assert.match(errorMessage(() => store.moveJoint({ delta: [0, 0, 1] } as never)), /from/)
  assert.match(
    errorMessage(() => store.moveJoint({ from: [0, 0, 4], delta: [Number.NaN, 0, 1] } as never)),
    /delta 必须是 3 个有限数/,
  )
  assert.deepEqual(documentOf(store), before)
})

test('translateMembers：省略 ids = 整体平移（构件 + Link + 刚性连接 + 无引用结点），一步撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size

  const counts = store.translateMembers({ delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 4, points: 8, links: 1, rigidLinks: 1, isolatedNodes: 1 })
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 1])
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(linkPositions(store, 6), [
    [0, 0, 5],
    [0, 0, 5.001],
  ])
  assert.deepEqual(rigidLinkPositions(store, 7), [
    [0, 0, 5],
    [6, 0, 5],
  ])
  assert.deepEqual(isolatedCoords(store), [[9, 9, 10]], '无引用结点随整体平移')

  assert.equal(store.undo(), true)
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 0])
  assert.deepEqual(linkPositions(store, 6), LINK.positions)
  assert.deepEqual(isolatedCoords(store), [[9, 9, 9]])
  assert.equal(store.redo(), true)
})

test('translateMembers：给定 ids 只平移这些构件，连接 / 刚性连接 / 既有无引用结点不动', () => {
  const store = StructModelStore.from(baseDocument())
  // 选 1 号柱：它的 j 端 (0,0,4) 还有 2/3/4 号构件的端点，共享结点按 detach 拆开，
  // 未选中的构件留在原 joint（不会替用户移动没选中的对象）。
  const counts = store.translateMembers({ ids: [1], delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 1, points: 2, links: 0, rigidLinks: 0, isolatedNodes: 0 })
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 1])
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(pointAt(store, 2, 0), [0, 0, 4], '未选中的构件不动')
  assert.deepEqual(linkPositions(store, 6), LINK.positions)
  assert.deepEqual(rigidLinkPositions(store, 7), RIGID_LINK.positions)
  // 被移动构件原来的 (0,0,0) joint 不回收：joint id 是持久身份，它变成无引用结点。
  assert.deepEqual(isolatedCoords(store), [
    [0, 0, 0],
    [9, 9, 9],
  ])
})

test('translateMembers：ids 为空 / 含未知构件 → 可操作错误；零增量不占撤销步', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  const stepsBefore = store.commands.size

  assert.match(errorMessage(() => store.translateMembers({ ids: [], delta: [0, 0, 1] })), /缺少|非空|省略/)
  assert.match(
    errorMessage(() => store.translateMembers({ ids: [2, 99], delta: [0, 0, 1] })),
    /不存在的构件 99/,
  )
  assert.deepEqual(store.translateMembers({ delta: [0, 0, 0] }), {
    members: 0,
    points: 0,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
  })
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(documentOf(store), before)
})

test('translateMembers：子集平移让刚性连接锚点悬空 → 整条拒绝（文档与撤销步不变）', () => {
  const store = StructModelStore.from(baseDocument())
  const before = documentOf(store)
  const stepsBefore = store.commands.size

  // 2 号梁的 j 端 (6,0,4) 只有它自己与刚性连接的 slave 引用；只平移梁、不动刚性
  // 连接时，joint 仍留在 (6,0,4)，但已经没有任何构件在那派生出结点——刚性连接
  // 的锚点悬空是**新引入的文档 error**，预检必须拦住。
  const rejected = errorMessage(() =>
    store.translateMembers({ ids: [2], delta: [0, 0, 1] }),
  )
  assert.match(rejected, /被拒绝/)
  assert.match(rejected, /rigid-link-anchor-missing|刚性连接/)
  assert.equal(store.commands.size, stepsBefore, '拒绝的平移不占撤销步')
  assert.deepEqual(documentOf(store), before)
})

test('translateMembers：体块的 8 个 joint 一起平移，不写出 v6 的 points 字段', () => {
  const solidDocument: TestDocument = {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '体块平移',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 6,
    members: [
      // v7 的体块几何只由 `joints` 表达（迁移自 v6 的 vertices）。
      {
        id: 1,
        kind: 'solid',
        sectionId: 'sec-solid-1',
        vertices: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0],
          [0, 0, 1],
          [1, 0, 1],
          [1, 1, 1],
          [0, 1, 1],
        ],
      } as unknown as StructMember,
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [solidSection('sec-solid-1', '体块 C30', C30.id)],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  const store = StructModelStore.from(
    documentV8FromCoordinates(solidDocument as unknown as TestDocument).document,
  )
  const counts = store.translateMembers({ delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 1, points: 8, links: 0, rigidLinks: 0, isolatedNodes: 0 })
  const member = store.memberV8(1)
  assert.ok(member !== undefined)
  assert.equal(Object.hasOwn(member, 'points'), false, 'v7 不写 v6 的 points 字段')
  assert.equal(member.joints.length, 8, '体块 8 个 joint 引用不变')
  const coords = pointsOf(store, 1)
  assert.deepEqual(coords[0], [0, 0, 1])
  assert.deepEqual(coords[7], [0, 1, 2])
})
