/**
 * P171 真机验收：三维图层（文档 v2）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p171-acceptance.mjs
 *
 * 自起演示服务（端口 5231，隔离 /tmp/p171-*，BIO_PROFILE=arch-scheme）：
 *
 *  ① 文档 v2：默认图层、currentLayerId、counters.layer、对象 layerId；
 *  ② 图层面板：默认层行/当前徽标/对象数、状态栏「图层：…」、6 条图层命令；
 *  ③ 新建图层（名称+颜色）→ 切换当前层 → 新点归属新层；
 *  ④ 隐藏层：对象不渲染/不可拾取；锁定层：可显示不可选并提示；
 *  ⑤ 选中对象「移到图层…」；删除层走 moveTo 对话框；当前层 409 内联、在用层迁移后删除；
 *  ⑥ 保存/打开 v2；写入 v1 文件后打开自动迁移为 v2 默认层；
 *  ⑦ 控制台 0 非预期 error。
 *
 * 截图 p171-01…05。日志写 p171-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P171_PORT ?? 5231)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p171-arch-data'
const WORKSPACE_DIR = '/tmp/p171-arch-workspace'
const LOG_PATH = resolve(HERE, 'p171-verify-log.txt')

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

  const initial = await getJson('/api/geo/state')
  const initialDoc = initial.json?.document
  expect(initialDoc?.version === 2, '初始文档 version=2', String(initialDoc?.version))
  expect(Array.isArray(initialDoc?.layers) && initialDoc.layers.length === 1, '初始恰好一个图层', String(initialDoc?.layers?.length))
  expect(initialDoc?.layers?.[0]?.id === 'ly-1' && initialDoc.layers[0].name === '默认图层', '默认图层 ly-1/默认图层', JSON.stringify(initialDoc?.layers?.[0]))
  expect(initialDoc?.currentLayerId === 'ly-1', 'currentLayerId=ly-1', String(initialDoc?.currentLayerId))
  expect(initialDoc?.counters?.layer === 1, 'counters.layer=1', String(initialDoc?.counters?.layer))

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
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const layerRows = () => page.evaluate(() => window.__cad3dGeo.layers())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const selectRow = async (id) => {
    await page.locator(`[data-geo-id="${id}"]`).click()
    await waitUntil(async () => (await geoState()).selectedId === id, `选中 ${id}`, 5000)
  }
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const layerRow = (id) => page.locator(`[data-geo-layer-id="${id}"]`)

  // 命令与面板存在
  for (const id of [
    'cad3d.geo.layer-new',
    'cad3d.geo.layer-rename',
    'cad3d.geo.layer-color',
    'cad3d.geo.layer-delete',
    'cad3d.geo.layer-current',
    'cad3d.geo.assign-layer',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `图层命令存在：${id}`)
  }
  expect((await page.locator('[data-geo-layer]').count()) === 1, '图层面板有一行默认层')
  expect((await layerRow('ly-1').innerText()).includes('默认图层'), '默认层行显示名称', await layerRow('ly-1').innerText())
  const statusText = (await page.locator('.bio-status-item').allInnerTexts()).join(' | ')
  expect(/图层：默认图层/.test(statusText), '状态栏显示当前图层', statusText)
  await page.screenshot({ path: resolve(HERE, 'p171-01-default-layer.png') })
  note('截图 p171-01-default-layer.png')

  // 创建点（对话框），归属默认层
  const createPoint = async (x, y, z) => {
    const before = (await docObjects()).length
    await clickCommand('cad3d.geo.point')
    await page.waitForSelector('[data-geo-dialog="point"]', { timeout: 15000 })
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="x"]').fill(String(x))
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="y"]').fill(String(y))
    await page.locator('[data-geo-dialog="point"] [data-geo-axis="z"]').fill(String(z))
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector('[data-geo-dialog="point"]', { state: 'detached', timeout: 15000 })
    await waitUntil(async () => (await docObjects()).length === before + 1, '创建点')
    const objects = await docObjects()
    return objects[objects.length - 1]
  }
  const pt1 = await createPoint(0, 0, 0)
  expect(pt1.layerId === 'ly-1', '新点归属当前默认层', String(pt1.layerId))
  await wait(500)
  expect((await layerRow('ly-1').innerText()).includes('1'), '默认层对象数 1', await layerRow('ly-1').innerText())

  // 新建图层
  await clickCommand('cad3d.geo.layer-new')
  await page.waitForSelector('[data-geo-dialog="layer-new"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="layer-new"] [data-geo-param="name"]').fill('承重墙')
  await page.locator('[data-geo-dialog="layer-new"] [data-geo-param="color"]').fill('#112233')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-new"]', { state: 'detached', timeout: 15000 })
  await waitUntil(async () => (await layerRows()).some((layer) => layer.name === '承重墙'), '新建图层')
  const layer2 = (await layerRows()).find((layer) => layer.name === '承重墙')
  expect(layer2?.id === 'ly-2' && layer2?.color === '#112233', '新图层 ly-2/颜色', JSON.stringify(layer2))

  // 切换当前层
  await layerRow('ly-2').locator('[data-layer-action="current"]').click()
  await waitUntil(async () => (await geoState()).document.currentLayerId === 'ly-2', '切换当前层')
  const statusAfter = (await page.locator('.bio-status-item').allInnerTexts()).join(' | ')
  expect(/图层：承重墙/.test(statusAfter), '状态栏切换为新层', statusAfter)
  const pt2 = await createPoint(1, 0, 0)
  expect(pt2.layerId === 'ly-2', '新点归属当前新层', String(pt2.layerId))

  // 隐藏层：对象不可拾取
  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === false, '隐藏层')
  await page.evaluate(() => window.__cad3dGeo.select(null))
  const hiddenPoint = await project(pt2.id)
  if (hiddenPoint !== null) {
    await page.mouse.click(hiddenPoint.x, hiddenPoint.y)
    await wait(400)
  }
  expect((await geoState()).selectedId === null, '隐藏层对象不可拾取', String((await geoState()).selectedId))
  await page.screenshot({ path: resolve(HERE, 'p171-02-hidden-layer.png') })
  note('截图 p171-02-hidden-layer.png')
  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === true, '恢复显示')

  // 锁定层：可见但不可选
  await layerRow('ly-2').locator('[data-layer-toggle="lock"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.locked === true, '锁定层')
  await page.evaluate(() => window.__cad3dGeo.select(null))
  const point2 = await project(pt2.id)
  await page.mouse.click(point2.x, point2.y)
  await wait(500)
  expect((await geoState()).selectedId === null, '锁定层对象不可选', String((await geoState()).selectedId))
  expect(/锁定/.test(await toasts()), '锁定层拾取给出提示', (await toasts()).slice(0, 160))
  await page.screenshot({ path: resolve(HERE, 'p171-03-locked-layer.png') })
  note('截图 p171-03-locked-layer.png')
  await layerRow('ly-2').locator('[data-layer-toggle="lock"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.locked === false, '解锁层')

  // 移到图层：pt-1 → ly-2
  await selectRow(pt1.id)
  await clickCommand('cad3d.geo.assign-layer')
  await page.waitForSelector('[data-geo-dialog="assign-layer"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="assign-layer"] [data-geo-param="layer"]').selectOption('ly-2')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="assign-layer"]', { state: 'detached', timeout: 15000 })
  await waitUntil(async () => (await docObjects()).find((object) => object.id === pt1.id)?.layerId === 'ly-2', '移到图层')
  expect(true, 'pt-1 移到 ly-2')
  await page.screenshot({ path: resolve(HERE, 'p171-04-assign-layer.png') })
  note('截图 p171-04-assign-layer.png')

  // 删除当前层：先出 moveTo 对话框，提交后 409 内联、不关窗
  await layerRow('ly-2').locator('[data-layer-action="delete"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-delete"]', { timeout: 15000 })
  expect(
    (await page.locator('[data-geo-dialog="layer-delete"] [data-geo-param="moveTo"]').count()) === 1,
    '删除有对象的层弹出 moveTo 对话框',
  )
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await waitUntil(
    async () =>
      (await page.locator('[data-geo-dialog="layer-delete"] .bio-geo-inline-error').isVisible()) === true,
    '当前层 409 内联',
  )
  const deleteCurrentError = await page
    .locator('[data-geo-dialog="layer-delete"] .bio-geo-inline-error')
    .innerText()
  expect(/当前图层/.test(deleteCurrentError), '删除当前层 409 原文', deleteCurrentError.slice(0, 200))
  expect((await layerRows()).some((layer) => layer.id === 'ly-2'), '删除当前层失败后图层仍在')
  await page.screenshot({ path: resolve(HERE, 'p171-05-delete-current.png') })
  note('截图 p171-05-delete-current.png')
  await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-delete"]', { state: 'detached', timeout: 15000 })

  // API 切回 ly-1；删在用层 409
  const switchCurrent = await postJson('/api/geo/layers/current', { id: 'ly-1' })
  expect(switchCurrent.status === 200, 'API 切回当前层 ly-1', String(switchCurrent.status))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await geoState()).document.currentLayerId === 'ly-1', 'UI 当前层 ly-1')
  const inUse = await postJson('/api/geo/layers/delete', { id: 'ly-2' })
  expect(inUse.status === 409 && inUse.json?.error?.code === 'geo-layer-in-use', '删除在用层 409 geo-layer-in-use', JSON.stringify(inUse.json?.error))
  expect(Array.isArray(inUse.json?.error?.objectIds) && inUse.json.error.objectIds.length === 2, '409 列出 2 个对象', JSON.stringify(inUse.json?.error?.objectIds))

  // UI：走 moveTo 对话框，迁移到 ly-1 后删除 ly-2
  await layerRow('ly-2').locator('[data-layer-action="delete"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-delete"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="layer-delete"] [data-geo-param="moveTo"]').selectOption('ly-1')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="layer-delete"]', { state: 'detached', timeout: 15000 })
  await waitUntil(async () => (await layerRows()).every((layer) => layer.id !== 'ly-2'), 'UI moveTo 删除 ly-2')
  expect((await docObjects()).every((object) => object.layerId === 'ly-1'), '对象迁移到 ly-1', JSON.stringify((await docObjects()).map((object) => object.layerId)))
  await page.screenshot({ path: resolve(HERE, 'p171-06-move-delete.png') })
  note('截图 p171-06-move-delete.png')

  // 保存/打开 v2 + v1 迁移
  const saved = await postJson('/api/geo/save')
  expect(saved.status === 200, '保存 v2 = 200', String(saved.status))
  const disk = JSON.parse(readFileSync(resolve(DATA_DIR, 'arch-geo.json'), 'utf8'))
  expect(disk.version === 2 && Array.isArray(disk.layers), '磁盘文件 v2 含 layers', JSON.stringify({ version: disk.version, layers: disk.layers?.length }))
  const v1Document = {
    format: 'bio-arch',
    version: 1,
    units: 'm',
    tolerance: 1e-6,
    objects: [{ kind: 'point', id: 'pt-1', point: [2, 3, 4] }],
    counters: { point: 1, curve: 0, surface: 0 },
  }
  writeFileSync(resolve(DATA_DIR, 'arch-geo.json'), JSON.stringify(v1Document))
  const migrated = await postJson('/api/geo/open')
  expect(migrated.status === 200, '打开 v1 文件 = 200', String(migrated.status))
  const migratedDoc = migrated.json?.document
  expect(migratedDoc?.version === 2, 'v1 打开后迁移为 v2', String(migratedDoc?.version))
  expect(migratedDoc?.layers?.length === 1 && migratedDoc.layers[0].id === 'ly-1', '迁移创建默认层', JSON.stringify(migratedDoc?.layers))
  expect(migratedDoc?.objects?.[0]?.layerId === 'ly-1', 'v1 对象归默认层', String(migratedDoc?.objects?.[0]?.layerId))
  expect(migratedDoc?.currentLayerId === 'ly-1', '迁移后当前层 ly-1')

  // 重新打开 UI 文档（v1 迁移后）
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await geoState()).loaded === true, 'UI 重新加载迁移文档')
  expect((await layerRows()).length === 1, 'UI 显示迁移后的单层')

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
  '# P171 验收日志（三维图层 / 文档 v2）',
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
