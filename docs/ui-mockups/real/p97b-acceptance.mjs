/**
 * P97B 真机验收：时程函数（SAP2000 风格）+ 时程工况「样式 + 函数」。
 *
 * 用法（仓库根目录；5149 是本任务端口（5150 若被并行任务占用，用 5149），5151–5186 是并行任务）：
 *
 *   node docs/ui-mockups/real/p97b-acceptance.mjs
 *
 * 脚本自起一个演示服务（隔离数据目录 / 工作区、真实 femrs 内核），然后：
 *  1. 定义页「时程函数…」→ 新建正弦函数 → 模型树出现；
 *  2. 被时程工况引用后删除函数 → 服务端拒绝、窗口不关闭；
 *  3. 荷载样式（节点荷载）+ 时程工况（样式 + 函数 + 地面加速度函数）→ 求解；
 *  4. 删除新式工况，换同波形的旧内联工况 → 再求解 → peak 相对 1e-9 一致；
 *  5. 打开旧内联工况 → 显示只读提示，不崩。
 *
 * 产物：
 *  - p97b-01-function-dialog.png
 *  - p97b-02-model-tree-function.png
 *  - p97b-03-th-case.png
 *  - p97b-04-results.png
 *  - p97b-05-legacy.png（补充：旧逐点定义只读提示）
 *  - p97b-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P97B_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p97b-data'
const WORKSPACE_DIR = '/tmp/p97b-workspace'
const LOG_PATH = resolve(HERE, 'p97b-verify-log.txt')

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

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let server = null
let browser = null
const consoleErrors = []
const failedResponses = []

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  note(`启动演示服务：${BASE}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}`)
  const env = {
    ...process.env,
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
    PORT: String(PORT),
  }
  delete env['DRAFT_MODULE']
  delete env['DRAFT_GEOM_MODULE']
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() === '') continue
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('降级')) {
        note(`SERVER ${line}`)
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
  })
  return { proc, lines }
}

async function stopServer() {
  if (server === null || server.proc.exitCode !== null) return
  server.proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => server.proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) server.proc.kill('SIGKILL')
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    if (server.proc.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${server.proc.exitCode}）：\n${server.lines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务在 ${timeoutMs} ms 内没有就绪`)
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
  return { status: response.status, body, text }
}

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

async function openPage() {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  // 对话框的「删除 / 丢弃修改」用原生 confirm：Playwright 默认自动 dismiss，
  // 会让删除按钮看起来"点了没反应"。这里显式接受。
  page.on('dialog', (dialog) => dialog.accept())
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  return page
}

async function waitUntil(run, label, timeoutMs = 180000, intervalMs = 250) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在切换
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function selectWorkspace(page, id, expectedName) {
  await page.selectOption('.bio-workspace-select', id)
  return waitUntil(async () => {
    const state = await api('api/struct/state')
    if (state.status !== 200) return false
    return state.body?.document?.name === expectedName ? state.body : false
  }, `工作区 ${id}（${expectedName}）打开`)
}

async function clickTab(page, label) {
  await page.locator('.bio-shell-ribbon [role=tab]', { hasText: label }).first().click()
  await page.waitForTimeout(200)
}

async function clickCommand(page, id) {
  const button = page.locator(`[data-command="${id}"]`).first()
  await button.waitFor({ state: 'visible', timeout: 60000 })
  await button.click()
}

async function closeDialogs(page) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const count = await page.locator('.bio-dialog-layer .bio-dialog').count()
    if (count === 0) return
    await page.locator('.bio-dialog-close').last().click().catch(async () => {
      await page.keyboard.press('Escape')
    })
    await page.waitForTimeout(250)
  }
}

async function shot(page, name, options = {}) {
  const path = resolve(HERE, name)
  await page.waitForTimeout(300)
  if (options.locator !== undefined) await page.locator(options.locator).screenshot({ path })
  else await page.screenshot({ path })
  note(`截图 ${name}`)
}

async function solve(page, expectedCaseName) {
  await clickTab(page, '分析')
  const buttonState = await page.locator('[data-command="struct.analysis.solve"]').first().evaluate((element) => ({
    disabled: element.disabled === true,
    text: element.textContent,
  })).catch(() => null)
  note(`求解按钮：${JSON.stringify(buttonState)}`)
  await clickCommand(page, 'struct.analysis.solve')
  await page.waitForTimeout(1500)
  const dialogsAfterClick = await page.locator('.bio-dialog').allInnerTexts().catch(() => [])
  note(`点求解后的窗口：${dialogsAfterClick.map((text) => text.replace(/\s+/g, ' ').slice(0, 300)).join(' | ') || '（无）'}`)
  const started = Date.now()
  let lastLogAt = 0
  for (;;) {
    await wait(300)
    const state = await api('api/struct/state')
    if (Date.now() - started < 2000) {
      note(`state 顶层键：${Object.keys(state.body ?? {}).join(', ')}（HTTP ${state.status}）`)
    }
    const histories = state.body?.run?.result?.timeHistories
    if (
      histories !== undefined &&
      histories !== null &&
      Object.prototype.hasOwnProperty.call(histories, expectedCaseName)
    ) {
      note(`求解结果工况：${Object.keys(histories).join('、')}`)
      return histories
    }
    const phase = state.body?.run?.result?.statuses ?? undefined
    if (state.body?.resultError !== undefined && state.body?.resultError !== null && state.body?.run == null) {
      const dialogs = await page.locator('.bio-dialog').allInnerTexts().catch(() => [])
      note(`求解失败：resultError=${JSON.stringify(state.body?.resultError)}`)
      note(`求解窗口：${dialogs.join(' | ').slice(0, 800)}`)
      note(`服务端最后输出：\n${server.lines.slice(-20).join('\n')}`)
      throw new Error('时程求解失败（analysisStatus.phase = failed）')
    }
    if (Date.now() - started > 120000) {
      note(`求解超时：analysisStatus=${JSON.stringify(state.body?.analysisStatus)}`)
      note(`状态/结果：${JSON.stringify({ run: state.body?.run?.result?.statuses, problems: state.body?.run?.result?.problems }).slice(0, 800)}`)
      note(`服务端最后输出：\n${server.lines.slice(-20).join('\n')}`)
      throw new Error('时程求解超时')
    }
    if (Date.now() - lastLogAt > 20000) {
      lastLogAt = Date.now()
      note(`…等待求解：run=${state.body?.run === undefined ? 'none' : 'present'}，statuses=${JSON.stringify(phase)}`)
    }
  }
}

function peakOf(histories, caseName) {
  const entry = histories?.[caseName]
  // 序列化峰值是 `{ displacements: number[] }`（不是逐 dof 的 {value,time} 表）。
  return Array.isArray(entry?.peak?.displacements) ? entry.peak.displacements : undefined
}

function assertPeaksClose(oldPeak, newPeak, label) {
  if (!Array.isArray(oldPeak) || !Array.isArray(newPeak) || oldPeak.length !== newPeak.length) {
    return `${label}：peak 缺失或长度不同（旧 ${oldPeak?.length} / 新 ${newPeak?.length}）`
  }
  for (let index = 0; index < oldPeak.length; index += 1) {
    const a = oldPeak[index] ?? 0
    const b = newPeak[index] ?? 0
    const scale = Math.max(Math.abs(a), Math.abs(b), 1e-12)
    if (Math.abs(a - b) / scale >= 1e-9) {
      return `${label}：dof ${index} 不一致（旧 ${a} / 新 ${b}）`
    }
  }
  return ''
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  server = startServer()
  await waitForServer()

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const page = await openPage()

  const state0 = await selectWorkspace(page, 'portal-frame', '门式刚架')
  expect(state0.document?.name === '门式刚架', '工作区 portal-frame 已打开')
  await page.waitForSelector('.bio-model-tree', { timeout: 60000 })

  /* ── 1. 定义页 → 时程函数… → 新建正弦 ─────────────────────── */

  await clickTab(page, '定义')
  await clickCommand(page, 'struct.define.time-function')
  const functionDialog = '.bio-dialog[data-dialog-id="struct-workbench.definitions.time-function"]'
  await page.waitForSelector(functionDialog, { timeout: 60000 })
  await page.locator('.tf-name').fill('正弦 1Hz')
  await page.locator('.tf-a').fill('1')
  await page.locator('.tf-b').fill('1')
  await page.locator('.tf-c').fill('0')
  await page.locator('.defs-apply').click()
  await waitUntil(
    () => page.locator('.tf-list-item', { hasText: '正弦 1Hz' }).count(),
    '时程函数出现在列表',
  )
  await shot(page, 'p97b-01-function-dialog.png', { locator: functionDialog })
  await page.locator('.defs-cancel').click()
  await page.waitForSelector(functionDialog, { state: 'detached', timeout: 30000 })

  const treeText = await page.locator('.bio-model-tree').innerText()
  expect(treeText.includes('时程函数'), '模型树出现「时程函数」组')
  expect(treeText.includes('正弦 1Hz'), '模型树显示函数名')
  await shot(page, 'p97b-02-model-tree-function.png', { locator: '.bio-model-tree' })

  /* ── 2. 节点荷载样式（API，UI 已有独立对话框；本任务只验时程链路）── */

  const pattern = await api('api/struct/patterns', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      pattern: {
        name: '柱顶节点',
        kind: 'seismic',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: 1000 } }],
      },
    }),
  })
  expect(pattern.status === 200, 'POST /api/struct/patterns 建节点样式', `HTTP ${pattern.status} ${pattern.text.slice(0, 120)}`)
  await wait(500)

  /* ── 3. 时程工况：样式 + 函数 + 地面加速度函数 ─────────────── */

  await clickTab(page, '定义')
  await clickCommand(page, 'struct.define.case')
  const caseDialog = '.bio-dialog[data-dialog-id="struct-workbench.case"]'
  await page.waitForSelector(caseDialog, { timeout: 60000 })
  await page.locator('.case-name').fill('时程-P97B')
  await page.locator('.case-type').selectOption('time-history')
  await page.waitForSelector('.case-th-add', { timeout: 30000 })
  await page.locator('.case-th-add').click()
  await page.locator('.case-th-pattern-0').selectOption('柱顶节点')
  await page.locator('.case-th-function-0').selectOption('正弦 1Hz')
  await page.locator('.case-th-scale-0').fill('1')
  await page.locator('.case-gm-function-enabled').check()
  await page.waitForSelector('.case-gm-function-dof', { timeout: 30000 })
  await page.locator('.case-gm-function-dof').selectOption('UZ')
  await page.locator('.case-gm-function-function').selectOption('正弦 1Hz')
  await page.locator('.case-gm-function-scale').fill('0.5')
  await shot(page, 'p97b-03-th-case.png', { locator: caseDialog })
  expect(
    (await page.locator(caseDialog).innerText()).includes('时程荷载（荷载样式 + 时程函数）'),
    '时程工况对话框是新式「样式 + 函数」输入',
  )
  await page.locator('.case-ok').click()
  await page.waitForSelector(caseDialog, { state: 'detached', timeout: 30000 })

  const created = await api('api/struct/state')
  const createdCase = (created.body?.document?.loadCases ?? []).find((item) => item.name === '时程-P97B')
  expect(createdCase?.spec?.timeHistoryLoads?.[0]?.pattern === '柱顶节点', '工况保存为 timeHistoryLoads（样式名）')
  expect(createdCase?.spec?.groundMotionFunction?.dof === 'UZ', '工况保存为 groundMotionFunction（UZ）')

  /* ── 4. 删除保护：函数被工况引用 → 拒绝 ─────────────────────── */

  await clickTab(page, '定义')
  await clickCommand(page, 'struct.define.time-function')
  await page.waitForSelector(functionDialog, { timeout: 60000 })
  await page.locator('.defs-delete').click()
  await waitUntil(
    async () => (await page.locator('.defs-footer-error').innerText()).includes('引用'),
    '删除被引用函数被拒绝',
  )
  const deleteError = await page.locator('.defs-footer-error').innerText()
  expect(deleteError.includes('仍被') || deleteError.includes('引用'), '函数删除保护给出引用原因', deleteError.slice(0, 160))
  expect((await page.locator(functionDialog).count()) === 1, '删除失败窗口不关闭')
  await page.locator('.defs-cancel').click()
  await page.waitForSelector(functionDialog, { state: 'detached', timeout: 30000 })

  /* ── 5. 求解（真机 femrs）→ 结果截图 + 记录新式峰值 ─────────── */

  const newHistories = await solve(page, '时程-P97B')
  const newPeak = peakOf(newHistories, '时程-P97B')
  expect(Array.isArray(newPeak), '真机返回时程结果（peak.displacements）')
  expect(
    (newPeak ?? []).some((value) => Math.abs(value) > 1e-12),
    '时程响应非零（不是自由振动全零）',
    `peak=${JSON.stringify(newPeak).slice(0, 200)}`,
  )
  // 求解窗口是模态：先关掉，再选中时程工况让右侧结果面板切到这条响应。
  await closeDialogs(page)
  const resultNode = page.locator('.bio-case-node', { hasText: '时程-P97B' }).first()
  if ((await resultNode.count()) > 0) {
    await resultNode.click().catch(() => {})
    await page.waitForTimeout(1200)
    await closeDialogs(page)
  }
  await shot(page, 'p97b-04-results.png')

  /* ── 6. 旧内联同波形 → 再求解 → 数值对拍 ───────────────────── */

  const removed = await api('api/struct/load-cases', {
    method: 'POST',
    body: JSON.stringify({ action: 'remove', caseName: '时程-P97B' }),
  })
  expect(removed.status === 200, '删除新式工况（为旧内联对拍腾出唯一时程工况）', `HTTP ${removed.status}`)

  const legacyCase = await api('api/struct/load-cases', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      loadCase: {
        name: '时程-旧内联',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 100,
          loads: [
            { target: { member: 1, end: 'j' }, dof: 2, kind: 'trig', a: 1000, b: 1, c: 0 },
          ],
          groundMotion: { dof: 'UZ', kind: 'trig', a: 0.5, b: 1, c: 0 },
        },
      },
    }),
  })
  expect(legacyCase.status === 200, '创建旧内联时程工况', `HTTP ${legacyCase.status} ${legacyCase.text.slice(0, 160)}`)

  const oldHistories = await solve(page, '时程-旧内联')
  const oldPeak = peakOf(oldHistories, '时程-旧内联')
  const parityError = assertPeaksClose(oldPeak, newPeak, '旧内联 vs 新式峰值')
  expect(parityError === '', '旧内联 vs 新式：peak 相对误差 < 1e-9', parityError)
  await closeDialogs(page)

  /* ── 7. 旧内联工况 → 只读提示，不崩 ───────────────────────── */

  // 求解成功后**客户端自动锁定**（传统结构软件语义，P73）：要改文档先解锁。
  // 解锁会清空结果（有可用结果时弹确认框）；截图与对拍已在此之前完成。
  const toggle = page.locator('[data-command="struct.model.toggle-lock"]').first()
  await clickTab(page, '建模')
  await toggle.click()
  await page.waitForSelector('.bio-unlock-confirm', { timeout: 60000 })
  await page.locator('.bio-unlock-confirm').click()
  await page.waitForSelector('.bio-unlock-confirm', { state: 'detached', timeout: 60000 })
  await wait(500)
  const lockAfter = await api('api/struct/lock')
  note(`解锁后锁状态：${JSON.stringify(lockAfter.body)}`)
  expect(lockAfter.body?.locked === false, '求解后自动锁定，可通过「模型 → 解锁」恢复编辑')

  // 从工况树点节点打开对话框（与"选中工况并把旧定义显示出来"是同一次真实操作）。
  const legacyNode = page.locator('.bio-case-node', { hasText: '时程-旧内联' }).first()
  await legacyNode.waitFor({ state: 'visible', timeout: 60000 })
  await legacyNode.click()
  await page.waitForTimeout(1200)
  note(`点工况节点后的 toast：${(await page.locator('.bio-toast').allInnerTexts()).join(' | ') || '（无）'}`)
  note(`最近 console error：${consoleErrors.slice(-3).join(' | ') || '（无）'}`)
  note(
    `dialog：${JSON.stringify(
      await page.locator('.bio-dialog').evaluateAll((elements) =>
        elements.map((element) => element.dataset['dialogId'] ?? element.className),
      ),
    )}`,
  )
  await page.waitForSelector(caseDialog, { timeout: 60000 })
  const legacyItem = page.locator('.case-list-item', { hasText: '时程-旧内联' }).first()
  await legacyItem.waitFor({ state: 'visible', timeout: 30000 })
  await legacyItem.click()
  await page.waitForSelector('.case-legacy-title', { timeout: 30000 })
  const legacyTitle = await page.locator('.case-legacy-title').innerText()
  expect(legacyTitle.includes('旧版逐点时程输入'), '旧文档打开显示只读提示', legacyTitle)
  expect((await page.locator('.case-th-member-0').count()) === 0, '旧版逐点编辑器不再出现')
  await shot(page, 'p97b-05-legacy.png', { locator: caseDialog })
  await page.locator('.case-cancel').click()
  await page.waitForSelector(caseDialog, { state: 'detached', timeout: 30000 })

  // 删除保护故意返回 400，浏览器会记一条 "Failed to load resource"；它不是脚本错误。
  const unexpectedConsoleErrors = consoleErrors.filter(
    (message) => !message.startsWith('Failed to load resource'),
  )
  expect(
    unexpectedConsoleErrors.length === 0,
    '浏览器控制台无脚本 error（400 删除保护除外）',
    unexpectedConsoleErrors.slice(0, 3).join(' | '),
  )
  // 预期内的 4xx：删除被引用函数 = 400（这条正是被测行为）。
  const unexpectedFailures = failedResponses.filter(
    (entry) =>
      !entry.includes('/api/struct/state') &&
      !entry.includes('/api/struct/definitions/time-function'),
  )
  expect(unexpectedFailures.length === 0, '页面无意外 4xx/5xx', unexpectedFailures.slice(0, 5).join(' | '))

  const failed = checks.filter((item) => !item.pass)
  note(`验收结果：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // ignore
  }
  await stopServer()
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  console.log(`日志：${LOG_PATH}`)
}
