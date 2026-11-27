import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@zhuoju36/bio-sdk'
import { CONVENTIONS, FORMAT_VERSION } from '@zhuoju36/bio-struct-analysis'
import type {
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  ProjectDocument,
  FrameSectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore } from '@zhuoju36/bio-struct-model'

import type { LoadService } from './loads.ts'
import {
  caseRequest,
  combinationRequest,
  loadsRequest,
  loadsSnapshot,
  patternRequest,
} from './loads.ts'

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

const COLUMN_SECTION: FrameSectionDef = {
  id: 4,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const C30: MaterialDef = { id: 6, name: 'C30', kind: 'concrete', E: 3.0e10 }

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
function baseDocument(): ProjectDocument {
  const patterns: readonly LoadPattern[] = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -30_000 }],
    },
  ]
  const loadCases: readonly DocumentLoadCase[] = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载', factor: 1  }], spec: { type: 'linear-static' } },
  ]
  return {
    formatVersion: FORMAT_VERSION,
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
        sectionId: 4,
        materialId: 6,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION],
    surfaceSections: [],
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
  const store = StructModelStore.from(baseDocument())
  return {
    store,
    document: () => store.snapshot(),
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
    direction: 'local-z',
    q: -30_000,
  })
})

/* ─────────────────────────── 荷载条目 ─────────────────────────── */

test('加荷载：追加到指定样式并返回下标，可撤销', () => {
  const service = createService()
  const result = loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'nodal', member: 1, end: 'j', components: { fx: 12_000 } },
  })
  assert.deepEqual(result, { ok: true, action: 'add', patternId: 10, loadIndex: 1 })
  assert.equal(service.store.getPattern(10)?.loads.length, 2)
  assert.deepEqual(loadsSnapshot(service).patterns[0]?.loads[1], {
    kind: 'nodal',
    member: 1,
    end: 'j',
    components: { fx: 12_000 },
  })

  assert.equal(service.store.undo(), true, '端点必须走命令栈：Ctrl+Z 能撤销')
  assert.equal(service.store.getPattern(10)?.loads.length, 1)
})

test('三条独立施加入口写出的节点 / 框架 / 面荷载都走同一撤销 / 重做栈', () => {
  const service = createService()
  const initial = service.store.getPattern(10)?.loads.length ?? 0
  const shapes = [
    { kind: 'nodal', member: 1, end: 'j', components: { fz: -50_000 } },
    { kind: 'line', member: 1, direction: 'local-z', q: -10_000 },
    { kind: 'surface', member: 1, direction: 'local-z', q: -2_000 },
  ] as const
  for (const load of shapes) {
    const result = loadsRequest(service, { action: 'add', patternId: 10, load })
    assert.equal(result.ok, true, `${load.kind} 应当保存成功`)
  }
  const afterAdd = service.store.getPattern(10)?.loads ?? []
  assert.equal(afterAdd.length, initial + shapes.length)
  assert.deepEqual(afterAdd.slice(initial), shapes, '三条荷载形状原样写入文档')

  // 一条用户动作 = 一步历史：三次撤销回到基线，三次重做全部回来。
  for (let index = 0; index < shapes.length; index += 1) {
    assert.equal(service.store.undo(), true, `第 ${index + 1} 次撤销`)
  }
  assert.equal(service.store.getPattern(10)?.loads.length, initial)
  for (let index = 0; index < shapes.length; index += 1) {
    assert.equal(service.store.redo(), true, `第 ${index + 1} 次重做`)
  }
  assert.deepEqual(service.store.getPattern(10)?.loads, afterAdd)
})

test('温度 / 应变荷载：走同一 POST /api/struct/loads 入口，形状原样写入并可撤销', () => {
  const service = createService()
  const initial = service.store.getPattern(10)?.loads.length ?? 0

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
  assert.equal(service.store.getPattern(10)?.loads.length, initial)
  assert.equal(service.store.redo(), true)
  assert.equal(service.store.redo(), true)
  assert.equal(service.store.getPattern(10)?.loads.length, initial + 2)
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
  const before = service.store.getPattern(10)?.loads ?? []

  const result = loadsRequest(service, {
    action: 'update',
    patternId: 10,
    loadIndex: 0,
    load: { kind: 'line', member: 1, direction: 'local-z', q: -15_000 },
  })
  assert.deepEqual(result, { ok: true, action: 'update', patternId: 10, loadIndex: 0 })
  const after = service.store.getPattern(10)?.loads ?? []
  assert.equal(after.length, 2)
  assert.deepEqual(after[0], { kind: 'line', member: 1, direction: 'local-z', q: -15_000 })
  assert.deepEqual(after[1], before[1], '下标 1 不动')
})

test('删荷载：后面的条目前移，撤销恢复原数组', () => {
  const service = createService()
  loadsRequest(service, {
    action: 'add',
    patternId: 10,
    load: { kind: 'nodal', member: 1, end: 'j', components: { fx: 12_000 } },
  })
  const before = service.store.getPattern(10)?.loads ?? []

  const result = loadsRequest(service, { action: 'remove', patternId: 10, loadIndex: 0 })
  assert.deepEqual(result, { ok: true, action: 'remove', patternId: 10, loadIndex: 0 })
  const after = service.store.getPattern(10)?.loads ?? []
  assert.equal(after.length, 1)
  assert.deepEqual(after[0], before[1], '原第 2 条前移到下标 0')

  service.store.undo()
  assert.deepEqual(service.store.getPattern(10)?.loads, before)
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
    assert.match(missingLoad.error.message, /缺少 load 对象/)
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
    load: { kind: 'line', member: 1, direction: 'local-z', q: -1 },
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
    load: { kind: 'line', member: 999, direction: 'local-z', q: -1 },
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
    load: { kind: 'line', member: 1, direction: 'local-z', q: Number.NaN },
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
      member: 1,
      end: 'i',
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
    load: { kind: 'line', member: 1, direction: 'local-z', q: -1 },
  })
  assert.equal(badIndex.ok, false)
  if (!badIndex.ok) {
    assert.equal(badIndex.error.code, 'load-index-invalid')
    assert.equal(badIndex.error.field, 'loadIndex')
    assert.match(badIndex.error.message, /荷载下标 9 越界（该样式有 1 条）/)
  }

  // 所有失败都不得写文档。
  assert.equal(service.store.getPattern(10)?.loads.length, 1)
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
  const pattern = service.store.getPattern(12)
  assert.equal(pattern?.name, '风载')
  assert.equal(pattern?.loads.length, 1)
  assert.equal(loadsSnapshot(service).patterns.length, 2)
})

test('改样式：整条替换（名称 / 种类 / 自重系数 / 荷载），可撤销', () => {
  const service = createService()
  const before = service.store.getPattern(10)
  const result = patternRequest(service, {
    action: 'update',
    patternId: 10,
    pattern: {
      name: '恒载（改）',
      kind: 'dead',
      selfWeightMultiplier: 1,
      loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fz: -60_000 } }],
    },
  })
  assert.deepEqual(result, { ok: true, action: 'update', patternId: 10 })
  assert.equal(service.store.getPattern(10)?.name, '恒载（改）')
  assert.equal(service.store.getPattern(10)?.selfWeightMultiplier, 1)
  assert.equal(service.store.getPattern(10)?.loads.length, 1)

  assert.equal(service.store.undo(), true)
  assert.deepEqual(service.store.getPattern(10), before)
})

test('删样式：仍被工况引用时拒绝并给引用数与工况名；删未被引用的可以', () => {
  const service = createService()
  const blocked = patternRequest(service, { action: 'remove', patternId: 10 })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.error.code, 'pattern-in-use')
    assert.equal(blocked.error.field, 'patternId')
    assert.match(blocked.error.message, /仍被 1 个荷载工况引用/)
  }
  assert.ok(service.store.getPattern(10), '拒绝删除后样式必须原样保留')

  const created = patternRequest(service, {
    action: 'create',
    pattern: { name: '待删', kind: 'live', loads: [] },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const removed = patternRequest(service, { action: 'remove', patternId: created.patternId })
  assert.deepEqual(removed, { ok: true, action: 'remove', patternId: created.patternId })
  assert.equal(service.store.getPattern(created.patternId), undefined)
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

  const badAction = patternRequest(service, { action: 'delete', patternId: 10 })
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
    service.store.patterns().some((candidate) => candidate.name === '带坏荷载的样式'),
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
    pattern: { name: '风载', kind: 'wind', loads: [{ kind: 'line', member: 1, direction: 'local-z', q: 5_000 }] },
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
