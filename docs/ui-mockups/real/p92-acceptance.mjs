/**
 * P92 真机验收：struct 不装 CAD + 工况树默认全折叠。
 *
 * 用法（仓库根目录，先确认 **5150 / 5149** 空闲；5151–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p92-acceptance.mjs
 *
 * 脚本自起两个演示服务（各自隔离数据/工作区）：
 *  - struct（5150，`BIO_PROFILE=struct`，**不传 DRAFT_MODULE**）：
 *    profile 无 CAD 插件、无 `bio-plugin-cad` 客户端模块、无降级噪声；
 *    `/api/draft/*` 503、`/api/drafts.available=false`；
 *    `/api/tools` 只有 16 个 `struct.*`；功能区 8 个结构页签、无「开始」；
 *    AI 面板 = 客户端 0 + 服务端 16；门式刚架可打开 / 求解 / 模型检查；
 *    工况树初态全折叠、点箭头展开、换工作区回来再全折叠。
 *  - cad-only（5149，`BIO_PROFILE=cad-only` + `DRAFT_MODULE`）：
 *    基线行为不变——1 套功能区、开始/文件/工具、15 个 CAD 工具。
 *
 * 截图：p92-01-case-tree-collapsed.png、p92-02-struct-no-cad.png、
 *       p92-03-ai-tools.png、p92-04-cad-only-ok.png
 * 补充：p92-01b-case-tree-expanded.png（展开对照）
 * 日志：p92-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const STRUCT_PORT = Number(process.env.BIO_P92_STRUCT_PORT ?? 5150)
const CAD_PORT = Number(process.env.BIO_P92_CAD_PORT ?? 5149)
const STRUCT_BASE = `http://127.0.0.1:${STRUCT_PORT}/`
const CAD_BASE = `http://127.0.0.1:${CAD_PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const STRUCT_DATA = '/tmp/p92-data'
const STRUCT_WORKSPACE = '/tmp/p92-workspace'
const CAD_DATA = '/tmp/p92-cad-data'
const CAD_WORKSPACE = '/tmp/p92-cad-workspace'
const LOG_PATH = resolve(HERE, 'p92-verify-log.txt')

const STRUCT_TABS = ['文件', '建模', '定义', '荷载', '分析', '结果', '视图', '工具']
const STRUCT_TOOLS = [
  'struct.get_document',
  'struct.run',
  'struct.check',
  'struct.query_result',
  'struct.capacity',
  'struct.run_staged',
  'struct.get_member',
  'struct.list_loads',
  'struct.update_member',
  'struct.update_members',
  'struct.delete_members',
  'struct.add_member',
  'struct.add_load',
  'struct.remove_load',
  'struct.undo',
  'struct.redo',
]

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

/* ─────────────────────────── 演示服务 ─────────────────────────── */

const servers = []

function startServer({ label, base, dataDir, workspaceDir, profile, draftModule }) {
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  note(`启动演示服务（${label}）：${base}，数据 ${dataDir}，工作区 ${workspaceDir}`)
  const env = {
    ...process.env,
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: profile,
    FEMRS_MODULE,
  }
  // struct 明确**不传** DRAFT_MODULE：验证不装 CAD 时启动链路不需要图纸内核。
  // 环境里可能残留调用者的 DRAFT_MODULE，先清掉再由本函数按 profile 决定。
  delete env['DRAFT_MODULE']
  delete env['DRAFT_GEOM_MODULE']
  if (draftModule !== undefined) {
    env['DRAFT_MODULE'] = draftModule
    env['DRAFT_GEOM_MODULE'] = DRAFT_GEOM_MODULE
  }
  const port = new URL(base).port
  env['PORT'] = port
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) {
      if (line.trim() === '') continue
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败') || line.includes('降级')) {
        note(`SERVER[${label}] ${line}`)
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
  })
  const server = { label, base, proc, lines }
  servers.push(server)
  return server
}

async function stopServer(server) {
  if (server === null || server.proc.exitCode !== null) return
  server.proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => server.proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    note(`${server.label} 未在 8 s 内退出，SIGKILL`)
    server.proc.kill('SIGKILL')
    await new Promise((resolvePromise) => server.proc.once('exit', resolvePromise))
  }
}

async function waitForServer(server, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${server.base}api/profile`, {
        signal: AbortSignal.timeout(2000),
      })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    if (server.proc.exitCode !== null) {
      throw new Error(
        `演示服务提前退出（${server.label}，exit=${server.proc.exitCode}）：\n${server.lines.join('\n')}`,
      )
    }
    await wait(200)
  }
  throw new Error(`演示服务在 ${timeoutMs} ms 内没有就绪：${server.label}`)
}

async function apiCall(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body, text, headers: response.headers }
}

/* ─────────────────────────── 浏览器动作 ─────────────────────────── */

let structServer = null
let cadServer = null
let browser = null
const consoleErrors = []
const failedResponses = []

async function openPage(base, { query = '' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 } })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  await page.goto(`${base}${query}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180000 })
  return page
}

async function waitUntil(run, label, timeoutMs = 180000, intervalMs = 250) {
  const started = Date.now()
  let last = null
  while (Date.now() - started < timeoutMs) {
    try {
      last = await run()
      if (last) return last
    } catch {
      // 页面/服务可能正在切换
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function ribbonTabs(page) {
  return (await page.locator('.bio-shell-ribbon [role=tab]').allInnerTexts()).map((text) => text.trim())
}

async function selectWorkspace(page, id, expectedName) {
  await page.selectOption('.bio-workspace-select', id)
  return waitUntil(async () => {
    const state = await apiCall(baseOf(page), 'api/struct/state')
    if (state.status !== 200) return false
    return state.body?.document?.name === expectedName ? state.body : false
  }, `工作区 ${id}（${expectedName}）打开`)
}

/** 当前页面对应的服务地址（两个 profile 在两个端口上）。 */
function baseOf(page) {
  const url = new URL(page.url())
  return `${url.origin}/`
}

async function caseTreeSnapshot(page) {
  const nodes = await page.locator('.bio-case-node').count()
  const dependencies = await page.locator('.bio-case-dependency').count()
  const toggles = await page
    .locator('.bio-case-toggle[data-action=toggle]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        name: element.dataset['caseName'],
        mark: element.textContent,
      })),
    )
  return { nodes, dependencies, toggles }
}

async function openAiDrawer(page) {
  await page.waitForSelector('.bio-ai-tool-chip', { state: 'attached', timeout: 120000 })
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const visible = await page.locator('.bio-ai-tool-chip').first().isVisible().catch(() => false)
    if (visible) {
      await page.waitForTimeout(300)
      return
    }
    await page.keyboard.press('Control+l')
    await page.waitForTimeout(600)
  }
  throw new Error('AI 会话抽屉打不开：工具清单不可见')
}

async function shot(page, name, options = {}) {
  const path = resolve(HERE, name)
  await page.waitForTimeout(250)
  if (options.locator !== undefined) {
    await page.locator(options.locator).screenshot({ path })
  } else {
    await page.screenshot({ path })
  }
  note(`截图 ${name}`)
}

/* ────────────────────────── 主流程 ────────────────────────── */

try {
  structServer = startServer({
    label: 'struct',
    base: STRUCT_BASE,
    dataDir: STRUCT_DATA,
    workspaceDir: STRUCT_WORKSPACE,
    profile: 'struct',
  })
  await waitForServer(structServer)

  /* ── 1. struct：profile 真的没有 CAD ─────────────────────── */

  const profile = await apiCall(STRUCT_BASE, 'api/profile')
  expect(profile.status === 200, 'GET /api/profile 200', `HTTP ${profile.status}`)
  const profileBody = profile.body ?? {}
  const plugins = Array.isArray(profileBody.plugins) ? profileBody.plugins : []
  expect(!plugins.includes('bio-plugin-cad'), 'struct 装配清单无 bio-plugin-cad', plugins.join(', '))
  expect(
    JSON.stringify(profileBody.capabilities) ===
      JSON.stringify({ cad: false, struct: true, structAnalysis: true, ai: true }),
    'struct 能力：cad=false / struct+structAnalysis+ai=true',
    JSON.stringify(profileBody.capabilities),
  )
  expect((profileBody.degraded ?? []).length === 0, 'struct 装配报告无降级（不报“缺 CAD”）', JSON.stringify(profileBody.degraded))
  expect((profileBody.failed ?? []).length === 0, 'struct 装配报告无失败', JSON.stringify(profileBody.failed))
  const clientIds = (profileBody.clientModules ?? []).map((item) => item.id)
  expect(!clientIds.includes('bio-plugin-cad'), 'struct 不下发 CAD 客户端模块', clientIds.join(', '))
  expect(
    (profileBody.profile?.description ?? '').includes('不含 CAD'),
    'profile 描述明确“不含 CAD / 图纸插件”',
    String(profileBody.profile?.description),
  )

  const drafts = await apiCall(STRUCT_BASE, 'api/drafts')
  expect(drafts.status === 200 && drafts.body?.available === false, '/api/drafts.available=false（无 CAD 能力）', `HTTP ${drafts.status}`)
  const draft = await apiCall(STRUCT_BASE, 'api/draft?name=plan')
  expect(draft.status === 503, '/api/draft → 503（不是 500）', `HTTP ${draft.status}`)
  expect(
    typeof draft.body?.error === 'string' && draft.body.error.includes('没有装配 CAD 插件'),
    '/api/draft 错误可读：当前 profile 没有装配 CAD',
    String(draft.body?.error ?? '').slice(0, 120),
  )
  const extract = await apiCall(STRUCT_BASE, 'api/draft/extract', {
    method: 'POST',
    body: JSON.stringify({ name: 'plan' }),
  })
  expect(extract.status === 503, '/api/draft/extract → 503（不是 500）', `HTTP ${extract.status}`)
  const extractError = String(extract.body?.error ?? '')
  expect(/图纸/.test(extractError), '图纸提取错误明确“缺图纸能力”', extractError.slice(0, 160))
  expect(/手工建模与求解不受影响/.test(extractError), '图纸提取错误说明手工建模/求解不受影响', extractError.slice(0, 160))
  expect(/切换专业/.test(extractError), '图纸提取错误给出可操作下一步（切换专业）', extractError.slice(0, 160))

  const tools = await apiCall(STRUCT_BASE, 'api/tools')
  const toolNames = (tools.body?.tools ?? []).map((tool) => tool.name)
  expect(tools.status === 200, 'GET /api/tools 200', `HTTP ${tools.status}`)
  expect(toolNames.length === 16, '/api/tools = 16 个服务端工具', `${toolNames.length} 个`)
  expect(toolNames.every((name) => name.startsWith('struct.')), '/api/tools 全部是 struct.*（没有 cad.*）', toolNames.join(', '))
  expect(
    STRUCT_TOOLS.every((name) => toolNames.includes(name)),
    '16 个结构工具名单齐全',
    toolNames.join(', '),
  )

  /* ── 2. struct：浏览器 UI ─────────────────────────────────── */

  browser = await chromium.launch({ executablePath: CHROME, headless: true })

  const page = await openPage(STRUCT_BASE)
  await page.waitForSelector('.bio-tree-group-header', { timeout: 180000 })
  await waitUntil(async () => {
    const state = await apiCall(STRUCT_BASE, 'api/struct/state')
    return state.status === 200 && state.body?.document?.name === '门式刚架' ? state.body : false
  }, 'struct 首屏工作台打开门式刚架')

  // 功能区由客户端插件逐个注册：AI 面板先挂载、结构插件后到，所以这里等页签
  // 稳定到 8 个再断言（否则会读到"视图"尚未注册的中间态）。
  const tabs = await waitUntil(async () => {
    const current = await ribbonTabs(page)
    return current.length === 8 ? current : false
  }, '功能区 8 个结构页签稳定')
  expect(JSON.stringify(tabs) === JSON.stringify(STRUCT_TABS), '功能区 8 个结构页签', tabs.join(' / '))
  expect(!tabs.includes('开始'), '功能区没有 CAD「开始」页签', tabs.join(' / '))
  expect((await page.locator('.bio-shell-ribbon').count()) === 1, '平台功能区容器 = 1', String(await page.locator('.bio-shell-ribbon').count()))
  expect((await page.locator('.bio-ribbon').count()) === 0, '面板内旧 .bio-ribbon = 0', String(await page.locator('.bio-ribbon').count()))
  expect((await page.locator('[data-panel="draft-viewport"]').count()) === 0, '没有 CAD 图纸视口面板', '')
  expect((await page.locator('[data-panel="draft-layers"]').count()) === 0, '没有 CAD 图层面板', '')
  const draftTools = await page.evaluate(() => typeof globalThis.window?.__draftTools)
  expect(draftTools === 'undefined', 'window.__draftTools 不存在（预期）', draftTools)

  await page.waitForTimeout(800)
  const collapsed = await caseTreeSnapshot(page)
  expect(collapsed.nodes === 3, '门式刚架工况树 3 个节点', String(collapsed.nodes))
  expect(collapsed.dependencies === 0, '工况树初态全折叠（依赖行 0）', `${collapsed.dependencies} 行`)
  expect(
    collapsed.toggles.length === 1 && collapsed.toggles[0].mark === '▸',
    '只有有依赖的组合节点有折叠箭头，且朝右',
    JSON.stringify(collapsed.toggles),
  )
  await shot(page, 'p92-01-case-tree-collapsed.png', { locator: '.bio-case-tree' })

  await page.locator('.bio-case-toggle[data-action=toggle]').first().click()
  await page.waitForTimeout(300)
  const expanded = await caseTreeSnapshot(page)
  expect(expanded.dependencies === 2, '点箭头展开该组合的 2 条依赖行', `${expanded.dependencies} 行`)
  expect(expanded.toggles[0].mark === '▾', '展开后箭头朝下', expanded.toggles[0].mark)
  await shot(page, 'p92-01b-case-tree-expanded.png', { locator: '.bio-case-tree' })

  // 换工作区再回来：展开状态属于旧文档，必须回到全折叠。
  await selectWorkspace(page, 'plate', '四边简支方板')
  await page.waitForTimeout(500)
  await selectWorkspace(page, 'portal-frame', '门式刚架')
  await page.waitForTimeout(800)
  const returned = await caseTreeSnapshot(page)
  expect(returned.nodes === 3, '切回门式刚架后工况树 3 个节点', String(returned.nodes))
  expect(returned.dependencies === 0, '换工作区再回来 → 工况树回到全折叠', `${returned.dependencies} 行`)
  expect(returned.toggles[0]?.mark === '▸', '折叠箭头回到朝右', String(returned.toggles[0]?.mark))

  // 求解：功能区「分析 → 求解」。结果落到编排服务。
  await page.locator('.bio-shell-ribbon [role=tab]', { hasText: '分析' }).first().click()
  await page.locator('[data-command="struct.analysis.solve"]').click()
  const solved = await waitUntil(async () => {
    const state = await apiCall(STRUCT_BASE, 'api/struct/state')
    return state.status === 200 && state.body?.run?.result != null ? state.body : false
  }, '门式刚架求解结果')
  const caseNames = Object.keys(solved.run?.result?.cases ?? {})
  expect(caseNames.length >= 1, '门式刚架求解完成（有结果）', caseNames.join(', '))
  expect(typeof solved.run?.inputHash === 'string' && solved.run.inputHash !== '', '求解结果带 inputHash', String(solved.run?.inputHash))

  // 模型检查：没有装配规范插件时也必须给出可读结果，不能 500/白屏。
  await page.locator('[data-command="struct.analysis.model-check"]').click()
  await page.waitForTimeout(1200)
  const afterCheck = await apiCall(STRUCT_BASE, 'api/struct/state')
  expect(afterCheck.status === 200, '模型检查后 /api/struct/state 仍 200', `HTTP ${afterCheck.status}`)
  expect(Array.isArray(afterCheck.body?.checks), '验算入口返回 checks（当前 profile 无规范插件 → 空表，不伪造通过）', JSON.stringify(afterCheck.body?.checks))
  expect((afterCheck.body?.checkSpecs ?? []).length === 0, '本 profile 未装规范插件：checkSpecs 为空（如实）', JSON.stringify(afterCheck.body?.checkSpecs))

  await shot(page, 'p92-02-struct-no-cad.png')

  // AI 面板：只剩 16 个服务端 structure 工具，没有 15 个 CAD 客户端工具。
  await openAiDrawer(page)
  const chips = (await page.locator('.bio-ai-tool-chip').allInnerTexts()).map((text) => text.trim())
  const aiHeaders = (await page.locator('.bio-ai-ctx h5').allInnerTexts()).map((text) => text.trim())
  expect(chips.length === 16, 'AI 面板 16 个工具（不再有 15 个 CAD）', `${chips.length} 个`)
  expect(chips.every((name) => name.startsWith('struct.')), 'AI 面板工具全部是 struct.*', chips.join(', '))
  expect(
    aiHeaders.some((text) => text.includes('客户端 0') && text.includes('服务端 16')),
    'AI 工具来源：客户端 0 · 服务端 16',
    aiHeaders.join(' | '),
  )
  await shot(page, 'p92-03-ai-tools.png')

  /* ── 3. cad-only：基线行为不变 ────────────────────────────── */

  await page.close()
  await stopServer(structServer)
  structServer = null

  cadServer = startServer({
    label: 'cad-only',
    base: CAD_BASE,
    dataDir: CAD_DATA,
    workspaceDir: CAD_WORKSPACE,
    profile: 'cad-only',
    draftModule: DRAFT_MODULE,
  })
  await waitForServer(cadServer)

  const cadProfile = await apiCall(CAD_BASE, 'api/profile')
  const cadPlugins = cadProfile.body?.plugins ?? []
  expect(cadPlugins.includes('bio-plugin-cad'), 'cad-only 仍装配 bio-plugin-cad', cadPlugins.join(', '))
  expect(cadProfile.body?.capabilities?.cad === true, 'cad-only 能力 cad=true', JSON.stringify(cadProfile.body?.capabilities))
  const cadDrafts = await apiCall(CAD_BASE, 'api/drafts')
  expect(cadDrafts.body?.available === true, 'cad-only /api/drafts.available=true', `HTTP ${cadDrafts.status}`)

  const cadPage = await openPage(CAD_BASE)
  await cadPage.waitForTimeout(6000)
  const cadTabs = await waitUntil(async () => {
    const current = await ribbonTabs(cadPage)
    return current.length === 3 ? current : false
  }, 'cad-only 功能区页签稳定')
  expect(
    JSON.stringify(cadTabs) === JSON.stringify(['开始', '文件', '工具']),
    'cad-only 功能区 = 开始 / 文件 / 工具（1 个 ribbon）',
    cadTabs.join(' / '),
  )
  expect((await cadPage.locator('.bio-shell-ribbon').count()) === 1, 'cad-only 只有 1 个平台功能区', String(await cadPage.locator('.bio-shell-ribbon').count()))
  expect((await cadPage.locator('.bio-ribbon').count()) === 0, 'cad-only 面板内旧 .bio-ribbon = 0', '')
  const cadToolCount = await cadPage.evaluate(
    () => globalThis.window?.__draftTools?.list?.().length ?? -1,
  )
  expect(cadToolCount === 15, 'cad-only window.__draftTools = 15 个 CAD 工具', String(cadToolCount))
  await openAiDrawer(cadPage)
  const cadChips = (await cadPage.locator('.bio-ai-tool-chip').allInnerTexts()).map((text) => text.trim())
  expect(cadChips.length === 15, 'cad-only AI 面板 = 15 个 CAD 工具', `${cadChips.length} 个`)
  expect(cadChips.every((name) => name.startsWith('cad.')), 'cad-only 工具全部是 cad.*', cadChips.join(', '))
  await shot(cadPage, 'p92-04-cad-only-ok.png')

  /* ── 4. 控制台 / HTTP ───────────────────────────────────── */

  // cad-only 预期 503：AI 面板回退请求 /api/struct/state（p90 记录的既有行为）。
  const unexpectedHttp = failedResponses.filter(
    (line) => !(line.startsWith('503 ') && line.includes('/api/struct/state')),
  )
  const unexpectedConsole = consoleErrors.filter(
    (line) => !/Failed to load resource.*503/.test(line),
  )
  expect(unexpectedHttp.length === 0, '除 cad-only 预期 /api/struct/state 503 外无 4xx/5xx', unexpectedHttp.join(' | '))
  expect(unexpectedConsole.length === 0, '控制台除预期 503 外 0 error', unexpectedConsole.join(' | '))

  await cadPage.close()
} catch (error) {
  note(`FAIL 脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  expect(false, '验收脚本无异常', error instanceof Error ? error.message : String(error))
} finally {
  for (const server of servers) {
    try {
      await stopServer(server)
    } catch (error) {
      note(`停止 ${server.label} 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (browser !== null) await browser.close().catch(() => {})
  const failed = checks.filter((check) => check.pass !== true)
  const summary = [
    '',
    '════════════════ P92 验收汇总 ════════════════',
    `通过 ${checks.length - failed.length} / ${checks.length}`,
    failed.length === 0 ? '结果：PASS' : `结果：FAIL\n${failed.map((check) => `- ${check.label}：${check.detail}`).join('\n')}`,
  ].join('\n')
  note(summary)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  if (failed.length > 0) process.exitCode = 1
}
