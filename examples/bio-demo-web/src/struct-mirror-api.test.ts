/**
 * `POST /api/struct/mirror-copy` 的请求层契约（P7.11）。
 *
 * 锁住的决策点：
 *
 * - 成功响应与既有编辑端点同形（`ok` + `action:'mirror-copy'` + `counts` +
 *   `warnings` + `issues`）；`counts.asymmetricMembers` 是非双对称截面的 warning 数；
 * - `dryRun: true` 只算影响预览：不写文档、不占撤销步、预览计数与执行一致；
 * - 一条请求 = 一步撤销，历史标签 `镜像复制 N 个构件`（与执行同一份计数）；
 * - 手性：frame 交换 i/j（支座 / 端部荷载跟着换端）、surface 反转角点序、
 *   solid 显式拒绝（4xx 可操作，文档不变）；
 * - 字段级失败（未知 id / 空数组 / 缺 plane / 零法向 / 非布尔 dryRun）可操作且不改文档；
 * - `blocked` 用 `mirror-blocked-*` 前缀（与 clone / array 区分）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import { CONVENTIONS, FORMAT_VERSION, documentV7FromV6Shape } from '@building-in-one/bio-struct-analysis'
import type {
  FrameSectionDef,
  LoadPattern,
  ProjectDocument,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { mirrorRequest } from './struct-edit.ts'
import type { StructEditService } from './struct-edit.ts'
import { describeOperation } from './struct-history.ts'
import { pointsOf, projectV6 } from './test-support.ts'

const RECT: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const CHANNEL: FrameSectionDef = {
  id: 3,
  name: '槽钢 C200',
  shape: 'channel',
  params: { h: 0.2, b: 0.075, tw: 0.009, tf: 0.011 },
}
const C30 = { id: 2, name: 'C30', kind: 'concrete' as const, E: 3e10, alphaT: 1.2e-5 }

/** 门式刚架 + 锚在梁 i 端的支座 + 引用梁的荷载样式。 */
function baseDocument(): ProjectDocument {
  const support: Support = {
    id: 20,
    target: { kind: 'member-end', member: 2, end: 'i' },
    preset: 'pinned',
  }
  const patterns: readonly LoadPattern[] = [
    {
      id: 21,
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
    name: '镜像复制端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 30,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: RECT.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: RECT.id,
        materialId: C30.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 4,
        kind: 'frame',
        sectionId: RECT.id,
        materialId: C30.id,
        points: [
          [6, 0, 4],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [RECT],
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

/** 文档里第 index 个构件；测试夹具固定有序，缺失是夹具写错了（显式抛错）。 */
function memberAt(document: ProjectDocument, index: number): ProjectDocument['members'][number] {
  const member = document.members[index]
  if (member === undefined) throw new Error(`夹具没有第 ${String(index)} 个构件`)
  return member
}

function createHarness(
  document: ProjectDocument = baseDocument(),
): { service: StructEditService; store: StructModelStore } {
  const store = openStore(document)
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

/** 远离模型的竖直平面 x = −10：副本不会与原有结点重合（避开同结点冲突校验）。 */
const PLANE_X_FAR = { point: [-10, 0, 0], normal: [1, 0, 0] } as const


/** 打开前把 v6 坐标形状夹具构造为 v7（打开只接受 v7）。 */
function openStore(document: ProjectDocument): StructModelStore {
  return StructModelStore.from(documentV7FromV6Shape(document).document)
}

test('mirror 端点：成功响应形状 + 几何反射 + i/j 交换 + 一步撤销', () => {
  const { service, store } = createHarness()
  // 撤销后 `snapshot()` 是 v7 投影（v6 形状装不下 joint 身份，锚点会重新规范化）；
  // 逐字段比较撤销结果用 v7 文档。
  const beforeV7 = structuredClone(store.documentV7())
  const stepsBefore = store.commands.size
  const result = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: PLANE_X_FAR,
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'mirror-copy')
  assert.equal(result.counts.members, 1)
  // 支座锚在原 i 端 → 副本 j 端；荷载 3 条全部复制。
  assert.equal(result.counts.supports, 1)
  assert.equal(result.counts.loads, 3)
  assert.equal(result.counts.asymmetricMembers, 0)
  assert.ok(Array.isArray(result.issues), '成功响应带文档校验 issues')
  assert.equal(store.commands.size, stepsBefore + 1, '一次请求 = 一步撤销')
  assert.equal(store.commands.history().at(-1)?.label, '镜像复制 1 个构件')

  // R(x) = −x − 20：原件 (0,0,4)–(6,0,4) → 副本 i/j 交换 → (−26,0,4)–(−20,0,4)。
  assert.deepEqual(pointsOf(store, 30), [
    [-26, 0, 4],
    [-20, 0, 4],
  ])
  assert.deepEqual(pointsOf(store, 2), [
    [0, 0, 4],
    [6, 0, 4],
  ])
  // v6 视图的支座 id 是**新发**的（v7 的 JointSupport 不存旧 id），所以按锚点
  // 找副本那条，而不是按 id != 原件 id 猜。
  const copySupport = projectV6(store).supports.find(
    (candidate) =>
      candidate.target.kind === 'member-end' && candidate.target.member === 30,
  )
  assert.ok(copySupport !== undefined)
  assert.deepEqual(copySupport.target, { kind: 'member-end', member: 30, end: 'j' })
  const copyNodal = projectV6(store)
    .patterns.flatMap((pattern) => pattern.loads)
    .find((load) => load.member === 30 && load.kind === 'nodal')
  assert.ok(copyNodal !== undefined && copyNodal.kind === 'nodal')
  assert.equal(copyNodal.end, 'j', '节点荷载跟着换端')

  assert.equal(store.undo(), true)
  assert.deepEqual(store.documentV7(), beforeV7)
})

test('mirror dryRun：只算影响预览，不写文档、不占撤销步、计数与执行一致', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size
  const command = { targets: { memberIds: [2] }, plane: PLANE_X_FAR }

  const preview = mirrorRequest(service, { ...command, dryRun: true })
  assert.equal(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.issues))
  if (!preview.ok) return
  assert.equal(preview.action, 'mirror-copy')
  assert.equal(preview.dryRun, true)
  assert.deepEqual(preview.blocked ?? [], [])
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)

  const applied = mirrorRequest(service, command)
  assert.equal(applied.ok, true)
  if (!applied.ok) return
  assert.deepEqual(applied.counts, preview.counts, '预览计数 = 实际计数')
  assert.deepEqual(applied.warnings, preview.warnings)
})

test('mirror：非双对称截面 warning 透传（counts.asymmetricMembers + warnings 原文）', () => {
  const document = baseDocument()
  const { service } = createHarness({
    ...document,
    members: [
      { ...memberAt(document, 1), sectionId: CHANNEL.id },
    ],
    frameSections: [RECT, CHANNEL],
  })
  const result = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: PLANE_X_FAR,
    options: { copySupports: false, copyLoads: false },
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.counts.asymmetricMembers, 1)
  const warnings = result.warnings.join('\n')
  assert.match(warnings, /非双对称/)
  assert.match(warnings, /槽钢 C200/)
  assert.match(warnings, /新建一个镜像截面定义/)
})

test('mirror：平面 / 目标 / 实体内镜像 → 4xx 字段级 issues，文档不变', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const zeroNormal = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: { point: [0, 0, 0], normal: [0, 0, 0] },
  })
  assert.equal(zeroNormal.ok, false)
  if (!zeroNormal.ok) {
    assert.equal(zeroNormal.issues[0]?.field, 'plane.normal')
    assert.match(zeroNormal.issues[0]?.message ?? '', /零向量/)
  }

  const badPoint = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: { point: [0, 0, 'x'], normal: [1, 0, 0] },
  })
  assert.equal(badPoint.ok, false)
  if (!badPoint.ok) {
    assert.equal(badPoint.issues[0]?.field, 'plane.point')
    assert.match(badPoint.issues[0]?.message ?? '', /有限数值/)
  }

  const missingPlane = mirrorRequest(service, { targets: { memberIds: [2] } })
  assert.equal(missingPlane.ok, false)
  if (!missingPlane.ok) {
    assert.equal(missingPlane.issues[0]?.field, 'plane')
    assert.match(missingPlane.issues[0]?.message ?? '', /plane\.point|镜像复制需要/)
  }

  const unknown = mirrorRequest(service, {
    targets: { memberIds: [99] },
    plane: PLANE_X_FAR,
  })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.issues[0]?.field, 'targets.memberIds')
    assert.match(unknown.issues[0]?.message ?? '', /不存在的构件 99/)
  }

  const empty = mirrorRequest(service, { targets: { memberIds: [] }, plane: PLANE_X_FAR })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.issues[0]?.message ?? '', /空数组/)

  const missingTargets = mirrorRequest(service, { plane: PLANE_X_FAR })
  assert.equal(missingTargets.ok, false)
  if (!missingTargets.ok) assert.equal(missingTargets.issues[0]?.field, 'targets')

  const badDryRun = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: PLANE_X_FAR,
    dryRun: 'yes',
  })
  assert.equal(badDryRun.ok, false)
  if (!badDryRun.ok) assert.equal(badDryRun.issues[0]?.field, 'dryRun')

  assert.equal(store.commands.size, stepsBefore, '失败的镜像复制不占撤销步')
  assert.deepEqual(projectV6(store), before)
})

test('mirror：实体内镜像被拒绝（4xx 可操作，文档不变）', () => {
  const document = baseDocument()
  const opened = StructModelStore.open(
    // 断言说明：`vertices` 是 v6 体块几何；这里故意构造类型系统之外的畸形成员，
    // 只为验证镜像端点的 4xx 拒绝，不会进入任何计算路径。
    documentV7FromV6Shape({
      ...document,
      members: [
        {
          id: 7,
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
    } as unknown as ProjectDocument).document,
    { mode: 'editable' },
  )
  const store = opened.store
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const before = projectV6(store)
  const stepsBefore = store.commands.size
  const result = mirrorRequest(service, {
    targets: { memberIds: [7] },
    plane: PLANE_X_FAR,
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.issues[0]?.field, 'targets.memberIds')
    assert.match(result.issues[0]?.message ?? '', /体块|solid/)
    assert.match(result.issues[0]?.message ?? '', /Jacobian/)
  }
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)
})

test('mirror：预览会被拒绝时 blocked 用 mirror-blocked- 前缀且不写文档', () => {
  // 源构件引用不存在的截面（editable 打开）：镜像副本会再引入一个同名 error。
  const document = baseDocument()
  const broken = StructModelStore.open(
    documentV7FromV6Shape({
      ...document,
      members: [{ ...memberAt(document, 1), sectionId: 999 }],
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
  const preview = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: PLANE_X_FAR,
    dryRun: true,
  })
  assert.equal(preview.ok, true, preview.ok ? '' : JSON.stringify(preview.issues))
  if (!preview.ok) return
  assert.ok((preview.blocked ?? []).length > 0, '预览带 blocked 清单')
  assert.match(preview.blocked?.[0]?.code ?? '', /^mirror-blocked-/)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)

  const applied = mirrorRequest(service, {
    targets: { memberIds: [2] },
    plane: PLANE_X_FAR,
  })
  assert.equal(applied.ok, false)
  if (!applied.ok) assert.match(applied.issues[0]?.message ?? '', /被拒绝/)
  assert.equal(store.commands.size, stepsBefore)
})

test('历史标签：镜像复制（与执行同源）', () => {
  const document = openStore(baseDocument()).documentV7()
  assert.equal(
    describeOperation('/api/struct/mirror-copy', { targets: { memberIds: [2] }, plane: PLANE_X_FAR }, document),
    '镜像复制 1 个构件',
  )
  assert.equal(
    describeOperation('/api/struct/mirror-copy', { targets: { memberIds: [1, 2, 4] }, plane: PLANE_X_FAR }, document),
    '镜像复制 3 个构件',
  )
  // 畸形请求体也要给出可读标签（不抛异常、不丢历史）。
  assert.equal(describeOperation('/api/struct/mirror-copy', {}, document), '镜像复制')
})
