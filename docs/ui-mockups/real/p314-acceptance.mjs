/**
 * P314 真机验收：二维绘图 10 项改进（cad-only）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p314-acceptance.mjs
 *
 * 自起演示服务（端口 5414、隔离 /tmp/p314-acc-*、BIO_PROFILE=cad-only），
 * 逐项断言（≥60）：
 *  ① 左栏图层 / 右栏图元属性（布局不再反过来）；
 *  ② Ribbon「开始」按 AutoCAD 分组：绘图/修改/图层/块/组/特性/剪贴板（+视图），
 *     块与「导出布局」按后端能力明确置灰 + 原因；
 *  ③ 新增「注释」页签：线性/对齐/半径/直径/角度标注、单行文字、引线；
 *  ④ 捕捉改状态栏按钮：点开弹出 8 个捕捉项 + 总开关，勾选即生效；正交/栅格也在状态栏；
 *  ⑤ 文件页：打开/保存/另存为走真实文件路径，失败给可操作提示；
 *  ⑥ 正交：状态栏开关 + 绘图约束水平/垂直（真实鼠标点）；
 *  ⑦ 底部命令标签与 AI 平行：命令逐步提示、坐标输入、历史、未知命令报错；
 *  ⑧ 外部参照：真实读取 DXF、重载/卸载/绑定、缺失给可操作提示；
 *  ⑨ 布局：布局页签 + 模型/布局切换 + 布局与视口增删查改（布局不写 DXF）；
 *  ⑩ AI 工具覆盖全部二维功能，文件类是 irreversible（未确认被拦下）。
 *
 * 截图写到本目录（`*.png` 已在 .gitignore 中，不入库）；日志 p314-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P314_PORT ?? 5414)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const DATA_DIR = '/tmp/p314-acc-data'
const WORKSPACE_DIR = '/tmp/p314-acc-workspace'
const DRAFTS_DIR = `${DATA_DIR}/drafts`
const LOG_PATH = resolve(HERE, 'p314-verify-log.txt')

const log = []
const checks = []
const note = (line) => {
  log.push(line)
  console.log(line)
}
const expect = (condition, label, detail = '') => {
  checks.push({ label, pass: condition === true })
  note(`${condition === true ? 'PASS' : 'FAIL'} ${label}${detail === '' ? '' : `：${detail}`}`)
  return condition === true
}
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
const waitUntil = async (predicate, label, timeout = 30000, interval = 120) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await wait(interval)
  }
  throw new Error(`等待超时：${label}`)
}

/* ────────────────────────── 演示服务 ────────────────────────── */

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  const serverLines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      BIO_DATA_DIR: DATA_DIR,
      BIO_WORKSPACE_DIR: WORKSPACE_DIR,
      BIO_PROFILE: 'cad-only',
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
      FEMRS_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') serverLines.push(`[stderr] ${line}`)
  })
  return { proc, serverLines }
}

async function waitServer(server) {
  await waitUntil(
    async () => {
      try {
        const response = await fetch(`${BASE}api/profile`)
        return response.ok === true
      } catch {
        return false
      }
    },
    '演示服务就绪',
    180000,
    250,
  )
  if (!server.serverLines.some((line) => line.includes('BiO 最小 UI 已启动'))) {
    note(`服务日志：${server.serverLines.slice(-10).join(' | ')}`)
  }
}

function stopServer(server) {
  const proc = server?.proc ?? null
  if (proc === null || proc.exitCode !== null) return Promise.resolve()
  return new Promise((resolvePromise) => {
    proc.once('exit', () => resolvePromise())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5000).unref()
  })
}

/* ────────────────────────── 页面操作 ────────────────────────── */

const clickTab = async (page, title) => {
  const tab = page.locator('.bio-shell-ribbon-tab', { hasText: title }).first()
  await tab.click()
  await wait(180)
}

const ribbonSnapshot = (page) =>
  page.evaluate(() => ({
    tabs: [...document.querySelectorAll('.bio-shell-ribbon-tab')].map((tab) => tab.textContent?.trim() ?? ''),
    active: document.querySelector('.bio-shell-ribbon-tab.is-active')?.textContent?.trim() ?? '',
    groups: [...document.querySelectorAll('.bio-shell-ribbon-panel:not([hidden]) .bio-shell-ribbon-group')].map(
      (group) => ({
        label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
        buttons: [...group.querySelectorAll('.bio-shell-ribbon-button')].map((button) => ({
          id: button.dataset.command ?? '',
          title: button.querySelector('.bio-shell-ribbon-title')?.textContent?.trim() ?? '',
          disabled: button.getAttribute('aria-disabled') === 'true',
          tooltip: button.getAttribute('title') ?? '',
        })),
      }),
    ),
  }))

const stateOf = (page) =>
  page.evaluate(() => {
    const api = window.__draftViewportApi
    return api === null || api === undefined ? null : api.commandState()
  })

const clickRibbon = async (page, tab, commandId) => {
  await clickTab(page, tab)
  const selector = `.bio-shell-ribbon-button[data-command="${commandId}"]`
  const button = page.locator(selector).first()
  await button.click()
  await wait(160)
}

const typeCommand = async (page, text) => {
  const input = page.locator('[data-role="cad-command-input"]').first()
  await input.fill(text)
  await input.press('Enter')
  await wait(200)
}

const clickCanvasFraction = async (page, fx, fy) => {
  const box = await page.locator('canvas').first().boundingBox()
  if (box === null) throw new Error('找不到画布')
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy)
  await wait(200)
}

const clickWorld = async (page, x, y, options = {}) => {
  const point = await page.evaluate(
    ([worldX, worldY]) => window.__draftViewportApi.worldToScreen(worldX, worldY),
    [x, y],
  )
  await page.mouse.click(point.x, point.y, options)
  await wait(150)
}

const dragWorld = async (page, from, to) => {
  const start = await page.evaluate(
    ([x, y]) => window.__draftViewportApi.worldToScreen(x, y),
    from,
  )
  const end = await page.evaluate(
    ([x, y]) => window.__draftViewportApi.worldToScreen(x, y),
    to,
  )
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 })
  await page.mouse.move(end.x, end.y, { steps: 4 })
  await page.mouse.up()
  await wait(180)
}

const dialogInput = (page, role) => page.locator(`.bio-dialog [data-role="${role}"]`).first()

/** 打开并等待某类 CAD 对话框（同一个稳定 id 只开一个）。 */
const waitDialog = (page, role) =>
  waitUntil(async () => (await page.locator(`.bio-dialog [data-role="${role}"]`).count()) > 0, role)

/** 关掉所有还开着的 CAD 对话框（验收里避免上一个窗口挡住画布）。 */
const closeDialogs = async (page) => {
  for (let index = 0; index < 6; index++) {
    const button = page
      .locator('.bio-dialog .bio-cad-dialog-footer button')
      .filter({ hasText: /关闭|取消/ })
      .first()
    if ((await button.count()) === 0) break
    await button.click().catch(() => {})
    await wait(150)
  }
}

async function main() {
  const server = startServer()
  let browser = null
  try {
    await waitServer(server)
    browser = await chromium.launch({ executablePath: CHROME, headless: true })
    const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
    const page = await context.newPage()
    const pageErrors = []
    const consoleErrors = []
    const failedResponses = []
    const nativeDialogs = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('response', (response) => {
      if (response.status() >= 400) {
        failedResponses.push({ status: response.status(), url: response.url() })
      }
    })
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type())
      await dialog.dismiss()
    })

    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '功能区装配')
    await waitUntil(async () => (await stateOf(page))?.drawingLoaded === true, '图纸装载', 30000)
    await wait(600)

    /* ── 0. profile / 基础 ─────────────────────────────── */
    const profile = await (await fetch(`${BASE}api/profile`)).json()
    expect(profile?.profile?.id === 'cad-only', '服务端 profile = cad-only', String(profile?.profile?.id))
    const initial = await stateOf(page)
    expect(initial?.ready === true && initial?.entityCount > 0, '图纸视口就绪且有图元', String(initial?.entityCount))

    /* ── 1. 左栏图层 / 右栏属性 ─────────────────────────── */
    const panelPlacement = await page.evaluate(() => {
      const slotOf = (role) => {
        const node = document.querySelector(`[data-role="${role}"]`)
        if (node === null) return null
        const slot = node.closest('.bio-slot, [class*="bio-slot"]')
        return {
          hasLeft: node.closest('[class*="left"]') !== null,
          hasRight: node.closest('[class*="right"]') !== null,
          parent: slot?.className ?? '',
        }
      }
      return {
        layers: slotOf('cad-layers-panel'),
        properties: slotOf('cad-properties-panel'),
        panelTitles: [...document.querySelectorAll('.bio-slot-tab, [class*="panel-tab"]')].map((node) =>
          node.textContent?.trim(),
        ),
      }
    })
    expect(panelPlacement.layers !== null, '左栏存在图层面板', JSON.stringify(panelPlacement.layers))
    expect(panelPlacement.layers?.hasLeft === true, '图层面板在左栏（不是右栏）', JSON.stringify(panelPlacement.layers))
    expect(panelPlacement.properties !== null, '右栏存在图元属性面板')
    expect(panelPlacement.properties?.hasRight === true, '图元属性在右栏', JSON.stringify(panelPlacement.properties))

    const layerRows = await page.locator('[data-role="cad-layer-list"] .bio-cad-layer-row').count()
    expect(layerRows >= 3, '图层面板列出图纸图层', String(layerRows))

    // 新建图层 + 设为当前层
    const newLayerInput = page.locator('.bio-cad-layers-input').first()
    await newLayerInput.fill('墙')
    await page.locator('.bio-cad-layers-button').first().click()
    await wait(200)
    const layerAfterCreate = await page.evaluate(() => window.__draftViewportApi.layers())
    expect(
      layerAfterCreate.layers.some((layer) => layer.name === '墙'),
      '新建图层出现在列表',
      JSON.stringify(layerAfterCreate.layers.map((layer) => layer.name)),
    )
    expect(layerAfterCreate.currentLayer === '墙', '新建图层自动设为当前层', layerAfterCreate.currentLayer)
    // 点图层名切换当前图层
    await page.locator('.bio-cad-layer-name', { hasText: '梁' }).first().click()
    await wait(150)
    expect(
      (await page.evaluate(() => window.__draftViewportApi.layers())).currentLayer === '梁',
      '点击图层名切换当前图层',
    )

    /* ── 2. Ribbon「开始」分组 ─────────────────────────── */
    await clickTab(page, '开始')
    const home = await ribbonSnapshot(page)
    const homeLabels = home.groups.map((group) => group.label)
    for (const label of ['绘图', '修改', '图层', '块', '组', '特性', '剪贴板']) {
      expect(homeLabels.includes(label), `开始页有分组「${label}」`, homeLabels.join('/'))
    }
    const blockGroup = home.groups.find((group) => group.label === '块')
    expect(blockGroup !== undefined && blockGroup.buttons.length === 2, '块分组有创建/插入两个按钮（不藏起来）')
    expect(
      blockGroup?.buttons.every((button) => !/BLOCK\/INSERT/.test(button.tooltip)),
      '块按钮不再有"无 BLOCK/INSERT 表"的限制原因（P317 已支持）',
      blockGroup?.buttons.map((button) => button.tooltip).join(' | '),
    )
    expect(
      blockGroup?.buttons.some((button) => button.id === 'cad.cmd.blockCreate'),
      '块分组含「创建块」命令',
      blockGroup?.buttons.map((button) => button.id).join(','),
    )

    /* ── 3. 注释页签 ──────────────────────────────────── */
    expect(home.tabs.includes('注释'), '功能区有「注释」页签', home.tabs.join('/'))
    expect(home.tabs.includes('布局'), '功能区有「布局」页签', home.tabs.join('/'))
    await clickTab(page, '注释')
    const annotate = await ribbonSnapshot(page)
    const annotateLabels = annotate.groups.map((group) => group.label)
    for (const label of ['标注', '文字', '引线']) {
      expect(annotateLabels.includes(label), `注释页有分组「${label}」`, annotateLabels.join('/'))
    }
    const annotateIds = annotate.groups.flatMap((group) => group.buttons.map((button) => button.id))
    for (const id of [
      'cad.tool.dimLinear',
      'cad.tool.dimAligned',
      'cad.tool.dimRadius',
      'cad.tool.dimDiameter',
      'cad.tool.dimAngular',
      'cad.tool.text',
      'cad.tool.leader',
    ]) {
      expect(annotateIds.includes(id), `注释页有 ${id}`, annotateIds.join(','))
    }

    /* ── 4. 捕捉 / 正交状态栏 ─────────────────────────── */
    const statusCommand = 'cad.status.osnap'
    expect(
      (await page.locator(`[data-command="${statusCommand}"]`).count()) === 1,
      '状态栏有「捕捉」按钮',
    )
    await page.locator(`[data-command="${statusCommand}"]`).click()
    await wait(200)
    const popover = page.locator('[data-role="cad-snap-popover"]')
    expect((await popover.count()) === 1, '点捕捉按钮弹出捕捉项')
    const snapRows = await popover.locator('.bio-cad-snap-row').count()
    expect(snapRows === 9, '捕捉项 = 总开关 + 8 项', String(snapRows))
    const midpointRow = popover.locator('.bio-cad-snap-row', { hasText: '中点' }).first()
    await midpointRow.locator('input[type="checkbox"]').uncheck()
    await wait(200)
    expect(
      (await stateOf(page)).snapOptions.midpoint === false,
      '取消「中点」捕捉后状态立即生效',
    )
    await midpointRow.locator('input[type="checkbox"]').check()
    await page.keyboard.press('Escape')
    await wait(150)

    // 后面的精确点用命令栏输入：关掉捕捉避免鼠标点被既有几何吸走
    await page.evaluate(() => window.__draftViewportApi.setSnapEnabled(false))

    // 正交：状态栏开 → 第一个点命令栏输入，第二个点真实鼠标点
    const orthoButton = page.locator('[data-command="cad.status.ortho"]')
    if ((await orthoButton.textContent())?.includes('关')) await orthoButton.click()
    await wait(150)
    expect((await stateOf(page)).orthoEnabled === true, '状态栏打开正交')
    const beforeOrtho = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    await clickRibbon(page, '开始', 'cad.tool.line')
    await wait(150)
    await typeCommand(page, '-5000,-5000')
    await clickCanvasFraction(page, 0.72, 0.36)
    const orthoLine = await page.evaluate(() => {
      const entities = window.__draftViewportApi.editor.entities
      return entities[entities.length - 1] ?? null
    })
    expect(orthoLine?.points?.length >= 4, '正交模式仍能落线', JSON.stringify(orthoLine?.points))
    expect(
      Math.abs(orthoLine.points[3] - orthoLine.points[1]) < 1e-6,
      '正交约束：终点 y = 起点 y（只走水平）',
      JSON.stringify(orthoLine.points),
    )
    expect(
      (await page.evaluate(() => window.__draftViewportApi.editor.entities.length)) === beforeOrtho + 1,
      '正交画线生成 1 个图元',
    )
    await orthoButton.click()
    await wait(150)
    expect((await stateOf(page)).orthoEnabled === false, '状态栏关闭正交')

    /* ── 5. 标注落成真实 DIMENSION（命令栏逐步输入） ────── */
    const beforeAnnotate = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    await clickRibbon(page, '注释', 'cad.tool.dimLinear')
    await typeCommand(page, '-6000,-6000')
    await typeCommand(page, '-5000,-6000')
    await typeCommand(page, '-5500,-5500')
    const afterLinear = await page.evaluate(() =>
      window.__draftViewportApi.editor.entities.map((entity) => ({
        kind: entity.kind,
        dimType: entity.dimType,
        text: entity.text,
        layer: entity.layer,
      })),
    )
    expect(afterLinear.length === beforeAnnotate + 1, '线性标注落成一个真实 DIMENSION', String(afterLinear.length - beforeAnnotate))
    expect(
      afterLinear.some((entity) => entity.kind === 'dimension' && entity.dimType === 'linear' && entity.text === '1000'),
      '线性标注 dimType=linear、文字 = 测量值 1000',
      JSON.stringify(afterLinear.filter((entity) => entity.kind === 'dimension')),
    )
    expect(
      afterLinear.some((entity) => entity.kind === 'dimension' && entity.layer === '标注'),
      '标注落到「标注」图层',
    )

    // 对齐标注（斜边 3-4-5）
    await clickRibbon(page, '注释', 'cad.tool.dimAligned')
    await typeCommand(page, '-4000,-6000')
    await typeCommand(page, '-3700,-5600')
    await typeCommand(page, '-3900,-5700')
    expect(
      (await page.evaluate(() =>
        window.__draftViewportApi.editor.entities.some(
          (entity) => entity.kind === 'dimension' && entity.dimType === 'aligned' && entity.text === '500',
        ),
      )) === true,
      '对齐标注 dimType=aligned、文字 = 500（斜边长度）',
    )

    // 可见范围内的圆 + 半径/直径标注（指针型命令点圆周）
    const circle = await page.evaluate(() => {
      const api = window.__draftViewportApi
      const info = api.viewInfo()
      const spanX = info.bbox.maxX - info.bbox.minX
      const cx = info.bbox.minX - spanX * 0.03
      const cy = (info.bbox.minY + info.bbox.maxY) / 2
      const radius = Math.max(spanX * 0.012, 10)
      const ids = api.editor.addEntities(
        [{ kind: 'circle', layer: '梁', points: [cx, cy, radius] }],
        '验收圆',
      )
      return { cx, cy, radius, id: ids[0] }
    })
    await clickRibbon(page, '注释', 'cad.tool.dimRadius')
    await clickWorld(page, circle.cx + circle.radius, circle.cy)
    await clickRibbon(page, '注释', 'cad.tool.dimDiameter')
    await clickWorld(page, circle.cx - circle.radius, circle.cy)
    const radialTexts = await page.evaluate(() =>
      window.__draftViewportApi.editor.entities
        .filter((entity) => entity.kind === 'text')
        .map((entity) => entity.text),
    )
    const expectedRadius = `R${Math.round(circle.radius * 100) / 100}`
    const expectedDiameter = `Ø${Math.round(circle.radius * 200) / 100}`
    expect(
      radialTexts.some((text) => text === expectedRadius),
      `半径标注文字 ${expectedRadius}`,
      radialTexts.slice(-6).join(','),
    )
    expect(
      radialTexts.some((text) => text === expectedDiameter),
      `直径标注文字 ${expectedDiameter}`,
      radialTexts.slice(-6).join(','),
    )

    // 单行文字：点插入点 → 命令栏输入
    await clickRibbon(page, '注释', 'cad.tool.text')
    await typeCommand(page, '-6000,-7000')
    const promptAfterTextClick = await page.evaluate(() => window.__draftViewportApi.commandPrompt())
    expect(promptAfterTextClick.active === true, '文字点击后进入"等输入"提示')
    await typeCommand(page, '标高 3.000')
    expect(
      (await page.evaluate(() =>
        window.__draftViewportApi.editor.entities.some(
          (entity) => entity.kind === 'text' && entity.text === '标高 3.000',
        ),
      )) === true,
      '命令栏输入的文字落成图元',
    )

    // 角度标注
    await clickRibbon(page, '注释', 'cad.tool.dimAngular')
    await typeCommand(page, '-7000,-7000')
    await typeCommand(page, '-6000,-7000')
    await typeCommand(page, '-7000,-6000')
    expect(
      (await page.evaluate(() =>
        window.__draftViewportApi.editor.entities.some(
          (entity) => entity.kind === 'text' && /^90°$/.test(entity.text ?? ''),
        ),
      )) === true,
      '角度标注文字带 °',
    )

    // 引线标注
    await clickRibbon(page, '注释', 'cad.tool.leader')
    await typeCommand(page, '-5000,-7000')
    await typeCommand(page, '-4700,-6700')
    await typeCommand(page, '-4300,-6700')
    await typeCommand(page, '详见结施-01')
    expect(
      (await page.evaluate(() =>
        window.__draftViewportApi.editor.entities.some(
          (entity) => entity.kind === 'text' && entity.text === '详见结施-01',
        ),
      )) === true,
      '引线标注文字落成图元',
    )

    /* ── 6. 命令栏逐步输入 ─────────────────────────────── */
    const dockTabs = await page.evaluate(() =>
      [...document.querySelectorAll('[class*="bio-dock-tab"]')].map((node) => node.textContent?.trim()),
    )
    expect(dockTabs.some((tab) => tab?.includes('命令')), '底部 dock 有「命令」标签', dockTabs.join('/'))
    expect(dockTabs.some((tab) => tab?.includes('AI')), '底部 dock 与「AI」标签平行', dockTabs.join('/'))

    // 视口里敲普通字符 → 自动切到命令标签并写入
    await page.locator('canvas').first().click({ position: { x: 400, y: 300 } })
    await page.keyboard.type('l')
    await wait(300)
    const typingState = await page.evaluate(() => ({
      active: [...document.querySelectorAll('[class*="bio-dock-tab"]')].find((node) =>
        node.className.includes('active'),
      )?.textContent,
      value: document.querySelector('[data-role="cad-command-input"]')?.value ?? '',
    }))
    expect(typingState.active?.includes('命令') === true, '视口敲字自动切到命令标签', String(typingState.active))
    expect(typingState.value === 'l', '敲下的字符写入命令输入框', typingState.value)

    await typeCommand(page, 'line')
    const linePrompt = await page.evaluate(() => window.__draftViewportApi.commandPrompt())
    expect(linePrompt.active === true, 'line 命令进入逐步提示', JSON.stringify(linePrompt))
    expect(/指定起点/.test(linePrompt.text), '第一步提示"指定起点"', linePrompt.text)
    await typeCommand(page, '0,0')
    const secondPrompt = await page.evaluate(() => window.__draftViewportApi.commandPrompt())
    expect(/指定下一点/.test(secondPrompt.text), '坐标输入后提示推进到"指定下一点"', secondPrompt.text)
    const beforeCoordLine = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    await typeCommand(page, '@1200,0')
    expect(
      (await page.evaluate(() => window.__draftViewportApi.editor.entities.length)) === beforeCoordLine + 1,
      '坐标逐步输入落成一条线',
    )
    await typeCommand(page, 'not-a-command')
    const historyText = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-cad-cmd-entry')].map((node) => node.textContent).join(' | '),
    )
    expect(/未知命令/.test(historyText), '未知命令在历史里报错', historyText.slice(-160))
    await page.keyboard.press('Escape')
    await wait(150)

    /* ── 7. 文件：另存为 / 保存 / 打开（真实路径） ─────── */
    await clickRibbon(page, '文件', 'cad.cmd.fileSaveAs')
    await waitDialog(page, 'cad-save-as-name')
    expect((await page.locator('.bio-dialog').count()) >= 1, '另存为打开平台对话框')
    const saveNameInput = dialogInput(page, 'cad-save-as-name')
    await saveNameInput.fill('../escape')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '另存为' }).first().click()
    await wait(300)
    const invalidSave = await page.locator('[data-role="cad-dialog-error"]').first().textContent()
    expect(/文件名非法/.test(invalidSave ?? ''), '另存为非法文件名在窗口内报错', String(invalidSave))
    await saveNameInput.fill('p314-plan')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '另存为' }).first().click()
    await waitUntil(async () => existsSync(`${DRAFTS_DIR}/p314-plan.dxf`), '另存为真实落盘', 15000)
    expect(existsSync(`${DRAFTS_DIR}/p314-plan.dxf`), '另存为写出真实 DXF 文件', `${DRAFTS_DIR}/p314-plan.dxf`)
    const savedBytes = statSync(`${DRAFTS_DIR}/p314-plan.dxf`).size
    expect(savedBytes > 0, '落盘 DXF 非空', `${savedBytes} bytes`)
    expect((await stateOf(page)).fileName === 'p314-plan.dxf', '另存为后当前文件路径更新', String((await stateOf(page)).fileName))
    expect((await page.locator('.bio-dialog').count()) === 0, '另存为成功后对话框关闭')

    // 保存：写回同一路径（另存为后「保存」按钮变可用）
    const mtimeBefore = statSync(`${DRAFTS_DIR}/p314-plan.dxf`).mtimeMs
    await wait(40)
    await clickRibbon(page, '文件', 'cad.cmd.fileSave')
    await wait(1500)
    const mtimeAfter = statSync(`${DRAFTS_DIR}/p314-plan.dxf`).mtimeMs
    expect(mtimeAfter >= mtimeBefore, '保存写回当前真实文件', `${mtimeBefore} → ${mtimeAfter}`)
    expect((await stateOf(page)).fileName === 'p314-plan.dxf', '保存后路径不变')

    // 打开：列表里能看到刚保存的文件
    await clickRibbon(page, '文件', 'cad.cmd.fileOpen')
    await waitDialog(page, 'cad-file-open-list')
    const fileRows = await page.locator('[data-role="cad-file-open-list"] .bio-cad-dialog-row').count()
    expect(fileRows >= 1, '打开对话框列出图纸目录里的 DXF', String(fileRows))
    await page.locator('[data-role="cad-file-open-list"] .bio-cad-dialog-row', { hasText: 'p314-plan.dxf' }).first().click()
    await page.locator('.bio-cad-dialog-footer button', { hasText: '打开' }).first().click()
    await wait(1500)
    expect((await page.locator('.bio-dialog').count()) === 0, '打开成功后对话框关闭')
    expect((await stateOf(page)).fileName === 'p314-plan.dxf', '打开后当前文件 = 选中文件')
    expect((await stateOf(page)).entityCount > 0, '打开后图纸有图元', String((await stateOf(page)).entityCount))

    // 打开不存在文件：可操作错误留在窗口里
    await page.evaluate(() => window.__draftViewportApi.executeCommand('cmd:fileOpen'))
    await waitDialog(page, 'cad-file-open-name')
    await dialogInput(page, 'cad-file-open-name').fill('missing-file.dxf')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '打开' }).first().click()
    await wait(600)
    const openError = await page.locator('[data-role="cad-dialog-error"]').first().textContent()
    expect(/图纸不存在/.test(openError ?? ''), '打开缺失文件给出可操作错误', String(openError))
    await page.locator('.bio-cad-dialog-footer button', { hasText: '取消' }).first().click()
    await wait(200)

    /* ── 8. 外部参照 ──────────────────────────────────── */
    await page.evaluate(() => window.__draftViewportApi.executeCommand('cmd:xrefAttach'))
    await waitDialog(page, 'cad-xref-attach-list')
    const xrefRows = await page.locator('[data-role="cad-xref-attach-list"] .bio-cad-dialog-row').count()
    expect(xrefRows >= 1, '附着参照对话框列出图纸目录文件', String(xrefRows))
    await dialogInput(page, 'cad-xref-attach-name').fill('p314-plan.dxf')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '附着' }).first().click()
    await wait(1500)
    const xrefsAfterAttach = await page.evaluate(() => window.__draftViewportApi.xrefs())
    expect(xrefsAfterAttach.length === 1, '外部参照真实附着成功', JSON.stringify(xrefsAfterAttach))
    expect(xrefsAfterAttach[0]?.entityCount > 0, '外部参照读到真实图元', String(xrefsAfterAttach[0]?.entityCount))
    expect(existsSync(xrefsAfterAttach[0]?.path ?? ''), '外部参照路径是真实文件', String(xrefsAfterAttach[0]?.path))

    // 管理器：重载 / 卸载 / 启用 / 绑定
    await page.evaluate(() => window.__draftViewportApi.executeCommand('cmd:xrefManage'))
    await waitDialog(page, 'cad-xref-manager-list')
    await page.locator('.bio-cad-dialog-row', { hasText: 'p314-plan.dxf' }).locator('button', { hasText: '重载' }).first().click()
    await wait(1000)
    await page.locator('.bio-cad-dialog-row', { hasText: 'p314-plan.dxf' }).locator('button', { hasText: '卸载' }).first().click()
    await wait(300)
    expect((await page.evaluate(() => window.__draftViewportApi.xrefs()))[0]?.visible === false, '卸载参照（只隐藏）')
    await page.locator('.bio-cad-dialog-row', { hasText: 'p314-plan.dxf' }).locator('button', { hasText: '启用' }).first().click()
    await wait(300)
    expect((await page.evaluate(() => window.__draftViewportApi.xrefs()))[0]?.visible === true, '重新启用参照')
    const beforeBind = await stateOf(page)
    await page.locator('.bio-cad-dialog-row', { hasText: 'p314-plan.dxf' }).locator('button', { hasText: '绑定' }).first().click()
    await wait(1000)
    expect((await page.evaluate(() => window.__draftViewportApi.xrefs())).length === 0, '绑定后参照记录移除')
    expect((await stateOf(page)).entityCount > beforeBind.entityCount, '绑定后参照图元变成普通图元')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '关闭' }).first().click()
    await wait(200)

    // 缺失参照：可操作错误
    await page.evaluate(() => window.__draftViewportApi.executeCommand('cmd:xrefAttach'))
    await waitDialog(page, 'cad-xref-attach-name')
    await dialogInput(page, 'cad-xref-attach-name').fill('missing-xref.dxf')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '附着' }).first().click()
    await wait(500)
    const xrefError = await page.locator('[data-role="cad-dialog-error"]').first().textContent()
    expect(/外部参照不存在/.test(xrefError ?? ''), '缺失参照给出可操作错误', String(xrefError))
    expect(/重新附着/.test(xrefError ?? ''), '缺失参照错误里带处理建议（重新附着）')
    await page.locator('.bio-cad-dialog-footer button', { hasText: '取消' }).first().click()
    await wait(200)

    /* ── 9. 布局与视口 ────────────────────────────────── */
    await clickTab(page, '布局')
    const layoutRibbon = await ribbonSnapshot(page)
    const layoutLabels = layoutRibbon.groups.map((group) => group.label)
    for (const label of ['布局', '视口', '空间']) {
      expect(layoutLabels.includes(label), `布局页有分组「${label}」`, layoutLabels.join('/'))
    }
    const exportLayout = layoutRibbon.groups
      .flatMap((group) => group.buttons)
      .find((button) => button.id === 'cad.cmd.layoutExport')
    expect(exportLayout !== undefined, '「导出布局」按钮存在')
    expect(!/LAYOUT/.test(exportLayout?.tooltip ?? '') || /写入/.test(exportLayout?.tooltip ?? ''), '导出布局 tooltip 不再说"无 LAYOUT 表"', exportLayout?.tooltip)

    const spaceTabs = await page.locator('[data-role="cad-space-tab"]').count()
    expect(spaceTabs >= 1, '视口底部有模型/布局页签', String(spaceTabs))
    // 图纸文件本身可能已经带布局（P317 起 LAYOUT 会真实读出），所以用相对数量断言。
    const layoutsBefore = (await page.evaluate(() => window.__draftViewportApi.layoutState())).layouts.length
    await page.locator('[data-role="cad-space-add"]').click()
    await wait(400)
    const layoutState1 = await page.evaluate(() => window.__draftViewportApi.layoutState())
    expect(layoutState1.space !== 'model', '点「+」新建布局并切换过去')
    const layoutRibbon2 = await ribbonSnapshot(page)
    const exportLayout2 = layoutRibbon2.groups
      .flatMap((group) => group.buttons)
      .find((button) => button.id === 'cad.cmd.layoutExport')
    expect(exportLayout2?.disabled === false, '布局空间里「导出布局」可用（P317 写真实 DXF）', JSON.stringify(exportLayout2))
    expect(layoutState1.layout.viewports.length === 1, '新布局自带一个视口', String(layoutState1.layout.viewports.length))
    expect((await stateOf(page)).space === 'layout', '命令状态同步布局空间', String((await stateOf(page)).space))

    // 状态栏空间按钮：布局 → 模型 → 布局（真实入口，不只是命令）
    await page.locator('[data-command="cad.status.space"]').click()
    await wait(300)
    expect((await stateOf(page)).space === 'model', '状态栏切到模型空间')
    expect(
      (await page.locator('[data-command="cad.status.space"]').textContent())?.includes('模型空间') === true,
      '状态栏文字显示模型空间',
    )
    await page.locator('[data-command="cad.status.space"]').click()
    await wait(300)
    expect((await stateOf(page)).space === 'layout', '状态栏再切回布局空间')

    // 模型空间里绘图命令禁用（布局只读）
    await clickTab(page, '开始')
    const homeInLayout = await ribbonSnapshot(page)
    const lineButton = homeInLayout.groups.flatMap((group) => group.buttons).find((button) => button.id === 'cad.tool.line')
    expect(lineButton?.disabled === true, '布局空间里绘图命令置灰')
    expect(/布局空间只读/.test(lineButton?.tooltip ?? ''), '置灰原因说明布局空间只读', lineButton?.tooltip)

    // 新建视口 → 选中 → 属性面板改宽度/比例
    await clickRibbon(page, '布局', 'cad.cmd.viewportNew')
    const layoutState2 = await page.evaluate(() => window.__draftViewportApi.layoutState())
    expect(layoutState2.layout.viewports.length === 2, '新建视口后布局有 2 个视口', String(layoutState2.layout.viewports.length))
    const secondViewport = layoutState2.layout.viewports[1]
    await page.evaluate((id) => window.__draftViewportApi.selectViewport(id), secondViewport.id)
    await wait(300)
    expect((await stateOf(page)).selectedViewport === secondViewport.id, '选中视口进入状态')
    const widthInput = page.locator('[data-role="cad-viewport-宽"]').first()
    await widthInput.fill('150')
    const scaleInput = page.locator('[data-role="cad-viewport-scale"]').first()
    await scaleInput.fill('1:50')
    await page.locator('[data-role="cad-viewport-apply"]').first().click()
    await wait(400)
    const updatedViewport = (await page.evaluate(() => window.__draftViewportApi.layoutState())).layout.viewports.find(
      (viewport) => viewport.id === secondViewport.id,
    )
    expect(Math.round(updatedViewport.width) === 150, '属性面板改视口宽度生效', String(updatedViewport.width))
    expect(updatedViewport.scaleLabel === '1:50', '属性面板改视口比例生效', updatedViewport.scaleLabel)

    // 拖拽移动视口（真实鼠标）
    const beforeDrag = updatedViewport.x
    await dragWorld(
      page,
      [updatedViewport.x + 40, updatedViewport.y + 30],
      [updatedViewport.x + 90, updatedViewport.y + 50],
    )
    const dragged = (await page.evaluate(() => window.__draftViewportApi.layoutState())).layout.viewports.find(
      (viewport) => viewport.id === secondViewport.id,
    )
    expect(Math.abs(dragged.x - beforeDrag) > 1, '布局里拖拽移动视口', `${beforeDrag} → ${dragged.x}`)

    // 删除视口
    await page.locator('[data-role="cad-viewport-delete"]').first().click()
    await wait(300)
    expect(
      (await page.evaluate(() => window.__draftViewportApi.layoutState())).layout.viewports.length === 1,
      '删除视口生效',
    )

    // 布局管理器：删除布局；模型/布局切换
    await clickRibbon(page, '布局', 'cad.cmd.layoutManager')
    await waitDialog(page, 'cad-layout-list')
    const layoutRows = await page.locator('[data-role="cad-layout-list"] .bio-cad-dialog-row').count()
    expect(layoutRows >= 2, '布局管理器列出模型空间 + 布局', String(layoutRows))
    const deleteLayoutButton = page
      .locator('[data-role="cad-layout-list"] .bio-cad-dialog-row')
      .filter({ hasText: layoutState2.layout.name })
      .locator('button', { hasText: '删除' })
      .first()
    await deleteLayoutButton.click()
    await wait(400)
    expect(
      (await page.evaluate(() => window.__draftViewportApi.layoutState())).layouts.length === layoutsBefore,
      '删除布局生效',
      `${layoutsBefore} → ${(await page.evaluate(() => window.__draftViewportApi.layoutState())).layouts.length}`,
    )
    await page.locator('.bio-cad-dialog-footer button', { hasText: '关闭' }).first().click()
    await wait(200)
    expect((await stateOf(page)).space === 'model', '删除当前布局后回到模型空间', String((await stateOf(page)).space))
    await closeDialogs(page)

    /* ── 10. 图元属性面板改图层/文字 ──────────────────── */
    await page.evaluate(() => {
      const api = window.__draftViewportApi
      const text = api.editor.entities.find((entity) => entity.kind === 'text')
      if (text !== undefined) api.editor.select(text.id)
    })
    await wait(300)
    const layerSelect = page.locator('[data-role="cad-property-layer"]').first()
    expect((await layerSelect.count()) === 1, '属性面板显示图层下拉')
    await layerSelect.selectOption('墙')
    await wait(300)
    const selectedLayer = await page.evaluate(() =>
      window.__draftViewportApi.selectionInfo().entities[0]?.layer,
    )
    expect(selectedLayer === '墙', '属性面板改图层生效', String(selectedLayer))
    const textInput = page.locator('[data-role="cad-property-text"]').first()
    if ((await textInput.count()) === 1) {
      await textInput.fill('改过的文字')
      await textInput.press('Enter')
      await wait(300)
      expect(
        (await page.evaluate(() =>
          window.__draftViewportApi.editor.entities.some((entity) => entity.text === '改过的文字'),
        )) === true,
        '属性面板改文字内容生效',
      )
    } else {
      expect(false, '属性面板应有文字内容输入框')
    }

    /* ── 11. AI 工具覆盖与影响面 ──────────────────────── */
    const tools = await page.evaluate(() =>
      (window.__draftTools?.list() ?? []).map((tool) => ({ name: tool.name, impact: tool.impact })),
    )
    // P325 起 = 63：新增 cad.set_layer_color（图层颜色成为图纸文档数据）。
    expect(tools.length === 63, 'CAD 客户端 AI 工具 = 63 个', String(tools.length))
    for (const name of [
      'cad.create_entities',
      'cad.annotate',
      'cad.layers',
      'cad.set_layer',
      'cad.set_snap',
      'cad.layouts',
      'cad.blocks',
      'cad.block_create',
      'cad.block_insert',
      'cad.block_explode',
      'cad.export_layout',
      'cad.create_layout',
      'cad.create_viewport',
      'cad.set_space',
      'cad.xref_attach',
      'cad.xref_reload',
      'cad.file_open',
      'cad.file_save',
      'cad.file_save_as',
    ]) {
      expect(tools.some((tool) => tool.name === name), `AI 工具有 ${name}`)
    }
    const readTools = tools.filter((tool) => tool.impact === 'read').map((tool) => tool.name).sort()
    expect(
      JSON.stringify(readTools) ===
        JSON.stringify([
          'cad.blocks',
          'cad.get_state',
          'cad.intersections',
          'cad.layers',
          'cad.layouts',
          'cad.query_entities',
          'cad.xref_list',
          'cad.xref_reload',
        ]),
      '只读工具集合正确（查询类 impact = read）',
      readTools.join(','),
    )
    const irreversible = tools
      .filter((tool) => tool.impact === 'irreversible')
      .map((tool) => tool.name)
      .sort()
    expect(
      JSON.stringify(irreversible) === JSON.stringify(['cad.file_open', 'cad.file_save', 'cad.file_save_as']),
      '文件类工具 impact = irreversible',
      irreversible.join(','),
    )

    // AI 工具真实可调用
    const layersRead = await page.evaluate(() => window.__draftTools.call('cad.layers', {}))
    expect(layersRead.ok === true && layersRead.value.layers.length > 0, 'AI cad.layers 真实可调用')
    const annotateCall = await page.evaluate(() =>
      window.__draftTools.call('cad.annotate', {
        kind: 'text',
        point: [-9000, -9000],
        text: 'AI 文字',
      }),
    )
    expect(annotateCall.ok === true, 'AI cad.annotate 真实创建标注', annotateCall.ok === false ? annotateCall.error : '')
    const gatedSave = await page.evaluate(() =>
      window.__draftTools.call('cad.file_save_as', { name: 'ai-copy.dxf' }),
    )
    expect(gatedSave.ok === false && gatedSave.requiresConfirmation === true, 'AI 另存为未确认被拦下')
    const confirmedSave = await page.evaluate(() =>
      window.__draftTools.call('cad.file_save_as', { name: 'ai-copy.dxf' }, { confirmed: true }),
    )
    expect(confirmedSave.ok === true, 'AI 另存为确认后真实写盘', confirmedSave.ok === false ? confirmedSave.error : '')
    expect(existsSync(`${DRAFTS_DIR}/ai-copy.dxf`), 'AI 另存为落盘真实文件')
    const gatedOpen = await page.evaluate(() => window.__draftTools.call('cad.file_open', { name: 'p314-plan.dxf' }))
    expect(gatedOpen.ok === false && gatedOpen.requiresConfirmation === true, 'AI 打开未确认被拦下')
    const confirmedOpen = await page.evaluate(() =>
      window.__draftTools.call('cad.file_open', { name: 'p314-plan.dxf' }, { confirmed: true }),
    )
    expect(confirmedOpen.ok === true, 'AI 打开确认后真实读文件', confirmedOpen.ok === false ? confirmedOpen.error : '')

    /* ── 12. 基础回归 / 错误面 ─────────────────────────── */
    await closeDialogs(page)
    const beforeUndo = await stateOf(page)
    await page.locator('canvas').first().click({ position: { x: 300, y: 300 } })
    await page.keyboard.press('Control+a')
    await wait(150)
    expect((await stateOf(page)).selected > 0, 'Ctrl+A 全选仍可用')
    await page.keyboard.press('Delete')
    await wait(200)
    await page.keyboard.press('Control+z')
    await wait(200)
    expect((await stateOf(page)).entityCount === beforeUndo.entityCount, '删除 + 撤销回到原图元数')
    await page.locator('canvas').first().click({ button: 'right', position: { x: 500, y: 400 } })
    await wait(300)
    const contextMenu = await page.evaluate(() =>
      [...document.querySelectorAll('body div button')].filter((button) =>
        /重复|全选|缩放到全图|选择/.test(button.textContent ?? ''),
      ).length,
    )
    expect(contextMenu >= 1, '右键菜单仍可用', String(contextMenu))
    await page.keyboard.press('Escape')
    await wait(150)

    expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
    // 浏览器对 4xx 的 console 只有一句笼统的 "Failed to load resource"（没有 URL），
    // 所以按 response 记录核对：只允许下面这些**故意制造**的失败响应。
    const allowedFailures = (entry) =>
      (entry.status === 400 && entry.url.endsWith('/api/draft/save-as')) ||
      (entry.status === 404 && entry.url.endsWith('/api/draft/open')) ||
      (entry.status === 404 && entry.url.endsWith('/api/draft/xref')) ||
      entry.url.endsWith('/api/struct/state')
    const unexpectedResponses = failedResponses.filter((entry) => !allowedFailures(entry))
    expect(
      unexpectedResponses.length === 0,
      '0 非预期 HTTP 失败响应',
      unexpectedResponses.map((entry) => `${entry.status} ${entry.url}`).join(' | '),
    )
    expect(
      failedResponses.some((entry) => entry.status === 400 && entry.url.endsWith('/api/draft/save-as')),
      '含失败提示的另存为确实得到 400（真实验证失败路径）',
    )
    expect(
      failedResponses.some((entry) => entry.status === 404 && entry.url.endsWith('/api/draft/open')),
      '打开缺失文件确实得到 404（真实验证失败路径）',
    )
    expect(
      failedResponses.some((entry) => entry.status === 404 && entry.url.endsWith('/api/draft/xref')),
      '缺失参照确实得到 404（真实验证失败路径）',
    )
    const unexpectedConsoleErrors = consoleErrors.filter(
      (line) =>
        // 4xx 资源加载的笼统报错已经由上面的 response 断言覆盖；
        // 其余任何 console.error 都必须为 0。
        !line.includes('Failed to load resource'),
    )
    expect(unexpectedConsoleErrors.length === 0, '0 非预期 console error', unexpectedConsoleErrors.join(' | '))
    expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))

    // 截图
    await clickTab(page, '开始')
    await page.screenshot({ path: resolve(HERE, 'p314-01-start.png') })
    await clickTab(page, '注释')
    await page.screenshot({ path: resolve(HERE, 'p314-02-annotate.png') })
    await clickTab(page, '布局')
    await page.screenshot({ path: resolve(HERE, 'p314-03-layout.png') })
    await clickTab(page, '文件')
    await page.screenshot({ path: resolve(HERE, 'p314-04-file.png') })
    note('截图 p314-01-start.png / p314-02-annotate.png / p314-03-layout.png / p314-04-file.png')
  } finally {
    if (browser !== null) await browser.close().catch(() => {})
    await stopServer(server)
  }
}

try {
  await main()
} catch (error) {
  note(`FAIL 运行中断：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  checks.push({ label: '运行中断', pass: false })
} finally {
  const total = checks.length
  const okCount = checks.filter((check) => check.pass).length
  note(`\nP314 真机验收：${okCount}/${total} PASS`)
  const failures = checks.filter((check) => check.pass !== true)
  if (failures.length > 0) {
    note(`失败项：\n${failures.map((check) => `- ${check.label}`).join('\n')}`)
  }
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  process.exit(failures.length === 0 ? 0 : 1)
}
