/**
 * P248 真机验收：网格 M2（减面目标面数/百分比、Laplacian/Taubin 平滑、重建目标边长/面数
 * + dock 预览/参数/一条 undo/失败保留 + 面板统计更新 + QuadRemesh 缺口不冒充）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p248-acceptance.mjs
 *
 * 自起演示服务（端口 5298，隔离 /tmp/p248-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个网格夹具：32 段闭合圆柱（128 三角，减面用）、4×4 起伏平面
 *     （25 顶点 / 32 三角 / 16 条边界边，平滑用）、闭合立方体（8 顶点 / 12 三角，
 *     保特征平滑与重建用）+ 一条直线（回归：非网格不受影响）；
 *  ② 命令族 `mesh.reduce|smooth|rebuild`：`?` 帮助、无参预览、参数、dock 提示/选项行；
 *  ③ 预览不写文档（history.depth 不变、doc 几何不变、视口有半透明预览）；
 *  ④ 应用只写一次（history.depth +1）、面板统计立即更新、`u` 一条 undo 回退；
 *  ⑤ 减面：比例 50%（128 → 64）与目标面数 32；平滑：Laplacian 降起伏且边界不动、
 *     Taubin 抗收缩、立方体保特征 0 位移；重建：目标面数 96 与目标边长 0.25，
 *     面板平均边长随几何刷新；
 *  ⑥ 失败保留原对象（比例越界 / 步长越界 / 面数非正 / 目标冲突 / 开口网格减面）零写入；
 *  ⑦ Esc 取消预览；QuadRemesh 命令不存在（不冒充）；0 pageerror / 0 非预期 console
 *     error / 0 原生 dialog；截图。
 *
 * 断言 ≥ 30。日志写 p248-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P248_PORT ?? 5298)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p248-arch-data'
const WORKSPACE_DIR = '/tmp/p248-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p248-verify-log.txt')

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

function decodeMesh(object) {
  const positionBytes = Buffer.from(object.positionsBase64, 'base64')
  const indexBytes = Buffer.from(object.indicesBase64, 'base64')
  const positions = []
  for (let index = 0; index + 3 < positionBytes.length; index += 4) {
    positions.push(positionBytes.readFloatLE(index))
  }
  const indices = []
  for (let index = 0; index + 3 < indexBytes.length; index += 4) {
    indices.push(indexBytes.readUInt32LE(index))
  }
  return { positions, indices }
}

/** 平面起伏的粗糙度代理：所有顶点 z 绝对值之和。 */
function roughness(object) {
  const { positions } = decodeMesh(object)
  let total = 0
  for (let index = 2; index < positions.length; index += 3) total += Math.abs(positions[index])
  return total
}

/** 边界顶点（只被 1 个三角形使用的边的端点）的 z 值。 */
function boundaryZValues(object) {
  const { positions, indices } = decodeMesh(object)
  const uses = new Map()
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    const a = indices[triangle * 3]
    const b = indices[triangle * 3 + 1]
    const c = indices[triangle * 3 + 2]
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = from < to ? `${from}:${to}` : `${to}:${from}`
      uses.set(key, (uses.get(key) ?? 0) + 1)
    }
  }
  const values = []
  for (const [key, count] of uses) {
    if (count !== 1) continue
    const [a, b] = key.split(':').map((part) => Number.parseInt(part, 10))
    values.push(positions[a * 3 + 2], positions[b * 3 + 2])
  }
  return values
}

/** 去重无向边平均长度（米），与面板「平均边长」同口径。 */
function averageEdgeLength(object) {
  const { positions, indices } = decodeMesh(object)
  const seen = new Set()
  let total = 0
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    const corners = [
      [indices[triangle * 3], indices[triangle * 3 + 1]],
      [indices[triangle * 3 + 1], indices[triangle * 3 + 2]],
      [indices[triangle * 3 + 2], indices[triangle * 3]],
    ]
    for (const [a, b] of corners) {
      if (a === b) continue
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      if (seen.has(key)) continue
      seen.add(key)
      total += Math.hypot(
        positions[b * 3] - positions[a * 3],
        positions[b * 3 + 1] - positions[a * 3 + 1],
        positions[b * 3 + 2] - positions[a * 3 + 2],
      )
    }
  }
  return seen.size === 0 ? undefined : total / seen.size
}

/** 有向体积（m³）：闭合 + 外向为正。 */
function signedVolume(object) {
  const { positions, indices } = decodeMesh(object)
  let total = 0
  for (let triangle = 0; triangle < indices.length / 3; triangle += 1) {
    const ia = indices[triangle * 3]
    const ib = indices[triangle * 3 + 1]
    const ic = indices[triangle * 3 + 2]
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const bx = positions[ib * 3]
    const by = positions[ib * 3 + 1]
    const bz = positions[ib * 3 + 2]
    const cx = positions[ic * 3]
    const cy = positions[ic * 3 + 1]
    const cz = positions[ic * 3 + 2]
    total += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  return total / 6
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
  1, 2, 6, 1, 6, 5,
  2, 3, 7, 2, 7, 6,
  3, 0, 4, 3, 4, 7,
]

function offsetPositions(positions, offsetX) {
  return positions.map((value, index) => (index % 3 === 0 ? value + offsetX : value))
}

/** 32 段闭合圆柱（半径 0.5、高 1）：128 个三角形。 */
function cylinderMesh(segments = 32) {
  const positions = []
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(0.5 * Math.cos(angle), 0.5 * Math.sin(angle), 0)
  }
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2
    positions.push(0.5 * Math.cos(angle), 0.5 * Math.sin(angle), 1)
  }
  const bottomCenter = positions.length / 3
  positions.push(0, 0, 0)
  const topCenter = positions.length / 3
  positions.push(0, 0, 1)
  const indices = []
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments
    indices.push(index, next, segments + next)
    indices.push(index, segments + next, segments + index)
    indices.push(bottomCenter, next, index)
    indices.push(topCenter, segments + index, segments + next)
  }
  return { positions, indices }
}

/** 4×4 平面，内部 9 个顶点按棋盘 ±0.08 m 起伏（缓起伏，不算特征）；边界 z=0。 */
function noisyPlane(columns = 4, rows = 4) {
  const positions = []
  for (let row = 0; row <= rows; row += 1) {
    for (let column = 0; column <= columns; column += 1) {
      positions.push(column, row, 0)
    }
  }
  const indices = []
  const stride = columns + 1
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const a = row * stride + column
      const b = a + 1
      const d = a + stride
      const c = d + 1
      indices.push(a, b, c, a, c, d)
    }
  }
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const vertex = row * stride + column
      positions[vertex * 3 + 2] = (row + column) % 2 === 0 ? 0.08 : -0.08
    }
  }
  return { positions, indices }
}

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

  /* ───────── ① API 造网格夹具 ───────── */
  const cylinder = cylinderMesh(32)
  const createdCy = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cylinder.positions, cylinder.indices),
  })
  expect(createdCy.status === 200 && createdCy.json?.ok === true, 'API 创建圆柱 ms-cy（128 三角）', createdCy.text.slice(0, 160))

  const plane = noisyPlane(4, 4)
  const planePositions = offsetPositions(plane.positions, 5)
  const createdPlane = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(planePositions, plane.indices),
  })
  expect(createdPlane.status === 200 && createdPlane.json?.ok === true, 'API 创建起伏平面 ms-plane（25 顶点 / 32 三角）', createdPlane.text.slice(0, 160))

  const cube = { positions: offsetPositions(CUBE_POSITIONS, 12), indices: CUBE_INDICES }
  const createdCube = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(cube.positions, cube.indices),
  })
  expect(createdCube.status === 200 && createdCube.json?.ok === true, 'API 创建立方体 ms-cube（8 顶点 / 12 三角）', createdCube.text.slice(0, 160))

  const createdLine = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [0, -20, 0],
    end: [0, -20, 3],
  })
  expect(createdLine.status === 200 && createdLine.json?.ok === true, 'API 创建直线 cv-1（回归：非网格不受影响）', createdLine.text.slice(0, 120))

  function createdMeshId(response) {
    const objects = response.json?.document?.objects
    if (!Array.isArray(objects)) return null
    const meshes = objects.filter((object) => object?.kind === 'mesh')
    const last = meshes[meshes.length - 1]
    return typeof last?.id === 'string' ? last.id : null
  }
  const idCy = createdMeshId(createdCy)
  const idPlane = createdMeshId(createdPlane)
  const idCube = createdMeshId(createdCube)
  note(`网格对象 id：ms-cy=${idCy} ms-plane=${idPlane} ms-cube=${idCube}`)
  if (idCy === null || idPlane === null || idCube === null) {
    throw new Error('网格对象 id 未分配')
  }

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
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) === 4,
    '文档同步 4 个对象',
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const docMesh = async (id) => (await docObjects()).find((object) => object.id === id)
  const meshEditState = () => page.evaluate(() => window.__cad3dGeo.meshEditState())
  const propsText = async () =>
    (await query('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const historyText = async () => await query('[data-role="command-history"]').innerText()
  const commandInput = () => query('[data-role="cad3d-commandline"]')
  const prompt = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const historyDepth = async () => (await state()).history.depth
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
    await wait(120)
  }
  async function focusCanvas() {
    await page.locator('canvas.bio-cad3d-canvas').focus()
    await wait(60)
  }
  async function previewCommand(text, op) {
    await typeCommand(text)
    return waitUntil(async () => {
      const edit = await meshEditState()
      return edit.pending !== null && edit.pending.op === op ? edit : null
    }, `${text} 预览完成`)
  }
  async function applyCommand(text) {
    await typeCommand(text)
    return waitUntil(async () => {
      const edit = await meshEditState()
      return edit.pending === null ? { edit } : null
    }, `${text} 应用完成`)
  }

  expect(
    (await docObjects()).filter((object) => object.kind === 'mesh').length === 3,
    'UI 文档含 3 个网格（ms-cy/ms-plane/ms-cube）',
  )

  /* ───────── ③ 面板初始统计（含 M2 新增平均边长） ───────── */
  await selectObject(idPlane)
  await waitUntil(async () => (await state()).selectedId === idPlane, '选中 ms-plane')
  let props = await propsText()
  expect(/顶点\s*\|\s*25 个/.test(props), '面板 ms-plane 顶点 25 个', props)
  expect(/三角\s*\|\s*32 个/.test(props), '面板 ms-plane 三角 32 个', props)
  expect(/边界边\s*\|\s*16 条/.test(props), '面板 ms-plane 边界边 16 条', props)
  expect(/边界环\s*\|\s*1 个/.test(props), '面板 ms-plane 边界环 1 个', props)
  expect(/平均边长\s*\|\s*[\d.]+ m/.test(props), '面板新增平均边长统计（M2）', props)

  /* ───────── ④ 命令族帮助 + QuadRemesh 不冒充 ───────── */
  await typeCommand('?mesh.reduce')
  expect(
    (await historyText()).includes('mesh.reduce [preview|apply|cancel|ratio <0-1>|faces <n>]'),
    '?mesh.reduce 帮助列出用法与参数',
    (await historyText()).slice(-200),
  )
  await typeCommand('?mesh.smooth')
  expect(
    (await historyText()).includes('laplacian|taubin') &&
      (await historyText()).includes('boundary on|off'),
    '?mesh.smooth 帮助列出方法与边界/特征开关',
    (await historyText()).slice(-220),
  )
  await typeCommand('?mesh.rebuild')
  expect(
    (await historyText()).includes('mesh.rebuild [preview|apply|cancel|length <m>|faces <n>|iterations <1-100>]'),
    '?mesh.rebuild 帮助列出用法与目标边长/面数',
    (await historyText()).slice(-220),
  )
  await typeCommand('mesh.quadremesh')
  await wait(200)
  expect(
    (await historyText()).includes('未知命令') && (await historyText()).includes('mesh.quadremesh'),
    'QuadRemesh 未实现：命令不存在（不冒充）',
    (await historyText()).slice(-160),
  )

  /* ───────── ⑤ 减面：比例 50% → 预览 → 应用 → 一条 undo ───────── */
  await selectObject(idCy)
  await waitUntil(async () => (await state()).selectedId === idCy, '选中 ms-cy')
  const depthBeforePreview = await historyDepth()
  let edit = await previewCommand('mesh.reduce', 'simplify')
  expect(
    edit.pending.stats.targetTriangles === 64 && edit.pending.stats.afterTriangles === 64,
    '减面预览：目标 64 三角（128 的一半）',
    JSON.stringify(edit.pending.stats),
  )
  expect(edit.pending.triangleCount === 64 && edit.pending.beforeTriangleCount === 128, '预览结果三角 128 → 64', JSON.stringify(edit.pending))
  expect(edit.preview?.visible === true && edit.preview?.triangleCount === 64, '视口画出减面结果半透明预览', JSON.stringify(edit.preview))
  const promptState = await prompt()
  expect(
    typeof promptState?.custom?.text === 'string' && /减面/.test(promptState.custom.text),
    'dock 提示行显示减面预览统计',
    JSON.stringify(promptState?.custom?.text ?? null),
  )
  expect(
    Array.isArray(promptState?.custom?.options) && promptState.custom.options.length >= 4,
    'dock 选项行给出比例/面数/应用/取消（≥4 项）',
    JSON.stringify(promptState?.custom?.options?.map((option) => option.label) ?? null),
  )
  expect((await historyDepth()) === depthBeforePreview, '减面预览不写文档（undo 深度不变）', String(depthBeforePreview))
  expect(((await docMesh(idCy)).triangleCount ?? 0) === 128, '预览后文档仍是 128 三角', String((await docMesh(idCy)).triangleCount))
  await screenshot('p248-01-reduce-preview.png')

  const depthBeforeApply = await historyDepth()
  await applyCommand('mesh.reduce apply')
  await waitUntil(async () => (await docMesh(idCy)).triangleCount === 64, '减面写入文档')
  expect((await historyDepth()) === depthBeforeApply + 1, '应用只产生一条 undo', `${depthBeforeApply} → ${await historyDepth()}`)
  props = await propsText()
  expect(/三角\s*\|\s*64 个/.test(props), '应用后面板三角更新为 64', props)
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idCy)).triangleCount === 128, 'u 回退减面')
  expect(((await docMesh(idCy)).triangleCount ?? 0) === 128, '一条 undo 恢复 128 三角', String((await docMesh(idCy)).triangleCount))

  edit = await previewCommand('mesh.reduce faces 32', 'simplify')
  expect(
    edit.pending.stats.targetTriangles === 32 && edit.pending.triangleCount === 32,
    '按目标面数减面：32 三角',
    JSON.stringify(edit.pending.stats),
  )
  await typeCommand('mesh.reduce cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消按面数预览')

  /* ───────── ⑥ 平滑：Laplacian 降起伏、边界不动 ───────── */
  await selectObject(idPlane)
  await waitUntil(async () => (await state()).selectedId === idPlane, '重新选中 ms-plane')
  const planeBefore = await docMesh(idPlane)
  const roughBefore = roughness(planeBefore)
  edit = await previewCommand('mesh.smooth', 'smooth')
  expect(edit.pending.stats.method === 'laplacian' && edit.pending.stats.iterations === 10, '平滑预览：默认 Laplacian 10 轮', JSON.stringify(edit.pending.stats))
  expect(edit.pending.stats.movedVertices === 9, '平滑预览：9 个内部顶点移动', JSON.stringify(edit.pending.stats))
  expect(edit.pending.stats.pinnedBoundaryVertices === 16, '平滑预览：16 个边界顶点钉住', JSON.stringify(edit.pending.stats))
  expect(edit.pending.stats.pinnedFeatureVertices === 0, '缓起伏不算特征（0 个特征钉住）', JSON.stringify(edit.pending.stats))
  expect(Math.abs(roughness(await docMesh(idPlane)) - roughBefore) < 1e-9, '平滑预览不写文档（起伏未变）')
  const depthBeforeSmooth = await historyDepth()
  await applyCommand('mesh.smooth apply')
  await waitUntil(async () => roughness(await docMesh(idPlane)) < roughBefore * 0.5, '平滑写入文档')
  expect((await historyDepth()) === depthBeforeSmooth + 1, '平滑应用一条 undo', `${depthBeforeSmooth} → ${await historyDepth()}`)
  const planeAfter = await docMesh(idPlane)
  expect(roughness(planeAfter) < roughBefore * 0.5, '平滑后起伏明显下降', `${roughBefore.toFixed(4)} → ${roughness(planeAfter).toFixed(4)}`)
  expect(
    boundaryZValues(planeAfter).every((value) => Math.abs(value) < 1e-9),
    '平滑后边界顶点仍在 z=0（保边界）',
  )
  expect((planeAfter.triangleCount ?? 0) === 32, '平滑不改拓扑（仍 32 三角）', String(planeAfter.triangleCount))
  await screenshot('p248-02-smooth-applied.png')
  await typeCommand('u')
  await waitUntil(async () => Math.abs(roughness(await docMesh(idPlane)) - roughBefore) < 1e-9, 'u 回退平滑')
  expect(true, '一条 undo 恢复平滑前起伏')

  // 命令语法一次只带一个选项（与 M1 一致）；方法与轮数分别在两条命令里验证。
  edit = await previewCommand('mesh.smooth taubin', 'smooth')
  expect(
    edit.pending.stats.method === 'taubin' && edit.pending.stats.iterations === 10,
    'Taubin 预览：方法回显、默认 10 轮',
    JSON.stringify(edit.pending.stats),
  )
  await typeCommand('mesh.smooth cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消 Taubin 预览')
  edit = await previewCommand('mesh.smooth iterations 20', 'smooth')
  expect(edit.pending.stats.iterations === 20, '迭代参数预览：20 轮', JSON.stringify(edit.pending.stats))
  await typeCommand('mesh.smooth cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消 20 轮预览')

  /* ───────── ⑦ 平滑：立方体保特征 0 位移；关掉后 Laplacian 收缩、Taubin 抗收缩 ───────── */
  await selectObject(idCube)
  await waitUntil(async () => (await state()).selectedId === idCube, '选中 ms-cube')
  const volumeBefore = signedVolume(await docMesh(idCube))
  edit = await previewCommand('mesh.smooth', 'smooth')
  expect(
    edit.pending.stats.pinnedFeatureVertices === 8 && edit.pending.stats.movedVertices === 0,
    '立方体保特征：8 个顶点全钉住、0 位移',
    JSON.stringify(edit.pending.stats),
  )
  expect(
    Math.abs(edit.pending.stats.volumeAfter - volumeBefore) < 1e-6,
    '保特征平滑体积不变',
    `${volumeBefore} → ${edit.pending.stats.volumeAfter}`,
  )
  await typeCommand('mesh.smooth cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消立方体平滑预览')

  // 一次命令只带一个选项：方法与「关特征」要同时生效时走会话入口（debug 钩子），
  // 命令行的单选项组合已在上面的帮助/参数用例里覆盖。
  const laplacianNoFeature = await page.evaluate(
    (id) =>
      window.__cad3dGeo.meshPreviewEdit(
        'smooth',
        { iterations: 10, preserveFeatures: false },
        id,
      ),
    idCube,
  )
  expect(
    laplacianNoFeature.ok === true && laplacianNoFeature.stats.volumeAfter < volumeBefore,
    '关特征 Laplacian：体积收缩',
    JSON.stringify(laplacianNoFeature.stats ?? laplacianNoFeature),
  )
  const taubinNoFeature = await page.evaluate(
    (id) =>
      window.__cad3dGeo.meshPreviewEdit(
        'smooth',
        { method: 'taubin', iterations: 10, preserveFeatures: false },
        id,
      ),
    idCube,
  )
  expect(
    taubinNoFeature.ok === true &&
      taubinNoFeature.stats.volumeAfter > laplacianNoFeature.stats.volumeAfter,
    '同轮数 Taubin 体积比 Laplacian 更接近原值（抗收缩）',
    `${volumeBefore} / Laplacian ${laplacianNoFeature.stats?.volumeAfter} / Taubin ${taubinNoFeature.stats?.volumeAfter}`,
  )
  await page.evaluate(() => window.__cad3dGeo.meshClearEdit())

  /* ───────── ⑧ 重建：目标面数 96 / 目标边长 0.25，面板统计刷新 ───────── */
  await selectObject(idCube)
  const cubeBefore = await docMesh(idCube)
  const avgBefore = averageEdgeLength(cubeBefore)
  edit = await previewCommand('mesh.rebuild faces 96', 'remesh')
  expect(edit.pending.stats.targetTriangleCount === 96, '重建预览：目标面数 96', JSON.stringify(edit.pending.stats))
  expect(
    Math.abs(edit.pending.stats.targetEdgeLength - Math.sqrt(24 / (Math.sqrt(3) * 96))) < 1e-6,
    '重建按面数换算目标边长 ≈0.3799 m',
    String(edit.pending.stats.targetEdgeLength),
  )
  expect(
    edit.pending.stats.afterTriangles > 12 && Math.abs(edit.pending.stats.afterTriangles - 96) / 96 < 0.25,
    '重建预览实际面数接近 96',
    String(edit.pending.stats.afterTriangles),
  )
  const rebuildPrompt = await prompt()
  expect(
    typeof rebuildPrompt?.custom?.text === 'string' && /重建/.test(rebuildPrompt.custom.text) && /目标边长/.test(rebuildPrompt.custom.text),
    'dock 提示行显示重建目标边长',
    JSON.stringify(rebuildPrompt?.custom?.text ?? null),
  )
  const depthBeforeRebuild = await historyDepth()
  await applyCommand('mesh.rebuild apply')
  await waitUntil(async () => ((await docMesh(idCube)).triangleCount ?? 0) > 12, '重建写入文档')
  expect((await historyDepth()) === depthBeforeRebuild + 1, '重建应用一条 undo', `${depthBeforeRebuild} → ${await historyDepth()}`)
  await selectObject(idCube)
  props = await propsText()
  expect(/平均边长\s*\|\s*[\d.]+ m/.test(props), '重建后面板仍有平均边长', props)
  const rebuilt = await docMesh(idCube)
  expect(
    averageEdgeLength(rebuilt) < avgBefore * 0.6,
    '重建后平均边长明显变小（网格变细）',
    `${avgBefore} → ${averageEdgeLength(rebuilt)}`,
  )
  await screenshot('p248-03-rebuild-applied.png')
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idCube)).triangleCount === 12, 'u 回退重建')
  expect(((await docMesh(idCube)).triangleCount ?? 0) === 12, '一条 undo 恢复 12 三角', String((await docMesh(idCube)).triangleCount))

  edit = await previewCommand('mesh.rebuild length 0.25', 'remesh')
  expect(
    edit.pending.stats.targetEdgeLength === 0.25 && edit.pending.stats.targetTriangleCount === null,
    '按目标边长重建：回显 0.25 m、目标面数为 null',
    JSON.stringify(edit.pending.stats),
  )
  await typeCommand('mesh.rebuild cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消按边长重建预览')

  /* ───────── ⑨ 失败保留原对象（客户端参数 + 内核拒绝） ───────── */
  const depthBeforeFailure = await historyDepth()
  await typeCommand('mesh.reduce ratio 1.5')
  await wait(200)
  expect(
    (await historyText()).includes('比例必须在 (0,1]'),
    '非法减面比例在客户端被拒绝（命令未执行）',
    (await historyText()).slice(-160),
  )
  await typeCommand('mesh.smooth factor 2')
  await wait(200)
  expect(
    (await historyText()).includes('步长必须在 (0,1]'),
    '非法平滑步长在客户端被拒绝',
    (await historyText()).slice(-160),
  )
  await typeCommand('mesh.rebuild faces 0')
  await wait(200)
  expect(
    (await historyText()).includes('目标面数必须是'),
    '非法目标面数在客户端被拒绝',
    (await historyText()).slice(-160),
  )
  expect((await historyDepth()) === depthBeforeFailure, '客户端拒绝零写入', String(depthBeforeFailure))

  const ambiguousReduce = await page.evaluate(
    (id) =>
      window.__cad3dGeo.meshPreviewEdit(
        'simplify',
        { targetRatio: 0.5, targetTriangleCount: 12 },
        id,
      ),
    idCy,
  )
  expect(
    ambiguousReduce.ok === false && ambiguousReduce.code === 'mesh-invalid-parameter',
    '比例与面数同时给被拒绝（mesh-invalid-parameter）',
    JSON.stringify(ambiguousReduce),
  )
  const ambiguousRebuild = await page.evaluate(
    (id) =>
      window.__cad3dGeo.meshPreviewEdit(
        'remesh',
        { targetEdgeLength: 0.25, targetTriangleCount: 96 },
        id,
      ),
    idCube,
  )
  expect(
    ambiguousRebuild.ok === false && ambiguousRebuild.code === 'mesh-invalid-parameter',
    '重建目标边长与面数同时给被拒绝',
    JSON.stringify(ambiguousRebuild),
  )

  // 内核拒绝：开口平面不能减面（不是闭合流形）→ 原文原因、零写入、无 pending。
  // 走会话入口而不是命令提示行：内核失败会进 toast，不必从历史文本里猜。
  await selectObject(idPlane)
  await waitUntil(async () => (await state()).selectedId === idPlane, '失败用例选中 ms-plane')
  const planeTriangles = (await docMesh(idPlane)).triangleCount
  const kernelRejected = await page.evaluate(
    (id) => window.__cad3dGeo.meshPreviewEdit('simplify', {}, id),
    idPlane,
  )
  expect(
    kernelRejected.ok === false && /不是闭合流形|非流形/.test(kernelRejected.message),
    '开口网格减面被内核拒绝并给原文原因（mesh-not-manifold）',
    JSON.stringify(kernelRejected),
  )
  expect((await meshEditState()).pending === null, '失败预览不留 pending')
  expect(
    ((await docMesh(idPlane)).triangleCount ?? 0) === planeTriangles,
    '失败后 ms-plane 三角数不变',
    String((await docMesh(idPlane)).triangleCount),
  )

  /* ───────── ⑩ Esc 取消预览（零写入） ───────── */
  edit = await previewCommand('mesh.smooth boundary off', 'smooth')
  expect(
    edit.pending.stats.pinnedBoundaryVertices === 0 && edit.pending.stats.movedVertices > 9,
    '边界可动预览：边界不钉住、移动顶点 >9',
    JSON.stringify(edit.pending.stats),
  )
  expect(edit.preview?.visible === true, 'Esc 前预览已显示')
  await focusCanvas()
  await page.keyboard.press('Escape')
  await waitUntil(async () => {
    const current = await meshEditState()
    return current.pending === null && current.preview?.visible === false
  }, 'Esc 取消预览')
  expect((await meshEditState()).pending === null, 'Esc 后 pending 清空')
  expect(
    ((await docMesh(idPlane)).triangleCount ?? 0) === planeTriangles,
    'Esc 取消后文档不变',
  )

  /* ───────── ⑪ 回归 + 截图 + 控制台 / 原生弹窗 ───────── */
  const objects = await docObjects()
  expect(objects.some((object) => object.kind === 'line' && object.id === 'cv-1'), '直线对象未受网格操作影响')
  await selectObject(idCube)
  await wait(200)
  await screenshot('p248-04-panel.png')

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p248-fatal.png') })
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
  note('# P248 验收日志（网格 M2：减面 / 平滑 / 重建）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
