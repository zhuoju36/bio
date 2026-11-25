/**
 * p69 真机验收：**大型结构打开路径**（space-truss，9800 构件 / 2521 结点）。
 *
 * 用法（在仓库根目录）：
 *   node docs/ui-mockups/real/p69-open-perf.mjs
 *
 * 脚本自己起演示服务（端口 5179，`BIO_DATA_DIR=/tmp/bio-p69`），因此能拿到
 * **服务端构建日志**——"构建了几次"不靠猜：
 *
 *   [bio-demo] /api/state 构建 #3 workspace=space-truss 1605 ms
 *
 * ## 量什么
 *
 *  | 阶段 | 口径 |
 *  |---|---|
 *  | 单次 /api/state | Node `http.get` 直接打端点：墙钟耗时 + 响应字节 + 期间构建次数 |
 *  | 在飞去重 | 两个**真正并发**的请求 → 构建次数应为 1；串行两次 → 应为 2 |
 *  | 页面打开 | 下拉 change → 左树出现「9800」（树就绪）；→ 3D 视口离开「正在加载模型」+ rAF×2（画布可见） |
 *  | 无自动求解对照 | 用 `page.route` 拦掉 `/api/solve`（不改产品代码），再量一遍同样的两个阶段 |
 *  | 请求次数 | 把浏览器侧 `/api/state?workspace=space-truss` 的每一次请求/响应都记下来（含耗时/字节） |
 *
 * **不偷偷减构件**：规模断言读左树文字；慢就如实写慢在哪一步。
 *
 * ## 为什么有两趟页面
 *
 * 视口打开工作区后会自动求解一次（`store.openWorkspace` 末尾 `await solve()`），
 * 而求解 9800 根 frame3d 在本机要 ~1 分钟。"打开"本身（拉几何、画树、出画布）
 * 不该被求解耗时掩盖，所以：
 *
 *  1. 第一趟：`/api/solve` 被 route 拦住 → 量**纯打开**；
 *  2. 第二趟：正常流程 → 量打开，并记录自动求解的耗时/字节（说明画布何时可见、
 *     求解何时落地）。
 *
 * 两趟都是新 context，互不共享缓存；两趟都等上一趟的网络收尾（求解会占满
 * 服务端 CPU，串行测才可比）。
 *
 * ## 口径与波动
 *
 * 服务端构建/求解都吃 CPU，本机还跑着别的代理任务：报告里必须同时给
 * `loadavg`，否则数字不可比。`/api/state` 的构建耗时由夹具装配 + 派生组成
 * （见 p69-open-perf.md §4），不是"请求开销"。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadavg } from 'node:os'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const SHOT = HERE
const PORT = Number(process.env.BIO_P69_PORT ?? 5179)
const BASE = `http://127.0.0.1:${PORT}/`
const WORKSPACE = 'space-truss'
const STATE_URL = `${BASE}api/state?workspace=${WORKSPACE}`
/** 把绝对 URL 折成 `/api/...` 形式（BASE 带尾斜杠，直接 replace 会丢掉前导 `/`）。 */
const shortUrl = (url) => url.replace(BASE.replace(/\/$/, ''), '')
/** 关注的端点：几何、工作台快照、打开文档、求解。 */
const TRACKED = ['/api/state', '/api/struct/state', '/api/struct/open', '/api/solve']

mkdirSync(SHOT, { recursive: true })

const log = []
const metrics = { workspace: WORKSPACE, port: PORT, base: BASE, loadavg: {}, probes: {}, pages: {} }
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const diagnostic = (label, detail) => {
  note(`MEASURE ${label}：${detail}`)
}
const now = () => Date.now()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

const serverLog = []
const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: '/tmp/bio-p69',
    BIO_WORKSPACE_DIR: REPO,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stdoutBuffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  serverLog.push(chunk)
  stdoutBuffer += chunk
  const lines = stdoutBuffer.split('\n')
  stdoutBuffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('[bio-demo] /api/state 构建')) note(`SERVER ${line}`)
  }
})
let stderrBuffer = ''
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  stderrBuffer += chunk
  const lines = stderrBuffer.split('\n')
  stderrBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

/**
 * 解析服务端构建日志 → `{ index, workspace, ms, cpuMs }[]`。
 *
 * 墙钟（ms）与 CPU（cpuMs）都记：本机常有其它重任务，墙钟会被调度延迟放大，
 * 两个数一起看才能区分"代码慢"与"机器忙"。
 */
function builds() {
  const found = []
  for (const line of serverLines) {
    const match = /\/api\/state 构建 #(\d+) workspace=(\S+) (\d+) ms（cpu (\d+) ms）/.exec(line)
    if (match !== null) {
      found.push({
        index: Number(match[1]),
        workspace: match[2],
        ms: Number(match[3]),
        cpuMs: Number(match[4]),
      })
    }
  }
  return found
}

async function waitForServer(timeoutMs) {
  const started = now()
  while (now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return true
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

await waitForServer(120_000)
metrics.loadavg.start = loadavg().map((value) => value.toFixed(2))
note(`演示服务已启动：${BASE}（端口 ${PORT}）`)
note(`loadavg（开始）：${loadavg().map((value) => value.toFixed(2)).join(' ')}`)

/* ─────────────────────────── HTTP 探针 ─────────────────────────── */

/** 直接打一次 `/api/state`：返回墙钟耗时与响应字节数。 */
function fetchState(delayMs = 0) {
  return new Promise((resolvePromise, reject) => {
    setTimeout(() => {
      const started = now()
      const request = httpRequest(STATE_URL, (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          resolvePromise({
            ms: now() - started,
            status: response.statusCode,
            bytes: Buffer.concat(chunks).length,
          })
        })
      })
      request.on('error', reject)
      request.end()
    }, delayMs)
  })
}

/** 探针 A：单次请求（基线口径：同一端点一次完整构建）。 */
const buildsBeforeA = builds().length
const single = await fetchState()
const buildsAfterA = builds().length
metrics.probes.single = { ...single, builds: buildsAfterA - buildsBeforeA }
note(
  `单次 /api/state：${single.ms} ms、${single.bytes} bytes、` +
    `期间构建 ${buildsAfterA - buildsBeforeA} 次`,
)

/**
 * 探针 A2：预热后的单次请求 ×3。
 *
 * 第一条请求要付 JIT / 模块懒加载的钱（见日志里的构建 #1 vs 之后），
 * "单次 < 2 s" 的目标按**预热后**口径判定；冷启动数字同样如实记录。
 *
 * 为什么取 3 次而不是 1 次：本机同时跑着别的代理任务（loadavg 见报告），
 * 单次样本会被调度抖动放大。三次全部如实列出，判定用**最快一次**——
 * 它反映代码路径本身；中位数/最慢值也进报告，不藏波动。
 */
const buildsBeforeWarm = builds().length
const warmSamples = [await fetchState(), await fetchState(), await fetchState()]
const warmBuilds = builds().slice(buildsBeforeWarm)
const warmBuildMs = warmBuilds.map((entry) => entry.ms)
const warmBuildCpuMs = warmBuilds.map((entry) => entry.cpuMs)
const warm = {
  samples: warmSamples,
  minMs: Math.min(...warmSamples.map((sample) => sample.ms)),
  medianMs: warmSamples.map((sample) => sample.ms).sort((a, b) => a - b)[1],
  maxMs: Math.max(...warmSamples.map((sample) => sample.ms)),
  builds: builds().length - buildsBeforeWarm,
  buildMs: warmBuildMs,
  buildCpuMs: warmBuildCpuMs,
}
metrics.probes.warm = warm
note(
  `预热后单次 /api/state ×3：${warm.samples.map((sample) => `${sample.ms} ms`).join(' / ')}` +
    `（服务端构建 ${warm.buildMs.map((ms) => `${ms} ms`).join(' / ')}；` +
    `CPU ${warm.buildCpuMs.map((ms) => `${ms} ms`).join(' / ')}）`,
)

/** 探针 B：两个**并发**请求（两个独立连接，同时发出）。 */
const buildsBeforeB = builds().length
const concurrent = await Promise.all([fetchState(), fetchState()])
const buildsAfterB = builds().length
metrics.probes.concurrent = {
  requests: concurrent,
  builds: buildsAfterB - buildsBeforeB,
}
note(
  `并发两个请求：${concurrent.map((item) => `${item.ms} ms/${item.bytes} B`).join(' + ')}、` +
    `期间构建 ${buildsAfterB - buildsBeforeB} 次（应为 1）`,
)
expect(buildsAfterB - buildsBeforeB === 1, '并发两个 /api/state 只构建一次', `${buildsAfterB - buildsBeforeB} 次`)

/** 探针 C：串行两次（第一次完整落地后再发第二次）。 */
const buildsBeforeC = builds().length
const serial = [await fetchState(), await fetchState()]
const buildsAfterC = builds().length
metrics.probes.serial = { requests: serial, builds: buildsAfterC - buildsBeforeC }
note(
  `串行两次：${serial.map((item) => `${item.ms} ms`).join(' + ')}、` +
    `期间构建 ${buildsAfterC - buildsBeforeC} 次（应为 2）`,
)
expect(buildsAfterC - buildsBeforeC === 2, '串行两次 /api/state 各构建一次（不是缓存）', `${buildsAfterC - buildsBeforeC} 次`)

/** 探针 D：`/api/struct/state` 单次（1.5 MB 快照端点）。 */
const structStarted = now()
const structSingle = await new Promise((resolvePromise, reject) => {
  const request = httpRequest(`${BASE}api/struct/state`, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () =>
      resolvePromise({
        ms: now() - structStarted,
        status: response.statusCode,
        bytes: Buffer.concat(chunks).length,
      }),
    )
  })
  request.on('error', reject)
  request.end()
})
metrics.probes.structState = structSingle
note(`单次 /api/struct/state：${structSingle.ms} ms、${structSingle.bytes} bytes`)
expect(structSingle.status === 200, '/api/struct/state 返回 200', String(structSingle.status))

// 探针只读不写：服务端此时还没有打开任何文档，快照是"未打开"形态。
// 页面打开工作区会 POST /api/struct/open，之后的快照才是 1.4 MB 级。

/* ─────────────────────────── 浏览器两趟 ─────────────────────────── */

const browser = await chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})

/**
 * 一趟页面：新 context（不共享缓存），可拦截 `/api/solve`。
 *
 * @param {{ blockSolve: boolean }} options
 * @returns {Promise<Record<string, unknown>>}
 */
async function runPagePass(options) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  if (options.blockSolve) {
    // 只拦求解：不改任何产品代码。视口仍会拉几何/画树/出画布。
    await page.route('**/api/solve', (route) => route.abort('blockedbyclient'))
  }

  /**
   * 页面网络记录：请求与响应按 **Playwright 的 request 对象**配对，
   * 而不是按到达顺序配对——响应回调是异步的（还要读 body），先后会乱。
   */
  const network = []
  const responsesByRequest = new Map()
  page.on('request', (request) => {
    const url = shortUrl(request.url())
    if (TRACKED.some((endpoint) => url.includes(endpoint))) {
      network.push({ phase: 'request', request, url, t: now() })
    }
  })
  page.on('response', async (response) => {
    const url = shortUrl(response.url())
    if (!TRACKED.some((endpoint) => url.includes(endpoint))) {
      return
    }
    let bytes = null
    try {
      bytes = (await response.body()).length
    } catch {
      bytes = null
    }
    const entry = { phase: 'response', request: response.request(), url, t: now(), status: response.status(), bytes }
    responsesByRequest.set(entry.request, entry)
    network.push(entry)
  })
  /** 等某个 Playwright request 的响应被记录下来（最多 timeoutMs）。 */
  async function responseOf(request, timeoutMs) {
    const started = now()
    while (now() - started < timeoutMs) {
      const found = responsesByRequest.get(request)
      if (found !== undefined) return found
      await wait(250)
    }
    return undefined
  }

  const frame = () => page.evaluate(() => performance.now())
  await page.goto(BASE, { waitUntil: 'load', timeout: 120_000 })
  await page.waitForFunction(
    () => document.querySelectorAll('select.bio-workspace-select option').length > 1,
    null,
    { timeout: 120_000 },
  )
  // 首屏默认工作区（portal-frame）打开/求解可能还在跑：等它安静下来再切网架。
  await wait(3000)

  const buildsBeforeSwitch = builds().length
  const networkBeforeSwitch = network.length
  const switchWall = now()
  await page.evaluate(
    (workspace) => {
      const select = document.querySelector('select.bio-workspace-select')
      if (select === null) throw new Error('找不到工作区下拉')
      select.value = workspace
      select.dispatchEvent(new Event('change', { bubbles: true }))
    },
    WORKSPACE,
  )
  note(`[${options.blockSolve ? '无自动求解' : '正常'}] 已在下拉中选择「大跨度网架」`)

  // 树就绪：左树出现「9800」（数据来自宿主 /api/state → POST open → /api/struct/state）。
  await page.waitForFunction(
    () => document.querySelector('.bio-model-tree')?.textContent?.includes('9800'),
    null,
    { timeout: 240_000, polling: 200 },
  )
  const treeReadyMs = now() - switchWall

  // 画布可见：视口自己的 /api/state 到货、3D 离开「正在加载模型…」+ rAF×2。
  // 拦掉 /api/solve 时状态会停在「求解失败」，所以两种都要接受。
  await page.waitForFunction(
    () => {
      const text = document.body.innerText
      return !text.includes('正在加载模型') && (text.includes('正在求解') || text.includes('求解失败') || /求解\s*\d+\s*ms/.test(text))
    },
    null,
    { timeout: 240_000, polling: 200 },
  )
  const canvasReadyMs = now() - switchWall
  await page.evaluate(
    () =>
      new Promise((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
      }),
  )

  const buildsDuringOpen = builds().length - buildsBeforeSwitch
  const stateRequests = network
    .slice(networkBeforeSwitch)
    .filter((entry) => entry.phase === 'request' && entry.url.includes('/api/state?workspace='))
  const stateCalls = []
  for (const request of stateRequests) {
    const response = await responseOf(request.request, 60_000)
    stateCalls.push({
      url: request.url,
      startedAtMs: request.t - switchWall,
      durationMs: response === undefined ? null : response.t - request.t,
      bytes: response?.bytes ?? null,
      status: response?.status ?? null,
    })
  }
  // 其余端点（打开文档 / 工作台快照 / 求解）：同样按 request 对象配对。
  const otherCalls = []
  for (const request of network
    .slice(networkBeforeSwitch)
    .filter((entry) => entry.phase === 'request' && !entry.url.includes('/api/state?'))) {
    // 被 route 拦截的 /api/solve 不会有响应：别为它等满两分钟。
    const timeout = options.blockSolve && request.url.includes('/api/solve') ? 3000 : 120_000
    const response = await responseOf(request.request, timeout)
    otherCalls.push({
      url: request.url,
      startedAtMs: request.t - switchWall,
      durationMs: response === undefined ? null : response.t - request.t,
      bytes: response?.bytes ?? null,
      status: response?.status ?? null,
    })
  }

  const treeText = await page.evaluate(
    () => document.querySelector('.bio-model-tree')?.innerText?.split('\n').slice(0, 8).join(' | ') ?? '',
  )
  const memberHeader = await page.evaluate(
    () => [...document.querySelectorAll('[data-group-header="members"]')][0]?.textContent?.trim() ?? null,
  )
  const nodeHeader = await page.evaluate(
    () => [...document.querySelectorAll('[data-group-header="nodes"]')][0]?.textContent?.trim() ?? null,
  )

  await page.screenshot({ path: resolve(SHOT, options.blockSolve ? 'p69-01-open-no-solve.png' : 'p69-02-open-solved.png') })

  // 正常那趟：等自动求解真正落地，记录它自己的耗时/字节（打开不等于能交互）。
  // 只认**切换之后**发出的那个 /api/solve，避免把首屏 portal-frame 的求解算进来。
  let solve = null
  if (!options.blockSolve) {
    const solveRequest = network
      .slice(networkBeforeSwitch)
      .find((entry) => entry.phase === 'request' && entry.url.includes('/api/solve'))
    if (solveRequest !== undefined) {
      const response = await responseOf(solveRequest.request, 300_000)
      solve =
        response === undefined
          ? { requestSeen: true, timedOut: true }
          : { ms: response.t - solveRequest.t, bytes: response.bytes, status: response.status }
    }
  }
  // 求解（或 aborted 的失败路径）之后仍会有 /api/struct/state 重读；等网络安静，下一趟才可比。
  await wait(3000)

  // 拦掉 /api/solve 会留下浏览器自己的资源加载错误（ERR_BLOCKED_BY_CLIENT），
  // 那是参考趟的预期噪声，不是页面缺陷；正常趟必须 0 错误。
  const unexpectedConsoleErrors = options.blockSolve
    ? consoleErrors.filter((text) => !text.includes('ERR_BLOCKED_BY_CLIENT'))
    : consoleErrors

  await context.close()
  return {
    treeReadyMs,
    canvasReadyMs,
    buildsDuringOpen,
    stateCalls,
    otherCalls,
    treeText,
    memberHeader,
    nodeHeader,
    solve,
    consoleErrors,
    unexpectedConsoleErrors,
  }
}

/* 第一趟：纯打开（拦掉 /api/solve，不改产品行为） */
note('\n── 第 1 趟：纯打开（/api/solve 被 route 拦截，仅用于对照）──')
metrics.pages.openOnly = await runPagePass({ blockSolve: true })
note(
  `树就绪 ${metrics.pages.openOnly.treeReadyMs} ms、画布可见 ${metrics.pages.openOnly.canvasReadyMs} ms、` +
    `打开期间 /api/state 请求 ${metrics.pages.openOnly.stateCalls.length} 次`,
)
metrics.loadavg.afterOpenOnly = loadavg().map((value) => value.toFixed(2))

/* 第二趟：正常流程（自动求解） */
note('\n── 第 2 趟：正常打开（含自动求解）──')
metrics.pages.withAutoSolve = await runPagePass({ blockSolve: false })
note(
  `树就绪 ${metrics.pages.withAutoSolve.treeReadyMs} ms、画布可见 ${metrics.pages.withAutoSolve.canvasReadyMs} ms、` +
    `打开期间 /api/state 请求 ${metrics.pages.withAutoSolve.stateCalls.length} 次、` +
    `自动求解 ${metrics.pages.withAutoSolve.solve === null ? '未观测到' : `${metrics.pages.withAutoSolve.solve.ms} ms`}`,
)
metrics.loadavg.end = loadavg().map((value) => value.toFixed(2))

metrics.builds = builds()
metrics.serverLines = serverLines
metrics.consoleErrors = [
  ...metrics.pages.openOnly.unexpectedConsoleErrors,
  ...metrics.pages.withAutoSolve.unexpectedConsoleErrors,
]

/* ─────────────────────────── 断言与汇总 ─────────────────────────── */

for (const [label, pass] of [
  ['纯打开', metrics.pages.openOnly],
  ['正常打开', metrics.pages.withAutoSolve],
]) {
  expect(
    typeof pass.memberHeader === 'string' && pass.memberHeader.includes('9800'),
    `${label}：左树「构件」组 9800`,
    String(pass.memberHeader),
  )
  expect(
    typeof pass.nodeHeader === 'string' && pass.nodeHeader.includes('2521'),
    `${label}：左树「节点」组 2521`,
    String(pass.nodeHeader),
  )
  expect(
    pass.stateCalls.length === 2,
    `${label}：/api/state 被宿主与视口各拉一次（共 2 次，串行）`,
    String(pass.stateCalls.length),
  )
  expect(
    pass.stateCalls.every((call) => call.bytes === 3_377_324),
    `${label}：/api/state 响应体保持 3,377,324 bytes（内容未变）`,
    pass.stateCalls.map((call) => String(call.bytes)).join(' / '),
  )
  expect(
    pass.buildsDuringOpen === 2,
    `${label}：打开期间服务端构建 2 次（宿主 + 视口各一次，串行）`,
    `${pass.buildsDuringOpen} 次`,
  )
  // 与 p65 基线（同机、1600×1000、DPR2）：树 51,623 ms、画布 92,233 ms。
  expect(pass.treeReadyMs < 51_623, `${label}：树就绪快于 p65 基线 51,623 ms`, `${pass.treeReadyMs} ms`)
  expect(pass.canvasReadyMs < 92_233, `${label}：画布可见快于 p65 基线 92,233 ms`, `${pass.canvasReadyMs} ms`)
}

expect(
  metrics.probes.warm.minMs < 2000,
  '单次 /api/state < 2 s（预热后取最快一次，目标）',
  `最快 ${metrics.probes.warm.minMs} ms、中位 ${metrics.probes.warm.medianMs} ms、` +
    `最慢 ${metrics.probes.warm.maxMs} ms（冷启动 ${metrics.probes.single.ms} ms）`,
)
expect(
  metrics.probes.single.bytes === 3_377_324,
  '/api/state 响应体 3,377,324 bytes（单次探针）',
  String(metrics.probes.single.bytes),
)
expect(metrics.consoleErrors.length === 0, '两趟页面控制台 0 错误', metrics.consoleErrors.slice(0, 3).join(' | '))

const failed = checks.filter((check) => !check.pass)
note('')
note(
  `汇总：单次 /api/state ${metrics.probes.single.ms} ms（${metrics.probes.single.bytes} B）；` +
    `并发去重 ${metrics.probes.concurrent.builds} 次构建；串行 ${metrics.probes.serial.builds} 次构建；` +
    `纯打开 树 ${metrics.pages.openOnly.treeReadyMs} ms / 画布 ${metrics.pages.openOnly.canvasReadyMs} ms；` +
    `正常 树 ${metrics.pages.withAutoSolve.treeReadyMs} ms / 画布 ${metrics.pages.withAutoSolve.canvasReadyMs} ms` +
    `（自动求解 ${metrics.pages.withAutoSolve.solve?.ms ?? '—'} ms）；` +
    `打开期间 /api/state 请求 ${JSON.stringify(metrics.pages.withAutoSolve.stateCalls)}。`,
)
note(`约束：${checks.length - failed.length}/${checks.length} 条断言通过；控制台错误 ${metrics.consoleErrors.length} 条`)
note(`loadavg：${JSON.stringify(metrics.loadavg)}`)

writeFileSync(resolve(SHOT, 'p69-open-perf-log.txt'), `${log.join('\n')}\n`)
writeFileSync(resolve(SHOT, 'p69-open-perf.json'), `${JSON.stringify({ metrics, checks }, null, 2)}\n`)

process.on('exit', () => {
  try {
    child.kill('SIGKILL')
  } catch {
    // 已经退出
  }
})

await browser.close()
child.kill('SIGTERM')
if (failed.length > 0) process.exitCode = 1
