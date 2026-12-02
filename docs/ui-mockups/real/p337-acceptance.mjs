/**
 * P337 真机验收：D/C 统一 0–1 色阶 + 结果对话框完整验算流程图/内力表。
 *
 * 覆盖：
 *  ① 钢/混凝土 provider payload 固定 0–1、palette=utilization、ticks 0/0.5/1；
 *  ② 三维云图 range=0–1、超 1 clamp 红、色条文字；
 *  ③ 结果对话框 D/C 统计图/表格按统一语义色（绿/黄/红）；
 *  ④ 构件计算过程「验算流程图」完整节点/条件/条文/实际 path 高亮/灰显；
 *  ⑤ 「验算内力」表控制行高亮、单位随 UI 单位系统换算；
 *  ⑥ 无结果 detail.flow=null 的空态；
 *  ⑦ 回归 P326/P331 的 provider/三维云图与 P333 结果对话框。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p337-acceptance.mjs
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
const PORT = Number(process.env.BIO_P337_PORT ?? 5491)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p337-acc-data'
const WORKSPACE_DIR = '/tmp/p337-acc-ws'
const SCREENSHOT_DIR = HERE
const LOG_PATH = resolve(HERE, 'p337-verify-log.txt')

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
    // P339 起工作区下拉挂在文件面板顶部，默认右栏未展开时不在 DOM 里；
    // 壳就绪改判功能区页签（后续仍会等钢/混凝土页签）。
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
      '外壳就绪',
      60000,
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
  expect(decouple.steel.length === 0, 'P337-01 基础包（含 client）无 steel-design import', decouple.steel.join(','))
  expect(decouple.concrete.length === 0, 'P337-01 基础包（含 client）无 concrete-design import', decouple.concrete.join(','))

  const providersAtStart = await readProviders()
  expectProvider(providersAtStart, 'steel-utilization', '钢结构 D/C 利用率')
  expectProvider(providersAtStart, 'concrete.dc', '混凝土 D/C')

  const steelStateBefore = await getJson('/api/steel/state')
  expect(steelStateBefore.status === 200, 'GET /api/steel/state 200', String(steelStateBefore.status))
  expect(steelStateBefore.json?.analysisReady === false, 'P337-02 未求解时服务端 analysisReady=false', String(steelStateBefore.json?.analysisReady))
  expect(steelStateBefore.json?.result === null, 'P337-02 未验算时 result=null')
  // P337：没有验算结果时 detail.flow=null（不伪造流程图；构件存在但不在结果里）。
  const steelDetailBefore = await getJson(`/api/steel/detail?memberId=${steelStateBefore.json?.members?.[0]?.id ?? 3}`)
  expect(steelDetailBefore.status === 200, 'P337-05 未验算时 detail 200', String(steelDetailBefore.status))
  expect(steelDetailBefore.json?.detail?.member === null, 'P337-05 未验算时 detail.member=null')
  expect(steelDetailBefore.json?.detail?.flow === null, 'P337-05 未验算时 detail.flow=null（不伪造流程）')

  await selectTabText('钢结构')
  await waitButtonTitle(STEEL_RUN, '请先完成结构求解', 'P337-02 未求解时运行验算禁用并说明原因')
  expect((await buttonState(STEEL_RUN))?.disabled === true, 'P337-02 未求解时「运行验算」禁用')
  await waitButtonTitle(STEEL_CLOUD, '请先运行验算', 'P337-02 未验算时云图禁用并说明原因')
  expect((await buttonState(STEEL_CLOUD))?.disabled === true, 'P337-02 未验算时「D/C 云图」禁用')

  /* ═══════════ ② 求解 → 运行验算 → 三维云图（钢） ═══════════ */

  await solveViaRibbon()
  expect(true, 'P337-03 真机 femrs 求解完成')
  const steelStateSolved = await getJson('/api/steel/state')
  expect(steelStateSolved.json?.analysisReady === true, 'P337-03 求解后 analysisReady=true', String(steelStateSolved.json?.analysisReady))

  await selectTabText('钢结构')
  await waitButtonEnabled(STEEL_RUN, 'P337-03 求解后「运行验算」可用')
  expect((await buttonState(STEEL_CLOUD))?.disabled === true, 'P337-03 求解但未验算时云图仍禁用')
  expect(((await buttonState(STEEL_CLOUD))?.title ?? '').includes('请先运行验算'), 'P337-03 云图禁用原因=请先运行验算')

  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, 'P337-04 钢验算完成', 120000)
  // P331：运行验算直接开始，不再自动弹结果对话框。
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P337-04 运行验算不再自动弹结果对话框')
  const steelToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(steelToast.includes('钢结构验算完成'), 'P337-04 运行成功 toast 摘要', steelToast.slice(0, 100))
  await waitButtonEnabled(STEEL_CLOUD, 'P337-04 验算后「D/C 云图」可用')

  const steelStateRan = await getJson('/api/steel/state')
  expect(steelStateRan.json?.resultStale === false, 'P337-04 验算结果未过期')
  const maxDc = steelStateRan.json?.result?.summary?.maxDc
  expect(typeof maxDc === 'number' && maxDc > 0, 'P337-04 验算给出最大 D/C', String(maxDc))

  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', 'P337-05 切到三维结果云图')
  const steelCloudStore = await readStore()
  expect(steelCloudStore.resultView === 'resultColor', 'P337-05 「D/C 云图」切到三维 resultColor 视图', steelCloudStore.resultView)
  expect(steelCloudStore.resultColorProviderId === 'steel-utilization', 'P337-05 选中 steel-utilization provider', String(steelCloudStore.resultColorProviderId))
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P337-05 三维云图不弹结果对话框')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P337-05 provider 取到 3 根构件 D/C', 60000)
  const steelCloud = await resultColorDiagnostics()
  expect(steelCloud?.valueCount === 3, 'P337-05 云图覆盖 3 根钢构件', String(steelCloud?.valueCount))
  expect(steelCloud?.colorbarVisible === true, 'P337-05 右缘色条可见')
  expect((steelCloud?.colorbarText ?? '').includes('钢结构 D/C 利用率'), 'P337-05 色条标题 = 钢结构 D/C 利用率', (steelCloud?.colorbarText ?? '').slice(0, 80))
  expect(typeof steelCloud?.range?.max === 'number' && steelCloud.range.max > 0, 'P337-05 色阶上界有限正数', String(steelCloud?.range?.max))
  expect(steelCloud?.wireBatchCount === 1, 'P337-05 线框仍只有 1 个构件批次', String(steelCloud?.wireBatchCount))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p337-01-steel-cloud.png') })

  /* ═══════════ P337：D/C 固定 0–1 + 统计图/表格 + 计算过程 ═══════════ */

  // provider payload：固定 0–1、palette=utilization、ticks 0/0.5/1。
  const steelPayloadInfo = await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-steel-design/result-color.js')
    const state = await fetch('/api/steel/state').then((response) => response.json())
    const payload = mod.buildSteelUtilizationPayload(state)
    return {
      min: payload?.min,
      max: payload?.max,
      palette: payload?.palette,
      ticks: payload?.legend?.ticks ?? null,
      note: payload?.legend?.note ?? '',
    }
  })
  expect(steelPayloadInfo.min === 0, 'P337-01 钢 D/C 色阶下界固定 0', String(steelPayloadInfo.min))
  expect(steelPayloadInfo.max === 1, 'P337-01 钢 D/C 色阶上界固定 1', String(steelPayloadInfo.max))
  expect(steelPayloadInfo.palette === 'utilization', 'P337-01 钢 provider palette=utilization', String(steelPayloadInfo.palette))
  expect(JSON.stringify(steelPayloadInfo.ticks) === JSON.stringify(['0.0000', '0.5000', '1.0000']), 'P337-01 钢色条 ticks = 0/0.5/1', JSON.stringify(steelPayloadInfo.ticks))
  expect((steelPayloadInfo.note ?? '').includes('D/C>1'), 'P337-01 钢色条脚注说明 >1 只夹颜色', steelPayloadInfo.note)
  const steelCloudRange = steelCloud?.range
  expect(steelCloudRange?.min === 0 && steelCloudRange?.max === 1, 'P337-01 三维云图 range=0–1', JSON.stringify(steelCloudRange))
  expect((steelCloud?.colorbarText ?? '').includes('1.0000'), 'P337-01 三维色条显示 1.0000 刻度', (steelCloud?.colorbarText ?? '').slice(0, 120))
  expect(!(steelCloud?.colorbarText ?? '').includes('按构件包络最大 D/C'), 'P340 钢 D/C 色条不显示 provider 脚注', (steelCloud?.colorbarText ?? '').slice(0, 160))
  expect(steelCloud?.colorbarLayout?.tickSide === 'left' && steelCloud?.colorbarLayout?.barHeight >= 300, 'P340 钢色条左刻度/右色条且高度翻倍', JSON.stringify(steelCloud?.colorbarLayout))

  // 结果对话框：D/C 统计图 / 表格统一语义色（绿/黄/红，不再用蓝色 accent）。
  await selectTabText('钢结构')
  await command('steel.results').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, 'P337-02 钢结构结果对话框')
  const steelResults = page.locator('.bio-steel-dialog-shell')
  const steelQuery = async () => {
    await steelResults.getByRole('button', { name: '查询', exact: true }).click()
    await wait(600)
  }
  await steelResults.locator('.bio-steel-tab', { hasText: 'D/C 统计' }).click()
  await steelQuery()
  await waitUntil(async () => (await steelResults.locator('.bio-steel-chart-point').count()) > 0, 'P337-02 散点图出现')
  expect((await steelResults.locator('.bio-steel-chart-point.is-ok').count()) > 0, 'P337-02 散点图绿点（D/C≤0.8）')
  await steelResults.getByRole('button', { name: '柱状图', exact: true }).click()
  await waitUntil(async () => (await steelResults.locator('.bio-steel-chart-bar').count()) > 0, 'P337-02 柱状图出现')
  expect((await steelResults.locator('.bio-steel-chart-bar.is-ok').count()) > 0, 'P337-02 柱状图按 D/C 语义色着色（绿）')
  expect((await steelResults.locator('.bio-steel-chart-bar[class*="is-"]').count()) === (await steelResults.locator('.bio-steel-chart-bar').count()), 'P337-02 每根柱都有 D/C 语义色类')
  await steelResults.getByRole('button', { name: '直方图', exact: true }).click()
  await waitUntil(async () => (await steelResults.locator('.bio-steel-chart-bin').count()) > 0, 'P337-02 直方图出现')
  expect((await steelResults.locator('.bio-steel-chart-bin.is-ok').count()) > 0, 'P337-02 直方图桶按 D/C 语义色着色')

  await steelResults.locator('.bio-steel-tab', { hasText: '结果表' }).click()
  await steelQuery()
  await waitUntil(async () => (await steelResults.locator('td.is-dc').count()) > 0, 'P337-02 结果表 D/C 单元格')
  expect((await steelResults.locator('td.is-dc.is-ok').count()) > 0, 'P337-02 结果表 D/C 用统一语义色（绿）')
  const steelDcClassText = await steelResults.locator('td.is-dc').first().getAttribute('class')
  expect((steelDcClassText ?? '').includes('is-ok'), 'P337-02 结果表 D/C 单元格带 is-ok 类', String(steelDcClassText))

  // 构件计算过程：完整流程图 + 内力表 + 判据明细。
  await steelResults.locator('.bio-steel-tab', { hasText: '控制项' }).click()
  await steelQuery()
  await waitUntil(async () => (await steelResults.locator('tbody tr').count()) > 0, 'P337-03 控制项行')
  const steelMemberId = steelStateRan.json.result.members[0].memberId
  await steelResults.locator('tbody tr', { hasText: `#${steelMemberId}` }).first().click()
  await waitUntil(async () => (await page.locator('.bio-steel-detail .bio-design-flow-svg').count()) === 1, 'P337-03 验算流程图 SVG')
  const steelFlow = await page.evaluate(async (memberId) => {
    const response = await fetch(`/api/steel/detail?memberId=${memberId}`)
    const json = await response.json()
    return json.detail?.flow ?? null
  }, steelMemberId)
  expect(steelFlow !== null && Array.isArray(steelFlow.nodes), 'P337-03 detail 返回完整 flow graph（nodes）')
  expect(Array.isArray(steelFlow?.edges) && steelFlow.edges.length > 0, 'P337-03 flow 返回 edges')
  expect(Array.isArray(steelFlow?.path) && steelFlow.path.length > 0, 'P337-03 flow 返回实际 path')
  expect(steelFlow.nodes.length >= 6, 'P337-03 flow 节点数 ≥6（输入/内力/分类/判据/控制/结论）', String(steelFlow?.nodes?.length))
  expect(steelFlow.nodes.every((node) => node.condition !== null || node.kind === 'input' || node.kind === 'forces' || node.kind === 'control'), 'P337-03 判定节点都有条件')
  expect(steelFlow.nodes.filter((node) => node.kind === 'check').every((node) => (node.provision ?? '').includes('GB')), 'P337-03 判据节点都带规范条文号')
  const steelFlowCounts = await page.evaluate(() => ({
    nodes: document.querySelectorAll('.bio-steel-detail .bio-design-flow-node').length,
    active: document.querySelectorAll('.bio-steel-detail .bio-design-flow-node.is-active').length,
    idle: document.querySelectorAll('.bio-steel-detail .bio-design-flow-node.is-idle').length,
    conditions: document.querySelectorAll('.bio-steel-detail .bio-design-flow-condition').length,
    provisions: document.querySelectorAll('.bio-steel-detail .bio-design-flow-provision').length,
    activeEdges: document.querySelectorAll('.bio-steel-detail .bio-design-flow-edge.is-active').length,
    idleEdges: document.querySelectorAll('.bio-steel-detail .bio-design-flow-edge.is-idle').length,
  }))
  expect(steelFlowCounts.nodes === steelFlow.nodes.length, 'P337-03 SVG 节点数 = 后端 flow 节点数', `${steelFlowCounts.nodes}/${steelFlow.nodes.length}`)
  expect(steelFlowCounts.active === steelFlow.path.length, 'P337-03 高亮节点数 = 实际 path 长度', `${steelFlowCounts.active}/${steelFlow.path.length}`)
  expect(steelFlowCounts.idle === steelFlow.nodes.length - steelFlow.path.length, 'P337-03 灰显节点数 = 未走分支数')
  expect(steelFlowCounts.conditions > 0, 'P337-03 流程图渲染判定条件', String(steelFlowCounts.conditions))
  expect(steelFlowCounts.provisions > 0, 'P337-03 流程图渲染规范条文', String(steelFlowCounts.provisions))
  expect(steelFlowCounts.activeEdges > 0, 'P337-03 实际路径边高亮', String(steelFlowCounts.activeEdges))
  expect(steelFlowCounts.idleEdges === steelFlow.edges.filter((edge) => edge.active === false).length, 'P337-03 未走分支边灰显')
  await page.locator('.bio-steel-detail .bio-design-flow-node.is-check').first().click()
  await waitUntil(async () => ((await page.locator('.bio-steel-detail .bio-steel-flow-summary').innerText()).includes('条件：')), 'P337-03 点击节点显示概要')
  expect((await page.locator('.bio-steel-detail .bio-steel-flow-summary').innerText()).includes('条文：'), 'P337-03 节点概要含条文')

  // 验算内力表：控制行高亮 + 单位随 UI 单位系统。
  await page.locator('.bio-steel-detail .bio-steel-detail-tabs button', { hasText: '验算内力' }).click()
  await waitUntil(async () => (await page.locator('.bio-steel-detail td.is-governing').count()) > 0, 'P337-04 内力表控制行高亮')
  expect((await page.locator('.bio-steel-detail td.is-governing').count()) > 0, 'P337-04 控制站/组合行高亮')
  const steelForceHeaders = await page.locator('.bio-steel-detail table thead').innerText()
  expect(steelForceHeaders.includes('N(') && steelForceHeaders.includes('Mx(') && steelForceHeaders.includes('T('), 'P337-04 内力表列出 N/Mx/My/Vy/Vz/T', steelForceHeaders.replace(/\s+/g, ' ').slice(0, 160))
  const steelUnitBefore = await page.evaluate(async () => {
    const units = await import('/plugins/bio-plugin-struct/units.js')
    return { force: units.forceUnit(), moment: units.momentUnit() }
  })
  expect(steelForceHeaders.includes(`N(${steelUnitBefore.force})`), 'P337-04 内力表力单位 = UI 单位', String(steelUnitBefore.force))
  await page.evaluate(async () => {
    const units = await import('/plugins/bio-plugin-struct/units.js')
    units.setUnitSystem('N-mm')
  })
  await waitUntil(async () => (await page.locator('.bio-steel-detail table thead').innerText()).includes('N·mm'), 'P337-04 切 N-mm 后内力表换算')
  expect((await page.locator('.bio-steel-detail table thead').innerText()).includes('N('), 'P337-04 切 N-mm 后力单位变 N')
  expect((await page.locator('.bio-steel-detail td.is-governing').count()) > 0, 'P337-04 单位切换后控制行高亮仍在')
  await page.evaluate(async () => {
    const units = await import('/plugins/bio-plugin-struct/units.js')
    units.setUnitSystem('kN-m')
  })
  await page.locator('.bio-steel-detail .bio-steel-detail-tabs button', { hasText: '判据明细' }).click()
  await waitUntil(async () => (await page.locator('.bio-steel-detail table[aria-rowcount]').count()) === 1, 'P337-04 判据明细表')
  expect((await page.locator('.bio-steel-detail table[aria-rowcount]').getAttribute('aria-rowcount')) !== null, 'P337-04 判据明细表有行数')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-steel-detail').count()) === 0, 'P337-04 关闭计算过程对话框')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P337-04 关闭结果对话框')

  // 不存在的构件 id：服务端明确报错（不返回伪造的 detail.member/flow）。
  const steelMissingDetail = await getJson('/api/steel/detail?memberId=999999')
  expect(steelMissingDetail.status >= 400, 'P337-05 不存在的构件 detail 明确失败（不伪造）', String(steelMissingDetail.status))

  /* ═══════════ ③ 参数变化 → 云图过期禁用 → 重跑恢复（钢） ═══════════ */

  const steelPref = await postJson('/api/steel/preferences', { defaultKx: 1.2 })
  expect(steelPref.status === 200, 'P337-06 改钢设计参数 200', steelPref.text.slice(0, 120))
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('bio:steel-changed', { detail: { source: 'acceptance' } }))
  })
  await waitUntil(
    async () => {
      const state = await buttonState(STEEL_CLOUD)
      return state?.disabled === true && state.title.includes('过期')
    },
    'P337-06 参数变化后云图禁用（结果过期）',
  )
  expect(true, 'P337-06 参数变化后「D/C 云图」禁用并提示过期')
  const steelStaleState = await getJson('/api/steel/state')
  expect(steelStaleState.json?.result === null && steelStaleState.json?.resultStale === true, 'P337-06 服务端把旧钢结果判为过期')

  await command(STEEL_RUN).click()
  await waitUntil(async () => (await getJson('/api/steel/state')).json?.result !== null, 'P337-06 重新验算完成', 120000)
  await waitButtonEnabled(STEEL_CLOUD, 'P337-06 重新验算后云图恢复可用')
  await command(STEEL_CLOUD).click()
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P337-06 重新验算后云图恢复', 60000)
  expect((await resultColorDiagnostics())?.valueCount === 3, 'P337-06 重新验算后云图恢复 3 根')

  /* ═══════════ ④ 混凝土：初始禁用 → 求解 → 验算 → 三维云图 ═══════════ */

  await bootPage('concrete-frame')
  expect(true, 'P337-07 concrete-frame 工作区打开（3 根矩形构件）')
  const providersConcrete = await readProviders()
  expectProvider(providersConcrete, 'concrete.dc', '混凝土 D/C')
  const concreteStateBefore = await getJson('/api/concrete/state')
  expect(concreteStateBefore.json?.analysisReady === false, 'P337-07 未求解时混凝土 analysisReady=false', String(concreteStateBefore.json?.analysisReady))
  expect(concreteStateBefore.json?.result === null, 'P337-07 未验算时混凝土 result=null')

  await selectTabText('混凝土')
  await waitButtonTitle(CONCRETE_RUN, '请先完成结构求解', 'P337-07 未求解时混凝土运行验算禁用')
  expect((await buttonState(CONCRETE_RUN))?.disabled === true, 'P337-07 未求解时混凝土「运行验算」禁用')
  await waitButtonTitle(CONCRETE_CLOUD, '请先运行验算', 'P337-07 未验算时混凝土云图禁用')
  expect((await buttonState(CONCRETE_CLOUD))?.disabled === true, 'P337-07 未验算时混凝土「D/C 云图」禁用')

  await solveViaRibbon()
  expect(true, 'P337-08 concrete-frame 真机求解完成')
  expect((await getJson('/api/concrete/state')).json?.analysisReady === true, 'P337-08 求解后混凝土 analysisReady=true')

  await selectTabText('混凝土')
  await waitButtonEnabled(CONCRETE_RUN, 'P337-08 求解后混凝土「运行验算」可用')
  expect((await buttonState(CONCRETE_CLOUD))?.disabled === true, 'P337-08 求解但未验算时混凝土云图仍禁用')
  expect(((await buttonState(CONCRETE_CLOUD))?.title ?? '').includes('请先运行验算'), 'P337-08 混凝土云图禁用原因=请先运行验算')

  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, 'P337-09 混凝土验算完成', 120000)
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P337-09 混凝土运行验算不再自动弹结果对话框')
  const concreteToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(concreteToast.includes('混凝土验算完成'), 'P337-09 混凝土运行成功 toast 摘要', concreteToast.slice(0, 100))
  await waitButtonEnabled(CONCRETE_CLOUD, 'P337-09 验算后混凝土「D/C 云图」可用')

  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', 'P337-10 切到混凝土三维结果云图')
  const concreteCloudStore = await readStore()
  expect(concreteCloudStore.resultView === 'resultColor', 'P337-10 混凝土「D/C 云图」切到三维 resultColor 视图', concreteCloudStore.resultView)
  expect(concreteCloudStore.resultColorProviderId === 'concrete.dc', 'P337-10 选中 concrete.dc provider', String(concreteCloudStore.resultColorProviderId))
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P337-10 混凝土三维云图不弹结果对话框')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P337-10 concrete provider 取到 3 根构件 D/C', 60000)
  const concreteCloud = await resultColorDiagnostics()
  expect(concreteCloud?.valueCount === 3, 'P337-10 混凝土云图覆盖 3 根构件', String(concreteCloud?.valueCount))
  expect(concreteCloud?.colorbarVisible === true, 'P337-10 混凝土云图色条可见')
  expect(!(concreteCloud?.colorbarText ?? '').includes('按构件控制 D/C'), 'P340 混凝土 D/C 色条不显示 provider 脚注', (concreteCloud?.colorbarText ?? '').slice(0, 160))
  expect(concreteCloud?.colorbarLayout?.tickSide === 'left' && concreteCloud?.colorbarLayout?.barHeight >= 300, 'P340 混凝土色条左刻度/右色条且高度翻倍', JSON.stringify(concreteCloud?.colorbarLayout))
  expect((concreteCloud?.colorbarText ?? '').includes('混凝土 D/C'), 'P337-10 色条标题 = 混凝土 D/C', (concreteCloud?.colorbarText ?? '').slice(0, 80))
  expect(typeof concreteCloud?.range?.max === 'number' && concreteCloud.range.max > 0, 'P337-10 混凝土色阶上界有限正数', String(concreteCloud?.range?.max))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p337-02-concrete-cloud.png') })

  /* ═══════════ P337：混凝土 provider 0–1 + 统计图/表格 + 完整流程图 ═══════════ */

  const concretePayloadInfo = await page.evaluate(async () => {
    const mod = await import('/plugins/bio-plugin-concrete-design/result-color.js')
    const state = await fetch('/api/concrete/state').then((response) => response.json())
    const payload = mod.buildConcreteDcPayload(state)
    return {
      min: payload?.min,
      max: payload?.max,
      palette: payload?.palette,
      ticks: payload?.legend?.ticks ?? null,
      note: payload?.legend?.note ?? '',
    }
  })
  expect(concretePayloadInfo.min === 0 && concretePayloadInfo.max === 1, 'P337-06 混凝土色阶固定 0–1', JSON.stringify(concretePayloadInfo))
  expect(concretePayloadInfo.palette === 'utilization', 'P337-06 混凝土 provider palette=utilization', String(concretePayloadInfo.palette))
  expect(JSON.stringify(concretePayloadInfo.ticks) === JSON.stringify(['0.0000', '0.5000', '1.0000']), 'P337-06 混凝土色条 ticks = 0/0.5/1', JSON.stringify(concretePayloadInfo.ticks))
  expect(concreteCloud?.range?.min === 0 && concreteCloud?.range?.max === 1, 'P337-06 混凝土三维云图 range=0–1', JSON.stringify(concreteCloud?.range))

  await selectTabText('混凝土')
  await command('concrete.results').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog-shell').count()) === 1, 'P337-07 混凝土结果对话框')
  const concreteResults = page.locator('.bio-concrete-dialog-shell')
  const concreteQuery = async () => {
    await concreteResults.getByRole('button', { name: '查询', exact: true }).click()
    await wait(600)
  }
  await concreteResults.locator('.bio-concrete-tab', { hasText: 'D/C 统计' }).click()
  await concreteQuery()
  await waitUntil(async () => (await concreteResults.locator('.bio-concrete-chart-point').count()) > 0, 'P337-07 混凝土散点图')
  expect((await concreteResults.locator('.bio-concrete-chart-point.is-ok').count()) > 0, 'P337-07 混凝土散点图按 D/C 语义色')
  await concreteResults.getByRole('button', { name: '柱状图', exact: true }).click()
  await waitUntil(async () => (await concreteResults.locator('.bio-concrete-chart-bar').count()) > 0, 'P337-07 混凝土柱状图')
  expect((await concreteResults.locator('.bio-concrete-chart-bar.is-ok').count()) > 0, 'P337-07 混凝土柱状图按 D/C 语义色')
  await concreteResults.locator('.bio-concrete-tab', { hasText: '结果表' }).click()
  await concreteQuery()
  await waitUntil(async () => (await concreteResults.locator('td.is-dc').count()) > 0, 'P337-07 混凝土结果表 D/C')
  expect((await concreteResults.locator('td.is-dc.is-ok').count()) > 0, 'P337-07 混凝土结果表 D/C 统一语义色')

  await concreteResults.locator('.bio-concrete-tab', { hasText: '控制项' }).click()
  await concreteQuery()
  await waitUntil(async () => (await concreteResults.locator('tbody tr').count()) > 0, 'P337-08 混凝土控制项行')
  const concreteStateRan = await getJson('/api/concrete/state')
  const concreteMemberId = concreteStateRan.json.result.members[0].memberId
  await concreteResults.locator('tbody tr', { hasText: `#${concreteMemberId}` }).first().click()
  await waitUntil(async () => (await page.locator('.bio-concrete-detail .bio-design-flow-svg').count()) === 1, 'P337-08 混凝土验算流程图')
  const concreteFlow = await page.evaluate(async (memberId) => {
    const response = await fetch(`/api/concrete/detail?memberId=${memberId}`)
    const json = await response.json()
    return json.detail?.flow ?? null
  }, concreteMemberId)
  expect(concreteFlow !== null && Array.isArray(concreteFlow.nodes), 'P337-08 混凝土 detail.flow 返回')
  expect(Array.isArray(concreteFlow?.edges) && concreteFlow.edges.length > 0, 'P337-08 混凝土 flow edges')
  expect(concreteFlow?.path?.length > 0, 'P337-08 混凝土 flow path')
  const concreteApplicable = concreteFlow.nodes.filter((node) => node.status === 'not-applicable')
  expect(concreteApplicable.length > 0, 'P337-08 混凝土完整流程含不适用分支（灰显）', String(concreteApplicable.length))
  expect(concreteApplicable.every((node) => (node.reason ?? '').length > 0), 'P337-08 不适用分支都带原因')
  expect(concreteFlow.nodes.filter((node) => node.kind === 'check').every((node) => (node.condition ?? '').length > 0 && (node.provision ?? '').length > 0), 'P337-08 混凝土判据节点都有条件+条文')
  const concreteFlowCounts = await page.evaluate(() => ({
    nodes: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-node').length,
    active: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-node.is-active').length,
    idle: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-node.is-idle').length,
    notApplicable: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-node.is-idle').length,
    activeEdges: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-edge.is-active').length,
    conditions: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-condition').length,
    provisions: document.querySelectorAll('.bio-concrete-detail .bio-design-flow-provision').length,
  }))
  expect(concreteFlowCounts.nodes === concreteFlow.nodes.length, 'P337-08 SVG 节点数 = 后端节点数', `${concreteFlowCounts.nodes}/${concreteFlow.nodes.length}`)
  expect(concreteFlowCounts.active === concreteFlow.path.length, 'P337-08 混凝土实际路径高亮', `${concreteFlowCounts.active}/${concreteFlow.path.length}`)
  expect(concreteFlowCounts.idle >= concreteApplicable.length, 'P337-08 未走/不适用分支灰显', `${concreteFlowCounts.idle}/${concreteFlow.nodes.length}`)
  expect(concreteFlowCounts.activeEdges > 0, 'P337-08 混凝土实际路径边高亮')
  expect(concreteFlowCounts.conditions > 0 && concreteFlowCounts.provisions > 0, 'P337-08 条件/条文已渲染')
  // 横向滚动容器存在（窄画布时流程图可横向滚动）。
  expect((await page.locator('.bio-concrete-detail .bio-design-flow').count()) === 1, 'P337-08 流程图放在横向滚动容器内')
  await page.locator('.bio-concrete-detail .bio-design-flow-node.is-idle').first().click()
  await waitUntil(async () => ((await page.locator('.bio-concrete-detail .bio-concrete-flow-summary').innerText()).includes('不适用')), 'P337-08 灰显节点概要含不适用原因')
  expect((await page.locator('.bio-concrete-detail .bio-concrete-flow-summary').innerText()).includes('原因：'), 'P337-08 灰显节点概要含原因')

  await page.locator('.bio-concrete-detail .bio-concrete-detail-tabs button', { hasText: '验算内力' }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-detail td.is-governing').count()) > 0, 'P337-09 混凝土内力表控制行')
  const concreteForceHeaders = await page.locator('.bio-concrete-detail table thead').innerText()
  expect(concreteForceHeaders.includes('N(') && concreteForceHeaders.includes('Mx(') && concreteForceHeaders.includes('Vy('), 'P337-09 混凝土内力表 N/M/V', concreteForceHeaders.replace(/\s+/g, ' ').slice(0, 160))
  await page.locator('.bio-concrete-detail .bio-concrete-detail-tabs button', { hasText: '判据明细' }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-detail table[aria-rowcount]').count()) === 1, 'P337-09 混凝土判据明细表')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-concrete-detail').count()) === 0, 'P337-09 关闭混凝土计算过程')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog-shell').count()) === 0, 'P337-09 关闭混凝土结果对话框')

  /* ═══════════ ⑤ 混凝土参数变化 → 过期禁用 → 重跑恢复 ═══════════ */

  const concretePref = await postJson('/api/concrete/preferences', { coverMm: 30 })
  expect(concretePref.status === 200, 'P337-11 改混凝土设计参数 200', concretePref.text.slice(0, 120))
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('bio:concrete-changed', { detail: { source: 'acceptance' } }))
  })
  await waitUntil(
    async () => {
      const state = await buttonState(CONCRETE_CLOUD)
      return state?.disabled === true && state.title.includes('过期')
    },
    'P337-11 参数变化后混凝土云图禁用（结果过期）',
  )
  expect(true, 'P337-11 参数变化后混凝土「D/C 云图」禁用并提示过期')
  const concreteStaleState = await getJson('/api/concrete/state')
  expect(concreteStaleState.json?.result === null && concreteStaleState.json?.resultStale === true, 'P337-11 服务端把旧混凝土结果判为过期')

  await command(CONCRETE_RUN).click()
  await waitUntil(async () => (await getJson('/api/concrete/state')).json?.result !== null, 'P337-11 混凝土重新验算完成', 120000)
  await waitButtonEnabled(CONCRETE_CLOUD, 'P337-11 重新验算后混凝土云图恢复可用')
  await command(CONCRETE_CLOUD).click()
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'P337-11 混凝土云图恢复', 60000)
  expect((await resultColorDiagnostics())?.valueCount === 3, 'P337-11 混凝土重新验算后云图恢复 3 根')

  /* ═══════════ ⑥ 禁用混凝土插件：provider/命令消失，基础正常 ═══════════ */

  const disableConcrete = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-concrete-design',
    enabled: false,
    confirm: true,
  })
  expect(disableConcrete.status === 200, 'P337-12 禁用混凝土插件 200', disableConcrete.text.slice(0, 120))
  expect((await getJson('/api/concrete/state')).status === 503, 'P337-12 禁用后 /api/concrete 503（无残留路由）')
  const tabsNoConcrete = await bootPage('concrete-frame', { expectSteel: true, expectConcrete: false })
  expect(!tabsNoConcrete.includes('混凝土'), 'P337-12 禁用后 Ribbon 无「混凝土」页签', tabsNoConcrete.join(' / '))
  const providersNoConcrete = await readProviders()
  expect(!providersNoConcrete.some((provider) => provider.id === 'concrete.dc'), 'P337-12 禁用后 concrete.dc 从基础注册表注销', JSON.stringify(providersNoConcrete))
  expect(providersNoConcrete.some((provider) => provider.id === 'steel-utilization'), 'P337-12 禁用混凝土不影响钢 provider')
  expect((await command(CONCRETE_RUN).count()) === 0, 'P337-12 禁用后混凝土命令消失')
  expect((await command(CONCRETE_RESULT_COLOR).count()) === 0, 'P337-12 禁用后「结果云图 · 混凝土」按钮消失')
  const viewportNoConcrete = await viewportDiagnostics()
  expect(viewportNoConcrete !== null && viewportNoConcrete.width > 0, 'P337-12 禁用后基础三维视口正常挂载')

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
  expect(enabledConcrete.status === 200, 'P337-12 重新启用混凝土插件 200', enabledConcrete.text.slice(0, 120))

  /* ═══════════ ⑦ 禁用钢插件：provider/命令消失，基础正常 ═══════════ */

  const disableSteel = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: false,
    confirm: true,
  })
  expect(disableSteel.status === 200, 'P337-13 禁用钢插件 200', disableSteel.text.slice(0, 120))
  expect((await getJson('/api/steel/state')).status === 503, 'P337-13 禁用后 /api/steel 503（无残留路由）')
  const tabsNoSteel = await bootPage('concrete-frame', { expectSteel: false, expectConcrete: true })
  expect(!tabsNoSteel.includes('钢结构'), 'P337-13 禁用后 Ribbon 无「钢结构」页签', tabsNoSteel.join(' / '))
  const providersNoSteel = await readProviders()
  expect(!providersNoSteel.some((provider) => provider.id === 'steel-utilization'), 'P337-13 禁用后 steel-utilization 从基础注册表注销', JSON.stringify(providersNoSteel))
  expect(providersNoSteel.some((provider) => provider.id === 'concrete.dc'), 'P337-13 禁用钢不影响混凝土 provider')
  expect((await command(STEEL_RUN).count()) === 0, 'P337-13 禁用后钢结构命令消失')
  expect((await command(STEEL_RESULT_COLOR).count()) === 0, 'P337-13 禁用后「结果云图 · 钢结构」按钮消失')
  const viewportNoSteel = await viewportDiagnostics()
  expect(viewportNoSteel !== null && viewportNoSteel.width > 0, 'P337-13 禁用后基础三维视口正常挂载')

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
  expect(enabledSteel.status === 200, 'P337-13 重新启用钢插件 200', enabledSteel.text.slice(0, 120))

  /* ═══════════ ⑧ 控制台 / 页面错误 ═══════════ */

  expect(pageErrors.length === 0, 'P337-14 真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(consoleErrors.length === 0, 'P337-14 真机 0 console error', consoleErrors.slice(0, 3).join(' | '))

  expect(checks.length >= 30, '断言数 ≥30（实际 ' + String(checks.length) + '）')
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`P337 真机验收：${passed}/${checks.length} PASS${failed > 0 ? `（${failed} FAIL）` : ''}`)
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
