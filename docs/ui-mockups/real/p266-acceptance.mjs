/**
 * P266 真机验收：**Polysurface P3 面级编辑**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p266-acceptance.mjs
 *
 * 自起演示服务（端口 5400，隔离 /tmp/p266-*，BIO_PROFILE=arch-scheme）：
 *  ① 内核：`/extract-faces` 多面提取（缝成壳，不是 N 张孤面）、`/split` 一次
 *     restore 出全部组；重叠/越界/空组 400 且不进内核；
 *  ② S4 复用：以多重曲面 B-Rep 字节作链底（`brep` 步骤）做 offset / shell；
 *     链首约束、坏 base64 在参数层 400；
 *  ③ 文档：polysurface 落 `editHistory`；surface-spec 把多重曲面解析成
 *     `brep` 底；`offset-surface` 可引用多重曲面；`polysurfaces/recapture`
 *     一条 undo、坏快照 422、几何字段 patch 仍 400；
 *  ④ 客户端 / C3：Split 按面 / 按边（真实鼠标点面 + 子选择）、原对象同事务
 *     删除、结果带 editHistory、一条 undo；Rebuild 一条 undo 且多选拒绝；
 *     FilletEdge / BlendEdge / Untrim（面级）能力阻塞、能力表真实；
 *     ExtractSrf / Explode 回归（结果同样记录 editHistory）；
 *  ⑤ 0 pageerror / 0 非预期 console error / 0 原生 dialog。
 *
 * P302/P309 迁移（只改验收口径，不放宽产品断言）：
 *  - 提示行 chips 的 data-role 从 `command-prompt-chip` 改为 `command-chip`
 *    （P302 把提示/选项合并到 dock 右侧「提示/选项」栏）；
 *  - 提示/选项/输入只在底部 dock 的「命令」标签里。P309 起选择命令进入
 *    awaitSelection 会自动切到该标签；脚本先切到 AI 标签再启动命令，断言
 *    「命令」标签被自动打开、输入框可见，然后点 chips 完成/取消；
 *  - P266 首段为验证删除保护保留了 `offset-surface` 引用者（z=0.5，正好盖住
 *    基准面）。P301 选择优先级（面/偏移面同级、按距离近者赢）会把点击判给
 *    偏移面而不是多重曲面——这不是子对象拾取回归（下方会先断言隐藏引用者后
 *    底层多重曲面成为拾取目标，再用真实鼠标点面）。脚本按真实用户做法先隐藏
 *    引用者：引用关系仍在，删除保护断言不变；
 *  - 面/边子对象都用真实鼠标点选；完成/取消用 `command-chip` 驱动，Enter 仍
 *    覆盖一次（两条提交路径都验）。
 *
 * 断言 ≥ 25。日志写 p266-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P266_PORT ?? 5400)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p266-arch-data'
const WORKSPACE_DIR = '/tmp/p266-arch-workspace'
const LOG_PATH = resolve(HERE, 'p266-verify-log.txt')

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘 / 请求在途。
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

function portInUse(port) {
  return new Promise((resolveInUse) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolveInUse(true)
    })
    socket.once('error', () => resolveInUse(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolveInUse(false)
    })
  })
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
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

const SQUARE_A = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 4, 0],
  [0, 4, 0],
]
const SQUARE_B = [
  [4, 0, 0],
  [8, 0, 0],
  [8, 4, 0],
  [4, 4, 0],
]

let browser = null
let page = null
let fatal = null
let server = null
let polysurfaceId = null
let secondPolysurfaceId = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  if (await portInUse(PORT)) {
    throw new Error(`端口 ${PORT} 已被占用；请先停止旧演示服务或设置 BIO_P266_PORT`)
  }
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')
  const warm = await getJson('/api/solid/status')
  expect(warm.status === 200 && warm.json?.backend === 'wasm', 'wasm 内核预热成功')

  /* ───────── ① 内核：多面提取 / 一次 restore 分割 ───────── */
  const chain = await postJson('/api/solid/brep/chain', {
    steps: [
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_A } },
      { type: 'surface', spec: { kind: 'planar', points: SQUARE_B } },
      { type: 'sew', sourceCount: 2 },
    ],
  })
  expect(chain.status === 200, 'chain(2 面 + sew) 内核成功', String(chain.status))
  const brepId = chain.json?.result?.brepId
  const snapshot = await postJson('/api/solid/brep/snapshot', { brepId })
  expect(snapshot.status === 200, 'snapshot(brepId) 200', String(snapshot.status))
  const snap = snapshot.json ?? {}
  expect(
    Array.isArray(snap.topology?.faces) && snap.topology.faces.length === 2,
    '快照 2 张面',
    String(snap.topology?.faces?.length),
  )

  // 多面提取：一组面缝成一个壳（共边合并 → 面数 1、边折线仍真实）。
  const extractedFaces = await postJson('/api/solid/brep/extract-faces', {
    bytesBase64: snap.brepBase64,
    faceIds: [0, 1],
  })
  expect(extractedFaces.status === 200, 'extract-faces(0,1) 200', String(extractedFaces.status))
  expect(
    extractedFaces.json?.topology?.faces?.length === 2,
    '多面提取得到 2 张面（缝成一块，不是两张孤面）',
    String(extractedFaces.json?.topology?.faces?.length),
  )
  expect(
    Math.abs((extractedFaces.json?.area ?? 0) - 32) < 1e-9,
    '多面提取面积 = 32',
    String(extractedFaces.json?.area),
  )
  const badFaceIds = await postJson('/api/solid/brep/extract-faces', {
    bytesBase64: snap.brepBase64,
    faceIds: [5],
  })
  expect(badFaceIds.status === 400, 'extract-faces 越界面号 → 400', String(badFaceIds.status))

  // 一次 restore 分割成两组。
  const splitKernel = await postJson('/api/solid/brep/split', {
    bytesBase64: snap.brepBase64,
    faceGroups: [[0], [1]],
  })
  expect(splitKernel.status === 200, 'split(2 组) 200', String(splitKernel.status))
  const kernelParts = splitKernel.json?.parts
  expect(Array.isArray(kernelParts) && kernelParts.length === 2, 'split 返回 2 块', String(kernelParts?.length))
  expect(
    kernelParts.every((part) => part.snapshot?.topology?.faces?.length === 1),
    '每块 1 张面',
  )
  expect(
    Math.abs((kernelParts[0]?.snapshot?.area ?? 0) - 16) < 1e-9 &&
      Math.abs((kernelParts[1]?.snapshot?.area ?? 0) - 16) < 1e-9,
    '每块面积 16',
    JSON.stringify(kernelParts.map((part) => part.snapshot?.area)),
  )
  const overlapGroups = await postJson('/api/solid/brep/split', {
    bytesBase64: snap.brepBase64,
    faceGroups: [[0, 1], [1]],
  })
  expect(overlapGroups.status === 400, 'split 组重叠 → 400', String(overlapGroups.status))
  const emptyGroups = await postJson('/api/solid/brep/split', {
    bytesBase64: snap.brepBase64,
    faceGroups: [],
  })
  expect(emptyGroups.status === 400, 'split 空组 → 400', String(emptyGroups.status))

  /* ───────── ② S4 复用：多重曲面 B-Rep 作链底（brep 步骤） ───────── */
  const offsetChain = await postJson('/api/solid/brep/chain', {
    steps: [{ type: 'brep', bytesBase64: snap.brepBase64 }, { type: 'offset', distance: 0.5 }],
  })
  expect(offsetChain.status === 200, 'brep 底 + offset 200（多面偏移）', String(offsetChain.status))
  expect(
    Math.abs((offsetChain.json?.result?.area ?? 0) - 32) < 1e-9,
    '多面偏移面积仍 32',
    String(offsetChain.json?.result?.area),
  )
  expect(
    Math.abs((offsetChain.json?.result?.bounds?.max?.[2] ?? 0) - 0.5) < 1e-9,
    '偏移后 z = 0.5',
    JSON.stringify(offsetChain.json?.result?.bounds),
  )
  const shellChain = await postJson('/api/solid/brep/chain', {
    steps: [{ type: 'brep', bytesBase64: snap.brepBase64 }, { type: 'shell', thickness: 0.1 }],
  })
  expect(shellChain.status === 200, 'brep 底 + shell 200（多面加厚）', String(shellChain.status))
  expect(
    Math.abs((shellChain.json?.result?.volume ?? 0) - 3.2) < 1e-6,
    '多面壳体积 = 32 × 0.1 = 3.2',
    String(shellChain.json?.result?.volume),
  )
  const badOrder = await postJson('/api/solid/brep/chain', {
    steps: [{ type: 'brep', bytesBase64: snap.brepBase64 }],
  })
  expect(badOrder.status === 400, 'brep 底但没有产生新结果的步骤 → 400', String(badOrder.status))
  const badBrepBase64 = await postJson('/api/solid/brep/chain', {
    steps: [{ type: 'brep', bytesBase64: '***' }, { type: 'offset', distance: 0.5 }],
  })
  expect(badBrepBase64.status === 400, 'brep 步骤坏 base64 → 400', String(badBrepBase64.status))
  await postJson('/api/solid/brep/dispose', { brepId })

  /* ───────── ③ 文档：editHistory / brep 链底 / recapture ───────── */
  const created = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: snap.brepBase64,
    topology: snap.topology,
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
    editHistory: [{ op: 'extract', sourceId: 'sf-9' }],
    style: { name: 'P266 基准面' },
  })
  expect(created.status === 200, '写 polysurface 文档对象（带 editHistory）200', String(created.status))
  polysurfaceId = created.json?.id
  const createdObject = (created.json?.document?.objects ?? []).find(
    (object) => object.id === polysurfaceId,
  )
  expect(
    Array.isArray(createdObject?.editHistory) && createdObject.editHistory[0]?.op === 'extract',
    '文档保存 editHistory',
    JSON.stringify(createdObject?.editHistory),
  )

  const spec = await getJson(`/api/geo/surface-spec?objectId=${polysurfaceId}`)
  expect(spec.status === 200, 'surface-spec(多重曲面) 200', String(spec.status))
  expect(
    Array.isArray(spec.json?.steps) &&
      spec.json.steps.length === 1 &&
      spec.json.steps[0]?.type === 'brep',
    'surface-spec 以 brep 底步骤返回（可作 S4 链底）',
    JSON.stringify(spec.json?.steps),
  )
  const offsetDoc = await postJson('/api/geo/objects', {
    kind: 'offset-surface',
    source: polysurfaceId,
    distance: 0.5,
  })
  expect(offsetDoc.status === 200, 'offset-surface 可引用多重曲面（多面偏移落历史对象）', String(offsetDoc.status))
  const offsetDocId = offsetDoc.json?.id
  const offsetSpec = await getJson(`/api/geo/surface-spec?objectId=${offsetDoc.json?.id}`)
  expect(
    Array.isArray(offsetSpec.json?.steps) &&
      offsetSpec.json.steps[0]?.type === 'brep' &&
      offsetSpec.json.steps[1]?.type === 'offset',
    'offset-surface 的链是 brep 底 + offset',
    JSON.stringify(offsetSpec.json?.steps),
  )

  // recapture：一条 undo，标签「重建多重曲面」，几何/拓扑/网格整体替换。
  const beforeRecaptureDepth = (await getJson('/api/geo/state')).json?.history?.depth ?? 0
  const rebuilt = await postJson('/api/geo/polysurfaces/recapture', {
    id: polysurfaceId,
    brepBase64: snap.brepBase64,
    topology: {
      solid: false,
      faces: snap.topology.faces.map((face) => ({ area: face.area, triangleCount: face.triangleCount })),
      edges: snap.topology.edges,
    },
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
  })
  expect(rebuilt.status === 200, 'polysurfaces/recapture 200', String(rebuilt.status))
  expect(
    (rebuilt.json?.history?.depth ?? -1) === beforeRecaptureDepth + 1,
    'recapture 一条 undo',
    String(rebuilt.json?.history?.depth),
  )
  expect(
    rebuilt.json?.history?.undoLabel === '重建多重曲面',
    'recapture undo 标签 = 重建多重曲面',
    String(rebuilt.json?.history?.undoLabel),
  )
  const badRecapture = await postJson('/api/geo/polysurfaces/recapture', {
    id: polysurfaceId,
    brepBase64: snap.brepBase64,
    topology: {
      solid: false,
      faces: snap.topology.faces.map(() => ({ area: 16, triangleCount: 1 })),
      edges: snap.topology.edges,
    },
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
  })
  expect(badRecapture.status === 422, 'recapture 面/三角计数不一致 → 422', String(badRecapture.status))
  expect(
    Array.isArray(badRecapture.json?.error?.issues) &&
      badRecapture.json.error.issues.some((issue) => issue.code === 'geo-polysurface-invalid'),
    'recapture 422 issues 带 geo-polysurface-invalid',
  )
  const unknownRecaptureField = await postJson('/api/geo/polysurfaces/recapture', {
    id: polysurfaceId,
    brepBase64: snap.brepBase64,
    extra: 1,
  })
  expect(unknownRecaptureField.status === 400, 'recapture 未知字段 → 400', String(unknownRecaptureField.status))
  const point = await postJson('/api/geo/objects', { kind: 'point', point: [0, 0, 0] })
  const pointRecapture = await postJson('/api/geo/polysurfaces/recapture', {
    id: point.json?.id,
    brepBase64: snap.brepBase64,
    topology: { solid: false, faces: [{ area: 1 }], edges: [] },
    mesh: snap.mesh,
    area: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    valid: true,
  })
  expect(pointRecapture.status === 400, 'recapture 非多重曲面 → 400', String(pointRecapture.status))
  const geometryPatch = await postJson('/api/geo/update', {
    id: polysurfaceId,
    patch: { brepBase64: 'AAAA' },
  })
  expect(geometryPatch.status === 400, 'patch 几何字段仍 400（只有 recapture 可写几何）', String(geometryPatch.status))
  const saved = await postJson('/api/geo/save', {})
  expect(saved.status === 200, '保存 arch-geo.json 200', String(saved.status))
  const opened = await postJson('/api/geo/open', {})
  const reopened = (opened.json?.document?.objects ?? []).find(
    (object) => object.id === polysurfaceId,
  )
  expect(
    Array.isArray(reopened?.editHistory) && reopened.editHistory[0]?.op === 'extract',
    '重开后 editHistory 保留',
    JSON.stringify(reopened?.editHistory),
  )

  // 第二个多重曲面：给「重建多选拒绝」用。
  const createdSecond = await postJson('/api/geo/objects', {
    kind: 'polysurface',
    sources: [],
    brepBase64: snap.brepBase64,
    topology: snap.topology,
    mesh: snap.mesh,
    area: snap.area,
    bounds: snap.bounds,
    valid: snap.valid,
    style: { name: 'P266 第二面' },
  })
  expect(createdSecond.status === 200, '第二个多重曲面创建成功', String(createdSecond.status))
  secondPolysurfaceId = createdSecond.json?.id

  /* ───────── ④ 客户端 / C3 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text() })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialogEvent) => {
    nativeDialogs.push(dialogEvent.type())
    await dialogEvent.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  const geoState = () => api(() => window.__cad3dGeo.state())
  const objectsOf = async () => (await geoState()).document.objects
  const subObject = () => api(() => window.__cad3dGeo.subObject())
  const commandSession = () => api(() => window.__cad3dGeo.commandSession())
  const historyDepth = async () => (await geoState()).history.depth
  const toasts = () =>
    api(() => [...document.querySelectorAll('.bio-toast')].map((toast) => toast.textContent).join(' / '))
  const clearToasts = () =>
    api(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const surfaceTab = page.locator('.bio-shell-ribbon-tab').filter({ hasText: '曲面' })
  const openSurfaceTab = async () => {
    await surfaceTab.first().click()
    await wait(250)
  }
  const ribbonButton = (commandId) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
  const commandState = async (commandId) => {
    await openSurfaceTab()
    const button = ribbonButton(commandId).first()
    if ((await button.count()) === 0) return null
    return {
      disabled: (await button.getAttribute('aria-disabled')) === 'true',
      title: (await button.getAttribute('title')) ?? '',
      visible: await button.isVisible(),
    }
  }
  const clickCommand = async (commandId) => {
    await openSurfaceTab()
    await ribbonButton(commandId).first().click()
    await wait(300)
  }
  const commandInput = page.locator('[data-role="cad3d-commandline"]')
  const commandDockButton = page.locator('.bio-dock-tab[data-dock-tab="command"]')
  const aiDockButton = page.locator('.bio-dock-tab[data-dock-tab="ai"]')
  /**
   * 底部共享 dock 默认可能停在 AI 标签（AI 面板初始化会 activate 自己的标签）。
   * P302 起提示/选项/输入都在「命令」标签里：先切过去，再点 chips / 按 Enter。
   */
  const activateCommandDock = async () => {
    if ((await commandInput.isVisible()) === true) return true
    if ((await commandDockButton.count()) === 0) return false
    await commandDockButton.first().click()
    await wait(200)
    return (await commandInput.isVisible()) === true
  }
  const promptChips = () => page.locator('[data-role="command-chip"]').allInnerTexts()
  const clickChip = async (text) => {
    const chip = page
      .locator('[data-role="command-chip"]')
      .filter({ hasText: text })
      .first()
    await chip.click()
    await wait(400)
  }
  const submitSelection = async () => {
    // 与真实用户一致：先让「命令」标签可见，再在输入框里按 Enter 完成选择。
    await activateCommandDock()
    if ((await commandInput.isVisible()) === true) {
      await commandInput.click()
      await page.keyboard.press('Enter')
      return
    }
    await page.keyboard.press('Enter')
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await api(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  await waitUntil(async () => (await objectsOf()).some((object) => object.id === polysurfaceId), '客户端同步多重曲面')
  expect(true, '客户端显示多重曲面')
  // P302：底部 dock 默认停在 AI 标签；「命令」标签里的提示/选项/输入才是
  // 选择命令的交互面。先确认两个标签都存在，后面用它验证自动切换。
  expect(
    (await commandDockButton.count()) > 0 && (await aiDockButton.count()) > 0,
    '底部 dock 有「命令」「AI」两个标签',
  )

  /* 能力表：P266 三项 native-only 且当前不可用 */
  const capabilityStatus = await getJson('/api/solid/status')
  const features = Array.isArray(capabilityStatus.json?.features) ? capabilityStatus.json.features : []
  for (const feature of ['brepFillet', 'brepBlend', 'brepUntrim']) {
    const entry = features.find((item) => item.feature === feature)
    expect(
      entry !== undefined && entry.nativeOnly === true && entry.available === false,
      `能力表 ${feature} = native-only 且当前不可用`,
      JSON.stringify(entry),
    )
  }

  /* 能力阻塞命令：功能区显示且禁用，标题带能力名 */
  for (const [commandId, token] of [
    ['cad3d.surface.fillet-edge', 'brepFillet'],
    ['cad3d.surface.blend-edge', 'brepBlend'],
    ['cad3d.surface.untrim-face', 'brepUntrim'],
  ]) {
    const state = await commandState(commandId)
    expect(state !== null && state.visible, `功能区显示 ${commandId}`)
    expect(
      state !== null && state.disabled === true && state.title.includes(token),
      `${commandId} 明确禁用并说明 ${token}`,
      JSON.stringify(state),
    )
  }

  /* Split（按面）：无选择 → awaitSelection 子对象面通道 → 点面 → Enter */
  // 引用者 offset-surface 在 z=0.5，正好盖住基准面：P301 的拾取优先级把点击
  // 判给它（面/偏移面同级、距离近者赢），而 Split 只接受多重曲面子对象。
  // 真实用户做法是先把挡住的引用者隐藏（引用关系不变，删除保护仍会拦下）。
  if ((await aiDockButton.count()) > 0) {
    await aiDockButton.first().click()
    await wait(200)
  }
  expect(
    (await commandInput.isVisible()) !== true,
    '先切到 AI 标签：选择提示/输入此时不可见（P302 dock 语义）',
  )
  await waitUntil(
    async () => (await objectsOf()).some((object) => object.id === offsetDocId),
    '客户端同步 offset-surface 引用者',
  )
  await api((id) => {
    const geo = window.__cad3dGeo
    geo.selectMany([id])
    geo.hideSelected()
  }, offsetDocId)
  await waitUntil(async () => {
    const hidden = await api(() => window.__cad3dGeo.visibility().hiddenIds)
    return hidden.includes(offsetDocId)
  }, '隐藏 offset-surface 引用者')
  await api(() => {
    const geo = window.__cad3dGeo
    geo.selectNone()
    geo.clearSubSelection()
    geo.setSubObjectMode(false)
  })
  const faceScreen = await api(() => window.__cad3dGeo.projectPoint([2, 2, 0]))
  expect(faceScreen !== null, '面中心可投影到屏幕', JSON.stringify(faceScreen))
  const exposedHit = await api(({ x, y }) => window.__cad3dGeo.pickAt(x, y), faceScreen)
  expect(
    exposedHit?.id === polysurfaceId,
    '隐藏引用者后点击目标回到多重曲面（证明不是面/边子对象拾取回归）',
    JSON.stringify(exposedHit),
  )
  const beforeSplitCount = (await objectsOf()).length
  const beforeSplitDepth = await historyDepth()
  await api(() => {
    const geo = window.__cad3dGeo
    geo.clearSubSelection()
    geo.setSubObjectMode(false)
    geo.selectMany([])
  })
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  const splitStarted = await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, 'Split 进入选择阶段')
  expect(
    splitStarted.subKinds.includes('poly-face') && splitStarted.subKinds.includes('poly-edge'),
    'Split 选择阶段同时接受面/边',
    JSON.stringify(splitStarted.subKinds),
  )
  expect(
    (await commandInput.isVisible()) === true,
    '启动选择命令自动切回「命令」标签（提示/选项/输入可见）',
  )
  const chips = await promptChips()
  expect(
    ['面', '边', '完成 Enter', '取消 Esc'].every((label) => chips.some((chip) => chip.includes(label))),
    '提示/选项栏有面/边/完成/取消 chips',
    JSON.stringify(chips),
  )
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const picked = await commandSession()
  expect(
    picked.subCount === 1 &&
      picked.subSelections[0].kind === 'poly-face' &&
      picked.subSelections[0].objectId === polysurfaceId,
    '选择阶段真实鼠标点中 1 张面',
    JSON.stringify(picked.subSelections),
  )
  // 先验「失败保留」：sf-1 还被 offset-surface 引用 → 删除保护拦下，零写入。
  await submitSelection()
  await waitUntil(
    async () => /不能被删除|仍被 .* 引用|引用/.test(await toasts()),
    'Split 被删除保护拦下并播报原因',
  )
  expect(
    (await objectsOf()).length === beforeSplitCount &&
      (await objectsOf()).some((object) => object.id === polysurfaceId) &&
      (await objectsOf()).some((object) => object.id === offsetDocId) &&
      (await historyDepth()) === beforeSplitDepth,
    'Split 被引用时失败保留（原对象/引用者/对象数/历史都不变）',
    `${(await objectsOf()).length} / ${await historyDepth()}`,
  )

  // 删掉引用者后重试：先走 API 清理，再让客户端重新同步。
  const removedOffset = await postJson('/api/geo/delete', { id: offsetDocId })
  expect(removedOffset.status === 200, '删除 offset-surface 后原对象不再被引用', String(removedOffset.status))
  await api(() => window.__cad3dGeo.session.load())
  await waitUntil(
    async () => !(await objectsOf()).some((object) => object.id === offsetDocId),
    '客户端同步删除 offset-surface',
  )
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(false)
    geo.clearSubSelection()
    geo.selectMany([])
  })
  await clearToasts()
  const baseCount = (await objectsOf()).length
  const baseDepth = await historyDepth()
  await clickCommand('cad3d.surface.split')
  await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, 'Split 重新进入选择阶段')
  expect(
    (await commandInput.isVisible()) === true,
    '再次进入选择阶段「命令」标签仍可见',
  )
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const retriedPick = await commandSession()
  expect(
    retriedPick.subCount === 1 && retriedPick.subSelections[0].kind === 'poly-face',
    '重试时再次点中 1 张面',
    JSON.stringify(retriedPick.subSelections),
  )
  // 第二条提交路径：点「完成 Enter」chip（第一条用输入框 Enter）。
  await clickChip('完成')
  await waitUntil(
    async () =>
      (await objectsOf()).length === baseCount + 1 &&
      !(await objectsOf()).some((object) => object.id === polysurfaceId),
    'Split 写入 2 个面块并删除原对象',
  )
  const splitObjects = (await objectsOf()).filter(
    (object) => object.kind === 'polysurface' && object.id !== secondPolysurfaceId,
  )
  expect(splitObjects.length === 2, '按面分割得到 2 个对象', String(splitObjects.length))
  expect(
    splitObjects.every((object) => object.topology?.faces?.length === 1),
    '每个分割对象 1 张面',
  )
  expect(
    splitObjects.every(
      (object) =>
        Array.isArray(object.editHistory) &&
        object.editHistory[0]?.op === 'split' &&
        object.editHistory[0]?.sourceId === polysurfaceId,
    ),
    '分割结果记录 editHistory(sourceId=原对象)',
    JSON.stringify(splitObjects.map((object) => object.editHistory)),
  )
  expect(
    splitObjects.every((object) => (object.sources ?? []).length === 0),
    '分割结果不带 sources（同事务删除原对象）',
  )
  expect((await historyDepth()) === baseDepth + 1, 'Split 一条 undo', `${await historyDepth()} / base ${baseDepth}`)
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () =>
      (await objectsOf()).length === baseCount &&
      (await objectsOf()).some((object) => object.id === polysurfaceId),
    '撤销 Split 恢复原多重曲面',
  )
  expect(true, '撤销后原对象与对象数恢复')

  /* 取消 Esc chip：点中面后取消，零写入（chips 的第二条出口） */
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(false)
    geo.clearSubSelection()
    geo.selectMany([])
  })
  const beforeCancelDepth = await historyDepth()
  const beforeCancelCount = (await objectsOf()).length
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, '取消用例：Split 进入选择阶段')
  await page.mouse.move(faceScreen.x, faceScreen.y, { steps: 4 })
  await page.mouse.click(faceScreen.x, faceScreen.y)
  await wait(400)
  const cancelPick = await commandSession()
  expect(
    cancelPick.subCount === 1 && cancelPick.subSelections[0].kind === 'poly-face',
    '取消前已点中 1 张面',
    JSON.stringify(cancelPick.subSelections),
  )
  await clickChip('取消')
  await waitUntil(async () => (await commandSession())?.active !== true, '取消 Esc 退出选择阶段')
  expect(
    (await historyDepth()) === beforeCancelDepth &&
      (await objectsOf()).length === beforeCancelCount &&
      (await objectsOf()).some((object) => object.id === polysurfaceId),
    '取消 Esc 零写入（对象数/历史/原对象都不变）',
    `${(await objectsOf()).length} / ${await historyDepth()}`,
  )

  /* Split（按边）：选中共边 → 连通分量分成两块 */
  const commonEdge = await api(() => {
    const object = window.__cad3dGeo
      .state()
      .document.objects.find((item) => item.kind === 'polysurface')
    const edges = object?.topology?.edges ?? []
    const index = edges.findIndex((edge) => (edge.faceIndices ?? []).length === 2)
    return index >= 0 ? { objectId: object.id, edgeIndex: index } : null
  })
  expect(commonEdge !== null, '找到两面共边（按边分割的输入）', JSON.stringify(commonEdge))
  const commonEdgePoint = await api((edge) => {
    const object = window.__cad3dGeo
      .state()
      .document.objects.find((item) => item.id === edge.objectId)
    const points = object?.topology?.edges?.[edge.edgeIndex]?.points
    if (!Array.isArray(points) || points.length < 2) return null
    // 取折线中间一段的段中点：端点会落在两条边/两个面上，拾取可能选中相邻
    // 边；段中点才是这条共边本身。
    const segment = Math.max(0, Math.min(points.length - 2, Math.floor((points.length - 1) / 2)))
    const a = points[segment]
    const b = points[segment + 1]
    if (!Array.isArray(a) || !Array.isArray(b)) return null
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  }, commonEdge)
  expect(commonEdgePoint !== null, '共边上可取到世界坐标（真实鼠标点边输入）', JSON.stringify(commonEdgePoint))
  const beforeEdgeSplitCount = (await objectsOf()).length
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(false)
    geo.clearSubSelection()
    geo.selectMany([])
  })
  await clearToasts()
  await clickCommand('cad3d.surface.split')
  await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : 0
  }, '按边分割进入选择阶段')
  await clickChip('边')
  const edgeScreen = await api((point) => window.__cad3dGeo.projectPoint(point), commonEdgePoint)
  expect(edgeScreen !== null, '共边可投影到屏幕', JSON.stringify(edgeScreen))
  await page.mouse.move(edgeScreen.x, edgeScreen.y, { steps: 4 })
  await page.mouse.click(edgeScreen.x, edgeScreen.y)
  await wait(400)
  const edgePicked = await commandSession()
  expect(
    edgePicked.subCount === 1 && edgePicked.subSelections[0].kind === 'poly-edge',
    '选择阶段真实鼠标点中 1 条边',
    JSON.stringify(edgePicked.subSelections),
  )
  await clickChip('完成')
  await waitUntil(
    async () => (await objectsOf()).length === beforeEdgeSplitCount + 1,
    '按边分割把对象拆成两块',
  )
  const edgeSplitObjects = (await objectsOf()).filter(
    (object) => object.kind === 'polysurface' && object.id !== secondPolysurfaceId,
  )
  expect(edgeSplitObjects.length === 2, '按边分割得到 2 个对象', String(edgeSplitObjects.length))
  expect(
    splitObjects.length === 2 &&
      edgeSplitObjects.every((object) => (object.editHistory?.[0]?.op ?? '') === 'split'),
    '按边分割结果同样带 editHistory',
  )
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () => (await objectsOf()).length === beforeEdgeSplitCount,
    '撤销按边分割',
  )

  /* Rebuild：一条 undo；多选拒绝 */
  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(false)
    geo.clearSubSelection()
    geo.selectMany(['__TARGET__'])
  })
  await api((id) => window.__cad3dGeo.selectMany([id]), polysurfaceId)
  await wait(300)
  const beforeRebuildDepth = await historyDepth()
  await clearToasts()
  await clickCommand('cad3d.surface.polysurface-rebuild')
  await waitUntil(async () => (await historyDepth()) === beforeRebuildDepth + 1, 'Rebuild 写入一条 undo')
  expect(/重建/.test(await toasts()), 'Rebuild 播报重建结果', await toasts())
  const rebuiltObject = (await objectsOf()).find((object) => object.id === polysurfaceId)
  expect(
    Math.abs((rebuiltObject?.area ?? 0) - 32) < 1e-9,
    '重建后面积不变（刷新几何而不是改设计）',
    String(rebuiltObject?.area),
  )
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await historyDepth()) === beforeRebuildDepth, '撤销 Rebuild')

  await api(
    (ids) => window.__cad3dGeo.selectMany(ids),
    [polysurfaceId, secondPolysurfaceId],
  )
  await wait(300)
  const beforeRefuseDepth = await historyDepth()
  const beforeRefuseCount = (await objectsOf()).length
  await clearToasts()
  await clickCommand('cad3d.surface.polysurface-rebuild')
  await waitUntil(async () => /只处理 1 个多重曲面/.test(await toasts()), 'Rebuild 多选被拒并播报原因')
  expect(
    (await historyDepth()) === beforeRefuseDepth && (await objectsOf()).length === beforeRefuseCount,
    'Rebuild 多选拒绝 = 零写入',
  )

  /* ExtractSrf / Explode 回归：结果同样记 editHistory（P261 能力不变） */
  await api(() => {
    const geo = window.__cad3dGeo
    geo.selectMany([])
    geo.setSubObjectMode(true)
    geo.setSubMode('face')
    geo.setMeshSubSelections([{ objectId: window.__cad3dGeo.state().document.objects.find((item) => item.id.startsWith('sf-') && item.kind === 'polysurface').id, kind: 'poly-face', faceIndex: 0 }])
  })
  const beforeExtractCount = (await objectsOf()).length
  await clearToasts()
  await clickCommand('cad3d.surface.extract-face')
  await waitUntil(async () => (await objectsOf()).length === beforeExtractCount + 1, 'ExtractSrf 新增 1 个对象')
  const extractedObject = (await objectsOf()).find(
    (object) =>
      object.kind === 'polysurface' &&
      object.id !== polysurfaceId &&
      object.id !== secondPolysurfaceId &&
      (object.editHistory?.[0]?.op ?? '') === 'extract',
  )
  expect(extractedObject !== undefined, 'ExtractSrf 结果记录 editHistory(op=extract)')
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectsOf()).length === beforeExtractCount, '撤销 ExtractSrf')

  await api(() => {
    const geo = window.__cad3dGeo
    geo.setSubObjectMode(false)
    geo.clearSubSelection()
    geo.selectMany([])
  })
  const beforeExplodeCount = (await objectsOf()).length
  const explodeTarget = await api(() => {
    const object = window.__cad3dGeo.state().document.objects.find((item) => item.kind === 'polysurface')
    return object?.id ?? null
  })
  await api((id) => window.__cad3dGeo.selectMany([id]), explodeTarget)
  await wait(300)
  await clearToasts()
  await clickCommand('cad3d.surface.explode')
  await waitUntil(
    async () => (await objectsOf()).length === beforeExplodeCount + 1,
    'Explode 删除原对象 + 新增 2 个面',
  )
  const exploded = (await objectsOf()).filter(
    (object) => object.kind === 'polysurface' && object.id !== secondPolysurfaceId,
  )
  expect(exploded.length === 2, '炸开后 2 个面对象', String(exploded.length))
  expect(
    exploded.every(
      (object) =>
        (object.sources ?? []).length === 0 &&
        (object.editHistory?.[0]?.op ?? '') === 'explode' &&
        (object.editHistory?.[0]?.sourceId ?? '') === explodeTarget,
    ),
    '炸开结果不带 sources 但保留 editHistory(sourceId)',
    JSON.stringify(exploded.map((object) => object.editHistory)),
  )
  await api(() => window.__cad3dGeo.session.undo())
  await waitUntil(
    async () =>
      (await objectsOf()).length === beforeExplodeCount &&
      (await objectsOf()).some((object) => object.id === explodeTarget),
    '撤销 Explode 恢复原多重曲面',
  )

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' / '))
  const unexpected = consoleErrors.filter((entry) => !entry.text.includes('Failed to load resource'))
  expect(unexpected.length === 0, '0 非预期 console error', JSON.stringify(unexpected.slice(0, 3)))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' / '))
  await page.screenshot({ path: '/tmp/p266-polysurface-p3.png' })
  note('截图 /tmp/p266-polysurface-p3.png')
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack : String(error)}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (!server.child.killed) server.child.kill('SIGKILL')
  }
  const pass = checks.filter((check) => check.pass).length
  note(`\nP266 验收：${pass}/${checks.length} PASS${fatal === null ? '' : '（有 FATAL）'}`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify({ checks, fatal: fatal === null ? null : String(fatal) }, null, 2)}\n`,
  )
  const failed = fatal !== null || pass !== checks.length
  // 演示服务的 stdout 管道会拖住事件循环；验收已落盘，强制结束进程。
  if (server !== null) {
    try {
      server.child.kill('SIGKILL')
      server.child.unref?.()
    } catch {
      // 已退出。
    }
  }
  process.exit(failed ? 1 : 0)
}
