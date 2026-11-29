/**
 * P255 真机验收：命令选择双模式 C3（子对象 / 过滤器在 awaitSelection 生效）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p255-acceptance.mjs
 *
 * 自起演示服务（端口 5304，隔离 /tmp/p255-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造闭合立方体 ms-1、偏移立方体 ms-2、点 pt-1、直线 cv-1；
 *  ② 删除无选择 → awaitSelection；提示行带「顶点/边/面 + 完成/取消」chips；
 *  ③ 「顶点」chip 切入子对象通道：真实鼠标点顶点、Shift 加、Ctrl 减、真实
 *     框选；子对象计数/高亮/所属网格选择同步；选择阶段零写入；
 *  ④ Esc 恢复进入前的对象选择与子对象模式/档位/选择，零写入；
 *  ⑤ Enter → 删除选中三角面（对象数不变、三角数减少、一条 undo）；
 *  ⑥ 选择过滤器排除网格 → 子对象点选被拒并提示；隐藏/锁定网格 → 对应原因；
 *  ⑦ 预选子对象 + 删除 → 直接执行（不进入选择阶段）；
 *  ⑧ 网格命令（Trim/拆分…）无选择时进入选择阶段；拆分按选中边走子对象通道，
 *     预览零写入、取消零写入；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p255-01…04。
 *
 * 断言 ≥ 25。日志写 p255-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { activateTabForCommand, clickCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P255_PORT ?? 5304)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p255-arch-data'
const WORKSPACE_DIR = '/tmp/p255-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p255-verify-log.txt')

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
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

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

/** 单位立方体：8 顶点 / 12 三角 / 18 边（闭合，便于断言三角数变化）。 */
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
const CUBE_VERTICES = Array.from({ length: CUBE_POSITIONS.length / 3 }, (_, index) => [
  CUBE_POSITIONS[index * 3],
  CUBE_POSITIONS[index * 3 + 1],
  CUBE_POSITIONS[index * 3 + 2],
])
function uniqueEdges(indices) {
  const seen = new Set()
  const edges = []
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const triangle = [indices[index], indices[index + 1], indices[index + 2]]
    for (let offset = 0; offset < 3; offset += 1) {
      const a = triangle[offset]
      const b = triangle[(offset + 1) % 3]
      if (a === b) continue
      const low = Math.min(a, b)
      const high = Math.max(a, b)
      const key = `${low}:${high}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ low, high })
    }
  }
  return edges
}
const CUBE_EDGE_MIDPOINTS = uniqueEdges(CUBE_INDICES).map((edge) => {
  const a = CUBE_VERTICES[edge.low]
  const b = CUBE_VERTICES[edge.high]
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
})
const CUBE_FACE_CENTROIDS = Array.from({ length: CUBE_INDICES.length / 3 }, (_, triangle) => {
  const [ia, ib, ic] = [CUBE_INDICES[triangle * 3], CUBE_INDICES[triangle * 3 + 1], CUBE_INDICES[triangle * 3 + 2]]
  const a = CUBE_VERTICES[ia]
  const b = CUBE_VERTICES[ib]
  const c = CUBE_VERTICES[ic]
  return [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]
})

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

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

  /* ───────── ① API 夹具：立方体 ×2 + 点 + 直线 ───────── */
  const cube = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(CUBE_POSITIONS, CUBE_INDICES),
  })
  expect(cube.status === 200 && cube.json?.ok === true, 'API 创建立方体网格 ms-1', cube.text.slice(0, 160))
  const shifted = CUBE_POSITIONS.map((value, index) => (index % 3 === 0 ? value + 3 : value))
  const cube2 = await postJson('/api/geo/objects', {
    kind: 'mesh',
    ...encodeMesh(shifted, CUBE_INDICES),
  })
  expect(cube2.status === 200 && cube2.json?.ok === true, 'API 创建偏移立方体网格 ms-2', cube2.text.slice(0, 160))
  const point = await postJson('/api/geo/objects', { kind: 'point', point: [-4, 0, 0] })
  expect(point.status === 200, 'API 创建点 pt-1', String(point.status))
  const line = await postJson('/api/geo/objects', {
    kind: 'line',
    start: [-4, 2.5, 0],
    end: [2, 2.5, 0],
  })
  expect(line.status === 200, 'API 创建直线 cv-1', String(line.status))
  const FIXTURE_COUNT = 4

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(900)
  const fixtureHistoryDepth = await page.evaluate(
    () => window.__cad3dGeo.state().history.depth,
  )

  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const objects = () => page.evaluate(() => window.__cad3dGeo.state().document.objects)
  const objectById = async (id) => (await objects()).find((object) => object.id === id)
  const objectCount = async () => (await objects()).length
  const historyDepth = async () =>
    await page.evaluate(() => window.__cad3dGeo.state().history.depth)
  const selectionIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const session = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const subObject = () => page.evaluate(() => window.__cad3dGeo.subObject())
  const promptInfo = () => page.evaluate(() => window.__cad3dGeo.commandLine.prompt())
  const filters = () => page.evaluate(() => window.__cad3dGeo.filters())
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const shot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const commandState = async (commandId) => {
    await activateTabForCommand(page, commandId)
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    return {
      visible: (await button.count()) === 1 && (await button.first().isVisible()),
      ariaDisabled: await button.first().getAttribute('aria-disabled'),
    }
  }
  const startSession = async (commandId, label) => {
    await clickCommand(page, commandId)
    await waitUntil(async () => (await session()).active === true, label)
    return session()
  }
  const typeCommand = async (text) => {
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(300)
  }
  const finishWithDockEnter = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await page.keyboard.press('Enter')
    await wait(400)
  }
  const clickChip = async (label) => {
    const chip = page
      .locator('[data-role="command-prompt-chip"]')
      .filter({ hasText: label })
      .first()
    await chip.click()
    await wait(300)
  }
  const findPick = async (kind, objectId, candidates) =>
    page.evaluate(
      ({ kind, objectId, candidates }) => {
        const api = window.__cad3dGeo
        for (const point of candidates) {
          const screen = api.projectPoint(point)
          if (screen === null) continue
          const hit = api.pickMeshSubObjectAt(screen.x, screen.y, kind, objectId)
          if (hit !== null) return { screen, hit }
        }
        return null
      },
      { kind, objectId, candidates },
    )
  /** 顶点正好在剪影上时沿“顶点 → 立方体中心”向内偏移 6/10px，保证真实点击命中。 */
  const findVertexPick = async (objectId, excludeIndex = -1) =>
    page.evaluate(
      ({ objectId, vertices, excludeIndex }) => {
        const api = window.__cad3dGeo
        const center = api.projectPoint([0.5, 0.5, 0.5])
        if (center === null) return null
        for (let index = 0; index < vertices.length; index += 1) {
          if (index === excludeIndex) continue
          const base = api.projectPoint(vertices[index])
          if (base === null) continue
          const dx = center.x - base.x
          const dy = center.y - base.y
          const length = Math.hypot(dx, dy)
          if (!(length > 0)) continue
          for (const distance of [6, 10]) {
            const screen = {
              x: base.x + (dx / length) * distance,
              y: base.y + (dy / length) * distance,
            }
            const hit = api.pickMeshSubObjectAt(screen.x, screen.y, 'vertex', objectId)
            const objectHit = api.pickAt(screen.x, screen.y)
            if (
              hit !== null &&
              hit.vertexIndex === index &&
              objectHit !== null &&
              objectHit.id === objectId
            ) {
              return { screen, hit, index }
            }
          }
        }
        return null
      },
      { objectId, vertices: CUBE_VERTICES, excludeIndex },
    )
  const clickAt = async (screen, key = null) => {
    if (key !== null) await page.keyboard.down(key)
    await page.mouse.move(screen.x, screen.y, { steps: 4 })
    await wait(120)
    await page.mouse.click(screen.x, screen.y)
    if (key !== null) await page.keyboard.up(key)
    await wait(350)
  }
  const boxSelectCube = async () => {
    const canvas = await page.locator('canvas.bio-cad3d-canvas').boundingBox()
    const bounds = await page.evaluate((vertices) => {
      const api = window.__cad3dGeo
      const screens = vertices.map((point) => api.projectPoint(point)).filter(Boolean)
      if (screens.length === 0) return null
      return {
        minX: Math.min(...screens.map((screen) => screen.x)),
        maxX: Math.max(...screens.map((screen) => screen.x)),
        minY: Math.min(...screens.map((screen) => screen.y)),
        maxY: Math.max(...screens.map((screen) => screen.y)),
      }
    }, CUBE_VERTICES)
    if (bounds === null) throw new Error('立方体投影包围盒为空')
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
    await wait(400)
  }
  const setStyle = async (id, style) => {
    const response = await postJson('/api/geo/update', { id, patch: { style } })
    if (response.status !== 200) throw new Error(`样式更新失败 ${id}: ${response.text}`)
    await page.evaluate(() => window.__cad3dGeo.session.load())
    await waitUntil(async () => {
      const object = await objectById(id)
      return JSON.stringify(object?.style ?? {}) === JSON.stringify(style)
    }, `样式刷新 ${id}`)
  }
  const resetSubMode = () =>
    page.evaluate(() => {
      const api = window.__cad3dGeo
      api.setSubObjectMode(false)
      api.clearSubSelection()
      api.selectMany([])
    })

  expect((await objectCount()) === FIXTURE_COUNT, '夹具对象数 4', String(await objectCount()))
  expect((await selectionIds()).length === 0, '验收起点：无选择')

  /* ───────── ③ 删除无选择 → awaitSelection + 档位 chips ───────── */
  const deleteButton = await commandState('cad3d.geo.delete')
  expect(deleteButton.visible && deleteButton.ariaDisabled !== 'true', '无选择时「删除」不禁用')

  const started = await startSession('cad3d.geo.delete', '删除进入选择阶段')
  expect(started.stage === 'awaitSelection' && started.count === 0, '删除进入 awaitSelection 且无候选')
  expect(/请选择几何对象/.test(started.prompt), '对象提示说明要选择几何对象', started.prompt)
  const chips = (await promptInfo()).options.map((option) => option.label)
  expect(
    ['顶点', '边', '面', '完成 Enter', '取消 Esc'].every((label) => chips.includes(label)),
    '提示行提供顶点/边/面 + 完成/取消 chips',
    JSON.stringify(chips),
  )
  expect((await historyDepth()) === fixtureHistoryDepth, '进入选择阶段零写入')

  await clickChip('顶点')
  let current = await session()
  expect(current.channel === 'sub' && current.subMode === 'vertex', '「顶点」chip 切入子对象通道')
  expect((await subObject()).mode === true, '子对象模式随命令选择打开')

  /* ───────── ④ 真实鼠标点选顶点 + 计数/高亮 ───────── */
  const firstVertex = await findVertexPick('ms-1')
  if (firstVertex === null) throw new Error('找不到可命中的立方体顶点')
  await clickAt(firstVertex.screen)
  current = await session()
  expect(
    current.subCount === 1 &&
      current.subSelections[0]?.kind === 'mesh-vertex' &&
      current.subSelections[0]?.vertexIndex === firstVertex.index,
    '点选加入 1 个顶点',
    JSON.stringify(current.subSelections),
  )
  expect((await selectionIds()).includes('ms-1'), '子对象所属网格同步进对象选择')
  expect((await subObject()).overlay?.count === 1, '视口子对象高亮 1 个')
  expect((await objectById('ms-1')).triangleCount === 12, '点选阶段不改几何')
  await shot('p255-01-subobject-await.png')

  const secondVertex = await findVertexPick('ms-1', firstVertex.index)
  if (secondVertex === null) throw new Error('找不到第二个可命中顶点')
  await clickAt(secondVertex.screen, 'Shift')
  current = await session()
  expect(current.subCount === 2, 'Shift 点选加选第 2 个顶点', String(current.subCount))
  await clickAt(secondVertex.screen, 'Control')
  current = await session()
  expect(current.subCount === 1, 'Ctrl 点选减选第 2 个顶点', String(current.subCount))

  /* ───────── ⑤ 切边 / 框选 / Esc 零写入 ───────── */
  await clickChip('边')
  current = await session()
  expect(current.subMode === 'edge' && current.subCount === 0, '「边」chip 切档并清空候选')
  const edgePick = await findPick('edge', 'ms-1', CUBE_EDGE_MIDPOINTS)
  if (edgePick === null) throw new Error('找不到可命中的立方体边')
  await clickAt(edgePick.screen)
  current = await session()
  expect(
    current.subCount === 1 && current.subSelections[0]?.kind === 'mesh-edge',
    '点选加入 1 条边',
    JSON.stringify(current.subSelections),
  )

  await page.keyboard.press('Escape')
  await wait(350)
  expect((await session()).active === false, 'Esc 退出选择阶段')
  expect((await subObject()).mode === false, 'Esc 恢复进入前的子对象模式（关）')
  expect((await selectionIds()).length === 0, 'Esc 恢复进入前的对象选择')
  expect((await historyDepth()) === fixtureHistoryDepth, 'Esc 零写入')
  expect((await objectById('ms-1')).triangleCount === 12, 'Esc 不改几何')

  /* ───────── ⑥ 框选子对象 + Enter → 删除三角面（一条 undo） ───────── */
  await startSession('cad3d.geo.delete', '再次进入删除选择')
  await clickChip('顶点')
  await boxSelectCube()
  current = await session()
  expect(current.subCount >= 4, '真实鼠标框选到 ≥4 个顶点', String(current.subCount))
  await clickChip('面')
  const facePick = await findPick('face', 'ms-1', CUBE_FACE_CENTROIDS)
  if (facePick === null) throw new Error('找不到可命中的三角面')
  await clickAt(facePick.screen)
  current = await session()
  expect(
    current.subCount === 1 && current.subSelections[0]?.kind === 'mesh-face',
    '点选加入 1 个三角面',
    JSON.stringify(current.subSelections),
  )
  const depthBeforeDelete = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(
    async () => (await objectById('ms-1')).triangleCount === 11,
    '删除子对象三角面',
  )
  expect((await objectCount()) === FIXTURE_COUNT, '删除子对象不删网格对象')
  expect((await objectById('ms-1')).triangleCount === 11, '网格三角数 12 → 11')
  expect((await session()).active === false, '完成后退出选择阶段')
  expect((await subObject()).count === 0, '完成后清空子对象选择')
  expect((await historyDepth()) === depthBeforeDelete + 1, '删除子对象只占 1 条 undo')
  await shot('p255-02-subobject-delete.png')
  await typeCommand('u')
  await waitUntil(async () => (await objectById('ms-1')).triangleCount === 12, '撤销子对象删除')
  expect((await objectById('ms-1')).triangleCount === 12, '一条 undo 恢复三角面')

  /* ───────── ⑦ 选择过滤器：排除网格时子对象点选被拒 ───────── */
  await page.evaluate(() => window.__cad3dGeo.setFilterTypes(['point']))
  expect((await filters()).types.includes('mesh') === false, '过滤器排除网格类型')
  await clearToasts()
  await startSession('cad3d.geo.delete', '过滤器下进入删除选择')
  await clickChip('顶点')
  await clickAt(firstVertex.screen)
  current = await session()
  expect(current.subCount === 0, '被过滤器排除的网格不能选子对象')
  expect(/过滤器/.test(await toasts()), '过滤器拒绝有可读提示', await toasts())
  await page.keyboard.press('Escape')
  await wait(250)
  await clearToasts()
  await page.evaluate(() => window.__cad3dGeo.resetFilters())
  expect((await filters()).isDefault === true, '复位选择过滤器')

  /* ───────── ⑧ 隐藏 / 锁定网格：子对象点选给对应原因 ───────── */
  await setStyle('ms-1', { visible: false })
  await startSession('cad3d.geo.delete', '隐藏网格下进入删除选择')
  await clickChip('顶点')
  await clickAt(firstVertex.screen)
  current = await session()
  expect(current.subCount === 0, '隐藏网格不能选子对象')
  expect(current.active === true, '隐藏网格点选后仍留在选择阶段')
  await page.keyboard.press('Escape')
  await wait(250)
  await setStyle('ms-1', { visible: true, locked: true })
  await startSession('cad3d.geo.delete', '锁定网格下进入删除选择')
  await clickChip('顶点')
  await clickAt(firstVertex.screen)
  current = await session()
  expect(current.subCount === 0, '锁定网格不能选子对象')
  expect(/锁定/.test(current.error), '锁定网格提示可读', current.error)
  await page.keyboard.press('Escape')
  await wait(250)
  await setStyle('ms-1', { visible: true, locked: false })
  await resetSubMode()

  /* ───────── ⑨ 预选子对象 → 删除直接执行（不进入选择阶段） ───────── */
  await page.evaluate(() => {
    const api = window.__cad3dGeo
    api.setSubObjectMode(true)
    api.setSubMode('face')
    api.setMeshSubSelections([
      { objectId: 'ms-1', kind: 'mesh-face', faceIndex: 1, triangleIndex: 1 },
    ])
    api.selectMany(['ms-1'])
  })
  const directDepth = await historyDepth()
  await clickCommand(page, 'cad3d.geo.delete')
  await waitUntil(async () => (await objectById('ms-1')).triangleCount === 11, '预选子对象直接删除')
  expect((await session()).active === false, '预选满足时不再进入选择阶段')
  expect((await historyDepth()) === directDepth + 1, '预选子对象删除一条 undo')
  await typeCommand('u')
  await waitUntil(async () => (await objectById('ms-1')).triangleCount === 12, '撤销预选删除')

  /* ───────── ⑩ 网格命令（Trim/拆分）接入选择阶段 ───────── */
  await resetSubMode()
  const trimDepth = await historyDepth()
  const trimStart = await startSession('cad3d.geo.mesh-trim', '修剪无选择进入选择阶段')
  expect(trimStart.stage === 'awaitSelection', '网格修剪无选择进入 awaitSelection')
  expect(/网格/.test(trimStart.prompt), '修剪提示说明选择网格/闭合多段线', trimStart.prompt)
  await clickAt(firstVertex.screen)
  current = await session()
  expect(current.count === 1 && current.ids.includes('ms-1'), '修剪选择阶段点选 1 个网格')
  await page.keyboard.press('Escape')
  await wait(250)
  expect((await session()).active === false, '修剪 Esc 退出选择阶段')
  expect((await historyDepth()) === trimDepth, '修剪 Esc 零写入')

  await clearToasts()
  const unweldStart = await startSession('cad3d.geo.mesh-unweld', '拆分无选择进入选择阶段')
  expect(
    unweldStart.channel === 'sub' && unweldStart.subMode === 'edge',
    '拆分自动进入边子对象通道',
    JSON.stringify({ channel: unweldStart.channel, subMode: unweldStart.subMode }),
  )
  expect(/网格边/.test(unweldStart.prompt), '拆分提示说明选择网格边', unweldStart.prompt)
  const unweldEdge = await findPick('edge', 'ms-1', CUBE_EDGE_MIDPOINTS)
  if (unweldEdge === null) throw new Error('找不到可命中的拆分边')
  await clickAt(unweldEdge.screen)
  current = await session()
  expect(current.subCount === 1, '拆分选择到 1 条边', String(current.subCount))
  const unweldDepth = await historyDepth()
  await finishWithDockEnter()
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.meshEditState().pending)) !== null,
    '按选中边拆分预览',
    60000,
  )
  expect(true, '拆分命令消费边子对象并生成预览')
  expect((await objectById('ms-1')).triangleCount === 12, '拆分预览不写文档')
  expect((await historyDepth()) === unweldDepth, '拆分预览零写入')
  await shot('p255-03-unweld-preview.png')
  await typeCommand('mesh.unweld cancel')
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.meshEditState().pending)) === null,
    '取消拆分预览',
  )
  expect(true, '拆分预览可取消（零写入）')

  /* ───────── ⑪ 收尾 ───────── */
  await resetSubMode()
  expect((await objectCount()) === FIXTURE_COUNT, '收尾对象数回到夹具值')
  expect(pageErrors.length === 0, '0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  const unexpectedConsole = consoleErrors.filter((entry) => !/Failed to load resource/.test(entry))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole.slice(0, 3)))
  expect(nativeDialogs.length === 0, '0 原生 dialog', JSON.stringify(nativeDialogs))
  await shot('p255-04-final.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack : String(error)}`)
  if (page !== null) {
    try {
      await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p255-fatal.png') })
    } catch {
      // 页面可能已关闭。
    }
  }
} finally {
  if (browser !== null) {
    await Promise.race([browser.close().catch(() => {}), wait(5000)])
  }
  if (server !== null) server.child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  const total = checks.length
  note(`\n结果：${passed}/${total} 通过；${fatal === null ? '无致命错误' : '有致命错误'}`)
  const summary = [
    '# P255 验收日志（命令选择 C3：子对象 / 过滤器）',
    '',
    `- 时间：${new Date().toISOString()}`,
    `- 结果：${passed}/${total} 通过`,
    fatal === null ? '- 致命错误：无' : `- 致命错误：${fatal.message}`,
    '',
    ...log,
  ].join('\n')
  writeFileSync(LOG_PATH, `${summary}\n`, 'utf8')
  if (passed !== total || fatal !== null) process.exitCode = 1
  // 服务端子进程/旧连接偶尔会留下句柄；验收脚本以断言结果为准，写完日志即退出。
  process.exit(process.exitCode ?? 0)
}
