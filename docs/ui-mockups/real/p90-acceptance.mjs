/**
 * P90 真机验收：CAD ribbon 迁入平台外壳的唯一功能区。
 *
 * 用法（仓库根目录，先确认 **5154** 空闲；5155–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p90-acceptance.mjs
 *
 * 脚本自起演示服务（5154，隔离数据 `/tmp/p90-data`、工作区
 * `/tmp/p90-workspace`；DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物），
 * 先在 cad-only 下验证"只有一套 ribbon"，再经界面「文件 → 切换专业」切到
 * struct 验证结构选项卡与无内嵌 ribbon，最后切回 cad-only 验证不残留。
 *
 * 验收点：
 *  1. cad-only：唯一 `.bio-shell-ribbon`；`.bio-ribbon`（面板内旧 ribbon）= 0；
 *     页签 = 开始/文件/工具，不含 建模/定义/荷载/分析/结果/视图；
 *     开始页包含 8 个 CAD 分组与全部命令；
 *  2. cad-only 交互：命令行按钮画线、Ctrl+A 选择后删除/撤销按钮变为可用、
 *     删除/撤销/重做、捕捉开关（F3）、正交（F8）、栅格（F7）、Fit、
 *     右键菜单、Delete 快捷键都仍可用；
 *  3. struct：8 个结构页签全部保留、无 CAD 页签、`.bio-ribbon` = 0；
 *  4. 切回 cad-only：页签与首屏一致，无残留 ribbon；
 *  5. 控制台除"cad-only 下 AI 面板回退请求 /api/struct/state 的既有 503"
 *     外 0 error（该 503 在基线 main@5d81a0e 就存在，与 ribbon 无关）。
 *
 * 截图：p90-01-cad-ribbon.png、p90-02-struct-ribbon.png、
 *       p90-03-cad-command.png、p90-04-switch.png
 * 日志：p90-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P90_PORT ?? 5154)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p90-data'
const WORKSPACE_DIR = '/tmp/p90-workspace'
const LOG_PATH = resolve(HERE, 'p90-verify-log.txt')

const STRUCT_TABS = ['文件', '建模', '定义', '荷载', '分析', '结果', '视图', '工具']
const CAD_ONLY_TABS = ['开始', '文件', '工具']
const FORBIDDEN_IN_CAD_ONLY = ['建模', '定义', '荷载', '分析', '结果', '视图']
const CAD_GROUPS = ['绘制', '捕捉', '编辑', '变换', '等分', '批量', '视图', '文件']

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

/* ────────────────────────── 演示服务 ────────────────────────── */

async function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const serverLines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'cad-only',
      DRAFT_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() !== '') serverLines.push(line)
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })

  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}api/profile`)
      if (response.ok) return { proc, serverLines }
    } catch {
      // 还没起来
    }
    await wait(400)
  }
  throw new Error(`演示服务 60s 内未就绪：\n${serverLines.join('\n')}`)
}

function stopServer(proc) {
  return new Promise((resolvePromise) => {
    if (proc === null || proc.exitCode !== null) return resolvePromise()
    proc.once('exit', () => resolvePromise())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5_000).unref()
  })
}

/* ────────────────────────── 浏览器 ────────────────────────── */

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`PAGEERROR ${String(error)}`))
  page.on('response', (response) => {
    if (response.status() >= 400) {
      failedResponses.push({ status: response.status(), url: response.url() })
    }
  })
  return { page, consoleErrors, failedResponses }
}

/** 打开工作区并等到 CAD 图纸与插件都装好。 */
async function loadCadOnly(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const api = window.__draftViewportApi
      return api !== undefined && api.editor?.entities?.length > 0
    },
    null,
    { timeout: 90_000 },
  )
  await wait(500)
}

async function ribbonSnapshot(page) {
  return page.evaluate(() => {
    const active = document.querySelector('.bio-shell-ribbon-tab.is-active')?.textContent
    const activePanel = document.querySelector('.bio-shell-ribbon-panel:not([hidden])')
    return {
      tabs: [...document.querySelectorAll('.bio-shell-ribbon-tab')].map((tab) => tab.textContent),
      active,
      shellRibbons: document.querySelectorAll('.bio-shell-ribbon').length,
      innerRibbons: document.querySelectorAll('.bio-ribbon').length,
      ribbonHosts: document.querySelectorAll('.bio-ribbon-host').length,
      activeButtons: [...(activePanel?.querySelectorAll('.bio-shell-ribbon-button') ?? [])].map(
        (button) => button.dataset.command,
      ),
      allButtons: [...document.querySelectorAll('.bio-shell-ribbon-button')].map(
        (button) => button.dataset.command,
      ),
      activeGroups: [
        ...(activePanel?.querySelectorAll('.bio-shell-ribbon-group-label') ?? []),
      ].map((label) => label.textContent),
      buttonTitles: [...document.querySelectorAll('.bio-shell-ribbon-button')].map(
        (button) => button.title,
      ),
      state: window.__draftViewportApi?.commandState?.() ?? null,
      entities: window.__draftViewportApi?.editor?.entities?.length ?? 0,
    }
  })
}

async function ariaPressed(page, commandId) {
  return page.evaluate(
    (id) => document.querySelector(`[data-command="${id}"]`)?.getAttribute('aria-pressed'),
    commandId,
  )
}

async function ariaDisabled(page, commandId) {
  return page.evaluate(
    (id) => document.querySelector(`[data-command="${id}"]`)?.getAttribute('aria-disabled'),
    commandId,
  )
}

async function clickCommand(page, commandId) {
  await page.locator(`[data-command="${commandId}"]`).click()
}

/* ────────────────────────── 主流程 ────────────────────────── */

let server = null
let browser = null
let page = null
let consoleErrors = []
let failedResponses = []

try {
  const started = await startServer()
  server = started.proc
  note(`SERVER 已启动：${BASE}（cad-only，数据 ${DATA_DIR}）`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const opened = await openPage(browser)
  page = opened.page
  consoleErrors = opened.consoleErrors
  failedResponses = opened.failedResponses

  /* ── 1. cad-only：只有一套 ribbon ───────────────────────── */

  await loadCadOnly(page)
  const cad = await ribbonSnapshot(page)
  note(`CAD 页签：${JSON.stringify(cad.tabs)}；分组：${JSON.stringify(cad.activeGroups)}`)

  expect(cad.shellRibbons === 1, 'cad-only 只有 1 个平台功能区容器', String(cad.shellRibbons))
  expect(cad.innerRibbons === 0, 'cad-only 面板内旧 .bio-ribbon 条数 = 0', String(cad.innerRibbons))
  expect(cad.ribbonHosts === 1, '功能区宿主槽位只有 1 个', String(cad.ribbonHosts))
  expect(
    JSON.stringify(cad.tabs) === JSON.stringify(CAD_ONLY_TABS),
    'cad-only 页签 = 开始/文件/工具',
    JSON.stringify(cad.tabs),
  )
  expect(
    FORBIDDEN_IN_CAD_ONLY.every((label) => !cad.tabs.includes(label)),
    'cad-only 不含结构专业页签（建模/定义/荷载/分析/结果/视图）',
    JSON.stringify(cad.tabs),
  )
  expect(cad.active === '开始', 'cad-only 默认激活 CAD「开始」页', cad.active ?? '')
  expect(
    JSON.stringify(cad.activeGroups) === JSON.stringify(CAD_GROUPS),
    '「开始」页保留 CAD 的 8 个分组（顺序不变）',
    JSON.stringify(cad.activeGroups),
  )
  expect(cad.activeButtons.length >= 39, '「开始」页有全部 CAD 命令按钮', String(cad.activeButtons.length))
  expect(
    ['cad.tool.line', 'cad.cmd.delete', 'cad.cmd.undo', 'cad.cmd.redo', 'cad.cmd.fit', 'cad.cmd.export'].every(
      (id) => cad.activeButtons.includes(id),
    ),
    '关键命令：线段/删除/撤销/重做/Fit/导出 都在',
  )
  expect(
    cad.buttonTitles.every((title) => typeof title === 'string' && title.trim() !== ''),
    '每个按钮都有可读 tooltip（含 hint）',
  )
  expect(cad.state?.ready === true, '视口 commandState 已就绪', JSON.stringify(cad.state ?? null))
  expect(cad.entities > 0, '图纸已装载', String(cad.entities))

  await page.screenshot({ path: resolve(HERE, 'p90-01-cad-ribbon.png') })

  /* ── 2. cad-only 交互 ───────────────────────────────────── */

  // 文件页签也可以切（宿主命令还在）
  await page.locator('.bio-shell-ribbon-tab', { hasText: '文件' }).click()
  const fileTab = await ribbonSnapshot(page)
  expect(fileTab.active === '文件', '点击「文件」页签能切换', fileTab.active ?? '')
  expect(
    fileTab.activeButtons.includes('bio.file.settings') &&
      fileTab.activeButtons.includes('bio.profile.switch'),
    '文件页仍保留宿主命令（新建/切换专业/设置）',
    JSON.stringify(fileTab.activeButtons),
  )
  await page.locator('.bio-shell-ribbon-tab', { hasText: '开始' }).click()

  // 用外壳功能区按钮画一条线
  const beforeDraw = (await ribbonSnapshot(page)).entities
  await clickCommand(page, 'cad.tool.line')
  const tool = await page.evaluate(() => window.__draftViewportApi.commandState().tool)
  expect(tool === 'line', '点击「线段」后当前工具 = line', tool)
  const box = await page.locator('canvas').boundingBox()
  await page.mouse.click(box.x + 320, box.y + 260)
  await page.mouse.click(box.x + 560, box.y + 360)
  await wait(300)
  const afterDraw = await ribbonSnapshot(page)
  expect(afterDraw.entities === beforeDraw + 1, '在外壳功能区点「线段」能画出 1 条线', `${beforeDraw} → ${afterDraw.entities}`)
  expect((await ariaDisabled(page, 'cad.cmd.delete')) === 'true', '无选择时「删除」禁用')
  expect((await ariaDisabled(page, 'cad.cmd.undo')) === 'false', '画线后「撤销」可用')

  // Ctrl+A → 删除/撤销按钮联动
  await page.keyboard.press('Control+a')
  await wait(200)
  const selectedState = await page.evaluate(() => window.__draftViewportApi.commandState())
  expect(selectedState.selected > 0, 'Ctrl+A 全选仍可用', String(selectedState.selected))
  expect(
    (await ariaDisabled(page, 'cad.cmd.delete')) === 'false',
    '选中后「删除」按钮变为可用（外壳 enabled 跟随选择）',
  )
  expect(
    (await ariaDisabled(page, 'cad.cmd.undo')) === 'false',
    '选中后「撤销」按钮仍可用',
  )
  await page.screenshot({ path: resolve(HERE, 'p90-03-cad-command.png') })

  // 删除 / 撤销 / 重做
  const beforeDelete = (await ribbonSnapshot(page)).entities
  await clickCommand(page, 'cad.cmd.delete')
  await wait(300)
  const afterDelete = await ribbonSnapshot(page)
  expect(afterDelete.entities === 0, '外壳「删除」按钮删掉选中图元', `${beforeDelete} → ${afterDelete.entities}`)
  await clickCommand(page, 'cad.cmd.undo')
  await wait(300)
  expect((await ribbonSnapshot(page)).entities === beforeDelete, '外壳「撤销」按钮恢复图元')
  expect((await ariaDisabled(page, 'cad.cmd.redo')) === 'false', '撤销后「重做」按钮可用')
  await clickCommand(page, 'cad.cmd.redo')
  await wait(300)
  expect((await ribbonSnapshot(page)).entities === 0, '外壳「重做」按钮再次删除')
  await clickCommand(page, 'cad.cmd.undo')
  await wait(300)

  // 捕捉 / 正交 / 栅格：按钮 + 功能键双向同步
  const snapBefore = (await page.evaluate(() => window.__draftViewportApi.commandState())).snapEnabled
  await clickCommand(page, 'cad.cmd.osnap')
  await wait(150)
  const snapAfterClick = await page.evaluate(() => window.__draftViewportApi.commandState().snapEnabled)
  expect(snapAfterClick === !snapBefore, '外壳「对象捕捉」按钮切换 snapEnabled', `${snapBefore} → ${snapAfterClick}`)
  expect((await ariaPressed(page, 'cad.cmd.osnap')) === String(snapAfterClick), '捕捉按钮 aria-pressed 跟随状态')
  await page.keyboard.press('F3')
  await wait(150)
  const snapAfterKey = await page.evaluate(() => window.__draftViewportApi.commandState().snapEnabled)
  expect(snapAfterKey === snapBefore, 'F3 仍能切换捕捉，且外壳按钮同步', String(snapAfterKey))

  await page.keyboard.press('F8')
  await wait(150)
  expect(
    (await page.evaluate(() => window.__draftViewportApi.commandState().orthoEnabled)) === true,
    'F8 仍能打开正交',
  )
  expect((await ariaPressed(page, 'cad.cmd.ortho')) === 'true', '正交按钮 aria-pressed 跟随 F8')
  await page.keyboard.press('F8')

  await page.keyboard.press('F7')
  await wait(150)
  expect((await page.evaluate(() => window.__draftViewportApi.commandState().gridEnabled)) === true, 'F7 仍能打开栅格')
  expect((await ariaPressed(page, 'cad.cmd.grid')) === 'true', '栅格按钮 aria-pressed 跟随 F7')
  await page.keyboard.press('F7')

  // Fit
  await clickCommand(page, 'cad.cmd.fit')
  await wait(250)
  expect((await page.evaluate(() => window.__draftViewportApi.commandState().ready)) === true, '外壳 Fit 按钮执行后视口正常')

  // 右键菜单（回到选择工具并清空选择，得到空闲态菜单）
  await clickCommand(page, 'cad.tool.select')
  await page.keyboard.press('Escape')
  await page.mouse.click(box.x + 700, box.y + 500, { button: 'right' })
  await wait(200)
  const contextVisible = await page.evaluate(() => {
    const menu = [...document.body.children].find(
      (node) => node instanceof HTMLElement && node.style.display === 'block' && node.querySelector('button'),
    )
    return menu !== undefined ? menu.textContent : ''
  })
  expect(contextVisible.includes('全选') && contextVisible.includes('缩放到全图'), '右键菜单仍可用', contextVisible.slice(0, 80))
  await page.keyboard.press('Escape')

  // Delete 快捷键 + Ctrl+Z
  await page.keyboard.press('Control+a')
  const beforeKeyDelete = (await ribbonSnapshot(page)).entities
  await page.keyboard.press('Delete')
  await wait(250)
  expect((await ribbonSnapshot(page)).entities === 0, 'Delete 快捷键仍能删除选中', String(beforeKeyDelete))
  await page.keyboard.press('Control+z')
  await wait(300)
  expect((await ribbonSnapshot(page)).entities === beforeKeyDelete, 'Ctrl+Z 快捷键仍能撤销', String(beforeKeyDelete))

  /* ── 3. 切到 struct：结构页签完整、无 CAD 页签 ─────────── */

  await page.locator('.bio-shell-ribbon-tab', { hasText: '文件' }).click()
  await clickCommand(page, 'bio.profile.switch')
  await page.waitForFunction(
    () => document.querySelector('.bio-profile-switch-list') !== null,
    null,
    { timeout: 15_000 },
  )
  await page.screenshot({ path: resolve(HERE, 'p90-04-switch.png') })
  await page.locator('.bio-profile-switch-list button', { hasText: '结构设计' }).click()
  await page.waitForFunction(
    () => document.title.includes('结构设计') === true,
    null,
    { timeout: 60_000 },
  )
  // 等结构工作台命令注册完（最多 60s），再拍稳定状态
  await page.waitForFunction(
    () => document.querySelectorAll('.bio-shell-ribbon-tab').length >= 8,
    null,
    { timeout: 60_000 },
  )
  await wait(2_000)
  const struct = await ribbonSnapshot(page)
  note(`STRUCT 页签：${JSON.stringify(struct.tabs)}`)
  expect(struct.shellRibbons === 1, 'struct 仍只有 1 个平台功能区', String(struct.shellRibbons))
  expect(struct.innerRibbons === 0, 'struct 下没有面板内 .bio-ribbon', String(struct.innerRibbons))
  expect(
    JSON.stringify(struct.tabs) === JSON.stringify(STRUCT_TABS),
    'struct 的 8 个结构页签全部保留',
    JSON.stringify(struct.tabs),
  )
  expect(!struct.tabs.includes('开始'), 'struct 下不注册 CAD「开始」页签')
  expect(
    struct.activeGroups.length > 0 || struct.activeButtons.length > 0,
    'struct 当前页签有真实命令',
    JSON.stringify(struct.activeGroups),
  )
  await page.screenshot({ path: resolve(HERE, 'p90-02-struct-ribbon.png') })

  /* ── 4. 切回 cad-only：不残留 ───────────────────────────── */

  await page.locator('.bio-shell-ribbon-tab', { hasText: '文件' }).click()
  await clickCommand(page, 'bio.profile.switch')
  await page.waitForFunction(
    () => document.querySelector('.bio-profile-switch-list') !== null,
    null,
    { timeout: 15_000 },
  )
  await page.locator('.bio-profile-switch-list button', { hasText: '仅 CAD' }).click()
  await page.waitForFunction(
    () => document.title.includes('仅 CAD') === true,
    null,
    { timeout: 60_000 },
  )
  await page.waitForFunction(
    () => window.__draftViewportApi?.editor?.entities?.length > 0,
    null,
    { timeout: 90_000 },
  )
  await wait(1_000)
  const back = await ribbonSnapshot(page)
  note(`切回 CAD 页签：${JSON.stringify(back.tabs)}`)
  expect(
    JSON.stringify(back.tabs) === JSON.stringify(CAD_ONLY_TABS),
    '切回 cad-only 后页签恢复为 开始/文件/工具',
    JSON.stringify(back.tabs),
  )
  expect(back.innerRibbons === 0, '切回后没有残留 .bio-ribbon', String(back.innerRibbons))
  expect(back.shellRibbons === 1, '切回后仍只有一个平台功能区', String(back.shellRibbons))
  expect(back.allButtons.includes('cad.tool.line'), '切回后 CAD 命令仍注册', String(back.allButtons.length))
  // 布局会持久化上次选中的页签（结构下点过「文件」），切回后可能落在文件页；
  // 关键是 CAD 页签仍可点、点开就是 CAD 命令，而不是残留/空白。
  await page.locator('.bio-shell-ribbon-tab', { hasText: '开始' }).click()
  const backActive = await ribbonSnapshot(page)
  expect(backActive.active === '开始', '切回后点击「开始」能看到 CAD 命令', backActive.active ?? '')
  expect(
    backActive.activeButtons.includes('cad.tool.line') &&
      backActive.activeButtons.length === back.allButtons.filter((id) => id.startsWith('cad.')).length,
    '切回后「开始」页承载全部 CAD 命令',
    `${backActive.activeButtons.length} / ${back.allButtons.length}`,
  )
} catch (error) {
  note(`FAIL 验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '脚本执行完成', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) await stopServer(server)
}

/* ────────────────────────── 控制台 ────────────────────────── */

// 已知既有问题（基线 main@5d81a0e 同样出现）：cad-only 装 AI 插件，AI 面板在
// 没有 struct 数据源时回退请求 /api/struct/state；服务端在该 profile 返回 503。
// 与 ribbon 无关，不在本任务所有权内。
const KNOWN_NOISE = (entry) =>
  entry.url.endsWith('/api/struct/state') && entry.status === 503
const knownNoise = failedResponses.filter(KNOWN_NOISE)
const unexpectedResponses = failedResponses.filter((entry) => !KNOWN_NOISE(entry))
const RESOURCE_503 = 'Failed to load resource: the server responded with a status of 503'
const resourceErrors = consoleErrors.filter((message) => message.startsWith(RESOURCE_503))
// 浏览器对每个失败请求记一条通用 503 error，本身不带 URL；既然失败响应已经
// 被限定为已知的 /api/struct/state，对应的 503 控制台行数也不该超过它。
const otherConsoleErrors = consoleErrors.filter((message) => !message.startsWith(RESOURCE_503))

expect(
  unexpectedResponses.length === 0,
  '除既有 /api/struct/state 503 外没有失败请求',
  JSON.stringify(unexpectedResponses),
)
expect(otherConsoleErrors.length === 0, '控制台没有其它 error', JSON.stringify(otherConsoleErrors))
expect(
  resourceErrors.length === knownNoise.length,
  '每条 503 都对应已知的 /api/struct/state 回退请求',
  `console=${resourceErrors.length} response=${knownNoise.length}`,
)
if (knownNoise.length > 0) {
  note(`NOTE 既有噪声（基线同样存在，与 ribbon 无关）：/api/struct/state 503 × ${knownNoise.length}`)
}

/* ────────────────────────── 汇总 ────────────────────────── */

const failed = checks.filter((check) => !check.pass)
note('')
note(`合计 ${checks.length} 项：通过 ${checks.length - failed.length}，失败 ${failed.length}`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
console.log(`日志：${LOG_PATH}`)
process.exit(failed.length === 0 ? 0 : 1)
