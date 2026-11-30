/**
 * P271 真机验收：工作平面网格开关（默认开 / 立即 show-hide / 本机持久化）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p271-acceptance.mjs
 *
 * 自起演示服务（端口 5301，隔离 /tmp/p271-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 默认网格可见、状态栏「网格：开」、功能区切换按钮 aria-pressed=true；
 *  ② 功能区 / 命令 `cad3d.cplane.grid.toggle|on|off` 切换立即 show/hide，
 *     网格几何代数（generation）在开关前后不变（不重建），只改 visible；
 *  ③ 关网格后仍能做三点工作平面拾取、网格捕捉类型保持开启；
 *  ④ 切 Front/自定义平面后网格保持隐藏，重建后仍隐藏（状态不丢）；
 *  ⑤ localStorage `bio.cplane.grid.enabled` 写入 false/true，刷新后保持；
 *  ⑥ 状态栏「网格：开/关」可点击切换，刷新后保持；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p271-01…04。
 *
 * 断言 ≥15。日志写 p271-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import {
  activateTabForCommand,
  clickCommand as clickRibbonCommand,
} from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P271_PORT ?? 5301)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p271-arch-data'
const WORKSPACE_DIR = '/tmp/p271-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p271-verify-log.txt')
const STORAGE_KEY = 'bio.cplane.grid.enabled'
const TOGGLE_ID = 'cad3d.cplane.grid.toggle'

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
const approxPoint = (actual, expected, tolerance = 1e-6) =>
  Array.isArray(actual) &&
  actual.length >= expected.length &&
  expected.every((value, axis) => Math.abs(actual[axis] - value) <= tolerance)
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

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
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')

  /* ───────── ① API 造夹具：三点定义自定义工作平面 ───────── */
  const planePoints = [
    [0, 0, 0],
    [6, 0, 3],
    [0, 6, -3],
  ]
  const created = await postJson('/api/geo/objects/batch', {
    objects: planePoints.map((point) => ({ kind: 'point', point })),
  })
  const pointIds = (created.json?.document?.objects ?? []).map((object) => object.id)
  expect(
    created.status === 200 && pointIds.length === 3,
    'API 创建 3 个点（三点拾取夹具）',
    `${created.status}/${pointIds.length}`,
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const cplane = () => page.evaluate(() => window.__cad3dGeo.cplane())
  const cplanePick = () => page.evaluate(() => window.__cad3dGeo.cplanePick())
  const cplaneGrid = () => page.evaluate(() => window.__cad3dGeo.cplaneGrid())
  const gridEnabled = () => page.evaluate(() => window.__cad3dGeo.gridEnabled())
  const setGridEnabled = (enabled) =>
    page.evaluate((value) => window.__cad3dGeo.setGridEnabled(value), enabled)
  const snapState = () => page.evaluate(() => window.__cad3dGeo.snapState())
  const viewState = () => page.evaluate(() => window.__cad3dGeo.viewState())
  const storedGrid = () => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)
  const projectObject = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const statusText = (commandId) =>
    page
      .locator(`.bio-status-item[data-command="${commandId}"]`)
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clickCommand = async (id) => {
    await clickRibbonCommand(page, id)
    await wait(140)
  }
  const togglePressed = async () => {
    await activateTabForCommand(page, TOGGLE_ID)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${TOGGLE_ID}"]`)
    return button.getAttribute('aria-pressed')
  }
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const clickObject = async (id, label) => {
    const target = await projectObject(id)
    if (target === null) throw new Error(`投影失败：${label}`)
    await page.mouse.move(target.x, target.y, { steps: 3 })
    await wait(120)
    await page.mouse.click(target.x, target.y)
    await wait(220)
    return target
  }

  async function openApp({ reload = false } = {}) {
    if (reload) await page.reload({ waitUntil: 'load' })
    else await page.goto(BASE, { waitUntil: 'load' })
    await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  }

  /* ───────── ② 打开页面：默认开 ───────── */
  await openApp()
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await page.evaluate(() => window.__cad3dGeo.setView('top'))
  await wait(400)

  const initialGrid = await cplaneGrid()
  const initialGeneration = initialGrid.generation
  expect(await gridEnabled() === true, '默认 gridEnabled=true')
  expect(initialGrid.present === true && initialGrid.visible === true, '默认网格画在视口里', JSON.stringify(initialGrid))
  expect((await statusText(TOGGLE_ID)) === '网格：开', '状态栏默认「网格：开」', await statusText(TOGGLE_ID))
  expect((await togglePressed()) === 'true', '功能区切换按钮默认 aria-pressed=true')
  await screenshot('p271-01-grid-on.png')

  /* ───────── ③ 命令关：立即 hide，不重建 ───────── */
  await clickCommand(TOGGLE_ID)
  await waitUntil(async () => (await gridEnabled()) === false, '命令切换后 gridEnabled=false')
  const offGrid = await cplaneGrid()
  expect(offGrid.present === true && offGrid.visible === false, '切到关后网格立即隐藏（几何仍在）', JSON.stringify(offGrid))
  expect(offGrid.generation === initialGeneration, '切换只改 visible，不重建 CPlane 网格几何', `${initialGeneration}→${offGrid.generation}`)
  expect((await storedGrid()) === 'false', 'localStorage 写入 bio.cplane.grid.enabled=false', String(await storedGrid()))
  expect((await statusText(TOGGLE_ID)) === '网格：关', '状态栏同步「网格：关」', await statusText(TOGGLE_ID))
  const offView = await viewState()
  expect(offView.grid.enabled === false && offView.grid.text === '网格：关', 'viewState.grid 同步关闭', JSON.stringify(offView.grid))
  expect((await cplane()).gridEnabled === false, 'cplane() 快照同步 gridEnabled=false')
  expect((await togglePressed()) === 'false', '功能区按钮 aria-pressed=false')
  expect((await toasts()).includes('工作平面网格已隐藏'), '切换命令有可读回执', await toasts())

  /* ───────── ④ 关网格不影响捕捉/工作平面拾取 ───────── */
  const snapOff = await snapState()
  expect(
    snapOff.enabled === true && snapOff.types.grid === true,
    '关网格后捕捉仍开、网格捕捉类型仍开',
    JSON.stringify({ enabled: snapOff.enabled, grid: snapOff.types.grid }),
  )

  await clickCommand('cad3d.cplane.set')
  await waitUntil(async () => (await cplanePick()).active === true, '关网格后三点拾取仍可进入')
  expect(true, '关网格后三点拾取命令可用')
  await clickObject(pointIds[0], '自定义平面原点')
  await clickObject(pointIds[1], '自定义平面 X 点')
  await clickObject(pointIds[2], '自定义平面 Y 点')
  await waitUntil(async () => (await cplanePick()).active === false, '三点拾取完成')
  const custom = await cplane()
  expect(custom.label.includes('自定义'), '关网格后三点拾取成功切换自定义平面', custom.label)
  expect(approxPoint(custom.origin, planePoints[0]), '自定义平面原点正确', JSON.stringify(custom.origin))
  const afterCustom = await cplaneGrid()
  expect(afterCustom.visible === false, '切自定义平面后网格仍保持隐藏')
  expect(
    afterCustom.generation > offGrid.generation,
    '切平面才重建网格（代数递增）',
    `${offGrid.generation}→${afterCustom.generation}`,
  )
  await screenshot('p271-02-grid-off-custom-plane.png')

  /* ───────── ⑤ 切 Front 后状态保持 ───────── */
  await clickCommand('cad3d.cplane.front')
  expect((await cplane()).label === 'Front', '命令切到 Front 工作平面', (await cplane()).label)
  const afterFront = await cplaneGrid()
  expect(afterFront.visible === false, '切 Front 后网格仍隐藏（状态不丢）', JSON.stringify(afterFront))
  expect(afterFront.generation > afterCustom.generation, '切 Front 重建网格几何')

  /* ───────── ⑥ 命令 on / off 与再开 ───────── */
  const beforeOn = afterFront.generation
  await clickCommand(TOGGLE_ID)
  await waitUntil(async () => (await gridEnabled()) === true, '再切换后 gridEnabled=true')
  const onGrid = await cplaneGrid()
  expect(onGrid.visible === true, '再开后网格立即显示', JSON.stringify(onGrid))
  expect(onGrid.generation === beforeOn, '再开仍不重建几何', `${beforeOn}→${onGrid.generation}`)
  expect((await storedGrid()) === 'true', 'localStorage 写入 true', String(await storedGrid()))
  expect((await statusText(TOGGLE_ID)) === '网格：开', '状态栏恢复「网格：开」')
  expect((await togglePressed()) === 'true', '功能区按钮恢复 aria-pressed=true')

  await clickCommand('cad3d.cplane.grid.on')
  expect((await gridEnabled()) === true, '显式 on 命令幂等（保持开）')
  await clickCommand('cad3d.cplane.grid.off')
  await waitUntil(async () => (await gridEnabled()) === false, 'off 命令关闭网格')
  expect((await cplaneGrid()).visible === false, 'off 命令立即隐藏')
  await clickCommand('cad3d.cplane.grid.on')
  await waitUntil(async () => (await gridEnabled()) === true, 'on 命令重新显示网格')
  expect((await cplaneGrid()).visible === true, 'on 命令立即显示')

  /* ───────── ⑦ 刷新持久化：关 → 关 ───────── */
  await clickCommand('cad3d.cplane.grid.off')
  await waitUntil(async () => (await storedGrid()) === 'false', '关闭后写入 false')
  await openApp({ reload: true })
  const reloadedOff = await cplaneGrid()
  expect((await gridEnabled()) === false, '刷新后 gridEnabled 仍为 false')
  expect(reloadedOff.present === true && reloadedOff.visible === false, '刷新后网格保持隐藏', JSON.stringify(reloadedOff))
  expect((await statusText(TOGGLE_ID)) === '网格：关', '刷新后状态栏「网格：关」')
  expect((await togglePressed()) === 'false', '刷新后功能区 aria-pressed=false')
  await screenshot('p271-03-reload-off.png')

  /* ───────── ⑧ 状态栏点击开 → 刷新仍开 ───────── */
  await page.locator(`.bio-status-item[data-command="${TOGGLE_ID}"]`).click()
  await waitUntil(async () => (await gridEnabled()) === true, '状态栏点击后 gridEnabled=true')
  expect((await cplaneGrid()).visible === true, '状态栏点击后网格立即显示')
  expect((await storedGrid()) === 'true', '状态栏点击写入 true')
  expect((await statusText(TOGGLE_ID)) === '网格：开', '状态栏点击后文案「网格：开」')
  await screenshot('p271-04-status-on.png')

  await openApp({ reload: true })
  expect((await gridEnabled()) === true, '再次刷新后 gridEnabled 仍为 true')
  expect((await cplaneGrid()).visible === true, '再次刷新后网格保持显示')
  expect((await statusText(TOGGLE_ID)) === '网格：开', '再次刷新后状态栏「网格：开」')
  // API 入口与命令/状态栏同一份状态：直接关再开，断言可见性与持久化一致。
  await setGridEnabled(false)
  expect((await cplaneGrid()).visible === false && (await storedGrid()) === 'false', 'API setGridEnabled(false) 生效并持久化')
  await setGridEnabled(true)
  expect((await cplaneGrid()).visible === true && (await storedGrid()) === 'true', 'API setGridEnabled(true) 生效并持久化')

  /* ───────── ⑨ 收尾：控制台与截图 ───────── */
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  const unexpectedConsole = consoleErrors.filter(({ text, url }) => {
    if (/favicon|Download the React DevTools/.test(text)) return false
    if (/status of 503/.test(text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(url)) return false
    return true
  })
  expect(nativeDialogs.length === 0, '未弹原生 dialog', nativeDialogs.join(' | '))
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.map((entry) => entry.text).join(' | '))
  await screenshot('p271-05-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (fatal !== null && page !== null) {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p271-failure.png') }).catch(() => {})
  }
  if (browser !== null) await Promise.race([browser.close().catch(() => {}), wait(5000)])
  if (server !== null) server.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const total = checks.length
const summary = [
  '# P271 真机验收（工作平面网格开关）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${total} PASS；FAIL ${total - passed}`,
  `- 运行：${fatal === null && passed === total ? '完成' : '失败'}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`, 'utf8')
console.log(`\n${passed}/${total} PASS；日志 ${LOG_PATH}`)
process.exit(fatal !== null || passed !== total ? 1 : 0)
