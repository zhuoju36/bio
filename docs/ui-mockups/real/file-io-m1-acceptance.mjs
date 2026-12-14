/**
 * **统一文件 IO 边界 M1** 真机验收：导出双模（下载 / 本机路径）。
 *
 * 自起演示服务（隔离 `/tmp/file-io-m1-*`，端口默认 **5947**，**不碰 5199**），
 * 分三个实例把"同一份导出在下载 / 写盘两种目标下字节必须一致"钉住：
 *
 *  实例 A（`struct` profile，`BIO_LOCAL_FILE_ROOTS=<临时夹具目录>`）：
 *   1. `GET /api/file-io` → `localFiles=true`、roots 含夹具目录；
 *   2. 打开门式刚架工作区 → 浏览器里「文件 → 导出模型」先弹「保存到本机
 *      路径 / 下载」对话框 → 填路径 → 断言文件出现、内容以 CSV 表头/BOM 开头；
 *   3. HTTP 两态：model.csv / results.csv / DXF / S2K 的下载字节与写盘字节
 *      **逐字节一致**，且各自开头正确（CSV 表头、DXF `0\nSECTION`、S2K 文件头）；
 *   4. 覆盖口径：同一路径再导出一次 → 200 + `overwrote:true`（允许覆盖）；
 *   5. 越界路径 `/etc/passwd` → 403 `file-path-outside-roots`；
 *   6. 导出不改文档 / 不产生 undo（history.depth 前后一致）；0 pageerror。
 *
 *  实例 B（`modeling` profile，roots 同上）：
 *   7. `/api/geo/script` 创建两条直线 → DXF / 3DM 下载 vs 写盘逐字节一致；
 *      3DM 非空且头是 openNURBS 的 `3D Geometry File Format`；0 pageerror。
 *
 *  实例 C（`struct` profile，**不设 roots**，Web 默认部署）：
 *   8. model.csv 带 `sink=path` → 403 `local-files-unavailable`；
 *   9. 同一部署不带 sink → 200 + CSV 字节（下载仍然可用）。
 *
 * 用法（仓库根目录；先 `pnpm run build`，并已重建 draft-rs wasm）：
 *   node docs/ui-mockups/real/file-io-m1-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m1-verify-log.txt`
 * 截图：`docs/ui-mockups/real/file-io-m1.png`
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_FILE_IO_M1_PORT ?? 5947)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/file-io-m1-data'
const WORKSPACE_DIR = '/tmp/file-io-m1-workspace'
const FIXTURE_DIR = '/tmp/file-io-m1-fixtures'
const OUT_DIR = join(FIXTURE_DIR, 'out')
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'file-io-m1-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'file-io-m1.png')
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
async function requestBytes(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, headers: response.headers, bytes, text: bytes.toString('utf8') }
}
async function requestJson(path, init) {
  const result = await requestBytes(path, init)
  let json = null
  try {
    json = JSON.parse(result.text)
  } catch {
    json = null
  }
  return { ...result, json }
}
const postJson = (path, body, options = {}) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
    ...options,
  })

function readIfExists(path) {
  try {
    return readFileSync(path)
  } catch {
    return null
  }
}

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

rmSync(FIXTURE_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
const workspace = buildWorkspace(WORKSPACE)
note(`夹具：允许根 ${FIXTURE_DIR}（输出子目录 ${OUT_DIR}）`)
note(`夹具：工作区 ${WORKSPACE}（${workspace.document.name}，${workspace.document.members?.length ?? 0} 根构件）`)

/* ─────────────────────────── 演示服务 ─────────────────────────── */

async function startServer({ roots, profile, tag }) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(ACTUAL_PORT),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      DRAFT_MODULE,
      ...(roots === undefined ? {} : { BIO_LOCAL_FILE_ROOTS: roots }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(
    `${tag} 演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，profile=${profile}` +
      `${roots === undefined ? '，无 roots' : `，roots=${roots}`}）`,
  )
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

/** 浏览器页面（0 pageerror 是硬门槛）。 */
async function openPage(browser, query = '') {
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.goto(`${BASE}${query}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
    '功能区装配',
    60000,
  )
  return { page, pageErrors, consoleErrors }
}

/* ─────────────────────────── 断言辅助 ─────────────────────────── */

/** 文件“开头正确”的判定器：下载与写盘是**同一份字节**，只需验一次。 */
const HEADS = {
  csv: {
    describe: '开头是 UTF-8 BOM +「# 」CSV 表头',
    test: (bytes) => bytes.length > 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
  },
  modelCsv: {
    describe: '开头是 BOM +「# 节点」',
    test: (bytes) =>
      bytes.length > 3 &&
      bytes[0] === 0xef &&
      bytes[1] === 0xbb &&
      bytes[2] === 0xbf &&
      bytes.toString('utf8').startsWith('\uFEFF# 节点'),
  },
  dxf: {
    describe: '规范化（去缩进 / CRLF→LF）后开头是 0\\nSECTION',
    test: (bytes) => {
      const text = bytes.toString('utf8').replace(/\r\n/g, '\n').replace(/^\s+/u, '')
      return text.startsWith('0\nSECTION')
    },
  },
  s2k: {
    describe: '开头是 S2K 文件头（File … saved on export by BiO）',
    test: (bytes) => {
      const text = bytes.toString('utf8')
      return text.startsWith('File ') && text.includes('saved on export by BiO')
    },
  },
  threeDm: {
    describe: '开头是 openNURBS「3D Geometry File Format」',
    test: (bytes) => bytes.subarray(0, 23).toString('latin1') === '3D Geometry File Format',
  },
}

/** 下载 vs 写盘：字节逐字节一致 + 文件开头正确。 */
function expectSameBytes(label, downloadBytes, fileBytes, head) {
  const same = fileBytes !== null && Buffer.compare(downloadBytes, fileBytes) === 0
  expect(same, `${label}：写盘字节与下载字节逐字节一致`, `${downloadBytes.length} B`)
  const headOk = fileBytes !== null && fileBytes.length > 0 && head.test(fileBytes)
  expect(
    headOk,
    `${label}：${head.describe}`,
    JSON.stringify((fileBytes ?? Buffer.alloc(0)).subarray(0, 32).toString('latin1')),
  )
}

let serverA = null
let serverB = null
let serverC = null
let browser = null
let exitCode = 1
try {
  /* ═══════════════ A. struct：CSV / DXF / S2K（开放本机路径） ═══════════════ */
  serverA = await startServer({ roots: FIXTURE_DIR, profile: 'struct', tag: '[A]' })
  note(`[A] 演示服务已启动：${BASE}`)

  const fileIo = await requestJson('/api/file-io')
  expect(fileIo.status === 200 && fileIo.json?.ok === true, 'A1 GET /api/file-io 200 + ok')
  expect(fileIo.json?.capabilities?.localFiles === true, 'A2 localFiles=true（配了 roots）')
  expect(
    Array.isArray(fileIo.json?.capabilities?.roots) &&
      fileIo.json.capabilities.roots.includes(FIXTURE_DIR),
    'A3 roots 含夹具目录',
    JSON.stringify(fileIo.json?.capabilities?.roots),
  )

  const opened = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, 'A4 门式刚架工作区打开 200')
  const lockOpen = await requestJson('/api/struct/lock')
  const depthOpen = lockOpen.json?.history?.undoSteps

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const pageA = await openPage(browser, `?workspace=${WORKSPACE}`)
  await waitUntil(
    async () => {
      const doc = await requestJson('/api/struct/document.json')
      return doc.status === 200 && doc.json?.name === workspace.document.name
    },
    '页面 / 服务端工作区就绪',
    60000,
  )
  expect(true, 'A5 页面外壳 + 功能区装配（浏览器）')

  /* ─── A6 浏览器：文件 → 导出模型 → 目标对话框 → 保存到本机路径 ─── */
  const uiModelPath = join(OUT_DIR, 'ui-model.csv')
  await pageA.page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const exportModelCommand = pageA.page.locator('[data-command="struct.file.export-model"]').first()
  await exportModelCommand.waitFor({ state: 'visible', timeout: 30000 })
  await exportModelCommand.click({ force: true })
  const savePathInput = pageA.page.locator('[data-role="file-io-save-path"]').first()
  await savePathInput.waitFor({ state: 'visible', timeout: 30000 })
  const saveDialogShape = await pageA.page.evaluate(() => ({
    hint: document.querySelector('[data-role="file-io-save-hint"]')?.textContent ?? '',
    download: document.querySelector('button[data-action="download"]') !== null,
    confirm: document.querySelector('button[data-action="confirm"]') !== null,
  }))
  expect(
    saveDialogShape.download === true && saveDialogShape.confirm === true,
    'A6 目标对话框同时提供「下载」与「保存到本机路径」',
  )
  expect(
    saveDialogShape.hint.includes(FIXTURE_DIR),
    'A7 目标对话框提示允许根',
    saveDialogShape.hint.slice(0, 160),
  )
  await savePathInput.fill(uiModelPath)
  const [uiExportResponse] = await Promise.all([
    pageA.page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().includes('/api/struct/export/model.csv') &&
        response.url().includes('sink=path'),
      { timeout: 60000 },
    ),
    pageA.page.locator('button[data-action="confirm"]').first().click(),
  ])
  const uiExportBody = await uiExportResponse.json()
  expect(
    uiExportResponse.status() === 200 &&
      uiExportBody?.ok === true &&
      uiExportBody?.savedPath === uiModelPath,
    'A8 浏览器导出模型 → 服务端写盘 200 + savedPath',
    JSON.stringify(uiExportBody).slice(0, 240),
  )
  const uiModelBytes = await waitUntil(
    async () => readIfExists(uiModelPath),
    '浏览器导出的 model.csv 落盘',
    30000,
  )
  expect(
    uiModelBytes.subarray(0, 3).toString('hex') === 'efbbbf',
    'A9 浏览器导出的 CSV 保留 UTF-8 BOM',
    uiModelBytes.subarray(0, 8).toString('hex'),
  )

  /* ─── A10 model.csv：下载 vs 路径 ─── */
  const modelDownload = await requestBytes('/api/struct/export/model.csv')
  expect(
    modelDownload.status === 200 && modelDownload.bytes.length > 0,
    'A10 model.csv 下载 200 + 非空',
    `${modelDownload.bytes.length} B`,
  )
  const lockBeforeSolve = await requestJson('/api/struct/lock')
  const depthBeforeSolve = lockBeforeSolve.json?.history?.undoSteps
  expect(
    depthBeforeSolve === depthOpen,
    'A10b 浏览器导出不产生 undo（打开后 undoSteps 不变）',
    `${depthOpen} → ${depthBeforeSolve}`,
  )
  const modelPath = join(OUT_DIR, 'http-model.csv')
  const modelSink = await requestJson(
    `/api/struct/export/model.csv?sink=path&path=${encodeURIComponent(modelPath)}`,
  )
  expect(
    modelSink.status === 200 &&
      modelSink.json?.ok === true &&
      modelSink.json?.savedPath === modelPath,
    'A11 model.csv 写盘 200 + savedPath',
    modelSink.text.slice(0, 200),
  )
  expectSameBytes('A12 model.csv', modelDownload.bytes, readIfExists(modelPath), HEADS.modelCsv)
  expect(
    modelDownload.bytes.toString('utf8').startsWith('\uFEFF# 节点'),
    'A13 model.csv 表头是「# 节点」',
    JSON.stringify(modelDownload.bytes.subarray(0, 12).toString('utf8')),
  )

  /* ─── A14 results.csv：先求解 ─── */
  const solved = await postJson('/api/solve', {
    workspace: WORKSPACE,
    mode: 'strict',
    caseName: '',
  })
  expect(
    solved.status === 200 && solved.json?.ok !== false,
    'A14 门式刚架求解成功（M1 results.csv 前提）',
    solved.text.slice(0, 240),
  )
  const lockAfterSolve = await requestJson('/api/struct/lock')
  const depthAfterSolve = lockAfterSolve.json?.history?.undoSteps
  const state = await requestJson('/api/struct/state')
  const cases = state.json?.run?.result?.cases
  const caseNames = cases !== null && typeof cases === 'object' ? Object.keys(cases) : []
  const caseName = caseNames[0] ?? ''
  expect(caseNames.length > 0, 'A15 求解结果含工况', JSON.stringify(caseNames))

  const resultsQuery = caseName === '' ? '' : `?case=${encodeURIComponent(caseName)}`
  const resultsDownload = await requestBytes(`/api/struct/export/results.csv${resultsQuery}`)
  const resultsPath = join(OUT_DIR, 'http-results.csv')
  const resultsSinkQuery = caseName === '' ? '?sink=path' : `?case=${encodeURIComponent(caseName)}&sink=path`
  const resultsSink = await requestJson(
    `/api/struct/export/results.csv${resultsSinkQuery}&path=${encodeURIComponent(resultsPath)}`,
  )
  expect(
    resultsDownload.status === 200 && resultsDownload.bytes.length > 0,
    'A16 results.csv 下载 200 + 非空',
    `${resultsDownload.bytes.length} B`,
  )
  expect(
    resultsSink.status === 200 && resultsSink.json?.savedPath === resultsPath,
    'A17 results.csv 写盘 200 + savedPath',
    resultsSink.text.slice(0, 200),
  )
  expectSameBytes('A18 results.csv', resultsDownload.bytes, readIfExists(resultsPath), HEADS.csv)
  expect(
    resultsDownload.bytes.toString('utf8').includes('工况'),
    'A19 results.csv 表头含「工况」',
  )

  /* ─── A20 结构 DXF：下载 vs 路径 ─── */
  const dxfPayload = {
    scope: 'all',
    units: 'm',
    layerMode: 'kind',
    includeLinks: true,
    includeSupports: false,
    includeNodes: false,
  }
  const dxfDownloadResponse = await postJson('/api/struct/export-dxf', dxfPayload)
  const dxfDownloadBytes =
    typeof dxfDownloadResponse.json?.bytesBase64 === 'string'
      ? Buffer.from(dxfDownloadResponse.json.bytesBase64, 'base64')
      : Buffer.alloc(0)
  expect(
    dxfDownloadResponse.status === 200 &&
      dxfDownloadResponse.json?.ok === true &&
      dxfDownloadBytes.length > 0,
    'A20 结构 DXF 下载 200 + 非空',
    `${dxfDownloadBytes.length} B`,
  )
  const dxfPath = join(OUT_DIR, 'http-model.dxf')
  const dxfSink = await postJson('/api/struct/export-dxf', {
    ...dxfPayload,
    sink: { kind: 'path', path: dxfPath },
  })
  expect(
    dxfSink.status === 200 &&
      dxfSink.json?.ok === true &&
      dxfSink.json?.savedPath === dxfPath,
    'A21 结构 DXF 写盘 200 + savedPath',
    dxfSink.text.slice(0, 200),
  )
  expectSameBytes('A22 结构 DXF', dxfDownloadBytes, readIfExists(dxfPath), HEADS.dxf)

  /* ─── A23 结构 S2K：下载 vs 路径 ─── */
  const s2kDownload = await postJson('/api/struct/export-s2k', { units: 'm' })
  const s2kText = typeof s2kDownload.json?.text === 'string' ? s2kDownload.json.text : ''
  const s2kDownloadBytes = Buffer.from(s2kText, 'utf8')
  expect(
    s2kDownload.status === 200 && s2kDownload.json?.ok === true && s2kDownloadBytes.length > 0,
    'A23 结构 S2K 下载 200 + 非空',
    `${s2kDownloadBytes.length} B`,
  )
  const s2kPath = join(OUT_DIR, 'http-model.s2k')
  const s2kSink = await postJson('/api/struct/export-s2k', {
    units: 'm',
    sink: { kind: 'path', path: s2kPath },
  })
  expect(
    s2kSink.status === 200 && s2kSink.json?.savedPath === s2kPath,
    'A24 结构 S2K 写盘 200 + savedPath',
    s2kSink.text.slice(0, 200),
  )
  expectSameBytes('A25 结构 S2K', s2kDownloadBytes, readIfExists(s2kPath), HEADS.s2k)
  expect(
    s2kDownloadBytes.toString('utf8').startsWith('File ') &&
      s2kDownloadBytes.toString('utf8').includes('saved on export by BiO'),
    'A26 S2K 文件头正确',
    s2kText.slice(0, 80),
  )

  /* ─── A27 覆盖口径：同一路径再导出 → overwrote + warning ─── */
  const overwritten = await requestJson(
    `/api/struct/export/model.csv?sink=path&path=${encodeURIComponent(modelPath)}`,
  )
  expect(
    overwritten.status === 200 &&
      overwritten.json?.ok === true &&
      overwritten.json?.overwrote === true &&
      typeof overwritten.json?.warning === 'string' &&
      overwritten.json.warning.includes('已覆盖'),
    'A27 允许覆盖：第二次写同一路径 → overwrote:true + warning',
    overwritten.text.slice(0, 240),
  )
  expect(
    Buffer.compare(readIfExists(modelPath) ?? Buffer.alloc(0), modelDownload.bytes) === 0,
    'A28 覆盖后内容仍是同一份 CSV',
  )

  /* ─── A29 越界路径 403 ─── */
  const outside = await requestJson(
    `/api/struct/export/model.csv?sink=path&path=${encodeURIComponent('/etc/passwd')}`,
  )
  expect(
    outside.status === 403 && outside.json?.error?.code === 'file-path-outside-roots',
    'A29 越界路径 /etc/passwd → 403 file-path-outside-roots',
    outside.text.slice(0, 240),
  )

  /* ─── A30 导出不改文档 / 不产生 undo ─── */
  const lockAfterExports = await requestJson('/api/struct/lock')
  const depthAfterExports = lockAfterExports.json?.history?.undoSteps
  expect(
    depthAfterExports === depthAfterSolve,
    'A30 导出后 undoSteps 不变（导出不产生 undo）',
    `${depthAfterSolve} → ${depthAfterExports}`,
  )

  await pageA.page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)
  const unexpectedConsoleA = pageA.consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(pageA.pageErrors.length === 0, 'A31 0 pageerror（struct）', pageA.pageErrors.join(' | ').slice(0, 300))
  expect(
    unexpectedConsoleA.length === 0,
    'A32 0 非预期 console error（struct）',
    unexpectedConsoleA.join(' | ').slice(0, 300),
  )

  await pageA.page.close()
  await stopServer(serverA.child)
  serverA = null

  /* ═══════════════ B. modeling：3D DXF / 3DM（开放本机路径） ═══════════════ */
  serverB = await startServer({ roots: FIXTURE_DIR, profile: 'modeling', tag: '[B]' })
  note(`[B] 演示服务已启动（modeling）：${BASE}`)

  const created = await postJson('/api/geo/script', {
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'line', start: [0, 0, 0], end: [6, 3, 0] },
          { kind: 'line', start: [0, 0, 0], end: [0, 5, 0] },
        ],
      },
    ],
  })
  expect(created.status === 200 && created.json?.ok === true, 'B1 3D 文档创建两条直线 200')

  /* ─── B2 3D DXF：下载 vs 路径 ─── */
  const geoDxfDownload = await postJson('/api/geo/export-dxf', {})
  const geoDxfBytes =
    typeof geoDxfDownload.json?.bytesBase64 === 'string'
      ? Buffer.from(geoDxfDownload.json.bytesBase64, 'base64')
      : Buffer.alloc(0)
  expect(
    geoDxfDownload.status === 200 && geoDxfDownload.json?.ok === true && geoDxfBytes.length > 0,
    'B2 3D DXF 下载 200 + 非空',
    `${geoDxfBytes.length} B`,
  )
  const geoDxfPath = join(OUT_DIR, 'geo-model.dxf')
  const geoDxfSink = await postJson('/api/geo/export-dxf', {
    sink: { kind: 'path', path: geoDxfPath },
  })
  expect(
    geoDxfSink.status === 200 && geoDxfSink.json?.savedPath === geoDxfPath,
    'B3 3D DXF 写盘 200 + savedPath',
    geoDxfSink.text.slice(0, 200),
  )
  expectSameBytes('B4 3D DXF', geoDxfBytes, readIfExists(geoDxfPath), HEADS.dxf)

  /* ─── B5 3D 3DM：下载 vs 路径 ─── */
  const threeDmDownload = await postJson('/api/geo/export-3dm', {})
  const threeDmBytes =
    typeof threeDmDownload.json?.bytesBase64 === 'string'
      ? Buffer.from(threeDmDownload.json.bytesBase64, 'base64')
      : Buffer.alloc(0)
  expect(
    threeDmDownload.status === 200 && threeDmDownload.json?.ok === true && threeDmBytes.length > 0,
    'B5 3D 3DM 下载 200 + 非空',
    `${threeDmBytes.length} B`,
  )
  const threeDmPath = join(OUT_DIR, 'geo-model.3dm')
  const threeDmSink = await postJson('/api/geo/export-3dm', {
    sink: { kind: 'path', path: threeDmPath },
  })
  expect(
    threeDmSink.status === 200 && threeDmSink.json?.savedPath === threeDmPath,
    'B6 3D 3DM 写盘 200 + savedPath',
    threeDmSink.text.slice(0, 240),
  )
  const threeDmFile = readIfExists(threeDmPath)
  // 3dm 每次写出含运行时元数据，**不跨请求**比较字节；只比较"同一次响应"的
  // bytesBase64 与落盘文件，再单独验文件头。
  const threeDmSavedBytes =
    typeof threeDmSink.json?.bytesBase64 === 'string'
      ? Buffer.from(threeDmSink.json.bytesBase64, 'base64')
      : Buffer.alloc(0)
  expect(
    threeDmFile !== null &&
      threeDmSavedBytes.length > 0 &&
      Buffer.compare(threeDmSavedBytes, threeDmFile) === 0,
    'B7 3D 3DM：写盘字节与同一次响应的 bytesBase64 逐字节一致',
    `${threeDmSavedBytes.length} B`,
  )
  expect(
    threeDmFile !== null && threeDmFile.length > 1024 && HEADS.threeDm.test(threeDmFile),
    'B8 3DM 文件非空且头是 openNURBS',
    `${threeDmFile?.length ?? 0} B`,
  )

  const pageB = await openPage(browser, '')
  await pageB.page.locator('.bio-shell-ribbon-tab').first().waitFor({ timeout: 30000 })
  const unexpectedConsoleB = pageB.consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(pageB.pageErrors.length === 0, 'B9 0 pageerror（modeling）', pageB.pageErrors.join(' | ').slice(0, 300))
  expect(
    unexpectedConsoleB.length === 0,
    'B10 0 非预期 console error（modeling）',
    unexpectedConsoleB.join(' | ').slice(0, 300),
  )
  await pageB.page.close()

  await browser.close()
  browser = null
  await stopServer(serverB.child)
  serverB = null

  /* ═══════════════ C. Web 默认部署（无 roots） ═══════════════ */
  serverC = await startServer({ profile: 'struct', tag: '[C]' })
  note(`[C] 演示服务已启动（无 roots）：${BASE}`)

  const defaultCaps = await requestJson('/api/file-io')
  expect(
    defaultCaps.json?.capabilities?.localFiles === false,
    'C1 无 roots 部署 localFiles=false',
  )
  const openC = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(openC.status === 200, 'C2 无 roots 部署也能打开工作区')
  const blocked = await requestJson(
    `/api/struct/export/model.csv?sink=path&path=${encodeURIComponent(join(OUT_DIR, 'blocked.csv'))}`,
  )
  expect(
    blocked.status === 403 && blocked.json?.error?.code === 'local-files-unavailable',
    'C3 无 roots 部署写盘 → 403 local-files-unavailable',
    blocked.text.slice(0, 240),
  )
  expect(readIfExists(join(OUT_DIR, 'blocked.csv')) === null, 'C4 被拒后没有落盘')
  const stillDownload = await requestBytes('/api/struct/export/model.csv')
  expect(
    stillDownload.status === 200 && stillDownload.bytes.length > 0,
    'C5 无 roots 部署下载仍然可用（200 + CSV）',
    `${stillDownload.bytes.length} B`,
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
  try {
    await stopServer(serverC?.child)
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
