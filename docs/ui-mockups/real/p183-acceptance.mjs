/**
 * P183 真机冒烟：3dm 导入/导出 UI + HTTP（M6 HTTP/UI 第一批）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p183-acceptance.mjs
 *
 * 自起演示服务（端口 5250，隔离 /tmp/p183-arch-data*，BIO_PROFILE=arch-scheme）：
 *  ① 用 bio-3dm 生成夹具：2 层（结构/梁父子）+ 点/圆/椭圆，写 /tmp/p183-fixture.3dm；
 *  ② API 先建一个点（制造一条历史），再 UI 导入夹具：
 *     文档整体替换、历史清空、图层/对象列表与视口都能看到；
 *  ③ UI 导出 3dm → 下载 /tmp/p183-export.3dm（model.3dm），字节非空；
 *  ④ 再导入导出的文件：对象数/图层数与首次导入一致（往返稳定）；
 *  ⑤ 坏文件 API 400 `geo-3dm-invalid` 且零写入；
 *  ⑥ 非 cad3d profile（struct，端口 5251）上两条路由回 503 `geo-disabled`；
 *  ⑦ 控制台 0 非预期 error。
 *
 * 截图写 /tmp/p183-*.png；日志写 docs/ui-mockups/real/p183-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { clickCommand as clickRibbonCommand } from './ribbon-helper.mjs'
import { export3dm } from '../../../packages/bio-3dm/dist/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P183_PORT ?? 5250)
const BASE = `http://127.0.0.1:${PORT}/`
const STRUCT_PORT = PORT + 1
const STRUCT_BASE = `http://127.0.0.1:${STRUCT_PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p183-arch-data'
const WORKSPACE_DIR = '/tmp/p183-arch-workspace'
const STRUCT_DATA_DIR = '/tmp/p183-struct-data'
const STRUCT_WORKSPACE_DIR = '/tmp/p183-struct-workspace'
const FIXTURE_PATH = '/tmp/p183-fixture.3dm'
const EXPORT_PATH = '/tmp/p183-export.3dm'
const SCREENSHOT_DIR = '/tmp'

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
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 20000, intervalMs = 100) {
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

async function requestJson(base, path, init) {
  const response = await fetch(`${base}${path.replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

const postJson = (base, path, body) =>
  requestJson(base, path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

const getJson = (base, path) => requestJson(base, path)

/** 启动演示服务并收集日志；返回 { child, lines }。 */
function startServer({ port, dataDir, workspaceDir, profile }) {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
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
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER(${port}) ${line}`)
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

/** 等到 `/api/geo/state` 给出任意 HTTP 响应（200 或 503 都算服务已就绪）。 */
async function waitForServer(base, timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await getJson(base, '/api/geo/state')
      if (state.status === 200 || state.status === 503) return state
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  throw new Error(`演示服务未就绪（${timeoutMs} ms）`)
}

/**
 * 夹具：2 层父子 + 圆/椭圆的圆心点 + 圆 + 椭圆。
 *
 * 直接交给 bio-3dm 的 `export3dm` 落成真实 3dm 字节（走 rhino3dm wasm），
 * 与用户从 Rhino 里另存的文件是同一条解析/写入路径。
 */
const FIXTURE_DOCUMENT = {
  format: 'bio-arch',
  version: 3,
  units: 'm',
  tolerance: 1e-6,
  layers: [
    { id: 'ly-1', name: '结构', color: '#ff8000', visible: true, locked: false, order: 0 },
    { id: 'ly-2', name: '梁', visible: true, locked: false, order: 1, parentId: 'ly-1' },
  ],
  currentLayerId: 'ly-1',
  counters: { point: 2, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 2 },
  objects: [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-2', point: [2, 0, 0] },
    // v3：曲线自带坐标，不再引用 point 对象（点位仍是独立对象，用于稳定 id 断言）。
    { kind: 'circle', id: 'cv-1', layerId: 'ly-1', center: [0, 0, 0], normal: [0, 0, 1], radius: 1 },
    {
      kind: 'ellipse',
      id: 'cv-2',
      layerId: 'ly-2',
      center: [2, 0, 0],
      normal: [0, 0, 1],
      majorRadius: 1,
      minorRadius: 0.4,
      rotation: 0.3,
    },
  ],
}

const child = startServer({
  port: PORT,
  dataDir: DATA_DIR,
  workspaceDir: WORKSPACE_DIR,
  profile: 'arch-scheme',
})
note(`演示服务 PID=${child.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)

let structServer = null
let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const state = await waitForServer(BASE)
  expect(state.status === 200, '演示服务已启动且 /api/geo/state 可读', String(state.status))

  /* ───────── ① 生成 3dm 夹具 ───────── */
  assertFixture()
  const fixture = export3dm(FIXTURE_DOCUMENT)
  writeFileSync(FIXTURE_PATH, Buffer.from(fixture.bytes))
  const fixtureBytes = readFileSync(FIXTURE_PATH)
  note(`夹具 ${FIXTURE_PATH}（${fixtureBytes.length} B），导出 warnings：${fixture.warnings.join('；') || '无'}`)
  expect(fixtureBytes.length > 0, 'bio-3dm 生成夹具 3dm 文件非空', `${fixtureBytes.length} B`)
  const fixtureBase64 = fixtureBytes.toString('base64')

  /* ───────── ② API 先建一个点（制造历史），UI 再导入夹具 ───────── */
  const preloaded = await postJson(BASE, '/api/geo/objects', { kind: 'point', point: [9, 9, 9] })
  expect(
    preloaded.status === 200 && preloaded.json?.history?.depth === 1,
    'API 预置一个点，历史深度 1',
    preloaded.text.slice(0, 160),
  )

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const layers = () => page.evaluate(() => window.__cad3dGeo.layers())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const clickCommand = (id) => clickRibbonCommand(page, id)
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const propsText = async () => (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  await waitUntil(async () => (await geoState()).loaded === true, 'UI 几何会话加载完成')

  // 命令与隐藏文件框的稳定契约（验收脚本/用户都靠它们）。
  for (const id of ['cad3d.geo.import-3dm', 'cad3d.geo.export-3dm']) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }
  expect(
    (await page.locator('[data-role="cad3d-3dm-file"]').count()) === 1,
    '隐藏 3dm 文件框存在（data-role=cad3d-3dm-file）',
  )
  expect(
    /\.3dm/i.test(
      (await page.locator('[data-role="cad3d-3dm-file"]').getAttribute('accept')) ?? '',
    ),
    '文件框 accept 含 .3dm',
  )

  await page.setInputFiles('[data-role="cad3d-3dm-file"]', FIXTURE_PATH)
  await clickCommand('cad3d.geo.import-3dm')
  await waitUntil(async () => (await geoState()).document?.objects?.length === 4, '导入 4 个对象')
  const imported = await geoState()
  expect(imported.document.objects.length === 4, '导入后文档 4 个对象（2 点 + 圆 + 椭圆）', String(imported.document.objects.length))
  expect(imported.document.layers.length === 2, '导入后文档 2 个图层', String(imported.document.layers.length))
  expect(
    imported.document.layers.find((layer) => layer.id === 'ly-2')?.parentId === 'ly-1',
    '图层父子关系保留（ly-2 → ly-1）',
    JSON.stringify(imported.document.layers.map((layer) => [layer.id, layer.parentId])),
  )
  expect(imported.history.depth === 0, '导入替换后撤销历史清空（depth 0）', String(imported.history.depth))
  expect(imported.history.canUndo === false, '导入后不能撤销回导入前文档')
  expect(
    !imported.document.objects.some(
      (object) => object.kind === 'point' && object.point?.[0] === 9,
    ),
    '导入前 API 预置的点未混入新文档（整体替换）',
  )
  expect(/已导入 4 个对象 \/ 图层 2 \/ 单位 m/.test(await toasts()), '导入 toast 报告对象/图层/单位', (await toasts()).slice(0, 200))

  // 图层/对象列表与属性面板都直接可见（session reload 的显示链路）。
  const layerRows = await layers()
  expect(layerRows.length === 2, '图层面板显示 2 行', JSON.stringify(layerRows.map((row) => row.id)))
  expect(
    layerRows.map((row) => row.name).sort().join(',') === '梁,结构',
    '图层名称为 结构/梁',
    layerRows.map((row) => row.name).join(','),
  )
  for (const id of ['pt-1', 'pt-2', 'cv-1', 'cv-2']) {
    expect((await page.locator(`[data-geo-id="${id}"]`).count()) === 1, `对象列表出现 ${id}`)
  }
  expect((await project('cv-1')) !== null, '圆在视口里可见（可取到投影坐标）')
  await page.locator('[data-geo-id="cv-1"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'cv-1', '选中 cv-1')
  const props = await propsText()
  expect(/圆/.test(props), '属性面板显示类型「圆」', props)
  expect(/结构/.test(props), '属性面板显示图层「结构」', props)
  await screenshot('p183-01-import.png')

  /* ───────── ③ UI 导出 3dm ───────── */
  const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
  await clickCommand('cad3d.geo.export-3dm')
  const download = await downloadPromise
  const suggested = download.suggestedFilename()
  await download.saveAs(EXPORT_PATH)
  const exportedBytes = existsSync(EXPORT_PATH) ? readFileSync(EXPORT_PATH) : Buffer.alloc(0)
  expect(suggested === 'model.3dm', '下载文件名为 model.3dm', suggested)
  expect(exportedBytes.length > 0, '导出的 3dm 文件非空', `${exportedBytes.length} B`)
  await waitUntil(async () => /已导出 3dm：model\.3dm/.test(await toasts()), '导出 toast')
  expect(/已导出 3dm：model\.3dm/.test(await toasts()), '导出 toast 报告文件名', (await toasts()).slice(0, 160))
  await screenshot('p183-02-export.png')

  /* ───────── ④ 再导入导出的 3dm：数量/图层一致 ───────── */
  await page.setInputFiles('[data-role="cad3d-3dm-file"]', EXPORT_PATH)
  await clickCommand('cad3d.geo.import-3dm')
  await waitUntil(async () => (await geoState()).document?.objects?.length === 4, '往返后 4 个对象')
  const roundtrip = await geoState()
  expect(roundtrip.document.objects.length === 4, '导出→再导入后对象数不变（4）', String(roundtrip.document.objects.length))
  expect(roundtrip.document.layers.length === 2, '导出→再导入后图层数不变（2）', String(roundtrip.document.layers.length))
  expect(
    roundtrip.document.objects.map((object) => object.id).sort().join(',') ===
      'cv-1,cv-2,pt-1,pt-2',
    '往返后对象 id 稳定（cv-1,cv-2,pt-1,pt-2）',
    roundtrip.document.objects.map((object) => object.id).join(','),
  )
  expect((await layers()).length === 2, '往返后图层面板仍为 2 行')
  await screenshot('p183-03-roundtrip.png')

  /* ───────── ⑤ 坏文件 API 400 + 零写入 ───────── */
  const beforeBad = await getJson(BASE, '/api/geo/state')
  const bad = await postJson(BASE, '/api/geo/import-3dm', {
    bytesBase64: Buffer.from('这不是 3dm').toString('base64'),
  })
  expect(bad.status === 400, '坏文件导入回 400', String(bad.status))
  expect(bad.json?.error?.code === 'geo-3dm-invalid', '坏文件错误码 geo-3dm-invalid', String(bad.json?.error?.code))
  const afterBad = await getJson(BASE, '/api/geo/state')
  expect(
    JSON.stringify(afterBad.json?.document) === JSON.stringify(beforeBad.json?.document),
    '导入失败零写入（文档不变）',
  )

  /* ───────── ⑥ 非 cad3d profile：503 geo-disabled ───────── */
  rmSync(STRUCT_DATA_DIR, { recursive: true, force: true })
  rmSync(STRUCT_WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(STRUCT_DATA_DIR, { recursive: true })
  mkdirSync(STRUCT_WORKSPACE_DIR, { recursive: true })
  structServer = startServer({
    port: STRUCT_PORT,
    dataDir: STRUCT_DATA_DIR,
    workspaceDir: STRUCT_WORKSPACE_DIR,
    profile: 'struct',
  })
  const structState = await waitForServer(STRUCT_BASE)
  expect(structState.status === 503, 'struct profile 的 /api/geo/state 回 503', String(structState.status))
  const disabledImport = await postJson(STRUCT_BASE, '/api/geo/import-3dm', { bytesBase64: fixtureBase64 })
  const disabledExport = await postJson(STRUCT_BASE, '/api/geo/export-3dm', {})
  expect(
    disabledImport.status === 503 && disabledImport.json?.error?.code === 'geo-disabled',
    '非 cad3d profile 的 import-3dm 回 503 geo-disabled',
    disabledImport.text.slice(0, 160),
  )
  expect(
    disabledExport.status === 503 && disabledExport.json?.error?.code === 'geo-disabled',
    '非 cad3d profile 的 export-3dm 回 503 geo-disabled',
    disabledExport.text.slice(0, 160),
  )

  /* ───────── ⑦ 控制台 ───────── */
  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404|400)/i.test(text) &&
      !/status of (503|409|404|400)/i.test(text),
  )
  expect(pageErrors.length === 0, '页面无 pageerror', JSON.stringify(pageErrors))
  expect(unexpectedConsole.length === 0, '控制台无非预期 error', JSON.stringify(unexpectedConsole.slice(0, 3)))
} catch (error) {
  fatal = error
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已关闭。
  }
  for (const server of [child, structServer]) {
    if (server === null || server === undefined) continue
    try {
      server.child.kill('SIGTERM')
    } catch {
      // 可能已退出。
    }
    await wait(400)
    try {
      if (server.child.exitCode === null) server.child.kill('SIGKILL')
    } catch {
      // 可能已退出。
    }
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P183 真机冒烟（3dm 导入/导出 UI + HTTP / M6）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 3dm 源：bio-3dm wasm 生成（2 层 / 2 点 / 圆 / 椭圆）`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...child.lines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p183-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p183-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1

/** 夹具形状自检：范围错了没有必要再去起浏览器。 */
function assertFixture() {
  const kinds = FIXTURE_DOCUMENT.objects.map((object) => object.kind)
  if (FIXTURE_DOCUMENT.layers.length !== 2) throw new Error('夹具必须有 2 个图层')
  if (!kinds.includes('point') || !kinds.includes('circle') || !kinds.includes('ellipse')) {
    throw new Error('夹具必须含点/圆/椭圆')
  }
}
