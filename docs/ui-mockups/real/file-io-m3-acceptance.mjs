/**
 * **统一文件 IO 边界 M3** 真机验收：最近文件 / 拖放打开 / 工作区目录 /
 * 原生对话框的 Web 回落。
 *
 * 自起演示服务（隔离 `/tmp/file-io-m3-*`，端口默认 **5949**，**不碰 5199**）：
 *
 *   1. `/api/file-io/check-paths` 按读取侧同一套规则校验有效 / 失效 / 越界路径；
 *   2. 浏览器「文件 → 打开」按路径打开项目 → 最近列表记录路径（localStorage）；
 *   3. 「最近打开」对话框显示失效路径，「清除失效」一键移除，点击有效行重新打开；
 *   4. 浏览器「另存为」到新路径也进入最近列表（去重）；
 *   5. 把 `.json` 文件拖进窗口 → 走同一套打开流程（上传来源）；
 *   6. 工作区面板「打开目录…」→ 注册为新工作区根；项目发现的 id 带根前缀；
 *      按路径打开项目目录内的文件时，文档身份同时带 `workspaceId`。
 *
 * Electron 原生对话框（`__BIO_HOST__.fileDialog.open/save/openDirectory`）
 * 的真实菜单无法在无头浏览器里弹出；其参数构造与 IPC 契约由
 * `packages/bio-desktop/src/file-dialog.test.ts` / `runtime.test.ts` 覆盖。
 *
 * 用法（仓库根目录；先 `pnpm run build`，并已重建 draft-rs wasm）：
 *   node docs/ui-mockups/real/file-io-m3-acceptance.mjs
 *
 * 日志：`docs/ui-mockups/real/file-io-m3-verify-log.txt`
 * 截图：`docs/ui-mockups/real/file-io-m3.png`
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
const PORT = Number(process.env.BIO_FILE_IO_M3_PORT ?? 5949)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/file-io-m3-data'
const WORKSPACE_DIR = '/tmp/file-io-m3-workspace'
const FIXTURE_DIR = '/tmp/file-io-m3-fixtures'
const OUT_DIR = join(FIXTURE_DIR, 'out')
const DIRECTORY_ROOT = '/tmp/file-io-m3-directory'
const PROJECT_PATH = join(FIXTURE_DIR, 'portal-frame.bio.json')
const SAVE_AS_PATH = join(OUT_DIR, 'portal-frame-copy.bio.json')
const INVALID_PATH = join(FIXTURE_DIR, 'missing.bio.json')
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'file-io-m3-verify-log.txt')
const SCREENSHOT_PATH = resolve(HERE, 'file-io-m3.png')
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
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
rmSync(DIRECTORY_ROOT, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
mkdirSync(join(DIRECTORY_ROOT, 'my-project'), { recursive: true })
const workspace = buildWorkspace(WORKSPACE)
const projectText = JSON.stringify(workspace.document, null, 2)
writeFileSync(PROJECT_PATH, projectText)
writeFileSync(join(DIRECTORY_ROOT, 'my-project', 'project.json'), `${projectText}\n`)
const directoryRoot = realpathSync(DIRECTORY_ROOT)
const dropDocument = { ...workspace.document, name: 'M3 拖放验收项目' }
note(`夹具：允许根 ${FIXTURE_DIR} + ${directoryRoot}；项目 ${PROJECT_PATH}`)

/* ─────────────────────────── 演示服务 ─────────────────────────── */

async function startServer({ profile, tag }) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(ACTUAL_PORT),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_LOCAL_FILE_ROOTS: [FIXTURE_DIR, directoryRoot].join(':'),
      DRAFT_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`${tag} 演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，profile=${profile}）`)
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

const visibleConfirm = (page) => page.locator('button[data-action="confirm"]:visible').first()

let server = null
let browser = null
let exitCode = 1
try {
  server = await startServer({ profile: 'struct', tag: '[M3]' })
  note(`[M3] 演示服务已启动：${BASE}`)

  const caps = await requestJson('/api/file-io')
  expect(
    caps.status === 200 &&
      caps.json?.capabilities?.localFiles === true &&
      Array.isArray(caps.json?.capabilities?.roots) &&
      caps.json.capabilities.roots.includes(directoryRoot),
    'M3-1 GET /api/file-io 200 + localFiles=true + 两个允许根',
    JSON.stringify(caps.json?.capabilities?.roots),
  )

  /* ─── 1. 失效校验端点 ─── */
  const checked = await postJson('/api/file-io/check-paths', {
    paths: [PROJECT_PATH, INVALID_PATH, 'relative/a.json', `${FIXTURE_DIR}/../a.json`],
  })
  const checkedResults = checked.json?.results
  expect(
    checked.status === 200 &&
      checked.json?.ok === true &&
      Array.isArray(checkedResults) &&
      checkedResults[0]?.valid === true &&
      checkedResults[0]?.realPath === realpathSync(PROJECT_PATH),
    'M3-2 check-paths：有效路径 valid=true + realPath',
    JSON.stringify(checkedResults?.[0]),
  )
  expect(
    checkedResults?.[1]?.valid === false && checkedResults?.[1]?.code === 'file-not-found',
    'M3-3 check-paths：缺失路径 → file-not-found',
    JSON.stringify(checkedResults?.[1]),
  )
  expect(
    checkedResults?.[2]?.valid === false && checkedResults?.[2]?.code === 'file-path-outside-roots',
    'M3-4 check-paths：相对路径 → file-path-outside-roots',
    JSON.stringify(checkedResults?.[2]),
  )
  expect(
    checkedResults?.[3]?.valid === false && checkedResults?.[3]?.code === 'file-path-outside-roots',
    'M3-5 check-paths：含 .. → file-path-outside-roots',
    JSON.stringify(checkedResults?.[3]),
  )
  const badCheck = await postJson('/api/file-io/check-paths', { paths: 'not-array' })
  expect(
    badCheck.status === 400 && badCheck.json?.error?.code === 'file-source-invalid',
    'M3-6 check-paths：非法请求体 → 400 file-source-invalid',
    badCheck.text.slice(0, 180),
  )
  const badMethod = await requestJson('/api/file-io/check-paths')
  expect(
    badMethod.status === 405,
    'M3-7 check-paths：非 POST → 405',
    String(badMethod.status),
  )

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const opened = await openPage(browser, `?workspace=${WORKSPACE}`)
  const page = opened.page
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
      const text = await page.evaluate(() => {
        const node = document.querySelector('.bio-status-text')
        return node === null ? '' : node.textContent ?? ''
      })
      return text.includes('尚未求解') || text.includes('派生')
    },
    '页面工作台完成打开',
    120000,
  )
  expect(true, 'M3-8 页面外壳 + 功能区装配（struct）')

  /* ─── 2. 浏览器打开本机路径 → 最近列表记录 ─── */
  await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const openCommand = page.locator('[data-command="struct.file.open"]').first()
  await openCommand.waitFor({ state: 'visible', timeout: 30000 })
  await openCommand.click({ force: true })
  const pathInput = page.locator('input[data-role="file-io-path"]').first()
  await pathInput.waitFor({ state: 'visible', timeout: 30000 })
  await pathInput.fill(PROJECT_PATH)
  const [openResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/struct/document/open',
      { timeout: 60000 },
    ),
    visibleConfirm(page).click(),
  ])
  expect(
    openResponse.status() === 200 && (await openResponse.json())?.ok === true,
    'M3-9 浏览器按路径打开项目 → 200',
    String(openResponse.status()),
  )
  await waitUntil(
    async () => (await page.evaluate(() => window.__bioFileIO?.recent?.list?.() ?? [])).length === 1,
    '打开成功后记录最近文件',
    30000,
  )
  const recentAfterOpen = await page.evaluate(() => window.__bioFileIO.recent.list())
  expect(
    recentAfterOpen[0]?.kind === 'path' &&
      recentAfterOpen[0]?.path === realpathSync(PROJECT_PATH) &&
      recentAfterOpen[0]?.name === 'portal-frame.bio.json',
    'M3-10 最近列表记录打开过的路径与显示名',
    JSON.stringify(recentAfterOpen),
  )

  /* ─── 3. 另存为到新路径 → 也进入最近列表 ─── */
  const saveAsCommand = page.locator('[data-command="struct.file.save-as"]').first()
  await saveAsCommand.waitFor({ state: 'visible', timeout: 30000 })
  await saveAsCommand.click({ force: true })
  const savePathInput = page.locator('input[data-role="file-io-save-path"]').first()
  await savePathInput.waitFor({ state: 'visible', timeout: 30000 })
  await savePathInput.fill(SAVE_AS_PATH)
  const [saveAsResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/struct/document/save-as' &&
        (response.request().postData() ?? '').includes(SAVE_AS_PATH),
      { timeout: 60000 },
    ),
    visibleConfirm(page).click(),
  ])
  const saveAsBody = await saveAsResponse.json()
  expect(
    saveAsResponse.status() === 200 && saveAsBody?.savedPath === SAVE_AS_PATH,
    'M3-11 浏览器「另存为」写盘 200 + savedPath',
    JSON.stringify(saveAsBody).slice(0, 220),
  )
  await waitUntil(
    async () => {
      const list = await page.evaluate(() => window.__bioFileIO.recent.list())
      return list.some((entry) => entry.path === SAVE_AS_PATH)
    },
    '另存为路径进入最近列表',
    30000,
  )
  const recentAfterSaveAs = await page.evaluate(() => window.__bioFileIO.recent.list())
  expect(
    recentAfterSaveAs.length === 2 &&
      recentAfterSaveAs[0]?.path === SAVE_AS_PATH &&
      recentAfterSaveAs[1]?.path === realpathSync(PROJECT_PATH),
    'M3-12 另存为路径排在最前，原路径保留',
    JSON.stringify(recentAfterSaveAs.map((entry) => entry.path)),
  )

  /* ─── 4. 最近打开对话框：失效标记 + 清除失效 + 重新打开 ─── */
  await page.evaluate(
    (invalidPath) =>
      window.__bioFileIO.recent.add({
        kind: 'path',
        path: invalidPath,
        name: 'missing.bio.json',
      }),
    INVALID_PATH,
  )
  await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const recentCommand = page.locator('[data-command="struct.file.recent"]').first()
  await recentCommand.waitFor({ state: 'visible', timeout: 30000 })
  await recentCommand.click({ force: true })
  await page.locator('[data-role="file-recent-list"]').first().waitFor({ state: 'visible', timeout: 30000 })
  await waitUntil(
    async () => (await page.locator('[data-role="file-recent-invalid"]').count()) === 1,
    '最近对话框标出失效路径',
    30000,
  )
  expect(
    (await page.locator('[data-role="file-recent-row"]').count()) === 3,
    'M3-13 最近对话框列出 2 条有效 + 1 条失效路径',
    String(await page.locator('[data-role="file-recent-row"]').count()),
  )
  await page.screenshot({ path: SCREENSHOT_PATH })
  await page.locator('button[data-action="clear-invalid"]').first().click()
  await waitUntil(
    async () =>
      (await page.locator('[data-role="file-recent-row"]').count()) === 2 &&
      (await page.locator('[data-role="file-recent-invalid"]').count()) === 0,
    '一键清除失效路径',
    30000,
  )
  const recentAfterClear = await page.evaluate(() => window.__bioFileIO.recent.list())
  expect(
    recentAfterClear.length === 2 && !recentAfterClear.some((entry) => entry.path === INVALID_PATH),
    'M3-14 清除失效后 localStorage 不再含失效路径',
    JSON.stringify(recentAfterClear.map((entry) => entry.path)),
  )
  const validRow = page
    .locator('[data-role="file-recent-row"]')
    .filter({ hasText: 'portal-frame.bio.json' })
    .first()
  const [reopenResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/struct/document/open',
      { timeout: 60000 },
    ),
    validRow.locator('[data-action="open"]').click(),
  ])
  expect(
    reopenResponse.status() === 200 && (await reopenResponse.json())?.ok === true,
    'M3-15 点击最近项重新打开 → 200',
    String(reopenResponse.status()),
  )
  await waitUntil(
    async () => (await page.locator('[data-role="file-recent-list"]').count()) === 0,
    '打开后最近对话框关闭',
    30000,
  )

  /* ─── 5. 拖放 .json 打开 ─── */
  const dropped = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/struct/document/open',
      { timeout: 60000 },
    ),
    page.evaluate(
      ({ content, name }) => {
        const file = new File([content], name, { type: 'application/json' })
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(file)
        const event = new DragEvent('drop', {
          dataTransfer,
          bubbles: true,
          cancelable: true,
        })
        window.dispatchEvent(event)
      },
      { content: JSON.stringify(dropDocument, null, 2), name: 'drag-drop.bio.json' },
    ),
  ])
  const dropResponse = dropped[0]
  expect(
    dropResponse.status() === 200 && (await dropResponse.json())?.ok === true,
    'M3-16 拖放 .json 文件 → 走打开端点 200',
    String(dropResponse.status()),
  )
  await waitUntil(
    async () => {
      const state = await requestJson('/api/struct/state')
      return state.json?.document?.name === 'M3 拖放验收项目'
    },
    '拖放后的文档生效',
    30000,
  )
  expect(true, 'M3-17 拖放后工作台文档名 = M3 拖放验收项目')
  const stateAfterDrop = await requestJson('/api/struct/state')
  const dropIdentity = stateAfterDrop.json?.documentIdentity
  expect(
    dropIdentity === null ||
      dropIdentity === undefined ||
      (dropIdentity?.kind !== 'file' && typeof dropIdentity?.path !== 'string'),
    'M3-18 上传来源拖放不伪造文件路径身份',
    JSON.stringify(dropIdentity),
  )

  /* ─── 6. 工作区目录：面板按钮 → 注册根 → 项目 id + workspaceId 合并 ─── */
  await page
    .locator('.bio-slot-right .bio-slot-tabs button[data-panel="bio-plugin-files.workspace"]')
    .first()
    .click()
  await page.locator('[data-role="files-open-directory"]').first().waitFor({
    state: 'visible',
    timeout: 30000,
  })
  await page.locator('[data-role="files-open-directory"]').first().click()
  const dirInput = page.locator('input[data-role="file-io-directory-path"]').first()
  await dirInput.waitFor({ state: 'visible', timeout: 30000 })
  await dirInput.fill(directoryRoot)
  const [rootResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/workspace/roots' &&
        (response.request().postData() ?? '').includes('add'),
      { timeout: 60000 },
    ),
    visibleConfirm(page).click(),
  ])
  const rootBody = await rootResponse.json()
  expect(
    rootResponse.status() === 200 &&
      rootBody?.ok === true &&
      Array.isArray(rootBody?.roots) &&
      rootBody.roots.some((root) => root.path === directoryRoot),
    'M3-19 工作区面板「打开目录…」→ 注册为新根',
    JSON.stringify(rootBody?.roots?.map((root) => root.path)),
  )
  const addedRoot = rootBody?.roots?.find((root) => root.path === directoryRoot)
  const rootsAfter = await requestJson('/api/workspace/roots')
  expect(
    rootsAfter.status === 200 &&
      rootsAfter.json?.roots?.some((root) => root.path === directoryRoot),
    'M3-20 new root persisted in /api/workspace/roots',
  )
  const workspacesAfter = await requestJson('/api/workspaces')
  const expectedWorkspaceId = `${addedRoot?.id}:my-project`
  expect(
    workspacesAfter.status === 200 &&
      workspacesAfter.json?.workspaces?.some((item) => item.id === expectedWorkspaceId),
    'M3-21 磁盘项目 id = <rootId>:<相对路径>',
    expectedWorkspaceId,
  )
  const projectPath = join(directoryRoot, 'my-project', 'project.json')
  const projectOpened = await postJson('/api/struct/document/open', {
    source: { kind: 'path', path: projectPath },
  })
  expect(
    projectOpened.status === 200 && projectOpened.json?.ok === true,
    'M3-22 按路径打开工作区目录内的项目文件 200',
    projectOpened.text.slice(0, 180),
  )
  const stateOpened = await requestJson('/api/struct/state')
  expect(
    stateOpened.json?.documentIdentity?.kind === 'file' &&
      stateOpened.json?.documentIdentity?.path === projectPath &&
      stateOpened.json?.documentIdentity?.workspaceId === expectedWorkspaceId,
    'M3-23 文件身份与 workspaceId 合并（保存仍写回文件）',
    JSON.stringify(stateOpened.json?.documentIdentity),
  )

  /* ─── 7. 清空全部（收尾） ─── */
  await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
  const recentCommand2 = page.locator('[data-command="struct.file.recent"]').first()
  await recentCommand2.click({ force: true })
  await page.locator('[data-role="file-recent-list"]').first().waitFor({ state: 'visible', timeout: 30000 })
  await page.locator('button[data-action="clear-all"]').first().click()
  await waitUntil(
    async () => (await page.locator('[data-role="file-recent-row"]').count()) === 0,
    '清空全部最近记录',
    30000,
  )
  const recentCleared = await page.evaluate(() => window.__bioFileIO.recent.list())
  expect(recentCleared.length === 0, 'M3-24 「清空全部」清空 localStorage 最近记录')

  const unexpectedPageErrors = opened.pageErrors
  const unexpectedConsoleErrors = opened.consoleErrors.filter(
    (text) => !/favicon|net::ERR_|Failed to load resource/.test(text),
  )
  expect(unexpectedPageErrors.length === 0, 'M3-25 无 pageerror', unexpectedPageErrors.join(' | '))
  expect(
    unexpectedConsoleErrors.length === 0,
    'M3-26 无异常 console error',
    unexpectedConsoleErrors.join(' | '),
  )

  await browser.close()
  browser = null
  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 关闭失败不覆盖原始验收结果。
  }
  await stopServer(server?.child ?? null)
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（exit=${exitCode}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode)
}
