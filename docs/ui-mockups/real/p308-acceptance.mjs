/**
 * P308 真机验收：钢结构结果对话框 / 荷载预览工况独立 / STL 入口移除。
 *
 * **P333 迁移（2026-12-03）**：本脚本最初断言的是 P308 当时的行为，P333 之后
 * 钢/混凝土结果对话框与运行验算已改：
 *
 *  - 「运行验算」不再自动弹结果对话框；改为**进度反馈对话框** → 完成 toast →
 *    自动切三维 D/C 云图（结果表仍只在 Ribbon「结果」里按需打开）；
 *  - 结果对话框**没有** D/C 云图页签（云图入口只在 Ribbon），页签改为
 *    控制项 / 结果表 / D/C 统计 / 体系·限制；
 *  - 结果对话框打开**不取数**，默认停在「控制项」，点「查询」后才分页加载；
 *  - 「钢结构」Ribbon 从 8 条命令减为 **7 条**（P334 移除「范围与限制」）。
 *
 * 断言按**当前真实行为**更新，P308 的原验收意图（钢设计 UI/结果/云图入口/
 * 命令、荷载预览独立、STL 入口移除）全部保留。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p308-acceptance.mjs
 *
 * 自起演示服务（端口 5460，隔离 /tmp/p308-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① 钢结构结果**只在 Ribbon + 对话框**：运行验算 → 进度对话框 → 自动三维
 *    D/C 云图；steel.results 打开结果对话框（7 条命令、5 个页签、无 D/C 云图
 *    页签、默认不取数、点「查询」后 42 行逐站结果）；右栏没有「钢结构设计」；
 *  ② 荷载页工况下拉写独立 `previewCaseName`：切荷载显示工况不改变结果当前
 *    工况（`store.caseName`），结果页换工况也不改变荷载预览；画布
 *    `loadDiagnostics().caseName` 跟预览走。localStorage 刷新后仍在；旧偏好
 *    `caseName` 迁移为 `previewCaseName`；
 *  ③ P302 新增的 `cad3d.import.stl` / `cad3d.export.stl` 两个小按钮移除
 *    （切到 modeling profile 检查文件页「三维交换」组），STEP/3DM/DXF 既有
 *    入口保留，不新增替代按钮；
 *  ④ 0 pageerror / 0 console error。
 *
 * 断言 ≥25。日志写 p308-verify-log.txt，截图写 /tmp/p308-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P308_PORT ?? 5460)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p308-acc-data'
const WORKSPACE_DIR = '/tmp/p308-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const DISPLAY_KEY = 'bio-plugin-struct.display.v1'
const LOG_PATH = resolve(HERE, 'p308-verify-log.txt')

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

async function steelState() {
  const response = await getJson('/api/steel/state')
  return response.status === 200 ? response.json : null
}
async function structState() {
  const response = await getJson('/api/struct/state')
  return response.status === 200 ? response.json : null
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE: FEMRS,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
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
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })
  const pageExceptions = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageExceptions.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  /** 读视口/结构的客户端状态（真实模块，不是反推 DOM）。 */
  const clientState = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return {
        caseName: store.caseName,
        previewCaseName: store.previewCaseName,
        displayCase: store.loadDisplayCaseName?.() ?? null,
        documentCases: Array.isArray(store.document?.loadCases)
          ? store.document.loadCases.map((item) => item?.name)
          : [],
        load: viewportCommands.loadDiagnostics?.() ?? null,
      }
    })

  const readResultView = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return { resultView: store.resultView, providerId: store.resultColorProviderId }
    })

  /** P339 起工作区下拉在右栏文件面板里，默认不在 DOM；用 `?workspace=` 直接进夹具。 */
  const bootWorkspace = async (workspace, label) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) >= 8,
      `${label}：外壳就绪`,
      60000,
    )
    await waitUntil(
      async () => (await page.locator('.bio-viewport canvas').count()) === 1,
      `${label}：三维视口就绪`,
      60000,
    )
  }

  const selectRibbonTab = async (id) => {
    await page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first().click()
    await wait(200)
  }
  const ribbonButton = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const rightTabs = () => page.locator('.bio-slot-right .bio-tab').allTextContents()
  const closeDialog = async (selector, label) => {
    await page
      .locator(`${selector} .bio-steel-foot`)
      .getByRole('button', { name: '关闭', exact: true })
      .last()
      .click()
    await waitUntil(async () => (await page.locator(selector).count()) === 0, label)
  }

  /* ─────────────── 1. 钢结构：Ribbon + 对话框，不占右栏 ─────────────── */
  await bootWorkspace('steel-frame', '钢框架夹具')
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').allTextContents()).includes('钢结构'),
    '钢结构页签',
    30000,
  )
  expect(true, 'Ribbon「钢结构」页签存在')
  const rightBefore = await rightTabs()
  expect(
    !rightBefore.some((text) => text.includes('钢结构')),
    '右栏没有「钢结构设计」标签（加载后）',
    rightBefore.join(' / '),
  )
  const bundle = await fetch(`${BASE}plugins/bio-plugin-steel-design/index.js`)
  expect(bundle.status === 200, '钢结构客户端 bundle 独立下发', String(bundle.status))
  await selectRibbonTab('steel')
  const commandIds = await page
    .locator('.bio-shell-ribbon-button[data-command^="steel."]')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.command))
  expect(commandIds.length === 7, 'Ribbon「钢结构」7 条命令（P334 移除范围与限制；新增选择组合验算；导出并入结果对话框）', commandIds.join(','))
  expect(
    ['steel.run', 'steel.run-combinations', 'steel.results', 'steel.cloud'].every((id) =>
      commandIds.includes(id),
    ),
    '运行/结果/云图都从 Ribbon 进入',
    commandIds.join(','),
  )
  expect(!commandIds.includes('steel.limits'), 'Ribbon 已无「范围与限制」命令')

  // 钢框架夹具 + 真机求解
  await selectRibbonTab('analysis')
  await ribbonButton('struct.analysis.solve').click()
  await waitUntil(async () => {
    const state = await structState()
    return state?.run && state.stale === false
  }, '真机 femrs 求解', 90000)
  expect(true, '真机 femrs 求解完成')
  const steelAfterSolve = await steelState()
  expect((steelAfterSolve?.members?.length ?? 0) === 3, '钢结构状态读到 3 根构件（求解已就绪）', String(steelAfterSolve?.members?.length))

  // 「分析」页求解完成后会自动锁模型并可能留下求解对话框：先收干净再进钢页。
  // 求解成功时对话框会自动关闭，按钮可能已在点击前 detach；Esc 兜底即可。
  await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '求解对话框关闭', 15000).catch(
    async () => {
      await page.keyboard.press('Escape')
      await wait(300)
    },
  )
  await page.keyboard.press('Escape')
  await wait(300)

  /* ─────────────── 1a. 运行验算：进度对话框 → 自动三维云图 ─────────────── */
  await selectRibbonTab('steel')
  const runButton = ribbonButton('steel.run')
  await waitUntil(async () => (await runButton.getAttribute('aria-disabled')) === 'false', '求解后运行验算可用', 30000)
  // 只延迟响应，不改返回内容：用来观察进度对话框（接口本身就是一次返回）。
  await page.route('**/api/steel/run', async (route) => {
    await wait(2000)
    const response = await route.fetch()
    await route.fulfill({ response })
  })
  await runButton.click()
  await waitUntil(async () => (await page.locator('.bio-steel-progress').count()) === 1, '运行验算进度对话框', 15000)
  const progressText = await page.locator('.bio-steel-progress').innerText()
  expect(
    (await page.locator('.bio-steel-progress-title').innerText()).includes('正在验算'),
    'P333 运行验算先弹进度对话框',
  )
  expect(
    (await page.locator('.bio-steel-progress-track').getAttribute('aria-label')) === '验算进度（不确定）',
    'P333 进度条为不确定态（不伪造百分比）',
  )
  expect(progressText.includes('等待服务端返回'), 'P333 进度对话框如实说明接口无阶段事件')
  expect(progressText.includes('构件 3 根'), 'P333 进度对话框显示构件数', progressText.replace(/\n/g, ' | '))
  expect(/已用时间 \d+\.\d s/.test(progressText), 'P333 进度对话框显示已用时间')
  await waitUntil(
    async () => (await page.locator('.bio-toast').allTextContents()).join(' | ').includes('钢结构验算完成'),
    '钢验算完成 toast',
    120000,
  )
  const runToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(runToast.includes('钢结构验算完成'), 'P333 运行成功 toast 摘要', runToast.slice(0, 120))
  expect((await page.locator('.bio-steel-progress').count()) === 0, 'P333 完成后进度对话框自动关闭')
  expect((await page.locator('.bio-steel-dialog').count()) === 0, 'P333 运行验算不再自动弹结果对话框')
  const steelCloudStore = await waitUntil(async () => {
    const state = await readResultView()
    return state.resultView === 'resultColor' ? state : false
  }, 'P333 运行后自动三维 D/C 云图', 30000)
  expect(steelCloudStore.providerId === 'steel-utilization', 'P333 自动切三维 resultColor + steel-utilization provider', String(steelCloudStore.providerId))
  expect((await steelState())?.result != null, '钢结构验算结果已缓存')

  /* ─────────────── 1b. 结果对话框：4 页签、默认不取数 ─────────────── */
  await ribbonButton('steel.results').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog .bio-steel-tab').count()) === 4, '结果对话框页签', 15000)
  const resultsDialog = page.locator('.bio-steel-dialog')
  await wait(400)
  const dialogBox = await resultsDialog.boundingBox()
  expect(
    dialogBox !== null && Math.abs(dialogBox.width - 1280) <= 4,
    'P333 结果对话框宽 1280px',
    JSON.stringify(dialogBox),
  )
  const tabLabels = await resultsDialog.locator('.bio-steel-tab').allTextContents()
  expect(
    JSON.stringify(tabLabels) === JSON.stringify(['控制项', '结果表', 'D/C 统计', '体系/限制']),
    '结果对话框 控制项/结果表/D-C 统计/体系限制 四个页签',
    tabLabels.join(','),
  )
  expect(
    (await resultsDialog.locator('.bio-steel-tab', { hasText: 'D/C 云图' }).count()) === 0,
    'P333 结果对话框没有 D/C 云图页签',
  )
  expect(
    (await resultsDialog.locator('.bio-steel-tab.is-active').innerText()).includes('控制项'),
    'P333 打开默认停在「控制项」',
  )
  expect(
    (await resultsDialog.locator('.bio-steel-empty').innerText()).includes('点「查询」'),
    'P333 打开不取数：提示点「查询」后才加载',
  )
  expect((await resultsDialog.locator('tbody tr').count()) === 0, 'P333 打开时控制项表 0 行（懒加载）')
  const rightDuringDialog = await rightTabs()
  expect(
    !rightDuringDialog.some((text) => text.includes('钢结构')),
    '结果对话框打开时右栏仍无钢结构标签',
    rightDuringDialog.join(' / '),
  )

  const querySteel = async () => {
    await resultsDialog.getByRole('button', { name: '查询', exact: true }).click()
    await wait(500)
  }
  await querySteel()
  await waitUntil(async () => (await resultsDialog.locator('tbody tr').count()) === 3, '钢控制项 3 行', 15000)
  expect(true, 'P333 点「查询」后控制项表 3 行')
  expect(
    (await resultsDialog.locator('.bio-steel-pager').innerText()).includes('共 3 行'),
    'P333 控制项分页显示总行数',
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p308-steel-dialog.png` })

  await resultsDialog.locator('.bio-steel-tab', { hasText: '结果表' }).click()
  await wait(300)
  await querySteel()
  const steelTable = resultsDialog.locator('table[aria-rowcount]').first()
  await waitUntil(
    async () => Number((await steelTable.getAttribute('aria-rowcount')) ?? '0') === 43,
    '钢结果表 42 行',
    15000,
  )
  expect(true, '结果表 3×7×2=42 行（虚拟滚动按 aria-rowcount）')

  await resultsDialog.locator('.bio-steel-tab', { hasText: 'D/C 统计' }).click()
  await wait(300)
  await querySteel()
  await waitUntil(async () => (await resultsDialog.locator('.bio-steel-chart-point').count()) === 3, '钢 D/C 散点图', 15000)
  expect(true, 'P333 结果对话框有 D/C 统计（散点/柱状/直方图）')
  expect(
    (await resultsDialog.locator('.bio-steel-stat-card').allTextContents()).join('|').includes('均值'),
    'P333 D/C 统计显示均值/最大等卡片',
  )
  await resultsDialog.getByRole('button', { name: '柱状图', exact: true }).click()
  await wait(400)
  expect((await resultsDialog.locator('.bio-steel-chart-bar').count()) === 3, 'P333 柱状图 3 根')
  await resultsDialog.getByRole('button', { name: '直方图', exact: true }).click()
  await wait(400)
  expect((await resultsDialog.locator('.bio-steel-chart-bin').count()) > 0, 'P333 直方图有分桶')

  await resultsDialog.locator('.bio-steel-tab', { hasText: '体系/限制' }).click()
  await waitUntil(
    async () => (await resultsDialog.locator('.bio-steel-panel').last().innerText()).includes('层间位移'),
    '钢体系/限制页',
    15000,
  )
  expect(true, '体系/限制页显示层间位移提示')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p308-steel-cloud.png` })
  await closeDialog('.bio-steel-dialog', '关闭钢结构对话框')
  expect((await page.locator('.bio-steel-dialog').count()) === 0, '关闭对话框后无残留')
  expect((await page.locator('.bio-steel-panel').count()) === 0, '关闭后画布/右栏没有结果面板残留')

  /* ─────────────── 1c. 「D/C 云图」仍在 Ribbon，切三维视图 ─────────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
  })
  await waitUntil(async () => (await readResultView()).resultView === 'none', '先退出云图视图', 15000)
  await ribbonButton('steel.cloud').click()
  const cloudAgain = await waitUntil(async () => {
    const state = await readResultView()
    return state.resultView === 'resultColor' ? state : false
  }, '钢 D/C 云图切三维', 15000)
  expect(cloudAgain.providerId === 'steel-utilization', 'Ribbon「D/C 云图」切到三维 resultColor（不弹对话框）', String(cloudAgain.providerId))
  expect((await page.locator('.bio-steel-dialog').count()) === 0, '三维云图不弹结果对话框')

  // 导出报告已并入结果对话框，作为并列页签。
  await ribbonButton('steel.results').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog').count()) === 1, '结果对话框')
  await page.locator('.bio-steel-dialog .bio-steel-tab', { hasText: '导出报告' }).click()
  expect(
    (await page.locator('.bio-steel-dialog').innerText()).includes('Markdown'),
    '结果对话框「导出报告」页签支持 CSV/Markdown/HTML',
  )
  await closeDialog('.bio-steel-dialog', '关闭结果对话框')

  /* ─────────────── 2. 荷载页 previewCase 与结果 caseName 独立 ─────────────── */
  await bootWorkspace('portal-frame', '门式刚架夹具')
  await waitUntil(async () => {
    const state = await clientState()
    return state.documentCases.includes('恒载') && state.documentCases.includes('风载')
  }, '门式刚架文档（恒载/风载）', 30000)
  expect(true, '切回门式刚架夹具（恒载 / 风载）')
  await selectRibbonTab('analysis')
  await ribbonButton('struct.analysis.solve').click()
  await waitUntil(async () => {
    const state = await structState()
    return state?.run && state.stale === false
  }, '门式刚架求解', 90000)
  await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '门式刚架求解对话框关闭', 15000).catch(
    async () => {
      await page.keyboard.press('Escape')
      await wait(300)
    },
  )
  await page.keyboard.press('Escape')
  await wait(300)
  // 服务端 state 更新与浏览器 `bio:struct-solved` 落地是两条通道，后者可能
  // 晚一拍；等视口真的把当前工况写进 store 再断言，避免读成 null。
  await waitUntil(async () => (await clientState()).caseName !== null, '视口落地当前工况', 15000)
  const afterSolve = await clientState()
  expect(afterSolve.caseName === '恒载', '求解后结果当前工况 = 恒载（文档顺序）', String(afterSolve.caseName))
  expect(afterSolve.previewCaseName === null, '尚无预览工况（不冒充用户选择）')

  await selectRibbonTab('load')
  await ribbonButton('struct.load.display.point').click()
  await waitUntil(async () => ((await clientState()).load?.shown?.point ?? 0) > 0, '打开点荷载后画布有箭头')
  expect(((await clientState()).load?.shown?.point ?? 0) > 0, '打开点荷载：画布真的画出点荷载符号')

  // 荷载页下拉：恒载 → 风载
  await ribbonButton('struct.load.display.case').click()
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-menu-item[data-value="风载"]').count()) === 1, '荷载工况菜单')
  await page.locator('.bio-shell-ribbon-menu-item[data-value="风载"]').click()
  await waitUntil(async () => (await clientState()).previewCaseName === '风载', '预览工况写入')
  const afterPreview = await clientState()
  expect(afterPreview.previewCaseName === '风载', '荷载页下拉写 previewCaseName = 风载', String(afterPreview.previewCaseName))
  expect(afterPreview.caseName === '恒载', '切荷载显示工况**不改变**结果当前工况（caseName 仍恒载）', String(afterPreview.caseName))
  expect(
    afterPreview.load?.caseName === '风载',
    '画布荷载按预览工况风载展开（loadDiagnostics.caseName）',
    String(afterPreview.load?.caseName),
  )
  // 只看 caseName 不够（它是现算的）：方向分布必须也真的换成风载
  //（恒载 = 重力方向结点力；风载 = 全局 X 结点力），否则画布停在上一工况。
  await waitUntil(
    async () => {
      const state = await clientState()
      return state.load?.directions?.gravity === 0 && state.load?.directions?.global === 1
    },
    '画布荷载层按预览工况重建',
  )
  const previewDraw = await clientState()
  expect(
    previewDraw.load?.directions?.gravity === 0 && previewDraw.load?.directions?.global === 1,
    '切预览后画布真的重画为风载（方向分布 重力0/全局1）',
    JSON.stringify(previewDraw.load?.directions),
  )

  // 结果页下拉：切换结果工况，荷载预览不变
  await selectRibbonTab('result')
  await ribbonButton('struct.result.case').click()
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-menu-item[data-value="基本组合"]').count()) === 1,
    '结果工况菜单',
  )
  await page.locator('.bio-shell-ribbon-menu-item[data-value="基本组合"]').click()
  await waitUntil(async () => (await clientState()).caseName === '基本组合', '结果工况切换')
  const afterResultSwitch = await clientState()
  expect(afterResultSwitch.caseName === '基本组合', '结果页下拉切到基本组合')
  expect(
    afterResultSwitch.previewCaseName === '风载',
    '切结果工况**不改变**荷载预览工况',
    String(afterResultSwitch.previewCaseName),
  )
  expect(
    afterResultSwitch.load?.caseName === '风载',
    '画布荷载仍按风载预览（与结果工况解耦）',
    String(afterResultSwitch.load?.caseName),
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p308-preview-case.png` })

  // 刷新持久化：previewCaseName 进 localStorage，caseName 不持久化
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '刷新后外壳')
  await waitUntil(async () => {
    const state = await clientState()
    return state.documentCases.length > 0
  }, '刷新后文档就绪', 30000)
  const afterReload = await clientState()
  expect(afterReload.previewCaseName === '风载', '刷新后 previewCaseName 仍是风载（localStorage）', String(afterReload.previewCaseName))
  expect(afterReload.caseName !== '风载', '刷新后结果工况不来自预览偏好（两条状态不串联）', String(afterReload.caseName))

  // 旧偏好迁移：只有共用的 caseName 字段 → previewCaseName
  await page.evaluate(
    ({ key, value }) => localStorage.setItem(key, value),
    { key: DISPLAY_KEY, value: JSON.stringify({ displayMode: 'wire', caseName: '恒载' }) },
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '迁移后外壳')
  await waitUntil(async () => {
    const state = await clientState()
    return state.documentCases.length > 0
  }, '迁移后文档就绪', 30000)
  const migrated = await clientState()
  expect(migrated.previewCaseName === '恒载', '旧偏好 caseName → previewCaseName 迁移', String(migrated.previewCaseName))
  expect(migrated.displayCase === '恒载', '迁移后荷载显示用迁移值', String(migrated.displayCase))

  /* ─────────────── 3. STL 入口移除（modeling profile） ─────────────── */
  // 先离开页面再切 profile：切换期间服务端所有 `/api/*` 会临时 503
  //（`profile-switching`），停在页面上会收到预期内的资源错误，污染
  // "0 console error" 断言。切完再重新打开，口径更干净。
  const errorsBeforeSwitch = consoleErrors.splice(0)
  expect(
    errorsBeforeSwitch.length === 0,
    '钢结构 / 荷载预览段 0 console error',
    errorsBeforeSwitch.slice(0, 3).join(' | '),
  )
  await page.goto('about:blank')
  const switched = await postJson('/api/profile/switch', { profileId: 'modeling', confirm: true })
  expect(switched.status === 200, '切换到 modeling profile（三维 CAD）', switched.text.slice(0, 160))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').count()) === 1, 'CAD 外壳', 60000)
  await selectRibbonTab('file')
  await waitUntil(async () => (await ribbonButton('cad3d.import.step').count()) === 1, '文件页三维交换组')
  const cadIds = await page
    .locator('.bio-shell-ribbon-button')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.command).filter(Boolean))
  expect(!cadIds.includes('cad3d.import.stl'), 'Ribbon 无新增「导入 STL…」入口')
  expect(!cadIds.includes('cad3d.export.stl'), 'Ribbon 无新增「导出 STL…」入口')
  expect(cadIds.includes('cad3d.import.step'), 'STEP 导入入口保留')
  expect(cadIds.includes('cad3d.geo.import-3dm'), '3DM 入口保留')
  expect(cadIds.includes('cad3d.geo.export-dxf'), 'DXF 入口保留')
  const fileTabTexts = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  expect(fileTabTexts.length > 0, 'modeling profile Ribbon 已装配', fileTabTexts.join(','))
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p308-cad-exchange.png` })

  expect(pageExceptions.length === 0, '真机 0 pageerror', pageExceptions.slice(0, 3).join(' | '))
  // 专业切换期间服务端按设计对所有 `/api/*` 回 503（`profile-switching`），
  // 浏览器把资源失败记成 console error；这是预期内的，不混入"非预期错误"。
  const unexpectedConsole = consoleErrors.filter((text) => !text.includes('503 (Service Unavailable)'))
  expect(
    unexpectedConsole.length === 0,
    '0 非预期 console error（profile 切换 503 除外）',
    unexpectedConsole.slice(0, 3).join(' | '),
  )

  /* ── 写日志 ─────────────────────────────────────────────── */
  const pass = checks.filter((check) => check.pass).length
  note(`\n合计：${pass}/${checks.length} 通过`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}`).join('\n')}\n`,
    'utf8',
  )
  await browser.close()
  browser = null
  child.kill('SIGTERM')
  await wait(500)
  if (child.exitCode === null) child.kill('SIGKILL')
  exitCode = pass === checks.length ? 0 : 1
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  await browser?.close().catch(() => {})
  browser = null
  child.kill('SIGTERM')
  await wait(500)
  if (child.exitCode === null) child.kill('SIGKILL')
  exitCode = 1
}
process.exit(exitCode)
