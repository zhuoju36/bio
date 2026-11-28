/**
 * P154 真机验收：设置页「插件管理」（列出 / 启用 / 禁用 / 级联 / 持久化）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p154-acceptance.mjs
 *
 * 覆盖：
 *   ① GET `/api/plugins` 列出 struct profile 的 7 个插件（名称/id/类型/requires）；
 *   ② 设置页新分区「插件管理」：表格 7 行；点 AI 的开关 → 确认框（说明重建
 *      运行时、关闭项目）→ 整页重载 → `clientModules` 不再含 AI；再启回来；
 *   ③ 禁用 AI 后重启服务：禁用仍生效（`plugin-overrides.json` 落盘）；
 *   ④ 有打开文档时不带 confirm → 409 `plugin-toggle-needs-confirm`；带 confirm 成功；
 *   ⑤ 禁用工作台 → 级联 solver / multistory / tools（响应含 dependents），重启后
 *      同；先启依赖仍禁用的插件 → 409 `plugin-toggle-needs-dependency`；
 *   ⑥ 把启用插件减到 1 个后再禁用 → 409 `plugin-last-enabled`；
 *   ⑦ 记录耗时 / 插件数 / clientModules 数；控制台 0 非预期 error。
 *
 * 服务用 `/tmp/p154-*` 隔离，端口 5215（可用 BIO_P154_PORT 覆盖）。
 */
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P154_PORT ?? 5215)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p154-plugin-data'
const WORKSPACE_DIR = '/tmp/p154-plugin-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p154-verify-log.txt')
const OVERRIDES_PATH = resolve(DATA_DIR, 'plugin-overrides.json')

const ALL_PLUGINS = [
  'bio-plugin-ai',
  'bio-plugin-struct-workbench',
  'bio-plugin-struct-solver-femrs',
  'bio-plugin-struct-multistory',
  'bio-plugin-struct',
  'bio-plugin-struct-tools',
  'bio-plugin-files',
]
const STRUCT_CLIENT_MODULES = [
  'bio-plugin-ai',
  'bio-plugin-struct-workbench',
  'bio-plugin-struct',
  'bio-plugin-files',
]
const CASCADE_IDS = [
  'bio-plugin-struct-workbench',
  'bio-plugin-struct-solver-femrs',
  'bio-plugin-struct-multistory',
  'bio-plugin-struct-tools',
]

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const ids = (list) => JSON.stringify((list ?? []).map((item) => item.id ?? item))

/* ─────────────────────────── 0. 夹具与清理 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
const fixtureDocument = buildWorkspace('portal-frame').document

let browser = null
let child = null
let serverLines = []
let exitCode = 0

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

/* ─────────────────────── 1. 起服务 / 停服务 ─────────────────────── */

async function startServer(label) {
  serverLines = []
  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`演示服务 ${label} PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  let buffer = ''
  const collect = (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      serverLines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('插件开关')) {
        note(`SERVER ${line}`)
      }
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', collect)
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    collect(chunk)
    serverLines.push(`[stderr] ${chunk}`)
  })
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) {
      note(`  服务启动耗时 ${Date.now() - started} ms`)
      return
    }
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(150)
  }
  throw new Error(`服务 ${label} 在 180 s 内没有启动`)
}

async function stopServer() {
  if (child === null) return
  const target = child
  child = null
  try {
    target.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  const started = Date.now()
  while (target.exitCode === null && Date.now() - started < 15_000) await wait(100)
  // 端口释放有延迟；等它真的不被监听（最多 10 s）。
  const freeStarted = Date.now()
  while (Date.now() - freeStarted < 10_000) {
    try {
      await fetch(BASE, { signal: AbortSignal.timeout(500) })
      await wait(150)
    } catch {
      return
    }
  }
}

/* ─────────────────────────── 2. HTTP 辅助 ─────────────────────────── */

async function request(path, init) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: { accept: 'application/json', ...(init?.headers ?? {}) },
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { status: response.status, body }
}

const getJson = (path) => request(path)
const postJson = (path, value) =>
  request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  })

/** 一次 toggle 的耗时（记录在报告里）。 */
const toggleTimings = []
async function toggle(id, enabled, confirm = true) {
  const started = performance.now()
  const result = await postJson('/api/plugins/toggle', {
    id,
    enabled,
    ...(confirm ? { confirm: true } : {}),
  })
  toggleTimings.push({ id, enabled, ms: performance.now() - started, status: result.status })
  return result
}

const enabledIds = (plugins) =>
  (plugins ?? []).filter((item) => item.enabled === true).map((item) => item.id)
const disabledIds = (plugins) =>
  (plugins ?? []).filter((item) => item.enabled !== true).map((item) => item.id)

/* ─────────────────── 3. 服务 A：初始清单 + 浏览器 UI ─────────────────── */

try {
await startServer('A')

const pluginsA = await getJson('/api/plugins')
expect(pluginsA.status === 200 && pluginsA.body?.ok === true, 'GET /api/plugins 返回 200/ok')
expect(pluginsA.body?.profile?.id === 'struct', '插件清单属于当前 profile（struct）')
expect(
  JSON.stringify((pluginsA.body?.plugins ?? []).map((item) => item.id)) === JSON.stringify(ALL_PLUGINS),
  `列出 struct 的 ${ALL_PLUGINS.length} 个插件（按清单顺序）`,
  JSON.stringify((pluginsA.body?.plugins ?? []).map((item) => item.id)),
)
expect(
  (pluginsA.body?.plugins ?? []).every((item) => item.enabled === true),
  '初始状态全部启用',
)
expect(JSON.stringify(pluginsA.body?.disabled ?? []) === '[]', '初始 disabled 为空')

const entryOf = (payload, id) =>
  (payload?.plugins ?? []).find((item) => item.id === id) ?? null
const aiA = entryOf(pluginsA.body, 'bio-plugin-ai')
const filesA = entryOf(pluginsA.body, 'bio-plugin-files')
const solverA = entryOf(pluginsA.body, 'bio-plugin-struct-solver-femrs')
const workbenchA = entryOf(pluginsA.body, 'bio-plugin-struct-workbench')
expect(
  aiA?.name === 'AI 助手' && aiA?.client === true && aiA?.server === true,
  'AI 助手：名称/服务端+客户端类型正确',
  JSON.stringify(aiA),
)
expect(
  solverA?.client === false &&
    solverA?.server === true &&
    JSON.stringify(solverA?.requires) === '["bio-plugin-struct-workbench"]',
  'femrs 求解器：服务端类型、requires=工作台',
  JSON.stringify(solverA),
)
expect(
  filesA?.client === true && filesA?.server === false,
  '文件管理器：纯客户端面板（server=false）',
  JSON.stringify(filesA),
)
expect(
  Array.isArray(workbenchA?.provides) && workbenchA.provides.length === 4,
  '结构工作台：provides 四张表',
  JSON.stringify(workbenchA?.provides),
)

const profileA = await getJson('/api/profile')
expect(
  ids(profileA.body?.clientModules) === JSON.stringify(STRUCT_CLIENT_MODULES),
  '初始 clientModules 4 个（AI/工作台/结构/文件）',
  ids(profileA.body?.clientModules),
)

/* ─────────────────────────── 4. 浏览器 UI ─────────────────────────── */

try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  const dialogMessages = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      httpErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1500)

  const openPluginManager = async () => {
    await page.locator('[role="tab"]', { hasText: '文件' }).first().click()
    await wait(200)
    await page.locator('[data-command="bio.file.settings"]').first().click()
    await page.waitForSelector('button.bio-settings-nav-item[data-section="bio.plugins.manage"]', {
      timeout: 30_000,
    })
    await page.locator('button.bio-settings-nav-item[data-section="bio.plugins.manage"]').click()
    await page.waitForSelector('tr[data-plugin-id]', { timeout: 30_000 })
    await wait(250)
  }

  await openPluginManager()
  const rowCount = await page.locator('tr[data-plugin-id]').count()
  expect(rowCount === ALL_PLUGINS.length, `插件管理表格 ${ALL_PLUGINS.length} 行`, String(rowCount))
  const aiSwitch = page.locator(
    '[data-role="plugin-toggle"][data-plugin-id="bio-plugin-ai"]',
  )
  expect((await aiSwitch.getAttribute('aria-checked')) === 'true', 'AI 开关初始为开')
  const tableText = await page.locator('table[data-role="plugin-manager-table"]').innerText()
  expect(tableText.includes('AI 助手') && tableText.includes('bio-plugin-ai'), '表格显示名称与 id')
  expect(tableText.includes('服务端 + 客户端'), '表格显示类型「服务端 + 客户端」')
  expect(tableText.includes('客户端'), '表格显示类型「客户端」（文件管理器）')
  expect(
    tableText.includes('bio-plugin-struct-workbench'),
    '表格显示 requires（求解器依赖工作台）',
  )
  await page.screenshot({ path: resolve(HERE, 'p154-01-plugin-manager.png') })
  note('截图 p154-01-plugin-manager.png')

  // 禁用 AI：确认框 → 整页重载 → clientModules 不含 AI
  // P155 起确认框是统一 DOM 对话框（不再是原生 window.confirm）：
  // 先点开关 → 等对话框 → 点「禁用并刷新」→ 等整页导航。
  await aiSwitch.click()
  const disableDialogEl = page.locator('.bio-dialog').filter({ hasText: '禁用插件' })
  await disableDialogEl.waitFor({ timeout: 30_000 })
  const disableDialog = await disableDialogEl.innerText()
  expect(
    disableDialog.includes('AI 助手') &&
      disableDialog.includes('重建运行时') &&
      disableDialog.includes('关闭'),
    '禁用前确认框说明「重建运行时 + 关闭项目」',
    disableDialog.replace(/\n/g, ' / '),
  )
  const disableNavigate = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180_000 })
  await disableDialogEl.getByRole('button', { name: '禁用并刷新' }).click()
  await disableNavigate
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(800)
  const profileDisabled = await getJson('/api/profile')
  expect(
    !(profileDisabled.body?.clientModules ?? []).some((item) => item.id === 'bio-plugin-ai'),
    '重载后 clientModules 不再含 AI',
    ids(profileDisabled.body?.clientModules),
  )
  await openPluginManager()
  expect(
    (await page.locator('[data-role="plugin-toggle"][data-plugin-id="bio-plugin-ai"]')
      .getAttribute('aria-checked')) === 'false',
    '重载后设置页显示 AI 已禁用',
  )
  await page.screenshot({ path: resolve(HERE, 'p154-02-ai-disabled.png') })
  note('截图 p154-02-ai-disabled.png')

  // 再启用回来
  await page.locator('[data-role="plugin-toggle"][data-plugin-id="bio-plugin-ai"]').click()
  const enableDialogEl = page.locator('.bio-dialog').filter({ hasText: '启用插件' })
  await enableDialogEl.waitFor({ timeout: 30_000 })
  const enableDialog = await enableDialogEl.innerText()
  expect(
    enableDialog.includes('启用') && enableDialog.includes('AI 助手'),
    '启用前也弹确认（重建运行时会关闭项目）',
    enableDialog.replace(/\n/g, ' / '),
  )
  const enableNavigate = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180_000 })
  await enableDialogEl.getByRole('button', { name: '启用并刷新' }).click()
  await enableNavigate
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(800)
  const profileEnabled = await getJson('/api/profile')
  expect(
    ids(profileEnabled.body?.clientModules) === JSON.stringify(STRUCT_CLIENT_MODULES),
    '启用后 clientModules 恢复 4 个',
    ids(profileEnabled.body?.clientModules),
  )

  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('503') && !line.includes('profile-switching'),
  )
  expect(
    unexpectedConsole.length === 0,
    '浏览器控制台 0 非预期 error（允许重建期 503）',
    unexpectedConsole.slice(0, 3).join(' | '),
  )
  const unexpectedHttp = httpErrors.filter((line) => !line.startsWith('503 '))
  expect(
    unexpectedHttp.length === 0,
    '页面无意外 4xx/5xx（允许重建期 503）',
    unexpectedHttp.slice(0, 3).join(' | '),
  )
} catch (error) {
  exitCode = 1
  note(`BROWSER ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  browser = null
}

/* ─────────────────── 5. 禁用 AI → 重启后仍禁用 ─────────────────── */

const disableAi = await toggle('bio-plugin-ai', false)
expect(disableAi.status === 200 && disableAi.body?.reload === true, '禁用 AI 返回 200 + reload')
expect(
  JSON.stringify(disableAi.body?.disabled) === '["bio-plugin-ai"]',
  '禁用 AI 后 disabled 只含它',
  JSON.stringify(disableAi.body?.disabled),
)
const overridesText = readFileSync(OVERRIDES_PATH, 'utf8')
expect(
  overridesText.includes('bio-plugin-ai') && overridesText.includes('"struct"'),
  '禁用集合写入 DATA_DIR/plugin-overrides.json（按 profile id）',
  OVERRIDES_PATH,
)

await stopServer()
await startServer('B（重启）')
const pluginsB = await getJson('/api/plugins')
expect(
  JSON.stringify(disabledIds(pluginsB.body?.plugins)) === '["bio-plugin-ai"]',
  '重启后禁用的仍是 AI（持久化生效）',
  JSON.stringify(disabledIds(pluginsB.body?.plugins)),
)
const profileB = await getJson('/api/profile')
expect(
  !(profileB.body?.clientModules ?? []).some((item) => item.id === 'bio-plugin-ai'),
  '重启后 clientModules 仍不含 AI',
  ids(profileB.body?.clientModules),
)

/* ─────────── 6. 有打开文档：禁用需 confirm；随后恢复并启用 AI ─────────── */

const opened = await postJson('/api/struct/document/open', {
  document: fixtureDocument,
})
expect(opened.status === 200 && opened.body?.ok === true, '打开一个文档（用于 confirm 保护）')
const noConfirm = await toggle('bio-plugin-files', false, false)
expect(
  noConfirm.status === 409 && noConfirm.body?.error?.code === 'plugin-toggle-needs-confirm',
  '有打开文档且禁用时未带 confirm → 409 plugin-toggle-needs-confirm',
  JSON.stringify(noConfirm.body),
)
expect(
  typeof noConfirm.body?.error?.message === 'string' &&
    noConfirm.body.error.message.includes('关闭') &&
    noConfirm.body.error.message.includes('未保存'),
  '409 文案说明关闭项目 / 未保存修改',
  noConfirm.body?.error?.message,
)
const disableFiles = await toggle('bio-plugin-files', false)
expect(
  disableFiles.status === 200 && disableFiles.body?.reload === true,
  '带 confirm 后禁用文件管理器成功',
)
const enableFiles = await toggle('bio-plugin-files', true)
expect(enableFiles.status === 200, '恢复启用文件管理器', `HTTP ${enableFiles.status}`)
const enableAi = await toggle('bio-plugin-ai', true)
expect(enableAi.status === 200 && enableAi.body?.reload === true, '启用 AI 成功')
expect(
  ids((await getJson('/api/profile')).body?.clientModules) ===
    JSON.stringify(STRUCT_CLIENT_MODULES),
  '启用 AI 后 clientModules 恢复 4 个',
)

/* ─────────── 7. 级联禁用工作台 → 重启后仍级联 ─────────── */

const cascade = await toggle('bio-plugin-struct-workbench', false)
expect(cascade.status === 200 && cascade.body?.reload === true, '禁用工作台返回 200 + reload')
expect(
  JSON.stringify(disabledIds(cascade.body?.plugins)) === JSON.stringify(CASCADE_IDS),
  `禁用工作台级联 ${CASCADE_IDS.length - 1} 个依赖（solver/multistory/tools）`,
  JSON.stringify(disabledIds(cascade.body?.plugins)),
)
expect(
  JSON.stringify((cascade.body?.dependents ?? []).map((item) => item.id)) ===
    JSON.stringify(CASCADE_IDS.slice(1)),
  '响应 dependents 含 solver/multistory/tools',
  JSON.stringify((cascade.body?.dependents ?? []).map((item) => item.id)),
)
const profileCascade = await getJson('/api/profile')
expect(
  ids(profileCascade.body?.clientModules) ===
    JSON.stringify(['bio-plugin-ai', 'bio-plugin-struct', 'bio-plugin-files']),
  '级联后 clientModules 只剩 AI/结构/文件',
  ids(profileCascade.body?.clientModules),
)
expect(
  profileCascade.body?.capabilities?.structAnalysis === false,
  '级联后 structAnalysis 能力关闭',
)

const dependency = await toggle('bio-plugin-struct-solver-femrs', true)
expect(
  dependency.status === 409 &&
    dependency.body?.error?.code === 'plugin-toggle-needs-dependency',
  '先启用依赖被禁用的 solver → 409 plugin-toggle-needs-dependency',
  JSON.stringify(dependency.body),
)
expect(
  dependency.body?.error?.message?.includes('bio-plugin-struct-workbench') &&
    dependency.body.error.message.includes('先'),
  '409 文案列出先启用工作台',
  dependency.body?.error?.message,
)

await stopServer()
await startServer('C（级联后重启）')
const pluginsC = await getJson('/api/plugins')
expect(
  JSON.stringify(disabledIds(pluginsC.body?.plugins)) === JSON.stringify(CASCADE_IDS),
  '重启后级联禁用集合不变',
  JSON.stringify(disabledIds(pluginsC.body?.plugins)),
)

// 恢复：先工作台，再按依赖顺序启用依赖它的插件
const restoreOrder = [
  'bio-plugin-struct-workbench',
  'bio-plugin-struct-solver-femrs',
  'bio-plugin-struct-multistory',
  'bio-plugin-struct-tools',
]
for (const id of restoreOrder) {
  const result = await toggle(id, true)
  expect(result.status === 200, `按依赖顺序启用 ${id}`, `HTTP ${result.status}`)
}
expect(
  JSON.stringify(disabledIds((await getJson('/api/plugins')).body?.plugins)) === '[]',
  '级联恢复后全部启用',
)

/* ─────────── 8. 不允许禁用最后一个插件 ─────────── */

// workbench 级联 3 个 → 先减到 AI/struct/files 三个启用。
for (const id of ['bio-plugin-struct-workbench', 'bio-plugin-ai', 'bio-plugin-struct']) {
  const result = await toggle(id, false)
  expect(result.status === 200, `准备"只剩一个启用"：禁用 ${id}`, `HTTP ${result.status}`)
}
const oneLeft = await getJson('/api/plugins')
expect(
  JSON.stringify(enabledIds(oneLeft.body?.plugins)) === '["bio-plugin-files"]',
  '此时只剩文件管理器启用',
  JSON.stringify(enabledIds(oneLeft.body?.plugins)),
)
const lastPlugin = await toggle('bio-plugin-files', false)
expect(
  lastPlugin.status === 409 && lastPlugin.body?.error?.code === 'plugin-last-enabled',
  '禁用最后一个插件 → 409 plugin-last-enabled',
  JSON.stringify(lastPlugin.body),
)
expect(
  lastPlugin.body?.error?.message?.includes('至少保留一个启用插件'),
  '409 文案说明至少保留一个',
  lastPlugin.body?.error?.message,
)

// 恢复全部（依赖顺序：files/struct/AI 无 requires，先任选；然后再工作台 → 求解器/特化/工具）
for (const id of [
  'bio-plugin-files',
  'bio-plugin-struct',
  'bio-plugin-ai',
  'bio-plugin-struct-workbench',
  'bio-plugin-struct-solver-femrs',
  'bio-plugin-struct-multistory',
  'bio-plugin-struct-tools',
]) {
  const result = await toggle(id, true)
  expect(result.status === 200, `恢复启用 ${id}`, `HTTP ${result.status}`)
}
const finalPlugins = await getJson('/api/plugins')
expect(
  JSON.stringify(enabledIds(finalPlugins.body?.plugins)) === JSON.stringify(ALL_PLUGINS),
  '最终全部 7 个插件启用',
  JSON.stringify(enabledIds(finalPlugins.body?.plugins)),
)
expect(
  ids((await getJson('/api/profile')).body?.clientModules) ===
    JSON.stringify(STRUCT_CLIENT_MODULES),
  '最终 clientModules 恢复 4 个',
)

/* ─────────── 9. 持久化失败：运行时回滚，返回 500，不写半状态 ─────────── */

// 把数据目录改成不可写（只读）：下一次 toggle 会先成功 reconfigure，再在写
// plugin-overrides.json 时失败。契约要求运行时**回滚到变更前**并返回 500，
// 绝不能出现"界面已禁用、重启又恢复"。
const overridesBeforeFailure = readFileSync(OVERRIDES_PATH, 'utf8')
chmodSync(DATA_DIR, 0o500)
let persistFailed
try {
  persistFailed = await toggle('bio-plugin-ai', false)
} finally {
  chmodSync(DATA_DIR, 0o700)
}
expect(
  persistFailed.status === 500 &&
    persistFailed.body?.error?.code === 'plugin-toggle-persist-failed',
  '数据目录不可写 → 500 plugin-toggle-persist-failed',
  JSON.stringify(persistFailed.body),
)
expect(
  typeof persistFailed.body?.error?.message === 'string' &&
    persistFailed.body.error.message.includes('已恢复变更前'),
  '500 文案说明已恢复变更前组合',
  persistFailed.body?.error?.message,
)
const afterPersistFailure = await getJson('/api/plugins')
expect(
  JSON.stringify(enabledIds(afterPersistFailure.body?.plugins)) === JSON.stringify(ALL_PLUGINS),
  '持久化失败后运行时回滚到变更前（AI 仍启用）',
  JSON.stringify(enabledIds(afterPersistFailure.body?.plugins)),
)
expect(
  readFileSync(OVERRIDES_PATH, 'utf8') === overridesBeforeFailure,
  '持久化失败没有把半状态写进 overrides 文件',
)

/* ─────────── 10. 计数与耗时 ─────────── */

const totalMs = toggleTimings.reduce((sum, item) => sum + item.ms, 0)
const maxToggle = toggleTimings.reduce(
  (max, item) => (item.ms > max.ms ? item : max),
  toggleTimings[0] ?? { id: '', ms: 0 },
)
note(
  `插件数=${ALL_PLUGINS.length}；clientModules=${STRUCT_CLIENT_MODULES.length}；` +
    `toggle 调用=${toggleTimings.length} 次；总耗时=${totalMs.toFixed(0)} ms；` +
    `单次最长=${maxToggle.ms.toFixed(0)} ms（${maxToggle.id}）`,
)
note(`overrides 文件：${existsSync(OVERRIDES_PATH) ? OVERRIDES_PATH : '（不存在）'}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略。
  }
  try {
    await stopServer()
  } catch {
    // 忽略。
  }
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
