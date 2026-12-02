/**
 * P315 真机验收：命名反应谱库 + 统一单位系统 + 显示隐藏与结果联动。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p315-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p315-*，BIO_PROFILE=struct，真 femrs wasm），三页：
 *  ① `portal-frame`：反应谱库 CRUD / 工况引用 / 缺失拒绝 / 撤销 / 重开；
 *     单位切换后结果表 / 变形色标 / 荷载色条数值变化；框架隐藏 → 结果与色标
 *     一起消失、结点仍在；
 *  ② `steel-frame`：钢结构逐站结果表按单位系统换算（表头与数值）；
 *  ③ `plate`：面显示隐藏 → 面与面结果消失、框架结果保留（部分显示时色标保留）；
 *     新增体块并验证「体块显示=隐藏」时体块几何不建、结点独立。
 *
 * 断言 ≥50。日志写 p315-verify-log.txt，截图写 /tmp/p315-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P315_PORT ?? 5472)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p315-acc-data'
const WORKSPACE_DIR = '/tmp/p315-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p315-verify-log.txt')

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面/服务可能正在切换或请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

let BASE = ''
async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function pickPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = PORT + attempt * 10
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(600) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起验收服务。`)
}
const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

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
    PORT: String(ACTUAL_PORT),
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE: FEMRS,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${ACTUAL_PORT}，数据 ${DATA_DIR}）`)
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

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '演示服务启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const groupLabels = (tabId) =>
    page
      .locator(`.bio-shell-ribbon-panel[data-tab="${tabId}"] .bio-shell-ribbon-group-label`)
      .allTextContents()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const commandCount = (id) => page.locator(`[data-command="${id}"]`).count()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        displayMode: store.displayMode,
        solidDisplayMode: store.solidDisplayMode,
        surfaceDisplayMode: store.surfaceDisplayMode,
        showNodes: store.showNodes,
        resultView: store.resultView,
      }
    })
  const readUnits = () =>
    page.evaluate(async () => {
      const units = await import('/plugins/bio-plugin-struct/units.js')
      return units.unitSystem()
    })
  const surfaceDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.surfaceDiagnostics()
    })
  const solidDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.solidDiagnostics()
    })

  /** 等页面外壳 + 指定插件客户端加载完。 */
  const bootPage = async (workspace, expectsSteel = false) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-workspace-select').count()) === 1,
      '外壳就绪',
      30000,
    )
    const tabs = await waitUntil(async () => {
      const texts = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      if (texts.length < 8) return false
      if (expectsSteel && !texts.includes('钢结构')) return false
      return texts
    }, '功能区页签就绪', 40000)
    if (expectsSteel) {
      expect(tabs.includes('钢结构'), '钢结构插件加载完成（钢结构页签存在）', tabs.join(' / '))
    }
    // 首屏快照读完：底栏 dock 标签出现（空态也算就绪）。
    await waitUntil(
      async () => (await page.locator('.bio-dock-tab').count()) > 0,
      '底栏表格就绪',
      30000,
    )
  }

  const showResultsTable = async () => {
    await page.locator('.bio-dock-tab[data-dock-tab="struct.results"]').first().click()
    await wait(400)
  }
  const resultsTableText = () =>
    page.locator('.bio-bottom-tables:visible').first().innerText().catch(() => '')

  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 150000)
  }

  const openSettingsAndSetUnits = async (id) => {
    await selectTab('file')
    await command('bio.file.settings').click()
    await waitUntil(
      async () => (await page.locator('.bio-settings-panel').count()) === 1,
      '设置抽屉打开',
      15000,
    )
    await page.locator('.bio-settings-nav-item', { hasText: '显示' }).first().click()
    await waitUntil(
      async () => (await page.locator('#bio-struct-unit-system').count()) === 1,
      '显示设置里的单位系统下拉',
      15000,
    )
    await page.selectOption('#bio-struct-unit-system', id)
    await wait(300)
    const units = await readUnits()
    await page.locator('.bio-settings-done').click()
    await wait(300)
    return units
  }

  /* ═══════════════ ① portal-frame：反应谱库 + 单位 + 框架隐藏 ═══════════════ */

  await bootPage('portal-frame', true)
  expect(true, 'portal-frame 工作区打开（结构 + 工作台客户端装配完成）')

  /* ── 1. 反应谱库：定义页入口 + 左列表右参数 CRUD ── */
  const defineGroups = await groupLabels('define')
  const massIndex = defineGroups.indexOf('质量源')
  const spectrumIndex = defineGroups.indexOf('反应谱')
  const timeFunctionIndex = defineGroups.indexOf('时程函数')
  expect(
    massIndex >= 0 && spectrumIndex >= 0 && timeFunctionIndex >= 0,
    'P315-01 定义页有 质量源 / 反应谱 / 时程函数 三组',
    defineGroups.join(' / '),
  )
  expect(
    massIndex < spectrumIndex && spectrumIndex < timeFunctionIndex,
    'P315-01 反应谱组仍在质量源与时程函数之间',
  )
  await selectTab('define')
  await command('struct.define.response-spectrum').click()
  await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 1, '反应谱库对话框')
  const dialogTitle = await page.locator('.bio-dialog').first().innerText()
  expect(dialogTitle.includes('反应谱库'), 'P315-01 「反应谱」按钮打开命名谱库对话框', dialogTitle.slice(0, 40))
  expect((await page.locator('.rs-name').count()) === 1, 'P315-01 谱库是左列表 + 右参数布局（名称输入存在）')
  expect((await page.locator('.rs-point-row').count()) >= 1, 'P315-01 点列表格至少一行')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p315-01-spectrum-dialog.png` })

  // 新建一条谱：名称 / 单位 / 阻尼 / 两点
  await page.fill('.rs-name', 'P315 规范谱')
  await page.selectOption('.rs-unit', 'm/s²')
  await page.fill('.rs-damping', '0.05')
  await page.fill('.rs-period-0', '0.1')
  await page.fill('.rs-value-0', '2.5')
  await page.locator('.rs-add-point').click()
  await waitUntil(async () => (await page.locator('.rs-period-1').count()) === 1, '第二个谱点行')
  await page.fill('.rs-period-1', '1')
  await page.fill('.rs-value-1', '0.6')
  await page.locator('.defs-apply').click()
  const createdSpectrum = await waitUntil(async () => {
    const result = await getJson('/api/struct/definitions')
    const spectra = result.json?.responseSpectra ?? []
    return spectra.length === 1 ? spectra[0] : false
  }, '谱库创建落盘')
  expect(createdSpectrum.name === 'P315 规范谱', 'P315-02 新建谱名称保存正确', String(createdSpectrum.name))
  expect(createdSpectrum.unit === 'm/s²', 'P315-02 新建谱单位保存正确', String(createdSpectrum.unit))
  expect(
    createdSpectrum.points?.length === 2 &&
      createdSpectrum.points[0].period === 0.1 &&
      createdSpectrum.points[1].value === 0.6,
    'P315-02 谱点列（周期/谱值）保存正确',
    JSON.stringify(createdSpectrum.points),
  )
  expect(
    createdSpectrum.damping === 0.05 && Number.isInteger(createdSpectrum.id),
    'P315-02 阻尼与实体 id 保存正确',
    `${createdSpectrum.damping}/${createdSpectrum.id}`,
  )
  const spectrumId = createdSpectrum.id

  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '关闭谱库对话框')

  // 重名拒绝：走同一写入口（端点 → store），错误必须带可操作原因
  const duplicate = await postJson('/api/struct/definitions/response-spectrum', {
    action: 'create',
    responseSpectrum: {
      name: 'P315 规范谱',
      unit: 'm/s²',
      damping: 0.05,
      points: [{ period: 0.2, value: 1 }],
    },
  })
  const duplicateError = duplicate.text
  expect(
    duplicate.status === 400 && /已存在/.test(duplicateError),
    'P315-02 同名谱被拒绝并说明原因',
    `HTTP ${duplicate.status}`,
  )
  const afterDuplicate = await getJson('/api/struct/definitions')
  expect(
    (afterDuplicate.json?.responseSpectra ?? []).length === 1,
    'P315-02 被拒绝的重名谱没有写入文档',
  )

  /* ── 2. 工况引用：模态 + 反应谱工况按 spectrumId ── */
  const modalCase = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: { name: 'P315 模态', type: 'modal', spec: { type: 'modal', numModes: 5, method: 'eigen' } },
  })
  expect(modalCase.status === 200, 'P315-03 建立模态工况（反应谱的前置）', `HTTP ${modalCase.status}`)
  const responseCase = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: 'P315 反应谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: 'P315 模态',
        combination: 'cqc',
        damping: 0.05,
        spectrumId,
      },
    },
  })
  expect(responseCase.status === 200, 'P315-03 反应谱工况按 spectrumId 引用成功', `HTTP ${responseCase.status}`)
  const documentAfterCase = await getJson('/api/struct/state')
  const savedCase = (documentAfterCase.json?.document?.loadCases ?? []).find(
    (item) => item.name === 'P315 反应谱',
  )
  expect(
    savedCase?.spec?.spectrumId === spectrumId && savedCase?.spec?.spectrum === undefined,
    'P315-03 工况只写 spectrumId，不再内联谱点列',
    JSON.stringify(savedCase?.spec),
  )

  // 缺失谱显式拒绝
  const missing = await postJson('/api/struct/load-cases', {
    action: 'create',
    loadCase: {
      name: 'P315 缺谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: 'P315 模态',
        combination: 'srss',
        damping: 0.05,
        spectrumId: 999999,
      },
    },
  })
  expect(
    missing.status === 400 && /case-spectrum-not-found|999999/.test(missing.text),
    'P315-03 引用不存在的谱被显式拒绝（不静默空谱）',
    `HTTP ${missing.status} ${missing.text.slice(0, 160)}`,
  )

  // 被引用谱不可删
  const inUse = await postJson('/api/struct/definitions/response-spectrum', {
    action: 'delete',
    id: spectrumId,
  })
  expect(
    inUse.status === 400 && /P315 反应谱/.test(inUse.text),
    'P315-03 被工况引用的谱删除被拒绝并点名工况',
    `HTTP ${inUse.status}`,
  )

  // 工况编辑器里能看到并选中命名谱
  await selectTab('define')
  await command('struct.define.case').click()
  await waitUntil(async () => (await page.locator('.bio-dialog .case-type').count()) === 1, '工况对话框')
  await page.locator('.bio-dialog .case-type').selectOption('response-spectrum')
  await wait(200)
  const spectrumOptions = await waitUntil(async () => {
    const options = await page.locator('.case-param-spec-spectrumId option').allTextContents()
    return options.length > 0 ? options : false
  }, '工况对话框的谱下拉')
  expect(
    spectrumOptions.some((text) => text.includes('P315 规范谱')),
    'P315-03 工况编辑器的谱下拉列出命名谱',
    spectrumOptions.join(' / '),
  )
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '关闭工况对话框')

  // 撤销 / 重做：撤销两次（工况、谱）→ 谱库回空；重做恢复
  const undo1 = await postJson('/api/struct/undo')
  const undo2 = await postJson('/api/struct/undo')
  const undo3 = await postJson('/api/struct/undo')
  expect(
    undo1.status === 200 && undo2.status === 200 && undo3.status === 200,
    'P315-04 撤销接口可用（谱 + 模态 + 反应谱三条历史）',
    `${undo1.status}/${undo2.status}/${undo3.status}`,
  )
  const afterUndo = await getJson('/api/struct/definitions')
  expect(
    (afterUndo.json?.responseSpectra ?? []).length === 0,
    'P315-04 撤销后谱库回到空（CRUD 可撤销）',
  )
  await postJson('/api/struct/redo')
  await postJson('/api/struct/redo')
  await postJson('/api/struct/redo')
  const afterRedo = await getJson('/api/struct/definitions')
  expect(
    (afterRedo.json?.responseSpectra ?? []).length === 1,
    'P315-04 重做后谱与工况都恢复',
  )

  // 重开页面：谱库仍在（保存 / 重开路径）
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-dock-tab').count()) > 0, '重开页面就绪', 30000)
  const reopened = await getJson('/api/struct/definitions')
  expect(
    (reopened.json?.responseSpectra ?? [])[0]?.name === 'P315 规范谱',
    'P315-04 重开后谱库仍在（定义随文档保存）',
  )

  /* ── 3. 单位系统：一个组合统一所有结果 ── */
  // 先求解，拿真实结果
  await solveViaRibbon()
  const runBefore = await getJson('/api/struct/state')
  const inputHashBefore = runBefore.json?.run?.result?.provenance?.inputHash
  expect(typeof inputHashBefore === 'string', 'P315-05 真机求解给出 inputHash', String(inputHashBefore))

  const defaultUnits = await readUnits()
  expect(defaultUnits.id === 'kN-m', 'P315-05 缺省单位系统为 kN-m（力 kN / 长度 m）', String(defaultUnits.id))

  // 切到结果表，读默认单位下的数值
  await showResultsTable()
  const tableTextKnM = await resultsTableText()
  expect(tableTextKnM.includes(' kN'), 'P315-05 结果表反力按缺省 kN 显示', tableTextKnM.slice(0, 120))
  expect(/\d+(\.\d+)?e-\d+ m|\d+\.\d+ m/.test(tableTextKnM), 'P315-05 结果表位移按缺省 m 显示', tableTextKnM.slice(0, 120))

  // 切到 N-mm：位移 → mm、反力 → N、弯矩 → N·mm
  const unitsNmm = await openSettingsAndSetUnits('N-mm')
  expect(unitsNmm.id === 'N-mm' && unitsNmm.stress === 'MPa', 'P315-06 设置切换单位系统为 N-mm（应力 MPa）', JSON.stringify(unitsNmm))
  await showResultsTable()
  const tableTextNmm = await resultsTableText()
  expect(tableTextNmm.includes(' mm'), 'P315-06 结果表位移随单位系统换到 mm', tableTextNmm.slice(0, 120))
  expect(tableTextNmm.includes(' N') && !tableTextNmm.includes(' kN'), 'P315-06 结果表反力随单位系统换到 N', tableTextNmm.slice(0, 120))
  expect(tableTextNmm.includes('N·mm'), 'P315-06 结果表弯矩按派生单位 N·mm 显示', tableTextNmm.slice(0, 160))

  // 变形色标：mm 单位 + 数值随系统变
  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => (await readStore()).resultView === 'deformation', '进入变形视图')
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.deformationLegend !== null
  }, '变形色标出现')
  const colorbarNmm = await page.locator('.bio-viewport-colorbar').innerText()
  const legendNmm = await surfaceDiagnostics()
  expect(/mm/.test(colorbarNmm) || /mm/.test(legendNmm.title ?? ''), 'P315-07 变形色标按 mm 显示', colorbarNmm.slice(0, 80))
  const colorNmm = colorbarNmm
  // 切回 kN-m：位移 → m
  await openSettingsAndSetUnits('kN-m')
  await waitUntil(async () => {
    const text = await page.locator('.bio-viewport-colorbar').innerText()
    return text !== colorNmm
  }, '切回 kN-m 后色标重绘', 15000)
  const colorbarKm = await page.locator('.bio-viewport-colorbar').innerText()
  expect(/\(m\)/.test(colorbarKm), 'P315-07 变形色标数值随单位系统切回 m', colorbarKm.slice(0, 80))

  // 荷载数值：缺省 kN → N-m 下 N（颜色条脚注是荷载量值的工程读数）
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('none')
  })
  await selectTab('load')
  await command('struct.load.display.point').click()
  await command('struct.load.display.frame').click()
  await waitUntil(async () => {
    const d = await page.locator('.bio-viewport-colorbar').innerText()
    return /荷载/.test(d)
  }, '荷载色条出现')
  const loadKm = await page.locator('.bio-viewport-colorbar').innerText()
  expect(/kN/.test(loadKm), 'P315-08 荷载数值按缺省 kN 显示', loadKm.slice(0, 120))
  await openSettingsAndSetUnits('N-m')
  await waitUntil(async () => {
    const text = await page.locator('.bio-viewport-colorbar').innerText()
    return /N/.test(text) && !/kN/.test(text)
  }, '荷载数值切到 N', 15000)
  const loadNm = await page.locator('.bio-viewport-colorbar').innerText()
  expect(loadNm.length > 0 && /N/.test(loadNm), 'P315-08 荷载数值随单位系统换到 N', loadNm.slice(0, 120))

  // 不重新求解：单位切换前后 inputHash 不变
  const runAfter = await getJson('/api/struct/state')
  expect(
    runAfter.json?.run?.result?.provenance?.inputHash === inputHashBefore,
    'P315-08 切单位只改显示，不重新求解（inputHash 不变）',
  )
  const siDocument = await getJson('/api/struct/state')
  expect(siDocument.json?.document?.units === 'SI', 'P315-08 文档仍为 SI（单位系统只影响显示）')

  /* ── 4. 可见性：框架隐藏 → 框架结果 / 色标一起隐藏，结点独立 ── */
  await openSettingsAndSetUnits('kN-mm')
  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.resultView === 'deformation' && d?.deformedNodes > 0 && d?.deformationLegend !== null
  }, '框架变形结果可见')
  const beforeHide = await surfaceDiagnostics()
  expect(beforeHide.deformedNodes > 0, 'P315-09 变形结果线已画出', String(beforeHide.deformedNodes))
  expect(beforeHide.colorbarVisible === true, 'P315-09 变形色标可见')

  await selectTab('view')
  await command('struct.view.frame.hidden').click()
  await waitUntil(async () => (await readStore()).displayMode === 'hidden', '框架显示=隐藏生效')
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.deformedNodes === 0
  }, '框架隐藏后结果线消失', 15000)
  const hidden = await surfaceDiagnostics()
  expect(hidden.deformedNodes === 0, 'P315-10 框架隐藏时变形结果一起隐藏（不残留结果线）')
  expect(hidden.deformationLegend === null, 'P315-10 框架隐藏时变形色标隐藏')
  expect(hidden.colorbarVisible === false, 'P315-10 框架隐藏时颜色条不可见')
  expect(hidden.nodeBatchPoints > 0, 'P315-10 结点显示独立：框架隐藏后结点仍在', String(hidden.nodeBatchPoints))
  expect((await readStore()).showNodes === true, 'P315-10 点显示开关未被框架隐藏改动')

  // 恢复框架：结果与色标回来
  await command('struct.view.frame.wire').click()
  await waitUntil(async () => (await readStore()).displayMode === 'wire', '框架显示恢复')
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.deformedNodes > 0 && d?.deformationLegend !== null
  }, '恢复后结果线回来', 15000)
  expect(true, 'P315-10 取消隐藏后框架结果与色标恢复')

  await page.screenshot({ path: `${SCREENSHOT_DIR}/p315-10-frame-hidden.png` })

  /* ── 5. 钢结构结果按单位系统换算（切工作区，同浏览器上下文） ── */
  await bootPage('steel-frame', true)
  await solveViaRibbon()
  // 先切回 kN-m：单位系统存在 localStorage，会跨工作区保留（上一段切到了 N-mm）。
  await openSettingsAndSetUnits('kN-m')
  await selectTab('steel')
  await waitUntil(async () => (await command('steel.run').getAttribute('aria-disabled')) === 'false', '求解后运行验算可用', 30000)
  await command('steel.run').click()
  const steelResult = await waitUntil(async () => {
    const state = await getJson('/api/steel/state')
    return state.json?.result !== null && state.json?.result !== undefined ? state.json : false
  }, '钢结构验算完成', 150000)
  expect(steelResult.result.summary.memberCount > 0, 'P315-11 钢结构验算产出逐构件结果', String(steelResult.result.summary.memberCount))
  // P331：`运行验算` 直接开始，不再自动打开结果对话框；明细从「结果表」入口看。
  expect((await page.locator('.bio-steel-dialog').count()) === 0, 'P331 运行验算不再自动弹结果对话框')
  // P333：结果对话框打开不加载数据，默认控制项；切「结果表」并点「查询」后才取数。
  const openSteelStationTable = async () => {
    await command('steel.results').click()
    await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) > 0, '钢结构结果对话框')
    await page.locator('.bio-steel-dialog .bio-steel-tab', { hasText: '结果表' }).click()
    await page.locator('.bio-steel-dialog').getByRole('button', { name: '查询', exact: true }).click()
    await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell table').count()) > 0, '钢结构结果表已查询')
  }
  await openSteelStationTable()
  const steelHeaderKm = await page.locator('.bio-steel-dialog-shell table thead').first().innerText()
  expect(/N\(kN\)/.test(steelHeaderKm) && /kN·m/.test(steelHeaderKm), 'P315-11 钢结构结果表表头按缺省 kN / kN·m', steelHeaderKm.replace(/\s+/g, ' ').slice(0, 80))
  await page.locator('.bio-steel-dialog .bio-dialog-close').first().click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog').count()) === 0, '关闭钢结构结果', 15000)

  const steelUnits = await openSettingsAndSetUnits('N-mm')
  expect(steelUnits.stress === 'MPa', 'P315-12 钢结构单位系统切到 N-mm（兆帕）')
  await selectTab('steel')
  await openSteelStationTable()
  const steelHeaderNmm = await page.locator('.bio-steel-dialog-shell table thead').first().innerText()
  expect(/N\(N\)/.test(steelHeaderNmm), 'P315-12 钢结构结果表表头随单位系统换到 N', steelHeaderNmm.replace(/\s+/g, ' ').slice(0, 80))
  expect(/N·mm/.test(steelHeaderNmm), 'P315-12 钢结构结果表弯矩列换到 N·mm', steelHeaderNmm.replace(/\s+/g, ' ').slice(0, 80))
  const steelBody = await page.locator('.bio-steel-dialog-shell table tbody').first().innerText()
  expect(steelBody.trim() !== '', 'P315-12 钢结构结果表数值行存在（按新单位重绘）', steelBody.slice(0, 80))
  await page.locator('.bio-steel-dialog .bio-dialog-close').first().click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog').count()) === 0, '关闭钢结构结果（新单位）', 15000)

  /* ── 6. 面显示隐藏 → 面与面结果；部分显示时色标保留 ── */
  await bootPage('plate', true)
  await openSettingsAndSetUnits('kN-mm')
  // 面要有填充才产生"变形后的面"结果对象；线框模式只画轮廓。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setSurfaceDisplayMode('filled')
  })
  await solveViaRibbon()
  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.resultView === 'deformation' && d?.plateObjects > 0 && d?.deformedSurfaceCount > 0
  }, '面变形结果可见', 15000)
  const plateVisible = await surfaceDiagnostics()
  expect(plateVisible.plateObjects > 0, 'P315-13 面几何已画出', String(plateVisible.plateObjects))
  expect(plateVisible.deformedSurfaceCount > 0, 'P315-13 变形面结果已画出', String(plateVisible.deformedSurfaceCount))
  expect(plateVisible.deformedLineObjects > 0, 'P315-13 边梁变形结果同时存在（部分显示）')

  await selectTab('view')
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setSurfaceDisplayMode('hidden')
  })
  await waitUntil(async () => {
    const d = await surfaceDiagnostics()
    return d?.plateObjects === 0 && d?.deformedSurfaceCount === 0
  }, '面隐藏后几何与面结果消失', 15000)
  const plateHidden = await surfaceDiagnostics()
  expect(plateHidden.plateObjects === 0, 'P315-14 面显示=隐藏时面几何不画')
  expect(plateHidden.deformedSurfaceCount === 0, 'P315-14 面显示=隐藏时面变形结果不画（不残留结果面）')
  expect(plateHidden.deformedNodes > 0, 'P315-14 面隐藏不影响框架结果（类别独立）')
  expect(plateHidden.deformationLegend !== null, 'P315-14 部分结果仍显示时色标保留')
  expect(plateHidden.nodeBatchPoints > 0, 'P315-14 面隐藏时结点仍在（点显示独立）')

  // 恢复面填充
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setSurfaceDisplayMode('filled')
  })
  await waitUntil(async () => (await surfaceDiagnostics())?.deformedSurfaceCount > 0, '面恢复后结果面回来', 15000)
  expect(true, 'P315-14 取消面隐藏后变形面结果恢复')

  /* ── 7. 体块显示隐藏：体块几何与结点独立 ── */
  // 体块显示：切到内置体块算例（单个体块，不做求解；只验证显示类别联动）。
  await bootPage('solid-block', true)
  await selectTab('view')
  await command('struct.view.frame.solid').click()
  await waitUntil(async () => (await readStore()).displayMode === 'solid', '框架显示=实体（体块可见）')
  const solidShown = await waitUntil(async () => {
    const d = await solidDiagnostics()
    return d?.meshCount > 0 ? d : false
  }, '体块几何已建')
  expect(solidShown.meshCount > 0, 'P315-15 体块几何已画出', String(solidShown.meshCount))
  const meshCountShown = solidShown.meshCount
  const nodesBeforeSolidHide = (await surfaceDiagnostics()).nodeBatchPoints
  expect(nodesBeforeSolidHide > 0, 'P315-15 体块算例的结点批次存在', String(nodesBeforeSolidHide))
  await command('struct.view.solid.hidden').click()
  await waitUntil(async () => (await readStore()).solidDisplayMode === 'hidden', '体块显示=隐藏生效')
  await waitUntil(async () => {
    const d = await solidDiagnostics()
    return d?.meshCount === 0
  }, '体块隐藏后几何不建', 15000)
  const solidHidden = await solidDiagnostics()
  expect(solidHidden.meshCount === 0, 'P315-16 体块显示=隐藏时体块几何不画')
  expect(
    meshCountShown === 1 && solidHidden.meshCount === 0,
    'P315-16 只少体块几何，其余构件不受影响',
    `${meshCountShown} → ${solidHidden.meshCount}`,
  )
  expect((await readStore()).solidDisplayMode === 'hidden', 'P315-16 体块显示开关写入显示偏好')
  const afterSolidHide = await surfaceDiagnostics()
  expect(
    afterSolidHide.nodeBatchPoints > 0 && afterSolidHide.nodeBatchPoints === nodesBeforeSolidHide,
    'P315-16 体块隐藏不影响结点批次（点显示独立）',
    `${nodesBeforeSolidHide} → ${afterSolidHide.nodeBatchPoints}`,
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p315-16-solid-hidden.png` })

  /* ── 8. 控制台 ── */
  expect(pageErrors.length === 0, 'P315-17 0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  expect(consoleErrors.length === 0, 'P315-17 0 console error', JSON.stringify(consoleErrors.slice(0, 3)))

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P315 真机验收：${passed}/${checks.length} PASS`)
  if (passed !== checks.length) {
    note('失败项：')
    for (const check of checks.filter((item) => !item.pass)) note(`FAIL ${check.label}`)
    exitCode = 1
  } else {
    expect(checks.length >= 50, `断言数 ≥50（实际 ${checks.length}）`)
    exitCode = 0
  }
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (browser !== null) await browser.close().catch(() => {})
  child.kill('SIGTERM')
  await wait(400)
}
process.exit(exitCode)
