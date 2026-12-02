/**
 * P316 真机验收：标签页统一 + 图层行内编辑（Rhino 风格）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p316-acceptance.mjs
 *
 * 自起三个演示服务（三维建模 / 二维绘图 / 结构设计），隔离 /tmp/p316-acc-*，
 * 在真实 Chromium 里逐项断言：
 *  - 四类标签（功能区/左栏/右栏/底栏）在三维 profile 下 computed style 一致；
 *  - 二维布局页签、结构属性页签、结构底栏页签同一套 28px/12.5px/2px 下划线；
 *  - 深浅色主题下标签度量不变、激活色跟随 token；
 *  - 三维图层：行内改名（Enter/blur/Esc）、空名/重名原地报错不写文档、
 *    行内色板改色、eye/锁定/当前、选中与滚动/展开状态保持；
 *  - 二维图层：行内改名/颜色/可见性/当前、空名/重名原地报错、滚动保持；
 *  - 删除图层仍走确认对话框；
 *  - 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 截图 p316-*.png；日志 p316-verify-log.txt。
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
const DRAFT_MODULE =
  process.env.DRAFT_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DXF_MODULE =
  process.env.DXF_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p316-verify-log.txt')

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

/** `rgb(r, g, b)` → `#rrggbb`（色板按钮读 computed 值，store 里是 token 的 hex）。 */
function rgbToHex(value) {
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(String(value))
  if (match === null) return String(value).toLowerCase()
  const toHex = (part) => Number(part).toString(16).padStart(2, '0')
  return `#${toHex(match[1])}${toHex(match[2])}${toHex(match[3])}`
}

/** token 值（#rrggbb）→ 计算样式的 `rgb(r, g, b)`，用于和 computed color 对比。 */
function normalizeColor(value) {
  const text = String(value).trim().toLowerCase()
  const hex = /^#([0-9a-f]{6})$/.exec(text)
  if (hex === null) return text
  const number = Number.parseInt(hex[1], 16)
  return `rgb(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255})`
}

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 120) {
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

async function findFreePort() {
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

const errors = []
const nativeDialogs = []

/** 起一个 profile 的演示服务；返回 base/stop。 */
async function startProfile(profile) {
  const port = await findFreePort()
  const dataDir = `/tmp/p316-acc-${profile}-data`
  const workspaceDir = `/tmp/p316-acc-${profile}-ws`
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  mkdirSync(workspaceDir, { recursive: true })
  const lines = []
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: profile,
  }
  if (profile === 'cad-only') env['DRAFT_MODULE'] = DRAFT_MODULE
  if (profile === 'arch-scheme' || profile === 'cad-only') env['DXF_MODULE'] = DXF_MODULE
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  const base = `http://127.0.0.1:${port}/`
  await waitUntil(
    async () => {
      try {
        const response = await fetch(`${base}api/profile`)
        return response.ok
      } catch {
        return false
      }
    },
    `${profile} 演示服务就绪`,
    180000,
    250,
  )
  const stop = async () => {
    child.kill('SIGTERM')
    await Promise.race([
      new Promise((resolveExit) => child.once('exit', resolveExit)),
      wait(5000).then(() => child.kill('SIGKILL')),
    ])
    if (child.exitCode !== null && child.exitCode !== 0) {
      note(`（${profile} 服务退出码 ${child.exitCode}；最后日志：${lines.slice(-3).join(' | ')}）`)
    }
  }
  return { base, stop }
}

/** 打开一页并挂上错误/原生 dialog 收集器。 */
async function openPage(browser, base, waitFor) {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.message())
    await dialog.dismiss()
  })
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    // 演示服务在没配 AI Key 时会有一次 503（既有行为），不是本页面的回归。
    if (/Failed to load resource: the server responded with a status of 503/.test(text)) return
    errors.push(`console: ${text}`)
  })
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  if (typeof waitFor === 'function') await waitFor(page)
  return page
}

/** 取一组标签按钮的 computed style（忽略不可见按钮）。 */
async function tabMetrics(page, selector) {
  return await page.evaluate((css) => {
    return [...document.querySelectorAll(css)]
      .filter((element) => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      .map((element) => {
        const style = getComputedStyle(element)
        return {
          text: (element.textContent ?? '').trim(),
          height: style.height,
          fontSize: style.fontSize,
          padding: style.padding,
          radius: style.borderRadius,
          borderBottomWidth: style.borderBottomWidth,
          borderBottomColor: style.borderBottomColor,
          color: style.color,
          background: style.backgroundColor,
          isActive: element.classList.contains('is-active'),
          hasSharedClass: element.classList.contains('bio-tab'),
        }
      })
  }, selector)
}

async function barGap(page, selector) {
  return await page.evaluate((css) => {
    const element = document.querySelector(css)
    return element === null ? null : getComputedStyle(element).gap
  }, selector)
}

function assertTabSet(label, metrics) {
  expect(metrics.length > 0, `${label}：存在标签`, String(metrics.length))
  expect(metrics.every((tab) => tab.hasSharedClass), `${label}：全部使用 .bio-tab 共享组件类`, JSON.stringify(metrics.map((tab) => tab.hasSharedClass)))
  expect(metrics.every((tab) => tab.height === '28px'), `${label}：标签高度统一 28px`, JSON.stringify([...new Set(metrics.map((tab) => tab.height))]))
  expect(metrics.every((tab) => tab.fontSize === '12.5px'), `${label}：字号统一 12.5px`, JSON.stringify([...new Set(metrics.map((tab) => tab.fontSize))]))
  expect(metrics.every((tab) => tab.padding === '0px 12px'), `${label}：横向内边距统一 0 12px`, JSON.stringify([...new Set(metrics.map((tab) => tab.padding))]))
  expect(metrics.every((tab) => tab.radius === '0px'), `${label}：圆角统一 0px`, JSON.stringify([...new Set(metrics.map((tab) => tab.radius))]))
  expect(metrics.every((tab) => tab.borderBottomWidth === '2px'), `${label}：下划线统一 2px`, JSON.stringify([...new Set(metrics.map((tab) => tab.borderBottomWidth))]))
  const active = metrics.find((tab) => tab.isActive)
  if (active !== undefined) {
    expect(active.borderBottomColor !== 'rgba(0, 0, 0, 0)', `${label}：激活项有可见下划线`, active.borderBottomColor)
  }
}

async function themeProbe(page, scheme) {
  await page.emulateMedia({ colorScheme: scheme })
  await page.evaluate(() => localStorage.removeItem('bio-ui.theme.v1'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, `${scheme} 主题功能区装配`)
  await wait(800)
  const probe = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.bio-shell-ribbon-tab')]
    const active = tabs.find((tab) => tab.classList.contains('is-active')) ?? tabs[0]
    const style = active === undefined ? null : getComputedStyle(active)
    const root = document.querySelector('.bio-root')
    const rootStyle = getComputedStyle(root ?? document.documentElement)
    return {
      theme: document.documentElement.getAttribute('data-theme'),
      height: style?.height ?? null,
      fontSize: style?.fontSize ?? null,
      activeColor: style?.color ?? null,
      accent: rootStyle.getPropertyValue('--bio-accent').trim(),
      accentText: rootStyle.getPropertyValue('--bio-accent-text-strong').trim(),
    }
  })
  return probe
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
let server = null
try {
  /* ═════════════════════ 1. 三维建模（标签 + 图层） ═════════════════════ */
  server = await startProfile('arch-scheme')
  const base3d = server.base
  const page = await openPage(browser, base3d, async (target) => {
    await waitUntil(
      async () => await target.evaluate(() => window.__cad3dGeo?.state?.().loaded === true),
      '三维文档装载',
      120000,
    )
    await waitUntil(async () => (await target.locator('[data-browser-tab]').count()) > 0, '左栏项目浏览器装配')
    await wait(600)
  })

  const ribbon = await tabMetrics(page, '.bio-shell-ribbon-tab')
  const leftTabs = await tabMetrics(page, '[data-browser-tab]')
  const rightTabs = await tabMetrics(page, '[data-slot="right"] .bio-slot-tabs .bio-tab')
  const dockTabs = await tabMetrics(page, '.bio-dock-tab')
  assertTabSet('三维·功能区', ribbon)
  assertTabSet('三维·左栏', leftTabs)
  assertTabSet('三维·右栏', rightTabs)
  assertTabSet('三维·底栏', dockTabs)
  expect((await barGap(page, '.bio-shell-ribbon-tabs')) === '2px', '三维·功能区标签间距 2px', String(await barGap(page, '.bio-shell-ribbon-tabs')))
  expect((await barGap(page, '.bio-browser-tabs')) === '2px', '三维·左栏标签间距 2px', String(await barGap(page, '.bio-browser-tabs')))
  expect((await barGap(page, '.bio-dock-tabs')) === '2px', '三维·底栏标签间距 2px', String(await barGap(page, '.bio-dock-tabs')))

  /* ── 深浅色：度量不变、激活色跟随 token ── */
  const darkProbe = await themeProbe(page, 'dark')
  const lightProbe = await themeProbe(page, 'light')
  expect(darkProbe.height === lightProbe.height && darkProbe.height === '28px', '深浅色标签高度一致', JSON.stringify([darkProbe.height, lightProbe.height]))
  expect(darkProbe.fontSize === lightProbe.fontSize && darkProbe.fontSize === '12.5px', '深浅色标签字号一致', JSON.stringify([darkProbe.fontSize, lightProbe.fontSize]))
  expect(darkProbe.activeColor === normalizeColor(darkProbe.accentText), '深色激活色 = --bio-accent-text-strong', JSON.stringify([darkProbe.activeColor, darkProbe.accentText]))
  expect(lightProbe.activeColor === normalizeColor(lightProbe.accentText), '浅色激活色 = --bio-accent-text-strong', JSON.stringify([lightProbe.activeColor, lightProbe.accentText]))
  expect(darkProbe.activeColor !== lightProbe.activeColor, '深浅色激活色随 token 变化', JSON.stringify([darkProbe.activeColor, lightProbe.activeColor]))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.evaluate(() => localStorage.removeItem('bio-ui.theme.v1'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('[data-browser-tab]').count()) > 0, '浅色主题左栏装配')
  await wait(700)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p316-tabs-light.png') })
  note('SHOT p316-tabs-light.png')

  /* ── 3D 图层行内编辑 ── */
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => localStorage.removeItem('bio-ui.theme.v1'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => await page.evaluate(() => window.__cad3dGeo?.state?.().loaded === true), '三维文档重载')
  await wait(700)
  const geo = (fn, arg) => page.evaluate(fn, arg)
  const layerSetup = await geo(async () => {
    const tool = window.__cad3dGeo
    await tool.session.create({ kind: 'line', start: [0, 0, 0], end: [2, 0, 0] })
    await tool.session.createLayer({ name: 'P316-A', color: '#112233' })
    await tool.session.createLayer({ name: 'P316-B', color: '#445566' })
    document.querySelector('[data-browser-tab="layers"]')?.click()
    const layers = tool.state().document.layers.map((layer) => ({ id: layer.id, name: layer.name }))
    return {
      layers,
      a: layers.find((layer) => layer.name === 'P316-A')?.id,
      b: layers.find((layer) => layer.name === 'P316-B')?.id,
      objectId: tool.state().document.objects[0]?.id,
    }
  })
  expect(layerSetup.a !== undefined && layerSetup.b !== undefined, '三维：创建两个可编辑图层', JSON.stringify(layerSetup.layers))
  const layerName = (id) =>
    geo((layerId) => window.__cad3dGeo.state().document.layers.find((layer) => layer.id === layerId)?.name, id)
  const layerOf = (id) =>
    geo((layerId) => window.__cad3dGeo.state().document.layers.find((layer) => layer.id === layerId), id)
  const visibleDialogs = (target = page) =>
    target.evaluate(
      () =>
        [...document.querySelectorAll('[role="dialog"]')].filter((dialog) => {
          const rect = dialog.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0 && getComputedStyle(dialog).display !== 'none'
        }).length,
    )

  const dblLayer = (id) =>
    page.evaluate((layerId) => {
      document.querySelector(`[data-geo-layer-id="${layerId}"]`)?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    }, id)
  const clickLayerControl = (id, action) =>
    page.evaluate(
      ({ layerId, control }) => {
        document.querySelector(`[data-geo-layer-id="${layerId}"] [data-layer-${control}]`)?.click()
      },
      { layerId: id, control: action },
    )

  // 双击进入编辑（不弹对话框）
  await dblLayer(layerSetup.a)
  await wait(250)
  expect((await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).count()) === 1, '三维：双击图层名出现行内输入', '')
  expect((await visibleDialogs()) === 0, '三维：行内编辑不弹平台对话框', String(await visibleDialogs()))

  // 空名：原地报错、不写文档
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).fill('')
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).press('Enter')
  await wait(250)
  expect((await page.locator('[data-layer-inline-error]:visible').count()) > 0, '三维：空图层名原地报错', '')
  expect((await layerName(layerSetup.a)) === 'P316-A', '三维：空名校验失败不写文档', String(await layerName(layerSetup.a)))
  expect((await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).count()) === 1, '三维：校验失败后编辑框保留', '')

  // 重名：原地报错、不写文档
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).fill('P316-B')
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).press('Enter')
  await wait(350)
  expect((await page.locator('[data-layer-inline-error]:visible').count()) > 0, '三维：重名原地报错', '')
  expect((await layerName(layerSetup.a)) === 'P316-A' && (await layerName(layerSetup.b)) === 'P316-B', '三维：重名校验失败零写入', JSON.stringify([await layerName(layerSetup.a), await layerName(layerSetup.b)]))

  // Enter 提交
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).fill('P316-A1')
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).press('Enter')
  await wait(650)
  expect((await layerName(layerSetup.a)) === 'P316-A1', '三维：Enter 提交图层改名', String(await layerName(layerSetup.a)))

  // Esc 取消
  await dblLayer(layerSetup.b)
  await wait(250)
  await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).fill('P316-NOPE')
  await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).press('Escape')
  await wait(400)
  expect((await layerName(layerSetup.b)) === 'P316-B', '三维：Esc 取消改名', String(await layerName(layerSetup.b)))
  expect((await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).count()) === 0, '三维：Esc 后关闭编辑框', '')

  // blur 提交
  await dblLayer(layerSetup.b)
  await wait(250)
  await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).fill('P316-B1')
  await page.locator(`[data-geo-layer-id="${layerSetup.a}"] .bio-geo-layer-name`).click()
  await wait(700)
  expect((await layerName(layerSetup.b)) === 'P316-B1', '三维：blur 提交改名', String(await layerName(layerSetup.b)))

  // 行内色板（非模态）
  await clickLayerControl(layerSetup.a, 'action="color"')
  await wait(300)
  expect((await page.locator('[data-layer-palette]').count()) === 1, '三维：点色块出现行内色板', '')
  expect((await page.locator('[data-layer-inline-color]').count()) === 1, '三维：色板含自定义取色控件', '')
  expect((await visibleDialogs()) === 0, '三维：改色不弹模态对话框', String(await visibleDialogs()))
  const swatchColor = await page.evaluate(() => {
    const swatch = document.querySelectorAll('[data-layer-palette] .bio-geo-palette-swatch')[1]
    return swatch === undefined ? '' : getComputedStyle(swatch).backgroundColor
  })
  await page.evaluate(() => {
    document.querySelectorAll('[data-layer-palette] .bio-geo-palette-swatch')[1]?.click()
  })
  await wait(700)
  expect((await layerOf(layerSetup.a))?.color === rgbToHex(swatchColor), '三维：色板预设写入图层颜色', JSON.stringify([swatchColor, (await layerOf(layerSetup.a))?.color]))
  // 预设选择后色板关闭；再次打开，验证自定义取色。
  await clickLayerControl(layerSetup.a, 'action="color"')
  await wait(300)
  const customColor = await page.evaluate(() => {
    const input = document.querySelector('[data-layer-inline-color]')
    if (input === null) return ''
    input.value = '#00ff88'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return '#00ff88'
  })
  await wait(700)
  expect((await layerOf(layerSetup.a))?.color === customColor, '三维：自定义取色写入图层颜色', String((await layerOf(layerSetup.a))?.color))

  // eye / lock / current
  await clickLayerControl(layerSetup.b, 'toggle="visible"')
  await wait(500)
  expect((await layerOf(layerSetup.b))?.visible === false, '三维：eye 隐藏图层', String((await layerOf(layerSetup.b))?.visible))
  await clickLayerControl(layerSetup.b, 'toggle="visible"')
  await wait(500)
  expect((await layerOf(layerSetup.b))?.visible === true, '三维：再次 eye 恢复显示', String((await layerOf(layerSetup.b))?.visible))
  await clickLayerControl(layerSetup.b, 'toggle="lock"')
  await wait(500)
  expect((await layerOf(layerSetup.b))?.locked === true, '三维：锁定图层', String((await layerOf(layerSetup.b))?.locked))
  await clickLayerControl(layerSetup.b, 'toggle="lock"')
  await wait(500)
  expect((await layerOf(layerSetup.b))?.locked === false, '三维：解锁图层', String((await layerOf(layerSetup.b))?.locked))
  await clickLayerControl(layerSetup.b, 'action="current"')
  await wait(500)
  expect((await geo(() => window.__cad3dGeo.state().document.currentLayerId)) === layerSetup.b, '三维：设为当前图层', String(await geo(() => window.__cad3dGeo.state().document.currentLayerId)))

  // 选中保持
  const selectedBefore = await geo(async (objectId) => {
    window.__cad3dGeo.session.select(objectId)
    return window.__cad3dGeo.state().selectedIds
  }, layerSetup.objectId)
  await dblLayer(layerSetup.a)
  await wait(250)
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).fill('P316-A2')
  await page.locator(`[data-layer-inline-name="${layerSetup.a}"]`).press('Enter')
  await wait(600)
  const selectedAfter = await geo(() => window.__cad3dGeo.state().selectedIds)
  expect(JSON.stringify(selectedBefore) === JSON.stringify(selectedAfter) && selectedAfter.length === 1, '三维：改名后选择不丢', JSON.stringify([selectedBefore, selectedAfter]))

  // 删除仍确认
  await page.evaluate((layerId) => {
    document.querySelector(`[data-geo-layer-id="${layerId}"] [data-layer-action="delete"]`)?.click()
  }, layerSetup.a)
  await wait(500)
  expect((await visibleDialogs()) > 0, '三维：删除图层仍弹确认对话框', String(await visibleDialogs()))
  await page.keyboard.press('Escape')
  await wait(400)

  // 滚动保持（创建足够多的图层）
  await geo(async () => {
    const tool = window.__cad3dGeo
    for (let index = 0; index < 40; index += 1) {
      await tool.session.createLayer({ name: `P316-S${index}`, color: '#334455' })
    }
  })
  await wait(1200)
  const scrollBefore = await page.evaluate(() => {
    const body = document.querySelector('.bio-browser-body')
    body.scrollTop = 260
    return body.scrollTop
  })
  const targetId = await geo(() => window.__cad3dGeo.state().document.layers.find((layer) => layer.name === 'P316-S20')?.id)
  await dblLayer(targetId)
  await wait(250)
  await page.locator(`[data-layer-inline-name="${targetId}"]`).fill('P316-S20改')
  await page.locator(`[data-layer-inline-name="${targetId}"]`).press('Enter')
  await wait(800)
  const scrollAfter = await page.evaluate(() => document.querySelector('.bio-browser-body').scrollTop)
  expect(Math.abs(scrollAfter - scrollBefore) <= 2, '三维：改名后滚动位置保持', JSON.stringify([scrollBefore, scrollAfter]))

  // 展开状态保持：模型页收起一个图层后改名，返回模型页仍收起。
  await page.evaluate(() => document.querySelector('[data-browser-tab="model"]')?.click())
  await wait(500)
  const collapseBefore = await page.evaluate((layerId) => {
    const head = document.querySelector(`[data-browser-layer-group="${layerId}"]`)
    if (head === null) return { rows: -1, collapsed: false }
    const rows = document.querySelectorAll('[data-geo-object]').length
    head.click()
    return { rows, collapsed: true }
  }, layerSetup.layers[0].id)
  await wait(400)
  const collapsedRows = await page.evaluate(() => document.querySelectorAll('[data-geo-object]').length)
  await page.evaluate(() => document.querySelector('[data-browser-tab="layers"]')?.click())
  await wait(400)
  await dblLayer(layerSetup.b)
  await wait(250)
  await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).fill('P316-B2')
  await page.locator(`[data-layer-inline-name="${layerSetup.b}"]`).press('Enter')
  await wait(700)
  await page.evaluate(() => document.querySelector('[data-browser-tab="model"]')?.click())
  await wait(500)
  const collapsedAfter = await page.evaluate(() => document.querySelectorAll('[data-geo-object]').length)
  expect(collapseBefore.rows > 0 && collapsedRows < collapseBefore.rows, '三维：模型页可收起图层（前置）', JSON.stringify([collapseBefore.rows, collapsedRows]))
  expect(collapsedAfter === collapsedRows, '三维：改名后图层展开/收起状态保持', JSON.stringify([collapsedRows, collapsedAfter]))

  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p316-3d-tabs-layers.png') })
  note('SHOT p316-3d-tabs-layers.png')
  await page.close()
  await server.stop()
  server = null

  /* ═════════════════════ 2. 二维绘图（标签 + 图层） ═════════════════════ */
  server = await startProfile('cad-only')
  const page2 = await openPage(browser, server.base, async (target) => {
    await waitUntil(
      async () => await target.evaluate(() => window.__draftViewportApi?.commandState?.().drawingLoaded === true),
      '二维图纸装载',
      120000,
    )
    await waitUntil(async () => (await target.locator('[data-role="cad-layer-list"] .bio-cad-layer-row').count()) >= 3, '二维图层面板装配')
    await wait(600)
  })
  const cadView = (fn, arg) => page2.evaluate(fn, arg)
  const cadLayers = () => cadView(() => window.__draftViewportApi.layers())
  const cadLayerNames = async () => (await cadLayers()).layers.map((layer) => layer.name)
  const cadRibbon = await tabMetrics(page2, '.bio-shell-ribbon-tab')
  const cadSpace = await tabMetrics(page2, '.bio-cad-space-tab')
  const cadRight = await tabMetrics(page2, '[data-slot="right"] .bio-slot-tabs .bio-tab')
  const cadDock = await tabMetrics(page2, '.bio-dock-tab')
  assertTabSet('二维·功能区', cadRibbon)
  assertTabSet('二维·布局页签', cadSpace)
  assertTabSet('二维·右栏', cadRight)
  assertTabSet('二维·底栏', cadDock)

  const cadRow = (name) => page2.locator(`.bio-cad-layer-row[data-layer="${name}"]`).first()
  const cadDbl = async (name) => {
    await cadRow(name).locator('.bio-cad-layer-name').dblclick()
    await wait(250)
  }
  const cadInlineName = () => page2.locator('[data-layer-inline-name]').first()
  expect((await page2.locator('.bio-cad-layer-row').count()) >= 3, '二维：图层面板列出图层行', String(await page2.locator('.bio-cad-layer-row').count()))
  expect((await page2.locator('.bio-cad-layer-eye').count()) > 0 && (await page2.locator('.bio-cad-layer-swatch').count()) > 0 && (await page2.locator('.bio-cad-layer-current').count()) > 0, '二维：图层行有 eye/色块/当前层控件', '')

  // 空名 / 重名：原地报错且不写文档
  const namesBeforeInvalid = await cadLayerNames()
  await cadDbl('轴网')
  await cadInlineName().fill('')
  await cadInlineName().press('Enter')
  await wait(250)
  expect((await page2.locator('[data-layer-inline-error]:visible').count()) > 0, '二维：空图层名原地报错', '')
  expect(JSON.stringify(await cadLayerNames()) === JSON.stringify(namesBeforeInvalid), '二维：空名校验失败不写文档', JSON.stringify(await cadLayerNames()))
  await cadInlineName().fill('梁')
  await cadInlineName().press('Enter')
  await wait(350)
  expect((await page2.locator('[data-layer-inline-error]:visible').count()) > 0, '二维：重名原地报错', '')
  expect(JSON.stringify(await cadLayerNames()) === JSON.stringify(namesBeforeInvalid), '二维：重名校验失败零写入', JSON.stringify(await cadLayerNames()))

  // Enter 提交 + 图元归属同步
  await page2.evaluate(() => window.__draftViewportApi.selectByIndex(0))
  await wait(200)
  const layerOfSelectedBefore = await cadView(() => window.__draftViewportApi.selectionInfo().entities[0]?.layer)
  await cadInlineName().fill('轴网P316')
  await cadInlineName().press('Enter')
  await wait(600)
  expect((await cadLayerNames()).includes('轴网P316'), '二维：Enter 提交图层改名', JSON.stringify(await cadLayerNames()))
  const layerOfSelectedAfter = await cadView(() => window.__draftViewportApi.selectionInfo().entities[0]?.layer)
  expect(layerOfSelectedBefore === '轴网' && layerOfSelectedAfter === '轴网P316', '二维：改名同步图元归属', JSON.stringify([layerOfSelectedBefore, layerOfSelectedAfter]))
  const countsAfterRename = (await cadLayers()).layers.find((layer) => layer.name === '轴网P316')?.count
  expect(countsAfterRename === 16, '二维：改名不丢图层对象数', String(countsAfterRename))

  // Esc 取消
  await cadDbl('标注')
  await cadInlineName().fill('标注NOPE')
  await cadInlineName().press('Escape')
  await wait(350)
  expect((await cadLayerNames()).includes('标注'), '二维：Esc 取消改名', JSON.stringify(await cadLayerNames()))
  expect((await page2.locator('[data-layer-inline-name]').count()) === 0, '二维：Esc 后关闭编辑框', '')

  // blur 提交
  await cadDbl('柱')
  await cadInlineName().fill('柱P316')
  await page2.locator('.bio-cad-layer-row[data-layer="轴网P316"] .bio-cad-layer-name').click()
  await wait(650)
  expect((await cadLayerNames()).includes('柱P316'), '二维：blur 提交改名', JSON.stringify(await cadLayerNames()))

  // 行内色板
  await cadRow('轴网P316').locator('[data-layer-action="color"]').click()
  await wait(300)
  expect((await page2.locator('[data-layer-palette]').count()) === 1, '二维：点色块出现行内色板', '')
  expect((await page2.locator('[data-layer-inline-color]').count()) === 1, '二维：色板含自定义取色控件', '')
  expect((await visibleDialogs(page2)) === 0, '二维：改色不弹模态对话框', String(await visibleDialogs(page2)))
  await page2.locator('[data-layer-palette] .bio-cad-palette-swatch').nth(1).click()
  await wait(600)
  const cadColor = (await cadLayers()).layers.find((layer) => layer.name === '轴网P316')?.color
  expect(typeof cadColor === 'string' && cadColor !== '', '二维：色板写入图层显示色', String(cadColor))

  // eye / current
  await cadRow('轴网P316').locator('[data-layer-toggle="visible"]').click()
  await wait(450)
  expect((await cadLayers()).layers.find((layer) => layer.name === '轴网P316')?.visible === false, '二维：eye 隐藏图层', '')
  await cadRow('轴网P316').locator('[data-layer-toggle="visible"]').click()
  await wait(450)
  expect((await cadLayers()).layers.find((layer) => layer.name === '轴网P316')?.visible === true, '二维：再次 eye 恢复显示', '')
  await cadRow('梁').locator('[data-layer-action="current"]').click()
  await wait(450)
  expect((await cadLayers()).currentLayer === '梁', '二维：设为当前图层', String((await cadLayers()).currentLayer))

  // 滚动保持（创建足够多的图层，滚动容器可能是左栏 body）
  await page2.evaluate(() => {
    const api = window.__draftViewportApi
    for (let index = 0; index < 40; index += 1) api.createLayer(`P316-S${index}`)
  })
  await wait(800)
  const cadScrollBefore = await page2.evaluate(() => {
    const root = document.querySelector('[data-role="cad-layers-panel"]')
    const scroller = root.parentElement ?? root
    scroller.scrollTop = 160
    return { top: scroller.scrollTop, max: scroller.scrollHeight - scroller.clientHeight }
  })
  await cadDbl('P316-S20')
  await cadInlineName().fill('P316-S20改')
  await cadInlineName().press('Enter')
  await wait(700)
  const cadScrollAfter = await page2.evaluate(() => {
    const root = document.querySelector('[data-role="cad-layers-panel"]')
    const scroller = root.parentElement ?? root
    return scroller.scrollTop
  })
  expect(cadScrollBefore.max > 0 && Math.abs(cadScrollAfter - cadScrollBefore.top) <= 2, '二维：改名后滚动位置保持', JSON.stringify([cadScrollBefore, cadScrollAfter]))

  await page2.screenshot({ path: resolve(SCREENSHOT_DIR, 'p316-2d-layers.png') })
  note('SHOT p316-2d-layers.png')
  await page2.close()
  await server.stop()
  server = null

  /* ═════════════════════ 3. 结构设计（标签） ═════════════════════ */
  server = await startProfile('struct')
  const page3 = await openPage(browser, server.base, async (target) => {
    await waitUntil(async () => (await target.locator('.bio-shell-ribbon-tab').count()) > 0, '结构功能区装配')
    await waitUntil(
      async () => (await target.locator('.bio-properties section[data-block]').count()) >= 3,
      '结构属性三块装配',
    )
    await wait(600)
  })
  const structRibbon = await tabMetrics(page3, '.bio-shell-ribbon-tab')
  const structRight = await tabMetrics(page3, '[data-slot="right"] .bio-slot-tabs .bio-tab')
  const structDock = await tabMetrics(page3, '.bio-dock-tab')
  assertTabSet('结构·功能区', structRibbon)
  assertTabSet('结构·右栏', structRight)
  assertTabSet('结构·底栏', structDock)

  // P338：属性面板不再有分类子标签；几何 / 物理 / 荷载三块同时可见。
  expect(
    (await page3.locator('.bio-properties-tab').count()) === 0,
    '结构：属性面板没有分类标签页（.bio-properties-tab）',
  )
  expect(
    (await page3.locator('.bio-properties [role="tablist"]').count()) === 0,
    '结构：属性面板没有 tablist',
  )
  const structBlocks = await page3
    .locator('.bio-properties section[data-block]')
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        block: node.dataset.block ?? '',
        heading: (node.querySelector('.bio-properties-block-title')?.textContent ?? '').trim(),
        height: Math.round(node.getBoundingClientRect().height),
      })),
    )
  expect(
    structBlocks.map((item) => item.block).join(',') === 'geometry,physical,loads',
    '结构：属性三块从上到下是几何 / 物理 / 荷载',
    JSON.stringify(structBlocks.map((item) => item.block)),
  )
  expect(
    structBlocks.map((item) => item.heading).join(',') === '几何,物理,荷载',
    '结构：三块小标题正确',
    JSON.stringify(structBlocks.map((item) => item.heading)),
  )
  expect(
    structBlocks.every((item) => item.height > 0),
    '结构：三块同时可见（高度 > 0）',
    JSON.stringify(structBlocks.map((item) => item.height)),
  )
  await page3.screenshot({ path: resolve(SCREENSHOT_DIR, 'p316-struct-properties.png') })
  note('SHOT p316-struct-properties.png')
  await page3.close()
  await server.stop()
  server = null

  /* ═════════════════════ 汇总 ═════════════════════ */
  expect(errors.length === 0, '0 pageerror / 0 非预期 console error', JSON.stringify(errors.slice(0, 5)))
  expect(nativeDialogs.length === 0, '0 原生 dialog', JSON.stringify(nativeDialogs.slice(0, 5)))
} finally {
  if (server !== null) await server.stop()
  await browser.close()
}

const failed = checks.filter((check) => !check.pass)
note('')
note(`P316 验收：${checks.length - failed.length}/${checks.length} PASS`)
if (failed.length > 0) {
  for (const check of failed) note(`FAIL ${check.label}：${check.detail}`)
}
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
console.log(`日志：${LOG_PATH}`)
process.exit(failed.length === 0 ? 0 : 1)
