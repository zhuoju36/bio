/**
 * `POST /api/struct/transform` 的请求层契约测试（P7.9）。
 *
 * 锁住的决策点：
 *
 * - 成功响应与既有编辑端点同形（`ok + issues`）并带**分类计数**与 warning；
 * - `dryRun: true` 只算影响预览：不写文档、不占撤销步（标签也不变）；
 * - auto（选一根梁 → 拆开柱顶）与 linked（柱跟随）的差异必须能从请求体表达；
 * - 旋转的 pivot / axis / angle 透传到 store（角度用度）；
 * - 字段级失败（kind / targets / delta / 未知 id）可操作，且不改文档；
 * - 一条请求 = 一步撤销；撤销后逐字段回到请求前。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION, documentV7FromV6Shape } from '@building-in-one/bio-struct-analysis'
import type { FrameSectionDef, ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { transformRequest } from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { describeOperation } from './struct-history.ts'
import { pointsOf, projectV6 } from './test-support.ts'

const SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10 }

/** 门式刚架：柱 / 梁 / 柱，柱顶与梁端共享 (0,0,4) 与 (6,0,4)。 */
function baseDocument(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '三维变换端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 4,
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
          [6, 0, 4],
          [6, 0, 0],
        ],
      },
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
}

function createHarness(): { service: StructEditService; store: StructModelStore } {
  const store = openStore(baseDocument())
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(documentV7FromV6Shape(document).document)
}

test('transform dryRun：只算影响预览，不写文档、不占撤销步', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const result = transformRequest(service, {
    kind: 'translate',
    targets: { memberIds: [2] },
    delta: [0, 0, 1],
    dryRun: true,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.dryRun, true)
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
  assert.deepEqual(result.blocked ?? [], [])
  assert.match(result.warnings.join('\n'), /2 个共享节点被拆开/)
  assert.equal(store.commands.size, stepsBefore, '预览不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('transform auto：移动一根梁 → 柱顶留下、梁端拆开，一步撤销', () => {
  const { service, store } = createHarness()
  const stepsBefore = store.commands.size

  const result = transformRequest(service, {
    kind: 'translate',
    targets: { memberIds: [2] },
    delta: [0, 0, 1],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'transform')
  assert.equal(result.kind, 'translate')
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.splitNodes, 2)
  assert.ok(Array.isArray(result.issues), '成功响应带文档校验 issues')
  assert.equal(store.commands.size, stepsBefore + 1, '一次请求 = 一步撤销')

  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 5],
    [6, 0, 5],
  ])
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [0, 0, 4],
  ])

  assert.equal(store.undo(), true)
  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])
})

test('transform linked：同一请求切换 mode 后柱顶一起跟随、无一分裂', () => {
  const { service, store } = createHarness()
  const result = transformRequest(service, {
    kind: 'translate',
    targets: { memberIds: [2] },
    delta: [0, 0, 1],
    mode: 'linked',
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.counts.members, 3)
  assert.equal(result.counts.splitNodes, 0)
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
})

test('transform rotate：pivot / axis / angle（度）透传，旋转保长', () => {
  const { service, store } = createHarness()
  const result = transformRequest(service, {
    kind: 'rotate',
    targets: { memberIds: [2] },
    pivot: [0, 0, 4],
    axis: [0, 0, 1],
    angle: 90,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.kind, 'rotate')
  const points = pointsOf(store, 2)
  assert.ok(Math.abs((points[0]?.[0] ?? Number.NaN) - 0) <= 1e-9)
  assert.ok(Math.abs((points[0]?.[2] ?? Number.NaN) - 4) <= 1e-9)
  assert.ok(Math.abs((points[1]?.[0] ?? Number.NaN) - 0) <= 1e-9)
  assert.ok(Math.abs((points[1]?.[1] ?? Number.NaN) - 6) <= 1e-9)
  assert.ok(Math.abs((points[1]?.[2] ?? Number.NaN) - 4) <= 1e-9)
})

test('transform：字段级失败可操作，且不改文档、不占撤销步', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const mirror = transformRequest(service, { kind: 'mirror', targets: { all: true } })
  assert.equal(mirror.ok, false)
  if (!mirror.ok) {
    assert.equal(mirror.issues[0]?.field, 'kind')
    assert.match(mirror.issues[0]?.message ?? '', /kind-invalid|镜像复制|ADR-0047/)
  }

  const noTargets = transformRequest(service, { kind: 'translate', targets: {}, delta: [0, 0, 1] })
  assert.equal(noTargets.ok, false)
  if (!noTargets.ok) assert.match(noTargets.issues[0]?.message ?? '', /没有选中任何对象/)

  const ambiguous = transformRequest(service, {
    kind: 'translate',
    targets: { all: true, memberIds: [1] },
    delta: [0, 0, 1],
  })
  assert.equal(ambiguous.ok, false)
  if (!ambiguous.ok) assert.match(ambiguous.issues[0]?.message ?? '', /互斥|同时给了/)

  const unknown = transformRequest(service, {
    kind: 'translate',
    targets: { memberIds: [99] },
    delta: [0, 0, 1],
  })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.issues[0]?.field, 'targets.memberIds')
    assert.match(unknown.issues[0]?.message ?? '', /不存在的构件 99/)
  }

  const badDelta = transformRequest(service, {
    kind: 'translate',
    targets: { all: true },
    delta: [0, 0],
  })
  assert.equal(badDelta.ok, false)
  if (!badDelta.ok) assert.equal(badDelta.issues[0]?.field, 'delta')

  const badAxis = transformRequest(service, {
    kind: 'rotate',
    targets: { all: true },
    axis: [0, 0, 0],
    angle: 90,
  })
  assert.equal(badAxis.ok, false)
  if (!badAxis.ok) {
    assert.equal(badAxis.issues[0]?.field, 'axis')
    assert.match(badAxis.issues[0]?.message ?? '', /零向量/)
  }

  const badMode = transformRequest(service, {
    kind: 'translate',
    targets: { all: true },
    delta: [0, 0, 1],
    mode: 'rigid',
  })
  assert.equal(badMode.ok, false)
  if (!badMode.ok) assert.equal(badMode.issues[0]?.field, 'mode')

  const badDryRun = transformRequest(service, {
    kind: 'translate',
    targets: { all: true },
    delta: [0, 0, 1],
    dryRun: 'yes',
  })
  assert.equal(badDryRun.ok, false)
  if (!badDryRun.ok) assert.equal(badDryRun.issues[0]?.field, 'dryRun')

  assert.equal(store.commands.size, stepsBefore, '失败的变换不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('transform：会产生零长度构件 → 400 形状的 issues，文档与撤销栈不变', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size
  const result = transformRequest(service, {
    kind: 'translate',
    targets: { points: [[0, 0, 4]] },
    delta: [6, 0, 0],
    mode: 'linked',
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.match(result.issues[0]?.message ?? '', /被拒绝/)
    assert.match(result.issues[0]?.message ?? '', /零长度|member-degenerate/)
  }
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)
})

test('transform：预览报出"会被拒绝"而不写文档', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const result = transformRequest(service, {
    kind: 'translate',
    targets: { points: [[0, 0, 4]] },
    delta: [6, 0, 0],
    mode: 'linked',
    dryRun: true,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.ok((result.blocked ?? []).length > 0, '预览带 blocked 清单')
  assert.match(result.blocked?.[0]?.code ?? '', /^transform-blocked-/)
  assert.deepEqual(projectV6(store), before)
})

test('历史标签：移动 / 旋转 + 拆开节点数（与执行同源）', () => {
  const document = openStore(baseDocument()).documentV7()
  assert.equal(
    describeOperation(
      '/api/struct/transform',
      { kind: 'translate', targets: { memberIds: [2] }, delta: [0, 0, 1] },
      document,
    ),
    '移动 1 个构件（拆开 2 节点）',
  )
  assert.equal(
    describeOperation(
      '/api/struct/transform',
      { kind: 'translate', targets: { memberIds: [2] }, delta: [0, 0, 1], mode: 'linked' },
      document,
    ),
    '移动 3 个构件',
  )
  assert.equal(
    describeOperation(
      '/api/struct/transform',
      { kind: 'rotate', targets: { all: true }, axis: [0, 0, 1], angle: 90 },
      document,
    ),
    '旋转 3 个构件',
  )
})

/* ───────────────────── v7 宿主：targets.jointIds ───────────────────── */

/** 带 v7 出口的服务面（真实工作台宿主有 `documentV7`）。 */
function createV7Harness(): { service: StructEditService; store: StructModelStore } {
  const store = openStore(baseDocument())
  const service: StructEditService = {
    document: () => store.documentV7(),
    documentV7: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

test('transform targets.jointIds：v7 宿主按 joint id 选中，显式结点 = 全部引用一起动', () => {
  const { service, store } = createV7Harness()
  // baseDocument 的 (0,0,4) 是 joint 2（柱 1 j 端 + 梁 2 i 端共享）。
  const result = transformRequest(service, {
    kind: 'translate',
    targets: { jointIds: [2] },
    delta: [0, 0, 1],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.counts.joints, 1)
  assert.equal(result.counts.splitNodes, 0, '显式选中结点 → 全部引用一起动，不拆开')
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 0],
    [0, 0, 5],
  ])
  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 5],
    [6, 0, 4],
  ])
  assert.deepEqual(store.memberJoints(1), [1, 2], 'joint id 保持稳定')
  assert.deepEqual(store.memberJoints(2), [2, 3])
})

test('transform dryRun + jointIds：预览读 v7 文档，与执行同源且不占撤销步', () => {
  const { service, store } = createV7Harness()
  const stepsBefore = store.commands.size
  const preview = transformRequest(service, {
    kind: 'translate',
    targets: { jointIds: [2] },
    delta: [0, 0, 1],
    dryRun: true,
  })
  assert.equal(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.issues))
  if (!preview.ok) return
  assert.equal(preview.dryRun, true)
  assert.equal(preview.counts.joints, 1)
  assert.equal(store.commands.size, stepsBefore, '预览不占撤销步')

  const applied = transformRequest(service, {
    kind: 'translate',
    targets: { jointIds: [2] },
    delta: [0, 0, 1],
  })
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.deepEqual(applied.counts, preview.counts, '预览计数 = 实际计数')
})

test('transform dryRun + jointIds：旧宿主（无 documentV7）显式拒绝，不按 v6 重发号', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const result = transformRequest(service, {
    kind: 'translate',
    targets: { jointIds: [2] },
    delta: [0, 0, 1],
    dryRun: true,
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.issues.map((issue) => issue.code).join(','), /capability-missing/)
  assert.deepEqual(projectV6(store), before)
})
