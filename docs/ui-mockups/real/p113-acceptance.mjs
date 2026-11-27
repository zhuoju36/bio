/**
 * P113 真机验收：三维视口「显示 / 隐藏选中构件」。
 *
 * 用法（仓库根目录，先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p113-acceptance.mjs
 *
 * 端口：默认 **5199**；被占用时自动改用 **5189**（并行 worktree 把这两个都占住时
 * 再顺延 5179/5169/5159，绝不去抢别人的服务）。数据目录 `/tmp/p113-data`、工作区 `/tmp/p113-workspace`
 * 每次运行前清空——脚本自起服务、自清理，不碰仓库里的任何状态。
 *
 * ## 验收点（与任务书的 1–8 条一一对应）
 *
 *  1. 两条「瞬态」隐藏命令 + 显示全部：无选中/已全部隐藏时按钮禁用、鼠标
 *     悬停能看到原因；隐藏后 HUD 常驻「已隐藏 N 个构件」，显示全部后消失；
 *  2. 快捷键 `H` / `Shift+H` / `Shift+A` 与功能区命令等价（先核对无冲突：
 *     视口原有 M/W/F/1/2/3/Delete/Esc，宿主 F5/Ctrl+S/Ctrl+O/Ctrl+Z，均不占
 *     H/Shift+H/Shift+A）；
 *  3. 渲染：隐藏后画布像素真的变了（同机位前后截图），框选数量从 4 变 2、
 *     点选扫过整块画布选不到隐藏构件（HUD 不会出现「不可见但仍可编辑」）；
 *  4. 结果视图（变形）下同样生效：隐藏前后画布像素不同、HUD 计数一致；
 *  5. 模型树 / 构件表 / 文档**不隐藏**：构件仍 4 行、`/api/struct/state` 仍 4 根；
 *  6. 锁定态允许视图操作：锁定后用 `H` 隐藏成功，且期间 **0 条** `POST /api/struct/*`
 *     （隐藏纯视图状态，不写文档）；
 *  7. 选中被隐藏的构件时 HUD 给出「其中 N 个不可见但仍可编辑」（看不见但可编辑）。
 *
 * 截图：p113-01-selected.png / p113-02-hidden.png / p113-03-box-select.png /
 *       p113-04-result-view.png / p113-05-locked.png
 * 日志：p113-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p113-data'
const WORKSPACE_DIR = '/tmp/p113-workspace'
const LOG_PATH = resolve(HERE, 'p113-verify-log.txt')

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

/* ───────────────────── 端口：5199 优先，占用则 5189 ───────────────────── */

async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) })
    return false
  } catch {
    return true
  }
}

let PORT = Number(process.env.BIO_P113_PORT ?? 0)
if (!Number.isFinite(PORT) || PORT <= 0) {
  // 首选 5199；被占用则 5189。并行 worktree 可能把这两个都占着，再往后顺延
  // 几个空闲端口——绝不抢占/杀掉别人的服务（BIO_P113_PORT 可显式指定）。
  for (const candidate of [5199, 5189, 5179, 5169, 5159]) {
    if (await portFree(candidate)) {
      PORT = candidate
      break
    }
    note(`端口 ${candidate} 已被占用，换下一个`)
  }
}
if (!Number.isFinite(PORT) || PORT <= 0) {
  throw new Error('5199/5189/5179/5169/5159 都被占用：先停掉旧服务再复跑（不抢别人的服务）。')
}
const BASE = `http://127.0.0.1:${PORT}/`

/* ────────────────────────── 演示服务 ────────────────────────── */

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
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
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

async function postJson(path, body) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}/${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}/${path.replace(/^\//, '')}`)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()

  const consoleErrors = []
  const failedResponses = []
  /** 隐藏操作期间是否出现文档写请求（视图操作必须 0 写）。 */
  let structWrites = []
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/struct/')) structWrites.push(path)
  })
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  /* ──────────────────────────── 页面操作助手 ──────────────────────────── */

  const hudText = async () => (await page.locator('.bio-viewport-hud').first().innerText()).trim()
  const statusText = async () => (await page.locator('.bio-status-text').first().innerText()).trim()
  const toastText = async () => {
    const toast = page.locator('.bio-vtoast').first()
    if ((await toast.count()) === 0) return ''
    return (await toast.innerText()).trim()
  }
  const tab = async (name) => {
    await page.locator('[role="tab"]', { hasText: name }).first().click()
    await page.waitForTimeout(250)
  }
  const ariaDisabled = async (commandId) => {
    const button = page.locator(`[data-command="${commandId}"]`).first()
    if ((await button.count()) === 0) return null
    return button.getAttribute('aria-disabled')
  }
  const clickCommand = async (commandId) => {
    await page.locator(`[data-command="${commandId}"]`).first().click()
    await page.waitForTimeout(350)
  }
  const closeDialogs = async () => {
    for (let round = 0; round < 4; round += 1) {
      const close = page.locator('.bio-solve-close, .bio-dialog-close').last()
      if ((await close.count()) === 0) return
      await close.click().catch(() => {})
      await page.waitForTimeout(200)
    }
  }
  /**
   * 用**产品自己的跨包选择通道**一次性选中一组构件。
   *
   * 树是单选（工作台 store 的 selection 只有 kind/id），多选来自框选 / 画布
   * Shift 点选；要在验收里稳定钉住 "2 根" 而不是依赖相机像素，用
   * `bio:struct-select-request` 的集合形态（工作台"选中使用该截面的全部构件"
   * 走的就是这条真实通道）。之后所有断言仍然走真实视口/命令。
   */
  const selectMembers = async (ids) => {
    await page.evaluate((members) => {
      window.dispatchEvent(
        new CustomEvent('bio:struct-select-request', { detail: { members, id: members.at(-1) } }),
      )
    }, ids)
    await page.waitForTimeout(350)
  }
  const canvas = () => page.locator('.bio-viewport canvas').first()
  const canvasBox = async () => {
    const box = await canvas().boundingBox()
    if (box === null) throw new Error('画布不在可视区')
    return box
  }
  const canvasShot = async () => {
    const box = await canvasBox()
    return page.screenshot({ clip: box })
  }
  /** 交叉框选：从右下拖到左上（右→左 = crossing，碰到就选）。 */
  const boxSelectAll = async () => {
    const box = await canvasBox()
    const startX = box.x + box.width - 40
    const startY = box.y + box.height - 60
    const endX = box.x + 40
    const endY = box.y + 40
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move((startX + endX) / 2, (startY + endY) / 2, { steps: 6 })
    await page.mouse.move(endX, endY, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(350)
  }
  const screenshot = async (name) => {
    await page.waitForTimeout(250)
    await page.screenshot({ path: resolve(HERE, name) })
    note(`SCREENSHOT ${name}`)
  }
  const selectedMemberCount = (hud) => {
    // 只认选择摘要「已选 N 个构件」；框选回执里也有"N 个构件"，不能被它抢先匹配。
    const match = /已选\s*(\d+)\s*个构件/.exec(hud)
    return match === null ? null : Number(match[1])
  }

  /* ─────────────────────────── 打开页面 ─────────────────────────── */

  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        hud !== null &&
        !hud.textContent.includes('正在加载模型') &&
        document.querySelectorAll('[data-group-header]').length > 0
      )
    },
    null,
    { timeout: 120_000, polling: 150 },
  )
  // P7.7：模型树默认全部折叠；本文件多处按"4 根构件"数树行，先展开「框架」组。
  const membersHeaderForRows = page.locator('[data-group-header="members"]').first()
  if ((await membersHeaderForRows.count()) > 0) {
    const text = (await membersHeaderForRows.textContent()) ?? ''
    if (text.startsWith('▸')) await membersHeaderForRows.click({ force: true })
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.bio-slot-left .bio-tree-row[data-item-kind="member"]').length > 0,
    null,
    { timeout: 30_000, polling: 150 },
  )
  await page.waitForTimeout(1200)
  expect(true, '页面加载：门式刚架 4 构件进入工作台（树 / 画布就绪）')
  const hudInitial = await hudText()
  expect(hudInitial.includes('原始构架'), '首屏 HUD 显示「原始构架」（默认原始模型视图）', hudInitial)
  expect((await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').count()) === 4,
    '模型树：门式刚架 4 根构件')

  /* ────────────── ① 没有选中 / 没有隐藏：三条命令都该禁用 ────────────── */

  await tab('视图')
  expect(
    (await ariaDisabled('struct.view.hide-selected')) === 'true',
    '「隐藏选中」初始禁用（没有选中构件）',
    String(await ariaDisabled('struct.view.hide-selected')),
  )
  expect(
    (await ariaDisabled('struct.view.show-selected')) === 'true',
    '「显示选中」初始禁用（没有选中构件）',
  )
  expect(
    (await ariaDisabled('struct.view.show-all')) === 'true',
    '「显示全部」初始禁用（没有隐藏的构件）',
  )
  // 悬停能把 disabledReason 读出来（bio-ui 把它写进 title）。
  const hideTitle = await page
    .locator('[data-command="struct.view.hide-selected"]')
    .first()
    .getAttribute('title')
  expect(
    (hideTitle ?? '').includes('选中'),
    '「隐藏选中」禁用时 tooltip 指明"先选中构件"',
    hideTitle ?? '',
  )

  /* ────────────── ② 选中 2 根：命令可用、HUD 显示选择规模 ────────────── */

  // 先量一次"全可见"的框选基线：4 根都能框到（后面隐藏后再框，数量必须变 2）。
  await boxSelectAll()
  const hudBoxAll = await hudText()
  expect(selectedMemberCount(hudBoxAll) === 4, '框选基线：全可见时框到 4 个构件', hudBoxAll)
  await page.keyboard.press('Escape')
  // 框选回执（"交叉选择 · 选中 4 个构件"）4 秒后自动消失；等它走了再截图，
  // 否则 HUD 里会同时挂着两套计数。
  await page.waitForFunction(
    () => !(document.querySelector('.bio-viewport-hud')?.textContent ?? '').includes('交叉选择'),
    null,
    { timeout: 8_000, polling: 200 },
  )

  await selectMembers([1, 2])
  const hudSelected = await hudText()
  expect(selectedMemberCount(hudSelected) === 2, '选中 2 根构件（HUD 显示已选 2 个构件）', hudSelected)
  expect((await ariaDisabled('struct.view.hide-selected')) === 'false', '选中后「隐藏选中」变为可用')
  expect(
    (await ariaDisabled('struct.view.show-selected')) === 'true',
    '选中项都未隐藏时「显示选中」仍禁用',
  )
  const canvasBeforeHide = await canvasShot()
  await screenshot('p113-01-selected.png')

  /* ────────────── ③ H 隐藏：HUD 计数 + 提示 + 画布像素变化 ────────────── */

  await page.keyboard.press('h')
  await page.waitForTimeout(450)
  const toastHidden = await toastText()
  const hudHidden = await hudText()
  expect(toastHidden.includes('已隐藏 2 个构件'), '按 H 的 toast 回执「已隐藏 2 个构件」', toastHidden)
  expect(hudHidden.includes('已隐藏 2 个构件'), 'HUD 常驻「已隐藏 2 个构件」', hudHidden)
  expect(
    hudHidden.includes('其中 2 个不可见但仍可编辑'),
    '选中项含隐藏构件时 HUD 提示"不可见但仍可编辑"',
    hudHidden,
  )
  const canvasAfterHide = await canvasShot()
  expect(
    canvasBeforeHide.length > 0 && !canvasBeforeHide.equals(canvasAfterHide),
    '隐藏后画布像素确实变了（视口对象消失，不是只改 HUD 文案）',
    `${canvasBeforeHide.length} → ${canvasAfterHide.length} bytes`,
  )
  expect(
    (await ariaDisabled('struct.view.hide-selected')) === 'true',
    '选中项已全部隐藏后「隐藏选中」重新禁用',
  )
  expect((await ariaDisabled('struct.view.show-selected')) === 'false', '「显示选中」随隐藏变为可用')
  expect((await ariaDisabled('struct.view.show-all')) === 'false', '「显示全部」随隐藏变为可用')
  await screenshot('p113-02-hidden.png')

  /* ────────────── ④ 框选 / 点选都选不到隐藏构件 ────────────── */

  // 先清掉选中，避免框选回执与"隐藏提示"混在一起；隐藏状态保持（2 根）。
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  await boxSelectAll()
  const hudBoxedAfter = await hudText()
  expect(
    selectedMemberCount(hudBoxedAfter) === 2,
    '隐藏 2 根后再框选：只能框到 2 根（隐藏构件不参与框选）',
    hudBoxedAfter,
  )
  await screenshot('p113-03-box-select.png')

  // 点选扫描：画布网格上点一圈，任何时候都不该选中隐藏构件（选中了就会出
  // 现"HUD 不可见但仍可编辑"的提示）。避开放置 gizmo 的右下角。
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  const box = await canvasBox()
  let hiddenPicked = 0
  let clicks = 0
  for (let row = 1; row <= 3; row += 1) {
    for (let col = 1; col <= 5; col += 1) {
      await page.mouse.click(box.x + (box.width * col) / 6, box.y + (box.height * row) / 4)
      await page.waitForTimeout(90)
      clicks += 1
      const hud = await hudText()
      if (hud.includes('不可见但仍可编辑')) hiddenPicked += 1
    }
  }
  expect(
    hiddenPicked === 0,
    `点选扫描 ${clicks} 个画布位置：从未选中隐藏构件（看不见也点不到）`,
    `命中隐藏 ${hiddenPicked} 次`,
  )

  /* ────────────── ⑤ Shift+H 显示选中、功能区命令等价 ────────────── */

  await selectMembers([1, 2])
  await page.keyboard.press('Shift+H')
  await page.waitForTimeout(400)
  const toastShown = await toastText()
  const hudShown = await hudText()
  expect(toastShown.includes('已显示 2 个构件'), 'Shift+H 的 toast 回执「已显示 2 个构件」', toastShown)
  expect(!hudShown.includes('已隐藏'), 'Shift+H 后 HUD 的隐藏计数消失', hudShown)
  expect(
    (await ariaDisabled('struct.view.show-all')) === 'true',
    '显示全部后「显示全部」重新禁用（没有隐藏项）',
  )

  // 功能区命令与快捷键等价：点「隐藏选中」→ 顶部 toast 回执；再点「显示全部」。
  // P7.13：视图页命令的信息回执从 32px 提示条改到画布顶部 `.bio-vtoast`。
  await selectMembers([1, 3])
  await clickCommand('struct.view.hide-selected')
  const promptHide = await toastText()
  expect(promptHide.includes('已隐藏 2 个构件'), '功能区「隐藏选中」顶部 toast 回执', promptHide)
  expect((await hudText()).includes('已隐藏 2 个构件'), '功能区隐藏与 H 键写同一份隐藏集合')
  await clickCommand('struct.view.show-all')
  const promptShowAll = await toastText()
  expect(
    promptShowAll.includes('已显示全部构件（2 个）'),
    '功能区「显示全部」顶部 toast 回执',
    promptShowAll,
  )
  expect(!(await hudText()).includes('已隐藏'), '显示全部后 HUD 隐藏计数消失')

  /* ────────────── ⑥ 模型树 / 构件表 / 文档不隐藏 ────────────── */

  await selectMembers([1, 2])
  await page.keyboard.press('h')
  await page.waitForTimeout(350)
  const stateWhileHidden = await getJson('api/struct/state')
  const documentMembers = stateWhileHidden.json?.document?.members
  expect(
    Array.isArray(documentMembers) && documentMembers.length === 4,
    '隐藏不影响文档：/api/struct/state 仍是 4 根构件',
    `members=${Array.isArray(documentMembers) ? documentMembers.length : 'n/a'}`,
  )
  expect(
    (await page.locator('.bio-slot-left .bio-tree-row[data-item-kind="member"]').count()) === 4,
    '隐藏不影响模型树：仍列出 4 根构件',
  )
  await page.locator('.bio-table-tab[data-tab="members"]').first().click()
  await page.waitForTimeout(350)
  const memberRows = await page.locator('tr[data-row-kind="member"]').count()
  expect(memberRows === 4, '隐藏不影响构件表：仍 4 行', `rows=${memberRows}`)

  /* ────────────── ⑦ 结果视图（变形）下同样生效 ────────────── */

  await tab('分析')
  await clickCommand('struct.analysis.solve')
  // P7.15：无 warning 的求解成功后求解对话框自动关闭、切「结果」页。所以
  // 等到对话框关闭 + 状态栏求解状态项收口（完成/失败），不再读对话框 chip。
  await page
    .waitForSelector('.bio-solve-dialog', { state: 'detached', timeout: 180_000 })
    .catch(() => {})
  await page.waitForFunction(
    () => {
      const item = document.querySelector(
        '.bio-status-item[data-command="struct.analysis.status"]',
      )
      return item !== null && /求解完成|求解失败/.test(item.textContent ?? '')
    },
    null,
    { timeout: 180_000, polling: 150 },
  )
  const solveChip = (
    await page
      .locator('.bio-status-item[data-command="struct.analysis.status"]')
      .first()
      .innerText()
  ).trim()
  expect(/完成/.test(solveChip), '夹具：门式刚架求解完成（用于变形视图）', solveChip)
  await closeDialogs()
  await page.waitForTimeout(600)

  await tab('结果')
  await clickCommand('struct.result.deformation')
  await page.waitForTimeout(900)
  const hudDeformation = await hudText()
  expect(hudDeformation.includes('变形'), '结果视图：切到变形（HUD 出现变形图例）', hudDeformation)

  // 先清掉上一步留下的隐藏（结果视图的对比要从"全部可见"开始）。
  await page.keyboard.press('Shift+A')
  await page.waitForTimeout(400)
  expect(!(await hudText()).includes('已隐藏'), '结果视图：先显示全部，作为隐藏前基线')

  await selectMembers([1, 2])
  const resultBeforeHide = await canvasShot()
  await page.keyboard.press('h')
  await page.waitForTimeout(600)
  const hudResultHidden = await hudText()
  const resultAfterHide = await canvasShot()
  expect(
    hudResultHidden.includes('已隐藏 2 个构件'),
    '结果视图下隐藏同样生效（HUD 计数一致）',
    hudResultHidden,
  )
  expect(
    resultBeforeHide.length > 0 && !resultBeforeHide.equals(resultAfterHide),
    '结果视图下隐藏后画布像素确实变了（变形图按隐藏集合过滤）',
    `${resultBeforeHide.length} → ${resultAfterHide.length} bytes`,
  )
  await screenshot('p113-04-result-view.png')
  await page.keyboard.press('Shift+A')
  await page.waitForTimeout(500)
  expect(!(await hudText()).includes('已隐藏'), '结果视图下 Shift+A 显示全部，HUD 计数消失')

  /* ────────────── ⑧ 锁定态允许视图操作（0 条文档写请求） ────────────── */

  // 求解成功会自动锁模型（P104 契约）；这里不盲目点「锁定模型」——在已锁定
  // 状态下点它反而会弹「解锁并删除结果」的确认框，把截图弄脏。只在确实未锁
  // 时先锁一次。
  await tab('建模')
  if (!(await statusText()).includes('模型已锁定')) {
    await clickCommand('struct.model.toggle-lock')
  }
  await page.waitForFunction(
    () => (document.querySelector('.bio-status-text')?.textContent ?? '').includes('模型已锁定'),
    null,
    { timeout: 20_000, polling: 150 },
  )
  expect(true, '锁定态：状态栏提示「模型已锁定」（求解后自动锁）')

  await tab('视图')
  await selectMembers([1, 2])
  structWrites = []
  await page.keyboard.press('h')
  await page.waitForTimeout(400)
  expect(
    (await hudText()).includes('已隐藏 2 个构件'),
    '锁定态下 H 键仍能隐藏（视图操作不被锁禁止）',
    await hudText(),
  )
  expect(
    structWrites.length === 0,
    '隐藏只改视图状态：期间 0 条 POST /api/struct/*（不写文档）',
    structWrites.join(', '),
  )
  await screenshot('p113-05-locked.png')
  await page.keyboard.press('Shift+A')
  await page.waitForTimeout(350)
  expect(!(await hudText()).includes('已隐藏'), '锁定态下 Shift+A 也能显示全部')

  /* ────────────── ⑨ 控制台 / 网络 ────────────── */

  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !text.includes('Failed to load resource: the server responded with a status of 400'),
  )
  const unexpectedResponses = failedResponses.filter((line) => !line.startsWith('400 '))
  expect(
    unexpectedConsoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error（含网络 4xx/5xx）',
    [...unexpectedConsoleErrors, ...unexpectedResponses].join(' | ').slice(0, 800),
  )

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
