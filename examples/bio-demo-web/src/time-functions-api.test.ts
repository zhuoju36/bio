/**
 * 时程函数定义端点（`POST /api/struct/definitions/time-function`）的决策点测试。
 *
 * 端点与 HTTP 无关，所以直接调纯函数；服务面替身用真 `StructModelStore`，
 * 这样撤销 / 引用同步 / nextId 都是生产语义。
 *
 * 锁住：
 *  - 快照带 `timeFunctions` 与 `usage.functions`；
 *  - create / update / delete 走 `edit()`（undo 一步回到编辑前）；
 *  - 重名 / 非法波形 / 空名给出可操作错误码与字段；
 *  - 被时程工况引用时拒绝删除并点名工况；
 *  - 改名时同一条命令内把工况引用一起改掉（不会悬空）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocument } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { buildWorkspace } from './model.ts'
import { definitionsSnapshot, timeFunctionDefinitionRequest } from './definitions.ts'
import type { DefinitionService } from './definitions.ts'
import { describeOperation } from './struct-history.ts'
import { projectV6 } from './test-support.ts'

function createHarness(document: ProjectDocument = buildWorkspace('portal-frame').document) {
  const store = StructModelStore.from(document)
  const service: DefinitionService = {
    // 定义端点仍按 v6 形状读文档（只读兼容投影）。
    document: () => projectV6(store),
    edit: (mutate) => {
      mutate(store)
    },
    importMaterial: () => 0,
    importSection: () => 0,
  }
  return { service, store }
}

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: 'create',
    timeFunction: { name: '正弦 1Hz', kind: 'trig', a: 1, b: 1, c: 0, ...overrides },
  }
}

test('快照：timeFunctions 与 usage.functions 都在（空文档为空数组 / 空表）', () => {
  const { service } = createHarness()
  const snapshot = definitionsSnapshot(service)
  assert.deepEqual(snapshot.timeFunctions, [])
  assert.deepEqual(snapshot.usage.functions, {})
})

test('create：写入函数并返回 id；undo 一步回到编辑前', () => {
  const { service, store } = createHarness()
  const result = timeFunctionDefinitionRequest(service, createBody())
  assert.equal(result.ok, true)
  assert.equal(result.kind, 'time-function')
  const created = definitionsSnapshot(service).timeFunctions
  assert.equal(created.length, 1)
  assert.equal(created[0]?.name, '正弦 1Hz')
  assert.deepEqual(
    { kind: created[0]?.kind, a: created[0]?.a, b: created[0]?.b, c: created[0]?.c },
    { kind: 'trig', a: 1, b: 1, c: 0 },
  )

  assert.equal(store.undo(), true)
  assert.deepEqual(definitionsSnapshot(service).timeFunctions, [])
})

test('create：重名 / 空名 / 非法波形都拒绝并指出字段', () => {
  const { service } = createHarness()
  assert.equal(timeFunctionDefinitionRequest(service, createBody()).ok, true)

  const duplicate = timeFunctionDefinitionRequest(service, createBody())
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.ok === false && duplicate.error.code, 'time-function-name-duplicate')
  assert.equal(duplicate.ok === false && duplicate.error.field, 'timeFunction.name')

  const unnamed = timeFunctionDefinitionRequest(service, createBody({ name: '' }))
  assert.equal(unnamed.ok, false)
  assert.equal(unnamed.ok === false && unnamed.error.code, 'time-function-name-invalid')

  const badPeriod = timeFunctionDefinitionRequest(
    service,
    createBody({ name: '坏正弦', b: 0 }),
  )
  assert.equal(badPeriod.ok, false)
  assert.equal(badPeriod.ok === false && badPeriod.error.code, 'time-function-period-invalid')
  assert.equal(badPeriod.ok === false && badPeriod.error.field, 'timeFunction.b')

  const table = timeFunctionDefinitionRequest(
    service,
    createBody({ name: '表格', kind: 'table', a: undefined, b: undefined, c: undefined, points: [] }),
  )
  assert.equal(table.ok, false)
  assert.equal(table.ok === false && table.error.code, 'time-function-points-too-few')
})

test('update：改名；同一条命令内把时程工况引用一起改掉（不悬空）', () => {
  const { service, store, } = createHarness()
  const created = timeFunctionDefinitionRequest(service, createBody())
  assert.equal(created.ok, true)
  const id = created.ok ? created.id : 0
  store.addCase({
    name: '地震',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      groundMotionFunction: { dof: 'UX', function: '正弦 1Hz' },
    },
  })

  const renamed = timeFunctionDefinitionRequest(service, {
    action: 'update',
    id,
    timeFunction: { name: '正弦 0.5Hz', kind: 'trig', a: 1, b: 2, c: 0 },
  })
  assert.equal(renamed.ok, true)
  const document = service.document()
  assert.equal(document.timeFunctions?.[0]?.name, '正弦 0.5Hz')
  const caseSpec = document.loadCases.find((item) => item.name === '地震')?.spec
  assert.equal(
    caseSpec?.type === 'time-history' ? caseSpec.groundMotionFunction?.function : undefined,
    '正弦 0.5Hz',
    '工况引用必须一起改名',
  )

  assert.equal(store.undo(), true)
  assert.equal(service.document().timeFunctions?.[0]?.name, '正弦 1Hz')
  const previousSpec = service.document().loadCases.find((item) => item.name === '地震')?.spec
  assert.equal(
    previousSpec?.type === 'time-history' ? previousSpec.groundMotionFunction?.function : undefined,
    '正弦 1Hz',
    '撤销一起恢复引用',
  )
})

test('delete：被时程工况引用时拒绝，并点名工况', () => {
  const { service, store } = createHarness()
  const created = timeFunctionDefinitionRequest(service, createBody())
  assert.equal(created.ok, true)
  const id = created.ok ? created.id : 0
  store.addCase({
    name: '地震',
    type: 'time-history',
    spec: {
      type: 'time-history',
      linearity: 'linear',
      method: 'direct',
      dt: 0.01,
      steps: 100,
      timeHistoryLoads: [{ pattern: '恒载样式', function: '正弦 1Hz' }],
    },
  })
  const result = timeFunctionDefinitionRequest(service, { action: 'delete', id })
  assert.equal(result.ok, false)
  assert.equal(result.ok === false && result.error.code, 'time-function-in-use')
  assert.match(result.ok === false ? result.error.message : '', /地震/)
})

test('delete：未被引用时删除；undo 恢复（含 id / 波形）', () => {
  const { service, store } = createHarness()
  const created = timeFunctionDefinitionRequest(service, createBody())
  assert.equal(created.ok, true)
  const id = created.ok ? created.id : 0
  const removed = timeFunctionDefinitionRequest(service, { action: 'delete', id })
  assert.equal(removed.ok, true)
  assert.deepEqual(service.document().timeFunctions, [])

  assert.equal(store.undo(), true)
  assert.equal(service.document().timeFunctions?.[0]?.id, id)
})

test('撤销标签：时程函数端点有中文可读文案', () => {
  assert.equal(
    describeOperation('/api/struct/definitions/time-function', {
      action: 'create',
      timeFunction: { name: '正弦 1Hz' },
    }),
    '新建时程函数「正弦 1Hz」',
  )
})
