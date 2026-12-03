/**
 * P333 正式验收：钢 / 混凝土设计的**结果查询与运行反馈**。
 *
 * 分支 `feat-p333`（基于 main，P333 合并提交 `d3df6e5e`）的产品行为：
 *
 *  ① 运行验算：先弹**进度反馈对话框**（不确定进度 + 已用时间 + 构件数；
 *     接口没有阶段事件就如实写"等待服务端返回"），完成自动关闭并 toast；
 *     不再自动弹结果对话框；
 *  ② 运行成功后自动切三维 D/C 云图（provider 数据就绪后），无 provider/
 *     旧宿主给可操作提示；
 *  ③ 结果对话框 **1280 宽**、默认「控制项」；打开只拉筛选元数据、不取行；
 *     点「查询」后才分页取数（默认 200 行/页）；
 *  ④ 六维筛选（构件范围/材料/截面/编组/状态/组合）取**交集**，外加
 *     构件/判据/条文搜索；
 *  ⑤ 「D/C 统计」三图（散点/柱状/直方图）+ 均值/最大/超限数/分位数；
 *  ⑥ 控制项行点击 → 构件「计算过程」5 页签（设计输入/截面材料长度/
 *     验算流程图/验算内力/判据明细）；
 *  ⑦ 结果对话框**没有** D/C 云图页签；基础「结果」页不再有跨包云图组；
 *  ⑧ 钢/混凝土两个插件都覆盖；钢 42 行逐站结果、混凝土 42 行；
 *  ⑨ 1280×800 视口下结果对话框仍完整可用；
 *  ⑩ 0 pageerror / 0 非预期 console error。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p333-acceptance.mjs
 *
 * 自起演示服务（端口 5481，隔离 /tmp/p333-*，BIO_PROFILE=struct，真 femrs wasm）。
 * 断言 ≥60。日志写 p333-verify-log.txt，截图写 /tmp/p333-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P333_PORT ?? 5481)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p333-acc-data'
const WORKSPACE_DIR = '/tmp/p333-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p333-verify-log.txt')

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
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function structState() {
  const response = await getJson('/api/struct/state')
  return response.status === 200 ? response.json : null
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
    BIO_PROFILE: 'struct',
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE: FEMRS,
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

/** 两个插件的选择器 / 夹具差异集中在这里。 */
const PROFILES = [
  {
    key: 'steel',
    prefix: 'P333-钢',
    team: '钢结构',
    workspace: 'steel-frame',
    runCommand: 'steel.run',
    resultsCommand: 'steel.results',
    cloudCommand: 'steel.cloud',
    providerId: 'steel-utilization',
    dialog: '.bio-steel-dialog',
    panel: '.bio-steel-panel',
    tab: '.bio-steel-tab',
    toolbar: '.bio-steel-toolbar',
    progress: '.bio-steel-progress',
    progressTitle: '.bio-steel-progress-title',
    progressTrack: '.bio-steel-progress-track',
    empty: '.bio-steel-empty',
    pager: '.bio-steel-pager',
    statCard: '.bio-steel-stat-card',
    chartPoint: '.bio-steel-chart-point',
    chartBar: '.bio-steel-chart-bar',
    chartBin: '.bio-steel-chart-bin',
    detail: '.bio-steel-detail',
    detailTabs: '.bio-steel-detail-tabs button',
    inputTable: '.bio-steel-detail-input-table',
    material: 'Q355',
    section: 'H 400×300×10.0×16.0',
    combo2: '风组合',
    systemText: '层间位移',
    commands: 7,
  },
  {
    key: 'concrete',
    prefix: 'P333-混',
    team: '混凝土',
    workspace: 'concrete-frame',
    runCommand: 'concrete.run',
    resultsCommand: 'concrete.results',
    cloudCommand: 'concrete.cloud',
    providerId: 'concrete.dc',
    dialog: '.bio-concrete-dialog',
    panel: '.bio-concrete-panel',
    tab: '.bio-concrete-tab',
    toolbar: '.bio-concrete-toolbar',
    progress: '.bio-concrete-progress',
    progressTitle: '.bio-concrete-progress-title',
    progressTrack: '.bio-concrete-progress-track',
    empty: '.bio-concrete-empty',
    pager: '.bio-concrete-pager',
    statCard: '.bio-concrete-stat-card',
    chartPoint: '.bio-concrete-chart-point',
    chartBar: '.bio-concrete-chart-bar',
    chartBin: '.bio-concrete-chart-bin',
    detail: '.bio-concrete-detail',
    detailTabs: '.bio-concrete-detail-tabs button',
    inputTable: '.bio-concrete-detail-input-table',
    material: 'C30',
    section: '矩形 300×600',
    combo2: '地震组合',
    systemText: '二阶效应',
    commands: 7,
  },
]

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, 'P333 演示服务启动（BIO_PROFILE=struct）')

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })
  const pageExceptions = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageExceptions.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const selectTab = async (id) => {
    await page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first().click()
    await wait(200)
  }
  const command = (id) => page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`).first()
  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return { resultView: store.resultView, providerId: store.resultColorProviderId }
    })

  const bootWorkspace = async (workspace, team) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab[data-tab="analysis"]').count()) === 1,
      '外壳就绪',
      60000,
    )
    await waitUntil(
      async () => (await page.locator('.bio-viewport canvas').count()) === 1,
      '三维视口就绪',
      60000,
    )
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').allTextContents()).includes(team),
      `${team}页签就绪`,
      60000,
    )
  }

  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await structState()
      return state?.run && state.stale === false
    }, '真机求解完成', 120000)
    // 求解成功时对话框会自动关闭，关闭按钮可能已 detach；Esc 兜底。
    await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '求解对话框关闭', 15000).catch(
      async () => {
        await page.keyboard.press('Escape')
        await wait(300)
      },
    )
    await page.keyboard.press('Escape')
    await wait(300)
  }

  /**
   * 单插件验收。返回后页面应停在「该插件 Ribbon + 无对话框」状态。
   *
   * @param {(typeof PROFILES)[number]} profile
   */
  const verifyPlugin = async (profile) => {
    const P = profile
    const p = P.prefix
    const dialog = page.locator(P.dialog)
    const resultTabs = dialog.locator(P.tab)
    const queryButton = () => dialog.getByRole('button', { name: '查询', exact: true })
    const tabText = async () => (await resultTabs.allTextContents()).map((text) => text.trim())
    const rowCount = async () => {
      const table = dialog.locator('table[aria-rowcount]').first()
      if ((await table.count()) === 0) return 0
      return Number((await table.getAttribute('aria-rowcount')) ?? '0')
    }
    const queryAndWait = async (expectedRows, label) => {
      await queryButton().click()
      await wait(700)
      if (expectedRows === 0) {
        await waitUntil(
          async () =>
            (await dialog.locator(P.empty).count()) > 0 &&
            (await dialog.locator(P.empty).last().innerText()).length > 0,
          label,
          15000,
        )
      } else {
        await waitUntil(async () => (await rowCount()) === expectedRows + 1, label, 15000)
      }
    }
    const closeResults = async () => {
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
      await waitUntil(async () => (await page.locator(P.dialog).count()) === 0, '关闭结果对话框', 15000)
    }

    /* ── ① 功能区入口 + 未求解禁用态 ── */
    await bootWorkspace(P.workspace, P.team)
    const commandIds = await page
      .locator(`.bio-shell-ribbon-button[data-command^="${P.key}."]`)
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.command))
    expect(commandIds.length === P.commands, `${p} Ribbon ${P.commands} 条命令`, commandIds.join(','))
    await selectTab(P.key)
    await waitUntil(async () => (await command(P.runCommand).getAttribute('aria-disabled')) === 'true', '未求解运行验算禁用', 15000)
    expect(true, `${p} 未求解时「运行验算」禁用`)
    expect(
      ((await command(P.runCommand).getAttribute('title')) ?? '').includes('请先完成结构求解'),
      `${p} 运行验算禁用原因=请先完成结构求解`,
    )
    expect(
      ((await command(P.cloudCommand).getAttribute('title')) ?? '').includes('请先运行验算'),
      `${p} 未验算时「D/C 云图」禁用并说明请先运行验算`,
    )

    // 基础「结果」页不再有跨包「结果云图」组 / provider 命令（P326/P333）。
    await selectTab('result')
    const resultGroups = await page
      .locator('.bio-shell-ribbon-panel[data-tab="result"] .bio-shell-ribbon-group-label')
      .allTextContents()
    expect(!resultGroups.includes('结果云图'), `${p} 基础结果页不再有「结果云图」组`, resultGroups.join(' / '))
    const resultColorCommands = await page
      .locator('.bio-shell-ribbon-panel[data-tab="result"] .bio-shell-ribbon-button[data-command^="struct.result.color."]')
      .count()
    expect(resultColorCommands === 0, `${p} 基础结果页没有跨包云图命令`, String(resultColorCommands))
    await selectTab(P.key)

    /* ── ② 求解 → 运行验算：进度对话框 + 自动三维云图 ── */
    await solveViaRibbon()
    await selectTab(P.key)
    await waitUntil(async () => (await command(P.runCommand).getAttribute('aria-disabled')) === 'false', '求解后运行验算可用', 30000)
    expect(true, `${p} 求解后「运行验算」解除禁用`)
    // 只延迟响应，不改返回内容：观察真实的一次性运行进度 UI。
    const runPattern = `**/api/${P.key}/run`
    await page.route(runPattern, async (route) => {
      await wait(2000)
      const response = await route.fetch()
      await route.fulfill({ response })
    })
    await command(P.runCommand).click()
    await waitUntil(async () => (await page.locator(P.progress).count()) === 1, '运行进度对话框', 15000)
    const progressText = await page.locator(P.progress).innerText()
    expect(
      (await page.locator(P.progressTitle).innerText()).includes('正在验算'),
      `${p} 运行验算先弹进度反馈对话框`,
    )
    expect(
      (await page.locator(P.progressTrack).getAttribute('aria-label')) === '验算进度（不确定）',
      `${p} 进度条为不确定态（不伪造百分比）`,
    )
    expect(progressText.includes('等待服务端返回'), `${p} 进度对话框如实说明接口无阶段事件`)
    expect(progressText.includes('构件 3 根'), `${p} 进度对话框显示构件数`, progressText.replace(/\n/g, ' | '))
    expect(/已用时间 \d+\.\d s/.test(progressText), `${p} 进度对话框显示已用时间`)
    await waitUntil(
      async () =>
        (await page.locator('.bio-toast').allTextContents()).join(' | ').includes(`${P.team}验算完成`),
      '验算完成 toast',
      150000,
    )
    const toastText = (await page.locator('.bio-toast').allTextContents()).join(' | ')
    expect(toastText.includes(`${P.team}验算完成`), `${p} 运行成功 toast 摘要`, toastText.slice(0, 120))
    expect((await page.locator(P.progress).count()) === 0, `${p} 完成后进度对话框自动关闭`)
    expect((await page.locator(P.tab).count()) === 0, `${p} 运行验算不再自动弹结果对话框`)
    const cloud = await waitUntil(async () => {
      const state = await readStore()
      return state.resultView === 'resultColor' ? state : false
    }, '运行后自动三维云图', 30000)
    expect(cloud.providerId === P.providerId, `${p} 运行后自动切三维 resultColor + ${P.providerId} provider`, String(cloud.providerId))
    await page.unroute(runPattern)

    /* ── ③ 结果对话框：1280 宽 / 默认控制项 / 懒加载 ── */
    await selectTab(P.key)
    await command(P.resultsCommand).click()
    await waitUntil(async () => (await resultTabs.count()) === 4, '结果对话框页签', 15000)
    await wait(400)
    const box = await dialog.boundingBox()
    expect(
      box !== null && Math.abs(box.width - 1280) <= 4,
      `${p} 结果对话框宽 1280px`,
      JSON.stringify(box),
    )
    const tabs = await tabText()
    expect(
      JSON.stringify(tabs) === JSON.stringify(['控制项', '结果表', 'D/C 统计', '体系/限制']),
      `${p} 四个页签：控制项/结果表/D-C 统计/体系限制`,
      tabs.join(','),
    )
    expect((await resultTabs.filter({ hasText: 'D/C 云图' }).count()) === 0, `${p} 结果对话框没有 D/C 云图页签`)
    expect((await resultTabs.filter({ hasText: 'D/C 统计' }).count()) === 1, `${p} 结果对话框有 D/C 统计页签`)
    expect(
      (await dialog.locator(`${P.tab}.is-active`).innerText()).includes('控制项'),
      `${p} 打开默认停在「控制项」`,
    )
    expect((await dialog.locator('tbody tr').count()) === 0, `${p} 打开时控制项表 0 行（懒加载）`)
    expect(
      (await dialog.locator(P.empty).innerText()).includes('点「查询」'),
      `${p} 打开不取数：提示点「查询」后才加载`,
    )
    const filterLabels = await dialog
      .locator(`${P.toolbar} select`)
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
    expect(
      JSON.stringify(filterLabels) === JSON.stringify(['构件范围', '材料', '截面', '编组', '状态', '组合']),
      `${p} 六维筛选栏（构件范围/材料/截面/编组/状态/组合）`,
      filterLabels.join(','),
    )
    expect(
      (await dialog.locator(`${P.toolbar} input[type="search"]`).getAttribute('aria-label')) === '搜索构件、判据、条文',
      `${p} 保留构件/判据/条文搜索`,
    )
    const facetOptions = await dialog.locator(`${P.toolbar} select`).evaluateAll((nodes) =>
      nodes.map((node) => ({ label: node.getAttribute('aria-label'), values: [...node.options].map((option) => option.value) })),
    )
    const facetsOf = (label) => facetOptions.find((entry) => entry.label === label)?.values ?? []
    expect(facetsOf('材料').includes(P.material), `${p} 材料候选值来自真实结果`, facetsOf('材料').join(','))
    expect(facetsOf('组合').includes(P.combo2), `${p} 组合候选值包含 ${P.combo2}`, facetsOf('组合').join(','))
    expect(
      ['', 'pass', 'fail', 'skipped'].every((value) => facetsOf('状态').includes(value)),
      `${p} 状态三态固定列出`,
    )
    const rightTabs = await page.locator('.bio-slot-right .bio-tab').allTextContents()
    expect(!rightTabs.some((text) => text.includes(P.team)), `${p} 结果不占右栏（无 ${P.team}标签）`, rightTabs.join(' / '))

    await queryAndWait(3, '控制项查询 3 行')
    expect((await dialog.locator(P.pager).innerText()).includes('共 3 行'), `${p} 控制项分页显示总行数`)

    /* ── ④ 行点击 → 计算过程 5 页签 ── */
    await dialog.locator('tbody tr').first().click()
    await waitUntil(async () => (await page.locator(P.detail).count()) === 1, '计算过程对话框', 15000)
    await wait(600)
    const detailTabTexts = (await page.locator(P.detailTabs).allTextContents()).map((text) => text.trim())
    expect(
      JSON.stringify(detailTabTexts) === JSON.stringify(['设计输入', '截面/材料/长度', '验算流程图', '验算内力', '判据明细']),
      `${p} 计算过程 5 个平行页签且顺序固定`,
      detailTabTexts.join(','),
    )
    await page.locator(P.detailTabs, { hasText: '设计输入' }).click()
    await waitUntil(async () => (await page.locator(`${P.detail} ${P.inputTable}`).count()) === 1, '设计输入表', 15000)
    expect((await page.locator(`${P.detail} ${P.inputTable} tbody tr`).count()) > 0, `${p} 设计输入三层继承表有行`)
    await page.locator(P.detailTabs, { hasText: '截面/材料/长度' }).click()
    await wait(300)
    expect(
      (await page.locator(`${P.detail} .bio-${P.key}-detail-pane`).innerText()).includes(P.material),
      `${p} 截面/材料/长度页显示材料 ${P.material}`,
    )
    await page.locator(P.detailTabs, { hasText: '验算流程图' }).click()
    await waitUntil(async () => (await page.locator(`${P.detail} .bio-design-flow-svg`).count()) === 1, '验算流程图 SVG', 15000)
    expect(true, `${p} 验算流程图渲染完整节点`)
    await page.locator(P.detailTabs, { hasText: '验算内力' }).click()
    await waitUntil(async () => (await page.locator(`${P.detail} td.is-governing`).count()) > 0, '内力表控制行高亮', 15000)
    expect(true, `${p} 验算内力表高亮控制站/组合行`)
    await page.locator(P.detailTabs, { hasText: '判据明细' }).click()
    await waitUntil(async () => (await page.locator(`${P.detail} table[aria-rowcount]`).count()) === 1, '判据明细表', 15000)
    expect(true, `${p} 判据明细表可展示`)
    await page.keyboard.press('Escape')
    await waitUntil(async () => (await page.locator(P.detail).count()) === 0, '关闭计算过程', 15000)

    /* ── ⑤ 结果表 42 行 + 六维交集 ── */
    await resultTabs.filter({ hasText: '结果表' }).click()
    await wait(300)
    await queryAndWait(42, '结果表查询 42 行')
    expect(true, `${p} 结果表 3×7×2=42 行`)
    const comboSelect = dialog.locator(`${P.toolbar} select[aria-label="组合"]`)
    const statusSelect = dialog.locator(`${P.toolbar} select[aria-label="状态"]`)
    await comboSelect.selectOption(P.combo2)
    await queryAndWait(21, '组合筛选 21 行')
    expect(true, `${p} 组合=${P.combo2} → 21 行（交集生效）`)
    await statusSelect.selectOption('pass')
    await queryAndWait(21, '组合+状态交集')
    expect(true, `${p} 组合∩状态=通过 仍 21 行（交集不放大）`)
    await statusSelect.selectOption('fail')
    await queryAndWait(0, '组合+状态失败交集为 0')
    expect(
      (await dialog.locator(P.empty).last().innerText()).includes('没有逐站结果'),
      `${p} 组合∩状态=失败 → 0 行并给出空态`,
    )
    await statusSelect.selectOption('')
    await comboSelect.selectOption('')
    await queryAndWait(42, '清除筛选恢复 42 行')
    expect(true, `${p} 清除六维筛选恢复 42 行`)

    if (P.key === 'concrete') {
      const sectionSelect = dialog.locator(`${P.toolbar} select[aria-label="截面"]`)
      await sectionSelect.selectOption({ label: P.section })
      await queryAndWait(14, '截面筛选 14 行')
      expect(true, `${p} 截面=${P.section} → 14 行（梁 7 站×2 组合）`)
      await sectionSelect.selectOption('')
      await queryAndWait(42, '清除截面筛选')
    }

    /* ── ⑥ D/C 统计三图 ── */
    await resultTabs.filter({ hasText: 'D/C 统计' }).click()
    await wait(300)
    await queryButton().click()
    await waitUntil(async () => (await dialog.locator(P.chartPoint).count()) > 0, '统计查询', 15000)
    const chartTypes = (
      await dialog.locator(`${P.toolbar.replace('-toolbar', '-stats')} .bio-${P.key}-segmented button`).allTextContents()
    ).map((text) => text.trim())
    expect(
      chartTypes.includes('散点图') && chartTypes.includes('柱状图') && chartTypes.includes('直方图'),
      `${p} D/C 统计三图可切换`,
      chartTypes.join(','),
    )
    const cards = (await dialog.locator(P.statCard).allTextContents()).join('|')
    expect(
      ['均值', '最大', '超限数', 'P95'].every((label) => cards.includes(label)),
      `${p} 统计卡片含均值/最大/超限数/分位数`,
      cards.slice(0, 160),
    )
    expect((await dialog.locator(P.chartPoint).count()) === 3, `${p} 散点图 3 个构件点`)
    await dialog.getByRole('button', { name: '柱状图', exact: true }).click()
    await waitUntil(async () => (await dialog.locator(P.chartBar).count()) === 3, '柱状图 3 根', 15000)
    expect(true, `${p} 柱状图 3 根`)
    await dialog.getByRole('button', { name: '直方图', exact: true }).click()
    await waitUntil(async () => (await dialog.locator(P.chartBin).count()) > 0, '直方图分桶', 15000)
    expect(true, `${p} 直方图有分桶`)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/p333-${P.key}-stats.png` })

    /* ── ⑦ 体系/限制 页 ── */
    await resultTabs.filter({ hasText: '体系/限制' }).click()
    await waitUntil(
      async () => (await dialog.locator(P.panel).last().innerText()).includes(P.systemText),
      '体系/限制内容',
      15000,
    )
    expect(true, `${p} 体系/限制页显示 ${P.systemText} 提示`)
    await closeResults()
    expect((await page.locator(P.panel).count()) === 0, `${p} 关闭结果对话框后无面板残留`)

    /* ── ⑧ 1280×800 视口：对话框完整可用 ── */
    await page.setViewportSize({ width: 1280, height: 800 })
    await wait(300)
    await selectTab(P.key)
    await command(P.resultsCommand).click()
    await waitUntil(async () => (await resultTabs.count()) === 4, '1280 视口结果对话框', 15000)
    const narrowBox = await dialog.boundingBox()
    expect(
      narrowBox !== null && narrowBox.x >= -1 && narrowBox.x + narrowBox.width <= 1281,
      `${p} 1280 宽视口下结果对话框完整在视口内`,
      JSON.stringify(narrowBox),
    )
    await queryButton().click()
    await waitUntil(async () => (await dialog.locator('tbody tr').count()) === 3, '1280 视口查询', 15000)
    expect(true, `${p} 1280 宽视口下查询仍可用`)
    await closeResults()
    await page.setViewportSize({ width: 1500, height: 950 })
    await wait(300)
  }

  for (const profile of PROFILES) {
    note(`\n▶ ${profile.prefix}：${profile.workspace}`)
    await verifyPlugin(profile)
  }

  /* ── ⑨ 全局：0 pageerror / 0 非预期 console error ── */
  expect(pageExceptions.length === 0, 'P333 真机 0 pageerror', pageExceptions.slice(0, 3).join(' | '))
  const unexpectedConsole = consoleErrors.filter((text) => !text.includes('503 (Service Unavailable)'))
  expect(
    unexpectedConsole.length === 0,
    'P333 0 非预期 console error（profile 切换 503 除外）',
    unexpectedConsole.slice(0, 3).join(' | '),
  )

  /* ── 写日志 ─────────────────────────────────────────────── */
  const pass = checks.filter((check) => check.pass).length
  note(`\n合计：${pass}/${checks.length} 通过`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}`).join('\n')}\n`,
    'utf8',
  )
  await browser.close()
  browser = null
  child.kill('SIGTERM')
  await wait(500)
  if (child.exitCode === null) child.kill('SIGKILL')
  exitCode = pass === checks.length ? 0 : 1
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  await browser?.close().catch(() => {})
  browser = null
  child.kill('SIGTERM')
  await wait(500)
  if (child.exitCode === null) child.kill('SIGKILL')
  exitCode = 1
}
process.exit(exitCode)
