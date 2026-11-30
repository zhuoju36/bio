/**
 * P246 真机验收：网格 M1（Weld/Unweld/清理/补洞/法向/边界 + dock 预览 + 一条 undo）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p246-acceptance.mjs
 *
 * 自起演示服务（端口 5296，隔离 /tmp/p246-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 5 个网格：按面展开立方体（36 顶点，焊接用）、闭合立方体（拆分/法向）、
 *     脏立方体（1 重复面 + 1 退化面 + 1 孤立顶点，清理用）、缺顶面立方体
 *     （4 条边界边 / 1 个边界环，补洞/边界用）、另一个闭合立方体（选中边拆分用）；
 *  ② 面板统计（顶点/三角/边界边/边界环/流形）与内核 measure 同口径；
 *  ③ 命令族 `mesh.weld|unweld|cleanup|normals|fillholes|boundary`：
 *     `?` 帮助、无参预览、角度/上限参数、dock 提示/选项行；
 *  ④ 预览不写文档（history.depth 不变、doc 几何不变、视口有半透明预览）；
 *  ⑤ 应用只写一次（history.depth +1）、面板统计立即更新、`u` 一条 undo 回退；
 *  ⑥ 角度焊接 180/30、按角度拆分、按真实框选边拆分、清理、翻转/统一法向、
 *     补洞（体积 1 / 边界归零）、边界提取高亮；
 *  ⑦ 失败保留原对象（非法角度/空边集/超上限：零写入、原文提示）；
 *  ⑧ Esc 取消预览；0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥ 30。日志写 p246-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P246_PORT ?? 5296)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p246-arch-data'
const WORKSPACE_DIR = '/tmp/p246-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p246-verify-log.txt')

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

/** 有向体积（m³）：闭合 + 外向为正；用来验证 flip/unify 的方向而不只看计数。 */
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

/** 按三角形展开的立方体：36 顶点（STL/按面展开形态），焊接测试用。 */
function expandedCube(offsetX) {
  const positions = []
  const indices = []
  for (let triangle = 0; triangle < CUBE_INDICES.length / 3; triangle += 1) {
    const base = positions.length / 3
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = CUBE_INDICES[triangle * 3 + corner]
      positions.push(
        CUBE_POSITIONS[vertex * 3] + offsetX,
        CUBE_POSITIONS[vertex * 3 + 1],
        CUBE_POSITIONS[vertex * 3 + 2],
      )
    }
    indices.push(base, base + 1, base + 2)
  }
  return { positions, indices }
}

function offsetPositions(positions, offsetX) {
  return positions.map((value, index) => (index % 3 === 0 ? value + offsetX : value))
}

/** 缺顶面（最后两个三角形）的立方体：4 条边界边 / 1 个边界环。 */
function openCube(offsetX) {
  return {
    positions: offsetPositions(CUBE_POSITIONS, offsetX),
    indices: CUBE_INDICES.slice(0, CUBE_INDICES.length - 6),
  }
}

/** 脏立方体：+1 重复面、+1 退化面、+1 孤立顶点。 */
function dirtyCube(offsetX) {
  const positions = [...offsetPositions(CUBE_POSITIONS, offsetX), offsetX + 9, 9, 9]
  const indices = [...CUBE_INDICES]
  indices.push(CUBE_INDICES[2], CUBE_INDICES[1], CUBE_INDICES[0])
  indices.push(0, 0, 1)
  return { positions, indices }
}

const CUBE_VERTICES = Array.from({ length: CUBE_POSITIONS.length / 3 }, (_, index) => [
  CUBE_POSITIONS[index * 3],
  CUBE_POSITIONS[index * 3 + 1],
  CUBE_POSITIONS[index * 3 + 2],
])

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
  const expanded = expandedCube(0)
  const createdW = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(expanded.positions, expanded.indices) })
  expect(createdW.status === 200 && createdW.json?.ok === true, 'API 创建按面展开立方体 ms-w（36 顶点）', createdW.text.slice(0, 160))

  const cube = { positions: offsetPositions(CUBE_POSITIONS, 5), indices: CUBE_INDICES }
  const createdU = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(cube.positions, cube.indices) })
  expect(createdU.status === 200 && createdU.json?.ok === true, 'API 创建闭合立方体 ms-u（拆分用）', createdU.text.slice(0, 160))

  const dirty = dirtyCube(10)
  const createdC = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(dirty.positions, dirty.indices) })
  expect(createdC.status === 200 && createdC.json?.ok === true, 'API 创建脏立方体 ms-c（14 三角 + 孤立顶点）', createdC.text.slice(0, 160))

  const open = openCube(15)
  const createdH = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(open.positions, open.indices) })
  expect(createdH.status === 200 && createdH.json?.ok === true, 'API 创建缺顶面立方体 ms-h（4 边界边 / 1 环）', createdH.text.slice(0, 160))

  const normalsCube = { positions: offsetPositions(CUBE_POSITIONS, 20), indices: CUBE_INDICES }
  const createdN = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(normalsCube.positions, normalsCube.indices) })
  expect(createdN.status === 200 && createdN.json?.ok === true, 'API 创建法向测试立方体 ms-n', createdN.text.slice(0, 160))

  const createdLine = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [0, -20, 0],
    end: [0, -20, 3],
  })
  expect(createdLine.status === 200 && createdLine.json?.ok === true, 'API 创建直线 cv-1（回归：非网格不受影响）', createdLine.text.slice(0, 120))

  /** POST /api/geo/objects 自动分配 id（ms-1…）；按创建顺序取回，避免写死。 */
  function createdMeshId(response) {
    const objects = response.json?.document?.objects
    if (!Array.isArray(objects)) return null
    const meshes = objects.filter((object) => object?.kind === 'mesh')
    const last = meshes[meshes.length - 1]
    return typeof last?.id === 'string' ? last.id : null
  }
  const idW = createdMeshId(createdW)
  const idU = createdMeshId(createdU)
  const idC = createdMeshId(createdC)
  const idH = createdMeshId(createdH)
  const idN = createdMeshId(createdN)
  note(`网格对象 id：ms-w=${idW} ms-u=${idU} ms-c=${idC} ms-h=${idH} ms-n=${idN}`)
  if (idW === null || idU === null || idC === null || idH === null || idN === null) {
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
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) === 6,
    '文档同步 6 个对象',
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const docMesh = async (id) => (await docObjects()).find((object) => object.id === id)
  const meshEditState = () => page.evaluate(() => window.__cad3dGeo.meshEditState())
  const meshEditSelection = () => page.evaluate(() => window.__cad3dGeo.meshEditSelection())
  const meshEdgeHighlight = () => page.evaluate(() => window.__cad3dGeo.meshEdgeHighlight())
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
  /** 跑一条预览命令并等到 pending 出现；返回命令后的状态。 */
  async function previewCommand(text, op) {
    await typeCommand(text)
    return waitUntil(async () => {
      const edit = await meshEditState()
      return edit.pending !== null && edit.pending.op === op ? edit : null
    }, `${text} 预览完成`)
  }
  async function applyCommand(text, op) {
    await typeCommand(text)
    return waitUntil(async () => {
      const edit = await meshEditState()
      return edit.pending === null ? { edit } : null
    }, `${text} 应用完成`)
  }
  /** 真实鼠标框选当前网格的投影包围盒（±14px）。 */
  async function boxSelectObject(objectId) {
    const canvas = await query('canvas.bio-cad3d-canvas').boundingBox()
    const positions = await page.evaluate(async (id) => {
      const object = window.__cad3dGeo
        .state()
        .document.objects.find((entry) => entry.id === id)
      if (object === undefined) return null
      const bytes = Uint8Array.from(atob(object.positionsBase64), (char) => char.charCodeAt(0))
      const view = new DataView(bytes.buffer)
      const points = []
      for (let index = 0; index + 11 < bytes.length; index += 12) {
        points.push([
          view.getFloat32(index, true),
          view.getFloat32(index + 4, true),
          view.getFloat32(index + 8, true),
        ])
      }
      return points
    }, objectId)
    if (positions === null) throw new Error(`对象 ${objectId} 不存在`)
    const bounds = await page.evaluate((points) => {
      const api = window.__cad3dGeo
      const screens = points.map((point) => api.projectPoint(point)).filter(Boolean)
      if (screens.length === 0) return null
      return {
        minX: Math.min(...screens.map((screen) => screen.x)),
        maxX: Math.max(...screens.map((screen) => screen.x)),
        minY: Math.min(...screens.map((screen) => screen.y)),
        maxY: Math.max(...screens.map((screen) => screen.y)),
      }
    }, positions)
    if (bounds === null) throw new Error('投影包围盒为空')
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
    return meshEditSelection()
  }

  expect(
    (await docObjects()).filter((object) => object.kind === 'mesh').length === 5,
    'UI 文档含 5 个网格（ms-w/ms-u/ms-c/ms-h/ms-n）',
  )

  /* ───────── ③ 面板统计（初始） ───────── */
  await selectObject(idW)
  await waitUntil(async () => (await state()).selectedId === idW, '选中 ms-w')
  let props = await propsText()
  expect(/顶点\s*\|\s*36 个/.test(props), '面板 ms-w 顶点 36 个（按面展开）', props)
  expect(/三角\s*\|\s*12 个/.test(props), '面板 ms-w 三角 12 个', props)

  await selectObject(idH)
  await waitUntil(async () => (await state()).selectedId === idH, '选中 ms-h')
  props = await propsText()
  expect(/边界边\s*\|\s*4 条/.test(props), '面板 ms-h 边界边 4 条', props)
  expect(/边界环\s*\|\s*1 个/.test(props), '面板 ms-h 边界环 1 个（M1 新增统计）', props)
  expect(/三角\s*\|\s*10 个/.test(props), '面板 ms-h 三角 10 个', props)

  await selectObject(idC)
  await waitUntil(async () => (await state()).selectedId === idC, '选中 ms-c')
  props = await propsText()
  expect(/顶点\s*\|\s*9 个/.test(props), '面板 ms-c 顶点 9 个（含 1 孤立点）', props)
  expect(/三角\s*\|\s*14 个/.test(props), '面板 ms-c 三角 14 个（含重复/退化）', props)

  /* ───────── ④ 命令族帮助 + Weld 预览 ───────── */
  await typeCommand('?mesh.weld')
  expect(
    (await historyText()).includes('mesh.weld [preview|apply|cancel|angle <0-180>]'),
    '?mesh.weld 帮助列出用法',
    (await historyText()).slice(-200),
  )
  await typeCommand('?mesh.fillholes')
  expect(
    (await historyText()).includes('mesh.fillholes [preview|apply|cancel|max <3-4096>]'),
    '?mesh.fillholes 帮助列出处法与上限',
    (await historyText()).slice(-200),
  )

  await selectObject(idW)
  await waitUntil(async () => (await state()).selectedId === idW, '重新选中 ms-w')
  const depthBeforePreview = await historyDepth()
  let edit = await previewCommand('mesh.weld', 'weld')
  expect(edit.pending.op === 'weld' && edit.pending.stats.weldedVertices === 28, '网格焊接预览：焊接 28 顶点', JSON.stringify(edit.pending.stats))
  expect(edit.pending.vertexCount === 8 && edit.pending.beforeVertexCount === 36, '预览结果顶点 36 → 8', JSON.stringify(edit.pending))
  expect(edit.preview?.visible === true && edit.preview?.vertexCount === 8, '视口画出焊接结果半透明预览', JSON.stringify(edit.preview))
  const promptState = await prompt()
  expect(
    typeof promptState?.custom?.text === 'string' && /网格焊接预览/.test(promptState.custom.text),
    'dock 提示行显示焊接预览统计',
    JSON.stringify(promptState?.custom?.text ?? null),
  )
  expect(
    Array.isArray(promptState?.custom?.options) && promptState.custom.options.length >= 4,
    'dock 选项行给出角度/应用/取消（≥4 项）',
    JSON.stringify(promptState?.custom?.options?.map((option) => option.label) ?? null),
  )
  expect((await historyDepth()) === depthBeforePreview, '预览不写文档（undo 深度不变）', String(depthBeforePreview))
  expect(((await docMesh(idW)).vertexCount ?? 0) === 36, '预览后文档顶点仍是 36', String((await docMesh(idW)).vertexCount))
  await screenshot('p246-01-weld-preview.png')

  /* ───────── ⑤ 角度参数 + 应用 + 一条 undo ───────── */
  edit = await previewCommand('mesh.weld angle 30', 'weld')
  expect(edit.pending.vertexCount === 24 && edit.pending.stats.weldedVertices === 12, '角度 30° 预览保住硬边：24 顶点', JSON.stringify(edit.pending))
  await waitUntil(async () => (await prompt())?.custom?.text?.includes('30°'), 'dock 提示更新 30°')
  const depthAfterPreview = await historyDepth()
  await applyCommand('mesh.weld apply', 'weld')
  await waitUntil(async () => (await docMesh(idW)).vertexCount === 24, '焊接 30° 写入文档')
  expect((await historyDepth()) === depthAfterPreview + 1, '应用只产生一条 undo', `${depthAfterPreview} → ${await historyDepth()}`)
  props = await propsText()
  expect(/顶点\s*\|\s*24 个/.test(props), '应用后面板顶点更新为 24', props)

  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idW)).vertexCount === 36, 'u 回退焊接')
  expect(((await docMesh(idW)).vertexCount ?? 0) === 36, '一条 undo 恢复 36 顶点', String((await docMesh(idW)).vertexCount))

  edit = await previewCommand('mesh.weld angle 180', 'weld')
  expect(edit.pending.vertexCount === 8 && edit.pending.stats.manifold === true, '角度 180° 预览焊回 8 顶点且流形', JSON.stringify(edit.pending))
  await applyCommand('mesh.weld apply', 'weld')
  await waitUntil(async () => (await docMesh(idW)).vertexCount === 8, '焊接 180° 写入文档')
  props = await propsText()
  expect(/顶点\s*\|\s*8 个/.test(props) && /流形\s*\|\s*是/.test(props), '焊接后流形实体：8 顶点 / 流形 是', props)
  await screenshot('p246-02-weld-applied.png')
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idW)).vertexCount === 36, 'u 回退 180° 焊接')

  /* ───────── ⑥ Unweld：按角度 ───────── */
  await selectObject(idU)
  await waitUntil(async () => (await state()).selectedId === idU, '选中 ms-u')
  await page.evaluate(() => window.__cad3dGeo.clearSubSelection())
  edit = await previewCommand('mesh.unweld angle 30', 'unweld')
  expect(edit.pending.vertexCount === 24 && edit.pending.stats.unweldedVertices === 16, '按角度拆分预览：8 → 24 顶点', JSON.stringify(edit.pending))
  expect(edit.pending.stats.boundaryEdges === 24, '按角度拆分后 24 条边界边', JSON.stringify(edit.pending.stats))
  await applyCommand('mesh.unweld apply', 'unweld')
  await waitUntil(async () => (await docMesh(idU)).vertexCount === 24, '拆分写入文档')
  props = await propsText()
  expect(/边界边\s*\|\s*24 条/.test(props), '应用后面板边界边 24 条', props)
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idU)).vertexCount === 8, 'u 回退拆分')

  /* ───────── ⑦ Unweld：按真实框选边 ───────── */
  await selectObject(idU)
  await page.evaluate(() => window.__cad3dGeo.setSubMode('edge'))
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(true))
  await wait(200)
  const selection = await boxSelectObject(idU)
  expect(selection.edges.length === 18, '真实框选立方体：18 条边进入子选择', String(selection.edges.length))
  const edgePreview = await previewCommand('mesh.unweld edges', 'unweld')
  expect(edgePreview.pending.stats.unweldedVertices === 28, '按选中边拆分预览：+28 顶点', JSON.stringify(edgePreview.pending.stats))
  await applyCommand('mesh.unweld apply', 'unweld')
  await waitUntil(async () => (await docMesh(idU)).vertexCount === 36, '按边拆分写入文档')
  expect(((await docMesh(idU)).vertexCount ?? 0) === 36, '全部边拆分后每个三角形独立：36 顶点', String((await docMesh(idU)).vertexCount))
  await page.evaluate(() => window.__cad3dGeo.setSubObjectMode(false))
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idU)).vertexCount === 8, 'u 回退按边拆分')

  /* ───────── ⑧ 清理：重复面 + 退化面 + 孤立顶点 ───────── */
  await selectObject(idC)
  await waitUntil(async () => (await state()).selectedId === idC, '选中 ms-c')
  edit = await previewCommand('mesh.cleanup', 'cleanup')
  expect(
    edit.pending.stats.removedTriangles === 2 &&
      edit.pending.stats.duplicateTriangles === 1 &&
      edit.pending.stats.removedVertices === 1,
    '清理预览：删 2 三角（重复 1）+ 孤立顶点 1',
    JSON.stringify(edit.pending.stats),
  )
  await applyCommand('mesh.cleanup apply', 'cleanup')
  await waitUntil(async () => (await docMesh(idC)).triangleCount === 12, '清理写入文档')
  props = await propsText()
  expect(/顶点\s*\|\s*8 个/.test(props) && /三角\s*\|\s*12 个/.test(props), '清理后面板 8 顶点 / 12 三角', props)
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idC)).triangleCount === 14, 'u 回退清理')

  /* ───────── ⑨ 法向：翻转 / 统一（有向体积证明方向） ───────── */
  await selectObject(idN)
  await waitUntil(async () => (await state()).selectedId === idN, '选中 ms-n')
  const volumeBefore = signedVolume(await docMesh(idN))
  edit = await previewCommand('mesh.normals flip', 'normals')
  expect(edit.pending.stats.flippedTriangles === 12, '翻转法向预览：12 个三角形', JSON.stringify(edit.pending.stats))
  await applyCommand('mesh.normals apply', 'normals')
  await waitUntil(async () => signedVolume(await docMesh(idN)) < 0, 'flip 写入文档')
  expect(signedVolume(await docMesh(idN)) < 0, '翻转后有向体积为负（法向朝内）', String(signedVolume(await docMesh(idN))))

  edit = await previewCommand('mesh.normals unify', 'normals')
  expect(edit.pending.stats.flippedTriangles === 12, '统一法向预览：翻回 12 个三角形', JSON.stringify(edit.pending.stats))
  await applyCommand('mesh.normals apply', 'normals')
  await waitUntil(async () => signedVolume(await docMesh(idN)) > 0, 'unify 写入文档')
  expect(
    Math.abs(signedVolume(await docMesh(idN)) - volumeBefore) < 1e-6,
    '统一后回到外向（体积与原值一致）',
    `${volumeBefore} → ${signedVolume(await docMesh(idN))}`,
  )
  await typeCommand('u')
  await waitUntil(async () => signedVolume(await docMesh(idN)) < 0, 'u 回退统一法向')
  await typeCommand('u')
  await waitUntil(async () => signedVolume(await docMesh(idN)) > 0, 'u 回退翻转法向')

  /* ───────── ⑩ 补洞：开口立方体闭合、体积 1、边界归零 ───────── */
  await selectObject(idH)
  await waitUntil(async () => (await state()).selectedId === idH, '选中 ms-h')
  const depthBeforeFill = await historyDepth()
  edit = await previewCommand('mesh.fillholes', 'fillHoles')
  expect(
    edit.pending.stats.filledHoles === 1 && edit.pending.stats.addedTriangles === 4,
    '补洞预览：补 1 洞（+4 三角）',
    JSON.stringify(edit.pending.stats),
  )
  expect((await historyDepth()) === depthBeforeFill, '补洞预览不写文档', String(depthBeforeFill))
  expect(((await docMesh(idH)).triangleCount ?? 0) === 10, '预览后文档仍是 10 三角', String((await docMesh(idH)).triangleCount))
  await applyCommand('mesh.fillholes apply', 'fillHoles')
  await waitUntil(async () => (await docMesh(idH)).triangleCount === 14, '补洞写入文档')
  props = await propsText()
  expect(/边界边\s*\|\s*0 条/.test(props), '补洞后面板边界边 0 条', props)
  expect(/边界环\s*\|\s*0 个/.test(props), '补洞后面板边界环 0 个', props)
  expect(/流形\s*\|\s*是/.test(props), '补洞后闭合为流形', props)
  await page.evaluate(async (id) => {
    await window.__cad3dGeo.meshSession.measureObject(id)
  }, idH)
  const measured = (await page.evaluate(() => window.__cad3dGeo.meshState())).find(
    (record) => record.objectId === idH,
  )
  expect(Math.abs(measured?.measure?.volume - 1) < 1e-6, '补洞后内核体积 1', JSON.stringify(measured?.measure ?? null))
  await screenshot('p246-03-fill-holes.png')
  await typeCommand('u')
  await waitUntil(async () => (await docMesh(idH)).triangleCount === 10, 'u 回退补洞')
  props = await propsText()
  expect(/边界边\s*\|\s*4 条/.test(props) && /边界环\s*\|\s*1 个/.test(props), '回退后边界边 4 / 边界环 1', props)

  /* ───────── ⑪ 边界提取（只读 + 高亮） ───────── */
  const depthBeforeBoundary = await historyDepth()
  await typeCommand('mesh.boundary')
  await waitUntil(async () => (await meshEdgeHighlight())?.highlighted === true, '边界提取完成')
  const highlight = await meshEdgeHighlight()
  expect(
    highlight?.kind === 'boundary' && highlight?.objectId === idH && highlight?.edgeCount === 4,
    '边界提取高亮 4 条边界边',
    JSON.stringify(highlight),
  )
  expect((await historyDepth()) === depthBeforeBoundary, '边界提取只读（undo 深度不变）')
  const boundaryResult = await page.evaluate(
    (id) => window.__cad3dGeo.meshBoundary(id),
    idH,
  )
  expect(
    boundaryResult.ok === true &&
      boundaryResult.boundary.boundaryEdges === 4 &&
      boundaryResult.boundary.loops.length === 1,
    '调试钩子提取 4 条边界边 / 1 个边界环',
    JSON.stringify(boundaryResult.boundary ?? boundaryResult),
  )

  /* ───────── ⑫ 失败保留原对象 + Esc 取消预览 ───────── */
  const depthBeforeFailure = await historyDepth()
  await typeCommand('mesh.weld angle 999')
  await wait(200)
  expect(
    (await historyText()).includes('角度必须在 0–180'),
    '非法角度在客户端被拒绝（命令未执行）',
    (await historyText()).slice(-160),
  )
  expect((await historyDepth()) === depthBeforeFailure, '非法参数零写入', String(depthBeforeFailure))
  expect(((await docMesh(idW)).vertexCount ?? 0) === 36, '失败后 ms-w 仍是 36 顶点', String((await docMesh(idW)).vertexCount))

  const rejected = await page.evaluate(
    (id) =>
      window.__cad3dGeo.meshSession.previewEdit(id, 'unweld', { mode: 'edges', edges: [] }),
    idW,
  )
  expect(
    rejected.ok === false && rejected.code === 'mesh-invalid-parameter',
    '空边集预览被内核客户端拒绝（mesh-invalid-parameter）',
    JSON.stringify(rejected),
  )
  expect(((await docMesh(idW)).vertexCount ?? 0) === 36, '失败预览后原对象不变', String((await docMesh(idW)).vertexCount))

  edit = await previewCommand('mesh.cleanup', 'cleanup')
  expect(edit.preview?.visible === true, 'Esc 前预览已显示')
  await focusCanvas()
  await page.keyboard.press('Escape')
  await waitUntil(async () => {
    const current = await meshEditState()
    return current.pending === null && current.preview?.visible === false
  }, 'Esc 取消预览')
  expect((await meshEditState()).pending === null, 'Esc 后 pending 清空')
  expect(((await docMesh(idC)).triangleCount ?? 0) === 14, 'Esc 取消后文档不变（仍 14 三角）')

  /* ───────── ⑬ 截图 + 控制台 / 原生弹窗 ───────── */
  await selectObject(idW)
  await page.evaluate(() => {
    window.__cad3dGeo.clearSubSelection()
    window.__cad3dGeo.setSubObjectMode(false)
  })
  await wait(200)
  await screenshot('p246-04-mesh-panel.png')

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p246-fatal.png') })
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
  note('# P246 验收日志（网格 M1：Weld/Unweld/清理/补洞/法向/边界）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
