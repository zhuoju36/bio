/**
 * P186 真机验收：M7 CPlane 工作平面 + 命令行（别名/帮助/历史）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p186-acceptance.mjs
 *
 * 自起演示服务（端口 5255，隔离 /tmp/p186-acc-*，BIO_PROFILE=arch-scheme），真实 HTTP + Playwright：
 *  ① 初始：状态栏「工作平面：World XY」、调试钩子 cplane()=World XY、视口按该平面重建网格；
 *  ② Front：功能区命令切平面 → 状态栏/钩子/视口三层一致（法向 −Y、平面内 Y 轴 +Z，
 *     网格立起），相机不动、画面变化（截图）；
 *  ③ Front 拾取：多段线命令在画布点 2 个位置（网格吸附自动建构造点），Enter 结束；
 *     文档折线顶点全部 |y| < 1e-6（落在 XZ 平面），z 有变化；
 *  ④ Top：同样两点 → 顶点全部 |z| < 1e-6（XY 平面），切换后画面随网格重画变化；
 *  ⑤ Right：法向 +X、网格再转向（截图）；
 *  ⑥ 命令行：反引号唤起、l/c 进入拾取并出提示、Esc 退出、ze 缩放、? 命令表、
 *     zzz 未注册、冒号唤起、执行 l 后 ↑ 取回 l；
 *  ⑦ 0 pageerror、0 非预期 console error。截图写 docs/ui-mockups/real/p186-*.png，
 *     日志写 p186-verify-log.txt。
 *
 * 网格「存在/转向」用画布像素统计：测量帧临时移除 toast、隐藏左下 HUD（测量后立刻恢复；
 * 不改文档、不改工作平面、不改选择）。多段线的画布点击依赖默认开启的网格捕捉：
 * 点击空白处时命令层在该坐标建构造点（与人工操作同一路径）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P186_PORT ?? 5255)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p186-acc-data'
const WORKSPACE_DIR = '/tmp/p186-acc-workspace'
const SCREENSHOT_DIR = HERE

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
const approx = (actual, expected, tolerance = 1e-9) =>
  Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 30000, intervalMs = 100) {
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

const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path)

/** 启动演示服务并收集日志。 */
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

async function waitForServer(timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200 || state.status === 503) return state
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

const child = startServer()
note(`演示服务 PID=${child.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  /* ───────── ⓪ 服务 / profile ───────── */
  const stateResponse = await waitForServer()
  expect(stateResponse.status === 200, '演示服务已启动且 /api/geo/state 可读', String(stateResponse.status))
  const profile = await getJson('/api/profile')
  expect(profile.status === 200, 'GET /api/profile = 200', String(profile.status))
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true', String(profile.json?.capabilities?.cad3d))

  /* ───────── ① 打开页面与通用读值 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  expect(true, '三维视口 + 几何面板 + 调试钩子已挂载')

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const cplaneState = () => page.evaluate(() => window.__cad3dGeo.cplane())
  const cameraState = () => page.evaluate(() => window.__cad3dGeo.cameraState())
  const statusText = async () => (await page.locator('.bio-status').innerText()).replace(/\n/g, ' | ')
  const hintText = async () => (await page.locator('.bio-cad3d-geo-hint').innerText()).trim()
  const toastTexts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const commandBar = page.locator('.bio-cad3d-commandline')
  const commandInput = page.locator('[data-role="cad3d-commandline"]')
  const commandOutput = page.locator('.bio-cad3d-commandline-output')
  const ribbon = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const clickCommand = (id) => clickRibbonCommand(page, id)
  const canvasBox = () =>
    page.evaluate(() => {
      const rect = document.querySelector('canvas.bio-cad3d-canvas').getBoundingClientRect()
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    })
  const clickCanvasAt = async (fractionX, fractionY) => {
    const rect = await canvasBox()
    await page.mouse.click(
      Math.round(rect.left + rect.width * fractionX),
      Math.round(rect.top + rect.height * fractionY),
    )
  }
  const polylineCoords = (polylineId) =>
    page.evaluate((id) => {
      const state = window.__cad3dGeo.state()
      const polyline = state.document.objects.find((object) => object.id === id)
      const pointIds = Array.isArray(polyline?.points) ? polyline.points : []
      return pointIds.map((pointId) => {
        const point = state.document.objects.find((object) => object.id === pointId)
        return Array.isArray(point?.point) ? point.point : null
      })
    }, polylineId)
  const screenshot = async (name) => {
    // toast 是自动消失的瞬时反馈：截图前清掉，证据图里不遮画面（不改文档/选择）。
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
    return path
  }

  /**
   * 画布像素统计：painted = 与视口背景色不同的像素数；cx/cy = 这些像素的质心。
   *
   * 空文档时 three 场景里只有 CPlane 网格（已选对象才有 Gumball），所以 painted
   * 直接证明「网格渲染出来了」；切平面后质心/整帧字节变化证明「网格重画、方向变了」。
   * 测量帧临时隐藏左下 HUD、移除 toast（它们都是 HTML 浮层，会污染画布截图），
   * 测完恢复——不改文档、不改工作平面、不改选择。
   */
  async function measureCanvas() {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
      const hud = document.querySelector('.bio-cad3d-hud')
      if (hud !== null) hud.style.visibility = 'hidden'
    })
    await wait(120)
    const rect = await canvasBox()
    const buffer = await page.screenshot({
      clip: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    })
    await page.evaluate(() => {
      const hud = document.querySelector('.bio-cad3d-hud')
      if (hud !== null) hud.style.visibility = ''
    })
    const stats = await page.evaluate(async (dataUrl) => {
      const image = new Image()
      image.src = dataUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
      // three 场景背景色 0x0b1015（viewport.js）；网格线 0x22303c / 0x35506a 经抗锯齿后
      // 与背景有可见差异，按通道绝对差之和 > 5 计为「画了东西」。
      const background = [0x0b, 0x10, 0x15]
      let painted = 0
      let sumX = 0
      let sumY = 0
      for (let index = 0; index < data.length; index += 4) {
        const distance =
          Math.abs(data[index] - background[0]) +
          Math.abs(data[index + 1] - background[1]) +
          Math.abs(data[index + 2] - background[2])
        if (distance <= 5) continue
        painted += 1
        const pixel = index / 4
        sumX += pixel % canvas.width
        sumY += Math.floor(pixel / canvas.width)
      }
      return {
        width: canvas.width,
        height: canvas.height,
        painted,
        ratio: painted / (canvas.width * canvas.height),
        cx: painted === 0 ? 0 : sumX / painted,
        cy: painted === 0 ? 0 : sumY / painted,
      }
    }, `data:image/png;base64,${buffer.toString('base64')}`)
    return { buffer, ...stats }
  }

  /** 反引号 / 冒号唤起命令行（真实键盘事件，走 document 级快捷键）。 */
  async function summonCommandLine(key, label) {
    await page.keyboard.press(key)
    await waitUntil(async () => (await commandBar.isVisible()) === true, label)
  }

  await waitUntil(async () => (await geoState()).loaded === true, 'UI 几何会话加载完成')
  await waitUntil(async () => (await cplaneState()).viewport !== null, '视口工作平面就绪')

  /* ───────── ② 初始状态：World XY + 网格 ───────── */
  const initialObjects = await objects()
  expect(initialObjects.length === 0, '初始文档为空（0 对象）', String(initialObjects.length))
  const initialStatus = await statusText()
  expect(/工作平面：World XY/.test(initialStatus), '状态栏显示「工作平面：World XY」', initialStatus.slice(0, 200))
  const initialCPlane = await cplaneState()
  expect(initialCPlane.label === 'World XY', '调试钩子 cplane() = World XY', String(initialCPlane.label))
  expect(initialCPlane.text === '工作平面：World XY', '钩子文案「工作平面：World XY」', String(initialCPlane.text))
  expect(
    approx(initialCPlane.normal[0], 0) && approx(initialCPlane.normal[1], 0) && approx(initialCPlane.normal[2], 1),
    'World XY 法向 = 世界 +Z',
    JSON.stringify(initialCPlane.normal),
  )
  expect(
    initialCPlane.viewport !== null &&
      initialCPlane.viewport.name === 'World XY' &&
      approx(initialCPlane.viewport.normal[2], 1),
    '视口已按 World XY 重建网格（getCPlane 与其一致）',
    JSON.stringify(initialCPlane.viewport),
  )
  for (const id of [
    'cad3d.cplane.world',
    'cad3d.cplane.top',
    'cad3d.cplane.front',
    'cad3d.cplane.right',
    'cad3d.cplane.reset',
  ]) {
    expect((await ribbon(id).count()) === 1, `工作平面命令存在：${id}`)
  }
  const worldCanvas = await measureCanvas()
  note(
    `World 画布统计：painted=${worldCanvas.painted}（${(worldCanvas.ratio * 100).toFixed(2)}%），质心=(${worldCanvas.cx.toFixed(1)}, ${worldCanvas.cy.toFixed(1)})`,
  )
  expect(
    worldCanvas.painted > 5000 && worldCanvas.ratio > 0.005,
    '初始画布已渲染工作平面网格（空文档下画面非空）',
    `网格像素 ${worldCanvas.painted}/${worldCanvas.width * worldCanvas.height}`,
  )
  await screenshot('p186-01-world.png')
  expect(existsSync(resolve(SCREENSHOT_DIR, 'p186-01-world.png')), '截图 p186-01-world.png 已生成')

  /* ───────── ③ 造 2 个种子点（多段线命令要求文档里已有 ≥2 个点对象） ───────── */
  const seeded = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [8, 6, 0] },
      { kind: 'point', point: [-7, 5, 0] },
    ],
  })
  expect(
    seeded.status === 200 && seeded.json?.document?.objects?.length === 2,
    'API 造 2 个种子点（让多段线命令可用）',
    String(seeded.status),
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 2, 'UI 同步 2 个种子点')
  expect((await objects()).length === 2, '种子点写入 UI 文档', String((await objects()).length))

  /* ───────── ④ Front：切平面 ───────── */
  const cameraWorld = await cameraState()
  await clickCommand('cad3d.cplane.front')
  await waitUntil(async () => (await cplaneState()).label === 'Front', '切到 Front 工作平面')
  const frontStatus = await statusText()
  expect(/工作平面：Front/.test(frontStatus), '状态栏显示「工作平面：Front」', frontStatus.slice(0, 200))
  const frontCPlane = await cplaneState()
  expect(frontCPlane.label === 'Front' && frontCPlane.text === '工作平面：Front', '调试钩子报告 Front', JSON.stringify(frontCPlane))
  expect(
    approx(frontCPlane.normal[0], 0) && approx(frontCPlane.normal[1], -1) && approx(frontCPlane.normal[2], 0),
    'Front 法向 = −Y',
    JSON.stringify(frontCPlane.normal),
  )
  expect(
    approx(frontCPlane.xAxis[0], 1) && approx(frontCPlane.yAxis[2], 1),
    'Front 平面内 X 向右、Z 向上（网格竖立）',
    JSON.stringify({ xAxis: frontCPlane.xAxis, yAxis: frontCPlane.yAxis }),
  )
  expect(
    frontCPlane.viewport !== null &&
      frontCPlane.viewport.name === 'Front' &&
      approx(frontCPlane.viewport.normal[1], -1),
    '视口按 Front 重建网格（getCPlane 法向 −Y）',
    JSON.stringify(frontCPlane.viewport),
  )
  const cameraFront = await cameraState()
  expect(
    JSON.stringify(cameraFront) === JSON.stringify(cameraWorld),
    '切换工作平面不移动相机（画面变化只来自网格）',
    JSON.stringify(cameraFront),
  )
  const frontCanvas = await measureCanvas()
  expect(
    !frontCanvas.buffer.equals(worldCanvas.buffer),
    '切到 Front 后视口画面变化（网格立起，截图可见）',
    `PNG ${frontCanvas.buffer.length} B vs ${worldCanvas.buffer.length} B`,
  )
  expect(frontCanvas.painted > 5000, 'Front 网格仍已渲染', `网格像素 ${frontCanvas.painted}`)
  expect(
    Math.abs(frontCanvas.cy - worldCanvas.cy) > 20,
    'Front 网格画面质心较 World 明显移动（方向变化）',
    `cy ${frontCanvas.cy.toFixed(1)} vs ${worldCanvas.cy.toFixed(1)}`,
  )

  /* ───────── ⑤ Front 平面拾取：画布点 2 个位置 → 折线顶点 y≈0 ───────── */
  const beforeFrontPick = (await objects()).length
  await clickCommand('cad3d.geo.polyline')
  await waitUntil(async () => (await hintText()).includes('多段线'), 'Front：进入多段线拾取')
  expect(true, '多段线命令进入拾取模式（视口提示含「多段线」）', await hintText())
  await clickCanvasAt(0.3, 0.62)
  await waitUntil(async () => (await objects()).length === beforeFrontPick + 1, 'Front：第 1 次画布点击吸附建构造点')
  await clickCanvasAt(0.62, 0.36)
  await waitUntil(async () => (await objects()).length === beforeFrontPick + 2, 'Front：第 2 次画布点击吸附建构造点')
  expect((await hintText()).includes('已选 2 个点'), '视口提示「已选 2 个点」', await hintText())
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  await waitUntil(
    async () => (await objects()).some((object) => object.kind === 'polyline'),
    'Front：Enter 结束多段线',
  )
  const frontPolyline = (await objects()).filter((object) => object.kind === 'polyline').at(-1)
  const frontCoords = await polylineCoords(frontPolyline.id)
  note(`Front 折线 ${frontPolyline.id} 实测坐标：${JSON.stringify(frontCoords)}`)
  expect(frontPolyline.points.length === 2, 'Front 多段线 2 个顶点', JSON.stringify(frontPolyline.points))
  expect(frontCoords.length === 2 && frontCoords.every((point) => point !== null), 'Front 顶点坐标可解析', JSON.stringify(frontCoords))
  frontCoords.forEach((point, index) => {
    expect(
      point !== null && Math.abs(point[1]) < 1e-6,
      `Front 顶点 ${index + 1} 落在 XZ 工作平面（|y| < 1e-6）`,
      JSON.stringify(point),
    )
  })
  expect(
    Math.abs(frontCoords[0][2] - frontCoords[1][2]) > 0.5,
    'Front 两个顶点 z 不同（在竖平面内拾取到不同高度）',
    `${frontCoords[0][2]} vs ${frontCoords[1][2]}`,
  )
  expect(
    frontCoords.every((point) => Math.abs(point[0]) <= 30 && Math.abs(point[2]) <= 30),
    'Front 顶点坐标在合理范围内（|x|、|z| ≤ 30 m）',
    JSON.stringify(frontCoords),
  )
  await screenshot('p186-02-front-polyline.png')
  expect(existsSync(resolve(SCREENSHOT_DIR, 'p186-02-front-polyline.png')), '截图 p186-02-front-polyline.png 已生成')

  /* ───────── ⑥ Top：切平面 + 同样拾取两点 → 折线顶点 z≈0 ───────── */
  await clickCommand('cad3d.cplane.top')
  await waitUntil(async () => (await cplaneState()).label === 'Top', '切到 Top 工作平面')
  expect(/工作平面：Top/.test(await statusText()), '状态栏显示「工作平面：Top」', (await statusText()).slice(0, 200))
  const topCPlane = await cplaneState()
  expect(topCPlane.label === 'Top' && topCPlane.text === '工作平面：Top', '调试钩子报告 Top（与 World XY 同轴、按名字区分）', String(topCPlane.label))
  expect(
    approx(topCPlane.normal[0], 0) && approx(topCPlane.normal[1], 0) && approx(topCPlane.normal[2], 1),
    'Top 法向 = +Z',
    JSON.stringify(topCPlane.normal),
  )
  expect(
    topCPlane.viewport !== null && topCPlane.viewport.name === 'Top' && approx(topCPlane.viewport.normal[2], 1),
    '视口按 Top 重建网格（getCPlane 一致）',
    JSON.stringify(topCPlane.viewport),
  )
  const topCanvas = await measureCanvas()
  note(
    `Top 画布统计：painted=${topCanvas.painted}，质心=(${topCanvas.cx.toFixed(1)}, ${topCanvas.cy.toFixed(1)})`,
  )
  expect(
    !topCanvas.buffer.equals(frontCanvas.buffer),
    '切到 Top 后视口画面变化（网格重新躺平）',
    `PNG ${topCanvas.buffer.length} B vs ${frontCanvas.buffer.length} B`,
  )
  expect(topCanvas.painted > 5000, 'Top 网格仍已渲染', `网格像素 ${topCanvas.painted}`)
  expect(
    Math.abs(topCanvas.cy - frontCanvas.cy) > 20,
    'Top 网格画面质心较 Front 明显移动（方向变化）',
    `cy ${topCanvas.cy.toFixed(1)} vs ${frontCanvas.cy.toFixed(1)}`,
  )

  const beforeTopPick = (await objects()).length
  await clickCommand('cad3d.geo.polyline')
  await waitUntil(async () => (await hintText()).includes('多段线'), 'Top：进入多段线拾取')
  await clickCanvasAt(0.2, 0.75)
  await waitUntil(async () => (await objects()).length === beforeTopPick + 1, 'Top：第 1 次画布点击吸附建构造点')
  await clickCanvasAt(0.7, 0.8)
  await waitUntil(async () => (await objects()).length === beforeTopPick + 2, 'Top：第 2 次画布点击吸附建构造点')
  expect((await hintText()).includes('已选 2 个点'), 'Top 视口提示「已选 2 个点」', await hintText())
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  await waitUntil(
    async () => (await objects()).filter((object) => object.kind === 'polyline').length === 2,
    'Top：Enter 结束第二条多段线',
  )
  const topPolyline = (await objects()).filter((object) => object.kind === 'polyline').at(-1)
  const topCoords = await polylineCoords(topPolyline.id)
  note(`Top 折线 ${topPolyline.id} 实测坐标：${JSON.stringify(topCoords)}`)
  expect(topPolyline.points.length === 2, 'Top 多段线 2 个顶点', JSON.stringify(topPolyline.points))
  expect(topCoords.length === 2 && topCoords.every((point) => point !== null), 'Top 顶点坐标可解析', JSON.stringify(topCoords))
  topCoords.forEach((point, index) => {
    expect(
      point !== null && Math.abs(point[2]) < 1e-6,
      `Top 顶点 ${index + 1} 落在 XY 工作平面（|z| < 1e-6）`,
      JSON.stringify(point),
    )
  })
  expect(
    Math.hypot(topCoords[0][0] - topCoords[1][0], topCoords[0][1] - topCoords[1][1]) > 0.5,
    'Top 两个顶点 xy 不同（在平面内拾取到不同位置）',
    `${JSON.stringify(topCoords[0].slice(0, 2))} vs ${JSON.stringify(topCoords[1].slice(0, 2))}`,
  )
  expect(
    topCoords.every((point) => Math.abs(point[0]) <= 30 && Math.abs(point[1]) <= 30),
    'Top 顶点坐标在合理范围内（|x|、|y| ≤ 30 m）',
    JSON.stringify(topCoords),
  )
  await screenshot('p186-03-top-polyline.png')
  expect(existsSync(resolve(SCREENSHOT_DIR, 'p186-03-top-polyline.png')), '截图 p186-03-top-polyline.png 已生成')

  /* ───────── ⑦ Right：切平面（网格再转向） ───────── */
  await clickCommand('cad3d.cplane.right')
  await waitUntil(async () => (await cplaneState()).label === 'Right', '切到 Right 工作平面')
  expect(/工作平面：Right/.test(await statusText()), '状态栏显示「工作平面：Right」', (await statusText()).slice(0, 200))
  const rightCPlane = await cplaneState()
  expect(rightCPlane.label === 'Right' && rightCPlane.text === '工作平面：Right', '调试钩子报告 Right', JSON.stringify(rightCPlane))
  expect(
    approx(rightCPlane.normal[0], 1) && approx(rightCPlane.normal[1], 0) && approx(rightCPlane.normal[2], 0),
    'Right 法向 = +X',
    JSON.stringify(rightCPlane.normal),
  )
  expect(
    approx(rightCPlane.xAxis[1], 1) && approx(rightCPlane.yAxis[2], 1),
    'Right 平面内 Y 向右、Z 向上（网格竖立）',
    JSON.stringify({ xAxis: rightCPlane.xAxis, yAxis: rightCPlane.yAxis }),
  )
  expect(
    rightCPlane.viewport !== null && approx(rightCPlane.viewport.normal[0], 1),
    '视口按 Right 重建网格（getCPlane 法向 +X）',
    JSON.stringify(rightCPlane.viewport),
  )
  const rightCanvas = await measureCanvas()
  note(
    `Right 画布统计：painted=${rightCanvas.painted}，质心=(${rightCanvas.cx.toFixed(1)}, ${rightCanvas.cy.toFixed(1)})`,
  )
  expect(
    !rightCanvas.buffer.equals(topCanvas.buffer),
    '切到 Right 后视口画面变化（网格再转向）',
    `PNG ${rightCanvas.buffer.length} B vs ${topCanvas.buffer.length} B`,
  )
  expect(rightCanvas.painted > 5000, 'Right 网格仍已渲染', `网格像素 ${rightCanvas.painted}`)
  await screenshot('p186-04-right.png')
  expect(existsSync(resolve(SCREENSHOT_DIR, 'p186-04-right.png')), '截图 p186-04-right.png 已生成')

  /* ───────── ⑧ 命令行：唤起 / 别名 / 帮助 / 未知 / 历史 ───────── */
  expect((await commandBar.isHidden()) === true, '初始命令行隐藏', String(await commandBar.isHidden()))
  await summonCommandLine('Backquote', '反引号唤起命令行')
  expect(
    (await commandInput.isVisible()) === true && (await commandBar.isVisible()) === true,
    '反引号唤起命令行（[data-role="cad3d-commandline"] 可见）',
  )
  expect(
    (await page.evaluate(() => document.activeElement?.getAttribute?.('data-role'))) === 'cad3d-commandline',
    '命令行输入框自动获得焦点',
  )

  await page.keyboard.type('l')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await hintText()).includes('直线'), 'l 进入直线拾取')
  expect(/直线/.test(await hintText()), 'l / line → 直线命令进入拾取（视口提示含「直线」）', await hintText())
  expect((await commandBar.isHidden()) === true, '命令执行成功后命令行自动关闭')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-cad3d-geo-hint').isHidden()) === true, 'Esc 退出直线拾取')
  expect(true, 'Esc 退出直线拾取（提示条隐藏）')

  await summonCommandLine('Backquote', '反引号再次唤起命令行')
  await page.keyboard.type('c')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await hintText()).includes('圆'), 'c 进入圆命令')
  expect(/圆/.test(await hintText()), 'c / circle → 圆命令提示出现', await hintText())
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-cad3d-geo-hint').isHidden()) === true, 'Esc 退出圆命令')
  expect(true, 'Esc 退出圆命令')

  await summonCommandLine('Backquote', '反引号唤起命令行（ze）')
  await page.keyboard.type('ze')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await commandBar.isHidden()) === true, 'ze 执行后命令行关闭')
  await waitUntil(async () => /缩放/.test(await toastTexts()), 'ze 执行提示「已缩放…」', 8000)
  expect(
    /缩放/.test(await toastTexts()) && !/(失败|错误|未知)/.test(await toastTexts()),
    'ze / zoom → 缩放全图，不报错',
    await toastTexts(),
  )

  await summonCommandLine('Backquote', '反引号唤起命令行（帮助）')
  await page.keyboard.type('?')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await commandOutput.isVisible()) === true, '? 输出命令表')
  const helpText = await commandOutput.innerText()
  expect(helpText.includes('命令（共'), '? → 帮助列表出现（带命令总数）', helpText.split('\n')[0])
  expect(helpText.includes('l / line') && helpText.includes('pl / polyline'), '帮助列表含 line / polyline 别名', helpText.slice(0, 200))
  expect(helpText.includes('c / circle'), '帮助列表含 circle 别名', helpText.slice(0, 200))
  expect((await commandBar.isVisible()) === true, '帮助列表在命令行内展开（命令行保持打开）')
  await screenshot('p186-05-commandline.png')
  expect(existsSync(resolve(SCREENSHOT_DIR, 'p186-05-commandline.png')), '截图 p186-05-commandline.png 已生成')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await commandBar.isHidden()) === true, 'Esc 关闭帮助列表')

  await summonCommandLine('Backquote', '反引号唤起命令行（未知命令）')
  await page.keyboard.type('zzz')
  await page.keyboard.press('Enter')
  await waitUntil(async () => /未知命令/.test(await commandOutput.innerText()), 'zzz 未注册提示')
  const unknownText = await commandOutput.innerText()
  expect(unknownText.includes('未知命令') && unknownText.includes('zzz'), 'zzz → 未注册提示（命令行输出）', unknownText)
  expect(/未知命令/.test(await toastTexts()), 'zzz → 警告 toast', await toastTexts())
  expect((await commandBar.isVisible()) === true, '未知命令后命令行保持打开（可改正）')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await commandBar.isHidden()) === true, 'Esc 关闭未注册提示')

  /* 冒号唤起 + 历史：先执行 l，再 ↑ 取回 l。 */
  await summonCommandLine('Shift+Semicolon', '冒号唤起命令行')
  expect((await commandBar.isVisible()) === true, '冒号「:」也能唤起命令行')
  await page.keyboard.type('l')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await hintText()).includes('直线'), '命令行执行 l（历史记录）')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-cad3d-geo-hint').isHidden()) === true, 'Esc 退出直线拾取（历史前）')
  await summonCommandLine('Backquote', '反引号唤起命令行（查看历史）')
  await page.keyboard.press('ArrowUp')
  await waitUntil(async () => (await commandInput.inputValue()) === 'l', '↑ 取回历史命令 l')
  expect((await commandInput.inputValue()) === 'l', '历史：执行 l 后 ↑ 出现 l', await commandInput.inputValue())
  expect(
    (await page.evaluate(() => window.__cad3dGeo.commandLine.history())).includes('l'),
    '命令历史包含已执行的 l',
    JSON.stringify(await page.evaluate(() => window.__cad3dGeo.commandLine.history())),
  )
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await commandBar.isHidden()) === true, 'Esc 关闭命令行（收尾）')

  /* ───────── ⑨ 收尾：文档对象数、控制台 ───────── */
  const finalObjects = await objects()
  // 2 个种子点 + Front 拾取 2 个构造点 + 1 条折线 + Top 拾取 2 个构造点 + 1 条折线 = 8。
  expect(finalObjects.length === 8, '收尾文档 8 个对象（2 种子点 + 4 构造点 + 2 折线）', String(finalObjects.length))
  expect((await cplaneState()).label === 'Right', '收尾工作平面保持 Right（命令间互不干扰）', (await cplaneState()).label)
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404|400)/i.test(text) &&
      !/status of (503|409|404|400)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error（允许启动时内核端点的预期 503）', JSON.stringify(unexpectedConsole.slice(0, 3)))
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已关闭。
  }
  try {
    child.child.kill('SIGTERM')
  } catch {
    // 可能已退出。
  }
  await wait(400)
  try {
    if (child.child.exitCode === null) child.child.kill('SIGKILL')
  } catch {
    // 可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P186 真机验收（M7 CPlane 工作平面 + 命令行）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}；BIO_PROFILE=arch-scheme`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...child.lines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p186-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p186-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
