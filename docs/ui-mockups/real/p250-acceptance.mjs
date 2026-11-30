/**
 * P250 真机验收：网格 M3（实体布尔、平面切割、平面/边界修剪、合并、边线提取、
 * 水密统计 + dock 预览/参数/一条 undo/失败零写入）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p250-acceptance.mjs
 *
 * 自起演示服务（端口 5299，隔离 /tmp/p250-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 8 个网格夹具：两两错位立方体（布尔）、独立立方体（切割/修剪/合并）、
 *     闭合矩形多段线（边界修剪）、2×2 开口平面（边线提取）+ 一条直线（回归）；
 *  ② API 契约：/api/mesh/boolean 带水密 stats、/split、/trim（平面+边界）、/join、
 *     /extract-edges 的数字与 200 状态；
 *  ③ 命令族 `mesh.boolean|split|trim|join|extractedges`：帮助、无参预览、
 *     dock 提示行/可点击参数、视口半透明预览、预览不写文档；
 *  ④ 应用只写一次（history.depth +1）、输入保留或替换的口径正确、`u` 一条 undo；
 *  ⑤ 面板水密统计：布尔/边界修剪/封口修剪为「是」，平面切开/开口面片为「否」；
 *  ⑥ 失败保留原对象（同对象布尔、非法 offset、无闭合边界）零写入；
 *  ⑦ Esc 取消预览；0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥ 30。日志写 p250-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P250_PORT ?? 5299)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p250-arch-data'
const WORKSPACE_DIR = '/tmp/p250-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p250-verify-log.txt')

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

function meshBounds(object) {
  const { positions } = decodeMesh(object)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[index + axis])
      max[axis] = Math.max(max[axis], positions[index + axis])
    }
  }
  return { min, max }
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
  const fixtures = [
    ['ms-bool-a', cube([0, 0, 0]), '布尔 A（1 m 立方体）'],
    ['ms-bool-b', cube([0.5, 0, 0]), '布尔 B（错位 0.5）'],
    ['ms-split', cube([4, 0, 0]), '切割立方体'],
    ['ms-trim', cube([8, 0, 0]), '修剪立方体'],
    ['ms-boundary', cube([12, 0, 0]), '边界修剪立方体'],
    ['ms-join-a', cube([16, 0, 0]), '合并 A'],
    ['ms-join-b', cube([18, 0, 0]), '合并 B'],
  ]
  const ids = {}
  for (const [label, mesh, description] of fixtures) {
    const created = await postJson('/api/geo/objects', { kind: 'mesh', ...encodeMesh(mesh.positions, mesh.indices) })
    const object = created.json?.document?.objects?.at(-1)
    const ok = created.status === 200 && created.json?.ok === true && typeof object?.id === 'string'
    expect(ok, `API 创建 ${label}（${description}）`, created.text.slice(0, 120))
    if (ok) ids[label] = object.id
  }
  const planeFixture = gridPlane([22, 0, 0])
  const createdPlane = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(planeFixture.positions, planeFixture.indices),
  })
  ids['ms-plane'] = createdPlane.json?.document?.objects?.at(-1)?.id
  expect(
    createdPlane.status === 200 &&
      createdPlane.json?.ok === true &&
      typeof ids['ms-plane'] === 'string',
    'API 创建开口平面 ms-plane（9 顶点 / 8 三角）',
    createdPlane.text.slice(0, 120),
  )

  const createdPolyline = await postJson('/api/geo/objects', {
    kind: 'polyline',
    points: [
      [12, 0, 0],
      [12.5, 0, 0],
      [12.5, 1, 0],
      [12, 1, 0],
    ],
    closed: true,
  })
  const polyline = createdPolyline.json?.document?.objects?.at(-1)
  expect(
    createdPolyline.status === 200 &&
      createdPolyline.json?.ok === true &&
      typeof polyline?.id === 'string',
    'API 创建闭合矩形 cv-bnd（边界修剪用）',
    createdPolyline.text.slice(0, 120),
  )
  const boundaryPolylineId = polyline?.id

  const createdLine = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [0, -20, 0],
    end: [0, -20, 3],
  })
  expect(createdLine.status === 200 && createdLine.json?.ok === true, 'API 创建直线 cv-1（回归）')
  if (Object.values(ids).some((id) => typeof id !== 'string') || typeof boundaryPolylineId !== 'string') {
    throw new Error('夹具 id 未分配完整')
  }

  /* ───────── ② API 契约：M3 五个端点 ───────── */
  const kernelRow = async (kind) => {
    const created = await postJson('/api/mesh', {
      positions: Array.from(cube([0, 0, 0]).positions),
      indices: Array.from(cube([0, 0, 0]).indices),
    })
    return created
  }
  const kernelA = await kernelRow('a')
  const kernelB = await postJson('/api/mesh', {
    positions: Array.from(cube([0.5, 0, 0]).positions),
    indices: Array.from(cube([0.5, 0, 0]).indices),
  })
  expect(
    kernelA.status === 200 && kernelB.status === 200,
    'API /api/mesh 建两个内核网格',
  )
  const kernelIds = [kernelA.json.info.meshId, kernelB.json.info.meshId]
  const booleanApi = await postJson('/api/mesh/boolean', {
    op: 'union',
    a: kernelIds[0],
    b: kernelIds[1],
  })
  expect(
    booleanApi.status === 200 &&
      Math.abs(booleanApi.json.info.volume - 1.5) < 1e-6 &&
      booleanApi.json.stats.watertight.watertight === true,
    'API 布尔 union 体积 1.5 且水密',
    booleanApi.text.slice(0, 160),
  )
  const splitApi = await postJson('/api/mesh/split', {
    meshId: kernelIds[0],
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  expect(
    splitApi.status === 200 &&
      splitApi.json.stats.positive.watertight === true &&
      splitApi.json.stats.negative.watertight === true &&
      Math.abs(splitApi.json.positive.volume - 0.5) < 1e-6,
    'API 平面切割（cap）两半各 0.5 m³ 且水密',
    splitApi.text.slice(0, 160),
  )
  const trimApi = await postJson('/api/mesh/trim', {
    meshId: kernelIds[0],
    plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  expect(
    trimApi.status === 200 &&
      trimApi.json.stats.mode === 'plane' &&
      trimApi.json.stats.watertight.watertight === true &&
      Math.abs(trimApi.json.info.volume - 0.5) < 1e-6,
    'API 平面修剪（cap）体积 0.5 m³ 且水密',
    trimApi.text.slice(0, 160),
  )
  const trimBoundaryApi = await postJson('/api/mesh/trim', {
    meshId: kernelIds[0],
    mode: 'boundary',
    boundary: {
      points: [
        [0, 0, 0],
        [0.5, 0, 0],
        [0.5, 1, 0],
        [0, 1, 0],
      ],
      closed: true,
    },
  })
  expect(
    trimBoundaryApi.status === 200 &&
      trimBoundaryApi.json.stats.mode === 'boundary' &&
      Math.abs(trimBoundaryApi.json.info.volume - 0.5) < 1e-6,
    'API 边界修剪（内部）体积 0.5 m³',
    trimBoundaryApi.text.slice(0, 160),
  )
  const joinApi = await postJson('/api/mesh/join', { meshIds: kernelIds })
  expect(
    joinApi.status === 200 &&
      Math.abs(joinApi.json.info.volume - 2) < 1e-6 &&
      joinApi.json.stats.inputMeshes === 2,
    'API 合并两个立方体体积 2 m³',
    joinApi.text.slice(0, 160),
  )
  const edgesApi = await postJson('/api/mesh/extract-edges', { meshId: kernelIds[0] })
  expect(
    edgesApi.status === 200 &&
      edgesApi.json.edges.featureEdges === 12 &&
      edgesApi.json.edges.lines.length > 0,
    'API 提取立方体 12 条特征边',
    edgesApi.text.slice(0, 160),
  )

  /* ───────── ③ 页面 / 文档 ───────── */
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
  const expectedObjects = fixtures.length + 1 + 1 + 1
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().document.objects.length)) >= expectedObjects,
    `文档同步 ${expectedObjects} 个对象`,
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)

  const state = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const docMesh = async (id) => (await docObjects()).find((object) => object.id === id)
  const meshEditState = () => page.evaluate(() => window.__cad3dGeo.meshEditState())
  const propsText = async () => (await query('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const historyText = async () => await query('[data-role="command-history"]').innerText()
  const commandInput = () => query('[data-role="cad3d-commandline"]')
  const prompt = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const historyDepth = async () => (await state()).history.depth
  const selectObject = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectMany = (list) => page.evaluate((objectIds) => window.__cad3dGeo.selectMany(objectIds), list)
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
  const objectIds = async () => (await docObjects()).map((object) => object.id)

  expect(
    (await docObjects()).filter((object) => object.kind === 'mesh').length >= 8,
    'UI 文档含 ≥8 个网格夹具',
  )

  /* ───────── ④ 命令族帮助 ───────── */
  await typeCommand('?mesh.boolean')
  expect(
    (await historyText()).includes('mesh.boolean [union|difference|intersection|preview'),
    '?mesh.boolean 帮助列出并/差/交与预览',
    (await historyText()).slice(-220),
  )
  await typeCommand('?mesh.split')
  expect(
    (await historyText()).includes('mesh.split [preview|apply|cancel|offset'),
    '?mesh.split 帮助列出偏移/封口参数',
    (await historyText()).slice(-220),
  )
  await typeCommand('?mesh.trim')
  expect(
    (await historyText()).includes('mesh.trim [preview|apply|cancel|plane|boundary'),
    '?mesh.trim 帮助列出平面/边界与保留侧',
    (await historyText()).slice(-240),
  )
  await typeCommand('?mesh.join')
  expect(
    (await historyText()).includes('mesh.join [preview|apply|cancel|tolerance'),
    '?mesh.join 帮助列出焊接容差',
    (await historyText()).slice(-220),
  )
  await typeCommand('?mesh.extractedges')
  expect(
    (await historyText()).includes('mesh.extractedges [boundary|feature|angle'),
    '?mesh.extractedges 帮助列出边界/特征/角度',
    (await historyText()).slice(-220),
  )

  /* ───────── ⑤ 布尔：预览 → 应用（输入保留）→ 一条 undo ───────── */
  await selectMany([ids['ms-bool-a'], ids['ms-bool-b']])
  await waitUntil(async () => (await state()).selectedIds.length === 2, '选中布尔两个网格')
  const depthBeforeBoolean = await historyDepth()
  let edit = await previewCommand('mesh.boolean union', 'boolean')
  expect(
    edit.pending.stats.op === 'union' && edit.pending.stats.watertight.watertight === true,
    '布尔预览：union、结果水密',
    JSON.stringify(edit.pending.stats),
  )
  expect(edit.preview?.visible === true, '视口画出布尔结果半透明预览', JSON.stringify(edit.preview))
  let promptState = await prompt()
  expect(
    typeof promptState?.custom?.text === 'string' && /布尔/.test(promptState.custom.text),
    'dock 提示行显示布尔统计',
    JSON.stringify(promptState?.custom?.text ?? null),
  )
  expect(
    Array.isArray(promptState?.custom?.options) && promptState.custom.options.length >= 4,
    'dock 选项行给出并/差/交/应用/取消（≥4 项）',
    JSON.stringify(promptState?.custom?.options?.map((option) => option.label) ?? null),
  )
  expect((await historyDepth()) === depthBeforeBoolean, '布尔预览不写文档（undo 深度不变）')
  await screenshot('p250-01-boolean-preview.png')

  const idsBeforeBoolean = await objectIds()
  await applyCommand('mesh.boolean apply')
  await waitUntil(async () => (await objectIds()).length === idsBeforeBoolean.length + 1, '布尔结果创建')
  const booleanResultId = (await objectIds()).find((id) => !idsBeforeBoolean.includes(id))
  expect(typeof booleanResultId === 'string', '布尔应用创建一个新网格对象')
  expect((await historyDepth()) === depthBeforeBoolean + 1, '布尔应用只产生一条 undo')
  expect(
    (await objectIds()).includes(ids['ms-bool-a']) &&
      (await objectIds()).includes(ids['ms-bool-b']),
    '布尔应用保留两个输入对象',
  )
  const booleanResult = await docMesh(booleanResultId)
  expect(
    booleanResult !== undefined && Math.abs(signedVolume(booleanResult) - 1.5) < 1e-6,
    '布尔结果体积 1.5 m³',
    booleanResult === undefined ? 'missing' : String(signedVolume(booleanResult)),
  )
  await selectObject(booleanResultId)
  await wait(250)
  let props = await propsText()
  expect(/水密\s*\|\s*是/.test(props), '面板布尔结果水密：是', props)
  await typeCommand('u')
  await waitUntil(async () => (await objectIds()).length === idsBeforeBoolean.length, 'u 回退布尔')
  expect(!(await objectIds()).includes(booleanResultId), '一条 undo 撤销布尔结果对象')

  /* ───────── ⑥ 平面切割：预览 → 应用（替换原对象为两半）→ undo ───────── */
  await selectObject(ids['ms-split'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-split'], '选中切割立方体')
  const idsBeforeSplit = await objectIds()
  edit = await previewCommand('mesh.split offset 0.5', 'split')
  expect(edit.pending.partCount === 2, '切割预览：pending 有两份结果', JSON.stringify(edit.pending))
  expect(edit.preview?.visible === true && edit.preview?.partCount === 2, '视口画出两份半透明预览', JSON.stringify(edit.preview))
  expect(edit.pending.stats.cutEdges > 0, '切割预览回显切口边数', JSON.stringify(edit.pending.stats))
  const depthBeforeSplit = await historyDepth()
  await applyCommand('mesh.split apply')
  await waitUntil(async () => !(await objectIds()).includes(ids['ms-split']), '切割删除原对象')
  const splitIds = (await objectIds()).filter((id) => !idsBeforeSplit.includes(id))
  expect(splitIds.length === 2, '切割应用创建两个新网格', String(splitIds.length))
  expect((await historyDepth()) === depthBeforeSplit + 1, '切割应用只产生一条 undo')
  // 不封口的两半是开口壳，离散体积没有实体意义；用包围盒证明切在 z=0.5。
  const halfBounds = []
  for (const id of splitIds) halfBounds.push(meshBounds(await docMesh(id)))
  const mins = halfBounds.map((bounds) => bounds.min[2]).sort((a, b) => a - b)
  const maxes = halfBounds.map((bounds) => bounds.max[2]).sort((a, b) => a - b)
  expect(
    Math.abs(mins[0]) < 1e-6 && Math.abs(mins[1] - 0.5) < 1e-6,
    '两半的 z 下界分别是 0 与 0.5',
    JSON.stringify(mins),
  )
  expect(
    Math.abs(maxes[0] - 0.5) < 1e-6 && Math.abs(maxes[1] - 1) < 1e-6,
    '两半的 z 上界分别是 0.5 与 1',
    JSON.stringify(maxes),
  )
  await typeCommand('u')
  await waitUntil(async () => (await objectIds()).includes(ids['ms-split']), 'u 回退切割')
  expect((await objectIds()).filter((id) => splitIds.includes(id)).length === 0, '一条 undo 恢复原立方体并删除两半')

  await selectObject(ids['ms-split'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-split'], '重新选中切割立方体')
  edit = await previewCommand('mesh.split cap on', 'split')
  expect(
    edit.pending.stats.positive.watertight === true && edit.pending.stats.negative.watertight === true,
    'cap on 预览：两半都水密',
    JSON.stringify(edit.pending.stats),
  )
  await typeCommand('mesh.split cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消切割封口预览')

  /* ───────── ⑦ 平面修剪：替换原对象 + 封口/面板水密 ───────── */
  await selectObject(ids['ms-trim'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-trim'], '选中修剪立方体')
  edit = await previewCommand('mesh.trim offset 0.5', 'trim')
  expect(
    edit.pending.stats.mode === 'plane' &&
      edit.pending.stats.keepSide === 'positive' &&
      edit.pending.stats.watertight.watertight === false,
    '平面修剪预览：保留正向侧、不封口不水密',
    JSON.stringify(edit.pending.stats),
  )
  promptState = await prompt()
  expect(
    typeof promptState?.custom?.text === 'string' && /修剪/.test(promptState.custom.text),
    'dock 提示行显示修剪统计',
    JSON.stringify(promptState?.custom?.text ?? null),
  )
  const depthBeforeTrim = await historyDepth()
  await applyCommand('mesh.trim apply')
  await waitUntil(async () => (await docMesh(ids['ms-trim']))?.triangleCount !== undefined, '修剪写入文档')
  expect((await historyDepth()) === depthBeforeTrim + 1, '修剪应用只产生一条 undo')
  const trimmed = await docMesh(ids['ms-trim'])
  const trimmedBounds = meshBounds(trimmed)
  expect(Math.abs(trimmedBounds.min[2] - 0.5) < 1e-6, '平面修剪后 z 从 0.5 开始', JSON.stringify(trimmedBounds))
  props = await propsText()
  expect(/水密\s*\|\s*否/.test(props), '面板平面修剪结果水密：否（未封口）', props)
  await screenshot('p250-02-trim-applied.png')
  await typeCommand('u')
  await waitUntil(async () => Math.abs(meshBounds(await docMesh(ids['ms-trim'])).min[2]) < 1e-6, 'u 回退修剪')

  await selectObject(ids['ms-trim'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-trim'], '重新选中修剪立方体')
  edit = await previewCommand('mesh.trim cap on', 'trim')
  expect(
    edit.pending.stats.watertight.watertight === true && edit.pending.stats.cappedLoops === 1,
    '封口修剪预览：水密、封 1 个切口环',
    JSON.stringify(edit.pending.stats),
  )
  await typeCommand('mesh.trim cancel')
  await waitUntil(async () => (await meshEditState()).pending === null, '取消封口修剪预览')

  /* ───────── ⑧ 边界修剪：选中网格 + 闭合多段线 ───────── */
  await selectMany([ids['ms-boundary'], boundaryPolylineId])
  await waitUntil(async () => (await state()).selectedIds.length === 2, '选中边界修剪网格+闭合线')
  edit = await previewCommand('mesh.trim boundary', 'trim')
  expect(
    edit.pending.stats.mode === 'boundary' &&
      edit.pending.stats.keepSide === 'inside' &&
      edit.pending.stats.watertight.watertight === true,
    '边界修剪预览：保留内部、水密',
    JSON.stringify(edit.pending.stats),
  )
  const depthBeforeBoundary = await historyDepth()
  await applyCommand('mesh.trim apply')
  await waitUntil(async () => (await docMesh(ids['ms-boundary'])) !== undefined, '边界修剪写入文档')
  expect((await historyDepth()) === depthBeforeBoundary + 1, '边界修剪应用只产生一条 undo')
  const boundaryTrimmed = await docMesh(ids['ms-boundary'])
  const boundaryBounds = meshBounds(boundaryTrimmed)
  expect(Math.abs(boundaryBounds.max[0] - 12.5) < 1e-6, '边界修剪后 x 最大 12.5', JSON.stringify(boundaryBounds))
  expect(Math.abs(Math.abs(signedVolume(boundaryTrimmed)) - 0.5) < 1e-5, '边界修剪体积 0.5 m³')
  await selectObject(ids['ms-boundary'])
  await wait(250)
  props = await propsText()
  expect(/水密\s*\|\s*是/.test(props), '面板边界修剪结果水密：是', props)
  await typeCommand('u')
  await waitUntil(async () => Math.abs(meshBounds(await docMesh(ids['ms-boundary'])).max[0] - 13) < 1e-6, 'u 回退边界修剪')

  /* ───────── ⑨ 合并：预览 → 应用（输入被替换）→ undo ───────── */
  await selectMany([ids['ms-join-a'], ids['ms-join-b']])
  await waitUntil(async () => (await state()).selectedIds.length === 2, '选中合并两个网格')
  const idsBeforeJoin = await objectIds()
  edit = await previewCommand('mesh.join', 'join')
  expect(
    edit.pending.stats.inputMeshes === 2 &&
      edit.pending.stats.outputTriangles === 24 &&
      edit.pending.stats.watertight.watertight === true,
    '合并预览：2 个网格 → 24 三角、水密',
    JSON.stringify(edit.pending.stats),
  )
  const depthBeforeJoin = await historyDepth()
  await applyCommand('mesh.join apply')
  await waitUntil(async () => !(await objectIds()).includes(ids['ms-join-a']), '合并删除输入')
  const joinedId = (await objectIds()).find((id) => !idsBeforeJoin.includes(id))
  expect(typeof joinedId === 'string', '合并应用创建一个新网格对象')
  expect((await historyDepth()) === depthBeforeJoin + 1, '合并应用只产生一条 undo')
  const joined = await docMesh(joinedId)
  expect(Math.abs(signedVolume(joined) - 2) < 1e-5, '合并结果体积 2 m³', String(signedVolume(joined)))
  expect(!(await objectIds()).includes(ids['ms-join-b']), '合并应用删除两个输入对象')
  await typeCommand('u')
  await waitUntil(async () => (await objectIds()).includes(ids['ms-join-a']), 'u 回退合并')
  expect((await objectIds()).includes(ids['ms-join-b']), '一条 undo 恢复两个输入对象')

  /* ───────── ⑩ 边线提取：边界环建多段线 + 一条 undo ───────── */
  await selectObject(ids['ms-plane'])
  await waitUntil(async () => (await state()).selectedId === ids['ms-plane'], '选中开口平面')
  const idsBeforeEdges = await objectIds()
  const depthBeforeEdges = await historyDepth()
  await typeCommand('mesh.extractedges')
  await waitUntil(async () => (await objectIds()).length > idsBeforeEdges.length, '边线创建多段线')
  const createdCurves = (await docObjects()).filter(
    (object) => !idsBeforeEdges.includes(object.id) && object.kind === 'polyline',
  )
  expect(createdCurves.length === 1, '开口平面提取 1 条闭合多段线', String(createdCurves.length))
  expect(createdCurves[0]?.closed === true, '平面边界线是闭合多段线')
  expect((await historyDepth()) === depthBeforeEdges + 1, '边线提取只产生一条 undo')
  await typeCommand('u')
  await waitUntil(async () => (await objectIds()).length === idsBeforeEdges.length, 'u 回退边线提取')

  /* ───────── ⑪ 失败保留原对象（零写入） ───────── */
  const depthBeforeFailure = await historyDepth()
  await typeCommand('mesh.split offset abc')
  await wait(200)
  expect(
    (await historyText()).includes('不是有效数字'),
    '非法切割偏移在客户端被拒绝',
    (await historyText()).slice(-160),
  )
  await selectObject(ids['ms-boundary'])
  await wait(200)
  await typeCommand('mesh.trim boundary')
  await wait(250)
  expect(
    (await historyText()).includes('闭合多段线') || (await historyText()).includes('边界'),
    '无闭合边界时按边界修剪被拒绝',
    (await historyText()).slice(-180),
  )
  const sameBoolean = await page.evaluate(
    (id) => window.__cad3dGeo.meshPreviewBoolean(id, id, 'union'),
    ids['ms-bool-a'],
  )
  expect(
    sameBoolean.ok === false && sameBoolean.code === 'mesh-invalid-parameter',
    '同一对象布尔被拒绝（mesh-invalid-parameter）',
    JSON.stringify(sameBoolean),
  )
  expect((await historyDepth()) === depthBeforeFailure, '失败用例零写入（undo 深度不变）', String(depthBeforeFailure))
  expect((await meshEditState()).pending === null, '失败预览不留 pending')

  /* ───────── ⑫ Esc 取消切割预览（零写入） ───────── */
  await selectObject(ids['ms-split'])
  await wait(200)
  edit = await previewCommand('mesh.split offset 0.5', 'split')
  expect(edit.preview?.visible === true, 'Esc 前切割预览已显示')
  await focusCanvas()
  await page.keyboard.press('Escape')
  await waitUntil(async () => {
    const current = await meshEditState()
    return current.pending === null && current.preview?.visible === false
  }, 'Esc 取消切割预览')
  expect((await meshEditState()).pending === null, 'Esc 后 pending 清空')
  expect((await objectIds()).includes(ids['ms-split']), 'Esc 取消后原网格仍在')

  /* ───────── ⑬ 回归 + 截图 + 控制台 / 原生弹窗 ───────── */
  expect((await objectIds()).includes('cv-1') || (await docObjects()).some((object) => object.kind === 'line'), '直线对象未受网格操作影响')
  await selectObject(ids['ms-trim'])
  await wait(200)
  await screenshot('p250-03-panel.png')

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p250-fatal.png') })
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
  note('# P250 验收日志（网格 M3：布尔 / 切割 / 修剪 / 合并 / 边线）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
