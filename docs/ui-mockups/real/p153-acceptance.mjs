/**
 * P153 真机验收：非结果视图的五种**模型着色方式**。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *
 *   node docs/ui-mockups/real/p153-acceptance.mjs
 *
 * 覆盖：
 *   ① 加载一个演示工作区（1 材料 / 2 框架截面 / 1 面截面 / 3 个**无颜色**
 *      显式分组），确认文档计数；
 *   ② 设置 → 显示 → 着色方式依次选 默认 / 按材料 / 按截面 / 按对象类型 /
 *      按分组：断言 store 同源的 HUD `data-color-mode`、图例标题、条目与色块数，
 *      并用同一份 `model-color.js` 复算 `modelColorMap` 的颜色数量（>0，默认=0）；
 *   ③ 按分组：三个组都出现颜色（不再是"无色组=没效果"），颜色互不相同；
 *   ④ 切到结果视图（变形）：模型色图例消失但着色方式保留；切回原始模型后
 *      图例恢复、方式仍是"按分组"；
 *   ⑤ 截图 p153-01…05；控制台 0 非预期 error、无意外 4xx/5xx。
 *
 * 服务用 `/tmp/p153-*` 隔离，退出即清理；端口 5214（可用 BIO_P153_PORT 覆盖）。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

import { buildWorkspace } from '../../../examples/bio-demo-web/src/model.ts'
import { modelColorMap } from '../../../packages/bio-plugin-struct/client/model-color.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P153_PORT ?? 5214)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p153-color-data'
const WORKSPACE_DIR = '/tmp/p153-color-workspace'
const WORKSPACE_NAME = '颜色模式演示'
const PROJECT_DIR = resolve(WORKSPACE_DIR, WORKSPACE_NAME)
const FEMRS_MODULE =
  process.env.FEMRS_MODULE ??
  '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p153-verify-log.txt')

const MODES = [
  ['default', '默认（按框架/面）', null],
  ['material', '按材料着色', 'C30（4）'],
  ['section', '按截面着色', '框架截面'],
  ['type', '按对象类型着色', '框架构件（4）'],
  ['group', '按组着色', '首段组'],
]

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

/* ─────────────────── 0. 夹具：1 材料 / 2 框架 / 1 面 / 3 个无色组 ─────────────────── */

const fixture = buildWorkspace('portal-frame').document
const GROUP_IDS = [80, 81, 82]
const SURFACE_SECTION_ID = 90
const membersWithGroups = fixture.members.map((member, index) => ({
  ...member,
  groupIds: [GROUP_IDS[index % GROUP_IDS.length]],
}))
const demoDocument = {
  ...fixture,
  members: membersWithGroups,
  surfaceSections: [
    ...(fixture.surfaceSections ?? []),
    { id: SURFACE_SECTION_ID, name: '板 150 厚', params: { thickness: 0.15 } },
  ],
  groups: [
    { id: 80, kind: 'custom', name: '首段组', membership: 'explicit', attributes: {} },
    { id: 81, kind: 'custom', name: '次段组', membership: 'explicit', attributes: {} },
    { id: 82, kind: 'custom', name: '三段组', membership: 'explicit', attributes: {} },
  ],
  nextId: 100,
}

let child = null
let browser = null
let exitCode = 0

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(PROJECT_DIR, { recursive: true })
writeFileSync(resolve(PROJECT_DIR, 'project.json'), JSON.stringify(demoDocument, null, 2), 'utf8')

/* ─────────────────────────── 1. 起服务 ─────────────────────────── */

const serverLines = []
child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
    FEMRS_MODULE,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
note(`演示服务 PID=${child.pid}（端口 ${PORT}，数据 ${DATA_DIR}，工作区 ${WORKSPACE_DIR}）`)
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

const waitForServer = async (timeoutMs) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (serverLines.some((line) => line.includes('装配失败'))) {
      throw new Error('服务装配失败（见服务端日志）')
    }
    await wait(200)
  }
  throw new Error(`服务 ${timeoutMs} ms 内没有启动`)
}
await waitForServer(180_000)

/** 直接读接口：文档（/api/struct/state）与几何（/api/state）。 */
const getJson = async (path) => {
  const response = await fetch(`${BASE.replace(/\/$/, '')}${path}`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`GET ${path} → ${response.status}`)
  return response.json()
}

/* ─────────────────────────── 2. 浏览器 ─────────────────────────── */

try {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const consoleErrors = []
  const failedResponses = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().includes('/favicon')) {
      failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })

  const stateLoaded = page.waitForResponse(
    (response) => response.url().includes('/api/state') && response.status() === 200,
    { timeout: 180_000 },
  )
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await stateLoaded
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await wait(1200)

  const projectState = page.waitForResponse(
    (response) =>
      response.url().includes('/api/state') &&
      response.status() === 200 &&
      decodeURIComponent(response.url()).includes(WORKSPACE_NAME),
    { timeout: 120_000 },
  )
  await page.selectOption('select.bio-workspace-select', { label: WORKSPACE_NAME })
  const workspaceId = await page.locator('select.bio-workspace-select').inputValue()
  await projectState.catch(() => {})
  await page.waitForSelector('.bio-viewport-hud', { timeout: 60_000 })
  await page.waitForFunction(
    () => (document.querySelector('.bio-viewport-hud')?.textContent ?? '').includes('原始构架'),
    null,
    { timeout: 120_000 },
  )
  await wait(1500)

  /* ── 3. 文档计数：1 材料 / 2 框架截面 / 1 面截面 / 3 个无色显式组 ── */
  note(`工作区 id=${workspaceId}`)
  const state = await getJson('/api/struct/state')
  const document = state?.document
  expect(Array.isArray(document?.materials) && document.materials.length === 1, '文档：1 个材料')
  expect(
    Array.isArray(document?.frameSections) && document.frameSections.length === 2,
    '文档：2 个框架截面',
    String(document?.frameSections?.length),
  )
  expect(
    Array.isArray(document?.surfaceSections) && document.surfaceSections.length === 1,
    '文档：1 个面截面',
    String(document?.surfaceSections?.length),
  )
  const explicitGroups = (document?.groups ?? []).filter(
    (group) => group?.membership === 'explicit' && group?.kind === 'custom',
  )
  expect(explicitGroups.length === 3, '文档：3 个显式分组', String(explicitGroups.length))
  expect(
    explicitGroups.every((group) => group?.attributes?.color === undefined),
    '文档：三个显式分组都**没有**颜色属性（验证兜底调色板）',
  )
  const geometry = await getJson(`/api/state?workspace=${encodeURIComponent(workspaceId)}`)
  expect(
    Array.isArray(geometry?.members) && geometry.members.length === 4,
    '几何：4 根框架构件',
    String(geometry?.members?.length),
  )

  /* ── 4. 五种模式：设置下拉 → HUD 图例 → 纯函数复算 ── */
  const openDisplaySettings = async () => {
    // P95 起「设置」是 Ribbon「文件」页最后的系统按钮（`bio.file.settings`）。
    await page.locator('[role="tab"]', { hasText: '文件' }).first().click()
    await wait(200)
    await page.locator('[data-command="bio.file.settings"]').first().click()
    await page.locator('button.bio-settings-nav-item[data-section="bio.display"]').click()
    await page.waitForSelector('#bio-struct-color-mode', { timeout: 30_000 })
    await wait(150)
  }
  const closeSettings = async () => {
    await page.locator('.bio-settings-close').click()
    await wait(250)
  }
  const readHud = () =>
    page.evaluate(() => {
      const hud = document.querySelector('.bio-viewport-hud')
      if (hud === null) return null
      const dots = [...hud.querySelectorAll('[data-legend-role="model-color"]')]
      return {
        text: hud.textContent ?? '',
        colorMode: hud.dataset.colorMode ?? '',
        legendCount: Number(hud.dataset.colorLegendCount ?? '0'),
        dotCount: dots.length,
        dotColors: dots.map((dot) => getComputedStyle(dot).backgroundColor),
      }
    })

  const modeCounts = {}
  for (const [mode, title, sample] of MODES) {
    await openDisplaySettings()
    await page.selectOption('#bio-struct-color-mode', mode)
    await wait(250)
    const selected = await page.locator('#bio-struct-color-mode').inputValue()
    expect(selected === mode, `设置下拉：选择 ${mode} 后回读一致`, selected)
    await closeSettings()
    await page.waitForFunction(
      (expected) => document.querySelector('.bio-viewport-hud')?.dataset.colorMode === expected,
      mode,
      { timeout: 30_000 },
    )
    await wait(700)
    const hud = await readHud()
    expect(hud !== null, `${mode}：读到 HUD`)
    expect(hud?.colorMode === mode, `${mode}：HUD 着色方式与设置同源`, String(hud?.colorMode))

    const map = modelColorMap(document, mode, geometry)
    modeCounts[mode] = { colors: map.colors.size, legend: map.legend.length }
    if (mode === 'default') {
      expect(map.colors.size === 0 && map.legend.length === 0, 'default：不着色、无图例')
      expect(!hud?.text.includes('着色'), 'default：HUD 不出现模型色图例', hud?.text.slice(0, 160))
      expect(hud?.dotCount === 0, 'default：模型色图例 0 个色块', String(hud?.dotCount))
    } else {
      expect(map.colors.size > 0, `${mode}：modelColorMap 颜色数量 > 0`, String(map.colors.size))
      expect(hud?.text.includes(title), `${mode}：HUD 图例标题「${title}」`, hud?.text.slice(0, 200))
      expect(
        hud?.legendCount === map.legend.length,
        `${mode}：图例条目数与 modelColorMap 一致`,
        `${hud?.legendCount} / ${map.legend.length}`,
      )
      expect(
        hud?.dotCount === Math.min(map.legend.length, 8),
        `${mode}：色块数 = 图例条目（最多 8 条）`,
        `${hud?.dotCount} / ${Math.min(map.legend.length, 8)}`,
      )
      if (sample !== null) {
        expect(hud?.text.includes(sample), `${mode}：HUD 出现条目「${sample}」`, hud?.text.slice(0, 240))
      }
    }
    await page.screenshot({ path: resolve(HERE, `p153-0${MODES.indexOf(MODES.find((m) => m[0] === mode)) + 1}-${mode}.png`) })
    note(
      `  ${mode}：colors=${map.colors.size}，legend=${map.legend.length}，HUD 色块=${hud?.dotCount}，` +
        `条目=${map.legend.map((entry) => `${entry.name}(${entry.memberCount + (entry.linkCount ?? 0)})`).join(' / ') || '无'}`,
    )
  }

  /* ── 5. 按分组：三个无色组都有颜色且互不相同 ── */
  const groupMap = modelColorMap(document, 'group', geometry)
  expect(groupMap.legend.length === 3, '按分组：三个组都进图例', String(groupMap.legend.length))
  const groupColors = groupMap.legend.map((entry) => entry.color)
  expect(
    groupColors.every((color) => /^#[0-9a-f]{6}$/.test(color)),
    '按分组：每个组都有合法颜色（无颜色组也生成）',
    groupColors.join(','),
  )
  expect(new Set(groupColors).size === 3, '按分组：三个组颜色互不相同', groupColors.join(','))
  expect(
    groupMap.legend.map((entry) => entry.memberCount).join(',') === '2,1,1',
    '按分组：图例计数 2/1/1',
    groupMap.legend.map((entry) => entry.memberCount).join(','),
  )
  expect(groupMap.colors.size === 4, '按分组：4 根构件都分到颜色', String(groupMap.colors.size))

  /* ── 6. 结果视图：模型色让位；切回原始模型后保留方式 ── */
  const activateTab = async (label) => {
    await page.locator('[role="tab"]', { hasText: label }).first().click()
    await wait(300)
  }
  const clickCommand = async (id) => {
    await page.locator(`[data-command="${id}"]`).first().click({ force: true })
    await wait(500)
  }
  await activateTab('结果')
  await clickCommand('struct.result.deformation')
  await wait(600)
  const inResult = await readHud()
  expect(inResult?.colorMode === 'group', '结果视图：着色方式仍然是 group（未被清掉）', String(inResult?.colorMode))
  expect(inResult?.dotCount === 0, '结果视图：模型色图例消失（结果色阶优先）', String(inResult?.dotCount))
  expect(
    !(inResult?.text.includes('按组着色') && inResult?.text.includes('首段组')),
    '结果视图：HUD 不叠加模型色图例',
    inResult?.text.slice(0, 200),
  )

  await clickCommand('struct.result.none')
  await wait(800)
  const back = await readHud()
  expect(back?.colorMode === 'group', '切回原始模型：着色方式保留 group', String(back?.colorMode))
  expect(back?.legendCount === 3 && back?.dotCount === 3, '切回原始模型：按分组图例恢复', `${back?.legendCount}/${back?.dotCount}`)
  expect(back?.text.includes('首段组'), '切回原始模型：图例条目仍在', back?.text.slice(0, 200))
  await page.screenshot({ path: resolve(HERE, 'p153-06-result-view-color-modes.png') })

  const unexpectedConsole = consoleErrors.filter(
    (line) => !line.includes('favicon') && !line.includes('Download the React DevTools'),
  )
  expect(unexpectedConsole.length === 0, '浏览器控制台 0 非预期 error', unexpectedConsole.slice(0, 3).join(' | '))
  expect(failedResponses.length === 0, '页面无意外 4xx/5xx', failedResponses.slice(0, 3).join(' | '))
  note(`各模式颜色数量：${JSON.stringify(modeCounts)}`)
} catch (error) {
  exitCode = 1
  note(`ERROR ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    await browser?.close()
  } catch {
    // 忽略关闭失败。
  }
  try {
    child?.kill('SIGTERM')
  } catch {
    // 忽略。
  }
  await wait(600)
  const passed = checks.filter((check) => check.pass).length
  note(`\n合计：${passed}/${checks.length} PASS`)
  writeFileSync(
    LOG_PATH,
    `${log.join('\n')}\n\nFAILED:\n${
      checks
        .filter((check) => !check.pass)
        .map((check) => `- ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
        .join('\n') || '（无）'
    }\n`,
    'utf8',
  )
  note(`日志：${LOG_PATH}`)
  process.exit(exitCode === 0 && checks.every((check) => check.pass) ? 0 : 1)
}
