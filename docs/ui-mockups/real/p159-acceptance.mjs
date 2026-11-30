/**
 * P159 真机验收：底栏只保留「结果表 / 校验问题 / 消息」三个标签，结果表只留概览。
 *
 * P272 更新：这三个标签已从独立 bottom 面板并入 AI 助手所在的 dock strip。
 * 本脚本的读取/切换因此改为"活动 dock 面板 + dock 标签"，其余断言（概览列、
 * 数据对拍、过期空态、未知标签回退）保持原口径。
 *
 * 用户裁决原文：「底部栏只需要保留消息、校验问题和结果表，结果表只需要保留概览
 * 的内容，其他全部移除」。
 *
 * 夹具：`examples/three-story-frame.project.json`（三层框架；恒载 / 活载 / 风 /
 * 温度 / 模态 / 时程 / 屈曲等多条工况）。
 *
 * 覆盖：
 *   ① 底栏正好 3 个标签，顺序 结果表 / 校验问题 / 消息；没有构件表 / 荷载表；
 *   ② 默认标签是结果表；概览六列；没有任何分量选择器（概览/位移/轴力/剪力/
 *      扭矩/弯矩/实体应力按钮）；
 *   ③ Ribbon「结果表」命令能重新打开已折叠的底栏并切到结果表；切到校验问题 /
 *      消息正常；点结果视图命令不改变底栏标签与列集合；
 *   ④ 概览列头 / 恒载行与 `run.result.cases` 独立对拍；未知 / 历史标签 id
 *      回退到结果表；
 *   ⑤ 未求解空态、过期空态、0 条非预期 console error；
 *   ⑥ 截图 p159-01-tabs / p159-02-overview / p159-03-issues-messages。
 *
 * 端口 5221，数据 / 工作区在 `/tmp/p159-*`，退出即清理。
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
const PORT = Number(process.env.BIO_P159_PORT ?? 5221)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p159-data'
const WORKSPACE_DIR = '/tmp/p159-workspace'
const WORKSPACE_NAME = '三层框架示例'
const WORKSPACE_ID = `default:${WORKSPACE_NAME}`
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p159-verify-log.txt')
// P272 起三张表并进 dock strip：内容在**当前活动**的 dock 面板里，
// 另外两个面板保持挂载但 hidden（dock 的契约）。所有读取都限定活动面板，
// 否则会把隐藏面板的表头/行一起算进来。
const TABLES = '.bio-dock-panel:not([hidden]) .bio-bottom-tables'
const DOCK = '.bio-dock'

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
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

/* ───────────────────── 底栏读取 / 交互 ───────────────────── */

async function tableTab(page) {
  // 活动 dock 标签的 id 去掉 `struct.` 前缀，与旧的表标签 id 对齐。
  const dockId = await page
    .locator('.bio-dock-panel:not([hidden])')
    .first()
    .getAttribute('data-dock-id')
  return typeof dockId === 'string' && dockId.startsWith('struct.') ? dockId.slice(7) : dockId
}

async function tabLabels(page) {
  // 三个表入口现在是 dock strip 上的标签（与 AI 并列），不再是面板内部 tab。
  return page
    .locator('.bio-dock-tab[data-dock-id^="struct."] .bio-dock-tab-title')
    .evaluateAll((elements) => elements.map((element) => (element.textContent ?? '').trim()))
}

async function headers(page) {
  return page.locator(`${TABLES} thead th`).evaluateAll((elements) =>
    elements.map((element) => (element.textContent ?? '').trim()),
  )
}

async function resultRows(page) {
  return page.locator(`${TABLES} tbody tr`).evaluateAll((rows) =>
    rows
      .map((row) => [...row.querySelectorAll('td')].map((cell) => (cell.textContent ?? '').trim()))
      .filter((cells) => cells.length > 0),
  )
}

async function clickTab(page, id) {
  await page.locator(`${DOCK} .bio-dock-tab[data-dock-id="struct.${id}"]`).first().click()
  await wait(350)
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
  await wait(450)
}

async function captureTable(page, name) {
  const path = resolve(HERE, name)
  await page.locator(TABLES).first().screenshot({ path })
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
        if (best === null || magnitude > best.magnitude) {
          best = { magnitude, index }
        }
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
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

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

  /* ── ① 打开底栏：3 个标签 / 顺序 / 默认结果表 / 无旧入口 ── */
  await activateRibbonTab(page, '结果')
  await clickCommand(page, 'struct.result.table')
  await page.waitForSelector(TABLES, { timeout: 60_000 })
  await wait(400)

  const labels = await tabLabels(page)
  expect(
    JSON.stringify(labels) === JSON.stringify(['结果表', '校验问题', '消息']),
    '底栏正好 3 个标签，顺序 结果表 / 校验问题 / 消息',
    labels.join(' | '),
  )
  expect((await tableTab(page)) === 'results', '默认活动标签是结果表', String(await tableTab(page)))
  expect(
    (await page.locator(`${TABLES} [data-tab="members"]`).count()) === 0,
    '没有构件表标签',
  )
  expect(
    (await page.locator(`${TABLES} [data-tab="loads"]`).count()) === 0,
    '没有荷载表标签',
  )
  expect(
    (await page.locator(`${TABLES} [data-component]`).count()) === 0,
    '结果表没有分量选择按钮（data-component）',
  )
  const buttonTexts = await page.locator(`${TABLES} button`).evaluateAll((elements) =>
    elements.map((element) => (element.textContent ?? '').trim()),
  )
  const banned = ['概览', '位移', '轴力', '剪力', '扭矩', '弯矩', '实体应力']
  expect(
    buttonTexts.every((text) => !banned.some((word) => text.includes(word))),
    '底栏按钮里没有概览/位移/轴力/剪力/扭矩/弯矩/实体应力',
    buttonTexts.join(' | '),
  )
  expect(
    (await page.locator(TABLES).first().innerText()).includes('尚未求解'),
    '未求解：结果表显示「尚未求解」空态',
  )
  await captureTable(page, 'p159-01-tabs.png')

  /* ── ② 求解后：概览列 / 行与结果数据独立对拍 ── */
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
  await page.waitForFunction(
    () => document.querySelectorAll(`${'.bio-bottom-tables'} tbody tr`).length > 0,
    null,
    { timeout: 60_000 },
  )
  await wait(500)

  const overviewHeads = await headers(page)
  expect(
    JSON.stringify(overviewHeads) ===
      JSON.stringify(['工况', '最大位移', '位置', '最大弯矩', '位置', '支座反力']),
    '概览列头保持 工况 / 最大位移 / 位置 / 最大弯矩 / 位置 / 支座反力',
    overviewHeads.join(' | '),
  )

  const state = (await api('/api/struct/state')).body
  const cases = Object.keys(state.run?.result?.cases ?? {})
  expect(cases.includes('恒载') && cases.includes('活载'), '结果含恒载 / 活载两条工况', cases.join(','))
  const expected = await expectedOverviewOf(page, '恒载')
  const rows = await resultRows(page)
  const deadRow = rows.find((cells) => cells[0] === '恒载')
  expect(deadRow !== undefined, '概览有恒载行', JSON.stringify(rows.map((cells) => cells[0])))
  if (deadRow !== undefined) {
    expect(deadRow[1] === expected.displacement, '恒载最大位移与 run.result.cases 对拍', `${deadRow[1]} / ${expected.displacement}`)
    expect(deadRow[2] === expected.displacementAt, '恒载最大位移位置对拍', `${deadRow[2]} / ${expected.displacementAt}`)
    expect(deadRow[3] === expected.moment, '恒载最大弯矩与 localEndForces 对拍', `${deadRow[3]} / ${expected.moment}`)
    expect(deadRow[4] === expected.momentAt, '恒载最大弯矩位置对拍', `${deadRow[4]} / ${expected.momentAt}`)
    expect(deadRow[5] === expected.reaction, '恒载支座反力与 run.result.cases 对拍', `${deadRow[5]} / ${expected.reaction}`)
    note(`  恒载概览：${deadRow.join(' | ')}`)
  }
  await captureTable(page, 'p159-02-overview.png')

  /* ── ③ 切到校验问题 / 消息；点结果视图不改变底栏 ── */
  await clickTab(page, 'issues')
  expect((await tableTab(page)) === 'issues', '切到校验问题标签')
  const issuesText = await page.locator(TABLES).first().innerText()
  expect(
    /级别/.test(issuesText) || /没有校验问题|无法读取校验问题/.test(issuesText),
    '校验问题表有表头或明确空态',
    issuesText.replace(/\s+/g, ' ').slice(0, 100),
  )

  await activateRibbonTab(page, '结果')
  await clickCommand(page, 'struct.result.moment-mz')
  await wait(500)
  expect(
    (await tableTab(page)) === 'issues',
    '点结果视图「弯矩 M_z」不把底栏切回结果表',
    String(await tableTab(page)),
  )
  expect(
    (await page.locator(`${TABLES} [data-component]`).count()) === 0,
    '点结果视图后仍然没有分量选择器',
  )

  await clickTab(page, 'messages')
  expect((await tableTab(page)) === 'messages', '切到消息标签')
  const messagesText = await page.locator(TABLES).first().innerText()
  expect(
    /时间/.test(messagesText) || /还没有收到结构事件/.test(messagesText),
    '消息表有表头或明确空态',
    messagesText.replace(/\s+/g, ' ').slice(0, 100),
  )
  await captureTable(page, 'p159-03-issues-messages.png')

  /* ── ④ Ribbon「结果表」命令能重新展开已收起的 dock 并选中结果表 ── */
  const dockCollapsed = () =>
    page.locator(DOCK).evaluate((element) => element.classList.contains('is-collapsed'))
  const collapseButton = page.locator(`${DOCK} [data-role="dock-collapse"]`)
  if ((await collapseButton.getAttribute('aria-expanded')) === 'true') {
    await collapseButton.click()
    await wait(300)
  }
  expect(await dockCollapsed(), 'dock 收起后只剩标签条')
  await clickCommand(page, 'struct.result.table')
  await wait(600)
  expect(!(await dockCollapsed()), 'Ribbon「结果表」命令重新展开 dock')
  expect(
    (await tableTab(page)) === 'results',
    'Ribbon「结果表」命令选中结果表',
    String(await tableTab(page)),
  )

  /* ── ⑤ 未知 / 历史标签 id 回退到结果表（纯函数 + 命令入口） ── */
  const fallback = await page.evaluate(async () => {
    const tables = await import('/plugins/bio-plugin-struct-workbench/tables.js')
    const view = {
      document: null,
      run: { dofs: 6, result: { cases: {} } },
      stale: false,
    }
    return {
      ids: tables.TABLE_TAB_SPECS.map((tab) => tab.id),
      memberColumns: tables.buildTables(view, 'members').columns.map((column) => column.key),
      loadColumns: tables.buildTables(view, 'loads').columns.map((column) => column.key),
      bogusColumns: tables.buildTables(view, 'nope').columns.map((column) => column.key),
      showMember: tables.showTablesTab({}, 'members'),
      showLoad: tables.showTablesTab({}, 'loads'),
    }
  })
  expect(
    JSON.stringify(fallback.ids) === JSON.stringify(['results', 'issues', 'messages']),
    'TABLE_TAB_SPECS 只有三个 id',
    fallback.ids.join(','),
  )
  expect(
    JSON.stringify(fallback.memberColumns) ===
      JSON.stringify(['case', 'maxDisplacement', 'displacementAt', 'maxMoment', 'momentAt', 'reaction']),
    'buildTables 对历史 members 标签回退到结果表概览',
    fallback.memberColumns.join(','),
  )
  expect(
    JSON.stringify(fallback.loadColumns) === JSON.stringify(fallback.memberColumns),
    'buildTables 对历史 loads 标签回退到结果表概览',
    fallback.loadColumns.join(','),
  )
  expect(
    JSON.stringify(fallback.bogusColumns) === JSON.stringify(fallback.memberColumns),
    'buildTables 对未知标签回退到结果表概览',
    fallback.bogusColumns.join(','),
  )
  expect(fallback.showMember === false, 'showTablesTab 拒绝 members 标签')
  expect(fallback.showLoad === false, 'showTablesTab 拒绝 loads 标签')

  /* ── ⑥ 编辑模型 → 结果过期：旧数字消失 ── */
  const unlocked = await api('/api/struct/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: false }),
  })
  expect(
    unlocked.status === 200 && unlocked.body?.locked === false,
    '解锁模型（求解后自动锁，编辑前需要解锁）',
    `HTTP ${unlocked.status}`,
  )
  const memberId = state.document?.members?.[0]?.id ?? 1
  const moved = await api('/api/struct/transform', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'translate',
      targets: { memberIds: [memberId] },
      delta: [0, 0, 0.01],
    }),
  })
  expect(
    moved.status === 200 && moved.body?.ok === true,
    `平移构件 #${memberId} 制造过期结果`,
    `HTTP ${moved.status}`,
  )
  await page.waitForFunction(
    async () => {
      const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
      return store.state.stale === true
    },
    null,
    { timeout: 60_000 },
  )
  await wait(500)
  const staleText = await page.locator(TABLES).first().innerText()
  expect(/结果已过期/.test(staleText), '过期：结果表显示「结果已过期」')
  expect(
    !/0\.\d+ mm|kN·m|90 kN/.test(staleText),
    '过期：旧位移 / 弯矩 / 反力数字全部消失',
    staleText.replace(/\s+/g, ' ').slice(0, 160),
  )

  /* ── ⑦ 控制台 0 error ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP159 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P159 验收日志（底栏 3 标签 + 结果表仅概览）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) => `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
