/**
 * 几何移动命令（P7.5）：`moveJoint` / `translateMembers`。
 *
 * 锁住的决策点：
 *
 * - **节点 = 坐标簇**：移动一个坐标要同时改所有引用它的对象（四根共享节点的
 *   构件端点、Link / 刚性连接端点、孤立节点），否则共享节点会裂成两个；
 * - 一条命令 = 一步撤销；撤销后文档逐字段回到调用前；
 * - **整体平移 vs 子集平移**：省略 ids 才移动连接与孤立节点；给了 ids 只动
 *   构件几何；
 * - 移动会新引入 error（零长度构件等）时整条拒绝，文档与撤销栈都不变；
 * - 节点不存在时错误必须可操作（列坐标 + 指向 struct.list_joints）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type { DocumentLink, DocumentRigidLink, ProjectDocument, FrameSectionDef } from '@building-in-one/bio-struct-analysis'
import type { StructMember } from './model.ts'

import { StructModelStore } from './store.ts'

const SECTION: FrameSectionDef = {
  id: 4,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30 = { id: 5, name: 'C30', kind: 'concrete' as const, E: 3e10 }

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
 * 另有 Link / 刚性连接 / 两个孤立节点，其中 (0,0,4) 上的那个也要随节点移动。
 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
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
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [0, 6, 4],
        ],
      },
      {
        id: 4,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [0, 0, 8],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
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

function pointAt(store: StructModelStore, id: number, index: 0 | 1): readonly number[] {
  const member = store.get(id)
  assert.ok(member !== undefined)
  const point = member.points[index]
  assert.ok(point !== undefined)
  return point
}

test('moveJoint：四根共享节点的构件端点 + Link / 刚性连接 / 孤立节点一起平移，一步撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size

  const counts = store.moveJoint({ from: [0, 0, 4], delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 4, points: 4, links: 1, rigidLinks: 1, isolatedNodes: 1 })
  assert.equal(store.commands.size, stepsBefore + 1, '一次移动 = 一步撤销')

  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(pointAt(store, 2, 0), [0, 0, 5])
  assert.deepEqual(pointAt(store, 3, 0), [0, 0, 5])
  assert.deepEqual(pointAt(store, 4, 0), [0, 0, 5])
  // 只移动命中节点的那一端：Link 的另一端与另一根梁的远端不动。
  assert.deepEqual(store.getLink(6)?.positions, [
    [0, 0, 5],
    [0, 0, 4.001],
  ])
  assert.deepEqual(store.getRigidLink(7)?.positions, [
    [0, 0, 5],
    [6, 0, 4],
  ])
  assert.deepEqual(store.isolatedNodes(), [
    [0, 0, 5],
    [9, 9, 9],
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 4])
  assert.deepEqual(store.getLink(6)?.positions, LINK.positions)
  assert.deepEqual(store.getRigidLink(7)?.positions, RIGID_LINK.positions)
  assert.deepEqual(store.isolatedNodes(), [
    [0, 0, 4],
    [9, 9, 9],
  ])

  assert.equal(store.redo(), true)
  assert.deepEqual(pointAt(store, 4, 0), [0, 0, 5], '重做复用同一条命令')
})

test('moveJoint：from 按 nodeKey 容差匹配（浮点尾差也算同一节点）', () => {
  const store = StructModelStore.from(baseDocument())
  const counts = store.moveJoint({ from: [0, 0, 4.0000001], delta: [-1, 0, 0] })
  assert.equal(counts.members, 4)
  assert.deepEqual(pointAt(store, 2, 0), [-1, 0, 4])
  assert.deepEqual(store.getLink(6)?.positions, [
    [-1, 0, 4],
    [0, 0, 4.001],
  ])
})

test('moveJoint：节点不存在 → 可操作错误（列出可用节点并指向 struct.list_joints）', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  const message = errorMessage(() => store.moveJoint({ from: [1, 2, 3], delta: [0, 0, 1] }))
  assert.match(message, /不存在/)
  assert.match(message, /可用节点坐标/)
  assert.match(message, /\(0, 0, 4\) m/)
  assert.match(message, /struct\.list_joints/)
  assert.equal(store.commands.size, stepsBefore, '失败的移动不占撤销步')
  assert.deepEqual(store.snapshot(), before, '失败的移动不改文档')
})

test('moveJoint：移动后产生零长度构件 → 整条拒绝并回滚（文档与撤销栈不变）', () => {
  const light: ProjectDocument = {
    ...baseDocument(),
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ],
  }
  // 去掉可选字段而不是留 `undefined`：快照比较不把"键存在且 undefined"当成没有。
  delete (light as { links?: unknown }).links
  delete (light as { rigidLinks?: unknown }).rigidLinks
  delete (light as { isolatedNodes?: unknown }).isolatedNodes
  const store = StructModelStore.from(light)
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  const message = errorMessage(() => store.moveJoint({ from: [0, 0, 0], delta: [0, 0, 0] }))
  assert.equal(message, '', '零增量不是错误（无变化）')

  const moved = errorMessage(() => store.moveJoint({ from: [0, 0, 0], delta: [1, 0, 0] }))
  assert.match(moved, /被拒绝/)
  assert.match(moved, /member-degenerate|零长度/)
  assert.equal(store.commands.size, stepsBefore, '拒绝的移动不占撤销步')
  assert.deepEqual(store.snapshot(), before, '拒绝的移动不改文档')
})

test('moveJoint：参数畸形（缺 from / delta 非有限数）显式报错，不写文档', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  assert.match(errorMessage(() => store.moveJoint({ delta: [0, 0, 1] } as never)), /from/)
  assert.match(
    errorMessage(() => store.moveJoint({ from: [0, 0, 4], delta: [Number.NaN, 0, 1] } as never)),
    /delta 必须是 3 个有限数/,
  )
  assert.deepEqual(store.snapshot(), before)
})

test('translateMembers：省略 ids = 整体平移（构件 + Link + 刚性连接 + 孤立节点），一步撤销', () => {
  const store = StructModelStore.from(baseDocument())
  const stepsBefore = store.commands.size

  const counts = store.translateMembers({ delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 4, points: 8, links: 1, rigidLinks: 1, isolatedNodes: 2 })
  assert.equal(store.commands.size, stepsBefore + 1)
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 1])
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(store.getLink(6)?.positions, [
    [0, 0, 5],
    [0, 0, 5.001],
  ])
  assert.deepEqual(store.getRigidLink(7)?.positions, [
    [0, 0, 5],
    [6, 0, 5],
  ])
  assert.deepEqual(store.isolatedNodes(), [
    [0, 0, 5],
    [9, 9, 10],
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 0])
  assert.deepEqual(store.getLink(6)?.positions, LINK.positions)
  assert.deepEqual(store.isolatedNodes(), [
    [0, 0, 4],
    [9, 9, 9],
  ])
  assert.equal(store.redo(), true)
})

test('translateMembers：给定 ids 只平移这些构件，连接 / 刚性连接 / 孤立节点不动', () => {
  const store = StructModelStore.from(baseDocument())
  // 选 1 号柱：它的 j 端 (0,0,4) 还有 2/3/4 号构件的端点，刚性连接的锚点不会悬空。
  const counts = store.translateMembers({ ids: [1], delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 1, points: 2, links: 0, rigidLinks: 0, isolatedNodes: 0 })
  assert.deepEqual(pointAt(store, 1, 0), [0, 0, 1])
  assert.deepEqual(pointAt(store, 1, 1), [0, 0, 5])
  assert.deepEqual(pointAt(store, 2, 0), [0, 0, 4], '未选中的构件不动')
  assert.deepEqual(store.getLink(6)?.positions, LINK.positions)
  assert.deepEqual(store.getRigidLink(7)?.positions, RIGID_LINK.positions)
  assert.deepEqual(store.isolatedNodes(), [
    [0, 0, 4],
    [9, 9, 9],
  ])
})

test('translateMembers：ids 为空 / 含未知构件 → 可操作错误；零增量不占撤销步', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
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
  assert.deepEqual(store.snapshot(), before)
})

test('translateMembers：子集平移让刚性连接锚点悬空 → 整条拒绝（文档与撤销步不变）', () => {
  const store = StructModelStore.from(baseDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size

  // 2 号梁的两端都锚着刚性连接；只平移它、不动刚性连接，锚点会落空。
  // 刚性平移不会让构件自身退化，但"连接悬空"是**新引入的文档 error**，
  // 预检必须拦住——不能留下一个连不上的模型。
  const rejected = errorMessage(() =>
    store.translateMembers({ ids: [2], delta: [0, 0, 1] }),
  )
  assert.match(rejected, /被拒绝/)
  assert.match(rejected, /rigid-link-anchor-missing|刚性连接/)
  assert.equal(store.commands.size, stepsBefore, '拒绝的平移不占撤销步')
  assert.deepEqual(store.snapshot(), before)
})

test('translateMembers：体块省略 points 时只平移 vertices，不写出 points:undefined', () => {
  const solidDocument: ProjectDocument = {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '体块平移',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 6,
    members: [
      // 文档契约允许体块省略 points（几何来源是 vertices），但 `DocumentMember`
      // 的类型历史上把 points 标成必填；这里构造的是**运行时合法**的省略形状，
      // 断言只为让测试能表达"省略 points 的体块"。
      {
        id: 1,
        kind: 'solid',
        sectionId: SECTION.id,
        materialId: C30.id,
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
  const store = StructModelStore.from(solidDocument)
  const counts = store.translateMembers({ delta: [0, 0, 1] })
  assert.deepEqual(counts, { members: 1, points: 8, links: 0, rigidLinks: 0, isolatedNodes: 0 })
  const member = store.get(1)
  assert.ok(member)
  assert.equal(Object.hasOwn(member, 'points'), false, '省略的 points 不能被写成 undefined')
  assert.deepEqual(member.vertices?.[0], [0, 0, 1])
  assert.deepEqual(member.vertices?.[7], [0, 1, 2])
})
