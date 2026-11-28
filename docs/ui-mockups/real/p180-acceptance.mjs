/**
 * P180 真机冒烟：三维网格 UI（显示/选中、导入、布尔、减面、修复、测量、导出、图层）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p180-acceptance.mjs
 *
 * 自起演示服务（端口 5248，隔离 /tmp/p180-arch-data*，BIO_PROFILE=arch-scheme）：
 *  ① API 造两个部分重叠的单位立方体网格（ms-1、ms-2，union 体积应为 1.5）；
 *  ② UI 显示/选中，面板属性（类型「网格」、顶点/三角/体积/包围盒/图层）；
 *  ③ 网格布尔 union → 新网格 ms-3，内核测量体积 1.500 m³；
 *  ④ 减面 50%（ms-1 三角数 12 → 更少，一条 undo 替换原对象）；
 *  ⑤ 测量（内核体积/面积/三角数/流形）、导出 OBJ（下载文件名用内核返回名）；
 *  ⑥ 隐藏层不画不拾取、锁定层可画不可选并提示；
 *  ⑦ 导入 .obj（隐藏 file input）→ 新网格对象并自动选中；
 *  ⑧ 控制台 0 非预期 error。
 *
 * 截图写 /tmp/p180-*.png；日志写 docs/ui-mockups/real/p180-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P180_PORT ?? 5248)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p180-arch-data'
const WORKSPACE_DIR = '/tmp/p180-arch-workspace'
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

async function getJson(path) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function postJson(path, body) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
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

/**
 * 单位立方体（每面 4×4 细分、跨面按坐标焊点 → 98 顶点 192 三角，离散体积 1）。
 *
 * 为什么不用 12 三角的立方体：manifold 的二次误差减面在 12 三角的盒子上会
 * 拒绝坍缩（减不动），测不出“减面 50%”。细分后 192 → 96 正好一半，且形状/
 * 体积仍是单位立方体，union 体积仍可精确断言 1.5。
 */
function subdividedCube(subdivisions = 4) {
  const positions = []
  const indices = []
  const lookup = new Map()
  const vertex = (x, y, z) => {
    const key = `${x},${y},${z}`
    let index = lookup.get(key)
    if (index === undefined) {
      index = positions.length / 3
      lookup.set(key, index)
      positions.push(x, y, z)
    }
    return index
  }
  // 每个面的 (s,t) 参数基：s × t 就是外法向，保证三角形朝外。
  const maps = [
    (s, t) => [1, s, t],
    (s, t) => [0, t, s],
    (s, t) => [t, 1, s],
    (s, t) => [s, 0, t],
    (s, t) => [s, t, 1],
    (s, t) => [t, s, 0],
  ]
  for (const map of maps) {
    const grid = []
    for (let i = 0; i <= subdivisions; i += 1) {
      const row = []
      for (let j = 0; j <= subdivisions; j += 1) {
        const [x, y, z] = map(i / subdivisions, j / subdivisions)
        row.push(vertex(x, y, z))
      }
      grid.push(row)
    }
    for (let i = 0; i < subdivisions; i += 1) {
      for (let j = 0; j < subdivisions; j += 1) {
        const a = grid[i][j]
        const b = grid[i + 1][j]
        const c = grid[i + 1][j + 1]
        const d = grid[i][j + 1]
        indices.push(a, b, c, a, c, d)
      }
    }
  }
  return { positions, indices }
}

const UNIT_CUBE = subdividedCube(4)

function cubeAt(offsetX) {
  const positions = UNIT_CUBE.positions.map((value, index) =>
    index % 3 === 0 ? value + offsetX : value,
  )
  return encodeMesh(positions, UNIT_CUBE.indices)
}

const serverLines = []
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
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
let buffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(`[stderr] ${line}`)
})

let browser = null
let page = null
let fatal = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  const started = Date.now()
  let ready = false
  while (Date.now() - started < 120000) {
    try {
      const state = await getJson('/api/geo/state')
      if (state.status === 200) {
        ready = true
        break
      }
    } catch {
      // 服务未就绪。
    }
    await wait(200)
  }
  expect(ready, '演示服务已启动且 /api/geo/state 可读', String(ready))

  /* ───────── ① API 造两个部分重叠的单位立方体 ───────── */
  const cubeA = cubeAt(0)
  const cubeB = cubeAt(0.5)
  const createdA = await postJson('/api/geo/objects', { kind: 'mesh', ...cubeA })
  expect(createdA.status === 200 && createdA.json?.ok === true, 'API 创建网格 ms-1（立方体 [0,1]³）', createdA.text.slice(0, 160))
  const createdB = await postJson('/api/geo/objects', { kind: 'mesh', ...cubeB })
  expect(createdB.status === 200 && createdB.json?.ok === true, 'API 创建网格 ms-2（x 偏移 0.5）', createdB.text.slice(0, 160))
  const stateAfterCreate = await getJson('/api/geo/state')
  const createdObjects = Array.isArray(stateAfterCreate.json?.document?.objects)
    ? stateAfterCreate.json.document.objects
    : []
  expect(
    createdObjects.filter((object) => object.kind === 'mesh').map((object) => object.id).join(',') === 'ms-1,ms-2',
    '服务端网格对象 id 为 ms-1、ms-2',
    createdObjects.map((object) => object.id).join(','),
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
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 120000 })
  await page.waitForSelector('.bio-geo-panel', { timeout: 120000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 120000 })
  await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const docObjects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const meshStates = () => page.evaluate(() => window.__cad3dGeo.meshState())
  const layerRows = () => page.evaluate(() => window.__cad3dGeo.layers())
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  const selectId = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const selectMany = (ids) => page.evaluate((objectIds) => window.__cad3dGeo.session.selectMany(objectIds), ids)
  const clickCommand = (id) => page.locator(`[data-command="${id}"]`).click()
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const propsText = async () => (await page.locator('.bio-geo-props').innerText()).replace(/\n/g, ' | ')
  const screenshot = async (name) => {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const fillDialog = async (dialog, values) => {
    for (const [param, value] of Object.entries(values)) {
      await page.locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`).fill(String(value))
    }
  }
  const selectDialog = async (dialog, param, value) => {
    await page.locator(`[data-geo-dialog="${dialog}"] [data-geo-param="${param}"]`).selectOption(value)
  }
  const submitDialog = async (dialog) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    await page.waitForSelector(`[data-geo-dialog="${dialog}"]`, { state: 'detached', timeout: 30000 })
  }
  const clickCanvasCenter = async (id) => {
    const point = await project(id)
    if (point === null) throw new Error(`project(${id}) 返回 null`)
    await page.mouse.click(point.x, point.y)
    await wait(200)
  }

  /* ───────── ② UI 同步、显示、属性 ───────── */
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await docObjects()).length === 2, 'UI 同步 2 个网格')
  expect(
    (await page.locator('[data-geo-id="ms-1"]').count()) === 1,
    '对象列表出现网格行 ms-1',
  )
  expect(
    (await page.locator('[data-geo-id="ms-1"]').getAttribute('data-geo-kind-label')) === '网格',
    '面板行类型标注「网格」',
  )
  for (const id of [
    'cad3d.geo.mesh-import',
    'cad3d.geo.mesh-boolean',
    'cad3d.geo.mesh-simplify',
    'cad3d.geo.mesh-repair',
    'cad3d.geo.mesh-measure',
    'cad3d.geo.mesh-export',
  ]) {
    expect((await page.locator(`[data-command="${id}"]`).count()) === 1, `命令存在：${id}`)
  }
  await page.locator('[data-geo-id="ms-1"]').click()
  await waitUntil(async () => (await geoState()).selectedId === 'ms-1', '选中 ms-1')
  const props = await propsText()
  expect(/网格/.test(props), '属性面板显示类型「网格」', props)
  expect(/顶点\s*\|\s*98 个/.test(props), '属性面板顶点 98 个', props)
  expect(/三角\s*\|\s*192 个/.test(props), '属性面板三角 192 个', props)
  expect(/体积\s*\|\s*1\.000 m³/.test(props), '属性面板体积 1.000 m³（客户端 meshVolume）', props)
  expect(/包围盒/.test(props), '属性面板显示包围盒', props)
  expect(/图层\s*\|\s*默认图层/.test(props), '属性面板显示图层', props)
  await selectId(null)
  await clickCanvasCenter('ms-1')
  expect(
    ['ms-1', 'ms-2'].includes((await geoState()).selectedId),
    '视口 Raycaster 命中网格并选中',
    String((await geoState()).selectedId),
  )
  await screenshot('p180-01-mesh-display.png')

  /* ───────── ③ 网格布尔 union ───────── */
  await selectMany(['ms-1', 'ms-2'])
  await waitUntil(async () => (await geoState()).selectedIds.length === 2, '多选两个网格')
  await clickCommand('cad3d.geo.mesh-boolean')
  await page.waitForSelector('[data-geo-dialog="mesh-boolean"]', { timeout: 20000 })
  expect(true, '「网格布尔…」打开 mesh-boolean 对话框')
  await selectDialog('mesh-boolean', 'op', 'union')
  await submitDialog('mesh-boolean')
  await waitUntil(async () => (await docObjects()).length === 3, '布尔结果写入文档')
  const booleanObject = (await docObjects()).find((object) => object.id === 'ms-3')
  expect(booleanObject?.kind === 'mesh', '布尔结果创建为文档网格 ms-3', JSON.stringify(booleanObject?.id))
  expect((await geoState()).selectedId === 'ms-3', '布尔成功后选中新对象 ms-3', String((await geoState()).selectedId))
  expect((await docObjects()).filter((object) => object.kind === 'mesh').length === 3, '输入网格对象保留（3 个网格）')
  await clickCommand('cad3d.geo.mesh-measure')
  await waitUntil(async () => /网格测量/.test(await toasts()), '布尔结果测量 toast')
  expect(/体积 1\.500 m³/.test(await toasts()), '布尔 union 体积 = 1.500 m³', (await toasts()).slice(0, 180))
  expect(/流形/.test(await toasts()), '布尔结果报告流形状态', (await toasts()).slice(0, 180))
  const unionState = (await meshStates()).find((record) => record.objectId === 'ms-3')
  expect(Math.abs((unionState?.measure?.volume ?? 0) - 1.5) < 1e-6, 'meshState 记录 ms-3 内核体积 1.5', JSON.stringify(unionState?.measure))
  await screenshot('p180-02-boolean.png')

  /* ───────── ④ 减面 50% ───────── */
  await selectId('ms-1')
  await clickCommand('cad3d.geo.mesh-simplify')
  await page.waitForSelector('[data-geo-dialog="mesh-simplify"]', { timeout: 20000 })
  expect(true, '「减面…」打开 mesh-simplify 对话框')
  await fillDialog('mesh-simplify', { ratio: 0.5 })
  await submitDialog('mesh-simplify')
  await waitUntil(
    async () => {
      const object = (await docObjects()).find((entry) => entry.id === 'ms-1')
      return Number.isFinite(object?.triangleCount) && object.triangleCount < 192
    },
    'ms-1 三角数被减面',
  )
  const simplified = (await docObjects()).find((object) => object.id === 'ms-1')
  expect(
    simplified.triangleCount > 0 && simplified.triangleCount < 192,
    '减面 50%：192 → 更少三角',
    String(simplified.triangleCount),
  )
  expect(
    Math.abs(simplified.triangleCount / 192 - 0.5) < 0.06,
    '减面比例接近 50%',
    `${simplified.triangleCount}/192`,
  )
  expect(
    typeof simplified.positionsBase64 === 'string' &&
      simplified.positionsBase64 !== cubeA.positionsBase64,
    '减面后文档 positions 被替换',
  )
  expect((await geoState()).selectedId === 'ms-1', '减面后仍选中原对象 ms-1', String((await geoState()).selectedId))
  await screenshot('p180-03-simplify.png')

  /* ───────── ⑤ 测量 / 导出 OBJ ───────── */
  await clickCommand('cad3d.geo.mesh-measure')
  await waitUntil(async () => /网格测量 ms-1/.test(await toasts()), 'ms-1 测量 toast')
  expect(/网格测量 ms-1/.test(await toasts()), '「测量网格」报告 ms-1 体积/面积/三角/流形', (await toasts()).slice(0, 220))

  const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
  await clickCommand('cad3d.geo.mesh-export')
  await page.waitForSelector('[data-geo-dialog="mesh-export"]', { timeout: 20000 })
  expect(true, '「导出网格…」打开 mesh-export 对话框')
  await selectDialog('mesh-export', 'format', 'obj')
  await submitDialog('mesh-export')
  const download = await downloadPromise
  const suggested = download.suggestedFilename()
  const exportPath = '/tmp/p180-export.obj'
  await download.saveAs(exportPath)
  expect(/\.obj$/i.test(suggested), '下载文件名用内核返回名（.obj）', suggested)
  expect(existsSync(exportPath) && readFileSync(exportPath, 'utf8').length > 0, 'OBJ 文件已下载且非空', exportPath)
  const objText = existsSync(exportPath) ? readFileSync(exportPath, 'utf8') : ''
  expect(/^v\s/m.test(objText) || objText.includes('\nv '), '导出内容含 OBJ 顶点行', objText.slice(0, 80))
  await screenshot('p180-04-export.png')

  /* ───────── ⑦ 导入 OBJ（隐藏 file input） ───────── */
  const importPath = '/tmp/p180-import.obj'
  const importText = [
    'v 10 0 0',
    'v 11 0 0',
    'v 10 1 0',
    'v 10 0 1',
    'f 1 3 2',
    'f 1 2 4',
    'f 1 4 3',
    'f 2 3 4',
    '',
  ].join('\n')
  writeFileSync(importPath, importText, 'utf8')
  await page.setInputFiles('[data-role="cad3d-mesh-file"]', importPath)
  await clickCommand('cad3d.geo.mesh-import')
  await waitUntil(async () => (await docObjects()).length === 4, '导入网格写入文档')
  const imported = (await docObjects()).find((object) => object.kind === 'mesh' && object.id === 'ms-4')
  expect(imported?.kind === 'mesh', '导入生成新网格对象 ms-4', JSON.stringify(imported?.id))
  expect((await geoState()).selectedId === 'ms-4', '导入成功后选中新网格', String((await geoState()).selectedId))
  expect(/已导入网格 ms-4/.test(await toasts()), '导入 toast 带对象 id', (await toasts()).slice(0, 180))
  await screenshot('p180-05-import.png')

  // 修复：1 个网格 → 内核 repair；无论是否改变都 notify 焊接/退化/非流形数字。
  await selectId('ms-4')
  await clickCommand('cad3d.geo.mesh-repair')
  await waitUntil(async () => /网格修复 ms-4/.test(await toasts()), 'ms-4 修复 toast')
  expect(
    /焊接 \d+ 顶点、移除 \d+ 退化三角、翻转 \d+ 三角、非流形边 \d+/.test(await toasts()),
    '「修复网格」报告焊接/退化/翻面/非流形边数字',
    (await toasts()).slice(-160),
  )

  /* ───────── ⑥ 图层隐藏 / 锁定 ───────── */
  const layerCreated = await postJson('/api/geo/layers', { name: '网格层' })
  expect(layerCreated.status === 200, 'API 新建图层「网格层」', layerCreated.text.slice(0, 120))
  const assigned = await postJson('/api/geo/layers/assign', {
    ids: ['ms-1', 'ms-2', 'ms-3'],
    layerId: 'ly-2',
  })
  expect(assigned.status === 200, 'API 把 ms-1/ms-2/ms-3 移到 ly-2', assigned.text.slice(0, 120))
  await page.evaluate(() => window.__cad3dGeo.session.load())
  await waitUntil(async () => (await layerRows()).length === 2, 'UI 同步 2 个图层')

  const layerRow = (id) => page.locator(`[data-geo-layer-id="${id}"]`)
  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === false, '隐藏 ly-2')
  await selectId(null)
  const hiddenCenter = await project('ms-1')
  if (hiddenCenter !== null) {
    await page.mouse.click(hiddenCenter.x, hiddenCenter.y)
    await wait(400)
  }
  expect((await geoState()).selectedId === null, '隐藏层网格不画/不拾取', String((await geoState()).selectedId))
  expect((await selectId('ms-1')) === null, '隐藏层网格不能被程序选中')
  await screenshot('p180-06-hidden-layer.png')

  await layerRow('ly-2').locator('[data-layer-toggle="visible"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.visible === true, '恢复 ly-2 可见')
  await layerRow('ly-2').locator('[data-layer-toggle="lock"]').click()
  await waitUntil(async () => (await layerRows()).find((layer) => layer.id === 'ly-2')?.locked === true, '锁定 ly-2')
  await selectId(null)
  await clickCanvasCenter('ms-1')
  expect((await geoState()).selectedId === null, '锁定层网格可画不可选', String((await geoState()).selectedId))
  expect(/锁定/.test(await toasts()), '锁定层拾取给出「图层已锁定」提示', (await toasts()).slice(0, 200))
  await screenshot('p180-07-locked-layer.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409|404)/i.test(text) &&
      !/status of (503|409|404)/i.test(text),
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
  try {
    child.kill('SIGTERM')
    await wait(400)
    if (child.exitCode === null) child.kill('SIGKILL')
  } catch {
    // 服务可能已退出。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed + (fatal === null ? 0 : 1)
const summary = [
  '# P180 真机冒烟（三维网格 UI / M5b）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${checks.length} PASS；FAIL ${failed}`,
  fatal === null ? '- 运行：完成' : `- 运行：异常 ${fatal instanceof Error ? fatal.message : String(fatal)}`,
  '',
  ...log,
  '',
  'FAILED:',
  ...checks.filter((check) => !check.pass).map((check) => `- ${check.label}：${check.detail}`),
  '',
  '服务端日志末尾：',
  ...serverLines.slice(-12),
].join('\n')
writeFileSync(resolve(HERE, 'p180-verify-log.txt'), `${summary}\n`, 'utf8')
console.log('')
console.log(`合计：${passed}/${checks.length} PASS；FAIL ${failed}`)
console.log(`日志：${resolve(HERE, 'p180-verify-log.txt')}`)
if (failed > 0 || fatal !== null) process.exitCode = 1
