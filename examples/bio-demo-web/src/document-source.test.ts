/**
 * **单一数据来源**的集成测试：`/api/state` 与 `/api/solve` 必须读同一份文档。
 *
 * 这是"轴网生成后画布还停在旧门式刚架"那个缺陷的回归测试。断言对应验收：
 *
 *  1. 生成 105 构件并交给工作台后，`/api/state` 与 `/api/solve` 读的是**同一份**
 *     文档（guid 相同、结点数相同），几何 105 构件 / 48 结点 / 12 支座；
 *  2. 切换工作区（`plate`）后来源变回 `fixture`，几何也回到方板——
 *     "工作台有文档"不能把上一份生成模型糊到新工作区上；
 *  3. 工作台没有文档时仍是 `fixture`（原有行为不能被改坏）。
 *
 * 用会记账的假编排服务：本用例锁的是"读哪份文档"，不是 FEMRS 的数值；真机数值
 * 由 `assembly.test.ts` / `workspaces.test.ts` 覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ProjectDocument, ProjectDocumentV7 } from '@building-in-one/bio-struct-analysis'

import {
  DocumentSession,
  UnknownWorkspaceError,
  readWorkbenchDocument,
} from './current-document.ts'
import { generateRequest } from './generate-endpoint.ts'
import { buildStateResponse } from './state.ts'
import { solveRequest } from './solve.ts'
import { openRequest } from './struct-open.ts'
import { fakeAnalysisService, sampleRun } from './struct-wiring-test-helpers.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 轴网生成参数：3 层 × 3×2 跨，**含板** → 48 结点 / 105 构件（截图里的那组）。 */
function generateOptions(): Record<string, unknown> {
  return {
    axisX: { spans: [6, 6, 6] },
    axisY: { spans: [5, 5] },
    stories: { heights: [3.6, 3.6, 3.6] },
    want: { slabs: true },
    load: { floorDead: 2000 },
  }
}

/** 生成一份 105 构件的文档（纯函数，不碰任何进程内状态）。 */
function generatedDocument(): ProjectDocumentV7 {
  const attempt = generateRequest({ options: generateOptions() })
  assert.equal(attempt.ok, true, attempt.ok ? '' : JSON.stringify(attempt))
  return attempt.document
}

/**
 * 一个会记账的假编排服务：`open()` 存下文档、`document()` 深副本返回、
 * `run()` 给一份固定结果。`/api/state` 与 `/api/solve` 因此走同一条链路。
 */
function createRecordingService(): {
  readonly service: ReturnType<typeof fakeAnalysisService>
  current(): ProjectDocument | ProjectDocumentV7 | undefined
} {
  let opened: ProjectDocument | ProjectDocumentV7 | undefined
  const service = fakeAnalysisService({
    open: (document: ProjectDocument | ProjectDocumentV7) => {
      opened = document
    },
    document: () => {
      if (opened === undefined) throw new Error('还没有打开项目文档：请先调用 open()。')
      // 替身把宿主交给它的文档原样存下；本阶段宿主可能交 v7。服务面类型仍按
      // 旧契约标 v6（真实工作台 `document()` 也确实返回 v6 视图），这里只是
      // 测试替身的运行时形状更宽——断言按实际值断言，不按类型断言。
      return structuredClone(opened) as unknown as ProjectDocumentV7
    },
    // `openRequest` 会在打开成功后读这两个出口（展示口径与禁令）；替身给空清单/可分析。
    documentIssues: () => [],
    analysisBlocked: () => false,
    run: async () => sampleRun(),
  })
  return { service, current: () => opened }
}

/** 模拟宿主"读 /api/state → 交给工作台打开"（`app.js` 的那条链）。 */
function hostOpen(
  service: ReturnType<typeof fakeAnalysisService>,
  session: DocumentSession,
  document: ProjectDocument | ProjectDocumentV7,
): void {
  const previous = readWorkbenchDocument({ structAnalysis: service })
  const attempt = openRequest(
    service,
    { document, mode: 'editable' },
    { opened: (loaded) => session.recordOpen(previous, loaded) },
  )
  assert.equal(attempt.ok, true, attempt.ok ? '' : attempt.error)
}

/* ───────────────────── 生成后：两条通道同一份文档 ───────────────────── */

test('生成 105 构件后：/api/state 与 /api/solve 都读工作台文档（origin=workbench）', async () => {
  const recorder = createRecordingService()
  const session = new DocumentSession()
  const context = { workbench: { structAnalysis: recorder.service }, session }

  // ① 首屏：工作台没有文档 → 夹具。
  const fixtureState = buildStateResponse('portal-frame', {}, context)
  assert.equal(fixtureState.origin, 'fixture')
  assert.equal(fixtureState.projectDocument.members.length, 4, '门式刚架夹具是 4 根构件')

  // ② 宿主把夹具交给工作台打开；此后的 /api/state 读工作台里的那一份。
  hostOpen(recorder.service, session, fixtureState.projectDocument)
  const opened = buildStateResponse('portal-frame', {}, context)
  assert.equal(opened.origin, 'fixture', '工作台里是夹具正文，来源就是夹具')
  assert.equal(opened.document.guid, fixtureState.document.guid)

  // ③ 求解读的也是这份（还没生成新模型）。
  const solvedFixture = await solveRequest(
    recorder.service,
    { workspace: 'portal-frame' },
    { session },
  )
  assert.equal(solvedFixture.origin, 'fixture')
  assert.equal(solvedFixture.document.guid, fixtureState.document.guid)

  // ④ 生成 105 构件 → 宿主打开（桥接层 generate() 的顺序）。
  const generated = generatedDocument()
  assert.equal(generated.members.length, 105)
  hostOpen(recorder.service, session, generated)

  // ⑤ /api/state：几何来自生成后的工作台文档，而不是门式刚架夹具。
  const state = buildStateResponse('portal-frame', {}, context)
  assert.equal(state.origin, 'workbench')
  assert.equal(state.document.guid, generated.guid)
  assert.equal(state.projectDocument.guid, generated.guid)
  assert.equal(state.projectDocument.members.length, 105)
  assert.equal(state.members.length, 105)
  assert.equal(state.nodes.length, 48)
  assert.equal(state.restraints?.length, 12)

  // ⑥ /api/solve：解的是同一份新模型（guid 相同、结点表一致）。
  const solved = await solveRequest(recorder.service, { workspace: 'portal-frame' }, { session })
  assert.equal(solved.origin, 'workbench')
  assert.equal(solved.document.guid, state.projectDocument.guid)
  assert.equal(solved.nodes.length, state.nodes.length)
  assert.equal(recorder.current()?.guid, generated.guid, '求解打开的就是画布那份文档')
})

test('切换工作区到 plate：来源变回 fixture，几何回到方板（不被生成文档顶替）', () => {
  const recorder = createRecordingService()
  const session = new DocumentSession()
  const context = { workbench: { structAnalysis: recorder.service }, session }

  // 先打开门户夹具，再换成生成后的 105 构件模型。
  const fixtureState = buildStateResponse('portal-frame', {}, context)
  hostOpen(recorder.service, session, fixtureState.projectDocument)
  const generated = generatedDocument()
  hostOpen(recorder.service, session, generated)
  assert.equal(buildStateResponse('portal-frame', {}, context).origin, 'workbench')

  // 用户在下拉里选 plate：宿主读 /api/state 时**必须**拿回 plate 夹具，
  // 否则它会原样重开那份生成文档，工作区永远切不过去。
  const plateState = buildStateResponse('plate', {}, context)
  assert.equal(plateState.origin, 'fixture')
  assert.equal(plateState.projectDocument.name, '四边简支方板')
  assert.notEqual(plateState.projectDocument.guid, generated.guid)

  // 宿主把 plate 夹具交给工作台打开，归属随之更新。
  hostOpen(recorder.service, session, plateState.projectDocument)
  const plateOpened = buildStateResponse('plate', {}, context)
  assert.equal(plateOpened.origin, 'fixture')
  assert.equal(plateOpened.document.guid, plateState.document.guid)
  assert.equal(plateOpened.projectDocument.name, '四边简支方板')

  // 再请求 portal-frame：工作台里是 plate 的文档 → 退回 portal-frame 夹具，
  // 而不是那份已经不属于当前工作区的生成模型。
  const backToPortal = buildStateResponse('portal-frame', {}, context)
  assert.equal(backToPortal.origin, 'fixture')
  assert.notEqual(backToPortal.projectDocument.guid, generated.guid)
  assert.equal(backToPortal.projectDocument.members.length, 4)
})

test('/api/state：未知工作区给出 UnknownWorkspaceError（HTTP 层转 400 的判据）', () => {
  assert.throws(
    () => buildStateResponse('no-such-workspace'),
    UnknownWorkspaceError,
  )
})

test('/api/state：工作台里没有文档且没有会话时仍是夹具（旧行为不回归）', () => {
  const response = buildStateResponse('cantilever')
  assert.equal(response.origin, 'fixture')
  assert.equal(response.projectDocument.members.length, 1)
})
