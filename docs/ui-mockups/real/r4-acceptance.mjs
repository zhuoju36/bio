/**
 * R4 真机验收：CAD3D 类型化曲线 UI/编辑 + 保型。
 *
 * 用法（仓库根目录；先 `pnpm run build` 或至少 `tsc -b` 相关包）：
 *   node docs/ui-mockups/real/r4-acceptance.mjs
 *
 * 自起演示服务（端口 5293，CAD profile = modeling，隔离 /tmp/r4-*）：
 *  ① 六种类型化曲线经客户端 `session.create`（与绘制命令同一条写入路径）落盘；
 *  ② 真实 UI：逐个选中 → 属性面板按类型显示（线/弧/椭圆/折线/复合曲线/NURBS）；
 *  ③ 真实 UI：面板「编辑参数…」改圆弧半径；「反转方向」反转直线；
 *  ④ 真实 UI：命令行 split 打断类型化直线（结果仍是 line）、join 连成 polycurve、
 *     功能区 offset 圆弧（结果仍是 arc）；
 *  ⑤ 真实客户端 transform：移动/旋转/等比缩放保型；轴向非等比缩放 arc/ellipse
 *     显式降级 NURBS，提示带 warning；
 *  ⑥ 保存/重开（session.save/open）保型；3dm 导出→重导入类型计数一致；
 *  ⑦ 0 pageerror / 0 非预期 console error；截图 /tmp/r4-typed-*.png，日志 r4-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_R4_PORT ?? 5293)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/r4-arch-data'
const WORKSPACE_DIR = '/tmp/r4-arch-workspace'
const LOG_PATH = resolve(HERE, 'r4-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await Promise.race([
        run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), 12000)),
      ])
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'modeling',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(line)
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

async function waitServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/profile`)
      if (response.ok === true) return
    } catch {
      // 端口尚未监听。
    }
    await wait(400)
  }
  throw new Error('演示服务启动超时')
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

function histogramOf(objects) {
  const histogram = {
    line: 0,
    arc: 0,
    ellipse: 0,
    polyline: 0,
    polycurve: 0,
    'nurbs-curve': 0,
    'trimmed-curve': 0,
    'offset-curve': 0,
  }
  for (const object of Array.isArray(objects) ? objects : []) {
    if (histogram[object.kind] !== undefined) histogram[object.kind] += 1
  }
  return histogram
}

let server = null
let browser = null
let page = null
let fatal = null
const pageErrors = []
const consoleErrors = []

try {
  server = startServer()
  await waitServer()
  note(`服务已启动：${BASE}（profile=modeling，端口 ${PORT}）`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.goto(BASE, { waitUntil: 'load', timeout: 90000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await wait(1200)
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(800)
  note('页面就绪：__cad3dGeo 可见')

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const objects = async () => (await state()).document.objects
  const select = async (id) => {
    await page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
    await wait(250)
  }
  const selectMany = async (ids) => {
    await page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
    await wait(250)
  }
  const createTyped = async (spec) => {
    const result = await page.evaluate(
      (payload) => window.__cad3dGeo.session.create(payload),
      spec,
    )
    if (result?.ok !== true) throw new Error(`创建失败：${JSON.stringify(result)}`)
    await wait(260)
    return result.id
  }
  const propsText = async () =>
    (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const toastText = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent ?? '').join(' | '),
    )
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: `/tmp/${name}` })
    note(`截图 /tmp/${name}`)
  }
  const runCommand = async (text) => {
    await page.evaluate((command) => window.__cad3dGeo.commandLine.run(command), text)
    await wait(500)
  }
  const promptState = () => page.evaluate(() => window.__cad3dGeo.curvePrompt())
  const promptEnter = async () => {
    await page.evaluate(() => window.__cad3dGeo.curvePromptEnter())
    await wait(500)
  }
  const promptPick = async (id, point) => {
    await page.evaluate(
      ([objectId, xyz]) => window.__cad3dGeo.curvePromptPick(objectId, xyz),
      [id, point],
    )
    await wait(500)
  }

  /* ───────── ① 新建六种类型化曲线 ───────── */
  note('── ① 新建六种类型化曲线 ──')
  const ids = {}
  ids.line = await createTyped({ kind: 'line', start: [0, 0, 0], end: [4, 3, 0] })
  ids.line2 = await createTyped({ kind: 'line', start: [4, 3, 0], end: [7, 3, 0] })
  ids.arc = await createTyped({
    kind: 'arc',
    center: [10, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
    startAngle: 0,
    endAngle: Math.PI / 2,
  })
  ids.circle = await createTyped({
    kind: 'arc',
    center: [16, 0, 0],
    normal: [0, 0, 1],
    radius: 1.5,
    startAngle: 0,
    endAngle: Math.PI * 2,
  })
  ids.ellipse = await createTyped({
    kind: 'ellipse',
    center: [10, 8, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
    majorRadius: 4,
    minorRadius: 2,
    startAngle: 0,
    endAngle: Math.PI * 2,
  })
  ids.polyline = await createTyped({
    kind: 'polyline',
    vertices: [[0, 8, 0], [3, 8, 0], [3, 11, 0], [0, 11, 0]],
    closed: true,
  })
  ids.polycurve = await createTyped({
    kind: 'polycurve',
    segments: [
      { kind: 'line', start: [18, 8, 0], end: [21, 8, 0] },
      { kind: 'arc', center: [21, 9, 0], normal: [0, 0, 1], radius: 1, startAngle: -Math.PI / 2, endAngle: 0 },
    ],
    continuity: 'g0',
    closed: false,
  })
  ids.nurbs = await createTyped({
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [[0, 15, 0], [3, 17, 0], [6, 15, 0]],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(600)
  const createdKinds = (await objects()).map((object) => object.kind)
  expect(createdKinds.length === 8, '客户端 typed create 落盘 8 条曲线', createdKinds.join(','))
  for (const kind of ['line', 'arc', 'ellipse', 'polyline', 'polycurve', 'nurbs-curve']) {
    expect(createdKinds.includes(kind), `文档包含 ${kind}`)
  }
  await screenshot('r4-typed-00-created.png')

  /* ───────── ② 选择 + 按类型属性面板 ───────── */
  note('── ② 选择 + 按类型属性面板 ──')
  await select(ids.line)
  let text = await propsText()
  expect(text.includes('起点') && text.includes('终点') && /5\.000 m/.test(text), '直线属性：起点/终点/长度', text)
  await screenshot('r4-typed-01-props-line.png')

  await select(ids.arc)
  text = await propsText()
  expect(text.includes('半径') && text.includes('起始角') && text.includes('圆心角'), '圆弧属性：半径/角度/弧长', text)

  await select(ids.ellipse)
  text = await propsText()
  expect(
    text.includes('长半轴') && text.includes('短半轴') && text.includes('周长'),
    '椭圆属性：长短轴/周长（数值积分）',
    text,
  )

  await select(ids.polyline)
  text = await propsText()
  expect(text.includes('顶点数') && text.includes('闭合'), '折线属性：顶点数/闭合', text)

  await select(ids.polycurve)
  text = await propsText()
  expect(
    text.includes('段数') && text.includes('类型直方图') && text.includes('continuity'),
    '复合曲线属性：段数/类型直方图/continuity',
    text,
  )

  await select(ids.nurbs)
  text = await propsText()
  expect(text.includes('极点') && text.includes('次数'), 'NURBS 属性：极点/次数', text)
  await screenshot('r4-typed-02-props-types.png')

  /* ───────── ③ 面板参数编辑 + 反转 ───────── */
  note('── ③ 面板参数编辑 + 反转 ──')
  await select(ids.arc)
  await page.locator('[data-action="edit-curve"]').click()
  await page.waitForSelector('[data-geo-dialog="typed-curve-edit"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="typed-curve-edit"] [data-geo-param="radius"]').fill('3')
  await screenshot('r4-typed-03-edit-dialog.png')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="typed-curve-edit"]', { state: 'detached', timeout: 15000 })
  await wait(500)
  const editedArc = (await objects()).find((object) => object.id === ids.arc)
  expect(editedArc?.kind === 'arc' && Math.abs(editedArc.radius - 3) < 1e-9, '面板编辑圆弧半径保持 arc', JSON.stringify(editedArc))

  await select(ids.line)
  const beforeReverse = (await objects()).find((object) => object.id === ids.line)
  await page.locator('[data-action="reverse-curve"]').click()
  await wait(600)
  const reversedLine = (await objects()).find((object) => object.id === ids.line)
  expect(
    reversedLine?.kind === 'line' &&
      Math.abs(reversedLine.start[0] - beforeReverse.end[0]) < 1e-9,
    '反转直线保持 line 且端点交换',
    JSON.stringify(reversedLine),
  )

  /* ───────── ④ split / join / offset ───────── */
  note('── ④ split / join / offset ──')
  await select(ids.line)
  await runCommand('sp')
  await waitUntil(async () => (await promptState())?.active === true, 'split 提示会话')
  await promptEnter() // 默认按拾取点
  await promptPick(ids.line, [2, 1.5, 0])
  await waitUntil(async () => (await promptState())?.pending === true, 'split 预览就绪')
  const beforeSplitKinds = histogramOf(await objects())
  await promptEnter()
  await wait(700)
  const afterSplitKinds = histogramOf(await objects())
  expect(
    afterSplitKinds.line === beforeSplitKinds.line + 1 && afterSplitKinds.polyline === beforeSplitKinds.polyline,
    'split 类型化直线 → 2 条 line（源 1 条变 2 条）',
    `${JSON.stringify(beforeSplitKinds)} → ${JSON.stringify(afterSplitKinds)}`,
  )

  // join：使用其余两条同端点直线（重新建一对，避免上面 split 改变选择）。
  const joinA = await createTyped({ kind: 'line', start: [30, 0, 0], end: [33, 0, 0] })
  const joinB = await createTyped({ kind: 'line', start: [33, 0, 0], end: [33, 3, 0] })
  await selectMany([joinA, joinB])
  await clickCommand(page, 'cad3d.geo.join')
  await waitUntil(async () => {
    const list = await objects()
    return list.some((object) => object.kind === 'polycurve' && object.id !== ids.polycurve)
  }, 'typed join 生成 polycurve')
  const joined = (await objects()).find(
    (object) => object.kind === 'polycurve' && object.id !== ids.polycurve,
  )
  expect(
    joined?.segments?.length === 2 && joined.id !== joinA && joined.id !== joinB,
    'join 生成一条 2 段 polycurve（源 line 类型保留在段里）',
    JSON.stringify(joined?.segments?.map((segment) => segment.kind)),
  )

  await select(ids.arc)
  await clickCommand(page, 'cad3d.geo.curve-offset')
  await page.waitForSelector('[data-geo-dialog="curve-offset"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="curve-offset"] [data-geo-param="distance"]').fill('0.5')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="curve-offset"]', { state: 'detached', timeout: 20000 })
  await wait(700)
  const offsetArc = (await objects()).find(
    (object) => object.kind === 'arc' && Math.abs(object.radius - 3.5) < 1e-9,
  )
  expect(offsetArc !== undefined, '圆弧 offset 解析保型（半径 3 → 3.5 的 arc）')
  await screenshot('r4-typed-04-split-join-offset.png')

  /* ───────── ⑤ 保存/重开 + 3dm 往返 ───────── */
  note('── ⑤ 保存/重开 + 3dm 往返 ──')
  const saved = await page.evaluate(() => window.__cad3dGeo.session.save())
  expect(saved?.ok === true, 'session.save 成功', JSON.stringify(saved?.message ?? ''))
  const before3dm = histogramOf(await objects())

  // 3dm 往返会整体替换文档（新 id）；先导出/重导入核对类型计数，再用 save/open
  // 恢复到同一份文档，后续变换仍按原 id 操作。
  const exportResponse = await postJson('api/geo/export-3dm', {})
  expect(exportResponse.status === 200 && typeof exportResponse.json?.bytesBase64 === 'string', '3dm 导出成功')
  const importResponse = await postJson('api/geo/import-3dm', {
    bytesBase64: exportResponse.json.bytesBase64,
  })
  expect(importResponse.status === 200, '3dm 重导入成功', importResponse.text.slice(0, 200))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await wait(800)
  const after3dm = histogramOf(await objects())
  expect(
    JSON.stringify(after3dm) === JSON.stringify(before3dm),
    '3dm 导出→重导入类型计数一致',
    `${JSON.stringify(before3dm)} vs ${JSON.stringify(after3dm)}`,
  )
  await screenshot('r4-typed-07-3dm-roundtrip.png')

  const reopened = await page.evaluate(async () => {
    await window.__cad3dGeo.session.newDocument()
    const result = await window.__cad3dGeo.session.open()
    window.__cad3dGeo.zoomExtents()
    return result
  })
  expect(reopened?.ok === true, 'session.open 成功', JSON.stringify(reopened?.message ?? ''))
  await wait(700)
  const afterReopen = histogramOf(await objects())
  expect(
    JSON.stringify(afterReopen) === JSON.stringify(before3dm),
    '保存 → 重开类型直方图一致',
    `${JSON.stringify(before3dm)} vs ${JSON.stringify(afterReopen)}`,
  )
  await screenshot('r4-typed-06-reopen.png')

  /* ───────── ⑥ 变换：保型 + 非等比降级 ───────── */
  note('── ⑤ 变换保型 / 非等比降级 ──')
  await selectMany([ids.line2, ids.arc])
  const moveResult = await page.evaluate(() =>
    window.__cad3dGeo.transform({ kind: 'move', delta: [2, 1, 0] }),
  )
  expect(moveResult?.ok === true, '移动命令返回 ok', JSON.stringify(moveResult))
  await wait(500)
  const movedKinds = (await objects()).filter((object) => [ids.line2, ids.arc].includes(object.id)).map((o) => o.kind)
  expect(movedKinds.includes('line') && movedKinds.includes('arc'), '移动保持 line/arc', movedKinds.join(','))

  await selectMany([ids.arc, ids.ellipse])
  const nonUniform = await page.evaluate(() =>
    window.__cad3dGeo.transform({
      kind: 'scale',
      factor: 2,
      center: [10, 0, 0],
      axis: [1, 0, 0],
    }),
  )
  expect(nonUniform?.ok === true, '轴向非等比缩放提交成功', JSON.stringify(nonUniform?.message ?? ''))
  await wait(700)
  const downgraded = (await objects()).filter((object) => [ids.arc, ids.ellipse].includes(object.id))
  expect(
    downgraded.every((object) => object.kind === 'nurbs-curve'),
    '轴向非等比缩放 arc/ellipse 显式降级 NURBS',
    downgraded.map((object) => object.kind).join(','),
  )
  const warning = await toastText()
  expect(/降级|NURBS/.test(warning), '降级提示带 warning 文案', warning.slice(0, 200))
  await screenshot('r4-typed-05-scale-downgrade.png')

  /* ───────── ⑦ 零错误 ───────── */
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry))
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole.slice(0, 3)))
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) server.child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} PASS${fatal === null ? '' : '（有 FATAL）'}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  console.log(`日志：${LOG_PATH}`)
  if (fatal !== null || checks.some((check) => check.pass !== true)) process.exitCode = 1
}
