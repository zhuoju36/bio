/**
 * Ribbon「轴网」组（绘制 / 编辑 / 删除）真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-ribbon-*`，端口默认
 * 5938；**不碰 5199** 上已有的演示服务），真实 Chromium + WebGL。
 *
 * 覆盖：
 *  A. 端点造 2 条轴线（line + arc），打开门式刚架夹具；
 *  B. 「编辑」页出现 6 个「轴网」按钮：导入 / 直线 / 折线 / 圆弧 / 编辑 / 删除；
 *  C. 点「编辑轴网」→ 选 #1 → 改名称 + 取消可见 → 保存：
 *     `GET /api/struct/axes` 的 name/visible 已变，`window.__structAxes()`
 *     的 `visibleIds` 相应变化；
 *  D. 改 line 终点 → 保存 → `GET /api/struct/axes` 的终点变了；
 *  E. 点选轴线 #2 → 点「删除轴网」（AXD）→ 命令坞 Enter 确认 → 轴线删除；
 *     `POST /api/struct/undo` → 恢复；
 *  F. 点「直线轴线」→ 视口进入 AX 绘制态（提示含 AX），命令历史里有 AX；
 *     Esc 取消；
 *  G. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-ribbon-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-ribbon-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/axes-ribbon.png`。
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
const PORT = Number(process.env.BIO_AXES_RIBBON_PORT ?? 5938)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-ribbon-data'
const WORKSPACE_DIR = '/tmp/axes-ribbon-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-ribbon-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-ribbon.png')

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

  /* ─────────── A. 夹具 + 2 条轴线（line + arc） ─────────── */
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
      { name: 'A1', curve: { kind: 'line', start: [0, 0, 3.5], end: [6, 0, 3.5] } },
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
    ],
  })
  expect(
    created.status === 200 && created.json?.ok === true,
    'A2 POST /api/struct/axes 造 2 条（line / arc）',
    created.text.slice(0, 300),
  )
  expect(JSON.stringify(created.json?.createdIds) === '[1,2]', 'A3 服务端分配 id [1,2]', String(created.json?.createdIds))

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
    await wait(300)
  }
  const titleOf = async (id) =>
    (await command(id).innerText()).replace(/\s+/gu, '').replace(/^✓/u, '')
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
  const readSelection = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        axes: [...(store.selectedAxisIds ?? [])],
        members: [...(store.selectedMembers ?? [])],
        nodes: [...(store.selectedNodes ?? [])],
      }
    })
  const promptText = () =>
    page.evaluate(() => {
      const node = document.querySelector('.bio-vprompt-message')
      return typeof node?.textContent === 'string' ? node.textContent : ''
    })
  const commandHistory = () =>
    page.evaluate(() => {
      try {
        return window.__bioCommands?.history?.('struct')?.texts?.() ?? []
      } catch {
        return []
      }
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
  const dialog = page.locator('.bio-axes-edit')
  const axisItem = (id) => page.locator(`.bio-axes-edit-item[data-axis-id="${id}"]`)

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(async () => (await command('struct.axes.edit').count()) === 1, '「轴网」命令注册', 30000)
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 2 && snapshot.sampleCount > 0
  }, '轴线叠加层数据到达', 30000)
  expect(true, 'B0 页面外壳 + 功能区 + 视口加载完成')

  // 命令坞标签：AXD 确认要走它（与手输命令同一条输入框）。
  await waitUntil(
    async () => (await page.locator('input[aria-label="命令输入"]').count()) === 1,
    '命令坞输入框出现',
    30000,
  )
  const commandTab = page.locator('.bio-dock-tab, [role="tab"]').filter({ hasText: '命令' }).first()
  if ((await commandTab.count()) > 0) {
    await commandTab.click()
    await wait(300)
  }
  const commandInput = page.locator('input[aria-label="命令输入"]').first()
  await commandInput.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'B1 struct profile 出现「命令」dock 标签 + 命令输入框')

  /* ─────────── B. Ribbon 按钮清单 ─────────── */
  await tab('define').click()
  await wait(250)
  const expected = [
    ['struct.axes.import', '导入轴网'],
    ['struct.axes.line', '直线轴线'],
    ['struct.axes.polyline', '折线轴线'],
    ['struct.axes.arc', '圆弧轴线'],
    ['struct.axes.edit', '编辑轴网'],
    ['struct.axes.delete', '删除轴网'],
  ]
  for (const [id, title] of expected) {
    const found = await command(id).count()
    expect(found === 1, `B2 ${id} 已注册到功能区`, String(found))
    const actualTitle = await titleOf(id)
    expect(actualTitle === title, `B3 ${id} 标题「${title}」`, actualTitle)
    const aria = await command(id).getAttribute('aria-disabled')
    expect(aria !== null, `B4 ${id} 有 aria-disabled（工具提示/禁用态契约）`, String(aria))
    const tooltip = await command(id).getAttribute('title')
    expect(
      typeof tooltip === 'string' && tooltip.trim() !== '',
      `B4b ${id} 有 title 工具提示（按钮可读名 = 文字 + title）`,
      String(tooltip),
    )
  }
  // 有文档时：绘制 / 编辑 / 删除都可用。
  for (const id of ['struct.axes.line', 'struct.axes.polyline', 'struct.axes.arc', 'struct.axes.edit', 'struct.axes.delete']) {
    expect(
      (await command(id).getAttribute('aria-disabled')) === 'false',
      `B5 ${id} 可用（文档已打开、未绘制）`,
    )
  }

  /* ─────────── C. 编辑对话框：名称 + 可见性 ─────────── */
  await clickCommand('struct.axes.edit')
  await dialog.waitFor({ state: 'visible', timeout: 15000 })
  await waitUntil(async () => (await page.locator('.bio-axes-edit-item').count()) === 2, '编辑对话框列出 2 条轴线', 20000)
  expect(true, 'C0 点「编辑轴网」打开对话框并读到 2 条轴线')

  await axisItem(1).click()
  await wait(150)
  expect(
    (await page.locator('[data-role="axis-name"]').inputValue()) === 'A1',
    'C1 选中 #1 回填名称 A1',
  )
  expect(
    (await page.locator('[data-role="axis-visible"]').isChecked()) === true,
    'C2 选中 #1 回填可见 = 是',
  )
  const DIALOG_SHOT = resolve(HERE, 'axes-ribbon-dialog.png')
  await page.screenshot({ path: DIALOG_SHOT, fullPage: false })
  note(`截图（编辑对话框）：${DIALOG_SHOT}`)
  await page.locator('[data-role="axis-name"]').fill('A1-改')
  await page.locator('[data-role="axis-visible"]').uncheck()
  await page.locator('[data-role="axis-save"]').click()
  await waitUntil(async () => {
    const list = await axesList()
    const axis = list.find((item) => item.id === 1)
    return axis?.name === 'A1-改' && axis?.visible === false
  }, '保存名称 + 可见性写入服务端', 20000)
  const renamed = (await axesList()).find((item) => item.id === 1)
  expect(renamed?.name === 'A1-改', 'C3 GET /api/struct/axes 的 name 已变', renamed?.name)
  expect(renamed?.visible === false, 'C4 GET /api/struct/axes 的 visible=false', String(renamed?.visible))
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && Array.isArray(snapshot.visibleIds) && snapshot.visibleIds.includes(1) === false
  }, '视口叠加层同步逐轴隐藏', 20000)
  const hiddenSnapshot = await axesSnapshot()
  expect(
    hiddenSnapshot.count === 2 && hiddenSnapshot.visibleIds.includes(2),
    'C5 window.__structAxes() 的 visibleIds 不再含 #1（count 仍 2）',
    JSON.stringify({ count: hiddenSnapshot.count, visibleIds: hiddenSnapshot.visibleIds }),
  )
  expect(
    (await page.locator('[data-role="status"]').innerText()).includes('已保存轴线 #1'),
    'C6 保存成功有回执',
    await page.locator('[data-role="status"]').innerText(),
  )

  /* ─────────── D. 编辑 line 终点 ─────────── */
  await axisItem(1).click()
  await waitUntil(
    async () => (await page.locator('[data-role="axis-end"]').inputValue()) === '6, 0, 3.5',
    '回填 line 终点 6, 0, 3.5',
    10000,
  )
  expect(true, 'D0 回填终点 6, 0, 3.5')
  await page.locator('[data-role="axis-end"]').fill('7, 0, 4.5')
  await page.locator('[data-role="axis-save"]').click()
  await waitUntil(async () => {
    const list = await axesList()
    const axis = list.find((item) => item.id === 1)
    return axis?.curve?.kind === 'line' && axis.curve.end?.[0] === 7 && axis.curve.end?.[2] === 4.5
  }, '保存 line 终点写入服务端', 20000)
  const moved = (await axesList()).find((item) => item.id === 1)
  expect(
    JSON.stringify(moved?.curve?.start) === '[0,0,3.5]',
    'D1 起点未被改写',
    JSON.stringify(moved?.curve?.start),
  )
  expect(
    JSON.stringify(moved?.curve?.end) === '[7,0,4.5]',
    'D2 GET /api/struct/axes 的终点已变',
    JSON.stringify(moved?.curve?.end),
  )

  // 保存是异步的：等对话框退出 busy（保存回执出现）再按 Esc——窗口在 busy
  // 期间拒绝关闭（平台契约），过早按 Esc 会被吞掉。
  await waitUntil(
    async () => (await page.locator('[data-role="status"]').innerText()).includes('已保存轴线 #1'),
    '保存完成（对话框退出 busy）',
    20000,
  )
  // 关闭对话框（Esc；关闭不写任何东西）。
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await dialog.count()) === 0, 'Esc 关闭编辑对话框', 10000)
  expect(true, 'D3 Esc 关闭对话框')

  /* ─────────── E. 删除轴网（Ribbon → AXD → Enter）+ undo ─────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setDisplayMode('hidden')
    store.setShowNodes(false)
  })
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.drawn === true && Array.isArray(snapshot.screenPoints)
  }, '隐藏框架/节点后轴线仍可拾取', 20000)
  const box = await canvasBox()
  const snapshot = await axesSnapshot()
  const axis2Points = snapshot.screenPoints.filter((point) => point.id === 2)
  expect(axis2Points.length >= 2, 'E0 轴线 #2 有屏幕采样点', String(axis2Points.length))
  const pickPoint = axis2Points.at(-1)
  await page.mouse.click(box.x + pickPoint.x, box.y + pickPoint.y)
  await waitUntil(async () => {
    const selection = await readSelection()
    return selection.axes.length === 1 && selection.axes[0] === 2
  }, '点选轴线 #2', 20000)
  expect(true, 'E1 点选轴线 #2（selected=[2]）')

  await commandInput.click()
  await wait(80)
  await clickCommand('struct.axes.delete')
  await waitUntil(async () => (await promptText()).includes('将删除 1 条轴线'), 'AXD 进入确认状态', 15000)
  expect(true, 'E2 点「删除轴网」进入 AXD 确认（提示「将删除 1 条轴线」）')
  // 点 Ribbon 后焦点在按钮上；回命令坞按 Enter 才是「确认删除」。
  await commandInput.click()
  await wait(80)
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await axesList()).length === 1, 'AXD 确认后删除轴线', 20000)
  const afterDelete = await axesList()
  expect(afterDelete.length === 1 && afterDelete[0].id === 1, 'E3 删除 #2 后只剩 #1', JSON.stringify(afterDelete.map((axis) => axis.id)))
  await waitUntil(async () => (await promptText()).includes('已删除轴线'), '删除回执出现', 15000)
  expect((await promptText()).includes('已删除轴线'), 'E4 提示「已删除轴线」', await promptText())

  const undone = await postJson('/api/struct/undo', {})
  expect(undone.status === 200 && undone.json?.ok === true, 'E5 POST /api/struct/undo 成功', undone.text.slice(0, 200))
  await waitUntil(async () => (await axesList()).length === 2, '撤销后轴线恢复', 20000)
  const restored = await axesList()
  expect(
    JSON.stringify(restored.map((axis) => axis.id).sort((a, b) => a - b)) === '[1,2]',
    'E6 undo 恢复 #2（一条删除 = 一条 undo）',
    JSON.stringify(restored.map((axis) => axis.id)),
  )
  // 客户端读得到恢复后的文档（undo 端点本身不广播，主动刷新一次）。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    await store.refreshDocument()
  })
  await waitUntil(async () => {
    const now = await axesSnapshot()
    return now !== null && now.count === 2
  }, '刷新后叠加层恢复 2 条', 20000)
  expect(true, 'E7 刷新后 window.__structAxes().count 恢复 2')

  /* ─────────── F. 绘制：直线轴线按钮 → AX 绘制态 ─────────── */
  await page.keyboard.press('Escape')
  await wait(200)
  await clickCommand('struct.axes.line')
  await waitUntil(async () => {
    const state = await axisDrawSnapshot()
    return state !== null && state.active === true && state.mode === 'axis-line'
  }, '点「直线轴线」进入 AX 绘制态', 20000)
  const drawState = await axisDrawSnapshot()
  expect(drawState.commandId === 'AX', 'F0 绘制态 commandId=AX', String(drawState.commandId))
  const drawPrompt = await promptText()
  expect(drawPrompt.includes('AX'), 'F1 命令提示含 AX', drawPrompt)
  const history = await commandHistory()
  expect(history.includes('AX'), 'F2 命令历史里有 AX（走命令服务执行入口）', JSON.stringify(history.slice(-6)))
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)
  await page.keyboard.press('Escape')
  await waitUntil(async () => {
    const state = await axisDrawSnapshot()
    return state !== null && state.active === false
  }, 'Esc 取消 AX 绘制', 15000)
  expect(true, 'F3 Esc 取消绘制（零写入）')
  expect((await axesList()).length === 2, 'F4 取消后轴线仍 2 条', String((await axesList()).length))

  /* ─────────── G. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'G1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/u.test(text),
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
  // 任一断言失败都必须让进程非零退出（否则 CI 会把 FAIL 当成功）。
  if (failed > 0) exitCode = 1
  note('')
  note(`汇总：${passed}/${checks.length} 通过；退出码 ${exitCode}`)
  if (failed === 0 && exitCode === 0) note('ALL_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
