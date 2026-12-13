/**
 * 三维视图「透视 ⇄ 轴测（正交 / 平行投影）」真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/projection-*`，端口默认 5930；
 * 5199 上已有演示服务，脚本**不碰它**），真实 Chromium + WebGL。
 *
 * 覆盖：
 *  A. 页面装配：功能区出现 `struct.view.projection`，标题「投影：透视」、
 *     未勾选；`window.__structViewportCamera()` 读到透视相机。
 *  B. 点击切到轴测：相机类型 `orthographic`、观察方向点积 > 0.9999、
 *     `target` 不变、persp→ortho 距离不变、正交视锥高度 =
 *     2 * distance * tan(fov/2)；标题「投影：轴测」、勾选态 true。
 *  C. 再点切回透视：相机类型 `perspective`、方向保持、距离按
 *     (frustumHeight/2)/tan(fov/2) 回算；标题 / 勾选态回到透视。
 *  D. 偏好持久化：再切到轴测后刷新页面，相机仍是轴测、标题仍是「投影：轴测」。
 *  E. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/projection-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/projection-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/projection-verify.png`。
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
const PORT = Number(process.env.BIO_PROJECTION_PORT ?? 5930)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/projection-acc-data'
const WORKSPACE_DIR = '/tmp/projection-acc-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'projection-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'projection-verify.png')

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
const closeTo = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' &&
  typeof expected === 'number' &&
  Math.abs(actual - expected) <= tolerance
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const distanceOf = (snapshot) =>
  Math.hypot(
    snapshot.position[0] - snapshot.target[0],
    snapshot.position[1] - snapshot.target[1],
    snapshot.position[2] - snapshot.target[2],
  )
const directionOf = (snapshot) => {
  const distance = distanceOf(snapshot) || 1
  return [
    (snapshot.position[0] - snapshot.target[0]) / distance,
    (snapshot.position[1] - snapshot.target[1]) / distance,
    (snapshot.position[2] - snapshot.target[2]) / distance,
  ]
}
const targetDelta = (left, right) =>
  Math.max(
    Math.abs(left.target[0] - right.target[0]),
    Math.abs(left.target[1] - right.target[1]),
    Math.abs(left.target[2] - right.target[2]),
  )

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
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

  // 夹具：内置门式刚架（`buildWorkspace('portal-frame')`）。
  const workspace = buildWorkspace(WORKSPACE)
  const opened = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    'A0 门式刚架夹具严格打开',
    opened.text.slice(0, 200),
  )
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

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
  const cameraSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structViewportCamera
      return typeof hook === 'function' ? hook() : null
    })
  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        projection: store.projection,
        displayMode: store.displayMode,
      }
    })
  const readStoredProjection = () =>
    page.evaluate(() => {
      const text = window.localStorage.getItem('bio-plugin-struct.display.v1')
      if (typeof text !== 'string') return null
      try {
        return JSON.parse(text).projection ?? null
      } catch {
        return null
      }
    })
  const titleOf = async (id) =>
    (await command(id).innerText()).replace(/\s+/g, '').replace(/^✓/, '')
  const pressed = async (id) => (await command(id).getAttribute('aria-pressed')) === 'true'
  const waitCameraLoaded = async () => {
    await waitUntil(
      async () => {
        const snapshot = await cameraSnapshot()
        return snapshot !== null && Number.isFinite(snapshot.distance) && snapshot.distance > 0
      },
      '视口相机就绪',
      30000,
    )
    await wait(350)
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.view.projection').count()) === 1,
    '投影命令注册',
    30000,
  )
  await waitUntil(
    async () => (await readStore()).projection !== undefined,
    'store 就绪',
    30000,
  )
  await waitCameraLoaded()
  expect(true, 'A1 页面外壳 + 功能区 + 视口加载完成')

  /* ─────────── A. 初始透视 ─────────── */
  await tab('view').click()
  await wait(200)
  let snapshot = await cameraSnapshot()
  expect(snapshot.type === 'perspective', 'A2 初始相机是透视', snapshot.type)
  expect((await readStore()).projection === 'perspective', 'A2 store 偏好是透视')
  // 首次打开且没改过偏好时 localStorage 还没有键；有键时必须是透视。
  const storedInitial = await readStoredProjection()
  expect(storedInitial === null || storedInitial === 'perspective', 'A2 localStorage 初始是透视 / 未写入',
    String(storedInitial))
  expect((await titleOf('struct.view.projection')) === '投影：透视', 'A2 标题写当前模式「投影：透视」')
  expect((await pressed('struct.view.projection')) === false, 'A2 透视时未勾选')
  const initialTarget = [...snapshot.target]
  const initialDirection = directionOf(snapshot)
  const initialDistance = distanceOf(snapshot)

  /* ─────────── B. 切到轴测：类型 / 方向 / target / 取景 ─────────── */
  await clickCommand('struct.view.projection')
  snapshot = await cameraSnapshot()
  expect(snapshot.type === 'orthographic', 'B1 相机切到轴测', snapshot.type)
  expect(dot(initialDirection, directionOf(snapshot)) > 0.9999, 'B2 观察方向保持（点积 > 0.9999）',
    dot(initialDirection, directionOf(snapshot)).toFixed(8))
  expect(targetDelta({ target: initialTarget }, snapshot) < 1e-6, 'B3 controls.target 不变',
    targetDelta({ target: initialTarget }, snapshot).toExponential(2))
  expect(
    closeTo(distanceOf(snapshot), initialDistance, 1e-6),
    'B4 persp→ortho 相机距离不变',
    `${distanceOf(snapshot)} / ${initialDistance}`,
  )
  const fov = snapshot.fov ?? 45
  const expectedHeight = 2 * initialDistance * Math.tan((fov * Math.PI) / 360)
  expect(
    closeTo(snapshot.frustumHeight, expectedHeight, 1e-6),
    'B5 正交视锥高度 = 2 * distance * tan(fov/2)',
    `${snapshot.frustumHeight} / ${expectedHeight}`,
  )
  expect((await readStore()).projection === 'orthographic', 'B6 store 偏好已写成轴测')
  expect((await readStoredProjection()) === 'orthographic', 'B7 localStorage 已持久化轴测')
  expect((await titleOf('struct.view.projection')) === '投影：轴测', 'B8 标题变成「投影：轴测」')
  expect((await pressed('struct.view.projection')) === true, 'B9 轴测时勾选')
  const orthoHeight = snapshot.frustumHeight

  /* ─────────── C. 切回透视：类型 / 方向 / 距离回算 ─────────── */
  await clickCommand('struct.view.projection')
  snapshot = await cameraSnapshot()
  expect(snapshot.type === 'perspective', 'C1 相机切回透视', snapshot.type)
  expect(dot(initialDirection, directionOf(snapshot)) > 0.9999, 'C2 方向保持（点积 > 0.9999）',
    dot(initialDirection, directionOf(snapshot)).toFixed(8))
  expect(targetDelta({ target: initialTarget }, snapshot) < 1e-6, 'C3 controls.target 不变')
  const expectedDistance = orthoHeight / 2 / Math.tan((fov * Math.PI) / 360)
  expect(
    closeTo(distanceOf(snapshot), expectedDistance, 1e-6),
    'C4 ortho→persp 距离按 (frustumHeight/2)/tan(fov/2) 回算',
    `${distanceOf(snapshot)} / ${expectedDistance}`,
  )
  expect((await readStore()).projection === 'perspective', 'C5 store 偏好回到透视')
  expect((await titleOf('struct.view.projection')) === '投影：透视', 'C6 标题回到「投影：透视」')
  expect((await pressed('struct.view.projection')) === false, 'C7 透视时未勾选')

  /* ─────────── D. 偏好持久化：刷新后仍是轴测 ─────────── */
  await clickCommand('struct.view.projection')
  snapshot = await cameraSnapshot()
  expect(snapshot.type === 'orthographic', 'D1 刷新前切到轴测')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '刷新后功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.view.projection').count()) === 1,
    '刷新后投影命令注册',
    30000,
  )
  await waitCameraLoaded()
  snapshot = await cameraSnapshot()
  expect(snapshot.type === 'orthographic', 'D2 刷新后相机仍按偏好是轴测', snapshot.type)
  expect((await readStore()).projection === 'orthographic', 'D3 刷新后 store 偏好仍是轴测')
  expect((await titleOf('struct.view.projection')) === '投影：轴测', 'D4 刷新后标题仍是「投影：轴测」')
  expect((await pressed('struct.view.projection')) === true, 'D5 刷新后勾选态仍是轴测')

  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── E. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'E1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'E2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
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
  note('')
  note(`汇总：${passed}/${checks.length} 通过；退出码 ${exitCode}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
