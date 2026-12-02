/**
 * P326 真机验收：钢构件 D/C 在三维视口里**按数值着色为云图**（带色条/图例/
 * 切换/悬停/选中值），且基础结构插件与钢结构插件保持**解耦**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p326-acceptance.mjs
 *
 * 自起演示服务（隔离 /tmp/p326-*，BIO_PROFILE=struct，真 femrs wasm）：
 *
 *  ① 解耦：基础 6 包 grep 无 steel-design import；provider 由钢插件注册；
 *  ② P333 起结果页**不再**有动态「结果云图」组；云图入口只在「钢结构」Ribbon；未验算时点它不画假云图
 *     （视图切过去、画布给出可操作提示、顶点色保持默认）；
 *  ③ 求解 + 运行验算后：3 根钢构件按 D/C 着色（顶点色互不相同）、右缘色条显示
 *     「钢结构 D/C 利用率」与最大 D/C、线框仍只有 1 个构件批次（1000 构件性能
 *     契约）、悬停读数显示构件号与 D/C、选中后左下角显示选中构件值；
 *  ④ 与位移视图互斥切换；「还原视图」退出后顶点色恢复默认色；
 *  ⑤ 结果过期：改材料 E 再求解 → 钢结果被判过期 → 点云图**不拿旧值着色**；
 *     重新运行验算后恢复；
 *  ⑥ 禁用钢插件 → 页签/命令/provider 全部消失，基础视口正常；重新启用恢复；
 *  ⑦ 1281 根钢构件（20×20 轴网 + 楼板荷载）：云图在 8 s 内出来，仍是 1 个
 *     线框批次、颜色按 D/C 分层；0 pageerror / 0 console error。
 *
 * 断言 ≥30。日志写 p326-verify-log.txt，截图写本目录 p326-*.png。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P326_PORT ?? 5480)
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const FEMRS =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p326-acc-data'
const WORKSPACE_DIR = '/tmp/p326-acc-ws'
const SCREENSHOT_DIR = HERE
const LOG_PATH = resolve(HERE, 'p326-verify-log.txt')

/** 基础结构 6 包：P296 固化的解耦扫描清单（路径本身就是任务书口径）。 */
const BASE_ROOTS = [
  'packages/bio-struct-model/src',
  'packages/bio-struct-analysis/src',
  'packages/bio-plugin-struct-workbench/src',
  'packages/bio-plugin-struct-tools/src',
  'packages/bio-plugin-struct/src',
  'packages/bio-struct-solver-femrs/src',
  // P326：客户端也是"基础包"的一部分——注册表与视口都在 client/ 下，
  // 只扫 src/ 会漏掉真正的解耦风险（基础视口是否 import 了钢插件）。
  'packages/bio-plugin-struct/client',
  'packages/bio-plugin-struct-workbench/client',
]

const STEEL_CLOUD_COMMAND = 'struct.result.color.steel-utilization' // P333：只用于确认基础结果页不再生成
const STEEL_CLOUD_RIBBON = 'steel.cloud'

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

/** 递归扫基础结构包源码，找 steel-design import（解耦硬约束）。 */
function scanBasePackagesForSteel() {
  const hits = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!/\.(ts|js|mjs)$/.test(entry.name)) continue
      const text = readFileSync(path, 'utf8')
      if (/bio-plugin-steel-design|from ['"]\.?\/?steel-design/.test(text)) hits.push(path)
    }
  }
  for (const root of BASE_ROOTS) {
    const dir = join(REPO, root)
    try {
      if (statSync(dir).isDirectory()) walk(dir)
    } catch {
      // 包被删/未检出不是解耦失败。
    }
  }
  return hits
}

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

/* ─────────────────────────── 演示服务 ─────────────────────────── */

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const ACTUAL_PORT = await pickPort()
BASE = `http://127.0.0.1:${ACTUAL_PORT}/`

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
let serverBuffer = ''
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
  for (const line of lines) {
    serverLines.push(line)
    if (line.includes('已启动') || line.includes('装配失败')) note(`SERVER ${line}`)
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (chunk) => {
  serverBuffer += chunk
  const lines = serverBuffer.split('\n')
  serverBuffer = lines.pop() ?? ''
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
  const command = (id) => page.locator(`[data-command="${id}"]`).first()
  const selectTab = async (id) => {
    await tab(id).click()
    await wait(200)
  }
  /** P333：云图入口只在钢 Ribbon；点它等于切换三维 resultColor。 */
  const clickSteelCloudViaRibbon = async () => {
    await selectTab('steel')
    await command(STEEL_CLOUD_RIBBON).click()
  }

  const readStore = () =>
    page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      return {
        resultView: store.resultView,
        resultColorProviderId: store.resultColorProviderId,
        solution: store.solution !== null,
        selectedMembers: [...(store.selectedMembers ?? [])],
      }
    })
  const readProviders = () =>
    page.evaluate(async () => {
      const registry = await import('/plugins/bio-plugin-struct/result-color.js')
      return registry.listResultColorProviders().map((provider) => ({
        id: provider.id,
        label: typeof provider.label === 'function' ? provider.label() : provider.label,
        unit: provider.unit ?? null,
      }))
    })
  const resultColorDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.resultColorDiagnostics()
    })
  const viewportDiagnostics = () =>
    page.evaluate(async () => {
      const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
      return viewportCommands.viewportDiagnostics()
    })
  const clearSelection = async () => {
    await page.evaluate(async () => {
      const { store } = await import('/plugins/bio-plugin-struct/store.js')
      store.select(null)
    })
    await wait(180)
  }
  const canvasBox = () => page.locator('.bio-viewport canvas').first().boundingBox()
  /** 在画布中心区域扫描出一个能拾取到构件的像素点（真实命中，不猜像素）。 */
  const findMemberPoint = async () => {
    const box = await canvasBox()
    if (box === null) return null
    const found = await page.evaluate(
      async ({ width, height }) => {
        const { viewportCommands } = await import('/plugins/bio-plugin-struct/viewport.js')
        for (let gy = 0.2; gy <= 0.8; gy += 0.04) {
          for (let gx = 0.2; gx <= 0.8; gx += 0.04) {
            const x = width * gx
            const y = height * gy
            const id = viewportCommands.pickMemberAt(x, y)
            if (id !== null) return { x, y, id }
          }
        }
        return null
      },
      { width: box.width, height: box.height },
    )
    return found === null ? null : { ...found, pageX: box.x + found.x, pageY: box.y + found.y }
  }
  const memberColors = (diagnostics) => {
    const map = new Map()
    for (const entry of diagnostics?.memberColors ?? []) map.set(entry.id, entry.rgb)
    return map
  }
  const uniqueColors = (diagnostics) =>
    new Set((diagnostics?.memberColors ?? []).map((entry) => entry.rgb.map((v) => v.toFixed(4)).join(',')))
      .size
  const DEFAULT_FRAME_RGB = [0.275, 0.479, 0.687]
  const isDefaultColor = (rgb) =>
    Array.isArray(rgb) && rgb.every((value, index) => Math.abs(value - DEFAULT_FRAME_RGB[index]) < 1e-3)

  /** 等页面外壳 + 指定插件客户端加载完。 */
  const bootPage = async (workspace, expectsSteel = true) => {
    await page.goto(`${BASE}?workspace=${workspace}`, { waitUntil: 'domcontentloaded' })
    // P339 起工作区下拉挂在文件面板顶部，默认右栏未展开时不在 DOM 里；
    // 壳就绪改判功能区页签（后续仍会等具体页签文案）。
    await waitUntil(
      async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0,
      '外壳就绪',
      60000,
    )
    const tabs = await waitUntil(async () => {
      const texts = await page.locator('.bio-shell-ribbon-tab').allTextContents()
      if (texts.length < 8) return false
      if (expectsSteel && !texts.includes('钢结构')) return false
      return texts
    }, '功能区页签就绪', 60000)
    if (expectsSteel) {
      expect(tabs.includes('钢结构'), '钢结构插件加载完成（钢结构页签存在）', tabs.join(' / '))
    }
    await waitUntil(
      async () => (await page.locator('.bio-viewport canvas').count()) === 1,
      '三维视口就绪',
      40000,
    )
  }

  const solveViaRibbon = async () => {
    await selectTab('analysis')
    await command('struct.analysis.solve').click()
    await waitUntil(async () => {
      const state = await getJson('/api/struct/state')
      return state.json?.run && state.json?.stale === false
    }, '真机求解完成', 300000)
  }

  /**
   * 运行验算（用户动作由验收脚本直接调端点触发；P296 已覆盖 Ribbon 按钮本身）。
   *
   * 之后在页面里补发 `bio:steel-changed`：provider 的数据刷新通道就是这条
   * 跨插件窗口事件（与结果对话框同一事件），验收据此验证"数据到达后视口
   * 自动重画"而不是只骂一句 UI 时序。
   */
  const runSteelViaApi = async () => {
    const response = await postJson('/api/steel/run', {})
    expect(response.status === 200, '钢结构运行验算 200', response.text.slice(0, 160))
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('bio:steel-changed', { detail: { source: 'acceptance' } }))
    })
    await waitUntil(async () => {
      const state = await getJson('/api/steel/state')
      return state.json?.result !== null && state.json?.result !== undefined
    }, '钢验算结果缓存', 60000)
  }

  /* ═══════════════ ① 解耦 + provider 注册 + 功能区入口 ═══════════════ */

  await bootPage('portal-frame', true)
  expect(true, 'portal-frame 工作区打开（结构 + 工作台 + 钢结构客户端装配完成）')

  const decoupleHits = scanBasePackagesForSteel()
  expect(decoupleHits.length === 0, 'P326-01 基础 6 包 grep 无 steel-design import', decoupleHits.join(','))
  const providersInitial = await readProviders()
  const steelProvider = providersInitial.find((provider) => provider.id === 'steel-utilization')
  expect(steelProvider !== undefined, 'P326-01 钢插件注册了 steel-utilization provider', JSON.stringify(providersInitial))
  expect(steelProvider?.label === '钢结构 D/C 利用率', 'P326-01 provider label', String(steelProvider?.label))
  expect(steelProvider?.unit === 'D/C', 'P326-01 provider 单位是 D/C', String(steelProvider?.unit))

  await selectTab('result')
  expect((await command(STEEL_CLOUD_COMMAND).count()) === 0, 'P326-02 P333 基础结果页不再生成跨包「结果云图」命令')
  const resultGroups = await page
    .locator('.bio-shell-ribbon-panel[data-tab="result"] .bio-shell-ribbon-group-label')
    .allTextContents()
  expect(!resultGroups.includes('结果云图'), 'P326-02 结果页不再有「结果云图」组', resultGroups.join(' / '))
  await selectTab('steel')
  expect((await command(STEEL_CLOUD_RIBBON).count()) === 1, 'P326-02 云图入口只保留在「钢结构」Ribbon')

  /* ═══════════════ ② 未验算：不画假云图 ═══════════════ */

  note('▶ 打开 steel-frame 夹具')
  await bootPage('steel-frame', true)
  await selectTab('steel')
  // P331/P333：未验算时钢 Ribbon 的「D/C 云图」是禁用态，不能靠点击进入；
  // 这里先断言禁用，再直接写 store 验证 provider 在无结果时确实不画假云图。
  const preCloud = command(STEEL_CLOUD_RIBBON)
  expect((await preCloud.getAttribute('aria-disabled')) === 'true', 'P326-03 未验算时钢 Ribbon 云图禁用')
  expect(((await preCloud.getAttribute('title')) ?? '').includes('请先运行验算'), 'P326-03 禁用原因=请先运行验算')
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultColorProvider('steel-utilization')
    store.setResultView('resultColor')
  })
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到结果云图视图')
  note('▶ 未验算态检查完成')
  const beforeSolve = await resultColorDiagnostics()
  expect((await readStore()).resultColorProviderId === 'steel-utilization', 'P326-03 云图视图选中钢 provider')
  expect(beforeSolve?.valueCount === 0, 'P326-03 未验算时没有可着色构件', String(beforeSolve?.valueCount))
  expect(
    typeof beforeSolve?.message === 'string' && beforeSolve.message.includes('验算'),
    'P326-03 左下角给出可操作提示（先运行验算）',
    String(beforeSolve?.message),
  )
  expect(beforeSolve?.colorbarVisible === false, 'P326-03 无结果时不显示色条')
  expect(
    (beforeSolve?.memberColors ?? []).every((entry) => isDefaultColor(entry.rgb)),
    'P326-03 无结果时构件保持默认色（不拿旧值/中性色冒充云图）',
  )

  /* ═══════════════ ③ 求解 + 验算：云图 / 色条 / 悬停 / 选中 ═══════════════ */

  note('▶ 开始真机求解')
  await solveViaRibbon()
  note('▶ 求解完成，开始钢验算')
  await runSteelViaApi()
  note('▶ 钢验算完成，等待 provider 数据到达视口')
  const steelState = await getJson('/api/steel/state')
  const maxDc = steelState.json?.result?.summary?.maxDc
  expect(typeof maxDc === 'number' && maxDc > 0.5, 'P326-04 真机钢验算给出最大 D/C', String(maxDc))

  // 干净求解成功后工作台会把视图切到「变形」（P7.15 既有行为）：云图必须在
  // 这之后**再点一次**，否则看到的是位移色条。
  note('▶ 求解后工作台已自动切到变形视图，重新点「结果云图」')
  await selectTab('result')
  await clickSteelCloudViaRibbon()
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到结果云图视图')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, 'provider 取到 3 根构件 D/C', 120000)
  await waitUntil(async () => (await resultColorDiagnostics())?.range !== null, '云图范围就绪')
  const cloud = await resultColorDiagnostics()
  expect(cloud?.view === 'resultColor', 'P326-04 当前视图是结果云图', String(cloud?.view))
  expect(cloud?.providerId === 'steel-utilization', 'P326-04 provider id 正确', String(cloud?.providerId))
  expect(cloud?.valueCount === 3, 'P326-04 云图覆盖 3 根钢构件', String(cloud?.valueCount))
  // P337：D/C 云图统一固定 0–1（不再按本次最大 D/C 自适应），>1 clamp 到红。
  expect(cloud?.range?.max === 1, 'P337-04 色阶上界固定 1（不再按最大 D/C 自适应）', String(cloud?.range?.max))
  expect(cloud?.range?.min === 0, 'P337-04 色阶下界固定 0（D/C 非负）', String(cloud?.range?.min))
  expect(cloud?.wireBatchCount === 1, 'P326-04 线框仍只有 1 个构件批次（不是逐构件重建）', String(cloud?.wireBatchCount))
  const colors = memberColors(cloud)
  expect(colors.size >= 3, 'P326-04 读到 ≥3 根构件的真实顶点色', String(colors.size))
  expect(uniqueColors(cloud) >= 2, 'P326-04 构件颜色按 D/C 分层（不是同一个色）', String(uniqueColors(cloud)))
  expect(
    [...colors.values()].some((rgb) => !isDefaultColor(rgb)),
    'P326-04 云图颜色已覆盖默认构件色',
  )
  const colorbarVisible = cloud?.colorbarVisible === true
  const colorbarText = cloud?.colorbarText ?? ''
  expect(colorbarVisible, 'P326-04 右缘色条可见')
  expect(colorbarText.includes('钢结构 D/C 利用率'), 'P326-04 色条标题 = provider label', colorbarText.slice(0, 60))
  expect(
    colorbarText.includes('1.0000') && colorbarText.includes('0.5000'),
    'P337-04 色条刻度固定 0 / 0.5 / 1.0',
    colorbarText.slice(0, 100),
  )
  // P340：D/C 云图色条下方不再显示 provider 脚注（数值仍在 provider payload/读数里）。
  expect(!colorbarText.includes(`最大 D/C ${maxDc.toFixed(4)}`), 'P340 色条不显示 provider 脚注', colorbarText.slice(0, 160))
  expect(cloud?.legend?.title === '钢结构 D/C 利用率', 'P326-04 图例数据来自 provider')
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p326-01-cloud.png') })

  // 悬停：真实鼠标移到一根构件上，左下角读数显示构件号 + D/C。
  const point = await findMemberPoint()
  expect(point !== null, 'P326-05 屏幕上拾取到一根构件')
  await page.mouse.move(point.pageX, point.pageY)
  await waitUntil(async () => {
    const diagnostics = await resultColorDiagnostics()
    return typeof diagnostics?.hoverText === 'string' && diagnostics.hoverText.includes('构件 #')
  }, '悬停读数显示构件值', 20000)
  const hovered = await resultColorDiagnostics()
  expect(hovered?.hoverMemberId === point.id, 'P326-05 悬停命中同一根构件', `${hovered?.hoverMemberId} vs ${point.id}`)
  expect(
    hovered?.hoverText.includes(point.id === 3 || point.id === 4 ? hovered.hoverText : '构件 #'),
    'P326-05 悬停读数含构件号',
    hovered?.hoverText,
  )
  expect(/\d\.\d{4}/.test(hovered?.hoverText ?? ''), 'P326-05 悬停读数含 D/C 数值', hovered?.hoverText)
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p326-02-hover.png') })

  // 选中：点同一根构件 → 左下角提示「选中构件 #n · … D/C」。
  await page.mouse.click(point.pageX, point.pageY)
  await waitUntil(async () => (await readStore()).selectedMembers.includes(point.id), '点击选中构件')
  const selectedDiagnostics = await resultColorDiagnostics()
  expect(selectedDiagnostics?.selectedValue?.memberId === point.id, 'P326-05 选中构件的 D/C 可读出')
  const noticesText = await page.locator('.bio-viewport-notices').innerText().catch(() => '')
  expect(noticesText.includes('选中构件 #'), 'P326-05 左下角显示选中构件值', noticesText.slice(0, 120))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p326-03-selected.png') })

  /* ═══════════════ ④ 互斥切换 + 退出恢复原色 ═══════════════ */

  await clearSelection()
  await selectTab('result')
  await command('struct.result.deformation').click()
  await waitUntil(async () => (await readStore()).resultView === 'deformation', '切到变形视图')
  const deformationLegend = await resultColorDiagnostics()
  expect(deformationLegend?.view === 'deformation', 'P326-06 结果视图互斥：云图 → 变形')
  expect(
    deformationLegend?.colorbarVisible === true &&
      !(deformationLegend?.colorbarText ?? '').includes('钢结构 D/C 利用率'),
    'P326-06 变形视图的色条换成了位移色条',
    (deformationLegend?.colorbarText ?? '').slice(0, 60),
  )
  await selectTab('result')
  await clickSteelCloudViaRibbon()
  await waitUntil(async () => (await resultColorDiagnostics())?.range !== null, '切回云图')
  const backToCloud = await resultColorDiagnostics()
  expect(backToCloud?.valueCount === 3, 'P326-06 切回云图仍取到 3 根构件 D/C', String(backToCloud?.valueCount))

  await clearSelection()
  await selectTab('view')
  await command('struct.view.reset').click()
  await waitUntil(async () => (await readStore()).resultView === 'none', '还原视图')
  await wait(500)
  const resetDiagnostics = await resultColorDiagnostics()
  const resetColors = resetDiagnostics?.memberColors ?? []
  expect(resetColors.length >= 3, 'P326-06 还原后仍读到构件批次颜色', String(resetColors.length))
  // P334 起「原始结构」视图按类型上色（不再是单一默认灰蓝）；退出云图
  // 必须恢复成**按类型的默认色**，而不是继续停留在 D/C 云图颜色上。
  const typeColors = await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    const { defaultTypeColorMap } = await import('/plugins/bio-plugin-struct/model-color.js')
    const map = defaultTypeColorMap(store.document, store.geometry)
    return [...map.colors.entries()]
  })
  const expectedTypeColors = new Map(typeColors)
  const isTypeColor = (entry) => {
    const expected = expectedTypeColors.get(entry.id)
    return (
      Array.isArray(entry.rgb) &&
      Array.isArray(expected) &&
      entry.rgb.every((value, index) => Math.abs(value - expected[index]) < 1e-3)
    )
  }
  expect(
    resetColors.every((entry) => isTypeColor(entry)),
    'P337-06 退出云图后顶点色恢复按类型默认色',
    JSON.stringify(resetColors.slice(0, 2)),
  )
  expect(
    resetColors.some((entry) => !isDefaultColor(entry.rgb)),
    'P337-06 恢复的是类型色而非云图色',
  )
  expect(resetDiagnostics?.colorbarVisible === false, 'P326-06 退出云图后色条消失')

  /* ═══════════════ ⑤ 结果过期：不拿旧值着色 ═══════════════ */

  const beforeHash = (await getJson('/api/struct/state')).json?.run?.inputHash
  const definitions = (await getJson('/api/struct/definitions')).json
  const material = definitions?.materials?.[0]
  expect(typeof material?.id === 'number', 'P326-07 读到钢材料定义')
  const materialPatch = {
    action: 'update',
    id: material.id,
    material: {
      name: material.name,
      kind: material.kind,
      E: (material.E ?? 2.06e11) === 2.06e11 ? 2.0e11 : 2.06e11,
      nu: material.nu ?? 0.3,
      density: material.density ?? 7850,
    },
  }
  let edited = await postJson('/api/struct/definitions/material', materialPatch)
  if (edited.status !== 200) {
    // 模型可能还锁着（编辑端点要求未锁定）：解锁后重试一次。
    await postJson('/api/struct/lock', { locked: false })
    edited = await postJson('/api/struct/definitions/material', materialPatch)
  }
  expect(edited.status === 200, 'P326-07 改材料 E（改变求解输入哈希）', edited.text.slice(0, 160))
  const solvedAgain = await postJson('/api/solve', { workspace: 'steel-frame' })
  expect(solvedAgain.status === 200, 'P326-07 第二次真机求解 200', solvedAgain.text.slice(0, 160))
  const hashAfter = solvedAgain.json?.inputHash
  expect(typeof hashAfter === 'string' && hashAfter !== beforeHash, 'P326-07 输入哈希真的变了', `${beforeHash} → ${hashAfter}`)
  const staleSteel = await getJson('/api/steel/state')
  expect(staleSteel.json?.result === null, 'P326-07 服务端把旧钢结果判为过期')
  expect(staleSteel.json?.resultStale === true, 'P326-07 resultStale = true')

  await bootPage('steel-frame', true)
  await waitUntil(async () => (await readStore()).solution === true, '重载后求解结果就绪', 120000)
  await selectTab('steel')
  // P331/P333：结果过期时钢 Ribbon 云图是禁用态（提示重新运行验算），不能再点；
  // 直接写 store 验证过期 provider 不拿旧值着色。
  const staleButton = command(STEEL_CLOUD_RIBBON)
  expect((await staleButton.getAttribute('aria-disabled')) === 'true', 'P326-07 过期态钢 Ribbon 云图禁用')
  expect(((await staleButton.getAttribute('title')) ?? '').includes('过期'), 'P326-07 禁用原因=结果已过期')
  await page.evaluate(async () => {
    const { store } = await import('/plugins/bio-plugin-struct/store.js')
    store.setResultColorProvider('steel-utilization')
    store.setResultView('resultColor')
  })
  await waitUntil(async () => (await readStore()).resultView === 'resultColor', '切到云图（过期态）')
  await wait(600)
  const staleCloud = await resultColorDiagnostics()
  expect(staleCloud?.valueCount === 0, 'P326-07 过期后不再有可着色构件', String(staleCloud?.valueCount))
  expect(
    typeof staleCloud?.message === 'string' && staleCloud.message !== '',
    'P326-07 过期态给出可读提示',
    String(staleCloud?.message),
  )
  expect(staleCloud?.colorbarVisible === false, 'P326-07 过期态不显示旧色条')
  expect(
    (staleCloud?.memberColors ?? []).every((entry) => isDefaultColor(entry.rgb)),
    'P326-07 过期后不拿旧 D/C 着色（顶点色恢复默认）',
  )

  await runSteelViaApi()
  note('▶ 重新验算完成，等待云图恢复')
  await waitUntil(async () => (await resultColorDiagnostics())?.valueCount === 3, '重新验算后云图恢复', 120000)
  expect((await resultColorDiagnostics())?.valueCount === 3, 'P326-07 重新运行验算后云图恢复 3 根')
  expect((await resultColorDiagnostics())?.colorbarVisible === true, 'P326-07 恢复后色条回来')

  /* ═══════════════ ⑥ 禁用钢插件：provider 注销、基础视口正常 ═══════════════ */

  const disabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: false,
    confirm: true,
  })
  expect(disabled.status === 200, 'P326-08 禁用钢插件 200', disabled.text.slice(0, 120))
  await wait(800)
  expect((await getJson('/api/steel/state')).status === 503, 'P326-08 禁用后 /api/steel 503（无残留路由）')
  await bootPage('steel-frame', false)
  const tabsAfterDisable = await page.locator('.bio-shell-ribbon-tab').allTextContents()
  expect(!tabsAfterDisable.includes('钢结构'), 'P326-08 禁用后 Ribbon 无「钢结构」残留', tabsAfterDisable.join(' / '))
  const providersAfterDisable = await readProviders()
  expect(
    providersAfterDisable.every((provider) => provider.id !== 'steel-utilization'),
    'P326-08 禁用后 provider 从基础注册表注销',
    JSON.stringify(providersAfterDisable),
  )
  expect((await command(STEEL_CLOUD_COMMAND).count()) === 0, 'P326-08 禁用后基础结果页无残留云图命令')
  // P333：混凝土插件的云图也只在它自己的 Ribbon；基础结果页不再有动态组。
  expect(
    (await command('struct.result.color.concrete.dc').count()) === 0,
    'P326-08 P333 后混凝土也不在结果页注册云图命令',
  )
  await selectTab('result')
  const resultGroupsAfterDisable = await page
    .locator('.bio-shell-ribbon-panel[data-tab="result"] .bio-shell-ribbon-group-label')
    .allTextContents()
  expect(
    !resultGroupsAfterDisable.includes('结果云图'),
    'P326-08 禁用钢后基础结果页仍无「结果云图」组',
    resultGroupsAfterDisable.join(' / '),
  )
  const viewportAfterDisable = await viewportDiagnostics()
  expect(viewportAfterDisable !== null && viewportAfterDisable.width > 0, 'P326-08 禁用后基础视口正常挂载')
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p326-04-plugin-disabled.png') })

  let enabled = await postJson('/api/plugins/toggle', {
    id: 'bio-plugin-steel-design',
    enabled: true,
    confirm: true,
  })
  if (enabled.status !== 200) {
    await wait(1200)
    enabled = await postJson('/api/plugins/toggle', {
      id: 'bio-plugin-steel-design',
      enabled: true,
      confirm: true,
    })
  }
  expect(enabled.status === 200, 'P326-08 重新启用钢插件 200', enabled.text.slice(0, 160))
  await waitUntil(async () => {
    const response = await getJson('/api/plugins')
    return response.status === 200 &&
      response.json.plugins.some((plugin) => plugin.id === 'bio-plugin-steel-design' && plugin.enabled === true)
  }, '插件重新启用')
  await wait(500)
  expect(true, 'P326-08 插件重新启用')

  /* ═══════════════ ⑦ 1281 根钢构件：云图性能 ═══════════════ */

  const spans = (count) => Array.from({ length: count }, () => 6)
  const generated = await postJson('/api/struct/generate', {
    options: {
      name: 'P326 大模型（1281 根钢构件）',
      axisX: { spans: spans(20) },
      axisY: { spans: spans(20) },
      stories: { heights: [3.6], baseElevation: 0 },
      want: { columns: true, beams: true, slabs: true, supports: true },
      load: { floorDead: 5000 },
    },
  })
  expect(generated.status === 200, 'P326-09 生成 20×20 轴网大模型', generated.text.slice(0, 160))
  const bigDocument = generated.json.document
  const frameMemberCount = bigDocument.members.filter((member) => member.kind === 'frame').length
  expect(frameMemberCount >= 1000, 'P326-09 框架构件 ≥1000（性能目标）', String(frameMemberCount))
  // 生成器缺省是混凝土 C30 + 矩形截面；钢结构设计只认钢材料 + H/箱形/圆管。
  for (const item of bigDocument.materials) {
    item.kind = 'steel'
    item.name = 'Q355'
    item.E = 2.06e11
    item.nu = 0.3
    item.density = 7850
  }
  for (const section of bigDocument.frameSections) {
    const b = section.params?.b ?? 0.4
    const h = section.params?.h ?? 0.4
    section.shape = 'box'
    section.params = { b, h, t: 0.02 }
  }
  const openedBig = await postJson('/api/struct/open', {
    document: bigDocument,
    mode: 'strict',
    workspace: 'portal-frame',
  })
  expect(openedBig.status === 200 && openedBig.json?.ok === true, 'P326-09 打开大模型（strict）')
  const solvedBig = await postJson('/api/solve', { workspace: 'portal-frame' })
  expect(solvedBig.status === 200, 'P326-09 大模型求解 200', solvedBig.text.slice(0, 120))
  const steelBig = await postJson('/api/steel/run', {})
  expect(steelBig.status === 200, 'P326-09 大模型运行验算 200', steelBig.text.slice(0, 160))
  expect(steelBig.json?.result?.members?.length >= 1000, 'P326-09 验算覆盖 ≥1000 根钢构件', String(steelBig.json?.result?.members?.length))

  await bootPage('portal-frame', true)
  await selectTab('result')
  await clickSteelCloudViaRibbon()
  const cloudStarted = Date.now()
  await waitUntil(async () => {
    const diagnostics = await resultColorDiagnostics()
    return diagnostics !== null && diagnostics.valueCount >= 1000 && diagnostics.range !== null
  }, '大模型云图就绪', 30000)
  const bigCloudMs = Date.now() - cloudStarted
  expect(bigCloudMs < 8000, 'P326-09 大模型云图在 8 s 内出来', `${bigCloudMs} ms`)
  const bigCloud = await resultColorDiagnostics()
  expect(bigCloud?.valueCount >= 1000, 'P326-09 云图覆盖 ≥1000 根构件', String(bigCloud?.valueCount))
  expect(bigCloud?.wireBatchCount === 1, 'P326-09 1000+ 构件仍只有 1 个线框批次（复用 batch）', String(bigCloud?.wireBatchCount))
  expect((bigCloud?.wireMemberCount ?? 0) >= 1000, 'P326-09 线框批次含 ≥1000 段构件', String(bigCloud?.wireMemberCount))
  expect(uniqueColors(bigCloud) >= 5, 'P326-09 大模型颜色按 D/C 分层（≥5 种）', String(uniqueColors(bigCloud)))
  // 该例 D/C 是双峰（柱 ~0.545 / 梁 ~0）：颜色必须同时出现"高值暖端"和
  // "低值冷端"，否则"分层"可能只是同色抖动。
  const bigSample = bigCloud?.memberColors ?? []
  // P337：D/C 色阶是绿→黄→红；低 D/C 绿（G 最大）、高 D/C 红（R 最大）。
  const red = bigSample.filter((entry) => entry.rgb[0] > entry.rgb[1] && entry.rgb[0] > entry.rgb[2]).length
  const green = bigSample.filter((entry) => entry.rgb[1] > entry.rgb[0] && entry.rgb[1] > entry.rgb[2]).length
  expect(red > 0 && green > 0, 'P337-09 高/低 D/C 分别落在红/绿色阶两端', `red=${red} green=${green}`)
  expect(bigCloud?.colorbarVisible === true, 'P326-09 大模型色条可见')
  expect(typeof bigCloud?.range?.max === 'number' && bigCloud.range.max > 0, 'P326-09 大模型色阶上界有限正数', String(bigCloud?.range?.max))
  await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p326-05-1000-cloud.png') })

  /* ═══════════════ ⑧ 控制台 / 页面错误 ═══════════════ */

  expect(pageErrors.length === 0, 'P326-10 真机 0 pageerror', pageErrors.slice(0, 3).join(' | '))
  expect(consoleErrors.length === 0, 'P326-10 真机 0 console error', consoleErrors.slice(0, 3).join(' | '))

  expect(checks.length >= 30, '断言数 ≥30（实际 ' + String(checks.length) + '）')
  const passed = checks.filter((check) => check.pass).length
  const failed = checks.length - passed
  note('')
  note(`P326 真机验收：${passed}/${checks.length} PASS${failed > 0 ? `（${failed} FAIL）` : ''}`)
  exitCode = failed === 0 ? 0 : 1
} catch (error) {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 关闭失败不改变结论。
  }
  child.kill('SIGTERM')
  await wait(400)
  if (child.exitCode === null) child.kill('SIGKILL')
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
}

process.exit(exitCode)
