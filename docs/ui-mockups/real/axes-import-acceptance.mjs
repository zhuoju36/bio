/**
 * **DXF/DWG 轴线导入**（上传 + 图层/类型过滤 + 预览）真机验收。
 *
 * 自起 struct 演示服务（隔离 `/tmp/axes-import-*`，端口默认 5936，**不碰
 * 5199**），真实 Chromium + WebGL + draft-rs wasm：
 *
 *  1. 用 `buildWorkspace('portal-frame')` 打开门式刚架；
 *  2. 写一个临时 DXF 夹具（2 图层：AXIS = line×2 + arc×1 + circle×1，
 *     TEXT = text×1；`$INSUNITS=4` 毫米）；
 *  3. 页面点 Ribbon「导入轴网」→ 文件框 `setInputFiles` → 取消勾选 TEXT →
 *     确认导入；
 *  4. 断言：`GET /api/struct/axes` 新增 4 条（line 2、arc 2 —— CIRCLE 用
 *     整圆弧表示）、`window.__structAxes().count=4`、响应里跳过 text×1；
 *  5. 再 `POST /api/struct/undo` **一次** → 轴线回到 0（证明一条 undo）；
 *  6. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/axes-import-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-import-verify-log.txt`
 * 截图：`docs/ui-mockups/real/axes-import.png`
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_AXES_IMPORT_PORT ?? 5936)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-import-data'
const WORKSPACE_DIR = '/tmp/axes-import-workspace'
const FIXTURE_PATH = '/tmp/axes-import-fixture.dxf'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-import-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-import.png')
const DRAFT_MODULE = resolve(REPO, '../draft-rs/pkg/draft_io.js')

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

if (!existsSync(DRAFT_MODULE)) {
  console.error(`缺少 draft-rs 的 wasm 产物：${DRAFT_MODULE}`)
  process.exit(2)
}
if (!existsSync(CHROME)) {
  console.error(`缺少 Chromium：${CHROME}`)
  process.exit(2)
}

/* ─────────────────────────── DXF 夹具 ─────────────────────────── */

/**
 * 2 个业务图层：AXIS（line×2 + arc×1 + circle×1，图纸单位 mm）与
 * TEXT（text×1，必须被跳过）。`$INSUNITS=4` 让服务端建议 unitScale=0.001。
 */
const FIXTURE_DXF = `0
SECTION
2
HEADER
9
$ACADVER
1
AC1015
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
2
0
LAYER
2
AXIS
70
0
62
7
6
CONTINUOUS
0
LAYER
2
TEXT
70
0
62
1
6
CONTINUOUS
0
ENDTAB
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
AXIS
10
0.0
20
0.0
30
0.0
11
6000.0
21
0.0
31
0.0
0
LINE
8
AXIS
10
0.0
20
3000.0
30
0.0
11
6000.0
21
3000.0
31
0.0
0
ARC
8
AXIS
10
3000.0
20
0.0
30
0.0
40
1000.0
50
0.0
51
90.0
0
CIRCLE
8
AXIS
10
3000.0
20
3000.0
30
0.0
40
500.0
0
TEXT
8
TEXT
10
0.0
20
4000.0
30
0.0
40
250.0
1
AX
0
ENDSEC
0
EOF
`
writeFileSync(FIXTURE_PATH, FIXTURE_DXF)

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
    DRAFT_MODULE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}，DRAFT_MODULE=${DRAFT_MODULE}）`)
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
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct + DRAFT_MODULE）')

  /* ─────────── A. 打开工作区 ─────────── */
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

  const before = await requestJson('/api/struct/axes')
  expect(
    before.status === 200 && Array.isArray(before.json?.axes) && before.json.axes.length === 0,
    'A2 导入前轴线为 0 条',
    before.text.slice(0, 160),
  )

  /* ─────────── B. 页面 + Ribbon ─────────── */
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
  const axesSnapshot = () =>
    page.evaluate(() => {
      const hook = window.__structAxes
      return typeof hook === 'function' ? hook() : null
    })

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    30000,
  )
  await waitUntil(
    async () => (await command('struct.axes.import').count()) === 1,
    '「导入轴网」命令注册',
    30000,
  )
  expect(true, 'B1 页面外壳 + 功能区装配完成（含导入轴网按钮）')

  await tab('define').click()
  await wait(250)
  const button = command('struct.axes.import')
  await button.waitFor({ state: 'visible', timeout: 15000 })
  const buttonText = (await button.innerText()).replace(/\s+/g, '')
  expect(buttonText.includes('导入轴网'), 'B2 Ribbon 按钮文字是「导入轴网」', buttonText)

  await button.click({ force: true })
  await wait(300)

  // M0：文件选择走宿主 api.fileIO.pick（upload / 本机路径双模）。默认部署
  // localFiles=false → 直接弹 `<input type=file>`；Playwright 必须接管 chooser。
  const pickButton = page.locator('.bio-axes-import [data-role="pick"]').first()
  await pickButton.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'B3 点击命令打开「导入轴网」对话框')

  /* ─────────── C. 上传扫描 ─────────── */
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15000 }),
    pickButton.click(),
  ])
  await fileChooser.setFiles(FIXTURE_PATH)
  await waitUntil(
    async () => (await page.locator('input[data-layer="AXIS"]').count()) === 1,
    '扫描结果返回并渲染图层列表',
    30000,
  )
  const fileInfo = await page.locator('[data-role="file-info"]').innerText()
  expect(fileInfo.includes('DXF') && fileInfo.includes('5'), 'C1 文件信息：DXF · 5 个图元', fileInfo)
  const unitText = await page.locator('[data-role="unit-hint"]').innerText()
  expect(unitText.includes('0.001'), 'C2 单位建议来自 $INSUNITS=4（mm→0.001）', unitText)

  const previewText = () => page.locator('[data-role="preview"]').innerText()
  await waitUntil(async () => (await previewText()).includes('4'), '默认全选预览为 4 条', 15000)
  expect(true, 'C3 默认全选：预览将创建 4 条轴线', (await previewText()).trim())

  // 取消勾选 TEXT 图层（line/arc/circle 在 AXIS 上）。
  await page.locator('input[data-layer="TEXT"]').uncheck()
  await wait(200)
  const filteredPreview = await previewText()
  const filteredSkip = await page.locator('[data-role="skip"]').innerText()
  expect(filteredPreview.includes('4'), 'C4 只勾 AXIS：将创建 4 条', filteredPreview)
  expect(filteredSkip.includes('1'), 'C5 只勾 AXIS：跳过 1 个（TEXT）', filteredSkip)

  /* ─────────── D. 确认导入 ─────────── */
  // 按钮在对话框 footer（不在正文 .bio-axes-import 里）。
  const importButton = page.locator('button[data-action="import"]').first()
  await importButton.waitFor({ state: 'visible', timeout: 15000 })
  const [importResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes('/api/struct/axes/import?') &&
        !response.url().includes('/scan'),
      { timeout: 60000 },
    ),
    importButton.click(),
  ])
  const importBody = await importResponse.json()
  expect(importResponse.status() === 200 && importBody?.ok === true, 'D1 POST /api/struct/axes/import 返回 200', JSON.stringify(importBody).slice(0, 400))
  expect(importBody?.created === 4, 'D2 响应 created=4', String(importBody?.created))
  expect(
    Array.isArray(importBody?.ids) && importBody.ids.length === 4,
    'D3 响应 ids 有 4 个',
    JSON.stringify(importBody?.ids),
  )
  expect(
    importBody?.skipped?.byKind?.text === 1,
    'D4 跳过报告含 text×1',
    JSON.stringify(importBody?.skipped),
  )
  expect(
    Array.isArray(importBody?.skipped?.reasons) &&
      importBody.skipped.reasons.some((reason) => (reason?.rawTypes ?? []).includes('TEXT')),
    'D5 跳过原因写明 TEXT（图层未选中）',
    JSON.stringify(importBody?.skipped?.reasons),
  )

  // 成功后会刷新 /api/struct/state 并关闭对话框。
  await waitUntil(
    async () => (await page.locator('.bio-axes-import').count()) === 0,
    '导入成功后对话框关闭',
    20000,
  )
  expect(true, 'D6 导入成功后对话框关闭')

  /* ─────────── E. 服务端状态 + 页面叠加层 ─────────── */
  const listed = await requestJson('/api/struct/axes')
  const axes = Array.isArray(listed.json?.axes) ? listed.json.axes : []
  expect(listed.status === 200 && axes.length === 4, 'E1 GET /api/struct/axes 新增 4 条', String(axes.length))
  const kindCounts = axes.reduce((counts, axis) => {
    const kind = axis?.curve?.kind ?? '?'
    counts[kind] = (counts[kind] ?? 0) + 1
    return counts
  }, {})
  expect(kindCounts.line === 2, 'E2 轴线里 line×2', JSON.stringify(kindCounts))
  expect(
    kindCounts.arc === 2,
    'E3 轴线里 arc×2（ARC + CIRCLE 整圆弧表示）',
    JSON.stringify(kindCounts),
  )
  const circleAxis = axes.find((axis) => axis?.name?.includes('CIRCLE'))
  expect(
    circleAxis !== undefined &&
      Math.abs(circleAxis.curve.radius - 0.5) < 1e-12 &&
      Math.abs(circleAxis.curve.endAngle - Math.PI * 2) < 1e-12,
    'E4 CIRCLE → 整圆弧：500 mm → radius=0.5 m、endAngle=2π',
    JSON.stringify(circleAxis?.curve),
  )

  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 4 && snapshot.drawn === true
  }, '轴线叠加层立即出现（window.__structAxes().count=4）', 30000)
  const snapshot = await axesSnapshot()
  expect(snapshot.count === 4, 'E5 window.__structAxes().count=4', String(snapshot.count))
  expect(snapshot.drawn === true && snapshot.segmentCount > 0, 'E6 导入后轴线真的进了 three 批次', `segments=${snapshot.segmentCount}`)

  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── F. 一次 undo 回到 0 ─────────── */
  const undone = await postJson('/api/struct/undo', {})
  expect(undone.status === 200 && undone.json?.ok === true, 'F1 POST /api/struct/undo 成功', undone.text.slice(0, 200))
  const after = await requestJson('/api/struct/axes')
  expect(
    after.status === 200 && Array.isArray(after.json?.axes) && after.json.axes.length === 0,
    'F2 一次 undo 后轴线回到 0（整批一条撤销步）',
    String(after.json?.axes?.length),
  )
  await waitUntil(async () => {
    const current = await axesSnapshot()
    return current !== null && current.count === 0
  }, '撤销后叠加层清空', 20000)
  expect(true, 'F3 window.__structAxes().count=0（叠加层随状态刷新）')

  /* ─────────── G. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'G1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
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
  try {
    child.kill('SIGTERM')
  } catch {
    // 已退出。
  }
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`结果：${passed}/${checks.length} PASS`)
  note(exitCode === 0 && passed === checks.length ? 'ALL_OK' : 'NOT_OK')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`日志：${LOG_PATH}`)
  process.exitCode = exitCode
}
