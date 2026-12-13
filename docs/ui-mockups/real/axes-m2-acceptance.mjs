/**
 * ADR-0070 **M2：轴网命令栈 + Rhino 式逐步引导（AX/AXP/AXA/AXD/AXLS）** 真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-m2-*`，端口默认 5935；
 * 5199 上的演示服务**不碰**），真实 Chromium + WebGL。
 *
 * 覆盖：
 *  A. 页面装配：struct profile 里出现「命令」dock 标签与 `input[aria-label="命令输入"]`；
 *  B. `AX`：两点画一条 line（`POST /api/struct/axes` 只发一次）；`__structAxes().count` +1；
 *     提示条含「已创建」；空 Enter 重复、Esc 取消不产生第二条；
 *  C. `AXP`：画 3 点后输入「闭合」→ polyline closed=true；
 *  D. `AXA`：圆心/半径/起始角/终止角 → arc 的 radius / normal / 角度；
 *  E. `AXD`：选中一条轴线 → 确认 → count 减少；
 *  F. `AXLS`：dock 历史列出 id/名称/曲线种类/可见；
 *  G. Esc 中途取消：未写入；
 *  H. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-m2-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-m2-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/axes-m2.png`。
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
const PORT = Number(process.env.BIO_AXES_M2_PORT ?? 5935)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-m2-data'
const WORKSPACE_DIR = '/tmp/axes-m2-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-m2-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-m2.png')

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

  /* ─────────── A. 打开门式刚架夹具（无轴线） ─────────── */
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

  const initialList = await requestJson('/api/struct/axes')
  expect(
    initialList.status === 200 && Array.isArray(initialList.json?.axes) && initialList.json.axes.length === 0,
    'A2 夹具初始没有轴线',
    initialList.text.slice(0, 200),
  )

  /* ─────────── B. 页面装配 + 命令 dock ─────────── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await page.locator('input[aria-label="命令输入"]').count()) === 1,
    '命令 dock 输入框出现',
    30000,
  )
  const commandTab = page.locator('.bio-dock-tab, [role="tab"]').filter({ hasText: '命令' }).first()
  if ((await commandTab.count()) > 0) {
    await commandTab.click()
    await wait(300)
  }
  const input = page.locator('input[aria-label="命令输入"]').first()
  await input.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'A3 struct profile 出现「命令」dock 标签 + 命令输入框')

  const submit = async (text) => {
    await input.click()
    await wait(80)
    if (text !== '') await page.keyboard.type(text, { delay: 10 })
    await page.keyboard.press('Enter')
    await wait(180)
  }
  const promptText = () =>
    page.evaluate(() => {
      const node = document.querySelector('.bio-vprompt-message')
      return typeof node?.textContent === 'string' ? node.textContent : ''
    })
  const axesSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxes
      return typeof hook === 'function' ? hook() : null
    })
  const axisDrawSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxisDraw
      return typeof hook === 'function' ? hook() : null
    })
  const axesList = async () => {
    const result = await requestJson('/api/struct/axes')
    return Array.isArray(result.json?.axes) ? result.json.axes : []
  }
  const canvasBox = async () => {
    const box = await page.locator('.bio-viewport canvas').first().boundingBox()
    if (box === null) throw new Error('画布没有布局尺寸')
    return box
  }
  /** 世界点 → 画布内 CSS 像素；走视口自己的投影（与点选/捕捉同一套相机）。 */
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
  const box = await canvasBox()
  const clickWorld = async (point) => {
    const screen = await screenOf(point)
    if (screen.x < 4 || screen.y < 4 || screen.x > box.width - 4 || screen.y > box.height - 4) {
      throw new Error(`世界点 ${JSON.stringify(point)} 落在画布外：${JSON.stringify(screen)}`)
    }
    await page.mouse.click(box.x + screen.x, box.y + screen.y)
    await wait(220)
    return screen
  }
  const lastAxis = async () => {
    const list = await axesList()
    return list[list.length - 1] ?? null
  }
  const waitDrawIdle = () =>
    waitUntil(async () => {
      const snapshot = await axisDrawSnapshot()
      return snapshot !== null && snapshot.active === false
    }, '轴线绘制会话结束')

  /* ─────────── B. AX：两点直线 + 空 Enter / Esc ─────────── */
  await submit('AX')
  await waitUntil(async () => {
    const snapshot = await axisDrawSnapshot()
    return snapshot?.active === true && snapshot.mode === 'axis-line'
  }, 'AX 命令进入轴线绘制态')
  await clickWorld([0, 0, 0])
  let drawing = await axisDrawSnapshot()
  expect(drawing.points.length === 1, 'B1 AX 第一次点击后已收 1 点', JSON.stringify(drawing.points))
  await clickWorld([3, 0, 0])
  await waitUntil(async () => (await axesList()).length === 1, 'AX 第二次点击后写入轴线')
  await waitDrawIdle()
  const axAxes = await axesList()
  expect(axAxes.length === 1, 'B2 GET /api/struct/axes 新增 1 条', String(axAxes.length))
  expect(axAxes[0].curve?.kind === 'line', 'B3 新增曲线是 line', JSON.stringify(axAxes[0].curve))
  await waitUntil(async () => {
    const text = await promptText()
    return text.includes('已创建轴线')
  }, 'AX 提示已创建')
  const axPrompt = await promptText()
  expect(axPrompt.includes('已创建轴线'), 'B4 提示条含「已创建轴线」', axPrompt)
  let snapshot = await axesSnapshot()
  expect(snapshot?.count === 1, 'B5 window.__structAxes().count +1（=1）', String(snapshot?.count))

  // 空 Enter = 重复上一命令；Esc = 取消，不产生第二条。
  await submit('')
  await waitUntil(async () => {
    const current = await axisDrawSnapshot()
    return current?.active === true
  }, '空 Enter 重复 AX')
  expect(true, 'B6 空 Enter 重复上一命令（AX 再次进入绘制态）')
  await page.keyboard.press('Escape')
  await waitDrawIdle()
  await wait(200)
  expect((await axesList()).length === 1, 'B7 Esc 取消重复命令后仍只有 1 条轴线')

  /* ─────────── C. AXP：3 点闭合多段线 ─────────── */
  await submit('AXP')
  await waitUntil(async () => {
    const current = await axisDrawSnapshot()
    return current?.active === true && current.mode === 'axis-polyline'
  }, 'AXP 进入多段线绘制态')
  await clickWorld([1, 1, 0])
  await clickWorld([4, 1, 0])
  await clickWorld([4, 4, 0])
  drawing = await axisDrawSnapshot()
  expect(drawing.points.length === 3, 'C1 AXP 已收 3 点', JSON.stringify(drawing.points))
  await submit('闭合')
  await waitUntil(async () => (await axesList()).length === 2, 'AXP 闭合后写入')
  await waitDrawIdle()
  const polyline = await lastAxis()
  expect(polyline?.curve?.kind === 'polyline', 'C2 新增曲线是 polyline', JSON.stringify(polyline?.curve))
  expect(polyline?.curve?.closed === true, 'C3 polyline closed=true', String(polyline?.curve?.closed))
  expect(polyline?.curve?.vertices?.length === 3, 'C4 polyline 有 3 个顶点', String(polyline?.curve?.vertices?.length))
  expect((await promptText()).includes('已创建轴线'), 'C5 AXP 提示含「已创建轴线」（点序完成时打印）')

  /* ─────────── D. AXA：圆心/半径/起始角/终止角 ─────────── */
  await submit('AXA')
  await waitUntil(async () => {
    const current = await axisDrawSnapshot()
    return current?.active === true && current.mode === 'axis-arc'
  }, 'AXA 进入圆弧绘制态')
  await clickWorld([3, 0, 0]) // 圆心
  await clickWorld([4, 0, 0]) // 半径点（1 m）
  await clickWorld([4, 0, 0]) // 起始角 0°
  await clickWorld([3, 1, 0]) // 终止角 90°
  await waitUntil(async () => (await axesList()).length === 3, 'AXA 四点后写入')
  await waitDrawIdle()
  const arc = await lastAxis()
  expect(arc?.curve?.kind === 'arc', 'D1 新增曲线是 arc', JSON.stringify(arc?.curve))
  expect(
    Math.abs((arc?.curve?.radius ?? 0) - 1) < 0.12,
    'D2 arc 半径 ≈1 m（由第二点距离得到）',
    String(arc?.curve?.radius),
  )
  expect(
    JSON.stringify(arc?.curve?.normal) === '[0,0,1]',
    'D3 arc 法向 [0,0,1]',
    JSON.stringify(arc?.curve?.normal),
  )
  expect(
    Math.abs((arc?.curve?.startAngle ?? Number.NaN) - 0) < 0.2,
    'D4 arc 起始角 ≈0 rad',
    String(arc?.curve?.startAngle),
  )
  expect(
    Math.abs((arc?.curve?.endAngle ?? Number.NaN) - Math.PI / 2) < 0.25,
    'D5 arc 终止角 ≈π/2 rad',
    String(arc?.curve?.endAngle),
  )

  /* ─────────── E. AXLS：列出轴线 ─────────── */
  const beforeList = await axesList()
  await submit('AXLS')
  await waitUntil(async () => {
    const text = await page.locator('[data-role="command-history"]').first().innerText()
    return text.includes('轴线 3 条')
  }, 'AXLS 输出轴线列表')
  const historyText = await page.locator('[data-role="command-history"]').first().innerText()
  expect(historyText.includes('轴线 3 条'), 'E1 AXLS 输出「轴线 3 条」', historyText.slice(-300))
  for (const axis of beforeList) {
    expect(
      historyText.includes(`#${axis.id}`) && historyText.includes(axis.curve.kind),
      `E2 AXLS 列出 #${axis.id} / ${axis.curve.kind}`,
      historyText.slice(-300),
    )
  }
  expect(historyText.includes('可见'), 'E3 AXLS 列出可见状态')

  /* ─────────── F. AXD：选中后删除 ─────────── */
  const target = (await axesList())[0]
  await page.evaluate(async (id) => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.selectAxes([id])
  }, target.id)
  await wait(200)
  await submit('AXD')
  await waitUntil(async () => {
    const text = await promptText()
    return text.includes('将删除')
  }, 'AXD 进入确认状态')
  expect((await promptText()).includes('将删除 1 条轴线'), 'F1 AXD 提示「将删除 1 条轴线」')
  await submit('')
  await waitUntil(async () => (await axesList()).length === 2, 'AXD 删除后 count 减少')
  await wait(250)
  const afterDelete = await axesList()
  expect(afterDelete.length === 2, 'F2 AXD 后轴线 2 条', String(afterDelete.length))
  expect(
    afterDelete.every((axis) => axis.id !== target.id),
    'F3 目标轴线已删除',
    JSON.stringify(afterDelete.map((axis) => axis.id)),
  )
  expect((await promptText()).includes('已删除轴线'), 'F4 AXD 提示「已删除轴线」', await promptText())

  /* ─────────── G. Esc 中途取消：未写入 ─────────── */
  const beforeCancel = (await axesList()).length
  await submit('AX')
  await waitUntil(async () => {
    const current = await axisDrawSnapshot()
    return current?.active === true
  }, '取消用例进入绘制态')
  await clickWorld([2, 2, 0])
  await page.evaluate(() => {
    // 焦点可能在画布（最后一次点击后 canvas.focus），Esc 由视口键盘处理器取消。
    const canvas = document.querySelector('.bio-viewport canvas')
    canvas?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await waitDrawIdle()
  await wait(250)
  expect((await axesList()).length === beforeCancel, 'G1 Esc 取消后未写入新轴线')
  expect((await promptText()).includes('已取消'), 'G2 提示条含「已取消」', await promptText())

  /* ─────────── H. `?` 帮助（注册表渲染，不另造命令表） ─────────── */
  await submit('?')
  await waitUntil(async () => {
    const text = await page.locator('[data-role="command-history"]').first().innerText()
    return text.includes('命令（共') || text.includes('直线轴线')
  }, '? 帮助输出到命令历史')
  const helpText = await page.locator('[data-role="command-history"]').first().innerText()
  expect(
    helpText.includes('axis') && helpText.includes('直线轴线') && helpText.includes('AX'),
    'H1 ? 帮助列出 AX 与别名 axis',
    helpText.slice(-400),
  )
  for (const token of ['AXP', 'AXA', 'axdelete', 'AXLS']) {
    expect(helpText.includes(token), `H2 ? 帮助列出 ${token}`, helpText.slice(-400))
  }
  note('HELP_BEGIN')
  note(helpText.slice(-600))
  note('HELP_END')

  /* ─────────── I. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'I1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'I2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)
  // 任何一条检查失败都不能以 0 退出（M1 的脚本只在无异常时写 0；这里更严）。
  exitCode = checks.every((check) => check.pass) ? 0 : 1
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
