/**
 * `POST /api/struct/clone` / `POST /api/struct/array` 的请求层契约（P7.10）。
 *
 * 锁住的决策点：
 *
 * - 成功响应与既有编辑端点同形（`ok` + `counts` + `warnings` + `issues`）；
 * - `dryRun: true` 只算影响预览：不写文档、不占撤销步、预览计数与执行一致；
 * - 复制 / 阵列各是**一条**请求 = 一步撤销（阵列整批回退）；
 * - `count` 不含原件、上限 200、圆形角度步长 = totalAngle / count；
 * - 字段级失败（未知 id / 空数组 / 数量超限 / 非法 kind / 非布尔 dryRun）
 *   可操作且不改文档；
 * - 历史标签：`复制 N 个构件` / `线性阵列 N 个副本` / `圆形阵列 N 个副本`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  FORMAT_VERSION,
  documentV7FromV6Shape,
} from '@building-in-one/bio-struct-analysis'
import type {
  FrameSectionDef,
  LoadPattern,
  ProjectDocument,
  Support,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { arrayRequest, cloneRequest } from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { describeOperation } from './struct-history.ts'
import { pointsOf, projectV6 } from './test-support.ts'

const SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10, alphaT: 1.2e-5 }

function frame(
  id: number,
  points: readonly (readonly [number, number, number])[],
): ProjectDocument['members'][number] {
  return { id, kind: 'frame', sectionId: SECTION.id, materialId: C30.id, points }
}

/** 门式刚架 + 一个支座 + 一个荷载样式（恒载里三条荷载，含节点 / 温度荷载）。 */
function baseDocument(): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6()).document
}

function baseDocumentV6(): ProjectDocument {
  const support: Support = {
    id: 4,
    target: { kind: 'member-end', member: 2, end: 'j' },
    preset: 'pinned',
  }
  const patterns: readonly LoadPattern[] = [
    {
      id: 5,
      name: '恒载',
      kind: 'dead',
      loads: [
        { kind: 'line', member: 2, direction: 'global-Z', q: -10000 },
        { kind: 'nodal', member: 2, end: 'i', components: { fz: -5000 } },
        { kind: 'temperature', member: 2, dtUniform: 10, alpha: 1.2e-5 },
      ],
    },
  ]
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '复制与阵列端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 6,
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
    supports: [support],
    patterns,
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

function createHarness(): { service: StructEditService; store: StructModelStore } {
  const store = StructModelStore.from(baseDocument())
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

test('clone dryRun：只算影响预览，不写文档、不占撤销步', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const result = cloneRequest(service, {
    targets: { memberIds: [2] },
    transform: { kind: 'translate', delta: [0, 1, 0] },
    dryRun: true,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'clone')
  assert.equal(result.dryRun, true)
  assert.equal(result.counts.members, 1)
  assert.equal(result.counts.supports, 1)
  assert.equal(result.counts.loads, 3)
  assert.deepEqual(result.blocked ?? [], [])
  assert.equal(store.commands.size, stepsBefore, '预览不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('clone：新 id、几何偏移、支座 / 荷载复制，一步撤销', () => {
  const { service, store } = createHarness()
  const stepsBefore = store.commands.size
  const result = cloneRequest(service, {
    targets: { memberIds: [2] },
    transform: { kind: 'translate', delta: [0, 1, 0] },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.counts.members, 1)
  assert.ok(Array.isArray(result.issues), '成功响应带文档校验 issues')
  assert.equal(store.commands.size, stepsBefore + 1, '一次请求 = 一步撤销')
  assert.deepEqual(pointsOf(store, 6), [
    [0, 1, 4],
    [6, 1, 4],
  ])
  // 原件不动。
  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])
  assert.equal(projectV6(store).supports.length, 2)
  assert.equal(projectV6(store).patterns[0]?.loads.length, 6)

  assert.equal(store.undo(), true)
  assert.equal(projectV6(store).supports.length, 1)
  assert.equal(projectV6(store).patterns[0]?.loads.length, 3)
})

test('clone：options 透传（不复制支座 / 荷载、加入编组）', () => {
  const { service, store } = createHarness()
  const result = cloneRequest(service, {
    targets: { memberIds: [2] },
    options: { copySupports: false, copyLoads: false, addToGroups: true },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.counts.supports, 0)
  assert.equal(result.counts.loads, 0)
  assert.equal(projectV6(store).supports.length, 1)
})

test('clone：未知 id / 空数组 / 非法变换 → 400 形状的字段级 issues，文档不变', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const unknown = cloneRequest(service, { targets: { memberIds: [99] } })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.issues[0]?.field, 'targets.memberIds')
    assert.match(unknown.issues[0]?.message ?? '', /不存在的构件 99/)
  }

  const empty = cloneRequest(service, { targets: { memberIds: [] } })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.issues[0]?.message ?? '', /空数组/)

  const missingTargets = cloneRequest(service, {})
  assert.equal(missingTargets.ok, false)
  if (!missingTargets.ok) assert.equal(missingTargets.issues[0]?.field, 'targets')

  const badDelta = cloneRequest(service, {
    targets: { memberIds: [1] },
    transform: { kind: 'translate', delta: [0, 0] },
  })
  assert.equal(badDelta.ok, false)
  if (!badDelta.ok) assert.equal(badDelta.issues[0]?.field, 'transform.delta')

  const badDryRun = cloneRequest(service, {
    targets: { memberIds: [1] },
    dryRun: 'yes',
  })
  assert.equal(badDryRun.ok, false)
  if (!badDryRun.ok) assert.equal(badDryRun.issues[0]?.field, 'dryRun')

  assert.equal(store.commands.size, stepsBefore, '失败的复制不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('clone：预览会被拒绝的复制（新引入 error）时 blocked 有值且不写文档', () => {
  // 目标文档里已经有一个零长度构件（editable 打开）：复制它 → 新副本的同名
  // error 是"本次新引入"的（subject 不同），预览必须报 blocked。
  const document = baseDocumentV6()
  // v6 坐标写法（含零长度构件）由构造核心落成 v7；零长度在 v7 校验里同样是 error。
  const broken = StructModelStore.open(
    documentV7FromV6Shape({
      ...document,
      members: [
        ...document.members,
        {
          ...frame(7, [
            [0, 0, 0],
            [0, 0, 0],
          ]),
          name: '零长度',
        },
      ],
      nextId: 8,
    }).document,
    { mode: 'editable' },
  )
  const store = broken.store
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const before = projectV6(store)
  const stepsBefore = store.commands.size
  const preview = cloneRequest(service, { targets: { memberIds: [7] }, dryRun: true })
  assert.equal(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.issues))
  if (!preview.ok) return
  assert.ok((preview.blocked ?? []).length > 0, '预览带 blocked 清单')
  assert.match(preview.blocked?.[0]?.code ?? '', /^clone-blocked-/)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)

  const applied = cloneRequest(service, { targets: { memberIds: [7] } })
  assert.equal(applied.ok, false)
  if (!applied.ok) assert.match(applied.issues[0]?.message ?? '', /被拒绝/)
  assert.equal(store.commands.size, stepsBefore)
})

test('array 线性：count 不含原件、dryRun 与执行计数一致、一步撤销', () => {
  const { service, store } = createHarness()
  // 撤销后 `snapshot()` 是 v7 的**投影**：结点荷载 / 支座会按"member id 最小、
  // end 优先 i"重新规范化，和构造时的原始 v6 输入可能不同（v6 形状装不下
  // joint 身份）。逐字段比较撤销结果用 v7 文档。
  const beforeV7 = structuredClone(store.documentV7())
  const before = projectV6(store)
  const command = {
    memberIds: [2],
    kind: 'linear' as const,
    direction: [1, 0, 0] as const,
    spacing: 2,
    count: 3,
    options: { copySupports: false, copyLoads: false },
  }

  const preview = arrayRequest(service, { ...command, dryRun: true })
  assert.equal(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.issues))
  if (!preview.ok) return
  assert.equal(preview.dryRun, true)
  assert.equal(preview.counts.copies, 3)
  assert.equal(preview.counts.members, 3)
  assert.deepEqual(projectV6(store), before, '预览不写文档')

  const applied = arrayRequest(service, command)
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.deepEqual(applied.counts, preview.counts, '预览计数 = 实际计数')
  assert.equal(store.commands.size, 1)
  assert.equal(projectV6(store).members.length, 6)
  // 3 份副本位于 2 / 4 / 6 m；原件不动。
  assert.deepEqual(pointsOf(store, 6), [
    [2, 0, 4],
    [8, 0, 4],
  ])
  assert.deepEqual(pointsOf(store, 7), [
    [4, 0, 4],
    [10, 0, 4],
  ])
  assert.deepEqual(pointsOf(store, 8), [
    [6, 0, 4],
    [12, 0, 4],
  ])
  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV7(), beforeV7, '一次撤销回退整批副本（含 nextId / nextJointId）')
})

test('array 圆形：角度步长 = totalAngle / count（首尾含在总角度内）', () => {
  const { service, store } = createHarness()
  const result = arrayRequest(service, {
    memberIds: [2],
    kind: 'circular',
    center: [0, 0, 4],
    axis: [0, 0, 1],
    totalAngle: 90,
    count: 3,
    options: { copySupports: false, copyLoads: false },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.kind, 'circular')
  assert.equal(result.counts.copies, 3)
  // 30 / 60 / 90°：以 (0,0,4) 为基点、长 6 m。
  for (const [index, id] of [6, 7, 8].entries()) {
    const degrees = (index + 1) * 30
    const radians = (degrees * Math.PI) / 180
    const point = pointsOf(store, id)[1]
    assert.ok(point !== undefined)
    assert.ok(Math.abs((point[0] ?? Number.NaN) - 6 * Math.cos(radians)) <= 1e-9)
    assert.ok(Math.abs((point[1] ?? Number.NaN) - 6 * Math.sin(radians)) <= 1e-9)
  }
})

test('array：数量超限 / 缺 count / 非法 kind / 零间距 → 字段级 issues，文档不变', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const tooMany = arrayRequest(service, {
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
    count: 201,
  })
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) {
    assert.equal(tooMany.issues[0]?.field, 'count')
    assert.match(tooMany.issues[0]?.message ?? '', /超过上限 200/)
  }

  const missingCount = arrayRequest(service, {
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
  })
  assert.equal(missingCount.ok, false)
  if (!missingCount.ok) assert.equal(missingCount.issues[0]?.field, 'count')

  const badKind = arrayRequest(service, { memberIds: [2], kind: 'path', count: 2 })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) assert.equal(badKind.issues[0]?.field, 'kind')

  const zeroSpacing = arrayRequest(service, {
    memberIds: [2],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 0,
    count: 2,
  })
  assert.equal(zeroSpacing.ok, false)
  if (!zeroSpacing.ok) {
    assert.equal(zeroSpacing.issues[0]?.field, 'spacing')
    assert.match(zeroSpacing.issues[0]?.message ?? '', /不能是 0/)
  }

  const unknown = arrayRequest(service, {
    memberIds: [99],
    kind: 'linear',
    direction: [1, 0, 0],
    spacing: 1,
    count: 2,
  })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.issues[0]?.field, 'memberIds')

  assert.equal(store.commands.size, stepsBefore, '失败的阵列不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('历史标签：复制 / 线性阵列 / 圆形阵列（与执行同源）', () => {
  const document = StructModelStore.from(baseDocument()).documentV7()
  assert.equal(
    describeOperation(
      '/api/struct/clone',
      { targets: { memberIds: [2] } },
      document,
    ),
    '复制 1 个构件',
  )
  assert.equal(
    describeOperation(
      '/api/struct/clone',
      { targets: { memberIds: [1, 2] } },
      document,
    ),
    '复制 2 个构件',
  )
  assert.equal(
    describeOperation(
      '/api/struct/array',
      { memberIds: [2], kind: 'linear', direction: [1, 0, 0], spacing: 2, count: 3 },
      document,
    ),
    '线性阵列 3 个副本',
  )
  assert.equal(
    describeOperation(
      '/api/struct/array',
      { memberIds: [2], kind: 'circular', center: [0, 0, 4], axis: [0, 0, 1], totalAngle: 360, count: 4 },
      document,
    ),
    '圆形阵列 4 个副本',
  )
  // 畸形请求体也要给出可读标签（不抛异常、不丢历史）。
  assert.equal(describeOperation('/api/struct/clone', {}, document), '复制')
  assert.equal(describeOperation('/api/struct/array', { kind: 'linear' }, document), '线性阵列')
})
