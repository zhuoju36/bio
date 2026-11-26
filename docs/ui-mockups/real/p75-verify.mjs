/**
 * P75 真机验收：打开工作区默认只显示原始模型、客户端不自动求解、树与 3D 画布
 * 并行加载。
 *
 * 用法（仓库根目录）：
 *
 *   node docs/ui-mockups/real/p75-verify.mjs
 *
 * 脚本自己起演示服务（端口 5170，隔离数据目录 `/tmp/bio-p75-data`），
 * Playwright Chromium 真机打开两个工作区：
 *
 *  - 门式刚架 `portal-frame`（默认首屏）；
 *  - 大跨度网架 `space-truss`（`?workspace=space-truss`，9800 构件，首屏非默认项）。
 *
 * 断言（与任务验收一一对应）：
 *  1. 打开后 network **没有任何** `POST /api/solve`；`/api/state` 只发 1 次
 *     （宿主读 projectDocument 与视口画几何共用同一个首屏预取）。
 *  2. 默认结果视图 = 原始模型：HUD 只有「原始构架」、色标 `display:none`、
 *     「原始模型」按钮 `aria-pressed=true`、状态栏「尚未求解」。
 *  3. 切「变形」→ 只出现 `暂无结果：请先在「分析」页点求解` 的 toast；
 *     network 无 `/api/solve`，也没有任何新的 `/api/state` / `/api/struct/state`。
 *     切回「原始模型」同样零请求。
 *  4. 去「分析」页点「求解」→ **恰好 1 次** `/api/solve`；完成后状态栏出现
 *     「模型已锁定」；切「变形」能看到变形图（图例含「变形」、色标可见）；
 *     再切其它结果视图不重复求解（`/api/solve` 仍为 1）。
 *
 * 量"树就绪"与"画布可见"（从 `page.goto` 开始计）：
 *  - 树就绪：任一 `[data-group-header]` 组头出现期望构件数（4 / 9800，不绑定分组 key/文案）；
 *  - 画布可见：`.bio-viewport-hud` 含「原始构架」且不含「正在加载模型」；
 *  - 首次交互：画布就绪后用鼠标滚轮缩放一次并等到 rAF×2。
 *
 * 截图：p75-01-open-raw.png、p75-02-no-solve-network.png、
 *       p75-03-need-solve-toast.png、p75-04-solved-locked.png。
 * 日志：p75-verify-log.txt（本脚本写）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadavg } from 'node:os'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P75_PORT ?? 5170)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'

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
const diagnostic = (label, detail) => note(`MEASURE ${label}：${detail}`)
const now = () => Date.now()
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: { ...process.env, PORT: String(PORT), BIO_DATA_DIR: '/tmp/bio-p75-data', BIO_WORKSPACE_DIR: REPO },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('/api/state 构建')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = now()
  while (now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

await waitForServer(120_000)
note(`演示服务已启动：${BASE}（隔离数据目录 /tmp/bio-p75-data）`)
note(`loadavg（开始）：${loadavg().map((value) => value.toFixed(2)).join(' ')}`)

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })

/* ───────────────────────────── 工具 ───────────────────────────── */

/** 关注的首屏 / 结果端点（后台 AI 状态轮询不算）。 */
const TRACKED = ['/api/state', '/api/struct/state', '/api/struct/open', '/api/solve']
const tracked = (url) => TRACKED.some((path) => url.includes(path))

function attachRecorder(page) {
  const entries = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || !tracked(url)) return
    entries.push({ phase: 'request', url: url.replace(BASE, '/'), method: request.method(), t: now() })
  })
  page.on('response', (response) => {
    const url = response.url()
    if (!url.startsWith(BASE) || !tracked(url)) return
    entries.push({ phase: 'response', url: url.replace(BASE, '/'), status: response.status(), t: now() })
  })
  return entries
}

const solveRequests = (entries) => entries.filter((item) => item.phase === 'request' && item.url === '/api/solve')
const relevantRequests = (entries) => entries.filter((item) => item.phase === 'request')

const raf2 = (page) =>
  page.evaluate(
    () =>
      new Promise((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
      }),
  )

async function readUi(page) {
  return page.evaluate(() => {
    const hud = document.querySelector('.bio-viewport-hud')
    const colorbar = document.querySelector('.bio-viewport-colorbar')
    const toast = document.querySelector('.bio-vtoast')
    const status = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
    const none = document.querySelector('button[data-command="struct.result.none"]')
    const deformation = document.querySelector('button[data-command="struct.result.deformation"]')
    return {
      hud: hud?.textContent ?? null,
      colorbarDisplay: colorbar?.style.display ?? null,
      colorbarText: colorbar?.innerText?.trim() ?? null,
      toastText: toast?.textContent ?? '',
      toastOpacity: toast?.style.opacity ?? null,
      status: status?.textContent?.trim() ?? null,
      nonePressed: none?.getAttribute('aria-pressed') ?? null,
      deformationPressed: deformation?.getAttribute('aria-pressed') ?? null,
    }
  })
}

async function clickCommand(page, id) {
  return page.evaluate((commandId) => {
    const button = document.querySelector(`button[data-command="${commandId}"]`)
    if (button === null) throw new Error(`找不到命令按钮 ${commandId}`)
    button.click()
  }, id)
}

async function clickTab(page, tab) {
  await page.evaluate((tabId) => {
    const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
    if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
    button.click()
  }, tab)
}

async function waitForCanvas(page, timeout = 240_000) {
  await page.waitForFunction(
    () => {
      const hud = document.querySelector('.bio-viewport-hud')
      return hud !== null && hud.textContent.includes('原始构架') && !hud.textContent.includes('正在加载模型')
    },
    null,
    { timeout, polling: 100 },
  )
}

async function waitForTree(page, count, timeout = 240_000) {
  await page.waitForFunction(
    (expected) => {
      // 不绑定分组 key / 文案：P2 会把 members→frames、slabs→surfaces。
      // 组头的计数徽标仍是最可靠的“树已就绪”信号。
      const header = [...document.querySelectorAll('.bio-tree-group-header')].find((row) =>
        (row.textContent ?? '').includes(String(expected)),
      )
      return header !== undefined
    },
    count,
    { timeout, polling: 100 },
  )
}

/** 打开一个工作区并量时序；返回本次记录（含 network entries）。 */
async function openScenario({ label, path, memberCount, screenshot = null }) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  const entries = attachRecorder(page)
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  const started = now()
  await page.goto(`${BASE}${path}`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree(page, memberCount)
  const treeReadyMs = now() - started
  await waitForCanvas(page)
  const canvasReadyMs = now() - started
  await raf2(page)

  // 首次交互：滚轮缩放一次（与真实用户一致），等到两帧画完。
  const firstInteractionStart = now()
  await page.mouse.move(800, 500)
  await page.mouse.wheel(0, -120)
  await raf2(page)
  const firstInteractionMs = now() - started
  diagnostic(`[${label}] 首次交互（滚轮到 rAF×2）`, `${now() - firstInteractionStart} ms`)

  const ui = await readUi(page)
  const solve = solveRequests(entries)
  const stateRequests = entries.filter((item) => item.phase === 'request' && item.url.startsWith('/api/state'))
  diagnostic(`[${label}] 树就绪`, `${treeReadyMs} ms`)
  diagnostic(`[${label}] 画布可见`, `${canvasReadyMs} ms`)
  diagnostic(`[${label}] 首次交互`, `${firstInteractionMs} ms`)
  diagnostic(`[${label}] /api/state 请求数`, String(stateRequests.length))
  diagnostic(`[${label}] POST /api/solve 请求数`, String(solve.length))

  expect(solve.length === 0, `[${label}] 打开后没有任何 /api/solve 请求`, `${solve.length} 次`)
  expect(stateRequests.length === 1, `[${label}] /api/state 只发一次（宿主与视口共用预取）`, `${stateRequests.length} 次`)
  expect(ui.hud !== null && ui.hud.includes('原始构架'), `[${label}] 默认 HUD 只有「原始构架」`, String(ui.hud))
  expect(ui.hud === null || !ui.hud.includes('变形'), `[${label}] HUD 不含变形结果说明`, String(ui.hud))
  expect(ui.colorbarDisplay === 'none', `[${label}] 默认不显示色标`, String(ui.colorbarDisplay))
  expect(ui.status !== null && ui.status.includes('尚未求解'), `[${label}] 状态栏「尚未求解」`, String(ui.status))
  expect(consoleErrors.length === 0, `[${label}] 控制台 0 错误`, consoleErrors.slice(0, 3).join(' | '))
  if (screenshot !== null) await page.screenshot({ path: resolve(HERE, screenshot), fullPage: false })

  return { label, page, context, entries, ui, consoleErrors, treeReadyMs, canvasReadyMs, firstInteractionMs, memberCount }
}

/* ─────────────────────── 场景 1：门式刚架（完整流程） ─────────────────────── */

const portal = await openScenario({
  label: '门式刚架',
  path: '?workspace=portal-frame',
  memberCount: 4,
  screenshot: 'p75-01-open-raw.png',
})

// 默认结果视图：功能区「原始模型」勾选、变形未勾选。
await clickTab(portal.page, 'result')
const rawUi = await readUi(portal.page)
expect(rawUi.nonePressed === 'true', '默认「原始模型」按钮已勾选', String(rawUi.nonePressed))
expect(rawUi.deformationPressed === 'false', '「变形」按钮未勾选', String(rawUi.deformationPressed))

/* ── p75-02：首屏网络摘要（脚本打印的网络面板替代） ── */
const openEntries = portal.entries.map((item) => ({ ...item }))
async function networkScreenshot(entries, label, file) {
  const summary = await browser.newPage({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 2 })
  const solveCount = entries.filter((item) => item.phase === 'request' && item.url === '/api/solve').length
  const requests = entries.filter((item) => item.phase === 'request')
  const base = requests.length > 0 ? requests[0].t : 0
  const rows = requests
    .map(
      (item) =>
        `<tr><td>${item.method}</td><td class="url">${item.url}</td><td>${item.t - base}</td></tr>`,
    )
    .join('')
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{background:#0f1620;color:#d8e2ec;font:13px/1.5 ui-monospace,Menlo,monospace;margin:0;padding:18px}
    h1{font-size:16px;margin:0 0 4px}h2{font-size:13px;color:#7d8b9a;font-weight:400;margin:0 0 14px}
    .badge{display:inline-block;padding:2px 8px;border-radius:3px;background:#123a2b;color:#7ee2a8;border:1px solid #2b7a52;margin-right:8px}
    table{border-collapse:collapse;width:100%%}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #26313d}
    th{color:#7d8b9a;font-weight:400}.url{color:#9fd2ff}
  </style><h1>${label}：首屏网络请求摘要</h1>
  <h2>打开工作区后（未点「求解」）——POST /api/solve：<b>${solveCount}</b> 次</h2>
  <div><span class="badge">/api/state × ${entries.filter((e) => e.phase === 'request' && e.url.startsWith('/api/state')).length}</span>
  <span class="badge">/api/struct/open × ${entries.filter((e) => e.phase === 'request' && e.url === '/api/struct/open').length}</span>
  <span class="badge">/api/solve × ${solveCount}</span></div>
  <table><thead><tr><th>方法</th><th>URL</th><th>相对首个请求（ms）</th></tr></thead><tbody>${rows}</tbody></table>`
  await summary.setContent(html)
  await summary.screenshot({ path: resolve(HERE, file), fullPage: true })
  await summary.close()
  return solveCount
}
const solveAtOpen = await networkScreenshot(openEntries, '门式刚架', 'p75-02-no-solve-network.png')
expect(solveAtOpen === 0, '网络摘要截图确认：打开阶段 POST /api/solve = 0', `${solveAtOpen} 次`)

/* ── p75-03：切「变形」只弹 toast，不发请求 ── */
const beforeSwitch = portal.entries.length
const relevantBeforeSwitch = relevantRequests(portal.entries).length
await clickTab(portal.page, 'result')
await clickCommand(portal.page, 'struct.result.deformation')
await wait(150)
const toastUi = await readUi(portal.page)
await portal.page.screenshot({ path: resolve(HERE, 'p75-03-need-solve-toast.png'), fullPage: false })
const afterSwitch = relevantRequests(portal.entries).length
expect(toastUi.toastText.includes('暂无结果'), '切「变形」弹出「暂无结果」toast', toastUi.toastText)
expect(toastUi.toastText.includes('分析'), 'toast 指路「分析」页求解', toastUi.toastText)
expect(afterSwitch === relevantBeforeSwitch, '切「变形」不发任何 /api/state / /api/struct/* / /api/solve 请求', `${afterSwitch - relevantBeforeSwitch} 次`)
expect(solveRequests(portal.entries).length === 0, '切「变形」仍无 /api/solve', `${solveRequests(portal.entries).length} 次`)
expect(toastUi.deformationPressed === 'true', '「变形」按钮切为勾选（视图状态生效）', String(toastUi.deformationPressed))

// 切回原始模型：零相关请求。
const beforeRaw = relevantRequests(portal.entries).length
await clickCommand(portal.page, 'struct.result.none')
await wait(150)
expect(relevantRequests(portal.entries).length === beforeRaw, '切回「原始模型」不发任何相关请求', `${relevantRequests(portal.entries).length - beforeRaw} 次`)

/* ── p75-04：分析页手动求解恰好 1 次，完成后自动锁定、变形可看 ── */
await clickTab(portal.page, 'analysis')
const solveBefore = solveRequests(portal.entries).length
await clickCommand(portal.page, 'struct.analysis.solve')
const solveDeadline = now() + 180_000
let solved = false
while (now() < solveDeadline) {
  const ui = await readUi(portal.page)
  if (ui.status !== null && (ui.status.includes('模型已锁定') || ui.status.includes('模型已解锁'))) {
    solved = ui.status.includes('模型已锁定')
    if (solved) break
  }
  await wait(250)
}
const solveAfter = solveRequests(portal.entries).length
expect(solveAfter - solveBefore === 1, '分析页「求解」恰好触发 1 次 /api/solve', `${solveAfter - solveBefore} 次`)
expect(solved, '求解成功后自动锁定（状态栏「模型已锁定」）')
const solvedUi = await readUi(portal.page)
diagnostic('[门式刚架] 求解后状态栏', String(solvedUi.status))

// 切「变形」看结果，再切其它视图：不重复求解。
await clickTab(portal.page, 'result')
await clickCommand(portal.page, 'struct.result.deformation')
await portal.page.waitForFunction(
  () => {
    const hud = document.querySelector('.bio-viewport-hud')
    const bar = document.querySelector('.bio-viewport-colorbar')
    return hud !== null && hud.textContent.includes('变形') && bar !== null && bar.style.display !== 'none'
  },
  null,
  { timeout: 60_000, polling: 100 },
)
const deformationUi = await readUi(portal.page)
expect(deformationUi.hud.includes('变形'), '求解后「变形」可看（HUD 含变形说明）', String(deformationUi.hud))
expect(deformationUi.colorbarDisplay !== 'none', '求解后变形色标可见', String(deformationUi.colorbarText))
await portal.page.screenshot({ path: resolve(HERE, 'p75-04-solved-locked.png'), fullPage: false })

const solveAfterDeformation = solveRequests(portal.entries).length
await clickCommand(portal.page, 'struct.result.moment-mz')
await wait(300)
expect(solveRequests(portal.entries).length === solveAfterDeformation, '再切其它结果视图不重复求解', `${solveRequests(portal.entries).length - solveAfterDeformation} 次`)

const portalErrors = portal.consoleErrors
expect(portalErrors.length === 0, '门式刚架全流程控制台 0 错误', portalErrors.slice(0, 3).join(' | '))

/* ─────────────────── 场景 2：大跨度网架（打开 + 切视图提示） ─────────────────── */

const truss = await openScenario({
  label: '大跨度网架',
  path: '?workspace=space-truss',
  memberCount: 9800,
})
await clickTab(truss.page, 'result')
await clickCommand(truss.page, 'struct.result.deformation')
await wait(150)
const trussToast = await readUi(truss.page)
expect(trussToast.toastText.includes('暂无结果'), '[大跨度网架] 切「变形」弹「暂无结果」toast', trussToast.toastText)
expect(solveRequests(truss.entries).length === 0, '[大跨度网架] 全程无 /api/solve', `${solveRequests(truss.entries).length} 次`)
expect(truss.consoleErrors.length === 0, '[大跨度网架] 控制台 0 错误', truss.consoleErrors.slice(0, 3).join(' | '))

// 画布像素级确认：截图之外的 DOM 已由上面断言；这里存一份大网架原始模型截图
// 供人工比对（不是任务要求的四张图之一）。
await truss.page.screenshot({ path: resolve(HERE, 'p75-05-space-truss-raw.png'), fullPage: false })

/* ───────────────────────────── 汇总 ───────────────────────────── */

note('')
note('时序汇总（从 page.goto 开始）')
for (const entry of [portal, truss]) {
  note(
    `  ${entry.label}：树就绪 ${entry.treeReadyMs} ms / 画布可见 ${entry.canvasReadyMs} ms / 首次交互 ${entry.firstInteractionMs} ms`,
  )
}
note(`loadavg（结束）：${loadavg().map((value) => value.toFixed(2)).join(' ')}`)
const failed = checks.filter((check) => !check.pass)
note('')
note(`结论：${failed.length === 0 ? 'PASS' : 'FAIL'}（${checks.length - failed.length}/${checks.length}）`)

writeFileSync(resolve(HERE, 'p75-verify-log.txt'), `${log.join('\n')}\n`)

await portal.context.close()
await truss.context.close()
await browser.close()
child.kill('SIGTERM')
process.exit(failed.length === 0 ? 0 : 1)
