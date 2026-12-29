/**
 * P93：求解流（`onLog` / NDJSON / 并发 409）的**传输边界**测试。
 *
 * 三条契约：
 *
 *  1. `solveRequest` 把 `onLog` 原样交给 `service.run()`，并先写一条
 *     **请求级**日志（工作区 / 文档 / 工况范围）；
 *  2. NDJSON 解析对**任意分块边界**都正确（一行可能被拆成多个 chunk，
 *     也可能多行挤在一个 chunk 里），`{type:'error'}` 转成带 code 的 Error；
 *  3. "求解进行中"的错误识别覆盖 `run()`/`edit()` 两类原文，且 409 文案
 *     不承诺取消（服务端当前无法中断）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RunOptions } from '@building-in-one/bio-plugin-struct-workbench'

import {
  isSolveInProgressMessage,
  solveInProgressBody,
  solveInProgressMessage,
  writeSolveInProgress,
} from './solve-in-progress.ts'
import { solveRequest } from './solve.ts'
import { fakeAnalysisService, sampleRun } from './struct-wiring-test-helpers.ts'
import {
  cancelSolveRequest,
  isAbortError,
  readSolveStream,
  runSolveStream,
} from '../public/struct-workbench-bridge.js'

/* ───────────────────── solveRequest：onLog 透传 ───────────────────── */

test('solveRequest：onLog 交给 service.run，并先写一条请求级日志', async () => {
  let captured: RunOptions | undefined
  const service = fakeAnalysisService({
    open: () => {},
    run: async (options?: RunOptions) => {
      captured = options
      return sampleRun()
    },
  })
  const logs: unknown[] = []
  await solveRequest(
    service,
    { workspace: 'portal-frame', caseName: '恒载' },
    { onLog: (entry) => logs.push(entry) },
  )

  assert.ok(captured !== undefined)
  assert.equal(typeof captured.onLog, 'function', 'onLog 必须透传到编排层')
  assert.deepEqual(captured, { caseName: '恒载', onLog: captured.onLog })

  const first = logs[0] as { scope?: string; level?: string; message?: string }
  assert.equal(first.scope, 'request')
  assert.equal(first.level, 'info')
  assert.match(first.message ?? '', /portal-frame/)
  assert.match(first.message ?? '', /恒载/)
})

test('solveRequest：不给 onLog 时行为与旧端点逐字一致（run 选项只有 caseName）', async () => {
  let captured: RunOptions | undefined
  const service = fakeAnalysisService({
    open: () => {},
    run: async (options?: RunOptions) => {
      captured = options
      return sampleRun()
    },
  })
  await solveRequest(service, { workspace: 'portal-frame' })
  assert.deepEqual(captured, {})
})

test('solveRequest：caseNames 批量透传给 service.run', async () => {
  let captured: RunOptions | undefined
  const service = fakeAnalysisService({
    open: () => {},
    run: async (options?: RunOptions) => {
      captured = options
      return sampleRun()
    },
  })
  await solveRequest(service, {
    workspace: 'portal-frame',
    caseNames: ['恒载', '风载'],
  })
  assert.deepEqual(captured, { caseNames: ['恒载', '风载'] })
})

/* ───────────────────── NDJSON：任意分块 ───────────────────── */

function chunkedStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

test('readSolveStream：一行被拆成多块 / 多行挤一块，日志逐条回调、结果返回', async () => {
  const logA = JSON.stringify({
    type: 'log',
    at: '2026-01-01T00:00:00.000Z',
    level: 'info',
    scope: 'run',
    message: '开始求解',
  })
  const logB = JSON.stringify({
    type: 'log',
    at: '2026-01-01T00:00:01.000Z',
    level: 'warn',
    scope: 'case:恒载',
    message: '工况「恒载」未运行',
  })
  const result = JSON.stringify({ type: 'result', result: { cases: [{ name: '恒载' }] } })
  const body = `${logA}\n${logB}\n${result}\n`
  // 故意在 JSON 中间切开：验证按 `\n` 缓冲，而不是"一个 chunk 当一行"。
  const chunks = [body.slice(0, 13), body.slice(13, 47), body.slice(47, 61), body.slice(61)]
  const logs: { scope?: string; level?: string }[] = []
  const payload = (await readSolveStream(
    { body: chunkedStream(chunks) },
    { onLog: (entry: { scope?: string; level?: string }) => logs.push(entry) },
  )) as { cases?: unknown[] }

  assert.equal(logs.length, 2)
  assert.deepEqual(
    logs.map((entry) => [entry.scope, entry.level]),
    [
      ['run', 'info'],
      ['case:恒载', 'warn'],
    ],
  )
  assert.deepEqual(payload.cases, [{ name: '恒载' }])
})

test('readSolveStream：error 行 → 抛 Error 且保留 code（并发 409 的流内形态）', async () => {
  const body =
    `${JSON.stringify({ type: 'log', level: 'info', scope: 'run', message: '开始' })}\n` +
    `${JSON.stringify({ type: 'error', error: { code: 'solve-in-progress', message: '求解正在进行' } })}\n`
  await assert.rejects(
    readSolveStream({ body: chunkedStream([body]) }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal((error as Error & { code?: string }).code, 'solve-in-progress')
      assert.match(error.message, /求解正在进行/)
      return true
    },
  )
})

test('readSolveStream：非法 JSON 行 / 没有 result 行都给出可操作错误', async () => {
  await assert.rejects(
    readSolveStream({ body: chunkedStream(['{不是 JSON}\n']) }),
    /第 1 行不是合法 JSON/,
  )
  await assert.rejects(
    readSolveStream({ body: chunkedStream(['{"type":"log","message":"只有日志"}\n']) }),
    /没有 \{type:"result"\} 行/,
  )
})

test('readSolveStream：start 行交出 solveId（取消按钮的输入），不影响 result', async () => {
  const body =
    `${JSON.stringify({ type: 'start', solveId: 'solve-abc-1' })}\n` +
    `${JSON.stringify({ type: 'log', level: 'info', scope: 'run', message: '开始求解' })}\n` +
    `${JSON.stringify({ type: 'result', result: { cases: [{ name: '恒载' }] } })}\n`
  const starts: { solveId?: string }[] = []
  const payload = (await readSolveStream(
    { body: chunkedStream([body]) },
    { onStart: (info: { solveId?: string }) => starts.push(info) },
  )) as { cases?: unknown[] }
  assert.deepEqual(
    starts,
    [{ solveId: 'solve-abc-1' }],
    '首行 solveId 必须原样交给调用方（服务端取消按它定位 worker）',
  )
  assert.deepEqual(payload.cases, [{ name: '恒载' }])
})

test('readSolveStream：cancelled 行 → 抛 solve-cancelled（用户意图，不是失败）', async () => {
  const body =
    `${JSON.stringify({ type: 'start', solveId: 'solve-abc-2' })}\n` +
    `${JSON.stringify({ type: 'log', level: 'info', scope: 'run', message: '开始求解' })}\n` +
    `${JSON.stringify({ type: 'cancelled' })}\n`
  await assert.rejects(
    readSolveStream({ body: chunkedStream([body]) }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.equal((error as Error & { code?: string }).code, 'solve-cancelled')
      assert.match(error.message, /已取消/)
      return true
    },
  )
})

test('readSolveStream：start / cancelled 之后仍是未知类型 → 报可读错误（名单已更新）', async () => {
  await assert.rejects(
    readSolveStream({ body: chunkedStream(['{"type":"progress"}\n']) }),
    /未知事件类型[\s\S]*只接受 start \/ log \/ result \/ cancelled \/ error/,
  )
})

test('cancelSolveRequest：200 返回 ok；404 用服务端原文与 code', async () => {
  const ok = await cancelSolveRequest({
    solveId: 'solve-abc-3',
    fetch: async () =>
      ({
        ok: true,
        status: 200,
        async json() {
          return { ok: true, solveId: 'solve-abc-3' }
        },
      }) as Response,
  })
  assert.deepEqual(ok, { ok: true, solveId: 'solve-abc-3' })

  const missing = await cancelSolveRequest({
    solveId: 'solve-abc-4',
    fetch: async () =>
      ({
        ok: false,
        status: 404,
        async json() {
          return {
            error: {
              code: 'solve-not-found',
              message: '没有正在进行、id 为「solve-abc-4」的求解',
            },
          }
        },
      }) as Response,
  }).then(
    () => undefined,
    (error: Error & { code?: string }) => error,
  )
  assert.ok(missing instanceof Error)
  assert.equal(missing.code, 'solve-not-found')
  assert.match(missing.message, /没有正在进行/)

  await assert.rejects(
    cancelSolveRequest({ solveId: '' }),
    /取消求解需要 solveId/,
  )
})

test('readSolveStream：onLog 抛错不影响结果（日志是观测层）', async () => {
  const body = `${JSON.stringify({
    type: 'log',
    level: 'info',
    scope: 'run',
    message: '开始',
  })}\n${JSON.stringify({ type: 'result', result: { cases: [] } })}\n`
  const payload = (await readSolveStream(
    { body: chunkedStream([body]) },
    {
      onLog: () => {
        throw new Error('日志回调炸了')
      },
    },
  )) as { cases?: unknown[] }
  assert.deepEqual(payload.cases, [])
})

/* ───────────────────── runSolveStream：HTTP 边界 ───────────────────── */

test('runSolveStream：4xx/409 用服务端原文；404/405 标记 stream-unsupported', async () => {
  const conflict = await runSolveStream({
    fetch: async () =>
      ({
        ok: false,
        status: 409,
        async json() {
          return { error: { code: 'solve-in-progress', message: '求解正在进行，请稍后重试' } }
        },
      }) as Response,
  }).then(
    () => undefined,
    (error: Error) => error,
  )
  assert.ok(conflict instanceof Error)
  assert.match(conflict.message, /求解正在进行/)

  const missing = await runSolveStream({
    fetch: async () =>
      ({
        ok: false,
        status: 404,
        async json() {
          return { error: '没有这个端点' }
        },
      }) as Response,
  }).then(
    () => undefined,
    (error: Error & { code?: string }) => error,
  )
  assert.equal(missing?.code, 'stream-unsupported')
})

test('runSolveStream：Abort 原样抛出（页面卸载不该报"求解失败"）', async () => {
  const error = new Error('aborted')
  error.name = 'AbortError'
  await assert.rejects(
    runSolveStream({
      fetch: async () => {
        throw error
      },
    }),
    (thrown: unknown) => {
      assert.equal(isAbortError(thrown), true)
      return true
    },
  )
})

/* ───────────────────── 并发拒绝口径 ───────────────────── */

test('isSolveInProgressMessage：认得 run / edit 两类原文，不误伤普通校验失败', () => {
  assert.equal(isSolveInProgressMessage('已有一次计算在进行（已 120 ms）：同一时刻只跑一次求解'), true)
  assert.equal(isSolveInProgressMessage('正在计算（已 120 ms），请等它结束'), true)
  assert.equal(isSolveInProgressMessage('打开新文档被拒绝：正在计算（已 3 ms）。'), true)
  assert.equal(isSolveInProgressMessage('文档存在问题，已停止求解（2 项 error）'), false)
  assert.equal(isSolveInProgressMessage('material-E-invalid：材料 E 必须为正'), false)
  assert.equal(isSolveInProgressMessage(undefined), false)
})

test('solveInProgressBody：409 + 稳定 code + 指向「取消求解」（P9 起可中断）', () => {
  const body = solveInProgressBody('编辑模型')
  assert.equal(body.error.code, 'solve-in-progress')
  assert.equal(body.error.field, 'document')
  assert.match(body.error.message, /求解正在进行/)
  assert.match(body.error.message, /等求解结束后重试/)
  // P9 之前文案是"不支持中途取消，请刷新页面"；现在求解跑在 worker 里，
  // 取消是真的能停：文案必须指向取消入口，且不能再教用户刷新页面。
  assert.match(body.error.message, /取消求解/)
  assert.equal(/不支持中途取消/.test(body.error.message), false)
  // 同一句文案可以单独取（HTTP 层与客户端共用口径）。
  assert.equal(solveInProgressMessage('编辑模型'), body.error.message)
})


test('writeSolveInProgress：恰好写 409 JSON；running=false 时不动响应', () => {
  const calls: { status?: number; headers?: Record<string, string>; body?: string }[] = []
  const response = {
    writeHead(status: number, headers: Readonly<Record<string, string>>) {
      calls.push({ status, headers: { ...headers } })
      return this
    },
    end(body?: string) {
      calls.push(body === undefined ? {} : { body })
      return this
    },
  }
  assert.equal(writeSolveInProgress(response, false, '编辑模型'), false)
  assert.equal(calls.length, 0, '不在求解中就不能抢先拒绝')

  assert.equal(writeSolveInProgress(response, true, '编辑模型'), true)
  assert.equal(calls[0]?.status, 409)
  assert.equal(calls[0]?.headers?.['content-type'], 'application/json; charset=utf-8')
  const body = JSON.parse(calls[1]?.body ?? '{}') as {
    error?: { code?: string; message?: string }
  }
  assert.equal(body.error?.code, 'solve-in-progress')
  assert.match(body.error?.message ?? '', /求解正在进行/)
})
