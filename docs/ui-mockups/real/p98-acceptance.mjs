/**
 * P98 真机验收：设置页迁移到 bio-ui 原语后的行为与视觉。
 *
 * 用法（仓库根目录）：
 *
 *   node docs/ui-mockups/real/p98-acceptance.mjs
 *
 * 默认端口 **5150**（演示服务）与 **5149**（本地假模型），都可用环境变量
 * `BIO_P98_PORT` / `BIO_P98_MODEL_PORT` 覆盖；不要抢 5151–5186（并行任务）。
 * 脚本自起两个进程、使用全新的 `/tmp/p98-*` 数据目录，**不读取真实 API Key**；
 * 「测试连接」打的是本地假模型，不扣费。
 *
 * 覆盖点：
 *  1. 设置外壳尺寸/导航分组与五类页面（显示 / 界面语言 / 模型与单位 / AI /
 *     femrs / 结构提取 / 工作区根目录）逐页截图；
 *  2. 显示页行式 `FormRow` + `Select`/`Checkbox` 行为，勾选持久化；
 *  3. AI 连接卡字段顺序/两列几何/未配置 chip/密码 reveal/未配置禁用按钮；
 *     填 Key + 假模型后「测试连接」真实走 `/api/ai/verify` 并显示结论；
 *  4. 根目录添加/改名/两步移除，移除文案写明不删文件、文件仍在；
 *  5. 键盘 Esc 关闭、打开后焦点在关闭按钮、Tab 进入当前导航项；
 *  6. 1024 宽无横向溢出；控制台 0 error、无意外 4xx/5xx。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P98_PORT ?? 5150)
const MODEL_PORT = Number(process.env.BIO_P98_MODEL_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const MODEL_BASE = `http://127.0.0.1:${MODEL_PORT}`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p98-acceptance-data'
const WORKSPACE_DIR = '/tmp/p98-acceptance-default'
const ADDED_DIR = '/tmp/p98-acceptance-added'
const LOG_PATH = resolve(HERE, 'p98-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 假模型 ─────────────────────────── */

function startFakeModel() {
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    if (request.url === '/models' || request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] }))
      return
    }
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'not found' } }))
  })
  return { server, requests }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
let child = null

function startServer() {
  const env = { ...process.env }
  for (const key of ['DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'BIO_AI_API_KEY']) {
    delete env[key]
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function waitForServer() {
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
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
  return { status: response.status, body }
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(250)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function openSettings(page) {
  const fileTab = page.locator('.bio-shell-ribbon-tab[data-tab="file"]')
  if ((await fileTab.count()) > 0) await fileTab.first().click()
  await page.click('[data-command="bio.file.settings"]')
  await page.waitForSelector('.bio-settings.is-open', { timeout: 30000 })
}

async function openSection(page, id) {
  const navItem = `.bio-settings-nav-item[data-section="${id}"]`
  await page.waitForSelector(navItem, { timeout: 30000 })
  await page.click(navItem)
  await page.waitForTimeout(250)
}

const box = async (locator) => locator.boundingBox()

/* ───────────────────────────── 主流程 ───────────────────────────── */

let fake = null
let browser = null
let exitCode = 0

try {
  for (const [label, url] of [
    ['演示服务', BASE],
    ['假模型', `${MODEL_BASE}/models`],
  ]) {
    try {
      const probe = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (probe.ok) throw new Error(`${label}端口已被占用：${url}`)
    } catch (error) {
      if (error instanceof Error && error.message.includes('已被占用')) throw error
    }
  }

  for (const dir of [DATA_DIR, WORKSPACE_DIR, ADDED_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }

  fake = startFakeModel()
  await new Promise((resolvePromise) => fake.server.listen(MODEL_PORT, '127.0.0.1', resolvePromise))
  note(`假模型监听 ${MODEL_BASE}`)

  child = startServer()
  await waitForServer()
  note(`演示服务就绪 ${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await page.waitForTimeout(2500)

  // ── 1. 外壳与导航 ─────────────────────────────────────────
  await openSettings(page)
  const panel = await box(page.locator('.bio-settings-panel'))
  expect(
    Math.round(panel?.width ?? 0) === 1080 &&
      (panel?.height ?? 0) >= 560 &&
      (panel?.height ?? 0) <= 760,
    '设置面板 1440 下 1080 宽、560–760 高（Option B 紧凑尺寸）',
    JSON.stringify(panel),
  )
  expect(Math.round((await box(page.locator('.bio-settings-header')))?.height ?? 0) === 44, 'header 44px')
  expect(Math.round((await box(page.locator('.bio-settings-footer')))?.height ?? 0) === 44, 'footer 44px')
  expect(
    Math.round((await box(page.locator('.bio-settings-nav')))?.width ?? 0) === 208,
    '导航 208px',
  )
  const navSections = await page
    .locator('.bio-settings-nav-item')
    .evaluateAll((items) => items.map((item) => item.dataset.section))
  expect(
    ['bio.display', 'bio.locale', 'bio.model', 'plugin.bio-plugin-ai', 'bio.workspace-roots'].every(
      (id) => navSections.includes(id),
    ),
    '导航包含显示/语言/模型/AI/根目录',
    navSections.join(','),
  )
  expect(navSections.indexOf('bio.display') < navSections.indexOf('plugin.bio-plugin-ai'), '分组顺序：界面在插件前')

  // ── 2. 显示页：FormRow + Select/Checkbox ───────────────────
  await openSection(page, 'bio.display')
  const rowCount = await page.locator('.bio-settings-content .bio-ui-form-row').count()
  expect(rowCount === 9, '显示页 9 行（8 个开关/下拉 + 结果视图）', String(rowCount))
  const rowHeights = await page
    .locator('.bio-settings-content .bio-ui-form-row')
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)))
  expect(rowHeights.every((height) => height >= 32 && height <= 48), '行高 32–48px（Option B 32 基线）', rowHeights.join(','))
  const selectHeights = await page
    .locator('.bio-settings-content .bio-ui-form-row select')
    .evaluateAll((selects) => selects.map((select) => Math.round(select.getBoundingClientRect().height)))
  expect(selectHeights.every((height) => height === 28), '下拉高 28px（token --bio-control-ui）', selectHeights.join(','))
  const checkboxes = await page
    .locator('.bio-settings-content .bio-ui-form-row .bio-ui-checkbox-input')
    .count()
  expect(checkboxes === 6, '6 个视图开关使用 Checkbox 原语', String(checkboxes))

  const gridRow = page.locator('.bio-settings-content .bio-ui-form-row', { hasText: '显示工作平面网格' })
  const gridBox = gridRow.locator('.bio-ui-checkbox-input')
  const gridBefore = await gridBox.isChecked()
  await gridBox.click()
  await page.waitForTimeout(300)
  const gridAfter = await gridBox.isChecked()
  expect(gridBefore !== gridAfter, '点击行内 Checkbox 立即切换')
  const modeSelect = page.locator('.bio-settings-content .bio-ui-form-row select').first()
  await modeSelect.selectOption('solid')
  await page.waitForTimeout(300)
  expect((await modeSelect.inputValue()) === 'solid', '显示模式下拉选择 solid')
  await modeSelect.selectOption('wire')
  await page.waitForTimeout(300)
  await shot(page, 'p98-settings-display.png')

  // ── 3. 界面语言 ────────────────────────────────────────────
  await openSection(page, 'bio.locale')
  const localeSelect = page.locator('#bio-settings-locale')
  expect((await localeSelect.inputValue()) === 'zh-CN', '界面语言下拉存在且为 zh-CN')
  const localeLabel = await page
    .locator('.bio-settings-content .bio-ui-field-label')
    .first()
    .innerText()
  expect(localeLabel.includes('界面语言'), '语言字段用 Field label 置顶', localeLabel)
  await shot(page, 'p98-settings-locale.png')

  // ── 4. 模型与单位 ─────────────────────────────────────────
  await openSection(page, 'bio.model')
  expect((await page.locator('.bio-settings-content .bio-ui-card').count()) === 1, '模型与单位使用一张 Card')
  expect((await page.locator('.bio-settings-content .bio-kv dt').count()) === 4, '四行平台约定')
  await shot(page, 'p98-settings-model.png')

  // ── 5. AI 页：未配置 / 两列 / reveal / 测试连接 ────────────
  await openSection(page, 'plugin.bio-plugin-ai')
  const aiFields = page.locator('.bio-config-field')
  expect((await aiFields.count()) === 4, 'AI 连接卡四个 schema 字段')
  // 按 **label 文本节点**定位字段：hint 里也常出现"服务商"，用 hasText 会
  // 命中多个字段（Playwright strict mode 直接报错）。
  const aiField = (label) =>
    page.locator('.bio-config-field').filter({
      has: page.locator('.bio-ui-field-label-text', { hasText: label }),
    })
  const providerBox = await box(aiField('服务商'))
  const modelBox = await box(aiField('模型'))
  const urlBox = await box(aiField('接口地址'))
  const keyBox = await box(aiField('API Key'))
  expect(
    Math.abs((providerBox?.y ?? 0) - (modelBox?.y ?? -1)) < 2 &&
      (modelBox?.x ?? 0) > (providerBox?.x ?? 0),
    '服务商 / 模型并排（同一行、左右两列）',
    `${JSON.stringify(providerBox)} ${JSON.stringify(modelBox)}`,
  )
  expect((urlBox?.width ?? 0) > (providerBox?.width ?? 0) * 1.8, '接口地址整行', JSON.stringify(urlBox))
  expect((keyBox?.width ?? 0) > (providerBox?.width ?? 0) * 1.8, 'API Key 整行', JSON.stringify(keyBox))
  expect((urlBox?.y ?? 0) > (providerBox?.y ?? 0), '字段顺序：服务商 → 接口地址 → 模型 → Key（视觉回填）')
  const keyField = aiField('API Key')
  expect((await keyField.locator('.bio-ui-chip').innerText()) === '未配置', '未配置 chip 可见')
  expect((await keyField.locator('.bio-ui-chip').getAttribute('class'))?.includes('bio-ui-chip--muted') === true, '未配置 chip 用 muted 色调')
  const keyInput = keyField.locator('input').first()
  expect((await keyInput.getAttribute('placeholder')) === '未配置', '密码框占位说明未配置')
  expect((await keyInput.getAttribute('type')) === 'password', 'API Key 默认掩码')
  const testButton = page.locator('[data-role="ai-test-connection"]')
  expect(await testButton.isDisabled(), '未配置时「测试连接」禁用')
  expect((await page.locator('[data-role="ai-settings-status"]').innerText()).includes('未检测到'), '服务端状态 chip 说明未检测到 Key')
  await shot(page, 'p98-settings-ai.png')

  // reveal 只切类型，不回填明文
  await keyField.locator('.bio-ui-input-reveal').click()
  expect((await keyInput.getAttribute('type')) === 'text', '「显示」切换只改 input.type')
  expect((await keyInput.inputValue()) === '', '显示后仍不回填旧明文')
  await keyField.locator('.bio-ui-input-reveal').click()

  // 填 Key + 指向本地假模型；每一步都等保存完成
  const fieldInput = (label) => aiField(label).locator('input').first()
  await fieldInput('接口地址').fill(MODEL_BASE)
  await fieldInput('接口地址').press('Tab')
  await waitUntil(async () => (await fieldInput('接口地址').inputValue()) === MODEL_BASE, '接口地址已填')
  await fieldInput('模型').fill('fake-model')
  await fieldInput('模型').press('Tab')
  await fieldInput('API Key').fill('sk-p98-not-used')
  await fieldInput('API Key').press('Tab')
  await waitUntil(async () => {
    const status = await page.locator('[data-role="ai-settings-status"]').innerText()
    return status.includes('已保存') && status.includes('服务端已读到')
  }, 'AI 保存后状态 chip 变为已配置', 30000)
  expect((await keyField.locator('.bio-ui-chip').innerText()) === '已配置', '填 Key 后 chip 变已配置')
  await waitUntil(async () => !(await testButton.isDisabled()), '已配置后「测试连接」可点', 30000)
  expect(!(await testButton.isDisabled()), '已配置后「测试连接」可点')
  await testButton.click()
  await waitUntil(async () => {
    const detail = page.locator('[data-role="ai-test-detail"]')
    return (await detail.count()) === 1 && !(await detail.isHidden()) && (await detail.innerText()).includes('连接成功')
  }, '测试连接结论来自本地假模型', 30000)
  const detailText = await page.locator('[data-role="ai-test-detail"]').innerText()
  expect(detailText.includes('fake-model'), '测试结论带模型名', detailText)
  expect(fake.requests.includes('/models') || fake.requests.includes('/v1/models'), '真的请求了假模型 /models', fake.requests.join(','))
  await shot(page, 'p98-settings-ai-configured.png')

  // ── 6. femrs / 结构提取（schema 派生页）────────────────────
  await openSection(page, 'plugin.bio-plugin-struct-solver-femrs')
  expect((await page.locator('.bio-config-field').count()) === 3, 'femrs 三个字段')
  expect((await page.locator('.bio-settings-content .bio-ui-card').count()) === 2, 'femrs 连接卡 + 操作卡')
  await shot(page, 'p98-settings-femrs.png')

  await openSection(page, 'plugin.bio-plugin-struct')
  expect((await page.locator('.bio-config-field').count()) === 7, '结构提取七个字段')
  expect(
    (await page.locator('.bio-config-field', { hasText: '把轴网也算作梁' }).locator('.bio-ui-checkbox-input').count()) === 1,
    '布尔字段使用 Checkbox 原语',
  )
  await shot(page, 'p98-settings-struct.png')

  // ── 7. 工作区根目录：添加 / 改名 / 两步移除 ─────────────────
  await openSection(page, 'bio.workspace-roots')
  await page.waitForSelector('[data-role="roots-row"]', { timeout: 30000 })
  expect((await page.locator('[data-role="roots-row"]').count()) === 1, '初始一个默认根')
  const defaultRowText = await page.locator('[data-role="roots-row"]').first().innerText()
  expect(
    defaultRowText.includes('默认') && defaultRowText.includes(WORKSPACE_DIR) && defaultRowText.includes('可写'),
    '默认根显示默认徽标 / 路径 / 可写 chip',
    defaultRowText.replace(/\n/g, ' | '),
  )
  expect((await page.locator('.bio-roots-status-chips .bio-ui-chip').count()) >= 3, '状态拆成 3 枚 StatusChip')

  await page.fill('[data-role="roots-add-name"]', '第二根')
  await page.fill('[data-role="roots-add-path"]', ADDED_DIR)
  await page.click('[data-action="add-root"]')
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-role="roots-row-name"]')].some((e) => e.textContent === '第二根'),
    { timeout: 30000 },
  )
  const addedRow = page.locator('[data-role="roots-row"]', { hasText: '第二根' })
  expect((await page.locator('[data-role="roots-row"]').count()) === 2, '添加后两个根')
  await addedRow.locator('[data-action="rename-root"]').click()
  await page.waitForSelector('[data-role="roots-rename-input"] input')
  await page.fill('[data-role="roots-rename-input"] input', '第二根改名')
  await page.click('[data-action="rename-save"]')
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-role="roots-row-name"]')].some((e) => e.textContent === '第二根改名'),
    { timeout: 30000 },
  )
  expect(true, '改名成功并重绘')
  await shot(page, 'p98-settings-roots.png')

  const renamedRow = page.locator('[data-role="roots-row"]', { hasText: '第二根改名' })
  await renamedRow.locator('[data-action="remove-root"]').click()
  await page.waitForSelector('[data-role="roots-remove-confirm"]')
  const confirmText = await page.locator('[data-role="roots-remove-confirm"]').innerText()
  expect(confirmText.includes('只取消显示') && confirmText.includes('不删除任何文件'), '两步移除文案写明不删文件', confirmText)
  await page.click('[data-action="remove-confirm"]')
  await waitUntil(async () => {
    const names = await page.locator('[data-role="roots-row-name"]').allInnerTexts()
    return !names.includes('第二根改名')
  }, '移除后列表不再含该根', 30000)
  expect(existsSync(ADDED_DIR), '移除只取消显示：目录仍在磁盘上')
  expect((await page.locator('[data-role="roots-row"]').count()) === 1, '移除后只剩默认根')

  // ── 8. 键盘 / 焦点 ────────────────────────────────────────
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect((await page.locator('.bio-settings.is-open').count()) === 0, 'Esc 关闭设置抽屉')
  await openSettings(page)
  const focused = await page.evaluate(() => document.activeElement?.className ?? '')
  expect(focused.includes('bio-settings-close'), '打开后焦点在关闭按钮', focused)
  await page.keyboard.press('Tab')
  const tabbed = await page.evaluate(() => document.activeElement?.className ?? '')
  expect(tabbed.includes('bio-settings-nav-item'), 'Tab 进入导航项', tabbed)

  // ── 9. 1024 宽：无横向溢出 ─────────────────────────────────
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.waitForTimeout(500)
  const overflow = await page.evaluate(() => {
    const panel = document.querySelector('.bio-settings-panel')
    const body = document.querySelector('.bio-settings-body')
    return {
      panel: panel instanceof HTMLElement ? panel.scrollWidth - panel.clientWidth : 0,
      body: body instanceof HTMLElement ? body.scrollWidth - body.clientWidth : 0,
      nav: Math.round(document.querySelector('.bio-settings-nav')?.getBoundingClientRect().width ?? 0),
    }
  })
  expect(overflow.panel <= 1 && overflow.body <= 1, '1024 宽无横向溢出', JSON.stringify(overflow))
  expect(overflow.nav === 188, '1024 宽导航收窄到 188', String(overflow.nav))
  await openSection(page, 'bio.display')
  await shot(page, 'p98-settings-1024.png')

  // ── 10. 控制台 / HTTP ─────────────────────────────────────
  const unexpectedConsole = consoleErrors.filter((text) => !/Failed to load resource/.test(text))
  expect(unexpectedConsole.length === 0, '控制台 0 error', unexpectedConsole.join(' | '))
  expect(httpErrors.length === 0, '页面无 4xx/5xx', httpErrors.join(' | '))

  const failed = checks.filter((check) => !check.pass)
  note(`\n结果：${checks.length - failed.length} / ${checks.length} 通过`)
  if (failed.length > 0) exitCode = 1
} catch (error) {
  note(`异常：${error instanceof Error ? error.stack : String(error)}`)
  note(`服务端最后输出：\n${serverLines.slice(-20).join('\n')}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭异常
  }
  try {
    fake?.server.close()
  } catch {
    // 忽略关闭异常
  }
  await stopServer(child)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`日志：${LOG_PATH}`)
  process.exit(exitCode)
}
