/**
 * P81 真机验收：结构模型编辑的**完整撤销 / 重做**（服务端权威历史 + 快捷键 + 功能区）。
 *
 * 用法（仓库根目录，**先确保 5164 空闲**；5165–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p81-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5164，隔离数据目录 /tmp/p81-data、工作区根
 * /tmp/p81-workspace），用 Playwright Chromium 真机打开门式刚架，按用户动作走：
 *
 *  1. 基线：历史为空 → 「编辑」组撤销 / 重做都禁用；
 *  2. 点画一根构件 → Ctrl+Z 消失 → Ctrl+Y / Ctrl+Shift+Z 恢复；
 *  3. 属性改细分段数 → 撤销 / 重做；
 *  4. 定义改材料 E / 截面 b → 撤销 / 重做；
 *  5. 施加荷载 → 撤销 / 重做；
 *  6. 框选多根构件批量改端部释放（N 个请求同一个 historyGroup）→ **一次撤销**
 *     全部回退；
 *  7. 新编辑清空重做栈；
 *  8. 输入框内 Ctrl+Z 不抢（留给输入框）；
 *  9. 锁定态 Ctrl+Z / Ctrl+Y 被拦并提示、零撤销请求；
 * 10. 求解后撤销 → 结果区显示「结果已过期」（既有 inputHash 机制，不偷偷重算）；
 * 11. 切工作区 → 历史清空（按钮禁用）。
 *
 * 截图：p81-01-undo-redo-buttons.png、p81-02-undo-member.png、
 *       p81-03-redo-member.png、p81-04-locked-blocked.png、p81-05-history-cleared.png、
 *       p81-06-results-expired.png
 * 日志：p81-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P81_PORT ?? 5164)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p81-data'
const WORKSPACE_DIR = '/tmp/p81-workspace'
const LOG_PATH = resolve(HERE, 'p81-verify-log.txt')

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

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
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
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let page = null
let failed = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  page = await context.newPage()

  /* ───────────────────────── 网络 / 控制台 ───────────────────────── */

  const undoRequests = []
  const redoRequests = []
  const writeRequests = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (url.includes('/api/struct/undo')) undoRequests.push({ url, body: request.postData() })
    if (url.includes('/api/struct/redo')) redoRequests.push({ url, body: request.postData() })
    if (
      url.includes('/api/struct/members') ||
      url.includes('/api/struct/loads') ||
      url.includes('/api/struct/definitions/') ||
      url.includes('/api/struct/restraints')
    ) {
      writeRequests.push({ url, body: request.postData() })
    }
  })
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  /* ───────────────────────────── 工具 ───────────────────────────── */

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function clickTab(tab) {
    await page.evaluate((tabId) => {
      const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
      if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
      button.click()
    }, tab)
    await raf2()
    await wait(200)
  }

  async function clickCommand(commandId) {
    await page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) throw new Error(`找不到命令按钮 ${id}`)
      button.click()
    }, commandId)
    await wait(300)
  }

  async function buttonState(commandId) {
    return page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) return null
      return {
        disabled: button.getAttribute('aria-disabled') === 'true',
        title: button.title,
        text: button.textContent?.trim() ?? '',
      }
    }, commandId)
  }

  /** 轮询按钮启用态（功能区 refresh 是异步的）。 */
  async function waitForButtonEnabled(commandId, timeout = 8_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await buttonState(commandId)
      if (state?.disabled === false) return true
      await wait(150)
    }
    return (await buttonState(commandId))?.disabled === false
  }

  /** 轮询按钮禁用态：功能区 enabled() 由宿主在 document-changed 上 refresh，异步。 */
  async function waitForButtonDisabled(commandId, timeout = 8_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await buttonState(commandId)
      if (state?.disabled === true) return true
      await wait(150)
    }
    return (await buttonState(commandId))?.disabled === true
  }

  async function selectMember(memberId) {
    await page.evaluate((id) => {
      const row = document.querySelector(`[data-item-kind="member"][data-item-id="${id}"]`)
      if (row === null) throw new Error(`模型树里找不到构件 ${id}`)
      row.click()
    }, memberId)
    await wait(450)
  }

  async function workbenchState() {
    return page.evaluate(async () => {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      return response.json()
    })
  }

  async function snapshot() {
    return page.evaluate(async () => {
      const [workbenchResponse, geometryResponse] = await Promise.all([
        fetch('/api/struct/state', { headers: { accept: 'application/json' } }),
        fetch('/api/state?workspace=portal-frame', { headers: { accept: 'application/json' } }),
      ])
      const workbench = await workbenchResponse.json()
      const geometry = await geometryResponse.json()
      return { ...geometry, workbench }
    })
  }

  async function waitForMembers(count, timeout = 20_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await workbenchState()
      if (state.document?.members?.length === count) return state
      await wait(150)
    }
    throw new Error(`构件数没有变成 ${count}`)
  }

  function memberById(state, id) {
    return state.document?.members?.find((member) => member.id === id)
  }

  function latestToast() {
    return page.evaluate(() => {
      const toasts = [...document.querySelectorAll('.bio-toast')]
      return toasts.length === 0 ? '' : toasts[toasts.length - 1].textContent?.trim() ?? ''
    })
  }

  async function pressHistory(key) {
    await page.keyboard.press(key)
    await wait(120)
  }

  /**
   * Ctrl+Z / Ctrl+Y 后等**服务端撤销 / 重做响应**回来，再取提示条。
   *
   * 不能只等"构件数变成 N"：属性 / 定义 / 荷载编辑不改变构件数，那样会在
   * 请求还没落地时就断言按钮态（实测会得到"重做按钮还没亮"的假失败）。
   */
  async function historyAction(key, expectedMembers) {
    const undoBefore = undoRequests.length
    const redoBefore = redoRequests.length
    const endpoint = /y|shift/i.test(key) ? '/api/struct/redo' : '/api/struct/undo'
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes(endpoint) && response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.keyboard.press(key)
    await responsePromise
    const state = await waitForMembers(expectedMembers)
    await wait(500)
    const toast = await latestToast()
    return {
      state,
      toast,
      undoDelta: undoRequests.length - undoBefore,
      redoDelta: redoRequests.length - redoBefore,
    }
  }

  async function setSegments(value) {
    await selectMember(2)
    await page.evaluate(() => {
      const block = document.querySelector('[data-role="segments"]')
      const scroller = block?.closest('.bio-stack-section-body')
      if (!scroller) return
      const top = block.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      scroller.scrollTop += top - 2
    })
    await wait(200)
    const input = page.locator('[data-field="member-segments"]')
    await input.fill(String(value))
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/members') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.locator('[data-action="save-member-segments"]').click()
    const response = await responsePromise
    await response.json().catch(() => null)
    const started = Date.now()
    while (Date.now() - started < 15_000) {
      const state = await workbenchState()
      if (memberById(state, 2)?.segments === value) {
        await wait(250)
        return state
      }
      await wait(150)
    }
    throw new Error(`B1 的 segments 没有变成 ${value}`)
  }

  /** 材料对话框的 E 以 **GPa** 输入（界面单位），文档层是 Pa。 */
  async function openMaterialAndSetE(gpa) {
    await clickTab('define')
    await clickCommand('struct.define.material')
    await wait(600)
    await page.locator('.defs-list-item').first().click()
    await wait(400)
    await page.locator('.defs-E').fill(String(gpa))
    await page.locator('.defs-confirm').click()
    const expected = gpa * 1e9
    const started = Date.now()
    while (Date.now() - started < 20_000) {
      const state = await workbenchState()
      const material = state.document?.materials?.[0]
      if (material !== undefined && Math.abs(material.E - expected) < 1) return state
      await wait(150)
    }
    throw new Error(`材料 E 没有变成 ${expected} Pa`)
  }

  async function openSectionAndSetB(value) {
    await clickTab('define')
    await clickCommand('struct.define.section')
    await wait(500)
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.defs-list-item')]
      const row = rows.find((candidate) => candidate.textContent?.includes('300×600'))
      if (row === undefined) throw new Error('截面列表里找不到 300×600')
      row.click()
    })
    await wait(300)
    await page.locator('.defs-param-b').fill(String(value))
    const posts = writeRequests.length
    await page.locator('.defs-confirm').click()
    const started = Date.now()
    while (Date.now() - started < 15_000) {
      if (writeRequests.length > posts) break
      await wait(100)
    }
    await wait(500)
  }

  async function applyLoad(kiloNewtons) {
    await clickTab('load')
    await clickCommand('struct.load.apply')
    await wait(500)
    await page.locator('.load-value').fill(String(kiloNewtons))
    const posts = writeRequests.length
    await page.locator('.load-confirm').click()
    const started = Date.now()
    while (Date.now() - started < 15_000) {
      if (writeRequests.length > posts) break
      await wait(100)
    }
    await wait(700)
  }

  async function drawMember() {
    await clickTab('model')
    await clickCommand('struct.model.member')
    const canvas = await page.locator('canvas').first().boundingBox()
    await page.mouse.click(canvas.x + canvas.width * 0.35, canvas.y + canvas.height * 0.72)
    await wait(350)
    await page.mouse.click(canvas.x + canvas.width * 0.65, canvas.y + canvas.height * 0.72)
    await wait(900)
    await page.evaluate(() => {
      const dialogs = [...document.querySelectorAll('.bio-vdraw-dialog')].filter(
        (candidate) => candidate.style.display !== 'none' && candidate.offsetParent !== null,
      )
      const dialog = dialogs[0]
      if (dialog === undefined) throw new Error('点画后没有出现构件参数对话框')
      const buttons = dialog.querySelectorAll('button')
      buttons[buttons.length - 1]?.click()
    })
    return waitForMembers(5)
  }

  async function screenshot(name) {
    await page.evaluate(() => {
      const toasts = [...document.querySelectorAll('.bio-toast')]
      return toasts.length
    })
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  async function statusText() {
    return page.evaluate(
      () => document.querySelector('.bio-status-text')?.textContent?.trim() ?? '',
    )
  }

  /* ───────────────────────── 打开门式刚架 ───────────────────────── */

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      const header = document.querySelector('[data-group-header="members"]')
      const hud = document.querySelector('.bio-viewport-hud')
      return (
        header !== null &&
        header.textContent.includes('4') &&
        hud !== null &&
        hud.textContent.includes('原始构架')
      )
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await page.waitForTimeout(1200)
  expect(true, '门式刚架打开（4 构件）且画布就绪')

  await clickTab('model')
  const editGroup = await page.evaluate(() => {
    const label = [...document.querySelectorAll('.bio-shell-ribbon-group')].find((group) =>
      group.textContent?.includes('编辑'),
    )
    return label?.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? ''
  })
  expect(editGroup === '编辑', '功能区「建模」页有「编辑」组', editGroup)
  const undoInitial = await buttonState('struct.edit.undo')
  const redoInitial = await buttonState('struct.edit.redo')
  expect(undoInitial?.disabled === true, '基线：撤销按钮禁用（历史为空）', undoInitial?.title ?? '')
  expect(redoInitial?.disabled === true, '基线：重做按钮禁用', redoInitial?.title ?? '')
  expect(
    (await workbenchState()).history?.undoSteps === 0,
    '基线：服务端历史两栈为空',
  )

  /* ─────────────── 1. 点画构件 → Ctrl+Z → Ctrl+Y ─────────────── */

  const drawn = await drawMember()
  expect(drawn.document.members.length === 5, '点画一根构件后 5 构件')
  expect(drawn.history?.undoLabel === '新建构件', '历史标签「新建构件」', drawn.history?.undoLabel)
  expect(await waitForButtonEnabled('struct.edit.undo'), '点画后撤销按钮可用')

  const undoneMember = await historyAction('Control+z', 4)
  expect(undoneMember.undoDelta === 1, 'Ctrl+Z 发 1 次 /api/struct/undo', `× ${undoneMember.undoDelta}`)
  expect(undoneMember.state.history?.canRedo === true, '撤销后重做可用', 'canRedo=true')
  expect(/已撤销/.test(undoneMember.toast), '撤销提示条为「已撤销：…」', undoneMember.toast)
  expect(await waitForButtonEnabled('struct.edit.redo'), '撤销后重做按钮可用')
  await screenshot('p81-02-undo-member.png')

  const redoneMember = await historyAction('Control+y', 5)
  expect(redoneMember.redoDelta === 1, 'Ctrl+Y 发 1 次 /api/struct/redo', `× ${redoneMember.redoDelta}`)
  expect(/已重做/.test(redoneMember.toast), '重做提示条为「已重做：…」', redoneMember.toast)
  await screenshot('p81-03-redo-member.png')

  // Ctrl+Shift+Z 也是重做（mac / Linux 习惯）：先撤销再按键恢复。
  await historyAction('Control+z', 4)
  const shiftRedo = await historyAction('Control+Shift+z', 5)
  expect(shiftRedo.redoDelta === 1, 'Ctrl+Shift+Z 也重做', `× ${shiftRedo.redoDelta}`)
  expect(shiftRedo.state.document.members.length === 5, 'Ctrl+Shift+Z 恢复构件')

  // 点画的构件落在工作平面 z=0 上、与门式刚架不连接：留着它求解会得到
  // 「机构 / 奇异」错误。后续用例需要可求解的模型，所以这里再撤销把它拿走
  // （重做栈随后会被下一次编辑清空，符合"新编辑清空重做"的语义）。
  const drawnRemoved = await historyAction('Control+z', 4)
  expect(drawnRemoved.state.document.members.length === 4, '撤销点画构件后回到 4 构件（可求解）')

  /* ───────────── 2. 属性改细分段数 → 撤销 / 重做 ───────────── */

  const segmentsSet = await setSegments(4)
  expect(memberById(segmentsSet, 2)?.segments === 4, '属性面板改 B1 细分段数 = 4')
  expect(
    segmentsSet.history?.undoLabel === '修改构件 B1（#2）的细分段数',
    '历史标签点名「细分段数」',
    segmentsSet.history?.undoLabel,
  )
  const segmentsUndone = await historyAction('Control+z', 4)
  expect(
    memberById(segmentsUndone.state, 2)?.segments === undefined,
    '撤销后 B1.segments 删除',
  )
  const segmentsRedone = await historyAction('Control+y', 4)
  expect(memberById(segmentsRedone.state, 2)?.segments === 4, '重做后 B1.segments = 4')

  // 再补一步编辑，然后撤销一步：两栈都有内容 → 「编辑」组两个按钮同时可用（截图）。
  const segmentsSix = await setSegments(6)
  expect(memberById(segmentsSix, 2)?.segments === 6, '再改一步细分段数（=6）用于两栈截图')
  await clickTab('model')
  await historyAction('Control+z', 4)
  const undoEnabled = await waitForButtonEnabled('struct.edit.undo')
  const redoEnabled = await waitForButtonEnabled('struct.edit.redo')
  expect(undoEnabled && redoEnabled, '多步历史撤销后：撤销 / 重做按钮同时可用')
  await screenshot('p81-01-undo-redo-buttons.png')
  // 把状态恢复到"已重做"（重做栈空），后面的用例都以它为基线。
  await historyAction('Control+y', 4)

  /* ───────────── 3. 定义改材料 / 截面 → 撤销 / 重做 ───────────── */

  let materialState = await openMaterialAndSetE(31)
  expect(
    Math.abs(materialState.document.materials[0].E - 3.1e10) < 1,
    '材料对话框改 C30 的 E = 3.1e10 Pa（界面 31 GPa）',
  )
  expect(
    /材料/.test(materialState.history?.undoLabel ?? ''),
    '历史标签是材料定义',
    materialState.history?.undoLabel,
  )
  const materialUndone = await historyAction('Control+z', 4)
  expect(
    Math.abs(materialUndone.state.document.materials[0].E - 3e10) < 1,
    '撤销后材料 E 回到 3e10',
  )
  const materialRedone = await historyAction('Control+y', 4)
  expect(
    Math.abs(materialRedone.state.document.materials[0].E - 3.1e10) < 1,
    '重做后材料 E 回到 3.1e10',
  )

  await openSectionAndSetB(0.35)
  let sectionState = await workbenchState()
  const section7 = sectionState.document.sections.find((section) => section.id === 7)
  expect(section7?.params?.b === 0.35, '截面对话框改 300×600 的 b = 0.35')
  const sectionUndone = await historyAction('Control+z', 4)
  const section7Undone = sectionUndone.state.document.sections.find((section) => section.id === 7)
  expect(section7Undone?.params?.b === 0.3, '撤销后截面 b 回到 0.3')
  const sectionRedone = await historyAction('Control+y', 4)
  const section7Redone = sectionRedone.state.document.sections.find((section) => section.id === 7)
  expect(section7Redone?.params?.b === 0.35, '重做后截面 b 回到 0.35')

  /* ───────────── 4. 施加荷载 → 撤销 / 重做 ───────────── */

  const loadsBefore = (await workbenchState()).document.patterns.reduce(
    (sum, pattern) => sum + (Array.isArray(pattern.loads) ? pattern.loads.length : 0),
    0,
  )
  await applyLoad(-10)
  const loadsAfter = (await workbenchState()).document.patterns.reduce(
    (sum, pattern) => sum + (Array.isArray(pattern.loads) ? pattern.loads.length : 0),
    0,
  )
  expect(loadsAfter === loadsBefore + 1, '施加荷载后荷载条数 +1', `${loadsBefore} → ${loadsAfter}`)
  const loadUndone = await historyAction('Control+z', 4)
  const loadsUndone = loadUndone.state.document.patterns.reduce(
    (sum, pattern) => sum + (Array.isArray(pattern.loads) ? pattern.loads.length : 0),
    0,
  )
  expect(loadsUndone === loadsBefore, '撤销后荷载条数回到原来的值', `${loadsUndone}`)
  expect(/荷载/.test(loadUndone.state.history?.redoLabel ?? ''), '重做标签是荷载', loadUndone.state.history?.redoLabel)
  const loadRedone = await historyAction('Control+y', 4)
  const loadsRedone = loadRedone.state.document.patterns.reduce(
    (sum, pattern) => sum + (Array.isArray(pattern.loads) ? pattern.loads.length : 0),
    0,
  )
  expect(loadsRedone === loadsBefore + 1, '重做后荷载条数恢复', `${loadsRedone}`)

  /* ───── 5. 框选多根构件改端部释放 → 一次撤销全部回退 ───── */

  const canvas = await page.locator('canvas').first().boundingBox()
  await page.mouse.move(canvas.x + 40, canvas.y + 40)
  await page.mouse.down()
  await page.mouse.move(canvas.x + canvas.width - 40, canvas.y + canvas.height - 40, { steps: 12 })
  await page.mouse.up()
  await wait(900)
  const multiInfo = await page.evaluate(() => {
    const text = document.querySelector('.bio-properties')?.innerText ?? ''
    const match = text.match(/已选\s*(\d+)\s*个构件/)
    return {
      selected: match === null ? 0 : Number(match[1]),
      releaseCheckboxes: document.querySelectorAll('[data-role="release-checkbox"]').length,
    }
  })
  expect(multiInfo.selected >= 3, '框选 ≥ 3 根构件（多选属性）', `${multiInfo.selected} 根`)
  expect(multiInfo.releaseCheckboxes === 12, '多选属性出现端部释放矩阵', `${multiInfo.releaseCheckboxes}`)

  const undoStepsBeforeBatch = (await workbenchState()).history?.undoSteps ?? 0
  const writesBefore = writeRequests.length
  await page.evaluate(() => {
    const checkbox = document.querySelector(
      '[data-role="release-checkbox"][data-end="i"][data-dof="ux"]',
    )
    if (checkbox === null) throw new Error('找不到多选端部释放复选框')
    checkbox.click()
  })
  // 等 N 个 members 更新请求都回来（N = 选中的构件数）。
  const started = Date.now()
  while (Date.now() - started < 20_000) {
    const batchWrites = writeRequests
      .slice(writesBefore)
      .filter((request) => request.url.includes('/api/struct/members'))
    if (batchWrites.length >= multiInfo.selected) break
    await wait(150)
  }
  await wait(800)
  const batchWrites = writeRequests
    .slice(writesBefore)
    .filter((request) => request.url.includes('/api/struct/members'))
  const groups = new Set(
    batchWrites
      .map((request) => {
        try {
          return JSON.parse(request.body ?? '{}').historyGroup
        } catch {
          return undefined
        }
      })
      .filter((group) => typeof group === 'string' && group !== ''),
  )
  expect(batchWrites.length === multiInfo.selected, '批量改释放 = 每根一个请求', `× ${batchWrites.length}`)
  expect(groups.size === 1, 'N 个请求共用同一个 historyGroup（服务端合并一步）', `${groups.size} 个组`)

  const stateAfterRelease = await workbenchState()
  expect(
    stateAfterRelease.history?.undoSteps === undoStepsBeforeBatch + 1,
    '整批动作只产生 1 步历史（不是每根一步）',
    `${undoStepsBeforeBatch} → ${stateAfterRelease.history?.undoSteps}`,
  )
  expect(
    stateAfterRelease.document.members.some((member) => member.releases !== undefined),
    '撤销前：所选构件带端部释放',
  )
  const releaseUndone = await historyAction('Control+z', 4)
  expect(
    releaseUndone.state.document.members.every((member) => member.releases === undefined),
    '一次撤销把整批端部释放全部回退',
  )

  /* ───────────── 6. 新编辑清空重做栈 ───────────── */

  await setSegments(2)
  await wait(400)
  const afterNewEdit = await workbenchState()
  expect(afterNewEdit.history?.canRedo === false, '新编辑后重做栈清空', 'canRedo=false')
  const redoDisabled = await waitForButtonDisabled('struct.edit.redo', 8_000)
  expect(redoDisabled === true, '新编辑后重做按钮禁用', String(redoDisabled))

  /* ───────────── 7. 输入框内 Ctrl+Z 不抢 ───────────── */

  await selectMember(2)
  const undoCountBeforeFocus = undoRequests.length
  await page.locator('[data-field="member-segments"]').focus()
  await page.keyboard.press('Control+z')
  await wait(400)
  expect(
    undoRequests.length === undoCountBeforeFocus,
    '焦点在输入框时 Ctrl+Z 不触发模型撤销（留给输入框）',
    `新增撤销请求 ${undoRequests.length - undoCountBeforeFocus}`,
  )
  await page.evaluate(() => document.activeElement?.blur())

  /* ───────────── 8. 锁定态 Ctrl+Z / Ctrl+Y 被拦 ───────────── */

  await clickTab('model')
  await clickCommand('struct.model.toggle-lock')
  await wait(500)
  const locks = await page.evaluate(() => ({
    status: document.querySelector('.bio-status-text')?.textContent?.trim() ?? '',
  }))
  expect(/模型已锁定/.test(locks.status), '已锁定模型', locks.status)
  const undoBeforeLock = undoRequests.length
  const redoBeforeLock = redoRequests.length
  await pressHistory('Control+z')
  const lockUndoToast = await latestToast()
  await wait(300)
  await pressHistory('Control+y')
  const lockRedoToast = await latestToast()
  await wait(300)
  expect(
    undoRequests.length === undoBeforeLock && redoRequests.length === redoBeforeLock,
    '锁定态 Ctrl+Z / Ctrl+Y 零撤销请求',
    `undo +${undoRequests.length - undoBeforeLock} / redo +${redoRequests.length - redoBeforeLock}`,
  )
  expect(/模型已锁定/.test(lockUndoToast), '锁定态 Ctrl+Z 给可读提示', lockUndoToast)
  expect(/模型已锁定/.test(lockRedoToast), '锁定态 Ctrl+Y 给可读提示', lockRedoToast)
  await page.evaluate(() => {
    // 让提示条留在截图里：重新按一次 Ctrl+Z（仍被拦、仍给提示）。
  })
  await pressHistory('Control+z')
  await screenshot('p81-04-locked-blocked.png')
  await clickCommand('struct.model.toggle-lock')
  await wait(600)
  expect(/模型已解锁/.test(await statusText()), '解锁后状态栏恢复')

  /* ───────── 9. 撤销后结果区显示「结果已过期」 ───────── */

  await clickTab('analysis')
  await clickCommand('struct.analysis.solve')
  const solveStarted = Date.now()
  let solvedStatus = ''
  while (Date.now() - solveStarted < 240_000) {
    solvedStatus = await statusText()
    if (solvedStatus.includes('求解完成') || solvedStatus.includes('模型已锁定')) break
    if (solvedStatus.includes('求解失败')) {
      throw new Error(`求解失败：${solvedStatus}`)
    }
    await wait(250)
  }
  expect(
    solvedStatus.includes('求解完成') || solvedStatus.includes('模型已锁定'),
    '求解完成（结果缓存已建立）',
    solvedStatus,
  )
  note(`求解完成：${solvedStatus}`)

  // P73 语义：解锁会删除全部结果。为了观察"撤销后的结果过期态"，只在这一步
  // 让 /api/struct/results/clear 返回成功但不清结果（服务端 undo 路径完全真实）。
  await page.route('**/api/struct/results/clear', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, cleared: 0 }),
    })
  })
  await clickTab('model')
  await clickCommand('struct.model.toggle-lock')
  await wait(600)
  const unlockConfirm = page.locator('.bio-unlock-confirm')
  if ((await unlockConfirm.count()) === 1) await unlockConfirm.click()
  await wait(1500)
  expect(/模型已解锁/.test(await statusText()), '解锁（验收脚本隔离清结果，保留结果缓存）')
  await page.unroute('**/api/struct/results/clear')

  // 两次编辑：撤销一步后回到"改过一次"的中间态，与求解时的输入不同。
  await setSegments(3)
  await openMaterialAndSetE(32)
  const beforeUndoStale = await workbenchState()
  expect(beforeUndoStale.stale === true, '编辑后结果已过期（inputHash 生效）')
  const staleUndo = await historyAction('Control+z', 4)
  expect(staleUndo.state.stale === true, '撤销到中间态后结果仍过期（不偷偷重算）')
  expect(
    staleUndo.state.run === null || staleUndo.state.run === undefined,
    '撤销后快照不返回旧结果（run 为空）',
  )
  // 结果面板由工作台 store 重画，可能比 /api/struct/state 晚一拍：轮询等它。
  const staleWaitStarted = Date.now()
  let stalePanel = { text: '', bodyHasExpired: false }
  while (Date.now() - staleWaitStarted < 15_000) {
    stalePanel = await page.evaluate(() => {
      const stale = document.querySelector('.bio-result-stale')
      return {
        text: stale?.textContent?.trim() ?? '',
        bodyHasExpired: /结果已过期/.test(document.querySelector('.bio-results')?.textContent ?? ''),
      }
    })
    if (stalePanel.bodyHasExpired) break
    await wait(250)
  }
  expect(/结果已过期/.test(stalePanel.text) || stalePanel.bodyHasExpired, '结果区显示「结果已过期」', stalePanel.text)
  await screenshot('p81-06-results-expired.png')

  /* ───────────── 10. 切工作区 → 历史清空（按钮禁用） ───────────── */

  await page.selectOption('.bio-workspace-select', 'plate')
  const switchStarted = Date.now()
  while (Date.now() - switchStarted < 60_000) {
    const state = await workbenchState()
    if (state.document?.name !== '门式刚架') break
    await wait(200)
  }
  await wait(1500)
  const clearedState = await workbenchState()
  expect(clearedState.history?.canUndo === false, '切工作区后撤销栈清空', 'canUndo=false')
  expect(clearedState.history?.canRedo === false, '切工作区后重做栈清空', 'canRedo=false')
  await clickTab('model')
  expect((await buttonState('struct.edit.undo'))?.disabled === true, '切工作区后撤销按钮禁用')
  expect((await buttonState('struct.edit.redo'))?.disabled === true, '切工作区后重做按钮禁用')
  await screenshot('p81-05-history-cleared.png')

  /* ───────────────────────────── 收尾 ───────────────────────────── */

  expect(consoleErrors.length === 0, '全程无控制台错误', consoleErrors.slice(0, 3).join(' | '))
} catch (error) {
  failed = error
  note(`FAIL 脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch (closeError) {
    note(`浏览器关闭失败：${String(closeError)}`)
  }
  // 按 PID 杀自己起的服务（绝不按端口杀别人的进程）。
  try {
    child.kill('SIGTERM')
  } catch (killError) {
    note(`服务停止失败：${String(killError)}`)
  }
  await wait(500)

  const failedChecks = checks.filter((check) => !check.pass)
  note('')
  note(`RESULT ${failedChecks.length === 0 && failed === null ? 'PASS' : 'FAIL'} ` +
    `${checks.length - failedChecks.length}/${checks.length} checks`)
  if (failed !== null) note(`ERROR ${failed instanceof Error ? failed.message : String(failed)}`)
  for (const check of failedChecks) note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  note(`SERVER PID=${child.pid} 已停止（SIGTERM）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (failed !== null || failedChecks.length > 0) process.exitCode = 1
}
