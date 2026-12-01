/**
 * P328 真机验收：CAD3D 命令坞迁移到 `bio-ui CommandDock` 壳（富候选）。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p328-acceptance.mjs
 *
 * 自起演示服务（端口 5293，隔离 /tmp/p328-*，BIO_PROFILE=arch-scheme）。
 *
 * 覆盖：
 *  ① 壳结构：`[data-role="command-dock"]` 里的 `.bio-ui-command-dock`、
 *     历史 role=log、输入框 28px、P302 不再有上方提示/选项行、
 *     右侧 `command-proposals` 与 `command-vsplit`、运行中/错误徽标；
 *  ② 富候选：别名 + 命令 id + 标题三段的候选行（`data-command-id` /
 *     `data-alias` / `data-value`），按 value/label/aliases 过滤、标题仍可搜；
 *  ③ 键盘：Tab 回填稳定值、↑↓/Home/End + aria-activedescendant、
 *     Enter「提示态提交文本 / 选择态执行候选」、Esc 先收列表；
 *  ④ 选择：点击候选即执行（旧行为）；选择阶段（P242）的提示/chips/Esc/
 *     取消零写入仍走同一 dock；
 *  ⑤ 历史：回显/结果/错误、? 帮助、空格重复、↑ 回看、Ctrl+L 清屏；
 *  ⑥ 侧栏：chips 可点击写入输入框、setPrompt/clearPrompt、竖分隔条调宽；
 *  ⑦ 命令执行语义：session.create → u（undo）→ r（redo）仍由命令层负责；
 *     0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p328-01..04。
 *
 * 断言 ≥40；日志写 p328-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P328_PORT ?? 5293)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DATA_DIR = '/tmp/p328-arch-data'
const WORKSPACE_DIR = '/tmp/p328-arch-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p328-verify-log.txt')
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

async function requestJson(path, init) {
  const response = await fetch(`${BASE}${path.replace(/^\//, '')}`, init)
  return { status: response.status, text: await response.text() }
}

async function fetchText(path) {
  const response = await fetch(`${BASE}${String(path).replace(/^\//, '')}`)
  return response.ok ? response.text() : ''
}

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
      // 端口尚未监听。
    }
    await wait(500)
  }
  return null
}

let browser = null
let page = null
let server = null
let fatal = null
const nativeDialogs = []

try {
  rmSync(DATA_DIR, { recursive: true, force: true })
  rmSync(WORKSPACE_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  mkdirSync(WORKSPACE_DIR, { recursive: true })
  server = startServer()
  note(`演示服务 PID=${server.child.pid}（端口 ${PORT}，数据 ${DATA_DIR}）`)
  const ready = await waitForServer()
  if (ready === null) throw new Error('演示服务未就绪')
  expect(true, '演示服务就绪（arch-scheme）')

  // 服务端托管的是 packages/bio-ui/dist：没重新 build 会拿到旧壳。
  const dockBundle = await fetchText('/vendor/bio-ui/command-dock.js')
  if (!dockBundle.includes('bio-ui-command-option-label')) {
    throw new Error(
      'bio-ui 构建产物过旧（缺少 P328 富候选）：请先运行 `pnpm run build`。',
    )
  }
  expect(true, 'bio-ui dist 含 P328 富候选渲染')

  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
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

  /* ───────── 工具函数 ───────── */
  const commandTab = () => page.locator('[data-role="dock-tab"][data-dock-tab="command"]')
  const commandInput = () => page.locator('[data-role="cad3d-commandline"]')
  const badge = () => page.locator('[data-role="dock-badge"][data-dock-tab="command"]')
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const candidates = () => page.locator('[data-role="cad3d-commandline-choice"]')
  const completionList = () =>
    page.locator('[data-role="cad3d-commandline-completion"]')
  const chips = () => page.locator('[data-role="command-chip"]')
  const inputHint = () => page.locator('[data-role="command-input-hint"]')
  const messages = () => page.evaluate(() => window.__cad3dGeo.commandLine.messages())
  const objectCount = () =>
    page.evaluate(() => window.__cad3dGeo.state().document.objects.length)
  const commandSession = () => page.evaluate(() => window.__cad3dGeo.commandSession())
  const clearSelection = () => page.evaluate(() => window.__cad3dGeo.selectMany([]))
  const openCommand = async () => {
    if ((await commandInput().isVisible()) !== true) {
      await commandTab().click()
      await wait(300)
    }
  }
  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  const typeCommand = async (text) => {
    await openCommand()
    await commandInput().click()
    await commandInput().fill(text)
    await commandInput().press('Enter')
    await wait(320)
  }
  const clearInput = async () => {
    await commandInput().click()
    await commandInput().fill('')
    await wait(80)
  }
  const candidateIds = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-role="cad3d-commandline-choice"]')].map((row) => ({
        id: row.getAttribute('data-command-id'),
        alias: row.getAttribute('data-alias'),
        value: row.getAttribute('data-value'),
        text: row.innerText.replace(/\s+/g, ' ').trim(),
      })),
    )

  /* ───────── ① 壳结构 ───────── */
  note('── ① 壳结构 ──')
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
        shellElement !== null &&
        shellElement !== undefined &&
        input !== null &&
        shellElement.contains(input),
      inputHeight: input?.getBoundingClientRect().height ?? 0,
      inputRole: input?.getAttribute('role') ?? null,
      historyRole: history?.getAttribute('role') ?? null,
      historyLive: history?.getAttribute('aria-live') ?? null,
      ariaExpanded: input?.getAttribute('aria-expanded') ?? null,
      promptRows: document.querySelectorAll('[data-role="command-prompt"]').length,
      legacyPromptRows: document.querySelectorAll('.bio-cmd-dock-prompt').length,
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
  expect(shell.inputRole === 'combobox', '输入框是 combobox（补全由壳声明）', String(shell.inputRole))
  expect(shell.ariaExpanded === 'false', '补全初始收起（aria-expanded=false）')
  expect(Math.abs(shell.inputHeight - 28) <= 0.6, '命令输入框仍是 28px（P285 口径）', String(shell.inputHeight))
  expect(shell.promptRows === 0, 'P302：输入框上方不再有 [data-role=command-prompt]', String(shell.promptRows))
  expect(shell.legacyPromptRows === 0, 'P302：没有 .bio-cmd-dock-prompt', String(shell.legacyPromptRows))
  expect(shell.hintRole === 'command-input-hint', '输入框下方说明行仍是 command-input-hint')
  expect(shell.proposals, '右侧执行器/提示栏 [data-role=command-proposals] 保留')
  expect(shell.proposalsTitle === '提示 / 选项', '侧栏标题保留「提示 / 选项」', shell.proposalsTitle)
  expect(shell.vsplit, '侧栏竖分隔条 [data-role=command-vsplit] 保留')
  expect(shell.badge, '运行中/错误徽标仍在输入行')
  expect(shell.chipButtons >= 3, '侧栏有可点击 chips', String(shell.chipButtons))
  expect(shell.listRole === 'listbox', '候选列表 role=listbox', String(shell.listRole))

  /* ───────── ② 富候选：显示 / 过滤 ───────── */
  note('── ② 富候选 ──')
  await typeCommand('cp')
  await commandInput().fill('cp')
  await wait(200)
  expect((await completionList().isVisible()) === true, '输入 cp 弹出候选列表（边打边列）')
  const cpRows = await candidateIds()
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
  const richSpans = await page.evaluate(() => {
    const row = document.querySelector('[data-role="cad3d-commandline-choice"]')
    return {
      label: row?.querySelector('.bio-ui-command-option-label')?.textContent ?? '',
      aliases: row?.querySelector('.bio-ui-command-option-aliases')?.textContent ?? '',
      id: row?.querySelector('.bio-ui-command-option-id')?.textContent ?? '',
      title: row?.querySelector('.bio-ui-command-option-title')?.textContent ?? '',
      icon: row?.querySelector('.bio-ui-command-option-icon') !== null,
    }
  })
  expect(richSpans.label === 'cp', '富行主标签 slot', richSpans.label)
  expect(richSpans.aliases.includes('cplane'), '富行别名段（同命令其它别名）', richSpans.aliases)
  expect(richSpans.id === 'cad3d.cplane.status', '富行命令 id 段', richSpans.id)
  expect(richSpans.title.includes('工作平面'), '富行标题段', richSpans.title)
  expect(richSpans.icon, '富行图标 slot 存在（本轮无图标数据，留空槽位）')

  await commandInput().fill('oly')
  await wait(200)
  const olyRows = await candidateIds()
  expect(
    olyRows.some((row) => row.id === 'cad3d.draw.polyline'),
    '包含匹配：oly → cad3d.draw.polyline',
    JSON.stringify(olyRows.map((row) => row.id).slice(0, 4)),
  )
  await commandInput().fill('cplane')
  await wait(200)
  const cplaneRows = await candidateIds()
  expect(
    cplaneRows[0]?.id === 'cad3d.cplane.status',
    '别名匹配：cplane → 工作平面命令排第一',
    String(cplaneRows[0]?.id),
  )
  await commandInput().fill('工作平面')
  await wait(200)
  const titleRows = await candidateIds()
  expect(
    titleRows.some((row) => row.id === 'cad3d.cplane.status'),
    '标题仍可搜（壳不按 title 二次过滤掉排序器给出的行）',
    JSON.stringify(titleRows.map((row) => row.id).slice(0, 4)),
  )
  await commandInput().fill('zzz-没有这个命令')
  await wait(200)
  expect((await completionList().isVisible()) === false, '无匹配时候选列表收起')
  expect((await candidates().count()) === 0, '无匹配时候选行为 0')
  await clearInput()

  /* ───────── ③ 键盘 ───────── */
  note('── ③ 键盘 ──')
  await commandInput().fill('cp')
  await wait(200)
  const optionIds = await page.evaluate(() =>
    [...document.querySelectorAll('[data-role="cad3d-commandline-choice"]')].map((row) => row.id),
  )
  await commandInput().press('ArrowDown')
  await wait(120)
  const downActive = await page.evaluate(() => ({
    activeDescendant: document
      .querySelector('[data-role="cad3d-commandline"]')
      ?.getAttribute('aria-activedescendant'),
    selected: [...document.querySelectorAll('[data-role="cad3d-commandline-choice"]')]
      .filter((row) => row.getAttribute('aria-selected') === 'true')
      .map((row) => row.id),
  }))
  expect(
    downActive.activeDescendant === optionIds[1] && downActive.selected[0] === optionIds[1],
    '↓ 移动活动项并同步 aria-activedescendant',
    JSON.stringify(downActive),
  )
  await commandInput().press('End')
  await wait(120)
  const endActive = await page.evaluate(() =>
    document.querySelector('[data-role="cad3d-commandline"]')?.getAttribute('aria-activedescendant'),
  )
  expect(endActive === optionIds.at(-1), 'End 跳到最后一个候选', String(endActive))
  await commandInput().press('Home')
  await wait(120)
  const homeActive = await page.evaluate(() =>
    document.querySelector('[data-role="cad3d-commandline"]')?.getAttribute('aria-activedescendant'),
  )
  expect(homeActive === optionIds[0], 'Home 回到第一个候选', String(homeActive))
  await commandInput().press('ArrowDown')
  await wait(120)
  await commandInput().press('Tab')
  await wait(200)
  const tabbed = {
    value: await commandInput().inputValue(),
    expanded: await commandInput().getAttribute('aria-expanded'),
  }
  expect(
    tabbed.value === cpRows[1]?.value || tabbed.value === cpRows[1]?.alias,
    'Tab 回填稳定 value（不是命令 id/标题）',
    `${tabbed.value} vs ${cpRows[1]?.value}`,
  )
  expect(tabbed.expanded === 'false', 'Tab 回填后候选收起')
  await clearInput()

  // 提示态列表（边打边列、未移动）按 Enter = 提交当前文本，不选候选。
  await commandInput().fill('cp')
  await wait(200)
  const beforeHintEnter = (await messages()).length
  await commandInput().press('Enter')
  await wait(600)
  const afterHintEnter = await messages()
  expect(
    afterHintEnter.length > beforeHintEnter &&
      afterHintEnter.at(-2)?.text === 'cp' &&
      afterHintEnter.at(-2)?.kind === 'echo',
    '边打边列时 Enter 提交当前文本（回显 > cp）',
    JSON.stringify(afterHintEnter.slice(-2).map((row) => `${row.kind}:${row.text}`)),
  )
  expect(
    afterHintEnter.some((row) => typeof row.text === 'string' && row.text.includes('工作平面：')),
    '提交文本后命令真的执行（cp 结果进历史）',
  )

  // 移动过活动项后 Enter = 选中候选并执行（旧点击语义）。
  await commandInput().fill('cp')
  await wait(200)
  const secondId = (await candidateIds())[1]
  await commandInput().press('ArrowDown')
  await wait(120)
  await commandInput().press('Enter')
  await wait(700)
  const afterChoose = await messages()
  expect(
    afterChoose
      .slice(-3)
      .some((row) => row.kind === 'echo' && row.text === secondId?.value),
    '↑/↓ 选中后 Enter 执行该候选（回显候选别名）',
    JSON.stringify(afterChoose.slice(-3).map((row) => `${row.kind}:${row.text}`)),
  )

  // Esc 先收候选列表，不取消输入。
  await commandInput().fill('cp')
  await wait(200)
  expect((await completionList().isVisible()) === true, 'Esc 用例：候选列表已打开')
  await commandInput().press('Escape')
  await wait(200)
  expect((await completionList().isVisible()) === false, 'Esc 只收起候选列表')
  expect((await commandInput().inputValue()) === 'cp', 'Esc 收列表不丢输入')
  await commandInput().press('Escape')
  await wait(200)
  expect((await commandInput().inputValue()) === '', '第二次 Esc 清空输入')

  // 鼠标点击候选即执行（P235 旧行为，onPick 保留）。
  await commandInput().fill('cp')
  await wait(200)
  const beforeClick = (await messages()).length
  await candidates().first().click()
  await wait(700)
  const afterClick = await messages()
  expect(
    afterClick.length >= beforeClick + 2 &&
      afterClick.some(
        (row) => row.kind === 'result' && typeof row.text === 'string' && row.text.includes('工作平面：'),
      ),
    '鼠标点击候选立即执行并写结果',
    JSON.stringify(afterClick.slice(-3).map((row) => `${row.kind}:${row.text}`)),
  )
  await clearInput()

  /* ───────── ④ 历史 / 执行 / 徽标 ───────── */
  note('── ④ 历史 / 执行 / 徽标 ──')
  expect((await historyText()).includes('> cp'), '命令回显进历史区')
  await typeCommand('?')
  expect((await historyText()).includes('命令（共'), '? 帮助列出全部命令')
  await typeCommand('zzz-not-a-command')
  expect((await historyText()).includes('未知命令'), '未知命令错误进历史区')
  await wait(900)
  expect((await badge().innerText()) === '错误', '错误徽标显示在命令标签')

  const beforeUndo = await objectCount()
  const created = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.create({
      kind: 'point',
      point: [0, 40, 0],
    })
    return { ok: result?.ok === true, id: result?.id ?? null }
  })
  expect(created.ok, 'session.create 创建一个点（夹具）')
  const afterCreate = await objectCount()
  expect(afterCreate === beforeUndo + 1, '创建后对象数 +1', `${beforeUndo}→${afterCreate}`)
  await typeCommand('u')
  await waitUntil(
    async () => (await objectCount()) === beforeUndo,
    '命令 u 撤销一条写入',
  )
  expect((await objectCount()) === beforeUndo, '命令 u 撤销一条写入', String(await objectCount()))
  await typeCommand('r')
  await waitUntil(
    async () => (await objectCount()) === afterCreate,
    '命令 r 重做一条写入',
  )
  expect((await objectCount()) === afterCreate, '命令 r 重做一条写入', String(await objectCount()))

  // 空格重复上一命令（空输入）。
  await openCommand()
  await commandInput().click()
  const beforeRepeat = (await messages()).length
  await commandInput().press(' ')
  await wait(800)
  expect((await messages()).length > beforeRepeat, '空输入 Space 重复上一命令（历史新增）')

  // ↑ 回看历史（只回看 echo）。
  await clearInput()
  await commandInput().press('ArrowUp')
  await wait(150)
  expect((await commandInput().inputValue()).length > 0, '↑ 回看历史命令')
  await clearInput()

  // Ctrl+L 清屏：壳清历史 + 业务缓冲同步。
  await commandInput().press('Control+l')
  await wait(300)
  expect((await page.locator('[data-role="command-message"]').count()) <= 2, 'Ctrl+L 后历史只剩提示行')
  expect((await historyText()).includes('已清空'), 'Ctrl+L 提示写进历史')
  expect((await messages()).some((row) => row.text.includes('已清空')), 'Ctrl+L 同步业务消息缓冲')

  /* ───────── ⑤ chips / setPrompt / 侧栏调宽 ───────── */
  note('── ⑤ chips / setPrompt / 侧栏 ──')
  const defaultChipCount = await chips().count()
  expect(defaultChipCount >= 3, '默认提示/选项 chips 可点', String(defaultChipCount))
  await commandInput().click()
  await chips().first().click()
  await wait(200)
  expect((await commandInput().inputValue()).includes('?'), '点击 chip 写入输入框')
  await clearInput()

  await page.evaluate(() => {
    window.__cad3dGeo.commandLine.setPrompt({
      text: 'P328 预留：选择起点方式',
      options: [
        { label: '端点', value: 'end' },
        { label: '中点', value: 'mid' },
      ],
    })
  })
  await wait(250)
  expect(
    (await inputHint().innerText()).includes('P328 预留'),
    'setPrompt 改写输入框下方说明（壳渲染提示文本）',
    await inputHint().innerText(),
  )
  expect((await chips().count()) === 2, 'setPrompt 选项成为可点击 chips')
  await chips().nth(1).click()
  await wait(200)
  expect((await commandInput().inputValue()).includes('mid'), '点击 P328 选项 chip 写入输入框')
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
  const dockState = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}'), DOCK_STORAGE_KEY)
  expect(
    typeof dockState.widths?.command === 'number' && dockState.widths.command > 220,
    '侧栏宽度写进 dock 持久化（每标签宽度）',
    JSON.stringify(dockState.widths ?? {}),
  )
  await shot('p328-01-command-dock.png')

  /* ───────── ⑥ 选择阶段（P242）与零写入 ───────── */
  note('── ⑥ 选择阶段 ──')
  const createdLine = await page.evaluate(async () => {
    const result = await window.__cad3dGeo.session.create({
      kind: 'line',
      start: [-30, 20, 0],
      end: [-20, 20, 0],
    })
    return { ok: result?.ok === true }
  })
  expect(createdLine.ok, '创建一条直线（选择阶段夹具）')
  await clearSelection()
  const beforeSessionDepth = (await messages()).length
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
    '选择阶段提示写进输入框下方说明',
    await inputHint().innerText(),
  )
  expect((await chips().count()) >= 2, '选择阶段带「完成 / 取消」chips', String(await chips().count()))
  // 空 Enter：选择会话接管（不是"重复上一命令"），零写入并保持会话。
  await commandInput().click()
  await commandInput().press('Enter')
  await wait(500)
  expect((await commandSession())?.active === true, '空 Enter 被选择会话接管（未结束）')
  expect((await objectCount()) === beforeSessionCount, '选择阶段 Enter 零写入')
  expect((await messages()).length > beforeSessionDepth, '选择阶段 Enter 在历史留下记录')
  // Esc：取消选择阶段，恢复并零写入。
  await page.keyboard.press('Escape')
  await wait(500)
  expect((await commandSession())?.active !== true, 'Esc 取消选择阶段')
  expect((await objectCount()) === beforeSessionCount, '取消选择阶段零写入（对象数不变）')
  expect((await historyText()).includes('已取消'), '取消写进命令历史')

  // 再进一次，点「取消 Esc」chip 退出（chips 走同一取消路径）。
  await typeCommand('div')
  await waitUntil(async () => (await commandSession())?.active === true, '再次进入选择阶段')
  const cancelChip = chips().filter({ hasText: '取消' }).first()
  expect((await cancelChip.count()) === 1, '选择阶段有「取消」chip')
  await cancelChip.click()
  await wait(500)
  expect((await commandSession())?.active !== true, '点「取消」chip 退出选择阶段')
  expect((await objectCount()) === beforeSessionCount, '点「取消」chip 零写入')

  /* ───────── ⑦ 提示态与历史截图、收尾 ───────── */
  note('── ⑦ 收尾 ──')
  await clearSelection()
  await typeCommand('cp')
  await shot('p328-02-history.png')
  await commandInput().fill('cp')
  await wait(250)
  await shot('p328-03-rich-candidates.png')
  await clearInput()
  await shot('p328-04-dock-final.png')

  const unexpectedConsole = consoleErrors.filter(
    (text) =>
      !/Failed to load resource.*(503|409)/i.test(text) && !/status of (503|409)/i.test(text),
  )
  expect(pageErrors.length === 0, '0 pageerror', pageErrors.join(' | '))
  expect(unexpectedConsole.length === 0, '0 非预期 console error', unexpectedConsole.join(' | '))
  expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(' | '))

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
    if (page !== null) await page.screenshot({ path: resolve(SCREENSHOT_DIR, 'p328-fatal.png') })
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
