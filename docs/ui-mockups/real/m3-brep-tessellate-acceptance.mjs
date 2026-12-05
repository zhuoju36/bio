/**
 * M3 真机验收：B-Rep 三角化 LOD / 磁盘缓存 / bbox 合批。
 *
 * 用法（仓库根目录；先 `pnpm run build`，确保 bio-geom/dist 是最新的）：
 *   node docs/ui-mockups/real/m3-brep-tessellate-acceptance.mjs
 *
 * 环境变量：
 *   M3_3DM        206 MiB 3dm 路径（缺省 bio-workspaces/221125_Export 3D Model.3dm）
 *   M3_PORT       服务端口（缺省 5899）
 *   M3_SKIP_BBOX  1 = 跳过 30,552 bbox 场景（开发机上 before/after 很慢时用）
 *
 * 流程：
 *  1. 起 demo 服务（modeling profile，BIO_3DM_MAX_BREPS=200，临时 BIO_DATA_DIR），
 *     按路径导入 206 MiB 3dm；浏览器打开页面并 zoomExtents。
 *  2. 冷启动：首屏时间、coarse 完成时间、fine 后台完成时间与三角数。
 *  3. 暖缓存：同一服务下 page.reload；再重启服务进程（磁盘缓存）各测一次。
 *  4. 30,552 bbox 场景：写一份 brep-only 合成文档（30,552 个空 Brep + bounds），
 *     `/api/geo/open` 后进页面；测 draw calls/单帧/FPS，切换 bbox 合批前后各测。
 *  5. 0 pageerror；截图写 m3-*.png；日志写 m3-brep-tessellate-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { emptyArchDocument } from '../../../packages/bio-geo/src/index.ts'
import { emptyBrep } from '../../../packages/bio-geom/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const LOG_PATH = resolve(HERE, 'm3-brep-tessellate-verify-log.txt')
const THREE_DM =
  process.env['M3_3DM'] ?? join(REPO, '../bio-workspaces/221125_Export 3D Model.3dm')
const PORT = Number(process.env['M3_PORT'] ?? 5899)
const BASE = `http://127.0.0.1:${PORT}`
const SKIP_BBOX = process.env['M3_SKIP_BBOX'] === '1'
const GEOM_SIDECAR = process.env['GEOM_SIDECAR_BIN'] ?? resolve(REPO, '../geom-rs/target/release/geom-sidecar')
const CHROME_BIN =
  process.env['BIO_CHROME'] ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

const workDir = mkdtempSync(join(tmpdir(), 'bio-m3-brep-'))
const DATA_DIR = join(workDir, 'data')
mkdirSync(DATA_DIR, { recursive: true })

const log = []
const checks = []
function note(line) {
  log.push(line)
  console.log(line)
}
function expect(condition, label, detail = '') {
  const pass = condition === true
  checks.push({ label, pass })
  note(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return pass
}

let server = null
function startServer() {
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: join(REPO, 'examples/bio-demo-web'),
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'modeling',
      BIO_DATA_DIR: DATA_DIR,
      BIO_3DM_MAX_BREPS: '200',
      GEOM_SIDECAR_BIN: GEOM_SIDECAR,
      BIO_BREP_MESH_CACHE_BYTES: String(2 * 1024 * 1024 * 1024),
      NODE_OPTIONS: '--max-old-space-size=8192',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim() === '') continue
      if (line.includes('已启动') || line.includes('error') || line.includes('Error')) {
        console.log(`[server] ${line}`)
      }
    }
  })
  child.stderr.on('data', (chunk) => {
    const text = String(chunk)
    if (/error|Error|warn/.test(text)) console.log(`[server:err] ${text.trim().slice(0, 400)}`)
  })
  return child
}

async function waitServer(timeoutMs = 60_000) {
  const started = Date.now()
  for (;;) {
    try {
      const response = await fetch(`${BASE}/api/geo/state`, { method: 'GET' })
      if (response.ok) return true
    } catch {
      // 还没起来。
    }
    if (Date.now() - started > timeoutMs) throw new Error('demo 服务启动超时')
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 300))
  }
}

async function stopServer() {
  if (server === null) return
  const child = server
  server = null
  child.kill('SIGTERM')
  await new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolvePromise(undefined)
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolvePromise(undefined)
    })
  })
}

function nowIso() {
  return new Date().toISOString()
}

/* ── 合成 30,552 bbox 文档 ─────────────────────────────────────────── */

function syntheticBrepDocument(brepCount, curveCount = 0) {
  const document = emptyArchDocument()
  const objects = []
  const side = Math.ceil(Math.sqrt(brepCount))
  for (let index = 0; index < brepCount; index += 1) {
    const x = (index % side) * 2
    const y = Math.floor(index / side) * 2
    const z = (index % 7) * 2
    objects.push({
      kind: 'brep',
      id: `sf-${index + 1}`,
      layerId: 'ly-1',
      brep: emptyBrep(1e-6),
      bounds: { min: [x, y, z], max: [x + 1, y + 1, z + 1] },
      topologyComplete: true,
    })
  }
  for (let index = 0; index < curveCount; index += 1) {
    const x = (index % side) * 2
    const y = Math.floor(index / side) * 2
    objects.push({
      kind: 'nurbs-curve',
      id: `cv-${index + 1}`,
      layerId: 'ly-1',
      degree: 1,
      controlPoints: [[x, y, 0], [x + 1, y + 1, 0]],
      knots: [0, 1],
      multiplicities: [2, 2],
      periodic: false,
      primitive: { kind: 'line', start: [x, y, 0], end: [x + 1, y + 1, 0] },
    })
  }
  return { ...document, objects }
}

/* ── 页面辅助 ──────────────────────────────────────────────────────── */

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  /** 未捕获 JS 异常（验收要求 0）。 */
  const errors = []
  /** 控制台 error（可选能力 503 等；只记录，不冒充 pageerror）。 */
  const consoleErrors = []
  page.on('pageerror', (error) => errors.push(String(error?.message ?? error)))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const url = message.location?.()?.url ?? ''
    consoleErrors.push(`${message.text()}${url === '' ? '' : ` @ ${url}`}`)
  })
  await page.addInitScript(() => {
    window.__m3 = { start: performance.now(), marks: {} }
  })
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  return { page, errors, consoleErrors }
}

function waitDoc(page, timeoutMs = 300_000) {
  return page.waitForFunction(
    () => {
      const doc = globalThis.__cad3dGeo?.state?.().document
      return doc !== null && doc !== undefined && Array.isArray(doc.objects) && doc.objects.length > 0
    },
    undefined,
    { timeout: timeoutMs, polling: 250 },
  )
}

async function fitView(page) {
  await page.evaluate(() => {
    globalThis.__cad3dGeo?.zoomExtents?.()
  })
  await page.evaluate(
    () => new Promise((resolvePromise) => requestAnimationFrame(() => resolvePromise(undefined))),
  )
}

/** 选中第一个 Brep：强制它走细档（默认全模型视图下可能没有对象到 220 px）。 */
async function selectFirstBrep(page) {
  return page.evaluate(() => {
    const hook = globalThis.__cad3dGeo
    const doc = hook?.state?.().document
    const brep = (doc?.objects ?? []).find((object) => object?.kind === 'brep')
    if (brep === undefined) return null
    hook.select?.(brep.id)
    hook.brepTessellationPass?.()
    return brep.id
  })
}

async function tessellationState(page) {
  return page.evaluate(() => {
    const state = globalThis.__cad3dGeo?.brepTessellationState?.()
    return state ?? null
  })
}

/**
 * 轮询直到粗档完成（成功 + 失败）达到目标；只等粗档，不等后台细档。
 * 返回完成时刻（页面 performance.now）与状态。
 */
async function waitForCoarse(page, target, timeoutMs = 600_000) {
  const started = Date.now()
  let snapshot = null
  for (;;) {
    snapshot = await tessellationState(page)
    const completed =
      snapshot === null ? 0 : (snapshot.coarseCompleted ?? 0) + (snapshot.coarseFailed ?? 0)
    if (snapshot !== null && completed >= target) {
      return { state: snapshot, at: await page.evaluate(() => performance.now()), idle: true }
    }
    if (Date.now() - started > timeoutMs) {
      return { state: snapshot, at: await page.evaluate(() => performance.now()), idle: false }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
  }
}

/** 轮询直到调度器空闲且稳定 `settleMs`；返回最后状态与时间点。 */
async function waitTessellationSettled(page, options = {}) {
  const minCoarse = options.minCoarse ?? 0
  const timeoutMs = options.timeoutMs ?? 900_000
  const settleMs = options.settleMs ?? 2500
  const started = Date.now()
  let lastIdleAt = null
  let snapshot = null
  for (;;) {
    snapshot = await tessellationState(page)
    const idle =
      snapshot !== null &&
      snapshot.queued === 0 &&
      snapshot.running === 0 &&
      snapshot.coarseCompleted >= minCoarse
    if (idle) {
      if (lastIdleAt === null) lastIdleAt = Date.now()
      if (Date.now() - lastIdleAt >= settleMs) {
        return { state: snapshot, elapsedMs: Date.now() - started, idle: true }
      }
    } else {
      lastIdleAt = null
    }
    if (Date.now() - started > timeoutMs) {
      return { state: snapshot, elapsedMs: Date.now() - started, idle: false }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
  }
}

/** 同步渲染 N 帧并计时（`renderOnce`）；超时返回 timedOut=null info。 */
async function measureRender(page, samples = 3, timeoutMs = 60_000) {
  const evaluate = page.evaluate(
    async ({ samples: count }) => {
      const timings = []
      let info = null
      for (let index = 0; index < count; index += 1) {
        const started = performance.now()
        info = globalThis.__cad3dGeo?.renderOnce?.() ?? null
        timings.push(performance.now() - started)
      }
      const sorted = [...timings].sort((left, right) => left - right)
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0
      return { samples: timings.length, medianMs: median, fps: 1000 / Math.max(0.001, median), info }
    },
    { samples },
  )
  let timer = null
  const timeout = new Promise((resolvePromise) => {
    timer = setTimeout(() => resolvePromise(null), timeoutMs)
  })
  const result = await Promise.race([evaluate, timeout])
  if (timer !== null) clearTimeout(timer)
  if (result === null) return { samples: 0, medianMs: Infinity, fps: 0, info: null, timedOut: true }
  return { ...result, timedOut: false }
}

async function measureFrames(page, frames = 30, timeoutMs = 60_000) {
  return page.evaluate(
    async ({ frames: count, timeoutMs: budget }) => {
      const samples = []
      let cancelled = false
      const timer = setTimeout(() => {
        cancelled = true
      }, budget)
      let last = performance.now()
      let index = 0
      while (index < count && cancelled !== true) {
        await new Promise((resolvePromise) => requestAnimationFrame(resolvePromise))
        const now = performance.now()
        samples.push(now - last)
        last = now
        index += 1
      }
      clearTimeout(timer)
      if (samples.length === 0) return null
      const sorted = [...samples].sort((left, right) => left - right)
      const pick = (ratio) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))]
      return {
        samples: samples.length,
        medianMs: pick(0.5),
        p95Ms: pick(0.95),
        fps: 1000 / Math.max(0.001, pick(0.5)),
        timedOut: cancelled,
      }
    },
    { frames, timeoutMs },
  )
}

async function renderInfo(page) {
  return page.evaluate(() => globalThis.__cad3dGeo?.renderInfo?.() ?? null)
}

async function cacheStats() {
  const response = await fetch(`${BASE}/api/geo/brep/tessellate/cache`)
  const body = await response.json()
  return body?.cache ?? null
}

/* ── M3 主流程 ─────────────────────────────────────────────────────── */

let browser = null
try {
  note(`# M3 真机验收 ${nowIso()}`)
  note(`3dm: ${THREE_DM}`)
  note(`临时数据目录: ${DATA_DIR}`)
  note(`geom-sidecar: ${GEOM_SIDECAR}`)
  note('')

  /* 0) 导入 206 MiB（200 Brep 预算，中性拓扑，不调 OCCT）。 */
  server = startServer()
  await waitServer()
  note('── ① 冷启动：206 MiB / 200 Brep ──')
  const importStarted = Date.now()
  const importResponse = await fetch(`${BASE}/api/geo/import-3dm-path`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: THREE_DM }),
  })
  const importBody = await importResponse.json()
  const importMs = Date.now() - importStarted
  const importedStats = importBody?.imported?.stats ?? importBody?.stats ?? null
  note(
    `导入 HTTP ${importResponse.status}，${importMs} ms；` +
      `对象 ${importBody?.document?.objects?.length ?? '？'}，` +
      `brepsImported ${importedStats?.brepsImported ?? '？'}`,
  )
  expect(importResponse.status === 200, '206 MiB 3dm 导入成功', `${importMs} ms`)
  // 导入只改内存文档；跨进程暖启动需要先落盘（`/api/geo/save`）。
  const saveResponse = await fetch(`${BASE}/api/geo/save`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  note(`持久化文档 /api/geo/save → HTTP ${saveResponse.status}`)
  expect(saveResponse.status === 200, '导入后文档持久化成功（跨进程暖启动前提）')
  const brepCount = (importBody?.document?.objects ?? []).filter(
    (object) => object?.kind === 'brep',
  ).length
  note(`文档内 Brep 对象：${brepCount}`)
  expect(brepCount > 0, '文档包含中性 B-Rep 占位', String(brepCount))

  browser = await chromium.launch({
    executablePath: CHROME_BIN,
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  })
  const cold = await openPage(browser)
  await waitDoc(cold.page)
  await fitView(cold.page)
  const firstScreenAt = await cold.page.evaluate(
    () => new Promise((resolvePromise) => requestAnimationFrame(() => resolvePromise(performance.now()))),
  )
  const startAt = await cold.page.evaluate(() => window.__m3.start)
  const firstScreenMs = firstScreenAt - startAt
  note(`首屏（文档就绪 + 一帧）：${(firstScreenMs / 1000).toFixed(2)} s`)
  const selectedId = await selectFirstBrep(cold.page)
  note(`选中 Brep 触发细档：${selectedId ?? '（无）'}`)
  expect(firstScreenMs < 120_000, '首屏 < 120 s', `${(firstScreenMs / 1000).toFixed(2)} s`)

  const coldCoarse = await waitForCoarse(cold.page, brepCount, 600_000)
  const coarseMs = coldCoarse.at - startAt
  note(
    `粗档：coarseCompleted=${coldCoarse.state?.coarseCompleted}，` +
      `coarseFailed=${coldCoarse.state?.coarseFailed}，从页面开始 ${(coarseMs / 1000).toFixed(2)} s`,
  )
  note(
    `冷启动请求耗时：服务端自报 ${(coldCoarse.state?.serverMs ?? 0) / 1000} s，` +
      `客户端往返 ${(coldCoarse.state?.clientMs ?? 0) / 1000} s，` +
      `请求 ${coldCoarse.state?.requestCount ?? 0} 次`,
  )
  const coldClientStats = await cold.page.evaluate(
    () => globalThis.__cad3dGeo?.brepMeshUpdateStats?.() ?? null,
  )
  note(`冷启动客户端网格处理：${JSON.stringify(coldClientStats)}`)
  // 粗档完成后再等后台细档稳定（这是"fine 后台完成"的实测口径）。
  const coldFine = await waitTessellationSettled(cold.page, {
    minCoarse: 0,
    timeoutMs: 900_000,
    settleMs: 4000,
  })
  const coldState = coldFine.state ?? coldCoarse.state ?? {}
  const coldFineAt = await cold.page.evaluate(() => performance.now())
  note(
    `细档后台：fineCompleted=${coldState.fineCompleted}，fineFailed=${coldState.fineFailed}，` +
      `全部空闲于 ${((coldFineAt - startAt) / 1000).toFixed(2)} s；` +
      `coarseDone=${coldState.coarseDone}，fineDone=${coldState.fineDone}，三角 ${coldState.triangles}`,
  )
  expect(coldCoarse.idle === true, '冷启动粗档在预算内完成')
  expect(
    (coldState.coarseCompleted ?? 0) + (coldState.coarseFailed ?? 0) >= brepCount,
    '粗档 200 Brep 全部完成（成功或可读失败）',
    `coarseCompleted=${coldState.coarseCompleted}/${brepCount}`,
  )
  expect(
    (coldState.fineCompleted ?? 0) > 0,
    '后台细档完成至少 1 个',
    `${coldState.fineCompleted ?? 0} 个`,
  )
  const coldCache = await cacheStats()
  note(`冷启动缓存：${JSON.stringify(coldCache)}`)
  await cold.page.screenshot({ path: resolve(HERE, 'm3-brep-cold.png') })

  /* 1) 暖缓存：同一服务进程内 page.reload（内存 + 磁盘命中）。 */
  note('')
  note('── ② 暖缓存：同一服务下页面重载 ──')
  await cold.page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 })
  await waitDoc(cold.page)
  await fitView(cold.page)
  await selectFirstBrep(cold.page)
  const warmReloadAt = await cold.page.evaluate(
    () => new Promise((resolvePromise) => requestAnimationFrame(() => resolvePromise(performance.now()))),
  )
  const warmReloadStart = await cold.page.evaluate(() => window.__m3.start)
  const warmReloadFirstScreenMs = warmReloadAt - warmReloadStart
  const warmSettled = await waitTessellationSettled(cold.page, {
    minCoarse: brepCount,
    timeoutMs: 300_000,
    settleMs: 2000,
  })
  const warmState = warmSettled.state ?? {}
  const warmAt = await cold.page.evaluate(() => performance.now())
  const warmAllMs = warmAt - warmReloadStart
  note(
    `暖缓存请求耗时：服务端 ${((warmState.serverMs ?? 0) / 1000).toFixed(2)} s，` +
      `客户端往返 ${((warmState.clientMs ?? 0) / 1000).toFixed(2)} s，` +
      `请求 ${warmState.requestCount ?? 0} 次`,
  )
  const warmClientStats = await cold.page.evaluate(
    () => globalThis.__cad3dGeo?.brepMeshUpdateStats?.() ?? null,
  )
  note(`暖缓存客户端网格处理：${JSON.stringify(warmClientStats)}`)
  note(
    `重载首屏 ${(warmReloadFirstScreenMs / 1000).toFixed(2)} s；` +
      `全部网格就绪 ${(warmAllMs / 1000).toFixed(2)} s；` +
      `coarseCompleted=${warmState.coarseCompleted}，fineCompleted=${warmState.fineCompleted}，` +
      `三角 ${warmState.triangles}`,
  )
  const warmCache = await cacheStats()
  note(`重载后缓存：${JSON.stringify(warmCache)}`)
  expect(warmReloadFirstScreenMs < 30_000, '暖缓存首屏秒级（<30 s）', `${(warmReloadFirstScreenMs / 1000).toFixed(2)} s`)
  expect(
    (warmCache?.hits ?? 0) > 0,
    '暖缓存命中（cache.hits > 0）',
    String(warmCache?.hits ?? 0),
  )

  /* 2) 跨进程暖启动：重启服务（磁盘缓存）后再开页面。 */
  note('')
  note('── ③ 跨进程暖启动（磁盘缓存）──')
  await cold.page.close()
  await stopServer()
  server = startServer()
  await waitServer()
  // 服务启动是空文档（GeoStore 不自动加载）；跨进程暖启动要先把落盘文档读回来。
  const reopenResponse = await fetch(`${BASE}/api/geo/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  note(`重启后 /api/geo/open → HTTP ${reopenResponse.status}`)
  expect(reopenResponse.status === 200, '跨进程重启后重新打开落盘文档')
  const diskPage = await openPage(browser)
  await waitDoc(diskPage.page)
  await fitView(diskPage.page)
  await selectFirstBrep(diskPage.page)
  const diskFirstScreenAt = await diskPage.page.evaluate(
    () => new Promise((resolvePromise) => requestAnimationFrame(() => resolvePromise(performance.now()))),
  )
  const diskStart = await diskPage.page.evaluate(() => window.__m3.start)
  const diskFirstScreenMs = diskFirstScreenAt - diskStart
  const diskSettled = await waitTessellationSettled(diskPage.page, {
    minCoarse: brepCount,
    timeoutMs: 300_000,
    settleMs: 2000,
  })
  const diskState = diskSettled.state ?? {}
  note(
    `跨进程请求耗时：服务端 ${((diskState.serverMs ?? 0) / 1000).toFixed(2)} s，` +
      `客户端往返 ${((diskState.clientMs ?? 0) / 1000).toFixed(2)} s，` +
      `请求 ${diskState.requestCount ?? 0} 次`,
  )
  const diskCache = await cacheStats()
  note(
    `跨进程首屏 ${(diskFirstScreenMs / 1000).toFixed(2)} s；` +
      `coarseCompleted=${diskState.coarseCompleted}，fineCompleted=${diskState.fineCompleted}；` +
      `缓存 ${JSON.stringify(diskCache)}`,
  )
  expect(
    diskFirstScreenMs < 30_000,
    '跨进程暖缓存首屏秒级（<30 s）',
    `${(diskFirstScreenMs / 1000).toFixed(2)} s`,
  )
  expect((diskCache?.hits ?? 0) > 0, '跨进程命中磁盘缓存', String(diskCache?.hits ?? 0))
  await diskPage.page.screenshot({ path: resolve(HERE, 'm3-brep-warm.png') })

  const pageErrors = [...cold.errors, ...diskPage.errors]
  expect(pageErrors.length === 0, '0 pageerror（未捕获 JS 异常）', pageErrors.slice(0, 3).join(' | '))
  const consoleErrors = [...cold.consoleErrors, ...diskPage.consoleErrors]
  note(`控制台 error（含可选能力 503，仅记录）：${consoleErrors.length} 条`)
  for (const line of consoleErrors.slice(0, 5)) note(`  - ${line}`)

  /* 3) 30,552 bbox 场景（brep-only 合成文档，隔离视口）。 */
  if (!SKIP_BBOX) {
    note('')
    note('── ④ 30,552 bbox（隔离视口：brep-only）──')
    const BBOX_COUNT = 30552
    const synthetic = syntheticBrepDocument(BBOX_COUNT, 0)
    writeFileSync(join(DATA_DIR, 'arch-geo.json'), JSON.stringify(synthetic))
    const openResponse = await fetch(`${BASE}/api/geo/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    note(`/api/geo/open → HTTP ${openResponse.status}`)
    expect(openResponse.status === 200, '合成 30,552 Brep 文档打开成功')
    await diskPage.page.reload({ waitUntil: 'domcontentloaded', timeout: 180_000 })
    await waitDoc(diskPage.page, 600_000)
    await fitView(diskPage.page)
    // 空 Brep 的三角化必然失败：把预算压到 1，避免 200 次无效 sidecar 请求。
    await diskPage.page.evaluate(() => {
      globalThis.__cad3dGeo?.setBrepTessellationBudget?.(1)
      globalThis.__cad3dGeo?.brepTessellationPass?.()
    })
    await waitTessellationSettled(diskPage.page, { minCoarse: 0, timeoutMs: 180_000, settleMs: 2000 })
    await fitView(diskPage.page)
    const batchInfo = await diskPage.page.evaluate(
      () => globalThis.__cad3dGeo?.brepBatchInfo?.() ?? null,
    )
    note(`bbox 合批：${JSON.stringify(batchInfo)}`)
    expect(batchInfo?.active === true, '30,552 bbox 合批生效')
    expect(
      (batchInfo?.records ?? 0) >= BBOX_COUNT,
      '30,552 个 bbox 全部进入合批',
      String(batchInfo?.records ?? 0),
    )
    expect(
      (batchInfo?.drawObjects ?? 0) <= 64,
      'bbox 合批 draw 对象 ≤64',
      String(batchInfo?.drawObjects ?? 0),
    )

    // after：合批开启。
    await diskPage.page.evaluate(() => {
      globalThis.__cad3dGeo?.zoomExtents?.()
    })
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))
    const afterRender = await measureRender(diskPage.page, 5, 30_000)
    const afterCalls = afterRender?.info ?? (await renderInfo(diskPage.page))
    note(
      `合批后：draw calls=${afterCalls?.calls ?? '？'}，lines=${afterCalls?.lines ?? '？'}，` +
        `单帧中位 ${afterRender?.medianMs?.toFixed(1) ?? '？'} ms（${afterRender?.fps?.toFixed(1) ?? '？'} FPS），` +
        `样本 ${afterRender?.samples ?? 0}`,
    )
    expect(
      afterRender !== null && afterRender.medianMs < 1000,
      '合批后单帧 < 1 s',
      `${afterRender?.medianMs?.toFixed(1)} ms`,
    )
    await diskPage.page.screenshot({ path: resolve(HERE, 'm3-brep-bbox-batched.png') })

    // before：关掉 bbox 合批（逐对象 30,552 LineSegments + 拾取盒）。
    note('关闭 bbox 合批，重建逐对象路径（可能很慢）…')
    const beforeRebuildAt = Date.now()
    await diskPage.page.evaluate(() => {
      globalThis.__cad3dGeo?.setBrepBatchEnabled?.(false)
    })
    const beforeRebuildMs = Date.now() - beforeRebuildAt
    const beforeBatchInfo = await diskPage.page.evaluate(
      () => globalThis.__cad3dGeo?.brepBatchInfo?.() ?? null,
    )
    const beforeVisual = await diskPage.page.evaluate(
      () => globalThis.__cad3dGeo?.brepVisualInfo?.('sf-1') ?? null,
    )
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500))
    const beforeRender = await measureRender(diskPage.page, 1, 120_000)
    const beforeCalls = beforeRender?.info ?? (await renderInfo(diskPage.page))
    note(
      `逐对象（合批关闭）：重建 ${beforeRebuildMs} ms，active=${beforeBatchInfo?.active}，` +
        `sf-1 objects=${beforeVisual?.objects ?? '？'}；draw calls=${beforeCalls?.calls ?? '？'}，` +
        `单帧 ${beforeRender?.medianMs?.toFixed(0) ?? '？'} ms` +
        `${beforeRender?.timedOut === true ? '（超时：单帧 >120 s）' : ''}`,
    )
    expect(
      (beforeCalls?.calls ?? 0) > (afterCalls?.calls ?? 0),
      '合批前后 draw calls 显著下降',
      `${beforeCalls?.calls ?? '？'} → ${afterCalls?.calls ?? '？'}`,
    )
    if (beforeRender !== null && beforeRender.timedOut !== true && afterRender !== null) {
      expect(
        beforeRender.medianMs > afterRender.medianMs * 2,
        '合批后单帧显著快于逐对象',
        `${beforeRender.medianMs.toFixed(0)} ms → ${afterRender.medianMs.toFixed(1)} ms`,
      )
    } else {
      note('逐对象单帧超过 120 s，判定显著慢于合批（不再继续渲染）')
    }
    if (beforeRender?.timedOut !== true) {
      // 恢复合批并截一张"前后对照"同场景图（超时则页面已被渲染卡住，跳过）。
      await diskPage.page.evaluate(() => {
        globalThis.__cad3dGeo?.setBrepBatchEnabled?.(true)
      })
      await diskPage.page.screenshot({ path: resolve(HERE, 'm3-brep-bbox-before-after.png') })
    }
  }

  await diskPage.page.close()
  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`## 汇总：${checks.length - failed.length}/${checks.length} PASS`)
  for (const check of failed) note(`- FAIL ${check.label}`)
} catch (error) {
  note(`!! 验收中断：${error instanceof Error ? error.stack : String(error)}`)
  checks.push({ label: '验收流程完成', pass: false })
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 忽略关闭失败。
  }
  await stopServer()
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  const failed = checks.filter((check) => check.pass !== true)
  console.log(`\n日志：${LOG_PATH}`)
  console.log(`结果：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) process.exitCode = 1
}
