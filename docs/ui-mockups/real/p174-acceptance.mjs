/**
 * P174 真机冒烟：曲线编辑 UI（偏移/修剪/分割/求交）+ 批量创建一条 undo。
 *
 * 服务：端口 5245，隔离 DATA_DIR；BIO_PROFILE=arch-scheme。
 * 截图：/tmp/p174-01-offset.png ~ /tmp/p174-03-intersect.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = process.env.BIO_P174_REPO ?? resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P174_PORT ?? 5245)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p174-arch-data'
const WORKSPACE_DIR = '/tmp/p174-arch-workspace'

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
  for (const line of chunk.split('\n')) serverLines.push(`[stderr] ${line}`)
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

  // 文档底稿：两个圆（求交用）、一条弧、一条样条、一个孤立点。
  const circleCenter = await createPoint('圆1圆心', [0, 0, 0])
  const arcStart = await createPoint('弧起点', [-5, 0, 0])
  const arcThrough = await createPoint('弧经过点', [-3, 2, 0])
  const arcEnd = await createPoint('弧终点', [-1, 0, 0])
  const splineA = await createPoint('样条点1', [2, 0, 0])
  const splineB = await createPoint('样条点2', [3, 1, 0])
  const splineC = await createPoint('样条点3', [4, 0, 0])
  await createPoint('独立点', [0, 5, 0])
  const circle2Center = await createPoint('圆2圆心', [1, 0, 0])

  const circle1 = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: circleCenter,
    normal: [0, 0, 1],
    radius: 2,
  })
  expect(circle1.status === 200, 'API 创建圆1（r=2）', circle1.text.slice(0, 100))
  const arc = await postJson('/api/geo/objects', {
    kind: 'arc',
    start: arcStart,
    through: arcThrough,
    end: arcEnd,
  })
  expect(arc.status === 200, 'API 创建三点弧', arc.text.slice(0, 100))
  const spline = await postJson('/api/geo/objects', {
    kind: 'spline',
    fitPoints: [splineA, splineB, splineC],
    closed: false,
  })
  expect(spline.status === 200, 'API 创建样条', spline.text.slice(0, 100))
  const circle2 = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: circle2Center,
    normal: [0, 0, 1],
    radius: 2,
  })
  expect(circle2.status === 200, 'API 创建圆2（r=2，与圆1 相交）', circle2.text.slice(0, 100))
  const ids = {
    circle1: circle1.json.id,
    circle2: circle2.json.id,
    arc: arc.json.id,
    spline: spline.json.id,
  }
  note(`文档 id：${JSON.stringify(ids)}`)

  // HTTP 批量端点：先单独验证一条 undo（成功 + undo 全撤 + redo 恢复）。
  const batchPoints = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [10, 0, 0] },
      { kind: 'point', point: [11, 0, 0] },
    ],
  })
  expect(
    batchPoints.status === 200 &&
      Array.isArray(batchPoints.json?.ids) &&
      batchPoints.json.ids.length === 2,
    'HTTP 批量创建：objects/batch 返回 2 个 id',
    batchPoints.text.slice(0, 120),
  )
  const depthAfterBatch = batchPoints.json?.history?.depth
  const undoBatch = await postJson('/api/geo/undo')
  expect(
    undoBatch.status === 200 &&
      undoBatch.json.document.objects.filter((object) => object.kind === 'point').length === 9,
    'HTTP 批量创建：一次 undo 撤掉整批（回到 9 个点）',
    String(undoBatch.json?.document?.objects?.length),
  )
  const redoBatch = await postJson('/api/geo/redo')
  expect(
    redoBatch.status === 200 && redoBatch.json.history.depth === depthAfterBatch,
    'HTTP 批量创建：redo 恢复整批',
    JSON.stringify(redoBatch.json?.history),
  )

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
  const curveStates = () => page.evaluate(() => window.__cad3dGeo.curveState())
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const toasts = async () =>
    (await page.locator('.bio-toast').allInnerTexts().catch(() => [])).join(' | ')
  const propsText = async () =>
    (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')

  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await docObjects()).length >= 13, 'UI 同步文档')
  // 视图命令在「视图」页签：把全部对象框进视口，再回建模页签。
  await page.locator('.bio-shell-ribbon-tab[data-tab="view"]').first().click()
  await clickCommand('cad3d.view.fit')
  await wait(400)
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
  await wait(200)

  // 命令存在
  for (const id of [
    'cad3d.geo.curve-offset',
    'cad3d.geo.curve-trim',
    'cad3d.geo.curve-split',
    'cad3d.geo.curve-intersect',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }

  /* ───────── ① 偏移圆 ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), ids.circle1)
  await waitUntil(async () => (await geoState()).selectedId === ids.circle1, '选中圆1')
  expect(
    (await page.locator('[data-command="cad3d.geo.curve-offset"]').getAttribute('aria-disabled')) !==
      'true',
    '偏移命令在选中 1 条圆时启用',
  )
  await clickCommand('cad3d.geo.curve-offset')
  await page.waitForSelector('[data-geo-dialog="curve-offset"]', { timeout: 15000 })
  await page
    .locator('[data-geo-dialog="curve-offset"] [data-geo-param="distance"]')
    .fill('0.5')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="curve-offset"]', {
    state: 'detached',
    timeout: 15000,
  })
  await waitUntil(async () => (await docObjects()).some((object) => object.kind === 'offset-curve'), '创建偏移曲线')
  const offsetCurve = (await docObjects()).find((object) => object.kind === 'offset-curve')
  expect(offsetCurve.source === ids.circle1, '偏移曲线 source = 圆1', String(offsetCurve.source))
  expect(offsetCurve.distance === 0.5, '偏移曲线 distance = 0.5', String(offsetCurve.distance))
  expect((await geoState()).selectedId === offsetCurve.id, '成功后选中新偏移曲线', String((await geoState()).selectedId))
  const offsetProps = await propsText()
  expect(/偏移曲线/.test(offsetProps), '面板类型「偏移曲线」', offsetProps)
  expect(new RegExp(`源曲线\\s*\\|\\s*${ids.circle1}`).test(offsetProps), '面板显示源曲线 id', offsetProps)
  expect(/偏移距离\s*\|\s*0\.500 m/.test(offsetProps), '面板偏移距离 0.500 m', offsetProps)
  expect(/长度（近似）\s*\|/.test(offsetProps), '面板标注长度（近似）', offsetProps)
  await page.screenshot({ path: '/tmp/p174-01-offset.png' })
  note('截图 /tmp/p174-01-offset.png')

  /* ───────── ② 修剪弧 ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), ids.arc)
  await waitUntil(async () => (await geoState()).selectedId === ids.arc, '选中弧')
  await clickCommand('cad3d.geo.curve-trim')
  await page.waitForSelector('[data-geo-dialog="curve-trim"]', { timeout: 15000 })
  await page.locator('[data-geo-dialog="curve-trim"] [data-geo-param="start"]').fill('0.25')
  await page.locator('[data-geo-dialog="curve-trim"] [data-geo-param="end"]').fill('0.75')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="curve-trim"]', {
    state: 'detached',
    timeout: 15000,
  })
  await waitUntil(
    async () =>
      (await docObjects()).some(
        (object) => object.kind === 'trimmed-curve' && object.source === ids.arc,
      ),
    '创建修剪曲线',
  )
  const trimmedArc = (await docObjects()).find(
    (object) => object.kind === 'trimmed-curve' && object.source === ids.arc,
  )
  expect(trimmedArc.start === 0.25 && trimmedArc.end === 0.75, '修剪区间 start=0.25 end=0.75', JSON.stringify(trimmedArc))
  const trimProps = await propsText()
  expect(/修剪曲线/.test(trimProps), '面板类型「修剪曲线」', trimProps)
  expect(/起始参数\s*\|\s*0\.2500/.test(trimProps), '面板起始参数 0.2500', trimProps)
  expect(/结束参数\s*\|\s*0\.7500/.test(trimProps), '面板结束参数 0.7500', trimProps)

  /* ───────── ③ 分割圆（一次 undo） ───────── */
  const depthBeforeSplit = (await geoState()).history.depth
  await page.evaluate((id) => window.__cad3dGeo.select(id), ids.circle1)
  await waitUntil(async () => (await geoState()).selectedId === ids.circle1, '重新选中圆1')
  await clickCommand('cad3d.geo.curve-split')
  await page.waitForSelector('[data-geo-dialog="curve-split"]', { timeout: 15000 })
  await page
    .locator('[data-geo-dialog="curve-split"] [data-geo-param="parameters"]')
    .fill('0.25,0.5')
  await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
  await page.waitForSelector('[data-geo-dialog="curve-split"]', {
    state: 'detached',
    timeout: 15000,
  })
  await waitUntil(
    async () =>
      (await docObjects()).filter(
        (object) => object.kind === 'trimmed-curve' && object.source === ids.circle1,
      ).length === 3,
    '分割圆生成 3 段',
  )
  const splitSegments = (await docObjects()).filter(
    (object) => object.kind === 'trimmed-curve' && object.source === ids.circle1,
  )
  expect(
    JSON.stringify(splitSegments.map((object) => [object.start, object.end])) ===
      JSON.stringify([
        [0, 0.25],
        [0.25, 0.5],
        [0.5, 1],
      ]),
    '分割区间 = [0,0.25]/[0.25,0.5]/[0.5,1]',
    JSON.stringify(splitSegments.map((object) => [object.start, object.end])),
  )
  const depthAfterSplit = (await geoState()).history.depth
  expect(depthAfterSplit === depthBeforeSplit + 1, '分割只产生一条 undo', `${depthBeforeSplit} → ${depthAfterSplit}`)
  expect((await geoState()).selectedId === splitSegments[0].id, '分割后选中第一段', String((await geoState()).selectedId))
  // 一次 undo 撤掉三段；redo 恢复给后续求交用（求交只依赖两个圆）。
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () =>
      (await docObjects()).filter(
        (object) => object.kind === 'trimmed-curve' && object.source === ids.circle1,
      ).length === 0,
    '一次 undo 撤掉分割三段',
  )
  expect((await geoState()).history.depth === depthBeforeSplit, 'undo 后历史深度回到分割前')
  await page.evaluate(() => window.__cad3dGeo.session.redo())
  await waitUntil(
    async () =>
      (await docObjects()).filter(
        (object) => object.kind === 'trimmed-curve' && object.source === ids.circle1,
      ).length === 3,
    'redo 恢复分割三段',
  )
  await page.screenshot({ path: '/tmp/p174-02-trim-split.png' })
  note('截图 /tmp/p174-02-trim-split.png')

  /* ───────── ④ 求交两圆（交点批量建点，一条 undo） ───────── */
  const pointsBeforeIntersect = (await docObjects()).filter((object) => object.kind === 'point').length
  const depthBeforeIntersect = (await geoState()).history.depth
  await page.evaluate(
    (pair) => window.__cad3dGeo.session.selectMany(pair),
    [ids.circle1, ids.circle2],
  )
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中两个圆')
  expect(
    (await page.locator('[data-command="cad3d.geo.curve-intersect"]').getAttribute('aria-disabled')) !==
      'true',
    '求交命令在选中 2 条曲线时启用',
  )
  await clickCommand('cad3d.geo.curve-intersect')
  await waitUntil(
    async () =>
      (await docObjects()).filter((object) => object.kind === 'point').length ===
      pointsBeforeIntersect + 2,
    '求交创建 2 个交点',
    90000,
  )
  const intersectionPoints = (await docObjects())
    .filter((object) => object.kind === 'point')
    .slice(pointsBeforeIntersect)
  const coordinates = intersectionPoints
    .map((object) => object.point)
    .sort((a, b) => a[1] - b[1])
  expect(
    coordinates.length === 2 &&
      Math.abs(coordinates[0][0] - 0.5) < 1e-6 &&
      Math.abs(coordinates[1][0] - 0.5) < 1e-6 &&
      Math.abs(coordinates[0][1] + 1.936492) < 1e-5 &&
      Math.abs(coordinates[1][1] - 1.936492) < 1e-5,
    '交点坐标 = (0.5, ±1.936492, 0)（round 1e-6）',
    JSON.stringify(coordinates),
  )
  expect(
    (await geoState()).history.depth === depthBeforeIntersect + 1,
    '交点批量创建只产生一条 undo',
    `${depthBeforeIntersect} → ${(await geoState()).history.depth}`,
  )
  expect((await geoState()).selectedIds.length === 2, '求交后选中两个交点', JSON.stringify((await geoState()).selectedIds))
  const curveState = await curveStates()
  const kernelStates = curveState.filter((record) => [ids.circle1, ids.circle2].includes(record.objectId))
  expect(kernelStates.length === 2, '两个圆都进入曲线内核会话', JSON.stringify(kernelStates))
  expect(
    kernelStates.every(
      (record) => typeof record.curveId === 'string' && record.error === null && record.loading === false,
    ),
    '曲线内核 curveId 就绪且无错误',
    JSON.stringify(kernelStates),
  )
  await page.screenshot({ path: '/tmp/p174-03-intersect.png' })
  note('截图 /tmp/p174-03-intersect.png')

  /* ───────── ⑤ 无交点：提示「没有交点」且不写文档 ───────── */
  const objectCountBeforeMiss = (await docObjects()).length
  const depthBeforeMiss = (await geoState()).history.depth
  await page.evaluate(
    (pair) => window.__cad3dGeo.session.selectMany(pair),
    [ids.arc, ids.spline],
  )
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '选中弧与样条')
  await clickCommand('cad3d.geo.curve-intersect')
  await waitUntil(async () => /没有交点/.test(await toasts()), '无交点提示', 60000)
  expect(true, '无交点时提示「没有交点」')
  expect(
    (await docObjects()).length === objectCountBeforeMiss,
    '无交点不写文档（对象数不变）',
    String((await docObjects()).length),
  )
  expect(
    (await geoState()).history.depth === depthBeforeMiss,
    '无交点不产生 undo',
    `${depthBeforeMiss} → ${(await geoState()).history.depth}`,
  )

  /* ───────── ⓪ spline 偏移禁用（提示可读） ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), ids.spline)
  await waitUntil(async () => (await geoState()).selectedId === ids.spline, '选中样条')
  const splineOffsetDisabled =
    (await page.locator('[data-command="cad3d.geo.curve-offset"]').getAttribute('aria-disabled')) ===
    'true'
  expect(splineOffsetDisabled, '样条选中时偏移命令禁用')
  const splineOffsetTitle =
    (await page.locator('[data-command="cad3d.geo.curve-offset"]').getAttribute('title')) ?? ''
  expect(/样条曲线不支持偏移/.test(splineOffsetTitle), '禁用原因说明样条不支持偏移', splineOffsetTitle)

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

  // 最终文档核对：偏移 1、修剪 4（弧 1 + 圆 3）、交点 2。
  const finalDocument = await getJson('/api/geo/state')
  const finalObjects = finalDocument.json.document.objects
  expect(
    finalObjects.filter((object) => object.kind === 'offset-curve').length === 1,
    '文档最终有 1 条偏移曲线',
  )
  expect(
    finalObjects.filter((object) => object.kind === 'trimmed-curve').length === 4,
    '文档最终有 4 条修剪曲线（弧 1 + 圆分割 3）',
  )
  expect(
    finalObjects.filter((object) => object.kind === 'point').length === 13,
    '文档最终有 13 个点（9 原始 + 2 批量探针 + 2 交点）',
    String(finalObjects.filter((object) => object.kind === 'point').length),
  )
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  try {
    note(`FAIL-DEBUG objects=${JSON.stringify((await docObjects()).map((o) => [o.id, o.kind, o.source ?? '']))}`)
    note(`FAIL-DEBUG toasts=${JSON.stringify(await toasts())}`)
    note(`FAIL-DEBUG console=${JSON.stringify(consoleErrors.slice(-6))}`)
  } catch {
    // 页面可能已关闭。
  }
  try {
    if (page !== null) await page.screenshot({ path: '/tmp/p174-fail.png' })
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
  '# P174 真机验收（曲线编辑 UI：偏移/修剪/分割/求交）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
]
writeFileSync(resolve(HERE, 'p174-verify-log.txt'), summary.join('\n'))
console.log(`\nP174 ${passed}/${checks.length} PASS；FAIL ${failed}`)
process.exit(failed === 0 ? 0 : 1)
