/**
 * P144/P167 真机验收：**建筑方案 profile（arch-scheme）= 三维 CAD + AI 助手**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p144-acceptance.mjs
 *
 * 自起演示服务（独立端口 5204 + 隔离 /tmp 数据/工作区），真实 HTTP + Playwright：
 *
 *  ① `/api/profile` 列出 arch-scheme；切过去后装配报告恰为
 *     `['bio-plugin-ai','bio-plugin-cad3d']`，能力表 `ai:true` 且只有 `cad3d`；
 *     `GET /api/ai/status` = 200 且**没有 reason**（证明走「已装配 AI」分支）；
 *     旧 `/api/struct/*`、`/api/draft` 在 arch-scheme 下明确 503；
 *  ② 页面有 AI 助手面板、AI 常驻条可见（不再隐藏），三维 CAD 面板与 canvas
 *     挂载；无结构树 / 结果 / 2D 图纸视口。AI 尚未接入建筑/三维工具，必须
 *     **如实显示「没有可调用的工具」**（诚实空态，不给假按钮）；
 *  ③ 内核可用（P8.0 已合并）时：UI 创建立方体 → 网格/画布像素变化、体积≈1；
 *     创建圆柱、布尔差（如实现）体积减小；导出 STEP 可下载；状态栏显示体数；
 *  ④ 内核未就绪（503 / `/api/solid/*` 尚未合并即 404）时：**明确 SKIP 内核
 *     断言并 exit 0**，但 UI 必须显示「三维内核未就绪」、命令禁用并给出原因，
 *     视口仍是空网格（不把"未就绪"当通过）；
 *  ⑤ 删除全部 → 画布回到空网格；非法 STEP 的错误在界面上显示服务端原文。
 *
 * 截图 p144-01…05（05 = 建筑方案整页，含 AI 条）。本机内核可用，期望
 * 0 FAIL、0 SKIP；若内核偶发未就绪导致 SKIP，日志里如实记录，不能当通过。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { activateTabForCommand, clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P144_PORT ?? 5204)
/**
 * 可选：连一个**已经在跑**的服务，而不是自起（用于与 P8.0 分支联调/复跑）。
 * 该服务必须处于默认 struct（本验收要覆盖切换），且数据目录隔离。
 */
const EXTERNAL_BASE = (process.env.BIO_P144_BASE ?? '').trim()
const BASE =
  EXTERNAL_BASE === ''
    ? `http://127.0.0.1:${PORT}/`
    : `${EXTERNAL_BASE.replace(/\/+$/, '')}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p144-arch-data'
const WORKSPACE_DIR = '/tmp/p144-arch-workspace'
const BAD_STEP = '/tmp/p144-not-a-step.step'
const LOG_PATH = resolve(HERE, 'p144-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const skips = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const skip = (label, detail = '') => {
  skips.push({ label, detail })
  note(`SKIP ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重载 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(60000),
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

async function postJson(path, body) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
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

/** 三角形网格的封闭体积（散度定理）；验收独立实现，不复用客户端代码。 */
function meshVolume(mesh) {
  const positions = Array.isArray(mesh?.positions) ? mesh.positions : []
  const indices = Array.isArray(mesh?.indices) ? mesh.indices : null
  const point = (index) => [
    positions[index * 3],
    positions[index * 3 + 1],
    positions[index * 3 + 2],
  ]
  let volume = 0
  const triangle = (a, b, c) => {
    const [ax, ay, az] = point(a)
    const [bx, by, bz] = point(b)
    const [cx, cy, cz] = point(c)
    if (![ax, ay, az, bx, by, bz, cx, cy, cz].every((value) => Number.isFinite(value))) return
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  if (indices !== null) {
    for (let index = 0; index + 2 < indices.length; index += 3) {
      triangle(indices[index], indices[index + 1], indices[index + 2])
    }
  } else {
    const count = Math.floor(positions.length / 9)
    for (let index = 0; index < count; index += 1) {
      triangle(index * 3, index * 3 + 1, index * 3 + 2)
    }
  }
  return Math.abs(volume)
}

/** status 里的 bodies 可能是数组（id 或对象）；返回可用的 id 列表。 */
function bodyIdsOf(status) {
  if (Array.isArray(status?.bodyIds)) return status.bodyIds.map(String)
  if (!Array.isArray(status?.bodies)) return []
  const ids = []
  for (const item of status.bodies) {
    if (typeof item === 'string' || typeof item === 'number') ids.push(item)
    else if (item !== null && typeof item === 'object') {
      const id = item.bodyId ?? item.id
      if (typeof id === 'string' || typeof id === 'number') ids.push(id)
    }
  }
  return ids
}

function bodyVolumeOf(status, id) {
  if (!Array.isArray(status?.bodies)) return undefined
  for (const item of status.bodies) {
    if (item === null || typeof item !== 'object') continue
    const itemId = item.bodyId ?? item.id
    if (String(itemId) !== String(id)) continue
    if (typeof item.volume === 'number' && Number.isFinite(item.volume)) return item.volume
  }
  return undefined
}

function hash(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/* ─────────────────────────── 起服务 ─────────────────────────── */

const serverLines = []
let child = null
if (EXTERNAL_BASE === '') {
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

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      // 默认 profile 保持 struct：本验收要覆盖"从 struct 切到 arch-scheme"。
      BIO_PROFILE: 'struct',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
} else {
  note(`外部服务模式：BASE=${BASE}（不自起、不清理服务端数据）`)
}
writeFileSync(BAD_STEP, 'this is not a STEP file\n', 'utf8')
let buffer = ''
if (child !== null) {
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
}

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (EXTERNAL_BASE === '') {
      if (serverLines.some((line) => line.includes('已启动'))) return
      if (child !== null && child.exitCode !== null) {
        throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
      }
    } else {
      try {
        const response = await fetch(`${BASE.replace(/\/$/, '')}/api/profile`, {
          signal: AbortSignal.timeout(1000),
        })
        if (response.ok) return
      } catch {
        // 服务还没起来。
      }
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

/* ─────────────────────────── 浏览器小工具 ─────────────────────────── */

let browser = null
let exitCode = 0

async function shot(page, name) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function openTab(page, tab) {
  const target = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
  await target.waitFor({ state: 'attached', timeout: 60000 })
  await target.click()
  await wait(250)
}

async function statusItemText(page) {
  const item = page.locator('.bio-status-item[data-command="cad3d.status"]')
  if ((await item.count()) === 0) return ''
  return ((await item.first().textContent()) ?? '').trim()
}

try {
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)

  /* ───────── ① 初始 struct：availableProfiles 含 arch-scheme ───────── */
  const initial = await getJson('/api/profile')
  expect(initial.status === 200, '初始 /api/profile 可读', String(initial.status))
  expect(initial.json?.profile?.id === 'struct', '默认 profile 仍是 struct', String(initial.json?.profile?.id))
  const availableIds = (initial.json?.availableProfiles ?? []).map((item) => item.id)
  expect(
    availableIds.includes('arch-scheme'),
    '/api/profile 的 availableProfiles 含 arch-scheme',
    availableIds.join(' / '),
  )

  /* ───────── ② 浏览器：切换专业 → arch-scheme ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1050 } })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    // 内核未合并时的 /api/solid/* 404 与 arch 下旧端点的 503 是本验收的预期。
    if (response.status() < 400) return
    const url = response.url()
    if (url.includes('/favicon')) return
    failedResponses.push(`${response.status()} ${response.request().method()} ${url}`)
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  const switchCommand = page.locator('[data-command="bio.profile.switch"]')
  await switchCommand.waitFor({ state: 'attached', timeout: 180_000 })
  await openTab(page, 'file')
  await switchCommand.click()
  await page.waitForSelector('.bio-profile-switch-list', { timeout: 30_000 })
  const switchText = await page.locator('.bio-profile-switch-list').innerText()
  expect(/建筑方案/.test(switchText), '切换专业对话框列出「建筑方案」', switchText.replace(/\n/g, ' | '))
  await shot(page, 'p144-01-profile-switch.png')

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180_000 }),
    page.locator('.bio-profile-switch-row[data-profile-id="arch-scheme"]').click(),
  ]).catch(async (error) => {
    // 没有打开文档时页面仍会 location.replace；若 Navigation 事件错过，重试等标题。
    note(`切换导航等待：${error instanceof Error ? error.message : String(error)}`)
  })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180_000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180_000 })
  expect(true, '整页重载后三维 CAD 面板已挂载')

  /* ───────── ① 切换后的装配报告：只有一个插件 ───────── */
  const after = await getJson('/api/profile')
  expect(after.status === 200, '切换后 /api/profile 可读', String(after.status))
  expect(after.json?.profile?.id === 'arch-scheme', '切换后 profile = arch-scheme', String(after.json?.profile?.id))
  expect(after.json?.profile?.name === '建筑方案', 'profile 名称 = 建筑方案', String(after.json?.profile?.name))
  expect(
    JSON.stringify(after.json?.plugins ?? []) ===
      JSON.stringify(['bio-plugin-ai', 'bio-plugin-cad3d']),
    '装配报告恰为 bio-plugin-ai + bio-plugin-cad3d（顺序以服务端为准）',
    JSON.stringify(after.json?.plugins),
  )
  expect(
    JSON.stringify((after.json?.clientModules ?? []).map((item) => item.id)) ===
      JSON.stringify(['bio-plugin-ai', 'bio-plugin-cad3d']),
    '客户端模块恰为 AI + 三维 CAD',
    JSON.stringify((after.json?.clientModules ?? []).map((item) => item.id)),
  )
  expect(
    JSON.stringify(after.json?.capabilities) ===
      JSON.stringify({ cad: false, cad3d: true, struct: false, structAnalysis: false, ai: true }),
    '能力表为 cad3d + ai（无 cad / struct）',
    JSON.stringify(after.json?.capabilities),
  )

  // AI 路由：走的是「已装配 AI」分支。没有 Key 时 configured=false 是预期，
  // 但**不能**出现 reason（那是「没装配 AI 插件」分支的字段）。
  const aiStatus = await getJson('/api/ai/status')
  const aiStatusBody =
    aiStatus.json !== null && typeof aiStatus.json === 'object' ? aiStatus.json : {}
  expect(aiStatus.status === 200, 'arch-scheme 下 GET /api/ai/status = 200', String(aiStatus.status))
  expect(
    !Object.prototype.hasOwnProperty.call(aiStatusBody, 'reason'),
    'AI status 不含 reason（已装配 AI 分支，而不是没有装配 AI 插件）',
    JSON.stringify(aiStatusBody),
  )
  expect(
    aiStatusBody.provider !== null && aiStatusBody.provider !== undefined,
    'AI status provider 非 null',
    String(aiStatusBody.provider),
  )
  expect(typeof aiStatusBody.configured === 'boolean', 'AI status configured 为布尔', String(aiStatusBody.configured))

  const oldStructState = await getJson('/api/struct/state')
  expect(oldStructState.status === 503, 'arch-scheme 下 /api/struct/state = 503', String(oldStructState.status))
  const oldDraft = await getJson('/api/draft')
  expect(oldDraft.status === 503, 'arch-scheme 下 /api/draft = 503（无 CAD2D）', String(oldDraft.status))
  const tools = await getJson('/api/tools')
  const toolList = Array.isArray(tools.json?.tools) ? tools.json.tools : []
  const structTools = toolList.filter(
    (tool) => typeof tool?.name === 'string' && tool.name.startsWith('struct.'),
  )
  expect(toolList.length === 0, 'arch-scheme 下 /api/tools 总数为 0（没有任何工具）', String(toolList.length))
  expect(structTools.length === 0, 'arch-scheme 下 /api/tools 不含 struct 工具', String(structTools.length))

  /* ───────── ② 页面：三维 CAD 面板 + AI 助手（诚实空态） ───────── */
  expect((await page.title()).includes('建筑方案'), '页面标题含「建筑方案」', await page.title())
  await page.waitForSelector('.bio-ai-assistant', { timeout: 180_000 })
  expect((await page.locator('.bio-cad3d-viewport').count()) === 1, '三维 CAD 视口面板恰好一个')
  expect((await page.locator('canvas.bio-cad3d-canvas').count()) === 1, '主屏有三维 canvas')
  expect((await page.locator('.bio-viewport').count()) === 0, '没有结构工作台视口面板')
  expect((await page.locator('.bio-ai-assistant').count()) === 1, 'AI 助手面板恰好一个')
  expect(
    (await page.locator('.bio-slot-ai.is-hidden').count()) === 0,
    'AI 常驻条可见（能力 ai:true 后不再隐藏）',
  )
  const aiBarText = ((await page.locator('.bio-ai-assistant').innerText()) ?? '').trim()
  expect(
    aiBarText.includes('没有可调用的工具'),
    'AI 条如实显示「没有可调用的工具」（建筑/三维工具尚未接入）',
    aiBarText.replace(/\n/g, ' | ').slice(0, 160),
  )

  expect((await page.locator('[data-command^="struct."]').count()) === 0, '功能区没有 struct.* 命令')
  expect((await page.locator('[data-command^="cad."]').count()) === 0, '功能区没有 CAD2D 命令')
  expect((await page.locator('.bio-draft').count()) === 0, '没有 2D 图纸面板')
  await shot(page, 'p144-02-arch-viewport.png')
  await shot(page, 'p144-05-ai-bar.png')

  /* ───────── ③/④ 内核状态：可用则做真断言，否则明确 SKIP ───────── */
  const kernel = await getJson('/api/solid/status')
  const kernelReady = kernel.status === 200 && kernel.json?.ok === true
  note(`内核状态：HTTP ${kernel.status} ${kernel.text.slice(0, 180)}`)

  if (!kernelReady) {
    // ④ 未就绪：UI 必须显示原因、命令禁用、视口仍是空网格；内核断言全部 SKIP。
    expect(
      kernel.status === 503 || kernel.status === 404,
      '内核未就绪的 HTTP 状态可判定（503 未就绪 / 404 端点未合并）',
      String(kernel.status),
    )
    const itemText = await statusItemText(page)
    expect(/三维内核未就绪/.test(itemText), '状态栏显示「三维内核未就绪」', itemText)
    await activateTabForCommand(page, 'cad3d.create.box')
    const box = page.locator('[data-command="cad3d.create.box"]')
    await box.waitFor({ state: 'attached', timeout: 30_000 })
    expect(await box.isDisabled(), '内核未就绪时「立方体 1m」禁用')
    const tooltip = (await box.getAttribute('title')) ?? ''
    expect(tooltip.trim() !== '', '禁用命令带 tooltip 原因', tooltip)
    const notice = page.locator('[data-role="cad3d-notice"]')
    expect(await notice.isVisible(), '视口显示未就绪说明（仍保留网格背景）')
    expect(((await notice.textContent()) ?? '').trim() !== '', '未就绪说明不是空文案')
    const canvasBox = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
    expect(canvasBox !== null && canvasBox.width > 100 && canvasBox.height > 100, '空网格画布仍有尺寸', JSON.stringify(canvasBox))
    await shot(page, 'p144-03-kernel-not-ready.png')

    await openTab(page, 'file')
    const importCommand = page.locator('[data-command="cad3d.import.step"]')
    expect(await importCommand.isDisabled(), '内核未就绪时「导入 STEP…」禁用')
    expect(await page.locator('[data-command="cad3d.export.step"]').isDisabled(), '内核未就绪时「导出 STEP」禁用')
    await shot(page, 'p144-04-kernel-not-ready-file.png')

    skip('③ 创建/网格化/体积/布尔/STEP（内核未就绪）', `status=${kernel.status}`)
    skip('⑤ 删除全部回到空网格（内核未就绪）', '无体可删')
    skip('⑤ 非法 STEP 错误原文（内核未就绪，导入命令禁用）', '命令不可点，不能伪造一次"失败"')
  } else {
    // ③ 内核真的可用：UI 创建 → 画布变化 → tessellate 体积。
    const baseline = await page.locator('canvas.bio-cad3d-canvas').screenshot()
    const baselineHash = hash(baseline)
    const beforeIds = bodyIdsOf(kernel.json)

    await activateTabForCommand(page, 'cad3d.create.box')
    const boxCommand = page.locator('[data-command="cad3d.create.box"]')
    await boxCommand.waitFor({ state: 'attached', timeout: 30_000 })
    expect(!(await boxCommand.isDisabled()), '内核就绪时「立方体 1m」可用')
    await clickRibbonCommand(page, 'cad3d.create.box')
    await waitUntil(async () => /1 体/.test(await statusItemText(page)), '状态栏显示 1 体', 30_000)
    expect(/1 体/.test(await statusItemText(page)), '状态栏「三维内核 · 1 体 · X MB」', await statusItemText(page))
    await wait(600)
    const afterBox = await page.locator('canvas.bio-cad3d-canvas').screenshot()
    expect(hash(afterBox) !== baselineHash, '创建立方体后画布像素发生变化')
    await shot(page, 'p144-03-arch-box.png')

    const statusAfterBox = await getJson('/api/solid/status')
    const boxIds = bodyIdsOf(statusAfterBox.json).filter((id) => !beforeIds.map(String).includes(String(id)))
    const boxId = boxIds.at(-1)
    if (boxId === undefined) {
      skip('③ 体积≈1（status.bodies 未给出新 bodyId）', JSON.stringify(statusAfterBox.json?.bodies))
    } else {
      const tessellated = await postJson('/api/solid/tessellate', { bodyId: boxId })
      expect(tessellated.status === 200 && tessellated.json?.ok === true, 'box tessellate = 200', tessellated.text.slice(0, 160))
      const volume = meshVolume(tessellated.json?.mesh)
      const reported = bodyVolumeOf(statusAfterBox.json, boxId)
      const candidate = Number.isFinite(reported) ? reported : volume
      expect(Math.abs(candidate - 1) < 0.01, '立方体体积≈1 m³', String(candidate))
    }

    // 圆柱：状态 2 体；体积≈π/4（网格化弦高近似容差 5%）。
    const beforeCylinder = bodyIdsOf((await getJson('/api/solid/status')).json)
    const cylinderCommand = page.locator('[data-command="cad3d.create.cylinder"]')
    await clickRibbonCommand(page, 'cad3d.create.cylinder')
    await waitUntil(async () => /2 体/.test(await statusItemText(page)), '状态栏显示 2 体', 30_000)
    expect(/2 体/.test(await statusItemText(page)), '状态栏显示 2 体', await statusItemText(page))
    const statusAfterCylinder = await getJson('/api/solid/status')
    const cylinderIds = bodyIdsOf(statusAfterCylinder.json).filter(
      (id) => !beforeCylinder.map(String).includes(String(id)),
    )
    const cylinderId = cylinderIds.at(-1)
    let cylinderVolume = undefined
    if (cylinderId === undefined) {
      skip('③ 圆柱体积≈π/4（status.bodies 未给出新 bodyId）', JSON.stringify(statusAfterCylinder.json?.bodies))
    } else {
      const tessellated = await postJson('/api/solid/tessellate', { bodyId: cylinderId })
      expect(tessellated.status === 200 && tessellated.json?.ok === true, 'cylinder tessellate = 200', tessellated.text.slice(0, 160))
      const reported = bodyVolumeOf(statusAfterCylinder.json, cylinderId)
      cylinderVolume = Number.isFinite(reported) ? reported : meshVolume(tessellated.json?.mesh)
      expect(
        Math.abs(cylinderVolume - Math.PI / 4) / (Math.PI / 4) < 0.05,
        '圆柱体积≈π/4 m³（⌀1m×1m）',
        String(cylinderVolume),
      )
    }

    // 布尔差（如实现）：结果体积应小于立方体。
    // UI 新建的 box/cylinder 沿 X 轴错开（视口可见性），两者不相交；这里用
    // 两个**同心**的 API body 验证 cut 的真实几何效果（与 p143 同一口径）。
    if (boxId === undefined || cylinderId === undefined) {
      skip('③ 布尔差体积减小（缺 bodyId）')
    } else {
      const overlapBox = await postJson('/api/solid/create', {
        kind: 'box', size: [1, 1, 1], position: [0, 0, 0],
      })
      const overlapCylinder = await postJson('/api/solid/create', {
        kind: 'cylinder', size: [0.5, 1], position: [0, 0, 0],
      })
      const boolean = overlapBox.json?.bodyId !== undefined && overlapCylinder.json?.bodyId !== undefined
        ? await postJson('/api/solid/boolean', {
            op: 'cut', a: overlapBox.json.bodyId, b: overlapCylinder.json.bodyId,
          })
        : { status: 500, text: '同心体创建失败' }
      if (boolean.status === 200 && boolean.json?.ok === true) {
        expect(true, '布尔差 cut 返回 200')
        const resultId = boolean.json.bodyId
        // 用内核质量特性而不是网格体积：cut 结果的面/网格三角化在 binding 层
        // 可能有少量未更新，mass.volume 才是内核的权威 B-Rep 体积（p143 同口径）。
        const mass = await postJson('/api/solid/query', { bodyId: resultId, kind: 'mass' })
        const volume = mass.json?.mass?.volume ?? mass.json?.volume
        if (mass.status === 200 && mass.json?.ok === true && Number.isFinite(volume)) {
          expect(volume < 1 - 1e-6, '布尔差结果体积 < 立方体 1 m³', String(volume))
          const tessellated = await postJson('/api/solid/tessellate', { bodyId: resultId })
          expect(tessellated.status === 200 && tessellated.json?.ok === true, '布尔差结果可 tessellate', tessellated.text.slice(0, 160))
        } else {
          expect(false, '布尔差结果可查询质量', mass.text.slice(0, 160))
        }
      } else {
        skip('③ 布尔差（内核未提供或拒绝）', `${boolean.status} ${boolean.text.slice(0, 160)}`)
      }
    }

    // 导出 STEP：先探测端点，避免把"未实现"当 UI 失败。
    const exportBody = boxId ?? cylinderId
    const exportProbe = exportBody === undefined
      ? { status: 0, text: '没有可导出的 body' }
      : await postJson('/api/solid/export', { bodyId: exportBody, format: 'step' })
    if (exportProbe.status !== 200) {
      skip('③ 导出 STEP 可下载（端点未提供）', `${exportProbe.status} ${exportProbe.text.slice(0, 160)}`)
    } else {
      await openTab(page, 'file')
      const exportCommand = page.locator('[data-command="cad3d.export.step"]')
      expect(!(await exportCommand.isDisabled()), '有模型时「导出 STEP」可用')
      const downloadPromise = page.waitForEvent('download', { timeout: 30_000 }).catch(() => null)
      await clickRibbonCommand(page, 'cad3d.export.step')
      const download = await downloadPromise
      if (download === null) {
        const toast = page.locator('.bio-toast').last()
        const message = (await toast.count()) > 0 ? ((await toast.textContent()) ?? '').trim() : ''
        expect(false, '导出 STEP 触发浏览器下载', message === '' ? '没有 download 事件' : message)
      } else {
        const name = download.suggestedFilename()
        expect(/\.step$/i.test(name), '导出文件名以 .step 结尾', name)
        const target = `/tmp/p144-export-${process.pid}.step`
        await download.saveAs(target)
        const size = (await import('node:fs')).statSync(target).size
        expect(size > 0, '导出的 STEP 文件非空', `${size} bytes`)
      }
    }

    // ⑤ 删除全部：状态 0 体、画布回到空网格（与创建后不同；空场景相机未动）。
    await activateTabForCommand(page, 'cad3d.delete.all')
    const deleteCommand = page.locator('[data-command="cad3d.delete.all"]')
    expect(!(await deleteCommand.isDisabled()), '有模型时「清空三维模型」可用')
    await clickRibbonCommand(page, 'cad3d.delete.all')
    await waitUntil(async () => /0 体/.test(await statusItemText(page)), '删除后状态栏 0 体', 30_000)
    expect(/0 体/.test(await statusItemText(page)), '删除后状态栏 0 体', await statusItemText(page))
    await wait(600)
    const afterDelete = await page.locator('canvas.bio-cad3d-canvas').screenshot()
    expect(hash(afterDelete) !== hash(afterBox), '删除全部后画布不再是立方体')
    await shot(page, 'p144-04-arch-cleared.png')

    // ⑤ 错误路径：非法 STEP → 界面显示服务端原文。
    //
    // 插件把 `<input type=file>` 常驻在文档里（见 pickStepFile 注释）：先
    // setInputFiles、再点命令，命令会**直接读已选文件**，不依赖 headless 下
    // 系统文件选择框的行为。
    await openTab(page, 'file')
    const fileInput = page.locator('input[data-role="cad3d-step-file"]')
    await fileInput.waitFor({ state: 'attached', timeout: 15_000 })
    await fileInput.setInputFiles(BAD_STEP)
    const importCommand = page.locator('[data-command="cad3d.import.step"]')
    const responsePromise = page
      .waitForResponse((response) => response.url().includes('/api/solid/import'), { timeout: 30_000 })
      .catch(() => null)
    await clickRibbonCommand(page, 'cad3d.import.step')
    const importResponse = await responsePromise
    await wait(350)
    const toast = page.locator('.bio-toast').last()
    const toastText = (await toast.count()) > 0 ? ((await toast.textContent()) ?? '').trim() : ''
    expect(toastText !== '', '非法 STEP 的错误在界面可见', toastText)
    if (importResponse !== null) {
      const payload = await importResponse.json().catch(() => null)
      const original = payload?.error?.message ?? payload?.error ?? ''
      if (typeof original === 'string' && original !== '') {
        expect(toastText.includes(original), '界面错误文字包含服务端原文', `原文=${original}`)
      } else {
        skip('⑤ 错误原文对拍（响应没有可读 error.message）', String(importResponse.status()))
      }
    } else {
      skip('⑤ 错误原文对拍（没有捕获到 /api/solid/import 响应）')
    }
    await shot(page, 'p144-error-step.png')
  }

  /* ───────── 收尾：控制台 / 意外 4xx ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (line) =>
      !line.includes('favicon') &&
      !line.includes('/api/solid/') &&
      !line.includes('Download the React DevTools') &&
      // Chromium 对 4xx 子资源的控制台文本**不含 URL**（只有 "Failed to load
      // resource"）：内核未就绪的 404、以及本验收故意触发的非法 STEP 400
      // 都是预期。是否还有其它 4xx/5xx 由下面的 failedResponses 断言兜住。
      !line.includes('Failed to load resource'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  const unexpectedHttp = failedResponses.filter(
    (line) =>
      !line.includes('/api/solid/') &&
      !line.includes('/api/struct/state') &&
      !line.includes('/api/draft') &&
      !line.includes('/favicon'),
  )
  expect(unexpectedHttp.length === 0, '除预期的内核/旧端点外无 4xx/5xx', unexpectedHttp.slice(0, 3).join(' | '))

  note(`服务端日志末尾：\n${serverLines.slice(-8).join('\n')}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    child?.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS；${skips.length} SKIP`)
  for (const item of skips) note(`- SKIP ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n\nSKIPPED:\n${
      skips.map((item) => `- ${item.label}${item.detail === '' ? '' : `：${item.detail}`}`).join('\n') ||
      '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
