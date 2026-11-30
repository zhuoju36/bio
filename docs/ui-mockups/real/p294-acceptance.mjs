/**
 * P294 真机验收：**三维建模视图坐标轴 gizmo + 移除左下角操作提示 + DXF 曲线交换**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   DXF_MODULE=/abs/path/draft-rs/pkg/draft_io.js node docs/ui-mockups/real/p294-acceptance.mjs
 *
 * 自起演示服务（端口 5296，隔离 /tmp/p294-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 左上角是真三维坐标轴（独立小场景/axes，随相机旋转），尺寸 92、边距 14，
 *    与结构视图一致；没有 HUD、没有覆盖层挡鼠标；resize 后落点/尺寸正确；
 *  ② `__cad3dGeo.viewportDiagnostics()` 可调试读取 CSS 落点与 WebGL 换算；
 *  ③ `.bio-cad3d-hud` 已删除，命令取点提示条 `.bio-cad3d-geo-hint` 保留；
 *  ④ API 导出：line/polyline/circle/arc/spline → DXF（$INSUNITS=6、Z、base64）；
 *  ⑤ API 导入：DXF → 曲线（追加、一条 undo；Z 保留；坏文件零写入）；
 *  ⑥ 无 draft wasm 的第二个服务：导出/导入都 503，不伪造；
 *  ⑦ UI：功能区「导入 DXF…」「导出 DXF…」+ 文件选择/下载；导入后选中新对象并 fit；
 *  ⑧ AI 工具 `cad.import_dxf`（reversible）/`cad.export_dxf`（read）已在注册表；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p294-01…05。
 *
 * 断言 ≥25。日志写 p294-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P294_PORT ?? 5296)
const PORT_NO_DXF = PORT + 101
const BASE = `http://127.0.0.1:${PORT}/`
const BASE_NO_DXF = `http://127.0.0.1:${PORT_NO_DXF}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p294-arch-data'
const WORKSPACE_DIR = '/tmp/p294-arch-workspace'
const DATA_DIR_NO_DXF = '/tmp/p294-arch-data-nodxf'
const WORKSPACE_DIR_NO_DXF = '/tmp/p294-arch-workspace-nodxf'
const FIXTURE_DIR = '/tmp/p294-dxf-fixtures'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p294-verify-log.txt')

const DRAFT_MODULE_CANDIDATES = [
  resolve(REPO, '../draft-rs/pkg/draft_io.js'),
  resolve(REPO, '../../draft-rs/pkg/draft_io.js'),
  resolve(REPO, '../../../../draft-rs/pkg/draft_io.js'),
  '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js',
  process.env.DXF_MODULE,
  process.env.DRAFT_MODULE,
]
const DRAFT_MODULE = DRAFT_MODULE_CANDIDATES.find(
  (candidate) => typeof candidate === 'string' && candidate !== '' && existsSync(candidate),
)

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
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

async function requestJson(base, path, init) {
  const response = await fetch(`${base}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(BASE, path)
const postJson = (path, body) =>
  requestJson(BASE, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function startServer({ port, dataDir, workspaceDir, withDxf }) {
  const lines = []
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
  }
  // 第二个服务显式不提供 DXF 内核（覆盖可能从 shell 继承的变量）。
  if (withDxf === true) env.DXF_MODULE = DRAFT_MODULE
  else {
    env.DXF_MODULE = ''
    env.DRAFT_MODULE = ''
  }
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER[${port}] ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(base, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await requestJson(base, '/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** 参与 round-trip 的夹具曲线：line / polyline / circle / arc / spline，全部带 Z。 */
const CURVE_PAYLOADS = [
  { kind: 'line', start: [0, 0, 1.5], end: [3, 0, 1.5] },
  {
    kind: 'polyline',
    points: [
      [0, 1, 0.25],
      [2, 1, 0.25],
      [2, 3, 0.25],
    ],
    closed: true,
  },
  { kind: 'circle', center: [5, 2, 2], normal: [0, 0, 1], radius: 1 },
  { kind: 'arc', start: [7, 0, 0.5], through: [8, 1, 0.5], end: [9, 0, 0.5] },
  {
    kind: 'spline',
    fitPoints: [
      [10, 0, 1],
      [11, 1, 2],
      [12, 0, 3],
    ],
    closed: false,
  },
]

/** 手写 SPLINE（控制点 + 节点）——draft-rs 只会报 other，靠导入侧补扫描。 */
const SPLINE_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'SPLINE', '8', 'CURVE', '70', '0', '71', '3',
  '40', '0', '40', '0', '40', '0', '40', '0', '40', '1', '40', '1', '40', '1', '40', '1',
  '10', '0', '20', '0', '30', '0',
  '10', '1', '20', '2', '30', '3',
  '10', '2', '20', '2', '30', '6',
  '10', '3', '20', '0', '30', '9',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n')

let browser = null
let page = null
let fatal = null
let server = null
let serverNoDxf = null

try {
  if (DRAFT_MODULE === undefined) throw new Error('找不到 draft-rs 的 pkg/draft_io.js；请设置 DXF_MODULE')
  note(`DXF 内核：${DRAFT_MODULE}`)
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  rmSync(DATA_DIR_NO_DXF, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR_NO_DXF, { recursive: true, force: true })
  rmSync(FIXTURE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  mkdirSync(DATA_DIR_NO_DXF, { recursive: true })
  mkdirSync(WORKSPACE_DIR_NO_DXF, { recursive: true })
  mkdirSync(FIXTURE_DIR, { recursive: true })

  server = startServer({
    port: PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
    withDxf: true,
  })
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer(BASE)
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造夹具曲线 + 导出 DXF ───────── */
  const created = await postJson('/api/geo/objects/batch', { objects: CURVE_PAYLOADS })
  expect(created.status === 200, 'API 批量创建 5 条夹具曲线（一条 undo）', String(created.status))
  const fixtureCount = (created.json?.document?.objects ?? []).length
  expect(fixtureCount === 5, '夹具曲线数 = 5', String(fixtureCount))

  const exported = await postJson('/api/geo/export-dxf', {})
  expect(exported.status === 200, 'POST /api/geo/export-dxf 成功', String(exported.status))
  const dxfBase64 = exported.json?.bytesBase64 ?? ''
  const dxfBytes = dxfBase64 === '' ? Buffer.alloc(0) : Buffer.from(dxfBase64, 'base64')
  const dxfText = dxfBytes.toString('utf8')
  expect(dxfBytes.length > 100, '导出的 DXF 字节非空', `${dxfBytes.length} B`)
  expect(exported.json?.insunits === 6, '导出声明 $INSUNITS=6（米）', String(exported.json?.insunits))
  expect(exported.json?.stats?.exported === 5, '导出 5 个图元', JSON.stringify(exported.json?.stats))
  expect(exported.json?.stats?.sampled === 1, 'spline 按折线近似（sampled=1）')
  expect(dxfText.includes('$INSUNITS'), 'DXF 文本含 $INSUNITS')
  expect(dxfText.includes('LINE') && dxfText.includes('CIRCLE'), 'DXF 含 LINE/CIRCLE 实体')
  expect(
    Array.isArray(exported.json?.notes) && exported.json.notes.some((line) => line.includes('折线近似')),
    '导出 notes 明说样条按折线近似',
  )
  const fixturePath = resolve(FIXTURE_DIR, 'fixture.dxf')
  writeFileSync(fixturePath, dxfBytes)
  note(`夹具 DXF（供 UI 导入）→ ${fixturePath}`)

  /* ───────── ② API 导入 + 一条 undo + 坏文件零写入 ───────── */
  const imported = await postJson('/api/geo/import-dxf', { bytesBase64: dxfBase64 })
  expect(imported.status === 200, 'POST /api/geo/import-dxf 成功', String(imported.status))
  expect(imported.json?.count === 5, '导入 5 条曲线', String(imported.json?.count))
  expect(Array.isArray(imported.json?.ids) && imported.json.ids.length === 5, '导入返回 5 个新 id')
  expect(imported.json?.unitFactor === 1, '导入单位换算 = 1（米）', String(imported.json?.unitFactor))
  const afterImport = (await getJson('/api/geo/state')).json
  expect(afterImport?.document?.objects?.length === 10, '导入是追加，旧对象保留（5 → 10）')
  const importedLine = (afterImport?.document?.objects ?? []).find(
    (object) => object.kind === 'line' && Math.abs((object.start?.[2] ?? 0) - 1.5) < 1e-9,
  )
  expect(importedLine !== undefined, '导入后 Z 保留（line z=1.5）')
  const undo = await postJson('/api/geo/undo', {})
  expect(undo.status === 200, '导入可撤销')
  expect((await getJson('/api/geo/state')).json?.document?.objects?.length === 5, '一次 undo 回到 5 个对象')

  const badImport = await postJson('/api/geo/import-dxf', {
    bytesBase64: Buffer.from('this is not a dxf').toString('base64'),
  })
  expect(badImport.status === 422, '坏 DXF 解析失败 422', String(badImport.status))
  expect(
    badImport.json?.error?.code === 'geo-dxf-parse-failed',
    '坏 DXF 错误码 geo-dxf-parse-failed',
    String(badImport.json?.error?.code),
  )
  expect(
    (await getJson('/api/geo/state')).json?.document?.objects?.length === 5,
    '坏 DXF 零写入（仍 5 个对象）',
  )

  /* ───────── ③ 无 draft wasm 的第二个服务：503，不伪造 ───────── */
  serverNoDxf = startServer({
    port: PORT_NO_DXF,
    dataDir: DATA_DIR_NO_DXF,
    workspaceDir: WORKSPACE_DIR_NO_DXF,
    withDxf: false,
  })
  const readyNoDxf = await waitForServer(BASE_NO_DXF)
  expect(readyNoDxf !== null, '无 DXF 内核的服务也启动')
  if (readyNoDxf !== null) {
    const noWasmExport = await requestJson(BASE_NO_DXF, '/api/geo/export-dxf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(noWasmExport.status === 503, '无 wasm 导出 503', String(noWasmExport.status))
    expect(
      noWasmExport.json?.error?.code === 'dxf-module-missing',
      '无 wasm 错误码 dxf-module-missing',
      String(noWasmExport.json?.error?.code),
    )
    const noWasmImport = await requestJson(BASE_NO_DXF, '/api/geo/import-dxf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bytesBase64: 'AAAA' }),
    })
    expect(noWasmImport.status === 503, '无 wasm 导入 503', String(noWasmImport.status))
  }

  /* ───────── ④ 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await wait(600)

  const diagnostics = () =>
    page.evaluate(() => window.__cad3dGeo.viewportDiagnostics())
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objectCount = async () => (await geoState()).document.objects.length
  const objectKinds = async () => (await geoState()).document.objects.map((object) => object.kind)
  const cameraState = () => page.evaluate(() => window.__cad3dGeo.cameraState())
  const setView = (name) => page.evaluate((value) => window.__cad3dGeo.setView(value), name)
  const toastText = async () =>
    (await page.locator('.bio-toast').allTextContents()).join(' | ')

  /* ───────── ⑤ 左上角 gizmo、无 HUD、不挡鼠标 ───────── */
  const hudCount = await page.locator('.bio-cad3d-hud').count()
  expect(hudCount === 0, '左下角 `.bio-cad3d-hud` 已删除', String(hudCount))
  const bodyText = await page.evaluate(() => document.body.textContent ?? '')
  expect(
    bodyText.includes('左键选择/框选') === false,
    '页面不再出现「左键选择/框选」提示文本',
  )
  expect(
    (await page.locator('.bio-cad3d-geo-hint').count()) >= 1,
    '命令取点提示条 `.bio-cad3d-geo-hint` 仍保留',
  )

  const layout = await diagnostics()
  expect(layout !== null, 'viewportDiagnostics 可调试读取')
  expect((layout?.width ?? 0) > 0 && (layout?.height ?? 0) > 0, '诊断含画布尺寸', `${layout?.width}×${layout?.height}`)
  expect(layout?.gizmo?.css?.size === 92, 'gizmo 尺寸 92（与结构视图一致）', String(layout?.gizmo?.css?.size))
  expect(layout?.gizmo?.css?.left === 14, 'gizmo 左边距 14', String(layout?.gizmo?.css?.left))
  expect(layout?.gizmo?.css?.top === 14, 'gizmo 上边距 14', String(layout?.gizmo?.css?.top))
  expect(
    layout?.gizmo?.css?.left < (layout?.width ?? 0) * 0.25 &&
      layout?.gizmo?.css?.top < (layout?.height ?? 0) * 0.25,
    'gizmo 在画面左上 25% 内',
  )
  expect(
    layout?.gizmo?.webgl?.y + layout?.gizmo?.webgl?.height + layout?.gizmo?.css?.top ===
      layout?.height,
    'WebGL 视口原点换算回左上角',
  )
  const canvases = await page.locator('canvas.bio-cad3d-canvas').count()
  expect(canvases === 1, '只有一张主画布（gizmo 不是覆盖层 canvas）', String(canvases))
  const hit = await page.evaluate(() => {
    const canvas = document.querySelector('canvas.bio-cad3d-canvas')
    if (canvas === null) return null
    const rect = canvas.getBoundingClientRect()
    const element = document.elementFromPoint(rect.left + 40, rect.top + 40)
    return element === null ? null : { tag: element.tagName, className: String(element.className) }
  })
  expect(hit?.tag === 'CANVAS', '坐标轴区域命中主画布（没有覆盖层挡鼠标）', JSON.stringify(hit))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p294-01-gizmo-top-left.png') })
  note('SHOT p294-01-gizmo-top-left.png')

  /* ───────── ⑥ gizmo 随相机旋转 + resize ───────── */
  const canvasBox = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
  const clip = {
    x: Math.round((canvasBox?.x ?? 0) + 2),
    y: Math.round((canvasBox?.y ?? 0) + 2),
    width: 128,
    height: 128,
  }
  await setView('top')
  await wait(350)
  const topShot = await page.screenshot({ clip })
  await setView('front')
  await wait(350)
  const frontShot = await page.screenshot({ clip })
  expect(topShot.equals(frontShot) === false, 'gizmo 随相机旋转（顶视图 vs 前视图像素不同）')
  await setView('iso')
  await wait(350)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p294-02-gizmo-rotated.png') })
  note('SHOT p294-02-gizmo-rotated.png')

  await page.setViewportSize({ width: 1200, height: 860 })
  await wait(500)
  const resized = await diagnostics()
  expect(resized?.width !== layout?.width, 'resize 后画布宽度变化', `${layout?.width} → ${resized?.width}`)
  expect(resized?.gizmo?.css?.left === 14 && resized?.gizmo?.css?.top === 14, 'resize 后 gizmo 仍贴左上 14px')
  expect(
    resized?.gizmo?.webgl?.y + resized?.gizmo?.webgl?.height + resized?.gizmo?.css?.top ===
      resized?.height,
    'resize 后 WebGL 换算仍正确',
  )
  await page.setViewportSize({ width: 1600, height: 1000 })
  await wait(500)
  expect((await diagnostics())?.width === layout?.width, '恢复窗口后画布宽度回原值')

  /* ───────── ⑦ UI 导入：追加、选中新对象、fit、一条 undo ───────── */
  const countBeforeUi = await objectCount()
  const cameraBeforeUi = await cameraState()
  await page.locator('[data-role="cad3d-dxf-file"]').setInputFiles(fixturePath)
  await clickCommand(page, 'cad3d.geo.import-dxf')
  await waitUntil(async () => (await objectCount()) === countBeforeUi + 5, 'UI 导入 5 条曲线', 30000)
  expect(true, 'UI「导入 DXF」追加 5 条曲线')
  const toastAfterImport = await toastText()
  expect(toastAfterImport.includes('已导入 DXF 曲线 5 条'), '导入成功提示', toastAfterImport.slice(0, 120))
  const selectedAfterImport = await page.evaluate(() => window.__cad3dGeo.getSelection?.() ?? window.__cad3dGeo.selectedIds?.() ?? [])
  expect(
    Array.isArray(selectedAfterImport) && selectedAfterImport.length > 0,
    '导入后选中新对象',
    JSON.stringify(selectedAfterImport),
  )
  const cameraAfterUi = await cameraState()
  expect(
    JSON.stringify(cameraBeforeUi.position) !== JSON.stringify(cameraAfterUi.position) ||
      JSON.stringify(cameraBeforeUi.target) !== JSON.stringify(cameraAfterUi.target),
    '导入后 fit 视口（相机变化）',
  )
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p294-03-imported.png') })
  note('SHOT p294-03-imported.png')
  await clickCommand(page, 'cad3d.geo.undo')
  await wait(400)
  expect((await objectCount()) === countBeforeUi, 'UI 导入一条 undo（回到导入前对象数）')

  /* ───────── ⑧ UI 导入 SPLINE（draft-rs 报 other → 补扫描成 NURBS） ───────── */
  const splinePath = resolve(FIXTURE_DIR, 'spline.dxf')
  writeFileSync(splinePath, SPLINE_DXF)
  const countBeforeSpline = await objectCount()
  await page.locator('[data-role="cad3d-dxf-file"]').setInputFiles(splinePath)
  await clickCommand(page, 'cad3d.geo.import-dxf')
  await waitUntil(async () => (await objectCount()) === countBeforeSpline + 1, 'UI 导入 SPLINE', 30000)
  const kinds = await objectKinds()
  expect(kinds.includes('nurbs-curve'), 'SPLINE 导入为精确 NURBS 曲线', JSON.stringify(kinds))
  await clickCommand(page, 'cad3d.geo.undo')
  await wait(400)

  /* ───────── ⑨ UI 导出：真实下载 model.dxf ───────── */
  const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
  await clickCommand(page, 'cad3d.geo.export-dxf')
  const download = await downloadPromise
  const downloadPath = resolve(FIXTURE_DIR, 'downloaded.dxf')
  await download.saveAs(downloadPath)
  const downloadedBytes = readFileSync(downloadPath)
  expect(download.suggestedFilename() === 'model.dxf', '下载文件名 model.dxf', download.suggestedFilename())
  expect(downloadedBytes.length > 100, '下载的 DXF 非空', `${downloadedBytes.length} B`)
  expect(downloadedBytes.toString('utf8').includes('SECTION'), '下载内容是可识别的 DXF')
  const exportToast = await toastText()
  expect(exportToast.includes('已导出 DXF：model.dxf'), '导出成功提示', exportToast.slice(0, 120))

  /* ───────── ⑩ AI 工具注册 + 资源清理检查 ───────── */
  const aiTools = await page.evaluate(() => window.__cad3dGeo.aiTools())
  const toolRows = Array.isArray(aiTools) ? aiTools : aiTools?.tools ?? []
  const importTool = toolRows.find((tool) => tool.name === 'cad.import_dxf')
  const exportTool = toolRows.find((tool) => tool.name === 'cad.export_dxf')
  expect(importTool !== undefined, 'AI 工具表含 cad.import_dxf')
  expect(exportTool !== undefined, 'AI 工具表含 cad.export_dxf')
  expect(importTool?.impact === 'reversible', 'cad.import_dxf impact=reversible', String(importTool?.impact))
  expect(exportTool?.impact === 'read', 'cad.export_dxf impact=read', String(exportTool?.impact))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p294-04-exported-download.png') })
  note('SHOT p294-04-exported-download.png')

  /* ───────── ⑪ 错误/异常口径 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/favicon|404 \(Not Found\)|Failed to load resource/.test(entry.text) &&
      !entry.url.includes('/favicon'),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole.slice(0, 2)))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p294-05-final.png') })
  note('SHOT p294-05-final.png')
} catch (error) {
  fatal = error
  note(`EXCEPTION ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    // 下载/DevTools 偶尔会让 close() 迟迟不返回：给它一个上限，避免脚本
    // 检查都跑完了却挂住终端（日志已写盘，结果不受影响）。
    await Promise.race([browser?.close() ?? Promise.resolve(), wait(5000)])
  } catch {
    // 忽略关闭错误。
  }
  try {
    server?.child.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  try {
    serverNoDxf?.child.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  const passed = checks.filter((entry) => entry.pass).length
  const failed = checks.length - passed
  note(`SUMMARY pass=${passed} fail=${failed} total=${checks.length}`)
  if (fatal !== null) note(`FATAL ${fatal instanceof Error ? fatal.message : String(fatal)}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${checks
      .map((entry) => `${entry.pass ? 'PASS' : 'FAIL'} ${entry.label}${entry.detail === '' ? '' : `：${entry.detail}`}`)
      .join('\n')}\n`,
  )
  const exitCode = failed > 0 || fatal !== null ? 1 : 0
  process.exit(exitCode)
}
