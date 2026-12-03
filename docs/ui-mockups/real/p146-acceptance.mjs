/**
 * P146 真机验收：**SAP2000 `.s2k` 导出（P7.18，ADR-0055）**——35 MB 真实模型：
 * 导入 → 导出（m / mm）→ 表 / 计数 / 字节 → 重新导入 round-trip → 浏览器
 * 命令 / 对话框 / 下载。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p146-acceptance.mjs
 *
 * 样例 `samples/shantou.s2k`（35 MB，用户提供、`samples/` 已 gitignore、**不入库**）
 * 缺失时脚本打印 SKIP 并 **exit 0**——"没跑"不能伪装成"通过"。
 *
 * 覆盖：
 *   ① HTTP：导入样例（apply）→ 构件 25475；
 *   ② 导出 m：200、19 张表、表 / 行数与 stats 一致、byte 数一致、耗时记入日志；
 *      taper 构件 52 根按设计跳过（skipped 可见），没有静默丢数据；
 *   ③ **round-trip**：把导出的文本再发给 `/api/struct/import-s2k`（preview）——
 *      节点 / 框架 / 面 / 构件 / 材料 / 截面 / 样式计数与导出 stats 一致，
 *      没有缺表 / 未知表 / 形状不支持 warning；
 *   ④ 导出 mm：`CurrUnits="N, mm, C"`、坐标 ×1000、重导入计数与 m 相同；
 *      非法单位 400；
 *   ⑤ 浏览器：文件页「导出 SAP2000…」→ 对话框 → 下载 .s2k → 校验非空且能被
 *      `parseS2k` 解析；视口 / 文档保持不变；截图 p146-01…03。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P146_PORT ?? 5206)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p146-s2k-export-data'
const WORKSPACE_DIR = '/tmp/p146-s2k-export-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p146-verify-log.txt')
const SAMPLE = resolve(REPO, 'samples/shantou.s2k')
const DOWNLOAD_PATH = '/tmp/p146-exported.s2k'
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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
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

/* ─────────────────────────── 样例缺失 → SKIP ─────────────────────────── */

if (!existsSync(SAMPLE)) {
  note(`SKIP 样例不存在：${SAMPLE}`)
  note('samples/ 已 gitignore（用户提供的 35 MB SAP2000 模型不入库）。')
  note('补跑方式：把 shantou.s2k 放到 samples/ 后重新执行本脚本。')
  note('本轮结论：SKIP（exit 0），不是通过也不是失败。')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(0)
}

const sampleBytes = statSync(SAMPLE).size
note(`样例：${SAMPLE}（${(sampleBytes / 1024 / 1024).toFixed(1)} MB）`)

/* ─────────────────────────── HTTP 小工具 ─────────────────────────── */

async function postJson(path, body, timeoutMs = 300000) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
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

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(180000),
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

/* ─────────────────────────── 起服务 ─────────────────────────── */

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

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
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
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

/* ─────────────────────────── 浏览器小工具 ─────────────────────────── */

let browser = null
let exitCode = 0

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

try {
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)

  /* ───────── 1. HTTP：打开初始工作区，导入样例 ───────── */
  const initialState = await getJson(`/api/state?workspace=${WORKSPACE}`)
  expect(
    initialState.status === 200 && initialState.json?.projectDocument !== undefined,
    '初始工作区 /api/state 可读',
  )
  const opened = await postJson('/api/struct/open', {
    document: initialState.json.projectDocument,
    mode: 'editable',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '初始工作区交给工作台打开（登记归属）')

  const sampleBase64 = readFileSync(SAMPLE).toString('base64')
  note(`样例 base64 长度 ${(sampleBase64.length / 1024 / 1024).toFixed(1)} MB`)
  const importStarted = Date.now()
  const applied = await postJson(
    '/api/struct/import-s2k',
    { action: 'apply', file: { name: 'shantou.s2k', dataBase64: sampleBase64 } },
  )
  note(`导入样例耗时 ${Date.now() - importStarted} ms（含上传 + 解析 / 映射 / 校验 / 打开）`)
  expect(applied.status === 200 && applied.json?.ok === true, '导入样例：200', applied.text.slice(0, 200))
  expect(applied.json?.applied?.members === 25475, '导入样例：25475 构件', String(applied.json?.applied?.members))

  /* ───────── 2. 导出（m）并校验表 / 计数 / 字节 ───────── */
  const exporter = await import(pathToFileURL(resolve(REPO, 'examples/bio-demo-web/src/s2k-import.ts')).href)
  const exportStarted = Date.now()
  const exported = await postJson('/api/struct/export-s2k', { units: 'm' })
  const exportElapsed = Date.now() - exportStarted
  note(`导出（m）耗时 ${exportElapsed} ms，字节 ${exported.json?.bytes}`)
  expect(exported.status === 200 && exported.json?.ok === true, '导出 m：200', exported.text.slice(0, 200))
  const body = exported.json ?? {}
  const stats = body.stats ?? {}
  expect(body.format === 's2k', '导出 m：format=s2k', String(body.format))
  expect(
    typeof body.filename === 'string' && body.filename.endsWith('.s2k'),
    '导出 m：filename 以 .s2k 结尾',
    String(body.filename),
  )
  expect(
    typeof body.text === 'string' && body.bytes === Buffer.byteLength(body.text, 'utf8'),
    '导出 m：bytes = UTF-8 字节数',
    `${String(body.bytes)} / ${typeof body.text === 'string' ? Buffer.byteLength(body.text, 'utf8') : '?'}`,
  )
  // 样例 52 根 Nonprismatic（taper）按 ADR-0055 整根跳过。
  expect(stats.frames === 17340, '导出 m：框架 17340（17392 − 52 taper）', String(stats.frames))
  expect(stats.areas === 8083, '导出 m：面 8083', String(stats.areas))
  expect(stats.members === 25423, '导出 m：构件 25423', String(stats.members))
  expect(stats.materials === 13, '导出 m：材料 13', String(stats.materials))
  expect(stats.frameSections === 82, '导出 m：框架截面 82', String(stats.frameSections))
  expect(stats.surfaceSections === 5, '导出 m：面截面 5', String(stats.surfaceSections))
  expect(stats.patterns === 6, '导出 m：荷载样式 6', String(stats.patterns))
  expect(stats.tables === 19, '导出 m：19 张表', String(stats.tables))
  expect(stats.supports > 0 && stats.supports <= 48, '导出 m：支座 0 < n ≤ 48', String(stats.supports))
  expect(stats.releases > 0 && stats.releases <= 266, '导出 m：释放 0 < n ≤ 266', String(stats.releases))
  expect(stats.localAxes > 0 && stats.localAxes <= 73, '导出 m：β 0 < n ≤ 73', String(stats.localAxes))
  expect(stats.loads > 0 && stats.loads <= 803, '导出 m：荷载 0 < n ≤ 803', String(stats.loads))
  expect(
    (body.skipped ?? []).some((group) => group.code === 'frame-taper-not-exported' && group.count === 52),
    '导出 m：52 根 taper 构件跳过并计数',
    JSON.stringify((body.skipped ?? []).map((group) => [group.code, group.count])),
  )
  // 样例的截面都是 Pipe / Box·Tube / SD Section（导入后 shape=circle），导出全部
  // 落在原生形状上，所以**不该**出现 SD 回退 warning；也不该出现"数值非法"这类
  // 程序缺陷 warning。
  const exportWarningCodes = new Set((body.warnings ?? []).map((warning) => warning.code))
  expect(!exportWarningCodes.has('section-sd-fallback'), '导出 m：样例没有 SD 回退（全部原生形状）')
  expect(!exportWarningCodes.has('s2k-export-number-invalid'), '导出 m：没有数值非法 warning')
  expect(!exportWarningCodes.has('material-name-duplicate'), '导出 m：没有重名材料 warning')
  expect(!exportWarningCodes.has('section-name-duplicate'), '导出 m：没有重名截面 warning')

  const parsedExport = exporter.parseS2k(body.text)
  expect(parsedExport.tables.size === 19, '导出 m：parseS2k 读出 19 张表', String(parsedExport.tables.size))
  expect(
    exporter.s2kTableOf(parsedExport, 'JOINT COORDINATES')?.rows.length === stats.joints,
    '导出 m：JOINT COORDINATES 行数 = stats.joints',
    `${exporter.s2kTableOf(parsedExport, 'JOINT COORDINATES')?.rows.length} / ${stats.joints}`,
  )
  expect(
    exporter.s2kTableOf(parsedExport, 'CONNECTIVITY - FRAME')?.rows.length === stats.frames,
    '导出 m：CONNECTIVITY - FRAME 行数 = stats.frames',
  )
  expect(
    exporter.s2kTableOf(parsedExport, 'CONNECTIVITY - AREA')?.rows.length === stats.areas,
    '导出 m：CONNECTIVITY - AREA 行数 = stats.areas',
  )
  const firstJoint = exporter.s2kTableOf(parsedExport, 'JOINT COORDINATES')?.rows[0]
  const firstJointX = firstJoint === undefined ? undefined : Number(exporter.field(firstJoint, 'GlobalX'))
  const programRow = exporter.s2kTableOf(parsedExport, 'PROGRAM CONTROL')?.rows[0]
  expect(
    programRow !== undefined && exporter.field(programRow, 'CurrUnits') === 'N, m, C',
    '导出 m：CurrUnits = N, m, C',
  )
  expect(exportElapsed < 30000, '导出 m：耗时 < 30 s', `${exportElapsed} ms`)

  /* ───────── 3. round-trip：重新导入导出的文本（HTTP preview）───────── */
  const reimport = await postJson('/api/struct/import-s2k', {
    action: 'preview',
    file: {
      name: 'roundtrip-m.s2k',
      dataBase64: Buffer.from(body.text, 'utf8').toString('base64'),
    },
  })
  expect(reimport.status === 200 && reimport.json?.ok === true, 'round-trip：preview 200', reimport.text.slice(0, 200))
  const report = reimport.json?.report ?? {}
  const counts = report.counts ?? {}
  expect(counts.joints === stats.joints, 'round-trip：节点行数一致', `${counts.joints} / ${stats.joints}`)
  // v7 吸附报告：documentJoints + mergedPoints 必须等于导出的 JOINT 行数。
  expect(
    counts.documentJoints + counts.mergedPoints === stats.joints,
    'round-trip：documentJoints + mergedPoints = 导出节点行数',
    `${counts.documentJoints} + ${counts.mergedPoints} / ${stats.joints}`,
  )
  expect(counts.frames === stats.frames, 'round-trip：框架数一致', `${counts.frames} / ${stats.frames}`)
  expect(counts.areas === stats.areas, 'round-trip：面数一致', `${counts.areas} / ${stats.areas}`)
  expect(counts.members === stats.members, 'round-trip：构件数一致', `${counts.members} / ${stats.members}`)
  expect(counts.materials === 13, 'round-trip：材料 13', String(counts.materials))
  expect(counts.frameSections === 82, 'round-trip：框架截面 82', String(counts.frameSections))
  expect(counts.surfaceSections === 5, 'round-trip：面截面 5', String(counts.surfaceSections))
  expect(counts.patterns === 6, 'round-trip：荷载样式 6', String(counts.patterns))
  expect(counts.loads > 0, 'round-trip：荷载 > 0', String(counts.loads))
  expect(counts.groups >= 16 && counts.groups <= 19, 'round-trip：编组 16（Joint 组不再丢）', String(counts.groups))
  expect(report.units === 'N, m, C', 'round-trip：单位 N, m, C', String(report.units))
  expect(
    Array.isArray(report.tables?.missing) && report.tables.missing.length === 0,
    'round-trip：没有缺表',
    JSON.stringify(report.tables?.missing),
  )
  const reimportWarnings = new Set((report.warnings ?? []).map((warning) => warning.code))
  expect(!reimportWarnings.has('s2k-table-unknown'), 'round-trip：没有未知表 warning')
  expect(!reimportWarnings.has('s2k-table-missing'), 'round-trip：没有缺表 warning')
  expect(!reimportWarnings.has('frame-section-shape-not-imported'), 'round-trip：没有"形状不支持"warning')
  // 样例的 SD 截面已按原生 `Circle` + 特性导出，重导入不再触发"SD 等效圆"降级；
  // 只允许样例数据本身的既有 warning（密度可疑 / 极薄面），不允许出现"特性丢失"。
  const allowedWarnings = new Set([
    'material-density-implausible',
    'surface-thickness-tiny',
    // v7 允许同坐标多个 joint；导出照实写，重导入按 1 µm 吸附并报告（不静默）。
    'joint-coordinate-duplicate',
  ])
  const unexpectedWarnings = [...reimportWarnings].filter((code) => !allowedWarnings.has(code))
  expect(
    unexpectedWarnings.length === 0,
    'round-trip：只出现样例数据本身的既有 warning',
    unexpectedWarnings.join(',') || [...reimportWarnings].join(','),
  )
  expect(!reimportWarnings.has('frame-section-properties-missing'), 'round-trip：截面特性没有丢')

  /* ───────── 4. 导出 mm + 单位校验 ───────── */
  const exportedMm = await postJson('/api/struct/export-s2k', { units: 'mm' })
  expect(exportedMm.status === 200 && exportedMm.json?.ok === true, '导出 mm：200')
  const mmText = exportedMm.json?.text ?? ''
  const parsedMm = exporter.parseS2k(mmText)
  const programMm = exporter.s2kTableOf(parsedMm, 'PROGRAM CONTROL')?.rows[0]
  expect(
    programMm !== undefined && exporter.field(programMm, 'CurrUnits') === 'N, mm, C',
    '导出 mm：CurrUnits = N, mm, C',
  )
  const firstJointMm = exporter.s2kTableOf(parsedMm, 'JOINT COORDINATES')?.rows[0]
  const firstJointXmm = firstJointMm === undefined ? undefined : Number(exporter.field(firstJointMm, 'GlobalX'))
  expect(
    typeof firstJointX === 'number' &&
      typeof firstJointXmm === 'number' &&
      Math.abs(firstJointXmm - firstJointX * 1000) <= 1e-3,
    '导出 mm：首节点 X 是 m 导出的 1000 倍',
    `${String(firstJointX)} → ${String(firstJointXmm)}`,
  )
  const reimportMm = await postJson('/api/struct/import-s2k', {
    action: 'preview',
    file: { name: 'roundtrip-mm.s2k', dataBase64: Buffer.from(mmText, 'utf8').toString('base64') },
  })
  expect(reimportMm.status === 200 && reimportMm.json?.ok === true, '导出 mm：重新导入 200')
  const countsMm = reimportMm.json?.report?.counts ?? {}
  expect(countsMm.joints === counts.joints, '导出 mm：重导入节点数与 m 相同', `${countsMm.joints} / ${counts.joints}`)
  expect(countsMm.frames === counts.frames, '导出 mm：重导入框架数与 m 相同')
  expect(countsMm.areas === counts.areas, '导出 mm：重导入面数与 m 相同')

  const badUnits = await postJson('/api/struct/export-s2k', { units: 'ft' })
  expect(
    badUnits.status === 400 && badUnits.json?.error?.code === 's2k-export-units-invalid',
    '非法单位：400 s2k-export-units-invalid',
    `${badUnits.status} ${badUnits.text.slice(0, 120)}`,
  )

  const stateAfter = await getJson('/api/struct/state')
  expect(
    stateAfter.json?.document?.members?.length === 25475,
    '导出不修改文档（仍是 25475 构件）',
    String(stateAfter.json?.document?.members?.length),
  )

  /* ───────── 5. 浏览器：命令 → 对话框 → 下载 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1100 },
    acceptDownloads: true,
  })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(2000)

  await openFileTab(page)
  const command = page.locator('[data-command="struct.file.export-s2k"]')
  await command.waitFor({ state: 'attached', timeout: 60_000 })
  expect((await command.count()) === 1, '文件页出现「导出 SAP2000…」命令')
  await shot(page, 'p146-03-s2k-file-command.png')
  await command.click()
  await wait(500)

  const dialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.s2k-export"]')
  const root = dialog.locator('.bio-s2k-export-dialog')
  await root.waitFor({ state: 'visible', timeout: 60_000 })
  expect((await root.count()) === 1, 'SAP2000 导出对话框已打开')
  expect(
    (await dialog.locator('[data-role="s2k-export-units"]').inputValue()) === 'm',
    '对话框默认单位 m',
  )
  expect(
    /不导出/.test(await dialog.locator('[data-role="s2k-export-excluded"]').textContent()),
    '对话框常驻「不导出范围」说明',
  )
  await shot(page, 'p146-01-s2k-export-dialog.png')

  const downloadPromise = page
    .waitForEvent('download', { timeout: 180_000 })
    .catch(() => null)
  await dialog.locator('[data-s2k-export-action="s2k-export-confirm"]').click()
  const download = await downloadPromise
  if (download === null) throw new Error('浏览器没有触发 .s2k 下载')
  await download.saveAs(DOWNLOAD_PATH)
  await waitUntil(async () => (await root.count()) === 0, '导出后对话框关闭', 120_000)
  const downloadedBytes = statSync(DOWNLOAD_PATH).size
  note(`浏览器下载：${download.suggestedFilename()}（${downloadedBytes} 字节）→ ${DOWNLOAD_PATH}`)
  expect(downloadedBytes > 0, '浏览器下载文件非空', `${downloadedBytes} 字节`)
  expect(/\.s2k$/.test(download.suggestedFilename()), '下载文件名以 .s2k 结尾', download.suggestedFilename())
  const downloadedText = readFileSync(DOWNLOAD_PATH, 'utf8')
  const downloadedParsed = exporter.parseS2k(downloadedText)
  expect(downloadedParsed.tables.size === 19, '下载文件可被 parseS2k 解析（19 张表）', String(downloadedParsed.tables.size))
  const downloadedFrames = exporter.s2kTableOf(downloadedParsed, 'CONNECTIVITY - FRAME')?.rows.length
  expect(downloadedFrames === stats.frames, '下载文件框架行数 = 导出 stats', `${downloadedFrames} / ${stats.frames}`)
  await page.waitForTimeout(800)
  await shot(page, 'p146-02-s2k-exported.png')

  const finalState = await getJson('/api/struct/state')
  expect(
    finalState.json?.document?.members?.length === 25475,
    '浏览器导出后文档仍是 25475 构件',
    String(finalState.json?.document?.members?.length),
  )
  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))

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
    child.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
