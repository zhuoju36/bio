/**
 * P188 真机验收：M7 显示分析（剖切平面 / 斑马线 / 显示模式）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p188-acceptance.mjs
 *
 * 自起演示服务（端口 5256，隔离 /tmp/p188-acc-*，BIO_PROFILE=arch-scheme）：
 *  ① 命令注册：剖切… / 斑马线 / 显示：着色 三条命令在「视图」页；
 *     CLI 状态栏初始「剖切：关 / 斑马线：关 / 显示：着色」；
 *  ② 造一个 2 m 立方体**三角网格**（/api/geo/objects），拟合窗口，量取画布上
 *     立方体像素（蓝通道显著高于红通道的像素）作为基准；
 *  ③ 剖切：对话框勾选启用 + offset 0.5 → 下半被裁（像素数下降、亮像素包围盒
 *     下沿上移），截图；offset 1.2 → 裁切位置再上移（像素进一步减少）；
 *     flip → 保留侧反转（画面与不翻转不同）；取消启用 → 裁切清除、画面
 *     像素级还原基准；
 *  ④ 追加曲面（三点平面面）、圆、直线；斑马线开关 → 状态栏/命令勾选态/材质
 *     注入计数；开关后画面变化、关闭后像素级还原；点/线材质不注入；
 *  ⑤ 显示模式三态：着色 → 线框 → 半透明 → 着色；每态读状态栏与材质计数，
 *     画面变化；半透明态下再建一个网格 → 新面材质继承 ghost；
 *  ⑥ 0 pageerror、0 非预期 console error；截图 /tmp/p188-*.png，
 *     日志写 docs/ui-mockups/real/p188-verify-log.txt。
 *
 * 像素测量会临时移除 toast、隐藏左下 HUD，测完恢复；不改文档/显示状态。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P188_PORT ?? 5256)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p188-acc-data'
const WORKSPACE_DIR = '/tmp/p188-acc-workspace'
const SCREENSHOT_DIR = '/tmp'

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
const approx = (actual, expected, tolerance = 1e-6) =>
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

/** 小端 Float32/Uint32 → base64（与 `packages/bio-geo` 的编码同字节序）。 */
function encodeFloat32LE(values) {
  const buffer = Buffer.alloc(values.length * 4)
  for (let index = 0; index < values.length; index += 1) {
    buffer.writeFloatLE(values[index], index * 4)
  }
  return buffer.toString('base64')
}
function encodeUint32LE(values) {
  const buffer = Buffer.alloc(values.length * 4)
  for (let index = 0; index < values.length; index += 1) {
    buffer.writeUInt32LE(values[index], index * 4)
  }
  return buffer.toString('base64')
}

/** 2 m 立方体（z ∈ [-0.5, 1.5]，中心在 z=0.5）：用 mesh 对象造，便于剖切一半。 */
function cubeMesh(xOffset = 0) {
  const positions = []
  const corners = [
    [-1, -1, -0.5],
    [1, -1, -0.5],
    [1, 1, -0.5],
    [-1, 1, -0.5],
    [-1, -1, 1.5],
    [1, -1, 1.5],
    [1, 1, 1.5],
    [-1, 1, 1.5],
  ]
  for (const corner of corners) positions.push(corner[0] + xOffset, corner[1], corner[2])
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]
  return {
    kind: 'mesh',
    positionsBase64: encodeFloat32LE(positions),
    indicesBase64: encodeUint32LE(indices),
    vertexCount: 8,
    triangleCount: 12,
  }
}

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

  /* ───────── ① 打开页面 ───────── */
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
  const viewState = () => page.evaluate(() => window.__cad3dGeo.viewState())
  const statusText = async () => (await page.locator('.bio-status').innerText()).replace(/\n/g, ' | ')
  const toastTexts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  // 状态栏项也带 data-command，必须限定在功能区按钮上（p186 踩过同样的坑）。
  const ribbon = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const clickCommand = async (id) => {
    // 显示分析命令在「视图」页；先激活该页签再点按钮。
    await page.locator('.bio-shell-ribbon-tab[data-tab="view"]').first().click()
    await ribbon(id).click()
  }
  const fillDialog = async (param, value) => {
    await page
      .locator(`[data-geo-dialog="view-section"] [data-geo-param="${param}"]`)
      .fill(String(value))
  }
  const checkDialog = async (param, checked) => {
    const locator = page.locator(
      `[data-geo-dialog="view-section"] [data-geo-param="${param}"]`,
    )
    if (checked) await locator.check()
    else await locator.uncheck()
  }
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector('[data-geo-dialog="view-section"]', {
      state: 'detached',
      timeout: 30000,
    })
  }
  const openSectionDialog = async () => {
    await clickCommand('cad3d.view.section')
    await page.waitForSelector('[data-geo-dialog="view-section"]', { timeout: 30000 })
  }
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
    return path
  }

  const canvasBox = () =>
    page.evaluate(() => {
      const rect = document.querySelector('canvas.bio-cad3d-canvas').getBoundingClientRect()
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    })

  /**
   * 画布「立方体像素」统计：立方体是强调蓝（r≈76,g≈194,b≈255），网格线是
   * 低饱和深蓝（b−r≈26），因此 `b>110 && b−r>80` 只圈住实体面（半透明面
   * 0.26 混合后 b−r≈54；剖切面示意 0.07 叠在网格中线上 b−r≈62，也不会计入）。
   * 返回像素数、包围盒与质心。
   */
  async function measureCubePixels() {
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
      let painted = 0
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let sumX = 0
      let sumY = 0
      for (let index = 0; index < data.length; index += 4) {
        const red = data[index]
        const blue = data[index + 2]
        if (!(blue > 110 && blue - red > 80)) continue
        painted += 1
        const pixel = index / 4
        const x = pixel % canvas.width
        const y = Math.floor(pixel / canvas.width)
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        sumX += x
        sumY += y
      }
      return {
        width: canvas.width,
        height: canvas.height,
        painted,
        minX: painted === 0 ? null : minX,
        minY: painted === 0 ? null : minY,
        maxX: painted === 0 ? null : maxX,
        maxY: painted === 0 ? null : maxY,
        cx: painted === 0 ? null : sumX / painted,
        cy: painted === 0 ? null : sumY / painted,
      }
    }, `data:image/png;base64,${buffer.toString('base64')}`)
    return { buffer, ...stats }
  }

  const sectionInfo = async () => (await viewState()).overlay.section
  const zebraInfo = async () => (await viewState()).overlay.zebra
  const displayInfo = async () => (await viewState()).overlay.display
  const clippingInfo = async () => (await viewState()).clipping

  await waitUntil(async () => (await geoState()).loaded === true, 'UI 几何会话加载完成')

  /* ───────── ② 命令与状态栏初始态 ───────── */
  for (const id of ['cad3d.view.section', 'cad3d.view.zebra', 'cad3d.view.display']) {
    expect((await ribbon(id).count()) === 1, `显示分析命令存在：${id}`)
  }
  await page.locator('.bio-shell-ribbon-tab[data-tab="view"]').first().click()
  const initialView = await viewState()
  expect(initialView.section.enabled === false, '初始剖切关闭', JSON.stringify(initialView.section))
  expect(initialView.zebra.enabled === false, '初始斑马线关闭', JSON.stringify(initialView.zebra))
  expect(initialView.display.mode === 'shaded', '初始显示模式 = 着色', initialView.display.mode)
  const initialStatus = await statusText()
  expect(/剖切：关/.test(initialStatus), '状态栏显示「剖切：关」', initialStatus.slice(0, 260))
  expect(/斑马线：关/.test(initialStatus), '状态栏显示「斑马线：关」', initialStatus.slice(0, 260))
  expect(/显示：着色/.test(initialStatus), '状态栏显示「显示：着色」', initialStatus.slice(0, 260))
  const initialClipping = await clippingInfo()
  expect(
    initialClipping?.localClippingEnabled === true,
    'renderer.localClippingEnabled = true',
    JSON.stringify(initialClipping),
  )
  expect(initialClipping?.planeCount === 0, '初始无裁剪平面', JSON.stringify(initialClipping))
  expect(
    (await ribbon('cad3d.view.display').innerText()).includes('显示：着色'),
    '显示模式按钮文字 = 当前模式（着色）',
    await ribbon('cad3d.view.display').innerText(),
  )

  /* ───────── ③ 造立方体网格并拟合 ───────── */
  const created = await postJson('/api/geo/objects', cubeMesh())
  expect(
    created.status === 200 && typeof created.json?.id === 'string',
    'API 创建立方体三角网格',
    `${created.status} ${created.text.slice(0, 120)}`,
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 1, 'UI 同步 1 个网格对象')
  await clickCommand('cad3d.view.fit')
  await wait(400)
  const baseline = await measureCubePixels()
  note(
    `基准立方体像素：${baseline.painted}，bbox=(${baseline.minX},${baseline.minY})-(${baseline.maxX},${baseline.maxY})，质心=(${baseline.cx?.toFixed(1)}, ${baseline.cy?.toFixed(1)})`,
  )
  expect(baseline.painted > 2000, '立方体在画布上占有足够像素（基准）', String(baseline.painted))
  await screenshot('p188-01-cube.png')
  expect(existsSync('/tmp/p188-01-cube.png'), '截图 /tmp/p188-01-cube.png 已生成')

  /* ───────── ④ 剖切：启用 + offset 0.5 ───────── */
  await openSectionDialog()
  expect(true, '剖切命令打开 data-geo-dialog="view-section"')
  expect(
    (await page.locator('[data-geo-dialog="view-section"] [data-geo-param="enabled"]').count()) === 1,
    '对话框有启用 checkbox',
  )
  expect(
    (await page.locator('[data-geo-dialog="view-section"] [data-geo-param="offset"]').count()) === 1,
    '对话框有 offset 输入',
  )
  expect(
    (await page.locator('[data-geo-dialog="view-section"] [data-geo-param="flip"]').count()) === 1,
    '对话框有 flip checkbox',
  )
  await checkDialog('enabled', true)
  await fillDialog('offset', '0.5')
  await submitDialog()
  await waitUntil(async () => (await viewState()).section.enabled === true, '剖切状态已启用')
  const sectionOn = await viewState()
  expect(approx(sectionOn.section.offset, 0.5), '剖切 offset = 0.5 m', String(sectionOn.section.offset))
  expect(approx(sectionOn.section.normal[2], 1), '剖切法向 = World XY +Z', JSON.stringify(sectionOn.section.normal))
  expect(sectionOn.section.text === '剖切：开（0.50 m）', '剖切状态文案', sectionOn.section.text)
  const sectionStatus = await statusText()
  expect(/剖切：开（0\.50 m）/.test(sectionStatus), '状态栏「剖切：开（0.50 m）」', sectionStatus.slice(0, 260))
  const sectionOverlay = await sectionInfo()
  expect(sectionOverlay?.enabled === true, '覆盖层 sectionInfo.enabled = true', JSON.stringify(sectionOverlay))
  expect(sectionOverlay?.clippedMaterialCount >= 1, '覆盖层材质已挂 clippingPlanes', JSON.stringify(sectionOverlay))
  expect(sectionOverlay?.helperVisible === true, '剖切面半透明示意已绘制', JSON.stringify(sectionOverlay))
  await wait(300)
  const sectionHalf = await measureCubePixels()
  note(
    `offset 0.5 后像素：${sectionHalf.painted}，minY=${sectionHalf.minY}（基准 ${baseline.minY}）`,
  )
  expect(
    sectionHalf.painted < baseline.painted * 0.85,
    '剖切一半后立方体像素显著减少',
    `${sectionHalf.painted} vs ${baseline.painted}`,
  )
  expect(
    sectionHalf.cy !== null && baseline.cy !== null && sectionHalf.cy < baseline.cy - 8,
    '剖切后亮像素质心上移（下半被裁掉）',
    `cy ${sectionHalf.cy?.toFixed(1)} vs ${baseline.cy?.toFixed(1)}`,
  )
  expect(
    sectionHalf.maxY !== null && baseline.maxY !== null && sectionHalf.maxY < baseline.maxY - 5,
    '剖切后亮像素包围盒下沿上移（下半被裁掉）',
    `maxY ${sectionHalf.maxY} vs ${baseline.maxY}`,
  )
  await screenshot('p188-02-section.png')

  /* ───────── ⑤ 剖切：offset 改变裁切位置 ───────── */
  await openSectionDialog()
  await fillDialog('offset', '1.2')
  await submitDialog()
  await waitUntil(async () => approx((await viewState()).section.offset, 1.2), '剖切 offset 改为 1.2')
  await wait(300)
  const sectionNarrow = await measureCubePixels()
  note(`offset 1.2 后像素：${sectionNarrow.painted}（0.5 时 ${sectionHalf.painted}）`)
  expect(
    sectionNarrow.painted < sectionHalf.painted * 0.75,
    'offset 改变裁切位置（1.2 比 0.5 裁得更多）',
    `${sectionNarrow.painted} vs ${sectionHalf.painted}`,
  )
  await screenshot('p188-03-section-offset.png')

  /* ───────── ⑥ 剖切：flip 反转保留侧 ───────── */
  await openSectionDialog()
  await fillDialog('offset', '0.5')
  await checkDialog('flip', true)
  await submitDialog()
  await waitUntil(async () => (await viewState()).section.flipped === true, '剖切 flip 已生效')
  await wait(300)
  const sectionFlipped = await measureCubePixels()
  note(
    `flip 后像素：${sectionFlipped.painted}，质心 y=${sectionFlipped.cy?.toFixed(1)}（不翻转 ${sectionHalf.cy?.toFixed(1)}）`,
  )
  expect(
    sectionFlipped.painted > 0 && !sectionFlipped.buffer.equals(sectionHalf.buffer),
    'flip 后画面与不翻转不同（保留侧反转）',
    `painted ${sectionFlipped.painted}`,
  )
  expect(
    sectionFlipped.cy !== null && sectionHalf.cy !== null && sectionFlipped.cy > sectionHalf.cy + 5,
    'flip 后亮像素质心下移（改为保留下半）',
    `cy ${sectionFlipped.cy?.toFixed(1)} vs ${sectionHalf.cy?.toFixed(1)}`,
  )
  await screenshot('p188-04-section-flip.png')

  /* ───────── ⑦ 锁定对象仍裁切 + 新对象继承 clipping ───────── */

  const lockedLayerId = (await geoState()).document.layers[0].id
  const lockedResult = await postJson('/api/geo/layers/update', {
    id: lockedLayerId,
    patch: { locked: true },
  })
  expect(lockedResult.status === 200, 'API 锁定网格所在图层', String(lockedResult.status))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.layers()))[0].locked === true,
    'UI 图层已锁定',
  )
  await wait(250)
  const lockedSection = await sectionInfo()
  expect(
    lockedSection?.enabled === true && lockedSection?.clippedMaterialCount === 1,
    '锁定对象仍挂裁切平面（锁定不豁免剖切）',
    JSON.stringify(lockedSection),
  )
  await postJson('/api/geo/layers/update', { id: lockedLayerId, patch: { locked: false } })
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.layers()))[0].locked === false,
    'UI 图层已解锁',
  )

  // 剖切开启时新建对象：材质创建时就应带上 clippingPlanes。
  const inheritedSectionMesh = await postJson('/api/geo/objects', cubeMesh(4))
  expect(
    inheritedSectionMesh.status === 200 && typeof inheritedSectionMesh.json?.id === 'string',
    '剖切开启时再建一个网格',
    String(inheritedSectionMesh.status),
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 2, 'UI 同步剖切期间新建的网格')
  const sectionWithNew = await sectionInfo()
  expect(
    sectionWithNew?.clippedMaterialCount === 2,
    '新对象自动继承 clipping（裁剪材质 1 → 2）',
    JSON.stringify(sectionWithNew),
  )
  await postJson('/api/geo/delete', { id: inheritedSectionMesh.json.id, force: true })
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 1, '删除剖切继承验证用的临时网格')

  /* ───────── ⑧ 关闭剖切：清除 clipping、画面还原 ───────── */
  await openSectionDialog()
  await checkDialog('enabled', false)
  await submitDialog()
  await waitUntil(async () => (await viewState()).section.enabled === false, '剖切已关闭')
  const offOverlay = await sectionInfo()
  expect(offOverlay?.enabled === false && offOverlay?.planeCount === 0, '关闭后裁剪平面清空', JSON.stringify(offOverlay))
  const offClipping = await clippingInfo()
  expect(offClipping?.planeCount === 0 && offClipping?.materialCount === 0, '关闭后视口材质无 clipping', JSON.stringify(offClipping))
  expect(
    (await statusText()).includes('剖切：关'),
    '状态栏回到「剖切：关」',
    (await statusText()).slice(0, 260),
  )
  await wait(300)
  const sectionOff = await measureCubePixels()
  expect(
    sectionOff.buffer.equals(baseline.buffer),
    '关闭剖切后画面像素级还原基准',
    `painted ${sectionOff.painted} vs ${baseline.painted}`,
  )
  await screenshot('p188-05-section-off.png')

  /* ───────── ⑨ 追加曲面/点线（斑马线与显示模式的作用对象） ───────── */
  const pointIds = []
  for (const point of [
    [-4, 0, 0],
    [-2.5, 0, 0],
    [-2, 2, 0],
    [-1, 2, 0],
    [-2, 3, 0],
  ]) {
    const createdPoint = await postJson('/api/geo/objects', { kind: 'point', point })
    if (createdPoint.status === 200 && typeof createdPoint.json?.id === 'string') {
      pointIds.push(createdPoint.json.id)
    }
  }
  expect(pointIds.length === 5, 'API 造 5 个点', JSON.stringify(pointIds))
  const lineCreated = await postJson('/api/geo/objects', {
    kind: 'line',
    start: pointIds[0],
    end: pointIds[1],
  })
  expect(lineCreated.status === 200, 'API 造 1 条直线', String(lineCreated.status))
  const surfaceCreated = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    origin: pointIds[2],
    u: pointIds[3],
    v: pointIds[4],
  })
  expect(surfaceCreated.status === 200, 'API 造 1 个平面曲面', `${surfaceCreated.status}`)
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 8, 'UI 同步网格+曲面+点线（8 对象）')
  await clickCommand('cad3d.view.fit')
  await wait(400)
  const beforeZebra = await measureCubePixels()
  note(`斑马线前像素：${beforeZebra.painted}`)
  expect(beforeZebra.painted > 1000, '追加对象后画面仍有实体像素', String(beforeZebra.painted))

  /* ───────── ⑩ 斑马线：开 → 画面变、只作用面材质 → 关 → 还原 ───────── */
  await clickCommand('cad3d.view.zebra')
  await waitUntil(async () => (await viewState()).zebra.enabled === true, '斑马线已开启')
  expect(
    (await statusText()).includes('斑马线：开'),
    '状态栏「斑马线：开」',
    (await statusText()).slice(0, 260),
  )
  expect(
    (await ribbon('cad3d.view.zebra').getAttribute('aria-pressed')) === 'true',
    '斑马线命令按钮勾选态 = true',
    String(await ribbon('cad3d.view.zebra').getAttribute('aria-pressed')),
  )
  const zebra = await zebraInfo()
  expect(zebra?.enabled === true, 'zebraInfo.enabled = true', JSON.stringify(zebra))
  expect(zebra?.faceMaterialCount >= 2, '面材质数量 ≥ 2（网格 + 曲面）', JSON.stringify(zebra))
  expect(
    zebra?.zebraMaterialCount === zebra?.faceMaterialCount,
    '所有面材质都挂上斑马线条纹',
    JSON.stringify(zebra),
  )
  expect(zebra?.pointMaterialCount >= 5 && zebra?.lineMaterialCount >= 2, '点/线材质存在但不计为面', JSON.stringify(zebra))
  await wait(300)
  const zebraOn = await measureCubePixels()
  expect(!zebraOn.buffer.equals(beforeZebra.buffer), '斑马线开启后画面变化', `painted ${zebraOn.painted}`)
  await screenshot('p188-06-zebra.png')

  await clickCommand('cad3d.view.zebra')
  await waitUntil(async () => (await viewState()).zebra.enabled === false, '斑马线已关闭')
  expect((await statusText()).includes('斑马线：关'), '状态栏回到「斑马线：关」', (await statusText()).slice(0, 260))
  expect(
    (await ribbon('cad3d.view.zebra').getAttribute('aria-pressed')) === 'false',
    '斑马线命令按钮勾选态 = false',
    String(await ribbon('cad3d.view.zebra').getAttribute('aria-pressed')),
  )
  await wait(300)
  const zebraOff = await measureCubePixels()
  expect(zebraOff.buffer.equals(beforeZebra.buffer), '关闭斑马线后像素级还原', `painted ${zebraOff.painted}`)

  /* ───────── ⑪ 显示模式：着色 → 线框 → 半透明 → 着色 ───────── */
  await clickCommand('cad3d.view.display')
  await waitUntil(async () => (await viewState()).display.mode === 'wireframe', '显示模式 → 线框')
  expect(
    (await statusText()).includes('显示：线框'),
    '状态栏「显示：线框」',
    (await statusText()).slice(0, 260),
  )
  const wireframe = await displayInfo()
  expect(wireframe?.wireframeCount === wireframe?.faceMaterialCount && wireframe?.faceMaterialCount >= 2, '线框模式下所有面材质 wireframe=true', JSON.stringify(wireframe))
  await wait(300)
  const wireframeCanvas = await measureCubePixels()
  expect(!wireframeCanvas.buffer.equals(beforeZebra.buffer), '线框模式画面变化', `painted ${wireframeCanvas.painted}`)
  expect(
    wireframeCanvas.painted < beforeZebra.painted * 0.7,
    '线框模式实体像素明显减少（只画边）',
    `${wireframeCanvas.painted} vs ${beforeZebra.painted}`,
  )
  await screenshot('p188-07-wireframe.png')

  await clickCommand('cad3d.view.display')
  await waitUntil(async () => (await viewState()).display.mode === 'ghost', '显示模式 → 半透明')
  expect(
    (await statusText()).includes('显示：半透明'),
    '状态栏「显示：半透明」',
    (await statusText()).slice(0, 260),
  )
  const ghost = await displayInfo()
  expect(
    ghost?.ghostedCount === ghost?.faceMaterialCount && ghost?.faceMaterialCount >= 2,
    '半透明模式下所有面材质 opacity=0.25',
    JSON.stringify(ghost),
  )
  await wait(300)
  const ghostCanvas = await measureCubePixels()
  expect(!ghostCanvas.buffer.equals(wireframeCanvas.buffer), '半透明模式画面变化', `painted ${ghostCanvas.painted}`)
  expect(
    ghostCanvas.painted < beforeZebra.painted * 0.5,
    '半透明模式实体像素明显变暗',
    `${ghostCanvas.painted} vs ${beforeZebra.painted}`,
  )
  await screenshot('p188-08-ghost.png')

  /* 新对象继承当前显示模式：半透明态下再建一个网格 → 新面材质也 ghost。 */
  const inherited = await postJson('/api/geo/objects', cubeMesh(3))
  expect(inherited.status === 200, '半透明模式下再建一个网格', String(inherited.status))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await objects()).length === 9, 'UI 同步第 2 个网格')
  const ghostAfterNew = await displayInfo()
  expect(
    ghostAfterNew.faceMaterialCount === ghost.faceMaterialCount + 1,
    '新网格新增 1 个面材质',
    `${ghostAfterNew.faceMaterialCount} vs ${ghost.faceMaterialCount}`,
  )
  expect(
    ghostAfterNew.ghostedCount === ghostAfterNew.faceMaterialCount,
    '新对象继承当前半透明模式（ghostedCount = faceMaterialCount）',
    JSON.stringify(ghostAfterNew),
  )
  await screenshot('p188-09-ghost-inherit.png')

  await clickCommand('cad3d.view.display')
  await waitUntil(async () => (await viewState()).display.mode === 'shaded', '显示模式 → 着色')
  expect((await statusText()).includes('显示：着色'), '状态栏回到「显示：着色」', (await statusText()).slice(0, 260))
  const shaded = await displayInfo()
  expect(
    shaded?.wireframeCount === 0 && shaded?.ghostedCount === 0,
    '着色模式还原 wireframe/透明度',
    JSON.stringify(shaded),
  )
  expect(
    (await ribbon('cad3d.view.display').innerText()).includes('显示：着色'),
    '显示模式按钮文字回到「显示：着色」',
    await ribbon('cad3d.view.display').innerText(),
  )
  await screenshot('p188-10-shaded.png')

  /* ───────── ⑫ 收尾 ───────── */
  const finalObjects = await objects()
  expect(finalObjects.length === 9, '收尾文档 9 个对象（2 网格 + 1 曲面 + 5 点 + 1 线）', String(finalObjects.length))
  const finalStatus = await statusText()
  expect(
    /剖切：关/.test(finalStatus) && /斑马线：关/.test(finalStatus) && /显示：着色/.test(finalStatus),
    '收尾状态栏三项均为默认态',
    finalStatus.slice(0, 300),
  )
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404|400)/i.test(text) &&
      !/status of (503|409|404|400)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(
    unexpectedConsole.length === 0,
    '控制台无非预期 error（允许启动时内核端点的预期 503）',
    JSON.stringify(unexpectedConsole.slice(0, 3)),
  )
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
  '# P188 真机验收（M7 剖切平面 / 斑马线 / 显示模式）',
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
writeFileSync(resolve(HERE, 'p188-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p188-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
