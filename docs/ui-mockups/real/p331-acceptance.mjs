/**
 * P331 真机验收：钢 / 混凝土设计的「D/C 云图」在**三维结果视图**里显示，
 * 且运行验算/云图入口按服务端状态禁用；基础包与专业插件保持解耦。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p331-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p331-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① 解耦：基础结构包（含 client）无 steel/concrete import；两个 provider 均已注册；
 *  ② 未求解：钢「运行验算」禁用（请先完成结构求解）、钢「D/C 云图」禁用（请先运行验算）；
 *  ③ 求解后：「运行验算」变可用、云图仍禁用；
 *  ④ 运行验算：直接开始、不再弹结果对话框，成功 toast 摘要；云图变可用；
 *  ⑤ 点「D/C 云图」：三维 resultColor 视图、provider 命中、色条/构件色就绪、无对话框；
 *  ⑥ 改设计参数：旧结果过期 → 云图重新禁用（提示过期），重新运行恢复；
 *  ⑦ 混凝土同样一轮（含 `concrete.dc` provider 与三维云图）；
 *  ⑧ 禁用混凝土 / 钢插件：provider、页签、命令消失，基础视口正常；重新启用恢复；
 *  ⑨ 0 pageerror / 0 console error。
 *
 * 断言 ≥30。日志写 p331-verify-log.txt，截图写本目录 p331-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P331_PORT ?? 5491)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p331-acc-data'
const WORKSPACE_DIR = '/tmp/p331-acc-ws'
const SCREENSHOT_DIR = HERE
const LOG_PATH = resolve(HERE, 'p331-verify-log.txt')

/** 基础结构 6 包（P296 口径）+ 客户端目录（P326 起把 client/ 也算基础包）。 */
const BASE_ROOTS = [
  'packages/bio-struct-model/src',
  'packages/bio-struct-analysis/src',
  'packages/bio-plugin-struct-workbench/src',
  'packages/bio-plugin-struct-tools/src',
  'packages/bio-plugin-struct/src',
  'packages/bio-struct-solver-femrs/src',
  'packages/bio-plugin-struct/client',
  'packages/bio-plugin-struct-workbench/client',
]

const STEEL_RUN = 'steel.run'
const STEEL_CLOUD = 'steel.cloud'
const CONCRETE_RUN = 'concrete.run'
const CONCRETE_CLOUD = 'concrete.cloud'
const STEEL_RESULT_COLOR = 'struct.result.color.steel-utilization'
const CONCRETE_RESULT_COLOR = 'struct.result.color.concrete.dc'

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

/** 递归扫基础结构包源码，找 steel / concrete 插件的 import（解耦硬约束）。 */
function scanBasePackagesForDisciplines() {
  const steel = []
  const concrete = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!/\.(ts|js|mjs)$/.test(entry.name)) continue
      const text = readFileSync(path, 'utf8')
      if (/bio-plugin-steel-design|from ['"]\.?\/?steel-design/.test(text)) steel.push(path)
      if (/bio-plugin-concrete-design|from ['"]\.?\/?concrete-design/.test(text)) concrete.push(path)
    }
  }
  for (const root of BASE_ROOTS) {
    const dir = join(REPO, root)
    try {
      if (statSync(dir).isDirectory()) walk(dir)
    } catch {
      // 包被删/未检出不是解耦失败。
    }
  }
  return { steel, concrete }
}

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

/* ─────────────────────────── 演示服务 ─────────────────────────── */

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

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const t = (id) => page.locator(`.bio-shell-ribbon-tab`, { hasText: id }).first()
  const selectTabText = async (text) => {
    await t(text).click()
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
  const waitButtonTitle = (id, text, label, timeoutMs = 30000) =>
    waitUntil(async () => ((await buttonState(id))?.title ?? '').includes(text), label, timeoutMs)
  const waitButtonEnabled = (id, label, timeoutMs = 30000) =>
    waitUntil(async () => (await buttonState(id))?.disabled === false, label, timeoutMs)

  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        resultView: store.resultView,
        resultColorProviderId: store.resultColorProviderId,
        solution: store.solution !== null,
      }
    })
  const readProviders = () =>
    page.evaluate(async () => {
      const registry = await import('/plugins/bio-plugin-struct/result-color.js')
      return registry.listResultColorProviders().map((provider) => ({
        id: provider.id,
        label: typeof provider.label === 'function' ? provider.label() : provider.label,
        unit: provider.unit ?? null,
      }))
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

  /** 等页面外壳 + 两个专业客户端加载完。 */
  const bootPage = async (workspace, { expectSteel = true, expectConcrete = true } = {}) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-workspace-select').count()) === 1,
      '外壳就绪',
      40000,
    )
    const tabs = await waitUntil(async () => {
      const texts = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      if (texts.length < 7) return false
      if (expectSteel && !texts.includes('钢结构')) return false
      if (expectConcrete && !texts.includes('混凝土')) return false
      if (!expectSteel && texts.includes('钢结构')) return false
      if (!expectConcrete && texts.includes('混凝土')) return false
      return texts
    }, '功能区页签就绪', 60000)
    await waitUntil(
      async () => (await page.locator('.bio-viewport canvas').count()) === 1,
      '三维视口就绪',
      40000,
    )
    return tabs
  }

  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 300000)
    // 求解有 warning（例如混凝土夹具的等效地震力提示）时按设计**不会**自动
    // 关对话框；先显式关闭，否则后续点 Ribbon 会被遮罩拦住。求解进行中按钮是
    // disabled，要等它真的可点（或对话框自己关掉）再动。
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

  const expectProvider = (providers, id, label) => {
    const provider = providers.find((entry) => entry.id === id)
    expect(provider !== undefined, `provider 注册：${id}`, JSON.stringify(providers))
    if (provider !== undefined) expect(provider.label === label, `provider label：${id}`, String(provider.label))
  }

  /* ═══════════ ① 解耦 + provider + 初始禁用态（钢） ═══════════ */

  const tabsAtStart = await bootPage('steel-frame')
  expect(true, 'steel-frame 工作区打开（结构 + 工作台 + 钢/混凝土客户端装配完成）')
  expect(tabsAtStart.includes('钢结构'), '钢结构页签存在', tabsAtStart.join(' / '))
  expect(tabsAtStart.includes('混凝土'), '混凝土页签存在', tabsAtStart.join(' / '))

  const decouple = scanBasePackagesForDisciplines()
  expect(decouple.steel.length === 0, 'P331-01 基础包（含 client）无 steel-design import', decouple.steel.join(','))
  expect(decouple.concrete.length === 0, 'P331-01 基础包（含 client）无 concrete-design import', decouple.concrete.join(','))

  const providersAtStart = await readProviders()
  expectProvider(providersAtStart, 'steel-utilization', '钢结构 D/C 利用率')
  expectProvider(providersAtStart, 'concrete.dc', '混凝土 D/C')

  const steelStateBefore = await getJson('/api/steel/state')
  expect(steelStateBefore.status === 200, 'GET /api/steel/state 200', String(steelStateBefore.status))
  expect(steelStateBefore.json?.analysisReady === false, 'P331-02 未求解时服务端 analysisReady=false', String(steelStateBefore.json?.analysisReady))
  expect(steelStateBefore.json?.result === null, 'P331-02 未验算时 result=null')

  await selectTabText('钢结构')
  await waitButtonTitle(STEEL_RUN, '请先完成结构求解', 'P331-02 未求解时运行验算禁用并说明原因')
  expect((await buttonState(STEEL_RUN))?.disabled === true, 'P331-02 未求解时「运行验算」禁用')
  await waitButtonTitle(STEEL_CLOUD, '请先运行验算', 'P331-02 未验算时云图禁用并说明原因')
  expect((await buttonState(STEEL_CLOUD))?.disabled === true, 'P331-02 未验算时「D/C 云图」禁用')

  /* ═══════════ ② 求解 → 运行验算 → 三维云图（钢） ═══════════ */

  await solveViaRibbon()
  expect(true, 'P331-03 真机 femrs 求解完成')
  const steelStateSolved = await getJson('/api/steel/state')
  expect(steelStateSolved.json?.analysisReady === true, 'P331-03 求解后 analysisReady=true', String(steelStateSolved.json?.analysisReady))

  await selectTabText('钢结构')
  await waitButtonEnabled(STEEL_RUN, 'P331-03 求解后「运行验算」可用')
  expect((await buttonState(STEEL_CLOUD))?.disabled === true, 'P331-03 求解但未验算时云图仍禁用')
  expect(((await buttonState(STEEL_CLOUD))?.title ?? '').includes('请先运行验算'), 'P331-03 云图禁用原因=请先运行验算')

  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, 'P331-04 钢验算完成', 120000)
  // P331：运行验算直接开始，不再自动弹结果对话框。
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P331-04 运行验算不再自动弹结果对话框')
  const steelToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(steelToast.includes('钢结构验算完成'), 'P331-04 运行成功 toast 摘要', steelToast.slice(0, 100))
  await waitButtonEnabled(STEEL_CLOUD, 'P331-04 验算后「D/C 云图」可用')

  const steelStateRan = await getJson('/api/steel/state')
  expect(steelStateRan.json?.resultStale === false, 'P331-04 验算结果未过期')
  const maxDc = steelStateRan.json?.result?.summary?.maxDc
  expect(typeof maxDc === 'number' && maxDc > 0, 'P331-04 验算给出最大 D/C', String(maxDc))

  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', 'P331-05 切到三维结果云图')
  const steelCloudStore = await readStore()
  expect(steelCloudStore.resultView === 'resultColor', 'P331-05 「D/C 云图」切到三维 resultColor 视图', steelCloudStore.resultView)
  expect(steelCloudStore.resultColorProviderId === 'steel-utilization', 'P331-05 选中 steel-utilization provider', String(steelCloudStore.resultColorProviderId))
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P331-05 三维云图不弹结果对话框')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P331-05 provider 取到 3 根构件 D/C', 60000)
  const steelCloud = await resultColorDiagnostics()
  expect(steelCloud?.valueCount === 3, 'P331-05 云图覆盖 3 根钢构件', String(steelCloud?.valueCount))
  expect(steelCloud?.colorbarVisible === true, 'P331-05 右缘色条可见')
  expect((steelCloud?.colorbarText ?? '').includes('钢结构 D/C 利用率'), 'P331-05 色条标题 = 钢结构 D/C 利用率', (steelCloud?.colorbarText ?? '').slice(0, 80))
  expect(typeof steelCloud?.range?.max === 'number' && steelCloud.range.max > 0, 'P331-05 色阶上界有限正数', String(steelCloud?.range?.max))
  expect(steelCloud?.wireBatchCount === 1, 'P331-05 线框仍只有 1 个构件批次', String(steelCloud?.wireBatchCount))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p331-01-steel-cloud.png') })

  /* ═══════════ ③ 参数变化 → 云图过期禁用 → 重跑恢复（钢） ═══════════ */

  const steelPref = await postJson('/api/steel/preferences', { defaultKx: 1.2 })
  expect(steelPref.status === 200, 'P331-06 改钢设计参数 200', steelPref.text.slice(0, 120))
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('bio:steel-changed', { detail: { source: 'acceptance' } }))
  })
  await waitUntil(
    async () => {
      const state = await buttonState(STEEL_CLOUD)
      return state?.disabled === true && state.title.includes('过期')
    },
    'P331-06 参数变化后云图禁用（结果过期）',
  )
  expect(true, 'P331-06 参数变化后「D/C 云图」禁用并提示过期')
  const steelStaleState = await getJson('/api/steel/state')
  expect(steelStaleState.json?.result === null && steelStaleState.json?.resultStale === true, 'P331-06 服务端把旧钢结果判为过期')

  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, 'P331-06 重新验算完成', 120000)
  await waitButtonEnabled(STEEL_CLOUD, 'P331-06 重新验算后云图恢复可用')
  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P331-06 重新验算后云图恢复', 60000)
  expect((await resultColorDiagnostics())?.valueCount === 3, 'P331-06 重新验算后云图恢复 3 根')

  /* ═══════════ ④ 混凝土：初始禁用 → 求解 → 验算 → 三维云图 ═══════════ */

  await bootPage('concrete-frame')
  expect(true, 'P331-07 concrete-frame 工作区打开（3 根矩形构件）')
  const providersConcrete = await readProviders()
  expectProvider(providersConcrete, 'concrete.dc', '混凝土 D/C')
  const concreteStateBefore = await getJson('/api/concrete/state')
  expect(concreteStateBefore.json?.analysisReady === false, 'P331-07 未求解时混凝土 analysisReady=false', String(concreteStateBefore.json?.analysisReady))
  expect(concreteStateBefore.json?.result === null, 'P331-07 未验算时混凝土 result=null')

  await selectTabText('混凝土')
  await waitButtonTitle(CONCRETE_RUN, '请先完成结构求解', 'P331-07 未求解时混凝土运行验算禁用')
  expect((await buttonState(CONCRETE_RUN))?.disabled === true, 'P331-07 未求解时混凝土「运行验算」禁用')
  await waitButtonTitle(CONCRETE_CLOUD, '请先运行验算', 'P331-07 未验算时混凝土云图禁用')
  expect((await buttonState(CONCRETE_CLOUD))?.disabled === true, 'P331-07 未验算时混凝土「D/C 云图」禁用')

  await solveViaRibbon()
  expect(true, 'P331-08 concrete-frame 真机求解完成')
  expect((await getJson('/api/concrete/state')).json?.analysisReady === true, 'P331-08 求解后混凝土 analysisReady=true')

  await selectTabText('混凝土')
  await waitButtonEnabled(CONCRETE_RUN, 'P331-08 求解后混凝土「运行验算」可用')
  expect((await buttonState(CONCRETE_CLOUD))?.disabled === true, 'P331-08 求解但未验算时混凝土云图仍禁用')
  expect(((await buttonState(CONCRETE_CLOUD))?.title ?? '').includes('请先运行验算'), 'P331-08 混凝土云图禁用原因=请先运行验算')

  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, 'P331-09 混凝土验算完成', 120000)
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P331-09 混凝土运行验算不再自动弹结果对话框')
  const concreteToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(concreteToast.includes('混凝土验算完成'), 'P331-09 混凝土运行成功 toast 摘要', concreteToast.slice(0, 100))
  await waitButtonEnabled(CONCRETE_CLOUD, 'P331-09 验算后混凝土「D/C 云图」可用')

  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', 'P331-10 切到混凝土三维结果云图')
  const concreteCloudStore = await readStore()
  expect(concreteCloudStore.resultView === 'resultColor', 'P331-10 混凝土「D/C 云图」切到三维 resultColor 视图', concreteCloudStore.resultView)
  expect(concreteCloudStore.resultColorProviderId === 'concrete.dc', 'P331-10 选中 concrete.dc provider', String(concreteCloudStore.resultColorProviderId))
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P331-10 混凝土三维云图不弹结果对话框')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P331-10 concrete provider 取到 3 根构件 D/C', 60000)
  const concreteCloud = await resultColorDiagnostics()
  expect(concreteCloud?.valueCount === 3, 'P331-10 混凝土云图覆盖 3 根构件', String(concreteCloud?.valueCount))
  expect(concreteCloud?.colorbarVisible === true, 'P331-10 混凝土云图色条可见')
  expect((concreteCloud?.colorbarText ?? '').includes('混凝土 D/C'), 'P331-10 色条标题 = 混凝土 D/C', (concreteCloud?.colorbarText ?? '').slice(0, 80))
  expect(typeof concreteCloud?.range?.max === 'number' && concreteCloud.range.max > 0, 'P331-10 混凝土色阶上界有限正数', String(concreteCloud?.range?.max))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p331-02-concrete-cloud.png') })

  /* ═══════════ ⑤ 混凝土参数变化 → 过期禁用 → 重跑恢复 ═══════════ */

  const concretePref = await postJson('/api/concrete/preferences', { coverMm: 30 })
  expect(concretePref.status === 200, 'P331-11 改混凝土设计参数 200', concretePref.text.slice(0, 120))
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('bio:concrete-changed', { detail: { source: 'acceptance' } }))
  })
  await waitUntil(
    async () => {
      const state = await buttonState(CONCRETE_CLOUD)
      return state?.disabled === true && state.title.includes('过期')
    },
    'P331-11 参数变化后混凝土云图禁用（结果过期）',
  )
  expect(true, 'P331-11 参数变化后混凝土「D/C 云图」禁用并提示过期')
  const concreteStaleState = await getJson('/api/concrete/state')
  expect(concreteStaleState.json?.result === null && concreteStaleState.json?.resultStale === true, 'P331-11 服务端把旧混凝土结果判为过期')

  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, 'P331-11 混凝土重新验算完成', 120000)
  await waitButtonEnabled(CONCRETE_CLOUD, 'P331-11 重新验算后混凝土云图恢复可用')
  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P331-11 混凝土云图恢复', 60000)
  expect((await resultColorDiagnostics())?.valueCount === 3, 'P331-11 混凝土重新验算后云图恢复 3 根')

  /* ═══════════ ⑥ 禁用混凝土插件：provider/命令消失，基础正常 ═══════════ */

  const disableConcrete = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-concrete-design',
    enabled: false,
    confirm: true,
  })
  expect(disableConcrete.status === 200, 'P331-12 禁用混凝土插件 200', disableConcrete.text.slice(0, 120))
  expect((await getJson('/api/concrete/state')).status === 503, 'P331-12 禁用后 /api/concrete 503（无残留路由）')
  const tabsNoConcrete = await bootPage('concrete-frame', { expectSteel: true, expectConcrete: false })
  expect(!tabsNoConcrete.includes('混凝土'), 'P331-12 禁用后 Ribbon 无「混凝土」页签', tabsNoConcrete.join(' / '))
  const providersNoConcrete = await readProviders()
  expect(!providersNoConcrete.some((provider) => provider.id === 'concrete.dc'), 'P331-12 禁用后 concrete.dc 从基础注册表注销', JSON.stringify(providersNoConcrete))
  expect(providersNoConcrete.some((provider) => provider.id === 'steel-utilization'), 'P331-12 禁用混凝土不影响钢 provider')
  expect((await command(CONCRETE_RUN).count()) === 0, 'P331-12 禁用后混凝土命令消失')
  expect((await command(CONCRETE_RESULT_COLOR).count()) === 0, 'P331-12 禁用后「结果云图 · 混凝土」按钮消失')
  const viewportNoConcrete = await viewportDiagnostics()
  expect(viewportNoConcrete !== null && viewportNoConcrete.width > 0, 'P331-12 禁用后基础三维视口正常挂载')

  let enabledConcrete = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-concrete-design',
    enabled: true,
    confirm: true,
  })
  if (enabledConcrete.status !== 200) {
    await wait(1200)
    enabledConcrete = await postJson('/api/plugins/toggle', {
      id: 'bio-plugin-concrete-design',
      enabled: true,
      confirm: true,
    })
  }
  expect(enabledConcrete.status === 200, 'P331-12 重新启用混凝土插件 200', enabledConcrete.text.slice(0, 120))

  /* ═══════════ ⑦ 禁用钢插件：provider/命令消失，基础正常 ═══════════ */

  const disableSteel = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: false,
    confirm: true,
  })
  expect(disableSteel.status === 200, 'P331-13 禁用钢插件 200', disableSteel.text.slice(0, 120))
  expect((await getJson('/api/steel/state')).status === 503, 'P331-13 禁用后 /api/steel 503（无残留路由）')
  const tabsNoSteel = await bootPage('concrete-frame', { expectSteel: false, expectConcrete: true })
  expect(!tabsNoSteel.includes('钢结构'), 'P331-13 禁用后 Ribbon 无「钢结构」页签', tabsNoSteel.join(' / '))
  const providersNoSteel = await readProviders()
  expect(!providersNoSteel.some((provider) => provider.id === 'steel-utilization'), 'P331-13 禁用后 steel-utilization 从基础注册表注销', JSON.stringify(providersNoSteel))
  expect(providersNoSteel.some((provider) => provider.id === 'concrete.dc'), 'P331-13 禁用钢不影响混凝土 provider')
  expect((await command(STEEL_RUN).count()) === 0, 'P331-13 禁用后钢结构命令消失')
  expect((await command(STEEL_RESULT_COLOR).count()) === 0, 'P331-13 禁用后「结果云图 · 钢结构」按钮消失')
  const viewportNoSteel = await viewportDiagnostics()
  expect(viewportNoSteel !== null && viewportNoSteel.width > 0, 'P331-13 禁用后基础三维视口正常挂载')

  let enabledSteel = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: true,
    confirm: true,
  })
  if (enabledSteel.status !== 200) {
    await wait(1200)
    enabledSteel = await postJson('/api/plugins/toggle', {
      id: 'bio-plugin-steel-design',
      enabled: true,
      confirm: true,
    })
  }
  expect(enabledSteel.status === 200, 'P331-13 重新启用钢插件 200', enabledSteel.text.slice(0, 120))

  /* ═══════════ ⑧ 控制台 / 页面错误 ═══════════ */

  expect(pageErrors.length === 0, 'P331-14 真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(consoleErrors.length === 0, 'P331-14 真机 0 console error', consoleErrors.slice(0, 3).join(' | '))

  expect(checks.length >= 30, '断言数 ≥30（实际 ' + String(checks.length) + '）')
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`P331 真机验收：${passed}/${checks.length} PASS${failed > 0 ? `（${failed} FAIL）` : ''}`)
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
