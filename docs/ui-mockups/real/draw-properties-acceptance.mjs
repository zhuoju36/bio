/**
 * 绘制属性浮窗 / 连续绘制验收。
 *
 * 用户要求：绘制框架、面等对象时不再在画完后弹属性对话框，而是把属性
 * 浮窗常驻在视口里；对象直接套用浮窗当前属性，且可持续绘制，直到 Esc
 * 或关闭浮窗。本脚本用真实 Chromium + 独立临时服务验证：
 *
 *  ① 进入框架 / 面 / 连接命令即打开属性浮窗（不再等第二下才弹）；
 *  ② 连续画 2 根框架 / 2 块面 / 2 条连接，每次都自动创建且浮窗不关闭；
 *  ③ 面截面、面行为、连接刚度 / 名称来自浮窗当前值；
 *  ④ Esc 与「关闭（Esc）」按钮都退出绘制态；
 *  ⑤ 浮窗可拖动，且拖动不依赖新增内联样式。
 *  ⑥ 填充 / 半透明面（含默认类型着色与选中态）使用双面材质。
 *  ⑦ 节点 / 框架与索 / 面 / 体块的视图按钮组集中在视图页签，组名对应页签名。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/draw-properties-acceptance.mjs
 *
 * 夹具使用 `examples/bio-demo-web/examples/three-story-frame.project.json`
 * 的面/框架截面与材料，但成员清空，保证绘制只创建本脚本的两三根对象。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const FIXTURE = resolve(REPO, 'examples/bio-demo-web/examples/three-story-frame.project.json')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PLAYWRIGHT =
  process.env.BIO_PLAYWRIGHT ?? '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const checks = []
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  console.log(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `: ${detail}`}`)
}
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

/** 选一个当前没在监听的端口。 */
async function pickPort() {
  for (let offset = 0; offset < 20; offset += 1) {
    const candidate = 5441 + offset
    try {
      await fetch(`http://127.0.0.1:${candidate}/`, { signal: AbortSignal.timeout(700) })
    } catch (error) {
      if (error instanceof Error && /abort|timed? ?out/i.test(error.message)) continue
      return candidate
    }
  }
  throw new Error('从 5441 起连续 20 个端口都占用，无法启动验收服务')
}

const PORT = await pickPort()
const BASE = `http://127.0.0.1:${PORT}/`
const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'bio-draw-properties-'))
const DATA_DIR = join(TEMP_ROOT, 'data')
const WORKSPACE_DIR = join(TEMP_ROOT, 'workspace')
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 失败回执可能不是 JSON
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

async function stateDocument() {
  const state = await getJson('/api/struct/state')
  return state.json?.projectDocument ?? state.json?.document ?? null
}
async function membersOf(kind) {
  const document = await stateDocument()
  return Array.isArray(document?.members)
    ? document.members.filter((member) => member?.kind === kind)
    : []
}
async function waitUntil(run, label, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await run()
      if (value) return value
    } catch {
      // 服务 / 页面正在处理刚刚的请求
    }
    await wait(150)
  }
  throw new Error(`等待超时（${timeoutMs} ms）：${label}`)
}

const serverLines = []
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
let serverBuffer = ''
const appendServer = (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) serverLines.push(line)
}
child.stdout.setEncoding('utf8')
child.stdout.on('data', appendServer)
child.stderr.setEncoding('utf8')
child.stderr.on('data', appendServer)

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内未启动：\n${serverLines.join('\n')}`)
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  console.log(`演示服务已启动：${BASE}`)

  const { chromium } = await import(pathToFileURL(PLAYWRIGHT).href)
  const source = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  const model = {
    name: 'draw-properties-acceptance',
    members: [],
    frameSections: source.frameSections,
    surfaceSections: source.surfaceSections,
    materials: source.materials,
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
  }
  const moduleUrl = pathToFileURL(resolve(REPO, 'packages/bio-struct-model/dist/index.js')).href
  const { StructModelStore } = await import(moduleUrl)
  const seed = new StructModelStore(model).documentV8()
  const opened = await postJson('/api/struct/open', {
    document: seed,
    mode: 'strict',
    workspace: 'portal-frame',
  })
  if (!(opened.status === 200 && opened.json?.ok === true)) {
    throw new Error(`打开夹具失败：${opened.text.slice(0, 500)}`)
  }
  const surfaceSectionId = source.surfaceSections[0]?.id
  if (typeof surfaceSectionId !== 'string' || surfaceSectionId === '') {
    throw new Error('夹具缺少面截面')
  }

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  await page.goto(`${BASE}?workspace=portal-frame`, { waitUntil: 'load', timeout: 120000 })
  await page.waitForSelector('canvas', { timeout: 120000 })
  await waitUntil(
    async () => (await page.locator('[data-command="struct.model.member"]').count()) === 1,
    '功能区建模命令注册',
    60000,
  )
  await wait(600)

  const activateTab = async (tab) => {
    const handle = page.locator(`.bio-shell-ribbon-tab[data-tab="${tab}"]`).first()
    if ((await handle.count()) > 0) {
      await handle.click()
      await wait(250)
    }
  }
  const ribbonGroupLabels = async (tab) =>
    page
      .locator(`.bio-shell-ribbon-panel[data-tab="${tab}"] .bio-shell-ribbon-group-label`)
      .allTextContents()
  const groupOfCommand = async (commandId) =>
    page.evaluate((id) => {
      const button = document.querySelector(`[data-command="${id}"]`)
      const group = button?.closest('.bio-shell-ribbon-group')
      return group?.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? ''
    }, commandId)
  const clickCommand = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click()
    await wait(350)
  }
  const canvasBox = async () => {
    const box = await page.locator('.bio-viewport canvas').first().boundingBox()
    if (box === null) throw new Error('结构视口画布没有包围盒')
    return box
  }
  const clickViewport = async (xRatio, yRatio) => {
    const box = await canvasBox()
    await page.mouse.click(box.x + box.width * xRatio, box.y + box.height * yRatio)
    await wait(280)
  }
  const commandChecked = async (id) =>
    (await page.locator(`[data-command="${id}"]`).first().getAttribute('aria-pressed')) === 'true'
  const visiblePanels = async (selector) => page.locator(`${selector}:visible`).count()
  const surfaceDiagnostics = async () =>
    await page.evaluate(async () => {
      const mod = await import('/plugins/bio-plugin-struct/viewport.js')
      return mod.viewportCommands.surfaceDiagnostics()
    })
  const setSurfaceDisplayMode = async (mode) => {
    await page.evaluate(async (next) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.setSurfaceDisplayMode(next)
    }, mode)
  }
  const setMemberSelection = async (memberId) => {
    await page.evaluate(async (id) => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      if (id === null) store.select(null)
      else store.selectMany({ members: [id], nodes: [] }, { mode: 'replace' })
    }, memberId)
  }
  const viewportModelTotal = async () =>
    await page.evaluate(async () => {
      const mod = await import('/plugins/bio-plugin-struct/viewport.js')
      return mod.viewportCommands.viewportDiagnostics()?.model?.total ?? -1
    })
  const viewportCamera = async () => page.evaluate(() => window.__structViewportCamera?.() ?? null)
  const sameVec = (left, right) =>
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === 3 &&
    left.every((value, axis) => Math.abs(value - right[axis]) < 1e-6)
  const cameraPreserved = (before, after) =>
    before !== null &&
    after !== null &&
    Math.abs(after.distance - before.distance) < 1e-6 &&
    sameVec(after.position, before.position) &&
    sameVec(after.target, before.target) &&
    sameVec(after.up, before.up)

  // ── 视图页签集中对象视图组（节点 / 框架与索 / 面 / 体块） ───────
  await activateTab('view')
  const viewGroups = await ribbonGroupLabels('view')
  expect(
    JSON.stringify(viewGroups) === JSON.stringify(['显示', '着色', '视图', '节点', '框架与索', '面', '体块']),
    '视图页签组序：显示 → 着色 → 视图 → 节点 → 框架与索 → 面 → 体块',
    viewGroups.join(' / '),
  )
  expect(
    (await groupOfCommand('struct.view.releases')) === '框架与索',
    '释放开关与框架显示、框架局部轴同在视图页签「框架与索」组',
  )
  for (const tab of ['nodes', 'frames', 'surfaces', 'solids']) {
    await activateTab(tab)
    expect(!(await ribbonGroupLabels(tab)).includes('视图'), `${tab} 页签不再保留「视图」组`)
  }

  // ── 框架：浮窗先开，连续两根，Esc 退出 ─────────────────────────
  await waitUntil(async () => (await viewportCamera()) !== null, '视口相机诊断就绪', 30000)
  const cameraBeforeFirstDraw = await viewportCamera()
  await activateTab('frames')
  await clickCommand('struct.model.member')
  const memberPanel = page.locator('.bio-vdraw-dialog:visible').first()
  await memberPanel.waitFor({ state: 'visible', timeout: 15000 })
  expect(/新建框架|截面/.test((await memberPanel.innerText()) ?? ''), '框架属性浮窗在绘制前打开')
  await clickViewport(0.3, 0.65)
  await clickViewport(0.4, 0.65)
  await waitUntil(async () => (await membersOf('frame')).length === 1, '第 1 根框架创建', 20000)
  await waitUntil(async () => (await viewportModelTotal()) >= 1, '视口自动刷新出新构件', 20000)
  const cameraAfterFirstDraw = await viewportCamera()
  expect(
    cameraPreserved(cameraBeforeFirstDraw, cameraAfterFirstDraw),
    '绘制构件后自动刷新视图不重置相机',
    JSON.stringify({
      before: cameraBeforeFirstDraw?.distance,
      after: cameraAfterFirstDraw?.distance,
    }),
  )
  expect(await memberPanel.isVisible(), '第 1 根后框架浮窗仍打开')
  await clickViewport(0.3, 0.72)
  await clickViewport(0.4, 0.72)
  await waitUntil(async () => (await membersOf('frame')).length === 2, '第 2 根框架创建', 20000)
  expect(await memberPanel.isVisible(), '第 2 根后框架浮窗仍打开')
  expect(await commandChecked('struct.model.member'), '连续画框架时命令仍为选中态')
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await visiblePanels('.bio-vdraw-dialog')) === 0, 'Esc 关闭框架属性浮窗')
  expect(!(await commandChecked('struct.model.member')), 'Esc 后框架命令取消选中')
  await postJson('/api/struct/undo', {})
  await postJson('/api/struct/undo', {})
  await waitUntil(async () => (await membersOf('frame')).length === 0, '清理连续框架', 20000)

  // ── 面：浮窗先选属性，连续两块，Esc 退出 ───────────────────────
  await activateTab('surfaces')
  const surfacesBefore = (await membersOf('surface')).length
  const surfaceIdsBefore = new Set((await membersOf('surface')).map((member) => member.id))
  await clickCommand('struct.model.surface-triangle')
  const surfacePanel = page.locator('.bio-vdraw-dialog-surface').first()
  await surfacePanel.waitFor({ state: 'visible', timeout: 15000 })
  await surfacePanel.locator('select').nth(0).selectOption(surfaceSectionId)
  await surfacePanel.locator('select').nth(1).selectOption('plate')
  await clickViewport(0.5, 0.65)
  await clickViewport(0.6, 0.65)
  await clickViewport(0.6, 0.55)
  await waitUntil(
    async () => (await membersOf('surface')).length === surfacesBefore + 1,
    '第 1 块面创建',
    20000,
  )
  expect(await surfacePanel.isVisible(), '第 1 块后属性浮窗仍打开')
  const afterFirstSurface = await membersOf('surface')
  expect(
    afterFirstSurface.some(
      (member) => member?.sectionId === surfaceSectionId && member?.surface?.behavior === 'plate',
    ),
    '新面直接采用浮窗的面截面 / 面行为',
  )
  await clickViewport(0.7, 0.65)
  await clickViewport(0.8, 0.65)
  await clickViewport(0.8, 0.55)
  await waitUntil(
    async () => (await membersOf('surface')).length === surfacesBefore + 2,
    '第 2 块面创建',
    20000,
  )
  expect(await surfacePanel.isVisible(), '第 2 块后属性浮窗仍打开')
  expect(await commandChecked('struct.model.surface-triangle'), '连续画面时命令仍为选中态')
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await visiblePanels('.bio-vdraw-dialog-surface')) === 0, 'Esc 关闭面属性浮窗')

  // ── 填充 / 半透明面的材质必须双面（含默认类型着色与选中态） ─────
  const newSurfaceIds = (await membersOf('surface'))
    .map((member) => member.id)
    .filter((id) => !surfaceIdsBefore.has(id))
  expect(newSurfaceIds.length === 2, '连续绘制的新面可定位', JSON.stringify(newSurfaceIds))

  await setMemberSelection(null)
  await setSurfaceDisplayMode('filled')
  await waitUntil(async () => {
    const diag = await surfaceDiagnostics()
    return (
      diag?.surfaceDisplayMode === 'filled' &&
      diag?.surfacePath === 'filled' &&
      Array.isArray(diag?.originalPlateMaterials) &&
      diag.originalPlateMaterials.length >= 2
    )
  }, '切换到填充面', 15000)
  const filledMaterials = (await surfaceDiagnostics()).originalPlateMaterials
  expect(
    filledMaterials.every((material) => material.side === 'double'),
    '填充面材质为双面（默认类型着色）',
    JSON.stringify(filledMaterials.map((material) => [material.memberId, material.side, material.color])),
  )

  await setSurfaceDisplayMode('translucent')
  await waitUntil(async () => {
    const diag = await surfaceDiagnostics()
    return (
      diag?.surfaceDisplayMode === 'translucent' &&
      diag?.surfacePath === 'translucent' &&
      Array.isArray(diag?.originalPlateMaterials) &&
      diag.originalPlateMaterials.length >= 2
    )
  }, '切换到半透明面', 15000)
  const translucentMaterials = (await surfaceDiagnostics()).originalPlateMaterials
  expect(
    translucentMaterials.every(
      (material) =>
        material.side === 'double' &&
        material.transparent === true &&
        material.opacity < 1 &&
        material.depthWrite === false,
    ),
    '半透明面材质为双面且不写深度',
    JSON.stringify(
      translucentMaterials.map((material) => [
        material.memberId,
        material.side,
        material.transparent,
        material.opacity,
        material.depthWrite,
      ]),
    ),
  )

  await setSurfaceDisplayMode('filled')
  await waitUntil(async () => {
    const diag = await surfaceDiagnostics()
    return diag?.surfaceDisplayMode === 'filled' && diag?.surfacePath === 'filled'
  }, '回到填充面', 15000)
  const selectedSurfaceId = newSurfaceIds[0]
  await setMemberSelection(selectedSurfaceId)
  await waitUntil(async () => {
    const diag = await surfaceDiagnostics()
    const entry = diag?.originalPlateMaterials?.find(
      (material) => material.memberId === selectedSurfaceId,
    )
    return entry?.color === '#4cc2ff'
  }, '选中填充面', 15000)
  const selectedMaterial = (await surfaceDiagnostics()).originalPlateMaterials.find(
    (material) => material.memberId === selectedSurfaceId,
  )
  expect(selectedMaterial?.side === 'double', '选中的填充面仍为双面材质', JSON.stringify(selectedMaterial))

  await setMemberSelection(null)
  await setSurfaceDisplayMode('wire')
  await wait(300)
  await postJson('/api/struct/undo', {})
  await postJson('/api/struct/undo', {})
  await waitUntil(
    async () => (await membersOf('surface')).length === surfacesBefore,
    '清理连续面',
    20000,
  )

  // ── 连接：浮窗先填刚度，连续两条，Esc 退出 ─────────────────────
  await activateTab('links')
  const linksBefore = (await membersOf('link')).length
  await clickCommand('struct.model.link')
  const linkPanel = page.locator('.bio-link-dialog:visible').first()
  await linkPanel.waitFor({ state: 'visible', timeout: 15000 })
  expect(/连接属性/.test((await linkPanel.innerText()) ?? ''), '连接属性浮窗在绘制前打开')
  await linkPanel.locator('.bio-link-k-uz').fill('1000000')
  await linkPanel.locator('.bio-link-name').fill('连续连接')
  await clickViewport(0.2, 0.8)
  await clickViewport(0.35, 0.8)
  await waitUntil(async () => (await membersOf('link')).length === linksBefore + 1, '第 1 条连接创建', 20000)
  expect(await linkPanel.isVisible(), '第 1 条后连接浮窗仍打开')
  const afterFirstLink = await membersOf('link')
  expect(
    afterFirstLink.some(
      (link) => link?.stiffness?.[2] === 1000000 && link?.name === '连续连接',
    ),
    '新连接直接采用浮窗刚度 / 名称',
  )
  await clickViewport(0.5, 0.8)
  await clickViewport(0.65, 0.8)
  await waitUntil(async () => (await membersOf('link')).length === linksBefore + 2, '第 2 条连接创建', 20000)
  expect(await linkPanel.isVisible(), '第 2 条后连接浮窗仍打开')
  expect(await commandChecked('struct.model.link'), '连续画连接时命令仍为选中态')
  await page.keyboard.press('Escape')
  await wait(400)
  expect((await visiblePanels('.bio-link-dialog')) === 0, 'Esc 关闭连接属性浮窗')
  expect(!(await commandChecked('struct.model.link')), 'Esc 后连接命令取消选中')

  // ── 连接编辑仍走原模态弹窗（属性浮窗只接管新建） ────────────────
  const linkForEdit = (await membersOf('link'))[0]
  const editHandled = await page.evaluate((link) => {
    const detail = { link, handled: false }
    window.dispatchEvent(new CustomEvent('bio:struct-link-edit', { detail }))
    return detail.handled
  }, linkForEdit)
  expect(editHandled === true, '连接编辑请求被视口接住')
  const editDialog = page.locator('.bio-link-dialog:visible').first()
  await editDialog.waitFor({ state: 'visible', timeout: 15000 })
  expect(/连接 #/.test((await editDialog.innerText()) ?? ''), '连接编辑仍走原模态弹窗')
  expect(
    (await editDialog.getByRole('button', { name: '确定' }).count()) > 0,
    '连接编辑弹窗保留确定按钮',
  )
  await page.keyboard.press('Escape')
  await wait(300)
  expect((await visiblePanels('.bio-link-dialog')) === 0, 'Esc 关闭连接编辑弹窗')

  // ── 关闭浮窗（按钮）同样退出绘制态 ─────────────────────────────
  await activateTab('frames')
  const framesBeforeClose = (await membersOf('frame')).length
  await clickCommand('struct.model.member')
  const closePanel = page.locator('.bio-vdraw-dialog:visible').first()
  await closePanel.waitFor({ state: 'visible', timeout: 15000 })
  await closePanel.getByRole('button', { name: /关闭/ }).first().click()
  await wait(400)
  expect((await visiblePanels('.bio-vdraw-dialog')) === 0, '关闭按钮隐藏属性浮窗')
  expect(!(await commandChecked('struct.model.member')), '关闭浮窗退出绘制态')
  await clickViewport(0.2, 0.6)
  await clickViewport(0.3, 0.6)
  await wait(400)
  expect((await membersOf('frame')).length === framesBeforeClose, '关闭浮窗后点击不再创建框架')

  // ── 属性浮窗可拖动 ────────────────────────────────────────────
  await clickCommand('struct.model.member')
  const dragPanel = page.locator('.bio-vdraw-dialog:visible').first()
  await dragPanel.waitFor({ state: 'visible', timeout: 15000 })
  const dragBefore = await dragPanel.boundingBox()
  const titleBox = await dragPanel.locator('div').first().boundingBox()
  await page.mouse.move(titleBox.x + titleBox.width / 2, titleBox.y + titleBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(titleBox.x + titleBox.width / 2 - 180, titleBox.y + titleBox.height / 2 + 80, {
    steps: 5,
  })
  await page.mouse.up()
  await wait(200)
  const dragAfter = await dragPanel.boundingBox()
  expect(
    dragAfter.x < dragBefore.x - 50 && dragAfter.y > dragBefore.y + 20,
    '拖动标题移动属性浮窗',
    `${JSON.stringify(dragBefore)} -> ${JSON.stringify(dragAfter)}`,
  )
  await page.keyboard.press('Escape')
  await wait(300)

  // F4 还原视图：只清附加显示，不把用户刚调好的相机拉回全模型。
  const zoomBox = await canvasBox()
  await page.mouse.move(zoomBox.x + zoomBox.width * 0.5, zoomBox.y + zoomBox.height * 0.5)
  await page.mouse.wheel(0, -600)
  await wait(500)
  const cameraBeforeF4 = await viewportCamera()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('F4')
  await wait(700)
  const cameraAfterF4 = await viewportCamera()
  expect(
    cameraPreserved(cameraBeforeF4, cameraAfterF4),
    'F4 还原视图不重置相机位置 / 角度 / 距离',
    JSON.stringify({ before: cameraBeforeF4?.distance, after: cameraAfterF4?.distance }),
  )

  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | ').slice(0, 500))
  expect(consoleErrors.length === 0, '0 console error', consoleErrors.join(' | ').slice(0, 500))
  await page.screenshot({ path: join(TEMP_ROOT, 'draw-properties.png') })

  const failures = checks.filter((check) => check.pass !== true)
  exitCode = failures.length === 0 ? 0 : 1
  console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过`)
  for (const failure of failures) console.log(`FAILED ${failure.label}`)
} catch (error) {
  console.log(`ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  console.log(serverLines.slice(-80).join('\n'))
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // ignore
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // ignore
  }
  rmSync(TEMP_ROOT, { recursive: true, force: true })
}
process.exit(exitCode)
