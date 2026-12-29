/**
 * `struct.run` 经工具网关时的求解后端接入（B-12① 审计修订）。
 *
 * 这里钉的是：工具调用不接受 solverId 旁路、必须经过 prepare/start/adopt/persist，
 * 以及启动 / 求解失败的可读错误；HTTP 层的并发 409 与关闭取消由路由负责。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-core'
import { structTools } from '@building-in-one/bio-plugin-struct-tools'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { buildWorkspace } from './model.ts'
import { prepareSolveRequest } from './solve.ts'
import type { SolveBackendJob } from './solve-backend.ts'
import {
  runSolveToolViaBackend,
  solveToolAnalysisView,
} from './solve-tool-backend.ts'
import { fakeAnalysisService, sampleRun } from './struct-wiring-test-helpers.ts'

function documentOf(): ReturnType<typeof buildWorkspace>['document'] {
  return buildWorkspace('portal-frame').document
}

function jobOf(promise: Promise<AnalysisRun>): SolveBackendJob {
  return {
    solveId: 'tool-solve-1',
    promise,
    cancel: async () => true,
    active: false,
  }
}

test('成功路径：prepare → start → adoptRun → persist，返回本批次 run 与 adopted', async () => {
  const document = documentOf()
  const service = fakeAnalysisService({
    document: () => document,
    adoptRun: (run: AnalysisRun) => ({ ...run, elapsedMs: 99 }),
  })
  const prepared = prepareSolveRequest(service, { document, caseName: '恒载' })
  const run = sampleRun({ complete: false })
  const preparedCalls: { document: unknown; caseName: string | undefined }[] = []
  const started: string[] = []
  const persisted: AnalysisRun[] = []
  const jobs: SolveBackendJob[] = []

  const result = await runSolveToolViaBackend(
    {
      service,
      prepare: (candidateDocument, caseName) => {
        preparedCalls.push({ document: candidateDocument, caseName })
        return prepared
      },
      start: (input) => {
        started.push(input.caseName ?? '')
        return jobOf(Promise.resolve(run))
      },
      persist: async (adoptedRun) => {
        persisted.push(adoptedRun)
      },
      onJob: (job) => jobs.push(job),
    },
    { caseName: '恒载' },
  )

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.run, run, '本批次 run 交给工具层生成摘要')
  assert.equal(result.adopted.elapsedMs, 99, 'adopted 是 adoptRun 合并后的结果')
  assert.equal(preparedCalls[0]?.caseName, '恒载')
  assert.equal(preparedCalls[0]?.document, document)
  assert.deepEqual(started, ['恒载'])
  assert.equal(jobs.length, 1, 'onJob 必须触发（HTTP 层据此挂取消）')
  assert.deepEqual(persisted, [result.adopted], '落盘的是合并后的结果')
})

test('solverId 不被静默忽略：直接拒绝，不 prepare / 不启动后端', async () => {
  const document = documentOf()
  const service = fakeAnalysisService({ document: () => document })
  let touched = 0
  const result = await runSolveToolViaBackend(
    {
      service,
      prepare: () => {
        touched += 1
        return prepareSolveRequest(service, { document })
      },
      start: () => {
        touched += 1
        return jobOf(Promise.resolve(sampleRun()))
      },
      persist: async () => {},
    },
    { solverId: 'femrs' },
  )
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.message, /不支持 solverId/)
  assert.equal(touched, 0)
})

test('prepare / 启动 / 求解失败都折成可读错误，不伪造结果', async () => {
  const document = documentOf()
  const service = fakeAnalysisService({ document: () => document })

  const prepareFailed = await runSolveToolViaBackend(
    {
      service,
      prepare: () => {
        throw new Error('工况 "不存在" 不存在，无法只解该工况。')
      },
      start: () => {
        throw new Error('不该启动')
      },
      persist: async () => {},
    },
    {},
  )
  assert.equal(prepareFailed.ok, false)
  if (!prepareFailed.ok) assert.match(prepareFailed.message, /不存在，无法只解该工况/)

  const prepared = prepareSolveRequest(service, { document })
  const startFailed = await runSolveToolViaBackend(
    {
      service,
      prepare: () => prepared,
      start: () => {
        throw new Error('缺 femrs 内核')
      },
      persist: async () => {},
    },
    {},
  )
  assert.equal(startFailed.ok, false)
  if (!startFailed.ok) assert.match(startFailed.message, /缺 femrs 内核/)

  const solveFailed = await runSolveToolViaBackend(
    {
      service,
      prepare: () => prepared,
      start: () => jobOf(Promise.reject(new Error('求解失败：没有收敛'))),
      persist: async () => {},
    },
    {},
  )
  assert.equal(solveFailed.ok, false)
  if (!solveFailed.ok) assert.match(solveFailed.message, /没有收敛/)
})

test('工具摘要视图：run() 返回后端结果，stale 仍委托真实工作台', async () => {
  const document = documentOf()
  const run = sampleRun()
  const service = fakeAnalysisService({ document: () => document, stale: false })
  const view = solveToolAnalysisView(service, run)
  assert.equal(await view.run(), run)
  assert.equal(view.resultWithCombinations?.(), run, '旧服务没有按需组合能力时退回已算结果')
  assert.equal(view.stale, false)
})

test('工具摘要视图：resultWithCombinations 委托真实工作台，按需合成组合', async () => {
  const document = documentOf()
  const run = sampleRun()
  const combined: AnalysisRun = {
    ...run,
    result: {
      ...run.result,
      combinations: {
        基本组合: { displacements: new Float64Array([1, 2]) },
      },
    },
  }
  const service = fakeAnalysisService({
    document: () => document,
    stale: false,
    resultWithCombinations: () => combined,
  })
  const view = solveToolAnalysisView(service, run)
  assert.equal(view.resultWithCombinations?.(), combined)
  assert.deepEqual(
    Object.keys(view.resultWithCombinations?.().result.combinations ?? {}),
    ['基本组合'],
  )
})

test('struct.run 工具体经视图使用预计算 run 生成摘要，不会在主线程重算', async () => {
  const document = documentOf()
  const run = sampleRun({ complete: true })
  const service = fakeAnalysisService({ document: () => document, stale: false })
  const tool = structTools({ analysis: solveToolAnalysisView(service, run) }).find(
    (candidate) => candidate.name === 'struct.run',
  )
  assert.ok(tool !== undefined)
  if (tool === undefined) return
  const outcome = await runTool(tool, {}, { callId: 'tool-view', caller: 'agent', confirmed: false })
  assert.equal(outcome.ok, true)
  if (outcome.ok) {
    const value = outcome.value as { readonly solverId?: unknown }
    assert.equal(value.solverId, 'stub-solver')
  }
})
