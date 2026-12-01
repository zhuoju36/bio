/**
 * P301 真机验收：三维 CAD 交互/性能回归（选择高亮、框选、删除、DXF、等分、实体、SDF、跨平面捕捉）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p301-acceptance.mjs
 *
 * 自起两个演示服务（自动挑空闲端口，隔离 /tmp/p301-acc-*）：
 *  - 主服务：BIO_PROFILE=arch-scheme + DXF_MODULE（导入/等分/实体/SDF 全链路）；
 *  - 无 wasm 服务：显式清空 DXF_MODULE/DRAFT_MODULE（503 文案验收）。
 *
 * 断言（≥40）：
 *  ① 小文档逐对象高亮：点/线/圆/面/网格选中变色、取消恢复（`objectVisual`
 *    读的是材质真实颜色，不是只看 selectedIds）；
 *  ② 大文档合批：10000 曲线选中只改顶点色，`fullRebuildCount` 不增长；
 *     单选/取消/全选/清空/框选耗时都在阈值内（旧实现全选 25 s 级）；
 *  ③ 框选走批量索引（`batchInfo.lastBoxSelect.indexed=true`），命中 id 与产品
 *     选择写回一致；
 *  ④ 删除只脏更新：`dirtyUpdateCount+1`、`fullRebuildCount` 不变、被删对象
 *     `removed=true` 且点不中；undo 恢复会走一次全量重建；
 *  ⑤ DXF：有效 DXF 导入 200 并追加曲线，坏文件 400；无 wasm 503 且文案含
 *     DXF_MODULE（不是“接口不存在”）；
 *  ⑥ 定数等分：命令行提示 → 内核 divide → 文档落 4 个等分点（无“未知操作”）；
 *  ⑦ 实体：UI 创建 box → 屏幕拾取 pickBodyAt → 单击选中 → Esc 取消；
 *  ⑧ SDF：创建球 → 预览进视口（绿色网格）→ 缩放全图包含预览 → 点选选中 SDF；
 *     转网格后成为可选中的文档 mesh；
 *  ⑨ 跨平面捕捉：工作平面切 Front 后，仍能捕捉不在该平面上的点/曲线端点，
 *    只有落点投影用 CPlane；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * 日志写 p301-verify-log.txt；截图 p301-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p301-acc-data'
const WORKSPACE_DIR = '/tmp/p301-acc-workspace'
const DATA_DIR_NO_DXF = '/tmp/p301-acc-data-nodxf'
const WORKSPACE_DIR_NO_DXF = '/tmp/p301-acc-workspace-nodxf'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p301-verify-log.txt')
const DXF_MODULE =
  process.env.DXF_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 120) {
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

async function findFreePort() {
  return await new Promise((resolvePort, reject) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

const PORT = await findFreePort()
const PORT_NO_DXF = await findFreePort()
const BASE = `http://127.0.0.1:${PORT}/`
const BASE_NO_DXF = `http://127.0.0.1:${PORT_NO_DXF}/`

async function requestJson(base, path, init) {
  const response = await fetch(`${base}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const getJson = (path) => requestJson(BASE, path)
const postJson = (path, body) =>
  requestJson(BASE, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function startServer({ port, dataDir, workspaceDir, withDxf }) {
  const lines = []
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_PROFILE: 'arch-scheme',
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
  }
  if (withDxf === true) env.DXF_MODULE = DXF_MODULE
  else {
    env.DXF_MODULE = ''
    env.DRAFT_MODULE = ''
  }
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

async function waitForServer(server, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    if (server.child.exitCode !== null) {
      throw new Error(`演示服务退出（${server.child.exitCode}）：\n${server.lines.join('')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务启动超时：\n${server.lines.join('')}`)
}

/** 最小可解析 DXF：一条从 (0,0) 到 (2,0) 的 LINE。 */
function makeDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', '0',
    '10', '0.0', '20', '0.0', '30', '0.0',
    '11', '2.0', '21', '0.0', '31', '0.0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n')
}
const DXF_BASE64 = Buffer.from(makeDxf(), 'utf8').toString('base64')

function runeStats(objects) {
  const counts = new Map()
  for (const object of objects) {
    counts.set(object.kind, (counts.get(object.kind) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
}

let server = null
let serverNoDxf = null
let browser = null
let fatal = null
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
rmSync(DATA_DIR_NO_DXF, { recursive: true, force: true })
rmSync(WORKSPACE_DIR_NO_DXF, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })
mkdirSync(DATA_DIR_NO_DXF, { recursive: true })
mkdirSync(WORKSPACE_DIR_NO_DXF, { recursive: true })

try {
  server = startServer({ port: PORT, dataDir: DATA_DIR, workspaceDir: WORKSPACE_DIR, withDxf: true })
  serverNoDxf = startServer({
    port: PORT_NO_DXF,
    dataDir: DATA_DIR_NO_DXF,
    workspaceDir: WORKSPACE_DIR_NO_DXF,
    withDxf: false,
  })
  await waitForServer(server)
  await waitForServer({ ...serverNoDxf, child: { exitCode: null } })
  note(`主服务 ${BASE}；无 wasm 服务 ${BASE_NO_DXF}`)

  /* ───────── ① 小文档：逐对象选中/取消高亮 ───────── */
  const cube = {
    positionsBase64: '',
    indicesBase64: '',
  }
  const meshPayload = await (async () => {
    // 直接 import 产品同一份编码器，保证 base64 格式与服务端一致。
    const { encodeMeshGeometry } = await import(
      `${REPO}/packages/bio-plugin-cad3d/client/geo-model.js`
    )
    const positions = Float32Array.from([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ])
    const indices = Uint32Array.from([
      0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
      1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
    ])
    return encodeMeshGeometry(positions, indices)
  })()
  Object.assign(cube, meshPayload)

  await postJson('/api/geo/new', {})
  const pointsForSurface = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [12, 0, 0] },
      { kind: 'point', point: [14, 0, 0] },
      { kind: 'point', point: [12, 2, 0] },
    ],
  })
  const surfacePointIds = pointsForSurface.json?.ids ?? []
  const smallBatch = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [-2, 0, 0] },
      { kind: 'line', start: [0, 0, 0], end: [3, 0, 0] },
      { kind: 'circle', center: [6, 0, 0], normal: [0, 0, 1], radius: 1.5 },
      { kind: 'planar-surface', origin: surfacePointIds[0], u: surfacePointIds[1], v: surfacePointIds[2] },
      { kind: 'mesh', ...cube },
    ],
  })
  expect(smallBatch.status === 200, '小文档批量创建 200', String(smallBatch.status))

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--disable-gpu-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const consoleErrors = []
  const pageErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await wait(1200)

  const geo = (fn, arg) => page.evaluate(fn, arg)
  const reloadDocument = async () => {
    await geo(async () => {
      await window.__cad3dGeo.session.load()
      window.__cad3dGeo.setGumballEnabled(false)
      window.__cad3dGeo.zoomExtents?.()
    })
    await wait(600)
  }
  /** 清空文档并确认页面会话真的读到空文档（busy 时 retry；load 失败不会静默留旧文档）。 */
  const resetDocument = async () => {
    await waitUntil(async () => {
      await postJson('/api/geo/new', {})
      const count = await geo(async () => {
        try {
          await window.__cad3dGeo.session.load()
        } catch {
          // load 在 busy 时会拒绝（不抛）；下一轮重试。
        }
        const state = window.__cad3dGeo.state()
        return state.loaded ? (state.document?.objects?.length ?? -1) : -1
      })
      return count === 0
    }, '清空几何文档', 90000)
    await wait(200)
  }
  await reloadDocument()

  const smallIds = (await geo(() => window.__cad3dGeo.state().document.objects.map((object) => object.id)))
  // v3 点引用的 planar-surface 会由服务端补一条边界折线，所以是 9 而不是 8；
  // 断言“至少包含 5 类对象”，不把服务端补边界这件事写死成脆弱的精确数。
  expect(
    smallIds.length >= 8,
    '小文档对象数（3 点 + 线 + 圆 + 面 + 网格）',
    String(smallIds.length),
  )
  await geo(() => window.__cad3dGeo.zoomExtents?.())
  await wait(500)
  const smallVisuals = await geo((ids) => {
    const tool = window.__cad3dGeo
    const rows = []
    for (const id of ids) {
      tool.select(id)
      const on = tool.objectVisual(id)
      tool.select(null)
      const off = tool.objectVisual(id)
      rows.push({ id, on, off })
    }
    return rows
  }, smallIds)
  let highlightChecks = 0
  for (const row of smallVisuals) {
    if (row.on === null || row.off === null) continue
    const path = row.on.path
    const onSelected = row.on.selected === true
    const offSelected = row.off.selected === true
    const changed = path === 'legacy'
      ? row.on.colors.join(',') !== row.off.colors.join(',')
      : row.on.color.join(',') !== row.off.color.join(',')
    if (onSelected && !offSelected && changed) highlightChecks += 1
    else note(`  HIGHLIGHT-MISS ${row.id} ${path} on=${JSON.stringify(row.on)} off=${JSON.stringify(row.off)}`)
  }
  expect(highlightChecks === smallVisuals.length, '逐对象高亮：选中变色、取消恢复（含点/线/圆/面/网格）', `${highlightChecks}/${smallVisuals.length}`)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p301-01-small-selection.png') })
  note('SHOT p301-01-small-selection.png')

  /* ───────── ②③④ 大文档：选择/框选/删除性能与增量路径 ───────── */
  const CURVE_COUNT = 10000
  await resetDocument()
  const curveObjects = []
  for (let index = 0; index < CURVE_COUNT; index += 1) {
    const x = (index % 100) * 4
    const y = Math.floor(index / 100) * 1.6
    curveObjects.push({ kind: 'line', start: [x, y, 0], end: [x + 2, y + 1, 0] })
  }
  const largeCreate = await postJson('/api/geo/objects/batch', { objects: curveObjects })
  expect(largeCreate.status === 200, '大文档批量创建 10000 曲线 200', String(largeCreate.status))
  await reloadDocument()
  await geo(() => window.__cad3dGeo.zoomExtents?.())
  await wait(800)
  const largeState = await geo(() => ({
    count: window.__cad3dGeo.state().document.objects.length,
    batch: window.__cad3dGeo.batchInfo(),
    gumball: window.__cad3dGeo.gumballEnabled(),
  }))
  expect(largeState.count === CURVE_COUNT, '大文档对象数 10000', String(largeState.count))
  expect(largeState.batch.batched === true && largeState.batch.chunks <= 8, '曲线已合批（≤8 分块）', JSON.stringify(largeState.batch))

  const selectOne = await geo(() => {
    const tool = window.__cad3dGeo
    const state = tool.state()
    const id = state.document.objects[5000].id
    const point = tool.projectPoint(state.document.objects[5000].start)
    const started = performance.now()
    tool.select(id)
    return {
      ms: performance.now() - started,
      id,
      point,
      visual: tool.objectVisual(id),
      selected: tool.state().selectedIds,
      batch: tool.batchInfo(),
    }
  })
  expect(selectOne.visual?.selected === true, '大文档单选：合批顶点色切换到选中', JSON.stringify(selectOne.visual))
  expect(selectOne.batch.fullRebuildCount === largeState.batch.fullRebuildCount, '单选不触发全量重建', String(selectOne.batch.fullRebuildCount))
  expect(selectOne.ms < 500, '大文档单选响应 < 500 ms', `${selectOne.ms.toFixed(1)} ms`)
  const cleared = await geo(() => {
    const tool = window.__cad3dGeo
    const id = tool.state().document.objects[5000].id
    const started = performance.now()
    tool.select(null)
    return { ms: performance.now() - started, visual: tool.objectVisual(id), selected: tool.state().selectedIds }
  })
  expect(cleared.visual?.selected === false, '取消选择：合批顶点色恢复', JSON.stringify(cleared.visual))
  expect(cleared.ms < 500, '取消选择响应 < 500 ms', `${cleared.ms.toFixed(1)} ms`)

  const selectAll = await geo((count) => {
    const tool = window.__cad3dGeo
    const ids = tool.state().document.objects.map((object) => object.id)
    const started = performance.now()
    tool.selectMany(ids)
    return { ms: performance.now() - started, selected: tool.state().selectedIds.length, count }
  }, CURVE_COUNT)
  expect(selectAll.selected === CURVE_COUNT, '全选 10000 对象', String(selectAll.selected))
  expect(selectAll.ms < 4000, '全选 10000 < 4 s（旧实现 25 s 级）', `${selectAll.ms.toFixed(1)} ms`)
  const clearAll = await geo(() => {
    const tool = window.__cad3dGeo
    const started = performance.now()
    tool.selectMany([])
    return { ms: performance.now() - started, selected: tool.state().selectedIds.length }
  })
  expect(clearAll.selected === 0 && clearAll.ms < 2000, '清空选择 < 2 s', `${clearAll.ms.toFixed(1)} ms`)

  const box = await geo(() => {
    const tool = window.__cad3dGeo
    const started = performance.now()
    const result = tool.selectInRect(
      { start: { x: 1200, y: 120 }, end: { x: 500, y: 700 } },
      {},
    )
    const ms = performance.now() - started
    const batch = tool.batchInfo()
    const selected = tool.state().selectedIds.length
    return { ms, ids: Array.isArray(result.ids) ? result.ids.length : 0, selected, batch }
  })
  expect(box.ids > 0 && box.selected === box.ids, '框选命中 id 写回产品选择', `${box.ids}/${box.selected}`)
  expect(box.batch.lastBoxSelect?.indexed === true, '框选走批量投影索引', JSON.stringify(box.batch.lastBoxSelect))
  expect(box.ms < 4000, '框选 10000 < 4 s', `${box.ms.toFixed(1)} ms`)

  await geo(() => window.__cad3dGeo.selectMany([]))
  const deleteResult = await geo(async () => {
    const tool = window.__cad3dGeo
    const before = tool.batchInfo()
    const victim = tool.state().document.objects[7000].id
    const point = tool.projectPoint(tool.state().document.objects[7000].start)
    const started = performance.now()
    const result = await tool.session.remove(victim)
    const ms = performance.now() - started
    const after = tool.batchInfo()
    const visual = tool.objectVisual(victim)
    const count = tool.state().document.objects.length
    const pick = point === null ? null : tool.pickAt(point.x, point.y)
    return { victim, result, ms, before, after, visual, count, pick }
  })
  expect(deleteResult.result.ok === true, '删除对象成功', JSON.stringify(deleteResult.result))
  expect(deleteResult.count === CURVE_COUNT - 1, '删除后文档对象 -1', String(deleteResult.count))
  expect(deleteResult.after.dirtyUpdateCount === deleteResult.before.dirtyUpdateCount + 1, '删除走脏更新（dirtyUpdateCount+1）', JSON.stringify(deleteResult.after))
  expect(deleteResult.after.fullRebuildCount === deleteResult.before.fullRebuildCount, '删除不触发全量重建', String(deleteResult.after.fullRebuildCount))
  expect(deleteResult.visual?.removed === true, '被删对象标 removed（不再绘制/拾取）', JSON.stringify(deleteResult.visual))
  expect(deleteResult.pick?.id !== deleteResult.victim, '被删对象点不中', JSON.stringify(deleteResult.pick))
  expect(deleteResult.ms < 3000, '删除 1/10000 响应 < 3 s（含服务端往返+落盘）', `${deleteResult.ms.toFixed(1)} ms`)
  const undoResult = await geo(async () => {
    const tool = window.__cad3dGeo
    const before = tool.batchInfo()
    const result = await tool.session.undo()
    return {
      result,
      before,
      after: tool.batchInfo(),
      count: tool.state().document.objects.length,
    }
  })
  expect(undoResult.result.ok === true && undoResult.count === CURVE_COUNT, 'undo 恢复 10000', `${undoResult.count}`)
  expect(
    undoResult.after.fullRebuildCount === undoResult.before.fullRebuildCount + 1,
    'undo 走一次全量重建（不是复用删除后的分块）',
    JSON.stringify({ before: undoResult.before.fullRebuildCount, after: undoResult.after.fullRebuildCount }),
  )

  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p301-02-large-box-delete.png') })
  note('SHOT p301-02-large-box-delete.png')

  /* ───────── ⑤ DXF ───────── */
  const dxfImport = await postJson('/api/geo/import-dxf', {
    bytesBase64: DXF_BASE64,
    filename: 'p301-accept.dxf',
  })
  expect(dxfImport.status === 200 && Array.isArray(dxfImport.json?.ids) && dxfImport.json.ids.length >= 1, 'DXF 导入 200 且返回新对象 id', JSON.stringify(dxfImport.json?.ids))
  const dxfCount = Array.isArray(dxfImport.json?.document?.objects) ? dxfImport.json.document.objects.length : 0
  expect(dxfCount >= CURVE_COUNT, 'DXF 导入追加曲线（旧对象保留）', String(dxfCount))
  const dxfBad = await postJson('/api/geo/import-dxf', { bytesBase64: '!!!!' })
  expect(dxfBad.status >= 400 && dxfBad.status < 500, '坏 DXF 400/422（零写入）', String(dxfBad.status))
  expect(typeof dxfBad.json?.error?.message === 'string' && dxfBad.json.error.message !== '', '坏 DXF 有可读原因', String(dxfBad.json?.error?.message))
  const noDxfImport = await requestJson(BASE_NO_DXF, '/api/geo/import-dxf', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bytesBase64: DXF_BASE64 }),
  })
  expect(noDxfImport.status === 503, '无 DXF wasm 导入 503', String(noDxfImport.status))
  expect(noDxfImport.json?.error?.code === 'dxf-module-missing', '无 wasm 错误码 dxf-module-missing', String(noDxfImport.json?.error?.code))
  expect(
    /DXF_MODULE|DXF 内核/.test(String(noDxfImport.json?.error?.message)) &&
      !/接口不存在/.test(String(noDxfImport.json?.error?.message)),
    '503 文案可操作（DXF_MODULE）、不显示“接口不存在”',
    String(noDxfImport.json?.error?.message).slice(0, 120),
  )

  // UI 导入：文件框 + 功能区命令；成功提示 + 新对象进视口。
  await resetDocument()
  const beforeUiImport = await geo(() => window.__cad3dGeo.state().document.objects.length)
  const dxfPath = resolve('/tmp', 'p301-accept.dxf')
  writeFileSync(dxfPath, makeDxf())
  await page.setInputFiles('input[data-role="cad3d-dxf-file"]', dxfPath)
  await clickCommand(page, 'cad3d.geo.import-dxf')
  await waitUntil(async () => (await geo(() => window.__cad3dGeo.state().document.objects.length)) > beforeUiImport, 'UI DXF 导入', 60000)
  const afterUiImport = await geo(() => ({
    count: window.__cad3dGeo.state().document.objects.length,
    selected: window.__cad3dGeo.state().selectedIds.length,
  }))
  expect(afterUiImport.count > beforeUiImport, 'UI DXF 导入追加对象', `${beforeUiImport} → ${afterUiImport.count}`)
  expect(afterUiImport.selected > 0, 'UI DXF 导入后选中新曲线', String(afterUiImport.selected))

  // UI 503：无 wasm 服务上点「导入 DXF…」，toast 必须是可读原因而不是“接口不存在”。
  const pageNoDxf = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await pageNoDxf.goto(BASE_NO_DXF, { waitUntil: 'load' })
  await pageNoDxf.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await pageNoDxf.waitForTimeout(1000)
  await pageNoDxf.setInputFiles('input[data-role="cad3d-dxf-file"]', dxfPath)
  await clickCommand(pageNoDxf, 'cad3d.geo.import-dxf')
  const toastText = await waitUntil(async () => {
    const text = await pageNoDxf.evaluate(() =>
      [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent ?? '').join(' | '),
    )
    return text === '' ? null : text
  }, '无 wasm 导入 toast', 60000)
  expect(/DXF_MODULE|DXF 内核/.test(toastText), 'UI 503 显示 DXF 内核配置原因', toastText.slice(0, 120))
  expect(!/接口不存在/.test(toastText), 'UI 503 不显示“接口不存在”', toastText.slice(0, 120))
  await pageNoDxf.close()

  /* ───────── ⑥ 定数等分 ───────── */
  await resetDocument()
  const divide = await geo(async () => {
    const tool = window.__cad3dGeo
    const created = await tool.session.create({ kind: 'circle', center: [0, 0, 0], normal: [0, 0, 1], radius: 2 })
    tool.select(created.id)
    tool.curvePromptStart('divide')
    tool.curvePromptInput('4')
    tool.curvePromptEnter()
    await new Promise((r) => setTimeout(r, 500))
    const confirm = tool.curvePrompt()
    tool.curvePromptEnter()
    await new Promise((r) => setTimeout(r, 800))
    const objects = tool.state().document.objects.map((object) => ({ id: object.id, kind: object.kind }))
    return { created: created.id, confirm, prompt: tool.curvePrompt(), objects, lastError: tool.state().lastError }
  })
  expect(divide.confirm?.stage === 'confirm', 'divide 进入确认阶段（预览成功）', JSON.stringify(divide.confirm?.summary))
  expect(divide.confirm?.preview?.points === 4, 'divide 预览 4 个等分点', JSON.stringify(divide.confirm?.preview))
  expect(divide.prompt?.active === false, 'divide 应用后会话结束', JSON.stringify(divide.prompt?.error))
  const dividePoints = divide.objects.filter((object) => object.kind === 'point').length
  expect(dividePoints === 4, 'divide 落 4 个等分点对象', String(dividePoints))
  expect(!/未知的曲线内核操作/.test(String(divide.lastError ?? '')), 'divide 不再报“未知的曲线内核操作”', String(divide.lastError ?? ''))

  /* ───────── ⑦ 实体（solid）拾取 ───────── */
  const solid = await geo(async () => {
    const tool = window.__cad3dGeo
    await tool.solidSession.deleteAll()
    const created = await tool.solidSession.create('box')
    await new Promise((r) => setTimeout(r, 300))
    tool.zoomExtents?.()
    const body = tool.solidState().bodies[0]
    const point = body === undefined ? null : tool.projectBody(body.bodyId)
    const pick = point === null ? null : tool.pickBodyAt(point.x, point.y)
    return { created, bodies: tool.solidState().bodies.map((item) => item.bodyId), point, pick }
  })
  expect(solid.created?.ok === true && solid.bodies.length === 1, '实体创建 1 个 box', JSON.stringify(solid.bodies))
  expect(solid.pick?.bodyId === solid.bodies[0], 'pickBodyAt 命中实体', JSON.stringify(solid.pick))
  if (solid.point !== null) {
    await page.mouse.click(solid.point.x, solid.point.y)
    await wait(300)
  }
  const solidSelected = await geo(() => ({
    selected: window.__cad3dGeo.brepState().selectedBodyIds,
    state: window.__cad3dGeo.solidState().selectedBodyIds,
  }))
  expect(solidSelected.selected.length === 1 && solidSelected.selected[0] === solid.bodies[0], '单击选中实体', JSON.stringify(solidSelected))
  await page.evaluate(() => {
    document
      .querySelector('canvas.bio-cad3d-canvas')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await wait(300)
  const solidCleared = await geo(() => window.__cad3dGeo.brepState().selectedBodyIds)
  expect(solidCleared.length === 0, 'Esc 取消实体选择', JSON.stringify(solidCleared))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p301-03-solid.png') })
  note('SHOT p301-03-solid.png')

  /* ───────── ⑧ SDF 显示 / fit / 点选 / 转网格 ───────── */
  await resetDocument()
  const sdf = await geo(async () => {
    const tool = window.__cad3dGeo
    const objectsBefore = tool.state().document.objects.map((object) => ({ id: object.id, kind: object.kind }))
    const created = tool.sdfAddPrimitive('sphere', { r: 1 })
    const preview = await tool.sdfPreview()
    await new Promise((r) => setTimeout(r, 300))
    tool.setCameraState({ position: [500, 500, 500], target: [0, 0, 0], up: [0, 0, 1], fov: 45 })
    tool.zoomExtents?.()
    await new Promise((r) => setTimeout(r, 400))
    const projected = tool.projectPoint([0, 0, 0])
    const pick = projected === null ? null : tool.pickAt(projected.x, projected.y)
    return {
      created,
      objectsBefore,
      preview: preview?.ok,
      info: tool.sdfPreviewInfo(),
      projected,
      canvas: document.querySelector('canvas.bio-cad3d-canvas')?.getBoundingClientRect().toJSON(),
      pick,
    }
  })
  expect(
    sdf.objectsBefore.length === 0,
    'SDF 验收前文档为空（不残留上一步对象）',
    JSON.stringify(sdf.objectsBefore),
  )
  expect(sdf.created?.ok === true, 'SDF 创建球', String(sdf.created?.id))
  expect(sdf.preview === true && sdf.info?.visible === true, 'SDF 预览网格显示在视口', JSON.stringify(sdf.info))
  expect(sdf.info?.selected === true, 'SDF 预览跟随会话选中态', JSON.stringify(sdf.info))
  expect(
    sdf.projected !== null &&
      sdf.canvas !== undefined &&
      sdf.projected.x >= sdf.canvas.left &&
      sdf.projected.x <= sdf.canvas.right &&
      sdf.projected.y >= sdf.canvas.top &&
      sdf.projected.y <= sdf.canvas.bottom,
    '缩放全图包含 SDF 预览',
    JSON.stringify({ projected: sdf.projected, canvas: sdf.canvas }),
  )
  expect(sdf.pick?.kind === 'sdf' && sdf.pick?.id === sdf.created?.id, 'SDF 预览进入拾取', JSON.stringify(sdf.pick))
  if (sdf.projected !== null) {
    await page.mouse.click(sdf.projected.x, sdf.projected.y)
    await wait(300)
  }
  const sdfSelected = await geo(() => ({
    selected: window.__cad3dGeo.sdfState().selectedId,
    info: window.__cad3dGeo.sdfPreviewInfo(),
  }))
  expect(sdfSelected.selected === sdf.created?.id, '单击选中 SDF 对象', JSON.stringify(sdfSelected))
  const sdfMesh = await geo(async () => {
    const tool = window.__cad3dGeo
    const result = await tool.sdfToMesh()
    await new Promise((r) => setTimeout(r, 400))
    const objects = tool.state().document.objects.map((object) => ({ id: object.id, kind: object.kind }))
    return { result, objects, selected: tool.state().selectedIds }
  })
  expect(sdfMesh.result?.ok === true, 'SDF 转网格成功', String(sdfMesh.result?.id))
  expect(sdfMesh.objects.some((object) => object.kind === 'mesh'), 'SDF 转网格进入文档（mesh）', JSON.stringify(sdfMesh.objects))
  expect(sdfMesh.selected.includes(sdfMesh.result.id), 'SDF 转网格后自动选中', JSON.stringify(sdfMesh.selected))

  /* ───────── ⑨ 跨平面捕捉 ───────── */
  await resetDocument()
  const snapSetup = await geo(async () => {
    const tool = window.__cad3dGeo
    await tool.session.create({ kind: 'point', point: [0, 5, 0] })
    await tool.session.create({ kind: 'line', start: [1, 5, 2], end: [3, 5, 2] })
    tool.cplanePreset('front')
    tool.zoomExtents?.()
    await new Promise((r) => setTimeout(r, 500))
    return {
      cplane: tool.cplane(),
      pointScreen: tool.projectPoint([0, 5, 0]),
      endpointScreen: tool.projectPoint([1, 5, 2]),
    }
  })
  expect(snapSetup.cplane?.normal?.[1] === -1, '工作平面切到 Front', JSON.stringify(snapSetup.cplane?.normal))
  expect(snapSetup.pointScreen !== null && snapSetup.endpointScreen !== null, '平面外点/端点仍在屏幕内', JSON.stringify(snapSetup))
  await page.mouse.move(snapSetup.endpointScreen.x, snapSetup.endpointScreen.y)
  await wait(300)
  await geo(() => window.__cad3dGeo.commandLine.run('line'))
  await page.mouse.move(snapSetup.endpointScreen.x, snapSetup.endpointScreen.y)
  await wait(400)
  const endpointSnap = await geo(() => window.__cad3dGeo.snapInfo())
  expect(endpointSnap?.hit?.type === 'endpoint', '捕捉到 Front 平面外的曲线端点', JSON.stringify(endpointSnap?.hit))
  expect(
    Array.isArray(endpointSnap?.hit?.point) &&
      Math.abs(endpointSnap.hit.point[1] - 5) < 1e-6,
    '捕捉点保留平面外 y=5（没有被投影到 CPlane）',
    JSON.stringify(endpointSnap?.hit?.point),
  )
  await page.mouse.click(snapSetup.endpointScreen.x, snapSetup.endpointScreen.y)
  await wait(300)
  const endpointPicked = await geo(() => window.__cad3dGeo.drawPreview?.())
  expect(
    Array.isArray(endpointPicked?.points) &&
      endpointPicked.points.length === 1 &&
      Math.abs(endpointPicked.points[0][1] - 5) < 1e-6,
    '取点使用捕捉世界坐标（落点才投影到 CPlane）',
    JSON.stringify(endpointPicked?.points?.[0]),
  )
  await page.evaluate(() => {
    document
      .querySelector('canvas.bio-cad3d-canvas')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await wait(200)

  await page.mouse.move(snapSetup.pointScreen.x, snapSetup.pointScreen.y)
  await geo(() => window.__cad3dGeo.commandLine.run('line'))
  await page.mouse.move(snapSetup.pointScreen.x, snapSetup.pointScreen.y)
  await wait(400)
  const pointSnap = await geo(() => window.__cad3dGeo.snapInfo())
  expect(pointSnap?.hit?.type === 'point', '捕捉到 Front 平面外的点对象', JSON.stringify(pointSnap?.hit))
  await page.evaluate(() => {
    document
      .querySelector('canvas.bio-cad3d-canvas')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await wait(200)

  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p301-04-cplane-snap.png') })
  note('SHOT p301-04-cplane-snap.png')

  /* ───────── ⑩ 运行环境干净 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/favicon|404 \(Not Found\)|Failed to load resource/.test(entry.text) &&
      !entry.url.includes('/favicon'),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole.slice(0, 2)))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p301-05-final.png') })
  note('SHOT p301-05-final.png')
} catch (error) {
  fatal = error
  note(`EXCEPTION ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note(`\nP301 验收：${passed}/${checks.length} PASS${failed === 0 ? '' : `，${failed} FAIL`}`)
  if (fatal !== null) note(`致命错误：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  note(`日志：${LOG_PATH}`)
  try {
    await browser?.close()
  } catch {
    // 浏览器已退出。
  }
  for (const entry of [server, serverNoDxf]) {
    if (entry === null) continue
    entry.child.kill('SIGTERM')
    await wait(300)
    if (entry.child.exitCode === null) entry.child.kill('SIGKILL')
  }
  if (failed > 0 || fatal !== null) process.exitCode = 1
}
