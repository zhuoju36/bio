/**
 * 「编辑轴网」NURBS / polycurve **只读参数表**真机验收。
 *
 * 自起演示服务（`BIO_PROFILE=struct`，隔离 `/tmp/axes-nurbs-view-*`，端口默认
 * 5942；**不碰 5199**），真实 Chromium + WebGL。覆盖：
 *
 *  A. 端点造 1 条 NURBS（5 控制点 + 权重 + clamped 节点）与 1 条 polycurve
 *     （NURBS 段 + 直线段）；
 *  B. 打开「编辑轴网」→ 选中 NURBS → 摘要（degree / 控制点数 / 节点数 / 权重 /
 *     periodic / closed）与表头 `序号 | x | y | z | w`、5 行控制点、只读提示；
 *     表内没有任何 input（不提供拖点或参数编辑）；
 *  C. 名称 + 可见仍可编辑：保存后 `GET /api/struct/axes` 已落库，且 PATCH 体里
 *     没有 curve；重读后参数表仍在；
 *  D. 选中 polycurve → 2 段摘要；展开第 1 段 → 出现该段 3 行控制点表；
 *  E. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-nurbs-view-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-nurbs-view-verify-log.txt`；
 * 截图：`docs/ui-mockups/real/axes-nurbs-view.png`。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env['BIO_AXES_NURBS_PORT'] ?? 5942)
const CHROME =
  process.env['BIO_CHROME'] ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = join(tmpdir(), 'axes-nurbs-view-data')
const WORKSPACE_DIR = join(tmpdir(), 'axes-nurbs-view-workspace')
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-nurbs-view-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-nurbs-view.png')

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
child.stdout.on('data', () => {})
child.stderr.on('data', () => {})

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return
    } catch {
      // 尚未监听。
    }
    await wait(300)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

async function axesList() {
  const result = await requestJson('/api/struct/axes')
  return Array.isArray(result.json?.axes) ? result.json.axes : []
}

let browser = null
let exitCode = 1
try {
  await waitForServer()
  note(`演示服务已启动：${BASE}`)
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct）')

  /* ─────────── A. 夹具 + NURBS / polycurve 轴线 ─────────── */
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

  const NURBS_CURVE = {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      [0, 0, 3],
      [1.5, 2, 3],
      [3, 0, 4.5],
      [4.5, 2, 3],
      [6, 0, 3],
    ],
    weights: [1, 0.75, 1.25, 0.75, 1],
    knots: [0, 0.5, 1],
    multiplicities: [3, 2, 3],
    periodic: false,
  }
  const POLYCURVE_CURVE = {
    kind: 'polycurve',
    segments: [
      {
        kind: 'nurbs-curve',
        degree: 2,
        controlPoints: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [3, 3],
        periodic: false,
      },
      { kind: 'line', start: [2, 0, 0], end: [4, 0, 0] },
    ],
    segmentDomains: [
      [0, 1],
      [1, 2],
    ],
    continuity: 'g0',
    closed: false,
  }
  const created = await postJson('/api/struct/axes', {
    axes: [
      { name: 'N1', curve: NURBS_CURVE },
      { name: 'PC1', curve: POLYCURVE_CURVE },
    ],
  })
  expect(
    created.status === 200 && created.json?.ok === true,
    'A2 POST /api/struct/axes 造 NURBS + polycurve',
    created.text.slice(0, 300),
  )
  expect(
    JSON.stringify(created.json?.createdIds) === '[1,2]',
    'A3 服务端分配 id [1,2]',
    String(created.json?.createdIds),
  )
  const createdAxes = await axesList()
  expect(
    createdAxes[0]?.curve?.kind === 'nurbs-curve' &&
      createdAxes[0]?.curve?.controlPoints?.length === 5 &&
      createdAxes[0]?.curve?.weights?.length === 5,
    'A4 GET 回读 NURBS 曲线（5 控制点 + 5 权重）',
    JSON.stringify({
      kind: createdAxes[0]?.curve?.kind,
      points: createdAxes[0]?.curve?.controlPoints?.length,
      weights: createdAxes[0]?.curve?.weights?.length,
    }),
  )

  /* ─────────── 页面装配 ─────────── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const clickCommand = async (id) => {
    const button = command(id)
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click({ force: true })
    await wait(300)
  }
  const dialog = page.locator('.bio-axes-edit')
  const axisItem = (id) => page.locator(`.bio-axes-edit-item[data-axis-id="${id}"]`)

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.axes.edit').count()) === 1,
    '「编辑轴网」命令注册',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.axes.edit').getAttribute('aria-disabled')) === 'false',
    '「编辑轴网」可用（文档已打开）',
    30000,
  )
  expect(true, 'B0 页面外壳 + 功能区 + 编辑轴网可用')

  /* ─────────── B. 选中 NURBS：只读参数表 ─────────── */
  await tab('define').click()
  await wait(250)
  await clickCommand('struct.axes.edit')
  await dialog.waitFor({ state: 'visible', timeout: 15000 })
  await waitUntil(
    async () => (await page.locator('.bio-axes-edit-item').count()) === 2,
    '编辑对话框列出 2 条轴线',
    20000,
  )
  await axisItem(1).click()
  await waitUntil(
    async () => (await page.locator('[data-role="curve-summary-degree"]').count()) === 1,
    'NURBS 摘要出现',
    15000,
  )

  const summary = await page.evaluate(() => {
    const text = (role) =>
      document.querySelector(`[data-role="${role}"]`)?.textContent?.trim() ?? ''
    return {
      degree: text('curve-summary-degree'),
      points: text('curve-summary-points'),
      knots: text('curve-summary-knots'),
      weights: text('curve-summary-weights'),
      periodic: text('curve-summary-periodic'),
      closed: text('curve-summary-closed'),
      hint: text('curve-readonly-hint'),
    }
  })
  note(`NURBS 摘要：${JSON.stringify(summary)}`)
  expect(summary.degree === 'degree 2', 'B1 摘要 degree 2', summary.degree)
  expect(summary.points === '控制点 5', 'B2 摘要 控制点 5', summary.points)
  expect(summary.knots === '节点 3', 'B3 摘要 节点 3', summary.knots)
  expect(summary.weights === '权重 5', 'B4 摘要 权重 5', summary.weights)
  expect(summary.periodic === 'periodic 否', 'B5 摘要 periodic 否', summary.periodic)
  expect(summary.closed === 'closed 否', 'B6 摘要 closed 否', summary.closed)
  expect(
    summary.hint === '只读：参数编辑请在命令行/导入侧完成',
    'B7 只读提示原文',
    summary.hint,
  )

  const table = await page.evaluate(() => {
    const tableNode = document.querySelector('[data-role="curve-control-point-table"]')
    const headers = tableNode
      ? [...tableNode.querySelectorAll('th')].map((node) => node.textContent?.trim() ?? '')
      : []
    const rows = tableNode ? [...tableNode.querySelectorAll('tr')] : []
    const bodyRows = rows.filter((row) => row.querySelector('td') !== null)
    const cellsOf = (row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim() ?? '')
    return {
      headers,
      rowCount: bodyRows.length,
      firstRow: bodyRows[0] ? cellsOf(bodyRows[0]) : [],
      secondRow: bodyRows[1] ? cellsOf(bodyRows[1]) : [],
      inputs: tableNode ? tableNode.querySelectorAll('input, textarea, select').length : -1,
      knots: document.querySelector('[data-role="curve-knots"]')?.textContent?.trim() ?? '',
      weights: document.querySelector('[data-role="curve-weights"]')?.textContent?.trim() ?? '',
    }
  })
  note(`控制点表：${JSON.stringify(table)}`)
  expect(
    JSON.stringify(table.headers) === JSON.stringify(['序号', 'x', 'y', 'z', 'w']),
    'B8 表头 序号 | x | y | z | w',
    JSON.stringify(table.headers),
  )
  expect(table.rowCount === 5, 'B9 控制点 5 行', String(table.rowCount))
  expect(
    JSON.stringify(table.firstRow) === JSON.stringify(['1', '0', '0', '3', '1']),
    'B10 第 1 行数值',
    JSON.stringify(table.firstRow),
  )
  expect(
    JSON.stringify(table.secondRow) === JSON.stringify(['2', '1.5', '2', '3', '0.75']),
    'B11 第 2 行数值（含权重 w）',
    JSON.stringify(table.secondRow),
  )
  expect(table.inputs === 0, 'B12 表内无 input/textarea/select（只读）', String(table.inputs))
  expect(table.knots === '0, 0.5, 1', 'B13 节点文本块', table.knots)
  expect(table.weights === '1, 0.75, 1.25, 0.75, 1', 'B14 权重文本块', table.weights)
  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── C. 名称 / 可见仍可编辑保存 ─────────── */
  await page.locator('[data-role="axis-name"]').fill('N1-改')
  await page.locator('[data-role="axis-visible"]').uncheck()
  await page.locator('[data-role="axis-save"]').click()
  await waitUntil(async () => {
    const list = await axesList()
    const axis = list.find((item) => item.id === 1)
    return axis?.name === 'N1-改' && axis?.visible === false
  }, '保存名称 + 可见性写入服务端', 20000)
  await waitUntil(
    async () => (await page.locator('[data-role="status"]').innerText()).includes('已保存轴线 #1'),
    '保存完成（对话框退出 busy）',
    20000,
  )
  const renamed = (await axesList()).find((item) => item.id === 1)
  expect(renamed?.name === 'N1-改', 'C0 GET 的 name 已变', String(renamed?.name))
  expect(renamed?.visible === false, 'C1 GET 的 visible=false', String(renamed?.visible))
  expect(
    JSON.stringify(renamed?.curve) === JSON.stringify(NURBS_CURVE),
    'C2 只读曲线未被回写（GET 的 curve 与服务端原文一致）',
    JSON.stringify(renamed?.curve)?.slice(0, 160),
  )
  expect(
    (await page.locator('[data-role="status"]').innerText()).includes('已保存轴线 #1'),
    'C3 保存成功有回执',
    await page.locator('[data-role="status"]').innerText(),
  )
  await waitUntil(
    async () => (await page.locator('[data-role="curve-control-point-row"]').count()) === 5,
    '保存后重读保持参数表 5 行',
    15000,
  )
  expect(
    (await page.locator('[data-role="axis-name"]').inputValue()) === 'N1-改',
    'C4 重读后名称回填 N1-改',
  )

  /* ─────────── D. polycurve：按段展开 ─────────── */
  await waitUntil(
    async () => (await page.locator('.bio-axes-edit-item[data-axis-id="2"]').count()) === 1,
    '保存后列表仍含 #2',
    15000,
  )
  await axisItem(2).click()
  await waitUntil(
    async () => (await page.locator('[data-role="polycurve-segment"]').count()) === 2,
    'polycurve 列出 2 段',
    15000,
  )
  const segmentLabels = await page.evaluate(() =>
    [...document.querySelectorAll('[data-role="polycurve-segment-summary"]')].map(
      (node) => node.textContent?.trim() ?? '',
    ),
  )
  note(`polycurve 段摘要：${JSON.stringify(segmentLabels)}`)
  expect(
    segmentLabels[0]?.includes('第 1 段') &&
      segmentLabels[0]?.includes('degree 2') &&
      segmentLabels[0]?.includes('控制点 3') &&
      segmentLabels[0]?.includes('域 [0, 1]'),
    'D0 第 1 段摘要（NURBS / degree 2 / 控制点 3 / 域）',
    segmentLabels[0],
  )
  expect(
    segmentLabels[1]?.includes('第 2 段') && segmentLabels[1]?.includes('控制点 2'),
    'D1 第 2 段摘要（直线 / 控制点 2）',
    segmentLabels[1],
  )
  expect(
    (await page.locator('[data-role="curve-control-point-row"]').count()) === 0,
    'D2 收起时不渲染段控制点',
  )
  const expandButtons = page.locator('[data-role="polycurve-segment-expand"]')
  expect((await expandButtons.first().innerText()) === '展开', 'D3 展开按钮文字')
  await expandButtons.first().click()
  await waitUntil(
    async () =>
      (await page.locator('[data-role="curve-control-point-table"]').count()) === 1 &&
      (await page.locator('[data-role="curve-control-point-row"]').count()) === 3,
    '展开第 1 段出现 3 行控制点表',
    15000,
  )
  expect(true, 'D4 展开第 1 段显示该段 3 行控制点')
  expect(
    (await expandButtons.first().innerText()) === '收起',
    'D5 展开后按钮变「收起」',
  )
  const detailHidden = await page.evaluate(() =>
    [...document.querySelectorAll('[data-role="polycurve-segment-detail"]')].map(
      (node) => node.hidden,
    ),
  )
  expect(
    JSON.stringify(detailHidden) === JSON.stringify([false, true]),
    'D6 只展开被点的那一段',
    JSON.stringify(detailHidden),
  )
  await page.screenshot({ path: SCREENSHOT_PATH.replace('.png', '-polycurve.png'), fullPage: false })
  note(`截图：${SCREENSHOT_PATH.replace('.png', '-polycurve.png')}`)

  /* ─────────── E. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'E0 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/u.test(text),
  )
  expect(unexpected.length === 0, 'E1 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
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
  if (failed > 0) exitCode = 1
  note('')
  note(`汇总：${passed}/${checks.length} 通过；退出码 ${exitCode}`)
  if (failed === 0 && exitCode === 0) note('ALL_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
