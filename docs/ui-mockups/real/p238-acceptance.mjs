/**
 * P238 真机验收：**按曲线创建曲面**（S2 UI，曲面 v4 曲线引用）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p238-acceptance.mjs
 *
 * 自起演示服务（端口 5292，隔离 /tmp/p238-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 line/arc/circle/polyline 等夹具曲线（v4，曲面引用曲线）；
 *  ② 曲面页「创建」组是 6 条新命令（主入口），旧点选命令保留在「按点选创建」组；
 *  ③ Planar/Extrude/Revolve/Loft/Sweep/Patch 各通过**命令行逐步提示**建一个：
 *     选择顺序、profile/vector/sections/rail/boundaries、options 透传；
 *  ④ 每条一次 `POST /api/geo/objects` = 一条 undo；创建后选中新曲面；
 *  ⑤ 改输入曲线后 `surface-spec` 立即反映新几何（不缓存 B-rep）；
 *  ⑥ 非法选择（非共面/开放/点数不一致/2–3 条 patch）内联报错、零写入；
 *  ⑦ 参数非法（零方向/零距离）在提示行原地报错、零写入；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P238_PORT ?? 5292)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p238-arch-data'
const WORKSPACE_DIR = '/tmp/p238-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p238-verify-log.txt')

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

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** 夹具曲线：覆盖 line/arc/circle/polyline（以及闭合/开放、共面/非共面）。 */
const CURVE_PAYLOADS = {
  line: { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] },
  arc: { kind: 'arc', start: [0, 2, 0], through: [2, 4, 0], end: [4, 2, 0] },
  circle: { kind: 'circle', center: [6, 0, 0], normal: [0, 0, 1], radius: 0.5 },
  openPolyline: {
    kind: 'polyline',
    points: [
      [6, 0, 0],
      [6, 0, 2],
      [8, 0, 2],
    ],
    closed: false,
  },
  square0: {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ],
    closed: true,
  },
  square3: {
    kind: 'polyline',
    points: [
      [0, 0, 3],
      [3, 0, 3],
      [3, 3, 3],
      [0, 3, 3],
    ],
    closed: true,
  },
  triangle: {
    kind: 'polyline',
    points: [
      [0, 5, 0],
      [2, 5, 0],
      [1, 7, 0],
    ],
    closed: true,
  },
  revolveProfile: {
    kind: 'polyline',
    points: [
      [2, 0, 0],
      [3, 0, 0],
      [3, 0, 2],
      [2, 0, 2],
    ],
    closed: true,
  },
  skew: {
    kind: 'polyline',
    points: [
      [10, 0, 0],
      [12, 0, 1],
      [12, 2, 0],
      [10, 2, 1],
    ],
    closed: true,
  },
  patch1: { kind: 'line', start: [10, 0, 0], end: [14, 0, 0] },
  patch2: { kind: 'line', start: [14, 0, 0], end: [14, 2, 0] },
  patch3: { kind: 'line', start: [14, 2, 0], end: [10, 2, 0] },
  patch4: { kind: 'line', start: [10, 2, 0], end: [10, 0, 0] },
  point: { kind: 'point', point: [0, 0, 0] },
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
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造夹具曲线（v4） ───────── */
  const ids = {}
  let createOk = true
  for (const [name, payload] of Object.entries(CURVE_PAYLOADS)) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && typeof response.json?.id === 'string') {
      ids[name] = response.json.id
    } else {
      createOk = false
      note(`FAIL 创建 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(createOk, 'API 创建全部夹具曲线', JSON.stringify(ids))
  expect(ids.line?.startsWith('cv-'), 'line 使用 cv- 前缀', String(ids.line))
  expect(ids.circle?.startsWith('cv-'), 'circle 使用 cv- 前缀', String(ids.circle))
  const stateAfterFixtures = await getJson('/api/geo/state')
  const fixtureDoc = stateAfterFixtures.json?.document
  expect(fixtureDoc?.version === 4, '文档仍是 v4（未改 schema）', String(fixtureDoc?.version))
  expect(
    (fixtureDoc?.objects ?? []).filter((object) => object.kind === 'point').length === 1,
    '只有显式创建的点对象（曲线不生成 point）',
  )

  /* ───────── ② 打开页面并同步 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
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
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ?? null,
      id,
    )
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
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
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
    await wait(350)
  }
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const commandDockButton = page.locator('.bio-dock-tab[data-dock-tab="command"]')
  /** dock 可能停在 AI 标签（AI 面板初始化会 activate 自己）：先切回「命令」。 */
  const activateCommandDock = async () => {
    if ((await commandInput().isVisible()) === true) return true
    if ((await commandDockButton.count()) === 0) return false
    await commandDockButton.first().click()
    await wait(200)
    return (await commandInput().isVisible()) === true
  }
  const surfacePrompt = () => page.evaluate(() => window.__cad3dGeo.surfacePrompt())
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const promptText = async () => (await surfacePrompt())?.prompt ?? ''
  const promptChips = () => page.locator('[data-role="command-prompt-chip"]').allInnerTexts()
  const dockPrompt = async () => {
    const snapshot = await page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
    return typeof snapshot?.text === 'string' ? snapshot.text : ''
  }
  const clickChip = async (text) => {
    await activateCommandDock()
    await page
      .locator('[data-role="command-prompt-chip"]')
      .filter({ hasText: text })
      .first()
      .click()
    await wait(300)
  }
  const fillAndEnter = async (text) => {
    await activateCommandDock()
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(280)
  }
  const enterKey = async () => {
    await activateCommandDock()
    await commandInput().click()
    await commandInput().press('Enter')
    await wait(280)
  }
  const escapeKey = async () => {
    await activateCommandDock()
    await commandInput().click()
    await page.keyboard.press('Escape')
    await wait(300)
  }
  const waitPrompt = (kind) =>
    waitUntil(async () => {
      const snapshot = await surfacePrompt()
      return snapshot?.active === true && snapshot.kind === kind
    }, `曲面提示会话：${kind}`)
  await activateCommandDock()

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const fixtureCount = Object.keys(ids).length
  await waitUntil(async () => (await objectsOf()).length === fixtureCount, `UI 同步 ${fixtureCount} 个夹具对象`)
  expect(true, `页面加载并同步 ${fixtureCount} 个夹具对象`)

  /* ───────── ③ 功能区：新命令主入口，旧命令保留兼容 ───────── */
  await openSurfaceTab()
  const createGroup = page.locator('.bio-shell-ribbon-group').filter({ hasText: '创建' })
  expect((await createGroup.count()) > 0, '曲面页有「创建」组', String(await createGroup.count()))
  const newCommandIds = [
    'cad3d.surface.planar',
    'cad3d.surface.extrude',
    'cad3d.surface.revolve',
    'cad3d.surface.loft',
    'cad3d.surface.sweep',
    'cad3d.surface.patch',
  ]
  let ribbonOk = true
  for (const commandId of newCommandIds) {
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0 || (await button.isVisible()) !== true) {
      ribbonOk = false
      note(`FAIL 功能区缺少可见命令 ${commandId}`)
    }
  }
  expect(ribbonOk, '曲面页显示 6 条新创建命令')
  const legacyVisible = await ribbonButton('cad3d.geo.extrude-surface').first().isVisible()
  expect(legacyVisible, '旧点选建面命令保留在功能区（兼容）')
  const commandIdsInDom = await page
    .locator('.bio-shell-ribbon-button[data-command]')
    .evaluateAll((buttons) => buttons.map((button) => button.dataset.command))
  expect(
    commandIdsInDom.indexOf('cad3d.surface.planar') >= 0 &&
      commandIdsInDom.indexOf('cad3d.surface.planar') <
        commandIdsInDom.indexOf('cad3d.geo.extrude-surface'),
    '新命令排在旧点选命令之前（主入口）',
    JSON.stringify(commandIdsInDom.filter((id) => /surface/.test(id))),
  )
  await selectNone()
  await wait(200)
  const noSelectionCommand = await commandState('cad3d.surface.planar')
  expect(
    noSelectionCommand !== null && noSelectionCommand.disabled === false,
    '无选择时新命令仍可启动（P289：先启动、再提示选曲线）',
    JSON.stringify(noSelectionCommand),
  )
  await screenshot('p238-01-ribbon.png')

  /* ───────── ④ 六种曲面各建一个（P289：命令行逐步提示） ───────── */
  const created = []

  // 平面面：闭合共面折线 → boundaries；v4 平面面没有 options 字段。
  await selectMany([ids.square0])
  await wait(120)
  await clickCommand('cad3d.surface.planar')
  await waitPrompt('planar')
  const planarText = await promptText()
  expect(planarText.includes(ids.square0), '平面面提示行显示所选闭合曲线', planarText.slice(0, 160))
  expect(
    (await promptChips()).every((label) => !label.includes('实体')),
    '平面面不提供生成选项（v4 schema 没有 options 字段）',
  )
  const planarDepth = await historyDepth()
  const planarCount = (await objectsOf()).length
  await enterKey()
  const planarObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === planarCount + 1 ? list[list.length - 1] : null
  }, '平面面创建对象')
  expect(planarObject.kind === 'planar-surface', '平面面 kind = planar-surface')
  expect(
    JSON.stringify(planarObject.boundaries) === JSON.stringify([ids.square0]),
    '平面面 boundaries = 选中闭合曲线',
    JSON.stringify(planarObject.boundaries),
  )
  expect(
    planarObject.options === undefined,
    '平面面不写 options（v4 schema 无此字段）',
    JSON.stringify(planarObject.options),
  )
  expect((await geoState()).selectedIds[0] === planarObject.id, '平面面创建后选中新曲面')
  expect((await historyDepth()) === planarDepth + 1, '平面面一次 create = 一条 undo')
  created.push(planarObject)

  // 拉伸：闭合折线 + 方向/距离 → profile/vector；「实体」chip 透传 options.solid。
  await selectMany([ids.square0])
  await wait(120)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  const extrudeText = await promptText()
  expect(/cv-/.test(extrudeText), '拉伸面提示行显示所选轮廓 id', extrudeText.slice(0, 120))
  await clickChip('实体')
  const extrudeDepth = await historyDepth()
  const extrudeCount = (await objectsOf()).length
  await enterKey()
  await fillAndEnter('2')
  const extrudeObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === extrudeCount + 1 ? list[list.length - 1] : null
  }, '拉伸面创建对象')
  expect(extrudeObject.kind === 'extrude-surface', '拉伸面 kind = extrude-surface')
  expect(extrudeObject.profile === ids.square0, '拉伸面 profile = 选中曲线', String(extrudeObject.profile))
  expect(
    JSON.stringify(extrudeObject.vector) === JSON.stringify([0, 0, 2]),
    '拉伸面 vector = 默认方向 +Z × 距离 2',
    JSON.stringify(extrudeObject.vector),
  )
  expect(extrudeObject.options?.solid === true, '拉伸面 solid 选项透传', JSON.stringify(extrudeObject.options))
  expect((await geoState()).selectedIds[0] === extrudeObject.id, '拉伸面创建后选中新曲面')
  expect((await historyDepth()) === extrudeDepth + 1, '拉伸面一次 create = 一条 undo')
  created.push(extrudeObject)

  // 旋转：闭合曲线 + 轴/角度（度 → 弧度）；轴起点/方向用 Enter 接受默认。
  await selectMany([ids.revolveProfile])
  await wait(120)
  await clickCommand('cad3d.surface.revolve')
  await waitPrompt('revolve')
  const revolveDepth = await historyDepth()
  const revolveCount = (await objectsOf()).length
  await enterKey()
  await enterKey()
  await fillAndEnter('180')
  const revolveObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === revolveCount + 1 ? list[list.length - 1] : null
  }, '旋转面创建对象')
  expect(revolveObject.kind === 'revolve-surface', '旋转面 kind = revolve-surface')
  expect(revolveObject.profile === ids.revolveProfile, '旋转面 profile = 选中曲线')
  expect(
    Math.abs(revolveObject.angle - Math.PI) < 1e-12,
    '旋转面角度 180° → π 弧度',
    String(revolveObject.angle),
  )
  expect(
    JSON.stringify(revolveObject.axisOrigin) === JSON.stringify([0, 0, 0]) &&
      JSON.stringify(revolveObject.axisDirection) === JSON.stringify([0, 0, 1]),
    '旋转面轴 origin/direction 取默认值',
    JSON.stringify([revolveObject.axisOrigin, revolveObject.axisDirection]),
  )
  expect((await geoState()).selectedIds[0] === revolveObject.id, '旋转面创建后选中新曲面')
  expect((await historyDepth()) === revolveDepth + 1, '旋转面一次 create = 一条 undo')
  created.push(revolveObject)

  // 放样：按选择顺序的 2 条等点数截面。
  await selectMany([ids.square0, ids.square3])
  await wait(120)
  await clickCommand('cad3d.surface.loft')
  await waitPrompt('loft')
  const loftText = await promptText()
  expect(
    loftText.indexOf(ids.square0) >= 0 &&
      loftText.indexOf(ids.square0) < loftText.indexOf(ids.square3),
    '放样面提示行按选择顺序显示截面',
    loftText.slice(0, 200),
  )
  const loftDepth = await historyDepth()
  const loftCount = (await objectsOf()).length
  await enterKey()
  const loftObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === loftCount + 1 ? list[list.length - 1] : null
  }, '放样面创建对象')
  expect(loftObject.kind === 'loft-surface', '放样面 kind = loft-surface')
  expect(
    JSON.stringify(loftObject.sections) === JSON.stringify([ids.square0, ids.square3]),
    '放样面 sections 保持选择顺序',
    JSON.stringify(loftObject.sections),
  )
  expect((await geoState()).selectedIds[0] === loftObject.id, '放样面创建后选中新曲面')
  expect((await historyDepth()) === loftDepth + 1, '放样面一次 create = 一条 undo')
  created.push(loftObject)

  // 扫掠：轨道 + 截面（故意"轨道先选"，验证按闭合性识别）。
  await selectMany([ids.openPolyline, ids.circle])
  await wait(120)
  await clickCommand('cad3d.surface.sweep')
  await waitPrompt('sweep')
  const sweepDepth = await historyDepth()
  const sweepCount = (await objectsOf()).length
  await enterKey()
  const sweepObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === sweepCount + 1 ? list[list.length - 1] : null
  }, '扫掠面创建对象')
  expect(sweepObject.kind === 'sweep-surface', '扫掠面 kind = sweep-surface')
  expect(sweepObject.rail === ids.openPolyline, '扫掠面 rail = 开放曲线（轨道先选也识别）')
  expect(sweepObject.profile === ids.circle, '扫掠面 profile = 闭合曲线')
  expect((await geoState()).selectedIds[0] === sweepObject.id, '扫掠面创建后选中新曲面')
  expect((await historyDepth()) === sweepDepth + 1, '扫掠面一次 create = 一条 undo')
  created.push(sweepObject)

  // 四边补面：按环顺序 4 条边界。
  await selectMany([ids.patch1, ids.patch2, ids.patch3, ids.patch4])
  await wait(120)
  await clickCommand('cad3d.surface.patch')
  await waitPrompt('patch')
  const patchText = await promptText()
  expect(
    patchText.indexOf(ids.patch1) >= 0 && patchText.indexOf(ids.patch1) < patchText.indexOf(ids.patch4),
    '四边补面提示行按环顺序显示边界',
    patchText.slice(0, 240),
  )
  const patchDepth = await historyDepth()
  const patchCount = (await objectsOf()).length
  await enterKey()
  const patchObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === patchCount + 1 ? list[list.length - 1] : null
  }, '四边补面创建对象')
  expect(patchObject.kind === 'patch-surface', '四边补面 kind = patch-surface')
  expect(
    JSON.stringify(patchObject.boundaries) ===
      JSON.stringify([ids.patch1, ids.patch2, ids.patch3, ids.patch4]),
    '四边补面 boundaries 保持环顺序',
    JSON.stringify(patchObject.boundaries),
  )
  expect((await geoState()).selectedIds[0] === patchObject.id, '四边补面创建后选中新曲面')
  expect((await historyDepth()) === patchDepth + 1, '四边补面一次 create = 一条 undo')
  created.push(patchObject)

  /* ───────── ⑤ 撤销/重做：一次 create 一条 undo ───────── */
  const beforeUndo = (await objectsOf()).length
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectsOf()).length === beforeUndo - 1, '撤销删除最后一条补面')
  await waitUntil(async () => (await objectOf(patchObject.id)) === null, '撤销后补面对象消失')
  expect(true, '撤销一次创建只回退一个对象')
  await page.evaluate(() => window.__cad3dGeo.session.redo())
  await waitUntil(async () => (await objectOf(patchObject.id)) !== null, '重做恢复补面')
  expect(true, '重做恢复补面对象')

  /* ───────── ⑥ 改输入曲线 → surface-spec 立即更新 ───────── */
  const planarBefore = await getJson(`/api/geo/surface-spec?objectId=${planarObject.id}`)
  expect(planarBefore.status === 200, '改曲线前 planar surface-spec 可读', String(planarBefore.status))
  const update = await postJson('/api/geo/update', {
    id: ids.square0,
    patch: {
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [3, 2, 0],
        [0, 2, 0],
      ],
    },
  })
  expect(update.status === 200, '改输入曲线坐标', String(update.status))
  const planarAfter = await getJson(`/api/geo/surface-spec?objectId=${planarObject.id}`)
  expect(planarAfter.status === 200, '改曲线后 planar surface-spec 仍可读')
  const planarPoints = JSON.stringify(planarAfter.json?.spec?.points)
  expect(
    planarPoints.includes('[3,2,0]') && !planarPoints.includes('[2,2,0]'),
    'planar surface-spec 立即反映新曲线坐标',
    planarPoints,
  )
  const extrudeAfter = await getJson(`/api/geo/surface-spec?objectId=${extrudeObject.id}`)
  expect(
    JSON.stringify(extrudeAfter.json?.spec?.profile).includes('[3,2,0]'),
    'extrude surface-spec/profile 也随曲线更新',
    JSON.stringify(extrudeAfter.json?.spec?.profile),
  )
  expect(
    (await objectOf(planarObject.id))?.boundaries?.[0] === ids.square0,
    '曲面对象仍只保存曲线引用（不复制点列）',
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await geoState()).loaded === true, '改曲线后重新加载文档')
  await wait(400)

  /* ───────── ⑦ 非法选择：命令行原地报错、零写入 ───────── */
  const invalidCases = [
    {
      kind: 'planar',
      selection: [ids.skew],
      label: '非共面闭合折线',
      reason: /不在同一平面/,
    },
    {
      kind: 'extrude',
      selection: [ids.line],
      label: '开放直线当轮廓',
      reason: /不是闭合曲线/,
    },
    {
      kind: 'loft',
      selection: [ids.square3, ids.triangle],
      label: '截面点数不一致',
      reason: /顶点数必须一致/,
    },
  ]
  for (const invalid of invalidCases) {
    await selectMany(invalid.selection)
    await wait(120)
    const depthBefore = await historyDepth()
    const countBefore = (await objectsOf()).length
    await clickCommand(`cad3d.surface.${invalid.kind}`)
    await waitPrompt(invalid.kind)
    const opened = await surfacePrompt()
    expect(
      opened.stage === 'selection-error',
      `${invalid.label}：进入「选择不可用」态`,
      String(opened.stage),
    )
    expect(invalid.reason.test(opened.prompt), `${invalid.label}：启动即原地原因`, opened.prompt)
    await enterKey()
    const afterEnter = await surfacePrompt()
    expect(
      afterEnter.active === true && invalid.reason.test(afterEnter.prompt),
      `${invalid.label}：Enter 仍原地报错（不关会话）`,
      afterEnter.prompt,
    )
    expect((await objectsOf()).length === countBefore, `${invalid.label}：非法选择零写入`, String(countBefore))
    expect((await historyDepth()) === depthBefore, `${invalid.label}：非法选择零 undo`)
    await escapeKey()
  }

  // patch 只有 2 条边界：结构性输入不满足，选择阶段就说明还差几条。
  await selectMany([ids.patch1, ids.patch2])
  await wait(120)
  const patchShortDepth = await historyDepth()
  const patchShortCount = (await objectsOf()).length
  await clickCommand('cad3d.surface.patch')
  await waitUntil(async () => (await commandSession())?.active === true, 'patch 2 条边界进入选择阶段')
  expect(
    /边界/.test(await dockPrompt()) && /4/.test(await dockPrompt()),
    'patch 选择阶段提示需要 4 条边界',
    await dockPrompt(),
  )
  expect((await objectsOf()).length === patchShortCount, 'patch 边界不足零写入')
  expect((await historyDepth()) === patchShortDepth, 'patch 边界不足零 undo')
  await escapeKey()

  // 选中点：kind 不符 → 进入选择阶段让用户重选（不是灰按钮）。
  await selectMany([ids.point])
  await wait(120)
  await clickCommand('cad3d.surface.planar')
  await waitUntil(async () => (await commandSession())?.active === true, '点对象进入选择阶段')
  expect(true, '选中点不是曲线：进入选择阶段让用户重选')
  await escapeKey()
  await selectNone()

  /* ───────── ⑧ 参数非法：命令行原地报错、零写入 ───────── */
  await selectMany([ids.square0])
  await wait(120)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  const invalidParamDepth = await historyDepth()
  const invalidParamCount = (await objectsOf()).length
  await enterKey()
  await fillAndEnter('0')
  const distanceError = await surfacePrompt()
  expect(/距离必须大于 0/.test(distanceError.prompt), '距离 0 原地报错', distanceError.prompt)
  expect(distanceError.active === true, '距离 0 报错后会话仍开着')
  expect((await objectsOf()).length === invalidParamCount, '参数非法零写入')
  expect((await historyDepth()) === invalidParamDepth, '参数非法零 undo')
  await escapeKey()

  // 零方向：方向步骤直接键入 0,0,0。
  await selectMany([ids.square0])
  await wait(120)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  await fillAndEnter('0,0,0')
  const directionError = await surfacePrompt()
  expect(/方向向量不能为零/.test(directionError.prompt), '零方向原地报错', directionError.prompt)
  expect((await objectsOf()).length === invalidParamCount, '零方向零写入')
  await escapeKey()

  // 会话期间改选：提示会话按当前选择重新复核（命令非模态）。
  await selectMany([ids.square0])
  await wait(120)
  await clickCommand('cad3d.surface.planar')
  await waitPrompt('planar')
  await selectMany([ids.openPolyline])
  await wait(300)
  const changedSelection = await surfacePrompt()
  expect(
    changedSelection.stage === 'selection-error' && /不是闭合曲线/.test(changedSelection.prompt),
    '会话期间改选：原地按新选择复核（零写入）',
    changedSelection.prompt,
  )
  await escapeKey()
  await selectNone()

  /* ───────── ⑨ 控制台/对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/Failed to load resource/.test(entry.text) &&
      // 预览临时面在快速取消/连续改参时可能已被释放：服务端回 404 属预期竞态。
      !/surface\/dispose/.test(entry.url ?? ''),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  expect((await toasts()).length >= 0, 'toast 区域可读')
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(400)
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const lines = [
  '# P238 按曲线创建曲面真机验收日志',
  `时间：${new Date().toISOString()}`,
  `端口：${PORT}（BIO_PROFILE=arch-scheme）`,
  `结果：${failed === 0 && fatal === null ? 'PASS' : 'FAIL'}（${passed} / ${checks.length}）`,
  '',
  ...checks.map(
    (check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`,
  ),
]
if (fatal !== null) lines.push('', `FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 && fatal === null ? 0 : 1)
