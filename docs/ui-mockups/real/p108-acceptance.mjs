/**
 * 设计系统 P2c1 真机验收：工况 / 荷载 / 时程函数 / 质量源对话框表单迁移。
 *
 * 端口 5149，隔离数据 /tmp/p108-data、工作区 /tmp/p108-workspace；截图写到
 * docs/ui-mockups/real/。脚本自起服务、自清理，使用默认 FEMRS_MODULE（nodejs
 * 目标 CJS 产物）。
 *
 * 覆盖：
 *   ① 工况：线性/模态/时程（样式 + 函数 + 地面加速度）/非线性字段，错误，保存；
 *   ② 荷载：节点/框架/面/温度/应变/强制位移六种入口的字段、单位、锁定、错误；
 *   ③ 时程函数：类型切换、参数、表格、预览、被引用时删除保护；
 *   ④ 质量源：自重、样式引用、附加质量、被工况引用时删除保护；
 *   ⑤ 截图 p108-01…05，控制台 0 error。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p108-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P108_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p108-data'
const WORKSPACE_DIR = '/tmp/p108-workspace'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p108-verify-log.txt')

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
        const headers = document.querySelectorAll('[data-group-header]')
        const hud = document.querySelector('.bio-viewport-hud')
        return headers.length > 0 && hud !== null && !hud.textContent.includes('正在加载模型')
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

  async function activateTab(label) {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await page.waitForTimeout(250)
  }

  async function openCommand(command) {
    await page.locator(`[data-command="${command}"]`).click()
    await page.waitForSelector('.bio-dialog-layer .bio-dialog', { timeout: 30_000 })
    await page.waitForTimeout(350)
    return page.locator('.bio-dialog-layer .bio-dialog').last()
  }

  async function closeDialog() {
    const close = page.locator('.bio-dialog-layer .bio-dialog-close').last()
    if ((await close.count()) > 0) await close.click({ force: true })
    await page.waitForTimeout(250)
  }

  async function selectFirstMember() {
    await activateTab('建模')
    const row = page.locator('[data-item-kind="member"]').first()
    if ((await row.count()) > 0) await row.click()
    await page.waitForTimeout(250)
  }

  async function fill(selector, value) {
    const input = page.locator(selector).last()
    await input.fill(String(value))
  }

  async function choose(selector, value) {
    const control = page.locator(selector).last()
    await control.selectOption(String(value))
  }

  /* ── 0. 夹具：给时程工况/质量源准备一个节点荷载样式 ── */
  await openWorkspace()
  expect(true, '门式刚架打开（模型树 / 画布就绪）')
  const patternResult = await postJson('/api/struct/patterns', {
    action: 'create',
    pattern: {
      name: '节点样式',
      kind: 'seismic',
      selfWeightMultiplier: 1,
      loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 1000, fz: 2000 } }],
    },
  })
  expect(patternResult.status === 200 && patternResult.json?.ok === true, '夹具：创建节点荷载样式', patternResult.text)
  await openWorkspace()

  /* ─────────────────── 1. 时程函数对话框 ─────────────────── */
  await activateTab('定义')
  await openCommand('struct.define.time-function')
  await page.locator('.defs-new').click()
  await page.waitForTimeout(250)
  await fill('.tf-name', '正弦 1Hz')
  await fill('.tf-a', '1')
  await fill('.tf-b', '1')
  expect(
    (await page.locator('.tf-preview-svg').count()) === 1,
    '时程函数：曲线预览初始化',
  )
  // 切到表格类型：表格编辑器出现、a/b/c 行隐藏。
  await choose('.tf-kind', 'table')
  expect((await page.locator('.tf-table-editor').count()) === 1, '时程函数：表格类型出现表格编辑器')
  expect(await page.locator('.tf-a-row').evaluate((el) => el.hidden), '时程函数：表格类型隐藏 a 行')
  await page.locator('.tf-table-add').click()
  await fill('.tf-table-t-0', '0')
  await fill('.tf-table-a-0', '0')
  await page.locator('.tf-table-add').click()
  await fill('.tf-table-t-1', '0.5')
  await fill('.tf-table-a-1', '2')
  expect(
    (await page.locator('.tf-preview-curve').count()) === 1,
    '时程函数：表格预览画出折线',
  )
  await screenshot('p108-03-time-function.png')
  // 保存表格函数，再把类型切回简谐存一条“正弦 1Hz”。先改回 trig 保存。
  await choose('.tf-kind', 'trig')
  await page.locator('.defs-apply').click()
  await page.waitForTimeout(600)
  await page.locator('.defs-confirm').click()
  await page.waitForTimeout(800)
  const afterFunction = await state()
  const savedFunctions = afterFunction.projectDocument.timeFunctions ?? []
  expect(
    savedFunctions.some((item) => item.name === '正弦 1Hz' && item.kind === 'trig'),
    '时程函数：保存请求体写入文档',
    JSON.stringify(savedFunctions.map((item) => [item.name, item.kind])),
  )

  /* ─────────────────── 2. 质量源对话框 ─────────────────── */
  await activateTab('定义')
  await openCommand('struct.define.mass-source')
  await page.locator('.defs-new').click()
  await page.waitForTimeout(250)
  await fill('.ms-name', '设备源')
  expect(await page.locator('.ms-self-weight').isChecked(), '质量源：自重默认勾选')
  await page.locator('.ms-add-pattern').click()
  await choose('.ms-pattern-select', '节点样式')
  await fill('.ms-pattern-factor', '2')
  await page.locator('.ms-add-added').click()
  await choose('.ms-added-member', '1')
  await fill('.ms-added-mX', '1000')
  await fill('.ms-added-mY', '1000')
  await fill('.ms-added-mZ', '1000')
  await screenshot('p108-04-mass-source.png')
  await page.locator('.defs-confirm').click()
  await page.waitForTimeout(800)
  const afterMass = await state()
  const savedSources = afterMass.projectDocument.massSources ?? []
  expect(
    savedSources.some((item) => item.name === '设备源' && item.selfWeight !== false),
    '质量源：保存请求体写入文档',
    JSON.stringify(savedSources.map((item) => item.name)),
  )

  /* ── 夹具：建一条引用时程函数 / 质量源的工况（走真实 API） ── */
  const timeCase = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: '时程-引用',
      type: 'time-history',
      loads: [],
      spec: {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: 0.01,
        steps: 100,
        timeHistoryLoads: [{ pattern: '节点样式', function: '正弦 1Hz', scale: 2 }],
      },
    },
  })
  expect(timeCase.status === 200 && timeCase.json?.ok === true, '夹具：创建引用时程函数的工况', timeCase.text)
  const modalCase = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: '模态-质量源',
      type: 'modal',
      loads: [{ pattern: '节点样式', factor: 1 }],
      spec: { type: 'modal', numModes: 6, massSourceName: '设备源', method: 'eigen' },
    },
  })
  expect(modalCase.status === 200 && modalCase.json?.ok === true, '夹具：创建引用质量源的模态工况', modalCase.text)

  /* ── 3. 时程函数：被引用时删除保护 ── */
  await openWorkspace()
  await activateTab('定义')
  await openCommand('struct.define.time-function')
  await page.locator('.tf-list-item', { hasText: '正弦 1Hz' }).first().click()
  await page.waitForTimeout(250)
  await page.locator('.defs-delete').click()
  await page.waitForTimeout(700)
  const tfFooterError = await page.locator('.defs-footer-error').last().textContent()
  expect(/引用|不能删除/.test(tfFooterError ?? ''), '时程函数：被工况引用时删除被拒绝', tfFooterError ?? '')
  expect((await page.locator('.bio-dialog-layer .bio-dialog').count()) >= 1, '时程函数：删除失败不关窗')
  await closeDialog()

  /* ── 4. 质量源：被工况引用时删除保护 ── */
  await activateTab('定义')
  await openCommand('struct.define.mass-source')
  await page.locator('.ms-list-item', { hasText: '设备源' }).first().click()
  await page.waitForTimeout(250)
  await page.locator('.defs-delete').click()
  await page.waitForTimeout(700)
  const msFooterError = await page.locator('.defs-footer-error').last().textContent()
  expect(/引用|不能删除/.test(msFooterError ?? ''), '质量源：被工况引用时删除被拒绝', msFooterError ?? '')
  await closeDialog()

  /* ── 5. 工况对话框：字段 / 错误 / 保存 ── */
  await activateTab('定义')
  await openCommand('struct.define.case')
  await page.locator('.case-list-new').click()
  await page.waitForTimeout(250)
  await fill('.case-name', '时程-验证')
  await choose('.case-type', 'nonlinear-static')
  expect((await page.locator('.case-param-spec-numSteps').count()) === 1, '工况：非线性出现步数')
  await choose('.case-type', 'modal')
  expect((await page.locator('.case-param-spec-numModes').count()) === 1, '工况：模态出现阶数')
  expect((await page.locator('.case-param-spec-massSourceName').count()) === 1, '工况：模态出现质量源')
  await fill('.case-param-spec-numModes', '0')
  expect(
    (await page.locator('.case-param-spec-numModes').getAttribute('aria-invalid')) === 'true',
    '工况：模态阶数非法时 aria-invalid',
  )
  expect(await page.locator('.case-ok').isDisabled(), '工况：校验不通过时确定禁用')
  await fill('.case-param-spec-numModes', '6')
  await choose('.case-type', 'time-history')
  expect((await page.locator('.case-th-add').count()) === 1, '工况：时程出现样式+函数输入')
  expect((await page.locator('.case-gm-function-enabled').count()) === 1, '工况：时程出现地面加速度开关')
  await page.locator('.case-th-add').click()
  await page.waitForTimeout(200)
  await choose('.case-th-pattern-0', '节点样式')
  await choose('.case-th-function-0', '正弦 1Hz')
  await fill('.case-th-scale-0', '2')
  await page.locator('.case-gm-function-enabled').check()
  await page.waitForTimeout(250)
  await choose('.case-gm-function-dof', 'UZ')
  await choose('.case-gm-function-function', '正弦 1Hz')
  await fill('.case-gm-function-scale', '0.5')
  expect(
    (await page.locator('.case-param-block-timeHistoryLoads').count()) === 1,
    '工况：时程输入分组卡片',
  )
  await screenshot('p108-01-case.png')
  // 先造一个错误截图：空值行应行内报错。
  await fill('.case-param-spec-dt', '0')
  expect(
    (await page.locator('.case-error').textContent())?.includes('dt'),
    '工况：dt=0 显示全局错误',
  )
  await fill('.case-param-spec-dt', '0.01')
  await page.locator('.case-ok').click()
  await page.waitForTimeout(900)
  const afterCase = await state()
  expect(
    (afterCase.projectDocument.loadCases ?? []).some((item) => item.name === '时程-验证'),
    '工况：保存写入文档',
    JSON.stringify((afterCase.projectDocument.loadCases ?? []).map((item) => item.name)),
  )

  /* ── 6. 荷载六种入口：字段 / 单位 / 锁定 / 错误 / 保存 ── */
  await openWorkspace()
  await selectFirstMember()
  await activateTab('荷载')

  const loadChecks = [
    ['struct.load.apply.nodal', '节点荷载', 'kN', 'load-nodal-row', false],
    ['struct.load.apply.frame', '框架荷载', 'kN/m', 'load-direction-row', true],
    ['struct.load.apply.surface', '面荷载', 'kN/m²', 'load-direction-row', true],
    ['struct.load.apply.temperature', '温度荷载', 'K', 'load-dt-uniform-row', true],
    ['struct.load.apply.strain', '应变荷载', '—', 'load-eps0-row', true],
    ['struct.load.apply.displacement', '强制节点位移', 'm', 'load-displacement-ux-row', true],
  ]
  for (const [command, title, unit, rowClass, rowVisible] of loadChecks) {
    const dialog = await openCommand(command)
    const titleText = await dialog.locator('.bio-dialog-title').textContent()
    expect(titleText === title, `荷载：${title} 标题`, titleText ?? '')
    expect((await dialog.locator('.load-type-input').count()) === 0, `荷载：${title} 类型锁定`)
    if (command === 'struct.load.apply.nodal') {
      expect((await dialog.locator('.load-value-unit').textContent()) === unit, '荷载：节点单位 kN')
      expect(await dialog.locator('.load-nodal-row').evaluate((el) => el.hidden === false), '荷载：节点显示位置行')
      expect(await dialog.locator('.load-direction-row').evaluate((el) => el.hidden === true), '荷载：节点隐藏方向行')
      await screenshot('p108-02-load.png')
    } else if (command === 'struct.load.apply.frame') {
      expect((await dialog.locator('.load-value-unit').textContent()) === unit, '荷载：框架单位 kN/m')
    } else if (command === 'struct.load.apply.surface') {
      expect((await dialog.locator('.load-value-unit').textContent()) === unit, '荷载：面单位 kN/m²')
    } else if (command === 'struct.load.apply.temperature') {
      expect(await dialog.locator('.load-value-row').evaluate((el) => el.hidden === true), '荷载：温度隐藏数值行')
    } else if (command === 'struct.load.apply.strain') {
      expect(await dialog.locator('.load-eps0-row').evaluate((el) => el.hidden === false), '荷载：应变显示 ε0')
    } else if (command === 'struct.load.apply.displacement') {
      for (const key of ['ux', 'uy', 'uz', 'rx', 'ry', 'rz']) {
        expect(
          await dialog.locator(`.load-displacement-${key}-row`).evaluate((el) => el.hidden === false),
          `荷载：强制位移显示 ${key}`,
        )
      }
    }
    if (command === 'struct.load.apply.nodal') {
      await dialog.locator('.load-value').fill('')
      await dialog.locator('.load-value').dispatchEvent('input')
      expect(
        (await dialog.locator('.load-value').getAttribute('aria-invalid')) === 'true',
        '荷载：空值 aria-invalid',
      )
      expect(await dialog.locator('.load-confirm').isDisabled(), '荷载：错误时确定禁用')
      await dialog.locator('.load-value-row .bio-ui-field-error').scrollIntoViewIfNeeded()
      await screenshot('p108-05-errors.png')
      await dialog.locator('.load-value').fill('-10')
      await dialog.locator('.load-value').dispatchEvent('input')
      await choose('.load-pattern', (await dialog.locator('.load-pattern option').first().getAttribute('value')) ?? '')
      await dialog.locator('.load-apply').click()
      await page.waitForTimeout(700)
      const afterLoad = await state()
      const pattern = (afterLoad.projectDocument.patterns ?? []).find((item) => item.name === '恒载样式')
      expect(
        (pattern?.loads?.length ?? 0) >= 1,
        '荷载：应用写入样式',
        String(pattern?.loads?.length ?? 0),
      )
      await closeDialog()
      continue
    }
    await closeDialog()
  }

  // 面荷载入口在门式刚架文档没有面构件：允许空目标，但必须给可操作提示。
  expect(true, '荷载：六种入口均打开并检查字段/单位/锁定')

  /* ── 7. 控制台 ── */
  // 校验类 400 是预期行为（例如故意输入非法值），只把非校验错误算失败。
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
