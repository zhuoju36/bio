/**
 * P270 真机验收：Gumball 开关（状态 / 持久化 / 命令 / 功能区 / 状态栏 / 子对象）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p270-acceptance.mjs
 *
 * 自起演示服务（端口 5301，隔离 /tmp/p270-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 默认开：选中对象后视口有 Gumball，调试 API `gumballEnabled()` 为 true；
 *  ② 状态栏「Gumball：开」可点击关/开；功能区和命令 `cad3d.gumball.*` 同口径；
 *  ③ 关闭只隐藏手柄：`gumball()`/命中探测为 null，选择 id/高亮状态不变，
 *     移动命令与 `transform()` 仍然可用；
 *  ④ 持久化：localStorage `bio.gumball.enabled` 写 `true`/`false`，刷新后恢复；
 *  ⑤ 子对象模式下始终不显示，退出后按开关值重建；
 *  ⑥ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p270-*.png。
 *
 * 断言 ≥15。日志写 p270-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { activateTabForCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P270_PORT ?? 5301)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p270-arch-data'
const WORKSPACE_DIR = '/tmp/p270-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p270-verify-log.txt')
const STORAGE_KEY = 'bio.gumball.enabled'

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
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  const waitLoaded = async () => {
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await waitUntil(
      async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
      '几何文档加载',
    )
    await wait(700)
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitLoaded()

  const run = (text) =>
    page.evaluate((value) => window.__cad3dGeo.commandLine.run(value), text)
  const gumballEnabled = () => page.evaluate(() => window.__cad3dGeo.gumballEnabled())
  const setGumball = (on) =>
    page.evaluate((value) => window.__cad3dGeo.setGumballEnabled(value), on)
  const gumball = () => page.evaluate(() => window.__cad3dGeo.gumball())
  const gumballHitAt = (x, y) =>
    page.evaluate(
      (value) => window.__cad3dGeo.gumballHitAt(value.x, value.y),
      { x, y },
    )
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const draw = () => page.evaluate(() => window.__cad3dGeo.draw())
  const drawInput = (text) =>
    page.evaluate((value) => window.__cad3dGeo.drawInput(value), text)
  const objectCount = () =>
    page.evaluate(() => window.__cad3dGeo.state().document.objects.length)
  const rawStorage = () => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)
  const statusItem = () =>
    page.locator('.bio-status-item[data-command="cad3d.gumball.toggle"]')
  const statusText = async () => (await statusItem().innerText()).trim()
  const ribbonToggle = () =>
    page.locator('.bio-shell-ribbon-button[data-command="cad3d.gumball.toggle"]')
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const lineById = async (id) =>
    page.evaluate(
      (value) => window.__cad3dGeo.state().document.objects.find((object) => object.id === value) ?? null,
      id,
    )

  /* ───────── ① 默认开 + 调试 API + 有选择时手柄可见 ───────── */
  expect(
    (await page.evaluate(() => typeof window.__cad3dGeo.gumballEnabled)) === 'function' &&
      (await page.evaluate(() => typeof window.__cad3dGeo.setGumballEnabled)) === 'function',
    '调试 API gumballEnabled()/setGumballEnabled() 存在',
  )
  expect((await gumballEnabled()) === true, '默认 Gumball 开')
  expect((await gumball()) === null, '无选择时没有 Gumball 手柄')
  expect((await statusText()) === 'Gumball：开', '状态栏显示「Gumball：开」（无选择时也显示开关）')
  expect(
    (await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)) === null ||
      (await rawStorage()) === 'true',
    '首次加载 localStorage 未写坏值',
    String(await rawStorage()),
  )

  await run('line')
  await waitUntil(async () => (await draw())?.active === true, '启动直线绘制')
  await drawInput('0,0,0')
  await drawInput('2,0,0')
  await waitUntil(async () => (await objectCount()) === 1, '直线创建完成')
  const line = (await page.evaluate(() => window.__cad3dGeo.state().document.objects))[0]
  await page.evaluate((id) => window.__cad3dGeo.select(id), line.id)
  await wait(450)
  expect((await gumballEnabled()) === true, '创建/选中对象后开关仍为开')
  expect((await gumball()) !== null, '选中对象时视口画出 Gumball')
  expect(
    (await selectedIds()).includes(line.id),
    '选中对象 id 保留',
    JSON.stringify(await selectedIds()),
  )

  /* ───────── ② 功能区按钮 + 状态栏点击：关闭后手柄立即消失 ───────── */
  expect(
    (await activateTabForCommand(page, 'cad3d.gumball.toggle')) === true,
    '功能区「视图」页有 Gumball 命令',
  )
  expect((await ribbonToggle().count()) === 1, '功能区有「Gumball」按钮')
  const canvasBox = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
  const canvasCenter = {
    x: canvasBox.x + canvasBox.width / 2,
    y: canvasBox.y + canvasBox.height / 2,
  }
  expect(
    (await page.evaluate(() => typeof window.__cad3dGeo.gumballHitAt)) === 'function',
    '命中探测接口 gumballHitAt 存在',
  )
  await statusItem().click()
  await wait(350)
  note(`状态栏点击关闭：gumballEnabled=${await gumballEnabled()}`)
  expect((await gumballEnabled()) === false, '状态栏点击后开关为关')
  expect((await gumball()) === null, '关闭后 Gumball 手柄立即隐藏')
  expect((await rawStorage()) === 'false', '关闭写 localStorage bio.gumball.enabled=false')
  expect((await statusText()) === 'Gumball：关', '状态栏显示「Gumball：关」')
  expect(
    (await selectedIds()).includes(line.id),
    '关闭后选择仍保留（高亮数据源不变）',
    JSON.stringify(await selectedIds()),
  )
  expect(
    (await gumballHitAt(canvasCenter.x, canvasCenter.y)) === null,
    '关闭后 Gumball 命中探测为 null',
  )
  await shot('p270-01-gumball-off-selected.png')

  /* ───────── ③ 关闭时变换命令/批量变换仍然可用 ───────── */
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.edit.move"]').count()) ===
      1,
    '功能区「变换」页的移动命令仍在',
  )
  const beforeMove = await lineById(line.id)
  const moveResult = await page.evaluate(() =>
    window.__cad3dGeo.transform({ kind: 'move', delta: [1, 0, 0] }),
  )
  expect(moveResult?.ok === true, '关闭 Gumball 后 transform 仍成功', JSON.stringify(moveResult))
  await wait(600)
  const afterMove = await lineById(line.id)
  expect(
    Array.isArray(afterMove?.start) && Math.abs(afterMove.start[0] - beforeMove.start[0] - 1) < 1e-6,
    '关闭 Gumball 后移动命令仍生效（起点 +1 m）',
    JSON.stringify({ before: beforeMove?.start, after: afterMove?.start }),
  )
  expect(
    (await selectedIds()).includes(line.id),
    '变换后选择仍保留',
    JSON.stringify(await selectedIds()),
  )

  /* ───────── ④ 命令 / 功能区 / 状态栏三条入口都会重建 ───────── */
  const offCommand = await run('cad3d.gumball.off')
  expect(
    (await gumballEnabled()) === false && (await gumball()) === null,
    '命令 cad3d.gumball.off 关闭并隐藏手柄',
    JSON.stringify(offCommand ?? null),
  )
  const onCommand = await run('cad3d.gumball.on')
  expect(
    (await gumballEnabled()) === true && (await gumball()) !== null,
    '命令 cad3d.gumball.on 重新显示手柄',
    JSON.stringify(onCommand ?? null),
  )
  await ribbonToggle().click()
  await wait(350)
  expect((await gumballEnabled()) === false, '功能区按钮点击关闭')
  expect((await gumball()) === null, '功能区按钮关闭后手柄隐藏')
  await ribbonToggle().click()
  await wait(350)
  expect((await gumballEnabled()) === true, '功能区按钮再次点击打开')
  expect((await gumball()) !== null, '功能区按钮打开后手柄重建')
  expect((await rawStorage()) === 'true', '打开写 localStorage=true')

  /* ───────── ⑤ 子对象模式：开关为开也保持隐藏，退出后重建 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(true))
  await wait(450)
  expect(
    (await page.evaluate(() => window.__cad3dGeo.subObject().mode)) === true,
    '子对象模式已开启',
  )
  expect(
    (await gumballEnabled()) === true && (await gumball()) === null,
    '子对象模式下 Gumball 仍隐藏（开关值不改变该规则）',
  )
  await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(false))
  await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(true))
  await wait(350)
  expect((await gumball()) === null, '子对象模式下关→开仍不显示 Gumball')
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(false))
  await wait(450)
  expect((await gumball()) !== null, '退出子对象模式后按开关值重建 Gumball')
  await shot('p270-02-subobject-hidden.png')

  /* ───────── ⑥ 持久化：关闭刷新仍关；打开刷新仍开 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(false))
  await wait(350)
  expect((await rawStorage()) === 'false', '关闭状态写入 localStorage')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitLoaded()
  expect((await gumballEnabled()) === false, '刷新后保持关闭（持久化读回）')
  await page.evaluate((id) => window.__cad3dGeo.select(id), line.id)
  await wait(400)
  expect(
    (await gumball()) === null && (await selectedIds()).includes(line.id),
    '刷新后选中对象仍无手柄，选择 id 正常',
    JSON.stringify(await selectedIds()),
  )
  expect((await statusText()) === 'Gumball：关', '刷新后状态栏仍显示「Gumball：关」')
  await shot('p270-03-reload-off.png')

  await page.evaluate(() => window.__cad3dGeo.setGumballEnabled(true))
  await wait(350)
  expect((await rawStorage()) === 'true', '打开状态写入 localStorage')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitLoaded()
  expect((await gumballEnabled()) === true, '刷新后保持打开（持久化读回）')
  await page.evaluate((id) => window.__cad3dGeo.select(id), line.id)
  await wait(400)
  expect((await gumball()) !== null, '刷新后默认开：选中对象重新出现手柄')
  expect((await statusText()) === 'Gumball：开', '刷新后状态栏显示「Gumball：开」')

  /* ───────── ⑦ 回归口径：0 pageerror / 0 非预期 console error / 0 原生 dialog ───────── */
  await shot('p270-04-final.png')
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p270-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 服务已退出。
  }
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note('# P270 验收日志（Gumball 开关）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
