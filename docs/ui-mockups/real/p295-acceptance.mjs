/**
 * P295 真机验收：**10 万曲线显示/拾取的合批与增量路径**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p295-acceptance.mjs
 *
 * 自起演示服务（自动挑空闲端口，隔离 /tmp/p295-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 小文档（3 条线）仍是逐对象路径：`batchInfo.batched=false`（基线口径不变）；
 *  ② 1000 条 line/polyline 进文档后合批：`curves=1000`、`chunks≤8`、
 *     `segmentObjects≤8`，一次 draw call 计数 ≤ 40（不含网格/坐标轴等固定开销）；
 *  ③ 选中只改颜色：`lastSelectionUpdates` 命中、`fullRebuildCount` 不增长；
 *  ④ 框选 / Gumball / 捕捉 / 点选反查 id 仍走同一套交互；
 *  ⑤ 锁定图层：几何指纹不变 → `planReused=true`，点选返回 `locked:true`；
 *  ⑥ 隐藏/显示：曲线数随可见集合增减，撤销后恢复；
 *  ⑦ 文档点合批：300 个点 ≤4 个 `Points`，点选仍按点优先级命中；
 *  ⑧ 相机变化不重建几何（`fullRebuildCount` 不变）；
 *  ⑨ 无 WebGL 时 draw call 一项显式 SKIP；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog，截图 p295-01…03。
 *
 * 断言 ≥25。日志写 p295-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p295-arch-data'
const WORKSPACE_DIR = '/tmp/p295-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p295-verify-log.txt')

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
const skip = (label, reason) => {
  checks.push({ label, pass: true, skipped: true, detail: reason })
  note(`SKIP ${label}：${reason}`)
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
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

async function requestJson(base, path, init) {
  const response = await fetch(`${base}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function findFreePort() {
  if (process.env.BIO_P295_PORT !== undefined) return Number(process.env.BIO_P295_PORT)
  return await new Promise((resolvePort, reject) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

/** 合成 1000 条曲线：550 条直线 + 450 条 6 点多段线，20 m 网格铺开。 */
function curveFixture(count) {
  const columns = Math.ceil(Math.sqrt(count))
  const actions = []
  for (let index = 0; index < count; index += 1) {
    const x = (index % columns) * 20
    const y = Math.floor(index / columns) * 20
    actions.push(
      index % 11 === 0
        ? {
            op: 'create',
            objects: [{ kind: 'line', start: [x, y, 0], end: [x + 6, y + 3, 0] }],
          }
        : {
            op: 'create',
            objects: [
              {
                kind: 'polyline',
                points: [0, 1, 2, 3, 4].map((step) => [x + step * 1.5, y + step, 0]),
                closed: false,
              },
            ],
          },
    )
  }
  return actions
}

let browser = null
let page = null
let server = null
let base = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const port = await findFreePort()
  base = `http://127.0.0.1:${port}/`
  const lines = []
  server = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', (chunk) => lines.push(String(chunk)))
  server.stderr.on('data', (chunk) => lines.push(String(chunk)))

  const ready = await waitUntil(
    async () => {
      const state = await requestJson(base, '/api/geo/state')
      return state.status === 200 ? state : null
    },
    '演示服务就绪',
    180000,
    300,
  )
  expect(true, '演示服务就绪（自动空闲端口）', `port=${port}`)
  const profile = await requestJson(base, '/api/profile')
  expect(profile.json?.profile?.id === 'arch-scheme', 'profile = arch-scheme')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')
  void ready

  /* ───────── ① 小文档：逐对象路径，基线口径不变 ───────── */
  const smallIds = []
  for (const y of [0, 4, 8]) {
    const created = await requestJson(base, '/api/geo/objects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'line', start: [0, y, 0], end: [3, y, 0] }),
    })
    if (created.status === 200) smallIds.push(created.json.id)
  }
  expect(smallIds.length === 3, 'API 造 3 条小文档直线', JSON.stringify(smallIds))

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--disable-gpu-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  const subscriberFailures = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text())
      note(`CONSOLE ${message.text()}`)
    }
    // geo-session 的 emit 会吞掉订阅者异常并打 console.warn；验收必须把它
    // 当失败信号，否则"重建抛错、后续绘制被跳过"会伪装成通过。
    if (message.type() === 'warning' && /订阅者失败/.test(message.text())) {
      subscriberFailures.push(message.text())
      note(`SUBSCRIBER-WARN ${message.text()}`)
    }
  })
  page.on('pageerror', (error) => {
    pageErrors.push(String(error))
    note(`PAGEERROR ${String(error)}`)
  })
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const batchInfo = () => page.evaluate(() => window.__cad3dGeo.batchInfo())
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const reload = () => page.evaluate(() => window.__cad3dGeo.session.load())

  const smallReady = await page
    .waitForFunction(() => window.__cad3dGeo.state().document?.objects?.length === 3, null, {
      timeout: 180000,
    })
    .then(() => true)
    .catch(() => false)
  if (!smallReady) {
    const state = await page.evaluate(() => window.__cad3dGeo.state())
    note(
      `等待 3 条小文档直线超时：loaded=${state?.loaded} count=${
        state?.document?.objects?.length ?? 'null'
      } status=${state?.status} lastError=${state?.lastError}`,
    )
  }
  expect(smallReady === true, '页面读到 3 条小文档直线', String(smallReady))
  const smallInfo = await batchInfo()
  expect(smallInfo?.batched === false, '小文档（3 条）仍走逐对象路径', JSON.stringify(smallInfo))
  expect(
    (await page.evaluate(() => window.__cad3dGeo.drawnCurves()?.count ?? 0)) === 0,
    '逐对象路径不误报合批曲线',
  )

  /* ───────── ② 1000 条曲线进文档 → 合批 ───────── */
  const depthBeforeScript = (await requestJson(base, '/api/geo/state')).json?.history?.depth ?? 0
  const scriptResponse = await requestJson(base, '/api/geo/script', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actions: curveFixture(1000) }),
  })
  expect(scriptResponse.status === 200, '脚本事务创建 1000 条曲线 → 200', String(scriptResponse.status))
  expect(
    Array.isArray(scriptResponse.json?.ids) && scriptResponse.json.ids.length === 1000,
    '脚本返回 1000 个新 id',
    String(scriptResponse.json?.ids?.length),
  )
  expect(
    scriptResponse.json?.history?.depth === depthBeforeScript + 1,
    '1000 条曲线只产生一条 history（+1）',
    `${depthBeforeScript} → ${scriptResponse.json?.history?.depth}`,
  )
  await reload()
  await page.waitForFunction(
    () => window.__cad3dGeo.state().document.objects.length === 1003,
    null,
    { timeout: 120000 },
  )
  const bigInfo = await waitUntil(
    async () => {
      const info = await batchInfo()
      if (info?.batched === true) return info
      // 页面可能还没收到 reload 后的 emit：再拉一次状态。
      await reload()
      return null
    },
    '合批建立（1000+3 条曲线）',
    180000,
    300,
  )
  note(
    `合批快照：curveCount=${bigInfo.curveCount} chunks=${bigInfo.chunks} segmentObjects=${bigInfo.segmentObjects} pointObjects=${bigInfo.pointObjects} proxies=${bigInfo.pickProxies}`,
  )
  expect(bigInfo.curveCount === 1003, '合批曲线数 = 1003', String(bigInfo.curveCount))
  expect(bigInfo.chunks >= 1 && bigInfo.chunks <= 8, '分块数 1–8', String(bigInfo.chunks))
  expect(
    bigInfo.segmentObjects === bigInfo.chunks,
    '每块一个 LineSegments（segmentObjects = chunks）',
    JSON.stringify({ segmentObjects: bigInfo.segmentObjects, chunks: bigInfo.chunks }),
  )
  expect(bigInfo.pointObjects === 0, '尚无点合批', String(bigInfo.pointObjects))
  expect(bigInfo.pickProxies > 0, '拾取代理已建立', String(bigInfo.pickProxies))
  const bigCurveIds = (await geoState()).document.objects
    .filter((object) => object.kind === 'line' || object.kind === 'polyline')
    .map((object) => object.id)

  /* ───────── ③ draw call：合批后 ≤ 40（含网格/坐标轴等固定开销） ───────── */
  const glProbe = await page.evaluate(async () => {
    const canvas = document.querySelector('canvas.bio-cad3d-canvas')
    if (canvas === null) return { webgl: false, calls: null }
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (gl === null) return { webgl: false, calls: null }
    let calls = 0
    const originalElements = gl.drawElements.bind(gl)
    const originalArrays = gl.drawArrays.bind(gl)
    const originalElementsInstanced = gl.drawElementsInstanced?.bind(gl)
    const originalArraysInstanced = gl.drawArraysInstanced?.bind(gl)
    gl.drawElements = (...args) => {
      calls += 1
      return originalElements(...args)
    }
    gl.drawArrays = (...args) => {
      calls += 1
      return originalArrays(...args)
    }
    if (originalElementsInstanced !== undefined) {
      gl.drawElementsInstanced = (...args) => {
        calls += 1
        return originalElementsInstanced(...args)
      }
    }
    if (originalArraysInstanced !== undefined) {
      gl.drawArraysInstanced = (...args) => {
        calls += 1
        return originalArraysInstanced(...args)
      }
    }
    window.__cad3dGeo.zoomExtents()
    await new Promise((resolveFrame) =>
      requestAnimationFrame(() => requestAnimationFrame(resolveFrame)),
    )
    gl.drawElements = originalElements
    gl.drawArrays = originalArrays
    if (originalElementsInstanced !== undefined) gl.drawElementsInstanced = originalElementsInstanced
    if (originalArraysInstanced !== undefined) gl.drawArraysInstanced = originalArraysInstanced
    return { webgl: true, calls }
  })
  if (glProbe.webgl !== true) {
    skip('WebGL draw call 计数', '无 WebGL 上下文（明确跳过，不伪造数字）')
  } else {
    expect(glProbe.calls > 0, 'WebGL 真机渲染发生了 draw call', String(glProbe.calls))
    expect(
      glProbe.calls <= 40,
      '1003 条曲线的单帧 draw call ≤ 40（合批后）',
      String(glProbe.calls),
    )
  }
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p295-01-batched-curves.png') })
  note('截图 p295-01-batched-curves.png')

  /* ───────── ④ 选中只改颜色，不整层重建 ───────── */
  const beforeSelect = await batchInfo()
  const selectRefreshBefore = beforeSelect.selectionRefreshCount
  await page.evaluate((id) => window.__cad3dGeo.select(id), bigCurveIds[0])
  await waitUntil(
    async () => (await selectedIds()).includes(bigCurveIds[0]),
    '视口已选中第一条曲线',
  )
  const afterSelect = await batchInfo()
  expect(
    afterSelect.fullRebuildCount === beforeSelect.fullRebuildCount,
    '选中不触发整层重建（fullRebuildCount 不变）',
    `${beforeSelect.fullRebuildCount} → ${afterSelect.fullRebuildCount}`,
  )
  expect(
    afterSelect.selectionRefreshCount > selectRefreshBefore,
    '选中走快路径（selectionRefreshCount 增长）',
    `${selectRefreshBefore} → ${afterSelect.selectionRefreshCount}`,
  )
  expect(afterSelect.lastSelectionUpdates === 1, '只重写 1 条曲线的顶点色', String(afterSelect.lastSelectionUpdates))

  await page.evaluate(() => window.__cad3dGeo.selectNone())
  await page.evaluate((ids) => window.__cad3dGeo.selectMany(ids), bigCurveIds.slice(0, 2))
  const multiInfo = await batchInfo()
  expect(multiInfo.lastSelectionUpdates === 2, '多选只重写 2 条曲线的颜色', String(multiInfo.lastSelectionUpdates))
  expect((await selectedIds()).length === 2, '多选状态 = 2', JSON.stringify(await selectedIds()))

  /* ───────── ⑤ 框选 / Gumball / 捕捉 ───────── */
  const boxResult = await page.evaluate(() => {
    const rect = document.querySelector('canvas.bio-cad3d-canvas').getBoundingClientRect()
    return window.__cad3dGeo.selectInRect(
      {
        start: { x: rect.left + 10, y: rect.top + 10 },
        end: { x: rect.left + rect.width - 10, y: rect.top + rect.height - 10 },
      },
      {},
    )
  })
  expect(boxResult?.ok === true, '框选调用成功', JSON.stringify(boxResult?.mode))
  expect(Array.isArray(boxResult?.ids) && boxResult.ids.length > 0, '框选命中曲线', String(boxResult?.ids?.length))
  const gumball = await page.evaluate(() => window.__cad3dGeo.gumball())
  expect(
    gumball?.visible === true && gumball?.center !== null && gumball?.center !== undefined,
    '选中后 Gumball 可见且有中心',
    JSON.stringify(gumball?.center),
  )
  expect(
    gumball?.axes?.x !== null && gumball?.axes?.y !== null && gumball?.axes?.z !== null,
    'Gumball 三轴落点存在',
    JSON.stringify(gumball?.axes),
  )
  const firstObject = (await geoState()).document.objects[0]
  const anchor =
    firstObject.kind === 'line'
      ? firstObject.start
      : Array.isArray(firstObject.points)
        ? firstObject.points[0]
        : [0, 0, 0]
  const projected = await page.evaluate((point) => window.__cad3dGeo.projectPoint(point), anchor)
  expect(projected !== null, '曲线端点可投影到页面坐标', JSON.stringify(projected))
  if (projected !== null) {
    const pickHit = await page.evaluate(
      (screen) => window.__cad3dGeo.pickAt(screen.x, screen.y),
      projected,
    )
    expect(pickHit !== null && typeof pickHit.id === 'string', '点选命中曲线 id', JSON.stringify(pickHit))
    const snap = await page.evaluate(
      (screen) => window.__cad3dGeo.snapProbe(screen.x, screen.y),
      projected,
    )
    expect(
      snap !== null && Array.isArray(snap.candidates) && snap.candidates.length > 0,
      '端点捕捉仍可用（snapProbe 有候选）',
      JSON.stringify(snap?.candidates?.[0]?.type),
    )
    expect(
      snap?.candidates?.some((candidate) => candidate.type === 'endpoint') === true,
      '捕捉候选含端点',
      JSON.stringify(snap?.candidates?.map((candidate) => candidate.type).slice(0, 4)),
    )
  }

  /* ───────── ⑥ 锁定图层：几何指纹复用 + 锁定拾取 ───────── */
  const layerId = (await geoState()).document.layers[0].id
  const beforeLock = await batchInfo()
  const lockResponse = await requestJson(base, '/api/geo/layers/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: layerId, patch: { locked: true } }),
  })
  expect(lockResponse.status === 200, 'API 锁定图层 → 200', String(lockResponse.status))
  await reload()
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.layers()))[0]?.locked === true,
    'UI 图层已锁定',
  )
  const lockedInfo = await batchInfo()
  expect(lockedInfo.planReused === true, '锁定不重建几何（planReused=true）', JSON.stringify(lockedInfo.planReused))
  expect(
    lockedInfo.fullRebuildCount === beforeLock.fullRebuildCount + 1,
    '锁定只走一次覆盖层重建（不是每次选择）',
    `${beforeLock.fullRebuildCount} → ${lockedInfo.fullRebuildCount}`,
  )
  if (projected !== null) {
    const lockedPick = await page.evaluate(
      (screen) => window.__cad3dGeo.pickAt(screen.x, screen.y),
      projected,
    )
    expect(lockedPick?.locked === true, '锁定对象可点中但返回 locked:true', JSON.stringify(lockedPick))
  }
  const unlockResponse = await requestJson(base, '/api/geo/layers/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: layerId, patch: { locked: false } }),
  })
  expect(unlockResponse.status === 200, 'API 解锁图层 → 200', String(unlockResponse.status))
  await reload()
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.layers()))[0]?.locked === false,
    'UI 图层已解锁',
  )
  expect((await batchInfo()).planReused === true, '解锁同样复用几何（planReused=true）')

  /* ───────── ⑦ 隐藏 / 显示 / 撤销 ───────── */
  await page.evaluate((id) => window.__cad3dGeo.select(id), bigCurveIds[1])
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await waitUntil(
    async () => (await batchInfo()).curveCount === 1002,
    '隐藏 1 条曲线后合批曲线数 = 1002',
    60000,
  )
  expect((await batchInfo()).curveCount === 1002, '隐藏后可见曲线数减少', String((await batchInfo()).curveCount))
  const visibility = await page.evaluate(() => window.__cad3dGeo.visibility())
  expect(
    Array.isArray(visibility.hiddenIds) && visibility.hiddenIds.includes(bigCurveIds[1]),
    '隐藏集合可见',
    JSON.stringify(visibility.hiddenIds),
  )
  await page.evaluate(() => window.__cad3dGeo.showAll())
  await waitUntil(
    async () => (await batchInfo()).curveCount === 1003,
    '显示全部后曲线数恢复 1003',
    60000,
  )
  expect((await batchInfo()).curveCount === 1003, '显示全部恢复曲线', String((await batchInfo()).curveCount))

  // 撤销：隐藏 → undo → 文档与覆盖层恢复。
  await page.evaluate((id) => window.__cad3dGeo.select(id), bigCurveIds[2])
  await page.evaluate(() => window.__cad3dGeo.hideSelected())
  await waitUntil(async () => (await batchInfo()).curveCount === 1002, '再次隐藏 1 条')
  const undoResult = await page.evaluate(() => window.__cad3dGeo.session.undo())
  expect(undoResult?.ok === true, '撤销隐藏 → ok', JSON.stringify(undoResult?.code ?? 'ok'))
  await waitUntil(
    async () => (await batchInfo()).curveCount === 1003,
    '撤销后曲线数恢复 1003',
    60000,
  )
  expect((await batchInfo()).curveCount === 1003, '撤销后可见曲线恢复', String((await batchInfo()).curveCount))
  expect(
    (await geoState()).document.objects.length === 1003,
    '撤销后文档对象数仍为 1003',
    String((await geoState()).document.objects.length),
  )

  /* ───────── ⑧ 文档点合批 + 点选优先级 ───────── */
  const pointActions = []
  for (let index = 0; index < 300; index += 1) {
    pointActions.push({
      op: 'create',
      objects: [{ kind: 'point', point: [(index % 30) * 20, Math.floor(index / 30) * 20, 40] }],
    })
  }
  const pointScript = await requestJson(base, '/api/geo/script', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actions: pointActions }),
  })
  expect(pointScript.status === 200, '脚本创建 300 个文档点 → 200', String(pointScript.status))
  await reload()
  await page.waitForFunction(
    () => window.__cad3dGeo.state().document.objects.length === 1303,
    null,
    { timeout: 120000 },
  )
  const pointInfo = await waitUntil(
    async () => {
      const info = await batchInfo()
      return info?.pointCount === 300 ? info : null
    },
    '点合批建立（300 个点）',
    120000,
    200,
  )
  expect(pointInfo.pointCount === 300, '点合批点数 = 300', String(pointInfo.pointCount))
  expect(
    pointInfo.pointObjects >= 1 && pointInfo.pointObjects <= 4,
    '文档点合并为 ≤4 个 Points',
    String(pointInfo.pointObjects),
  )
  const pointObject = (await geoState()).document.objects.find((entry) => entry.kind === 'point')
  const pointScreen = await page.evaluate(
    (point) => window.__cad3dGeo.projectPoint(point),
    pointObject.point,
  )
  expect(pointScreen !== null, '文档点可投影', JSON.stringify(pointScreen))
  if (pointScreen !== null) {
    const pointHit = await page.evaluate(
      (screen) => window.__cad3dGeo.pickAt(screen.x, screen.y),
      pointScreen,
    )
    // 远场点阵里 9 px 世界阈值会命中"更近的那颗点"（既有拾取口径），所以这里
    // 断言的是：点优先级赢过曲线、且反查出来的 id 确实是 300 个文档点之一。
    const pointIds = (await geoState()).document.objects
      .filter((entry) => entry.kind === 'point')
      .map((entry) => entry.id)
    expect(
      pointHit?.kind === 'point' && pointIds.includes(pointHit?.id),
      '点合批后仍按点优先级命中（反查 id 属于文档点）',
      JSON.stringify(pointHit),
    )
  }

  /* ───────── ⑨ 相机变化不重建几何 ───────── */
  const beforeCamera = await batchInfo()
  const camera = await page.evaluate(() => window.__cad3dGeo.cameraState())
  await page.evaluate((state) => {
    window.__cad3dGeo.setCameraState({
      position: [state.position[0] + 1, state.position[1] + 1, state.position[2]],
      target: state.target,
      up: state.up,
    })
  }, camera)
  await wait(300)
  const afterCamera = await batchInfo()
  expect(
    afterCamera.fullRebuildCount === beforeCamera.fullRebuildCount,
    '相机变化不触发覆盖层重建',
    `${beforeCamera.fullRebuildCount} → ${afterCamera.fullRebuildCount}`,
  )
  expect(afterCamera.chunks === beforeCamera.chunks, '相机变化分块数不变', `${beforeCamera.chunks} → ${afterCamera.chunks}`)

  /* ───────── ⑩ 选择/拾取回归：投影与 pick 优先级 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setView('top'))
  await wait(400)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p295-02-top-view.png') })
  note('截图 p295-02-top-view.png')
  const topPick = await page.evaluate(() => {
    const state = window.__cad3dGeo.state()
    const line = state.document.objects.find((object) => object.kind === 'line')
    const screen = window.__cad3dGeo.projectPoint(line.start)
    return screen === null ? null : window.__cad3dGeo.pickAt(screen.x, screen.y)
  })
  expect(topPick !== null && typeof topPick.id === 'string', '标准视图下拾取仍命中曲线', JSON.stringify(topPick?.kind))

  /* ───────── ⑪ 错误/对话框 ───────── */
  const unexpectedConsole = consoleErrors.filter((text) => !/Failed to load resource/.test(text))
  expect(
    subscriberFailures.length === 0,
    '0 几何会话订阅者异常（更新不中断后续绘制）',
    subscriberFailures.slice(0, 2).join(' | '),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p295-03-selection.png') })
  note('截图 p295-03-selection.png')
} catch (error) {
  expect(false, '验收执行未抛异常', error instanceof Error ? error.message : String(error))
  note(String(error instanceof Error ? error.stack ?? error.message : error))
} finally {
  const passed = checks.filter((entry) => entry.pass === true && entry.skipped !== true).length
  const skipped = checks.filter((entry) => entry.skipped === true).length
  const failed = checks.filter((entry) => entry.pass !== true).length
  note(`\nP295 真机验收：PASS ${passed} / SKIP ${skipped} / FAIL ${failed}（共 ${checks.length}）`)
  try {
    writeLog(LOG_PATH)
  } catch {
    // 日志目录不可写时仍以控制台输出为准。
  }
  await browser?.close().catch(() => {})
  if (server !== null) {
    server.kill('SIGTERM')
    await wait(300)
    if (server.exitCode === null) server.kill('SIGKILL')
  }
  if (failed > 0) process.exitCode = 1
}

function writeLog(path) {
  writeFileSync(path, `${log.join('\n')}\n`)
}
