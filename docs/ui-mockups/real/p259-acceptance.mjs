/**
 * P259 真机验收：**Polysurface P1 持久多重曲面对象**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p259-acceptance.mjs
 *
 * 自起演示服务（端口 5398，隔离 /tmp/p259-*，BIO_PROFILE=arch-scheme）：
 *  ① 内核 snapshot：两张 4×4 平面 chain→sew 成 brep-N，捕获 BRep 字节/
 *     2 面拓扑/边/显示网格/面积 32；单张基础曲面也能 capture；
 *  ② 文档落库：`POST /api/geo/objects` 写 `polysurface`（sf- 前缀、sources、
 *     brepBase64、topology、mesh、area、bounds、valid）；一条 undo；
 *  ③ 保存/打开：BRep/拓扑/网格/引用/id 全部保留（写真实 arch-geo.json）；
 *  ④ 还原：`/api/solid/brep/restore` 用 base64 字节还出精确 brep-N，面积/面数
 *     与捕获时一致；
 *  ⑤ 失败零写入：坏 BRep base64 422（issues 带 geo-polysurface-invalid）；
 *     snapshot 两个来源都给 400；patch 几何字段 400；restore 坏字节 422；
 *  ⑥ 客户端显示：`polySurfaceState()` 直接读文档网格（不等内核）、选择/属性、
 *     0 pageerror；
 *  ⑦ 命令：曲面页「多重曲面…」把 2 个曲面写成 polysurface 文档对象（一条 undo，
 *     sources 保留），Join/Sew 结果不再只能靠临时 brep-N；
 *  ⑧ 3dm 导出：落地三角网格并显式告警（不伪装 Rhino Brep），精确 B-Rep 仍在
 *     .bio JSON 的 brepBase64；
 *  ⑨ 回归：本脚本只做 P259；p238/p244/p257 由各自脚本独立跑。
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
const PORT = Number(process.env.BIO_P259_PORT ?? 5398)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p259-arch-data'
const WORKSPACE_DIR = '/tmp/p259-arch-workspace'
const LOG_PATH = resolve(HERE, 'p259-verify-log.txt')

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
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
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

const SQUARE_A = {
  points: [
    [0, 0, 0],
    [4, 0, 0],
    [4, 4, 0],
    [0, 4, 0],
  ],
  closed: true,
}
const SQUARE_B = {
  points: [
    [4, 0, 0],
    [8, 0, 0],
    [8, 4, 0],
    [4, 4, 0],
  ],
  closed: true,
}
const SQUARE_C = {
  points: [
    [0, 6, 0],
    [4, 6, 0],
    [4, 10, 0],
    [0, 10, 0],
  ],
  closed: true,
}

let browser = null
let page = null
let fatal = null
let server = null
let createdPolysurfaceId = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P259_PORT`)
  }
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')
  const warm = await getJson('/api/solid/status')
  expect(warm.status === 200 && warm.json?.backend === 'wasm', 'wasm 内核预热成功')

  /* ───────── ① 夹具：两条共边平面 + 一条单独平面 ───────── */
  const ids = {}
  let fixtureOk = true
  for (const [name, payload] of Object.entries({ a: SQUARE_A, b: SQUARE_B, c: SQUARE_C })) {
    const response = await postJson('/api/geo/objects', { kind: 'polyline', ...payload })
    if (response.status === 200 && typeof response.json?.id === 'string') ids[name] = response.json.id
    else {
      fixtureOk = false
      note(`FAIL 创建 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(fixtureOk, 'API 创建三条闭合折线', JSON.stringify(ids))
  const surfaces = {}
  for (const name of ['a', 'b', 'c']) {
    const response = await postJson('/api/geo/objects', {
      kind: 'planar-surface',
      boundaries: [ids[name]],
    })
    if (response.status === 200 && typeof response.json?.id === 'string') {
      surfaces[name] = response.json.id
    } else {
      fixtureOk = false
      note(`FAIL 创建曲面 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(fixtureOk, 'API 创建三张 4×4 平面', JSON.stringify(surfaces))

  /* ───────── ② 内核 capture：多面 + 单面 ───────── */
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: SQUARE_A.points,
        },
      },
      {
        type: 'surface',
        spec: {
          kind: 'planar',
          points: SQUARE_B.points,
        },
      },
      { type: 'sew', sourceCount: 2 },
    ],
  })
  expect(chain.status === 200, 'chain(2 面 + sew) 内核成功', String(chain.status))
  const brepId = chain.json?.result?.brepId
  expect(/^brep-/.test(String(brepId)), 'chain 结果进 brep-N', String(brepId))
  expect(Math.abs((chain.json?.result?.area ?? 0) - 32) < 1e-9, 'chain 面积 = 32', String(chain.json?.result?.area))

  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  expect(snapshot.status === 200, 'snapshot(brepId) 200', String(snapshot.status))
  const snap = snapshot.json ?? {}
  expect(typeof snap.brepBase64 === 'string' && snap.brepBase64.length > 0, '快照含非空 brepBase64', String(snap.brepBase64?.length))
  expect(Array.isArray(snap.topology?.faces) && snap.topology.faces.length === 2, '快照 2 张面', String(snap.topology?.faces?.length))
  expect(
    Math.abs((snap.topology?.faces?.[0]?.area ?? 0) - 16) < 1e-9 &&
      Math.abs((snap.topology?.faces?.[1]?.area ?? 0) - 16) < 1e-9,
    '每张面面积 = 16',
    JSON.stringify(snap.topology?.faces),
  )
  expect(Array.isArray(snap.topology?.edges) && snap.topology.edges.length >= 6, '快照边 ≥6', String(snap.topology?.edges?.length))
  expect(
    snap.topology?.edges?.every(
      (edge) => Array.isArray(edge.points) && edge.points.length >= 2 && Array.isArray(edge.faceIndices),
    ),
    '每条边有折线点与相邻面',
  )
  expect(snap.mesh?.triangleCount >= 4 && snap.mesh?.vertexCount >= 8, '快照显示网格非空', JSON.stringify({ t: snap.mesh?.triangleCount, v: snap.mesh?.vertexCount }))
  expect(Math.abs((snap.area ?? 0) - 32) < 1e-9, '快照面积 = 32', String(snap.area))
  expect(snap.valid === true, '快照 valid = true')
  expect(snap.topology?.solid === false, '两张开放面不是封闭实体')
  expect(
    Array.isArray(snap.bounds?.min) &&
      snap.bounds.min.every((value, index) => value === [0, 0, 0][index]) &&
      snap.bounds.max?.[0] === 8,
    '快照包围盒 = (0,0,0)~(8,4,0)',
    JSON.stringify(snap.bounds),
  )

  // surfaceId 是**内核**命名空间（surface-N），不是文档 sf-N；先用同一份
  // 平面 spec 建一张内核曲面，再 capture，证明单面也能持久化。
  const kernelSurface = await postJson('/api/geo/surface', {
    kind: 'planar',
    points: SQUARE_A.points,
  })
  expect(kernelSurface.status === 200, '建内核 surface-N（单面快照的准备）', String(kernelSurface.status))
  const kernelSurfaceId = kernelSurface.json?.surface?.surfaceId
  expect(/^surface-\d+$/.test(String(kernelSurfaceId)), '内核曲面 id 为 surface-N', String(kernelSurfaceId))
  const surfaceSnapshot = await postJson('/api/solid/brep/snapshot', { surfaceId: kernelSurfaceId })
  expect(surfaceSnapshot.status === 200, 'snapshot(surfaceId) 200', String(surfaceSnapshot.status))
  expect(surfaceSnapshot.json?.faceCount === 1, '单面快照面数 = 1', String(surfaceSnapshot.json?.faceCount))
  expect(Math.abs((surfaceSnapshot.json?.area ?? 0) - 16) < 1e-9, '单面快照面积 = 16')

  /* ───────── ③ 写入文档：polysurface = 精确 BRep + 拓扑 + 网格 ───────── */
  const beforeCreate = await getJson('/api/geo/state')
  const beforeDepth = beforeCreate.json?.history?.depth ?? 0
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [surfaces.a, surfaces.b],
    brepBase64: snap.brepBase64,
    topology: snap.topology,
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
    style: { name: 'P259 多面', color: '#4CC2FF' },
  })
  expect(created.status === 200, '写 polysurface 文档对象 200', String(created.status))
  createdPolysurfaceId = created.json?.id
  expect(/^sf-\d+$/.test(String(createdPolysurfaceId)), 'polysurface 使用 sf- 前缀', String(createdPolysurfaceId))
  expect((created.json?.history?.depth ?? -1) === beforeDepth + 1, 'polysurface = 一条 undo', String(created.json?.history?.depth))
  expect(created.json?.history?.undoLabel === '创建多重曲面', 'undo 标签 = 创建多重曲面', String(created.json?.history?.undoLabel))
  const docObject = (created.json?.document?.objects ?? []).find((object) => object.id === createdPolysurfaceId)
  expect(docObject?.kind === 'polysurface', '文档对象 kind = polysurface')
  expect(
    Array.isArray(docObject?.sources) &&
      docObject.sources.length === 2 &&
      docObject.sources.includes(surfaces.a) &&
      docObject.sources.includes(surfaces.b),
    'sources 保留两个来源曲面',
  )
  expect(docObject?.brepBase64 === snap.brepBase64, '文档保存精确 BRep 字节')
  expect(docObject?.topology?.faces?.length === 2, '文档保存 face 拓扑')
  expect(docObject?.topology?.edges?.length === snap.topology.edges.length, '文档保存 edge 拓扑')
  expect(docObject?.mesh?.triangleCount === snap.mesh.triangleCount, '文档保存显示网格')
  expect(Math.abs((docObject?.area ?? 0) - 32) < 1e-9, '文档 area = 32')
  expect(docObject?.valid === true, '文档 valid = true')
  expect(docObject?.style?.name === 'P259 多面', '文档样式保存')

  // 单面也落一个对象：证明 surface-N 结果同样能持久化。
  const singleCreated = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [surfaces.a],
    brepBase64: surfaceSnapshot.json.brepBase64,
    topology: surfaceSnapshot.json.topology,
    mesh: surfaceSnapshot.json.mesh,
    area: surfaceSnapshot.json.area,
    bounds: surfaceSnapshot.json.bounds,
    valid: surfaceSnapshot.json.valid,
  })
  expect(singleCreated.status === 200, '单面 polysurface 写入 200', String(singleCreated.status))
  const singleId = singleCreated.json?.id
  expect(/^sf-\d+$/.test(String(singleId)), '单面对象也是 sf- 前缀', String(singleId))

  /* ───────── ④ 保存 / 打开：BRep/拓扑/网格/id 都保留 ───────── */
  const saved = await postJson('/api/geo/save', {})
  expect(saved.status === 200, '保存 arch-geo.json 200', String(saved.status))
  const opened = await postJson('/api/geo/open', {})
  expect(opened.status === 200, '打开 arch-geo.json 200', String(opened.status))
  const openedObjects = opened.json?.document?.objects ?? []
  const reopened = openedObjects.find((object) => object.id === createdPolysurfaceId)
  expect(reopened?.kind === 'polysurface', '重开后 polysurface 仍在且 id 不变')
  expect(reopened?.brepBase64 === snap.brepBase64, '重开后 BRep 字节逐字节相同')
  expect(reopened?.topology?.faces?.length === 2, '重开后 face 拓扑保留')
  expect(reopened?.topology?.edges?.length === snap.topology.edges.length, '重开后 edge 拓扑保留')
  expect(reopened?.mesh?.triangleCount === snap.mesh.triangleCount, '重开后显示网格保留')
  expect(openedObjects.some((object) => object.id === singleId), '重开后单面对象保留')
  expect((opened.json?.history?.depth ?? -1) === 0, '打开后历史清空（不是靠重放）')

  /* ───────── ⑤ 精确还原：BRep 字节 → 新 brep-N ───────── */
  const restored = await postJson('/api/solid/brep/restore', {
    bytesBase64: reopened?.brepBase64 ?? snap.brepBase64,
  })
  expect(restored.status === 200, 'restore 成功', String(restored.status))
  const restoredResult = restored.json?.result ?? {}
  expect(/^brep-/.test(String(restoredResult.brepId)), 'restore 产出新 brep-N', String(restoredResult.brepId))
  expect(Math.abs((restoredResult.area ?? 0) - 32) < 1e-9, 'restore 面积 = 32', String(restoredResult.area))
  expect(restoredResult.faceCount === 2, 'restore 面数 = 2', String(restoredResult.faceCount))
  expect(restoredResult.valid === true, 'restore valid = true')
  const restoredTess = await postJson('/api/solid/brep/tessellate', {
    brepId: restoredResult.brepId,
  })
  expect(restoredTess.status === 200 && restoredTess.json?.faceCount === 2, 'restore 结果可网格化且 2 面')
  await postJson('/api/solid/brep/dispose', { brepId: restoredResult.brepId })
  await postJson('/api/solid/brep/dispose', { brepId })

  /* ───────── ⑥ 失败零写入 ───────── */
  const badBoth = await postJson('/api/solid/brep/snapshot', {
    brepId,
    surfaceId: surfaces.a,
  })
  expect(badBoth.status === 400, 'snapshot 同时给 brepId/surfaceId → 400', String(badBoth.status))
  const badBrep = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [surfaces.a],
    brepBase64: '***not-base64***',
    topology: snap.topology,
    mesh: snap.mesh,
    area: 32,
    bounds: snap.bounds,
    valid: true,
  })
  expect(badBrep.status === 422, '坏 BRep base64 → 422', String(badBrep.status))
  expect(
    Array.isArray(badBrep.json?.error?.issues) &&
      badBrep.json.error.issues.some((issue) => issue.code === 'geo-polysurface-invalid'),
    '坏 BRep 422 issues 带 geo-polysurface-invalid',
    JSON.stringify(badBrep.json?.error?.issues?.slice(0, 3)),
  )
  const stateAfterBad = await getJson('/api/geo/state')
  expect(
    (stateAfterBad.json?.document?.objects ?? []).some((object) => object.id === createdPolysurfaceId),
    '失败零写入：原 polysurface 未被破坏',
  )
  const geometryPatch = await postJson(`/api/geo/update`, {
    id: createdPolysurfaceId,
    patch: { brepBase64: 'AAAA' },
  })
  expect(geometryPatch.status === 400, 'patch 几何字段 → 400（只能改样式）', String(geometryPatch.status))
  const badRestore = await postJson('/api/solid/brep/restore', {
    bytesBase64: Buffer.from('not a brep').toString('base64'),
  })
  expect(badRestore.status === 422, 'restore 坏字节 → 422', String(badRestore.status))

  /* ───────── ⑦ 3dm 导出：网格 + 告警 ───────── */
  const exported = await postJson('/api/geo/export-3dm', {})
  expect(exported.status === 200, '3dm 导出 200', String(exported.status))
  const bytesBase64 = exported.json?.bytesBase64
  expect(typeof bytesBase64 === 'string' && bytesBase64.length > 0, '3dm 导出非空', String(bytesBase64?.length))
  const warnings = Array.isArray(exported.json?.warnings) ? exported.json.warnings : []
  expect(
    warnings.some(
      (warning) => warning.includes('多重曲面') && warning.includes('brepBase64'),
    ),
    '3dm 告警如实说明“网格可落地、精确 B-Rep 仍在 JSON”',
    warnings.filter((warning) => warning.includes('多重曲面')).join(' / '),
  )

  /* ───────── ⑧ 客户端：显示/选择/属性 ───────── */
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
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const polySurfaceState = () => page.evaluate(() => window.__cad3dGeo.polySurfaceState())
  const selectMany = (list) =>
    page.evaluate((selected) => window.__cad3dGeo.selectMany(selected), list)
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  const synced = await waitUntil(
    async () => {
      const polys = await polySurfaceState()
      return polys.length >= 2 ? polys : 0
    },
    '客户端同步 2 个 polysurface',
  )
  expect(synced.length >= 2, '客户端显示 ≥2 个 polysurface', String(synced.length))
  const firstPoly = synced.find((entry) => entry.id === createdPolysurfaceId)
  expect(firstPoly !== undefined, '客户端显示 P259 多面对象', String(createdPolysurfaceId))
  expect((firstPoly?.vertexCount ?? 0) > 0, '显示网格有顶点（不依赖内核）', String(firstPoly?.vertexCount))
  expect((firstPoly?.triangleCount ?? 0) > 0, '显示网格有三角形', String(firstPoly?.triangleCount))
  expect((firstPoly?.edgeCount ?? 0) >= 6, '显示边界线 ≥6 条', String(firstPoly?.edgeCount))
  expect(Math.abs((firstPoly?.area ?? 0) - 32) < 1e-9, '客户端面积 = 32', String(firstPoly?.area))

  await selectMany([createdPolysurfaceId])
  await wait(300)
  const selected = (await geoState()).selectedIds ?? []
  expect(selected.includes(createdPolysurfaceId), '可在客户端选中多重曲面')
  const panelText = (await page.locator('.bio-geo-panel').innerText()).trim()
  expect(panelText.includes('多重曲面'), '属性面板显示“多重曲面”')
  expect(/面数 \/ 边数/.test(panelText) && /BRep 有效/.test(panelText), '属性面板显示面/边与 BRep 有效性')
  const objectListText = (await page.locator('.bio-geo-panel').innerText()).trim()
  expect(objectListText.length > 0, '面板有内容')
  await clearToasts()
  await page.screenshot({ path: '/tmp/p259-polysurface.png' })
  note('截图 /tmp/p259-polysurface.png')

  /* ───────── ⑨ 命令：2 个曲面 → polysurface 文档对象 ───────── */
  const beforeCommandCount = (await objectsOf()).length
  await selectMany([surfaces.a, surfaces.b])
  await wait(300)
  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  await surfaceTab.first().click()
  await wait(250)
  const command = page.locator(
    '.bio-shell-ribbon-button[data-command="cad3d.surface.polysurface"]',
  )
  expect((await command.count()) > 0, '曲面页显示「多重曲面…」命令')
  expect((await command.first().getAttribute('aria-disabled')) !== 'true', '预选 2 个曲面时命令可用')
  await command.first().click()
  const commandResult = await waitUntil(async () => {
    const objects = await objectsOf()
    const found = objects.find(
      (object) =>
        object.kind === 'polysurface' &&
        object.id !== createdPolysurfaceId &&
        Array.isArray(object.sources) &&
        object.sources.includes(surfaces.a) &&
        object.sources.includes(surfaces.b),
    )
    return found ?? 0
  }, '命令写入新的 polysurface')
  expect(commandResult !== undefined, '命令创建 polysurface 文档对象', commandResult?.id)
  expect((await objectsOf()).length === beforeCommandCount + 1, '命令只新增 1 个对象（无隐藏 brep 结果）')
  expect(Math.abs((commandResult?.area ?? 0) - 32) < 1e-9, '命令结果面积 = 32', String(commandResult?.area))
  expect(commandResult?.topology?.faces?.length === 2, '命令结果 2 张面', String(commandResult?.topology?.faces?.length))
  expect(/^sf-\d+$/.test(String(commandResult?.id)), '命令结果 id 为 sf-', String(commandResult?.id))
  const afterCommandDepth = (await geoState()).history.depth
  expect(afterCommandDepth > 0, '命令写入进入撤销历史', String(afterCommandDepth))

  /* ───────── ⑩ 回归口径：P259 对象不影响旧命令 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' / '))
  const unexpected = consoleErrors.filter(
    (entry) => !entry.text.includes('Failed to load resource'),
  )
  expect(unexpected.length === 0, '0 非预期 console error', JSON.stringify(unexpected.slice(0, 3)))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' / '))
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
  note(`\nP259 验收：${pass}/${checks.length} PASS${fatal === null ? '' : '（有 FATAL）'}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  if (fatal !== null || pass !== checks.length) process.exitCode = 1
}
