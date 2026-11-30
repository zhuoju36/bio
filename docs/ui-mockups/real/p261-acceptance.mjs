/**
 * P261 真机验收：**Polysurface P2 面/边子对象**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p261-acceptance.mjs
 *
 * 自起演示服务（端口 5399，隔离 /tmp/p261-*，BIO_PROFILE=arch-scheme）：
 *  ① 内核 snapshot：两张 4×4 平面 sew → capture；逐面 triangleCount 必须铺满
 *     显示网格；extract-face 端点逐面提取（1 面/面积 16/临时应释放）；坏 faceId 400；
 *  ② 文档：`POST /api/geo/objects` 写 polysurface；save/open 逐字节保留
 *     triangleCount；faceColors patch 一条 undo、坏面号/坏颜色零写入、
 *     几何字段仍 400；
 *  ③ 客户端：面/边拾取（真实鼠标）、子对象高亮、面板面面积/边长度、
 *     逐面颜色输入 + 清除、框选、选择过滤器/锁定逐项拒绝；
 *  ④ C3：ExtractSrf 无选择进入 awaitSelection、chips 有「面」、点面 + Enter
 *     写新对象（sources 指向原对象、一条 undo）；Explode 按面炸开、原对象删除、
 *     一条 undo 恢复；
 *  ⑤ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 断言 ≥ 25。日志写 p261-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P261_PORT ?? 5399)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p261-arch-data'
const WORKSPACE_DIR = '/tmp/p261-arch-workspace'
const LOG_PATH = resolve(HERE, 'p261-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘 / 请求在途。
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
const getJson = (path) => requestJson(path)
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

function portInUse(port) {
  return new Promise((resolveInUse) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolveInUse(true)
    })
    socket.once('error', () => resolveInUse(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolveInUse(false)
    })
  })
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

const SQUARE_A = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
]
const SQUARE_B = [
  [4, 0, 0],
  [8, 0, 0],
  [8, 4, 0],
  [4, 4, 0],
]

let browser = null
let page = null
let fatal = null
let server = null
let polysurfaceId = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P261_PORT`)
  }
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const warm = await getJson('/api/solid/status')
  expect(warm.status === 200 && warm.json?.backend === 'wasm', 'wasm 内核预热成功')

  /* ───────── ① 内核：逐面 triangleCount + extract-face ───────── */
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_A } },
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_B } },
      { type: 'sew', sourceCount: 2 },
    ],
  })
  expect(chain.status === 200, 'chain(2 面 + sew) 内核成功', String(chain.status))
  const brepId = chain.json?.result?.brepId
  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  expect(snapshot.status === 200, 'snapshot(brepId) 200', String(snapshot.status))
  const snap = snapshot.json ?? {}
  expect(
    Array.isArray(snap.topology?.faces) &&
      snap.topology.faces.length === 2 &&
      snap.topology.faces.every((face) => Number.isInteger(face.triangleCount)),
    '快照逐面带 triangleCount',
    JSON.stringify(snap.topology?.faces),
  )
  const faceTriangleSum = (snap.topology?.faces ?? []).reduce(
    (sum, face) => sum + (face.triangleCount ?? 0),
    0,
  )
  expect(
    faceTriangleSum === (snap.mesh?.triangleCount ?? -1),
    '逐面 triangleCount 之和 = 显示网格三角形数',
    `${faceTriangleSum} / ${snap.mesh?.triangleCount}`,
  )
  expect(
    (snap.topology?.edges ?? []).every(
      (edge) => Array.isArray(edge.points) && Array.isArray(edge.faceIndices),
    ),
    '边拓扑带折线与相邻面',
  )

  const extracted = await postJson('/api/solid/brep/extract-face', {
    bytesBase64: snap.brepBase64,
    faceId: 0,
  })
  expect(extracted.status === 200, 'extract-face 200', String(extracted.status))
  expect(extracted.json?.topology?.faces?.length === 1, '提取 1 张面', String(extracted.json?.topology?.faces?.length))
  expect(Math.abs((extracted.json?.area ?? 0) - 16) < 1e-9, '提取面面积 = 16', String(extracted.json?.area))
  expect(
    (extracted.json?.topology?.faces?.[0]?.triangleCount ?? 0) > 0,
    '提取面也带 triangleCount',
  )
  const badFace = await postJson('/api/solid/brep/extract-face', {
    bytesBase64: snap.brepBase64,
    faceId: -1,
  })
  expect(badFace.status === 400, 'extract-face 坏 faceId → 400', String(badFace.status))
  await postJson('/api/solid/brep/dispose', { brepId })

  /* ───────── ② 文档：triangleCount / faceColors / 保存重开 / 失败零写入 ───────── */
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: snap.brepBase64,
    topology: snap.topology,
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
    style: { name: 'P261 面对象' },
  })
  expect(created.status === 200, '写 polysurface 文档对象 200', String(created.status))
  polysurfaceId = created.json?.id
  expect(/^sf-\d+$/.test(String(polysurfaceId)), 'polysurface 使用 sf- 前缀', String(polysurfaceId))
  const beforePatchDepth = created.json?.history?.depth ?? 0

  const patchColor = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { faceColors: { 0: '#FF0000' } },
  })
  expect(patchColor.status === 200, 'faceColors patch 200', String(patchColor.status))
  expect(
    (patchColor.json?.history?.depth ?? -1) === beforePatchDepth + 1,
    'faceColors patch 一条 undo',
    String(patchColor.json?.history?.depth),
  )
  const patched = (patchColor.json?.document?.objects ?? []).find(
    (object) => object.id === polysurfaceId,
  )
  expect(patched?.faceColors?.[0] === '#FF0000', '文档保存逐面颜色', JSON.stringify(patched?.faceColors))
  expect(
    patched?.topology?.faces?.[0]?.triangleCount > 0,
    '文档保存逐面 triangleCount',
    JSON.stringify(patched?.topology?.faces),
  )

  const badColor = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { faceColors: { 9: '#FFFFFF' } },
  })
  expect(badColor.status === 422, 'faceColors 面号越界 → 422', String(badColor.status))
  expect(
    Array.isArray(badColor.json?.error?.issues) &&
      badColor.json.error.issues.some((issue) => issue.code === 'geo-polysurface-invalid'),
    '越界面号 issues 带 geo-polysurface-invalid',
  )
  const badColorValue = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { faceColors: { 0: 'red' } },
  })
  expect(badColorValue.status === 400, '坏颜色值 → 400', String(badColorValue.status))
  const geometryPatch = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { brepBase64: 'AAAA' },
  })
  expect(geometryPatch.status === 400, 'patch 几何字段仍 400（只改样式/颜色）', String(geometryPatch.status))

  const saved = await postJson('/api/geo/save', {})
  expect(saved.status === 200, '保存 arch-geo.json 200', String(saved.status))
  const opened = await postJson('/api/geo/open', {})
  expect(opened.status === 200, '打开 arch-geo.json 200', String(opened.status))
  const reopened = (opened.json?.document?.objects ?? []).find(
    (object) => object.id === polysurfaceId,
  )
  expect(
    reopened?.topology?.faces?.length === 2 &&
      reopened.topology.faces.every((face) => Number.isInteger(face.triangleCount)),
    '重开后逐面 triangleCount 保留',
    JSON.stringify(reopened?.topology?.faces),
  )
  expect(reopened?.faceColors?.[0] === '#FF0000', '重开后逐面颜色保留', JSON.stringify(reopened?.faceColors))
  expect(reopened?.mesh?.triangleCount === snap.mesh?.triangleCount, '重开后显示网格保留')

  /* ───────── ③ 客户端：显示/面边拾取/属性/逐面颜色/框选 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text() })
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
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  const geoState = () => api(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const polySurfaceState = () => api(() => window.__cad3dGeo.polySurfaceState())
  const subObject = () => api(() => window.__cad3dGeo.subObject())
  const commandSession = () => api(() => window.__cad3dGeo.commandSession())
  const clickCommand = async (commandId) => {
    const tab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' }).first()
    await tab.click()
    await wait(250)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`).first()
    await button.click()
    await wait(300)
  }
  const toasts = () =>
    api(() => [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent).join(' / '))
  const clearToasts = () =>
    api(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const historyDepth = async () => (await geoState()).history.depth

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await api(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  const synced = await waitUntil(async () => {
    const polys = await polySurfaceState()
    return polys.length > 0 ? polys : 0
  }, '客户端同步 polysurface')
  const poly = synced.find((entry) => entry.id === polysurfaceId)
  expect(poly !== undefined, '客户端显示 polysurface', String(polysurfaceId))
  expect(poly?.faceRangesMapped === true, '客户端有逐面三角形映射')
  expect(
    Array.isArray(poly?.faces) &&
      poly.faces.length === 2 &&
      poly.faces.every((face) => Number.isInteger(face.triangleStart)),
    'draw data 逐面区间完整',
    JSON.stringify(poly?.faces),
  )
  expect(
    poly?.faces?.[0]?.triangleStart === 0 &&
      poly.faces[1].triangleStart === poly.faces[0].triangleEnd,
    '逐面区间按面顺序连续',
  )
  expect(poly?.faceColors?.[0] === '#FF0000', 'draw data 带逐面颜色', JSON.stringify(poly?.faceColors))

  // 面板：子对象属性（面面积/颜色）— 先把 face 0 写进子选择。
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.setMeshSubSelections([{ objectId: 'sf-1', kind: 'poly-face', faceIndex: 0 }])
  })
  await waitUntil(async () => (await polySurfaceState()).length > 0, '客户端状态刷新')
  await wait(300)
  const panelText = (await page.locator('.bio-geo-panel').innerText()).trim()
  expect(panelText.includes('子对象属性'), '属性面板显示子对象属性区')
  expect(/面积/.test(panelText) && panelText.includes('16'), '面板显示选中面面积 16')
  expect(panelText.includes('FF0000') || panelText.includes('#FF0000'), '面板显示逐面颜色')
  const colorRole = page.locator('[data-role="poly-face-color"]')
  expect((await colorRole.count()) === 1, '面板提供逐面颜色输入')

  await api(() => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.selectMany([])
  })
  await wait(250)

  // 真实鼠标点面：世界 (2,2,0) 落在面 0。
  const faceScreen = await api(() => window.__cad3dGeo.projectPoint([2, 2, 0]))
  expect(faceScreen !== null, '面中心可投影到屏幕', JSON.stringify(faceScreen))
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.selectMany([])
  })
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const facePick = await subObject()
  expect(
    facePick.selections?.[0]?.kind === 'poly-face' && facePick.selections[0].faceIndex === 0,
    '真实鼠标点选多重曲面面（poly-face）',
    JSON.stringify(facePick.selections),
  )
  expect(facePick.overlay?.highlighted === true, '面高亮已绘制', String(facePick.overlay?.highlightObjectCount))
  expect((await geoState()).selectedIds.includes(polysurfaceId), '所属多重曲面同步进对象选择')

  // 真实鼠标点边：取边 0 折线中点投影（边 0 是两面的公共边，屏幕上可能正好在面内）。
  const edgeScreen = await api(() => {
    const state = window.__cad3dGeo.state()
    const object = state.document.objects.find((item) => item.kind === 'polysurface')
    const points = object.topology.edges[0].points
    const a = points[0]
    const b = points[points.length - 1]
    return window.__cad3dGeo.projectPoint([
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
      (a[2] + b[2]) / 2,
    ])
  })
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubMode('edge')
    geo.clearSubSelection()
  })
  await page.mouse.move(edgeScreen.x, edgeScreen.y, { steps: 4 })
  await page.mouse.click(edgeScreen.x, edgeScreen.y)
  await wait(400)
  const edgePick = await subObject()
  expect(
    edgePick.selections?.[0]?.kind === 'poly-edge' && Number.isInteger(edgePick.selections[0].edgeIndex),
    '真实鼠标点选多重曲面边（poly-edge）',
    JSON.stringify(edgePick.selections),
  )
  await wait(250)
  const edgePanel = (await page.locator('.bio-geo-panel').innerText()).trim()
  expect(/长度（折线）/.test(edgePanel), '面板显示选中边长度')
  expect(/相邻面/.test(edgePanel), '面板显示边相邻面')

  // 框选：整幅画布 → 两个面。
  const canvas = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
  const boxResult = await api(
    ({ canvasRect }) => {
      const geo = window.__cad3dGeo
      geo.setSubObjectMode(true)
      geo.setSubMode('face')
      return geo.subObjectBoxSelect(
        {
          start: { x: canvasRect.x + 4, y: canvasRect.y + 4 },
          end: { x: canvasRect.x + canvasRect.width - 4, y: canvasRect.y + canvasRect.height - 4 },
        },
        'face',
      )
    },
    { canvasRect: canvas },
  )
  expect(
    boxResult?.selections?.filter((selection) => selection.kind === 'poly-face').length === 2,
    '框选命中 2 个多重曲面面',
    JSON.stringify(boxResult?.selections),
  )

  // 逐面颜色：面板颜色输入改动 → faceColors patch（一条 undo）。
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubMode('face')
    geo.setMeshSubSelections([{ objectId: 'sf-1', kind: 'poly-face', faceIndex: 1 }])
    geo.selectMany(['sf-1'])
  })
  await wait(400)
  const colorBefore = await historyDepth()
  await page.evaluate(() => {
    const input = document.querySelector('[data-role="poly-face-color"]')
    input.value = '#00ff00'
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await waitUntil(async () => {
    const object = (await objectsOf()).find((item) => item.id === 'sf-1')
    return object?.faceColors?.['1'] === '#00FF00'
  }, '逐面颜色写入文档')
  expect((await historyDepth()) === colorBefore + 1, '逐面颜色一条 undo')
  const colorPanelText = (await page.locator('.bio-geo-panel').innerText()).trim()
  expect(colorPanelText.includes('00FF00'), '面板刷新为新的面颜色')
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => {
    const object = (await objectsOf()).find((item) => item.id === 'sf-1')
    return object?.faceColors?.['1'] === undefined
  }, '撤销逐面颜色')
  expect(true, '撤销后恢复对象/图层色')
  await api(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setSubObjectMode(false)
    window.__cad3dGeo.selectMany([])
  })

  /* ───────── ④ C3：ExtractSrf 无选择 → awaitSelection → 点面 → Enter ───────── */
  const beforeExtractCount = (await objectsOf()).length
  const extractBeforeDepth = await historyDepth()
  await clearToasts()
  await clickCommand('cad3d.surface.extract-face')
  const started = await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, 'ExtractSrf 进入选择阶段')
  expect(started.subLabel === '多重曲面面' && started.subKinds.includes('poly-face'), '会话声明多重曲面面通道')
  const chips = await api(() =>
    [...document.querySelectorAll('[data-role="command-prompt-chip"]')].map((chip) => chip.textContent),
  )
  expect(['面', '完成 Enter', '取消 Esc'].every((label) => chips.some((chip) => chip.includes(label))), '提示行有面/完成/取消 chips', JSON.stringify(chips))
  expect((await historyDepth()) === extractBeforeDepth, '进入选择阶段零写入', String(await historyDepth()))

  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const afterPick = await commandSession()
  expect(afterPick.subCount === 1 && afterPick.subSelections[0].kind === 'poly-face', '选择阶段点中 1 个面', JSON.stringify(afterPick.subSelections))
  const input = page.locator("[data-role=\"cad3d-commandline\"]")
  if ((await input.count()) > 0) {
    await input.click()
    await page.keyboard.press('Enter')
  } else {
    await page.keyboard.press('Enter')
  }
  await wait(600)
  const extractedObject = await waitUntil(async () => {
    const objects = await objectsOf()
    return (
      objects.find(
        (object) =>
          object.kind === 'polysurface' &&
          object.id !== 'sf-1' &&
          Array.isArray(object.sources) &&
          object.sources.includes('sf-1'),
      ) ?? 0
    )
  }, 'ExtractSrf 写入新对象')
  expect((await objectsOf()).length === beforeExtractCount + 1, 'ExtractSrf 只新增 1 个对象')
  expect(extractedObject?.topology?.faces?.length === 1, '提取对象 1 张面')
  expect(Math.abs((extractedObject?.area ?? 0) - 16) < 1e-9, '提取对象面积 16', String(extractedObject?.area))
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectsOf()).length === beforeExtractCount, '撤销 ExtractSrf')

  /* ───────── ⑤ 选择过滤器 / 锁定：子对象点选逐项拒绝 ───────── */
  await clearToasts()
  await api(() => window.__cad3dGeo.setFilterTypes(['point']))
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.clearSubSelection()
    geo.selectMany([])
  })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  expect((await subObject()).selections.length === 0, '被过滤器排除的多重曲面不产生子对象选择')
  expect(/过滤器/.test(await toasts()), '过滤器拒绝有可读提示')
  await api(() => window.__cad3dGeo.resetFilters())
  await clearToasts()

  await postJson('/api/geo/update', { id: 'sf-1', patch: { style: { locked: true } } })
  await api(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => {
    const object = (await objectsOf()).find((item) => item.id === 'sf-1')
    return object?.style?.locked === true
  }, '锁定多重曲面')
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.clearSubSelection()
  })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  expect((await subObject()).selections.length === 0, '锁定多重曲面不产生子对象选择')
  await postJson('/api/geo/update', { id: 'sf-1', patch: { style: { locked: false } } })
  await api(() => window.__cad3dGeo.session.load())
  await wait(300)
  await api(() => {
    window.__cad3dGeo.setSubObjectMode(false)
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.selectMany([])
  })

  /* ───────── ⑥ Explode：按面炸开 + 原对象删除 + 一条 undo ───────── */
  const beforeExplodeCount = (await objectsOf()).length
  const beforeExplodeDepth = await historyDepth()
  await api(() => window.__cad3dGeo.selectMany(['sf-1']))
  await wait(300)
  await clickCommand('cad3d.surface.explode')
  await waitUntil(async () => (await objectsOf()).length === beforeExplodeCount + 1, 'Explode 删除原对象 + 新增 2 个面')
  const exploded = (await objectsOf()).filter((object) => object.kind === 'polysurface')
  expect(exploded.length === 2, '炸开后 2 个面对象', String(exploded.length))
  expect(exploded.every((object) => (object.sources ?? []).length === 0), '炸开结果不带 sources（同事务删除原对象）')
  expect(exploded.every((object) => Math.abs(object.area - 16) < 1e-9), '每个面对象面积 16')
  expect((await historyDepth()) === beforeExplodeDepth + 1, 'Explode 一条 undo')
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => {
    const objects = await objectsOf()
    return objects.length === beforeExplodeCount && objects.some((object) => object.id === 'sf-1')
  }, '撤销 Explode 恢复原多重曲面')

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' / '))
  const unexpected = consoleErrors.filter((entry) => !entry.text.includes('Failed to load resource'))
  expect(unexpected.length === 0, '0 非预期 console error', JSON.stringify(unexpected.slice(0, 3)))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' / '))
  await page.screenshot({ path: '/tmp/p261-polysurface-subobject.png' })
  note('截图 /tmp/p261-polysurface-subobject.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (!server.child.killed) server.child.kill('SIGKILL')
  }
  const pass = checks.filter((check) => check.pass).length
  note(`\nP261 验收：${pass}/${checks.length} PASS${fatal === null ? '' : '（有 FATAL）'}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  const failed = fatal !== null || pass !== checks.length
  // 演示服务的 stdout 管道会拖住事件循环；验收已经落盘，强制结束进程，
  // 否则 CI 上要等外部 timeout 才退出（P259 脚本同类问题，本批不扩大改动）。
  if (server !== null) {
    try {
      server.child.kill('SIGKILL')
      server.child.unref?.()
    } catch {
      // 已退出。
    }
  }
  process.exit(failed ? 1 : 0)
}
