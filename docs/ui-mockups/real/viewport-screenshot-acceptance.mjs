/**
 * 三维视口截图真机验收（结构 / CAD3D / BIM）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/viewport-screenshot-acceptance.mjs
 *
 * 三个 profile 各起一个隔离服务，真实点击视图页「截图」并接住浏览器下载：
 *  1. 文件名前缀、时间戳、PNG 头尺寸与视口 CSS 尺寸 × DPR 一致；
 *  2. 视口根节点里的 DOM 叠加层（用一块红色测试 overlay 代替）真的进了图；
 *  3. WebGL 画面不是空图（文件大小 + 3D 视口已有内容）；
 *  4. 成功 toast 明确报告文件名；页内未出现未捕获异常。
 *
 * 这是验收脚本，不改变领域数据；截图不落库（只有 -verify-log.txt 入库）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const IFC = resolve(
  REPO,
  'packages/bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc',
)
const LOG_PATH = resolve(HERE, 'viewport-screenshot-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const check = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能仍在加载。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function startServer(port, profile, dataDir) {
  rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  const server = spawn('node', ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      FEMRS_MODULE: FEMRS,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.on('error', () => {})
  await waitUntil(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/profile`)
    return response.status === 200
  }, `${profile} 服务启动`, 60000)
  return server
}

async function stopServer(server) {
  if (server === null) return
  try {
    server.kill('SIGTERM')
  } catch {
    // 已退出
  }
  await wait(400)
  try {
    if (server.exitCode === null) server.kill('SIGKILL')
  } catch {
    // 已退出
  }
}

function pngSize(bytes) {
  if (bytes.length < 24) return null
  const signature = '89504e470d0a1a0a'
  if (bytes.subarray(0, 8).toString('hex') !== signature) return null
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

async function readPixel(page, pngBytes, x, y) {
  const base64 = pngBytes.toString('base64')
  return page.evaluate(
    async ({ data, x: px, y: py }) => {
      const image = new Image()
      const loaded = new Promise((resolveImage, rejectImage) => {
        image.onload = () => resolveImage(true)
        image.onerror = () => rejectImage(new Error('PNG decode failed'))
      })
      image.src = `data:image/png;base64,${data}`
      await loaded
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      return [...context.getImageData(px, py, 1, 1).data]
    },
    { data: base64, x, y },
  )
}

async function addTestOverlay(page, selector) {
  return page.evaluate((rootSelector) => {
    const root = document.querySelector(rootSelector)
    if (!root) return null
    const overlay = document.createElement('div')
    overlay.id = '__viewport-screenshot-probe'
    overlay.setAttribute('aria-hidden', 'true')
    overlay.style.cssText =
      'position:absolute;top:12px;right:12px;width:240px;height:40px;' +
      'z-index:2147483647;background:#ff0000;color:#fff;font:700 16px sans-serif;' +
      'display:flex;align-items:center;justify-content:center;pointer-events:none'
    root.appendChild(overlay)
    const rootRect = root.getBoundingClientRect()
    const overlayRect = overlay.getBoundingClientRect()
    return {
      cssWidth: rootRect.width,
      cssHeight: rootRect.height,
      probeX: overlayRect.left - rootRect.left + overlayRect.width / 2,
      probeY: overlayRect.top - rootRect.top + overlayRect.height / 2,
    }
  }, selector)
}

const CASES = [
  {
    name: 'struct',
    profile: 'struct',
    port: Number(process.env.BIO_SCREENSHOT_STRUCT_PORT ?? 5445),
    dataDir: '/tmp/viewport-screenshot-struct',
    rootSelector: '.bio-viewport',
    viewTab: '视图',
    command: 'struct.view.screenshot',
    async prepare(page, item) {
      await page.goto(`http://127.0.0.1:${item.port}/?workspace=concrete-frame`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      })
      await page.waitForSelector('.bio-viewport', { timeout: 60000 })
      await wait(7000)
    },
  },
  {
    name: 'cad3d',
    profile: 'modeling',
    port: Number(process.env.BIO_SCREENSHOT_CAD3D_PORT ?? 5446),
    dataDir: '/tmp/viewport-screenshot-cad3d',
    rootSelector: '.bio-cad3d-viewport',
    viewTab: '视图',
    command: 'cad3d.view.screenshot',
    async prepare(page, item) {
      await page.goto(`http://127.0.0.1:${item.port}/`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      })
      await page.waitForSelector('.bio-cad3d-viewport', { timeout: 60000 })
      await wait(2500)
      // 建一个盒子，确保截到 3D 内容；OCCT 原生 sidecar 的 503 是可选路径。
      await page.locator('.bio-shell-ribbon-tab', { hasText: '实体' }).click()
      await wait(250)
      const box = page.locator(
        '.bio-shell-ribbon-button[data-command="cad3d.create.box"]',
      )
      if ((await box.count()) > 0) {
        await box.first().click()
        await wait(1200)
      }
    },
  },
  {
    name: 'bim',
    profile: 'bim',
    port: Number(process.env.BIO_SCREENSHOT_BIM_PORT ?? 5447),
    dataDir: '/tmp/viewport-screenshot-bim',
    rootSelector: '.bio-bim-viewport',
    viewTab: '查看',
    command: 'bim.screenshot',
    async prepare(page, item) {
      await page.goto(`http://127.0.0.1:${item.port}/`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      })
      await page.waitForSelector('.bio-bim-viewport', { timeout: 60000 })
      await wait(2000)
      await page.locator('.bio-shell-ribbon-tab', { hasText: '开始' }).click()
      await wait(250)
      await page
        .locator('.bio-shell-ribbon-button[data-command="bim.import"]')
        .first()
        .click()
      await page.waitForSelector('input[placeholder="/path/to/model.ifc"]', {
        timeout: 15000,
      })
      await page
        .locator('input[placeholder="/path/to/model.ifc"]')
        .fill(IFC)
      await page.getByRole('button', { name: '导入', exact: true }).click()
      await wait(5000)
    },
  },
]

const browser = await chromium.launch({ headless: true, executablePath: CHROME })
let failed = 0
try {
  for (const item of CASES) {
    note(`\n── ${item.name}（${item.profile}）──`)
    const server = await startServer(item.port, item.profile, item.dataDir)
    const page = await browser.newPage({
      viewport: { width: 1500, height: 950 },
      acceptDownloads: true,
    })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`)
    })
    try {
      await item.prepare(page, item)
      const overlay = await addTestOverlay(page, item.rootSelector)
      check(overlay !== null, `${item.name} 视口根节点可见`)
      if (overlay === null) continue

      await page.locator('.bio-shell-ribbon-tab', { hasText: item.viewTab }).click()
      await wait(250)
      const button = page
        .locator(`.bio-shell-ribbon-button[data-command="${item.command}"]`)
        .first()
      check((await button.count()) === 1, `${item.name} 视图页存在截图命令`)
      const disabled = await button.getAttribute('aria-disabled').catch(() => null)
      check(disabled !== 'true', `${item.name} 截图命令当前可用`, String(disabled))

      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 30000 }),
        button.click(),
      ])
      const suggested = download.suggestedFilename()
      check(
        new RegExp(`^BiO-${item.name}-\\d{8}-\\d{6}\\.png$`).test(suggested),
        `${item.name} 截图文件名带前缀与时间戳`,
        suggested,
      )
      const pngPath = await download.path()
      const bytes = readFileSync(pngPath)
      const size = pngSize(bytes)
      check(size !== null, `${item.name} 下载文件是 PNG`)
      if (size === null) continue
      const dpr = await page.evaluate(() => Math.min(devicePixelRatio || 1, 2))
      const expectedWidth = Math.round(overlay.cssWidth * dpr)
      const expectedHeight = Math.round(overlay.cssHeight * dpr)
      check(
        size.width === expectedWidth && size.height === expectedHeight,
        `${item.name} 截图尺寸 = 视口 CSS 尺寸 × DPR`,
        `${size.width}×${size.height} vs ${expectedWidth}×${expectedHeight}`,
      )
      check(bytes.length > 20000, `${item.name} 截图不是空图`, String(bytes.length))
      // 采样测试 overlay 中心：DOM 叠加层必须进入 PNG。
      const scaleX = size.width / overlay.cssWidth
      const scaleY = size.height / overlay.cssHeight
      const pixel = await readPixel(
        page,
        bytes,
        Math.round(overlay.probeX * scaleX),
        Math.round(overlay.probeY * scaleY),
      )
      check(
        pixel[0] > 200 && pixel[1] < 80 && pixel[2] < 80 && pixel[3] > 200,
        `${item.name} DOM 叠加层进入截图`,
        pixel.join(','),
      )
      const toastText = await waitUntil(async () => {
        const text = await page
          .locator('.bio-toast')
          .evaluateAll((nodes) => nodes.map((node) => node.textContent ?? '').join(' '))
        return text.includes('截图已保存') ? text : ''
      }, `${item.name} 截图回执`, 10000)
      check(toastText.includes('截图已保存'), `${item.name} 截图成功回执`, toastText.slice(0, 120))
      check(
        !toastText.includes('叠加层降级'),
        `${item.name} 未走叠加层降级路径`,
      )
      const realErrors = pageErrors.filter(
        (message) => !/503 \(Service Unavailable\)/.test(message),
      )
      check(realErrors.length === 0, `${item.name} 0 pageerror / 0 非预期 console error`, realErrors.slice(0, 2).join(' | '))
    } catch (error) {
      check(false, `${item.name} 验收流程`, error instanceof Error ? error.message : String(error))
    } finally {
      await page.close().catch(() => {})
      await stopServer(server)
    }
  }
  const passed = checks.filter((item) => item.pass).length
  note(`\n合计：${passed}/${checks.length} 通过`)
  if (passed !== checks.length) failed = 1
} finally {
  await browser.close()
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
}
process.exit(failed)
