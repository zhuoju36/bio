/**
 * P117 真机验收：**结构模型导出 DXF（P6.4，ADR-0037）**，与 P6.1 的导入对称。
 *
 * 用法（仓库根目录；默认端口 **5179**，与 5150–5189 的并行任务不冲突）：
 *
 *   node docs/ui-mockups/real/p117-acceptance.mjs
 *
 * 脚本自起服务（隔离 `/tmp/p117-dxf-*` 数据目录），用 `StructModelStore`
 * 造一个含 **框架 ×2、面 ×1、hex8 / tet4 各 1、连接 ×1、支座 ×2、孤立结点 ×1、
 * 两个显式编组** 的混合模型，然后：
 *
 *  1. 真实 HTTP：`POST /api/struct/export-dxf` 导出 → base64 解码 → **draft_io
 *     的 `read_drawing` 读回**，核对图元数 / 图层 / 源几何坐标 / mm 换算 /
 *     三种图层模式；
 *  2. 往返：同一份字节交给 `POST /api/struct/import-dxf`（FRAME/LINK 映射），
 *     frames/links 回读成功，SURFACE/SOLID 如实记 `layer-ignored` skipped；一步
 *     撤销恢复；
 *  3. 只读语义：锁定态导出仍 200；错误参数 400；空模型 422；
 *     缺 `DXF_MODULE` 的第二台服务照常启动、导出 503 并给出构建 / 配置步骤；
 *  4. 真浏览器：文件页「导出 DXF…」→ 默认值截图 → 改 mm / 按截面 / 含支座结点
 *     → 真实下载 → 用 draft_io 解析下载文件 → 选一根构件按「当前选中」导出 →
 *     空模型下导出失败并显示可读错误；
 *  5. 浏览器控制台 0 非预期 error；页面只有预期内的 422（空模型导出）。
 *
 * 日志：`p117-verify-log.txt`（逐项 PASS/FAIL + 服务端日志末尾）。
 * 截图：p117-01…05。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P117_PORT ?? 5179)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p117-dxf-data'
const WORKSPACE_DIR = '/tmp/p117-dxf-workspace'
const NO_MODULE_DATA_DIR = '/tmp/p117-dxf-nomodule-data'
const NO_MODULE_WORKSPACE_DIR = '/tmp/p117-dxf-nomodule-workspace'
const LOG_PATH = resolve(HERE, 'p117-verify-log.txt')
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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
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

/* ─────────────────────────── 夹具 ─────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const FRAME_SECTION = { id: 10, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }
const SURFACE_SECTION = { id: 11, name: '板 t=200', params: { thickness: 0.2 } }

const SURFACE_CORNERS = [
  [0, 0, 4],
  [4, 0, 4],
  [4, 3, 4],
  [0, 3, 4],
]

const HEX8 = [
  [10, 0, 0],
  [11, 0, 0],
  [11, 1, 0],
  [10, 1, 0],
  [10, 0, 1],
  [11, 0, 1],
  [11, 1, 1],
  [10, 1, 1],
]

const TET4 = [
  [20, 0, 0],
  [21, 0, 0],
  [20, 1, 0],
  [20, 0, 1],
]

/**
 * 混合模型 → **v7 文档**（joints 一等实体；构件只存 joint id）。
 *
 * 夹具直接按 v7 构造，不再先写 v6 再迁移：验收脚本要验的是导出，
 * 几何来源应当就是产品当前的唯一文档形态。
 */
async function mixedDocument() {
  return {
    formatVersion: 7,
    guid: 'P117MIXEDMODELAAAAAAAA',
    name: 'P117 混合模型',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 12,
    nextJointId: 23,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
      { id: 3, coords: [6, 3, 0] },
      ...SURFACE_CORNERS.map((coords, index) => ({ id: 4 + index, coords })),
      ...HEX8.map((coords, index) => ({ id: 8 + index, coords })),
      ...TET4.map((coords, index) => ({ id: 16 + index, coords })),
      { id: 20, coords: [30, 0, 0] },
      { id: 21, coords: [33, 0, 0] },
      // v7 没有 `isolatedNodes`：没有被任何构件引用的 joint 就是孤立结点。
      { id: 22, coords: [40, 0, 0] },
    ],
    members: [
      // F1：水平框架，两端结点可被 DXF 导入回读；多组用于 group 模式取第一个。
      { id: 1, kind: 'frame', name: 'F1', joints: [1, 2], sectionId: 10, materialId: 1, groupIds: [1, 2] },
      // F2：水平框架，但**不指定截面**（section 模式应落 FRAME-UNSET）。
      { id: 2, kind: 'frame', name: 'F2', joints: [2, 3], sectionId: 10, materialId: 1 },
      // 面：四角点，z = 4（二维导出只保留 x,y，elevationM 报告 4）。
      { id: 3, kind: 'surface', name: 'S1', joints: [4, 5, 6, 7], sectionId: 11, materialId: 1, groupIds: [1] },
      // hex8：12 条棱；4 条竖棱的 XY 投影为零长度（报告里会说明）。
      {
        id: 4,
        kind: 'solid',
        name: 'V1',
        joints: [8, 9, 10, 11, 12, 13, 14, 15],
        materialId: 1,
        groupIds: [2],
      },
      // tet4：6 条棱。
      { id: 5, kind: 'solid', name: 'V2', joints: [16, 17, 18, 19], materialId: 1 },
      // v7 把连接并入 members：link 用 joints + stiffness 表达。
      { id: 6, kind: 'link', name: 'L1', joints: [20, 21], stiffness: [1e6, 0, 0, 0, 0, 0] },
    ],
    // P7.8：两类截面是两个独立集合（ADR-0045）。
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_SECTION],
    materials: [C30],
    groups: [
      { id: 1, kind: 'zone', name: 'A 区', membership: 'explicit', attributes: {} },
      { id: 2, kind: 'zone', name: 'B 区', membership: 'explicit', attributes: {} },
    ],
    supports: [
      { id: 1, joint: 1, preset: 'fixed' },
      { id: 2, joint: 7, preset: 'fixed' },
    ],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 空模型：用于验证 422「没有可写出的几何」。 */
async function emptyDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore({ name: 'P117 空模型', members: [] }).documentV7()
}

/* ─────────────────────────── draft_io ─────────────────────────── */

const require = createRequire(import.meta.url)
const draftIo = require(DRAFT_MODULE)

/** 字节 → `read_drawing` 的扁平 JSON。 */
function readDrawing(bytes) {
  return JSON.parse(draftIo.read_drawing(bytes, 'dxf'))
}

function entitiesOf(drawing, layer) {
  return drawing.entities.filter((entity) => entity.layer === layer)
}

function findEntity(drawing, { kind, layer, points, points3d }) {
  return drawing.entities.find((entity) => {
    if (entity.kind !== kind || entity.layer !== layer) return false
    if (points !== undefined) {
      if (entity.points.length !== points.length) return false
      if (!entity.points.every((value, index) => Math.abs(value - points[index]) < 1e-6)) return false
    }
    if (points3d !== undefined) {
      if (!Array.isArray(entity.points3d) || entity.points3d.length !== points3d.length) return false
      if (!entity.points3d.every((value, index) => Math.abs(value - points3d[index]) < 1e-6)) return false
    }
    return true
  })
}

/* ─────────────────────────── 演示服务 ─────────────────────────── */

let serverLines = []
const children = []

function startServer({ port, dataDir, workspaceDir, withDxfModule }) {
  const env = {
    ...process.env,
    PORT: String(port),
    BIO_DATA_DIR: dataDir,
    BIO_WORKSPACE_DIR: workspaceDir,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
  }
  if (withDxfModule) {
    env.DXF_MODULE = DRAFT_MODULE
    env.DRAFT_MODULE = DRAFT_MODULE
  } else {
    delete env.DXF_MODULE
    delete env.DRAFT_MODULE
    delete env.BIO_DRAFT_MODULE
  }
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(proc)
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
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

async function api(path, options = {}, port = PORT) {
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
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
  return { status: response.status, body, text }
}

const exportBody = (overrides = {}) =>
  JSON.stringify({
    scope: 'all',
    units: 'm',
    layerMode: 'kind',
    includeLinks: true,
    includeSupports: true,
    includeNodes: true,
    ...overrides,
  })

function exportBytes(body) {
  return Buffer.from(body.bytesBase64, 'base64')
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

/* ───────────────────────────── 主流程 ───────────────────────────── */

let browser = null
let exitCode = 0

try {
  // 端口占用预检：抢到别人的实例会让整轮验收失真。
  try {
    const probe = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
    if (probe.ok) throw new Error(`端口已被占用：${BASE}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  for (const directory of [DATA_DIR, WORKSPACE_DIR, NO_MODULE_DATA_DIR, NO_MODULE_WORKSPACE_DIR]) {
    rmSync(directory, { recursive: true, force: true })
    mkdirSync(directory, { recursive: true })
  }

  const document = await mixedDocument()
  note(`夹具：v${document.formatVersion}，${document.members.length} 构件 / ${document.members.filter((member) => member.kind === 'link').length} 连接`)

  const server = startServer({
    port: PORT,
    dataDir: DATA_DIR,
    workspaceDir: WORKSPACE_DIR,
    withDxfModule: true,
  })
  await waitUntil(async () => {
    try {
      const response = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(2000) })
      return response.ok
    } catch {
      return false
    }
  }, '演示服务就绪', 180000)
  note(`演示服务就绪 ${BASE}`)

  // ── 0. 校验并打开夹具 ────────────────────────────────────────
  // `/api/struct/document/validate` 接受当前 v7 文档（旧版本才走版本门迁移）。
  const validate = await api('api/struct/document/validate', {
    method: 'POST',
    body: JSON.stringify({ document }),
  })
  const validationErrors = (validate.body?.issues ?? []).filter((issue) => issue.severity === 'error')
  expect(validate.status === 200, '夹具：文档校验请求 200', String(validate.status))
  expect(
    validationErrors.length === 0,
    '夹具：混合模型无 error（面 / 体块 / 连接 / 支座 / 编组都合法）',
    JSON.stringify(validationErrors.slice(0, 2)),
  )
  const opened = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document, mode: 'strict', workspace: WORKSPACE }),
  })
  expect(
    opened.status === 200 && opened.body?.ok === true,
    '夹具：混合模型严格打开成功',
    `${String(opened.status)} ${opened.text.slice(0, 240)}`,
  )

  // ── 1. 导出全部（kind / m）→ read_drawing 核对 ──────────────
  const exported = await api('api/struct/export-dxf', { method: 'POST', body: exportBody() })
  expect(exported.status === 200, '导出全部（m / kind）：200', String(exported.status))
  const body = exported.body ?? {}
  expect(body.ok === true, '导出全部：ok:true')
  expect(typeof body.filename === 'string' && body.filename.endsWith('.dxf'), '文件名以 .dxf 结尾', String(body.filename))
  expect(body.filename === 'P117 混合模型.dxf', '文件名取自文档名（中文保留）', String(body.filename))
  const bytes = exportBytes(body)
  expect(bytes.length > 1000, 'DXF 字节数 > 1000', `${bytes.length} B`)
  note(`导出字节 ${bytes.length} B，base64 ${body.bytesBase64.length} 字符`)

  const drawing = readDrawing(bytes)
  expect(drawing.format === 'dxf', 'read_drawing：格式 dxf')
  expect(drawing.skipped === 0, 'read_drawing：0 个未支持图元（写出内容都在 writer 能力内）')
  expect(
    Array.isArray(drawing.layers) && drawing.layers.length === body.layers.length + 1,
    '图层数 = 导出图层 + DXF 默认图层 0',
    `${drawing.layers.length} vs ${body.layers.length}+1`,
  )
  for (const name of ['FRAME', 'SURFACE', 'SOLID', 'LINK', 'SUPPORT', 'NODE']) {
    expect(drawing.layers.includes(name), `图层 ${name} 存在`)
  }
  expect(body.stats.entities === drawing.entities.length, '图元数：响应 stats = read_drawing', `${body.stats.entities}/${drawing.entities.length}`)
  expect(body.stats.members === 5, '构件数：框架 2 + 面 1 + 体块 2 = 5', String(body.stats.members))
  expect(body.stats.bySource.solid === 2, '体块 2 个（hex8 + tet4）', String(body.stats.bySource.solid))
  expect(
    entitiesOf(drawing, 'FRAME').length === 2,
    'FRAME：2 条线（两根水平框架）',
    String(entitiesOf(drawing, 'FRAME').length),
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'FRAME', points: [0, 0, 6, 0] }) !== undefined,
    'FRAME：F1 坐标为源 (0,0)-(6,0)（1e-6 内）',
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'FRAME', points: [6, 0, 6, 3] }) !== undefined,
    'FRAME：F2 坐标为源 (6,0)-(6,3)（1e-6 内）',
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'FRAME', points3d: [0, 0, 0, 6, 0, 0] }) !== undefined,
    'FRAME：points3d 保留真实 Z（F1 = z 0）',
  )
  expect(entitiesOf(drawing, 'SURFACE').length === 1, 'SURFACE：1 条闭合多段线')
  expect(
    findEntity(drawing, {
      kind: 'polyline',
      layer: 'SURFACE',
      points: [0, 0, 4, 0, 4, 3, 0, 3, 0, 0],
    }) !== undefined,
    'SURFACE：四角按顺序闭合 + 重复首点',
  )
  expect(
    entitiesOf(drawing, 'SURFACE')[0]?.elevation === 4,
    'SURFACE：四角同 Z → OCS elevation = 4（真实标高）',
    String(entitiesOf(drawing, 'SURFACE')[0]?.elevation),
  )
  expect(entitiesOf(drawing, 'SOLID').length === 18, 'SOLID：hex8 12 条棱 + tet4 6 条棱 = 18', String(entitiesOf(drawing, 'SOLID').length))
  expect(
    findEntity(drawing, { kind: 'line', layer: 'SOLID', points: [10, 0, 11, 0] }) !== undefined,
    'SOLID：hex8 底棱 (10,0)-(11,0)',
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'SOLID', points: [20, 0, 21, 0] }) !== undefined,
    'SOLID：tet4 基棱 (20,0)-(21,0)',
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'SOLID', points3d: [10, 0, 0, 10, 0, 1] }) !== undefined,
    'SOLID：hex8 竖棱 points3d 保留 z 0→1',
  )
  expect(entitiesOf(drawing, 'LINK').length === 1, 'LINK：1 条线（连接）')
  expect(
    findEntity(drawing, { kind: 'line', layer: 'LINK', points: [30, 0, 33, 0] }) !== undefined,
    'LINK：L1 坐标为源 (30,0)-(33,0)',
  )
  expect(
    findEntity(drawing, { kind: 'line', layer: 'LINK', points3d: [30, 0, 0, 33, 0, 0] }) !== undefined,
    'LINK：points3d 保留两端 Z',
  )
  expect(entitiesOf(drawing, 'SUPPORT').length === 2, 'SUPPORT：2 个点（支座）')
  expect(
    findEntity(drawing, { kind: 'point', layer: 'SUPPORT', points: [4, 3] }) !== undefined,
    'SUPPORT：面端支座锚在 (4,3)（corners[2]）',
  )
  expect(
    findEntity(drawing, { kind: 'point', layer: 'SUPPORT', points3d: [4, 3, 4] }) !== undefined,
    'SUPPORT：point3d 保留 Z = 4',
  )
  expect(entitiesOf(drawing, 'NODE').length === 22, 'NODE：22 个去重结点', String(entitiesOf(drawing, 'NODE').length))
  expect(
    findEntity(drawing, { kind: 'point', layer: 'NODE', points: [40, 0], points3d: [40, 0, 0] }) !== undefined,
    'NODE：孤立结点 point3d = (40,0,0)',
  )
  const solidFaceSkipped = (body.skipped ?? [])
    .filter((entry) => entry.code === 'solid-face-not-exported')
    .reduce((total, entry) => total + (Number.isFinite(entry.count) ? entry.count : 0), 0)
  expect(
    solidFaceSkipped >= 10,
    'skipped：体块面未写出（hex8 6 + tet4 4）',
    JSON.stringify({ solidFaceSkipped, codes: body.skipped.map((entry) => entry.code) }),
  )
  expect(body.notes.some((noteText) => noteText.includes('二维')), 'notes：说明 DXF 是二维、Z 只作图层标高')
  expect(
    body.bbox !== null &&
      Math.abs(body.bbox.minX) < 1e-9 &&
      Math.abs(body.bbox.maxX - 40) < 1e-9,
    'bbox 覆盖到孤立结点 x=40',
    JSON.stringify(body.bbox),
  )

  // ── 2. 单位 mm / 三种图层模式 ───────────────────────────────
  const mm = await api('api/struct/export-dxf', { method: 'POST', body: exportBody({ units: 'mm' }) })
  expect(mm.status === 200, '导出 mm：200', String(mm.status))
  const mmDrawing = readDrawing(exportBytes(mm.body))
  expect(
    findEntity(mmDrawing, { kind: 'line', layer: 'FRAME', points: [0, 0, 6000, 0] }) !== undefined,
    'mm：框架坐标 ×1000（(0,0)-(6000,0)）',
  )
  expect(
    mm.body.layers.find((layer) => layer.name === 'SURFACE')?.elevationM === 4,
    'mm：图层标高仍是米（SURFACE elevationM = 4）',
    JSON.stringify(mm.body.layers.find((layer) => layer.name === 'SURFACE')),
  )
  expect(
    findEntity(mmDrawing, { kind: 'line', layer: 'FRAME', points3d: [0, 0, 0, 6000, 0, 0] }) !== undefined,
    'mm：points3d 也 ×1000',
  )

  const section = await api('api/struct/export-dxf', {
    method: 'POST',
    body: exportBody({ layerMode: 'section' }),
  })
  expect(section.status === 200, '导出 section 模式：200', String(section.status))
  const sectionLayers = section.body.layers.map((layer) => layer.name)
  expect(sectionLayers.includes('FRAME-10'), 'section：FRAME-10 存在')
  expect(sectionLayers.includes('SURFACE-11'), 'section：SURFACE-11 存在')
  expect(sectionLayers.includes('FRAME-UNSET') === false, 'section：夹具框架都有截面，不出现 FRAME-UNSET')

  const group = await api('api/struct/export-dxf', {
    method: 'POST',
    body: exportBody({ layerMode: 'group' }),
  })
  expect(group.status === 200, '导出 group 模式：200', String(group.status))
  const groupLayers = group.body.layers.map((layer) => layer.name)
  expect(groupLayers.includes('GROUP-1'), 'group：GROUP-1 存在')
  expect(groupLayers.includes('GROUP-2'), 'group：GROUP-2 存在')
  expect(groupLayers.includes('UNGROUPED'), 'group：未分组构件落 UNGROUPED')
  expect(
    group.body.notes.some((entry) => entry.includes('#1') && entry.includes('多个编组')),
    'group：多组取第一个并报告（#1）',
  )

  // ── 3. 选择范围 ─────────────────────────────────────────────
  const selection = await api('api/struct/export-dxf', {
    method: 'POST',
    body: exportBody({ scope: 'selection', memberIds: [1] }),
  })
  expect(selection.status === 200, '选择范围（#1）：200', String(selection.status))
  expect(selection.body.stats.members === 1, '选择范围：只导出 1 根构件', String(selection.body.stats.members))
  expect(selection.body.stats.bySource.link === undefined, '选择范围：两端不在所选构件的连接不导出')
  expect(selection.body.stats.bySource.support === 1, '选择范围：锚在所选构件的支座导出')
  const selectionDrawing = readDrawing(exportBytes(selection.body))
  expect(
    selectionDrawing.entities.filter((entity) => entity.layer === 'FRAME').length === 1,
    '选择范围：FRAME 1 条线',
  )

  // ── 4. 错误参数 / 锁定只读 ───────────────────────────────────
  const badScope = await api('api/struct/export-dxf', {
    method: 'POST',
    body: exportBody({ scope: 'selection' }),
  })
  expect(
    badScope.status === 400 && badScope.body?.error?.code === 'dxf-member-ids-invalid',
    '错误参数：selection 缺 memberIds → 400',
    String(badScope.status),
  )
  const badUnits = await api('api/struct/export-dxf', { method: 'POST', body: exportBody({ units: 'ft' }) })
  expect(badUnits.status === 400 && badUnits.body?.error?.code === 'dxf-units-invalid', '错误参数：units=ft → 400', String(badUnits.status))
  const badMode = await api('api/struct/export-dxf', { method: 'POST', body: exportBody({ layerMode: 'color' }) })
  expect(badMode.status === 400 && badMode.body?.error?.code === 'dxf-layer-mode-invalid', '错误参数：layerMode=color → 400', String(badMode.status))
  const badBool = await api('api/struct/export-dxf', { method: 'POST', body: exportBody({ includeLinks: 'yes' }) })
  expect(badBool.status === 400 && badBool.body?.error?.code === 'dxf-export-option-invalid', '错误参数：includeLinks=yes → 400', String(badBool.status))

  const lock = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: true }) })
  expect(lock.status === 200, '锁定模型 200', String(lock.status))
  const lockedExport = await api('api/struct/export-dxf', { method: 'POST', body: exportBody() })
  expect(lockedExport.status === 200, '锁定态导出仍 200（只读命令）', String(lockedExport.status))
  const unlock = await api('api/struct/lock', { method: 'POST', body: JSON.stringify({ locked: false }) })
  expect(unlock.status === 200, '解锁 200', String(unlock.status))

  // ── 5. 往返：导出 → 再导入（FRAME/LINK 回读，面/体块 skipped）──
  const roundtripExport = await api('api/struct/export-dxf', {
    method: 'POST',
    body: exportBody({ includeSupports: false, includeNodes: false }),
  })
  expect(roundtripExport.status === 200, '往返导出（不含支座/结点）：200', String(roundtripExport.status))
  const roundtripBytes = exportBytes(roundtripExport.body)
  const importRules = {
    units: 'm',
    snapTolerance: 0.001,
    arcSegments: 16,
    layers: {
      FRAME: { target: 'frame', zOffset: 0, sectionId: 10, materialId: 1 },
      LINK: { target: 'link', zOffset: 0, stiffness: [1e6, 0, 0, 0, 0, 0] },
      SURFACE: { target: 'ignore', zOffset: 0 },
      SOLID: { target: 'ignore', zOffset: 0 },
    },
  }
  const imported = await api('api/struct/import-dxf', {
    method: 'POST',
    body: JSON.stringify({
      action: 'apply',
      file: { name: 'p117-export.dxf', dataBase64: roundtripBytes.toString('base64') },
      rules: importRules,
    }),
  })
  expect(imported.status === 200, '往返导入 apply：200', String(imported.status))
  expect(
    imported.body?.applied?.frames === 2 && imported.body?.applied?.links === 1,
    '往返导入：frames 2 / links 1（FRAME / LINK 回读成功）',
    JSON.stringify(imported.body?.applied),
  )
  const skippedCodes = (imported.body?.report?.skipped ?? []).map((entry) => entry.code)
  expect(
    skippedCodes.includes('layer-ignored') && imported.body.report.skippedTotal === 19,
    '往返导入：SURFACE（1 多段线）+ SOLID（18 线）如实记 layer-ignored skipped',
    JSON.stringify({ skippedCodes, total: imported.body?.report?.skippedTotal }),
  )
  const afterImport = await api(`api/state?workspace=${WORKSPACE}`)
  note(`导入后 /api/state：status=${afterImport.status} origin=${afterImport.body?.origin} members=${afterImport.body?.projectDocument?.members?.length ?? 'undefined'} error=${afterImport.body?.error ?? ''}`)
  expect(afterImport.status === 200, '往返导入后 /api/state 200', String(afterImport.status))
  const importedDocument = afterImport.body?.projectDocument
  const importedCoords = new Map(
    (importedDocument?.joints ?? []).map((joint) => [joint.id, joint.coords]),
  )
  const pointsOfMember = (member) => (member?.joints ?? []).map((id) => importedCoords.get(id))
  const importedFrames = (importedDocument?.members ?? []).filter((member) =>
    String(member.name ?? '').startsWith('FRAME-'),
  )
  expect(importedFrames.length === 2, '往返导入：新增 2 根框架（FRAME-F1/F2）', String(importedFrames.length))
  expect(
    importedFrames.some((member) => {
      const points = pointsOfMember(member)
      return (
        Math.abs(points[0][0] - 0) < 1e-6 &&
        Math.abs(points[0][1] - 0) < 1e-6 &&
        Math.abs(points[1][0] - 6) < 1e-6 &&
        Math.abs(points[1][1] - 0) < 1e-6
      )
    }),
    '往返导入：FRAME-F1 坐标回到源 (0,0,0)-(6,0,0)（1e-6 m）',
    JSON.stringify(pointsOfMember(importedFrames[0])),
  )
  const undo = await api('api/struct/undo', { method: 'POST', body: '{}' })
  expect(undo.status === 200 && undo.body?.ok === true, '往返导入后一步撤销：200', String(undo.status))
  const afterUndo = await api(`api/state?workspace=${WORKSPACE}`)
  note(`撤销后 /api/state：status=${afterUndo.status} origin=${afterUndo.body?.origin} members=${afterUndo.body?.projectDocument?.members?.length ?? 'undefined'} error=${afterUndo.body?.error ?? ''}`)
  expect(afterUndo.status === 200, '撤销后 /api/state 200', String(afterUndo.status))
  expect(
    afterUndo.body?.projectDocument?.members?.length === 6 &&
      afterUndo.body?.projectDocument?.members?.filter((member) => member.kind === 'link').length === 1,
    '撤销后回到夹具（5 构件 + 1 连接，v7 连接并入 members）',
    `${afterUndo.body?.projectDocument?.members?.length}/${afterUndo.body?.projectDocument?.members?.filter((member) => member.kind === 'link').length}`,
  )

  // ── 6. 真浏览器：文件页「导出 DXF…」─────────────────────────
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true })
  const page = await context.newPage()
  const consoleErrors = []
  const httpErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  page.on('response', (response) => {
    if (response.status() >= 400) httpErrors.push(`${response.status()} ${response.url()}`)
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/struct/state') && response.status() === 200,
    { timeout: 90000 },
  )
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 120000 })
  await wait(1800)
  // 页面加载会按工作区文档重开一次；确认夹具还在（状态来源见 current-document.ts）。
  const afterPage = await api(`api/state?workspace=${WORKSPACE}`)
  note(`页面加载后 /api/state：status=${afterPage.status} origin=${afterPage.body?.origin} members=${afterPage.body?.projectDocument?.members?.length ?? 'undefined'} error=${afterPage.body?.error ?? ''}`)
  expect(
    afterPage.body?.projectDocument?.members?.length === 6,
    '页面加载后工作台仍是夹具模型（5 构件）',
    String(afterPage.body?.projectDocument?.members?.length),
  )

  await openFileTab(page)
  const command = page.locator('[data-command="struct.file.export-dxf"]')
  await command.waitFor({ state: 'attached', timeout: 60000 })
  expect((await command.count()) === 1, '文件页出现「导出 DXF…」命令')
  expect((await command.textContent()).includes('导出 DXF'), '命令标题为「导出 DXF…」')
  await command.click()
  await wait(400)

  const dialog = page.locator('.bio-dialog[data-dialog-id="struct-workbench.dxf-export"]')
  const root = dialog.locator('.bio-dxf-export-dialog')
  await root.waitFor({ state: 'visible', timeout: 30000 })
  expect((await root.count()) === 1, '导出 DXF 对话框已打开')
  expect(
    (await dialog.locator('select[data-role="dxf-export-scope"]').inputValue()) === 'all',
    '对话框默认：范围 = 全部模型',
  )
  expect(
    (await dialog.locator('select[data-role="dxf-export-units"]').inputValue()) === 'm',
    '对话框默认：单位 = m',
  )
  expect(
    (await dialog.locator('select[data-role="dxf-export-layer-mode"]').inputValue()) === 'kind',
    '对话框默认：图层 = 按构件类型',
  )
  expect(
    (await dialog.locator('input[data-role="dxf-export-includeLinks"]').isChecked()) === true,
    '对话框默认：包含连接',
  )
  expect(
    (await dialog.locator('input[data-role="dxf-export-includeSupports"]').isChecked()) === false,
    '对话框默认：不包含支座',
  )
  await shot(page, 'p117-01-export-dialog.png')

  // 改成 mm / 按截面 / 含支座与结点（截图 + 下载验证）
  await dialog.locator('select[data-role="dxf-export-units"]').selectOption('mm')
  await dialog.locator('select[data-role="dxf-export-layer-mode"]').selectOption('section')
  await dialog.locator('input[data-role="dxf-export-includeSupports"]').check()
  await dialog.locator('input[data-role="dxf-export-includeNodes"]').check()
  await wait(150)
  expect(
    (await dialog.locator('select[data-role="dxf-export-layer-mode"]').inputValue()) === 'section',
    '对话框：图层模式可切到「按截面」',
  )
  await shot(page, 'p117-02-export-options.png')

  const downloadPromise = page.waitForEvent('download', { timeout: 60000 })
  await dialog.locator('[data-dxf-export-action="dxf-export-confirm"]').click()
  const download = await downloadPromise
  const downloadPath = await download.path()
  expect(downloadPath !== null && downloadPath !== undefined, '浏览器真实触发下载（Playwright 拿到文件）')
  const downloadedBytes = readFileSync(downloadPath)
  expect(downloadedBytes.length > 1000, '下载文件字节数 > 1000', `${downloadedBytes.length} B`)
  expect(/\.dxf$/i.test(download.suggestedFilename()), '下载文件名以 .dxf 结尾', download.suggestedFilename())
  const downloadedDrawing = readDrawing(downloadedBytes)
  const downloadedLayers = downloadedDrawing.layers
  expect(downloadedLayers.includes('FRAME-10'), '下载文件：section 模式图层 FRAME-10')
  expect(downloadedLayers.includes('SURFACE-11'), '下载文件：section 模式图层 SURFACE-11')
  expect(downloadedLayers.includes('SUPPORT') && downloadedLayers.includes('NODE'), '下载文件：包含支座 / 结点图层')
  expect(
    findEntity(downloadedDrawing, { kind: 'line', layer: 'FRAME-10', points: [0, 0, 6000, 0], points3d: [0, 0, 0, 6000, 0, 0] }) !== undefined,
    '下载文件：mm 坐标 ×1000（含 points3d）',
  )
  await waitUntil(async () => (await root.count()) === 0, '导出后对话框关闭', 30000)
  await wait(800)
  // 提示可能落在状态栏或 toast：读整页文本，只要求文件名出现过。
  const pageText = await page.locator('body').textContent()
  expect(/P117 混合模型\.dxf/.test(pageText ?? ''), '导出后界面出现文件名（提示 / 状态栏）', (pageText ?? '').slice(-200))
  await shot(page, 'p117-03-exported.png')

  // 选中 1 根构件 → 按当前选中导出
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-select-request', { detail: { members: [1], id: 1 } }),
    )
  })
  await wait(600)
  await command.click()
  await wait(300)
  await root.waitFor({ state: 'visible', timeout: 30000 })
  const selectionOption = dialog.locator('select[data-role="dxf-export-scope"] option[value="selection"]')
  expect((await selectionOption.isEnabled()) === true, '选中构件后「当前选中」可选')
  expect(/1 根/.test(await selectionOption.textContent()), '「当前选中」显示 1 根', await selectionOption.textContent())
  await dialog.locator('select[data-role="dxf-export-scope"]').selectOption('selection')
  await wait(150)
  expect(
    /已选中 1 根构件/.test(await dialog.locator('[data-role="dxf-export-selection-hint"]').textContent()),
    '选择范围提示「已选中 1 根构件」',
  )
  await shot(page, 'p117-04-selection-scope.png')
  const selectionDownloadPromise = page.waitForEvent('download', { timeout: 60000 })
  await dialog.locator('[data-dxf-export-action="dxf-export-confirm"]').click()
  const selectionDownload = await selectionDownloadPromise
  const selectedDrawing = readDrawing(readFileSync(await selectionDownload.path()))
  expect(
    selectedDrawing.entities.length === 1 &&
      selectedDrawing.entities[0].layer === 'FRAME' &&
      selectedDrawing.entities[0].points.join(',') === '0,0,6,0',
    '选择范围下载文件：仅 1 条 FRAME 线（F1）',
    JSON.stringify(selectedDrawing.entities),
  )
  await waitUntil(async () => (await root.count()) === 0, '选择范围导出后对话框关闭', 30000)
  await wait(600)

  // 空模型 → 422，对话框显示可读错误并保持打开
  const empty = await emptyDocument()
  const emptyOpen = await api('api/struct/open', {
    method: 'POST',
    body: JSON.stringify({ document: empty, mode: 'strict', workspace: WORKSPACE }),
  })
  expect(emptyOpen.status === 200 && emptyOpen.body?.ok === true, '打开空模型：200', String(emptyOpen.status))
  await command.click()
  await wait(300)
  await root.waitFor({ state: 'visible', timeout: 30000 })
  await dialog.locator('[data-dxf-export-action="dxf-export-confirm"]').click()
  await waitUntil(
    async () => (await dialog.locator('[data-role="dxf-export-error"]').isVisible()) === true,
    '空模型导出错误显示',
    30000,
  )
  const errorText = await dialog.locator('[data-role="dxf-export-error"]').textContent()
  expect(/没有可写出的几何/.test(errorText), '空模型导出：错误文案说明没有可写出的几何', errorText.slice(0, 160))
  expect(
    (await dialog.locator('[data-dxf-export-action="dxf-export-confirm"]').isDisabled()) === false,
    '空模型失败后仍可重试（按钮未禁用）',
  )
  await shot(page, 'p117-05-empty-model-error.png')
  await dialog.locator('[data-dxf-export-action="dxf-export-cancel"]').click()
  await wait(300)

  // ── 7. 没有 DXF_MODULE 的部署照常启动（导出 503）──────────
  const noModulePort = PORT + 1
  const noModuleServer = startServer({
    port: noModulePort,
    dataDir: NO_MODULE_DATA_DIR,
    workspaceDir: NO_MODULE_WORKSPACE_DIR,
    withDxfModule: false,
  })
  await waitUntil(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${noModulePort}/api/profile`, {
        signal: AbortSignal.timeout(2000),
      })
      return response.ok
    } catch {
      return false
    }
  }, '没有 DXF_MODULE 的服务就绪', 180000)
  expect(true, '没有 DXF_MODULE 时 struct profile 照常启动（启动不依赖导出内核）')
  const noModuleState = await api(`api/state?workspace=${WORKSPACE}`, {}, noModulePort)
  expect(noModuleState.status === 200, '没有内核时 /api/state 仍正常', String(noModuleState.status))
  const noModuleOpen = await api(
    'api/struct/open',
    { method: 'POST', body: JSON.stringify({ document, mode: 'strict', workspace: WORKSPACE }) },
    noModulePort,
  )
  expect(noModuleOpen.status === 200, '没有内核时打开文档仍正常', String(noModuleOpen.status))
  const noModuleExport = await api('api/struct/export-dxf', { method: 'POST', body: exportBody() }, noModulePort)
  expect(
    noModuleExport.status === 503 && noModuleExport.body?.error?.code === 'dxf-module-missing',
    '没有内核时导出 503 dxf-module-missing',
    String(noModuleExport.status),
  )
  expect(
    /DXF_MODULE/.test(noModuleExport.body?.error?.message ?? '') &&
      /draft_io\.js/.test(noModuleExport.body?.error?.message ?? ''),
    '503 文案给出构建 / 配置步骤',
  )
  await stopServer(noModuleServer)

  // ── 8. 浏览器控制台 / 网络 ─────────────────────────────────
  const unexpectedConsole = consoleErrors.filter(
    // 最后一步"空模型导出"预期 422；浏览器会把 4xx 资源记为 console error，一并排除。
    (text) => !/favicon|net::ERR_|status of 422/.test(text),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.join(' | ').slice(0, 400))
  // 唯一预期内的 4xx：空模型导出 422。
  const unexpectedHttp = httpErrors.filter(
    (line) => !/422 .*\/api\/struct\/export-dxf/.test(line),
  )
  expect(unexpectedHttp.length === 0, '页面无意外 4xx/5xx（空模型导出的 422 已预期）', unexpectedHttp.join(' | ').slice(0, 400))

} catch (error) {
  exitCode = 1
  note(`FAIL 验收中断：${error instanceof Error ? error.message : String(error)}`)
  if (error instanceof Error && error.stack !== undefined) note(error.stack)
} finally {
  const failed = checks.filter((check) => !check.pass)
  note('')
  note(`汇总：${checks.length - failed.length}/${checks.length} 通过`)
  for (const check of failed) note(`FAILED：${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  if (serverLines.length > 0) {
    note('')
    note('服务端日志（末尾 40 行）：')
    for (const line of serverLines.slice(-40)) note(line)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await browser?.close()
  } catch {
    // 浏览器已关闭
  }
  for (const child of children) await stopServer(child)
  if (failed.length > 0 || exitCode !== 0) process.exitCode = 1
}
