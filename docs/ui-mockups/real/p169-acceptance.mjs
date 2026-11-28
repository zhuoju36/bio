/**
 * P169/M1a 真机验收：建筑方案 profile 的三维几何对象（点/直线/多段线/矩形面）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p169-acceptance.mjs
 *
 * 自起演示服务（端口 5229，隔离 /tmp/p169-*，BIO_PROFILE=arch-scheme），真实 HTTP + Playwright：
 *
 *  ① /api/profile 为 arch-scheme、cad3d+ai；/api/geo/state 空文档；
 *  ② UI 有几何命令组（点/直线/多段线/矩形面/删除/撤销/重做/保存/打开/新建）与右栏对象面板；
 *  ③ 点对话框创建点；非法输入内联报错且零请求；
 *  ④ 拾取两点创建直线（长 5.000 m）；三点创建多段线（长 10.000 m）；
 *     三点创建平行四边形面（面积 6.000 m²）；
 *  ⑤ 视口拾取点/线/面与空白清空；右栏列表与属性同步；
 *  ⑥ 移动点（API）后引用对象跟随；撤销/重做恢复；
 *  ⑦ 删除被引用点 → 409/提示引用者且零写入；独立点可删；
 *  ⑧ 保存 → 新建 → 打开，对象/id/引用/计数器恢复；
 *  ⑨ 控制台 0 非预期 error；/api/struct/state、/api/draft 仍 503。
 *
 * 截图 p169-01…05。日志写 p169-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P169_PORT ?? 5229)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p169-arch-data'
const WORKSPACE_DIR = '/tmp/p169-arch-workspace'
const LOG_PATH = resolve(HERE, 'p169-verify-log.txt')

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
  let json = null
  const text = await response.text()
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
  let json = null
  const text = await response.text()
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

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
  while (Date.now() - started < 90000) {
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

  /* ───────── ① profile / 空文档 ───────── */
  const profile = await getJson('/api/profile')
  expect(profile.status === 200, 'GET /api/profile = 200', String(profile.status))
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme', String(profile.json?.profile?.id))
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true', String(profile.json?.capabilities?.cad3d))
  expect(profile.json?.capabilities?.ai === true, '能力 ai = true', String(profile.json?.capabilities?.ai))
  const plugins = Array.isArray(profile.json?.plugins) ? profile.json.plugins : []
  expect(plugins.includes('bio-plugin-cad3d'), '装配含 bio-plugin-cad3d', JSON.stringify(plugins))

  const initial = await getJson('/api/geo/state')
  const initialDoc = initial.json?.document
  expect(
    initialDoc?.format === 'bio-arch' && initialDoc?.version === 1,
    '几何文档 format/version 正确',
    JSON.stringify({ format: initialDoc?.format, version: initialDoc?.version }),
  )
  expect(Array.isArray(initialDoc?.objects) && initialDoc.objects.length === 0, '初始文档为空')
  expect(initialDoc?.counters?.point === 0, '计数器初始为 0', JSON.stringify(initialDoc?.counters))
  expect(initial.json?.history?.canUndo === false, '初始不可撤销')

  const draft = await getJson('/api/draft')
  expect(draft.status === 503, 'arch-scheme 下 /api/draft = 503', String(draft.status))
  const structState = await getJson('/api/struct/state')
  expect(structState.status === 503, 'arch-scheme 下 /api/struct/state = 503', String(structState.status))

  /* ───────── ② UI 挂载 ───────── */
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
  expect(true, '三维视口 + 几何面板 + 调试钩子已挂载')
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const commandIds = [
    'cad3d.geo.point',
    'cad3d.geo.line',
    'cad3d.geo.polyline',
    'cad3d.geo.surface',
    'cad3d.geo.delete',
    'cad3d.geo.undo',
    'cad3d.geo.redo',
    'cad3d.geo.save',
    'cad3d.geo.open',
    'cad3d.geo.new',
  ]
  const commandCount = await page.locator('[data-command^="cad3d.geo."]').count()
  expect(commandCount >= commandIds.length, '建模页有 10+ 条几何命令', String(commandCount))
  for (const id of commandIds) {
    const button = page.locator(`[data-command="${id}"]`)
    expect((await button.count()) === 1, `命令存在：${id}`, String(await button.count()))
  }
  const deleteDisabled = await page
    .locator('[data-command="cad3d.geo.delete"]')
    .getAttribute('aria-disabled')
  expect(deleteDisabled === 'true', '无选择时「删除」禁用', String(deleteDisabled))
  expect((await page.locator('[data-geo-object]').count()) === 0, '空文档时对象列表为空')
  await page.screenshot({ path: resolve(HERE, 'p169-01-empty.png') })
  note('截图 p169-01-empty.png')

  /* ───────── ③ 点对话框 ───────── */
  const pointDialog = page.locator('[data-geo-dialog="point"]')
  const openPointDialog = async () => {
    await page.locator('[data-command="cad3d.geo.point"]').click()
    await pointDialog.waitFor({ state: 'visible', timeout: 15000 })
  }
  const fillPointDialog = async (x, y, z) => {
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="x"]').fill(String(x))
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="y"]').fill(String(y))
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="z"]').fill(String(z))
  }
  const submitPointDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  }
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectCount = async () => (await docObjects()).length
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const selectId = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const selectRow = async (id) => {
    await page.locator(`[data-geo-id="${id}"]`).click()
    await waitUntil(
      async () => (await geoState()).selectedId === id,
      `选中 ${id}`,
      5000,
    )
  }
  const propsText = async () => (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const createPoint = async (x, y, z) => {
    const before = await objectCount()
    await openPointDialog()
    await fillPointDialog(x, y, z)
    await submitPointDialog()
    await pointDialog.waitFor({ state: 'detached', timeout: 15000 })
    await waitUntil(async () => (await objectCount()) === before + 1, `创建点 (${x},${y},${z})`)
    const objects = await docObjects()
    return objects[objects.length - 1].id
  }

  const pt1 = await createPoint(0, 0, 0)
  expect(pt1 === 'pt-1', '第一个点 id = pt-1', String(pt1))
  const firstPoint = (await docObjects())[0]
  expect(
    JSON.stringify(firstPoint?.point) === JSON.stringify([0, 0, 0]),
    'pt-1 坐标 (0,0,0)',
    JSON.stringify(firstPoint),
  )

  // 非法输入：内联报错、零请求、零写入
  await openPointDialog()
  await page.locator('[data-geo-dialog="point"] [data-geo-axis="x"]').fill('不是数字')
  await submitPointDialog()
  await waitUntil(
    async () => (await page.locator('[data-geo-dialog="point"] .bio-geo-inline-error').isVisible()) === true,
    '非法输入内联报错',
    5000,
  )
  expect((await objectCount()) === 1, '非法输入不创建对象')
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await pointDialog.waitFor({ state: 'detached', timeout: 15000 })

  const pt2 = await createPoint(3, 4, 0)
  const pt3 = await createPoint(0, 2, 0)
  const pt4 = await createPoint(6, 0, 0)
  expect([pt1, pt2, pt3, pt4].join(',') === 'pt-1,pt-2,pt-3,pt-4', '四个点 id 连续', String([pt1, pt2, pt3, pt4]))
  expect((await objectCount()) === 4, '4 个点写入文档', String(await objectCount()))

  /* ───────── ④ 直线 / 多段线 / 面 ───────── */
  const pick = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.click(point.x, point.y)
    await wait(120)
  }

  await clickCommand('cad3d.geo.line')
  await wait(150)
  await pick(pt1)
  await pick(pt2)
  await waitUntil(async () => (await docObjects()).some((object) => object.kind === 'line'), '创建直线')
  let objects = await docObjects()
  const line = objects.find((object) => object.kind === 'line')
  expect(line?.id === 'cv-1', '直线 id = cv-1', String(line?.id))
  expect(line?.start === pt1 && line?.end === pt2, '直线引用 pt-1→pt-2', JSON.stringify(line))
  await selectRow('cv-1')
  expect((await propsText()).includes('5.000 m'), '属性面板直线长度 5.000 m', await propsText())

  await clickCommand('cad3d.geo.polyline')
  await wait(150)
  await pick(pt1)
  await pick(pt2)
  await pick(pt3)
  await page.locator('canvas.bio-cad3d-canvas').focus()
  await page.keyboard.press('Enter')
  await waitUntil(
    async () => (await docObjects()).some((object) => object.kind === 'polyline'),
    '创建多段线',
  )
  objects = await docObjects()
  const polylineObject = objects.find((object) => object.kind === 'polyline')
  expect(polylineObject?.points?.length === 3, '多段线 3 个顶点', JSON.stringify(polylineObject?.points))
  await selectRow(polylineObject.id)
  expect((await propsText()).includes('8.606 m'), '属性面板多段线长度 8.606 m', await propsText())

  await clickCommand('cad3d.geo.surface')
  await wait(150)
  await pick(pt1)
  await pick(pt2)
  await pick(pt3)
  await waitUntil(
    async () => (await docObjects()).some((object) => object.kind === 'planar-surface'),
    '创建平行四边形面',
  )
  objects = await docObjects()
  const surface = objects.find((object) => object.kind === 'planar-surface')
  expect(surface?.id === 'sf-1', '面 id = sf-1', String(surface?.id))
  expect(
    surface?.origin === pt1 && surface?.u === pt2 && surface?.v === pt3,
    '面引用 origin/u/v',
    JSON.stringify(surface),
  )
  await selectRow('sf-1')
  expect((await propsText()).includes('6.000 m²'), '属性面板面积 6.000 m²', await propsText())
  await wait(4800) // 让操作提示 toast 自然消失，截图只留对象与面板
  await page.screenshot({ path: resolve(HERE, 'p169-02-points-lines-surface.png') })
  note('截图 p169-02-points-lines-surface.png')

  /* ───────── ⑤ 视口拾取 ───────── */
  await selectId(null)
  await pick(pt1)
  expect((await geoState()).selectedId === pt1, '视口点拾取选中 pt-1', String((await geoState()).selectedId))
  expect((await propsText()).includes('坐标'), '点属性显示坐标', await propsText())
  await pick('cv-1')
  expect((await geoState()).selectedId === 'cv-1', '视口线拾取选中 cv-1', String((await geoState()).selectedId))
  await pick('sf-1')
  expect((await geoState()).selectedId === 'sf-1', '视口面拾取选中 sf-1', String((await geoState()).selectedId))
  await page.mouse.click(360, 240)
  await wait(400)
  expect((await geoState()).selectedId === null, '点击空白清空选择', String((await geoState()).selectedId))
  await wait(4800)
  await page.screenshot({ path: resolve(HERE, 'p169-03-pick-surface.png') })
  note('截图 p169-03-pick-surface.png')

  /* ───────── ⑥ 移动点 + 撤销/重做 ───────── */
  const moved = await postJson('/api/geo/update', { id: pt2, patch: { point: [3, 0, 0] } })
  expect(moved.status === 200, '移动 pt-2 的 API = 200', String(moved.status))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await docObjects()).find((object) => object.id === pt2)?.point?.[1] === 0,
    'UI 文档同步移动后的点',
  )
  await selectRow('cv-1')
  expect((await propsText()).includes('3.000 m'), '移动后直线长度 3.000 m', await propsText())
  await selectRow(polylineObject.id)
  expect((await propsText()).includes('6.606 m'), '移动后多段线长度 6.606 m', await propsText())
  await selectRow('sf-1')
  expect((await propsText()).includes('6.000 m²'), '移动后面积仍为 6.000 m²', await propsText())

  await clickCommand('cad3d.geo.undo')
  await waitUntil(
    async () => (await docObjects()).find((object) => object.id === pt2)?.point?.[1] === 4,
    '撤销恢复 pt-2',
  )
  await selectRow('cv-1')
  expect((await propsText()).includes('5.000 m'), '撤销后直线恢复 5.000 m', await propsText())
  await clickCommand('cad3d.geo.redo')
  await waitUntil(
    async () => (await docObjects()).find((object) => object.id === pt2)?.point?.[1] === 0,
    '重做再次移动 pt-2',
  )
  await clickCommand('cad3d.geo.undo')
  await waitUntil(
    async () => (await docObjects()).find((object) => object.id === pt2)?.point?.[1] === 4,
    '再次撤销恢复',
  )

  /* ───────── ⑦ 删除保护 ───────── */
  await pick(pt1)
  expect((await geoState()).selectedId === pt1, '删除保护前选中 pt-1', String((await geoState()).selectedId))
  const beforeDelete = await objectCount()
  await clickCommand('cad3d.geo.delete')
  await wait(800)
  const deleteToast = (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  expect((await objectCount()) === beforeDelete, '删除被引用点零写入', String(await objectCount()))
  expect(/引用|referrers/i.test(deleteToast), '删除被引用点提示引用者', deleteToast.slice(0, 200))
  await page.screenshot({ path: resolve(HERE, 'p169-04-delete-guard.png') })
  note('截图 p169-04-delete-guard.png')

  const pt5 = await createPoint(10, 10, 0)
  await selectRow(pt5)
  await clickCommand('cad3d.geo.delete')
  await waitUntil(
    async () => (await docObjects()).every((object) => object.id !== pt5),
    '删除独立点',
  )
  expect(true, '独立点删除成功', pt5)

  /* ───────── ⑧ 保存 / 新建 / 打开 ───────── */
  const beforeSave = await geoState()
  const savedIds = beforeSave.document.objects.map((object) => object.id)
  await clickCommand('cad3d.geo.save')
  await waitUntil(
    async () => (await page.locator('.bio-toast').allInnerTexts()).some((text) => text.includes('已保存')),
    '保存成功提示',
    10000,
  )
  let savedJson = null
  try {
    savedJson = JSON.parse(readFileSync(resolve(DATA_DIR, 'arch-geo.json'), 'utf8'))
  } catch {
    savedJson = null
  }
  expect(savedJson?.format === 'bio-arch', '保存文件为 bio-arch JSON', JSON.stringify(savedJson?.format))
  expect(
    Array.isArray(savedJson?.objects) && savedJson.objects.length === beforeSave.document.objects.length,
    '保存对象数正确',
    String(savedJson?.objects?.length),
  )

  await clickCommand('cad3d.geo.new')
  await waitUntil(async () => (await objectCount()) === 0, '新建后文档为空')
  expect((await geoState()).document.counters.point === 0, '新建后计数器归零')

  await clickCommand('cad3d.geo.open')
  await waitUntil(async () => (await objectCount()) === beforeSave.document.objects.length, '打开恢复对象')
  const reopened = await geoState()
  const reopenedIds = reopened.document.objects.map((object) => object.id)
  expect(JSON.stringify(reopenedIds) === JSON.stringify(savedIds), '打开后 id 稳定', JSON.stringify(reopenedIds))
  expect(
    JSON.stringify(reopened.document.counters) === JSON.stringify(beforeSave.document.counters),
    '打开后计数器恢复',
    JSON.stringify(reopened.document.counters),
  )
  expect(reopened.history.canUndo === false, '打开后历史清空')
  await page.screenshot({ path: resolve(HERE, 'p169-05-reopened.png') })
  note('截图 p169-05-reopened.png')

  /* ───────── ⑨ 控制台 / 预期 503 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) &&
      !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(
    unexpectedConsole.length === 0,
    '控制台无非预期 error（允许启动时 struct 端点的预期 503）',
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
  '# P169 验收日志（三维几何对象层 M1a）',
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
writeFileSync(LOG_PATH, `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${LOG_PATH}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
