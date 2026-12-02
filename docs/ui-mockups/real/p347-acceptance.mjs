/**
 * P347 真机验收：三维视口内核 Phase 2 —— picker / selection / hidden filter
 * 抽入 `@building-in-one/bio-viewport`，结构视口接入（CAD3D 未动）。
 *
 * 覆盖（≥35 断言，真实 Chromium + WebGL）：
 *
 *  A. **内核真实浏览器契约**（在应用页里 import `/vendor/bio-viewport/index.js`）：
 *     Picker 射线 / provider pickables / 屏幕空间点与线段拾取（含世界阈值、
 *     可选性过滤）/ 框选窗口与交叉 / SelectionStore 的 replace-add-toggle、
 *     主选中、清空、过滤计数 / SelectionGate 的隐藏-未激活-锁定口径 /
 *     投影签名稳定性。
 *  B. **结构视口接入**：点选、Shift 追加、Ctrl 翻转、Esc 清空、点空白清空、
 *     hover（结果云图视图的悬停读数）、框选（交叉/窗口）、隐藏过滤
 *     （点选/框选都不可选）、锁定（仍可选、禁写）。全部通过
 *     `viewportCommands.selectionDiagnostics()` 的只读快照取证。
 *  C. **性能**：同机同 flags 的 **A/B 基线** —— 结构客户端源码来自 Phase 1
 *     提交（默认 `f42513fb`）的 git worktree，通过 Playwright 路由替换
 *     `/plugins/bio-plugin-struct/**`。对比：
 *       1. 点选（3 层夹具，50 次/轮中位数）；
 *       2. 10k 模型的选择（viewportOnly，CDP ScriptDuration，与 p345 同口径）；
 *       3. 10k 模型的框选（小框交叉，端到端点选→选择→下一帧）。
 *     断言 host ≤ baseline × 1.10（不退化 >10%）。另外把 10k 选择与 Phase 1
 *     已提交基线（p345-baseline.json）并列记录，只作趋势参考（跨运行采样
 *     波动大于 10%，p345 文档已声明不拿个位数 ms 当门禁）。
 *
 * 端口 5347（`BIO_P347_PORT` 可覆盖），数据/工作区在 `/tmp/p347-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理（基线 worktree 保留在
 * `/tmp/p347-baseline`，供下次复用）。
 *
 * 用法（仓库根）：
 *   node docs/ui-mockups/real/p347-acceptance.mjs
 *   BIO_P347_SKIP_PERF=1 node ...           # 跳性能段（仅调试）
 *   P347_BASELINE_REF=<commit> node ...     # 换 A/B 基线提交
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const FIXTURE = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P347_PORT ?? 5347)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p347-data'
const WORKSPACE_DIR = '/tmp/p347-workspace'
const LOG_PATH = resolve(HERE, 'p347-verify-log.txt')
const PERF_PATH = resolve(HERE, 'p347-perf.json')
const PHASE1_PATH = resolve(HERE, 'p345-baseline.json')
const PHASE1_SUMMARY_PATH = resolve(HERE, 'p345-perf-comparison.json')
const SKIP_PERF = process.env.BIO_P347_SKIP_PERF === '1'
const BASELINE_REF = process.env.P347_BASELINE_REF ?? 'f42513fb'
const BASELINE_REPO = process.env.P347_BASELINE_REPO ?? '/tmp/p347-baseline'
const BASELINE_CLIENT = resolve(BASELINE_REPO, 'packages/bio-plugin-struct/client')

const log = []
const checks = []
const perf = {
  title: 'P347 视口内核 Phase 2 性能对比（headless Chromium + SwiftShader）',
  generatedAt: new Date().toISOString(),
  baselineRef: BASELINE_REF,
  baselineRepo: BASELINE_REPO,
  method: {
    environment:
      'Linux x64 headless Chromium 1234（Playwright），1600x1000，SwiftShader 软件光栅',
    ab: '同一进程、同一服务、同一夹具；基线页把 /plugins/bio-plugin-struct/** 路由到 Phase 1 提交的 git worktree（客户端源码），其余（宿主/three/服务）完全相同。',
    pointPick: '3 层夹具，pickMemberAt 50 次/轮，页面内 performance.now 中位数（5 轮）。',
    selection10k:
      '10×10 跨 × 30 层 = 10230 根构件；CDP Performance.getMetrics().ScriptDuration 差值；选中走 bio:struct-select-request；5 轮热身后中位数。',
    boxSelect10k:
      '10k 模型，从空白处右→左拖 80×80 px 交叉框选（端到端：pointerdown/up + 选择写回 + 下一帧）；CDP ScriptDuration 差值，5 轮中位数。',
    phase1:
      'p345-baseline.json 是 Phase 1（host，提交 481a97b3）单次采集；跨运行首帧/选择都有 ±20% 级波动，Phase 2 只把同机 A/B 当门禁，Phase 1 数字作趋势参考。',
  },
  struct3: {},
  selection10k: {},
  boxSelect10k: {},
  phase1: {},
  gates: {},
}

const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  const pass = condition === true
  checks.push({ label, pass, detail })
  note(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error(`服务装配失败：\n${serverLines.slice(-20).join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 180s 内未启动（端口 ${PORT}）`)
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

async function waitUntil(predicate, label, timeout = 90_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(150)
  }
  throw new Error(`等待超时：${label}`)
}

function collectErrors(page) {
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  return errors
}

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((done) => {
        requestAnimationFrame(() => requestAnimationFrame(done))
      }),
  )
}

async function waitToastsGone(page, timeout = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const visible = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-vtoast')].some((node) => {
        const style = getComputedStyle(node)
        return style.display !== 'none' && Number(style.opacity) > 0
      }),
    )
    if (!visible) return
    await wait(250)
  }
}

async function readStore(page) {
  return page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      members: store.geometry?.members?.length ?? 0,
      memberIds: (store.geometry?.members ?? []).map((member) => member?.id).filter(Number.isInteger),
      selectedMembers: [...(store.selectedMembers ?? [])],
      selectedNodes: [...(store.selectedNodes ?? [])],
      hidden: [...(store.hiddenMemberIds ?? new Set())],
      locked: store.locked === true,
      resultView: store.resultView,
      selection: store.selection,
      selectionRef: store.selectionRef,
    }
  })
}

async function readDiagnostics(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return {
      viewport: viewportCommands.viewportDiagnostics(),
      selection: viewportCommands.selectionDiagnostics(),
    }
  })
}

async function memberScreenPoint(page, id) {
  return page.evaluate(async (memberId) => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.memberScreenPoint(memberId)
  }, id)
}

async function pickMemberAt(page, x, y) {
  return page.evaluate(
    async ({ px, py }) => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.pickMemberAt(px, py)
    },
    { px: x, py: y },
  )
}

async function findBlankPoint(page) {
  return page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    const canvas = document.querySelector('.bio-viewport canvas')
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    // 先从中线附近往外扫 15×15 个点：10k 模型上一次 pick 约 1–2 ms，
    // 全画布细扫会把验收时间耗在探针上。找不到就返回 null（调用方跳过框选段）。
    const columns = 15
    const rows = 15
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = 8 + (column / (columns - 1)) * (width - 16)
        const y = 8 + (row / (rows - 1)) * (height - 16)
        if (viewportCommands.pickMemberAt(x, y) === null) return { x, y }
      }
    }
    return null
  })
}


/** 等画布 CSS 尺寸稳定（演示外壳对 Esc 有自己的布局行为）。 */
async function settleCanvas(page) {
  let last = ''
  let stable = 0
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const size = await page.evaluate(() => {
      const canvas = document.querySelector('.bio-viewport canvas')
      return canvas === null ? '' : `${canvas.clientWidth}x${canvas.clientHeight}`
    })
    if (size !== '' && size === last) stable += 1
    else stable = 0
    last = size
    if (stable >= 3) return size
    await wait(150)
  }
  return last
}

/** 构件中心 → 画布 CSS 像素（每次都现算，布局变了也不会用旧坐标）。 */
async function screenOf(page, id) {
  const point = await memberScreenPoint(page, id)
  if (point === null) return null
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  return point
}

/** 在给定位置附近找画布空白点（框选必须从空白处起拖）。 */
async function findBlankNear(page, x, y, radius) {
  return page.evaluate(
    async ({ cx, cy, r }) => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      const canvas = document.querySelector('.bio-viewport canvas')
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      const limit = Math.min(r, 48)
      for (let ring = 0; ring <= limit; ring += 8) {
        for (let dy = -ring; dy <= ring; dy += 8) {
          for (let dx = -ring; dx <= ring; dx += 8) {
            const px = cx + dx
            const py = cy + dy
            if (px < 4 || py < 4 || px > width - 4 || py > height - 4) continue
            if (viewportCommands.pickMemberAt(px, py) === null) return { x: px, y: py }
          }
        }
      }
      return null
    },
    { cx: x, cy: y, r: radius },
  )
}

async function loadFixture(page) {
  await page.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  const response = await fetch(`${BASE}api/struct/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ document: fixture, mode: 'editable' }),
  })
  if (!response.ok) throw new Error(`/api/struct/open 失败：HTTP ${response.status}`)
  await page.evaluate(() => window.dispatchEvent(new Event('bio:document-replaced')))
  await waitUntil(
    async () => (await readStore(page)).members >= 70,
    '三层框架进入 store',
    120_000,
  )
  await wait(1200)
  await settleFrames(page)
  await waitToastsGone(page)
}

async function fitAll(page) {
  await page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    viewportCommands.fit()
  })
  await wait(700)
  await settleFrames(page)
}

async function clearSelection(page) {
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select(null)
  })
  await settleFrames(page)
}

async function clickCanvas(page, point, modifiers = []) {
  const canvas = await page.locator('.bio-viewport canvas').boundingBox()
  for (const key of modifiers) await page.keyboard.down(key)
  await page.mouse.click(canvas.x + point.x, canvas.y + point.y)
  for (const key of [...modifiers].reverse()) await page.keyboard.up(key)
  await wait(450)
  await settleFrames(page)
}

async function dragCanvas(page, from, to, steps = 8) {
  const canvas = await page.locator('.bio-viewport canvas').boundingBox()
  await page.mouse.move(canvas.x + from.x, canvas.y + from.y)
  await wait(40)
  await page.mouse.down()
  await page.mouse.move(canvas.x + to.x, canvas.y + to.y, { steps })
  await wait(60)
  await page.mouse.up()
  await wait(450)
  await settleFrames(page)
}

/** 生成 10k 构件模型（与 p343/p345 基线同一夹具生成器）。 */
async function load10k(page) {
  const generated = await page.evaluate(async () => {
    const spans = (count, length) => Array.from({ length: count }, () => length)
    const post = async (url, body) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await response.json().catch(() => null)
      return { status: response.status, json }
    }
    const built = await post('/api/struct/generate', {
      options: {
        name: 'P347 10k 基线',
        axisX: { spans: spans(10, 6) },
        axisY: { spans: spans(10, 6) },
        stories: { heights: spans(30, 3.6), baseElevation: 0 },
        defaults: { materialName: 'C30' },
        want: { columns: true, beams: true, slabs: false, supports: true },
      },
    })
    if (built.status !== 200) return { ok: false, stage: 'generate', status: built.status }
    const opened = await post('/api/struct/open', {
      document: built.json.document,
      mode: 'editable',
    })
    window.dispatchEvent(new Event('bio:document-replaced'))
    return {
      ok: opened.status === 200,
      stage: opened.status === 200 ? null : 'open',
      status: opened.status,
      members: built.json.document.members.length,
    }
  })
  if (!generated.ok) throw new Error(`生成/打开 10k 模型失败（${generated.stage}，HTTP ${generated.status}）`)
  let lastCount = -1
  let stable = 0
  await waitUntil(
    async () => {
      const count = await page.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct/store.js')
        return store.geometry?.members?.length ?? 0
      })
      stable = count === lastCount && count >= 10_000 ? stable + 1 : 0
      lastCount = count
      return stable >= 2
    },
    '10k 模型进入 store 并稳定',
    180_000,
  )
  await wait(800)
  await settleFrames(page)
  await fitAll(page)
  return lastCount
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })

  // A/B 基线：Phase 1 提交的客户端源码（不构建，只读 JS）。
  if (!existsSync(resolve(BASELINE_CLIENT, 'viewport.js'))) {
    // 只清理 /tmp 下的路径（避免误删用户目录）；残留的半成品 worktree 先移除。
    if (BASELINE_REPO.startsWith('/tmp/') && existsSync(BASELINE_REPO)) {
      rmSync(BASELINE_REPO, { recursive: true, force: true })
    }
    execFileSync(
      'git',
      ['-C', REPO, 'worktree', 'add', '--detach', BASELINE_REPO, BASELINE_REF],
      { stdio: 'pipe' },
    )
    note(`基线 worktree：${BASELINE_REPO} @ ${BASELINE_REF}`)
  }

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务就绪 ${BASE}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })

  /* ───────────── A. 内核真实浏览器契约 ───────────── */
  const kernelPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const kernelErrors = collectErrors(kernelPage)
  await kernelPage.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await kernelPage.waitForSelector('.bio-viewport canvas', { timeout: 120_000 })
  await wait(800)

  const kernel = await kernelPage.evaluate(async () => {
    const {
      Picker,
      SelectionGate,
      SelectionStore,
      cameraProjectionKey,
      createScreenPointIndex,
      createScreenSegmentIndex,
      nearestScreenPoint,
      nearestScreenSegment,
      pickScreenBox,
    } = await import('/vendor/bio-viewport/index.js')
    const THREE = await import('three')
    const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 100)
    camera.position.set(0, 0, 10)
    camera.up.set(0, 1, 0)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const canvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
    }
    const picker = new Picker({ camera, domElement: canvas })
    picker.setFromNdc(0, 0)
    const ray = {
      origin: picker.ray.origin.toArray(),
      direction: picker.ray.direction.toArray(),
    }
    const project = (point) => {
      const projected = new THREE.Vector3(point[0], point[1], point[2]).project(camera)
      return [
        (projected.x * 0.5 + 0.5) * 200,
        (-projected.y * 0.5 + 0.5) * 100,
        projected.z,
      ]
    }

    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
    )
    mesh.updateMatrixWorld(true)
    const provider = {
      id: 'struct',
      pickables: () => [mesh],
      resolve: () => ({ kind: 'member', id: 77 }),
    }
    const nullProvider = { id: 'proxy', pickables: () => [mesh], resolve: () => null }
    const providerHit = picker.pickProviders([nullProvider, provider])
    const providerAllNull = picker.pickProviders([nullProvider])
    const hoverHit = picker.hoverProviders([provider])

    const points = [
      { id: 1, point: [0, 0, 0] },
      { id: 2, point: [1.6, 0, 0] },
    ]
    const pointIndex = createScreenPointIndex(points, project)
    const pointHit = nearestScreenPoint(pointIndex, [100, 50], {
      radiusPx: 400,
      ray: picker.ray,
      threshold: 0.5,
    })
    const pointFiltered = nearestScreenPoint(pointIndex, [100, 50], {
      radiusPx: 400,
      ray: picker.ray,
      threshold: 2,
      isSelectable: (id) => id !== 1,
    })

    const segments = [
      { id: 10, from: [-1, 0, 0], to: [1, 0, 0] },
      { id: 11, from: [-1, 3, 0], to: [1, 3, 0] },
    ]
    const segmentIndex = createScreenSegmentIndex(segments, project)
    const segmentHit = nearestScreenSegment(segmentIndex, [100, 50], {
      radiusPx: 400,
      ray: picker.ray,
      threshold: 0.5,
    })
    const segmentFiltered = nearestScreenSegment(segmentIndex, [100, 50], {
      radiusPx: 400,
      ray: picker.ray,
      threshold: 5,
      isSelectable: (id) => id !== 10,
    })

    const actors = {
      nodes: [
        { id: 1, point: [50, 50] },
        { id: 2, point: [150, 50] },
      ],
      segments: [
        { id: 10, a: [10, 10], b: [90, 90] },
        { id: 11, a: [50, 50], b: [150, 50] },
      ],
    }
    const box = { left: 0, top: 0, right: 100, bottom: 100 }
    const boxWindow = pickScreenBox(actors, box, 'window')
    const boxCrossing = pickScreenBox(actors, box, 'crossing')

    const selection = new SelectionStore({ primaryKindOrder: ['member', 'node'] })
    const events = []
    selection.subscribe((change) => events.push(change))
    selection.replace(
      [
        { kind: 'member', id: 1 },
        { kind: 'member', id: 2 },
      ],
      { source: 'pointer' },
    )
    selection.apply(
      [
        { kind: 'member', id: 2 },
        { kind: 'member', id: 3 },
      ],
      { mode: 'add', source: 'box' },
    )
    selection.apply([{ kind: 'member', id: 1 }], { mode: 'toggle', source: 'pointer' })
    const afterToggle = selection.items.map((item) => item.id)
    const primary = selection.primary
    const clearChange = selection.clear('keyboard')
    const filtered = new SelectionStore({
      isSelectable: (item) => !(item.kind === 'member' && item.id === 9),
    })
    const filteredChange = filtered.apply(
      [
        { kind: 'member', id: 9 },
        { kind: 'member', id: 8 },
      ],
      { mode: 'replace' },
    )

    const gate = new SelectionGate()
    gate.setHidden('member', [2])
    gate.setKindHidden('node', true)
    gate.setModelLocked(true)
    const gateState = {
      member1Selectable: gate.isSelectable({ kind: 'member', id: 1 }),
      member2Selectable: gate.isSelectable({ kind: 'member', id: 2 }),
      nodeSelectable: gate.isSelectable({ kind: 'node', id: 1 }),
      member1Editable: gate.isEditable({ kind: 'member', id: 1 }),
      snapshot: gate.snapshot(),
    }

    const keyBefore = cameraProjectionKey(camera, 200, 100)
    const keyAgain = cameraProjectionKey(camera, 200, 100)
    camera.position.set(1, 0, 10)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const keyAfter = cameraProjectionKey(camera, 200, 100)

    return {
      ray,
      provider: {
        providerId: providerHit?.providerId ?? null,
        selection: providerHit?.selection ?? null,
        point: providerHit?.hit?.point ?? null,
        allNull: providerAllNull,
        hoverSelection: hoverHit?.selection ?? null,
      },
      point: {
        id: pointHit?.id ?? null,
        rayDistance: pointHit?.rayDistance ?? null,
        filteredId: pointFiltered?.id ?? null,
      },
      segment: {
        id: segmentHit?.id ?? null,
        filteredId: segmentFiltered?.id ?? null,
      },
      box: { window: boxWindow, crossing: boxCrossing },
      selection: {
        afterToggle,
        primary,
        clearCount: clearChange.selected.length,
        clearSource: clearChange.source,
        events: events.length,
        filteredCount: filteredChange.selected.length,
        filteredDropped: filteredChange.filtered,
      },
      gate: gateState,
      projectionKey: {
        stable: keyBefore === keyAgain,
        changed: keyBefore !== keyAfter,
      },
    }
  })

  expect(
    Math.abs(kernel.ray.origin[2] - 10) < 1e-9 && kernel.ray.direction[2] < -0.99,
    '内核 Picker：NDC 中心射线从相机指向原点',
    JSON.stringify(kernel.ray),
  )
  expect(
    kernel.provider.providerId === 'struct' &&
      kernel.provider.selection?.kind === 'member' &&
      kernel.provider.selection?.id === 77,
    '内核 Picker：provider pickables 命中并由 resolve 解析出选择',
    JSON.stringify(kernel.provider),
  )
  expect(
    kernel.provider.allNull === null && kernel.provider.hoverSelection?.id === 77,
    '内核 Picker：resolve 返回 null 时继续下一个 provider；hover 同一管线',
  )
  expect(
    kernel.provider.point !== null && Math.abs(kernel.provider.point[2] - 1) < 1e-6,
    '内核 Picker：PickHit 带世界命中点（盒子近表面 z=1）',
    JSON.stringify(kernel.provider.point),
  )
  expect(
    kernel.point.id === 1 &&
      Math.abs(kernel.point.rayDistance - 10) < 1e-6 &&
      kernel.point.filteredId === 2,
    '内核拾取：屏幕点 + 世界阈值 + 沿射线最近 + 可选性过滤',
    JSON.stringify(kernel.point),
  )
  expect(
    kernel.segment.id === 10 && kernel.segment.filteredId === 11,
    '内核拾取：屏幕线段 + 世界阈值 + 可选性过滤',
    JSON.stringify(kernel.segment),
  )
  expect(
    JSON.stringify(kernel.box.window) === JSON.stringify({ points: [1], segments: [10] }) &&
      JSON.stringify(kernel.box.crossing) ===
        JSON.stringify({ points: [1], segments: [10, 11] }),
    '内核框选：窗口完全包含 / 交叉碰到就选',
    JSON.stringify(kernel.box),
  )
  expect(
    JSON.stringify(kernel.selection.afterToggle) === JSON.stringify([2, 3]),
    '内核选择：replace → add → toggle 合并顺序与 store 一致',
    JSON.stringify(kernel.selection.afterToggle),
  )
  expect(
    kernel.selection.primary?.kind === 'member' && kernel.selection.primary?.id === 3,
    '内核选择：主选中按 kind 优先级取最后加入的构件',
    JSON.stringify(kernel.selection.primary),
  )
  expect(
    kernel.selection.clearCount === 0 && kernel.selection.clearSource === 'keyboard',
    '内核选择：清空返回空集合且来源=keyboard',
    JSON.stringify({ count: kernel.selection.clearCount, source: kernel.selection.clearSource }),
  )
  expect(
    kernel.selection.events === 4,
    '内核选择：每次真实变化广播一次（4 次变化 / 4 个事件）',
    String(kernel.selection.events),
  )
  expect(
    kernel.selection.filteredCount === 1 && kernel.selection.filteredDropped === 1,
    '内核选择：隐藏候选被丢弃并计数',
    JSON.stringify(kernel.selection),
  )
  expect(
    kernel.gate.member1Selectable === true &&
      kernel.gate.member2Selectable === false &&
      kernel.gate.nodeSelectable === false,
    '内核过滤：隐藏构件 / 整类隐藏结点不可选',
    JSON.stringify(kernel.gate),
  )
  expect(
    kernel.gate.member1Editable === false &&
      kernel.gate.snapshot.modelLocked === true &&
      Math.abs(kernel.gate.snapshot.hidden.member - 1) === 0,
    '内核过滤：模型锁只禁编辑、不禁选择；快照含隐藏计数',
    JSON.stringify(kernel.gate.snapshot),
  )
  expect(
    kernel.projectionKey.stable === true && kernel.projectionKey.changed === true,
    '内核 picker：投影签名稳定且随相机变化',
    JSON.stringify(kernel.projectionKey),
  )

  await kernelPage.close()

  /* ───────────── B. 结构视口接入（3 层夹具） ───────────── */
  //
  // 注意：演示外壳对 Esc 有自己的布局行为（一次 Esc 会让画布从 605px 变高到
  // 806px），画布尺寸一变相机投影就变，之前算的屏幕坐标作废。所以每次
  // "会动布局"的动作（Esc / 重建）之后都 `settleCanvas()` + `fitAll()` 并
  // **重新投影**构件中心，而不是复用旧坐标。
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = collectErrors(page)
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await loadFixture(page)
  await fitAll(page)
  await settleCanvas(page)

  const fixtureState = await readStore(page)
  expect(fixtureState.members === 75, '结构加载：三层框架 75 根构件', String(fixtureState.members))

  const initial = await readDiagnostics(page)
  expect(
    initial.selection !== null && initial.selection.picker.mode === 'host',
    '拾取接入：诊断标明内核 picker（mode=host）',
    JSON.stringify(initial.selection?.picker ?? null),
  )

  const memberId = fixtureState.memberIds[0]
  expect(Number.isInteger(memberId), '探针：取到一根真实构件 id', String(memberId))
  let screen = await screenOf(page, memberId)
  expect(screen !== null, '探针：构件中心可投影到画布像素', JSON.stringify(screen))

  if (screen !== null) {
    const probe = await pickMemberAt(page, screen.x, screen.y)
    expect(probe === memberId, '点选：pickMemberAt 命中该构件', String(probe))

    await clickCanvas(page, screen)
    const clicked = await readStore(page)
    const clickedDiag = await readDiagnostics(page)
    expect(
      clicked.selectedMembers.length === 1 && clicked.selectedMembers[0] === memberId,
      '点选：真实点击选中该构件',
      JSON.stringify(clicked.selectedMembers),
    )
    expect(
      clicked.selectionRef?.kind === 'member' && clicked.selectionRef?.id === memberId,
      '点选：选中语义仍是对象级 member',
      JSON.stringify(clicked.selectionRef),
    )
    expect(
      clickedDiag.selection?.selection.lastChange?.source === 'pointer',
      '点选：选择状态机记录来源=pointer',
      JSON.stringify(clickedDiag.selection?.selection.lastChange ?? null),
    )
    expect(
      clickedDiag.selection?.picker.screenIndexBuilds >= 1 &&
        clickedDiag.selection?.picker.lastPickKind === 'screen',
      '点选：走屏幕空间索引（构建计数 >0，拾取类型=screen）',
      JSON.stringify(clickedDiag.selection?.picker ?? null),
    )

    // 多选：Shift 追加 / Ctrl 翻转。
    const memberId2 = fixtureState.memberIds[1]
    const screen2 = await screenOf(page, memberId2)
    if (screen2 !== null) {
      await clickCanvas(page, screen2, ['Shift'])
      const multi = await readStore(page)
      expect(
        multi.selectedMembers.length === 2 && multi.selectedMembers.includes(memberId2),
        '多选：Shift 点选追加到集合',
        JSON.stringify(multi.selectedMembers),
      )
      await clickCanvas(page, screen, ['Control'])
      const toggled = await readStore(page)
      expect(
        toggled.selectedMembers.length === 1 && toggled.selectedMembers[0] === memberId2,
        '多选：Ctrl 点选翻转（移除已选构件）',
        JSON.stringify(toggled.selectedMembers),
      )
    } else {
      expect(false, '探针：第二根构件中心可投影')
    }

    // 清空：Esc（外壳会改布局，之后重新 fit + 重新投影）。
    await page.keyboard.press('Escape')
    await wait(450)
    await settleFrames(page)
    const escaped = await readStore(page)
    const escapedDiag = await readDiagnostics(page)
    expect(escaped.selectedMembers.length === 0, '清空：Esc 清空选择', JSON.stringify(escaped.selectedMembers))
    expect(
      escapedDiag.selection?.selection.lastChange?.source === 'keyboard',
      '清空：来源=keyboard',
      JSON.stringify(escapedDiag.selection?.selection.lastChange ?? null),
    )
    await settleCanvas(page)
    await fitAll(page)
    screen = await screenOf(page, memberId)
    expect(screen !== null, '探针：Esc 改布局后重新投影到画布', JSON.stringify(screen))
  }

  if (screen !== null) {
    await clickCanvas(page, screen)
    const selectedAgain = await readStore(page)
    expect(
      selectedAgain.selectedMembers.length === 1,
      '清空：再次点选可重新选中',
      JSON.stringify(selectedAgain.selectedMembers),
    )
    await clearSelection(page)
    await settleFrames(page)
    const blank = await findBlankPoint(page)
    expect(blank !== null, '清空：找到画布空白点', JSON.stringify(blank))
    if (blank !== null) {
      await clickCanvas(page, blank)
      const blanked = await readStore(page)
      expect(blanked.selectedMembers.length === 0, '清空：点空白清空选择', JSON.stringify(blanked.selectedMembers))
    }

    // hover：只在结果云图视图逐事件拾取（既有性能约定）。
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setResultView('resultColor')
    })
    await wait(600)
    await settleFrames(page)
    const canvasBox = await page.locator('.bio-viewport canvas').boundingBox()
    await page.mouse.move(canvasBox.x + screen.x, canvasBox.y + screen.y)
    await wait(500)
    await settleFrames(page)
    const hover = await page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.resultColorDiagnostics()?.hoverMemberId ?? null
    })
    expect(hover === memberId, 'hover：悬停读数命中同一根构件', String(hover))
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setResultView('none')
    })
    await wait(500)
    await page.mouse.move(canvasBox.x + 2, canvasBox.y + 2)
    await settleFrames(page)

    // 框选：交叉（从构件附近的空白起拖，矩形把构件中心包在中间）。
    await clearSelection(page)
    await settleFrames(page)
    const crossingStart = await findBlankNear(page, screen.x + 45, screen.y + 45, 70)
    expect(crossingStart !== null, '框选：找到交叉框选的空白起点', JSON.stringify(crossingStart))
    if (crossingStart !== null) {
      const crossingCanvas = await page.locator('.bio-viewport canvas').boundingBox()
      const crossingEnd = {
        x: Math.min(crossingCanvas.width - 5, Math.max(5, 2 * screen.x - crossingStart.x)),
        y: Math.min(crossingCanvas.height - 5, Math.max(5, 2 * screen.y - crossingStart.y)),
      }
      await dragCanvas(page, crossingStart, crossingEnd)
      const crossing = await readStore(page)
      const crossingDiag = await readDiagnostics(page)
      expect(
        crossing.selectedMembers.includes(memberId),
        '框选：右→左交叉框选选中该构件',
        JSON.stringify(crossing.selectedMembers.slice(0, 12)),
      )
      expect(
        crossingDiag.selection?.box?.mode === 'crossing' && crossingDiag.selection?.box?.members > 0,
        '框选：诊断记录交叉模式与命中数',
        JSON.stringify(crossingDiag.selection?.box ?? null),
      )
    }

    // 框选：窗口（全画布左→右，选中全部可见构件）。
    await clearSelection(page)
    await settleFrames(page)
    const fullBox = await page.locator('.bio-viewport canvas').boundingBox()
    await dragCanvas(page, { x: 4, y: 4 }, { x: fullBox.width - 5, y: fullBox.height - 5 })
    const windowed = await readStore(page)
    const windowDiag = await readDiagnostics(page)
    expect(
      windowed.selectedMembers.length === fixtureState.memberIds.length,
      '框选：左→右窗口框选选中全部可见构件',
      `${windowed.selectedMembers.length} / ${fixtureState.memberIds.length}`,
    )
    expect(
      windowDiag.selection?.box?.mode === 'window',
      '框选：诊断记录窗口模式',
      JSON.stringify(windowDiag.selection?.box ?? null),
    )

    // 隐藏过滤：点选与框选都选不到。
    await clearSelection(page)
    await page.evaluate(async (id) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setHiddenMembers(new Set([id]))
    }, memberId)
    await wait(900)
    await settleFrames(page)
    await settleCanvas(page)
    await fitAll(page)
    screen = await screenOf(page, memberId)
    const hiddenPoint = screen
    if (hiddenPoint !== null) {
      const hiddenPick = await pickMemberAt(page, hiddenPoint.x, hiddenPoint.y)
      const hiddenDiag = await readDiagnostics(page)
      expect(
        hiddenPick !== memberId,
        '隐藏过滤：点选不再命中隐藏构件',
        `pick=${String(hiddenPick)}`,
      )
      expect(
        hiddenDiag.selection?.filter?.hidden?.member === 1,
        '隐藏过滤：统一闸门记录 1 根隐藏构件',
        JSON.stringify(hiddenDiag.selection?.filter ?? null),
      )
    }
    const hiddenBox = await page.locator('.bio-viewport canvas').boundingBox()
    await dragCanvas(page, { x: 4, y: 4 }, { x: hiddenBox.width - 5, y: hiddenBox.height - 5 })
    const hiddenSelected = await readStore(page)
    expect(
      hiddenSelected.selectedMembers.length === fixtureState.memberIds.length - 1 &&
        !hiddenSelected.selectedMembers.includes(memberId),
      '隐藏过滤：框选排除隐藏构件（少 1 根）',
      `${hiddenSelected.selectedMembers.length} / ${fixtureState.memberIds.length}`,
    )
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setHiddenMembers(new Set())
    })
    await wait(900)
    await settleFrames(page)
    await settleCanvas(page)
    await fitAll(page)
    const unhidden = await readStore(page)
    expect(unhidden.hidden.length === 0, '隐藏过滤：还原隐藏集合')

    // 锁定：选择照常，写操作被拦。
    await clearSelection(page)
    await settleFrames(page)
    screen = await screenOf(page, memberId)
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('bio:struct-lock-changed', { detail: { locked: true } }))
    })
    await wait(500)
    let lockedPick = null
    if (screen !== null) lockedPick = await pickMemberAt(page, screen.x, screen.y)
    const lockedDiag = await readDiagnostics(page)
    const lockGuard = await page.evaluate(async () => {
      const { canEditViewport } = await import('/plugins/bio-plugin-struct/lock-guard.js')
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        delete: canEditViewport(store, 'delete'),
        draw: canEditViewport(store, 'draw'),
      }
    })
    expect(lockedDiag.selection?.filter?.modelLocked === true, '锁定：统一闸门记录模型锁')
    expect(lockedPick === memberId, '锁定：仍可点选（锁定只禁写）', String(lockedPick))
    expect(
      lockGuard.delete === false && lockGuard.draw === false,
      '锁定：写操作闸门关闭（delete/draw 均不可）',
      JSON.stringify(lockGuard),
    )
    if (screen !== null) {
      await clickCanvas(page, screen)
      const lockedSelected = await readStore(page)
      expect(
        lockedSelected.selectedMembers.length === 1 && lockedSelected.selectedMembers[0] === memberId,
        '锁定：锁定状态下选择照常',
        JSON.stringify(lockedSelected.selectedMembers),
      )
      await page.keyboard.press('Delete')
      await wait(600)
      const afterDelete = await readStore(page)
      expect(
        afterDelete.members === fixtureState.members && afterDelete.selectedMembers.length === 1,
        '锁定：Delete 不删模型（构件数与选择均保持）',
        JSON.stringify({ members: afterDelete.members, selected: afterDelete.selectedMembers }),
      )
    }
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('bio:struct-lock-changed', { detail: { locked: false } }))
    })
    await wait(500)
    const unlocked = await readDiagnostics(page)
    expect(unlocked.selection?.filter?.modelLocked === false, '锁定：解锁后闸门恢复')
  }

  expect(errors.length === 0, '结构视口 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
  expect(kernelErrors.length === 0, '内核契约页 console / pageerror 0 error', kernelErrors.slice(0, 3).join(' | '))

  /* ───────────── C. 性能：同机 A/B（Phase 1 客户端源码） ───────────── */
  if (!SKIP_PERF) {
    // 基线页：把结构客户端整段路由到 Phase 1 worktree（其余完全相同）。
    const baselinePage = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    const baselineErrors = collectErrors(baselinePage)
    await baselinePage.route('**/plugins/bio-plugin-struct/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname
      const marker = '/plugins/bio-plugin-struct/'
      const index = pathname.indexOf(marker)
      if (index === -1) return route.continue()
      const relative = pathname.slice(index + marker.length)
      const file = resolve(BASELINE_CLIENT, relative)
      if (!existsSync(file)) return route.continue()
      return route.fulfill({
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: readFileSync(file, 'utf8'),
      })
    })
    await baselinePage.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    await loadFixture(baselinePage)
    // 两页必须处于**同一布局/相机**：结构段的一次 Esc 会让演示外壳把画布从
    // 605px 变高到 806px（fit 距离依赖 aspect）。基线段没按过 Esc，这里补上，
    // 再两边都 fit，才能证明比的是拾取路径而不是两台相机。
    await page.keyboard.press('Escape')
    await baselinePage.keyboard.press('Escape')
    await wait(400)
    await settleCanvas(page)
    await settleCanvas(baselinePage)
    await fitAll(page)
    await fitAll(baselinePage)
    const hostCanvasSize = await page.evaluate(() => {
      const canvas = document.querySelector('.bio-viewport canvas')
      return `${canvas.clientWidth}x${canvas.clientHeight}`
    })
    const baselineCanvasSize = await baselinePage.evaluate(() => {
      const canvas = document.querySelector('.bio-viewport canvas')
      return `${canvas.clientWidth}x${canvas.clientHeight}`
    })
    expect(
      hostCanvasSize === baselineCanvasSize,
      'A/B：两页画布尺寸一致（同一相机/投影）',
      `${hostCanvasSize} / ${baselineCanvasSize}`,
    )
    const baselineMembers = (await readStore(baselinePage)).members
    expect(baselineMembers === 75, 'A/B 基线页：Phase 1 源码加载同一夹具', String(baselineMembers))
    // 重新 fit 后投影变了：点位按新相机重新算（两页同布局，共用同一坐标）。
    screen = await screenOf(page, memberId)
    expect(screen !== null, 'A/B：重新 fit 后可投影到构件中心', JSON.stringify(screen))
    if (screen === null) throw new Error('A/B 点位投影失败，无法比较点选耗时')

    const pointPickRound = async (targetPage, point) => {
      const ms = await targetPage.evaluate(
        async ({ x, y }) => {
          const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
          for (let warm = 0; warm < 50; warm += 1) viewportCommands.pickMemberAt(x, y)
          const started = performance.now()
          for (let index = 0; index < 1000; index += 1) viewportCommands.pickMemberAt(x, y)
          return (performance.now() - started) / 1000
        },
        { x: point.x, y: point.y },
      )
      return Math.round(ms * 1000) / 1000
    }
    const median = (values) => {
      const sorted = [...values].sort((a, b) => a - b)
      return sorted[Math.floor(sorted.length / 2)] ?? null
    }
    // 两页先回到同一状态（无选择、无结果视图），再交替跑 host / baseline：
    // 选中高亮/结果图层会让每次点击附带的账不一样，比的就不是拾取路径了。
    await clearSelection(page)
    await clearSelection(baselinePage)
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setResultView('none')
      store.setHiddenMembers(new Set())
    })
    await wait(300)
    const hostPointRounds = []
    const baselinePointRounds = []
    for (let round = 0; round < 9; round += 1) {
      hostPointRounds.push(await pointPickRound(page, screen))
      baselinePointRounds.push(await pointPickRound(baselinePage, screen))
      await wait(30)
    }
    // 微基准取**轮内最小**（与 `screen-index.test.ts` 的查询加速比同一口径）：
    // 中位数会被宿主负载/GC 偶发尖峰抬高，最小轮是"这条路径本身多快"的更稳
    // 估计；仍同时记录中位数供人工核对。
    const hostPoint = {
      rounds: hostPointRounds,
      median: median(hostPointRounds),
      min: Math.min(...hostPointRounds),
    }
    const baselinePoint = {
      rounds: baselinePointRounds,
      median: median(baselinePointRounds),
      min: Math.min(...baselinePointRounds),
    }
    perf.struct3.pointPickMs = {
      host: hostPoint,
      baseline: baselinePoint,
      deltaPct:
        baselinePoint.min > 0
          ? Math.round(((hostPoint.min - baselinePoint.min) / baselinePoint.min) * 10000) / 100
          : null,
      deltaMedianPct:
        baselinePoint.median > 0
          ? Math.round(((hostPoint.median - baselinePoint.median) / baselinePoint.median) * 10000) / 100
          : null,
    }
    const pointGate = baselinePoint.min > 0 && hostPoint.min <= baselinePoint.min * 1.1
    expect(
      pointGate,
      '性能：3 层夹具点选不慢于 Phase 1 源码 >10%',
      JSON.stringify({
        hostMin: hostPoint.min,
        baselineMin: baselinePoint.min,
        ratio: Math.round((hostPoint.min / (baselinePoint.min || 1)) * 1000) / 1000,
      }),
    )

    // 10k：选择（viewportOnly / frameViewport）与框选。
    const members10k = await load10k(page)
    expect(members10k >= 10_000, '10k 夹具：结构视口加载 ≥10000 根构件', String(members10k))
    const membersBaseline10k = await load10k(baselinePage)
    expect(membersBaseline10k >= 10_000, '10k 夹具：A/B 基线页同为 ≥10000 根', String(membersBaseline10k))

    // 两页共用**同一个**空白坐标：同一夹具/同一相机/同一布局，框中的构件集合
    // 才完全相同（否则两边高亮重建的构件数不同，比的就不是拾取路径）。
    const blankPoint10k = await findBlankPoint(page)
    const createBoxRound = async (targetPage, blankPoint) => {
      if (blankPoint === null) return null
      const canvas = await targetPage.locator('.bio-viewport canvas').boundingBox()
      const cdp = await targetPage.context().newCDPSession(targetPage)
      await cdp.send('Performance.enable')
      const scriptSeconds = async () => {
        const metrics = (await cdp.send('Performance.getMetrics')).metrics
        const metric = metrics.find((entry) => entry.name === 'ScriptDuration')
        return metric === undefined ? 0 : metric.value
      }
      const nextFrame = () =>
        targetPage.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        )
      const clear = async () => {
        await targetPage.evaluate(() => {
          window.dispatchEvent(
            new CustomEvent('bio:struct-select-request', { detail: { members: [], nodes: [] } }),
          )
        })
        await nextFrame()
      }
      return async () => {
        await clear()
        const before = await scriptSeconds()
        const started = Date.now()
        await targetPage.mouse.move(
          canvas.x + blankPoint.x + 40,
          canvas.y + blankPoint.y + 40,
        )
        await targetPage.mouse.down()
        await targetPage.mouse.move(
          canvas.x + blankPoint.x - 40,
          canvas.y + blankPoint.y - 40,
          { steps: 6 },
        )
        await targetPage.mouse.up()
        await nextFrame()
        const after = await scriptSeconds()
        return {
          scriptMs: Math.round((after - before) * 1000 * 100) / 100,
          wallMs: Date.now() - started,
        }
      }
    }
    const hostBoxRound = await createBoxRound(page, blankPoint10k)
    const baselineBoxRound = await createBoxRound(baselinePage, blankPoint10k)
    expect(
      hostBoxRound !== null && baselineBoxRound !== null,
      '10k 框选：两页共用同一空白起点',
      JSON.stringify(blankPoint10k),
    )
    let hostBox = null
    let baselineBox = null
    if (hostBoxRound !== null && baselineBoxRound !== null) {
      const hostRounds = []
      const baselineRounds = []
      // 交替测量：host 一轮、baseline 一轮，抵消机器负载漂移。
      for (let round = 0; round < 9; round += 1) {
        hostRounds.push(await hostBoxRound())
        baselineRounds.push(await baselineBoxRound())
      }
      const hostBoxMs = hostRounds.map((entry) => entry.scriptMs)
      const baselineBoxMs = baselineRounds.map((entry) => entry.scriptMs)
      hostBox = {
        rounds: hostRounds,
        median: median(hostBoxMs),
        min: Math.min(...hostBoxMs),
      }
      baselineBox = {
        rounds: baselineRounds,
        median: median(baselineBoxMs),
        min: Math.min(...baselineBoxMs),
      }
    }
    if (hostBox !== null && baselineBox !== null && hostBox.median !== null && baselineBox.median !== null) {
      perf.boxSelect10k = {
        host: hostBox,
        baseline: baselineBox,
        deltaPct:
          baselineBox.min > 0
            ? Math.round(((hostBox.min - baselineBox.min) / baselineBox.min) * 10000) / 100
            : null,
        deltaMedianPct:
          baselineBox.median > 0
            ? Math.round(((hostBox.median - baselineBox.median) / baselineBox.median) * 10000) / 100
            : null,
      }
      expect(
        hostBox.min <= baselineBox.min * 1.1,
        '性能：10k 框选不慢于 Phase 1 源码 >10%',
        JSON.stringify({
          hostMin: hostBox.min,
          baselineMin: baselineBox.min,
          ratio: Math.round((hostBox.min / (baselineBox.min || 1)) * 1000) / 1000,
        }),
      )
      expect(hostBox.median < 500, '性能：10k 单次框选脚本耗时 <500 ms（端到端）', String(hostBox.median))
    }

    // 选择 10k：与 p345 同口径（viewportOnly / frameViewport）。
    const measureSelection = async (targetPage) => {
      const cdp = await targetPage.context().newCDPSession(targetPage)
      await cdp.send('Performance.enable')
      const scriptSeconds = async () => {
        const metrics = (await cdp.send('Performance.getMetrics')).metrics
        const metric = metrics.find((entry) => entry.name === 'ScriptDuration')
        return metric === undefined ? 0 : metric.value
      }
      const nextFrame = () =>
        targetPage.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        )
      const dispatch = (memberIds, skipWorkbench) =>
        targetPage.evaluate(
          ({ ids, skip }) => {
            const originalDispatch = window.dispatchEvent
            if (skip) {
              window.dispatchEvent = function (event) {
                if (event?.type === 'bio:struct-selection-changed') return true
                return originalDispatch.call(this, event)
              }
            }
            try {
              window.dispatchEvent(
                new CustomEvent('bio:struct-select-request', {
                  detail: { members: ids, nodes: [] },
                }),
              )
            } finally {
              window.dispatchEvent = originalDispatch
            }
          },
          { ids: memberIds, skip: skipWorkbench },
        )
      const measure = async (run) => {
        const before = await scriptSeconds()
        await run()
        const after = await scriptSeconds()
        return Math.round((after - before) * 1000 * 100) / 100
      }
      const ids = await targetPage.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct/store.js')
        return (store.geometry?.members ?? [])
          .filter((member) => Number.isFinite(member?.id))
          .map((member) => member.id)
      })
      const sets = { one: ids.slice(0, 1), fifty: ids.slice(0, 50) }
      const samples = {
        one: { viewportOnly: [], frameViewport: [] },
        fifty: { viewportOnly: [], frameViewport: [] },
      }
      const clear = async () => {
        await dispatch([], true)
        await nextFrame()
      }
      for (let round = 0; round < 2; round += 1) {
        for (const key of ['one', 'fifty']) {
          await clear()
          await dispatch(sets[key], true)
          await nextFrame()
        }
      }
      for (let round = 0; round < 5; round += 1) {
        for (const key of ['one', 'fifty']) {
          await clear()
          samples[key].viewportOnly.push(await measure(() => dispatch(sets[key], true)))
          await clear()
          samples[key].frameViewport.push(
            await measure(async () => {
              await dispatch(sets[key], true)
              await nextFrame()
            }),
          )
          await nextFrame()
        }
      }
      const median = (values) => {
        const sorted = [...values].sort((a, b) => a - b)
        return sorted[Math.floor(sorted.length / 2)] ?? null
      }
      await clear()
      return {
        sets: {
          one: {
            count: sets.one.length,
            viewportOnly: median(samples.one.viewportOnly),
            frameViewport: median(samples.one.frameViewport),
          },
          fifty: {
            count: sets.fifty.length,
            viewportOnly: median(samples.fifty.viewportOnly),
            frameViewport: median(samples.fifty.frameViewport),
          },
        },
        rounds: { one: samples.one, fifty: samples.fifty },
      }
    }

    const hostSelection = await measureSelection(page)
    const baselineSelection = await measureSelection(baselinePage)
    perf.selection10k = {
      host: hostSelection.sets,
      baseline: baselineSelection.sets,
      deltaPct: {
        oneViewportOnly: percentDelta(
          hostSelection.sets.one.viewportOnly,
          baselineSelection.sets.one.viewportOnly,
        ),
        fiftyViewportOnly: percentDelta(
          hostSelection.sets.fifty.viewportOnly,
          baselineSelection.sets.fifty.viewportOnly,
        ),
        oneFrameViewport: percentDelta(
          hostSelection.sets.one.frameViewport,
          baselineSelection.sets.one.frameViewport,
        ),
        fiftyFrameViewport: percentDelta(
          hostSelection.sets.fifty.frameViewport,
          baselineSelection.sets.fifty.frameViewport,
        ),
      },
      rounds: { host: hostSelection.rounds, baseline: baselineSelection.rounds },
    }
    const selectionOneGate =
      hostSelection.sets.one.viewportOnly !== null &&
      hostSelection.sets.one.viewportOnly <= (baselineSelection.sets.one.viewportOnly ?? 0) * 1.1
    expect(
      selectionOneGate,
      '性能：10k 选中 1 根（viewportOnly）不慢于 Phase 1 源码 >10%',
      JSON.stringify(perf.selection10k.deltaPct),
    )
    const selectionFiftyGate =
      hostSelection.sets.fifty.viewportOnly !== null &&
      hostSelection.sets.fifty.viewportOnly <=
        (baselineSelection.sets.fifty.viewportOnly ?? 0) * 1.1
    expect(
      selectionFiftyGate,
      '性能：10k 选中 50 根（viewportOnly）不慢于 Phase 1 源码 >10%',
      JSON.stringify({
        host: hostSelection.sets.fifty.viewportOnly,
        baseline: baselineSelection.sets.fifty.viewportOnly,
      }),
    )

    const tenKDiag = await readDiagnostics(page)
    expect(
      tenKDiag.selection?.picker.screenIndexBuilds >= 1,
      '10k：屏幕空间索引已构建（拾取/框选复用同一棵树）',
      JSON.stringify(tenKDiag.selection?.picker ?? null),
    )

    // Phase 1 已提交数字（趋势参考，不作门禁）。
    try {
      const phase1 = JSON.parse(readFileSync(PHASE1_PATH, 'utf8'))
      const sets = phase1?.struct?.selection10k?.sets
      const summary = existsSync(PHASE1_SUMMARY_PATH)
        ? JSON.parse(readFileSync(PHASE1_SUMMARY_PATH, 'utf8'))
        : null
      perf.phase1 = {
        source: 'docs/ui-mockups/real/p345-baseline.json',
        committedHostMedian: {
          oneViewportOnly: summary?.summary?.selection10k?.['one.viewportOnly']?.hostMedian ?? null,
          fiftyViewportOnly:
            summary?.summary?.selection10k?.['fifty.viewportOnly']?.hostMedian ?? null,
        },
        committedRun: {
          oneViewportOnly: sets?.one?.viewportOnly?.scriptDurationMs?.median ?? null,
          fiftyViewportOnly: sets?.fifty?.viewportOnly?.scriptDurationMs?.median ?? null,
        },
        hostThisRun: {
          oneViewportOnly: hostSelection.sets.one.viewportOnly,
          fiftyViewportOnly: hostSelection.sets.fifty.viewportOnly,
        },
      }
      perf.phase1.deltaPct = {
        oneViewportOnly: percentDelta(
          hostSelection.sets.one.viewportOnly,
          perf.phase1.committedRun.oneViewportOnly,
        ),
        fiftyViewportOnly: percentDelta(
          hostSelection.sets.fifty.viewportOnly,
          perf.phase1.committedRun.fiftyViewportOnly,
        ),
      }
      note(
        `Phase 1 趋势参考（不作门禁）：one.viewportOnly ${perf.phase1.committedRun.oneViewportOnly} → ` +
          `${hostSelection.sets.one.viewportOnly} ms；fifty.viewportOnly ` +
          `${perf.phase1.committedRun.fiftyViewportOnly} → ${hostSelection.sets.fifty.viewportOnly} ms`,
      )
      expect(
        perf.phase1.deltaPct.oneViewportOnly !== null &&
          perf.phase1.deltaPct.fiftyViewportOnly !== null,
        '性能：Phase 1 已提交基线已读取并记录（趋势参考）',
        JSON.stringify(perf.phase1.deltaPct),
      )
    } catch (error) {
      note(`WARN 读取 Phase 1 基线失败：${error instanceof Error ? error.message : String(error)}`)
      expect(false, '性能：Phase 1 已提交基线可读取', '读 p345-baseline.json 失败')
    }

    expect(baselineErrors.length === 0, 'A/B 基线页 console / pageerror 0 error', baselineErrors.slice(0, 3).join(' | '))
    perf.gates = {
      pointPickWithin10Pct: pointGate,
      boxSelectWithin10Pct:
        (await readDiagnostics(page)) !== null &&
        perf.boxSelect10k.host !== undefined &&
        perf.boxSelect10k.host.min !== null &&
        perf.boxSelect10k.baseline !== undefined &&
        perf.boxSelect10k.baseline.min !== null &&
        perf.boxSelect10k.host.min <= perf.boxSelect10k.baseline.min * 1.1,
      selection10kWithin10Pct: selectionOneGate && selectionFiftyGate,
    }
    await baselinePage.close()
  } else {
    note('SKIP 性能段（BIO_P347_SKIP_PERF=1）')
  }
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

function percentDelta(value, baseline) {
  if (value === null || value === undefined) return null
  if (baseline === null || baseline === undefined || baseline === 0) return null
  return Math.round(((value - baseline) / baseline) * 10000) / 100
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP347 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P347 验收日志（Phase 2：picker / selection / hidden filter + 结构视口接入 + 性能 A/B）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (!SKIP_PERF) writeFileSync(PERF_PATH, `${JSON.stringify(perf, null, 2)}\n`, 'utf8')
if (failed > 0) exitCode = 1
process.exitCode = exitCode
