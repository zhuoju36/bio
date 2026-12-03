/**
 * P7.14 真机验收：分析页顺序 + 求解状态/模型锁搬进状态栏。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p140-acceptance.mjs
 *
 * 端口：正常服务 **5193**、坏内核服务 **5194**（`BIO_P140_PORT` /
 * `BIO_P140_BAD_PORT` 可覆盖）。数据目录 `/tmp/p140-data`、工作区
 * `/tmp/p140-workspace` 每次运行前清空；不碰仓库里的任何状态。
 *
 * 验收点（对应任务书 p140 ①–⑧）：
 *
 *  ① 分析页分组顺序：检查组（模型检查/平衡校核）在求解组左侧；
 *  ② 功能区里**没有** `struct.analysis.status` / `struct.model.toggle-lock`；
 *  ③ 状态栏出现这两个状态项（`.bio-status .bio-status-item[data-command]`）；
 *  ④ 未锁普通色；点锁后红色（文字+边框+浅红底）且文案含「已锁定」；
 *  ⑤ 求解前「未求解」；求解后显示完成（有耗时）；坏内核求解后显示失败；
 *  ⑥ 点求解状态项打开结果（结果分区展开）；有警告时打开底栏「校验问题」；
 *  ⑦ 点锁定项切换锁；有结果时解锁先弹确认框（取消后锁与结果都保留）；
 *  ⑧ `[data-command=...]` 仍命中（既有验收脚本选择器无需改）；
 *  截图 p140-01…04；控制台 0 非预期 error。
 *
 * 说明：按 P93 的既有语义，**本次会话求解过**的状态项点击会先重开本次求解
 * 日志（`activateStatus`），日志里带「查看结果 / 查看问题」两个真实入口；没有
 * 日志缓存时（例如刷新后由快照校准出的 done）才直接打开结果/问题。所以 ⑥ 按
 * 「点状态项 → 重开日志 → 从日志进入结果/问题」验证完整链路，不改变 P93 行为。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { v6BaseOf, v7FromV6 } from './v7-compat.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P140_PORT ?? 5193)
const BAD_PORT = Number(process.env.BIO_P140_BAD_PORT ?? 5194)
const BASE = `http://127.0.0.1:${PORT}/`
const BAD_BASE = `http://127.0.0.1:${BAD_PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p140-data'
const BAD_DATA_DIR = '/tmp/p140-bad-data'
const WORKSPACE_DIR = '/tmp/p140-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p140-verify-log.txt')

const STATUS_COMMAND = 'struct.analysis.status'
const LOCK_COMMAND = 'struct.model.toggle-lock'
const SOLVE_COMMAND = 'struct.analysis.solve'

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

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面还在重绘 / 服务端还在写：继续等
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

const serverLines = []

function startServer({ port, dataDir, workspaceDir, femrsModule }) {
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE: femrsModule,
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
    }
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc === undefined || proc.exitCode !== null) return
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

async function api(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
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
  return { status: response.status, body, text }
}

const stateDocument = async (base) => (await api(base, 'api/struct/state')).body

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

/**
 * 一根 6 m 简支梁 + 均布恒载 + 一个线性静力工况。
 *
 * 与 p139 同一份最短路径夹具：求解快，状态断言不会因为 30 s 求解假红。
 *
 * @param {object} base `/api/state` 里的 projectDocument
 * @param {{warn?: boolean}} [options] warn=true 时给梁加一组 `vertices`，
 *   触发 `member-vertices-ignored` warning（不阻止求解），用来验证
 *   「有 warning 时状态项显示警告、点击打开校验问题」。
 */
function buildBeamFixture(base, options = {}) {
  // 按 v6 形状改夹具，再走产品迁移生成 v7（写接口只收 v7）。
  const documentFixture = v6BaseOf(base)
  const beam =
    documentFixture.members.find((member) => member.id === 2) ?? documentFixture.members[0]
  documentFixture.name = 'P140 状态栏验收'
  documentFixture.nextId = 500
  documentFixture.members = [
    {
      ...beam,
      id: 1,
      name: 'SS1',
      points: [
        [0, 0, 0],
        [6, 0, 0],
      ],
      groupIds: [],
      ...(options.warn === true
        ? {
            vertices: [
              [0, 0, 0],
              [1, 1, 1],
            ],
          }
        : {}),
    },
  ]
  documentFixture.groups = []
  documentFixture.supports = [
    {
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'custom',
      fixed: 0b001111,
    },
    {
      id: 2,
      target: { kind: 'member-end', member: 1, end: 'j' },
      preset: 'custom',
      fixed: 0b001111,
    },
  ]
  documentFixture.patterns = [
    {
      id: 10,
      name: '恒载',
      kind: 'dead',
      loads: [{ kind: 'line', member: 1, direction: 'local-z', q: -10_000 }],
    },
  ]
  documentFixture.loadCases = [
    {
      name: '恒载',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ]
  documentFixture.loadCombinations = []
  documentFixture.isolatedNodes = undefined
  const migrated = v7FromV6(documentFixture)
  // v7 没有 vertices；`warn` 分支仍要触发 `member-vertices-ignored`，
  // 迁移会丢掉这个 v6 字段，所以在迁移结果上显式补回（校验器仍会报 warning）。
  if (options.warn === true) migrated.members[0].vertices = [[0, 0, 0], [1, 1, 1]]
  return migrated
}

async function openFixture(base, documentFixture) {
  const opened = await api(base, 'api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: documentFixture, mode: 'editable', workspace: WORKSPACE }),
  })
  if (opened.status !== 200) throw new Error(`打开夹具失败：HTTP ${opened.status} ${opened.text}`)
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

const shot = (page, name) => page.screenshot({ path: resolve(HERE, name) })

/** 状态项的可观测状态：文案 / 类名 / 颜色 / 边框 / 底色 / 可用性。 */
const statusItemState = (page, commandId) =>
  page.evaluate((id) => {
    const element = document.querySelector(`.bio-status-item[data-command="${id}"]`)
    if (element === null) return null
    const style = getComputedStyle(element)
    return {
      text: (element.textContent ?? '').trim(),
      className: element.className,
      disabled: element.disabled === true,
      color: style.color,
      borderColor: style.borderTopColor,
      backgroundColor: style.backgroundColor,
    }
  }, commandId)

const commandCount = (page, selector) => page.locator(selector).count()

/** 点某个命令：状态项与功能区按钮共用 `[data-command]` 选择器。 */
async function clickCommand(page, id) {
  await page.locator(`[data-command="${id}"]`).first().click({ force: true })
  await wait(150)
}

async function clickTab(page, label) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: label }).first().click()
  await wait(200)
}

const activeTab = (page) =>
  page.evaluate(() => document.querySelector('.bio-shell-ribbon-tab.is-active')?.dataset?.tab ?? '')

const backendLocked = async (base) => (await stateDocument(base))?.locked === true

const solveDialogVisible = (page) =>
  page.evaluate(() => document.querySelector('.bio-solve-dialog') !== null)

/** 分组标题顺序（分析页）。 */
const analysisGroups = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bio-shell-ribbon-group-label')].map((node) =>
      (node.textContent ?? '').trim(),
    ),
  )

/* ───────────────────────────── 主流程 ───────────────────────────── */

const ERROR_RED = 'rgb(255, 107, 107)'

/** 右侧堆叠里「结果」分区的展开状态。 */
const resultSectionState = (page) =>
  page.evaluate(() => {
    const section = [...document.querySelectorAll('.bio-stack-section')].find(
      (candidate) =>
        (candidate.querySelector('.bio-stack-section-title')?.textContent ?? '').trim() === '结果',
    )
    if (section === undefined || section === null) return null
    const head = section.querySelector('.bio-stack-section-head')
    const body = section.querySelector('.bio-stack-section-body')
    return {
      expanded: head?.getAttribute('aria-expanded') === 'true',
      bodyHidden: body === null || body.hidden === true,
    }
  })

const clickResultSectionHead = (page) =>
  page.evaluate(() => {
    const section = [...document.querySelectorAll('.bio-stack-section')].find(
      (candidate) =>
        (candidate.querySelector('.bio-stack-section-title')?.textContent ?? '').trim() === '结果',
    )
    section?.querySelector('.bio-stack-section-head')?.click()
  })

/** 分析页的分组标题（只取分析面板，别的页签的组不参与）。 */
const analysisGroupLabels = (page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.bio-shell-ribbon-panel[data-tab="analysis"] .bio-shell-ribbon-group-label',
      ),
    ].map((node) => (node.textContent ?? '').trim()),
  )

/** 分析页里「检查」按钮是否在「求解」按钮左侧（DOM 顺序）。 */
const checkBeforeSolve = (page) =>
  page.evaluate(() => {
    const check = document.querySelector(
      '.bio-shell-ribbon-panel[data-tab="analysis"] [data-command="struct.analysis.model-check"]',
    )
    const solve = document.querySelector(
      '.bio-shell-ribbon-panel[data-tab="analysis"] [data-command="struct.analysis.solve"]',
    )
    if (check === null || solve === null) return null
    // Node.DOCUMENT_POSITION_FOLLOWING = 4：solve 在 check 之后。
    return (check.compareDocumentPosition(solve) & 4) !== 0
  })

/** 所有页面共享的错误收集：任何一页的 console error / 未捕获异常都算失败。 */
const allConsoleErrors = []
const allPageErrors = []

async function loadPage(context, base) {
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') allConsoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => allPageErrors.push(String(error)))
  await page.goto(`${base}?workspace=${WORKSPACE}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { state: 'visible', timeout: 60_000 })
  await page.waitForSelector(`.bio-status-item[data-command="${STATUS_COMMAND}"]`, {
    timeout: 60_000,
  })
  await page.waitForSelector(`.bio-status-item[data-command="${LOCK_COMMAND}"]`, {
    timeout: 60_000,
  })
  await wait(600)
  return page
}

let browser = null
let goodProc = null
let badProc = null

try {
  for (const dir of [DATA_DIR, BAD_DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  goodProc = startServer({
    port: PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
    femrsModule: FEMRS_MODULE,
  })
  await waitUntil(
    async () => (await api(BASE, `api/state?workspace=${WORKSPACE}`)).status === 200,
    '正常演示服务就绪',
    60_000,
  )
  note(`正常服务：${BASE}（端口 ${PORT}）`)

  // 夹具先落地：页面首屏就是「单梁 + 恒载、没有结果」的干净模型。
  const baseState = await api(BASE, `api/state?workspace=${WORKSPACE}`)
  await openFixture(BASE, buildBeamFixture(baseState.body?.projectDocument))
  expect((await stateDocument(BASE))?.document?.members?.length === 1, '打开 P140 验收夹具（单梁 + 恒载）')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await loadPage(context, BASE)

  /* ── ① 分析页：检查 → 求解 ── */
  note('── ① 分析页分组顺序：检查 → 求解 ──')
  await clickTab(page, '分析')
  const groups = await analysisGroupLabels(page)
  expect(groups[0] === '检查', '分析页第一组是「检查」', JSON.stringify(groups))
  expect(groups.indexOf('检查') < groups.indexOf('求解'), '检查组在求解组左侧', JSON.stringify(groups))
  expect(await checkBeforeSolve(page) === true, '模型检查按钮在求解按钮之前（DOM 顺序）')
  await shot(page, 'p140-01-analysis-order.png')

  /* ── ② 功能区不再有这两个按钮 ── */
  note('── ② 功能区不再注册状态/锁定按钮 ──')
  expect(
    (await commandCount(page, `.bio-shell-ribbon [data-command="${STATUS_COMMAND}"]`)) === 0,
    '功能区里没有 struct.analysis.status 按钮',
  )
  expect(
    (await commandCount(page, `.bio-shell-ribbon [data-command="${LOCK_COMMAND}"]`)) === 0,
    '功能区里没有 struct.model.toggle-lock 按钮',
  )

  /* ── ③ 状态栏两项 ── */
  note('── ③ 状态栏承载两个状态项 ──')
  expect(
    (await commandCount(page, `.bio-status .bio-status-item[data-command="${STATUS_COMMAND}"]`)) === 1,
    '状态栏里出现求解状态项',
  )
  expect(
    (await commandCount(page, `.bio-status .bio-status-item[data-command="${LOCK_COMMAND}"]`)) === 1,
    '状态栏里出现模型锁项',
  )
  // ⑧ data-command 仍命中（不带 .bio-status 前缀，与既有验收脚本同口径）。
  expect(
    (await commandCount(page, `[data-command="${STATUS_COMMAND}"]`)) === 1 &&
      (await commandCount(page, `[data-command="${LOCK_COMMAND}"]`)) === 1,
    '[data-command] 选择器仍各命中唯一一个状态项',
  )

  /* ── ④ 未锁普通色 → 锁定后红色显著 ── */
  note('── ④ 锁定态：普通色 → 红色（文字/边框/浅红底）──')
  const unlockedLock = await statusItemState(page, LOCK_COMMAND)
  expect(unlockedLock !== null && unlockedLock.text === '锁定', '未锁时文案「锁定」', unlockedLock?.text ?? '')
  expect(unlockedLock !== null && !unlockedLock.className.includes('is-error'), '未锁时不是 error 态')
  expect(unlockedLock !== null && unlockedLock.color !== ERROR_RED, '未锁时不是红字', unlockedLock?.color ?? '')

  await clickCommand(page, LOCK_COMMAND)
  await waitUntil(
    async () => ((await statusItemState(page, LOCK_COMMAND))?.text ?? '').includes('解锁'),
    '锁定后状态项文案变「解锁」',
    15_000,
  )
  await waitUntil(async () => backendLocked(BASE), '服务端锁真的写上了', 15_000)
  const lockedLock = await statusItemState(page, LOCK_COMMAND)
  expect(lockedLock !== null && lockedLock.text.includes('解锁'), '锁定文案含「解锁」', lockedLock?.text ?? '')
  expect(lockedLock !== null && lockedLock.className.includes('is-error'), '锁定后是 error 态')
  expect(lockedLock !== null && lockedLock.color === ERROR_RED, '锁定文字是红色', lockedLock?.color ?? '')
  expect(lockedLock !== null && lockedLock.borderColor === ERROR_RED, '锁定边框是红色', lockedLock?.borderColor ?? '')
  expect(
    lockedLock !== null &&
      lockedLock.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      lockedLock.backgroundColor !== 'transparent',
    '锁定有浅红底（不是透明）',
    lockedLock?.backgroundColor ?? '',
  )
  await shot(page, 'p140-02-locked.png')

  // 无结果时解锁不弹确认框：点一下直接解锁。
  await clickCommand(page, LOCK_COMMAND)
  await waitUntil(async () => !(await backendLocked(BASE)), '再次点击解锁（无结果不弹确认）', 15_000)
  const unlockedAgain = await statusItemState(page, LOCK_COMMAND)
  expect(unlockedAgain !== null && unlockedAgain.text === '锁定', '解锁后文案回到「锁定」')
  expect(unlockedAgain !== null && !unlockedAgain.className.includes('is-error'), '解锁后不再是 error 态')

  /* ── ⑤ 求解前「未求解」→ 求解完成 ── */
  note('── ⑤ 求解状态：未求解 → 求解完成 ──')
  const idleStatus = await statusItemState(page, STATUS_COMMAND)
  expect(idleStatus !== null && idleStatus.text.includes('未求解'), '求解前显示「未求解」', idleStatus?.text ?? '')

  await clickTab(page, '分析')
  await clickCommand(page, SOLVE_COMMAND)
  await waitUntil(async () => (await solveDialogVisible(page)) === false, '干净求解后对话框自动关闭（P7.15）', 120_000)
  await waitUntil(async () => (await activeTab(page)) === 'result', '功能区切到「结果」页（P7.15）', 30_000)
  const doneStatus = await statusItemState(page, STATUS_COMMAND)
  expect(doneStatus !== null && /求解完成/.test(doneStatus.text), '求解后显示「求解完成」+ 耗时', doneStatus?.text ?? '')
  expect(doneStatus !== null && doneStatus.className.includes('is-ok'), '完成后状态项是 ok 色')
  await waitUntil(
    async () => ((await statusItemState(page, LOCK_COMMAND))?.text ?? '').includes('解锁'),
    '求解成功后自动锁定（状态项变红）',
    30_000,
  )
  expect(
    (await statusItemState(page, LOCK_COMMAND))?.className.includes('is-error') === true,
    '自动锁定后锁定项是 error 态',
  )
  await shot(page, 'p140-03-solved.png')

  /* ── ⑦ 有结果时解锁先确认（取消保持锁与结果）── */
  note('── ⑦ 有结果时解锁先确认 ──')
  await clickCommand(page, LOCK_COMMAND)
  await page.waitForSelector('.bio-unlock-confirm', { state: 'visible', timeout: 10_000 })
  const beforeUnlock = await stateDocument(BASE)
  expect(beforeUnlock?.locked === true, '确认框出现前仍锁定')
  expect(Boolean(beforeUnlock?.run), '确认框出现时结果仍在')
  await page.locator('.bio-unlock-cancel').click()
  await wait(400)
  expect(await backendLocked(BASE) === true, '取消解锁 → 保持锁定')
  expect(Boolean((await stateDocument(BASE))?.run), '取消解锁 → 结果没有被删')

  /* ── ⑥ 点求解状态 → 结果 / 校验问题 ── */
  //
  // P93 的既有语义：本次会话里求解过的状态，点状态项先重开**本次求解日志**
  // （日志里有「查看结果 / 查看问题」两个真实入口）；没有日志缓存时
  // （例如刷新后由快照校准出来的 done）才直接打开结果/问题。所以验收按
  // "点状态项 → 重开日志 → 从日志进入结果" 走，证明入口链路完整。
  note('── ⑥ 点求解状态：重开本次日志 → 打开结果 ──')
  await clickCommand(page, STATUS_COMMAND)
  await page.waitForSelector('.bio-solve-summary.is-ok', { timeout: 15_000 })
  expect(await solveDialogVisible(page) === true, '点求解状态重开本次求解日志')
  expect(
    /求解完成/.test((await page.locator('.bio-solve-summary').textContent()) ?? ''),
    '重开的日志摘要显示「求解完成」',
  )
  await page.locator('[data-solve-action="results"]').click()
  await wait(400)
  const resultsState = await resultSectionState(page)
  expect(resultsState !== null && resultsState.expanded === true, '从日志点「查看结果」展开「结果」分区')
  expect(await page.locator('.bio-results').first().isVisible(), '结果面板可见')
  await page.locator('[data-solve-action="close"]').click({ force: true })
  await page.waitForSelector('.bio-solve-dialog', { state: 'detached', timeout: 15_000 })

  /* ── 有 warning 的求解：状态项显示警告；点状态项 → 校验问题 ── */
  note('── ⑥b 有 warning：状态项显示警告，点击打开校验问题 ──')
  await api(BASE, 'api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  const warnBase = await api(BASE, `api/state?workspace=${WORKSPACE}`)
  await openFixture(BASE, buildBeamFixture(warnBase.body?.projectDocument, { warn: true }))
  const warnPage = await loadPage(context, BASE)
  await clickTab(warnPage, '分析')
  await clickCommand(warnPage, SOLVE_COMMAND)
  await warnPage.waitForSelector('.bio-solve-summary.is-warn', { timeout: 120_000 })
  expect((await solveDialogVisible(warnPage)) === true, '有 warning：对话框保留（不自动关）')
  const warnStatus = await statusItemState(warnPage, STATUS_COMMAND)
  expect(warnStatus !== null && /警告/.test(warnStatus.text), '有 warning：状态项写明警告条数', warnStatus?.text ?? '')
  expect(warnStatus !== null && warnStatus.className.includes('is-warn'), '有 warning：状态项是 warn 色')
  expect((await activeTab(warnPage)) !== 'result', '有 warning：不自动切结果页')
  // 关掉日志：状态项仍是唯一常驻入口；再点它应能回到本次日志并进入校验问题。
  await warnPage.locator('[data-solve-action="close"]').click({ force: true })
  await warnPage.waitForSelector('.bio-solve-dialog', { state: 'detached', timeout: 15_000 })
  await clickCommand(warnPage, STATUS_COMMAND)
  await warnPage.waitForSelector('.bio-solve-summary.is-warn', { timeout: 15_000 })
  await warnPage.locator('[data-solve-action="issues"]').click()
  await waitUntil(
    async () =>
      (await warnPage.evaluate(
        () => document.querySelector('.bio-bottom-tables')?.dataset?.tab ?? '',
      )) === 'issues',
    '点击状态项后进入底栏「校验问题」',
    10_000,
  )
  expect(true, '有 warning：点求解状态（经日志「查看问题」）打开校验问题')
  await warnPage.locator('[data-solve-action="close"]').click({ force: true }).catch(() => {})
  await warnPage.close()

  /* ── ⑤b 求解失败：状态项显示失败（坏内核服务）── */
  note('── ⑤b 求解失败：状态项显示「求解失败」──')
  badProc = startServer({
    port: BAD_PORT,
    dataDir: BAD_DATA_DIR,
    workspaceDir: `${WORKSPACE_DIR}-bad`,
    femrsModule: '/nonexistent/femrs-p140.js',
  })
  await waitUntil(
    async () => (await api(BAD_BASE, `api/state?workspace=${WORKSPACE}`)).status === 200,
    '坏内核服务就绪',
    60_000,
  )
  const badBaseState = await api(BAD_BASE, `api/state?workspace=${WORKSPACE}`)
  await openFixture(BAD_BASE, buildBeamFixture(badBaseState.body?.projectDocument))
  const badPage = await loadPage(context, BAD_BASE)
  await clickTab(badPage, '分析')
  await clickCommand(badPage, SOLVE_COMMAND)
  await badPage.waitForSelector('.bio-solve-summary.is-error', { timeout: 120_000 })
  const failedStatus = await statusItemState(badPage, STATUS_COMMAND)
  expect(failedStatus !== null && /求解失败/.test(failedStatus.text), '失败后状态项显示「求解失败」', failedStatus?.text ?? '')
  expect(failedStatus !== null && failedStatus.className.includes('is-error'), '失败后状态项是 error 色')
  expect(await solveDialogVisible(badPage) === true, '失败后对话框保留（显示错误原文）')
  const failedSummary = await badPage.locator('.bio-solve-summary').textContent()
  expect(/wasm|内核|kernel|模块/i.test(failedSummary ?? ''), '失败摘要说明缺内核（可操作）', (failedSummary ?? '').slice(0, 120))
  await shot(badPage, 'p140-04-solve-failed.png')
  await badPage.close()
} finally {
  if (browser !== null) await browser.close()
  await stopServer(goodProc)
  await stopServer(badProc)
}

/* ───────────────────────────── 汇总 ───────────────────────────── */

const consoleOk = allConsoleErrors.length === 0
const pageOk = allPageErrors.length === 0
expect(consoleOk, '控制台 0 条 error', allConsoleErrors.join(' | '))
expect(pageOk, '页面 0 条未捕获异常', allPageErrors.join(' | '))

const failed = checks.filter((check) => check.pass !== true)
note('\n── 服务端日志（尾部 20 行）──')
for (const line of serverLines.slice(-20)) note(`  ${line}`)
const passCount = checks.filter((check) => check.pass === true).length
note(`\n检查项 ${checks.length}：PASS ${passCount}，FAIL ${checks.length - passCount}`)
note('截图：p140-01-analysis-order.png / p140-02-locked.png / p140-03-solved.png / p140-04-solve-failed.png')
if (failed.length > 0) {
  note('失败项：')
  for (const check of failed) note(`  FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
}
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
process.exitCode = failed.length === 0 ? 0 : 1
