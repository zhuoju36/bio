/**
 * P222 真机验收：**NURBS 节点插入/删除（HTTP + 文档同步事务 + UI）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p222-acceptance.mjs
 *
 * 自起演示服务（端口 5282，隔离 /tmp/p222-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① HTTP：curve-spec → 内核建 3 极点二次 NURBS → insert-knot u=0.5 返回新
 *     极点/knots/mults 且 length 不变；remove-knot index=2 恢复；圆上插入 400
 *     且保留内核原文；越界 u/times/index 400 并带 field。
 *  ② UI：选曲线打开「插入节点…」→ 非法 u/次数内联报错零写入 → u=0.5×1 提交：
 *     文档极点 3→4、knots [0,1]→[0,0.5,1]、mults [3,3]→[3,1,3]、point 对象
 *     +1、控制点模式/视口/面板更新、一条 undo、曲线采样长度不变。
 *  ③ 「删除节点…」→ 非法序号/次数内联报错零写入 → index=2 提交：极点 4→3、
 *     节点恢复、多余 point 删除、选中相邻极点、一条 undo。
 *  ④ undo 删除 / undo 插入各自恢复上一状态；圆/样条禁用原因可读。
 *  ⑤ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p222-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P222_PORT ?? 5282)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p222-arch-data'
const WORKSPACE_DIR = '/tmp/p222-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p222-verify-log.txt')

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
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

const POINTS = [
  [0, 0, 0],
  [2, 2, 0],
  [4, 0, 0],
  // 圆/样条使用独立的点：不能与 NURBS 极点共享，否则控制点模式会在
  // 选中一个极点时同时画出两条曲线的控制网，干扰“极点数量随编辑更新”的断言。
  [0, 1, 0],
  [1, 1, 0],
]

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

  /* ───────── ① 夹具：3 极点二次 NURBS + 圆/样条（用于禁用原因） ───────── */
  const pointsResponse = await postJson('/api/geo/objects/batch', {
    objects: POINTS.map((point) => ({ kind: 'point', point })),
  })
  expect(pointsResponse.status === 200, 'API 批量创建 5 个点', String(pointsResponse.status))
  const allPointIds = (pointsResponse.json?.document?.objects ?? [])
    .filter((object) => object?.kind === 'point')
    .map((object) => object.id)
  expect(allPointIds.length === 5, '点位对象数量 = 5', String(allPointIds.length))
  const poleCoordinates = POINTS.slice(0, 3)

  // v3：曲线自带坐标，不再引用 point 对象；点位对象只作为独立夹具存在。
  const curveResponse = await postJson('/api/geo/objects', {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: poleCoordinates,
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  })
  expect(curveResponse.status === 200, 'API 创建 3 极点二次 NURBS', String(curveResponse.status))
  const nurbsId = curveResponse.json?.id
  expect(typeof nurbsId === 'string', 'NURBS 文档 id 可用', String(nurbsId))

  const circleResponse = await postJson('/api/geo/objects', {
    kind: 'circle',
    center: POINTS[0],
    normal: [0, 0, 1],
    radius: 1,
  })
  expect(circleResponse.status === 200, 'API 创建圆（非 NURBS 禁用原因用）')
  const circleId = circleResponse.json?.id
  const splineResponse = await postJson('/api/geo/objects', {
    kind: 'spline',
    fitPoints: POINTS.slice(3, 5),
    closed: false,
  })
  expect(splineResponse.status === 200, 'API 创建样条（先转 NURBS 提示用）')
  const splineId = splineResponse.json?.id

  /* ───────── ② HTTP：curve-spec → 内核建曲线 → insert/remove ───────── */
  const specResponse = await requestJson(`/api/geo/curve-spec?objectId=${encodeURIComponent(nurbsId)}`)
  expect(specResponse.status === 200, 'HTTP curve-spec 200', String(specResponse.status))
  const baseSpec = specResponse.json?.steps?.[0]
  expect(
    baseSpec?.type === 'base' && baseSpec?.spec?.kind === 'nurbs',
    'curve-spec 基曲线为 kind=nurbs',
    JSON.stringify(baseSpec),
  )
  const kernelCreate = await postJson('/api/geo/curve', baseSpec.spec)
  expect(kernelCreate.status === 200, 'HTTP 内核创建 NURBS 曲线 200', String(kernelCreate.status))
  const kernelCurveId = kernelCreate.json?.curve?.curveId
  const kernelLength = kernelCreate.json?.curve?.length
  expect(
    typeof kernelCurveId === 'string' && kernelCurveId.startsWith('curve-'),
    '内核 curveId 为 curve-N',
    String(kernelCurveId),
  )
  expect(Number.isFinite(kernelLength), '内核返回精确长度', String(kernelLength))

  const insertHttp = await postJson('/api/geo/curve/insert-knot', {
    curveId: kernelCurveId,
    u: 0.5,
  })
  expect(insertHttp.status === 200, 'HTTP insert-knot 200', String(insertHttp.status))
  const inserted = insertHttp.json?.controlPoints
  expect(inserted?.poles?.length === 4, 'HTTP 插入后极点 3→4', String(inserted?.poles?.length))
  expect(
    JSON.stringify(inserted?.knots) === '[0,0.5,1]',
    'HTTP 插入后 knots [0,0.5,1]',
    JSON.stringify(inserted?.knots),
  )
  expect(
    JSON.stringify(inserted?.multiplicities) === '[3,1,3]',
    'HTTP 插入后 mults [3,1,3]',
    JSON.stringify(inserted?.multiplicities),
  )
  expect(inserted?.rational === false, 'HTTP 结果非有理（weights=null）', JSON.stringify(inserted?.weights))
  expect(
    insertHttp.json?.info?.length === kernelLength,
    'HTTP 插入不改变精确长度',
    `${insertHttp.json?.info?.length} / ${kernelLength}`,
  )

  const removeHttp = await postJson('/api/geo/curve/remove-knot', {
    curveId: kernelCurveId,
    index: 2,
  })
  expect(removeHttp.status === 200, 'HTTP remove-knot 200', String(removeHttp.status))
  const removed = removeHttp.json?.controlPoints
  expect(removed?.poles?.length === 3, 'HTTP 删除后极点 4→3', String(removed?.poles?.length))
  expect(
    JSON.stringify(removed?.knots) === '[0,1]' && JSON.stringify(removed?.multiplicities) === '[3,3]',
    'HTTP 删除恢复 knots/mults',
    JSON.stringify([removed?.knots, removed?.multiplicities]),
  )

  // 非 NURBS：圆上插入 → 400，message 保留内核原文。
  const circleKernel = await postJson('/api/geo/curve', {
    kind: 'circle',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 2,
  })
  const circleKernelId = circleKernel.json?.curve?.curveId
  const circleInsert = await postJson('/api/geo/curve/insert-knot', {
    curveId: circleKernelId,
    u: 0.5,
  })
  expect(circleInsert.status === 400, 'HTTP 圆上插入节点 → 400', String(circleInsert.status))
  expect(
    circleInsert.json?.error?.code === 'solid-invalid-parameter',
    'HTTP 非 NURBS 错误码 solid-invalid-parameter',
    JSON.stringify(circleInsert.json?.error),
  )
  expect(
    /解析二次曲线/.test(circleInsert.json?.error?.message ?? ''),
    'HTTP 非 NURBS 保留内核原文',
    circleInsert.json?.error?.message,
  )

  // 越界参数：u 端点 / times 超次数 / index 首节点 → 400 + field。
  const badU = await postJson('/api/geo/curve/insert-knot', { curveId: kernelCurveId, u: 1 })
  expect(
    badU.status === 400 && badU.json?.error?.field === 'u',
    'HTTP u=端点 → 400 field=u',
    JSON.stringify(badU.json),
  )
  const badTimes = await postJson('/api/geo/curve/insert-knot', {
    curveId: kernelCurveId,
    u: 0.5,
    times: 9,
  })
  expect(
    badTimes.status === 400 && badTimes.json?.error?.field === 'times',
    'HTTP times 超次数 → 400 field=times',
    JSON.stringify(badTimes.json),
  )
  const badIndex = await postJson('/api/geo/curve/remove-knot', {
    curveId: kernelCurveId,
    index: 1,
  })
  expect(
    badIndex.status === 400 && badIndex.json?.error?.field === 'index',
    'HTTP 首节点 → 400 field=index',
    JSON.stringify(badIndex.json),
  )

  /* ───────── ③ 打开页面并同步夹具 ───────── */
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

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const objectsOfKind = (kind) =>
    page.evaluate(
      (objectKind) =>
        window.__cad3dGeo.state().document.objects.filter((object) => object.kind === objectKind),
      kind,
    )
  const select = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const nurbs = (id) => page.evaluate((objectId) => window.__cad3dGeo.nurbs(objectId), id)
  const controlPoints = () => page.evaluate(() => window.__cad3dGeo.controlPoints())
  const panelText = () =>
    page.locator('.bio-geo-props').first().innerText().then((text) => text.trim()).catch(() => '')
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
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  /** 逐页查找命令按钮（P213 的 10 标签布局；本脚本不硬编码命令属于哪页）。 */
  const activateTabForCommand = async (commandId) => {
    const tabs = page.locator('.bio-shell-ribbon-tab')
    const count = await tabs.count()
    for (let index = 0; index < count; index += 1) {
      const tab = tabs.nth(index)
      if ((await tab.isVisible()) !== true) continue
      await tab.click()
      const button = ribbonButton(commandId)
      if ((await button.count()) > 0 && (await button.first().isVisible())) return true
    }
    return false
  }
  const clickCommand = async (commandId) => {
    if ((await activateTabForCommand(commandId)) !== true) {
      throw new Error(`功能区找不到命令 ${commandId}`)
    }
    await ribbonButton(commandId).first().click()
    await wait(260)
  }
  const waitCommandDisabled = async (commandId, label) => {
    await activateTabForCommand(commandId)
    const button = ribbonButton(commandId).first()
    await waitUntil(async () => (await button.getAttribute('aria-disabled')) === 'true', label)
    return button
  }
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
  const dialogError = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-geo-dialog] .bio-geo-inline-error')?.textContent ?? '',
    )

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(async () => (await geoState()).document.objects.length === 8, 'UI 同步 8 个对象')
  expect(true, '页面加载并同步夹具（5 点 + NURBS + 圆 + 样条）')
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(500)

  /* ───────── ④ 选中 NURBS：命令启用 + 控制点模式初始 3 极点 ───────── */
  await select(nurbsId)
  await wait(200)
  expect(
    (await activateTabForCommand('cad3d.nurbs.insert-knot')) === true,
    '曲线页可定位「插入节点…」',
  )
  const insertButton = ribbonButton('cad3d.nurbs.insert-knot').first()
  expect(
    (await insertButton.getAttribute('aria-disabled')) !== 'true',
    '选中 1 条 NURBS 时「插入节点…」启用',
  )
  expect(
    /插入节点/.test((await insertButton.getAttribute('title')) ?? ''),
    '启用时 tooltip 是标题 + 用法提示',
    String(await insertButton.getAttribute('title')),
  )

  await clickCommand('cad3d.controlpoints.on')
  const cpBefore = await waitUntil(async () => {
    const value = await controlPoints()
    return value.enabled === true && value.overlay?.markerCount === 3 ? value : null
  }, '控制点模式显示 3 个极点')
  expect(cpBefore.overlay.markerCount === 3, '控制点模式初始 3 个极点')
  expect(cpBefore.panel.editable === false, 'NURBS 极点仍不可在控制点模式增删')

  const before = await objectOf(nurbsId)
  const beforeInfo = await nurbs(nurbsId)
  const beforeLength = beforeInfo.summary.length
  const beforePointCount = (await objectsOfKind('point')).length
  const depthBefore = await historyDepth()

  /* ───────── ⑤ 插入节点：非法 u / times 内联报错零写入 ───────── */
  await clickCommand('cad3d.nurbs.insert-knot')
  await page.waitForSelector('[data-geo-dialog="nurbs-knot-insert"]', { timeout: 30000 })
  expect(true, '「插入节点…」打开 data-geo-dialog="nurbs-knot-insert"')
  expect(
    (await page.locator('[data-geo-dialog="nurbs-knot-insert"] [data-geo-param="u"]').inputValue()) ===
      '0.5',
    'u 默认取参数范围中点 0.5',
  )
  expect(
    (await page.locator('[data-geo-dialog="nurbs-knot-insert"] [data-geo-param="times"]').inputValue()) ===
      '1',
    'times 默认 1',
  )
  const insertHint = await page
    .locator('[data-geo-dialog="nurbs-knot-insert"] .bio-geo-dialog-hint')
    .innerText()
  expect(/不是归一化/.test(insertHint), '提示说明 u 是真实曲线参数', insertHint.slice(0, 160))
  await screenshot('p222-01-insert-dialog.png')

  await fillDialog('nurbs-knot-insert', { u: '0' })
  await submitDialog('nurbs-knot-insert', { waitClose: false })
  const uError = await waitUntil(async () => {
    const text = await dialogError()
    return /参数范围|端点/.test(text) ? text : null
  }, '非法 u 内联报错', 15000)
  expect(/参数范围|端点/.test(uError), '非法 u 给出内联原文', uError)
  expect(
    (await page.locator('[data-geo-dialog="nurbs-knot-insert"]').count()) === 1,
    '非法 u 时对话框保持打开',
  )
  expect((await objectOf(nurbsId)).controlPoints.length === 3, '非法 u 零写入（极点仍 3）')
  expect((await historyDepth()) === depthBefore, '非法 u 不产生 undo')

  await fillDialog('nurbs-knot-insert', { u: '0.5', times: '3' })
  await submitDialog('nurbs-knot-insert', { waitClose: false })
  const timesError = await waitUntil(async () => {
    const text = await dialogError()
    return /1\.\.2/.test(text) ? text : null
  }, '非法 times 内联报错', 15000)
  expect(/1\.\.2/.test(timesError), '非法 times 给出 1..degree 原文', timesError)
  expect((await objectOf(nurbsId)).controlPoints.length === 3, '非法 times 零写入')
  expect((await historyDepth()) === depthBefore, '非法 times 不产生 undo')

  /* ───────── ⑥ 插入 u=0.5 ×1：文档一条事务、控制点/视口/面板更新 ───────── */
  await fillDialog('nurbs-knot-insert', { u: '0.5', times: '1' })
  await submitDialog('nurbs-knot-insert')
  const insertedCurve = await waitUntil(async () => {
    const object = await objectOf(nurbsId)
    return object?.controlPoints?.length === 4 ? object : null
  }, '插入后文档极点 3→4')
  expect(
    insertedCurve.controlPoints.every((pole) => Array.isArray(pole)),
    'v3 曲线 controlPoints 是坐标数组（不存 pt id）',
    JSON.stringify(insertedCurve.controlPoints),
  )
  expect(insertedCurve.degree === 2, '插入不改变次数 degree=2', String(insertedCurve.degree))
  expect(insertedCurve.periodic === false, '插入不改变 periodic=false')
  expect(
    JSON.stringify(insertedCurve.knots) === '[0,0.5,1]',
    '文档 knots [0,0.5,1]',
    JSON.stringify(insertedCurve.knots),
  )
  expect(
    JSON.stringify(insertedCurve.multiplicities) === '[3,1,3]',
    '文档 mults [3,1,3]（重数+1）',
    JSON.stringify(insertedCurve.multiplicities),
  )
  expect(insertedCurve.weights === undefined, '非有理曲线不写 weights 字段')
  expect(
    (await objectsOfKind('point')).length === beforePointCount,
    'v3 插入极点不创建 point 对象（曲线自带坐标）',
  )
  expect(
    JSON.stringify(insertedCurve.controlPoints.at(-1)) === '[4,0,0]',
    '新增极点坐标取内核返回的尾极点 [4,0,0]',
    JSON.stringify(insertedCurve.controlPoints),
  )
  expect((await historyDepth()) === depthBefore + 1, '插入恰好一条 undo')
  expect((await selectedIds()).includes(nurbsId), '插入后保持曲线选中（控制点网络不消失）')

  const insertedInfo = await nurbs(nurbsId)
  expect(insertedInfo.summary.poleCount === 4, '属性摘要极点 4', String(insertedInfo.summary.poleCount))
  expect(
    JSON.stringify(insertedInfo.summary.knots) === '[0,0.5,1]',
    '属性摘要 knots 更新',
    JSON.stringify(insertedInfo.summary.knots),
  )
  expect(
    JSON.stringify(insertedInfo.summary.multiplicities) === '[3,1,3]',
    '属性摘要 mults 更新',
    JSON.stringify(insertedInfo.summary.multiplicities),
  )
  const insertedLength = insertedInfo.summary.length
  expect(
    Math.abs(insertedLength - beforeLength) < 1e-9,
    '插入不改变曲线采样长度',
    `${beforeLength} → ${insertedLength}`,
  )
  const cpAfterInsert = await waitUntil(async () => {
    const value = await controlPoints()
    return value.overlay?.markerCount === 4 ? value : null
  }, '控制点模式显示 4 个极点')
  expect(cpAfterInsert.overlay.markerCount === 4, '控制点模式随插入显示 4 个极点')
  expect(cpAfterInsert.overlay.segmentCount === 3, '控制网随插入变 3 段', String(cpAfterInsert.overlay.segmentCount))
  const drawnAfterInsert = await page.evaluate(() => window.__cad3dGeo.drawnCurves())
  expect(
    drawnAfterInsert !== null && drawnAfterInsert.ids.includes(nurbsId),
    '视口绘制层仍包含 NURBS 曲线',
  )
  const panelAfterInsert = await panelText()
  expect(/knots/.test(panelAfterInsert), '属性面板显示 knots', panelAfterInsert.slice(0, 240))
  expect(/重数/.test(panelAfterInsert), '属性面板显示重数', panelAfterInsert.slice(0, 240))
  expect(/4 个/.test(panelAfterInsert), '属性面板极点数量 4', panelAfterInsert.slice(0, 240))
  const insertToast = await toasts()
  expect(
    /极点 3→4/.test(insertToast) && /节点 2→3/.test(insertToast),
    '状态提示极点/节点数变化',
    insertToast.slice(-220),
  )
  await screenshot('p222-02-inserted.png')

  /* ───────── ⑦ 删除节点：非法序号/次数零写入，index=2 恢复原状 ───────── */
  await clickCommand('cad3d.nurbs.remove-knot')
  await page.waitForSelector('[data-geo-dialog="nurbs-knot-remove"]', { timeout: 30000 })
  expect(true, '「删除节点…」打开 data-geo-dialog="nurbs-knot-remove"')
  expect(
    (await page.locator('[data-geo-dialog="nurbs-knot-remove"] [data-geo-param="index"]').inputValue()) ===
      '2',
    '删除序号默认第一个内部节点 2',
  )
  expect(
    (await page.locator('[data-geo-dialog="nurbs-knot-remove"] [data-geo-param="times"]').inputValue()) ===
      '1',
    '删除 times 默认 1',
  )
  const removeHint = await page
    .locator('[data-geo-dialog="nurbs-knot-remove"] .bio-geo-dialog-hint')
    .innerText()
  expect(/首尾节点/.test(removeHint), '删除提示说明首尾节点不可删', removeHint.slice(0, 180))
  await screenshot('p222-03-remove-dialog.png')

  await fillDialog('nurbs-knot-remove', { index: '1' })
  await submitDialog('nurbs-knot-remove', { waitClose: false })
  const indexError = await waitUntil(async () => {
    const text = await dialogError()
    return /首尾节点/.test(text) ? text : null
  }, '非法 index 内联报错', 15000)
  expect(/首尾节点/.test(indexError), '非法 index 给出内联原文', indexError)
  expect((await objectOf(nurbsId)).controlPoints.length === 4, '非法 index 零写入')
  expect((await historyDepth()) === depthBefore + 1, '非法 index 不产生 undo')

  await fillDialog('nurbs-knot-remove', { index: '2', times: '2' })
  await submitDialog('nurbs-knot-remove', { waitClose: false })
  const removeTimesError = await waitUntil(async () => {
    const text = await dialogError()
    return /1\.\.1/.test(text) ? text : null
  }, '非法删除 times 内联报错', 15000)
  expect(/1\.\.1/.test(removeTimesError), '非法删除 times 给出上限原文', removeTimesError)
  expect((await objectOf(nurbsId)).controlPoints.length === 4, '非法删除 times 零写入')
  expect((await historyDepth()) === depthBefore + 1, '非法删除 times 不产生 undo')

  await fillDialog('nurbs-knot-remove', { index: '2', times: '1' })
  await submitDialog('nurbs-knot-remove')
  const removedCurve = await waitUntil(async () => {
    const object = await objectOf(nurbsId)
    return object?.controlPoints?.length === 3 ? object : null
  }, '删除后文档极点 4→3')
  expect(
    JSON.stringify(removedCurve.knots) === '[0,1]',
    '删除后 knots 恢复 [0,1]',
    JSON.stringify(removedCurve.knots),
  )
  expect(
    JSON.stringify(removedCurve.multiplicities) === '[3,3]',
    '删除后 mults 恢复 [3,3]',
    JSON.stringify(removedCurve.multiplicities),
  )
  expect(
    (await objectsOfKind('point')).length === beforePointCount,
    'v3 删除极点不删除 point 对象（曲线自带坐标）',
  )
  expect(
    (await selectedIds())[0] === nurbsId,
    '删除后仍选中 NURBS 曲线（控制网不消失）',
    JSON.stringify(await selectedIds()),
  )
  const cpAfterRemoveSelection = await page.evaluate(() => window.__cad3dGeo.controlPointSelection())
  expect(
    cpAfterRemoveSelection?.curveId === nurbsId && cpAfterRemoveSelection.pointIndex === 2,
    '删除后选中相邻虚拟极点（第 3 个）',
    JSON.stringify(cpAfterRemoveSelection),
  )
  expect((await historyDepth()) === depthBefore + 2, '删除恰好一条 undo')
  const removedInfo = await nurbs(nurbsId)
  expect(
    Math.abs(removedInfo.summary.length - beforeLength) < 1e-9,
    '删除后曲线采样长度恢复',
    `${removedInfo.summary.length} / ${beforeLength}`,
  )
  const cpAfterRemove = await waitUntil(async () => {
    const value = await controlPoints()
    return value.overlay?.markerCount === 3 ? value : null
  }, '控制点模式显示 3 个极点')
  expect(cpAfterRemove.overlay.markerCount === 3, '控制点模式随删除回到 3 个极点')
  const removeToast = await toasts()
  expect(
    /极点 4→3/.test(removeToast) && /节点 3→2/.test(removeToast),
    '删除状态提示极点/节点数变化',
    removeToast.slice(-220),
  )
  await screenshot('p222-04-deleted.png')

  /* ───────── ⑧ undo：删除/插入各自一条，恢复上一状态 ───────── */
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(nurbsId))?.controlPoints?.length === 4, 'undo 删除恢复 4 极点')
  expect((await objectOf(nurbsId)).controlPoints.length === 4, 'undo 删除恢复插入后状态')
  expect((await historyDepth()) === depthBefore + 1, 'undo 删除后深度回退')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectOf(nurbsId))?.controlPoints?.length === 3, 'undo 插入恢复 3 极点')
  const restored = await objectOf(nurbsId)
  // 节点插入会重算已有极点坐标（浮点噪声），按容差比较而不是字节相等。
  const restoredPoleError = Math.max(
    ...restored.controlPoints.flatMap((pole, index) =>
      pole.map((value, axis) => Math.abs(value - poleCoordinates[index][axis])),
    ),
  )
  expect(restoredPoleError < 1e-9, 'undo 插入恢复原极点坐标', String(restoredPoleError))
  expect(
    JSON.stringify(restored.knots) === '[0,1]' && JSON.stringify(restored.multiplicities) === '[3,3]',
    'undo 插入恢复原 knots/mults',
    JSON.stringify([restored.knots, restored.multiplicities]),
  )
  expect((await objectsOfKind('point')).length === beforePointCount, 'undo 插入不增删 point 对象（v3）')
  expect((await historyDepth()) === depthBefore, 'undo 插入后深度回到起点')

  /* ───────── ⑨ 非 NURBS：插入命令禁用且原因可读 ───────── */
  await select(circleId)
  await wait(200)
  const circleButton = await waitCommandDisabled('cad3d.nurbs.insert-knot', '选中圆时「插入节点…」禁用')
  const circleReason = await circleButton.getAttribute('title')
  expect(/不是 NURBS 曲线/.test(circleReason ?? ''), '圆给出「不是 NURBS 曲线」禁用原因', String(circleReason))
  await screenshot('p222-05-circle-disabled.png')

  await select(splineId)
  await wait(200)
  const splineButton = await waitCommandDisabled('cad3d.nurbs.insert-knot', '选中样条时「插入节点…」禁用')
  const splineReason = await splineButton.getAttribute('title')
  expect(/样条/.test(splineReason ?? ''), '样条给出“样条曲线”禁用原因', String(splineReason))
  expect(/先转为 NURBS/.test(splineReason ?? ''), '样条提示先转为 NURBS', String(splineReason))
  expect(/没有转换命令/.test(splineReason ?? ''), '样条明确当前没有转换命令', String(splineReason))

  /* ───────── ⑩ 控制台 / 原生对话框 ───────── */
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
  '# P222 NURBS 节点插入/删除（HTTP + 文档同步 + UI）真机验收日志',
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
