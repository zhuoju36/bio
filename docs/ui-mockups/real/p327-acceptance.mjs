/**
 * P327 真机验收：独立插件 `bio-plugin-concrete-design`。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p327-acceptance.mjs
 *
 * 自起演示服务（端口 5437，隔离 /tmp/p327-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① M0：组合 Ribbon「构件设计」下的 7 条混凝土命令（P334 移除范围与限制）、客户端模块可加载；
 *  ② M1：首选项/设计组/构件覆盖项 UI 与 API 保存、重开、继承表、恢复；
 *  ③ M2/M3：打开 `concrete-frame` 夹具 → 求解 → 运行验算；站/组合/判据/
 *     GB 50010 公式（6.2.10、6.2.17、6.2.21、6.2.3/6.2.4、6.3.4、6.3.12）与 D/C；
 *  ④ M4：结果对话框控制项/结果表/D-C 统计/导出报告
 *     （P333 起打开不取数、点「查询」才加载，无 D/C 云图页签）；
 *  ⑤ M5：AI 工具（11 条，无运行验算）、只读/写盘确认、手册已登记；
 *     解耦（基础包无 concrete-design import；禁用插件后基础结构照常、/api/concrete 503）。
 *
 * 断言 ≥50。日志写 p327-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P327_PORT ?? 5437)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS = process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p327-concrete-data'
const LOG_PATH = resolve(HERE, 'p327-verify-log.txt')
const BASE = `http://127.0.0.1:${PORT}/`

const log = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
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
      // 页面/服务可能正在切换。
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
const postJson = (path, body) =>
  requestJson(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
const getJson = (path) => requestJson(path, { headers: { accept: 'application/json' } })

async function callTool(name, args) {
  const response = await postJson('/api/tools/call', { name, arguments: args, confirmed: true })
  return response.json
}

async function concreteState() {
  const response = await getJson('/api/concrete/state')
  return response.status === 200 ? response.json : null
}
async function structState() {
  const response = await getJson('/api/struct/state')
  return response.status === 200 ? response.json : null
}

/** 递归扫基础结构包源码，找 concrete-design import（解耦硬约束）。 */
function scanBasePackagesForConcrete() {
  const roots = [
    'packages/bio-struct-model/src',
    'packages/bio-struct-analysis/src',
    'packages/bio-plugin-struct-workbench/src',
    'packages/bio-plugin-struct-tools/src',
    'packages/bio-plugin-struct/src',
    'packages/bio-struct-solver-femrs/src',
  ]
  const hits = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!/\.(ts|js|mjs)$/.test(entry.name)) continue
      const text = readFileSync(path, 'utf8')
      if (/bio-plugin-concrete-design|from ['"]\.?\/?concrete-design/.test(text)) {
        hits.push(path)
      }
    }
  }
  for (const root of roots) {
    const dir = join(REPO, root)
    try {
      if (statSync(dir).isDirectory()) walk(dir)
    } catch {
      // 包被删/未检出不是解耦失败；路径清单本身由任务书固定。
    }
  }
  return hits
}

/* ────────────────────────────── 服务 ────────────────────────────── */

let server = null
async function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  server = spawn('node', ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'struct',
      BIO_DATA_DIR: DATA_DIR,
      FEMRS_MODULE: FEMRS,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = []
  server.stdout.on('data', (chunk) => output.push(String(chunk)))
  server.stderr.on('data', (chunk) => output.push(String(chunk)))
  server.on('exit', (code, signal) => output.push(`\n[server exit] code=${code} signal=${signal}\n`))
  try {
    await waitUntil(async () => (await getJson('/api/profile')).status === 200, '服务启动', 60000)
  } catch (error) {
    note(output.join(''))
    writeFileSync('/tmp/p327-acceptance-server.log', output.join(''))
    throw error
  }
}
async function stopServer() {
  if (server === null) return
  server.kill('SIGTERM')
  await wait(500)
  if (server.exitCode === null) server.kill('SIGKILL')
  server = null
}

/* ────────────────────────────── 主流程 ────────────────────────────── */

const browser = await chromium.launch({ headless: true, executablePath: CHROME })
const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))
page.on('console', (message) => {
  if (message.type() === 'error') pageErrors.push(`console: ${message.text()}`)
})

try {
  await startServer()

  /* ── M0：组合 Ribbon「构件设计」 + 客户端模块 ─────────────── */
  // 「构件设计」是文档级页签：先打开夹具，组合页签才会出现。
  await page.goto(`${BASE}?workspace=concrete-frame`, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '外壳就绪')
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').allTextContents()).includes('构件设计'),
    '构件设计页签加载',
    30000,
  )
  const tabs = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  expect(tabs.includes('构件设计'), 'M0 Ribbon「构件设计」存在', tabs.join(' / '))
  const designTabIndex = tabs.indexOf('构件设计')
  expect(
    designTabIndex === tabs.length - 1,
    'M0 页签顺序：构件设计为最后一个专业页签',
    tabs.join(' / '),
  )

  await page.locator('.bio-shell-ribbon-tab', { hasText: '构件设计' }).click()
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p327-ribbon.png') })
  const commandIds = await page
    .locator('.bio-shell-ribbon-button[data-command^="concrete."]')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.command))
  expect(commandIds.length === 7, 'M0 构件设计页签 7 条命令（P334 移除「范围与限制」；新增选择组合验算；导出并入结果对话框）', commandIds.join(','))
  for (const id of [
    'concrete.preferences',
    'concrete.groups',
    'concrete.overrides',
    'concrete.run',
    'concrete.run-combinations',
    'concrete.results',
    'concrete.cloud',
  ]) {
    expect(commandIds.includes(id), `M0 命令存在：${id}`)
  }
  expect(!commandIds.some((id) => /run_concrete_design/.test(id)), 'M5 命令表没有 struct.run_concrete_design')
  expect(!commandIds.includes('concrete.limits'), 'P333「范围与限制」命令已移除')
  const rightTabsBefore = await page.locator('.bio-slot-right .bio-tab').allTextContents()
  expect(
    !rightTabsBefore.some((text) => text.includes('混凝土')),
    'P308 右栏没有混凝土设计标签',
    rightTabsBefore.join(' / '),
  )
  const clientRaw = await fetch(`${BASE}plugins/bio-plugin-concrete-design/index.js`)
  expect(clientRaw.status === 200, 'M0 客户端 bundle 独立下发（/plugins/.../index.js）', String(clientRaw.status))
  const logicRaw = await fetch(`${BASE}plugins/bio-plugin-concrete-design/logic.js`)
  expect(logicRaw.status === 200, 'M0 客户端纯函数模块可加载', String(logicRaw.status))

  /* ── M2：打开混凝土夹具 ───────────────────────────────────── */
  // P339 起工作区下拉只在文件面板展开时挂载；验收直接用 URL 参数切夹具，
  // 与下拉最终触发的 selectWorkspace 是同一条宿主路径。
  await page.goto(`${BASE}?workspace=concrete-frame`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab').allTextContents()).includes('构件设计'),
    '切到混凝土夹具后构件设计页签恢复',
    60000,
  )
  // URL 切换会整页重载（与下拉的 selectWorkspace 不同），重新选中构件设计页签。
  await page.locator('.bio-shell-ribbon-tab', { hasText: '构件设计' }).click()
  await wait(300)
  await waitUntil(async () => {
    const state = await concreteState()
    return state?.documentName === '混凝土门式刚架' && state.members.length === 3
  }, '切换到混凝土门式刚架')
  expect(true, 'M2 打开 concrete-frame 夹具（3 根矩形构件）')

  /* ── M1：首选项 UI / API ─────────────────────────────────── */
  const initial = await concreteState()
  expect(initial !== null, 'M1 GET /api/concrete/state 200')
  expect(initial.members.length === 3, 'M1 state 返回 3 根框架构件', String(initial.members.length))
  expect(initial.preferences.codeVersion === 'GB 50010-2010（2015年版）', 'M1 规范版本固定 GB 50010-2010（2015年版）')
  expect(initial.preferences.seismicGrade === '非抗震', 'M1 默认抗震等级 = 非抗震（不误套构造限值）')
  expect(initial.preferences.concreteGrade === 'C30', 'M1 默认混凝土 C30')
  expect(initial.preferences.defaultStirrupRatio === 0.3, 'M1 默认箍筋配筋率 0.30%')

  await page.locator('.bio-shell-ribbon-button[data-command="concrete.preferences"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '首选项对话框')
  expect((await page.locator('.bio-concrete-dialog .bio-form-row').count()) >= 14, 'M1 首选项表单字段 ≥14')
  await page.screenshot({ path: resolve(HERE, 'p327-preferences.png') })
  const coverField = page.locator('.bio-concrete-dialog input[aria-label="保护层"]')
  await coverField.fill('30')
  await page.getByRole('button', { name: '保存' }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 0, '保存首选项')
  const afterSave = await concreteState()
  expect(afterSave.preferences.coverMm === 30, 'M1 首选项保存后 API 读回覆盖层 30', String(afterSave.preferences.coverMm))
  const sidecarFile = join(DATA_DIR, 'concrete-design', `${initial.documentGuid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
  expect(readFileSync(sidecarFile, 'utf8').includes('"coverMm": 30'), 'M1 sidecar 文件落盘且人可读')
  const badPref = await postJson('/api/concrete/preferences', { dcLimit: 2 })
  expect(badPref.status === 400, 'M1 非法首选项 400（dcLimit 不得比规范更松）', badPref.text.slice(0, 120))
  await postJson('/api/concrete/preferences', { coverMm: 25, seismicGrade: '二级' })

  /* ── M1：设计组 UI + 覆盖项继承表 ───────────────────────── */
  await page.locator('.bio-shell-ribbon-button[data-command="concrete.groups"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '设计组对话框')
  const groupDialog = page.locator('.bio-concrete-dialog')
  await groupDialog.locator('input[placeholder="group-1"]').fill('g-ui')
  await groupDialog.locator('input[placeholder="例如：首层框架柱"]').fill('首层柱')
  // P340：设计组构件改为按需查询（打开时不渲染全量构件），先查询再勾选。
  await groupDialog.getByRole('button', { name: '查询', exact: true }).click()
  await waitUntil(async () => (await groupDialog.locator('.bio-concrete-section tbody input[type=checkbox]').count()) > 0, '设计组构件查询')
  await groupDialog.locator('.bio-concrete-section tbody input[type=checkbox]').first().check()
  await groupDialog.getByRole('button', { name: '保存设计组' }).click()
  await waitUntil(async () => ((await concreteState()).groups ?? []).some((group) => group.id === 'g-ui'), '设计组保存')
  // 保存后保持对话框打开，便于继续编辑；显式关闭再继续后续覆盖项流程。
  await groupDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 0, '设计组对话框关闭')
  const groupState = await concreteState()
  expect(groupState.groups.length === 1, 'M1 设计组保存')
  expect(groupState.groups[0].memberIds.length === 1, 'M1 设计组包含 1 根构件', String(groupState.groups[0].memberIds.length))
  // 组级覆盖项：UI 只编辑组名/构件集合；组覆盖项经同一 sidecar API 写入
  //（AI `concrete.save_design_group` 与 UI 共用服务面），再验证三层继承。
  await postJson('/api/concrete/groups', {
    id: 'g-ui',
    name: '首层柱',
    memberIds: [1],
    overrides: { '1': { coverMm: 30 } },
  })

  await page.locator('.bio-shell-ribbon-button[data-command="concrete.overrides"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '覆盖项选择对话框')
  const picker = page.locator('.bio-concrete-dialog')
  await picker.locator('select').selectOption('1')
  await picker.getByRole('button', { name: '编辑覆盖…' }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '构件覆盖项对话框')
  const overrideDialog = page.locator('.bio-concrete-dialog')
  const headers = await overrideDialog.locator('thead th').allTextContents()
  expect(
    headers.includes('默认') &&
      headers.includes('设计组') &&
      headers.includes('构件覆盖') &&
      headers.includes('生效') &&
      headers.includes('来源'),
    'M1 覆盖项表含 默认/组/覆盖/生效/来源 五列',
    headers.join('|'),
  )
  expect((await overrideDialog.locator('tbody tr').count()) >= 9, 'M1 覆盖字段行 ≥9')
  const asRow = overrideDialog.locator('tr', { hasText: 'as（mm）' })
  await asRow.locator('input').fill('45')
  await overrideDialog.getByRole('button', { name: '保存', exact: true }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 0, '保存覆盖项')
  const memberResolved = await getJson('/api/concrete/member?memberId=1')
  expect(memberResolved.status === 200, 'M1 构件继承解析 200')
  expect(memberResolved.json.member.asMm === 45, 'M1 构件覆盖 as 生效')
  expect(memberResolved.json.member.sources.as === 'override', 'M1 覆盖来源 = override')
  expect(memberResolved.json.member.sources.coverMm === 'group', 'M1 未覆盖字段仍继承设计组')
  const cleared = await postJson('/api/concrete/overrides/clear', { memberId: 1, field: 'as' })
  expect(cleared.status === 200, 'M1 恢复继承（只清 as）')
  expect((await getJson('/api/concrete/member?memberId=1')).json.member.asMm === 40, 'M1 恢复后 as 回到首选项 40')
  await postJson('/api/concrete/groups/delete', { id: 'g-ui' })
  await postJson('/api/concrete/preferences', { coverMm: 25 })

  /* ── M2：求解 ─────────────────────────────────────────────── */
  if ((await page.locator('.bio-dialog-backdrop').count()) > 0) {
    await page.keyboard.press('Escape')
    await wait(200)
  }
  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).click()
  await wait(200)
  await page.locator('.bio-shell-ribbon-button[data-command="struct.analysis.solve"]').click()
  await waitUntil(async () => {
    const state = await structState()
    return state?.run !== null && state?.run !== undefined && state.stale === false
  }, 'UI 求解完成', 90000)
  expect(true, 'M2 真机 femrs 求解完成')
  // 本夹具有一条 seismic 样式 warning（等效地震力没有反应谱），求解对话框
  // 按设计**不会**自动关；显式点「关闭」再继续。
  const solveClose = page.locator('.bio-dialog-layer button[data-solve-action="close"]')
  if ((await solveClose.count()) > 0) {
    await solveClose.click()
    await waitUntil(async () => (await page.locator('.bio-dialog-layer').count()) === 0, '关闭求解对话框')
  }

  /* ── M2/M3：运行验算 ─────────────────────────────────────── */
  if ((await page.locator('.bio-dialog-backdrop').count()) > 0) {
    await page.keyboard.press('Escape')
    await wait(200)
  }
  await page.locator('.bio-shell-ribbon-tab', { hasText: '构件设计' }).click()
  const concreteRunButton = page.locator('.bio-shell-ribbon-button[data-command="concrete.run"]')
  await waitUntil(async () => (await concreteRunButton.getAttribute('aria-disabled')) === 'false', '求解后运行验算可用', 30000)
  await concreteRunButton.click()
  // P331：运行验算直接开始，不再自动弹结果对话框。
  await waitUntil(async () => (await concreteState())?.result !== null, '混凝土验算完成', 120000)
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P331 运行验算不再自动弹结果对话框')
  const concreteToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(concreteToast.includes('混凝土验算完成'), 'P331 运行成功 toast 摘要', concreteToast.slice(0, 100))
  await page.locator('.bio-shell-ribbon-button[data-command="concrete.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '结果对话框出现')
  const resultsDialog = page.locator('.bio-concrete-dialog')
  // P333：打开不取数，默认控制项；点「查询」后才加载。
  const queryResults = async () => {
    await resultsDialog.getByRole('button', { name: '查询', exact: true }).click()
    await wait(500)
  }
  await queryResults()
  await waitUntil(async () => (await resultsDialog.innerText()).includes('横梁'), '结果对话框显示 3 根构件')
  expect((await resultsDialog.innerText()).includes('横梁'), 'M4 结果对话框显示 3 根构件')
  expect((await page.locator('.bio-slot-right .bio-tab', { hasText: '混凝土' }).count()) === 0, 'P308 右栏无混凝土标签（结果不占右栏）')

  const runState = await concreteState()
  expect(runState.result !== null, 'M2 验算结果已缓存')
  expect(runState.result.summary.memberCount === 3, 'M2 3 根构件全部进入设计站')
  expect(runState.result.summary.stationCount === 21, 'M2 每根 7 站 × 3 = 21', String(runState.result.summary.stationCount))
  expect(runState.result.combinations.length === 2, 'M2 组合包络 2 条组合')
  expect(runState.result.summary.failCount === 0, 'M2 二级抗震下 378 条判据全部通过', String(runState.result.summary.failCount))
  expect(runState.result.summary.checkCount === 378, 'M2 判据条数 378（3×7×2×9）', String(runState.result.summary.checkCount))
  expect(Math.abs(runState.result.summary.maxDc - 0.359217) < 0.001, 'M2 最大 D/C≈0.3592（真实求解）', String(runState.result.summary.maxDc))
  const column1 = runState.result.members.find((member) => member.memberId === 1)
  const beam = runState.result.members.find((member) => member.memberId === 3)
  expect(column1?.role === 'column' && beam?.role === 'beam', 'M2 构件角色：柱/梁识别正确')
  expect(Math.abs(column1.rhoMin - 0.85) < 1e-9, 'M2 二级抗震 HRB400 柱 ρmin=0.85%', String(column1.rhoMin))
  expect(Math.abs(beam.rhoMin - 0.3) < 1e-9, 'M2 二级抗震梁支座 ρmin=0.3%', String(beam.rhoMin))
  expect(beam.rhoMax === 2.5, 'M2 抗震梁 ρmax=2.5%', String(beam.rhoMax))
  expect(column1.rhoMax === 5, 'M2 抗震柱 ρmax=5%', String(column1.rhoMax))
  expect(column1.governing?.checkId === 'gb50010-2010.6.2.21', 'M3 双向偏压柱由 GB 50010-2010 6.2.21 控制', String(column1.governing?.checkId))
  expect(beam.governing?.checkId === 'gb50010-2010.6.2.10', 'M3 梁由 GB 50010-2010 6.2.10 控制', String(beam.governing?.checkId))
  expect(column1.governing?.provision.includes('GB 50010-2010 6.2.21'), 'M3 控制项带条文号', column1.governing?.provision)
  expect(column1.longitudinalBars === null, 'M3 双向柱按承载力复核，不反算推荐纵筋')
  expect(beam.longitudinalBars !== null && beam.stirrups !== null, 'M3 梁输出推荐纵筋/箍筋')
  const allCheckIds = new Set()
  for (const member of runState.result.members) {
    for (const station of member.stations) {
      for (const combination of station.combinations) {
        for (const check of combination.checks) allCheckIds.add(check.id)
      }
    }
  }
  for (const id of [
    'gb50010-2010.6.2.10',
    'gb50010-2010.6.2.21',
    'gb50010-2010.6.3.4-shear',
    'gb50010-2010.6.3.12-shear',
    'gb50011-2010.6.3.3-xi',
    'gb50011-2010.6.3.6-axial',
    'gb50011-2010.6.3.9-volume',
  ]) {
    expect(allCheckIds.has(id), `M3 判据存在：${id}`)
  }
  const seismicCombo = column1.stations[0].combinations.find((combination) => combination.seismic)
  expect(seismicCombo !== undefined, 'M3 识别地震组合')
  expect(seismicCombo.gammaRE === 0.75, 'M3 柱偏压 γRE=0.75（轴压比<0.15）', String(seismicCombo.gammaRE))
  expect(runState.result.notes.some((note) => note.includes('GB 55008-2021')), 'M3 报告限制含 GB 55008 强制底线')
  expect(runState.result.notes.some((note) => note.includes('D/C 口径')), 'M3 报告限制说明 D/C 口径')
  expect(runState.result.notes.some((note) => note.includes('二阶效应')), 'M3 报告限制说明体系侧移二阶效应（P-Δ）')
  expect(runState.result.systemChecks.some((check) => check.id === 'concrete.system.second-order' && check.status === 'skipped'), 'M3 体系侧移二阶效应（P-Δ）明确 skipped')

  /* ── M4：面板控制项 / 结果表 / 云图 / 导出 ─────────────── */
  // P333 起 `concrete.results` 打开**默认停在「控制项」**（运行验算不自动弹任何结果）。
  // 这里点一次「控制项」是幂等的：确保从别处回来时也停在控制项再取数。
  await page.locator('.bio-concrete-dialog .bio-concrete-tab', { hasText: '控制项' }).click()
  await queryResults()
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p327-results.png') })
  const governingRows = await page.locator('.bio-concrete-dialog .bio-concrete-panel tbody tr').count()
  expect(governingRows === 3, 'M4 控制项表 3 行', String(governingRows))
  const governingText = await page.locator('.bio-concrete-dialog .bio-concrete-panel').innerText()
  expect(governingText.includes('6.2.17'), 'M4 控制项显示 6.2.17')
  expect(governingText.includes('6.2.10'), 'M4 控制项显示 6.2.10')
  expect(governingText.includes('推荐纵筋'), 'M4 控制项显示推荐纵筋')

  const panelTabs = page.locator('.bio-concrete-dialog .bio-concrete-tab')
  await panelTabs.filter({ hasText: '结果表' }).click()
  await queryResults()
  await wait(400)
  // 共享 Table 是虚拟滚动：DOM 只保留可见行，总行数看 aria-rowcount（数据行+表头）。
  const resultTable = page.locator('.bio-concrete-dialog table[aria-rowcount]').first()
  const rowCount = async () => Number((await resultTable.getAttribute('aria-rowcount')) ?? '0')
  await waitUntil(async () => (await rowCount()) === 43, 'M4 结果表 42 行', 15000)
  expect(true, 'M4 结果表 3×7×2=42 行')
  // P333：筛选改成六维交集，且选完要再点「查询」才生效。
  const statusFilter = page.locator('.bio-concrete-dialog select[aria-label="状态"]')
  await statusFilter.selectOption('fail')
  await queryResults()
  expect((await page.locator('.bio-concrete-dialog .bio-concrete-panel tbody tr').count()) === 0, 'M4 状态筛选 fail = 0 行（全部通过）')
  await statusFilter.selectOption('')
  await queryResults()
  await waitUntil(async () => (await rowCount()) === 43, 'M4 清除状态筛选恢复 42 行', 15000)
  expect((await page.locator('.bio-concrete-dialog .bio-concrete-tab', { hasText: 'D/C 云图' }).count()) === 0, 'P333 结果对话框没有 D/C 云图页签')
  expect((await page.locator('.bio-concrete-dialog .bio-concrete-tab', { hasText: 'D/C 统计' }).count()) === 1, 'P333 结果对话框有 D/C 统计页签')
  await page.screenshot({ path: resolve(HERE, 'p327-results.png') })
  await page.locator('.bio-concrete-dialog').getByRole('button', { name: '关闭', exact: true }).last().click()
  await wait(200)

  // P331：「D/C 云图」按钮直接切三维视口，不再弹对话框。
  const concreteCloudButton = page.locator('.bio-shell-ribbon-button[data-command="concrete.cloud"]')
  await waitUntil(async () => (await concreteCloudButton.getAttribute('aria-disabled')) === 'false', '验算后 D/C 云图可用')
  await concreteCloudButton.click()
  await waitUntil(
    async () =>
      (await page.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct/store.js')
        return store.resultView
      })) === 'resultColor',
    '混凝土 D/C 云图切到三维结果视图',
  )
  const concreteCloudStore = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { resultView: store.resultView, providerId: store.resultColorProviderId }
  })
  expect(concreteCloudStore.resultView === 'resultColor', 'P331 「混凝土 D/C 云图」切到三维 resultColor 视图', concreteCloudStore.resultView)
  expect(concreteCloudStore.providerId === 'concrete.dc', 'P331 三维云图选中 concrete.dc provider', String(concreteCloudStore.providerId))
  expect((await page.locator('.bio-concrete-dialog').count()) === 0, 'P331 三维云图不再弹结果对话框')

  // 导出报告已并入结果对话框，作为与控制项/结果表并列的页签。
  await page.locator('.bio-shell-ribbon-button[data-command="concrete.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog').count()) === 1, '结果对话框')
  await page.locator('.bio-concrete-dialog .bio-concrete-tab', { hasText: '导出报告' }).click()
  expect((await page.locator('.bio-concrete-dialog').innerText()).includes('Markdown'), 'M4 导出报告页签支持 Markdown')
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
  await page.locator('.bio-concrete-dialog').getByRole('button', { name: '导出 CSV' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename().endsWith('.csv'), 'M4 导出 CSV 文件下载', download.suggestedFilename())
  await page.locator('.bio-concrete-dialog').getByRole('button', { name: '关闭', exact: true }).last().click()

  // P334：Ribbon 不再有「范围与限制」按钮；体系/限制仍在结果对话框页签里。
  await page.locator('.bio-shell-ribbon-button[data-command="concrete.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog .bio-concrete-tab').count()) >= 4, '结果对话框页签')
  await page.locator('.bio-concrete-dialog .bio-concrete-tab', { hasText: '体系/限制' }).click()
  await waitUntil(async () => (await page.locator('.bio-concrete-dialog .bio-concrete-panel').count()) >= 1, '体系/限制内容')
  await wait(400)
  // 结果视图根节点与「体系/限制」内容都带 .bio-concrete-panel，取最后一个避免
  // strict-mode 多元素歧义。
  const systemText = await page.locator('.bio-concrete-dialog .bio-concrete-panel').last().innerText()
  expect(systemText.includes('二阶效应'), 'M4 体系/限制页显示体系侧移二阶效应（P-Δ）提示')
  expect(systemText.includes('裂缝宽度') && systemText.includes('节点/连接'), 'M4 体系/限制页列出裂缝/节点等未验算项')
  expect(systemText.includes('依据与限制'), 'M4 体系/限制页列出依据与限制')
  await page.locator('.bio-concrete-dialog').getByRole('button', { name: '关闭', exact: true }).last().click()
  await wait(200)

  /* ── M4/M5：API 报告 / AI 工具 ───────────────────────────── */
  const csv = await getJson('/api/concrete/report?format=csv')
  expect(csv.status === 200, 'M4 报告 CSV API 200')
  expect(csv.json.content.includes('构件编号') && csv.json.content.includes('D/C'), 'M4 CSV 含构件编号/D-C 列')
  expect(csv.json.content.includes('As(mm²)') && csv.json.content.includes('Asv/s'), 'M4 CSV 含 As/Asv-s 列')
  expect(csv.json.content.includes('6.2.17'), 'M4 CSV 含控制判据条文')
  const md = await getJson('/api/concrete/report?format=markdown')
  expect(md.json.content.includes('GB 55008-2021') && md.json.content.includes('依据与限制'), 'M4 Markdown 含依据与限制')
  const html = await getJson('/api/concrete/report?format=html')
  expect(html.json.content.toLowerCase().includes('<!doctype html>'), 'M4 HTML 报告可打印')

  const tools = await (await getJson('/api/tools')).json
  const concreteTools = tools.tools.filter((tool) => tool.name.startsWith('concrete.'))
  expect(concreteTools.length === 11, 'M5 AI 工具表 11 条 concrete.*', String(concreteTools.length))
  expect(!tools.tools.some((tool) => /run_concrete_design/.test(tool.name)), 'M5 AI 工具表没有 run_concrete_design')
  expect(!tools.tools.some((tool) => tool.name === 'concrete.run'), 'M5 AI 工具表没有运行验算')
  for (const name of [
    'concrete.get_state',
    'concrete.query_results',
    'concrete.get_report',
    'concrete.update_preferences',
    'concrete.list_design_groups',
    'concrete.save_design_group',
    'concrete.delete_design_group',
    'concrete.get_member_design',
    'concrete.set_member_override',
    'concrete.clear_member_override',
    'concrete.list_supported',
  ]) {
    expect(concreteTools.some((tool) => tool.name === name), `M5 工具存在：${name}`)
  }
  const getStateTool = await callTool('concrete.get_state', {})
  expect(getStateTool.ok === true && getStateTool.result?.documentGuid !== undefined, 'M5 AI concrete.get_state 可读状态')
  const queryTool = await callTool('concrete.query_results', { limit: 5 })
  expect(queryTool.ok === true && queryTool.result?.available === true, 'M5 AI concrete.query_results 读到已运行结果')
  expect(queryTool.result.summary.memberCount === 3, 'M5 AI 结果摘要 3 根构件')
  const reportTool = await callTool('concrete.get_report', { format: 'markdown' })
  expect(reportTool.ok === true && reportTool.result?.content?.includes('GB 50010-2010'), 'M5 AI concrete.get_report 返回 Markdown')
  const blocked = await postJson('/api/tools/call', { name: 'concrete.update_preferences', arguments: { coverMm: 30 } })
  expect(blocked.status === 403, 'M5 写盘工具未确认 → 403（确认闸门）', blocked.text.slice(0, 100))
  const confirmed = await postJson('/api/tools/call', {
    name: 'concrete.update_preferences',
    arguments: { coverMm: 30 },
    confirmed: true,
  })
  expect(confirmed.json.ok === true, 'M5 写盘工具确认后可改首选项')
  await postJson('/api/concrete/preferences', { coverMm: 25 })

  /* ── 解耦：基础包 grep + 禁用插件回归 ───────────────────── */
  const decoupleHits = scanBasePackagesForConcrete()
  expect(decoupleHits.length === 0, 'M0/M5 基础结构包无 concrete-design import', decoupleHits.join(','))
  const schema = await (await getJson('/api/struct/state')).json
  expect(schema.document.specializations !== undefined, 'M5 基础文档 schema 仍在（无 concrete 必填字段）')
  expect(!JSON.stringify(schema.document).includes('concreteDesign'), 'M5 基础文档未被写入 concreteDesign 参数')

  const beforeToggle = await (await getJson('/api/plugins')).json
  expect(beforeToggle.plugins.some((plugin) => plugin.id === 'bio-plugin-concrete-design'), 'M0 插件管理里出现 concrete-design')
  const disabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-concrete-design',
    enabled: false,
    confirm: true,
  })
  expect(disabled.status === 200, 'M5 禁用插件 200', disabled.text.slice(0, 120))
  await wait(800)
  expect((await getJson('/api/concrete/state')).status === 503, 'M5 禁用后 /api/concrete/state 503（无残留路由）')
  expect((await structState()) !== null, 'M5 禁用后基础结构 /api/struct/state 仍正常')
  await page.goto(`${BASE}?workspace=concrete-frame`, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '禁用后页面加载')
  const designTabAfterDisable = page.locator('.bio-shell-ribbon-tab', { hasText: '构件设计' })
  if ((await designTabAfterDisable.count()) > 0) {
    await designTabAfterDisable.click()
    await wait(300)
  }
  const concreteCommandsAfterDisable = await page
    .locator('.bio-shell-ribbon-button[data-command^="concrete."]')
    .count()
  expect(
    concreteCommandsAfterDisable === 0,
    'M5 禁用后「构件设计」下无 concrete.* 命令残留',
    String(concreteCommandsAfterDisable),
  )
  const rightTabsAfterDisable = await page.locator('.bio-slot-right .bio-tab').allTextContents()
  expect(!rightTabsAfterDisable.some((text) => text.includes('混凝土')), 'M5 禁用后右栏无混凝土残留', rightTabsAfterDisable.join(' / '))
  let enabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-concrete-design',
    enabled: true,
    confirm: true,
  })
  if (enabled.status !== 200) {
    await wait(1200)
    enabled = await postJson('/api/plugins/toggle', {
      id: 'bio-plugin-concrete-design',
      enabled: true,
      confirm: true,
    })
  }
  expect(enabled.status === 200, 'M5 重新启用插件 200', enabled.text.slice(0, 160))
  await waitUntil(async () => {
    const response = await getJson('/api/plugins')
    return (
      response.status === 200 &&
      response.json.plugins.some((plugin) => plugin.id === 'bio-plugin-concrete-design' && plugin.enabled === true)
    )
  }, '插件重新启用')
  await page.goto(`${BASE}?workspace=concrete-frame`, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '重新启用后页面加载')
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').allTextContents()).includes('构件设计'), '重新启用后构件设计页签恢复')
  await page.locator('.bio-shell-ribbon-tab', { hasText: '构件设计' }).click()
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon-button[data-command^="concrete."]').count()) === 7, 'M5 重新启用后混凝土命令恢复')
  expect((await page.locator('.bio-shell-ribbon-button[data-command^="concrete."]').count()) === 7, 'M5 重新启用后 Ribbon 混凝土命令恢复')
  const sidecarText = readFileSync(sidecarFile, 'utf8')
  expect(sidecarText.includes('"formatVersion": 1'), 'M5 重新启用后 sidecar 参数仍在（未污染文档）')

  /* ── 无结果 / 无文档错误路径 ─────────────────────────────── */
  const noResult = await getJson('/api/concrete/result')
  expect(noResult.status === 409 || noResult.status === 200, 'M2 重新启用后无结果时给出可操作状态（不是 500）', String(noResult.status))

  expect(pageErrors.length === 0, '真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))

  /* ── 写日志 ─────────────────────────────────────────────── */
  const pass = checks.filter((check) => check.pass).length
  note(`\n合计：${pass}/${checks.length} 通过`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${checks
      .map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
      .join('\n')}\n`,
    'utf8',
  )
  await browser.close()
  await stopServer()
  process.exitCode = pass === checks.length ? 0 : 1
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await page.screenshot({ path: resolve(HERE, 'p327-failure.png') })
  } catch {
    // 页面可能已关。
  }
  await browser.close().catch(() => {})
  await stopServer()
  process.exitCode = 1
}
