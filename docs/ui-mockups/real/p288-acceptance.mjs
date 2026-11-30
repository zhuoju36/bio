/**
 * P288 真机验收：**网格四边重网格（QuadRemesh 最小产品）**。
 *
 * 覆盖：AutoRemesher wasm 后端（真实产物；没有产物时**明确 skip**并验证 503 禁用）、
 * `/api/mesh/quadremesh` 的 HTTP 契约、`mesh.quadremesh` 命令/对话框（预览 → 应用）、
 * 一条 undo、失败零写入、quad 拓扑元数据持久化、AI 工具 `cad.mesh_quadremesh`。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p288-acceptance.mjs
 *
 * wasm 查找顺序：`BIO_QUADREMESH_WASM`（目录或 autoremesher.js）→ `/tmp/p260-quad-wasm`。
 * 找不到时本脚本把 wasm 断言标 SKIP，并验证服务端 503 `mesh-unavailable`（禁用、
 * 不伪造结果）；`BIO_P288_FORCE_NO_WASM=1` 可强制走禁用路径（服务端收到
 * `BIO_QUADREMESH_WASM_DISABLE=1`）。构建方法：
 *   source ~/dev/emsdk/emsdk_env.sh
 *   packages/bio-mesh/probe/build-wasm.sh
 *
 * 自起演示服务（端口 5311，隔离 /tmp/p288-accept-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个夹具：单位立方体、2×2 开口平面、4×3×0.2 带窗洞墙板（真实构件）；
 *  ② `/api/mesh/quadremesh`：四边拓扑/质量报告/提示面数偏差；参数矩阵 400；
 *     闸门 422 且零写入；未知 meshId 404；缺 wasm 时 503（或 SKIP 真实断言）；
 *  ③ 命令 `?mesh.quadremesh` 帮助；功能区命令打开对话框（目标边长必填 + 提示面数）；
 *  ④ 对话框校验（空边长内联报错、零请求）；预览不写文档；dock 提示行/视口预览；
 *  ⑤ 应用一条 undo、文档保留 `quad` 元数据（三角渲染不变）；`u` 一次还原；
 *  ⑥ 命令行 `mesh.quadremesh edge/cancel`、闸门失败零写入；
 *  ⑦ AI 工具：在册/impact/required；成功更新原对象一条 undo；缺参数零写入；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥25。日志写 p288-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { createQuadProbeFixture } from '../../../packages/bio-mesh/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P288_PORT ?? 5311)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p288-accept-data'
const WORKSPACE_DIR = '/tmp/p288-accept-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = process.env.BIO_P288_LOG
  ? resolve(process.env.BIO_P288_LOG)
  : resolve(HERE, 'p288-verify-log.txt')
const DEFAULT_WASM_DIR = '/tmp/p260-quad-wasm'

/** wasm 产物目录：环境变量优先，其次 P260 探针默认输出；都没有返回 null。 */
function resolveWasmDir() {
  const candidates = []
  const configured = process.env.BIO_QUADREMESH_WASM
  if (typeof configured === 'string' && configured.trim() !== '') {
    const value = resolve(configured.trim())
    candidates.push(value.endsWith('.js') ? dirname(value) : value)
  }
  candidates.push(DEFAULT_WASM_DIR)
  for (const dir of candidates) {
    if (
      existsSync(join(dir, 'autoremesher.js')) &&
      existsSync(join(dir, 'autoremesher.wasm'))
    ) {
      return dir
    }
  }
  return null
}

const FORCE_NO_WASM = process.env.BIO_P288_FORCE_NO_WASM === '1'
const WASM_DIR = FORCE_NO_WASM ? null : resolveWasmDir()
const WASM_AVAILABLE = WASM_DIR !== null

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
/** 明确 skip（不算通过、不算失败）；真实 wasm 缺失时用它代替伪造结果。 */
const skip = (label, detail = '') => {
  checks.push({ label, pass: null, detail })
  note(`SKIP ${label}${detail === '' ? '' : `：${detail}`}`)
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
  const env = {
    ...process.env,
    PORT: String(PORT),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
  }
  if (WASM_DIR !== null) env.BIO_QUADREMESH_WASM = WASM_DIR
  else env.BIO_QUADREMESH_WASM_DISABLE = '1'
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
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

/** 网格 → 文档 base64 字段（小端 Float32/Uint32）。 */
function encodeMeshBody(mesh) {
  const positionBytes = Buffer.alloc(mesh.positions.length * 4)
  mesh.positions.forEach((value, index) => positionBytes.writeFloatLE(value, index * 4))
  const indexBytes = Buffer.alloc(mesh.indices.length * 4)
  mesh.indices.forEach((value, index) => indexBytes.writeUInt32LE(value, index * 4))
  return {
    positionsBase64: positionBytes.toString('base64'),
    indicesBase64: indexBytes.toString('base64'),
    vertexCount: mesh.positions.length / 3,
    triangleCount: mesh.indices.length / 3,
  }
}

function decodeUint32Base64(text) {
  const bytes = Buffer.from(text, 'base64')
  const values = []
  for (let offset = 0; offset + 3 < bytes.length; offset += 4) {
    values.push(bytes.readUInt32LE(offset))
  }
  return values
}

/** 单位立方体 `[0,1]³`（8 顶点 / 12 三角，外向）。 */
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

let browser = null
let page = null
let server = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  note(
    WASM_AVAILABLE
      ? `AutoRemesher wasm：${WASM_DIR}`
      : 'AutoRemesher wasm 未找到：真实重网格断言将 SKIP，只验证 503 禁用与UI失败路径',
  )
  if (!WASM_AVAILABLE) {
    skip(
      '真实 wasm 产物（BIO_QUADREMESH_WASM / /tmp/p260-quad-wasm）',
      '构建：source ~/dev/emsdk/emsdk_env.sh && packages/bio-mesh/probe/build-wasm.sh',
    )
  }

  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  /* ───────── ① API 造夹具 ───────── */
  const cube = { positions: CUBE_POSITIONS, indices: CUBE_INDICES }
  const createdCube = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMeshBody(cube) })
  expect(createdCube.status === 200, 'API 创建单位立方体', createdCube.text.slice(0, 160))
  const cubeId = createdCube.json?.document?.objects?.find((object) => object.kind === 'mesh')?.id
  if (typeof cubeId !== 'string') throw new Error('立方体 id 未分配')
  note(`立方体 id=${cubeId}`)

  const plane = { positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], indices: [0, 1, 2, 0, 2, 3] }
  const createdPlane = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMeshBody(plane) })
  expect(createdPlane.status === 200, 'API 创建 2×2 开口平面', createdPlane.text.slice(0, 160))

  const wall = createQuadProbeFixture('wall-with-opening').mesh
  const createdWall = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMeshBody(wall) })
  expect(createdWall.status === 200, 'API 创建 4×3×0.2 带窗洞墙板', createdWall.text.slice(0, 160))
  const wallId = createdWall.json?.document?.objects
    ?.filter((object) => object.kind === 'mesh')
    .at(-1)?.id
  if (typeof wallId !== 'string') throw new Error('墙板 id 未分配')

  const geoState = async () => (await getJson('/api/geo/state')).json
  const depthOf = async () => (await geoState())?.history?.depth ?? 0
  const documentDepth = await depthOf()
  expect(documentDepth === 3, '3 个夹具写入（undo 深度 3）', String(documentDepth))

  /* ───────── ② HTTP 契约：/api/mesh/quadremesh ───────── */
  async function kernelMeshId(documentObjectId) {
    const object = (await geoState()).document.objects.find((entry) => entry.id === documentObjectId)
    const response = await postJson('/api/mesh', {
      positionsBase64: object.positionsBase64,
      indicesBase64: object.indicesBase64,
    })
    if (response.status !== 200) throw new Error(`建内核网格失败：${response.text.slice(0, 200)}`)
    return response.json.info.meshId
  }

  const cubeKernelId = await kernelMeshId(cubeId)
  if (WASM_AVAILABLE) {
    const response = await postJson('/api/mesh/quadremesh', {
      meshId: cubeKernelId,
      targetEdgeLength: 0.1,
      targetQuadCount: 600,
    })
    expect(response.status === 200, 'quadremesh：立方体 200（真实 wasm）', response.text.slice(0, 240))
    const body = response.json ?? {}
    const quality = body.quality ?? {}
    const quad = body.quad ?? {}
    const stats = body.stats ?? {}
    expect(
      Number.isInteger(quad.faceCount) && quad.faceCount >= 6 && quad.quadCount >= 6,
      'quadremesh：保留四边拓扑（faceCount/quadCount ≥ 6）',
      JSON.stringify({ faceCount: quad.faceCount, quadCount: quad.quadCount }),
    )
    expect(
      quad.faceCount === quality.faceCount && quad.quadCount === quality.quadCount,
      'quadremesh：quad 计数与质量报告一致',
      JSON.stringify({ quad, qualityFace: quality.faceCount, qualityQuad: quality.quadCount }),
    )
    expect(
      Number.isFinite(quality.quadRatio) && quality.quadRatio >= 0.9,
      'quadremesh：四边覆盖率 ≥ 90%',
      String(quality.quadRatio),
    )
    expect(
      Number.isFinite(quality.elapsedMs) && quality.elapsedMs > 0,
      'quadremesh：记录耗时（elapsedMs > 0）',
      String(quality.elapsedMs),
    )
    const offsets = decodeUint32Base64(quad.faceOffsetsBase64)
    const vertices = decodeUint32Base64(quad.faceVerticesBase64)
    expect(
      offsets.length === quad.faceCount + 1 &&
        offsets[0] === 0 &&
        offsets.at(-1) === vertices.length,
      'quadremesh：quad base64 布局自洽（offsets 首 0 末 = 顶点数）',
      JSON.stringify({ offsets: offsets.length, vertices: vertices.length }),
    )
    expect(
      quality.volumeError < 0.02 && quality.boundaryEdges === 0,
      'quadremesh：闭合立方体体积偏差 < 2%、边界边 0',
      JSON.stringify({ volumeError: quality.volumeError, boundaryEdges: quality.boundaryEdges }),
    )
    expect(
      stats.hintTargetQuadCount === 600 &&
        Number.isFinite(stats.hintDeviation) &&
        Math.abs(stats.hintDeviation - Math.abs(quality.quadCount - 600) / 600) < 1e-9,
      'quadremesh：提示面数只作对照（回显 + 偏差）',
      JSON.stringify({ hint: stats.hintTargetQuadCount, deviation: stats.hintDeviation }),
    )
    expect(
      typeof body.info?.meshId === 'string' && body.info.triangleCount === quality.quadCount * 2,
      'quadremesh：三角化显示网格 = 四边形数 × 2',
      JSON.stringify({ triangles: body.info?.triangleCount, quads: quality.quadCount }),
    )

    /* 真实建筑构件：带窗洞墙板（闭合、面积 23.52 m²）。 */
    const wallKernelId = await kernelMeshId(wallId)
    const wallResponse = await postJson('/api/mesh/quadremesh', {
      meshId: wallKernelId,
      targetEdgeLength: 0.12,
    })
    expect(wallResponse.status === 200, 'quadremesh：带窗洞墙板 200（真实构件）', wallResponse.text.slice(0, 240))
    const wallQuality = wallResponse.json?.quality ?? {}
    expect(
      wallQuality.quadRatio >= 0.9 &&
        wallQuality.boundaryEdges === 0 &&
        Number.isFinite(wallQuality.volumeError) &&
        wallQuality.volumeError < 0.05 &&
        wallQuality.faceLoss === 0,
      'quadremesh：墙板四边主导/水密/不丢面/体积偏差 < 5%',
      JSON.stringify({
        quadRatio: wallQuality.quadRatio,
        boundaryEdges: wallQuality.boundaryEdges,
        nonManifoldEdges: wallQuality.nonManifoldEdges,
        volumeError: wallQuality.volumeError,
        faceLoss: wallQuality.faceLoss,
      }),
    )
    note(
      `墙板质量：四边 ${wallQuality.quadCount}/${wallQuality.faceCount}、` +
        `覆盖率 ${(wallQuality.quadRatio * 100).toFixed(2)}%、` +
        `体积偏差 ${(wallQuality.volumeError * 100).toFixed(2)}%、` +
        `耗时 ${Math.round(wallQuality.elapsedMs)} ms`,
    )
  } else {
    const disabled = await postJson('/api/mesh/quadremesh', {
      meshId: cubeKernelId,
      targetEdgeLength: 0.1,
    })
    expect(disabled.status === 503, 'quadremesh：无 wasm → 503 禁用（不伪造）', disabled.text.slice(0, 200))
    expect(
      disabled.json?.error?.code === 'mesh-unavailable' &&
        /wasm/i.test(disabled.json?.error?.message ?? ''),
      'quadremesh：503 消息说明缺 wasm 与构建方法',
      disabled.json?.error?.message ?? '',
    )
    skip('真实 wasm 的 API 质量断言', '跳过原因：未找到产物')
  }

  /* 参数矩阵（不依赖 wasm：校验在装载之前）。 */
  const missingTarget = await postJson('/api/mesh/quadremesh', { meshId: cubeKernelId })
  expect(
    missingTarget.status === 400 &&
      missingTarget.json?.error?.field === 'targetEdgeLength',
    'quadremesh：缺 targetEdgeLength → 400（不伪装自动）',
    missingTarget.text.slice(0, 160),
  )
  const badHint = await postJson('/api/mesh/quadremesh', {
    meshId: cubeKernelId,
    targetEdgeLength: 0.1,
    targetQuadCount: 0,
  })
  expect(
    badHint.status === 400 && badHint.json?.error?.field === 'targetQuadCount',
    'quadremesh：提示面数 0 → 400 field=targetQuadCount',
    badHint.text.slice(0, 160),
  )
  const negativeTarget = await postJson('/api/mesh/quadremesh', {
    meshId: cubeKernelId,
    targetEdgeLength: -1,
  })
  expect(
    negativeTarget.status === 400 &&
      negativeTarget.json?.error?.field === 'targetEdgeLength',
    'quadremesh：负目标边长 → 400',
    negativeTarget.text.slice(0, 160),
  )
  const textTarget = await postJson('/api/mesh/quadremesh', {
    meshId: cubeKernelId,
    targetEdgeLength: '0.1',
  })
  expect(
    textTarget.status === 400 && textTarget.json?.error?.field === 'targetEdgeLength',
    'quadremesh：字符串目标边长 → 400',
    textTarget.text.slice(0, 160),
  )
  const unknown = await postJson('/api/mesh/quadremesh', {
    meshId: 'mesh-999999',
    targetEdgeLength: 0.1,
  })
  if (WASM_AVAILABLE) {
    expect(unknown.status === 404, 'quadremesh：未知 meshId → 404', unknown.text.slice(0, 120))
  } else {
    // 禁用优先于 mesh 查找：能力不可用时先回 503，避免让调用方以为改 id 就能用。
    expect(
      unknown.status === 503 && unknown.json?.error?.code === 'mesh-unavailable',
      'quadremesh：禁用时未知 meshId 也回 503（能力优先）',
      unknown.text.slice(0, 160),
    )
  }

  if (WASM_AVAILABLE) {
    /* 闸门：过细目标 → 预估耗时/面数超预算，422 且零写入。 */
    const depthBeforeGate = await depthOf()
    const gated = await postJson('/api/mesh/quadremesh', {
      meshId: cubeKernelId,
      targetEdgeLength: 0.0001,
    })
    expect(
      gated.status === 422 &&
        gated.json?.error?.code === 'mesh-operation-failed' &&
        /(闸门|预算|超过上限)/.test(gated.json?.error?.message ?? ''),
      'quadremesh：过细目标被闸门拒绝（422，明确原因）',
      gated.text.slice(0, 240),
    )
    expect(
      (await depthOf()) === depthBeforeGate,
      'quadremesh：闸门拒绝零写入（undo 深度不变）',
      String(depthBeforeGate),
    )
  } else {
    skip('闸门拒绝断言（需要 wasm 可用）')
  }

  /* ───────── ③ 页面 / 命令 / 对话框 ───────── */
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
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) === 3,
    '文档同步 3 个夹具',
  )
  expect(true, '页面加载并同步 3 个网格夹具')

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const docMesh = async (id) => (await docObjects()).find((object) => object.id === id)
  const meshEditState = () => page.evaluate(() => window.__cad3dGeo.meshEditState())
  const historyDepth = async () => (await state()).history.depth
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const historyText = async () => await page.locator('[data-role="command-history"]').innerText()
  const promptState = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const callAiTool = (name, args) =>
    page.evaluate(
      ([toolName, toolArgs]) => window.__cad3dGeo.callAiTool(toolName, toolArgs),
      [name, args],
    )
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())

  async function selectObject(id) {
    await page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
    await waitUntil(async () => (await state()).selectedId === id, `选中 ${id}`)
  }
  async function typeCommand(text) {
    if (!(await commandInput().isVisible())) {
      await page.locator('[data-role="dock-tab"][data-dock-tab="command"]').click()
      await wait(100)
    }
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(120)
  }
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  /* AI 工具表 */
  const tools = await aiTools()
  const quadTool = tools.find((tool) => tool.name === 'cad.mesh_quadremesh')
  expect(quadTool !== undefined, 'AI 工具表包含 cad.mesh_quadremesh')
  expect(quadTool?.impact === 'reversible', 'cad.mesh_quadremesh impact=reversible', String(quadTool?.impact))
  expect(
    JSON.stringify(quadTool?.required ?? []) === JSON.stringify(['objectId', 'targetEdgeLength']),
    'cad.mesh_quadremesh required=[objectId,targetEdgeLength]',
    JSON.stringify(quadTool?.required ?? []),
  )
  expect(
    String(quadTool?.title ?? '').includes('四边') &&
      String(quadTool?.description ?? '').includes('不承诺'),
    'cad.mesh_quadremesh 标题/说明写明四边与“不承诺面数”',
    JSON.stringify({ title: quadTool?.title, description: quadTool?.description?.slice(0, 80) }),
  )

  /* 命令帮助 */
  await typeCommand('?mesh.quadremesh')
  const helpText = await historyText()
  expect(
    helpText.includes('mesh.quadremesh [prompt|preview|apply|cancel|edge <m>|hint <n>]'),
    '?mesh.quadremesh 帮助列出处法',
    helpText.slice(-240),
  )

  /* P297：主入口已改为命令行逐步提示；对话框保留 legacy */
  await selectObject(cubeId)
  await typeCommand('cad3d.geo.mesh-quadremesh')
  const cliPrompt = await waitUntil(async () => {
    const snapshot = await page.evaluate(() => window.__cad3dGeo.meshPrompt())
    return snapshot?.active === true && snapshot.kind === 'quadremesh' ? snapshot : null
  }, '四边重网格默认入口改为命令行提示')
  expect(cliPrompt.step === 'targetEdgeLength', '四边重网格默认命令行提示（目标边长步骤）', String(cliPrompt.step))
  await page.evaluate(() => window.__cad3dGeo.meshPromptCancel())
  await wait(300)
  expect(
    (await page.locator('.bio-dialog').count()) === 0,
    '默认入口不再弹旧对话框',
  )

  /* legacy 对话框：打开 → 默认值 → 空值校验（语义与 P297 之前一致） */
  const legacyOpened = await page.evaluate(() =>
    window.__cad3dGeo.legacyMeshDialog('quadremesh'),
  )
  expect(legacyOpened?.opened === true, 'legacy 四边重网格对话框可打开', JSON.stringify(legacyOpened))
  const dialog = page.locator('.bio-dialog').last()
  await waitUntil(async () => (await dialog.count()) > 0, '四边重网格对话框打开')
  expect(
    (await dialog.locator('.bio-dialog-title').innerText()).includes('四边重网格'),
    '对话框标题为四边重网格',
  )
  const edgeInput = dialog.locator('input[data-geo-param="targetEdgeLength"]')
  const hintInput = dialog.locator('input[data-geo-param="targetQuadCount"]')
  const defaultEdge = Number(await edgeInput.inputValue())
  expect(
    Number.isFinite(defaultEdge) && defaultEdge > 0,
    '对话框默认目标边长 > 0（按表面积估算）',
    String(defaultEdge),
  )
  expect((await hintInput.count()) === 1, '对话框提供可选目标面数提示输入')

  const depthBeforeDialog = await historyDepth()
  await edgeInput.fill('')
  await dialog.locator('button[data-action="submit"]').click()
  await wait(300)
  const errorText = await dialog.locator('.bio-geo-inline-error').innerText()
  expect(
    (await dialog.count()) > 0 && errorText.includes('目标边长'),
    '对话框空目标边长内联报错（不提交）',
    errorText,
  )
  expect(
    (await historyDepth()) === depthBeforeDialog && (await meshEditState()).pending === null,
    '对话框校验失败零写入、零预览',
    String(await historyDepth()),
  )
  expect(
    (await dialog.locator('.bio-geo-inline-error').innerText()).includes('目标边长'),
    '对话框内联错误文案指向目标边长',
  )

  if (!WASM_AVAILABLE) {
    /* 禁用路径：合法参数提交 → 503 原文显示在对话框，不写文档。 */
    await edgeInput.fill('0.1')
    await dialog.locator('button[data-action="submit"]').click()
    await wait(1200)
    const disabledText = await dialog.locator('.bio-geo-inline-error').innerText()
    expect(
      /wasm|禁用|不可用/i.test(disabledText),
      '对话框：无 wasm 时显示禁用原因（不伪造预览）',
      disabledText,
    )
    expect(
      (await historyDepth()) === depthBeforeDialog && (await meshEditState()).pending === null,
      '对话框：禁用时零写入',
    )
    await dialog.locator('button[data-action="cancel"]').click()
    await wait(300)
    expect((await page.locator('.bio-dialog').count()) === 0, '对话框取消关闭（禁用路径）')
    skip('对话框真实预览/应用/undo（需要 wasm）')
  } else {
    /* 合法参数 → 预览（不写文档）。 */
    await edgeInput.fill('0.1')
    await hintInput.fill('600')
    const depthBeforePreview = await historyDepth()
    await dialog.locator('button[data-action="submit"]').click()
    const edit = await waitUntil(async () => {
      const current = await meshEditState()
      return current.pending !== null && current.pending.op === 'quadremesh' ? current : null
    }, '四边重网格预览完成')
    expect((await dialog.count()) === 0, '提交成功关闭对话框')
    expect(
      edit.pending.quality !== null && edit.pending.quality.quadCount > 0,
      '预览带质量报告（quadCount > 0）',
      JSON.stringify({ quadCount: edit.pending.quality?.quadCount }),
    )
    expect(
      edit.pending.quality.quadRatio >= 0.9,
      '预览质量：四边覆盖率 ≥ 90%',
      String(edit.pending.quality?.quadRatio),
    )
    expect(
      (await historyDepth()) === depthBeforePreview,
      '预览不写文档（undo 深度不变）',
      String(depthBeforePreview),
    )
    expect(
      ((await docMesh(cubeId))?.triangleCount ?? 0) === 12,
      '预览后文档几何仍是 12 三角',
      String((await docMesh(cubeId))?.triangleCount),
    )
    expect(
      edit.preview?.visible === true,
      '视口画出四边重网格半透明预览',
      JSON.stringify(edit.preview),
    )
    const previewPrompt = await promptState()
    expect(
      typeof previewPrompt?.custom?.text === 'string' &&
        /四边重网格/.test(previewPrompt.custom.text) &&
        /应用/.test(previewPrompt.custom.text),
      'dock 提示行给出质量摘要与「应用」',
      previewPrompt?.custom?.text ?? null,
    )
    await screenshot('p288-01-quadremesh-preview.png')

    /* 应用：一条 undo + quad 元数据保留 */
    await typeCommand('mesh.quadremesh apply')
    await waitUntil(async () => {
      const current = await meshEditState()
      return current.pending === null ? current : null
    }, '四边重网格应用完成')
    const applied = await docMesh(cubeId)
    expect(
      (await historyDepth()) === depthBeforePreview + 1,
      '应用只产生一条 undo',
      `${depthBeforePreview} → ${await historyDepth()}`,
    )
    expect(
      (applied?.triangleCount ?? 0) > 12,
      '应用后三角化显示网格加密（三角数 > 12）',
      String(applied?.triangleCount),
    )
    expect(
      applied?.quad !== undefined &&
        applied.quad.faceCount > 0 &&
        applied.quad.quadCount > 0 &&
        typeof applied.quad.faceOffsetsBase64 === 'string' &&
        typeof applied.quad.faceVerticesBase64 === 'string',
      '文档保留 quad 拓扑元数据（计数 + 两份 base64）',
      JSON.stringify(applied?.quad && { faceCount: applied.quad.faceCount, quadCount: applied.quad.quadCount }),
    )
    const quadOffsets = decodeUint32Base64(applied?.quad?.faceOffsetsBase64 ?? '')
    expect(
      quadOffsets.length === (applied?.quad?.faceCount ?? 0) + 1,
      'quad faceOffsets 长度 = faceCount + 1',
      JSON.stringify({ offsets: quadOffsets.length, faceCount: applied?.quad?.faceCount }),
    )
    expect(
      (applied?.indicesBase64?.length ?? 0) > 0 && (applied?.triangleCount ?? 0) * 3 > 0,
      '三角渲染路径不变（indices 仍是三角）',
    )
    await screenshot('p288-02-quadremesh-applied.png')

    /* 一条 undo 还原几何与 quad 元数据 */
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await waitUntil(async () => ((await docMesh(cubeId))?.triangleCount ?? 0) === 12, 'u 回退四边重网格')
    const undone = await docMesh(cubeId)
    expect(
      undone?.quad === undefined && undone?.triangleCount === 12,
      '一条 undo 恢复 12 三角且移除 quad 元数据',
      JSON.stringify({ triangles: undone?.triangleCount, quad: undone?.quad !== undefined }),
    )

    /* 命令行预览 → 取消 */
    const depthBeforeCmd = await historyDepth()
    await typeCommand('mesh.quadremesh edge 0.1')
    await waitUntil(async () => (await meshEditState()).pending?.op === 'quadremesh', '命令行预览完成')
    expect(
      (await historyDepth()) === depthBeforeCmd,
      '命令行预览不写文档',
      String(depthBeforeCmd),
    )
    await typeCommand('mesh.quadremesh cancel')
    await wait(400)
    expect(
      (await meshEditState()).pending === null && (await historyDepth()) === depthBeforeCmd,
      'mesh.quadremesh cancel 清掉预览且零写入',
    )

    /* 闸门失败零写入（命令路径） */
    await typeCommand('mesh.quadremesh edge 0.0001')
    await wait(1200)
    expect(
      (await meshEditState()).pending === null && (await historyDepth()) === depthBeforeCmd,
      '命令行过细目标被拒绝、零预览零写入',
      (await historyText()).slice(-240),
    )

    /* AI 工具：成功应用一条 undo，再 undo */
    const aiDepthBefore = await historyDepth()
    const aiResult = await callAiTool('cad.mesh_quadremesh', {
      objectId: cubeId,
      targetEdgeLength: 0.1,
      targetQuadCount: 600,
    })
    expect(aiResult.ok === true && (aiResult.value?.quadCount ?? 0) > 0, 'AI cad.mesh_quadremesh 成功', JSON.stringify(aiResult).slice(0, 240))
    expect(
      Number.isFinite(aiResult.value?.hintDeviation),
      'AI 结果带提示面数偏差（对照口径）',
      String(aiResult.value?.hintDeviation),
    )
    expect(
      (await historyDepth()) === aiDepthBefore + 1,
      'AI 应用只产生一条 undo',
      `${aiDepthBefore} → ${await historyDepth()}`,
    )
    expect(((await docMesh(cubeId))?.quad?.quadCount ?? 0) > 0, 'AI 应用后文档保留 quad 元数据')
    await page.evaluate(() => window.__cad3dGeo.session.undo())
    await waitUntil(async () => ((await docMesh(cubeId))?.triangleCount ?? 0) === 12, 'AI 结果 undo 回退')
    expect((await docMesh(cubeId))?.quad === undefined, 'AI 结果 undo 后 quad 元数据移除')

    /* AI 失败：缺目标边长 → 零写入 */
    const aiDepth = await historyDepth()
    const aiMissing = await callAiTool('cad.mesh_quadremesh', { objectId: cubeId })
    expect(aiMissing.ok === false, 'AI 缺 targetEdgeLength 被拒绝', JSON.stringify(aiMissing).slice(0, 200))
    expect(
      (await historyDepth()) === aiDepth && ((await docMesh(cubeId))?.triangleCount ?? 0) === 12,
      'AI 失败零写入',
    )
    await screenshot('p288-03-quadremesh-ai.png')
  }

  /* 全局错误 */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
} catch (error) {
  fatal = error instanceof Error ? (error.stack ?? error.message) : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p288-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  // 先结算并落盘日志：浏览器关闭在某些环境下会挂住，日志不能因此丢失。
  const passed = checks.filter((check) => check.pass === true).length
  const failed = checks.filter((check) => check.pass === false)
  const skipped = checks.filter((check) => check.pass === null).length
  note('')
  note(`断言：${passed}/${checks.length - skipped} 通过（跳过 ${skipped} 条）`)
  for (const check of failed) {
    note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  }
  if (failed.length > 0) fatal = `${failed.length} 条断言失败`
  if (passed < 25) fatal = fatal ?? `通过断言只有 ${passed} 条（要求 ≥25）`
  note(`结果：${fatal === null ? 'PASS' : 'FAIL'}${fatal === null ? '' : `（${fatal}）`}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`日志 ${LOG_PATH}`)

  // 关闭浏览器/服务：最多等 15 s，超时不阻塞退出（验收进程必须可收敛）。
  try {
    if (browser !== null) {
      await Promise.race([browser.close(), wait(15000)])
    }
  } catch {
    // 浏览器已关闭。
  }
  if (server !== null) {
    server.child.kill('SIGKILL')
  }
  process.exitCode = fatal === null ? 0 : 1
}
