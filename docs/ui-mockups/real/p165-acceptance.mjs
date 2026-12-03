/**
 * P165 / P338 真机验收：右栏属性面板的几何 / 物理 / 荷载三块（同时可见）+ 表格 + 多选交集。
 *
 * 夹具 `examples/bio-demo-web/examples/three-story-frame.project.json`（三层框架；
 * 构件 #5 的 j 端在风X/风Y/温度样式里各有真实荷载）。
 *
 * P338 起不再有「几何 / 物理 / 荷载」标签页：三块从上到下同时渲染，某块为空也
 * 保留块标题 + 空态。本脚本覆盖：
 *  ① 无 tablist / role=tab；三块（数据块名 geometry/physical/loads）同时出现；
 *  ② 构件 #5：几何块显示截面尺寸、物理块显示材料 E、荷载块显示风X/风Y/温度的
 *     **真实**荷载（带端部）——三份内容同时可读；
 *  ③ 选中结点：三块仍在，荷载块按结点坐标锚点更新；
 *  ④ 换选中后三块仍同时可见，不回到某一“标签”；
 *  ⑤ 属性面板内 0 个 role=tab / tablist（标签机制整体移除）；
 *  ⑥ 截面 / 材料 / 分组没有荷载目标时荷载块给明确空态，不捏造行；
 *  ⑦ 多选构件 [5, 6]：几何 / 物理严格取交集，值不同显示「多种」；荷载块是并集
 *     并带构件号；
 *  ⑧ 截图（p165-01-three-blocks / p165-02-multi-selection）；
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

import { documentNodesOf } from '../../../packages/bio-plugin-struct-workbench/client/nodes.js'
import { migrateV6ToV7 } from '../../../packages/bio-struct-analysis/dist/migrate-document.js'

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

const panelText = (page) => page.locator('.bio-properties').first().innerText()

function tableTexts(page) {
  return page.locator('.bio-properties-table').evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
  )
}

/** 三个属性块的数据块名（从上到下）。 */
function blockNames(page) {
  return page.locator('.bio-properties section[data-block]').evaluateAll((nodes) =>
    nodes.map((node) => node.dataset.block ?? ''),
  )
}

function blockTexts(page) {
  return page.locator('.bio-properties section[data-block]').evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
  )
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

  /* ── ① 无标签页；三块同时可见 ── */
  const blockOrder = await blockNames(page)
  expect(
    blockOrder.join(',') === 'geometry,physical,loads',
    '属性面板从上到下固定三块：几何 / 物理 / 荷载',
    JSON.stringify(blockOrder),
  )
  expect(
    (await page.locator('.bio-properties-tab').count()) === 0,
    '没有 .bio-properties-tab（标签机制已删除）',
  )
  expect(
    (await page.locator('.bio-properties [role="tablist"]').count()) === 0 &&
      (await page.locator('.bio-properties [role="tab"]').count()) === 0 &&
      (await page.locator('.bio-properties [role="tabpanel"]').count()) === 0,
    '属性面板内 0 个 tablist / tab / tabpanel',
  )
  const headings = await page
    .locator('.bio-properties .bio-properties-block-title')
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? '').trim()))
  expect(
    headings.join(',') === '几何,物理,荷载',
    '三块小标题依次是几何 / 物理 / 荷载',
    JSON.stringify(headings),
  )

  /* ── ② 构件 #5：三块内容同时可读 ── */
  await select(page, { members: [5], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #5'), '属性面板切到构件 #5')
  const panelText5 = await panelText(page)
  const blocks5 = await blockTexts(page)
  expect(blocks5.length === 3, '构件 #5 三块同时存在', String(blocks5.length))
  expect(
    blocks5[0].includes('竖向框架 500×500') && blocks5[0].includes('宽 500 mm × 高 500 mm'),
    '几何块显示构件 #5 的截面与尺寸',
    blocks5[0]?.slice(0, 180) ?? '',
  )
  expect(
    blocks5[1].includes('C30') && blocks5[1].includes('弹性模量') && blocks5[1].includes('3e7 kPa'),
    '物理块显示材料与弹性模量 E（与几何同时可见）',
    blocks5[1]?.slice(0, 180) ?? '',
  )
  expect(
    blocks5[2].includes('风X') &&
      blocks5[2].includes('FX 4 kN') &&
      blocks5[2].includes('终点 j'),
    '荷载块显示构件 #5 的真实节点荷载（风X · j 端）',
    blocks5[2]?.slice(0, 220) ?? '',
  )
  expect(
    blocks5[2].includes('风Y') &&
      blocks5[2].includes('温度荷载') &&
      blocks5[2].includes('均匀 ΔT 20 °C'),
    '荷载块同时显示风Y 与温度荷载',
    blocks5[2]?.slice(0, 260) ?? '',
  )
  const tables5 = await tableTexts(page)
  expect(tables5.length === 3, '三块各一张属性表（同一时刻可见）', String(tables5.length))
  for (const table of tables5) {
    expect(
      table.includes('属性') && table.includes('值'),
      '每张表表头仍是「属性 / 值」',
      table.slice(0, 100),
    )
  }
  expect(panelText5.includes('竖向框架 500×500'), '整面板同时包含几何内容')
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-01-three-blocks.png'),
  })
  note('截图 p165-01-three-blocks.png')

  /* ── ③ 结点：三块仍在，荷载块按坐标锚点更新 ── */
  // 夹具文件是 v6；v7 的结点视图只认 joints，所以先走产品迁移再取构件端 joint。
  const project = migrateV6ToV7(JSON.parse(readFileSync(PROJECT_SRC, 'utf8'))).document
  const member5 = project.members.find((member) => member.id === 5)
  const anchorJoint = project.joints.find(
    (joint) => joint.id === member5.joints[member5.joints.length - 1],
  )
  const anchor = anchorJoint.coords
  const node = documentNodesOf(project).nodes.find((item) =>
    item.point.every((value, index) => Math.abs(value - anchor[index]) < 1e-6),
  )
  expect(node !== undefined, '夹具里能找到构件 #5 j 端的派生结点', JSON.stringify(anchor))
  await select(page, { members: [], nodes: [node.id], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes(`节点 #${node.id}`), '属性面板切到结点')
  const nodeBlocks = await blockTexts(page)
  expect(nodeBlocks.length === 3, '结点选中后三块仍在', String(nodeBlocks.length))
  expect(
    nodeBlocks[2].includes('风X') &&
      nodeBlocks[2].includes('FX 4 kN') &&
      nodeBlocks[2].includes('构件 #5') &&
      nodeBlocks[2].includes('终点 j'),
    '结点荷载块显示锚在该结点的荷载（构件 #5 · j 端）',
    nodeBlocks[2]?.slice(0, 220) ?? '',
  )

  /* ── ④ 换选中：三块仍同时可见（不再有“当前标签”可保留） ── */
  await select(page, { members: [6], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #6'), '属性面板切到构件 #6')
  expect((await blockNames(page)).join(',') === 'geometry,physical,loads', '换选中后仍是三块')
  expect((await blockTexts(page)).length === 3, '换选中后三块内容都在')
  await select(page, { members: [7], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #7'), '属性面板切到构件 #7')
  expect((await blockNames(page)).join(',') === 'geometry,physical,loads', '再换选中仍是三块')

  /* ── ⑤ 属性面板内没有标签控件 ── */
  expect(
    (await page.locator('.bio-properties [role="tab"], .bio-properties [role="tablist"]').count()) === 0,
    '属性面板内没有标签控件（方向键切标签的历史行为已移除）',
  )

  /* ── ⑥ 截面 / 材料 / 分组：荷载块明确空态，不编造荷载 ── */
  for (const [name, selection] of [
    ['截面', { kind: 'section', id: 1 }],
    ['材料', { kind: 'material', id: 3 }],
    ['分组', { kind: 'group', id: 90 }],
  ]) {
    await selectEntity(page, selection)
    const text = await panelText(page)
    const blocks = await blockTexts(page)
    expect(blocks.length === 3, `${name}选中时三块仍在（空块不隐藏）`, String(blocks.length))
    expect(
      blocks[2].includes('当前选择没有可显示的荷载') &&
        blocks[2].includes('荷载在「荷载」页编辑') &&
        !text.includes('FX 4 kN'),
      `${name}选中时荷载块是明确空态，不显示别的构件的荷载`,
      blocks[2]?.slice(0, 180) ?? '',
    )
  }

  /* ── ⑦ 多选：几何 / 物理取交集 + 「多种」；荷载块并集带构件号 ── */
  await select(page, { members: [5, 6], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('已选 2 个'), '属性面板切到多选摘要')
  const multiBlocks = await blockTexts(page)
  expect(multiBlocks.length === 3, '多选时三块仍在')
  expect(
    multiBlocks[0].includes('多种'),
    '多选几何表取交集，值不同显示「多种」',
    multiBlocks[0]?.slice(0, 220) ?? '',
  )
  expect(
    !multiBlocks[0].includes('单元类型') && !multiBlocks[0].includes('顶点'),
    '多选几何表不出现某个实体独有的属性',
  )
  expect(
    multiBlocks[2].includes('构件 #5') && multiBlocks[2].includes('构件 #6'),
    '多选荷载块是并集，每行带构件号',
    multiBlocks[2]?.slice(0, 260) ?? '',
  )
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p165-02-multi-selection.png'),
  })
  note('截图 p165-02-multi-selection.png')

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
    '# P165 验收日志（属性面板三块同时可见 + 表格 + 多选交集）',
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
