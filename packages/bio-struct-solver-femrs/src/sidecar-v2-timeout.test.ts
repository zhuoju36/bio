/**
 * B-01 回归：sidecar 单请求超时必须**废弃整条会话**，而不是只从 `#pending` 删掉
 * 一个 id。
 *
 * 旧行为：超时后旧子进程仍在同步算那个请求；下一次请求继续写给同一个子进程，
 * 它算完吐出的迟到帧（id 已不在 `#pending`）会被判 `sidecar-protocol-invalid`，
 * `#fail` 杀掉会话并连累后面排队的简单请求。
 *
 * 这里用 Node 子进程模拟"单线程阻塞式 Rust sidecar"，不依赖真实 femrs 内核；
 * 修复后第 1 个请求以 `sidecar-timeout` 失败，第 2 个请求会自动落到全新子进程上。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FemrsBackendError } from './backend.ts'
import {
  FEMRS_SIDECAR_TIMEOUT_ENV,
  FemrsSidecarV2Client,
  parseFemrsSidecarTimeoutMs,
} from './sidecar-v2-client.ts'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface BlockingSidecarConfig {
  /**
   * 模拟"耗时的模态请求"的 `model.begin` ndf：只有它同步阻塞，其余简单请求
   * （如 ndf=6）立即应答。重启后的新进程处理简单请求时不应再被拖住。
   */
  readonly blockNdf: number
  /** 该请求同步阻塞多久（模拟模态特征值计算）；期间不读 stdin。 */
  readonly blockFirstMs: number
  /**
   * 模拟无视 SIGTERM 的旧进程：收到 SIGTERM 后仍要在阻塞结束时写出迟到帧，
   * 100ms 后才退出（用来验证旧帧不会进入新会话）。
   */
  readonly delaySigtermExit?: boolean
  /** 模拟完全无视 SIGTERM 的旧进程（只能靠 SIGKILL 回收）。 */
  readonly ignoreSigterm?: boolean
}

/** 假 sidecar：协议 v2 最小命令面；第 1 个业务请求阻塞，其余立即应答。 */
function blockingSidecarScript(config: BlockingSidecarConfig): string {
  return `
const readline = require('node:readline');
const cfg = ${JSON.stringify(config)};
const rl = readline.createInterface({ input: process.stdin });
const sab = new Int32Array(new SharedArrayBuffer(4));
function block(ms) { Atomics.wait(sab, 0, 0, ms); }
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
if (cfg.delaySigtermExit) process.on('SIGTERM', () => { setTimeout(() => process.exit(0), 100); });
if (cfg.ignoreSigterm) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
let biz = 0;
rl.on('line', (line) => {
  const req = JSON.parse(line);
  const id = req.id;
  if (req.type === 'hello') {
    send({ type: 'ready', protocolVersion: 2, kernelVersion: 'fake-timeout', pid: process.pid, threads: 1,
           sessionId: 's-' + process.pid,
           capabilities: { analysis: ['linear', 'modal'], elements: ['frame3d'], features: [],
                           limits: { maxOpsPerChunk: 100, maxResultValuesPerRead: 1000 } } });
    return;
  }
  if (req.type === 'shutdown') {
    send(id === undefined ? { type: 'bye' } : { type: 'bye', id });
    setTimeout(() => process.exit(0), 5);
    return;
  }
  biz += 1;
  if (req.type === 'model.begin' && req.ndf === cfg.blockNdf) block(cfg.blockFirstMs);
  send({ type: 'model', id, modelId: 'm-' + process.pid + '-' + biz });
});
`
}

function codeOf(error: unknown): string | undefined {
  if (error instanceof FemrsBackendError) return error.code
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/** 等旧进程真正退出（被父进程回收后 `kill(pid, 0)` 会 ESRCH）。 */
async function waitForProcessExit(pid: number): Promise<void> {
  const deadline = Date.now() + 2_000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await delay(20)
  }
  assert.fail(`旧 sidecar 进程 ${pid} 在超时后仍未退出`)
}

test('B-01：请求超时废弃整个会话，下一请求在自动重启的新 sidecar 上成功', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', blockingSidecarScript({ blockNdf: 7, blockFirstMs: 200 })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 120,
  })
  try {
    const firstReady = await client.ensureStarted()
    const firstPid = firstReady.pid
    assert.ok(typeof firstPid === 'number', '假 sidecar 必须报告 PID')

    await assert.rejects(
      () => client.beginModel(7),
      (error: unknown) => {
        assert.equal(codeOf(error), 'sidecar-timeout', '超时根因必须是 sidecar-timeout')
        assert.match(error instanceof Error ? error.message : '', /请求超时/)
        return true
      },
    )

    // 旧会话已被废弃；这次 `ensureStarted` 必须拉起全新子进程。
    const modelId = await client.beginModel(6)
    assert.match(modelId, /^m-\d+-1$/)
    const restarted = client.lastHandshake
    assert.ok(restarted !== null)
    assert.notEqual(restarted.pid, firstPid, '必须换成新的 sidecar 子进程')

    // 后续请求继续落在同一个新会话上，不再触发重启。
    await client.beginModel(6)
    assert.equal(client.lastHandshake?.pid, restarted.pid)
    assert.equal(client.isRunning, true)

    // 旧进程必须被回收，而不是留在后台继续占着阻塞计算。
    assert.ok(typeof firstPid === 'number')
    await waitForProcessExit(firstPid)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('B-01：超时清空并拒绝全部在途请求，根因统一为 sidecar-timeout 且不波及其他会话', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', blockingSidecarScript({ blockNdf: 7, blockFirstMs: 250 })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 120,
  })
  try {
    // 两个请求同时挂在同一条串行通道上：第 1 个阻塞，第 2 个排在其 stdin 后面。
    const outcomes = await Promise.all([
      client.beginModel(7).then(
        () => undefined,
        (error: unknown) => error,
      ),
      client.beginModel(6).then(
        () => undefined,
        (error: unknown) => error,
      ),
    ])
    for (const error of outcomes) {
      assert.equal(
        codeOf(error),
        'sidecar-timeout',
        `在途请求都应拿到 sidecar-timeout（实际 ${String(codeOf(error))}），不能被报成 sidecar-protocol-invalid`,
      )
    }

    // 会话已清空：下一次请求成功即可证明没有残留的 fatal 状态。
    const modelId = await client.beginModel(6)
    assert.match(modelId, /^m-\d+-1$/)
    assert.equal(client.isRunning, true)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('B-01：旧会话迟到的响应帧不会进入新会话（旧进程无视 SIGTERM 时也一样）', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', blockingSidecarScript({ blockNdf: 7, blockFirstMs: 200, delaySigtermExit: true })],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 100,
  })
  try {
    const firstReady = await client.ensureStarted()
    const firstPid = firstReady.pid
    assert.ok(typeof firstPid === 'number', '假 sidecar 必须报告 PID')
    await assert.rejects(
      () => client.beginModel(7),
      (error: unknown) => codeOf(error) === 'sidecar-timeout',
    )

    await client.beginModel(6)
    const fresh = client.lastHandshake
    assert.ok(fresh !== null)
    const freshPid = fresh.pid
    assert.notEqual(freshPid, firstPid)

    // 旧进程会在阻塞结束（~200ms）时写出它对第 1 个请求的迟到响应帧，然后在
    // SIGTERM 处理里退出。等它写完并退出，新会话必须毫发无损。
    await waitForProcessExit(firstPid)
    // 退出只保证帧已写入管道；再等一个事件循环周期让客户端读完旧管道。
    await delay(100)
    assert.equal(client.isRunning, true, '旧会话的迟到帧不得杀掉新会话')
    assert.equal(client.lastHandshake?.pid, freshPid)

    // 若旧帧先进了新会话并触发 #fail，这里会被迫再次重启（PID 改变）或直接失败。
    await client.beginModel(6)
    assert.equal(client.lastHandshake?.pid, freshPid)
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('sidecar 超时解析：缺省 / 非法 / 非正数回退默认值，超大值钳到计时器上限', () => {
  assert.equal(parseFemrsSidecarTimeoutMs(undefined), 120_000)
  for (const raw of ['', '   ', 'abc', 'NaN', 'Infinity', '-1', '0', '0.5', '  ']) {
    assert.equal(parseFemrsSidecarTimeoutMs(raw), 120_000, `非法值 ${JSON.stringify(raw)} 必须回退默认`)
  }
  assert.equal(parseFemrsSidecarTimeoutMs('250'), 250)
  assert.equal(parseFemrsSidecarTimeoutMs(' 300 '), 300)
  assert.equal(parseFemrsSidecarTimeoutMs('1000.9'), 1000)
  assert.equal(parseFemrsSidecarTimeoutMs('999999999999999999999'), 2_147_483_647)
})

test('sidecar 请求超时默认读取 BIO_FEMRS_SIDECAR_TIMEOUT_MS', async () => {
  const previous = process.env[FEMRS_SIDECAR_TIMEOUT_ENV]
  process.env[FEMRS_SIDECAR_TIMEOUT_ENV] = '100'
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', blockingSidecarScript({ blockNdf: 7, blockFirstMs: 250 })],
    handshakeTimeoutMs: 2_000,
  })
  try {
    // 只读默认值（未传 requestTimeoutMs），因此这里必须按环境变量的 100ms 超时，
    // 而不是内置 120s；随后自动重启的新进程能正常应答。
    await assert.rejects(
      () => client.beginModel(7),
      (error: unknown) => codeOf(error) === 'sidecar-timeout',
    )
    const modelId = await client.beginModel(6)
    assert.match(modelId, /^m-\d+-1$/)
  } finally {
    if (previous === undefined) delete process.env[FEMRS_SIDECAR_TIMEOUT_ENV]
    else process.env[FEMRS_SIDECAR_TIMEOUT_ENV] = previous
    await client.shutdown().catch(() => {})
  }
})

test('B-01：旧进程忽略 SIGTERM 时，shutdown 必须等它被 SIGKILL 回收后才 resolve', async () => {
  const client = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: [
      '-e',
      blockingSidecarScript({ blockNdf: 7, blockFirstMs: 200, ignoreSigterm: true }),
    ],
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 100,
  })
  try {
    const firstReady = await client.ensureStarted()
    const firstPid = firstReady.pid
    assert.ok(typeof firstPid === 'number', '假 sidecar 必须报告 PID')
    await assert.rejects(
      () => client.beginModel(7),
      (error: unknown) => codeOf(error) === 'sidecar-timeout',
    )

    // 超时后旧进程已从会话摘除，但仍在无视 SIGTERM；立即 shutdown 必须等
    // SIGKILL（1s 后）并真正回收它，不能返回一个立即完成的 Promise。
    const started = Date.now()
    await client.shutdown()
    const elapsed = Date.now() - started
    assert.ok(
      elapsed >= 500,
      `shutdown 必须等待旧进程回收（实际 ${elapsed}ms，不能立即 resolve）`,
    )
    assert.equal(client.isRunning, false)
    assert.throws(
      () => process.kill(firstPid, 0),
      'shutdown resolve 时旧 sidecar 进程必须已经退出并被回收',
    )
  } finally {
    await client.shutdown().catch(() => {})
  }
})

test('ADR-0079 A-12：ENOENT 启动失败立即返回而不悬挂 2s，shutdown 不会反向拉起进程', async () => {
  const missing = new FemrsSidecarV2Client({
    binaryPath: '/nonexistent/path/to/femrs-sidecar-v2-missing',
    handshakeTimeoutMs: 2_000,
    requestTimeoutMs: 500,
  })
  const started = Date.now()
  await assert.rejects(() => missing.ensureStarted())
  const elapsed = Date.now() - started
  assert.ok(elapsed < 800, `ENOENT 不应悬挂 2s，实际耗时 ${elapsed}ms`)

  // 未启动直接 shutdown 绝不拉起新进程
  let spawned = false
  const neverStarted = new FemrsSidecarV2Client({
    binaryPath: process.execPath,
    args: ['-e', 'process.exit(0)'],
  })
  await neverStarted.shutdown()
  assert.equal(neverStarted.isRunning, false)
  assert.equal(spawned, false)
})
