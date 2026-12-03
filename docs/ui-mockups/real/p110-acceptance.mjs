/**
 * 设计系统 P5.1 UI 真机验收：体块（hex8 / tet4 + 框架混合）的树 / 属性 / 表格 /
 * 实体应力 / 诊断。
 *
 * 端口 5179（可用 BIO_P110_PORT 覆盖），隔离数据 /tmp/p110-data、工作区
 * /tmp/p110-workspace；截图写到 docs/ui-mockups/real/。脚本自起服务、自清理，
 * 使用默认 FEMRS_MODULE（nodejs 目标 CJS 产物）。
 *
 * 模型由 `StructModelStore` 造（与夹具同一份 schema，不手写 formatVersion /
 * nextId / analysisConfig）：
 *   - 2 个 hex8（相邻共享一个面）+ 1 个 tet4（坐在 hex8 顶面，3 点共结点）；
 *   - 1 根与体块**不共结点**的框架悬臂（混合模型；共结点铰接是界面文案，不需要
 *     真的连上才能读）；
 *   - 体块 `points` 全部省略（P5.1 合法写法，锚点回退到 vertices 首末点）；
 *   - 框架 4 额外带一组 `vertices`：触发 `member-vertices-ignored` warning，
 *     用来验诊断码在问题表里可读（warning 不阻止求解）。
 *
 * 覆盖：
 *   ① 模型树：体块独立分组、行上写 hex8/tet4 + 顶点数、缺 points 不崩；
 *   ② 属性面板：材料 / 单元类型 / 顶点数 / 截面不适用 / 铰接 / P5.2 边界 /
 *      顶点坐标折叠 / 体块诊断（solid-*）可读；
 *   ③ 构件表：体块类型 + 单元/顶点列 + 材料，体块 L = —（对角线不是杆长）；
 *   ④ 结果表：实体应力视图（每单元 max von Mises + 6 分量，Pa），组合不叠加；
 *   ⑤ 校验问题表：member-vertices-ignored 可读；
 *   ⑥ 截图 p110-01…05，控制台 0 非预期 error。
 *
 * 用法（仓库根，先 `pnpm run build`）：node docs/ui-mockups/real/p110-acceptance.mjs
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
const PORT = Number(process.env.BIO_P110_PORT ?? 5179)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p110-data'
const WORKSPACE_DIR = '/tmp/p110-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p110-verify-log.txt')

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

/* ─────────────────── 混合模型（hex8 + tet4 + 框架） ─────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const SECTION = { id: 10, name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } }

/** 立方体顶点顺序 = 内核 HEX_SIGNS（体积为正）。 */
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
/** 相邻立方体：共享 x = 1 面（4 个结点合并）。 */
const CUBE_B = CUBE_A.map(([x, y, z]) => [x + 1, y, z])
/** 四面体：坐在 CUBE_A 顶面上，3 个结点与 hex8 共结点。 */
const TET = [
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0.5, 0.5, 2],
]

/**
 * 模型 → 完整 v7 文档（用契约包的 `StructModelStore.documentV7()` 补齐必填字段；
 * v6 编辑视图与 `snapshot()` 已在 P21 删除）。
 *
 * 用 dist 产物而不是手写 JSON：schema 一旦变化（formatVersion / nextId /
 * analysisConfig），手写清单必然漂移；验收脚本要验的是界面，不是 schema。
 */
async function mixedDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P110 体块混合模型',
    members: [
      { id: 1, kind: 'solid', name: 'S1', materialId: 1, vertices: CUBE_A },
      { id: 2, kind: 'solid', name: 'S2', materialId: 1, vertices: CUBE_B },
      { id: 3, kind: 'solid', name: 'T1', materialId: 1, vertices: TET },
      // 框架与体块不共结点（铰接文案不需要真的连上才能读），带一堆
      // vertices 触发 member-vertices-ignored warning（非错误，仍可求解）。
      {
        id: 4,
        kind: 'frame',
        name: 'C1',
        sectionId: 10,
        materialId: 1,
        points: [
          [10, 0, 0],
          [10, 0, 3],
        ],
        vertices: [
          [0, 0, 0],
          [1, 1, 1],
        ],
      },
    ],
    frameSections: [SECTION],
    surfaceSections: [],
    materials: [C30],
    // 稳定约束：3 个不共线结点固定（体块没有 points，支座锚点回退到首末顶点）。
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' }, // (0,0,0)
      { id: 2, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'fixed' }, // (1,0,0)
      { id: 3, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'fixed' }, // (2,1,1)
      { id: 4, target: { kind: 'member-end', member: 4, end: 'i' }, preset: 'fixed' }, // (10,0,0)
    ],
    patterns: [
      {
        id: 1,
        name: 'P110 恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [
          // 体块结点荷载：只给平动分量（实体单元没有转动自由度）。
          { kind: 'nodal', member: 1, end: 'j', components: { fz: -10000 } }, // (1,1,1)
          { kind: 'nodal', member: 3, end: 'j', components: { fz: -5000 } }, // 四面体顶点
          { kind: 'nodal', member: 4, end: 'j', components: { fz: -1000 } }, // 框架悬臂端
        ],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: 'P110 恒载样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
  return new StructModelStore(model).documentV7()
}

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

let browser = null
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 0. 夹具：打开混合模型 / 组合 / 求解 ─────────────── */
  const document = await mixedDocument()
  expect(
    document.formatVersion === 7 && document.members.length === 4,
    '夹具：StructModelStore 造出 v7 混合模型（4 构件）',
    `formatVersion=${String(document.formatVersion)}`,
  )
  const openResult = await postJson('/api/struct/open', {
    document,
    mode: 'strict',
    workspace: 'portal-frame',
  })
  expect(
    openResult.status === 200 && openResult.json?.ok === true,
    '夹具：混合模型严格打开成功',
    openResult.text.slice(0, 160),
  )
  const combinationResult = await postJson('/api/struct/load-combinations', {
    action: 'create',
    combination: {
      name: 'P110 组合',
      kind: 'linear-add',
      category: 'fundamental',
      factors: { 恒载: 1 },
    },
  })
  expect(
    combinationResult.status === 200 && combinationResult.json?.ok === true,
    '夹具：创建荷载组合 P110 组合（用于验证组合不叠加应力）',
    combinationResult.text.slice(0, 160),
  )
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

  /**
   * 属性面板的全部行 `{ label, value }`。
   *
   * 两种渲染路径都要覆盖：原语版是 `.bio-ui-form-row`（label 在
   * `.bio-ui-form-row-label`），旧宿主版是 `<dl class="bio-kv"><dt>/<dd>`。
   */
  async function propertyRows() {
    return page.locator('.bio-properties').evaluate((root) => {
      const rows = []
      for (const row of root.querySelectorAll('.bio-ui-form-row')) {
        rows.push({
          // 必需标记 `*` 在 label 里的第二个 span（hidden），只取第一个 span。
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

  /** 表格一行（含表头前）的单元格文本。 */
  async function tableCells(rowKind, rowId) {
    return page
      .locator(`tr[data-row-kind="${rowKind}"][data-row-id="${rowId}"]`)
      .first()
      .evaluate((row) => [...row.children].map((cell) => cell.textContent ?? ''))
  }

  async function tableHeaders() {
    return page.locator('.bio-table thead th').evaluateAll((cells) =>
      cells.map((cell) => cell.textContent ?? ''),
    )
  }

  /** 选中模型树里的构件行；行不在 DOM 时先折叠"框架"组腾出可视区。 */
  async function selectTreeMember(id, memberKind) {
    const selector = `[data-item-kind="member"][data-item-id="${id}"]`
    if ((await page.locator(selector).count()) === 0) {
      const header = page.locator('[data-group-header="members"]')
      if ((await header.count()) > 0) {
        await header.first().click()
        await page.waitForTimeout(250)
      }
    }
    const row = page.locator(selector).first()
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await page.waitForTimeout(400)
    note(`选择构件 #${id}（${memberKind ?? 'member'}）`)
  }

  /* ─────────────── 1. 模型树 ─────────────── */
  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  expect(true, '页面加载：混合模型进入工作台（树 / 画布就绪）')
  const solveResult = await postJson('/api/solve', { workspace: 'portal-frame' })
  expect(solveResult.status === 200, '夹具：混合模型求解成功（真 femrs）', solveResult.text.slice(0, 200))
  const solvedCases = solveResult.json?.cases ?? []
  const deadCase = solvedCases.find((item) => item.name === '恒载')
  const stresses = deadCase?.solidStresses ?? []
  expect(stresses.length === 3, '夹具：恒载结果含 3 个实体单元的 solidStresses', `length=${stresses.length}`)
  expect(
    stresses.filter((item) => item.kind === 'hex8').length === 2 &&
      stresses.filter((item) => item.kind === 'tet4').length === 1,
    '夹具：hex8 ×2 + tet4 ×1',
    stresses.map((item) => item.kind).join(','),
  )
  expect(
    solvedCases.some((item) => item.name === 'P110 组合'),
    '夹具：求解结果包含组合工况（组合结果不叠加应力）',
  )
  // 页面加载会把工作区文档重新 open 一次（会清掉上一次结果），所以求解必须
  // 发生在页面就绪之后；workbench 的 struct/result-changed 会让面板自动重读。
  // 分量选择器只在结果标签下渲染，先切到结果表再等「实体应力」出现。
  // P160 之后底部表改成 dock 标签（`.bio-table-tab` 只在未固定时渲染）。
  // 先按 dock 标签打开结果表；旧选择器兜底，避免小版本差异直接超时。
  const resultsDock = page.locator('.bio-dock-tab[data-dock-tab="struct.results"]').first()
  if ((await resultsDock.count()) > 0) await resultsDock.click()
  else await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(300)
  await page.waitForFunction(
    () => document.querySelector('[data-component="solid-stress"]') !== null,
    null,
    { timeout: 30_000, polling: 100 },
  )
  note('SSE 结果已到达：实体应力分量出现')


  const solidsHeader = page.locator('[data-group-header="solids"]')
  expect((await solidsHeader.count()) === 1, '模型树：体块独立分组存在')
  expect(
    (await solidsHeader.first().textContent()).includes('体块'),
    '模型树：分组名为「体块」',
    await solidsHeader.first().textContent(),
  )

  // P7.7：模型树默认全部折叠。体块行在「体块」组、框架 #4 在「框架」组，
  // 先展开这两组（本文件验的是行的内容，不是折叠态）。
  await solidsHeader.first().click()
  await page.waitForTimeout(300)
  const membersGroupHeader = page.locator('[data-group-header="members"]').first()
  if ((await membersGroupHeader.count()) > 0) {
    await membersGroupHeader.click()
    await page.waitForTimeout(300)
  }

  const solidRow = (id) => page.locator(`[data-item-kind="member"][data-item-id="${id}"]`).first()
  const solidDetail = async (id) => (await solidRow(id).locator('.bio-tree-row-detail').textContent()) ?? ''

  expect((await solidRow(1).count()) === 1, '模型树：缺 points 的体块 #1 出现（锚点回退不崩）')
  expect(
    (await solidRow(1).textContent()).includes('体块 #1'),
    '模型树：体块 #1 行标签',
    await solidRow(1).textContent(),
  )
  expect((await solidDetail(1)).includes('hex8'), '模型树：体块 #1 显示 hex8', await solidDetail(1))
  expect((await solidDetail(1)).includes('8 顶点'), '模型树：体块 #1 显示 8 顶点', await solidDetail(1))
  expect((await solidDetail(2)).includes('hex8'), '模型树：体块 #2 显示 hex8', await solidDetail(2))
  expect((await solidDetail(3)).includes('tet4'), '模型树：体块 #3 显示 tet4', await solidDetail(3))
  expect((await solidDetail(3)).includes('4 顶点'), '模型树：体块 #3 显示 4 顶点', await solidDetail(3))
  // 框架行不显示实体单元类型（—/无 hex8）。
  expect(!(await solidDetail(4)).includes('hex8'), '模型树：框架行不显示 hex8', await solidDetail(4))
  // 缺 points 的体块也以全部顶点进入"节点"组。
  expect(
    (await page.locator('[data-group-header="nodes"]').first().textContent()).includes('15'),
    '模型树：节点组计数 15（体块顶点参与合并）',
    await page.locator('[data-group-header="nodes"]').first().textContent(),
  )

  /* ─────────────── 2. 属性面板 ─────────────── */
  await selectTreeMember(1, 'solid')
  expect((await page.locator('.bio-properties').count()) === 1, '属性面板：已挂载')
  expect(
    (await page.locator('.bio-properties').textContent()).includes('体块 #1'),
    '属性面板：标题为体块 #1',
  )
  expect((await propertyValue('单元类型')) === 'hex8', '属性面板：单元类型 hex8', await propertyValue('单元类型'))
  expect((await propertyValue('顶点数')) === '8', '属性面板：顶点数 8', await propertyValue('顶点数'))
  expect(
    (await propertyValue('截面')) === '不适用（体块无截面）',
    '属性面板：截面「不适用（体块无截面）」',
    await propertyValue('截面'),
  )
  expect(
    (await propertyValue('材料')).includes('C30'),
    '属性面板：材料显示 C30',
    await propertyValue('材料'),
  )
  const propertyText = await page.locator('.bio-properties').textContent()
  expect(propertyText.includes('铰接'), '属性面板：写明实体-框架共结点按铰接')
  expect(propertyText.includes('转动自由度'), '属性面板：说明实体没有转动自由度')
  expect(propertyText.includes('P5.2'), '属性面板：写出 P5.2 能力边界')
  expect(propertyText.includes('面压力'), '属性面板：P5.2 边界点名列出面压力')
  expect(propertyText.includes('几何非线性'), '属性面板：P5.2 边界点名列几何非线性')
  expect(propertyText.includes('P5.1b'), '属性面板：顶点编辑归 P5.1b')
  expect(!propertyText.includes('未实现（等 P5）'), '属性面板：已删除「未实现（等 P5）」占位')
  // 顶点坐标默认折叠：首屏不出现"顶点 1"。
  const beforeExpand = await propertyRows()
  expect(
    !beforeExpand.some((row) => row.label.startsWith('顶点 ')),
    '属性面板：顶点坐标默认折叠（不挤占高频项）',
  )
  const moreToggle = page.locator('.bio-properties [data-action="toggle-more"]')
  expect((await moreToggle.count()) >= 1, '属性面板：存在「更多属性」折叠入口')
  await moreToggle.first().click()
  await page.waitForTimeout(350)
  const afterExpand = await propertyRows()
  const vertexRows = afterExpand.filter((row) => /^顶点 \d+$/.test(row.label))
  expect(vertexRows.length === 8, '属性面板：展开后 8 行顶点坐标', `count=${vertexRows.length}`)
  expect(
    vertexRows[0]?.value === '(0, 0, 0)',
    '属性面板：顶点 1 坐标为文档原值（米）',
    vertexRows[0]?.value,
  )
  // 体块诊断：模型级 solid-rotational-dof-auto-constrained 在属性面板可读。
  const solidDiagnostics = page.locator('.bio-properties .bio-properties-warning-text')
  expect((await solidDiagnostics.count()) >= 1, '属性面板：显示体块诊断')
  const diagnosticText = (await solidDiagnostics.first().textContent()) ?? ''
  expect(
    diagnosticText.includes('solid-rotational-dof-auto-constrained'),
    '属性面板：诊断显示 solid-* 原始 code',
    diagnosticText.slice(0, 140),
  )
  expect(
    diagnosticText.includes('实体结点没有转动刚度') || diagnosticText.includes('转动'),
    '属性面板：诊断带人话名（转动自由度）',
  )
  expect(
    diagnosticText.includes('autoConstrained') || diagnosticText.includes('隐式固定'),
    '属性面板：诊断带服务端原文',
    diagnosticText.slice(0, 160),
  )
  // 视口 / 首屏状态是异步的：发送选择事件前先让它稳定，再确认标题与树高亮
  // 都是体块 #1，然后截图（否则截到的是画布刚跑完的"默认选中框架"）。
  await page.waitForTimeout(900)
  await selectTreeMember(1, 'solid')
  await page.waitForTimeout(500)
  expect(
    ((await page.locator('.bio-properties .bio-ui-section-desc').first().textContent()) ?? '').includes(
      '体块 #1',
    ),
    '属性面板：截图前标题为体块 #1（选择已稳定）',
  )
  await page.locator('.bio-properties').evaluate((element) => {
    let node = element
    while (node !== null && node.scrollHeight <= node.clientHeight) node = node.parentElement
    if (node !== null) node.scrollTop = 0
    element.scrollTop = 0
  })
  await screenshot('p110-01-tree-property.png')

  /* ─────────────── 3. 构件表 ─────────────── */
  await page.locator('.bio-table-tab[data-tab="members"]').first().click()
  await page.waitForTimeout(350)
  const memberHeaders = await tableHeaders()
  expect(memberHeaders.includes('单元 / 顶点'), '构件表：新增「单元 / 顶点」列', memberHeaders.join(','))
  expect(memberHeaders.includes('材料'), '构件表：材料列存在', memberHeaders.join(','))
  const solidCells = await tableCells('member', 1)
  expect(solidCells[1] === '体块', '构件表：体块类型显示为「体块」', JSON.stringify(solidCells))
  expect(solidCells[2] === 'hex8 · 8', '构件表：体块行显示 hex8 · 8', solidCells[2])
  expect(solidCells[3] === '不适用（体块无截面）', '构件表：体块截面不适用', solidCells[3])
  expect(solidCells[4].includes('C30'), '构件表：材料列 C30', solidCells[4])
  expect(solidCells[6] === '—', '构件表：体块 L = —（对角线不是杆长）', solidCells[6])
  const tetCells = await tableCells('member', 3)
  expect(tetCells[2] === 'tet4 · 4', '构件表：四面体行显示 tet4 · 4', tetCells[2])
  const frameCells = await tableCells('member', 4)
  expect(frameCells[1] === '框架', '构件表：框架行类型为「框架」', frameCells[1])
  expect(frameCells[2] === '—', '构件表：框架无实体单元列内容（—）', frameCells[2])
  expect(frameCells[6] === '3 m', '构件表：框架 L 仍按杆长显示', frameCells[6])
  await screenshot('p110-02-member-table.png')

  /* ─────────────── 4. 实体应力结果视图 ─────────────── */
  await page.locator('.bio-table-tab[data-tab="results"]').first().click()
  await page.waitForTimeout(350)
  const stressButton = page.locator('[data-component="solid-stress"]')
  expect((await stressButton.count()) >= 1, '结果表：有 solidStresses 时出现「实体应力」分量')
  if ((await stressButton.count()) >= 1) {
    expect((await stressButton.first().textContent()).includes('实体应力'), '结果表：按钮文案「实体应力」')
    await stressButton.first().click()
    await page.waitForTimeout(500)
    const stressHeaders = await tableHeaders()
    expect(stressHeaders.length === 12, '实体应力表：工况/单元/类型 + max + εp + 塑性 + 6 分量（12 列）', stressHeaders.join(','))
    expect(stressHeaders.some((text) => /max σ_vM \/ Pa/.test(text)), '实体应力表：max von Mises 单位 Pa', stressHeaders.join(','))
    expect(stressHeaders.some((text) => text.includes('εp')), '实体应力表：max εp 列（P5.2b）', stressHeaders.join(','))
    expect(stressHeaders.some((text) => text.includes('塑性')), '实体应力表：塑性列（P5.2b）', stressHeaders.join(','))
    for (const symbol of ['σxx', 'σyy', 'σzz', 'τxy', 'τyz', 'τzx']) {
      expect(
        stressHeaders.some((text) => text.includes(symbol) && text.includes('Pa')),
        `实体应力表：${symbol} 列单位为 Pa`,
        stressHeaders.join(','),
      )
    }
    const stressRowCount = await page.locator('tr[data-row-kind="solid-stress"]').count()
    expect(stressRowCount === 3, '实体应力表：3 个实体单元各一行', `count=${stressRowCount}`)
    const hexRow = await tableCells('solid-stress', '恒载:1')
    expect(hexRow[1] === '#1' && hexRow[2] === 'hex8', '实体应力表：hex8 单元行（#1）', JSON.stringify(hexRow))
    expect(
      Number.isFinite(Number(hexRow[3])) || /e\d/.test(hexRow[3]),
      '实体应力表：max von Mises 是数值文本（Pa）',
      hexRow[3],
    )
    expect(
      hexRow.slice(6, 12).every((text) => text.length > 0 && text !== '—'),
      '实体应力表：6 个分量都有读数',
      JSON.stringify(hexRow.slice(6, 12)),
    )
    // 线性实体（hex8 / tet4）的 εp / 塑性列显示 —（不适用，不是 0 / 弹性）。
    expect(hexRow[4] === '—' && hexRow[5] === '—', '实体应力表：线性实体 εp / 塑性显示 —', JSON.stringify(hexRow.slice(4, 6)))
    const tetRow = await tableCells('solid-stress', '恒载:3')
    expect(tetRow[2] === 'tet4', '实体应力表：tet4 单元行（#3）显示类型', JSON.stringify(tetRow))
    // 组合行不出现。
    expect(
      (await page.locator('tr[data-row-kind="solid-stress"]', { hasText: 'P110 组合' }).count()) === 0,
      '实体应力表：组合工况不显示（组合不叠加应力）',
    )
    const stressNote = (await page.locator('.bio-bottom-tables').textContent()) ?? ''
    expect(stressNote.includes('组合结果不叠加应力'), '实体应力表：给出「组合结果不叠加应力」原因')
    expect(/Pa/.test(stressNote), '实体应力表：说明单位 Pa')
    expect(stressNote.includes('拉为正'), '实体应力表：说明拉为正')
    await screenshot('p110-03-solid-stress.png')
  }

  /* ─────────────── 5. 校验问题表（诊断码可读） ─────────────── */
  await page.locator('.bio-table-tab[data-tab="issues"]').first().click()
  await page.waitForTimeout(400)
  const issueRows = page.locator('tr[data-row-kind="issue"]')
  expect((await issueRows.count()) >= 1, '校验问题表：有诊断行', `count=${await issueRows.count()}`)
  const allIssueText = (await page.locator('.bio-table').textContent()) ?? ''
  expect(
    allIssueText.includes('member-vertices-ignored'),
    '校验问题表：member-vertices-ignored 原文可读',
    allIssueText.slice(0, 200),
  )
  const verticesIgnoredRow = page.locator('tr[data-row-kind="issue"]', { hasText: 'member-vertices-ignored' }).first()
  expect((await verticesIgnoredRow.count()) === 1, '校验问题表：member-vertices-ignored 有独立行')
  const codeTitle = await verticesIgnoredRow.locator('td').nth(1).getAttribute('title')
  expect(
    (codeTitle ?? '').includes('非体块构件') || (codeTitle ?? '').includes('vertices'),
    '校验问题表：code title 补人话名（非体块构件带 vertices）',
    (codeTitle ?? '').slice(0, 120),
  )
  await screenshot('p110-04-issues.png')

  /* ─────────────── 6. 返回属性：截图 + 体块诊断汇总 ─────────────── */
  await page.waitForTimeout(600)
  await selectTreeMember(3, 'solid')
  await page.waitForTimeout(400)
  const tetProperty = await page.locator('.bio-properties').textContent()
  expect(tetProperty.includes('tet4'), '属性面板：四面体单元类型 tet4', tetProperty.slice(0, 120))
  expect((await propertyValue('顶点数')) === '4', '属性面板：四面体顶点数 4', await propertyValue('顶点数'))
  expect(tetProperty.includes('铰接'), '属性面板：tet4 同样写明铰接')
  await page.locator('.bio-properties').evaluate((element) => {
    let node = element
    while (node !== null && node.scrollHeight <= node.clientHeight) node = node.parentElement
    if (node !== null) node.scrollTop = 0
    element.scrollTop = 0
  })
  await screenshot('p110-05-tet4-property.png')

  /* ─────────────── 7. 控制台 / 网络 ─────────────── */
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
