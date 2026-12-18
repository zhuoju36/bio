/**
 * P145 真机验收：**三层框架示例家族**（平台工况能力演示）——三个工作区、
 * 7 类已实现工况、组合与已知限制。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p145-acceptance.mjs
 *
 * 端口：`BIO_P145_PORT`（缺省 **5205**）；数据目录 `/tmp/p145-data`、
 * 工作区根 `/tmp/p145-workspace`、样本目录 `/tmp/p145-samples` 每次运行前清空；
 * 不碰仓库里的任何状态（脚本用 `--workspace-root` / `--sample` 指向 /tmp）。
 *
 * 覆盖：
 *   ① 生成脚本：三份文档都过 `validateProjectDocument` + `derive`；
 *   ② 主样本（三层框架示例，6 类可共存工况）：树计数 / 工况树 10 工况 + 4 组合；
 *      恒载（位移/反力）、模态（6 阶频率表）、时程（canvas 曲线）、屈曲、反应谱；
 *   ③ 几何非线性样本：nonlinear-static 求解并显示位移；
 *   ④ 三阶段施工样本：阶段树 / 3 阶段派生（33/66/99 单元）；演示宿主已通过
 *      `/api/solve/staged` 桥接 `runStaged`；结果页给出 3 个阶段累计工况；
 *      单工况入口仍返回可操作 422；
 *   ⑤ 控制台 0 非预期 error。
 *
 * 为什么主样本只有 6 类：`validate-document.ts` 的 `stage-analysis-type-unsupported`
 * 拒绝施工阶段与其它分析主体同文档；只要文档里有 nonlinear-static，整张单元表
 * 换成共旋单元，线性 / 模态 / 时程工况会被求解器显式拒绝。三份文档的分工与
 * 限制见 `docs/examples/three-story-frame.md`。
 *
 * 截图 p145-01…09；日志 `p145-verify-log.txt`。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const GENERATOR = resolve(DEMO_DIR, 'scripts/make-three-story-frame.mjs')
const PORT = Number(process.env.BIO_P145_PORT ?? 5205)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ??
  process.env.CHROME_PATH ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p145-data'
const WORKSPACE_DIR = '/tmp/p145-workspace'
const SAMPLE_DIR = '/tmp/p145-samples'
const MAIN_SAMPLE = resolve(SAMPLE_DIR, 'three-story-frame.project.json')
const NONLINEAR_SAMPLE = resolve(SAMPLE_DIR, 'three-story-frame-nonlinear.project.json')
const STAGED_SAMPLE = resolve(SAMPLE_DIR, 'three-story-frame-staged.project.json')
const LOG_PATH = resolve(HERE, 'p145-verify-log.txt')
const WORKSPACE = 'default:三层框架示例'
const NONLINEAR_WORKSPACE = 'default:三层框架示例（几何非线性）'
const STAGED_WORKSPACE = 'default:三层框架示例（三阶段施工）'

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 150) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面重绘 / 请求在途：继续等。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

/* ─────────────────────────── HTTP 小工具 ─────────────────────────── */

async function getJson(path) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}/${path.replace(/^\//, '')}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(180000),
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

async function postJson(path, body, timeoutMs = 180000) {
  const response = await fetch(`${BASE.replace(/\/$/, '')}/${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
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

/* ─────────────────────────── 生成（/tmp，不碰仓库） ─────────────────────────── */

for (const dir of [DATA_DIR, WORKSPACE_DIR, SAMPLE_DIR]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const generated = spawnSync(
  process.execPath,
  [
    GENERATOR,
    '--workspace-root',
    WORKSPACE_DIR,
    '--sample',
    MAIN_SAMPLE,
  ],
  {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, BIO_WORKSPACES_DIR: WORKSPACE_DIR },
    timeout: 180_000,
  },
)
const genOutput = `${generated.stdout ?? ''}\n${generated.stderr ?? ''}`
note('── 生成脚本（/tmp 隔离）──')
note(genOutput.trim())
expect(generated.status === 0, '生成脚本 exit 0', `status=${String(generated.status)}`)
expect(genOutput.includes('✓ 三层框架示例：生成并通过校验'), '生成：主样本通过 validate + derive')
expect(
  genOutput.includes('✓ 三层框架示例（几何非线性）：生成并通过校验'),
  '生成：几何非线性样本通过 validate + derive',
)
expect(
  genOutput.includes('✓ 三层框架示例（三阶段施工）：生成并通过校验'),
  '生成：三阶段样本通过 validate + derive',
)
expect(
  (genOutput.match(/0 error \/ [0-9]+ warning/g) ?? []).length === 3,
  '生成：三份文档都是 0 error',
  JSON.stringify(genOutput.match(/0 error \/ [0-9]+ warning/g)),
)
for (const [file, label] of [
  [MAIN_SAMPLE, '主样本'],
  [NONLINEAR_SAMPLE, '几何非线性样本'],
  [STAGED_SAMPLE, '三阶段样本'],
]) {
  expect(existsSync(file), `${label}文件已写出`, file)
}
expect(statSync(MAIN_SAMPLE).size < 200 * 1024, '主样本 JSON < 200 KB', `${statSync(MAIN_SAMPLE).size} B`)

/* ─────────────────────────── 文档级校验（直读 dist） ─────────────────────────── */

const analysisDist = pathToFileURL(resolve(REPO, 'packages/bio-struct-analysis/dist/index.js')).href
const modelDist = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
const {
  StructSpecializationRegistry,
  validateProjectDocument,
} = await import(analysisDist)
const { StructModelStore } = await import(modelDist)

const readDocument = (file) => JSON.parse(readFileSync(file, 'utf8'))
const validate = (document) =>
  validateProjectDocument(document, { specializations: new StructSpecializationRegistry() })
const errorsOf = (report) => report.issues.filter((issue) => issue.severity === 'error')

const mainDoc = readDocument(MAIN_SAMPLE)
const nonlinearDoc = readDocument(NONLINEAR_SAMPLE)
const stagedDoc = readDocument(STAGED_SAMPLE)

const mainReport = validate(mainDoc)
const nonlinearReport = validate(nonlinearDoc)
const stagedReport = validate(stagedDoc)
expect(errorsOf(mainReport).length === 0, '主样本 validate 0 error', JSON.stringify(errorsOf(mainReport).map((i) => i.code)))
expect(errorsOf(nonlinearReport).length === 0, '几何非线性样本 validate 0 error', JSON.stringify(errorsOf(nonlinearReport).map((i) => i.code)))
expect(errorsOf(stagedReport).length === 0, '三阶段样本 validate 0 error', JSON.stringify(errorsOf(stagedReport).map((i) => i.code)))

expect(mainDoc.formatVersion === 6, '主样本 formatVersion = 6', String(mainDoc.formatVersion))
expect(mainDoc.members.length === 75, '主样本 75 构件', String(mainDoc.members.length))
expect(mainDoc.supports.length === 9, '主样本 9 支座（3×3 柱脚）', String(mainDoc.supports.length))
expect(mainDoc.groups.length === 3, '主样本 3 个显式编组', String(mainDoc.groups.length))
expect(mainDoc.loadCases.length === 10, '主样本 10 条工况', String(mainDoc.loadCases.length))
expect(mainDoc.loadCombinations.length === 4, '主样本 4 条组合', String(mainDoc.loadCombinations.length))
expect(mainDoc.patterns.length === 6, '主样本 6 条荷载样式', String(mainDoc.patterns.length))

const columns = mainDoc.members.filter(
  (member) => member.kind === 'frame' && Math.abs(member.points[0][2] - member.points[1][2]) > 1e-9,
)
const beams = mainDoc.members.filter(
  (member) => member.kind === 'frame' && Math.abs(member.points[0][2] - member.points[1][2]) <= 1e-9,
)
const surfaces = mainDoc.members.filter((member) => member.kind === 'surface')
expect(columns.length === 27, '主样本 27 根柱（3 层 × 3×3）', String(columns.length))
expect(beams.length === 36, '主样本 36 根梁（每层 12 根 × 3）', String(beams.length))
expect(surfaces.length === 12, '主样本 12 块 120mm 四角板', String(surfaces.length))
const levelSet = new Set()
for (const member of mainDoc.members) {
  for (const point of member.points) levelSet.add(Number(point[2].toFixed(6)))
  for (const corner of member.corners ?? []) levelSet.add(Number(corner[2].toFixed(6)))
}
const levels = [...levelSet].sort((a, b) => a - b)
expect(
  levels.length === 4 && Math.abs(levels[3] - 10.8) < 1e-9,
  '主样本 4 个标高、总高 10.8 m（3 层）',
  JSON.stringify(levels),
)
expect(
  surfaces.every((slab) => (slab.corners ?? []).length === 4 && slab.surface === undefined),
  '主样本楼板是四角壳面（120mm，shell4）',
)

const mainDerived = StructModelStore.from(mainDoc).derive()
const mainTypes = mainDerived.model.elements.reduce((counts, element) => {
  counts[element.type] = (counts[element.type] ?? 0) + 1
  return counts
}, {})
expect(mainDerived.model.elements.length === 75, '主样本派生 75 单元', String(mainDerived.model.elements.length))
expect(mainTypes.frame3d === 63 && mainTypes.shell4 === 12, '主样本单元：frame3d 63 + shell4 12', JSON.stringify(mainTypes))
expect(mainDerived.model.nodes.length === 36, '主样本派生 36 结点', String(mainDerived.model.nodes.length))
expect(mainDerived.stages === undefined, '主样本不含施工阶段（按设计）')

const combo4 = mainDoc.loadCombinations.find((combination) => combination.name.includes('组合4'))
expect(
  combo4 !== undefined && Math.abs(combo4.factors['风X'] - 0.84) < 1e-9,
  '组合4 的风X 系数 = 0.6 × 1.4 = 0.84',
  JSON.stringify(combo4?.factors),
)

const nonlinearDerived = StructModelStore.from(nonlinearDoc).derive()
const nonlinearTypes = nonlinearDerived.model.elements.reduce((counts, element) => {
  counts[element.type] = (counts[element.type] ?? 0) + 1
  return counts
}, {})
expect(
  nonlinearTypes['frame3d-corotational'] === 63 && nonlinearTypes['shell4-corotational'] === 12,
  '几何非线性样本派生共旋单元（整张单元表）',
  JSON.stringify(nonlinearTypes),
)
expect(
  nonlinearDoc.loadCases.length === 1 && nonlinearDoc.loadCases[0].type === 'nonlinear-static',
  '几何非线性样本只有一条 nonlinear-static 工况',
)

const stagedDerived = StructModelStore.from(stagedDoc).derive()
const stages = stagedDerived.stages ?? []
expect(stages.length === 3, '三阶段样本派生 3 个阶段', String(stages.length))
expect(
  JSON.stringify(stages.map((stage) => stage.members.length)) === '[21,21,21]',
  '每阶段新增激活 21 个构件（9 柱 + 12 梁）',
  JSON.stringify(stages.map((stage) => stage.members.length)),
)
expect(
  JSON.stringify(stages.map((stage) => stage.model.elements.length)) === '[33,66,99]',
  '阶段子模型单元 33 / 66 / 99（单调增长）',
  JSON.stringify(stages.map((stage) => stage.model.elements.length)),
)
expect(
  JSON.stringify(stages.map((stage) => stage.model.nodes.length)) === '[30,51,72]',
  '阶段子模型结点 30 / 51 / 72',
  JSON.stringify(stages.map((stage) => stage.model.nodes.length)),
)
expect(
  stages.every(
    (stage, index) =>
      JSON.stringify(stage.activatedByGroups) === JSON.stringify([stagedDoc.groups[index].id]),
  ),
  '三阶段都按 1F/2F/3F 显式编组激活',
  JSON.stringify({ stages: stages.map((stage) => stage.activatedByGroups), groups: stagedDoc.groups.map((group) => group.id) }),
)
expect(
  stagedDoc.members.filter((member) => member.surface?.behavior === 'none').length === 12,
  '三阶段样本 12 块只导荷虚面（behavior none）',
)

const IMPLEMENTED = new Set([
  'linear-static',
  'nonlinear-static',
  'staged-construction',
  'modal',
  'response-spectrum',
  'buckling',
  'time-history',
])
const declaredTypes = new Set(
  [mainDoc, nonlinearDoc, stagedDoc].flatMap((document) => document.loadCases.map((loadCase) => loadCase.type)),
)
expect(
  [...declaredTypes].every((type) => IMPLEMENTED.has(type)),
  '三份样本只使用已实现工况类型（未写入 NOT_IMPLEMENTED）',
  [...declaredTypes].join(','),
)

/* ─────────────────────────── 起服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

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
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
child.stdout.setEncoding('utf8')
child.stderr.setEncoding('utf8')
let buffer = ''
child.stdout.on('data', (chunk) => {
  buffer += chunk
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(line)
})
child.stderr.on('data', (chunk) => {
  for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
})

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    try {
      const response = await fetch(`${BASE}api/workspaces`, { signal: AbortSignal.timeout(1500) })
      if (response.ok) return
    } catch {
      // 还没起来。
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

/* ─────────────────────────── 浏览器小工具 ─────────────────────────── */

let browser = null
let exitCode = 0
const allConsoleErrors = []
const allPageErrors = []

async function shot(page, name) {
  await page.waitForTimeout(350)
  await page.screenshot({ path: resolve(HERE, name) })
  note(`截图 ${name}`)
}

async function loadPage(context, workspace) {
  const page = await context.newPage()
  page.on('console', (message) => {
    if (message.type() === 'error') allConsoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => allPageErrors.push(String(error)))
  await page.goto(`${BASE}?workspace=${encodeURIComponent(workspace)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 120_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { state: 'visible', timeout: 120_000 })
  await page.waitForSelector('.bio-status-item[data-command="struct.analysis.status"]', {
    timeout: 120_000,
  })
  await wait(1500)
  return page
}

const badgeOf = async (page, groupKey) => {
  const header = page.locator(`[data-group-header="${groupKey}"]`).first()
  if ((await header.count()) === 0) return ''
  return (await header.locator('.bio-tree-row-badge').textContent()) ?? ''
}

const activeTab = (page) =>
  page.evaluate(() => document.querySelector('.bio-shell-ribbon-tab.is-active')?.dataset?.tab ?? '')

const caseStatus = async (page, name) => {
  const node = page.locator(`.bio-case-node[data-case-name="${name}"]`).first()
  if ((await node.count()) === 0) return ''
  return (await node.locator('.bio-case-status').textContent()) ?? ''
}

/** 右键工况 → 「运行此工况」（面板会随 SSE 重绘，按失败重试）。 */
async function runCase(page, name) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const row = page.locator(`.bio-case-node[data-case-name="${name}"]`).first()
      await row.waitFor({ state: 'visible', timeout: 5000 })
      await row.scrollIntoViewIfNeeded({ timeout: 3000 })
      await row.click({ button: 'right', timeout: 3000 })
      const button = page.locator('.bio-case-run').first()
      await button.waitFor({ state: 'visible', timeout: 3000 })
      await button.click({ timeout: 3000 })
      return
    } catch {
      await wait(500)
    }
  }
  throw new Error(`找不到工况「${name}」的运行入口`)
}

async function solveCase(page, name, timeoutMs = 120_000) {
  await runCase(page, name)
  await waitUntil(
    async () => (await caseStatus(page, name)).includes('已完成'),
    `工况「${name}」求解完成`,
    timeoutMs,
  )
  await waitUntil(async () => (await activeTab(page)) === 'result', '切到「结果」页', 30_000)
}

const resultsText = async (page) =>
  (await page.locator('.bio-results').first().textContent().catch(() => '')) ?? ''

/**
 * 把右栏拖宽（曲线截图用）：右栏默认约 285px，时程曲线会被压得很窄。
 * 拖 `.bio-splitter-right` 向左 350px，曲线宽度约 430px，坐标轴刻度可读。
 */
async function widenRightPanel(page, delta = 350) {
  const splitter = page.locator('.bio-splitter-right').first()
  if ((await splitter.count()) === 0) return
  const box = await splitter.boundingBox()
  if (box === null) return
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - delta, box.y + box.height / 2, { steps: 10 })
  await page.mouse.up()
  await wait(300)
}

try {
  await waitForServer(180_000)
  note(`演示服务已启动：${BASE}`)

  /* ───────── 1. HTTP：工作区发现 + 模型计数 ───────── */
  const workspaces = await getJson('api/workspaces')
  const names = (workspaces.json?.workspaces ?? []).map((workspace) => workspace.name)
  expect(workspaces.status === 200, '/api/workspaces 可读', String(workspaces.status))
  for (const name of ['三层框架示例', '三层框架示例（几何非线性）', '三层框架示例（三阶段施工）']) {
    expect(names.includes(name), `工作区列表包含「${name}」`)
  }

  const mainState = await getJson(`api/state?workspace=${encodeURIComponent(WORKSPACE)}`)
  const mainProject = mainState.json?.projectDocument
  expect(mainState.status === 200 && mainProject !== undefined, '主工作区 /api/state 可读')
  expect(mainProject?.members?.length === 75, '主工作区 75 构件', String(mainProject?.members?.length))
  expect(mainProject?.supports?.length === 9, '主工作区 9 支座', String(mainProject?.supports?.length))
  expect(mainProject?.groups?.length === 3, '主工作区 3 编组', String(mainProject?.groups?.length))

  /* ───────── 2. HTTP：逐类工况求解（真实结果数值）───────── */
  const solve = (workspace, caseName) =>
    postJson('/api/solve', caseName === undefined ? { workspace } : { workspace, caseName })
  const caseOf = (response, name) =>
    (response.json?.cases ?? []).find((item) => item.name === name)

  const dead = await solve(WORKSPACE, '恒载')
  const deadCase = caseOf(dead, '恒载')
  const deadUz = (deadCase?.displacements ?? []).filter((_value, index) => index % 6 === 2)
  const deadUzMax = deadUz.reduce((max, value) => Math.max(max, Math.abs(value)), 0) * 1000
  const reactionSum =
    (deadCase?.reactions ?? [])
      .filter((_value, index) => index % 6 === 2)
      .reduce((sum, value) => sum + value, 0) / 1000
  expect(dead.status === 200 && dead.json?.statuses?.['恒载'] === 'finished', '恒载 linear-static 求解完成', String(dead.status))
  expect(Math.abs(deadUzMax - 0.933618) < 0.01, '恒载最大竖向位移 ≈ 0.9336 mm', `${deadUzMax.toFixed(6)} mm`)
  expect(Math.abs(reactionSum - 4979.9) < 20, '恒载竖向反力合计 ≈ 4979.9 kN', `${reactionSum.toFixed(1)} kN`)

  const live = await solve(WORKSPACE, '活载')
  const liveCase = caseOf(live, '活载')
  const liveUzMax =
    (liveCase?.displacements ?? [])
      .filter((_value, index) => index % 6 === 2)
      .reduce((max, value) => Math.max(max, Math.abs(value)), 0) * 1000
  expect(live.json?.statuses?.['活载'] === 'finished', '活载 linear-static 求解完成')
  expect(Math.abs(liveUzMax - 0.177879) < 0.005, '活载最大竖向位移 ≈ 0.1779 mm', `${liveUzMax.toFixed(6)} mm`)

  const modal = await solve(WORKSPACE, '模态')
  const frequencies = modal.json?.modal?.frequencies ?? []
  expect(modal.json?.statuses?.['模态'] === 'finished', '模态求解完成')
  expect(frequencies.length === 6, '模态 6 阶', String(frequencies.length))
  expect(Math.abs(frequencies[0] - 4.11491) < 0.001, '模态 1 阶 ≈ 4.1149 Hz', String(frequencies[0]))
  expect(Math.abs(frequencies[2] - 4.56082) < 0.001, '模态 3 阶 ≈ 4.5608 Hz', String(frequencies[2]))
  expect(Math.abs(frequencies[5] - 12.76695) < 0.001, '模态 6 阶 ≈ 12.767 Hz', String(frequencies[5]))
  expect(modal.json?.modal?.converged === true, '模态特征值迭代收敛')

  const timeHistory = await solve(WORKSPACE, '时程')
  const th = timeHistory.json?.timeHistories?.['时程']
  const peak = th?.peak?.displacements ?? []
  const peakUx = peak.filter((_value, index) => index % 6 === 0).reduce((max, value) => Math.max(max, Math.abs(value)), 0) * 1000
  expect(timeHistory.json?.statuses?.['时程'] === 'finished', '时程求解完成')
  expect(th?.dt === 0.01 && th?.steps === 500, '时程 dt=0.01 s、steps=500', `${String(th?.dt)}/${String(th?.steps)}`)
  expect(
    (th?.displacements?.length ?? 0) === 501 &&
      (th?.displacements?.[0]?.length ?? 0) ===
        (timeHistory.json?.nodes?.length ?? 0) * (timeHistory.json?.dofs ?? 0),
    '时程历史 501 帧，每帧 = 全模型自由度',
    `${String(th?.displacements?.length)} 帧 × ${String(th?.displacements?.[0]?.length)}`,
  )
  expect(Math.abs(peakUx - 3.55231) < 0.02, '时程 UX 峰值 ≈ 3.552 mm', `${peakUx.toFixed(5)} mm`)
  expect(th?.groundMotion?.dof === 'UX' && th?.groundMotion?.kind === 'trig', '时程地面运动 UX / trig')

  const buckling = await solve(WORKSPACE, '屈曲')
  const factor = buckling.json?.buckling?.factors?.[0]
  expect(buckling.json?.statuses?.['屈曲'] === 'finished', '屈曲求解完成')
  expect(Math.abs(factor - 449.927) < 0.5, '屈曲 1 阶因子 ≈ 449.93（相对无自重参考荷载）', String(factor))

  const spectrum = await solve(WORKSPACE, '反应谱')
  expect(spectrum.json?.statuses?.['反应谱'] === 'finished', '反应谱求解完成（服务端 statuses）')
  expect(spectrum.json?.statuses?.['模态'] === 'finished', '反应谱自动先解前置模态')
  expect((spectrum.json?.modal?.frequencies ?? []).length === 6, '反应谱响应的模态前置结果可用')
  expect(
    spectrum.json?.responseSpectrum === undefined,
    '反应谱结果不随 HTTP 契约下发（宿主/结果契约缺口，已文档标注）',
  )

  const nonlinear = await solve(NONLINEAR_WORKSPACE, '几何非线性')
  const nonlinearCase = caseOf(nonlinear, '几何非线性')
  const nonlinearUz =
    (nonlinearCase?.displacements ?? [])
      .filter((_value, index) => index % 6 === 2)
      .reduce((max, value) => Math.max(max, Math.abs(value)), 0) * 1000
  expect(nonlinear.status === 200 && nonlinear.json?.statuses?.['几何非线性'] === 'finished', '几何非线性求解完成')
  expect(
    Math.abs(nonlinearUz - 0.621149) < 0.01,
    '几何非线性最大竖向位移 ≈ 0.6211 mm',
    `${nonlinearUz.toFixed(6)} mm`,
  )
  expect((nonlinear.json?.elapsedMs ?? 1e9) < 15_000, '几何非线性耗时 < 15 s', `${nonlinear.json?.elapsedMs} ms`)

  const stagedLinear = await solve(STAGED_WORKSPACE, '恒载')
  expect(stagedLinear.json?.statuses?.['恒载'] === 'finished', '三阶段工作区的一次成型恒载可解')
  const stagedCase = await solve(STAGED_WORKSPACE, '三阶段施工')
  expect(stagedCase.status === 422, '三阶段施工走单工况入口 → 422', String(stagedCase.status))
  expect(
    (stagedCase.json?.error?.message ?? '').includes('solveStaged'),
    '三阶段施工的 422 原因点名 solveStaged（可操作）',
    (stagedCase.json?.error?.message ?? '').slice(0, 120),
  )
  const stagedAll = await postJson('/api/solve/staged', { workspace: STAGED_WORKSPACE })
  expect(stagedAll.status === 200, '逐阶段求解端点 → 200', String(stagedAll.status))
  expect((stagedAll.json?.stages ?? []).length === 3, '逐阶段响应带 3 个阶段名')
  expect(
    (stagedAll.json?.cases ?? []).length === 3,
    '逐阶段响应按阶段给出 3 条累计结果工况',
    (stagedAll.json?.cases ?? []).map((item) => item.name).join('、'),
  )

  /* ───────── 3. HTTP：一次求解全部工况 + 4 条组合 ───────── */
  const full = await solve(WORKSPACE)
  const statuses = full.json?.statuses ?? {}
  const combinationResults = (full.json?.cases ?? []).filter((item) => item.name.startsWith('组合'))
  expect(full.status === 200, '主样本一次求解全部工况 → 200', String(full.status))
  expect(
    mainDoc.loadCases.every((loadCase) => statuses[loadCase.name] === 'finished'),
    '一次求解：10 条工况全部 finished',
    JSON.stringify(Object.fromEntries(mainDoc.loadCases.map((loadCase) => [loadCase.name, statuses[loadCase.name]]))),
  )
  expect(combinationResults.length === 4, '一次求解产出 4 条组合结果', String(combinationResults.length))
  expect(
    combinationResults.every((item) => (item.displacements ?? []).length === 216),
    '组合结果位移长度 216（36 结点 × 6 自由度）',
  )
  expect(Object.keys(full.json?.problems ?? {}).length === 0, '一次求解无 problems')
  expect((full.json?.elapsedMs ?? 1e9) < 10_000, '一次求解全部工况耗时 < 10 s', `${full.json?.elapsedMs} ms`)
  note(
    `一次求解耗时 ${String(full.json?.elapsedMs)} ms；组合：` +
      combinationResults.map((item) => item.name).join('、'),
  )

  /* ───────── 4. 浏览器：主工作区 ───────── */
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })

  note('── 主工作区：树 / 工况树 / 逐类求解 ──')
  const page = await loadPage(context, WORKSPACE)
  await widenRightPanel(page)
  expect((await badgeOf(page, 'members')) === '63', '模型树「框架」= 63（27 柱 + 36 梁）', await badgeOf(page, 'members'))
  expect((await badgeOf(page, 'slabs')) === '12', '模型树「面」= 12（120mm 壳板）', await badgeOf(page, 'slabs'))
  expect((await badgeOf(page, 'supports')) === '9', '模型树「支座」= 9', await badgeOf(page, 'supports'))
  expect((await badgeOf(page, 'nodes')) === '36', '模型树「节点」= 36', await badgeOf(page, 'nodes'))
  const groupsBadge = await badgeOf(page, 'groups')
  expect(groupsBadge.includes('3'), '模型树「编组」= 3 个', groupsBadge)

  await page.locator('[data-group-header="groups"]').first().click()
  await wait(400)
  const treeLabels = await page.locator('.bio-tree-row-label').allTextContents()
  expect(
    treeLabels.includes('1F') && treeLabels.includes('2F') && treeLabels.includes('3F'),
    '模型树展开后出现 1F / 2F / 3F 三个楼层编组',
    treeLabels.filter((label) => /^[123]F$/.test(label)).join(','),
  )

  const caseNodes = page.locator('.bio-case-node')
  expect((await page.locator('.bio-case-node[data-kind="case"]').count()) === 10, '工况树 10 条工况')
  expect(
    (await page.locator('.bio-case-node[data-kind="combination"]').count()) === 4,
    '工况树 4 条组合',
  )
  const caseTypes = await page.locator('.bio-case-node[data-kind="case"] .bio-case-type').allTextContents()
  expect(caseTypes.filter((text) => text === '线性静力').length === 6, '工况树：6 条线性静力', JSON.stringify(caseTypes))
  expect(caseTypes.includes('模态') && caseTypes.includes('反应谱'), '工况树：模态 + 反应谱')
  expect(caseTypes.includes('屈曲') && caseTypes.includes('时程'), '工况树：屈曲 + 时程')
  await shot(page, 'p145-01-main-tree.png')

  await solveCase(page, '恒载')
  const deadText = await resultsText(page)
  expect(deadText.includes('0.933618 mm'), '结果面板：恒载最大竖向位移 0.933618 mm', deadText.slice(0, 120))
  expect(deadText.includes('工况「恒载」'), '结果面板标明只求解工况「恒载」')
  await shot(page, 'p145-02-dead-result.png')

  await solveCase(page, '模态')
  const modalText = await resultsText(page)
  expect(modalText.includes('自振模态'), '结果面板：模态频率表出现')
  expect(modalText.includes('4.11'), '结果面板：1 阶频率 4.11 Hz', modalText.slice(0, 160))
  await page.locator('.bio-result-analysis.kind-modal').first().scrollIntoViewIfNeeded().catch(() => {})
  await wait(500)
  await shot(page, 'p145-03-modal.png')

  await solveCase(page, '时程')
  await waitUntil(
    async () => (await page.locator('.bio-result-analysis.kind-time-history').count()) > 0,
    '时程结果面板（含曲线）出现',
    60_000,
  )
  const timeHistoryText = await resultsText(page)
  const canvasCount = await page.locator('canvas').count()
  expect(timeHistoryText.includes('时程结果'), '结果面板：时程结果区出现')
  expect(timeHistoryText.includes('dt = 0.01 s，steps = 500'), '结果面板：dt=0.01 / steps=500')
  expect(timeHistoryText.includes('峰值表'), '结果面板：峰值表出现')
  expect(canvasCount >= 2, '时程曲线 canvas 已渲染（视口 canvas + 曲线 canvas）', String(canvasCount))
  // 曲线在峰值表下方；把它滚进视口再截图，否则只截到峰值表。
  await page
    .locator('.bio-result-analysis.kind-time-history canvas')
    .first()
    .scrollIntoViewIfNeeded()
    .catch(() => {})
  // 视口的结果刷新晚于右栏：多等一下，避免截到"暂无结果"的过渡提示。
  await wait(1200)
  await shot(page, 'p145-04-time-history.png')

  await solveCase(page, '屈曲')
  const bucklingText = await resultsText(page)
  expect(bucklingText.includes('弹性屈曲'), '结果面板：屈曲结果区出现')
  expect(/450|449\.9/.test(bucklingText), '结果面板：屈曲因子约 450', bucklingText.slice(0, 160))
  await page.locator('.bio-result-analysis.kind-buckling').first().scrollIntoViewIfNeeded().catch(() => {})
  await wait(500)
  await shot(page, 'p145-05-buckling.png')

  await solveCase(page, '反应谱')
  const spectrumText = await resultsText(page)
  expect((await caseStatus(page, '反应谱')).includes('已完成'), '工况树：反应谱状态已完成')
  expect(spectrumText.includes('自振模态'), '反应谱求解后结果面板显示前置于模态的振型结果')
  note('反应谱：服务端完成，但结果面板只能显示前置模态（无谱结果视图，见文档已知限制 4）')
  await page.locator('.bio-result-analysis.kind-modal').first().scrollIntoViewIfNeeded().catch(() => {})
  await wait(500)
  await shot(page, 'p145-06-response-spectrum.png')

  /* ───────── 5. 浏览器：几何非线性 ───────── */
  note('── 几何非线性工作区 ──')
  const nonlinearPage = await loadPage(context, NONLINEAR_WORKSPACE)
  expect((await badgeOf(nonlinearPage, 'slabs')) === '12', '几何非线性：模型树「面」= 12')
  await solveCase(nonlinearPage, '几何非线性')
  const nonlinearText = await resultsText(nonlinearPage)
  expect(nonlinearText.includes('0.621149 mm'), '几何非线性结果：0.621149 mm', nonlinearText.slice(0, 160))
  await shot(nonlinearPage, 'p145-07-nonlinear.png')

  /* ───────── 6. 浏览器：三阶段施工 ───────── */
  note('── 三阶段施工工作区 ──')
  const stagedPage = await loadPage(context, STAGED_WORKSPACE)
  expect((await badgeOf(stagedPage, 'stages')) === '3 个阶段', '三阶段：模型树「施工阶段」= 3 个阶段')
  expect((await badgeOf(stagedPage, 'slabs')) === '12', '三阶段：模型树「面」= 12 块虚面')
  expect((await badgeOf(stagedPage, 'members')) === '63', '三阶段：模型树「框架」= 63')
  const stagedTypes = await stagedPage.locator('.bio-case-node[data-kind="case"] .bio-case-type').allTextContents()
  expect(stagedTypes.includes('施工阶段'), '三阶段：工况树出现「施工阶段」类型', JSON.stringify(stagedTypes))
  await stagedPage.locator('[data-group-header="stages"]').first().click()
  await wait(400)
  const stageLabels = await stagedPage.locator('.bio-tree-row-label').allTextContents()
  expect(
    stageLabels.filter((label) => /第 [123] 阶段/.test(label)).length === 3,
    '三阶段：树里展开出 3 个阶段',
    stageLabels.filter((label) => /第 [123] 阶段/.test(label)).join('；'),
  )
  await shot(stagedPage, 'p145-08-staged-tree.png')

  await stagedPage.locator('.bio-shell-ribbon-tab[data-tab="analysis"]').first().click()
  await wait(300)
  await stagedPage.locator('[data-command="struct.analysis.solve-staged"]').first().click({ force: true })
  await waitUntil(
    async () => (await activeTab(stagedPage)) === 'result',
    '逐阶段求解切到「结果」页',
    120_000,
  )
  await waitUntil(
    async () => (await stagedPage.locator('.bio-solve-dialog').count()) === 0,
    '逐阶段求解收尾关闭对话框',
    60_000,
  )
  const stagedToasts = await stagedPage.locator('.bio-toast, .bio-vtoast').allTextContents()
  expect(
    !stagedToasts.some((text) => /runStaged|没有提供逐阶段/.test(text)),
    '逐阶段：不再报宿主缺入口',
    stagedToasts.join(' | ').slice(0, 160),
  )
  await stagedPage.locator('[data-command="struct.result.case"]').first().click({ force: true })
  await wait(400)
  const stagedOptions = await stagedPage.locator('[role="option"]').allInnerTexts()
  expect(
    stagedOptions.filter((label) => label.includes('阶段')).length === 3,
    '逐阶段：结果工况下拉出现 3 个阶段项',
    stagedOptions.join(' | ').slice(0, 200),
  )
  await stagedPage.keyboard.press('Escape')
  await shot(stagedPage, 'p145-09-staged-result.png')

  /* ───────── 7. 控制台 ───────── */
  expect(allConsoleErrors.length === 0, '控制台 0 条 error', allConsoleErrors.join(' | ').slice(0, 400))
  expect(allPageErrors.length === 0, '页面 0 条未捕获异常', allPageErrors.join(' | ').slice(0, 400))
} catch (error) {
  exitCode = 1
  note(`✗ 验收脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 浏览器可能已崩。
  }
  if (child.exitCode === null) {
    child.kill('SIGTERM')
    const exited = await Promise.race([
      new Promise((resolveWait) => child.once('exit', () => resolveWait(true))),
      wait(8000).then(() => false),
    ])
    if (!exited) child.kill('SIGKILL')
  }
}

const failed = checks.filter((check) => check.pass !== true)
note('\n── 服务端日志（尾部 20 行）──')
for (const line of serverLines.slice(-20)) note(`  ${line}`)
const passCount = checks.filter((check) => check.pass === true).length
note(`\n检查项 ${checks.length}：PASS ${passCount}，FAIL ${checks.length - passCount}`)
note('截图：p145-01…09')
if (failed.length > 0) {
  note('失败项：')
  for (const check of failed) note(`  - ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  exitCode = 1
}
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
note(`日志：${LOG_PATH}`)
process.exit(exitCode)
