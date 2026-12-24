/**
 * P164：本地 Node sidecar 后端（`SolveSidecarBackend`）的行为测试。
 *
 * 前半部分用**假 sidecar 脚本**覆盖协议 / 生命周期决策点（不需要 femrs）：
 * ready、日志、结果、error、畸形行、崩溃、启动失败、取消（含 SIGTERM 被忽略）、
 * 超时、结果后仍驻留。每条用例都断言"Promise 结算时子进程已经没了、登记表归零"。
 *
 * 最后一条是真机集成：同一个文档分别走 worker 与 sidecar，比较 `AnalysisRun`
 * 的 inputHash / 工况名 / 位移 / 反力 / 端力。没有 femrs 产物时按既有约定跳过
 * （`FEMRS_SKIP`），不会把"没跑"伪装成"通过"。
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { staticResultOf } from '@building-in-one/bio-struct-analysis'

import { buildWorkspace } from './model.ts'
import { SolveBackendError } from './solve-backend.ts'
import { SolveSidecarBackend } from './solve-sidecar-runner.ts'
import { SolveWorkerRegistry } from './solve-worker-runner.ts'
import { SOLVE_CANCELLED, SOLVE_TIMEOUT } from './solve-worker-protocol.ts'
import { createSolveService } from './solve-service.ts'
import { openSolveDocument, prepareSolveRequest } from './solve.ts'
import { FEMRS_PATH, FEMRS_SKIP } from './struct-wiring-test-helpers.ts'

/** 假脚本返回的完整 run 骨架（协议校验要求这些字段存在）。 */
const FAKE_RUN = JSON.stringify({
  solverId: 'fake-solver',
  inputHash: 'fake-input-hash',
  dofs: 6,
  derivedFingerprint: 'fake-fingerprint',
  result: {
    cases: {
      恒载: {
        kind: 'static',
        result: {
          displacements: [0.001, 0, 0, 0, 0, 0],
          reactions: [1, 2, 3, 4, 5, 6],
        },
      },
    },
    combinations: {},
    statuses: { 恒载: 'finished' },
    problems: {},
    provenance: {
      solverId: 'fake-solver',
      solverVersion: '0.0.0',
      inputHash: 'fake-input-hash',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
  },
  elapsedMs: 1,
  ranAt: '2026-01-01T00:00:01.000Z',
})

/** 生成一个只做一件事的假 sidecar（Node ESM）。 */
function fakeSource(mode: string): string {
  return `import { writeFileSync } from 'node:fs'

const pidFile = process.env.SOLVE_SIDECAR_TEST_PID_FILE
if (pidFile) writeFileSync(pidFile, String(process.pid))
const line = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
const ready = () => line({ type: 'ready', loadMs: 1 })
const result = () => line({ type: 'result', run: ${FAKE_RUN} })

switch (${JSON.stringify(mode)}) {
  case 'ok':
    ready()
    line({ type: 'log', entry: { at: '2026-01-01T00:00:00.000Z', level: 'info', scope: 'run', message: '开始求解' } })
    result()
    process.exit(0)
  case 'error':
    line({ type: 'error', code: 'solve-failed', message: '求解失败：测试错误' })
    process.exit(0)
  case 'malformed':
    process.stdout.write('not-json-line\\n')
    process.exit(0)
  case 'crash':
    ready()
    process.stderr.write('boom from fake sidecar\\n')
    // 等一拍再崩：process.exit 会截断尚未刷出的 stdout，测试要模拟的是
    // "ready 已经送达、运行中才崩"，而不是"连 ready 都没写出去"。
    setTimeout(() => process.exit(7), 25)
    break
  case 'exit-before-ready':
    process.exit(3)
  case 'hang':
    ready()
    setInterval(() => {}, 1000)
    break
  case 'ignore-term':
    // 先挂 SIGTERM 处理器再发 ready：测试会在收到 ready 后立即取消，
    // 若处理器还没注册，子进程会按默认动作退出，宽限期断言就会偶发失败。
    process.on('SIGTERM', () => {})
    ready()
    setInterval(() => {}, 1000)
    break
  case 'result-then-linger':
    ready()
    result()
    setInterval(() => {}, 1000)
    break
  case 'native-status-null': {
    const native = (pid) => ({
      configured: true,
      binaryPath: '/fake/femrs',
      ready: pid !== null,
      pid,
      protocolVersion: 2,
      kernelVersion: 'fake',
      sessionId: pid === null ? null : 's-' + pid,
      capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] },
      error: null,
      errorCode: null,
    })
    const nativePid = Number(process.env.SOLVE_SIDECAR_TEST_NATIVE_PID)
    line({ type: 'ready', loadMs: 1, native: native(nativePid) })
    line({ type: 'native-status', native: native(null) })
    result()
    process.exit(0)
  }
  default:
    process.stderr.write('unknown fake mode: ' + ${JSON.stringify(mode)} + '\\n')
    process.exit(90)
}
`
}

interface FakeFixture {
  readonly dir: string
  readonly script: string
  readonly pidFile: string
}

/** 临时目录里的假脚本；用例结束时删除，并顺手杀掉可能残留的子进程。 */
function createFakeSidecar(t: { after: (fn: () => void) => void }, mode: string): FakeFixture {
  const dir = mkdtempSync(join(tmpdir(), `bio-p164-sidecar-${mode}-`))
  const script = join(dir, 'fake-sidecar.mjs')
  const pidFile = join(dir, 'sidecar.pid')
  writeFileSync(script, fakeSource(mode), 'utf8')
  t.after(() => {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8'))
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // 已退出。
        }
      }
    }
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, script, pidFile }
}

function solveInput() {
  return {
    document: buildWorkspace('portal-frame').document,
    workspaceId: 'portal-frame',
    // 假脚本不加载内核；真机集成测试会换成 FEMRS_PATH。
    femrsModule: '/tmp/p164-fake-femrs.js',
    specializationIds: ['multistory'],
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms)
  })
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForPid(pidFile: string, timeoutMs = 5_000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8'))
      if (Number.isInteger(pid) && pid > 0) return pid
    }
    await sleep(25)
  }
  throw new Error(`假 sidecar 没有在 ${timeoutMs} ms 内写出 PID（${pidFile}）`)
}

async function waitForGone(pid: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true
    await sleep(25)
  }
  return !isAlive(pid)
}

/** 把 Promise 的两种结局收成对象，避免在断言前留下未处理的拒绝。 */
function outcome<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
}

test('ready / log / result：日志与就绪转发，结算后登记表归零', async (t) => {
  const fake = createFakeSidecar(t, 'ok')
  const backend = new SolveSidecarBackend({ sidecarScript: fake.script })
  const ready: { loadMs: number }[] = []
  const logs: string[] = []
  const job = backend.start(solveInput(), {
    onReady: (info) => ready.push(info),
    onLog: (entry) => logs.push(entry.message),
  })
  assert.equal(job.active, true)
  assert.equal(backend.activeCount, 1)
  assert.equal(backend.isRunning(), true)

  const run = await job.promise
  assert.equal(run.inputHash, 'fake-input-hash')
  assert.equal(run.solverId, 'fake-solver')
  assert.equal(job.active, false)
  assert.equal(backend.activeCount, 0, '结算后不允许留下子进程')
  assert.equal(backend.isRunning(), false)
  assert.deepEqual(backend.solveIds(), [])
  assert.equal(backend.get(job.solveId), undefined)
  assert.equal(ready.length, 1)
  assert.equal(ready[0]?.loadMs, 1)
  assert.deepEqual(logs, ['开始求解'])
  assert.equal(await job.cancel('已经结束'), false, '已结束的 job 取消必须返回 false')
})

test('native-status：pid=null 不覆盖最后非 null PID，兜底仍清理旧原生子进程', async (t) => {
  const nativeChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  })
  try {
    const nativePid = nativeChild.pid
    assert.ok(typeof nativePid === 'number', '假原生子进程必须有 PID')
    const fake = createFakeSidecar(t, 'native-status-null')
    const backend = new SolveSidecarBackend({
      sidecarScript: fake.script,
      env: { ...process.env, SOLVE_SIDECAR_TEST_NATIVE_PID: String(nativePid) },
    })
    const statuses: (number | null)[] = []
    const job = backend.start(solveInput(), {
      onNative: (status) => statuses.push(status.pid),
    })
    await job.promise
    assert.deepEqual(statuses, [nativePid, null], '宿主仍应收到 pid=null 的状态更新')
    assert.equal(
      await waitForGone(nativePid),
      true,
      'native-status 报 pid=null 后仍须按最后非 null PID 兜底清理旧原生进程',
    )
    assert.equal(backend.activeCount, 0)
  } finally {
    if (nativeChild.exitCode === null) nativeChild.kill('SIGKILL')
  }
})

test('子进程 error 消息：原 code 与可操作消息原样交给 HTTP 层', async (t) => {
  const fake = createFakeSidecar(t, 'error')
  const backend = new SolveSidecarBackend({ sidecarScript: fake.script })
  const job = backend.start(solveInput())
  const settled = await outcome(job.promise)
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'solve-failed')
  assert.match(settled.error.message, /求解失败：测试错误/)
  assert.equal(backend.activeCount, 0)
})

test('畸形 stdout 行：判 sidecar-protocol-invalid，消息带原文片段', async (t) => {
  const fake = createFakeSidecar(t, 'malformed')
  const backend = new SolveSidecarBackend({ sidecarScript: fake.script })
  const job = backend.start(solveInput())
  const settled = await outcome(job.promise)
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'sidecar-protocol-invalid')
  assert.match(settled.error.message, /不是合法 NDJSON/)
  assert.match(settled.error.message, /not-json-line/)
  assert.equal(backend.activeCount, 0)
})

test('崩溃：sidecar-crashed + 退出码 + stderr 摘要，登记表归零', async (t) => {
  const fake = createFakeSidecar(t, 'crash')
  const backend = new SolveSidecarBackend({ sidecarScript: fake.script })
  const job = backend.start(solveInput())
  const settled = await outcome(job.promise)
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'sidecar-crashed', settled.error.message)
  assert.match(settled.error.message, /exit code 7/)
  assert.match(settled.error.message, /boom from fake sidecar/, 'stderr 最后几行必须进错误消息')
  assert.equal(backend.activeCount, 0)
})

test('启动前退出：sidecar-start-failed（区分"没有 ready"与运行中崩溃）', async (t) => {
  const fake = createFakeSidecar(t, 'exit-before-ready')
  const backend = new SolveSidecarBackend({ sidecarScript: fake.script })
  const job = backend.start(solveInput())
  const settled = await outcome(job.promise)
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'sidecar-start-failed')
  assert.match(settled.error.message, /没有收到 ready/)
  assert.match(settled.error.message, /exit code 3/)
  assert.equal(backend.activeCount, 0)
})

test('入口脚本不存在：sidecar-missing + 路径与文档提示', async () => {
  const missing = join(tmpdir(), `p164-definitely-missing-${Date.now().toString(36)}.mjs`)
  const backend = new SolveSidecarBackend({ sidecarScript: missing })
  const job = backend.start(solveInput())
  const settled = await outcome(job.promise)
  assert.equal(settled.ok, false)
  assert.ok(settled.error instanceof SolveBackendError)
  assert.equal(settled.error.code, 'sidecar-missing')
  assert.match(settled.error.message, /找不到 sidecar 入口脚本/)
  assert.match(settled.error.message, /docs\/solve-sidecar\.md/)
  assert.equal(backend.activeCount, 0)
})

test('取消在途求解：solve-cancelled、SIGTERM 退出、登记表归零、可重复调用', async (t) => {
  const fake = createFakeSidecar(t, 'hang')
  const backend = new SolveSidecarBackend({
    sidecarScript: fake.script,
    env: { SOLVE_SIDECAR_TEST_PID_FILE: fake.pidFile },
  })
  let signalReady = (): void => {}
  const ready = new Promise<void>((resolveReady) => {
    signalReady = resolveReady
  })
  const job = backend.start(solveInput(), { onReady: () => signalReady() })
  const settled = outcome(job.promise)
  await ready
  await waitForPid(fake.pidFile)
  const pid = Number(readFileSync(fake.pidFile, 'utf8'))
  assert.equal(isAlive(pid), true)
  assert.equal(job.active, true)

  assert.equal(await job.cancel('测试取消'), true)
  const cancelled = await settled
  assert.equal(cancelled.ok, false)
  assert.ok(cancelled.error instanceof SolveBackendError)
  assert.equal(cancelled.error.code, SOLVE_CANCELLED)
  assert.match(cancelled.error.message, /测试取消/)
  assert.equal(await waitForGone(pid), true, '取消后子进程必须真的退出（无孤儿）')
  assert.equal(backend.activeCount, 0)
  assert.equal(await job.cancel('再取消一次'), false, '重复取消必须幂等')
})

test('SIGTERM 被忽略：宽限期后 SIGKILL，仍然清理干净', async (t) => {
  // Windows 上 `child.kill('SIGTERM')` 由 TerminateProcess 实现，子进程无法"忽略"
  // 它，也不会等宽限期——"先 SIGTERM 再升级 SIGKILL"的时序不可观测。
  if (process.platform === 'win32') {
    t.skip('Windows 的 SIGTERM 是强制 TerminateProcess，子进程无法忽略，宽限期→SIGKILL 时序不可观测')
    return
  }
  const fake = createFakeSidecar(t, 'ignore-term')
  const backend = new SolveSidecarBackend({
    sidecarScript: fake.script,
    killGraceMs: 100,
    env: { SOLVE_SIDECAR_TEST_PID_FILE: fake.pidFile },
  })
  let signalReady = (): void => {}
  const ready = new Promise<void>((resolveReady) => {
    signalReady = resolveReady
  })
  const job = backend.start(solveInput(), { onReady: () => signalReady() })
  const settled = outcome(job.promise)
  await ready
  const pid = await waitForPid(fake.pidFile)
  const startedAt = performance.now()
  assert.equal(await job.cancel('测试忽略 SIGTERM'), true)
  const cancelled = await settled
  const elapsedMs = performance.now() - startedAt
  assert.equal(cancelled.ok, false)
  assert.ok(cancelled.error instanceof SolveBackendError)
  assert.equal(cancelled.error.code, SOLVE_CANCELLED)
  assert.ok(elapsedMs >= 80, `必须等过宽限期再 SIGKILL（实际 ${elapsedMs.toFixed(0)} ms）`)
  assert.equal(await waitForGone(pid), true)
  assert.equal(backend.activeCount, 0)
})

test('超时：solve-timeout、子进程退出、登记表归零', async (t) => {
  const fake = createFakeSidecar(t, 'hang')
  const backend = new SolveSidecarBackend({
    sidecarScript: fake.script,
    // 不能太短：全量测试并行时子进程可能 100 ms 才跑到写 PID 那一行。
    timeoutMs: 2_000,
    env: { SOLVE_SIDECAR_TEST_PID_FILE: fake.pidFile },
  })
  const job = backend.start(solveInput())
  // 先等 PID 落盘，证明子进程确实启动过；再等超时结算（不依赖进程写日志）。
  const pid = await waitForPid(fake.pidFile)
  const timeout = await outcome(job.promise)
  assert.equal(timeout.ok, false)
  assert.ok(timeout.error instanceof SolveBackendError)
  assert.equal(timeout.error.code, SOLVE_TIMEOUT)
  assert.match(timeout.error.message, /秒/)
  assert.equal(await waitForGone(pid), true)
  assert.equal(backend.activeCount, 0)
})

test('结果之后仍驻留的假 sidecar：结算时也杀掉，不留孤儿', async (t) => {
  const fake = createFakeSidecar(t, 'result-then-linger')
  const backend = new SolveSidecarBackend({
    sidecarScript: fake.script,
    env: { SOLVE_SIDECAR_TEST_PID_FILE: fake.pidFile },
  })
  const job = backend.start(solveInput())
  const run = await job.promise
  assert.equal(run.inputHash, 'fake-input-hash')
  const pid = await waitForPid(fake.pidFile)
  assert.equal(await waitForGone(pid), true, '收到结果后也必须等子进程退出再结算')
  assert.equal(backend.activeCount, 0)
})

test('真机集成：sidecar 与 worker 的 AnalysisRun 逐位一致', { skip: FEMRS_SKIP, timeout: 300_000 }, async (t) => {
  assert.ok(FEMRS_PATH !== undefined)
  const document = buildWorkspace('portal-frame').document
  const service = await createSolveService({ modulePath: FEMRS_PATH })
  const prepared = prepareSolveRequest(service.service, { document })
  openSolveDocument(service.service, prepared, undefined)
  const input = {
    document: prepared.document,
    workspaceId: prepared.workspaceId,
    femrsModule: FEMRS_PATH,
    specializationIds: ['multistory'],
  }

  const worker = new SolveWorkerRegistry()
  const sidecar = new SolveSidecarBackend()
  let sidecarStartMs = -1
  const sidecarStartedAt = performance.now()
  const workerJob = worker.start(input)
  const sidecarJob = sidecar.start(input, {
    onReady: (info) => {
      sidecarStartMs = info.loadMs
    },
  })
  try {
    const workerRun = await workerJob.promise
    const sidecarRun = await sidecarJob.promise
    t.diagnostic(
      `sidecar 启动 ${sidecarStartMs.toFixed(0)} ms（子进程内），整次 ${(performance.now() - sidecarStartedAt).toFixed(0)} ms，` +
        `求解 ${sidecarRun.elapsedMs} ms；worker 求解 ${workerRun.elapsedMs} ms`,
    )

    // 结果与输入的绑定必须完全一致，否则谈不上"同一份输入的两种执行位置"。
    assert.equal(sidecarRun.inputHash, workerRun.inputHash)
    assert.equal(sidecarRun.solverId, workerRun.solverId)
    assert.equal(sidecarRun.dofs, workerRun.dofs)
    assert.deepEqual(
      Object.keys(sidecarRun.result.cases),
      Object.keys(workerRun.result.cases),
      '工况集合必须一致',
    )

    let comparedCases = 0
    let comparedEndForces = 0
    for (const [name, sidecarOutcome] of Object.entries(sidecarRun.result.cases)) {
      const workerOutcome = workerRun.result.cases[name]
      assert.ok(workerOutcome !== undefined, `worker 缺少工况 ${name}`)
      const sidecarCase = staticResultOf(sidecarOutcome)
      const workerCase = staticResultOf(workerOutcome)
      assert.ok(sidecarCase !== undefined, `sidecar 工况 ${name} 不是静力结果`)
      assert.ok(workerCase !== undefined)
      assert.ok(
        sidecarCase.displacements instanceof Float64Array,
        'sidecar 结果的位移必须是 Float64Array（NDJSON 编解码不能退化成普通对象）',
      )
      assert.deepEqual(sidecarCase.displacements, workerCase.displacements, `${name} 位移逐位一致`)
      assert.deepEqual(sidecarCase.reactions, workerCase.reactions, `${name} 反力逐位一致`)
      if (workerCase.localEndForces !== undefined) {
        assert.ok(sidecarCase.localEndForces !== undefined, `${name} 端力不能丢`)
        assert.ok(sidecarCase.localEndForces.values instanceof Float64Array)
        assert.ok(sidecarCase.localEndForces.offsets instanceof Uint32Array)
        assert.deepEqual(sidecarCase.localEndForces.values, workerCase.localEndForces.values)
        assert.deepEqual(sidecarCase.localEndForces.offsets, workerCase.localEndForces.offsets)
        assert.deepEqual(sidecarCase.localEndForces.elementIds, workerCase.localEndForces.elementIds)
        comparedEndForces += 1
      }
      comparedCases += 1
    }
    assert.ok(comparedCases > 0, '门式刚架必须至少有一个静力工况')
    assert.ok(comparedEndForces > 0, '门式刚架必须至少有一条端力表（否则比较不完整）')
  } finally {
    await worker.cancel(workerJob.solveId, '测试收尾').catch(() => false)
    await sidecar.cancel(sidecarJob.solveId, '测试收尾').catch(() => false)
    assert.equal(worker.activeCount, 0)
    assert.equal(sidecar.activeCount, 0)
  }
})
