/**
 * P258 真机验收：**S5 曲面控制网 / 分析（能落地部分）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p258-acceptance.mjs
 *
 * 演示范式（端口 5698，隔离 /tmp/p258-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 能力表：`surfaceControlNet` 仍是 native-only（wasm 恒 false，K1 口径）；
 *  ② `/api/native/surface/status` 的可用性视图：
 *     - 有 `BIO_OCCT_NATIVE_BIN`（真机 /tmp/bio-occt-sidecar）：available=true；
 *     - 没有 binary：available=false + 可读原因（含环境变量名），命令禁用、
 *       请求 503、覆盖层空——**明确原因、不伪造**；
 *  ③ `/api/geo/surface/analyze`：曲率/拔模/断面/统计（只读）——面积 8、体积 0
 *     （非闭合面）与 400 拒绝；
 *  ④ 功能区新增「控制网」4 条 +「分析」5 条命令；
 *  ⑤ 曲面分析（平面四边面 4×2 m）：
 *     - 曲率：覆盖层可见、4 个顶点值、面板行显示"高斯"、只读（无 undo/对象数不变）；
 *     - 拔模角：+Z 拉拔全部 +90°、水平 2 面；
 *     - 断面：切到 Right 工作平面、offset 1 → 2 段/总长 2 m/开放链 1；
 *     - 面积/体积：8 m² / 体积 —、非闭合 warning；
 *     - 「关闭分析」只清覆盖层（面板缓存保留）；
 *     - 未选/选曲线时命令禁用并给原因；
 *  ⑥ 旋转面数值：内核面积 18π m²、z=1 断面 2 个闭合环（总长 ≈ 6π）、
 *     +Z 拔模 min −90/max +90、倒扣 108/竖直 216/水平 216 面；
 *  ⑦ native 可用时（真机）：控制网曲面 → 4 极点/4 段/未修剪面 8 m²/2 三角形；
 *     真实鼠标拖动极点 → SetPole + 重建面（面积变化、一条请求、不写文档）；
 *     「重建控制网面」/「移动极点…」对话框/「关闭控制网」；
 *  ⑧ native 不可用时：控制网命令禁用、title 含原因、点击不发请求、覆盖层保持空；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言总数：native 可用模式 **77**、不可用模式 **75**（两种模式本文件都跑过）。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P258_PORT ?? 5698)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p258-arch-data'
const WORKSPACE_DIR = '/tmp/p258-arch-workspace'
const LOG_PATH = resolve(HERE, 'p258-verify-log.txt')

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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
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

/** 夹具：4×2 m 方形平面、旋转轮廓（内径 1 / 外径 2 / 高 2）。 */
const CURVE_PAYLOADS = {
  square: {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 2, 0],
      [0, 2, 0],
    ],
    closed: true,
  },
  revolveProfile: {
    kind: 'polyline',
    points: [
      [1, 0, 0],
      [2, 0, 0],
      [2, 0, 2],
      [1, 0, 2],
    ],
    closed: true,
  },
}

const ANALYSIS_MESH = {
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  indices: [0, 1, 2, 0, 2, 3],
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P258_PORT`)
  }
  server = startServer()
  note(
    `演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，` +
      `BIO_OCCT_NATIVE_BIN=${process.env['BIO_OCCT_NATIVE_BIN'] ?? '（未设置）'}）`,
  )
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造夹具 + 内核预热 ───────── */
  const ids = {}
  let createOk = true
  for (const [name, payload] of Object.entries(CURVE_PAYLOADS)) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && response.json?.document !== undefined) {
      // 文档级 create 的响应是整份文档；用刚建对象的名字/类型找回 id。
    }
    if (response.status === 200) {
      const objects = Array.isArray(response.json?.document?.objects)
        ? response.json.document.objects
        : []
      const created = objects.filter((object) => object.kind === payload.kind).at(-1)
      if (created !== undefined) ids[name] = created.id
    }
    if (ids[name] === undefined) {
      createOk = false
      note(`FAIL 创建 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(createOk, 'API 创建夹具曲线', JSON.stringify(ids))
  const surfaceResponse = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.square],
  })
  const planar =
    surfaceResponse.json?.document?.objects?.filter((object) => object.kind === 'planar-surface').at(-1)?.id
  expect(planar !== undefined, 'API 创建方形平面面', String(planar))
  const revolveResponse = await postJson('/api/geo/objects', {
    kind: 'revolve-surface',
    profile: ids.revolveProfile,
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: Math.PI * 2,
  })
  const revolve =
    revolveResponse.json?.document?.objects
      ?.filter((object) => object.kind === 'revolve-surface')
      .at(-1)?.id
  expect(revolve !== undefined, 'API 创建整圆旋转面', String(revolve))

  // 预热 wasm 内核：首个曲面请求撞上 worker 启动会得到 503（控制台噪声）。
  const warm = await getJson('/api/solid/status')
  expect(warm.status === 200, 'wasm 内核预热成功', String(warm.status))

  /* ───────── ② 能力表（K1）与原生可用性 ───────── */
  const status = await getJson('/api/solid/status')
  const features = Array.isArray(status.json?.features) ? status.json.features : []
  const controlNetFeature = features.find((item) => item.feature === 'surfaceControlNet')
  expect(
    controlNetFeature !== undefined &&
      controlNetFeature.nativeOnly === true &&
      controlNetFeature.available === false,
    '能力表 surfaceControlNet = native-only 且当前 wasm 不可用',
    JSON.stringify(controlNetFeature),
  )
  const nativeStatus = await getJson('/api/native/surface/status')
  const nativeAvailable = nativeStatus.json?.available === true
  note(
    `原生控制网可用性：${nativeAvailable ? '可用' : '不可用'}（${String(
      nativeStatus.json?.reason ?? nativeStatus.json?.occtVersion ?? '',
    ).slice(0, 160)}）`,
  )
  expect(nativeStatus.status === 200, '原生曲面可用性视图 200')
  if (nativeAvailable) {
    expect(
      typeof nativeStatus.json?.occtVersion === 'string' && nativeStatus.json.occtVersion !== '',
      '原生 sidecar 可用并报告 OCCT 版本',
      String(nativeStatus.json?.occtVersion),
    )
  } else {
    expect(
      typeof nativeStatus.json?.reason === 'string' &&
        /BIO_OCCT_NATIVE_BIN/.test(nativeStatus.json.reason),
      '无 binary：不可用原因含 BIO_OCCT_NATIVE_BIN',
      String(nativeStatus.json?.reason).slice(0, 160),
    )
  }

  /* ───────── ③ 分析 HTTP：只读 + 拒绝 ───────── */
  const badKind = await postJson('/api/geo/surface/analyze', { kind: 'zebra', mesh: ANALYSIS_MESH })
  expect(badKind.status === 400, '分析未知 kind → 400', String(badKind.status))
  expect(
    badKind.json?.error?.code === 'geo-invalid-parameter' && badKind.json?.error?.field === 'kind',
    '分析未知 kind 的 code/field 正确',
    JSON.stringify(badKind.json?.error),
  )
  const badMesh = await postJson('/api/geo/surface/analyze', {
    kind: 'statistics',
    mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] },
  })
  expect(badMesh.status === 400, '分析越界索引 → 400', String(badMesh.status))
  const httpStats = await postJson('/api/geo/surface/analyze', {
    kind: 'statistics',
    mesh: ANALYSIS_MESH,
  })
  expect(
    httpStats.status === 200 && Math.abs(httpStats.json?.analysis?.area - 1) < 1e-9,
    '分析 HTTP：1 m² 四边形面积 = 1',
    String(httpStats.json?.analysis?.area),
  )
  const httpSection = await postJson('/api/geo/surface/analyze', {
    kind: 'section',
    mesh: ANALYSIS_MESH,
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
  })
  expect(
    httpSection.status === 200 && httpSection.json?.analysis?.segmentCount === 0,
    '分析 HTTP：z=0.5 不切平面网格 → 0 段',
    String(httpSection.json?.analysis?.segmentCount),
  )

  /* ───────── ④ 打开页面并同步 ───────── */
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

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectsOf = async () => (await geoState()).document.objects
  const surfaceRecord = (id) =>
    page.evaluate((objectId) => window.__cad3dGeo.surfaceSession.getInfo(objectId) ?? null, id)
  const surfaceAnalysis = () => page.evaluate(() => window.__cad3dGeo.surfaceAnalysis())
  const controlNet = () => page.evaluate(() => window.__cad3dGeo.controlNet())
  const selectMany = (list) =>
    page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
  const selectNone = () => page.evaluate(() => window.__cad3dGeo.selectNone())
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
    await wait(400)
  }
  const dialog = (kind) => page.locator(`[data-geo-dialog="${kind}"]`)
  const dialogCount = async (kind) => dialog(kind).count()
  const fillParam = async (kind, param, value) => {
    const input = dialog(kind).locator(`[data-geo-param="${param}"]`)
    await input.fill(String(value))
  }
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  }
  const waitDialogGone = async (kind) =>
    waitUntil(async () => (await dialog(kind).count()) === 0, `对话框 ${kind} 关闭`)

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const fixtureCount = Object.keys(CURVE_PAYLOADS).length + 2
  const synced = await waitUntil(
    async () => {
      const count = (await objectsOf()).length
      return count >= fixtureCount ? count : 0
    },
    `UI 同步 ${fixtureCount} 个夹具对象`,
  )
  expect(synced >= fixtureCount, `页面加载并同步 ≥${fixtureCount} 个夹具对象`, String(synced))

  /* ───────── ⑤ 功能区：两个新组、9 条命令 ───────── */
  await openSurfaceTab()
  const groupLabels = await page.locator('.bio-shell-ribbon-group-label').allInnerTexts()
  expect(
    groupLabels.some((label) => label.includes('控制网')) &&
      groupLabels.some((label) => label.includes('分析')),
    '功能区显示「控制网」「分析」两个组',
    groupLabels.join(' / '),
  )
  for (const commandId of [
    'cad3d.surface.control-net',
    'cad3d.surface.control-pole',
    'cad3d.surface.control-net-rebuild',
    'cad3d.surface.control-net-off',
    'cad3d.surface.analysis-curvature',
    'cad3d.surface.analysis-draft',
    'cad3d.surface.analysis-section',
    'cad3d.surface.analysis-stats',
    'cad3d.surface.analysis-off',
  ]) {
    const button = ribbonButton(commandId).first()
    expect((await button.count()) > 0 && (await button.isVisible()), `功能区显示 ${commandId}`)
  }

  /* ───────── ⑥ 原生不可用：明确原因、不伪造 ───────── */
  if (!nativeAvailable) {
    const before = await controlNet()
    for (const commandId of [
      'cad3d.surface.control-net',
      'cad3d.surface.control-pole',
      'cad3d.surface.control-net-rebuild',
      'cad3d.surface.control-net-off',
    ]) {
      const state = await commandState(commandId)
      expect(state !== null && state.disabled === true, `${commandId} 禁用（无 binary）`)
      expect(/BIO_OCCT_NATIVE_BIN/.test(state?.title ?? ''), `${commandId} title 明示环境变量原因`, state?.title)
    }
    // 直接点触发一次：只报告原因、不发原生请求。按钮是 disabled，Playwright
    // 的普通 click 会等它可用而超时；force 点是为了验证"即使点到也只播报原因"。
    const requests = []
    page.on('request', (request) => {
      if (request.url().includes('/api/native/surface/')) requests.push(request.url())
    })
    await openSurfaceTab()
    await ribbonButton('cad3d.surface.control-net').first().click({ force: true })
    await wait(600)
    await wait(400)
    const after = await controlNet()
    expect(after.overlay.visible === false && after.state.net === null, '无 binary 时点击不伪造控制网')
    expect(requests.length === 0, '禁用命令不调用 /api/native/surface/*', String(requests.length))
    const call = await postJson('/api/native/surface', {
      poles: [
        [
          [0, 0, 0],
          [0, 1, 0],
        ],
        [
          [1, 0, 0],
          [1, 1, 0],
        ],
      ],
    })
    expect(call.status === 503, '无 binary 时 POST /api/native/surface → 503', String(call.status))
    expect(
      call.json?.error?.code === 'geometry-native-unavailable',
      '无 binary 的错误码 = geometry-native-unavailable',
      String(call.json?.error?.code),
    )
    expect(
      /BIO_OCCT_NATIVE_BIN/.test(String(call.json?.error?.message)),
      '无 binary 的 503 message 含环境变量指引',
      String(call.json?.error?.message).slice(0, 120),
    )
    expect(
      after.state.status !== null && after.state.status.available === false,
      '控制网会话记录不可用状态（面板显示原因）',
      after.summary,
    )
    expect(before.state.net === null, '初始没有控制网（不预建）')
  }

  /* ───────── ⑦ 曲面分析：曲率（只读） ───────── */
  await selectMany([planar])
  await waitUntil(async () => (await surfaceRecord(planar))?.hasMesh === true, '平面面内核网格就绪')
  const depthBeforeAnalysis = await historyDepth()
  const countBeforeAnalysis = (await objectsOf()).length
  const curvatureReady = await commandState('cad3d.surface.analysis-curvature')
  expect(curvatureReady !== null && curvatureReady.disabled === false, '1 张曲面：曲率分析可用')
  await clickCommand('cad3d.surface.analysis-curvature')
  await waitUntil(async () => (await surfaceAnalysis()).last?.kind === 'curvature', '曲率分析返回')
  const curvature = await surfaceAnalysis()
  expect(curvature.overlay.visible === true && curvature.overlay.objectId === planar, '曲率覆盖层可见且指向选中曲面', JSON.stringify(curvature.overlay))
  expect(curvature.overlay.vertexValueCount === 4, '曲率逐顶点值 = 4', String(curvature.overlay.vertexValueCount))
  expect(
    (curvature.last?.analysis?.interiorVertices ?? -1) === 0,
    '4×2 平面面 4 个顶点都是边界顶点（离散口径）',
    String(curvature.last?.analysis?.interiorVertices),
  )
  expect((await historyDepth()) === depthBeforeAnalysis, '曲率分析不写文档（undo 深度不变）')
  expect((await objectsOf()).length === countBeforeAnalysis, '曲率分析不产生新对象')
  const panel = page.locator('.bio-geo-panel')
  expect(
    /高斯/.test(await panel.locator('[data-role="surface-curvature"]').innerText()),
    '面板曲率行显示高斯结果',
    await panel.locator('[data-role="surface-curvature"]').innerText(),
  )
  await screenshot('p258-curvature.png')

  /* ───────── ⑧ 拔模角（对话框） ───────── */
  await clickCommand('cad3d.surface.analysis-draft')
  await waitUntil(async () => (await dialogCount('surface-analysis-draft')) === 1, '拔模角对话框打开')
  await submitDialog()
  await waitUntil(async () => (await surfaceAnalysis()).last?.kind === 'draft', '拔模角分析返回')
  const draft = (await surfaceAnalysis()).last.analysis
  expect(Math.abs(draft.min - 90) < 1e-6 && Math.abs(draft.max - 90) < 1e-6, '水平面 +Z 拔模角 = 90°', `${draft.min}..${draft.max}`)
  expect(draft.horizontalFaces === 2 && draft.undercutFaces === 0, '水平面：2 个水平面、0 倒扣', JSON.stringify({ h: draft.horizontalFaces, u: draft.undercutFaces }))
  expect((await surfaceAnalysis()).overlay.mode === 'draft', '拔模覆盖层模式 = draft')
  expect(/90\.00°/.test(await panel.locator('[data-role="surface-draft"]').innerText()), '面板拔模行显示 90°')
  await screenshot('p258-draft.png')

  /* ───────── ⑨ 断面（Right 工作平面 + offset 1） ───────── */
  await page.evaluate(() => window.__cad3dGeo.cplanePreset('right'))
  await wait(300)
  await clickCommand('cad3d.surface.analysis-section')
  await waitUntil(async () => (await dialogCount('surface-analysis-section')) === 1, '断面对话框打开')
  await fillParam('surface-analysis-section', 'offset', '1')
  await submitDialog()
  await waitUntil(async () => (await surfaceAnalysis()).last?.kind === 'section', '断面分析返回')
  const section = (await surfaceAnalysis()).last.analysis
  expect(section.plane.origin[0] === 1, '断面平面 origin.x = 1（Right + offset 1）', JSON.stringify(section.plane))
  expect(section.segmentCount === 2, '4×2 面 x=1 切口 = 2 段（三角剖分）', String(section.segmentCount))
  expect(Math.abs(section.totalLength - 2) < 1e-9, '切口总长 = 2 m', String(section.totalLength))
  expect(section.closedLoopCount === 0 && section.openChainCount === 1, '切口是 1 条开放链', JSON.stringify({ c: section.closedLoopCount, o: section.openChainCount }))
  expect((await surfaceAnalysis()).overlay.mode === 'section', '断面覆盖层模式 = section')
  expect(/2 段、总长 2/.test(await panel.locator('[data-role="surface-section"]').innerText()), '面板断面行显示 2 段/2 m')
  await screenshot('p258-section.png')

  /* ───────── ⑩ 面积/体积 + 关闭分析 ───────── */
  await clickCommand('cad3d.surface.analysis-stats')
  await waitUntil(async () => (await surfaceAnalysis()).last?.kind === 'statistics', '统计返回')
  const statistics = (await surfaceAnalysis()).last.analysis
  expect(Math.abs(statistics.area - 8) < 1e-9, '平面面面积 = 8 m²', String(statistics.area))
  expect(statistics.absVolume === 0 && statistics.watertight === false, '非闭合面体积 = 0、水密 = false')
  expect(
    Array.isArray(statistics.warnings) && statistics.warnings.length > 0,
    '统计给出非闭合 warning',
    statistics.warnings?.[0],
  )
  expect(/体积 —/.test(await panel.locator('[data-role="surface-statistics"]').innerText()), '面板面积/体积行显示体积 —')
  await clickCommand('cad3d.surface.analysis-off')
  await waitUntil(async () => (await surfaceAnalysis()).overlay.visible === false, '关闭分析清空覆盖层')
  expect((await surfaceAnalysis()).last !== null, '关闭覆盖层不丢面板缓存（只读分析结果保留）')

  /* ───────── ⑪ 面板行即分析入口 ───────── */
  await panel.locator('[data-role="surface-curvature"]').first().click()
  await waitUntil(async () => (await surfaceAnalysis()).overlay.mode === 'curvature', '面板曲率入口重跑分析')
  expect(true, '面板曲率行点击 = 同一只读分析')

  /* ───────── ⑫ 选择约束 ───────── */
  await selectNone()
  await wait(300)
  const noneSelected = await commandState('cad3d.surface.analysis-curvature')
  expect(noneSelected !== null && noneSelected.disabled === true, '未选择：分析命令禁用')
  expect(/先选中 1 张曲面/.test(noneSelected?.title ?? ''), '未选择原因可读', noneSelected?.title)
  await selectMany([ids.square])
  await wait(300)
  const curveSelected = await commandState('cad3d.surface.analysis-curvature')
  expect(curveSelected !== null && curveSelected.disabled === true, '选中曲线：分析命令禁用')
  expect(/不是曲面/.test(curveSelected?.title ?? ''), '非曲面原因可读', curveSelected?.title)

  /* ───────── ⑬ 旋转面：面积 / 断面闭环 / 拔模 ───────── */
  await selectMany([revolve])
  await waitUntil(async () => (await surfaceRecord(revolve))?.hasMesh === true, '旋转面内核网格就绪')
  const revolveRecord = await surfaceRecord(revolve)
  expect(Math.abs((revolveRecord?.area ?? 0) - 18 * Math.PI) < 1e-6, '旋转面内核面积 = 18π m²', String(revolveRecord?.area))
  await clickCommand('cad3d.surface.analysis-curvature')
  await waitUntil(async () => (await surfaceAnalysis()).last?.objectId === revolve, '旋转面曲率分析返回')
  await page.evaluate(() => window.__cad3dGeo.cplanePreset('top'))
  await wait(250)
  await clickCommand('cad3d.surface.analysis-section')
  await waitUntil(async () => (await dialogCount('surface-analysis-section')) === 1, '旋转面断面对话框打开')
  await fillParam('surface-analysis-section', 'offset', '1')
  await submitDialog()
  await waitUntil(
    async () => (await surfaceAnalysis()).last?.kind === 'section' && (await surfaceAnalysis()).last?.objectId === revolve,
    '旋转面断面返回',
  )
  const revolveSection = (await surfaceAnalysis()).last.analysis
  expect(revolveSection.closedLoopCount === 2, '旋转面 z=1 断面 = 2 个闭合环（内/外圆柱）', String(revolveSection.closedLoopCount))
  expect(Math.abs(revolveSection.totalLength - 6 * Math.PI) < 0.05, '断面总长 ≈ 6π（离散略短）', String(revolveSection.totalLength))
  await clickCommand('cad3d.surface.analysis-draft')
  await waitUntil(async () => (await dialogCount('surface-analysis-draft')) === 1, '旋转面拔模对话框打开')
  await submitDialog()
  await waitUntil(async () => (await surfaceAnalysis()).last?.kind === 'draft', '旋转面拔模返回')
  const revolveDraft = (await surfaceAnalysis()).last.analysis
  expect(revolveDraft.min === -90 && revolveDraft.max === 90, '旋转面拔模范围 = −90..90', `${revolveDraft.min}..${revolveDraft.max}`)
  expect(
    revolveDraft.undercutFaces > 0 && revolveDraft.verticalFaces > 0 && revolveDraft.horizontalFaces > 0,
    '旋转面拔模：倒扣/竖直/水平面都 > 0',
    JSON.stringify({
      u: revolveDraft.undercutFaces,
      v: revolveDraft.verticalFaces,
      h: revolveDraft.horizontalFaces,
    }),
  )
  await screenshot('p258-revolve.png')

  /* ───────── ⑭ 原生控制网真机（有 binary 时） ───────── */
  if (nativeAvailable) {
    await selectMany([planar])
    await wait(300)
    const depthBeforeNet = await historyDepth()
    const countBeforeNet = (await objectsOf()).length
    await clickCommand('cad3d.surface.control-net')
    await waitUntil(async () => (await controlNet()).overlay?.visible === true, '控制网覆盖层出现', 180000)
    const shown = await controlNet()
    expect(shown.overlay.poleCount === 4 && shown.overlay.segmentCount === 4, '2×2 控制网 = 4 极点 / 4 段', JSON.stringify({ p: shown.overlay.poleCount, s: shown.overlay.segmentCount }))
    expect(Math.abs((shown.overlay.area ?? 0) - 8) < 1e-9, '未修剪面面积 = 8 m²', String(shown.overlay.area))
    expect(shown.overlay.triangleCount === 2, '双线性面 = 2 三角形', String(shown.overlay.triangleCount))
    expect(shown.overlay.rational === false, '控制网是非有理 B 样条')
    expect(shown.markers.length === 4, '极点标记 = 4 个', String(shown.markers.length))
    const onScreen = shown.markers.every(
      (marker) =>
        Array.isArray(marker.screen) &&
        marker.screen[0] > 0 &&
        marker.screen[0] < 1600 &&
        marker.screen[1] > 0 &&
        marker.screen[1] < 1000,
    )
    expect(onScreen, '极点标记都有屏幕坐标（可被真实鼠标命中）', JSON.stringify(shown.markers.map((m) => m.screen)))
    const beforePoles = shown.markers.map((marker) => marker.position)
    const dragged = shown.markers.find((marker) => marker.u === 1 && marker.v === 1) ?? shown.markers[3]
    await page.mouse.move(dragged.screen[0], dragged.screen[1])
    await page.mouse.down()
    await page.mouse.move(dragged.screen[0] + 36, dragged.screen[1] - 36, { steps: 10 })
    await page.mouse.up()
    await waitUntil(async () => (await controlNet()).state?.lastPole !== null, '拖动极点提交 SetPole', 180000)
    await waitUntil(async () => Math.abs(((await controlNet()).overlay?.area ?? 8) - 8) > 1e-6, 'SetPole 后未修剪面重建', 180000)
    const afterDrag = await controlNet()
    expect(afterDrag.state.lastPole.u === 1 && afterDrag.state.lastPole.v === 1, '拖动的是 (1,1) 极点', JSON.stringify(afterDrag.state.lastPole))
    expect(
      Math.abs(afterDrag.overlay.area - 8) > 1e-6,
      '改极点后面积变化（曲面真的被重建）',
      String(afterDrag.overlay.area),
    )
    expect(afterDrag.overlay.triangleCount > 2, '重建后的未修剪面网格更密（>2 三角形）', String(afterDrag.overlay.triangleCount))
    const beforePoleChanged = JSON.stringify(beforePoles) !== JSON.stringify(afterDrag.markers.map((marker) => marker.position))
    expect(beforePoleChanged, '控制网极点坐标随 SetPole 更新')
    expect((await historyDepth()) === depthBeforeNet, '控制网/SetPole 不写文档（undo 深度不变）')
    expect((await objectsOf()).length === countBeforeNet, '控制网不产生文档对象')
    expect(/未修剪面/.test(await toasts()), '拖动提交后播报未修剪面摘要', (await toasts()).slice(0, 160))
    await screenshot('p258-control-net.png')

    // 重建控制网面：只刷新，不改控制网。
    await clickCommand('cad3d.surface.control-net-rebuild')
    await waitUntil(async () => /重建未修剪面/.test(await toasts()), '重建控制网面播报', 120000)
    expect((await controlNet()).overlay.visible === true, '重建后控制网仍显示')

    // 移动极点对话框（SetPole 数值入口）。
    await clickCommand('cad3d.surface.control-pole')
    await waitUntil(async () => (await dialogCount('surface-control-pole')) === 1, '移动极点对话框打开')
    await fillParam('surface-control-pole', 'u', '0')
    await fillParam('surface-control-pole', 'v', '0')
    await fillParam('surface-control-pole', 'z', '0.8')
    await submitDialog()
    await waitDialogGone('surface-control-pole')
    await waitUntil(
      async () => (await controlNet()).state.lastPole?.u === 0 && (await controlNet()).state.lastPole?.v === 0,
      '对话框 SetPole 提交',
      120000,
    )
    expect(true, '「移动极点…」对话框走同一 SetPole 通道')

    // 关闭控制网：覆盖层清空、命令重新禁用、sidecar 会话释放。
    await clickCommand('cad3d.surface.control-net-off')
    await waitUntil(async () => (await controlNet()).overlay.visible === false, '关闭控制网清空覆盖层', 120000)
    const closed = await controlNet()
    expect(closed.state.net === null && closed.state.face === null, '关闭后控制网/面数据清空')
    const afterClose = await commandState('cad3d.surface.control-net-rebuild')
    expect(afterClose !== null && afterClose.disabled === true, '关闭后「重建控制网面」禁用')
    await screenshot('p258-control-net-off.png')
  }

  /* ───────── ⑮ 控制台 / 原生 dialog ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  const unexpected = consoleErrors.filter(
    (entry) =>
      !/favicon|Failed to load resource.*404|net::ERR/.test(entry.text) &&
      !/三维内核|solid-|surface-|native-surface/.test(entry.text) &&
      !/favicon/.test(entry.url ?? '') &&
      !/\/api\/struct\//.test(entry.url ?? ''),
  )
  for (const entry of unexpected.slice(0, 3)) note(`DEBUG console ${entry.text} @ ${entry.url}`)
  expect(
    unexpected.length === 0,
    '0 非预期 console error',
    unexpected.slice(0, 3).map((entry) => `${entry.text} @ ${entry.url}`).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  if (page !== null) {
    try {
      const count = await page.evaluate(
        () => window.__cad3dGeo?.state?.().document?.objects?.length ?? -1,
      )
      note(`DEBUG 页面对象数=${count}`)
    } catch {
      // 页面可能已关闭；调试信息不是结论。
    }
  }
} finally {
  // 先关原生内核（避免留下孤儿 sidecar），再停服务。
  if (server !== null) {
    await postJson('/api/native/surface/close', {}).catch(() => {})
  }
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    // `child.killed` 只表示"已发过信号"，不代表进程退出；keep-alive 连接会让
    // SIGTERM 后仍挂着，所以等真实 exit，超时再 SIGKILL（否则脚本自己也不退出）。
    const exited = new Promise((resolveExit) => {
      if (server.child.exitCode !== null) resolveExit(true)
      else server.child.once('exit', () => resolveExit(true))
    })
    server.child.kill('SIGTERM')
    const gone = await Promise.race([exited, wait(3000).then(() => false)])
    if (gone !== true) {
      server.child.kill('SIGKILL')
      await Promise.race([exited, wait(2000)])
    }
  }
  const passed = checks.filter((check) => check.pass).length
  note(`SUMMARY ${passed}/${checks.length} PASS${fatal === null ? '' : '，有 FATAL'}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (fatal !== null) process.exitCode = 1
  else if (checks.some((check) => check.pass !== true)) process.exitCode = 1
  // 兜底：fetch/子进程的 keep-alive 句柄可能让事件循环再挂几十秒；结论已落盘，
  // 这里显式退出，避免验收脚本"跑完了但任务不结束"。
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref()
}
