/**
 * P172C 真机冒烟：放样/扫掠/四边补面创建 UI（分段拾取）+ 内核网格/面积/面板类型。
 *
 * 服务：端口 5243，隔离 DATA_DIR；BIO_PROFILE=arch-scheme。
 * 截图：/tmp/p172b-01-loft.png ~ /tmp/p172b-03-patch.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P172B_PORT ?? 5243)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p172b-arch-data'
const WORKSPACE_DIR = '/tmp/p172b-arch-workspace'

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
  const lines = chunk.split('\n')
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

  const createPoint = async (label, point) => {
    const created = await postJson('/api/geo/objects', { kind: 'point', point })
    expect(
      created.status === 200 && created.json?.ok === true,
      `API 创建点 ${label} (${point.join(',')})`,
      created.text.slice(0, 100),
    )
    return created.json.id
  }

  // 放样：两个 4×2 矩形截面（z=0 / z=2），坐标与尺寸和内核测试一致。
  const loftA = []
  const loftB = []
  for (const point of [
    [-4, 0, 0],
    [0, 0, 0],
    [0, 2, 0],
    [-4, 2, 0],
  ]) {
    loftA.push(await createPoint('loft-A', point))
  }
  for (const point of [
    [-4, 0, 2],
    [0, 0, 2],
    [0, 2, 2],
    [-4, 2, 2],
  ]) {
    loftB.push(await createPoint('loft-B', point))
  }
  // 扫掠：2×2 截面沿 L 形折线（内核面积 44）。
  const sweepProfile = []
  for (const point of [
    [2, -1, 0],
    [4, -1, 0],
    [4, 1, 0],
    [2, 1, 0],
  ]) {
    sweepProfile.push(await createPoint('sweep-profile', point))
  }
  const sweepPath = []
  for (const point of [
    [3, 0, 0],
    [3, 0, 3],
    [5, 0, 3],
  ]) {
    sweepPath.push(await createPoint('sweep-path', point))
  }
  // 四边补面：4×2 矩形，四个角各两个点（文档要求跨边界不复用点 id）。
  const patchCorners = [
    [-4, -4, 0],
    [0, -4, 0],
    [0, -2, 0],
    [-4, -2, 0],
  ]
  const patchPoints = []
  for (const corner of patchCorners) {
    patchPoints.push(await createPoint('patch-corner', corner))
  }
  for (const corner of patchCorners) {
    patchPoints.push(await createPoint('patch-corner', corner))
  }

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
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
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const surfaceStates = () => page.evaluate(() => window.__cad3dGeo.surfaceState())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const toasts = async () =>
    (await page.locator('.bio-toast').allInnerTexts().catch(() => [])).join(' | ')
  const propsText = async () =>
    (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const hintText = async () =>
    (await page.locator('.bio-cad3d-geo-hint').innerText().catch(() => '')).trim()
  const focusCanvas = () =>
    page.locator('canvas.bio-cad3d-canvas').focus()

  const pick = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.click(point.x, point.y)
    await wait(150)
  }
  const doublePick = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.dblclick(point.x, point.y)
    await wait(500)
  }
  const pressEnter = async () => {
    await focusCanvas()
    await page.keyboard.press('Enter')
    await wait(200)
  }
  const objectOfKind = async (kind) => (await docObjects()).find((object) => object.kind === kind)
  const stateOf = async (id) => (await surfaceStates()).find((record) => record.objectId === id)

  // 文档同步到 UI
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await docObjects()).length === 23, 'UI 同步 23 个点')
  // 视图命令在「视图」页签：把所有点框进视口，再回建模页签。
  await page.locator('.bio-shell-ribbon-tab[data-tab="view"]').first().click()
  await clickCommand('cad3d.view.fit')
  await wait(400)
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
  await wait(200)

  // 命令存在且启用（23 个点满足全部门槛）
  for (const id of [
    'cad3d.geo.loft-surface',
    'cad3d.geo.sweep-surface',
    'cad3d.geo.patch-surface',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
    expect(
      (await page.locator(`[data-command="${id}"]`).getAttribute('aria-disabled')) !== 'true',
      `命令已启用：${id}`,
    )
  }

  /* ───────── ⓪ Esc 取消整条命令 ───────── */
  await clickCommand('cad3d.geo.loft-surface')
  await wait(250)
  await pick(loftA[0])
  expect(/已选 1 个点/.test(await hintText()), '取消前已进入拾取并有进度', await hintText())
  await focusCanvas()
  await page.keyboard.press('Escape')
  await wait(300)
  expect((await hintText()) === '', 'Esc 取消整条命令：提示清空', await hintText())
  expect((await objectOfKind('loft-surface')) === undefined, 'Esc 取消后不创建对象')

  /* ───────── ① 放样（两段） ───────── */
  await clickCommand('cad3d.geo.loft-surface')
  await wait(250)
  expect(/放样面/.test(await hintText()), '放样进入第 1 段拾取（视口窄条）', await hintText())
  expect(/第 1\/2 段/.test(await hintText()), '提示「第 1/2 段」', await hintText())
  for (const id of loftA) await pick(id)
  await pressEnter()
  expect(/第 2\/2 段/.test(await hintText()), '段间提示「第 2/2 段」', await hintText())
  for (const id of loftB) await pick(id)
  await pressEnter()
  await waitUntil(async () => (await objectOfKind('loft-surface')) !== undefined, '创建放样面对象')
  const loft = await objectOfKind('loft-surface')
  expect(loft.id === 'sf-1', '放样面 id = sf-1', String(loft.id))
  expect(
    JSON.stringify(loft.sections) === JSON.stringify([loftA, loftB]),
    '放样 sections = 两次拾取的点序列',
    JSON.stringify(loft.sections),
  )
  expect((await geoState()).selectedId === 'sf-1', '成功后自动选中新曲面', String((await geoState()).selectedId))
  await waitUntil(async () => {
    const state = await stateOf('sf-1')
    return state?.surfaceId !== null && state?.area !== null && state?.hasMesh === true
  }, '放样内核网格/面积就绪', 90000)
  const loftState = await stateOf('sf-1')
  expect(typeof loftState?.surfaceId === 'string' && loftState.surfaceId !== '', '放样 surfaceId 就绪', JSON.stringify(loftState))
  expect(Math.abs((loftState?.area ?? 0) - 24) < 1e-6, '放样内核面积 = 24', String(loftState?.area))
  expect(loftState?.error === null && loftState?.loading === false, '放样内核无错误', JSON.stringify(loftState))
  await page.locator('[data-geo-id="sf-1"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'sf-1', '选中 sf-1')
  const loftProps = await propsText()
  expect(/放样面/.test(loftProps), '面板类型「放样面」', loftProps)
  expect(/面积\s*\|\s*24\.000 m²/.test(loftProps), '面板面积 24.000 m²', loftProps)
  await page.screenshot({ path: resolve(HERE, 'p172b-01-loft.png') })
  note('截图 p172b-01-loft.png')

  /* ───────── ② 扫掠（轮廓 + 路径） ───────── */
  await clickCommand('cad3d.geo.sweep-surface')
  await wait(250)
  expect(/扫掠面/.test(await hintText()), '扫掠进入第 1 段拾取', await hintText())
  for (const id of sweepProfile) await pick(id)
  await pressEnter()
  expect(/第 2\/2 段/.test(await hintText()), '扫掠段间提示「第 2/2 段」', await hintText())
  // 最后一点用双击结束第 2 段（双击的第二次点击落在同一末点，静默忽略后结束）。
  for (const id of sweepPath.slice(0, -1)) await pick(id)
  await doublePick(sweepPath[sweepPath.length - 1])
  expect(!/重复|失败/.test(await toasts()), '双击结束扫掠路径段无重复点错误', await toasts())
  await waitUntil(async () => (await objectOfKind('sweep-surface')) !== undefined, '创建扫掠面对象')
  const sweep = await objectOfKind('sweep-surface')
  expect(sweep.id === 'sf-2', '扫掠面 id = sf-2', String(sweep.id))
  expect(
    JSON.stringify(sweep.profile) === JSON.stringify(sweepProfile) &&
      JSON.stringify(sweep.path) === JSON.stringify(sweepPath),
    '扫掠 profile/path 与两次拾取一致',
    JSON.stringify({ profile: sweep.profile, path: sweep.path }),
  )
  await waitUntil(async () => {
    const state = await stateOf('sf-2')
    return state?.surfaceId !== null && state?.hasMesh === true
  }, '扫掠内核网格就绪', 90000)
  const sweepState = await stateOf('sf-2')
  expect(Math.abs((sweepState?.area ?? 0) - 40) < 1e-6, '扫掠内核面积 = 40', String(sweepState?.area))
  expect(sweepState?.error === null, '扫掠内核无错误', JSON.stringify(sweepState))
  await page.locator('[data-geo-id="sf-2"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'sf-2', '选中 sf-2')
  expect(/扫掠面/.test(await propsText()), '面板类型「扫掠面」', await propsText())
  await page.screenshot({ path: resolve(HERE, 'p172b-02-sweep.png') })
  note('截图 p172b-02-sweep.png')

  /* ───────── ③ 四边补面（四段） ───────── */
  await clickCommand('cad3d.geo.patch-surface')
  await wait(250)
  expect(/四边补面/.test(await hintText()), '四边补面进入第 1 段拾取', await hintText())
  // 角点各有两个重合点：第二次点击同一角点时由控制器换成另一个未用点。
  const p = patchPoints
  const segments = [
    [p[0], p[1]],
    [p[1], p[2]],
    [p[2], p[3]],
    [p[3], p[0]],
  ]
  for (let index = 0; index < segments.length; index += 1) {
    for (const id of segments[index]) await pick(id)
    await pressEnter()
    if (index < segments.length - 1) {
      expect(
        new RegExp(`第 ${index + 2}\\/4 段`).test(await hintText()),
        `段间提示「第 ${index + 2}/4 段」`,
        await hintText(),
      )
    }
  }
  try {
    await waitUntil(async () => (await objectOfKind('patch-surface')) !== undefined, '创建四边补面对象')
  } catch (waitError) {
    note(`DEBUG hint=${JSON.stringify(await hintText())}`)
    note(`DEBUG toasts=${JSON.stringify(await toasts())}`)
    note(`DEBUG objects=${JSON.stringify((await docObjects()).map((o) => [o.id, o.kind]))}`)
    note(`DEBUG console=${JSON.stringify(consoleErrors.slice(-6))}`)
    throw waitError
  }
  const patch = await objectOfKind('patch-surface')
  expect(patch.id === 'sf-3', '补面 id = sf-3', String(patch.id))
  const expectedBoundaries = [
    [p[0], p[1]],
    [p[5], p[2]],
    [p[6], p[3]],
    [p[7], p[4]],
  ]
  expect(
    JSON.stringify(patch.boundaries) === JSON.stringify(expectedBoundaries),
    '四条边界使用同坐标的另一个点、互不复用 id',
    JSON.stringify(patch.boundaries),
  )
  await waitUntil(async () => {
    const state = await stateOf('sf-3')
    return state?.surfaceId !== null && state?.hasMesh === true
  }, '补面内核网格就绪', 90000)
  const patchState = await stateOf('sf-3')
  expect(Math.abs((patchState?.area ?? 0) - 8) < 1e-6, '补面内核面积 = 8', String(patchState?.area))
  expect(patchState?.error === null, '补面无内核错误', JSON.stringify(patchState))
  await page.locator('[data-geo-id="sf-3"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'sf-3', '选中 sf-3')
  const patchProps = await propsText()
  expect(/补面/.test(patchProps), '面板类型「补面」', patchProps)
  expect(/轮廓点数\s*\|\s*8 个/.test(patchProps), '面板轮廓点数 8 个', patchProps)
  await page.screenshot({ path: resolve(HERE, 'p172b-03-patch.png') })
  note('截图 p172b-03-patch.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404)/i.test(text) &&
      !/status of (503|409|404)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(
    unexpectedConsole.length === 0,
    '控制台无非预期 error',
    JSON.stringify(unexpectedConsole.slice(0, 3)),
  )
  expect(!/失败|错误|重复|不能/.test(await toasts()), 'toast 无错误/重复提示', await toasts())
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  try {
    note(`FAIL-DEBUG hint=${JSON.stringify(await hintText().catch(() => ''))}`)
    note(`FAIL-DEBUG toasts=${JSON.stringify(await toasts().catch(() => ''))}`)
    note(`FAIL-DEBUG objects=${JSON.stringify((await docObjects()).map((o) => [o.id, o.kind]))}`)
    note(`FAIL-DEBUG console=${JSON.stringify(consoleErrors.slice(-5))}`)
  } catch (debugError) {
    note(`FAIL-DEBUG 读取失败：${String(debugError)}`)
  }
  try {
    if (page !== null) await page.screenshot({ path: '/tmp/p172c-fail.png' })
  } catch {
    // 页面可能已关闭。
  }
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
  '# P172B 真机验收（放样/扫掠/四边补面 UI）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
]
writeFileSync(resolve(HERE, 'p172b-verify-log.txt'), summary.join('\n'))
console.log(`\nP172B ${passed}/${checks.length} PASS；FAIL ${failed}`)
process.exit(failed === 0 ? 0 : 1)
