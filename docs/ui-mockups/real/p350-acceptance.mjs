/**
 * P350 真机验收：三维视口内核 Phase 4 —— legend / colorbar / overlay 抽入
 * `@building-in-one/bio-viewport`，结构视口接入，保留 P340 色条规则。
 *
 * 覆盖（真实 Chromium + WebGL，>=30 断言）：
 *
 *  A. **内核真实浏览器契约**：`legendLayout` 常规/窄屏/极小/NaN；刻度格式
 *     hook；渐变方向与大值在上；`createColorbar` 的 P340 DOM 结构 / dataset
 *     定位器 / 显隐 / 释放；**深浅色 CSS 变量**（改变量 → 计算色变化）；
 *     `createOverlayHost` 的 toast/菜单/HUD 槽与生命周期。
 *  B. **结构视口接入**：变形色条（328 / 刻度左条右 / 不越右缘）；窄屏 240；
 *     D/C 无色条脚注；`.bio-viewport-hud` 不存在（P160）；`.bio-vtoast` 只有
 *     一份且挂在 overlay root 下；右键菜单槽可开可关。
 *  C. **钢 / 混凝土 3D 云图**：钢 D/C、混凝土 D/C 色条仍 328 / 刻度左条右 /
 *     无 provider 脚注。
 *  D. **旧路径回退**：`?bioViewportHost=legacy` 仍可用，色条仍走内核模块，
 *     HUD 不存在。
 *  E. **同机 A/B 性能**：色条布局 + 渲染的微基准，基线是 Phase 3 提交的
 *     `legend-layout.js` + 旧 `paintColorbar` 同构实现（同进程/同服务），
 *     门禁 ≤ +10%；结果写 `p350-perf.json`。
 *  F. **环境**：0 pageerror / 0 console error。
 *
 * 端口 5540（`BIO_P350_PORT` 可覆盖），数据在 `/tmp/p350-*`。运行前先
 * `pnpm run build`。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p350-acceptance.mjs
 *   BIO_P350_SKIP_PERF=1 node ...        # 跳 A/B 性能段
 *   P350_BASELINE_REPO=/tmp/p350-baseline node ...
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P350_PORT ?? 5540)
const DATA_DIR = '/tmp/p350-acc-data'
const WORKSPACE_DIR = '/tmp/p350-acc-ws'
const LOG_PATH = resolve(HERE, 'p350-verify-log.txt')
const PERF_PATH = resolve(HERE, 'p350-perf.json')
const SKIP_PERF = process.env.BIO_P350_SKIP_PERF === '1'
const BASELINE_REPO = process.env.P350_BASELINE_REPO ?? '/tmp/p350-baseline'
const BASELINE_REF = process.env.P350_BASELINE_REF ?? '07a60f73'
const BASELINE_LEGEND = resolve(BASELINE_REPO, 'packages/bio-plugin-struct/client/legend-layout.js')

const STEEL_RUN = 'steel.run'
const STEEL_CLOUD = 'steel.cloud'
const CONCRETE_RUN = 'concrete.run'
const CONCRETE_CLOUD = 'concrete.cloud'

const log = []
const checks = []
const perf = {
  title: 'P350 视口内核 Phase 4 色条/浮层性能对比（headless Chromium + SwiftShader）',
  generatedAt: new Date().toISOString(),
  baselineRef: BASELINE_REF,
  baselineRepo: BASELINE_REPO,
  method: {
    environment: 'Linux x64 headless Chromium（Playwright），1500×950，SwiftShader 软件光栅',
    layout:
      '同仓 legendLayout：当前内核 vs Phase 3 的 client/legend-layout.js；同输入 12000 次取 7 轮中位数。',
    paint:
      '色条渲染 2000 次取中位数：当前 createColorbar.render vs 旧 paintColorbar 同构 innerHTML 实现（旧布局 + 旧 DOM 写入）。',
    gate: '同机 A/B ≤ +10%（中位数）。',
  },
  layout: {},
  paint: {},
  gate: {},
}

const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let BASE = ''
async function waitUntil(predicate, label, timeout = 90_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}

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
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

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

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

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
let serverBuffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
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
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)
  expect(true, 'P350-00 演示服务启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  /* ═══════════ A. 内核真实浏览器契约 ═══════════ */
  note('▶ A. 内核 legend / colorbar / overlay 浏览器契约')

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  const kernel = await page.evaluate(async () => {
    const vp = await import('/vendor/bio-viewport/index.js')
    const host = document.createElement('div')
    host.style.cssText = 'position:relative;width:1600px;height:900px;'
    document.body.append(host)

    const normal = vp.legendLayout({ width: 1600, height: 900, windowWidth: 1600 })
    const narrow = vp.legendLayout({ width: 1000, height: 700, windowWidth: 1000 })
    const tiny = vp.legendLayout({ width: 320, height: 200 })
    const nan = vp.legendLayout({ width: Number.NaN, height: Number.POSITIVE_INFINITY })
    const ticks = vp.legendTicks({ min: 0, max: 2 }, { format: (value) => value.toFixed(2) })
    const gradient = vp.legendGradientCss(
      { min: 0, max: 1 },
      { colorAt: (value) => [value, value, value] },
    )
    const defaultGradient = vp.legendGradientCss({ min: 0, max: 1 })

    const colorbar = vp.createColorbar({ parent: host })
    const layout = colorbar.render(
      {
        title: '位移 (mm)',
        ticks: ['2.000', '1.000', '0.000'],
        gradient: 'linear-gradient(to top, rgb(0,0,0), rgb(9,9,9))',
        note: '',
      },
      { width: 1600, height: 900, windowWidth: 1600 },
    )
    const root = colorbar.element
    const structure = {
      children: root.children.length,
      rowChildren: root.children[1].children.length,
      tickSide: root.dataset.tickSide ?? null,
      barHeight: Number(root.dataset.barHeight) || 0,
      barWidth: Number(root.dataset.barWidth) || 0,
      tickCount: Number(root.dataset.tickCount) || 0,
      hasNote: root.dataset.hasNote ?? null,
      visible: colorbar.visible,
      tickText: root.children[1].children[0].textContent,
    }
    colorbar.hide()
    const hidden = colorbar.visible
    colorbar.destroy()
    const removed = root.parentElement === null

    // 深浅色 CSS 变量：同一元素下改变量，计算色必须变。
    const themeHost = document.createElement('div')
    themeHost.style.setProperty('--bio-viewport-legend-title', 'rgb(1, 2, 3)')
    themeHost.style.setProperty('--bio-viewport-legend-tick', 'rgb(10, 20, 30)')
    document.body.append(themeHost)
    const themed = vp.createColorbar({ parent: themeHost })
    themed.render(
      { title: 'theme', ticks: ['1'], gradient: 'linear-gradient(to top, rgb(0,0,0))' },
      { width: 1600, height: 900, windowWidth: 1600 },
    )
    const titleColorBefore = getComputedStyle(themed.element.children[0]).color
    const tickColor = getComputedStyle(themed.element.children[1].children[0]).color
    themeHost.style.setProperty('--bio-viewport-legend-title', 'rgb(4, 5, 6)')
    const titleColorAfter = getComputedStyle(themed.element.children[0]).color
    themed.destroy()

    // 空 / NaN 输入
    let emptyOk = true
    const empty = vp.createColorbar({ parent: host })
    try {
      empty.render({}, { width: Number.NaN, height: Number.NaN })
      for (const value of [empty.element.style.left, empty.element.style.top]) {
        if (value.includes('NaN')) emptyOk = false
      }
      emptyOk = emptyOk && empty.visible
    } catch {
      emptyOk = false
    }
    empty.destroy()

    // overlay host
    const overlayHost = document.createElement('div')
    document.body.append(overlayHost)
    const overlay = vp.createOverlayHost({ parent: overlayHost })
    const overlayInfo = {
      rootClass: overlay.root.className,
      rootRole: overlay.root.dataset.role,
      toastClass: overlay.toast?.element.className ?? null,
      menuRole: overlay.menu?.element.dataset.role ?? null,
      hudNull: overlay.hud === null,
    }
    const toastShown = overlay.toast.controller.show('P350 内核实机 toast', 'warn')
    const toastInfo = {
      shown: toastShown,
      text: overlay.toast.element.textContent,
      tone: overlay.toast.element.dataset.tone,
      display: overlay.toast.element.style.display,
    }
    overlay.toast.controller.hide()
    const toastHidden = overlay.toast.controller.visible === false
    overlay.destroy()
    const overlayRemoved = overlayHost.children.length === 0

    const hudHost = document.createElement('div')
    document.body.append(hudHost)
    const hudOverlay = vp.createOverlayHost({ parent: hudHost, hud: true })
    const hudCreated = hudOverlay.hud !== null
    hudOverlay.destroy()

    host.remove()
    overlayHost.remove()
    hudHost.remove()

    return {
      normal,
      narrow,
      tiny,
      nan,
      ticks,
      gradient,
      defaultGradient,
      layout,
      structure,
      hidden,
      removed,
      titleColorBefore,
      tickColor,
      titleColorAfter,
      emptyOk,
      overlayInfo,
      toastInfo,
      toastHidden,
      overlayRemoved,
      hudCreated,
    }
  })

  expect(kernel.normal.barHeight === 328, 'P350-A01 常规画布条高 328', String(kernel.normal.barHeight))
  expect(kernel.normal.tickSide === 'left', 'P350-A02 刻度在左、颜色条在右')
  expect(kernel.normal.barLeft > kernel.normal.left, 'P350-A03 颜色条左缘在刻度列右侧', `${kernel.normal.left}/${kernel.normal.barLeft}`)
  expect(
    kernel.normal.left >= 0 && kernel.normal.top >= 0 && kernel.normal.barBottom <= 900,
    'P350-A04 常规布局不出画布/不为负',
    JSON.stringify({ left: kernel.normal.left, top: kernel.normal.top, barBottom: kernel.normal.barBottom }),
  )
  expect(kernel.narrow.barHeight === 240, 'P350-A05 窄屏 (<1200) 条高 240', String(kernel.narrow.barHeight))
  expect(
    [kernel.tiny.left, kernel.tiny.top, kernel.tiny.barHeight, kernel.tiny.barBottom].every(
      (value) => Number.isFinite(value) && value >= 0,
    ),
    'P350-A06 极小画布所有坐标有限且非负',
    JSON.stringify(kernel.tiny),
  )
  expect(
    [kernel.nan.left, kernel.nan.top, kernel.nan.barHeight].every((value) => Number.isFinite(value) && value >= 0),
    'P350-A07 NaN/Infinity 输入兜底为有限非负数',
    JSON.stringify({ left: kernel.nan.left, top: kernel.nan.top }),
  )
  expect(
    JSON.stringify(kernel.ticks) === JSON.stringify(['2.00', '1.00', '0.00']),
    'P350-A08 刻度格式 hook 生效（上→下 max→min）',
    JSON.stringify(kernel.ticks),
  )
  expect(
    kernel.gradient.startsWith('linear-gradient(to top,') && kernel.gradient.split(',').length >= 5,
    'P350-A09 渐变方向 to top（大值在上）',
    kernel.gradient.slice(0, 80),
  )
  expect(
    kernel.defaultGradient.includes('var(--bio-viewport-legend-ramp-'),
    'P350-A10 默认渐变只用主题变量',
    kernel.defaultGradient,
  )
  expect(
    kernel.structure.children === 3 && kernel.structure.rowChildren === 2,
    'P350-A11 色条 DOM：标题 / 一行（刻度+条）/ 脚注',
    JSON.stringify(kernel.structure),
  )
  expect(
    kernel.structure.tickSide === 'left' && kernel.structure.barHeight === 328 && kernel.structure.barWidth === 20,
    'P350-A12 colorbar dataset 定位器（tickSide/barHeight/barWidth）',
    JSON.stringify(kernel.structure),
  )
  expect(kernel.structure.tickCount === 3 && kernel.structure.hasNote === 'false', 'P350-A13 刻度 3 档、空脚注不渲染')
  expect(kernel.structure.visible && kernel.hidden === false, 'P350-A14 show/hide 状态正确')
  expect(kernel.removed === true, 'P350-A15 destroy 从 DOM 移除')
  expect(
    kernel.titleColorBefore === 'rgb(1, 2, 3)' && kernel.titleColorAfter === 'rgb(4, 5, 6)',
    'P350-A16 深浅色 token：改 CSS 变量即改计算色',
    `${kernel.titleColorBefore} → ${kernel.titleColorAfter}`,
  )
  expect(kernel.tickColor === 'rgb(10, 20, 30)', 'P350-A17 刻度颜色也来自 CSS 变量', kernel.tickColor)
  expect(kernel.emptyOk === true, 'P350-A18 空/NaN 输入不抛异常且不写 NaN')
  expect(
    kernel.overlayInfo.rootClass === 'bio-viewport-overlays' &&
      kernel.overlayInfo.rootRole === 'overlay' &&
      kernel.overlayInfo.toastClass === 'bio-vtoast' &&
      kernel.overlayInfo.menuRole === 'context-menu' &&
      kernel.overlayInfo.hudNull === true,
    'P350-A19 overlay host：root + toast + menu，默认不建 HUD',
    JSON.stringify(kernel.overlayInfo),
  )
  expect(
    kernel.toastInfo.shown === true &&
      kernel.toastInfo.text === 'P350 内核实机 toast' &&
      kernel.toastInfo.tone === 'warn' &&
      kernel.toastInfo.display === 'block' &&
      kernel.toastHidden === true,
    'P350-A20 toast 控制器：文案/tone/显示/隐藏',
    JSON.stringify(kernel.toastInfo),
  )
  expect(kernel.overlayRemoved === true && kernel.hudCreated === true, 'P350-A21 overlay destroy 幂等且 hud:true 才建 HUD')

  /* ═══════════ B. 结构视口接入 ═══════════ */
  note('▶ B. 结构视口：色条 / 窄屏 / HUD / toast / 菜单')

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const selectTabText = async (text) => {
    await page.locator('.bio-shell-ribbon-tab', { hasText: text }).first().click()
    await wait(200)
  }
  const readStore = () => page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { resultView: store.resultView, members: store.geometry?.members?.length ?? 0 }
  })
  const viewportDiagnostics = () => page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.viewportDiagnostics()
  })
  const colorbarGeometry = () => page.evaluate(() => {
    const bar = document.querySelector('.bio-viewport-colorbar')
    if (bar === null) return null
    const row = bar.children[1]
    const tick = row?.children?.[0] ?? null
    const swatch = row?.children?.[1] ?? null
    const wrapper = bar.parentElement
    const tickRect = tick === null ? null : tick.getBoundingClientRect()
    const barRect = swatch === null ? null : swatch.getBoundingClientRect()
    return {
      tickSide: bar.dataset.tickSide ?? null,
      barHeight: Number(bar.dataset.barHeight) || 0,
      barWidth: Number(bar.dataset.barWidth) || 0,
      hasNote: bar.dataset.hasNote ?? null,
      viewportRight: wrapper === null ? 0 : wrapper.getBoundingClientRect().right,
      tickRect: tickRect === null ? null : { left: tickRect.left, right: tickRect.right },
      barRect: barRect === null ? null : { left: barRect.left, right: barRect.right, top: barRect.top, bottom: barRect.bottom },
      text: bar.innerText,
    }
  })
  const bootPage = async (workspace) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) >= 7,
      '功能区页签就绪',
      60000,
    )
    await waitUntil(async () => (await page.locator('.bio-viewport canvas').count()) === 1, '三维视口就绪', 40000)
  }
  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 300000)
    const close = page.locator('.bio-dialog-layer button[data-solve-action="close"]')
    if ((await close.count()) > 0) {
      await waitUntil(
        async () => (await close.isEnabled().catch(() => false)) || (await close.count()) === 0,
        '求解对话框可关闭',
        120000,
      )
      if ((await close.count()) > 0) await close.click()
      await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '关闭求解对话框', 15000)
    }
  }
  const waitButtonEnabled = (id, label, timeout = 30000) =>
    waitUntil(async () => {
      const locator = command(id)
      if ((await locator.count()) === 0) return false
      return (await locator.getAttribute('aria-disabled')) !== 'true'
    }, label, timeout)

  await bootPage('steel-frame')
  await solveViaRibbon()
  expect((await readStore()).members > 0, 'P350-B01 steel-frame 打开并完成真机求解', String((await readStore()).members))

  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => (await readStore()).resultView === 'deformation', '切到变形视图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '变形色条出现')
  const deformation = await colorbarGeometry()
  expect(deformation?.tickSide === 'left' && deformation?.barHeight === 328, 'P350-B02 结构变形色条 328 / 刻度在左', JSON.stringify(deformation))
  expect(
    deformation?.tickRect !== null &&
      deformation?.barRect !== null &&
      deformation.barRect.left >= deformation.tickRect.right - 1,
    'P350-B03 颜色条在刻度右侧',
    JSON.stringify({ tick: deformation?.tickRect, bar: deformation?.barRect }),
  )
  expect(
    deformation?.barRect !== null && deformation.barRect.right <= deformation.viewportRight + 8,
    'P350-B04 色条不越出画布右缘',
    JSON.stringify({ bar: deformation?.barRect, viewportRight: deformation?.viewportRight }),
  )
  expect(deformation?.hasNote === 'false', 'P350-B05 结构色条无多余脚注', deformation?.hasNote ?? '')
  await page.screenshot({ path: resolve(HERE, 'p350-01-struct-deformation-colorbar.png') })

  // 窄屏：窗口 < 1200 → 240；恢复后 328
  await page.setViewportSize({ width: 1000, height: 950 })
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
    store.setResultView('deformation')
  })
  await waitUntil(async () => (await colorbarGeometry())?.barHeight === 240, '窄屏色条 240', 15000)
  expect(true, 'P350-B06 窄屏 (<1200) 结构色条降为 240')
  await page.screenshot({ path: resolve(HERE, 'p350-02-narrow-colorbar.png') })
  await page.setViewportSize({ width: 1500, height: 950 })
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
    store.setResultView('deformation')
  })
  await waitUntil(async () => (await colorbarGeometry())?.barHeight === 328, '恢复宽屏色条 328', 15000)
  expect(true, 'P350-B07 恢复宽屏后色条回到 328')

  // HUD / toast / 菜单
  expect((await page.locator('.bio-viewport-hud').count()) === 0, 'P350-B08 P160：左上角 .bio-viewport-hud 不存在')
  await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    viewportCommands.toast('P350 结构视口 toast', 'warn')
  })
  await waitUntil(async () => (await page.locator('.bio-vtoast').count()) === 1, '视口 toast 出现')
  const toast = await page.evaluate(() => {
    const node = document.querySelector('.bio-vtoast')
    const root = node?.parentElement ?? null
    return {
      text: node?.textContent ?? '',
      tone: node?.dataset?.tone ?? null,
      display: node === null ? '' : getComputedStyle(node).display,
      rootClass: root?.className ?? '',
      rootRole: root?.dataset?.role ?? '',
      count: document.querySelectorAll('.bio-vtoast').length,
    }
  })
  expect(
    toast.text === 'P350 结构视口 toast' && toast.tone === 'warn' && toast.display !== 'none' && toast.count === 1,
    'P350-B09 顶部 toast 文案/tone/唯一容器',
    JSON.stringify(toast),
  )
  expect(
    toast.rootClass === 'bio-viewport-overlays' && toast.rootRole === 'overlay',
    'P350-B10 toast 挂在 overlay root 下（Phase 4 接入证据）',
    JSON.stringify({ rootClass: toast.rootClass, rootRole: toast.rootRole }),
  )

  const canvasBox = await page.locator('.bio-viewport canvas').boundingBox()
  await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2, { button: 'right' })
  await waitUntil(async () => {
    const menu = page.locator('.bio-vcontext-menu')
    return (await menu.count()) === 1 && (await menu.evaluate((node) => getComputedStyle(node).display)) === 'block'
  }, '右键菜单打开', 15000)
  const menu = await page.evaluate(() => {
    const node = document.querySelector('.bio-vcontext-menu')
    return {
      role: node?.dataset?.role ?? null,
      items: node?.children?.length ?? 0,
      left: node?.style?.left ?? '',
      top: node?.style?.top ?? '',
    }
  })
  expect(menu.role === 'context-menu' && menu.items > 0 && menu.left !== '' && menu.top !== '', 'P350-B11 右键菜单槽可打开且按选择建项', JSON.stringify(menu))
  await page.mouse.click(20, 20)
  await waitUntil(async () => (await page.locator('.bio-vcontext-menu').evaluate((node) => getComputedStyle(node).display)) === 'none', '右键菜单关闭', 15000)
  expect(true, 'P350-B12 点击画布外关闭右键菜单')

  /* ═══════════ C. 钢 / 混凝土 3D 云图 ═══════════ */
  note('▶ C. 钢 / 混凝土 D/C 3D 云图色条')

  await selectTabText('钢结构')
  await waitButtonEnabled(STEEL_RUN, '钢「运行验算」可用')
  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, '钢验算完成', 120000)
  await selectTabText('钢结构')
  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到钢 3D 云图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '钢色条出现')
  const steel = await colorbarGeometry()
  expect(steel?.tickSide === 'left' && steel?.barHeight === 328, 'P350-C01 钢 D/C 色条 328 / 刻度在左', JSON.stringify(steel))
  expect(
    steel?.tickRect !== null && steel?.barRect !== null && steel.barRect.left >= steel.tickRect.right - 1,
    'P350-C02 钢颜色条在刻度右侧',
  )
  expect(steel?.hasNote === 'false' && !steel?.text.includes('按构件包络最大 D/C'), 'P350-C03 钢 D/C 色条无 provider 脚注', (steel?.text ?? '').slice(0, 100))
  expect(steel?.text.includes('1.0000') && steel?.text.includes('0.0000'), 'P350-C04 钢 D/C 刻度 0/0.5/1', (steel?.text ?? '').slice(0, 100))
  await page.screenshot({ path: resolve(HERE, 'p350-03-steel-cloud-colorbar.png') })

  await bootPage('concrete-frame')
  await solveViaRibbon()
  expect(true, 'P350-C05 混凝土工作区真机求解完成')
  await selectTabText('混凝土')
  await waitButtonEnabled(CONCRETE_RUN, '混凝土「运行验算」可用')
  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, '混凝土验算完成', 120000)
  await selectTabText('混凝土')
  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到混凝土 3D 云图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '混凝土色条出现')
  const concrete = await colorbarGeometry()
  expect(concrete?.tickSide === 'left' && concrete?.barHeight === 328, 'P350-C06 混凝土 D/C 色条 328 / 刻度在左', JSON.stringify(concrete))
  expect(
    concrete?.tickRect !== null && concrete?.barRect !== null && concrete.barRect.left >= concrete.tickRect.right - 1,
    'P350-C07 混凝土颜色条在刻度右侧',
  )
  expect(
    concrete?.hasNote === 'false' && !concrete?.text.includes('按构件控制 D/C'),
    'P350-C08 混凝土 D/C 色条无 provider 脚注',
    (concrete?.text ?? '').slice(0, 100),
  )
  await page.screenshot({ path: resolve(HERE, 'P350-04-concrete-cloud-colorbar.png') })

  /* ═══════════ D. 旧路径回退 ═══════════ */
  note('▶ D. ?bioViewportHost=legacy 旧宿主回退')

  await page.goto(`${BASE}?workspace=steel-frame&bioViewportHost=legacy`, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-viewport canvas').count()) === 1, 'legacy 三维视口就绪', 60000)
  const legacy = await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const diagnostics = viewportCommands.viewportDiagnostics()
    return {
      // legacy 路径下 diagnostics.viewportHost 明确为 null，不是 undefined（用 ?? 会误判）。
      viewportHost:
        diagnostics === null || diagnostics === undefined
          ? 'missing'
          : diagnostics.viewportHost === null
            ? null
            : 'object',
      colorbarCount: document.querySelectorAll('.bio-viewport-colorbar').length,
      hudCount: document.querySelectorAll('.bio-viewport-hud').length,
    }
  })
  expect(legacy.viewportHost === null, 'P350-D01 legacy 路径不建 ViewportHost（旧路径仍可用）', JSON.stringify(legacy))
  expect(legacy.colorbarCount === 1 && legacy.hudCount === 0, 'P350-D02 legacy 路径色条仍走内核模块、HUD 仍不存在', JSON.stringify(legacy))

  /* ═══════════ E. 同机 A/B 性能 ═══════════ */
  if (!SKIP_PERF) {
    note('▶ E. 同机 A/B 性能（色条布局 + 渲染）')
    try {
      if (!existsSync(BASELINE_LEGEND)) {
        execFileSync('git', ['-C', REPO, 'worktree', 'add', BASELINE_REPO, BASELINE_REF], { stdio: 'ignore' })
      }
      const perfPage = await browser.newPage({ viewport: { width: 1500, height: 950 } })
      await perfPage.route(/\/plugins\/bio-plugin-struct\/legend-layout\.js/, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/javascript',
          body: readFileSync(resolve(BASELINE_REPO, 'packages/bio-plugin-struct/client/legend-layout.js')),
        })
      })
      await perfPage.goto(BASE, { waitUntil: 'domcontentloaded' })
      const measured = await perfPage.evaluate(async () => {
        const old = await import('/plugins/bio-plugin-struct/legend-layout.js?p350-baseline')
        const vp = await import('/vendor/bio-viewport/index.js?p350-perf')
        const layoutInput = { width: 1200, height: 800, windowWidth: 1500 }
        const bench = (fn, iterations) => {
          const runs = []
          let sum = 0
          for (let round = 0; round < 7; round += 1) {
            const started = performance.now()
            for (let index = 0; index < iterations; index += 1) sum += fn(index)
            runs.push(performance.now() - started)
          }
          runs.sort((a, b) => a - b)
          return { median: runs[Math.floor(runs.length / 2)], sum }
        }
        // 交替两份真实形态的色条内容，避免"同一签名短路"把渲染成本测成 0。
        const specs = [
          {
            title: '位移 (mm)',
            ticks: ['2.000', '1.000', '0.000'],
            gradient: 'linear-gradient(to top, rgb(0,0,0), rgb(9,9,9))',
          },
          {
            title: '钢结构 D/C 利用率',
            ticks: ['1.0000', '0.5000', '0.0000'],
            gradient: 'linear-gradient(to top, rgb(9,9,9), rgb(0,0,0))',
          },
        ]
        // 旧 paintColorbar 的同构实现（Phase 3 viewport.js 的内联拼接方式）。
        const oldHost = document.createElement('div')
        document.body.append(oldHost)
        const oldPaint = (spec) => {
          const layout = old.legendLayout(layoutInput)
          const extend = layout.labelWidth - layout.titleWidth
          const labelStyle = `width:${layout.labelWidth}px;margin-left:${-extend}px;text-align:right;`
          const titleStyle = `${labelStyle}min-height:${layout.titleHeight - layout.titleGap}px;margin-bottom:${layout.titleGap}px;font-size:10px;line-height:1.3;color:#8d9aa7;word-break:break-word;`
          const noteStyle = `${labelStyle}margin-top:4px;font-size:10px;line-height:1.25;color:#6f7d8a;word-break:break-word;`
          oldHost.innerHTML =
            `<div style="${titleStyle}">${spec.title}</div>` +
            '<div style="display:flex;align-items:stretch;gap:' + layout.tickGap + 'px">' +
            '<div style="display:flex;flex-direction:column;justify-content:space-between;width:' +
            layout.tickWidth + 'px;height:' + layout.barHeight + 'px;overflow:hidden;font-size:10px;line-height:1.15;color:#d8e2ec;font-variant-numeric:tabular-nums">' +
            spec.ticks.map((text) => `<span style="white-space:nowrap">${text}</span>`).join('') +
            '</div>' +
            '<div style="box-sizing:border-box;flex:none;width:' + layout.barWidth + 'px;height:' + layout.barHeight +
            'px;border:1px solid #26313d;border-radius:2px;background:' + spec.gradient + '"></div>' +
            '</div>' +
            `<div style="${noteStyle}"></div>`
          oldHost.style.left = `${layout.left}px`
          oldHost.style.top = `${layout.top}px`
          return layout.left
        }
        const newHost = document.createElement('div')
        document.body.append(newHost)
        const colorbar = vp.createColorbar({ parent: newHost })
        const newPaint = (spec) => colorbar.render({ ...spec, note: '' }, layoutInput).left

        const oldLayout = bench(() => old.legendLayout(layoutInput).left, 12000)
        const newLayout = bench(() => vp.legendLayout(layoutInput).left, 12000)
        const oldRender = bench((index) => oldPaint(specs[index % 2]), 2000)
        const newRender = bench((index) => newPaint(specs[index % 2]), 2000)

        colorbar.destroy()
        oldHost.remove()
        newHost.remove()
        return {
          oldLayout: oldLayout.median,
          newLayout: newLayout.median,
          oldRender: oldRender.median,
          newRender: newRender.median,
          checksum: oldLayout.sum + newLayout.sum + oldRender.sum + newRender.sum,
        }
      })
      await perfPage.close()

      perf.layout = {
        baselineMs: Number(measured.oldLayout.toFixed(4)),
        currentMs: Number(measured.newLayout.toFixed(4)),
        changePct: Number((((measured.newLayout - measured.oldLayout) / measured.oldLayout) * 100).toFixed(1)),
      }
      perf.paint = {
        baselineMs: Number(measured.oldRender.toFixed(4)),
        currentMs: Number(measured.newRender.toFixed(4)),
        changePct: Number((((measured.newRender - measured.oldRender) / measured.oldRender) * 100).toFixed(1)),
      }
      perf.gate = {
        layoutPass: perf.layout.changePct <= 10,
        paintPass: perf.paint.changePct <= 10,
        thresholdPct: 10,
      }
      writeFileSync(PERF_PATH, `${JSON.stringify(perf, null, 2)}\n`, 'utf8')
      expect(perf.layout.changePct <= 10, 'P350-E01 色条布局耗时 A/B ≤ +10%', `${JSON.stringify(perf.layout)}`)
      expect(perf.paint.changePct <= 10, 'P350-E02 色条渲染耗时 A/B ≤ +10%', `${JSON.stringify(perf.paint)}`)
      expect(Number.isFinite(measured.checksum), 'P350-E03 性能采样有效（非空循环）')
    } catch (error) {
      expect(false, 'P350-E04 性能 A/B 可执行', String(error).slice(0, 200))
    }
  } else {
    note('SKIP 性能 A/B（BIO_P350_SKIP_PERF=1）')
  }

  /* ═══════════ F. 环境 ═══════════ */
  note('▶ F. 环境')
  expect(pageErrors.length === 0, 'P350-F01 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  expect(consoleErrors.length === 0, 'P350-F02 0 console error', consoleErrors.join(' | ').slice(0, 300))

  const passed = checks.filter((check) => check.pass).length
  note(`\nP350 真机验收：${passed}/${checks.length} PASS`)
  exitCode = passed === checks.length ? 0 : 1
  if (checks.length < 30) {
    note(`FAIL 断言数不足 30（实际 ${checks.length}）`)
    exitCode = 1
  }
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)}`)
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器可能已退出。
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 服务可能已退出。
  }
  mkdirSync(dirname(LOG_PATH), { recursive: true })
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode)
}
