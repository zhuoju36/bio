/**
 * P306 真机验收：**曲面匹配 MatchSrf（原生 OCCT）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p306-acceptance.mjs
 *   # 无 native 模式（显式禁用 sidecar）：
 *   BIO_OCCT_NATIVE_BIN= node docs/ui-mockups/real/p306-acceptance.mjs
 *
 * 自起演示服务（端口 5431，隔离 /tmp/p306-*，BIO_PROFILE=arch-scheme）：
 *  ① HTTP：文档级 NURBS 曲面（4×4 / 双 3 度）建源面/目标面，一条 undo；
 *     服务端 `/api/native/surface/status` 报 matchSurface 能力；
 *  ② 命令：功能区「曲面 → 高级编辑」显示 `cad3d.surface.match`；选中 2 个
 *     NURBS 面且 native 可用时启用；
 *  ③ G0 匹配：对话框选 G0 + 源边 V=1 / 目标边 V=0 → 源面边界整行极点对齐目标
 *     边界（实测缝隙 = 0），第二行不动；一条 undo（标签「更新 NURBS 曲面」）；
 *  ④ G1 匹配：法向对齐（第二行极点 = 目标第二行），一条 undo；undo/redo 恢复；
 *  ⑤ G2 匹配（AI 工具 `cad.match_surface`）：第三行也对齐，主曲率差 ≈ 0；
 *  ⑥ 失败：沿边规格不同 → 服务端原文（「无法精确匹配边界…」），文档零写入；
 *  ⑦ keepTarget=false：同一条 undo 里更新源面并删除目标面；undo 恢复；
 *  ⑧ HTTP 直连：合法 200 + snapshot（poles/deviation/sourceSide）；畸形 400
 *     （带 field）；规格不匹配 422；无 binary 503 `geometry-native-unavailable`；
 *  ⑨ 无 native：命令禁用且 title 明示 surfaceMatch/native，点击不发
 *     `/api/native/surface/*` 请求，不写文档；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言数：native 模式 ≥ 30、无 native 模式 ≥ 12（两种模式本文件都跑）。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P306_PORT ?? 5431)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p306-arch-data'
const WORKSPACE_DIR = '/tmp/p306-arch-workspace'
const LOG_PATH = resolve(HERE, 'p306-verify-log.txt')
const DEFAULT_NATIVE_BIN = '/tmp/bio-occt-sidecar-p306/bin/bio-occt-sidecar'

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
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

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(path)
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

const explicitBin = process.env['BIO_OCCT_NATIVE_BIN']
const nativeAvailable =
  explicitBin !== undefined
    ? explicitBin.trim() !== '' && existsSync(explicitBin.trim())
    : existsSync(DEFAULT_NATIVE_BIN)
const nativeBin = explicitBin !== undefined ? explicitBin.trim() : DEFAULT_NATIVE_BIN

function startServer() {
  const lines = []
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    // 文档后端仍用 wasm：原生侧只提供 `/api/native/surface/*`（控制网/匹配），
    // 与 P274 同口径。否则 demo 的 solid 服务层会因为 K3 body 内核未接线而退出。
    BIO_GEOMETRY_RUNTIME: 'wasm',
  }
  if (nativeAvailable) {
    env.BIO_OCCT_NATIVE_BIN = nativeBin
  } else {
    delete env.BIO_OCCT_NATIVE_BIN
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
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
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

function portInUse(port) {
  return new Promise((resolvePort) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolvePort(true)
    })
    socket.once('error', () => resolvePort(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolvePort(false)
    })
  })
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** clamped 均匀节点（与文档校验器/原生 createBsplineSurface 同口径）。 */
function clampedKnots(poleCount, degree) {
  const internal = poleCount - degree - 1
  const knots = [0]
  const multiplicities = [degree + 1]
  for (let index = 1; index <= internal; index += 1) {
    knots.push(index / (internal + 1))
    multiplicities.push(1)
  }
  knots.push(1)
  multiplicities.push(degree + 1)
  return { knots, multiplicities }
}

/** 文档级 NURBS 曲面创建体（节点按 clamped 均匀生成）。 */
function nurbsBody(poles, degreeU, degreeV) {
  const rows = poles.length
  const columns = poles[0].length
  const u = clampedKnots(rows, degreeU)
  const v = clampedKnots(columns, degreeV)
  return {
    kind: 'nurbs-surface',
    degreeU,
    degreeV,
    poles,
    knotsU: u.knots,
    multiplicitiesU: u.multiplicities,
    knotsV: v.knots,
    multiplicitiesV: v.multiplicities,
    closedU: false,
    closedV: false,
  }
}

/** 源面：4×4 平面 z=0（u、v 各 0..3），双 3 度。 */
const SOURCE_POLES = Array.from({ length: 4 }, (_, u) =>
  Array.from({ length: 4 }, (_, v) => [u, v, 0]),
)
/** 目标面：v=0 边界是 y=4 / z=0 的直线，向 -y / +z 弯曲（抛物柱）。 */
const TARGET_POLES = Array.from({ length: 4 }, (_, u) =>
  Array.from({ length: 4 }, (_, v) => [u, 4 - 0.25 * v * v, 0.5 * v]),
)
/** 3×3 / 双 2 度：用来验证「沿边规格不同 → 明确拒绝」。 */
const SMALL_POLES = Array.from({ length: 3 }, (_, u) =>
  Array.from({ length: 3 }, (_, v) => [u, v, 0]),
)

let browser = null
let page = null
let fatal = null
let server = null
const pageErrors = []
const consoleErrors = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P306_PORT`)
  }
  server = startServer()
  note(
    `演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，` +
      `native=${nativeAvailable ? nativeBin : '不可用'}）`,
  )
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1680, height: 980 } })
  page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const failedResponses = []
  page.on('response', (response) => {
    if (response.status() < 400) return
    failedResponses.push(`${response.status()} ${response.url()}`)
  })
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

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const historyDepth = async () => (await geoState()).history.depth
  const historyLabel = async () => (await geoState()).history.undoLabel
  const nurbsSurface = (id) =>
    page.evaluate((objectId) => window.__cad3dGeo.nurbsSurface(objectId), id)
  const callAiTool = (name, args) =>
    page.evaluate(
      ([toolName, toolArgs]) => window.__cad3dGeo.callAiTool(toolName, toolArgs),
      [name, args ?? {}],
    )
  const selectMany = (ids) =>
    page.evaluate((objectIds) => window.__cad3dGeo.selectMany(objectIds), ids)
  /** 通过页面会话建 NURBS 面：页面立刻同步（HTTP 写入不会推给页面）。 */
  const createSurface = (poles, degreeU, degreeV) =>
    page.evaluate(
      (body) => window.__cad3dGeo.session.create(body),
      nurbsBody(poles, degreeU, degreeV),
    )
  const undo = () => page.evaluate(() => window.__cad3dGeo.session.undo())
  const redo = () => page.evaluate(() => window.__cad3dGeo.session.redo())
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve('/tmp', name) })
    note(`截图 ${resolve('/tmp', name)}`)
  }

  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  const openSurfaceTab = async () => {
    await surfaceTab.first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const commandState = async (commandId) => {
    await openSurfaceTab()
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0) return null
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
      visible: await button.isVisible(),
    }
  }
  const clickCommand = async (commandId) => {
    await openSurfaceTab()
    await ribbonButton(commandId).first().click()
    await wait(500)
  }
  const dialog = (kind) => page.locator(`[data-geo-dialog="${kind}"]`)
  const dialogText = async (kind) => (await dialog(kind).innerText()).trim()
  /** 对话框**外壳**文本：标题/说明在宿主 header 里，表单本身只有 hint 与字段。 */
  const dialogRootText = async (kind) =>
    (
      await page
        .locator('.bio-geo-dialog')
        .filter({ has: page.locator(`[data-geo-dialog="${kind}"]`) })
        .innerText()
    ).trim()
  const dialogError = async (kind) =>
    (await dialog(kind).locator('.bio-geo-inline-error').innerText().catch(() => '')).trim()
  const selectParam = async (kind, param, value) => {
    await dialog(kind).locator(`[data-geo-param="${param}"]`).selectOption(value)
  }
  const checkParam = async (kind, param, checked) => {
    const checkbox = dialog(kind).locator(`[data-geo-param="${param}"]`)
    if (checked) await checkbox.check()
    else await checkbox.uncheck()
  }
  const submitDialog = () => page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  const waitDialogGone = async (kind) =>
    waitUntil(async () => (await dialog(kind).count()) === 0, `对话框 ${kind} 关闭`)

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  note('页面已加载：三维视口 + 几何面板')

  /* ───────── ① HTTP：建源面/目标面（一条 undo 各） ───────── */
  const depth0 = await historyDepth()
  const sourceCreated = await postJson('/api/geo/objects', nurbsBody(SOURCE_POLES, 3, 3))
  expect(sourceCreated.status === 200, 'HTTP 建源面（4×4 / 双 3 度）→ 200', String(sourceCreated.status))
  const sourceId = sourceCreated.json?.id
  expect(/^sf-\d+$/.test(String(sourceId)), '源面 id 是 sf- 前缀', String(sourceId))
  expect(
    sourceCreated.json?.history?.undoLabel === '创建 NURBS 曲面',
    '源面创建是一条 undo',
    String(sourceCreated.json?.history?.undoLabel),
  )
  const targetCreated = await postJson('/api/geo/objects', nurbsBody(TARGET_POLES, 3, 3))
  expect(targetCreated.status === 200, 'HTTP 建目标面 → 200', String(targetCreated.status))
  const targetId = targetCreated.json?.id
  expect(/^sf-\d+$/.test(String(targetId)), '目标面 id 是 sf- 前缀', String(targetId))
  expect(
    targetCreated.json?.history?.depth === depth0 + 2,
    '建两张面 = 两条 undo（服务端历史）',
    String(targetCreated.json?.history?.depth),
  )
  // HTTP 写入不会主动推给页面：重载一次让页面会话与文档对齐（也顺带验证持久化）。
  await page.reload({ waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(async () => (await geoState()).loaded === true, '重载后几何文档加载完成')
  await waitUntil(async () => (await historyDepth()) === depth0 + 2, '重载后历史深度 = 2')
  const sourceBefore = await nurbsSurface(sourceId)
  expect(
    sourceBefore?.poles?.[0]?.[3]?.[1] === 3,
    '源面初始边界在 y=3',
    JSON.stringify(sourceBefore?.poles?.[0]?.[3]),
  )

  /* ───────── ② 能力 + 功能区 ───────── */
  const status = await getJson('/api/native/surface/status')
  expect(
    nativeAvailable ? status.json?.surfaceMatch === true : status.json?.surfaceMatch !== true,
    nativeAvailable ? 'status 报告 surfaceMatch=true' : '无 native：status 不报告 surfaceMatch',
    JSON.stringify({ available: status.json?.available, surfaceMatch: status.json?.surfaceMatch }),
  )
  await openSurfaceTab()
  await waitUntil(
    async () => (await ribbonButton('cad3d.surface.match').count()) > 0,
    '功能区出现 cad3d.surface.match',
  )
  const commandBeforeSelect = await commandState('cad3d.surface.match')
  expect(
    nativeAvailable ? commandBeforeSelect?.disabled === false : commandBeforeSelect?.disabled === true,
    nativeAvailable ? 'native：匹配曲面命令可用' : '无 native：匹配曲面命令禁用',
    commandBeforeSelect?.title,
  )
  if (!nativeAvailable) {
    expect(
      /surfaceMatch/.test(commandBeforeSelect?.title ?? '') &&
        /native/i.test(commandBeforeSelect?.title ?? ''),
      '无 native：disabledReason 明示 surfaceMatch 与 native',
      commandBeforeSelect?.title,
    )
  }

  if (!nativeAvailable) {
    /* ───────── ⑨ 无 native：点击不发请求、不写文档、HTTP 503 ───────── */
    await selectMany([sourceId, targetId])
    const requests = []
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().includes('/api/native/surface/match')
      ) {
        requests.push(request.url())
      }
    })
    const depthBefore = await historyDepth()
    await openSurfaceTab()
    await ribbonButton('cad3d.surface.match').first().click({ force: true })
    await wait(600)
    expect(requests.length === 0, '无 native：禁用命令不发 POST /match', String(requests.length))
    expect(await historyDepth() === depthBefore, '无 native：文档零写入')
    const direct = await postJson('/api/native/surface/match', {
      source: { poles: SOURCE_POLES, degreeU: 3, degreeV: 3 },
      target: { poles: TARGET_POLES, degreeU: 3, degreeV: 3 },
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G1',
    })
    expect(direct.status === 503, '无 native：POST /match → 503', String(direct.status))
    expect(
      direct.json?.error?.code === 'geometry-native-unavailable',
      '无 native：503 错误码 geometry-native-unavailable',
      String(direct.json?.error?.code),
    )
    expect(
      /BIO_OCCT_NATIVE_BIN/.test(String(direct.json?.error?.message)),
      '无 native：503 原因含 BIO_OCCT_NATIVE_BIN',
      String(direct.json?.error?.message).slice(0, 100),
    )
    note('无 native 模式断言完成；跳过匹配几何部分')
  } else {
    /* ───────── ③ G0：命令 + 对话框 + 极点落文档 + 一条 undo ───────── */
    await selectMany([sourceId, targetId])
    await wait(300)
    const ready = await commandState('cad3d.surface.match')
    expect(ready?.disabled === false, '选中 2 个 NURBS 面：匹配命令可用', ready?.title)
    await clickCommand('cad3d.surface.match')
    await waitUntil(async () => (await dialog('surface-match').count()) === 1, '打开匹配对话框')
    const text = await dialogText('surface-match')
    const rootText = await dialogRootText('surface-match')
    expect(
      rootText.includes(String(sourceId)) && rootText.includes(String(targetId)),
      '对话框说明带源/目标对象 id',
      rootText.slice(0, 120),
    )
    expect(/G0/.test(text) && /G1/.test(text) && /G2/.test(text), '对话框列出 G0/G1/G2')
    expect(/一条 undo/.test(text), '对话框说明一条 undo')
    for (const param of ['continuity', 'sourceSide', 'targetSide', 'keepTarget']) {
      expect(
        (await dialog('surface-match').locator(`[data-geo-param="${param}"]`).count()) === 1,
        `对话框有 data-geo-param=${param}`,
      )
    }
    await selectParam('surface-match', 'continuity', 'G0')
    await selectParam('surface-match', 'sourceSide', 'v1')
    await selectParam('surface-match', 'targetSide', 'v0')
    await screenshot('p306-01-match-dialog.png')
    const depthBeforeG0 = await historyDepth()
    await submitDialog()
    await waitDialogGone('surface-match')
    await waitUntil(
      async () => (await historyDepth()) === depthBeforeG0 + 1,
      'G0 匹配写入一条 undo',
    )
    expect((await historyLabel()) === '更新 NURBS 曲面', 'G0 undo 标签 = 更新 NURBS 曲面', await historyLabel())
    const sourceG0 = await nurbsSurface(sourceId)
    expect(
      Math.abs(sourceG0.poles[0][3][1] - 4) < 1e-9 &&
        Math.abs(sourceG0.poles[3][3][1] - 4) < 1e-9 &&
        Math.abs(sourceG0.poles[3][3][2]) < 1e-9,
      'G0：源面 V=1 边界整行极点对齐目标边界（y=4、z=0）',
      JSON.stringify(sourceG0.poles[3][3]),
    )
    expect(
      sourceG0.poles[0][2][1] === 2 && sourceG0.poles[0][2][2] === 0,
      'G0：第二行极点不动（只对齐位置）',
      JSON.stringify(sourceG0.poles[0][2]),
    )
    expect(
      /G0 位置/.test(await toasts()) && /一条 undo/.test(await toasts()),
      'G0 toast 报告连续级别与一条 undo',
      (await toasts()).slice(0, 160),
    )

    /* undo / redo：边界恢复后再应用。 */
    const undoResult = await undo()
    expect(undoResult?.ok === true, 'undo 成功', JSON.stringify(undoResult).slice(0, 100))
    const undoneG0 = await nurbsSurface(sourceId)
    expect(Math.abs(undoneG0.poles[0][3][1] - 3) < 1e-9, 'undo：源面边界恢复 y=3', JSON.stringify(undoneG0.poles[0][3]))
    const redoResult = await redo()
    expect(redoResult?.ok === true, 'redo 成功', JSON.stringify(redoResult).slice(0, 100))
    const redoneG0 = await nurbsSurface(sourceId)
    expect(Math.abs(redoneG0.poles[0][3][1] - 4) < 1e-9, 'redo：边界重新对齐 y=4')

    /* ───────── ④ G1：第二行也对齐 ───────── */
    await clearToasts()
    await selectMany([sourceId, targetId])
    await clickCommand('cad3d.surface.match')
    await waitUntil(async () => (await dialog('surface-match').count()) === 1, '再次打开匹配对话框')
    await selectParam('surface-match', 'continuity', 'G1')
    await selectParam('surface-match', 'sourceSide', 'v1')
    await selectParam('surface-match', 'targetSide', 'v0')
    const depthBeforeG1 = await historyDepth()
    await submitDialog()
    await waitDialogGone('surface-match')
    await waitUntil(
      async () => (await historyDepth()) === depthBeforeG1 + 1,
      'G1 匹配写入一条 undo',
    )
    const sourceG1 = await nurbsSurface(sourceId)
    expect(
      Math.abs(sourceG1.poles[0][3][1] - 4) < 1e-9,
      'G1：边界仍对齐 y=4',
      JSON.stringify(sourceG1.poles[0][3]),
    )
    expect(
      Math.abs(sourceG1.poles[0][2][1] - 3.75) < 1e-9 &&
        Math.abs(sourceG1.poles[0][2][2] - 0.5) < 1e-9,
      'G1：第二行极点 = 目标第二行（y=3.75、z=0.5）',
      JSON.stringify(sourceG1.poles[0][2]),
    )
    expect(/G1 切向/.test(await toasts()), 'G1 toast 报告切向匹配', (await toasts()).slice(0, 160))
    await screenshot('p306-02-matched-g1.png')

    /* ───────── ⑤ G2：AI 工具 + 第三行对齐 ───────── */
    const pair2Source = await createSurface(SOURCE_POLES, 3, 3)
    const pair2Target = await createSurface(TARGET_POLES, 3, 3)
    expect(pair2Source?.ok === true && pair2Target?.ok === true, '页面会话建 G2 用源/目标面')
    const source2 = pair2Source?.id
    const target2 = pair2Target?.id
    const depthBeforeG2 = await historyDepth()
    const aiG2 = await callAiTool('cad.match_surface', {
      sourceId: source2,
      targetId: target2,
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G2',
    })
    expect(aiG2.ok === true, 'cad.match_surface G2 → ok', JSON.stringify(aiG2).slice(0, 200))
    expect(aiG2.value?.continuity === 'G2', 'AI 结果回连续级别 G2', JSON.stringify(aiG2.value?.continuity))
    expect(
      typeof aiG2.value?.maxPosition === 'number' && aiG2.value.maxPosition < 1e-9,
      'AI 结果回实测最大缝隙 < 1e-9',
      String(aiG2.value?.maxPosition),
    )
    expect(
      typeof aiG2.value?.maxCurvatureDelta === 'number' && aiG2.value.maxCurvatureDelta < 1e-9,
      'AI 结果回主曲率差 < 1e-9',
      String(aiG2.value?.maxCurvatureDelta),
    )
    expect(aiG2.value?.history?.undoLabel === '更新 NURBS 曲面', 'G2 一条 undo', aiG2.value?.history?.undoLabel)
    expect((await historyDepth()) === depthBeforeG2 + 1, 'G2 历史深度 +1', String(await historyDepth()))
    const sourceG2 = await nurbsSurface(source2)
    expect(
      Math.abs(sourceG2.poles[0][1][1] - 3) < 1e-9 &&
        Math.abs(sourceG2.poles[0][1][2] - 1) < 1e-9,
      'G2：第三行极点 = 目标第三行（y=3、z=1）',
      JSON.stringify(sourceG2.poles[0][1]),
    )

    /* ───────── ⑥ 失败：沿边规格不同 → 原文 + 零写入 ───────── */
    const smallCreated = await createSurface(SMALL_POLES, 2, 2)
    expect(smallCreated?.ok === true, '页面会话建 3×3 源面')
    const smallId = smallCreated?.id
    const depthBeforeFail = await historyDepth()
    const failed = await callAiTool('cad.match_surface', {
      sourceId: smallId,
      targetId: targetId,
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G0',
    })
    expect(failed.ok === false, '规格不同：AI 工具明确失败', JSON.stringify(failed).slice(0, 200))
    expect(
      /无法精确匹配边界/.test(String(failed.error)) && /极点/.test(String(failed.error)),
      '规格不同：返回可操作原文（含极点/次数）',
      String(failed.error).slice(0, 160),
    )
    expect((await historyDepth()) === depthBeforeFail, '失败零写入（历史深度不变）', String(await historyDepth()))
    const unchangedSmall = await nurbsSurface(smallId)
    expect(
      Math.abs(unchangedSmall.poles[0][2][1] - 2) < 1e-9,
      '失败：源面极点不变',
      JSON.stringify(unchangedSmall.poles[0][2]),
    )

    /* ───────── ⑦ keepTarget=false：同一条 undo 更新源面 + 删除目标面 ───────── */
    const pair3Source = await createSurface(SOURCE_POLES, 3, 3)
    const pair3Target = await createSurface(TARGET_POLES, 3, 3)
    expect(pair3Source?.ok === true && pair3Target?.ok === true, '页面会话建 keepTarget 用源/目标面')
    const source3 = pair3Source?.id
    const target3 = pair3Target?.id
    await selectMany([source3, target3])
    await clickCommand('cad3d.surface.match')
    await waitUntil(async () => (await dialog('surface-match').count()) === 1, '第三次打开匹配对话框')
    await selectParam('surface-match', 'continuity', 'G1')
    await selectParam('surface-match', 'sourceSide', 'v1')
    await selectParam('surface-match', 'targetSide', 'v0')
    await checkParam('surface-match', 'keepTarget', false)
    const depthBeforeKeep = await historyDepth()
    await submitDialog()
    await waitDialogGone('surface-match')
    await waitUntil(
      async () => (await objectsOf()).every((object) => object.id !== target3),
      'keepTarget=false 删除目标面',
    )
    expect((await historyDepth()) === depthBeforeKeep + 1, 'keepTarget=false：仍是一条 undo', String(await historyDepth()))
    expect(/目标面已删除/.test(await toasts()), 'keepTarget=false：toast 明示目标面已删除', (await toasts()).slice(0, 160))
    const afterKeep = await nurbsSurface(source3)
    expect(Math.abs(afterKeep.poles[0][3][1] - 4) < 1e-9, 'keepTarget=false：源面已匹配')
    await undo()
    await waitUntil(
      async () => (await objectsOf()).some((object) => object.id === target3),
      'undo 恢复目标面',
    )
    const restoredSource = await nurbsSurface(source3)
    expect(Math.abs(restoredSource.poles[0][3][1] - 3) < 1e-9, 'undo：源面边界恢复且目标面回来')

    /* ───────── ⑧ HTTP 直连：200 / 400 / 422 ───────── */
    const httpOk = await postJson('/api/native/surface/match', {
      source: { poles: SOURCE_POLES, degreeU: 3, degreeV: 3 },
      target: { poles: TARGET_POLES, degreeU: 3, degreeV: 3 },
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G1',
    })
    expect(httpOk.status === 200, 'POST /api/native/surface/match → 200', String(httpOk.status))
    const snapshot = httpOk.json?.snapshot
    expect(snapshot?.sourceSide === 'v1' && snapshot?.targetSide === 'v0', 'HTTP snapshot 带边选择')
    expect(
      Array.isArray(snapshot?.poles) && snapshot.poles.length === 4 && snapshot.poles[0]?.length === 4,
      'HTTP snapshot 带 4×4 匹配后极点',
      JSON.stringify(snapshot?.poles?.length),
    )
    expect(
      typeof snapshot?.deviation?.maxPosition === 'number' && snapshot.deviation.maxPosition < 1e-9,
      'HTTP snapshot 带实测缝隙',
      String(snapshot?.deviation?.maxPosition),
    )
    const httpBad = await postJson('/api/native/surface/match', {
      source: { poles: SOURCE_POLES, degreeU: 3, degreeV: 3 },
      target: { poles: TARGET_POLES, degreeU: 3, degreeV: 3 },
      sourceSide: 'e0',
      targetSide: 'v0',
      continuity: 'G1',
    })
    expect(httpBad.status === 400, 'HTTP 非法边 → 400', String(httpBad.status))
    expect(httpBad.json?.error?.field === 'sourceSide', 'HTTP 400 带 field=sourceSide', String(httpBad.json?.error?.field))
    const httpRational = await postJson('/api/native/surface/match', {
      source: { poles: SOURCE_POLES, weights: [[1]], degreeU: 3, degreeV: 3 },
      target: { poles: TARGET_POLES, degreeU: 3, degreeV: 3 },
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G1',
    })
    expect(httpRational.status === 400, 'HTTP 有理曲面 → 400', String(httpRational.status))
    const httpMismatch = await postJson('/api/native/surface/match', {
      source: { poles: SMALL_POLES, degreeU: 2, degreeV: 2 },
      target: { poles: TARGET_POLES, degreeU: 3, degreeV: 3 },
      sourceSide: 'v1',
      targetSide: 'v0',
      continuity: 'G0',
    })
    expect(httpMismatch.status === 422, 'HTTP 规格不同 → 422', String(httpMismatch.status))
    expect(
      /无法精确匹配边界/.test(String(httpMismatch.json?.error?.message)),
      'HTTP 422 保留 sidecar 原文',
      String(httpMismatch.json?.error?.message).slice(0, 100),
    )
  }

  /* ───────── ⑩ 页面健康 ───────── */
  await wait(300)
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/favicon|ResizeObserver loop|WebGL|GL_INVALID|GPU stall/i.test(entry.text) &&
      !/Failed to load resource.*(404|503)/.test(entry.text) &&
      !/\/api\/struct\//.test(entry.url ?? '') &&
      !/\/api\/native\//.test(entry.url ?? ''),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole).slice(0, 200))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  // 无 native 模式：文档曲面重建本来就会 503 `/api/native/surface*`（控制网不可用），
  // 这是被显式禁用的预期结果，不算意外响应。
  const unexpectedFailed = failedResponses.filter(
    (line) =>
      !/\/api\/struct\//.test(line) &&
      !/\/api\/native\/surface\/(match|status)/.test(line) &&
      !/\/api\/solid\/status/.test(line) &&
      (nativeAvailable || !/\/api\/native\/surface/.test(line)),
  )
  expect(unexpectedFailed.length === 0, '无额外 4xx/5xx 响应', unexpectedFailed.join(' | '))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (page !== null) await page.close().catch(() => {})
    if (browser !== null) await browser.close().catch(() => {})
  } catch {
    // 收尾失败不掩盖主结果。
  }
  // P310：演示服务（及其 native sidecar）的 stdout/stderr 管道会在结果落盘后
  // 继续拖住事件循环（旧脚本只设 exitCode，进程实际不退）。显式停掉子进程并
  // 退出，保证验收脚本以确定的 0/1 结束，不依赖句柄自然释放。
  if (server !== null) {
    try {
      server.child.kill('SIGTERM')
      await wait(300)
      server.child.kill('SIGKILL')
      server.child.unref?.()
    } catch {
      // 已退出。
    }
  }
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`结果：${passed}/${checks.length} PASS${failed === 0 ? '，0 FAIL' : `，${failed} FAIL`}`)
  if (fatal !== null) note(`致命错误：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  note(`模式：${nativeAvailable ? `native（${nativeBin}）` : '无 native（显式禁用）'}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志：${LOG_PATH}`)
  process.exit(failed > 0 || fatal !== null ? 1 : 0)
}
