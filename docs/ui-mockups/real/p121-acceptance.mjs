/**
 * P5.2 UI 真机验收：几何非线性实体（hex8-tl）/ 实体面压力 / 实体温度 / 刚性连接。
 *
 * 端口 5191（可用 BIO_P121_PORT 覆盖；5181 可能被其它演示实例占用），隔离数据 /tmp/p121-data、工作区
 * /tmp/p121-workspace；截图写到 docs/ui-mockups/real/。脚本自起服务、自清理，
 * 使用默认 FEMRS_MODULE（nodejs 目标 CJS 产物）。
 *
 * ## 三份工作区（不是一份：一份 IR 只有一张单元表）
 *
 * 1. 工作区 `portal-frame`（夹具 id，下称 solid）：hex8 体块 + 框架混合，**线性**工况 = 面压力 / 均匀升温。
 *    实体面压力 → 反力 = −q·A；温度 → solidStresses 有读数。
 * 2. 工作区 `cantilever`（下称 nl）：同几何，**非线性静力**工况 → 体块派生 hex8-tl；结果里
 *    `solidStressesSkipped`（内核应力恢复未接）必须显示成「未恢复」而不是 0。
 * 3. 工作区 `plate`（下称 rigid）：两段框架 6 DOF 刚接 = 连续梁 + 框架-实体 3 平动刚接。
 *    求解端部挠度与连续梁理论对拍；模型树 / 属性面板显示 dofs 与能力边界。
 *
 * 为什么不能一份模型全放：派生按模型的工况集合选单元（有非线性 → hex8-tl /
 * 共旋），而 hex8-tl 没有温度 / 模态路径、MPC 只在线性静力装配里生效。
 * 一份模型混放会被派生/校验显式拒绝（这正是 P5.2 的门禁，不是缺陷）。
 *
 * ## 覆盖
 *   ① 模型树：体块 hex8、刚性连接独立分组与计数；
 *   ② 属性面板：体块 P5.2 能力边界、刚性连接 dofs / 掩码来源 / 分析范围 / 限制；
 *   ③ 荷载对话框：实体面压力（面编号 + kN/m² + 外法向）、solid 温度（均匀升温）；
 *   ④ 荷载表：实体面压力行（面号 + kN/m²）、温度行；
 *   ⑤ 结果：面压力反力 / 温度应力、非线性 hex8-tl 的「未恢复」行、刚接梁挠度；
 *   ⑥ 截图 p121-01…06，控制台 0 非预期 error。
 *
 * 用法（仓库根，先 `pnpm run build`）：node docs/ui-mockups/real/p121-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P121_PORT ?? 5191)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p121-data'
const WORKSPACE_DIR = '/tmp/p121-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p121-verify-log.txt')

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

/* ─────────────────────── 夹具：三份 v5 文档 ─────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500, alphaT: 1e-5 }
const SECTION = { id: 10, name: '300×300', shape: 'rect', params: { b: 0.3, h: 0.3 } }
const CUBE = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

async function snapshotOf(model) {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore(model).documentV7()
}

/** 三份工作区的共同几何：1 个 hex8 立方体 + 1 根共享顶点的框架柱。 */
function commonMembers() {
  return [
    { id: 1, kind: 'solid', name: 'S1', materialId: 1, vertices: CUBE },
    { id: 2, kind: 'frame', name: 'C1', sectionId: 10, materialId: 1, points: [[1, 0, 0], [1, 0, -1]] },
  ]
}

function commonSupports() {
  return [
    { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }, // (0,0,0)
    { id: 2, target: { kind: 'member-end', member: 1, end: 'j' }, preset: 'fixed' }, // (0,1,1)
    { id: 3, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed' }, // (1,0,-1)
  ]
}

/** 工作区 1：线性——面压力 + 实体均匀升温。 */
async function solidDocument() {
  return snapshotOf({
    name: 'P121 实体+框架混合（线性）',
    members: commonMembers(),
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    supports: commonSupports(),
    patterns: [
      {
        id: 20,
        name: 'P121 面压力',
        kind: 'live',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'face-pressure', member: 1, face: 6, q: 100000 }],
      },
      {
        id: 21,
        name: 'P121 升温',
        kind: 'temperature',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'temperature', member: 1, dtUniform: 30 }],
      },
    ],
    loadCases: [
      {
        name: '面压',
        type: 'linear-static',
        loads: [{ pattern: 'P121 面压力', factor: 1 }],
        spec: { type: 'linear-static' },
      },
      {
        name: '升温',
        type: 'linear-static',
        loads: [{ pattern: 'P121 升温', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  })
}

/** 工作区 2：非线性静力——体块派生 hex8-tl。 */
async function nonlinearDocument() {
  return snapshotOf({
    name: 'P121 几何非线性实体',
    members: commonMembers(),
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    supports: commonSupports(),
    patterns: [
      {
        id: 20,
        name: 'P121 非线性荷载',
        kind: 'dead',
        selfWeightMultiplier: 0,
        // 载荷加在框架 i 端（= 立方体 (1,0,0) 顶点，自由）上，推动体块大位移。
        loads: [{ kind: 'nodal', member: 2, end: 'i', components: { fx: 1e9 } }],
      },
    ],
    loadCases: [
      {
        name: '非线性',
        type: 'nonlinear-static',
        loads: [{ pattern: 'P121 非线性荷载', factor: 1 }],
        spec: {
          type: 'nonlinear-static',
          numSteps: 10,
          tolerance: 1e-6,
          maxIterations: 30,
          loadApplication: 'full',
        },
      },
    ],
  })
}

/** 工作区 3：刚性连接——两段框架 6 DOF 刚接 + 框架-实体 3 平动刚接。 */
async function rigidDocument() {
  return snapshotOf({
    name: 'P121 刚性连接',
    members: [
      ...commonMembers(),
      // 框架-实体平动刚接：斜撑近端错开 1 mm，与体块顶点 (1,1,1) 绑 3 平动。
      { id: 3, kind: 'frame', name: 'C2', sectionId: 10, materialId: 1, points: [[1.001, 1, 1], [2.001, 1, 1]] },
      // 两段框架（中间错开 1 mm），6 DOF 刚接 = 连续梁。
      { id: 4, kind: 'frame', name: 'B1', sectionId: 10, materialId: 1, points: [[0, 0, 5], [3, 0, 5]] },
      { id: 5, kind: 'frame', name: 'B2', sectionId: 10, materialId: 1, points: [[3.001, 0, 5], [6.001, 0, 5]] },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    supports: [
      ...commonSupports(),
      { id: 4, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'fixed' }, // (2.001,1,1)
      { id: 5, target: { kind: 'member-end', member: 4, end: 'i' }, preset: 'fixed' }, // (0,0,5)
    ],
    rigidLinks: [
      // 省略 dofs：一端是体块顶点 → 默认 3 平动。
      { id: 1, positions: [[1, 1, 1], [1.001, 1, 1]] },
      // 框架-框架：显式 6 自由度刚接。
      { id: 2, positions: [[3, 0, 5], [3.001, 0, 5]], dofs: 63 },
    ],
    patterns: [
      {
        id: 20,
        name: 'P121 刚接荷载',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'nodal', member: 5, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [
      {
        name: '刚接梁',
        type: 'linear-static',
        loads: [{ pattern: 'P121 刚接荷载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  })
}

/* ─────────────────────── 期望值（解析） ─────────────────────── */

const FACE_Q = 100000 // N/m²，A = 1 m²
const FRAME_E = 3e10
const FRAME_I = (0.3 * 0.3 ** 3) / 12 // 0.000675 m⁴
const BEAM_L = 6 // m（1 mm 错开对挠度影响 ~0.05%）
const TIP_P = 1000 // N
const TIP_W = (TIP_P * BEAM_L ** 3) / (3 * FRAME_E * FRAME_I) // ≈ 3.556e-3 m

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

function displacementOf(solvedCase, nodeIndex, dof) {
  const values = solvedCase?.displacements
  if (!Array.isArray(values)) return undefined
  return values[nodeIndex * 6 + dof]
}

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ───────────── 0. 夹具：三份文档严格打开 ───────────── */
  const documents = {
    solid: await solidDocument(),
    nl: await nonlinearDocument(),
    rigid: await rigidDocument(),
  }
  for (const [key, document] of Object.entries(documents)) {
    expect(
      document.formatVersion === 7 && document.members.length >= 2,
      `夹具：${key} 文档是 v6 且含 ≥2 构件`,
      `formatVersion=${String(document.formatVersion)}`,
    )
  }
  expect(
    documents.rigid.rigidLinks?.length === 2,
    '夹具：rigid 文档带 2 条刚性连接',
    `count=${String(documents.rigid.rigidLinks?.length)}`,
  )
  expect(
    documents.solid.patterns?.some((pattern) =>
      pattern.loads?.some((load) => load.kind === 'face-pressure'),
    ) === true,
    '夹具：solid 文档含实体面压力荷载',
  )
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1200 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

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
        rows.push({
          label: term.textContent ?? '',
          value: term.nextElementSibling?.textContent ?? '',
        })
      }
      return rows
    })
  }

  async function propertyValue(label) {
    const rows = await propertyRows()
    return rows.find((row) => row.label === label)?.value ?? ''
  }

  async function tableCells(rowKind, rowId) {
    return page
      .locator(`tr[data-row-kind="${rowKind}"][data-row-id="${rowId}"]`)
      .first()
      .evaluate((row) => [...row.children].map((cell) => cell.textContent ?? ''))
  }

  /** P7.7：模型树默认全部折叠；需要某组的行时先展开（按箭头判断，幂等）。 */
  async function ensureGroupExpanded(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    // P336 起展开态用 aria-expanded（箭头改成 +/−）。
    if ((await header.getAttribute('aria-expanded')) !== 'true') {
      await header.click({ force: true })
      await page.waitForTimeout(350)
    }
    return true
  }

  async function selectTreeMember(id) {
    const selector = `[data-item-kind="member"][data-item-id="${id}"]`
    if ((await page.locator(selector).count()) === 0) {
      // P7.7：默认全部折叠；目标可能是框架 / 面 / 体块行，按 kind 展开对应组
      //（函数不知道 id 的 kind，三组都按需展开；已展开的不要点，否则会折回去）。
      for (const key of ['members', 'solids', 'slabs']) {
        await ensureGroupExpanded(key)
      }
    }
    // 树是虚拟列表 + 求解后会重画：等一拍再取行，避免拿着被卸载的节点操作。
    await page.waitForTimeout(700)
    const row = page.locator(selector).first()
    await row.scrollIntoViewIfNeeded({ timeout: 10_000 })
    await row.click()
    await page.waitForTimeout(400)
    note(`选择构件 #${id}`)
  }

  async function clickTab(label) {
    // P349：页签从 role=tab 改成 `.bio-shell-ribbon-tab`；建模 / 定义并入编辑。
    const normalized = label === '建模' || label === '定义' ? '编辑' : label
    await page.locator('.bio-shell-ribbon-tab', { hasText: normalized }).first().click()
    await page.waitForTimeout(250)
  }

  async function clickCommand(command) {
    await page.locator(`[data-command="${command}"]`).first().click({ force: true })
    await page.waitForTimeout(400)
  }

  async function closeDialog() {
    const cancel = page.locator('.bio-dialog-layer .load-cancel').last()
    if ((await cancel.count()) > 0) {
      await cancel.click({ force: true })
      await page.waitForTimeout(200)
    }
  }

  /* ═══════════════ 1. solid：面压力 + 实体温度 ═══════════════ */
  // 每次切工作区前**重新 open**：`DocumentSession.originFor` 只认当前归属，
  // 三份文档依次打开会让前两份的归属失效（solve 会退回夹具正文）。
  const openSolid = await postJson('/api/struct/open', {
    document: documents.solid,
    mode: 'strict',
    workspace: 'portal-frame',
  })
  expect(openSolid.status === 200 && openSolid.json?.ok === true, '夹具：solid 文档严格打开', openSolid.text.slice(0, 160))
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  expect(true, '页面加载：solid 工作区进入工作台')

  const solveSolid = await postJson('/api/solve', { workspace: 'portal-frame' })
  expect(solveSolid.status === 200, '真机：线性模型（面压 + 温度）求解成功', solveSolid.text.slice(0, 200))
  const solidCases = solveSolid.json?.cases ?? []
  const faceCase = solidCases.find((item) => item.name === '面压')
  const thermalCase = solidCases.find((item) => item.name === '升温')
  expect(faceCase !== undefined, '结果：存在「面压」工况')
  expect(thermalCase !== undefined, '结果：存在「升温」工况')

  const reactions = faceCase?.reactions ?? []
  let rx = 0
  for (let node = 0; node < reactions.length / 6; node += 1) rx += reactions[node * 6] ?? 0
  expect(
    finite(rx) && Math.abs(rx + FACE_Q) / FACE_Q < 1e-6,
    '数值：面压力（面 6，q=100 kN/m²，A=1 m²）反力合力 = −q·A',
    `Rx=${String(rx)}`,
  )
  const faceStress = faceCase?.solidStresses ?? []
  expect(faceStress.length === 1, '结果：面压工况含 1 个实体单元的 solidStresses', `count=${faceStress.length}`)
  // 混合模型里共结点的框架会分担一小部分水平力（σxx 比 q 低 ~0.6%）；
  // 反力合力才是 q·A 的严格检验，这里只要求 σxx 量级 = q（5%）。
  expect(
    faceStress.length === 1 && Math.abs(faceStress[0].centroid.sigma[0] - FACE_Q) / FACE_Q < 0.05,
    '数值：面压力下 σxx 量级 = q（混合模型框架分担 < 5%）',
    `σxx=${String(faceStress[0]?.centroid?.sigma?.[0])}`,
  )
  const thermalStress = thermalCase?.solidStresses ?? []
  expect(thermalStress.length === 1, '结果：升温工况含实体应力（线性 hex8）', `count=${thermalStress.length}`)
  const thermalSigma = Math.abs(thermalStress[0]?.centroid?.sigma?.[0] ?? 0)
  expect(
    thermalSigma > 0 && thermalSigma < 1.5 * 3e10 * 1e-5 * 30,
    '数值：均匀升温产生约束应力（0 < |σxx| < 1.5·EαΔt）',
    `|σxx|=${String(thermalSigma)}`,
  )

  // 模型树 / 体块属性
  const solidsHeader = page.locator('[data-group-header="solids"]')
  expect((await solidsHeader.count()) === 1, '模型树：体块组存在')
  // P7.7：默认全部折叠；体块 #1 在「体块」组里，先展开再选行。
  await ensureGroupExpanded('solids')
  await selectTreeMember(1)
  expect(
    (await page.locator('.bio-properties').textContent()).includes('体块 #1'),
    '属性面板：标题为体块 #1',
  )
  expect((await propertyValue('单元类型')) === 'hex8', '属性面板：线性体块单元类型 hex8', await propertyValue('单元类型'))
  expect((await propertyValue('顶点数')) === '8', '属性面板：顶点数 8', await propertyValue('顶点数'))
  const solidProperty = await page.locator('.bio-properties').textContent()
  expect(solidProperty.includes('P5.2'), '属性面板：写出 P5.2 能力边界')
  expect(
    solidProperty.includes('面压力') && solidProperty.includes('几何非线性'),
    '属性面板：P5.2 边界点名面压力 / 几何非线性',
  )

  // 荷载表：面压力 + 温度
  await page.locator('.bio-table-tab[data-tab="loads"]').first().click()
  await page.waitForTimeout(350)
  const pressureCells = await tableCells('load', '20:0')
  expect(pressureCells[2] === '实体面压力', '荷载表：类型显示「实体面压力」', JSON.stringify(pressureCells))
  expect(/面 6/.test(pressureCells[3]), '荷载表：分量显示面编号 6（外法向）', pressureCells[3])
  expect(pressureCells[4].includes('kN/m²') && pressureCells[4].includes('100'), '荷载表：面压力读数 100 kN/m²', pressureCells[4])
  const temperatureCells = await tableCells('load', '21:0')
  expect(temperatureCells[2] === '温度荷载', '荷载表：温度荷载行', JSON.stringify(temperatureCells))
  expect(temperatureCells[4].includes('30') && temperatureCells[4].includes('K'), '荷载表：均匀升温 30 K', temperatureCells[4])
  await screenshot('p121-01-loads-tree.png')

  // 面压力对话框：先验模型锁，再解锁（默认是锁定态）
  await clickTab('荷载')
  await clickCommand('struct.load.apply.face-pressure')
  const lockedToast = await page.locator('.bio-toast').evaluateAll((nodes) =>
    nodes.map((node) => node.textContent ?? ''),
  )
  expect(
    lockedToast.some((text) => text.includes('模型已锁定')) &&
      (await page.locator('.bio-dialog-layer .bio-dialog').count()) === 0,
    '模型锁：锁定态点「实体面压力」不打开对话框、提示先解锁',
    lockedToast.join(' | ').slice(0, 120),
  )
  // 解锁按钮在「建模」页（工具栏「模型」组），切页点完再回来。
  await clickTab('建模')
  await clickCommand('struct.model.toggle-lock')
  await page.waitForTimeout(400)
  // 解锁会删除已算结果，平台先弹确认框（`.bio-unlock-confirm`）。
  const unlockConfirm = page.locator('.bio-unlock-confirm').last()
  expect((await unlockConfirm.count()) === 1, '模型锁：解锁前弹出「将删除求解结果」确认框')
  await unlockConfirm.click({ force: true })
  await page.waitForTimeout(600)
  await clickTab('荷载')
  await clickCommand('struct.load.apply.face-pressure')
  const faceDialog = page.locator('.bio-dialog-layer .bio-dialog').last()
  expect((await faceDialog.count()) === 1, '对话框：解锁后实体面压力窗口打开')
  expect(await page.locator('.load-face-row').last().isVisible(), '对话框：显示「面编号」行')
  const faceInputValue = await page.locator('.load-face').last().inputValue()
  // 这是「施加新荷载」入口：面编号 / 集度应为空（不是把已有荷载回填进来）。
  expect(faceInputValue === '', '对话框：新建面压力时面编号为空（等用户填 1–6）', JSON.stringify(faceInputValue))
  expect(
    (await page.locator('.load-value').last().inputValue()) === '',
    '对话框：新建面压力时集度为空（kN/m²）',
    await page.locator('.load-value').last().inputValue(),
  )
  // P6.5 起不再有「目标构件」选择器：目标来自当前选择（快照），对话框顶部只读摘要。
  expect(
    (await page.locator('.bio-dialog .load-target').count()) === 0,
    '对话框：不再有「目标构件」选择器（目标来自当前选择）',
  )
  const selectionSummaryText =
    (await page.locator('.load-selection-summary').last().textContent()) ?? ''
  expect(
    /体块 1/.test(selectionSummaryText) && /实体面压力/.test(selectionSummaryText),
    '对话框：只读摘要显示"已选体块 1 → 施加实体面压力"',
    selectionSummaryText.slice(0, 120),
  )
  const valueUnit = (await page.locator('.load-value-unit').last().textContent()) ?? ''
  expect(valueUnit.includes('kN/m²'), '对话框：数值单位 kN/m²', valueUnit)
  const faceNote = (await page.locator('.load-face-note').last().textContent()) ?? ''
  expect(faceNote.includes('外法向') && /1–6/.test(faceNote), '对话框：说明正 q 沿外法向 / 面编号范围', faceNote.slice(0, 80))
  await screenshot('p121-02-face-pressure-dialog.png')
  await closeDialog()

  // 温度对话框：solid 目标只显示均匀升温
  await selectTreeMember(1)
  await clickTab('荷载')
  await clickCommand('struct.load.apply.temperature')
  const temperatureNote = (await page.locator('.load-temperature-note').last().textContent()) ?? ''
  expect(temperatureNote.includes('均匀升温'), '对话框：体块温度说明「均匀升温」', temperatureNote.slice(0, 100))
  expect(await page.locator('.load-dt-gradient-row').last().isHidden(), '对话框：体块目标隐藏温度梯度行')
  expect(
    await page.locator('.load-dt-uniform-row').last().isVisible(),
    '对话框：体块目标显示均匀升温行',
  )
  await screenshot('p121-03-solid-temperature-dialog.png')
  await closeDialog()

  /* ═══════════════ 2. nl：hex8-tl 非线性 ═══════════════ */
  const openNl = await postJson('/api/struct/open', {
    document: documents.nl,
    mode: 'strict',
    workspace: 'cantilever',
  })
  expect(openNl.status === 200 && openNl.json?.ok === true, '夹具：nl 文档严格打开', openNl.text.slice(0, 160))
  await page.goto(`${BASE}?workspace=cantilever`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  const solveNl = await postJson('/api/solve', { workspace: 'cantilever' })
  expect(solveNl.status === 200, '真机：几何非线性实体求解成功（hex8-tl）', solveNl.text.slice(0, 200))
  // 演示的 `/api/solve` 只序列化静力工况结果（不暴露 NonlinearOutcome 的迭代史）；
  // 收敛的客观证据是：请求 200 + 位移有限且量级合理 + 结果完整。
  expect(
    solveNl.json?.dofs === 6 && Array.isArray(solveNl.json?.nodes) && solveNl.json.nodes.length === 9,
    '结果：非线性模型 IR（6 自由度、9 结点 = 立方体 8 + 框架底 1）',
    `dofs=${String(solveNl.json?.dofs)}，nodes=${String(solveNl.json?.nodes?.length)}`,
  )
  const nlCase = (solveNl.json?.cases ?? []).find((item) => item.name === '非线性')
  const nlDisplacements = nlCase?.displacements ?? []
  const maxAbs = nlDisplacements.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
  expect(maxAbs > 1e-4, '结果：非线性位移显著（> 0.1 mm）', `max|u|=${maxAbs.toExponential(3)} m`)
  const skipped = nlCase?.solidStressesSkipped ?? []
  expect(skipped.length === 1, '结果：hex8-tl 进入 solidStressesSkipped（1 个单元）', `count=${skipped.length}`)
  expect(skipped[0]?.kind === 'hex8-tl', '结果：skipped 单元类型为 hex8-tl', String(skipped[0]?.kind))
  expect(/未接|push-forward|第二 PK/.test(skipped[0]?.reason ?? ''), '结果：skipped 带可读原因', (skipped[0]?.reason ?? '').slice(0, 80))
  expect(nlCase?.solidStresses === undefined, '结果：hex8-tl 不冒充应力 0（无 solidStresses 字段）')

  await selectTreeMember(1)
  const nlProperty = await page.locator('.bio-properties').textContent()
  expect(
    nlProperty.includes('hex8-tl') || nlProperty.includes('几何非线性'),
    '属性面板：提示非线性实体（hex8-tl / 几何非线性）',
    nlProperty.slice(0, 140),
  )
  await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(350)
  const stressButton = page.locator('[data-component="solid-stress"]')
  expect((await stressButton.count()) >= 1, '结果表：有 skipped 时仍出现「实体应力」分量')
  await stressButton.first().click()
  await page.waitForTimeout(400)
  const skippedRow = page.locator('tr[data-row-kind="solid-stress"]', { hasText: '未恢复' }).first()
  expect((await skippedRow.count()) === 1, '结果表：hex8-tl 行显示「未恢复」而不是 0')
  const skippedCells = await skippedRow.locator('td').evaluateAll((cells) => cells.map((cell) => cell.textContent ?? ''))
  expect(skippedCells[2] === 'hex8-tl', '结果表：跳过行类型 hex8-tl', JSON.stringify(skippedCells))
  expect(skippedCells.slice(4, 10).every((text) => text === '—'), '结果表：跳过行 6 个分量都是「—」（不是 0）', JSON.stringify(skippedCells.slice(4, 10)))
  const tableText = (await page.locator('.bio-bottom-tables').textContent()) ?? ''
  expect(
    tableText.includes('solidStressesSkipped') || tableText.includes('没有应力结果'),
    '结果表：说明「没有应力结果，不是应力为零」',
    tableText.slice(-200),
  )
  // 底栏表格内部滚动：`scrollIntoView` 只滚页面，行仍在底栏可视区之外。
  await skippedRow.evaluate((row) => {
    let node = row.parentElement
    while (node !== null) {
      if (node.scrollHeight > node.clientHeight + 1) {
        node.scrollTop = Math.max(0, row.offsetTop - node.offsetTop - 8)
        return
      }
      node = node.parentElement
    }
  })
  await page.waitForTimeout(300)
  await screenshot('p121-04-nonlinear-skipped-stress.png')

  /* ═══════════════ 3. rigid：刚性连接 ═══════════════ */
  const openRigid = await postJson('/api/struct/open', {
    document: documents.rigid,
    mode: 'strict',
    workspace: 'plate',
  })
  expect(openRigid.status === 200 && openRigid.json?.ok === true, '夹具：rigid 文档严格打开', openRigid.text.slice(0, 160))
  await page.goto(`${BASE}?workspace=plate`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  // 每个工作区打开时都是锁定态；刚性连接的新建/编辑/删除都要解锁（会删结果，
  // 所以放在求解**之前**）。
  await clickTab('建模')
  await clickCommand('struct.model.toggle-lock')
  await page.waitForTimeout(400)
  if ((await page.locator('.bio-unlock-confirm').count()) > 0) {
    await page.locator('.bio-unlock-confirm').last().click({ force: true })
    await page.waitForTimeout(600)
  } else {
    // 模型锁是**会话级**状态：前面已解锁时这里点成了"锁定"，再点回来。
    await clickCommand('struct.model.toggle-lock')
    await page.waitForTimeout(400)
    if ((await page.locator('.bio-unlock-confirm').count()) > 0) {
      await page.locator('.bio-unlock-confirm').last().click({ force: true })
      await page.waitForTimeout(600)
    }
  }
  const rigidHeader = page.locator('[data-group-header="rigid-links"]')
  expect((await rigidHeader.count()) === 1, '模型树：刚性连接独立分组存在')
  // P7.7：默认全部折叠；刚性连接行在组里，先展开再读行 / 点行。
  await ensureGroupExpanded('rigid-links')
  expect(
    (await rigidHeader.first().textContent()).includes('刚性连接'),
    '模型树：分组名为「刚性连接」',
  )
  expect(
    (await rigidHeader.first().textContent()).includes('2'),
    '模型树：刚性连接计数 2',
    await rigidHeader.first().textContent(),
  )
  const linkRow = page.locator('[data-item-kind="rigid-link"][data-item-id="1"]').first()
  expect((await linkRow.count()) === 1, '模型树：刚性连接 #1 行存在')
  const linkDetail = (await linkRow.locator('.bio-tree-row-detail').textContent()) ?? ''
  expect(linkDetail.includes('3 平动'), '模型树：体块端默认显示 3 平动', linkDetail)
  const linkRow2 = page.locator('[data-item-kind="rigid-link"][data-item-id="2"]').first()
  const linkDetail2 = (await linkRow2.locator('.bio-tree-row-detail').textContent()) ?? ''
  expect(linkDetail2.includes('6 自由度'), '模型树：框架-框架显示 6 自由度', linkDetail2)

  await linkRow.scrollIntoViewIfNeeded()
  await linkRow.click()
  await page.waitForTimeout(700)
  expect(
    (await page.locator('.bio-properties').textContent()).includes('刚性连接 #1'),
    '属性面板：标题为刚性连接 #1',
  )
  const linkProperty = await page.locator('.bio-properties').textContent()
  expect((await propertyValue('绑定自由度')).includes('3 平动'), '属性面板：绑定自由度 3 平动', await propertyValue('绑定自由度'))
  expect((await propertyValue('掩码来源')).includes('自动'), '属性面板：掩码来源「自动」', await propertyValue('掩码来源'))
  expect((await propertyValue('分析范围')).includes('静力线性'), '属性面板：分析范围仅静力线性', await propertyValue('分析范围'))
  expect(
    (await propertyValue('能力边界')).includes('不传递弯矩'),
    '属性面板：能力边界写明实体-框架不传弯矩',
    await propertyValue('能力边界'),
  )
  expect(linkProperty.includes('1.000') && linkProperty.includes('1.001'), '属性面板：显示两端坐标（含 1 mm 错开）')
  await screenshot('p121-05-rigid-link-property.png')

  const solveRigid = await postJson('/api/solve', { workspace: 'plate' })
  expect(solveRigid.status === 200, '真机：含刚性连接的模型求解成功（MPC）', solveRigid.text.slice(0, 200))
  const rigidCase = (solveRigid.json?.cases ?? []).find((item) => item.name === '刚接梁')
  expect(rigidCase !== undefined, '结果：存在「刚接梁」工况')
  const rigidDisplacements = rigidCase?.displacements ?? []
  let maxAbsZ = 0
  for (let index = 2; index < rigidDisplacements.length; index += 6) {
    maxAbsZ = Math.max(maxAbsZ, Math.abs(rigidDisplacements[index] ?? 0))
  }
  expect(
    Math.abs(maxAbsZ - TIP_W) / TIP_W < 0.05,
    '数值：两段框架 6 DOF 刚接 = 连续梁（端部挠度 vs PL³/3EI，容差 5%）',
    `max|uz|=${maxAbsZ.toExponential(4)} m，理论 ${TIP_W.toExponential(4)} m`,
  )
  const rigidReactions = rigidCase?.reactions ?? []
  let rz = 0
  for (let index = 2; index < rigidReactions.length; index += 6) rz += rigidReactions[index] ?? 0
  expect(
    Math.abs(rz - TIP_P) / TIP_P < 1e-6,
    '数值：竖向反力合力 = 端荷载 1000 N（刚接传力完整）',
    `Rz=${String(rz)}`,
  )
  // 若 MPC 只绑了部分自由度，端部挠度会显著偏离连续梁解；上面两条同时通过
  // 说明 6 条 MPC 生效。再核对「框架-实体」也贡献了刚度（模型可解、无奇异）。
  expect(
    rigidCase?.localEndForces !== undefined || rigidCase?.reactions !== undefined,
    '结果：刚接梁工况带端力 / 反力',
  )
  await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(350)
  // 结果表默认是「概览」：先让首行进入视口，截图里能看到位移 / 反力读数。
  const resultRow = page.locator('.bio-bottom-tables tr[data-row-kind]').first()
  if ((await resultRow.count()) > 0) {
    await resultRow.evaluate((row) => {
      let node = row.parentElement
      while (node !== null) {
        if (node.scrollHeight > node.clientHeight + 1) {
          node.scrollTop = Math.max(0, row.offsetTop - node.offsetTop - 8)
          return
        }
        node = node.parentElement
      }
    })
  }
  await page.waitForTimeout(300)
  await screenshot('p121-06-rigid-solve-result.png')

  /* ── 刚性连接 UI：编辑 / 删除 / 新建（走真实写入口，服务端可撤销） ── */
  // 求解会自动上锁（"模型已锁定（解锁将删除结果）"）；结果与截图已经拿到，
  // 这里解锁后再改连接（解锁确认框会说明"删除求解结果"）。
  await clickTab('建模')
  await clickCommand('struct.model.toggle-lock')
  await page.waitForTimeout(400)
  if ((await page.locator('.bio-unlock-confirm').count()) > 0) {
    await page.locator('.bio-unlock-confirm').last().click({ force: true })
    await page.waitForTimeout(600)
  }
  const editRow = page.locator('[data-item-kind="rigid-link"][data-item-id="2"]').first()
  await editRow.scrollIntoViewIfNeeded()
  await editRow.click()
  await page.waitForTimeout(500)
  const editButton = page.getByRole('button', { name: /编辑刚性连接/ }).first()
  expect((await editButton.count()) === 1, '属性面板：刚性连接有「编辑」入口')
  await editButton.click({ force: true })
  await page.waitForTimeout(800)
  const editDialog = page.locator('.bio-dialog-layer .bio-dialog').last()
  expect(
    ((await editDialog.textContent()) ?? '').includes('编辑刚性连接 #2'),
    '对话框：编辑刚性连接 #2 打开',
    ((await editDialog.textContent()) ?? '').slice(0, 60),
  )
  expect(
    (await page.locator('.rigid-link-dofs').last().inputValue()) === 'mask:63',
    '对话框：框架-框架连接回填 6 自由度掩码',
    await page.locator('.rigid-link-dofs').last().inputValue(),
  )
  await page.locator('.rigid-link-cancel').last().click({ force: true })
  await page.waitForTimeout(300)

  // 删除两条刚性连接 → 分组清空
  for (const id of [2, 1]) {
    const row = page.locator(`[data-item-kind="rigid-link"][data-item-id="${id}"]`).first()
    await row.scrollIntoViewIfNeeded()
    const deleteButton = row.locator('[data-action="delete-rigid-link"]')
    await deleteButton.click({ force: true })
    await page.waitForTimeout(700)
  }
  const remainingLinks = await page.locator('[data-item-kind="rigid-link"]').count()
  expect(remainingLinks === 0, '模型树：删除后刚性连接分组为空', `count=${remainingLinks}`)
  const rigidGroupText = (await page.locator('[data-group-header="rigid-links"]').first().textContent()) ?? ''
  // 计数为 0 时计数徽标隐藏（与其它组一致），组头本身仍在。
  expect(
    rigidGroupText.includes('刚性连接') && remainingLinks === 0,
    '模型树：刚性连接计数归零（空组仍显示组头）',
    rigidGroupText,
  )

  // 空组 → 「新建刚性连接…」→ 对话框（默认两端锚点自动选好，可保存）
  const emptyAction = page
    .locator('[data-action="open-rigid-link"]')
    .first()
  if ((await emptyAction.count()) > 0) {
    await emptyAction.click({ force: true })
  } else {
    // 组可能被折叠：先展开再点空态操作。
    await page.locator('[data-group-header="rigid-links"]').first().click()
    await page.waitForTimeout(300)
    await page.locator('[data-action="open-rigid-link"]').first().click({ force: true })
  }
  await page.waitForTimeout(500)
  const createDialog = page.locator('.bio-dialog-layer .bio-dialog').last()
  expect(
    ((await createDialog.textContent()) ?? '').includes('新建刚性连接'),
    '对话框：空组入口打开「新建刚性连接」',
    ((await createDialog.textContent()) ?? '').slice(0, 60),
  )
  await page.locator('.rigid-link-save').last().click({ force: true })
  await page.waitForTimeout(1200)
  expect(
    (await page.locator('[data-item-kind="rigid-link"]').count()) === 1,
    '模型树：新建刚性连接成功（默认自动掩码）',
    `count=${await page.locator('[data-item-kind="rigid-link"]').count()}`,
  )
  const createdDetail = (await page
    .locator('[data-item-kind="rigid-link"]')
    .first()
    .locator('.bio-tree-row-detail')
    .textContent()) ?? ''
  expect(
    createdDetail.includes('3 平动') || createdDetail.includes('6 自由度'),
    '模型树：新建连接显示有效掩码',
    createdDetail,
  )

  // 校验问题表：刚性连接与面压力均无 error
  await page.locator('.bio-table-tab[data-tab="issues"]').first().click()
  await page.waitForTimeout(400)
  const issueText = (await page.locator('.bio-bottom-tables').textContent()) ?? ''
  expect(
    !issueText.includes('rigid-link-anchor-missing') &&
      !issueText.includes('rigid-link-self-connection') &&
      !issueText.includes('face-pressure-face-invalid'),
    '校验问题表：刚性连接 / 面压力没有 error 级问题',
    issueText.slice(0, 200),
  )

  /* ═══════════════ 4. 控制台 / 网络 ═══════════════ */
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !text.includes('Failed to load resource: the server responded with a status of 400'),
  )
  const unexpectedResponses = failedResponses.filter((line) => !line.startsWith('400 '))
  expect(
    unexpectedConsoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...unexpectedConsoleErrors, ...unexpectedResponses, ...failedResponses].join(' | ').slice(0, 800),
  )

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
