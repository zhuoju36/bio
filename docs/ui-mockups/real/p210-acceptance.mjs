/**
 * P210 真机验收：三维剪贴板（复制/剪切/粘贴，含快捷键与跨文档）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p210-acceptance.mjs
 *
 * 自起演示服务（端口 5273，隔离 /tmp/p210-arch-*，BIO_PROFILE=arch-scheme）：
 *  ① API 造 4 个点（第 4 个故意不被引用）+ 直线 + 圆 + 拉伸面；
 *  ② 选中线/圆/面 → 真实 Ctrl+C：快照含依赖点、不含无关点；文档与 undo 不变；
 *  ③ Ctrl+V：新 id、引用全部指向新对象、坐标不变、图层保留、恰好一条 undo；
 *  ④ Ctrl+X：原对象删除（一条 undo），剪贴板保留；Ctrl+V 恢复为新 id；
 *  ⑤ 源层存在：把对象移到 ly-2、当前层切回 ly-1 再粘贴 → 仍落在 ly-2
 *     （create 只进当前层，归位多一条 undo，提示里明说）；
 *  ⑥ 损坏 localStorage → Ctrl+V 原文报错、文档零写入；
 *  ⑦ 新建文档（跨文档）：没有 ly-2 → 回退当前层 ly-1；补建 ly-2 后 → 保留；
 *  ⑧ 命令行输入框内 Ctrl+C / Ctrl+V 不触发（焦点在 input 时不抢快捷键）；
 *  ⑨ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 /tmp/p210-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'
import { activateTabForCommand } from './ribbon-helper.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P210_PORT ?? 5273)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p210-arch-data'
const WORKSPACE_DIR = '/tmp/p210-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p210-verify-log.txt')
const CLIPBOARD_KEY = 'bio.cad3d.clipboard.v1'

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
      if (state.status === 200) return state
    } catch {
      // 服务未就绪。
    }
    await wait(300)
  }
  return null
}

/** 与 client/geo-clipboard.js 同口径的“对象引用了哪些 id”。 */
function refIdsOf(object) {
  const ids = []
  const push = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (Array.isArray(item)) for (const nested of item) ids.push(nested)
        else ids.push(item)
      }
    } else if (typeof value === 'string') {
      ids.push(value)
    }
  }
  switch (object.kind) {
    case 'line':
      push([object.start, object.end])
      break
    case 'polyline':
      push(object.points)
      break
    case 'circle':
    case 'ellipse':
      push(object.center)
      break
    case 'arc':
      push([object.start, object.through, object.end])
      break
    case 'spline':
      push(object.fitPoints)
      break
    case 'nurbs-curve':
      push(object.controlPoints)
      break
    case 'trimmed-curve':
    case 'offset-curve':
      push(object.source)
      break
    case 'planar-surface':
      push([object.origin, object.u, object.v])
      break
    case 'extrude-surface':
    case 'revolve-surface':
      push(object.profile)
      break
    case 'loft-surface':
      push(object.sections)
      break
    case 'sweep-surface':
      push(object.profile)
      push(object.path)
      break
    case 'patch-surface':
      push(object.boundaries)
      break
    default:
      break
  }
  return ids.filter((id) => typeof id === 'string')
}

function sameVec(a, b) {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === 3 &&
    b.length === 3 &&
    a.every((value, index) => Math.abs(value - b[index]) < 1e-9)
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

  /* ───────── ① API 造夹具：4 点 + 线 + 圆 + 拉伸面 ───────── */
  const fixture = await postJson('/api/geo/objects/batch', {
    objects: [
      { kind: 'point', point: [0, 0, 0] },
      { kind: 'point', point: [2, 0, 0] },
      { kind: 'point', point: [0, 2, 0] },
      { kind: 'point', point: [5, 5, 5] },
      { kind: 'line', start: 'pt-1', end: 'pt-2' },
      { kind: 'circle', center: 'pt-1', normal: [0, 0, 1], radius: 1 },
      {
        kind: 'extrude-surface',
        profile: ['pt-1', 'pt-2', 'pt-3'],
        vector: [0, 0, 2],
      },
    ],
  })
  expect(fixture.status === 200, 'API 初始化夹具（4 点/线/圆/拉伸面）', String(fixture.status))
  const lineId = 'cv-1'
  const circleId = 'cv-2'
  const surfaceId = 'sf-1'
  const unusedPointId = 'pt-4'
  expect(
    (fixture.json?.document?.objects ?? []).length === 7,
    '夹具对象数 = 7',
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
  await waitUntil(async () => (await geoState()).loaded === true, '几何文档加载完成')
  await waitUntil(
    async () => (await geoState()).document.objects.length === 7,
    'UI 同步 7 个夹具对象',
  )

  /* ───────── 页面辅助 ───────── */
  async function geoState() {
    return page.evaluate(() => window.__cad3dGeo.state())
  }
  const historyDepth = async () => (await geoState()).history.depth
  const objectCount = async () => (await geoState()).document.objects.length
  const objectOf = (id) =>
    page.evaluate(
      (objectId) =>
        window.__cad3dGeo.state().document.objects.find((object) => object.id === objectId) ??
        null,
      id,
    )
  const selectMany = (ids) =>
    page.evaluate((list) => window.__cad3dGeo.selectMany(list), ids)
  const selectedIds = () => page.evaluate(() => window.__cad3dGeo.selectedIds())
  const clipboard = () => page.evaluate(() => window.__cad3dGeo.clipboard())
  const currentLayerId = async () =>
    page.evaluate(() => window.__cad3dGeo.currentLayer()?.id ?? null)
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
  const pressShortcut = async (key) => {
    await page.keyboard.press(key)
    await wait(260)
  }
  const createLayer = (name) =>
    page.evaluate((layerName) => window.__cad3dGeo.session.createLayer({ name: layerName }), name)
  const assignLayer = (ids, layerId) =>
    page.evaluate(
      (payload) =>
        window.__cad3dGeo.session.assignLayer(payload.ids, payload.layerId),
      { ids, layerId },
    )
  const setCurrentLayer = (layerId) =>
    page.evaluate((id) => window.__cad3dGeo.session.setCurrentLayer(id), layerId)
  const newDocument = () => page.evaluate(() => window.__cad3dGeo.session.newDocument())

  await page.evaluate(() => {
    window.__cad3dGeo.zoomExtents()
    window.__cad3dGeo.setView('top')
  })
  await wait(400)

  /* ───────── ② 命令注册 + 快捷键复制 ───────── */
  await activateTabForCommand(page, 'cad3d.edit.copy-clipboard')
  await wait(300)
  // 功能区很长：把剪贴板按钮滚进可视区，截图里能直接看到「编辑」组。
  await page
    .locator('.bio-shell-ribbon-button[data-command="cad3d.edit.copy-clipboard"]')
    .scrollIntoViewIfNeeded()
  await wait(200)
  const commandTitles = {
    'cad3d.edit.copy-clipboard': '复制到剪贴板',
    'cad3d.edit.cut-clipboard': '剪切',
    'cad3d.edit.paste-clipboard': '粘贴',
    'cad3d.edit.clipboard-clear': '清空剪贴板',
  }
  for (const [commandId, title] of Object.entries(commandTitles)) {
    const button = page.locator(`.bio-shell-ribbon-button[data-command="${commandId}"]`)
    expect((await button.count()) === 1, `功能区注册 ${commandId}`)
    const label = await button.locator('.bio-shell-ribbon-title').innerText()
    expect(label.trim() === title, `命令标题「${title}」`, label)
  }
  expect(
    (await page.locator('.bio-shell-ribbon-button[data-command="cad3d.edit.copy"]').count()) === 1,
    '既有「复制…」（偏移复制）保留、未被覆盖',
  )
  expect(
    (await clipboard()).hasContent === false,
    '初始剪贴板为空',
  )
  const pasteButton = page.locator(
    '.bio-shell-ribbon-button[data-command="cad3d.edit.paste-clipboard"]',
  )
  expect(
    (await pasteButton.getAttribute('aria-disabled')) === 'true',
    '剪贴板为空时粘贴命令禁用',
  )
  expect(
    /剪贴板为空/.test((await pasteButton.getAttribute('title')) ?? ''),
    '粘贴禁用原因写明剪贴板为空',
    (await pasteButton.getAttribute('title')) ?? '',
  )

  await selectMany([lineId, circleId, surfaceId])
  const depthBeforeCopy = await historyDepth()
  const countBeforeCopy = await objectCount()
  await pressShortcut('Control+c')
  const copied = await waitUntil(async () => {
    const state = await clipboard()
    return state.hasContent && state.payload !== null ? state : null
  }, 'Ctrl+C 写入剪贴板')
  const payload = copied.payload
  expect(
    JSON.stringify(payload.rootIds) === JSON.stringify([lineId, circleId, surfaceId]),
    'Ctrl+C 根对象 = 选中的线/圆/面',
    JSON.stringify(payload.rootIds),
  )
  const copiedIds = payload.objects.map((object) => object.id)
  for (const id of ['pt-1', 'pt-2', 'pt-3', lineId, circleId, surfaceId]) {
    expect(copiedIds.includes(id), `剪贴板包含依赖/根对象 ${id}`)
  }
  expect(
    !copiedIds.includes(unusedPointId),
    '剪贴板不包含未引用、未选中的无关点',
    copiedIds.join(','),
  )
  expect(payload.objects.length === 6, '剪贴板对象数 = 6（3 依赖点 + 3 根）', String(payload.objects.length))
  expect((await objectCount()) === countBeforeCopy, '复制不改文档', `${countBeforeCopy} → ${await objectCount()}`)
  expect((await historyDepth()) === depthBeforeCopy, '复制不产生 undo')
  expect(/已复制到剪贴板/.test(await toasts()), '复制提示出现', (await toasts()).slice(-160))
  await waitUntil(
    async () => (await pasteButton.getAttribute('aria-disabled')) === 'false',
    '复制后粘贴命令启用',
  )
  expect(true, '复制后粘贴命令启用')
  await screenshot('p210-01-copied.png')

  /* ───────── ③ 粘贴：新 id/坐标一致/自包含/一条 undo ───────── */
  const beforePaste = await geoState()
  const expectedPasteIds = [
    `pt-${beforePaste.document.counters.point + 1}`,
    `pt-${beforePaste.document.counters.point + 2}`,
    `pt-${beforePaste.document.counters.point + 3}`,
    `cv-${beforePaste.document.counters.curve + 1}`,
    `cv-${beforePaste.document.counters.curve + 2}`,
    `sf-${beforePaste.document.counters.surface + 1}`,
  ]
  await pressShortcut('Control+v')
  await waitUntil(async () => (await objectCount()) === countBeforeCopy + 6, 'Ctrl+V 写入 6 个对象')
  const afterPaste = await geoState()
  expect((await historyDepth()) === depthBeforeCopy + 1, '粘贴恰好一条 undo', `${depthBeforeCopy} → ${await historyDepth()}`)
  const pastedIds = afterPaste.document.objects.map((object) => object.id)
  expect(
    expectedPasteIds.every((id) => pastedIds.includes(id)),
    '粘贴按计数器分配新 id',
    expectedPasteIds.join(','),
  )
  const newLine = afterPaste.document.objects.find(
    (object) => object.id === `cv-${beforePaste.document.counters.curve + 1}`,
  )
  expect(newLine !== undefined && newLine.kind === 'line', '新直线已创建')
  const newPointIds = new Set(expectedPasteIds.filter((id) => id.startsWith('pt-')))
  const newObjectIds = new Set(expectedPasteIds)
  expect(
    refIdsOf(newLine).every((ref) => newPointIds.has(ref)),
    '新直线引用新点 id（不是旧点）',
    refIdsOf(newLine).join(','),
  )
  const newStart = afterPaste.document.objects.find((object) => object.id === newLine.start)
  const newEnd = afterPaste.document.objects.find((object) => object.id === newLine.end)
  expect(sameVec(newStart?.point, [0, 0, 0]) && sameVec(newEnd?.point, [2, 0, 0]), '粘贴保持原坐标（线端点）')
  const newCircle = afterPaste.document.objects.find(
    (object) => object.id === `cv-${beforePaste.document.counters.curve + 2}`,
  )
  const newCircleCenter = afterPaste.document.objects.find(
    (object) => object.id === newCircle?.center,
  )
  expect(
    newCircle?.kind === 'circle' && sameVec(newCircleCenter?.point, [0, 0, 0]),
    '圆的新圆心坐标与旧圆心一致',
  )
  const createdObjects = afterPaste.document.objects.filter((object) =>
    newObjectIds.has(object.id),
  )
  expect(createdObjects.length === 6, '新增对象数 = 6', String(createdObjects.length))
  expect(
    createdObjects.every((object) => refIdsOf(object).every((ref) => newObjectIds.has(ref))),
    '粘贴结果引用自包含（不指向旧对象）',
  )
  expect(
    createdObjects.every((object) => object.layerId === 'ly-1'),
    '同层粘贴保留当前层 ly-1',
  )
  const selectedAfterPaste = await selectedIds()
  expect(
    selectedAfterPaste.length === 3 &&
      selectedAfterPaste.includes(`cv-${beforePaste.document.counters.curve + 1}`) &&
      selectedAfterPaste.includes(`cv-${beforePaste.document.counters.curve + 2}`) &&
      selectedAfterPaste.includes(`sf-${beforePaste.document.counters.surface + 1}`),
    '粘贴后选中新根对象',
    JSON.stringify(selectedAfterPaste),
  )
  expect(/一条 undo/.test(await toasts()) && /粘贴/.test(await toasts()), '粘贴提示含一条 undo', (await toasts()).slice(-200))
  await screenshot('p210-02-pasted.png')

  /* ───────── ④ 剪切 → 删除一条 undo → 粘回新 id ───────── */
  await selectMany([lineId])
  const depthBeforeCut = await historyDepth()
  await pressShortcut('Control+x')
  await waitUntil(async () => (await objectOf(lineId)) === null, 'Ctrl+X 删除原直线')
  expect((await objectCount()) === countBeforeCopy + 5, '剪切删除 1 个对象（依赖点保留）', String(await objectCount()))
  expect((await historyDepth()) === depthBeforeCut + 1, '剪切删除恰好一条 undo')
  const cutClipboard = await clipboard()
  expect(
    JSON.stringify(cutClipboard.payload.rootIds) === JSON.stringify([lineId]),
    '剪切后剪贴板根对象 = 被剪线',
    JSON.stringify(cutClipboard.payload.rootIds),
  )
  expect(/已剪切/.test(await toasts()), '剪切提示出现', (await toasts()).slice(-160))

  const beforeRestore = await geoState()
  await pressShortcut('Control+v')
  await waitUntil(async () => (await objectCount()) === countBeforeCopy + 8, 'Ctrl+V 恢复剪切对象')
  const restoredCurveId = `cv-${beforeRestore.document.counters.curve + 1}`
  const restored = await objectOf(restoredCurveId)
  expect(restored?.kind === 'line', '剪切后粘贴得到新 id 的直线', restoredCurveId)
  expect((await historyDepth()) === depthBeforeCut + 2, '粘回剪切对象一条 undo')
  const restoredStart = await objectOf(restored.start)
  const restoredEnd = await objectOf(restored.end)
  expect(
    sameVec(restoredStart?.point, [0, 0, 0]) && sameVec(restoredEnd?.point, [2, 0, 0]),
    '粘回的直线坐标与剪切前一致',
  )
  expect(/粘贴/.test(await toasts()), '粘回提示出现', (await toasts()).slice(-160))
  await screenshot('p210-03-cut-paste.png')

  /* ───────── ⑤ 源层存在：保留 ly-2（归位多一条 undo） ───────── */
  const layerCreated = await createLayer('施工图')
  expect(layerCreated.ok === true && layerCreated.id === 'ly-2', '新建源层 ly-2', JSON.stringify(layerCreated))
  await assignLayer([restoredCurveId, restored.start, restored.end], 'ly-2')
  const movedToLayer2 = await objectOf(restoredCurveId)
  expect(movedToLayer2.layerId === 'ly-2', '剪切后的直线已移到 ly-2', movedToLayer2.layerId)
  expect((await currentLayerId()) === 'ly-1', '当前层仍为 ly-1')

  await selectMany([restoredCurveId])
  await pressShortcut('Control+c')
  const layerClipboard = await waitUntil(async () => {
    const state = await clipboard()
    return state.payload?.objects?.every((object) => object.layerId === 'ly-2') ? state : null
  }, '复制 ly-2 对象')
  const layerPasteExpected = [
    `pt-${beforeRestore.document.counters.point + 3}`,
    `pt-${beforeRestore.document.counters.point + 4}`,
    `cv-${beforeRestore.document.counters.curve + 2}`,
  ]
  const depthBeforeLayerPaste = await historyDepth()
  await pressShortcut('Control+v')
  await waitUntil(
    async () => (await objectCount()) === countBeforeCopy + 11,
    '粘贴 ly-2 来源对象',
  )
  const afterLayerPaste = await geoState()
  expect(
    (await historyDepth()) === depthBeforeLayerPaste + 2,
    '源层不同：创建 + 归位 = 两条 undo（提示已说明）',
    `${depthBeforeLayerPaste} → ${await historyDepth()}`,
  )
  const layerPastedObjects = afterLayerPaste.document.objects.filter((object) =>
    layerPasteExpected.includes(object.id),
  )
  expect(layerPastedObjects.length === 3, 'ly-2 粘贴新增 3 个对象', String(layerPastedObjects.length))
  expect(
    layerPastedObjects.every((object) => object.layerId === 'ly-2'),
    '源层在目标文档存在 → 保留 ly-2',
    layerPastedObjects.map((object) => `${object.id}:${object.layerId}`).join(','),
  )
  expect(
    JSON.stringify((await selectedIds())) ===
      JSON.stringify([`cv-${beforeRestore.document.counters.curve + 2}`]),
    'ly-2 粘贴后选中新根',
  )
  expect(/移动对象到图层/.test(await toasts()), '归位提示出现', (await toasts()).slice(-220))
  expect(layerClipboard.payload.objects.length === 3, 'ly-2 剪贴板含依赖共 3 个对象')
  await screenshot('p210-04-layer-preserved.png')

  /* ───────── ⑥ 损坏剪贴板：原文报错、零写入 ───────── */
  await page.evaluate((key) => localStorage.setItem(key, '{broken'), CLIPBOARD_KEY)
  const countBeforeCorrupt = await objectCount()
  const depthBeforeCorrupt = await historyDepth()
  await clearToasts()
  await wait(120)
  await pressShortcut('Control+v')
  const corruptToast = await waitUntil(async () => {
    const text = await toasts()
    return /剪贴板数据已损坏/.test(text) ? text : null
  }, '损坏剪贴板报错')
  expect(/不是合法 JSON/.test(corruptToast), '损坏 JSON 给出原文', corruptToast.slice(-160))
  expect((await objectCount()) === countBeforeCorrupt, '损坏剪贴板零写入（对象数不变）')
  expect((await historyDepth()) === depthBeforeCorrupt, '损坏剪贴板不产生 undo')

  // 重新复制 ly-2 对象，供跨文档粘贴使用。
  const layerRootId = `cv-${beforeRestore.document.counters.curve + 2}`
  await selectMany([layerRootId])
  await pressShortcut('Control+c')
  await waitUntil(async () => {
    const state = await clipboard()
    return JSON.stringify(state.payload?.rootIds ?? []) === JSON.stringify([layerRootId])
  }, '恢复剪贴板内容')

  /* ───────── ⑦ 跨文档：源层不存在 → 回退当前层 ───────── */
  const newDocResult = await newDocument()
  await waitUntil(async () => {
    const state = await geoState()
    return state.loaded === true && state.document.objects.length === 0
  }, '新建空文档')
  expect(newDocResult.ok === true && (await historyDepth()) === 0, '新文档历史清零')
  await clearToasts()
  await pressShortcut('Control+v')
  await waitUntil(async () => (await objectCount()) === 3, '跨文档粘贴新文档')
  const crossPaste = await geoState()
  expect(
    crossPaste.document.objects.some((object) => object.id === 'pt-1') &&
      crossPaste.document.objects.some((object) => object.id === 'pt-2') &&
      crossPaste.document.objects.some((object) => object.id === 'cv-1'),
    '跨文档按新文档计数器从 1 编号',
    crossPaste.document.objects.map((object) => object.id).join(','),
  )
  expect(
    crossPaste.document.objects.every((object) => object.layerId === 'ly-1'),
    '目标文档没有 ly-2 → 回退当前层 ly-1',
  )
  expect((await historyDepth()) === 1, '跨文档同层粘贴一条 undo')
  expect(/一条 undo/.test(await toasts()), '跨文档粘贴提示出现', (await toasts()).slice(-160))
  await screenshot('p210-05-cross-doc-fallback.png')

  /* ───────── ⑧ 跨文档 + 目标已有 ly-2 → 保留 ───────── */
  const crossLayer = await createLayer('施工图')
  expect(crossLayer.ok === true && crossLayer.id === 'ly-2', '目标文档补建 ly-2', JSON.stringify(crossLayer))
  const depthBeforeCrossLayerPaste = await historyDepth()
  await clearToasts()
  await pressShortcut('Control+v')
  await waitUntil(async () => (await objectCount()) === 6, '跨文档粘贴保留层')
  const crossLayerState = await geoState()
  const crossLayerObjects = crossLayerState.document.objects.filter((object) =>
    ['pt-3', 'pt-4', 'cv-2'].includes(object.id),
  )
  expect(crossLayerObjects.length === 3, '第二次跨文档粘贴新增 3 个对象', String(crossLayerObjects.length))
  expect(
    crossLayerObjects.every((object) => object.layerId === 'ly-2'),
    '目标文档已有 ly-2 → 跨文档粘贴保留源层',
    crossLayerObjects.map((object) => `${object.id}:${object.layerId}`).join(','),
  )
  expect(
    (await historyDepth()) === depthBeforeCrossLayerPaste + 2,
    '跨文档归位 = 创建 + 移动图层两条 undo',
  )
  await screenshot('p210-06-cross-doc-layer.png')

  /* ───────── ⑨ 输入框内快捷键不抢 ───────── */
  await page.evaluate(() => window.__cad3dGeo.commandLine.open())
  await page.locator('.bio-cad3d-commandline-input').focus()
  const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? '')
  expect(focusedTag === 'INPUT', '焦点在命令行输入框', focusedTag)
  const clipboardBeforeInput = JSON.stringify(await clipboard())
  const countBeforeInput = await objectCount()
  const depthBeforeInput = await historyDepth()
  await clearToasts()
  await pressShortcut('Control+c')
  await wait(220)
  expect(
    JSON.stringify(await clipboard()) === clipboardBeforeInput,
    '输入框内 Ctrl+C 不触发剪贴板复制',
  )
  await pressShortcut('Control+v')
  await wait(220)
  expect((await objectCount()) === countBeforeInput, '输入框内 Ctrl+V 不粘贴')
  expect((await historyDepth()) === depthBeforeInput, '输入框内快捷键不产生 undo')
  expect((await toasts()) === '', '输入框内快捷键不弹剪贴板提示', (await toasts()).slice(-160))
  await page.evaluate(() => window.__cad3dGeo.commandLine.close())
  await page.evaluate(() => document.activeElement?.blur?.())
  await screenshot('p210-07-input-focus.png')

  /* ───────── ⑩ 控制台/原生对话框 ───────── */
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
    await wait(400)
  }
}

const passed = checks.filter((check) => check.pass).length
const failed = checks.length - passed
const lines = [
  '# P210 三维剪贴板（复制/剪切/粘贴，含快捷键与跨文档）真机验收日志',
  `时间：${new Date().toISOString()}`,
  `端口：${PORT}（BIO_PROFILE=arch-scheme）`,
  `结果：${failed === 0 && fatal === null ? 'PASS' : 'FAIL'}（${passed} / ${checks.length}）`,
  '',
  ...checks.map(
    (check) => `${check.pass ? 'PASS' : 'FAIL'} ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`,
  ),
]
if (fatal !== null) lines.push('', `FATAL：${fatal}`)
writeFileSync(LOG_PATH, `${lines.join('\n')}\n`)
console.log(`\n${failed === 0 && fatal === null ? 'PASS' : 'FAIL'} ${passed} / ${checks.length}`)
if (fatal !== null) console.error(fatal)
process.exit(failed === 0 && fatal === null ? 0 : 1)
