/**
 * P201 真机验收：网格「重网格…」命令 + 对话框 + 内核 /api/mesh/remesh（只改客户端）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p201-acceptance.mjs
 *
 * 自起演示服务（端口 5266，隔离 /tmp/p201-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：单位立方体网格（12 三角、体积 1） + 一个点对象；
 *  ② 命令门槛：未选/选点/多选/锁定都给原因，恰选 1 个网格才启用；
 *  ③ 对话框：data-geo-dialog="mesh-remesh"，四个 data-geo-param；
 *     目标边长默认 = 当前网格平均边长；迭代默认 5；两个开关默认开；
 *  ④ 非法目标 -0.25 内联报错、对话框不关、零 remesh 请求；
 *     填 0.25 提交 → 12 → 240 三角、体积 ~0.998 m³、选中不变；
 *  ⑤ 面板三角/体积刷新；线框视口截图确实变化（视口重建）；
 *  ⑥ 一次 undo 恢复 12 三角与原始 positionsBase64；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图写 /tmp/p201-*.png。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P201_PORT ?? 5266)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p201-arch-data'
const WORKSPACE_DIR = '/tmp/p201-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p201-verify-log.txt')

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

/** 扁平数组 → 小端 base64（与服务端 `GeoMeshDef` 口径一致）。 */
function encodeFloat32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeFloatLE(value, index * 4))
  return buffer.toString('base64')
}
function encodeUint32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeUInt32LE(value, index * 4))
  return buffer.toString('base64')
}
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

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

let browser = null
let page = null
let fatal = null
let server = null

// 12 三角的单位立方体（8 顶点共享、朝外），客户端离散体积 = 1。
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  3, 7, 6, 3, 6, 2,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
]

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

  /* ───────── ① API 造夹具 ───────── */
  const cubePositionsBase64 = encodeFloat32(CUBE_POSITIONS)
  const cubeResponse = await postJson('/api/geo/objects', {
    kind: 'mesh',
    positionsBase64: cubePositionsBase64,
    indicesBase64: encodeUint32(CUBE_INDICES),
  })
  expect(cubeResponse.status === 200, 'API 创建 12 三角立方体网格', String(cubeResponse.status))
  const meshId = cubeResponse.json?.id
  const stateAfterCreate = await requestJson('/api/geo/state')
  const cubeObject = (stateAfterCreate.json?.document?.objects ?? []).find(
    (object) => object.id === meshId,
  )
  expect(cubeObject?.triangleCount === 12, '立方体三角数 12', String(cubeObject?.triangleCount))

  const pointResponse = await postJson('/api/geo/objects', {
    kind: 'point',
    point: [3, 0, 0],
  })
  expect(pointResponse.status === 200, 'API 创建点对象', String(pointResponse.status))
  const pointId = pointResponse.json?.id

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
  const remeshRequests = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/mesh/remesh')) {
      remeshRequests.push({ url: request.url(), body: request.postData() })
    }
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId),
      id,
    )
  const selectId = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectMany = (ids) =>
    page.evaluate((objectIds) => window.__cad3dGeo.selectMany(objectIds), ids)
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const ribbon = page.locator('.bio-shell-ribbon-button[data-command="cad3d.geo.mesh-remesh"]')
  const commandDisabled = async () => (await ribbon.getAttribute('aria-disabled')) === 'true'
  const commandTitle = () => ribbon.getAttribute('title')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const propsText = async () =>
    (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const screenshot = async (name, withHash = false) => {
    await clearToasts()
    const buffer = await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
    return withHash ? sha256(buffer) : null
  }
  const dialogForm = page.locator('form[data-geo-dialog="mesh-remesh"]')
  const submitDialog = async () => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').last().click()
    await wait(240)
  }

  await waitUntil(async () => (await docObjects()).length === 2, 'UI 同步 2 个夹具对象')
  expect(true, '页面加载并同步夹具')

  /* ───────── ③ 命令门槛 ───────── */
  expect((await ribbon.count()) === 1, '功能区存在「重网格…」命令 cad3d.geo.mesh-remesh')
  await selectId(null)
  await waitUntil(commandDisabled, '未选时命令禁用')
  expect(
    /先选中 1 个网格/.test(await commandTitle()),
    '未选：给「先选中 1 个网格」原因',
    await commandTitle(),
  )

  await selectId(pointId)
  await waitUntil(commandDisabled, '选点时命令禁用')
  expect(
    /是点，不是网格/.test(await commandTitle()),
    '非网格：给「是点，不是网格」原因',
    await commandTitle(),
  )

  await selectMany([meshId, pointId])
  await waitUntil(commandDisabled, '多选时命令禁用')
  expect(
    /需要恰好 1 个网格（当前选中 2 个对象）/.test(await commandTitle()),
    '多选：给「需要恰好 1 个网格」原因',
    await commandTitle(),
  )

  // 锁图层会按选择规则把锁定对象清出选择（选中不可编辑对象没有意义），
  // 因此 UI 只能观察到「锁定后掉出选择、命令禁用」；「在锁定图层上，不能编辑」
  // 这条原因由命令层单测直接喂锁定快照断言。
  await selectId(meshId)
  await waitUntil(async () => (await geoState()).selectedId === meshId, '选中立方体')
  const locked = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.updateLayer('ly-1', { locked: true })
    return { ok: result.ok }
  })
  expect(locked.ok === true, '锁定立方体所在图层（客户端会话）')
  await waitUntil(async () => (await geoState()).selectedId === null, '锁定图层后网格掉出选择')
  await waitUntil(commandDisabled, '锁定图层后命令禁用')
  expect(true, '锁定：选中为空、命令禁用')
  const unlocked = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.updateLayer('ly-1', { locked: false })
    return { ok: result.ok }
  })
  expect(unlocked.ok === true, '解除图层锁定')
  await selectId(meshId)
  await waitUntil(async () => (await geoState()).selectedId === meshId, '解锁后重新选中立方体')
  await waitUntil(async () => (await commandDisabled()) === false, '恰选 1 个网格时命令启用')
  expect(
    /重网格|按目标边长重新均匀三角化/.test(await commandTitle()),
    '启用后 title 带命令 hint',
    await commandTitle(),
  )

  // 线框模式让视口三角密度可见，截图差异才能证明视口真的重建了。
  await page.evaluate(() => {
    window.__cad3dGeo.setView('top')
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setDisplayMode('wireframe')
  })
  await wait(500)
  const beforeHash = await screenshot('p201-01-before-remesh.png', true)

  /* ───────── ④ 对话框参数与内联错误 ───────── */
  await clickRibbonCommand(page, 'cad3d.geo.mesh-remesh')
  await dialogForm.waitFor({ state: 'visible', timeout: 20000 })
  expect(true, '「重网格…」打开 data-geo-dialog="mesh-remesh"')
  const targetInput = dialogForm.locator('input[data-geo-param="targetEdgeLength"]')
  const iterationsInput = dialogForm.locator('input[data-geo-param="iterations"]')
  const boundaryBox = dialogForm.locator('input[data-geo-param="preserveBoundary"]')
  const projectBox = dialogForm.locator('input[data-geo-param="projectToSurface"]')
  expect((await targetInput.count()) === 1, '对话框有目标边长 data-geo-param="targetEdgeLength"')
  expect((await iterationsInput.count()) === 1, '对话框有迭代次数 data-geo-param="iterations"')
  expect((await boundaryBox.count()) === 1, '对话框有保持边界 data-geo-param="preserveBoundary"')
  expect(
    (await projectBox.count()) === 1,
    '对话框有投影回曲面 data-geo-param="projectToSurface"',
  )
  const defaultTarget = Number(await targetInput.inputValue())
  expect(
    Number.isFinite(defaultTarget) && defaultTarget > 1.1 && defaultTarget < 1.2,
    '默认目标边长 = 当前网格平均边长（12 三角立方体 ≈1.138 m）',
    String(defaultTarget),
  )
  expect((await iterationsInput.inputValue()) === '5', '迭代次数默认 5', await iterationsInput.inputValue())
  expect((await boundaryBox.isChecked()) === true, '保持边界默认开')
  expect((await projectBox.isChecked()) === true, '投影回曲面默认开')
  await screenshot('p201-02-remesh-dialog.png')

  const requestsBeforeInvalid = remeshRequests.length
  await targetInput.fill('-0.25')
  await submitDialog()
  const inlineError = dialogForm.locator('.bio-geo-inline-error')
  await inlineError.waitFor({ state: 'visible', timeout: 10000 })
  expect(
    /必须大于 0/.test(await inlineError.innerText()),
    '非法目标边长给内联错误',
    await inlineError.innerText(),
  )
  expect((await dialogForm.count()) === 1, '内联错误后对话框不关闭（可改值重试）')
  await wait(300)
  expect(
    remeshRequests.length === requestsBeforeInvalid,
    '非法目标边长零 /api/mesh/remesh 请求',
    String(remeshRequests.length - requestsBeforeInvalid),
  )
  await screenshot('p201-03-invalid-target.png')

  /* ───────── ⑤ 重网格 0.25 m ───────── */
  await targetInput.fill('0.25')
  await submitDialog()
  await waitUntil(async () => (await dialogForm.count()) === 0, '提交成功后对话框关闭')
  expect(true, '合法参数提交后对话框关闭')
  await waitUntil(async () => {
    const object = await objectOf(meshId)
    return Number.isFinite(object?.triangleCount) && object.triangleCount > 100
  }, '文档网格三角数被重网格加密')
  const remeshed = await objectOf(meshId)
  expect(
    remeshed.triangleCount >= 200 && remeshed.triangleCount <= 280,
    '重网格：12 → 约 240 三角',
    String(remeshed?.triangleCount),
  )
  expect(remeshed.triangleCount !== 12, '重网格后三角数确实变化', String(remeshed?.triangleCount))
  expect(
    typeof remeshed.positionsBase64 === 'string' && remeshed.positionsBase64 !== cubePositionsBase64,
    '重网格后文档 positions 被替换',
  )
  expect((await geoState()).selectedId === meshId, '重网格后选中原对象 ms-1', String((await geoState()).selectedId))
  expect(
    remeshRequests.length === requestsBeforeInvalid + 1,
    '合法提交只发一次 /api/mesh/remesh',
    String(remeshRequests.length - requestsBeforeInvalid),
  )
  const requestBody = JSON.parse(remeshRequests.at(-1)?.body ?? '{}')
  expect(
    requestBody.targetEdgeLength === 0.25 && requestBody.iterations === 5,
    '请求体 target 0.25 / iterations 5',
    JSON.stringify(requestBody),
  )
  expect(
    requestBody.preserveBoundary === true && requestBody.projectToSurface === true,
    '请求体两个开关默认 true',
    JSON.stringify(requestBody),
  )

  await waitUntil(async () => /重网格/.test(await toasts()), '重网格 toast')
  const toastText = await toasts()
  expect(/重网格 12 → 240 三角/.test(toastText), 'notify 三角数 12 → 240', toastText.slice(0, 200))
  expect(/目标 0\.25 m/.test(toastText), 'notify 目标 0.25 m', toastText.slice(0, 200))
  expect(/体积 0\.99\d m³/.test(toastText), 'notify 体积 ~0.998 m³', toastText.slice(0, 200))

  await waitUntil(async () => /三角\s*\|\s*240 个/.test(await propsText()), '面板刷新三角数')
  const props = await propsText()
  expect(/三角\s*\|\s*240 个/.test(props), '面板三角数刷新为 240', props.slice(0, 240))
  expect(/体积\s*\|\s*0\.99\d m³/.test(props), '面板体积刷新为 ~0.998 m³', props.slice(0, 240))
  await screenshot('p201-04-after-remesh.png')

  // 视口更新：线框截图的内容哈希必须变化（相机/显示模式都没动）。
  const afterHash = await screenshot('p201-05-viewport-wireframe.png', true)
  expect(afterHash !== beforeHash, '线框视口截图哈希变化（视口按新几何重建）', `${beforeHash.slice(0, 12)} → ${afterHash.slice(0, 12)}`)
  expect((await project(meshId)) !== null, '重网格后对象仍可投影/拾取')

  /* ───────── ⑥ 一条 undo 恢复 12 三角 ───────── */
  await clearToasts()
  const undoResult = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.undo()
    return { ok: result.ok, message: result.message ?? '' }
  })
  expect(undoResult.ok === true, '一次 undo 成功', JSON.stringify(undoResult))
  await waitUntil(async () => {
    const object = await objectOf(meshId)
    return object?.triangleCount === 12
  }, 'undo 后恢复 12 三角')
  const restored = await objectOf(meshId)
  expect(restored.triangleCount === 12, '一次 undo 恢复 12 三角', String(restored?.triangleCount))
  expect(
    restored.positionsBase64 === cubePositionsBase64,
    'undo 恢复原始 positionsBase64',
  )
  await wait(300)
  const restoredProps = await propsText()
  expect(/三角\s*\|\s*12 个/.test(restoredProps), 'undo 后面板三角数恢复 12', restoredProps.slice(0, 240))
  await screenshot('p201-06-undo.png')

  /* ───────── ⑦ 错误面 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  const unexpectedConsole = consoleErrors.filter((entry) => {
    if (/favicon|Download the React DevTools/.test(entry.text)) return false
    if (/status of 503/.test(entry.text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(entry.url)) {
      return false
    }
    return true
  })
  expect(
    unexpectedConsole.length === 0,
    '0 非预期 console error（内核 503 已按环境降级白名单）',
    unexpectedConsole.map((entry) => entry.text).slice(0, 3).join(' | '),
  )
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(400)
    // 演示服务带 worker_threads；个别环境 SIGTERM 后进程还挂着，补一次 SIGKILL
    // 避免验收脚本自己结束在僵尸子进程上。
    if (server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill('SIGKILL')
    }
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.filter((check) => !check.pass)
const summary = [
  '',
  `P201 真机验收：${passed}/${checks.length} 通过`,
  fatal === null ? '无致命异常' : `致命异常：${fatal instanceof Error ? fatal.message : String(fatal)}`,
  ...failed.map((check) => `FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`),
  '',
]
for (const line of summary) note(line)
writeVerificationLog()
// 显式退出：浏览器/子进程的句柄偶尔让事件循环不空，验收结论已落盘就不该再等。
process.exit(failed.length === 0 && fatal === null ? 0 : 1)

function writeVerificationLog() {
  const text = log.join('\n') + '\n'
  try {
    writeFileSync(LOG_PATH, text)
  } catch {
    // 日志写不进去不影响验收结论。
  }
}
