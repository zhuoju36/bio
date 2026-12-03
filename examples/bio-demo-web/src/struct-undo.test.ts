/**
 * 撤销契约：生成 → Ctrl+Z → 回到生成前的模型。
 *
 * 为什么不是命令栈撤销、为什么只支持一步，见 `struct-undo.ts` 文件头（当前
 * 文件所有权内 `edit()` 不做事务分组、`transaction()` 不允许嵌套，而生成器
 * 自带一个事务）。这里锁用户**能看到**的结果：
 *
 *  1. 生成 105 构件后撤销 → 工作台文档回到 4 根构件的门式刚架夹具；
 *  2. 撤销只覆盖"替换模型"一步：再撤一次明确回答"没有可撤销的操作"；
 *  3. 连续生成两次 → 撤销回到**上一次生成**（不是跳回夹具）；
 *  4. 切换工作区不产生撤销点；撤销失败时撤销点保留（可重试）。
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

import { DocumentSession, readWorkbenchDocument } from './current-document.ts'
import { generateRequest } from './generate-endpoint.ts'
import { buildWorkspace } from './model.ts'
import { buildStateResponse } from './state.ts'
import { undoRequest } from './struct-undo.ts'
import { openRequest } from './struct-open.ts'
import { buildStructSnapshot } from './struct-snapshot.ts'
import { fakeAnalysisService } from './struct-wiring-test-helpers.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 不带求解器的工作台：撤销/打开/快照都不需要选求解器。 */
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

/** 105 构件（含 18 块板）的生成参数。 */
function generateWithSlabs(): Record<string, unknown> {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    want: { slabs: true },
    load: { floorDead: 2000 },
  }
}

/** 87 构件（不含板）的生成参数——用来区分"撤销到上一次生成"。 */
function generateWithoutSlabs(): Record<string, unknown> {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    defaults: {},
    want: {},
  }
}

function generate(options: Record<string, unknown>): ProjectDocumentV7 {
  const attempt = generateRequest({ options })
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt))
  return attempt.document
}

/** 工作台当前文档的构件数（快照 = 面板/树读的那份）。 */
function memberCount(workbench: StructWorkbench): number {
  const snapshot = buildStructSnapshot(workbench).document
  assert.notEqual(snapshot, null, '快照里必须有文档')
  return snapshot === null ? -1 : snapshot.members.length
}

/** 模拟宿主"读 /api/state → 交给工作台打开"（并登记撤销点/归属）。 */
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

/** 打开门户夹具并把归属登记好（生成前的基准状态）。 */
function openPortalFrame(
  workbench: StructWorkbench,
  session: DocumentSession,
): ProjectDocument | ProjectDocumentV7 {
  const state = buildStateResponse('portal-frame', {}, { workbench: { structAnalysis: workbench }, session })
  hostOpen(workbench, session, state.projectDocument)
  return state.projectDocument
}

/* ───────────────────────── 生成 → 撤销 → 回到夹具 ───────────────────────── */

test('生成 105 构件后撤销：工作台文档回到 4 构件的门式刚架，来源回到 fixture', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  const fixture = openPortalFrame(workbench, session)
  assert.equal(memberCount(workbench), 4)

  hostOpen(workbench, session, generate(generateWithSlabs()))
  assert.equal(memberCount(workbench), 105, '生成后工作台里应是 105 构件')

  const attempt = undoRequest(workbench, session)
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt.error))
  if (!attempt.ok) return
  assert.equal(attempt.members, 4)
  assert.equal(attempt.origin, 'fixture')
  assert.equal(attempt.document.guid, fixture.guid)
  assert.equal(memberCount(workbench), 4, '树/表格读的文档必须回到生成前')

  // /api/state 也跟着回到生成前：origin=fixture、4 根构件。
  const state = buildStateResponse('portal-frame', {}, { workbench: { structAnalysis: workbench }, session })
  assert.equal(state.origin, 'fixture')
  assert.equal(state.projectDocument.members.length, 4)
  assert.equal(state.members.length, 4)

  // 只支持一步：再撤一次要**明确**回答，而不是默默什么都不做。
  const again = undoRequest(workbench, session)
  assert.equal(again.ok, false)
  if (again.ok) return
  assert.equal(again.error.code, 'nothing-to-undo')
  assert.match(again.error.message, /没有可撤销的操作/)
})

test('连续生成两次后撤销：回到上一次生成的模型（origin 仍是 workbench）', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  openPortalFrame(workbench, session)

  const first = generate(generateWithSlabs())
  hostOpen(workbench, session, first)
  const second = generate(generateWithoutSlabs())
  hostOpen(workbench, session, second)
  assert.equal(memberCount(workbench), 87)

  const attempt = undoRequest(workbench, session)
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt.error))
  if (!attempt.ok) return
  assert.equal(attempt.origin, 'workbench')
  assert.equal(attempt.document.guid, first.guid)
  assert.equal(attempt.members, 105)
  assert.equal(memberCount(workbench), 105)

  const state = buildStateResponse('portal-frame', {}, { workbench: { structAnalysis: workbench }, session })
  assert.equal(state.origin, 'workbench')
  assert.equal(state.projectDocument.guid, first.guid)
})

test('切换工作区不产生撤销点：Ctrl+Z 不会把用户"撤"回旧工作区', () => {
  const workbench = createWorkbench()
  const session = new DocumentSession()
  openPortalFrame(workbench, session)
  hostOpen(workbench, session, generate(generateWithSlabs()))
  assert.equal(session.undoAvailable, true)

  // 切到 plate：宿主读 /api/state（plate 夹具）→ 打开。这是换场景，不是替换模型。
  const plateState = buildStateResponse('plate', {}, { workbench: { structAnalysis: workbench }, session })
  assert.equal(plateState.origin, 'fixture')
  hostOpen(workbench, session, plateState.projectDocument)
  assert.equal(session.undoAvailable, false)

  const attempt = undoRequest(workbench, session)
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'nothing-to-undo')
  assert.equal(memberCount(workbench), plateState.projectDocument.members.length)
})

test('撤销失败（工作台拒绝 open）时撤销点保留，可重试', () => {
  const session = new DocumentSession()
  const previous = buildWorkspace('cantilever').document
  session.captureUndo(previous)

  // 编排服务拒绝换文档（例如正在计算）——撤销失败不能顺手把撤销点也吃掉。
  const failing = fakeAnalysisService({
    open: () => {
      throw new Error('正在计算（已 12 ms），请等它结束')
    },
  })
  const attempt = undoRequest(failing, session)
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'undo-failed')
  assert.match(attempt.error.message, /正在计算/)
  assert.equal(session.undoAvailable, true, '撤销点必须保留，用户可以重试')
})

test('没有撤销点时明确失败，不静默成功', () => {
  const session = new DocumentSession()
  const workbench = createWorkbench()
  const attempt = undoRequest(workbench, session)
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'nothing-to-undo')
})
