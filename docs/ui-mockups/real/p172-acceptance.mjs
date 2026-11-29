/**
 * P172 真机冒烟：三维曲面 UI（拉伸/旋转曲面 + 内核网格 + 选择/属性 + 图层）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node /tmp/p172-acceptance.mjs
 *
 * 自起演示服务（端口 5241，隔离 /tmp/p172-arch-data*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 4 个点 (0,0,0)(4,0,0)(4,2,0)(0,2,0)；
 *  ② UI 点选轮廓 → 拉伸面对话框 dx0 dy0 dz2 → 网格出现、面积 40.000 m²、创建后选中；
 *  ③ 旋转面：点选 3 点轮廓 + 轴/角度 → 内核面积就绪；
 *  ④ 面板行类型/属性（轮廓点数/面积/包围盒/图层）；
 *  ⑤ 隐藏层不画不拾取、锁定层可画不可选并提示；
 *  ⑥ 控制台 0 非预期 error。
 *
 * 截图写 /tmp/p172-01…03.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P172_PORT ?? 5241)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p172-arch-data'
const WORKSPACE_DIR = '/tmp/p172-arch-workspace'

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

async function waitUntil(run, label, timeoutMs = 20000, intervalMs = 100) {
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

async function getJson(path) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function postJson(path, body) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

const serverLines = []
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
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

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const started = Date.now()
  let ready = false
  while (Date.now() - started < 120000) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) {
        ready = true
        break
      }
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  expect(ready, '演示服务已启动且 /api/geo/state 可读', String(ready))

  // ① API 造 4 个点
  for (const [x, y, z] of [
    [0, 0, 0],
    [4, 0, 0],
    [4, 2, 0],
    [0, 2, 0],
  ]) {
    const created = await postJson('/api/geo/objects', { kind: 'point', point: [x, y, z] })
    expect(created.status === 200 && created.json?.ok === true, `API 创建点 (${x},${y},${z})`, created.text.slice(0, 120))
  }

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
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const surfaceStates = () => page.evaluate(() => window.__cad3dGeo.surfaceState())
  const layerRows = () => page.evaluate(() => window.__cad3dGeo.layers())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const selectId = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const clickCommand = (id) => clickRibbonCommand(page, id)
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const propsText = async () => (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const hintText = async () =>
    (await page.locator('.bio-cad3d-geo-hint').innerText().catch(() => '')).trim()

  const pick = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.click(point.x, point.y)
    await wait(140)
  }
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page.locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`).fill(String(value))
    }
  }
  const submitDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, { state: 'detached', timeout: 20000 })
  }

  // 文档同步到 UI
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await docObjects()).length === 4, 'UI 同步 4 个点')
  expect((await docObjects()).map((object) => object.id).join(',') === 'pt-1,pt-2,pt-3,pt-4', '点 id pt-1…pt-4')
  await page.screenshot({ path: resolve(HERE, 'p172-00-points.png') })

  // 命令存在
  for (const id of [
    'cad3d.geo.surface',
    'cad3d.geo.extrude-surface',
    'cad3d.geo.revolve-surface',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }
  expect(
    (await page.locator('[data-command="cad3d.geo.extrude-surface"]').getAttribute('aria-disabled')) !== 'true',
    '4 个点已足够启用「拉伸面…」',
  )

  /* ───────── ② 拉伸面 ───────── */
  await clickCommand('cad3d.geo.extrude-surface')
  await wait(200)
  expect(/拉伸面/.test(await hintText()), '拉伸面进入轮廓拾取模式（视口窄条提示）', await hintText())
  await pick('pt-1')
  await pick('pt-2')
  await pick('pt-3')
  await pick('pt-4')
  expect(/已选 4 个轮廓点/.test(await hintText()), '窄条显示已选 4 个轮廓点', await hintText())
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-geo-dialog="extrude-surface"]', { timeout: 20000 })
  expect(true, 'Enter 结束轮廓拾取并打开拉伸面对话框')
  await fillDialog('extrude-surface', { dx: 0, dy: 0, dz: 2 })
  await submitDialog('extrude-surface')
  await waitUntil(
    async () => (await docObjects()).some((object) => object.kind === 'extrude-surface'),
    '创建拉伸面对象',
  )
  const extrude = (await docObjects()).find((object) => object.kind === 'extrude-surface')
  expect(extrude?.id === 'sf-1', '拉伸面 id = sf-1', String(extrude?.id))
  expect(
    JSON.stringify(extrude?.profile) === JSON.stringify(['pt-1', 'pt-2', 'pt-3', 'pt-4']) &&
      JSON.stringify(extrude?.vector) === JSON.stringify([0, 0, 2]),
    '拉伸面 profile/vector 与对话框一致',
    JSON.stringify(extrude),
  )
  expect((await geoState()).selectedId === 'sf-1', '创建成功后自动选中新曲面', String((await geoState()).selectedId))

  // 内核就绪：surfaceId / area / mesh
  await waitUntil(
    async () => {
      const state = (await surfaceStates()).find((record) => record.objectId === 'sf-1')
      return (
        state?.surfaceId !== null &&
        state?.area !== null &&
        state?.hasMesh === true &&
        state?.loading === false
      )
    },
    '曲面内核 create/tessellate 就绪',
    60000,
  )
  const sf1State = (await surfaceStates()).find((record) => record.objectId === 'sf-1')
  expect(typeof sf1State?.surfaceId === 'string' && sf1State.surfaceId !== '', 'surfaceState 有 surfaceId', JSON.stringify(sf1State))
  expect(Math.abs((sf1State?.area ?? 0) - 40) < 1e-6, '内核面积 = 40', String(sf1State?.area))
  expect(sf1State?.hasMesh === true, 'tessellate 网格就绪', JSON.stringify(sf1State))
  expect(sf1State?.loading === false && sf1State?.error === null, '内核状态 loading=false/error=null', JSON.stringify(sf1State))

  // 面板属性
  await page.locator('[data-geo-id="sf-1"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'sf-1', '选中 sf-1')
  const props = await propsText()
  expect(/拉伸面/.test(props), '属性面板显示类型「拉伸面」', props)
  expect(/轮廓点数\s*\|\s*4 个/.test(props), '属性面板轮廓点数 4 个', props)
  expect(/面积\s*\|\s*40\.000 m²/.test(props), '面板面积 40.000 m²', props)
  expect(/包围盒/.test(props), '面板显示包围盒', props)
  expect(/图层\s*\|\s*默认图层/.test(props), '面板显示图层', props)
  expect(/曲面层/.test(await page.locator('[data-geo-id="sf-1"]').innerText()) === false, '面板行不伪造层名')
  await page.screenshot({ path: resolve(HERE, 'p172-01-extrude-surface.png') })
  note('截图 p172-01-extrude-surface.png')

  // 网格可拾取：点中曲面本体（不是列表行）也能选中 → 证明 mesh 在场景里
  await selectId(null)
  await wait(200)
  await pick('sf-1')
  await waitUntil(async () => (await geoState()).selectedId === 'sf-1', '视口点中曲面 mesh')
  expect(true, '视口 Raycaster 命中拉伸面网格')

  /* ───────── ③ 旋转面 ───────── */
  await clickCommand('cad3d.geo.revolve-surface')
  await wait(200)
  expect(/旋转面/.test(await hintText()), '旋转面进入轮廓拾取模式', await hintText())
  await pick('pt-1')
  await pick('pt-2')
  await pick('pt-3')
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-geo-dialog="revolve-surface"]', { timeout: 20000 })
  await fillDialog('revolve-surface', {
    ox: 0,
    oy: 0,
    oz: 0,
    dx: 0,
    dy: 0,
    dz: 1,
    angle: 180,
  })
  await submitDialog('revolve-surface')
  await waitUntil(
    async () => (await docObjects()).some((object) => object.kind === 'revolve-surface'),
    '创建旋转面对象',
  )
  const revolve = (await docObjects()).find((object) => object.kind === 'revolve-surface')
  expect(revolve?.id === 'sf-2', '旋转面 id = sf-2', String(revolve?.id))
  expect(Math.abs((revolve?.angle ?? 0) - Math.PI) < 1e-9, '角度按度输入、文档存 π 弧度', String(revolve?.angle))
  await waitUntil(
    async () => {
      const state = (await surfaceStates()).find((record) => record.objectId === 'sf-2')
      return state?.surfaceId !== null && state?.hasMesh === true
    },
    '旋转面内核网格就绪',
    60000,
  )
  const sf2State = (await surfaceStates()).find((record) => record.objectId === 'sf-2')
  expect(typeof sf2State?.surfaceId === 'string', '旋转面 surfaceId 就绪', JSON.stringify(sf2State))
  expect(sf2State?.error === null, '旋转面无内核错误', JSON.stringify(sf2State))
  await page.locator('[data-geo-id="sf-2"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'sf-2', '选中 sf-2')
  expect(/旋转面/.test(await propsText()), '面板显示类型「旋转面」', await propsText())
  await page.screenshot({ path: resolve(HERE, 'p172-02-revolve-surface.png') })
  note('截图 p172-02-revolve-surface.png')

  /* ───────── ⑤ 图层隐藏 / 锁定 ───────── */
  const layerCreated = await postJson('/api/geo/layers', { name: '曲面层' })
  expect(layerCreated.status === 200, 'API 新建图层「曲面层」', layerCreated.text.slice(0, 120))
  const assigned = await postJson('/api/geo/layers/assign', { ids: ['sf-1', 'sf-2'], layerId: 'ly-2' })
  expect(assigned.status === 200, 'API 把 sf-1/sf-2 移到 ly-2', assigned.text.slice(0, 120))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await layerRows()).length === 2, 'UI 同步 2 个图层')

  const layerRow = (id) => page.locator(`[data-geo-layer-id="${id}"]`)
  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === false, '隐藏 ly-2')
  await selectId(null)
  const hiddenSurface = await project('sf-1')
  if (hiddenSurface !== null) {
    await page.mouse.click(hiddenSurface.x, hiddenSurface.y)
    await wait(400)
  }
  expect((await geoState()).selectedId === null, '隐藏层曲面不画/不拾取', String((await geoState()).selectedId))
  expect((await selectId('sf-1')) === null, '隐藏层曲面不能被程序选中')
  // 内核状态仍在（只是不画），验证"隐藏不是删除"。
  expect(
    (await surfaceStates()).filter((record) => record.hasMesh === true).length === 2,
    '隐藏层只影响显示，不清内核缓存',
  )
  await page.screenshot({ path: resolve(HERE, 'p172-03-hidden-layer.png') })
  note('截图 p172-03-hidden-layer.png')

  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === true, '恢复 ly-2 可见')
  await layerRow('ly-2').locator('[data-layer-toggle="lock"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.locked === true, '锁定 ly-2')
  await selectId(null)
  const lockedSurface = await project('sf-1')
  await page.mouse.click(lockedSurface.x, lockedSurface.y)
  await wait(500)
  expect((await geoState()).selectedId === null, '锁定层曲面可画不可选', String((await geoState()).selectedId))
  expect(/锁定/.test(await toasts()), '锁定层拾取给出「图层已锁定」提示', (await toasts()).slice(0, 160))
  await page.screenshot({ path: resolve(HERE, 'p172-04-locked-layer.png') })
  note('截图 p172-04-locked-layer.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404)/i.test(text) &&
      !/status of (503|409|404)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error', JSON.stringify(unexpectedConsole.slice(0, 3)))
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
    child.kill('SIGTERM')
    await wait(400)
    if (child.exitCode === null) child.kill('SIGKILL')
  } catch {
    // 服务可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P172 真机冒烟（曲面 UI / M3 内核网格）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...serverLines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p172-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p172-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
