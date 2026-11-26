/**
 * P87 真机验收：**按工况的强制节点位移**（方案 B）。
 *
 * 用法（仓库根目录，先确认 **5157** 空闲；5158–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p87-acceptance.mjs
 *
 * 脚本自己起演示服务（数据 /tmp/p87-data、工作区根 /tmp/p87-workspace），
 * 用 Playwright Chromium 真机走用户动作：
 *
 *  1. 荷载页「节点荷载」组出现第二个大按钮「强制节点位移」；
 *  2. 门式刚架基线求解 → 解锁 → 选中左柱，在柱顶施加 ux=0.01 m →
 *     文档条目 / 荷载表 / 撤销重做 → 再求解，位移与反力变化；
 *  3. 求解后模型锁定：六条施加命令零保存请求、零对话框、可读提示；
 *  4. 孤立节点：用 `POST /api/struct/nodes` 造一个点画锚点 → 模型树选中 →
 *     点「强制节点位移」如实提示孤立节点不能施加、不预填目标；
 *  5. 四边简支板：选中面 → 点「强制节点位移」，面不在下拉里、给可读提示，
 *     取消后零保存请求；
 *  6. 全程无控制台错误。
 *
 * 截图：p87-01-displacement-button.png、p87-02-displacement-dialog.png、
 *       p87-03-results.png、p87-04-undo-redo.png
 * 日志：p87-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P87_PORT ?? 5157)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p87-data'
const WORKSPACE_DIR = '/tmp/p87-workspace'
const LOG_PATH = resolve(HERE, 'p87-verify-log.txt')

const DISPLACEMENT_COMMAND = 'struct.load.apply.displacement'
const DISPLACEMENT_DIALOG = 'struct-workbench.loads.apply.displacement'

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

  const loadPosts = []
  const undoPosts = []
  const redoPosts = []
  const solveResponses = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (url.includes('/api/struct/loads')) loadPosts.push({ url, body: request.postData() })
    if (url.includes('/api/struct/undo')) undoPosts.push(url)
    if (url.includes('/api/struct/redo')) redoPosts.push(url)
  })
  page.on('response', async (response) => {
    if (!response.url().startsWith(BASE) || !response.url().includes('/api/solve')) return
    try {
      solveResponses.push({ status: response.status(), body: await response.json() })
    } catch {
      solveResponses.push({ status: response.status(), body: null })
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
    await wait(180)
  }

  async function clickCommand(commandId) {
    const found = await page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) return false
      button.click()
      return true
    }, commandId)
    if (!found) throw new Error(`找不到命令按钮 ${commandId}`)
    await wait(350)
  }

  async function workbenchState() {
    return page.evaluate(async () => {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      return response.json()
    })
  }

  async function selectTreeRow(kind, id) {
    const found = await page.evaluate(
      ({ rowKind, rowId }) => {
        const row = document.querySelector(
          `[data-item-kind="${rowKind}"][data-item-id="${rowId}"]`,
        )
        if (row === null) return false
        row.click()
        return true
      },
      { rowKind: kind, rowId: id },
    )
    if (!found) return false
    await wait(450)
    return true
  }

  async function expandGroup(key) {
    const header = page.locator(`[data-group-header="${key}"]`)
    if ((await header.count()) === 0) return
    const collapsed = await header.evaluate((element) => element.textContent?.includes('▸') === true)
    if (collapsed) {
      await header.click()
      await wait(300)
    }
  }

  async function selectWorkspace(id, name) {
    await page.selectOption('.bio-workspace-select', id)
    const started = Date.now()
    while (Date.now() - started < 60_000) {
      const state = await workbenchState()
      if (state.document?.name === name) break
      await wait(200)
    }
    await wait(1200)
    const state = await workbenchState()
    if (state.document?.name !== name) {
      throw new Error(`切工作区失败：期望 ${name}，实际 ${state.document?.name ?? '?'}`)
    }
  }

  function patternLoads(state, patternName) {
    const pattern = (state.document?.patterns ?? []).find(
      (candidate) => candidate.name === patternName,
    )
    return Array.isArray(pattern?.loads) ? pattern.loads : []
  }

  async function waitForLoadCount(patternName, count, timeout = 20_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await workbenchState()
      const loads = patternLoads(state, patternName)
      if (loads.length === count) return { state, loads }
      await wait(120)
    }
    const state = await workbenchState()
    throw new Error(
      `荷载条数没有变成 ${count}（${patternName} 现有 ${patternLoads(state, patternName).length}）`,
    )
  }

  async function dialogInfo(id) {
    return page.evaluate((dialogId) => {
      const dialog = document.querySelector(`.bio-dialog[data-dialog-id="${dialogId}"]`)
      if (dialog === null) return null
      const rect = dialog.getBoundingClientRect()
      const q = (selector) => dialog.querySelector(selector)
      const target = q('.load-target')
      const visible = (selector) => {
        const element = q(selector)
        if (element === null) return false
        const row = element.parentElement
        return row !== null && row.style.display !== 'none'
      }
      return {
        visible: rect.width > 0 && rect.height > 0 && dialog.style.display !== 'none',
        title: q('.bio-dialog-title')?.textContent?.trim() ?? '',
        typeLocked: q('.load-type-locked')?.textContent?.trim() ?? '',
        typeRadios: dialog.querySelectorAll('.load-type-input').length,
        target: target?.value ?? '',
        targetOptions: target === null ? [] : [...target.options].map((option) => option.value),
        targetText: q('.load-target-detail')?.textContent?.trim() ?? '',
        targetHint: q('.load-target-hint')?.textContent?.trim() ?? '',
        error: q('.load-error')?.textContent?.trim() ?? '',
        applyDisabled: q('.load-apply')?.disabled === true,
        uxVisible: visible('.load-displacement-ux'),
        rzVisible: visible('.load-displacement-rz'),
        valueVisible: visible('.load-value'),
        dtVisible: visible('.load-dt-uniform'),
        epsVisible: visible('.load-eps0'),
        endVisible: visible('.load-end'),
      }
    }, id)
  }

  async function closeDialog(id) {
    await page.locator(`.bio-dialog[data-dialog-id="${id}"] .load-cancel`).click()
    await page.waitForFunction(
      (dialogId) => {
        const dialog = document.querySelector(`.bio-dialog[data-dialog-id="${dialogId}"]`)
        if (dialog === null) return true
        const rect = dialog.getBoundingClientRect()
        return rect.width === 0 || rect.height === 0 || dialog.style.display === 'none'
      },
      id,
      { timeout: 10_000 },
    )
    await wait(250)
  }

  async function undoRedo(patternName, countAfterApply) {
    const beforeUndo = undoPosts.length
    const undoResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/undo') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.keyboard.press('Control+z')
    await undoResponse
    await wait(500)
    const afterUndo = await workbenchState()
    const undoneLoads = patternLoads(afterUndo, patternName).length
    expect(
      undoneLoads === countAfterApply - 1,
      `Ctrl+Z 撤销一条「${patternName}」荷载`,
      `${countAfterApply} → ${undoneLoads}`,
    )
    expect(
      undoPosts.length === beforeUndo + 1,
      '撤销只发 1 次 /api/struct/undo',
      `× ${undoPosts.length - beforeUndo}`,
    )

    const beforeRedo = redoPosts.length
    const redoResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/redo') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.keyboard.press('Control+y')
    await redoResponse
    await wait(500)
    const afterRedo = await workbenchState()
    const redoneLoads = patternLoads(afterRedo, patternName).length
    expect(
      redoneLoads === countAfterApply,
      `Ctrl+Y 重做恢复「${patternName}」荷载`,
      `${undoneLoads} → ${redoneLoads}`,
    )
    expect(
      redoPosts.length === beforeRedo + 1,
      '重做只发 1 次 /api/struct/redo',
      `× ${redoPosts.length - beforeRedo}`,
    )
  }

  async function bottomTable() {
    await page.locator('.bio-table-tab[data-tab="loads"]').click()
    await wait(450)
    return page.evaluate(() => {
      const root = document.querySelector('.bio-bottom-tables')
      return {
        tab: root?.dataset.tab ?? '',
        text: String(root?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      }
    })
  }

  async function latestToast() {
    return page.evaluate(() => {
      const toasts = [...document.querySelectorAll('.bio-toast')]
      return toasts.length === 0 ? '' : toasts[toasts.length - 1].textContent?.trim() ?? ''
    })
  }

  async function waitForSolved(timeout = 240_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const status = await page.evaluate(() => {
        const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
        return node?.textContent?.trim() ?? ''
      })
      if (status.includes('求解完成') || status.includes('模型已锁定')) return status
      if (status.includes('求解失败')) throw new Error(`求解失败：${status}`)
      await wait(250)
    }
    throw new Error('求解超时：状态栏没有出现「求解完成 / 模型已锁定」')
  }

  async function solveViaCommand() {
    const before = solveResponses.length
    await clickTab('analysis')
    await wait(250)
    await clickCommand('struct.analysis.solve')
    await waitForSolved()
    const started = Date.now()
    while (Date.now() - started < 30_000 && solveResponses.length === before) await wait(100)
    if (solveResponses.length === before) throw new Error('没有捕获到 /api/solve 响应')
    const response = solveResponses.at(-1)
    if (response.status !== 200) throw new Error(`求解 HTTP ${response.status}`)
    return response.body
  }

  function caseList(body) {
    const raw = body?.cases ?? body?.result?.cases ?? {}
    return Array.isArray(raw) ? raw : Object.values(raw)
  }

  function summarize(solved) {
    const caseResult = caseList(solved).find((candidate) => candidate?.name === '恒载') ??
      caseList(solved)[0]
    if (caseResult === undefined) throw new Error('求解结果没有工况')
    const displacements = Array.from(caseResult.displacements ?? [])
    const reactions = Array.from(caseResult.reactions ?? [])
    const maxDisp = displacements.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    const maxReaction = reactions.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    return { caseName: caseResult.name, displacements, reactions, maxDisp, maxReaction }
  }

  function maxAbsDiff(left, right) {
    const length = Math.max(left.length, right.length)
    let max = 0
    for (let index = 0; index < length; index += 1) {
      max = Math.max(max, Math.abs((left[index] ?? 0) - (right[index] ?? 0)))
    }
    return max
  }

  async function unlockModel() {
    await clickTab('model')
    await wait(250)
    await clickCommand('struct.model.toggle-lock')
    await wait(700)
    const unlockButton = page.locator('.bio-unlock-confirm')
    if ((await unlockButton.count()) === 1) {
      await unlockButton.click()
      await wait(1200)
    }
  }

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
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
  await wait(1200)
  expect(true, '门式刚架打开（4 构件）且画布就绪')

  /* ─────────── 1. 节点荷载组出现「强制节点位移」 ─────────── */

  await clickTab('load')
  const loadGroups = await page.evaluate(() => {
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="load"]')
    if (panel === null) return []
    return [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => ({
      label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
      commands: [...group.querySelectorAll('button[data-command]')].map(
        (button) => button.dataset.command,
      ),
      titles: [...group.querySelectorAll('button[data-command]')].map(
        (button) => button.textContent?.trim() ?? '',
      ),
      large: [...group.querySelectorAll('button[data-command]')].map((button) =>
        button.classList.contains('is-large'),
      ),
    }))
  })
  note(
    `荷载页分组：${loadGroups
      .map((group) => `${group.label}[${group.commands.join(',')}]`)
      .join(' / ')}`,
  )
  const nodalGroup = loadGroups.find((group) => group.label === '节点荷载')
  expect(
    JSON.stringify(nodalGroup?.commands) ===
      JSON.stringify(['struct.load.apply.nodal', DISPLACEMENT_COMMAND]),
    '节点荷载组：节点荷载 + 强制节点位移两个独立按钮',
    JSON.stringify(nodalGroup?.commands),
  )
  expect(
    nodalGroup?.titles?.[1] === '强制节点位移',
    '第二个按钮标题是「强制节点位移」',
    JSON.stringify(nodalGroup?.titles),
  )
  expect(
    nodalGroup?.large?.every((value) => value === true) === true,
    '两个都是大按钮',
    JSON.stringify(nodalGroup?.large),
  )
  expect(
    loadGroups.map((group) => group.label).slice(0, 3).join(' / ') === '节点荷载 / 框架荷载 / 面荷载',
    '三个施加组顺序不变（强制位移不新开组）',
    loadGroups.map((group) => group.label).join(' / '),
  )
  await screenshot('p87-01-displacement-button.png')

  /* ─────────── 2. 基线求解 ─────────── */

  const baseline = summarize(await solveViaCommand())
  note(
    `基线结果：maxDisp=${baseline.maxDisp.toExponential(6)} m，` +
      `maxReaction=${baseline.maxReaction.toExponential(6)} N`,
  )
  expect(baseline.maxDisp > 0, '基线求解有非零位移')
  await unlockModel()

  /* ─────────── 3. 柱顶强制位移：对话框 / 保存 / 撤销重做 ─────────── */

  const before = patternLoads(await workbenchState(), '恒载样式').length
  await expandGroup('members')
  await selectTreeRow('member', 1)
  await clickCommand(DISPLACEMENT_COMMAND)
  await page.waitForSelector(`.bio-dialog[data-dialog-id="${DISPLACEMENT_DIALOG}"]`, {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const info = await dialogInfo(DISPLACEMENT_DIALOG)
  note(`强制位移对话框：目标=${info.target} 类型锁=${info.typeLocked} 提示=${info.targetHint}`)
  expect(info.visible, '强制节点位移对话框打开')
  expect(info.title === '强制节点位移', '对话框标题是「强制节点位移」', info.title)
  expect(info.typeLocked === '强制节点位移', '类型行只读显示「强制节点位移」', info.typeLocked)
  expect(info.typeRadios === 0, '强制位移入口没有类型单选按钮')
  expect(info.target === '1', '选中左柱 C1 → 目标预填构件 #1', info.target)
  expect(info.uxVisible && info.rzVisible, '六个分量行至少 ux / rz 可见')
  expect(info.valueVisible === false, '「数值」行在强制位移类型下隐藏')
  expect(info.dtVisible === false && info.epsVisible === false, '温度 / 应变行隐藏')
  expect(info.endVisible === true, '位置（端点 i/j）行可见')

  const dialog = page.locator(`.bio-dialog[data-dialog-id="${DISPLACEMENT_DIALOG}"]`)
  await dialog.locator('.load-end').selectOption('j')
  await dialog.locator('.load-displacement-ux').fill('0.01')
  await wait(250)
  await screenshot('p87-02-displacement-dialog.png')

  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/api/struct/loads') && response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await dialog.locator('.load-confirm').click()
  const saveResponse = await responsePromise
  const saveBody = await saveResponse.json().catch(() => null)
  expect(saveResponse.status() === 200, '强制位移保存 HTTP 200', `HTTP ${saveResponse.status()}`)
  expect(saveBody?.ok === true, '保存响应 ok=true', JSON.stringify(saveBody?.error ?? null))
  await wait(700)

  const after = await waitForLoadCount('恒载样式', before + 1)
  const load = after.loads.at(-1)
  expect(
    JSON.stringify(load) ===
      JSON.stringify({
        kind: 'displacement',
        member: 1,
        end: 'j',
        components: { ux: 0.01 },
      }),
    '文档新增 displacement(member=1, end=j, ux=0.01)（0 分量不写键）',
    JSON.stringify(load),
  )
  const table = await bottomTable()
  expect(table.text.includes('强制节点位移'), '底栏荷载表可见「强制节点位移」', table.text.slice(0, 160))
  expect(table.text.includes('ux'), '底栏荷载表分量为 ux')
  await undoRedo('恒载样式', before + 1)
  // 撤销后再重做，底栏荷载表显示恢复后的条目（同时留住撤销 / 重做各 1 次请求）。
  await screenshot('p87-04-undo-redo.png')

  /* ─────────── 4. 再求解：位移 / 反力真实变化 ─────────── */

  const solved = summarize(await solveViaCommand())
  const dispDiff = maxAbsDiff(baseline.displacements, solved.displacements)
  const reactionDiff = maxAbsDiff(baseline.reactions, solved.reactions)
  note(
    `施加 ux=0.01 后：maxDisp=${solved.maxDisp.toExponential(6)} m，` +
      `maxReaction=${solved.maxReaction.toExponential(6)} N，` +
      `与基线位移最大差=${dispDiff.toExponential(6)} m、反力最大差=${reactionDiff.toExponential(6)} N`,
  )
  expect(dispDiff > 1e-6, '强制位移真实生效：位移场相对基线变化', `${dispDiff.toExponential(6)} m`)
  expect(reactionDiff > 1, '反力相对基线变化（不是只改显示）', `${reactionDiff.toExponential(6)} N`)
  expect(
    solved.displacements.some((value) => Math.abs(value - 0.01) < 1e-9),
    '结果里存在 0.01 m 的强制位移分量',
  )
  await screenshot('p87-03-results.png')

  /* ─────────── 5. 求解后锁定：六条命令零请求 ─────────── */

  const postsBeforeLocked = loadPosts.length
  const undoBeforeLocked = undoPosts.length
  const redoBeforeLocked = redoPosts.length
  for (const commandId of [
    'struct.load.apply.nodal',
    DISPLACEMENT_COMMAND,
    'struct.load.apply.frame',
    'struct.load.apply.temperature',
    'struct.load.apply.strain',
    'struct.load.apply.surface',
  ]) {
    await clickTab('load')
    await clickCommand(commandId)
    await wait(350)
    const toast = await latestToast()
    const anyDialog = await page.locator('.bio-dialog').count()
    expect(/模型已锁定/.test(toast), `锁定态点 ${commandId} 给可读提示`, toast)
    expect(anyDialog === 0, `锁定态点 ${commandId} 不打开对话框`)
  }
  expect(loadPosts.length === postsBeforeLocked, '锁定态六条命令零保存请求')
  expect(
    undoPosts.length === undoBeforeLocked && redoPosts.length === redoBeforeLocked,
    '锁定态点击命令也不触发撤销 / 重做请求',
  )
  await unlockModel()

  /* ─────────── 6. 孤立节点：如实提示，不给假入口 ─────────── */

  const isolatedResponse = await page.evaluate(async () => {
    const response = await fetch('/api/struct/nodes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'create', point: [0, 0, 6] }),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  })
  expect(
    isolatedResponse.status === 200 && isolatedResponse.body?.ok === true,
    '造一个孤立节点（POST /api/struct/nodes create）',
    JSON.stringify(isolatedResponse.body?.error ?? null),
  )
  await wait(800)
  await expandGroup('nodes')
  let isolatedSelected = await selectTreeRow('isolated', 0)
  if (!isolatedSelected) {
    // SSE 还没刷新模型树时，重开页面再选一次（文档仍在工作台里）。
    await page.reload({ waitUntil: 'load', timeout: 120_000 })
    await wait(2000)
    await expandGroup('nodes')
    isolatedSelected = await selectTreeRow('isolated', 0)
  }
  expect(isolatedSelected, '模型树里选中孤立节点')
  const postsBeforeIsolated = loadPosts.length
  await clickCommand(DISPLACEMENT_COMMAND)
  await page.waitForSelector(`.bio-dialog[data-dialog-id="${DISPLACEMENT_DIALOG}"]`, {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const isolatedDialog = await dialogInfo(DISPLACEMENT_DIALOG)
  note(`孤立节点提示：目标=${isolatedDialog.target} 提示=${isolatedDialog.targetHint}`)
  expect(
    /孤立节点/.test(`${isolatedDialog.targetHint} ${isolatedDialog.targetText}`),
    '孤立节点如实提示不能施加（不伪造目标）',
    `${isolatedDialog.targetHint} ${isolatedDialog.targetText}`,
  )
  expect(isolatedDialog.target === '', '孤立节点不预填任何构件目标', isolatedDialog.target)
  expect(isolatedDialog.applyDisabled === true, '孤立节点目标下提交禁用')
  await closeDialog(DISPLACEMENT_DIALOG)
  expect(loadPosts.length === postsBeforeIsolated, '孤立节点取消后零保存请求')

  /* ─────────── 7. 四边简支板：选中面时拒绝 ─────────── */

  await selectWorkspace('plate', '四边简支方板')
  await clickTab('load')
  await expandGroup('slabs')
  await selectTreeRow('member', 1)
  const postsBeforeWrongType = loadPosts.length
  await clickCommand(DISPLACEMENT_COMMAND)
  await page.waitForSelector(`.bio-dialog[data-dialog-id="${DISPLACEMENT_DIALOG}"]`, {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const wrong = await dialogInfo(DISPLACEMENT_DIALOG)
  note(`选中面点强制位移：目标=${wrong.target} 提示=${wrong.targetHint}`)
  expect(
    wrong.targetOptions.every((value) => value === '' || Number(value) > 16),
    '强制位移下拉里没有面 #1（只列框架边梁）',
    wrong.targetOptions.join(','),
  )
  expect(
    /不能施加强制节点位移/.test(wrong.targetHint),
    '选中面点强制位移给可读提示',
    wrong.targetHint,
  )
  await closeDialog(DISPLACEMENT_DIALOG)
  expect(loadPosts.length === postsBeforeWrongType, '选中面并取消后零保存请求')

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
  try {
    child.kill('SIGTERM')
  } catch (killError) {
    note(`服务停止失败：${String(killError)}`)
  }
  await wait(500)

  const failedChecks = checks.filter((check) => !check.pass)
  note('')
  note(
    `RESULT ${failedChecks.length === 0 && failed === null ? 'PASS' : 'FAIL'} ` +
      `${checks.length - failedChecks.length}/${checks.length} checks`,
  )
  if (failed !== null) note(`ERROR ${failed instanceof Error ? failed.message : String(failed)}`)
  for (const check of failedChecks) {
    note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  }
  note(`SERVER PID=${child.pid} 已停止（SIGTERM）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (failed !== null || failedChecks.length > 0) process.exitCode = 1
}
