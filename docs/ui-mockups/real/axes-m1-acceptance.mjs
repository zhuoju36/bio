/**
 * ADR-0070 **M1：3D 视口轴线可见 / 可选 / 显隐** 真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-m1-*`，端口默认 5931；
 * 5199 上已有演示服务，脚本**不碰它**），真实 Chromium + WebGL。
 *
 * 覆盖：
 *  A. 端点 → 页面：`POST /api/struct/axes` 造 3 条轴线（直线 + 圆弧 + NURBS），
 *     `/api/struct/state.axesGeometry` 按 id 升序、每条 ≤256 点；
 *  B. 叠加层存在：`window.__structAxes()` count=3、sampleCount>0、drawn=true；
 *  C. 全局开关：点 `struct.view.axes` 后 count 仍 3、visible=false、drawn=false，
 *     但 sampleCount 不变（数据在、只是没画）；再点恢复；
 *  D. 点选：点轴线采样点 → `selected=[1]`、构件/结点选择为空；截图高亮；
 *  E. 逐轴隐藏：`PATCH /api/struct/axes/1 {visible:false}` 后同一位置再点 →
 *     不选中（隐藏轴线不可拾取）；count 仍 3；
 *  F. 框选：框住剩下两条轴线 → `selected=[2,3]`（互斥：构件集合为空）；
 *  G. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-m1-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-m1-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/axes-m1.png`。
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
const PORT = Number(process.env.BIO_AXES_PORT ?? 5931)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-m1-data'
const WORKSPACE_DIR = '/tmp/axes-m1-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-m1-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-m1.png')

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
const patchJson = (path, body) =>
  requestJson(path, {
    method: 'PATCH',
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

  /* ─────────── A. 端点造 3 条轴线（直线 + 圆弧 + NURBS） ─────────── */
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

  const PI = Math.PI
  const created = await postJson('/api/struct/axes', {
    axes: [
      // 直线：模型高度内的一条水平参照线。
      { name: 'A1', curve: { kind: 'line', start: [0, 0, 3.5], end: [6, 0, 3.5] } },
      // 圆弧：XZ 平面内半圆（圆心 y = 0，法向 +Y）。
      {
        name: 'A2',
        curve: {
          kind: 'arc',
          center: [3, 0, 1.5],
          normal: [0, 1, 0],
          radius: 1.5,
          startAngle: 0,
          endAngle: PI,
        },
      },
      // NURBS：二次曲线拱，端点插值。
      {
        name: 'A3',
        curve: {
          kind: 'nurbs-curve',
          degree: 2,
          controlPoints: [
            [0, 0, 1],
            [3, 0, 4],
            [6, 0, 1],
          ],
          knots: [0, 1],
          multiplicities: [3, 3],
          periodic: false,
        },
      },
    ],
  })
  expect(
    created.status === 200 && created.json?.ok === true,
    'A2 POST /api/struct/axes 批量追加 3 条',
    created.text.slice(0, 300),
  )
  expect(
    JSON.stringify(created.json?.createdIds) === '[1,2,3]',
    'A3 服务端按水位线分配 id [1,2,3]',
    JSON.stringify(created.json?.createdIds),
  )
  expect(created.json?.nextAxisId === 4, 'A4 nextAxisId 推进到 4', String(created.json?.nextAxisId))

  const listed = await requestJson('/api/struct/axes')
  expect(
    listed.status === 200 && Array.isArray(listed.json?.axes) && listed.json.axes.length === 3,
    'A5 GET /api/struct/axes 返回 3 条',
    listed.text.slice(0, 200),
  )

  const state = await requestJson('/api/struct/state')
  const geometry = Array.isArray(state.json?.axesGeometry) ? state.json.axesGeometry : []
  expect(
    geometry.map((entry) => entry.id).join(',') === '1,2,3',
    'A6 axesGeometry 按 id 升序',
    geometry.map((entry) => entry.id).join(','),
  )
  expect(
    geometry.every((entry) => Array.isArray(entry.points) && entry.points.length <= 256),
    'A7 每条轴线采样点 ≤256',
    geometry.map((entry) => `${entry.id}:${entry.points?.length}`).join(' '),
  )
  expect(
    geometry[1]?.points?.length === 256 && geometry[2]?.points?.length === 256,
    'A8 圆弧 / NURBS 采样到上限 256',
    `${geometry[1]?.points?.length} / ${geometry[2]?.points?.length}`,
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

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const clickCommand = async (id) => {
    const button = command(id)
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click({ force: true })
    await wait(320)
  }
  const axesSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxes
      return typeof hook === 'function' ? hook() : null
    })
  const readSelection = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        axes: [...(store.selectedAxisIds ?? [])],
        members: [...(store.selectedMembers ?? [])],
        nodes: [...(store.selectedNodes ?? [])],
      }
    })
  const titleOf = async (id) =>
    (await command(id).innerText()).replace(/\s+/g, '').replace(/^✓/, '')
  const pressed = async (id) => (await command(id).getAttribute('aria-pressed')) === 'true'
  const canvasBox = async () => {
    const box = await page.locator('.bio-viewport canvas').first().boundingBox()
    if (box === null) throw new Error('画布没有布局尺寸')
    return box
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.view.axes').count()) === 1,
    '轴线命令注册',
    30000,
  )
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 3 && snapshot.sampleCount > 0
  }, '轴线叠加层数据到达', 30000)
  expect(true, 'A9 页面外壳 + 功能区 + 视口加载完成')

  let snapshot = await axesSnapshot()
  expect(snapshot.count === 3, 'B1 诊断钩子 count=3', String(snapshot.count))
  expect(snapshot.sampleCount > 0, 'B2 sampleCount>0', String(snapshot.sampleCount))
  expect(snapshot.drawn === true && snapshot.segmentCount > 0, 'B3 轴线真的进了 three 批次', `segments=${snapshot.segmentCount}`)
  expect(JSON.stringify(snapshot.ids) === '[1,2,3]', 'B4 ids=[1,2,3]', JSON.stringify(snapshot.ids))
  expect(snapshot.visible === true, 'B5 全局开关默认开', String(snapshot.visible))

  /* ─────────── C. 全局开关（视图状态，不进文档 / undo） ─────────── */
  await tab('view').click()
  await wait(200)
  expect((await titleOf('struct.view.axes')) === '轴线', 'C1 命令标题是纯名称「轴线」')
  expect((await pressed('struct.view.axes')) === true, 'C2 默认勾选')
  await clickCommand('struct.view.axes')
  await waitUntil(async () => {
    const now = await axesSnapshot()
    return now !== null && now.visible === false && now.drawn === false
  }, '关闭全局轴线开关后停止绘制', 15000)
  snapshot = await axesSnapshot()
  expect(snapshot.count === 3, 'C3 全局关闭后 count 仍 3（只是不画）', String(snapshot.count))
  expect(snapshot.sampleCount > 0, 'C4 全局关闭后 sampleCount 不变', String(snapshot.sampleCount))
  expect(snapshot.drawn === false && snapshot.segmentCount === 0, 'C5 全局关闭后 drawn=false')
  expect((await pressed('struct.view.axes')) === false, 'C6 关闭后未勾选')

  await clickCommand('struct.view.axes')
  await waitUntil(async () => {
    const now = await axesSnapshot()
    return now !== null && now.visible === true && now.drawn === true
  }, '重新打开全局轴线开关', 15000)
  expect(true, 'C7 再点恢复绘制（drawn=true）')

  // 为了"点一下轴线"不被构件 / 结点挡住，隐藏框架与结点（视图状态，不影响轴线）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('hidden')
    store.setShowNodes(false)
  })
  await waitUntil(async () => {
    const now = await axesSnapshot()
    return now !== null && now.drawn === true && Array.isArray(now.screenPoints) && now.screenPoints.length > 0
  }, '隐藏框架/结点后轴线仍可拾取', 15000)
  expect(true, 'D0 隐藏框架/结点（只留轴线，避免遮挡误选）')

  /* ─────────── D. 点选轴线 ─────────── */
  const box = await canvasBox()
  snapshot = await axesSnapshot()
  const axis1Points = snapshot.screenPoints.filter((point) => point.id === 1)
  expect(axis1Points.length >= 2, 'D1 轴线 1 有屏幕采样点', String(axis1Points.length))
  const clickPoint = axis1Points.at(-1)
  await page.mouse.click(box.x + clickPoint.x, box.y + clickPoint.y)
  await waitUntil(async () => {
    const selection = await readSelection()
    return selection.axes.length === 1 && selection.axes[0] === 1
  }, '点选轴线 1', 15000)
  let selection = await readSelection()
  expect(JSON.stringify(selection) === JSON.stringify({ axes: [1], members: [], nodes: [] }), 'D2 selected=[1] 且构件/结点选择为空', JSON.stringify(selection))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── E. 逐轴隐藏（PATCH visible=false）→ 不可拾取 ─────────── */
  const hidden = await patchJson('/api/struct/axes/1', { visible: false })
  expect(hidden.status === 200 && hidden.json?.ok === true, 'E1 PATCH visible=false 成功', hidden.text.slice(0, 200))
  expect(hidden.json?.axis?.visible === false, 'E2 响应里的轴线 visible=false')
  await waitUntil(async () => {
    const now = await axesSnapshot()
    return now !== null && !now.visibleIds.includes(1) && now.selected.length === 0
  }, '逐轴隐藏后不可见且移出选择', 20000)
  snapshot = await axesSnapshot()
  expect(snapshot.count === 3, 'E3 逐轴隐藏后 count 仍 3', String(snapshot.count))
  expect(snapshot.drawnIds.includes(1) === false, 'E4 已隐藏的轴线不在绘制集合里', JSON.stringify(snapshot.drawnIds))

  // 同一屏幕位置再点：命中不到任何轴线（轴线 1 不可见且不参与拾取）。
  await page.mouse.click(box.x + clickPoint.x, box.y + clickPoint.y)
  await wait(400)
  selection = await readSelection()
  expect(selection.axes.length === 0, 'E5 隐藏的轴线不可拾取（再点同一位置不选中）', JSON.stringify(selection))

  /* ─────────── F. 框选两条轴线 ─────────── */
  snapshot = await axesSnapshot()
  const remaining = snapshot.screenPoints.filter((point) => point.id === 2 || point.id === 3)
  expect(remaining.length >= 4, 'F1 轴线 2/3 有屏幕采样点', String(remaining.length))
  const xs = remaining.map((point) => point.x)
  const ys = remaining.map((point) => point.y)
  const pad = 26
  const startX = box.x + Math.max(...xs) + pad
  const startY = box.y + Math.max(...ys) + pad
  const endX = box.x + Math.min(...xs) - pad
  const endY = box.y + Math.min(...ys) - pad
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  for (let step = 1; step <= 8; step += 1) {
    await page.mouse.move(
      startX + ((endX - startX) * step) / 8,
      startY + ((endY - startY) * step) / 8,
    )
    await wait(20)
  }
  await page.mouse.up()
  await waitUntil(async () => {
    const current = await readSelection()
    return current.axes.length === 2
  }, '框选两条轴线', 15000)
  selection = await readSelection()
  expect(
    JSON.stringify([...selection.axes].sort((a, b) => a - b)) === '[2,3]',
    'F2 selected=[2,3]',
    JSON.stringify(selection.axes),
  )
  expect(selection.members.length === 0 && selection.nodes.length === 0, 'F3 框选轴线不混入构件/结点', JSON.stringify(selection))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图（框选后）：${SCREENSHOT_PATH}`)

  /* ─────────── G. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'G1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'G2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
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
