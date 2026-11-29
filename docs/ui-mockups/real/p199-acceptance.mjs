/**
 * P199 真机验收：Rhino 式命令行第二版（自动补全下拉 / 重复上一命令 /
 * 选项与子命令 / 自定义别名持久化）。只改客户端。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p199-acceptance.mjs
 *
 * 自起演示服务（端口 5264，隔离 /tmp/p199-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 3 个点（`myline` 指向直线命令，需要 ≥2 点）；
 *  ② 补全：`cp` 候选/别名+id+标题、Tab、↓+Enter、鼠标点击、Esc 两级关闭、
 *    输入法组合期间不执行、最多 8 条；
 *  ③ 空 Enter 重复 `ze`（先滚轮放大，重复后相机距离回到全图）；
 *  ④ 选项：cplane top、snap off/radius、zoom extents、display wireframe、
 *    section on/off/offset/flip、layer new/current/list、非法选项提示、?/?cplane；
 *  ⑤ 别名：alias myline cad3d.geo.line → myline 生效 → alias list → ?myline →
 *    补全包含自定义别名 → 刷新后仍在 → 损坏 JSON 可恢复 → alias del；
 *  ⑥ 0 pageerror / 0 非预期 console error；截图写 /tmp/p199-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P199_PORT ?? 5264)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p199-arch-data'
const WORKSPACE_DIR = '/tmp/p199-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p199-verify-log.txt')
const ALIAS_STORAGE_KEY = 'bio.cad3d.commandaliases.v1'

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

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 100) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 页面可能正在重绘 / 请求在途。
    }
    await wait(intervalMs)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })

function startServer() {
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_PROFILE: 'arch-scheme',
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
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

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await requestJson('/api/geo/state')
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

let browser = null
let page = null
let fatal = null
let server = null

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪')

  /* ───────── ① API 造夹具：3 个点（直线命令需要 ≥2 点） ───────── */
  const createdPoints = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
      { kind: 'point', point: [0, 3, 0] },
    ],
  })
  const pointIds = (createdPoints.json?.document?.objects ?? []).map((object) => object.id)
  expect(
    createdPoints.status === 200 && pointIds.length === 3,
    'API 创建 3 个点（直线命令前置条件）',
    `${createdPoints.status}/${pointIds.length}`,
  )

  /* ───────── ② 打开页面 ───────── */
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ text: message.text(), url: message.location().url })
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  async function openApp({ reload = false } = {}) {
    if (reload) await page.reload({ waitUntil: 'load' })
    else await page.goto(BASE, { waitUntil: 'load' })
    await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
    await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
    await page.waitForSelector('.bio-geo-panel', { timeout: 180000 })
    await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
    await page.locator('.bio-shell-ribbon-tab[data-tab="model"]').first().click()
    await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  }

  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const cplane = () => page.evaluate(() => window.__cad3dGeo.cplane())
  const snapState = () => page.evaluate(() => window.__cad3dGeo.snapState())
  const viewState = () => page.evaluate(() => window.__cad3dGeo.viewState())
  const layers = () => page.evaluate(() => window.__cad3dGeo.layers())
  const currentLayer = () => page.evaluate(() => window.__cad3dGeo.currentLayer())
  const cameraState = () => page.evaluate(() => window.__cad3dGeo.cameraState())
  const geoPick = () => page.evaluate(() => window.__cad3dGeo.geoPick())
  const commandLine = () =>
    page.evaluate(() => ({
      open: window.__cad3dGeo.commandLine.isOpen(),
      dropdown: window.__cad3dGeo.commandLine.dropdown(),
      last: window.__cad3dGeo.commandLine.lastCommand(),
      aliases: window.__cad3dGeo.commandLine.aliases(),
    }))
  const barInput = () => page.locator('[data-role="cad3d-commandline"]')
  const outputText = () =>
    page
      .locator('.bio-cad3d-commandline-output')
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const screenshot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  async function openBar() {
    await page.evaluate(() => window.__cad3dGeo.commandLine.open())
    await barInput().waitFor({ state: 'visible', timeout: 5000 })
    await wait(60)
  }

  /** 输入但先不回车（看补全）。 */
  async function typeLine(text) {
    await openBar()
    await barInput().fill(text)
    await wait(100)
  }

  /** 输入并回车；返回 {open, output}。 */
  async function runLine(text) {
    await typeLine(text)
    await barInput().press('Enter')
    await wait(180)
    return { open: (await commandLine()).open, output: await outputText() }
  }

  await openApp()
  const initial = await commandLine()
  expect(initial.open === false, '初始命令行关闭')
  expect(initial.aliases.length === 0, '初始没有自定义别名', JSON.stringify(initial.aliases))
  expect((await cplane()).label === 'World XY', '初始工作平面 World XY', (await cplane()).label)

  /* ───────── ③ 自动补全下拉 ───────── */
  await typeLine('cp')
  let line = await commandLine()
  let drop = line.dropdown
  expect(line.open === true && drop.open === true, '输入 cp 弹出补全下拉', JSON.stringify({ open: drop.open }))
  expect(drop.count >= 1 && drop.count <= 8, '候选条数 1–8', String(drop.count))
  expect(drop.items[0].id === 'cad3d.cplane.status', '精确别名 cp 排第一', drop.items[0]?.id ?? '')
  expect(
    drop.items.some((row) => row.id === 'cad3d.cplane.world'),
    '候选包含命令 id（cad3d.cplane.world）',
  )
  const choiceCount = await page.locator('[data-role="cad3d-commandline-choice"]').count()
  expect(choiceCount === drop.count, '下拉 DOM 行数与状态一致', `${choiceCount}/${drop.count}`)
  const firstChoiceText = await page.locator('[data-role="cad3d-commandline-choice"]').first().innerText()
  expect(
    firstChoiceText.includes('cp') &&
      firstChoiceText.includes('cad3d.cplane.status') &&
      firstChoiceText.includes('工作平面'),
    '下拉行显示别名 + 命令 id + 标题',
    firstChoiceText.replace(/\s+/g, ' '),
  )
  await screenshot('p199-01-completion.png')

  await typeLine('CO')
  drop = (await commandLine()).dropdown
  expect(
    drop.items.some((row) => row.id === 'cad3d.edit.copy'),
    '补全大小写不敏感（CO → copy）',
  )

  await typeLine('oly')
  drop = (await commandLine()).dropdown
  expect(
    drop.items.some((row) => row.id === 'cad3d.geo.polyline'),
    '补全包含匹配（oly → polyline）',
  )

  await typeLine('c')
  drop = (await commandLine()).dropdown
  expect(drop.count === 8, '候选最多 8 条', String(drop.count))

  // Tab 补全当前项：回填别名 cp，然后 Enter 执行。
  await typeLine('cp')
  await barInput().press('Tab')
  await wait(100)
  const tabbedValue = await barInput().inputValue()
  drop = (await commandLine()).dropdown
  expect(tabbedValue === drop.items[0].label, 'Tab 回填当前项（cp）', tabbedValue)
  await barInput().press('Enter')
  await wait(160)
  line = await commandLine()
  expect(line.open === true, '状态类命令执行后命令行保持打开（可读回执）')
  expect((await outputText()).includes('工作平面：'), 'cp 执行输出工作平面状态', await outputText())

  // ↓ 选择第二项 + Enter 执行它。
  await typeLine('cp')
  await barInput().press('ArrowDown')
  await wait(100)
  drop = (await commandLine()).dropdown
  expect(drop.index === 1, '↓ 选中第二项', String(drop.index))
  const selectedId = drop.selected?.id ?? ''
  expect(selectedId.startsWith('cad3d.cplane.'), '↓ 选中 cplane 命令', selectedId)
  const selectedLabel = {
    'cad3d.cplane.world': 'World XY',
    'cad3d.cplane.top': 'Top',
    'cad3d.cplane.front': 'Front',
    'cad3d.cplane.right': 'Right',
  }[selectedId]
  await barInput().press('Enter')
  await wait(180)
  expect(
    selectedLabel !== undefined && (await cplane()).label === selectedLabel,
    '↓+Enter 执行选中命令',
    `${selectedId} → ${(await cplane()).label}`,
  )
  expect((await commandLine()).open === false, '执行成功后命令行关闭')

  // 鼠标点击执行第一项（只读状态，命令行保持打开）。
  await typeLine('cp')
  await page.locator('[data-role="cad3d-commandline-choice"]').first().dispatchEvent('mousedown')
  await wait(180)
  line = await commandLine()
  expect(line.open === true && (await outputText()).includes('工作平面：'), '鼠标点击候选即执行', await outputText())

  // Esc 先关下拉、再按才关命令行。
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())
  await typeLine('cp')
  await barInput().press('Escape')
  await wait(80)
  line = await commandLine()
  expect(line.dropdown.open === false && line.open === true, 'Esc 只关闭下拉，不关命令行')
  await barInput().press('Escape')
  await wait(80)
  expect((await commandLine()).open === false, '第二次 Esc 关闭命令行')

  // 输入法组合期间：Enter 不执行。
  await typeLine('cp')
  await page.evaluate(() => {
    const input = document.querySelector('[data-role="cad3d-commandline"]')
    input.dispatchEvent(new CompositionEvent('compositionstart'))
  })
  await barInput().press('Enter')
  await wait(100)
  expect((await commandLine()).open === true, 'IME 组合期间 Enter 不触发执行')
  await page.evaluate(() => {
    const input = document.querySelector('[data-role="cad3d-commandline"]')
    input.dispatchEvent(new CompositionEvent('compositionend'))
  })
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  /* ───────── ④ 空 Enter 重复上一命令（ze） ───────── */
  await runLine('ze')
  line = await commandLine()
  expect(line.last === 'ze', 'ze 执行后记为上一命令', String(line.last))
  const distanceOf = (camera) =>
    Math.hypot(
      camera.position[0] - camera.target[0],
      camera.position[1] - camera.target[1],
      camera.position[2] - camera.target[2],
    )
  const extentsDistance = distanceOf(await cameraState())

  const canvas = page.locator('canvas.bio-cad3d-canvas')
  const box = await canvas.boundingBox()
  if (box === null) throw new Error('画布没有包围盒')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -900)
  await wait(350)
  const zoomedDistance = distanceOf(await cameraState())
  expect(zoomedDistance < extentsDistance, '滚轮放大后相机距离变小', `${zoomedDistance.toFixed(3)} < ${extentsDistance.toFixed(3)}`)

  await openBar()
  await barInput().press('Enter')
  await wait(350)
  line = await commandLine()
  expect(line.open === false, '空 Enter 重复命令成功并关闭命令行')
  expect(line.last === 'ze', '空 Enter 后重复状态仍是 ze', String(line.last))
  const repeatedDistance = distanceOf(await cameraState())
  expect(
    Math.abs(repeatedDistance - extentsDistance) <= extentsDistance * 0.01 + 1e-6,
    '空 Enter 重复 ze：相机距离回到全图',
    `${repeatedDistance.toFixed(3)} ≈ ${extentsDistance.toFixed(3)}`,
  )

  // 帮助不覆盖“上一命令”：? 之后空 Enter 仍重复 ze。
  await runLine('?')
  expect((await commandLine()).last === 'ze', '帮助不改变重复状态')
  expect((await outputText()).includes('命令选项'), '? 列出命令选项', (await outputText()).slice(0, 80))
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  /* ───────── ⑤ 选项/子命令 ───────── */
  await runLine('cplane top')
  expect((await cplane()).label === 'Top', 'cplane top 生效', (await cplane()).label)

  await runLine('snap off')
  expect((await snapState()).enabled === false, 'snap off 关闭捕捉')
  await runLine('snap radius 21')
  expect((await snapState()).radiusPx === 21, 'snap radius 21 生效', String((await snapState()).radiusPx))

  await runLine('zoom extents')
  expect((await commandLine()).open === false, 'zoom extents 执行成功并关闭')

  await runLine('display wireframe')
  expect((await viewState()).display.mode === 'wireframe', 'display wireframe 生效')
  expect((await viewState()).display.text === '显示：线框', '显示状态文案同步', (await viewState()).display.text)

  await runLine('section on')
  expect((await viewState()).section.enabled === true, 'section on 开启剖切')
  await runLine('section off')
  expect((await viewState()).section.enabled === false, 'section off 关闭剖切')
  await runLine('section offset 1.5')
  expect((await viewState()).section.offset === 1.5, 'section offset 1.5 生效')
  await runLine('section flip')
  expect((await viewState()).section.flipped === true, 'section flip 翻转保留侧')

  // 非法选项：给可操作提示、不执行。
  const beforeCPlane = (await cplane()).label
  const invalidCPlane = await runLine('cplane foo')
  expect(invalidCPlane.open === true, '非法选项后命令行保持打开')
  expect(
    invalidCPlane.output.includes('没有选项「foo」') &&
      invalidCPlane.output.includes('cplane world|top|front|right|set|save|manage|list'),
    'cplane 非法选项给用法提示',
    invalidCPlane.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  expect((await cplane()).label === beforeCPlane, '非法选项不改变工作平面')
  const invalidRadius = await runLine('snap radius 99')
  expect(
    invalidRadius.output.includes('5–30') && invalidRadius.output.includes('用法'),
    'snap radius 越界给 5–30 提示',
    invalidRadius.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  expect((await snapState()).radiusPx === 21, '非法半径不写回状态')
  await runLine('snap radius 10')

  const familyHelp = await runLine('?cplane')
  expect(
    familyHelp.output.includes('cplane world|top|front|right|set|save|manage|list') &&
      familyHelp.output.includes('世界 XY'),
    '?cplane 显示该命令族的选项与说明',
    familyHelp.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  // 图层：new / current / list 复用既有图层动作（错误原文由会话返回）。
  await runLine('layer list')
  expect((await outputText()).includes('图层'), 'layer list 输出图层列表', (await outputText()).replace(/\s+/g, ' ').slice(0, 100))
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  await runLine('layer new p199-layer')
  await waitUntil(
    async () => (await layers()).some((row) => row.name === 'p199-layer'),
    '图层 p199-layer 创建完成',
    20000,
  )
  expect((await layers()).some((row) => row.name === 'p199-layer'), 'layer new 创建图层')

  await runLine('layer current p199-layer')
  await waitUntil(
    async () => (await currentLayer())?.name === 'p199-layer',
    '当前图层切换完成',
    20000,
  )
  expect((await currentLayer())?.name === 'p199-layer', 'layer current 切换当前图层')
  await runLine('layer list')
  expect((await outputText()).includes('p199-layer'), 'layer list 含当前图层名', (await outputText()).replace(/\s+/g, ' ').slice(0, 120))
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  const invalidLayer = await runLine('layer current 不存在的层')
  expect(
    invalidLayer.output.includes('不存在') && invalidLayer.output.includes('layer list'),
    'layer current 未知图层给可操作错误',
    invalidLayer.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  /* ───────── ⑥ 自定义别名 ───────── */
  const aliasSet = await runLine('alias myline cad3d.geo.line')
  expect(aliasSet.open === false, 'alias 保存成功后关闭命令行')
  line = await commandLine()
  expect(
    line.aliases.some((row) => row.name === 'myline' && row.commandId === 'cad3d.geo.line'),
    'commandLine.aliases() 含 myline',
    JSON.stringify(line.aliases),
  )
  expect((await toasts()).includes('myline'), 'alias 保存有 toast 回执')

  const rawAlias = await page.evaluate((key) => localStorage.getItem(key), ALIAS_STORAGE_KEY)
  const parsedAlias = JSON.parse(rawAlias ?? 'null')
  expect(
    parsedAlias?.version === 1 && parsedAlias?.aliases?.myline === 'cad3d.geo.line',
    'localStorage 结构 {version:1, aliases:{myline:...}}',
    rawAlias ?? '',
  )

  await typeLine('myl')
  drop = (await commandLine()).dropdown
  expect(
    drop.items.some((row) => row.label === 'myline' && row.id === 'cad3d.geo.line'),
    '自动补全包含自定义别名',
    JSON.stringify(drop.items.map((row) => row.label)),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  // myline 指向真实直线命令：进入点拾取（证明别名真的生效）。
  await runLine('myline')
  await waitUntil(async () => (await geoPick()).active === true, 'myline 进入点拾取', 10000)
  expect((await geoPick()).active === true, 'myline 执行后进入直线拾取')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await geoPick()).active === false, 'Esc 取消直线拾取', 10000)
  expect((await geoPick()).active === false, 'Esc 取消 myline 拾取')

  const aliasList = await runLine('alias list')
  expect(aliasList.open === true, 'alias list 保持命令行打开')
  expect(
    aliasList.output.includes('myline → cad3d.geo.line'),
    'alias list 列出 myline',
    aliasList.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())

  const aliasHelp = await runLine('?myline')
  expect(
    aliasHelp.output.includes('直线') && aliasHelp.output.includes('myline'),
    '?myline 显示标题与别名',
    aliasHelp.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())
  await screenshot('p199-02-commands.png')

  // 刷新后自定义别名仍在（localStorage 持久化）。
  await openApp({ reload: true })
  line = await commandLine()
  expect(
    line.aliases.some((row) => row.name === 'myline'),
    '刷新页面后自定义别名仍在',
    JSON.stringify(line.aliases),
  )
  await runLine('myline')
  await waitUntil(async () => (await geoPick()).active === true, '刷新后 myline 仍生效', 10000)
  expect((await geoPick()).active === true, '刷新后 myline 仍指向直线命令')
  await page.keyboard.press('Escape')
  await waitUntil(async () => (await geoPick()).active === false, '刷新后 Esc 取消拾取', 10000)

  // 损坏 JSON 可恢复：读报原因，添加任意别名即重建。
  await page.evaluate((key) => localStorage.setItem(key, '{"version":1,"aliases":'), ALIAS_STORAGE_KEY)
  await openApp({ reload: true })
  const corruptList = await runLine('alias list')
  expect(
    corruptList.output.includes('损坏'),
    '损坏 JSON 时 alias list 报可读原因',
    corruptList.output.replace(/\s+/g, ' ').slice(0, 120),
  )
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())
  const recovered = await runLine('alias fixer cad3d.geo.circle')
  expect(recovered.open === false, '损坏数据后添加别名成功')
  expect(
    (await commandLine()).aliases.some((row) => row.name === 'fixer'),
    '损坏 JSON 已重建（fixer 可读）',
  )
  const rebuilt = await page.evaluate((key) => localStorage.getItem(key), ALIAS_STORAGE_KEY)
  expect(
    JSON.parse(rebuilt)?.version === 1 && JSON.parse(rebuilt)?.aliases?.fixer === 'cad3d.geo.circle',
    '重建后的 localStorage 结构正确',
    rebuilt ?? '',
  )
  await runLine('alias del fixer')
  expect(
    (await commandLine()).aliases.every((row) => row.name !== 'fixer'),
    'alias del 删除自定义别名',
  )
  expect((await commandLine()).aliases.length === 0, '删除后自定义别名为空')
  await screenshot('p199-03-final.png')

  /* ───────── ⑦ 收尾：控制台与截图 ───────── */
  for (const entry of consoleErrors) note(`CONSOLE ${entry.url} ${entry.text}`)
  const unexpectedConsole = consoleErrors.filter(({ text, url }) => {
    if (/favicon|Download the React DevTools/.test(text)) return false
    if (/status of 503/.test(text) && /\/api\/(surface|solid|mesh|brep|struct)/.test(url)) return false
    return true
  })
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.map((entry) => entry.text).join(' | '))
  expect(nativeDialogs.length === 0, '没有原生 confirm/prompt', nativeDialogs.join(','))
} catch (error) {
  fatal = error
  note(`FATAL ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  if (fatal !== null && page !== null) {
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p199-failure.png') }).catch(() => {})
  }
  if (browser !== null) await Promise.race([browser.close().catch(() => {}), wait(5000)])
  if (server !== null) server.child.kill('SIGKILL')
}

const passed = checks.filter((check) => check.pass).length
const total = checks.length
const summary = [
  '# P199 真机验收（命令行第二版：补全/重复/选项/别名）',
  '',
  `- 端口 ${PORT}；数据 ${DATA_DIR}；工作区 ${WORKSPACE_DIR}`,
  `- 检查项：${passed}/${total} PASS；FAIL ${total - passed}`,
  `- 运行：${fatal === null && passed === total ? '完成' : '失败'}`,
  '',
  ...log,
]
writeFileSync(LOG_PATH, `${summary.join('\n')}\n`, 'utf8')
console.log(`\n${passed}/${total} PASS；日志 ${LOG_PATH}`)
process.exit(fatal !== null || passed !== total ? 1 : 0)
