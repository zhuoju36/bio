/**
 * P86 真机验收：受控 profile 切换（方案 A：服务端 dispose/apply + 客户端整页重载）。
 *
 * 用法（仓库根目录，**先确保 5157 空闲**）：
 *
 *   node docs/ui-mockups/real/p86-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5157，隔离数据目录 `/tmp/p86-data`、工作区
 * `/tmp/p86-workspace`、DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物），
 * 用 Playwright Chromium 真机跑完：
 *
 *  1. 初始 struct：ribbon「文件 → 系统 → 切换专业」存在；打开门式刚架后
 *     `/api/struct/state` 有文档；
 *  2. 改一个构件（beta）产生「● 未保存」→ 点切换 → 浏览器 confirm 提示
 *     「未保存修改会丢失」→ 取消：零 `/api/profile/switch` 请求、仍 struct；
 *  3. 再点切换 → 确认 → 整页重载为 cad-only：`/api/profile` 只剩 cad/ai
 *     客户端模块、旧 struct 端点 503 + 切换指引、CAD 界面 + 全部 CAD 工具 +
 *     AI 面板可见、没有 struct 面板/命令残留；截图 503 响应页；
 *  4. 再切回 struct：struct 端点 200；CAD2D 端点按 P92 的装配**故意 503**
 *     （struct 不装 CAD 插件），磁盘项目文件仍在且重新出现在工作区列表；
 *  5. 同一 DATA_DIR、无 BIO_PROFILE 重启：保持上次选择的 profile（持久化优先级）。
 *
 * 截图：p86-01-switch-menu.png、p86-02-cad-profile.png、
 *       p86-03-old-endpoints-503.png、p86-04-switch-back.png
 * 日志：p86-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P86_PORT ?? 5157)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p86-data'
const WORKSPACE_DIR = '/tmp/p86-workspace'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE =
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p86-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
let child = null

function serverEnv() {
  const env = { ...process.env }
  // 显式去掉 BIO_PROFILE：本验收验证的是"无 env 时读持久化选择"。
  delete env.BIO_PROFILE
  return {
    ...env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    DRAFT_MODULE,
    DRAFT_GEOM_MODULE,
    FEMRS_MODULE,
  }
}

function startServer(label) {
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: serverEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`${label}：演示服务 PID=${proc.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      serverLines.push(line)
      if (line.includes('[bio-demo]') || line.includes('profile:')) note(`  server: ${line}`)
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    serverLines.push(`[stderr] ${chunk}`)
    note(`  server-stderr: ${String(chunk).trimEnd()}`)
  })
  return proc
}

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    await wait(200)
  }
  throw new Error(`演示服务在 ${timeoutMs} ms 内没有就绪`)
}

async function stopServer(proc) {
  if (proc === null || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    note(`  PID ${proc.pid} 未在 8 s 内退出，SIGKILL`)
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body, text, headers: response.headers }
}

/** 轮询直到条件成立（返回最后一次取值）。 */
async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 250) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await run()
      if (last) return last
    } catch {
      // 页面可能正在重载
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0
try {
  child = startServer('P86 服务 #1（无 BIO_PROFILE）')
  await waitForServer(180000)

  // ── 服务端初始态 ────────────────────────────────────────────
  const initial = await api('api/profile')
  expect(initial.status === 200, '/api/profile 启动可读', `HTTP ${initial.status}`)
  expect(initial.body?.profile?.id === 'struct', '初始 profile = struct', initial.body?.profile?.id)
  expect(
    Array.isArray(initial.body?.availableProfiles) && initial.body.availableProfiles.length === 3,
    'availableProfiles 为 struct / cad-only / arch-scheme 三项',
    JSON.stringify(initial.body?.availableProfiles),
  )
  expect(
    initial.headers.get('cache-control') === 'no-store',
    '/api/profile 响应 cache-control: no-store',
    String(initial.headers.get('cache-control')),
  )
  const initialStructState = await api('api/struct/state')
  expect(initialStructState.status === 200, '初始 /api/struct/state = 200', String(initialStructState.status))

  // 磁盘项目：切走再切回后文件必须还在、还能打开（不丢项目）。
  const created = await api('api/workspace/create', {
    method: 'POST',
    body: JSON.stringify({ name: 'p86项目' }),
  })
  expect(created.status === 200, '创建磁盘项目成功', `HTTP ${created.status}`)
  const projectId = created.body?.id
  const projectPath = created.body?.path
  expect(typeof projectId === 'string' && projectId !== '', '项目 id 可判定', String(projectId))
  expect(
    typeof projectPath === 'string' && existsSync(join(WORKSPACE_DIR, projectPath, 'project.json')),
    '项目 project.json 已落盘',
    String(projectPath),
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  const switchRequests = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })
  page.on('request', (request) => {
    if (request.url().includes('/api/profile/switch')) switchRequests.push(request.url())
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-command="bio.profile.switch"]', { timeout: 180000 })
  expect(
    (await page.locator('[data-command="bio.profile.switch"]').innerText()).trim() === '切换专业',
    'ribbon 有「切换专业」命令（文件 → 系统）',
  )

  // 首屏自动打开门式刚架：等文档真的进了工作台（不只是页面画出来）。
  const opened = await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state.body : null
  }, '首屏工作台打开门式刚架')
  expect(opened.document.members.length > 0, '门式刚架文档已打开', `${opened.document.members.length} 构件`)

  // 等客户端插件装载完成（状态栏出现"● 未保存"的前提是 SSE + 工作台面板就绪）。
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await page.waitForTimeout(800)
  expect(
    !(await page.locator('.bio-status-text').innerText()).includes('● 未保存'),
    '刚打开项目时没有「● 未保存」标记',
  )

  // 真编辑一次（beta），让客户端出现未保存标记；走真实 HTTP + 真实 SSE。
  const memberId = opened.document.members[0].id
  const edit = await api('api/struct/members', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: memberId, member: { beta: 0.05 } }),
  })
  expect(edit.status === 200 && edit.body?.ok === true, '编辑构件 beta 成功（产生未保存状态）')
  await waitUntil(
    async () => (await page.locator('.bio-status-text').innerText()).includes('● 未保存'),
    '状态栏出现「● 未保存」',
    30000,
  )
  expect(true, '状态栏出现「● 未保存」')

  // ── 打开切换菜单（截图 01）─────────────────────────────────
  await page.locator('[data-command="bio.profile.switch"]').click()
  await page.waitForSelector('.bio-profile-switch-list', { timeout: 15000 })
  const rowCount = await page.locator('.bio-profile-switch-row').count()
  expect(rowCount === 3, '切换菜单列出 3 个 profile', String(rowCount))
  const menuText = await page.locator('.bio-profile-switch-list').innerText()
  expect(menuText.includes('结构设计（当前）'), '当前 profile 有「（当前）」标记', menuText.replace(/\n/g, ' | '))
  expect(menuText.includes('仅 CAD'), '另一 profile 可选（仅 CAD）')
  expect(menuText.includes('建筑方案'), '第三个 profile 可选（建筑方案）')
  await page.screenshot({ path: resolve(HERE, 'p86-01-switch-menu.png') })
  note('截图 p86-01-switch-menu.png')

  // ── 未保存 → 二次确认 → 取消：不发请求、仍 struct ──────────
  let cancelDialogMessage = ''
  page.once('dialog', async (dialog) => {
    cancelDialogMessage = dialog.message()
    await dialog.dismiss()
  })
  const requestsBeforeCancel = switchRequests.length
  await page.locator('.bio-profile-switch-row[data-profile-id="cad-only"]').click()
  await waitUntil(
    async () => (await page.locator('.bio-profile-switch-status').innerText()).includes('已取消'),
    '取消切换后状态行提示',
    15000,
  )
  expect(
    cancelDialogMessage.includes('未保存修改会丢失') && cancelDialogMessage.includes('切换将关闭当前项目'),
    '二次确认包含「未保存修改会丢失」',
    cancelDialogMessage.replace(/\n/g, ' / '),
  )
  expect(switchRequests.length === requestsBeforeCancel, '取消后没有发出 /api/profile/switch 请求')
  expect((await api('api/profile')).body?.profile?.id === 'struct', '取消后仍为 struct')
  expect(
    (await page.locator('.bio-status-text').innerText()).includes('● 未保存'),
    '取消后未保存标记仍在（没有丢状态）',
  )

  // ── 确认切换 → 整页重载为 cad-only（截图 02）──────────────
  let acceptDialogMessage = ''
  page.once('dialog', async (dialog) => {
    acceptDialogMessage = dialog.message()
    await dialog.accept()
  })
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180000 }),
    page.locator('.bio-profile-switch-row[data-profile-id="cad-only"]').click(),
  ])
  expect(
    acceptDialogMessage.includes('未保存修改会丢失'),
    '确认切换前也弹出未保存确认',
    acceptDialogMessage.replace(/\n/g, ' / '),
  )
  await page.waitForSelector('[data-command="bio.profile.switch"]', { timeout: 180000 })
  await waitUntil(
    async () => (await page.title()).includes('仅 CAD'),
    '重载后标题为 cad-only',
    60000,
  )

  const afterSwitch = await api('api/profile')
  expect(afterSwitch.body?.profile?.id === 'cad-only', '切换后 /api/profile = cad-only')
  expect(
    JSON.stringify((afterSwitch.body?.clientModules ?? []).map((item) => item.id)) ===
      JSON.stringify(['bio-plugin-cad', 'bio-plugin-ai']),
    '切换后 clientModules 只剩 cad-only 的插件',
    JSON.stringify((afterSwitch.body?.clientModules ?? []).map((item) => item.id)),
  )
  expect(
    afterSwitch.body?.capabilities?.cad === true &&
      afterSwitch.body?.capabilities?.ai === true &&
      afterSwitch.body?.capabilities?.structAnalysis === false,
    '切换后能力表反转（cad/ai true，structAnalysis false）',
    JSON.stringify(afterSwitch.body?.capabilities),
  )

  const oldStructState = await api('api/struct/state')
  expect(oldStructState.status === 503, 'cad-only 下旧 /api/struct/state = 503', String(oldStructState.status))
  const structMessage =
    typeof oldStructState.body?.error === 'string'
      ? oldStructState.body.error
      : String(oldStructState.body?.error?.message ?? '')
  expect(
    structMessage.includes('没有装配结构工作台') && structMessage.includes('切换专业'),
    '旧端点的 503 是可操作消息（缺什么 + 怎么换）',
    structMessage,
  )
  const oldState = await api('api/state?workspace=portal-frame')
  expect(oldState.status === 503, 'cad-only 下 /api/state = 503', String(oldState.status))
  expect(
    oldState.body?.error?.code === 'capability-missing',
    '/api/state 503 带 capability-missing 代码',
    JSON.stringify(oldState.body?.error),
  )
  const unknownSwitch = await api('api/profile/switch', {
    method: 'POST',
    body: JSON.stringify({ profileId: 'arch' }),
  })
  expect(unknownSwitch.status === 400, '未知 profileId = 400', String(unknownSwitch.status))

  // CAD 界面 + CAD 工具 + AI 面板（截图 02）。
  await page.waitForSelector('.bio-ai-assistant', { timeout: 120000 })
  const toolCount = await waitUntil(
    async () =>
      page.evaluate(() => {
        const bridge = window.__draftTools
        return bridge && typeof bridge.list === 'function' ? bridge.list().length : null
      }),
    'CAD 工具桥就绪',
    120000,
  )
  // 任务描述写 16 个；基线 c9b6ab4 的 tool-table 实际 15 个（cad.get_state … cad.fit_view）。
  // 不改工具表（越界），以基线实际数量为准并核对工具名。
  const toolNames = await page.evaluate(() =>
    window.__draftTools.list().map((tool) => tool.name),
  )
  expect(toolCount === 15, 'window.__draftTools 有 15 个 CAD 工具（基线实际）', String(toolCount))
  expect(
    toolNames.includes('cad.get_state') && toolNames.includes('cad.fit_view'),
    'CAD 工具名来自真实工具表',
    toolNames.join(', '),
  )
  expect(await page.locator('.bio-ai-assistant').isVisible(), 'AI 面板可见（cad-only 也装 AI）')
  const leftoverPanels = await page.evaluate(() =>
    [...document.querySelectorAll('[data-panel]')]
      .map((node) => node.getAttribute('data-panel'))
      .filter((id) => id.startsWith('struct-workbench.') || id === 'bio-plugin-struct.viewport'),
  )
  expect(leftoverPanels.length === 0, '没有 struct 面板残留', JSON.stringify(leftoverPanels))
  const leftoverCommands = await page.evaluate(() =>
    [...document.querySelectorAll('[data-command]')]
      .map((node) => node.getAttribute('data-command'))
      .filter((id) => id.startsWith('struct.')),
  )
  expect(leftoverCommands.length === 0, '没有 struct 命令残留', JSON.stringify(leftoverCommands))
  expect(
    (await page.locator('.bio-status-text').innerText()).includes('profile cad-only'),
    '状态栏显示 profile cad-only',
    await page.locator('.bio-status-text').innerText(),
  )
  await page.screenshot({ path: resolve(HERE, 'p86-02-cad-profile.png') })
  note('截图 p86-02-cad-profile.png')

  // ── 旧端点 503 的浏览器画面（截图 03）──────────────────────
  const endpointPage = await context.newPage()
  await endpointPage.goto(`${BASE}api/struct/state`, { waitUntil: 'domcontentloaded' })
  const endpointText = await endpointPage.locator('body').innerText()
  expect(endpointText.includes('没有装配结构工作台'), '503 响应页显示可操作原因')
  await endpointPage.screenshot({ path: resolve(HERE, 'p86-03-old-endpoints-503.png') })
  note('截图 p86-03-old-endpoints-503.png')
  await endpointPage.close()

  // ── 再切回 struct（截图 04）────────────────────────────────
  let unexpectedDialog = ''
  const dialogCollector = async (dialog) => {
    unexpectedDialog = dialog.message()
    await dialog.accept()
  }
  page.on('dialog', dialogCollector)
  await page.locator('[data-command="bio.profile.switch"]').click()
  await page.waitForSelector('.bio-profile-switch-list', { timeout: 15000 })
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180000 }),
    page.locator('.bio-profile-switch-row[data-profile-id="struct"]').click(),
  ])
  page.off('dialog', dialogCollector)
  expect(unexpectedDialog === '', 'cad-only 页面没有未保存标记，切回不弹确认', unexpectedDialog)

  await page.waitForSelector('[data-command="bio.profile.switch"]', { timeout: 180000 })
  await waitUntil(
    async () => (await page.title()).includes('结构设计'),
    '重载后标题为 struct',
    60000,
  )
  const backProfile = await api('api/profile')
  expect(backProfile.body?.profile?.id === 'struct', '切回后 /api/profile = struct')
  expect(
    backProfile.body?.capabilities?.structAnalysis === true,
    '切回后能力表恢复（structAnalysis true）',
  )
  const structStateAgain = await waitUntil(async () => {
    const state = await api('api/struct/state')
    return state.status === 200 && state.body?.document != null ? state : null
  }, '切回后 struct 端点恢复且有文档')
  expect(true, '切回后 /api/struct/state = 200 且有文档', `${structStateAgain.body.document.members.length} 构件`)
  // P92 起 struct 故意不装 CAD：切回 struct 后 CAD2D 端点必须是 503，
  // 不能因为它在别的 profile 里可用就默认它也在 struct 里。
  expect((await api('api/draft')).status === 503, '切回 struct 后 /api/draft = 503（struct 不装 CAD2D）')

  // 项目文件没丢，并重新出现在工作区列表、可被 /api/state 打开。
  expect(
    existsSync(join(WORKSPACE_DIR, projectPath, 'project.json')),
    '切换前后项目文件仍在磁盘上',
    join(WORKSPACE_DIR, projectPath, 'project.json'),
  )
  const workspaces = await api('api/workspaces')
  expect(
    (workspaces.body?.workspaces ?? []).some((item) => item.id === projectId),
    '切回后项目重新出现在工作区列表',
    String(projectId),
  )
  const projectState = await api(`api/state?workspace=${encodeURIComponent(projectId)}`)
  expect(projectState.status === 200, '切回后可从工作区打开原项目（/api/state 200）', String(projectState.status))
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: resolve(HERE, 'p86-04-switch-back.png') })
  note('截图 p86-04-switch-back.png')

  // ── 持久化：切到 cad-only 后重启（同 DATA_DIR、无 BIO_PROFILE）──
  const persistSwitch = await api('api/profile/switch', {
    method: 'POST',
    body: JSON.stringify({ profileId: 'cad-only', confirm: true }),
  })
  expect(persistSwitch.status === 200, '再次切到 cad-only（用于重启验证）', String(persistSwitch.status))
  const persisted = JSON.parse(readFileSync(join(DATA_DIR, 'active-profile.json'), 'utf8'))
  expect(persisted.profileId === 'cad-only', 'active-profile.json 已原子写入 cad-only')

  // 先关浏览器再停服务：否则页面里的 SSE 重连会在停机窗口刷
  // ERR_CONNECTION_REFUSED——那是验收步骤造成的，不是产品错误。
  await browser.close()
  browser = null

  await stopServer(child)
  note('服务 #1 已停止')
  child = startServer('P86 服务 #2（同一 DATA_DIR，无 BIO_PROFILE）')
  await waitForServer(180000)
  const restarted = await api('api/profile')
  expect(restarted.body?.profile?.id === 'cad-only', '重启后保持上次选择的 profile（cad-only）')
  const restartLog = serverLines.find((line) => line.includes('来源 persisted'))
  expect(restartLog !== undefined, '启动日志标明来源 persisted', String(restartLog ?? ''))

  // ── 控制台 ─────────────────────────────────────────────────
  // 501/503 的预期：切换瞬间旧页面的 /api/struct/state 会 503（旧 SSE 的 reload），
  // 这是产品契约（切换中/能力缺失），不是错误；其余 4xx/5xx 都是问题。
  const statusOf = (line) => Number(line.split(' ', 1)[0])
  const expectedHttp = httpErrors.filter((line) => statusOf(line) === 503)
  const unexpectedHttp = httpErrors.filter((line) => statusOf(line) !== 503)
  expect(
    unexpectedHttp.length === 0,
    '页面没有非预期 4xx/5xx（503 为切换期预期）',
    JSON.stringify({ unexpected: unexpectedHttp, expected: expectedHttp }),
  )
  const unexpectedConsole = consoleErrors.filter(
    (message) => !message.includes('503') && !message.includes('profile-switching'),
  )
  expect(
    unexpectedConsole.length === 0,
    '控制台 0 error（除预期 503）',
    JSON.stringify(unexpectedConsole.slice(0, 5)),
  )

  const failed = checks.filter((item) => !item.pass)
  note('')
  note(`P86 真机验收：${checks.length - failed.length} / ${checks.length} 通过`)
  if (failed.length > 0) {
    exitCode = 1
    for (const item of failed) note(`  FAIL ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`)
  }
} catch (error) {
  exitCode = 1
  note(`P86 验收中断：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  await stopServer(child)
  const failed = checks.filter((item) => !item.pass)
  const summary = [
    `P86 真机验收（受控 profile 切换，方案 A）`,
    `时间：${new Date().toISOString()}`,
    `端口：${PORT}；数据目录：${DATA_DIR}；工作区：${WORKSPACE_DIR}`,
    `结果：${checks.length - failed.length} / ${checks.length} 通过`,
    '',
    ...log,
    '',
    '── 服务端日志 ──',
    ...serverLines,
  ].join('\n')
  writeFileSync(LOG_PATH, `${summary}\n`, 'utf8')
  console.log(`\n日志已写：${LOG_PATH}`)
}
process.exit(exitCode)
