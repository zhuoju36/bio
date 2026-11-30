/**
 * P289 真机验收：**曲面命令改成 Rhino 式命令行逐步提示**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p289-acceptance.mjs
 *
 * 自起演示服务（端口 5295，隔离 /tmp/p289-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具曲线（六种曲面 + 非法选择 + CPlane 场景）；
 *  ② 六条创建命令都在**命令栏**里逐步提示：方向/距离、轴/角度、确认创建；
 *  ③ 提示行 chips 可点（实体/闭合/X/Y/Z/法向/常用值/取消），键盘可输入数值/选项名；
 *  ④ Enter 接受默认值/下一步；Esc 零写入取消；Backspace 回退一步；
 *  ⑤ 参数变化实时刷新内核预览（create→tessellate→dispose 的临时面），提交/取消后清掉；
 *  ⑥ 非法参数原地报错、会话不关、零写入；非法选择进「选择不可用」态并可重新选择；
 *  ⑦ 预选优先：有预选直接进入参数步骤，无预选先进入 awaitSelection；
 *  ⑧ 每条命令一次 create = 一条 undo；创建后选中新曲面；
 *  ⑨ CPlane：拉伸方向默认取当前工作平面法向；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P289_PORT ?? 5295)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p289-arch-data'
const WORKSPACE_DIR = '/tmp/p289-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p289-verify-log.txt')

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

/** 夹具曲线：六种曲面 + 非法选择 + 扫掠/补面。 */
const CURVE_PAYLOADS = {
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
      [2, 0, 3],
      [2, 2, 3],
      [0, 2, 3],
    ],
    closed: true,
  },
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
  openLine: { kind: 'line', start: [10, 0, 0], end: [12, 0, 0] },
  // 远离已建曲面的闭合曲线：用于“无预选 → 视口点选 → 参数提示”的验收，
  // 避免点到同区域半透明的曲面网格（那会选中曲面而不是曲线）。
  pickSquare: {
    kind: 'polyline',
    points: [
      [20, 0, 0],
      [22, 0, 0],
      [22, 2, 0],
      [20, 2, 0],
    ],
    closed: true,
  },
  patch1: { kind: 'line', start: [10, 0, 0], end: [14, 0, 0] },
  patch2: { kind: 'line', start: [14, 0, 0], end: [14, 2, 0] },
  patch3: { kind: 'line', start: [14, 2, 0], end: [10, 2, 0] },
  patch4: { kind: 'line', start: [10, 2, 0], end: [10, 0, 0] },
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
  expect(
    profile.json?.profile?.id === 'arch-scheme',
    'profile = arch-scheme',
    String(profile.json?.profile?.id),
  )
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
  expect(ids.square0?.startsWith('cv-'), '夹具曲线使用 cv- 前缀', String(ids.square0))

  /* ───────── ② 打开页面 ───────── */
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
  const objectCount = async () => (await objectsOf()).length
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ?? null,
      id,
    )
  const selectMany = (list) =>
    page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
  const selectNone = () => page.evaluate(() => window.__cad3dGeo.selectNone())
  const project = (id) => page.evaluate((value) => window.__cad3dGeo.project(value), id)
  const projectPoint = (point) =>
    page.evaluate((value) => window.__cad3dGeo.projectPoint(value), point)
  /**
   * 在视口里点世界坐标处（awaitSelection 阶段的真实候选来源，不是直接改选择集）。
   *
   * 注意不能用 `project(id)` 点“对象中心”：闭合方环的中心在曲线**内部**，
   * 点那里什么也选不中。要显式给曲线上的点（例如一条边的中点）。
   */
  const clickWorldPoint = async (point) => {
    const position = await projectPoint(point)
    if (position === null) throw new Error(`世界点 ${JSON.stringify(point)} 不在画面内`)
    await page.mouse.move(position.x, position.y, { steps: 4 })
    await wait(150)
    await page.mouse.click(position.x, position.y)
    await wait(400)
  }
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const commandDockButton = page.locator('.bio-dock-tab[data-dock-tab="command"]')
  /**
   * 底部共享 dock 默认可能停在 AI 标签（AI 面板初始化会 activate 自己的标签）。
   * 命令提示行与输入框都在「命令」标签里：先切过去，再键入/点 chips。
   */
  const activateCommandDock = async () => {
    if ((await commandInput().isVisible()) === true) return true
    if ((await commandDockButton.count()) === 0) return false
    await commandDockButton.first().click()
    await wait(200)
    return (await commandInput().isVisible()) === true
  }
  const dockPrompt = async () => {
    const snapshot = await page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
    return typeof snapshot?.text === 'string' ? snapshot.text : ''
  }
  const historyMessages = () => page.evaluate(() => window.__cad3dGeo.commandLine.messages())
  const surfacePrompt = () => page.evaluate(() => window.__cad3dGeo.surfacePrompt())
  const surfacePreview = () => page.evaluate(() => window.__cad3dGeo.surfacePreview())
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const promptChips = () => page.locator('[data-role="command-prompt-chip"]').allInnerTexts()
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
    await wait(200)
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
  const clickChip = async (text) => {
    const chip = page
      .locator('[data-role="command-prompt-chip"]')
      .filter({ hasText: text })
      .first()
    await chip.click()
    await wait(300)
  }
  const waitPrompt = (kind) =>
    waitUntil(async () => {
      const snapshot = await surfacePrompt()
      return snapshot?.active === true && snapshot.kind === kind
    }, `曲面提示会话：${kind}`)
  const waitPreviewVisible = () =>
    waitUntil(async () => {
      const info = await surfacePreview()
      return info?.visible === true && info.triangleCount > 0
    }, '内核预览进视口')
  const waitPreviewCleared = () =>
    waitUntil(async () => {
      const info = await surfacePreview()
      return info?.visible !== true
    }, '预览已清除')
  const waitObjectCount = (count) =>
    waitUntil(async () => (await objectCount()) === count, `对象数回到 ${count}`)

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const fixtureCount = Object.keys(ids).length
  await waitUntil(
    async () => (await objectsOf()).length === fixtureCount,
    `UI 同步 ${fixtureCount} 个夹具对象`,
  )
  expect(true, `页面加载并同步 ${fixtureCount} 个夹具对象`)
  expect(await activateCommandDock(), '底部 dock 切到「命令」标签（提示行/输入框可见）')
  // 先把全部夹具 fit 进画面：后面“视口点选”用的是投影坐标，相机一旦移动
  // 就必须重新投影。fit 是同步设置相机（无动画），之后不再动相机。
  const fitted = await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  expect(fitted?.ok === true, '启动时适应窗口（全部夹具在画面内）', JSON.stringify(fitted))
  await wait(400)

  /* ───────── ③ 功能区：六条命令可见；无选择也可启动（P289 改口径） ───────── */
  await openSurfaceTab()
  let ribbonOk = true
  for (const commandId of [
    'cad3d.surface.planar',
    'cad3d.surface.extrude',
    'cad3d.surface.revolve',
    'cad3d.surface.loft',
    'cad3d.surface.sweep',
    'cad3d.surface.patch',
  ]) {
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0 || (await button.isVisible()) !== true) {
      ribbonOk = false
      note(`FAIL 功能区缺少可见命令 ${commandId}`)
    }
  }
  expect(ribbonOk, '曲面页显示 6 条命令行提示命令')
  expect(
    await ribbonButton('cad3d.geo.extrude-surface').first().isVisible(),
    '旧点选建面命令保留在功能区（兼容）',
  )
  await selectNone()
  await wait(200)
  const noSelectionPlanar = await commandState('cad3d.surface.planar')
  expect(
    noSelectionPlanar !== null && noSelectionPlanar.disabled === false,
    '无选择时曲面命令仍可启动（Rhino 口径：先启动再提示选曲线）',
    JSON.stringify(noSelectionPlanar),
  )
  expect(
    !/先选中/.test(noSelectionPlanar?.title ?? ''),
    '无选择不再用“先选中…”把按钮变灰',
    noSelectionPlanar?.title,
  )

  // 自动切回「命令」标签：AI 面板初始化会 activate 自己的标签，曲面命令启动
  // 必须让提示行可见（否则用户点了按钮却看不到任何提示）。
  const aiDockButton = page.locator('.bio-dock-tab[data-dock-tab="ai"]')
  if ((await aiDockButton.count()) > 0) {
    await aiDockButton.first().click()
    await wait(200)
    expect((await commandInput().isVisible()) !== true, '切到 AI 标签后命令输入框不可见')
    await selectMany([ids.square0])
    await wait(150)
    await clickCommand('cad3d.surface.planar')
    await waitPrompt('planar')
    expect(await commandInput().isVisible(), '曲面命令启动自动切回「命令」标签（提示行可见）')
    await escapeKey()
    expect((await surfacePrompt())?.active !== true, '自动切标签后 Esc 仍零写入取消')
  }

  /* ───────── ④ 平面面：预选优先 → 确认 → Enter 创建（一条 undo） ───────── */
  await selectMany([ids.square0])
  await wait(150)
  const planarBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.planar')
  await waitPrompt('planar')
  const planarPrompt = await surfacePrompt()
  expect(planarPrompt.stepCount === 0, '平面面没有参数步骤：直接到确认', String(planarPrompt.stepCount))
  expect((await commandSession())?.active !== true, '预选优先：不再进入选择阶段')
  const planarDockText = await dockPrompt()
  expect(/确认创建/.test(planarDockText), 'dock 提示行显示“确认创建”', planarDockText)
  expect(/Enter 创建/.test(planarDockText), 'dock 提示行给出 Enter 语义', planarDockText)
  const planarChips = await promptChips()
  expect(planarChips.some((label) => label.includes('取消')), '提示行有「取消 Esc」chip', JSON.stringify(planarChips))
  expect(
    planarChips.every((label) => !label.includes('实体')),
    '平面面不显示实体/闭合（v4 schema 没有 options）',
    JSON.stringify(planarChips),
  )
  await waitPreviewVisible()
  const planarPreview = await surfacePreview()
  expect(
    planarPreview.kind === 'planar' && planarPreview.objectCount === 1,
    '平面面预览网格进了视口（只画不拾取）',
    JSON.stringify(planarPreview),
  )
  await screenshot('p289-01-planar-prompt.png')

  await enterKey()
  const planarObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === planarBefore.count + 1 ? list[list.length - 1] : null
  }, '平面面创建对象')
  expect(planarObject.kind === 'planar-surface', '平面面 kind = planar-surface')
  expect(
    JSON.stringify(planarObject.boundaries) === JSON.stringify([ids.square0]),
    '平面面 boundaries = 预选曲线（顺序不变）',
    JSON.stringify(planarObject.boundaries),
  )
  expect((await geoState()).selectedIds[0] === planarObject.id, '创建后选中新曲面')
  expect((await historyDepth()) === planarBefore.depth + 1, '平面面一次 create = 一条 undo')
  await waitPreviewCleared()
  expect((await surfacePreview())?.visible !== true, '提交后清掉预览')
  expect((await surfacePrompt())?.active !== true, '提交后会话结束')
  await screenshot('p289-02-planar-created.png')

  // undo / redo：命令写入与普通文档写入同一条历史。
  await fillAndEnter('u')
  await waitObjectCount(planarBefore.count)
  expect((await objectCount()) === planarBefore.count, 'undo 撤销平面面（一条命令一条记录）')
  await fillAndEnter('r')
  await waitObjectCount(planarBefore.count + 1)
  expect((await objectCount()) === planarBefore.count + 1, 'redo 恢复平面面')

  /* ───────── ⑤ 拉伸：方向 → 距离（键入/默认/chips/预览） ───────── */
  await selectMany([ids.square0])
  await wait(150)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  let extrudePrompt = await surfacePrompt()
  expect(extrudePrompt.step === 'direction', '拉伸第一步 = 方向', String(extrudePrompt.step))
  expect(extrudePrompt.stepCount === 2, '拉伸共 2 个参数步骤（方向、距离）', String(extrudePrompt.stepCount))
  expect(
    extrudePrompt.values.dx === 0 && extrudePrompt.values.dy === 0 && extrudePrompt.values.dz === 1,
    '方向默认 = 当前 CPlane 法向（World XY → +Z）',
    JSON.stringify(extrudePrompt.values),
  )
  const extrudeChips = await promptChips()
  expect(
    ['X', 'Y', 'Z', '法向'].every((label) => extrudeChips.includes(label)),
    '方向 chips 提供 X/Y/Z/法向',
    JSON.stringify(extrudeChips),
  )
  expect(
    extrudeChips.some((label) => label.startsWith('实体')) &&
      extrudeChips.some((label) => label.startsWith('闭合')),
    '选项 chips 提供实体/闭合（透传 options）',
    JSON.stringify(extrudeChips),
  )
  await waitPreviewVisible()
  expect((await surfacePreview())?.kind === 'extrude', '拉伸预览进视口')

  await fillAndEnter('x')
  extrudePrompt = await surfacePrompt()
  expect(extrudePrompt.step === 'distance', '键入 x 后进入距离步骤', String(extrudePrompt.step))
  expect(extrudePrompt.values.dx === 1, '键入 x 把方向设为 X 轴', JSON.stringify(extrudePrompt.values))
  await waitPreviewVisible()

  // 键入中的预览：只填 2 不按 Enter，步骤不动、预览跟着变。
  await activateCommandDock()
  await commandInput().click()
  await commandInput().fill('2')
  await wait(400)
  const typedPrompt = await surfacePrompt()
  expect(typedPrompt.step === 'distance', '输入数值不改步骤（Enter 才推进）', String(typedPrompt.step))
  await waitPreviewVisible()
  expect((await surfacePreview())?.visible === true, '键入距离时预览仍在')

  const extrudeBefore = { depth: await historyDepth(), count: await objectCount() }
  await commandInput().press('Enter')
  await wait(400)
  const extrudeObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === extrudeBefore.count + 1 ? list[list.length - 1] : null
  }, '拉伸面创建对象')
  expect(extrudeObject.kind === 'extrude-surface', '拉伸面 kind = extrude-surface')
  expect(extrudeObject.profile === ids.square0, '拉伸面 profile = 预选曲线')
  expect(
    JSON.stringify(extrudeObject.vector) === JSON.stringify([2, 0, 0]),
    '拉伸方向 X × 距离 2 → vector [2,0,0]',
    JSON.stringify(extrudeObject.vector),
  )
  expect((await historyDepth()) === extrudeBefore.depth + 1, '拉伸面一条 undo')

  // 选项 chip：实体 → options.solid；Enter Enter 用默认值（方向 +Z、距离 1）。
  await selectMany([ids.square0])
  await wait(150)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  await clickChip('实体')
  expect((await surfacePrompt()).values.solid === true, '点「实体」chip 切换 options.solid=true')
  const defaultBefore = { count: await objectCount() }
  await enterKey()
  await enterKey()
  const defaultObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === defaultBefore.count + 1 ? list[list.length - 1] : null
  }, '拉伸默认值创建对象')
  expect(
    JSON.stringify(defaultObject.vector) === JSON.stringify([0, 0, 1]),
    'Enter 接受默认：方向 +Z、距离 1 m',
    JSON.stringify(defaultObject.vector),
  )
  expect(defaultObject.options?.solid === true, 'options.solid 随对象保存（透传）', JSON.stringify(defaultObject.options))

  /* ───────── ⑥ 旋转：轴起点 → 轴方向 → 角度 ───────── */
  await selectMany([ids.revolveProfile])
  await wait(150)
  const revolveBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.revolve')
  await waitPrompt('revolve')
  let revolvePrompt = await surfacePrompt()
  expect(revolvePrompt.step === 'axis-origin', '旋转第一步 = 轴起点', String(revolvePrompt.step))
  expect(
    /旋转轴起点/.test(await dockPrompt()),
    'dock 提示行显示轴起点与默认值',
    await dockPrompt(),
  )
  await fillAndEnter('1,2,0')
  revolvePrompt = await surfacePrompt()
  expect(revolvePrompt.step === 'axis', '轴起点后进入轴方向', String(revolvePrompt.step))
  await fillAndEnter('z')
  revolvePrompt = await surfacePrompt()
  expect(revolvePrompt.step === 'angle', '轴方向后进入角度', String(revolvePrompt.step))
  expect(/360/.test(await dockPrompt()), '角度默认 360°', await dockPrompt())
  await waitPreviewVisible()
  expect((await surfacePreview())?.kind === 'revolve', '旋转预览进视口')
  await fillAndEnter('180')
  const revolveObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === revolveBefore.count + 1 ? list[list.length - 1] : null
  }, '旋转面创建对象')
  expect(revolveObject.kind === 'revolve-surface', '旋转面 kind = revolve-surface')
  expect(
    Math.abs(revolveObject.angle - Math.PI) < 1e-12,
    '键入 180° → 文档 π 弧度',
    String(revolveObject.angle),
  )
  expect(
    JSON.stringify(revolveObject.axisOrigin) === JSON.stringify([1, 2, 0]) &&
      JSON.stringify(revolveObject.axisDirection) === JSON.stringify([0, 0, 1]),
    '轴起点/方向按键入值写入（1,2,0 / Z 轴）',
    JSON.stringify([revolveObject.axisOrigin, revolveObject.axisDirection]),
  )
  expect((await historyDepth()) === revolveBefore.depth + 1, '旋转面一条 undo')

  /* ───────── ⑦ 放样 / 扫掠 / 补面：确认即创建，顺序有语义 ───────── */
  await selectMany([ids.square0, ids.square3])
  await wait(150)
  const loftBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.loft')
  await waitPrompt('loft')
  expect(/cv-/.test(await dockPrompt()) && /→/.test(await dockPrompt()), '放样提示行显示截面顺序（→ 分隔）', await dockPrompt())
  const loftChips = await promptChips()
  expect(
    loftChips.some((label) => label.startsWith('闭合')),
    '放样提供「闭合」选项 chip（透传 options.closed）',
    JSON.stringify(loftChips),
  )
  await waitPreviewVisible()
  expect((await surfacePreview())?.kind === 'loft', '放样预览进视口')
  await enterKey()
  const loftObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === loftBefore.count + 1 ? list[list.length - 1] : null
  }, '放样面创建对象')
  expect(loftObject.kind === 'loft-surface', '放样面 kind = loft-surface')
  expect(
    JSON.stringify(loftObject.sections) === JSON.stringify([ids.square0, ids.square3]),
    '放样 sections 保持选择顺序',
    JSON.stringify(loftObject.sections),
  )
  expect((await historyDepth()) === loftBefore.depth + 1, '放样面一条 undo')

  await selectMany([ids.openPolyline, ids.circle])
  await wait(150)
  const sweepBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.sweep')
  await waitPrompt('sweep')
  const sweepDock = await dockPrompt()
  expect(
    /轨道/.test(sweepDock) && /轮廓/.test(sweepDock),
    '扫掠提示行按闭合性显示轨道 / 轮廓',
    sweepDock,
  )
  await waitPreviewVisible()
  expect((await surfacePreview())?.kind === 'sweep', '扫掠预览进视口')
  await enterKey()
  const sweepObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === sweepBefore.count + 1 ? list[list.length - 1] : null
  }, '扫掠面创建对象')
  expect(
    sweepObject.kind === 'sweep-surface' &&
      sweepObject.rail === ids.openPolyline &&
      sweepObject.profile === ids.circle,
    '扫掠 rail/profile 按闭合性识别（轨道先选也正确）',
    JSON.stringify([sweepObject.kind, sweepObject.rail, sweepObject.profile]),
  )
  expect((await historyDepth()) === sweepBefore.depth + 1, '扫掠面一条 undo')

  await selectMany([ids.patch1, ids.patch2, ids.patch3, ids.patch4])
  await wait(150)
  const patchBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.patch')
  await waitPrompt('patch')
  expect(/→/.test(await dockPrompt()), '四边补面提示行显示边界环顺序', await dockPrompt())
  await waitPreviewVisible()
  expect((await surfacePreview())?.kind === 'patch', '四边补面预览进视口')
  await enterKey()
  const patchObject = await waitUntil(async () => {
    const list = await objectsOf()
    return list.length === patchBefore.count + 1 ? list[list.length - 1] : null
  }, '四边补面创建对象')
  expect(
    JSON.stringify(patchObject.boundaries) ===
      JSON.stringify([ids.patch1, ids.patch2, ids.patch3, ids.patch4]),
    '四边补面 boundaries 保持环顺序',
    JSON.stringify(patchObject.boundaries),
  )
  expect((await historyDepth()) === patchBefore.depth + 1, '四边补面一条 undo')

  /* ───────── ⑧ 无预选：先进入 awaitSelection，再回到参数提示 ───────── */
  await selectNone()
  await wait(150)
  await clickCommand('cad3d.surface.extrude')
  await waitUntil(async () => (await commandSession())?.active === true, '无预选进入选择阶段')
  expect((await surfacePrompt())?.active !== true, '选择阶段尚未进入参数提示')
  expect(
    /选择|曲线/.test(await dockPrompt()),
    '选择阶段的 dock 提示行说明要选什么',
    await dockPrompt(),
  )
  // 相机在页面加载时已经 fit 全部夹具（pickSquare 在最外侧）；这里不再
  // zoomExtents，避免相机阻尼动画还没停就点选（点会落到曲线旁边）。
  let picked = false
  for (let attempt = 0; attempt < 3 && picked !== true; attempt += 1) {
    await clickWorldPoint([21, 0, 0])
    picked = ((await commandSession())?.ids ?? []).includes(ids.pickSquare)
    if (picked !== true) await wait(300)
  }
  expect(
    picked,
    '视口点选把曲线加进选择候选',
    JSON.stringify((await commandSession())?.ids ?? []),
  )
  await enterKey()
  await waitPrompt('extrude')
  expect(true, '选择完成后回到曲面参数提示（方向步骤）')
  await escapeKey()

  /* ───────── ⑨ Esc：零写入取消（参数态 / 确认态 / 选择态） ───────── */
  const escBefore = { depth: await historyDepth(), count: await objectCount() }
  await selectMany([ids.square0])
  await wait(150)
  await clickCommand('cad3d.surface.planar')
  await waitPrompt('planar')
  await waitPreviewVisible()
  await escapeKey()
  expect((await surfacePrompt())?.active !== true, '确认态 Esc 结束会话')
  expect((await objectCount()) === escBefore.count, '确认态 Esc 零写入')
  expect((await historyDepth()) === escBefore.depth, '确认态 Esc 不产生 undo')
  await waitPreviewCleared()
  expect((await surfacePreview())?.visible !== true, 'Esc 清掉预览')
  expect(/取消/.test((await historyMessages()).map((entry) => entry.text).join(' ')), 'Esc 写进命令历史')

  await selectNone()
  await wait(150)
  const selectionBefore = (await geoState()).selectedIds
  await clickCommand('cad3d.surface.extrude')
  await waitUntil(async () => (await commandSession())?.active === true, '选择阶段启动')
  await escapeKey()
  await waitUntil(async () => (await commandSession())?.active !== true, '选择阶段 Esc 结束')
  expect(
    JSON.stringify((await geoState()).selectedIds) === JSON.stringify(selectionBefore),
    '选择阶段 Esc 恢复进入前选择（零写入）',
  )

  /* ───────── ⑩ 非法输入：原地报错、会话不关、零写入；可改对继续 ───────── */
  await selectMany([ids.square0])
  await wait(150)
  const invalidBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  await fillAndEnter('x')
  await fillAndEnter('0')
  let invalidPrompt = await surfacePrompt()
  expect(invalidPrompt.active === true, '距离 0 报错后会话仍开着')
  expect(/拉伸距离必须大于 0/.test(invalidPrompt.prompt), '距离 0 原地报错（提示行）', invalidPrompt.prompt)
  expect(invalidPrompt.step === 'distance', '非法输入不推进步骤', String(invalidPrompt.step))
  await fillAndEnter('abc')
  invalidPrompt = await surfacePrompt()
  expect(/不是有效数字/.test(invalidPrompt.prompt), '非数字输入原地报错', invalidPrompt.prompt)
  expect((await objectCount()) === invalidBefore.count, '非法参数零写入')
  expect((await historyDepth()) === invalidBefore.depth, '非法参数零 undo')
  await fillAndEnter('1')
  await waitUntil(async () => (await objectCount()) === invalidBefore.count + 1, '改对距离后创建')
  expect((await objectCount()) === invalidBefore.count + 1, '改对参数后正常创建（会话不丢）')

  // 非法选择：开放直线当拉伸轮廓 → 选择不可用态，可重新选择。
  await selectMany([ids.openLine])
  await wait(150)
  const badSelectionBefore = { depth: await historyDepth(), count: await objectCount() }
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  let badPrompt = await surfacePrompt()
  expect(badPrompt.stage === 'selection-error', '开放轮廓 → 选择不可用态', String(badPrompt.stage))
  expect(/不是闭合曲线/.test(badPrompt.prompt), '选择原因原地显示（不退回 toast）', badPrompt.prompt)
  expect(badPrompt.chips.some((chip) => chip.label === '重新选择'), '选择不可用态提供「重新选择」chip')
  expect((await objectCount()) === badSelectionBefore.count, '非法选择零写入')
  expect((await historyDepth()) === badSelectionBefore.depth, '非法选择零 undo')
  await clickChip('重新选择')
  await waitUntil(async () => (await commandSession())?.active === true, '重新选择进入选择阶段')
  expect((await surfacePrompt())?.active !== true, '重新选择后结束了参数会话')
  await escapeKey()

  /* ───────── ⑪ CPlane：拉伸方向默认取当前工作平面法向 ───────── */
  const front = await page.evaluate(() => window.__cad3dGeo.cplanePreset('front'))
  expect(front?.ok === true, '切到 Front 工作平面', JSON.stringify(front ?? null))
  await selectMany([ids.square0])
  await wait(150)
  await clickCommand('cad3d.surface.extrude')
  await waitPrompt('extrude')
  const frontPrompt = await surfacePrompt()
  expect(
    frontPrompt.values.dx === 0 && Math.abs(frontPrompt.values.dy + 1) < 1e-9 && frontPrompt.values.dz === 0,
    'Front 平面下拉伸方向默认 = 平面法向 [0,-1,0]',
    JSON.stringify(frontPrompt.values),
  )
  await escapeKey()
  await page.evaluate(() => window.__cad3dGeo.cplanePreset('world'))
  expect(
    (await page.evaluate(() => window.__cad3dGeo.cplane())).name === 'World XY',
    '恢复 World XY 工作平面',
  )

  /* ───────── ⑫ 平面面拒绝不存在的选项（原地报错、不发请求） ───────── */
  await selectMany([ids.square0])
  await wait(150)
  await clickCommand('cad3d.surface.planar')
  await waitPrompt('planar')
  const planarBeforeOption = await objectCount()
  await fillAndEnter('solid')
  expect(
    /v4 schema 没有 options/.test((await surfacePrompt()).prompt),
    '平面面键入 solid 原地报错（不伪造选项）',
    (await surfacePrompt()).prompt,
  )
  expect((await objectCount()) === planarBeforeOption, '平面面非法选项零写入')
  await escapeKey()

  /* ───────── ⑬ 命令历史：回显 + 结果都进 dock 历史 ───────── */
  const messages = await historyMessages()
  const historyText = messages.map((entry) => entry.text).join('\n')
  expect(
    /(拉伸面|平面面)：/.test(historyText),
    '命令历史回显命令启动（曲面的命令栏回显）',
    historyText.slice(0, 200),
  )
  expect(/已创建拉伸面|已创建平面面/.test(historyText), '命令历史记录创建结果', historyText.slice(-300))
  const finalDockPrompt = await dockPrompt()
  expect(
    /输入命令|当前输入/.test(finalDockPrompt),
    '所有会话结束后命令栏恢复默认提示',
    finalDockPrompt,
  )

  await screenshot('p289-03-final.png')

  /* ───────── ⑭ 收尾口径 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/Failed to load resource.*(503|409)/i.test(entry.text) &&
      !/status of (503|409)/i.test(entry.text) &&
      // 预览临时面在快速连续输入时可能被 dispose 两次：服务端回 404 属于
      // 预期竞态（dispose 幂等），不算页面错误。
      !/surface\/dispose.*(404|409)/i.test(entry.url ?? ''),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole).slice(0, 500))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
} catch (error) {
  fatal = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  note(`EXCEPTION ${fatal}`)
} finally {
  if (page !== null) {
    try {
      await page.close()
    } catch {
      // 页面可能已崩溃。
    }
  }
  if (browser !== null) {
    try {
      await browser.close()
    } catch {
      // 同上。
    }
  }
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(400)
    try {
      server.child.kill('SIGKILL')
    } catch {
      // 已退出。
    }
  }
  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) {
      note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    }
  }
  if (checks.length < 35) {
    failed.push({ label: `断言数 ${checks.length} < 35`, pass: false })
  }
  writeFileSync(
    LOG_PATH,
    [
      `# P289 曲面命令行提示 真机验收日志（${new Date().toISOString()}）`,
      '',
      ...log,
      '',
      fatal === null ? 'RESULT: PASS' : `RESULT: FAIL — ${fatal}`,
    ].join('\n'),
    'utf8',
  )
  if (fatal !== null || failed.length > 0) {
    console.error(`P289 验收失败：${fatal ?? `${failed.length} 条断言失败`}`)
    process.exitCode = 1
  } else {
    console.log('P289 验收通过')
    process.exitCode = 0
  }
}
