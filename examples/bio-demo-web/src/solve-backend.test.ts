/**
 * P164：求解后端抽象（`SolveBackend`）的**结构契约**与运行时选择测试。
 *
 * 这里不重复 worker / sidecar 的行为用例（各自文件已覆盖），只钉住：
 *
 *  1. `SolveWorkerRegistry` 与 `SolveSidecarBackend` 在**类型上**都满足同一接口
 *     （`server.ts` 因此不需要知道具体实现）；
 *  2. `SOLVE_RUNTIME` / 别名 `BIO_SOLVE_RUNTIME` 的取值规则：默认 worker、主变量
 *     优先、非法值显式失败；
 *  3. 失败也返回**同形 job**（`solveId` / `promise` / `cancel` / `active`），
 *     HTTP 层不需要为"启动失败"写第二套形状。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildWorkspace } from './model.ts'
import {
  SOLVE_RUNTIME_ENV,
  SOLVE_RUNTIME_ENV_ALIAS,
  SolveBackendError,
  nextSolveJobId,
  resolveSolveRuntime,
  solveRuntimeLabel,
  solveRuntimeProcessLabel,
} from './solve-backend.ts'
import type { SolveBackend } from './solve-backend.ts'
import { SolveSidecarBackend } from './solve-sidecar-runner.ts'
import { SolveWorkerRegistry } from './solve-worker-runner.ts'

test('运行时选择：默认 worker、主变量优先、别名为 BIO_SOLVE_RUNTIME', () => {
  assert.equal(resolveSolveRuntime({}), 'worker')
  assert.equal(resolveSolveRuntime({ [SOLVE_RUNTIME_ENV]: '' }), 'worker')
  assert.equal(resolveSolveRuntime({ [SOLVE_RUNTIME_ENV]: ' worker ' }), 'worker')
  assert.equal(resolveSolveRuntime({ [SOLVE_RUNTIME_ENV]: 'sidecar' }), 'sidecar')
  assert.equal(resolveSolveRuntime({ [SOLVE_RUNTIME_ENV]: 'SIDECAR' }), 'sidecar')
  assert.equal(resolveSolveRuntime({ [SOLVE_RUNTIME_ENV_ALIAS]: 'sidecar' }), 'sidecar')
  // 主变量优先：显式 `SOLVE_RUNTIME` 不被旧别名覆盖。
  assert.equal(
    resolveSolveRuntime({
      [SOLVE_RUNTIME_ENV]: 'sidecar',
      [SOLVE_RUNTIME_ENV_ALIAS]: 'worker',
    }),
    'sidecar',
  )
})

test('运行时选择：非法值显式失败（列出允许值，不静默退回 worker）', () => {
  assert.throws(
    () => resolveSolveRuntime({ [SOLVE_RUNTIME_ENV]: 'native' }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /native/)
      assert.match(error.message, /worker 或 sidecar/)
      assert.match(error.message, /不会静默回退/)
      assert.match(error.message, /docs\/solve-sidecar\.md/)
      return true
    },
  )
})

test('运行时文案：启动日志说清执行位置，取消消息用简短称呼', () => {
  assert.match(solveRuntimeLabel('worker'), /worker_threads/)
  assert.match(solveRuntimeLabel('sidecar'), /Node 子进程.*NDJSON/)
  assert.equal(solveRuntimeProcessLabel('worker'), 'worker 线程')
  assert.equal(solveRuntimeProcessLabel('sidecar'), 'sidecar 子进程')
})

test('solveId 形状：两种后端共用（客户端不需要知道后端类型）', () => {
  const first = nextSolveJobId(1)
  const second = nextSolveJobId(2)
  assert.match(first, /^solve-[0-9a-z]+-[0-9a-z]+$/)
  assert.match(second, /^solve-[0-9a-z]+-[0-9a-z]+$/)
  assert.notEqual(first, second)
})

test('结构契约：worker 与 sidecar 都满足 SolveBackend（类型 + 运行时空闲态）', async () => {
  const worker: SolveBackend = new SolveWorkerRegistry()
  const sidecar: SolveBackend = new SolveSidecarBackend()
  for (const backend of [worker, sidecar]) {
    assert.equal(typeof backend.start, 'function')
    assert.equal(typeof backend.cancel, 'function')
    assert.equal(typeof backend.isRunning, 'function')
    assert.equal(typeof backend.solveIds, 'function')
    assert.equal(typeof backend.get, 'function')
    assert.equal(backend.activeCount, 0)
    assert.equal(backend.isRunning(), false)
    assert.deepEqual(backend.solveIds(), [])
    assert.equal(backend.get('solve-does-not-exist'), undefined)
    assert.equal(await backend.cancel('solve-does-not-exist'), false)
  }
})

test('结构契约：启动前失败也返回同形 job（不抛同步异常）', async () => {
  const missing = join(tmpdir(), `p164-missing-backend-${Date.now().toString(36)}.mjs`)
  const backend: SolveBackend = new SolveSidecarBackend({ sidecarScript: missing })
  const job = backend.start({
    document: buildWorkspace('portal-frame').documentV7,
    workspaceId: 'portal-frame',
    femrsModule: '/tmp/unused-femrs.js',
    specializationIds: [],
  })
  assert.match(job.solveId, /^solve-/)
  assert.equal(job.active, false)
  assert.equal(typeof job.cancel, 'function')
  const settled = await job.promise.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'sidecar-missing')
  assert.equal(backend.activeCount, 0)
})
