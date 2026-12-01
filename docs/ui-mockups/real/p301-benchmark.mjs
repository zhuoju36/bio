/**
 * P301 交互基准：选择 / 取消 / 框选 / 删除（1000 / 10000 / 100000 曲线）。
 *
 * 与 P295 基准共用同一张 `/bench-curves.html` 与同一份确定性夹具；区别是页面
 * 带 `interaction=1`，除了 rebuild/draw call 还测产品里会感知到的交互：
 *
 *  - 选中 1 个对象 / 取消；
 *  - 全选 / 清空（框选全屏后 Esc 的量级）；
 *  - 屏幕局部 / 半屏 / 全屏框选（含把命中 id 写回会话）；
 *  - 删除 1 个对象（文档引用变化）→ 覆盖层稳定；再恢复。
 *
 * 计时是同步墙钟（产品也在同步路径上刷新覆盖层）；不测 GPU/FPS。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p301-benchmark.mjs                    # after（本分支）
 *   P301_LABEL=baseline P301_BASELINE_REPO=/tmp/p301-base \
 *     node docs/ui-mockups/real/p301-benchmark.mjs                  # 基线 a9874d3a
 *
 * 基线模式只替换 `/plugins/bio-plugin-cad3d/*` 的覆盖层源码，页面/夹具/浏览器
 * 参数完全相同；结果写 `p301-bench-<label>.json|txt`。
 */
import { spawn } from 'node:child_process'
import { createReadStream, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
/**
 * 端口：默认让系统给一个空闲端口。
 *
 * 固定端口会和并行跑的其它真机验收（p241/p257/p292 都用 5297）撞车，导致
 * 服务起不来、基准失败——这里先 bind 0 拿一个空闲端口再释放给演示服务。
 */
async function findFreePort() {
  if (process.env.BIO_P301_PORT !== undefined) return Number(process.env.BIO_P301_PORT)
  return await new Promise((resolvePort, reject) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const LABEL = process.env.P301_LABEL ?? 'after'
const DATA_DIR = `/tmp/p301-bench-data-${LABEL}`
const WORKSPACE_DIR = `/tmp/p301-bench-workspace-${LABEL}`
const JSON_PATH = resolve(HERE, `p301-bench-${LABEL}.json`)
const LOG_PATH = resolve(HERE, `p301-bench-${LABEL}.txt`)

const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}

/**
 * 基线模式：不装配产品服务，只静态服务基准页需要的三类文件。
 *
 *  - `/bench-curves.html|js` 来自**当前** worktree 的 public（同一张基准页）；
 *  - `/vendor/*` 来自当前 worktree 的 three 构建目录；
 *  - `/plugins/bio-plugin-cad3d/*` 来自 `P301_BASELINE_REPO` 指向的基线
 *    checkout 的 client 目录（`git worktree add /tmp/p295-base d82fa6a3`）。
 *
 * 这样前后对比用同一份夹具与同一张页面，改的只有被度量的覆盖层源码。
 */
function serveBaseline(repo) {
  const publicDir = resolve(REPO, 'examples/bio-demo-web/public')
  const threeBuildDir = resolve(
    REPO,
    'examples/bio-demo-web/node_modules/three/build',
  )
  const clientDir = resolve(repo, 'packages/bio-plugin-cad3d/client')
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
  }
  const server = createHttpServer((request, response) => {
    const pathname = (request.url ?? '/').split('?')[0] ?? '/'
    let filePath = null
    if (pathname === '/bench-curves.html' || pathname === '/') {
      filePath = join(publicDir, 'bench-curves.html')
    } else if (pathname === '/bench-curves.js') {
      filePath = join(publicDir, 'bench-curves.js')
    } else if (pathname.startsWith('/vendor/')) {
      // three r187 的 three.module.js 会相对 import `three.core.js`：整个 build
      // 目录一起映射（与演示服务的 `/vendor/*` 口径一致）。
      const relative = decodeURIComponent(pathname.slice('/vendor/'.length))
      if (!relative.includes('..')) filePath = join(threeBuildDir, relative)
    } else if (pathname.startsWith('/plugins/bio-plugin-cad3d/')) {
      const relative = decodeURIComponent(pathname.slice('/plugins/bio-plugin-cad3d/'.length))
      if (!relative.includes('..')) filePath = join(clientDir, relative)
    }
    if (filePath === null) {
      response.writeHead(404).end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': mime[extname(filePath)] ?? 'application/javascript; charset=utf-8',
      'cache-control': 'no-store',
    })
    createReadStream(filePath).pipe(response)
  })
  return new Promise((resolveServer, reject) => {
    server.on('error', reject)
    server.listen(PORT, '127.0.0.1', () => resolveServer(server))
  })
}

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

async function waitForServer(server, timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    if (server.child.exitCode !== null) {
      throw new Error(`演示服务退出（${server.child.exitCode}）：\n${server.lines.join('')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务启动超时：\n${server.lines.join('')}`)
}

function formatInt(value) {
  const number = Number.isFinite(value) ? Math.round(value) : 0
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

function formatMs(value) {
  if (!Number.isFinite(value)) return '—'
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(2)} ms`
}

function formatHeap(value) {
  return Number.isFinite(value) ? `${value.toFixed(1)} MB` : '—'
}

/**
 * 跑一个场景。`query` 会拼到 `/bench-curves.html?` 后面。
 *
 * @returns {Promise<object|null>} 页面 `__benchCurves` 的完整结果
 */
async function runScenario(page, label, query) {
  note(`\n=== ${label} ===`)
  const pageErrors = []
  const onPageError = (error) => pageErrors.push(String(error))
  const onConsole = (message) => {
    if (message.type() === 'error') pageErrors.push(message.text())
  }
  page.on('pageerror', onPageError)
  page.on('console', onConsole)
  const url = `${BASE}bench-curves.html?autorun=1&${query}`
  note(`打开 ${url}`)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__benchCurves?.done === true, null, {
    timeout: Number(process.env.P301_BENCH_TIMEOUT_MS ?? 600000),
    polling: 500,
  })
  const result = await page.evaluate(() => window.__benchCurves)
  page.off('pageerror', onPageError)
  page.off('console', onConsole)
  if (result.error !== null) note(`页面错误：${result.error}`)
  if (result.skipped !== null) note(`SKIP：${result.skipped}`)
  if (pageErrors.length > 0) {
    note(`页面 console/pageerror：${pageErrors.length} 条`)
    for (const line of pageErrors.slice(0, 5)) note(`  ${line}`)
  }
  return result
}

const PORT = await findFreePort()
const BASE = `http://127.0.0.1:${PORT}/`

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
const BASELINE_REPO =
  typeof process.env.P301_BASELINE_REPO === 'string' && process.env.P301_BASELINE_REPO !== ''
    ? resolve(process.env.P301_BASELINE_REPO)
    : null
let server = null
let staticServer = null
let browser = null
try {
  if (BASELINE_REPO !== null) {
    note(`基线模式：覆盖层源码来自 ${BASELINE_REPO}`)
    staticServer = await serveBaseline(BASELINE_REPO)
    await waitForServer({ child: { exitCode: null }, lines: [] })
  } else {
    server = startServer()
    await waitForServer(server)
  }

  browser = await chromium.launch({
    executablePath: CHROME,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--disable-gpu-sandbox',
      '--no-sandbox',
      '--js-flags=--expose-gc',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const scenarios = []
  for (const count of [1000, 10000, 100000]) {
    scenarios.push(
      await runScenario(
        page,
        `${formatInt(count)} 条曲线交互`,
        `count=${count}&mix=line-polyline&interaction=1&quick=1&label=interaction-${count}`,
      ),
    )
  }
  const payload = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    node: process.version,
    scenarios,
  }
  writeFileSync(JSON_PATH, `${JSON.stringify(payload, null, 2)}\n`)
  note(`\n结果 JSON：${JSON_PATH}`)

  note('\n| 曲线 | 段 | rebuild | selectOne | clearOne | selectAll | clearAll | detect小 | 框选小 | detect半 | 框选半 | detect全 | 框选全 | deleteOne | restoreOne | fullRebuild |')
  note('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const entry of scenarios) {
    if (entry === null || entry.skipped !== null) {
      note(`| ${entry?.label ?? '—'} | SKIP（${entry?.skipped ?? 'unknown'}） | — | — | — | — | — | — | — | — | — | — | — | — | — | — |`)
      continue
    }
    const first = entry.results[0]
    if (first === undefined) {
      note(`| 场景失败 | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |`)
      note(`  页面错误：${entry.error ?? 'unknown'}`)
      continue
    }
    const ix = first.interactions ?? {}
    note(
      `| ${formatInt(first.count)} | ${formatInt(first.totalSegments)} | ${formatMs(first.rebuildMs)} | ` +
        `${formatMs(ix.selectOne)} | ${formatMs(ix.clearOne)} | ${formatMs(ix.selectAll)} | ${formatMs(ix.clearAll)} | ` +
        `${formatMs(ix.boxDetectSmall)} | ${formatMs(ix.boxSmall)} | ${formatMs(ix.boxDetectHalf)} | ${formatMs(ix.boxHalf)} | ` +
        `${formatMs(ix.boxDetectFull)} | ${formatMs(ix.boxFull)} | ` +
        `${formatMs(ix.deleteOne)} | ${formatMs(ix.restoreOne)} | ${first.batchInfo?.fullRebuildCount ?? '—'} |`,
    )
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  note(`日志：${LOG_PATH}`)
} catch (error) {
  note(`\n基准失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(300)
    if (server.child.exitCode === null) server.child.kill('SIGKILL')
  }
  if (staticServer !== null) {
    await new Promise((resolveClose) => staticServer.close(resolveClose))
  }
}
