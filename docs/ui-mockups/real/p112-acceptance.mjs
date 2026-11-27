/**
 * P7 面截面真机验收：定义对话框建面截面 / 模型树与构件表显示厚度 / 属性面板
 * 就地改厚度 / 真机求解的 t³ 挠度比 / 锁定态禁用。
 *
 * 端口 5199（可用 BIO_P112_PORT 覆盖；被占用时自动顺延到 5209、5219…），
 * 隔离数据 /tmp/p112-data、工作区 /tmp/p112-workspace；截图写到
 * docs/ui-mockups/real/。脚本自起服务、自清理，使用默认 FEMRS_MODULE
 * （nodejs 目标 CJS 产物）。运行前先 `pnpm run build`。
 *
 * 夹具模型（用 `StructModelStore.snapshot()` 补齐必填字段，不手写 schema）：
 * 4 m × 4 m 方板，2×2 个四边形壳单元（每块 2 m），三个角点铰接、对角自由点
 * 受 10 kN 竖向集中力。板厚只由面截面 `params.thickness` 决定：
 *  - t=150 mm 的挠度 δ150，t=250 mm 的挠度 δ250；
 *  - 薄板弯曲刚度 D = E·t³/(12(1−ν²))，挠度 ∝ 1/t³，所以
 *    δ150/δ250 ≈ (250/150)³ = 4.6296。
 * 实测偏差来自 MITC4 的横向剪切刚度（∝ t，不随 t³ 缩放）与铰接点约束项，
 * 容差取 2%（实测约 0.6%）：偏离 t³ 的部分正是"壳单元不只有纯弯曲刚度"的
 * 物理事实，不是数值噪声，所以不把容差收紧到 0.1%。
 *
 * 覆盖：
 *   ① 定义对话框新建「面截面 200」：类型切换 / 只显示厚度 / 默认名 / 保存写入
 *      `kind:'surface'`；模型树截面组显示 `t=200 mm`，点击可按定义过滤；
 *   ② 轴网生成楼板：生成器的「面 150」显式写 `kind:'surface'`，树 / 表显示
 *      `t=150 mm`；
 *   ③ 属性面板把该面截面改为 250 mm（走 definitions update）：树 / 表 / 属性
 *      三处同步，文档里厚度 = 0.25 m；
 *   ④ 真机求解（真 femrs）：t=150 与 t=250 的板挠度比 ≈ (250/150)³；
 *   ⑤ 锁定态：厚度输入禁用并给出解锁说明，点应用被拒且窗口不崩。
 *
 * 用法（仓库根，先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p112-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const REQUESTED_PORT = Number(process.env.BIO_P112_PORT ?? 5199)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p112-data'
const WORKSPACE_DIR = '/tmp/p112-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/femrs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p112-verify-log.txt')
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
const T150 = 0.15
const T250 = 0.25
const EXPECTED_RATIO = (T250 / T150) ** 3 // δ150/δ250 = (t250/t150)³
const RATIO_TOLERANCE = 0.02

/* ─────────────────────────── 夹具模型 ─────────────────────────── */

/**
 * 4 m × 4 m 方板：2×2 个壳单元（每块 2 m）。
 *
 * 三个角点铰接（`pinned`）固定刚体位移；载荷加在对角自由点上。两个支撑角与
 * 加载角必须是某个面构件的 **corners[0] / corners[2]**（`points` 是两个对角
 * 角点，支座 / 结点荷载按 `points` 锚定），所以每个单元的角点顺序按需要旋转。
 */
const GRID = 2
const SIZE = 2
const Z = 4
const A = [0, 0]
const B = [SIZE, 0]
const C = [SIZE, SIZE]
const D = [0, SIZE]
const ORDERS = {
  ABCD: [A, B, C, D],
  BCDA: [B, C, D, A],
  DABC: [D, A, B, C],
}
const rotationOf = (i, j) => {
  if (i === 0 && j === 0) return 'ABCD' // 暴露 (0,0)
  if (i === GRID - 1 && j === 0) return 'BCDA' // 暴露 (4,0)
  if (i === 0 && j === GRID - 1) return 'DABC' // 暴露 (0,4)
  return 'ABCD' // 暴露 (4,4) 作为 corners[2]（加载角）
}
const memberIdOf = (i, j) => i * GRID + j + 1

function plateModel() {
  const members = []
  for (let i = 0; i < GRID; i += 1) {
    for (let j = 0; j < GRID; j += 1) {
      const corners = ORDERS[rotationOf(i, j)].map(([dx, dy]) => [i * SIZE + dx, j * SIZE + dy, Z])
      members.push({
        id: memberIdOf(i, j),
        kind: 'surface',
        name: `P${i}${j}`,
        sectionId: 1,
        materialId: 1,
        corners,
        // points 必须是两个**对角角点**：corners[0] 与 corners[2]。
        points: [corners[0], corners[2]],
      })
    }
  }
  return {
    name: 'P112 面厚度板',
    sections: [
      { id: 1, name: '面 150', kind: 'surface', shape: 'rect', params: { thickness: T150 } },
    ],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    members,
    supports: [
      { id: 1, target: { kind: 'member-end', member: memberIdOf(0, 0), end: 'i' }, preset: 'pinned' },
      { id: 2, target: { kind: 'member-end', member: memberIdOf(GRID - 1, 0), end: 'i' }, preset: 'pinned' },
      { id: 3, target: { kind: 'member-end', member: memberIdOf(0, GRID - 1), end: 'i' }, preset: 'pinned' },
    ],
    patterns: [
      {
        id: 1,
        name: 'P112 恒载',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [
          {
            kind: 'nodal',
            member: memberIdOf(GRID - 1, GRID - 1),
            end: 'j',
            components: { fz: -10000 },
          },
        ],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: 'P112 恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

async function plateDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore(plateModel()).snapshot()
}

/** 空文档（用于"生成楼板"分支，避免与板模型混在一起）。 */
async function emptyDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore({
    name: 'P112 生成楼板',
    members: [],
    sections: [],
    materials: [],
    supports: [],
    patterns: [],
    loadCases: [],
  }).snapshot()
}

/**
 * 从位移向量取最大 |uz|（dofs=6，分量 2 = uz）。
 *
 * 用"全局最大"而不是按结点 id 定位：t 改变不会移动结点，最大挠度点始终是
 * 那个受集中力的自由角点；这样脚本不依赖派生结点的编号顺序。
 */
function maxAbsUz(values) {
  let best = 0
  for (let index = 2; index < values.length; index += 6) {
    const value = values[index]
    if (typeof value === 'number' && Math.abs(value) > Math.abs(best)) best = value
  }
  return best
}

/* ─────────────────────────── 起服务 ─────────────────────────── */

// 端口被别的进程占着就顺延（本机常年有多个验收服务在跑）：5199 → 5209 → …
// 选一个**没人监听**的端口；探测到连接被拒才算空闲（返回 HTTP 说明被占用）。
async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = REQUESTED_PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${REQUESTED_PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const PORT = await pickPort()
const BASE = `http://127.0.0.1:${PORT}/`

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

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  return response.json()
}

async function solveAndMeasure() {
  const result = await postJson('/api/solve', { workspace: WORKSPACE })
  const deadCase = (result.json?.cases ?? []).find((item) => item.name === '恒载')
  const displacements = deadCase?.displacements ?? []
  return {
    status: result.status,
    detail: result.text.slice(0, 200),
    displacement: maxAbsUz(displacements),
    // 结果完整性：位移向量按"结点 × 每结点自由度"展开（壳/杆都是 6）。
    nodeCount: Array.isArray(result.json?.nodes) ? result.json.nodes.length : 0,
    dofs: typeof result.json?.dofs === 'number' ? result.json.dofs : 0,
    length: displacements.length,
    reactionCount: Array.isArray(deadCase?.reactions) ? deadCase.reactions.length : 0,
  }
}

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 0. 夹具：板模型打开并测 t=150 基线挠度 ─────────────── */
  const document = await plateDocument()
  expect(
    document.formatVersion === 5 && document.members.length === 4,
    '夹具：StructModelStore 造出 v5 板模型（4 个壳单元）',
    `formatVersion=${String(document.formatVersion)}`,
  )
  const plateSection = document.sections.find((item) => item.id === 1)
  expect(
    plateSection?.kind === 'surface' &&
      plateSection.params.thickness === T150 &&
      plateSection.params.b === undefined &&
      plateSection.params.h === undefined,
    '夹具：面截面只有 thickness（kind:surface，无 b/h）',
    JSON.stringify(plateSection),
  )
  const openResult = await postJson('/api/struct/open', {
    document,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    openResult.status === 200 && openResult.json?.ok === true,
    '夹具：板模型严格打开成功',
    openResult.text.slice(0, 160),
  )
  const baseline = await solveAndMeasure()
  expect(
    baseline.status === 200 && Number.isFinite(baseline.displacement) && baseline.displacement < 0,
    '夹具：t=150 真机求解成功且自由角点下挠',
    `δ150=${baseline.displacement}，${baseline.detail}`,
  )
  note(`基线挠度 δ150 = ${baseline.displacement} m（t=150 mm）`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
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
        const headers = document.querySelectorAll('[data-group-header]')
        const hud = document.querySelector('.bio-viewport-hud')
        return headers.length > 0 && hud !== null && !hud.textContent.includes('正在加载模型')
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(600)
  }

  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
  }

  async function activateTab(label) {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await page.waitForTimeout(250)
  }

  async function clickCommand(command) {
    await page.locator(`[data-command="${command}"]`).first().click({ force: true })
    await page.waitForTimeout(250)
  }

  async function waitDialog(rootSelector, timeout = 30_000) {
    await page.waitForSelector(`.bio-dialog-layer .bio-dialog ${rootSelector}`, { timeout })
    await page.waitForTimeout(300)
    return page.locator('.bio-dialog-layer .bio-dialog').last()
  }

  async function closeDialog() {
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true })
    await page.waitForTimeout(250)
  }

  async function propertyRows() {
    return page.locator('.bio-properties .bio-ui-form-row').evaluateAll((rows) =>
      rows.map((row) => ({
        // 必填项标签带 `*`（`厚度*`）：比较前统一去掉，免得断言被一个星号绊住。
        label: (row.querySelector('.bio-ui-form-row-label')?.textContent ?? '').replace(/\*/g, '').trim(),
        value: row.querySelector('.bio-properties-value')?.textContent ?? '',
      })),
    )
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

  async function sectionRow(sectionId) {
    return page.locator(
      `[data-item-kind="section"][data-item-id="${String(sectionId)}"]`,
    ).first()
  }

  /** P7.7：模型树默认全部折叠；需要某组的行时先展开（按箭头判断，幂等）。 */
  async function ensureGroupExpanded(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    const text = (await header.textContent()) ?? ''
    if (text.startsWith('▸')) {
      await header.click({ force: true })
      await page.waitForTimeout(300)
    }
    return true
  }

  /**
   * 选中一根构件并让属性面板显示它。
   *
   * 走**构件表行**而不是模型树行：树的虚拟列表只渲染视口内的行，4 块板在
   * "截面 / 材料 / 节点"等组之后，未滚到视口时 DOM 里根本没有那一行（按 id
   * 等下去会超时——那验的是虚拟列表，不是本任务）。表格行点击与树行走同一个
   * `onSelect`，选中的是同一根构件。
   */
  async function selectMemberRow(id) {
    await page.locator('.bio-table-tab[data-tab="members"]').first().click()
    await page.waitForTimeout(300)
    const row = page.locator(`tr[data-row-kind="member"][data-row-id="${String(id)}"]`).first()
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.waitForTimeout(500)
  }

  /* ─────────────── 1. 定义对话框：新建面截面 200 ─────────────── */
  await openWorkspace()
  expect(true, '页面加载：板模型进入工作台（树 / 画布就绪）')

  await activateTab('定义')
  await clickCommand('struct.define.section')
  await waitDialog('.defs-root')
  expect((await page.locator('.defs-kind').count()) === 1, '定义对话框：顶部有「截面类型」下拉')
  expect(
    (await page.locator('.defs-kind option').evaluateAll((options) =>
      options.map((option) => option.value),
    )).join(',') === 'frame,surface',
    '定义对话框：类型选项为 框架截面 / 面截面',
  )
  // 对话框打开时会自动选中第一个定义（这里是旧文档的「面 150」）：它没有
  // kind、只有 thickness，应自动进入面截面形态——这正是"旧截面可编辑"的入口。
  expect(
    (await page.locator('.defs-kind').inputValue()) === 'surface',
    '定义对话框：旧「只带 thickness 的截面」自动进入面截面形态',
    await page.locator('.defs-kind').inputValue(),
  )
  expect(
    (await page.locator('.defs-surface-thickness').inputValue()) === '150',
    '定义对话框：旧截面厚度 150 mm 回填',
    await page.locator('.defs-surface-thickness').inputValue(),
  )
  expect((await page.locator('.defs-param').count()) === 0, '定义对话框：旧面截面不显示 b/h')

  // 新建：沿用当前形态（正在编辑面截面，连续新建面截面时不用每次切类型）。
  await page.locator('.defs-new').click()
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.defs-kind').inputValue()) === 'surface',
    '定义对话框：新建沿用当前形态（面截面）',
  )
  expect(
    (await page.locator('.defs-surface-thickness').inputValue()) === '',
    '定义对话框：新建的面截面厚度为空',
  )
  expect(await page.locator('.defs-confirm').isDisabled(), '定义对话框：新建时缺厚度不能保存')

  // 切到框架形态：参数行出现、厚度区块隐藏（两种形态同一套骨架）。
  await page.locator('.defs-kind').selectOption('frame')
  await page.waitForTimeout(300)
  expect((await page.locator('.defs-param').count()) === 2, '定义对话框：框架截面显示 b/h 两行')
  expect(
    await page.locator('.defs-group-surface').isHidden(),
    '定义对话框：框架形态不显示厚度区块',
  )

  await page.locator('.defs-kind').selectOption('surface')
  await page.waitForTimeout(300)
  expect((await page.locator('.defs-param').count()) === 0, '面截面形态：隐藏 b/h 形状参数行')
  expect(
    (await page.locator('.defs-shape').isHidden()) === true,
    '面截面形态：形状下拉隐藏（形状固定 rect）',
  )
  expect(
    await page.locator('.defs-group-surface').isVisible(),
    '面截面形态：显示厚度区块',
  )
  const thicknessUnit = await page.locator('.defs-group-surface .bio-form-unit').allTextContents()
  expect(thicknessUnit.includes('mm'), '面截面形态：厚度单位 mm', thicknessUnit.join(','))
  expect(
    (await page.locator('.defs-surface-thickness').inputValue()) === '',
    '面截面形态：厚度初始为空（必填）',
  )
  expect(await page.locator('.defs-confirm').isDisabled(), '面截面形态：缺厚度时确定禁用')

  await page.locator('.defs-surface-thickness').fill('200')
  await page.waitForTimeout(300)
  expect(
    (await page.locator('.defs-name').inputValue()) === '面 200',
    '面截面形态：名称默认 面 200（可改）',
    await page.locator('.defs-name').inputValue(),
  )
  expect((await page.locator('.defs-preview-body').textContent()).includes('200 mm'), '面截面形态：预览显示厚度 200 mm')
  await screenshot('p112-01-dialog-surface.png')

  await page.locator('.defs-apply').click()
  await page.waitForTimeout(900)
  expect(
    (await page.locator('.defs-list-item', { hasText: '面 200' }).count()) >= 1,
    '面截面：保存后出现在定义列表',
  )
  await closeDialog()

  const definitionsAfterCreate = await getJson('/api/struct/definitions')
  const created = (definitionsAfterCreate.sections ?? []).find((item) => item.name === '面 200')
  expect(created !== undefined, '面截面：GET /definitions 返回新定义')
  if (created !== undefined) {
    expect(created.kind === 'surface', '面截面：文档写入 kind:surface', JSON.stringify(created))
    expect(
      created.shape === 'rect' && created.params?.thickness === 0.2,
      '面截面：文档写入 shape:rect / params.thickness = 0.2 m',
      JSON.stringify(created.params),
    )
    expect(
      created.params?.b === undefined && created.params?.h === undefined,
      '面截面：文档里没有 b/h（面不看形状尺寸）',
      JSON.stringify(created.params),
    )
  }
  const createdId = created?.id
  expect(typeof createdId === 'number', '面截面：新定义拿到数字 id', String(createdId))

  // 树上的截面组：新定义显示 `t=200 mm`（不是名字、不是「矩形」）。
  // P7.7：默认全部折叠，先展开截面组。
  await ensureGroupExpanded('sections')
  const createdRow = await sectionRow(createdId ?? -1)
  expect((await createdRow.count()) === 1, '模型树：截面组出现新面截面行')
  const createdRowText = ((await createdRow.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(createdRowText.includes('t=200 mm'), '模型树：面截面行显示 t=200 mm', createdRowText)
  expect(!createdRowText.includes('矩形'), '模型树：面截面行不再显示成「矩形」')
  expect(!createdRowText.includes('面 200'), '模型树：自动名不再重复（只有厚度）', createdRowText)

  // 让一块板引用新面截面，再点树行验证"点击可过滤"。
  const reassign = await postJson('/api/struct/members', {
    action: 'update',
    id: 1,
    member: { sectionId: createdId },
  })
  expect(reassign.status === 200 && reassign.json?.ok === true, '夹具：把板 P00 改引用面 200', reassign.text.slice(0, 160))
  await page.waitForTimeout(900)
  await page.locator('.bio-tree-pane, .bio-model-tree').first().scrollIntoViewIfNeeded().catch(() => {})
  const filterRow = await sectionRow(createdId ?? -1)
  if ((await filterRow.count()) === 0) {
    // 组可能被折叠：展开截面组。
    const header = page.locator('[data-group-header="sections"]')
    if ((await header.count()) > 0) await header.first().click()
    await page.waitForTimeout(300)
  }
  await (await sectionRow(createdId ?? -1)).click()
  await page.waitForTimeout(700)
  const filterBar = page.locator('[data-definition-filter="section"]').first()
  expect((await filterBar.count()) >= 1, '模型树：点击面截面行触发构件表「按定义过滤」')
  const filterText = ((await filterBar.textContent()) ?? '').replace(/\s+/g, ' ')
  expect(filterText.includes('t=200 mm'), '过滤条：显示面截面标签 t=200 mm', filterText)
  expect(/1\s*根/.test(filterText) || filterText.includes('1'), '过滤条：引用计数为 1', filterText)
  await (await sectionRow(createdId ?? -1)).scrollIntoViewIfNeeded()
  await screenshot('p112-02-tree-filter.png')

  // 清过滤 + 还原引用（后续求解要用 面 150）。
  const clearFilter = page.locator('[data-action="clear-definition-filter"]').first()
  if ((await clearFilter.count()) > 0) await clearFilter.click()
  await page.waitForTimeout(300)
  const restore = await postJson('/api/struct/members', {
    action: 'update',
    id: 1,
    member: { sectionId: 1 },
  })
  expect(restore.status === 200 && restore.json?.ok === true, '夹具：板 P00 还原引用 面 150', restore.text.slice(0, 160))
  await page.waitForTimeout(900)

  /* ─────────────── 2. 轴网生成：面 150 与树显示 t=150 ─────────────── */
  const empty = await emptyDocument()
  const openEmpty = await postJson('/api/struct/open', {
    document: empty,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(openEmpty.status === 200 && openEmpty.json?.ok === true, '生成：空文档打开成功', openEmpty.text.slice(0, 160))
  await openWorkspace()
  await activateTab('建模')
  await clickCommand('struct.model.grid')
  await waitDialog('.gen-root')
  const generateChecks = page.locator('.gen-check-input')
  expect((await generateChecks.count()) === 4, '生成：四项生成内容复选框')
  await generateChecks.nth(2).check()
  await page.waitForTimeout(300)
  await page.waitForFunction(
    () => (document.querySelector('.gen-summary-counts')?.textContent ?? '').includes('将生成'),
    null,
    { timeout: 60_000, polling: 100 },
  )
  await page.locator('.gen-generate').click()
  await page.waitForTimeout(1800)
  await page.waitForSelector('.gen-root', { state: 'detached', timeout: 60_000 }).catch(() => {})

  const stateAfterGenerate = await getJson(`/api/state?workspace=${WORKSPACE}`)
  const generatedSections = stateAfterGenerate.projectDocument?.sections ?? []
  const slabSection = generatedSections.find((item) => item.name === '面 150')
  expect(slabSection !== undefined, '生成：文档里出现面 150 截面')
  expect(slabSection?.kind === 'surface', '生成：面 150 显式写 kind:surface', JSON.stringify(slabSection))
  expect(
    slabSection?.params?.thickness === T150 && slabSection?.params?.b === undefined,
    '生成：面 150 只有 thickness = 0.15 m',
    JSON.stringify(slabSection?.params),
  )
  const surfaceMembers = (stateAfterGenerate.projectDocument?.members ?? []).filter(
    (member) => member.kind === 'surface',
  )
  expect(surfaceMembers.length > 0, '生成：文档里有面构件（楼板）', `count=${surfaceMembers.length}`)

  await page.waitForTimeout(1200)
  await ensureGroupExpanded('sections')
  const slabRow = await sectionRow(slabSection?.id)
  expect((await slabRow.count()) === 1, '生成后模型树：截面组出现 面 150')
  const slabRowText = ((await slabRow.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(slabRowText.includes('t=150 mm'), '生成后模型树：面 150 显示 t=150 mm', slabRowText)
  // 构件表在步骤 ③ 用 4 块板的小模型验（生成 105 根构件时表格是虚拟列表，
  // 末几行不在 DOM 里，按 id 取行会等不到——那验的是虚拟列表，不是本任务的显示）。
  const slabHeader = (await sectionRow(slabSection?.id)) ?? null
  await slabHeader.scrollIntoViewIfNeeded()
  await screenshot('p112-03-generated-tree.png')

  /* ─────────────── 3. 属性面板就地改厚度 250 ─────────────── */
  const reopen = await postJson('/api/struct/open', {
    document: await plateDocument(),
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(reopen.status === 200 && reopen.json?.ok === true, '属性：板模型重新打开成功', reopen.text.slice(0, 160))
  await openWorkspace()
  await page.locator('.bio-table-tab[data-tab="members"]').first().click()
  await page.waitForTimeout(400)
  expect((await tableCells('member', 1))[3] === 't=150 mm', '属性：改前构件表截面列 t=150 mm', JSON.stringify(await tableCells('member', 1)))

  await selectMemberRow(1)
  expect((await propertyValue('种类')) === '面', '属性面板：选中面构件 P00（种类=面）', await propertyValue('种类'))
  expect((await propertyValue('厚度')).includes('150 mm'), '属性面板：厚度行显示 150 mm', await propertyValue('厚度'))
  const thicknessInput = page.locator('[data-field="surface-thickness"]').first()
  expect((await thicknessInput.count()) === 1, '属性面板：厚度区块有 mm 输入框')
  expect((await thicknessInput.inputValue()) === '150', '属性面板：输入框显示 150（mm）')
  expect(await thicknessInput.isEnabled(), '属性面板：面截面的厚度可就地编辑')

  await thicknessInput.fill('250')
  await page.locator('[data-action="save-surface-thickness"]').first().click()
  // 保存会触发文档事件 → 属性面板整体重绘（成功的行内提示随之被新一版 DOM
  // 取代，与面行为 / 细分段数同一渲染路径）。所以验"文档 + 重绘后的值"，
  // 不依赖那句一闪而过的提示。
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('.bio-properties .bio-ui-form-row')]
      return rows.some((row) => {
        const label = (row.querySelector('.bio-ui-form-row-label')?.textContent ?? '')
          .replace(/\*/g, '')
          .trim()
        const value = row.querySelector('.bio-properties-value')?.textContent ?? ''
        return label === '厚度' && value.includes('250')
      })
    },
    null,
    { timeout: 20_000, polling: 100 },
  )

  const documentsAfterEdit = await getJson('/api/struct/definitions')
  const edited = (documentsAfterEdit.sections ?? []).find((item) => item.id === 1)
  expect(
    edited?.params?.thickness === T250 && edited?.kind === 'surface',
    '属性面板：文档写入 params.thickness = 0.25 m（kind 仍 surface）',
    JSON.stringify(edited),
  )
  await page.waitForTimeout(1000)
  expect(
    (await propertyValue('厚度')).includes('250 mm'),
    '属性面板：厚度行同步为 250 mm',
    await propertyValue('厚度'),
  )
  await ensureGroupExpanded('sections')
  const treeSectionRow = await sectionRow(1)
  const treeText = ((await treeSectionRow.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(treeText.includes('t=250 mm'), '模型树：截面行同步为 t=250 mm', treeText)
  const editedCells = await tableCells('member', 1)
  expect(editedCells[3] === '面 150 · t=250 mm', '构件表：截面列同步为 面 150 · t=250 mm', JSON.stringify(editedCells))
  // 截图前把属性面板滚到厚度区块（它在面行为区块之后，首屏看不见）。
  await page.locator('[data-field="surface-thickness"]').first().scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await screenshot('p112-04-property-thickness.png')

  /* ─────────────── 4. 真机求解：挠度比 ≈ (250/150)³ ─────────────── */
  const solved250 = await solveAndMeasure()
  expect(
    solved250.status === 200 && Number.isFinite(solved250.displacement) && solved250.displacement < 0,
    '求解：t=250 真机求解成功',
    `δ250=${solved250.displacement}，${solved250.detail}`,
  )
  const ratio = baseline.displacement / solved250.displacement
  const deviation = Math.abs(ratio - EXPECTED_RATIO) / EXPECTED_RATIO
  note(
    `挠度比 δ150/δ250 = ${ratio.toFixed(6)}，理论 (250/150)³ = ${EXPECTED_RATIO.toFixed(6)}，` +
      `偏差 ${(deviation * 100).toFixed(3)}%（容差 ${(RATIO_TOLERANCE * 100).toFixed(1)}%）`,
  )
  expect(
    deviation <= RATIO_TOLERANCE,
    '求解：同模型 t=150 / t=250 板挠度比 ≈ (250/150)³（容差 2%）',
    `ratio=${ratio.toFixed(6)} expected=${EXPECTED_RATIO.toFixed(6)} deviation=${(deviation * 100).toFixed(3)}%`,
  )
  expect(
    ratio > 4.4 && ratio < 4.85,
    '求解：挠度比处于 t³ 量级（4.4–4.85，排除"厚度没进刚度"）',
    ratio.toFixed(6),
  )
  expect(
    solved250.displacement > baseline.displacement,
    '求解：更厚的板挠度更小（方向正确）',
    `δ250=${solved250.displacement} vs δ150=${baseline.displacement}`,
  )
  // 结果完整性：位移向量长度 = 结点数 × 每结点自由度，且支座有反力——
  // 排除"HTTP 200 但结果为空"的假成功。
  expect(
    solved250.nodeCount > 0 && solved250.length === solved250.nodeCount * solved250.dofs,
    '求解：位移向量覆盖全部结点自由度（长度 = 结点数 × dofs）',
    `nodes=${solved250.nodeCount} dofs=${solved250.dofs} len=${solved250.length}`,
  )
  expect(
    solved250.reactionCount > 0,
    '求解：3 个铰支座有反力输出',
    `reactions=${solved250.reactionCount}`,
  )

  /* ─────────────── 5. 锁定态：厚度编辑禁用 + 应用被拒 ─────────────── */
  // P104 起"求解成功后自动加锁"（`store.lockAfterSolve`）：真机求解成功后模型
  // 已经是锁定态，不需要再点一次「锁定模型」（点下去反而会打开解锁确认框）。
  // 这里先确认状态；万一自动锁没生效（旧宿主），再显式锁一次。
  await activateTab('建模')
  const lockStateBefore = await getJson('/api/struct/state')
  expect(
    lockStateBefore.locked === true || lockStateBefore.locked === false,
    '锁定：服务端返回可判定的锁状态',
    String(lockStateBefore.locked),
  )
  if (lockStateBefore.locked !== true) {
    await clickCommand('struct.model.toggle-lock')
    await page.waitForTimeout(800)
  }
  const lockCommandText =
    (await page.locator('[data-command="struct.model.toggle-lock"]').first().textContent()) ?? ''
  expect(
    lockCommandText.includes('解锁'),
    '锁定：求解成功后模型处于锁定态（命令变为「解锁模型」）',
    lockCommandText,
  )
  await page.locator('.bio-table-tab[data-tab="members"]').first().click().catch(() => {})
  await selectMemberRow(1)
  await page.waitForTimeout(600)
  const lockedInput = page.locator('[data-field="surface-thickness"]').first()
  expect((await lockedInput.count()) === 1, '锁定态：厚度区块仍在（不删按钮）')
  expect(await lockedInput.isDisabled(), '锁定态：厚度输入禁用')
  const lockedNotice = page.locator('[data-role="surface-thickness-notice"]').first()
  expect((await lockedNotice.count()) === 1, '锁定态：厚度区块给出不可编辑原因')
  const lockedNoticeText = ((await lockedNotice.textContent()) ?? '')
  expect(/解锁/.test(lockedNoticeText), '锁定态：原因写明解锁路径', lockedNoticeText.slice(0, 160))
  // 截图必须是"锁定态本身"，不能把后面的解锁确认框拍进来。
  expect(
    (await page.locator('.bio-unlock-confirm').count()) === 0,
    '锁定态截图前：没有解锁确认框',
  )
  await lockedInput.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await screenshot('p112-05-locked.png')

  // 就算绕过禁用点「应用」，也要被拒并说明原因（不是静默失败）。
  await page.locator('[data-action="save-surface-thickness"]').first().click()
  await page.waitForTimeout(600)
  const lockedStatus = await page.locator('[data-role="surface-thickness-status"]').first().textContent()
  expect(/锁定/.test(lockedStatus), '锁定态：点应用被拒并给出锁定原因', lockedStatus)
  const stillSurface = (await getJson('/api/struct/definitions')).sections.find((item) => item.id === 1)
  expect(stillSurface?.params?.thickness === T250, '锁定态：文档厚度未被改写', JSON.stringify(stillSurface?.params))

  await clickCommand('struct.model.toggle-lock')
  // 求解结果还在时解锁会先弹「清空结果」确认（`unlock-dialog.js`）：确认后才
  // 真正发 POST /api/struct/lock 并重绘。不确认就等于没解锁。
  await page.waitForTimeout(500)
  const unlockConfirm = page.locator('.bio-unlock-confirm').last()
  if ((await unlockConfirm.count()) > 0) {
    await unlockConfirm.click({ force: true })
    await page.waitForTimeout(900)
  }
  // 解锁要走一趟 `POST /api/struct/lock` 再重绘，等输入框真正恢复可用。
  await page
    .waitForFunction(
      () => {
        const input = document.querySelector('[data-field="surface-thickness"]')
        return input !== null && input.disabled === false
      },
      null,
      { timeout: 15_000, polling: 100 },
    )
    .catch(() => {})
  const unlockedInput = page.locator('[data-field="surface-thickness"]').first()
  expect(await unlockedInput.isEnabled(), '解锁后：厚度输入恢复可用')

  /* ─────────────── 6. 控制台 / 网络 ─────────────── */
  const expectedBadRequest = consoleErrors.filter((text) =>
    text.includes('Failed to load resource: the server responded with a status of 400'),
  )
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !expectedBadRequest.includes(text),
  )
  const unexpectedResponses = failedResponses.filter((line) => !line.startsWith('400 '))
  expect(
    unexpectedConsoleErrors.length === 0 && unexpectedResponses.length === 0,
    '控制台 0 非预期 error',
    [...unexpectedConsoleErrors, ...unexpectedResponses, ...failedResponses].join(' | ').slice(0, 800),
  )

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过（挠度比 ${ratio.toFixed(6)} ≈ ${EXPECTED_RATIO.toFixed(6)}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
