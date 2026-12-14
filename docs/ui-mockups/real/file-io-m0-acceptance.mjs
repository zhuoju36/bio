/**
 * **统一文件 IO 边界 M0** 真机验收：能力检测 + 本机路径安全层 + 打开/导入双模。
 *
 * 自起 **struct** 演示服务（隔离 `/tmp/file-io-m0-*`，端口默认 5946，**不碰
 * 5199**），真实 Chromium + draft-rs wasm，分两个实例验证「同一条路径在两种
 * 部署下行为必须不同」：
 *
 *  实例 A（`BIO_LOCAL_FILE_ROOTS=<临时夹具目录>`）：
 *   1. `GET /api/file-io` → `localFiles=true`、`roots` 含夹具目录；
 *   2. 轴网：页面「导入轴网」→ 选来源 → **本机路径**输入框 → 扫描（ELLIPSE /
 *      SPLINE 夹具）→ 导入 → 断言 `GET /api/struct/axes` 三类轴线都创建；
 *   3. 越界路径 `/etc/passwd` → 403 `file-path-outside-roots`；
 *   4. 结构项目：`POST /api/struct/document/open` 的 `{source:{kind:'path'}}`
 *      → 文档打开成功；
 *   5. 页面：`window.__bioFileIO.capabilities()` 可读；**上传方式仍工作**
 *      （路径对话框点「上传文件」→ `<input type=file>` `setInputFiles` →
 *      扫描结果照常渲染）；
 *   6. 0 pageerror。
 *
 *  实例 B（不设 roots，Web 默认部署）：
 *   7. `GET /api/file-io` → `localFiles=false`、`roots=[]`；
 *   8. 同一条路径请求 → 403 `local-files-unavailable`（结构项目 + 轴网两处）。
 *
 * 用法（仓库根目录；先 `pnpm run build`，并已重建 draft-rs wasm）：
 *   node docs/ui-mockups/real/file-io-m0-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m0-verify-log.txt`
 * 截图：`docs/ui-mockups/real/file-io-m0.png`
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
const PORT = Number(process.env.BIO_FILE_IO_PORT ?? 5946)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/file-io-m0-data'
const WORKSPACE_DIR = '/tmp/file-io-m0-workspace'
const FIXTURE_DIR = '/tmp/file-io-m0-fixtures'
const DXF_PATH = resolve(FIXTURE_DIR, 'axis-ellipse.dxf')
const PROJECT_PATH = resolve(FIXTURE_DIR, 'portal-frame.bio.json')
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'file-io-m0-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'file-io-m0.png')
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

/* ─────────────────────────── 夹具 ─────────────────────────── */

/**
 * AXIS 图层（图纸单位 mm）：LINE + 半椭圆（长轴沿 +Y）+ 三次样条。
 * `$INSUNITS=4` → 服务端建议 unitScale=0.001。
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
rmSync(FIXTURE_DIR, { recursive: true, force: true })
mkdirSync(FIXTURE_DIR, { recursive: true })
writeFileSync(DXF_PATH, FIXTURE_DXF)
const workspace = buildWorkspace(WORKSPACE)
writeFileSync(PROJECT_PATH, JSON.stringify(workspace.document, null, 2))
note(`夹具：${DXF_PATH}（LINE + ELLIPSE + SPLINE，mm）`)
note(`夹具：${PROJECT_PATH}（${workspace.document.name}）`)

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

/* ─────────────────────────── 演示服务 ─────────────────────────── */

/**
 * 起一个 struct 演示服务。
 *
 * @param {{ roots?: string, tag: string }} options `roots` 缺省表示 Web 部署默认（不开放本机路径）
 */
async function startServer({ roots, tag }) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(ACTUAL_PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      DRAFT_MODULE,
      ...(roots === undefined ? {} : { BIO_LOCAL_FILE_ROOTS: roots }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`${tag} 演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}${roots === undefined ? '，无 roots' : `，roots=${roots}`}）`)
  let buffer = ''
  const collect = (chunk, prefix = '') => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(`${prefix}${line}`)
      if (line.includes('已启动') || line.includes('文件 IO：')) note(`${tag} SERVER ${line}`)
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => collect(chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => collect(chunk, '[stderr] '))

  const started = Date.now()
  while (Date.now() - started < 180000) {
    if (lines.some((line) => line.includes('已启动'))) return { child, lines }
    if (child.exitCode !== null) {
      throw new Error(`${tag} 服务提前退出（exit=${child.exitCode}）：\n${lines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`${tag} 服务 180000 ms 内没有启动：\n${lines.join('\n')}`)
}

async function stopServer(child) {
  if (child === null || child === undefined || child.exitCode !== null) return
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit))
  child.kill('SIGTERM')
  const timeout = new Promise((resolveTimeout) => setTimeout(resolveTimeout, 8000, 'timeout'))
  const result = await Promise.race([exited, timeout])
  if (result === 'timeout') {
    child.kill('SIGKILL')
    await new Promise((resolveExit) => child.once('exit', resolveExit))
  }
}

const postAxesScan = (source) => postJson('/api/struct/axes/import/scan', { source })
const postDocumentOpen = (source) => postJson('/api/struct/document/open', { source })

let serverA = null
let serverB = null
let browser = null
let page = null
let exitCode = 1
try {
  /* ═══════════════ A. 开放本机路径的部署 ═══════════════ */
  serverA = await startServer({ roots: FIXTURE_DIR, tag: '[A]' })
  note(`[A] 演示服务已启动：${BASE}`)

  const fileIo = await requestJson('/api/file-io')
  expect(
    fileIo.status === 200 && fileIo.json?.ok === true,
    'A1 GET /api/file-io 返回 200 + ok',
    fileIo.text.slice(0, 240),
  )
  const caps = fileIo.json?.capabilities ?? {}
  expect(caps.upload === true, 'A2 capabilities.upload=true')
  expect(caps.localFiles === true, 'A3 capabilities.localFiles=true（配了 BIO_LOCAL_FILE_ROOTS）')
  expect(caps.serverFiles === false, 'A4 capabilities.serverFiles=false（默认关）')
  expect(
    Array.isArray(caps.roots) && caps.roots.includes(FIXTURE_DIR),
    'A5 capabilities.roots 含夹具目录（realpath 后）',
    JSON.stringify(caps.roots),
  )
  expect(
    Number.isSafeInteger(caps.maxUploadBytes) && caps.maxUploadBytes === 200 * 1024 * 1024,
    'A6 maxUploadBytes 默认 200 MB',
    String(caps.maxUploadBytes),
  )

  /* ─── A7 轴网：路径方式导入 ─── */
  const opened = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    'A7 门式刚架夹具打开（轴网导入前）',
    opened.text.slice(0, 200),
  )
  const before = await requestJson('/api/struct/axes')
  expect(
    before.json?.axes?.length === 0,
    'A8 导入前轴线 0 条',
    String(before.json?.axes?.length),
  )

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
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
  expect(true, 'A9 页面外壳 + 功能区装配')

  // 页面宿主能力可读（与 HTTP 同一份缓存入口）。
  const pageCaps = await page.evaluate(() => window.__bioFileIO.capabilities())
  expect(
    pageCaps?.localFiles === true && pageCaps?.roots?.includes('/tmp/file-io-m0-fixtures'),
    'A10 window.__bioFileIO.capabilities() 可读且与 HTTP 一致',
    JSON.stringify(pageCaps),
  )

  await tab('define').click()
  await wait(250)
  await command('struct.axes.import').click({ force: true })
  const pickButton = page.locator('.bio-axes-import [data-role="pick"]').first()
  await pickButton.waitFor({ state: 'visible', timeout: 15000 })
  expect(true, 'A11 点击「导入轴网」打开对话框（选择来源按钮）')

  // 路径对话框：localFiles=true 且没有原生壳 → 本机路径输入框。
  await pickButton.click()
  const pathInput = page.locator('[data-role="file-io-path"]').first()
  await pathInput.waitFor({ state: 'visible', timeout: 15000 })
  expect(
    (await page.locator('button[data-action="upload"]').count()) === 1,
    'A12 路径对话框同时提供「上传文件」退路',
  )
  const hintText = await page.locator('[data-role="file-io-hint"]').first().innerText()
  expect(
    hintText.includes('/tmp/file-io-m0-fixtures'),
    'A13 路径对话框提示允许根',
    hintText.slice(0, 160),
  )
  await pathInput.fill(DXF_PATH)
  await page.locator('button[data-action="confirm"]').first().click()

  await waitUntil(
    async () => (await page.locator('input[data-layer="AXIS"]').count()) === 1,
    '路径扫描返回并渲染图层列表',
    30000,
  )
  expect(true, 'A14 路径方式扫描成功（AXIS 图层出现）')
  const kindEllipse = page.locator('input[data-kind="ellipse"]').first()
  const kindSpline = page.locator('input[data-kind="spline"]').first()
  expect(
    (await kindEllipse.count()) === 1 && (await kindSpline.count()) === 1,
    'A15 夹具含 ELLIPSE / SPLINE（类型复选框出现）',
  )
  const previewText = await page.locator('[data-role="preview"]').innerText()
  expect(previewText.includes('3'), 'A16 默认全选预览 3 条', previewText.trim())

  const importButton = page.locator('button[data-action="import"]').first()
  const [importResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes('/api/struct/axes/import') &&
        !response.url().includes('/scan'),
      { timeout: 60000 },
    ),
    importButton.click(),
  ])
  const importBody = await importResponse.json()
  expect(
    importResponse.status() === 200 && importBody?.ok === true && importBody?.created === 3,
    'A17 路径来源导入 200 + created=3',
    JSON.stringify(importBody).slice(0, 360),
  )
  await waitUntil(
    async () => (await page.locator('.bio-axes-import').count()) === 0,
    '导入成功后对话框关闭',
    20000,
  )
  const listed = await requestJson('/api/struct/axes')
  const axes = Array.isArray(listed.json?.axes) ? listed.json.axes : []
  const kinds = axes.reduce((counts, axis) => {
    const kind = axis?.curve?.kind ?? '?'
    counts[kind] = (counts[kind] ?? 0) + 1
    return counts
  }, {})
  expect(
    axes.length === 3 && kinds.line === 1 && kinds.ellipse === 1 && kinds['nurbs-curve'] === 1,
    'A18 GET /api/struct/axes = line×1 / ellipse×1 / nurbs-curve×1',
    JSON.stringify(kinds),
  )
  await waitUntil(async () => {
    const snapshot = await axesSnapshot()
    return snapshot !== null && snapshot.count === 3 && snapshot.drawn === true
  }, '轴线叠加层出现（count=3、drawn=true）', 30000)
  expect(true, 'A19 window.__structAxes() 叠加层 count=3 / drawn=true')

  /* ─── A20 越界路径 403 ─── */
  const outside = await postAxesScan({ kind: 'path', path: '/etc/passwd' })
  expect(
    outside.status === 403 && outside.json?.error?.code === 'file-path-outside-roots',
    'A20 越界路径 /etc/passwd → 403 file-path-outside-roots',
    outside.text.slice(0, 240),
  )

  /* ─── A21 结构项目：路径方式打开 ─── */
  const projectOpen = await postDocumentOpen({ kind: 'path', path: PROJECT_PATH })
  expect(
    projectOpen.status === 200 && projectOpen.json?.ok === true,
    'A21 结构项目 {source:path} 打开 200',
    projectOpen.text.slice(0, 240),
  )
  const documentJson = await requestJson('/api/struct/document.json')
  expect(
    documentJson.status === 200 && documentJson.json?.name === workspace.document.name,
    'A22 打开的文档就是夹具项目（name 一致）',
    `${documentJson.json?.name} vs ${workspace.document.name}`,
  )

  /* ─── A23 上传方式仍工作（path 对话框的「上传文件」） ─── */
  await command('struct.axes.import').click({ force: true })
  const pickAgain = page.locator('.bio-axes-import [data-role="pick"]').first()
  await pickAgain.waitFor({ state: 'visible', timeout: 15000 })
  await pickAgain.click()
  const uploadFallback = page.locator('button[data-action="upload"]').first()
  await uploadFallback.waitFor({ state: 'visible', timeout: 15000 })
  // Playwright 会接管 file chooser：必须同时等待事件并 setFiles，否则
  // headless 下没有处理方时会自动取消（宿主会按 cancel 清掉临时 input）。
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15000 }),
    uploadFallback.click(),
  ])
  const uploadInput = fileChooser.element()
  const inputShape = await uploadInput.evaluate(
    (element) => `${element.tagName.toLowerCase()}:${element.type}:${element.dataset?.role ?? ''}`,
  )
  expect(
    inputShape === 'input:file:file-io',
    'A23 上传来源仍是 <input type=file>（data-role=file-io）',
    inputShape,
  )
  await fileChooser.setFiles(DXF_PATH)
  await waitUntil(
    async () => (await page.locator('input[data-layer="AXIS"]').count()) === 1,
    '上传方式扫描返回并渲染图层列表',
    30000,
  )
  expect(true, 'A24 上传方式（<input type=file> setFiles）仍工作')
  // 取消（不重复导入）：只保留上面 A17 的 3 条。
  await page.locator('button[data-action="cancel"]').first().click()
  await wait(300)

  await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)

  const unexpectedConsole = consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(pageErrors.length === 0, 'A25 0 pageerror', pageErrors.join(' | ').slice(0, 300))
  expect(unexpectedConsole.length === 0, 'A26 0 非预期 console error', unexpectedConsole.join(' | ').slice(0, 300))

  /* ═══════════════ B. Web 默认部署（无 roots） ═══════════════ */
  await browser.close()
  browser = null
  await stopServer(serverA.child)
  serverA = null

  serverB = await startServer({ tag: '[B]' })
  note(`[B] 演示服务已启动（无 roots）：${BASE}`)

  const defaultCaps = await requestJson('/api/file-io')
  expect(
    defaultCaps.status === 200 && defaultCaps.json?.capabilities?.localFiles === false,
    'B1 无 roots 部署 localFiles=false',
    defaultCaps.text.slice(0, 200),
  )
  expect(
    Array.isArray(defaultCaps.json?.capabilities?.roots) &&
      defaultCaps.json.capabilities.roots.length === 0,
    'B2 无 roots 部署 roots=[]',
  )

  const defaultAxes = await postAxesScan({ kind: 'path', path: DXF_PATH })
  expect(
    defaultAxes.status === 403 && defaultAxes.json?.error?.code === 'local-files-unavailable',
    'B3 轴网路径请求 → 403 local-files-unavailable',
    defaultAxes.text.slice(0, 240),
  )
  const defaultOpen = await postDocumentOpen({ kind: 'path', path: PROJECT_PATH })
  expect(
    defaultOpen.status === 403 && defaultOpen.json?.error?.code === 'local-files-unavailable',
    'B4 结构项目路径打开 → 403 local-files-unavailable',
    defaultOpen.text.slice(0, 240),
  )
  // 上传基线仍在：同一部署下 upload 来源可用（坏文件应报 400/422 而不是 403）。
  const uploadScan = await postJson('/api/struct/axes/import/scan', {
    source: { kind: 'upload', name: 'axis-ellipse.dxf', bytesBase64: Buffer.from(FIXTURE_DXF).toString('base64') },
  })
  expect(
    uploadScan.status === 200 && uploadScan.json?.ok === true,
    'B5 同一部署下 upload 来源仍可用（200）',
    uploadScan.text.slice(0, 240),
  )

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
    await stopServer(serverA?.child)
  } catch {
    // 已退出。
  }
  try {
    await stopServer(serverB?.child)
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
