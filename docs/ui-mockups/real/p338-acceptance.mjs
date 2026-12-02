/**
 * P338 真机验收：属性面板几何 / 物理 / 荷载三块同时可见（无标签页）。
 *
 * 夹具 `examples/bio-demo-web/examples/three-story-frame.project.json`（三层框架；
 * 构件 #5 的 j 端在风X/风Y/温度样式里各有真实荷载）。
 *
 * 覆盖（≥30 断言）：
 *  ① 三块从上到下 geometry / physical / loads，标题「几何 / 物理 / 荷载」；
 *     无 .bio-properties-tab / tablist / tab / tabpanel，无重复 id；
 *  ② 三块各一张属性表，表头「属性 / 值」，三张表宽度一致；
 *  ③ 构件 #5：几何内容、物理材料 E、荷载明细同时可读；
 *  ④ 右栏内部纵向滚动正常（内容超出时能滚）；
 *  ⑤ 几何块 β 行仍是真输入框：提交成功、焦点回落、一次 undo 回原值；
 *     空值被行内校验拦下（role=alert / aria-invalid，零写入）；
 *  ⑥ 材料选中：荷载块明确空态，几何 / 物理块仍在且有空块标题；
 *  ⑦ 浏览器 console / pageerror 0 error。
 *
 * 端口 5238（`BIO_P338_PORT` 可覆盖），数据 / 工作区在 `/tmp/p338-*`。
 * 运行前先 `pnpm run build`；脚本自起服务、自清理。
 *
 * 用法（仓库根）：node docs/ui-mockups/real/p338-acceptance.mjs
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
const PORT = Number(process.env.BIO_P338_PORT ?? 5238)
const BASE = `http://127.0.0.1:${PORT}/`
const DATA_DIR = '/tmp/p338-data'
const WORKSPACE_DIR = '/tmp/p338-workspace'
const WORKSPACE_NAME = '三层框架示例'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const LOG_PATH = resolve(HERE, 'p338-verify-log.txt')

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
  try {
    const probe = await fetch(`${BASE}api/profile`, { signal: AbortSignal.timeout(800) })
    if (probe.ok) throw new Error(`端口 ${PORT} 已被占用，先停掉旧服务再复跑 p338。`)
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
  const memberRequests = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('request', (request) => {
    if (request.url().includes('/api/struct/members') && request.method() === 'POST') {
      memberRequests.push(request.url())
    }
  })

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
  // P339：项目选择在右栏「工作区」标签面板里，先切到该标签。
  await page.locator('[data-panel="bio-plugin-files.workspace"]').first().click()
  await page.waitForSelector('select.bio-workspace-select', { timeout: 30_000 })
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  await projectState.catch(() => {})
  await wait(3000)
  // P339：项目选择在「工作区」标签；选完切回属性标签，后续断言口径不变。
  await page.locator('[data-panel="struct-workbench.properties"]').first().click()
  await page.waitForSelector('.bio-properties', { timeout: 60_000 })

  /* ── ① 三块 + 无标签页 ── */
  const blockOrder = await blockNames(page)
  expect(
    blockOrder.join(',') === 'geometry,physical,loads',
    '三块从上到下固定 geometry / physical / loads',
    JSON.stringify(blockOrder),
  )
  expect(
    (await page.locator('.bio-properties-tab').count()) === 0,
    '没有 .bio-properties-tab',
  )
  expect(
    (await page.locator('.bio-properties [role="tablist"]').count()) === 0,
    '没有 role=tablist',
  )
  expect(
    (await page.locator('.bio-properties [role="tab"]').count()) === 0 &&
      (await page.locator('.bio-properties [role="tabpanel"]').count()) === 0,
    '没有 role=tab / tabpanel',
  )
  const headings = await page
    .locator('.bio-properties .bio-properties-block-title')
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? '').trim()))
  expect(
    headings.join(',') === '几何,物理,荷载',
    '三块小标题是几何 / 物理 / 荷载',
    JSON.stringify(headings),
  )
  const ids = await page
    .locator('.bio-properties [id]')
    .evaluateAll((nodes) => nodes.map((node) => node.id))
  expect(new Set(ids).size === ids.length, '三块同时可见时没有重复 id', ids.join(','))

  /* ── ② 构件 #5：三块内容与表格 ── */
  await select(page, { members: [5], nodes: [], links: [], supports: [] })
  await waitUntil(async () => (await panelText(page)).includes('构件 #5'), '属性面板切到构件 #5')
  const blocks5 = await blockTexts(page)
  expect(blocks5.length === 3, '构件 #5 三块同时存在', String(blocks5.length))
  expect(
    blocks5[0].includes('竖向框架 500×500') && blocks5[0].includes('宽 500 mm × 高 500 mm'),
    '几何块显示截面与尺寸',
    blocks5[0]?.slice(0, 180) ?? '',
  )
  expect(
    blocks5[1].includes('C30') && blocks5[1].includes('弹性模量') && blocks5[1].includes('3e7 kPa'),
    '物理块显示材料与弹性模量 E',
    blocks5[1]?.slice(0, 180) ?? '',
  )
  expect(
    blocks5[2].includes('风X') && blocks5[2].includes('FX 4 kN') && blocks5[2].includes('终点 j'),
    '荷载块显示风X · j 端真实荷载',
    blocks5[2]?.slice(0, 220) ?? '',
  )
  expect(
    blocks5[2].includes('风Y') &&
      blocks5[2].includes('温度荷载') &&
      blocks5[2].includes('均匀 ΔT 20 °C'),
    '荷载块同时显示风Y 与温度荷载',
    blocks5[2]?.slice(0, 260) ?? '',
  )
  const tableInfo = await page
    .locator('.bio-properties section[data-block]')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const table = node.querySelector('table.bio-properties-table')
        return {
          block: node.dataset.block ?? '',
          hasTable: table !== null,
          width: table === null ? 0 : Math.round(table.getBoundingClientRect().width),
          header: (table?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 80),
          rows: table === null ? 0 : table.querySelectorAll('tbody tr').length,
        }
      }),
    )
  expect(tableInfo.length === 3 && tableInfo.every((item) => item.hasTable), '三块各一张属性表')
  expect(
    tableInfo.every((item) => item.header.includes('属性') && item.header.includes('值')),
    '每张表表头仍是「属性 / 值」',
    JSON.stringify(tableInfo.map((item) => item.header)),
  )
  expect(tableInfo[0].rows >= 4, '几何表有数据行', String(tableInfo[0].rows))
  const tableWidths = [...new Set(tableInfo.map((item) => item.width))]
  expect(tableWidths.length === 1, '三张表宽度一致', JSON.stringify(tableWidths))
  const dividers = await page
    .locator('.bio-properties section[data-block]')
    .evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).borderTopWidth),
    )
  expect(dividers[0] === '0px', '第一块无上分隔线', dividers[0])
  expect(dividers.slice(1).every((width) => width !== '0px'), '后两块有分隔线', JSON.stringify(dividers))
  const boxHeights = await page
    .locator('.bio-properties section[data-block]')
    .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)))
  expect(boxHeights.every((height) => height > 0), '三块都实际可见（高度 > 0）', JSON.stringify(boxHeights))
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p338-01-three-blocks.png'),
  })
  note('截图 p338-01-three-blocks.png')

  /* ── ③ 右栏内部滚动 ── */
  const scrollInfo = await page.evaluate(() => {
    let node = document.querySelector('.bio-properties')
    while (node !== null && node !== document.body) {
      const style = getComputedStyle(node)
      if (
        node.scrollHeight > node.clientHeight + 4 &&
        (style.overflowY === 'auto' || style.overflowY === 'scroll')
      ) {
        const max = node.scrollHeight - node.clientHeight
        node.scrollTop = Math.min(120, max)
        return { className: node.className, max, top: node.scrollTop }
      }
      node = node.parentElement
    }
    return null
  })
  expect(scrollInfo !== null, '右栏存在内部滚动容器', JSON.stringify(scrollInfo))
  expect(scrollInfo !== null && scrollInfo.max > 0, '内容高度超过容器（可滚动）', String(scrollInfo?.max))
  expect(scrollInfo !== null && scrollInfo.top > 0, '写入 scrollTop 生效', String(scrollInfo?.top))
  await page.evaluate(() => {
    let node = document.querySelector('.bio-properties')
    while (node !== null && node !== document.body) {
      if (node.scrollTop > 0) {
        node.scrollTop = 0
        break
      }
      node = node.parentElement
    }
  })

  /* ── ④ 几何块编辑：β 提交 / 焦点 / 行内错误 ── */
  const beta = page.locator('.bio-properties section[data-block="geometry"] .bio-properties-beta-input')
  expect((await beta.count()) === 1, '几何块 β 行是真输入框')
  expect((await beta.getAttribute('type')) === 'number', 'β 输入框 type=number')
  const requestsBefore = memberRequests.length
  await beta.fill('15')
  const betaResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/struct/members') &&
      response.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await beta.press('Enter')
  const betaResult = await betaResponse
  expect(betaResult.status() === 200, '提交 β 返回 200', String(betaResult.status()))
  expect(memberRequests.length === requestsBefore + 1, '一次 β 编辑只发一个成员更新请求', String(memberRequests.length - requestsBefore))
  await wait(1500)
  const afterCommit = await page.evaluate(() => ({
    row: document.activeElement?.closest?.('.bio-ui-inspector-row')?.dataset?.rowId ?? null,
    value: document.activeElement?.value ?? null,
  }))
  expect(
    afterCommit.row === 'beta' && Math.abs(Number(afterCommit.value) - 15) < 1e-9,
    '提交后焦点仍在 β 行且值为 15',
    JSON.stringify(afterCommit),
  )

  const undo = await fetch(`${BASE}api/struct/undo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(undo.status === 200, '一次 undo 撤销 β 编辑', String(undo.status))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct-workbench/store.js')
    store.refresh()
  })
  await waitUntil(async () => (await beta.inputValue()) === '0', 'undo 后 β 回到 0', 20_000)
  expect((await beta.inputValue()) === '0', 'undo 后 β 回原值')

  // 空值：行内校验拦下，零写入。
  const beforeInvalid = memberRequests.length
  await beta.fill('')
  await beta.press('Enter')
  await wait(300)
  const betaRow = page.locator(
    '.bio-properties section[data-block="geometry"] .bio-ui-inspector-row[data-row-id="beta"]',
  )
  const errorText =
    (await betaRow.locator('.bio-ui-inspector-error').first().textContent().catch(() => '')) ?? ''
  expect(errorText.trim().length > 0, '空 β 显示行内错误', errorText)
  expect((await beta.getAttribute('aria-invalid')) === 'true', '错误行 aria-invalid=true')
  expect(
    (await betaRow.locator('.bio-ui-inspector-error').first().getAttribute('role')) === 'alert',
    '行内错误 role=alert',
  )
  expect(memberRequests.length === beforeInvalid, '校验失败零写请求', String(memberRequests.length - beforeInvalid))
  await beta.press('Escape')

  /* ── ⑤ 荷载空态：材料没有荷载目标，三块仍都在 ── */
  const materialNode = JSON.parse(readFileSync(PROJECT_SRC, 'utf8')).materials[0]
  expect(materialNode !== undefined, '夹具里有材料可选中')
  await selectEntity(page, { kind: 'material', id: materialNode.id })
  await waitUntil(async () => (await panelText(page)).includes('弹性模量'), '属性面板切到材料')
  const materialBlocks = await blockTexts(page)
  expect(materialBlocks.length === 3, '材料选中时三块仍都在', String(materialBlocks.length))
  expect(
    materialBlocks[2].includes('当前选择没有可显示的荷载') &&
      materialBlocks[2].includes('荷载在「荷载」页编辑'),
    '荷载块是明确空态',
    materialBlocks[2]?.slice(0, 180) ?? '',
  )
  expect(
    !materialBlocks[2].includes('FX 4 kN'),
    '荷载空态不显示别的构件的荷载',
  )
  expect(materialBlocks[1].includes('弹性模量'), '材料选中时物理块有内容')
  await page.locator('.bio-properties').first().screenshot({
    path: resolve(HERE, 'p338-02-loads-empty.png'),
  })
  note('截图 p338-02-loads-empty.png')

  /* ── ⑥ 控制台 ── */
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
note(`\nP338 验收：${passed}/${checks.length} 通过${failed === 0 ? '' : `，${failed} 失败`}`)
writeFileSync(
  LOG_PATH,
  [
    '# P338 验收日志（属性面板三块同时可见 + 无标签页 + 编辑）',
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
