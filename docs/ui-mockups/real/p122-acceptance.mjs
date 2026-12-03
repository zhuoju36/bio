/**
 * P4.2 UI 真机验收：纯板 / 纯膜倾斜面解锁 + 共旋选型 + autoLocalAxes。
 *
 * 端口 5192（`BIO_P122_PORT` 可覆盖），隔离数据 `/tmp/p122-data`、工作区
 * `/tmp/p122-workspace`；脚本自起服务、自清理。截图写到 `docs/ui-mockups/real/`。
 *
 * ## 数据集（每份工作区一个分析类型：一份 IR 只有一张单元表）
 *
 * 1. `p122-tilted`：法向 (1,1,1)/√3 的倾斜悬臂板条（8 段），线性静力 —— 派生
 *    `plate4`；结果透出 `autoLocalAxes`（18 结点）。
 * 2. `p122-modal`：同一倾斜板条，模态 —— 频率与水平参照一致，振型已旋回全局。
 * 3. `p122-nonlinear`：同一倾斜板条，非线性静力 —— 派生 `plate4-corotational`；
 *    tip 法向挠度 = 内核基准 −1.965699 m。
 * 4. `p122-flat`：水平参照 + 旧轴对齐回归（inputHash / 位移探针冻结、无
 *    `autoLocalAxes` 键）。
 * 5. `p122-membrane`：纯膜 + 均匀升温 —— 全约束应力 = −EαΔt/(1−ν)。
 *
 * ## 覆盖
 *   ① API 数值对拍（倾斜 vs 水平、共旋 vs 内核基准、膜温度解析解）；
 *   ② 属性面板：面行为提示（倾斜允许 / 非线性用共旋）、单元类型随分析类型变化、
 *      倾斜面自动局部基说明；
 *   ③ 结果视图：「倾斜面自动局部基（N 个结点）」诊断（静力 + 模态），
 *      轴对齐模型不出现该提示；自动约束提示仍在；
 *   ④ 截图 p122-01…05；控制台 0 非预期 error；日志 p122-verify-log.txt。
 *
 * 用法（仓库根，先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p122-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P122_PORT ?? 5192)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p122-data'
const WORKSPACE_DIR = '/tmp/p122-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p122-verify-log.txt')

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

/* ─────────────────────── 夹具：倾斜 / 水平板条 ─────────────────────── */

const STEEL = { id: 1, name: '钢', kind: 'steel', E: 200e9, nu: 0.3, density: 7850, alphaT: 1.2e-5 }
const PLATE_SECTION = { id: 10, name: '板 200', params: { thickness: 0.2 } }
const MEMBRANE_SECTION = { id: 11, name: '膜 100', params: { thickness: 0.1 } }

/** 法向 (1,1,1)/√3 的右手正交基。 */
const TILTED = (() => {
  const e3 = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
  const normalize = (v) => {
    const length = Math.hypot(v[0], v[1], v[2])
    return [v[0] / length, v[1] / length, v[2] / length]
  }
  const e1 = normalize(cross(e3, [0, 0, 1]))
  const e2 = normalize(cross(e3, e1))
  return { e1, e2, e3 }
})()

/** 平面局部坐标 (x,y) → 全局（无 frame 时水平面 z=0）。 */
function mapPoint(x, y, frame) {
  if (frame === undefined) return [x, y, 0]
  return [0, 1, 2].map((k) => x * frame.e1[k] + y * frame.e2[k])
}

/** 悬臂板条文档：8 段 × 1.25 m，L=10 m、b=1 m、t=0.2 m。 */
function stripDocument({ frame, behavior = 'plate', q, mode }) {
  const nx = 8
  const l = 10
  const b = 1
  const members = []
  const loads = []
  for (let i = 0; i < nx; i += 1) {
    const id = i + 1
    const corners = [
      mapPoint((i * l) / nx, 0, frame),
      mapPoint(((i + 1) * l) / nx, 0, frame),
      mapPoint(((i + 1) * l) / nx, b, frame),
      mapPoint((i * l) / nx, b, frame),
    ]
    members.push({
      id,
      kind: 'surface',
      name: `板条 ${id}`,
      sectionId: PLATE_SECTION.id,
      materialId: STEEL.id,
      points: [corners[0], corners[2]],
      corners,
      surface: { behavior },
    })
    if (q !== undefined) {
      loads.push({ kind: 'surface', member: id, direction: 'local-z', q })
    }
  }
  // 根边另一端 (0,1) 只能通过 points[last]=corners[2] 锚定 → 用一块只导荷假面
  // 承载该锚点（不派生单元、不改变刚度；P4.2 的支撑锚点规则要求）。
  const dummyCorners = [
    mapPoint(0, 0, frame),
    mapPoint(l / nx, 0, frame),
    mapPoint(0, b, frame),
    mapPoint(-l / nx, 0, frame),
  ]
  members.push({
    id: nx + 1,
    kind: 'surface',
    name: '根边锚点',
    materialId: STEEL.id,
    points: [dummyCorners[0], dummyCorners[2]],
    corners: dummyCorners,
    surface: { behavior: 'none' },
  })
  const supports = [
    { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    { id: 2, target: { kind: 'member-end', member: nx + 1, end: 'j' }, preset: 'fixed' },
  ]
  const loadCases =
    mode === 'modal'
      ? [{ name: '模态', type: 'modal', loads: [], spec: { type: 'modal', numModes: 3, method: 'eigen' } }]
      : mode === 'nonlinear'
        ? [
            {
              name: '非线性',
              type: 'nonlinear-static',
              loads: [{ pattern: '压力', factor: 1 }],
              spec: {
                type: 'nonlinear-static',
                numSteps: 4,
                maxIterations: 50,
                tolerance: 1e-6,
                loadApplication: 'full',
              },
            },
          ]
        : [
            {
              name: '恒载',
              type: 'linear-static',
              loads: [{ pattern: '压力', factor: 1 }],
              spec: { type: 'linear-static' },
            },
          ]
  return {
    name: mode === 'modal' ? 'P122 倾斜板条（模态）' : mode === 'nonlinear' ? 'P122 共旋板条' : 'P122 倾斜板条',
    members,
    frameSections: [],
    surfaceSections: [PLATE_SECTION],
    materials: [STEEL],
    supports,
    patterns:
      loads.length === 0
        ? []
        : [{ id: 20, name: '压力', kind: 'dead', selfWeightMultiplier: 0, loads }],
    loadCases,
  }
}

/** 纯膜 + 均匀升温：1 个膜单元 + 两块只导荷假面承载 4 个角点支座。 */
function membraneDocument() {
  const c = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ]
  return {
    name: 'P122 纯膜升温',
    members: [
      {
        id: 1,
        kind: 'surface',
        name: '膜',
        sectionId: MEMBRANE_SECTION.id,
        materialId: STEEL.id,
        points: [c[0], c[2]],
        corners: c,
        surface: { behavior: 'membrane' },
      },
      {
        id: 2,
        kind: 'surface',
        name: '锚点 1',
        materialId: STEEL.id,
        points: [c[0], c[2]],
        corners: [c[0], c[1], c[2], c[3]],
        surface: { behavior: 'none' },
      },
      {
        id: 3,
        kind: 'surface',
        name: '锚点 2',
        materialId: STEEL.id,
        points: [c[1], c[3]],
        corners: [c[1], c[2], c[3], c[0]],
        surface: { behavior: 'none' },
      },
    ],
    frameSections: [],
    surfaceSections: [MEMBRANE_SECTION],
    materials: [STEEL],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 2, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'fixed' },
      { id: 3, target: { kind: 'member-end', member: 3, end: 'i' }, preset: 'fixed' },
      { id: 4, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 20,
        name: '升温',
        kind: 'temperature',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'temperature', member: 1, dtUniform: 30 }],
      },
    ],
    loadCases: [
      {
        name: '温度',
        type: 'linear-static',
        loads: [{ pattern: '升温', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

async function snapshotOf(model) {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore(model).documentV7()
}

/* ─────────────────────── 服务 / 浏览器 ─────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE,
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

async function postJson(path, body) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, text, json }
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const normalComponent = (displacements, nodeIndex, frame) => {
  let value = 0
  for (let k = 0; k < 3; k += 1) {
    value += displacements[nodeIndex * 6 + k] * frame.e3[k]
  }
  return value
}
/** 位移数组里 x 坐标最大（沿板长）的结点下标。 */
function tipNodeIndex(nodes) {
  let best = 0
  for (let index = 1; index < nodes.length; index += 1) {
    if (nodes[index].coords[0] > nodes[best].coords[0]) best = index
  }
  return best
}

let browser = null
let activePage = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  const tiltedLinear = await snapshotOf(stripDocument({ frame: TILTED, q: -1000, mode: 'linear' }))
  const tiltedModal = await snapshotOf(stripDocument({ frame: TILTED, mode: 'modal' }))
  const tiltedNonlinear = await snapshotOf(
    stripDocument({ frame: TILTED, q: -2e5, mode: 'nonlinear' }),
  )
  const flatLinear = await snapshotOf(stripDocument({ q: -1000, mode: 'linear' }))
  const flatModal = await snapshotOf(stripDocument({ mode: 'modal' }))
  const membrane = await snapshotOf(membraneDocument())

  for (const [label, document] of [
    ['tilted-linear', tiltedLinear],
    ['tilted-modal', tiltedModal],
    ['tilted-nonlinear', tiltedNonlinear],
    ['flat-linear', flatLinear],
    ['membrane', membrane],
  ]) {
    expect(
      document.formatVersion === 7 && Array.isArray(document.members) && document.members.length >= 2,
      `夹具：${label} 是 v7 且含 ≥2 构件`,
      `formatVersion=${String(document.formatVersion)}，members=${String(document.members?.length)}`,
    )
  }
  expect(
    tiltedLinear.members.filter((member) => member.surface?.behavior === 'plate').length === 8,
    '夹具：倾斜板条 = 8 块纯板面（+1 块根边锚点虚面）',
  )

  /* ───────────── 1. API 数值对拍 ───────────── */
  // `/api/solve` 直接接受 v7 文档（P29 起）：夹具就是 v7，不再需要 toV6View 投影。
  const tiltLinearSolve = await postJson('/api/solve', {
    workspace: 'verify-tilted-linear',
    document: tiltedLinear,
  })
  expect(tiltLinearSolve.status === 200, '真机：倾斜板条线性静力求解成功', tiltLinearSolve.text.slice(0, 180))
  const flatLinearSolve = await postJson('/api/solve', {
    workspace: 'verify-flat-linear',
    document: flatLinear,
  })
  expect(flatLinearSolve.status === 200, '真机：水平参照线性静力求解成功', flatLinearSolve.text.slice(0, 180))
  const tiltCase = (tiltLinearSolve.json?.cases ?? []).find((item) => item.name === '恒载')
  const flatCase = (flatLinearSolve.json?.cases ?? []).find((item) => item.name === '恒载')
  expect(tiltCase !== undefined && flatCase !== undefined, '结果：倾斜 / 水平都含「恒载」工况')

  const tiltNodes = tiltLinearSolve.json?.nodes ?? []
  const flatNodes = flatLinearSolve.json?.nodes ?? []
  const tiltTip = tipNodeIndex(tiltNodes)
  const flatTip = tipNodeIndex(flatNodes)
  const flatTipW = flatCase?.displacements?.[flatTip * 6 + 2]
  const tiltTipW = normalComponent(tiltCase?.displacements ?? [], tiltTip, TILTED)
  expect(finite(flatTipW) && flatTipW < 0, '数值：水平参照 tip 挠度为负（压力向下）', String(flatTipW))
  expect(
    finite(tiltTipW) && Math.abs((tiltTipW - flatTipW) / flatTipW) < 1e-6,
    '数值：倾斜板 tip 法向挠度 = 水平参照（相对 <1e-6）',
    `tilt=${tiltTipW}，flat=${flatTipW}，rel=${Math.abs((tiltTipW - flatTipW) / flatTipW).toExponential(3)}`,
  )
  expect(
    Array.isArray(tiltCase?.autoLocalAxes) && tiltCase.autoLocalAxes.length === tiltNodes.length,
    '结果：倾斜板每个结点都透出 autoLocalAxes',
    `count=${String(tiltCase?.autoLocalAxes?.length)}，nodes=${String(tiltNodes.length)}`,
  )
  expect(
    tiltCase?.autoLocalAxes?.every((entry) => Array.isArray(entry.axes) && entry.axes.length === 9),
    '结果：autoLocalAxes 每结点 9 个（行主序 e1/e2/e3）',
  )
  expect(
    tiltCase?.autoLocalAxes?.every(
      (entry) => Math.abs(entry.axes[6] * TILTED.e3[0] + entry.axes[7] * TILTED.e3[1] + entry.axes[8] * TILTED.e3[2] - 1) < 1e-12,
    ),
    '结果：autoLocalAxes 的 e3 行 = (1,1,1)/√3 面法向',
  )
  expect(
    flatCase?.autoLocalAxes === undefined,
    '结果：轴对齐模型不带 autoLocalAxes 键（旧结果逐位不变）',
    JSON.stringify(flatCase?.autoLocalAxes),
  )
  expect(
    Array.isArray(tiltCase?.autoConstrained) && tiltCase.autoConstrained.length > 0,
    '结果：倾斜纯板保留自动约束诊断（局部基下解释）',
    `count=${String(tiltCase?.autoConstrained?.length)}`,
  )

  const tiltedModalSolve = await postJson('/api/solve', {
    workspace: 'verify-tilted-modal',
    document: tiltedModal,
  })
  const flatModalSolve = await postJson('/api/solve', {
    workspace: 'verify-flat-modal',
    document: flatModal,
  })
  expect(tiltedModalSolve.status === 200, '真机：倾斜板条模态求解成功', tiltedModalSolve.text.slice(0, 180))
  const tiltedFreqs = tiltedModalSolve.json?.modal?.frequencies ?? []
  const flatFreqs = flatModalSolve.json?.modal?.frequencies ?? []
  expect(tiltedFreqs.length >= 3 && flatFreqs.length >= 3, '结果：倾斜 / 水平各给出 ≥3 阶频率')
  expect(
    tiltedFreqs.every(
      (frequency, index) => Math.abs((frequency - flatFreqs[index]) / flatFreqs[index]) < 1e-6,
    ),
    '数值：倾斜板条模态频率 = 水平参照（相对 <1e-6）',
    `${tiltedFreqs.map((value) => value.toFixed(6)).join(' / ')}`,
  )
  expect(
    (tiltedModalSolve.json?.modal?.autoLocalAxes ?? []).length === (tiltedModalSolve.json?.nodes ?? []).length,
    '结果：模态结果同样透出 autoLocalAxes',
  )
  expect(
    tiltedModalSolve.json?.modal?.autoLocalAxes !== undefined &&
      flatModalSolve.json?.modal?.autoLocalAxes === undefined,
    '结果：轴对齐模态不带 autoLocalAxes 键',
  )

  const nonlinearSolve = await postJson('/api/solve', {
    workspace: 'verify-nonlinear',
    document: tiltedNonlinear,
  })
  expect(nonlinearSolve.status === 200, '真机：共旋板条非线性静力求解成功', nonlinearSolve.text.slice(0, 220))
  const nonlinearCase = (nonlinearSolve.json?.cases ?? []).find((item) => item.name === '非线性')
  const nonlinearNodes = nonlinearSolve.json?.nodes ?? []
  const nonlinearTip = nonlinearCase?.displacements
    ? normalComponent(nonlinearCase.displacements, tipNodeIndex(nonlinearNodes), TILTED)
    : undefined
  expect(
    finite(nonlinearTip) && Math.abs((nonlinearTip + 1.965699) / 1.965699) < 2e-3,
    '数值：共旋悬臂板大挠度 = 内核基准 −1.965699 m（相对 <2e-3）',
    String(nonlinearTip),
  )
  expect(
    nonlinearSolve.json?.provenance?.elementTypes?.includes('plate4-corotational') === true,
    '适配：非线性板条派生 plate4-corotational（不是线性 plate4）',
    String(nonlinearSolve.json?.provenance?.elementTypes),
  )
  const nonlinearPropertyNodes = nonlinearSolve.json?.nodes ?? []
  expect(
    nonlinearPropertyNodes.length === 18,
    '结果：共旋板条 18 结点（9×2，与内核基准同网格）',
    String(nonlinearPropertyNodes.length),
  )

  const membraneSolve = await postJson('/api/solve', {
    workspace: 'verify-membrane',
    document: membrane,
  })
  expect(membraneSolve.status === 200, '真机：纯膜均匀升温求解成功', membraneSolve.text.slice(0, 200))
  const membraneCase = (membraneSolve.json?.cases ?? []).find((item) => item.name === '温度')
  const membraneNodes = membraneSolve.json?.nodes ?? []
  let rightEdgeFx = 0
  for (let index = 0; index < membraneNodes.length; index += 1) {
    const coords = membraneNodes[index].coords
    if (Math.abs(coords[0] - 1) < 1e-12) rightEdgeFx += membraneCase?.reactions?.[index * 6] ?? 0
  }
  const sigma = rightEdgeFx / (0.1 * 1)
  const expectedSigma = (-200e9 * 1.2e-5 * 30) / (1 - 0.3)
  expect(
    Math.abs((sigma - expectedSigma) / expectedSigma) < 1e-9,
    '数值：纯膜均匀升温全约束应力 = −EαΔt/(1−ν)（相对 <1e-9）',
    `σ=${sigma} Pa，解析 ${expectedSigma} Pa`,
  )
  expect(
    membraneSolve.json?.provenance?.elementTypes?.includes('membrane4') === true,
    '适配：纯膜派生 membrane4（线性版）',
    String(membraneSolve.json?.provenance?.elementTypes),
  )
  expect(
    membraneCase?.autoLocalAxes === undefined,
    '结果：轴对齐纯膜不带 autoLocalAxes（旧结果逐位不变）',
  )

  /* ───────────── 2. UI：倾斜面属性 / 结果诊断 ───────────── */
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()
  activePage = page
  const consoleErrors = []
  const failedResponses = []
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('dialog', (dialog) => {
    void dialog.accept()
  })

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )
  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }
  async function waitForTree(timeout = 120_000) {
    await page.waitForFunction(
      () => {
        // P160 删除了左上 `.bio-viewport-hud`：等模型树出组头即可，
        // 再用固定等待让视口完成首帧（不再依赖 HUD 文案）。
        return document.querySelectorAll('[data-group-header]').length > 0
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(600)
  }
  /** 在 UI 里点「求解」，让结果面板拿到本次求解的结果（直接 POST /api/solve 只写服务端状态） */
  async function solveInUi() {
    await page.locator('[role="tab"]', { hasText: '分析' }).first().click().catch(() => {})
    await page.waitForTimeout(250)
    await page.locator('[data-command="struct.analysis.solve"]').first().click({ force: true })
    await page.waitForTimeout(800)
    // 求解参数对话框：直接确认默认值（没有对话框时跳过）。
    const dialog = page.locator('.bio-dialog-layer .bio-dialog').last()
    if ((await dialog.count()) > 0) {
      const confirm = dialog.locator('button', { hasText: /求解|开始|确定/ }).last()
      if ((await confirm.count()) > 0) {
        await confirm.click({ force: true }).catch(() => {})
      }
    }
    // 求解日志对话框先出现（P93 起求解完成 = 对话框里「求解完成」）；它盖住
    // 画布 / 模型树，也会把结果页签挡在外面。P349 起结果独立成「结果」页签，
    // 所以顺序是：等求解完成 → 关对话框 → 切结果页签 → 等 `.bio-results` ready。
    await page.waitForFunction(
      () =>
        (document.body.textContent ?? '').includes('求解完成') ||
        document.querySelector('.bio-results')?.dataset.state === 'ready',
      null,
      { timeout: 240_000, polling: 200 },
    )
    await page.waitForTimeout(400)
    // 求解日志对话框会盖住画布 / 模型树（点选被遮罩吃掉）；点「关闭」再继续。
    const close = page.locator('.bio-dialog-layer button', { hasText: '关闭' }).last()
    if ((await close.count()) > 0) {
      await close.click({ force: true }).catch(() => {})
      await page.waitForTimeout(300)
    }
    // 结果面板在**右栏**（属性 / 分析 / 结果 / 工作区 页签）；切到「结果」再等 ready。
    const rightResultsTab = page.locator('.bio-slot-right .bio-tab', { hasText: '结果' }).first()
    if ((await rightResultsTab.count()) > 0) {
      await rightResultsTab.click()
      await page.waitForTimeout(400)
    } else {
      // 旧布局：右栏是堆叠分区，展开 results 分区。
      const resultsHead = page
        .locator('.bio-stack-section[data-section="results"] > .bio-stack-section-head')
        .first()
      if ((await resultsHead.count()) > 0 && (await resultsHead.getAttribute('aria-expanded')) !== 'true') {
        await resultsHead.click()
        await page.waitForTimeout(250)
      }
    }
    // 结果就绪以服务端工作台登记的 run 为准（UI 结果面板只在切到「结果」页签时挂载）。
    await page.waitForFunction(
      async () => {
        const response = await fetch('/api/struct/state', {
          headers: { accept: 'application/json' },
        })
        const state = await response.json()
        return state.run !== undefined && state.stale === false
      },
      null,
      { timeout: 60_000, polling: 300 },
    )
    await page.waitForTimeout(400)
    note('UI 求解完成')
  }

  /** 右栏切到「属性」页签（求解后默认停在「结果」，属性面板不会挂载）。 */
  async function showProperties() {
    const tab = page.locator('.bio-slot-right .bio-tab', { hasText: '属性' }).first()
    if ((await tab.count()) > 0) {
      await tab.click()
      await page.waitForTimeout(300)
    }
  }

  async function propertyRows() {
    return page.locator('.bio-properties').evaluate((root) => {
      const rows = []
      for (const row of root.querySelectorAll('.bio-ui-form-row')) {
        rows.push({
          label:
            row.querySelector('.bio-ui-form-row-label > span')?.textContent ??
            row.querySelector('.bio-ui-form-row-label')?.textContent ??
            '',
          value: row.querySelector('.bio-properties-value')?.textContent ?? '',
        })
      }
      for (const term of root.querySelectorAll('dl.bio-kv dt')) {
        rows.push({ label: term.textContent ?? '', value: term.nextElementSibling?.textContent ?? '' })
      }
      return rows
    })
  }
  async function propertyValue(label) {
    return (await propertyRows()).find((row) => row.label === label)?.value ?? ''
  }
  async function selectTreeMember(id) {
    const selector = `[data-item-kind="member"][data-item-id="${id}"]`
    const scroller = page.locator('.bio-tree-scroll').first()
    const scrollBy = async (delta) => {
      await scroller
        .evaluate((element, step) => {
          element.scrollTop = Math.min(element.scrollHeight, element.scrollTop + step)
        }, delta)
        .catch(() => {})
      await page.waitForTimeout(90)
    }
    // 模型树是**虚拟列表**：组头 / 成员行只有滚到视口内才进 DOM，且求解后
    // 树会重置到顶部。先向下滚找到「面」（slabs）组，展开，再继续滚到目标行。
    if ((await page.locator('[data-group-header="slabs"]').count()) === 0) {
      for (let step = 0; step < 30; step += 1) {
        if ((await page.locator('[data-group-header="slabs"]').count()) > 0) break
        await scrollBy(120)
      }
    }
    const slabs = page.locator('[data-group-header="slabs"]')
    if ((await slabs.count()) > 0) {
      // 组默认折叠；点一次展开（再点会折叠，所以这里只点一次）。
      await slabs.first().click({ force: true }).catch(() => {})
      await page.waitForTimeout(500)
    }
    for (let step = 0; step < 40; step += 1) {
      if ((await page.locator(selector).count()) > 0) break
      await scrollBy(120)
    }
    const row = page.locator(selector).first()
    if ((await row.count()) === 0) {
      // 虚拟树在求解后可能仍未渲染目标行。底部「构件表」的每一行都可点选，
      // 也是**同一份选择状态**（`view.onSelect({kind:'member'})`），用它兜底。
      await page.locator('.bio-table-tab[data-tab="members"]').first().click().catch(() => {})
      await page.waitForTimeout(300)
      const tableRow = page.locator(`tr[data-row-kind="member"][data-row-id="${id}"]`).first()
      await tableRow.waitFor({ state: 'attached', timeout: 10_000 })
      await tableRow.click({ force: true })
      await page.waitForTimeout(400)
      note(`选择构件 #${id}（构件表）`)
      return
    }
    await row.waitFor({ state: 'attached', timeout: 10_000 })
    await row.scrollIntoViewIfNeeded({ timeout: 10_000 })
    await row.click()
    await page.waitForTimeout(400)
    note(`选择构件 #${id}`)
  }

  async function openWorkspace(workspace, document) {
    const opened = await postJson('/api/struct/open', { document, mode: 'strict', workspace })
    expect(opened.status === 200 && opened.json?.ok === true, `夹具：${workspace} 严格打开`, opened.text.slice(0, 160))
    const solved = await postJson('/api/solve', { workspace })
    expect(solved.status === 200, `真机：${workspace} 工作区求解成功`, solved.text.slice(0, 180))
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
    await solveInUi()
    return solved
  }

  // `/api/solve` 的工作区必须是演示夹具 id（自定义 id 只在 open 时登记文档，
  // 求解端不认）；四份 UI 文档按顺序复用三个夹具 id。
  const uiTilted = await openWorkspace('plate', tiltedLinear)
  expect(uiTilted.json?.cases?.[0]?.name === '恒载', 'UI：倾斜工作区结果含「恒载」')
  await selectTreeMember(1)
  await showProperties()
  const tiltedProperty = await page.locator('.bio-properties').textContent()
  expect(tiltedProperty.includes('板条 1'), '属性面板：选中面构件 板条 1')
  const elementType = await propertyValue('单元类型')
  expect(elementType === 'plate4', '属性面板：线性分析下纯板单元类型 = plate4', elementType)
  expect(
    tiltedProperty.includes('面行为') && tiltedProperty.includes('板'),
    '属性面板：面行为块显示板',
    tiltedProperty.slice(0, 160),
  )
  expect(
    tiltedProperty.includes('倾斜面') && tiltedProperty.includes('局部基'),
    '属性面板：说明倾斜面由内核自动生成结点局部基（P4.2）',
    tiltedProperty.slice(0, 220),
  )
  expect(
    tiltedProperty.includes('非线性时用共旋') && tiltedProperty.includes('屈曲 / 时程 / 施工阶段不支持'),
    '属性面板：面行为提示写出"非线性用共旋 / 屈曲时程阶段不支持"',
    tiltedProperty.slice(0, 260),
  )
  expect(
    !tiltedProperty.includes('仅支持轴对齐') && !tiltedProperty.includes('需要方向约束（结点局部轴 / MPC），归 P4.2'),
    '属性面板：不再显示 P4.1 "仅轴对齐 / 归 P4.2" 旧文案',
  )
  expect(
    (await page.locator('[data-role="auto-local-axes"]').count()) >= 1,
    '结果视图：显示「倾斜面自动局部基（N 个结点）」',
  )
  const autoLocalText = await page.locator('[data-role="auto-local-axes"]').first().textContent()
  expect(autoLocalText.includes('倾斜面自动局部基') && /\d+/.test(autoLocalText), '结果视图：局部基诊断带结点数', String(autoLocalText).slice(0, 120))
  expect(
    (await page.locator('[data-role="auto-constrained"]').count()) >= 1,
    '结果视图：自动约束诊断仍在（倾斜结点按局部基解释）',
  )
  await screenshot('p122-01-tilted-property.png')

  await page.locator('.bio-table-tab[data-tab="results"]').first().click().catch(() => {})
  await page.waitForTimeout(350)
  // 自动局部基诊断在结果面板靠下方（自动约束之后）；截图前滚到它，让证据可见。
  await page.locator('[data-role="auto-local-axes"]').first().scrollIntoViewIfNeeded().catch(() => {})
  await page.waitForTimeout(250)
  await screenshot('p122-02-tilted-result-autolocalaxes.png')

  /* 模态工作区：结果视图显示频率 + 自动局部基 */
  await openWorkspace('plate', tiltedModal)
  const modalTable = (await page.locator('.bio-results').textContent()) ?? ''
  expect(/模态|频率/.test(modalTable), 'UI：模态结果面板显示频率表', modalTable.slice(0, 80))
  // 模态的说明是 `buildModalView.notes` 里的一条纯文本（与静力 case 的
  // data-role 诊断分开渲染），按面板文本核对。
  const modalLocal = modalTable.includes('倾斜面自动局部基')
  expect(
    modalLocal,
    '结果视图：模态同样显示倾斜面自动局部基',
    modalTable.slice(0, 200),
  )
  await page.locator('.bio-result-analysis').first().scrollIntoViewIfNeeded().catch(() => {})
  await page.waitForTimeout(250)
  await screenshot('p122-03-tilted-modal.png')

  /* 非线性工作区：属性面板显示共旋类型 */
  await openWorkspace('cantilever', tiltedNonlinear)
  await selectTreeMember(1)
  const nonlinearElementType = await propertyValue('单元类型')
  expect(
    nonlinearElementType === 'plate4-corotational',
    '属性面板：非线性板条单元类型 = plate4-corotational',
    nonlinearElementType,
  )
  await showProperties()
  const nonlinearProperty = (await page.locator('.bio-properties').textContent()) ?? ''
  expect(
    nonlinearProperty.includes('共旋'),
    '属性面板：面行为提示点名"非线性用共旋"',
    nonlinearProperty.slice(0, 200),
  )
  await screenshot('p122-04-nonlinear-corotational.png')

  /* 轴对齐回归工作区：无 autoLocalAxes 提示 */
  const uiFlat = await openWorkspace('portal-frame', flatLinear)
  const flatCaseJson = (uiFlat.json?.cases ?? []).find((item) => item.name === '恒载')
  expect(
    flatCaseJson?.autoLocalAxes === undefined,
    'UI/API：轴对齐旧模型结果不带 autoLocalAxes',
  )
  expect(
    (await page.locator('[data-role="auto-local-axes"]').count()) === 0,
    '结果视图：轴对齐模型不显示倾斜面自动局部基提示',
  )
  expect(
    (await page.locator('[data-role="auto-constrained"]').count()) >= 1,
    '结果视图：轴对齐纯板仍显示自动约束诊断（P4.1 行为不变）',
  )
  const flatHash = uiFlat.json?.inputHash
  expect(typeof flatHash === 'string' && flatHash.length > 0, '回归：轴对齐模型 inputHash 存在', String(flatHash))
  const flatProbe = flatCaseJson?.displacements?.slice(0, 12) ?? []
  expect(flatProbe.length === 12 && flatProbe.every((value) => Number.isFinite(value)), '回归：轴对齐模型位移探针有限')
  await selectTreeMember(1)
  const flatElementType = await propertyValue('单元类型')
  expect(flatElementType === 'plate4', '属性面板：轴对齐线性纯板仍是 plate4', flatElementType)
  expect(
    (await page.locator('[data-role="surface-behavior-inclined"]').count()) === 0,
    '属性面板：轴对齐面不显示倾斜说明',
  )
  await screenshot('p122-05-flat-legacy.png')

  expect(consoleErrors.length === 0, '控制台：0 个非预期 error', consoleErrors.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '网络：0 个 4xx/5xx 响应', failedResponses.slice(0, 3).join(' | '))
} catch (error) {
  if (activePage !== null) {
    await activePage.screenshot({ path: '/tmp/p122-fail.png' }).catch(() => {})
  }
  note(`FAIL 验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  const passed = checks.filter((check) => check.pass).length
  note(`\n检查项：${checks.length}，PASS ${passed}，FAIL ${checks.length - passed}`)
  note(`截图：p122-01…05；日志：${LOG_PATH}`)
  writeFileSync(
    LOG_PATH,
    [
      `P4.2 UI 真机验收（p122）`,
      `时间：${new Date().toISOString()}`,
      `端口：${PORT}`,
      `数据：${DATA_DIR} / ${WORKSPACE_DIR}`,
      '',
      ...log,
      '',
      ...checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`),
    ].join('\n'),
    'utf8',
  )
  if (child.exitCode === null) child.kill('SIGTERM')
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
}
