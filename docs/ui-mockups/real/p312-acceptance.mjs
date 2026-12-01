/**
 * P312 真机验收：CAD3D 选择/实体/SDF/UI 打磨（5 bug + 11 改进）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p312-acceptance.mjs
 *
 * 自起一个演示服务（arch-scheme + DXF wasm，隔离 /tmp/p312-acc-*），
 * 在真实 Chromium 里逐项断言：
 *  - 图层 eye → store.visible → 视口 objectVisual；
 *  - 实体：点选 / 框选 / Gumball 拖拽 / 树里眼睛 / Delete 删除；
 *  - SDF：模型树行 / 点选 / 框选 / Gumball / 树显隐 / Delete；
 *  - 坐标轴字母底透明（贴图角落 alpha=0、材质 alphaTest>0）；
 *  - DXF 导入后曲线进选择且高亮；
 *  - 标签页统一、图层内联改名/改色、F2 失效、收起按钮移除、
 *    左栏默认图层/模型最后、主题跟随系统、Ctrl+A 全选对象、
 *    toast 顶部居中、移动点移除、Rhino 风格提示、网格交换入口移除。
 *
 * 断言 ≥50；日志写 p312-verify-log.txt；截图 p312-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p312-acc-data'
const WORKSPACE_DIR = '/tmp/p312-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p312-verify-log.txt')
const DXF_MODULE =
  process.env.DXF_MODULE ?? '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'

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

async function waitUntil(run, label, timeoutMs = 120000, intervalMs = 120) {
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

async function findFreePort() {
  return await new Promise((resolvePort, reject) => {
    const probe = createNetServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

const PORT = await findFreePort()
const BASE = `http://127.0.0.1:${PORT}/`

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
      DXF_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => lines.push(String(chunk)))
  child.stderr.on('data', (chunk) => lines.push(String(chunk)))
  return { child, lines }
}

async function waitForServer(server, timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(BASE)
      if (response.ok) return
    } catch {
      // 还没监听。
    }
    if (server.child.exitCode !== null) {
      throw new Error(`演示服务退出（${server.child.exitCode}）：\n${server.lines.join('')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务启动超时：\n${server.lines.join('')}`)
}

/** 最小可解析 DXF：LINE（x=0）+ 3 段 LWPOLYLINE（x=4）+ CIRCLE（x=8）。 */
function makeDxf() {
  return [
    '0', 'SECTION', '2', 'HEADER', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', '0',
    '10', '0.0', '20', '0.0', '30', '0.0',
    '11', '2.0', '21', '0.0', '31', '0.0',
    '0', 'LWPOLYLINE', '8', '0', '90', '3', '70', '0',
    '10', '4.0', '20', '0.0', '10', '5.0', '20', '1.0', '10', '6.0', '20', '0.0',
    '0', 'CIRCLE', '8', '0', '10', '8.0', '20', '0.0', '30', '0.0', '40', '1.0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n')
}

let server = null
let browser = null
let fatal = null
rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

try {
  server = startServer()
  await waitForServer(server)
  note(`服务 ${BASE}`)

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--disable-gpu-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const consoleErrors = []
  const pageErrors = []
  const nativeDialogs = []
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url })
    }
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss().catch(() => {})
  })
  await page.goto(BASE, { waitUntil: 'load' })
  await page.waitForSelector('.bio-cad3d-viewport', { timeout: 180000 })
  await page.waitForSelector('canvas.bio-cad3d-canvas', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await wait(1200)

  const geo = (fn, arg) => page.evaluate(fn, arg)
  const resetDocument = async () => {
    await waitUntil(async () => {
      await postJson('/api/geo/new', {})
      const count = await geo(async () => {
        try {
          await window.__cad3dGeo.session.load()
        } catch {
          // busy 时下一轮重试。
        }
        const state = window.__cad3dGeo.state()
        return state.loaded ? (state.document?.objects?.length ?? -1) : -1
      })
      return count === 0
    }, '清空几何文档', 90000)
    await wait(200)
  }
  await resetDocument()

  /* ───────── 1. 左栏标签页：默认图层、模型最后 ───────── */
  const tabs = await geo(() => {
    const list = [...document.querySelectorAll('[data-browser-tab]')]
    return {
      keys: list.map((button) => button.getAttribute('data-browser-tab')),
      active: list.find((button) => button.classList.contains('is-active'))?.getAttribute('data-browser-tab'),
      heights: list.map((button) => Math.round(button.getBoundingClientRect().height)),
      fontSizes: list.map((button) => getComputedStyle(button).fontSize),
      sharedClass: list.every((button) => button.classList.contains('bio-tab-base')),
    }
  })
  expect(tabs.keys[tabs.keys.length - 1] === 'model', '左栏标签页：模型放最后', JSON.stringify(tabs.keys))
  expect(tabs.active === 'layers', '左栏默认打开「图层」页', String(tabs.active))
  expect(tabs.sharedClass, '左栏标签共用 .bio-tab-base 组件类', JSON.stringify(tabs.sharedClass))
  expect(tabs.fontSizes.every((size) => size === '12.5px'), '左栏标签统一字号 12.5px', JSON.stringify(tabs.fontSizes))
  const dockRibbonTabs = await geo(() => ({
    dock: [...document.querySelectorAll('.bio-dock-tab')].map((button) => ({
      base: button.classList.contains('bio-tab-base'),
      size: getComputedStyle(button).fontSize,
    })),
    ribbon: [...document.querySelectorAll('.bio-shell-ribbon-tab')].slice(0, 12).map((button) => ({
      base: button.classList.contains('bio-tab-base'),
      size: getComputedStyle(button).fontSize,
    })),
  }))
  expect(dockRibbonTabs.dock.every((tab) => tab.base === true), '底栏标签与左栏同一组件类', JSON.stringify(dockRibbonTabs.dock))
  expect(dockRibbonTabs.ribbon.every((tab) => tab.base === true), '功能区页签与左栏同一组件类', String(dockRibbonTabs.ribbon.length))

  /* ───────── 2. 图层 eye / 内联改名 / 内联改色 ───────── */
  const line = await geo(async () => {
    const result = await window.__cad3dGeo.session.create({ kind: 'line', start: [0, 0, 0], end: [2, 0, 0] })
    return { id: result.id, layerId: window.__cad3dGeo.state().document.layers[0].id }
  })
  await wait(500)
  const layerId = line.layerId
  const beforeEye = await geo((id) => {
    const object = window.__cad3dGeo.state().document.objects[0]
    return { layer: window.__cad3dGeo.state().document.layers.find((item) => item.id === id), visual: window.__cad3dGeo.objectVisual(object.id) }
  }, layerId)
  expect(beforeEye.visual !== null && beforeEye.layer.visible === true, '图层默认可见且对象已画', JSON.stringify(beforeEye.visual))
  await page.evaluate((id) => {
    document.querySelector(`[data-geo-layer-id="${id}"] [data-layer-toggle="visible"]`)?.click()
  }, layerId)
  await wait(700)
  const afterEye = await geo((id) => ({
    layer: window.__cad3dGeo.state().document.layers.find((item) => item.id === id),
    visual: window.__cad3dGeo.objectVisual(window.__cad3dGeo.state().document.objects[0].id),
  }), layerId)
  expect(afterEye.layer.visible === false, '图层 eye 写入 store.visible=false', JSON.stringify(afterEye.layer))
  expect(afterEye.visual === null, '隐藏图层后对象不在视口（objectVisual=null）', JSON.stringify(afterEye.visual))
  await page.evaluate((id) => {
    document.querySelector(`[data-geo-layer-id="${id}"] [data-layer-toggle="visible"]`)?.click()
  }, layerId)
  await wait(700)
  const reShown = await geo(() => window.__cad3dGeo.objectVisual(window.__cad3dGeo.state().document.objects[0].id))
  expect(reShown !== null && reShown.selected === false, '再次点 eye 恢复显示', JSON.stringify(reShown))

  // 内联改名：双击图层行 → 行内 input（不是对话框）。
  await page.evaluate((id) => {
    document.querySelector(`[data-geo-layer-id="${id}"]`)?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  }, layerId)
  await wait(200)
  const renameInput = await page.$('[data-layer-inline-name]')
  expect(renameInput !== null, '双击图层名出现行内输入（不弹对话框）', String(renameInput !== null))
  if (renameInput !== null) {
    await renameInput.fill('P312-图层')
    await renameInput.press('Enter')
  }
  await wait(700)
  const renamed = await geo((id) => window.__cad3dGeo.state().document.layers.find((item) => item.id === id)?.name, layerId)
  expect(renamed === 'P312-图层', '图层行内改名写入 store', String(renamed))
  const visibleDialogCount = await page.evaluate(
    () =>
      [...document.querySelectorAll('[role="dialog"]')].filter((dialog) => {
        const rect = dialog.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && getComputedStyle(dialog).display !== 'none'
      }).length,
  )
  expect(visibleDialogCount === 0, '图层改名没有打开平台对话框', String(visibleDialogCount))

  // 内联改色：点色块出现 input[type=color]。
  await page.evaluate((id) => {
    document.querySelector(`[data-geo-layer-id="${id}"] [data-layer-action="color"]`)?.click()
  }, layerId)
  await wait(200)
  const colorInput = await page.$('[data-layer-inline-color]')
  expect(colorInput !== null, '图层颜色在行内出现取色控件（不弹对话框）', String(colorInput !== null))
  if (colorInput !== null) {
    await colorInput.evaluate((input) => {
      input.value = '#00ff88'
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  await wait(700)
  const colored = await geo((id) => window.__cad3dGeo.state().document.layers.find((item) => item.id === id)?.color, layerId)
  expect(colored === '#00ff88', '图层行内改色写入 store', String(colored))

  /* ───────── 3. 坐标轴 gizmo 字母底透明 ───────── */
  const diagnostics = await geo(() => window.__cad3dGeo.viewportDiagnostics())
  const labels = Array.isArray(diagnostics?.gizmoLabels) ? diagnostics.gizmoLabels : []
  expect(labels.length === 3, '坐标轴 gizmo 有 X/Y/Z 三个字母贴图', String(labels.length))
  expect(labels.every((label) => label.cornerAlpha === 0), '轴字母贴图角落 alpha=0（底透明）', JSON.stringify(labels.map((label) => label.cornerAlpha)))
  expect(labels.every((label) => label.alphaTest > 0), '轴字母材质启用 alphaTest 裁边', JSON.stringify(labels.map((label) => label.alphaTest)))

  /* ───────── 4. 实体：点选 / 框选 / Gumball / 树显隐 / 删除 ───────── */
  const solidSetup = await geo(async () => {
    const tool = window.__cad3dGeo
    await tool.solidSession.refreshStatus()
    await tool.solidSession.deleteAll()
    const created = await tool.solidSession.create('box')
    await new Promise((resolveWait) => setTimeout(resolveWait, 700))
    tool.zoomExtents?.()
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
    const body = tool.solidState().bodies[0]
    document.querySelector('[data-browser-tab="model"]')?.click()
    await new Promise((resolveWait) => setTimeout(resolveWait, 300))
    return {
      created,
      bodyId: body?.bodyId,
      info: tool.bodyInfo(body.bodyId),
      screen: tool.projectBody(body.bodyId),
      rows: [...document.querySelectorAll('[data-browser-solid]')].map((row) => row.getAttribute('data-solid-body-id')),
    }
  })
  expect(solidSetup.created.ok === true, '创建实体 box', JSON.stringify(solidSetup.created))
  expect(solidSetup.rows.includes(String(solidSetup.bodyId)), '实体出现在左栏模型树', JSON.stringify(solidSetup.rows))
  await page.mouse.click(solidSetup.screen.x, solidSetup.screen.y)
  await wait(800)
  const solidSelected = await geo(() => ({
    selected: window.__cad3dGeo.solidState().selectedBodyIds.map(String),
    gumball: window.__cad3dGeo.gumball(),
  }))
  expect(solidSelected.selected.length === 1, '单击选中实体', JSON.stringify(solidSelected.selected))
  expect(solidSelected.gumball?.visible === true && solidSelected.gumball?.target === 'external', '实体选中后显示 Gumball（外部目标）', JSON.stringify({ visited: solidSelected.gumball?.visible, target: solidSelected.gumball?.target }))
  expect(Array.isArray(solidSelected.gumball?.externalIds) && solidSelected.gumball.externalIds.includes(String(solidSetup.bodyId)), 'Gumball 目标绑定该实体 bodyId', JSON.stringify(solidSelected.gumball?.externalIds))
  const axis = solidSelected.gumball?.axes?.x
  const axisHit = axis === undefined ? null : await geo((point) => window.__cad3dGeo.gumballHitAt(point.x, point.y), axis)
  expect(axisHit?.axis === 'x' && axisHit?.kind === 'translate', 'Gumball X 轴可命中', JSON.stringify(axisHit))
  const solidBefore = solidSetup.info.min[0]
  if (axis !== undefined) {
    await page.mouse.move(axis.x, axis.y)
    await page.mouse.down()
    await page.mouse.move(axis.x + 60, axis.y, { steps: 8 })
    await wait(150)
    const drag = await geo(() => window.__cad3dGeo.gumballDrag())
    expect(drag?.target === 'external' && Array.isArray(drag?.externalIds), '实体 Gumball 拖拽进入外部目标态', JSON.stringify({ target: drag?.target, ids: drag?.externalIds }))
    await page.mouse.up()
    await wait(1500)
  }
  const solidAfter = await geo(() => window.__cad3dGeo.bodyInfo(window.__cad3dGeo.solidState().bodies[0].bodyId))
  expect(solidAfter.min[0] > solidBefore + 0.05, '实体 Gumball 拖拽真正写入内核（包围盒位移）', `${solidBefore} → ${solidAfter.min[0]}`)
  const solidBox = await geo(() => {
    const tool = window.__cad3dGeo
    tool.solidSession.selectBody(null)
    const canvas = document.querySelector('canvas.bio-cad3d-canvas').getBoundingClientRect()
    const result = tool.selectInRect({ start: { x: canvas.left + 10, y: canvas.top + 10 }, end: { x: canvas.right - 10, y: canvas.bottom - 10 } }, {})
    return { result, selected: tool.solidState().selectedBodyIds.map(String) }
  })
  expect(Array.isArray(solidBox.result.bodies) && solidBox.result.bodies.length === 1, '框选命中实体（窗口选择）', JSON.stringify(solidBox.result.bodies))
  expect(solidBox.selected.length === 1, '框选把实体写回产品选择', JSON.stringify(solidBox.selected))
  await page.evaluate(() => {
    const id = document.querySelector('[data-browser-solid]')?.getAttribute('data-solid-body-id')
    document.querySelector(`[data-solid-body-id="${id}"] [data-solid-toggle="visible"]`)?.click()
  })
  await wait(700)
  const solidHidden = await geo(() => {
    const tool = window.__cad3dGeo
    const body = tool.solidState().bodies[0]
    return { visible: body.visible, info: tool.bodyInfo(body.bodyId), pick: tool.pickBodyAt(tool.projectBody(body.bodyId).x, tool.projectBody(body.bodyId).y) }
  })
  expect(solidHidden.visible === false && solidHidden.info?.visible === false, '模型树眼睛隐藏实体', JSON.stringify({ state: solidHidden.visible, info: solidHidden.info?.visible }))
  expect(solidHidden.pick === null, '隐藏实体不可拾取', JSON.stringify(solidHidden.pick))
  await page.evaluate(() => {
    const id = document.querySelector('[data-browser-solid]')?.getAttribute('data-solid-body-id')
    document.querySelector(`[data-solid-body-id="${id}"] [data-solid-toggle="visible"]`)?.click()
  })
  await wait(500)
  const solidReShown = await geo(() => window.__cad3dGeo.solidState().bodies[0].visible)
  expect(solidReShown === true, '再次点眼睛恢复实体显示', String(solidReShown))
  await page.evaluate(() => {
    document.querySelector('[data-browser-solid]')?.click()
    document.querySelector('canvas.bio-cad3d-canvas')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
  })
  await wait(1200)
  const solidDeleted = await geo(() => ({ bodies: window.__cad3dGeo.solidState().bodies.map((body) => String(body.bodyId)), selected: window.__cad3dGeo.solidState().selectedBodyIds }))
  expect(solidDeleted.bodies.length === 0, 'Delete 删除实体（不再报“没有选中对象”）', JSON.stringify(solidDeleted))
  expect(solidDeleted.selected.length === 0, '删除实体后选择清空', JSON.stringify(solidDeleted.selected))
  await geo(async () => {
    const tool = window.__cad3dGeo
    await tool.solidSession.deleteAll()
    const created = await tool.solidSession.create('box')
    await new Promise((resolveWait) => setTimeout(resolveWait, 600))
    tool.solidSession.selectBody(created.bodyId)
    const command = await tool.commandLine.run('del')
    return command
  })
  await wait(1200)
  const commandDeleted = await geo(() => window.__cad3dGeo.solidState().bodies.map((body) => String(body.bodyId)))
  expect(commandDeleted.length === 0, '「删除」命令删除实体（命令语义不变）', JSON.stringify(commandDeleted))

  /* ───────── 5. SDF：树行 / 点选 / 框选 / Gumball / 显隐 / 删除 ───────── */
  // 文档里残留的曲线会在框选时一起进选择，而那会抢走 Gumball（文档对象
  // 优先是既有语义）。SDF 段用空文档，单独验证 SDF 的框选/拖拽。
  await resetDocument()
  await geo(async () => {
    const tool = window.__cad3dGeo
    const created = tool.sdfAddPrimitive('sphere', { r: 1 })
    return { created, preview: await tool.sdfPreview() }
  })
  await waitUntil(async () => (await geo(() => window.__cad3dGeo.sdfPreviewInfo()?.visible)) === true, 'SDF 预览就绪', 60000)
  await geo(() => window.__cad3dGeo.zoomExtents?.())
  await wait(600)
  const sdfSetup = await geo(() => {
    const tool = window.__cad3dGeo
    document.querySelector('[data-browser-tab="model"]')?.click()
    return {
      id: tool.sdfState().selectedId,
      preview: tool.sdfPreviewInfo(),
      rows: [...document.querySelectorAll('[data-browser-sdf]')].map((row) => row.getAttribute('data-sdf-object-id')),
      gumball: tool.gumball(),
    }
  })
  expect(sdfSetup.rows.includes(String(sdfSetup.id)), 'SDF 出现在左栏模型树', JSON.stringify(sdfSetup.rows))
  expect(sdfSetup.preview.visible === true, 'SDF 预览网格显示在视口', JSON.stringify(sdfSetup.preview))
  expect(sdfSetup.gumball?.target === 'external' && sdfSetup.gumball?.external === 'sdf', 'SDF 选中后显示 Gumball（外部目标）', JSON.stringify({ target: sdfSetup.gumball?.target, external: sdfSetup.gumball?.external }))
  const sdfBox = await geo(() => {
    const tool = window.__cad3dGeo
    const canvas = document.querySelector('canvas.bio-cad3d-canvas').getBoundingClientRect()
    const result = tool.selectInRect({ start: { x: canvas.left + 10, y: canvas.top + 10 }, end: { x: canvas.right - 10, y: canvas.bottom - 10 } }, {})
    return { result, selected: tool.sdfState().selectedId }
  })
  expect(Array.isArray(sdfBox.result.sdfs) && sdfBox.result.sdfs.length === 1, '框选命中 SDF', JSON.stringify(sdfBox.result.sdfs))
  expect(sdfBox.selected === sdfSetup.id, '框选写入 SDF 选择', String(sdfBox.selected))
  const freshSdfGumball = await geo(() => window.__cad3dGeo.gumball())
  const sdfAxis = freshSdfGumball?.axes?.y
  const sdfHit = sdfAxis === undefined ? null : await geo((point) => window.__cad3dGeo.gumballHitAt(point.x, point.y), sdfAxis)
  expect(sdfHit?.axis === 'y' && sdfHit?.kind === 'translate', 'SDF Gumball Y 轴可命中', JSON.stringify(sdfHit))
  const sdfBefore = sdfSetup.preview.bounds.max[1]
  if (sdfAxis !== undefined) {
    await page.mouse.move(sdfAxis.x, sdfAxis.y)
    await page.mouse.down()
    await page.mouse.move(sdfAxis.x, sdfAxis.y - 50, { steps: 8 })
    await wait(150)
    const drag = await geo(() => window.__cad3dGeo.gumballDrag())
    expect(drag?.target === 'external' && drag?.external === 'sdf', 'SDF Gumball 拖拽进入 SDF 外部目标态', JSON.stringify({ target: drag?.target, external: drag?.external }))
    await page.mouse.up()
    await wait(1800)
  }
  const sdfAfter = await geo(() => window.__cad3dGeo.sdfPreviewInfo())
  expect(sdfAfter.visible === true && sdfAfter.bounds.max[1] > sdfBefore + 0.05, 'SDF Gumball 拖拽后重新预览（包围盒位移）', `${sdfBefore} → ${sdfAfter.bounds?.max?.[1]}`)
  await page.evaluate(() => {
    const id = document.querySelector('[data-browser-sdf]')?.getAttribute('data-sdf-object-id')
    document.querySelector(`[data-sdf-object-id="${id}"] [data-sdf-toggle="visible"]`)?.click()
  })
  await wait(700)
  const sdfHidden = await geo(() => ({ state: window.__cad3dGeo.sdfState().objects[0]?.visible, preview: window.__cad3dGeo.sdfPreviewInfo() }))
  expect(sdfHidden.state === false && sdfHidden.preview.visible === false, '模型树眼睛隐藏 SDF（预览消失）', JSON.stringify({ state: sdfHidden.state, visible: sdfHidden.preview.visible }))
  await page.evaluate(() => {
    const id = document.querySelector('[data-browser-sdf]')?.getAttribute('data-sdf-object-id')
    document.querySelector(`[data-sdf-object-id="${id}"] [data-sdf-toggle="visible"]`)?.click()
  })
  await wait(700)
  const sdfShown = await geo(() => window.__cad3dGeo.sdfPreviewInfo())
  expect(sdfShown.visible === true, '再次点眼睛恢复 SDF 预览', JSON.stringify(sdfShown.visible))
  await page.evaluate(() => {
    document.querySelector('[data-browser-sdf]')?.click()
    document.querySelector('canvas.bio-cad3d-canvas')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
  })
  await wait(900)
  const sdfDeleted = await geo(() => ({ objects: window.__cad3dGeo.sdfState().objects.map((object) => object.id), selected: window.__cad3dGeo.sdfState().selectedId }))
  expect(sdfDeleted.objects.length === 0, 'Delete 删除 SDF 对象', JSON.stringify(sdfDeleted))
  expect(sdfDeleted.selected === null, '删除 SDF 后选择清空', String(sdfDeleted.selected))

  /* ───────── 6. DXF 导入：曲线选中高亮 ───────── */
  await resetDocument()
  const dxf = await geo(async (base64) => {
    const tool = window.__cad3dGeo
    const result = await tool.session.importDxf(base64)
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
    tool.zoomExtents?.()
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
    const state = tool.state()
    return {
      result,
      selected: state.selectedIds,
      objects: state.document.objects.map((object) => ({ id: object.id, kind: object.kind })),
      visuals: state.selectedIds.map((id) => tool.objectVisual(id)),
    }
  }, Buffer.from(makeDxf(), 'utf8').toString('base64'))
  expect(dxf.result.ok === true && dxf.objects.length >= 3, 'DXF 导入追加 LINE/多段线/圆', JSON.stringify(dxf.objects.map((object) => object.kind)))
  expect(dxf.selected.length === dxf.objects.length && dxf.selected.length > 0, 'DXF 导入后新曲线进入选择', `${dxf.selected.length}/${dxf.objects.length}`)
  expect(dxf.visuals.every((visual) => visual !== null && visual.selected === true), 'DXF 选中曲线有高亮（objectVisual.selected）', JSON.stringify(dxf.visuals.map((visual) => visual?.selected)))
  const unselectedVisual = await geo(() => {
    const tool = window.__cad3dGeo
    const before = tool.objectVisual(tool.state().selectedIds[0])
    tool.select(null)
    const after = tool.objectVisual(tool.state().document.objects[0].id)
    return { before, after }
  })
  expect(unselectedVisual.after !== null && unselectedVisual.after.selected === false, '取消选择后 DXF 曲线恢复未选中色', JSON.stringify(unselectedVisual.after))
  expect(
    JSON.stringify(unselectedVisual.before?.color ?? unselectedVisual.before?.colors) !==
      JSON.stringify(unselectedVisual.after?.color ?? unselectedVisual.after?.colors),
    'DXF 选中/未选中颜色不同',
    JSON.stringify({ before: unselectedVisual.before?.color ?? unselectedVisual.before?.colors, after: unselectedVisual.after?.color ?? unselectedVisual.after?.colors }),
  )

  /* ───────── 7. 快捷键 / 命令栏 / 收起按钮 / F2 / 主题 / toast ───────── */
  await page.evaluate(() => document.querySelector('canvas.bio-cad3d-canvas')?.focus?.())
  await page.keyboard.press('Control+a')
  await wait(400)
  const ctrlA = await geo(() => ({ selected: window.__cad3dGeo.state().selectedIds.length, text: window.getSelection()?.toString() ?? '' }))
  expect(ctrlA.selected > 0, 'Ctrl+A 全选几何对象', String(ctrlA.selected))
  expect(ctrlA.text === '', 'Ctrl+A 不选中页面文字', JSON.stringify(ctrlA.text))
  const heightsBeforeF2 = await page.locator('[data-role="bottom-dock"]').evaluate((element) => Number.parseFloat(getComputedStyle(element).height))
  await page.keyboard.press('F2')
  await wait(400)
  const heightsAfterF2 = await page.locator('[data-role="bottom-dock"]').evaluate((element) => Number.parseFloat(getComputedStyle(element).height))
  expect(Math.abs(heightsAfterF2 - heightsBeforeF2) < 2, 'F2 不再把底部命令标签展开到更大高度', `${heightsBeforeF2} → ${heightsAfterF2}`)
  expect((await page.locator('[data-role="dock-collapse"]').count()) === 0, '底栏不再有收起按钮（只由状态栏控制）', String(await page.locator('[data-role="dock-collapse"]').count()))
  expect((await page.locator('.bio-slot-right .bio-slot-actions .bio-icon-button').count()) === 0, '右栏不再有收起按钮（只由状态栏控制）', String(await page.locator('.bio-slot-right .bio-slot-actions .bio-icon-button').count()))
  const collapseViaStatus = await page.evaluate(() => {
    const button = document.querySelector('[data-role="status-toggle-bottom"]')
    if (button === null) return 'missing'
    button.click()
    return 'clicked'
  })
  await wait(400)
  const dockHidden = (await page.locator('[data-role="dock-content"]').isVisible()) === false
  expect(collapseViaStatus === 'clicked' && dockHidden, '状态栏按钮仍能收起底栏', `${collapseViaStatus}/${dockHidden}`)
  await page.evaluate(() => document.querySelector('[data-role="status-toggle-bottom"]')?.click())
  await wait(300)

  await geo(() => window.__cad3dGeo.commandLine.run('selectall'))
  await wait(500)
  const historyText = await page.evaluate(() => document.querySelector('.bio-cmd-dock-history')?.textContent ?? '')
  expect(!historyText.includes('已执行'), '命令执行后不再显示“已执行：xxx”', historyText.slice(-80))
  const commandIds = await geo(() => window.__cad3dGeo.commandIds())
  expect(!commandIds.includes('cad3d.geo.move'), '「移动点」命令已移除', String(commandIds.includes('cad3d.geo.move')))
  const hints = await geo(() => ({
    move: window.__cad3dGeo.commandHint('cad3d.edit.move'),
    copy: window.__cad3dGeo.commandHint('cad3d.edit.copy'),
    rotate: window.__cad3dGeo.commandHint('cad3d.edit.rotate'),
    scale: window.__cad3dGeo.commandHint('cad3d.edit.scale'),
    mirror: window.__cad3dGeo.commandHint('cad3d.edit.mirror'),
    array: window.__cad3dGeo.commandHint('cad3d.edit.array'),
  }))
  expect(Object.values(hints).every((hint) => hint.includes('选取要')), '移动/复制/旋转/缩放/镜像/阵列提示对齐 Rhino（选取要…对象）', JSON.stringify(Object.fromEntries(Object.entries(hints).map(([key, value]) => [key, value.slice(0, 14)]))))
  expect((await page.locator('[data-command-id="cad3d.geo.mesh-import"]').count()) === 0, 'Ribbon 网格页没有「导入网格」按钮', String(await page.locator('[data-command-id="cad3d.geo.mesh-import"]').count()))
  expect((await page.locator('[data-command-id="cad3d.geo.mesh-export"]').count()) === 0, 'Ribbon 网格页没有「导出网格」按钮', String(await page.locator('[data-command-id="cad3d.geo.mesh-export"]').count()))
  const theme = await geo(() => ({
    preference: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    resolved: document.documentElement.dataset.theme,
  }))
  expect(theme.resolved === theme.preference, '主题默认跟随系统（data-theme = prefers-color-scheme）', JSON.stringify(theme))
  const toast = await geo(() => {
    const host = document.querySelector('.bio-toasts')
    if (host === null) return null
    const rect = host.getBoundingClientRect()
    return {
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      centerX: Math.round(rect.left + rect.width / 2),
      viewportCenterX: Math.round(window.innerWidth / 2),
    }
  })
  expect(toast !== null && toast.top < 220 && toast.bottom < 600, '短暂信息提示移到视图顶部（不再右下角）', JSON.stringify(toast))
  expect(toast !== null && Math.abs(toast.centerX - toast.viewportCenterX) <= 2, '提示条水平居中（视图顶部中间）', JSON.stringify(toast))

  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p312-final.png') })
  note('SHOT p312-final.png')

  const unexpectedConsole = consoleErrors.filter(
    (entry) =>
      !/favicon|404 \(Not Found\)|Failed to load resource/.test(entry.text) &&
      !entry.url.includes('/favicon') &&
      !entry.url.includes('/api/struct/state'),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', JSON.stringify(unexpectedConsole.slice(0, 2)))
} catch (error) {
  fatal = error
  note(`EXCEPTION ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note(`\nP312 验收：${passed}/${checks.length} PASS${failed === 0 ? '' : `，${failed} FAIL`}`)
  if (fatal !== null) note(`致命错误：${fatal instanceof Error ? fatal.message : String(fatal)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  note(`日志：${LOG_PATH}`)
  try {
    await browser?.close()
  } catch {
    // 浏览器已退出。
  }
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(300)
    if (server.child.exitCode === null) server.child.kill('SIGKILL')
  }
  if (failed > 0 || fatal !== null) process.exitCode = 1
}
