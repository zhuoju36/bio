import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import { toV6View } from '@building-in-one/bio-struct-analysis/test-only'
import type {
  CoordinateMemberV8,
  DocumentLoadCase,
  DocumentV8CoordinateSource,
  FrameSection,
  LoadPattern,
  LoadPatternV7,
  ProjectDocument,
  StructMaterial,
  SurfaceSection,
  Support,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import type { LoadService } from './loads.ts'
import {
  caseRequest,
  combinationRequest,
  loadsRequest,
  loadsSnapshot,
  patternRequest,
} from './loads.ts'

/**
 * 测试里的 `LoadService.document()` 是 v8（当前唯一文档出口）；需要"控制点坐标"
 * 这类 v6 可读性断言时，用 `test-only` 的只读投影（不得写回文档）。
 */
function legacyDocument(store: StructModelStore): ProjectDocument {
  return toV6View(store.documentV8())
}

/** 按 id 找荷载样式（`getPattern` 已在 v7 删除，样式在文档里）。 */
function patternOf(store: StructModelStore, id: number): LoadPatternV7 | undefined {
  return store.documentV8().patterns.find((pattern) => pattern.id === id)
}

/**
 * 荷载编辑端点的契约测试。
 *
 * 端口是"浏览器写文档"的唯一路径，所以这里断言的是**用户能看见的决策点**：
 *
 *  - 增 / 改 / 删各自可撤销，下标语义（追加在末尾、删除后前移）；
 *  - 请求信封错误带 `field`（action / patternId / loadIndex / load）；
 *  - store 的语义错误被翻译成带定位的 400：`load.member`、`load.q`、
 *    `load.components.fz`、`pattern.loads[0].member`；
 *  - 删除仍被工况引用的样式**拒绝**并给引用数与工况名；
 *  - 快照原样带出 `patterns[].loads`。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

const COLUMN_SECTION: FrameSection = {
  id: 'sec-4',
  name: '柱 400×400',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-6', shape: 'rect', width: 0.4, height: 0.4 }],
}

// v8 材料对象：E kPa、density kN/m³（ADR-0059 §1）。
const C30: StructMaterial = {
  id: 'mat-6',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3.0e7, nu: 0.2, density: 25 },
}

const SUPPORT: Support = {
  id: 7,
  target: { kind: 'member-end', member: 1, end: 'i' },
  preset: 'fixed',
}

/**
 * 一根柱 + 一个恒载样式（一条线荷载）+ 引用它的工况。
 *
 * 工况是刻意留下的：删除样式的保护要靠"仍被引用"才触发。
 */
function baseDocument(): DocumentV8CoordinateSource {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -30_000 }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
  ]
  return {
    guid: newGuid(),
    name: '荷载编辑端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 12,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: COLUMN_SECTION.id,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION],
    surfaceSections: [],
    solidSections: [],
    materials: [C30],
    groups: [],
    supports: [SUPPORT],
    patterns,
    loadCases,
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
  }
}

function createService(): LoadService & { store: StructModelStore } {
  const store = StructModelStore.from(documentV8FromCoordinates(baseDocument()).document)
  return {
    store,
    document: () => store.documentV8(),
    edit: (mutate) => mutate(store),
  }
}

const SLAB_SECTION: SurfaceSection = {
  id: 'sec-8',
  name: '板 t=200',
  family: 'surface',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-6', shape: 'rect', width: 0.2, height: 0.2 }],
  thickness: 0.2,
}

/** 柱 + 一块 6×4 m 的四角面（温度入口要能落到面构件上）。 */
function surfaceDocument(behavior?: 'shell' | 'plate' | 'membrane' | 'none'): DocumentV8CoordinateSource {
  const base = baseDocument()
  return {
    ...base,
    nextId: 20,
    members: [
      ...base.members,
      {
        id: 2,
        kind: 'surface',
        name: 'S1',
        sectionId: SLAB_SECTION.id,
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 0, 4],
          [0, 0, 4],
        ],
        ...(behavior === undefined ? {} : { surface: { behavior } }),
      },
    ],
    surfaceSections: [SLAB_SECTION],
  }
}

function createSurfaceService(): LoadService & { store: StructModelStore } {
  const store = StructModelStore.from(documentV8FromCoordinates(surfaceDocument()).document)
  return {
    store,
    document: () => store.documentV8(),
    edit: (mutate) => mutate(store),
  }
}

function createServiceFrom(document: DocumentV8CoordinateSource): LoadService & { store: StructModelStore } {
  const store = StructModelStore.from(documentV8FromCoordinates(document).document)
  return {
    store,
    document: () => store.documentV8(),
    edit: (mutate) => mutate(store),
  }
}

/* ─────────────────────────── 快照 ─────────────────────────── */

test('荷载快照：原样带出样式与各自的 loads', () => {
  const service = createService()
  const snapshot = loadsSnapshot(service)
  assert.equal(snapshot.patterns.length, 1)
  assert.equal(snapshot.patterns[0]?.id, 10)
  assert.equal(snapshot.patterns[0]?.loads.length, 1)
  assert.deepEqual(snapshot.patterns[0]?.loads[0], {
    kind: 'line',
    member: 1,
    direction: 'local-v',
    q: -30_000,
  })
})

/* ─────────────────────────── 荷载条目 ─────────────────────────── */

test('加荷载：追加到指定样式并返回下标，可撤销', () => {
  const service = createService()
  const result = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'nodal', joint: 2, components: { fx: 12_000 } },
  })
  assert.deepEqual(result, { ok: true, action: 'add', patternId: 10, loadIndex: 1 })
  assert.equal(patternOf(service.store, 10)?.loads.length, 2)
  assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads[1], {
    kind: 'nodal',
    joint: 2,
    components: { fx: 12_000 },
  })

  assert.equal(service.store.undo(), true, '端点必须走命令栈：Ctrl+Z 能撤销')
  assert.equal(patternOf(service.store, 10)?.loads.length, 1)
})

test('三条独立施加入口写出的节点 / 框架 / 面荷载都走同一撤销 / 重做栈', () => {
  const service = createService()
  const initial = patternOf(service.store, 10)?.loads.length ?? 0
  const shapes = [
    { kind: 'nodal', joint: 2, components: { fz: -50_000 } },
    { kind: 'line', member: 1, direction: 'local-v', q: -10_000 },
    { kind: 'surface', member: 1, direction: 'local-w', q: -2_000 },
  ] as const
  for (const load of shapes) {
    const result = loadsRequest(service, { action: 'add', patternId: 10, load })
    assert.equal(result.ok, true, `${load.kind} 应当保存成功`)
  }
  const afterAdd = patternOf(service.store, 10)?.loads ?? []
  assert.equal(afterAdd.length, initial + shapes.length)
  assert.deepEqual(afterAdd.slice(initial), shapes, '三条荷载形状原样写入文档')

  // 一条用户动作 = 一步历史：三次撤销回到基线，三次重做全部回来。
  for (let index = 0; index < shapes.length; index += 1) {
    assert.equal(service.store.undo(), true, `第 ${index + 1} 次撤销`)
  }
  assert.equal(patternOf(service.store, 10)?.loads.length, initial)
  for (let index = 0; index < shapes.length; index += 1) {
    assert.equal(service.store.redo(), true, `第 ${index + 1} 次重做`)
  }
  assert.deepEqual(patternOf(service.store, 10)?.loads, afterAdd)
})

test('面荷载 transfer：合法设置写入文档；只导荷面选 shell / 非 frames 带分布定位到具体字段', () => {
  const service = createServiceFrom(surfaceDocument())
  const added = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: {
      kind: 'surface',
      member: 2,
      direction: 'gravity',
      q: -10_000,
      transfer: { target: 'frames', distribution: 'one-way' },
    },
  })
  assert.deepEqual(added, { ok: true, action: 'add', patternId: 10, loadIndex: 1 })
  assert.deepEqual(patternOf(service.store, 10)?.loads[1], {
    kind: 'surface',
    member: 2,
    direction: 'gravity',
    q: -10_000,
    transfer: { target: 'frames', distribution: 'one-way' },
  })

  const loadOnly = createServiceFrom(surfaceDocument('none'))
  const shell = loadsRequest(loadOnly, {
    action: 'add',
    patternId: 10,
    load: {
      kind: 'surface',
      member: 2,
      direction: 'gravity',
      q: -10_000,
      transfer: { target: 'shell' },
    },
  })
  assert.equal(shell.ok, false)
  if (!shell.ok) {
    assert.equal(shell.error.field, 'load.transfer.target')
    assert.equal(shell.error.code, 'surface-load-transfer-invalid')
    assert.match(shell.error.message, /只导荷虚面/)
  }
  assert.equal(patternOf(loadOnly.store, 10)?.loads.length, 1, '拒绝不写入')

  const jointsDistribution = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: {
      kind: 'surface',
      member: 2,
      direction: 'gravity',
      q: -10_000,
      transfer: { target: 'joints', distribution: 'two-way' },
    },
  })
  assert.equal(jointsDistribution.ok, false)
  if (!jointsDistribution.ok) {
    assert.equal(jointsDistribution.error.field, 'load.transfer.distribution')
    assert.equal(jointsDistribution.error.code, 'surface-load-transfer-invalid')
    assert.match(jointsDistribution.error.message, /不按板带|不接受 distribution|只有到框架/)
  }
})

test('温度 / 应变荷载：走同一 POST /api/struct/loads 入口，形状原样写入并可撤销', () => {
  const service = createService()
  const initial = patternOf(service.store, 10)?.loads.length ?? 0

  const temperature = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'temperature', member: 1, dtUniform: 20, dtGradient: 5, alpha: 1.2e-5 },
  })
  assert.equal(temperature.ok, true, JSON.stringify(temperature))
  const strain = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'strain', member: 1, eps0: -5e-4 },
  })
  assert.equal(strain.ok, true, JSON.stringify(strain))

  assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads.slice(initial), [
    { kind: 'temperature', member: 1, dtUniform: 20, dtGradient: 5, alpha: 1.2e-5 },
    { kind: 'strain', member: 1, eps0: -5e-4 },
  ])

  // 温度 / 应变各一步历史：两次撤销回到基线，两次重做全回来。
  assert.equal(service.store.undo(), true)
  assert.equal(service.store.undo(), true)
  assert.equal(patternOf(service.store, 10)?.loads.length, initial)
  assert.equal(service.store.redo(), true)
  assert.equal(service.store.redo(), true)
  assert.equal(patternOf(service.store, 10)?.loads.length, initial + 2)
})

test('面应变荷载：add / update 走 POST，eps 三分量原样写入并可编辑', () => {
  const service = createSurfaceService()
  const added = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'strain', member: 2, eps: [1e-3, -2e-4, 5e-5] },
  })
  assert.equal(added.ok, true, JSON.stringify(added))
  if (added.ok && added.action === 'add') {
    assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads.at(-1), {
      kind: 'strain',
      member: 2,
      eps: [1e-3, -2e-4, 5e-5],
    })
    const updated = loadsRequest(service, {
      action: 'update',
      patternId: 10,
      loadIndex: added.loadIndex,
      load: { kind: 'strain', member: 2, eps: [0, 0, 1e-4] },
    })
    assert.equal(updated.ok, true, JSON.stringify(updated))
    assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads.at(-1), {
      kind: 'strain',
      member: 2,
      eps: [0, 0, 1e-4],
    })
  }
  // 纯弯板入口拒绝（与派生 / 内核同一能力边界）。
  const plateService = createServiceFrom(surfaceDocument('plate'))
  const rejected = loadsRequest(plateService, {
    action: 'add',
    patternId: 10,
    load: { kind: 'strain', member: 2, eps: [1e-3, 0, 0] },
  })
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error.message, /纯弯板/)
})

test('温度 / 面应变：apply 都可以落到面构件（surfaceIds）', () => {
  const service = createSurfaceService()
  // 面 / 壳温度已经是端到端能力（文档 → 派生 → 内核 setElementTemperature）：
  // 服务端不能再用"只接受框架 / 体块"把面目标静默过滤掉。
  const temperature = loadsRequest(service, {
    action: 'apply',
    patternId: 10,
    load: { kind: 'temperature', dtUniform: 20, dtGradient: 5, alpha: 1.2e-5 },
    targets: { memberIds: [], surfaceIds: [2] },
    mode: 'append',
  })
  assert.equal(temperature.ok, true, JSON.stringify(temperature))
  if (temperature.ok && temperature.action === 'apply') {
    assert.equal(temperature.applied, 1, '面构件必须真的成为温度荷载目标')
    assert.deepEqual(temperature.skipped, [], '面构件不再被当作不兼容目标')
  }
  assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads.at(-1), {
    kind: 'temperature',
    member: 2,
    dtUniform: 20,
    dtGradient: 5,
    alpha: 1.2e-5,
  })

  // 面应变：内核 setElementInitialStrain2D 已接通壳 / 膜，服务端接受 eps 形态。
  const strain = loadsRequest(service, {
    action: 'apply',
    patternId: 10,
    load: { kind: 'strain', eps: [1e-3, -2e-4, 0] },
    targets: { memberIds: [], surfaceIds: [2] },
    mode: 'append',
  })
  assert.equal(strain.ok, true, JSON.stringify(strain))
  if (strain.ok && strain.action === 'apply') {
    assert.equal(strain.applied, 1, '面构件必须真的成为面应变目标')
    assert.deepEqual(strain.skipped, [])
  }
  assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads.at(-1), {
    kind: 'strain',
    member: 2,
    eps: [1e-3, -2e-4, 0],
  })

  // 纯弯板（behavior = plate）没有膜自由度：服务端在目标层就跳过并给出原因。
  const plateService = createServiceFrom(surfaceDocument('plate'))
  const plate = loadsRequest(plateService, {
    action: 'apply',
    patternId: 10,
    load: { kind: 'strain', eps: [1e-3, 0, 0] },
    targets: { memberIds: [], surfaceIds: [2] },
    mode: 'append',
  })
  assert.equal(plate.ok, false)
  if (!plate.ok) {
    assert.equal(plate.error.code, 'load-no-targets')
    assert.match(plate.error.message, /surface/)
    assert.match(plate.error.message, /strain/)
  }
})

test('温度荷载：只导荷面 / 三角面不作为 apply 目标（与客户端过滤同一口径）', () => {
  const base = surfaceDocument()
  const loadOnly = {
    ...base,
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, surface: { behavior: 'none' as const } } : member,
    ),
  }
  const loadOnlyResult = loadsRequest(createServiceFrom(loadOnly), {
    action: 'apply',
    patternId: 10,
    load: { kind: 'temperature', dtUniform: 20, alpha: 1.2e-5 },
    targets: { memberIds: [], surfaceIds: [2] },
  })
  assert.equal(loadOnlyResult.ok, false)
  if (!loadOnlyResult.ok) {
    assert.equal(loadOnlyResult.error.code, 'load-no-targets')
    assert.match(loadOnlyResult.error.message, /不接受 temperature/)
  }

  const triangle = {
    ...base,
    members: base.members.map((member): CoordinateMemberV8 =>
      member.id === 2
        ? {
            ...member,
            points: [
              [0, 0, 0],
              [6, 0, 4],
            ],
            corners: [
              [0, 0, 0],
              [6, 0, 0],
              [6, 0, 4],
            ],
          }
        : member,
    ),
  }
  const triangleResult = loadsRequest(createServiceFrom(triangle), {
    action: 'apply',
    patternId: 10,
    load: { kind: 'temperature', dtUniform: 20, alpha: 1.2e-5 },
    targets: { memberIds: [], surfaceIds: [2] },
  })
  assert.equal(triangleResult.ok, false)
  if (!triangleResult.ok) {
    assert.equal(triangleResult.error.code, 'load-no-targets')
    assert.match(triangleResult.error.message, /不接受 temperature/)
  }
})

test('温度 / 应变荷载：字段错误被翻成带定位的 400（load.dtUniform / load.eps0）', () => {
  const service = createService()
  const zeroTemperature = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'temperature', member: 1, dtUniform: 0 },
  })
  assert.equal(zeroTemperature.ok, false)
  if (!zeroTemperature.ok) {
    assert.equal(zeroTemperature.error.field, 'load.dtUniform')
    assert.match(zeroTemperature.error.message, /dtUniform/)
  }

  const zeroStrain = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'strain', member: 1, eps0: 0 },
  })
  assert.equal(zeroStrain.ok, false)
  if (!zeroStrain.ok) {
    assert.equal(zeroStrain.error.field, 'load.eps0')
    assert.match(zeroStrain.error.message, /eps0/)
  }
})

test('改荷载：只替换目标下标，其它条目不动', () => {
  const service = createService()
  loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'global-X', q: 5_000 },
  })
  const before = patternOf(service.store, 10)?.loads ?? []

  const result = loadsRequest(service, {
    action: 'update',
    patternId: 10,
    loadIndex: 0,
    load: { kind: 'line', member: 1, direction: 'local-v', q: -15_000 },
  })
  assert.deepEqual(result, { ok: true, action: 'update', patternId: 10, loadIndex: 0 })
  const after = patternOf(service.store, 10)?.loads ?? []
  assert.equal(after.length, 2)
  assert.deepEqual(after[0], { kind: 'line', member: 1, direction: 'local-v', q: -15_000 })
  assert.deepEqual(after[1], before[1], '下标 1 不动')
})

test('删荷载：后面的条目前移，撤销恢复原数组', () => {
  const service = createService()
  loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'nodal', joint: 2, components: { fx: 12_000 } },
  })
  const before = patternOf(service.store, 10)?.loads ?? []

  const result = loadsRequest(service, { action: 'remove', patternId: 10, loadIndex: 0 })
  assert.deepEqual(result, { ok: true, action: 'remove', patternId: 10, loadIndex: 0 })
  const after = patternOf(service.store, 10)?.loads ?? []
  assert.equal(after.length, 1)
  assert.deepEqual(after[0], before[1], '原第 2 条前移到下标 0')

  service.store.undo()
  assert.deepEqual(patternOf(service.store, 10)?.loads, before)
})

test('请求信封：action / patternId / loadIndex / load 各自带定位', () => {
  const service = createService()

  const missingAction = loadsRequest(service, { patternId: 10 })
  assert.equal(missingAction.ok, false)
  if (!missingAction.ok) {
    assert.equal(missingAction.error.field, 'action')
    assert.match(missingAction.error.message, /add \/ update \/ remove/)
  }

  const badPattern = loadsRequest(service, { action: 'add', patternId: 0, load: {} })
  assert.equal(badPattern.ok, false)
  if (!badPattern.ok) {
    assert.equal(badPattern.error.field, 'patternId')
    assert.match(badPattern.error.message, /不是正整数/)
  }

  const badIndex = loadsRequest(service, { action: 'remove', patternId: 10, loadIndex: -1 })
  assert.equal(badIndex.ok, false)
  if (!badIndex.ok) {
    assert.equal(badIndex.error.field, 'loadIndex')
    assert.match(badIndex.error.message, /非负整数/)
  }

  const missingLoad = loadsRequest(service, { action: 'add', patternId: 10 })
  assert.equal(missingLoad.ok, false)
  if (!missingLoad.ok) {
    assert.equal(missingLoad.error.field, 'load')
    assert.match(missingLoad.error.message, /必须是对象/)
  }

  const notObject = loadsRequest(service, null)
  assert.equal(notObject.ok, false)
  if (!notObject.ok) assert.equal(notObject.error.field, 'body')
})

test('语义校验：样式不存在 / 构件不存在 / 数值非有限都翻成带 field 的 400', () => {
  const service = createService()

  const missingPattern = loadsRequest(service, {
    action: 'add',
    patternId: 999,
    load: { kind: 'line', member: 1, direction: 'local-v', q: -1 },
  })
  assert.equal(missingPattern.ok, false)
  if (!missingPattern.ok) {
    assert.equal(missingPattern.error.code, 'pattern-missing')
    assert.equal(missingPattern.error.field, 'patternId')
    assert.match(missingPattern.error.message, /荷载样式 #999 不存在/)
  }

  const missingMember = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 999, direction: 'local-v', q: -1 },
  })
  assert.equal(missingMember.ok, false)
  if (!missingMember.ok) {
    assert.equal(missingMember.error.code, 'load-target-missing')
    assert.equal(missingMember.error.field, 'load.member')
    assert.match(missingMember.error.message, /构件 #999 不存在/)
  }

  const badMagnitude = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'local-v', q: Number.NaN },
  })
  assert.equal(badMagnitude.ok, false)
  if (!badMagnitude.ok) {
    assert.equal(badMagnitude.error.field, 'load.q')
    assert.match(badMagnitude.error.message, /q=NaN/)
  }

  const badComponent = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: {
      kind: 'nodal',
      joint: 1,
      components: { fz: Number.POSITIVE_INFINITY },
    },
  })
  assert.equal(badComponent.ok, false)
  if (!badComponent.ok) {
    assert.equal(badComponent.error.field, 'load.components.fz')
    assert.match(badComponent.error.message, /components\.fz=Infinity/)
  }

  const badDirection = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'up', q: -1 },
  })
  assert.equal(badDirection.ok, false)
  if (!badDirection.ok) {
    assert.equal(badDirection.error.field, 'load.direction')
    assert.match(badDirection.error.message, /direction="up"/)
  }

  const badIndex = loadsRequest(service, {
    action: 'update',
    patternId: 10,
    loadIndex: 9,
    load: { kind: 'line', member: 1, direction: 'local-v', q: -1 },
  })
  assert.equal(badIndex.ok, false)
  if (!badIndex.ok) {
    assert.equal(badIndex.error.code, 'load-index-invalid')
    assert.equal(badIndex.error.field, 'loadIndex')
    assert.match(badIndex.error.message, /荷载下标 9 越界（该样式有 1 条）/)
  }

  // 所有失败都不得写文档。
  assert.equal(patternOf(service.store, 10)?.loads.length, 1)
})

/* ─────────────────────────── 荷载样式 ─────────────────────────── */

test('新建样式：写入 loads 并返回新 id', () => {
  const service = createService()
  const result = patternRequest(service, {
    action: 'create',
    pattern: {
      name: '风载',
      kind: 'wind',
      loads: [{ kind: 'line', member: 1, direction: 'global-X', q: 8_000 }],
    },
  })
  assert.deepEqual(result, { ok: true, action: 'create', patternId: 12 })
  const pattern = patternOf(service.store, 12)
  assert.equal(pattern?.name, '风载')
  assert.equal(pattern?.loads.length, 1)
  assert.equal(loadsSnapshot(service).patterns.length, 2)
})

test('改样式：整条替换（名称 / 种类 / 自重系数 / 荷载），可撤销', () => {
  const service = createService()
  const before = patternOf(service.store, 10)
  const result = patternRequest(service, {
    action: 'update',
    patternId: 10,
    pattern: {
      name: '恒载（改）',
      kind: 'dead',
      selfWeightMultiplier: 1,
      loads: [{ kind: 'nodal', joint: 1, components: { fz: -60_000 } }],
    },
  })
  assert.deepEqual(result, { ok: true, action: 'update', patternId: 10 })
  assert.equal(patternOf(service.store, 10)?.name, '恒载（改）')
  assert.equal(patternOf(service.store, 10)?.selfWeightMultiplier, 1)
  assert.equal(patternOf(service.store, 10)?.loads.length, 1)

  assert.equal(service.store.undo(), true)
  assert.deepEqual(patternOf(service.store, 10), before)
})

test('改样式：省略 loads 时保留当前荷载，只更新名称 / 种类 / 自重系数', () => {
  const service = createService()
  const before = patternOf(service.store, 10)
  assert.ok(before)
  assert.ok(before.loads.length > 0, '夹具必须带至少一条荷载，才能证明不会被清空')

  const result = patternRequest(service, {
    action: 'update',
    patternId: 10,
    pattern: { name: '恒载（只改元数据）', kind: 'live', selfWeightMultiplier: 2 },
  })
  assert.deepEqual(result, { ok: true, action: 'update', patternId: 10 })
  const after = patternOf(service.store, 10)
  assert.equal(after?.name, '恒载（只改元数据）')
  assert.equal(after?.kind, 'live')
  assert.equal(after?.selfWeightMultiplier, 2)
  assert.deepEqual(after?.loads, before.loads, '未提交 loads 时绝不能清空或覆盖文档里的荷载')

  const nullLoads = patternRequest(service, {
    action: 'update',
    patternId: 10,
    pattern: { name: '恒载（坏荷载）', kind: 'live', loads: null },
  })
  assert.equal(nullLoads.ok, false, '显式传入非数组 loads 仍必须报错，不能当成省略')
  if (!nullLoads.ok) {
    assert.equal(nullLoads.error.field, 'pattern.loads')
  }
})

test('删样式：仍被工况引用时拒绝并给引用数与工况名；删未被引用的可以', () => {
  const service = createService()
  const blocked = patternRequest(service, { action: 'remove', patternId: 10 })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.error.code, 'pattern-in-use')
    assert.equal(blocked.error.field, 'patternId')
    assert.match(blocked.error.message, /仍被 1 处引用：工况「恒载」/)
  }
  assert.ok(patternOf(service.store, 10), '拒绝删除后样式必须原样保留')

  const created = patternRequest(service, {
    action: 'create',
    pattern: { name: '待删', kind: 'live', loads: [] },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const removed = patternRequest(service, { action: 'remove', patternId: created.patternId })
  assert.deepEqual(removed, { ok: true, action: 'remove', patternId: created.patternId })
  assert.equal(patternOf(service.store, created.patternId), undefined)
})

test('样式信封：名称 / 自重系数 / loads 形状都带 field', () => {
  const service = createService()

  const emptyName = patternRequest(service, {
    action: 'create',
    pattern: { name: '  ', kind: 'dead', loads: [] },
  })
  assert.equal(emptyName.ok, false)
  if (!emptyName.ok) {
    assert.equal(emptyName.error.field, 'pattern.name')
    assert.match(emptyName.error.message, /名称必须是非空字符串/)
  }

  const badMultiplier = patternRequest(service, {
    action: 'create',
    pattern: { name: '自重', kind: 'dead', selfWeightMultiplier: -1, loads: [] },
  })
  assert.equal(badMultiplier.ok, false)
  if (!badMultiplier.ok) {
    assert.equal(badMultiplier.error.field, 'pattern.selfWeightMultiplier')
  }

  const badLoads = patternRequest(service, {
    action: 'create',
    pattern: { name: '坏样式', kind: 'dead', loads: '一条' },
  })
  assert.equal(badLoads.ok, false)
  if (!badLoads.ok) {
    assert.equal(badLoads.error.field, 'pattern.loads')
    assert.match(badLoads.error.message, /loads 必须是数组/)
  }

  const badAction = patternRequest(service, { action: 'purge', patternId: 10 })
  assert.equal(badAction.ok, false)
  if (!badAction.ok) {
    assert.equal(badAction.error.field, 'action')
    assert.match(badAction.error.message, /create \/ update \/ remove/)
  }

  const missingPattern = patternRequest(service, {
    action: 'update',
    patternId: 999,
    pattern: { name: 'x', kind: 'dead', loads: [] },
  })
  assert.equal(missingPattern.ok, false)
  if (!missingPattern.ok) {
    assert.equal(missingPattern.error.code, 'pattern-missing')
    assert.equal(missingPattern.error.field, 'patternId')
  }
})

test('样式 / 工况 / 组合端点兼容 delete 动作别名与 id/name 主键别名（B-12③）', () => {
  const service = createService()
  // 主键别名：pattern 用 id（而不是 patternId）；动作别名 delete→remove。
  // 恒载样式仍被工况引用，所以先走 update（用 name 定位）再删。
  const updated = patternRequest(service, {
    action: 'update',
    name: '恒载',
    pattern: { name: '恒载', kind: 'dead', loads: [] },
  })
  assert.deepEqual(updated, { ok: true, action: 'update', patternId: 10 })

  const created = patternRequest(service, {
    action: 'create',
    pattern: { name: '待删别名', kind: 'live', loads: [] },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const removedByAlias = patternRequest(service, { action: 'delete', name: '待删别名' })
  assert.deepEqual(removedByAlias, { ok: true, action: 'remove', patternId: created.patternId })
  const removedById = patternRequest(service, { action: 'delete', id: created.patternId })
  assert.equal(removedById.ok, false, '已经删掉的样式再删应显式报 missing')
  const missingByName = patternRequest(service, { action: 'delete', name: '不存在的样式' })
  assert.equal(missingByName.ok, false)
  if (!missingByName.ok) {
    assert.equal(missingByName.error.code, 'pattern-missing')
    assert.equal(missingByName.error.field, 'name')
    assert.match(missingByName.error.message, /不存在的样式/)
  }

  // 组合：name 作为 combinationName 的别名；先建一条再删（工况还在）。
  const comboCreated = combinationRequest(service, {
    action: 'create',
    combination: { name: '标准组合', kind: 'linear-add', factors: { 恒载: 1 } },
  })
  assert.equal(comboCreated.ok, true)
  const comboRemoved = combinationRequest(service, { action: 'delete', name: '标准组合' })
  assert.deepEqual(comboRemoved, { ok: true, action: 'remove', combinationName: '标准组合' })

  // 工况：name / id 作为 caseName 的别名，delete 作为 remove 的别名。
  const caseUpdated = caseRequest(service, { action: 'update', name: '恒载', loadCase: { name: '恒载' } })
  assert.equal(caseUpdated.ok, true)
  const caseRemoved = caseRequest(service, { action: 'delete', id: '恒载' })
  assert.deepEqual(caseRemoved, { ok: true, action: 'remove', caseName: '恒载' })
})

test('新建样式：其中的每条荷载都走与 addLoad 相同的入口守卫（field 指到下标）', () => {
  const service = createService()
  const result = patternRequest(service, {
    action: 'create',
    pattern: {
      name: '带坏荷载的样式',
      kind: 'wind',
      loads: [{ kind: 'line', member: 999, direction: 'global-X', q: 8_000 }],
    },
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.field, 'pattern.loads[0].member')
    assert.match(result.error.message, /构件 #999 不存在/)
  }
  assert.equal(
    service.store.documentV8().patterns.some((candidate) => candidate.name === '带坏荷载的样式'),
    false,
    '逐条校验失败时不得留下半截样式',
  )
})

/* ─────────────────────────── 工况 / 组合 ─────────────────────────── */

test('新建工况：名称 + 样式名引用（含系数），可撤销', () => {
  const service = createService()
  // 先造第二个样式，才能验证"同一工况引用多个样式"。
  const created = patternRequest(service, {
    action: 'create',
    pattern: { name: '风载', kind: 'wind', loads: [{ kind: 'line', member: 1, direction: 'local-v', q: 5_000 }] },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const result = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '恒+风',
      loads: [
        { pattern: '恒载', factor: 1 },
        { pattern: '风载', factor: 0.6 },
      ],
    },
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.caseName, '恒+风')
  assert.equal(service.store.cases().length, 2)
  assert.deepEqual(service.store.getCase('恒+风')?.loads, [
    { pattern: '恒载', factor: 1 },
    { pattern: '风载', factor: 0.6 },
  ])

  service.store.undo()
  assert.equal(service.store.getCase('恒+风'), undefined)
})

test('工况：空名称 / 空引用 / 悬空样式 / 坏系数都被拒绝，并带字段定位', () => {
  const service = createService()

  const emptyName = caseRequest(service, {
    action: 'create',
    loadCase: { name: ' ', loads: [{ pattern: '恒载', factor: 1 }] },
  })
  assert.equal(emptyName.ok, false)
  if (!emptyName.ok) assert.equal(emptyName.error.field, 'case.name')

  const emptyRefs = caseRequest(service, {
    action: 'create',
    loadCase: { name: '空', loads: [] },
  })
  assert.equal(emptyRefs.ok, false)
  if (!emptyRefs.ok) assert.equal(emptyRefs.error.field, 'case.loads')

  // 悬空引用由 store 的 addCase 报错；端点把字段指到引用清单。
  const missing = caseRequest(service, {
    action: 'create',
    loadCase: { name: '坏', loads: [{ pattern: '不存在的样式', factor: 1 }] },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.error.code, 'case-invalid')
    assert.equal(missing.error.field, 'case.loads')
    assert.match(missing.error.message, /不存在的荷载样式/)
  }

  const badFactor = caseRequest(service, {
    action: 'create',
    loadCase: { name: '坏系数', loads: [{ pattern: '恒载', factor: Number.NaN }] },
  })
  assert.equal(badFactor.ok, false)
  if (!badFactor.ok) assert.equal(badFactor.error.field, 'case.loads[0].factor')
})

test('删除工况：仍被组合引用时拒绝并给引用数与组合名', () => {
  const service = createService()
  const combination = combinationRequest(service, {
    action: 'create',
    combination: { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } },
  })
  assert.equal(combination.ok, true)

  const blocked = caseRequest(service, { action: 'remove', caseName: '恒载' })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.error.code, 'case-in-use')
    assert.equal(blocked.error.field, 'caseName')
    assert.match(blocked.error.message, /仍被 1 个荷载组合/)
  }

  // 先删组合，再删工况即可；两者都走命令栈。
  const removedCombination = combinationRequest(service, {
    action: 'remove',
    combinationName: '基本组合',
  })
  assert.deepEqual(removedCombination, { ok: true, action: 'remove', combinationName: '基本组合' })
  const removedCase = caseRequest(service, { action: 'remove', caseName: '恒载' })
  assert.deepEqual(removedCase, { ok: true, action: 'remove', caseName: '恒载' })
  assert.equal(service.store.getCase('恒载'), undefined)
})

test('组合：新建 / 修改 / 删除都走 edit()，种类非法时带字段定位', () => {
  const service = createService()
  const created = combinationRequest(service, {
    action: 'create',
    combination: { name: '标准组合', kind: 'linear-add', factors: { 恒载: 1 } },
  })
  assert.deepEqual(created, { ok: true, action: 'create', combinationName: '标准组合' })
  assert.equal(service.store.getCombination('标准组合')?.kind, 'linear-add')

  const updated = combinationRequest(service, {
    action: 'update',
    combinationName: '标准组合',
    combination: { name: '标准组合（改）', kind: 'envelope', factors: { 恒载: 0.8 } },
  })
  assert.deepEqual(updated, { ok: true, action: 'update', combinationName: '标准组合（改）' })
  assert.equal(service.store.getCombination('标准组合（改）')?.name, '标准组合（改）')
  assert.deepEqual(service.store.getCombination('标准组合（改）')?.factors, { 恒载: 0.8 })

  const badKind = combinationRequest(service, {
    action: 'create',
    combination: { name: '坏', kind: 'ultimate', factors: { 恒载: 1 } },
  })
  assert.equal(badKind.ok, false)
  if (!badKind.ok) {
    assert.equal(badKind.error.code, 'combination-invalid')
    assert.equal(badKind.error.field, 'combination.kind')
  }

  const emptyFactors = combinationRequest(service, {
    action: 'create',
    combination: { name: '空', kind: 'linear-add', factors: {} },
  })
  assert.equal(emptyFactors.ok, false)
  if (!emptyFactors.ok) assert.equal(emptyFactors.error.field, 'combination.factors')

  const removed = combinationRequest(service, {
    action: 'remove',
    combinationName: '标准组合（改）',
  })
  assert.deepEqual(removed, { ok: true, action: 'remove', combinationName: '标准组合（改）' })
  assert.equal(service.store.getCombination('标准组合（改）'), undefined)
})

test('改工况：请求体没带的类型 / 时程荷载必须保留（不静默抹掉），改名被明确拒绝', () => {
  const service = createService()
  // 把工况 10 改成时程工况并挂一条时程荷载：编辑端点只改荷载时不能把它抹掉。
  service.store.updateCase('恒载', {
    name: '恒载',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      loads: [{ node: 1, dof: 2, kind: 'const', a: -1_000 }],
    },
  })

  const updated = caseRequest(service, {
    action: 'update',
    caseName: '恒载',
    loadCase: { name: '恒载', loads: [{ pattern: '恒载', factor: 1 }] },
  })
  assert.equal(updated.ok, true)
  const stored = service.store.getCase('恒载')
  assert.equal(stored?.type, 'time-history')
  assert.deepEqual(stored?.spec, {
    type: 'time-history',
    linearity: 'linear',
    method: 'direct',
    dt: 0.01,
    steps: 100,
    loads: [{ node: 1, dof: 2, kind: 'const', a: -1_000 }],
  })

  // v4 的工况名是引用键：端点不提供"隐式改名"。
  const renamed = caseRequest(service, {
    action: 'update',
    caseName: '恒载',
    loadCase: { name: '恒载（改名）', loads: [{ pattern: '恒载', factor: 1 }] },
  })
  assert.equal(renamed.ok, false)
  if (!renamed.ok) assert.match(renamed.error.message, /不支持直接改工况名/)
})

test('组合：规范类别 category 可与 kind 并列写入，未知类别被拒绝并定位字段', () => {
  const service = createService()
  const created = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '标准组合',
      kind: 'envelope',
      category: 'characteristic',
      factors: { 恒载: 1 },
    },
  })
  assert.deepEqual(created, { ok: true, action: 'create', combinationName: '标准组合' })
  const stored = service.store.getCombination('标准组合')
  assert.equal(stored?.kind, 'envelope')
  assert.equal(stored?.category, 'characteristic')

  // 未声明类别 = 未分类：不补默认值（不替用户猜规范口径）。
  const unclassified = combinationRequest(service, {
    action: 'create',
    combination: { name: '未分类', kind: 'linear-add', factors: { 恒载: 1 } },
  })
  assert.equal(unclassified.ok, true)
  assert.equal(service.store.getCombination('未分类')?.category, undefined)

  const bad = combinationRequest(service, {
    action: 'create',
    combination: { name: '坏类别', kind: 'linear-add', category: 'ultimate', factors: { 恒载: 1 } },
  })
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.equal(bad.error.code, 'combination-invalid')
    assert.equal(bad.error.field, 'combination.category')
    assert.match(bad.error.message, /规范类别/)
  }
})

test('B-09 组合：responseSpectrumRule 与 frequent 类别经工作台保存 / 回写；0.85 方向不满足拒绝', () => {
  const rsaCase = (name: string, dir: 0 | 1) => ({
    name,
    type: 'response-spectrum' as const,
    spec: {
      type: 'response-spectrum' as const,
      modalCase: '模态',
      spectrumId: 11,
      combination: 'srss' as const,
      damping: 0.05,
      directions: [{ dir }],
    },
  })
  const base = baseDocument()
  const service = createServiceFrom({
    ...base,
    nextId: 20,
    responseSpectra: [
      {
        id: 11,
        name: '测试谱',
        points: [
          { period: 0.1, value: 1 },
          { period: 2, value: 0.5 },
        ],
        damping: 0.05,
        unit: 'm/s²',
      },
    ],
    loadCases: [
      ...base.loadCases,
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
      },
      rsaCase('谱X', 0),
      rsaCase('谱X2', 0),
      rsaCase('谱Y', 1),
    ],
  } as unknown as DocumentV8CoordinateSource)

  const created = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '双向地震',
      kind: 'linear-add',
      category: 'frequent',
      responseSpectrumRule: 'srss-0.85',
      factors: { 谱X: 1.4, 谱Y: 1.4 },
    },
  })
  assert.deepEqual(created, { ok: true, action: 'create', combinationName: '双向地震' })
  const stored = service.store.getCombination('双向地震')
  assert.equal(stored?.category, 'frequent')
  assert.equal(stored?.responseSpectrumRule, 'srss-0.85')

  const updated = combinationRequest(service, {
    action: 'update',
    combinationName: '双向地震',
    combination: {
      name: '双向地震',
      kind: 'linear-add',
      category: 'frequent',
      responseSpectrumRule: 'srss',
      factors: { 谱X: 1.4, 谱Y: 1.4 },
    },
  })
  assert.equal(updated.ok, true)
  assert.equal(service.store.getCombination('双向地震')?.responseSpectrumRule, 'srss')

  const badShape = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '坏规则',
      kind: 'linear-add',
      responseSpectrumRule: 'magic',
      factors: { 谱X: 1 },
    },
  })
  assert.equal(badShape.ok, false)
  if (!badShape.ok) {
    assert.equal(badShape.error.code, 'combination-invalid')
    assert.equal(badShape.error.field, 'combination.responseSpectrumRule')
  }

  const preReduced = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '预折减',
      kind: 'linear-add',
      responseSpectrumRule: 'srss-0.85',
      factors: { 谱X: 1.4, 谱Y: 1.19 },
    },
  })
  assert.equal(preReduced.ok, false)
  if (!preReduced.ok) {
    assert.equal(preReduced.error.code, 'combination-invalid')
    assert.match(preReduced.error.message, /同一基准系数|不要先把 0\.85 乘进 factors/)
  }

  const badPair = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '同向双向',
      kind: 'linear-add',
      responseSpectrumRule: 'srss-0.85',
      factors: { 谱X: 1.4, 谱X2: 1.4 },
    },
  })
  // 两个来源都是 X 向：0.85 要求一个 X、一个 Y，不能同向。
  assert.equal(badPair.ok, false)
  if (!badPair.ok) {
    assert.equal(badPair.error.code, 'combination-invalid')
    assert.match(badPair.error.message, /不能同向|一个 X 向、一个 Y 向/)
  }
})

/* ───────────── 校验前置：候选文档不允许引入新的 error ───────────── */

test('新建工况：参考工况不存在 / 阶数非正整数 / 混类续算被拒绝；线性↔线性续算放行（P4）', () => {
  const service = createService()

  // 模态阶数必须是正整数：0 会让求解器提取不出振型。
  const zeroModes = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '模态',
      type: 'modal',
      spec: { type: 'modal', numModes: 0, massSource: 'dead', method: 'eigen' },
    },
  })
  assert.equal(zeroModes.ok, false)
  if (!zeroModes.ok) {
    assert.equal(zeroModes.error.field, 'case.spec')
    assert.match(zeroModes.error.message, /numModes/)
  }

  // 屈曲的参考工况必须存在：悬空引用会让"屈曲因子 = 临界荷载 ÷ 参考荷载"没有分母。
  const danglingReference = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 2, referenceCase: '不存在的工况' },
    },
  })
  assert.equal(danglingReference.ok, false)
  if (!danglingReference.ok) {
    assert.match(danglingReference.error.message, /不存在的工况/)
    assert.equal(danglingReference.error.field, 'case.spec')
  }

  // 线性静力续算**线性静力**是合法的（P4：累计荷载 + 一次线性求解，
  // 与一次加载到终态逐位等价）；新建端点必须放行，否则用户建不出线性链。
  const linearContinuation = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '线性续算',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 0.5 }],
      continuesFrom: '恒载',
      spec: { type: 'linear-static' },
    },
  })
  assert.equal(linearContinuation.ok, true)
  assert.ok(service.store.getCase('线性续算') !== undefined)

  // 但**从非线性静力末态**线性续算是 error：线性求解没有那个状态的切线刚度 /
  // 内力向量入口（ADR-0024 §3）。错误必须定位到 continuesFrom 字段。
  caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '非线性',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 20,
        loadApplication: 'full',
      },
    },
  })
  assert.ok(service.store.getCase('非线性') !== undefined)
  const illegalContinuation = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '非法续算',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      continuesFrom: '非线性',
      spec: { type: 'linear-static' },
    },
  })
  assert.equal(illegalContinuation.ok, false)
  if (!illegalContinuation.ok) {
    assert.equal(illegalContinuation.error.field, 'case.continuesFrom')
  }

  // 失败不能留下半条工况。
  assert.equal(service.store.getCase('模态'), undefined)
  assert.equal(service.store.getCase('屈曲'), undefined)
  assert.equal(service.store.getCase('非法续算'), undefined)
})

test('新建组合：linear-add 引用非线性工况是 error（就地拒绝，不给 warning 放行）', () => {
  const service = createService()
  const nonlinear = caseRequest(service, {
    action: 'create',
    loadCase: {
      name: '非线性',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-6,
        maxIterations: 50,
        loadApplication: 'full',
      },
    },
  })
  assert.equal(nonlinear.ok, true)

  const linearAdd = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '线性叠加',
      kind: 'linear-add',
      category: 'fundamental',
      factors: { 非线性: 1 },
    },
  })
  assert.equal(linearAdd.ok, false)
  if (!linearAdd.ok) {
    assert.equal(linearAdd.error.field, 'combination.kind')
    assert.match(linearAdd.error.message, /线性叠加|linear-add/)
    assert.match(linearAdd.error.message, /非线性/)
  }
  assert.equal(service.store.getCombination('线性叠加'), undefined)

  // envelope 可以引用非线性工况（ADR-0024 §4 的例外）。
  const envelope = combinationRequest(service, {
    action: 'create',
    combination: {
      name: '包络',
      kind: 'envelope',
      category: 'characteristic',
      factors: { 非线性: 1 },
    },
  })
  assert.equal(envelope.ok, true)
})

/* ─────────────── P6.5：按当前选择施加（apply） ─────────────── */

/**
 * 三根构件：柱 1（0,0,0→0,0,4）、梁 2（0,0,4→6,0,4）、面 9。
 *
 * `patterns[0]` 先放一条均布线荷载在构件 1 上，用来验证 `replace` 的删除范围。
 */
function multiMemberService() {
  const base = baseDocument()
  const document: DocumentV8CoordinateSource = {
    ...base,
    nextId: 30,
    members: [
      ...base.members,
      {
        id: 2,
        kind: 'frame',
        name: 'B1',
        sectionId: COLUMN_SECTION.id,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
    patterns: [
      {
        id: 10,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'local-v', q: -30_000 },
          { kind: 'nodal', member: 2, end: 'i', components: { fz: -5_000 } },
        ],
      },
      { id: 11, name: '活载', kind: 'live', loads: [] },
    ],
  }
  const store = StructModelStore.from(documentV8FromCoordinates(document).document)
  return {
    store,
    document: () => store.documentV8(),
    edit: (mutate: (store: StructModelStore) => void) => mutate(store),
  } satisfies LoadService & { store: StructModelStore }
}

test('apply：逐目标写入，member 由服务端填；一条命令、一步撤销', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 10,
    load: { kind: 'line', direction: 'local-v', q: -10_000 },
    targets: { memberIds: [1, 2], surfaceIds: [] },
    mode: 'append',
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply') return
  assert.equal(result.mode, 'append')
  assert.equal(result.applied, 2)
  assert.equal(result.replaced, 0)
  assert.deepEqual(result.skipped, [])
  const loads = patternOf(service.store, 10)?.loads ?? []
  assert.equal(loads.length, 4, '原有 2 条 + 新 2 条')
  assert.deepEqual(loads[2], { kind: 'line', member: 1, direction: 'local-v', q: -10_000 })
  assert.deepEqual(loads[3], { kind: 'line', member: 2, direction: 'local-v', q: -10_000 })
  assert.equal(service.store.undo(), true)
  assert.equal(patternOf(service.store, 10)?.loads.length, 2, '覆盖 + 新增整批一次撤销')
})

test('apply replace：只删同一 pattern / 同一 kind / 同一目标的既有条目', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 10,
    load: { kind: 'line', direction: 'local-v', q: -12_000 },
    targets: { memberIds: [1], surfaceIds: [] },
    mode: 'replace',
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply') return
  assert.equal(result.applied, 1)
  assert.equal(result.replaced, 1, '构件 1 上原有的均布线荷载被覆盖')
  const loads = patternOf(service.store, 10)?.loads ?? []
  assert.equal(loads.length, 2, '构件 2 的结点荷载、构件 1 的新线荷载')
  assert.deepEqual(loads[0], { kind: 'nodal', joint: 2, components: { fz: -5_000 } })
  assert.deepEqual(loads[1], { kind: 'line', member: 1, direction: 'local-v', q: -12_000 })
  // 其它样式没动。
  assert.equal(patternOf(service.store, 11)?.loads.length, 0)
})

test('apply：混合选择只处理兼容对象，跳过计数并可读原因', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'line', direction: 'local-v', q: -3_000 },
    // 构件 1/2 是框架；999 不存在；结点 2 对线荷载不适用。
    targets: { memberIds: [1, 2, 999], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply') return
  assert.equal(result.applied, 2)
  assert.equal(result.skipped.length, 2)
  assert.match(result.skipped.map((entry) => entry.reason).join(' '), /不在当前文档/)
  assert.match(result.skipped.map((entry) => entry.reason).join(' '), /只支持结点荷载/)
})

test('apply：targets.joints 坐标数组已删除 → 4xx，指向 jointIds', () => {
  const service = multiMemberService()
  const before = service.store.documentV8()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'nodal', components: { fz: -20_000 } },
    targets: { memberIds: [], surfaceIds: [], joints: [[0, 0, 4]] },
    mode: 'append',
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'targets-joints-coordinates-removed')
  assert.equal(result.error.field, 'targets.joints')
  assert.match(result.error.message, /jointIds/)
  assert.deepEqual(service.store.documentV8(), before, '被拒请求不写文档')
})

test('apply：节点目标直接按 joint 身份写入（不再换成构件端点）', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'nodal', components: { fz: -20_000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply') return
  assert.equal(result.applied, 1)
  const loads = patternOf(service.store, 11)?.loads ?? []
  assert.deepEqual(loads[0], {
    kind: 'nodal',
    joint: 2,
    components: { fz: -20_000 },
  })
})

test('apply：节点荷载带构件 / 面目标 → 4xx（没有位置概念，只能施加到结点）', () => {
  const service = multiMemberService()
  const before = service.store.documentV8()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'nodal', components: { fz: -20_000 } },
    targets: { memberIds: [2], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'nodal-load-position-removed')
  assert.equal(result.error.field, 'targets.memberIds')
  assert.match(result.error.message, /节点荷载没有位置概念/)
  assert.deepEqual(service.store.documentV8(), before, '被拒请求不写文档')
})

test('apply：强制位移带 end 位置键 → 4xx（v6 的端部锚点已删除）', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'displacement', end: 'i', components: { ux: 0.01 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [2] },
    mode: 'append',
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'displacement-load-position-removed')
  assert.equal(result.error.field, 'load')
  assert.match(result.error.message, /强制节点位移没有位置概念/)
  assert.match(result.error.message, /只能施加到结点/)
})

test('apply：孤立节点 / 没有构件端点 → 显式拒绝（不静默丢掉钢筋？不，不静默丢荷载）', () => {
  const service = multiMemberService()
  const base = legacyDocument(service.store)
  const baseJointCount = service.store.documentV8().joints.length
  let isolatedJointId = 0
  service.store.transaction('加孤立节点', () => {
    // v7：孤立结点就是没有被构件引用的 joint，按坐标建点时返回持久 id。
    isolatedJointId = service.store.addJoint([9, 9, 9])
  })
  assert.equal(service.store.documentV8().joints.length, baseJointCount + 1)
  const result = loadsRequest(service, {
    action: 'apply',
    patternId: 11,
    load: { kind: 'nodal', components: { fz: -1_000 } },
    targets: { memberIds: [], surfaceIds: [], jointIds: [isolatedJointId] },
    mode: 'append',
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'load-no-targets')
    assert.match(result.error.message, /孤立节点/)
  }
  assert.equal(patternOf(service.store, 11)?.loads.length, 0)
  // 文档没有因为一次被拒绝的 apply 变脏（isolatedNodes 是上一事务写的）。
  assert.equal(legacyDocument(service.store).members.length, base.members.length)
})

/* ─────────────── P6.6：跨内集中力（apply-span-point） ─────────────── */

test('跨内集中力：打断 + 节点荷载同一事务，一步撤销', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 11,
    memberIds: [2],
    at: 0.4,
    components: { fz: -20_000 },
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply-span-point') return
  assert.equal(result.applied, 1)
  assert.equal(result.counts.split, 1)
  assert.equal(result.counts.created, 1)
  assert.equal(result.splits.length, 1)
  assert.equal(result.splits[0]?.memberId, 2)
  const splitId = result.splits[0]?.newMemberId
  assert.ok(splitId !== undefined && splitId > 2)
  assert.equal(Number((result.splits[0]?.point[0] ?? 0).toFixed(6)), 2.4)
  // 原构件保留 i..split，新段是 split..j。
  const rounded = (points: readonly (readonly number[])[] | undefined) =>
    (points ?? []).map((point) => point.map((value) => Number(value.toFixed(6))))
  assert.deepEqual(rounded(legacyDocument(service.store).members.find((member) => member.id === 2)?.points), [
    [0, 0, 4],
    [2.4, 0, 4],
  ])
  assert.deepEqual(rounded(legacyDocument(service.store).members.find((member) => member.id === splitId)?.points), [
    [2.4, 0, 4],
    [6, 0, 4],
  ])
  // 荷载锚在打断点（v7：新建 joint 的持久 id）。
  const splitJoint = service.store
    .documentV8()
    .joints.find((joint) => Math.abs(joint.coords[0] - 2.4) < 1e-9)
  assert.ok(splitJoint !== undefined)
  const loads = patternOf(service.store, 11)?.loads ?? []
  assert.deepEqual(loads.at(-1), {
    kind: 'nodal',
    joint: splitJoint.id,
    components: { fz: -20_000 },
  })
  // 一步撤销：几何与荷载同时回退。
  assert.equal(service.store.undo(), true)
  assert.equal(service.store.documentV8().members.length, 2)
  assert.equal(patternOf(service.store, 11)?.loads.length, 0)
})

test('跨内集中力：位置在端点 → 不打断，直接端部节点荷载', () => {
  const service = multiMemberService()
  const result = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 11,
    memberIds: [2],
    at: 0,
    components: { fz: -3_000 },
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply-span-point') return
  assert.equal(result.counts.split, 0)
  assert.equal(result.counts.reused, 1, '端点已有结点 → 复用')
  assert.equal(service.store.documentV8().members.length, 2, '没有新建构件')
  assert.deepEqual(patternOf(service.store, 11)?.loads.at(-1), {
    kind: 'nodal',
    joint: 2,
    components: { fz: -3_000 },
  })
})

test('跨内集中力：位置已有结点 → 复用、不再打断', () => {
  const base = baseDocument()
  const document: DocumentV8CoordinateSource = {
    ...base,
    members: [
      ...base.members,
      {
        id: 2,
        kind: 'frame',
        name: '悬臂',
        sectionId: COLUMN_SECTION.id,
        points: [
          [0, 0, 2],
          [2, 0, 2],
        ],
      },
    ],
  }
  const store = StructModelStore.from(documentV8FromCoordinates(document).document)
  const service = {
    store,
    document: () => store.documentV8(),
    edit: (mutate: (target: StructModelStore) => void) => mutate(store),
  } satisfies LoadService & { store: StructModelStore }
  const result = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 10,
    memberIds: [1],
    at: 0.5,
    components: { fz: -1_000 },
  })
  assert.equal(result.ok, true)
  if (!result.ok || result.action !== 'apply-span-point') return
  assert.equal(result.counts.split, 0)
  assert.equal(result.counts.reused, 1)
  assert.equal(store.documentV8().members.length, 2)
  assert.match(result.notes.join(' '), /已有结点/)
})

test('跨内集中力：replace 显式拒绝；变截面 / 细分 / 非框架整批拒绝', () => {
  const service = multiMemberService()
  const replace = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 11,
    memberIds: [2],
    at: 0.4,
    components: { fz: -1_000 },
    mode: 'replace',
  })
  assert.equal(replace.ok, false)
  if (!replace.ok) assert.equal(replace.error.code, 'mode-invalid')

  const missing = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 11,
    memberIds: [999],
    at: 0.4,
    components: { fz: -1_000 },
  })
  assert.equal(missing.ok, false)

  const noComponents = loadsRequest(service, {
    action: 'apply-span-point',
    patternId: 11,
    memberIds: [2],
    at: 0.4,
    components: { fz: 0 },
  })
  assert.equal(noComponents.ok, false)
  if (!noComponents.ok) assert.equal(noComponents.error.code, 'load-invalid')
})

test('样式端点：create / update 拒绝重名并返回 pattern-invalid + pattern.name（B3-H8）', () => {
  const service = createService()
  const createdLive = patternRequest(service, {
    action: 'create',
    pattern: { name: '活载', kind: 'live', loads: [] },
  })
  assert.equal(createdLive.ok, true)
  if (!createdLive.ok) return

  const before = JSON.stringify(service.store.documentV8())
  const dupCreate = patternRequest(service, {
    action: 'create',
    pattern: { name: ' 恒载 ', kind: 'dead', loads: [] },
  })
  assert.equal(dupCreate.ok, false)
  if (!dupCreate.ok) {
    assert.equal(dupCreate.error.code, 'pattern-invalid')
    assert.equal(dupCreate.error.field, 'pattern.name')
    assert.match(dupCreate.error.message, /已存在/)
  }

  const dupUpdate = patternRequest(service, {
    action: 'update',
    patternId: createdLive.patternId,
    pattern: { name: '恒载', kind: 'live' },
  })
  assert.equal(dupUpdate.ok, false)
  if (!dupUpdate.ok) {
    assert.equal(dupUpdate.error.code, 'pattern-invalid')
    assert.equal(dupUpdate.error.field, 'pattern.name')
    assert.match(dupUpdate.error.message, /已存在/)
  }
  assert.equal(JSON.stringify(service.store.documentV8()), before, '重名失败不能改文档')

  // 保留原名更新自身允许通过。
  const selfUpdate = patternRequest(service, {
    action: 'update',
    patternId: createdLive.patternId,
    pattern: { name: '活载', kind: 'live', selfWeightMultiplier: 0 },
  })
  assert.equal(selfUpdate.ok, true)
})

test('工况更新：显式 null 清除 continuesFrom / loads，且切换类型自动丢弃不兼容旧字段（B3-H7）', () => {
  const service = createService()
  const nlSpec = {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full',
  }
  assert.equal(
    caseRequest(service, {
      action: 'create',
      loadCase: {
        name: 'NL1',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: nlSpec,
      },
    }).ok,
    true,
  )
  assert.equal(
    caseRequest(service, {
      action: 'create',
      loadCase: {
        name: 'NL2',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载', factor: 0.5 }],
        continuesFrom: 'NL1',
        spec: nlSpec,
      },
    }).ok,
    true,
  )
  assert.equal(service.store.getCase('NL2')?.continuesFrom, 'NL1')

  // 1. 显式 continuesFrom: null 清除续算回从零。
  const cleared = caseRequest(service, {
    action: 'update',
    caseName: 'NL2',
    loadCase: {
      name: 'NL2',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒载', factor: 0.5 }],
      continuesFrom: null,
      spec: nlSpec,
    },
  })
  assert.equal(cleared.ok, true)
  const afterClear = service.store.getCase('NL2')
  assert.ok(afterClear !== undefined)
  assert.equal('continuesFrom' in afterClear, false, '显式 null 后不应保留 continuesFrom 键')

  // 2. 带 continuesFrom 的非线性静力 → 线性静力（未传 continuesFrom 也必须丢弃不兼容的非线性续算）。
  assert.equal(
    caseRequest(service, {
      action: 'update',
      caseName: 'NL2',
      loadCase: {
        name: 'NL2',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载', factor: 0.5 }],
        continuesFrom: 'NL1',
        spec: nlSpec,
      },
    }).ok,
    true,
  )
  const toLinear = caseRequest(service, {
    action: 'update',
    caseName: 'NL2',
    loadCase: {
      name: 'NL2',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 0.5 }],
      spec: { type: 'linear-static' },
    },
  })
  assert.equal(toLinear.ok, true)
  const afterLinear = service.store.getCase('NL2')
  assert.equal(afterLinear?.type, 'linear-static')
  assert.equal('continuesFrom' in (afterLinear ?? {}), false)
  assert.deepEqual(afterLinear?.loads, [{ pattern: '恒载', factor: 0.5 }])

  // 3. 带 continuesFrom 和 loads 的非线性静力 → 模态（两者都应被清除）。
  assert.equal(
    caseRequest(service, {
      action: 'update',
      caseName: 'NL2',
      loadCase: {
        name: 'NL2',
        type: 'nonlinear-static',
        loads: [{ pattern: '恒载', factor: 0.5 }],
        continuesFrom: 'NL1',
        spec: nlSpec,
      },
    }).ok,
    true,
  )
  const nlToModal = caseRequest(service, {
    action: 'update',
    caseName: 'NL2',
    loadCase: {
      name: 'NL2',
      type: 'modal',
      spec: { type: 'modal', numModes: 2, method: 'eigen' },
    },
  })
  assert.equal(nlToModal.ok, true)
  const afterNlModal = service.store.getCase('NL2')
  assert.equal(afterNlModal?.type, 'modal')
  assert.equal('continuesFrom' in (afterNlModal ?? {}), false)
  assert.equal('loads' in (afterNlModal ?? {}), false)

  // 4. 静态工况带 loads → 模态（显式 loads: null 与省略 loads 都能清除 loads）。
  const staticToModal = caseRequest(service, {
    action: 'update',
    caseName: '恒载',
    loadCase: {
      name: '恒载',
      type: 'modal',
      loads: null,
      continuesFrom: null,
      spec: { type: 'modal', numModes: 2, method: 'eigen' },
    },
  })
  assert.equal(staticToModal.ok, true)
  const afterStaticModal = service.store.getCase('恒载')
  assert.equal(afterStaticModal?.type, 'modal')
  assert.equal('loads' in (afterStaticModal ?? {}), false)
  assert.equal('continuesFrom' in (afterStaticModal ?? {}), false)
})
