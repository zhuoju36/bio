/**
 * ADR-0070 **M2：轴线捕捉（端点 / 弧长中点 / 圆心 / 象限 / 交点）** 真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-snap-*`，端口默认 5937；
 * 5199 上已有演示服务，脚本**不碰它**），真实 Chromium + WebGL。
 *
 * 覆盖：
 *  A. 端点：打开门式刚架夹具 → `POST /api/struct/axes` 造 2 条相交直线；
 *     `/api/struct/state.axesGeometry` 有两条线；
 *  B. 页面装配 + `window.__structSnap()` 诊断钩子出现；轴线候选计数 > 0、
 *     端点 ≥ 4、中点 = 2、交点 = 1、无截断；
 *  C. 悬停轴线端点屏幕位置 → `__structSnap().hover.kind === 'endpoint'`，
 *     label 含轴线名「A1」；
 *  D. 悬停两轴交点屏幕位置 → `hover.kind === 'intersection'`、label 含
 *     「A1」与「≈」、`hover.approximate === true`；
 *  E. 关闭 intersection 类型后同位置不再命中交点（落回 A2 中点）；
 *  F. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-snap-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-snap-verify-log.txt`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_AXES_SNAP_PORT ?? 5937)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-snap-data'
const WORKSPACE_DIR = '/tmp/axes-snap-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-snap-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面 / 服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer()
  note(`演示服务已启动：${BASE}`)
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct）')

  /* ─────────── A. 夹具 + 两条相交轴线 ─────────── */
  const workspace = buildWorkspace(WORKSPACE)
  const opened = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    'A1 门式刚架夹具严格打开',
    opened.text.slice(0, 200),
  )
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  // A1：z=3.5 的水平线；A2：x=2.5 的竖直线。交点是 (2.5,0,3.5)。
  // 端点刻意避开夹具节点 / 构件端点与中点（夹具节点在 x=0/3/6, z=0/4）。
  const INTERSECTION = [2.5, 0, 3.5]
  const A1_START = [1, 0, 3.5]
  const created = await postJson('/api/struct/axes', {
    axes: [
      { name: 'A1', curve: { kind: 'line', start: [1, 0, 3.5], end: [5, 0, 3.5] } },
      { name: 'A2', curve: { kind: 'line', start: [2.5, 0, 1], end: [2.5, 0, 6] } },
    ],
  })
  expect(
    created.status === 200 && created.json?.ok === true,
    'A2 POST /api/struct/axes 追加 2 条直线',
    created.text.slice(0, 300),
  )
  expect(
    JSON.stringify(created.json?.createdIds) === '[1,2]',
    'A3 服务端按水位线分配 id [1,2]',
    JSON.stringify(created.json?.createdIds),
  )

  const state = await requestJson('/api/struct/state')
  const geometry = Array.isArray(state.json?.axesGeometry) ? state.json.axesGeometry : []
  expect(
    geometry.length === 2 && geometry.every((entry) => Array.isArray(entry.points)),
    'A4 axesGeometry 有两条采样折线',
    geometry.map((entry) => `${entry.id}:${entry.points?.length}`).join(' '),
  )

  /* ─────────── 页面装配 ─────────── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const snapSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structSnap
      return typeof hook === 'function' ? hook() : null
    })
  const axesSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxes
      return typeof hook === 'function' ? hook() : null
    })
  const canvasBox = async () => {
    const box = await page.locator('.bio-viewport canvas').first().boundingBox()
    if (box === null) throw new Error('画布没有布局尺寸')
    return box
  }
  /** 世界点 → 画布内 CSS 像素（与点选/捕捉同一套相机）。 */
  const screenOf = async (point) => {
    const projected = await page.evaluate(async (world) => {
      const module = await import('/plugins/bio-plugin-struct/viewport.js')
      const commands = module.viewportCommands
      return typeof commands?.nodeScreenPoint === 'function'
        ? commands.nodeScreenPoint(world)
        : null
    }, point)
    if (projected === null || !Number.isFinite(projected?.x) || !Number.isFinite(projected?.y)) {
      throw new Error(`世界点 ${JSON.stringify(point)} 无法投影到屏幕`)
    }
    return projected
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await axesSnapshot())?.count === 2,
    '轴线叠加层数据到达',
    30000,
  )
  await waitUntil(
    async () => (await page.evaluate(() => typeof window.__structSnap === 'function')),
    '捕捉诊断钩子出现',
    30000,
  )
  // 隐藏框架 / 结点，避免夹具几何在端点/交点附近抢捕捉优先级。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('hidden')
    store.setShowNodes(false)
  })
  expect(true, 'B1 页面外壳 + 轴线叠加层 + __structSnap 钩子加载完成')

  const box = await canvasBox()
  await waitUntil(async () => {
    const snapshot = await snapSnapshot()
    return snapshot?.axis?.candidateCount > 0
  }, '轴线候选进入捕捉列表', 15000)

  let snapshot = await snapSnapshot()
  expect(snapshot.axis.visibleAxisCount === 2, 'B2 两条轴线都可见', String(snapshot.axis.visibleAxisCount))
  expect(snapshot.axis.counts.endpoint === 4, 'B3 端点候选 = 4（两条线各 2）', JSON.stringify(snapshot.axis.counts))
  expect(snapshot.axis.counts.midpoint === 2, 'B4 中点候选 = 2', JSON.stringify(snapshot.axis.counts))
  expect(snapshot.axis.counts.intersection === 1, 'B5 交点候选 = 1', JSON.stringify(snapshot.axis.counts))
  expect(
    snapshot.axis.truncated.total === false && snapshot.axis.truncated.intersections === false,
    'B6 无候选截断',
    JSON.stringify(snapshot.axis.truncated),
  )
  expect(
    snapshot.settings.kinds.includes('intersection') &&
      snapshot.settings.kinds.includes('center') &&
      snapshot.settings.kinds.includes('quadrant'),
    'B7 默认开启中心 / 象限 / 交点类型',
    JSON.stringify(snapshot.settings.kinds),
  )

  const hoverAt = async (point) => {
    const screen = await screenOf(point)
    if (screen.x < 4 || screen.y < 4 || screen.x > box.width - 4 || screen.y > box.height - 4) {
      throw new Error(`世界点 ${JSON.stringify(point)} 落在画布外：${JSON.stringify(screen)}`)
    }
    // 先移开再回来，确保 pointermove 一定触发一次新的 hover 计算。
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await wait(80)
    await page.mouse.move(box.x + screen.x, box.y + screen.y)
    await wait(180)
    return screen
  }

  /* ─────────── C. 轴线端点 ─────────── */
  await hoverAt(A1_START)
  await waitUntil(async () => (await snapSnapshot())?.hover?.kind === 'endpoint', '悬停轴线端点命中', 15000)
  snapshot = await snapSnapshot()
  expect(
    snapshot.hover.kind === 'endpoint' && String(snapshot.hover.label).includes('A1'),
    'C1 端点命中且 label 含轴线名「A1」',
    JSON.stringify(snapshot.hover),
  )
  expect(
    Math.abs(snapshot.hover.point[0] - A1_START[0]) < 1e-9 &&
      Math.abs(snapshot.hover.point[1] - A1_START[1]) < 1e-9 &&
      Math.abs(snapshot.hover.point[2] - A1_START[2]) < 1e-9,
    'C2 命中点就是轴线端点世界坐标',
    JSON.stringify(snapshot.hover.point),
  )

  /* ─────────── D. 两轴交点（近似，带 ≈） ─────────── */
  await hoverAt(INTERSECTION)
  await waitUntil(
    async () => (await snapSnapshot())?.hover?.kind === 'intersection',
    '悬停轴线交点命中',
    15000,
  )
  snapshot = await snapSnapshot()
  expect(
    snapshot.hover.kind === 'intersection' && String(snapshot.hover.label).includes('A1'),
    'D1 交点命中且 label 含轴线名「A1」',
    JSON.stringify(snapshot.hover),
  )
  expect(snapshot.hover.label.includes('≈'), 'D2 交点 label 带「≈」', String(snapshot.hover.label))
  expect(snapshot.hover.approximate === true, 'D3 交点候选带 approximate=true', JSON.stringify(snapshot.hover))
  expect(
    Math.abs(snapshot.hover.point[0] - INTERSECTION[0]) < 1e-6 &&
      Math.abs(snapshot.hover.point[1] - INTERSECTION[1]) < 1e-6 &&
      Math.abs(snapshot.hover.point[2] - INTERSECTION[2]) < 1e-6,
    'D4 交点世界坐标与解析交点一致（1e-6 m）',
    JSON.stringify(snapshot.hover.point),
  )

  /* ─────────── E. 关闭 intersection 类型 ─────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setSnapKind('intersection', false)
  })
  await waitUntil(async () => {
    const now = await snapSnapshot()
    return now !== null && !now.settings.kinds.includes('intersection')
  }, '关闭 intersection 类型', 15000)
  snapshot = await snapSnapshot()
  expect(
    snapshot.axis.counts.intersection === 0,
    'E1 关闭后不再生成交点候选（计数 0）',
    JSON.stringify(snapshot.axis.counts),
  )
  await hoverAt(INTERSECTION)
  await waitUntil(async () => {
    const now = await snapSnapshot()
    return now?.hover !== null && now.hover.kind !== 'intersection'
  }, '同位置不再命中交点', 15000)
  snapshot = await snapSnapshot()
  expect(
    snapshot.hover.kind === 'midpoint' && String(snapshot.hover.label).includes('A2'),
    'E2 同位置落回 A2 弧长中点（不再命中交点）',
    JSON.stringify(snapshot.hover),
  )

  /* ─────────── F. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'F1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'F2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
  exitCode = 0
} catch (error) {
  note(`FAIL 验收中断：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 已关闭。
  }
  child.kill('SIGTERM')
  await wait(300)
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`汇总：${passed}/${checks.length} 通过；退出码 ${exitCode}`)
  if (failed === 0 && exitCode === 0) note('ALL_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
