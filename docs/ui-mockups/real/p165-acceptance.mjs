/**
 * P165 真机验收：右栏属性面板三标签（几何 / 物理 / 荷载）+ 表格 + 多选交集。
 *
 * 夹具 `examples/bio-demo-web/examples/three-story-frame.project.json`（三层框架；
 * 构件 #5 的 j 端在风X/风Y/温度样式里各有真实荷载）。
 *
 * 覆盖：
 *  ① 三标签存在且顺序固定，默认「几何」；内容为语义表格（表头「属性 / 值」）；
 *  ② 构件 #5：几何显示截面尺寸；物理显示材料 E；荷载显示风X/风Y/温度的**真实**
 *     荷载（带端部），不是空态；
 *  ③ 选中结点：标签仍在，荷载页按结点坐标锚点更新；
 *  ④ 先切到物理 / 荷载再换选中：当前标签保持；
 *  ⑤ Left / Right 方向键切换标签；
 *  ⑥ 截面 / 材料 / 分组没有荷载目标时显示明确空态，不捏造行；
 *  ⑦ 多选构件 [5, 6]：几何 / 物理严格取交集，值不同显示「多种」；荷载页是并集
 *     并带构件号；
 *  ⑧ 四张截图（p165-01-geometry / 02-physical / 03-loads / 04-multi-selection）；
 *  ⑨ 浏览器 console / pageerror 0 error。
 *
 * 端口 5227（`BIO_P165_PORT` 可覆盖），数据 / 工作区在 `/tmp/p165-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p165-acceptance.mjs
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { deriveNodes } from '../../../packages/bio-plugin-struct-workbench/client/nodes.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const PORT = Number(process.env.BIO_P165_PORT ?? 5227)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p165-data'
const WORKSPACE_DIR = '/tmp/p165-workspace'
const WORKSPACE_NAME = '三层框架示例'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const LOG_PATH = resolve(HERE, 'p165-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true, detail })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

let child = null
let browser = null
let exitCode = 0
const serverLines = []
let buffer = ''

function wire(proc) {
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}

async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error(`服务 180s 内未启动（端口 ${PORT}）`)
}

async function stopServer() {
  const proc = child
  child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      done()
    }
    proc.once('exit', finish)
    try {
      proc.kill('SIGTERM')
    } catch {
      finish()
      return
    }
    setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 已经退出。
      }
      finish()
    }, 5000)
  })
}

async function waitUntil(predicate, label, timeout = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await wait(120)
  }
  throw new Error(`等待超时：${label}`)
}

/* ─────────────────────────── 浏览器辅助 ─────────────────────────── */

const TAB = (page, name) =>
  page.locator(`.bio-properties [role="tab"][data-tab="${name}"]`).first()

async function tabLabels(page) {
  return page.locator('.bio-properties [role="tab"]').evaluateAll((nodes) =>
    nodes.map((node) => ({
      tab: node.dataset.tab ?? '',
      label: (node.textContent ?? '').trim(),
      selected: node.getAttribute('aria-selected') === 'true',
    })),
  )
}

async function activeTab(page) {
  return page
    .locator('.bio-properties [role="tab"][aria-selected="true"]')
    .first()
    .getAttribute('data-tab')
}

const panelText = (page) => page.locator('.bio-properties').first().innerText()

async function clickTab(page, name) {
  await TAB(page, name).click()
  await waitUntil(async () => (await activeTab(page)) === name, `切到 ${name} 标签`, 10_000)
  await wait(150)
}

async function select(page, detail) {
  await page.evaluate((payload) => {
    window.dispatchEvent(new CustomEvent('bio:struct-selection-changed', { detail: payload }))
  }, detail)
  await wait(350)
}

/** 直接走 store 选中非几何实体（截面 / 材料 / 分组）。 */
async function selectEntity(page, selection) {
  await page.evaluate(async (value) => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.select(value)
  }, selection)
  await wait(350)
}

function tableTexts(page) {
  return page.locator('.bio-properties-table').evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
  )
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

try {
  // 端口占用时不要连到旧服务：直接给出可操作的原因。
  try {
    const probe = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(800) })
    if (probe.ok) throw new Error(`端口 ${PORT} 已被占用，先停掉旧服务再复跑 p165。`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('已被占用')) throw error
  }

  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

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
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))

  await page.goto(`${BASE}?workspace=portal-frame`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1200)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 60_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)
  await page.waitForSelector('.bio-properties', { timeout: 60_000 })

  /* ── ① 三标签 + 默认几何 + 表格 ── */
  const labels = await tabLabels(page)
  expect(
    labels.length === 3 &&
      labels.map((item) => item.tab).join(',') === 'geometry,physical,loads' &&
      labels.map((item) => item.label).join(',') === '几何,物理,荷载',
    '顶部恰好三个标签，顺序几何 / 物理 / 荷载',
    JSON.stringify(labels),
  )
  expect(labels[0]?.selected === true, '默认选中「几何」', JSON.stringify(labels))

  /* ── ② 构件 #5：几何 / 物理 / 荷载 ── */
  await select(page, { members: [5], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #5'), '属性面板切到构件 #5')
  const geometryText = await panelText(page)
  const geometryTables = await tableTexts(page)
  expect(
    geometryTables.length > 0 && geometryTables[0].includes('属性') && geometryTables[0].includes('值'),
    '几何页是语义表格，表头「属性 / 值」',
    geometryTables[0]?.slice(0, 120) ?? '',
  )
  expect(
    geometryText.includes('竖向框架 500×500') && geometryText.includes('宽 500 mm × 高 500 mm'),
    '几何页显示构件 #5 的截面与尺寸',
    geometryText.replace(/\s+/g, ' ').slice(0, 180),
  )
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-01-geometry.png'),
  })
  note('截图 p165-01-geometry.png')

  await clickTab(page, 'physical')
  const physicalText = await panelText(page)
  expect(
    physicalText.includes('C30') && physicalText.includes('弹性模量') && physicalText.includes('3e7 kN/m²'),
    '物理页显示材料与弹性模量 E',
    physicalText.replace(/\s+/g, ' ').slice(0, 180),
  )
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-02-physical.png'),
  })
  note('截图 p165-02-physical.png')

  await clickTab(page, 'loads')
  const loadsText = await panelText(page)
  expect(
    loadsText.includes('风X') && loadsText.includes('FX 4 kN') && loadsText.includes('终点 j'),
    '荷载页显示构件 #5 的真实节点荷载（风X · j 端）',
    loadsText.replace(/\s+/g, ' ').slice(0, 220),
  )
  expect(
    loadsText.includes('风Y') && loadsText.includes('温度荷载') && loadsText.includes('均匀 ΔT 20 °C'),
    '荷载页同时显示风Y 与温度荷载',
    loadsText.replace(/\s+/g, ' ').slice(0, 260),
  )
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-03-loads.png'),
  })
  note('截图 p165-03-loads.png')

  /* ── ③ 结点：标签仍在，荷载按坐标锚点更新 ── */
  const project = JSON.parse(readFileSync(PROJECT_SRC, 'utf8'))
  const member5 = project.members.find((member) => member.id === 5)
  const anchor = member5.points[member5.points.length - 1]
  const node = deriveNodes(project).nodes.find((item) =>
    item.point.every((value, index) => Math.abs(value - anchor[index]) < 1e-6),
  )
  expect(node !== undefined, '夹具里能找到构件 #5 j 端的派生结点', JSON.stringify(anchor))
  await select(page, { members: [], nodes: [node.id], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes(`节点 #${node.id}`), '属性面板切到结点')
  expect((await tabLabels(page)).length === 3, '结点选中后三标签仍在')
  await clickTab(page, 'loads')
  const nodeLoads = await panelText(page)
  expect(
    nodeLoads.includes('风X') &&
      nodeLoads.includes('FX 4 kN') &&
      nodeLoads.includes('构件 #5') &&
      nodeLoads.includes('终点 j'),
    '结点荷载页显示锚在该结点的荷载（构件 #5 · j 端）',
    nodeLoads.replace(/\s+/g, ' ').slice(0, 220),
  )

  /* ── ④ 切标签后换选中：标签保持 ── */
  await clickTab(page, 'physical')
  await select(page, { members: [6], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #6'), '属性面板切到构件 #6')
  expect((await activeTab(page)) === 'physical', '换选中后仍停在「物理」')
  await clickTab(page, 'loads')
  await select(page, { members: [7], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #7'), '属性面板切到构件 #7')
  expect((await activeTab(page)) === 'loads', '换选中后仍停在「荷载」')

  /* ── ⑤ 方向键 ── */
  await clickTab(page, 'geometry')
  await TAB(page, 'geometry').focus()
  await page.keyboard.press('ArrowRight')
  await waitUntil(async () => (await activeTab(page)) === 'physical', 'ArrowRight 切到物理')
  await page.keyboard.press('ArrowLeft')
  await waitUntil(async () => (await activeTab(page)) === 'geometry', 'ArrowLeft 切回几何')
  expect(true, 'Left / Right 方向键切换标签')

  /* ── ⑥ 截面 / 材料 / 分组：明确空态，不编造荷载 ── */
  for (const [name, selection] of [
    ['截面', { kind: 'section', id: 1 }],
    ['材料', { kind: 'material', id: 3 }],
    ['分组', { kind: 'group', id: 90 }],
  ]) {
    await selectEntity(page, selection)
    await clickTab(page, 'loads')
    const text = await panelText(page)
    expect(
      text.includes('当前选择没有可显示的荷载') &&
        text.includes('荷载在「荷载」页编辑') &&
        !text.includes('FX 4 kN'),
      `${name}选中时荷载页是明确空态，不显示别的构件的荷载`,
      text.replace(/\s+/g, ' ').slice(0, 180),
    )
  }

  /* ── ⑦ 多选：交集 + 「多种」；荷载并集带构件号 ── */
  await clickTab(page, 'geometry')
  await select(page, { members: [5, 6], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('已选 2 个'), '属性面板切到多选摘要')
  const multiText = await panelText(page)
  expect(
    multiText.includes('多种'),
    '多选几何表取交集，值不同显示「多种」',
    multiText.replace(/\s+/g, ' ').slice(0, 220),
  )
  expect(
    !multiText.includes('单元类型') && !multiText.includes('顶点'),
    '多选几何表不出现某个实体独有的属性',
  )
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-04-multi-selection.png'),
  })
  note('截图 p165-04-multi-selection.png')

  await clickTab(page, 'loads')
  const multiLoads = await panelText(page)
  expect(
    multiLoads.includes('构件 #5') && multiLoads.includes('构件 #6'),
    '多选荷载页是并集，每行带构件号',
    multiLoads.replace(/\s+/g, ' ').slice(0, 260),
  )

  /* ── ⑧ 控制台 0 非预期 error ── */
  expect(errors.length === 0, '浏览器 console / pageerror 0 error', errors.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不影响结论。
  }
  browser = null
  await stopServer().catch(() => {})
  try {
    rmSync(DATA_DIR, { recursive: true, force: true })
    rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  } catch {
    // 清理失败不改变验收结论。
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
note(`\nP165 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P165 验收日志（属性面板三标签 + 表格 + 多选交集）',
    '',
    ...log,
    '',
    '## 检查清单',
    ...checks.map(
      (check) =>
        `- [${check.pass ? 'x' : ' '}] ${check.label}${check.detail ? `：${check.detail}` : ''}`,
    ),
    '',
  ].join('\n'),
  'utf8',
)
if (failed > 0) exitCode = 1
process.exitCode = exitCode
