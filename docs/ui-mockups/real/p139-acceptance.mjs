/**
 * P7.13 真机验收：**所有"不需要下一步操作"的提示统一走三维视图顶部居中 toast**
 * （`.bio-vtoast`）。
 *
 * 用法（仓库根目录；端口 **5192**，错开 p135 的 5188 / p136 的 5189）：
 *
 *   node docs/ui-mockups/real/p139-acceptance.mjs
 *
 * 脚本自起隔离服务（`/tmp/p139-toast-*`、`BIO_PROFILE=struct`），在真 Chromium 里
 * 逐项验证：
 *
 *  ① 手动锁定 → 画布顶部 `.bio-vtoast` 出现「模型已锁定」，右下角无 `.bio-toast`；
 *  ② 解锁 → 顶部回执「已解锁模型」；
 *  ③ 求解成功 → 自动锁 → 顶部回执（不是右下角提示）；
 *  ④ 切换显示支座 / 荷载 / 标签 → 顶部回执「已显示 / 已隐藏 …」；
 *  ⑤ 显示模式 / 缩放 / 工作平面 → 顶部回执（不再占用带「取消 Esc」的提示条）；
 *  ⑥ 点画命令（建构件）→ 底部 `.bio-vhint` 提示条仍出现，且**不**出现 toast
 *     （证明"有下一步"和"只是回执"的边界没被统一成一条通道）；
 *  ⑦ toast 自动消失（P160：3.6s 保持 + 0.25s 淡出），不阻断后续操作。
 *
 * 截图 p139-01…04；日志 `p139-verify-log.txt`。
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
const PORT = Number(process.env.BIO_P139_PORT ?? 5192)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p139-toast-data'
const WORKSPACE_DIR = '/tmp/p139-toast-workspace'
const LOG_PATH = resolve(HERE, 'p139-verify-log.txt')
const WORKSPACE = 'portal-frame'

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

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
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

function startServer() {
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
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
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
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

const stateDocument = async () => (await api('api/struct/state')).body

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

/**
 * 一根 6 m 简支梁 + 均布恒载 + 一个线性静力工况。
 *
 * 选最短路径：p139 验的是**提示通道**，不是求解能力；单梁求解快，自动锁在
 * 一次 SSE 往返内到达，不会因为 30 s 求解让 toast 断言因超时假红。
 */
function buildBeamFixture(base) {
  // 按 v6 形状改夹具，再走产品迁移生成 v7（写接口只收 v7）。
  const documentFixture = v6BaseOf(base)
  const beam = documentFixture.members.find((member) => member.id === 2) ?? documentFixture.members[0]
  documentFixture.name = 'P139 顶部 toast 验收'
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
  return v7FromV6(documentFixture)
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

const commandButton = (page, id) => page.locator(`[data-command="${id}"]`)

async function clickTab(page, label) {
  // P349：页签从 role=tab 改成 `.bio-shell-ribbon-tab`；「建模 / 定义」并入「编辑」。
  const normalized = label === '建模' || label === '定义' ? '编辑' : label
  await page.locator('.bio-shell-ribbon-tab', { hasText: normalized }).first().click()
  await page.waitForTimeout(200)
}

async function clickCommand(page, id) {
  await commandButton(page, id).first().click({ force: true })
  await page.waitForTimeout(80)
}

/** 当前顶部 toast（`display:none` / opacity 0 时视为不可见）。 */
const toastState = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.bio-vtoast')
    if (el === null) return { visible: false, text: '' }
    const style = getComputedStyle(el)
    return {
      visible: style.display !== 'none' && Number(style.opacity) > 0,
      text: (el.textContent ?? '').trim(),
    }
  })

/**
 * 等顶部 toast 出现且包含 needle。
 *
 * hold 只有 1.2s：在 Node 侧按 25ms 轮询（不用 `waitForFunction` + `new Function`，
 * 演示页 CSP 可能禁掉 eval）。超时抛错 → 外层记为一条失败检查。
 */
async function waitToast(page, needle, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const state = await toastState(page)
    if (state.visible && state.text.includes(needle)) return state.text
    await wait(25)
  }
  const last = await toastState(page)
  throw new Error(`等待顶部 toast 超时（${timeoutMs} ms，期望含「${needle}」，当前「${last.text}」）`)
}

/** 等 toast 完全消失（display:none）。 */
async function waitToastGone(page, timeoutMs = 6000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if ((await toastState(page)).visible !== true) return
    await wait(25)
  }
  throw new Error(`等待顶部 toast 消失超时（${timeoutMs} ms）`)
}

/** 右下角平台通知（`.bio-toast`）的文本；离开动画中的也算。 */
const platformToasts = (page) =>
  page.locator('.bio-toast').evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ''))

/** 顶部 32px 提示条是否可见（点画「下一步」之外的命令不该再占用它）。 */
const promptBarVisible = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.bio-vprompt')
    return el !== null && getComputedStyle(el).display !== 'none'
  })

/** 底部建模提示条（点画的下一步 / 长度 / 取消）。 */
const drawHintState = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.bio-vhint')
    if (el === null) return { visible: false, text: '' }
    const style = getComputedStyle(el)
    return {
      visible: style.display !== 'none',
      text: (el.textContent ?? '').trim(),
    }
  })

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let serverProc = null
let exitCode = 0
const pageErrors = []
const consoleErrors = []

try {
  for (const dir of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }
  serverProc = startServer()

  await waitUntil(async () => {
    const status = await api(`api/state?workspace=${WORKSPACE}`)
    return status.status === 200 && status.body?.projectDocument !== undefined
  }, '演示服务就绪', 60000)
  note('演示服务已启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  let lastNavigation = Date.now()
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) lastNavigation = Date.now()
  })
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('.bio-shell-ribbon', { state: 'visible', timeout: 60000 })
  await waitUntil(async () => Date.now() - lastNavigation > 1200, '页面稳定（无延迟刷新）', 30000)

  /* ── 夹具 ── */
  const fixtureState = await api(`api/state?workspace=${WORKSPACE}`)
  const fixture = buildBeamFixture(fixtureState.body?.projectDocument)
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: fixture, mode: 'editable', workspace: WORKSPACE }),
  })
  expect(opened.status === 200 && opened.body?.ok !== false, '打开 P139 验收夹具（单梁 + 恒载）')
  await waitUntil(async () => {
    const state = await stateDocument()
    return Array.isArray(state?.document?.members) && state.document.members.length === 1
  }, '画布已加载单梁夹具')
  await page.waitForTimeout(500)
  expect((await page.locator('.bio-vtoast').count()) === 1, '顶部 toast 容器 `.bio-vtoast` 存在')
  expect((await promptBarVisible(page)) === false, '初始顶部提示条是收起的（idle 不占版面）')

  const initialState = await stateDocument()
  expect(initialState?.locked !== true, '初始为未锁定（锁是会话级状态，不随页面自带）', String(initialState?.locked))
  expect((await platformToasts(page)).length === 0, '初始没有右下角通知')

  /* ── ① 手动锁定 → 顶部 toast ── */
  note('── ① 手动锁定 → 顶部 toast ──')
  // P7.14 起锁入口搬到状态栏（功能区不再有 struct.model.toggle-lock 按钮）。
  await waitUntil(
    async () =>
      !((await page.locator('.bio-vtoast').first().textContent().catch(() => '')) ?? '').includes(
        '正在加载模型',
      ),
    '视口加载完成',
    15000,
  )
  await page.locator('[data-command="struct.model.toggle-lock"]').first().click()
  const lockToast = await waitToast(page, '模型已锁定')
  expect(lockToast.includes('模型已锁定'), '锁定回执出现在画布顶部 `.bio-vtoast`', lockToast)
  expect(/查看|编辑入口/.test(lockToast), '回执说明锁影响什么（不只是"已锁定"）', lockToast)
  await shot(page, 'p139-01-manual-lock.png')
  expect((await platformToasts(page)).length === 0, '锁定不再同时弹右下角 `.bio-toast`')
  expect((await promptBarVisible(page)) === false, '锁定回执不占用 32px 提示条（不带取消）')
  expect((await stateDocument())?.locked === true, '服务端锁真的写上了（不是只改本地）')
  await waitToastGone(page)
  // 隐藏后 `textContent` 仍留着上一句（下次 show 会替换），"消失"的判据是
  // `display:none` / opacity 0，不是文本被清空。
  expect((await toastState(page)).visible === false, 'toast 自动消失，不阻断交互')

  /* ── ② 解锁 → 顶部 toast ── */
  note('── ② 解锁 → 顶部 toast ──')
  await clickCommand(page, 'struct.model.toggle-lock')
  const unlockToast = await waitToast(page, '已解锁')
  expect(unlockToast.includes('已解锁模型'), '解锁回执出现在画布顶部 `.bio-vtoast`', unlockToast)
  expect((await platformToasts(page)).length === 0, '解锁不再同时弹右下角 `.bio-toast`')
  expect((await stateDocument())?.locked === false, '服务端解锁生效（无结果时不弹删结果确认框）')
  await waitToastGone(page)

  /* ── ④ 显示开关 → 顶部 toast ── */
  note('── ④ 显示开关 → 顶部 toast ──')
  await clickTab(page, '视图')
  const toggleCases = [
    ['struct.view.supports', '已显示支座', 'showSupports'],
    ['struct.view.supports', '已隐藏支座', 'showSupports'],
    ['struct.view.loads', '已显示荷载', 'showLoads'],
    ['struct.view.labels', '已显示标签', 'showLabels'],
    ['struct.view.grid', '已隐藏网格', 'showGrid'],
  ]
  for (const [commandId, expected] of toggleCases) {
    await clickCommand(page, commandId)
    const text = await waitToast(page, expected)
    expect(text.includes(expected), `显示开关「${commandId}」回执：${expected}`, text)
    expect((await platformToasts(page)).length === 0, `「${commandId}」不弹右下角通知`)
    // 同一动作只出现一条提示：可见 toast 就等于刚回执的那条。
    expect(text === expected, `「${commandId}」只有一条提示（不叠加/不重复）`, text)
    if (commandId === 'struct.view.supports' && expected === '已显示支座') {
      await shot(page, 'p139-02-display-toggle.png')
    }
    await waitToastGone(page)
  }
  // 再把荷载/标签关掉，避免影响后续截图与操作。
  await clickCommand(page, 'struct.view.loads')
  await waitToast(page, '已隐藏荷载')
  await waitToastGone(page)
  await clickCommand(page, 'struct.view.labels')
  await waitToast(page, '已隐藏标签')
  await waitToastGone(page)

  /* ── ⑤ 视图页命令 → 顶部 toast（不是提示条） ── */
  note('── ⑤ 视图页命令 → 顶部 toast ──')
  await clickCommand(page, 'struct.view.display-mode')
  const modeToast = await waitToast(page, '已切换到')
  expect(/已切换到(实体|点线)显示/.test(modeToast), '显示模式回执走顶部 toast', modeToast)
  expect((await promptBarVisible(page)) === false, '显示模式回执不再用带取消的提示条')
  expect((await platformToasts(page)).length === 0, '显示模式回执不弹右下角通知')
  await waitToastGone(page)

  await clickCommand(page, 'struct.view.zoom-fit')
  const zoomToast = await waitToast(page, '已缩放到全部')
  expect(zoomToast.includes('已缩放到全部'), '缩放到全部回执走顶部 toast', zoomToast)
  expect((await promptBarVisible(page)) === false, '缩放回执不再用带取消的提示条')
  await waitToastGone(page)

  await clickCommand(page, 'struct.view.work-plane')
  const planeToast = await waitToast(page, '工作平面：')
  expect(planeToast.startsWith('工作平面：'), '工作平面回执走顶部 toast', planeToast)
  expect((await promptBarVisible(page)) === false, '工作平面回执不再用带取消的提示条')
  await waitToastGone(page)

  /* ── ⑥ 点画命令：仍走提示条，不出现 toast ── */
  note('── ⑥ 点画命令（建构件）→ 提示条，不是 toast ──')
  await clickTab(page, '建模')
  await clickCommand(page, 'struct.model.member')
  const hint = await waitUntil(async () => {
    const state = await drawHintState(page)
    return state.visible && state.text !== '' ? state : undefined
  }, '点画提示条出现', 5000)
  expect(hint.visible, '点画命令出现底部提示条 `.bio-vhint`', hint.text.slice(0, 60))
  expect(/点取构件起点|点取起点|下一步/.test(hint.text), '提示条给出下一步（需要操作）', hint.text.slice(0, 80))
  expect(
    await page.locator('.bio-vhint .bio-vprompt-option').first().isVisible().catch(() => false),
    '提示条带「取消 Esc」出口',
  )
  expect((await toastState(page)).visible === false, '点画命令不出现顶部 toast（边界正确）')
  expect((await promptBarVisible(page)) === false, '点画提示在底部，不占用顶部提示条')
  await shot(page, 'p139-04-draw-prompt.png')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await drawHintState(page)).visible === false, 'Esc 退出点画、提示条收起', 5000)
  expect((await drawHintState(page)).visible === false, 'Esc 后点画提示条收起')

  /* ── ③ 求解成功 → 自动锁 → 顶部 toast ── */
  note('── ③ 求解 → 自动锁 → 顶部 toast ──')
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(
    solved.status === 200,
    '单梁夹具求解成功（自动锁的前置）',
    `${solved.status} ${JSON.stringify(solved.body?.error ?? {}).slice(0, 160)}`,
  )
  const autoLockToast = await waitToast(page, '模型已锁定', 30000)
  expect(autoLockToast.includes('求解完成'), '求解后自动锁回执走画布顶部 `.bio-vtoast`', autoLockToast)
  expect(autoLockToast.includes('解锁'), '回执说明解锁会删除结果（不是只报"已锁定"）', autoLockToast)
  await shot(page, 'p139-03-auto-lock-solve.png')
  expect((await platformToasts(page)).length === 0, '自动锁不再弹右下角 `.bio-toast`')
  expect((await stateDocument())?.locked === true, '自动锁真的写进服务端')
  await waitToastGone(page)
  expect((await toastState(page)).visible === false, '自动锁 toast 自动消失')

  /* ── 收尾 ── */
  expect(pageErrors.length === 0, '页面无未捕获异常', pageErrors.slice(0, 2).join(' | '))
  expect(consoleErrors.length === 0, '控制台 0 条非预期 error', consoleErrors.slice(0, 3).join(' | '))
  const serverErrors = serverLines.filter(
    (line) => /\[stderr\]/.test(line) || /Unhandled|TypeError|ReferenceError/.test(line),
  )
  expect(serverErrors.length === 0, '服务端日志无未处理异常', serverErrors.slice(0, 2).join(' | '))
} catch (error) {
  note(`FAIL 未捕获异常：${error instanceof Error ? error.stack : String(error)}`)
  expect(false, '验收脚本无未捕获异常', error instanceof Error ? error.message : String(error))
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论
  }
  await stopServer(serverProc)
  const failed = checks.filter((check) => !check.pass)
  note(`\nP139 验收：${checks.length - failed.length}/${checks.length} PASS`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    exitCode = 1
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
