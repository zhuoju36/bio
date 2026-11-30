/**
 * P253 真机验收：网格 M5 **只读分析/显示**——曲率（高斯/平均近似）、拔模角、
 * 边界/非流形边显示、法向/背面/线框/平滑开关、网格统计（体积/面积/质心/惯性矩）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p253-acceptance.mjs
 *
 * 自起演示服务（端口 5303，隔离 /tmp/p253-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 4 个夹具：1 m 立方体、2×2 开口平面、非流形扇、UV 球（r=1）；
 *  ② API 契约：/api/mesh/analyze 的 curvature/draft/statistics/edges 数字、
 *     参数错误 400 + 精确 field、未知 meshId 404，且分析只读（measure 不变）；
 *  ③ 命令族 `mesh.curvature|draft|stats|analysis|display`：帮助、曲率着色、
 *     拔模角着色、边界/非流形边高亮、四类显示开关；
 *  ④ 分析不写文档：undo 深度不变、对象数不变、网格字节不变；
 *  ⑤ 面板入口：点击属性区「曲率」行触发同一只读分析；
 *  ⑥ Esc 关闭分析覆盖层（零写入）；
 *  ⑦ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥ 25。日志写 p253-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P253_PORT ?? 5303)
const EXTERNAL_BASE = process.env.BIO_P253_BASE ?? ''
const BASE = EXTERNAL_BASE === '' ? `http://127.0.0.1:${PORT}/` : EXTERNAL_BASE
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p253-arch-data'
const WORKSPACE_DIR = '/tmp/p253-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p253-verify-log.txt')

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

/** 单位立方体：[0,1]³，8 顶点 / 12 三角（外向）。 */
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

function offsetPositions(positions, offset) {
  return positions.map((value, index) => value + offset[index % 3])
}

function cube(offset) {
  return { positions: offsetPositions(CUBE_POSITIONS, offset), indices: [...CUBE_INDICES] }
}

/** 2×2 开口平面（9 顶点 / 8 三角 / 8 条边界边），z=0。 */
function gridPlane(offset) {
  const positions = []
  for (let row = 0; row <= 2; row += 1) {
    for (let column = 0; column <= 2; column += 1) {
      positions.push(offset[0] + column, offset[1] + row, offset[2])
    }
  }
  const indices = []
  for (let row = 0; row < 2; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      const a = row * 3 + column
      const b = a + 1
      const d = a + 3
      const c = d + 1
      indices.push(a, b, c, a, c, d)
    }
  }
  return { positions, indices }
}

/** 三条三角形共用一条边（非流形边 1 条、边界边 6 条）。 */
function nonManifoldFan(offset) {
  const base = [
    0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1,
  ]
  return {
    positions: offsetPositions(base, offset),
    indices: [0, 1, 2, 1, 0, 3, 0, 1, 4],
  }
}

/** UV 球（半径 1；16×8，外向绕向；114 顶点 / 224 三角）。 */
function uvSphere(offset) {
  const segments = 16
  const rings = 8
  const radius = 1
  const local = [0, 0, radius]
  for (let ring = 1; ring < rings; ring += 1) {
    const phi = (ring / rings) * Math.PI
    const z = radius * Math.cos(phi)
    const r = radius * Math.sin(phi)
    for (let segment = 0; segment < segments; segment += 1) {
      const theta = (segment / segments) * Math.PI * 2
      local.push(r * Math.cos(theta), r * Math.sin(theta), z)
    }
  }
  const bottom = local.length / 3
  local.push(0, 0, -radius)
  const indices = []
  for (let segment = 0; segment < segments; segment += 1) {
    const a = 1 + segment
    const b = 1 + ((segment + 1) % segments)
    indices.push(0, a, b)
  }
  for (let ring = 0; ring < rings - 2; ring += 1) {
    const row = 1 + ring * segments
    const next = row + segments
    for (let segment = 0; segment < segments; segment += 1) {
      const a = row + segment
      const b = row + ((segment + 1) % segments)
      const c = next + ((segment + 1) % segments)
      const d = next + segment
      indices.push(a, d, c, a, c, b)
    }
  }
  const base = 1 + (rings - 2) * segments
  for (let segment = 0; segment < segments; segment += 1) {
    const a = base + segment
    const b = base + ((segment + 1) % segments)
    indices.push(a, bottom, b)
  }
  return { positions: offsetPositions(local, offset), indices }
}

const query = (selector) => page.locator(selector)

let browser = null
let page = null
let server = null
let fatal = null
let external = EXTERNAL_BASE !== ''

try {
  if (!external) {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
    mkdirSync(DATA_DIR, { recursive: true })
    mkdirSync(WORKSPACE_DIR, { recursive: true })
    server = startServer()
    note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
    const ready = await waitForServer()
    if (ready === null) throw new Error('演示服务未就绪')
  }
  expect(true, '演示服务就绪（arch-scheme）', BASE)

  /* ───────── ① API 造夹具 ───────── */
  const fixtures = [
    ['ms-cube', cube([0, 0, 0]), '1 m 立方体（闭合）'],
    ['ms-plane', gridPlane([3, 0, 0]), '2×2 开口平面'],
    ['ms-fan', nonManifoldFan([6, 0, 0]), '非流形扇（3 三角共用 1 边）'],
    ['ms-sphere', uvSphere([9, 0, 0]), 'UV 球 r=1（16×8）'],
  ]
  const ids = {}
  for (const [label, mesh, description] of fixtures) {
    const created = await postJson('/api/geo/objects', {
      kind: 'mesh',
      ...encodeMesh(mesh.positions, mesh.indices),
    })
    const object = created.json?.document?.objects?.at(-1)
    const ok = created.status === 200 && created.json?.ok === true && typeof object?.id === 'string'
    expect(ok, `API 创建 ${label}（${description}）`, created.text.slice(0, 140))
    if (ok) ids[label] = object.id
  }
  if (Object.values(ids).some((id) => typeof id !== 'string')) throw new Error('夹具 id 未分配完整')

  /* ───────── ② API 契约：/api/mesh/analyze 只读四类分析 ───────── */
  const kernelOf = async (mesh) =>
    postJson('/api/mesh', {
      positions: Array.from(mesh.positions),
      indices: Array.from(mesh.indices),
    })
  const cubeKernel = await kernelOf(cube([0, 0, 0]))
  const sphereKernel = await kernelOf(uvSphere([0, 0, 0]))
  const planeKernel = await kernelOf(gridPlane([0, 0, 0]))
  const fanKernel = await kernelOf(nonManifoldFan([0, 0, 0]))
  expect(
    [cubeKernel, sphereKernel, planeKernel, fanKernel].every((row) => row.status === 200),
    'API /api/mesh 建 4 个内核网格',
  )
  const cubeMeshId = cubeKernel.json.info.meshId
  const sphereMeshId = sphereKernel.json.info.meshId
  const planeMeshId = planeKernel.json.info.meshId
  const fanMeshId = fanKernel.json.info.meshId

  const gaussianApi = await postJson('/api/mesh/analyze', {
    meshId: sphereMeshId,
    kind: 'curvature',
  })
  const gaussian = gaussianApi.json?.analysis ?? {}
  expect(
    gaussianApi.status === 200 &&
      gaussian.kind === 'curvature' &&
      gaussian.curvature === 'gaussian' &&
      Array.isArray(gaussian.values) &&
      gaussian.values.length === gaussian.vertexCount &&
      Math.abs(gaussian.totalAngleDefect - Math.PI * 4) < 1e-6,
    'API 曲率：球面总角亏 4π，values 长度=顶点数',
    gaussianApi.text.slice(0, 200),
  )
  expect(
    Number.isFinite(gaussian.mean) && gaussian.mean > 0.8 && gaussian.mean < 1.2,
    'API 曲率：球面高斯曲率均值≈1/R²',
    String(gaussian.mean),
  )

  const meanApi = await postJson('/api/mesh/analyze', {
    meshId: sphereMeshId,
    kind: 'curvature',
    curvature: 'mean',
  })
  const mean = meanApi.json?.analysis ?? {}
  expect(
    meanApi.status === 200 &&
      mean.curvature === 'mean' &&
      mean.boundaryVertices === 0 &&
      Number.isFinite(mean.mean) &&
      mean.mean > 0.8 &&
      mean.mean < 1.2,
    'API 平均曲率：外向球面≈+1/R、无边界顶点',
    meanApi.text.slice(0, 180),
  )

  const draftApi = await postJson('/api/mesh/analyze', { meshId: cubeMeshId, kind: 'draft' })
  const draft = draftApi.json?.analysis ?? {}
  expect(
    draftApi.status === 200 &&
      draft.verticalFaces === 8 &&
      draft.horizontalFaces === 4 &&
      draft.undercutFaces === 2 &&
      draft.min === -90 &&
      draft.max === 90 &&
      Array.isArray(draft.direction) &&
      draft.direction[2] === 1,
    'API 拔模角：+Z 立方体竖直 8 / 水平 4 / 倒扣 2',
    draftApi.text.slice(0, 200),
  )

  const statsApi = await postJson('/api/mesh/analyze', {
    meshId: cubeMeshId,
    kind: 'statistics',
  })
  const stats = statsApi.json?.analysis ?? {}
  const inertia = stats.massProperties?.inertia ?? {}
  expect(
    statsApi.status === 200 &&
      Math.abs(stats.volume - 1) < 1e-9 &&
      Math.abs(stats.area - 6) < 1e-9 &&
      stats.boundaryEdges === 0 &&
      stats.nonManifoldEdges === 0,
    'API 统计：立方体体积 1、面积 6、闭合',
    statsApi.text.slice(0, 200),
  )
  expect(
    Array.isArray(stats.massProperties?.centroid) &&
      Math.abs(stats.massProperties.centroid[0] - 0.5) < 1e-9 &&
      Math.abs(inertia.xx - 1 / 6) < 1e-9 &&
      Math.abs(inertia.yy - 1 / 6) < 1e-9 &&
      Math.abs(inertia.zz - 1 / 6) < 1e-9,
    'API 统计：质心 0.5、绕质心惯性矩 1/6（密度 1）',
    JSON.stringify(stats.massProperties ?? null),
  )

  const planeEdges = await postJson('/api/mesh/analyze', {
    meshId: planeMeshId,
    kind: 'edges',
  })
  const fanEdges = await postJson('/api/mesh/analyze', {
    meshId: fanMeshId,
    kind: 'edges',
    includeSegments: true,
  })
  expect(
    planeEdges.status === 200 &&
      planeEdges.json.analysis.boundaryEdges === 8 &&
      planeEdges.json.analysis.nonManifoldEdges === 0,
    'API 边分析：开口平面边界边 8',
    planeEdges.text.slice(0, 160),
  )
  expect(
    fanEdges.status === 200 &&
      fanEdges.json.analysis.nonManifoldEdges === 1 &&
      Array.isArray(fanEdges.json.analysis.nonManifoldSegments) &&
      fanEdges.json.analysis.nonManifoldSegments.length === 6,
    'API 边分析：非流形扇 1 条非流形边 + 线段坐标',
    fanEdges.text.slice(0, 180),
  )

  const withoutInertia = await postJson('/api/mesh/analyze', {
    meshId: cubeMeshId,
    kind: 'statistics',
    includeInertia: false,
  })
  expect(
    withoutInertia.status === 200 &&
      withoutInertia.json.analysis.massProperties.inertia === null &&
      Array.isArray(withoutInertia.json.analysis.massProperties.centroid),
    'API 统计：includeInertia=false 时惯性矩为 null、质心仍在',
    withoutInertia.text.slice(0, 160),
  )

  const badKind = await postJson('/api/mesh/analyze', { meshId: cubeMeshId, kind: 'both' })
  const badDirection = await postJson('/api/mesh/analyze', {
    meshId: cubeMeshId,
    kind: 'draft',
    direction: [0, 0, 0],
  })
  expect(
    badKind.status === 400 && badKind.json?.error?.field === 'kind',
    'API 参数错误：未知 kind → 400 field=kind',
    badKind.text.slice(0, 160),
  )
  expect(
    badDirection.status === 400 && badDirection.json?.error?.field === 'direction',
    'API 参数错误：零拉拔方向 → 400 field=direction',
    badDirection.text.slice(0, 160),
  )
  const unknownMesh = await postJson('/api/mesh/analyze', {
    meshId: 'mesh-404404',
    kind: 'edges',
  })
  expect(
    unknownMesh.status === 404 && unknownMesh.json?.error?.code === 'mesh-not-found',
    'API 未知 meshId → 404 mesh-not-found',
    unknownMesh.text.slice(0, 140),
  )

  const readOnlyBefore = await postJson('/api/mesh/measure', { meshId: cubeMeshId })
  await postJson('/api/mesh/analyze', { meshId: cubeMeshId, kind: 'curvature' })
  await postJson('/api/mesh/analyze', { meshId: cubeMeshId, kind: 'statistics' })
  const readOnlyAfter = await postJson('/api/mesh/measure', { meshId: cubeMeshId })
  expect(
    readOnlyBefore.status === 200 &&
      readOnlyAfter.status === 200 &&
      readOnlyAfter.json.measure.triangleCount === readOnlyBefore.json.measure.triangleCount &&
      readOnlyAfter.json.measure.volume === readOnlyBefore.json.measure.volume,
    'API 分析只读：连跑两次后 measure 不变',
    JSON.stringify(readOnlyAfter.json?.measure ?? null),
  )

  /* ───────── ③ 页面 ───────── */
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
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) >= 4,
    '文档同步 4 个网格夹具',
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const docMesh = async (id) => (await docObjects()).find((object) => object.id === id)
  const analysisState = () => page.evaluate(() => window.__cad3dGeo.meshAnalysis())
  const propsText = async () => (await query('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const historyText = async () => await query('[data-role="command-history"]').innerText()
  const commandInput = () => query('[data-role="cad3d-commandline"]')
  const prompt = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const historyDepth = async () => (await state()).history.depth
  const objectIds = async () => (await docObjects()).map((object) => object.id)
  const selectObject = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  async function typeCommand(text) {
    // P235 起底栏默认激活 AI 标签；命令输入只在命令标签里可见。
    if (!(await commandInput().isVisible())) {
      await page.locator('[data-role="dock-tab"][data-dock-tab="command"]').click()
      await wait(100)
    }
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(150)
  }
  async function focusCanvas() {
    await page.locator('canvas.bio-cad3d-canvas').focus()
    await wait(60)
  }
  async function waitAnalysis(kind, extra = {}) {
    return waitUntil(async () => {
      const info = await analysisState()
      if (info?.overlay?.mode !== kind) return null
      for (const [key, value] of Object.entries(extra)) {
        if (info.overlay[key] !== value) return null
      }
      return info
    }, `分析覆盖层 ${kind}`)
  }
  const objectCount = (await docObjects()).length
  const cubeBefore = JSON.stringify(await docMesh(ids['ms-cube']))
  const depth0 = await historyDepth()

  /* ───────── ④ 帮助 ───────── */
  await typeCommand('?mesh.curvature')
  expect(
    (await historyText()).includes('mesh.curvature [gaussian|mean|off]'),
    '?mesh.curvature 帮助列出高斯/平均/关闭',
    (await historyText()).slice(-220),
  )
  await typeCommand('?mesh.display')
  expect(
    (await historyText()).includes('normals') &&
      (await historyText()).includes('backface') &&
      (await historyText()).includes('wireframe') &&
      (await historyText()).includes('smooth'),
    '?mesh.display 帮助列出法向/背面/线框/平滑',
    (await historyText()).slice(-260),
  )

  /* ───────── ⑤ 曲率着色（球面） ───────── */
  await selectObject(ids['ms-sphere'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-sphere'], '选中球面网格')
  await typeCommand('mesh.curvature gaussian')
  let analysis = await waitAnalysis('curvature', { kind: 'gaussian' })
  expect(
    analysis.overlay.visible === true &&
      analysis.overlay.objectId === ids['ms-sphere'] &&
      analysis.overlay.vertexValueCount === 114 &&
      analysis.overlay.objectCount === 1,
    '曲率覆盖层：114 个顶点值真的进了渲染层',
    JSON.stringify(analysis.overlay),
  )
  expect(
    typeof analysis.overlay.min === 'number' &&
      typeof analysis.overlay.max === 'number' &&
      analysis.overlay.max > analysis.overlay.min,
    '曲率覆盖层带 min/max（着色映射有区间）',
    `${analysis.overlay.min}..${analysis.overlay.max}`,
  )
  let promptState = await prompt()
  expect(
    typeof promptState?.custom?.text === 'string' &&
      /高斯/.test(promptState.custom.text) &&
      /离散近似/.test(promptState.custom.text),
    'dock 提示行说明高斯曲率与离散近似',
    promptState?.custom?.text ?? null,
  )
  expect(
    Array.isArray(promptState?.custom?.options) && promptState.custom.options.length >= 4,
    'dock 选项行给出切换/统计/边/关闭（≥4 项）',
    JSON.stringify(promptState?.custom?.options?.map((option) => option.label) ?? null),
  )
  expect((await historyDepth()) === depth0, '曲率分析不写文档（undo 深度不变）')
  expect((await objectIds()).length === objectCount, '曲率分析不新增对象')
  await waitUntil(async () => (await propsText()).includes('曲率'), '面板曲率行')
  expect(
    (await query('[data-role="mesh-curvature"]').innerText()).includes('高斯'),
    '面板「曲率」行显示高斯数字（分析结果缓存）',
    await query('[data-role="mesh-curvature"]').innerText(),
  )
  await screenshot('p253-01-curvature.png')

  await typeCommand('mesh.curvature mean')
  analysis = await waitAnalysis('curvature', { kind: 'mean' })
  expect(
    analysis.overlay.kind === 'mean' &&
      (await prompt()).custom.text.includes('平均'),
    '切换到平均曲率（覆盖层 kind=mean，dock 回显）',
    JSON.stringify(analysis.overlay),
  )

  /* ───────── ⑥ 拔模角（立方体） ───────── */
  await selectObject(ids['ms-cube'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-cube'], '选中立方体')
  await typeCommand('mesh.draft x')
  analysis = await waitAnalysis('draft')
  expect(
    analysis.overlay.visible === true &&
      Array.isArray(analysis.overlay.direction) &&
      analysis.overlay.direction[0] === 1 &&
      analysis.overlay.faceValueCount === 12,
    '拔模角覆盖层：+X 方向、12 个面值进渲染层',
    JSON.stringify(analysis.overlay),
  )
  promptState = await prompt()
  expect(
    /倒扣 2 面/.test(promptState?.custom?.text ?? '') &&
      /竖直 8 面/.test(promptState?.custom?.text ?? ''),
    'dock 拔模摘要：倒扣 2 / 竖直 8',
    promptState?.custom?.text ?? null,
  )
  await typeCommand('mesh.draft z')
  analysis = await waitAnalysis('draft')
  expect(
    analysis.overlay.direction[2] === 1 &&
      analysis.last?.analysis?.undercutFaces === 2 &&
      analysis.last?.analysis?.horizontalFaces === 4,
    '切换拉拔 +Z：倒扣 2 / 水平 4',
    JSON.stringify(analysis.last?.analysis ?? null),
  )
  await screenshot('p253-02-draft.png')

  /* ───────── ⑦ 网格统计（体积/面积/质心/惯性矩） ───────── */
  const depthBeforeStats = await historyDepth()
  await typeCommand('mesh.stats run')
  await waitUntil(async () => (await analysisState()).last?.kind === 'statistics', '统计完成')
  analysis = await analysisState()
  promptState = await prompt()
  expect(
    /体积/.test(promptState?.custom?.text ?? '') &&
      /惯性矩/.test(promptState?.custom?.text ?? '') &&
      /质心/.test(promptState?.custom?.text ?? ''),
    'dock 统计摘要含体积/质心/惯性矩',
    promptState?.custom?.text ?? null,
  )
  expect(
    Math.abs(analysis.last.analysis.absVolume - 1) < 1e-9 &&
      Math.abs(analysis.last.analysis.area - 6) < 1e-9 &&
      Math.abs(analysis.last.analysis.massProperties.centroid[0] - 0.5) < 1e-9 &&
      Math.abs(analysis.last.analysis.massProperties.inertia.xx - 1 / 6) < 1e-9,
    '统计数字：体积 1 / 面积 6 / 质心 0.5 / Ixx=1/6',
    JSON.stringify(analysis.last.analysis),
  )
  expect((await historyDepth()) === depthBeforeStats, '统计不写文档（undo 深度不变）')
  await waitUntil(async () => (await propsText()).includes('惯性矩'), '面板惯性矩行')
  expect(
    (await query('[data-role="mesh-statistics"]').innerText()).includes('1.000 m³') &&
      (await query('[data-role="mesh-centroid"]').innerText()).includes('0.500') &&
      (await query('[data-role="mesh-inertia"]').innerText()).includes('0.1667'),
    '面板显示体积/质心/惯性矩数字',
    `${await query('[data-role="mesh-statistics"]').innerText()} / ${await query('[data-role="mesh-centroid"]').innerText()} / ${await query('[data-role="mesh-inertia"]').innerText()}`,
  )
  await screenshot('p253-03-stats-panel.png')

  /* ───────── ⑧ 边界/非流形边显示 ───────── */
  await selectObject(ids['ms-fan'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-fan'], '选中非流形扇')
  const depthBeforeEdges = await historyDepth()
  await typeCommand('mesh.analysis edges')
  analysis = await waitAnalysis('edges')
  expect(
    analysis.overlay.visible === true &&
      analysis.overlay.nonManifoldEdges === 1 &&
      analysis.overlay.boundaryEdges === 6 &&
      analysis.overlay.segmentCount > 0,
    '边分析覆盖层：非流形边 1 + 边界边 6（线段已画）',
    JSON.stringify(analysis.overlay),
  )
  expect(
    /非流形边 1/.test((await prompt()).custom.text),
    'dock 边分析摘要显示非流形边 1',
    (await prompt()).custom.text,
  )
  expect((await historyDepth()) === depthBeforeEdges, '边分析不写文档（undo 深度不变）')

  await selectObject(ids['ms-plane'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-plane'], '选中开口平面')
  await typeCommand('mesh.analysis boundary')
  analysis = await waitAnalysis('edges')
  expect(
    analysis.overlay.boundaryEdges === 8 && analysis.overlay.nonManifoldEdges === 0,
    '平面边界边 8（只显示边界，非流形 0）',
    JSON.stringify(analysis.overlay),
  )
  await typeCommand('mesh.analysis off')
  await waitUntil(async () => (await analysisState()).overlay?.visible === false, '关闭边分析')
  expect((await analysisState()).overlay.visible === false, 'mesh.analysis off 关闭覆盖层')
  await screenshot('p253-04-edges.png')

  /* ───────── ⑨ 显示开关：法向/背面/线框/平滑 ───────── */
  await selectObject(ids['ms-cube'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-cube'], '选中立方体再开显示')
  await typeCommand('mesh.display normals on')
  await waitUntil(async () => (await analysisState()).display?.normals?.enabled === true, '法向开')
  analysis = await analysisState()
  expect(
    analysis.display.normals.enabled === true &&
      analysis.display.normals.segmentCount === 8 &&
      analysis.overlay.mode === 'normals' &&
      analysis.overlay.visible === true,
    '法向开关：8 个顶点法向线进渲染层',
    JSON.stringify({ normals: analysis.display.normals, overlay: analysis.overlay }),
  )
  await typeCommand('mesh.display wireframe on')
  await waitUntil(async () => (await analysisState()).display?.wireframe?.wireframeMaterialCount >= 1, '线框开')
  expect(
    (await analysisState()).display.wireframe.wireframeMaterialCount >= 1,
    '线框开关：网格材质 wireframe=true',
    JSON.stringify((await analysisState()).display.wireframe),
  )
  await typeCommand('mesh.display smooth off')
  await waitUntil(async () => (await analysisState()).display?.smooth?.flatShadingCount >= 1, '平面着色')
  expect(
    (await analysisState()).display.smooth.flatShadingCount >= 1,
    '平滑着色关：材质 flatShading=true',
    JSON.stringify((await analysisState()).display.smooth),
  )
  await typeCommand('mesh.display smooth on')
  await waitUntil(async () => (await analysisState()).display?.smooth?.flatShadingCount === 0, '平滑着色')
  expect(
    (await analysisState()).display.smooth.flatShadingCount === 0,
    '平滑着色开：flatShading 全部还原',
    JSON.stringify((await analysisState()).display.smooth),
  )
  await typeCommand('mesh.display backface off')
  await waitUntil(async () => (await analysisState()).display?.backface?.doubleSideCount === 0, '背面关')
  expect(
    (await analysisState()).display.backface.doubleSideCount === 0,
    '背面关：网格材质改为单面（剔除背面）',
    JSON.stringify((await analysisState()).display.backface),
  )
  await typeCommand('mesh.display backface on')
  await waitUntil(async () => (await analysisState()).display?.backface?.doubleSideCount >= 1, '背面开')
  expect(
    (await analysisState()).display.backface.doubleSideCount >= 1,
    '背面开：网格材质恢复双面',
    JSON.stringify((await analysisState()).display.backface),
  )
  await screenshot('p253-05-display.png')
  await typeCommand('mesh.display normals off')
  await waitUntil(async () => (await analysisState()).display?.normals?.enabled === false, '法向关')
  expect(
    (await analysisState()).display.normals.enabled === false,
    '法向关：覆盖层与线段清空',
    JSON.stringify((await analysisState()).display.normals),
  )

  /* ───────── ⑩ 面板入口 ───────── */
  await query('[data-role="mesh-curvature"]').click()
  analysis = await waitAnalysis('curvature')
  expect(
    analysis.overlay.visible === true && analysis.overlay.objectId === ids['ms-cube'],
    '面板「曲率」行点击 → 同一只读分析入口',
    JSON.stringify(analysis.overlay),
  )

  /* ───────── ⑪ Esc 关闭分析覆盖层（零写入） ───────── */
  await focusCanvas()
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await analysisState()).overlay?.visible === false, 'Esc 关闭分析')
  expect((await analysisState()).overlay.visible === false, 'Esc 关闭分析覆盖层')
  expect((await historyDepth()) === depth0, 'Esc 关闭分析零写入（undo 深度仍为 0）')

  /* ───────── ⑫ 只读回归 ───────── */
  expect(JSON.stringify(await docMesh(ids['ms-cube'])) === cubeBefore, '立方体网格字节未被分析命令修改')
  expect((await objectIds()).length === objectCount, '分析/显示命令没有新增/删除对象')
  expect((await objectIds()).includes(ids['ms-plane']), '其它夹具仍在文档中')
  await selectObject(ids['ms-cube'])
  await wait(200)
  await screenshot('p253-06-final.png')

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p253-fatal.png') })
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
  note('# P253 验收日志（网格 M5：只读分析 / 显示）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
