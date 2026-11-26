/**
 * P84 真机验收：多工作区根目录（roots）。
 *
 * 用法（仓库根目录，**先确保 5159 空闲**）：
 *
 *   node docs/ui-mockups/real/p84-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5159，隔离数据目录 `/tmp/p84-data`、默认根
 * `/tmp/p84-default`、第二根 `/tmp/p84-second`），用 Playwright Chromium
 * 真机跑完：
 *
 *  1. 服务端：默认根播种（env 优先）、添加第二根、两处建项目、旧 `fs:` id
 *     解析到 default 根、未知根给可操作 400、文件管理器按 root 浏览；
 *  2. 设置页：两根列表（名称 / 路径 / 可写 / 项目数 / 默认徽标）；
 *  3. 改名第二根 → 刷新页面后仍保持（并核对配置文件已写盘）；
 *  4. 新建项目对话框：根下拉选第二根 → 路径预览带根名 → 创建 → 左栏出现
 *     `second:验收项目` 并自动打开；「保存」写回该根的项目文件；
 *  5. 文件管理器：根下拉切到第二根，列出验收项目；
 *  6. 当前打开的项目属于第二根时移除根 → 服务端 409 阻止，设置页显示原文；
 *  7. 切回 default 根的项目后移除第二根 → 成功；项目文件仍在磁盘上；
 *     项目从工作区列表消失；旧 `fs:` 项目仍可打开（映射 default 根）。
 *
 * 截图：p84-01-roots-settings.png、p84-02-file-manager-roots.png、
 *       p84-03-new-project-root.png、p84-04-remove-root-warning.png
 * 日志：p84-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P84_PORT ?? 5159)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p84-data'
const DEFAULT_ROOT = '/tmp/p84-default'
const SECOND_ROOT = '/tmp/p84-second'
const SECOND_ROOT_RENAMED = '第二根改名'
const LOG_PATH = resolve(HERE, 'p84-verify-log.txt')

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

// 5159 是本任务专用；被占用时不抢别人的进程（5160–5186 是并行任务），直接失败。
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(DEFAULT_ROOT, { recursive: true, force: true })
rmSync(SECOND_ROOT, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(SECOND_ROOT, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: DEFAULT_ROOT,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，默认根 ${DEFAULT_ROOT}）`)

let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('[bio-demo]')) note(`  server: ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  serverLines.push(`[stderr] ${chunk}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/workspaces`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    await wait(200)
  }
  throw new Error(`演示服务在 ${timeoutMs} ms 内没有就绪`)
}

async function api(path, options) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  let payload
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }
  return { status: response.status, ok: response.ok, payload }
}

function readConfig() {
  return JSON.parse(readFileSync(resolve(DATA_DIR, 'workspace-roots.json'), 'utf8'))
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

let browser
let page
const consoleErrors = []
const pageErrors = []

try {
  await waitForServer(120_000)
  note('')
  note('── 服务端：根注册表 / 命名空间 ──')

  const initialRoots = await api('api/workspace/roots')
  const defaultRoot = initialRoots.payload?.roots?.find((root) => root.isDefault === true)
  expect(initialRoots.ok === true, 'GET /api/workspace/roots 返回 200')
  expect(
    defaultRoot?.id === 'default' && defaultRoot?.path === DEFAULT_ROOT,
    '默认根由 BIO_WORKSPACE_DIR 播种（id=default，路径等于 env）',
    `实际：${JSON.stringify(defaultRoot)}`,
  )
  expect(defaultRoot?.exists === true && defaultRoot?.writable === true, '默认根存在且可写')
  expect(
    existsSync(resolve(DATA_DIR, 'workspace-roots.json')),
    '根配置持久化到 DATA_DIR/workspace-roots.json',
  )

  const added = await api('api/workspace/roots', {
    method: 'POST',
    body: JSON.stringify({ action: 'add', id: 'second', name: '第二根', path: SECOND_ROOT }),
  })
  const secondRoot = added.payload?.roots?.find((root) => root.id === 'second')
  expect(added.status === 200 && secondRoot !== undefined, '添加第二根成功（名称 / 绝对路径校验）')
  expect(
    secondRoot?.exists === true && secondRoot?.writable === true && secondRoot?.projectCount === 0,
    '第二根状态：存在 / 可写 / 0 个项目',
  )
  expect(
    Array.isArray(added.payload?.roots) && added.payload.roots.length === 2,
    '根列表含 default + second',
  )

  const relative = await api('api/workspace/roots', {
    method: 'POST',
    body: JSON.stringify({ action: 'add', name: '相对路径', path: 'relative/dir' }),
  })
  expect(
    relative.status === 400 && /绝对路径/u.test(relative.payload?.error?.message ?? ''),
    '相对路径被服务端拒绝并给可操作原因',
    relative.payload?.error?.message ?? '',
  )
  const duplicate = await api('api/workspace/roots', {
    method: 'POST',
    body: JSON.stringify({ action: 'add', name: '重复', path: DEFAULT_ROOT }),
  })
  expect(
    duplicate.status === 409 && duplicate.payload?.error?.code === 'workspace-root-duplicate',
    '重复 canonical 路径被拒绝（409）',
  )
  const protectedRemove = await api('api/workspace/roots', {
    method: 'POST',
    body: JSON.stringify({ action: 'remove', id: 'default' }),
  })
  expect(
    protectedRemove.status === 400 &&
      protectedRemove.payload?.error?.code === 'workspace-root-default-protected',
    '默认根受保护，不能移除（旧 fs: id 的解析锚）',
    protectedRemove.payload?.error?.message ?? '',
  )

  const defaultProject = await api('api/workspace/create', {
    method: 'POST',
    body: JSON.stringify({ parent: '', name: '默认项目' }),
  })
  expect(
    defaultProject.payload?.id === 'default:默认项目' &&
      defaultProject.payload?.rootId === 'default',
    '在 default 根新建项目：id 带根前缀 default:默认项目',
    JSON.stringify(defaultProject.payload),
  )

  const listed = await api('api/workspaces')
  const projectIds = (listed.payload?.workspaces ?? [])
    .map((workspace) => workspace.id)
    .filter((id) => typeof id === 'string' && id.includes(':'))
  expect(
    projectIds.includes('default:默认项目'),
    'GET /api/workspaces 返回带根前缀的磁盘项目',
    projectIds.join(', '),
  )

  const legacy = await api('api/state?workspace=fs%3A%E9%BB%98%E8%AE%A4%E9%A1%B9%E7%9B%AE')
  expect(
    legacy.status === 200 && legacy.payload?.workspace?.id === 'default:默认项目',
    '旧 fs: id 仍可打开并映射到 default 根',
    `HTTP ${legacy.status}，workspace.id=${legacy.payload?.workspace?.id}`,
  )

  const unknownRoot = await api('api/state?workspace=nope%3Ax')
  expect(
    unknownRoot.status === 400 && /未知的工作区根目录/u.test(unknownRoot.payload?.error ?? ''),
    '未知根给可操作 400（列出可用根）',
    String(unknownRoot.payload?.error ?? '').slice(0, 80),
  )

  const filesSecond = await api('api/workspace/files?root=second&path=')
  expect(
    filesSecond.status === 200 &&
      filesSecond.payload?.rootId === 'second' &&
      filesSecond.payload?.root === SECOND_ROOT,
    '文件管理器按 root=second 浏览到第二根',
  )

  /* ─────────────────────────── 浏览器 ─────────────────────────── */

  note('')
  note('── 浏览器：设置 / 文件管理器 / 新建 / 移除阻止 ──')
  browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    headless: true,
  })
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForSelector('select.bio-workspace-select', { timeout: 120_000 })
  await page.waitForFunction(
    () => {
      const select = document.querySelector('select.bio-workspace-select')
      return select instanceof HTMLSelectElement && select.options.length > 0
    },
    { timeout: 120_000 },
  )
  await wait(1200)

  /** 打开设置并切到「工作区根目录」分区。 */
  async function openRootsSection() {
    // 设置按钮在「文件」功能区页；默认页可能是别的专业页，先切过去。
    const fileTab = page.locator('.bio-shell-ribbon-tab[data-tab="file"]')
    if ((await fileTab.count()) > 0) await fileTab.first().click()
    await page.click('[data-command="bio.file.settings"]')
    // 设置抽屉只渲染当前选中的分区，所以先点导航项，再等分区内容出现。
    const navItem = '.bio-settings-nav-item[data-section="bio.workspace-roots"]'
    await page.waitForSelector(navItem, { timeout: 30_000 })
    await page.click(navItem)
    await page.waitForSelector('[data-role="workspace-roots"]', { timeout: 30_000 })
    await page.waitForSelector('[data-role="roots-list"]', { timeout: 30_000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-role="roots-row"]').length >= 1,
      { timeout: 30_000 },
    )
  }

  await openRootsSection()
  await wait(400)
  const rowIds = await page.$$eval('[data-role="roots-row"]', (rows) =>
    rows.map((row) => row.getAttribute('data-root-id')),
  )
  expect(
    rowIds.includes('default') && rowIds.includes('second'),
    '设置页列出两个根',
    rowIds.join(', '),
  )
  const defaultRowText = await page.textContent('[data-root-id="default"]')
  expect(
    (defaultRowText ?? '').includes('默认') &&
      (defaultRowText ?? '').includes(DEFAULT_ROOT) &&
      (defaultRowText ?? '').includes('可写'),
    '默认根行显示 默认徽标 / 路径 / 可写',
    defaultRowText ?? '',
  )
  const secondRowText = await page.textContent('[data-root-id="second"]')
  expect(
    (secondRowText ?? '').includes(SECOND_ROOT) && (secondRowText ?? '').includes('可写'),
    '第二根行显示路径与可写状态',
  )
  await page.screenshot({ path: resolve(HERE, 'p84-01-roots-settings.png') })

  // 改名 → 刷新页面后保持。
  await page.click('[data-root-id="second"] [data-action="rename-root"]')
  const renameInput = '[data-root-id="second"] [data-role="roots-rename-input"]'
  await page.waitForSelector(renameInput, { timeout: 10_000 })
  await page.fill(renameInput, SECOND_ROOT_RENAMED)
  await page.click('[data-root-id="second"] [data-action="rename-save"]')
  await page.waitForFunction(
    (name) => {
      const row = document.querySelector('[data-root-id="second"] [data-role="roots-row-name"]')
      return row !== null && row.textContent === name
    },
    SECOND_ROOT_RENAMED,
    { timeout: 15_000 },
  )
  expect(
    readConfig().roots.some((root) => root.id === 'second' && root.name === SECOND_ROOT_RENAMED),
    '改名已写入配置文件（持久化）',
  )
  await page.reload({ waitUntil: 'load', timeout: 240_000 })
  await page.waitForSelector('select.bio-workspace-select', { timeout: 120_000 })
  await wait(1000)
  await openRootsSection()
  await page.waitForFunction(
    (name) => {
      const row = document.querySelector('[data-root-id="second"] [data-role="roots-row-name"]')
      return row !== null && row.textContent === name
    },
    SECOND_ROOT_RENAMED,
    { timeout: 15_000 },
  )
  expect(true, '刷新页面后根名保持（第二根改名）')

  // 关设置：Esc。
  await page.keyboard.press('Escape')
  await wait(300)

  // 新建项目：根下拉选第二根。
  note('')
  note('── 新建项目：选根 → 预览 → 创建 → 打开 → 保存 ──')
  await page.click('[data-command="bio.file.new-project"]')
  const dialogSelector = '[data-dialog-id="bio.file.new-project-dialog"]'
  await page.waitForSelector(dialogSelector, { timeout: 30_000 })
  const newRootSelect = `${dialogSelector} [data-role="new-project-root"]`
  await page.waitForSelector(newRootSelect, { timeout: 30_000 })
  await page.waitForFunction(
    (selector) => {
      const select = document.querySelector(selector)
      return select instanceof HTMLSelectElement && select.options.length >= 2
    },
    newRootSelect,
    { timeout: 30_000 },
  )
  await page.selectOption(newRootSelect, 'second')
  await wait(600)
  await page.fill(`${dialogSelector} .bio-file-new-name`, '验收项目')
  await page.waitForFunction(
    (selector) => {
      const line = document.querySelector(selector)
      return line !== null && (line.textContent ?? '').includes('第二根改名/验收项目')
    },
    `${dialogSelector} .bio-file-new-preview`,
    { timeout: 15_000 },
  )
  expect(true, '新建项目预览显示 根名/相对路径/项目名（第二根改名/验收项目）')
  await page.screenshot({ path: resolve(HERE, 'p84-03-new-project-root.png') })

  const created = page.waitForResponse(
    (response) =>
      response.url().includes('/api/workspace/create') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.click(`${dialogSelector} .bio-file-new-create`)
  const createResponse = await created
  const createPayload = await createResponse.json()
  expect(
    createResponse.status() === 200 && createPayload?.id === 'second:验收项目',
    '在第二根内创建项目：返回 id second:验收项目',
    JSON.stringify(createPayload),
  )
  await page.waitForSelector(dialogSelector, { state: 'detached', timeout: 30_000 })
  await page.waitForFunction(
    () => {
      const select = document.querySelector('select.bio-workspace-select')
      return (
        select instanceof HTMLSelectElement &&
        [...select.options].some((option) => option.value === 'second:验收项目')
      )
    },
    { timeout: 60_000 },
  )
  expect(true, '左栏工作区列表出现 second:验收项目（带根前缀）并自动选中')

  // 打开 + 保存：等 open 完成，点「保存」，必须 saved:true 且写回第二根。
  await wait(1500)
  async function saveUntilSaved(maxAttempts = 4) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const saved = page.waitForResponse(
        (response) =>
          response.url().includes('/api/workspace/save') &&
          response.request().method() === 'POST',
        { timeout: 30_000 },
      )
      await page.click('[data-command="struct.file.save"]')
      const response = await saved
      const payload = await response.json()
      if (response.status() === 200 && payload?.saved === true) return payload
      await wait(700)
    }
    return null
  }
  const savePayload = await saveUntilSaved()
  expect(savePayload !== null, '「保存」写回项目文件（saved:true）', JSON.stringify(savePayload))
  expect(
    existsSync(resolve(SECOND_ROOT, '验收项目', 'project.json')),
    '第二根下的验收项目 project.json 存在',
  )

  // 文件管理器：根下拉切到第二根，列出验收项目。
  note('')
  note('── 文件管理器：根选择器 ──')
  await page.waitForSelector('[data-role="files-root-select"]', { timeout: 30_000 })
  await page.selectOption('[data-role="files-root-select"]', 'second')
  await page.waitForSelector('[data-path="验收项目"]', { timeout: 30_000 })
  const filePanelRoot = await page.textContent('.bio-files-root')
  expect(
    (filePanelRoot ?? '').includes(SECOND_ROOT),
    '文件管理器切到第二根并列出验收项目',
    `头部：${String(filePanelRoot).slice(0, 60)}`,
  )
  await page.screenshot({ path: resolve(HERE, 'p84-02-file-manager-roots.png') })

  // 当前打开的项目属于第二根 → 移除被阻止。
  note('')
  note('── 移除根：当前项目占用时阻止 ──')
  await openRootsSection()
  await page.click('[data-root-id="second"] [data-action="remove-root"]')
  await page.waitForSelector('[data-root-id="second"] [data-role="roots-remove-confirm"]', {
    timeout: 10_000,
  })
  const confirmText = await page.textContent('[data-root-id="second"] [data-role="roots-remove-confirm"]')
  expect(
    (confirmText ?? '').includes('只取消显示') && (confirmText ?? '').includes('不删除任何文件'),
    '移除确认框写明"只取消显示，不删除任何文件"',
    confirmText ?? '',
  )
  await page.click('[data-root-id="second"] [data-action="remove-confirm"]')
  await page.waitForFunction(
    () => {
      const status = document.querySelector('[data-role="roots-status"]')
      return status !== null && (status.textContent ?? '').includes('当前打开的项目')
    },
    { timeout: 20_000 },
  )
  const blockedText = await page.textContent('[data-role="roots-status"]')
  expect(
    (blockedText ?? '').includes('second:验收项目') && (blockedText ?? '').includes('请先保存'),
    '移除被阻止：提示当前打开的项目属于该根、先保存并切换',
    blockedText ?? '',
  )
  expect(existsSync(resolve(SECOND_ROOT, '验收项目', 'project.json')), '被阻止时项目文件未受影响')
  await page.screenshot({ path: resolve(HERE, 'p84-04-remove-root-warning.png') })

  // 改路径同样会重定向保存目标：当前项目属于该根时也必须阻止。
  const pathUpdate = await api('api/workspace/roots', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: 'second', path: '/tmp/p84-second-moved' }),
  })
  expect(
    pathUpdate.status === 409 && /保存目标/u.test(pathUpdate.payload?.error?.message ?? ''),
    '当前项目属于该根时改路径被阻止（防止保存目标静默重定向）',
    pathUpdate.payload?.error?.message ?? '',
  )

  // 切回 default 根的项目 → 移除成功；文件仍在。
  note('')
  note('── 移除根：切换项目后成功，文件仍在 ──')
  await page.keyboard.press('Escape')
  await wait(300)
  await page.selectOption('select.bio-workspace-select', 'default:默认项目')
  await wait(2000)
  await openRootsSection()
  await page.click('[data-root-id="second"] [data-action="remove-root"]')
  await page.waitForSelector('[data-root-id="second"] [data-action="remove-confirm"]', {
    timeout: 10_000,
  })
  await page.click('[data-root-id="second"] [data-action="remove-confirm"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-role="roots-row"]').length === 1,
    { timeout: 30_000 },
  )
  expect(true, '切到 default 根的项目后，第二根移除成功')
  expect(
    existsSync(resolve(SECOND_ROOT, '验收项目', 'project.json')),
    '移除根后项目文件仍在磁盘上（只取消挂载）',
  )
  const afterRemove = await api('api/workspaces')
  const afterIds = (afterRemove.payload?.workspaces ?? []).map((workspace) => workspace.id)
  expect(
    !afterIds.includes('second:验收项目') && afterIds.includes('default:默认项目'),
    '移除后工作区列表不再显示第二根项目；default 项目仍在',
    afterIds.filter((id) => typeof id === 'string' && id.includes(':')).join(', '),
  )
  const reopenedRoots = await api('api/workspace/roots')
  expect(
    Array.isArray(reopenedRoots.payload?.roots) && reopenedRoots.payload.roots.length === 1,
    '根配置持久化：移除后只剩 default',
  )

  // 旧 fs: 项目：浏览器里再取一次，确认映射 default 根。
  const legacyInBrowser = await page.evaluate(async () => {
    const response = await fetch('/api/state?workspace=' + encodeURIComponent('fs:默认项目'))
    const payload = await response.json()
    return { status: response.status, id: payload?.workspace?.id, name: payload?.document?.name }
  })
  expect(
    legacyInBrowser.status === 200 &&
      legacyInBrowser.id === 'default:默认项目' &&
      legacyInBrowser.name === '默认项目',
    '浏览器里旧 fs: id 仍可打开（映射 default 根）',
    JSON.stringify(legacyInBrowser),
  )
  await page.keyboard.press('Escape')
  await page.selectOption('select.bio-workspace-select', 'default:默认项目')
  await wait(1200)

  // 控制台错误。
  await wait(500)
  expect(
    pageErrors.length === 0,
    '没有 pageerror',
    pageErrors.slice(0, 3).join(' | '),
  )
  const realConsoleErrors = consoleErrors.filter(
    (text) => !text.includes('favicon') && !text.includes('Failed to load resource'),
  )
  expect(
    realConsoleErrors.length === 0,
    '控制台 0 error',
    realConsoleErrors.slice(0, 3).join(' | '),
  )
} catch (error) {
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '验收脚本无异常', pass: false, detail: String(error) })
} finally {
  if (page !== undefined) await page.close().catch(() => {})
  if (browser !== undefined) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  await wait(500)
  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`结果：${passed} / ${checks.length} 通过`)
  if (passed !== checks.length) {
    note('失败项：')
    for (const check of checks.filter((item) => !item.pass)) {
      note(`  - ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    }
  }
  note('')
  note('服务端关键日志：')
  for (const line of serverLines.filter((item) => item.includes('[bio-demo]')).slice(0, 40)) {
    note(`  ${line}`)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = passed === checks.length ? 0 : 1
}
