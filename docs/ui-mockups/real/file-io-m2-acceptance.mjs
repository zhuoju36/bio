/**
 * **统一文件 IO 边界 M2** 真机验收：保存 / 另存为 + 文档身份 + dirty + 原子写。
 *
 * 自起演示服务（隔离 `/tmp/file-io-m2-*`，端口默认 **5948**，**不碰 5199**），
 * 分三个实例把"保存写回原文件 / 另存为换新 guid / 身份与 dirty 口径"钉住：
 *
 *  实例 A（`struct` profile，`BIO_LOCAL_FILE_ROOTS=<临时夹具目录>`）：
 *   1. 按路径打开项目夹具 → `/api/struct/state.documentIdentity` 是 `file` + 原路径；
 *   2. 页面（浏览器）→ 加一条轴线 → 页脚出现「● 未保存」；
 *   3. 浏览器「文件 → 保存」→ `POST /api/struct/document/save`（无 sink）→ 200；
 *      **原文件**被更新（重新解析含该轴线），页脚「● 未保存」清除，身份仍是 file；
 *   4. `save-as` 到新路径 → 新文件 guid ≠ 原 guid、**原文件逐字节不变**；
 *      身份切到新路径；`overwrite:false` 撞已存在 → 400 且文件不动；
 *   5. 越界路径 → 403；workspace 身份（磁盘项目）走既有 saveWorkspaceDocument。
 *
 *  实例 B（`cad-only` profile，roots 同上）：
 *   6. 2D：`/api/draft/save` 的下载字节 vs `save-as {sink:path}` 写盘字节逐字节一致，
 *      文件头 `0\nSECTION`；越界 403；
 *   7. 浏览器里「文件 → 另存为」→ 宿主「保存到本机路径 / 下载」对话框 → 填路径 →
 *      写出 DXF；加一条线后画布状态栏出现「● 未保存」，Ctrl+S 写回同一路径并清除。
 *
 *  实例 C（`struct` profile，**不设 roots**，Web 默认部署）：
 *   8. 带路径 sink 的保存 → 403 `local-files-unavailable` 且不落盘；
 *      没有文件身份 / 不是磁盘项目 → 400 `save-target-unknown`；
 *      workspace 身份（磁盘项目）的保存仍走既有流程（200 + project.json 被更新）。
 *
 * 用法（仓库根目录；先 `pnpm run build`，并已重建 draft-rs wasm）：
 *   node docs/ui-mockups/real/file-io-m2-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m2-verify-log.txt`
 * 截图：`docs/ui-mockups/real/file-io-m2.png`
 */
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_FILE_IO_M2_PORT ?? 5948)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/file-io-m2-data'
const WORKSPACE_DIR = '/tmp/file-io-m2-workspace'
const FIXTURE_DIR = '/tmp/file-io-m2-fixtures'
const OUT_DIR = join(FIXTURE_DIR, 'out')
const DXF_OUT_DIR = join(FIXTURE_DIR, 'dxf-out')
const WORKSPACE = 'portal-frame'
const PROJECT_PATH = join(FIXTURE_DIR, 'portal-frame.bio.json')
const SAVE_AS_PATH = join(OUT_DIR, 'portal-frame-copy.bio.json')
const DXF_PATH = join(DXF_OUT_DIR, 'draft-save-as.dxf')
const DXF_UI_PATH = join(DXF_OUT_DIR, 'draft-ui-save-as.dxf')
const LOG_PATH = resolve(HERE, 'file-io-m2-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'file-io-m2.png')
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
mkdirSync(DXF_OUT_DIR, { recursive: true })
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
const workspace = buildWorkspace(WORKSPACE)
const originalGuid = workspace.document.guid
writeFileSync(PROJECT_PATH, JSON.stringify(workspace.document, null, 2))
const projectFileOriginal = readFileSync(PROJECT_PATH)
note(`夹具：允许根 ${FIXTURE_DIR}（输出子目录 ${OUT_DIR} / ${DXF_OUT_DIR}）`)
note(
  `夹具：项目文件 ${PROJECT_PATH}（${workspace.document.name}，guid=${originalGuid}）`,
)

const DRAFT_PAYLOAD = {
  layers: ['0'],
  insunits: 4,
  entities: [
    { id: 1, kind: 'line', layer: '0', points: [0, 0, 120, 80] },
    { id: 2, kind: 'line', layer: '0', points: [120, 80, 240, 0] },
  ],
  blocks: [],
  layouts: [],
  xrefs: [],
  groups: [],
  layerColors: [],
  dimStyles: [],
  textStyles: [],
  dimStyleCurrent: 'Standard',
  textStyleCurrent: 'Standard',
}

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

/** 页脚状态栏文字（app.js 的 `shell.setStatus`）。 */
async function footerText(page) {
  return page.evaluate(() => {
    const node = document.querySelector('.bio-status-text')
    return node === null ? '' : node.textContent ?? ''
  })
}

/** 2D 画布状态栏（paint.js 的 `status`，未保存标记在画布上）。 */
async function cadStatusText(page) {
  return page.evaluate(() => {
    const viewport = window.__draftViewportApi
    if (viewport === null || viewport === undefined) return ''
    const state = viewport.commandState()
    return state.dirty === true ? '● 未保存' : ''
  })
}

const unexpectedConsoleOf = (list) =>
  list.filter((text) => !/favicon|net::ERR_|Failed to load resource/.test(text))

let serverA = null
let serverB = null
let serverC = null
let browser = null
let exitCode = 1
try {
  /* ═══════════════ A. struct：身份 / dirty / 保存 / 另存为 ═══════════════ */
  serverA = await startServer({ roots: FIXTURE_DIR, profile: 'struct', tag: '[A]' })
  note(`[A] 演示服务已启动：${BASE}`)

  const fileIo = await requestJson('/api/file-io')
  expect(
    fileIo.status === 200 && fileIo.json?.capabilities?.localFiles === true,
    'A1 GET /api/file-io 200 + localFiles=true（配了 roots）',
    JSON.stringify(fileIo.json?.capabilities?.roots),
  )

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const pageA = await openPage(browser, `?workspace=${WORKSPACE}`)
  await waitUntil(
    async () => {
      const doc = await requestJson('/api/struct/document.json')
      return doc.status === 200 && doc.json?.name === workspace.document.name
    },
    '页面打开门式刚架工作区',
    60000,
  )
  await waitUntil(
    async () => {
      const text = await footerText(pageA.page)
      return text.includes('尚未求解') || text.includes('派生')
    },
    '页面工作台完成打开',
    120000,
  )
  expect(true, 'A2 页面外壳 + 功能区装配（struct）')

  /* ─── A3 按路径打开项目夹具 → 身份 = file ─── */
  const opened = await postJson('/api/struct/document/open', {
    source: { kind: 'path', path: PROJECT_PATH },
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    'A3 按本机路径打开项目 200',
    opened.text.slice(0, 200),
  )
  const stateOpened = await requestJson('/api/struct/state')
  const identityOpened = stateOpened.json?.documentIdentity
  expect(
    identityOpened?.kind === 'file' &&
      identityOpened?.path === realpathSync(PROJECT_PATH) &&
      identityOpened?.name === 'portal-frame.bio.json',
    'A4 /api/struct/state.documentIdentity = {kind:file, path=realpath, name}',
    JSON.stringify(identityOpened),
  )
  expect(
    stateOpened.json?.document?.guid === originalGuid,
    'A5 打开后文档 guid 仍是文件里的 guid',
    String(stateOpened.json?.document?.guid),
  )

  /* ─── A6 加一条轴线 → 页脚「● 未保存」 ─── */
  const axis = await postJson('/api/struct/axes', {
    axes: [{ name: 'M2-A1', curve: { kind: 'line', start: [0, 0, 0], end: [9, 0, 0] } }],
  })
  expect(axis.status === 200, 'A6 追加一条轴线 200', axis.text.slice(0, 200))
  const axesList = await requestJson('/api/struct/axes')
  expect(
    Array.isArray(axesList.json?.axes) && axesList.json.axes.length === 1,
    'A7 轴线清单含 1 条',
    String(axesList.json?.axes?.length),
  )
  await wait(1500)
  await waitUntil(async () => (await footerText(pageA.page)).includes('未保存'), '页脚出现「未保存」')
  expect(true, 'A8 编辑后页脚显示「● 未保存」')

  /* ─── A9 浏览器「文件 → 保存」→ 写回原文件 + 清 dirty ─── */
  await pageA.page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const saveCommand = pageA.page.locator('[data-command="struct.file.save"]').first()
  await saveCommand.waitFor({ state: 'visible', timeout: 30000 })
  const [saveResponse] = await Promise.all([
    pageA.page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/struct/document/save',
      { timeout: 60000 },
    ),
    saveCommand.click({ force: true }),
  ])
  const saveBody = await saveResponse.json()
  expect(
    saveResponse.status() === 200 &&
      saveBody?.ok === true &&
      saveBody?.savedPath === realpathSync(PROJECT_PATH),
    'A9 浏览器保存 → 200 + savedPath = 原文件',
    JSON.stringify(saveBody).slice(0, 240),
  )
  const projectAfterSave = readFileSync(PROJECT_PATH)
  const projectParsed = JSON.parse(projectAfterSave.toString('utf8'))
  const savedAxes = Array.isArray(projectParsed.axes) ? projectParsed.axes : []
  expect(
    savedAxes.length === 1 && savedAxes[0]?.curve?.kind === 'line',
    'A10 原文件被更新（重新读取含该轴线）',
    JSON.stringify(savedAxes).slice(0, 200),
  )
  expect(
    projectParsed.guid === originalGuid,
    'A11 保存写回不换 guid',
    String(projectParsed.guid),
  )
  await waitUntil(async () => !(await footerText(pageA.page)).includes('未保存'), '页脚清除「未保存」')
  expect(true, 'A12 保存成功后页脚「● 未保存」清除')
  const stateSaved = await requestJson('/api/struct/state')
  expect(
    stateSaved.json?.documentIdentity?.kind === 'file' &&
      stateSaved.json?.documentIdentity?.path === realpathSync(PROJECT_PATH),
    'A13 保存后身份仍是 file（原路径）',
    JSON.stringify(stateSaved.json?.documentIdentity),
  )

  /* ─── A14 另存为到新路径：新 guid、原文件逐字节不变、身份切换 ─── */
  const saveAs = await postJson('/api/struct/document/save-as', {
    sink: { kind: 'path', path: SAVE_AS_PATH },
  })
  const saveAsBody = saveAs.json ?? {}
  expect(
    saveAs.status === 200 &&
      saveAsBody?.ok === true &&
      saveAsBody?.savedPath === SAVE_AS_PATH &&
      typeof saveAsBody?.newGuid === 'string' &&
      saveAsBody.newGuid !== originalGuid,
    'A14 save-as 到新路径 200 + savedPath + 新 guid',
    JSON.stringify(saveAsBody).slice(0, 240),
  )
  const copyFile = readIfExists(SAVE_AS_PATH)
  const copyParsed = copyFile === null ? null : JSON.parse(copyFile.toString('utf8'))
  expect(
    copyParsed !== null && copyParsed.guid === saveAsBody.newGuid,
    'A15 新文件存在且 guid = 响应里的 newGuid',
    String(copyParsed?.guid),
  )
  expect(
    copyFile !== null && Buffer.compare(projectAfterSave, readIfExists(PROJECT_PATH)) === 0,
    'A16 另存为不改原文件（逐字节一致）',
    `${readIfExists(PROJECT_PATH)?.length ?? 0} B`,
  )
  const stateAfterSaveAs = await requestJson('/api/struct/state')
  expect(
    stateAfterSaveAs.json?.documentIdentity?.kind === 'file' &&
      stateAfterSaveAs.json?.documentIdentity?.path === SAVE_AS_PATH,
    'A17 另存为成功后身份切到新路径',
    JSON.stringify(stateAfterSaveAs.json?.documentIdentity),
  )

  /* ─── A18 overwrite:false / 越界路径 ─── */
  const beforeReject = readIfExists(SAVE_AS_PATH)
  const overwriteRejected = await postJson('/api/struct/document/save-as', {
    sink: { kind: 'path', path: SAVE_AS_PATH, overwrite: false },
  })
  expect(
    overwriteRejected.status === 400 &&
      overwriteRejected.json?.error?.code === 'file-sink-invalid' &&
      Buffer.compare(beforeReject ?? Buffer.alloc(0), readIfExists(SAVE_AS_PATH) ?? Buffer.alloc(0)) === 0,
    'A18 overwrite:false 撞已存在 → 400 file-sink-invalid 且文件不动',
    overwriteRejected.text.slice(0, 240),
  )
  const outside = await postJson('/api/struct/document/save-as', {
    sink: { kind: 'path', path: '/etc/passwd' },
  })
  expect(
    outside.status === 403 && outside.json?.error?.code === 'file-path-outside-roots',
    'A19 越界路径 /etc/passwd → 403 file-path-outside-roots',
    outside.text.slice(0, 240),
  )

  /* ─── A20 workspace 身份：磁盘项目的保存仍走 saveWorkspaceDocument ─── */
  const createdA = await postJson('/api/workspace/create', { name: 'm2-project-a' })
  const projectIdA = createdA.json?.id
  expect(
    createdA.status === 200 && typeof projectIdA === 'string' && projectIdA !== '',
    'A20 创建磁盘项目 200',
    createdA.text.slice(0, 200),
  )
  const projectStateA = await requestJson(`/api/state?workspace=${encodeURIComponent(projectIdA)}`)
  const openProjectA = await postJson('/api/struct/open', {
    document: projectStateA.json?.projectDocument,
    mode: 'strict',
    workspace: projectIdA,
  })
  expect(openProjectA.status === 200, 'A21 打开磁盘项目文档 200', openProjectA.text.slice(0, 200))
  const identityWorkspace = await requestJson('/api/struct/state')
  expect(
    identityWorkspace.json?.documentIdentity?.kind === 'workspace' &&
      identityWorkspace.json?.documentIdentity?.workspaceId === projectIdA,
    'A22 打开磁盘项目后身份 = workspace（sourcePath 清空）',
    JSON.stringify(identityWorkspace.json?.documentIdentity),
  )
  const projectSaveA = await postJson('/api/struct/document/save', {})
  expect(
    projectSaveA.status === 200 &&
      projectSaveA.json?.ok === true &&
      typeof projectSaveA.json?.savedPath === 'string' &&
      projectSaveA.json.savedPath.endsWith('project.json'),
    'A23 workspace 身份无 sink 保存 → 走 saveWorkspaceDocument（project.json）',
    projectSaveA.text.slice(0, 240),
  )

  await pageA.page.screenshot({ path: SCREENSHOT_PATH, fullPage: false })
  note(`截图：${SCREENSHOT_PATH}`)
  const unexpectedConsoleA = unexpectedConsoleOf(pageA.consoleErrors)
  expect(pageA.pageErrors.length === 0, 'A24 0 pageerror（struct）', pageA.pageErrors.join(' | ').slice(0, 300))
  expect(
    unexpectedConsoleA.length === 0,
    'A25 0 非预期 console error（struct）',
    unexpectedConsoleA.join(' | ').slice(0, 300),
  )

  await pageA.page.close()
  await browser.close()
  browser = null
  await stopServer(serverA.child)
  serverA = null

  /* ═══════════════ B. cad-only：2D 保存 / 另存为双模 ═══════════════ */
  serverB = await startServer({ roots: FIXTURE_DIR, profile: 'cad-only', tag: '[B]' })
  note(`[B] 演示服务已启动（cad-only）：${BASE}`)

  const draftDownload = await postJson('/api/draft/save', DRAFT_PAYLOAD)
  const draftDownloadBytes =
    typeof draftDownload.json?.data === 'string'
      ? Buffer.from(draftDownload.json.data, 'base64')
      : Buffer.alloc(0)
  expect(
    draftDownload.status === 200 && draftDownloadBytes.length > 0,
    'B1 2D /api/draft/save 下载 200 + 非空字节',
    `${draftDownloadBytes.length} B`,
  )
  const dxfHead = (bytes) =>
    bytes.toString('utf8').replace(/\r\n/g, '\n').replace(/^\s+/u, '').startsWith('0\nSECTION')
  expect(
    dxfHead(draftDownloadBytes),
    'B2 下载态 DXF 文件头 0\\nSECTION（规范化 CRLF / 行首缩进后）',
    JSON.stringify(draftDownloadBytes.subarray(0, 24).toString('latin1')),
  )

  const draftSaveAs = await postJson('/api/draft/save-as', {
    name: 'draft-save-as.dxf',
    ...DRAFT_PAYLOAD,
    sink: { kind: 'path', path: DXF_PATH },
  })
  expect(
    draftSaveAs.status === 200 && draftSaveAs.json?.savedPath === DXF_PATH,
    'B3 2D save-as {sink:path} 200 + savedPath',
    draftSaveAs.text.slice(0, 240),
  )
  const dxfBytes = readIfExists(DXF_PATH)
  expect(
    dxfBytes !== null && Buffer.compare(dxfBytes, draftDownloadBytes) === 0,
    'B4 2D 写盘字节与下载字节逐字节一致',
    `${dxfBytes?.length ?? 0} B`,
  )
  expect(dxfBytes !== null && dxfHead(dxfBytes), 'B5 写盘 DXF 文件头 0\\nSECTION（规范化后）')
  const draftOutside = await postJson('/api/draft/save-as', {
    name: 'outside.dxf',
    ...DRAFT_PAYLOAD,
    sink: { kind: 'path', path: '/etc/passwd' },
  })
  expect(
    draftOutside.status === 403 && draftOutside.json?.error?.code === 'file-path-outside-roots',
    'B6 2D 越界路径 → 403 file-path-outside-roots',
    draftOutside.text.slice(0, 240),
  )

  /* ─── B7 浏览器：文件 → 另存为 → 本机路径对话框 → 写盘 + dirty ─── */
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const pageB = await openPage(browser, '')
  await waitUntil(
    async () =>
      await pageB.page.evaluate(() => {
        const viewport = window.__draftViewportApi
        return (
          viewport !== null &&
          viewport !== undefined &&
          typeof viewport.commandState === 'function' &&
          viewport.commandState().drawingLoaded === true
        )
      }),
    '2D 图纸视口就绪',
    60000,
  )
  expect(true, 'B7 2D 视口就绪（浏览器）')

  await pageB.page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const cadSaveAs = pageB.page.locator('[data-command="cad.cmd.fileSaveAs"]').first()
  await cadSaveAs.waitFor({ state: 'visible', timeout: 30000 })
  await cadSaveAs.click({ force: true })
  const cadSavePath = pageB.page.locator('[data-role="file-io-save-path"]').first()
  await cadSavePath.waitFor({ state: 'visible', timeout: 30000 })
  await cadSavePath.fill(DXF_UI_PATH)
  const [uiDraftResponse] = await Promise.all([
    pageB.page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/draft/save-as' &&
        (response.request().postData() ?? '').includes(DXF_UI_PATH),
      { timeout: 60000 },
    ),
    pageB.page.locator('button[data-action="confirm"]').first().click(),
  ])
  const uiDraftBody = await uiDraftResponse.json()
  expect(
    uiDraftResponse.status() === 200 && uiDraftBody?.savedPath === DXF_UI_PATH,
    'B8 浏览器「另存为」→ 保存到本机路径 200 + savedPath',
    JSON.stringify(uiDraftBody).slice(0, 240),
  )
  const uiDxfBytes = await waitUntil(async () => readIfExists(DXF_UI_PATH), '浏览器另存为落盘', 30000)
  expect(
    uiDxfBytes.length > 0 && dxfHead(uiDxfBytes),
    'B9 浏览器写出的 DXF 文件头 0\\nSECTION（规范化后）',
    `${uiDxfBytes.length} B`,
  )
  const cadStateAfterSaveAs = await pageB.page.evaluate(() => {
    const viewport = window.__draftViewportApi
    return {
      fileName: viewport.commandState().fileName,
      dirty: viewport.commandState().dirty,
    }
  })
  expect(
    cadStateAfterSaveAs.fileName === 'draft-ui-save-as.dxf' && cadStateAfterSaveAs.dirty === false,
    'B10 另存为后当前文件 = 目标文件名、dirty=false',
    JSON.stringify(cadStateAfterSaveAs),
  )

  /* ─── B11 加一条线 → dirty；Ctrl+S（保存命令）写回同一路径并清 dirty ─── */
  await pageB.page.evaluate(() => {
    window.__draftViewportApi.addLine(0, 0, 60, 60)
  })
  await waitUntil(
    async () =>
      await pageB.page.evaluate(() => window.__draftViewportApi.commandState().dirty === true),
    '2D dirty 标记',
  )
  expect(true, 'B11 编辑一条线后 dirty=true（画布「● 未保存」）')

  await pageB.page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const cadSave = pageB.page.locator('[data-command="cad.cmd.fileSave"]').first()
  await cadSave.waitFor({ state: 'visible', timeout: 30000 })
  const [uiDraftSaveResponse] = await Promise.all([
    pageB.page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/draft/save' &&
        (response.request().postData() ?? '').includes(DXF_UI_PATH),
      { timeout: 60000 },
    ),
    cadSave.click({ force: true }),
  ])
  const uiDraftSaveBody = await uiDraftSaveResponse.json()
  expect(
    uiDraftSaveResponse.status() === 200 && uiDraftSaveBody?.savedPath === DXF_UI_PATH,
    'B12 2D 保存写回原路径（/api/draft/save + sink）200',
    JSON.stringify(uiDraftSaveBody).slice(0, 240),
  )
  await waitUntil(
    async () =>
      await pageB.page.evaluate(() => window.__draftViewportApi.commandState().dirty === false),
    '2D dirty 清除',
  )
  const uiDxfAfterSave = readFileSync(DXF_UI_PATH)
  expect(
    Buffer.compare(uiDxfAfterSave, uiDxfBytes) !== 0,
    'B13 保存后文件被更新（含新图元）',
    `${uiDxfBytes.length} B → ${uiDxfAfterSave.length} B`,
  )
  expect(true, 'B14 2D 保存成功后 dirty 清除')

  await pageB.page.screenshot({ path: resolve(HERE, 'file-io-m2-2d.png'), fullPage: false })
  const unexpectedConsoleB = unexpectedConsoleOf(pageB.consoleErrors)
  expect(pageB.pageErrors.length === 0, 'B15 0 pageerror（cad-only）', pageB.pageErrors.join(' | ').slice(0, 300))
  expect(
    unexpectedConsoleB.length === 0,
    'B16 0 非预期 console error（cad-only）',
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
    defaultCaps.status === 200 && defaultCaps.json?.capabilities?.localFiles === false,
    'C1 无 roots 部署 localFiles=false',
  )
  const blockedOpen = await postJson('/api/struct/document/open', {
    source: { kind: 'path', path: PROJECT_PATH },
  })
  expect(
    blockedOpen.status === 403 && blockedOpen.json?.error?.code === 'local-files-unavailable',
    'C2 无 roots 部署按路径打开 → 403（因此不可能有 file 身份）',
    blockedOpen.text.slice(0, 240),
  )
  const openFixture = await postJson('/api/struct/open', {
    document: structuredClone(workspace.document),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(openFixture.status === 200, 'C3 无 roots 部署也能打开工作区夹具')
  const blockedPath = join(OUT_DIR, 'blocked-m2.bio.json')
  const blockedSave = await postJson('/api/struct/document/save', {
    sink: { kind: 'path', path: blockedPath },
  })
  expect(
    blockedSave.status === 403 && blockedSave.json?.error?.code === 'local-files-unavailable',
    'C4 无 roots 部署带路径 sink 保存 → 403 local-files-unavailable（不落盘）',
    blockedSave.text.slice(0, 240),
  )
  expect(readIfExists(blockedPath) === null, 'C5 被拒后没有落盘')
  const fixtureSave = await postJson('/api/struct/document/save', {})
  expect(
    fixtureSave.status === 400 && fixtureSave.json?.error?.code === 'save-target-unknown',
    'C6 夹具工作区（不是磁盘项目）无 sink 保存 → 400 save-target-unknown',
    fixtureSave.text.slice(0, 240),
  )

  const createdC = await postJson('/api/workspace/create', { name: 'm2-project-c' })
  const projectIdC = createdC.json?.id
  expect(
    createdC.status === 200 && typeof projectIdC === 'string',
    'C7 无 roots 部署创建磁盘项目 200',
    createdC.text.slice(0, 200),
  )
  const projectStateC = await requestJson(`/api/state?workspace=${encodeURIComponent(projectIdC)}`)
  const openProjectC = await postJson('/api/struct/open', {
    document: projectStateC.json?.projectDocument,
    mode: 'strict',
    workspace: projectIdC,
  })
  expect(openProjectC.status === 200, 'C8 打开磁盘项目 200', openProjectC.text.slice(0, 200))
  const projectIdentityC = await requestJson('/api/struct/state')
  expect(
    projectIdentityC.json?.documentIdentity?.kind === 'workspace',
    'C9 磁盘项目身份 = workspace',
    JSON.stringify(projectIdentityC.json?.documentIdentity),
  )
  const projectSaveC = await postJson('/api/struct/document/save', {})
  expect(
    projectSaveC.status === 200 &&
      typeof projectSaveC.json?.savedPath === 'string' &&
      projectSaveC.json.savedPath.endsWith('project.json'),
    'C10 workspace 身份保存仍走现有流程（project.json）',
    projectSaveC.text.slice(0, 240),
  )
  const legacySaveC = await postJson('/api/workspace/save', {})
  expect(
    legacySaveC.status === 200 && legacySaveC.json?.saved === true,
    'C11 既有 /api/workspace/save 行为不变（200 + saved:true）',
    legacySaveC.text.slice(0, 200),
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
