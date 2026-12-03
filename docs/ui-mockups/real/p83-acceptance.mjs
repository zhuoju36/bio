/**
 * P83 真机验收：节点荷载 / 框架荷载 / 面荷载三个独立施加入口。
 *
 * 用法（仓库根目录，先确认 **5160** 空闲；5161–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p83-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5160、数据 /tmp/p83-data、工作区根 /tmp/p83-workspace），
 * 用 Playwright Chromium 真机走用户动作：
 *
 *  1. 荷载页出现三个大按钮（节点荷载 / 框架荷载 / 面荷载），旧的单一
 *     「施加荷载」入口不再存在；
 *  2. 门式刚架：选中右柱顶节点 → 节点荷载对话框锁定类型、目标按 member id
 *     最小规范化为构件 #3 j 端；保存后文档/底栏荷载表出现 nodal 条目，
 *     Ctrl+Z / Ctrl+Y 各一次；
 *  3. 选中梁 B1 → 框架荷载：局部 z、-10 kN/m；保存 + 撤销/重做；
 *  4. 四边简支板：选中面 → 面荷载：-2 kN/m²；保存 + 撤销/重做；
 *     同一选中面点「框架荷载」→ 下拉里没有面、给可读提示、零保存请求；
 *  5. 锁定模型后三条命令都零请求 + 「模型已锁定」提示；
 *  6. 打开一份带孤立节点的文档 → 选中孤立节点点「节点荷载」→ 如实提示
 *     "孤立节点不进分析 IR、不能施加节点荷载"，目标为空、提交禁用。
 *
 * 截图：p83-01-load-buttons.png … p83-05-undo-redo.png
 * 日志：p83-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P83_PORT ?? 5160)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p83-data'
const WORKSPACE_DIR = '/tmp/p83-workspace'
const LOG_PATH = resolve(HERE, 'p83-verify-log.txt')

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
const wait = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

/* ─────────────────────────── 起演示服务 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先按 PID 停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

rmSync(DATA_DIR, { recursive: true, force: true })
rmSync(WORKSPACE_DIR, { recursive: true, force: true })
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(WORKSPACE_DIR, { recursive: true })

const serverLines = []
const child = spawn(process.execPath, ['server.ts'], {
  cwd: DEMO_DIR,
  env: {
    ...process.env,
    PORT: String(PORT),
    BIO_DATA_DIR: DATA_DIR,
    BIO_WORKSPACE_DIR: WORKSPACE_DIR,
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

async function waitForServer(timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (serverLines.some((line) => line.includes('已启动'))) return
    if (child.exitCode !== null) {
      throw new Error(`演示服务提前退出（exit=${child.exitCode}）：\n${serverLines.join('\n')}`)
    }
    await wait(200)
  }
  throw new Error(`演示服务 ${timeoutMs} ms 内没有启动：\n${serverLines.join('\n')}`)
}

let browser = null
let page = null
let failed = null

try {
  await waitForServer(120_000)
  note(`演示服务已启动：${BASE}`)

  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  })
  page = await context.newPage()

  /* ───────────────────────── 网络 / 控制台 ───────────────────────── */

  const loadPosts = []
  const undoPosts = []
  const redoPosts = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (url.includes('/api/struct/loads')) loadPosts.push({ url, body: request.postData() })
    if (url.includes('/api/struct/undo')) undoPosts.push(url)
    if (url.includes('/api/struct/redo')) redoPosts.push(url)
  })
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(String(error)))

  /* ───────────────────────────── 工具 ───────────────────────────── */

  const raf2 = () =>
    page.evaluate(
      () =>
        new Promise((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
        }),
    )

  async function clickTab(tab) {
    await page.evaluate((tabId) => {
      const button = document.querySelector(`.bio-shell-ribbon-tab[data-tab="${tabId}"]`)
      if (button === null) throw new Error(`找不到功能区选项卡 ${tabId}`)
      button.click()
    }, tab)
    await raf2()
    await wait(180)
  }

  async function clickCommand(commandId) {
    const found = await page.evaluate((id) => {
      const button = document.querySelector(`button[data-command="${id}"]`)
      if (button === null) return false
      button.click()
      return true
    }, commandId)
    if (!found) throw new Error(`找不到命令按钮 ${commandId}`)
    await wait(350)
  }

  async function workbenchState() {
    return page.evaluate(async () => {
      const response = await fetch('/api/struct/state', { headers: { accept: 'application/json' } })
      return response.json()
    })
  }

  async function geometryState(workspaceId) {
    return page.evaluate(async (id) => {
      const response = await fetch(`/api/state?workspace=${encodeURIComponent(id)}`, {
        headers: { accept: 'application/json' },
      })
      return response.json()
    }, workspaceId)
  }

  function nodeIdAt(state, coords, tolerance = 1e-9) {
    const node = (state.nodes ?? []).find((candidate) =>
      candidate.coords.every((value, index) => Math.abs(value - coords[index]) <= tolerance),
    )
    return node?.id
  }

  async function selectTreeRow(kind, id) {
    const found = await page.evaluate(
      ({ rowKind, rowId }) => {
        const row = document.querySelector(
          `[data-item-kind="${rowKind}"][data-item-id="${rowId}"]`,
        )
        if (row === null) return false
        row.click()
        return true
      },
      { rowKind: kind, rowId: id },
    )
    if (!found) throw new Error(`模型树里找不到 ${kind} #${id}`)
    await wait(450)
  }

  async function expandGroup(key) {
    const header = page.locator(`[data-group-header="${key}"]`)
    if ((await header.count()) === 0) return
    const collapsed = await header.evaluate((element) => element.textContent?.includes('▸') === true)
    if (collapsed) {
      await header.click()
      await wait(300)
    }
  }

  async function selectWorkspace(id, name) {
    await page.selectOption('.bio-workspace-select', id)
    const started = Date.now()
    while (Date.now() - started < 60_000) {
      const state = await workbenchState()
      if (state.document?.name === name) break
      await wait(200)
    }
    await wait(1200)
    const state = await workbenchState()
    if (state.document?.name !== name) {
      throw new Error(`切工作区失败：期望 ${name}，实际 ${state.document?.name ?? '?'}`)
    }
  }

  function patternLoads(state, patternName) {
    const pattern = (state.document?.patterns ?? []).find(
      (candidate) => candidate.name === patternName,
    )
    return Array.isArray(pattern?.loads) ? pattern.loads : []
  }

  async function waitForLoadCount(patternName, count, timeout = 20_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await workbenchState()
      const loads = patternLoads(state, patternName)
      if (loads.length === count) return { state, loads }
      await wait(120)
    }
    const state = await workbenchState()
    throw new Error(
      `荷载条数没有变成 ${count}（${patternName} 现有 ${patternLoads(state, patternName).length}）`,
    )
  }

  async function dialogInfo(id) {
    return page.evaluate((dialogId) => {
      const dialog = document.querySelector(`.bio-dialog[data-dialog-id="${dialogId}"]`)
      if (dialog === null) return null
      const rect = dialog.getBoundingClientRect()
      const q = (selector) => dialog.querySelector(selector)
      const target = q('.load-target')
      return {
        visible: rect.width > 0 && rect.height > 0 && dialog.style.display !== 'none',
        title: q('.bio-dialog-title')?.textContent?.trim() ?? '',
        typeLocked: q('.load-type-locked')?.textContent?.trim() ?? '',
        typeLockedHint: q('.load-type-locked-hint')?.textContent?.trim() ?? '',
        typeRadios: dialog.querySelectorAll('.load-type-input').length,
        target: target?.value ?? '',
        targetOptions: target === null ? [] : [...target.options].map((option) => option.value),
        targetDetail: q('.load-target-detail')?.textContent?.trim() ?? '',
        targetHint: q('.load-target-hint')?.textContent?.trim() ?? '',
        end: q('.load-end')?.value ?? '',
        unit: q('.load-value-unit')?.textContent?.trim() ?? '',
        coordinateDisabled: q('.load-coordinate')?.disabled === true,
        direction: q('.load-direction')?.value ?? '',
        error: q('.load-error')?.textContent?.trim() ?? '',
        applyDisabled: q('.load-apply')?.disabled === true,
      }
    }, id)
  }

  async function closeDialog(id) {
    await page.locator(`.bio-dialog[data-dialog-id="${id}"] .load-cancel`).click()
    await page.waitForFunction(
      (dialogId) => {
        const dialog = document.querySelector(`.bio-dialog[data-dialog-id="${dialogId}"]`)
        if (dialog === null) return true
        const rect = dialog.getBoundingClientRect()
        return rect.width === 0 || rect.height === 0 || dialog.style.display === 'none'
      },
      id,
      { timeout: 10_000 },
    )
    await wait(250)
  }

  /** 在已打开的对话框里填值 → 点「确定」→ 等 POST /api/struct/loads 回来。 */
  async function submitDialog(id, value) {
    const dialog = page.locator(`.bio-dialog[data-dialog-id="${id}"]`)
    await dialog.locator('.load-value').fill(String(value))
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/loads') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await dialog.locator('.load-confirm').click()
    const response = await responsePromise
    const body = await response.json().catch(() => null)
    await wait(700)
    return { status: response.status(), body }
  }

  async function undoRedo(patternName, countAfterApply) {
    const beforeUndo = undoPosts.length
    const undoResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/undo') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.keyboard.press('Control+z')
    await undoResponse
    await wait(500)
    const afterUndo = await workbenchState()
    const undoneLoads = patternLoads(afterUndo, patternName).length
    expect(
      undoneLoads === countAfterApply - 1,
      `Ctrl+Z 撤销一条「${patternName}」荷载`,
      `${countAfterApply} → ${undoneLoads}`,
    )
    expect(undoPosts.length === beforeUndo + 1, '撤销只发 1 次 /api/struct/undo', `× ${undoPosts.length - beforeUndo}`)

    const beforeRedo = redoPosts.length
    const redoResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/struct/redo') &&
        response.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await page.keyboard.press('Control+y')
    await redoResponse
    await wait(500)
    const afterRedo = await workbenchState()
    const redoneLoads = patternLoads(afterRedo, patternName).length
    expect(
      redoneLoads === countAfterApply,
      `Ctrl+Y 重做恢复「${patternName}」荷载`,
      `${undoneLoads} → ${redoneLoads}`,
    )
    expect(redoPosts.length === beforeRedo + 1, '重做只发 1 次 /api/struct/redo', `× ${redoPosts.length - beforeRedo}`)
    return { afterUndo, afterRedo }
  }

  async function bottomTable() {
    await page.locator('.bio-table-tab[data-tab="loads"]').click()
    await wait(450)
    return page.evaluate(() => {
      const root = document.querySelector('.bio-bottom-tables')
      const rows = [...document.querySelectorAll('.bio-bottom-tables tbody tr')]
        .filter((row) => row.dataset.index !== undefined)
        .map((row) => [...row.children].map((cell) => cell.textContent.trim()))
      return {
        tab: root?.dataset.tab ?? '',
        headers: [...document.querySelectorAll('.bio-bottom-tables thead th')].map((th) =>
          th.textContent.trim(),
        ),
        rows,
        text: String(root?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      }
    })
  }

  async function latestToast() {
    return page.evaluate(() => {
      const toasts = [...document.querySelectorAll('.bio-toast')]
      return toasts.length === 0 ? '' : toasts[toasts.length - 1].textContent?.trim() ?? ''
    })
  }

  async function screenshot(name) {
    await raf2()
    const path = resolve(HERE, name)
    await page.screenshot({ path })
    note(`SCREENSHOT ${path}`)
  }

  /* ───────────────────────── 打开门式刚架 ───────────────────────── */

  await page.goto(BASE, { waitUntil: 'load', timeout: 240_000 })
  await page.waitForFunction(
    () => {
      // P160 删除了左上 `.bio-viewport-hud`：只等成员组头出现且计数为 4。
      const header = document.querySelector('[data-group-header="members"]')
      return header !== null && header.textContent.includes('4')
    },
    null,
    { timeout: 240_000, polling: 100 },
  )
  await wait(1200)
  expect(true, '门式刚架打开（4 构件）且画布就绪')

  /* ─────────────── 1. 荷载页三个独立按钮 ─────────────── */

  await clickTab('load')
  const buttonInfo = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button[data-command^="struct.load.apply"]')]
    const groups = [...document.querySelectorAll('.bio-shell-ribbon-group')]
    const applyGroup = groups.find(
      (group) => group.querySelector('button[data-command^="struct.load.apply"]') !== null,
    )
    return {
      ids: buttons.map((button) => button.dataset.command),
      titles: buttons.map((button) => button.textContent?.trim() ?? ''),
      large: buttons.map((button) => button.classList.contains('is-large')),
      disabled: buttons.map((button) => button.getAttribute('aria-disabled') === 'true'),
      groupLabel: applyGroup?.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
    }
  })
  note(`荷载页按钮：${buttonInfo.titles.join(' / ')}`)
  expect(
    JSON.stringify(buttonInfo.ids) ===
      JSON.stringify([
        'struct.load.apply.nodal',
        'struct.load.apply.frame',
        'struct.load.apply.surface',
      ]),
    '荷载页出现节点荷载 / 框架荷载 / 面荷载三个按钮（顺序一致）',
    buttonInfo.ids.join(','),
  )
  expect(
    JSON.stringify(buttonInfo.titles) === JSON.stringify(['节点荷载', '框架荷载', '面荷载']),
    '三个按钮标题为中文「节点荷载 / 框架荷载 / 面荷载」',
    buttonInfo.titles.join(' / '),
  )
  expect(buttonInfo.large.every(Boolean), '三个按钮都是大按钮（is-large）')
  expect(buttonInfo.disabled.every((value) => value === false), '数据源就绪时三个按钮都可用')
  expect(buttonInfo.groupLabel === '施加', '三个按钮仍在「施加」组', buttonInfo.groupLabel)
  expect(
    (await page.locator('button[data-command="struct.load.apply"]').count()) === 0,
    '旧的单一「施加荷载」命令不再存在（没有重复/失效按钮）',
  )
  await screenshot('p83-01-load-buttons.png')

  /* ─────────────── 2. 节点荷载（门式刚架右柱顶） ─────────────── */

  const portalGeometry = await geometryState('portal-frame')
  const topNodeId = nodeIdAt(portalGeometry, [6, 0, 4])
  expect(topNodeId !== undefined, '能按坐标找到右柱顶节点 [6,0,4]', String(topNodeId))
  await expandGroup('nodes')
  await selectTreeRow('node', topNodeId)
  await clickCommand('struct.load.apply.nodal')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.nodal"]', {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const nodalDialog = await dialogInfo('struct-workbench.loads.apply.nodal')
  note(`节点荷载对话框：目标=${nodalDialog.target} end=${nodalDialog.end} 类型锁=${nodalDialog.typeLocked}`)
  expect(nodalDialog.visible, '节点荷载对话框打开')
  expect(nodalDialog.title === '节点荷载', '对话框标题是「节点荷载」', nodalDialog.title)
  expect(nodalDialog.typeLocked === '节点荷载', '类型行只读显示「节点荷载」', nodalDialog.typeLocked)
  expect(nodalDialog.typeRadios === 0, '锁定类型后没有可切换的类型单选按钮')
  expect(nodalDialog.target === '3', '右柱顶节点规范化为 member id 最小的构件 #3', nodalDialog.target)
  expect(nodalDialog.end === 'j', '规范化端点是 j 端（B2 终点）', nodalDialog.end)
  expect(nodalDialog.unit === 'kN', '节点荷载数值单位是 kN', nodalDialog.unit)
  expect(/节点 #\d+/.test(nodalDialog.targetHint), '目标说明写明来源节点', nodalDialog.targetHint)
  expect(/member id 最小/.test(nodalDialog.targetHint), '目标说明写明 member id 最小规范化规则', nodalDialog.targetHint)
  await screenshot('p83-02-node-load.png')

  const nodalBefore = patternLoads(await workbenchState(), '恒载样式').length
  const nodalSaved = await submitDialog('struct-workbench.loads.apply.nodal', -50)
  expect(nodalSaved.status === 200, '节点荷载保存 HTTP 200', `HTTP ${nodalSaved.status}`)
  const nodalAfter = await waitForLoadCount('恒载样式', nodalBefore + 1)
  const nodalLoad = nodalAfter.loads.at(-1)
  expect(
    JSON.stringify(nodalLoad) ===
      JSON.stringify({ kind: 'nodal', member: 3, end: 'j', components: { fz: -50_000 } }),
    '文档里新增 nodal(member=3,end=j,fz=-50000)',
    JSON.stringify(nodalLoad),
  )
  const nodalTable = await bottomTable()
  expect(nodalTable.tab === 'loads', '底栏切到荷载表')
  expect(nodalTable.text.includes('节点荷载'), '底栏荷载表可见「节点荷载」', nodalTable.text.slice(0, 120))
  expect(nodalTable.text.includes('构件 #3'), '底栏荷载表目标为构件 #3')
  await undoRedo('恒载样式', nodalBefore + 1)

  /* ─────────────── 3. 框架荷载（梁 B1 局部 qz） ─────────────── */

  await selectTreeRow('member', 2)
  await clickCommand('struct.load.apply.frame')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.frame"]', {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const frameDialog = await dialogInfo('struct-workbench.loads.apply.frame')
  note(`框架荷载对话框：目标=${frameDialog.target} 方向=${frameDialog.direction}`)
  expect(frameDialog.visible, '框架荷载对话框打开')
  expect(frameDialog.title === '框架荷载', '对话框标题是「框架荷载」', frameDialog.title)
  expect(frameDialog.typeLocked === '框架荷载', '类型行只读显示「框架荷载」', frameDialog.typeLocked)
  expect(frameDialog.typeRadios === 0, '框架荷载入口也没有类型单选按钮')
  expect(frameDialog.target === '2', '选中梁 B1 → 目标预填构件 #2', frameDialog.target)
  expect(frameDialog.unit === 'kN/m', '框架荷载单位是 kN/m', frameDialog.unit)
  expect(frameDialog.coordinateDisabled === true, '框架荷载坐标系固定为局部（禁用可选全局）')
  expect(frameDialog.direction === 'z', '默认局部 z 方向', frameDialog.direction)
  await screenshot('p83-03-frame-load.png')

  const frameBefore = patternLoads(await workbenchState(), '恒载样式').length
  const frameSaved = await submitDialog('struct-workbench.loads.apply.frame', -10)
  expect(frameSaved.status === 200, '框架荷载保存 HTTP 200', `HTTP ${frameSaved.status}`)
  const frameAfter = await waitForLoadCount('恒载样式', frameBefore + 1)
  const frameLoad = frameAfter.loads.at(-1)
  expect(
    JSON.stringify(frameLoad) ===
      JSON.stringify({ kind: 'line', member: 2, direction: 'local-z', q: -10_000 }),
    '文档里新增 line(member=2,direction=local-z,q=-10000)',
    JSON.stringify(frameLoad),
  )
  const frameTable = await bottomTable()
  expect(frameTable.text.includes('框架荷载'), '底栏荷载表可见「框架荷载」', frameTable.text.slice(0, 120))
  expect(frameTable.text.includes('构件 #2'), '底栏荷载表目标为构件 #2')
  await undoRedo('恒载样式', frameBefore + 1)

  /* ─────────────── 4. 面荷载（四边简支方板） ─────────────── */

  await selectWorkspace('plate', '四边简支方板')
  await expandGroup('slabs')
  await selectTreeRow('member', 1)
  await clickCommand('struct.load.apply.surface')
  await page.waitForSelector(
    '.bio-dialog[data-dialog-id="struct-workbench.loads.apply.surface"]',
    { state: 'visible', timeout: 10_000 },
  )
  await wait(350)
  const surfaceDialog = await dialogInfo('struct-workbench.loads.apply.surface')
  note(`面荷载对话框：目标=${surfaceDialog.target} 单位=${surfaceDialog.unit}`)
  expect(surfaceDialog.visible, '面荷载对话框打开')
  expect(surfaceDialog.title === '面荷载', '对话框标题是「面荷载」', surfaceDialog.title)
  expect(surfaceDialog.typeLocked === '面荷载', '类型行只读显示「面荷载」', surfaceDialog.typeLocked)
  expect(surfaceDialog.typeRadios === 0, '面荷载入口没有类型单选按钮')
  expect(surfaceDialog.target === '1', '选中板 #1 → 目标预填构件 #1', surfaceDialog.target)
  expect(surfaceDialog.unit === 'kN/m²', '面荷载单位是 kN/m²', surfaceDialog.unit)
  await screenshot('p83-04-surface-load.png')

  const surfaceBefore = patternLoads(await workbenchState(), '面荷载样式').length
  const surfaceSaved = await submitDialog('struct-workbench.loads.apply.surface', -2)
  expect(surfaceSaved.status === 200, '面荷载保存 HTTP 200', `HTTP ${surfaceSaved.status}`)
  const surfaceAfter = await waitForLoadCount('面荷载样式', surfaceBefore + 1)
  const surfaceLoad = surfaceAfter.loads.at(-1)
  expect(
    JSON.stringify(surfaceLoad) ===
      JSON.stringify({ kind: 'surface', member: 1, direction: 'local-z', q: -2_000 }),
    '文档里新增 surface(member=1,direction=local-z,q=-2000)',
    JSON.stringify(surfaceLoad),
  )
  const surfaceTable = await bottomTable()
  expect(surfaceTable.text.includes('面荷载'), '底栏荷载表可见「面荷载」', surfaceTable.text.slice(0, 120))
  await undoRedo('面荷载样式', surfaceBefore + 1)
  await screenshot('p83-05-undo-redo.png')

  /* ─────────── 5. 选中面时点「框架荷载」→ 不写错类型 ─────────── */

  const postsBeforeWrongType = loadPosts.length
  await selectTreeRow('member', 1)
  await clickCommand('struct.load.apply.frame')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.frame"]', {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const wrongType = await dialogInfo('struct-workbench.loads.apply.frame')
  note(`选中面点框架荷载：目标=${wrongType.target} 提示=${wrongType.targetHint}`)
  expect(wrongType.title === '框架荷载', '选中面点「框架荷载」打开的是框架荷载对话框')
  expect(
    wrongType.targetOptions.every((value) => value === '' || Number(value) > 16),
    '下拉里只有框架构件（面 #1 不在目标选项里）',
    wrongType.targetOptions.join(','),
  )
  expect(wrongType.target === '17', '自动预选第一根边梁 #17', wrongType.target)
  expect(/不能施加框架荷载/.test(wrongType.targetHint), '给出可读的「面不能施加框架荷载」提示', wrongType.targetHint)
  await closeDialog('struct-workbench.loads.apply.frame')
  expect(loadPosts.length === postsBeforeWrongType, '取消后零保存请求（不写错类型）')

  /* ─────────────── 6. 锁定态：三条命令零请求 + 提示 ─────────────── */

  await clickTab('model')
  await clickCommand('struct.model.toggle-lock')
  await wait(500)
  expect(/模型已锁定/.test(await page.evaluate(() => document.body.textContent ?? '')), '模型已锁定')
  const postsBeforeLocked = loadPosts.length
  for (const commandId of [
    'struct.load.apply.nodal',
    'struct.load.apply.frame',
    'struct.load.apply.surface',
  ]) {
    await clickTab('load')
    await clickCommand(commandId)
    await wait(350)
    const toast = await latestToast()
    const anyDialog = await page.locator('.bio-dialog').count()
    expect(/模型已锁定/.test(toast), `锁定态点 ${commandId} 给可读提示`, toast)
    expect(anyDialog === 0, `锁定态点 ${commandId} 不打开对话框`)
  }
  expect(loadPosts.length === postsBeforeLocked, '锁定态三条命令零保存请求')
  await clickTab('model')
  await clickCommand('struct.model.toggle-lock')
  const unlockConfirm = page.locator('.bio-unlock-confirm')
  if ((await unlockConfirm.count()) === 1) await unlockConfirm.click()
  await wait(500)

  /* ─────────── 7. 孤立节点 → 节点荷载如实提示不支持 ─────────── */

  const portalDocument = (await geometryState('portal-frame')).projectDocument
  const opened = await page.evaluate(async (document) => {
    // v7 取消了 isolatedNodes：没有被任何构件引用的 joint 就是孤立节点。
    // 直接在 v7 文档上追加一个无引用 joint（塞 v6 的 isolatedNodes 会被忽略）。
    const isolated = structuredClone(document)
    const jointId = isolated.nextJointId ?? (Math.max(0, ...isolated.joints.map((joint) => joint.id)) + 1)
    isolated.joints.push({ id: jointId, coords: [10, 10, 10] })
    isolated.nextJointId = jointId + 1
    const response = await fetch('/api/struct/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        document: isolated,
        mode: 'editable',
      }),
    })
    const body = await response.json().catch(() => null)
    window.dispatchEvent(new Event('bio:document-replaced'))
    return { status: response.status, ok: body?.ok === true }
  }, portalDocument)
  expect(opened.status === 200 && opened.ok, '打开带孤立节点的文档', `HTTP ${opened.status}`)
  await wait(1800)
  await expandGroup('nodes')
  const isolatedCount = await page.locator('[data-item-kind="isolated"]').count()
  expect(isolatedCount === 1, '模型树出现孤立节点行', `行数 ${isolatedCount}`)
  await page.locator('[data-item-kind="isolated"]').first().click()
  await wait(450)
  await clickTab('load')
  await clickCommand('struct.load.apply.nodal')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.nodal"]', {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const isolatedDialog = await dialogInfo('struct-workbench.loads.apply.nodal')
  note(`孤立节点对话框：目标=${JSON.stringify(isolatedDialog.target)} 提示=${isolatedDialog.targetHint}`)
  expect(isolatedDialog.visible, '选中孤立节点仍能打开节点荷载窗口（用于解释原因）')
  expect(isolatedDialog.target === '', '孤立节点不预填任何构件（不给假入口）', isolatedDialog.target)
  expect(/孤立节点/.test(isolatedDialog.targetHint), '提示指明选中的是孤立节点', isolatedDialog.targetHint)
  expect(/不进分析 IR/.test(isolatedDialog.targetHint), '提示说明孤立节点不进分析 IR', isolatedDialog.targetHint)
  expect(
    /不能施加节点荷载/.test(isolatedDialog.targetHint),
    '提示明确「不能施加节点荷载」',
    isolatedDialog.targetHint,
  )
  expect(isolatedDialog.applyDisabled === true, '没有目标时提交按钮禁用')
  await closeDialog('struct-workbench.loads.apply.nodal')

  /* ───────────────────────────── 收尾 ───────────────────────────── */

  expect(consoleErrors.length === 0, '全程无控制台错误', consoleErrors.slice(0, 3).join(' | '))
} catch (error) {
  failed = error
  note(`FAIL 脚本异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch (closeError) {
    note(`浏览器关闭失败：${String(closeError)}`)
  }
  try {
    child.kill('SIGTERM')
  } catch (killError) {
    note(`服务停止失败：${String(killError)}`)
  }
  await wait(500)

  const failedChecks = checks.filter((check) => !check.pass)
  note('')
  note(
    `RESULT ${failedChecks.length === 0 && failed === null ? 'PASS' : 'FAIL'} ` +
      `${checks.length - failedChecks.length}/${checks.length} checks`,
  )
  if (failed !== null) note(`ERROR ${failed instanceof Error ? failed.message : String(failed)}`)
  for (const check of failedChecks) {
    note(`FAILED ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
  }
  note(`SERVER PID=${child.pid} 已停止（SIGTERM）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  console.log(`\n日志：${LOG_PATH}`)
  if (failed !== null || failedChecks.length > 0) process.exitCode = 1
}
