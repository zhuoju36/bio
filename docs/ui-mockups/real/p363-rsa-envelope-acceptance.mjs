/**
 * P363 真机验收：反应谱幅值与含 RSA 组合包络（ADR-0075）。
 *
 * 前置（工作树中的 fem-wasm 0.3.3 适配尚未写进 dist 时）：
 *   pnpm --filter @building-in-one/bio-struct-solver-femrs run build
 *
 * 用法（仓库根目录）：
 *   node docs/ui-mockups/real/p363-rsa-envelope-acceptance.mjs
 *
 * 自起演示服务（BIO_PROFILE=struct，隔离 /tmp/p363-rsa-*，独立端口 5530 起，
 * **不触碰 5199**）。FEMRS_MODULE 强制指向已安装的
 * `@building-in-one/fem-wasm@0.3.3`；同时用隔离 HOME 并清掉
 * `FEMRS_SIDECAR_BIN`，避免 native-first 走到机器上旧的 0.3.1 sidecar。
 * 求解 provenance 必须同时满足 backend=wasm / kernelVersion=0.3.3。
 *
 * 夹具：portal-frame + 模态（4 阶）+ 命名反应谱（X×1、Y×0.3）+ 反应谱工况
 * + 含 RSA 的 linear-add 组合（恒载×1 + 反应谱X×1）。
 *
 * 覆盖：
 *  A. 真实 wasm 求解：RSA 工况存在，amplitude.endForces / reactions 非空，
 *     逐方向幅值也存在；provenance 证明 wasm 0.3.3；服务端日志无原生 sidecar。
 *  B. 含 RSA 组合为 kind:'envelope'；min = S − R、max = S + R、governing 逐分量
 *     取绝对值较大一支；静力-only 组合仍是普通单值结果。
 *  C. UI：底栏结果表（RSA 行 / 包络行 / 两种说明）、工况下拉标注、RSA 与包络的
 *     “阶次 / 步”下拉只有一档、RSA 不显示缩放变形、选中构件/结点的端力 /
 *     反力 / 位移幅值与 min/max/governing 面板。
 *  D. RSA 与包络的应力 / von Mises / 变形命令显式拒绝并回执原因；平衡校核面板
 *     显式拒绝；客户端缺端力 / 反力时按 omissions 显示原因而非假零表。
 *  E. 0 pageerror / 0 非预期 console error；保存 UI 证据截图与日志。
 *
 * 日志：p363-rsa-verify-log.txt；截图：/tmp/p363-rsa-*.png。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P363_PORT ?? 5530)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DEFAULT_FEMRS = resolve(
  REPO,
  'node_modules/.pnpm/@building-in-one+fem-wasm@0.3.3/node_modules/@building-in-one/fem-wasm/femrs.js',
)
const FEMRS = process.env.FEMRS_MODULE ?? DEFAULT_FEMRS
const SOLVER_DIST = resolve(REPO, 'packages/bio-struct-solver-femrs/dist/solver.js')
const DATA_DIR = '/tmp/p363-rsa-data'
const WORKSPACE_DIR = '/tmp/p363-rsa-workspace'
const HOME_DIR = '/tmp/p363-rsa-home'
const LOG_PATH = resolve(HERE, 'p363-rsa-verify-log.txt')
const SHOT = (name) => `/tmp/p363-rsa-${name}.png`

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面 / 服务可能正在切换或请求在途。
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
    json = text === '' ? null : JSON.parse(text)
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
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 夹具 ─────────────────────────── */

/**
 * 在门式刚架上追加：命名反应谱 + 模态工况 + 反应谱工况 + 含 RSA 的 linear-add 组合。
 *
 * v8 文档新式谱输入必须走 `spec.spectrumId` 引用 `responseSpectra[]`；
 * `spec.directions[].spectrum` 仍是内联谱（多方向合成系数在这里给）。
 */
function buildAcceptanceDocument() {
  const fixture = buildWorkspace('portal-frame')
  const document = structuredClone(fixture.document)
  const points = [
    { period: 0.05, value: 2.5 },
    { period: 0.5, value: 1.2 },
    { period: 3, value: 0.3 },
  ]
  const inlineSpectrum = {
    kind: 'acceleration',
    points,
    interpolation: 'linear',
  }
  document.responseSpectra = [
    {
      id: 20,
      name: 'P363 设计反应谱',
      points,
      damping: 0.05,
      unit: 'm/s²',
      interpolation: 'linear',
      description: 'P363 真机验收：覆盖结构前 4 阶周期（0.052–0.173 s）',
    },
  ]
  document.nextId = Math.max(Number(document.nextId) || 0, 100)
  document.loadCases.push({
    name: '模态',
    type: 'modal',
    loads: [],
    spec: { type: 'modal', numModes: 4, method: 'eigen' },
  })
  document.loadCases.push({
    name: '反应谱X',
    type: 'response-spectrum',
    loads: [],
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      spectrumId: 20,
      combination: 'srss',
      damping: 0.05,
      maxModes: 4,
      directions: [
        { dir: 0, factor: 1, spectrum: inlineSpectrum },
        { dir: 1, factor: 0.3, spectrum: inlineSpectrum },
      ],
    },
  })
  document.loadCombinations.push({
    name: '地震组合',
    kind: 'linear-add',
    factors: { 恒载: 1, 反应谱X: 1 },
  })
  return document
}

/** 两个等长数组逐项最大绝对差。 */
function maxAbsDiff(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return Infinity
  let worst = 0
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (!Number.isFinite(left) || !Number.isFinite(right)) return Infinity
    const diff = Math.abs(left - right)
    if (diff > worst) worst = diff
  }
  return worst
}
function magnitudeOf(values) {
  let worst = 0
  for (const value of values ?? []) {
    if (!Number.isFinite(value)) return Infinity
    const magnitude = Math.abs(value)
    if (magnitude > worst) worst = magnitude
  }
  return worst
}
/** min = S − R、max = S + R 的逐分量最大误差。 */
function envelopeFormulaError(S, R, min, max) {
  if (!Array.isArray(S) || !Array.isArray(R) || !Array.isArray(min) || !Array.isArray(max)) {
    return Infinity
  }
  if (S.length !== R.length || min.length !== S.length || max.length !== S.length) return Infinity
  let worst = 0
  for (let index = 0; index < S.length; index += 1) {
    const low = S[index] - R[index]
    const high = S[index] + R[index]
    worst = Math.max(worst, Math.abs(low - min[index]), Math.abs(high - max[index]))
  }
  return worst
}
/** governing 逐分量取 |min| / |max| 较大者（并列取 max）的误差。 */
function governingError(min, max, governing) {
  if (!Array.isArray(min) || !Array.isArray(max) || !Array.isArray(governing)) return Infinity
  if (min.length !== max.length || governing.length !== min.length) return Infinity
  let worst = 0
  for (let index = 0; index < min.length; index += 1) {
    const expected = Math.abs(max[index]) >= Math.abs(min[index]) ? max[index] : min[index]
    worst = Math.max(worst, Math.abs(expected - governing[index]))
  }
  return worst
}

/* ─────────────────────────── 前置检查 ─────────────────────────── */

const femrsPackagePath = resolve(dirname(FEMRS), 'package.json')
let femrsVersion = null
if (existsSync(femrsPackagePath)) {
  try {
    femrsVersion = JSON.parse(readFileSync(femrsPackagePath, 'utf8')).version ?? null
  } catch {
    femrsVersion = null
  }
}
note(`FEMRS 模块：${FEMRS}`)
note(`FEMRS package.json 版本：${femrsVersion ?? '（未找到 / 无法读取）'}`)
if (
  !expect(
    existsSync(FEMRS) && femrsVersion === '0.3.3',
    '前置：FEMRS_MODULE 指向 @building-in-one/fem-wasm@0.3.3',
    `${FEMRS}（${femrsVersion ?? '?'}）`,
  )
) {
  throw new Error('FEMRS 不是已安装的 @building-in-one/fem-wasm@0.3.3；不启动验收。')
}
const solverHasModalForces =
  existsSync(SOLVER_DIST) && readFileSync(SOLVER_DIST, 'utf8').includes('solveModalWithForces')
if (
  !expect(
    solverHasModalForces,
    '前置：bio-struct-solver-femrs 构建产物含逐模力适配（否则先 build）',
    SOLVER_DIST,
  )
) {
  throw new Error(
    'solver-femrs dist 缺少逐模力适配；请先在仓库根目录执行 ' +
      '`pnpm --filter @building-in-one/bio-struct-solver-femrs run build`。',
  )
}

/* ─────────────────────────── 服务 ─────────────────────────── */

for (const dir of [DATA_DIR, WORKSPACE_DIR, HOME_DIR]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const serverEnv = {
  ...process.env,
  PORT: String(ACTUAL_PORT),
  BIO_PROFILE: 'struct',
  BIO_DATA_DIR: DATA_DIR,
  BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  FEMRS_MODULE: FEMRS,
  HOME: HOME_DIR,
}
// 关键：不要继承机器上的 FEMRS_SIDECAR_BIN；native-first 会拿旧 0.3.1 sidecar，
// 其握手不含 modal.mode-forces，RSA 幅值会被显式省略。
delete serverEnv.FEMRS_SIDECAR_BIN

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: serverEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}，HOME ${HOME_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败') || line.includes('求解后端就绪')) {
      note(`SERVER ${line}`)
    }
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
  expect(true, '① 演示服务启动（BIO_PROFILE=struct，独立端口 / 隔离数据）')

  // wasm-only 证据：启动日志应走 worker + wasm，不应出现原生 sidecar。
  expect(
    serverLines.some((line) => line.includes('求解运行时：worker（worker_threads，femrs wasm）')),
    '① 服务选择 worker + femrs wasm 求解运行时',
  )
  expect(
    !serverLines.some((line) => line.includes('原生 femrs 后端')),
    '① 未启用原生 femrs sidecar（避免旧 0.3.1 native-first）',
  )

  const document = buildAcceptanceDocument()
  const opened = await postJson('/api/struct/open', {
    document,
    mode: 'strict',
    workspace: 'portal-frame',
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    '① 验收夹具严格打开（模态 / 命名谱 / 反应谱 / 含 RSA 组合）',
    opened.text.slice(0, 240),
  )
  if (opened.status !== 200) throw new Error(`夹具打开失败：${opened.text}`)

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const waitStore = (predicate, label, timeoutMs = 30000) =>
    waitUntil(async () => {
      const state = await readStore()
      return predicate(state) ? state : null
    }, label, timeoutMs)

  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      const has = (name) => typeof store[name] === 'function'
      return {
        hasSolution: store.solution !== null,
        caseName: store.caseName,
        cases: Object.keys(store.solution?.cases ?? {}),
        combinations: Object.keys(store.solution?.combinations ?? {}),
        resultView: store.resultView,
        documentCases: (store.document?.loadCases ?? []).map((item) => item.name),
        activeCase: has('activeCase') ? store.activeCase() !== null : null,
        activeResponseSpectrum: has('activeResponseSpectrum')
          ? store.activeResponseSpectrum() !== null
          : null,
        activeEnvelope: has('activeEnvelope') ? store.activeEnvelope() !== null : null,
        hasDeformation: has('hasAvailableResult') ? store.hasAvailableResult('deformation') : null,
        hasStress: has('hasAvailableResult') ? store.hasAvailableResult('stress') : null,
        hasFrameStress: has('hasAvailableResult')
          ? store.hasAvailableResult('frameStress')
          : null,
        deformationReason: has('resultUnavailableReason')
          ? store.resultUnavailableReason('deformation')
          : null,
        stressReason: has('resultUnavailableReason')
          ? store.resultUnavailableReason('stress')
          : null,
        frameStressReason: has('resultUnavailableReason')
          ? store.resultUnavailableReason('frameStress')
          : null,
      }
    })

  const selectRibbonTab = async (id) => {
    await page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first().click()
    await wait(250)
  }
  const command = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`).first()
  const rightTab = (text) => page.locator('.bio-slot-right .bio-tab', { hasText: text }).first()
  const selectRightTab = async (text) => {
    await rightTab(text).click()
    await wait(350)
  }
  const readMenuItems = () =>
    page
      .locator('.bio-shell-ribbon-menu-item')
      .evaluateAll((items) => items.map((item) => ({ value: item.dataset.value ?? '', text: (item.textContent ?? '').trim() })))
  const openResultCaseMenu = async () => {
    await selectRibbonTab('result')
    await page.keyboard.press('Escape').catch(() => {})
    await wait(120)
    await command('struct.result.case').click()
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-menu-item').count()) > 0, '工况菜单', 5000)
    return readMenuItems()
  }
  const selectResultCase = async (name) => {
    await openResultCaseMenu()
    await page.locator(`.bio-shell-ribbon-menu-item[data-value="${name}"]`).click()
    await waitUntil(async () => (await readStore()).caseName === name, `结果工况切换到 ${name}`, 15000)
    await wait(400)
  }
  const readModeMenu = async () => {
    await selectRibbonTab('result')
    await page.keyboard.press('Escape').catch(() => {})
    await wait(120)
    await command('struct.result.mode-order').click()
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-menu-item').count()) > 0, '阶次/步菜单', 5000)
    const items = await readMenuItems()
    await page.keyboard.press('Escape')
    await wait(150)
    return items
  }
  const readViewportNotices = () =>
    page.locator('.bio-viewport-notices').first().innerText().catch(() => '')
  const readToastTexts = () =>
    page.locator('.bio-toast').allTextContents().catch(() => [])
  const clickResultCommand = async (id) => {
    await selectRibbonTab('result')
    await page.keyboard.press('Escape').catch(() => {})
    await wait(120)
    await command(id).click({ force: true })
    await wait(350)
    return readToastTexts()
  }
  const readTable = () =>
    page.evaluate(() => {
      const root = document.querySelector('.bio-bottom-tables')
      if (!root) return null
      return {
        tab: root.dataset.tab ?? null,
        note: [...root.querySelectorAll('.bio-tables-note')]
          .map((element) => element.textContent?.trim() ?? '')
          .join(' | '),
        rows: [...root.querySelectorAll('tbody tr')]
          .map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim() ?? ''))
          .filter((row) => row.length >= 2),
      }
    })
  const ensureResultsTable = async () => {
    // 正常宿主的底栏是 dock：结果表是独立的 dock 标签（AI / 命令 / 结果表 / …）；
    // 先点它，保证截图与交互都落在**可见的**结果表上。旧宿主退回表内标签。
    const dockTab = page.locator('.bio-dock-tab', { hasText: '结果表' }).first()
    if ((await dockTab.count()) > 0) {
      await dockTab.click().catch(() => {})
      await wait(300)
    } else {
      const tab = page.locator('.bio-table-tab[data-tab="results"]').first()
      if ((await tab.count()) > 0) {
        await tab.click().catch(() => {})
        await wait(200)
      }
    }
    await waitUntil(async () => {
      const table = await readTable()
      return table !== null && table.tab === 'results'
    }, '底栏「结果表」可见')
    await waitUntil(async () => {
      const table = await readTable()
      return (
        table !== null &&
        table.rows.some((row) => (row[0] ?? '').includes('反应谱X')) &&
        table.rows.some((row) => (row[0] ?? '').includes('地震组合'))
      )
    }, '结果表包含 RSA 与组合包络两行', 15000)
    return readTable()
  }
  const selectMembers = async (members, nodes = []) => {
    await page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent('bio:struct-select-request', { detail }))
      },
      { members, nodes, ...(members.length > 0 ? { id: members[members.length - 1] } : {}) },
    )
    await wait(500)
  }
  const readPanel = () =>
    page.evaluate(() => {
      const root = document.querySelector('.bio-results')
      if (!root) return null
      const rowsOf = (section) =>
        [...section.querySelectorAll('tbody tr')].map((row) =>
          [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim() ?? ''),
        )
      return {
        state: root.dataset.state ?? null,
        mode: root.dataset.mode ?? null,
        caseKind: root.dataset.caseKind ?? null,
        text: root.innerText,
        sections: [...root.querySelectorAll('.bio-selected-node-block')].map((section) => ({
          title: section.querySelector('h4')?.textContent?.trim() ?? '',
          rows: rowsOf(section),
          note: section.querySelector('.bio-selected-node-note')?.textContent?.trim() ?? '',
        })),
        elements: [...root.querySelectorAll('.bio-selected-element')].map((section) => ({
          id: section.dataset.elementId ?? '',
          type: section.querySelector('.bio-selected-element-meta')?.textContent?.trim() ?? '',
          rows: rowsOf(section),
        })),
      }
    })
  const waitPanel = async (predicate, label) => {
    await waitUntil(async () => {
      const panel = await readPanel()
      return panel !== null && predicate(panel) ? panel : null
    }, label, 15000)
    await wait(250)
    return readPanel()
  }

  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon').count()) === 1, '外壳就绪', 30000)
  await waitUntil(async () => (await page.locator('.bio-viewport canvas').count()) === 1, '三维视口挂载', 60000)
  await waitUntil(async () => (await page.locator('.bio-slot-right .bio-tab').count()) >= 4, '右栏标签', 30000)
  const initialStore = await waitStore(
    (state) => state.documentCases.includes('反应谱X') && state.documentCases.includes('模态'),
    '页面加载含 RSA 的验收文档',
    30000,
  )
  expect(
    initialStore.documentCases.includes('反应谱X') &&
      initialStore.documentCases.includes('模态') &&
      initialStore.hasSolution === false,
    '① 浏览器加载验收文档（初始无结果，RSA/模态工况在文档中）',
    initialStore.documentCases.join('/'),
  )

  /* ─────────── 真实求解（UI 命令） ─────────── */
  await selectRibbonTab('analysis')
  await command('struct.analysis.solve').click({ force: true })
  await waitUntil(async () => {
    const state = await getJson('/api/struct/state')
    return state.json?.run !== undefined && state.json?.stale === false
  }, '真实 wasm 求解完成', 120000)
  await wait(800)
  for (let round = 0; round < 5; round += 1) {
    const close = page.locator('.bio-dialog-close').last()
    if ((await close.count()) === 0) break
    await close.click().catch(() => {})
    await wait(200)
  }
  const solvedStore = await waitStore(
    (state) => state.hasSolution && typeof state.caseName === 'string',
    '求解结果落地到浏览器 store',
    60000,
  )
  expect(
    solvedStore.hasSolution &&
      solvedStore.cases.includes('反应谱X') &&
      solvedStore.combinations.includes('地震组合') &&
      solvedStore.caseName === '恒载',
    '① 浏览器 store 落地 RSA 工况与含 RSA 组合（默认选文档首工况恒载）',
    `cases=${solvedStore.cases.join('/')} combinations=${solvedStore.combinations.join('/')} case=${solvedStore.caseName}`,
  )

  /* ─────────── A. 求解结果 / 真实 wasm ─────────── */
  const state = (await getJson('/api/struct/state')).json
  expect(state?.run !== undefined && state?.stale === false, '② /api/struct/state 有当前结果')
  const result = state?.run?.result
  const provenance = result?.provenance
  expect(
    provenance?.backend === 'wasm',
    '② 求解 provenance backend=wasm（真实 WASM，不是原生 sidecar）',
    JSON.stringify({ backend: provenance?.backend, kernel: provenance?.kernelVersion }),
  )
  expect(
    provenance?.kernelVersion === '0.3.3' && provenance?.solverVersion === '0.3.3',
    '② 求解内核版本 0.3.3',
    `kernel=${provenance?.kernelVersion} solver=${provenance?.solverVersion}`,
  )

  const staticCase = result?.cases?.['恒载']
  const modalCase = result?.cases?.['模态']
  const rsaCase = result?.cases?.['反应谱X']
  const spectrum = rsaCase?.kind === 'response-spectrum' ? rsaCase.responseSpectrum : undefined
  const amplitude = spectrum?.amplitude
  const byDirection = Array.isArray(spectrum?.byDirection) ? spectrum.byDirection : []
  const env = result?.combinations?.['地震组合']
  const basicCombination = result?.combinations?.['基本组合']
  const frameCount = document.members.filter((member) => member.kind === 'frame').length

  expect(staticCase?.kind === 'static', '② 静力工况「恒载」结果存在（linear-static）')
  expect(modalCase?.kind === 'modal', '② 模态工况结果存在（4 阶）')
  expect(rsaCase?.kind === 'response-spectrum', '② RSA 工况「反应谱X」以 kind=response-spectrum 出现')
  expect(
    spectrum?.method === 'SRSS' && spectrum?.modesUsed === 4,
    '② RSA 摘要：SRSS、使用 4 阶模态',
    `method=${spectrum?.method} modesUsed=${spectrum?.modesUsed}`,
  )
  expect(
    Array.isArray(spectrum?.massRatioByDir) &&
      spectrum.massRatioByDir[0] > 0.9 &&
      spectrum.massRatioByDir[1] > 0.9,
    '② RSA 目标/实际质量参与比可读且 X、Y 达到 0.9',
    JSON.stringify(spectrum?.massRatioByDir),
  )
  expect(
    spectrum?.periodRange?.min < spectrum?.periodRange?.max,
    '② RSA 周期范围可读',
    JSON.stringify(spectrum?.periodRange),
  )
  expect(
    Array.isArray(spectrum?.directionalFactors) &&
      spectrum.directionalFactors.length === 2 &&
      spectrum.directionalFactors[0].dir === 0 &&
      spectrum.directionalFactors[0].factor === 1 &&
      spectrum.directionalFactors[1].dir === 1 &&
      spectrum.directionalFactors[1].factor === 0.3,
    '② RSA 方向系数 X×1、Y×0.3 进入结果',
    JSON.stringify(spectrum?.directionalFactors),
  )
  expect(
    byDirection.length === 2 &&
      byDirection.every((entry) => entry.amplitude?.endForces?.values?.length > 0) &&
      byDirection.every((entry) => entry.amplitude?.reactions?.length > 0),
    '② RSA 逐方向幅值：两个方向都有端力与反力',
    byDirection.map((entry) => `dir${entry.dir}:forces=${entry.amplitude?.endForces?.values?.length ?? 0},reactions=${entry.amplitude?.reactions?.length ?? 0}`).join(' '),
  )

  const rsaEndForces = amplitude?.endForces
  const rsaReactions = amplitude?.reactions
  expect(
    rsaEndForces !== undefined &&
      Array.isArray(rsaEndForces.values) &&
      rsaEndForces.values.length === frameCount * 12,
    '② RSA amplitude.endForces 非空（逐模端力幅值，4 单元 × 12 分量）',
    `len=${rsaEndForces?.values?.length ?? 0}`,
  )
  expect(
    rsaEndForces !== undefined &&
      rsaEndForces.elementIds?.length === frameCount &&
      rsaEndForces.offsets?.length === frameCount + 1 &&
      rsaEndForces.bases?.length === frameCount &&
      rsaEndForces.types?.length === frameCount &&
      rsaEndForces.bases.every((basis) => basis === 'local') &&
      rsaEndForces.types.every((type) => type === 'frame3d'),
    '② RSA 端力表沿用 CSR 布局、局部 12 元组口径（bases/types）',
    JSON.stringify({ ids: rsaEndForces?.elementIds, bases: rsaEndForces?.bases, types: rsaEndForces?.types }),
  )
  expect(
    rsaEndForces !== undefined &&
      Array.isArray(rsaEndForces.values) &&
      rsaEndForces.values.some((value) => Number.isFinite(value) && value !== 0),
    '② RSA 端力幅值有真实非零数值',
  )
  const expectedDofs = (state?.run?.dofs ?? 0) * document.joints.length
  expect(
    Array.isArray(rsaReactions) &&
      rsaReactions.length === expectedDofs &&
      rsaReactions.some((value) => Number.isFinite(value) && value !== 0),
    '② RSA amplitude.reactions 非空且长度 = 自由度总数',
    `len=${rsaReactions?.length ?? 0} expected=${expectedDofs}`,
  )
  expect(
    Array.isArray(amplitude?.reactionDofs) && amplitude.reactionDofs.length > 0,
    '② RSA 反力幅值给出有效 reactionDofs',
    JSON.stringify(amplitude?.reactionDofs),
  )
  expect(
    Array.isArray(amplitude?.omissions) && amplitude.omissions.length === 0,
    '② 真实 0.3.3 内核未把端力/反力列为缺项（omissions 为空）',
    JSON.stringify(amplitude?.omissions),
  )
  expect(
    Array.isArray(spectrum?.warnings) && spectrum.warnings.length === 0,
    '② 谱覆盖范围与模态数足够（无精度/外推 warning）',
    JSON.stringify(spectrum?.warnings),
  )

  // 组合包络：kind:'envelope'，min/max/governing 与 S ± R 逐分量一致。
  expect(env?.kind === 'envelope', '③ 含 RSA 的 linear-add 组合以 kind=envelope 出现')
  expect(
    basicCombination !== undefined && !('kind' in basicCombination),
    '③ 静力-only 组合「基本组合」仍是普通单值组合（不凭空加 envelope）',
    JSON.stringify({ kind: basicCombination?.kind }),
  )
  expect(
    Array.isArray(env?.sources) &&
      env.sources.length === 2 &&
      env.sources.some((source) => source.name === '恒载' && source.kind === 'static' && source.factor === 1) &&
      env.sources.some(
        (source) =>
          source.name === '反应谱X' && source.kind === 'response-spectrum' && source.factor === 1,
      ),
    '③ 包络来源：恒载×1（static）+ 反应谱X×1（response-spectrum）',
    JSON.stringify(env?.sources),
  )
  expect(
    Array.isArray(env?.omissions) && env.omissions.length === 0,
    '③ 包络无缺项（端力 / 反力 / 位移三量齐全）',
    JSON.stringify(env?.omissions),
  )
  const minBranch = env?.min
  const maxBranch = env?.max
  const governing = env?.governing
  expect(
    minBranch?.displacements !== undefined &&
      maxBranch?.displacements !== undefined &&
      governing?.displacements !== undefined,
    '③ 包络位移 min/max/governing 存在',
  )
  expect(
    minBranch?.reactions !== undefined &&
      maxBranch?.reactions !== undefined &&
      governing?.reactions !== undefined,
    '③ 包络反力 min/max/governing 存在',
  )
  expect(
    minBranch?.localEndForces?.values !== undefined &&
      maxBranch?.localEndForces?.values !== undefined &&
      governing?.localEndForces?.values !== undefined,
    '③ 包络端力 min/max/governing 存在',
  )
  expect(
    minBranch?.localEndForces?.elementIds?.join(',') === rsaEndForces?.elementIds?.join(',') &&
      maxBranch?.localEndForces?.elementIds?.join(',') === rsaEndForces?.elementIds?.join(','),
    '③ 包络端力表与 RSA / 静力共享 elementIds 排序',
  )

  // S = 恒载，R = |系数| × RSA 幅值；本组合系数为 1 → min=S−R、max=S+R。
  const dispR = spectrum?.combined ?? []
  const dispError = envelopeFormulaError(
    staticCase?.displacements ?? [],
    dispR,
    minBranch?.displacements ?? [],
    maxBranch?.displacements ?? [],
  )
  const dispScale = Math.max(1, magnitudeOf(staticCase?.displacements), magnitudeOf(dispR))
  expect(
    dispError <= 1e-9 * dispScale,
    '③ 包络位移 min = 恒载 − RSA、max = 恒载 + RSA（逐分量）',
    `maxErr=${dispError}`,
  )
  const reactionR = rsaReactions ?? []
  const reactionError = envelopeFormulaError(
    staticCase?.reactions ?? [],
    reactionR,
    minBranch?.reactions ?? [],
    maxBranch?.reactions ?? [],
  )
  const reactionScale = Math.max(1, magnitudeOf(staticCase?.reactions), magnitudeOf(reactionR))
  expect(
    reactionError <= 1e-9 * reactionScale,
    '③ 包络反力 min = 恒载 − RSA、max = 恒载 + RSA（逐分量）',
    `maxErr=${reactionError}`,
  )
  const forceR = rsaEndForces?.values ?? []
  const forceError = envelopeFormulaError(
    staticCase?.localEndForces?.values ?? [],
    forceR,
    minBranch?.localEndForces?.values ?? [],
    maxBranch?.localEndForces?.values ?? [],
  )
  const forceScale = Math.max(1, magnitudeOf(staticCase?.localEndForces?.values), magnitudeOf(forceR))
  expect(
    forceError <= 1e-9 * forceScale,
    '③ 包络端力 min = 恒载 − RSA、max = 恒载 + RSA（逐分量）',
    `maxErr=${forceError}`,
  )
  const govDispError = governingError(
    minBranch?.displacements ?? [],
    maxBranch?.displacements ?? [],
    governing?.displacements ?? [],
  )
  const govReactionError = governingError(
    minBranch?.reactions ?? [],
    maxBranch?.reactions ?? [],
    governing?.reactions ?? [],
  )
  const govForceError = governingError(
    minBranch?.localEndForces?.values ?? [],
    maxBranch?.localEndForces?.values ?? [],
    governing?.localEndForces?.values ?? [],
  )
  expect(
    govDispError === 0 && govReactionError === 0 && govForceError === 0,
    '③ governing 逐分量取 |min|/|max| 较大者（并列取 max）',
    `dispErr=${govDispError} reactionErr=${govReactionError} forceErr=${govForceError}`,
  )

  note(
    `关键数值：RSA endForces(elem1)=[${(rsaEndForces?.values ?? []).slice(0, 12).join(', ')}]`,
  )
  note(`关键数值：RSA reactions(node1)=[${(rsaReactions ?? []).slice(0, 6).join(', ')}]`)
  note(
    `关键数值：包络位移 node2 uX min/max=` +
      `${minBranch?.displacements?.[6] ?? '?'}/${maxBranch?.displacements?.[6] ?? '?'}`,
  )
  note(
    `关键数值：包络端力 elem1 轴力 min/max=` +
      `${minBranch?.localEndForces?.values?.[0] ?? '?'}/${maxBranch?.localEndForces?.values?.[0] ?? '?'}`,
  )
  note(
    `关键数值：包络反力 node1 FX min/max=` +
      `${minBranch?.reactions?.[0] ?? '?'}/${maxBranch?.reactions?.[0] ?? '?'}`,
  )

  /* ─────────── C. UI：结果表 / 工况下拉 ─────────── */
  const table = await ensureResultsTable()
  expect(table.tab === 'results', '④ 底栏「结果表」可见')
  expect(
    table.note.includes('组合包络（逐分量取最不利）'),
    '④ 结果表说明含「组合包络（逐分量取最不利）」',
    table.note.slice(0, 200),
  )
  expect(
    table.note.includes('反应谱工况显示位移 / 端力 / 反力正幅值'),
    '④ 结果表说明含 RSA 正幅值口径',
    table.note.slice(0, 240),
  )
  const rsaRow = table.rows.find((row) => (row[0] ?? '').includes('反应谱X'))
  const envRow = table.rows.find((row) => (row[0] ?? '').includes('地震组合'))
  expect(
    rsaRow !== undefined &&
      rsaRow[0].includes('反应谱（幅值）') &&
      rsaRow[1] !== '—' &&
      rsaRow[3] !== '—' &&
      rsaRow[5] !== '—',
    '④ 结果表 RSA 行标注「反应谱（幅值）」，位移 / 端力 / 反力三列可读',
    JSON.stringify(rsaRow),
  )
  expect(
    envRow !== undefined &&
      envRow[0].includes('组合包络') &&
      envRow[1].includes('min') &&
      envRow[1].includes('max') &&
      envRow[1].includes('主控') &&
      envRow[3].includes('min') &&
      envRow[3].includes('max') &&
      envRow[3].includes('主控') &&
      envRow[5].includes('min') &&
      envRow[5].includes('max') &&
      envRow[5].includes('主控'),
    '④ 结果表包络行标注「组合包络」，位移 / 端力 / 反力均给出 min/max/governing',
    JSON.stringify(envRow),
  )
  await page.screenshot({ path: SHOT('results-table') })

  const caseMenuItems = await openResultCaseMenu()
  const rsaMenuItem = caseMenuItems.find((item) => item.value === '反应谱X')
  const envMenuItem = caseMenuItems.find((item) => item.value === '地震组合')
  expect(
    rsaMenuItem !== undefined && rsaMenuItem.text.includes('反应谱'),
    '④ 工况下拉把「反应谱X」标为反应谱',
    rsaMenuItem?.text,
  )
  expect(
    envMenuItem !== undefined && envMenuItem.text.includes('组合包络'),
    '④ 工况下拉把「地震组合」标为组合包络',
    envMenuItem?.text,
  )
  await page.screenshot({ path: SHOT('case-menu') })
  await page.keyboard.press('Escape')

  /* ─────────── C. RSA 当前工况 ─────────── */
  await selectResultCase('反应谱X')
  const rsaStore = await readStore()
  expect(
    rsaStore.caseName === '反应谱X' &&
      rsaStore.activeResponseSpectrum === true &&
      rsaStore.activeEnvelope === false,
    '⑤ 选中 RSA 工况：store 识别为 response-spectrum',
    `case=${rsaStore.caseName}`,
  )
  expect(
    rsaStore.hasDeformation === false && rsaStore.activeCase === false,
    '⑤ RSA 无带符号变形：hasAvailableResult(deformation)=false、activeCase=null',
    JSON.stringify({ hasDeformation: rsaStore.hasDeformation, activeCase: rsaStore.activeCase }),
  )
  expect(
    /不提供带符号变形|不显示缩放变形|正幅值/.test(rsaStore.deformationReason ?? ''),
    '⑤ RSA 变形不可用给出明确原因（不把正幅值伪装成协调变形）',
    rsaStore.deformationReason,
  )
  const rsaModeItems = await readModeMenu()
  expect(
    rsaModeItems.length === 1 &&
      rsaModeItems[0].value === 'amplitude' &&
      rsaModeItems[0].text === '幅值 / 包络',
    '⑤ RSA「阶次 / 步」下拉只有一档「幅值 / 包络」',
    JSON.stringify(rsaModeItems),
  )
  expect(
    !rsaModeItems.some((item) => /阶|第|步|Mode|Step/.test(item.text)),
    '⑤ RSA 下拉不列模态阶次 / 帧 / 荷载步',
    JSON.stringify(rsaModeItems),
  )
  await page.screenshot({ path: SHOT('rsa-mode-menu') }).catch(() => {})
  const controlState = async (id) =>
    page
      .locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
      .first()
      .evaluate((element) => ({
        disabled: element.disabled === true,
        ariaDisabled: element.getAttribute('aria-disabled'),
        title: element.getAttribute('title'),
      }))
      .catch(() => null)
  const rsaScaleControl = await controlState('struct.result.scale-mode')
  const rsaContourControl = await controlState('struct.result.contour')
  expect(
    rsaScaleControl !== null &&
      (rsaScaleControl.disabled === true || rsaScaleControl.ariaDisabled === 'true'),
    '⑤ RSA 禁用「放大」（不显示缩放变形；切回静力 / 包络恢复）',
    JSON.stringify(rsaScaleControl),
  )
  expect(
    rsaContourControl !== null &&
      (rsaContourControl.disabled === true || rsaContourControl.ariaDisabled === 'true'),
    '⑤ RSA 禁用「着色」（没有可着色的位移幅值云图）',
    JSON.stringify(rsaContourControl),
  )

  await waitUntil(
    async () => (await readViewportNotices()).includes('不显示缩放变形'),
    'RSA 视口注明不显示缩放变形',
    10000,
  )
  expect(
    (await readViewportNotices()).includes('不显示缩放变形'),
    '⑤ RSA 视口说明「不显示缩放变形；带符号包络请选择含反应谱的组合工况」',
    (await readViewportNotices()).slice(0, 200),
  )

  // 应力 / von Mises / 变形命令显式拒绝，视图不被切走。
  const rsaViewBefore = (await readStore()).resultView
  const deformToasts = await clickResultCommand('struct.result.deformation')
  expect(
    deformToasts.some((text) => text.includes('不提供带符号变形') || text.includes('正幅值')),
    '⑤ RSA 点「变形」显式拒绝并回执原因',
    JSON.stringify(deformToasts.slice(-2)),
  )
  expect(
    (await readStore()).resultView === rsaViewBefore,
    '⑤ RSA 点「变形」不切入缩放变形视图',
    (await readStore()).resultView,
  )
  const stressToasts = await clickResultCommand('struct.result.stress')
  expect(
    stressToasts.some((text) => text.includes('不提供应力 / 冯米斯应力')),
    '⑤ RSA 点「应力」显式拒绝并回执原因',
    JSON.stringify(stressToasts.slice(-2)),
  )
  expect(
    (await readStore()).resultView === rsaViewBefore,
    '⑤ RSA 点「应力」不切换视图',
    (await readStore()).resultView,
  )
  const vomToasts = await clickResultCommand('struct.result.frame-stress.von-mises')
  expect(
    vomToasts.some((text) => text.includes('不提供应力 / 冯米斯应力')),
    '⑤ RSA 点「冯米斯应力」显式拒绝并回执原因',
    JSON.stringify(vomToasts.slice(-2)),
  )
  expect(
    (await readStore()).resultView === rsaViewBefore,
    '⑤ RSA 点「冯米斯应力」不切换视图',
    (await readStore()).resultView,
  )
  expect(
    rsaStore.hasStress === false &&
      rsaStore.hasFrameStress === false &&
      /不提供应力/.test(rsaStore.stressReason ?? '') &&
      /不提供应力/.test(rsaStore.frameStressReason ?? ''),
    '⑤ RSA store 层显式标记应力 / 冯米斯不可用并给出原因',
    `${rsaStore.stressReason} | ${rsaStore.frameStressReason}`,
  )

  // 选中构件：RSA 端力幅值面板。
  await selectRightTab('结果')
  await selectMembers([1], [])
  const rsaMemberPanel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'response-spectrum',
    'RSA 构件端力幅值面板',
  )
  expect(
    rsaMemberPanel.text.includes('反应谱（幅值）') &&
      rsaMemberPanel.text.includes('反应谱端力是正幅值'),
    '⑥ RSA 构件面板标注反应谱（幅值）与正幅值口径',
  )
  expect(
    rsaMemberPanel.text.includes('SRSS') &&
      rsaMemberPanel.text.includes('模态 4 阶') &&
      rsaMemberPanel.text.includes('方向系数 X×1、Y×0.3') &&
      rsaMemberPanel.text.includes('质量参与'),
    '⑥ RSA 摘要显示组合方法 / 模态数 / 质量参与比 / 方向系数',
  )
  expect(
    rsaMemberPanel.elements.length === 1 &&
      rsaMemberPanel.elements[0].rows.length === 6 &&
      rsaMemberPanel.elements[0].rows.some((row) => row.slice(1).some((cell) => /[1-9]/.test(cell))),
    '⑥ RSA 端力幅值按 6 个局部分量展示且有非零数值',
    JSON.stringify(rsaMemberPanel.elements[0]?.rows?.slice(0, 2)),
  )
  await page.screenshot({ path: SHOT('rsa-member') })

  // 选中结点：RSA 位移与反力幅值。
  await selectMembers([], [1])
  const rsaNode1Panel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'response-spectrum' && panel.mode === 'node',
    'RSA 结点反力幅值面板',
  )
  const rsaNode1Reactions = rsaNode1Panel.sections.find((section) => section.title === '反力')
  expect(
    rsaNode1Panel.text.includes('反应谱位移为正幅值') &&
      rsaNode1Panel.text.includes('反力振幅为正幅值；只列出 reactionDofs 中的有效约束 DOF'),
    '⑥ RSA 结点面板说明位移 / 反力的正幅值口径与 reactionDofs 范围',
  )
  expect(
    rsaNode1Reactions !== undefined &&
      rsaNode1Reactions.rows.some(
        (row) => row[0] === 'FX' && /kN/.test(row[1] ?? '') && row[1] !== '0 kN',
      ),
    '⑥ RSA 结点 #1 反力幅值有真实非零值（只列有效约束 DOF）',
    JSON.stringify(rsaNode1Reactions?.rows?.slice(0, 2)),
  )
  await page.screenshot({ path: SHOT('rsa-node') })
  await selectMembers([], [2])
  const rsaNode2Panel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'response-spectrum' && panel.mode === 'node',
    'RSA 结点位移幅值面板',
  )
  const rsaNode2Displacements = rsaNode2Panel.sections.find((section) => section.title === '位移')
  expect(
    rsaNode2Displacements !== undefined &&
      rsaNode2Displacements.rows.some((row) => row[1] !== '0 m' && row[1] !== '0 rad'),
    '⑥ RSA 结点 #2 位移幅值可读且存在非零分量',
    JSON.stringify(rsaNode2Displacements?.rows?.slice(0, 2)),
  )

  // 平衡校核在 RSA 下显式拒绝。
  await selectRightTab('分析')
  await waitUntil(async () => (await page.locator('.bio-balance-section').count()) > 0, '平衡校核区域', 10000)
  const rsaBalanceText = await page.locator('.bio-balance-section').first().innerText()
  expect(
    rsaBalanceText.includes('整体平衡校核') &&
      rsaBalanceText.includes('反应谱工况只给出正幅值') &&
      rsaBalanceText.includes('不能做整体平衡校核'),
    '⑦ RSA 平衡校核显式拒绝（正幅值无反力/荷载相位）',
    rsaBalanceText.slice(0, 200),
  )
  await page.screenshot({ path: SHOT('rsa-balance') })

  /* ─────────── C. 含 RSA 的包络组合 ─────────── */
  await selectResultCase('地震组合')
  const envStore = await readStore()
  expect(
    envStore.caseName === '地震组合' &&
      envStore.activeEnvelope === true &&
      envStore.activeResponseSpectrum === false,
    '⑧ 选中含 RSA 组合：store 识别为 envelope',
    `case=${envStore.caseName}`,
  )
  expect(
    envStore.hasDeformation === true,
    '⑧ 包络变形可用（governing 支，逐分量取最不利）',
    JSON.stringify({ hasDeformation: envStore.hasDeformation }),
  )
  const envModeItems = await readModeMenu()
  expect(
    envModeItems.length === 1 &&
      envModeItems[0].value === 'envelope' &&
      envModeItems[0].text === '包络（逐分量取最不利）',
    '⑧ 含 RSA 组合「阶次 / 步」下拉只有一档「包络（逐分量取最不利）」',
    JSON.stringify(envModeItems),
  )
  await waitUntil(
    async () =>
      (await readViewportNotices()).includes('组合包络（逐分量取最不利）'),
    '包络视口说明',
    10000,
  )
  expect(
    (await readViewportNotices()).includes('组合包络（逐分量取最不利）'),
    '⑧ 包络视口显式标注「组合包络（逐分量取最不利）」',
    (await readViewportNotices()).slice(0, 200),
  )

  const envViewBefore = (await readStore()).resultView
  const envStressToasts = await clickResultCommand('struct.result.stress')
  expect(
    envStressToasts.some((text) => text.includes('组合包络（含反应谱）不提供应力 / 冯米斯应力')),
    '⑧ 包络点「应力」显式拒绝并回执原因',
    JSON.stringify(envStressToasts.slice(-2)),
  )
  expect(
    (await readStore()).resultView === envViewBefore,
    '⑧ 包络点「应力」不切换视图',
    (await readStore()).resultView,
  )
  const envVomToasts = await clickResultCommand('struct.result.frame-stress.von-mises')
  expect(
    envVomToasts.some((text) => text.includes('组合包络（含反应谱）不提供应力 / 冯米斯应力')),
    '⑧ 包络点「冯米斯应力」显式拒绝并回执原因',
    JSON.stringify(envVomToasts.slice(-2)),
  )
  expect(
    envStore.hasStress === false &&
      envStore.hasFrameStress === false &&
      /不提供应力/.test(envStore.stressReason ?? '') &&
      /不提供应力/.test(envStore.frameStressReason ?? ''),
    '⑧ 包络 store 层显式标记应力 / 冯米斯不可用并给出原因',
    `${envStore.stressReason} | ${envStore.frameStressReason}`,
  )

  // 选中构件：包络端力 min / max / governing。
  await selectRightTab('结果')
  await selectMembers([1], [])
  const envMemberPanel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'envelope',
    '包络构件端力面板',
  )
  expect(
    envMemberPanel.text.includes('组合包络') &&
      envMemberPanel.text.includes('组合包络（逐分量取最不利）') &&
      envMemberPanel.text.includes('组合来源：恒载×1、反应谱X×1（RSA）'),
    '⑨ 包络构件面板标注组合包络、来源与逐分量语义',
  )
  const envAxial = envMemberPanel.elements[0]?.rows?.find((row) => row[0]?.includes('轴力 N'))
  expect(
    envAxial !== undefined &&
      envAxial[1]?.includes('min') &&
      envAxial[1]?.includes('max') &&
      envAxial[1]?.includes('主控') &&
      envAxial[2]?.includes('min') &&
      envAxial[2]?.includes('max') &&
      envAxial[2]?.includes('主控'),
    '⑨ 包络端力逐分量显示 min / max / 主控（i、j 端）',
    JSON.stringify(envAxial),
  )
  await page.screenshot({ path: SHOT('envelope-member') })

  // 选中结点：包络位移 / 反力 min / max / governing。
  await selectMembers([], [2])
  const envNode2Panel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'envelope' && panel.mode === 'node',
    '包络结点位移面板',
  )
  const envNode2Displacements = envNode2Panel.sections.find((section) => section.title === '位移')
  expect(
    envNode2Panel.text.includes('组合包络按逐分量 min / max 显示') &&
      envNode2Panel.text.includes('组合包络（逐分量取最不利）'),
    '⑨ 包络结点面板标注逐分量 min/max 与组合包络语义',
  )
  expect(
    envNode2Displacements !== undefined &&
      envNode2Displacements.rows.some(
        (row) => row.length === 4 && /min|max/.test(row[1]) === false && row[1] !== row[2],
      ),
    '⑨ 包络结点位移逐分量给出 min / max / 主控，且存在 min≠max 的分量',
    JSON.stringify(envNode2Displacements?.rows?.slice(0, 2)),
  )
  await selectMembers([], [1])
  const envNode1Panel = await waitPanel(
    (panel) => panel.state === 'ready' && panel.caseKind === 'envelope' && panel.mode === 'node',
    '包络结点反力面板',
  )
  const envNode1Reactions = envNode1Panel.sections.find((section) => section.title === '反力')
  expect(
    envNode1Reactions !== undefined &&
      envNode1Reactions.rows.some(
        (row) => row.length === 4 && /kN/.test(row[1] ?? '') && /kN/.test(row[2] ?? '') && row[1] !== row[2],
      ),
    '⑨ 包络结点 #1 反力逐分量给出 min / max / 主控，且 min≠max',
    JSON.stringify(envNode1Reactions?.rows?.slice(0, 2)),
  )
  await page.screenshot({ path: SHOT('envelope-node') })

  // 平衡校核在包络下显式拒绝。
  await selectRightTab('分析')
  await waitUntil(async () => (await page.locator('.bio-balance-section').count()) > 0, '平衡校核区域', 10000)
  const envBalanceText = await page.locator('.bio-balance-section').first().innerText()
  expect(
    envBalanceText.includes('含反应谱的组合是逐分量 min/max 包络') &&
      envBalanceText.includes('不能做整体平衡校核'),
    '⑩ 包络平衡校核显式拒绝（min/max 不对应单一受力状态）',
    envBalanceText.slice(0, 200),
  )
  await page.screenshot({ path: SHOT('envelope-balance') })

  /* ─────────── D. 从静力应力视图切到 RSA / 包络：空白有原因 ─────────── */
  await selectResultCase('恒载')
  await selectRibbonTab('result')
  await page.keyboard.press('Escape').catch(() => {})
  await wait(120)
  await command('struct.result.stress').click({ force: true })
  await waitUntil(async () => (await readStore()).resultView === 'stress', '静力切到应力视图', 10000)
  await selectResultCase('反应谱X')
  await waitUntil(
    async () => (await readViewportNotices()).includes('反应谱工况不提供应力 / 冯米斯应力'),
    'RSA 残留应力视图给出原因',
    10000,
  )
  expect(
    (await readViewportNotices()).includes('反应谱工况不提供应力 / 冯米斯应力'),
    '⑬ 从静力应力视图切到 RSA：空白云图显式说明原因（不静默留旧图）',
    (await readViewportNotices()).slice(0, 200),
  )
  await selectResultCase('地震组合')
  await waitUntil(
    async () => (await readViewportNotices()).includes('组合包络（含反应谱）不提供应力 / 冯米斯应力'),
    '包络残留应力视图给出原因',
    10000,
  )
  expect(
    (await readViewportNotices()).includes('组合包络（含反应谱）不提供应力 / 冯米斯应力'),
    '⑬ 从静力应力视图切到含 RSA 包络：空白云图显式说明原因',
    (await readViewportNotices()).slice(0, 200),
  )

  /* ─────────── E. 客户端缺项降级（不伪造零表） ─────────── */
  const degradation = await page.evaluate(async () => {
    const { buildSelectedResult } = await import(
      '/plugins/bio-plugin-struct-workbench/selected-result.js'
    )
    const fixtures = await import('/plugins/bio-plugin-struct-workbench/test/fixtures.js')
    const missing = fixtures.sampleRunWithResponseSpectrum()
    missing.result.cases['反应谱'] = {
      kind: 'response-spectrum',
      responseSpectrum: fixtures.sampleResponseSpectrumCase({
        amplitude: {
          reactions: undefined,
          reactionDofs: [],
          omittedReactionDofs: [],
          omissions: [
            { quantity: 'end-forces', reason: '求解内核未恢复逐模端力' },
            { quantity: 'reactions', reason: '求解内核未恢复约束反力' },
          ],
        },
      }),
    }
    const view = {
      document: fixtures.sampleDocument(),
      selectionSet: { members: [1], nodes: [] },
      run: missing,
      stale: false,
      memberToElements: new Map([[1, [101]]]),
      resultCase: '反应谱',
    }
    const member = buildSelectedResult(view)
    const node = buildSelectedResult({ ...view, selectionSet: { members: [], nodes: [2] } })
    return {
      memberRows: member.rows.length,
      memberProblems: member.problems,
      nodeReactionRows: node.reactions?.rows?.length ?? null,
      nodeReactionNote: node.reactions?.note ?? null,
    }
  })
  expect(
    degradation.memberRows === 0 &&
      degradation.memberProblems.some((text) => text.includes('求解内核未恢复逐模端力')),
    '⑪ RSA 缺端力时按 omissions 显示原因，不显示假零表',
    JSON.stringify(degradation),
  )
  expect(
    degradation.nodeReactionRows === 0 &&
      typeof degradation.nodeReactionNote === 'string' &&
      degradation.nodeReactionNote.includes('求解内核未恢复约束反力'),
    '⑪ RSA 缺反力时按 omissions 显示原因，不显示假零表',
    String(degradation.nodeReactionNote),
  )

  /* ─────────── F. 错误与日志 ─────────── */
  expect(pageErrors.length === 0, '⑫ 0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !/Failed to load resource: the server responded with a status of 404 \(Not Found\)/.test(text),
  )
  expect(
    unexpectedConsoleErrors.length === 0,
    '⑫ 0 非预期 console error',
    JSON.stringify(unexpectedConsoleErrors.slice(0, 3)),
  )
  expect(
    serverLines.every((line) => !line.includes('原生 femrs 后端')),
    '⑫ 服务端全程未使用原生 femrs sidecar',
  )
  const screenshotPaths = [
    SHOT('results-table'),
    SHOT('case-menu'),
    SHOT('rsa-mode-menu'),
    SHOT('rsa-member'),
    SHOT('rsa-node'),
    SHOT('rsa-balance'),
    SHOT('envelope-member'),
    SHOT('envelope-node'),
    SHOT('envelope-balance'),
  ]
  expect(
    screenshotPaths.every((path) => existsSync(path)),
    '⑫ UI 证据截图已保存',
    screenshotPaths.map((path) => path.split('/').pop()).join(' / '),
  )
  note(`截图：${screenshotPaths.join(' ')}`)

  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  note(`最近服务端日志：\n${serverLines.slice(-40).join('\n')}`)
  checks.push({ label: '验收脚本未捕获异常', pass: false, detail: String(error) })
  exitCode = 1
} finally {
  if (browser !== null) {
    await browser.close().catch(() => {})
  }
  if (child.exitCode === null) {
    child.kill('SIGTERM')
    await wait(800)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`断言：${checks.length} 条；PASS ${passed}，FAIL ${failed}`)
  note(`结论：${exitCode === 0 ? 'PASS' : 'FAIL'}`)
  note(`日志：${LOG_PATH}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exitCode = exitCode
}
