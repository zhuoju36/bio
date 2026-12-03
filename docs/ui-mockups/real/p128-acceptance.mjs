/**
 * P7.8 截面拆成 frameSections / surfaceSections 两集合的**真机验收**。
 *
 * 一个真实浏览器 + 真实演示服务（真 femrs 内核求解），覆盖任务书第 6 节：
 *
 *   ① 打开**旧 v5 夹具**（单一 `sections` 数组，框架 + 面混合）→ 自动迁到 v6
 *      两个数组、id 与 nextId 不变、构件仍能求解；
 *   ② 模型树「框架截面」「面截面」两组计数各自正确；
 *   ③ 点画框架构件的截面下拉只列框架截面（面截面不可选）；
 *   ④ 把面截面 id 赋给框架构件 → 编辑期 4xx 可操作错误（不等求解）；
 *   ⑤ 删除被引用截面被拒；新建 / 编辑两类截面成功；跨类编辑被拒；
 *   ⑥ DXF section 模式导出图层含 `FRAME-*` 与 `SURFACE-*`；
 *   ⑦ 面构件的属性面板从 surfaceSections 取厚度（t=… mm）；
 *   ⑧ 控制台 0 非预期 error；预期内的 400（跨类 / 删除保护）单独核对。
 *
 * 端口 5228（可用 BIO_P128_PORT 覆盖；占用则往后顺延），数据目录
 * `/tmp/p128-data`、工作区 `/tmp/p128-workspace`；脚本自起服务、自清理，
 * 不碰仓库里的任何状态。运行前先 `pnpm run build`。
 *
 * 截图：p128-01-tree-two-groups.png / p128-02-frame-member-dropdown.png /
 *       p128-03-surface-property-thickness.png /
 *       p128-04-surface-definition-dialog.png /
 *       p128-05-sections-after-create.png
 * 日志：p128-verify-log.txt
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { toV6View } from '../../../packages/bio-struct-analysis/dist/migrate-document.js'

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
const DATA_DIR = '/tmp/p128-data'
const WORKSPACE_DIR = '/tmp/p128-workspace'
const LOG_PATH = resolve(HERE, 'p128-verify-log.txt')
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

/* ─────────────────────────── 端口 ─────────────────────────── */

async function pickPort() {
  const requested = Number(process.env.BIO_P128_PORT ?? 5228)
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

/* ─────────────────────────── 夹具（v5 混合截面） ─────────────────────────── */

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const FRAME_SECTION = { id: 10, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }
/** 旧 v5 的面截面：显式 kind，带一个不参与计算的 shape（迁移会丢弃它）。 */
const SURFACE_SECTION_V5 = {
  id: 11,
  name: '板 t=150',
  kind: 'surface',
  shape: 'rect',
  params: { thickness: 0.15 },
}

/**
 * v5 夹具：**单一 `sections` 数组**混着框架截面与面截面。
 *
 * 用 `StructModelStore.documentV7()` 生成 v7，再经契约包 `toV6View` 投影成
 * v6、翻回 v5 形状：
 * 手写 JSON 会随 schema 漂移，而这里要验的正是"旧文档能自动迁移"。
 */
async function legacyV5Document() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P128 旧 v5 混合截面',
    members: [
      // 门式刚架（两根柱 + 一根梁）：引用框架截面 10。
      { id: 1, kind: 'frame', name: 'C1', sectionId: 10, materialId: 1, points: [[0, 0, 0], [0, 0, 3]] },
      { id: 2, kind: 'frame', name: 'B1', sectionId: 10, materialId: 1, points: [[0, 0, 3], [3, 0, 3]] },
      { id: 3, kind: 'frame', name: 'C2', sectionId: 10, materialId: 1, points: [[3, 0, 3], [3, 0, 0]] },
      // 一块壳：引用面截面 11（对角两角点有固定支座）。
      {
        id: 4,
        kind: 'surface',
        name: 'S1',
        sectionId: 11,
        materialId: 1,
        points: [[6, 0, 0], [7, 1, 0]],
        corners: [[6, 0, 0], [7, 0, 0], [7, 1, 0], [6, 1, 0]],
      },
    ],
    frameSections: [FRAME_SECTION],
    surfaceSections: [{ id: 11, name: '板 t=150', params: { thickness: 0.15 } }],
    materials: [C30],
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
      { id: 2, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'fixed' },
      { id: 3, target: { kind: 'member-end', member: 4, end: 'i' }, preset: 'fixed' },
      { id: 4, target: { kind: 'member-end', member: 4, end: 'j' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 20,
        name: 'P128 恒载',
        kind: 'dead',
        selfWeightMultiplier: 0,
        loads: [{ kind: 'nodal', member: 2, end: 'j', components: { fz: -10000 } }],
      },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: 'P128 恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
  // P21 删除了 v6 编辑视图 / snapshot：这里直接生成 v7，再用契约包自己的
  // `toV6View` 投影出 v6，最后翻成 v5 形状验证旧文档迁移。
  const v6 = toV6View(new StructModelStore(model).documentV7())
  const legacy = {
    ...v6,
    formatVersion: 5,
    sections: [FRAME_SECTION, SURFACE_SECTION_V5],
  }
  delete legacy.frameSections
  delete legacy.surfaceSections
  return legacy
}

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
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    BIO_PROFILE: 'struct',
    FEMRS_MODULE,
    DXF_MODULE: DRAFT_MODULE,
    DRAFT_MODULE,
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
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  return { status: response.status, text, json: payload }
}

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  return response.json()
}

async function structState() {
  return getJson('/api/struct/state')
}

function issueCodesOf(state) {
  const issues = Array.isArray(state?.documentIssues) ? state.documentIssues : []
  return issues.map((issue) => issue?.code)
}

function errorMessagesOf(payload) {
  const issues = Array.isArray(payload?.issues) ? payload.issues : []
  return [payload?.error?.message, ...issues.map((issue) => issue?.message)]
    .filter((message) => typeof message === 'string')
    .join(' | ')
}

const exportBody = (overrides = {}) =>
  JSON.stringify({
    scope: 'all',
    units: 'm',
    layerMode: 'section',
    includeLinks: true,
    includeSupports: true,
    includeNodes: true,
    ...overrides,
  })

let browser = null
let exitCode = 1
try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  /* ─────────────── 1. 旧 v5 夹具自动迁移 ─────────────── */
  const legacy = await legacyV5Document()
  expect(legacy.formatVersion === 5, '夹具：旧文档是 v5', String(legacy.formatVersion))
  expect(
    Array.isArray(legacy.sections) && legacy.sections.length === 2,
    '夹具：v5 只有单一 sections 数组（2 条，框架 + 面混合）',
    String(legacy.sections?.length),
  )
  expect('frameSections' in legacy === false, '夹具：v5 没有 frameSections 字段')
  expect('surfaceSections' in legacy === false, '夹具：v5 没有 surfaceSections 字段')

  const opened = await postJson('/api/struct/open', {
    document: legacy,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(
    opened.status === 200 && opened.json?.ok === true,
    '① 旧 v5 文档严格打开成功（自动迁移）',
    opened.text.slice(0, 200),
  )

  const state = await structState()
  const document = state.projectDocument ?? state.document
  expect(document?.formatVersion === 7, '① 迁移后 formatVersion = 7', String(document?.formatVersion))
  expect(!('sections' in (document ?? {})), '① 迁移后不再有 sections 字段')
  expect(
    Array.isArray(document?.frameSections) && document.frameSections.length === 1,
    '① frameSections 拆出 1 条框架截面',
    String(document?.frameSections?.length),
  )
  expect(
    Array.isArray(document?.surfaceSections) && document.surfaceSections.length === 1,
    '① surfaceSections 拆出 1 条面截面',
    String(document?.surfaceSections?.length),
  )
  expect(document?.frameSections?.[0]?.id === 10, '① 框架截面 id 原样保留 10')
  expect(document?.surfaceSections?.[0]?.id === 11, '① 面截面 id 原样保留 11')
  expect(document?.nextId === legacy.nextId, '① nextId 不被迁移改动', `${document?.nextId} vs ${legacy.nextId}`)
  expect(
    document?.frameSections?.[0]?.shape === 'rect' &&
      document?.frameSections?.[0]?.params?.b === 0.3,
    '① 框架截面形状/参数原样保留',
    JSON.stringify(document?.frameSections?.[0]),
  )
  expect(
    document?.surfaceSections?.[0]?.params?.thickness === 0.15,
    '① 面截面厚度原样保留 0.15 m',
    JSON.stringify(document?.surfaceSections?.[0]?.params),
  )
  expect(
    'shape' in (document?.surfaceSections?.[0] ?? {}) === false &&
      'kind' in (document?.surfaceSections?.[0] ?? {}) === false,
    '① 面截面没有 shape / kind（用途由集合表达）',
    JSON.stringify(document?.surfaceSections?.[0]),
  )
  expect(document?.members?.length === 4, '① 迁移不丢构件（4 根）', String(document?.members?.length))
  expect(
    document.frameSections.some((section) => section.id === document.members[0]?.sectionId) &&
      document.surfaceSections.some((section) => section.id === document.members[3]?.sectionId),
    '① 构件 sectionId 未重写、仍指向对应集合',
  )
  expect(
    issueCodesOf(state).filter((code) => !String(code).endsWith('-warning')).length === 0,
    '① 迁移后文档无 error（documentIssues 干净）',
    issueCodesOf(state).join(','),
  )

  const solve = await postJson('/api/solve', { workspace: WORKSPACE })
  expect(solve.status === 200, '① 迁移后的文档仍能求解（真 femrs）', solve.text.slice(0, 160))
  const solvedCases = solve.json?.cases ?? []
  expect(Array.isArray(solvedCases) && solvedCases.length === 1, '① 求解结果含 1 个工况')
  expect(solvedCases[0]?.name === '恒载', '① 求解结果工况名 = 恒载')
  expect(
    Array.isArray(solvedCases[0]?.displacements) && solvedCases[0].displacements.length > 0,
    '① 求解结果带位移向量（真求解过，不是空结果）',
    String(solvedCases[0]?.displacements?.length),
  )
  expect(
    Array.isArray(solvedCases[0]?.reactions) && solvedCases[0].reactions.length > 0,
    '① 求解结果带支反力',
    String(solvedCases[0]?.reactions?.length),
  )

  /* ─────────────── 2. 定义快照 / 使用计数 ─────────────── */
  const definitions = await getJson('/api/struct/definitions')
  expect(
    Array.isArray(definitions?.frameSections) && definitions.frameSections.length === 1,
    '① /api/struct/definitions 返回 frameSections',
    String(definitions?.frameSections?.length),
  )
  expect(
    Array.isArray(definitions?.surfaceSections) && definitions.surfaceSections.length === 1,
    '① /api/struct/definitions 返回 surfaceSections',
    String(definitions?.surfaceSections?.length),
  )
  expect(
    definitions?.usage?.frameSections?.['10'] === 3,
    '① 框架截面使用计数 = 3（三根框架构件）',
    JSON.stringify(definitions?.usage?.frameSections),
  )
  expect(
    definitions?.usage?.surfaceSections?.['11'] === 1,
    '① 面截面使用计数 = 1（一块壳）',
    JSON.stringify(definitions?.usage?.surfaceSections),
  )

  /* ─────────────── 3. 浏览器：模型树两组 ─────────────── */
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
        // P160 删除了左上 `.bio-viewport-hud`：等模型树出组头即可。
        return document.querySelectorAll('[data-group-header]').length > 0
      },
      null,
      { timeout },
    )
    await page.waitForTimeout(400)
  }

  async function expandTreeGroup(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    if ((await header.count()) === 0) return false
    // P336 起展开态用 aria-expanded（箭头改成 +/−）。
    if ((await header.getAttribute('aria-expanded')) !== 'true') {
      await header.click({ force: true })
      await page.waitForTimeout(400)
    }
    return true
  }

  async function activateTab(tab) {
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
    if ((await handle.count()) === 0) return
    await handle.click()
    await page.waitForTimeout(250)
  }

  async function clickCommand(commandId) {
    const button = page.locator(`[data-command="${commandId}"]`).first()
    await button.click()
    await page.waitForTimeout(350)
  }

  async function groupHeaderText(key) {
    const header = page.locator(`[data-group-header="${key}"]`).first()
    return ((await header.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  }

  async function sectionRow(category, id) {
    // 截面行是定义实体（只读但可点），按 `data-item-kind="section"` + id 定位；
    // 题注里的类别只用于分组，行本身没有 category 属性。
    return page.locator(
      `[data-item-kind="section"][data-item-id="${String(id)}"]`,
    ).first()
  }

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  expect(true, '② 页面加载：迁移后的文档进入工作台（树 / 画布就绪）')

  // 定义组默认展开（与材料一致）；不主动点组头，避免把已展开的组折叠掉。
  expect(
    (await page.locator('[data-group-header="frame-sections"]').count()) === 1,
    '② 模型树有「框架截面」组',
  )
  expect(
    (await page.locator('[data-group-header="surface-sections"]').count()) === 1,
    '② 模型树有「面截面」组',
  )
  const frameHeader = await groupHeaderText('frame-sections')
  const surfaceHeader = await groupHeaderText('surface-sections')
  expect(/框架截面/.test(frameHeader), '② 「框架截面」组标题正确', frameHeader)
  expect(/面截面/.test(surfaceHeader), '② 「面截面」组标题正确', surfaceHeader)
  expect(/\b1\b/.test(frameHeader), '② 「框架截面」组计数 = 1', frameHeader)
  expect(/\b1\b/.test(surfaceHeader), '② 「面截面」组计数 = 1', surfaceHeader)

  // P7.7：模型树默认全部折叠，定义组也要先展开再取行。
  await expandTreeGroup('frame-sections')
  await expandTreeGroup('surface-sections')
  const frameRow10 = await sectionRow('frame', 10)
  const surfaceRow11 = await sectionRow('surface', 11)
  expect((await frameRow10.count()) === 1, '② 框架截面行存在（id 10）')
  expect((await surfaceRow11.count()) === 1, '② 面截面行存在（id 11）')
  const frameRowText = ((await frameRow10.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  const surfaceRowText = ((await surfaceRow11.textContent()) ?? '').replace(/\s+/g, ' ').trim()
  expect(frameRowText.includes('300×600'), '② 框架截面行标签 = 300×600', frameRowText)
  expect(surfaceRowText.includes('t=150 mm'), '② 面截面行标签 = t=150 mm', surfaceRowText)
  expect(!frameRowText.includes('t=150 mm'), '② 面截面不在框架组（标签不串）', frameRowText)
  expect(!surfaceRowText.includes('300×600'), '② 框架截面不在面组（标签不串）', surfaceRowText)
  await screenshot('p128-01-tree-two-groups.png')

  /* ─────────────── 4. 点画构件：截面下拉只列框架截面 ─────────────── */
  // P349：建模命令在「框架」页签。
  await activateTab('frames')
  await clickCommand('struct.model.member')
  await page.waitForTimeout(400)
  const canvas = page.locator('.bio-viewport canvas').first()
  const box = await canvas.boundingBox()
  if (box !== null) {
    await page.mouse.click(box.x + box.width * 0.32, box.y + box.height * 0.55)
    await page.waitForTimeout(350)
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.55)
    await page.waitForTimeout(600)
  }
  const drawDialog = page.locator('.bio-vdraw-dialog').first()
  const drawDialogCount = await drawDialog.count()
  expect(drawDialogCount >= 1, '③ 两点构件对话框打开', String(drawDialogCount))
  if (drawDialogCount >= 1) {
    // 对话框里第一个 select 是"类型"（恒为框架），第二个才是截面。
    const sectionOptions = await drawDialog
      .locator('select')
      .nth(1)
      .locator('option')
      .allTextContents()
    expect(
      sectionOptions.some((text) => text.includes('#10')),
      '③ 框架构件截面下拉含框架截面 #10',
      sectionOptions.join(' / '),
    )
    expect(
      sectionOptions.every((text) => !text.includes('#11')),
      '③ 框架构件截面下拉不含面截面 #11',
      sectionOptions.join(' / '),
    )
    await screenshot('p128-02-frame-member-dropdown.png')
    const cancel = drawDialog.getByRole('button', { name: '取消' }).first()
    if ((await cancel.count()) > 0) {
      await cancel.click()
      await page.waitForTimeout(300)
    }
  }
  // 退出点画模式（无论是否打开过对话框）。
  await clickCommand('struct.model.member')
  await page.waitForTimeout(300)

  /* ─────────────── 5. 面构件属性：厚度来自 surfaceSections ─────────────── */
  // P159/P272 起底栏构件表已删除；用视口同一条选择广播选中面构件 #4，
  // 属性面板读的仍是同一份文档。
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('bio:struct-select-request', { detail: { members: [4], id: 4 } }),
    )
  })
  await page.waitForTimeout(700)
  const propertyText = ((await page.locator('.bio-slot-right').first().innerText()) ?? '').replace(
    /\s+/g,
    ' ',
  )
  expect(/厚度/.test(propertyText), '⑦ 面构件属性面板有厚度行', propertyText.slice(0, 200))
  expect(/150 mm/.test(propertyText), '⑦ 厚度 = 150 mm（来自 surfaceSections）', propertyText.slice(0, 200))
  await screenshot('p128-03-surface-property-thickness.png')

  /* ─────────────── 6. 面截面定义对话框（只有面截面） ─────────────── */
  // P349：面截面定义入口在「面」页签。
  await activateTab('surfaces')
  await clickCommand('struct.define.surface-section')
  await page.waitForTimeout(900)
  const defsDialog = page.locator('.bio-dialog-root, .bio-dialog').first()
  const defsCount = await defsDialog.count()
  expect(defsCount >= 1, '⑤ 面截面定义窗口打开', String(defsCount))
  const defsItems = await page.locator('.defs-list-item').allTextContents()
  expect(
    defsItems.some((text) => text.includes('板 t=150') || text.includes('t=150')),
    '⑤ 面截面窗口的列表有面截面',
    defsItems.join(' / '),
  )
  expect(
    defsItems.every((text) => !text.includes('300×600')),
    '⑤ 面截面窗口不列框架截面（不能跨类编辑）',
    defsItems.join(' / '),
  )
  const defsText = ((await page.locator('.bio-dialog-root, .bio-dialog').first().innerText()) ?? '')
  expect(/厚度/.test(defsText), '⑤ 面截面窗口只编辑厚度（有「厚度」字段）')
  await screenshot('p128-04-surface-definition-dialog.png')
  // 关掉定义窗口：优先平台关闭按钮，退而用 Escape（平台约定的取消键）。
  const closeButton = page.locator('.bio-dialog-close').last()
  if ((await closeButton.count()) > 0) {
    await closeButton.click().catch(() => {})
  } else {
    await page.keyboard.press('Escape')
  }
  await page.waitForTimeout(500)

  /* ─────────────── 7. 编辑期 4xx：跨类赋值 ─────────────── */
  const crossCreate = await postJson('/api/struct/members', {
    action: 'create',
    member: {
      kind: 'frame',
      points: [[0, 0, 5], [1, 0, 5]],
      sectionId: 11,
      materialId: 1,
    },
  })
  expect(crossCreate.status >= 400 && crossCreate.status < 500, '④ 面截面 id 赋给新建框架构件 → 4xx', String(crossCreate.status))
  expect(
    /框架截面|面截面/.test(errorMessagesOf(crossCreate.json)),
    '④ 错误可操作（点名框架截面 / 面截面）',
    errorMessagesOf(crossCreate.json).slice(0, 200),
  )

  const crossUpdate = await postJson('/api/struct/members', {
    action: 'update',
    id: 1,
    member: { sectionId: 11 },
  })
  expect(crossUpdate.status >= 400 && crossUpdate.status < 500, '④ 把框架构件的截面改成面截面 → 4xx', String(crossUpdate.status))
  const crossUpdateSurface = await postJson('/api/struct/members', {
    action: 'update',
    id: 4,
    member: { sectionId: 10 },
  })
  expect(crossUpdateSurface.status >= 400 && crossUpdateSurface.status < 500, '④ 把面构件的截面改成框架截面 → 4xx', String(crossUpdateSurface.status))

  /* ─────────────── 8. 删除保护 / 新建 / 编辑 ─────────────── */
  const deleteFrame = await postJson('/api/struct/definitions/frame-section', {
    action: 'delete',
    id: 10,
  })
  expect(deleteFrame.status === 400, '⑤ 删除被引用的框架截面被拒（400）', String(deleteFrame.status))
  expect(
    deleteFrame.json?.error?.code === 'definition-in-use' &&
      /3 根构件引用/.test(String(deleteFrame.json?.error?.message)),
    '⑤ 删除保护错误带引用数',
    deleteFrame.json?.error?.message,
  )
  const deleteSurface = await postJson('/api/struct/definitions/surface-section', {
    action: 'delete',
    id: 11,
  })
  expect(deleteSurface.status === 400, '⑤ 删除被引用的面截面被拒（400）', String(deleteSurface.status))
  expect(
    deleteSurface.json?.error?.code === 'definition-in-use' &&
      /1 根构件引用/.test(String(deleteSurface.json?.error?.message)),
    '⑤ 面截面删除保护带引用数',
    deleteSurface.json?.error?.message,
  )

  const createdFrame = await postJson('/api/struct/definitions/frame-section', {
    action: 'create',
    section: { name: 'P128 框架 200×400', shape: 'rect', params: { b: 0.2, h: 0.4 } },
  })
  expect(
    createdFrame.status === 200 && Number.isInteger(createdFrame.json?.id),
    '⑤ 新建框架截面成功',
    createdFrame.text.slice(0, 160),
  )
  const frameId = Number(createdFrame.json?.id)

  const createdSurface = await postJson('/api/struct/definitions/surface-section', {
    action: 'create',
    section: { name: 'P128 面 250', params: { thickness: 0.25 } },
  })
  expect(
    createdSurface.status === 200 && Number.isInteger(createdSurface.json?.id),
    '⑤ 新建面截面成功',
    createdSurface.text.slice(0, 160),
  )
  const surfaceId = Number(createdSurface.json?.id)

  const updatedSurface = await postJson('/api/struct/definitions/surface-section', {
    action: 'update',
    id: surfaceId,
    section: { name: 'P128 面 250', params: { thickness: 0.3 } },
  })
  expect(updatedSurface.status === 200, '⑤ 编辑面截面成功', updatedSurface.text.slice(0, 160))
  const updatedFrame = await postJson('/api/struct/definitions/frame-section', {
    action: 'update',
    id: frameId,
    section: { name: 'P128 框架 200×500', shape: 'rect', params: { b: 0.2, h: 0.5 } },
  })
  expect(updatedFrame.status === 200, '⑤ 编辑框架截面成功', updatedFrame.text.slice(0, 160))

  const wrongResource = await postJson('/api/struct/definitions/frame-section', {
    action: 'update',
    id: surfaceId,
    section: { name: 'P128 面 250', shape: 'rect', params: { b: 0.2, h: 0.4 } },
  })
  expect(wrongResource.status === 400, '⑤ 用面截面 id 调框架资源 → 4xx（不能跨类）', String(wrongResource.status))
  expect(
    wrongResource.json?.error?.code === 'section-not-found',
    '⑤ 跨类编辑错误码 = section-not-found',
    wrongResource.json?.error?.code,
  )

  const snapshotAfter = await getJson('/api/struct/definitions')
  expect(
    snapshotAfter.frameSections.some(
      (section) => section.id === frameId && section.params?.h === 0.5,
    ),
    '⑤ 框架截面编辑已落盘（h = 0.5）',
  )
  expect(
    snapshotAfter.surfaceSections.some(
      (section) => section.id === surfaceId && section.params?.thickness === 0.3,
    ),
    '⑤ 面截面编辑已落盘（t = 0.3）',
  )
  expect(
    snapshotAfter.frameSections.length === 2 && snapshotAfter.surfaceSections.length === 2,
    '⑤ 两类截面各 2 条（新建的都进了对应集合）',
    `${snapshotAfter.frameSections.length} / ${snapshotAfter.surfaceSections.length}`,
  )

  const deleteNewSurface = await postJson('/api/struct/definitions/surface-section', {
    action: 'delete',
    id: surfaceId,
  })
  expect(deleteNewSurface.status === 200, '⑤ 删除未被引用的面截面成功')
  const deleteNewFrame = await postJson('/api/struct/definitions/frame-section', {
    action: 'delete',
    id: frameId,
  })
  expect(deleteNewFrame.status === 200, '⑤ 删除未被引用的框架截面成功')

  // 删掉后回到 2 条定义（各 1 条），刷新页面看树计数。
  await page.reload({ waitUntil: 'load', timeout: 240_000 })
  await waitForTree()
  const frameHeaderAfter = await groupHeaderText('frame-sections')
  const surfaceHeaderAfter = await groupHeaderText('surface-sections')
  expect(/\b1\b/.test(frameHeaderAfter), '⑤ 删除后框架截面组计数回到 1', frameHeaderAfter)
  expect(/\b1\b/.test(surfaceHeaderAfter), '⑤ 删除后面截面组计数回到 1', surfaceHeaderAfter)
  await screenshot('p128-05-sections-after-create.png')

  /* ─────────────── 9. DXF section 模式图层 ─────────────── */
  const exported = await postJson('/api/struct/export-dxf', JSON.parse(exportBody()))
  expect(exported.status === 200, '⑥ DXF 导出（section 模式）200', exported.text.slice(0, 160))
  const layers = Array.isArray(exported.json?.layers)
    ? exported.json.layers.map((layer) => layer?.name)
    : []
  expect(layers.includes('FRAME-10'), '⑥ section 图层含 FRAME-10', layers.join(','))
  expect(layers.includes('SURFACE-11'), '⑥ section 图层含 SURFACE-11', layers.join(','))
  expect(
    layers.some((name) => typeof name === 'string' && name.startsWith('FRAME-')) &&
      layers.some((name) => typeof name === 'string' && name.startsWith('SURFACE-')),
    '⑥ 图层同时出现 FRAME-* 与 SURFACE-*',
    layers.join(','),
  )

  /* ─────────────── 10. 控制台 / 预期 400 ─────────────── */
  // 预期内的 400 都来自上面的跨类 / 删除保护 / 跨资源接口调用；浏览器侧只应有
  // 一次定义窗口的取消（无网络写入）。控制台不允许出现非预期 error。
  const unexpectedConsole = consoleErrors.filter(
    (message) => !/Failed to load resource/.test(message),
  )
  expect(unexpectedConsole.length === 0, '⑧ 控制台：0 非预期 error', unexpectedConsole.join(' | '))
  const unexpectedFailures = failedResponses.filter(
    (line) =>
      !/definitions\/(frame|surface)-section/.test(line) &&
      !/\/api\/struct\/members/.test(line) &&
      !/\/api\/struct\/groups/.test(line),
  )
  expect(unexpectedFailures.length === 0, '⑧ 网络：没有非预期失败请求', unexpectedFailures.join(' | '))

  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`FAIL 验收脚本异常：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  expect(false, '验收脚本无异常')
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不改变验收结论。
  }
  child.kill('SIGTERM')
  const passed = checks.filter((check) => check.pass).length
  note(`\n结果：${passed}/${checks.length} PASS`)
  note(`日志：${LOG_PATH}`)
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  } catch (error) {
    console.error('写日志失败', error)
  }
  process.exitCode = exitCode
}
