/**
 * 几何移动端点的契约测试（P7.5）：`POST /api/struct/nodes { action:'move' }` 与
 * `POST /api/struct/members { action:'translate' }`。
 *
 * 锁住的决策点：
 *
 * - 成功响应与既有编辑端点同形（`ok + issues`）并带**分类计数**；
 * - 节点移动是"坐标簇"语义：同时改构件端点、Link、刚性连接与孤立节点；
 * - 整体平移与子集平移的范围差异（子集不动连接 / 孤立节点）；
 * - 失败时文档与撤销栈都不变，错误消息可操作；
 * - 一次请求 = 一步撤销（undo 回到请求前）。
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
  DocumentLink,
  DocumentRigidLink,
  ProjectDocument,
  FrameSectionDef,
  ProjectDocumentV7,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { membersRequest, nodesRequest } from './struct-edit.ts'
import type { StructEditResult, StructEditService } from './struct-edit.ts'
import { isolatedJointCoords, linkPositions, pointsOf, projectV6, rigidLinkPositions } from './test-support.ts'

/** v7 夹具：v6 坐标 / 连接写法进服务前由构造核心落成 joints。 */
function v7(document: ProjectDocument): ProjectDocumentV7 {
  return documentV7FromV6Shape(document).document
}

const SECTION: FrameSectionDef = {
  id: 1,
  name: '300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}
const C30 = { id: 1, name: 'C30', kind: 'concrete' as const, E: 3e10 }

const LINK: DocumentLink = {
  id: 3,
  positions: [
    [6, 0, 0],
    [6, 0, 0.001],
  ],
  stiffness: [0, 0, 1e6, 0, 0, 0],
}
const RIGID: DocumentRigidLink = {
  id: 4,
  positions: [
    [6, 0, 0],
    [6, 0, 4],
  ],
  dofs: 0b111,
}

/** 一根梁 (0,0,0)–(6,0,0) + Link + 刚性连接 + 一个孤立节点。 */
function baseDocument(): ProjectDocumentV7 {
  return documentV7FromV6Shape(baseDocumentV6()).document
}

function baseDocumentV6(): ProjectDocument {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name: '几何移动端点',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 5,
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: SECTION.id,
        materialId: C30.id,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    links: [LINK],
    rigidLinks: [RIGID],
    isolatedNodes: [[6, 0, 0]],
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
  const store = StructModelStore.from(baseDocument())
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

test('nodes move：移动共享节点 (6,0,0) 同时改构件端点、Link、刚性连接与孤立节点，响应带计数', () => {
  const { service, store } = createHarness()
  const stepsBefore = store.commands.size

  const result = nodesRequest(service, {
    action: 'move',
    from: [6, 0, 0],
    delta: [0, 0, 1],
  })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.equal(result.action, 'move')
  assert.deepEqual(result.counts, { members: 2, points: 2, links: 1, rigidLinks: 1, isolatedNodes: 0 })
  assert.ok(Array.isArray(result.issues), '成功响应带文档校验 issues')
  assert.equal(store.commands.size, stepsBefore + 1, '一次请求 = 一步撤销')

  assert.deepEqual(pointsOf(store, 1)[0], [0, 0, 0], '远端不动')
  assert.deepEqual(pointsOf(store, 1)[1], [6, 0, 1])
  assert.deepEqual(pointsOf(store, 2)[0], [6, 0, 1])
  assert.deepEqual(pointsOf(store, 2)[1], [6, 0, 4], '2 号梁的 j 端不在这个节点上')
  assert.deepEqual(linkPositions(store, 3), [
    [6, 0, 1],
    [6, 0, 0.001],
  ])
  assert.deepEqual(rigidLinkPositions(store, 4), [
    [6, 0, 1],
    [6, 0, 4],
  ])
  // v7：(6,0,0) 上那条 v6 孤立锚点与构件端点同坐标，迁移后是同一个 joint；
  // 移动后它仍被构件 2 / 连接 / 刚性连接引用，所以没有孤立结点。
  assert.deepEqual(isolatedJointCoords(store), [])

  assert.equal(store.undo(), true)
  assert.deepEqual(pointsOf(store, 1)[1], [6, 0, 0])
  assert.deepEqual(isolatedJointCoords(store), [])
})

test('nodes move：节点不存在 → node-move-failed，消息列出坐标并指向 struct.list_joints', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const result = nodesRequest(service, { action: 'move', from: [1, 2, 3], delta: [0, 0, 1] })
  assert.equal(result.ok, false)
  if (result.ok) return
  const issue = result.issues.find((candidate) => candidate.code === 'joint-move-failed')
  assert.ok(issue)
  assert.match(issue.message, /不存在/)
  assert.match(issue.message, /struct\.list_joints/)
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)
})

test('nodes move：from / delta 形状非法 → 字段级错误，不写文档', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)

  const badFrom = nodesRequest(service, { action: 'move', from: [0, 0], delta: [0, 0, 1] })
  assert.equal(badFrom.ok, false)
  if (!badFrom.ok) assert.equal(badFrom.issues[0]?.code, 'delta-invalid')

  const badDelta = nodesRequest(service, { action: 'move', from: [6, 0, 0], delta: [0, 0] })
  assert.equal(badDelta.ok, false)
  if (!badDelta.ok) assert.equal(badDelta.issues[0]?.code, 'delta-invalid')
  assert.deepEqual(projectV6(store), before)
})

test('members translate：省略 ids = 整体平移（构件 + Link + 刚性连接 + 孤立节点），响应带计数', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, { action: 'translate', delta: [0, 0, 1] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.counts, { members: 2, points: 4, links: 1, rigidLinks: 1, isolatedNodes: 0 })
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 1],
    [6, 0, 1],
  ])
  assert.deepEqual(pointsOf(store, 2), [
    [6, 0, 1],
    [6, 0, 5],
  ])
  assert.deepEqual(linkPositions(store, 3), [
    [6, 0, 1],
    [6, 0, 1.001],
  ])
  assert.deepEqual(rigidLinkPositions(store, 4), [
    [6, 0, 1],
    [6, 0, 5],
  ])
  // 整体平移后 (6,0,1) 仍被构件 2 / 连接 / 刚性连接引用，没有孤立结点。
  assert.deepEqual(isolatedJointCoords(store), [])
})

test('members translate：ids 只平移这些构件；连接 / 刚性连接 / 孤立节点不动', () => {
  const { service, store } = createHarness()
  const result = membersRequest(service, { action: 'translate', ids: [1], delta: [0, 0, 1] })
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) return
  assert.deepEqual(result.counts, { members: 1, points: 2, links: 0, rigidLinks: 0, isolatedNodes: 0 })
  assert.deepEqual(pointsOf(store, 1), [
    [0, 0, 1],
    [6, 0, 1],
  ])
  assert.deepEqual(pointsOf(store, 2), [
    [6, 0, 0],
    [6, 0, 4],
  ])
  assert.deepEqual(linkPositions(store, 3), LINK.positions)
  assert.deepEqual(rigidLinkPositions(store, 4), RIGID.positions)
  // 子集平移把构件 1 的端点拆成新 joint；原来的 (0,0,0) 变成无引用结点，
  // (6,0,0) 仍被构件 2 / 连接 / 刚性连接引用。
  assert.deepEqual(isolatedJointCoords(store), [[0, 0, 0]])
})

test('members translate：ids 形状 / 未知构件 / delta 畸形 → 可操作字段错误', () => {
  const { service, store } = createHarness()
  const before = projectV6(store)

  const emptyIds = membersRequest(service, { action: 'translate', ids: [], delta: [0, 0, 1] })
  assert.equal(emptyIds.ok, false)
  if (!emptyIds.ok) assert.equal(emptyIds.issues[0]?.code, 'ids-invalid')

  const badId = membersRequest(service, { action: 'translate', ids: [0], delta: [0, 0, 1] })
  assert.equal(badId.ok, false)
  if (!badId.ok) assert.equal(badId.issues[0]?.code, 'id-invalid')

  const missing = membersRequest(service, { action: 'translate', ids: [99], delta: [0, 0, 1] })
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    const issue = missing.issues.find((candidate) => candidate.code === 'members-translate-failed')
    assert.ok(issue)
    assert.match(issue.message, /不存在的构件 99/)
  }

  const badDelta = membersRequest(service, { action: 'translate', delta: [0, 0] })
  assert.equal(badDelta.ok, false)
  if (!badDelta.ok) assert.equal(badDelta.issues[0]?.code, 'delta-invalid')

  assert.deepEqual(projectV6(store), before)
})

test('members translate：拒绝时文档与撤销栈都不变（刚性连接锚点悬空）', () => {
  // 这条用例要的是"子集平移让刚性连接锚点悬空"：成功用例里的 Link 恰好也
  // 落在 (0,0,0)，会让刚性连接继续有锚点，所以这里单独造一份没有 Link 的文档。
  const document: ProjectDocument = {
    ...baseDocumentV6(),
  }
  delete (document as { links?: unknown }).links
  delete (document as { isolatedNodes?: unknown }).isolatedNodes
  const store = StructModelStore.from(v7(document))
  const service: StructEditService = {
    document: () => store.documentV7(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  const before = projectV6(store)
  const stepsBefore = store.commands.size

  const result = membersRequest(service, { action: 'translate', ids: [2], delta: [0, 0, 1] })
  assert.equal(result.ok, false)
  if (!result.ok) {
    const issue = result.issues.find((candidate) => candidate.code === 'members-translate-failed')
    assert.ok(issue)
    assert.match(issue.message, /被拒绝/)
    assert.match(issue.message, /rigid-link-anchor-missing|刚性连接/)
  }
  assert.equal(store.commands.size, stepsBefore)
  assert.deepEqual(projectV6(store), before)
})

test('端点 action 文案包含新动作（避免客户端按旧枚举判为非法）', () => {
  const { service } = createHarness()
  const nodesResult: StructEditResult = nodesRequest(service, { action: 'translate' })
  assert.equal(nodesResult.ok, false)
  if (!nodesResult.ok) assert.match(nodesResult.issues[0]?.message ?? '', /create \/ remove \/ move/)

  const membersResult = membersRequest(service, { action: 'move' })
  assert.equal(membersResult.ok, false)
  if (!membersResult.ok) assert.match(membersResult.issues[0]?.message ?? '', /translate/)
})
