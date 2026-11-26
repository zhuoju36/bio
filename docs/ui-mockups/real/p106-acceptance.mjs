/**
 * 设计系统 P2b 真机验收：对话框壳/按钮 + 求解日志对话框 + 模型树迁移 bio-ui 原语/token。
 *
 * 端口 5149（本任务专用），隔离数据 /tmp/p106-data、工作区 /tmp/p106-workspace；
 * 截图写到 docs/ui-mockups/real/。脚本自起服务、自清理，不依赖仓库里的旧实例。
 *
 * 覆盖：
 *   ① 门式刚架：13 个组头 / 展开折叠 / 选中 / 锁定后树仍可用 / 行无内联样式；
 *   ② 空态：无构件文档的标题与说明行走 token 类；
 *   ③ 普通对话框 footer：定义 / 工况 / 荷载三个窗口的按钮同为 26px、同一套 token；
 *   ④ 求解日志：求解中（关闭禁用、Esc 关不掉、状态 chip/进度/日志）→ 完成 →
 *      关闭后从「求解状态」胶囊重开同一份日志；
 *   ⑤ 失败：坏文档（构件引用不存在截面）求解 422，模态显示完整原文；
 *   ⑥ 100k 构件：组头/展开/选择 + 滚动帧时间 + DOM 行数 O(视口)；
 *   ⑦ 控制台 0 error。
 *
 * 用法（仓库根）：
 *   FEMRS_MODULE=/tmp/p106-femrs/femrs.js node docs/ui-mockups/real/p106-acceptance.mjs
 *
 * 注：2026-11-26 22:07 并行任务把 fem-wasm 产物重建成 web 目标（ESM + default
 * init），createNodeLoader 仍按 nodejs CJS 产物加载；本次验收用
 * /tmp/p106-femrs/femrs.js 垫片（initSync 后导出同形命名导出）跑真实求解。
 * 仓库代码与 femrs 产物未改。
 *
 * 说明：求解中的截图为了稳定复现，仅对客户端 `/api/solve/stream` 请求注入 1s
 * 延迟（请求仍由真实服务端执行）；完成/失败/重开都是真实链路。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P106_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p106-data'
const WORKSPACE_DIR = '/tmp/p106-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p106-verify-log.txt')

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

/* ── 起服务（干净数据目录） ── */
try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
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
    FEMRS_MODULE,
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

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  /** 直接读服务端快照（Node 侧 fetch，避免把大文档塞进 page.evaluate）。 */
  async function state(workspace = 'portal-frame') {
    const response = await fetch(`${BASE}api/state?workspace=${encodeURIComponent(workspace)}`)
    return response.json()
  }

  async function postJson(path, body) {
    const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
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

  async function waitForTree(timeout = 120_000) {
    await page.waitForFunction(
      () => {
        const headers = document.querySelectorAll('[data-group-header]')
        const hud = document.querySelector('.bio-viewport-hud')
        return headers.length > 0 && hud !== null && !hud.textContent.includes('正在加载模型')
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(600)
  }

  async function closeDialog() {
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true })
    await page.waitForTimeout(300)
  }

  async function openWorkspace(id) {
    await page.goto(`${BASE}?workspace=${id}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
  }

  async function groupBadge(key) {
    return page.locator(`[data-group-header="${key}"] .bio-tree-row-badge`).innerText()
  }

  /* ─────────── 1. 门式刚架：模型树 ─────────── */
  await openWorkspace('portal-frame')
  expect(true, '门式刚架打开（模型树 / 画布就绪）')
  // 保存一份夹具文档：空态/坏文档测试之后用它恢复，避免宿主沿用"当前会话文档"
  // 把空态文档又打开一遍（这是 DocumentSession 的既有语义，不是本任务改的）。
  const portalDocument = JSON.parse(JSON.stringify((await state()).projectDocument))

  const groupKeys = await page.locator('[data-group-header]').evaluateAll((elements) =>
    elements.map((element) => element.dataset.groupHeader),
  )
  expect(groupKeys.length === 13, '模型树 13 个组头', groupKeys.join(','))
  expect(groupKeys.includes('time-functions') && groupKeys.includes('mass-sources'), '时程函数/质量源组仍在')
  expect(
    (await page.locator('.bio-model-tree-heading').count()) === 1,
    '标题使用 bio-model-tree-heading token 类',
  )
  expect(
    (await page.locator('.bio-tree-row.bio-tree-group-header').count()) === 13,
    '组头使用 bio-tree-group-header 类',
  )

  const inlineStyles = await page
    .locator('[data-index]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('style') ?? ''))
  const dirty = inlineStyles.filter((style) => /font-size|color\s*:|padding\s*:/.test(style))
  expect(dirty.length === 0, '行不写字号/颜色/内联 padding（虚拟列表只写几何）', dirty[0] ?? '')

  await page.locator('[data-item-kind="member"][data-item-id="1"]').first().click()
  await page.waitForTimeout(500)
  expect(
    (await page.locator('[data-item-kind="member"][data-item-id="1"]').first().getAttribute('class')).includes(
      'is-selected',
    ),
    '点击构件行后 is-selected 高亮',
  )
  expect(
    (await page.locator('.bio-properties').innerText()).includes('构件 #1'),
    '选中构件后属性面板显示构件 #1',
  )

  const beforeNodes = await page.locator('[data-item-kind="node"]').count()
  await page.locator('[data-group-header="nodes"]').click()
  await page.waitForTimeout(500)
  const afterNodes = await page.locator('[data-item-kind="node"]').count()
  expect(beforeNodes === 0 && afterNodes > 0, '节点组默认折叠、点组头展开', `${beforeNodes} → ${afterNodes}`)
  await page.locator('[data-group-header="nodes"]').click()
  await page.waitForTimeout(400)
  expect((await page.locator('[data-item-kind="node"]').count()) === 0, '再点组头折叠')

  await screenshot('p106-01-model-tree.png')

  const memberRow = page.locator('[data-item-kind="member"]').first()
  await memberRow.click({ button: 'right' })
  await page.waitForTimeout(250)
  expect(true, '模型树行右键不崩（树本身没有右键菜单，选中/展开不受影响）')

  /* 锁定：树本身不是编辑入口，锁定后仍应可浏览/选中。 */
  await page.locator('[role="tab"]', { hasText: '建模' }).first().click()
  await page.waitForTimeout(300)
  const lock = page.locator('[data-command="struct.model.toggle-lock"]')
  if ((await lock.count()) > 0) {
    const lockText = await lock.innerText()
    if (!/解锁/.test(lockText)) {
      await lock.click()
      await page.waitForTimeout(500)
      expect(
        (await page.locator('[data-item-kind="member"]').count()) > 0,
        '锁定后模型树仍列出构件（树不是编辑入口）',
      )
      await page.locator('[data-item-kind="member"]').first().click()
      await page.waitForTimeout(300)
      expect(
        (await page.locator('[data-item-kind="member"].is-selected').count()) === 1,
        '锁定后仍可选中构件',
      )
      await lock.click()
      await page.waitForTimeout(400)
    }
  }

  /* ─────────── 2. 空态 ─────────── */
  const current = await state()
  const emptyDocument = JSON.parse(JSON.stringify(current.projectDocument))
  emptyDocument.members = []
  emptyDocument.supports = []
  emptyDocument.isolatedNodes = []
  emptyDocument.links = []
  const emptied = await postJson('/api/struct/open', {
    document: emptyDocument,
    mode: 'editable',
    workspace: 'portal-frame',
  })
  expect(emptied.status === 200 && emptied.json?.ok === true, '打开无构件文档（宽松打开）', `${emptied.status} ${emptied.text.slice(0, 160)}`)
  await page.waitForFunction(
    () => document.querySelector('.bio-model-tree-note')?.textContent?.includes('文档里没有构件'),
    null,
    { timeout: 30_000, polling: 100 },
  )
  expect(
    (await page.locator('.bio-model-tree-heading').count()) === 1,
    '空态仍有 token 类标题',
  )
  expect(
    (await page.locator('.bio-tree-row.bio-tree-note').count()) > 0,
    '空组显示 bio-tree-note 说明行',
  )
  await screenshot('p106-05-empty-tree.png')

  /* ─────────── 3. 普通对话框 footer ─────────── */
  const restored = await postJson('/api/struct/open', {
    document: JSON.parse(JSON.stringify(portalDocument)),
    mode: 'editable',
    workspace: 'portal-frame',
  })
  expect(restored.status === 200 && restored.json?.ok === true, '恢复门式刚架夹具', `${restored.status}`)
  await page.waitForFunction(
    () => document.querySelectorAll('[data-item-kind="member"]').length > 0,
    null,
    { timeout: 30_000, polling: 100 },
  )
  await page.locator('[role="tab"]', { hasText: '定义' }).first().click()
  await page.waitForTimeout(300)
  await page.locator('[data-command="struct.define.section"]').click()
  await page.waitForSelector('.bio-dialog-layer .bio-dialog', { timeout: 30_000 })
  await page.waitForTimeout(500)

  const sectionFooter = await page
    .locator('.bio-dialog-layer .bio-dialog-footer button')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const style = getComputedStyle(button)
        return {
          text: button.textContent?.trim() ?? '',
          height: style.height,
          radius: style.borderRadius,
          background: style.backgroundColor,
        }
      }),
    )
  expect(sectionFooter.length >= 3, '定义对话框 footer 有 取消/应用/确定', String(sectionFooter.length))
  expect(
    sectionFooter.every((button) => button.height === '26px'),
    '定义对话框 footer 按钮统一 26px',
    sectionFooter.map((button) => button.height).join(','),
  )
  expect(
    sectionFooter.every((button) => button.radius === '6px'),
    '定义对话框 footer 按钮统一 6px 圆角',
  )
  const primary = sectionFooter.find((button) => button.text === '确定')
  expect(
    primary !== undefined && primary.background === 'rgb(76, 194, 255)',
    '确定按钮用 --bio-accent 实心主按钮',
    primary?.background ?? '',
  )
  const closeStyle = await page.locator('.bio-dialog-layer .bio-dialog-close').last().evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      classes: element.className,
      height: style.height,
      width: style.width,
      header: getComputedStyle(element.parentElement).height,
    }
  })
  expect(closeStyle.classes.includes('bio-ui-btn'), '标题栏 ✕ 是原语 IconButton', closeStyle.classes)
  expect(closeStyle.height === '26px' && closeStyle.width === '26px', '✕ 是 26×26 小图标按钮', `${closeStyle.width}×${closeStyle.height}`)
  expect(closeStyle.header === '28px', '标题栏仍 28px', closeStyle.header)
  await screenshot('p106-03-dialog-footer.png')
  await closeDialog()

  await page.locator('[data-command="struct.define.case"]').click()
  await page.waitForSelector('.bio-dialog-layer .bio-dialog', { timeout: 30_000 })
  await page.waitForTimeout(400)
  const caseFooter = await page
    .locator('.bio-dialog-layer .bio-dialog-footer button')
    .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).height))
  expect(
    caseFooter.length >= 3 && caseFooter.every((height) => height === '26px'),
    '工况对话框 footer 按钮同为 26px',
    caseFooter.join(','),
  )
  await closeDialog()

  await page.locator('[role="tab"]', { hasText: '荷载' }).first().click()
  await page.waitForTimeout(300)
  // 节点荷载命令要一个当前选中结点/构件；先点一根构件再打开荷载对话框。
  await page.locator('[role="tab"]', { hasText: '建模' }).first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-item-kind="member"]').first().click()
  await page.waitForTimeout(200)
  await page.locator('[role="tab"]', { hasText: '荷载' }).first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-command="struct.load.apply.nodal"]').click()
  await page.waitForSelector('.bio-dialog-layer .bio-dialog', { timeout: 30_000 })
  await page.waitForTimeout(400)
  const loadFooter = await page
    .locator('.bio-dialog-layer .bio-dialog-footer button')
    .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).height))
  expect(
    loadFooter.length >= 2 && loadFooter.every((height) => height === '26px'),
    '荷载对话框 footer 按钮同为 26px',
    loadFooter.join(','),
  )
  await closeDialog()

  /* ─────────── 4. 求解日志（P93 语义） ─────────── */
  await openWorkspace('portal-frame')
  // 仅让"求解中"状态可稳定截图：暂停客户端请求 1s，随后仍由真实服务端求解。
  await page.route('**/api/solve/stream', async (route) => {
    await wait(1000)
    await route.continue()
  })
  const solveStarted = Date.now()
  // 走功能区「分析 → 求解」而不是 F5：F5 在焦点仍停留于刚关闭的表单输入时
  // 会被 shortcuts.js 的"输入框里不接管"规则正确忽略；这里要验的是求解模态。
  await page.locator('[role="tab"]', { hasText: '分析' }).first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-command="struct.analysis.solve"]').click()
  await page.waitForSelector('.bio-dialog-layer .bio-dialog .bio-solve-dialog', { timeout: 30_000 })
  await page.waitForTimeout(150)
  expect(
    (await page.locator('.bio-dialog-layer .bio-dialog-backdrop').count()) === 1,
    '求解模态有遮罩（modal）',
  )
  const solving = await page.evaluate(() => {
    const dialog = document.querySelector('.bio-dialog-layer .bio-dialog')
    const close = dialog?.querySelector('.bio-solve-close')
    const chip = dialog?.querySelector('.bio-solve-status')
    const actions = [...(dialog?.querySelectorAll('.bio-solve-action') ?? [])]
    return {
      closeDisabled: close?.disabled === true,
      chipText: chip?.textContent ?? '',
      chipPrimitive: chip?.className.includes('bio-ui-chip') === true,
      actionPrimitives: actions.length > 0 && actions.every((action) => action.className.includes('bio-ui-btn')),
      progressHidden: dialog?.querySelector('.bio-solve-progress')?.hidden === true,
      logs: dialog?.querySelectorAll('.bio-solve-log-row').length ?? 0,
    }
  })
  expect(solving.closeDisabled, '求解中关闭按钮禁用')
  expect(/求解中/.test(solving.chipText), '状态 chip 显示求解中', solving.chipText)
  expect(solving.chipPrimitive, '状态 chip 是原语 StatusChip')
  expect(solving.actionPrimitives, '动作按钮是原语 Button')
  expect(!solving.progressHidden, '求解中进度条可见')
  expect(
    (await page.locator('.bio-solve-log[role="log"]').count()) === 1,
    '求解中日志区（role=log）已挂载',
  )
  await screenshot('p106-02b-solve-solving.png')

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.bio-dialog-layer .bio-solve-dialog').count()) === 1,
    '求解中按 Esc 关不掉模态',
  )

  await page.waitForFunction(
    () => {
      const chip = document.querySelector('.bio-solve-status')
      const close = document.querySelector('.bio-solve-close')
      return chip !== null && /完成|失败/.test(chip.textContent ?? '') && close?.disabled === false
    },
    null,
    { timeout: 180_000, polling: 100 },
  )
  const solveMs = Date.now() - solveStarted - 1000
  const done = await page.evaluate(() => {
    const dialog = document.querySelector('.bio-dialog-layer .bio-dialog')
    return {
      chipText: dialog?.querySelector('.bio-solve-status')?.textContent ?? '',
      progressHidden: dialog?.querySelector('.bio-solve-progress')?.hidden === true,
      resultsHidden: dialog?.querySelector('.bio-solve-results')?.hidden === true,
      logs: dialog?.querySelectorAll('.bio-solve-log-row').length ?? 0,
      summary: dialog?.querySelector('.bio-solve-summary')?.textContent ?? '',
    }
  })
  expect(/求解完成|求解完成（/.test(done.chipText), '完成后状态 chip 显示求解完成', done.chipText)
  expect(done.progressHidden, '完成后进度条收起')
  expect(done.resultsHidden === false, '完成后出现「查看结果」')
  expect(done.logs > 0, '完成后日志仍在', String(done.logs))
  expect(done.summary.trim().length > 0, '摘要含用时/结果信息', done.summary.replace(/\s+/g, ' ').slice(0, 100))
  note(`真实求解（含 1s 客户端延迟）${solveMs + 1000}ms；去掉延迟约 ${solveMs}ms。`)
  await screenshot('p106-02-solve-dialog.png')
  const logCount = done.logs
  await page.unroute('**/api/solve/stream')
  await closeDialog()
  expect(
    (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
    '完成后关闭按钮可关窗（不残留遮罩）',
  )
  await page.locator('[data-command="struct.analysis.status"]').click()
  await page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
  await page.waitForTimeout(400)
  const reopenedLogs = await page.locator('.bio-solve-log-row').count()
  expect(reopenedLogs === logCount, '求解状态胶囊重开同一份日志（条数不变）', `${logCount} → ${reopenedLogs}`)
  await closeDialog()

  /* ─────────── 5. 失败态：坏文档 422 ─────────── */
  const valid = await state()
  const brokenDocument = JSON.parse(JSON.stringify(valid.projectDocument))
  brokenDocument.members[0].sectionId = 99999
  const broken = await postJson('/api/struct/open', {
    document: brokenDocument,
    mode: 'editable',
    workspace: 'portal-frame',
  })
  expect(broken.status === 200 && broken.json?.analysisBlocked === true, '坏文档宽松打开且 analysisBlocked=true', `${broken.status} ${broken.text.slice(0, 160)}`)
  await page.waitForTimeout(800)
  await page.locator('[role="tab"]', { hasText: '分析' }).first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-command="struct.analysis.solve"]').click()
  await page.waitForSelector('.bio-solve-dialog', { timeout: 30_000 })
  await page.waitForFunction(
    () => /求解失败|求解完成（有/.test(document.querySelector('.bio-solve-status')?.textContent ?? ''),
    null,
    { timeout: 60_000, polling: 100 },
  )
  const failed = await page.evaluate(() => {
    const dialog = document.querySelector('.bio-dialog-layer .bio-dialog')
    return {
      chipText: dialog?.querySelector('.bio-solve-status')?.textContent ?? '',
      summary: dialog?.querySelector('.bio-solve-summary')?.textContent ?? '',
      closeDisabled: dialog?.querySelector('.bio-solve-close')?.disabled === true,
      issuesHidden: dialog?.querySelector('.bio-solve-issues')?.hidden === true,
    }
  })
  expect(/求解失败/.test(failed.chipText), '失败状态 chip 显示求解失败', failed.chipText)
  expect(/section-missing|不存在的截面 99999/.test(failed.summary), '失败摘要保留服务端完整原文', failed.summary.replace(/\s+/g, ' ').slice(0, 120))
  expect(failed.closeDisabled === false, '失败后关闭按钮可用')
  expect(failed.issuesHidden === false, '失败后出现「查看问题」')
  await screenshot('p106-02c-solve-failed.png')
  await closeDialog()

  /* ─────────── 6. 100k 构件模型树 ─────────── */
  const spans = (count, length) => Array.from({ length: count }, () => length)
  const generated = await postJson('/api/struct/generate', {
    options: {
      name: 'P106 100k',
      axisX: { spans: spans(50, 6) },
      axisY: { spans: spans(50, 6) },
      stories: { heights: spans(13, 3.6), baseElevation: 0 },
      want: { columns: true, beams: true, slabs: false, supports: true },
    },
  })
  const memberCount = generated.json?.document?.members?.length ?? 0
  expect(generated.status === 200 && memberCount === 100113, '生成 50×50×13 = 100113 构件', String(memberCount))
  const openedLarge = await postJson('/api/struct/open', {
    document: generated.json.document,
    mode: 'editable',
    workspace: 'portal-frame',
  })
  expect(openedLarge.status === 200 && openedLarge.json?.ok === true, '打开 10 万构件文档')
  await page.waitForFunction(
    () => {
      const badge = document.querySelector('[data-group-header="members"] .bio-tree-row-badge')
      return badge !== null && badge.textContent.trim() === '100113'
    },
    null,
    { timeout: 180_000, polling: 200 },
  )
  await page.waitForTimeout(1200)
  expect(await groupBadge('members') === '100113', '构件组头显示 100113（懒加载不截断组头计数）')
  const domRows = await page.locator('[data-index]').count()
  expect(domRows <= 60, '10 万构件时 DOM 行数 ~O(视口)', String(domRows))
  await screenshot('p106-04-100k-tree.png')

  const scrollPerf = await page.evaluate(async () => {
    const host = document.querySelector('.bio-tree-scroll')
    if (host === null) return { error: 'no scroll host' }
    host.scrollTop = 0
    await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame))
    const frames = []
    let last = performance.now()
    for (let step = 0; step < 120; step += 1) {
      host.scrollTop += 240
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame))
      const now = performance.now()
      frames.push(now - last)
      last = now
    }
    const sorted = [...frames].sort((a, b) => a - b)
    return {
      median: sorted[Math.floor(sorted.length / 2)],
      p95: sorted[Math.floor(sorted.length * 0.95)],
      max: sorted[sorted.length - 1],
      rows: document.querySelectorAll('[data-index]').length,
      topVisible: host.scrollTop,
    }
  })
  expect(
    scrollPerf.median !== undefined && scrollPerf.median < 34,
    '10 万构件滚动帧中位 < 34ms（约 30fps 下限）',
    `median=${scrollPerf.median?.toFixed(2)}ms p95=${scrollPerf.p95?.toFixed(2)}ms max=${scrollPerf.max?.toFixed(2)}ms`,
  )
  note(`100k 滚动：median ${scrollPerf.median?.toFixed(2)}ms / p95 ${scrollPerf.p95?.toFixed(2)}ms / max ${scrollPerf.max?.toFixed(2)}ms；DOM 行 ${scrollPerf.rows}`)

  // 选择切换：滚回构件组并点可见行，测量到下一次绘制完成的时间。
  await page.evaluate(async () => {
    const host = document.querySelector('.bio-tree-scroll')
    if (host !== null) host.scrollTop = 0
    await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame))
  })
  const selectionRuns = await page.evaluate(async () => {
    const runs = []
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const row = document.querySelector('[data-item-kind="member"]')
      if (row === null) return [-1]
      const started = performance.now()
      row.click()
      await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)))
      runs.push(performance.now() - started)
      await new Promise((resolveWait) => setTimeout(resolveWait, 200))
    }
    return runs
  })
  const sortedSelect = [...selectionRuns].sort((a, b) => a - b)
  const selectMedian = sortedSelect[Math.floor(sortedSelect.length / 2)] ?? -1
  expect(selectMedian >= 0 && selectMedian < 1500, '10 万构件选中一次（5 次中位）< 1.5s（含整树重算）', `${selectMedian.toFixed(1)}ms`)
  note(`100k 选择切换（click → 两帧 × 5）：${selectionRuns.map((value) => value.toFixed(1)).join(' / ')}；中位 ${selectMedian.toFixed(1)}ms`)

  /* ─────────── 7. 控制台 ─────────── */
  const unexpected = consoleErrors.filter(
    (message) => !/WebGL|GL Driver|GPU stall|favicon/i.test(message),
  )
  expect(unexpected.length === 0, '控制台 0 error', unexpected.slice(0, 3).join(' | '))

  note(
    `\n汇总：${checks.filter((check) => check.pass).length}/${checks.length} 通过；` +
      `console error ${unexpected.length} 条。`,
  )
} catch (error) {
  note(`\n验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '脚本执行', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  const failed = checks.filter((check) => check.pass !== true)
  note(`日志：${LOG_PATH}`)
  if (failed.length > 0) process.exitCode = 1
}
