/**
 * P340 真机验收：计算过程 5 标签 / 判据单位表头 / 结果对话框内滚 / 设计组懒加载 /
 * 色条无脚注 + 高度×2 + 左刻度右色条。
 *
 * 覆盖：
 *  ① 钢/混凝土「计算过程」：设计输入、截面/材料/长度、验算流程图、验算内力、
 *     判据明细 5 个平行标签，顺序固定；两个新标签在验算流程图左边；
 *  ② 判据明细「需求/能力」表头带单位（混合单位时说明“单位见行”）、跟随
 *     UI 单位系统、未知单位明确 `—`；
 *  ③ 结果对话框/计算过程表格高度限制在对话框可视高度内，表格内部滚动；
 *  ④ 设计组对话框打开时只取候选值、不渲染全量构件；材料/截面/编组/搜索 +
 *     查询；分页/上限；已选构件不随筛选/分页隐藏；
 *  ⑤ D/C 云图色条无 provider 脚注；所有色条高度翻倍、刻度在左、颜色条在右；
 *     结构结果视口 + 钢/混凝土 3D 云图共用同一布局函数；
 *  ⑥ 0 pageerror / 0 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p340-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P340_PORT ?? 5501)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p340-acc-data'
const WORKSPACE_DIR = '/tmp/p340-acc-ws'
const SCREENSHOT_DIR = HERE
const LOG_PATH = resolve(HERE, 'p340-verify-log.txt')

const STEEL_RUN = 'steel.run'
const STEEL_CLOUD = 'steel.cloud'
const CONCRETE_RUN = 'concrete.run'
const CONCRETE_CLOUD = 'concrete.cloud'

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE: FEMRS,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
let serverBuffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '演示服务启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const requests = []
  page.on('request', (request) => {
    requests.push({ url: request.url(), method: request.method() })
  })

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const selectTabText = async (text) => {
    await page.locator('.bio-shell-ribbon-tab', { hasText: text }).first().click()
    await wait(200)
  }
  const buttonState = async (id) => {
    const locator = command(id)
    if ((await locator.count()) === 0) return null
    return {
      disabled: (await locator.getAttribute('aria-disabled')) === 'true',
      title: (await locator.getAttribute('title')) ?? '',
    }
  }
  const waitButtonEnabled = (id, label, timeoutMs = 30000) =>
    waitUntil(async () => (await buttonState(id))?.disabled === false, label, timeoutMs)
  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return { resultView: store.resultView, solution: store.solution !== null }
    })
  const resultColorDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.resultColorDiagnostics()
    })
  const viewportDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.viewportDiagnostics()
    })
  const colorbarGeometry = () =>
    page.evaluate(() => {
      const bar = document.querySelector('.bio-viewport-colorbar')
      if (bar === null) return null
      const row = bar.children[1]
      const tick = row?.children?.[0] ?? null
      const swatch = row?.children?.[1] ?? null
      const wrapper = bar.parentElement
      const tickRect = tick === null ? null : tick.getBoundingClientRect()
      const barRect = swatch === null ? null : swatch.getBoundingClientRect()
      return {
        tickSide: bar.dataset.tickSide ?? null,
        barHeight: Number(bar.dataset.barHeight) || 0,
        barWidth: Number(bar.dataset.barWidth) || 0,
        viewportWidth: wrapper?.clientWidth ?? 0,
        viewportHeight: wrapper?.clientHeight ?? 0,
        viewportRight: wrapper === null || wrapper === undefined ? 0 : wrapper.getBoundingClientRect().right,
        tickRect: tickRect === null ? null : { left: tickRect.left, right: tickRect.right },
        barRect: barRect === null ? null : { left: barRect.left, right: barRect.right, top: barRect.top, bottom: barRect.bottom },
        text: bar.innerText,
      }
    })

  const bootPage = async (workspace, { expectSteel = true, expectConcrete = true } = {}) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    // 外壳就绪的判定：功能区页签装配完成（P339 起工作区下拉挂在文件面板
    // 顶部，默认右栏未展开时不在 DOM 里，不能再用它当壳就绪信号）。
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) >= 7,
      '外壳就绪',
      60000,
    )
    const texts = await waitUntil(async () => {
      const list = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      if (list.length < 7) return false
      if (expectSteel && !list.includes('钢结构')) return false
      if (expectConcrete && !list.includes('混凝土')) return false
      if (!expectSteel && list.includes('钢结构')) return false
      if (!expectConcrete && list.includes('混凝土')) return false
      return list
    }, '功能区页签就绪', 60000)
    await waitUntil(async () => (await page.locator('.bio-viewport canvas').count()) === 1, '三维视口就绪', 40000)
    return texts
  }
  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 300000)
    const solveClose = page.locator('.bio-dialog-layer button[data-solve-action="close"]')
    if ((await solveClose.count()) > 0) {
      await waitUntil(
        async () => (await solveClose.count()) === 0 || (await solveClose.isEnabled().catch(() => false)),
        '求解对话框可关闭',
        120000,
      )
      if ((await solveClose.count()) > 0) await solveClose.click()
      await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '关闭求解对话框', 15000)
    }
  }

  /* ═══════════ ① 钢：求解 → 验算 → 计算过程 5 标签 ═══════════ */

  await bootPage('steel-frame')
  expect(true, 'steel-frame 工作区打开（钢/混凝土客户端装配完成）')
  await solveViaRibbon()
  expect(true, '钢真机求解完成')
  await selectTabText('钢结构')
  await waitButtonEnabled(STEEL_RUN, '钢「运行验算」可用')
  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, '钢验算完成', 120000)
  expect(true, '钢真机验算完成')

  await selectTabText('钢结构')
  await command('steel.results').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '钢结构结果对话框')
  const steelResults = page.locator('.bio-steel-dialog-shell')
  const steelQuery = async () => {
    await steelResults.getByRole('button', { name: '查询', exact: true }).click()
    await wait(700)
  }
  await steelResults.locator('.bio-steel-tab', { hasText: '控制项' }).click()
  await steelQuery()
  await waitUntil(async () => (await steelResults.locator('tbody tr').count()) > 0, '控制项行')
  const steelState = await getJson('/api/steel/state')
  const steelMemberId = steelState.json.result.members[0].memberId
  await steelResults.locator('tbody tr', { hasText: `#${steelMemberId}` }).first().click()
  await waitUntil(async () => (await page.locator('.bio-steel-detail').count()) === 1, '计算过程对话框')
  const detail = page.locator('.bio-steel-detail')
  const detailTabs = detail.locator('.bio-steel-detail-tabs button')
  await waitUntil(async () => (await detailTabs.count()) === 5, '计算过程 5 个标签')
  const tabTexts = await detailTabs.allTextContents()
  expect(tabTexts.length === 5, 'P340-01 计算过程恰好 5 个标签', String(tabTexts.length))
  expect(
    JSON.stringify(tabTexts.map((text) => text.trim())) ===
      JSON.stringify(['设计输入', '截面/材料/长度', '验算流程图', '验算内力', '判据明细']),
    'P340-01 标签顺序：设计输入 / 截面材料长度 / 验算流程图 / 验算内力 / 判据明细',
    tabTexts.join(' / '),
  )
  expect(tabTexts.indexOf('设计输入') < tabTexts.indexOf('验算流程图'), 'P340-01 设计输入在验算流程图左边')
  expect(tabTexts.indexOf('截面/材料/长度') < tabTexts.indexOf('验算流程图'), 'P340-01 截面/材料/长度在验算流程图左边')
  expect((await detail.locator('.bio-design-flow-svg').count()) === 1, 'P340-01 默认仍展示验算流程图（不伪造）')

  await detailTabs.filter({ hasText: '设计输入' }).click()
  await waitUntil(async () => (await detail.locator('.bio-steel-detail-input-table tbody tr').count()) > 0, '设计输入快照表')
  const inputRows = await detail.locator('.bio-steel-detail-input-table tbody tr').count()
  expect(inputRows > 0, 'P340-01 设计输入来自 detail input snapshot', String(inputRows))
  const inputHeaders = await detail.locator('.bio-steel-detail-input-table thead').innerText()
  expect(
    ['字段', '来源', '默认', '设计组', '构件覆盖', '生效'].every((text) => inputHeaders.includes(text)),
    'P340-01 设计输入展示三层继承（默认/组/覆盖/生效）',
    inputHeaders.replace(/\s+/g, ' '),
  )
  const inputText = await detail.locator('.bio-steel-detail-input-table').innerText()
  expect(inputText.includes('Kx') && inputText.includes('首选项'), 'P340-01 设计输入含构件参数与来源', inputText.slice(0, 120))

  await detailTabs.filter({ hasText: '截面/材料/长度' }).click()
  await waitUntil(async () => (await detail.locator('.bio-steel-detail-pane .bio-steel-detail-grid').count()) > 0, '截面材料长度页')
  const sectionText = await detail.locator('.bio-steel-detail-pane .bio-steel-detail-grid').first().innerText()
  expect(sectionText.includes('截面') && sectionText.includes('牌号') && sectionText.includes('长度'), 'P340-01 截面/材料/长度三要素', sectionText.slice(0, 160))
  expect(sectionText.includes('400×300') && sectionText.includes('Q355'), 'P340-01 截面/材料来自真实结果', sectionText.slice(0, 160))

  /* ═══════════ ② 判据明细单位 + ③ 对话框高度/内滚 ═══════════ */
  note('▶ 进入判据明细单位/高度检查')

  await detailTabs.filter({ hasText: '判据明细' }).click()
  await waitUntil(async () => (await detail.locator('.bio-steel-fill-table .bio-ui-table-scroll').count()) === 1, '判据明细表')
  const checkHead = await detail.locator('.bio-steel-fill-table thead').innerText()
  expect(checkHead.includes('需求') && checkHead.includes('能力'), 'P340-02 判据明细有需求/能力列', checkHead.replace(/\s+/g, ' ').slice(0, 160))
  expect(checkHead.includes('需求 (') || checkHead.includes('需求（单位见行）'), 'P340-02 需求表头写清单位（或明确单位见行）', checkHead.replace(/\s+/g, ' ').slice(0, 120))
  expect(checkHead.includes('能力 (') || checkHead.includes('能力（单位见行）'), 'P340-02 能力表头写清单位（或明确单位见行）', checkHead.replace(/\s+/g, ' ').slice(0, 120))
  expect(checkHead.includes('单位'), 'P340-02 判据明细有「单位」列', checkHead.replace(/\s+/g, ' ').slice(0, 160))
  const unitCells = await detail.locator('.bio-steel-fill-table tbody td:nth-child(7)').allTextContents()
  const knownUnits = ['kPa', 'MPa', 'Pa', 'GPa', 'mm²', 'm²/m']
  expect(unitCells.some((text) => knownUnits.includes(text.trim())), 'P340-02 已知量纲显示单位', [...new Set(unitCells)].join(','))
  expect(unitCells.some((text) => text.trim() === '—'), 'P340-02 无量纲/未知单位明确显示 —', [...new Set(unitCells)].join(','))
  expect(unitCells.every((text) => knownUnits.includes(text.trim()) || text.trim() === '—'), 'P340-02 不显示编造的单位', [...new Set(unitCells)].join(','))

  const stressBefore = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.bio-steel-fill-table tbody tr')]
    const row = rows.find((candidate) => candidate.children[6]?.textContent.trim() === 'kPa')
    return row === undefined ? null : row.children[4]?.textContent.trim() ?? null
  })
  expect(stressBefore !== null, 'P340-02 应力判据行可定位（kPa）', String(stressBefore))
  await page.evaluate(async () => {
    const units = await import('/plugins/bio-plugin-struct/units.js')
    units.setUnitSystem('N-mm')
  })
  await waitUntil(
    async () => (await detail.locator('.bio-steel-fill-table tbody td:nth-child(7)').allTextContents()).some((text) => text.trim() === 'MPa'),
    '切 N-mm 后判据单位跟随',
    15000,
  )
  const unitCellsAfter = await detail.locator('.bio-steel-fill-table tbody td:nth-child(7)').allTextContents()
  expect(unitCellsAfter.some((text) => text.trim() === 'MPa'), 'P340-02 单位跟随 UI 单位系统（N-mm → MPa）', [...new Set(unitCellsAfter)].join(','))
  const stressAfter = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.bio-steel-fill-table tbody tr')]
    const row = rows.find((candidate) => candidate.children[6]?.textContent.trim() === 'MPa')
    return row === undefined ? null : row.children[4]?.textContent.trim() ?? null
  })
  expect(stressBefore !== stressAfter, 'P340-02 应力数值随单位系统换算', `${stressBefore} → ${stressAfter}`)
  expect((await detailTabs.count()) === 5, 'P340-02 单位切换后 5 标签仍在')
  await page.evaluate(async () => {
    const units = await import('/plugins/bio-plugin-struct/units.js')
    units.setUnitSystem('kN-m')
  })

  const detailMetrics = await page.evaluate(() => {
    const shellBody = document.querySelector('.bio-steel-detail')?.parentElement ?? null
    const dialog = document.querySelector('.bio-steel-detail')?.closest('.bio-dialog') ?? null
    const scroll = document.querySelector('.bio-steel-detail .bio-steel-fill-table .bio-ui-table-scroll')
    return {
      bodyClient: shellBody?.clientHeight ?? 0,
      bodyScroll: shellBody?.scrollHeight ?? 0,
      dialogHeight: dialog?.clientHeight ?? 0,
      tableClient: scroll?.clientHeight ?? 0,
      tableScroll: scroll?.scrollHeight ?? 0,
    }
  })
  expect(
    detailMetrics.bodyScroll <= detailMetrics.bodyClient + 2,
    'P340-03 计算过程 body 不超出对话框可视高度',
    JSON.stringify(detailMetrics),
  )
  expect(
    detailMetrics.tableClient <= detailMetrics.dialogHeight,
    'P340-03 判据表高度限制在对话框内',
    JSON.stringify(detailMetrics),
  )
  expect(
    detailMetrics.tableScroll > detailMetrics.tableClient,
    'P340-03 判据表内部滚动（不撑满页面）',
    JSON.stringify(detailMetrics),
  )
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p340-01-steel-detail-tabs.png') })

  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-steel-detail').count()) === 0, '关闭计算过程')

  /* 结果对话框同样内滚：不再让表格把页面/弹窗撑长。 */
  await steelQuery()
  await waitUntil(async () => (await steelResults.locator('.bio-ui-table-scroll').count()) > 0, '结果表滚动容器')
  const resultMetrics = await page.evaluate(() => {
    const panel = document.querySelector('.bio-steel-panel')
    const shellBody = panel?.parentElement ?? null
    const dialog = panel?.closest('.bio-dialog') ?? null
    const scroll = document.querySelector('.bio-steel-panel .bio-ui-table-scroll')
    return {
      bodyClient: shellBody?.clientHeight ?? 0,
      bodyScroll: shellBody?.scrollHeight ?? 0,
      dialogHeight: dialog?.clientHeight ?? 0,
      tableClient: scroll?.clientHeight ?? 0,
      tableScroll: scroll?.scrollHeight ?? 0,
    }
  })
  expect(
    resultMetrics.bodyScroll <= resultMetrics.bodyClient + 2,
    'P340-03 结果对话框 body 不超出可视高度',
    JSON.stringify(resultMetrics),
  )
  expect(
    resultMetrics.tableClient <= resultMetrics.dialogHeight,
    'P340-03 结果表高度限制在对话框内',
    JSON.stringify(resultMetrics),
  )
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 0, '关闭结果对话框')

  /* ═══════════ ④ 设计组：懒加载 + 筛选 + 已选保留 ═══════════ */
  note('▶ 进入设计组懒加载检查')

  await selectTabText('钢结构')
  await wait(600)
  const requestMark = requests.length
  await command('steel.groups').click()
  await waitUntil(async () => (await page.locator('.bio-steel-selected').count()) === 1, '设计组对话框')
  expect(true, 'P340-04 设计组对话框打开')
  const groupDialog = page.locator('.bio-dialog', { has: page.locator('.bio-steel-selected') }).first()
  expect((await groupDialog.locator('input[type=checkbox]').count()) === 0, 'P340-04 打开设计组不渲染全量构件')
  expect((await page.locator('.bio-steel-empty', { hasText: '设置材料/截面/编组/搜索后点「查询」加载构件' }).count()) === 1, 'P340-04 打开时明确提示先筛选查询')
  const groupText = await groupDialog.innerText()
  expect(groupText.includes('文档共 3 根构件'), 'P340-04 只取构件规模（不取行）', groupText.slice(0, 200))
  expect(
    (await groupDialog.locator('select[aria-label="材料"]').count()) === 1 &&
      (await groupDialog.locator('select[aria-label="截面"]').count()) === 1 &&
      (await groupDialog.locator('select[aria-label="编组"]').count()) === 1 &&
      (await groupDialog.locator('input[aria-label="搜索构件号、名称、截面或材料"]').count()) === 1,
    'P340-04 提供材料/截面/编组/搜索筛选',
  )
  const groupRequests = requests.slice(requestMark)
  expect(
    groupRequests.some((request) => request.url.includes('/api/steel/members') && request.url.includes('view=filters')),
    'P340-04 打开只请求 members?view=filters',
    groupRequests.map((request) => request.url).join(' | '),
  )
  expect(
    !groupRequests.some((request) => request.url.includes('/api/steel/state')),
    'P340-04 打开设计组不再请求全量 /state',
    groupRequests.map((request) => request.url).join(' | '),
  )

  const groupQuery = async () => {
    await groupDialog.getByRole('button', { name: '查询', exact: true }).click()
    await wait(700)
  }
  const queryMark = requests.length
  await groupQuery()
  await waitUntil(async () => (await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').count()) === 3, '设计组查询 3 根')
  expect((await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').count()) === 3, 'P340-04 查询后分页加载构件行')
  const queryRequest = requests.slice(queryMark).find((request) => request.url.includes('/api/steel/members') && request.url.includes('view=rows'))
  expect(queryRequest !== undefined && queryRequest.url.includes('limit=200'), 'P340-04 查询带分页上限 limit=200', queryRequest?.url ?? '')
  const groupNext = groupDialog.getByRole('button', { name: '下一页', exact: true })
  expect((await groupNext.isDisabled()) === true, 'P340-04 结果不足一页时下一页禁用（分页有效）')

  await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').first().check()
  await waitUntil(async () => (await groupDialog.locator('.bio-steel-selected').innerText()).includes('1 根'), '勾选后已选计数')
  expect((await groupDialog.locator('.bio-steel-selected').innerText()).includes('1 根'), 'P340-04 勾选构件进入已选集合')

  const groupSearch = groupDialog.locator('input[aria-label="搜索构件号、名称、截面或材料"]')
  await groupSearch.fill('横梁')
  await groupQuery()
  await waitUntil(async () => (await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').count()) === 1, '搜索过滤到 1 根')
  expect((await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').count()) === 1, 'P340-04 搜索筛选生效')
  const selectedPanel = await groupDialog.locator('.bio-steel-selected').innerText()
  expect(selectedPanel.includes('#3') && selectedPanel.includes('1 根'), 'P340-04 已选构件不随筛选隐藏', selectedPanel.slice(0, 160))
  expect((await groupDialog.locator('.bio-steel-selected tbody tr').count()) >= 1, 'P340-04 已选构件保留可见（不在当前页也列出）')
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p340-02-steel-groups-filtered.png') })
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-steel-selected').count()) === 0, '关闭设计组对话框')

  /* ═══════════ ⑤ 色条：无脚注 / 高度×2 / 左刻度右色条 ═══════════ */
  note('▶ 进入色条检查')

  await selectTabText('钢结构')
  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到钢 3D 云图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '钢色条出现')
  const steelBar = await colorbarGeometry()
  expect(steelBar?.tickSide === 'left', 'P340-05 钢色条刻度在左', JSON.stringify(steelBar))
  expect(steelBar?.barHeight >= 320, 'P340-05 钢色条高度翻倍（≥320）', String(steelBar?.barHeight))
  expect(!steelBar?.text.includes('按构件包络最大 D/C'), 'P340-05 D/C 色条无 provider 脚注', steelBar?.text.slice(0, 160))
  expect(
    steelBar?.tickRect !== null && steelBar?.barRect !== null && steelBar.barRect.left >= steelBar.tickRect.right - 1,
    'P340-05 颜色条在刻度右边',
    JSON.stringify({ tick: steelBar?.tickRect, bar: steelBar?.barRect }),
  )
  expect(
    steelBar?.barRect !== null && steelBar.barRect.right <= steelBar.viewportRight + 8,
    'P340-05 色条不越出画布右缘',
    JSON.stringify({ bar: steelBar?.barRect, viewportRight: steelBar?.viewportRight }),
  )
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p340-03-steel-cloud-colorbar.png') })

  // 结构结果视口（变形视图）也走同一布局：刻度在左、条高 328。
  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => (await readStore()).resultView === 'deformation', '切到变形视图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '变形色条出现')
  const deformationBar = await colorbarGeometry()
  expect(deformationBar?.tickSide === 'left' && deformationBar?.barHeight >= 320, 'P340-05 结构结果视口色条同布局', JSON.stringify(deformationBar))
  expect(deformationBar?.barRect !== null && deformationBar?.tickRect !== null && deformationBar.barRect.left >= deformationBar.tickRect.right - 1, 'P340-05 变形色条同样左刻度右色条')
  // 切回 D/C 云图，供后面的 3D 云图一致性检查。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('resultColor')
  })
  await wait(300)

  /* ═══════════ ⑥ 混凝土：计算过程 + 设计组 + 3D 云图 ═══════════ */
  note('▶ 进入混凝土检查')

  await bootPage('concrete-frame')
  await solveViaRibbon()
  expect(true, '混凝土真机求解完成')
  await selectTabText('混凝土')
  await waitButtonEnabled(CONCRETE_RUN, '混凝土「运行验算」可用')
  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, '混凝土验算完成', 120000)
  expect(true, '混凝土真机验算完成')

  await selectTabText('混凝土')
  await command('concrete.results').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog-shell').count()) === 1, '混凝土结果对话框')
  const concreteResults = page.locator('.bio-concrete-dialog-shell')
  const concreteQuery = async () => {
    await concreteResults.getByRole('button', { name: '查询', exact: true }).click()
    await wait(700)
  }
  await concreteResults.locator('.bio-concrete-tab', { hasText: '控制项' }).click()
  await concreteQuery()
  await waitUntil(async () => (await concreteResults.locator('tbody tr').count()) > 0, '混凝土控制项')
  const concreteState = await getJson('/api/concrete/state')
  const concreteMemberId = concreteState.json.result.members[0].memberId
  await concreteResults.locator('tbody tr', { hasText: `#${concreteMemberId}` }).first().click()
  await waitUntil(async () => (await page.locator('.bio-concrete-detail').count()) === 1, '混凝土计算过程')
  const cDetail = page.locator('.bio-concrete-detail')
  const cTabs = cDetail.locator('.bio-concrete-detail-tabs button')
  await waitUntil(async () => (await cTabs.count()) === 5, '混凝土 5 标签')
  const cTabTexts = await cTabs.allTextContents()
  expect(
    JSON.stringify(cTabTexts.map((text) => text.trim())) ===
      JSON.stringify(['设计输入', '截面/材料/长度', '验算流程图', '验算内力', '判据明细']),
    'P340-06 混凝土计算过程 5 标签顺序一致',
    cTabTexts.join(' / '),
  )
  await cTabs.filter({ hasText: '设计输入' }).click()
  await waitUntil(async () => (await cDetail.locator('.bio-concrete-detail-input-table tbody tr').count()) > 0, '混凝土设计输入')
  expect((await cDetail.locator('.bio-concrete-detail-input-table tbody tr').count()) > 0, 'P340-06 混凝土设计输入来自 snapshot')
  await cTabs.filter({ hasText: '截面/材料/长度' }).click()
  await waitUntil(async () => (await cDetail.locator('.bio-concrete-detail-pane .bio-concrete-detail-grid').count()) > 0, '混凝土截面材料长度')
  const cSectionText = await cDetail.locator('.bio-concrete-detail-pane .bio-concrete-detail-grid').first().innerText()
  expect(cSectionText.includes('截面') && cSectionText.includes('混凝土') && cSectionText.includes('长度'), 'P340-06 混凝土截面/材料/长度', cSectionText.slice(0, 160))
  await cTabs.filter({ hasText: '判据明细' }).click()
  await waitUntil(async () => (await cDetail.locator('.bio-concrete-fill-table').count()) === 1, '混凝土判据明细')
  const cHead = await cDetail.locator('.bio-concrete-fill-table thead').innerText()
  expect(cHead.includes('需求') && cHead.includes('能力') && cHead.includes('单位'), 'P340-06 混凝土判据单位表头', cHead.replace(/\s+/g, ' ').slice(0, 160))
  const cUnitCells = await cDetail.locator('.bio-concrete-fill-table tbody td:nth-child(7)').allTextContents()
  expect(cUnitCells.some((text) => text.trim() === 'mm²'), 'P340-06 混凝土面积判据显示 mm²', [...new Set(cUnitCells)].join(','))
  expect(cUnitCells.some((text) => text.trim() === '—'), 'P340-06 混凝土无量纲单位显示 —', [...new Set(cUnitCells)].join(','))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p340-04-concrete-detail.png') })
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-concrete-detail').count()) === 0, '关闭混凝土计算过程')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog-shell').count()) === 0, '关闭混凝土结果')

  await selectTabText('混凝土')
  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到混凝土 3D 云图')
  await waitUntil(async () => (await colorbarGeometry())?.barRect !== null, '混凝土色条出现')
  const concreteBar = await colorbarGeometry()
  expect(concreteBar?.tickSide === 'left', 'P340-06 混凝土色条刻度在左')
  expect(concreteBar?.barHeight >= 320, 'P340-06 混凝土色条高度翻倍', String(concreteBar?.barHeight))
  expect(!concreteBar?.text.includes('按构件控制 D/C'), 'P340-06 混凝土 D/C 色条无 provider 脚注', concreteBar?.text.slice(0, 160))
  expect(
    concreteBar?.tickRect !== null && concreteBar?.barRect !== null && concreteBar.barRect.left >= concreteBar.tickRect.right - 1,
    'P340-06 混凝土颜色条在刻度右边',
  )
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p340-05-concrete-cloud-colorbar.png') })

  await selectTabText('混凝土')
  await command('concrete.groups').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-selected').count()) === 1, '混凝土设计组')
  const cGroup = page.locator('.bio-dialog', { has: page.locator('.bio-concrete-selected') }).first()
  expect((await cGroup.locator('input[type=checkbox]').count()) === 0, 'P340-06 混凝土打开设计组不渲染全量构件')
  expect(
    (await cGroup.locator('select[aria-label="材料"]').count()) === 1 &&
      (await cGroup.locator('select[aria-label="截面"]').count()) === 1 &&
      (await cGroup.locator('select[aria-label="编组"]').count()) === 1 &&
      (await cGroup.locator('input[aria-label="搜索构件号、名称、截面或材料"]').count()) === 1,
    'P340-06 混凝土设计组筛选齐全',
  )
  await cGroup.getByRole('button', { name: '查询', exact: true }).click()
  await waitUntil(async () => (await cGroup.locator('.bio-concrete-section tbody input[type=checkbox]').count()) === 3, '混凝土设计组查询 3 根')
  expect((await cGroup.locator('.bio-concrete-section tbody input[type=checkbox]').count()) === 3, 'P340-06 混凝土查询按页加载')
  await cGroup.locator('select[aria-label="截面"]').selectOption({ label: '矩形梁 300×600' })
  await cGroup.getByRole('button', { name: '查询', exact: true }).click()
  await waitUntil(async () => (await cGroup.locator('.bio-concrete-section tbody input[type=checkbox]').count()) === 1, '混凝土截面筛选 1 根')
  expect((await cGroup.locator('.bio-concrete-section tbody input[type=checkbox]').count()) === 1, 'P340-06 混凝土截面筛选生效')
  await page.keyboard.press('Escape')

  /* ═══════════ ⑦ 控制台 / 页面错误 ═══════════ */

  expect(pageErrors.length === 0, 'P340-07 真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(consoleErrors.length === 0, 'P340-07 真机 0 console error', consoleErrors.slice(0, 3).join(' | '))
  expect(checks.length >= 45, `断言数 ≥45（实际 ${checks.length}）`)

  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`P340 真机验收：${passed}/${checks.length} PASS${failed > 0 ? `（${failed} FAIL）` : ''}`)
  exitCode = failed === 0 ? 0 : 1
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不改变结论。
  }
  child.kill('SIGTERM')
  await wait(400)
  if (child.exitCode === null) child.kill('SIGKILL')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
}

process.exit(exitCode)
