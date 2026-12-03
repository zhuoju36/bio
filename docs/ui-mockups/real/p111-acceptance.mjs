/**
 * P111 真机验收：**DXF 导入（P6.1，ADR-0031）**——线 → 框架 / 连接，两步声明 +
 * 预览 + 一次撤销 + 求解。
 *
 * 用法（仓库根目录；默认端口 **5189**，与 5150–5186 的并行任务不冲突）：
 *
 *   node docs/ui-mockups/real/p111-acceptance.mjs
 *
 * 脚本自起服务（隔离 `/tmp/p111-dxf-*` 数据目录），用 `draft_io.write_dxf` 生成
 * mm 单位的 DXF 夹具（4 梁 + 2 柱 + 1 圆 + 1 闭合多段线 + 重复线 + 相差 0.5 mm
 * 的端点 + 1 条连接 + 文字/点），然后：
 *
 *  1. 真实 HTTP：preview 计数 / 按层统计 / skipped 分类 / 吸附 / 去重 / 弦高；
 *     preview 不写；坏 base64、超限、锁定、候选文档校验失败都拒绝且不改文档；
 *  2. 真浏览器：文件页「导入 DXF…」→ 读取图层表 → 设置映射 → 预览 → 确认导入，
 *     模型树出现 26 根框架 + 1 条连接（截图 p111-01 / 02 / 03）；
 *  3. 一次撤销恢复原状（4 构件、连接键消失）；截图 p111-04；
 *  4. 再导入一次（只映射梁 / 柱 / 连接）→ 加支座 + 荷载 → 求解成功；截图 p111-05；
 *  5. 第二台**没有 DXF_MODULE** 的服务照常启动（struct 不依赖它），导入端点 503；
 *  6. 浏览器控制台 0 非预期 error、页面无意外 4xx/5xx。
 *
 * 日志：`p111-verify-log.txt`（逐项 PASS/FAIL + 服务端日志末尾）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P111_PORT ?? 5189)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p111-dxf-data'
const WORKSPACE_DIR = '/tmp/p111-dxf-workspace'
const NO_MODULE_DATA_DIR = '/tmp/p111-dxf-nomodule-data'
const NO_MODULE_WORKSPACE_DIR = '/tmp/p111-dxf-nomodule-workspace'
const LOG_PATH = resolve(HERE, 'p111-verify-log.txt')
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

/* ─────────────────────────── DXF 夹具 ─────────────────────────── */

const require = createRequire(import.meta.url)

/**
 * 生成 mm 单位的 DXF 夹具（`draft_io.write_dxf`，与生产读取同一条链路）：
 *
 * - BEAM（4 根梁，组成 6 m × 4 m 平面刚架的两条横梁 + 重复线 + 0.5 mm 偏移线）；
 * - COLUMN（2 根柱，平面门架的两条竖边）；
 * - CIRCLE（1 个圆，r = 500 mm，验证 16 段离散）；
 * - POLY（1 条闭合多段线，验证闭合段）；
 * - LINK（1 条连接，F–E，转动刚度 1e6 N·m/rad）；
 * - TEXT（1 条文字 + BEAM 上的 1 个 POINT，验证 skipped 分类）。
 *
 * 结构放在 x = 20…26 m，避开演示夹具的门式刚架（0…6 m），两者互不干扰。
 */
function buildFixture() {
  const draftIo = require(DRAFT_MODULE)
  const entities = [
    // 4 梁：A-E、E-B、D-F、F-C（A/B 为柱脚，D/C 为柱顶，E/F 为跨中）
    { kind: 'line', layer: 'BEAM', points: [20000, 0, 23000, 0] },
    { kind: 'line', layer: 'BEAM', points: [23000, 0, 26000, 0] },
    { kind: 'line', layer: 'BEAM', points: [20000, 4000, 23000, 4000] },
    { kind: 'line', layer: 'BEAM', points: [23000, 4000, 26000, 4000] },
    // 与第三根完全重复的一条线 → 应被去重（duplicates +1）
    { kind: 'line', layer: 'BEAM', points: [20000, 4000, 23000, 4000] },
    // 端点比 A / E 偏 0.5 mm / 0.2 mm → 应被吸附，吸附后与第一根重复（duplicates +1）
    { kind: 'line', layer: 'BEAM', points: [20000, 0.5, 23000, -0.2] },
    // BEAM 图层上的点：目标为框架，但不产生构件 → kind-unsupported
    { kind: 'point', layer: 'BEAM', points: [20000, 0] },
    // 2 柱
    { kind: 'line', layer: 'COLUMN', points: [20000, 0, 20000, 4000] },
    { kind: 'line', layer: 'COLUMN', points: [26000, 0, 26000, 4000] },
    // 1 圆（r = 0.5 m，16 段）
    { kind: 'circle', layer: 'CIRCLE', points: [25000, 2000, 500] },
    // 1 闭合多段线（重复首顶点 = 闭合段）
    {
      kind: 'polyline',
      layer: 'POLY',
      points: [27000, 0, 29000, 0, 29000, 2000, 27000, 2000, 27000, 0],
    },
    // 1 条连接（F–E），转动刚度 1e6 N·m/rad
    { kind: 'line', layer: 'LINK', points: [23000, 4000, 23000, 0] },
    // 文字（图层映射为忽略）
    { kind: 'text', layer: 'TEXT', points: [20000, 4500], text: 'P111 DXF' },
  ]
  const bytes = draftIo.write_dxf(
    JSON.stringify({
      layers: ['0', 'BEAM', 'COLUMN', 'CIRCLE', 'POLY', 'LINK', 'TEXT'],
      entities,
    }),
  )
  return { bytes: Buffer.from(bytes), entities: entities.length }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
const children = []

function startServer({ port, dataDir, workspaceDir, withDxfModule }) {
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
  }
  if (withDxfModule) {
    env.DXF_MODULE = DRAFT_MODULE
    env.DRAFT_MODULE = DRAFT_MODULE
  } else {
    delete env.DXF_MODULE
    delete env.DRAFT_MODULE
    delete env.BIO_DRAFT_MODULE
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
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
  if (proc === null || proc === undefined || proc.exitCode !== null) return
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

async function api(path, options = {}, port = PORT) {
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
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

async function openFileTab(page) {
  const tab = page.locator('.bio-shell-ribbon-tab[data-tab="file"]')
  await tab.waitFor({ state: 'attached', timeout: 60000 })
  await tab.first().click()
  await wait(250)
}

async function reloadPage(page) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0

try {
  // 端口占用预检：抢到别人的实例会让整轮验收失真。
  try {
    const probe = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
    if (probe.ok) throw new Error(`端口已被占用：${BASE}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  for (const directory of [DATA_DIR, WORKSPACE_DIR, NO_MODULE_DATA_DIR, NO_MODULE_WORKSPACE_DIR]) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  }

  const fixture = buildFixture()
  const base64 = fixture.bytes.toString('base64')
  note(`夹具：${fixture.entities} 个图元，${fixture.bytes.length} 字节（mm 单位，draft_io.write_dxf 生成）`)
  expect(fixture.bytes.length > 1000, 'DXF 夹具已由 draft_io.write_dxf 生成', `${fixture.bytes.length} B`)

  const mainServer = startServer({
    port: PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
    withDxfModule: true,
  })
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
  note(`演示服务就绪 ${BASE}`)

  // ── 0. 打开工作区文档 ────────────────────────────────────────
  const stateProbe = await api(`api/state?workspace=${WORKSPACE}`)
  expect(stateProbe.status === 200, 'GET /api/state 200', String(stateProbe.status))
  const fixtureDocument = stateProbe.body?.projectDocument
  expect(
    Array.isArray(fixtureDocument?.members) && fixtureDocument.members.length === 4,
    '投影夹具是 4 构件的门式刚架',
    String(fixtureDocument?.members?.length),
  )
  const sectionId = fixtureDocument.frameSections[0].id
  const materialId = fixtureDocument.materials[0].id
  const patternId = fixtureDocument.patterns[0].id
  note(`文档定义：截面 #${sectionId}、材料 #${materialId}、荷载样式 #${patternId}`)
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: fixtureDocument, workspace: WORKSPACE }),
  })
  expect(opened.status === 200 && opened.body?.ok === true, 'POST /api/struct/open 打开门式刚架')

  const rulesOf = (layers) => ({
    units: 'mm',
    snapTolerance: 0.001,
    arcSegments: 16,
    layers,
  })
  const PHASE_A_RULES = rulesOf({
    BEAM: { target: 'frame', zOffset: 0, sectionId, materialId },
    COLUMN: { target: 'frame', zOffset: 0, sectionId, materialId },
    CIRCLE: { target: 'frame', zOffset: 0, sectionId, materialId },
    POLY: { target: 'frame', zOffset: 0, sectionId, materialId },
    LINK: { target: 'link', zOffset: 0, stiffness: [0, 0, 0, 0, 0, 1e6] },
    TEXT: { target: 'ignore', zOffset: 0 },
  })
  const PHASE_B_RULES = rulesOf({
    BEAM: { target: 'frame', zOffset: 0, sectionId, materialId },
    COLUMN: { target: 'frame', zOffset: 0, sectionId, materialId },
    CIRCLE: { target: 'ignore', zOffset: 0 },
    POLY: { target: 'ignore', zOffset: 0 },
    LINK: { target: 'link', zOffset: 0, stiffness: [0, 0, 0, 0, 0, 1e6] },
    TEXT: { target: 'ignore', zOffset: 0 },
  })
  const envelope = (action, rules) =>
    JSON.stringify({
      action,
      file: { name: 'p111-plan.dxf', dataBase64: base64 },
      rules,
    })

  // ── 1. 预览：计数 / 按层 / 跳过分类 / 吸附 / 去重 / 弦高 ──────
  const preview = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('preview', PHASE_A_RULES),
  })
  expect(preview.status === 200, 'preview 200', String(preview.status))
  const previewReport = preview.body?.report
  expect(previewReport?.frames === 26, '预览：框架 26 根（4 梁 + 2 柱 + 16 圆段 + 4 闭合多段线段）', String(previewReport?.frames))
  expect(previewReport?.links === 1, '预览：连接 1 条', String(previewReport?.links))
  expect(previewReport?.entities === 13, '预览：图纸图元 13 个', String(previewReport?.entities))
  expect(previewReport?.snapPairs === 2, '预览：吸附 2 对（0.5 mm / 0.2 mm 的端点）', String(previewReport?.snapPairs))
  expect(previewReport?.duplicates === 2, '预览：去重 2 段（完全重复线 + 吸附后重复线）', String(previewReport?.duplicates))
  expect(previewReport?.skippedTotal === 2, '预览：跳过 2 个图元（点 + 文字）', String(previewReport?.skippedTotal))
  expect(
    Math.abs(previewReport.maxChordHeight - 0.5 * (1 - Math.cos(Math.PI / 16))) < 1e-9,
    '预览：最大弦高误差 = r(1−cos(π/16)) ≈ 0.009607 m',
    String(previewReport.maxChordHeight),
  )
  const layerOf = (name) => previewReport.layers.find((layer) => layer.name === name)
  expect(layerOf('BEAM')?.frames === 4 && layerOf('BEAM')?.entities === 7, '按层：BEAM 7 图元 → 4 框架', JSON.stringify(layerOf('BEAM')))
  expect(layerOf('BEAM')?.duplicates === 2, '按层：BEAM 去重 2 段')
  expect(layerOf('COLUMN')?.frames === 2, '按层：COLUMN 2 框架')
  expect(layerOf('CIRCLE')?.frames === 16, '按层：CIRCLE 1 圆 → 16 框架')
  expect(layerOf('POLY')?.frames === 4, '按层：POLY 闭合多段线 → 4 框架（含闭合段）')
  expect(layerOf('LINK')?.links === 1, '按层：LINK 1 连接')
  expect(layerOf('TEXT')?.skipped === 1 && layerOf('TEXT')?.target === 'ignore', '按层：TEXT 显式忽略并计跳过')
  const skipCodes = (previewReport.skipped ?? []).map((group) => group.code)
  expect(
    skipCodes.includes('kind-unsupported') && skipCodes.includes('layer-ignored'),
    'skipped 分类含 kind-unsupported / layer-ignored',
    skipCodes.join(','),
  )
  const skipGroup = previewReport.skipped.find((group) => group.code === 'kind-unsupported')
  expect(
    skipGroup !== undefined && skipGroup.count === 1 && skipGroup.layers.includes('BEAM') && skipGroup.reason.length > 0,
    'skipped 明细带图层、原始类型与可操作原因',
    JSON.stringify(skipGroup),
  )
  expect(
    Array.isArray(previewReport.notes) && previewReport.notes.some((entry) => entry.includes('真实 Z')),
    'notes 说明标高来源（真实 Z / 图层 zOffset）',
  )
  const afterPreview = await api(`api/state?workspace=${WORKSPACE}`)
  expect(
    afterPreview.body?.projectDocument?.members?.length === 4 &&
      afterPreview.body?.projectDocument?.members?.filter((member) => member.kind === 'link').length === 0,
    'preview 只算不写（文档仍 4 构件、0 连接）',
    `${afterPreview.body?.projectDocument?.members?.length}/${afterPreview.body?.projectDocument?.members?.filter((member) => member.kind === 'link').length}`,
  )

  // ── 2. 拒绝路径：坏 base64 / 超限 / 锁定 / 候选校验失败 ─────────
  const badBase64 = await api('api/struct/import-dxf', {
    method: 'POST',
    body: JSON.stringify({ action: 'preview', file: { name: 'x.dxf', dataBase64: '@@@' }, rules: PHASE_A_RULES }),
  })
  expect(
    badBase64.status === 400 && badBase64.body?.error?.code === 'dxf-file-base64-invalid',
    '坏 base64 → 400 dxf-file-base64-invalid',
    String(badBase64.status),
  )
  const oversized = 'A'.repeat(Math.ceil((20 * 1024 * 1024 * 4) / 3) + 64)
  const tooLarge = await api('api/struct/import-dxf', {
    method: 'POST',
    body: JSON.stringify({ action: 'preview', file: { name: 'big.dxf', dataBase64: oversized }, rules: PHASE_A_RULES }),
  })
  expect(tooLarge.status === 413, '超过 20 MB → 413', String(tooLarge.status))

  const lock = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: true }) })
  expect(lock.status === 200, '锁定模型 200', String(lock.status))
  const lockedApply = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', PHASE_A_RULES),
  })
  expect(
    lockedApply.status === 422 && lockedApply.body?.error?.code === 'model-locked',
    '锁定态 apply → 422 model-locked',
    String(lockedApply.status),
  )
  expect(/解锁/.test(lockedApply.body?.error?.message ?? ''), '锁定拒绝文案给解锁指引')
  const lockedPreview = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('preview', PHASE_A_RULES),
  })
  expect(lockedPreview.status === 200, '锁定态 preview 仍可用（只读）', String(lockedPreview.status))
  const unlock = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  expect(unlock.status === 200, '解锁 200', String(unlock.status))

  const badSection = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', rulesOf({
      BEAM: { target: 'frame', zOffset: 0, sectionId: 9999, materialId },
    })),
  })
  expect(
    badSection.status === 422 && badSection.body?.error?.code === 'dxf-candidate-invalid',
    '候选文档校验失败 → 422 dxf-candidate-invalid',
    String(badSection.status),
  )
  expect(
    (badSection.body?.issues ?? []).some((issue) => /(^|-)section-missing$/.test(String(issue.code))),
    '候选失败列出 section-missing（可操作）',
  )
  const nothing = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', rulesOf({ TEXT: { target: 'ignore', zOffset: 0 } })),
  })
  expect(
    nothing.status === 422 && nothing.body?.error?.code === 'dxf-nothing-to-import',
    '没有可导入内容 → 422 dxf-nothing-to-import',
    String(nothing.status),
  )
  const afterRejects = await api(`api/state?workspace=${WORKSPACE}`)
  expect(
    afterRejects.body?.projectDocument?.members?.length === 4,
    '所有拒绝路径都没有写文档（仍 4 构件）',
    String(afterRejects.body?.projectDocument?.members?.length),
  )

  // ── 3. 真浏览器：文件页命令 → 图层映射 → 预览 → 确认导入 ──────
  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)

  await openFileTab(page)
  const dxfCommand = page.locator('[data-command="struct.file.import-dxf"]')
  await dxfCommand.waitFor({ state: 'attached', timeout: 60000 })
  expect((await dxfCommand.count()) === 1, '文件页出现「导入 DXF…」命令')
  await dxfCommand.click()
  await wait(400)

  const dialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.dxf-import"]')
  const dxfRoot = dialog.locator('.bio-dxf-dialog')
  await dxfRoot.waitFor({ state: 'visible', timeout: 30000 })
  expect((await dxfRoot.count()) === 1, 'DXF 导入对话框已打开')

  const fileInput = dialog.locator('input[data-role="dxf-file"]')
  expect((await fileInput.count()) === 1, '对话框内有 .dxf 文件选择器')
  await fileInput.setInputFiles({
    name: 'p111-plan.dxf',
    mimeType: 'application/dxf',
    buffer: fixture.bytes,
  })
  await waitUntil(async () => (await dialog.locator('tr[data-layer]').count()) === 7, '图层表读取完成', 30000)
  expect((await dialog.locator('tr[data-layer]').count()) === 7, '图层表列出图纸的 7 个图层')
  expect(
    /已读取 7 个图层/.test(await dialog.locator('[data-role="dxf-status"]').textContent()),
    '状态行说明已读取图层表',
  )

  /** 设置一个图层的映射（每次改动会重建行，所以逐行重新取 locator）。 */
  async function setLayer(layer, { target, zOffset, section, material, stiffness }) {
    const row = () => dialog.locator(`tr[data-layer="${layer}"]`)
    await row().locator('select[data-role="dxf-target"]').selectOption(target)
    await wait(120)
    if (zOffset !== undefined) {
      // P6.2 起标高列是「标高偏移」（zOffset），不再是 P6.1 的绝对标高 z。
      await row().locator('input[data-role="dxf-z"]').fill(String(zOffset))
      await wait(60)
    }
    if (section !== undefined) {
      await row().locator('select[data-role="dxf-section"]').selectOption(String(section))
      await wait(60)
    }
    if (material !== undefined) {
      await row().locator('select[data-role="dxf-material"]').selectOption(String(material))
      await wait(60)
    }
    if (stiffness !== undefined) {
      await row().locator('input[data-role="dxf-stiffness"]').fill(stiffness)
      await wait(60)
    }
  }

  await setLayer('BEAM', { target: 'frame', zOffset: 0, section: sectionId, material: materialId })
  await setLayer('COLUMN', { target: 'frame', zOffset: 0, section: sectionId, material: materialId })
  await setLayer('CIRCLE', { target: 'frame', zOffset: 0, section: sectionId, material: materialId })
  await setLayer('POLY', { target: 'frame', zOffset: 0, section: sectionId, material: materialId })
  await setLayer('LINK', { target: 'link', zOffset: 0, stiffness: '0,0,0,0,0,1e6' })
  await setLayer('TEXT', { target: 'ignore' })
  expect(
    (await dialog.locator('tr[data-layer="BEAM"] select[data-role="dxf-target"]').inputValue()) === 'frame',
    '图层映射：BEAM → 框架（下拉保持选中）',
  )
  expect(
    (await dialog.locator('tr[data-layer="LINK"] input[data-role="dxf-stiffness"]').isEnabled()) === true,
    '图层映射：LINK → 连接后刚度输入可用',
  )
  const sectionOptions = await dialog.locator('tr[data-layer="BEAM"] select[data-role="dxf-section"] option').count()
  expect(sectionOptions >= 3, '截面下拉候选取自文档已有定义（未指定 + 2 个截面）', String(sectionOptions))

  const confirmButton = dialog.locator('[data-dxf-action="dxf-confirm"]')
  expect((await confirmButton.isDisabled()) === true, '未预览时「确认导入」禁用')
  await shot(page, 'p111-01-dxf-layer-mapping.png')

  await dialog.locator('[data-dxf-action="dxf-preview"]').click()
  await waitUntil(
    async () => /框架 26/.test(await dialog.locator('[data-role="dxf-report"]').textContent()),
    '预览报告出现',
    30000,
  )
  const reportText = await dialog.locator('[data-role="dxf-report"]').textContent()
  expect(/框架 26/.test(reportText), '对话框预览：框架 26')
  expect(/连接 1/.test(reportText), '对话框预览：连接 1')
  expect(/吸附 2 对/.test(reportText), '对话框预览：吸附 2 对')
  expect(/重复 2/.test(reportText), '对话框预览：重复 2')
  expect(/layer-ignored/.test(reportText) && /kind-unsupported/.test(reportText), '对话框预览：skipped 分类可见')
  expect(/弦高误差/.test(reportText), '对话框预览：显示最大弦高误差')
  // P6.2 起标高说明换成"真实 Z + 图层 zOffset"的口径（P6.1 的"不含真实 Z"已不成立）。
  expect(/真实 Z/.test(reportText), '对话框预览：显示标高来源（真实 Z / zOffset）说明')
  expect((await confirmButton.isDisabled()) === false, '预览后「确认导入」可用')
  await shot(page, 'p111-02-dxf-preview-report.png')

  await confirmButton.click()
  await waitUntil(async () => (await dxfRoot.count()) === 0, '导入后对话框关闭', 30000)
  await wait(1500)
  const afterApply = await api(`api/state?workspace=${WORKSPACE}`)
  // `/api/state.projectDocument` 是 v7：几何从 `joints` 读，连接是 `kind:'link'` 构件。
  const afterApplyDocument = afterApply.body?.projectDocument
  const afterApplyCoords = new Map(
    (afterApplyDocument?.joints ?? []).map((joint) => [joint.id, joint.coords]),
  )
  const pointsOfMember = (member) => (member?.joints ?? []).map((id) => afterApplyCoords.get(id))
  const afterApplyMembers = afterApplyDocument?.members ?? []
  expect(
    afterApplyMembers.length === 31,
    '浏览器确认导入后：4 + 26 + 1 连接 = 31 构件',
    String(afterApplyMembers.length),
  )
  const afterApplyLinks = afterApplyMembers.filter((member) => member.kind === 'link')
  expect(afterApplyLinks.length === 1, '浏览器确认导入后：1 条连接')
  const imported = afterApplyMembers.filter((member) => member.kind === 'frame' && member.id > 4)
  expect(imported.length === 26, '新增构件 id 连续分配（26 根）', String(imported.length))
  const beamF1 = imported.find((member) => member.name === 'BEAM-F1')
  const beamF1Points = pointsOfMember(beamF1)
  expect(
    beamF1 !== undefined &&
      Math.abs(beamF1Points[0][0] - 20) < 1e-6 &&
      Math.abs(beamF1Points[0][1] - 0) < 1e-6 &&
      Math.abs(beamF1Points[0][2] - 0) < 1e-6 &&
      Math.abs(beamF1Points[1][0] - 23) < 1e-6,
    '坐标精确到 1e-6 m：BEAM-F1 = (20,0,0)-(23,0,0)',
    JSON.stringify(beamF1Points),
  )
  const circleFirst = imported.find((member) => member.name === 'CIRCLE-F1')
  const circlePoints = pointsOfMember(circleFirst)
  expect(
    circleFirst !== undefined &&
      Math.abs(circlePoints[0][0] - 25.5) < 1e-6 &&
      Math.abs(circlePoints[1][0] - (25 + 0.5 * Math.cos(Math.PI / 8))) < 1e-6 &&
      Math.abs(circlePoints[1][1] - (2 + 0.5 * Math.sin(Math.PI / 8))) < 1e-6,
    '圆弧离散坐标精确到 1e-6 m（CIRCLE-F1 首段）',
    JSON.stringify(circlePoints),
  )
  const polyFirst = imported.find((member) => member.name === 'POLY-F1')
  const polyClosing = imported.find((member) => member.name === 'POLY-F4')
  const polyFirstPoints = pointsOfMember(polyFirst)
  const polyClosingPoints = pointsOfMember(polyClosing)
  expect(
    polyFirst !== undefined &&
      Math.abs(polyFirstPoints[0][0] - 27) < 1e-6 &&
      polyClosing !== undefined &&
      Math.abs(polyClosingPoints[1][0] - 27) < 1e-6 &&
      Math.abs(polyClosingPoints[1][1] - 0) < 1e-6,
    '闭合多段线含闭合段（POLY-F1 起点 = POLY-F4 终点）',
    JSON.stringify(polyClosingPoints),
  )
  const importedLink = afterApplyLinks[0]
  const importedLinkPositions = (importedLink?.joints ?? []).map((id) => afterApplyCoords.get(id))
  expect(
    importedLink !== undefined &&
      Math.abs(importedLinkPositions[1][1] - 0) < 1e-6 &&
      importedLink.stiffness[5] === 1e6,
    '连接按图层规则写入（F–E，k6 = 1e6 N·m/rad）',
    JSON.stringify({ positions: importedLinkPositions, stiffness: importedLink?.stiffness }),
  )
  expect(
    imported.every((member) => member.sectionId === sectionId && member.materialId === materialId),
    '构件属性按规则引用文档已有截面 / 材料（不猜）',
  )

  // 导入后客户端已经刷新快照（无需 reload；reload 会重新 open、按既有语义清空历史，
  // 那会让"一次撤销"无法验证——顺序因此是"先看树/表、再撤销、最后 reload 截图"）。
  try {
    await waitUntil(
      async () => /框架\s*30/.test(await page.locator('.bio-model-tree').first().textContent()),
      '模型树构件组显示 30 根框架（4 + 26 导入）',
      60000,
    )
  } catch (error) {
    const text = (await page.locator('.bio-model-tree').first().textContent().catch(() => '')) ?? ''
    note(`模型树文本（超时诊断）：${text.replace(/\s+/g, ' ').slice(0, 800)}`)
    throw error
  }
  const treeText = await page.locator('.bio-model-tree').first().textContent()
  expect(/框架\s*30/.test(treeText), '模型树构件组显示 30 根框架')
  // 树是虚拟列表（DOM 只渲染可见行）：折叠上方各组，让构件行进入可视区。
  // P336 起展开态用 aria-expanded（箭头符号改成 +/−），不再按文本前缀判断。
  const isExpanded = async (header) => (await header.getAttribute('aria-expanded')) === 'true'
  for (const key of ['materials', 'frame-sections', 'surface-sections', 'time-functions', 'mass-sources', 'nodes', 'slabs', 'solids']) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) continue
    if (await isExpanded(header)) {
      await header.click()
      await wait(120)
    }
  }
  // 构件行只在「框架」组展开时进入扁平数组。点一次展开（避免重复点击折回去）。
  const membersGroup = page.locator('[data-group-header="members"]').first()
  if ((await membersGroup.count()) > 0 && !(await isExpanded(membersGroup))) {
    await membersGroup.click()
    await wait(300)
  }
  await wait(300)
  const memberRows = await page.locator('[data-item-kind="member"]').count()
  expect(memberRows >= 5, '模型树渲染出构件行（虚拟列表可见行）', String(memberRows))
  const visibleTree = await page.locator('.bio-model-tree').first().textContent()
  expect(/BEAM-F1/.test(visibleTree), '模型树显示导入构件名（BEAM-F1）', visibleTree.slice(0, 120))
  await shot(page, 'p111-03-after-import-tree.png')

  // 折叠「框架」组：约束组上移后可见（1 条连接）。
  const membersHeader = page.locator('[data-group-header="members"]').first()
  await membersHeader.click()
  await wait(400)
  const bottomTree = await page.locator('.bio-model-tree').first().textContent()
  expect(/约束1/.test(bottomTree), '模型树约束组显示 1 条连接（折叠框架组后可见）', bottomTree.slice(-160))

  // P159/P272 起底栏只保留「消息 / 校验问题 / 结果表（概览）」，构件表已删除，
  // 这里不再断言已不存在的表行。

  // ── 4. 一次撤销恢复原状（在 reload 之前验证：重新打开文档会清空历史）──
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undo.status === 200 && undo.body?.ok === true, '撤销一步 200', String(undo.status))
  expect(undo.body?.members === 4, '撤销后成员数回到 4（导入前）', String(undo.body?.members))
  expect(undo.body?.label === '导入 DXF', '撤销标签是「导入 DXF」', String(undo.body?.label))
  const afterUndo = await api(`api/state?workspace=${WORKSPACE}`)
  const afterUndoMembers = afterUndo.body?.projectDocument?.members ?? []
  expect(
    afterUndoMembers.length === 4 &&
      afterUndoMembers.filter((member) => member.kind === 'link').length === 0,
    '一次撤销把 26 构件 + 1 连接全部回退（连接键消失）',
    `${afterUndoMembers.length}/${afterUndoMembers.filter((member) => member.kind === 'link').length}`,
  )
  await reloadPage(page)
  await waitUntil(
    async () => /框架4/.test(await page.locator('.bio-model-tree').first().textContent()),
    '撤销后模型树回到 4 构件',
    60000,
  )
  const treeAfterUndo = await page.locator('.bio-model-tree').first().textContent()
  expect(/框架4/.test(treeAfterUndo), '撤销后模型树 4 构件')
  expect(!/约束1/.test(treeAfterUndo), '撤销后模型树没有连接（约束组为空）')
  expect(!/BEAM-F1/.test(treeAfterUndo), '撤销后模型树不再有导入构件')
  await shot(page, 'p111-04-after-undo.png')

  // ── 5. 再导入（只映射梁/柱/连接）→ 支座 + 荷载 → 求解 ────────
  const applyB = await api('api/struct/import-dxf', {
    method: 'POST',
    body: envelope('apply', PHASE_B_RULES),
  })
  expect(applyB.status === 200, '第二次 apply 200', String(applyB.status))
  expect(
    applyB.body?.applied?.frames === 6 && applyB.body?.applied?.links === 1,
    '第二次导入：6 框架 + 1 连接（圆/多段线/文字按忽略跳过）',
    JSON.stringify(applyB.body?.applied),
  )
  expect(
    applyB.body?.report?.skippedTotal === 4,
    '第二次导入：跳过 4 个图元（1 圆 + 1 多段线 + 1 文字 + 1 点）',
    String(applyB.body?.report?.skippedTotal),
  )
  const stateB = await api(`api/state?workspace=${WORKSPACE}`)
  const documentB = stateB.body.projectDocument
  const documentBMembers = documentB.members ?? []
  expect(
    documentBMembers.length === 11 &&
      documentBMembers.filter((member) => member.kind === 'link').length === 1,
    '第二次导入后 10 构件 + 1 连接（v7 连接并入 members）',
  )
  const memberByName = (name) => documentBMembers.find((member) => member.name === name)
  const beamA = memberByName('BEAM-F1')
  const beamB = memberByName('BEAM-F2')
  const beamTop = memberByName('BEAM-F3')
  expect(beamA !== undefined && beamB !== undefined && beamTop !== undefined, '第二次导入的构件按名字可定位')

  // v7 支座锚 joint（旧的 /api/struct/restraints 已 404）。
  const rawMemberByName = (name) => documentBMembers.find((member) => member.name === name)
  const jointAt = (name, end) => {
    const member = rawMemberByName(name)
    if (member === undefined) return undefined
    return end === 'i' ? member.joints[0] : member.joints[member.joints.length - 1]
  }
  const supportA = await api('api/struct/supports', {
    method: 'POST',
    body: JSON.stringify({ joint: jointAt('BEAM-F1', 'i'), preset: 'fixed' }),
  })
  expect(supportA.status === 200, '加支座：A 点固定（BEAM-F1 i 端）', JSON.stringify(supportA.body))
  const supportB = await api('api/struct/supports', {
    method: 'POST',
    body: JSON.stringify({ joint: jointAt('BEAM-F2', 'j'), preset: 'fixed' }),
  })
  expect(supportB.status === 200, '加支座：B 点固定（BEAM-F2 j 端）', JSON.stringify(supportB.body))
  const load = await api('api/struct/loads', {
    method: 'POST',
    body: JSON.stringify({
      action: 'add',
      patternId,
      load: { kind: 'nodal', joint: jointAt('BEAM-F3', 'j'), components: { fy: 10000 } },
    }),
  })
  expect(load.status === 200, '加荷载：F 点 +10 kN（平面内）', JSON.stringify(load.body))

  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  expect(solved.status === 200, '求解成功（/api/solve 200）', JSON.stringify(solved.body?.error ?? solved.status))
  const cases = solved.body?.cases ?? {}
  const deadCase = Object.values(cases).find((item) => item?.name === '恒载') ?? Object.values(cases)[0]
  const displacements = Array.from(deadCase?.displacements ?? [])
  const maxDisplacement = displacements.reduce(
    (max, value) => (Number.isFinite(value) && Math.abs(value) > max ? Math.abs(value) : max),
    0,
  )
  expect(cases['恒载'] !== undefined || deadCase !== undefined, '求解返回恒载工况')
  expect(maxDisplacement > 0 && maxDisplacement < 1, '位移非零且量级合理（0 < max|u| < 1 m）', String(maxDisplacement))
  expect(
    !JSON.stringify(solved.body).includes('MATRIX_SINGULAR'),
    '求解没有矩阵奇异（约束足够）',
  )

  // 求解结果由 SSE（`struct/result-changed`）推给**已经打开的**页面。这里不 reload：
  // 重新打开文档会按既有语义清掉结果缓存，界面只会显示「尚未求解」。
  // P272 起结果表是 dock 标签（`.bio-table-tab` 只在未固定宿主里渲染）。
  const resultsDock = page.locator('.bio-dock-tab[data-dock-tab="struct.results"]').first()
  if ((await resultsDock.count()) > 0) {
    await resultsDock.click()
    await wait(500)
  } else {
    const resultsTab = page.locator('.bio-table-tab[data-tab="results"]').first()
    if ((await resultsTab.count()) > 0) {
      await resultsTab.click()
      await wait(500)
    }
  }
  await waitUntil(
    async () =>
      /恒载/.test(
        await page.locator('.bio-bottom-tables').first().textContent().catch(() => ''),
      ),
    '结果表出现恒载工况',
    60000,
  )
  await wait(800)
  const resultText = await page.locator('.bio-bottom-tables').first().textContent().catch(() => '')
  // P329 之后表格行不再写 `data-row-kind`（bio-ui Table 只管行内容），
  // 断言改为"有数据行 + 两个工况都在"。
  const resultRows = await page.locator('.bio-bottom-tables tbody tr').count()
  expect(/恒载/.test(resultText), '结果表显示恒载工况（求解结果可用）', resultText.slice(0, 120))
  expect(resultRows > 0 && /恒载/.test(resultText) && /风载/.test(resultText), '结果表有结果行（工况极值）', String(resultRows))
  await shot(page, 'p111-05-solved-results.png')

  // ── 6. 没有 DXF_MODULE 的部署照常启动（导入端点 503）─────────
  const noModulePort = PORT + 1
  const noModuleServer = startServer({
    port: noModulePort,
    dataDir: NO_MODULE_DATA_DIR,
    workspaceDir: NO_MODULE_WORKSPACE_DIR,
    withDxfModule: false,
  })
  await waitUntil(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${noModulePort}/api/profile`, {
        signal: AbortSignal.timeout(2000),
      })
      return response.ok
    } catch {
      return false
    }
  }, '没有 DXF_MODULE 的服务就绪', 180000)
  expect(true, '没有 DXF_MODULE 时 struct profile 照常启动（启动不依赖导入内核）')
  const noModuleState = await api(`api/state?workspace=${WORKSPACE}`, {}, noModulePort)
  expect(noModuleState.status === 200, '没有内核时 /api/state 仍正常', String(noModuleState.status))
  const noModuleOpen = await api(
    'api/struct/open',
    { method: 'POST', body: JSON.stringify({ document: noModuleState.body?.projectDocument, workspace: WORKSPACE }) },
    noModulePort,
  )
  expect(noModuleOpen.status === 200, '没有内核时打开文档仍正常', String(noModuleOpen.status))
  const noModuleImport = await api(
    'api/struct/import-dxf',
    { method: 'POST', body: envelope('preview', PHASE_A_RULES) },
    noModulePort,
  )
  expect(
    noModuleImport.status === 503 && noModuleImport.body?.error?.code === 'dxf-module-missing',
    '没有内核时导入 503 dxf-module-missing',
    String(noModuleImport.status),
  )
  expect(
    /DXF_MODULE/.test(noModuleImport.body?.error?.message ?? '') &&
      /draft_io\.js/.test(noModuleImport.body?.error?.message ?? ''),
    '503 文案给出构建 / 配置步骤',
  )
  await stopServer(noModuleServer)

  // ── 7. 浏览器控制台 / 网络 ───────────────────────────────────
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/favicon|net::ERR_/.test(text),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.join(' | ').slice(0, 400))
  expect(httpErrors.length === 0, '页面无意外 4xx/5xx', httpErrors.join(' | ').slice(0, 400))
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
  for (const child of children) await stopServer(child)
  if (failed.length > 0 || exitCode !== 0) process.exitCode = 1
}
