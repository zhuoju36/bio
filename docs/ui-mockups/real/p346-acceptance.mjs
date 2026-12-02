/**
 * P346 真机验收：命令运行时 Phase 4/5 —— 统一帮助/键位、历史/补全都收敛到
 * `bio-command` 注册表，并保持 2D/3D 既有交互。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node docs/ui-mockups/real/p346-acceptance.mjs
 *
 * 两个 profile 串行启动（同一脚本内切换 2D/3D）：
 *  - cad-only（端口 5346）：二维命令坞；
 *  - arch-scheme（端口 5347）：三维命令坞。
 *
 * 覆盖：
 *  ① 帮助来自注册表：`?` 列表含 id/标题/别名/分组/键位；`?li` 搜索、`?l`
 *    单条详情、`?` 不落成“未知命令”；
 *  ② 键位统一：`bio.commands.keymap()` 在两个 profile 完全一致；2D 说明行
 *    与 3D 默认提示共用同一份文案，各自差异只追加说明；
 *  ③ 补全：2D `li` + Tab 唯一回填 `line`（别名前缀口径）；3D `cp` 富候选、
 *    `oly` 包含匹配；候选字段（id/别名/标题）仍来自 provider 元数据；
 *  ④ 历史统一：↑ 回看、Ctrl+L 清屏都落在 `bio-command` History；provider
 *    不再持有自己的 History；
 *  ⑤ 运行期别名：`alias myline …` 后 `?myline`/补全立即生效（refreshProvider），
 *    `alias del` 后帮助不再命中；
 *  ⑥ 2D/3D 切换：两个 profile 的「命令」标签 id/key、帮助结构、键位一致；
 *  ⑦ 稳定性：0 pageerror / 0 非预期 console error；截图。
 *
 * 断言 ≥30；日志写 p346-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const CHROME =
  process.env.BIO_CHROME ?? '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const SCREENSHOT_DIR = '/tmp'
const LOG_PATH = resolve(HERE, 'p346-verify-log.txt')

const STAGES = [
  {
    id: 'cad2d',
    profile: 'cad-only',
    port: Number(process.env.BIO_P346_2D_PORT ?? 5346),
    dataDir: '/tmp/p346-cad2d-data',
    workspaceDir: '/tmp/p346-cad2d-workspace',
  },
  {
    id: 'cad3d',
    profile: 'arch-scheme',
    port: Number(process.env.BIO_P346_3D_PORT ?? 5347),
    dataDir: '/tmp/p346-cad3d-data',
    workspaceDir: '/tmp/p346-cad3d-workspace',
  },
]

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

function startServer(stage) {
  rmSync(stage.dataDir, { recursive: true, force: true })
  rmSync(stage.workspaceDir, { recursive: true, force: true })
  mkdirSync(stage.workspaceDir, { recursive: true })
  const lines = []
  const proc = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(stage.port),
      BIO_PROFILE: stage.profile,
      BIO_DATA_DIR: stage.dataDir,
      BIO_WORKSPACE_DIR: stage.workspaceDir,
      DRAFT_MODULE,
      DRAFT_GEOM_MODULE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(line)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n')) if (line.trim() !== '') lines.push(`[stderr] ${line}`)
  })
  return { proc, lines }
}

async function waitForServer(stage, timeoutMs = 180000) {
  await waitUntil(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${stage.port}/api/profile`)
        return response.ok === true
      } catch {
        return false
      }
    },
    `${stage.profile} 服务就绪`,
    timeoutMs,
    250,
  )
}

function stopServer(server) {
  const proc = server?.proc ?? null
  if (proc === null || proc.exitCode !== null) return Promise.resolve()
  return new Promise((done) => {
    proc.once('exit', () => done())
    proc.kill('SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5000).unref?.()
  })
}

function failureText(server) {
  const rows = (server?.lines ?? []).filter((line) => /error|失败|Error/i.test(line))
  return rows.slice(-3).join(' | ')
}

async function openStage(browser, stage) {
  const base = `http://127.0.0.1:${stage.port}/`
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
  const page = await context.newPage()
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    // cad-only 仍会探测一次 /api/struct/state 并拿到 503（P318 起既有行为）。
    if (/Failed to load resource: the server responded with a status of 503/.test(message.text())) {
      return
    }
    consoleErrors.push(message.text())
  })
  page.on('dialog', (dialog) => void dialog.dismiss())
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-role="bottom-dock"]', { timeout: 180000 })
  await waitUntil(
    async () => (await page.evaluate(() => window.__bioCommands !== undefined)) === true,
    '命令服务装配',
  )
  // provider 在 apply 末尾才注册，命令标签可能晚于服务出现：先等标签/ provider。
  await waitUntil(
    async () => (await page.locator('[data-role="dock-tab"][data-dock-tab="command"]').count()) > 0,
    '命令标签出现',
  )
  await waitUntil(
    async () =>
      (await page.evaluate(() => (window.__bioCommands.providers?.() ?? []).length > 0)) === true,
    '命令 provider 注册',
  )
  // 「命令」标签不一定是默认激活标签（AI 可能在前面）：先切过去再操作输入框。
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('[data-role="dock-tab"]')].find(
      (node) => node.dataset.dockTab === 'command',
    )
    tab?.click()
  })
  await wait(500)
  return { base, context, page, pageErrors, consoleErrors }
}

async function commandTabState(page) {
  return page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[data-role="dock-tab"]')]
    const commandTabs = tabs.filter((node) => node.dataset.dockTab === 'command')
    return {
      count: commandTabs.length,
      id: commandTabs[0]?.dataset.dockId ?? '',
      key: commandTabs[0]?.dataset.dockTab ?? '',
      title: commandTabs[0]?.textContent?.trim() ?? '',
      providers: (window.__bioCommands.providers?.() ?? []).map((provider) => provider.id),
      capabilities: window.__bioCommands.capabilities?.() ?? [],
    }
  })
}

async function helpFromRegistry(page, providerId, query) {
  return page.evaluate(
    ([provider, text]) => window.__bioCommands.help?.(provider, text) ?? '',
    [providerId, query],
  )
}

async function runStage(browser, stage) {
  const opened = await openStage(browser, stage)
  const { page, pageErrors, consoleErrors } = opened
  const tag = stage.id === 'cad2d' ? '2D' : '3D'
  const providerId = stage.id === 'cad2d' ? 'bio-plugin-cad' : 'bio-plugin-cad3d'
  const result = { keymap: '', pageErrors, consoleErrors, opened }

  note(`── ${tag}：${stage.profile}（端口 ${stage.port}） ──`)
  const profile = await (await fetch(`${opened.base}api/profile`)).json()
  expect(profile?.profile?.id === stage.profile, `${tag} profile = ${stage.profile}`, String(profile?.profile?.id))

  const tabState = await commandTabState(page)
  expect(tabState.count === 1, `${tag} dock 只有一条「命令」标签`, String(tabState.count))
  expect(tabState.id === 'bio-plugin-command.command', `${tag} 命令标签 id 属于薄插件`, tabState.id)
  expect(tabState.key === 'command', `${tag} 命令标签 key = command`, tabState.key)
  expect(tabState.capabilities.includes('bio.command.dock'), `${tag} 声明 bio.command.dock`, tabState.capabilities.join(','))
  expect(
    JSON.stringify(tabState.providers) === JSON.stringify([providerId]),
    `${tag} 只注册自己的 provider`,
    JSON.stringify(tabState.providers),
  )

  const runtime = await page.evaluate((provider) => {
    const service = window.__bioCommands
    const instance = (service.providers?.() ?? []).find((item) => item.id === provider)
    return {
      historyContext: service.history?.(provider)?.context ?? '',
      providerHistory: typeof instance?.history,
      providerCompletion: typeof instance?.completion,
      providerHelp: typeof instance?.help,
    }
  }, providerId)
  expect(
    runtime.historyContext === (stage.id === 'cad2d' ? 'cad2d' : 'cad3d'),
    `${tag} 历史 context = ${stage.id === 'cad2d' ? 'cad2d' : 'cad3d'}`,
    runtime.historyContext,
  )
  expect(runtime.providerHistory === 'undefined', `${tag} provider 不再持有自己的 History`, runtime.providerHistory)
  result.providerHelp = runtime.providerHelp
  result.providerCompletion = runtime.providerCompletion

  result.keymap = await page.evaluate(() => window.__bioCommands.keymap?.() ?? '')
  for (const key of ['Enter', 'Esc', 'Tab', '↑/↓', 'Ctrl/⌘+L', '?']) {
    expect(result.keymap.includes(key), `${tag} 公共键位含 ${key}`, result.keymap)
  }

  if (stage.id === 'cad2d') {
    await runCad2D(page, providerId, tag)
  } else {
    await runCad3D(page, providerId, tag)
  }

  const shot = async (name) => {
    await page.evaluate(() => {
      for (const toast of document.querySelectorAll('.bio-toast')) toast.remove()
    })
    await page.screenshot({ path: resolve(SCREENSHOT_DIR, name) })
    note(`截图 ${resolve(SCREENSHOT_DIR, name)}`)
  }
  await shot(`p346-${stage.id}.png`)

  expect(pageErrors.length === 0, `${tag} 0 pageerror`, pageErrors.join(' | '))
  expect(consoleErrors.length === 0, `${tag} 0 非预期 console error`, consoleErrors.slice(0, 3).join(' | '))

  await page.close()
  await opened.context.close()
  return result
}

async function runCad2D(page, providerId, tag) {
  const input = page.locator('[data-role="cad-command-input"]').first()
  // 2D 的定位器是 cad-command-history（3D 才是 command-history）。
  const historyText = () => page.locator('[data-role="cad-command-history"]').innerText()
  const typeCommand = async (text) => {
    await input.click()
    await input.fill(text)
    await input.press('Enter')
    await wait(320)
  }
  const planCommandLinePrompt = () => page.evaluate(() => window.__draftViewportApi?.commandPrompt?.() ?? null)

  // 键位：2D 说明行 = 公共键位 + 坐标差异。
  const hint = await page.locator('.bio-ui-command-hint').first().innerText()
  expect(hint.includes('Ctrl/⌘+L') && hint.includes('↑/↓'), '2D 说明行展示公共键位', hint)
  expect(hint.includes('坐标 x,y'), '2D 说明行追加坐标差异', hint)

  // `?` 帮助：注册表列表 + 分组 + 键位页脚。
  await typeCommand('?')
  const allHelp = await historyText()
  expect(allHelp.includes('命令（共'), '2D `?` 从注册表列出全部命令', allHelp.split('\n')[0])
  expect(allHelp.includes('[二维工具]') && allHelp.includes('[二维命令]'), '2D 帮助显示分组标签')
  expect(allHelp.includes('tool:line') && allHelp.includes('line / l'), '2D 帮助含命令 id/别名')
  expect(allHelp.includes('键位：'), '2D 帮助含统一键位页脚')
  expect(!allHelp.includes('未知命令'), '2D 帮助不落成未知命令')

  // `?li` 搜索、`?l` 精确详情。
  await typeCommand('?li')
  expect((await historyText()).includes('tool:line'), '2D `?li` 搜索命中 line')
  await typeCommand('?l')
  expect((await historyText()).includes('直线（tool:line）'), '2D `?l` 精确详情含 id')

  // 补全：2D 保持别名前缀口径（`li` 唯一回填，不因 id 包含冒出 polyline）。
  await input.fill('li')
  await input.press('Tab')
  await wait(160)
  const filled = await input.inputValue()
  expect(filled === 'line', '2D `li` + Tab 唯一回填 line', filled)
  await input.fill('l')
  await input.press('Tab')
  await wait(200)
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.bio-ui-command-option')].map((row) => ({
      id: row.getAttribute('data-command-id'),
      alias: row.getAttribute('data-alias'),
      value: row.getAttribute('data-value'),
      text: row.textContent?.trim() ?? '',
    })),
  )
  expect(rows.length >= 2, '2D `l` + Tab 列出多个别名候选', String(rows.length))
  expect(
    rows.some((row) => row.value === 'l' || row.value === 'line'),
    '2D 候选来自注册表别名',
    JSON.stringify(rows.map((row) => row.value)),
  )

  // 历史：执行 → Esc 取消 → ↑ 回看 → Ctrl+L 清屏。
  await input.fill('line')
  await input.press('Enter')
  await wait(260)
  await input.press('Escape')
  await wait(220)
  expect((await planCommandLinePrompt())?.active !== true, '2D Esc 取消绘制提示')
  const historyTexts = await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad').texts())
  expect(historyTexts.includes('line'), '2D 提交文本进入 bio-command History', JSON.stringify(historyTexts))
  await input.fill('')
  await input.press('ArrowUp')
  await wait(150)
  expect((await input.inputValue()) === 'line', '2D ↑ 从 bio-command History 回看', await input.inputValue())
  await input.fill('')
  await input.press('Control+L')
  await wait(200)
  expect((await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad').size)) === 0, '2D Ctrl+L 清空库历史')
  expect((await historyText()).includes('命令历史已清空') || (await historyText()).trim() === '', '2D Ctrl+L 清空展示历史')
}

async function runCad3D(page, providerId, tag) {
  const input = page.locator('[data-role="cad3d-commandline"]').first()
  const historyText = () => page.locator('[data-role="command-history"]').innerText()
  const typeCommand = async (text) => {
    await input.click()
    await input.fill(text)
    await input.press('Enter')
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

  // 默认提示：公共键位 + 3D 差异（Backspace 会话回退）。
  const promptText = await page.locator('[data-role="command-input-hint"]').innerText()
  expect(promptText.includes('Enter 执行') && promptText.includes('Ctrl/⌘+L'), '3D 默认提示展示公共键位', promptText.slice(0, 120))
  expect(promptText.includes('Backspace'), '3D 默认提示保留 Backspace 差异', promptText.slice(0, 120))

  // `?` 帮助：选项索引 + 注册表列表 + 键位页脚。
  await typeCommand('?')
  const allHelp = await historyText()
  expect(allHelp.includes('命令（共'), '3D `?` 从注册表列出全部命令', allHelp.split('\n')[0])
  expect(allHelp.includes('[建模命令]'), '3D 帮助显示分组标签')
  expect(allHelp.includes('cad3d.cplane.status') && allHelp.includes('cp / cplane'), '3D 帮助含命令 id/别名')
  expect(allHelp.includes('命令选项'), '3D 帮助保留选项索引')
  expect(allHelp.includes('键位：'), '3D 帮助含统一键位页脚')

  // 详情 / 选项族 / 搜索：领域顺序不变，内容来自注册表。
  await typeCommand('?line')
  const lineHelp = await historyText()
  expect(lineHelp.includes('cad3d.draw.line') && lineHelp.includes('别名：l / line'), '3D `?line` 详情含 id/别名', lineHelp.split('\n').at(-1))
  await typeCommand('?cplane')
  expect((await historyText()).includes('世界 XY'), '3D `?cplane` 保留命令族选项说明')
  await typeCommand('?oly')
  expect((await historyText()).includes('cad3d.draw.polyline'), '3D `?oly` 搜索命中 polyline')
  await typeCommand('?zzz-not-a-command')
  expect((await historyText()).includes('没有命令或选项'), '3D 未知帮助目标给可读文案')

  // 补全：3D 富候选（id/别名/标题）仍由注册表条目输出。
  await input.fill('cp')
  await wait(240)
  const cpRows = await candidateRows()
  expect(cpRows.length >= 1, '3D `cp` 弹出富候选', String(cpRows.length))
  expect(cpRows[0]?.id === 'cad3d.cplane.status', '3D `cp` 精确别名排第一', String(cpRows[0]?.id))
  expect(cpRows[0]?.alias === 'cp' && cpRows[0]?.value === 'cp', '3D 候选同时带 id/别名/回填值')
  await input.press('Tab')
  await wait(160)
  expect((await input.inputValue()) === 'cp', '3D Tab 回填 cp', await input.inputValue())
  await input.fill('oly')
  await wait(240)
  const olyRows = await candidateRows()
  expect(olyRows.some((row) => row.id === 'cad3d.draw.polyline'), '3D `oly` 包含匹配 polyline', JSON.stringify(olyRows.map((row) => row.id)))

  // 历史：提交 → ↑ 回看 → Ctrl+L。
  await typeCommand('cp')
  const historyTexts = await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad3d').texts())
  expect(historyTexts.includes('cp'), '3D 提交文本进入 bio-command History', JSON.stringify(historyTexts))
  await input.fill('')
  await input.press('ArrowUp')
  await wait(150)
  expect((await input.inputValue()) === 'cp', '3D ↑ 从 bio-command History 回看', await input.inputValue())
  await input.fill('')
  await input.press('Control+L')
  await wait(220)
  expect((await page.evaluate(() => window.__bioCommands.history('bio-plugin-cad3d').size)) === 0, '3D Ctrl+L 清空库历史')

  // 运行期别名：帮助/补全立即刷新（refreshProvider），删除后不再命中。
  await typeCommand('alias myline cad3d.draw.line')
  await wait(260)
  const aliasHelp = await helpFromRegistry(page, providerId, 'myline')
  expect(aliasHelp.includes('cad3d.draw.line') && aliasHelp.includes('myline'), '3D 新增别名后 `?myline` 立即命中', aliasHelp)
  await input.fill('my')
  await wait(220)
  await input.press('Tab')
  await wait(160)
  expect((await input.inputValue()) === 'myline', '3D 新增别名后补全立即命中', await input.inputValue())
  await typeCommand('alias del myline')
  await wait(260)
  expect(!(await helpFromRegistry(page, providerId, 'myline')).includes('别名：'), '3D 删除别名后帮助不再命中')
}

let browser = null
let server = null
let fatal = null
const stageResults = []

try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true })
  for (const stage of STAGES) {
    const current = startServer(stage)
    server = current
    try {
      await waitForServer(stage)
      note(`演示服务 PID=${current.proc.pid}（${stage.profile}，端口 ${stage.port}）`)
      stageResults.push(await runStage(browser, stage))
    } finally {
      await stopServer(current)
      if (server === current) server = null
    }
  }

  // 跨 profile：同一份键位文案 + 同一套命令标签契约 = 2D/3D 一致。
  const [cad2d, cad3d] = stageResults
  expect(cad2d?.keymap === cad3d?.keymap && cad2d?.keymap !== '', '2D/3D 共用同一份键位文案', cad2d?.keymap)
  expect(
    cad2d?.opened !== undefined && cad3d?.opened !== undefined,
    '2D/3D 两个 profile 在同一脚本内切换完成',
  )
  expect(cad2d?.providerHelp === 'undefined', '2D 无 provider help 钩子，帮助走注册表默认渲染')
  expect(cad3d?.providerHelp === 'function', '3D help 钩子只决定领域顺序（选项族优先）')
  expect(cad2d?.providerCompletion === 'function' && cad3d?.providerCompletion === 'undefined', '2D 只收窄注册表候选，3D 直接用注册表候选')
} catch (error) {
  fatal = error instanceof Error ? (error.stack ?? error.message) : String(error)
  note(`FATAL ${fatal.split('\n')[0]}`)
} finally {
  await stopServer(server)
  for (const opened of stageResults) {
    try {
      await opened.opened?.page?.close?.()
      await opened.opened?.context?.close?.()
    } catch {
      // 页面可能已关闭。
    }
  }
  if (browser !== null) await browser.close()
}

const failed = checks.filter((check) => check.pass !== true)
note('')
note(`断言：${checks.length - failed.length}/${checks.length} 通过`)
if (failed.length > 0) note(`失败：${failed.map((check) => check.label).join('；')}`)
if (fatal !== null) note(`结果：FAIL（${fatal.split('\n')[0]}）`)
else note(failed.length === 0 ? '结果：PASS' : '结果：FAIL')
note(`日志：${LOG_PATH}`)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`)
process.exitCode = fatal === null && failed.length === 0 ? 0 : 1
