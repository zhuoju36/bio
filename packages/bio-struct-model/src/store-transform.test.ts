/**
 * 三维变换命令（P7.9）：`transformSelection`（平移 / 旋转 + auto / linked / detach）。
 *
 * 锁住的决策点：
 *
 * - **节点 = 坐标簇**：目标先展开成坐标簇集合，再按"引用该坐标的对象是否全选"
 *   决定整块刚性移动还是只改选中对象的引用（拆开共享节点）；
 * - `auto` 的两条分支：选一根梁 → 拆开柱顶；框选整榀 → 无一分裂；
 * - `linked` 强制全部跟随、`detach` 只改选中对象、显式选节点 = 该坐标全部跟随；
 * - 旋转：保长、绕 pivot / 轴（Rodrigues）、角度用度、默认 pivot = 包围盒中心；
 * - 旋转后与已有节点重合 → 按 1e-6 m 合并并写入已有精确坐标；
 * - 构件几何 / Link / 刚性连接 / 孤立锚点 / **所有 `Group.nodeRefs`** 一起重写；
 * - 一条命令 = 一步撤销（撤销后逐字段回到调用前，重做复用同一条命令）；
 * - 变换后新引入 error（零长度构件等）→ 整条回滚，文档与撤销栈不变；
 * - 预览（`previewTransform`）与执行同源、不写文档、不占撤销步。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentLink,
  DocumentRigidLink,
  FrameSectionDef,
  Group,
  ProjectDocument,
  SurfaceCorners,
} from '@building-in-one/bio-struct-analysis'
import type { StructMember } from './model.ts'

import {
  StructModelStore,
  previewTransform,
  transformCommandLabel,
} from './store.ts'
import type { TransformCommand } from './store.ts'

const SECTION: FrameSectionDef = {
  id: 4,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30 = { id: 5, name: 'C30', kind: 'concrete' as const, E: 3e10 }

const ANALYSIS_CONFIG = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
} as const

/** 一根框架构件（默认引用同一截面 / 材料，几何由 `points` 给）。 */
function frame(id: number, points: readonly (readonly [number, number, number])[]): StructMember {
  return { id, kind: 'frame', sectionId: SECTION.id, materialId: C30.id, points }
}

/** 门式刚架：两根柱 + 一根梁，柱顶 / 梁端共享坐标 (0,0,4) 与 (6,0,4)。 */
function portalDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '三维变换',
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
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
  }
}

/** 基本文档 + 一条 Link（端点落在 (0,0,4) 与 (0,0,4.001)）、刚性连接、孤立锚点、组。 */
function richDocument(): ProjectDocument {
  const link: DocumentLink = {
    id: 6,
    positions: [
      [0, 0, 4],
      [0, 0, 4.001],
    ],
    stiffness: [0, 0, 1e6, 0, 0, 0],
  }
  const rigidLink: DocumentRigidLink = {
    id: 7,
    positions: [
      [0, 0, 4],
      [6, 0, 4],
    ],
    dofs: 0b111,
  }
  const group: Group = {
    id: 8,
    kind: 'explicit-set',
    name: '节点组',
    membership: 'explicit',
    nodeRefs: [
      [0, 0, 4],
      [6, 0, 4],
    ],
    attributes: {},
  }
  return {
    ...portalDocument(),
    nextId: 12,
    links: [link],
    rigidLinks: [rigidLink],
    isolatedNodes: [
      [0, 0, 4],
      [9, 9, 9],
    ],
    groups: [group],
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

function memberPoints(store: StructModelStore, id: number): readonly (readonly number[])[] {
  const member = store.get(id)
  assert.ok(member !== undefined, `构件 #${id} 存在`)
  return member.points
}

function assertPoint(
  actual: readonly number[] | undefined,
  expected: readonly number[],
  label: string,
): void {
  assert.ok(actual !== undefined, `${label}：坐标存在`)
  assert.equal(actual.length, 3, `${label}：三个分量`)
  for (let axis = 0; axis < 3; axis += 1) {
    const value = actual[axis] ?? Number.NaN
    assert.ok(
      Math.abs(value - (expected[axis] ?? Number.NaN)) <= 1e-9,
      `${label}：第 ${axis} 量期望 ${String(expected[axis])}，实际 ${String(value)}`,
    )
  }
}

const translate = (
  targets: TransformCommand['targets'],
  delta: readonly [number, number, number],
  mode?: TransformCommand['mode'],
): TransformCommand => ({ kind: 'translate', targets, delta, ...(mode === undefined ? {} : { mode }) })

/* ─────────────────────────── auto 的两条分支 ─────────────────────────── */

test('auto：只选一根梁 → 梁端点从柱顶拆开，柱不动（共享节点分裂 2 处）', () => {
  const store = StructModelStore.from(portalDocument())
  const stepsBefore = store.commands.size

  const result = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 1]))
  assert.deepEqual(result.counts, {
    joints: 2,
    members: 1,
    points: 2,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 2,
    mergedNodes: 0,
  })
  assert.equal(store.commands.size, stepsBefore + 1, '一次变换 = 一步撤销')

  assert.deepEqual(memberPoints(store, 2), [
    [0, 0, 5],
    [6, 0, 5],
  ])
  // 柱留在原坐标：共享节点被拆成"老坐标（柱顶）"与"新坐标（梁端）"两簇。
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])
  assert.deepEqual(memberPoints(store, 3), [
    [6, 0, 4],
    [6, 0, 0],
  ])
  assert.match(result.warnings.join('\n'), /2 个共享节点被拆开/)
})

test('auto：框选整榀（三根全选）→ 整块刚性移动，无一分裂', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.transformSelection(translate({ memberIds: [1, 2, 3] }, [1, 0, 0]))
  assert.deepEqual(result.counts, {
    joints: 4,
    members: 3,
    points: 6,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 0,
    mergedNodes: 0,
  })
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(memberPoints(store, 1), [
    [1, 0, 0],
    [1, 0, 4],
  ])
  assert.deepEqual(memberPoints(store, 2), [
    [1, 0, 4],
    [7, 0, 4],
  ])
  assert.deepEqual(memberPoints(store, 3), [
    [7, 0, 4],
    [7, 0, 0],
  ])
})

test('auto：共享节点上还有未选中的连接 → 只改选中构件的引用（连接端点留下）', () => {
  const document = portalDocument()
  const store = StructModelStore.from({
    ...document,
    links: [
      {
        id: 6,
        positions: [
          [0, 0, 4],
          [0, 0, 4.001],
        ],
        stiffness: [0, 0, 1e6, 0, 0, 0],
      },
    ],
  })
  const result = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 1]))
  assert.equal(result.counts.splitNodes, 2)
  assert.equal(result.counts.links, 0, '未选中的 Link 不动')
  assert.deepEqual(store.getLink(6)?.positions, [
    [0, 0, 4],
    [0, 0, 4.001],
  ])
  assert.deepEqual(memberPoints(store, 2), [
    [0, 0, 5],
    [6, 0, 5],
  ])
})

test('auto：整个模型（all: true）平移 = 每个 joint 整体移动，link / 刚性连接 / 结点 / 组引用一起走', () => {
  const store = StructModelStore.from(richDocument())
  const result = store.transformSelection(translate({ all: true }, [0, 0, 1]))
  assert.deepEqual(result.counts, {
    joints: 6,
    members: 3,
    points: 6,
    links: 1,
    rigidLinks: 1,
    // v7：孤立结点 = 没有任何构件引用的 joint。richDocument 的 (0,0,4) 上有
    // 构件端点（不是落单的孤立锚点），迁移后它只是普通 joint，所以这里只有
    // (9,9,9) 一个孤立结点——v6 的"重复孤立锚点"不再是独立实体。
    isolatedNodes: 1,
    groupRefs: 2,
    splitNodes: 0,
    mergedNodes: 0,
  })
  assert.deepEqual(store.getLink(6)?.positions, [
    [0, 0, 5],
    [0, 0, 5.001],
  ])
  assert.deepEqual(store.getRigidLink(7)?.positions, [
    [0, 0, 5],
    [6, 0, 5],
  ])
  assert.deepEqual(store.isolatedNodes(), [[9, 9, 10]])
  // Group.nodeRefs 是坐标引用：坐标变了不重写就会悬空（P7.4 的 warning）。
  assert.deepEqual(store.getGroup(8)?.nodeRefs, [
    [0, 0, 5],
    [6, 0, 5],
  ])
})

/* ───────────────────── linked / detach / 显式选节点 ───────────────────── */

test('linked：只选梁 → 共享柱顶一起跟随（柱被拉长，无一分裂）', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 1], 'linked'))
  assert.deepEqual(result.counts, {
    joints: 2,
    members: 3,
    points: 4,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 0,
    mergedNodes: 0,
  })
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
  assert.deepEqual(memberPoints(store, 3), [
    [6, 0, 5],
    [6, 0, 0],
  ])
})

test('detach：只选梁（与 auto 的部分选中同义）→ 柱顶留在原坐标', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 1], 'detach'))
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.splitNodes, 2)
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])
})

test('显式选节点：该坐标上的所有引用一起动（不再按选中对象拆开）', () => {
  const store = StructModelStore.from(portalDocument())
  // 只给节点 (0,0,4)，不选任何构件：柱顶与梁端都引用它 → 一起移动。
  const result = store.transformSelection(translate({ points: [[0, 0, 4]] }, [0, 0, 1], 'detach'))
  assert.deepEqual(result.counts, {
    joints: 1,
    members: 2,
    points: 2,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 0,
    mergedNodes: 0,
  })
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
  assert.deepEqual(memberPoints(store, 2), [
    [0, 0, 5],
    [6, 0, 4],
  ])
})

test('jointKeys：与 points 等价（已经持有节点簇键的调用方）', () => {
  const store = StructModelStore.from(portalDocument())
  // (0,0,4) 的 nodeKey：逐轴量化到 1e-6 m 网格 → "0,0,4000000"。
  const result = store.transformSelection(
    translate({ jointKeys: ['0,0,4000000'] }, [0, 0, 1], 'linked'),
  )
  assert.equal(result.counts.joints, 1)
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
})

/* ─────────────────────────────── 旋转 ─────────────────────────────── */

test('rotate：绕竖轴 90°（指定 pivot）保长，角度用度', () => {
  const store = StructModelStore.from(portalDocument())
  const result = store.transformSelection({
    kind: 'rotate',
    targets: { memberIds: [2] },
    pivot: [0, 0, 4],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.splitNodes, 1, '只有 (6,0,4) 这一端离开柱顶')
  // (6,0,4) 绕 (0,0,4) 转 +90° → (0,6,4)；(0,0,4) 在轴上不动。
  assertPoint(memberPoints(store, 2)[0], [0, 0, 4], '梁 i 端')
  assertPoint(memberPoints(store, 2)[1], [0, 6, 4], '梁 j 端')
  const length = Math.hypot(
    (memberPoints(store, 2)[1]?.[0] ?? 0) - (memberPoints(store, 2)[0]?.[0] ?? 0),
    (memberPoints(store, 2)[1]?.[1] ?? 0) - (memberPoints(store, 2)[0]?.[1] ?? 0),
    (memberPoints(store, 2)[1]?.[2] ?? 0) - (memberPoints(store, 2)[0]?.[2] ?? 0),
  )
  assert.ok(Math.abs(length - 6) <= 1e-9, `旋转保长（实际 ${String(length)}）`)
})

test('rotate：pivot 省略 = 选中节点簇包围盒中心', () => {
  const store = StructModelStore.from(portalDocument())
  // 只选梁：包围盒中心 = ((0+6)/2, 0, 4) = (3, 0, 4)。绕 z 转 180° →
  // (0,0,4) 与 (6,0,4) 互换位置（两个端点整体转到对侧）。
  const result = store.transformSelection({
    kind: 'rotate',
    targets: { memberIds: [2] },
    axis: [0, 0, 1],
    angle: 180,
    mode: 'detach',
  })
  assert.equal(result.counts.members, 1)
  assertPoint(memberPoints(store, 2)[0], [6, 0, 4], '绕包围盒中心转 180° 后的 i 端')
  assertPoint(memberPoints(store, 2)[1], [0, 0, 4], '绕包围盒中心转 180° 后的 j 端')
})

test('rotate：转后与已有节点重合 → 按 1e-6 m 容差合并到已有精确坐标', () => {
  const document: ProjectDocument = {
    ...portalDocument(),
    members: [
      // M1 在 x=4 的竖杆上、M2 在 y=4 的竖杆上：绕原点转 90° 后 M1 落到 M2 的
      // 起点 (0,4,0) 上（浮点尾差由 nodeKey 容差吸收）。
      frame(1, [
        [4, 0, 0],
        [4, 0, 2],
      ]),
      frame(2, [
        [0, 4, 0],
        [0, 4, 1],
      ]),
    ],
  }
  const store = StructModelStore.from(document)
  const result = store.transformSelection({
    kind: 'rotate',
    targets: { memberIds: [1] },
    pivot: [0, 0, 0],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.equal(result.counts.mergedNodes, 1, 'M1 起点与 M2 起点合并')
  assert.deepEqual(memberPoints(store, 1)[0], [0, 4, 0], '合并写入已有节点的精确坐标（不是 2.4e-16）')
  assert.equal(result.counts.joints, 2)
})

test('rotate：轴穿过全部选中节点 → 坐标不变、不占撤销步、给 warning', () => {
  const store = StructModelStore.from(portalDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  const result = store.transformSelection({
    kind: 'rotate',
    targets: { memberIds: [1] },
    pivot: [0, 0, 0],
    axis: [0, 0, 1],
    angle: 0,
  })
  assert.equal(result.counts.joints, 0)
  assert.match(result.warnings.join('\n'), /没有改变任何节点坐标/)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(store.snapshot(), before)
})

test('rotate：面构件角点随旋转（points 仍与 corners[0] / corners[2] 重合）', () => {
  const document: ProjectDocument = {
    ...portalDocument(),
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 9,
        materialId: C30.id,
        points: [
          [1, 0, 0],
          [3, 0, 2],
        ],
        corners: [
          [1, 0, 0],
          [1, 0, 2],
          [3, 0, 2],
          [3, 0, 0],
        ],
      },
    ],
    surfaceSections: [{ id: 9, name: '板 120', params: { thickness: 0.12 } }],
  }
  const store = StructModelStore.from(document)
  const result = store.transformSelection({
    kind: 'rotate',
    targets: { all: true },
    pivot: [2, 0, 1],
    axis: [0, 1, 0],
    angle: 180,
  })
  assert.equal(result.counts.members, 1)
  const member = store.get(1)
  assert.ok(member !== undefined)
  const corners = member.corners as SurfaceCorners
  assert.equal(corners.length, 4, '角点个数不变')
  // 绕 y 轴 180°：(x,z) → (4-x, 2-z)。
  assertPoint(corners[0], [3, 0, 2], '角点 0')
  assertPoint(corners[2], [1, 0, 0], '角点 2')
  assertPoint(member.points[0], corners[0], 'points[0] = corners[0]')
  assertPoint(member.points[1], corners[2], 'points[last] = corners[2]')
})

test('rotate：整根刚性旋转时端部刚臂偏移一起转（不改变偏移的刚性含义）', () => {
  const document: ProjectDocument = {
    ...portalDocument(),
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [1, 0, 0],
          [1, 0, 2],
        ],
        offsets: { i: [0.5, 0, 0], j: [0, 0.25, 0] },
      },
    ],
  }
  const store = StructModelStore.from(document)
  store.transformSelection({
    kind: 'rotate',
    targets: { all: true },
    pivot: [0, 0, 0],
    axis: [0, 0, 1],
    angle: 90,
  })
  const member = store.get(1)
  assert.ok(member !== undefined)
  assertPoint(member.offsets?.i, [0, 0.5, 0], 'i 端偏移绕 z 转 90°')
  assertPoint(member.offsets?.j, [-0.25, 0, 0], 'j 端偏移绕 z 转 90°')
})

/* ─────────────────────── 连接 / 刚性连接 / 孤立锚点 ─────────────────────── */

test('显式选连接：Link 端点移动，共享该坐标的构件端点按 auto 拆开', () => {
  const store = StructModelStore.from(richDocument())
  const result = store.transformSelection(translate({ linkIds: [6] }, [0, 0, 1]))
  assert.equal(result.counts.links, 1)
  assert.deepEqual(store.getLink(6)?.positions, [
    [0, 0, 5],
    [0, 0, 5.001],
  ])
  // (0,0,4) 上还有构件 1 与 2 的端点（未选中）→ 拆开，构件不动。
  assert.equal(result.counts.members, 0)
  assert.equal(result.counts.splitNodes, 1)
  assert.deepEqual(memberPoints(store, 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])
})

test('linkIds 也接受刚性连接 id；linked 下两端共享节点的构件一起跟随', () => {
  const store = StructModelStore.from(richDocument())
  // 只移动刚性连接的端点会让锚点悬空（文档 error），所以用 linked 让两端坐标的
  // 全部引用一起走——这也是"移动一个节点"的正常做法。
  const result = store.transformSelection(translate({ linkIds: [7] }, [0, 0, 1], 'linked'))
  assert.equal(result.counts.rigidLinks, 1)
  assert.equal(result.counts.links, 1, '落在同一坐标的 Link 端点也跟随')
  assert.equal(result.counts.members, 3, '两端共享节点上的构件一起跟随')
  assert.equal(result.counts.groupRefs, 2, '组的节点引用重写到新坐标')
  assert.deepEqual(store.getRigidLink(7)?.positions, [
    [0, 0, 5],
    [6, 0, 5],
  ])
})

/* ───────────────────────────── 撤销与回滚 ───────────────────────────── */

test('撤销 / 重做：一步撤销逐字段回到调用前（含 joint id），重做复用同一条命令', () => {
  const store = StructModelStore.from(richDocument())
  // v7 文档才是真相：v6 快照会把"同坐标孤立锚点"重新投影成一条重复条目，
  // 逐字段比较必须比 v7（joints / nextJointId / interiorJoints 都在里面）。
  const before = structuredClone(store.documentV7())
  store.transformSelection(translate({ all: true }, [1, 2, 3]))
  assert.notDeepEqual(store.documentV7(), before)
  assert.equal(store.commands.size, 1, '一次变换 = 一条命令')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV7(), before, '撤销后 v7 文档逐字段回到调用前')
  assert.equal(store.redo(), true)
  assert.deepEqual(memberPoints(store, 2), [
    [1, 2, 7],
    [7, 2, 7],
  ])
})

test('变换后产生零长度构件 → 整条拒绝，文档与撤销栈不变', () => {
  const store = StructModelStore.from(portalDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  // 把梁的起点沿 +x 移 6 m 会与自己的终点重合。
  const message = errorMessage(() =>
    store.transformSelection(translate({ points: [[0, 0, 4]] }, [6, 0, 0], 'linked')),
  )
  assert.match(message, /被拒绝/)
  assert.match(message, /零长度|member-degenerate/)
  assert.equal(store.commands.size, stepsBefore, '拒绝的变换不占撤销步')
  assert.deepEqual(store.snapshot(), before)
})

test('零位移 / 无对象命中：返回全零计数，不占撤销步、不改文档', () => {
  const store = StructModelStore.from(portalDocument())
  const before = store.snapshot()
  const stepsBefore = store.commands.size
  const zero = store.transformSelection(translate({ memberIds: [2] }, [0, 0, 0]))
  assert.equal(zero.counts.joints, 0)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(store.snapshot(), before)
})

/* ───────────────────────────── 预览 ───────────────────────────── */

test('previewTransform：与执行同源、不写文档、不占撤销步', () => {
  const document = portalDocument()
  const preview = previewTransform(document, translate({ memberIds: [2] }, [0, 0, 1]))
  assert.deepEqual(preview.counts, {
    joints: 2,
    members: 1,
    points: 2,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 2,
    mergedNodes: 0,
  })
  assert.deepEqual(preview.blocked, [])
  assert.deepEqual(memberPoints(StructModelStore.from(document), 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])

  const store = StructModelStore.from(document)
  const stepsBefore = store.commands.size
  const snapshot = store.snapshot()
  const fromStore = store.previewTransform(translate({ memberIds: [2] }, [0, 0, 1]))
  assert.deepEqual(fromStore.counts, preview.counts)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(store.snapshot(), snapshot)
})

test('previewTransform：会被拒绝的变换返回 blocked 而不写文档', () => {
  const preview = previewTransform(
    portalDocument(),
    translate({ points: [[0, 0, 4]] }, [6, 0, 0], 'linked'),
  )
  assert.ok(preview.blocked.length > 0, '预览能提前报出"应用会被拒绝"')
})

/* ───────────────────────────── 参数校验 ───────────────────────────── */

test('参数畸形：mirror 显式拒绝并指向后续镜像复制', () => {
  const store = StructModelStore.from(portalDocument())
  const message = errorMessage(() =>
    store.transformSelection({
      kind: 'mirror',
      targets: { all: true },
    } as never),
  )
  assert.match(message, /mirror/)
  assert.match(message, /镜像复制/)
  assert.match(message, /ADR-0047/)
})

test('参数畸形：目标缺失 / all 与具体目标互斥 / 未知 id 都要可操作', () => {
  const store = StructModelStore.from(portalDocument())
  const before = store.snapshot()
  assert.match(
    errorMessage(() => store.transformSelection({ kind: 'translate', targets: {}, delta: [0, 0, 1] })),
    /没有选中任何对象/,
  )
  assert.match(
    errorMessage(() =>
      store.transformSelection(
        translate({ all: true, memberIds: [1] }, [0, 0, 1]),
      ),
    ),
    /互斥|同时给了/,
  )
  assert.match(
    errorMessage(() => store.transformSelection(translate({ memberIds: [99] }, [0, 0, 1]))),
    /不存在的构件 99/,
  )
  assert.match(
    errorMessage(() => store.transformSelection(translate({ memberIds: [] }, [0, 0, 1]))),
    /非空/,
  )
  assert.match(
    errorMessage(() => store.transformSelection(translate({ points: [[0, 0, 4]] }, [Number.NaN, 0, 0]))),
    /delta/,
  )
  assert.deepEqual(store.snapshot(), before)
})

test('参数畸形：旋转轴零向量 / 角度非有限数 / pivot 非法都要可操作', () => {
  const store = StructModelStore.from(portalDocument())
  const before = store.snapshot()
  assert.match(
    errorMessage(() =>
      store.transformSelection({
        kind: 'rotate',
        targets: { all: true },
        axis: [0, 0, 0],
        angle: 90,
      }),
    ),
    /零向量/,
  )
  assert.match(
    errorMessage(() =>
      store.transformSelection({
        kind: 'rotate',
        targets: { all: true },
        axis: [0, 0, 1],
        angle: Number.POSITIVE_INFINITY,
      }),
    ),
    /angle/,
  )
  assert.match(
    errorMessage(() =>
      store.transformSelection({
        kind: 'rotate',
        targets: { all: true },
        pivot: [1, 2],
        axis: [0, 0, 1],
        angle: 90,
      } as never),
    ),
    /pivot/,
  )
  assert.deepEqual(store.snapshot(), before)
})

/* ───────────────────────────── 标签 ───────────────────────────── */

test('transformCommandLabel：构件数为 0 时按节点数说，拆开节点写进标签', () => {
  const base = {
    joints: 0,
    members: 0,
    points: 0,
    links: 0,
    rigidLinks: 0,
    isolatedNodes: 0,
    groupRefs: 0,
    splitNodes: 0,
    mergedNodes: 0,
  }
  assert.equal(transformCommandLabel('translate', { ...base, joints: 3, members: 2 }), '移动 2 个构件')
  assert.equal(
    transformCommandLabel('translate', { ...base, joints: 3, members: 2, splitNodes: 2 }),
    '移动 2 个构件（拆开 2 节点）',
  )
  assert.equal(transformCommandLabel('rotate', { ...base, joints: 2 }), '旋转 2 个节点')
})
