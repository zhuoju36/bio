/**
 * P282 真机验收：结构专业的**面构件**（三角面 / 四角面）绘制 + 属性 + AI 工具。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p282-acceptance.mjs
 *
 * 自起演示服务（端口 5422，隔离 /tmp/p282-*，BIO_PROFILE=struct）：
 *  ① HTTP `POST /api/struct/members` 创建面构件（3 / 4 角点、面截面、材料、行为），
 *     update / delete 同步，一条 undo；
 *  ② 校验失败零写入：退化 / 非共面 / 自交 / 重复点 / 截面类别 / 材料 / 三角面 none；
 *  ③ 功能区「面构件」组：三角形面 / 四边形面两个命令；
 *  ④ 视口连续点 3 / 4 个角点、实时预览；Esc 取消零写入；3 点自动成三角、
 *     4 点成四边、Enter 完成；完成后选中新面构件；
 *  ⑤ 属性面板显示面截面 / 材料 / 角点 / 面积 / 法向，面页签可改面截面 / 材料；
 *     表格选中后 Delete 删除、translate 随角点移动；
 *  ⑥ AI 工具 struct.add_surface_member / update_surface_member / delete_members /
 *     get_member / get_document（面字段）；每次写一条 undo、失败零写入；
 *  ⑦ 回归：框架绘制命令仍在、模型树/画布加载正常；0 pageerror。
 *
 * 断言 ≥30。日志写 p282-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P282_PORT ?? 5422)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p282-struct-data'
const WORKSPACE_DIR = '/tmp/p282-struct-workspace'
// 必须是已知夹具工作区 id（否则 /api/state 400 → 浏览器退回默认夹具）；
// 打开成功后 DocumentSession 把「portal-frame」记到本文档，状态读的就是它。
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p282-verify-log.txt')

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

async function stateDocument() {
  const state = await getJson('/api/struct/state')
  const document = state.json?.projectDocument ?? state.json?.document ?? null
  if (document === null || typeof document !== 'object' || !Array.isArray(document.joints)) {
    return document
  }
  // `/api/struct/state.document` 是 v7：角点 / 锚点从 `joints` 读，不经过迁移投影。
  const coords = new Map(document.joints.map((joint) => [joint.id, joint.coords]))
  const memberCoords = (member) =>
    (member?.joints ?? []).map((id) => coords.get(id)).filter((point) => Array.isArray(point))
  return {
    ...document,
    members: (document.members ?? []).map((member) => {
      const corners = memberCoords(member)
      // v6 的面构件 `points` 是两个锚点：corners[0] 与 corners[2]。
      const points =
        member?.kind === 'surface' ? [corners[0], corners[2]].filter(Boolean) : corners
      return { ...member, corners, points }
    }),
  }
}
async function surfaces() {
  const document = await stateDocument()
  return Array.isArray(document?.members)
    ? document.members.filter((member) => member?.kind === 'surface')
    : []
}
async function frames() {
  const document = await stateDocument()
  return Array.isArray(document?.members)
    ? document.members.filter((member) => member?.kind === 'frame')
    : []
}
async function waitSurfaceCount(count, label = '面构件数量') {
  return waitUntil(async () => {
    const list = await surfaces()
    return list.length === count ? list : false
  }, `${label} = ${count}`, 30000)
}
async function waitMember(id, predicate, label = `构件 #${id}`) {
  return waitUntil(async () => {
    const document = await stateDocument()
    const member = document?.members?.find((candidate) => candidate?.id === id)
    return member !== undefined && (predicate === undefined || predicate(member)) ? member : false
  }, label, 30000)
}
async function callTool(name, args) {
  const response = await postJson('/api/tools/call', {
    name,
    arguments: args,
    confirmed: true,
  })
  return response.json
}

/* ─────────────────────────── 端口 ─────────────────────────── */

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
const ACTUAL_BASE = `http://127.0.0.1:${ACTUAL_PORT}/`
const BASE = ACTUAL_BASE

/* ─────────────────────────── 夹具 ─────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const C40 = { id: 2, name: 'C40', kind: 'concrete', E: 3.25e10, nu: 0.2, density: 2500 }
const FRAME_SECTION = { id: 10, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }
const SURFACE_150 = { id: 11, name: '板 t=150', params: { thickness: 0.15 } }
const SURFACE_200 = { id: 12, name: '板 t=200', params: { thickness: 0.2 } }

async function seedDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P282 面构件验收',
    members: [],
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_150, SURFACE_200],
    materials: [C30, C40],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }
  return new StructModelStore(model).documentV7()
}

const TRI_POINTS = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 3, 0],
]
const QUAD_POINTS = [
  [8, 0, 0],
  [12, 0, 0],
  [12, 4, 0],
  [8, 4, 0],
]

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
  note(`演示服务已启动：${ACTUAL_BASE}`)

  /* ─────────────── 1. 打开夹具 ─────────────── */
  const seed = await seedDocument()
  expect(seed.formatVersion === 7, '夹具：v7 文档由 StructModelStore 生成', String(seed.formatVersion))
  expect(Array.isArray(seed.surfaceSections) && seed.surfaceSections.length === 2, '夹具：两条面截面')
  const opened = await postJson('/api/struct/open', {
    document: seed,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '打开夹具文档（strict）', opened.text.slice(0, 200))
  expect((await surfaces()).length === 0, '初始没有面构件')

  /* ─────────────── 2. HTTP create / update / delete + 一条 undo ─────────────── */
  const httpCreate = await postJson('/api/struct/members', {
    action: 'create',
    member: { kind: 'surface', corners: TRI_POINTS, sectionId: 11, materialId: 1, name: 'HTTP三角面' },
  })
  expect(httpCreate.status === 200 && httpCreate.json?.ok === true, 'HTTP 创建三角面成功', httpCreate.text.slice(0, 200))
  const httpId = Number(httpCreate.json?.id)
  expect(Number.isInteger(httpId) && httpId > 0, 'HTTP 返回新面构件 id', String(httpId))
  expect((await surfaces()).length === 1, 'HTTP 创建写入了 1 个面构件')
  const httpMember = await waitMember(httpId)
  expect(httpMember?.corners?.length === 3, 'HTTP 面构件 corners = 3')
  expect(httpMember?.points?.length === 2, 'HTTP 面构件 points 锚点 = 2')

  // v7 的 update 不再接受 corners（按坐标改几何会换掉 joint 身份）；
  // 先建 / 复用四角点，再按 joints 改构件。
  const quadJoints = await postJson('/api/struct/joints', { coords: QUAD_POINTS })
  expect(quadJoints.json?.ok === true, 'HTTP 建立四角面结点', quadJoints.text.slice(0, 200))
  const quadJointIds = (quadJoints.json?.joints ?? []).map((joint) => joint.id)
  const httpUpdate = await postJson('/api/struct/members', {
    action: 'update',
    id: httpId,
    member: { joints: quadJointIds, sectionId: 12, materialId: 2, name: 'HTTP四角面', surface: { behavior: 'plate' } },
  })
  expect(httpUpdate.status === 200 && httpUpdate.json?.ok === true, 'HTTP update 改角点/截面/材料/行为', httpUpdate.text.slice(0, 200))
  const updated = await waitMember(httpId, (member) => member?.corners?.length === 4)
  expect(updated?.sectionId === 12 && updated?.materialId === 2, 'HTTP update 写入截面 / 材料')
  expect(updated?.surface?.behavior === 'plate', 'HTTP update 写入面行为 plate')
  expect(
    Array.isArray(updated?.points) &&
      updated.points[0][0] === 8 &&
      updated.points[1][0] === 12 &&
      updated.points[1][1] === 4,
    'HTTP update 的 points 锚点随 corners 重算',
    JSON.stringify(updated?.points),
  )

  const httpRemove = await postJson('/api/struct/members', { action: 'remove', id: httpId })
  expect(httpRemove.status === 200 && httpRemove.json?.ok === true, 'HTTP delete 删除面构件')
  expect((await surfaces()).length === 0, 'HTTP delete 后没有面构件')
  const undo3 = await postJson('/api/struct/undo', {})
  expect(undo3.json?.ok === true && /删除/.test(undo3.json?.label ?? ''), 'undo 一次撤销删除', undo3.json?.label ?? '')
  const undo2 = await postJson('/api/struct/undo', {})
  expect(undo2.json?.ok === true && /修改/.test(undo2.json?.label ?? ''), '再 undo 撤销 update（一条一步）', undo2.json?.label ?? '')
  // v7 新建面时要先落 joints，历史条目可能不止一条（"编辑模型" + "新建面构件"）；
  // 这里按"删 / 改 / 建"三个逻辑动作断言，创建部分连续撤销到零面构件。
  let undoSteps = 3
  while ((await surfaces()).length > 0 && undoSteps < 8) {
    const more = await postJson('/api/struct/undo', {})
    expect(more.json?.ok === true, `继续 undo 撤销面构件创建（第 ${undoSteps + 1} 步）`, more.json?.label ?? '')
    undoSteps += 1
  }
  expect((await surfaces()).length === 0, '连续 undo 回到零面构件', `${undoSteps} 步`)

  /* ─────────────── 3. 校验失败零写入 ─────────────── */
  const beforeFailures = (await surfaces()).length
  const failureCases = [
    ['重复角点', { kind: 'surface', corners: [[0, 0, 0], [4, 0, 0], [4, 0, 0]], sectionId: 11, materialId: 1 }],
    ['退化/共线', { kind: 'surface', corners: [[0, 0, 0], [2, 0, 0], [4, 0, 0]], sectionId: 11, materialId: 1 }],
    ['非共面四角面', { kind: 'surface', corners: [[0, 0, 0], [4, 0, 0], [4, 4, 1], [0, 4, 0]], sectionId: 11, materialId: 1 }],
    ['自交四角面', { kind: 'surface', corners: [[0, 0, 0], [4, 4, 0], [4, 0, 0], [0, 2, 0]], sectionId: 11, materialId: 1 }],
    ['框架截面给面', { kind: 'surface', corners: TRI_POINTS, sectionId: 1, materialId: 1 }],
    ['材料不存在', { kind: 'surface', corners: TRI_POINTS, sectionId: 11, materialId: 99 }],
    ['三角面只导荷', { kind: 'surface', corners: TRI_POINTS, sectionId: 11, materialId: 1, surface: { behavior: 'none' } }],
  ]
  for (const [label, member] of failureCases) {
    const rejected = await postJson('/api/struct/members', { action: 'create', member })
    expect(rejected.status === 400 && rejected.json?.ok === false, `HTTP 拒绝${label}`, rejected.text.slice(0, 160))
  }
  expect((await surfaces()).length === beforeFailures, '全部校验失败零写入（面构件数不变）')

  /* ─────────────── 4. 浏览器：功能区 + 绘制 ─────────────── */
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

  await page.goto(`${ACTUAL_BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240000 })
  await page.waitForSelector('canvas', { timeout: 180000 })
  // P160 删除了 `.bio-viewport-hud`；改为等"功能区命令已注册 + 画布有新帧"，
  // 比固定 sleep 更不依赖机器速度。
  await waitUntil(
    async () => (await page.locator('[data-command="struct.model.member"]').count()) === 1,
    '功能区建模命令注册',
    60000,
  )
  await wait(800)
  expect(true, '浏览器：工作台画布 / 功能区加载完成')

  const activateTab = async (tab) => {
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
    if ((await handle.count()) > 0) {
      await handle.click()
      await wait(250)
    }
  }
  const clickCommand = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click()
    await wait(350)
  }
  const canvasBox = async () => {
    const box = await page.locator('.bio-viewport canvas').first().boundingBox()
    if (box === null) throw new Error('画布没有包围盒')
    return box
  }
  const clickViewport = async (xRatio, yRatio) => {
    const box = await canvasBox()
    await page.mouse.click(box.x + box.width * xRatio, box.y + box.height * yRatio)
    await wait(280)
  }
  // P349 起命令拆到「面」页签（旧的 model 页签已不存在）。
  await activateTab('surfaces')
  expect(
    (await page.locator('[data-command="struct.model.surface-triangle"]').count()) === 1,
    '功能区：三角形面命令存在',
  )
  expect(
    (await page.locator('[data-command="struct.model.surface-quad"]').count()) === 1,
    '功能区：四边形面命令存在',
  )
  const surfaceGroup = page
    .locator('.bio-shell-ribbon-group')
    .filter({ has: page.locator('[data-command="struct.model.surface-triangle"]') })
    .first()
  expect((await surfaceGroup.count()) === 1, '功能区：面构件组存在')
  expect(/绘制|面构件/.test((await surfaceGroup.innerText()) ?? ''), '功能区：面构件命令所在组标题正确')
  expect(
    (await page.locator('[data-command="struct.model.member"]').count()) === 1,
    '回归：框架绘制命令仍在',
  )

  // 4.1 属性浮窗常驻：点不足 3 点按 Esc / 关闭浮窗都不写，关闭后也不留在绘制态。
  const cancelBefore = (await surfaces()).length
  await clickCommand('struct.model.surface-triangle')
  const cancelPanel = page.locator('.bio-vdraw-dialog-surface').first()
  await cancelPanel.waitFor({ state: 'visible', timeout: 15000 })
  const cancelText = (await cancelPanel.innerText()).replace(/\s+/g, ' ')
  expect(/面截面|截面/.test(cancelText) && /面行为/.test(cancelText), '面属性浮窗含面截面 / 面行为', cancelText.slice(0, 120))
  expect(/面积/.test(cancelText), '面属性浮窗显示面积', cancelText.slice(0, 120))
  await clickViewport(0.3, 0.62)
  await clickViewport(0.45, 0.62)
  await page.keyboard.press('Escape')
  await wait(500)
  expect((await surfaces()).length === cancelBefore, 'Esc 取消绘制零写入')
  await clickCommand('struct.model.surface-triangle')
  await cancelPanel.waitFor({ state: 'visible', timeout: 15000 })
  await cancelPanel.getByRole('button', { name: /关闭/ }).first().click()
  await wait(500)
  expect((await surfaces()).length === cancelBefore, '关闭属性浮窗零写入')
  await clickViewport(0.3, 0.62)
  await wait(300)
  expect((await surfaces()).length === cancelBefore, '关闭浮窗后点击不再创建')

  // 4.2 三角面：先在属性浮窗选好面截面，3 点自动创建；创建后仍在绘制态。
  await clickCommand('struct.model.surface-triangle')
  const trianglePanel = page.locator('.bio-vdraw-dialog-surface').first()
  await trianglePanel.waitFor({ state: 'visible', timeout: 15000 })
  await trianglePanel.locator('select').nth(0).selectOption('12')
  await clickViewport(0.3, 0.62)
  const hintAfterFirst = (await page.locator('.bio-vhint').first().innerText().catch(() => '')) || ''
  expect(/角点/.test(hintAfterFirst), '绘制提示显示已点角点 / 下一步', hintAfterFirst.slice(0, 80))
  await clickViewport(0.45, 0.62)
  await clickViewport(0.45, 0.48)
  const iframeSurfaces = await waitSurfaceCount(1, '三角面创建后面构件数')
  const triangle = iframeSurfaces[0]
  expect(triangle?.corners?.length === 3, '视口绘制三角面：corners = 3')
  expect(triangle?.points?.length === 2, '视口绘制三角面：锚点 points = 2')
  expect(triangle?.sectionId === 12, '新建面直接采用浮窗的面截面 #12', String(triangle?.sectionId))
  const triangleId = Number(triangle?.id)
  expect(Number.isInteger(triangleId), '三角面拿到构件 id', String(triangleId))
  const propertyTriangle = page.locator('.bio-slot-right').first()
  expect(/面|截面/.test((await propertyTriangle.innerText().catch(() => '')) ?? ''), '完成后自动选中新面构件（属性面板有内容）')
  expect(await trianglePanel.isVisible(), '创建后面属性浮窗仍打开（可连续绘制）')
  expect(
    (await page.locator('[data-command="struct.model.surface-triangle"]').first().getAttribute('aria-pressed')) ===
      'true',
    '创建后仍留在三角面绘制态',
  )
  await page.keyboard.press('Escape')
  await wait(400)

  // 4.3 一条 undo / redo（与 Ctrl+Z 同一份历史）。
  const undoDraw = await postJson('/api/struct/undo', {})
  expect(undoDraw.json?.ok === true, '绘制面构件后一条 undo 可用')
  await waitSurfaceCount(0, 'undo 后三角面消失')
  expect(true, '一条 undo 撤销视口新建面构件')
  const redoDraw = await postJson('/api/struct/redo', {})
  expect(redoDraw.json?.ok === true, 'redo 恢复（同一份历史）')
  await waitSurfaceCount(1, 'redo 后三角面恢复')

  // 4.4 四角面：4 点自动成四边。
  await clickCommand('struct.model.surface-quad')
  await clickViewport(0.62, 0.62)
  await clickViewport(0.75, 0.62)
  await clickViewport(0.75, 0.48)
  await clickViewport(0.62, 0.48)
  const twoSurfaces = await waitSurfaceCount(2, '四角面创建后面构件数')
  const quad = twoSurfaces.find((member) => member.id !== triangleId)
  expect(quad?.corners?.length === 4, '视口绘制四角面：corners = 4')
  const quadId = Number(quad?.id)
  expect(Number.isInteger(quadId), '四角面拿到构件 id', String(quadId))
  await page.keyboard.press('Escape')
  await wait(400)

  /* ─────────────── 5. 属性面板 / 面页签 / 选择删除 / 移动 ─────────────── */
  // 选择入口：左侧模型树「面」组里的面构件行（P272 起结果表 dock 不再有构件表）。
  const expandTreeGroup = async (key) => {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    // P336 起组头用 +/− 符号；aria-expanded 是稳定的展开态判据。
    if ((await header.getAttribute('aria-expanded')) === 'false') {
      await header.click({ force: true })
      await wait(350)
    }
    return true
  }
  await expandTreeGroup('slabs')
  const quadRow = page.locator(`[data-item-kind="member"][data-item-id="${String(quadId)}"]`).first()
  await quadRow.scrollIntoViewIfNeeded()
  await quadRow.click()
  await wait(700)
  const propertyText = ((await page.locator('.bio-slot-right').first().innerText()) ?? '').replace(/\s+/g, ' ')
  expect(/截面/.test(propertyText), '属性面板显示面截面行', propertyText.slice(0, 160))
  expect(/面积：\d+\.\d{3} m²/.test(propertyText), '属性面板显示面积', propertyText.slice(0, 160))
  expect(/法向：\(/.test(propertyText), '属性面板显示法向', propertyText.slice(0, 160))
  expect(/个角点/.test(propertyText), '属性面板显示角点个数', propertyText.slice(0, 160))
  // P338：几何 / 物理 / 荷载三块同时可见；材料 / 厚度 / 面行为就在同一面板里，
  // 不再点「物理」标签页。
  expect(
    (await page.locator('.bio-properties-tab').count()) === 0,
    '属性面板不再有分类标签页',
  )
  expect(
    (await page.locator('.bio-properties section[data-block]').count()) === 3,
    '属性面板同时显示几何 / 物理 / 荷载三块',
  )
  expect(/材料/.test(propertyText), '属性面板显示材料行（物理块，与几何同时可见）', propertyText.slice(0, 160))
  expect(/厚度/.test(propertyText), '属性面板显示面厚度（物理块，与几何同时可见）', propertyText.slice(0, 160))
  expect(/面行为/.test(propertyText), '属性面板显示面行为（物理块，与几何同时可见）', propertyText.slice(0, 160))

  // 5.1 面页签改面截面 / 材料（面构件可用）。
  await activateTab('surfaces')
  await clickCommand('struct.assign.surface-section')
  await page.locator('.assign-section-select').first().waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('.assign-section-select').first().selectOption('12')
  await page.locator('.assign-confirm').first().click()
  await wait(900)
  expect((await waitMember(quadId))?.sectionId === 12, '面页签可改面截面（#12）')
  await clickCommand('struct.assign.surface-material')
  await page.locator('.assign-material-select').first().waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('.assign-material-select').first().selectOption('2')
  await page.locator('.assign-confirm').first().click()
  await wait(900)
  expect((await waitMember(quadId))?.materialId === 2, '面页签可改材料（#2）')

  // 5.2 移动：面构件随角点整体平移。
  const beforeMove = await waitMember(quadId)
  const move = await postJson('/api/struct/members', {
    action: 'translate',
    ids: [quadId],
    delta: [1, 0, 0],
  })
  expect(move.json?.ok === true, 'HTTP translate 面构件成功', move.text.slice(0, 160))
  const moved = await waitMember(
    quadId,
    (member) => member?.corners?.[0]?.[0] === beforeMove.corners[0][0] + 1,
  )
  expect(moved?.corners?.[3]?.[0] === beforeMove.corners[3][0] + 1, '面构件角点随节点 / 角点一起移动')

  // 5.3 选择 + Delete 删除（无引用，不弹级联确认）。
  await activateTab('surfaces')
  await quadRow.click()
  await wait(400)
  const countBeforeDelete = (await surfaces()).length
  await page.keyboard.press('Delete')
  await waitUntil(async () => (await surfaces()).length === countBeforeDelete - 1, 'Delete 删除面构件', 20000)
  expect(true, '表格选中面构件后 Delete 删除成功')
  const undoDelete = await postJson('/api/struct/undo', {})
  expect(undoDelete.json?.ok === true, '删除面构件后一条 undo 可用')
  await waitSurfaceCount(countBeforeDelete, 'undo 后四角面恢复')

  /* ─────────────── 6. AI 工具：建面 / 改面 / 读面 / 删面 ─────────────── */
  const aiAdd = await callTool('struct.add_surface_member', {
    points: [
      [20, 0, 0],
      [24, 0, 0],
      [24, 3, 0],
    ],
    surfaceSectionId: 11,
    materialId: 1,
    name: 'AI三角面',
  })
  expect(aiAdd?.ok === true, 'AI struct.add_surface_member 成功', JSON.stringify(aiAdd?.error ?? '').slice(0, 160))
  const aiId = Number(aiAdd?.result?.id)
  expect(Number.isInteger(aiId) && aiId > 0, 'AI 建面返回 id', String(aiId))
  expect(aiAdd?.result?.cornerCount === 3 && aiAdd?.result?.triangle === true, 'AI 建面识别为三角面')
  expect(aiAdd?.result?.canUndo === true, 'AI 建面后一条 undo 可用')
  expect((await surfaces()).length === 3, 'AI 建面写入 1 个面构件')

  const aiUpdate = await callTool('struct.update_surface_member', {
    id: aiId,
    points: [
      [20, 0, 0],
      [25, 0, 0],
      [25, 4, 0],
      [20, 4, 0],
    ],
    surfaceSectionId: 12,
    materialId: 2,
    name: 'AI四角面',
    surface: { behavior: 'plate' },
  })
  expect(aiUpdate?.ok === true, 'AI struct.update_surface_member 成功', JSON.stringify(aiUpdate?.error ?? '').slice(0, 160))
  expect(aiUpdate?.result?.cornerCount === 4 && aiUpdate?.result?.triangle === false, 'AI 改面为四角面')
  const aiMember = await waitMember(
    aiId,
    (member) => member?.corners?.length === 4 && member?.surface?.behavior === 'plate',
  )
  expect(aiMember?.name === 'AI四角面' && aiMember?.sectionId === 12 && aiMember?.materialId === 2, 'AI 改面写入名称 / 截面 / 材料')

  const aiGet = await callTool('struct.get_member', { id: aiId })
  expect(aiGet?.ok === true, 'AI struct.get_member 成功')
  const aiGetMember = aiGet?.result?.member ?? {}
  expect(Array.isArray(aiGetMember.corners) && aiGetMember.corners.length === 4, 'get_member 返回面构件 corners')
  expect(aiGetMember?.surface?.behavior === 'plate', 'get_member 返回面构件 surface 行为')

  const aiDocument = await callTool('struct.get_document', { limit: 50 })
  expect(aiDocument?.ok === true, 'AI struct.get_document 成功')
  const aiSummaryMember = (aiDocument?.result?.members?.items ?? []).find((item) => item?.id === aiId)
  expect(Array.isArray(aiSummaryMember?.corners) && aiSummaryMember.corners.length === 4, 'get_document 返回面构件 corners')
  expect(aiSummaryMember?.surfaceBehavior === 'plate', 'get_document 返回面构件 surfaceBehavior')

  const aiDelete = await callTool('struct.delete_members', { ids: [aiId] })
  expect(aiDelete?.ok === true, 'AI struct.delete_members 删除面构件成功')
  await waitSurfaceCount(2, 'AI 删面后面构件数')
  expect(!(await surfaces()).some((member) => member.id === aiId), 'AI 删除的面构件已不在文档')
  const aiUndoDelete = await postJson('/api/struct/undo', {})
  expect(aiUndoDelete.json?.ok === true, 'AI 删面后 undo 一步恢复')
  await waitSurfaceCount(3, 'undo 后 AI 面构件恢复')

  const aiFailBefore = (await surfaces()).length
  const aiFail = await callTool('struct.add_surface_member', {
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 0],
    ],
    surfaceSectionId: 11,
    materialId: 1,
  })
  expect(aiFail?.ok === false && /角点|重合/.test(String(aiFail?.error?.message ?? '')), 'AI 建面失败给可操作原因', String(aiFail?.error?.message ?? '').slice(0, 160))
  expect((await surfaces()).length === aiFailBefore, 'AI 建面失败零写入')

  // 4.0 回归：真实浏览器画一根框架（两点 + 参数对话框 + 一条 undo）。
  // 放在面构件用例之后：新建几何会触发视口自动 fit，先画面再画框架不会
  // 让"相机缩放变化"被误读成面绘制的问题。
  const surfacesBeforeFrame = (await surfaces()).length
  // P349 起框架绘制在「框架」页签。
  await activateTab('frames')
  await clickCommand('struct.model.member')
  const memberPanel = page.locator('.bio-vdraw-dialog:visible').first()
  await memberPanel.waitFor({ state: 'visible', timeout: 15000 })
  expect(/新建框架|截面/.test((await memberPanel.innerText()) ?? ''), '回归：框架属性浮窗打开')
  await clickViewport(0.12, 0.75)
  await clickViewport(0.22, 0.75)
  await waitUntil(async () => (await frames()).length === 1, '框架绘制后构件数 = 1', 20000)
  const drawnFrame = (await frames())[0]
  expect(drawnFrame?.points?.length === 2, '回归：框架两点绘制写入 2 个端点')
  expect((await surfaces()).length === surfacesBeforeFrame, '回归：框架绘制不产生面构件')
  await page.keyboard.press('Escape')
  await wait(300)
  const undoFrame = await postJson('/api/struct/undo', {})
  expect(undoFrame.json?.ok === true, '回归：框架绘制一条 undo 可用')
  await waitUntil(async () => (await frames()).length === 0, 'undo 后框架消失', 20000)
  expect(true, '回归：一条 undo 撤销框架绘制')

  /* ─────────────── 6.1 连续绘制：属性浮窗常驻、Esc 退出 ─────────────── */
  // 框架：同一次命令连续画两根；每根自动创建，浮窗不关闭。
  await activateTab('frames')
  await clickCommand('struct.model.member')
  const continuousFramePanel = page.locator('.bio-vdraw-dialog:visible').first()
  await continuousFramePanel.waitFor({ state: 'visible', timeout: 15000 })
  await clickViewport(0.32, 0.8)
  await clickViewport(0.42, 0.8)
  await waitUntil(async () => (await frames()).length === 1, '连续绘制框架 1', 20000)
  expect(await continuousFramePanel.isVisible(), '框架连续绘制：第 1 根后浮窗仍在')
  await clickViewport(0.32, 0.7)
  await clickViewport(0.42, 0.7)
  await waitUntil(async () => (await frames()).length === 2, '连续绘制框架 2', 20000)
  expect(await continuousFramePanel.isVisible(), '框架连续绘制：第 2 根后浮窗仍在')
  expect(
    (await page.locator('[data-command="struct.model.member"]').first().getAttribute('aria-pressed')) ===
      'true',
    '框架连续绘制：仍处于绘制态',
  )
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await page.locator('.bio-vdraw-dialog:visible').count()) === 0, 'Esc 关闭框架属性浮窗')
  await postJson('/api/struct/undo', {})
  await postJson('/api/struct/undo', {})
  await waitUntil(async () => (await frames()).length === 0, '清理连续绘制的框架', 20000)

  // 面：同一次命令连续画两块三角面；截面 / 行为在浮窗中选定后保持不变。
  await activateTab('surfaces')
  const beforeContinuous = await surfaces()
  const beforeContinuousIds = new Set(beforeContinuous.map((member) => Number(member.id)))
  await clickCommand('struct.model.surface-triangle')
  const continuousSurfacePanel = page.locator('.bio-vdraw-dialog-surface').first()
  await continuousSurfacePanel.waitFor({ state: 'visible', timeout: 15000 })
  await continuousSurfacePanel.locator('select').nth(0).selectOption('12')
  await continuousSurfacePanel.locator('select').nth(1).selectOption('plate')
  await clickViewport(0.52, 0.8)
  await clickViewport(0.62, 0.8)
  await clickViewport(0.62, 0.7)
  await waitSurfaceCount(beforeContinuous.length + 1, '连续绘制面 1')
  expect(await continuousSurfacePanel.isVisible(), '面连续绘制：第 1 块后浮窗仍在')
  await clickViewport(0.72, 0.8)
  await clickViewport(0.82, 0.8)
  await clickViewport(0.82, 0.7)
  await waitSurfaceCount(beforeContinuous.length + 2, '连续绘制面 2')
  expect(await continuousSurfacePanel.isVisible(), '面连续绘制：第 2 块后浮窗仍在')
  expect(
    (await page.locator('[data-command="struct.model.surface-triangle"]').first().getAttribute('aria-pressed')) ===
      'true',
    '面连续绘制：仍处于绘制态',
  )
  const addedContinuous = (await surfaces()).filter(
    (member) => !beforeContinuousIds.has(Number(member.id)),
  )
  expect(addedContinuous.length === 2, '连续绘制新增 2 块面', String(addedContinuous.length))
  expect(
    addedContinuous.every(
      (member) =>
        member?.sectionId === 12 &&
        member?.surface?.behavior === 'plate',
    ),
    '两块连续面都套用浮窗中的截面 / 行为',
    JSON.stringify(
      addedContinuous.map((member) => [member.sectionId, member.surface?.behavior]),
    ),
  )
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await page.locator('.bio-vdraw-dialog-surface').count()) === 0, 'Esc 关闭面属性浮窗')
  await postJson('/api/struct/undo', {})
  await postJson('/api/struct/undo', {})
  await waitSurfaceCount(beforeContinuous.length, '清理连续绘制的面')

  /* ─────────────── 7. 0 pageerror / 截图 / 结论 ─────────────── */
  await page.screenshot({ path: '/tmp/p282-01-surface-workbench.png' })
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | ').slice(0, 300))
  expect(consoleErrors.length === 0, '0 非预期 console error', consoleErrors.join(' | ').slice(0, 300))

  const failures = checks.filter((check) => check.pass !== true)
  exitCode = failures.length === 0 ? 0 : 1
  note('')
  note(`结果：${checks.length - failures.length}/${checks.length} 通过${failures.length === 0 ? '' : `，失败 ${failures.length}`}`)
  for (const failure of failures) note(`FAILED ${failure.label}${failure.detail === '' ? '' : `：${failure.detail}`}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
} catch (error) {
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // ignore
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // ignore
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
}
process.exit(exitCode)
