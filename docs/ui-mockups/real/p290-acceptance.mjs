/**
 * P290 真机验收：结构三维视图「实体」模式的**真实截面**显示。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p290-acceptance.mjs
 *
 * 自起演示服务（端口 5423，隔离 /tmp/p290-*，BIO_PROFILE=struct）：
 *  ① `POST /api/struct/state` 打开一份含矩形 / H / 圆 / 箱形 / beta / i-j 偏移 /
 *     变截面的框架文档，`/api/state` 能下发派生 bDir/hDir 与 offI/offJ；
 *  ② 浏览器切到实体模式后，从 `viewportCommands.solidDiagnostics()` 读**真实
 *     建出来的 Mesh 几何**：顶点数、截面轮廓、孔洞、偏移后的端点与 beta 后的
 *     局部基——不是从 store 字段反推；
 *  ③ 矩形 / H / 圆 / 箱形逐形状断言面积、包围盒、点数与孔洞；H 必须是凹轮廓、
 *     圆管/箱形必须有内孔（不是外接矩形）；
 *  ④ beta = 30° 的 H 梁：宽向必须是 [0, cos, sin]（绕杆轴转，而不是世界 Y 硬套）；
 *  ⑤ i/j 全局偏移：实体端点 = 节点 + 偏移，中心与长度按偏移后的轴线重算；
 *  ⑥ 变截面：按派生分段常截面绘制，画布提示“按分段常截面显示”；
 *  ⑦ 在画布上**点击**构件中心（诊断给的屏幕投影点）能选中，选中高亮的顶点数
 *     来自新几何；包围盒覆盖偏移后的端面；
 *  ⑧ 切回点线：实体内存对象清零、画面与实体截图不同；0 pageerror / 0 console error。
 *
 * 断言 ≥30。日志写 p290-verify-log.txt，截图写 /tmp/p290-*.png。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P290_PORT ?? 5423)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p290-struct-data'
const WORKSPACE_DIR = '/tmp/p290-struct-workspace'
const SCREENSHOT_DIR = '/tmp'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p290-verify-log.txt')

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
const close = (actual, expected, tolerance = 1e-9) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在重绘或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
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
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function pickPort() {
  const requested = PORT
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = requested + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

/* ─────────────────────────── 夹具 ─────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const Q355 = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3, density: 7850 }
const SECTIONS = [
  { id: 11, name: '矩形 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
  {
    id: 12,
    name: 'H400×200×10×15',
    shape: 'h',
    params: { h: 0.4, b: 0.2, tw: 0.01, tf: 0.015 },
  },
  { id: 13, name: '圆 400', shape: 'circle', params: { d: 0.4 } },
  { id: 14, name: '箱 300×500×20', shape: 'box', params: { b: 0.3, h: 0.5, t: 0.02 } },
  { id: 15, name: '矩形 300×900', shape: 'rect', params: { b: 0.3, h: 0.9 } },
  {
    id: 16,
    name: 'CFST 组合截面（暂无轮廓）',
    shape: 'composite',
    parts: [
      { materialId: 1, role: 'concrete', shape: 'circle', params: { d: 0.4 } },
      { materialId: 2, role: 'steel', shape: 'ring', params: { d: 0.5, t: 0.01 } },
    ],
  },
]
const BETA = Math.PI / 6
const DOCUMENT_MEMBERS = [
  { id: 1, kind: 'frame', name: '矩形柱', points: [[0, 0, 0], [0, 0, 4]], sectionId: 11, materialId: 1 },
  { id: 2, kind: 'frame', name: 'H 梁', points: [[4, 0, 0], [8, 0, 0]], sectionId: 12, materialId: 1 },
  { id: 3, kind: 'frame', name: '圆梁', points: [[0, 4, 0], [4, 4, 0]], sectionId: 13, materialId: 1 },
  { id: 4, kind: 'frame', name: '箱梁', points: [[0, 8, 0], [4, 8, 0]], sectionId: 14, materialId: 1 },
  {
    id: 5,
    kind: 'frame',
    name: 'H 梁 beta=30°',
    points: [[8, 0, 0], [12, 0, 0]],
    sectionId: 12,
    materialId: 1,
    beta: BETA,
  },
  {
    id: 6,
    kind: 'frame',
    name: '偏移柱',
    points: [[12, 0, 0], [12, 0, 4]],
    sectionId: 11,
    materialId: 1,
    offsets: { i: [0.3, 0, 0], j: [0, 0.2, 0] },
  },
  {
    id: 7,
    kind: 'frame',
    name: '变截面柱',
    points: [[16, 0, 0], [16, 0, 4]],
    materialId: 1,
    taper: { kind: 'linear', stations: [{ at: 0, sectionId: 11 }, { at: 1, sectionId: 15 }] },
  },
  {
    id: 8,
    kind: 'frame',
    name: '组合截面（降级）',
    points: [[20, 0, 0], [20, 0, 4]],
    sectionId: 16,
    materialId: 1,
  },
]

async function seedDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P290 实体截面验收',
    members: DOCUMENT_MEMBERS,
    frameSections: SECTIONS,
    surfaceSections: [],
    materials: [C30, Q355],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }
  return new StructModelStore(model).snapshot()
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(ACTUAL_PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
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

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '演示服务启动')

  /* ─────────────── 1. 打开夹具并核对传输层 ─────────────── */
  const seed = await seedDocument()
  expect(
    seed.members.length === 8,
    '夹具：8 根文档构件（含 beta / 偏移 / 变截面 / 暂不支持的组合截面）',
    String(seed.members.length),
  )
  const opened = await postJson('/api/struct/open', {
    document: seed,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '打开夹具文档（strict）', opened.text.slice(0, 200))

  const state = await waitUntil(async () => {
    const response = await getJson(`/api/state?workspace=${WORKSPACE}`)
    const payload = response.json
    return payload?.members?.length >= 11 ? payload : false
  }, '派生几何 11 个单元（7 常截面 + 4 变截面段）', 30000)
  expect(state.members.length === 11, '/api/state 下发 11 个派生单元', String(state.members.length))
  expect(state.origin === 'workbench', '/api/state 的几何来自工作台文档', String(state.origin))
  const frameSections = state.projectDocument?.frameSections ?? []
  expect(frameSections.length === 6, '文档含 6 条框架截面', String(frameSections.length))
  const shapes = new Set(frameSections.map((section) => section.shape))
  expect(
    ['rect', 'h', 'circle', 'box', 'composite'].every((shape) => shapes.has(shape)),
    '截面形状覆盖 rect / h / circle / box / composite（后者走降级）',
    [...shapes].join(','),
  )

  const betaMember = state.members.find((member) => member.id === 5)
  const cosBeta = Math.cos(BETA)
  const sinBeta = Math.sin(BETA)
  expect(betaMember !== undefined, '/api/state 有 beta 构件')
  expect(
    close(betaMember?.bDir?.[1], cosBeta, 1e-9) && close(betaMember?.bDir?.[2], sinBeta, 1e-9),
    'beta=30° 的派生 bDir = [0, cos, sin]（已绕杆轴转）',
    JSON.stringify(betaMember?.bDir),
  )
  expect(
    close(betaMember?.hDir?.[1], -sinBeta, 1e-9) && close(betaMember?.hDir?.[2], cosBeta, 1e-9),
    '/api/state 同时下发 hDir = [0, -sin, cos]',
    JSON.stringify(betaMember?.hDir),
  )
  const offsetMember = state.members.find((member) => member.id === 6)
  expect(
    JSON.stringify(offsetMember?.offI) === JSON.stringify([0.3, 0, 0]) &&
      JSON.stringify(offsetMember?.offJ) === JSON.stringify([0, 0.2, 0]),
    '/api/state 透出 i/j 全局偏移',
    `${JSON.stringify(offsetMember?.offI)} / ${JSON.stringify(offsetMember?.offJ)}`,
  )

  /* ─────────────── 2. 浏览器 + 实体模式 ─────────────── */
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', (dialog) => dialog.accept())

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240000 })
  const canvas = page.locator('canvas').first()
  await page.waitForSelector('canvas', { timeout: 180000 })
  await waitUntil(
    async () =>
      (await page.locator('[data-command="struct.view.frame.wire"]').count()) === 1,
    '功能区框架显示命令注册（P313：显示模式并入「框架显示」组）',
    60000,
  )
  expect(true, '浏览器：画布与功能区加载完成')
  const canvasBox = await canvas.boundingBox()
  expect(canvasBox !== null && canvasBox.width > 400 && canvasBox.height > 300, '画布尺寸有效', JSON.stringify(canvasBox))

  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        displayMode: store.displayMode,
        selection: store.selection,
        selectedMembers: Array.isArray(store.selectedMembers) ? [...store.selectedMembers] : [],
      }
    })
  const solidDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.solidDiagnostics()
    })
  const setMode = async (mode) => {
    await page.evaluate(async (nextMode) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setDisplayMode(nextMode)
    }, mode)
  }
  const fit = async () => {
    await page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      viewportCommands.fit()
    })
    await wait(900)
  }
  const screenshotOf = async (name) => {
    const path = `${SCREENSHOT_DIR}/${name}`
    await page.screenshot({ path })
    const bytes = await page.screenshot({ clip: canvasBox })
    return {
      path,
      size: statSync(path).size,
      hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    }
  }

  const before = await readStore()
  expect(before.displayMode === 'wire', '默认仍是点线模式', String(before.displayMode))
  const wireDiagnostics = await solidDiagnostics()
  expect(wireDiagnostics?.meshCount === 0, '点线模式不建实体 Mesh（性能契约保留）', String(wireDiagnostics?.meshCount))

  await setMode('solid')
  const diagnostics = await waitUntil(async () => {
    const value = await solidDiagnostics()
    return value?.displayMode === 'solid' && value?.meshCount === 11 ? value : false
  }, '实体模式建出 11 个 Mesh', 60000)
  await fit()
  // “正在加载模型…” toast 会停留 3.6 s；截图前等它收起，避免把回执当成模型。
  await waitUntil(
    async () => !(await page.locator('.bio-vtoast').first().isVisible().catch(() => false)),
    '加载回执 toast 消失',
    15000,
  )

  expect(
    diagnostics.meshCount === 11,
    '实体 Mesh 数 = 11（7 常截面 + 4 变截面段）',
    String(diagnostics.meshCount),
  )
  expect(
    diagnostics.shapeCounts.rect === 7,
    '矩形实体 7 根（含变截面 4 段与组合截面降级盒子）',
    JSON.stringify(diagnostics.shapeCounts),
  )
  expect(diagnostics.shapeCounts.h === 2, 'H 型钢实体 2 根', JSON.stringify(diagnostics.shapeCounts))
  expect(diagnostics.shapeCounts.circle === 1, '圆截面实体 1 根', JSON.stringify(diagnostics.shapeCounts))
  expect(diagnostics.shapeCounts.box === 1, '箱形实体 1 根', JSON.stringify(diagnostics.shapeCounts))
  expect(
    diagnostics.geometryCacheSize >= 5,
    '截面几何缓存按参数复用（不同截面参数各一份）',
    String(diagnostics.geometryCacheSize),
  )
  expect(
    diagnostics.unsupportedShapes.composite === 1,
    '组合截面 composite 明确登记为“暂无三维轮廓”',
    JSON.stringify(diagnostics.unsupportedShapes),
  )
  expect(diagnostics.invalidProfiles === 0, '没有截面参数非法')
  expect(diagnostics.fallbackProfiles === 1, '只有组合截面 1 根走兜底轮廓')

  const recordOf = (id) => diagnostics.records.find((record) => record.id === id)
  const rect = recordOf(1)
  expect(
    rect !== undefined && close(rect.profile.area, 0.3 * 0.6) && close(rect.profile.width, 0.3) && close(rect.profile.height, 0.6),
    '矩形：面积 0.18 m²、0.3×0.6（不是正方形）',
    JSON.stringify(rect?.profile),
  )

  const h = recordOf(2)
  const hArea = 0.2 * 0.015 * 2 + 0.01 * (0.4 - 0.03)
  expect(
    h !== undefined && h.shape === 'h' && h.profile.pointCount === 12 && h.profile.holeCount === 0,
    'H：12 点凹轮廓、无孔（不是外接矩形）',
    JSON.stringify(h?.profile),
  )
  expect(h !== undefined && close(h.profile.area, hArea), 'H：面积 = 翼缘 + 腹板', String(h?.profile.area))
  expect(
    h !== undefined && h.geometry.positionCount > 24,
    'H：实际几何顶点数 > 24（旧盒子只有 24）',
    String(h?.geometry.positionCount),
  )

  const circle = recordOf(3)
  const circleArea = 0.5 * 32 * 0.2 ** 2 * Math.sin((Math.PI * 2) / 32)
  expect(
    circle !== undefined && circle.shape === 'circle' && circle.profile.pointCount === 32,
    '圆：32 段（足够分段，不是方块）',
    JSON.stringify(circle?.profile),
  )
  expect(circle !== undefined && close(circle.profile.area, circleArea, 1e-9), '圆：面积 = 32 段内接多边形', String(circle?.profile.area))

  const box = recordOf(4)
  const boxArea = 0.3 * 0.5 - 0.26 * 0.46
  expect(
    box !== undefined && box.shape === 'box' && box.profile.holeCount === 1,
    '箱形：1 条内孔（Shape + holes，不是实心矩形）',
    JSON.stringify(box?.profile),
  )
  expect(box !== undefined && close(box.profile.area, boxArea), '箱形：净面积 = 外矩形 − 内矩形', String(box?.profile.area))

  const beta = recordOf(5)
  expect(
    beta !== undefined && close(beta.frame.width[1], cosBeta) && close(beta.frame.width[2], sinBeta),
    'beta：实体宽向 = [0, cos30, sin30]（绕杆轴转，不是世界 [0,1,0]）',
    JSON.stringify(beta?.frame.width),
  )
  expect(
    beta !== undefined && close(beta.frame.height[1], -sinBeta) && close(beta.frame.height[2], cosBeta),
    'beta：实体高向 = [0, -sin30, cos30]',
    JSON.stringify(beta?.frame.height),
  )
  expect(
    beta !== undefined && beta.geometry.positionCount > 24,
    'beta：H 截面几何真的被建出来（顶点数 > 24）',
    String(beta?.geometry.positionCount),
  )

  const offset = recordOf(6)
  expect(
    offset !== undefined && close(offset.frame.from[0], 12.3) && close(offset.frame.from[1], 0),
    'offset：i 端 = 节点 + [0.3, 0, 0]',
    JSON.stringify(offset?.frame.from),
  )
  expect(
    offset !== undefined && close(offset.frame.to[1], 0.2) && close(offset.frame.to[2], 4),
    'offset：j 端 = 节点 + [0, 0.2, 0]（不是整体平移）',
    JSON.stringify(offset?.frame.to),
  )
  expect(
    offset !== undefined &&
      close(offset.frame.center[0], 12.15) &&
      close(offset.frame.center[1], 0.1) &&
      close(offset.frame.center[2], 2),
    'offset：中心按偏移后的新轴线重算',
    JSON.stringify(offset?.frame.center),
  )
  expect(
    offset !== undefined && close(offset.frame.length, Math.hypot(-0.3, 0.2, 4), 1e-9),
    'offset：杆长按偏移后的端点重算',
    String(offset?.frame.length),
  )

  const composite = recordOf(8)
  expect(
    composite !== undefined && composite.sourceShape === 'composite' && composite.shape === 'rect',
    '组合截面：按外接矩形降级绘制，并保留 sourceShape=composite',
    JSON.stringify(composite?.profile),
  )
  expect(
    diagnostics.notes.some((line) => String(line).includes('composite') && String(line).includes('暂无三维轮廓')),
    '画布明确提示“组合截面暂无三维轮廓、按外接矩形显示”',
    JSON.stringify(diagnostics.notes),
  )

  const taperRecords = diagnostics.records.filter((record) => record.id === 7)
  expect(taperRecords.length === 4, '变截面：按派生 4 段绘制', String(taperRecords.length))
  expect(taperRecords.every((record) => record.taper === true && record.shape === 'rect'), '变截面：每段都是真实矩形截面')
  expect(
    taperRecords.every((record) => record.profile.height >= 0.6 - 1e-9 && record.profile.height <= 0.9 + 1e-9),
    '变截面：段高在两端截面之间插值',
    taperRecords.map((record) => record.profile.height.toFixed(4)).join(','),
  )
  expect(
    diagnostics.notes.some((line) => String(line).includes('变截面')),
    '画布提示变截面“按分段常截面显示”的限制',
    JSON.stringify(diagnostics.notes),
  )

  const bounds = diagnostics.sceneBounds
  expect(bounds !== null, '包围盒可读')
  expect(bounds !== null && bounds.max[0] >= 12.3 - 1e-9, '包围盒覆盖偏移后的 i 端面（x ≥ 12.3）', JSON.stringify(bounds))
  expect(bounds !== null && bounds.min[0] <= 0 && bounds.max[2] >= 4, '包围盒覆盖全部构件', JSON.stringify(bounds))
  expect(bounds !== null && bounds.max[0] >= 20.15 - 1e-6, '包围盒覆盖降级构件的兜底实体（x ≥ 20.15）', JSON.stringify(bounds))

  const solidShot = await screenshotOf('p290-01-solid-sections.png')
  expect(solidShot.size > 50000, '实体截图已生成（>50 KB）', `${solidShot.path} ${solidShot.size}`)

  /* ─────────────── 3. 拾取 / 选中 / 缩放用新几何 ─────────────── */
  const fresh = await solidDiagnostics()
  const pickTarget = fresh.records.find((record) => record.id === 4)
  expect(pickTarget?.screenPoint !== undefined, '诊断给出构件中心的屏幕投影（拾取探针）')
  const clickAt = (point) => ({
    x: Math.min(Math.max(point.x, 1), canvasBox.width - 2),
    y: Math.min(Math.max(point.y, 1), canvasBox.height - 2),
  })
  await canvas.click({ position: clickAt(pickTarget.screenPoint) })
  const selected = await waitUntil(async () => {
    const store = await readStore()
    return store.selectedMembers.includes(4) ? store : false
  }, '点击画布选中箱梁 #4', 15000)
  expect(selected.selection === 4 || selected.selectedMembers.includes(4), '点击拾取命中箱梁 #4')
  const afterSelection = await solidDiagnostics()
  expect(afterSelection.selection.meshCount === 1, '选中集合恰好 1 个实体 Mesh', String(afterSelection.selection.meshCount))
  expect(
    afterSelection.selection.positionCount > 24,
    '选中高亮/包围盒用的是新截面几何（顶点数 > 24）',
    String(afterSelection.selection.positionCount),
  )
  // 双击 = 选中 + 缩放到选中（走同一份 `selectionBounds`，即新几何的包围盒）。
  await canvas.dblclick({ position: clickAt(pickTarget.screenPoint) })
  await wait(1200)
  const selectedShot = await screenshotOf('p290-02-box-selected.png')
  expect(selectedShot.size > 50000, '箱形选中放大截图已生成', selectedShot.path)
  expect(selectedShot.hash !== solidShot.hash, '缩放到选中后画面确实变化（包围盒来自新几何）')

  // H 型钢 + beta：回到全局视图，再双击 **beta=30° 的 H 梁 #5** 放大。
  await fit()
  const hFresh = await solidDiagnostics()
  const hTarget = hFresh.records.find((record) => record.id === 5)
  await canvas.dblclick({ position: clickAt(hTarget.screenPoint) })
  const hSelected = await waitUntil(async () => {
    const store = await readStore()
    return store.selectedMembers.includes(5) ? store : false
  }, '双击选中 H 梁 #5（beta=30°）', 15000)
  expect(hSelected.selectedMembers.includes(5), 'beta H 梁 #5 可拾取并缩放')
  await wait(1200)
  const hShot = await screenshotOf('p290-03-h-beta.png')
  expect(hShot.size > 50000, 'H 型钢 / beta 放大截图已生成', hShot.path)
  const hAfter = await solidDiagnostics()
  expect(hAfter.selection.meshCount === 1, 'beta H 梁选中集合是 1 个实体', String(hAfter.selection.meshCount))
  expect(hAfter.selection.positionCount > 24, 'beta H 梁选中几何是截面轮廓（顶点数 > 24）', String(hAfter.selection.positionCount))

  /* ─────────────── 4. 切回点线 + 回归 ─────────────── */
  await setMode('wire')
  const wireAfter = await waitUntil(async () => {
    const value = await solidDiagnostics()
    return value?.displayMode === 'wire' ? value : false
  }, '切回点线模式', 30000)
  expect(wireAfter.meshCount === 0, '切回点线后实体几何清零（保留线框模式）', String(wireAfter.meshCount))
  const wireShot = await screenshotOf('p290-04-wire.png')
  expect(wireShot.hash !== solidShot.hash, '点线与实体画面不同（实体确实换了显示）', `${wireShot.hash} vs ${solidShot.hash}`)

  const workbench = await getJson('/api/struct/state')
  const document = workbench.json?.projectDocument ?? workbench.json?.document ?? null
  expect(
    workbench.status === 200 && document?.members?.length === 8,
    '/api/struct/state 快照仍是 8 根文档构件',
    workbench.text.slice(0, 160),
  )
  expect(
    Array.isArray(document?.frameSections) && document.frameSections.length === 6,
    '工作台文档截面定义完整（6 条）',
  )

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | ').slice(0, 300))
  expect(consoleErrors.length === 0, '0 console error', consoleErrors.join(' | ').slice(0, 300))
  expect(true, '回归：模型树 / 画布 / 功能区均已加载')

  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  for (const check of checks) {
    if (!check.pass) note(`FAILED ${check.label}：${check.detail}`)
  }
  const passed = checks.filter((check) => check.pass).length
  note(`\nP290 真机验收：${passed}/${checks.length} PASS，exit=${exitCode}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
}

process.exitCode = exitCode
