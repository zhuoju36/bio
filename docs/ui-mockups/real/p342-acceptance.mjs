/**
 * P342 真机验收：命令运行时 Phase 2 —— 二维试点接入 `bio-command` 与薄插件。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p342-acceptance.mjs
 *
 * 自起演示服务（端口 5342，隔离 /tmp/p342-*，BIO_PROFILE=cad-only）。
 *
 * 覆盖：
 *  ① 装配：cad-only = 命令运行时 + CAD + AI；`window.__bioCommands` 可用，
 *     `bio.command.dock` 能力已声明，CAD provider 已注册（historyContext=cad2d）；
 *  ② 标签所有权：「命令」标签由 `bio-plugin-command` 注册（id/key 正确），
 *     CAD 不再注册自己的命令标签，同一 dock 里 `command` key 只有一条；
 *  ③ 定位器/类名：`cad-command-dock|history|prompt|input`、`.bio-cad-cmd`、
 *     `.bio-cad-cmd-entry` 与 CommandDock 壳（`.bio-ui-command-dock`）并存；
 *  ④ 执行/取消/坐标：line → 指定起点 → 0,0 → 指定下一点 → @1200,0 落一条线；
 *     Esc 取消、chips「完成/取消」可点且不写实体；
 *  ⑤ 补全：`li` + Tab 唯一候选回填 `line`；`l` + Tab 打开多候选列表；
 *  ⑥ 历史：视口事件写进展示历史（echo/error 类名保留）；↑ 回看用
 *     `bio-command` History（最近提交文本）；Ctrl+L 同时清展示历史与库历史；
 *  ⑦ 生命周期：临时 provider（无 dock / 有 dock）不会造成第二条「命令」标签；
 *  ⑧ 0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 p342-01..03。
 *
 * 断言 ≥35；日志写 p342-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P342_PORT ?? 5342)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const DATA_DIR = '/tmp/p342-command-data'
const WORKSPACE_DIR = '/tmp/p342-command-workspace'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p342-verify-log.txt')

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
  return new Promise((resolveDone) => {
    proc.once('exit', () => resolveDone())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5000).unref?.()
  })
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
    const nativeDialogs = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      // cad-only 仍会探测一次 /api/struct/state 并拿到 503（P318 起既有行为，
      // struct 插件故意不装配）。浏览器把它记成一条资源错误，与命令坞无关。
      if (/Failed to load resource: the server responded with a status of 503/.test(message.text())) {
        return
      }
      consoleErrors.push(message.text())
    })
    page.on('dialog', async (dialog) => {
      nativeDialogs.push(dialog.type())
      await dialog.dismiss()
    })

    await page.goto(BASE, { waitUntil: 'domcontentloaded' })
    await waitUntil(async () => (await page.locator('.bio-shell-ribbon-tab').count()) > 0, '功能区装配')
    await waitUntil(
      async () =>
        (await page.evaluate(() => window.__draftViewportApi?.commandState?.()?.drawingLoaded)) === true,
      '图纸装载',
      60000,
    )
    await wait(600)

    /* ── ① 装配 ─────────────────────────────────────────── */
    const profile = await (await fetch(`${BASE}api/profile`)).json()
    expect(profile?.profile?.id === 'cad-only', '服务端 profile = cad-only', String(profile?.profile?.id))
    const applied = Array.isArray(profile?.plugins) ? profile.plugins.map(String) : []
    expect(applied.includes('bio-plugin-command'), 'cad-only 装配命令运行时插件', applied.join(','))
    expect(applied.includes('bio-plugin-cad'), 'cad-only 仍装配 CAD 插件', applied.join(','))

    const runtime = await page.evaluate(() => {
      const service = window.__bioCommands
      if (service === null || typeof service !== 'object') return null
      return {
        capabilities: service.capabilities?.() ?? [],
        providers: (service.providers?.() ?? []).map((provider) => provider.id),
        historyContext: service.history?.('bio-plugin-cad')?.context ?? '',
      }
    })
    expect(runtime !== null, '宿主暴露 window.__bioCommands 命令服务')
    expect(
      runtime?.capabilities.includes('bio.command.dock') === true,
      '客户端 apply 已声明 bio.command.dock 能力',
      JSON.stringify(runtime?.capabilities),
    )
    expect(
      JSON.stringify(runtime?.providers) === JSON.stringify(['bio-plugin-cad']),
      'CAD provider 已注册到命令服务',
      JSON.stringify(runtime?.providers),
    )
    expect(runtime?.historyContext === 'cad2d', '2D 历史 context = cad2d', String(runtime?.historyContext))

    /* ── ② 标签所有权 ──────────────────────────────────── */
    const tabState = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('[data-role="dock-tab"]')]
      const commandTabs = tabs.filter((node) => node.textContent?.trim().includes('命令'))
      return {
        titles: tabs.map((node) => node.textContent?.trim() ?? ''),
        commandCount: commandTabs.length,
        commandIds: commandTabs.map((node) => node.dataset.dockId ?? ''),
        commandKeys: commandTabs.map((node) => node.dataset.dockTab ?? ''),
        cadTabIds: tabs
          .map((node) => node.dataset.dockId ?? '')
          .filter((id) => id.startsWith('bio-plugin-cad.')),
        keyCount: document.querySelectorAll('[data-role="dock-tab"][data-dock-tab="command"]').length,
      }
    })
    expect(tabState.commandCount === 1, '底部 dock 只有一条「命令」标签', String(tabState.commandCount))
    expect(tabState.commandIds[0] === 'bio-plugin-command.command', '命令标签 id 属于薄插件', String(tabState.commandIds[0]))
    expect(tabState.commandKeys[0] === 'command', '命令标签 key = command', String(tabState.commandKeys[0]))
    expect(tabState.cadTabIds.length === 0, 'CAD 不再注册自己的命令标签', tabState.cadTabIds.join(','))
    expect(tabState.keyCount === 1, 'dock 里 command key 不重复', String(tabState.keyCount))
    expect(tabState.titles.some((title) => title.includes('AI')), '命令标签仍与 AI 标签平行', tabState.titles.join('/'))

    /* ── ③ 定位器 / 类名 ───────────────────────────────── */
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('[data-role="dock-tab"]')].find((node) =>
        node.textContent?.trim().includes('命令'),
      )
      tab?.click()
    })
    await wait(200)
    const shell = await page.evaluate(() => {
      const dock = document.querySelector('[data-role="cad-command-dock"]')
      const input = document.querySelector('[data-role="cad-command-input"]')
      return {
        dock: dock !== null,
        primitive: dock?.classList.contains('bio-ui-command-dock') === true,
        legacyClass: dock?.classList.contains('bio-cad-cmd') === true,
        input: input !== null,
        history: dock?.querySelector('.bio-ui-command-history') !== null,
        historyRole: dock?.querySelector('.bio-ui-command-history')?.getAttribute('role') ?? '',
        promptRole: dock?.querySelector('[data-role="cad-command-prompt"]') !== null,
        entryClass: dock?.querySelector('.bio-cad-cmd-entry') !== null,
      }
    })
    expect(shell.dock, '存在 data-role=cad-command-dock')
    expect(shell.primitive, '命令坞走 CommandDock 壳（.bio-ui-command-dock）')
    expect(shell.legacyClass, '保留业务根类名 .bio-cad-cmd')
    expect(shell.input, '输入框保留 data-role=cad-command-input')
    expect(shell.history && shell.historyRole === 'log', '历史区 role=log')
    expect(shell.promptRole, '提示区保留 data-role=cad-command-prompt')

    const typeCommand = async (text) => {
      const input = page.locator('[data-role="cad-command-input"]').first()
      await input.fill(text)
      await input.press('Enter')
      await wait(220)
    }

    /* ── ④ 补全 ─────────────────────────────────────────── */
    const input = page.locator('[data-role="cad-command-input"]').first()
    await input.fill('li')
    await input.press('Tab')
    await wait(150)
    expect((await input.inputValue()) === 'line', '唯一候选 Tab 直接回填 line', await input.inputValue())

    await input.fill('l')
    await input.press('Tab')
    await wait(200)
    const completion = await page.evaluate(() => {
      const list = document.querySelector('.bio-ui-command-completion')
      return {
        open: list !== null && list.hidden !== true,
        options: list?.querySelectorAll('.bio-ui-command-option').length ?? 0,
      }
    })
    expect(completion.open, '多候选 Tab 打开补全列表')
    expect(completion.options >= 2, '补全列表列出多个别名候选', String(completion.options))
    await page.keyboard.press('Escape')
    await wait(150)

    /* ── ⑤ 执行 / 坐标 / 提示 ───────────────────────────── */
    const beforeEntities = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    await typeCommand('line')
    const linePrompt = await page.evaluate(() => {
      const row = document.querySelector('[data-role="cad-command-prompt"]')
      return { hidden: row?.hidden ?? true, text: row?.textContent?.trim() ?? '' }
    })
    expect(linePrompt.hidden === false, 'line 命令提示行显示')
    expect(/指定起点/u.test(linePrompt.text), '提示「指定起点」', linePrompt.text)
    const chips = await page.locator('.bio-cad-cmd .bio-ui-command-chip').count()
    expect(chips === 2, '提示行带「完成 / 取消」两个 chips', String(chips))

    await typeCommand('0,0')
    const secondPrompt = await page.evaluate(
      () => document.querySelector('[data-role="cad-command-prompt"]')?.textContent?.trim() ?? '',
    )
    expect(/指定下一点/u.test(secondPrompt), '坐标输入推进到「指定下一点」', secondPrompt)

    await typeCommand('@1200,0')
    const afterEntities = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    expect(afterEntities === beforeEntities + 1, '相对坐标逐步输入落成一条线', `${beforeEntities} → ${afterEntities}`)

    const historyText = await page.evaluate(() =>
      [...document.querySelectorAll('.bio-cad-cmd-entry')].map((node) => node.textContent).join(' | '),
    )
    expect(/命令: (直线|线段)/u.test(historyText), '执行回显进入展示历史', historyText.slice(0, 120))
    expect(
      (await page.locator('.bio-cad-cmd-entry').count()) >= 2,
      '历史行保留 .bio-cad-cmd-entry 类名',
      String(await page.locator('.bio-cad-cmd-entry').count()),
    )

    await typeCommand('not-a-command')
    const errorState = await page.evaluate(() => ({
      text: [...document.querySelectorAll('.bio-cad-cmd-entry')].map((node) => node.textContent).join(' | '),
      errors: [...document.querySelectorAll('.bio-cad-cmd-entry.is-error')].map((node) => node.textContent),
    }))
    expect(/未知命令/u.test(errorState.text), '未知命令写进历史', errorState.text.slice(-120))
    expect(errorState.errors.some((text) => text.includes('未知命令')), '未知命令使用错误类名', errorState.errors.join(' | '))

    await page.keyboard.press('Escape')
    await wait(250)
    expect(
      (await page.evaluate(() => document.querySelector('[data-role="cad-command-prompt"]')?.hidden)) === true,
      'Esc 取消后提示行收起',
    )

    const sessionState = await page.evaluate(() => window.__bioCommands.session('bio-plugin-cad').state)
    expect(sessionState === 'idle', '命令服务会话记录在结束后回到 idle', String(sessionState))
    const historyTexts = await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad').texts())
    expect(historyTexts.includes('line'), 'bio-command History 记录了提交的 line', JSON.stringify(historyTexts))
    expect(historyTexts.includes('@1200,0'), 'bio-command History 记录了坐标输入', JSON.stringify(historyTexts))

    /* ── ⑥ 历史回看 / 清屏 ──────────────────────────────── */
    await input.click()
    await page.keyboard.press('ArrowUp')
    await wait(150)
    expect(
      (await input.inputValue()) === 'not-a-command',
      '↑ 回看最近提交文本（bio-command History）',
      await input.inputValue(),
    )
    await page.keyboard.press('Control+l')
    await wait(200)
    expect((await page.locator('.bio-cad-cmd-entry').count()) === 0, 'Ctrl+L 清空展示历史')
    expect(
      (await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad').texts())).length === 0,
      'Ctrl+L 同时清空 bio-command History',
    )
    await page.keyboard.press('Escape')
    await wait(150)

    /* ── ⑦ 视口键入自动切标签 ───────────────────────────── */
    await page.locator('canvas').first().click({ position: { x: 420, y: 300 } })
    await page.keyboard.type('c')
    await wait(300)
    const typing = await page.evaluate(() => ({
      active: [...document.querySelectorAll('[data-role="dock-tab"]')]
        .find((node) => node.className.includes('active'))
        ?.textContent?.trim(),
      value: document.querySelector('[data-role="cad-command-input"]')?.value ?? '',
    }))
    expect(typing.active?.includes('命令') === true, '视口敲普通字符自动切到命令标签', String(typing.active))
    expect(typing.value === 'c', '敲下的字符写入命令输入框', typing.value)
    await page.keyboard.press('Escape')
    await wait(150)

    /* ── ⑧ 取消 chip ────────────────────────────────────── */
    const beforeCancel = await page.evaluate(() => window.__draftViewportApi.editor.entities.length)
    await typeCommand('line')
    await page.locator('.bio-cad-cmd .bio-ui-command-chip', { hasText: '取消' }).first().click()
    await wait(250)
    expect(
      (await page.evaluate(() => document.querySelector('[data-role="cad-command-prompt"]')?.hidden)) === true,
      '点「取消」chip 收起提示',
    )
    expect(
      (await page.evaluate(() => window.__draftViewportApi.editor.entities.length)) === beforeCancel,
      '取消 chip 不写实体',
    )

    /* ── ⑨ provider 生命周期 ────────────────────────────── */
    const lifecycle = await page.evaluate(async () => {
      const service = window.__bioCommands
      const offHeadless = service.registerProvider({
        id: 'p342.headless',
        label: '无界面',
        commands: () => [],
        historyContext: 'p342-headless',
      })
      const afterHeadless = document.querySelectorAll('[data-role="dock-tab"][data-dock-tab="command"]').length
      const offDock = service.registerProvider({
        id: 'p342.dock',
        label: '有界面',
        commands: () => [],
        historyContext: 'p342-dock',
        dock: {
          tab: { title: '命令' },
          subscribe: () => () => {},
          initialPrompt: () => null,
        },
      })
      const afterDock = document.querySelectorAll('[data-role="dock-tab"][data-dock-tab="command"]').length
      offDock()
      offHeadless()
      return {
        afterHeadless,
        afterDock,
        afterAll: document.querySelectorAll('[data-role="dock-tab"][data-dock-tab="command"]').length,
        providers: service.providers().map((provider) => provider.id),
      }
    })
    expect(lifecycle.afterHeadless === 1, '无 dock 的 provider 不新增空标签', String(lifecycle.afterHeadless))
    expect(lifecycle.afterDock === 1, '第二个 dock provider 不产生重复命令标签', String(lifecycle.afterDock))
    expect(lifecycle.afterAll === 1, '临时 provider 注销后原命令标签仍在', String(lifecycle.afterAll))
    expect(lifecycle.providers.includes('bio-plugin-cad'), 'CAD provider 未被临时注册影响', lifecycle.providers.join(','))

    /* ── ⑩ 稳定性 / 截图 ────────────────────────────────── */
    await page.screenshot({ path: `${SCREENSHOT_DIR}/p342-01-command-dock.png` })
    expect(existsSync(`${SCREENSHOT_DIR}/p342-01-command-dock.png`), '截图 p342-01 命令坞')

    // 等一轮渲染，确认没有延迟冒出的异常。
    await wait(400)
    expect(pageErrors.length === 0, '0 pageerror', pageErrors.slice(0, 2).join(' | '))
    expect(consoleErrors.length === 0, '0 非预期 console error', consoleErrors.slice(0, 2).join(' | '))
    expect(nativeDialogs.length === 0, '0 原生 dialog', nativeDialogs.join(','))

    await page.screenshot({ path: `${SCREENSHOT_DIR}/p342-02-history.png` })
    expect(existsSync(`${SCREENSHOT_DIR}/p342-02-history.png`), '截图 p342-02 历史')

    const failed = checks.filter((check) => check.pass !== true)
    note('')
    note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
    if (failed.length > 0) {
      note(`失败：${failed.map((check) => check.label).join('；')}`)
      process.exitCode = 1
    }
  } finally {
    if (browser !== null) await browser.close()
    await stopServer(server)
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  }
}

main().catch((error) => {
  note(`验收异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  try {
    writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
  } catch {
    // 写日志失败不掩盖原始错误。
  }
  process.exitCode = 1
})
