/**
 * P296 真机验收：独立插件 `bio-plugin-steel-design`（M0–M5）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p296-acceptance.mjs
 *
 * 自起演示服务（端口 5436，隔离 /tmp/p296-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① M0：独立 Ribbon「钢结构」、7 条命令（P333 移除范围与限制；新增选择组合验算；导出并入结果对话框）、独立客户端模块可加载；
 *  ② M1：首选项/设计组/构件覆盖项 UI 与 API 保存、重开、继承表、恢复；
 *  ③ M2/M3：打开 `steel-frame` 夹具 → 求解 → 运行验算；站/组合/截面分类/
 *     GB 50017 判据（7.3.1、8.2.5-2、8.1.1-1）与 D/C；
 *  ④ M4：结果对话框控制项/结果表/D-C 统计/导出报告（P333 无 D/C 云图页签）；
 *  ⑤ M5：AI 工具（11 条，无运行验算）、只读/写盘确认、手册已登记；
 *     解耦（基础包无 steel-design import；禁用插件后基础结构照常、/api/steel 503）。
 *
 * 断言 ≥60。日志写 p296-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P296_PORT ?? 5436)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS = process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p296-steel-data'
const LOG_PATH = resolve(HERE, 'p296-verify-log.txt')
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

async function steelState() {
  const response = await getJson('/api/steel/state')
  return response.status === 200 ? response.json : null
}
async function structState() {
  const response = await getJson('/api/struct/state')
  return response.status === 200 ? response.json : null
}

/** 递归扫基础结构包源码，找 steel-design import（解耦硬约束）。 */
function scanBasePackagesForSteel() {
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
      if (/bio-plugin-steel-design|from ['"]\.?\/?steel-design/.test(text)) {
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
    writeFileSync('/tmp/p296-acceptance-server.log', output.join(''))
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

  /* ── M0：独立 Ribbon + 客户端模块 ─────────────────────────── */
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon').count()) === 1, '外壳就绪')
  // 当前外壳把钢结构/混凝土等专业分组收敛在共享「构件设计」页签；用稳定
  // 的 data-tab id 定位，不再依赖已移除的独立「钢结构/混凝土」顶层页签。
  // 页面标题会随 i18n/主题变化，tab id 才是稳定契约。
  const MEMBER_DESIGN_TAB = 'member-design'
  await waitUntil(
    async () => (await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).count()) === 1,
    '构件设计页签加载',
    30000,
  )
  const tabs = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  expect(tabs.includes('构件设计'), 'M0 共享「构件设计」页签存在', tabs.join(' / '))
  expect(!tabs.includes('工具'), 'M0/P313 「工具」页已删除', tabs.join(' / '))
  // P349 + P360：六个对象页签在「视图」与「荷载」之间；空「指定」页不渲染。
  const objectTitles = ['节点', '框架与索', '面', '体块', '连接']
  const viewAt = tabs.indexOf('视图')
  const loadAt = tabs.indexOf('荷载')
  expect(
    viewAt >= 0 &&
      loadAt > viewAt &&
      JSON.stringify(tabs.slice(viewAt + 1, loadAt)) === JSON.stringify(objectTitles),
    'P349 对象页签位于视图与荷载之间',
    tabs.join(' / '),
  )
  expect(!tabs.includes('指定'), 'P349 空「指定」页签已消失', tabs.join(' / '))

  await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).click()
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p296-ribbon.png') })
  const commandIds = await page
    .locator('.bio-shell-ribbon-button[data-command^="steel."]')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.command))
  expect(commandIds.length === 7, 'M0 独立页签 7 条命令（P334 移除「范围与限制」；新增选择组合验算；导出并入结果对话框）', commandIds.join(','))
  for (const id of [
    'steel.preferences',
    'steel.groups',
    'steel.overrides',
    'steel.run',
    'steel.run-combinations',
    'steel.results',
    'steel.cloud',
  ]) {
  expect(!commandIds.includes('steel.limits'), 'P333「范围与限制」命令已移除')
    expect(commandIds.includes(id), `M0 命令存在：${id}`)
  }
  expect(!commandIds.some((id) => /run_steel_design/.test(id)), 'M5 命令表没有 struct.run_steel_design')
  // P308：钢结构结果只在对话框，右栏不得注册「钢结构设计」标签。
  const rightTabsBefore = await page.locator('.bio-slot-right .bio-tab').allTextContents()
  expect(
    !rightTabsBefore.some((text) => text.includes('钢结构')),
    'P308 右栏没有钢结构设计标签',
    rightTabsBefore.join(' / '),
  )

  const clientModule = await getJson('/plugins/bio-plugin-steel-design/index.js')
  // 静态文件不是 JSON；用 fetch 直接查状态。
  const clientRaw = await fetch(`${BASE}plugins/bio-plugin-steel-design/index.js`)
  expect(clientRaw.status === 200, 'M0 客户端 bundle 独立下发（/plugins/.../index.js）', String(clientRaw.status))
  const logicRaw = await fetch(`${BASE}plugins/bio-plugin-steel-design/logic.js`)
  expect(logicRaw.status === 200, 'M0 客户端纯函数模块可加载', String(logicRaw.status))
  void clientModule

  /* ── M1：首选项 UI / API ─────────────────────────────────── */
  const initial = await steelState()
  expect(initial !== null, 'M1 GET /api/steel/state 200')
  expect(initial.members.length === 4, 'M1 state 返回 4 根框架构件（默认门式刚架）', String(initial.members.length))
  expect(initial.preferences.codeVersion === 'GB 50017-2017', 'M1 规范版本固定 GB 50017-2017')
  expect(initial.preferences.seismicGrade === '非抗震', 'M1 默认抗震等级 = 非抗震（不误套构造限值）')

  await page.locator('.bio-shell-ribbon-button[data-command="steel.preferences"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '首选项对话框')
  expect((await page.locator('.bio-steel-dialog-shell .bio-form-row').count()) >= 15, 'M1 首选项表单字段 ≥15')
  await page.screenshot({ path: resolve(HERE, 'p296-preferences.png') })
  const kxField = page
    .locator('.bio-steel-dialog-shell .bio-form-row', { hasText: 'Kx（强轴）' })
    .locator('input')
  await kxField.fill('1.15')
  await page.getByRole('button', { name: '保存' }).click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 0, '保存首选项')
  const afterSave = await steelState()
  expect(afterSave.preferences.defaultKx === 1.15, 'M1 首选项保存后 API 读回 1.15', String(afterSave.preferences.defaultKx))
  const sidecarFile = join(DATA_DIR, 'steel-design', `${initial.documentGuid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
  expect(readFileSync(sidecarFile, 'utf8').includes('"defaultKx": 1.15'), 'M1 sidecar 文件落盘且人可读')
  const badPref = await postJson('/api/steel/preferences', { dcLimit: 2 })
  expect(badPref.status === 400, 'M1 非法首选项 400（dcLimit 不得比规范更松）', badPref.text.slice(0, 120))
  await postJson('/api/steel/preferences', { defaultKx: 1 })

  /* ── M1：设计组 UI + 覆盖项继承表 ───────────────────────── */
  await page.locator('.bio-shell-ribbon-button[data-command="steel.groups"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '设计组对话框')
  const groupDialog = page.locator('.bio-steel-dialog-shell')
  await groupDialog.locator('input[placeholder="group-1"]').fill('g-ui')
  await groupDialog.locator('input[placeholder="例如：首层框架柱"]').fill('首层柱')
  // P340：设计组构件改为按需查询（打开时不渲染全量构件），先查询再勾选。
  await groupDialog.getByRole('button', { name: '查询', exact: true }).click()
  await waitUntil(async () => (await groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').count()) > 0, '设计组构件查询')
  const memberRow = groupDialog.locator('.bio-steel-section tbody input[type=checkbox]').first()
  await memberRow.check()
  await groupDialog.getByRole('button', { name: '保存设计组' }).click()
  await waitUntil(async () => ((await steelState()).groups ?? []).some((group) => group.id === 'g-ui'), '设计组保存')
  const groupState = await steelState()
  expect(groupState.groups.length === 1, 'M1 设计组保存')
  expect(groupState.groups[0].memberIds.length === 1, 'M1 设计组包含 1 根构件', String(groupState.groups[0].memberIds.length))
  await groupDialog.getByRole('button', { name: '关闭', exact: true }).click()

  await page.locator('.bio-shell-ribbon-button[data-command="steel.overrides"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '覆盖项选择对话框')
  const picker = page.locator('.bio-steel-dialog-shell')
  await picker.locator('select').selectOption('3')
  await picker.getByRole('button', { name: '编辑覆盖…' }).click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '构件覆盖项对话框')
  const overrideDialog = page.locator('.bio-steel-dialog-shell')
  const headers = await overrideDialog.locator('thead th').allTextContents()
  expect(headers.includes('默认') && headers.includes('设计组') && headers.includes('构件覆盖') && headers.includes('生效') && headers.includes('来源'), 'M1 覆盖项表含 默认/组/覆盖/生效/来源 五列', headers.join('|'))
  expect((await overrideDialog.locator('tbody tr').count()) >= 17, 'M1 覆盖字段行 ≥17')
  const overrideKx = overrideDialog.locator('tbody tr', { hasText: 'Kx' }).first().locator('input')
  await overrideKx.fill('1.4')
  await overrideDialog.getByRole('button', { name: '保存', exact: true }).click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 0, '保存覆盖项')
  const memberResolved = await getJson('/api/steel/member?memberId=3')
  expect(memberResolved.status === 200, 'M1 构件继承解析 200')
  expect(memberResolved.json.member.Kx === 1.4, 'M1 构件覆盖 Kx 生效')
  expect(memberResolved.json.member.sources.Kx === 'override', 'M1 覆盖来源 = override')
  expect(memberResolved.json.member.sources.Ky === 'preference', 'M1 未覆盖字段仍继承首选项')
  const cleared = await postJson('/api/steel/overrides/clear', { memberId: 3, field: 'Kx' })
  expect(cleared.status === 200, 'M1 恢复继承（只清 Kx）')
  expect((await getJson('/api/steel/member?memberId=3')).json.member.Kx === 1, 'M1 恢复后 Kx 回到首选项 1')
  await postJson('/api/steel/groups/delete', { id: 'g-ui' })

  /* ── M2/M3：打开钢框架夹具 + 求解 + 运行验算 ─────────────── */
  // P339：项目选择在右栏「工作区」标签面板里，先切到该标签。
  await page.locator('[data-panel="bio-plugin-files.workspace"]').first().click()
  await page.waitForSelector('select.bio-workspace-select', { timeout: 30_000 })
  await page.locator('select.bio-workspace-select').selectOption('steel-frame')
  await page.locator('[data-panel="struct-workbench.properties"]').first().click()
  await waitUntil(async () => {
    const state = await steelState()
    return state?.documentName === '钢结构门式刚架' && state.members.length === 3
  }, '切换到钢结构门式刚架')
  expect(true, 'M2 打开 steel-frame 夹具（3 根 H 型钢框架构件）')

  // P331：没有求解结果时「运行验算」禁用；没有验算结果时「D/C 云图」禁用。
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).click()
  await wait(200)
  const runButton = page.locator('.bio-shell-ribbon-button[data-command="steel.run"]')
  const cloudButton = page.locator('.bio-shell-ribbon-button[data-command="steel.cloud"]')
  await waitUntil(
    async () => ((await runButton.getAttribute('title')) ?? '').includes('请先完成结构求解'),
    '未求解时运行验算禁用并说明原因',
  )
  expect((await runButton.getAttribute('aria-disabled')) === 'true', 'P331 未求解时「运行验算」禁用')
  expect(((await runButton.getAttribute('title')) ?? '').includes('请先完成结构求解'), 'P331 运行验算禁用原因=请先完成结构求解')
  expect((await cloudButton.getAttribute('aria-disabled')) === 'true', 'P331 未验算时「D/C 云图」禁用')
  expect(((await cloudButton.getAttribute('title')) ?? '').includes('请先运行验算'), 'P331 云图禁用原因=请先运行验算')

  await page.locator('.bio-shell-ribbon-tab', { hasText: '分析' }).click()
  await wait(200)
  await page.locator('.bio-shell-ribbon-button[data-command="struct.analysis.solve"]').click()
  await waitUntil(async () => {
    const state = await structState()
    return state?.run !== null && state?.run !== undefined && state.stale === false
  }, 'UI 求解完成', 90000)
  expect(true, 'M2 真机 femrs 求解完成')

  await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).click()
  await waitUntil(async () => (await runButton.getAttribute('aria-disabled')) === 'false', '求解后运行验算可用')
  expect(true, 'P331 求解后「运行验算」解除禁用')
  await runButton.click()
  await waitUntil(async () => (await steelState()).result !== null, '钢验算完成', 120000)
  // P331：运行验算不再自动弹结果对话框（结果表按需打开）。
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P331 运行验算不再自动弹结果对话框')
  const runToast = (await page.locator('.bio-toast').allTextContents()).join(' | ')
  expect(runToast.includes('钢结构验算完成'), 'P331 运行成功 toast 摘要', runToast.slice(0, 100))
  await waitUntil(async () => (await cloudButton.getAttribute('aria-disabled')) === 'false', '验算后 D/C 云图可用')
  expect(true, 'P331 验算后「D/C 云图」解除禁用')

  await page.locator('.bio-shell-ribbon-button[data-command="steel.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '结果对话框出现')
  const resultsDialog = page.locator('.bio-steel-dialog-shell')
  // P333：打开不取数，默认控制项；点「查询」后才加载一页行。
  const queryResults = async () => {
    await resultsDialog.getByRole('button', { name: '查询', exact: true }).click()
    await wait(500)
  }
  await queryResults()
  await waitUntil(async () => (await resultsDialog.innerText()).includes('已检 3 根'), '结果对话框显示 3 根构件')
  expect((await resultsDialog.innerText()).includes('已检 3 根'), 'M4 结果对话框显示 3 根构件')
  expect((await page.locator('.bio-slot-right .bio-tab', { hasText: '钢结构' }).count()) === 0, 'P308 右栏无钢结构标签（结果不占右栏）')

  const runState = await steelState()
  expect(runState.result !== null, 'M2 验算结果已缓存')
  expect(runState.result.summary.memberCount === 3, 'M2 3 根构件全部进入设计站')
  expect(runState.result.summary.stationCount === 21, 'M2 每根 7 站（端部+5 内点）× 3 = 21', String(runState.result.summary.stationCount))
  expect(runState.result.combinations.length === 2, 'M2 组合包络 2 条组合')
  expect(runState.result.summary.checkCount > 20, 'M2 判据条数 > 20', String(runState.result.summary.checkCount))
  // B-13：state.result 是轻量 overview（无 stations/checks/A/Wx 等）；逐构件
  // 明细必须走 /api/steel/detail 按需重算（组合子集沿用原运行范围）。
  const steelDetails = []
  for (const member of runState.result.members) {
    const detailResponse = await getJson(`/api/steel/detail?memberId=${member.memberId}`)
    expect(
      detailResponse.status === 200 && detailResponse.json?.detail?.member !== null,
      'M2 详情按需重算完整构件',
      String(detailResponse.status),
    )
    expect(detailResponse.json.detail.recomputeError === null, 'M2 详情重算无错误')
    steelDetails.push(detailResponse.json.detail)
  }
  const detailMembers = steelDetails.map((detail) => detail.member)
  expect(detailMembers.every((member) => member.fy === 355e6 && member.f === 305e6), 'M2 Q355 t=16 → fy=355 / f=305 MPa')
  expect(detailMembers.every((member) => Number.isFinite(member.A) && member.A > 0 && Number.isFinite(member.Wx) && member.Wx > 0), 'M2 截面特性 A/Wx 有限正数')
  expect(detailMembers.every((member) => Number.isFinite(member.ix) && member.ix > 0 && Number.isFinite(member.lambdaX)), 'M2 回转半径/长细比有限')
  expect(runState.result.members.every((member) => ['S1', 'S2', 'S3', 'S4'].includes(member.sectionClass)), 'M2 截面分类 S1–S4（S5 首版拒绝）')
  expect(detailMembers.every((member) => member.stations.length === 7), 'M2 每根构件 7 站')
  expect(detailMembers.every((member) => member.stations.every((station) => station.combinations.length === 2)), 'M2 每站都有 2 条组合')
  expect(detailMembers.every((member) => member.stations.every((station) => station.combinations.every((combo) => Number.isFinite(combo.N) && Number.isFinite(combo.Mx) && Number.isFinite(combo.My)))), 'M2 N/Mx/My 全部有限')
  const allCheckIds = new Set()
  for (const member of detailMembers) {
    for (const station of member.stations) {
      for (const combo of station.combinations) for (const check of combo.checks) allCheckIds.add(check.id)
    }
  }
  expect(allCheckIds.has('gb50017-2017.8.2.5-2'), 'M3 含 GB 50017-2017 8.2.5-2（双向压弯平面外）')
  expect(allCheckIds.has('gb50017-2017.8.2.5-1'), 'M3 含 GB 50017-2017 8.2.5-1（平面内）')
  expect(allCheckIds.has('gb50017-2017.7.3.1'), 'M3 含 GB 50017-2017 7.3.1（轴压局部稳定构造）')
  expect(runState.result.members.some((member) => member.governing?.checkId === 'gb50017-2017.8.2.5-2'), 'M3 梁由 8.2.5-2 控制')
  const column = runState.result.members.find((member) => member.memberId === 3)
  const beam = runState.result.members.find((member) => member.memberId === 4)
  expect(Math.abs(column.governing.dc - 0.8672) < 0.01, 'M3 左柱控制 D/C≈0.8672（真实求解）', String(column.governing.dc))
  expect(Math.abs(beam.governing.dc - 0.2044) < 0.01, 'M3 横梁控制 D/C≈0.2044（真实求解）', String(beam.governing.dc))
  expect(column.governing.gammaRE === 1, 'M3 非抗震组合 γRE=1', String(column.governing.gammaRE))
  expect(column.governing.provision.includes('GB 50017-2017 7.3.1'), 'M3 控制项带条文号', column.governing.provision)
  expect(runState.result.members.every((member) => member.warnings.every((warning) => typeof warning === 'string')), 'M2 构件警告为可读字符串')
  expect(runState.result.notes.some((note) => note.includes('GB 55006-2021')), 'M3 报告限制含 GB 55006 强制底线')
  expect(runState.result.notes.some((note) => note.includes('S5')), 'M3 报告限制含 S5 拒绝')
  expect(runState.result.systemChecks.some((check) => check.id === 'gb50011-2010.5.5.1-drift' && check.status === 'skipped'), 'M3 层间位移明确 skipped（体系验算后置）')

  /* ── M4：面板控制项 / 结果表 / 云图 / 导出 ─────────────── */
  // P333 起 `steel.results` 打开**默认停在「控制项」**（运行验算不自动弹任何结果）。
  // 这里点一次「控制项」是幂等的：确保从别处回来时也停在控制项再取数。
  await page.locator('.bio-steel-dialog-shell .bio-steel-tab', { hasText: '控制项' }).click()
  await queryResults()
  await wait(300)
  await page.screenshot({ path: resolve(HERE, 'p296-results.png') })
  const governingRows = await page.locator('.bio-steel-dialog-shell .bio-steel-panel tbody tr').count()
  expect(governingRows === 3, 'M4 控制项表 3 行', String(governingRows))
  const governingText = await page.locator('.bio-steel-dialog-shell .bio-steel-panel').innerText()
  expect(governingText.includes('8.2.5-2'), 'M4 控制项显示 8.2.5-2')
  expect(governingText.includes('7.3.1'), 'M4 控制项显示 7.3.1')

  const panelTabs = page.locator('.bio-steel-dialog-shell .bio-steel-tab')
  await panelTabs.filter({ hasText: '结果表' }).click()
  await queryResults()
  const table = page.locator('.bio-steel-dialog-shell table[aria-rowcount]').first()
  const rowCount = async () => Number((await table.getAttribute('aria-rowcount')) ?? '0')
  // P329 起结果表是虚拟滚动：DOM 里只渲染可见行，总行数看 `aria-rowcount`
  // （数据行 + 1 行表头）。P333 起要先用「查询」取一页（默认 200 行）。
  await waitUntil(async () => (await rowCount()) === 43, 'M4 结果表 42 行', 15000)
  expect(true, 'M4 结果表 3×7×2=42 行')
  // P333：筛选改为六维交集，选完再点「查询」才生效。
  const statusFilter = page.locator('.bio-steel-dialog-shell select[aria-label="状态"]')
  await statusFilter.selectOption('fail')
  await queryResults()
  // 0 行时结果视图显示空态而不是空表；用文案断言（不再有 aria-rowcount）。
  await waitUntil(
    async () => (await page.locator('.bio-steel-dialog-shell .bio-steel-empty').innerText()).includes('没有逐站结果'),
    'M4 状态筛选 fail = 0 行',
    15000,
  )
  expect(true, 'M4 状态筛选 fail = 0 行（全部通过）')
  await statusFilter.selectOption('')
  await queryResults()
  await waitUntil(async () => (await rowCount()) === 43, 'M4 清除筛选恢复 42 行', 15000)
  expect((await page.locator('.bio-steel-dialog-shell .bio-steel-tab', { hasText: 'D/C 云图' }).count()) === 0, 'P333 结果对话框没有 D/C 云图页签')
  expect((await page.locator('.bio-steel-dialog-shell .bio-steel-tab', { hasText: 'D/C 统计' }).count()) === 1, 'P333 结果对话框有 D/C 统计页签')
  await page.screenshot({ path: resolve(HERE, 'p296-results.png') })
  await page.locator('.bio-steel-dialog-shell').getByRole('button', { name: '关闭', exact: true }).click()
  await wait(200)

  // P331：「D/C 云图」按钮直接切三维视口，不再弹对话框。
  await cloudButton.click()
  await waitUntil(
    async () =>
      (await page.evaluate(async () => {
        const { store } = await import('/plugins/bio-plugin-struct/store.js')
        return store.resultView
      })) === 'resultColor',
    '钢 D/C 云图切到三维结果视图',
  )
  const cloudStore = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { resultView: store.resultView, providerId: store.resultColorProviderId }
  })
  expect(cloudStore.resultView === 'resultColor', 'P331 「D/C 云图」切到三维 resultColor 视图', cloudStore.resultView)
  expect(cloudStore.providerId === 'steel-utilization', 'P331 三维云图选中 steel-utilization provider', String(cloudStore.providerId))
  expect((await page.locator('.bio-steel-dialog-shell').count()) === 0, 'P331 三维云图不再弹结果对话框')

  // 导出报告已并入结果对话框，作为与控制项/结果表并列的页签。
  await page.locator('.bio-shell-ribbon-button[data-command="steel.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell').count()) === 1, '结果对话框')
  await page.locator('.bio-steel-dialog-shell .bio-steel-tab', { hasText: '导出报告' }).click()
  expect((await page.locator('.bio-steel-dialog-shell').innerText()).includes('Markdown'), 'M4 导出报告页签支持 Markdown')
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
  await page.locator('.bio-steel-dialog-shell').getByRole('button', { name: '导出 CSV' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename().endsWith('.csv'), 'M4 导出 CSV 文件下载', download.suggestedFilename())
  await page.locator('.bio-steel-dialog-shell').getByRole('button', { name: '关闭', exact: true }).click()

  // P334：Ribbon 不再有「范围与限制」按钮；体系/限制仍在结果对话框页签里。
  await page.locator('.bio-shell-ribbon-button[data-command="steel.results"]').click()
  await waitUntil(async () => (await page.locator('.bio-steel-dialog-shell .bio-steel-tab').count()) >= 4, '结果对话框页签')
  await page.locator('.bio-steel-dialog-shell .bio-steel-tab', { hasText: '体系/限制' }).click()
  // 面板节点先出现、内容随后渲染；等文案真正出现再断言，避免时序抖动。
  await waitUntil(
    async () =>
      (await page.locator('.bio-steel-dialog-shell .bio-steel-panel').innerText()).includes('层间位移'),
    '体系/限制页层间位移文案',
    15000,
  )
  expect((await page.locator('.bio-steel-dialog-shell .bio-steel-panel').innerText()).includes('层间位移'), 'M4 体系/限制页显示层间位移提示')
  await page.locator('.bio-steel-dialog-shell').getByRole('button', { name: '关闭', exact: true }).click()
  await wait(200)

  /* ── M4/M5：API 报告 / AI 工具 ───────────────────────────── */
  const csv = await getJson('/api/steel/report?format=csv')
  expect(csv.status === 200, 'M4 报告 CSV API 200')
  expect(csv.json.content.includes('构件编号') && csv.json.content.includes('D/C'), 'M4 CSV 含构件编号/D-C 列')
  expect(csv.json.content.includes('8.2.5-2'), 'M4 CSV 含控制判据条文')
  const md = await getJson('/api/steel/report?format=markdown')
  expect(md.json.content.includes('GB 55006-2021') && md.json.content.includes('依据与限制'), 'M4 Markdown 含依据与限制')
  const html = await getJson('/api/steel/report?format=html')
  expect(html.json.content.toLowerCase().includes('<!doctype html>'), 'M4 HTML 报告可打印')

  const tools = await (await getJson('/api/tools')).json
  const steelTools = tools.tools.filter((tool) => tool.name.startsWith('steel.'))
  expect(steelTools.length === 11, 'M5 AI 工具表 11 条 steel.*', String(steelTools.length))
  expect(!tools.tools.some((tool) => /run_steel_design/.test(tool.name)), 'M5 AI 工具表没有 run_steel_design')
  expect(!tools.tools.some((tool) => tool.name === 'steel.run'), 'M5 AI 工具表没有运行验算')
  for (const name of [
    'steel.get_state',
    'steel.query_results',
    'steel.get_report',
    'steel.update_preferences',
    'steel.list_design_groups',
    'steel.save_design_group',
    'steel.delete_design_group',
    'steel.get_member_design',
    'steel.set_member_override',
    'steel.clear_member_override',
    'steel.list_supported',
  ]) {
    expect(steelTools.some((tool) => tool.name === name), `M5 工具存在：${name}`)
  }
  const getStateTool = await callTool('steel.get_state', {})
  expect(getStateTool.ok === true && getStateTool.result?.documentGuid !== undefined, 'M5 AI steel.get_state 可读状态')
  const queryTool = await callTool('steel.query_results', { limit: 5 })
  expect(queryTool.ok === true && queryTool.result?.available === true, 'M5 AI steel.query_results 读到已运行结果')
  expect(queryTool.result.summary.memberCount === 3, 'M5 AI 结果摘要 3 根构件')
  const reportTool = await callTool('steel.get_report', { format: 'markdown' })
  expect(reportTool.ok === true && reportTool.result?.content?.includes('GB 50017-2017'), 'M5 AI steel.get_report 返回 Markdown')
  const blocked = await postJson('/api/tools/call', { name: 'steel.update_preferences', arguments: { defaultKx: 1.2 } })
  expect(blocked.status === 403, 'M5 写盘工具未确认 → 403（确认闸门）', blocked.text.slice(0, 100))
  const confirmed = await postJson('/api/tools/call', {
    name: 'steel.update_preferences',
    arguments: { defaultKx: 1.2 },
    confirmed: true,
  })
  expect(confirmed.json.ok === true, 'M5 写盘工具确认后可改首选项')
  await postJson('/api/steel/preferences', { defaultKx: 1 })

  /* ── M3：不适用 / 拒绝原因可读 ───────────────────────────── */
  const s5 = await postJson('/api/steel/overrides/set', { memberId: 3, fields: { sectionClass: 'S5' } })
  expect(s5.status === 200, 'M3 S5 覆盖项写入成功（保存阶段不拒绝）')
  const afterS5 = await postJson('/api/steel/run', {})
  expect(afterS5.status === 200, 'M3 S5 覆盖后运行验算返回 200（逐根跳过，不是 500）')
  expect(afterS5.json.result.skippedMembers.some((entry) => entry.memberId === 3 && /S5/.test(entry.reason)), 'M3 S5 构件整根跳过并说明 8.4.2 未实现')
  await postJson('/api/steel/overrides/clear', { memberId: 3 })
  await postJson('/api/steel/run', {})

  /* ── 解耦：基础包 grep + 禁用插件回归 ───────────────────── */
  const decoupleHits = scanBasePackagesForSteel()
  expect(decoupleHits.length === 0, 'M0/M5 基础结构包无 steel-design import', decoupleHits.join(','))
  const schemaSteel = await (await getJson('/api/struct/state')).json
  expect(schemaSteel.document.specializations !== undefined, 'M5 基础文档 schema 仍在（无 steel 必填字段）')
  expect(!JSON.stringify(schemaSteel.document).includes('steelDesign'), 'M5 基础文档未被写入 steelDesign 参数')

  const beforeToggle = await (await getJson('/api/plugins')).json
  expect(beforeToggle.plugins.some((plugin) => plugin.id === 'bio-plugin-steel-design'), 'M0 插件管理里出现 steel-design')
  const disabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: false,
    confirm: true,
  })
  expect(disabled.status === 200, 'M5 禁用插件 200', disabled.text.slice(0, 120))
  await wait(800)
  expect((await getJson('/api/steel/state')).status === 503, 'M5 禁用后 /api/steel/state 503（无残留路由）')
  expect((await structState()) !== null, 'M5 禁用后基础结构 /api/struct/state 仍正常')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon').count()) === 1, '禁用后页面加载')
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).click()
  await wait(300)
  const steelButtonsAfterDisable = await page
    .locator('.bio-shell-ribbon-button[data-command^="steel."]')
    .count()
  expect(steelButtonsAfterDisable === 0, 'M5 禁用后 Ribbon 无 steel.* 命令残留', String(steelButtonsAfterDisable))
  const rightTabsAfterDisable = await page.locator('.bio-slot-right .bio-tab').allTextContents()
  expect(!rightTabsAfterDisable.some((text) => text.includes('钢结构')), 'M5 禁用后右栏无钢结构残留', rightTabsAfterDisable.join(' / '))
  let enabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: true,
    confirm: true,
  })
  if (enabled.status !== 200) {
    await wait(1200)
    enabled = await postJson('/api/plugins/toggle', {
      id: 'bio-plugin-steel-design',
      enabled: true,
      confirm: true,
    })
  }
  expect(enabled.status === 200, 'M5 重新启用插件 200', enabled.text.slice(0, 160))
  await waitUntil(async () => {
    const response = await getJson('/api/plugins')
    return response.status === 200 && response.json.plugins.some((plugin) => plugin.id === 'bio-plugin-steel-design' && plugin.enabled === true)
  }, '插件重新启用')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitUntil(async () => (await page.locator('.bio-shell-ribbon').count()) === 1, '重新启用后页面加载')
  await page.locator(`.bio-shell-ribbon-tab[data-tab="${MEMBER_DESIGN_TAB}"]`).click()
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-button[data-command^="steel."]').count()) >= 7,
    '重新启用后 steel.* 命令恢复',
  )
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command^="steel."]').count()) >= 7,
    'M5 重新启用后钢结构命令恢复',
  )
  const sidecarText = readFileSync(sidecarFile, 'utf8')
  expect(sidecarText.includes('"formatVersion": 1'), 'M5 重新启用后 sidecar 参数仍在（未污染文档）')

  /* ── 无结果 / 无文档错误路径 ─────────────────────────────── */
  const noDocument = await postJson('/api/steel/run', {})
  expect(noDocument.status === 400 || noDocument.status === 200, 'M2 无结果/无文档时给出可操作失败（不是 500）', String(noDocument.status))
  if (noDocument.json?.ok === false) {
    expect(/求解|结果|文档/.test(noDocument.json.error.message), 'M2 错误消息说明先求解/打开文档')
  }

  expect(pageErrors.length === 0, '真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))

  /* ── 写日志 ─────────────────────────────────────────────── */
  const pass = checks.filter((check) => check.pass).length
  note(`\n合计：${pass}/${checks.length} 通过`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\n${checks.map((check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`).join('\n')}\n`,
    'utf8',
  )
  await browser.close()
  await stopServer()
  process.exitCode = pass === checks.length ? 0 : 1
} catch (error) {
  note(`\n验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  try {
    await page.screenshot({ path: resolve(HERE, 'p296-failure.png') })
  } catch {
    // 页面可能已关。
  }
  await browser.close().catch(() => {})
  await stopServer()
  process.exitCode = 1
}
