/**
 * **DXF 椭圆（ELLIPSE）/ 样条（SPLINE）导入为轴线**真机验收（P326）。
 *
 * 自起 struct 演示服务（隔离 `/tmp/axes-import-ellipse-*`，端口默认 5941，
 * **不碰 5199**），真实 Chromium + WebGL + **新** draft-rs wasm：
 *
 *  1. 写临时 DXF 夹具：AXIS 图层 = LINE×1 + ELLIPSE(旋转 90°)×1 +
 *     SPLINE(三次、4 控制点)×1；`$INSUNITS=4`（毫米）；
 *  2. `buildWorkspace('portal-frame')` 打开门式刚架，确认导入前轴线 0 条；
 *  3. 页面点 Ribbon「导入轴网」→ 上传夹具 → 检查类型复选框含椭圆 / 样条；
 *  4. 直接确认导入 → 断言 `GET /api/struct/axes`：
 *     line×1 + ellipse×1 + nurbs-curve×1，椭圆半径 / xAxis（旋转）、
 *     样条 degree / 控制点数 / 节点重数；
 *  5. `window.__structAxes()` 叠加层：count=3、drawn=true、segmentCount>0；
 *  6. 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`，并已重建 draft-rs wasm）：
 *   node docs/ui-mockups/real/axes-import-ellipse-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/axes-import-ellipse-verify-log.txt`
 * 截图：`docs/ui-mockups/real/axes-import-ellipse.png`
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
const PORT = Number(process.env.BIO_AXES_IMPORT_ELLIPSE_PORT ?? 5941)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/axes-import-ellipse-data'
const WORKSPACE_DIR = '/tmp/axes-import-ellipse-workspace'
const FIXTURE_PATH = '/tmp/axes-import-ellipse-fixture.dxf'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'axes-import-ellipse-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'axes-import-ellipse.png')
const DRAFT_MODULE =
  process.env.DRAFT_MODULE ?? resolve(REPO, '../draft-rs/pkg/draft_io.js')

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
 * AXIS 图层（图纸单位 mm）：LINE + 半椭圆（长轴沿 +Y，即旋转 90°）+
 * 三次样条。`$INSUNITS=4` → 服务端建议 unitScale=0.001。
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
1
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
ELLIPSE
8
AXIS
10
3000.0
20
3000.0
30
0.0
11
0.0
21
300.0
31
0.0
40
0.5
41
0.0
42
3.141592653589793
0
SPLINE
8
AXIS
70
8
71
3
72
8
73
4
40
0.0
40
0.0
40
0.0
40
0.0
40
1.0
40
1.0
40
1.0
40
1.0
10
0.0
20
0.0
30
0.0
10
1000.0
20
2000.0
30
0.0
10
2000.0
20
-1000.0
30
0.0
10
3000.0
20
0.0
30
0.0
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
  expect(true, 'A0 演示服务启动（BIO_PROFILE=struct + 新 DRAFT_MODULE）')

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
  await button.click({ force: true })
  await wait(300)

  // M0：文件选择走宿主 api.fileIO.pick（upload / 本机路径双模）。默认部署
  // localFiles=false → 直接弹 `<input type=file>`；Playwright 必须接管 chooser。
  const pickButton = page.locator('.bio-axes-import [data-role="pick"]').first()
  await pickButton.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'B2 点击命令打开「导入轴网」对话框')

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
  expect(fileInfo.includes('DXF') && fileInfo.includes('3'), 'C1 文件信息：DXF · 3 个图元', fileInfo)
  const unitText = await page.locator('[data-role="unit-hint"]').innerText()
  expect(unitText.includes('0.001'), 'C2 单位建议来自 $INSUNITS=4（mm→0.001）', unitText)

  const ellipseCheckbox = page.locator('input[data-kind="ellipse"]').first()
  const splineCheckbox = page.locator('input[data-kind="spline"]').first()
  expect(
    (await ellipseCheckbox.count()) === 1 && (await splineCheckbox.count()) === 1,
    'C3 类型复选框含「椭圆」「样条」（P326）',
  )
  expect(
    (await ellipseCheckbox.isChecked()) && (await splineCheckbox.isChecked()),
    'C4 椭圆 / 样条默认勾选',
  )

  const previewText = () => page.locator('[data-role="preview"]').innerText()
  await waitUntil(async () => (await previewText()).includes('3'), '默认全选预览为 3 条', 15000)
  expect(true, 'C5 默认全选：预览将创建 3 条轴线', (await previewText()).trim())

  /* ─────────── D. 确认导入 ─────────── */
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
  expect(
    importResponse.status() === 200 && importBody?.ok === true,
    'D1 POST /api/struct/axes/import 返回 200',
    JSON.stringify(importBody).slice(0, 400),
  )
  expect(importBody?.created === 3, 'D2 响应 created=3', String(importBody?.created))
  expect(
    Array.isArray(importBody?.ids) && importBody.ids.length === 3,
    'D3 响应 ids 有 3 个',
    JSON.stringify(importBody?.ids),
  )
  expect(
    importBody?.skipped?.total === 0,
    'D4 无跳过（LINE / ELLIPSE / SPLINE 全部导入）',
    JSON.stringify(importBody?.skipped),
  )

  await waitUntil(
    async () => (await page.locator('.bio-axes-import').count()) === 0,
    '导入成功后对话框关闭',
    20000,
  )
  expect(true, 'D5 导入成功后对话框关闭')

  /* ─────────── E. 服务端状态 + 页面叠加层 ─────────── */
  const listed = await requestJson('/api/struct/axes')
  const axes = Array.isArray(listed.json?.axes) ? listed.json.axes : []
  expect(listed.status === 200 && axes.length === 3, 'E1 GET /api/struct/axes 新增 3 条', String(axes.length))
  const kindCounts = axes.reduce((counts, axis) => {
    const kind = axis?.curve?.kind ?? '?'
    counts[kind] = (counts[kind] ?? 0) + 1
    return counts
  }, {})
  expect(
    kindCounts.line === 1 && kindCounts.ellipse === 1 && kindCounts['nurbs-curve'] === 1,
    'E2 轴线 kinds = line×1 / ellipse×1 / nurbs-curve×1',
    JSON.stringify(kindCounts),
  )

  const ellipseAxis = axes.find((axis) => axis?.curve?.kind === 'ellipse')
  expect(ellipseAxis !== undefined, 'E3 存在 ellipse 轴线', JSON.stringify(ellipseAxis))
  if (ellipseAxis !== undefined) {
    const curve = ellipseAxis.curve
    // 3000/3000 mm → 3/3 m；长轴 300 mm → 0.3 m；ratio 0.5 → 0.15 m；
    // 长轴初始沿 +Y（DXF major_axis=(0,300,0)）→ xAxis=(0,1,0)。
    const centerOk =
      Math.abs(curve.center[0] - 3) < 1e-9 &&
      Math.abs(curve.center[1] - 3) < 1e-9 &&
      Math.abs(curve.center[2]) < 1e-9
    const radiusOk =
      Math.abs(curve.majorRadius - 0.3) < 1e-9 &&
      Math.abs(curve.minorRadius - 0.15) < 1e-9
    const xAxisOk =
      Math.abs(curve.xAxis[0]) < 1e-9 &&
      Math.abs(curve.xAxis[1] - 1) < 1e-9 &&
      Math.abs(curve.xAxis[2]) < 1e-9
    expect(centerOk && radiusOk, 'E4 ellipse：center=[3,3,0]、majorRadius=0.3、minorRadius=0.15', JSON.stringify(curve))
    expect(xAxisOk, 'E5 ellipse：xAxis=(0,1,0)（长轴旋转 90°）', JSON.stringify(curve.xAxis))
  }

  const splineAxis = axes.find((axis) => axis?.curve?.kind === 'nurbs-curve')
  expect(splineAxis !== undefined, 'E6 存在 nurbs-curve 轴线', JSON.stringify(splineAxis))
  if (splineAxis !== undefined) {
    const curve = splineAxis.curve
    const degreeOk = curve.degree === 3
    const polesOk = Array.isArray(curve.controlPoints) && curve.controlPoints.length === 4
    const knotsOk =
      Array.isArray(curve.knots) &&
      curve.knots.length === 2 &&
      Math.abs(curve.knots[0]) < 1e-12 &&
      Math.abs(curve.knots[1] - 1) < 1e-12 &&
      Array.isArray(curve.multiplicities) &&
      curve.multiplicities.length === 2 &&
      curve.multiplicities[0] === 4 &&
      curve.multiplicities[1] === 4
    expect(degreeOk && polesOk, 'E7 nurbs：degree=3、控制点 4 个', JSON.stringify(curve))
    expect(knotsOk, 'E8 nurbs：knots=[0,1]、multiplicities=[4,4]', JSON.stringify({ knots: curve.knots, multiplicities: curve.multiplicities }))
  }

  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 3 && snapshot.drawn === true
  }, '轴线叠加层立即出现（window.__structAxes().count=3）', 30000)
  const snapshot = await axesSnapshot()
  expect(snapshot.count === 3, 'E9 window.__structAxes().count=3', String(snapshot.count))
  expect(
    snapshot.drawn === true && snapshot.segmentCount > 0,
    'E10 叠加层路径数 > 0（椭圆 / 样条真的进了 three 批次）',
    `segments=${snapshot.segmentCount}, samples=${snapshot.drawnSampleCount}`,
  )

  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  /* ─────────── F. 错误面 ─────────── */
  expect(pageErrors.length === 0, 'F1 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  const unexpected = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpected.length === 0, 'F2 0 非预期 console error', unexpected.join(' | ').slice(0, 300))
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
