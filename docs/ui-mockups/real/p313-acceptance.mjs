/**
 * P313 真机验收：结构设计 12 项 Ribbon / 视口 / 右栏改进。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p313-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p313-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① 结果页不再有「原始」按钮；
 *  ② 专业页签 钢结构 → 混凝土 排在平台页签之后；三组顺序 设计参数 → 设计 → 结果；
 *     平台页签顺序为 P360 的 开始 → 编辑 → 视图 → 五个对象页签
 *     （节点/框架/面/体块/连接），空指定页消失；
 *  ③ 编辑页「反应谱」组插在质量源与时程函数之间，按钮打开反应谱工况编辑器；
 *  ④ 视图页「点显示」「框架显示」在「面显示」之前；点显示真正改 showNodes、
 *     框架显示真正改 displayMode（hidden 时框架线不建）；
 *  ⑤ 视图页「着色」组四模式（按材料/按截面/按类型/按组）；显示组没有点线/实体开关；
 *  ⑥ 平台没有「工具」页签；
 *  ⑦ 编辑页组顺序 编辑→材料→工作平面→轴网→质量源→反应谱→时程函数→变换→编组；
 *     编组 / 变换是小按钮；
 *  ⑧ 连接三维显示中间有弹簧（linkDiagnostics.springSegments）；
 *  ⑨ 右栏分析页动作按钮常显最右、运行/删结果合并、没有删工况；属性/分析页无标题；
 *  ⑩ 荷载箭头是线段批次（loadDiagnostics.arrowStyle='line'），按量值着色并显示色条；
 *  ⑪ 所有 Ribbon 按钮文字不以省略号结尾、不带数量；
 *  ⑫ 0 pageerror / 0 console error。
 *
 * 断言 ≥50。日志写 p313-verify-log.txt，截图写 /tmp/p313-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P313_PORT ?? 5470)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p313-acc-data'
const WORKSPACE_DIR = '/tmp/p313-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const WORKSPACE = 'portal-frame'
const LOG_PATH = resolve(HERE, 'p313-verify-log.txt')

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
        showNodes: store.showNodes,
        colorMode: store.colorMode,
        showPointLoads: store.showPointLoads,
        showFrameLoads: store.showFrameLoads,
        resultView: store.resultView,
      }
    })
  const readLoad = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.loadDiagnostics()
    })
  const readLink = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.linkDiagnostics()
    })

  await page.goto(`${BASE}?workspace=${WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon').count()) === 1,
    '外壳就绪',
    30000,
  )
  await waitUntil(
    async () => {
      const titles = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      return titles.includes('钢结构') && titles.includes('混凝土')
    },
    '钢结构 / 混凝土页签',
    30000,
  )
  await wait(300)
  expect(true, '外壳 + 钢结构插件加载完成')

  /* ─────────────── 1. 页签 / 钢结构顺序 ─────────────── */
  const tabs = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  expect(!tabs.includes('工具'), 'P313-06 平台「工具」页签已移除', tabs.join(' / '))
  // P327 起钢结构(1000)与混凝土(1001)是两个专业页签；P360 只改平台页签顺序。
  expect(
    tabs.indexOf('钢结构') > tabs.indexOf('结果') &&
      tabs.indexOf('混凝土') === tabs.indexOf('钢结构') + 1,
    'P313-02 专业页签：钢结构 → 混凝土（在平台页签之后）',
    tabs.join(' / '),
  )
  expect(tabs.indexOf('视图') < tabs.indexOf('钢结构'), '视图页在钢结构之前')
  // P349：视图页之后、荷载之前是五个对象页签；空「指定」页不挂 DOM。
  // P360：页签顺序改为「开始 → 编辑 → 视图 → 节点…」，视图不再是紧随开始。
  const objectTitles = ['节点', '框架', '面', '体块', '连接']
  const startAt = tabs.indexOf('开始')
  const defineAt = tabs.indexOf('编辑')
  const viewAt = tabs.indexOf('视图')
  const loadAt = tabs.indexOf('荷载')
  expect(
    startAt === 0 && defineAt === startAt + 1 && viewAt === defineAt + 1,
    'P360 页签顺序：开始 → 编辑 → 视图',
    tabs.join(' / '),
  )
  expect(
    viewAt >= 0 &&
      loadAt > viewAt &&
      JSON.stringify(tabs.slice(viewAt + 1, loadAt)) === JSON.stringify(objectTitles),
    'P349 五个对象页签位于视图与荷载之间且顺序固定',
    tabs.join(' / '),
  )
  expect(!tabs.includes('指定'), 'P349 空「指定」页签已消失', tabs.join(' / '))
  expect(new Set(tabs).size === tabs.length, 'P349 页签标题无重复', tabs.join(' / '))

  await selectTab('steel')
  const steelGroups = await groupLabels('steel')
  expect(
    JSON.stringify(steelGroups.slice(0, 3)) === JSON.stringify(['设计参数', '设计', '结果']),
    'P313-02 钢结构三组顺序：设计参数 → 设计 → 结果',
    steelGroups.join(' / '),
  )
  expect((await commandCount('steel.preferences')) === 1, '钢结构首选项按钮存在')
  expect((await commandCount('steel.export')) === 0, '钢结构导出按钮已移除（导出报告并入结果对话框）')

  /* ─────────────── 2. 结果页：移除「原始」 ─────────────── */
  await selectTab('result')
  expect((await commandCount('struct.result.none')) === 0, 'P313-01 结果页没有「原始」按钮')
  expect((await commandCount('struct.result.deformation')) === 1, '结果页保留「变形」按钮')
  expect((await commandCount('struct.result.mode')) === 1, '结果页保留「振型」按钮')
  expect((await commandCount('struct.view.reset')) === 1, '视图页「还原视图」仍存在（原始视图入口）')

  /* ─────────────── 3. 定义页：反应谱组 ─────────────── */
  const defineGroups = await groupLabels('define')
  const massIndex = defineGroups.indexOf('质量源')
  const spectrumIndex = defineGroups.indexOf('反应谱')
  const timeFunctionIndex = defineGroups.indexOf('时程函数')
  expect(massIndex >= 0 && spectrumIndex >= 0 && timeFunctionIndex >= 0, '定义页有 质量源 / 反应谱 / 时程函数 三组')
  expect(massIndex < spectrumIndex && spectrumIndex < timeFunctionIndex, 'P313-03 反应谱组在质量源与时程函数之间', defineGroups.join(' / '))
  expect((await commandCount('struct.define.response-spectrum')) === 1, 'P313-03 反应谱按钮存在（真实入口）')
  await selectTab('define')
  await command('struct.define.response-spectrum').click()
  await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 1, '反应谱库对话框')
  // P315：定义页「反应谱」改成命名谱库（左列表右参数 CRUD）；工况编辑器只按
  // spectrumId 引用。这里断言入口打开的是谱库（对话框标题 + 名称输入）。
  const spectrumLibraryText = await page.locator('.bio-dialog').first().innerText()
  expect(
    spectrumLibraryText.includes('反应谱库') && (await page.locator('.rs-name').count()) === 1,
    'P313-03（P315 更新）反应谱按钮打开命名谱库',
    spectrumLibraryText.slice(0, 40),
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p313-03-response-spectrum.png` })
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await page.locator('.bio-dialog').count()) === 0, '关闭反应谱对话框')

  /* ─────────────── 4/5. 视图页：点显示 / 框架显示 / 着色 ─────────────── */
  await selectTab('view')
  const viewGroups = await groupLabels('view')
  expect(
    JSON.stringify(viewGroups) ===
      JSON.stringify(['显示', '着色', '视图', '节点', '框架与索', '面', '体块']),
    'P313-04/05 视图页组顺序',
    viewGroups.join(' / '),
  )
  for (const tabId of ['nodes', 'frames', 'surfaces', 'solids']) {
    expect(
      !(await groupLabels(tabId)).includes('视图'),
      `P313-04 ${tabId} 页不再保留「视图」组`,
    )
  }
  expect((await commandCount('struct.view.display-mode')) === 0, 'P313-05 显示组不再有点线/实体开关')
  expect((await commandCount('struct.view.frame.wire')) === 1, '框架显示：线')
  expect((await commandCount('struct.view.frame.solid')) === 1, '框架显示：实体')
  expect((await commandCount('struct.view.frame.hidden')) === 1, '框架显示：隐藏')
  expect((await commandCount('struct.view.points.show')) === 1, '点显示：显示')
  expect((await commandCount('struct.view.points.hide')) === 1, '点显示：隐藏')
  for (const id of [
    'struct.view.color.material',
    'struct.view.color.section',
    'struct.view.color.type',
    'struct.view.color.group',
  ]) {
    expect((await commandCount(id)) === 1, `P313-05 着色按钮 ${id.split('.').at(-1)} 存在`)
  }

  // 点显示真正写 store.showNodes（对象视图组集中到视图页签）
  await selectTab('view')
  await command('struct.view.points.hide').click()
  await waitUntil(async () => (await readStore()).showNodes === false, '点隐藏写 store')
  expect((await readStore()).showNodes === false, 'P313-04 点显示「隐藏」真的生效')
  await command('struct.view.points.show').click()
  await waitUntil(async () => (await readStore()).showNodes === true, '点显示写 store')
  expect((await readStore()).showNodes === true, 'P313-04 点显示「显示」真的生效')

  // 框架显示真正写 displayMode（含隐藏）
  await selectTab('view')
  await command('struct.view.frame.hidden').click()
  await waitUntil(async () => (await readStore()).displayMode === 'hidden', '框架隐藏写 store')
  expect((await readStore()).displayMode === 'hidden', 'P313-04 框架显示「隐藏」真的生效')
  await command('struct.view.frame.solid').click()
  await waitUntil(async () => (await readStore()).displayMode === 'solid', '框架实体写 store')
  expect((await readStore()).displayMode === 'solid', 'P313-04 框架显示「实体」真的生效')
  await command('struct.view.frame.wire').click()
  await waitUntil(async () => (await readStore()).displayMode === 'wire', '框架线写 store')
  expect((await readStore()).displayMode === 'wire', 'P313-04 框架显示「线」真的生效')

  // 着色四模式（仍在视图页签）
  await selectTab('view')
  await command('struct.view.color.material').click()
  await waitUntil(async () => (await readStore()).colorMode === 'material', '按材料着色')
  expect((await readStore()).colorMode === 'material', 'P313-05 按材料着色生效')
  await command('struct.view.color.section').click()
  await waitUntil(async () => (await readStore()).colorMode === 'section', '按截面着色')
  expect((await readStore()).colorMode === 'section', 'P313-05 按截面着色生效')
  await command('struct.view.color.type').click()
  await waitUntil(async () => (await readStore()).colorMode === 'type', '按类型着色')
  expect((await readStore()).colorMode === 'type', 'P313-05 按类型着色生效')
  await command('struct.view.color.group').click()
  await waitUntil(async () => (await readStore()).colorMode === 'group', '按组着色')
  expect((await readStore()).colorMode === 'group', 'P313-05 按组着色生效')

  /* ─────────────── 6. 编辑页：合并建模组后的顺序 / 小按钮 ─────────────── */
  await selectTab('define')
  const modelGroups = await groupLabels('define')
  expect(
    JSON.stringify(modelGroups) ===
      JSON.stringify([
        '编辑',
        '材料',
        '工作平面',
        '轴网',
        '质量源',
        '反应谱',
        '时程函数',
        '变换',
        '编组',
      ]),
    'P313-07 编辑页组顺序与组名',
    modelGroups.join(' / '),
  )
  expect(!modelGroups.includes('框架与面'), 'P313-07 不再有「框架与面」组名')
  for (const id of ['struct.group.create', 'struct.group.rename', 'struct.group.delete']) {
    const className = await command(id).getAttribute('class')
    expect(String(className).includes('is-small'), `P313-07 编组命令 ${id} 是小按钮`, String(className))
  }
  for (const id of ['struct.model.transform.translate', 'struct.model.transform.rotate']) {
    const className = await command(id).getAttribute('class')
    expect(String(className).includes('is-small'), `P313-07 变换命令 ${id} 是小按钮`, String(className))
  }

  /* ─────────────── 7. 右栏属性 / 分析页去标题 ─────────────── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select({ kind: 'member', id: 1 })
  })
  await wait(300)
  expect(
    (await page.locator('.bio-slot-right .bio-properties h3').count()) === 0,
    'P313-10 属性页没有标题',
  )
  const propertiesText = await page.locator('.bio-slot-right .bio-properties').innerText().catch(() => '')
  expect(!propertiesText.includes('选中实体'), 'P313-10 属性页没有副标题', propertiesText.slice(0, 80))

  await page.locator('.bio-slot-right .bio-tab', { hasText: '分析' }).first().click()
  await wait(300)
  const analysisPanel = page.locator('.bio-case-tree').first()
  expect((await analysisPanel.locator('h4').count()) === 0, 'P313-10 分析页没有标题')
  expect((await analysisPanel.locator('.bio-case-summary').count()) === 0, 'P313-10 分析页没有统计说明')
  expect((await analysisPanel.locator('.bio-case-summary-status').count()) === 0, 'P313-10 分析页没有右键操作说明')
  expect((await analysisPanel.locator('.bio-case-menu').count()) === 0, 'P313-09 动作按钮不折叠（没有展开行）')
  const rowActionCount = await analysisPanel.locator('.bio-case-node .bio-case-action').count()
  expect(rowActionCount > 0, 'P313-09 动作按钮常显在工况行内', String(rowActionCount))
  expect((await analysisPanel.locator('.bio-case-delete').count()) === 0, 'P313-09 没有删除工况按钮')
  const firstAction = analysisPanel.locator('.bio-case-node .bio-case-action').first()
  const firstActionClass = String(await firstAction.getAttribute('class'))
  expect(
    ['bio-case-run', 'bio-case-delete-result'].some((name) => firstActionClass.includes(name)),
    'P313-09 运行此工况 / 删除结果合并为同一按钮',
    firstActionClass,
  )

  /* ─────────────── 8. 连接弹簧标记 ─────────────── */
  // v7 的连接是 members[].kind:'link'，创建请求收 2 个 joint id（旧 positions 已删）。
  const linkState = await getJson('/api/struct/state')
  const linkDocument = linkState.json?.document
  const jointAt = (coords) =>
    linkDocument.joints.find(
      (joint) => JSON.stringify(joint.coords) === JSON.stringify(coords),
    )?.id
  const created = await postJson('/api/struct/links', {
    action: 'create',
    link: {
      name: 'P313 弹簧',
      joints: [jointAt([0, 0, 0]), jointAt([6, 0, 0])],
      stiffness: [1e6, 1e6, 1e6, 0, 0, 0],
    },
  })
  expect(created.status === 200 && created.json?.ok === true, 'P313-08 测试连接创建成功', String(created.status))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    await store.refreshDocument()
  })
  const link = await waitUntil(async () => {
    const value = await readLink()
    return value?.count === 1 ? value : false
  }, '连接进入视口')
  expect(link.count === 1, 'P313-08 视口画出一条连接')
  expect(link.springSegments === 1, 'P313-08 连接中段是弹簧折线', JSON.stringify(link))
  expect(link.minPoints > 2, 'P313-08 弹簧折线点数 > 2（不是一条直线）', String(link.minPoints))
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p313-08-link-spring.png` })

  /* ─────────────── 9. 荷载箭头线段 + 色条 ─────────────── */
  await selectTab('load')
  await command('struct.load.display.point').click()
  await command('struct.load.display.frame').click()
  const load = await waitUntil(async () => {
    const value = await readLoad()
    return value && value.arrowStyle === 'line' && value.drawn.point + value.drawn.frame > 0
      ? value
      : false
  }, '荷载箭头画出')
  expect(load.arrowStyle === 'line', 'P313-11 荷载箭头是线段（不是实体几何）', String(load.arrowStyle))
  const drawnTotal = load.drawn.point + load.drawn.frame + load.drawn.surface + load.drawn.gravity
  expect(load.objectCount <= drawnTotal, 'P313-11 箭头按荷载批量合并（一条荷载一个 LineSegments）', `${load.objectCount}/${drawnTotal}`)
  expect(load.legend !== null, 'P313-11 荷载量值色条数据存在')
  expect((load.legend?.maxima?.nodal ?? 0) > 0 || (load.legend?.maxima?.line ?? 0) > 0, 'P313-11 色条范围来自真实荷载量值', JSON.stringify(load.legend))
  await waitUntil(
    async () => (await page.locator('.bio-viewport-colorbar').evaluate((node) => getComputedStyle(node).display)) !== 'none',
    '荷载色条可见',
  )
  const colorbarText = await page.locator('.bio-viewport-colorbar').innerText()
  expect(colorbarText.includes('荷载量值'), 'P313-11 视图右侧显示荷载颜色条', colorbarText.slice(0, 80))
  const colorbarHtml = await page.locator('.bio-viewport-colorbar').innerHTML()
  expect(
    String(colorbarHtml).includes('linear-gradient'),
    'P313-11 色条是渐变（按量值着色）',
    String(colorbarHtml).slice(0, 80),
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p313-11-load-colors.png` })

  /* ─────────────── 10. 求解后分析页动作合并 ─────────────── */
  await selectTab('analysis')
  await command('struct.analysis.solve').click()
  await waitUntil(async () => {
    const state = await getJson('/api/struct/state')
    return state.json?.run && state.json?.stale === false
  }, 'portal-frame 真机求解', 120000)
  expect(true, 'portal-frame 真机 femrs 求解完成')
  await page.locator('.bio-slot-right .bio-tab', { hasText: '分析' }).first().click()
  await wait(500)
  await waitUntil(
    async () => (await analysisPanel.locator('.bio-case-delete-result').count()) > 0,
    '分析页出现「删除结果」',
    15000,
  )
  const finishedDelete = await analysisPanel.locator('.bio-case-delete-result').count()
  expect(finishedDelete > 0, 'P313-09 有结果的工况显示「删除结果」而非「运行」', String(finishedDelete))
  // P334 用户裁决：组合不再进工况树（组合是分析完成之后的处理对象，由定义页 /
  // 结果页管理）。旧断言要求树里出现「删除组合」动作，在 P334 之后必然失败；
  // 这里改为断言“工况树里没有组合行”，与 case-tree.js 的现行语义一致。
  const combinationRows = await analysisPanel.locator('.bio-combination-delete').count()
  expect(
    combinationRows === 0,
    'P313-09 工况树不再列组合行（P334 起组合由定义/结果页管理）',
    String(combinationRows),
  )
  const actionInRow = await analysisPanel
    .locator('.bio-case-node .bio-case-action')
    .first()
    .evaluate((node) => node.closest('.bio-case-node') !== null)
  expect(actionInRow === true, 'P313-09 动作按钮位于工况名同一行（不是独立菜单行）')

  /* ─────────────── 11. Ribbon 按钮文案：无省略号 / 无数量 ─────────────── */
  const allTabIds = await page.locator('.bio-shell-ribbon-tab').evaluateAll((nodes) =>
    nodes.map((node) => node.dataset.tab),
  )
  const offenders = []
  const counts = []
  for (const id of allTabIds) {
    const texts = await page
      .locator(`.bio-shell-ribbon-panel[data-tab="${id}"] .bio-shell-ribbon-button`)
      .allTextContents()
    for (const text of texts) {
      const trimmed = text.trim()
      if (trimmed.endsWith('…')) offenders.push(`${id}:${trimmed}`)
      if (/（\d+）$/.test(trimmed)) counts.push(`${id}:${trimmed}`)
    }
  }
  expect(offenders.length === 0, 'P313-12 Ribbon 按钮文字不以省略号结尾', offenders.slice(0, 5).join(' / '))
  expect(counts.length === 0, 'P313-12 Ribbon 按钮文字不显示数量', counts.slice(0, 5).join(' / '))

  /* ─────────────── 12. 控制台 ─────────────── */
  expect(pageErrors.length === 0, '0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  expect(consoleErrors.length === 0, '0 console error', JSON.stringify(consoleErrors.slice(0, 3)))

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P313 真机验收：${passed}/${checks.length} PASS`)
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
