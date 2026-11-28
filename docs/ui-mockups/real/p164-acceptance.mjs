/**
 * P164 真机验收：本地 Node sidecar 求解后端（阶段 A）。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p164-acceptance.mjs
 *
 * 覆盖：
 *   ① `SOLVE_RUNTIME=sidecar` 起演示服务（端口 5226，数据 / 工作区在 `/tmp/p164-*`）；
 *   ② 用 `/api/solve/stream` 分别求解「恒载」「活载」：result 行、日志逐条到达、
 *      结果落盘（`<guid>/<inputHash>.bin.gz`）；
 *   ③ 求解中调用 `/api/solve/cancel`：流内 `cancelled`、无 result、子进程退出、
 *      重复取消 404；
 *   ④ 每次求解后服务端没有残留子进程；停服务后也没有孤儿；
 *   ⑤ 同目录重启：只打开项目不求解，`/api/struct/state.run` 里两条工况都在；
 *   ⑥ UI 打开项目 → 求解 → 结果面板 / 视口可用，截图 `p164-sidecar-solve.png`；
 *   ⑦ 另起 `SOLVE_RUNTIME=worker` 服务（端口 5227）求解同一文档，对拍 inputHash、
 *      工况名、最大位移、一个反力与一个端力。
 *
 * 失败时的约定：sidecar 显式不可用（启动日志没有 runtime 行，或求解返回
 * `sidecar-*`）时**直接 FAIL**，并给出"查哪里、怎么补"的提示；不静默跳过。
 * 超时行为（10 分钟）由 `solve-sidecar-runner.test.ts` 用毫秒级注入覆盖，
 * 本脚本不等待真实超时。
 */
import { execFile, spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const execFileAsync = promisify(execFile)

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'

const SIDECAR_PORT = Number(process.env.BIO_P164_PORT ?? 5226)
const WORKER_PORT = Number(process.env.BIO_P164_WORKER_PORT ?? 5227)
const DATA_DIR = '/tmp/p164-data'
const WORKSPACE_DIR = '/tmp/p164-workspace'
const WORKER_DATA_DIR = '/tmp/p164-worker-data'
const WORKER_WORKSPACE_DIR = '/tmp/p164-worker-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const RESULTS_DIR = join(DATA_DIR, 'struct-results')
const LOG_PATH = resolve(HERE, 'p164-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'p164-sidecar-solve.png')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let browser = null
let exitCode = 0
/** 服务端出现过的子进程 PID：停服务后逐个确认已经退出。 */
const recordedChildPids = new Set()

/* ─────────────────────────── 服务生命周期 ─────────────────────────── */

function wireServer(proc, lines) {
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const parts = buffer.split('\n')
      buffer = parts.pop() ?? ''
      for (const line of parts) if (line.trim() !== '') lines.push(line)
    })
  }
}

async function startServer({ runtime, port, dataDir, workspaceDir, cleanData = true }) {
  // 重启用例必须保留 dataDir（结果持久化在 <DATA_DIR>/struct-results）；
  // 工作区由调用方决定是否清空，startServer 只保证目录存在。
  if (cleanData) rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  // 先确认端口空闲：否则 startServer 会连到上一次没退干净的旧服务，
  // 新进程 EADDRINUSE 悄悄退出，而验收读到的是旧服务的 /api/profile。
  try {
    const probe = await fetch(`http://127.0.0.1:${port}/api/profile`, {
      signal: AbortSignal.timeout(800),
    })
    if (probe.ok) {
      throw new Error(
        `端口 ${port} 已被占用：先停掉旧服务再复跑（可能是上一次验收未退干净）。`,
      )
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
    // 连接被拒绝 = 端口空闲，继续启动。
  }
  const lines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      BIO_PROFILE: 'struct',
      SOLVE_RUNTIME: runtime,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wireServer(proc, lines)
  const base = `http://127.0.0.1:${port}/`
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}api/profile`, { signal: AbortSignal.timeout(2_000) })
      if (response.ok) {
        // 等待运行时时日志落进 lines（正常在 listen 之前就已经打印）。
        const logDeadline = Date.now() + 5_000
        while (!lines.some((line) => line.includes('求解运行时：')) && Date.now() < logDeadline) {
          if (proc.exitCode !== null) break
          await wait(100)
        }
        if (proc.exitCode !== null) {
          throw new Error(
            `演示服务就绪后立即退出（exit ${proc.exitCode}，${runtime}）：\n${lines.slice(-20).join('\n')}`,
          )
        }
        if (!lines.some((line) => line.includes('求解运行时：'))) {
          throw new Error(
            `演示服务已响应 /api/profile，但 5 s 内没有打印「求解运行时」。` +
              `可能是端口 ${port} 上还有旧服务在应答；先停掉旧服务再复跑。\n` +
              `服务端日志：\n${lines.slice(-20).join('\n')}`,
          )
        }
        return { proc, lines, base, runtime }
      }
    } catch {
      // 还没起来。
    }
    if (proc.exitCode !== null) {
      throw new Error(
        `演示服务启动即退出（exit ${proc.exitCode}，${runtime}）：\n${lines.slice(-20).join('\n')}`,
      )
    }
    await wait(300)
  }
  throw new Error(`演示服务 180s 内未就绪（:${port}，${runtime}）：\n${lines.slice(-20).join('\n')}`)
}

async function stopServer(server) {
  const proc = server?.proc
  if (proc === null || proc === undefined || proc.exitCode !== null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5_000)
  })
  await wait(300)
}

/* ─────────────────────────── 进程 / 子进程观测 ─────────────────────────── */

async function parentMap() {
  const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,ppid='])
  const map = new Map()
  for (const line of stdout.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue
    const list = map.get(ppid) ?? []
    list.push(pid)
    map.set(ppid, list)
  }
  return map
}

async function descendantsOf(pid) {
  const map = await parentMap()
  const found = []
  const queue = [pid]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const child of map.get(current) ?? []) {
      found.push(child)
      recordedChildPids.add(child)
      queue.push(child)
    }
  }
  return found
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 读 /proc/<pid>/cmdline；进程已退出返回空串。 */
function cmdlineOf(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')
  } catch {
    return ''
  }
}

async function waitNoDescendants(server, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let last = []
  while (Date.now() < deadline) {
    last = await descendantsOf(server.proc.pid)
    if (last.length === 0) return true
    await wait(100)
  }
  note(`FAIL ${label}：仍有子进程 ${last.join(',')}`)
  return false
}

/** 杀掉记录到的残留子进程（失败现场清理），并返回仍存活的列表。 */
async function assertRecordedChildrenGone(label) {
  const stillAlive = []
  for (const pid of recordedChildPids) {
    if (!isAlive(pid)) continue
    // 只处理确实是 sidecar 入口的进程：避免 PID 被系统复用后误杀无关进程。
    if (!cmdlineOf(pid).includes('solve-sidecar.ts')) continue
    stillAlive.push(pid)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // 已经退出。
    }
  }
  expect(stillAlive.length === 0, label, stillAlive.length === 0 ? '' : `pid=${stillAlive.join(',')}`)
}

/* ─────────────────────────── HTTP ─────────────────────────── */

async function api(base, path, options = {}) {
  const response = await fetch(`${base}${path.replace(/^\//, '')}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  let body = text
  try {
    body = JSON.parse(text)
  } catch {
    // 非 JSON 保留原文。
  }
  return { status: response.status, body }
}

const jsonBody = (value) => JSON.stringify(value)

function parseNdjson(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'unparsed', line }
      }
    })
}

/** 完整读一次流式求解（有限长度）；返回分类后的行。 */
async function solveStream(base, body) {
  const startedAt = performance.now()
  const response = await fetch(`${base}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: jsonBody(body),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  const lines = parseNdjson(text)
  const error = lines.find((line) => line.type === 'error')
  const result = lines.find((line) => line.type === 'result')
  return {
    status: response.status,
    elapsedMs: performance.now() - startedAt,
    lines,
    logs: lines.filter((line) => line.type === 'log'),
    start: lines.find((line) => line.type === 'start'),
    result: result?.result,
    error,
    cancelled: lines.some((line) => line.type === 'cancelled'),
  }
}

/** 取消用例：读到首行 start 后发 cancel，再读完整条流。 */
async function cancelInFlightSolve(server) {
  const response = await fetch(`${server.base}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: jsonBody({ workspace: 'space-truss' }),
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok) {
    throw new Error(`取消用例的求解流写头前失败：HTTP ${response.status} ${await response.text()}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let done = false
  const lines = []
  const pump = async () => {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) {
        done = true
        buffer += decoder.decode()
        if (buffer.trim() !== '') {
          lines.push(buffer)
          buffer = ''
        }
        return
      }
      buffer += decoder.decode(chunk.value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim() !== '') lines.push(line)
        newline = buffer.indexOf('\n')
      }
      if (lines.length > 0) return
    }
  }
  while (lines.length === 0 && !done) await pump()
  const first = JSON.parse(lines[0] ?? '{}')
  const solveId = typeof first.solveId === 'string' ? first.solveId : ''
  // 等求解真的开始（日志已出现或子进程已存在），避免测成"启动中取消"。
  await wait(500)
  const childrenBefore = await descendantsOf(server.proc.pid)
  const cancelled = await api(server.base, '/api/solve/cancel', {
    method: 'POST',
    body: jsonBody({ solveId }),
  })
  while (!done) await pump()
  const parsed = lines.flatMap(parseNdjson)
  const again = await api(server.base, '/api/solve/cancel', {
    method: 'POST',
    body: jsonBody({ solveId }),
  })
  return { solveId, childrenBefore, cancelResponse: cancelled, lines: parsed, again }
}

/* ─────────────────────────── 结果文件 / 数值比较 ─────────────────────────── */

function resultFiles() {
  if (!existsSync(RESULTS_DIR)) return []
  const found = []
  for (const guidDir of readdirSync(RESULTS_DIR, { withFileTypes: true })) {
    if (!guidDir.isDirectory()) continue
    const dir = join(RESULTS_DIR, guidDir.name)
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.bin.gz')) continue
      const path = join(dir, file.name)
      found.push({ path, size: statSync(path).size, guidDir: guidDir.name, name: file.name })
    }
  }
  return found
}

const guidSegmentOf = (guid) => guid.replace(/[^A-Za-z0-9._-]/g, '_')

function maxAbs(values) {
  let max = 0
  for (const value of values ?? []) {
    const abs = Math.abs(value)
    if (Number.isFinite(abs) && abs > max) max = abs
  }
  return max
}

function closeEnough(actual, expected) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return actual === expected
  return Math.abs(actual - expected) <= Math.max(1e-12, Math.abs(expected) * 1e-12)
}

function caseByName(result, name) {
  return result?.cases?.find((item) => item.name === name) ?? null
}

/** 一次响应的关键数字（对拍用；不比较耗时 / ranAt 等天然不同的字段）。 */
function keyNumbers(result, name) {
  const found = caseByName(result, name)
  return {
    inputHash: result?.inputHash,
    solverId: result?.solverId,
    dofs: result?.dofs,
    caseNames: (result?.cases ?? []).map((item) => item.name),
    maxDisplacement: maxAbs(found?.displacements),
    firstReaction: found?.reactions?.[0],
    firstEndForce: found?.localEndForces?.values?.[0],
  }
}

/* ─────────────────────────── UI ─────────────────────────── */

async function openProjectPage(base) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  await page.goto(`${base}?workspace=${encodeURIComponent(WORKSPACE_ID)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      const members = store.state.document?.members
      return Array.isArray(members) && members.length > 0
    },
    null,
    { timeout: 60_000 },
  )
  await wait(1_000)
  return { page, errors }
}

async function openAnalysisTab(page) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).first().click()
  await wait(250)
}

async function waitSolveSettled(page) {
  await page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
  await page.waitForFunction(
    () => {
      const dialog = document.querySelector('.bio-solve-dialog')
      if (dialog === null) return true
      const summary = document.querySelector('.bio-solve-summary')
      return summary !== null && summary.className.includes('is-ok')
    },
    null,
    { timeout: 180_000 },
  )
}

async function closeSolveDialog(page) {
  const close = page.locator('.bio-solve-actions button[data-solve-action="close"]').first()
  if ((await close.count()) > 0 && !(await close.isDisabled())) {
    await close.click()
    await wait(300)
  }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

let sidecarServer = null
let workerServer = null
try {
  if (!existsSync(PROJECT_SRC)) throw new Error(`找不到夹具：${PROJECT_SRC}`)
  if (!existsSync(FEMRS_MODULE)) {
    throw new Error(
      `找不到 femrs 产物：${FEMRS_MODULE}。请先构建 femrs 的 Node 目标产物，或用 FEMRS_MODULE 指定；` +
        '详见 docs/solve-sidecar.md。',
    )
  }
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  rmSync(WORKER_WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  const document = JSON.parse(readFileSync(PROJECT_SRC, 'utf8'))
  note(`夹具：${document.name}（guid ${document.guid}，${document.loadCases.length} 个工况）`)

  note(`\n── ① 启动 sidecar 服务（:${SIDECAR_PORT}）──`)
  sidecarServer = await startServer({
    runtime: 'sidecar',
    port: SIDECAR_PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
  })
  const runtimeLine = sidecarServer.lines.find((line) => line.includes('求解运行时：'))
  if (runtimeLine === undefined || !runtimeLine.includes('sidecar')) {
    throw new Error(
      'sidecar 运行时没有生效：启动日志里找不到「求解运行时：sidecar」。\n' +
        '请确认 SOLVE_RUNTIME=sidecar 且服务是最新构建；若启动失败，先看服务端日志与 ' +
        'docs/solve-sidecar.md。\n服务端日志：\n' +
        sidecarServer.lines.slice(-30).join('\n'),
    )
  }
  expect(runtimeLine.includes('sidecar'), '启动日志确认 SOLVE_RUNTIME=sidecar 生效', runtimeLine)

  /* ② 流式求解两个工况 */
  note('\n── ② 流式求解「恒载」「活载」──')
  const sidecarHeng = await solveStream(sidecarServer.base, {
    document,
    workspace: WORKSPACE_ID,
    caseName: '恒载',
  })
  if (sidecarHeng.error !== undefined || sidecarHeng.result === undefined) {
    throw new Error(
      `sidecar 求解「恒载」失败：${JSON.stringify(sidecarHeng.error?.error ?? sidecarHeng.error)}。` +
        '这是 sidecar 运行时不可用 / 不稳定的信号：确认 Node ≥22.6 可直接运行 .ts、' +
        'examples/bio-demo-web 的依赖已构建、FEMRS_MODULE 指向有效产物；详见 docs/solve-sidecar.md。',
    )
  }
  expect(
    sidecarHeng.status === 200 && sidecarHeng.result !== undefined,
    '「恒载」流式求解返回 result 行',
    `${sidecarHeng.status}，${Math.round(sidecarHeng.elapsedMs)} ms`,
  )
  expect(
    sidecarHeng.start?.solveId?.startsWith('solve-') === true,
    '首行 start 带 solveId（取消入口）',
    String(sidecarHeng.start?.solveId),
  )
  expect(sidecarHeng.logs.length >= 5, '求解日志逐条到达（≥5 行）', `${sidecarHeng.logs.length} 行`)
  expect(
    sidecarHeng.logs.some((line) => line.message?.includes('开始求解')),
    '日志含「开始求解」',
  )
  expect(
    sidecarHeng.logs.some((line) => line.message?.includes('求解完成')),
    '日志含「求解完成」',
  )

  const sidecarHuo = await solveStream(sidecarServer.base, {
    document,
    workspace: WORKSPACE_ID,
    caseName: '活载',
  })
  if (sidecarHuo.error !== undefined || sidecarHuo.result === undefined) {
    throw new Error(`sidecar 求解「活载」失败：${JSON.stringify(sidecarHuo.error?.error ?? sidecarHuo.error)}`)
  }
  expect(sidecarHuo.result !== undefined, '「活载」流式求解返回 result 行')
  const sidecarStartupMs = (() => {
    const readyLines = sidecarServer.lines.filter((line) => line.includes('求解后端就绪'))
    const last = readyLines[readyLines.length - 1] ?? ''
    const matched = /启动 (\d+) ms/.exec(last)
    return matched === null ? undefined : Number(matched[1])
  })()
  note(
    `sidecar 求解：恒载 ${Math.round(sidecarHeng.elapsedMs)} ms、活载 ${Math.round(sidecarHuo.elapsedMs)} ms；` +
      `启动（子进程内）${sidecarStartupMs === undefined ? '未记录' : `${sidecarStartupMs} ms`}`,
  )

  expect(
    sidecarHeng.result.inputHash === sidecarHuo.result.inputHash,
    '两个工况绑定同一个 inputHash（同一份输入）',
    sidecarHeng.result.inputHash,
  )

  /* 持久化：两个工况合并成一个 .bin.gz */
  const files = resultFiles()
  expect(files.length === 1, '两个工况合并在 1 个结果文件里', `files=${files.length}`)
  if (files.length === 1) {
    const file = files[0]
    expect(
      dirname(file.path) === join(RESULTS_DIR, guidSegmentOf(document.guid)),
      '结果路径 = <resultsRoot>/<guidSafe>/<inputHash>.bin.gz',
      file.path,
    )
    expect(
      file.name === `${sidecarHeng.result.inputHash}.bin.gz`,
      '文件名就是 inputHash',
      file.name,
    )
    note(`结果文件：${file.path}（${file.size} 字节）`)
  }
  expect(
    await waitNoDescendants(sidecarServer, '每次 sidecar 求解结束后没有残留子进程'),
    '每次 sidecar 求解结束后没有残留子进程',
  )

  /* ③ 取消 */
  note('\n── ③ 求解中取消（space-truss）──')
  const cancelRun = await cancelInFlightSolve(sidecarServer)
  expect(cancelRun.solveId !== '', '取消用例拿到 solveId', cancelRun.solveId)
  expect(
    cancelRun.childrenBefore.length > 0,
    '取消前 sidecar 子进程确实在运行',
    `pid=${cancelRun.childrenBefore.join(',')}`,
  )
  expect(
    cancelRun.cancelResponse.status === 200 && cancelRun.cancelResponse.body?.ok === true,
    'POST /api/solve/cancel → 200 {ok:true}',
    `${cancelRun.cancelResponse.status} ${JSON.stringify(cancelRun.cancelResponse.body)}`,
  )
  expect(
    cancelRun.lines.some((line) => line.type === 'cancelled'),
    '取消后流内出现 cancelled 行',
  )
  expect(
    !cancelRun.lines.some((line) => line.type === 'result'),
    '取消后没有结果行（不把半截结果当成功）',
  )
  expect(
    cancelRun.again.status === 404,
    '重复取消同一 solveId → 404（已经结束）',
    `${cancelRun.again.status}`,
  )
  const cancelledPidGone = cancelRun.childrenBefore.every((pid) => !isAlive(pid))
  expect(
    cancelledPidGone && (await waitNoDescendants(sidecarServer, '取消后没有残留子进程')),
    '取消后 sidecar 子进程退出（无孤儿）',
    `pid=${cancelRun.childrenBefore.join(',')}`,
  )

  /* ④ 重启恢复 */
  note('\n── ④ 同目录重启，只打开项目不求解 ──')
  await stopServer(sidecarServer)
  await assertRecordedChildrenGone('停服务后没有孤儿 sidecar 进程')
  sidecarServer = await startServer({
    runtime: 'sidecar',
    port: SIDECAR_PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
    cleanData: false,
  })
  const reopened = await api(sidecarServer.base, '/api/struct/open', {
    method: 'POST',
    body: jsonBody({ document, workspace: WORKSPACE_ID }),
  })
  expect(reopened.status === 200 && reopened.body?.ok === true, '重启后打开项目成功', `${reopened.status}`)
  const restored = await api(sidecarServer.base, '/api/struct/state')
  const restoredCases = Object.keys(restored.body?.run?.result?.cases ?? {})
  expect(restored.status === 200, '重启后 /api/struct/state 200', `${restored.status}`)
  expect(restored.body?.run !== undefined, '重启后不求解也有 run', JSON.stringify(restored.body?.resultError ?? ''))
  expect(
    restoredCases.includes('恒载') && restoredCases.includes('活载'),
    '恢复后两条工况都在',
    restoredCases.join(','),
  )
  expect(restored.body?.stale !== true, '恢复的结果不过期')

  /* ⑤ UI：打开项目 → 求解 → 结果面板 / 视口 */
  note('\n── ⑤ UI：打开项目 → 求解 → 结果面板 / 视口 ──')
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const { page, errors } = await openProjectPage(sidecarServer.base)
  await openAnalysisTab(page)
  await page.locator('[data-command="struct.analysis.solve"]').first().click()
  await waitSolveSettled(page)
  await closeSolveDialog(page)
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.run !== undefined && store.state.stale === false
    },
    null,
    { timeout: 120_000 },
  )
  const memberId = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    const members = store.state.document?.members
    return Array.isArray(members) && members.length > 0 ? members[0].id : null
  })
  if (memberId === null) throw new Error('UI 文档没有构件，无法验证结果面板')
  await page.evaluate(async (id) => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.select({ kind: 'member', id })
  }, memberId)
  await page.waitForSelector('.bio-results[data-state="ready"]', { timeout: 30_000 })
  const resultsText = await page.locator('.bio-results').first().innerText()
  expect(resultsText.trim().length > 0, '结果面板显示选中构件的结果', resultsText.replace(/\s+/g, ' ').slice(0, 120))
  const viewportCanvas = page.locator('.bio-viewport canvas').first()
  expect((await viewportCanvas.count()) > 0, '视口 canvas 存在')
  const viewportBox = await viewportCanvas.boundingBox()
  expect(
    viewportBox !== null && viewportBox.width > 0 && viewportBox.height > 0,
    '视口 canvas 有实际尺寸（不是 0×0）',
    viewportBox === null ? 'null' : `${Math.round(viewportBox.width)}×${Math.round(viewportBox.height)}`,
  )
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true })
  note(`截图 ${SCREENSHOT_PATH}`)
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
  await page.close()
  expect(
    await waitNoDescendants(sidecarServer, 'UI 求解结束后没有残留子进程'),
    'UI 求解结束后没有残留子进程',
  )

  /* ⑥ worker 对拍 */
  note(`\n── ⑥ 同输入 worker 对拍（:${WORKER_PORT}）──`)
  workerServer = await startServer({
    runtime: 'worker',
    port: WORKER_PORT,
    dataDir: WORKER_DATA_DIR,
    workspaceDir: WORKER_WORKSPACE_DIR,
  })
  expect(
    workerServer.lines.some((line) => line.includes('求解运行时：') && line.includes('worker')),
    '对拍服务确实运行在 worker 后端',
  )
  const workerHeng = await solveStream(workerServer.base, {
    document,
    workspace: WORKSPACE_ID,
    caseName: '恒载',
  })
  if (workerHeng.error !== undefined || workerHeng.result === undefined) {
    throw new Error(`worker 对拍求解「恒载」失败：${JSON.stringify(workerHeng.error?.error ?? workerHeng.error)}`)
  }
  const workerNumbers = keyNumbers(workerHeng.result, '恒载')
  const sidecarNumbers = keyNumbers(sidecarHeng.result, '恒载')
  note(`sidecar 关键数：${JSON.stringify(sidecarNumbers)}`)
  note(`worker  关键数：${JSON.stringify(workerNumbers)}`)
  expect(sidecarNumbers.inputHash === workerNumbers.inputHash, '对拍：inputHash 相同', String(sidecarNumbers.inputHash))
  expect(sidecarNumbers.solverId === workerNumbers.solverId, '对拍：solverId 相同', String(sidecarNumbers.solverId))
  expect(sidecarNumbers.dofs === workerNumbers.dofs, '对拍：dofs 相同', String(sidecarNumbers.dofs))
  expect(
    JSON.stringify(sidecarNumbers.caseNames) === JSON.stringify(workerNumbers.caseNames),
    '对拍：工况集合相同',
    JSON.stringify(sidecarNumbers.caseNames),
  )
  expect(
    closeEnough(sidecarNumbers.maxDisplacement, workerNumbers.maxDisplacement),
    '对拍：最大位移相同',
    `${sidecarNumbers.maxDisplacement} vs ${workerNumbers.maxDisplacement}`,
  )
  expect(
    closeEnough(sidecarNumbers.firstReaction, workerNumbers.firstReaction),
    '对拍：首个反力相同',
    `${sidecarNumbers.firstReaction} vs ${workerNumbers.firstReaction}`,
  )
  expect(
    sidecarNumbers.firstEndForce !== undefined &&
      closeEnough(sidecarNumbers.firstEndForce, workerNumbers.firstEndForce),
    '对拍：首个端力相同',
    `${sidecarNumbers.firstEndForce} vs ${workerNumbers.firstEndForce}`,
  )
  expect(
    await waitNoDescendants(workerServer, 'worker 求解结束后没有子进程'),
    'worker 求解结束后没有子进程（threads 不是进程）',
  )
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer(sidecarServer).catch(() => {})
  await stopServer(workerServer).catch(() => {})
  await assertRecordedChildrenGone('收尾：没有残留 sidecar 子进程').catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
    rmSync(WORKER_DATA_DIR, { recursive: true, force: true })
    rmSync(WORKER_WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP164 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P164 验收日志（本地 Node sidecar 求解后端 / 阶段 A）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
