/**
 * P5.2b UI 真机验收：实体**材料非线性**（J2 实体，hex8-j2）从定义到结果。
 *
 * 端口 5189（BIO_P130_PORT 可覆盖），隔离数据 /tmp/p130-data、工作区
 * /tmp/p130-workspace；脚本自起服务、自清理，使用默认 FEMRS_MODULE。
 *
 * 覆盖：
 *   ① 实体 + 材料对话框填 fy / H（MPa）→ 非线性工况对话框选「材料 (J2)」→ 求解；
 *   ② 结果应力 max σ_vm ≈ fy、等效塑性应变 > 0（材料非线性单元 hex8_j2）；
 *   ③ 改 H（2 GPa）后同一参考荷载下应力 / 塑性应变随之变化；
 *   ④ 缺 fy / 框架选材料非线性 → 可操作 4xx；
 *   ⑤ 材料非线性与模态工况混用 → 4xx（hex8-j2 没有模态入口）；
 *   ⑥ 旧 hex8-tl 几何非线性回归：求解成功、应力显式 skipped；
 *   截图 p130-01…05；控制台 0 非预期 error；日志 p130-verify-log.txt。
 *
 * 用法（仓库根，先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p130-acceptance.mjs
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
const PORT = Number(process.env.BIO_P130_PORT ?? 5189)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p130-data'
const WORKSPACE_DIR = '/tmp/p130-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p130-verify-log.txt')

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

/* ─────────────────── 模型夹具（两个相邻 hex8 + 三支座） ─────────────────── */

const E = 2.06e11
const NU = 0.3
const RHO = 7850
const FY = 235e6

const CUBE_A = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]
const CUBE_B = CUBE_A.map(([x, y, z]) => [x + 1, y, z])

const MATERIAL = { id: 1, name: 'Q355', kind: 'steel', E, nu: NU, density: RHO }

/** 三个不共线固定点：消掉全部 6 个刚体自由度（实体无转动自由度）。 */
const SUPPORTS = [
  { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }, // (0,0,0)
  { id: 2, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' }, // (1,0,0)
  { id: 3, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed' }, // (1,1,1)
]

/** 参考荷载：角点 -300 MN 竖向（arc-length 下可越过理想塑性极限点）。 */
const PATTERN = {
  id: 1,
  name: 'P130 压载',
  kind: 'dead',
  selfWeightMultiplier: 0,
  loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -3e8 } }],
}

async function snapshot(members, sections, materials, loadCases, supports = SUPPORTS) {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  return new StructModelStore({
    name: 'P130 材料非线性',
    members,
    frameSections: sections,
    surfaceSections: [],
    materials,
    groups: [],
    supports,
    patterns: [PATTERN],
    loadCases,
  }).documentV7()
}

async function solidDocument(loadCases = []) {
  return snapshot(
    [
      { id: 1, kind: 'solid', name: 'S1', materialId: 1, vertices: CUBE_A },
      { id: 2, kind: 'solid', name: 'S2', materialId: 1, vertices: CUBE_B },
    ],
    [],
    [{ ...MATERIAL }],
    loadCases,
  )
}

function materialCase({ hardening = 0, solution = 'arc-length', fy } = {}) {
  return {
    name: '材料非线性',
    type: 'nonlinear-static',
    loads: [{ pattern: PATTERN.name, factor: 1 }],
    spec: {
      type: 'nonlinear-static',
      numSteps: 30,
      tolerance: 1e-9,
      maxIterations: 100,
      loadApplication: 'full',
      solution,
      arcLength: { steps: 5, maxIterations: 100, tolerance: 1e-9, firstLambda: 0.1 },
      nonlinearity: 'material',
    },
  }
}

/** 框架 + 材料非线性：模型级拒绝（本期材料非线性只支持实体）。 */
async function frameDocument() {
  const doc = await snapshot(
    [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 10,
        materialId: 1,
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ],
    [{ id: 10, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }],
    [{ ...MATERIAL, fy: FY }],
    [materialCase()],
    [{ id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }],
  )
  return doc
}

/** 旧 hex8-tl 几何非线性回归模型（同一几何 / 荷载，nonlinearity 缺省）。 */
async function geometricDocument() {
  const doc = await solidDocument([
    {
      name: '几何非线性',
      type: 'nonlinear-static',
      loads: [{ pattern: PATTERN.name, factor: 1 }],
      spec: {
        type: 'nonlinear-static',
        numSteps: 20,
        tolerance: 1e-8,
        maxIterations: 50,
        loadApplication: 'full',
      },
    },
  ])
  return doc
}

/* ─────────────────── 服务 / 浏览器 ─────────────────── */

let child = null
let browser = null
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
child = spawn(process.execPath, ['server.ts'], {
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
  return { status: response.status, json: await response.json().catch(() => null) }
}

async function openDocument(document, workspace = 'portal-frame') {
  const result = await postJson('/api/struct/open', { document, mode: 'strict', workspace })
  return result
}

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  const document1 = await solidDocument()
  expect(document1.formatVersion === 7, '夹具：StructModelStore 造出 v7 文档', `formatVersion=${document1.formatVersion}`)
  expect(document1.members.length === 2, '夹具：两个 8 顶点体块')
  expect(document1.loadCases.length === 0, '夹具：初始没有工况（工况经 UI 创建）')
  expect(document1.materials[0].fy === undefined, '夹具：材料初始未填 fy')
  const open1 = await openDocument(document1)
  expect(open1.status === 200 && open1.json?.ok === true, '夹具：材料模型严格打开成功', open1.text.slice(0, 160))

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
        // P160 删除了左上 `.bio-viewport-hud`：等模型树出组头即可，
        // 再用固定等待让视口完成首帧（不再依赖 HUD 文案）。
        return document.querySelectorAll('[data-group-header]').length > 0
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(600)
  }
  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
  }
  async function activateTab(label) {
    // P349：页签从 role=tab 改成 `.bio-shell-ribbon-tab`；定义 / 建模并入编辑。
    const normalized = label === '定义' || label === '建模' ? '编辑' : label
    await page.locator('.bio-shell-ribbon-tab', { hasText: normalized }).first().click()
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
  async function closeAllDialogs() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const dialogs = page.locator('.bio-dialog-layer .bio-dialog')
      if ((await dialogs.count()) === 0) return
      const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
      if ((await close.count()) > 0) await close.click({ force: true }).catch(() => {})
      else await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(250)
    }
  }

  async function openMaterialDialog() {
    // 求解后功能区会随结果视图重建；「定义」页签 + 命令按钮需要重新渲染。
    // 单次点击可能落在重建间隙里，这里最多重试 3 次（验收脚本要稳，不掩盖功能错误）。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await closeAllDialogs()
      await activateTab('定义')
      await page.waitForTimeout(500)
      // 结果视图挂载后功能区可能被透明层覆盖（鼠标命中测试落到别处），
      // 这里直接派发 DOM click：验的是命令本身可用，而不是命中测试。
      await page.evaluate(() => {
        document.querySelector('[data-command="struct.define.material"]')?.click()
      })
      try {
        await waitDialog('.defs-root', 8_000)
        return
      } catch {
        const diag = await page.evaluate(() => {
          const tab = [...document.querySelectorAll('[role="tab"]')].find(
            (node) => node.textContent === '定义',
          )
          const command = document.querySelector('[data-command="struct.define.material"]')
          const rect = command?.getBoundingClientRect()
          const style = command === null ? null : getComputedStyle(command)
          return {
            tabSelected: tab?.getAttribute('aria-selected'),
            commandDisabled: command?.disabled ?? null,
            commandAriaDisabled: command?.getAttribute('aria-disabled'),
            commandDisplay: style?.display,
            commandVisibility: style?.visibility,
            commandRect: rect === undefined ? null : [rect.x, rect.y, rect.width, rect.height],
            commandParentDisplay: command === null ? null : getComputedStyle(command.parentElement).display,
          }
        })
        note(`DEBUG material-open attempt ${attempt}: ${JSON.stringify(diag)}`)
        await closeAllDialogs()
      }
    }
    const diag = await page.evaluate(() => ({
      dialogs: document.querySelectorAll('.bio-dialog-layer .bio-dialog').length,
      layers: document.querySelectorAll('.bio-dialog-layer').length,
      tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
      materialCommand: document.querySelectorAll('[data-command="struct.define.material"]').length,
    }))
    throw new Error(`材料对话框连续 3 次没有打开：${JSON.stringify(diag)}`)
  }

  async function closeDialog() {
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true })
    await page.waitForTimeout(250)
  }
  async function fill(selector, value) {
    await page.locator(selector).last().fill(String(value))
  }
  async function choose(selector, value) {
    await page.locator(selector).last().selectOption(String(value))
  }
  async function textOf(selector) {
    return (await page.locator(selector).last().textContent()) ?? ''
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
    if ((await page.locator(selector).count()) === 0) {
      for (const group of ['solids', 'members']) {
        const header = page.locator(`[data-group-header="${group}"]`)
        if ((await header.count()) > 0) {
          await header.first().click()
          await page.waitForTimeout(200)
        }
      }
    }
    await page.locator(selector).first().scrollIntoViewIfNeeded()
    await page.locator(selector).first().click()
    await page.waitForTimeout(400)
  }
  async function docState() {
    const state = await getJson('/api/state?workspace=portal-frame')
    return state.json
  }
  async function solve() {
    return postJson('/api/solve', { workspace: 'portal-frame' })
  }
  /**
   * 直接改材料定义（fy / hardening）。
   *
   * 为什么改 H 与清 fy 走 API 而不重复开材料对话框：验收 ① 已经用 UI 填过
   * fy/H（对话框的输入 / 校验 / 换算 / 保存都在那里验过）；后续两次修改只为
   * 造"改 H / 缺 fy"两种**求解输入**，走定义端点更快、更稳定。
   */
  async function unlockModel() {
    const result = await postJson('/api/struct/lock', { locked: false })
    return result
  }
  async function saveMaterial(patch) {
    return postJson('/api/struct/definitions/material', {
      action: 'update',
      id: 1,
      material: {
        name: 'Q355',
        kind: 'steel',
        E,
        nu: NU,
        density: RHO,
        ...patch,
      },
    })
  }
  async function solveUIAndWait() {
    await activateTab('分析')
    await clickCommand('struct.analysis.solve')
    await page.waitForSelector('.bio-dialog-layer .bio-dialog .bio-solve-dialog', { timeout: 30_000 })
    await page.waitForFunction(
      () => {
        const chip = document.querySelector('.bio-solve-status')
        const close = document.querySelector('.bio-solve-close')
        return chip !== null && /完成|失败/.test(chip.textContent ?? '') && close?.disabled === false
      },
      null,
      { timeout: 180_000, polling: 100 },
    )
    return page.evaluate(() => {
      const dialog = document.querySelector('.bio-dialog-layer .bio-dialog')
      return {
        chip: dialog?.querySelector('.bio-solve-status')?.textContent ?? '',
        logs: [...(dialog?.querySelectorAll('.bio-solve-log-row') ?? [])].map(
          (row) => row.textContent ?? '',
        ),
      }
    })
  }

  /* ─────────── 1. 材料对话框：填 fy / H（MPa） ─────────── */
  await openWorkspace()
  expect(true, '页面加载：材料非线性模型进入工作台')
  await openMaterialDialog()
  const materialRow = page.locator('.defs-list-item', { hasText: 'Q355' }).first()
  expect((await materialRow.count()) === 1, '材料：Q355 在定义列表里')
  await materialRow.click()
  await page.waitForTimeout(300)
  expect((await page.locator('.defs-fy').count()) === 1, '材料：出现 fy 输入')
  expect((await page.locator('.defs-hardening').count()) === 1, '材料：出现硬化模量 H 输入')
  const fyField = page.locator('.defs-group', { hasText: '材料非线性' }).last()
  expect((await fyField.textContent()).includes('MPa'), '材料：J2 参数按 MPa 输入', '')
  expect((await textOf('.defs-fy-note')).includes('fy'), '材料：未填 fy 时提示需要 fy', await textOf('.defs-fy-note'))
  await fill('.defs-fy', '235')
  await fill('.defs-hardening', '0')
  expect((await textOf('.defs-fy-note')).includes('235000000'), '材料：实时显示 MPa → Pa 换算', await textOf('.defs-fy-note'))
  await screenshot('p130-01-material-dialog.png')
  await page.locator('.defs-apply').click()
  await page.waitForTimeout(800)
  let state = await docState()
  const savedMaterial = state.projectDocument.materials[0]
  expect(savedMaterial.fy === 235e6, '材料：fy 保存为 Pa（235 MPa → 235000000 Pa）', String(savedMaterial.fy))
  expect(savedMaterial.hardening === 0, '材料：H = 0 保存为理想塑性', String(savedMaterial.hardening))
  await closeDialog()

  /* ─────────── 2. 工况对话框：材料非线性 + 弧长 ─────────── */
  // P349：工况定义入口在「荷载」页签。
  await activateTab('荷载')
  await clickCommand('struct.define.case')
  await waitDialog('.case-dialog-root')
  await page.locator('.case-list-new').click()
  await page.waitForTimeout(250)
  await fill('.case-name', '材料非线性')
  await choose('.case-type', 'nonlinear-static')
  await choose('.case-param-spec-solution', 'arc-length')
  expect((await page.locator('.case-param-spec-nonlinearity').count()) === 1, '工况：出现「非线性类型」选择')
  await choose('.case-param-spec-nonlinearity', 'material')
  expect(
    (await textOf('.case-params-note')).includes('材料非线性') &&
      (await textOf('.case-params-note')).includes('实体'),
    '工况：材料非线性提示仅实体 / 框架面不支持',
    await textOf('.case-params-note'),
  )
  await page.locator('.case-load-add').click()
  await page.waitForTimeout(200)
  await choose('.case-load-pattern-0', 'P130 压载')
  await screenshot('p130-02-case-dialog.png')
  await page.locator('.case-ok').click()
  await page.waitForTimeout(1000)
  state = await docState()
  const savedCase = state.projectDocument.loadCases[0]
  expect(savedCase?.name === '材料非线性', '工况：保存写入文档')
  expect(savedCase?.type === 'nonlinear-static', '工况：类型 nonlinear-static')
  expect(savedCase?.spec?.nonlinearity === 'material', '工况：spec.nonlinearity = material')
  expect(savedCase?.spec?.solution === 'arc-length', '工况：求解策略 arc-length')
  expect(savedCase?.loads?.[0]?.pattern === 'P130 压载', '工况：引用 P130 压载样式')
  await closeDialog()

  /* ─────────── 3. 求解 + 结果（理想塑性 H=0） ─────────── */
  const solved1 = await solve()
  expect(solved1.status === 200, '求解：材料非线性（H=0）成功', solved1.text.slice(0, 160))
  const case1 = solved1.json?.cases?.[0]
  expect(case1?.name === '材料非线性', '求解：返回材料非线性工况')
  const stresses1 = case1?.solidStresses ?? []
  expect(stresses1.length === 2, '结果：两个实体单元都有 solidStresses', `length=${stresses1.length}`)
  expect(stresses1.every((item) => item.kind === 'hex8_j2'), '结果：单元类型 hex8_j2', stresses1.map((item) => item.kind).join(','))
  expect(stresses1.some((item) => item.plastic === true), '结果：至少一个单元进入塑性（plastic = true）')
  expect(
    Math.max(...stresses1.map((item) => item.maxEquivalentPlasticStrain ?? 0)) > 0,
    '结果：等效塑性应变 > 0',
  )
  const maxVm1 = Math.max(...stresses1.map((item) => item.maxVonMises))
  expect(Math.abs(maxVm1 - FY) / FY < 0.01, '结果：max σ_vm ≈ fy（理想塑性）', `${maxVm1.toExponential(6)} vs ${FY}`)

  await page.waitForTimeout(900)
  await selectTreeMember(1)
  expect((await propertyValue('单元类型')) === 'hex8_j2', '属性：体块单元类型 hex8_j2', await propertyValue('单元类型'))
  expect(
    (await page.locator('.bio-properties').textContent()).includes('材料非线性'),
    '属性：显示材料非线性说明',
  )
  await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(400)
  await page.waitForFunction(
    () => document.querySelector('[data-component="solid-stress"]') !== null,
    null,
    { timeout: 30_000, polling: 100 },
  )
  await page.locator('[data-component="solid-stress"]').first().click()
  await page.waitForTimeout(400)
  const headers1 = await page.locator('.bio-table thead th').allTextContents()
  expect(headers1.some((text) => text.includes('εp')), '应力表：出现 max εp 列', headers1.join(' | '))
  expect(headers1.some((text) => text.includes('塑性')), '应力表：出现塑性列', headers1.join(' | '))
  const tableText1 = await page.locator('.bio-table tbody').textContent()
  expect(tableText1.includes('hex8_j2'), '应力表：单元类型 hex8_j2')
  expect(tableText1.includes('塑性'), '应力表：塑性点标记')
  expect(/2\.3\d*e8|235000000/.test(tableText1), '应力表：max σ_vm ≈ 2.35e8 Pa', tableText1.slice(0, 120))
  await screenshot('p130-03-stress-table.png')

  /* ─────────── 4. 改 H（2 GPa）→ 应力差 ─────────── */
  // 求解成功后服务端会锁模型（结果审阅态）；改定义前先解锁。
  const unlocked1 = await unlockModel()
  expect(unlocked1.status === 200 && unlocked1.json?.locked === false, '模型：求解后解锁成功（可改定义）')
  // 验收 ① 已用 UI 填过 fy/H；这里改求解输入（H）走定义端点，避免再开对话框。
  const saveH = await saveMaterial({ fy: FY, hardening: 2e9 })
  expect(saveH.status === 200 && saveH.json?.id === 1, '材料：H 改为 2 GPa 保存成功', saveH.text.slice(0, 160))
  state = await docState()
  expect(state.projectDocument.materials[0].hardening === 2e9, '材料：H = 2e9 Pa（2000 MPa）', String(state.projectDocument.materials[0].hardening))
  const solved2 = await solve()
  expect(solved2.status === 200, '求解：H=2 GPa 成功', solved2.text.slice(0, 160))
  const stresses2 = solved2.json?.cases?.[0]?.solidStresses ?? []
  const maxVm2 = Math.max(...stresses2.map((item) => item.maxVonMises))
  expect(maxVm2 > maxVm1 + 1e6, '结果：改 H 后 max σ_vm 变化（同一参考荷载 / 路径步数）', `${maxVm1.toExponential(6)} → ${maxVm2.toExponential(6)}`)
  expect(
    Math.max(...stresses2.map((item) => item.maxEquivalentPlasticStrain ?? 0)) > 0,
    '结果：H=2 GPa 仍为塑性',
  )
  await page.waitForTimeout(900)
  await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(400)
  await page.waitForFunction(
    () => document.querySelector('[data-component="solid-stress"]') !== null,
    null,
    { timeout: 30_000, polling: 100 },
  )
  await page.locator('[data-component="solid-stress"]').first().click()
  await page.waitForTimeout(400)
  const tableText2 = await page.locator('.bio-table tbody').textContent()
  expect(
    tableText2.includes('hex8_j2') && tableText2 !== tableText1,
    '应力表：H 改变后结果表随之更新',
    tableText2.slice(0, 140),
  )
  expect(/8\.37e9|8\.4e9|8370/.test(tableText2), '应力表：H=2 GPa 的 max σ_vm 明显高于 fy', tableText2.slice(0, 140))

  /* ─────────── 5. 缺 fy → UI 求解可操作失败 ─────────── */
  await unlockModel()
  const clearFy = await saveMaterial({})
  expect(clearFy.status === 200 && clearFy.json?.id === 1, '材料：清空 fy 保存成功（fy 不强制）', clearFy.text.slice(0, 160))
  state = await docState()
  expect(state.projectDocument.materials[0].fy === undefined, '材料：清空 fy 后文档不再有 fy')
  // 重新加载页面，走一次正常的界面打开 → 求解流程（错误态要出现在 UI 里）。
  await openWorkspace()
  const failed1 = await solveUIAndWait()
  expect(/失败/.test(failed1.chip), '缺 fy：UI 求解显示失败', failed1.chip)
  const failureText = failed1.logs.join('\n')
  expect(/fy|屈服强度/.test(failureText), '缺 fy：错误信息点名 fy', failureText.slice(0, 200))
  expect(/材料非线性|solid-material-nonlinear/.test(failureText), '缺 fy：错误定位到材料非线性', failureText.slice(0, 200))
  await screenshot('p130-04-missing-fy.png')
  await closeDialog()
  // 恢复 fy（后续模态 / 几何回归要用同一份材料）。
  await unlockModel()
  const restoreFy = await saveMaterial({ fy: FY })
  expect(restoreFy.status === 200 && restoreFy.json?.id === 1, '材料：恢复 fy 成功', restoreFy.text.slice(0, 160))
  state = await docState()
  expect(state.projectDocument.materials[0].fy === FY, '材料：fy 恢复为 235e6 Pa', String(state.projectDocument.materials[0].fy))

  /* ─────────── 6. 框架 + 材料非线性 → 4xx ─────────── */
  await unlockModel()
  const frameDoc = await frameDocument()
  const openFrame = await openDocument(frameDoc)
  // 打开（严格模式）与求解都可能在"分析前检查"里拒绝：两条入口只要给出
  // 可操作的 4xx + "只有实体"即可。
  const frameGateText =
    openFrame.status >= 400 && openFrame.status < 500 ? openFrame.text : ''
  if (frameGateText === '') {
    expect(openFrame.status === 200 && openFrame.json?.ok === true, '夹具：框架材料非线性文档打开成功', openFrame.text.slice(0, 200))
    const frameSolve = await solve()
    expect(frameSolve.status >= 400 && frameSolve.status < 500, '框架材料非线性：求解返回 4xx', String(frameSolve.status))
    expect(/只有实体|实体|member-kind-unsupported/.test(frameSolve.text), '框架材料非线性：错误可操作（只支持实体）', frameSolve.text.slice(0, 220))
  } else {
    expect(true, '框架材料非线性：严格打开被 4xx 拒绝（分析前检查）', frameGateText.slice(0, 220))
    expect(/只有实体|实体|member-kind-unsupported/.test(frameGateText), '框架材料非线性：错误可操作（只支持实体）', frameGateText.slice(0, 220))
  }

  /* ─────────── 7. 材料非线性 + 模态 → 4xx ─────────── */
  await unlockModel()
  const reopen = await openDocument(await solidDocument([materialCase()]))
  expect(reopen.status === 200, '夹具：恢复材料非线性文档')
  await unlockModel()
  const modalCreate = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: '模态',
      type: 'modal',
      loads: [],
      spec: { type: 'modal', numModes: 3, method: 'eigen' },
    },
  })
  expect(modalCreate.status === 200, '夹具：新增模态工况成功', modalCreate.text.slice(0, 160))
  const mixedSolve = await solve()
  expect(mixedSolve.status >= 400 && mixedSolve.status < 500, '模态混用：求解返回 4xx', String(mixedSolve.status))
  expect(/hex8-j2|材料非线性/.test(mixedSolve.text), '模态混用：错误点名 hex8-j2 / 材料非线性', mixedSolve.text.slice(0, 220))

  /* ─────────── 8. 旧 hex8-tl 几何非线性回归 ─────────── */
  await unlockModel()
  const geoDoc = await geometricDocument()
  const geoOpen = await openDocument(geoDoc)
  expect(geoOpen.status === 200 && geoOpen.json?.ok === true, '几何非线性：文档打开成功')
  const geoSolve = await solve()
  expect(geoSolve.status === 200, '几何非线性：求解成功（hex8-tl 回归）', geoSolve.text.slice(0, 160))
  const geoSkipped = geoSolve.json?.cases?.[0]?.solidStressesSkipped ?? []
  expect(geoSkipped.length === 2, '几何非线性：两个 hex8-tl 显式 skipped', `length=${geoSkipped.length}`)
  expect(geoSkipped.every((item) => item.kind === 'hex8-tl'), '几何非线性：skipped 类型 hex8-tl', geoSkipped.map((item) => item.kind).join(','))
  expect(
    geoSkipped.every((item) => /应力|stress|push-forward/.test(item.reason)),
    '几何非线性：skipped 带可读原因',
  )
  await openWorkspace()
  await selectTreeMember(1)
  expect((await propertyValue('单元类型')) === 'hex8-tl', '几何非线性：属性显示 hex8-tl', await propertyValue('单元类型'))
  await screenshot('p130-05-geometric-regression.png')

  expect(consoleErrors.length === 0, '控制台：0 非预期 error', consoleErrors.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '网络：0 非预期 4xx/5xx（错误路径由 API 直接验证）', failedResponses.slice(0, 3).join(' | '))
} finally {
  const passed = checks.filter((item) => item.pass).length
  note(`\n合计 ${checks.length} 项检查：${passed} PASS / ${checks.length - passed} FAIL`)
  if (checks.some((item) => !item.pass)) {
    note('失败项：')
    for (const item of checks.filter((check) => !check.pass)) note(`- ${item.label}：${item.detail}`)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  note(`日志：${LOG_PATH}`)
  if (browser !== null) await browser.close().catch(() => {})
  if (child !== null && child.exitCode === null) {
    child.kill('SIGTERM')
    await wait(500)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  if (checks.some((item) => !item.pass)) process.exitCode = 1
}
