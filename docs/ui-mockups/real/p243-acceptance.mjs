/**
 * P243 真机验收：主题系统 T0–T3（仅 DOM UI）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p243-acceptance.mjs
 *
 * 自起演示服务（端口 5293，隔离 /tmp/p243-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 默认深色：`<html>` 与 `#root` 都是 `data-theme="dark"`，`color-scheme: dark`；
 *  ② 设置入口：文件 → 系统 → 设置，界面分组里有「主题」分区，三个选项；
 *  ③ 切浅色：data-theme/color-scheme 变 light，左/右/顶/底栏、状态栏、
 *     设置抽屉、法律声明对话框（从状态栏「法律声明」入口打开）的计算背景色
 *     都从深色变浅色；写 localStorage；
 *  ④ 刷新保持浅色，且 `<head>` 的预置脚本在模块之前设置 data-theme
 *     （首屏不闪：HTML 里 boot script 位于 style/body 之前）；
 *  ⑤ 跟随系统：设置里选「跟随系统」，emulateMedia 切换 light/dark 时
 *     matchMedia 监听立即改 data-theme；刷新后仍跟随；
 *  ⑥ 命令入口：文件 → 系统 → 主题下拉，三项、当前选中；选「深色」立即生效；
 *  ⑦ 3D 不变：切主题前后对 `.bio-cad3d-canvas` 截图像素求均值，仍是深色场景
 *     （不读/不改 canvas 代码，只比对像素）；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p243-01…07。
 *
 * 断言 ≥ 30 条。日志写 p243-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { clickCommand, activateTabForCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P243_PORT ?? 5293)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p243-arch-data'
const WORKSPACE_DIR = '/tmp/p243-arch-workspace'
const THEME_STORAGE_KEY = 'bio-ui.theme.v1'
const LOG_PATH = resolve(HERE, 'p243-verify-log.txt')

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
const getJson = (path) => requestJson(path)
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
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

/* ───────────── 计算样式采样 ───────────── */

/**
 * 读当前主题在关键表面上的计算值。
 *
 * 只读，不改 DOM：验收要证明的是"用户看到的颜色变了"，而不是"attribute
 * 变了"——只断言 attribute 会被一个没有样式覆盖的实现骗过。
 */
async function sampleTheme(page) {
  return page.evaluate(() => {
    const pick = (selector) => {
      const element = document.querySelector(selector)
      if (element === null) return null
      const style = getComputedStyle(element)
      return {
        background: style.backgroundColor,
        color: style.color,
        borderTop: style.borderTopColor,
        colorScheme: style.colorScheme,
      }
    }
    const html = document.documentElement
    const root = document.getElementById('root')
    return {
      htmlTheme: html.dataset.theme ?? null,
      rootTheme: root === null ? null : root.dataset.theme ?? null,
      htmlScheme: getComputedStyle(html).colorScheme,
      rootScheme: root === null ? null : getComputedStyle(root).colorScheme,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      left: pick('.bio-slot-left'),
      right: pick('.bio-slot-right'),
      top: pick('.bio-shell-ribbon'),
      bottom: pick('.bio-slot-bottom'),
      status: pick('.bio-status'),
      main: pick('.bio-slot-main'),
      settingsPanel: pick('.bio-settings-panel'),
      dialog: pick('.bio-dialog'),
      stored: (() => {
        try {
          return localStorage.getItem('bio-ui.theme.v1')
        } catch {
          return null
        }
      })(),
    }
  })
}

/** `rgb(r, g, b)` / `rgba(...)` → 感知亮度 0–255（简单 ITU-R BT.601）。 */
function luminance(color) {
  const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(String(color))
  if (match === null) return Number.NaN
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/** 一个表面是否"浅色"（面板/对话框在浅色主题下应接近白）。 */
function isLightSurface(sample) {
  return sample !== null && luminance(sample.background) > 200
}

/** 一个表面是否"深色"（深色主题下面板/条文应接近黑）。 */
function isDarkSurface(sample) {
  return sample !== null && luminance(sample.background) < 70
}

/* ───────────── 极简 PNG 解码（只用于 3D 像素均值） ───────────── */

/**
 * 解 Playwright 截图（8-bit RGB/RGBA、非隔行）为 `{width,height,channels,data}`。
 *
 * 为什么自己解：仓库没有图像库，验收只需要"画面平均亮度"，为这一项引入
 * 依赖不值得；PNG 的 IDAT 用 node:zlib 就能解，扫描行过滤也只有 5 种。
 */
function decodePng(buffer) {
  const signature = '89504e470d0a1a0a'
  if (buffer.subarray(0, 8).toString('hex') !== signature) {
    throw new Error('不是 PNG')
  }
  let width = 0
  let height = 0
  let bitDepth = 8
  let colorType = 6
  const idat = []
  let offset = 8
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8) throw new Error(`不支持的 PNG 位深 ${bitDepth}`)
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  if (channels === 0) throw new Error(`不支持的 PNG 颜色类型 ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(height * stride)
  let source = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[source]
    source += 1
    const rowStart = y * stride
    const previousStart = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const current = raw[source + x]
      const left = x >= channels ? out[rowStart + x - channels] : 0
      const up = y > 0 ? out[previousStart + x] : 0
      const upLeft = y > 0 && x >= channels ? out[previousStart + x - channels] : 0
      let value
      if (filter === 0) value = current
      else if (filter === 1) value = current + left
      else if (filter === 2) value = current + up
      else if (filter === 3) value = current + ((left + up) >> 1)
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
        value = current + predictor
      } else {
        throw new Error(`未知 PNG 过滤类型 ${filter}`)
      }
      out[rowStart + x] = value & 0xff
    }
    source += stride
  }
  return { width, height, channels, data: out }
}

/** 截图的平均 RGB / 亮度（0–255）。 */
function averageScreenshot(buffer) {
  const { width, height, channels, data } = decodePng(buffer)
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      const index = (y * width + x) * channels
      r += data[index]
      g += data[index + 1]
      b += data[index + 2]
      count += 1
    }
  }
  r /= count
  g /= count
  b /= count
  return { r, g, b, luminance: 0.299 * r + 0.587 * g + 0.114 * b, width, height }
}

/* ───────────── 页面辅助 ───────────── */

const navToTheme = async (page) => {
  await clickCommand(page, 'bio.file.settings')
  const drawer = page.locator('.bio-settings.is-open')
  await drawer.waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('.bio-settings-nav-item[data-section="bio.theme"]').click()
  await page.locator('#bio-settings-theme').waitFor({ state: 'visible', timeout: 10000 })
}

const closeSettings = async (page) => {
  await page.locator('.bio-settings-done').click()
  // 设置抽屉是常驻 DOM + is-open 类切换，不是挂载/卸载：等类消失而不是 detached。
  await waitUntil(
    async () => (await page.locator('.bio-settings.is-open').count()) === 0,
    '关闭设置抽屉',
    10000,
  )
}

const openThemeMenu = async (page) => {
  // 功能区只渲染当前选项卡；先切到「文件」页再点下拉按钮。
  if ((await activateTabForCommand(page, 'bio.file.theme')) !== true) {
    throw new Error('功能区找不到 bio.file.theme')
  }
  await page.locator('.bio-shell-ribbon-button[data-command="bio.file.theme"]').click()
  await page.locator('.bio-shell-ribbon-menu:not([hidden])').waitFor({ state: 'visible', timeout: 5000 })
}

const pickThemeFromMenu = async (page, label) => {
  await openThemeMenu(page)
  await page
    .locator('.bio-shell-ribbon-menu:not([hidden]) .bio-shell-ribbon-menu-item')
    .filter({ hasText: label })
    .click()
  await wait(150)
}

let browser = null
let page = null
let server = null
let fatal = null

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

  // 一个可见的 3D 对象：证明"3D 不变"时画布不是空白/纯色占位。
  const created = await postJson('/api/geo/objects', {
    kind: 'mesh',
    positionsBase64: encodeMeshPositions([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ]),
    indicesBase64: encodeMeshIndices([
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    ]),
    vertexCount: 8,
    triangleCount: 12,
  })
  expect(created.status === 200 && created.json?.ok === true, 'API 创建一个立方体（画布有内容）', created.text.slice(0, 120))

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await wait(600)

  /* ───────── ① 默认深色（无持久化） ───────── */
  const dark = await sampleTheme(page)
  note(`深色采样：${JSON.stringify({ theme: dark.htmlTheme, left: dark.left?.background, top: dark.top?.background, bottom: dark.bottom?.background, status: dark.status?.background, stored: dark.stored })}`)
  expect(dark.stored === null, '新会话没有持久化主题（走默认）', String(dark.stored))
  expect(dark.htmlTheme === 'dark', '<html data-theme="dark">', String(dark.htmlTheme))
  expect(dark.rootTheme === 'dark', '#root data-theme="dark"', String(dark.rootTheme))
  expect(dark.htmlScheme.includes('dark'), 'html color-scheme 含 dark', dark.htmlScheme)
  expect(dark.rootScheme.includes('dark'), '#root color-scheme 含 dark', String(dark.rootScheme))
  expect(isDarkSurface(dark.left), '深色：左栏是深色面板', String(dark.left?.background))
  expect(isDarkSurface(dark.right), '深色：右栏是深色面板', String(dark.right?.background))
  expect(isDarkSurface(dark.top), '深色：功能区（顶栏）是深色', String(dark.top?.background))
  expect(isDarkSurface(dark.bottom), '深色：底栏是深色面板', String(dark.bottom?.background))
  expect(isDarkSurface(dark.status), '深色：状态栏是深色', String(dark.status?.background))
  await page.screenshot({ path: resolve(HERE, 'p243-01-dark.png') })
  note('截图 p243-01-dark.png')

  /* ───────── ② 设置入口 + 主题分区 ───────── */
  await navToTheme(page)
  expect(true, '设置 → 界面分组里有「主题」分区')
  const themeSelect = page.locator('#bio-settings-theme')
  const optionLabels = await themeSelect.locator('option').allTextContents()
  expect(optionLabels.join('|') === '深色|浅色|跟随系统', '主题下拉三个选项（深色/浅色/跟随系统）', optionLabels.join('|'))
  expect((await themeSelect.inputValue()) === 'dark', '主题下拉回填当前偏好 dark', await themeSelect.inputValue())
  expect(isDarkSurface((await sampleTheme(page)).settingsPanel), '深色：设置抽屉面板是深色')

  /* ───────── ③ 切浅色：各主要表面变色 ───────── */
  const beforeDark = await sampleTheme(page)
  await themeSelect.selectOption('light')
  await waitUntil(
    async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
    '切到浅色',
    10000,
  )
  await wait(200)
  const light = await sampleTheme(page)
  note(`浅色采样：${JSON.stringify({ theme: light.htmlTheme, left: light.left?.background, top: light.top?.background, bottom: light.bottom?.background, status: light.status?.background, stored: light.stored })}`)
  expect(light.htmlTheme === 'light', '<html data-theme="light">', String(light.htmlTheme))
  expect(light.rootTheme === 'light', '#root data-theme="light"', String(light.rootTheme))
  expect(light.htmlScheme.includes('light'), 'html color-scheme 含 light', light.htmlScheme)
  expect(light.rootScheme.includes('light'), '#root color-scheme 含 light', String(light.rootScheme))
  expect(light.stored === 'light', '切换后写 localStorage', String(light.stored))
  expect(isLightSurface(light.left), '浅色：左栏变浅', String(light.left?.background))
  expect(isLightSurface(light.right), '浅色：右栏变浅', String(light.right?.background))
  expect(isLightSurface(light.top), '浅色：功能区（顶栏）变浅', String(light.top?.background))
  expect(isLightSurface(light.bottom), '浅色：底栏变浅', String(light.bottom?.background))
  expect(isLightSurface(light.status), '浅色：状态栏变浅', String(light.status?.background))
  expect(isLightSurface(light.settingsPanel), '浅色：设置抽屉变浅', String(light.settingsPanel?.background))
  expect(
    luminance(light.left?.background) - luminance(beforeDark.left?.background) > 60,
    '左栏亮度变化显著（不是只改 attribute）',
    `${luminance(beforeDark.left?.background)} → ${luminance(light.left?.background)}`,
  )
  expect(
    luminance(light.top?.background) - luminance(beforeDark.top?.background) > 60,
    '功能区亮度变化显著',
    `${luminance(beforeDark.top?.background)} → ${luminance(light.top?.background)}`,
  )
  await page.screenshot({ path: resolve(HERE, 'p243-02-light-settings.png') })
  note('截图 p243-02-light-settings.png')

  /* ───────── ④ 对话框（法律声明，状态栏入口）也变色 ───────── */
  await closeSettings(page)
  const legalEntry = page.locator('[data-command="bio.legal.notice"]')
  await legalEntry.waitFor({ state: 'visible', timeout: 10000 })
  await legalEntry.click()
  const legalDialog = page.locator('[role="dialog"][data-role="legal-notice"]')
  await legalDialog.waitFor({ state: 'visible', timeout: 15000 })
  await wait(150)
  const dialogLight = await sampleTheme(page)
  expect(dialogLight.dialog !== null, '浅色：法律声明对话框已打开')
  expect(isLightSurface(dialogLight.dialog), '浅色：对话框面板是浅色', String(dialogLight.dialog?.background))
  await page.screenshot({ path: resolve(HERE, 'p243-03-dialog-light.png') })
  note('截图 p243-03-dialog-light.png')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await legalDialog.count()) === 0, 'Esc 关闭法律声明', 10000)

  /* ───────── ⑤ 3D 不变：切主题前后画布像素均值 ───────── */
  // 深色画板 -> 浅色后再截一次；两次都应是暗色场景（视口 scene.background 固定 #0b1015）。
  const canvas = page.locator('canvas.bio-cad3d-canvas')
  const lightCanvasShot = await canvas.screenshot()
  await navToTheme(page)
  await page.locator('#bio-settings-theme').selectOption('dark')
  await wait(300)
  const darkCanvasShot = await canvas.screenshot()
  const darkPixels = averageScreenshot(darkCanvasShot)
  const lightPixels = averageScreenshot(lightCanvasShot)
  note(`画布均值：深色主题 rgb(${darkPixels.r.toFixed(1)}, ${darkPixels.g.toFixed(1)}, ${darkPixels.b.toFixed(1)}) / 浅色主题 rgb(${lightPixels.r.toFixed(1)}, ${lightPixels.g.toFixed(1)}, ${lightPixels.b.toFixed(1)})`)
  expect(darkPixels.luminance < 60, '3D 视口在深色主题下仍是深色场景', darkPixels.luminance.toFixed(1))
  expect(lightPixels.luminance < 60, '3D 视口在浅色主题下仍是深色场景（canvas 不变）', lightPixels.luminance.toFixed(1))
  expect(Math.abs(darkPixels.luminance - lightPixels.luminance) < 20, '切换主题对 3D 画布平均亮度影响很小', `${darkPixels.luminance.toFixed(1)} vs ${lightPixels.luminance.toFixed(1)}`)
  await closeSettings(page)

  /* ───────── ⑥ 命令入口：主题下拉 ───────── */
  if ((await activateTabForCommand(page, 'bio.file.theme')) !== true) {
    throw new Error('功能区找不到 bio.file.theme')
  }
  await page.locator('.bio-shell-ribbon-button[data-command="bio.file.theme"]').click()
  const menu = page.locator('.bio-shell-ribbon-menu:not([hidden])')
  await menu.waitFor({ state: 'visible', timeout: 5000 })
  const menuLabels = await menu.locator('.bio-shell-ribbon-menu-item').allTextContents()
  expect(menuLabels.join('|') === '深色|浅色|跟随系统', '命令入口下拉三项', menuLabels.join('|'))
  expect(
    (await menu.locator('.bio-shell-ribbon-menu-item.is-selected').first().innerText()).trim() === '深色',
    '命令入口回显当前选中「深色」',
  )
  await menu.locator('.bio-shell-ribbon-menu-item', { hasText: '浅色' }).click()
  await waitUntil(
    async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
    '命令入口切浅色',
    10000,
  )
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="bio.file.theme"]').innerText()).includes('浅色'),
    '命令入口切浅色后按钮文字跟上',
  )
  const storedLight = await page.evaluate(() => localStorage.getItem('bio-ui.theme.v1'))
  expect(storedLight === 'light', '命令入口切换同样持久化', String(storedLight))
  await page.screenshot({ path: resolve(HERE, 'p243-04-light-command.png') })
  note('截图 p243-04-light-command.png')

  /* ───────── ⑥b 插件面板（AI 会话抽屉）也吃 token ───────── */
  await page.keyboard.press('Control+2')
  const aiDrawer = page.locator('.bio-ai-drawer')
  await aiDrawer.waitFor({ state: 'visible', timeout: 15000 })
  await wait(200)
  const aiBackground = await page.evaluate(() => {
    const element = document.querySelector('.bio-ai-drawer')
    return element === null ? null : getComputedStyle(element).backgroundColor
  })
  expect(isLightSurface({ background: aiBackground }), '浅色：AI 会话抽屉是浅色（插件面板走 token）', String(aiBackground))
  await page.screenshot({ path: resolve(HERE, 'p243-05-ai-light.png') })
  note('截图 p243-05-ai-light.png')
  await page.keyboard.press('Control+1')
  await wait(150)

  /* ───────── ⑦ 刷新保持 + 首屏不闪 ───────── */
  const html = await (await fetch(BASE)).text()
  const bootIndex = html.indexOf('localStorage.getItem')
  const styleIndex = html.indexOf('<style>')
  const bodyIndex = html.indexOf('<body>')
  expect(bootIndex > 0, 'index.html 有主题预置脚本')
  expect(bootIndex < styleIndex && bootIndex < bodyIndex, '预置脚本在样式与 body 之前（首屏不闪）', `${bootIndex}/${styleIndex}/${bodyIndex}`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await wait(500)
  const reloaded = await sampleTheme(page)
  expect(reloaded.htmlTheme === 'light', '刷新后仍是浅色（持久化生效）', String(reloaded.htmlTheme))
  expect(reloaded.stored === 'light', '刷新后 localStorage 仍是 light', String(reloaded.stored))
  expect(isLightSurface(reloaded.left), '刷新后左栏仍是浅色', String(reloaded.left?.background))
  expect(
    luminance(reloaded.bodyBackground) > 200,
    '刷新后页面底色（body）是浅色（没有深色闪烁背景）',
    reloaded.bodyBackground,
  )
  await page.screenshot({ path: resolve(HERE, 'p243-06-reloaded-light.png') })
  note('截图 p243-06-reloaded-light.png')

  /* ───────── ⑧ 跟随系统（运行时 matchMedia） ───────── */
  await navToTheme(page)
  await page.locator('#bio-settings-theme').selectOption('system')
  await page.emulateMedia({ colorScheme: 'light' })
  await waitUntil(
    async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
    'system + 系统浅色 → light',
    10000,
  )
  expect(true, '跟随系统：系统浅色时解析为 light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await waitUntil(
    async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark',
    'system + 系统深色 → dark',
    10000,
  )
  expect(true, '跟随系统：运行时系统切深色，matchMedia 监听立即生效')
  expect((await page.evaluate(() => localStorage.getItem('bio-ui.theme.v1'))) === 'system', '跟随系统偏好写入 localStorage')
  const systemDark = await sampleTheme(page)
  expect(isDarkSurface(systemDark.left), '跟随系统（深色）时左栏是深色', String(systemDark.left?.background))
  await page.emulateMedia({ colorScheme: 'light' })
  await waitUntil(
    async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
    'system 再切回浅色',
    10000,
  )
  await page.screenshot({ path: resolve(HERE, 'p243-07-system-light.png') })
  note('截图 p243-07-system-light.png')
  await closeSettings(page)

  // 刷新后仍跟随系统（emulateMedia 在同一 page 上跨导航保留）。
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await wait(500)
  expect(
    (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light',
    '刷新后仍跟随系统（system + 系统浅色 = light）',
  )

  /* ───────── ⑨ 控制台 / 原生弹窗 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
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
    if (page !== null) await page.screenshot({ path: resolve(HERE, 'p243-fatal.png') })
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
  note('# P243 验收日志（主题系统 T0–T3，仅 DOM UI）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}

/* ───────────── 网格编码 ───────────── */

function encodeMeshPositions(values) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4))
  return bytes.toString('base64')
}

function encodeMeshIndices(values) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
  return bytes.toString('base64')
}
