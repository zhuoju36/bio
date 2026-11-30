/**
 * P272 真机验收：结构工作台三张表并入 AI 助手所在的底部 dock strip。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p272-acceptance.mjs
 *
 * 自起演示服务（端口 5310，隔离 /tmp/p272-*，BIO_PROFILE=struct），
 * 夹具 `examples/bio-demo-web/examples/three-story-frame.project.json`：
 *
 *  ① 底部 dock strip 上同时有 AI 助手与「结果表 / 校验问题 / 消息」，
 *     后三者的 order 30/40/50 排在 AI（20）之后；
 *  ② 旧 bottom 面板不再注册：bottom 槽位里没有 `struct-workbench.tables`；
 *  ③ 每个 dock 标签固定一张表，面板内部**没有**第二套标签条；
 *  ④ Ribbon「结果表」命令激活 dock 标签（收起状态下也会展开）；
 *  ⑤ 求解前后：未求解空态、概览列/行与 run.result.cases 独立对拍；
 *  ⑥ 校验问题行点击选中构件；校验问题/消息徽标（error 数 / 未读）；
 *  ⑦ 消息标签记录 struct/* 事件；切走后的新事件点亮未读，切回清除；
 *  ⑧ 三个标签共享 dock 高度、表格内容区自己滚动（不撑高）；
 *  ⑨ 刷新后活动 dock 标签由 localStorage 恢复，命令入口仍可用；
 *  ⑩ 0 pageerror / 0 非预期 console error；截图 p272-01…04。
 *
 * 断言 ≥25。日志写 p272-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P272_PORT ?? 5310)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p272-data'
const WORKSPACE_DIR = '/tmp/p272-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p272-verify-log.txt')

const DOCK = '.bio-dock'
const DOCK_TAB = `${DOCK} .bio-dock-tab`
const DOCK_PANEL = `${DOCK} .bio-dock-panel`
const RESULT_ID = 'struct.results'
const ISSUE_ID = 'struct.issues'
const MESSAGE_ID = 'struct.messages'
const DOCK_IDS = [RESULT_ID, ISSUE_ID, MESSAGE_ID]

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(run, label, timeoutMs = 60_000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 服务 ─────────────────────────── */

const serverLines = []
let buffer = ''
let child = null
let browser = null

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        serverLines.push(line)
        if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
      }
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

/* ─────────────────────────── HTTP ─────────────────────────── */

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  let body = text
  try {
    body = JSON.parse(text)
  } catch {
    // 非 JSON 保留原文。
  }
  return { status: response.status, body }
}

async function solveAll() {
  const response = await fetch(`${BASE}api/solve/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspace: WORKSPACE_ID }),
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'unparsed', line }
      }
    })
  const error = lines.find((line) => line.type === 'error')
  const result = lines.find((line) => line.type === 'result')
  return { ok: result !== undefined, error, result: result?.result, lines }
}

/* ───────────────────── 页面读取 / 交互 ───────────────────── */

async function dockTabIds(page) {
  return page.locator(DOCK_TAB).evaluateAll((elements) =>
    elements.map((element) => element.dataset.dockId ?? element.dataset.dockTab ?? ''),
  )
}

async function activeDockId(page) {
  return page
    .locator(`${DOCK_PANEL}:not([hidden])`)
    .first()
    .getAttribute('data-dock-id')
}

async function activeTableTab(page) {
  return page
    .locator(`${DOCK_PANEL}:not([hidden]) .bio-bottom-tables`)
    .first()
    .getAttribute('data-tab')
}

async function clickDock(page, id) {
  await page.locator(`${DOCK_TAB}[data-dock-id="${id}"]`).click()
  await wait(350)
}

async function dockHeight(page) {
  return page.locator(DOCK).evaluate((element) => element.getBoundingClientRect().height)
}

async function activateRibbonTab(page, label) {
  const handle = page.locator('.bio-shell-ribbon-tab', { hasText: label }).first()
  await handle.waitFor({ state: 'visible', timeout: 60_000 })
  await handle.click()
  await wait(300)
}

async function clickCommand(page, commandId) {
  const button = page.locator(`[data-command="${commandId}"]`).first()
  await button.waitFor({ state: 'visible', timeout: 30_000 })
  await button.click({ force: true })
  await wait(500)
}

async function headers(page) {
  return page
    .locator(`${DOCK_PANEL}:not([hidden]) thead th`)
    .evaluateAll((elements) => elements.map((element) => (element.textContent ?? '').trim()))
}

async function resultRows(page) {
  return page.locator(`${DOCK_PANEL}:not([hidden]) tbody tr`).evaluateAll((rows) =>
    rows
      .map((row) => [...row.querySelectorAll('td')].map((cell) => (cell.textContent ?? '').trim()))
      .filter((cells) => cells.length > 0),
  )
}

async function capture(page, name) {
  await page.locator(DOCK).screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

/** 独立对拍：从 `run.result.cases` 重算概览一行（不经表格代码）。 */
async function expectedOverviewOf(page, caseName) {
  return page.evaluate(async (name) => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    const units = await import('/plugins/bio-plugin-struct-workbench/units.js')
    const run = store.state.run
    const caseResult = run?.result?.cases?.[name]
    const dofs = run?.dofs

    const maxTranslation = (values) => {
      if (!Array.isArray(values) || !Number.isInteger(dofs) || dofs < 1) return null
      let best = null
      for (let index = 0; index < values.length; index += 1) {
        const value = values[index]
        if (!Number.isFinite(value)) continue
        if (index % dofs >= 3) continue
        const magnitude = Math.abs(value)
        if (best === null || magnitude > best.magnitude) best = { magnitude, index }
      }
      return best
    }

    const displacement = maxTranslation(caseResult?.displacements)
    const reaction = maxTranslation(caseResult?.reactions)
    let moment = null
    const endForces = caseResult?.localEndForces
    if (
      endForces !== undefined &&
      Array.isArray(endForces.values) &&
      Array.isArray(endForces.offsets) &&
      Array.isArray(endForces.elementIds)
    ) {
      for (let segment = 0; segment < endForces.elementIds.length; segment += 1) {
        const start = endForces.offsets[segment]
        const end = endForces.offsets[segment + 1]
        if (!Number.isInteger(start) || !Number.isInteger(end) || end - start !== 12) continue
        if ((endForces.bases?.[segment] ?? 'local') !== 'local') continue
        if ((endForces.types?.[segment] ?? 'frame3d') !== 'frame3d') continue
        for (const position of [4, 5, 10, 11]) {
          const value = endForces.values[start + position]
          if (!Number.isFinite(value)) continue
          if (moment === null || Math.abs(value) > Math.abs(moment.value)) {
            moment = { value, elementId: endForces.elementIds[segment] }
          }
        }
      }
    }

    return {
      displacement: displacement === null ? '—' : units.toDisplayLength(displacement.magnitude),
      displacementAt:
        displacement === null || !Number.isInteger(dofs)
          ? '—'
          : `结点 ${Math.floor(displacement.index / dofs) + 1}`,
      moment: moment === null ? '—' : units.toDisplayMoment(moment.value),
      momentAt: moment === null ? '—' : `单元 #${moment.elementId}`,
      reaction: reaction === null ? '—' : units.toDisplayForce(reaction.magnitude),
    }
  }, caseName)
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

let exitCode = 0
try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  const ignoredErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    // 演示服务在未选择工作区时会先报一条"数据源未连接"的结构面板提示；
    // 它是平台既有行为，不属于本任务的回归口径。
    if (/未连接数据源|not connected/.test(text)) ignoredErrors.push(text)
    else errors.push(text)
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('dialog', async (dialog) => {
    errors.push(`原生 dialog：${dialog.type()}`)
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)

  /* ── ① 三个 tab 与 AI 在同一条 dock strip ── */
  await page.waitForSelector(DOCK, { timeout: 60_000 })
  expect(await page.locator(DOCK).isVisible(), '底部 dock 可见（不再是独立 bottom 表格面板）')

  const ids = await dockTabIds(page)
  expect(
    DOCK_IDS.every((id) => ids.includes(id)),
    'dock strip 上有 结果表 / 校验问题 / 消息 三个标签',
    ids.join(','),
  )
  expect(ids.includes('bio-plugin-ai.assistant') || ids.includes('ai'), 'AI 助手与三个表标签在同一条 strip', ids.join(','))
  const aiIndex = ids.findIndex((id) => id === 'bio-plugin-ai.assistant' || id === 'ai')
  const structIndexes = DOCK_IDS.map((id) => ids.indexOf(id))
  expect(
    aiIndex >= 0 && structIndexes.every((index) => index > aiIndex),
    '三个表标签排在 AI 之后（order 30/40/50 > AI 20）',
    `ai=${aiIndex} struct=${structIndexes.join(',')}`,
  )
  expect(
    JSON.stringify(structIndexes) ===
      JSON.stringify([...structIndexes].sort((left, right) => left - right)),
    '三个表标签顺序是 结果表 → 校验问题 → 消息',
    structIndexes.join(','),
  )

  /* ── ② 不再注册 bottom tables 面板；每个 dock 面板固定一张表 ── */
  expect(
    (await page.locator('.bio-slot-bottom [data-panel="struct-workbench.tables"]').count()) === 0,
    'bottom 槽位没有 struct-workbench.tables（旧面板已移除）',
  )
  expect(
    (await page.locator('.bio-slot-bottom .bio-bottom-tables').count()) === 0,
    'bottom 槽位没有第二份表格（不重复）',
  )

  const panelTabs = await page.locator(`${DOCK_PANEL} .bio-bottom-tables`).evaluateAll((elements) =>
    elements.map((element) => element.dataset.tab ?? ''),
  )
  expect(
    JSON.stringify(panelTabs) === JSON.stringify(['results', 'issues', 'messages']),
    '三个 dock 面板各自固定 results / issues / messages',
    panelTabs.join(','),
  )
  expect(
    (await page.locator(`${DOCK} .bio-table-tab`).count()) === 0,
    'dock 面板内部不再画第二套小标签条',
  )
  expect(
    (await page.locator(`${DOCK_PANEL} [data-component]`).count()) === 0,
    '结果表没有分量选择器（与 P159 裁决一致）',
  )

  /* ── ③ Ribbon「结果表」命令激活 dock 标签（收起也展开） ── */
  await activateRibbonTab(page, '结果')
  await clickCommand(page, 'struct.result.table')
  await wait(500)
  expect((await activeDockId(page)) === RESULT_ID, '命令激活 dock「结果表」', String(await activeDockId(page)))
  expect((await activeTableTab(page)) === 'results', '活动面板的表格是 results')
  expect(
    (await page.locator(`${DOCK_PANEL}:not([hidden]) .bio-bottom-tables`).innerText()).includes('尚未求解'),
    '未求解：结果表显示「尚未求解」空态',
  )

  const collapse = page.locator(`${DOCK} [data-role="dock-collapse"]`)
  if ((await collapse.getAttribute('aria-expanded')) === 'true') {
    await collapse.click()
    await wait(300)
  }
  expect(
    await page.locator(DOCK).evaluate((element) => element.classList.contains('is-collapsed')),
    'dock 可以收起',
  )
  await clickCommand(page, 'struct.result.table')
  await wait(600)
  expect(
    !(await page.locator(DOCK).evaluate((element) => element.classList.contains('is-collapsed'))),
    '命令在收起状态下重新展开 dock',
  )
  expect((await activeDockId(page)) === RESULT_ID, '展开后仍停在「结果表」')

  await capture(page, 'p272-01-dock-tabs.png')

  /* ── ④ 求解后：概览列 / 行独立对拍 ── */
  const solved = await solveAll()
  if (!solved.ok) {
    throw new Error(`求解失败：${JSON.stringify(solved.error ?? solved.lines?.slice(-2))}`)
  }
  note(
    `求解完成：${solved.result?.cases?.length ?? '?'} 个静力工况，` +
      `${solved.result?.dofs ?? '?'} dof，${solved.result?.elapsedMs ?? '?'} ms`,
  )
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.run !== undefined && store.state.stale === false
    },
    null,
    { timeout: 120_000 },
  )
  await waitUntil(
    async () => (await page.locator(`${DOCK_PANEL}:not([hidden]) tbody tr`).count()) > 0,
    '结果表出现数据行',
    60_000,
  )

  const overviewHeads = await headers(page)
  expect(
    JSON.stringify(overviewHeads) ===
      JSON.stringify(['工况', '最大位移', '位置', '最大弯矩', '位置', '支座反力']),
    '结果表概览列保持 工况 / 最大位移 / 位置 / 最大弯矩 / 位置 / 支座反力',
    overviewHeads.join(' | '),
  )
  const state = (await api('/api/struct/state')).body
  const cases = Object.keys(state.run?.result?.cases ?? {})
  expect(cases.includes('恒载') && cases.includes('活载'), '结果含恒载 / 活载两条工况', cases.join(','))
  const expected = await expectedOverviewOf(page, '恒载')
  const rows = await resultRows(page)
  const deadRow = rows.find((cells) => cells[0] === '恒载')
  expect(deadRow !== undefined, '结果表有恒载行', JSON.stringify(rows.map((cells) => cells[0])))
  if (deadRow !== undefined) {
    expect(deadRow[1] === expected.displacement, '恒载最大位移与 run.result.cases 对拍', `${deadRow[1]} / ${expected.displacement}`)
    expect(deadRow[2] === expected.displacementAt, '恒载最大位移位置对拍', `${deadRow[2]} / ${expected.displacementAt}`)
    expect(deadRow[3] === expected.moment, '恒载最大弯矩与 localEndForces 对拍', `${deadRow[3]} / ${expected.moment}`)
    expect(deadRow[4] === expected.momentAt, '恒载最大弯矩位置对拍', `${deadRow[4]} / ${expected.momentAt}`)
    expect(deadRow[5] === expected.reaction, '恒载支座反力与 run.result.cases 对拍', `${deadRow[5]} / ${expected.reaction}`)
    note(`  恒载概览：${deadRow.join(' | ')}`)
  }
  await capture(page, 'p272-02-results.png')

  /* ── ⑤ 校验问题：行点击联动 + error 徽标 ── */
  const heightOnResults = await dockHeight(page)
  await clickDock(page, ISSUE_ID)
  expect((await activeDockId(page)) === ISSUE_ID, '点 dock 标签切到「校验问题」')
  expect((await activeTableTab(page)) === 'issues', '活动面板的表格是 issues')
  const issuesText = await page
    .locator(`${DOCK_PANEL}:not([hidden]) .bio-bottom-tables`)
    .innerText()
  expect(
    /级别/.test(issuesText) || /没有校验问题|无法读取校验问题/.test(issuesText),
    '校验问题表有表头或明确空态',
    issuesText.replace(/\s+/g, ' ').slice(0, 100),
  )

  // 夹具的校验清单可能为空：注入一条可关联构件的问题，验证"行点击 → 选中"。
  const injectedIssue = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    const existing = Array.isArray(store.state.documentIssues) ? store.state.documentIssues : []
    if (existing.some((issue) => issue?.severity === 'error' && Number.isInteger(issue?.subject))) {
      return existing.find((issue) => issue?.severity === 'error' && Number.isInteger(issue?.subject))
    }
    const memberId = store.state.document?.members?.[0]?.id ?? 1
    const issue = {
      code: 'member-corners-missing',
      severity: 'error',
      subject: memberId,
      message: 'P272 验收注入：构件角点缺失',
    }
    store.state.documentIssues = [issue, ...existing]
    store.repaint()
    return issue
  })
  await wait(400)
  const issueRows = await page.locator(`${DOCK_PANEL}:not([hidden]) tbody tr[data-index]`).count()
  expect(issueRows > 0, '校验问题表渲染出数据行', String(issueRows))
  const firstIssueRow = page.locator(`${DOCK_PANEL}:not([hidden]) tbody tr[data-index="0"]`).first()
  await firstIssueRow.click()
  await wait(400)
  const selection = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    return store.state.selection
  })
  expect(
    selection?.kind === 'member' && selection?.id === injectedIssue.subject,
    '点校验问题行选中对应构件（与画布/属性面板同一 store）',
    JSON.stringify(selection),
  )
  const issueBadge = page.locator(`${DOCK_TAB}[data-dock-id="${ISSUE_ID}"] .bio-dock-tab-badge`)
  expect(await issueBadge.isVisible(), '校验问题标签显示 error 徽标')
  expect(/^\d+$/.test((await issueBadge.innerText()).trim()), 'error 徽标文本是错误条数', (await issueBadge.innerText()).trim())

  /* ── ⑥ 消息：事件记录 / 未读 / 切回清除 ── */
  await clickDock(page, MESSAGE_ID)
  expect((await activeDockId(page)) === MESSAGE_ID, '点 dock 标签切到「消息」')
  expect((await activeTableTab(page)) === 'messages', '活动面板的表格是 messages')
  const messagesText = await page
    .locator(`${DOCK_PANEL}:not([hidden]) .bio-bottom-tables`)
    .innerText()
  expect(
    /struct\/(document|result)-changed/.test(messagesText) || /还没有收到结构事件/.test(messagesText),
    '消息表列出 struct/* 事件或明确空态',
    messagesText.replace(/\s+/g, ' ').slice(0, 120),
  )
  await capture(page, 'p272-03-issues-messages.png')

  // 切到结果表（消息失活）→ 伪造一条 struct 事件 → 未读徽标点亮。
  await clickDock(page, RESULT_ID)
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.applyEvent('struct/document-changed', { invalidated: ['member:p272'] })
  })
  await wait(500)
  const messageBadge = page.locator(`${DOCK_TAB}[data-dock-id="${MESSAGE_ID}"] .bio-dock-tab-badge`)
  expect(await messageBadge.isVisible(), '消息失活时新事件点亮未读徽标')
  expect((await messageBadge.innerText()).trim() === '1', '未读徽标累计 1 条', (await messageBadge.innerText()).trim())
  await clickDock(page, MESSAGE_ID)
  expect(!(await messageBadge.isVisible()), '切回消息标签后未读徽标清除')
  const messagesAfter = await page
    .locator(`${DOCK_PANEL}:not([hidden]) .bio-bottom-tables`)
    .innerText()
  expect(/文档已变更/.test(messagesAfter), '新事件同时出现在消息表里')

  /* ── ⑦ 共享高度：切换标签不跳；表格内容区自己滚动 ── */
  const heightOnMessages = await dockHeight(page)
  await clickDock(page, ISSUE_ID)
  const heightOnIssues = await dockHeight(page)
  expect(
    Math.abs(heightOnResults - heightOnMessages) <= 1 && Math.abs(heightOnIssues - heightOnMessages) <= 1,
    '三个标签共享 dock 高度（切换不跳）',
    `${heightOnResults}/${heightOnMessages}/${heightOnIssues}`,
  )
  const contentScroll = await page
    .locator(`${DOCK_PANEL}:not([hidden]) .bio-table-content`)
    .evaluate((element) => getComputedStyle(element).overflowY)
  expect(
    contentScroll === 'auto' || contentScroll === 'scroll',
    '表格内容区自己滚动（不靠撑高 dock）',
    contentScroll,
  )
  const dockBox = await page.locator(DOCK).boundingBox()
  expect(
    dockBox !== null && dockBox.height < 500,
    'dock 高度有上界（未被表格行数撑开）',
    dockBox === null ? 'null' : String(dockBox.height),
  )
  await capture(page, 'p272-04-badges.png')

  /* ── ⑧ 刷新：活动 dock 标签持久化，命令入口仍可用 ── */
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector(DOCK, { timeout: 60_000 })
  await wait(1500)
  const idsAfterReload = await dockTabIds(page)
  expect(
    DOCK_IDS.every((id) => idsAfterReload.includes(id)),
    '刷新后三个表标签仍在 dock strip',
    idsAfterReload.join(','),
  )
  expect(
    (await activeDockId(page)) === ISSUE_ID,
    '刷新后恢复上次活动的 dock 标签（struct.issues）',
    String(await activeDockId(page)),
  )
  await activateRibbonTab(page, '结果')
  await clickCommand(page, 'struct.result.table')
  await wait(600)
  expect((await activeDockId(page)) === RESULT_ID, '刷新后命令入口仍能激活「结果表」')

  /* ── ⑨ 控制台 / 页面错误 ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))

  note(`断言 ${checks.filter((check) => check.pass).length}/${checks.length} 通过`)
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  await stopServer()
  const failed = checks.filter((check) => !check.pass)
  if (failed.length > 0) exitCode = 1
  const summary = [
    '# P272 验收日志（结构工作台三表并入 dock strip）',
    '',
    `- 端口：${PORT}（BIO_PROFILE=struct）`,
    `- 夹具：${PROJECT_SRC}`,
    `- 断言：${checks.length - failed.length}/${checks.length} 通过`,
    failed.length === 0 ? '- 结论：PASS' : `- 结论：FAIL（${failed.map((check) => check.label).join('；')}）`,
    '',
    '## 明细',
    '',
    ...log,
  ].join('\n')
  try {
    writeFileSync(LOG_PATH, `${summary}\n`)
  } catch {
    // 日志写失败不影响退出码。
  }
  process.exitCode = exitCode
}
