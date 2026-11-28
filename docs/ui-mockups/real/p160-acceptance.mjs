/**
 * P160 真机验收：UI 文案统一（原始 / 显示原始）、删除左上角 HUD 图例、
 * 三维坐标轴移到左上角，以及两条 toast 通道的停留时长与绿/黄/红分级。
 *
 * 端口 5222，数据/工作区 /tmp/p160-* 隔离；夹具
 * examples/three-story-frame.project.json（三层框架）。
 *
 * 断言口径（不是"看代码"）：
 *  - 结果页按钮 / 设置下拉 / 点击 none 的 toast 文案都是「原始」，DOM 里
 *    不能出现「原始模型」「原始构架」；变形开关按钮是「显示原始」；
 *  - `.bio-viewport-hud` 不存在；`viewportCommands.viewportDiagnostics()`
 *    给出的 gizmo CSS 左上角落在画布 25% 以内，且 WebGL 换算与左上角一致；
 *  - 视口 `.bio-vtoast` 与平台 `.bio-toast` 都测 info / warn / error：
 *    `dataset.tone` / class 正确、色相为绿/黄/红、2.5s 仍可见、4.5s 已消失；
 *  - 截图 p160-01-original.png / p160-02-axes-top-left.png /
 *    p160-03-toast-info-warn-error.png；0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p160-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P160_PORT ?? 5222)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p160-data'
const WORKSPACE_DIR = '/tmp/p160-workspace'
const WORKSPACE_NAME = '三层框架示例'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p160-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}
async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) throw new Error('服务装配失败')
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}

/** 把 `rgb(r, g, b)` / `rgba(...)` 解析成色相（用于绿/黄/红判定）。 */
function hueOf(color) {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(String(color))
  if (match === null) return Number.NaN
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  if (delta === 0) return 0
  let hue
  if (max === r) hue = 60 * (((g - b) / delta) % 6)
  else if (max === g) hue = 60 * ((b - r) / delta + 2)
  else hue = 60 * ((r - g) / delta + 4)
  return hue < 0 ? hue + 360 : hue
}
const isGreen = (color) => {
  const hue = hueOf(color)
  return hue >= 90 && hue <= 170
}
const isYellow = (color) => {
  const hue = hueOf(color)
  return hue >= 25 && hue <= 75
}
const isRed = (color) => {
  const hue = hueOf(color)
  return hue <= 20 || hue >= 340
}

const readViewportToast = () =>
  page.evaluate(() => {
    const node = document.querySelector('.bio-vtoast')
    if (node === null) return null
    const style = getComputedStyle(node)
    return {
      text: (node.textContent ?? '').trim(),
      tone: node.dataset.tone ?? '',
      color: style.color,
      display: style.display,
      opacity: style.opacity,
    }
  })

const readPlatformToast = (last = true) =>
  page.evaluate((takeLast) => {
    const nodes = [...document.querySelectorAll('.bio-toast')]
    const node = takeLast ? nodes.at(-1) : nodes[0]
    if (node === undefined) return null
    const style = getComputedStyle(node)
    return {
      text: (node.textContent ?? '').trim(),
      className: node.className,
      color: style.color,
      leaving: node.classList.contains('is-leaving'),
    }
  }, last)

const platformToastCount = () => page.locator('.bio-toast').count()

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (!settled) {
        settled = true
        done()
      }
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
    }
    setTimeout(finish, 5000)
  })
}

let page = null
try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 120_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await stateLoaded
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return store.geometry !== null
    },
    null,
    { timeout: 120_000 },
  )
  await page.waitForFunction(() => document.querySelector('.bio-vtoast') !== null, null, {
    timeout: 60_000,
  })
  // 等加载状态 toast 自然消失（3600 + 250ms），后面的 toast 计时才干净。
  await wait(4300)
  note('工作区已打开，几何已就绪')

  /* ───────────────────── 1. 文案 ───────────────────── */
  await page.locator('[role="tab"]', { hasText: '结果' }).first().click()
  await wait(300)

  const buttonTexts = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) button')].map((button) =>
      (button.textContent ?? '').trim(),
    ),
  )
  expect(buttonTexts.includes('原始'), '结果页按钮文案是「原始」', buttonTexts.join(' | '))
  expect(
    !buttonTexts.some((label) => label.includes('原始模型') || label.includes('原始构架')),
    '结果页没有「原始模型/原始构架」按钮',
    buttonTexts.join(' | '),
  )

  const noneButton = page.locator('[data-command="struct.result.none"]').first()
  expect((await noneButton.count()) === 1, '结果页有 struct.result.none 按钮')
  await noneButton.click({ force: true })
  await wait(250)
  const noneToast = await readViewportToast()
  expect(noneToast?.text === '结果视图：原始', '结果视图 none 的 toast 是「结果视图：原始」', noneToast?.text ?? '')
  expect(
    (noneToast?.text ?? '').includes('原始模型') === false,
    'none toast 不出现「原始模型」',
    noneToast?.text ?? '',
  )

  const undeformedText = await page
    .locator('[data-command="struct.result.undeformed"]')
    .first()
    .innerText()
  expect(undeformedText.includes('显示原始'), '变形开关按钮文案含「显示原始」', undeformedText)
  expect(!undeformedText.includes('原始构形'), '变形开关按钮不再写「原始构形」', undeformedText)

  // 设置页：结果视图下拉与显示开关标题
  await page.locator('[role="tab"]', { hasText: '文件' }).first().click()
  await wait(200)
  await page.locator('[data-command="bio.file.settings"]').first().click()
  await page.locator('button.bio-settings-nav-item[data-section="bio.display"]').click()
  await page.waitForSelector('#bio-struct-color-mode', { timeout: 30_000 })
  await wait(200)
  const settingsText = await page.evaluate(() => ({
    options: [...document.querySelectorAll('.bio-settings-panel option')].map((option) =>
      (option.textContent ?? '').trim(),
    ),
    text: document.querySelector('.bio-settings-panel')?.textContent ?? '',
  }))
  expect(
    settingsText.options.includes('原始（不显示结果）'),
    '设置下拉含「原始（不显示结果）」',
    settingsText.options.join(' | '),
  )
  expect(
    !settingsText.options.some((label) => label.includes('原始模型') || label.includes('原始构架')),
    '设置下拉没有「原始模型/原始构架」',
    settingsText.options.join(' | '),
  )
  expect(
    settingsText.text.includes('显示原始（与变形图叠加）'),
    '设置开关标题是「显示原始（与变形图叠加）」',
  )
  expect(settingsText.text.includes('原始构形') === false, '设置页不再出现「原始构形」')
  await page.locator('.bio-settings-close').click()
  await wait(250)

  const bodyText = await page.evaluate(() => document.body.textContent ?? '')
  expect(bodyText.includes('原始模型') === false, '页面 DOM 不出现「原始模型」')
  expect(bodyText.includes('原始构架') === false, '页面 DOM 不出现「原始构架」')

  /* ───────────── 2. 无 HUD、坐标轴在左上角 ───────────── */
  const hudCount = await page.locator('.bio-viewport-hud').count()
  expect(hudCount === 0, '左上角 `.bio-viewport-hud` 已删除', String(hudCount))

  const diagnostics = await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.viewportDiagnostics()
  })
  expect(diagnostics !== null, '视口诊断快照可读')
  const gizmo = diagnostics?.gizmo
  expect(gizmo !== undefined && gizmo !== null, '诊断包含 gizmo 落点')
  const width = diagnostics?.width ?? 0
  const height = diagnostics?.height ?? 0
  expect(width > 0 && height > 0, '诊断含画布尺寸', `${width}×${height}`)
  expect(
    gizmo?.css?.top >= 10 && gizmo?.css?.top <= 14,
    'gizmo 上边距在 10–14px',
    String(gizmo?.css?.top),
  )
  expect(
    gizmo?.css?.left >= 10 && gizmo?.css?.left <= 14,
    'gizmo 左边距在 10–14px',
    String(gizmo?.css?.left),
  )
  expect(
    gizmo?.css?.top < height * 0.25 && gizmo?.css?.left < width * 0.25,
    'gizmo 在画面左上 25% 内',
    `top=${gizmo?.css?.top}/${height}，left=${gizmo?.css?.left}/${width}`,
  )
  expect(
    gizmo?.webgl?.y + gizmo?.webgl?.height + gizmo?.css?.top === height,
    'WebGL 视口原点换算回左上角',
    `y=${gizmo?.webgl?.y}，size=${gizmo?.webgl?.height}，top=${gizmo?.css?.top}，height=${height}`,
  )
  expect(
    gizmo?.css?.top + gizmo?.css?.size < height / 2,
    '坐标轴不在右下角',
    `bottom=${gizmo?.css?.top + gizmo?.css?.size}`,
  )
  note(
    `gizmo CSS left=${gizmo?.css?.left} top=${gizmo?.css?.top} size=${gizmo?.css?.size}；` +
      `WebGL x=${gizmo?.webgl?.x} y=${gizmo?.webgl?.y}`,
  )

  // 截图 01：结果视图=原始，画布左上角只有坐标轴、没有图例卡片。
  await page.screenshot({ path: resolve(HERE, 'p160-01-original.png') })
  note('SHOT p160-01-original.png')

  // 截图 02：画布左上角区域特写（坐标轴 + 旁边没有 HUD）。
  const canvasBox = await page.locator('canvas').first().boundingBox()
  if (canvasBox !== null) {
    await page.screenshot({
      path: resolve(HERE, 'p160-02-axes-top-left.png'),
      clip: {
        x: canvasBox.x,
        y: canvasBox.y,
        width: Math.min(320, canvasBox.width),
        height: Math.min(240, canvasBox.height),
      },
    })
  }
  note('SHOT p160-02-axes-top-left.png')

  /* ─────────── 3. 视口 toast：tone + 时长 ─────────── */
  for (const tone of ['info', 'warn', 'error']) {
    const handled = await page.evaluate(
      ({ tone }) => {
        const detail = { message: `P160 ${tone} 视口回执`, tone, handled: false }
        window.dispatchEvent(new CustomEvent('bio:struct-info', { detail }))
        return detail.handled === true
      },
      { tone },
    )
    expect(handled === true, `视口 ${tone} 回执被承接`)
    await wait(150)
    const shown = await readViewportToast()
    expect(shown?.text === `P160 ${tone} 视口回执`, `视口 ${tone} toast 文案`, shown?.text ?? '')
    expect(shown?.tone === tone, `视口 ${tone} dataset.tone=${tone}`, shown?.tone ?? '')
    const colorCheck = tone === 'info' ? isGreen(shown?.color) : tone === 'warn' ? isYellow(shown?.color) : isRed(shown?.color)
    expect(colorCheck, `视口 ${tone} 颜色为${tone === 'info' ? '绿' : tone === 'warn' ? '黄' : '红'}`, shown?.color ?? '')
    note(`  视口 ${tone}：${shown?.text}；color=${shown?.color}；tone=${shown?.tone}`)

    await wait(2400) // t≈2.55s：仍应可见
    const at25 = await readViewportToast()
    expect(at25?.display === 'block' && at25?.opacity === '1', `视口 ${tone} 在 2.5s 仍可见`, JSON.stringify(at25))
    await wait(2000) // t≈4.55s：应已隐藏（hold 3600 + fade 250）
    const after = await readViewportToast()
    expect(after?.display === 'none', `视口 ${tone} 在 4.5s 后已隐藏`, JSON.stringify(after))
  }

  /* ─────────── 4. 平台 toast：kind + 时长 ─────────── */
  for (const kind of ['info', 'warn', 'error']) {
    await page.evaluate(
      ({ kind }) => {
        window.bioDemo.shell.notify(`P160 ${kind} 平台回执`, kind)
      },
      { kind },
    )
    await wait(120)
    const shown = await readPlatformToast()
    expect(shown?.text === `P160 ${kind} 平台回执`, `平台 ${kind} toast 文案`, shown?.text ?? '')
    expect(shown?.className.includes(`bio-toast-${kind}`) === true, `平台 ${kind} class 正确`, String(shown?.className))
    const colorCheck = kind === 'info' ? isGreen(shown?.color) : kind === 'warn' ? isYellow(shown?.color) : isRed(shown?.color)
    expect(colorCheck, `平台 ${kind} 颜色为${kind === 'info' ? '绿' : kind === 'warn' ? '黄' : '红'}`, shown?.color ?? '')
    note(`  平台 ${kind}：${shown?.text}；color=${shown?.color}；class=${shown?.className}`)

    await wait(2400) // t≈2.5s：仍应可见
    const stillVisible = await platformToastCount()
    expect(stillVisible >= 1, `平台 ${kind} 在 2.5s 仍可见`, String(stillVisible))
    await wait(2100) // t≈4.6s：应已移除（hold 4200 + fade 240）
    const afterCount = await platformToastCount()
    expect(afterCount === 0, `平台 ${kind} 在 4.5s 后已隐藏`, String(afterCount))
  }

  // 截图 03：三种平台 toast + 一条视口警告同屏。
  await page.evaluate(() => {
    window.bioDemo.shell.notify('信息：普通回执', 'info')
    window.bioDemo.shell.notify('警告：数据不完整但已继续', 'warn')
    window.bioDemo.shell.notify('错误：保存失败', 'error')
    window.dispatchEvent(
      new CustomEvent('bio:struct-info', {
        detail: { message: '警告：缺少结果，已跳过', tone: 'warn', handled: false },
      }),
    )
  })
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p160-03-toast-info-warn-error.png') })
  note('SHOT p160-03-toast-info-warn-error.png')

  const unexpectedConsole = errors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  await stopServer()
  await wait(500)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
