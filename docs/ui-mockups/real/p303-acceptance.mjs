/**
 * P303 真机验收：结构定义/右栏/AI 大文档策略。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p303-acceptance.mjs
 *
 * 自起演示服务（端口 5437，隔离 /tmp/p303-*，BIO_PROFILE=struct）：
 *  ① 右栏四个标签页（属性 / 分析 / 结果 / 工作区），不是纵向堆叠；切换后选中构件仍在；
 *  ② AI 新建材料/截面后，Ribbon「定义材料/截面」对话框**不关窗**也刷新列表；
 *  ③ 荷载样式 / 工况 / 组合三个定义对话框都是左列表 + 右参数（不是小表单堆叠）；
 *  ④ AI 只加荷载样式时，视口不再出现"当前结果不在 loadCases / loadCombinations"的假警告；
 *  ⑤ AI sample / stats / query 对普通文档可用；生成 >500 构件的大文档后，
 *     struct.get_document 被拒绝并指向三个新工具，sample/stats/query 仍可用；
 *  ⑥ 0 pageerror / 0 原生 dialog。
 *
 * 断言 ≥35。日志写 p303-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P303_PORT ?? 5437)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p303-struct-data'
const WORKSPACE_DIR = '/tmp/p303-struct-workspace'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p303-verify-log.txt')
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
const callTool = async (name, args = {}) => {
  const response = await postJson('/api/tools/call', { name, arguments: args, confirmed: true })
  return response.json
}

const C30 = { id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }
const FRAME_SECTION = { id: 10, name: '300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }
const SURFACE_SECTION = { id: 11, name: '板 t=150', params: { thickness: 0.15 } }

async function seedDocument() {
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const model = {
    name: 'P303 定义/右栏/大文档验收',
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'GJ-1',
        sectionId: FRAME_SECTION.id,
        materialId: C30.id,
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    frameSections: [FRAME_SECTION],
    surfaceSections: [SURFACE_SECTION],
    materials: [C30],
    supports: [],
    patterns: [{ id: 20, name: '恒载', kind: 'dead', loads: [] }],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1 } },
    ],
  }
  return new StructModelStore(model).snapshot()
}

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'struct',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) {
      lines.push(line)
      if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
    }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    buffer += chunk
    const rows = buffer.split('\n')
    buffer = rows.pop() ?? ''
    for (const line of rows) lines.push(`[stderr] ${line}`)
  })
  return { child, lines }
}

async function waitForServer(child, lines, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (lines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（exit=${child.exitCode}）：\n${lines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动：\n${lines.join('\n')}`)
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const server = startServer()
let browser = null
let exitCode = 1
const pageErrors = []
const dialogs = []
try {
  await waitForServer(server.child, server.lines)
  note(`演示服务已启动：${BASE}`)

  const seed = await seedDocument()
  const opened = await postJson('/api/struct/open', {
    document: seed,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(opened.status === 200 && opened.json?.ok === true, '打开 P303 夹具（strict）', opened.text.slice(0, 160))

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message())
    await dialog.dismiss()
  })
  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'load', timeout: 240000 })
  await waitUntil(async () => (await page.locator('.bio-workspace-select').count()) === 1, '外壳就绪', 60000)
  await waitUntil(
    async () => (await page.locator('[data-command="struct.define.material"]').count()) >= 1,
    '结构定义命令注册',
    60000,
  )
  await wait(800)

  const activateTab = async (tab) => {
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
    if ((await handle.count()) > 0) {
      await handle.click()
      await wait(250)
    }
  }
  const clickCommand = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click()
    await wait(400)
  }
  const closeDialog = async (selector) => {
    const button = page.locator(selector).first()
    if ((await button.count()) > 0) await button.click()
    await wait(250)
  }

  await activateTab('define')
  await page.screenshot({ path: resolve(HERE, 'p303-define.png') })

  /* ── 1. 右栏四标签页 ─────────────────────────────────────── */
  const rightSlot = page.locator('.bio-slot-right').first()
  const tabTexts = await rightSlot.locator('.bio-tab').allTextContents()
  expect(tabTexts.length >= 4, '右栏至少四个标签页', tabTexts.join(' / '))
  expect(
    tabTexts[0] === '属性' && tabTexts[1] === '分析' && tabTexts[2] === '结果' && tabTexts.includes('工作区'),
    '右栏基础标签：属性 / 分析 / 结果 / 工作区（插件页签可追加在后）',
    tabTexts.join(' / '),
  )
  expect((await rightSlot.locator('.bio-stack-section').count()) === 0, '右栏不是纵向堆叠（无 stack section）')
  expect((await rightSlot.getAttribute('data-layout')) === 'tabs', '右栏 data-layout=tabs')
  expect((await rightSlot.locator('.bio-tab.is-active').allTextContents())[0] === '属性', '默认激活「属性」')

  // 选一根构件：属性面板出现内容；切到结果再切回，选中不丢。
  await page.locator('[data-group-header="members"]').first().click({ force: true })
  await wait(350)
  const memberRow = page.locator('[data-item-kind="member"][data-item-id="1"]').first()
  if ((await memberRow.count()) > 0) {
    await memberRow.scrollIntoViewIfNeeded()
    await memberRow.click()
    await wait(500)
  }
  const propertyBefore = ((await rightSlot.innerText()) ?? '').replace(/\s+/g, ' ')
  expect(/GJ-1|截面|材料/.test(propertyBefore), '属性面板显示选中构件', propertyBefore.slice(0, 120))

  await rightSlot.locator('.bio-tab', { hasText: '结果' }).click()
  await wait(350)
  expect((await rightSlot.locator('.bio-tab.is-active').allTextContents())[0] === '结果', '切换到「结果」标签')
  await rightSlot.locator('.bio-tab', { hasText: '属性' }).click()
  await wait(450)
  const propertyAfter = ((await rightSlot.innerText()) ?? '').replace(/\s+/g, ' ')
  expect(propertyAfter.includes('GJ-1') || /截面|材料/.test(propertyAfter), '切回「属性」后选中不丢', propertyAfter.slice(0, 120))
  await page.screenshot({ path: resolve(HERE, 'p303-right-tabs.png') })

  /* ── 2. 材料 / 截面对话框被 AI 写入后刷新 ─────────────────── */
  await clickCommand('struct.define.material')
  await waitUntil(async () => (await page.locator('.defs-list-item').count()) >= 1, '材料对话框打开')
  const materialListBefore = await page.locator('.defs-list-item').allTextContents()
  expect(materialListBefore.some((text) => text.includes('C30')), '材料对话框显示现有 C30', materialListBefore.join(' / '))

  const aiMaterial = await callTool('struct.add_material', {
    name: 'AI-材料-P303',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
  })
  expect(aiMaterial?.ok === true, 'AI struct.add_material 成功', JSON.stringify(aiMaterial?.error ?? '').slice(0, 120))
  await waitUntil(
    async () => (await page.locator('.defs-list-item').allTextContents()).some((text) => text.includes('AI-材料-P303')),
    '材料对话框列表刷新出 AI 新建材料',
    15000,
  )
  expect(true, 'AI 写入后材料对话框列表刷新（不关窗）')
  await closeDialog('.defs-cancel')

  await clickCommand('struct.define.frame-section')
  await waitUntil(async () => (await page.locator('.defs-list-item').count()) >= 1, '截面对话框打开')
  const aiSection = await callTool('struct.add_section', {
    category: 'frame',
    name: 'AI-截面-P303',
    shape: 'rect',
    params: { b: 0.5, h: 0.7 },
  })
  expect(aiSection?.ok === true, 'AI struct.add_section 成功', JSON.stringify(aiSection?.error ?? '').slice(0, 120))
  await waitUntil(
    async () => (await page.locator('.defs-list-item').allTextContents()).some((text) => text.includes('AI-截面-P303')),
    '截面对话框列表刷新出 AI 新建截面',
    15000,
  )
  expect(true, 'AI 写入后截面对话框列表刷新（不关窗）')
  await closeDialog('.defs-cancel')

  /* ── 3. 荷载样式 / 工况 / 组合：左列表 + 右参数 ───────────── */
  await clickCommand('struct.load.style')
  await waitUntil(async () => (await page.locator('.load-pattern-list').count()) === 1, '荷载样式对话框打开')
  await waitUntil(
    async () => (await page.locator('.load-pattern-list-item').count()) >= 1,
    '荷载样式列表出现条目',
    15000,
  )
  expect((await page.locator('.bio-dialog-split').count()) >= 1, '荷载样式是左右两栏布局')
  expect((await page.locator('.load-pattern-list-item').count()) >= 1, '荷载样式左侧列出文档里的样式')
  expect((await page.locator('.load-pattern-name').count()) === 1, '荷载样式右侧有名称参数')
  await page.screenshot({ path: resolve(HERE, 'p303-load-pattern.png') })
  await closeDialog('.load-pattern-cancel')

  await clickCommand('struct.define.case')
  await waitUntil(async () => (await page.locator('.case-list').count()) === 1, '工况对话框打开')
  expect((await page.locator('.bio-dialog-split').count()) >= 1, '荷载工况是左右两栏布局')
  expect((await page.locator('.case-list-item').count()) >= 1, '荷载工况左侧列出文档里的工况')
  await closeDialog('.case-cancel')

  await clickCommand('struct.define.combination')
  await waitUntil(async () => (await page.locator('.combination-list').count()) === 1, '组合对话框打开')
  expect((await page.locator('.bio-dialog-split').count()) >= 1, '荷载组合是左右两栏布局')
  expect((await page.locator('.combination-list-item').count()) >= 1, '荷载组合左侧列出文档里的组合')
  await closeDialog('.combination-cancel')

  /* ── 4. AI 只加荷载样式：无「当前结果不在文档」假警告 ──────── */
  const addPattern = await callTool('struct.add_load_pattern', {
    name: '活载-P303',
    kind: 'live',
    loads: [],
  })
  expect(addPattern?.ok === true, 'AI struct.add_load_pattern 成功', JSON.stringify(addPattern?.error ?? '').slice(0, 120))
  expect(
    String(addPattern?.result?.note ?? '').includes('struct.add_load_case'),
    '工具输出明确提示需要工况（下一步 struct.add_load_case）',
    String(addPattern?.result?.note ?? '').slice(0, 120),
  )
  await wait(1200)
  const bodyText = await page.locator('body').innerText()
  expect(!/当前结果[^\n]*不在文档的 loadCases/.test(bodyText), 'AI 只加样式后没有“当前结果不在 loadCases”假警告')
  expect(!/不在文档的 loadCases \/ loadCombinations/.test(bodyText), '没有 loadCases/loadCombinations 缺引用警告')

  /* ── 5. AI 大文档策略：小文档 sample/stats/query ─────────── */
  const sampleSmall = await callTool('struct.get_document_sample', { count: 5 })
  expect(sampleSmall?.ok === true, '小文档 struct.get_document_sample 可用')
  expect(Array.isArray(sampleSmall?.result?.samples?.members), 'sample 返回构件样本数组')
  expect(sampleSmall?.result?.counts?.members === 1, 'sample 返回构件计数', String(sampleSmall?.result?.counts?.members))

  const statsSmall = await callTool('struct.get_document_stats', {})
  expect(statsSmall?.ok === true, '小文档 struct.get_document_stats 可用')
  expect(statsSmall?.result?.members?.byKind?.frame === 1, 'stats 按 kind 分组计数', JSON.stringify(statsSmall?.result?.members?.byKind ?? {}))

  const querySmall = await callTool('struct.query_document', {
    collection: 'members',
    where: { kind: 'frame' },
    limit: 1,
  })
  expect(querySmall?.ok === true, '小文档 struct.query_document 可用')
  expect(querySmall?.result?.total === 1 && querySmall?.result?.returned === 1, 'query 返回总数与一页样本')

  const fullSmall = await callTool('struct.get_document', { limit: 1 })
  expect(fullSmall?.ok === true, '小文档 struct.get_document 仍可用')

  /* ── 6. 生成大文档：get_document 拒绝，sample/stats/query 可用 ── */
  const spans = (count) => Array.from({ length: count }, () => 6)
  const generated = await postJson('/api/struct/generate', {
    options: {
      name: 'P303 大文档',
      axisX: { spans: spans(25) },
      axisY: { spans: spans(25) },
      stories: { heights: [3.6], baseElevation: 0 },
      want: { columns: true, beams: true, slabs: false, supports: true },
    },
  })
  expect(generated.status === 200 && generated.json?.document !== undefined, '生成 >500 构件大文档', generated.text.slice(0, 160))
  const bigOpen = await postJson('/api/struct/open', {
    document: generated.json.document,
    mode: 'strict',
    workspace: WORKSPACE,
  })
  expect(bigOpen.status === 200 && bigOpen.json?.ok === true, '打开大文档（strict）', bigOpen.text.slice(0, 160))

  const fullBig = await callTool('struct.get_document', {})
  expect(fullBig?.ok === false, '大文档 struct.get_document 被拒绝', JSON.stringify(fullBig?.result ?? fullBig?.error ?? '').slice(0, 160))
  const bigError = String(fullBig?.error?.message ?? fullBig?.error ?? '')
  expect(/文档过大/.test(bigError), '拒绝原因说明文档过大', bigError.slice(0, 160))
  expect(/struct\.get_document_sample/.test(bigError), '拒绝指向 sample 工具')
  expect(/struct\.get_document_stats/.test(bigError), '拒绝指向 stats 工具')
  expect(/struct\.query_document/.test(bigError), '拒绝指向 query 工具')

  const sampleBig = await callTool('struct.get_document_sample', { count: 3 })
  expect(sampleBig?.ok === true, '大文档 struct.get_document_sample 可用')
  expect(sampleBig?.result?.counts?.members > 500, '大文档 sample 计数 > 500', String(sampleBig?.result?.counts?.members))
  expect(sampleBig?.result?.samples?.members?.length === 3, '大文档 sample 只回 3 个样本')

  const statsBig = await callTool('struct.get_document_stats', {})
  expect(statsBig?.ok === true, '大文档 struct.get_document_stats 可用')
  expect(statsBig?.result?.members?.byKind?.frame > 500, '大文档 stats 分组计数', String(statsBig?.result?.members?.byKind?.frame))

  const queryBig = await callTool('struct.query_document', {
    collection: 'members',
    where: { kind: 'frame' },
    limit: 5,
    sortBy: 'id',
  })
  expect(queryBig?.ok === true, '大文档 struct.query_document 可用')
  expect(queryBig?.result?.returned === 5, '大文档 query 只回一页（5 条）', String(queryBig?.result?.returned))
  expect(queryBig?.result?.total > 500, '大文档 query 返回总数', String(queryBig?.result?.total))
  await page.screenshot({ path: resolve(HERE, 'p303-bigdoc.png') })

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(dialogs.length === 0, '0 原生 dialog', dialogs.slice(0, 3).join(' | '))

  exitCode = checks.every((item) => item.pass) ? 0 : 1
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    await browser?.close()
  } catch {
    // 关闭失败不改变验收结论。
  }
  try {
    server.child.kill('SIGTERM')
  } catch {
    // 同上。
  }
  const passed = checks.filter((item) => item.pass).length
  note(`\nP303 真机验收：${passed}/${checks.length} 通过`)
  note(`日志：${LOG_PATH}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode)
}
