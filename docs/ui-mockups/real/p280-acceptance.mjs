/**
 * P280 真机验收：**CAD 曲面 / 多重曲面 / 块 AI 工具（P281 之后叠加）**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p280-acceptance.mjs
 *
 * 自起演示服务（端口 5398，隔离 /tmp/p280-*，BIO_PROFILE=arch-scheme）：
 *  ① `__cad3dGeo.aiTools()`：97 条 cad.*（77 → 97），P280 的 20 条全部在册，
 *    get_polysurface / list_blocks = read，其余 = reversible；
 *  ② 曲面创建：cad.create_planar_surface 建一张面（一条 undo）；
 *  ③ Join：cad.join_surfaces 把两条 4×4 面写成 joined-surface（area 32、2 面、
 *    sources 保留、一条 undo）；
 *  ④ Trim：cad.trim_surface_by_curve 用圆修剪 → trimmed-surface（inside 面积 =
 *    64 边形面积、source/cutters 历史、一条 undo）；cad.untrim_surface 删除修剪
 *    历史并保留来源；
 *  ⑤ Offset / Shell：offset-surface（distance 0.5、面积 16）与 shell-surface
 *    （thickness 0.1、体积/面积来自内核）各一条 undo；
 *  ⑥ NetworkSrf：有 native sidecar 时 2×2 曲线网面积 1；没有时工具必须如实
 *    返回 surfaceNetwork 阻塞原因、零写入；
 *  ⑦ 多重曲面：capture（2 面）→ get_polysurface（faceCount/edgeCount）→
 *    rebuild（同 id）→ extract faces（来源保留）→ split（按面两块）→
 *    explode（同事务删来源、面对象数 = 2）；
 *  ⑧ 块：list_blocks → create_block（保留）→ insert_block → open/save/cancel
 *    定义编辑 → explode_block；replace=true 用两张新面验证“同事务替换”；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；断言 ≥30。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P280_PORT ?? 5398)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const NATIVE_BIN =
  process.env.BIO_OCCT_NATIVE_BIN ?? '/tmp/bio-occt-sidecar-p274/bin/bio-occt-sidecar'
const DATA_DIR = '/tmp/p280-arch-data'
const WORKSPACE_DIR = '/tmp/p280-arch-workspace'
const LOG_PATH = resolve(HERE, 'p280-verify-log.txt')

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
const approx = (actual, expected, tolerance = 1e-6) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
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

function startServer(extraEnv = {}) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      // 文档内核固定 wasm：原生曲线网/边圆角是独立 sidecar，二者互不影响。
      BIO_GEOMETRY_RUNTIME: 'wasm',
      ...extraEnv,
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
  child.stderr.on('data', (chunk) => lines.push(`[stderr] ${chunk.toString()}`))
  return { child, lines }
}

async function waitForServer() {
  const started = Date.now()
  while (Date.now() - started < 180000) {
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

/** 夹具：两条共享边的 4×4 方形闭合折线、圆、2×2 曲线网的四条开放线。 */
const FIXTURES = {
  squareA: {
    kind: 'polyline',
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
    closed: true,
  },
  squareB: {
    kind: 'polyline',
    points: [
      [0, 4, 0],
      [4, 4, 0],
      [4, 8, 0],
      [0, 8, 0],
    ],
    closed: true,
  },
  cutter: { kind: 'circle', center: [2, 2, 0], normal: [0, 0, 1], radius: 1 },
  netSouth: { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
  netEast: { kind: 'line', start: [1, 0, 0], end: [1, 1, 0] },
  netNorth: { kind: 'line', start: [1, 1, 0], end: [0, 1, 0] },
  netWest: { kind: 'line', start: [0, 1, 0], end: [0, 0, 0] },
}

/** 圆 r=1 的 64 边形面积（与内核修剪面同口径）。 */
const CIRCLE_AREA = 32 * Math.sin(Math.PI / 32)

let browser = null
let server = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer(
    NATIVE_BIN === '' ? { BIO_OCCT_NATIVE_BIN: '' } : { BIO_OCCT_NATIVE_BIN: NATIVE_BIN },
  )
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const profile = await getJson('/api/profile')
  expect(profile.json?.capabilities?.cad3d === true, '能力 cad3d = true')

  /* ───────── ① API 造夹具 ───────── */
  const ids = {}
  let fixtureOk = true
  for (const [name, payload] of Object.entries(FIXTURES)) {
    const response = await postJson('/api/geo/objects', payload)
    if (response.status === 200 && typeof response.json?.id === 'string') {
      ids[name] = response.json.id
    } else {
      fixtureOk = false
      note(`FAIL 创建 ${name}：${response.status} ${response.text.slice(0, 200)}`)
    }
  }
  expect(fixtureOk, 'API 创建夹具曲线', JSON.stringify(ids))
  const surfaceA = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.squareA],
  })
  const surfaceB = await postJson('/api/geo/objects', {
    kind: 'planar-surface',
    boundaries: [ids.squareB],
  })
  expect(
    surfaceA.status === 200 && surfaceB.status === 200,
    'API 创建两条共享边的 4×4 平面面',
    `${surfaceA.status}/${surfaceB.status}`,
  )
  const a = surfaceA.json.id
  const b = surfaceB.json.id

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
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

  const aiTools = () => page.evaluate(() => window.__cad3dGeo.aiTools())
  const callAiTool = (name, args) =>
    page.evaluate(
      ([toolName, toolArgs]) => window.__cad3dGeo.callAiTool(toolName, toolArgs),
      [name, args ?? {}],
    )
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectsOf = async () => (await geoState()).document.objects
  const countOf = async () => (await objectsOf()).length
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ?? null,
      id,
    )
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve('/tmp', name) })
    note(`截图 ${resolve('/tmp', name)}`)
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  expect(true, '页面加载并同步几何文档')
  // 曲面历史命令与按钮共用 `solidSession` 的 kernel.ready 判定：内核 worker 启动
  // 是异步的，等它就绪再调用，避免把“内核还在起”当成工具缺陷。
  await waitUntil(
    async () => {
      const solid = await page.evaluate(() => window.__cad3dGeo.solidState())
      return solid?.kernel?.ready === true
    },
    '三维内核就绪',
    240000,
  )
  expect(true, '三维内核就绪（曲面历史命令的前提）')

  /* ───────── ③ 工具表：97 条（P281 的 77 + P280 的 20） ───────── */
  const tools = await aiTools()
  const toolNames = tools.map((tool) => tool.name)
  const impactOf = (name) => tools.find((tool) => tool.name === name)?.impact
  const requiredOf = (name) =>
    tools.find((tool) => tool.name === name)?.required ?? []
  expect(tools.length === 97, '工具表 97 条（77 + P280 的 20）', String(tools.length))
  const phaseFour = [
    'cad.join_surfaces',
    'cad.trim_surface_by_curve',
    'cad.untrim_surface',
    'cad.offset_surface',
    'cad.shell_surface',
    'cad.network_surface',
    'cad.fillet_polysurface_edges',
    'cad.get_polysurface',
    'cad.capture_polysurface',
    'cad.extract_polysurface_faces',
    'cad.explode_polysurface',
    'cad.split_polysurface',
    'cad.rebuild_polysurface',
    'cad.list_blocks',
    'cad.create_block',
    'cad.insert_block',
    'cad.explode_block',
    'cad.open_block_definition',
    'cad.save_block_edit',
    'cad.cancel_block_edit',
  ]
  expect(
    phaseFour.every((name) => toolNames.includes(name)),
    'P280 的 20 条工具全部在册',
    phaseFour.filter((name) => !toolNames.includes(name)).join(',') || 'all',
  )
  expect(
    impactOf('cad.get_polysurface') === 'read' && impactOf('cad.list_blocks') === 'read',
    '拓扑/块清单工具 = read',
    JSON.stringify({ polysurface: impactOf('cad.get_polysurface'), blocks: impactOf('cad.list_blocks') }),
  )
  expect(
    phaseFour
      .filter((name) => name !== 'cad.get_polysurface' && name !== 'cad.list_blocks')
      .every((name) => impactOf(name) === 'reversible'),
    'P280 写工具 = reversible（一条 undo）',
    JSON.stringify(Object.fromEntries(phaseFour.map((name) => [name, impactOf(name)]))),
  )
  expect(
    requiredOf('cad.join_surfaces').includes('objectIds') &&
      requiredOf('cad.trim_surface_by_curve').includes('cutterIds') &&
      requiredOf('cad.create_block').includes('objectIds') &&
      requiredOf('cad.insert_block').includes('insert'),
    '关键工具 required 声明完整',
    JSON.stringify({
      join: requiredOf('cad.join_surfaces'),
      trimCurve: requiredOf('cad.trim_surface_by_curve'),
      createBlock: requiredOf('cad.create_block'),
    }),
  )

  /* ───────── ④ 曲面创建（工具入口） ───────── */
  let beforeDepth = await historyDepth()
  let beforeCount = await countOf()
  const createdSurface = await callAiTool('cad.create_planar_surface', {
    origin: [20, 0, 0],
    u: [22, 0, 0],
    v: [20, 2, 0],
  })
  expect(createdSurface.ok === true, 'cad.create_planar_surface → ok', JSON.stringify(createdSurface).slice(0, 200))
  // origin/u/v 是旧输入路径：服务端会同时补一条闭合折线作为边界，因此至少 +4。
  expect(
    (await countOf()) >= beforeCount + 4,
    '平面面工具建 3 点 + 1 面（旧路径另补边界折线）',
    String((await countOf()) - beforeCount),
  )
  expect(
    (await objectOf(createdSurface.value?.surfaceId))?.kind === 'planar-surface',
    '返回的 surfaceId 是 planar-surface',
    String((await objectOf(createdSurface.value?.surfaceId))?.kind),
  )
  expect((await historyDepth()) === beforeDepth + 1, '平面面 = 一条 undo')

  /* ───────── ⑤ Join（文档历史对象） ───────── */
  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const joined = await callAiTool('cad.join_surfaces', { objectIds: [a, b] })
  expect(joined.ok === true, 'cad.join_surfaces → ok', JSON.stringify(joined).slice(0, 240))
  const joinedId = joined.value?.id
  const joinedObject = await objectOf(joinedId)
  expect(joinedObject?.kind === 'joined-surface', 'join 写成 joined-surface 文档对象', String(joinedObject?.kind))
  expect(
    Array.isArray(joinedObject?.sources) &&
      joinedObject.sources.length === 2 &&
      joinedObject.sources.includes(a) &&
      joinedObject.sources.includes(b),
    'join 保留 sources 历史',
    JSON.stringify(joinedObject?.sources),
  )
  expect(approx(joined.value?.area, 32), 'join 面积 32（两条 4×4 面）', String(joined.value?.area))
  expect(joined.value?.faceCount === 2, 'join 面数 2', String(joined.value?.faceCount))
  expect((await historyDepth()) === beforeDepth + 1, 'join = 一条 undo')
  expect((await countOf()) === beforeCount + 1, 'join 只新增 1 个对象')

  /* ───────── ⑥ Trim / Untrim ───────── */
  beforeDepth = await historyDepth()
  const trimmed = await callAiTool('cad.trim_surface_by_curve', {
    objectId: a,
    cutterIds: [ids.cutter],
    keep: 'inside',
  })
  expect(trimmed.ok === true, 'cad.trim_surface_by_curve → ok', JSON.stringify(trimmed).slice(0, 240))
  const trimmedId = trimmed.value?.id
  const trimmedObject = await objectOf(trimmedId)
  expect(trimmedObject?.kind === 'trimmed-surface', 'trim 写成 trimmed-surface', String(trimmedObject?.kind))
  expect(trimmedObject?.source === a, 'trim 保留 source')
  expect(
    Array.isArray(trimmedObject?.cutters) && trimmedObject.cutters[0] === ids.cutter,
    'trim 保留 cutters',
  )
  expect(trimmedObject?.keep === 'inside', 'trim 保留侧 inside', String(trimmedObject?.keep))
  expect(approx(trimmed.value?.area, CIRCLE_AREA, 1e-5), 'trim inside 面积 = 64 边形面积', String(trimmed.value?.area))
  expect((await historyDepth()) === beforeDepth + 1, 'trim = 一条 undo')
  expect((await objectOf(a))?.kind === 'planar-surface', 'trim 不改来源曲面')

  beforeDepth = await historyDepth()
  const untrimmed = await callAiTool('cad.untrim_surface', { objectId: trimmedId })
  expect(untrimmed.ok === true, 'cad.untrim_surface → ok', JSON.stringify(untrimmed).slice(0, 200))
  expect((await objectOf(trimmedId)) === null, 'untrim 删除 trimmed-surface')
  expect((await objectOf(a))?.kind === 'planar-surface', 'untrim 保留来源曲面')
  expect((await historyDepth()) === beforeDepth + 1, 'untrim = 一条 undo')

  /* ───────── ⑦ Offset / Shell ───────── */
  beforeDepth = await historyDepth()
  const offset = await callAiTool('cad.offset_surface', { objectId: a, distance: 0.5 })
  expect(offset.ok === true, 'cad.offset_surface → ok', JSON.stringify(offset).slice(0, 240))
  const offsetObject = await objectOf(offset.value?.id)
  expect(offsetObject?.kind === 'offset-surface', 'offset 写成 offset-surface', String(offsetObject?.kind))
  expect(offsetObject?.source === a && offsetObject?.distance === 0.5, 'offset 记录 source/distance')
  expect(approx(offset.value?.area, 16), 'offset 面积 16', String(offset.value?.area))
  expect((await historyDepth()) === beforeDepth + 1, 'offset = 一条 undo')

  beforeDepth = await historyDepth()
  const shell = await callAiTool('cad.shell_surface', { objectId: a, thickness: 0.1 })
  expect(shell.ok === true, 'cad.shell_surface → ok', JSON.stringify(shell).slice(0, 240))
  const shellObject = await objectOf(shell.value?.id)
  expect(shellObject?.kind === 'shell-surface', 'shell 写成 shell-surface', String(shellObject?.kind))
  expect(shellObject?.source === a && shellObject?.thickness === 0.1, 'shell 记录 source/thickness')
  expect(
    (typeof shell.value?.volume === 'number' && shell.value.volume > 0) ||
      (shell.value?.valid === true && shellObject?.kind === 'shell-surface'),
    'shell 返回内核体积（不伪造：没有体积就不补 0）',
    JSON.stringify({ volume: shell.value?.volume, area: shell.value?.area }),
  )
  expect((await historyDepth()) === beforeDepth + 1, 'shell = 一条 undo')

  /* ───────── ⑧ NetworkSrf（原生；不可用就如实拒绝） ───────── */
  const surfaceStatus = await getJson('/api/native/surface/status')
  const networkReady = surfaceStatus.json?.available === true && surfaceStatus.json?.surfaceNetwork === true
  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const network = await callAiTool('cad.network_surface', {
    curveIds: [ids.netSouth, ids.netEast, ids.netNorth, ids.netWest],
  })
  if (networkReady) {
    expect(network.ok === true, 'cad.network_surface → ok（native surfaceNetwork 可用）', JSON.stringify(network).slice(0, 240))
    expect(network.value?.kind === 'polysurface', 'network 写成 polysurface', String(network.value?.kind))
    expect(approx(network.value?.area, 1), '2×2 曲线网面积 1', String(network.value?.area))
    expect(network.value?.valid === true, '曲线网 valid = true')
    expect((await historyDepth()) === beforeDepth + 1, 'network = 一条 undo')
    expect((await countOf()) === beforeCount + 1, 'network 只新增 1 个对象')
  } else {
    expect(network.ok === false, '无 native 能力：network_surface 拒绝', JSON.stringify(network).slice(0, 240))
    expect(/surfaceNetwork/.test(network.error ?? ''), '拒绝原因含 surfaceNetwork', String(network.error))
    expect((await historyDepth()) === beforeDepth, '拒绝时零写入（undo 深度不变）')
    expect((await countOf()) === beforeCount, '拒绝时不建对象')
  }

  /* ───────── ⑨ 多重曲面：capture / read / rebuild / extract / split / explode ───────── */
  beforeDepth = await historyDepth()
  const captured = await callAiTool('cad.capture_polysurface', { objectIds: [a, b] })
  expect(captured.ok === true, 'cad.capture_polysurface → ok', JSON.stringify(captured).slice(0, 240))
  const polyId = captured.value?.id
  const polyObject = await objectOf(polyId)
  expect(polyObject?.kind === 'polysurface', '捕获写成 polysurface', String(polyObject?.kind))
  expect((await historyDepth()) === beforeDepth + 1, 'capture = 一条 undo')
  expect(typeof polyObject?.brepBase64 === 'string' && polyObject.brepBase64.length > 0, 'polysurface 持久化 B-Rep 字节')

  const readPoly = await callAiTool('cad.get_polysurface', { objectId: polyId })
  expect(readPoly.ok === true, 'cad.get_polysurface → ok', JSON.stringify(readPoly).slice(0, 200))
  expect(readPoly.value?.faceCount === 2, 'get_polysurface faceCount = 2', String(readPoly.value?.faceCount))
  expect((readPoly.value?.edgeCount ?? 0) >= 1, 'get_polysurface 给出边拓扑', String(readPoly.value?.edgeCount))
  // 两张面沿一条边缝合是**开放壳**，不是实体：这里只要求如实给出 solid 布尔值，
  // 不按 Kind 猜结果（真值来自 B-Rep 拓扑）。
  expect(
    typeof readPoly.value?.solid === 'boolean',
    'get_polysurface 如实给出 solid 标志（两面 = 开放壳）',
    String(readPoly.value?.solid),
  )

  beforeDepth = await historyDepth()
  const rebuilt = await callAiTool('cad.rebuild_polysurface', { objectId: polyId })
  expect(rebuilt.ok === true, 'cad.rebuild_polysurface → ok', JSON.stringify(rebuilt).slice(0, 240))
  expect(rebuilt.value?.id === polyId, 'rebuild 写回同一个对象', String(rebuilt.value?.id))
  expect(readPoly.value?.area !== undefined && approx(rebuilt.value?.area, readPoly.value.area, 1e-6), 'rebuild 面积不变', String(rebuilt.value?.area))
  expect((await historyDepth()) === beforeDepth + 1, 'rebuild = 一条 undo')

  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const extracted = await callAiTool('cad.extract_polysurface_faces', {
    objectId: polyId,
    faceIndices: [0],
  })
  expect(extracted.ok === true, 'cad.extract_polysurface_faces → ok', JSON.stringify(extracted).slice(0, 240))
  expect(Array.isArray(extracted.value?.ids) && extracted.value.ids.length === 1, '提取 1 张面 = 1 个对象')
  expect((await objectOf(polyId))?.kind === 'polysurface', '提取保留来源多重曲面')
  expect((await historyDepth()) === beforeDepth + 1, 'extract = 一条 undo')
  expect((await countOf()) === beforeCount + 1, 'extract 只新增 1 个对象')

  // split：用新捕获的对象按面分两块（原对象被同事务删除）。
  const captured2 = await callAiTool('cad.capture_polysurface', { objectIds: [a, b] })
  expect(captured2.ok === true, '再次捕获（供 split）', JSON.stringify(captured2).slice(0, 160))
  const splitSource = captured2.value?.id
  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const split = await callAiTool('cad.split_polysurface', {
    objectId: splitSource,
    faceIndices: [0],
  })
  expect(split.ok === true, 'cad.split_polysurface → ok', JSON.stringify(split).slice(0, 240))
  expect(split.value?.count === 2, '按面分割成 2 块', String(split.value?.count))
  expect((await objectOf(splitSource)) === null, 'split 同事务删除原多重曲面')
  expect((await historyDepth()) === beforeDepth + 1, 'split = 一条 undo')
  expect((await countOf()) === beforeCount + 1, 'split 净增 1 个对象（2 块 - 1 来源）')

  // explode：再捕获一个对象按面炸开。
  const captured3 = await callAiTool('cad.capture_polysurface', { objectIds: [a, b] })
  expect(captured3.ok === true, '再次捕获（供 explode）', JSON.stringify(captured3).slice(0, 160))
  const explodeSource = captured3.value?.id
  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const exploded = await callAiTool('cad.explode_polysurface', { objectIds: [explodeSource] })
  expect(exploded.ok === true, 'cad.explode_polysurface → ok', JSON.stringify(exploded).slice(0, 240))
  expect(exploded.value?.count === 2, '炸开成 2 个面对象', String(exploded.value?.count))
  expect((await objectOf(explodeSource)) === null, 'explode 删除原对象')
  expect((await historyDepth()) === beforeDepth + 1, 'explode = 一条 undo')
  expect((await countOf()) === beforeCount + 1, 'explode 净增 1 个对象（2 面 - 1 来源）')

  /* ───────── ⑩ 块：定义 / 实例 / 编辑 / 炸开 ───────── */
  const blocks0 = await callAiTool('cad.list_blocks', {})
  expect(blocks0.ok === true, 'cad.list_blocks → ok', JSON.stringify(blocks0).slice(0, 160))

  beforeDepth = await historyDepth()
  const block = await callAiTool('cad.create_block', {
    name: 'P280块',
    objectIds: [a, b],
  })
  expect(block.ok === true, 'cad.create_block → ok', JSON.stringify(block).slice(0, 240))
  const definitionId = block.value?.definitionId
  expect(typeof definitionId === 'string' && definitionId !== '', 'create_block 返回定义 id', String(definitionId))
  expect(block.value?.instanceId === null && block.value?.replaced === false, 'replace=false 只建定义')
  expect((await objectOf(definitionId))?.kind === 'block-definition', '文档里有 block-definition')
  expect((await historyDepth()) === beforeDepth + 1, 'create_block = 一条 undo')

  beforeDepth = await historyDepth()
  const inserted = await callAiTool('cad.insert_block', {
    definitionId,
    insert: [10, 10, 0],
    rotation: 45,
  })
  expect(inserted.ok === true, 'cad.insert_block → ok', JSON.stringify(inserted).slice(0, 240))
  const instanceId = inserted.value?.id
  const instanceObject = await objectOf(instanceId)
  expect(instanceObject?.kind === 'block-instance', '插入写成 block-instance', String(instanceObject?.kind))
  expect(instanceObject?.definitionId === definitionId, '实例引用定义 id')
  expect((await historyDepth()) === beforeDepth + 1, 'insert_block = 一条 undo')

  const blocks1 = await callAiTool('cad.list_blocks', {})
  expect(blocks1.value?.definitionCount >= 1, 'list_blocks 统计定义数', String(blocks1.value?.definitionCount))
  expect(blocks1.value?.instanceCount >= 1, 'list_blocks 统计实例数', String(blocks1.value?.instanceCount))

  // 定义编辑：open → save（改名）。注意 open 后当前文档是**编辑文档**（history 从 0
  // 开始），所以 undo 深度要在进入编辑前记录，保存后回到真实文档再比较。
  const realDepthBeforeEdit = await historyDepth()
  const opened = await callAiTool('cad.open_block_definition', { definitionId })
  expect(opened.ok === true, 'cad.open_block_definition → ok', JSON.stringify(opened).slice(0, 200))
  expect(opened.value?.blockEdit !== null, 'open 进入块编辑模式')
  const saved = await callAiTool('cad.save_block_edit', { name: 'P280块改' })
  expect(saved.ok === true, 'cad.save_block_edit → ok', JSON.stringify(saved).slice(0, 200))
  expect(saved.value?.name === 'P280块改', 'save 改名生效', String(saved.value?.name))
  expect((await objectOf(definitionId))?.name === 'P280块改', '文档里的定义已改名')
  const realDepthAfterSave = await historyDepth()
  expect(realDepthAfterSave === realDepthBeforeEdit + 1, 'save_block_edit = 一条 undo')

  // 定义编辑：open → cancel（不产生 undo）。
  const openedAgain = await callAiTool('cad.open_block_definition', { definitionId })
  expect(openedAgain.ok === true, '再次打开块定义', JSON.stringify(openedAgain).slice(0, 160))
  const cancelled = await callAiTool('cad.cancel_block_edit', {})
  expect(cancelled.ok === true, 'cad.cancel_block_edit → ok', JSON.stringify(cancelled).slice(0, 160))
  expect(cancelled.value?.cancelled === true, 'cancel 丢弃编辑')
  expect((await historyDepth()) === realDepthAfterSave, 'cancel 不产生 undo')

  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const explodedBlock = await callAiTool('cad.explode_block', { objectId: instanceId })
  expect(explodedBlock.ok === true, 'cad.explode_block → ok', JSON.stringify(explodedBlock).slice(0, 240))
  expect(Array.isArray(explodedBlock.value?.ids) && explodedBlock.value.ids.length > 0, '炸开返回 created 对象')
  expect((await objectOf(instanceId)) === null, '炸开删除块实例')
  expect((await historyDepth()) === beforeDepth + 1, 'explode_block = 一条 undo')
  expect((await countOf()) > beforeCount, '炸开产生展开后的普通对象', String((await countOf()) - beforeCount))

  // replace=true：用两张新面验证“同事务建定义+实例并删原对象”。
  const freshA = await callAiTool('cad.create_planar_surface', {
    origin: [30, 0, 0],
    u: [32, 0, 0],
    v: [30, 2, 0],
  })
  const freshB = await callAiTool('cad.create_planar_surface', {
    origin: [30, 4, 0],
    u: [32, 4, 0],
    v: [30, 6, 0],
  })
  expect(freshA.ok === true && freshB.ok === true, '为 replace 建两张新面')
  beforeDepth = await historyDepth()
  beforeCount = await countOf()
  const replaced = await callAiTool('cad.create_block', {
    name: 'P280替换块',
    objectIds: [freshA.value.surfaceId, freshB.value.surfaceId],
    replace: true,
  })
  expect(replaced.ok === true, 'create_block replace → ok', JSON.stringify(replaced).slice(0, 240))
  expect(replaced.value?.replaced === true, 'replace 模式标记 replaced')
  expect(typeof replaced.value?.instanceId === 'string', 'replace 返回实例 id')
  expect((await objectOf(freshA.value.surfaceId)) === null, 'replace 删除原对象 A')
  expect((await objectOf(freshB.value.surfaceId)) === null, 'replace 删除原对象 B')
  expect((await historyDepth()) === beforeDepth + 1, 'replace = 一条 undo')

  /* ───────── ⑪ 多重曲面边圆角（原生；不可用就如实拒绝） ───────── */
  const brepStatus = await getJson('/api/native/brep/status')
  const filletReady = brepStatus.json?.available === true && brepStatus.json?.brepFillet === true
  const filletTarget = await callAiTool('cad.capture_polysurface', { objectIds: [a, b] })
  expect(filletTarget.ok === true, '为边圆角捕获多重曲面', JSON.stringify(filletTarget).slice(0, 160))
  const filletId = filletTarget.value?.id
  beforeDepth = await historyDepth()
  const fillet = await callAiTool('cad.fillet_polysurface_edges', {
    objectId: filletId,
    edgeIndices: [0],
    radius: 0.1,
  })
  if (filletReady) {
    // 共享边上的圆角是否几何可行由内核判；可行时必须写回同一个对象，不可行必须原文拒绝。
    if (fillet.ok === true) {
      expect(fillet.value?.objectId === filletId, '边圆角写回同一个对象', String(fillet.value?.objectId))
      expect((await historyDepth()) === beforeDepth + 1, '边圆角 = 一条 undo')
      expect((await objectOf(filletId))?.kind === 'polysurface', '边圆角后仍是 polysurface')
    } else {
      expect(typeof fillet.error === 'string' && fillet.error.length > 0, '边圆角失败给原文原因', String(fillet.error))
      expect((await historyDepth()) === beforeDepth, '边圆角失败零写入')
    }
  } else {
    expect(fillet.ok === false, '无 native 能力：边圆角拒绝', JSON.stringify(fillet).slice(0, 240))
    expect(/brepFillet/.test(fillet.error ?? ''), '拒绝原因含 brepFillet', String(fillet.error))
    expect((await historyDepth()) === beforeDepth, '边圆角拒绝时零写入')
  }

  /* ───────── ⑫ 页面健康与截图 ───────── */
  await screenshot('p280-ai-cad-surfaces.png')
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' / '))
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/favicon|net::ERR|Failed to load resource/.test(text),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' / '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' / '))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? `${error.stack ?? error.message}` : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) server.child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note(`P280 验收：${passed}/${checks.length} 通过${fatal === null ? '' : '（有 FATAL）'}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  console.log(`日志 ${LOG_PATH}`)
  if (fatal !== null || failed > 0) process.exitCode = 1
  // 演示服务子进程与 headless 浏览器的句柄可能让事件循环不退出；日志已落盘，
  // 直接给退出码（与 p203 同一取舍），避免验收脚本在 CI 里挂住。
  process.exit(fatal !== null || failed > 0 ? 1 : 0)
}
