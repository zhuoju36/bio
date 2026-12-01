/**
 * P217 真机验收：注释 UI / 渲染 / 只读测量。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p217-acceptance.mjs
 *
 * 自起演示服务（端口 5278，隔离 /tmp/p217-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① 先用 2 个点验证点数不足时命令禁用且原因可读；补到 4 点后全部可用；
 *  ② 功能区「注释」页 4 组 / 7 命令、无空态；
 *  ③ 线性尺寸：点选 2 点 → 对话框默认值 → 创建一条 undo、选中新注释、
 *     视口画出尺寸界线/尺寸线/短斜线/数值标签；状态栏/属性面板同口径；
 *  ④ 编辑精度 → 标签 4.00；移动被引用点 → 标签自动跟随为 5.00；
 *     覆盖文字 → 标签显示覆盖值；
 *  ⑤ 文字/引线/标高：创建、标签文字/字高/旋转、标高 Z=... m；
 *  ⑥ 只读测量：距离/角度/面积数值正确、面板显示；文档与历史零写入；
 *  ⑦ 隐藏不画、锁定不可选；变换命令选中注释时仍可用（C1 selection 元数据），
 *    执行期进入选择阶段并以“标注对象，不能移动”拒绝、零写入、取消恢复选择；
 *  ⑧ 保存 → 新建 → 打开：4 条注释与标签恢复；
 *  ⑨ 删除一条 = 一条 undo，撤销后 id/标签恢复；
 *  ⑩ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p217-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P217_PORT ?? 5278)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p217-arch-data'
const WORKSPACE_DIR = '/tmp/p217-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p217-verify-log.txt')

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
      if (state.status === 200) return state.json
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

function vecNear(left, right, tolerance = 1e-6) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === 3 &&
    right.length === 3 &&
    left.every((value, index) => Math.abs(value - right[index]) <= tolerance)
  )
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

  /* ───────── ① API 夹具：先 2 点，后面补到 4 点 ───────── */
  const fixture = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [4, 0, 0] },
    ],
  })
  expect(fixture.status === 200, 'API 初始化 2 个点', String(fixture.status))
  expect(
    (fixture.json?.document?.objects ?? []).length === 2,
    '夹具对象数 = 2',
    String((fixture.json?.document?.objects ?? []).length),
  )

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.setDefaultTimeout(120000)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  const nativeDialogs = []
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })

  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  /* ───────── 页面辅助 ───────── */
  const geoState = () => page.evaluate(() => window.__cad3dGeo.state())
  const historyDepth = async () => (await geoState()).history.depth
  const objectCount = async () => (await geoState()).document.objects.length
  const selectedId = async () => (await geoState()).selectedId
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const annotationInfo = () => page.evaluate(() => window.__cad3dGeo.annotations())
  const annotationDetail = (id) => page.evaluate((objectId) => window.__cad3dGeo.annotation(objectId), id)
  const measurementState = () => page.evaluate(() => window.__cad3dGeo.annotationMeasurement())
  const select = (id) => page.evaluate((objectId) => window.__cad3dGeo.select(objectId), id)
  const statusText = async () =>
    (await page.locator('.bio-status-item').allInnerTexts()).join(' | ')
  const propText = () =>
    page
      .locator('[data-role="geo-objects"] .bio-geo-props')
      .first()
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const measurementText = () =>
    page
      .locator('[data-role="geo-measurement"]')
      .innerText()
      .then((text) => text.trim())
      .catch(() => '')
  const panelRows = async () => (await page.locator('[data-role="geo-objects"] .bio-geo-row').allInnerTexts()).join(' | ')
  const toasts = async () => (await page.locator('.bio-toast').allInnerTexts()).join(' | ')
  const clearToasts = () =>
    page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
  const screenshot = async (name) => {
    await clearToasts()
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const commandButton = (id) =>
    page.locator(`.bio-shell-ribbon-button[data-command="${id}"]`).first()
  const commandDisabled = async (id) =>
    (await commandButton(id).getAttribute('aria-disabled')) === 'true'
  const commandTitle = async (id) => (await commandButton(id).getAttribute('title')) ?? ''
  // P242/C1：命令选择会话（awaitSelection）快照，验收直接驱动。
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const switchTab = async (tab) => {
    await page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first().click()
    await wait(300)
  }
  const project = (id) => page.evaluate((objectId) => window.__cad3dGeo.project(objectId), id)
  async function clickObject(id) {
    const target = await project(id)
    if (target === null) throw new Error(`对象 ${id} 不能投影到页面`)
    await page.mouse.move(target.x, target.y, { steps: 2 })
    await wait(60)
    await page.mouse.click(target.x, target.y)
    await wait(220)
  }
  /** 启动一条命令（点选型命令点完点才会弹对话框）。 */
  const startCommand = async (commandId) => {
    await waitUntil(async () => !(await commandDisabled(commandId)), `命令 ${commandId} 可用`, 15000)
    const button = commandButton(commandId)
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await wait(200)
  }
  const waitDialog = (dialogKind) =>
    page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, { timeout: 30000 })
  const fillDialog = async (dialogKind, param, value) => {
    await page
      .locator(`[data-geo-dialog="${dialogKind}"] [data-geo-param="${param}"]`)
      .fill(String(value))
  }
  const dialogValue = async (dialogKind, param) =>
    page
      .locator(`[data-geo-dialog="${dialogKind}"] [data-geo-param="${param}"]`)
      .inputValue()
  const submitDialog = async (dialogKind, { waitClose = true } = {}) => {
    await page.locator('.bio-geo-dialog-footer [data-action="submit"]').click()
    if (waitClose) {
      await page.waitForSelector(`[data-geo-dialog="${dialogKind}"]`, {
        state: 'detached',
        timeout: 120000,
      })
    }
  }
  const editSelectedAnnotation = async () => {
    const button = page.locator('[data-action="edit-annotation"]').first()
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await wait(300)
  }
  const clickAtAnnotation = async (id) => {
    const target = await project(id)
    if (target === null) throw new Error(`注释 ${id} 不能投影到页面`)
    await page.mouse.click(target.x, target.y)
    await wait(250)
  }

  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === 2,
    'UI 同步 2 个夹具对象',
    15000,
  )
  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
  })
  await wait(500)

  /* ───────── ② 注释页布局 + 点数门槛 ───────── */
  await switchTab('annotate')
  const annotateTab = page.locator('.bio-shell-ribbon-tab[data-tab="annotate"]')
  expect((await annotateTab.count()) === 1, '注释页签存在')
  const annotatePanel = page.locator('.bio-shell-ribbon-panel').filter({ has: commandButton('cad3d.annotate.dimension') })
  const annotateButtons = await annotatePanel
    .locator('.bio-shell-ribbon-button')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-command')))
  expect(annotateButtons.length === 7, '注释页 7 条命令', String(annotateButtons.length))
  expect(
    annotateButtons.join(',') ===
      [
        'cad3d.annotate.dimension',
        'cad3d.annotate.text',
        'cad3d.annotate.leader',
        'cad3d.annotate.level',
        'cad3d.annotate.measure-distance',
        'cad3d.annotate.measure-angle',
        'cad3d.annotate.measure-area',
      ].join(','),
    '注释页命令顺序',
    annotateButtons.join(','),
  )
  const annotateGroups = await annotatePanel
    .locator('.bio-shell-ribbon-group-label')
    .allInnerTexts()
  expect(
    annotateGroups.join(',') === '尺寸,文字,符号,测量',
    '注释页 4 组顺序：尺寸/文字/符号/测量',
    annotateGroups.join(','),
  )
  expect((await page.locator('.bio-shell-ribbon-empty').count()) === 0, '注释页无空态')
  expect(!(await commandDisabled('cad3d.annotate.dimension')), '2 个点时线性尺寸可用')
  expect(!(await commandDisabled('cad3d.annotate.text')), '1 个点即可用文字')
  expect(await commandDisabled('cad3d.annotate.measure-angle'), '点数不足时角度测量禁用')
  expect(
    /至少需要 3 个点/.test(await commandTitle('cad3d.annotate.measure-angle')),
    '角度禁用原因写明需要 3 个点',
    await commandTitle('cad3d.annotate.measure-angle'),
  )
  expect(await commandDisabled('cad3d.annotate.measure-area'), '点数不足时面积测量禁用')
  await screenshot('p217-01-ribbon.png')

  // 补 2 个点（一个抬到 Z=2.5 供标高用），再让客户端重新读文档。
  const more = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 4, 0] },
      { kind: 'point', point: [2, 2, 2.5] },
    ],
  })
  expect(more.status === 200, 'API 补 2 个点')
  await page.evaluate(async () => {
    await window.__cad3dGeo.session.load()
  })
  await waitUntil(async () => (await objectCount()) === 4, 'UI 同步 4 个点', 15000)
  expect((await objectCount()) === 4, '几何对象 4 个点')
  await page.evaluate(() => window.__cad3dGeo.zoomExtents())
  await wait(500)
  expect(!(await commandDisabled('cad3d.annotate.measure-angle')), '4 个点时角度测量可用')

  /* ───────── ③ 创建线性尺寸 ───────── */
  const depthBeforeDimension = await historyDepth()
  await startCommand('cad3d.annotate.dimension')
  await clickObject('pt-1')
  await clickObject('pt-2')
  await waitDialog('annotation-dimension')
  expect(true, '线性尺寸对话框已打开')
  expect((await dialogValue('annotation-dimension', 'dx')) === '0', '尺寸偏移 dx 默认 0')
  expect((await dialogValue('annotation-dimension', 'dy')) === '0', '尺寸偏移 dy 默认 0')
  expect((await dialogValue('annotation-dimension', 'dz')) === '0.5', '尺寸偏移 dz 默认 0.5')
  expect((await dialogValue('annotation-dimension', 'precision')) === '3', '尺寸精度默认 3')
  expect((await dialogValue('annotation-dimension', 'textOverride')) === '', '覆盖文字默认为空')
  await submitDialog('annotation-dimension')
  await waitUntil(async () => (await selectedId()) === 'an-1', '创建后选中 an-1', 15000)
  expect((await historyDepth()) === depthBeforeDimension + 1, '创建线性尺寸 = 一条 undo')
  const dimensionObject = await objectOf('an-1')
  expect(dimensionObject?.kind === 'linear-dimension', '文档新对象 an-1 是线性尺寸')
  expect(
    dimensionObject?.layerId === (await geoState()).document.currentLayerId,
    '注释默认进入当前图层',
  )
  expect(
    dimensionObject?.start === 'pt-1' && dimensionObject?.end === 'pt-2',
    '尺寸引用 pt-1 → pt-2',
  )
  expect(vecNear(dimensionObject?.offset, [0, 0, 0.5]), '尺寸 offset 落文档为 0/0/0.5')
  expect(dimensionObject?.precision === 3, '尺寸 precision=3')
  expect((await selectedId()) === 'an-1', '新注释自动选中')
  const info1 = await annotationInfo()
  expect(info1.count === 1, '视口画出 1 条注释')
  expect(info1.labels[0]?.text === '4.000', '尺寸标签显示 4.000', info1.labels[0]?.text)
  expect(info1.segments[0]?.count === 5, '尺寸线段 = 尺寸界线×2 + 尺寸线 + 斜线×2')
  expect(info1.labels[0]?.selected === true, '选中注释高亮')
  expect(
    /线性尺寸 · 4\.000 m/.test(await statusText()),
    '状态栏显示注释类型与值',
    await statusText(),
  )
  const dimensionProps = await propText()
  expect(/测量值\s*4\.000 m/.test(dimensionProps), '属性面板显示测量值 4.000 m', dimensionProps)
  expect(/精度\s*3/.test(dimensionProps), '属性面板显示精度 3')
  expect(/不适用：移动被引用点后注释自动跟随/.test(dimensionProps), '属性面板给出变换不适用原因')
  // P242/C1（P249 起）：变换命令不再因“选中注释”而禁用——选择走 selection 元数据，
  // 按钮可用、执行期进入选择阶段；标注对象作为非法候选被拒绝且零写入。
  expect(
    !(await commandDisabled('cad3d.edit.move')),
    '选中注释时移动命令仍可用（C1 selection 元数据）',
    await commandTitle('cad3d.edit.move'),
  )
  expect(
    /无选择时进入选择/.test(await commandTitle('cad3d.edit.move')),
    '移动命令提示无选择时进入选择',
    await commandTitle('cad3d.edit.move'),
  )
  await switchTab('transform')
  const depthBeforeAnnotationMove = await historyDepth()
  const moveButton = commandButton('cad3d.edit.move')
  await moveButton.scrollIntoViewIfNeeded()
  await moveButton.click()
  await waitUntil(
    async () => (await commandSession())?.active === true,
    '选中注释点移动 → 进入选择阶段',
    15000,
  )
  const moveSession = await commandSession()
  expect(
    moveSession.ids.length === 1 && moveSession.ids[0] === 'an-1',
    '移动选择阶段保留注释作为候选',
    JSON.stringify(moveSession.ids),
  )
  expect(
    /标注对象，不能移动/.test(moveSession.error),
    '移动选择阶段说明标注对象不能移动',
    moveSession.error,
  )
  expect(
    (await historyDepth()) === depthBeforeAnnotationMove,
    '注释选择阶段零写入',
    `${depthBeforeAnnotationMove} → ${await historyDepth()}`,
  )
  await page.evaluate(() => window.__cad3dGeo.commandSessionCancel())
  await waitUntil(
    async () => (await commandSession())?.active === false,
    '取消移动选择阶段',
    15000,
  )
  expect((await selectedId()) === 'an-1', '取消后恢复注释选择')
  await switchTab('annotate')
  await screenshot('p217-02-dimension.png')

  /* ───────── ④ 编辑精度 / 跟随移动 / 覆盖文字 ───────── */
  await editSelectedAnnotation()
  await page.waitForSelector('[data-geo-dialog="annotation-dimension"]', { timeout: 30000 })
  expect((await dialogValue('annotation-dimension', 'precision')) === '3', '编辑对话框预填精度 3')
  expect((await dialogValue('annotation-dimension', 'dz')) === '0.5', '编辑对话框预填偏移 dz 0.5')
  await fillDialog('annotation-dimension', 'precision', '2')
  const depthBeforeEdit = await historyDepth()
  await submitDialog('annotation-dimension')
  await waitUntil(async () => (await objectOf('an-1'))?.precision === 2, '精度更新为 2', 15000)
  expect((await historyDepth()) === depthBeforeEdit + 1, '改精度 = 一条 undo')
  expect((await annotationInfo()).labels[0]?.text === '4.00', '精度 2 后标签 4.00')

  const depthBeforeMove = await historyDepth()
  const moved = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.update('pt-2', { point: [5, 0, 0] })
    return result.ok
  })
  expect(moved === true, '移动被引用点 pt-2 → (5,0,0)')
  expect((await historyDepth()) === depthBeforeMove + 1, '移动点 = 一条 undo')
  await waitUntil(async () => (await annotationInfo()).labels[0]?.text === '5.00', '注释跟随移动', 15000)
  expect((await annotationInfo()).labels[0]?.text === '5.00', '移动引用点后标签自动更新为 5.00')
  expect(
    vecNear((await annotationDetail('an-1'))?.summary?.points?.[1], [5, 0, 0]),
    '尺寸解析点跟随到 (5,0,0)',
  )

  await editSelectedAnnotation()
  await page.waitForSelector('[data-geo-dialog="annotation-dimension"]', { timeout: 30000 })
  await fillDialog('annotation-dimension', 'textOverride', 'L=5.00 m')
  await submitDialog('annotation-dimension')
  await waitUntil(
    async () => (await annotationInfo()).labels[0]?.text === 'L=5.00 m',
    '覆盖文字生效',
    15000,
  )
  expect((await objectOf('an-1'))?.textOverride === 'L=5.00 m', '覆盖文字写入文档')
  expect((await annotationInfo()).labels[0]?.text === 'L=5.00 m', '标签显示覆盖文字')
  await screenshot('p217-03-edit.png')

  /* ───────── ⑤ 文字 / 引线 / 标高 ───────── */
  const depthBeforeText = await historyDepth()
  await startCommand('cad3d.annotate.text')
  await clickObject('pt-3')
  await waitDialog('annotation-text')
  expect((await dialogValue('annotation-text', 'height')) === '0.25', '文字字高默认 0.25')
  expect((await dialogValue('annotation-text', 'rotation')) === '0', '文字旋转默认 0°')
  await fillDialog('annotation-text', 'text', 'A1')
  await fillDialog('annotation-text', 'height', '0.3')
  await fillDialog('annotation-text', 'rotation', '30')
  await submitDialog('annotation-text')
  await waitUntil(async () => (await selectedId()) === 'an-2', '创建后选中 an-2', 15000)
  const textObject = await objectOf('an-2')
  expect((await historyDepth()) === depthBeforeText + 1, '创建文字 = 一条 undo')
  expect(textObject?.text === 'A1' && textObject?.height === 0.3, '文字内容/字高落文档')
  expect(
    Math.abs((textObject?.rotation ?? 0) - Math.PI / 6) < 1e-9,
    '文字旋转角存弧度 30°',
    String(textObject?.rotation),
  )
  const textLabel = (await annotationInfo()).labels.find((label) => label.id === 'an-2')
  expect(textLabel?.text === 'A1', '文字标签显示 A1')
  expect(textLabel?.worldHeight === 0.3, '文字标签按世界字高 0.3 m')
  expect(Math.abs((textLabel?.rotation ?? 0) - Math.PI / 6) < 1e-9, '文字标签带旋转')

  // 面板「编辑标注…」改文字/字高。
  await editSelectedAnnotation()
  await page.waitForSelector('[data-geo-dialog="annotation-text"]', { timeout: 30000 })
  await fillDialog('annotation-text', 'text', 'A2')
  await fillDialog('annotation-text', 'height', '0.4')
  await submitDialog('annotation-text')
  await waitUntil(async () => (await objectOf('an-2'))?.text === 'A2', '文字更新为 A2', 15000)
  expect((await objectOf('an-2'))?.height === 0.4, '文字字高更新为 0.4')
  expect((await annotationInfo()).labels.find((label) => label.id === 'an-2')?.text === 'A2', '标签随编辑更新')

  // 引线：连续点选 pt-1、pt-3，Enter 结束。
  await waitUntil(async () => !(await commandDisabled('cad3d.annotate.leader')), '引线命令可用')
  await commandButton('cad3d.annotate.leader').click()
  await clickObject('pt-1')
  await clickObject('pt-2')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-geo-dialog="annotation-leader"]', { timeout: 30000 })
  await fillDialog('annotation-leader', 'text', 'L1')
  await fillDialog('annotation-leader', 'height', '0.2')
  await submitDialog('annotation-leader')
  await waitUntil(async () => (await selectedId()) === 'an-3', '创建后选中 an-3', 15000)
  const leaderObject = await objectOf('an-3')
  expect(
    leaderObject?.kind === 'leader' &&
      leaderObject.points.join(',') === 'pt-1,pt-2' &&
      leaderObject.height === 0.2,
    '引线保存 2 个点/字高/文字',
  )
  expect(
    (await annotationInfo()).labels.find((label) => label.id === 'an-3')?.text === 'L1',
    '引线末端显示文字 L1',
  )

  // 标高：pt-4 (2,2,2.5)，精度 2 → Z=2.50 m。
  await startCommand('cad3d.annotate.level')
  await clickObject('pt-4')
  await waitDialog('annotation-level')
  expect((await dialogValue('annotation-level', 'precision')) === '3', '标高精度默认 3')
  await fillDialog('annotation-level', 'precision', '2')
  await submitDialog('annotation-level')
  await waitUntil(async () => (await selectedId()) === 'an-4', '创建后选中 an-4', 15000)
  expect((await objectOf('an-4'))?.precision === 2, '标高精度 2')
  const levelLabel = (await annotationInfo()).labels.find((label) => label.id === 'an-4')
  expect(levelLabel?.text === 'Z=2.50 m', '标高标签 Z=2.50 m', levelLabel?.text)
  await screenshot('p217-04-text-leader-level.png')

  /* ───────── ⑥ 只读测量 ───────── */
  const depthBeforeMeasure = await historyDepth()
  const objectsBeforeMeasure = await objectCount()
  await waitUntil(async () => !(await commandDisabled('cad3d.annotate.measure-distance')), '距离命令可用')
  await commandButton('cad3d.annotate.measure-distance').click()
  await clickObject('pt-1')
  await clickObject('pt-2')
  await waitUntil(async () => (await measurementState()) !== null, '距离测量完成', 15000)
  const distance = await measurementState()
  expect(distance.kind === 'distance' && distance.text === '距离 5.000 m', '距离测量 5.000 m', distance?.text)
  expect(/距离 5\.000 m/.test(await measurementText()), '面板显示距离数值')
  await commandButton('cad3d.annotate.measure-angle').click()
  await clickObject('pt-2')
  await clickObject('pt-1')
  await clickObject('pt-3')
  await waitUntil(async () => (await measurementState())?.kind === 'angle', '角度测量完成', 15000)
  const angle = await measurementState()
  expect(angle.text === '角度 90.000°', '角度测量 90.000°', angle?.text)
  await commandButton('cad3d.annotate.measure-area').click()
  await clickObject('pt-1')
  await clickObject('pt-2')
  await clickObject('pt-3')
  await page.keyboard.press('Enter')
  await waitUntil(async () => (await measurementState())?.kind === 'area', '面积测量完成', 15000)
  const area = await measurementState()
  expect(area.text === '面积 10.000 m²', '面积测量 10.000 m²', area?.text)
  expect(/面积 10\.000 m²/.test(await measurementText()), '面板显示面积数值')
  expect((await historyDepth()) === depthBeforeMeasure, '只读测量不写历史')
  expect((await objectCount()) === objectsBeforeMeasure, '只读测量不创建对象')
  await screenshot('p217-05-measure.png')

  /* ───────── ⑦ 隐藏 / 锁定 ───────── */
  const hide = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.update('an-1', { style: { visible: false } })
    return result.ok
  })
  expect(hide === true, '隐藏线性尺寸（style.visible=false）')
  await waitUntil(async () => (await annotationInfo()).ids.includes('an-1') === false, '隐藏后不再绘制', 15000)
  expect((await annotationInfo()).count === 3, '隐藏后视口画 3 条注释')
  await page.evaluate(async () => {
    await window.__cad3dGeo.session.update('an-1', { style: { visible: true } })
  })
  await waitUntil(async () => (await annotationInfo()).count === 4, '显示后恢复 4 条注释', 15000)
  expect((await annotationInfo()).count === 4, '显示后恢复 4 条注释')

  await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.update('an-2', { style: { locked: true } })
    return result.ok
  })
  await page.evaluate(() => window.__cad3dGeo.select(null))
  await wait(200)
  await clickAtAnnotation('an-2')
  expect((await selectedId()) === null, '锁定注释不可选中')
  expect(
    (await annotationInfo()).labels.find((label) => label.id === 'an-2')?.locked === true,
    '锁定注释仍可见但标记为锁定',
  )
  await page.evaluate(async () => {
    await window.__cad3dGeo.session.update('an-2', { style: { locked: false } })
  })
  await wait(300)
  await clickAtAnnotation('an-2')
  await waitUntil(async () => (await selectedId()) === 'an-2', '解锁后标签可点选', 15000)
  expect((await selectedId()) === 'an-2', '解锁后点标签可选注释')
  await screenshot('p217-06-visibility.png')

  /* ───────── ⑧ 保存 → 新建 → 打开 ───────── */
  const saved = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.save()
    return { ok: result.ok, path: result.path ?? null }
  })
  expect(saved.ok === true, '保存文档')
  await page.evaluate(async () => {
    await window.__cad3dGeo.session.newDocument()
  })
  await waitUntil(async () => (await objectCount()) === 0, '新建后空文档', 15000)
  expect((await objectCount()) === 0, '新建后文档为空')
  await page.evaluate(async () => {
    await window.__cad3dGeo.session.open()
  })
  await waitUntil(async () => (await objectCount()) === 8, '打开后恢复 8 个对象', 30000)
  expect((await objectCount()) === 8, '保存/重开恢复 4 点 + 4 注释')
  const restored = await annotationInfo()
  expect(restored.count === 4, '重开后视口恢复 4 条注释')
  expect(
    restored.labels.some((label) => label.id === 'an-1' && label.text === 'L=5.00 m'),
    '重开后尺寸覆盖文字恢复',
  )
  expect(
    restored.labels.some((label) => label.id === 'an-4' && label.text === 'Z=2.50 m'),
    '重开后标高恢复',
  )
  await screenshot('p217-07-reopen.png')

  /* ───────── ⑨ 删除一条 + 撤销 ───────── */
  await select('an-2')
  await wait(300)
  const depthBeforeDelete = await historyDepth()
  await switchTab('edit')
  await waitUntil(async () => !(await commandDisabled('cad3d.geo.delete')), '删除命令可用', 15000)
  await commandButton('cad3d.geo.delete').click()
  await waitUntil(async () => (await objectCount()) === 7, '删除后 7 个对象', 15000)
  expect((await objectCount()) === 7, '删除注释后对象数 7')
  expect((await historyDepth()) === depthBeforeDelete + 1, '删除一条 = 一条 undo')
  await page.evaluate(() => window.__cad3dGeo.session.undo())
  await waitUntil(async () => (await objectCount()) === 8, '撤销后恢复 8 个对象', 15000)
  expect((await objectCount()) === 8, '撤销后对象数恢复 8')
  expect((await annotationInfo()).ids.includes('an-2'), '撤销后 an-2 恢复并重绘')
  await screenshot('p217-08-undo.png')

  /* ───────── ⑩ 控制台 / 原生对话框 ───────── */
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  const unexpectedConsole = consoleErrors.filter(
    (entry) => !/Failed to load resource/.test(entry.text),
  )
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
} finally {
  if (browser !== null) await browser.close().catch(() => {})
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    if (!server.child.killed) server.child.kill('SIGKILL')
  }
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(
    `端口：${PORT}（BIO_PROFILE=arch-scheme） · 断言：${passed} / ${checks.length} · 失败：${failed}`,
  )
  note(`截图目录：${SCREENSHOT_DIR}`)
  if (fatal !== null) note(`FATAL：${fatal}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  note(`验收日志：${LOG_PATH}`)
  console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
  if (fatal !== null) console.error(fatal)
  process.exit(failed === 0 && fatal === null ? 0 : 1)
}
