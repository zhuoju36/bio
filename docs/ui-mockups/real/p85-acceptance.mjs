/**
 * P85 真机验收：荷载页按 节点 / 框架 / 面 三组 + 温度荷载 / 应变荷载。
 *
 * 用法（仓库根目录，先确认 **5158** 空闲；5159–5186 是并行任务，不抢）：
 *
 *   node docs/ui-mockups/real/p85-acceptance.mjs
 *
 * 脚本自己起演示服务（端口 5158、数据 /tmp/p85-data、工作区根 /tmp/p85-workspace），
 * 用 Playwright Chromium 真机走用户动作：
 *
 *  1. 荷载页出现三个组：节点荷载 / 框架荷载 / 面荷载（顺序一致）；框架组里
 *     框架荷载是大按钮，温度荷载 / 应变荷载是各自独立的小按钮；卸载在独立组；
 *     旧的 group 'apply'（组名「施加」）与旧的单一施加入口不再存在；
 *  2. 门式刚架：先求解记录基线（最大位移 / 最大轴力）→ 解锁 → 施加温度荷载
 *     （均匀 +20 K，alpha 留空取材料 alphaT）→ 文档条目 / 荷载表 / 撤销重做 →
 *     再求解，轴力 / 位移相对基线变化（温度真实生效）；
 *  3. 施加应变荷载（ε0 = -5e-4，负值 = 预张）→ 文档条目 / 撤销重做 →
 *     再求解，轴力 / 位移相对温度工况继续变化（应变真实生效）；
 *  4. 求解后模型已锁定：五条施加命令都零保存请求、零对话框、给可读提示；
 *  5. 四边简支板：面荷载仍在自己的组；选中面时点温度 / 应变 / 框架按钮，
 *     下拉里没有面、给可读提示、取消后零保存请求；
 *  6. 全程无控制台错误。
 *
 * 截图：p85-01-load-groups.png、p85-02-temperature.png、p85-03-strain.png、
 *       p85-04-results.png
 * 日志：p85-verify-log.txt（本脚本写）
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P85_PORT ?? 5158)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p85-data'
const WORKSPACE_DIR = '/tmp/p85-workspace'
const LOG_PATH = resolve(HERE, 'p85-verify-log.txt')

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

// 5158 是本任务专用；被占用时不抢别人的进程（5159–5186 是并行任务），直接失败。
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
  const solveResponses = []
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(BASE) || request.method() !== 'POST') return
    if (url.includes('/api/struct/loads')) loadPosts.push({ url, body: request.postData() })
    if (url.includes('/api/struct/undo')) undoPosts.push(url)
    if (url.includes('/api/struct/redo')) redoPosts.push(url)
  })
  page.on('response', async (response) => {
    if (!response.url().startsWith(BASE) || !response.url().includes('/api/solve')) return
    try {
      solveResponses.push({ status: response.status(), body: await response.json() })
    } catch {
      solveResponses.push({ status: response.status(), body: null })
    }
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
    // P336 起展开态用 aria-expanded（箭头改成 + / −）。
    if ((await header.first().getAttribute('aria-expanded')) !== 'true') {
      await header.first().click()
      await wait(300)
    }
  }

  async function selectWorkspace(id, name) {
    // P361 起工作区选择器挂在右栏「工作区」面板：先切过去再选。
    const workspaceTab = page.locator('.bio-slot-right .bio-tab', { hasText: '工作区' }).first()
    if ((await workspaceTab.count()) > 0) {
      await workspaceTab.click()
      await wait(300)
    }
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
      const visible = (selector) => {
        const element = q(selector)
        if (element === null) return false
        const row = element.parentElement
        return row !== null && row.style.display !== 'none'
      }
      return {
        visible: rect.width > 0 && rect.height > 0 && dialog.style.display !== 'none',
        title: q('.bio-dialog-title')?.textContent?.trim() ?? '',
        typeLocked: q('.load-type-locked')?.textContent?.trim() ?? '',
        typeRadios: dialog.querySelectorAll('.load-type-input').length,
        target: target?.value ?? '',
        targetOptions: target === null ? [] : [...target.options].map((option) => option.value),
        targetHint: q('.load-target-hint')?.textContent?.trim() ?? '',
        error: q('.load-error')?.textContent?.trim() ?? '',
        applyDisabled: q('.load-apply')?.disabled === true,
        dtUniformVisible: visible('.load-dt-uniform'),
        dtGradientVisible: visible('.load-dt-gradient'),
        alphaVisible: visible('.load-alpha'),
        eps0Visible: visible('.load-eps0'),
        valueVisible: visible('.load-value'),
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

  async function fillAndSubmit(id, fields) {
    const dialog = page.locator(`.bio-dialog[data-dialog-id="${id}"]`)
    for (const [selector, value] of Object.entries(fields)) {
      await dialog.locator(selector).fill(String(value))
      await wait(80)
    }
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

  async function waitForSolved(timeout = 240_000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      const state = await page.evaluate(() => {
        const node = document.querySelector('.bio-status-text') ?? document.querySelector('.bio-status')
        const status = node?.textContent?.trim() ?? ''
        // P93 起求解在日志对话框里进行；P336 起锁定态写进 toggle 的 title
        // （状态栏不再有「求解完成 / 模型已锁定」文案）。
        const dialog = document.querySelector('.bio-dialog-layer')?.textContent ?? ''
        const lockTitle =
          document.querySelector('[data-command="struct.model.toggle-lock"]')?.getAttribute('title') ??
          ''
        return {
          status,
          done: status.includes('求解完成') || dialog.includes('求解完成'),
          failed: status.includes('求解失败') || dialog.includes('求解失败'),
          // 注意：`locked` 不能当作"本次求解完成"——首屏自动求解后模型就已锁定，
          // 用它做完成条件会让函数在点击求解前立刻返回，随后拿到空结果。
          locked: lockTitle.includes('模型已锁定'),
        }
      })
      if (state.failed) throw new Error(`求解失败：${state.status}`)
      if (state.done) {
        // 求解日志对话框是模态层，不关掉后面的点选 / 切页都会被遮罩吃掉。
        const close = page.locator('.bio-dialog-layer button', { hasText: '关闭' }).last()
        if ((await close.count()) > 0) {
          await close.click({ force: true }).catch(() => {})
          await wait(300)
        }
        return state.status
      }
      await wait(250)
    }
    throw new Error('求解超时：没有出现「求解完成 / 模型已锁定」')
  }

  async function solveViaCommand() {
    await clickTab('analysis')
    await wait(250)
    await clickCommand('struct.analysis.solve')
    await waitForSolved()
    // 求解端点可能是 NDJSON 流（`/api/solve/stream`），`response.json()` 解析
    // 不了——结果以工作台登记的 `run` 为准（与界面结果面板同一份）。
    const started = Date.now()
    let run
    while (Date.now() - started < 30_000) {
      const state = await workbenchState()
      run = state?.run
      const cases = run?.result?.cases
      if (cases !== undefined && cases !== null && Object.keys(cases).length > 0) break
      await wait(150)
    }
    const rawCases = run?.result?.cases ?? {}
    if (Object.keys(rawCases).length === 0) throw new Error('求解后工作台没有可用的工况结果')
    const cases = Object.entries(rawCases).map(([name, outcome]) => ({
      name,
      ...(outcome?.result ?? outcome),
    }))
    return { body: { cases: rawCases }, cases }
  }

  function caseList(body) {
    const raw = body?.cases ?? body?.result?.cases ?? {}
    return Array.isArray(raw) ? raw : Object.values(raw)
  }

  function tupleOf(table) {
    if (!table) return []
    const values = Array.isArray(table.values) ? table.values : table.values?.data
    return Array.isArray(values) ? values : []
  }

  /**
   * 结果摘要：最大绝对位移、位移向量，以及加载构件（element 2 = 梁 B1）的轴力。
   *
   * 不取"全模型最大轴力"：那由柱自重轴力主导（常量 30 kN），温度 / 应变在梁上
   * 的效应会被它淹没。这里取被加载构件的轴力，并保留整条位移向量做逐分量对比。
   */
  function summarize(solved) {
    const caseResult = solved.cases?.[0]
    if (caseResult === undefined) throw new Error('求解结果没有工况')
    const displacements = Array.from(caseResult.displacements ?? [])
    const maxDisp = displacements.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    const table = caseResult.localEndForces
    const values = tupleOf(table)
    const offsets = Array.isArray(table?.offsets) ? table.offsets : []
    const elementIds = Array.isArray(table?.elementIds) ? table.elementIds : []
    let loadedMemberAxial = 0
    const loadedIndex = elementIds.indexOf(2)
    if (loadedIndex >= 0) {
      // frame3d 的局部 12 元组：下标 0 是 i 端轴力，N = −local[0]（拉正）。
      const start = offsets[loadedIndex] ?? loadedIndex * 12
      loadedMemberAxial = -(values[start] ?? 0)
    }
    return {
      maxDisp,
      displacements,
      loadedMemberAxial,
      name: caseResult.name ?? '',
    }
  }

  /** 两条结果的位移向量最大分量差（m）。 */
  function displacementDiff(left, right) {
    const length = Math.max(left.length, right.length)
    let max = 0
    for (let index = 0; index < length; index += 1) {
      max = Math.max(max, Math.abs((left[index] ?? 0) - (right[index] ?? 0)))
    }
    return max
  }

  async function unlockModel() {
    await clickTab('frames')
    await wait(250)
    const button = page.locator('[data-command="struct.model.toggle-lock"]').first()
    if ((await button.count()) === 0) return
    const locked = async () =>
      ((await button.getAttribute('title')) ?? '').includes('模型已锁定')
    if (!(await locked())) return
    await button.click()
    await wait(700)
    const unlockButton = page.locator('.bio-unlock-confirm')
    if ((await unlockButton.count()) === 1) {
      await unlockButton.click()
      await wait(1200)
    }
    await page.waitForFunction(
      () =>
        !(document
          .querySelector('[data-command="struct.model.toggle-lock"]')
          ?.getAttribute('title') ?? '').includes('模型已锁定'),
      undefined,
      { timeout: 15000 },
    )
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

  /* ─────────────── 1. 荷载页三个组 / 五个按钮 ─────────────── */

  await clickTab('load')
  const loadGroups = await page.evaluate(() => {
    // 只读**当前荷载页**的面板：ribbon 会把所有选项卡的面板都建在 DOM 里，
    // 不加面板作用域会把定义页的「荷载样式 / 工况与组合」组也算进来。
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="load"]')
    if (panel === null) return []
    return [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => ({
      label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
      commands: [...group.querySelectorAll('button[data-command]')].map(
        (button) => button.dataset.command,
      ),
      large: [...group.querySelectorAll('button[data-command]')].map((button) =>
        button.classList.contains('is-large'),
      ),
    }))
  })
  const applyGroups = loadGroups.filter((group) =>
    group.commands.some((command) => command.startsWith('struct.load.apply.')),
  )
  note(`荷载页分组：${loadGroups.map((group) => `${group.label}[${group.commands.join(',')}]`).join(' / ')}`)
  expect(
    applyGroups.map((group) => group.label).join(' / ') ===
      '节点荷载 / 框架荷载 / 面荷载 / 体块荷载',
    '施加组顺序与组名：节点荷载 → 框架荷载 → 面荷载 → 体块荷载',
    applyGroups.map((group) => group.label).join(' / '),
  )
  const groupOf = (label) => applyGroups.find((group) => group.label === label)
  const nodalGroup = groupOf('节点荷载')
  const frameGroup = groupOf('框架荷载')
  const surfaceGroup = groupOf('面荷载')
  const solidGroup = groupOf('体块荷载')
  expect(
    JSON.stringify(nodalGroup?.commands) ===
      JSON.stringify(['struct.load.apply.nodal', 'struct.load.apply.displacement']),
    '节点荷载组：节点荷载 + 强制节点位移',
    JSON.stringify(nodalGroup?.commands),
  )
  expect(
    JSON.stringify(frameGroup?.commands) ===
      JSON.stringify([
        'struct.load.apply.frame',
        'struct.load.apply.temperature',
        'struct.load.apply.strain',
        'struct.load.apply.span-point',
      ]),
    '框架荷载组内：框架荷载 / 温度荷载 / 应变荷载 / 跨内集中力四个独立按钮',
    JSON.stringify(frameGroup?.commands),
  )
  expect(
    frameGroup?.large?.[0] === true &&
      frameGroup?.large?.[1] === false &&
      frameGroup?.large?.[2] === false &&
      frameGroup?.large?.[3] === false,
    '框架组内大按钮（框架）+ 小按钮（温度 / 应变 / 跨内集中力）区分主次',
    JSON.stringify(frameGroup?.large),
  )
  expect(
    JSON.stringify(surfaceGroup?.commands) === JSON.stringify(['struct.load.apply.surface']),
    '面荷载组只有一个「面荷载」按钮',
    JSON.stringify(surfaceGroup?.commands),
  )
  expect(
    JSON.stringify(solidGroup?.commands) === JSON.stringify(['struct.load.apply.face-pressure']),
    '体块荷载组只有实体面压力',
    JSON.stringify(solidGroup?.commands),
  )
  const titles = await page.evaluate(() => {
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="load"]')
    if (panel === null) return []
    return [...panel.querySelectorAll('button[data-command^="struct.load.apply."]')].map(
      (button) => button.textContent?.trim() ?? '',
    )
  })
  expect(
    JSON.stringify(titles) ===
      JSON.stringify([
        '节点荷载',
        '强制节点位移',
        '框架荷载',
        '温度荷载',
        '应变荷载',
        '跨内集中力',
        '面荷载',
        '实体面压力',
      ]),
    '八个施加按钮标题正确（温度 / 应变 / 位移 / 跨内集中力是独立按钮）',
    titles.join(' / '),
  )
  expect(
    loadGroups.some((group) => group.label === '卸载') &&
      loadGroups.find((group) => group.label === '卸载')?.commands.includes('struct.load.remove') === true,
    '删除荷载在独立「卸载」组',
  )
  expect(
    (await page.locator('button[data-command="struct.load.apply"]').count()) === 0,
    '旧的单一「施加荷载」命令不再存在',
  )
  expect(
    loadGroups.some((group) => group.label === '施加') === false,
    '旧的 group「apply」（组名「施加」）不再存在',
  )
  await screenshot('p85-01-load-groups.png')

  /* ─────────── 2. 基线求解（温度 / 应变之前） ─────────── */

  const baseline = summarize(await solveViaCommand())
  note(
    `基线结果：maxDisp=${baseline.maxDisp.toExponential(6)} m，` +
      `梁 B1 轴力=${baseline.loadedMemberAxial.toExponential(6)} N`,
  )
  expect(baseline.maxDisp > 0, '基线求解有非零位移')
  await unlockModel()

  /* ─────────── 3. 温度荷载：文档 / 表 / 撤销重做 / 求解 ─────────── */

  const temperatureBefore = patternLoads(await workbenchState(), '恒载样式').length
  await expandGroup('members')
  await selectTreeRow('member', 2)
  await clickCommand('struct.load.apply.temperature')
  await page.waitForSelector(
    '.bio-dialog[data-dialog-id="struct-workbench.loads.apply.temperature"]',
    { state: 'visible', timeout: 10_000 },
  )
  await wait(350)
  const temperatureDialog = await dialogInfo('struct-workbench.loads.apply.temperature')
  const temperatureDialogText = (await page
    .locator('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.temperature"]')
    .innerText()).replace(/\s+/g, ' ')
  note(`温度对话框：类型锁=${temperatureDialog.typeLocked}`)
  expect(temperatureDialog.visible, '温度荷载对话框打开')
  expect(temperatureDialog.title === '温度荷载', '对话框标题是「温度荷载」', temperatureDialog.title)
  expect(temperatureDialog.typeLocked === '温度荷载', '类型行只读显示「温度荷载」', temperatureDialog.typeLocked)
  expect(temperatureDialog.typeRadios === 0, '温度入口没有类型单选按钮')
  expect(temperatureDialog.dtUniformVisible === true, '均匀升温字段可见')
  expect(temperatureDialog.dtGradientVisible === true, '温度梯度字段可见')
  expect(temperatureDialog.alphaVisible === true, '线膨胀系数字段可见（可留空取材料值）')

  // 演示算例的 C30 材料没有 alphaT：alpha 留空会派生出
  // `temperature-alpha-missing`（这是服务端显式失败，不是本任务要证的路径）。
  // 这里显式填 1.2e-5，让温度真正进入求解；"留空 = 取材料 alphaT"由
  // solver 集成测试与客户端纯函数测试覆盖。
  const temperatureDialogLocator = page.locator(
    '.bio-dialog[data-dialog-id="struct-workbench.loads.apply.temperature"]',
  )
  await temperatureDialogLocator.locator('.load-dt-uniform').fill('20')
  await temperatureDialogLocator.locator('.load-dt-gradient').fill('0')
  await temperatureDialogLocator.locator('.load-alpha').fill('1.2e-5')
  await wait(250)
  await screenshot('p85-02-temperature.png')
  const temperatureSaved = await fillAndSubmit(
    'struct-workbench.loads.apply.temperature',
    {},
  )
  expect(temperatureSaved.status === 200, '温度荷载保存 HTTP 200', `HTTP ${temperatureSaved.status}`)
  const temperatureAfter = await waitForLoadCount('恒载样式', temperatureBefore + 1)
  const temperatureLoad = temperatureAfter.loads.at(-1)
  expect(
    temperatureLoad?.kind === 'temperature' &&
      temperatureLoad?.member === 2 &&
      temperatureLoad?.dtUniform === 20 &&
      temperatureLoad?.alpha === 1.2e-5 &&
      !Object.hasOwn(temperatureLoad ?? {}, 'dtGradient'),
    '文档新增 temperature(member=2, dtUniform=20, alpha=1.2e-5)（梯度 0 不写键）',
    JSON.stringify(temperatureLoad),
  )
  // P349 起底栏只有结果 / 校验 / 消息三类表，构件与荷载表已删除；
  // 荷载条目的断言以上面的文档快照为准（不伪造一张表）。
  await undoRedo('恒载样式', temperatureBefore + 1)

  const temperatureSolved = summarize(await solveViaCommand())
  const temperatureDispDiff = displacementDiff(
    baseline.displacements,
    temperatureSolved.displacements,
  )
  note(
    `温度后结果：maxDisp=${temperatureSolved.maxDisp.toExponential(6)} m，` +
      `梁 B1 轴力=${temperatureSolved.loadedMemberAxial.toExponential(6)} N，` +
      `与基线位移最大差=${temperatureDispDiff.toExponential(6)} m`,
  )
  expect(
    temperatureDispDiff > 1e-6,
    '温度荷载真实生效：位移场相对基线显著变化',
    `位移最大差 ${temperatureDispDiff.toExponential(6)} m`,
  )
  expect(
    Math.abs(temperatureSolved.loadedMemberAxial - baseline.loadedMemberAxial) > 100,
    '温度荷载改变梁 B1 的轴力（不是只改了显示）',
    `${baseline.loadedMemberAxial.toExponential(6)} → ${temperatureSolved.loadedMemberAxial.toExponential(6)} N`,
  )
  await unlockModel()

  /* ─────────── 4. 应变荷载：文档 / 表 / 撤销重做 / 求解 ─────────── */

  const strainBefore = patternLoads(await workbenchState(), '恒载样式').length
  await expandGroup('members')
  await selectTreeRow('member', 2)
  await clickCommand('struct.load.apply.strain')
  await page.waitForSelector('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.strain"]', {
    state: 'visible',
    timeout: 10_000,
  })
  await wait(350)
  const strainDialog = await dialogInfo('struct-workbench.loads.apply.strain')
  note(`应变对话框：目标=${strainDialog.target} 类型锁=${strainDialog.typeLocked}`)
  expect(strainDialog.visible, '应变荷载对话框打开')
  expect(strainDialog.title === '应变荷载', '对话框标题是「应变荷载」', strainDialog.title)
  expect(strainDialog.typeLocked === '应变荷载', '类型行只读显示「应变荷载」', strainDialog.typeLocked)
  expect(strainDialog.typeRadios === 0, '应变入口没有类型单选按钮')

  expect(strainDialog.eps0Visible === true, '初始应变 ε0 字段可见')

  const strainDialogLocator = page.locator(
    '.bio-dialog[data-dialog-id="struct-workbench.loads.apply.strain"]',
  )
  await strainDialogLocator.locator('.load-eps0').fill('-5e-4')
  await wait(250)
  await screenshot('p85-03-strain.png')
  const strainSaved = await fillAndSubmit('struct-workbench.loads.apply.strain', {})
  expect(strainSaved.status === 200, '应变荷载保存 HTTP 200', `HTTP ${strainSaved.status}`)
  const strainAfter = await waitForLoadCount('恒载样式', strainBefore + 1)
  const strainLoad = strainAfter.loads.at(-1)
  expect(
    strainLoad?.kind === 'strain' &&
      strainLoad?.member === 2 &&
      strainLoad?.eps0 === -5e-4,
    '文档新增 strain(member=2, eps0=-5e-4)（负值 = 预张）',
    JSON.stringify(strainLoad),
  )
  await undoRedo('恒载样式', strainBefore + 1)

  const strainSolved = summarize(await solveViaCommand())
  const strainDispDiff = displacementDiff(
    temperatureSolved.displacements,
    strainSolved.displacements,
  )
  note(
    `应变后结果：maxDisp=${strainSolved.maxDisp.toExponential(6)} m，` +
      `梁 B1 轴力=${strainSolved.loadedMemberAxial.toExponential(6)} N，` +
      `与温度工况位移最大差=${strainDispDiff.toExponential(6)} m`,
  )
  expect(
    strainDispDiff > 1e-6,
    '应变荷载真实生效：位移场相对温度工况继续变化',
    `位移最大差 ${strainDispDiff.toExponential(6)} m`,
  )
  expect(
    Math.abs(strainSolved.loadedMemberAxial - temperatureSolved.loadedMemberAxial) > 100,
    '应变荷载改变梁 B1 的轴力（不是只改了显示）',
    `${temperatureSolved.loadedMemberAxial.toExponential(6)} → ${strainSolved.loadedMemberAxial.toExponential(6)} N`,
  )
  await screenshot('p85-04-results.png')

  /* ─────────── 5. 求解后已锁定：五条命令零请求 ─────────── */

  const postsBeforeLocked = loadPosts.length
  const undoBeforeLocked = undoPosts.length
  const redoBeforeLocked = redoPosts.length
  for (const commandId of [
    'struct.load.apply.nodal',
    'struct.load.apply.frame',
    'struct.load.apply.temperature',
    'struct.load.apply.strain',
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
  expect(loadPosts.length === postsBeforeLocked, '锁定态五条命令零保存请求')
  expect(
    undoPosts.length === undoBeforeLocked && redoPosts.length === redoBeforeLocked,
    '锁定态点击命令也不触发撤销 / 重做请求',
  )
  await unlockModel()

  /* ─────────── 6. 四边简支板：面荷载组 + 不兼容提示 ─────────── */

  await selectWorkspace('plate', '四边简支方板')
  await clickTab('load')
  const plateGroups = await page.evaluate(() => {
    const panel = document.querySelector('.bio-shell-ribbon-panel[data-tab="load"]')
    if (panel === null) return []
    return [...panel.querySelectorAll('.bio-shell-ribbon-group')].map((group) => ({
      label: group.querySelector('.bio-shell-ribbon-group-label')?.textContent?.trim() ?? '',
      commands: [...group.querySelectorAll('button[data-command]')].map(
        (button) => button.dataset.command,
      ),
    }))
  })
  expect(
    plateGroups.some(
      (group) =>
        group.label === '面荷载' &&
        JSON.stringify(group.commands) === JSON.stringify(['struct.load.apply.surface']),
    ),
    '四边简支板的面荷载仍在自己的「面荷载」组',
    JSON.stringify(plateGroups),
  )
  const plateApplyGroups = plateGroups.filter((group) =>
    group.commands.some((command) => command.startsWith('struct.load.apply.')),
  )
  expect(
    plateApplyGroups.map((group) => group.label).join(' / ') ===
      '节点荷载 / 框架荷载 / 面荷载 / 体块荷载',
    '切到板工作区后施加组顺序不变',
    plateApplyGroups.map((group) => group.label).join(' / '),
  )

  await expandGroup('slabs')
  await selectTreeRow('member', 1)
  const postsBeforeWrongType = loadPosts.length
  // 温度 / 应变仍会打开对话框（用于解释目标），但面 #1 不是合法目标 →
  // 确定按钮禁用、不写文档。
  for (const [commandId, dialogId, expectedType] of [
    ['struct.load.apply.temperature', 'struct-workbench.loads.apply.temperature', '温度荷载'],
    ['struct.load.apply.strain', 'struct-workbench.loads.apply.strain', '应变荷载'],
  ]) {
    await clickCommand(commandId)
    await page.waitForSelector(`.bio-dialog[data-dialog-id="${dialogId}"]`, {
      state: 'visible',
      timeout: 10_000,
    })
    await wait(350)
    const wrong = await dialogInfo(dialogId)
    note(`选中面点${expectedType}：确定禁用=${wrong.applyDisabled}`)
    expect(wrong.applyDisabled === true, `选中面点${expectedType}：没有合法目标，确定按钮禁用`)
    await closeDialog(dialogId)
  }
  // 框架荷载：没有可选的框架构件时**命令本身禁用**（title 说明原因），
  // 不再打开一个"目标为空"的对话框。
  const frameButton = page.locator('button[data-command="struct.load.apply.frame"]').first()
  expect(
    (await frameButton.getAttribute('aria-disabled')) === 'true',
    '选中面时「框架荷载」命令禁用',
  )
  expect(
    ((await frameButton.getAttribute('title')) ?? '').includes('没有可施加框架荷载'),
    '「框架荷载」禁用 title 说明原因',
    (await frameButton.getAttribute('title')) ?? '',
  )
  expect(
    (await page.locator('.bio-dialog[data-dialog-id="struct-workbench.loads.apply.frame"]').count()) === 0,
    '选中面时点「框架荷载」不打开对话框',
  )
  expect(loadPosts.length === postsBeforeWrongType, '选中面点温度 / 应变 / 框架荷载并取消后零保存请求')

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
