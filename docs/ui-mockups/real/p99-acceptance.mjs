/**
 * P99 真机验收：支座六自由度可独立设置 + 逐自由度 3D 符号。
 *
 * 用法（仓库根目录，先确认 **5149** 空闲；5150–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p99-acceptance.mjs
 *
 * 演示服务端口 `BIO_P99_PORT`（默认 5149），隔离数据 `/tmp/p99-support-dof-*`；
 * DRAFT_MODULE / FEMRS_MODULE 指向本机构建产物。脚本自起服务、用 Playwright
 * 在真实浏览器里验证：
 *
 *  1. 旧文档（fixed 预设）打开正常、支座符号可见（p99-04-legacy）；
 *  2. 经真实 `/api/struct/restraints` 建 4 个自定义支座：UX+RZ、仅 UZ、
 *     六向全固、固定 UX + 弹簧 UZ；撤销/重做各一步；
 *  3. 3D 逐自由度符号区分箭头 / 环 / 弹簧，HUD 图例出现（p99-02）；
 *  4. 支座对话框六个复选框可独立勾选、手改切到「自定义」、实时摘要更新
 *     （p99-01）；
 *  5. 属性面板 / 模型树显示逐自由度摘要，并可在属性面板编辑复选框
 *     （p99-03）；
 *  6. 求解反力与掩码一致：仅 UZ 的支座 X/Y 反力 ≈ 0、Z 反力非零；
 *     锁定后属性面板应用自由度零写请求；控制台 0 error。
 *
 * 日志：p99-verify-log.txt；说明：p99-acceptance.md
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P99_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p99-support-dof-data'
const WORKSPACE_DIR = '/tmp/p99-support-dof-workspace'
const LOG_PATH = resolve(HERE, 'p99-verify-log.txt')
const WORKSPACE = 'portal-frame'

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
let child = null

function startServer() {
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
      DRAFT_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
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
  return { status: response.status, body }
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(350)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function openViewTab(page) {
  const tab = page.locator('.bio-shell-ribbon-tab[data-tab="view"]')
  if ((await tab.count()) > 0) await tab.first().click()
  await wait(200)
}

async function openModelTab(page) {
  const tab = page.locator('.bio-shell-ribbon-tab[data-tab="model"]')
  if ((await tab.count()) > 0) await tab.first().click()
  await wait(200)
}

/** 支座图层打开（按钮 `aria-pressed=true`）；已开则不点。 */
async function ensureSupports(page) {
  await openViewTab(page)
  const button = page.locator('[data-command="struct.view.supports"]')
  await button.waitFor({ state: 'attached', timeout: 30000 })
  if ((await button.getAttribute('aria-pressed')) !== 'true') {
    await button.click()
    await wait(400)
  }
  await expect(
    (await button.getAttribute('aria-pressed')) === 'true',
    '支座图层已打开（aria-pressed=true）',
  )
}

/** 显示模式切到实体（箭头 / 环 / 螺旋在实体模式最直观）。 */
async function ensureSolid(page) {
  await openViewTab(page)
  const button = page.locator('[data-command="struct.view.display-mode"]')
  await button.waitFor({ state: 'attached', timeout: 30000 })
  const title = (await button.getAttribute('title')) ?? (await button.textContent()) ?? ''
  // 命令标题写"当前是什么"：点线 / 实体。不是实体就点一次切过去。
  if (!title.includes('实体')) {
    await button.click()
    await wait(400)
  }
}

async function zoomFit(page) {
  await openViewTab(page)
  await page.locator('[data-command="struct.view.zoom-fit"]').click()
  await wait(500)
}

/**
 * 相机投影（默认相机方向 = (13,-10,9) → target 的归一化；fit 只沿该方向改距离）。
 *
 * 支座节点用世界坐标点选，误差由 `searchSnap` 的局部扫描吸收。
 */
function makeProjection({ canvasWidth, canvasHeight, center, radius, direction }) {
  const aspect = canvasWidth / Math.max(canvasHeight, 1)
  const fov = (45 * Math.PI) / 180
  const halfVertical = fov / 2
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * aspect)
  const distance =
    Math.max(radius / Math.sin(halfVertical), radius / Math.sin(halfHorizontal)) * 1.2
  const dirLength = Math.hypot(...direction)
  const dir = direction.map((value) => value / dirLength)
  const position = center.map((value, index) => value + dir[index] * distance)
  const forward = dir.map((value) => -value)
  const up = [0, 0, 1]
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const rightRaw = cross(forward, up)
  const rightLength = Math.hypot(...rightRaw)
  const right = rightRaw.map((value) => value / rightLength)
  const trueUp = cross(right, forward)
  const tanHalf = Math.tan(halfVertical)
  return (point) => {
    const relative = point.map((value, index) => value - position[index])
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const depth = dot(relative, forward)
    const ndcX = dot(relative, right) / (depth * tanHalf * aspect)
    const ndcY = dot(relative, trueUp) / (depth * tanHalf)
    return [(ndcX + 1) * 0.5 * canvasWidth, (1 - ndcY) * 0.5 * canvasHeight, depth]
  }
}

async function clickUntilSupportDialog(page, canvasBox, projected) {
  const offsets = []
  for (let radius = 0; radius <= 48; radius += 6) {
    if (radius === 0) {
      offsets.push([0, 0])
      continue
    }
    for (let dx = -radius; dx <= radius; dx += 6) {
      offsets.push([dx, -radius], [dx, radius])
    }
    for (let dy = -radius + 6; dy <= radius - 6; dy += 6) {
      offsets.push([-radius, dy], [radius, dy])
    }
  }
  for (const [dx, dy] of offsets) {
    const x = canvasBox.x + projected[0] + dx
    const y = canvasBox.y + projected[1] + dy
    if (x < canvasBox.x + 4 || y < canvasBox.y + 4) continue
    if (x > canvasBox.x + canvasBox.width - 4 || y > canvasBox.y + canvasBox.height - 4) continue
    await page.mouse.click(x, y)
    await wait(60)
    const visible = await page
      .locator('.bio-vdraw-dialog', { hasText: '新建支座' })
      .evaluateAll((elements) => elements.some((element) => element.offsetParent !== null))
      .catch(() => false)
    if (visible) return { x, y }
  }
  return null
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0

try {
  try {
    const probe = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
    if (probe.ok) throw new Error(`端口已被占用：${BASE}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  for (const directory of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  }

  child = startServer()
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
  note(`演示服务就绪 ${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  const restraintPosts = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })
  page.on('request', (request) => {
    if (request.url().includes('/api/struct/restraints') && request.method() === 'POST') {
      restraintPosts.push(request.postData() ?? '')
    }
  })

  const loadWorkspace = async () => {
    const stateLoaded = page.waitForResponse(
      (response) => response.url().includes('/api/struct/state') && response.status() === 200,
      { timeout: 90000 },
    )
    await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
    await stateLoaded
    await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
    await wait(1800)
  }

  await loadWorkspace()

  // ── 1. 旧文档（fixed）打开正常 + 旧支座符号 ─────────────────
  const legacyState = await api(`api/state?workspace=${WORKSPACE}`)
  expect(legacyState.status === 200, '旧 fixed 文档 /api/state 200', String(legacyState.status))
  const legacySupports = legacyState.body?.projectDocument?.supports ?? []
  expect(
    legacySupports.length === 2 && legacySupports.every((support) => support.preset === 'fixed'),
    '旧文档仍是 2 个 fixed 支座（未被迁移改写）',
    JSON.stringify(legacySupports.map((support) => support.preset)),
  )
  await ensureSupports(page)
  await ensureSolid(page)
  await zoomFit(page)
  await shot(page, 'p99-04-legacy.png')

  // ── 2. 4 个自定义支座（真实 API）──────────────────────────
  const update8 = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: 8, patch: { preset: 'custom', fixed: 0b101111 } }),
  })
  expect(update8.status === 200, '更新支座 #8 → 自定义 UX+UY+UZ+RX+RZ', JSON.stringify(update8.body))
  const update9 = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({ action: 'update', id: 9, patch: { preset: 'custom', fixed: 0b000100 } }),
  })
  expect(update9.status === 200, '更新支座 #9 → 自定义 仅 UZ', JSON.stringify(update9.body))

  const createAll = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      support: { member: 2, end: 'i', preset: 'custom', fixed: 0b111111 },
    }),
  })
  expect(createAll.status === 200, '新建六向全固自定义支座（构件 2 i 端）', JSON.stringify(createAll.body))
  const allFixedId = Number(createAll.body?.id)

  const createMixed = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      support: {
        member: 3,
        end: 'j',
        preset: 'custom',
        fixed: 0b000001,
        springs: [0, 0, 1e6, 0, 0, 0],
      },
    }),
  })
  expect(
    createMixed.status === 200,
    '新建混合支座：固定 UX + 弹簧 UZ（构件 3 j 端）',
    JSON.stringify(createMixed.body),
  )
  const mixedId = Number(createMixed.body?.id)

  // 校验错误可读：custom 缺掩码 / 同自由度固定+弹簧。
  const missingMask = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({ action: 'create', support: { member: 2, end: 'j', preset: 'custom' } }),
  })
  expect(
    missingMask.status === 422 && /fixed|掩码/.test(JSON.stringify(missingMask.body)),
    'custom 缺 fixed → 422 可读错误',
    JSON.stringify(missingMask.body),
  )
  const conflict = await api('api/struct/restraints', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      support: {
        member: 2,
        end: 'j',
        preset: 'custom',
        fixed: 0b000001,
        springs: [1e6, 0, 0, 0, 0, 0],
      },
    }),
  })
  expect(
    conflict.status === 422 && /既约束又加弹簧|conflict|自由度/.test(JSON.stringify(conflict.body)),
    '同自由度固定+弹簧 → 422 可读错误',
    JSON.stringify(conflict.body),
  )

  // 撤销 / 重做各一步（新建混合支座那一步）。
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  const afterUndo = await api(`api/state?workspace=${WORKSPACE}`)
  const undoCount = (afterUndo.body?.projectDocument?.supports ?? []).length
  expect(undo.status === 200 && undoCount === 3, '撤销一步：4 → 3 个支座', String(undoCount))
  const redo = await api('api/struct/redo', { method: 'POST', body: '{}' })
  const afterRedo = await api(`api/state?workspace=${WORKSPACE}`)
  const redoCount = (afterRedo.body?.projectDocument?.supports ?? []).length
  expect(redo.status === 200 && redoCount === 4, '重做一步：3 → 4 个支座', String(redoCount))

  // 重新载入，让视口拉取编辑后的几何。
  await loadWorkspace()
  await ensureSupports(page)
  await ensureSolid(page)
  await zoomFit(page)

  // ── 3. 3D 符号 + HUD 图例 ─────────────────────────────────
  const hudText = await page.locator('.bio-viewport-hud').textContent()
  expect(
    hudText.includes('支座自由度') && hudText.includes('箭头=平动固定') && hudText.includes('锯齿=弹簧'),
    'HUD 显示支座图例（箭头 / 环 / 锯齿 + 轴名）',
    hudText.slice(0, 120),
  )
  const canvas = page.locator('.bio-viewport canvas').first()
  const canvasBox = await canvas.boundingBox()
  expect(
    canvasBox !== null && canvasBox.width > 400 && canvasBox.height > 300,
    '画布尺寸可判定',
    JSON.stringify(canvasBox),
  )
  // 放大一点让箭头 / 环 / 螺旋的轴色与形状可辨认（fit 后全模型偏小）。
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
  await page.mouse.wheel(0, -260)
  await wait(500)
  await shot(page, 'p99-02-support-symbols.png')

  // 重新载入恢复 fit 相机（对话框点选用 fit 后的投影计算）。
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)
  await ensureSupports(page)

  // ── 4. 支座对话框：六复选框 / 手改切自定义 / 实时摘要 ───────
  await openModelTab(page)
  await page.locator('[data-command="struct.model.support"]').click()
  await wait(300)
  // 用 4 个支座节点中的一个做投影目标；实体包围盒已知（portal-frame）。
  const projection = makeProjection({
    canvasWidth: canvasBox.width,
    canvasHeight: canvasBox.height,
    center: [3, 0, 2.05],
    radius: 3.92,
    direction: [10, -10, 7],
  })
  const candidateNodes = [
    [0, 0, 0],
    [6, 0, 0],
    [0, 0, 4],
    [6, 0, 4],
    [3, 0, 4],
  ]
  let clicked = null
  for (const node of candidateNodes) {
    const projected = projection(node)
    if (projected[2] <= 0) continue
    clicked = await clickUntilSupportDialog(page, canvasBox, projected)
    if (clicked !== null) break
  }
  expect(clicked !== null, '点画模式点中已有支座端点并弹出「新建支座」对话框', JSON.stringify(clicked))
  await wait(300)
  const dialog = page.locator('.bio-vdraw-dialog', { hasText: '新建支座' }).first()
  expect((await dialog.count()) > 0, '支座对话框可见')
  const presetSelect = dialog.locator('select')
  expect((await presetSelect.locator('option').count()) === 6, '预设下拉含 6 项（含「自定义」）')
  await presetSelect.selectOption('custom')
  const dofBoxes = dialog.locator('input[type="checkbox"]')
  expect((await dofBoxes.count()) === 6, '六个自由度复选框可编辑')
  const summary = dialog.locator('.bio-support-dof-summary')
  expect((await summary.textContent()).includes('固定：UX UY UZ RX RY RZ'), '打开时摘要 = 全固定')
  // 取消 UY、UZ：勾选独立生效、摘要实时更新。
  await dofBoxes.nth(1).uncheck()
  await dofBoxes.nth(2).uncheck()
  const summaryAfter = await summary.textContent()
  expect(
    summaryAfter.includes('自由：UY UZ') && summaryAfter.includes('固定：UX RX RY RZ'),
    '取消 UY/UZ：摘要实时显示固定 / 自由',
    summaryAfter,
  )
  expect((await presetSelect.inputValue()) === 'custom', '手动改动后预设保持「自定义」')
  await shot(page, 'p99-01-support-dof-dialog.png')
  await dialog.locator('button', { hasText: '取消' }).click()
  await wait(200)
  await page.keyboard.press('Escape')
  await wait(300)

  // ── 5. 求解：反力与掩码一致 ──────────────────────────────
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(solved.status === 200, '求解成功（/api/solve 200）', String(solved.status))
  const cases = solved.body?.cases ?? {}
  const caseResult =
    Object.values(cases).find((item) => item?.name === '恒载') ??
    Object.values(cases)[0]
  const reactions = Array.from(caseResult?.reactions ?? [])
  expect(reactions.length >= 24, '反力表按结点 × 6 给出', `length=${reactions.length}`)
  const groups = []
  for (let index = 0; index + 5 < reactions.length; index += 6) {
    groups.push(reactions.slice(index, index + 6))
  }
  const nearZero = (value) => Math.abs(value) < 1e-3
  const uzOnly = groups.find(
    (group) => nearZero(group[0]) && nearZero(group[1]) && Math.abs(group[2]) > 1,
  )
  expect(
    uzOnly !== undefined,
    '仅 UZ 的支座：X/Y 反力 ≈ 0、Z 反力非零（掩码一致性）',
    JSON.stringify(groups),
  )
  // 恒载工况没有水平荷载，ΣRx 必为 0；水平平衡要用风载工况验证。
  const windResult = Object.values(cases).find((item) => item?.name === '风载')
  const windReactions = Array.from(windResult?.reactions ?? [])
  const windGroups = []
  for (let index = 0; index + 5 < windReactions.length; index += 6) {
    windGroups.push(windReactions.slice(index, index + 6))
  }
  const windSumFx = windGroups.reduce((sum, group) => sum + group[0], 0)
  expect(
    windResult !== undefined && Math.abs(windSumFx + 30000) < 1,
    '风载工况 ΣRx = −30 kN（水平荷载只由固定 UX 的支座承担）',
    String(windSumFx),
  )

  // ── 6. 属性面板 / 模型树摘要 + 编辑 + 锁定零请求 ──────────
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)
  await ensureSupports(page)
  await zoomFit(page)
  // 属性面板：选中混合支座（固定 UX + 弹簧 UZ）。
  const row = page.locator(`[data-item-kind="support"][data-item-id="${mixedId}"]`).first()
  if ((await row.count()) === 0) {
    const groupHeader = page.locator('[data-group-header="supports"]').first()
    if ((await groupHeader.count()) > 0) await groupHeader.click()
    await wait(300)
  }
  await page.locator(`[data-item-kind="support"][data-item-id="${mixedId}"]`).first().click()
  await wait(600)
  const treeText = await page.locator('.bio-model-tree, .bio-tree').first().textContent()
  expect(/1\/6/.test(treeText) && /6\/6/.test(treeText), '模型树显示固定数 / 总数（窄列可读）', '')
  const propertiesText = await page.locator('.bio-properties').textContent()
  expect(propertiesText.includes('自定义'), '属性面板显示预设「自定义」')
  expect(propertiesText.includes('UX') && propertiesText.includes('弹簧自由度'), '属性面板显示固定自由度与弹簧自由度')
  const allFixedRow = page.locator(`[data-item-kind="support"][data-item-id="${allFixedId}"]`).first()
  if ((await allFixedRow.count()) > 0) {
    await allFixedRow.click()
    await wait(500)
    const allText = await page.locator('.bio-properties').textContent()
    expect(allText.includes('uX') && allText.includes('θZ'), '六向全固支座属性显示 6/6 自由度（uX…θZ）')
    await page.locator(`[data-item-kind="support"][data-item-id="${mixedId}"]`).first().click()
    await wait(500)
  }
  await shot(page, 'p99-03-support-summary.png')

  // 锁定：属性面板改复选框 + 应用 → 零写请求、状态给可读原因。
  await openModelTab(page)
  const lockButton = page.locator('[data-command="struct.model.toggle-lock"]')
  if ((await lockButton.count()) > 0) {
    await lockButton.click()
    await wait(400)
  }
  const beforeLockedPosts = restraintPosts.length
  const dofEdits = page.locator('[data-role="support-dofs"] input[type="checkbox"]')
  if ((await dofEdits.count()) > 0) {
    await dofEdits.first().uncheck()
    await page.locator('[data-action="apply-support-dofs"]').click()
    await wait(600)
  }
  expect(
    restraintPosts.length === beforeLockedPosts,
    '锁定后属性面板应用自由度零写请求',
    `before=${beforeLockedPosts}, after=${restraintPosts.length}`,
  )
  const lockStatus = await page.locator('[data-role="support-dofs-status"]').textContent().catch(() => '')
  expect(/锁定/.test(lockStatus), '锁定后给出可读原因（不是静默失败）', lockStatus)

  expect(consoleErrors.length === 0, '控制台 0 error', consoleErrors.join(' | ').slice(0, 300))
  expect(httpErrors.length === 0, '无意外 4xx/5xx', httpErrors.join(' | ').slice(0, 300))
} catch (error) {
  exitCode = 1
  note(`FAIL 验收中断：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack !== undefined) note(error.stack)
} finally {
  const failed = checks.filter((check) => !check.pass)
  note('')
  note(`汇总：${checks.length - failed.length}/${checks.length} 通过`)
  for (const check of failed) note(`FAILED：${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  if (serverLines.length > 0) {
    note('')
    note('服务端日志（末尾 40 行）：')
    for (const line of serverLines.slice(-40)) note(line)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await browser?.close()
  } catch {
    // 浏览器已关闭
  }
  await stopServer(child)
  if (failed.length > 0 || exitCode !== 0) process.exitCode = 1
}
