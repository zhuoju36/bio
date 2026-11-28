/**
 * P157 真机验收：Ribbon「视图」页的面显示三模式（线框 / 填充 / 隐藏），
 * 以及变形视图里的**填充面按位移着色**。
 *
 * 端口 5218，数据/工作区 /tmp/p157-* 隔离；夹具 examples/three-story-frame.project.json
 * （三层框架，含 16 块板/墙）。
 *
 * 断言口径：
 *  - 面的模式与框架 displayMode **独立**（都不是只看 store 字段，而是看画布
 *    对象数、拾取结果与画布哈希）；
 *  - 变形填充面的**顶点位置 = 位移后角点**、**顶点色 = 与框架同源的
 *    range/mode 映射**（用同一个纯函数复算，逐顶点比较）；
 *  - 切面模式**不重建框架**（线框批次 uuid 不变）、**不重新求解**（solve 请求数不变）；
 *  - 隐藏的面不可拾取；刷新页面后模式从 localStorage 恢复。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PROJECT_SRC = resolve(DEMO_DIR, 'examples/three-story-frame.project.json')
const PORT = Number(process.env.BIO_P157_PORT ?? 5218)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p157-data'
const WORKSPACE_DIR = '/tmp/p157-workspace'
const WORKSPACE_NAME = '三层框架示例'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE = process.env.FEMRS_MODULE ?? '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p157-verify-log.txt')
const STORAGE_KEY = 'bio-plugin-struct.display.v1'

const log = []
const checks = []
const note = (line) => { log.push(line); console.log(line) }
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
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8')
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.on('data', (chunk) => {
      buffer += chunk
      const lines = buffer.split('\n'); buffer = lines.pop() ?? ''
      for (const line of lines) serverLines.push(line)
    })
  }
}
async function waitServer() {
  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) throw new Error('服务装配失败')
    await wait(200)
  }
  throw new Error('服务 180s 内未启动')
}
async function stopServer() {
  const proc = child; child = null
  if (proc === null) return
  await new Promise((done) => {
    let settled = false
    const finish = () => { if (!settled) { settled = true; done() } }
    proc.once('exit', finish)
    try { proc.kill('SIGTERM') } catch { finish() }
    setTimeout(finish, 5000)
  })
}

/** 顶点色/位置的逐值比较：Float32 存储有 ~1e-7 的相对误差。 */
const closeEnough = (actual, expected, tolerance = 1e-5) =>
  actual.length === expected.length &&
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)

/** 颜色数组去重（每 3 个分量一个颜色），用于"不是整面单色"的断言。 */
const uniqueColors = (colors) => {
  const seen = new Set()
  for (let index = 0; index + 2 < colors.length; index += 3) {
    seen.add(colors.slice(index, index + 3).map((value) => value.toFixed(5)).join(','))
  }
  return seen.size
}

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(PROJECT_DIR, { recursive: true })
  copyFileSync(PROJECT_SRC, join(PROJECT_DIR, 'project.json'))
  note(`夹具 ${PROJECT_SRC} → ${PROJECT_DIR}/project.json`)

  child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: { ...process.env, PORT: String(PORT), BIO_DATA_DIR: DATA_DIR, BIO_WORKSPACE_DIR: WORKSPACE_DIR, FEMRS_MODULE },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  wire(child)
  await waitServer()
  note(`服务 PID=${child.pid} 端口 ${PORT}`)

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  let solveRequests = 0
  page.on('request', (request) => {
    if (request.url().includes('/api/solve')) solveRequests += 1
  })

  const openWorkspace = async () => {
    await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
    await wait(1200)
    const response = page.waitForResponse(
      (item) => item.url().includes('/api/state') && item.status() === 200,
      { timeout: 60_000 },
    )
    await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
    await response
    await wait(2500)
  }
  await openWorkspace()

  const solved = await page.evaluate(async () => {
    const { store, applySolutionPayload } = await import('/plugins/bio-plugin-struct/store.js')
    const res = await fetch('/api/solve/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ document: store.document, workspace: store.workspaceId }),
    })
    const lines = (await res.text()).split('\n').map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line))
    const line = lines.find((item) => item.type === 'result')
    const error = lines.find((item) => item.type === 'error')
    if (line === undefined) return { ok: false, error, cases: [] }
    const payload = line.result ?? line.payload ?? line
    applySolutionPayload(payload)
    return { ok: true, cases: (payload.cases ?? []).map((item) => item.name) }
  })
  // 求解完成通知是平台 toast，会盖在画布上；等它消失后再开始 canvas 哈希比较，
  // 否则"初始线框"与"切回来"的差异会混进提示条文字。
  await wait(6000)
  expect(solved.ok === true, '求解全部工况成功', JSON.stringify(solved))
  expect(solved.cases.includes('恒载') && solved.cases.includes('活载'), '结果含恒载/活载', JSON.stringify(solved.cases))

  /* ────────────────────────── 工具函数 ────────────────────────── */
  /**
   * 画面哈希只取**三维画布中央**（不取整窗）：画布是铺满窗口的元素，Ribbon、
   * 左右面板、toast 与图例都叠在它上面；整窗哈希会把"按钮焦点 / 提示条文字"
   * 的瞬时差异当成画面差异（P157 实测踩过）。中央 700×560 只含模型与网格：
   * 右边再留 50px 给右栏边界（滚动条/分隔线有 1px 级重绘）。
   */
  const HASH_CLIP = { x: 450, y: 210, width: 700, height: 560 }
  const hash = async () =>
    createHash('sha256')
      .update(await page.screenshot({ clip: HASH_CLIP }))
      .digest('hex')
      .slice(0, 12)
  const state = () => page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return {
      surfaceDisplayMode: store.surfaceDisplayMode,
      displayMode: store.displayMode,
      resultView: store.resultView,
      caseName: store.caseName,
      selection: store.selection,
      selectedMembers: Array.isArray(store.selectedMembers) ? [...store.selectedMembers] : [],
      showUndeformed: store.showUndeformed,
      deformationContour: store.deformationContour,
    }
  })
  const diagnostics = () => page.evaluate(async () => {
    const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
    return viewportCommands.surfaceDiagnostics()
  })
  const activateTab = async (label) => {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await wait(300)
  }
  const clickCommand = async (id, settle = 500) => {
    await page.locator(`[data-command="${id}"]`).first().click({ force: true })
    await wait(settle)
  }
  /** 从 Ribbon 切面显示模式（先回到「视图」页）。 */
  const setSurfaceMode = async (mode, settle = 2000) => {
    await activateTab('视图')
    await clickCommand(`struct.view.surface.${mode}`, settle)
  }
  const fit = async () => {
    // 「缩放到全部」会弹回执 toast（1.5 s），等它消失再截图/拾取。
    await clickCommand('struct.view.zoom-fit', 1800)
  }
  const surfacePressed = () => page.evaluate(() =>
    Object.fromEntries(
      ['wire', 'filled', 'hidden'].map((mode) => {
        const button = document.querySelector(`[data-command="struct.view.surface.${mode}"]`)
        return [mode, button?.getAttribute('aria-pressed') ?? null]
      }),
    ),
  )

  /* ── 1. Ribbon 三个选项、默认线框、面层有轮廓无填充 ── */
  await activateTab('视图')
  const surfaceButtons = await page.evaluate(() =>
    [...document.querySelectorAll('[data-command^="struct.view.surface."]')].map((button) => ({
      id: button.dataset.command,
      label: button.querySelector('.bio-shell-ribbon-title')?.textContent ?? '',
      pressed: button.getAttribute('aria-pressed'),
    })),
  )
  expect(surfaceButtons.length === 3, 'Ribbon「视图」页有 3 个面显示选项', JSON.stringify(surfaceButtons.map((item) => item.id)))
  expect(
    surfaceButtons.map((item) => item.id).join(',') ===
      'struct.view.surface.wire,struct.view.surface.filled,struct.view.surface.hidden',
    '三选项 id 与顺序：线框 / 填充 / 隐藏',
    JSON.stringify(surfaceButtons.map((item) => item.id)),
  )
  expect(
    surfaceButtons.map((item) => item.label).join('/') === '线框/填充/隐藏',
    '三个按钮文案是线框/填充/隐藏',
    surfaceButtons.map((item) => item.label).join('/'),
  )
  const initial = await state()
  expect(initial.surfaceDisplayMode === 'wire', '默认面显示模式 = wire（线框）', initial.surfaceDisplayMode)
  expect(
    surfaceButtons.filter((item) => item.pressed === 'true').length === 1 &&
      surfaceButtons.find((item) => item.pressed === 'true')?.id === 'struct.view.surface.wire',
    '默认勾选态只在「线框」上',
    JSON.stringify(surfaceButtons.map((item) => [item.id, item.pressed])),
  )
  const wireOnly = await diagnostics()
  expect(wireOnly.wirePlateBatch === true, '线框模式：面有轮廓批次', String(wireOnly.wirePlateBatch))
  expect(wireOnly.filledPlateObjects === 0, '线框模式：没有填充面', String(wireOnly.filledPlateObjects))
  expect(wireOnly.surfaceMemberIds.length >= 4, '夹具含板/墙（面构件）', String(wireOnly.surfaceMemberIds.length))
  const hashWire = await hash()
  const frameUuid = wireOnly.frameBatchUuid
  const nodeUuid = wireOnly.nodeBatchUuid
  const solveBefore = solveRequests
  await page.screenshot({ path: resolve(HERE, 'p157-01-surface-modes-ribbon.png') })

  /* ── 2. 填充出现 / 隐藏无面无线 / 回到线框；切模式不重建框架、不求解 ── */
  await setSurfaceMode('filled')
  const filled = await diagnostics()
  const hashFilled = await hash()
  expect((await state()).surfaceDisplayMode === 'filled', 'Ribbon 切到填充后 store 字段随之更新')
  expect(filled.filledPlateObjects > 0, '填充模式：画面里出现填充面', String(filled.filledPlateObjects))
  expect(filled.wirePlateBatch === false, '填充模式：不再画面轮廓批次', String(filled.wirePlateBatch))
  expect(filled.frameBatchUuid === frameUuid, '切面模式不重建框架线框批次（uuid 不变）', `${frameUuid} / ${filled.frameBatchUuid}`)
  expect(filled.nodeBatchUuid === nodeUuid, '切面模式不重建节点批次（uuid 不变）', `${nodeUuid} / ${filled.nodeBatchUuid}`)
  expect(solveRequests === solveBefore, '切面模式不触发求解请求', `${solveBefore} / ${solveRequests}`)
  expect(hashFilled !== hashWire, '填充与线框是不同画面', `${hashWire} / ${hashFilled}`)
  await page.screenshot({ path: resolve(HERE, 'p157-02-surface-filled.png') })

  await setSurfaceMode('hidden')
  const hidden = await diagnostics()
  const hashHidden = await hash()
  expect((await state()).surfaceDisplayMode === 'hidden', 'Ribbon 切到隐藏后 store 字段随之更新')
  expect(hidden.plateObjects === 0, '隐藏模式：画面里没有任何面对象（面/轮廓都无）', String(hidden.plateObjects))
  expect(hidden.wirePlateBatch === false && hidden.filledPlateObjects === 0, '隐藏模式：无填充面、无轮廓批次')
  expect(hidden.surfacePickableMemberIds.length === 0, '隐藏模式：面不在可拾取集合里', JSON.stringify(hidden.surfacePickableMemberIds))
  expect(hashHidden !== hashFilled, '隐藏与填充是不同画面', `${hashHidden} / ${hashFilled}`)
  expect(solveRequests === solveBefore, '隐藏模式也不触发求解请求', `${solveBefore} / ${solveRequests}`)
  await page.screenshot({ path: resolve(HERE, 'p157-03-surface-hidden.png') })

  await setSurfaceMode('wire')
  const backToWire = await diagnostics()
  const hashWireAgain = await hash()
  expect(backToWire.wirePlateBatch === true && backToWire.filledPlateObjects === 0, '回到线框：轮廓批次恢复、填充面消失')
  expect(hashWireAgain === hashWire, '回到线框画面与初始线框一致（无残留）', `${hashWire} / ${hashWireAgain}`)
  expect(solveRequests === solveBefore, '线框模式仍不触发求解请求')
  await page.screenshot({ path: resolve(HERE, 'p157-04-surface-wire.png') })

  /* ── 3. 变形视图 + 填充：位移后角点、与框架同源的顶点色、随工况变化 ── */
  const setCaseAndView = async (caseName, view) => {
    await page.evaluate(async ({ caseName, view }) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setCase(caseName); store.setResultView(view)
    }, { caseName, view })
    await wait(1500)
  }
  await setCaseAndView('恒载', 'deformation')
  await setSurfaceMode('wire', 2000)
  const hashDeformWire = await hash()
  expect((await state()).resultView === 'deformation', '已切到变形视图')

  await setSurfaceMode('filled', 2000)
  const deformDead = await diagnostics()
  const hashDeformDead = await hash()
  expect(deformDead.deformedSurfaceCount > 0, '变形图 + 填充：画出了变形后的填充面', String(deformDead.deformedSurfaceCount))
  expect(hashDeformDead !== hashDeformWire, '变形图：线框面 → 填充面画面改变', `${hashDeformWire} / ${hashDeformDead}`)
  expect(deformDead.deformationLegend?.mode === 'magnitude', '变形图着色模式 = |u|', String(deformDead.deformationLegend?.mode))

  // 逐顶点复算：同一个纯函数、同一份 range/mode → 顶点色必须逐值相等。
  const firstFace = deformDead.deformedSurfaces[0]
  expect(Array.isArray(firstFace?.cornerValues) && firstFace.cornerValues.length === 4, '变形填充面有 4 个角点值')
  const expectedColors = await page.evaluate(async ({ values, legend }) => {
    const { vertexColorsForValues } = await import('/plugins/bio-plugin-struct/deformation-contour.js')
    const range = {
      min: legend.min,
      max: legend.max,
      degenerate: legend.degenerate === true,
      mode: legend.mode,
    }
    return Array.from(vertexColorsForValues(values, range, { mode: legend.mode }))
  }, { values: firstFace.cornerValues, legend: deformDead.deformationLegend })
  expect(
    closeEnough(firstFace.colors, expectedColors),
    '变形填充面顶点色 = 与框架同一 range/mode 的纯函数复算值',
    `${firstFace.colors.slice(0, 3).map((v) => v.toFixed(4))} / ${expectedColors.slice(0, 3).map((v) => v.toFixed(4))}`,
  )
  expect(uniqueColors(firstFace.colors) > 1, '变形填充面不是整面单色（按位移渐变）', String(uniqueColors(firstFace.colors)))
  expect(
    deformDead.deformedSurfaces.every((face) => uniqueColors(face.colors) > 0),
    '每块变形面都有顶点色',
  )

  // 位置 = 位移后角点：|pos - 原角点| = |u| × 放大倍数（magnitude 模式）。
  const scale = deformDead.scale
  const faceDisplacements = firstFace.positions
    .reduce((rows, value, index) => {
      if (index % 3 === 0) rows.push([value])
      else rows[rows.length - 1].push(value)
      return rows
    }, [])
    .map((position, index) => {
      const original = firstFace.originalCorners[index]
      const length = Math.hypot(
        position[0] - original[0],
        position[1] - original[1],
        position[2] - original[2],
      )
      return { length, expected: Math.abs(firstFace.cornerValues[index]) * scale }
    })
  expect(
    faceDisplacements.every((item) => Math.abs(item.length - item.expected) <= Math.max(1e-6, item.expected * 1e-3)),
    '填充面建在位移后角点上（角点位移 = |u| × 放大倍数）',
    JSON.stringify(faceDisplacements.map((item) => [Number(item.length.toFixed(6)), Number(item.expected.toFixed(6))])),
  )
  expect(
    deformDead.deformedSurfaces.every((face, index, list) => list.findIndex((other) => other.memberId === face.memberId) === index),
    '同一块变形面只画一次（不重复叠面）',
    JSON.stringify(deformDead.deformedMemberIds),
  )
  expect(deformDead.originalPlatesVisible === false, '变形图默认隐藏原构形面（只留变形面）', String(deformDead.originalPlatesVisible))
  await page.screenshot({ path: resolve(HERE, 'p157-05-deformation-filled-dead.png') })

  await setCaseAndView('活载', 'deformation')
  const deformLive = await diagnostics()
  const hashDeformLive = await hash()
  expect(hashDeformLive !== hashDeformDead, '换工况（恒载 → 活载）变形填充面画面改变', `${hashDeformDead} / ${hashDeformLive}`)
  expect(
    !closeEnough(deformLive.deformedSurfaces[0].colors, deformDead.deformedSurfaces[0].colors),
    '换工况后顶点色随之改变（同一块面）',
  )
  expect(
    deformLive.deformationLegend?.max !== deformDead.deformationLegend?.max ||
      !closeEnough(deformLive.deformedSurfaces[0].cornerValues, deformDead.deformedSurfaces[0].cornerValues),
    '换工况后色阶范围或角点位移值改变',
    `${deformDead.deformationLegend?.max} / ${deformLive.deformationLegend?.max}`,
  )
  await page.screenshot({ path: resolve(HERE, 'p157-06-deformation-filled-live.png') })

  await setCaseAndView('恒载', 'deformation')
  const hashDeformBack = await hash()
  expect(hashDeformBack === hashDeformDead, '切回恒载恢复同一张变形填充画面', `${hashDeformDead} / ${hashDeformBack}`)

  /* ── 4. showUndeformed：关掉仍有变形填充面；打开恢复原构形（中性色） ── */
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowUndeformed(false)
  })
  await wait(900)
  const noGhost = await diagnostics()
  const hashNoGhost = await hash()
  expect(noGhost.deformedSurfaceCount > 0, 'showUndeformed=false：变形填充面仍在', String(noGhost.deformedSurfaceCount))
  expect(noGhost.originalPlatesVisible === false, 'showUndeformed=false：原构形面隐藏')
  expect(
    noGhost.originalPlateMaterials.length === 0 ||
      noGhost.originalPlateMaterials.every((material) => material.vertexColors === false),
    '非变形面不用顶点点色（没有假的应力云图）',
    JSON.stringify(noGhost.originalPlateMaterials),
  )

  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowUndeformed(true)
  })
  await wait(900)
  const withGhost = await diagnostics()
  const hashWithGhost = await hash()
  expect(withGhost.deformedSurfaceCount === noGhost.deformedSurfaceCount, 'showUndeformed=true：变形填充面没有重复叠加', `${noGhost.deformedSurfaceCount} / ${withGhost.deformedSurfaceCount}`)
  expect(withGhost.originalPlatesVisible === true, 'showUndeformed=true：原构形面恢复显示')
  expect(hashWithGhost !== hashNoGhost, '显示原构形开关改变画面', `${hashNoGhost} / ${hashWithGhost}`)
  const originalMaterials = withGhost.originalPlateMaterials
  expect(originalMaterials.length > 0, '原构形有填充面（恢复的是填充模式）', String(originalMaterials.length))
  expect(
    originalMaterials.every((material) => material.vertexColors === false),
    '恢复的原构形面是中性材质，不是位移云图',
    JSON.stringify(originalMaterials),
  )
  expect(
    originalMaterials.every((material) => material.color === '#6f93b5'),
    '原构形面保持板的中性色 #6f93b5',
    JSON.stringify(originalMaterials.map((material) => material.color)),
  )
  const hashGhostBack = hashWithGhost
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowUndeformed(false)
  })
  await wait(900)
  expect((await hash()) === hashNoGhost, '再次关掉原构形恢复同一画面', `${hashGhostBack} / ${hashNoGhost}`)

  /* ── 5. 设置下拉同步 / 隐藏面不可拾取 / 刷新持久化 ── */
  await setCaseAndView('恒载', 'none')
  await setSurfaceMode('filled', 2000)
  await fit()
  const filledForPick = await diagnostics()
  const rect = await page.evaluate(() => {
    const element = document.querySelector('canvas')
    const box = element.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  })
  const point = filledForPick.firstSurfaceScreenPoint
  expect(Array.isArray(point), '诊断给出第一个面的画布投影点', JSON.stringify(point))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select(null)
  })
  await page.mouse.click(rect.x + point[0], rect.y + point[1])
  await wait(600)
  const pickedFilled = await state()
  expect(
    filledForPick.surfaceMemberIds.includes(pickedFilled.selection),
    '填充模式：点击面内部可选中该面',
    `selection=${String(pickedFilled.selection)} / plates=${JSON.stringify(filledForPick.surfaceMemberIds.slice(0, 6))}`,
  )
  await page.screenshot({ path: resolve(HERE, 'p157-07-pick-filled-face.png') })

  // 设置下拉同步：Ribbon 切 filled → 打开设置，Select 的值必须是 filled；
  // 从设置改成 hidden → store 与 Ribbon 勾选态一起变。
  await activateTab('文件')
  await clickCommand('bio.file.settings', 600)
  await page.locator('button.bio-settings-nav-item[data-section="bio.display"]').click()
  await page.waitForSelector('#bio-struct-surface-mode', { timeout: 30_000 })
  await wait(200)
  const settingsValue = await page.inputValue('#bio-struct-surface-mode')
  expect(settingsValue === 'filled', '设置「面显示」下拉与 Ribbon 同步（filled）', settingsValue)
  await page.selectOption('#bio-struct-surface-mode', 'hidden')
  await wait(500)
  expect((await state()).surfaceDisplayMode === 'hidden', '设置里改面显示写回 store')
  await page.screenshot({ path: resolve(HERE, 'p157-08-settings-surface-sync.png') })
  await page.locator('.bio-settings-close').click()
  await wait(400)
  const pressedAfterSettings = await surfacePressed()
  expect(pressedAfterSettings.hidden === 'true' && pressedAfterSettings.filled === 'false', '设置改模式后 Ribbon 勾选态同步', JSON.stringify(pressedAfterSettings))

  await activateTab('视图')
  await fit()
  const hiddenDiag = await diagnostics()
  const hiddenPoint = hiddenDiag.firstSurfaceScreenPoint
  expect(Array.isArray(hiddenPoint), '隐藏模式也能给出面位置的投影点（诊断用）', JSON.stringify(hiddenPoint))
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.select(null)
  })
  await page.mouse.click(rect.x + hiddenPoint[0], rect.y + hiddenPoint[1])
  await wait(600)
  const hiddenState = await state()
  expect(
    !hiddenDiag.surfaceMemberIds.includes(hiddenState.selection),
    '隐藏模式：同一位置点击不会选中面（面不可拾取）',
    `selection=${String(hiddenState.selection)}`,
  )
  expect(hiddenDiag.plateObjects === 0, '隐藏模式：场景里没有面对象', String(hiddenDiag.plateObjects))
  await page.screenshot({ path: resolve(HERE, 'p157-09-hidden-not-pickable.png') })

  // 持久化：选 filled 后刷新页面，store 与画面都应恢复 filled。
  await setSurfaceMode('filled', 2000)
  const saved = await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)
  expect(saved !== null && saved.includes('"surfaceDisplayMode":"filled"'), 'localStorage 写入 surfaceDisplayMode=filled', String(saved))
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 60_000 })
  await wait(1500)
  const reloaded = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    return { surfaceDisplayMode: store.surfaceDisplayMode }
  })
  expect(reloaded.surfaceDisplayMode === 'filled', '刷新页面后从偏好恢复 filled', reloaded.surfaceDisplayMode)
  const reloadedPressed = await surfacePressed()
  expect(reloadedPressed.filled === 'true', '刷新后 Ribbon 勾选态恢复填充', JSON.stringify(reloadedPressed))
  await page.screenshot({ path: resolve(HERE, 'p157-10-reload-persist-filled.png') })

  const unexpected = errors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpected.length === 0, '浏览器控制台 0 非预期 error', unexpected.slice(0, 3).join(' | '))
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try { await browser?.close() } catch {}
  try { await stopServer() } catch {}
  const passed = checks.filter((item) => item.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(exitCode === 0 && checks.every((item) => item.pass) ? 0 : 1)
}
