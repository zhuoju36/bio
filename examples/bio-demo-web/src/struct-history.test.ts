/**
 * 结构模型编辑的**服务端撤销 / 重做历史**契约。
 *
 * 钉住的决策点（P81）：
 *
 *  1. **统一记账**：所有文档修改端点写成功后由 `recordEditRequest` 记一步，
 *     标签是用户看得懂的中文（`删除构件 B1（#2）`），失败不压点；
 *  2. **一步的粒度**：单请求 = 一步；多选 / 批量用 `historyGroup` 合并成一步
 *     （N 个请求只压第一次的快照）；
 *  3. **双栈**：撤销 / 重做在两个栈之间搬，任一新编辑清空重做栈；
 *  4. **上限**：步数 + 内存双上限，超限淘汰最旧，`dropped` 只做诊断；
 *  5. **打开 / 切工作区**：夹具（切工作区）与文件页打开清空历史；轴网生成
 *     替换保留一步（标签「轴网生成」），旧 `/api/struct/undo` 语义不退化；
 *  6. **锁定 / 空栈**：可操作错误（`model-locked` / `nothing-to-undo`），
 *     锁定态一个 `open()` 都不调用；
 *  7. **结果过期**：撤销 / 重做用 `preserveResults` 保留结果缓存，由既有
 *     `inputHash` 判定（workbench 侧的两个用例覆盖判决，这里覆盖参数传递）。
 *
 * 用真 `StructWorkbench`（不需要求解器）+ 真端点函数：记账顺序与生产逐行一致。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-core'
import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import {
  StructWorkbench,
  caseRequest,
  combinationRequest,
  loadsRequest,
  patternRequest,
} from '@building-in-one/bio-plugin-struct-workbench'

import { DocumentSession, readWorkbenchDocument } from './current-document.ts'
import {
  importDefinitionRequest,
  materialDefinitionRequest,
  sectionDefinitionRequest,
} from './definitions.ts'
import { buildWorkspace } from './model.ts'
import { openRequest } from './struct-open.ts'
import {
  describeOperation,
  recordEditRequest,
  recordHistoryEdit,
  sameDocument,
  stateWithHistory,
} from './struct-history.ts'
import { redoRequest, undoRequest } from './struct-undo.ts'
import {
  jointPatchRequest,
  linksRequest,
  membersRequest,
  nodesRequest,
} from './struct-edit.ts'
import { fakeAnalysisService } from './struct-wiring-test-helpers.ts'
import { addMemberFromCoords, jointIdAtMemberEnd, memberBodyWithJoints } from './test-support.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 不带求解器的工作台：历史 / 打开 / 快照都不需要选求解器。 */
function createWorkbench(libraries = new LibraryRegistryImpl()): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries,
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

interface Session {
  readonly workbench: StructWorkbench
  readonly session: DocumentSession
  readonly document: ProjectDocumentV8
}

/** 打开门式刚架夹具（4 构件 / 2 支座 / 2 荷载样式 / 2 工况 / 1 组合）。 */
function setup(options: { readonly libraries?: LibraryRegistryImpl } = {}): Session {
  const workbench = createWorkbench(options.libraries)
  const session = new DocumentSession()
  const fixture = buildWorkspace('portal-frame').document
  // 先登记夹具 guid（recordOpen 才能把它认成"切工作区"，清空历史）。
  session.rememberFixture('portal-frame', fixture)
  const previous = readWorkbenchDocument({ structAnalysis: workbench })
  const attempt = openRequest(
    workbench,
    { document: fixture, mode: 'editable' },
    { opened: (document) => session.recordOpen(previous, document) },
  )
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt.error))
  return { workbench, session, document: workbench.document() }
}

/**
 * 一次"真实端点 + 记账 + 撤销 + 重做"的完整往返。
 *
 * 断言顺序与 server.ts 的路由逐行一致：先读操作前快照 → 调端点 → 成功才记账。
 */
function expectUndoRedo(
  label: string,
  endpoint: string,
  payload: unknown,
  apply: (service: StructWorkbench, payload: unknown) => { readonly ok: boolean },
  options: {
    readonly expectLabel?: string
    /**
     * 在取"操作前快照"之前准备夹具（例如先建好 v7 的 joint），并返回本次
     * 真正要发的请求体。准备动作不经过 session 记账，所以不占历史步。
     */
    readonly prepare?: (workbench: StructWorkbench) => unknown
  } = {},
): void {
  const { workbench, session } = setup()
  const requestPayload = options.prepare === undefined ? payload : options.prepare(workbench)
  const before = workbench.document()
  const result = apply(workbench, requestPayload)
  assert.equal(result.ok, true, `${label}：端点是这次撤销/重做用例的前置，必须成功`)
  assert.equal(recordEditRequest(session, endpoint, requestPayload, before, result.ok), true, `${label}：必须记一步`)
  if (options.expectLabel !== undefined) {
    assert.equal(session.historyState().undoLabel, options.expectLabel, label)
  }
  const after = workbench.document()
  assert.notDeepEqual(after, before, `${label}：编辑必须真的改了文档`)

  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true, `${label}：撤销应成功，实际 ${undone.ok ? '' : JSON.stringify(undone.error)}`)
  assert.deepEqual(workbench.document(), before, `${label}：撤销后文档必须逐字段回到操作前`)
  assert.equal(session.historyState().canUndo, false, `${label}：一步历史撤完即空`)
  assert.equal(session.historyState().canRedo, true, `${label}：撤销后这一步可重做`)

  const redone = redoRequest(workbench, session)
  assert.equal(redone.ok, true, `${label}：重做应成功，实际 ${redone.ok ? '' : JSON.stringify(redone.error)}`)
  assert.deepEqual(workbench.document(), after, `${label}：重做后文档必须回到撤销前`)
  assert.equal(session.historyState().canRedo, false, `${label}：重做栈被消费`)
}

/* ─────────────────────────── 标签（describeOperation） ─────────────────────────── */

test('标签：每类端点的操作名都可读，且用编辑前的文档补实体名', () => {
  const document = buildWorkspace('portal-frame').document
  const cases: readonly (readonly [string, unknown, string])[] = [
    ['/api/struct/members', { action: 'create', member: { kind: 'frame' } }, '新建构件'],
    [
      '/api/struct/members',
      { action: 'update', id: 2, member: { segments: 3 } },
      '修改构件 B1（#2）的细分段数',
    ],
    ['/api/struct/members', { action: 'update', id: 2, member: { releases: {} } }, '修改构件 B1（#2）的端部释放'],
    ['/api/struct/members', { action: 'remove', id: 2 }, '删除构件 #2'],
    ['/api/struct/members', { action: 'remove', id: 2, cascade: true }, '删除构件 #2（含引用）'],
    ['/api/struct/members/batch-remove', { ids: [1, 2, 3] }, '批量删除 3 个构件'],
    ['/api/struct/members/batch-remove', { ids: [] }, '批量删除构件'],
    [
      '/api/struct/members/batch-create',
      { members: [{ kind: 'surface' }, { kind: 'surface' }] },
      '批量新建 2 个构件',
    ],
    ['/api/struct/members/batch-create', { members: [] }, '批量新建构件'],
    ['/api/struct/members/reverse', { ids: [1, 2] }, '反转 2 个框架/索的连接方向'],
    ['/api/struct/members/reverse', { ids: [] }, '反转构件节点顺序'],
    ['/api/struct/nodes', { action: 'create', point: [0, 0, 7] }, '新建节点'],
    ['/api/struct/nodes', { action: 'remove', index: 0 }, '删除节点 #0'],
    ['/api/struct/joints', { coords: [[0, 0, 7]] }, '新建节点'],
    ['/api/struct/joints/batch-remove', { ids: [1, 2, 3] }, '批量删除 3 个节点'],
    ['/api/struct/joints/batch-remove', { ids: [] }, '批量删除节点'],
    [
      '/api/struct/joints/batch-update',
      { updates: [{ id: 1, patch: {} }, { id: 2, patch: {} }] },
      '批量指定 2 个节点属性',
    ],
    ['/api/struct/joints/batch-update', { updates: [] }, '批量指定节点属性'],
    ['/api/struct/joints/8', { support: null }, '修改或删除节点 #8'],
    ['/api/struct/joints/8/split', {}, '拆分节点 #8'],
    ['/api/struct/joints/join', { target: 1, source: 2 }, '合并节点'],
    ['/api/struct/links', { action: 'update', id: 3 }, '修改连接 #3'],
    ['/api/struct/loads', { action: 'add', load: { kind: 'nodal' } }, '施加荷载（nodal）'],
    ['/api/struct/patterns', { action: 'create', pattern: { name: '风载' } }, '新建荷载样式「风载」'],
    ['/api/struct/load-cases', { action: 'update', caseName: '恒载' }, '修改工况「恒载」'],
    [
      '/api/struct/load-combinations',
      { action: 'remove', combinationName: '基本组合' },
      '删除组合「基本组合」',
    ],
    [
      '/api/struct/definitions/material',
      { action: 'update', id: 'mat-1', material: { name: 'C30' } },
      '修改材料 C30（#mat-1）',
    ],
    [
      '/api/struct/definitions/frame-section',
      { action: 'delete', id: 'sec-2' },
      '删除框架截面 300×600（#sec-2）',
    ],
    [
      '/api/struct/definitions/solid-section',
      { action: 'update', id: 'sec-1', section: { name: '体块 C30', materialId: 'mat-1' } },
      '修改体块截面 体块 C30（#sec-1）',
    ],
    [
      '/api/struct/definitions/cable-section',
      { action: 'update', id: 'sec-2', section: { name: '主索 φ50', materialId: 'mat-1', area: 0.0019635 } },
      '修改索截面 主索 φ50（#sec-2）',
    ],
    ['/api/struct/definitions/import', { kind: 'section' }, '导入截面定义'],
    ['/api/struct/groups', { action: 'create', group: { name: '编组 1' } }, '新建编组「编组 1」'],
    ['/api/struct/groups', { action: 'update', id: 3, group: { name: '新名' } }, '修改编组 新名（#3）'],
    ['/api/struct/groups', { action: 'assign', id: 3, group: { name: '组' } }, '加入编组「组」'],
    ['/api/struct/groups', { action: 'unassign', id: 3 }, '从编组 #3移除构件'],
    ['/api/struct/groups', { action: 'remove', id: 3 }, '删除编组 #3'],
    ['/api/struct/import-dxf', { action: 'apply' }, '导入 DXF'],
    ['/api/struct/import-dxf', { action: 'preview' }, '预览 DXF 导入'],
    // ADR-0070 批次增强：轴线集合端点（批量删除 / 批量修改 / 批量追加）。
    ['/api/struct/axes', { ids: [1, 2, 3] }, '删除 3 条轴线'],
    ['/api/struct/axes', { updates: [{ id: 1, patch: {} }, { id: 2, patch: {} }] }, '修改 2 条轴线'],
    ['/api/struct/axes', { axes: [{ curve: { kind: 'line' } }] }, '新建 1 条轴线'],
    ['/api/struct/unknown-endpoint', {}, '编辑模型'],
  ]
  for (const [endpoint, payload, expected] of cases) {
    assert.equal(describeOperation(endpoint, payload, document), expected, endpoint)
  }
  const plateDocument = buildWorkspace('plate').document
  const surfaceIds = plateDocument.members
    .filter((member) => member.kind === 'surface')
    .slice(0, 2)
    .map((member) => member.id)
  assert.equal(
    describeOperation('/api/struct/members/reverse', { ids: surfaceIds }, plateDocument),
    `反转 ${surfaceIds.length} 个面的局部轴`,
    '面反转使用“局部轴”措辞',
  )
})

test('标签：畸形请求体不抛异常，退回笼统说法', () => {
  for (const payload of [null, undefined, 'x', 42, [], { action: 42 }]) {
    const label = describeOperation('/api/struct/members', payload)
    assert.equal(typeof label, 'string')
    assert.notEqual(label, '')
  }
})

test('recordEditRequest：失败 / 没有旧文档 / 未带 group 都不产生历史步', () => {
  const session = new DocumentSession()
  const document = buildWorkspace('portal-frame').document
  assert.equal(recordEditRequest(session, '/api/struct/members', {}, document, false), false)
  assert.equal(recordEditRequest(session, '/api/struct/members', {}, undefined, true), false)
  assert.equal(session.historyState().canUndo, false)
})

/* ─────────────────────────── 每类端点的撤销 / 重做 ─────────────────────────── */

test('构件：create → undo/redo', () => {
  const fixture = buildWorkspace('portal-frame').document
  const sectionId = fixture.frameSections[0]?.id
  assert.ok(sectionId !== undefined)
  const member = {
    kind: 'frame',
    points: [
      [0, 0, 6],
      [3, 0, 6],
    ],
    sectionId,
  }
  // v7：先建 joint（准备动作，不记账），再用 joint id 建构件。
  const prepare = (workbench: StructWorkbench): unknown => {
    let body: Record<string, unknown> = {}
    workbench.edit((store) => {
      body = memberBodyWithJoints(store, member)
    })
    return { action: 'create', member: body }
  }
  expectUndoRedo(
    '构件 create',
    '/api/struct/members',
    { action: 'create', member },
    (service, payload) => membersRequest(service, payload),
    { prepare },
  )
})

test('构件：update { segments } → undo/redo（标签点名细分段数）', () => {
  const payload = { action: 'update', id: 2, member: { segments: 3 } }
  expectUndoRedo(
    '构件 update segments',
    '/api/struct/members',
    payload,
    (service) => membersRequest(service, payload),
    { expectLabel: '修改构件 B1（#2）的细分段数' },
  )
})

test('构件：remove（级联引用）→ undo/redo', () => {
  const payload = { action: 'remove', id: 2, cascade: true }
  expectUndoRedo('构件 remove', '/api/struct/members', payload, (service) =>
    membersRequest(service, payload),
  )
})

test('孤立节点：create / remove → undo/redo', () => {
  const createPayload = { action: 'create', point: [0, 0, 7] as const }
  expectUndoRedo('节点 create', '/api/struct/nodes', createPayload, (service) =>
    nodesRequest(service, createPayload),
  )

  // remove 的前置（先有一个孤立节点）不记账：它在"操作前快照"之前完成。
  const { workbench, session } = setup()
  let isolatedJointId = 0
  workbench.edit((store) => {
    // v7：没有构件引用的 joint 就是孤立结点（与点画锚点同一语义）。
    isolatedJointId = store.addJoint([0, 0, 7])
  })
  const before = workbench.document()
  const removePayload = { action: 'remove', id: isolatedJointId }
  const removed = nodesRequest(workbench, removePayload)
  assert.equal(removed.ok, true, JSON.stringify(removed))
  recordEditRequest(session, '/api/struct/nodes', removePayload, before, removed.ok)
  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true)
  assert.deepEqual(workbench.document(), before)
  assert.equal(redoRequest(workbench, session).ok, true)
})

test('结点属性：支座设 / 移、局部系设 / 清 → undo/redo', () => {
  // ADR-0057：支座与局部系是结点属性，走 PATCH /api/struct/joints/:id。
  // 端点路径里的 id 只用于历史标签，真正的目标从当前文档按构件端点解析。
  const jointOf = (service: StructWorkbench, memberId: number): number => {
    const member = service.document().members.find((candidate) => candidate.id === memberId)
    assert.notEqual(member, undefined, `构件 ${memberId} 应存在`)
    if (member === undefined) throw new Error(`缺少构件 ${memberId}`)
    const jointId = member.joints[0]
    assert.notEqual(jointId, undefined)
    if (jointId === undefined) throw new Error(`构件 ${memberId} 没有端点`)
    return jointId
  }
  const patchJoint = (payload: unknown) => (service: StructWorkbench) =>
    jointPatchRequest(service, jointOf(service, 1), (payload ?? {}) as Record<string, unknown>)

  const setPayload = { support: { preset: 'pinned' } }
  expectUndoRedo('结点支座 set', '/api/struct/joints/2', setPayload, patchJoint(setPayload), {
    expectLabel: '修改或删除节点 #2',
  })

  // remove 的前置（先有支座）不记账：它在"操作前快照"之前完成。
  const { workbench, session } = setup()
  const jointId = jointOf(workbench, 1)
  workbench.edit((store) => store.setJointSupport(jointId, { preset: 'fixed' }))
  const before = workbench.document()
  const removePayload = { support: null }
  const removed = jointPatchRequest(workbench, jointId, removePayload)
  assert.equal(removed.ok, true, JSON.stringify(removed))
  recordEditRequest(session, `/api/struct/joints/${jointId}`, removePayload, before, removed.ok)
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.deepEqual(workbench.document(), before)
  assert.equal(redoRequest(workbench, session).ok, true)

  const axes = { x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] }
  const csysPayload = { csys: axes }
  expectUndoRedo('结点局部系 set', '/api/struct/joints/2', csysPayload, patchJoint(csysPayload))
})

test('连接（Link）：create / remove → undo/redo', () => {
  // v7：连接是 members 的 kind:'link'，按 joint id 引用（不再是 positions 坐标）。
  const linkMember = {
    kind: 'link',
    points: [
      [6, 0, 4],
      [6, 0, 0],
    ],
  }
  const prepare = (workbench: StructWorkbench): unknown => {
    let propertyId = ''
    workbench.edit((store) => {
      propertyId = store.addLinkProperty({
        id: '',
        name: '连接属性',
        type: 'linear',
        directions: { U3: { effectiveStiffness: 1e6 } },
      })
    })
    let body: Record<string, unknown> = {}
    workbench.edit((store) => {
      body = memberBodyWithJoints(store, { ...linkMember, linkPropertyId: propertyId })
    })
    return { action: 'create', link: { ...body, kind: 'link' } }
  }
  expectUndoRedo(
    '连接 create',
    '/api/struct/links',
    { action: 'create', link: linkMember },
    (service, payload) => linksRequest(service, payload),
    { prepare },
  )

  // remove 前置：先建一条连接（不记账），再记"删除"这一步。
  const { workbench, session } = setup()
  let linkId = 0
  workbench.edit((store) => {
    const propertyId = store.addLinkProperty({
      id: '',
      name: '删除前置连接属性',
      type: 'linear',
      directions: { U3: { effectiveStiffness: 1e6 } },
    })
    linkId = addMemberFromCoords(store, { ...linkMember, linkPropertyId: propertyId })
  })
  const before = workbench.document()
  const removePayload = { action: 'remove', id: linkId }
  const removed = linksRequest(workbench, removePayload)
  assert.equal(removed.ok, true, JSON.stringify(removed))
  recordEditRequest(session, '/api/struct/links', removePayload, before, removed.ok)
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.deepEqual(workbench.document(), before)
  assert.equal(redoRequest(workbench, session).ok, true)
})

test('荷载：add / remove → undo/redo', () => {
  // v7：结点荷载锚 joint id（不再按 `{member,end}`）。
  const prepare = (workbench: StructWorkbench): unknown => {
    let jointId = 0
    workbench.edit((store) => {
      jointId = jointIdAtMemberEnd(store, 2, 'j')
    })
    return {
      action: 'add',
      patternId: 10,
      load: { kind: 'nodal', joint: jointId, components: { fz: -2000 } },
    }
  }
  expectUndoRedo(
    '荷载 add',
    '/api/struct/loads',
    { action: 'add', patternId: 10, load: { kind: 'nodal', joint: 0, components: { fz: -2000 } } },
    (service, payload) => loadsRequest(service, payload),
    { prepare },
  )

  // remove 前置：pattern 10 已有一条荷载（夹具自带），直接删第 0 条。
  const removePayload = { action: 'remove', patternId: 10, loadIndex: 0 }
  expectUndoRedo('荷载 remove', '/api/struct/loads', removePayload, (service) =>
    loadsRequest(service, removePayload),
  )
})

test('荷载样式 / 工况 / 组合：create 与 remove → undo/redo', () => {
  const patternPayload = { action: 'create', pattern: { name: '测试样式', kind: 'live', loads: [] } }
  expectUndoRedo('样式 create', '/api/struct/patterns', patternPayload, (service) =>
    patternRequest(service, patternPayload),
  )

  const casePayload = {
    action: 'create',
    loadCase: { name: '测试工况', loads: [{ pattern: '恒载样式', factor: 1 }] },
  }
  expectUndoRedo('工况 create', '/api/struct/load-cases', casePayload, (service) =>
    caseRequest(service, casePayload),
  )

  const combinationPayload = {
    action: 'create',
    combination: {
      name: '测试组合',
      kind: 'linear-add',
      category: 'frequent',
      factors: { 恒载: 1 },
    },
  }
  expectUndoRedo('组合 create', '/api/struct/load-combinations', combinationPayload, (service) =>
    combinationRequest(service, combinationPayload),
  )

  const combinationRemove = { action: 'remove', combinationName: '基本组合' }
  expectUndoRedo('组合 remove', '/api/struct/load-combinations', combinationRemove, (service) =>
    combinationRequest(service, combinationRemove),
  )
})

test('定义（材料 / 截面）：create / update / delete → undo/redo', () => {
  const materialCreate = {
    action: 'create',
    material: {
      name: 'C40',
      kind: 'concrete',
      elastic: { E: 3.25e7, nu: 0.2, density: 24.516625 },
    },
  }
  expectUndoRedo('材料 create', '/api/struct/definitions/material', materialCreate, (service) =>
    materialDefinitionRequest(service, materialCreate),
  )

  const materialUpdate = {
    action: 'update',
    id: 'mat-1',
    material: {
      name: 'C30',
      kind: 'concrete',
      elastic: { E: 3.1e7, nu: 0.2, density: 24.516625 },
    },
  }
  expectUndoRedo('材料 update', '/api/struct/definitions/material', materialUpdate, (service) =>
    materialDefinitionRequest(service, materialUpdate),
  )

  const sectionUpdate = {
    action: 'update',
    id: 'sec-2',
    section: {
      name: '截面 300×600',
      family: 'frame',
      kind: 'uniform',
      parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.35, height: 0.6 }],
    },
  }
  expectUndoRedo('框架截面 update', '/api/struct/definitions/frame-section', sectionUpdate, (service) =>
    sectionDefinitionRequest(service, 'frame', sectionUpdate),
  )

  // delete 前置：先建一个没人引用的材料，再删它。
  const { workbench, session } = setup()
  const created = materialDefinitionRequest(workbench, materialCreate)
  assert.equal(created.ok, true, JSON.stringify(created))
  const createdId = created.ok ? created.id : 0
  const before = workbench.document()
  const deletePayload = { action: 'delete', id: createdId }
  const deleted = materialDefinitionRequest(workbench, deletePayload)
  assert.equal(deleted.ok, true, JSON.stringify(deleted))
  recordEditRequest(session, '/api/struct/definitions/material', deletePayload, before, deleted.ok)
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.deepEqual(workbench.document(), before)
  assert.equal(redoRequest(workbench, session).ok, true)
})

test('定义：从库导入 → undo/redo（导入也是文档编辑）', () => {
  const libraries = new LibraryRegistryImpl()
  libraries.register({
    id: 'test-lib',
    label: '测试材料库',
    kind: 'material',
    version: '1.0',
    list: () => [
      {
        entryId: 'C35',
        name: 'C35',
        kind: 'concrete',
        elastic: { E: 3.15e7, nu: 0.2, density: 24.516625 },
      },
    ],
    get: (entryId: string) =>
      entryId === 'C35'
        ? {
            entryId: 'C35',
            name: 'C35',
            kind: 'concrete',
            elastic: { E: 3.15e7, nu: 0.2, density: 24.516625 },
          }
        : undefined,
  })
  const { workbench, session } = setup({ libraries })
  const before = workbench.document()
  const payload = { kind: 'material', libraryId: 'test-lib', entryId: 'C35' }
  const imported = importDefinitionRequest(workbench, payload)
  assert.equal(imported.ok, true, JSON.stringify(imported))
  recordEditRequest(session, '/api/struct/definitions/import', payload, before, imported.ok)
  assert.equal(session.historyState().undoLabel, '导入材料定义')
  assert.equal(undoRequest(workbench, session).ok, true)
  assert.deepEqual(workbench.document(), before)
  assert.equal(redoRequest(workbench, session).ok, true)
})

/* ─────────────────────────── 一步的粒度 / 双栈语义 ─────────────────────────── */

test('多选批量：同一 historyGroup 的 N 个请求只算一步，撤销一次全部回退', () => {
  const { workbench, session } = setup()
  const before = workbench.document()
  const group = 'batch-1'
  const memberIds = [1, 2, 3]
  for (const id of memberIds) {
    const previous = workbench.document()
    const payload = {
      action: 'update',
      id,
      member: { releases: { j: [] } },
      historyGroup: group,
      historyLabel: '修改 3 根构件的端部释放',
    }
    const result = membersRequest(workbench, payload)
    assert.equal(result.ok, true, JSON.stringify(result))
    recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  }
  const state = session.historyState()
  assert.equal(state.undoSteps, 1, '整批动作只压一步（第一次请求前的快照）')
  assert.equal(state.undoLabel, '修改 3 根构件的端部释放', '批量标签覆盖单步标签')

  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true)
  assert.deepEqual(workbench.document(), before, '一次撤销把 3 根的修改全部回退')
})

test('不共享 historyGroup 的连续编辑各算一步（不猜"看起来像一批"）', () => {
  const { workbench, session } = setup()
  for (const [index, id] of [1, 2].entries()) {
    const previous = workbench.document()
    const payload = { action: 'update', id, member: { beta: 0.1 + index } }
    const result = membersRequest(workbench, payload)
    assert.equal(result.ok, true, JSON.stringify(result))
    recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  }
  assert.equal(session.historyState().undoSteps, 2)
})

test('redo 栈：任一新编辑清空；撤销 / 重做本身不产生新步', () => {
  const { workbench, session } = setup()
  const draw = (x: number) => {
    const previous = workbench.document()
    // v7：构件按 joint id 引用；先建点，再发 create。
    let body: Record<string, unknown> = {}
    workbench.edit((store) => {
      body = memberBodyWithJoints(store, {
        kind: 'frame',
        points: [
          [x, 0, 6],
          [x + 1, 0, 6],
        ],
        sectionId: 'sec-2',
      })
    })
    const payload = { action: 'create', member: body }
    const result = membersRequest(workbench, payload)
    assert.equal(result.ok, true, JSON.stringify(result))
    recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  }
  draw(0)
  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true)
  assert.equal(session.historyState().canRedo, true)

  // 不产生新历史步：撤销后步数仍是 0（内容已搬到重做栈）。
  assert.equal(session.historyState().undoSteps, 0)
  assert.equal(session.historyState().redoSteps, 1)

  draw(2)
  assert.equal(session.historyState().canRedo, false, '新编辑清空重做')
  assert.equal(session.historyState().redoSteps, 0)
})

test('撤销 / 重做往返多步：栈深与顺序正确', () => {
  const { workbench, session } = setup()
  const states: ProjectDocumentV8[] = [workbench.document()]
  for (const id of [1, 2, 3]) {
    const previous = workbench.document()
    const payload = { action: 'update', id, member: { beta: 0.2 } }
    const result = membersRequest(workbench, payload)
    assert.equal(result.ok, true, JSON.stringify(result))
    recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
    states.push(workbench.document())
  }
  assert.equal(session.historyState().undoSteps, 3)

  for (let index = 2; index >= 0; index -= 1) {
    assert.equal(undoRequest(workbench, session).ok, true)
    assert.deepEqual(workbench.document(), states[index])
  }
  assert.equal(session.historyState().canUndo, false)
  assert.equal(session.historyState().redoSteps, 3)

  for (let index = 1; index <= 3; index += 1) {
    assert.equal(redoRequest(workbench, session).ok, true)
    assert.deepEqual(workbench.document(), states[index])
  }
  assert.equal(session.historyState().canRedo, false)
  assert.equal(session.historyState().undoSteps, 3)
})

/* ─────────────────────────── 上限 / 内存 ─────────────────────────── */

test('步数上限：超限淘汰最旧，dropped 如实计数，栈顶仍是最新一步', () => {
  const { workbench } = setup()
  const session = new DocumentSession({ maxSteps: 3 })
  // 夹具登记与打开不经过这个 session（上面 setup 的 session 另开），这里只关心记账。
  for (const id of [1, 2, 3, 4, 5]) {
    const previous = workbench.document()
    const payload = { action: 'update', id: id <= 4 ? id : 1, member: { beta: 0.3 } }
    const result = membersRequest(workbench, payload)
    assert.equal(result.ok, true, JSON.stringify(result))
    recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  }
  const state = session.historyState()
  assert.equal(state.undoSteps, 3, '最多保留 3 步')
  assert.equal(state.dropped, 2, '淘汰最旧两步')
})

test('内存上限：总字节超限淘汰最旧；单份快照超上限也保留（可撤自己）', () => {
  const document = buildWorkspace('portal-frame').document
  const session = new DocumentSession({ maxBytes: 1 })
  const first = { ...document, name: '第一份' }
  const second = { ...document, name: '第二份' }
  session.recordStep('第一步', first, { scope: 'edit' })
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().canUndo, true, '单份就超上限也要保留')
  assert.ok(session.historyState().bytes > 1)

  session.recordStep('第二步', second, { scope: 'edit' })
  const state = session.historyState()
  assert.equal(state.undoSteps, 1, '超上限时淘汰最旧')
  assert.equal(state.undoLabel, '第二步')
  assert.equal(state.dropped, 1)
})

test('大文档（9800 构件）：快照字节与撤销耗时可测量，不无限增长', () => {
  const fixture = buildWorkspace('portal-frame').document
  const sectionId = fixture.frameSections[0]?.id
  assert.ok(sectionId !== undefined)
  const memberCount = 9800
  // v7：每根构件两个 joint，坐标只在 joints[] 里。
  const bigJoints = Array.from({ length: memberCount }, (_, index) => [
    { id: index * 2 + 1, coords: [index * 6, 0, 0] as const },
    { id: index * 2 + 2, coords: [index * 6, 0, 4] as const },
  ]).flat()
  const big: ProjectDocumentV8 = {
    ...fixture,
    name: '大模型',
    nextId: memberCount + 1,
    nextJointId: memberCount * 2 + 1,
    joints: bigJoints,
    members: Array.from({ length: memberCount }, (_, index) => ({
      id: index + 1,
      kind: 'frame' as const,
      sectionId,
      joints: [index * 2 + 1, index * 2 + 2],
    })),
  }

  const { workbench, session } = setup()
  // 工作台当前是门式刚架（4 构件）；把"大模型编辑前"的快照记成一步，
  // 撤销时恢复 9800 构件的那份——快照大小与恢复耗时都在这一步测。
  const started = performance.now()
  session.recordStep('大文档编辑', big, { scope: 'edit' })
  const captureMs = performance.now() - started
  const state = session.historyState()
  assert.equal(state.undoSteps, 1)
  // 合成文档只有构件与几何（没有荷载/定义），9800 构件约 0.9 MB；真实工程
  // 文档带荷载、阶段、组合会更大。门槛按"至少是几十万字节"量级断言。
  assert.ok(state.bytes > 500_000, `9800 构件快照应达数百 KB，实际 ${state.bytes} 字节`)

  const undoStarted = performance.now()
  const undone = undoRequest(workbench, session)
  const undoMs = performance.now() - undoStarted
  assert.equal(undone.ok, true, undone.ok ? '' : JSON.stringify(undone.error))
  assert.equal(workbench.document().members.length, memberCount, '撤销恢复的正是 9800 构件快照')

  const redone = redoRequest(workbench, session)
  assert.equal(redone.ok, true)
  assert.equal(workbench.document().members.length, 4)

  // 上限是"经验上可接受"的上界，不是性能门禁；记录实测值方便回归对比。
  assert.ok(captureMs < 5_000, `快照 + 估算耗时应在秒级，实际 ${captureMs.toFixed(0)} ms`)
  assert.ok(undoMs < 30_000, `撤销耗时应在秒级，实际 ${undoMs.toFixed(0)} ms`)
  console.log(
    `[P81] 9800 构件快照 ${state.bytes} 字节 / capture ${captureMs.toFixed(0)} ms / undo ${undoMs.toFixed(0)} ms`,
  )
})

/* ─────────────────────────── 打开 / 切工作区 ─────────────────────────── */

test('打开夹具（切工作区）清空历史：旧文档的编辑不能"撤"到新工作区', () => {
  const { workbench, session } = setup()
  const previous = workbench.document()
  const payload = { action: 'update', id: 2, member: { beta: 0.1 } }
  const result = membersRequest(workbench, payload)
  recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  assert.equal(session.historyState().canUndo, true)

  const plate = buildWorkspace('plate').document
  session.rememberFixture('plate', plate)
  const beforeSwitch = readWorkbenchDocument({ structAnalysis: workbench })
  const attempt = openRequest(
    workbench,
    { document: plate, mode: 'editable' },
    { opened: (document) => session.recordOpen(beforeSwitch, document) },
  )
  assert.equal(attempt.ok, true)
  assert.equal(session.historyState().canUndo, false)
  assert.equal(session.historyState().canRedo, false)
  assert.equal(undoRequest(workbench, session).ok, false)
})

test('文件页"打开"（clear）清空历史，不产生撤销步', () => {
  const session = new DocumentSession()
  const portal = buildWorkspace('portal-frame').document
  const cantilever = buildWorkspace('cantilever').document
  session.recordStep('编辑', portal, { scope: 'edit' })
  session.recordOpen(portal, cantilever, undefined, { clear: true })
  assert.equal(session.historyState().canUndo, false)

  // 不带 clear 的非夹具替换 = 轴网生成 / 替换模型：保留一步。
  const generated = buildWorkspace('cantilever').document
  session.noteGenerated(generated)
  session.recordOpen(portal, generated)
  assert.equal(session.historyState().canUndo, true)
  assert.equal(session.historyState().undoLabel, '轴网生成')
})

test('打开别的磁盘项目（工作区 id 变了）清空历史', () => {
  const session = new DocumentSession()
  const a = { ...buildWorkspace('portal-frame').document, guid: newGuid() }
  const b = { ...buildWorkspace('cantilever').document, guid: newGuid() }
  session.noteOpened(a, 'fs:a')
  session.recordStep('编辑 A', a, { scope: 'edit' })
  assert.equal(session.historyState().canUndo, true)
  session.recordOpen(a, b, 'fs:b')
  assert.equal(session.historyState().canUndo, false, '不跨工作区撤销')
})

/* ─────────────────────────── 锁定 / 空栈 / 失败 ─────────────────────────── */

test('锁定态：撤销 / 重做返回 model-locked，一个 open() 都不调用', () => {
  const { workbench, session } = setup()
  const previous = workbench.document()
  const payload = { action: 'update', id: 2, member: { beta: 0.1 } }
  const result = membersRequest(workbench, payload)
  recordEditRequest(session, '/api/struct/members', payload, previous, result.ok)
  const afterEdit = workbench.document()

  const lockedUndo = undoRequest(workbench, session, { locked: true })
  assert.equal(lockedUndo.ok, false)
  if (lockedUndo.ok) return
  assert.equal(lockedUndo.error.code, 'model-locked')
  assert.match(lockedUndo.error.message, /模型已锁定/)
  assert.match(lockedUndo.error.message, /解锁/)
  assert.equal(lockedUndo.canUndo, true, '锁定拒绝不能吃掉撤销点')
  assert.deepEqual(workbench.document(), afterEdit, '锁定态文档一个字节都不改')

  assert.equal(redoRequest(workbench, session, { locked: true }).ok, false)
})

test('空栈：nothing-to-undo / nothing-to-redo（可操作错误，不是 500）', () => {
  const { workbench, session } = setup()
  const undo = undoRequest(workbench, session)
  assert.equal(undo.ok, false)
  if (undo.ok) return
  assert.equal(undo.error.code, 'nothing-to-undo')
  assert.match(undo.error.message, /没有可撤销的操作/)

  const redo = redoRequest(workbench, session)
  assert.equal(redo.ok, false)
  if (redo.ok) return
  assert.equal(redo.error.code, 'nothing-to-redo')
  assert.match(redo.error.message, /没有可重做的操作/)
})

test('撤销失败（工作台拒绝 open）时撤销点保留，可重试；错误带原文', () => {
  const session = new DocumentSession()
  session.recordStep('编辑', buildWorkspace('portal-frame').document, { scope: 'edit' })
  // 模拟"正在求解"：换文档被服务面拒绝（读当前文档仍成功）。
  const service = fakeAnalysisService({
    document: () => buildWorkspace('plate').document,
    open: () => {
      throw new Error('正在计算（已 12 ms），请等它结束')
    },
  })
  const attempt = undoRequest(service, session)
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'undo-failed')
  assert.match(attempt.error.message, /正在计算/)
  assert.match(attempt.error.message, /撤销点已保留/)
  assert.equal(session.historyState().canUndo, true)
})

/* ─────────────────────────── 结果过期（inputHash 机制） ─────────────────────────── */

test('撤销 / 重做恢复文档时带 preserveResults：结果过期交给 inputHash 判定，不重算', () => {
  const session = new DocumentSession()
  const before = buildWorkspace('portal-frame').document
  session.recordStep('修改构件 B1（#2）的细分段数', before, { scope: 'edit' })

  const opened: { document: ProjectDocumentV8; options: unknown }[] = []
  const current = { ...buildWorkspace('plate').document, guid: newGuid() }
  const service = fakeAnalysisService({
    document: () => current,
    open: (document: ProjectDocumentV8, options?: unknown) => {
      opened.push({ document, options })
    },
  })
  const attempt = undoRequest(service, session)
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt.error))
  assert.equal(opened.length, 1)
  assert.equal(opened[0]?.document.guid, before.guid)
  // 恢复用宽松打开（旧文档可能是宽松打开的），并保留结果缓存让 inputHash 判定。
  assert.deepEqual(opened[0]?.options, { mode: 'editable', preserveResults: true })
  assert.equal(session.historyState().canRedo, true)

  const redo = redoRequest(service, session)
  assert.equal(redo.ok, true)
  assert.deepEqual(opened[1]?.options, { mode: 'editable', preserveResults: true })
})

/* ─────────────────────── 服务端锁 / 工具复用记账 ─────────────────────── */

test('服务端锁：setLocked 幂等；stateWithHistory 把 locked 一起下发', () => {
  const session = new DocumentSession()
  assert.equal(session.locked, false)
  assert.equal(session.setLocked(true), true)
  assert.equal(session.locked, true)
  assert.equal(session.setLocked(true), false, '同值重复调用不重复通知')
  assert.equal(session.setLocked(false), true)
  assert.equal(session.locked, false)

  session.setLocked(true)
  const state = stateWithHistory({ ok: true, profile: 'struct' }, session)
  assert.equal(state.locked, true)
  assert.equal(state.history.canUndo, false)
  assert.equal(state.profile, 'struct')
})

test('sameDocument：键顺序不同仍算同一模型；值不同算不同', () => {
  const document = buildWorkspace('portal-frame').document
  // 场景来自 `store.updateMember`：定义字段在前、id 在最后。
  const member = document.members[0]
  assert.ok(member !== undefined)
  const { id, ...definition } = member
  const reordered = {
    ...document,
    members: [{ ...definition, id }, ...document.members.slice(1)],
  }
  assert.equal(sameDocument(document, reordered), true, '键顺序不是模型变化')

  const changed = { ...document, name: `${document.name}（改）` }
  assert.equal(sameDocument(document, changed), false)
})

test('recordHistoryEdit：成功记一步；无变化 / 抛错都不记步', () => {
  const session = new DocumentSession()
  let current = buildWorkspace('portal-frame').document
  const service = { document: () => current }

  const changed = recordHistoryEdit(session, service, '测试编辑', () => {
    current = { ...current, name: `${current.name}（改）` }
    return 'ok'
  })
  assert.equal(changed.recorded, true)
  assert.equal(changed.value, 'ok')
  assert.equal(session.historyState().undoSteps, 1)
  assert.equal(session.historyState().undoLabel, '测试编辑')

  const unchanged = recordHistoryEdit(session, service, '测试无变化', () => 'same')
  assert.equal(unchanged.recorded, false)
  assert.equal(session.historyState().undoSteps, 1, '无变化不记步')

  assert.throws(
    () =>
      recordHistoryEdit(session, service, '测试失败', () => {
        throw new Error('编辑失败了')
      }),
    /编辑失败了/,
  )
  assert.equal(session.historyState().undoSteps, 1, '失败不记步')
})

test('服务端锁：换新会话（切 profile）后锁复位，快照随之下发 false', () => {
  const previous = new DocumentSession()
  assert.equal(previous.setLocked(true), true)
  assert.equal(previous.locked, true)

  // `server.ts` 的 profile 切换用 `new DocumentSession()` 清空会话：锁不能
  // 跟着旧 profile 进新环境（旧文档、历史、夹具表同理）。
  const next = new DocumentSession()
  assert.equal(next.locked, false, '新会话默认未锁定')
  const snapshot = stateWithHistory({ document: null }, next)
  assert.equal(snapshot.locked, false, '/api/struct/state 必须如实下发新会话的锁态')
})
