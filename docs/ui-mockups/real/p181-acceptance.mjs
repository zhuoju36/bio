/**
 * P181 真机冒烟：B-rep 编辑 UI（M4；圆角/倒角/抽壳/偏移/加厚/截面 + 结果渲染）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p181-acceptance.mjs
 *
 * 自起演示服务（端口 5249，隔离 /tmp/p181-arch-data*，BIO_PROFILE=arch-scheme）：
 *  ① UI 建 1 m 立方体实体，视口单击选中；
 *  ② 圆角 0.1 → volume 0.975587、26 面、valid；面板/brepState 同步；
 *  ③ 倒角 0.1 → volume 0.945333、26 面；结果与源并存（源不替换）；
 *  ④ Alt+点击拾取 1 个面 → 抽壳 0.05（开口 faceIds）→ 11 面；清面后封闭空腔 → 12 面；
 *  ⑤ 偏移 0.1 → volume 1.6984；加厚对实体给出内核明确 422 原文（不伪造结果）；
 *  ⑥ API 建第二个实体 → 选中两个 → 截面 → 纯边结果 12 条交线、valid；
 *  ⑦ 切换显示源/结果、清空结果；控制台 0 非预期 error。
 *
 * 截图写 /tmp/p181-*.png；日志写 docs/ui-mockups/real/p181-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P181_PORT ?? 5249)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p181-arch-data'
const WORKSPACE_DIR = '/tmp/p181-arch-workspace'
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
  while (Date.now() - started < 180000) {
    try {
      const state = await getJson('/api/geo/state')
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) {
        ready = true
        break
      }
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  expect(ready, '演示服务与三维内核就绪', String(ready))

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const bodies = () =>
    page.evaluate(() =>
      window.__cad3dGeo
        .solidState()
        .bodies.map((body) => ({
          bodyId: body.bodyId,
          faceCount: body.faceCount,
          triangleCount: body.triangleCount,
        })),
    )
  const selection = () =>
    page.evaluate(() => {
      const state = window.__cad3dGeo.solidState()
      return {
        selectedBodyId: state.selectedBodyId,
        selectedBodyIds: state.selectedBodyIds,
        selectedFaceIds: state.selectedFaceIds,
      }
    })
  const brep = () => page.evaluate(() => window.__cad3dGeo.brepState())
  const lastBrep = async () => {
    const state = await brep()
    return state.results.at(-1) ?? null
  }
  const brepObjectCount = () => page.evaluate(() => window.__cad3dGeo.brepObjectCount())
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const brepPanel = async () =>
    page
      .locator('[data-role="brep-results"]')
      .innerText()
      .then((text) => text.replace(/\n/g, ' | '))
      .catch(() => '')
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const projectBody = (id) => page.evaluate((bodyId) => window.__cad3dGeo.projectBody(bodyId), id)
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page
        .locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`)
        .fill(String(value))
    }
  }
  const submitDialog = async (dialog, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const closeDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="cancel"]').click()
    await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, { state: 'detached', timeout: 30000 })
  }
  const dialogError = () =>
    page.evaluate(() => document.querySelector('.bio-dialog-error')?.textContent ?? '')
  const approx = (actual, expected, tolerance = 1e-4) =>
    typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

  /* ───────── ⓪ 命令注册 ───────── */
  for (const id of [
    'cad3d.brep.fillet',
    'cad3d.brep.chamfer',
    'cad3d.brep.shell',
    'cad3d.brep.offset',
    'cad3d.brep.thicken',
    'cad3d.brep.section',
    'cad3d.brep.toggle',
    'cad3d.brep.clear',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }

  /* ───────── ① UI 建 1m 立方体并单击选中 ───────── */
  await page.waitForFunction(
    () => {
      const button = document.querySelector('[data-command="cad3d.create.box"]')
      return button !== null && button.getAttribute('aria-disabled') !== 'true'
    },
    null,
    { timeout: 180000 },
  )
  await clickCommand('cad3d.create.box')
  await waitUntil(async () => (await bodies()).length === 1, 'UI 创建 1 个实体')
  const bodyId = (await bodies())[0].bodyId
  expect(bodyId === 'body-1', '第一个实体 id 为 body-1', String(bodyId))
  await wait(400)
  const bodyPoint = await projectBody(bodyId)
  expect(bodyPoint !== null, '实体投影到页面坐标', JSON.stringify(bodyPoint))
  await page.mouse.click(bodyPoint.x, bodyPoint.y)
  await waitUntil(async () => (await selection()).selectedBodyId === bodyId, '视口单击选中实体')
  expect((await selection()).selectedBodyIds.length === 1, '单选只选中 1 个实体')
  expect((await selection()).selectedFaceIds.length === 0, '单击实体不产生面选择（全部面口径）')
  await screenshot('p181-01-body-selected.png')

  /* ───────── ② 圆角 0.1 ───────── */
  await clickCommand('cad3d.brep.fillet')
  await page.waitForSelector('[data-geo-dialog="brep-fillet"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="brep-fillet"] [data-geo-param="radius"]').count()) === 1,
    '圆角对话框有 radius 参数',
  )
  await fillDialog('brep-fillet', { radius: 0.1 })
  await submitDialog('brep-fillet')
  await waitUntil(async () => (await brep()).results.length === 1, '圆角结果写入会话')
  const fillet = await lastBrep()
  expect(fillet.kind === 'fillet', '最近结果 kind=fillet', fillet.kind)
  expect(approx(fillet.volume, 0.975587), '圆角体积 0.975587', String(fillet.volume))
  expect(fillet.faceCount === 26, '圆角 26 面', String(fillet.faceCount))
  expect(fillet.valid === true, '圆角结果 valid', String(fillet.valid))
  expect(fillet.sourceBodyId === bodyId, '圆角源实体保留并记录', String(fillet.sourceBodyId))
  await waitUntil(async () => (await brepObjectCount()) >= 1, '圆角结果绘制成 overlay')
  expect((await brepObjectCount()) === 1, '视口有 1 个 B-rep overlay', String(await brepObjectCount()))
  const filletPanel = await brepPanel()
  expect(/圆角/.test(filletPanel), '面板显示结果类型「圆角」', filletPanel)
  expect(/0\.976 m³/.test(filletPanel), '面板显示体积 0.976 m³', filletPanel)
  expect(/26 面/.test(filletPanel), '面板显示 26 面', filletPanel)
  expect(/有效/.test(filletPanel) && /是/.test(filletPanel), '面板显示 valid=是', filletPanel)
  expect(/圆角 brep-1/.test(await toasts()), '成功 notify 带 kind/brepId', (await toasts()).slice(-160))
  expect(/体积 0\.976 m³/.test(await toasts()), '成功 notify 带 volume', (await toasts()).slice(-160))
  expect(/26 面/.test(await toasts()), '成功 notify 带 faceCount', (await toasts()).slice(-160))
  expect(/有效/.test(await toasts()), '成功 notify 带 valid', (await toasts()).slice(-160))
  const solidAfterFillet = await bodies()
  expect(solidAfterFillet.length === 1, '结果不替换源 body（仍是 1 个体）')
  expect((await brep()).displayMode === 'result', '成功后默认显示「结果」')
  await screenshot('p181-02-fillet.png')

  /* ───────── ③ 倒角 0.1 ───────── */
  await clickCommand('cad3d.brep.chamfer')
  await page.waitForSelector('[data-geo-dialog="brep-chamfer"]', { timeout: 30000 })
  await fillDialog('brep-chamfer', { distance: 0.1 })
  await submitDialog('brep-chamfer')
  await waitUntil(async () => (await brep()).results.length === 2, '倒角结果写入会话')
  const chamfer = await lastBrep()
  expect(chamfer.kind === 'chamfer', '最近结果 kind=chamfer', chamfer.kind)
  expect(approx(chamfer.volume, 0.945333), '倒角体积 0.945333', String(chamfer.volume))
  expect(chamfer.faceCount === 26, '倒角 26 面', String(chamfer.faceCount))
  expect(chamfer.valid === true, '倒角结果 valid', String(chamfer.valid))
  expect((await bodies()).length === 1, '倒角后源实体仍保留')
  await screenshot('p181-03-chamfer.png')

  /* ───────── ④ 抽壳：拾取面 / 封闭空腔 ───────── */
  const shellPoint = await projectBody(bodyId)
  await page.keyboard.down('Alt')
  await page.mouse.click(shellPoint.x, shellPoint.y)
  await page.keyboard.up('Alt')
  await waitUntil(async () => (await selection()).selectedFaceIds.length === 1, 'Alt+点击拾取 1 个面')
  const pickedFaceId = (await selection()).selectedFaceIds[0]
  expect(Number.isInteger(pickedFaceId), '拾取到 B-Rep 面号（faceOfTriangle 映射）', String(pickedFaceId))
  await clickCommand('cad3d.brep.shell')
  await page.waitForSelector('[data-geo-dialog="brep-shell"]', { timeout: 30000 })
  await fillDialog('brep-shell', { thickness: 0.05 })
  await submitDialog('brep-shell')
  await waitUntil(async () => (await brep()).results.length === 3, '开口抽壳结果写入会话')
  const shellOpen = await lastBrep()
  expect(approx(shellOpen.volume, 0.2305), '开口抽壳体积 0.2305', String(shellOpen.volume))
  expect(shellOpen.faceCount === 11, '开口抽壳 11 面', String(shellOpen.faceCount))
  expect(shellOpen.valid === true, '开口抽壳 valid', String(shellOpen.valid))
  await screenshot('p181-04-shell-open.png')

  // 单击实体清空面选择（整体系抽壳＝封闭空腔口径）。
  await page.mouse.click(shellPoint.x, shellPoint.y)
  await waitUntil(async () => (await selection()).selectedFaceIds.length === 0, '单击实体清空面选择')
  await clickCommand('cad3d.brep.shell')
  await page.waitForSelector('[data-geo-dialog="brep-shell"]', { timeout: 30000 })
  await fillDialog('brep-shell', { thickness: 0.05 })
  await submitDialog('brep-shell')
  await waitUntil(async () => (await brep()).results.length === 4, '封闭空腔抽壳结果写入会话')
  const shellClosed = await lastBrep()
  expect(approx(shellClosed.volume, 0.271), '封闭空腔抽壳体积 0.271', String(shellClosed.volume))
  expect(shellClosed.faceCount === 12, '封闭空腔抽壳 12 面', String(shellClosed.faceCount))
  expect(shellClosed.valid === true, '封闭空腔抽壳 valid', String(shellClosed.valid))
  await screenshot('p181-05-shell-closed.png')

  /* ───────── ⑤ 偏移 / 加厚限制 ───────── */
  await clickCommand('cad3d.brep.offset')
  await page.waitForSelector('[data-geo-dialog="brep-offset"]', { timeout: 30000 })
  await fillDialog('brep-offset', { distance: 0.1 })
  await submitDialog('brep-offset')
  await waitUntil(async () => (await brep()).results.length === 5, '偏移结果写入会话')
  const offset = await lastBrep()
  expect(approx(offset.volume, 1.6984365737320355), '偏移体积 1.6984', String(offset.volume))
  expect(offset.faceCount === 26, '偏移 26 面', String(offset.faceCount))
  expect(offset.valid === true, '偏移结果 valid', String(offset.valid))
  await screenshot('p181-06-offset.png')

  await clickCommand('cad3d.brep.thicken')
  await page.waitForSelector('[data-geo-dialog="brep-thicken"]', { timeout: 30000 })
  await fillDialog('brep-thicken', { thickness: 0.1 })
  await submitDialog('brep-thicken', { waitClose: false })
  await waitUntil(async () => /thicken 需要面\/壳体/.test(await dialogError()), '加厚对实体给出内核原文')
  expect(
    /thicken 需要面\/壳体/.test(await dialogError()),
    '加厚失败原文透传（不伪造结果）',
    await dialogError(),
  )
  expect((await brep()).results.length === 5, '加厚失败不产生假结果')
  await screenshot('p181-07-thicken-error.png')
  await closeDialog('brep-thicken')

  /* ───────── ⑥ 截面：两个实体 ───────── */
  const second = await postJson('/api/solid/create', {
    kind: 'box',
    size: [1, 1, 1],
    position: [0.5, 0, 0],
  })
  expect(second.status === 200 && second.json?.ok === true, 'API 创建第二个实体（x 偏移 0.5）', second.text.slice(0, 140))
  await page.evaluate(async () => {
    await window.__cad3dGeo.solidSession.refreshStatus()
    await window.__cad3dGeo.solidSession.syncExistingBodies()
  })
  await waitUntil(async () => (await bodies()).length === 2, 'UI 同步 2 个实体')
  await page.evaluate(() => window.__cad3dGeo.selectBodies(['body-1', 'body-2']))
  await waitUntil(async () => (await selection()).selectedBodyIds.length === 2, '选中两个实体')
  await clickCommand('cad3d.brep.section')
  await page.waitForSelector('[data-geo-dialog="brep-section"]', { timeout: 30000 })
  expect(
    (await page.locator('[data-geo-dialog="brep-section"] [data-geo-param]').count()) === 0,
    '截面对话框无参数（只确认 a/b）',
  )
  await submitDialog('brep-section')
  await waitUntil(async () => (await brep()).results.length === 6, '截面结果写入会话')
  const section = await lastBrep()
  expect(section.kind === 'section', '最近结果 kind=section', section.kind)
  expect(section.volume === null, '截面没有体积（不补 0）', String(section.volume))
  expect(section.faceCount === 0, '截面 0 面（纯边）', String(section.faceCount))
  expect(section.valid === true, '截面 valid', String(section.valid))
  expect(section.edgeCount === 12, '截面 12 条交线', String(section.edgeCount))
  expect((await brepObjectCount()) === 1, '视口只画当前选中的 1 个 B-rep 结果', String(await brepObjectCount()))
  expect(/截面/.test(await brepPanel()), '面板显示最近结果「截面」', await brepPanel())
  await screenshot('p181-08-section.png')

  /* ───────── ⑦ 切换显示 / 清空 ───────── */
  const modeBefore = (await brep()).displayMode
  await clickCommand('cad3d.brep.toggle')
  await waitUntil(async () => (await brep()).displayMode !== modeBefore, '切换显示模式')
  expect((await brep()).displayMode === 'both', '显示模式 result → both', (await brep()).displayMode)
  await clickCommand('cad3d.brep.toggle')
  await waitUntil(async () => (await brep()).displayMode === 'source', '再切换显示模式')
  expect(/显示：源/.test(await brepPanel()), '面板显示模式「源」', await brepPanel())
  await screenshot('p181-09-display-source.png')

  await clickCommand('cad3d.brep.clear')
  await waitUntil(async () => (await brep()).results.length === 0, '清空 B-rep 结果')
  expect((await brepObjectCount()) === 0, '清空后视口 overlay 归零')
  expect((await page.locator('[data-role="brep-results"]').count()) === 0, '清空后面板不再显示结果区')
  expect(/已清空 6 个 B-rep 结果/.test(await toasts()), '清空成功 notify 数量', (await toasts()).slice(-120))
  await screenshot('p181-10-cleared.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(422|503|409|404)/i.test(text) &&
      !/status of (422|503|409|404)/i.test(text),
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
  '# P181 真机冒烟（B-rep 编辑 UI / M4）',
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
writeFileSync(resolve(HERE, 'p181-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p181-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
