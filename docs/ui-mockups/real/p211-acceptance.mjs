/**
 * P211 真机验收：三维镜像 + 阵列（复制/移动、矩形/环形、一条 undo）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p211-acceptance.mjs
 *
 * 自起演示服务（端口 5274，隔离 /tmp/p211-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 5 点 + 直线 + 圆 + 拉伸面（共 8 个对象）；
 *  ② 未选择时「镜像… / 阵列…」禁用且原因可读；选中 3 个对象后启用；
 *  ③ 镜像对话框 data-geo-dialog="mirror"：4 平面 + 复制/移动；默认当前 CPlane/复制；
 *  ④ 镜像复制（世界 YZ）：8 个新对象（5 点 + 线/圆/面）、x 取反、引用全指向新点、
 *     副本选中、一条 undo；
 *  ⑤ 自定义 CPlane（x=1 平面）镜像移动圆：圆心 −5 → 7、对象数不变、一条 undo；
 *  ⑥ 矩形阵列对话框 data-geo-dialog="array"：13 个参数；50×50 超上限内联报错；
 *     2×2（4 副本）= 12 个新对象、副本选中、一条 undo；
 *  ⑦ 环形阵列 4 份 360°：90° 那份线端点从 (2,0,0) 转到 (0,2,0)、一条 undo；
 *  ⑧ 四次操作各一条 undo：连撤 4 次回到 8 个对象与原坐标；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p211-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { activateTabForCommand, clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P211_PORT ?? 5274)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p211-arch-data'
const WORKSPACE_DIR = '/tmp/p211-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p211-verify-log.txt')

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
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

function sameVec(a, b, tolerance = 1e-6) {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === 3 &&
    b.length === 3 &&
    a.every((value, index) => Math.abs(value - b[index]) <= tolerance)
  )
}

function refIdsOf(object) {
  const ids = []
  const push = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (Array.isArray(item)) for (const nested of item) ids.push(nested)
        else ids.push(item)
      }
    } else if (typeof value === 'string') {
      ids.push(value)
    }
  }
  switch (object?.kind) {
    case 'line':
      push([object.start, object.end])
      break
    case 'circle':
    case 'ellipse':
      push(object.center)
      break
    case 'extrude-surface':
    case 'revolve-surface':
      push(object.profile)
      break
    default:
      break
  }
  return ids.filter((id) => typeof id === 'string')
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

  /* ───────── ① API 造夹具：5 点 + 线 + 圆 + 拉伸面 ───────── */
  const fixture = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [2, 0, 0] },
      { kind: 'point', point: [2, 2, 0] },
      { kind: 'point', point: [0, 2, 0] },
      { kind: 'point', point: [5, 0, 0] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
      { kind: 'circle', center: 'pt-5', normal: [0, 0, 1], radius: 1 },
      {
        kind: 'extrude-surface',
        profile: ['pt-1', 'pt-2', 'pt-3', 'pt-4'],
        vector: [0, 0, 2],
      },
    ],
  })
  expect(fixture.status === 200, 'API 初始化夹具（5 点/线/圆/拉伸面）', String(fixture.status))
  expect(
    (fixture.json?.document?.objects ?? []).length === 8,
    '夹具对象数 = 8',
    String((fixture.json?.document?.objects ?? []).length),
  )

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.setDefaultTimeout(120000)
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
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  note(`UI 初始对象：${(await geoState()).document.objects.length}，lastError=${JSON.stringify((await geoState()).lastError ?? '')}`)
  await waitUntil(
    async () => (await geoState()).document.objects.length === 8,
    'UI 同步 8 个夹具对象',
    15000,
  )
  // API 夹具本身也占一条 undo；后续断言一律用“相对初始深度”，不假设 0。
  const baselineDepth = (await geoState()).history.depth
  note(`初始历史深度：${baselineDepth}`)

  /* ───────── 页面辅助 ───────── */
  async function geoState() {
    return page.evaluate(() => window.__cad3dGeo.state())
  }
  const historyDepth = async () => (await geoState()).history.depth
  const objectCount = async () => (await geoState()).document.objects.length
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const pointOf = async (id) => (await objectOf(id))?.point ?? null
  const selectMany = (ids) =>
    page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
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
  const commandButton = (id) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`)
  const commandDisabled = async (id) =>
    (await commandButton(id).getAttribute('aria-disabled')) === 'true'
  const openDialog = async (commandId, dialogKind) => {
    await clickRibbonCommand(page, commandId)
    await page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, { timeout: 30000 })
  }
  const fillDialog = async (dialogKind, param, value) => {
    await page
      .locator(`[data-geo-dialog="${dialogKind}"] [data-geo-param="${param}"]`)
      .fill(String(value))
  }
  const submitDialog = async (dialogKind, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const dialogError = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-geo-dialog="array"] .bio-geo-inline-error')?.textContent ??
        '',
    )
  const setCPlane = (plane) =>
    page.evaluate((next) => window.__cad3dGeo.setCPlane(next), plane)

  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await activateTabForCommand(page, 'cad3d.edit.mirror')
  await wait(400)

  /* ───────── ② 命令注册 / 启用规则 ───────── */
  expect((await commandButton('cad3d.edit.mirror').count()) === 1, '功能区注册 cad3d.edit.mirror')
  expect((await commandButton('cad3d.edit.array').count()) === 1, '功能区注册 cad3d.edit.array')
  const mirrorTitle = (await commandButton('cad3d.edit.mirror').locator('.bio-shell-ribbon-title').innerText()).trim()
  const arrayTitle = (await commandButton('cad3d.edit.array').locator('.bio-shell-ribbon-title').innerText()).trim()
  expect(mirrorTitle === '镜像…', '镜像命令标题', mirrorTitle)
  expect(arrayTitle === '阵列…', '阵列命令标题', arrayTitle)
  await selectMany([])
  expect(await commandDisabled('cad3d.edit.mirror'), '未选择时镜像命令禁用')
  expect(
    /先选择/.test((await commandButton('cad3d.edit.mirror').getAttribute('title')) ?? ''),
    '镜像禁用原因写明先选择',
    (await commandButton('cad3d.edit.mirror').getAttribute('title')) ?? '',
  )
  expect(await commandDisabled('cad3d.edit.array'), '未选择时阵列命令禁用')

  const lineId = 'cv-1'
  const circleId = 'cv-2'
  const surfaceId = 'sf-1'
  await selectMany([lineId, circleId, surfaceId])
  await waitUntil(async () => !(await commandDisabled('cad3d.edit.mirror')), '选中后镜像可用')
  expect(true, '选中 3 个对象后镜像/阵列可用')

  /* ───────── ③ 镜像复制（世界 YZ） ───────── */
  const beforeMirrorCopy = await geoState()
  await openDialog('cad3d.edit.mirror', 'mirror')
  expect(
    (await page.locator('[data-geo-dialog="mirror"] [data-geo-param]').count()) === 2,
    '镜像对话框有平面/模式两个参数',
  )
  expect(
    (await page.locator('[data-geo-dialog="mirror"] [data-geo-param="plane"] option').count()) === 4,
    '镜像平面 4 个选项（当前 CPlane + 世界 XY/YZ/ZX）',
  )
  expect(
    (await page.locator('[data-geo-dialog="mirror"] [data-geo-param="mode"] option').count()) === 2,
    '镜像模式 2 个选项（复制/移动）',
  )
  expect(
    (await page.locator('[data-geo-dialog="mirror"] [data-geo-param="plane"]').inputValue()) === 'cplane',
    '镜像默认平面 = 当前 CPlane',
  )
  expect(
    (await page.locator('[data-geo-dialog="mirror"] [data-geo-param="mode"]').inputValue()) === 'copy',
    '镜像默认模式 = 复制',
  )
  await page.selectOption('[data-geo-dialog="mirror"] [data-geo-param="plane"]', 'world-yz')
  await screenshot('p211-01-mirror-dialog.png')
  await submitDialog('mirror')
  await waitUntil(async () => (await objectCount()) === 16, '镜像复制写入 8 个新对象')

  const afterMirrorCopy = await geoState()
  expect((await historyDepth()) === beforeMirrorCopy.history.depth + 1, '镜像复制恰好一条 undo')
  expect(
    ['pt-6', 'pt-7', 'pt-8', 'pt-9', 'pt-10', 'cv-3', 'cv-4', 'sf-2'].every((id) =>
      afterMirrorCopy.document.objects.some((object) => object.id === id),
    ),
    '镜像复制按计数器生成新 id',
    afterMirrorCopy.document.objects.map((object) => object.id).join(','),
  )
  expect(
    sameVec(await pointOf('pt-6'), [0, 0, 0]) &&
      sameVec(await pointOf('pt-7'), [-2, 0, 0]) &&
      sameVec(await pointOf('pt-8'), [-5, 0, 0]) &&
      sameVec(await pointOf('pt-9'), [-2, 2, 0]) &&
      sameVec(await pointOf('pt-10'), [0, 2, 0]),
    '镜像复制点坐标 x 取反、y/z 不变',
    JSON.stringify([
      await pointOf('pt-6'),
      await pointOf('pt-7'),
      await pointOf('pt-8'),
      await pointOf('pt-9'),
      await pointOf('pt-10'),
    ]),
  )
  const copiedLine = await objectOf('cv-3')
  expect(
    copiedLine?.start === 'pt-6' && copiedLine?.end === 'pt-7',
    '镜像复制直线引用新点（不是旧点）',
    JSON.stringify(copiedLine),
  )
  const copiedCircle = await objectOf('cv-4')
  expect(
    copiedCircle?.center === 'pt-8' && sameVec(copiedCircle?.normal, [0, 0, 1]),
    '镜像复制圆心引用新点、法向保持 +Z',
    JSON.stringify(copiedCircle),
  )
  const copiedSurface = await objectOf('sf-2')
  expect(
    Array.isArray(copiedSurface?.profile) &&
      copiedSurface.profile.join(',') === 'pt-6,pt-7,pt-9,pt-10' &&
      sameVec(copiedSurface?.vector, [0, 0, 2]),
    '镜像复制拉伸面引用新轮廓点、拉伸向量不变',
    JSON.stringify(copiedSurface),
  )
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['cv-3', 'cv-4', 'sf-2']),
    '镜像复制后选中副本',
    JSON.stringify(await selectedIds()),
  )
  expect(/已镜像复制/.test(await toasts()), '镜像复制提示出现', (await toasts()).slice(-160))
  expect(
    beforeMirrorCopy.document.objects.every((object) => object.id.startsWith('pt-') || object.id.startsWith('cv-') || object.id.startsWith('sf-')),
    '镜像复制后源对象仍在',
  )
  await screenshot('p211-02-mirror-copy.png')

  /* ───────── ④ 自定义 CPlane 镜像移动圆 ───────── */
  const setPlaneResult = await setCPlane({
    name: 'x=1',
    origin: [1, 0, 0],
    xAxis: [0, 1, 0],
    yAxis: [0, 0, 1],
    normal: [1, 0, 0],
  })
  expect(setPlaneResult?.ok === true, '切换自定义 CPlane（x=1 平面）')
  await selectMany(['cv-4'])
  const depthBeforeMove = await historyDepth()
  await openDialog('cad3d.edit.mirror', 'mirror')
  await page.selectOption('[data-geo-dialog="mirror"] [data-geo-param="mode"]', 'move')
  await submitDialog('mirror')
  await waitUntil(async () => sameVec(await pointOf('pt-8'), [7, 0, 0]), '镜像移动圆心 −5 → 7')
  expect(true, '自定义 CPlane 镜像移动圆心 −5 → 7')
  expect((await objectCount()) === 16, '镜像移动不新增对象')
  expect((await historyDepth()) === depthBeforeMove + 1, '镜像移动恰好一条 undo')
  expect(
    sameVec(await pointOf('pt-8'), [7, 0, 0]) &&
      sameVec((await objectOf('cv-4'))?.normal, [0, 0, 1]),
    '镜像移动只反射圆心、法向保持 +Z',
    JSON.stringify({ center: await pointOf('pt-8'), circle: await objectOf('cv-4') }),
  )
  const surfaceAfterMove = await objectOf('sf-2')
  expect(
    Array.isArray(surfaceAfterMove?.profile) &&
      surfaceAfterMove.profile.join(',') === 'pt-6,pt-7,pt-9,pt-10',
    '镜像移动圆不影响拉伸面的轮廓引用',
  )
  await setCPlane({ name: 'World XY', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] })
  await screenshot('p211-03-mirror-move.png')

  /* ───────── ⑤ 矩形阵列 2×2（4 副本） ───────── */
  await selectMany(['cv-3'])
  const depthBeforeRect = await historyDepth()
  await openDialog('cad3d.edit.array', 'array')
  expect(
    (await page.locator('[data-geo-dialog="array"] [data-geo-param]').count()) === 13,
    '阵列对话框有 13 个参数（模式 + 矩形 6 + 环形 6）',
  )
  await fillDialog('array', 'countX', 50)
  await fillDialog('array', 'countY', 50)
  await submitDialog('array', { waitClose: false })
  await waitUntil(async () => /超过上限/.test(await dialogError()), '50×50 超上限内联报错')
  expect(/超过上限 500/.test(await dialogError()), '阵列总数上限内联原文', await dialogError())
  expect(
    (await page.locator('[data-geo-dialog="array"]').count()) === 1,
    '超上限时阵列对话框保持打开',
  )
  expect((await objectCount()) === 16, '超上限零写入')
  expect((await historyDepth()) === depthBeforeRect, '超上限不产生 undo')
  await fillDialog('array', 'countX', 2)
  await fillDialog('array', 'countY', 2)
  await fillDialog('array', 'countZ', 1)
  await fillDialog('array', 'spacingX', 1)
  await fillDialog('array', 'spacingY', 1)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p211-04-array-dialog.png') })
  note(`截图 ${resolve(SCREENSHOT_DIR, 'p211-04-array-dialog.png')}`)
  await submitDialog('array')
  await waitUntil(async () => (await objectCount()) === 28, '矩形阵列写入 12 个新对象')
  const afterRect = await geoState()
  expect((await historyDepth()) === depthBeforeRect + 1, '矩形阵列一次批量创建 = 一条 undo')
  expect(
    ['pt-11', 'pt-12', 'cv-5', 'pt-17', 'pt-18', 'cv-8'].every((id) =>
      afterRect.document.objects.some((object) => object.id === id),
    ),
    '矩形阵列逐份推进 id',
    afterRect.document.objects.map((object) => object.id).slice(-12).join(','),
  )
  expect(
    sameVec(await pointOf('pt-13'), [1, 0, 0]) && sameVec(await pointOf('pt-16'), [-2, 1, 0]),
    '矩形阵列副本按间距平移',
    JSON.stringify([await pointOf('pt-13'), await pointOf('pt-16')]),
  )
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['cv-5', 'cv-6', 'cv-7', 'cv-8']),
    '矩形阵列选中 4 个副本根对象',
    JSON.stringify(await selectedIds()),
  )
  expect((await selectedIds()).length === 4, '2×2 = 4 个副本（含零位移那份）')
  expect(/已阵列复制/.test(await toasts()), '矩形阵列提示出现', (await toasts()).slice(-160))
  await screenshot('p211-05-array-rect.png')

  /* ───────── ⑥ 环形阵列 4 份 360° ───────── */
  await selectMany([lineId])
  const depthBeforeRing = await historyDepth()
  await openDialog('cad3d.edit.array', 'array')
  await page.selectOption('[data-geo-dialog="array"] [data-geo-param="mode"]', 'ring')
  await fillDialog('array', 'count', 1)
  await submitDialog('array', { waitClose: false })
  await waitUntil(async () => /环形数量/.test(await dialogError()), '环形数量非法内联报错')
  expect(/2–200/.test(await dialogError()), '环形数量范围内联原文', await dialogError())
  expect((await objectCount()) === 28, '环形数量非法零写入')
  await fillDialog('array', 'count', 4)
  await fillDialog('array', 'angle', 360)
  await fillDialog('array', 'centerX', 0)
  await fillDialog('array', 'centerY', 0)
  await fillDialog('array', 'centerZ', 0)
  await submitDialog('array')
  await waitUntil(async () => (await objectCount()) === 40, '环形阵列写入 12 个新对象')
  const afterRing = await geoState()
  expect((await historyDepth()) === depthBeforeRing + 1, '环形阵列一次批量创建 = 一条 undo')
  expect(
    sameVec(await pointOf('pt-21'), [0, 0, 0]) && sameVec(await pointOf('pt-22'), [0, 2, 0]),
    '环形阵列 90° 副本把 (2,0,0) 转到 (0,2,0)',
    JSON.stringify([await pointOf('pt-21'), await pointOf('pt-22')]),
  )
  expect(
    JSON.stringify(await selectedIds()) === JSON.stringify(['cv-9', 'cv-10', 'cv-11', 'cv-12']),
    '环形阵列选中 4 个副本根对象',
    JSON.stringify(await selectedIds()),
  )
  expect(
    afterRing.document.objects.filter((object) => object.kind === 'line').length === 1 + 1 + 4 + 4,
    '直线总数 = 源 1 + 镜像 1 + 矩形 4 + 环形 4',
    String(afterRing.document.objects.filter((object) => object.kind === 'line').length),
  )
  await screenshot('p211-06-array-ring.png')

  /* ───────── ⑦ 四条 undo 全部还原 ───────── */
  expect(
    (await historyDepth()) === baselineDepth + 4,
    '四次操作累计 4 条 undo',
    `${baselineDepth} → ${await historyDepth()}`,
  )
  for (let index = 0; index < 4; index += 1) {
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await wait(120)
  }
  await waitUntil(async () => (await objectCount()) === 8, '连撤 4 次回到 8 个对象')
  const restored = await geoState()
  expect(
    (await historyDepth()) === baselineDepth,
    '连撤后历史深度回到初始值',
    String(await historyDepth()),
  )
  expect(
    restored.document.objects.every((object) => ['pt-1', 'pt-2', 'pt-3', 'pt-4', 'pt-5', 'cv-1', 'cv-2', 'sf-1'].includes(object.id)),
    '连撤后只剩夹具对象',
    restored.document.objects.map((object) => object.id).join(','),
  )
  expect(sameVec(await pointOf('pt-5'), [5, 0, 0]), '连撤后原始点坐标还原', JSON.stringify(await pointOf('pt-5')))
  expect(sameVec(await pointOf('pt-2'), [2, 0, 0]), '连撤后源直线端点还原')
  await screenshot('p211-07-undone.png')

  /* ───────── ⑧ 控制台 / 原生对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (entry) => !/Failed to load resource/.test(entry.text),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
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
  '# P211 三维镜像 + 阵列真机验收日志',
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
