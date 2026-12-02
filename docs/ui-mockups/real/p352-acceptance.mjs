/**
 * P352 真机冒烟：三维视口 Phase 6 —— 薄插件 / capability 声明。
 *
 * 覆盖（真实 Chromium，两个 profile 各起一次服务）：
 *
 *  A. **struct profile**：/api/profile 的 capabilities.viewport3d = true，
 *     插件列表/客户端模块含 `bio-plugin-viewport`；页面 `.bio-viewport canvas`
 *     正常、`globalThis.__bioViewport3d` 注册表可读；0 pageerror。
 *  B. **禁用薄插件**：/api/plugins/toggle 禁用后重装 profile，视口仍正常
 *     （库直连回退），capabilities.viewport3d 如实变 false、装配 failed 为空；
 *     专业客户端给出明确降级提示（console 含 bio-plugin-viewport），不崩溃。
 *  C. **arch-scheme profile**：`.bio-cad3d-viewport` 正常，capabilities
 *     viewport3d / cad3d 均为 true，客户端注册表可读；0 pageerror。
 *
 * 端口 5552（`BIO_P352_PORT` 可覆盖），数据在 `/tmp/p352-acc-*`。
 * 运行前先 `pnpm run build`。
 *
 *   node docs/ui-mockups/real/p352-acceptance.mjs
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
  process.env.BIO_CHROME ??
  '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'
const PORT = Number(process.env.BIO_P352_PORT ?? 5552)
const LOG_PATH = resolve(HERE, 'p352-verify-log.txt')

const checks = []
const log = []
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
  throw new Error(`从 ${PORT} 起连续 8 个端口都被占用，无法起冒烟服务。`)
}

function cleanDir(path) {
  rmSync(path, { recursive: true, force: true })
  mkdirSync(path, { recursive: true })
}

/** 起一个演示服务；返回 { base, stop }。 */
async function startServer(profile, dataDir, workspaceDir) {
  cleanDir(dataDir)
  cleanDir(workspaceDir)
  const base = `http://127.0.0.1:${await pickPort()}/`
  const lines = []
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: DEMO_DIR,
    env: {
      ...process.env,
      PORT: String(new URL(base).port),
      BIO_PROFILE: profile,
      BIO_DATA_DIR: dataDir,
      BIO_WORKSPACE_DIR: workspaceDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  const consume = (chunk, prefix = '') => {
    buffer += chunk
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const line of parts) lines.push(`${prefix}${line}`)
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => consume(chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => consume(chunk, '[stderr] '))

  const started = Date.now()
  while (Date.now() - started < 180_000) {
    if (lines.some((line) => line.includes('已启动'))) {
      note(`SERVER ${profile} 已启动：${base}`)
      return {
        base,
        lines,
        async stop() {
          if (child.exitCode !== null) return
          child.kill('SIGTERM')
          await Promise.race([
            new Promise((done) => child.once('exit', done)),
            wait(5000),
          ])
        },
      }
    }
    if (child.exitCode !== null) {
      throw new Error(`服务提前退出（profile=${profile}, exit=${child.exitCode}）：\n${lines.join('\n')}`)
    }
    await wait(200)
  }
  child.kill('SIGTERM')
  throw new Error(`服务 180s 内没有启动（profile=${profile}）：\n${lines.join('\n')}`)
}

async function getJson(base, path, init) {
  const response = await fetch(`${base}${String(path).replace(/^\//, '')}`, init)
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: response.status, json, text }
}

async function waitCanvas(page, selector, timeout = 90_000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if ((await page.locator(selector).count()) > 0) return true
    await wait(200)
  }
  return false
}

/** 打开一页并挂好错误/控制台采集。 */
async function openPage(base, viewport = { width: 1500, height: 950 }) {
  const page = await browser.newPage({ viewport })
  const pageErrors = []
  const consoleMessages = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) =>
    consoleMessages.push({ type: message.type(), text: message.text() }),
  )
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  return { page, pageErrors, consoleMessages }
}

/**
 * 禁用插件。重建运行时要求当前没有进行中的请求；刚打开过页面时会有首屏请求，
 * 因此对 `profile-reconfigure-busy` 做有限重试（不是忽略错误）。
 */
async function toggleViewport(base, enabled) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await getJson(base, '/api/plugins/toggle', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ id: 'bio-plugin-viewport', enabled, confirm: true }),
    })
    if (result.status !== 409) return result
    const code = result.json?.error?.code
    if (code !== 'profile-reconfigure-busy' && code !== 'profile-reconfigure-in-progress') {
      return result
    }
    await wait(500)
  }
  return { status: 409, json: null, text: 'toggle 重试 60 次仍失败' }
}

let browser = null
let exitCode = 1

try {
  browser = await chromium.launch({ headless: true, executablePath: CHROME })

  /* ═══════════ A. struct profile：能力可见 + 视口正常 ═══════════ */
  note('▶ A. struct profile：viewport3d 能力可见，视口正常')
  const structServer = await startServer('struct', '/tmp/p352-acc-struct-data', '/tmp/p352-acc-struct-ws')
  let structPage = null
  try {
    const profile = await getJson(structServer.base, '/api/profile')
    expect(profile.status === 200, 'A1 /api/profile 200')
    expect(profile.json?.profile?.id === 'struct', 'A2 profile = struct', badge(profile.json?.profile?.id))
    expect(
      profile.json?.capabilities?.viewport3d === true,
      'A3 capabilities.viewport3d = true（能力可见）',
    )
    expect(
      (profile.json?.plugins ?? []).includes('bio-plugin-viewport'),
      'A4 装配插件列表含 bio-plugin-viewport',
    )
    const modules = profile.json?.clientModules ?? []
    const viewportModule = modules.find((item) => item.id === 'bio-plugin-viewport')
    expect(
      viewportModule?.client === '/plugins/bio-plugin-viewport/index.js',
      'A5 客户端模块下发 /plugins/bio-plugin-viewport/index.js',
      String(viewportModule?.client),
    )
    expect(profile.json?.failed?.length === 0, 'A6 struct 装配 failed 为空')

    const opened = await openPage(structServer.base)
    structPage = opened.page
    const { pageErrors, consoleMessages } = opened
    expect(await waitCanvas(structPage, '.bio-viewport canvas'), 'A7 结构三维视口 canvas 就绪')
    const globalRegistry = await structPage.evaluate(() => {
      const registry = globalThis.__bioViewport3d
      return registry === undefined
        ? null
        : {
            capability: registry.capability,
            policy: registry.policy,
            hasCreateHost: typeof registry.createHost === 'function',
          }
    })
    expect(globalRegistry?.capability === 'viewport3d', 'A8 客户端注册表 capability = viewport3d')
    expect(globalRegistry?.policy?.maxPixelRatio === 2, 'A9 客户端注册表 DPR 策略 = 2')
    expect(globalRegistry?.hasCreateHost === true, 'A10 客户端注册表提供 createHost 工厂')
    expect(pageErrors.length === 0, 'A11 struct 页面 0 pageerror', pageErrors.join(' | '))

    /* ═══════════ B. 禁用薄插件：回退 + 明确提示，不崩溃 ═══════════ */
    note('▶ B. 禁用 bio-plugin-viewport：库直连回退，能力如实为 false')
    // 重建运行时要求没有进行中的请求：先关页面，再对 busy 做有限重试。
    await structPage.close()
    structPage = null
    await wait(500)
    const toggle = await toggleViewport(structServer.base, false)
    expect(toggle.status === 200, 'B1 禁用薄插件成功（200）', toggle.text.slice(0, 200))
    const disabled = await getJson(structServer.base, '/api/profile')
    expect(
      disabled.json?.capabilities?.viewport3d === false,
      'B2 禁用后 capabilities.viewport3d = false',
    )
    expect(
      (disabled.json?.plugins ?? []).includes('bio-plugin-viewport') === false,
      'B3 禁用后装配插件列表不含 bio-plugin-viewport',
    )
    expect(
      (disabled.json?.failed ?? []).length === 0,
      'B4 禁用可选薄插件不会让 profile 装配失败',
      JSON.stringify(disabled.json?.failed ?? []),
    )

    const fallback = await openPage(structServer.base)
    structPage = fallback.page
    expect(await waitCanvas(structPage, '.bio-viewport canvas'), 'B5 禁用后结构视口仍正常（库直连回退）')
    const registryAfterDisable = await structPage.evaluate(() => globalThis.__bioViewport3d === undefined)
    expect(registryAfterDisable === true, 'B6 禁用后不再安装客户端注册表')
    await wait(2000)
    const warning = fallback.consoleMessages.find((message) => message.text.includes('bio-plugin-viewport'))
    expect(warning !== undefined, 'B7 专业客户端给出明确降级提示（不是崩溃）', warning?.text ?? '')
  } finally {
    await structPage?.close().catch(() => {})
    await structServer.stop()
  }

  /* ═══════════ C. arch-scheme profile：CAD3D 视口正常 ═══════════ */
  note('▶ C. arch-scheme profile：CAD3D 视口正常，viewport3d 能力可见')
  const archServer = await startServer('arch-scheme', '/tmp/p352-acc-arch-data', '/tmp/p352-acc-arch-ws')
  let archPage = null
  try {
    const profile = await getJson(archServer.base, '/api/profile')
    expect(profile.json?.profile?.id === 'arch-scheme', 'C1 profile = arch-scheme')
    expect(profile.json?.capabilities?.cad3d === true, 'C2 capabilities.cad3d = true')
    expect(profile.json?.capabilities?.viewport3d === true, 'C3 capabilities.viewport3d = true')
    expect(
      (profile.json?.plugins ?? []).includes('bio-plugin-viewport'),
      'C4 装配插件列表含 bio-plugin-viewport',
    )
    expect(profile.json?.failed?.length === 0, 'C5 arch-scheme 装配 failed 为空')

    const opened = await openPage(archServer.base)
    archPage = opened.page
    const { pageErrors } = opened
    expect(await waitCanvas(archPage, '.bio-cad3d-viewport'), 'C6 CAD3D 视口面板就绪')
    const globalRegistry = await archPage.evaluate(() => {
      const registry = globalThis.__bioViewport3d
      return registry === undefined
        ? null
        : { capability: registry.capability, hasCreateHost: typeof registry.createHost === 'function' }
    })
    expect(globalRegistry?.capability === 'viewport3d', 'C7 客户端注册表 capability = viewport3d')
    expect(globalRegistry?.hasCreateHost === true, 'C8 客户端注册表提供 createHost 工厂')
    expect(pageErrors.length === 0, 'C9 arch-scheme 页面 0 pageerror', pageErrors.join(' | '))
  } finally {
    await archPage?.close().catch(() => {})
    await archServer.stop()
  }

  exitCode = checks.every((check) => check.pass) ? 0 : 1
} catch (error) {
  note(`EXCEPTION ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  exitCode = 1
} finally {
  await browser?.close().catch(() => {})
}

function badge(value) {
  return value === undefined ? '?' : String(value)
}

const passed = checks.filter((check) => check.pass).length
const summary = `P352 真机冒烟：${passed}/${checks.length} PASS`
note(summary)
writeFileSync(LOG_PATH, `${log.join('\n')}\n`, 'utf8')
const failed = checks.filter((check) => !check.pass)
if (failed.length > 0) {
  note(`FAILED：${failed.map((check) => check.label).join('；')}`)
}
process.exit(exitCode)
