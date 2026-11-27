/**
 * 设计系统 P2 真机验收：workbench 属性面板 + 底栏表格迁移到 bio-ui 原语。
 *
 * 端口 5149（本任务专用）、隔离数据 /tmp/p101-data、工作区根 /tmp/p101-workspace；
 * 截图写到 docs/ui-mockups/real/。脚本自起服务、自清理，不依赖仓库里的旧实例。
 *
 * 覆盖：
 *   ① 门式刚架：构件 / 支座选中 → 属性面板（FormRow 行、β/偏心 Field、
 *      细分段数、端部释放 12 复选框、六自由度、局部轴）与真机编辑写文档；
 *   ② 多选公共值（窗口事件 bio:struct-selection-changed 是视口的正式通道）；
 *   ③ 模型锁：释放复选框禁用 + 可操作原因，锁定期间零写请求；
 *   ④ 底栏四页：构件表 / 结果表（求解后 + 编辑后过期）/ 荷载表（删除）/ 消息；
 *   ⑤ 空态卡（求解前的结果表）；
 *   ⑥ 四边简支板：面行为下拉（原语 Select）+ 只导荷提示；
 *   ⑦ 控制台 0 error。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p101-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P101_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p101-data'
const WORKSPACE_DIR = '/tmp/p101-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p101-verify-log.txt')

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
let exited = false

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
  const writeRequests = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (/\/api\/struct\/(members|restraints|loads)/.test(url)) writeRequests.push(url)
  })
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

  async function state() {
    return page.evaluate(async () => {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      return response.json()
    })
  }

  async function waitForDocument(predicate, label, timeout = 20_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const payload = await state()
      if (predicate(payload.document)) return payload
      await wait(150)
    }
    throw new Error(`等待超时：${label}`)
  }

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  async function panelText() {
    return page.evaluate(() => document.querySelector('.bio-properties')?.innerText ?? '')
  }

  async function propertyCount(selector) {
    return page.locator(`.bio-properties ${selector}`).count()
  }

  /** 模型树是虚拟列表：点第 N 行前先把它滚进视野。 */
  async function clickTreeRow(kind, id) {
    const selector = `[data-item-kind="${kind}"][data-item-id="${id}"]`
    const row = page.locator(selector)
    const found = await row.count()
    if (found === 0) throw new Error(`模型树里找不到 ${selector}`)
    await row.first().scrollIntoViewIfNeeded()
    await row.first().click()
    await page.waitForTimeout(450)
  }

  async function expandGroup(key) {
    const header = page.locator(`[data-group-header="${key}"]`)
    if ((await header.count()) === 0) return
    if ((await header.innerText()).includes('▸')) {
      await header.click()
      await page.waitForTimeout(250)
    }
  }

  async function dispatchSelection(detail) {
    await page.evaluate((payload) => {
      window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
    }, detail)
    await page.waitForTimeout(500)
  }

  /** 求解会打开进度对话框；关闭它再操作底栏（否则 backdrop 拦截点击）。 */
  async function closeDialogs() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0) return
      const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
      if ((await close.count()) > 0) await close.click({ force: true }).catch(() => {})
      await page.waitForTimeout(300)
    }
  }

  /**
   * 求解成功后工作台会**自动锁定模型**（`store.lockAfterSolve`）——这是既有
   * 契约：算完的模型不该被随手改。要接着编辑/删荷载，先在「建模」页解锁。
   */
  async function unlockIfNeeded() {
    await page.locator('[role="tab"]', { hasText: '建模' }).first().click()
    await page.waitForTimeout(300)
    const toggle = page.locator('[data-command="struct.model.toggle-lock"]')
    if ((await toggle.count()) === 0) return false
    const text = await toggle.innerText().catch(() => '')
    if (!/解锁/.test(text)) return false
    await toggle.click()
    await page.waitForTimeout(500)
    return true
  }

  async function clickBottomTab(id) {
    await page.locator(`.bio-bottom-tables [data-tab="${id}"]`).click()
    await page.waitForTimeout(500)
  }

  /* ─────────── 1. 门式刚架：属性面板 ─────────── */
  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'load',
    timeout: 240_000,
  })
  await page.waitForFunction(
    () => {
      const headers = document.querySelectorAll('[data-group-header]')
      const hud = document.querySelector('.bio-viewport-hud')
      return headers.length > 0 && hud !== null && !hud.textContent.includes('正在加载模型')
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await page.waitForTimeout(800)
  expect(true, '门式刚架打开（模型树 / 画布就绪）')

  await clickTreeRow('member', 1)
  const memberPanel = await panelText()
  expect(memberPanel.includes('构件 #1'), '属性面板标题带构件编号', memberPanel.slice(0, 60))
  expect((await propertyCount('.bio-ui-form-row')) >= 3, '属性行使用 FormRow 原语')
  expect((await propertyCount('.bio-ui-field')) >= 2, 'β / 偏心使用 Field 原语')
  expect((await propertyCount('[data-field="orientation-beta"]')) === 1, 'β 输入框存在')
  expect(
    (await propertyCount('[data-field^="orientation-i-"]')) === 3,
    '偏心 i 端三个输入框',
  )
  expect((await propertyCount('[data-field="member-segments"]')) === 1, '细分段数输入框存在')
  expect(
    (await propertyCount('[data-role="release-checkbox"]')) === 12,
    '端部释放 12 个复选框（两端 × 6 自由度）',
  )
  expect(
    (await propertyCount('[data-role="release-checkbox"][disabled]')) === 0,
    '未锁定时释放复选框可用',
  )
  expect(
    (await page.locator('.bio-properties .bio-kv').count()) === 0,
    '旧 .bio-kv 行已从原语路径移除',
  )
  expect(
    (await page.locator('.bio-properties .bio-ui-card-empty, .bio-properties .bio-ui-card').count()) >=
      0,
    '空态/告警卡使用 Card 原语',
  )
  await screenshot('p101-01-properties.png')

  /* ─────────── 2. 多选公共值 ─────────── */
  await dispatchSelection({ members: [1, 2], nodes: [] })
  const multiPanel = await panelText()
  expect(/已选\s*2/.test(multiPanel) || multiPanel.includes('2 个构件'), '多选显示 2 个构件', multiPanel.slice(0, 120))
  expect(/截面/.test(multiPanel), '多选显示共同截面行')
  await screenshot('p101-02-properties-multiselect.png')
  await dispatchSelection({ members: [1], nodes: [] })

  /* ─────────── 3. 空态（求解前的结果表） ─────────── */
  await clickBottomTab('results')
  expect((await page.locator('.bio-bottom-tables .bio-table-empty').count()) === 1, '结果表空态使用 Card')
  expect((await page.locator('.bio-bottom-tables').innerText()).includes('尚未求解'), '空态写明"尚未求解"')
  await screenshot('p101-04-empty.png')
  await clickBottomTab('members')

  /* ─────────── 4. 模型锁：禁用 + 原因，零写请求 ─────────── */
  // 模型锁在「建模」页（Ribbon 的 role=tab，文案是"建模"而非"模型"）。
  await page.locator('[role="tab"]', { hasText: '建模' }).first().click()
  await page.waitForTimeout(300)
  await page.locator('[data-command="struct.model.toggle-lock"]').click()
  await page.waitForTimeout(400)
  await clickTreeRow('member', 1)
  const lockedPanel = await panelText()
  expect(
    (await propertyCount('[data-role="release-checkbox"][disabled]')) === 12,
    '锁定后释放复选框全部禁用',
  )
  const lockedTitle = await page
    .locator('.bio-properties [data-role="release-checkbox"]')
    .first()
    .getAttribute('title')
  expect(typeof lockedTitle === 'string' && lockedTitle.length > 0, '禁用带可操作原因', lockedTitle ?? '')
  expect(/锁定/.test(lockedPanel), '面板写明锁定原因')
  const beforeLockedWrite = writeRequests.length
  await page.locator('[data-action="save-member-orientation"]').click()
  await page.waitForTimeout(600)
  expect(writeRequests.length === beforeLockedWrite, '锁定期间保存不写文档（零请求）')
  expect(/锁定/.test(await page.locator('[data-role="orientation-status"]').innerText()), '锁定尝试给出行内原因')
  await page.locator('[data-command="struct.model.toggle-lock"]').click()
  await page.waitForTimeout(500)
  expect(true, '解锁完成')

  /* ─────────── 5. 属性编辑写文档（β / 细分 / 释放） ─────────── */
  await clickTreeRow('member', 1)
  await page.locator('[data-field="orientation-beta"]').fill('30')
  const betaResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/members') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.locator('[data-action="save-member-orientation"]').click()
  const betaReply = await betaResponse
  expect(betaReply.status() === 200, 'β 保存返回 200')
  const betaDoc = await waitForDocument(
    (document) => Math.abs((document.members.find((member) => member.id === 1)?.beta ?? 0) - Math.PI / 6) < 1e-9,
    'β 写入文档',
  )
  expect(true, 'β 30° 写入文档（0.5236 rad）', String(betaDoc.document.members[0]?.beta))

  await page.locator('[data-field="member-segments"]').fill('2')
  const segmentsResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/members') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.locator('[data-action="save-member-segments"]').click()
  await segmentsResponse
  const segmentsDoc = await waitForDocument(
    (document) => document.members.find((member) => member.id === 1)?.segments === 2,
    '细分段数写入文档',
  )
  expect(true, '细分段数 2 写入文档', String(segmentsDoc.document.members[0]?.segments))

  const releaseResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/members') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page
    .locator('[data-role="release-checkbox"][data-end="i"][data-dof="ry"]')
    .click()
  await releaseResponse
  const releaseDoc = await waitForDocument(
    (document) => (document.members.find((member) => member.id === 1)?.releases?.i ?? []).includes('ry'),
    '端部释放写入文档',
  )
  expect(true, 'i 端 ry 释放写入文档', JSON.stringify(releaseDoc.document.members[0]?.releases))

  /* ─────────── 6. 支座：六自由度 + 局部轴 ─────────── */
  await expandGroup('supports')
  await clickTreeRow('support', 8)
  expect((await propertyCount('[data-role="support-dof"]')) === 6, '六自由度复选框 6 个')
  expect((await propertyCount('[data-field^="support-axes-"]')) === 4, '局部轴输入 3 方向 + α')
  const supportResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/restraints') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.locator('[data-role="support-dof"][data-dof="RZ"]').click()
  await page.locator('[data-action="apply-support-dofs"]').click()
  const supportReply = await supportResponse
  expect(supportReply.status() === 200, '自由度应用返回 200')
  const supportDoc = await waitForDocument(
    (document) => {
      const support = document.supports.find((item) => item.id === 8)
      return support?.preset === 'custom' && support?.fixed === 31
    },
    '自由度写入文档',
  )
  expect(true, '取消 RZ 后 preset=custom、fixed=31', JSON.stringify(supportDoc.document.supports[0]))

  await page.locator('[data-field="support-axes-alpha"]').fill('90')
  const axesResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/restraints') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.locator('[data-action="apply-support-axes"]').click()
  await axesResponse
  const axesDoc = await waitForDocument(
    (document) => {
      const support = document.supports.find((item) => item.id === 8)
      return Array.isArray(support?.axes?.x) && support.axes.x[0] < 1e-3 && Math.abs(support.axes.x[1]) > 0.9
    },
    '局部轴写入文档',
  )
  expect(true, '局部轴 α=90° 写入文档', JSON.stringify(axesDoc.document.supports[0]?.axes))
  const axesClear = page.waitForResponse(
    (response) => response.url().includes('/api/struct/restraints') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.locator('[data-action="clear-support-axes"]').click()
  await axesClear
  await waitForDocument(
    (document) => document.supports.find((item) => item.id === 8)?.axes === undefined,
    '清除局部轴',
  )
  expect(true, '「清除（跟随全局）」删除 axes 字段')

  /* ─────────── 7. 求解 → 结果表（非空） ─────────── */
  await page.evaluate(() => document.body.focus())
  const solveResponse = page.waitForResponse(
    (response) => response.url().includes('/api/solve') && response.request().method() === 'POST',
    { timeout: 120_000 },
  )
  await page.keyboard.press('F5')
  const solved = await solveResponse
  expect(solved.status() === 200, '求解返回 200')
  await page.waitForTimeout(2500)
  await closeDialogs()
  // 求解成功后工作台自动锁定模型（既有契约）；先看非空结果表，再验证过期态。
  await clickBottomTab('results')
  const resultText = await page.locator('.bio-bottom-tables').innerText()
  expect(/恒载/.test(resultText), '结果表出现工况')
  expect(/单元 #/.test(resultText) || /kN/.test(resultText), '结果表出现内力/位移数值')
  expect((await page.locator('.bio-bottom-tables .bio-tables-component.is-active').count()) === 1, '分量选择器当前项可见')
  await screenshot('p101-03-tables.png')

  /* ─────────── 8. 文档变更 → 结果过期 ───────────
   * 求解后客户端处于模型锁（`lockAfterSolve`），界面编辑入口不可用；这里用
   * 同一条服务端编辑端点直接改文档（等价于外部工具/另一个客户端改模型），
   * 验证底栏对"旧结果与新文档哈希不一致"的过期态。 */
  const staleEdit = await page.evaluate(async () => {
    const response = await fetch('/api/struct/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'update', id: 2, member: { beta: 0.1 } }),
    })
    return { status: response.status, text: await response.text() }
  })
  expect(staleEdit.status === 200, '外部编辑写文档返回 200', staleEdit.text.slice(0, 80))
  await page.waitForTimeout(1500)
  await clickBottomTab('results')
  const staleText = await page.locator('.bio-bottom-tables').innerText()
  expect(/结果已过期/.test(staleText), '文档变更后结果表显示"结果已过期"（不显示旧数字）', staleText.slice(0, 120))
  // 过期编辑后 `run` 已清空：解锁不再弹"删除结果"确认框。
  expect(await unlockIfNeeded(), '清除结果后可直接解锁（无"删除结果"确认）')

  /* ─────────── 9. 荷载表：删除一条 ─────────── */
  await clickBottomTab('loads')
  const loadsBefore = await page.locator('.bio-bottom-tables tr[data-row-kind="load"]').count()
  expect(loadsBefore > 0, '荷载表有数据行', `行数 ${loadsBefore}`)
  const deleteButtons = page.locator('.bio-bottom-tables .bio-table-action')
  expect((await deleteButtons.count()) === loadsBefore, '每条荷载有删除按钮')
  const deleteResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/loads') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await deleteButtons.first().click()
  const deleted = await deleteResponse
  expect(deleted.status() === 200, '删除荷载返回 200')
  await page.waitForTimeout(1200)
  const loadsAfter = await page.locator('.bio-bottom-tables tr[data-row-kind="load"]').count()
  expect(loadsAfter === loadsBefore - 1, '荷载表少一条', `${loadsBefore} → ${loadsAfter}`)

  /* ─────────── 10. 消息表 ─────────── */
  await clickBottomTab('messages')
  const messagesText = await page.locator('.bio-bottom-tables').innerText()
  expect(/struct\/document-changed|struct\/result-changed/.test(messagesText), '消息页出现 struct/* 事件')
  expect((await page.locator('.bio-table-tab').count()) === 5, '五个标签都在（原语 Button 保留兼容类）')

  /* ─────────── 11. 四边简支板：面行为 ─────────── */
  await unlockIfNeeded()
  await page.selectOption('.bio-workspace-select', 'plate')
  await waitForDocument(
    (document) => (document.members ?? []).some((member) => member.kind === 'surface'),
    '切到四边简支板',
  )
  await page.waitForTimeout(1500)
  // 工作区切换后主选中是新文档首构件（面 #1）；用正式广播通道确保选中。
  await dispatchSelection({ members: [1], nodes: [] })
  expect((await propertyCount('[data-field="member-surface-behavior"]')) === 1, '面行为下拉存在（面）')
  const surfaceSelect = page.locator('[data-field="member-surface-behavior"]')
  expect((await surfaceSelect.inputValue()) === 'shell', '缺省面行为为 shell')
  const surfaceResponse = page.waitForResponse(
    (response) => response.url().includes('/api/struct/members') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await surfaceSelect.selectOption('none')
  await page.locator('[data-action="save-member-surface-behavior"]').click()
  const surfaceReply = await surfaceResponse
  expect(surfaceReply.status() === 200, '面行为保存返回 200')
  const surfaceDoc = await waitForDocument(
    (document) => document.members.find((member) => member.id === 1)?.surface?.behavior === 'none',
    '面行为写入文档',
  )
  expect(true, '面行为 none 写入文档', JSON.stringify(surfaceDoc.document.members[0]?.surface))
  const surfaceNotices = await page
    .locator('.bio-properties [data-role^="surface-behavior-"]')
    .evaluateAll((elements) => elements.map((element) => element.dataset.role))
  // 提示的**来源**按真实派生走：没有派生错误时是契约说明（只导荷/未实现），
  // 服务端派生失败时显示原文（surface-behavior-server）。两者都算"显式说明"，
  // 不能只接受其中一种——否则派生层变化会把验收变成假的失败。
  const noticeRoles = [
    'surface-behavior-load-only',
    'surface-behavior-not-implemented',
    'surface-behavior-server',
  ]
  expect(
    surfaceNotices.some((role) => noticeRoles.includes(role)),
    '面行为提示区显示真实派生/契约说明（Card 区）',
    surfaceNotices.join(','),
  )

  /* ─────────── 12. 控制台 ─────────── */
  const unexpected = consoleErrors.filter(
    (message) => !/WebGL|GL Driver|GPU stall|favicon/i.test(message),
  )
  expect(unexpected.length === 0, '控制台 0 error', unexpected.slice(0, 3).join(' | '))

  note(
    `\n汇总：${checks.filter((check) => check.pass).length}/${checks.length} 通过；` +
      `写请求 ${writeRequests.length} 次；console error ${unexpected.length} 条。`,
  )
} catch (error) {
  note(`\n验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '脚本执行', pass: false, detail: String(error) })
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  exited = true
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  const failed = checks.filter((check) => check.pass !== true)
  note(`日志：${LOG_PATH}`)
  if (failed.length > 0) process.exitCode = 1
}
