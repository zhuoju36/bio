/**
 * P281 真机验收：**网格编辑/布尔/切割/修剪/合并/边线/分析 + SDF 建体/组合/变换/预览/转网格**
 * 的 AI 工具（客户端注册表 → 真实会话 → 文档）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p281-acceptance.mjs
 *
 * 自起演示服务（端口 5306，隔离 /tmp/p281-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 5 个网格夹具：闭合立方体、错位立方体（布尔/合并）、开口盒（补洞/边界）、
 *     UV 球（曲率/统计）、2×2 开口平面（边线提取）+ 一个点（非网格拒绝）；
 *  ② 工具表：≥77 条 cad.*（后续阶段只增不减），阶段 4 的 15 条网格 + 10 条 SDF 全部在册，impact /
 *     required 与手册口径一致；
 *  ③ 网格只读分析：测量/曲率/拔模/统计/边分析只读（undo 深度与文档不变），
 *     返回值不含 values/segments 大数组；
 *  ④ 网格编辑：weld/cleanup/normals/smooth 各一条 undo；补洞把开口盒补闭合、
 *     undo 后边界恢复；
 *  ⑤ 布尔/切割/修剪/合并：结果对象/替换口径正确、源对象保留或按契约替换；
 *     每条只增加一条 undo，`u` 一次还原；切割平面不穿过网格时失败零写入；
 *  ⑥ 边线提取：新建多段线（一条 undo），undo 后对象数还原；
 *  ⑦ SDF：建球/盒、union、平移、分辨率、预览、转网格；树不写文档、预览零写入、
 *     转网格一条 undo、undo 不动 SDF 树；删除需 confirmed（不可撤销）；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥ 30。日志写 p281-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P281_PORT ?? 5306)
const EXTERNAL_BASE = process.env.BIO_P281_BASE ?? ''
const BASE = EXTERNAL_BASE === '' ? `http://127.0.0.1:${PORT}/` : EXTERNAL_BASE
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p281-arch-data'
const WORKSPACE_DIR = '/tmp/p281-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p281-verify-log.txt')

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

/** 开口盒：去掉顶面（4 条边界边、1 个洞），[0,1]³。 */
function openBox() {
  return {
    positions: [...CUBE_POSITIONS],
    indices: CUBE_INDICES.filter((_, index) => index < 6 || index >= 12),
  }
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

let browser = null
let page = null
let server = null
let fatal = null
const external = EXTERNAL_BASE !== ''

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
    ['ms-cube', cube([0, 0, 0]), '闭合立方体'],
    ['ms-cube-b', cube([0.5, 0, 0]), '错位立方体（布尔/合并用）'],
    ['ms-open', openBox(), '开口盒（补洞/边界用）'],
    ['ms-sphere', uvSphere([9, 0, 0]), 'UV 球 r=1（曲率/统计用）'],
    ['ms-plane', gridPlane([0, 4, 0]), '2×2 开口平面（边线提取用）'],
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
  const pointCreated = await postJson('/api/geo/objects', { kind: 'point', point: [20, 0, 0] })
  const pointId = pointCreated.json?.document?.objects?.at(-1)?.id
  expect(typeof pointId === 'string', 'API 创建点夹具（非网格拒绝用）', pointCreated.text.slice(0, 120))

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.message())
    await dialog.dismiss()
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
    60000,
  )
  note('页面已加载：三维视口 + 几何面板 + 几何会话')

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const sdfState = () => page.evaluate(() => window.__cad3dGeo.sdfState())
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  const callAiTool = (name, args, options) =>
    page.evaluate(
      ([toolName, toolArgs, callOptions]) =>
        window.__cad3dGeo.callAiTool(toolName, toolArgs, callOptions),
      [name, args ?? {}, options],
    )
  const depthOf = async () => (await geoState()).history?.depth ?? 0
  const objectIds = async () => (await geoState()).document?.objects?.map((object) => object.id) ?? []
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }
  const undo = () => page.evaluate(() => window.__cad3dGeo.session.undo())

  const initialIds = await objectIds()
  expect(initialIds.length === 6, '页面同步 6 个夹具（5 网格 + 1 点）', String(initialIds.length))

  /* ───────── ② 工具表：77 条 + 阶段 4 的工具 ───────── */
  const tools = await aiTools()
  const toolNames = tools.map((tool) => tool.name)
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  const requiredOf = (name) => tools.find((tool) => tool.name === name)?.required ?? []
  expect(Array.isArray(tools), 'aiTools() 返回数组')
  // P281 的快照是 77 条；P289/P292/P293/P294 等后续阶段继续追加工具。
  // 这里只钉“不少于 P281 的 77 条且阶段 4 工具都在册”，不把后续增长判成回归。
  expect(
    tools.length >= 77,
    `工具表 ≥77 条（52 + 15 网格 + 10 SDF；当前 ${tools.length}）`,
    String(tools.length),
  )
  expect(
    toolNames.every((name) => typeof name === 'string' && name.startsWith('cad.')),
    '工具表全部以 cad. 命名',
  )
  const meshTools = [
    'cad.mesh_weld',
    'cad.mesh_unweld',
    'cad.mesh_cleanup',
    'cad.mesh_normals',
    'cad.mesh_fill_holes',
    'cad.mesh_smooth',
    'cad.mesh_split',
    'cad.mesh_trim',
    'cad.mesh_join',
    'cad.mesh_extract_edges',
    'cad.mesh_boundary',
    'cad.mesh_curvature',
    'cad.mesh_draft',
    'cad.mesh_stats',
    'cad.mesh_analysis',
  ]
  const sdfTools = [
    'cad.sdf_get_state',
    'cad.sdf_create_primitive',
    'cad.sdf_combine',
    'cad.sdf_transform',
    'cad.sdf_set_resolution',
    'cad.sdf_set_bounds',
    'cad.sdf_select',
    'cad.sdf_delete',
    'cad.sdf_preview',
    'cad.sdf_to_mesh',
  ]
  expect(
    meshTools.every((name) => toolNames.includes(name)),
    '阶段 4 的 15 条网格工具全部在册',
    meshTools.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(
    sdfTools.every((name) => toolNames.includes(name)),
    '阶段 4 的 10 条 SDF 工具全部在册',
    sdfTools.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(
    ['cad.mesh_boundary', 'cad.mesh_curvature', 'cad.mesh_draft', 'cad.mesh_stats', 'cad.mesh_analysis', 'cad.sdf_preview', 'cad.sdf_get_state'].every(
      (name) => impactOf(name) === 'read',
    ),
    '网格/SDF 只读工具 impact=read',
    JSON.stringify(Object.fromEntries(['cad.mesh_boundary', 'cad.mesh_curvature', 'cad.mesh_draft', 'cad.mesh_stats', 'cad.mesh_analysis', 'cad.sdf_preview', 'cad.sdf_get_state'].map((name) => [name, impactOf(name)]))),
  )
  expect(
    ['cad.mesh_weld', 'cad.mesh_fill_holes', 'cad.mesh_split', 'cad.mesh_trim', 'cad.mesh_join', 'cad.mesh_extract_edges', 'cad.sdf_to_mesh'].every(
      (name) => impactOf(name) === 'reversible',
    ),
    '网格写工具 / SDF 转网格 impact=reversible（一条 undo）',
  )
  expect(impactOf('cad.sdf_delete') === 'irreversible', 'sdf_delete impact=irreversible（会话内无撤销）')
  expect(
    requiredOf('cad.mesh_split').includes('plane') &&
      requiredOf('cad.mesh_weld').includes('objectId') &&
      requiredOf('cad.sdf_combine').includes('idA') &&
      requiredOf('cad.sdf_combine').includes('idB') &&
      requiredOf('cad.sdf_create_primitive').includes('kind'),
    '阶段 4 关键工具 required 正确',
    JSON.stringify({
      split: requiredOf('cad.mesh_split'),
      combine: requiredOf('cad.sdf_combine'),
      primitive: requiredOf('cad.sdf_create_primitive'),
    }),
  )
  expect(
    String(tools.find((tool) => tool.name === 'cad.sdf_get_state')?.description ?? '').includes('不'),
    'sdf_get_state 明确说明树不进文档/无 undo',
  )
  await screenshot('p281-01-tools.png')

  /* ───────── ③ 只读分析：不写文档 ───────── */
  const readDepth = await depthOf()
  const readCount = (await objectIds()).length

  const measured = await callAiTool('cad.mesh_measure', { objectId: ids['ms-cube'] })
  expect(measured.ok === true, 'mesh_measure 立方体成功', JSON.stringify(measured).slice(0, 160))
  expect(Math.abs(measured.value?.volume - 1) < 1e-6, 'mesh_measure 体积=1', String(measured.value?.volume))
  expect(measured.value?.triangleCount === 12, 'mesh_measure 三角数=12', String(measured.value?.triangleCount))

  const curvature = await callAiTool('cad.mesh_curvature', {
    objectId: ids['ms-sphere'],
    curvature: 'gaussian',
  })
  expect(curvature.ok === true, 'mesh_curvature 球面成功', JSON.stringify(curvature).slice(0, 160))
  expect(
    Number.isFinite(curvature.value?.mean) && Math.abs(curvature.value.mean - 1) < 0.2,
    'mesh_curvature 球面高斯曲率均值≈1',
    String(curvature.value?.mean),
  )
  expect(Object.hasOwn(curvature.value ?? {}, 'values') === false, '曲率返回值不含逐顶点 values')

  const draft = await callAiTool('cad.mesh_draft', { objectId: ids['ms-cube'], direction: 'z' })
  expect(draft.ok === true, 'mesh_draft 立方体成功', JSON.stringify(draft).slice(0, 160))
  expect(
    draft.value?.horizontalFaces === 4 && draft.value?.verticalFaces === 8,
    'mesh_draft +Z：水平 4 / 竖直 8',
    JSON.stringify({ h: draft.value?.horizontalFaces, v: draft.value?.verticalFaces }),
  )

  const stats = await callAiTool('cad.mesh_stats', { objectId: ids['ms-cube'] })
  expect(stats.ok === true, 'mesh_stats 立方体成功', JSON.stringify(stats).slice(0, 160))
  expect(Math.abs(stats.value?.volume - 1) < 1e-9, 'mesh_stats 体积=1', String(stats.value?.volume))
  expect(stats.value?.massProperties?.watertight === true, 'mesh_stats 水密=true')

  const boundaryOpen = await callAiTool('cad.mesh_boundary', { objectId: ids['ms-open'] })
  expect(boundaryOpen.ok === true, 'mesh_boundary 开口盒成功', JSON.stringify(boundaryOpen).slice(0, 160))
  expect(boundaryOpen.value?.boundaryEdges === 4, '开口盒边界边=4', String(boundaryOpen.value?.boundaryEdges))
  expect(boundaryOpen.value?.loopCount === 1, '开口盒边界环=1', String(boundaryOpen.value?.loopCount))

  const edgeAnalysis = await callAiTool('cad.mesh_analysis', { objectId: ids['ms-open'] })
  expect(edgeAnalysis.ok === true, 'mesh_analysis 开口盒成功', JSON.stringify(edgeAnalysis).slice(0, 160))
  expect(
    edgeAnalysis.value?.boundaryEdges === 4 && edgeAnalysis.value?.nonManifoldEdges === 0,
    'mesh_analysis：边界 4 / 非流形 0',
    JSON.stringify(edgeAnalysis.value),
  )
  expect(
    Object.hasOwn(edgeAnalysis.value ?? {}, 'boundarySegments') === false,
    '边分析返回值不含逐段 segments',
  )
  expect((await depthOf()) === readDepth, '只读分析不增加 undo 深度')
  expect((await objectIds()).length === readCount, '只读分析不新增/删除对象')
  await screenshot('p281-02-analysis.png')

  /* ───────── ④ 网格编辑：一条 undo + 补洞闭合 ───────── */
  const beforeFill = await callAiTool('cad.mesh_boundary', { objectId: ids['ms-open'] })
  const depthBeforeFill = await depthOf()
  const filled = await callAiTool('cad.mesh_fill_holes', {
    objectId: ids['ms-open'],
    maxBoundaryEdges: 64,
  })
  expect(filled.ok === true, 'mesh_fill_holes 成功', JSON.stringify(filled).slice(0, 200))
  expect(Number.isFinite(filled.value?.filledHoles) && filled.value.filledHoles >= 1, '补洞数≥1', String(filled.value?.filledHoles))
  expect(filled.value?.boundaryEdges === 0, '补洞后边界边=0', String(filled.value?.boundaryEdges))
  expect((await depthOf()) === depthBeforeFill + 1, '补洞只增加 1 条 undo')
  const afterFill = await callAiTool('cad.mesh_boundary', { objectId: ids['ms-open'] })
  expect(afterFill.value?.boundaryEdges === 0, '补洞后复测边界闭合')
  await undo()
  expect((await depthOf()) === depthBeforeFill, 'undo 后补洞回到原深度')
  const restored = await callAiTool('cad.mesh_boundary', { objectId: ids['ms-open'] })
  expect(
    restored.value?.boundaryEdges === beforeFill.value?.boundaryEdges,
    'undo 后开口盒边界恢复',
    `${restored.value?.boundaryEdges} vs ${beforeFill.value?.boundaryEdges}`,
  )

  for (const [tool, args] of [
    ['cad.mesh_weld', { objectId: ids['ms-cube'], tolerance: 0.0001 }],
    ['cad.mesh_cleanup', { objectId: ids['ms-cube'] }],
    ['cad.mesh_normals', { objectId: ids['ms-cube'], mode: 'unify' }],
    ['cad.mesh_smooth', { objectId: ids['ms-cube'], method: 'laplacian', iterations: 1 }],
  ]) {
    const depthBefore = await depthOf()
    const result = await callAiTool(tool, args)
    expect(result.ok === true, `${tool} 成功`, JSON.stringify(result).slice(0, 200))
    expect((await depthOf()) === depthBefore + 1, `${tool} 只增加 1 条 undo`)
    await undo()
    expect((await depthOf()) === depthBefore, `${tool} undo 后深度还原`)
  }
  await screenshot('p281-03-edit.png')

  /* ───────── ⑤ 布尔 / 切割 / 修剪 / 合并 ───────── */
  const booleanDepth = await depthOf()
  const booleanCount = (await objectIds()).length
  const booleanResult = await callAiTool('cad.mesh_boolean', {
    idA: ids['ms-cube'],
    idB: ids['ms-cube-b'],
    op: 'union',
  })
  expect(booleanResult.ok === true, 'mesh_boolean union 成功', JSON.stringify(booleanResult).slice(0, 200))
  expect(typeof booleanResult.value?.objectId === 'string', '布尔返回新网格 id')
  expect((await objectIds()).length === booleanCount + 1, '布尔新增 1 个对象（源对象保留）')
  expect((await objectIds()).includes(ids['ms-cube']), '布尔源对象 A 保留')
  expect((await depthOf()) === booleanDepth + 1, '布尔只增加 1 条 undo')
  await undo()
  expect((await objectIds()).length === booleanCount, 'undo 后布尔结果移除')

  const splitDepth = await depthOf()
  const splitResult = await callAiTool('cad.mesh_split', {
    objectId: ids['ms-cube'],
    plane: { origin: [0.5, 0.5, 0.5], normal: [0, 0, 1] },
    cap: true,
  })
  expect(splitResult.ok === true, 'mesh_split 成功', JSON.stringify(splitResult).slice(0, 200))
  expect(Array.isArray(splitResult.value?.ids) && splitResult.value.ids.length === 2, '切割产出 2 个新网格')
  const splitCount = (await objectIds()).length
  expect(splitCount === booleanCount + 1, '切割后对象数 +1（删 1 建 2）', String(splitCount))
  expect((await depthOf()) === splitDepth + 1, '切割只增加 1 条 undo')
  await undo()
  expect((await objectIds()).includes(ids['ms-cube']), 'undo 后原立方体恢复')

  const trimDepth = await depthOf()
  const trimResult = await callAiTool('cad.mesh_trim', {
    objectId: ids['ms-cube'],
    plane: { origin: [0.5, 0.5, 0.5], normal: [0, 0, 1] },
    keepSide: 'positive',
    cap: true,
  })
  expect(trimResult.ok === true, 'mesh_trim 平面修剪成功', JSON.stringify(trimResult).slice(0, 200))
  expect(
    Math.abs((trimResult.value?.volume ?? 0) - 0.5) < 0.05,
    '修剪后体积≈0.5',
    String(trimResult.value?.volume),
  )
  expect((await depthOf()) === trimDepth + 1, '修剪只增加 1 条 undo')
  await undo()
  const restoredCube = await callAiTool('cad.mesh_measure', { objectId: ids['ms-cube'] })
  expect(
    Math.abs((restoredCube.value?.volume ?? 0) - 1) < 0.05,
    'undo 后立方体体积还原',
    String(restoredCube.value?.volume),
  )

  const joinDepth = await depthOf()
  const joinCount = (await objectIds()).length
  const joinResult = await callAiTool('cad.mesh_join', {
    objectIds: [ids['ms-cube'], ids['ms-cube-b']],
    tolerance: 0.001,
  })
  expect(joinResult.ok === true, 'mesh_join 成功', JSON.stringify(joinResult).slice(0, 200))
  expect((await objectIds()).length === joinCount - 1, '合并后对象数 -1（多输入换 1 个新对象）')
  expect((await objectIds()).includes(ids['ms-cube']) === false, '合并后源对象被替换')
  expect((await depthOf()) === joinDepth + 1, '合并只增加 1 条 undo')
  await undo()
  expect((await objectIds()).includes(ids['ms-cube']), 'undo 后合并源对象恢复')

  const failedSplit = await callAiTool('cad.mesh_split', {
    objectId: ids['ms-cube'],
    plane: { origin: [0.5, 0.5, 10], normal: [0, 0, 1] },
  })
  expect(failedSplit.ok === false, '切割平面不穿过网格 → 失败')
  expect(String(failedSplit.error ?? '').includes('没有穿过'), '切割失败原文可操作', String(failedSplit.error))
  expect((await objectIds()).includes(ids['ms-cube']), '切割失败零写入（原对象仍在）')
  await screenshot('p281-04-combine.png')

  /* ───────── ⑥ 边线提取：一条 undo ───────── */
  const extractDepth = await depthOf()
  const extractCount = (await objectIds()).length
  const extracted = await callAiTool('cad.mesh_extract_edges', {
    objectId: ids['ms-plane'],
    boundary: true,
    feature: false,
  })
  expect(extracted.ok === true, 'mesh_extract_edges 成功', JSON.stringify(extracted).slice(0, 200))
  expect((extracted.value?.created ?? 0) >= 1, '边线提取至少 1 条多段线', String(extracted.value?.created))
  expect((await objectIds()).length > extractCount, '边线提取新增文档对象')
  expect((await depthOf()) === extractDepth + 1, '边线提取只增加 1 条 undo')
  await undo()
  expect((await objectIds()).length === extractCount, 'undo 后边线对象移除')

  const badTarget = await callAiTool('cad.mesh_weld', { objectId: pointId })
  expect(badTarget.ok === false, '非网格目标 → 失败')
  expect(String(badTarget.error ?? '').includes('不是网格'), '非网格错误可操作', String(badTarget.error))

  /* ───────── ⑦ SDF：建体 / 组合 / 变换 / 分辨率 / 预览 / 转网格 ───────── */
  const sdf0 = await sdfState()
  expect(sdf0.objects?.length === 0, 'SDF 会话初始为空', String(sdf0.objects?.length))
  const docCountBeforeSdf = (await objectIds()).length
  const depthBeforeSdf = await depthOf()

  const sphere = await callAiTool('cad.sdf_create_primitive', { kind: 'sphere', r: 1 })
  expect(sphere.ok === true, 'SDF 建球成功', JSON.stringify(sphere).slice(0, 200))
  expect(sphere.value?.documentBacked === false, 'SDF 基元不进文档')
  const sphereId = sphere.value?.objectId
  const box = await callAiTool('cad.sdf_create_primitive', { kind: 'box', size: [1, 1, 1] })
  expect(box.ok === true, 'SDF 建盒成功', JSON.stringify(box).slice(0, 200))
  const boxId = box.value?.objectId
  expect((await sdfState()).objects?.length === 2, 'SDF 树有 2 个基元')
  expect((await objectIds()).length === docCountBeforeSdf, '建 SDF 基元不写文档')
  expect((await depthOf()) === depthBeforeSdf, '建 SDF 基元不占 undo')

  const combined = await callAiTool('cad.sdf_combine', {
    op: 'union',
    idA: sphereId,
    idB: boxId,
  })
  expect(combined.ok === true, 'SDF 组合成功', JSON.stringify(combined).slice(0, 200))
  expect((combined.value?.sources ?? []).length === 2, 'SDF 组合回源对象 id')
  const combinedId = combined.value?.objectId
  expect((await sdfState()).objects?.length === 3, 'SDF 组合新增 1 个对象（源保留）')

  const transformed = await callAiTool('cad.sdf_transform', {
    op: 'translate',
    id: combinedId,
    by: [0, 0, 0],
  })
  expect(transformed.ok === true, 'SDF 平移成功', JSON.stringify(transformed).slice(0, 200))
  expect(transformed.value?.objectId === combinedId, 'SDF 变换替换根节点（id 不变）')

  const resolution = await callAiTool('cad.sdf_set_resolution', { resolution: 96 })
  expect(resolution.ok === true, 'SDF 设置分辨率 96 成功', JSON.stringify(resolution).slice(0, 160))
  expect(resolution.value?.resolution === 96, 'SDF 分辨率=96', String(resolution.value?.resolution))

  const preview = await callAiTool('cad.sdf_preview', { id: combinedId })
  expect(preview.ok === true, 'SDF 预览成功', JSON.stringify(preview).slice(0, 200))
  expect((preview.value?.triangleCount ?? 0) > 0, 'SDF 预览三角数 > 0', String(preview.value?.triangleCount))
  expect((await objectIds()).length === docCountBeforeSdf, 'SDF 预览不写文档')
  expect((await depthOf()) === depthBeforeSdf, 'SDF 预览不占 undo')
  await screenshot('p281-05-sdf.png')

  const sdfMesh = await callAiTool('cad.sdf_to_mesh', { id: combinedId })
  expect(sdfMesh.ok === true, 'SDF 转网格成功', JSON.stringify(sdfMesh).slice(0, 200))
  expect(sdfMesh.value?.documentBacked === true, 'SDF 转网格返回 documentBacked=true')
  expect((await objectIds()).length === docCountBeforeSdf + 1, '转网格新增 1 个文档网格')
  expect((await depthOf()) === depthBeforeSdf + 1, '转网格只增加 1 条 undo')
  expect((await sdfState()).objects?.length === 3, '转网格后 SDF 树保留')
  await undo()
  expect((await objectIds()).length === docCountBeforeSdf, 'undo 移除转出的网格')
  expect((await sdfState()).objects?.length === 3, 'undo 不影响 SDF 树')

  const rejectedDelete = await callAiTool('cad.sdf_delete', { id: sphereId })
  expect(rejectedDelete.ok === false, 'SDF 删除未确认 → 注册表拒绝')
  expect(rejectedDelete.requiresConfirmation === true, 'SDF 删除返回 requiresConfirmation')
  expect((await sdfState()).objects?.length === 3, '拒绝后 SDF 树未变')

  const deleted = await callAiTool('cad.sdf_delete', { id: sphereId }, { confirmed: true })
  expect(deleted.ok === true, 'SDF 删除确认后成功', JSON.stringify(deleted).slice(0, 160))
  expect((await sdfState()).objects?.length === 2, 'SDF 删除后树对象数 -1')

  const badPrimitive = await callAiTool('cad.sdf_create_primitive', { kind: 'sphere' })
  expect(badPrimitive.ok === false, 'SDF 缺必填 r → 失败')
  expect(/半径/.test(String(badPrimitive.error ?? '')), 'SDF 基元错误可操作', String(badPrimitive.error))

  /* ───────── ⑧ 收尾：0 pageerror / 0 非预期 console error ───────── */
  await screenshot('p281-06-final.png')
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry.text))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole).slice(0, 400))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p281-fatal.png') })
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
  note('# P281 验收日志（网格编辑/布尔/分析 + SDF 建体/布尔/转网格 AI 工具）')
  note(`- 时间：${new Date().toISOString()}`)
  note(`- 端口：${PORT}（BIO_PROFILE=arch-scheme）`)
  note(`- 结论：${fatal === null ? 'PASS' : 'FAIL'}（${passed}/${checks.length}，失败 ${failed}）`)
  if (fatal !== null) note(`- 原因：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
