/**
 * P103 真机验收：CAD 插件的 DRAFT 内核**启动/切换预检**。
 *
 * 用法（仓库根目录，**先确保 5149 空闲**；脚本会自起/自停演示服务）：
 *
 *   node docs/ui-mockups/real/p103-acceptance.mjs
 *
 * 三个真实进程场景：
 *
 *  A. `BIO_PROFILE=cad-only`、不设 `DRAFT_MODULE`：服务端启动**预检失败**，
 *     打一条可操作诊断后以 1 退出——不是 loader 的「fiber 未进入 ACTIVE」；
 *  B. `BIO_PROFILE=cad-only` + 正确 `DRAFT_MODULE`：正常启动、CAD 装配、
 *     `/api/draft?name=plan` 真的读到内核（draft-rs 版本 + 图元）；
 *  C. `struct` 不设 `DRAFT_MODULE` 正常启动；界面上切 `cad-only` 在 **dispose
 *     之前**被 409 拒绝（`draft-module-missing`），仍停留 struct、页面无碍；
 *     用同一 DATA_DIR 带 `DRAFT_MODULE` 重启后，同一请求 200 切成功。
 *
 * 截图：p103-01-startup-missing.png（启动诊断原文）、
 *       p103-02-switch-blocked.png（界面上的 409 可操作错误）、
 *       p103-03-cad-ok.png（cad-only 正常装配）。
 * 日志：p103-verify-log.txt。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '/home/zhuoju36/dev/node_modules/playwright/index.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const DEMO_DIR = resolve(REPO, 'examples/bio-demo-web')
const PORT = Number(process.env.BIO_P103_PORT ?? 5149)
const BASE = `http://127.0.0.1:${PORT}/`
const CHROME = '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
// 开发环境产物路径只出现在验收脚本/文档里，产品代码不硬编码。
const DRAFT_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg/draft_io.js'
const DRAFT_GEOM_MODULE = '/home/zhuoju36/software-automation/draft-rs/pkg-geom/draft_geom.js'
const FEMRS_MODULE = '/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js'
const LOG_PATH = resolve(HERE, 'p103-verify-log.txt')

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

/* ─────────────────────────── HTTP ─────────────────────────── */

async function http(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, options)
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { status: response.status, body }
}

async function waitForServer(child) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（code=${child.exitCode}）：\n${child.log()}`)
    }
    try {
      const response = await fetch(BASE, { signal: AbortSignal.timeout(1000) })
      if (response.ok) return
    } catch {
      // 还没起来
    }
    await wait(300)
  }
  throw new Error(`服务 ${BASE} 60s 内没有就绪：\n${child.log()}`)
}

/* ─────────────────────────── 起停服务 ─────────────────────────── */

function baseEnv() {
  const env = { ...process.env }
  for (const key of [
    'PORT',
    'BIO_PROFILE',
    'DRAFT_MODULE',
    'BIO_DRAFT_MODULE',
    'DRAFT_GEOM_MODULE',
    'FEMRS_MODULE',
  ]) {
    delete env[key]
  }
  env.PORT = String(PORT)
  env.FEMRS_MODULE = FEMRS_MODULE
  if (existsSync(DRAFT_GEOM_MODULE)) env.DRAFT_GEOM_MODULE = DRAFT_GEOM_MODULE
  return env
}

let childCounter = 0
function startServer(label, env) {
  childCounter += 1
  const dataDir = `/tmp/p103-${label}-data`
  const workspaceDir = `/tmp/p103-${label}-workspace`
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  const child = spawn('node', ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...env,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const lines = []
  const append = (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim() !== '') lines.push(line)
    }
  }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  child.log = () => lines.join('\n')
  child.dataDir = dataDir
  child.workspaceDir = workspaceDir
  note(`（起服务 ${label}: pid ${child.pid}, BIO_PROFILE=${env.BIO_PROFILE ?? '（未设）'}, ` +
    `DRAFT_MODULE=${env.DRAFT_MODULE ?? '（未设）'}）`)
  return child
}

async function stopServer(child) {
  if (child.exitCode !== null) return child.exitCode
  child.kill('SIGTERM')
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return child.exitCode
    await wait(100)
  }
  child.kill('SIGKILL')
  await wait(300)
  return child.exitCode
}

/** 等进程自己退出（启动预检场景）。 */
async function waitExit(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return child.exitCode
    await wait(100)
  }
  child.kill('SIGKILL')
  throw new Error(`进程 ${timeoutMs}ms 内没有退出：\n${child.log()}`)
}

/* ─────────────────────────── 开始 ─────────────────────────── */

try {
  const probe = await fetch(BASE, { signal: AbortSignal.timeout(1200) })
  if (probe.ok) throw new Error(`端口 ${PORT} 已被占用：请先停掉旧服务再复跑。`)
} catch (error) {
  if (error instanceof Error && error.message.includes('已被占用')) throw error
}

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox'],
})
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const consoleErrors = []
const expectedConsoleErrors = []
const httpErrors = []
let phase = 'init'
page.on('response', (response) => {
  if (response.status() >= 400) {
    httpErrors.push(`${phase} ${response.status()} ${response.url()}`)
  }
})
page.on('console', (message) => {
  if (message.type() !== 'error') return
  const text = message.text()
  // 两类预期网络错误：
  //  - C 场景故意触发一次 409；
  //  - cad-only 下 AI 面板没有 structWorkbench 源，会回退读 /api/struct/state，
  //    该端点按能力 503（p86 起既有行为，与本次 DRAFT 预检无关）。
  if (
    (text.includes('status of 409') && text.includes('Conflict')) ||
    text.includes('status of 503')
  ) {
    expectedConsoleErrors.push(text)
    return
  }
  consoleErrors.push(text)
})
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

let exitCode = null
try {
  /* ═══════════ A. cad-only + 无 DRAFT_MODULE：启动快速失败 ═══════════ */

  phase = 'A'
  note('\n=== A. BIO_PROFILE=cad-only，不设 DRAFT_MODULE → 启动预检失败 ===')
  const envA = baseEnv()
  envA.BIO_PROFILE = 'cad-only'
  const childA = startServer('a', envA)
  exitCode = await waitExit(childA, 30000)
  const logA = childA.log()
  note(`（进程退出 code=${exitCode}）`)

  expect(exitCode === 1, '启动以非 0 退出（不是带病启动到切 cad-only 才炸）', `code=${exitCode}`)
  expect(logA.includes('[bio-demo] 启动预检失败'), '启动日志有「启动预检失败」')
  expect(
    logA.includes('当前 profile（cad-only）需要 CAD 插件（bio-plugin-cad）'),
    '诊断写明当前 profile 需要 CAD',
  )
  expect(logA.includes('未设置 DRAFT_MODULE'), '诊断写明缺 DRAFT_MODULE')
  expect(
    logA.includes('DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js'),
    '诊断给出示例命令',
  )
  expect(logA.includes('BIO_PROFILE=struct'), '诊断给出「不需要图纸就用 struct」的退路')
  expect(
    !logA.includes('fiber') && !logA.includes('ACTIVE') && !logA.includes('装配失败'),
    '没有退化成 loader 的「插件已装载但构造失败（fiber 未进入 ACTIVE）」',
  )
  expect(
    logA.split('启动预检失败').length - 1 === 1,
    '缺模块诊断只打印一次（不刷屏）',
    `${logA.split('启动预检失败').length - 1} 次`,
  )

  // 截图 01：把真实启动日志原样渲染成图（启动失败时没有页面可截）。
  await page.setContent(
    `<!doctype html><meta charset="utf-8">` +
      `<body style="margin:0;padding:24px 28px;background:#0f141a;color:#d8e2ec;` +
      `font:13px/1.65 'SFMono-Regular',Consolas,'Liberation Mono',monospace">` +
      `<div style="color:#7f95aa;margin-bottom:14px;font-family:system-ui,sans-serif">` +
      `P103 验收 A：<b style="color:#f0b46e">BIO_PROFILE=cad-only</b> 且未设置 DRAFT_MODULE` +
      `</div><pre style="white-space:pre-wrap;margin:0">${escapeHtml(logA)}</pre></body>`,
  )
  await page.screenshot({ path: resolve(HERE, 'p103-01-startup-missing.png') })
  note('截图 p103-01-startup-missing.png')

  /* ═══════════ B. cad-only + 正确 DRAFT_MODULE：正常装配 ═══════════ */

  phase = 'B'
  note('\n=== B. BIO_PROFILE=cad-only + DRAFT_MODULE → 正常启动并读到内核 ===')
  const envB = baseEnv()
  envB.BIO_PROFILE = 'cad-only'
  envB.DRAFT_MODULE = DRAFT_MODULE
  const childB = startServer('b', envB)
  await waitForServer(childB)
  const logB = childB.log()

  expect(
    logB.includes('DRAFT 预检通过') &&
      logB.includes(`内核 ${DRAFT_MODULE}`) &&
      logB.includes('profile cad-only 需要 CAD'),
    '启动日志有 DRAFT 预检通过（路径 + 来源）',
  )

  const profileB = await http('api/profile')
  expect(profileB.status === 200, '/api/profile 200')
  expect(profileB.body?.profile?.id === 'cad-only', '/api/profile = cad-only')
  expect(profileB.body?.capabilities?.cad === true, '能力 cad=true')
  expect(
    (profileB.body?.clientModules ?? []).some((item) => item.id === 'bio-plugin-cad'),
    '客户端模块包含 bio-plugin-cad',
  )

  const draft = await http('api/draft?name=plan')
  expect(draft.status === 200, 'CAD 装配成功后可读图（/api/draft 200）')
  expect(draft.body?.backend === 'draft-io', '真实用上 draft-io 后端', draft.body?.backend)
  expect(
    typeof draft.body?.version === 'string' && draft.body.version !== '',
    'draft_io.js 版本可读（模块真的加载）',
    draft.body?.version,
  )
  expect(
    Array.isArray(draft.body?.entities) && draft.body.entities.length > 0,
    '读到图元',
    `${draft.body?.entities?.length ?? 0} 个`,
  )

  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-command="bio.profile.switch"]', { timeout: 180000 })
  await page.waitForFunction(() => document.title.includes('仅 CAD'), undefined, {
    timeout: 60000,
  })
  expect(true, 'cad-only 页面正常装配（标题含「仅 CAD」）')
  // 等客户端插件也装配完（状态栏由 assemble 写），否则截图/停服会截断动态
  // import，控制台会留下与预检无关的连接错误。
  await page.waitForFunction(
    () => {
      const status = document.querySelector('.bio-status-text')
      return status !== null && status.textContent.includes('profile cad-only')
    },
    undefined,
    { timeout: 60000 },
  )
  expect(true, '状态栏显示 profile cad-only（客户端插件装配完成）')
  await page.screenshot({ path: resolve(HERE, 'p103-03-cad-ok.png') })
  note('截图 p103-03-cad-ok.png')

  await page.goto('about:blank')
  await stopServer(childB)

  /* ═══════════ C. struct 无模块启动；切 cad-only 被 409 拦住 ═══════════ */

  phase = 'C'
  note('\n=== C. BIO_PROFILE=struct 无 DRAFT_MODULE → 切换 cad-only 在 dispose 前 409 ===')
  const envC = baseEnv()
  envC.BIO_PROFILE = 'struct'
  const childC = startServer('c', envC)
  await waitForServer(childC)
  const logCBefore = childC.log()

  const profileC = await http('api/profile')
  expect(profileC.status === 200 && profileC.body?.profile?.id === 'struct', 'struct 无模块启动正常')
  expect(profileC.body?.capabilities?.cad === false, 'struct 能力表 cad=false')

  // 界面真实点一次切换：错误原文必须显示在对话框里（不是笼统「切换失败」）。
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-command="bio.profile.switch"]', { timeout: 180000 })
  await page.locator('[data-command="bio.profile.switch"]').click()
  await page.waitForSelector('.bio-profile-switch-list', { timeout: 15000 })
  const [switchResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().includes('/api/profile/switch'),
      { timeout: 30000 },
    ),
    page.locator('.bio-profile-switch-row[data-profile-id="cad-only"]').click(),
  ])
  const switchPayload = await switchResponse.json()
  expect(switchResponse.status() === 409, '界面切换请求返回 409', String(switchResponse.status()))
  expect(
    switchPayload?.error?.code === 'draft-module-missing',
    '错误码 draft-module-missing',
    switchPayload?.error?.code,
  )
  expect(
    typeof switchPayload?.error?.message === 'string' &&
      switchPayload.error.message.includes('目标 profile（cad-only）需要 CAD 插件') &&
      switchPayload.error.message.includes('先切回 struct'),
    '错误消息可操作（目标 profile / 缺什么 / 怎么修）',
    switchPayload?.error?.message,
  )
  await page.waitForFunction(
    () => {
      const status = document.querySelector('.bio-profile-switch-status')
      return status !== null && status.textContent.includes('DRAFT_MODULE')
    },
    undefined,
    { timeout: 15000 },
  )
  await page.screenshot({ path: resolve(HERE, 'p103-02-switch-blocked.png') })
  note('截图 p103-02-switch-blocked.png')

  const profileCAfter = await http('api/profile')
  expect(profileCAfter.body?.profile?.id === 'struct', '失败后仍停留 struct（无半切换）')
  const draftC = await http('api/draft?name=plan')
  expect(draftC.status === 503, 'struct 下 /api/draft 仍按能力 503（服务面未被破坏）')
  const logCAfter = childC.log()
  expect(
    !logCAfter.includes('profile 切换：') &&
      !logCAfter.includes('装配失败') &&
      !logCAfter.includes('fiber'),
    '服务端日志没有 dispose/apply（预检在切换前结束）',
  )
  expect(childC.exitCode === null, '进程仍存活，HTTP 服务正常')

  await page.goto('about:blank')

  // 同一 DATA_DIR、带上 DRAFT_MODULE 重启 → 同一个切换请求成功。
  phase = 'C2'
  note('\n=== C2. 同一 DATA_DIR + DRAFT_MODULE 重启 → 切换成功 ===')
  await stopServer(childC)
  const envC2 = { ...envC }
  envC2.DRAFT_MODULE = DRAFT_MODULE
  const childC2 = startServer('c2', envC2)
  await waitForServer(childC2)
  const switched = await http('api/profile/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profileId: 'cad-only', confirm: true }),
  })
  expect(switched.status === 200, '设置 DRAFT_MODULE 重启后切换 200', String(switched.status))
  expect(switched.body?.profile?.id === 'cad-only', '切换后 profile = cad-only')
  const profileC2 = await http('api/profile')
  expect(profileC2.body?.capabilities?.cad === true, '切换后 CAD 能力可用')
  const draftC2 = await http('api/draft?name=plan')
  expect(draftC2.status === 200, '切换后可直接读图（新 profile 的 CAD 装配完成）')
  await stopServer(childC2)

  expect(
    consoleErrors.length === 0,
    '控制台 0 条非预期 error',
    consoleErrors.slice(0, 3).join(' | '),
  )
  expect(
    expectedConsoleErrors.length === 2,
    '预期 error 恰好 2 条：cad-only AI 回退的 503 + C 场景故意的 409',
    `${expectedConsoleErrors.length} 条`,
  )
  expect(
    httpErrors.some((line) => line.includes('503') && line.includes('/api/struct/state')) &&
      httpErrors.some((line) => line.includes('409') && line.includes('/api/profile/switch')) &&
      httpErrors.length === 2,
    'HTTP >=400 只有这两条预期响应（没有偶发 5xx / 装配 500）',
    httpErrors.join(' | '),
  )
} finally {
  await browser.close()
  if (exitCode === null) {
    // 正常路径里每个服务都已停；finally 只兜底浏览器资源。
  }
  const passed = checks.filter((check) => check.pass).length
  const summary = `\nP103 真机验收：${passed} / ${checks.length} 通过`
  note(summary)
  const skipped = checks.filter((check) => !check.pass)
  if (skipped.length > 0) {
    for (const failure of skipped) note(`FAIL ${failure.label}${failure.detail ? `：${failure.detail}` : ''}`)
  }
  const consoleSummary =
    `控制台 error：${consoleErrors.length} 条非预期` +
    `（另有 ${expectedConsoleErrors.length} 条预期网络错误：cad-only AI 回退的 503 + 故意 409）`
  note(consoleSummary)
  note(`HTTP >=400：${httpErrors.length} 条`)
  for (const line of httpErrors) note(`  HTTP: ${line}`)
  for (const line of consoleErrors.slice(0, 10)) note(`  控制台: ${line}`)
  writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
  if (checks.some((check) => !check.pass)) process.exitCode = 1
}
