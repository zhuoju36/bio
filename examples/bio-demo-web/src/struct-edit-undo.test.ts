/**
 * `POST /api/struct/undo` 对**点画编辑**的撤销语义。
 *
 * 背景（见 `struct-undo.ts`）：工作台服务面没有暴露命令栈的 `undo()`，所以点画
 * 端点在 `edit()` 之前留一份文档快照，Ctrl+Z 先撤最近一次编辑；编辑栈清空后才
 * 回落到"整份替换文档"的撤销点。这里锁两件用户可见的事：
 *
 *  1. 画一根构件 → Ctrl+Z → 构件消失（不是"没有可撤销的操作"）；
 *  2. 生成替换 + 点画编辑并存时，先撤编辑、再撤替换——历史是**一条线**；
 *  3. 撤销用的 `open()` 失败时撤销点保留（可重试）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { ProjectDocument, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import { DocumentSession, readWorkbenchDocument } from './current-document.ts'
import { membersRequest } from './struct-edit.ts'
import { generateRequest } from './generate-endpoint.ts'
import { buildWorkspace } from './model.ts'
import { buildStateResponse } from './state.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { openRequest } from './struct-open.ts'
import { undoRequest } from './struct-undo.ts'

function createWorkbench(): StructWorkbench {
  return new StructWorkbench({
    solvers: new StructSolverRegistryImpl(),
    specializations: new StructSpecializationRegistry(),
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })
}

function hostOpen(
  workbench: StructWorkbench,
  session: DocumentSession,
  document: ProjectDocument | ProjectDocumentV7,
): void {
  const previous = readWorkbenchDocument({ structAnalysis: workbench })
  const attempt = openRequest(
    workbench,
    { document, mode: 'editable' },
    { opened: (loaded) => session.recordOpen(previous, loaded) },
  )
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt.error))
}

function memberCount(workbench: StructWorkbench): number {
  const snapshot = buildStructSnapshot(workbench).document
  assert.notEqual(snapshot, null)
  return snapshot === null ? -1 : snapshot.members.length
}

/** 夹具的门式刚架（4 构件）。 */
function portalFrame(): ProjectDocumentV7 {
  return buildWorkspace('portal-frame').document
}

/**
 * 模拟宿主"读 /api/state → 交给工作台打开"：夹具正文会被 `DocumentSession`
 * 记住 guid，`recordOpen` 才能把它识别成"切工作区"而不是"替换模型"。
 */
function hostOpenWorkspace(
  workbench: StructWorkbench,
  session: DocumentSession,
  workspaceId: string,
): void {
  const state = buildStateResponse(workspaceId, {}, {
    workbench: { structAnalysis: workbench },
    session,
  })
  hostOpen(workbench, session, state.projectDocument)
}

/**
 * 模拟 server.ts 的一次点画请求：读文档 → 端点写文档 → 成功即压撤销点。
 *
 * 与 HTTP 帧里的顺序**逐行一致**（`captureEdit` 用的是 `edit()` 之前的快照），
 * 这样这条测试才真的覆盖生产路径，而不是另写一套乐观逻辑。
 */
function drawMember(service: StructAnalysisService, session: DocumentSession) {
  // v7：点画先建 joint（吸附复用已有节点），构件只按 joint id 引用。
  let joints: readonly number[] = []
  service.edit((store) => {
    joints = store.addJoints([
      [0, 0, 0],
      [0, 0, 3],
    ]).map((joint) => joint.id)
  })
  const previous = service.document()
  const section = previous.frameSections[0]
  const material = previous.materials[0]
  assert.ok(section, '夹具必须有截面')
  assert.ok(material, '夹具必须有材料')
  const result = membersRequest(service, {
    action: 'create',
    member: {
      kind: 'frame',
      joints,
      sectionId: section.id,
      materialId: material.id,
    },
  })
  if (result.ok) session.captureEdit(previous)
  return result
}

test('点画构件后 Ctrl+Z：构件消失（scope = edit），再撤一次回 nothing-to-undo', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  hostOpen(workbench, session, portalFrame())
  assert.equal(memberCount(workbench), 4)

  const drawn = drawMember(workbench, session)
  assert.equal(drawn.ok, true, drawn.ok ? '' : JSON.stringify(drawn.issues))
  assert.equal(memberCount(workbench), 5)

  const undone = undoRequest(workbench, session)
  assert.equal(undone.ok, true, undone.ok ? '' : JSON.stringify(undone.error))
  if (!undone.ok) return
  assert.equal(undone.scope, 'edit')
  assert.equal(undone.members, 4, '工作台文档回到画之前')

  // 没有"整份替换"的撤销点：再按一次应明确回答没有可撤销的操作。
  const again = undoRequest(workbench, session)
  assert.equal(again.ok, false)
  if (again.ok) return
  assert.equal(again.error.code, 'nothing-to-undo')
})

test('生成替换 + 点画编辑：先撤编辑、再撤替换（一条线性历史）', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  hostOpen(workbench, session, portalFrame())

  const generated = generateRequest({
    options: {
      axisX: { spans: [6, 6, 6] },
      axisY: { spans: [5, 5] },
      stories: { heights: [3.6, 3.6, 3.6] },
      defaults: {},
      want: {},
    },
  })
  assert.equal(generated.ok, true, generated.ok ? '' : JSON.stringify(generated.error))
  if (!generated.ok) return
  hostOpen(workbench, session, generated.document)
  const generatedCount = memberCount(workbench)

  const drawn = drawMember(workbench, session)
  assert.equal(drawn.ok, true, drawn.ok ? '' : JSON.stringify(drawn.issues))
  assert.equal(memberCount(workbench), generatedCount + 1)

  const first = undoRequest(workbench, session)
  assert.equal(first.ok, true, first.ok ? '' : JSON.stringify(first.error))
  if (!first.ok) return
  assert.equal(first.scope, 'edit')
  assert.equal(first.members, generatedCount, '先撤掉刚画的构件')

  const second = undoRequest(workbench, session)
  assert.equal(second.ok, true, second.ok ? '' : JSON.stringify(second.error))
  if (!second.ok) return
  assert.equal(second.scope, 'replacement')
  assert.equal(second.members, 4, '再撤掉生成，回到夹具')
})

test('撤销打开失败时：版本/打开错误原样报出，撤销点保留可重试', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  hostOpen(workbench, session, portalFrame())
  const before = workbench.document()
  session.captureEdit(before)

  // 用一个缺 document() 的替身模拟"工作台拒绝打开"：撤销必须失败并保留撤销点。
  const broken: StructAnalysisService = {
    ...workbench,
    open: () => {
      throw new Error('模拟：工作台正在求解，拒绝替换文档')
    },
  } as unknown as StructAnalysisService
  const attempt = undoRequest(broken, session)
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'undo-failed')
  assert.match(attempt.error.message, /撤销点已保留/)
  assert.equal(session.editUndoAvailable, true)
})

test('切换工作区清空编辑撤销点：旧文档的编辑不能"撤"到新工作区', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  hostOpen(workbench, session, portalFrame())
  drawMember(workbench, session)
  assert.equal(session.editUndoAvailable, true)

  // 打开另一个工作区的夹具（切工作区）→ 两栈都清。
  hostOpenWorkspace(workbench, session, 'plate')
  assert.equal(session.editUndoAvailable, false)
  const attempt = undoRequest(workbench, session)
  assert.equal(attempt.ok, false)
})

test('文档快照往返保留点画产生的 isolatedNodes（编辑后重新打开不丢）', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  hostOpen(workbench, session, portalFrame())
  const document = workbench.document()
  const store = StructModelStore.from(document)
  // v7：没有构件引用的 joint 就是孤立结点。
  store.addJoint([0, 0, 6])
  // 模拟 server 在成功编辑后把新文档（v7）交回工作台。
  hostOpen(workbench, session, store.documentV7())
  const reopened = workbench.document()
  // v7：没有构件引用的 joint 就是孤立结点（没有独立数组）。
  const isolated = reopened.joints.filter(
    (joint) => !reopened.members.some((member) => member.joints.includes(joint.id)),
  )
  assert.deepEqual(isolated.map((joint) => joint.coords), [[0, 0, 6]])
})
