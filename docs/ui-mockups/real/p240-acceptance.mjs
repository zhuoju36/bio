/**
 * P240 真机验收：网格子对象 M0（顶点 / 边 / 面选择 + 面板统计 + 命令会话）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p240-acceptance.mjs
 *
 * 自起演示服务（端口 5292，隔离 /tmp/p240-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个网格：闭合立方体（ms-1）、开口四边形（ms-2，4 条边界边）、
 *     三个三角形共享一条边（ms-3，1 条非流形边）；另造直线 cv-1、闭合折线
 *     cv-2 + 平面曲面 sf-1 验证曲线/曲面选择不受子对象模式影响；
 *  ② 面板统计：顶点/边/三角/边界边/非流形边/体积/面积/包围盒；内核 measure
 *     就绪后面积仍一致；
 *  ③ 命令会话 `mesh.select-mode vertex|edge|face`：dock 提示/选项行、状态栏
 *     文案、切档清空旧选择；
 *  ④ 三档选择：真实鼠标点击（顶点/边/面）、Shift 追加、Ctrl 切换、Esc 清空、
 *     真实鼠标框选（屏幕矩形内顶点/边中心/面重心）；
 *  ⑤ 选择过滤器排除网格 → 子对象不选；隐藏/锁定网格 → 不画/不选；曲线/曲面
 *     在子对象模式下仍按普通对象选中；
 *  ⑥ 面板「边界边/非流形边」点击 → 视口高亮对应边；闭合网格的边界边不可点；
 *  ⑦ `meshEditSelection()` 给 M1 Weld/清理按对象分组索引；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p240-01…05。
 *
 * 断言 ≥ 25。日志写 p240-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P240_PORT ?? 5292)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p240-arch-data'
const WORKSPACE_DIR = '/tmp/p240-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p240-verify-log.txt')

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

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

/** 网格 → 文档 base64 字段（小端 Float32/Uint32，与 bio-geo 契约一致）。 */
function encodeMesh(positions, indices) {
  const positionBytes = Buffer.alloc(positions.length * 4)
  positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(indices.length * 4)
  indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  }
}

/** 单位立方体：8 顶点 / 12 三角 / 18 边（闭合、体积 1、面积 6）。 */
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
  0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
]
const CUBE_INDICES = [
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

/** 开口四边形：4 顶点 / 2 三角 / 5 边（4 条边界边）。 */
const QUAD_POSITIONS = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]
const QUAD_INDICES = [0, 1, 2, 0, 2, 3]

/** 三个三角形共享边 0-1 → 1 条非流形边、6 条边界边、7 条边。 */
const NON_MANIFOLD_POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0]
const NON_MANIFOLD_INDICES = [0, 1, 2, 0, 1, 3, 0, 1, 4]

/** 顶点候选（页面坐标系由页面相机投影）。 */
const CUBE_VERTICES = Array.from({ length: CUBE_POSITIONS.length / 3 }, (_, index) => [
  CUBE_POSITIONS[index * 3],
  CUBE_POSITIONS[index * 3 + 1],
  CUBE_POSITIONS[index * 3 + 2],
])

/** 与拓扑模块同口径的去重边列表（取首次出现顺序），用于挑一条可拾取的边。 */
function uniqueEdges(indices) {
  const seen = new Set()
  const edges = []
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const triangle = [indices[index], indices[index + 1], indices[index + 2]]
    for (let offset = 0; offset < 3; offset += 1) {
      const a = triangle[offset]
      const b = triangle[(offset + 1) % 3]
      if (a === b) continue
      const low = Math.min(a, b)
      const high = Math.max(a, b)
      const key = `${low}:${high}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ low, high })
    }
  }
  return edges
}

const CUBE_EDGE_MIDPOINTS = uniqueEdges(CUBE_INDICES).map((edge) => {
  const a = CUBE_VERTICES[edge.low]
  const b = CUBE_VERTICES[edge.high]
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
})

const CUBE_FACE_CENTROIDS = Array.from({ length: CUBE_INDICES.length / 3 }, (_, triangle) => {
  const [ia, ib, ic] = [CUBE_INDICES[triangle * 3], CUBE_INDICES[triangle * 3 + 1], CUBE_INDICES[triangle * 3 + 2]]
  const a = CUBE_VERTICES[ia]
  const b = CUBE_VERTICES[ib]
  const c = CUBE_VERTICES[ic]
  return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]
})

const query = (selector) => page.locator(selector)

let browser = null
let page = null
let server = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  /* ───────── ① API 造网格 + 曲线/曲面夹具 ───────── */
  const createdCube = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(CUBE_POSITIONS, CUBE_INDICES),
  })
  expect(
    createdCube.status === 200 && createdCube.json?.ok === true,
    'API 创建闭合立方体网格 ms-1',
    createdCube.text.slice(0, 160),
  )
  const createdQuad = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(
      QUAD_POSITIONS.map((value, index) => (index % 3 === 0 ? value + 3 : value)),
      QUAD_INDICES,
    ),
  })
  expect(
    createdQuad.status === 200 && createdQuad.json?.ok === true,
    'API 创建开口四边形网格 ms-2（4 条边界边）',
    createdQuad.text.slice(0, 160),
  )
  const createdNonManifold = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(
      NON_MANIFOLD_POSITIONS.map((value, index) => (index % 3 === 0 ? value + 6 : value)),
      NON_MANIFOLD_INDICES,
    ),
  })
  expect(
    createdNonManifold.status === 200 && createdNonManifold.json?.ok === true,
    'API 创建非流形网格 ms-3（1 条非流形边）',
    createdNonManifold.text.slice(0, 160),
  )

  const createdLine = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [5, -5, 0],
    end: [5, -5, 3],
  })
  expect(createdLine.status === 200 && createdLine.json?.ok === true, 'API 创建直线 cv-1', createdLine.text.slice(0, 120))
  const createdPolyline = await postJson('/api/geo/objects', {
    kind: 'polyline',
    points: [
      [-5, -5, 0],
      [-4, -5, 0],
      [-4, -4, 0],
      [-5, -4, 0],
    ],
    closed: true,
  })
  expect(createdPolyline.status === 200 && createdPolyline.json?.ok === true, 'API 创建闭合折线 cv-2', createdPolyline.text.slice(0, 120))
  const createdSurface = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: ['cv-2'],
  })
  expect(createdSurface.status === 200 && createdSurface.json?.ok === true, 'API 创建平面曲面 sf-1', createdSurface.text.slice(0, 160))

  /* ───────── ② 页面 / 文档 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true, '几何文档加载')
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) === 6,
    '文档同步 6 个对象',
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () =>
    page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const subObject = () => page.evaluate(() => window.__cad3dGeo.subObject())
  const subObjectText = async () => (await subObject()).text
  const meshState = () => page.evaluate(() => window.__cad3dGeo.meshState())
  const meshEdgeHighlight = () => page.evaluate(() => window.__cad3dGeo.meshEdgeHighlight())
  const propsText = async () =>
    (await query('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const statusItemsText = async () =>
    (await query('.bio-status-items').innerText()).replace(/\n/g, ' | ')
  const toasts = async () => (await query('.bio-toast').allInnerTexts()).join(' | ')
  const historyText = async () => (await query('[data-role="command-history"]').innerText())
  const commandInput = () => query('[data-role="cad3d-commandline"]')
  const prompt = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const selectObject = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const clearSelection = () => page.evaluate(() => window.__cad3dGeo.clearSubSelection())
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  async function typeCommand(text) {
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(250)
  }
  async function focusCanvas() {
    await page.locator('canvas.bio-cad3d-canvas').focus()
    await wait(60)
  }
  async function findPick(kind, objectId, candidates) {
    return page.evaluate(
      ({ kind, objectId, candidates }) => {
        const api = window.__cad3dGeo
        for (const point of candidates) {
          const screen = api.projectPoint(point)
          if (screen === null) continue
          const hit = api.pickMeshSubObjectAt(screen.x, screen.y, kind, objectId)
          if (hit !== null) return { screen, hit }
        }
        return null
      },
      { kind, objectId, candidates },
    )
  }
  /**
   * 顶点拾取要确认命中的就是候选顶点：背面顶点的投影可能落到前面三角形上，
   * 拾取会返回前面的顶点；验收按“候选索引 === 命中索引”挑，才能真实点到它。
   */
  async function findVertexPick(objectId, excludeIndex = -1) {
    return page.evaluate(
      ({ objectId, vertices, excludeIndex }) => {
        const api = window.__cad3dGeo
        // 顶点正好在剪影上时射线与三角形相切，探针能中、真实点击可能擦边。
        // 沿“顶点 → 立方体中心”方向向内偏移 6/10px：射线落在三角形内部，
        // 同时仍在 12px 拾取阈值内；再用 pickAt 复核一次（真实点击走这条优先级）。
        const center = api.projectPoint([0.5, 0.5, 0.5])
        if (center === null) return null
        for (let index = 0; index < vertices.length; index += 1) {
          if (index === excludeIndex) continue
          const base = api.projectPoint(vertices[index])
          if (base === null) continue
          const dx = center.x - base.x
          const dy = center.y - base.y
          const length = Math.hypot(dx, dy)
          if (!(length > 0)) continue
          for (const distance of [6, 10]) {
            const screen = {
              x: base.x + (dx / length) * distance,
              y: base.y + (dy / length) * distance,
            }
            const hit = api.pickMeshSubObjectAt(screen.x, screen.y, 'vertex', objectId)
            const objectHit = api.pickAt(screen.x, screen.y)
            if (
              hit !== null &&
              hit.vertexIndex === index &&
              objectHit !== null &&
              objectHit.id === objectId
            ) {
              return { screen, hit, index }
            }
          }
        }
        return null
      },
      { objectId, vertices: CUBE_VERTICES, excludeIndex },
    )
  }
  /**
   * 真实鼠标框选：矩形取立方体投影包围盒 ±14px（而不是整块画布），
   * 否则 ms-2/ms-3 的顶点也会被框进来；同时避免把拖拽结束点落到 dock 上。
   */
  async function boxSelect(kind) {
    const canvas = await query('canvas.bio-cad3d-canvas').boundingBox()
    const bounds = await page.evaluate((vertices) => {
      const api = window.__cad3dGeo
      const screens = vertices.map((point) => api.projectPoint(point)).filter(Boolean)
      if (screens.length === 0) return null
      return {
        minX: Math.min(...screens.map((screen) => screen.x)),
        maxX: Math.max(...screens.map((screen) => screen.x)),
        minY: Math.min(...screens.map((screen) => screen.y)),
        maxY: Math.max(...screens.map((screen) => screen.y)),
      }
    }, CUBE_VERTICES)
    if (bounds === null) throw new Error('立方体投影包围盒为空')
    const pad = 14
    const start = {
      x: Math.max(canvas.x + 4, bounds.minX - pad),
      y: Math.max(canvas.y + 4, bounds.minY - pad),
    }
    const end = {
      x: Math.min(canvas.x + canvas.width - 4, bounds.maxX + pad),
      y: Math.min(canvas.y + canvas.height - 4, bounds.maxY + pad),
    }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 6 })
    await page.mouse.up()
    await wait(300)
    return subObject()
  }
  async function setDocumentStyle(id, style) {
    const response = await postJson('/api/geo/update', { id, patch: { style } })
    if (response.status !== 200) throw new Error(`样式更新失败 ${id}: ${response.text}`)
    await page.evaluate(() => window.__cad3dGeo.session.load())
    await waitUntil(
      async () => {
        const object = (await docObjects()).find((entry) => entry.id === id)
        return JSON.stringify(object?.style ?? {}) === JSON.stringify(style) ||
          (style.visible !== undefined && object?.style?.visible === style.visible) ||
          (style.locked !== undefined && object?.style?.locked === style.locked)
      },
      `文档样式刷新 ${id}`,
    )
  }

  expect(
    (await docObjects()).filter((object) => object.kind === 'mesh').length === 3,
    'UI 文档含 3 个网格（ms-1/ms-2/ms-3）',
  )
  expect(
    (await page.locator('[data-geo-id="ms-1"]').count()) === 1,
    '对象列表出现网格行 ms-1',
  )

  /* ───────── ③ 面板统计 + 内核 measure ───────── */
  await selectObject('ms-1')
  await waitUntil(async () => (await state()).selectedId === 'ms-1', '选中 ms-1')
  let props = await propsText()
  expect(/顶点\s*\|\s*8 个/.test(props), '面板顶点 8 个', props)
  expect(/边\s*\|\s*18 条/.test(props), '面板边 18 条', props)
  expect(/三角\s*\|\s*12 个/.test(props), '面板三角 12 个', props)
  expect(/边界边\s*\|\s*0 条/.test(props), '面板边界边 0 条', props)
  expect(/非流形边\s*\|\s*0 条/.test(props), '面板非流形边 0 条', props)
  expect(/体积\s*\|\s*1\.000 m³/.test(props), '面板体积 1.000 m³', props)
  expect(/面积\s*\|\s*6\.000 m²/.test(props), '面板面积 6.000 m²（客户端离散）', props)
  expect(/包围盒\s*\|/.test(props), '面板显示包围盒', props)
  expect(
    (await query('[data-role="mesh-boundary-edges"]').getAttribute('class'))?.includes('is-action') !== true,
    '闭合网格的边界边不可点击',
  )

  await page.evaluate(async () => {
    await window.__cad3dGeo.meshSession.measureObject('ms-1')
  })
  const measured = (await meshState()).find((record) => record.objectId === 'ms-1')
  expect(
    Math.abs(measured?.measure?.volume - 1) < 1e-6 && Math.abs(measured?.measure?.area - 6) < 1e-6,
    '内核 measure 复用：体积 1 / 面积 6',
    JSON.stringify(measured?.measure),
  )
  props = await propsText()
  expect(/面积\s*\|\s*6\.000 m²/.test(props), '内核面积就绪后面板仍为 6.000 m²', props)

  /* ───────── ④ 命令会话：mesh.select-mode ───────── */
  await typeCommand('?mesh.select-mode')
  expect(
    (await historyText()).includes('mesh.select-mode vertex|edge|face'),
    '?mesh.select-mode 帮助列出用法',
    (await historyText()).slice(-160),
  )
  await typeCommand('mesh.select-mode')
  const promptState = await prompt()
  expect(
    promptState?.custom !== null && promptState.custom.options.length === 3,
    'mesh.select-mode 打开 dock 提示/选项行（3 个选项）',
    JSON.stringify(promptState?.custom ?? null),
  )
  expect(
    promptState.custom.options.map((option) => option.label).join(',') === '顶点,边,面',
    'dock 选项依次为 顶点/边/面',
    JSON.stringify(promptState.custom.options),
  )
  await typeCommand('mesh.select-mode vertex')
  let sub = await subObject()
  expect(sub.mode === true && sub.subMode === 'vertex', '命令切到顶点档并打开子对象模式', JSON.stringify(sub))
  expect((await subObjectText()) === '子对象：顶点 0 个', '状态文案「顶点 0 个」', await subObjectText())
  expect((await statusItemsText()).includes('子对象'), '状态栏出现子对象计数', await statusItemsText())

  /* ───────── ⑤ 顶点：真实点击 / Shift 追加 / Ctrl 切换 / Esc ───────── */
  const vertexPick = await findVertexPick('ms-1')
  expect(vertexPick !== null, '找到一个屏幕上可拾取的立方体顶点', JSON.stringify(vertexPick?.screen ?? null))
  await page.mouse.click(vertexPick.screen.x, vertexPick.screen.y)
  await wait(250)
  sub = await subObject()
  expect(sub.count === 1 && sub.selections[0]?.kind === 'mesh-vertex', '单击选中 1 个顶点', JSON.stringify(sub.selections))
  expect(sub.overlay?.highlighted === true && sub.overlay?.counts?.vertex === 1, '视口画出顶点高亮', JSON.stringify(sub.overlay))

  const secondVertexPick = await findVertexPick('ms-1', vertexPick.index)
  expect(secondVertexPick !== null, '找到第二个可拾取顶点', JSON.stringify(secondVertexPick?.screen ?? null))
  await page.keyboard.down('Shift')
  await page.mouse.click(secondVertexPick.screen.x, secondVertexPick.screen.y)
  await page.keyboard.up('Shift')
  await wait(250)
  sub = await subObject()
  expect(sub.count === 2, 'Shift 追加到 2 个顶点', String(sub.count))
  expect((await subObjectText()).includes('2 个'), '状态文案显示 2 个', await subObjectText())

  await page.keyboard.down('Control')
  await page.mouse.click(vertexPick.screen.x, vertexPick.screen.y)
  await page.keyboard.up('Control')
  await wait(250)
  sub = await subObject()
  expect(sub.count === 1, 'Ctrl 点击切换掉已选顶点（剩 1）', String(sub.count))

  await focusCanvas()
  await page.keyboard.press('Escape')
  await wait(250)
  expect((await subObject()).count === 0, 'Esc 清空子对象选择', String((await subObject()).count))

  await screenshot('p240-01-vertex-pick.png')

  /* ───────── ⑥ 顶点框选 + 状态栏计数 + M1 索引 ───────── */
  sub = await boxSelect('vertex')
  expect(sub.count === 8, '框选整个立方体：8 个顶点', String(sub.count))
  expect((await statusItemsText()).includes('8 个'), '状态栏显示顶点计数 8 个', await statusItemsText())
  expect(
    sub.overlay?.counts?.vertex === 8 && sub.overlay?.highlighted === true,
    '框选后视口顶点高亮 8 个',
    JSON.stringify(sub.overlay),
  )
  const editTarget = await page.evaluate(() => window.__cad3dGeo.meshEditSelection())
  expect(
    editTarget.count === 8 &&
      editTarget.objectIds.join(',') === 'ms-1' &&
      editTarget.byObject[0]?.vertexIndices.length === 8,
    'meshEditSelection 给 M1 按对象分组的 8 个顶点索引',
    JSON.stringify(editTarget),
  )

  /* ───────── ⑦ 边：切档清空、点击、框选 ───────── */
  await typeCommand('mesh.select-mode edge')
  sub = await subObject()
  expect(sub.subMode === 'edge' && sub.count === 0, '切到边档并清空顶点选择', JSON.stringify(sub))
  const edgePick = await findPick('edge', 'ms-1', CUBE_EDGE_MIDPOINTS)
  expect(edgePick !== null, '找到一个可拾取的边中点', JSON.stringify(edgePick?.screen ?? null))
  await page.mouse.click(edgePick.screen.x, edgePick.screen.y)
  await wait(250)
  sub = await subObject()
  expect(sub.count === 1 && sub.selections[0]?.kind === 'mesh-edge', '单击选中 1 条边', JSON.stringify(sub.selections))
  expect(
    Number.isInteger(sub.selections[0]?.edgeIndex) &&
      sub.selections[0]?.vertexA !== undefined &&
      sub.selections[0]?.vertexB !== undefined,
    '边选择带 edgeIndex 与两端点（供高亮/M1 清理）',
    JSON.stringify(sub.selections[0]),
  )
  sub = await boxSelect('edge')
  expect(sub.count === 18, '框选整个立方体：18 条边', String(sub.count))

  /* ───────── ⑧ 面：切档、点击、框选 ───────── */
  await typeCommand('mesh.select-mode face')
  sub = await subObject()
  expect(sub.subMode === 'face' && sub.count === 0, '切到面档并清空边选择', JSON.stringify(sub))
  const facePick = await findPick('face', 'ms-1', CUBE_FACE_CENTROIDS)
  expect(facePick !== null, '找到一个可拾取的三角面', JSON.stringify(facePick?.screen ?? null))
  await page.mouse.click(facePick.screen.x, facePick.screen.y)
  await wait(250)
  sub = await subObject()
  expect(sub.count === 1 && sub.selections[0]?.kind === 'mesh-face', '单击选中 1 个三角面', JSON.stringify(sub.selections))
  expect(sub.overlay?.counts?.face === 1, '视口画面高亮', JSON.stringify(sub.overlay))
  sub = await boxSelect('face')
  expect(sub.count === 12, '框选整个立方体：12 个三角面', String(sub.count))
  await screenshot('p240-02-face-box.png')

  /* ───────── ⑨ 过滤器 / 曲线 / 曲面互不影响 ───────── */
  await page.evaluate(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setFilterTypes(['point', 'line'])
  })
  await page.keyboard.down('Control')
  await page.mouse.click(vertexPick.screen.x, vertexPick.screen.y)
  await page.keyboard.up('Control')
  await wait(300)
  sub = await subObject()
  expect(sub.count === 0, '过滤器排除网格后子对象不选', String(sub.count))
  expect((await toasts()).includes('被选择过滤器排除'), '过滤器排除有可读提示', (await toasts()).slice(-120))
  await page.evaluate(() => window.__cad3dGeo.resetFilters())

  await typeCommand('mesh.select-mode vertex')
  const lineCenter = await page.evaluate(() => window.__cad3dGeo.project('cv-1'))
  expect(lineCenter !== null, '直线中心可投影（用于点击）', JSON.stringify(lineCenter))
  await page.mouse.click(lineCenter.x, lineCenter.y)
  await wait(300)
  expect((await state()).selectedId === 'cv-1', '子对象模式下曲线仍按普通对象选中', String((await state()).selectedId))
  expect((await subObject()).count === 0, '选曲线后子选择清空', String((await subObject()).count))

  const surfaceCenter = await page.evaluate(() => window.__cad3dGeo.project('sf-1'))
  expect(surfaceCenter !== null, '曲面中心可投影（用于点击）', JSON.stringify(surfaceCenter))
  await page.mouse.click(surfaceCenter.x, surfaceCenter.y)
  await wait(300)
  expect((await state()).selectedId === 'sf-1', '子对象模式下曲面仍按普通对象选中', String((await state()).selectedId))

  /* ───────── ⑩ 隐藏 / 锁定网格不选 ───────── */
  await page.evaluate(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.select(null)
  })
  await setDocumentStyle('ms-1', { visible: false })
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(300)
  const hiddenPick = await page.evaluate(({ vertex }) => {
    const screen = window.__cad3dGeo.projectPoint(vertex)
    return screen === null ? null : window.__cad3dGeo.pickMeshSubObjectAt(screen.x, screen.y, 'vertex', 'ms-1')
  }, { vertex: CUBE_VERTICES[0] })
  expect(hiddenPick === null, '隐藏网格的顶点不可拾取', JSON.stringify(hiddenPick))
  const hiddenBox = await page.evaluate(({ drag }) => window.__cad3dGeo.subObjectBoxSelect(drag, 'vertex'), {
    drag: { start: { x: 0, y: 0 }, end: { x: 2000, y: 2000 } },
  })
  expect(
    hiddenBox.ok === true &&
      hiddenBox.selections.every((selection) => selection.objectId !== 'ms-1'),
    '框选跳过隐藏网格 ms-1',
    JSON.stringify(hiddenBox.selections),
  )
  await setDocumentStyle('ms-1', { visible: true })

  await setDocumentStyle('ms-1', { locked: true })
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(300)
  const lockedPick = await page.evaluate(({ vertex }) => {
    const screen = window.__cad3dGeo.projectPoint(vertex)
    return screen === null ? null : window.__cad3dGeo.pickMeshSubObjectAt(screen.x, screen.y, 'vertex', 'ms-1')
  }, { vertex: CUBE_VERTICES[6] })
  expect(lockedPick === null, '锁定网格的顶点不可拾取', JSON.stringify(lockedPick))
  await setDocumentStyle('ms-1', { locked: false })

  /* ───────── ⑪ 面板：边界边 / 非流形边统计与高亮 ───────── */
  await selectObject('ms-2')
  await wait(250)
  props = await propsText()
  expect(/边\s*\|\s*5 条/.test(props), '开口四边形：5 条边', props)
  expect(/边界边\s*\|\s*4 条/.test(props), '开口四边形：4 条边界边', props)
  expect(/非流形边\s*\|\s*0 条/.test(props), '开口四边形：0 条非流形边', props)
  await query('[data-role="mesh-boundary-edges"]').click()
  await wait(300)
  expect((await toasts()).includes('4 条边界边'), '点击边界边给出高亮提示', (await toasts()).slice(-120))
  let edgeHighlight = await meshEdgeHighlight()
  expect(
    edgeHighlight.highlighted === true && edgeHighlight.kind === 'boundary' && edgeHighlight.edgeCount === 4,
    '点击边界边高亮 4 条（boundary）',
    JSON.stringify(edgeHighlight),
  )
  await screenshot('p240-03-boundary-highlight.png')

  await selectObject('ms-3')
  await wait(250)
  props = await propsText()
  expect(/非流形边\s*\|\s*1 条/.test(props), '非流形网格：1 条非流形边', props)
  expect(/边界边\s*\|\s*6 条/.test(props), '非流形网格：6 条边界边', props)
  await query('[data-role="mesh-non-manifold-edges"]').click()
  await wait(300)
  edgeHighlight = await meshEdgeHighlight()
  expect(
    edgeHighlight.highlighted === true &&
      edgeHighlight.kind === 'nonManifold' &&
      edgeHighlight.edgeCount === 1,
    '点击非流形边高亮 1 条（nonManifold）',
    JSON.stringify(edgeHighlight),
  )

  /* ───────── ⑫ 截图 + 控制台 / 原生弹窗 ───────── */
  await selectObject('ms-1')
  await page.evaluate(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setSubMode('face')
    window.__cad3dGeo.setSubObjectMode(true)
  })
  await wait(250)
  await screenshot('p240-04-mesh-panel.png')
  await typeCommand('mesh.select-mode vertex')
  await boxSelect('vertex')
  await screenshot('p240-05-vertex-box.png')

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) {
      note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    }
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p240-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  try {
    if (server !== null) {
      server.child.kill('SIGTERM')
      await wait(500)
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    }
  } catch {
    // 服务已退出。
  }
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.length - passed
  note('')
  note('# P240 验收日志（网格子对象 M0）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
