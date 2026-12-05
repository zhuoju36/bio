/**
 * CAD3D P4 真机基准：曲面/网格合批 + LOD（独立端口 5295）。
 *
 * 用法（仓库根目录）：
 *   node docs/ui-mockups/real/p4-surface-benchmark.mjs
 *
 * 自起演示服务（端口 BIO_P4_PORT ?? 5295，隔离 /tmp/p4-surface-bench-*），
 * 打开 `/bench-surfaces.html`（基准页，不是产品界面）：
 *  - 场景 A：6,700 对象 / 900 个 extrusion 曲面（对齐 1.73 GiB 文档规模）；
 *  - 场景 B：1,270 条曲线 / 0 曲面（对齐 206 MiB 文档：合批不应改变 draw call）。
 * 同一张页面、同一份确定性夹具，分别跑「逐对象基线（surfaceBatch:false）」与
 * 「合批 + LOD（本分支默认）」，记录 draw calls（three info + WebGL 钩子）、
 * FPS（idle / drag / 连续编辑）、>50ms 长任务、拾取/选择延迟、像素差异。
 *
 * 曲面网格由桩 `surfaceSession` 提供（与内核 tessellate 同形态）。本环境的
 * 3dm sidecar 只导出曲线，不重建 extrusions，所以这里用同规模 extrusion
 * 棱柱夹具度量**覆盖层渲染路径**；曲线是文档层真实形态。
 *
 * 结果写：
 *  - docs/ui-mockups/real/p4-surface-bench-<scenario>.json（机读）；
 *  - docs/ui-mockups/real/p4-surface-verify-log.txt（人读摘要）；
 *  - docs/ui-mockups/real/p4-surfaces-<scenario>-<mode>.png（截图，gitignore）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P4_PORT ?? 5295)
const SIDECAR = resolve(REPO, 'tools/3dm-sidecar/build/cmake/3dm-sidecar')
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = process.env.BIO_P4_DATA_DIR ?? '/tmp/p4-surface-bench-data'
const WORKSPACE_DIR = process.env.BIO_P4_WORKSPACE_DIR ?? '/tmp/p4-surface-bench-workspace'
const LOG_PATH = resolve(HERE, 'p4-surface-verify-log.txt')
const DURATION_MS = Number(process.env.BIO_P4_DURATION ?? 1200)

const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}

function formatInt(value) {
  const number = Number.isFinite(value) ? Math.round(value) : 0
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
}

function formatMs(value) {
  if (!Number.isFinite(value)) return '—'
  return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(2)} ms`
}

function formatFps(value) {
  return Number.isFinite(value) ? value.toFixed(1) : '—'
}

function formatRatio(value) {
  if (!Number.isFinite(value)) return '—'
  return `${(value * 100).toFixed(3)}%`
}

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'modeling',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_3DM_NATIVE_BIN: process.env.BIO_3DM_NATIVE_BIN ?? SIDECAR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

async function waitForServer(server, timeoutMs = 180000) {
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
    await wait(250)
  }
  throw new Error(`演示服务启动超时：\n${server.lines.join('')}`)
}

function writeScreenshot(result, scenarioLabel, mode) {
  if (typeof result.screenshot !== 'string' || !result.screenshot.startsWith('data:image/png;base64,')) {
    return null
  }
  const file = resolve(HERE, `p4-surfaces-${scenarioLabel}-${mode}.png`)
  writeFileSync(file, Buffer.from(result.screenshot.split(',')[1], 'base64'))
  return file
}

async function runScenario(page, scenario) {
  const label = scenario.label
  note(`\n=== ${scenario.title} ===`)
  const pageErrors = []
  const onPageError = (error) => pageErrors.push(String(error))
  const onConsole = (message) => {
    if (message.type() === 'error') pageErrors.push(message.text())
  }
  page.on('pageerror', onPageError)
  page.on('console', onConsole)
  note(`导入真实 3dm：${scenario.file}`)
  const importStarted = performance.now()
  const imported = await fetch(`${BASE}api/geo/import-3dm-path`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: scenario.file }),
  })
  const importPayload = await imported.json()
  const importMs = performance.now() - importStarted
  if (imported.ok !== true || importPayload.ok !== true) {
    note(`导入失败：HTTP ${imported.status} ${JSON.stringify(importPayload).slice(0, 300)}`)
    page.off('pageerror', onPageError)
    page.off('console', onConsole)
    return { label, title: scenario.title, skipped: `import-${imported.status}`, error: importPayload }
  }
  const objects = Array.isArray(importPayload.document?.objects)
    ? importPayload.document.objects
    : []
  const kinds = {}
  for (const object of objects) kinds[object.kind] = (kinds[object.kind] ?? 0) + 1
  note(
    `导入完成：${formatInt(objects.length)} 对象（${Object.entries(kinds)
      .map(([kind, count]) => `${kind} ${count}`)
      .join('，')}）；${formatMs(importMs)}`,
  )
  const query = `realdoc=1&duration=${DURATION_MS}&label=${encodeURIComponent(label)}`
  const url = `${BASE}bench-surfaces.html?${query}`
  note(`打开 ${url}`)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__benchSurfaces?.done === true, null, {
    timeout: Number(process.env.BIO_P4_TIMEOUT_MS ?? 900000),
    polling: 1000,
  })
  const payload = await page.evaluate(() => window.__benchSurfaces)
  page.off('pageerror', onPageError)
  page.off('console', onConsole)
  if (payload.error !== null) note(`页面错误：${payload.error}`)
  if (payload.skipped !== null) note(`SKIP：${payload.skipped}`)
  if (pageErrors.length > 0) {
    note(`页面 console/pageerror：${pageErrors.length} 条`)
    for (const line of pageErrors.slice(0, 5)) note(`  ${line}`)
  }
  if (payload.results === null) {
    return { label, title: scenario.title, skipped: payload.skipped, error: payload.error }
  }
  const results = payload.results
  results.importMs = importMs
  results.importedKinds = kinds
  results.documentObjects = objects.length
  const legacyShot = writeScreenshot(results.legacy, label, 'legacy')
  const batchedShot = writeScreenshot(results.batched, label, 'batched')
  delete results.legacy.screenshot
  delete results.batched.screenshot
  const legacyCloseShot = writeScreenshot(
    { screenshot: results.legacy.closeScreenshot },
    label,
    'legacy-close',
  )
  const batchedCloseShot = writeScreenshot(
    { screenshot: results.batched.closeScreenshot },
    label,
    'batched-close',
  )
  delete results.legacy.closeScreenshot
  delete results.batched.closeScreenshot
  const lodShot = writeScreenshot(
    { screenshot: results.batched.lod?.screenshot },
    label,
    'batched-lod',
  )
  if (results.batched.lod !== undefined && results.batched.lod !== null) {
    delete results.batched.lod.screenshot
  }
  const jsonPath = resolve(HERE, `p4-surface-bench-${label}.json`)
  writeFileSync(
    jsonPath,
    `${JSON.stringify({ label, title: scenario.title, file: scenario.file, generatedAt: new Date().toISOString(), ...results }, null, 2)}\n`,
  )
  note(`结果 JSON：${jsonPath}`)
  if (legacyShot !== null) note(`截图：${legacyShot}`)
  if (batchedShot !== null) note(`截图：${batchedShot}`)
  if (legacyCloseShot !== null) note(`近景截图：${legacyCloseShot}`)
  if (batchedCloseShot !== null) note(`近景截图：${batchedCloseShot}`)
  if (lodShot !== null) note(`LOD 截图：${lodShot}`)
  if (results.realInfo !== null && results.realInfo !== undefined) {
    note(
      `内核 tessellate：${formatInt(results.realInfo.meshes)}/${formatInt(results.realInfo.surfaces)} 网格，` +
        `${formatMs(results.realInfo.tessellateMs)}`,
    )
  }
  return { label, title: scenario.title, results, jsonPath, legacyShot, batchedShot }
}

const scenarios = [
  {
    label: '1g-6700',
    title: '1.73 GiB 真实文档：6,700 对象（900 个 extrusion 曲面）',
    file: '/home/zhuoju36/software-automation/bio-workspaces/230927-951-AJN-SD-3D-ENV.3dm',
  },
  {
    label: '206m',
    title: '206 MiB 真实文档（332 个 extrusion 曲面）',
    file: '/home/zhuoju36/software-automation/bio-workspaces/221125_Export 3D Model.3dm',
  },
]

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

let server = null
let browser = null
const summary = []
try {
  // 端口必须干净：否则 startServer 会因 EADDRINUSE 退出，而 waitForServer 可能
  // 命中上一次残留的服务，度量就落到旧进程上（实测踩过）。
  let occupied = false
  try {
    const probe = await fetch(BASE)
    occupied = probe.ok || probe.status > 0
  } catch {
    occupied = false
  }
  if (occupied) throw new Error(`端口 ${PORT} 已被占用；请先停掉监听该端口的进程。`)
  server = startServer()
  await waitForServer(server)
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
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  for (const scenario of scenarios) {
    const entry = await runScenario(page, scenario)
    summary.push(entry)
  }

  note('\n## 前后对比（同一页面 / 同一夹具 / 1024×768）\n')
  note(
    '| 场景 | 模式 | 曲面/网格 | rebuild | draw calls idle | draw calls drag | draw calls edit | FPS idle | FPS drag | FPS edit | 编辑同步 p95 | >50ms 长任务 | 拾取 p50 | 选择 p95 |',
  )
  note('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  const rows = summary
  for (const entry of rows) {
    if (entry.skipped !== undefined && entry.results === undefined) {
      note(`| ${entry.title} | SKIP（${entry.skipped ?? entry.error ?? 'unknown'}） | — | — | — | — | — | — | — | — | — | — | — | — |`)
      continue
    }
    for (const mode of ['legacy', 'batched']) {
      const result = entry.results[mode]
      const info = result.surfaceInfo
      const surfaceText = info.active
        ? `${formatInt(info.records)} 对象 → ${formatInt(info.drawObjects)} draw 对象`
        : '未合批（阈值/禁用）'
      const longTasks =
        result.idle.longTasks.count + result.drag.longTasks.count + result.edit.longTasks.count
      note(
        `| ${entry.label} | ${mode === 'legacy' ? '逐对象（基线）' : '合批 + LOD'} | ${surfaceText} | ` +
          `${formatMs(result.rebuildMs)} | ${result.idle.drawCalls.avg.toFixed(1)} | ` +
          `${result.drag.drawCalls.avg.toFixed(1)} | ${result.edit.drawCalls.avg.toFixed(1)} | ` +
          `${formatFps(result.idle.fps)} | ${formatFps(result.drag.fps)} | ${formatFps(result.edit.fps)} | ` +
          `${formatMs(result.edit.syncMs.p95)} | ${longTasks} | ${formatMs(result.pickMs.p50)} | ` +
          `${formatMs(result.selectionMs.p95)} |`,
      )
    }
  }

  note('\n## 像素对比（legacy vs batched；LOD 锁定 full，只比合批本身）\n')
  note('| 场景 | 视图 | 分辨率 | 不同像素 | 比例 | 平均通道差 | 最大通道差 |')
  note('|---|---|---|---|---|---|---|')
  for (const entry of summary) {
    if (entry.results === undefined) continue
    for (const [view, diff] of [
      ['全图取景', entry.results.pixelDiff],
      ['近景细节', entry.results.pixelDiffClose],
    ]) {
      if (diff === undefined || diff.available !== true) {
        note(`| ${entry.label} | ${view} | — | — | — | — | — |`)
        continue
      }
      note(
        `| ${entry.label} | ${view} | ${diff.width}×${diff.height} | ${formatInt(diff.differingPixels)} | ` +
          `${formatRatio(diff.differingRatio)} | ${diff.meanAbsDiff.toFixed(3)} | ${diff.maxChannelDiff} |`,
      )
    }
  }

  note('\n## LOD（相机拉远到 ~8× 距离）\n')
  for (const entry of summary) {
    if (entry.results === undefined) continue
    const lod = entry.results.batched.lod
    if (lod === null) {
      note(`- ${entry.label}：无 LOD API（未合批）。`)
      continue
    }
    note(
      `- ${entry.label}：draw calls ${lod.nearDrawCalls} → **${lod.drawCalls}**，` +
        `LOD 代理 ${formatInt(lod.surfaceInfo.lodProxy)} / ${formatInt(lod.surfaceInfo.records)}，` +
        `边界线对象 ${formatInt(lod.surfaceInfo.edgeObjects)}。`,
    )
  }

  const allPass =
    summary.every((entry) => entry.results !== undefined) &&
    summary.some((entry) => entry.results?.batched.surfaceInfo.active === true)
  note(`\n结论：${allPass ? '两场景均完成真实浏览器测量' : '存在 SKIP/失败，见上表'}。`)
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
}
