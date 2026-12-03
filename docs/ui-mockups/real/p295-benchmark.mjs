/**
 * P295 真机基准：10 万曲线（覆盖层路径）前后对比。
 *
 * 用法（仓库根目录）：
 *   node docs/ui-mockups/real/p295-benchmark.mjs                # 标签 after（默认）
 *   P295_LABEL=baseline node docs/ui-mockups/real/p295-benchmark.mjs
 *   # 对照组（基线 checkout，只替换覆盖层源码；同一张基准页/同一份夹具）：
 *   git worktree add /tmp/p295-base d82fa6a3
 *   P295_LABEL=baseline P295_BASELINE_REPO=/tmp/p295-base node docs/ui-mockups/real/p295-benchmark.mjs
 *
 * 自起演示服务（端口 5298，隔离 /tmp/p295-bench-*，BIO_PROFILE=arch-scheme），
 * 打开 `/bench-curves.html`（**不是产品界面**）：
 *  - 场景 1：100 000 条 line/polyline（55% 直线 / 45% 六点多段线）；
 *  - 场景 2：5 000 条圆/弧/样条（采样缓存 + LOD 观测）。
 *
 * 页面用产品同一份 `createGeoViewportOverlay` + 真实 three WebGLRenderer，
 * 夹具由固定 PRNG 合成；测 rebuild / draw calls / frame CPU / FPS / raycast /
 * selection / camera / heap。无 WebGL 时页面返回 `skipped:no-webgl`，脚本
 * 如实记 SKIP（不写假数字）。
 *
 * 结果写：
 *  - `docs/ui-mockups/real/p295-bench-<label>.json`（机读，前后对比用）；
 *  - `docs/ui-mockups/real/p295-bench-<label>.txt`（人读摘要）。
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
  if (process.env.BIO_P295_PORT !== undefined) return Number(process.env.BIO_P295_PORT)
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
const LABEL = process.env.P295_LABEL ?? 'after'
const DATA_DIR = `/tmp/p295-bench-data-${LABEL}`
const WORKSPACE_DIR = `/tmp/p295-bench-workspace-${LABEL}`
const JSON_PATH = resolve(HERE, `p295-bench-${LABEL}.json`)
const LOG_PATH = resolve(HERE, `p295-bench-${LABEL}.txt`)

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
 *  - `/plugins/bio-plugin-cad3d/*` 来自 `P295_BASELINE_REPO` 指向的基线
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
  // 覆盖层（P348 起）会 import 视口内核；基线模式也要能解析这个裸模块名。
  const bioViewportDir = resolve(REPO, 'packages/bio-viewport/dist')
  const threeJsmDir = resolve(
    REPO,
    'examples/bio-demo-web/node_modules/three/examples/jsm',
  )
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
    } else if (pathname.startsWith('/vendor/bio-viewport/')) {
      const relative = decodeURIComponent(pathname.slice('/vendor/bio-viewport/'.length))
      if (!relative.includes('..')) filePath = join(bioViewportDir, relative)
    } else if (pathname.startsWith('/vendor/jsm/')) {
      // 内核 import `three/examples/jsm/controls/OrbitControls.js`，页面 importmap
      // 把它映射到 `/vendor/jsm/`；基线静态服务要照同一口径下发。
      const relative = decodeURIComponent(pathname.slice('/vendor/jsm/'.length))
      if (!relative.includes('..')) filePath = join(threeJsmDir, relative)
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
    timeout: Number(process.env.P295_BENCH_TIMEOUT_MS ?? 600000),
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
  typeof process.env.P295_BASELINE_REPO === 'string' && process.env.P295_BASELINE_REPO !== ''
    ? resolve(process.env.P295_BASELINE_REPO)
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
  scenarios.push(
    await runScenario(page, '10 万 line/polyline', 'count=100000&mix=line-polyline&label=line-polyline-100k'),
  )
  scenarios.push(
    await runScenario(page, '5 千圆/弧/样条', 'scenario=sampled&count=5000&label=sampled-5k'),
  )
  const payload = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    node: process.version,
    scenarios,
  }
  writeFileSync(JSON_PATH, `${JSON.stringify(payload, null, 2)}\n`)
  note(`\n结果 JSON：${JSON_PATH}`)

  note('\n| 场景 | 曲线 | 段 | rebuild | draw calls | frame CPU | FPS（帧数） | raycast | selection | camera Δgeom | heap Δ |')
  note('|---|---|---|---|---|---|---|---|---|---|---|')
  for (const entry of scenarios) {
    if (entry === null || entry.skipped !== null) {
      note(`| ${entry?.label ?? '—'} | SKIP（${entry?.skipped ?? 'unknown'}） | — | — | — | — | — | — | — | — | — |`)
      continue
    }
    const first = entry.results[0]
    if (first === undefined) {
      note(`| 场景失败 | — | — | — | — | — | — | — | — | — | — |`)
      note(`  页面错误：${entry.error ?? 'unknown'}`)
      continue
    }
    note(
      `| ${first.label} | ${formatInt(first.count)} | ${formatInt(first.totalSegments)} | ` +
        `${formatMs(first.rebuildMs)} | ${formatInt(first.drawCalls)} | ${formatMs(first.frameCpuMs)} | ` +
        `${first.fps === null ? '—' : first.fps.toFixed(1)}（${first.fpsFrames} 帧） | ${formatMs(first.pickMs)} | ` +
        `${formatMs(first.selectionMs)} | ${first.cameraGeometryDelta} | ${formatHeap(first.heapDeltaMB)} |`,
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
