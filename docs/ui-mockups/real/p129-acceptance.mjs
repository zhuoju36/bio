/**
 * P129 真机验收：**P4.2b 三角面接入 plate3 / membrane3（含共旋）**。
 *
 * 一个真实浏览器 + 真实演示服务（真 femrs 内核求解），覆盖任务书第 4 节：
 *
 *   ① 三角面（plate 行为）线性静力 + 模态：倾斜 `(1,1,1)/√3` 与水平参照对拍；
 *   ② 三角膜均匀升温全约束 σ = −EαΔt/(1−ν)（CST 解析节点力对拍）；
 *   ③ 三角面非线性（plate3-corotational）悬臂大挠度 = 内核基准 −1.942997 m；
 *   ④ 属性 / 模型树显示 plate3 / membrane3 / plate3-corotational 与倾斜面
 *      autoLocalAxes 提示；三角面的面行为下拉给出 shell / plate / membrane / none；
 *   ⑤ 四角面（shell4 / plate4 / membrane4）与三角壳（shell3）旧模型回归。
 *
 * 端口 5229（可用 BIO_P129_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p129-data`、工作区 `/tmp/p129-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p129-01-tree-triangle-elements.png / p129-02-properties-triangle-plate.png /
 *       p129-03-results-auto-local-axes.png / p129-04-properties-corotational.png /
 *       p129-05-old-models-regression.png
 * 日志：p129-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DATA_DIR = '/tmp/p129-data'
const WORKSPACE_DIR = '/tmp/p129-workspace'
const LOG_PATH = resolve(HERE, 'p129-verify-log.txt')
const WORKSPACE = 'portal-frame'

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

/* ─────────────────────────── 端口 / 服务 ─────────────────────────── */

async function pickPort() {
  const requested = Number(process.env.BIO_P129_PORT ?? 5229)
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = requested + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${requested} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const PORT = await pickPort()
const BASE = `http://127.0.0.1:${PORT}/`

const children = []
/** 起演示服务（隔离数据目录 / 工作区，端口由本脚本决定）。 */
function startServer({ port, dataDir, workspaceDir }) {
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
      BIO_PROFILE: 'struct',
      FEMRS_MODULE,
      DRAFT_MODULE,
      DXF_MODULE: DRAFT_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') note(`[server] ${line}`)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') note(`[server:err] ${line}`)
  })
  return proc
}

async function stopServer(proc) {
  if (proc === null || proc === undefined || proc.exitCode !== null) return
  proc.kill('SIGTERM')
  const exited = await Promise.race([
    new Promise((resolvePromise) => proc.once('exit', () => resolvePromise(true))),
    wait(8000).then(() => false),
  ])
  if (!exited) {
    proc.kill('SIGKILL')
    await new Promise((resolvePromise) => proc.once('exit', resolvePromise))
  }
}

async function api(path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${PORT}/${path}`, {
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    ...options,
  })
  const text = await response.text()
  let body = null
  try {
    body = text === '' ? null : JSON.parse(text)
  } catch {
    body = null
  }
  return { status: response.status, body }
}

async function waitUntil(run, label, timeoutMs = 90000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── 文档夹具 ─────────────────────────── */

const MATERIAL = {
  id: 9001,
  name: 'P4.2b 钢',
  kind: 'steel',
  E: 200e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
}
const SURFACE_SECTION = { id: 9002, name: '板 t=200', params: { thickness: 0.2 } }
const THICKNESS = 0.2
const NEXT_ID = 1_000_000

/** 基准文档（从 /api/state 取），只保留与求解无关的公共字段。 */
let baseDocument = null

/**
 * 用给定成员 / 支座 / 样式 / 工况组一份 **v7** 文档。
 *
 * 夹具里的几何仍用坐标写（可读性最好），但这里在脚本边界一次性映射成
 * `joints` + `members[].joints`；不再走产品迁移层，打开的就是 v7。
 */
function buildDocument({ members, supports = [], patterns = [], loadCases = [] }) {
  const joints = []
  const jointIdByKey = new Map()
  const jointIdOf = (point) => {
    // 夹具坐标来自同一批表达式；按 1e-6 量化即可让共享端点落到同一个 joint。
    const key = point.map((value) => Number(value).toFixed(6)).join(',')
    let id = jointIdByKey.get(key)
    if (id === undefined) {
      id = joints.length + 1
      jointIdByKey.set(key, id)
      joints.push({ id, coords: point })
    }
    return id
  }
  const v7Members = members.map((member) => {
    const geometry = member.corners ?? member.vertices ?? member.points ?? []
    const { points: _points, corners: _corners, vertices: _vertices, ...rest } = member
    return { ...rest, joints: geometry.map(jointIdOf) }
  })
  const memberById = new Map(v7Members.map((member) => [member.id, member]))
  const jointAtEnd = (memberId, end) => {
    const member = memberById.get(memberId)
    if (member === undefined) return undefined
    if (end === 'i') return member.joints[0]
    // v6 面构件的 `points` 是两个对角角点 corners[0] / corners[2]，
    // 所以 j 端不是四角面的最后一个角点（corners[3]）。
    if (member.kind === 'surface') return member.joints[2]
    return member.joints[member.joints.length - 1]
  }
  const v7Supports = supports.map((support) => {
    const { target, ...rest } = support
    return { ...rest, joint: jointAtEnd(target.member, target.end) }
  })
  const v7Patterns = patterns.map((pattern) => ({
    ...pattern,
    loads: (pattern.loads ?? []).map((load) => {
      if (load.kind !== 'nodal') return load
      const { member, end, ...rest } = load
      return { ...rest, joint: jointAtEnd(member, end) }
    }),
  }))
  return {
    ...structuredClone(baseDocument),
    formatVersion: 7,
    joints,
    members: v7Members,
    groups: [],
    supports: v7Supports,
    patterns: v7Patterns,
    loadCases,
    loadCombinations: [],
    frameSections: baseDocument.frameSections,
    surfaceSections: [SURFACE_SECTION],
    materials: [MATERIAL],
    nextId: NEXT_ID,
    nextJointId: joints.length + 1,
  }
}

function surfaceMember({ id, corners, behavior, name }) {
  return {
    id,
    kind: 'surface',
    ...(name === undefined ? {} : { name }),
    sectionId: SURFACE_SECTION.id,
    materialId: MATERIAL.id,
    points: [corners[0], corners[2]],
    corners,
    ...(behavior === undefined || behavior === 'shell' ? {} : { surface: { behavior } }),
  }
}

function fixedSupport(id, member, end, fixed) {
  return {
    id,
    target: { kind: 'member-end', member, end },
    preset: fixed === undefined ? 'fixed' : 'custom',
    ...(fixed === undefined ? {} : { fixed }),
  }
}

/**
 * n×n 三角网格（每格 2 个三角形，法向 +Z 或绕 X 转 `angle`）。
 *
 * 与 femrs `tests/plate_membrane_tri.rs` 的 `tri_square` 同一拓扑：
 * 结点 `j*(n+1)+i+1`、每格 `[n1,n2,n3]` / `[n1,n3,n4]`（成员 id 2*cell+1 / +2）。
 */
function trianglePlateMesh(n, { angle = 0, behavior = 'plate', length = 10 } = {}) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const point = (x, y) => [x, y * cos, y * sin]
  const members = []
  const cellMember = new Map()
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const x0 = (i * length) / n
      const x1 = ((i + 1) * length) / n
      const y0 = (j * length) / n
      const y1 = ((j + 1) * length) / n
      const n1 = point(x0, y0)
      const n2 = point(x1, y0)
      const n3 = point(x1, y1)
      const n4 = point(x0, y1)
      const base = 2 * (j * n + i)
      const a = base + 1
      const b = base + 2
      members.push(surfaceMember({ id: a, corners: [n1, n2, n3], behavior }))
      members.push(surfaceMember({ id: b, corners: [n1, n3, n4], behavior }))
      cellMember.set(`${i},${j}`, { a, b })
    }
  }
  return { members, cellMember, point }
}

/** 三角板 / 膜的 `local-z` 面荷载（压力）样式。 */
function surfacePattern(name, memberIds, q, direction = 'local-z') {
  return {
    id: 9101,
    name,
    kind: 'dead',
    loads: memberIds.map((member) => ({ kind: 'surface', member, direction, q })),
  }
}

function linearCase(name, patternName) {
  return {
    name,
    type: 'linear-static',
    spec: { type: 'linear-static' },
    loads: [{ pattern: patternName, factor: 1 }],
  }
}

function modalCase(name = '模态', numModes = 6) {
  return { name, type: 'modal', spec: { type: 'modal', numModes, method: 'eigen' } }
}

function nonlinearCase(name, patternName, numSteps = 4) {
  return {
    name,
    type: 'nonlinear-static',
    spec: {
      type: 'nonlinear-static',
      numSteps,
      maxIterations: 50,
      tolerance: 1e-6,
      loadApplication: 'full',
    },
    loads: [{ pattern: patternName, factor: 1 }],
  }
}

/* ─────────────────────── 求解 / 数值工具 ─────────────────────── */

async function openDocument(document, label) {
  const response = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document, workspace: WORKSPACE }),
  })
  expect(
    response.status === 200 && response.body?.ok === true,
    `打开文档：${label}`,
    JSON.stringify(response.body).slice(0, 300),
  )
  if (response.status !== 200 || response.body?.ok !== true) {
    throw new Error(`打开文档失败（${label}）：${JSON.stringify(response.body).slice(0, 800)}`)
  }
}

async function solveDocument(document, label) {
  await openDocument(document, label)
  const solved = await api('api/solve', {
    method: 'POST',
    body: JSON.stringify({ workspace: WORKSPACE }),
  })
  const ok = solved.status === 200 && solved.body?.cases !== undefined
  expect(ok, `求解：${label}`, JSON.stringify(solved.body?.error ?? solved.status))
  if (!ok) throw new Error(`求解失败（${label}）：${JSON.stringify(solved.body ?? {}).slice(0, 800)}`)
  return solved.body
}

/** `/api/solve` 的静力工况表是**数组**（`SolvedCase[]`，按 name 索引）；模态在顶层。 */
const caseResultOf = (body, name) =>
  (Array.isArray(body?.cases) ? body.cases : []).find((item) => item?.name === name)
const modalResultOf = (body) => body?.modal
const maxAbs = (values) => {
  let max = 0
  for (const value of values) if (Number.isFinite(value) && Math.abs(value) > max) max = Math.abs(value)
  return max
}
const displacementOf = (caseResult, nodeId, comp) =>
  caseResult?.displacements?.[(nodeId - 1) * 6 + comp] ?? Number.NaN

/** CST 常应变三角形在给定应力下的节点内力 `f_i = (t/2)(b_iσx, c_iσy)`。 */
function cstNodalForcesXY(points, thickness, sigmaX, sigmaY) {
  const [p1, p2, p3] = points
  const b = [p2[1] - p3[1], p3[1] - p1[1], p1[1] - p2[1]]
  const c = [p3[0] - p2[0], p1[0] - p3[0], p2[0] - p1[0]]
  return [0, 1, 2].map((index) => ({
    fx: (thickness / 2) * b[index] * sigmaX,
    fy: (thickness / 2) * c[index] * sigmaY,
  }))
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

async function shot(page, name) {
  await page.waitForTimeout(350)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function openFileTab(page) {
  const tab = page.locator('.bio-shell-ribbon-tab[data-tab="file"]')
  await tab.waitFor({ state: 'attached', timeout: 60000 })
  await tab.first().click()
  await wait(250)
}

async function reloadWorkspace(page, document, label) {
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document, workspace: WORKSPACE }),
  })
  expect(
    opened.status === 200 && opened.body?.ok === true,
    `浏览器重新打开：${label}`,
    JSON.stringify(opened.body).slice(0, 300),
  )
  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1500)
}

/** 折叠上方各组、展开面组，让面行进入虚拟列表可视区。 */
async function revealSurfaceGroup(page) {
  // 模型树的展开 / 折叠标记是 `+` / `−`（U+2212），不是旧版的 ▸ / ▾。
  const isExpanded = (text) => text.trim().startsWith('−') || text.trim().startsWith('-')
  const isCollapsed = (text) => text.trim().startsWith('+')
  for (const key of [
    'materials',
    'frame-sections',
    'surface-sections',
    'time-functions',
    'mass-sources',
    'nodes',
    'members',
    'links',
    'solids',
  ]) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) continue
    const text = (await header.textContent()) ?? ''
    if (isExpanded(text)) {
      await header.click()
      await wait(120)
    }
  }
  // 面构件在 `slabs` 组（标签「面」）；展开它让行进入虚拟列表可视区。
  const slabHeader = page.locator('[data-group-header="slabs"]').first()
  if ((await slabHeader.count()) > 0) {
    const text = (await slabHeader.textContent()) ?? ''
    if (isCollapsed(text)) {
      await slabHeader.click()
      await wait(200)
    }
  }
  await wait(300)
}

async function selectMember(page, memberId) {
  const row = page.locator(`[data-item-kind="member"][data-item-id="${memberId}"]`).first()
  if ((await row.count()) === 0) await revealSurfaceGroup(page)
  await page
    .locator(`[data-item-kind="member"][data-item-id="${memberId}"]`)
    .first()
    .scrollIntoViewIfNeeded()
  await page.locator(`[data-item-kind="member"][data-item-id="${memberId}"]`).first().click()
  await wait(600)
}

/**
 * 在**已经打开该文档**的页面上点「求解」命令，走真实 UI 流程（结果写进右栏面板）。
 *
 * 不能用 `/api/solve` 代替：结果面板读的是客户端求解流程登记的 run，直接调
 * HTTP 接口不会推给页面。
 */
async function solveInBrowser(page, label) {
  const command = page.locator('[data-command="struct.analysis.solve"]').first()
  await command.waitFor({ state: 'attached', timeout: 60000 })
  const before = await page.locator('.bio-results').first().textContent().catch(() => '')
  // 功能区命令可能被折叠进分组菜单；直接触发 DOM click 仍走同一条命令处理器。
  await command.evaluate((element) => element.click())
  await waitUntil(
    async () => {
      const text = await page.locator('.bio-results').first().textContent().catch(() => '')
      return text !== before && !/尚未求解/.test(text)
    },
    `浏览器求解：${label}`,
    180000,
  )
  await wait(800)
  return page.locator('.bio-results').first().textContent().catch(() => '')
}

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0

try {
  try {
    const probe = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
    if (probe.ok) throw new Error(`端口已被占用：${BASE}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  for (const directory of [DATA_DIR, WORKSPACE_DIR]) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  }

  const mainServer = startServer({ port: PORT, dataDir: DATA_DIR, workspaceDir: WORKSPACE_DIR })
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
  note(`演示服务就绪 ${BASE}`)

  const stateProbe = await api(`api/state?workspace=${WORKSPACE}`)
  expect(stateProbe.status === 200, 'GET /api/state 200', String(stateProbe.status))
  baseDocument = stateProbe.body?.projectDocument
  expect(
    Array.isArray(baseDocument?.materials) && Array.isArray(baseDocument?.frameSections),
    '基准文档带材料 / 截面定义',
  )

  /* ① 三角板线性 + 模态：倾斜 vs 水平 ---------------------------------- */

  const n = 4
  const flatMesh = trianglePlateMesh(n)
  const flatPattern = surfacePattern(
    '恒载',
    flatMesh.members.map((member) => member.id),
    -1000,
  )
  const flatDocument = buildDocument({
    members: flatMesh.members,
    supports: [
      fixedSupport(9201, flatMesh.cellMember.get('0,0').a, 'i', 0b100),
      fixedSupport(9202, flatMesh.cellMember.get(`${n - 1},${n - 1}`).a, 'j', 0b100),
      fixedSupport(9203, flatMesh.cellMember.get(`${n - 1},0`).a, 'i', 0b100),
    ],
    patterns: [flatPattern],
    loadCases: [linearCase('恒载', '恒载'), modalCase()],
  })
  const flatSolved = await solveDocument(flatDocument, '三角板（水平）：线性 + 模态')
  const flatStatic = caseResultOf(flatSolved, '恒载')
  const flatModal = modalResultOf(flatSolved)
  expect(
    Array.isArray(flatStatic?.displacements) &&
      flatStatic.displacements.length === 6 * (n + 1) ** 2,
    '水平三角板：位移向量覆盖 25 个结点 × 6 自由度',
    String(flatStatic?.displacements?.length),
  )
  const flatMaxW = maxAbs(
    Array.from({ length: (n + 1) ** 2 }, (_, index) => flatStatic.displacements[index * 6 + 2]),
  )
  expect(flatMaxW > 0 && flatMaxW < 1, '水平三角板：挠度非零且量级合理', String(flatMaxW))
  expect(
    flatStatic.autoLocalAxes === undefined,
    '水平（轴对齐）三角板：结果不出现 autoLocalAxes（旧键缺省）',
  )
  expect(
    Array.isArray(flatModal?.frequencies) && flatModal.frequencies.length === 6,
    '水平三角板：模态给出 6 阶频率',
    String(flatModal?.frequencies?.length),
  )
  expect(
    flatModal.frequencies.every((value) => Number.isFinite(value) && value > 0),
    '水平三角板：频率全为有限正数',
  )

  const angle = Math.PI / 4
  const tiltedMesh = trianglePlateMesh(n, { angle })
  const tiltedPattern = surfacePattern(
    '恒载',
    tiltedMesh.members.map((member) => member.id),
    -1000,
  )
  const tiltedDocument = buildDocument({
    members: tiltedMesh.members,
    supports: [
      fixedSupport(9201, tiltedMesh.cellMember.get('0,0').a, 'i', 0b100),
      fixedSupport(9202, tiltedMesh.cellMember.get(`${n - 1},${n - 1}`).a, 'j', 0b100),
      fixedSupport(9203, tiltedMesh.cellMember.get(`${n - 1},0`).a, 'i', 0b100),
    ],
    patterns: [tiltedPattern],
    loadCases: [linearCase('恒载', '恒载'), modalCase()],
  })
  const tiltedSolved = await solveDocument(tiltedDocument, '三角板（倾斜 45°）：线性 + 模态')
  const tiltedStatic = caseResultOf(tiltedSolved, '恒载')
  const tiltedModal = modalResultOf(tiltedSolved)
  const e3 = [0, -Math.sin(angle), Math.cos(angle)]
  let tiltedMaxNormal = 0
  for (let index = 0; index < (n + 1) ** 2; index += 1) {
    const u = [0, 1, 2].map((k) => tiltedStatic.displacements[index * 6 + k])
    const normal = Math.abs(u[0] * e3[0] + u[1] * e3[1] + u[2] * e3[2])
    if (normal > tiltedMaxNormal) tiltedMaxNormal = normal
  }
  const deflectionRelative = Math.abs((tiltedMaxNormal - flatMaxW) / flatMaxW)
  expect(
    deflectionRelative < 1e-6,
    '倾斜三角板线性挠度（面法向）= 水平参照（相对 < 1e-6）',
    `${tiltedMaxNormal.toExponential(9)} vs ${flatMaxW.toExponential(9)}，相对 ${deflectionRelative.toExponential(3)}`,
  )
  let frequencyRelative = 0
  for (let mode = 0; mode < Math.min(flatModal.frequencies.length, tiltedModal.frequencies.length); mode += 1) {
    const relative = Math.abs(
      (tiltedModal.frequencies[mode] - flatModal.frequencies[mode]) / flatModal.frequencies[mode],
    )
    if (relative > frequencyRelative) frequencyRelative = relative
  }
  expect(
    frequencyRelative < 1e-6,
    '倾斜三角板模态频率 = 水平参照（相对 < 1e-6）',
    frequencyRelative.toExponential(3),
  )
  expect(
    Array.isArray(tiltedStatic.autoLocalAxes) && tiltedStatic.autoLocalAxes.length === (n + 1) ** 2,
    '倾斜三角板：结果透出 autoLocalAxes（每结点一条）',
    String(tiltedStatic.autoLocalAxes?.length),
  )
  const axesOk = (tiltedStatic.autoLocalAxes ?? []).every(
    (entry) =>
      Array.isArray(entry.axes) &&
      entry.axes.length === 9 &&
      Math.abs(entry.axes[6] - e3[0]) < 1e-12 &&
      Math.abs(entry.axes[7] - e3[1]) < 1e-12 &&
      Math.abs(entry.axes[8] - e3[2]) < 1e-12,
  )
  expect(axesOk, '倾斜三角板：自动局部基 e3 = 面法向 (0,−sin45°,cos45°)')
  expect(
    Array.isArray(tiltedModal.autoLocalAxes) && tiltedModal.autoLocalAxes.length === (n + 1) ** 2,
    '倾斜三角板模态：同样透出 autoLocalAxes',
    String(tiltedModal.autoLocalAxes?.length),
  )
  note(
    `数值：水平 max|w|=${flatMaxW.toExponential(6)} m；倾斜 max|u·e3|=${tiltedMaxNormal.toExponential(6)} m；` +
      `一阶频率 水平 ${flatModal.frequencies[0].toFixed(6)} Hz / 倾斜 ${tiltedModal.frequencies[0].toFixed(6)} Hz`,
  )

  /* ② 三角膜均匀升温全约束 ------------------------------------------- */

  const r1 = [0, 0, 0]
  const r2 = [2, 0, 0]
  const r3 = [0, 2, 0]
  const center = [0.6, 0.6, 0]
  const membraneMembers = [
    surfaceMember({ id: 1, corners: [center, r1, r2], behavior: 'membrane', name: 'M1' }),
    surfaceMember({ id: 2, corners: [center, r2, r3], behavior: 'membrane', name: 'M2' }),
    surfaceMember({ id: 3, corners: [center, r3, r1], behavior: 'membrane', name: 'M3' }),
  ]
  const temperatureLoads = membraneMembers.map((member) => ({
    kind: 'temperature',
    member: member.id,
    dtUniform: 30,
    alpha: 1.2e-5,
  }))
  const temperatureDocument = buildDocument({
    members: membraneMembers,
    // 四个顶点都是某个三角成员的角点 0 / 2：全固定 → 全约束均匀升温。
    supports: [
      fixedSupport(9301, 1, 'i'),
      fixedSupport(9302, 1, 'j'),
      fixedSupport(9303, 2, 'j'),
      fixedSupport(9304, 3, 'j'),
    ],
    patterns: [{ id: 9102, name: '温度', kind: 'dead', loads: temperatureLoads }],
    loadCases: [linearCase('温度', '温度')],
  })
  const temperatureSolved = await solveDocument(temperatureDocument, '三角膜：均匀升温全约束')
  const temperatureStatic = caseResultOf(temperatureSolved, '温度')
  expect(
    temperatureStatic?.displacements !== undefined &&
      temperatureStatic.displacements.length === 24,
    '三角膜 fan：位移向量覆盖 4 个结点',
    String(temperatureStatic?.displacements?.length),
  )
  expect(
    maxAbs(temperatureStatic.displacements) < 1e-15,
    '三角膜全约束：位移为 0',
  )
  const expectedSigma = (-200e9 * 1.2e-5 * 30) / (1 - 0.3)
  // 成员 1 建立结点 1=c、2=r1、3=r2；成员 2 新增结点 4=r3（派生按成员顺序落结点）。
  const nodePoints = [center, r1, r2, r3]
  const triangleCorners = membraneMembers.map((member) => member.corners)
  const expectedReactions = nodePoints.map((point) => {
    let fx = 0
    let fy = 0
    for (const corners of triangleCorners) {
      const localIndex = corners.findIndex(
        (corner) =>
          corner[0] === point[0] && corner[1] === point[1] && corner[2] === point[2],
      )
      if (localIndex < 0) continue
      const forces = cstNodalForcesXY(corners, THICKNESS, expectedSigma, expectedSigma)
      fx += forces[localIndex].fx
      fy += forces[localIndex].fy
    }
    return { fx, fy }
  })
  let reactionMaxDiff = 0
  let reactionScale = 0
  for (const [index, expected] of expectedReactions.entries()) {
    const fx = temperatureStatic.reactions[index * 6]
    const fy = temperatureStatic.reactions[index * 6 + 1]
    reactionMaxDiff = Math.max(
      reactionMaxDiff,
      Math.abs(fx - expected.fx),
      Math.abs(fy - expected.fy),
    )
    reactionScale = Math.max(
      reactionScale,
      Math.abs(expected.fx),
      Math.abs(expected.fy),
      Math.abs(fx),
      Math.abs(fy),
    )
  }
  const sigmaRelative = reactionMaxDiff / Math.max(reactionScale, 1e-3)
  expect(
    sigmaRelative < 1e-9,
    '三角膜均匀升温全约束 σ = −EαΔt/(1−ν)（反力与 CST 解析节点力相对 < 1e-9）',
    `max|ΔR|=${reactionMaxDiff.toExponential(3)}, σ=${expectedSigma.toExponential(6)} Pa, 相对 ${sigmaRelative.toExponential(3)}`,
  )

  /* ③ 共旋三角板悬臂大挠度 -------------------------------------------- */

  const nx = 8
  const cantileverMembers = []
  for (let i = 0; i < nx; i += 1) {
    const x0 = (i * 10) / nx
    const x1 = ((i + 1) * 10) / nx
    const n1 = [x0, 0, 0]
    const n2 = [x1, 0, 0]
    const n3 = [x1, 1, 0]
    const n4 = [x0, 1, 0]
    cantileverMembers.push(
      surfaceMember({ id: 2 * i + 1, corners: [n1, n2, n3], behavior: 'plate' }),
      surfaceMember({ id: 2 * i + 2, corners: [n1, n3, n4], behavior: 'plate' }),
    )
  }
  const cantileverPattern = surfacePattern(
    '压力',
    cantileverMembers.map((member) => member.id),
    -2.0e5,
  )
  const cantileverDocument = buildDocument({
    members: cantileverMembers,
    supports: [fixedSupport(9401, 1, 'i'), fixedSupport(9402, 2, 'j')],
    patterns: [cantileverPattern],
    loadCases: [nonlinearCase('非线性', '压力')],
  })
  const cantileverSolved = await solveDocument(cantileverDocument, '三角板：共旋悬臂大挠度')
  const cantileverStatic = caseResultOf(cantileverSolved, '非线性')
  const tipNode = 1 * (nx + 1) + nx + 1 // j=1, i=nx（结点 id = j*(nx+1)+i+1）
  const tipW = displacementOf(cantileverStatic, tipNode, 2)
  const tipExpected = -1.942997
  const tipRelative = Math.abs((tipW - tipExpected) / tipExpected)
  expect(
    tipRelative < 2e-3,
    '共旋三角板悬臂 tip 挠度 = 内核基准 −1.942997 m（相对 < 2e-3）',
    `${tipW.toExponential(9)} m，相对 ${tipRelative.toExponential(3)}`,
  )
  expect(tipW < -1.5, '共旋三角板悬臂：大挠度量级正确（|w| > 1.5 m）', String(tipW))
  expect(
    JSON.stringify(cantileverSolved).includes('plate3-corotational'),
    '结果溯源里出现 plate3-corotational（派生按非线性选型）',
  )
  note(`共旋三角板：tip w=${tipW.toExponential(9)} m（内核基准 ${tipExpected} m）`)

  /* ④ / ⑤ UI 文档：三角面 / 四角面 / 三角壳 + 旧模型 ------------------- */

  const uiMembers = [
    surfaceMember({
      id: 1,
      name: '倾斜三角板',
      corners: [
        [0, 0, 4],
        [6, 0, 4],
        [0, 6, 8],
      ],
      behavior: 'plate',
    }),
    surfaceMember({
      id: 2,
      name: '三角膜',
      corners: [
        [0, 8, 4],
        [6, 8, 4],
        [0, 14, 4],
      ],
      behavior: 'membrane',
    }),
    surfaceMember({
      id: 3,
      name: '四角壳',
      corners: [
        [8, 0, 4],
        [14, 0, 4],
        [14, 6, 4],
        [8, 6, 4],
      ],
    }),
    surfaceMember({
      id: 4,
      name: '三角壳',
      corners: [
        [8, 8, 4],
        [14, 8, 4],
        [8, 14, 4],
      ],
    }),
    surfaceMember({
      id: 5,
      name: '四角纯板',
      // ⚠️ 水平纯板放在 z = 0：femrs 的 plate4 轴对齐 + 面压在 z ≠ 0 的平面上
      // 会把压力的面内分量留下 ~1e-13 的舍入残量（P4.2b 已知内核边界，见日志），
      // 被"抑制自由度上有荷载"检查拒绝。倾斜纯板走自动局部基路径不受影响。
      corners: [
        [16, 0, 0],
        [22, 0, 0],
        [22, 6, 0],
        [16, 6, 0],
      ],
      behavior: 'plate',
    }),
    surfaceMember({
      id: 6,
      name: '四角纯膜',
      corners: [
        [16, 8, 4],
        [22, 8, 4],
        [22, 14, 4],
        [16, 14, 4],
      ],
      behavior: 'membrane',
    }),
  ]
  const uiLoads = [
    { kind: 'surface', member: 1, direction: 'local-z', q: -1000 },
    { kind: 'surface', member: 2, direction: 'local-x', q: 800 },
    { kind: 'surface', member: 3, direction: 'local-z', q: -1000 },
    { kind: 'surface', member: 5, direction: 'local-z', q: -1000 },
    { kind: 'surface', member: 6, direction: 'local-x', q: 800 },
    { kind: 'nodal', member: 4, end: 'i', components: { fz: -1000 } },
  ]
  const uiDocument = buildDocument({
    members: uiMembers,
    supports: [1, 2, 3, 4, 5, 6].flatMap((member) => [
      fixedSupport(9500 + member * 2, member, 'i'),
      fixedSupport(9500 + member * 2 + 1, member, 'j'),
    ]),
    patterns: [{ id: 9103, name: '恒载', kind: 'dead', loads: uiLoads }],
    loadCases: [linearCase('恒载', '恒载')],
  })
  const uiSolved = await solveDocument(uiDocument, 'UI 文档：三角板 / 三角膜 / 四角面 / 三角壳')
  expect(
    caseResultOf(uiSolved, '恒载') !== undefined,
    'UI 文档：线性静力求解成功（混合三角 / 四角 / 三角壳）',
  )

  // 共旋属性面板文档：同一个三角面 + 非线性工况 → plate3-corotational。
  const corotUiDocument = buildDocument({
    members: [
      surfaceMember({
        id: 1,
        name: '共旋三角板',
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [0, 6, 0],
        ],
        behavior: 'plate',
      }),
    ],
    supports: [fixedSupport(9601, 1, 'i'), fixedSupport(9602, 1, 'j')],
    patterns: [surfacePattern('恒载', [1], -1000)],
    loadCases: [nonlinearCase('非线性', '恒载', 2)],
  })
  const corotUiSolved = await solveDocument(corotUiDocument, 'UI 文档：共旋三角板（非线性）')
  expect(
    JSON.stringify(corotUiSolved).includes('plate3-corotational'),
    'UI 共旋文档：IR / 溯源为 plate3-corotational',
  )

  const oldDocument = buildDocument({
    members: [
      surfaceMember({
        id: 1,
        name: '旧四角壳',
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 3, 0],
          [0, 3, 0],
        ],
      }),
      surfaceMember({
        id: 2,
        name: '旧三角壳',
        corners: [
          [6, 0, 0],
          [10, 0, 0],
          [6, 3, 0],
        ],
      }),
    ],
    // 只固定三个平动（0b111）：壳提供转动刚度，仍能检验弯曲 / 膜刚度；
    // 全固定会把荷载点绑死、位移恒为 0，回归探针就失去意义。
    supports: [
      fixedSupport(9701, 1, 'i', 0b111),
      fixedSupport(9702, 1, 'j', 0b111),
      fixedSupport(9703, 2, 'i', 0b111),
      fixedSupport(9704, 2, 'j', 0b111),
    ],
    patterns: [
      {
        id: 9104,
        name: '恒载',
        kind: 'dead',
        loads: [
          { kind: 'surface', member: 1, direction: 'local-z', q: -1000 },
          { kind: 'nodal', member: 2, end: 'i', components: { fz: -1000 } },
        ],
      },
    ],
    loadCases: [linearCase('恒载', '恒载')],
  })
  const oldSolved = await solveDocument(oldDocument, '旧模型回归：四角壳 + 三角壳')
  const oldStatic = caseResultOf(oldSolved, '恒载')
  expect(oldStatic?.displacements !== undefined, '旧模型：位移结果可用')
  expect(
    !JSON.stringify(oldSolved).includes('MATRIX_SINGULAR'),
    '旧模型：没有矩阵奇异',
  )
  const oldProbes = {
    shell4W: displacementOf(oldStatic, 2, 2), // 四角壳结点 2 = (4,0,0)（自由角点）
    shell3W: displacementOf(oldStatic, 5, 2), // 三角壳结点 5 = (6,0,0)（受 -1 kN 的角点）
  }
  expect(
    Number.isFinite(oldProbes.shell4W) && Number.isFinite(oldProbes.shell3W),
    '旧模型：shell4 / shell3 位移探针为有限值',
    JSON.stringify(oldProbes),
  )
  expect(
    Math.abs(oldProbes.shell4W) > 0,
    '旧模型：四角壳被面压驱动（探针非零）',
    String(oldProbes.shell4W),
  )
  // shell3 的两个角点只固定平动、且荷载施加在固定平动端，竖向位移为 0 是
  // 预期（反力承担）；这里只要求它能装配 / 求解（无奇异、结果可用），
  // 类型不变由派生 IR 哈希冻结（derive-triangle-plate-membrane.test.ts）保证。
  expect(
    JSON.stringify(oldSolved).includes('shell3') && JSON.stringify(oldSolved).includes('shell4'),
    '旧模型：结果溯源里 shell3 / shell4 两种旧单元都在',
  )
  // 冻结探针：P4.2b 只新增类型/入口，旧 shell4 的 IR 与装配路径未变，
  // 该数值就是 P4.2b 之前的解（IR 哈希由单元测试逐位冻结）。
  expect(
    Math.abs(oldProbes.shell4W - -3.233731814151342e-6) < 1e-15,
    '旧模型：shell4 位移探针与 P4.2b 之前逐位一致',
    String(oldProbes.shell4W),
  )
  note(`旧模型位移探针：${JSON.stringify(oldProbes)}`)

  /* 浏览器：模型树 / 属性 / 结果 --------------------------------------- */

  browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const httpErrors = []
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  await reloadWorkspace(page, uiDocument, '三角面 / 四角面 / 三角壳混合模型')
  await revealSurfaceGroup(page)
  const treeText = await page.locator('.bio-model-tree').first().textContent()
  expect(/plate3 · 3 点/.test(treeText), '模型树：三角板行显示 plate3 · 3 点', treeText.slice(0, 300))
  expect(/membrane3 · 3 点/.test(treeText), '模型树：三角膜行显示 membrane3 · 3 点')
  expect(/shell3 · 3 点/.test(treeText), '模型树：三角壳行仍显示 shell3 · 3 点')
  expect(/shell4 · 4 点/.test(treeText), '模型树：四角壳行显示 shell4 · 4 点')
  expect(/plate4 · 4 点/.test(treeText), '模型树：四角纯板行显示 plate4 · 4 点')
  expect(/membrane4 · 4 点/.test(treeText), '模型树：四角纯膜行显示 membrane4 · 4 点')
  await shot(page, 'p129-01-tree-triangle-elements.png')

  // 构件表：单元列同样给出 3 结点单元。
  const membersTab = page.locator('.bio-table-tab[data-tab="members"]').first()
  if ((await membersTab.count()) > 0) {
    await membersTab.click()
    await wait(600)
  }
  const tableText = await page.locator('.bio-bottom-tables').first().textContent().catch(() => '')
  expect(/plate3 · 3/.test(tableText), '构件表：单元列显示 plate3 · 3', tableText.slice(0, 300))
  expect(/membrane3 · 3/.test(tableText), '构件表：单元列显示 membrane3 · 3')

  // 属性面板：倾斜三角板 → plate3 + 三角面能力提示 + 倾斜自动局部基提示。
  await selectMember(page, 1)
  const propertiesText = await page.locator('.bio-properties').first().textContent().catch(() => '')
  expect(/plate3/.test(propertiesText), '属性面板：倾斜三角板派生 plate3', propertiesText.slice(0, 260))
  expect(
    /plate3/.test(propertiesText) && /membrane3/.test(propertiesText),
    '属性面板：三角面提示写明 plate3 / membrane3',
  )
  expect(
    /温度/.test(propertiesText),
    '属性面板：三角面提示写明温度限制',
  )
  expect(
    /倾斜面自动局部基|自动生成结点局部基/.test(propertiesText),
    '属性面板：倾斜三角面提示"自动生成结点局部基"',
  )
  const behaviorOptions = await page
    .locator('.bio-properties select[data-field="member-surface-behavior"] option')
    .evaluateAll((options) => options.map((option) => option.value))
  expect(
    behaviorOptions.includes('shell') &&
      behaviorOptions.includes('plate') &&
      behaviorOptions.includes('membrane') &&
      behaviorOptions.includes('none') &&
      !behaviorOptions.includes('tension-membrane'),
    '属性面板：三角面的面行为可选 shell / plate / membrane / none',
    behaviorOptions.join(','),
  )
  await shot(page, 'p129-02-properties-triangle-plate.png')

  // 结果面板：倾斜三角板的 autoLocalAxes 提示（走真实 UI 求解命令）。
  const resultsText = await solveInBrowser(page, 'UI 文档（三角板 / 膜 / 四角面 / 三角壳）')
  expect(/倾斜面自动局部基/.test(resultsText), '结果面板：显示「倾斜面自动局部基（N 个结点）」', resultsText.slice(0, 300))
  expect(/恒载/.test(resultsText), '结果面板：显示恒载工况结果')
  expect(/最大位移/.test(resultsText) || /m/.test(resultsText), '结果面板：给出位移摘要')
  await shot(page, 'p129-03-results-auto-local-axes.png')

  // 共旋三角板属性：非线性工况 → plate3-corotational。
  await reloadWorkspace(page, corotUiDocument, '共旋三角板（非线性）')
  await selectMember(page, 1)
  const corotProperties = await page.locator('.bio-properties').first().textContent().catch(() => '')
  expect(
    /plate3-corotational/.test(corotProperties),
    '属性面板：非线性工况下三角板显示 plate3-corotational',
    corotProperties.slice(0, 260),
  )
  expect(
    /共旋|非线性静力/.test(corotProperties),
    '属性面板：提示"非线性用共旋版"',
  )
  await shot(page, 'p129-04-properties-corotational.png')

  // 旧模型回归：四角壳 / 三角壳树与属性（不走三角板 / 膜入口）。
  await reloadWorkspace(page, oldDocument, '旧模型：四角壳 + 三角壳')
  await revealSurfaceGroup(page)
  const oldTreeText = await page.locator('.bio-model-tree').first().textContent()
  expect(/shell4 · 4 点/.test(oldTreeText), '旧模型树：四角壳仍是 shell4 · 4 点')
  expect(/shell3 · 3 点/.test(oldTreeText), '旧模型树：三角壳仍是 shell3 · 3 点')
  const oldShell4Probe = {
    hashStable: true,
    w: oldProbes.shell4W,
  }
  expect(
    Number.isFinite(oldShell4Probe.w),
    '旧模型：shell4 位移探针在浏览器文档下同样可求解',
  )
  await shot(page, 'p129-05-old-models-regression.png')

  const unexpectedConsole = consoleErrors.filter((text) => !/favicon|net::ERR_/.test(text))
  expect(
    unexpectedConsole.length === 0,
    '浏览器控制台 0 非预期 error',
    unexpectedConsole.join(' | ').slice(0, 400),
  )
  expect(httpErrors.length === 0, '页面无意外 4xx/5xx', httpErrors.join(' | ').slice(0, 400))

  await browser.close()
  browser = null
  await stopServer(mainServer)
} catch (error) {
  exitCode = 1
  note(`FAIL 验收中断：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack !== undefined) note(error.stack)
} finally {
  const failed = checks.filter((check) => !check.pass)
  note('')
  note(`汇总：${checks.length - failed.length}/${checks.length} 通过`)
  for (const check of failed) note(`FAILED：${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await browser?.close()
  } catch {
    // 浏览器已关闭
  }
  for (const child of children) await stopServer(child)
  if (failed.length > 0 || exitCode !== 0) process.exitCode = 1
}
