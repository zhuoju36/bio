/**
 * 设计系统 P2c2 真机验收：轴网生成 / 荷载组合 / 定义（材料 · 截面）对话框迁移。
 *
 * 端口 5149（可用 BIO_P109_PORT 覆盖），隔离数据 /tmp/p109-data、工作区
 * /tmp/p109-workspace；截图写到 docs/ui-mockups/real/。脚本自起服务、自清理，
 * 使用默认 FEMRS_MODULE（nodejs 目标 CJS 产物）。
 *
 * 覆盖：
 *   ① 轴网生成：字段/单位/复选框联动/预演统计/校验错误/取消/锁定零写请求；
 *   ② 荷载组合：Kind/Category/分项行/系数单位/就地校验/保存写入文档/取消；
 *   ③ 定义-材料：GPa 显示、规范身份只读、校验错误、新建保存、被引用删除保护；
 *   ④ 定义-截面：形状参数行、轮廓/特性预览（mm/m²/m⁴）、缺参占位、新建保存、
 *      被引用删除保护；
 *   ⑤ 锁定只读态：模型锁定后保存被拒、错误留在 footer、窗口不关；
 *   ⑥ 截图 p109-01…05，控制台 0 error。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p109-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P109_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p109-data'
const WORKSPACE_DIR = '/tmp/p109-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p109-verify-log.txt')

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
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  const page = await context.newPage()

  const consoleErrors = []
  const failedResponses = []
  let generateRequests = 0
  let previewRequests = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/struct/generate')) generateRequests += 1
    if (request.url().endsWith('/api/struct/preview-generate')) previewRequests += 1
  })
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

  async function state() {
    const response = await fetch(`${BASE}api/state?workspace=portal-frame`)
    return response.json()
  }

  async function waitForTree(timeout = 120_000) {
    await page.waitForFunction(
      () => {
        // P160 删除了左上 `.bio-viewport-hud`：等模型树出组头即可。
        return document.querySelectorAll('[data-group-header]').length > 0
      },
      null,
      { timeout, polling: 100 },
    )
    await page.waitForTimeout(500)
  }

  async function openWorkspace() {
    await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 240_000 })
    await waitForTree()
  }

  /** 清掉残留的模态层（取消生成时的确认框 / 旧对话框），避免 backdrop 挡住后续点击。 */
  async function dismissDialogs() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if ((await page.locator('.bio-dialog-layer').count()) === 0) return
      for (const label of ['确定', '关闭', '取消']) {
        const button = page
          .locator('.bio-dialog-layer .bio-dialog:visible button', { hasText: label })
          .last()
        if ((await button.count()) > 0) {
          await button.click({ force: true }).catch(() => {})
          await page.waitForTimeout(350)
          break
        }
      }
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(250)
    }
  }

  async function activateTab(label) {
    await dismissDialogs()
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

  async function fill(selector, value) {
    const input = page.locator(selector).last()
    await input.fill(String(value))
  }

  async function choose(selector, value) {
    await page.locator(selector).last().selectOption(String(value))
  }

  async function textOf(selector) {
    return (await page.locator(selector).last().textContent()) ?? ''
  }

  async function toggleLock() {
    await clickCommand('struct.model.toggle-lock')
    await page.waitForTimeout(500)
  }

  /* ── 0. 夹具：荷载样式 + 线性静力工况（组合对话框需要可选工况） ── */
  await openWorkspace()
  expect(true, '门式刚架打开（模型树 / 画布就绪）')
  const patternResult = await postJson('/api/struct/patterns', {
    action: 'create',
    pattern: { name: 'P109 恒载', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
  })
  expect(
    patternResult.status === 200 && patternResult.json?.ok === true,
    '夹具：创建荷载样式 P109 恒载',
    patternResult.text.slice(0, 120),
  )
  const caseResult = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: 'P109 工况A',
      type: 'linear-static',
      loads: [{ pattern: 'P109 恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  })
  expect(
    caseResult.status === 200 && caseResult.json?.ok === true,
    '夹具：创建线性静力工况 P109 工况A',
    caseResult.text.slice(0, 120),
  )
  await openWorkspace()

  /* ─────────────── 1. 轴网生成：字段 / 单位 / 联动 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.model.grid')
  await waitDialog('.gen-root')
  expect((await textOf('.bio-dialog-title')).includes('轴网生成'), '生成：标题为轴网生成')
  const genCounts = page.locator('.gen-count')
  expect((await genCounts.count()) === 3, '生成：跨数 X/Y + 层数三个数值输入')
  expect((await genCounts.first().inputValue()) === '3', '生成：默认 X 向 3 跨')
  expect((await page.locator('.gen-span-input').count()) === 5, '生成：默认 3+2 跨共 5 个跨度输入')
  expect((await page.locator('.gen-height-input').count()) === 3, '生成：默认 3 层层高输入')
  expect((await page.locator('.gen-base').inputValue()) === '0.000', '生成：首层标高 0.000')
  expect((await page.locator('.gen-material').inputValue()) === 'C30', '生成：材料 C30')
  expect((await page.locator('.gen-svg').count()) === 1, '生成：预览 SVG 已挂载')
  const genUnits = await page.locator('.gen-unit').allTextContents()
  expect(genUnits.includes('m'), '生成：跨度/层高单位 m', genUnits.join(',').slice(0, 120))
  expect(genUnits.includes('kN/m²'), '生成：楼面恒载单位 kN/m²', genUnits.join(',').slice(0, 120))
  await page.waitForFunction(
    () => (document.querySelector('.gen-summary-counts')?.textContent ?? '').includes('将生成'),
    null,
    { timeout: 30_000, polling: 100 },
  )
  expect((await textOf('.gen-summary-counts')).includes('将生成：'), '生成：服务端预演统计显示')
  expect(previewRequests >= 1, '生成：预演请求已发出', `POST × ${previewRequests}`)

  // 楼面恒载只在勾选“面”时可用（勾选联动）。
  const generateChecks = page.locator('.gen-check-input')
  expect((await generateChecks.count()) === 4, '生成：四项生成内容复选框')
  expect(await page.locator('.gen-floor-dead').isDisabled(), '生成：未勾面时恒载输入禁用')
  await generateChecks.nth(2).check()
  await page.waitForTimeout(200)
  expect(await page.locator('.gen-floor-dead').isEnabled(), '生成：勾选面后恒载输入启用')
  await generateChecks.nth(2).uncheck()
  await page.waitForTimeout(200)

  // 校验错误：跨度 0 → aria-invalid + 提示 + 生成禁用。
  const firstSpan = page.locator('.gen-span-input').first()
  await firstSpan.fill('0')
  expect(
    (await firstSpan.getAttribute('aria-invalid')) === 'true',
    '生成：跨度 0 标红 aria-invalid',
  )
  expect((await textOf('.gen-client-hint')).includes('跨度必须为正'), '生成：跨度 0 中文提示', await textOf('.gen-client-hint'))
  expect(await page.locator('.gen-generate').isDisabled(), '生成：校验不通过时生成禁用')
  await firstSpan.fill('6')
  expect(await page.locator('.gen-generate').isEnabled(), '生成：改回合法值后生成恢复可用')
  // 等防抖预演回来再截图：第一屏应该是"这组参数会生成什么"，不是旧错误。
  await page.waitForFunction(
    () => (document.querySelector('.gen-summary-counts')?.textContent ?? '').includes('将生成'),
    null,
    { timeout: 30_000, polling: 100 },
  )
  await screenshot('p109-01-generate.png')

  // 取消：不写文档、窗口关闭。
  // 只点**可见**对话框里的取消（旧对话框可能仍挂在 DOM 里）。
  const visibleCancel = page
    .locator('.bio-dialog-layer .bio-dialog:visible .gen-cancel')
    .last()
  await visibleCancel.click()
  await page.waitForTimeout(500)
  // 参数改过之后取消会弹「参数未应用，确定关闭？」确认框：点确定才会真的关。
  const discardConfirm = page.locator(
    '.bio-dialog[data-dialog-id="bio-ui.message.confirm"] button',
    { hasText: '确定' },
  ).last()
  if ((await discardConfirm.count()) > 0) {
    await discardConfirm.click()
    await page.waitForTimeout(500)
  }
  await dismissDialogs()
  expect((await page.locator('.gen-root:visible').count()) === 0, '生成：取消关闭窗口')
  expect(generateRequests === 0, '生成：取消零 /api/struct/generate 写请求', `POST × ${generateRequests}`)

  /* ─────────────── 2. 生成锁定态：footer 报错、零写请求 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.model.grid')
  await waitDialog('.gen-root')
  await toggleLock()
  await page.locator('.gen-generate').click()
  await page.waitForFunction(
    () => (document.querySelector('.gen-footer-error')?.textContent ?? '').trim() !== '',
    null,
    { timeout: 20_000, polling: 100 },
  )
  const lockedGenerate = await textOf('.gen-footer-error')
  expect(lockedGenerate.includes('模型已锁定'), '生成：锁定态保存被拒并给出原因', lockedGenerate)
  expect(lockedGenerate.includes('解锁'), '生成：锁定原因写明解锁路径')
  expect((await page.locator('.gen-root').count()) === 1, '生成：锁定失败不关窗')
  expect(generateRequests === 0, '生成：锁定态零写请求', `POST × ${generateRequests}`)
  await page.locator('.gen-cancel').click()
  await page.waitForTimeout(300)
  await toggleLock()
  expect((await textOf('.bio-status-text')).includes('已解锁'), '锁定：解锁后状态栏恢复', await textOf('.bio-status-text'))

  /* ─────────────── 3. 荷载组合：字段 / 校验 / 保存 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.define.combination')
  await waitDialog('.combination-dialog-root')
  expect((await page.locator('.combination-kind option').count()) === 4, '组合：叠加方式 4 项')
  expect((await page.locator('.combination-category option').count()) === 5, '组合：规范类别 5 项')
  await fill('.combination-name', 'P109 组合')
  await page.locator('.combination-add').click()
  await page.waitForTimeout(250)
  expect((await page.locator('.combination-factor-case-0').count()) === 1, '组合：添加分项行')
  await choose('.combination-factor-case-0', 'P109 工况A')
  await fill('.combination-factor-value-0', '1.2')
  expect((await page.locator('.combination-factor-value-0').inputValue()) === '1.2', '组合：分项系数输入 1.2')
  await choose('.combination-kind', 'envelope')
  await choose('.combination-category', 'fundamental')
  expect(await page.locator('.combination-ok').isEnabled(), '组合：合法输入后可保存')
  await screenshot('p109-02-combination.png')
  await page.locator('.combination-ok').click()
  await page.waitForTimeout(800)
  const afterCombination = await state()
  const combinations = afterCombination.projectDocument.loadCombinations ?? []
  expect(
    combinations.some(
      (item) =>
        item.name === 'P109 组合' &&
        item.kind === 'envelope' &&
        item.category === 'fundamental' &&
        item.factors?.['P109 工况A'] === 1.2,
    ),
    '组合：保存写入文档（kind/category/系数）',
    JSON.stringify(combinations.map((item) => [item.name, item.kind, item.category])),
  )

  // 重开（先刷新工作区，确保数据源读到新工况/组合）：组合名与工况名共用一个
  // 结果索引，填一个已存在的工况名 → 就地报「已被占用」、确定禁用。
  await openWorkspace()
  await activateTab('编辑')
  await clickCommand('struct.define.combination')
  await waitDialog('.combination-dialog-root')
  await fill('.combination-name', 'P109 工况A')
  await page.waitForTimeout(250)
  expect((await textOf('.combination-error')).includes('已被占用'), '组合：重名就地报错', await textOf('.combination-error'))
  expect(await page.locator('.combination-ok').isDisabled(), '组合：校验不通过时确定禁用')
  await page.locator('.combination-cancel').click()
  await page.waitForTimeout(300)
  expect((await page.locator('.combination-dialog-root').count()) === 0, '组合：取消关闭窗口')

  /* ─────────────── 4. 定义-材料：字段 / 只读 / 错误 / 保存 / 删除保护 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.define.material')
  await waitDialog('.defs-root')
  expect((await page.locator('.defs-list-item').count()) >= 1, '材料：左侧定义列表非空')
  expect((await page.locator('.defs-norm').isDisabled()) === true, '材料：规范身份只读（下拉禁用）')
  await page.locator('.defs-nu').scrollIntoViewIfNeeded()
  const materialUnits = await page.locator('.bio-form-unit').allTextContents()
  expect(materialUnits.includes('GPa'), '材料：弹性模量单位 GPa', materialUnits.join(',').slice(0, 120))
  expect(materialUnits.includes('kg/m³'), '材料：密度单位 kg/m³', materialUnits.join(',').slice(0, 120))
  expect((await textOf('.defs-usage')).includes('被'), '材料：显示被引用构件数', await textOf('.defs-usage'))
  await screenshot('p109-03-material.png')

  // 校验错误：E 空 → aria-invalid + 中文错误 + 应用/确定禁用。
  await fill('.defs-E', '')
  expect(
    (await page.locator('.defs-E').getAttribute('aria-invalid')) === 'true',
    '材料：E 空 aria-invalid',
  )
  expect((await textOf('.defs-fields-error')).includes('弹性模量 E 必填'), '材料：E 空中文错误', await textOf('.defs-fields-error'))
  expect(await page.locator('.defs-apply').isDisabled(), '材料：校验不通过时应用禁用')
  await fill('.defs-E', '30')

  // 新建材料并保存。
  await page.locator('.defs-new').click()
  await page.waitForTimeout(300)
  await fill('.defs-name', 'P109-C40')
  await fill('.defs-E', '32.5')
  await fill('.defs-nu', '0.2')
  await fill('.defs-density', '2500')
  await page.locator('.defs-apply').click()
  await page.waitForTimeout(900)
  const afterMaterial = await state()
  const materials = afterMaterial.projectDocument.materials ?? []
  expect(
    materials.some((item) => item.name === 'P109-C40' && item.E === 32.5e9),
    '材料：保存请求体写入文档（GPa → Pa）',
    JSON.stringify(materials.map((item) => [item.name, item.E])),
  )

  // 被引用删除保护：选回被 4 根构件引用的 C30 再删除。
  const c30Row = page.locator('.defs-list-item', { hasText: 'C30' }).first()
  await c30Row.click()
  await page.waitForTimeout(300)
  await page.locator('.defs-delete').click()
  await page.waitForTimeout(800)
  const materialDeleteError = await textOf('.defs-footer-error')
  expect(/引用|不能删除/.test(materialDeleteError), '材料：被引用删除被拒绝', materialDeleteError)
  expect((await page.locator('.defs-root').count()) === 1, '材料：删除失败不关窗')
  await closeDialog()

  /* ─────────────── 5. 定义-截面：参数 / 预览 / 缺参 / 保存 / 删除保护 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.define.section')
  await waitDialog('.defs-root')
  expect((await page.locator('.defs-param').count()) === 2, '截面：矩形参数行 2 个')
  expect((await page.locator('.defs-param[data-param="b"]').inputValue()) === '0.4', '截面：b = 0.4 m')
  expect((await page.locator('.defs-param[data-param="h"]').inputValue()) === '0.4', '截面：h = 0.4 m')
  expect((await page.locator('.defs-outline svg').count()) === 1, '截面：轮廓 SVG 已画')
  const dimensionTexts = await page.locator('.defs-outline text').allTextContents()
  expect(dimensionTexts.some((text) => text.includes('mm')), '截面：尺寸标注用 mm', dimensionTexts.join(' / '))
  const previewText = await textOf('.defs-preview-body')
  expect(previewText.includes('m²'), '截面：特性预览面积单位 m²', previewText.replace(/\s+/g, ' ').slice(0, 120))
  expect(previewText.includes('m⁴') || previewText.includes('m4'), '截面：惯性矩单位 m⁴')
  await screenshot('p109-04-section.png')

  // 形状切换：矩形 → H 型钢（6 个参数行），再切回。
  await choose('.defs-shape', 'h')
  await page.waitForTimeout(300)
  expect((await page.locator('.defs-param').count()) === 6, '截面：H 型钢参数行 6 个')
  await choose('.defs-shape', 'rect')
  await page.waitForTimeout(300)

  // 缺参：清空 h → 占位 + 参数错误 + 确定禁用。
  await fill('.defs-param[data-param="h"]', '')
  expect((await page.locator('.defs-outline-placeholder').count()) === 1, '截面：缺参显示占位，不画错形状')
  expect((await textOf('.defs-params-error')).includes('参数'), '截面：缺参显示参数错误', await textOf('.defs-params-error'))
  expect(await page.locator('.defs-confirm').isDisabled(), '截面：校验不通过时确定禁用')
  await screenshot('p109-05-errors.png')
  await fill('.defs-param[data-param="h"]', '0.4')

  // 新建截面并保存。
  await page.locator('.defs-new').click()
  await page.waitForTimeout(300)
  await fill('.defs-name', 'P109-截面')
  await page.locator('.defs-apply').click()
  await page.waitForTimeout(900)
  const afterSection = await state()
  // ADR-0045：截面拆成 frameSections / surfaceSections；这里是框架截面对话框。
  const sections = afterSection.projectDocument?.frameSections ?? []
  expect(
    sections.some((item) => item.name === 'P109-截面' && item.shape === 'rect'),
    '截面：保存请求体写入文档（frameSections）',
    JSON.stringify(sections.map((item) => item.name)),
  )

  // 被引用删除保护：选回被 12 根构件引用的 400×400 再删除。
  const referenced = page.locator('.defs-list-item', { hasText: '400×400' }).first()
  await referenced.click()
  await page.waitForTimeout(300)
  await page.locator('.defs-delete').click()
  await page.waitForTimeout(800)
  const sectionDeleteError = await textOf('.defs-footer-error')
  expect(/引用|不能删除/.test(sectionDeleteError), '截面：被引用删除被拒绝', sectionDeleteError)
  expect((await page.locator('.defs-root').count()) === 1, '截面：删除失败不关窗')
  await closeDialog()

  /* ─────────────── 6. 锁定只读态：材料保存被拒 ─────────────── */
  await activateTab('编辑')
  await clickCommand('struct.define.material')
  await waitDialog('.defs-root')
  // 锁定命令在「建模」页：切页不关非模态窗口。
  await activateTab('编辑')
  await toggleLock()
  await fill('.defs-E', '31')
  await page.locator('.defs-apply').click()
  await page.waitForTimeout(900)
  const lockedMaterialError = await textOf('.defs-footer-error')
  expect(/锁定|model-locked/.test(lockedMaterialError), '锁定：材料保存被拒并给出原因', lockedMaterialError)
  expect((await page.locator('.defs-root').count()) === 1, '锁定：保存失败不关窗')
  await toggleLock()
  await activateTab('编辑')
  await closeDialog()

  /* ─────────────── 7. 控制台 / 网络 ─────────────── */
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
  expect(generateRequests === 0, '全流程零 /api/struct/generate 写请求', `POST × ${generateRequests}`)

  const passed = checks.filter((item) => item.pass).length
  note(`\n结果：${passed}/${checks.length} 通过`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`,
    'utf8',
  )
  if (passed !== checks.length) process.exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
}
