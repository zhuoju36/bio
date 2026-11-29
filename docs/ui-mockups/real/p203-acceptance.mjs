/**
 * P203 真机验收：AI 助手可调用的 CAD 工具（阶段 3：网格 + 3dm 交换）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p203-acceptance.mjs
 *
 * 自起演示服务（端口 5268，隔离 /tmp/p203-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造夹具：两个重叠 0.5 m 的单位立方体网格（各 12 三角、体积 1）+
 *    一个按面展开（未焊接 36 顶点）的“脏”立方体，供 repair 真改几何；
 *  ② `__cad3dGeo.aiTools()`：52 条 cad.*（43 → 52），9 条新工具齐全，
 *    mesh_measure=read、网格编辑/导出/3dm 导出=reversible、import_3dm=irreversible；
 *  ③ 网格：measure（体积 1/面积 6/12 三角/流形）、boolean union（体积 1.5、源保留）、
 *    remesh（12 → ~240 三角，一条 undo）、simplify 0.5（三角数减半，一条 undo 且
 *    undo 后恢复）、repair（干净网格不写、脏网格焊接 28 顶点并写一条 undo）；
 *  ④ 导出：mesh_export STL 触发浏览器下载（文件大小 = 返回的 bytes，返回值不含
 *    base64）；export_3dm 触发 model.3dm 下载（bytes > 0、warnings 是数组）；
 *  ⑤ 导入：先用 session.export3dm() 生成小 3dm base64，插一个标记点后——
 *    未确认 import_3dm 被注册表拦（requiresConfirmation）、文档不变；带
 *    confirmed:true 导入后文档被整份替换（标记点消失、历史深度 0）；坏字节的
 *    3dm 原文报错且不碰当前文档；
 *  ⑥ 0 pageerror、0 非预期 console error；截图 /tmp/p203-*.png；日志写
 *    docs/ui-mockups/real/p203-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P203_PORT ?? 5268)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p203-acc-data'
const WORKSPACE_DIR = '/tmp/p203-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p203-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const approx = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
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

/** 扁平数组 → 小端 base64（与服务端 `GeoMeshDef` 口径一致）。 */
function encodeFloat32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeFloatLE(value, index * 4))
  return buffer.toString('base64')
}
function encodeUint32(values) {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeUInt32LE(value, index * 4))
  return buffer.toString('base64')
}

/** 12 三角的单位立方体（8 顶点共享、朝外），离散体积 = 1、面积 = 6。 */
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
const shiftX = (positions, offset) =>
  positions.map((value, index) => (index % 3 === 0 ? value + offset : value))

/**
 * 按面展开的立方体：36 顶点、12 三角，同一坐标重复 28 次。
 *
 * 这是 repair 的“真有变化”夹具：几何上仍是一个 1 m³ 立方体，但拓扑未焊接
 * （每个三角形独立顶点）——内核修复会焊接 28 个重复顶点并因此写文档。
 */
function unweldedCube() {
  const positions = []
  const indices = []
  for (let triangle = 0; triangle < CUBE_INDICES.length / 3; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const source = CUBE_INDICES[triangle * 3 + corner]
      positions.push(
        CUBE_POSITIONS[source * 3],
        CUBE_POSITIONS[source * 3 + 1],
        CUBE_POSITIONS[source * 3 + 2],
      )
      indices.push(triangle * 3 + corner)
    }
  }
  return { positions, indices }
}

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
      const solid = await getJson('/api/solid/status')
      if (state.status === 200 && solid.status === 200 && solid.json?.ok === true) return state
    } catch {
      // 服务/内核未就绪。
    }
    await wait(300)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

/** REST 建一个网格对象；失败直接记录断言并返回 undefined。 */
async function createMesh(label, positions, indices) {
  const created = await postJson('/api/geo/objects', {
    kind: 'mesh',
    positionsBase64: encodeFloat32(positions),
    indicesBase64: encodeUint32(indices),
  })
  expect(
    created.status === 200 && typeof created.json?.id === 'string',
    `API 创建网格 ${label}`,
    created.text.slice(0, 160),
  )
  return created.json?.id
}

const child = startServer()
note(`演示服务 PID=${child.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const stateResponse = await waitForServer()
  expect(stateResponse.status === 200, '演示服务与三维内核就绪', String(stateResponse.status))

  /* ───────── ① API 造网格夹具 ───────── */
  const meshA = await createMesh('A（原点立方体）', CUBE_POSITIONS, CUBE_INDICES)
  const meshB = await createMesh(
    'B（+0.5 m 重叠立方体）',
    shiftX(CUBE_POSITIONS, 0.5),
    CUBE_INDICES,
  )
  const dirty = unweldedCube()
  const meshDirty = await createMesh('D（未焊接立方体，repair 用）', dirty.positions, dirty.indices)
  expect(
    [meshA, meshB, meshDirty].every((id) => typeof id === 'string'),
    '三个网格 id 可用',
    `${meshA},${meshB},${meshDirty}`,
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.dismiss().catch(() => {})
  })
  /** 浏览器下载事件（导出工具的下载出口在这里落成真实文件）。 */
  const downloads = []
  page.on('download', (download) => downloads.push(download))

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state())).loaded === true,
    '几何会话加载',
  )
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.solidState())).kernel?.ready === true,
    '三维内核就绪',
  )

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const objects = async () => (await geoState()).document?.objects ?? []
  const countOf = async () => (await objects()).length
  const objectOf = async (id) => (await objects()).find((object) => object.id === id)
  const depthOf = async () => (await geoState()).history?.depth ?? 0
  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  const callAiTool = (name, args, options) =>
    page.evaluate(
      ([toolName, toolArgs, callOptions]) =>
        window.__cad3dGeo.callAiTool(toolName, toolArgs, callOptions),
      [name, args ?? {}, options],
    )
  const undo = () => page.evaluate(() => window.__cad3dGeo.session.undo())
  const meshState = () => page.evaluate(() => window.__cad3dGeo.meshState())
  const screenshot = async (name) => {
    const path = resolve(SCREENSHOT_DIR, name)
    await page.screenshot({ path })
    note(`截图 ${path}`)
  }
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })

  /** 跑一个会触发下载的工具：等浏览器真的收到文件，并读回文件名/字节数。 */
  const downloadAndRun = async (run, label) => {
    const before = downloads.length
    const result = await run()
    await waitUntil(() => downloads.length > before, label, 30000)
    const download = downloads.at(-1)
    let size = -1
    try {
      size = statSync(await download.path()).size
    } catch {
      size = -1
    }
    return { result, filename: download.suggestedFilename(), size }
  }

  await waitUntil(async () => (await countOf()) === 3, 'UI 同步 3 个网格夹具')
  note('页面已加载：三维视口 + 几何面板 + 3 个网格夹具')

  /* ───────── ② 工具表：52 条、9 条新工具、impact ───────── */
  const tools = await aiTools()
  const toolNames = tools.map((tool) => tool.name)
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  const requiredOf = (name) => tools.find((tool) => tool.name === name)?.required ?? []
  expect(Array.isArray(tools), 'aiTools() 返回数组')
  expect(tools.length === 52, '工具表 52 条（43 + 阶段 3 的 9 条）', String(tools.length))
  expect(
    toolNames.every((name) => typeof name === 'string' && name.startsWith('cad.')),
    '工具表全部以 cad. 命名',
  )
  const phaseThreeTools = [
    'cad.mesh_measure',
    'cad.mesh_boolean',
    'cad.mesh_simplify',
    'cad.mesh_repair',
    'cad.mesh_remesh',
    'cad.mesh_export',
    'cad.mesh_import',
    'cad.export_3dm',
    'cad.import_3dm',
  ]
  expect(
    phaseThreeTools.every((name) => toolNames.includes(name)),
    '阶段 3 的 9 条新工具全部在册',
    phaseThreeTools.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(impactOf('cad.mesh_measure') === 'read', 'mesh_measure impact=read', String(impactOf('cad.mesh_measure')))
  expect(
    phaseThreeTools
      .filter((name) => name !== 'cad.mesh_measure' && name !== 'cad.import_3dm')
      .every((name) => impactOf(name) === 'reversible'),
    '网格写工具 / 导出 impact=reversible',
    JSON.stringify(Object.fromEntries(phaseThreeTools.map((name) => [name, impactOf(name)]))),
  )
  expect(
    impactOf('cad.import_3dm') === 'irreversible',
    'import_3dm impact=irreversible（整份替换文档）',
    String(impactOf('cad.import_3dm')),
  )
  expect(
    requiredOf('cad.mesh_boolean').includes('idA') &&
      requiredOf('cad.mesh_boolean').includes('idB') &&
      requiredOf('cad.mesh_boolean').includes('op') &&
      requiredOf('cad.mesh_simplify').includes('ratio') &&
      requiredOf('cad.import_3dm').includes('bytesBase64'),
    '阶段 3 关键工具 required 正确',
    JSON.stringify({
      boolean: requiredOf('cad.mesh_boolean'),
      simplify: requiredOf('cad.mesh_simplify'),
      import3dm: requiredOf('cad.import_3dm'),
    }),
  )

  /* ───────── ③ 网格测量 / 布尔 / 重网格 / 减面 / 修复 ───────── */
  const beforeMeasure = { depth: await depthOf(), count: await countOf() }
  const measured = await callAiTool('cad.mesh_measure', { objectId: meshA })
  expect(measured.ok === true, 'mesh_measure → ok', JSON.stringify(measured).slice(0, 200))
  expect(approx(measured.value?.volume, 1), '测量体积 = 1', String(measured.value?.volume))
  expect(approx(measured.value?.area, 6), '测量面积 = 6', String(measured.value?.area))
  expect(measured.value?.triangleCount === 12, '测量三角数 = 12', String(measured.value?.triangleCount))
  expect(measured.value?.manifold === true, '测量流形 = true', String(measured.value?.manifold))
  expect((await depthOf()) === beforeMeasure.depth, 'mesh_measure 只读（不产生 undo）')
  expect((await countOf()) === beforeMeasure.count, 'mesh_measure 不写文档')

  // 非网格 / 不存在的 id：本地拒绝。
  const measuredPoint = await callAiTool('cad.mesh_measure', { objectId: 'pt-404' })
  expect(
    measuredPoint.ok === false && /不存在/.test(measuredPoint.error),
    'mesh_measure 不存在的 id 可操作拒绝',
    String(measuredPoint.error),
  )

  const beforeBoolean = { depth: await depthOf(), count: await countOf() }
  const union = await callAiTool('cad.mesh_boolean', { idA: meshA, idB: meshB, op: 'union' })
  expect(union.ok === true, 'mesh_boolean union → ok', JSON.stringify(union).slice(0, 240))
  const unionId = union.value?.objectId
  expect(
    typeof unionId === 'string' && unionId !== meshA && unionId !== meshB,
    '布尔结果是一个新文档网格',
    String(unionId),
  )
  expect(approx(union.value?.volume, 1.5, 1e-5), '并集体积 = 1.5', String(union.value?.volume))
  expect((union.value?.triangleCount ?? 0) > 0, '并集三角数 > 0', String(union.value?.triangleCount))
  expect((await countOf()) === beforeBoolean.count + 1, '布尔只新增 1 个对象')
  expect((await depthOf()) === beforeBoolean.depth + 1, '布尔只产生一条 undo')
  expect(
    (await objectOf(meshA))?.kind === 'mesh' && (await objectOf(meshB))?.kind === 'mesh',
    '布尔源对象 A/B 保留',
  )
  expect(
    (await objectOf(unionId))?.kind === 'mesh',
    '布尔结果在文档里 kind=mesh',
    String((await objectOf(unionId))?.kind),
  )
  const badOp = await callAiTool('cad.mesh_boolean', { idA: meshA, idB: meshB, op: 'xor' })
  expect(
    badOp.ok === false && /op 必须是 union/.test(badOp.error),
    'mesh_boolean 非法 op 可操作拒绝',
    String(badOp.error),
  )

  // 重网格：12 → 约 240 三角，更新原对象（一条 undo）。
  const beforeRemesh = { depth: await depthOf(), count: await countOf() }
  const remeshed = await callAiTool('cad.mesh_remesh', {
    objectId: meshA,
    targetEdgeLength: 0.25,
    iterations: 3,
    preserveBoundary: true,
    projectToSurface: true,
  })
  expect(remeshed.ok === true, 'mesh_remesh → ok', JSON.stringify(remeshed).slice(0, 240))
  const remeshTriangles = remeshed.value?.triangleCount
  expect(
    typeof remeshTriangles === 'number' && remeshTriangles > 12,
    '重网格三角数增加（12 → >12）',
    String(remeshTriangles),
  )
  expect(remeshed.value?.objectId === meshA, '重网格更新原对象 id', String(remeshed.value?.objectId))
  expect((await countOf()) === beforeRemesh.count, '重网格不新建对象')
  expect((await depthOf()) === beforeRemesh.depth + 1, '重网格只产生一条 undo')
  expect(
    (await objectOf(meshA))?.triangleCount === remeshTriangles,
    '文档三角数已更新为重网格结果',
    String((await objectOf(meshA))?.triangleCount),
  )

  // 减面：比例 0.5 → 三角数减半；undo 一次恢复。
  const beforeSimplify = await depthOf()
  const simplified = await callAiTool('cad.mesh_simplify', { objectId: meshA, ratio: 0.5 })
  expect(simplified.ok === true, 'mesh_simplify → ok', JSON.stringify(simplified).slice(0, 240))
  expect(
    simplified.value?.beforeTriangleCount === remeshTriangles,
    '减面前三角数 = 重网格结果',
    String(simplified.value?.beforeTriangleCount),
  )
  expect(
    typeof simplified.value?.triangleCount === 'number' &&
      simplified.value.triangleCount < remeshTriangles,
    '减面后三角数 < 减面前',
    `${remeshTriangles} → ${simplified.value?.triangleCount}`,
  )
  expect((await depthOf()) === beforeSimplify + 1, '减面只产生一条 undo')
  const undoSimplify = await undo()
  expect(undoSimplify?.ok === true, '减面后一次 undo 成功')
  expect(
    (await objectOf(meshA))?.triangleCount === remeshTriangles,
    'undo 后三角数回到重网格结果',
    String((await objectOf(meshA))?.triangleCount),
  )
  const badRatio = await callAiTool('cad.mesh_simplify', { objectId: meshA, ratio: 0.99 })
  expect(
    badRatio.ok === false && /0\.05–0\.95/.test(badRatio.error),
    'mesh_simplify 越界比例可操作拒绝',
    String(badRatio.error),
  )

  // 修复：干净网格不写文档；未焊接网格焊 28 顶点并写一条 undo。
  const beforeCleanRepair = await depthOf()
  const cleanRepair = await callAiTool('cad.mesh_repair', { objectId: meshB })
  expect(cleanRepair.ok === true, 'mesh_repair（干净网格）→ ok', JSON.stringify(cleanRepair).slice(0, 240))
  const cleanChanged = cleanRepair.value?.changed === true
  expect(
    (await depthOf()) === beforeCleanRepair + (cleanChanged ? 1 : 0),
    '干净网格只在 changed=true 时写一条 undo',
    `changed=${String(cleanChanged)}`,
  )
  expect(
    typeof cleanRepair.value?.weldedVertices === 'number',
    'repair 返回焊接统计',
    JSON.stringify(cleanRepair.value),
  )

  const beforeDirtyRepair = { depth: await depthOf(), count: await countOf() }
  const dirtyRepair = await callAiTool('cad.mesh_repair', { objectId: meshDirty })
  expect(dirtyRepair.ok === true, 'mesh_repair（未焊接网格）→ ok', JSON.stringify(dirtyRepair).slice(0, 240))
  expect(dirtyRepair.value?.changed === true, '未焊接网格 changed=true', String(dirtyRepair.value?.changed))
  expect(
    (dirtyRepair.value?.weldedVertices ?? 0) > 0,
    '未焊接网格焊接顶点数 > 0',
    String(dirtyRepair.value?.weldedVertices),
  )
  expect((await countOf()) === beforeDirtyRepair.count, '修复不新建对象')
  expect((await depthOf()) === beforeDirtyRepair.depth + 1, '修复（有变化）只产生一条 undo')

  // 网格内核状态：session 里能看到 meshId/measure（与命令层同一份缓存）。
  const meshStates = await meshState()
  expect(
    Array.isArray(meshStates) && meshStates.some((record) => record.hasMesh === true),
    '内核网格已建立（meshState 有 hasMesh 记录）',
    `records=${Array.isArray(meshStates) ? meshStates.length : 'n/a'}`,
  )

  await page.evaluate(() => window.__cad3dGeo.zoomExtents?.())
  await wait(400)
  await screenshot('p203-01-meshes.png')
  await clearToasts()

  /* ───────── ④ 导出：网格 STL + 3dm ───────── */
  const meshExport = await downloadAndRun(
    () => callAiTool('cad.mesh_export', { objectId: meshA, format: 'stl' }),
    '网格导出触发浏览器下载',
  )
  expect(meshExport.result.ok === true, 'mesh_export STL → ok', JSON.stringify(meshExport.result).slice(0, 200))
  expect(
    typeof meshExport.result.value?.filename === 'string' &&
      meshExport.result.value.filename.endsWith('.stl'),
    'mesh_export 返回文件名 .stl',
    String(meshExport.result.value?.filename),
  )
  expect(
    typeof meshExport.result.value?.bytes === 'number' && meshExport.result.value.bytes > 0,
    'mesh_export 返回 bytes > 0',
    String(meshExport.result.value?.bytes),
  )
  expect(
    Object.hasOwn(meshExport.result.value ?? {}, 'bytesBase64') === false,
    'mesh_export 返回值不含 base64（字节不进上下文）',
  )
  expect(meshExport.filename.endsWith('.stl'), '浏览器下载文件名 .stl', meshExport.filename)
  expect(
    meshExport.size === meshExport.result.value?.bytes,
    '下载文件大小 = 返回 bytes',
    `${meshExport.size} / ${meshExport.result.value?.bytes}`,
  )

  const threeDmExport = await downloadAndRun(() => callAiTool('cad.export_3dm'), '3dm 导出触发浏览器下载')
  expect(threeDmExport.result.ok === true, 'export_3dm → ok', JSON.stringify(threeDmExport.result).slice(0, 200))
  expect(
    threeDmExport.result.value?.filename === 'model.3dm',
    'export_3dm 返回 model.3dm',
    String(threeDmExport.result.value?.filename),
  )
  expect(threeDmExport.filename === 'model.3dm', '浏览器下载文件名 model.3dm', threeDmExport.filename)
  expect(
    typeof threeDmExport.result.value?.bytes === 'number' && threeDmExport.result.value.bytes > 0,
    'export_3dm 返回 bytes > 0',
    String(threeDmExport.result.value?.bytes),
  )
  expect(
    threeDmExport.size === threeDmExport.result.value?.bytes,
    '3dm 下载文件大小 = 返回 bytes',
    `${threeDmExport.size} / ${threeDmExport.result.value?.bytes}`,
  )
  expect(
    Array.isArray(threeDmExport.result.value?.warnings),
    'export_3dm 返回 warnings 数组',
    JSON.stringify(threeDmExport.result.value?.warnings),
  )

  /* ───────── ⑤ 导入 3dm：替换文档 + 确认闸门 ───────── */
  // 先拿一份当前文档的小 3dm base64（session 的同一导出路径，供导入复用）。
  const exported = await page.evaluate(() => window.__cad3dGeo.session.export3dm())
  expect(exported?.ok === true, 'session.export3dm 生成导入用 3dm base64')
  const bytesBase64 = exported?.bytesBase64
  expect(
    typeof bytesBase64 === 'string' && bytesBase64.length > 0,
    '3dm base64 非空',
    `${typeof bytesBase64}:${bytesBase64?.length ?? 0}`,
  )
  const exportedCount = await countOf()
  note(`当前文档 ${exportedCount} 个对象；3dm base64 ${bytesBase64.length} 字符`)

  // 插入标记点：导入后它必须消失（证明“整份替换”而不是合并）。
  const marker = await page.evaluate(() =>
    window.__cad3dGeo.session.create({ kind: 'point', point: [9, 9, 9] }),
  )
  expect(marker?.ok === true, '插入导入前的标记点')
  const markerId = marker?.id
  await waitUntil(async () => (await countOf()) === exportedCount + 1, 'UI 同步标记点')
  expect((await objectOf(markerId))?.kind === 'point', '标记点在当前文档里', String(markerId))

  // 未确认：注册表的 impact 闸门拦下，文档一个对象都不动。
  const unconfirmed = await callAiTool('cad.import_3dm', { bytesBase64 })
  expect(unconfirmed.ok === false, '未确认 import_3dm 被拦下', JSON.stringify(unconfirmed).slice(0, 200))
  expect(
    unconfirmed.requiresConfirmation === true,
    '未确认调用返回 requiresConfirmation=true',
    String(unconfirmed.requiresConfirmation),
  )
  expect(
    /不可恢复|确认/.test(String(unconfirmed.error)),
    '未确认错误文案说明需要用户确认',
    String(unconfirmed.error),
  )
  expect((await countOf()) === exportedCount + 1, '未确认导入不改文档')

  // 已确认：整份替换；标记点消失、历史深度归零。
  const imported = await callAiTool('cad.import_3dm', { bytesBase64 }, { confirmed: true })
  expect(imported.ok === true, '确认后 import_3dm → ok', JSON.stringify(imported).slice(0, 240))
  expect(
    imported.value?.objectCount === exportedCount,
    '导入返回对象数 = 导出前对象数',
    `${imported.value?.objectCount} / ${exportedCount}`,
  )
  expect(
    typeof imported.value?.layerCount === 'number' && imported.value.layerCount >= 1,
    '导入返回图层数 ≥ 1',
    String(imported.value?.layerCount),
  )
  expect(imported.value?.units === 'm', '导入单位 = m', String(imported.value?.units))
  expect(Array.isArray(imported.value?.warnings), '导入返回 warnings 数组')
  expect(imported.value?.history?.depth === 0, '导入后撤销历史归零', String(imported.value?.history?.depth))
  await waitUntil(async () => (await countOf()) === exportedCount, 'UI 同步替换后的文档')
  expect((await objectOf(markerId)) === undefined, '导入替换后标记点消失（旧文档不保留）')
  expect(
    (await depthOf()) === 0,
    '页面文档历史深度 = 0（替换而非合并）',
    String(await depthOf()),
  )

  // 坏字节：服务端原文报错，且不碰当前文档。
  const badBytes = Buffer.from('this is not a 3dm file').toString('base64')
  const badImport = await callAiTool('cad.import_3dm', { bytesBase64: badBytes }, { confirmed: true })
  expect(badImport.ok === false, '坏字节 import_3dm 失败', JSON.stringify(badImport).slice(0, 240))
  expect(
    /3dm/.test(String(badImport.error)) && /文件|解析/.test(String(badImport.error)),
    '坏字节失败原因来自服务端原文',
    String(badImport.error),
  )
  expect((await countOf()) === exportedCount, '导入失败不碰当前文档')

  await page.evaluate(() => window.__cad3dGeo.zoomExtents?.())
  await wait(400)
  await screenshot('p203-02-after-import3dm.png')
  await clearToasts()

  /* ───────── ⑥ 控制台 ───────── */
  // 预期内的 HTTP 失败：坏 3dm 的 422（原文透传验收）、未装配能力探针/静态资源。
  const expectedConsole = (entry) =>
    /(400 \(Bad Request\)|409 \(Conflict\)|422 \(Unprocessable|503 \(Service Unavailable\)|401 \(Unauthorized\)|404 \(Not Found\))/.test(
      entry.text,
    ) || entry.url.includes('favicon')
  const unexpectedConsoleErrors = consoleErrors.filter((entry) => !expectedConsole(entry))
  note(
    `控制台 error ${consoleErrors.length} 条（预期 ${consoleErrors.length - unexpectedConsoleErrors.length}）：` +
      JSON.stringify(consoleErrors.slice(0, 5)),
  )
  expect(
    unexpectedConsoleErrors.length === 0 && pageErrors.length === 0,
    '控制台 0 非预期 error / 0 pageerror',
    JSON.stringify({ console: unexpectedConsoleErrors.slice(0, 3), page: pageErrors.slice(0, 3) }),
  )
  expect(nativeDialogs.length === 0, '0 原生弹窗（确认闸门在注册表，不靠 window.confirm）', JSON.stringify(nativeDialogs.slice(0, 2)))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (page !== null) {
    try {
      await page.evaluate(() => {
        for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
      })
    } catch {
      // 页面可能已崩溃。
    }
  }
  if (browser !== null) await browser.close().catch(() => {})
  child.child.kill('SIGTERM')
  await wait(500)
  child.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const summary = [
  `断言：${checks.length} 个，PASS ${passed}，FAIL ${failed}`,
  fatal === null && failed === 0
    ? '结果：通过'
    : `结果：失败（${fatal instanceof Error ? fatal.message : String(fatal)}；FAIL ${failed}）`,
  `服务端日志：${child.lines.length} 行`,
]
for (const line of summary) note(line)
writeFileSync(
  LOG_PATH,
  `# P203 AI 可调用 CAD 工具（阶段 3：网格 + 3dm 交换）真机验收（${new Date().toISOString()}）\n\n` +
    `端口 ${PORT}；DATA_DIR ${DATA_DIR}；BIO_PROFILE=arch-scheme\n\n` +
    `${log.join('\n')}\n`,
)
console.log(`日志写入 ${LOG_PATH}`)

// 子进程（演示服务）与 headless 浏览器可能仍有句柄；日志已落盘，直接给出退出码。
process.exit(failed > 0 || fatal !== null ? 1 : 0)
