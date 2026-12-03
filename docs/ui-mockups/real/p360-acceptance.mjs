/**
 * P360 真机验收：结构结果 / 视图生命周期 + Ribbon 页签顺序。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p360-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p360-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① Ribbon 页签顺序：开始 → 编辑 → 视图 → 节点 → 框架 → 面 → 体块 → 连接
 *     → 荷载；钢结构页签仍在最后（P360 只影响结构 profile）；
 *  ② 求解成功 → 自动锁定 → 自动进入变形视图；
 *  ③ 把视图弄脏（内力视图 + 荷载 + 标签 + 隐藏 + 钢结构 D/C 云图 + 相机缩放）；
 *  ④ 解锁（有结果 → 确认框 → 服务端清结果 → 解锁）后：
 *     - 求解结果 / 模态 / 屈曲 / 时程 / 框架应力 / D/C 云图全部不可见；
 *     - 荷载 / 标签 / 原始构形 / 隐藏全部清除，相机 fit all 回原始结构；
 *     - 结果面板「尚未求解」、状态栏同步、钢 D/C 按钮回到禁用；
 *     - 文档没有被改、锁按钮回到「锁定」；
 *  ⑤ 连续第二次求解：先还原视图（resultView 经过 none）再进变形，
 *     第二次不残留第一次的荷载 / 隐藏 / 云图 / 相机；
 *  ⑥ 混凝土 D/C 在同一条链路上同样清空（concrete-frame 夹具）；
 *  ⑦ 0 pageerror / 0 console error。
 *
 * 断言 ≥35。日志写 p360-verify-log.txt，截图写 /tmp/p360-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P360_PORT ?? 5480)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p360-acc-data'
const WORKSPACE_DIR = '/tmp/p360-acc-workspace'
const SCREENSHOT_DIR = '/tmp'
const STEEL_WORKSPACE = 'steel-frame'
const CONCRETE_WORKSPACE = 'concrete-frame'
const LOG_PATH = resolve(HERE, 'p360-verify-log.txt')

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
    json = text === '' ? null : JSON.parse(text)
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

/** 打开一份夹具文档（服务端权威文档；页面按同一 workspace 加载）。 */
async function openFixture(workspaceId) {
  const fixture = buildWorkspace(workspaceId)
  const opened = await postJson('/api/struct/open', {
    document: fixture.document,
    mode: 'strict',
    workspace: workspaceId,
  })
  return { opened, document: fixture.document }
}

let browser = null
let exitCode = 1
try {
  await waitForServer(180000)
  note(`演示服务已启动：${BASE}`)
  expect(true, '① 演示服务启动（BIO_PROFILE=struct）')

  /* ═══════════ 0. 夹具：钢框架（含真实钢验算） ═══════════ */
  const steelFixture = await openFixture(STEEL_WORKSPACE)
  expect(
    steelFixture.opened.status === 200 && steelFixture.opened.json?.ok === true,
    '① 夹具：钢结构门式刚架严格打开',
    steelFixture.opened.text.slice(0, 300),
  )
  if (steelFixture.opened.status !== 200) throw new Error(`夹具打开失败：${steelFixture.opened.text}`)

  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } })
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })

  const tab = (id) => page.locator(`.bio-shell-ribbon-tab[data-tab="${id}"]`).first()
  const tabByText = (text) => page.locator('.bio-shell-ribbon-tab', { hasText: text }).first()
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const clickCommand = async (id) => {
    const button = command(id)
    await button.waitFor({ state: 'visible', timeout: 15000 })
    await button.click({ force: true })
    await wait(350)
  }
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(250)
  }
  const lockButton = () =>
    page.locator('.bio-status-leading [data-command="struct.model.toggle-lock"]').first()
  const lockText = async () => (await lockButton().innerText()).trim()
  const serverLocked = async () => (await getJson('/api/struct/lock')).json?.locked === true
  const structState = async () => (await getJson('/api/struct/state')).json
  const docGuidOf = (document) =>
    typeof document?.guid === 'string' ? document.guid : null

  /** 读视口 store + 相机 + 结果/荷载诊断（只读）。 */
  const readView = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      const load = viewportCommands.loadDiagnostics()
      const color = viewportCommands.resultColorDiagnostics()
      const bounds = viewportCommands.solidDiagnostics()?.sceneBounds ?? null
      return {
        store: {
          solution: store.solution,
          hasSolution: store.solution !== null,
          inputHash: store.solution?.inputHash ?? null,
          modal: store.modal,
          buckling: store.buckling,
          timeHistories: store.timeHistories,
          caseName: store.caseName,
          resultView: store.resultView,
          resultColorProviderId: store.resultColorProviderId,
          frameStress: store.frameStress,
          frameStressComponent: store.frameStressComponent,
          showPointLoads: store.showPointLoads,
          showFrameLoads: store.showFrameLoads,
          showSurfaceLoads: store.showSurfaceLoads,
          showGravity: store.showGravity,
          showLabels: store.showLabels,
          showUndeformed: store.showUndeformed,
          deformationContour: store.deformationContour,
          modeOrder: store.modeOrder,
          resultStep: store.resultStep,
          hidden: [...(store.hiddenMemberIds ?? [])],
          selectedMembers: [...(store.selectedMembers ?? [])],
          status: store.status,
          viewResetRevision: store.viewResetRevision,
        },
        load: {
          drawn: load === null ? null : { ...load.drawn },
          arrowStyle: load?.arrowStyle ?? null,
        },
        color:
          color === null
            ? null
            : {
                view: color.view,
                providerId: color.providerId,
                valueCount: color.valueCount,
                visible: color.visible,
              },
        camera: viewportCommands.viewportDiagnostics()?.camera ?? null,
        bounds,
      }
    })

  const loadDrawnTotal = (view) =>
    view.load === null
      ? 0
      : Object.values(view.load.drawn).reduce((sum, value) => sum + (Number(value) || 0), 0)

  const waitForDeformation = () =>
    waitUntil(async () => (await readView()).store.resultView === 'deformation', '自动进入变形视图', 60000)

  const closeDialogs = async () => {
    for (let round = 0; round < 4; round += 1) {
      const close = page.locator('.bio-dialog-close').last()
      if ((await close.count()) === 0) return
      await close.click().catch(() => {})
      await wait(200)
    }
  }

  const solve = async (label, options = {}) => {
    const expectDeformation = options.expectDeformation !== false
    await selectTab('analysis')
    await clickCommand('struct.analysis.solve')
    await waitUntil(async () => {
      const state = await structState()
      return state?.run !== null && state?.run !== undefined && state?.stale === false
    }, label, 120000)
    // 干净求解会自动关日志对话框；有 warning / 旧宿主时手动关掉，避免挡住后续点击。
    await wait(700)
    await closeDialogs()
    if (expectDeformation) await waitForDeformation()
    await wait(800)
  }

  await page.goto(`${BASE}?workspace=${STEEL_WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon').count()) === 1,
    '外壳就绪',
    30000,
  )
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab[data-tab="frames"]').count()) === 1,
    '功能区装配',
    30000,
  )
  await waitUntil(async () => (await readView()).camera !== null, '三维视口挂载', 60000)
  // 专业页签由各客户端插件异步 apply 注册：等钢结构 / 混凝土都进 DOM 再读顺序，
  // 否则会把"还没注册"误判成顺序错误（p313/p349 同样是这个等待口径）。
  await waitUntil(
    async () => {
      const titles = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      return titles.includes('钢结构') && titles.includes('混凝土')
    },
    '钢结构 / 混凝土页签注册',
    30000,
  )
  await wait(300)
  expect(true, '① 页面外壳 + 功能区 + 三维视口加载完成')

  /* ═══════════ 1. Ribbon 页签顺序（P360） ═══════════ */
  const tabs = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  const tabIds = await page
    .locator('.bio-shell-ribbon-tab')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.tab))
  expect(tabs[0] === '开始', '① 页签 1/8：开始排第一', tabs.join(' / '))
  expect(tabs[1] === '编辑', '① 页签 2/8：编辑紧随开始', tabs.join(' / '))
  expect(tabs[2] === '视图', '① 页签 3/8：视图在编辑之后', tabs.join(' / '))
  expect(
    ['节点', '框架', '面', '体块', '连接'].every((title, index) => tabs[3 + index] === title),
    '① 页签 4/8：对象页签顺序 节点 → 框架 → 面 → 体块 → 连接',
    tabs.join(' / '),
  )
  expect(
    tabIds.slice(0, 8).join(',') === 'file,define,view,nodes,frames,surfaces,solids,links',
    '① 页签 id 顺序与标题一致（file,define,view,nodes,frames,surfaces,solids,links）',
    tabIds.join(','),
  )
  expect(
    tabs.slice(-2).join(',') === '钢结构,混凝土',
    '① 专业页签：钢结构 → 混凝土排在平台页签之后',
    tabs.join(' / '),
  )
  expect(tabs.indexOf('荷载') > tabs.indexOf('连接'), '① 荷载在对象页签之后', tabs.join(' / '))
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p360-01-ribbon-order.png` })

  /* ═══════════ 2. 第一次求解：自动锁定 + 变形视图 ═══════════ */
  const docBefore = (await structState())?.document
  const memberCountBefore = Array.isArray(docBefore?.members) ? docBefore.members.length : 0
  await solve('第一次真机求解完成')
  const solved = await readView()
  expect(solved.store.hasSolution, '② 求解结果已落地（store.solution）', String(solved.store.hasSolution))
  expect(solved.store.resultView === 'deformation', '② 求解完成自动进入变形视图', solved.store.resultView)
  expect(solved.store.status.includes('求解'), '② 状态栏报告本次求解耗时', solved.store.status)
  await waitUntil(async () => (await lockText()) === '解锁', '求解后自动锁定', 10000)
  expect((await lockText()) === '解锁', '② 求解成功后自动锁定（最左按钮变「解锁」）')
  expect(await serverLocked(), '② 自动锁定已写入服务端')
  const solvedDoc = (await structState())?.document
  expect(
    Array.isArray(solvedDoc?.members) && solvedDoc.members.length === memberCountBefore,
    '② 求解不改变文档（构件数不变）',
    `${memberCountBefore} → ${solvedDoc?.members?.length}`,
  )

  /* ═══════════ 3. 钢验算 + 弄脏视图 ═══════════ */
  const steelRun = await postJson('/api/steel/run', {})
  expect(steelRun.status === 200 && steelRun.json?.ok === true, '③ 钢验算运行成功', steelRun.text.slice(0, 200))
  const steelBefore = (await getJson('/api/steel/state')).json
  expect(steelBefore?.result !== null && steelBefore?.result !== undefined, '③ 钢验算结果存在（D/C 可画）')
  expect(steelBefore?.resultStale === false, '③ 钢验算结果未过期')

  // 把 provider 数据拉进视口：与「D/C 云图」按钮同一套事件，然后切云图。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultColorProvider('steel-utilization')
    store.setResultView('resultColor')
    window.dispatchEvent(new CustomEvent('bio:steel-changed', { detail: {} }))
  })
  await waitUntil(
    async () => {
      const view = await readView()
      return view.color !== null && view.color.valueCount > 0 && view.color.visible === true
    },
    '钢 D/C 云图数据到达',
    30000,
  )
  const cloudDirty = await readView()
  expect(cloudDirty.color.valueCount > 0, '③ 钢 D/C 云图有真实数值（非空图）', String(cloudDirty.color.valueCount))

  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setShowPointLoads(true)
    store.setShowFrameLoads(true)
    store.setShowSurfaceLoads(true)
    store.setShowGravity(true)
    store.setShowLabels(true)
    store.setShowUndeformed(true)
    store.setDeformationContour('ux')
    store.setHiddenMembers(new Set([3]))
    store.selectMany({ members: [1] })
  })
  await wait(700)
  const canvas = page.locator('canvas').first()
  const canvasBox = await canvas.boundingBox()
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
  await page.mouse.wheel(0, -900)
  await wait(700)
  const dirty = await readView()
  expect(dirty.store.showPointLoads && dirty.store.showFrameLoads, '③ 弄脏：荷载箭头打开')
  expect(loadDrawnTotal(dirty) > 0, '③ 弄脏：画布确实画出了荷载箭头', String(loadDrawnTotal(dirty)))
  expect(dirty.store.showLabels === true, '③ 弄脏：信息标签打开')
  expect(dirty.store.showUndeformed === true, '③ 弄脏：原始构形叠加打开')
  expect(dirty.store.hidden.length === 1, '③ 弄脏：1 根构件被隐藏')
  expect(dirty.store.resultView === 'resultColor', '③ 弄脏：停在 D/C 云图', dirty.store.resultView)
  expect(dirty.store.resultColorProviderId === 'steel-utilization', '③ 弄脏：云图 provider = steel-utilization')
  const dirtyCameraDistance = dirty.camera?.distance ?? 0
  expect(dirtyCameraDistance > 0, '③ 弄脏：相机已缩放（distance > 0）', String(dirtyCameraDistance))
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p360-02-dirty-view.png` })

  const revisionDirty = dirty.store.viewResetRevision
  const docGuidBeforeUnlock = docGuidOf((await structState())?.document)

  /* ═══════════ 4. 解锁：完整清理 + 还原视图 ═══════════ */
  const clearStart = Date.now()
  await lockButton().click()
  await waitUntil(async () => (await page.locator('.bio-unlock-confirm').count()) > 0, '解锁确认框', 15000)
  expect(true, '④ 有结果时解锁先弹确认框（结果会被删除）')
  await page.locator('.bio-unlock-confirm').first().click()
  await waitUntil(async () => {
    const state = await structState()
    return (state?.run === undefined || state?.run === null) && (await serverLocked()) === false
  }, '服务端清结果并解锁', 60000, 300)
  await waitUntil(
    async () => {
      const view = await readView()
      return view.store.hasSolution === false && view.store.resultView === 'none'
    },
    '视口结果镜像清空',
    15000,
  )
  await wait(1600)
  const cleared = await readView()
  expect((await structState())?.run == null, '④ 解锁后服务端结果槽为空（run 不存在）')
  expect((await serverLocked()) === false, '④ 解锁已写入服务端（locked=false）')
  expect((await lockText()) === '锁定', '④ 解锁后状态栏按钮回到「锁定」')
  expect(cleared.store.hasSolution === false, '④ 位移结果不可见（solution=null）')
  expect(cleared.store.modal === null, '④ 模态结果不可见（modal=null）')
  expect(cleared.store.buckling === null, '④ 屈曲结果不可见（buckling=null）')
  expect(cleared.store.timeHistories === null, '④ 时程结果不可见（timeHistories=null）')
  expect(cleared.store.caseName === null, '④ 当前工况清空（不留下已不存在的工况名）')
  expect(cleared.store.resultView === 'none', '④ 三维视图回到原始结构（resultView=none）')
  expect(cleared.store.frameStress === null, '④ 框架应力结果清空')
  expect(
    cleared.store.showPointLoads === false &&
      cleared.store.showFrameLoads === false &&
      cleared.store.showSurfaceLoads === false,
    '④ 荷载显示全部清除（点/框架/面）',
  )
  expect(cleared.store.showGravity === false, '④ 自重箭头清除')
  expect(cleared.store.showLabels === false, '④ 信息标签清除')
  expect(cleared.store.showUndeformed === false, '④ 原始构形叠加清除')
  expect(cleared.store.hidden.length === 0, '④ 隐藏集合清除（回到整栋结构）')
  expect(cleared.store.deformationContour === 'magnitude', '④ 变形着色回到默认 |u|')
  expect(cleared.store.frameStressComponent === 'axial', '④ 框架应力分量回到默认')
  expect(cleared.store.modeOrder === 1 && cleared.store.resultStep === 1, '④ 振型阶次 / 时程步回到第 1')
  expect(cleared.store.resultColorProviderId === null, '④ 云图 provider 选择清空（D/C 入口不可见）')
  expect(cleared.color === null || cleared.color.valueCount === 0, '④ D/C 云图数据不可见（valueCount=0）', JSON.stringify(cleared.color))
  expect(loadDrawnTotal(cleared) === 0, '④ 荷载箭头从画布清除', String(loadDrawnTotal(cleared)))
  expect(
    cleared.store.viewResetRevision > revisionDirty,
    '④ 解锁请求视口 fit all（viewResetRevision 增加）',
    `${revisionDirty} → ${cleared.store.viewResetRevision}`,
  )
  expect(
    cleared.camera !== null && cleared.camera.distance > dirtyCameraDistance,
    '④ 相机 fit all：从缩放态回到全模型',
    `${dirtyCameraDistance?.toFixed?.(3) ?? dirtyCameraDistance} → ${cleared.camera?.distance?.toFixed?.(3) ?? cleared.camera?.distance}`,
  )
  if (cleared.bounds !== null && cleared.camera !== null) {
    const center = [0, 1, 2].map(
      (axis) => (cleared.bounds.min[axis] + cleared.bounds.max[axis]) / 2,
    )
    expect(
      [0, 1, 2].every((axis) => Math.abs(cleared.camera.target[axis] - center[axis]) < 0.05),
      '④ 相机 target 落在原始结构包围盒中心',
      JSON.stringify({ target: cleared.camera.target, center }),
    )
  } else {
    expect(false, '④ 相机 fit all：包围盒可读')
  }
  expect(
    /尚未求解|结果已清空/.test(cleared.store.status),
    '④ 状态栏同步为「尚未求解」',
    cleared.store.status,
  )

  // 结果面板 / 状态栏文字同步：切到右栏「结果」。
  await page.locator('.bio-slot-right .bio-tab', { hasText: '结果' }).first().click()
  await wait(600)
  const resultsPanelText = await page.locator('.bio-results').first().innerText().catch(() => '')
  expect(/尚未求解/.test(resultsPanelText), '④ 结果面板显示「尚未求解」', resultsPanelText.replaceAll('\n', ' | ').slice(0, 180))
  const statusBarText = await page.locator('.bio-status-text').innerText().catch(() => '')
  expect(/尚未求解|结果已清空/.test(statusBarText), '④ 状态栏文字同步清空', statusBarText)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p360-03-unlocked-clean.png` })

  // 钢 D/C 结果失效 + Ribbon 入口禁用。
  const steelAfter = (await getJson('/api/steel/state')).json
  expect(steelAfter?.result === null || steelAfter?.result === undefined, '④ 钢 D/C 验算结果清空')
  expect(steelAfter?.resultStale === true, '④ 钢 D/C 结果标记为过期（inputHash 失效）')
  await selectTab('steel')
  await waitUntil(
    async () => (await command('steel.cloud').getAttribute('aria-disabled')) === 'true',
    '钢 D/C 云图按钮回到禁用态',
    15000,
  )
  const cloudTitle = (await command('steel.cloud').getAttribute('title')) ?? ''
  expect((await command('steel.cloud').getAttribute('aria-disabled')) === 'true', '④ 钢 D/C 云图按钮禁用')
  expect(/过期|请先运行验算/.test(cloudTitle), '④ 钢 D/C 禁用原因可读（结果已过期/请先验算）', cloudTitle)

  // 文档没有被解锁/清结果改动；锁定语义不变。
  const docAfter = (await structState())?.document
  expect(
    docGuidOf(docAfter) === docGuidBeforeUnlock &&
      (Array.isArray(docAfter?.members) ? docAfter.members.length : 0) === memberCountBefore,
    '④ 解锁只删结果，文档 guid / 构件数不变',
    `${docGuidBeforeUnlock} / ${docAfter?.guid}`,
  )
  await lockButton().click()
  await waitUntil(async () => (await serverLocked()) === true, '解锁后再次锁定', 15000)
  expect((await lockText()) === '解锁', '④ 再次锁定：按钮回到「解锁」（锁定语义不变）')
  expect((await page.locator('.bio-unlock-confirm').count()) === 0, '④ 清空结果后再解锁不弹确认框')
  await lockButton().click()
  await waitUntil(async () => (await serverLocked()) === false, '再次解锁', 15000)
  expect((await lockText()) === '锁定', '④ 无结果时解锁立即生效（不弹确认框）')

  /* ═══════════ 5. 连续第二次求解：先还原再进变形 ═══════════ */
  await solve('第二次真机求解完成')
  const second = await readView()
  expect(second.store.hasSolution, '⑤ 第二次求解结果落地')
  expect(second.store.resultView === 'deformation', '⑤ 第二次求解自动进入变形视图', second.store.resultView)

  // 把第二次求解后的视图弄脏，再求解第三次：验证"先还原视图"。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultView('momentY')
    store.setShowFrameLoads(true)
    store.setShowGravity(true)
    store.setShowLabels(true)
    store.setShowUndeformed(true)
    store.setHiddenMembers(new Set([3, 4]))
    store.setDeformationContour('uy')
  })
  await wait(700)
  const canvas2 = page.locator('canvas').first()
  const canvasBox2 = await canvas2.boundingBox()
  await page.mouse.move(canvasBox2.x + canvasBox2.width / 2, canvasBox2.y + canvasBox2.height / 2)
  await page.mouse.wheel(0, -1000)
  await wait(700)
  const dirtySecond = await readView()
  const dirtySecondDistance = dirtySecond.camera?.distance ?? 0
  expect(dirtySecond.store.resultView === 'momentY', '⑤ 第二次求解后弄脏：内力视图', dirtySecond.store.resultView)
  expect(dirtySecond.store.hidden.length === 2, '⑤ 第二次求解后弄脏：隐藏 2 根构件')
  expect(dirtySecond.store.showFrameLoads === true, '⑤ 第二次求解后弄脏：荷载箭头打开')

  // 记录 resultView 的每一次 store 变化：求解完成后必须先出现 none。
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    window.__p360views = []
    if (typeof window.__p360unsub === 'function') window.__p360unsub()
    window.__p360unsub = store.subscribe(() => {
      const last = window.__p360views[window.__p360views.length - 1]
      if (store.resultView !== last) window.__p360views.push(store.resultView)
    })
  })
  await solve('第三次真机求解完成')
  await wait(1200)
  const transitions = await page.evaluate(() => window.__p360views ?? [])
  const lastNone = transitions.lastIndexOf('none')
  const lastDeformation = transitions.lastIndexOf('deformation')
  expect(lastNone >= 0, '⑤ 求解完成先还原视图（resultView 经过 none）', JSON.stringify(transitions))
  expect(lastDeformation > lastNone, '⑤ 还原之后才进入变形视图', JSON.stringify(transitions))
  expect(
    transitions.slice(lastNone, lastDeformation).every((view) => view === 'none'),
    '⑤ none → deformation 之间没有残留旧视图',
    JSON.stringify(transitions),
  )
  const third = await readView()
  expect(third.store.resultView === 'deformation', '⑤ 第三次求解停在新结果的变形视图')
  expect(third.store.hidden.length === 0, '⑤ 第三次求解不残留第二次的隐藏构件', JSON.stringify(third.store.hidden))
  expect(third.store.showFrameLoads === false, '⑤ 第三次求解不残留第二次的荷载箭头')
  expect(third.store.showLabels === false, '⑤ 第三次求解不残留第二次的信息标签')
  expect(third.store.showUndeformed === false, '⑤ 第三次求解不残留第二次的原始构形叠加')
  expect(third.store.deformationContour === 'magnitude', '⑤ 第三次求解变形着色回到默认')
  expect(third.store.resultColorProviderId === null, '⑤ 第三次求解不残留云图 provider')
  expect(third.store.frameStress === null, '⑤ 第三次求解 frameStress 为干净状态')
  expect(
    typeof third.store.inputHash === 'string' && third.store.inputHash !== '',
    '⑤ 新结果带 inputHash（结果版本有效）',
    String(third.store.inputHash),
  )
  expect(
    third.camera !== null && third.camera.distance > dirtySecondDistance,
    '⑤ 第三次求解相机 fit all：不残留第二次的缩放',
    `${dirtySecondDistance?.toFixed?.(3) ?? dirtySecondDistance} → ${third.camera?.distance?.toFixed?.(3) ?? third.camera?.distance}`,
  )
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p360-04-second-solve.png` })

  expect(pageErrors.length === 0, '⑥ 0 pageerror', JSON.stringify(pageErrors.slice(0, 3)))
  expect(consoleErrors.length === 0, '⑥ 0 console error', JSON.stringify(consoleErrors.slice(0, 3)))

  /* ═══════════ 6. 混凝土 D/C 同样随解锁失效 ═══════════ */
  const concreteFixture = await openFixture(CONCRETE_WORKSPACE)
  expect(concreteFixture.opened.status === 200, '⑦ 混凝土夹具打开（concrete-frame）', concreteFixture.opened.text.slice(0, 200))
  await page.goto(`${BASE}?workspace=${CONCRETE_WORKSPACE}`, { waitUntil: 'domcontentloaded' })
  await waitUntil(
    async () => (await page.locator('.bio-shell-ribbon-tab[data-tab="frames"]').count()) === 1,
    '混凝土夹具功能区装配',
    30000,
  )
  await waitUntil(async () => (await readView()).camera !== null, '混凝土视口挂载', 60000)
  // 混凝土夹带有“地震只能手动等效施加”的 warning：不满足干净求解条件，
  // 不会自动切变形视图（P7.15）。本段只验证 D/C 结果随解锁失效。
  await solve('混凝土夹具求解完成', { expectDeformation: false })
  const concreteRun = await postJson('/api/concrete/run', {})
  expect(concreteRun.status === 200 && concreteRun.json?.ok === true, '⑦ 混凝土验算运行成功', concreteRun.text.slice(0, 200))
  const concreteBefore = (await getJson('/api/concrete/state')).json
  expect(concreteBefore?.result !== null && concreteBefore?.result !== undefined, '⑦ 混凝土验算结果存在（D/C 可画）')
  expect(concreteBefore?.resultStale === false, '⑦ 混凝土验算结果未过期')

  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultColorProvider('concrete.dc')
    store.setResultView('resultColor')
    window.dispatchEvent(new CustomEvent('bio:concrete-changed', { detail: {} }))
  })
  await waitUntil(
    async () => {
      const view = await readView()
      return view.color !== null && view.color.valueCount > 0 && view.color.visible === true
    },
    '混凝土 D/C 云图数据到达',
    30000,
  )
  const concreteCloud = await readView()
  expect(concreteCloud.color.valueCount > 0, '⑦ 混凝土 D/C 云图有真实数值', String(concreteCloud.color.valueCount))

  await lockButton().click()
  await waitUntil(async () => (await page.locator('.bio-unlock-confirm').count()) > 0, '混凝土解锁确认框', 15000)
  await page.locator('.bio-unlock-confirm').first().click()
  await waitUntil(async () => {
    const state = await structState()
    return (state?.run === undefined || state?.run === null) && (await serverLocked()) === false
  }, '混凝土结果清空并解锁', 60000, 300)
  await wait(1200)
  const concreteAfter = (await getJson('/api/concrete/state')).json
  expect(concreteAfter?.result === null || concreteAfter?.result === undefined, '⑦ 解锁后混凝土 D/C 结果清空')
  expect(concreteAfter?.resultStale === true, '⑦ 混凝土 D/C 结果标记为过期（inputHash 失效）')
  const concreteView = await readView()
  expect(concreteView.store.resultView === 'none', '⑦ 解锁后混凝土画布回到原始结构')
  expect(concreteView.color === null || concreteView.color.valueCount === 0, '⑦ 解锁后混凝土云图数据不可见')
  await tabByText('混凝土').click()
  await wait(400)
  await waitUntil(
    async () => (await command('concrete.cloud').getAttribute('aria-disabled')) === 'true',
    '混凝土 D/C 云图按钮回到禁用态',
    15000,
  )
  expect((await command('concrete.cloud').getAttribute('aria-disabled')) === 'true', '⑦ 混凝土 D/C 云图按钮禁用')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/p360-05-concrete-cleared.png` })

  const passed = checks.filter((check) => check.pass).length
  note('')
  note(`P360 真机验收：${passed}/${checks.length} PASS`)
  if (passed !== checks.length) {
    note('失败项：')
    for (const check of checks.filter((item) => !item.pass)) note(`FAIL ${check.label}`)
    exitCode = 1
  } else if (passed < 35) {
    note(`断言数不足 35（实际 ${passed}）`)
    exitCode = 1
  } else {
    exitCode = 0
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack : String(error)}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n\n${JSON.stringify(checks, null, 2)}\n`, 'utf8')
  exitCode = 1
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  await wait(300)
  process.exitCode = exitCode
}
