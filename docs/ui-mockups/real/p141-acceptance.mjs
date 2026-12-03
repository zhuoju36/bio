/**
 * P7.15 真机验收：干净求解后自动关闭对话框、切「结果」页、显示变形图。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p141-acceptance.mjs
 *
 * 端口：正常服务 **5195**、坏内核服务 **5196**（`BIO_P141_PORT` /
 * `BIO_P141_BAD_PORT` 可覆盖）。数据目录 `/tmp/p141-data`、`/tmp/p141-bad-data`、
 * 工作区 `/tmp/p141-workspace` 每次运行前清空；不碰仓库里的任何状态。
 *
 * 验收点（对应 p141 ①–④）：
 *
 *  ① 无 warning 的模型求解 → 对话框自动关闭、功能区在「结果」、结果视图为
 *    **变形**（结果视图命令勾选 + HUD 图例 + 无额外右下角 toast）；
 *  ② 有文档 warning 的模型求解 → 对话框保留、不自动切「结果」、不切变形；
 *  ③ 求解失败（坏内核服务）→ 对话框保留并显示错误原文，不切变形；
 *  ④ 逐阶段求解 → 不自动切变形/不自动关（演示宿主没有桥接 `runStaged`，这里
 *    验证的是"点逐阶段不会触发自动收尾"的真实界面路径；`runStaged` 成功的
 *    分支由单测覆盖，见 analysis-commands.test.js 的自动收尾用例）。
 *
 * 截图 p141-01…03；日志 `p141-verify-log.txt`。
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
const PORT = Number(process.env.BIO_P141_PORT ?? 5195)
const BAD_PORT = Number(process.env.BIO_P141_BAD_PORT ?? 5196)
const BASE = `http://127.0.0.1:${PORT}/`
const BAD_BASE = `http://127.0.0.1:${BAD_PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p141-data'
const BAD_DATA_DIR = '/tmp/p141-bad-data'
const WORKSPACE_DIR = '/tmp/p141-workspace'
const WORKSPACE = 'portal-frame'
const STAGED_WORKSPACE = 'two-story-staged'
const LOG_PATH = resolve(HERE, 'p141-verify-log.txt')

const SOLVE_COMMAND = 'struct.analysis.solve'
const STAGED_COMMAND = 'struct.analysis.solve-staged'
const DEFORMATION_COMMAND = 'struct.result.deformation'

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

const structState = async (base) => (await api(base, 'api/struct/state')).body

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

/**
 * 一根 6 m 简支梁 + 均布恒载 + 一个线性静力工况（与 p139/p140 同一份最短路径）。
 *
 * @param {object} base `/api/state` 里的 projectDocument
 * @param {{warn?: boolean}} [options] warn=true 时给梁加 `vertices`，触发
 *   `member-vertices-ignored` warning（不阻止求解）。
 */
function buildBeamFixture(base, options = {}) {
  // 按 v6 形状改夹具，再走产品迁移生成 v7（写接口只收 v7）。
  const documentFixture = v6BaseOf(base)
  const beam =
    documentFixture.members.find((member) => member.id === 2) ?? documentFixture.members[0]
  documentFixture.name = 'P141 自动切结果验收'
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

async function openFixture(base, documentFixture, workspace = WORKSPACE) {
  const opened = await api(base, 'api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: documentFixture, mode: 'editable', workspace }),
  })
  if (opened.status !== 200) throw new Error(`打开夹具失败：HTTP ${opened.status} ${opened.text}`)
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

const shot = (page, name) => page.screenshot({ path: resolve(HERE, name) })

const allConsoleErrors = []
const allPageErrors = []

async function loadPage(context, base, workspace = WORKSPACE) {
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') allConsoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => allPageErrors.push(String(error)))
  await page.goto(`${base}?workspace=${workspace}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { state: 'visible', timeout: 60_000 })
  await page.waitForSelector('.bio-status-item[data-command="struct.analysis.status"]', {
    timeout: 60_000,
  })
  await wait(600)
  return page
}

const solveDialogVisible = (page) =>
  page.evaluate(() => document.querySelector('.bio-solve-dialog') !== null)

const activeTab = (page) =>
  page.evaluate(() => document.querySelector('.bio-shell-ribbon-tab.is-active')?.dataset?.tab ?? '')

/** 结果视图命令的勾选态（`.bio-ribbon-check.is-on`，与功能区画法同源）。 */
const deformationChecked = (page) =>
  page.evaluate(() => {
    const check = document.querySelector(
      '[data-command="struct.result.deformation"] .bio-ribbon-check',
    )
    return check !== null && check.classList.contains('is-on')
  })

const colorbarState = (page) =>
  page.evaluate(() => {
    const bar = document.querySelector('.bio-viewport-colorbar')
    return {
      display: bar === null ? 'none' : getComputedStyle(bar).display,
      text: bar?.textContent ?? '',
    }
  })

const platformToasts = (page) =>
  page.locator('.bio-toast').evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ''))

async function clickTab(page, label) {
  await page.locator('.bio-shell-ribbon-tab', { hasText: label }).first().click()
  await wait(200)
}

async function clickCommand(page, id) {
  await page.locator(`[data-command="${id}"]`).first().click({ force: true })
  await wait(150)
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let goodProc = null
let badProc = null

try {
  for (const dir of [DATA_DIR, BAD_DATA_DIR, `${WORKSPACE_DIR}-staged`]) {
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

  const baseState = await api(BASE, `api/state?workspace=${WORKSPACE}`)
  await openFixture(BASE, buildBeamFixture(baseState.body?.projectDocument))
  expect((await structState(BASE))?.document?.members?.length === 1, '打开 P141 验收夹具（单梁 + 恒载）')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })

  /* ── ① 干净求解：自动关对话框、切结果页、显示变形 ── */
  note('── ① 无 warning 求解：自动关闭 + 切「结果」+ 变形视图 ──')
  const page = await loadPage(context, BASE)
  await clickTab(page, '分析')
  await clickCommand(page, SOLVE_COMMAND)
  await waitUntil(async () => (await solveDialogVisible(page)) === false, '求解对话框自动关闭', 120_000)
  await waitUntil(async () => (await activeTab(page)) === 'result', '功能区自动切到「结果」页', 30_000)
  await waitUntil(async () => (await deformationChecked(page)) === true, '结果视图命令勾选「变形」', 30_000)
  const bar = await colorbarState(page)
  expect(bar.display === 'block' && /位移/.test(bar.text), '画布色标显示变形位移色阶（P160 后无 HUD）', JSON.stringify(bar).slice(0, 160))
  expect(Boolean((await structState(BASE))?.run), '服务端已登记本次结果')
  expect(
    (await platformToasts(page)).filter((text) => /求解完成/.test(text)).length === 0,
    '不额外弹「求解完成」右下角 toast（P7.15：状态栏已显示结果）',
  )
  await shot(page, 'p141-01-auto-result.png')

  /* ── ② 有文档 warning：保持现状 ── */
  note('── ② 有文档 warning 求解：对话框保留、不切变形 ──')
  await page.close()
  await api(BASE, 'api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  const warnBase = await api(BASE, `api/state?workspace=${WORKSPACE}`)
  await openFixture(BASE, buildBeamFixture(warnBase.body?.projectDocument, { warn: true }))
  const warnPage = await loadPage(context, BASE)
  await clickTab(warnPage, '分析')
  await clickCommand(warnPage, SOLVE_COMMAND)
  await warnPage.waitForSelector('.bio-solve-summary.is-warn', { timeout: 120_000 })
  expect((await solveDialogVisible(warnPage)) === true, '有 warning：求解对话框保留')
  expect((await activeTab(warnPage)) !== 'result', '有 warning：不自动切「结果」页')
  expect((await deformationChecked(warnPage)) === false, '有 warning：不自动切变形视图')
  expect((await colorbarState(warnPage)).display !== 'block', '有 warning：画布不显示变形色标')
  expect(
    /警告/.test((await warnPage.locator('.bio-solve-summary').textContent()) ?? ''),
    '有 warning：对话框摘要写明警告',
  )
  await shot(warnPage, 'p141-02-warning-keep.png')
  await warnPage.locator('[data-solve-action="close"]').click({ force: true }).catch(() => {})
  await warnPage.close()

  /* ── ③ 求解失败：保留对话框并显示错误 ── */
  note('── ③ 求解失败：对话框保留并显示错误原文 ──')
  badProc = startServer({
    port: BAD_PORT,
    dataDir: BAD_DATA_DIR,
    workspaceDir: `${WORKSPACE_DIR}-bad`,
    femrsModule: '/nonexistent/femrs-p141.js',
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
  expect((await solveDialogVisible(badPage)) === true, '失败：求解对话框保留并显示错误')
  expect((await activeTab(badPage)) !== 'result', '失败：不自动切「结果」页')
  expect((await deformationChecked(badPage)) === false, '失败：不自动切变形视图')
  expect(
    /wasm|内核|kernel|模块/i.test((await badPage.locator('.bio-solve-summary').textContent()) ?? ''),
    '失败：摘要说明缺内核（可操作）',
  )
  await shot(badPage, 'p141-03-solve-failed.png')
  await badPage.close()

  /* ── ④ 逐阶段求解：不自动切变形 ── */
  note('── ④ 逐阶段求解：不自动关、不自动切变形 ──')
  // 演示宿主没有桥接 `runStaged`（server.ts 没有 staged 路由），所以这里走
  // 真实界面路径：点「逐阶段」→ 明说缺入口、不发请求、不自动收尾。
  // `runStaged` 成功时同样不自动切变形，由 analysis-commands.test.js 覆盖。
  await api(BASE, 'api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  const stagedState = await api(BASE, `api/state?workspace=${STAGED_WORKSPACE}`)
  const stagedDocument = stagedState.body?.projectDocument
  if (stagedDocument === undefined || stagedDocument === null) {
    throw new Error('演示夹具里没有 two-story-staged，无法验证逐阶段边界')
  }
  await openFixture(BASE, stagedDocument, STAGED_WORKSPACE)
  const stagedPage = await loadPage(context, BASE, STAGED_WORKSPACE)
  await clickTab(stagedPage, '分析')
  await clickCommand(stagedPage, STAGED_COMMAND)
  await wait(1200)
  expect((await solveDialogVisible(stagedPage)) === false, '逐阶段：不弹出/不自动关闭求解对话框')
  expect((await activeTab(stagedPage)) !== 'result', '逐阶段：不自动切「结果」页')
  expect((await deformationChecked(stagedPage)) === false, '逐阶段：不自动切变形视图')
  const stagedToasts = await stagedPage.locator('.bio-toast').evaluateAll((nodes) =>
    nodes.map((node) => node.textContent ?? ''),
  )
  expect(
    stagedToasts.some((text) => /逐阶段/.test(text)),
    '逐阶段：明说宿主缺 runStaged 入口（不静默假装算了）',
    stagedToasts.join(' | ').slice(0, 160),
  )
  await stagedPage.close()
} finally {
  if (browser !== null) await browser.close()
  await stopServer(goodProc)
  await stopServer(badProc)
}

/* ───────────────────────────── 汇总 ───────────────────────────── */

expect(allConsoleErrors.length === 0, '控制台 0 条 error', allConsoleErrors.join(' | '))
expect(allPageErrors.length === 0, '页面 0 条未捕获异常', allPageErrors.join(' | '))

const failed = checks.filter((check) => check.pass !== true)
note('\n── 服务端日志（尾部 20 行）──')
for (const line of serverLines.slice(-20)) note(`  ${line}`)
const passCount = checks.filter((check) => check.pass === true).length
note(`\n检查项 ${checks.length}：PASS ${passCount}，FAIL ${checks.length - passCount}`)
note('截图：p141-01-auto-result.png / p141-02-warning-keep.png / p141-03-solve-failed.png')
if (failed.length > 0) {
  note('失败项：')
  for (const check of failed) note(`  FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
}
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
process.exitCode = failed.length === 0 ? 0 : 1
