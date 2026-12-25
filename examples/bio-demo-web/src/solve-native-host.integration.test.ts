/**
 * 原生 femrs 接入求解宿主（worker / 求解 sidecar）的集成测试。
 *
 * 1. 真机：同一份文档分别经 worker 与求解 sidecar 走 native 后端，检查
 *    `ready.native` 的协议/内核/能力/PID、provenance.backend=native，以及
 *    结束后原生子进程确实退出（无孤儿）；
 * 2. 强杀路径：用假宿主（发出带 native PID 的 ready 后挂起）覆盖取消 / 超时，
 *    断言主线程按 PID 兜底清理了原生子进程（不依赖真实 femrs 二进制）。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { SolveBackendError } from './solve-backend.ts'
import { SolveSidecarBackend } from './solve-sidecar-runner.ts'
import { SolveWorkerRegistry } from './solve-worker-runner.ts'
import { createSolveService } from './solve-service.ts'
import { openSolveDocument, prepareSolveRequest } from './solve.ts'
import type { SolveNativeStatus } from './solve-worker-protocol.ts'
import { SOLVE_CANCELLED, SOLVE_TIMEOUT } from './solve-worker-protocol.ts'
import { buildWorkspace } from './model.ts'
import { FEMRS_PATH, FEMRS_SKIP } from './struct-wiring-test-helpers.ts'

const HERE = new URL('.', import.meta.url).pathname
const NATIVE_BINARY = [
  process.env['FEMRS_SIDECAR_BIN'],
  resolve(HERE, '../../../../fem-rs/target/debug/femrs'),
  resolve(process.cwd(), '../fem-rs/target/debug/femrs'),
  resolve(process.cwd(), 'fem-rs/target/debug/femrs'),
].find(
  (candidate): candidate is string =>
    candidate !== undefined && candidate !== '' && existsSync(candidate),
)

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function waitUntilDead(pid: number, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (processAlive(pid) && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }
  assert.equal(processAlive(pid), false, `原生子进程 ${pid} 仍未退出（孤儿）`)
}

test(
  '宿主真机（worker）：native 后端就绪状态 / provenance / 结束后原生子进程退出',
  { skip: FEMRS_SKIP || NATIVE_BINARY === undefined },
  async () => {
    const document = buildWorkspace('portal-frame').document
    const service = await createSolveService({
      modulePath: FEMRS_PATH!,
      sidecarBinaryPath: NATIVE_BINARY!,
    })
    const registry = new SolveWorkerRegistry()
    try {
      const prepared = prepareSolveRequest(service.service, { document })
      openSolveDocument(service.service, prepared, undefined)
      let native: SolveNativeStatus | undefined
      const job = registry.start(
        {
          document: prepared.document,
          workspaceId: prepared.workspaceId,
          femrsModule: FEMRS_PATH!,
          femrsSidecarBin: NATIVE_BINARY!,
          specializationIds: ['multistory'],
        },
        {
          onNative: (status) => {
            // 任务结束时 worker 会发送 ready:false 的关闭状态；保留就绪快照，
            // 后续用它验证 native 能力与子进程退出，不被正常收尾覆盖。
            if (status.ready) native = status
          },
        },
      )
      const run = await job.promise
      assert.equal(native?.configured, true)
      assert.equal(native?.ready, true)
      assert.equal(native?.protocolVersion, 2)
      assert.ok((native?.kernelVersion ?? '').length > 0)
      assert.ok(typeof native?.pid === 'number' && native.pid > 0)
      assert.ok(native?.capabilities?.analysis.includes('linear'))
      assert.ok(native?.capabilities?.elements.includes('frame3d'))
      assert.equal(run.result.provenance.backend, 'native')
      assert.equal(run.result.provenance.kernelVersion, native?.kernelVersion)
      await waitUntilDead(native!.pid!)
      assert.equal(registry.activeCount, 0)
    } finally {
      await service.close()
    }
  },
)

test(
  '宿主真机（求解 sidecar）：native 后端就绪状态 / provenance / 结束后原生子进程退出',
  { skip: FEMRS_SKIP || NATIVE_BINARY === undefined },
  async () => {
    const document = buildWorkspace('portal-frame').document
    const service = await createSolveService({
      modulePath: FEMRS_PATH!,
      sidecarBinaryPath: NATIVE_BINARY!,
    })
    const backend = new SolveSidecarBackend()
    try {
      const prepared = prepareSolveRequest(service.service, { document })
      openSolveDocument(service.service, prepared, undefined)
      let native: SolveNativeStatus | undefined
      const job = backend.start(
        {
          document: prepared.document,
          workspaceId: prepared.workspaceId,
          femrsModule: FEMRS_PATH!,
          femrsSidecarBin: NATIVE_BINARY!,
          specializationIds: ['multistory'],
        },
        {
          onNative: (status) => {
            // 任务结束时 worker 会发送 ready:false 的关闭状态；保留就绪快照，
            // 后续用它验证 native 能力与子进程退出，不被正常收尾覆盖。
            if (status.ready) native = status
          },
        },
      )
      const run = await job.promise
      assert.equal(native?.configured, true)
      assert.equal(native?.ready, true)
      assert.equal(native?.protocolVersion, 2)
      assert.ok(typeof native?.pid === 'number' && native.pid > 0)
      assert.equal(run.result.provenance.backend, 'native')
      await waitUntilDead(native!.pid!)
      assert.equal(backend.activeCount, 0)
    } finally {
      await service.close()
    }
  },
)

test(
  'ADR-0080 宿主真机（纯原生无 WASM）：省略 femrsModule 仅传 femrsSidecarBin 完成求解与清理',
  { skip: NATIVE_BINARY === undefined },
  async () => {
    const document = buildWorkspace('portal-frame').document
    const service = await createSolveService({ sidecarBinaryPath: NATIVE_BINARY! })
    const registry = new SolveWorkerRegistry()
    try {
      const prepared = prepareSolveRequest(service.service, { document })
      openSolveDocument(service.service, prepared, undefined)
      let native: SolveNativeStatus | undefined
      const job = registry.start(
        {
          document: prepared.document,
          workspaceId: prepared.workspaceId,
          femrsSidecarBin: NATIVE_BINARY!,
          specializationIds: ['multistory'],
        },
        {
          onNative: (status) => {
            if (status.ready) native = status
          },
        },
      )
      const run = await job.promise
      assert.equal(native?.configured, true)
      assert.equal(native?.ready, true)
      assert.equal(run.result.provenance.backend, 'native')
      await waitUntilDead(native!.pid!)
      assert.equal(registry.activeCount, 0)
    } finally {
      await service.close()
    }
  },
)

/** 假宿主脚本（worker / sidecar 共用）：spawn 一个"原生子进程"并上报其 PID 后挂起。 */
function hangingHostSource(kind: 'worker' | 'sidecar'): string {
  const announce =
    kind === 'worker'
      ? "parentPort.postMessage({ type: 'ready', loadMs: 1, native })"
      : "process.stdout.write(JSON.stringify({ type: 'ready', loadMs: 1, native }) + '\\n')"
  return kind === 'worker'
    ? `import { spawn } from 'node:child_process'
import { parentPort } from 'node:worker_threads'
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
const native = { configured: true, binaryPath: '/fake/femrs', ready: true, pid: child.pid, protocolVersion: 2, kernelVersion: 'fake', sessionId: 's', capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] }, error: null, errorCode: null }
${announce}
parentPort.on('message', (message) => {
  if (message && message.type === 'shutdown') {
    const ack = () => parentPort.postMessage({ type: 'shutdown-ack' })
    if (child.exitCode !== null || child.signalCode !== null) ack()
    else child.once('exit', ack)
    child.kill('SIGTERM')
  }
})
setInterval(() => {}, 1000)
`
    : `import { spawn } from 'node:child_process'
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
const native = { configured: true, binaryPath: '/fake/femrs', ready: true, pid: child.pid, protocolVersion: 2, kernelVersion: 'fake', sessionId: 's', capabilities: { analysis: ['linear'], elements: ['frame3d'], features: [] }, error: null, errorCode: null }
${announce}
setInterval(() => {}, 1000)
`
}

function hostInput(): Parameters<SolveWorkerRegistry['start']>[0] {
  return {
    document: {} as never,
    workspaceId: 'fake-workspace',
    femrsModule: 'fake-femrs',
    specializationIds: [],
  }
}

test('取消（worker）：先请 worker 关闭原生子进程并回收，无孤儿', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-native-worker-'))
  const script = join(dir, 'fake-worker.mjs')
  writeFileSync(script, hangingHostSource('worker'), 'utf8')
  const registry = new SolveWorkerRegistry({ workerScript: new URL(`file://${script}`) })
  let nativePid: number | null = null
  try {
    const job = registry.start(hostInput(), {
      onNative: (status) => {
        nativePid = status.pid
      },
    })
    // 等 ready（onNative 回调）后再取消，确保 PID 已知。
    while (nativePid === null) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 10))
    }
    await job.cancel()
    await assert.rejects(
      () => job.promise,
      (error: unknown) => error instanceof SolveBackendError && error.code === SOLVE_CANCELLED,
    )
    await waitUntilDead(nativePid)
    assert.equal(registry.activeCount, 0)
  } finally {
    if (nativePid !== null && processAlive(nativePid)) {
      try {
        process.kill(nativePid, 'SIGKILL')
      } catch {
        // ignore
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('强杀路径（求解 sidecar 超时）：按 ready.native.pid 兜底清理原生子进程，无孤儿', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-native-sidecar-'))
  const script = join(dir, 'fake-sidecar.mjs')
  writeFileSync(script, hangingHostSource('sidecar'), 'utf8')
  const backend = new SolveSidecarBackend({
    sidecarScript: script,
    timeoutMs: 1_500,
    killGraceMs: 100,
  })
  let nativePid: number | null = null
  try {
    const job = backend.start(hostInput(), {
      onNative: (status) => {
        nativePid = status.pid
      },
    })
    await assert.rejects(
      () => job.promise,
      (error: unknown) => error instanceof SolveBackendError && error.code === SOLVE_TIMEOUT,
    )
    assert.ok(nativePid !== null)
    await waitUntilDead(nativePid)
    assert.equal(backend.activeCount, 0)
  } finally {
    if (nativePid !== null && processAlive(nativePid)) {
      try {
        process.kill(nativePid, 'SIGKILL')
      } catch {
        // ignore
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
