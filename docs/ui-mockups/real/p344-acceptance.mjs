/**
 * P344 真机验收：命令运行时 Phase 3 —— 三维插件接入 `CommandProvider`，
 * 命令坞的注册/渲染权移交 `bio-plugin-command`。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p344-acceptance.mjs
 *
 * 自起演示服务（端口 5344，隔离 /tmp/p344-*，BIO_PROFILE=arch-scheme）。
 *
 * 覆盖：
 *  ① 装配：arch-scheme = AI + 命令运行时 + 三维 CAD；`window.__bioCommands`
 *     可用，`bio.command.dock` 已声明，3D provider 已注册（historyContext=cad3d）；
 *  ② 标签所有权：「命令」标签由 `bio-plugin-command` 注册（id/key 正确），
 *     3D 不再注册 `bio-plugin-cad3d.commandline`；同一 dock 里 command key 一条；
 *  ③ split 骨架：`.bio-cmd-dock` + CommandDock 壳、右侧 `command-proposals`、
 *     竖分隔条、输入框下方说明行、运行中/错误徽标、历史 role=log；
 *  ④ 富候选/别名/选项：`cp` 精确别名、`oly` 包含、标题可搜、8 条上限；
 *  ⑤ 执行/选择阶段：`cp` 结果、`snap radius 12` 选项、`div` 选择阶段
 *     Enter/Esc/chips、Esc 取消零写入；
 *  ⑥ 历史：回显/结果/错误、`?` 帮助、↑ 回看（cad3d History）、Ctrl+L；
 *  ⑦ 侧栏：默认 chips、动态 setPrompt/clearPrompt、调宽持久化；
 *  ⑧ 生命周期：临时 headless/dock provider 不产生第二条「命令」标签；
 *  ⑨ 稳定性：0 pageerror / 0 非预期 console error / 0 原生 dialog；截图。
 *
 * 断言 ≥40；日志写 p344-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P344_PORT ?? 5344)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p344-command-data'
const WORKSPACE_DIR = '/tmp/p344-command-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p344-verify-log.txt')
const DOCK_STORAGE_KEY = 'bio-ui.dock.v1'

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
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(run, label, timeoutMs = 60000, intervalMs = 120) {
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

function startServer() {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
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
    for (const line of buffer.split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
    buffer = ''
  })
  return { child, lines }
}

async function waitForServer(timeoutMs = 180000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}api/geo/state`)
      if (response.status === 200) return true
    } catch {
      // 端口尚未监听。
    }
    await wait(500)
  }
  return false
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

try {
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready !== true) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.type())
    await dialog.dismiss()
  })

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await page.waitForFunction(() => window.__cad3dGeo !== undefined, null, { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__cad3dGeo.state().loaded)) === true,
    '几何文档加载',
  )
  await wait(800)

  const commandTab = () => page.locator('[data-role="dock-tab"][data-dock-tab="command"]')
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const badge = () => page.locator('[data-role="dock-badge"][data-dock-tab="command"]')
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const candidates = () => page.locator('[data-role="cad3d-commandline-choice"]')
  const completionList = () => page.locator('[data-role="cad3d-commandline-completion"]')
  const chips = () => page.locator('[data-role="command-chip"]')
  const inputHint = () => page.locator('[data-role="command-input-hint"]')
  const messages = () => page.evaluate(() => window.__cad3dGeo.commandLine.messages())
  const objectCount = () => page.evaluate(() => window.__cad3dGeo.state().document.objects.length)
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const openCommand = async () => {
    if ((await commandInput().isVisible()) !== true) {
      await commandTab().click()
      await wait(300)
    }
  }
  const clearInput = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await wait(80)
  }
  const typeCommand = async (text) => {
    await openCommand()
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(360)
  }
  const candidateRows = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-role="cad3d-commandline-choice"]')].map((row) => ({
        id: row.getAttribute('data-command-id'),
        alias: row.getAttribute('data-alias'),
        value: row.getAttribute('data-value'),
        text: row.innerText.replace(/\s+/g, ' ').trim(),
      })),
    )
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }

  /* ───────── ① 装配 ───────── */
  note('── ① 装配 ──')
  const profile = await (await fetch(`${BASE}api/profile`)).json()
  expect(profile?.profile?.id === 'arch-scheme', '服务端 profile = arch-scheme', String(profile?.profile?.id))
  const applied = Array.isArray(profile?.plugins) ? profile.plugins.map(String) : []
  expect(applied.includes('bio-plugin-command'), 'arch-scheme 装配命令运行时插件', applied.join(','))
  expect(applied.includes('bio-plugin-cad3d'), 'arch-scheme 仍装配三维 CAD', applied.join(','))

  const runtime = await page.evaluate(() => {
    const service = window.__bioCommands
    if (service === null || typeof service !== 'object') return null
    return {
      capabilities: service.capabilities?.() ?? [],
      providers: (service.providers?.() ?? []).map((provider) => provider.id),
      historyContext: service.history?.('bio-plugin-cad3d')?.context ?? '',
      tabs: [...document.querySelectorAll('[data-role="dock-tab"]')].map((node) => ({
        id: node.dataset.dockId ?? '',
        key: node.dataset.dockTab ?? '',
        title: node.textContent?.trim() ?? '',
      })),
      commandTabs: [...document.querySelectorAll('[data-role="dock-tab"][data-dock-tab="command"]')]
        .length,
      cad3dTabs: [...document.querySelectorAll('[data-role="dock-tab"]')]
        .map((node) => node.dataset.dockId ?? '')
        .filter((id) => id.startsWith('bio-plugin-cad3d.')),
    }
  })
  expect(runtime !== null, '宿主暴露 window.__bioCommands 命令服务')
  expect(
    runtime?.capabilities.includes('bio.command.dock') === true,
    '客户端 apply 已声明 bio.command.dock 能力',
    JSON.stringify(runtime?.capabilities),
  )
  expect(
    JSON.stringify(runtime?.providers) === JSON.stringify(['bio-plugin-cad3d']),
    '3D provider 已注册到命令服务',
    JSON.stringify(runtime?.providers),
  )
  expect(runtime?.historyContext === 'cad3d', '3D 历史 context = cad3d', String(runtime?.historyContext))

  /* ───────── ② 标签所有权 ───────── */
  note('── ② 标签所有权 ──')
  expect(runtime?.commandTabs === 1, 'dock 只有一条「命令」标签', String(runtime?.commandTabs))
  const commandTabNode = runtime?.tabs.find((tab) => tab.key === 'command')
  expect(
    commandTabNode?.id === 'bio-plugin-command.command',
    '命令标签 id 属于薄插件',
    String(commandTabNode?.id),
  )
  expect(commandTabNode?.key === 'command', '命令标签 key = command', String(commandTabNode?.key))
  expect(runtime?.cad3dTabs.length === 0, '3D 不再注册自己的命令标签', runtime?.cad3dTabs.join(','))
  expect(
    runtime?.tabs.some((tab) => tab.title.includes('AI')),
    '命令标签仍与 AI 标签平行',
    runtime?.tabs.map((tab) => tab.title).join('/'),
  )

  /* ───────── ③ split 骨架 ───────── */
  note('── ③ split 骨架 ──')
  await openCommand()
  const shell = await page.evaluate(() => {
    const root = document.querySelector('[data-role="command-dock"]')
    const input = document.querySelector('[data-role="cad3d-commandline"]')
    const history = root?.querySelector('[data-role="command-history"]')
    const shellElement = root?.querySelector('.bio-ui-command-dock')
    return {
      root: root !== null,
      businessClass: root?.classList.contains('bio-cmd-dock') === true,
      shell:
        shellElement !== null && input !== null && shellElement.contains(input),
      historyRole: history?.getAttribute('role') ?? null,
      historyLive: history?.getAttribute('aria-live') ?? null,
      inputRole: input?.getAttribute('role') ?? null,
      inputHeight: input?.getBoundingClientRect().height ?? 0,
      promptRows: document.querySelectorAll('[data-role="command-prompt"]').length,
      proposals: root?.querySelector('[data-role="command-proposals"]') !== null,
      proposalsTitle:
        root?.querySelector('.bio-cmd-dock-side-title')?.textContent?.trim() ?? '',
      vsplit: root?.querySelector('[data-role="command-vsplit"]') !== null,
      hintRole:
        document.querySelector('[data-role="command-input-hint"]')?.getAttribute('data-role') ??
        null,
      badge: document.querySelector('[data-role="command-badge"]') !== null,
      chipButtons: document.querySelectorAll('.bio-cmd-dock-chips .bio-cmd-dock-chip').length,
      listRole:
        document
          .querySelector('[data-role="cad3d-commandline-completion"]')
          ?.getAttribute('role') ?? null,
    }
  })
  expect(shell.root && shell.businessClass, '命令坞根仍是 .bio-cmd-dock[data-role=command-dock]')
  expect(shell.shell, '命令坞走 bio-ui CommandDock 壳（.bio-ui-command-dock）')
  expect(shell.historyRole === 'log', '历史区 role=log', String(shell.historyRole))
  expect(shell.historyLive === 'polite', '历史区 aria-live=polite', String(shell.historyLive))
  expect(shell.inputRole === 'combobox', '输入框是 combobox', String(shell.inputRole))
  expect(Math.abs(shell.inputHeight - 28) <= 0.6, '命令输入框仍是 28px（P285 口径）', String(shell.inputHeight))
  expect(shell.promptRows === 0, 'P302：输入框上方无 [data-role=command-prompt]', String(shell.promptRows))
  expect(shell.hintRole === 'command-input-hint', '说明行仍是 command-input-hint')
  expect(shell.proposals, '右侧执行器/提示栏 [data-role=command-proposals] 保留')
  expect(shell.proposalsTitle === '提示 / 选项', '侧栏标题保留「提示 / 选项」', shell.proposalsTitle)
  expect(shell.vsplit, '侧栏竖分隔条 [data-role=command-vsplit] 保留')
  expect(shell.badge, '运行中/错误徽标仍在输入行')
  expect(shell.chipButtons >= 3, '侧栏有可点击 chips', String(shell.chipButtons))
  expect(shell.listRole === 'listbox', '候选列表 role=listbox', String(shell.listRole))

  /* ───────── ④ 富候选 / 别名 / 选项 ───────── */
  note('── ④ 富候选 / 别名 / 选项 ──')
  await commandInput().fill('cp')
  await wait(200)
  expect((await completionList().isVisible()) === true, '输入 cp 边打边列候选')
  const cpRows = await candidateRows()
  expect(cpRows.length >= 1 && cpRows.length <= 8, '候选 1–8 条', String(cpRows.length))
  expect(cpRows[0]?.id === 'cad3d.cplane.status', '精确别名 cp 排第一', String(cpRows[0]?.id))
  expect(
    cpRows[0]?.text.includes('cp') &&
      cpRows[0]?.text.includes('cad3d.cplane.status') &&
      cpRows[0]?.text.includes('工作平面'),
    '富行显示别名 + 命令 id + 标题',
    cpRows[0]?.text,
  )
  expect(cpRows[0]?.alias === 'cp' && cpRows[0]?.value === 'cp', 'data-alias/data-value 是稳定别名')

  await commandInput().fill('oly')
  await wait(200)
  expect(
    (await candidateRows()).some((row) => row.id === 'cad3d.draw.polyline'),
    '包含匹配：oly → cad3d.draw.polyline',
  )
  await commandInput().fill('工作平面')
  await wait(200)
  expect(
    (await candidateRows()).some((row) => row.id === 'cad3d.cplane.status'),
    '标题仍可搜（壳不按 title 二次过滤）',
  )
  await commandInput().fill('zzz-没有这个命令')
  await wait(200)
  expect((await completionList().isVisible()) === false, '无匹配时候选列表收起')
  await clearInput()

  // Tab 回填稳定 value。
  await commandInput().fill('cp')
  await wait(200)
  await commandInput().press('Tab')
  await wait(200)
  expect((await commandInput().inputValue()) === 'cp', 'Tab 回填稳定别名', await commandInput().inputValue())
  await clearInput()

  /* ───────── ⑤ 执行 / 选项 / 选择阶段 ───────── */
  note('── ⑤ 执行 / 选项 / 选择阶段 ──')
  await typeCommand('cp')
  expect((await historyText()).includes('> cp'), '命令回显进历史区')
  expect((await historyText()).includes('工作平面：'), '命令结果进历史区')
  expect(
    (await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad3d').texts())).includes('cp'),
    'bio-command History 记录了提交的 cp',
  )

  await typeCommand('snap radius 12')
  expect((await historyText()).includes('捕捉半径：12 px'), '选项族 snap radius 12 执行并写结果')
  await typeCommand('?')
  expect((await historyText()).includes('命令（共'), '? 帮助列出全部命令')
  await typeCommand('zzz-not-a-command')
  expect((await historyText()).includes('未知命令'), '未知命令错误进历史区')
  await wait(900)
  expect((await badge().innerText()) === '错误', '错误徽标显示在命令标签', await badge().innerText())

  // 选择阶段（P242）：Enter 被会话接管、Esc 取消且零写入。
  const createdLine = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.create({
      kind: 'line',
      start: [-30, 20, 0],
      end: [-20, 20, 0],
    })
    return { ok: result?.ok === true }
  })
  expect(createdLine.ok, '创建一条直线（选择阶段夹具）')
  await page.evaluate(() => window.__cad3dGeo.selectMany([]))
  const beforeSessionCount = await objectCount()
  await typeCommand('div')
  const started = await waitUntil(async () => {
    const current = await commandSession()
    return current?.active === true ? current : null
  }, 'div 进入选择阶段（无预选）')
  expect(started.active === true, '选择阶段已激活（commandSession.active）')
  expect((await commandInput().isVisible()) === true, '选择阶段自动切到「命令」标签')
  expect(
    (await inputHint().innerText()).includes('请选择'),
    '选择阶段提示写进说明行',
    await inputHint().innerText(),
  )
  expect((await chips().count()) >= 2, '选择阶段带「完成 / 取消」chips', String(await chips().count()))
  await commandInput().click()
  await commandInput().press('Enter')
  await wait(500)
  expect((await commandSession())?.active === true, '空 Enter 被选择会话接管（未结束）')
  expect((await objectCount()) === beforeSessionCount, '选择阶段 Enter 零写入')
  await page.keyboard.press('Escape')
  await wait(500)
  expect((await commandSession())?.active !== true, 'Esc 取消选择阶段')
  expect((await objectCount()) === beforeSessionCount, '取消选择阶段零写入')
  expect((await historyText()).includes('已取消'), '取消写进命令历史')

  // 再进一次，点「取消」chip 退出（chips 走同一取消路径）。
  await typeCommand('div')
  await waitUntil(async () => (await commandSession())?.active === true, '再次进入选择阶段')
  const cancelChip = chips().filter({ hasText: '取消' }).first()
  expect((await cancelChip.count()) === 1, '选择阶段有「取消」chip')
  await cancelChip.click()
  await wait(500)
  expect((await commandSession())?.active !== true, '点「取消」chip 退出选择阶段')
  expect((await objectCount()) === beforeSessionCount, '点「取消」chip 零写入')

  /* ───────── ⑥ 历史回看 / 清屏 ───────── */
  note('── ⑥ 历史回看 / 清屏 ──')
  await clearInput()
  await commandInput().press('ArrowUp')
  await wait(150)
  expect((await commandInput().inputValue()).length > 0, '↑ 回看最近提交文本（cad3d History）')
  await clearInput()
  await commandInput().press('Control+l')
  await wait(300)
  expect((await page.locator('[data-role="command-message"]').count()) <= 2, 'Ctrl+L 后历史只剩提示行')
  expect((await historyText()).includes('已清空'), 'Ctrl+L 提示写进历史')
  expect(
    (await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad3d').texts())).length === 0,
    'Ctrl+L 同时清空 bio-command History',
  )
  expect(
    (await messages()).some((row) => row.text.includes('已清空')),
    'Ctrl+L 同步业务消息缓冲',
  )
  await clearInput()

  /* ───────── ⑦ chips / setPrompt / 侧栏调宽 ───────── */
  note('── ⑦ chips / setPrompt / 侧栏 ──')
  const defaultChipCount = await chips().count()
  expect(defaultChipCount >= 3, '默认提示/选项 chips 可点', String(defaultChipCount))
  await commandInput().click()
  await chips().first().click()
  await wait(200)
  expect((await commandInput().inputValue()).includes('?'), '点击 chip 写入输入框')
  await clearInput()

  await page.evaluate(() => {
    window.__cad3dGeo.commandLine.setPrompt({
      text: 'P344 预留：选择起点方式',
      options: [
        { label: '端点', value: 'end' },
        { label: '中点', value: 'mid' },
      ],
    })
  })
  await wait(250)
  expect(
    (await inputHint().innerText()).includes('P344 预留'),
    'setPrompt 改写输入框下方说明',
    await inputHint().innerText(),
  )
  expect((await chips().count()) === 2, 'setPrompt 选项成为可点击 chips')
  await chips().nth(1).click()
  await wait(200)
  expect((await commandInput().inputValue()).includes('mid'), '点击 P344 选项 chip 写入输入框')
  await page.evaluate(() => window.__cad3dGeo.commandLine.clearPrompt())
  await clearInput()
  await wait(200)
  expect((await chips().count()) === defaultChipCount, 'clearPrompt 恢复默认 chips')

  const beforeWidth = await page.evaluate(() => {
    const side = document.querySelector('[data-role="command-proposals"]')
    return side?.getBoundingClientRect().width ?? 0
  })
  const splitBox = await page.locator('[data-role="command-vsplit"]').boundingBox()
  if (splitBox !== null) {
    await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(splitBox.x - 60, splitBox.y + splitBox.height / 2, { steps: 6 })
    await page.mouse.up()
    await wait(300)
  }
  const afterWidth = await page.evaluate(() => {
    const side = document.querySelector('[data-role="command-proposals"]')
    return side?.getBoundingClientRect().width ?? 0
  })
  expect(afterWidth > beforeWidth + 20, '竖分隔条拖动把侧栏拉宽', `${beforeWidth}→${afterWidth}`)
  const dockState = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '{}'),
    DOCK_STORAGE_KEY,
  )
  expect(
    typeof dockState.widths?.command === 'number' && dockState.widths.command > 220,
    '侧栏宽度写进 dock 持久化（每标签宽度）',
    JSON.stringify(dockState.widths ?? {}),
  )
  await shot('p344-01-command-dock.png')

  /* ───────── ⑧ provider 生命周期 ───────── */
  note('── ⑧ provider 生命周期 ──')
  const lifecycle = await page.evaluate(async () => {
    const service = window.__bioCommands
    const offHeadless = service.registerProvider({
      id: 'p344.headless',
      label: '无界面',
      commands: () => [],
      historyContext: 'p344-headless',
    })
    const afterHeadless = document.querySelectorAll(
      '[data-role="dock-tab"][data-dock-tab="command"]',
    ).length
    const offDock = service.registerProvider({
      id: 'p344.dock',
      label: '有界面',
      commands: () => [],
      historyContext: 'p344-dock',
      dock: {
        tab: { title: '命令' },
        subscribe: () => () => {},
        initialPrompt: () => null,
      },
    })
    const afterDock = document.querySelectorAll(
      '[data-role="dock-tab"][data-dock-tab="command"]',
    ).length
    offDock()
    offHeadless()
    return {
      afterHeadless,
      afterDock,
      afterAll: document.querySelectorAll(
        '[data-role="dock-tab"][data-dock-tab="command"]',
      ).length,
      providers: service.providers().map((provider) => provider.id),
    }
  })
  expect(lifecycle.afterHeadless === 1, '无 dock 的 provider 不新增空标签', String(lifecycle.afterHeadless))
  expect(lifecycle.afterDock === 1, '第二个 dock provider 不产生重复命令标签', String(lifecycle.afterDock))
  expect(lifecycle.afterAll === 1, '临时 provider 注销后原命令标签仍在', String(lifecycle.afterAll))
  expect(lifecycle.providers.includes('bio-plugin-cad3d'), '3D provider 未被临时注册影响', lifecycle.providers.join(','))

  /* ───────── ⑨ 稳定性 / 截图 ───────── */
  note('── ⑨ 稳定性 / 截图 ──')
  await typeCommand('cp')
  await shot('p344-02-history.png')
  await commandInput().fill('cp')
  await wait(250)
  await shot('p344-03-rich-candidates.png')
  await clearInput()
  await shot('p344-04-dock-final.png')

  await wait(400)
  const unexpectedConsole = consoleErrors.filter(
    (text) => !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.slice(0, 2).join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))

  const failed = checks.filter((check) => check.pass !== true)
  note('')
  note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
  if (failed.length > 0) {
    for (const check of failed) note(`FAIL ${check.label}${check.detail === '' ? '' : `：${check.detail}`}`)
    fatal = `${failed.length} 条断言失败`
  }
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error)
  note(`FATAL ${fatal}`)
  try {
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p344-fatal.png') })
  } catch {
    // 截图失败不覆盖原始错误。
  }
} finally {
  try {
    if (browser !== null) await browser.close()
  } catch {
    // 浏览器已退出。
  }
  if (server !== null) {
    server.child.kill('SIGTERM')
    await wait(500)
    try {
      server.child.kill('SIGKILL')
    } catch {
      // 已退出。
    }
  }
  note('')
  note(fatal === null ? '结果：PASS' : `结果：FAIL（${fatal.split('\n')[0]}）`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  console.log(`日志：${LOG_PATH}`)
  if (fatal !== null) process.exitCode = 1
}
