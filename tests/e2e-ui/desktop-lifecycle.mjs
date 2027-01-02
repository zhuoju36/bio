#!/usr/bin/env node
/**
 * Electron 桌面端真实安装生命周期 E2E（Linux 优先；真实窗口、真实内置 server、
 * 真实本地 npm registry）。
 *
 * 两种启动方式：
 *   --mode packaged [--app <exe>]   启动 electron-builder 打包出的真实应用
 *                                    （验证 app.isPackaged、resources/server 内置服务端、
 *                                    resources/bundled-bundles 首次播种 modeling）；
 *   --mode stage [--electron <exe>] 用 Electron 二进制启动 `packages/bio-desktop/stage/app`
 *                                    （通过 BIO_DESKTOP_SERVER_ENTRY 指向 stage 的 server）。
 *
 * 场景（真实 UI，不 mock fetch / SSE）：
 *   1. 应用启动、主窗口加载、标题/窗口可见、/api/health 正常；
 *   2. 打开「设置 → Bundle」，从本地 registry 安装 struct，等待真实 SSE 与成功状态；
 *   3. 切换到 struct 工作台（整页重载），断言 profile/能力健康并做真实求解冒烟；
 *   4. 关闭并重启桌面应用，验证安装与激活 profile 的持久化；
 *   5. 通过 UI 卸载当前激活的 struct（确认框），验证回退 modeling 与目录清理。
 *
 * 用法（仓库根目录；先 `pnpm run build` 并 stage / package）：
 *   xvfb-run -a node tests/e2e-ui/desktop-lifecycle.mjs --mode packaged
 *   BIO_E2E_ELECTRON=/path/to/electron node tests/e2e-ui/desktop-lifecycle.mjs --mode stage
 *
 * 测试依赖：`tests/e2e-ui` 的 Playwright（Electron 驱动）；stage 模式还需一个
 * Electron 二进制（`BIO_E2E_ELECTRON` 或 `BIO_E2E_TOOLS_DIR`）。不污染生产依赖。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, appendFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const DESKTOP_DIR = join(REPO, 'packages', 'bio-desktop')
const STAGE_DIR = join(DESKTOP_DIR, 'stage')
const RELEASE_DIR = join(DESKTOP_DIR, 'release', 'linux-unpacked')

const argv = process.argv.slice(2)
const hasFlag = (flag) => argv.includes(flag)
const flagValue = (flag) => {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}
const keep = hasFlag('--keep')
const mode = flagValue('--mode') ?? (flagValue('--app') !== undefined ? 'packaged' : 'stage')
assert.ok(mode === 'stage' || mode === 'packaged', `--mode 只能是 stage 或 packaged，实际 ${mode}`)
const bundleId = flagValue('--bundle') ?? 'struct'
assert.equal(bundleId, 'struct', '桌面端 E2E 当前固定验收 struct 安装/切换/卸载')

// Headless CI (xvfb + Mesa llvmpipe) cannot create WebGL with Electron's default
// GPU backend. Use the same ANGLE/SwiftShader switches as the other real-browser
// acceptance scripts so the viewport plugin can mount.
const SOFTWARE_GL_ARGS = [
  '--no-sandbox',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-gpu-sandbox',
]

if (flagValue('--upstream-registry') === undefined && process.env.BIO_E2E_UPSTREAM_REGISTRY === undefined) {
  process.env.BIO_E2E_UPSTREAM_REGISTRY = 'https://registry.npmjs.org'
}
if (flagValue('--bundles') === undefined) process.argv.push('--bundles', 'struct')

const harness = await import('../../scripts/e2e-bundle-plugin-lifecycle.mjs')
const { _electron: electron } = await import('playwright')

const log = (message) => console.log(`[desktop-e2e] ${message}`)
const warnings = []
const warn = (message) => {
  warnings.push(message)
  console.warn(`[desktop-e2e] ⚠ ${message}`)
}
const timings = []
const recordTiming = (label, startedAt) => {
  const elapsed = Date.now() - startedAt
  timings.push({ label, elapsed })
  log(`  ⏱ ${label}: ${harness.formatDuration(elapsed)}`)
  return elapsed
}

function findExecutableIn(dir, candidates) {
  for (const name of candidates) {
    const candidate = join(dir, name)
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  if (!existsSync(dir)) return undefined
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (entry.name.startsWith('.')) continue
    if (['chrome-sandbox', 'chrome_crashpad_handler', 'LICENSE', 'LICENSES.chromium.html'].includes(entry.name)) continue
    if (entry.name.endsWith('.so') || entry.name.endsWith('.pak') || entry.name.endsWith('.bin')) continue
    const full = join(dir, entry.name)
    try {
      if ((statSync(full).mode & 0o111) !== 0) return full
    } catch {
      // ignore
    }
  }
  return undefined
}

function resolveStageElectron() {
  const explicit = flagValue('--electron') ?? process.env.BIO_E2E_ELECTRON
  if (explicit !== undefined && explicit !== '') {
    assert.ok(existsSync(explicit), `Electron 可执行文件不存在：${explicit}`)
    return explicit
  }
  const toolsDir = process.env.BIO_E2E_TOOLS_DIR ?? join(HERE, '.electron-tools')
  const candidates = [
    join(toolsDir, 'node_modules', 'electron', 'dist', 'electron'),
    join(toolsDir, 'electron', 'dist', 'electron'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    'stage 模式找不到 Electron 可执行文件：请设置 BIO_E2E_ELECTRON，或在 ' +
      `${toolsDir} 下安装 electron（npm install --no-save --prefix ${toolsDir} electron）。`,
  )
}

function resolvePackagedApp() {
  const explicit = flagValue('--app') ?? process.env.BIO_E2E_DESKTOP_APP
  if (explicit !== undefined && explicit !== '') {
    if (statSync(explicit).isDirectory()) {
      const inside = findExecutableIn(explicit, ['bio', 'BiO', 'bio-desktop-app', 'bio-desktop'])
      if (inside !== undefined) return inside
      throw new Error(`目录里找不到桌面应用可执行文件：${explicit}`)
    }
    assert.ok(existsSync(explicit), `打包应用不存在：${explicit}`)
    return explicit
  }
  const found = findExecutableIn(RELEASE_DIR, ['bio', 'BiO', 'bio-desktop-app', 'bio-desktop'])
  if (found === undefined) {
    throw new Error(
      `找不到打包后的 Linux 应用（${RELEASE_DIR}）；先运行 electron-builder --dir，` +
        '或用 --app 指定可执行文件。',
    )
  }
  return found
}

function listDescendants(pid) {
  const result = []
  const visit = (current) => {
    let childrenText = ''
    try {
      childrenText = readFileSync(`/proc/${current}/task/${current}/children`, 'utf8')
    } catch {
      return
    }
    for (const raw of childrenText.trim().split(/\s+/)) {
      if (!/^\d+$/.test(raw)) continue
      const child = Number(raw)
      result.push(child)
      visit(child)
    }
  }
  visit(pid)
  return result
}

function describeProcess(pid) {
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    return cmdline.join(' ')
  } catch {
    return ''
  }
}

const startedAt = Date.now()
const tempRootBase =
  harness.tempRootOption !== undefined ? resolve(harness.tempRootOption) : tmpdir()
if (harness.tempRootOption !== undefined) mkdirSync(tempRootBase, { recursive: true })
const tempRoot = mkdtempSync(join(tempRootBase, 'bio-desktop-e2e-'))
const dirs = {
  tempRoot,
  home: join(tempRoot, 'home'),
  tarballs: join(tempRoot, 'tarballs'),
  bundles: join(tempRoot, 'bundles'),
  plugins: join(tempRoot, 'plugins'),
  data: join(tempRoot, 'data'),
  logs: join(tempRoot, 'logs'),
  npmCache:
    harness.npmCacheOption !== undefined
      ? resolve(harness.npmCacheOption)
      : join(tempRoot, 'npm-cache'),
}
for (const dir of [dirs.home, dirs.tarballs, dirs.bundles, dirs.plugins, dirs.data, dirs.logs, dirs.npmCache]) {
  mkdirSync(dir, { recursive: true })
}

const serverEnvBase = (registryUrl) => ({
  ...process.env,
  HOME: dirs.home,
  USERPROFILE: dirs.home,
  APPDATA: dirs.home,
  XDG_CONFIG_HOME: join(dirs.home, '.config'),
  XDG_CACHE_HOME: join(dirs.home, '.cache'),
  XDG_DATA_HOME: join(dirs.home, '.local', 'share'),
  npm_config_cache: dirs.npmCache,
  npm_config_registry: registryUrl,
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_update_notifier: 'false',
  NPM_REGISTRY: registryUrl,
  BIO_AUTO_UPDATE_CHECK: '0',
  BIO_DATA_DIR: dirs.data,
  BIO_BUNDLES_DIR: dirs.bundles,
  BIO_PLUGINS_DIR: dirs.plugins,
  FEMRS_MODULE: '',
  FEMRS_SIDECAR_BIN: '',
  DRAFT_MODULE: '',
  BIO_DRAFT_MODULE: '',
  DRAFT_GEOM_MODULE: '',
  ...(existsSync(harness.originalNpmrc) ? { npm_config_userconfig: harness.originalNpmrc } : {}),
})

function buildLaunchEnv(registryUrl) {
  const env = serverEnvBase(registryUrl)
  delete env.ELECTRON_RUN_AS_NODE
  if (mode === 'stage') {
    env.BIO_DESKTOP_SERVER_ENTRY = join(STAGE_DIR, 'resources', 'server', 'dist', 'server.js')
    delete env.BIO_SERVER_ENTRY
  } else {
    delete env.BIO_DESKTOP_SERVER_ENTRY
    delete env.BIO_SERVER_ENTRY
  }
  return env
}

let app
let browserLog = ''
let registry
const appLogFiles = []
const allPageErrors = []
const allConsoleErrors = []

async function launchDesktop({ label, env, executablePath, appArgs }) {
  const logFile = join(dirs.logs, `electron-${label}.log`)
  appLogFiles.push(logFile)
  const launchStarted = Date.now()
  const launched = await electron.launch({
    executablePath,
    args: appArgs,
    env,
    timeout: 180_000,
  })
  let processRef
  try {
    processRef = launched.process()
  } catch {
    processRef = undefined
  }
  if (processRef !== undefined) {
    const append = (chunk) => {
      try {
        appendFileSync(logFile, String(chunk))
      } catch {
        // ignore
      }
      browserLog += String(chunk)
    }
    processRef.stdout?.on('data', append)
    processRef.stderr?.on('data', append)
  }
  const page = await launched.firstWindow({ timeout: 180_000 })
  trackClientModuleActivity(page)
  const pageErrors = []
  const consoleErrors = []
  page.on('pageerror', (error) => {
    const text = String(error?.stack ?? error)
    pageErrors.push(text)
    allPageErrors.push(text)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text())
      allConsoleErrors.push(message.text())
    }
  })
  const sseResponses = []
  page.on('response', (response) => {
    try {
      const pathname = new URL(response.url()).pathname
      if (
        pathname === '/api/bundles/install' &&
        (response.headers()['content-type'] ?? '').includes('text/event-stream')
      ) {
        sseResponses.push({ pathname, status: response.status() })
      }
    } catch {
      // ignore
    }
  })
  log(`Electron 应用已启动（${label}，${harness.formatDuration(Date.now() - launchStarted)}）`)
  return { app: launched, page, pageErrors, consoleErrors, sseResponses, processRef }
}


/** 跟踪 `/plugins/`、`/vendor/` 模块请求，等首屏客户端插件模块加载稳定再做切 profile/卸载。 */
const pageModuleActivity = new WeakMap()
function trackClientModuleActivity(page) {
  const state = { pending: 0, started: 0 }
  const pending = new Set()
  const isModuleRequest = (url) => {
    try {
      const pathname = new URL(url).pathname
      return pathname.startsWith('/plugins/') || pathname.startsWith('/vendor/')
    } catch {
      return false
    }
  }
  page.on('request', (request) => {
    if (!isModuleRequest(request.url())) return
    pending.add(request)
    state.started += 1
    state.pending = pending.size
  })
  const done = (request) => {
    if (!pending.delete(request)) return
    state.pending = pending.size
  }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  pageModuleActivity.set(page, state)
}

async function waitForClientModulesIdle(page) {
  const activity = pageModuleActivity.get(page)
  if (activity === undefined) {
    await page.waitForTimeout(2500)
    return
  }
  const began = Date.now()
  let quietSince = null
  while (Date.now() - began < 30_000) {
    if (activity.pending > 0 || activity.started === 0) {
      quietSince = null
    } else {
      if (quietSince === null) quietSince = Date.now()
      if (Date.now() - quietSince >= 750) return
    }
    // profile 没有客户端插件（或 /api/profile 失败）时不要白等 30s。
    if (activity.started === 0 && Date.now() - began >= 3000) return
    await page.waitForTimeout(100)
  }
  throw new Error('等待客户端插件模块加载完成超时')
}

async function waitForApp(page) {
  await page.waitForSelector('.bio-shell-ribbon', { timeout: 180_000 })
  await page.waitForFunction(
    () => document.querySelectorAll('.bio-shell-ribbon-tab').length > 0,
    undefined,
    { timeout: 180_000 },
  )
  assert.equal(
    await page.locator('.bio-dialog:visible').count(),
    0,
    '页面加载后不应残留确认框',
  )
  // 客户端插件异步加载期间不要立刻做会切换 profile / 卸载 Bundle 的操作（见浏览器 E2E 注释）。
  // /api/profile 已返回、标题已按当前 profile 设置：客户端插件模块即将/正在加载。
  await page.waitForFunction(() => document.title.startsWith('BiO · '), undefined, { timeout: 180_000 })
  await waitForClientModulesIdle(page)
}

async function openSettings(page, sectionId) {
  const openDrawer = page.locator('.bio-settings.is-open')
  if ((await openDrawer.count()) === 0) {
    await page.locator('.bio-shell-ribbon-tab[data-tab="file"]').first().click()
    await page.locator('button[data-command="bio.file.settings"]').first().click()
    await page.waitForSelector('.bio-settings.is-open', { timeout: 30_000 })
  }
  await page
    .locator(`button.bio-settings-nav-item[data-section="${sectionId}"]`)
    .first()
    .waitFor({ timeout: 30_000 })
  await page.locator(`button.bio-settings-nav-item[data-section="${sectionId}"]`).first().click()
  await waitForClientModulesIdle(page)
}

async function pageProfile(page) {
  return page.evaluate(async () => {
    const response = await fetch('/api/profile', { headers: { accept: 'application/json' } })
    return { status: response.status, body: await response.json() }
  })
}

async function pageJson(page, pathname) {
  return page.evaluate(async (path) => {
    const response = await fetch(path, { headers: { accept: 'application/json' } })
    return { status: response.status, body: await response.json() }
  }, pathname)
}

async function reloadVia(page, action) {
  const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 240_000 })
  await action()
  await navigation
  await waitForApp(page)
}

async function waitForBundle(page, bundleApiId, action, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs
  let lastStatus = ''
  while (Date.now() < deadline) {
    const status = (
      await page
        .locator('[data-role="bundles-status"]')
        .first()
        .innerText()
        .catch(() => '')
    ).trim()
    if (status !== '') lastStatus = status
    if (/操作失败|失败：|失败:/.test(status)) throw new Error(`Bundle 操作失败：${status}`)
    const row = page.locator(`[data-role="bundles-table"] tr[data-bundle-id="${bundleApiId}"]`).first()
    if (action === 'installed') {
      if ((await row.locator('button[data-action="switch-bundle"]').count()) > 0) return status
    } else if (action === 'removed') {
      if ((await row.locator('button[data-action="install-bundle"]').count()) > 0) return status
    }
    await page.waitForTimeout(250)
  }
  throw new Error(`等待 Bundle ${bundleApiId} ${action} 超时；最后状态：${lastStatus}`)
}

async function main() {
  log(`仓库：${REPO}；模式：${mode}；上游 registry：${harness.upstreamRegistry}`)
  const stageAppDir = join(STAGE_DIR, 'app')
  const stageServerEntry = join(STAGE_DIR, 'resources', 'server', 'dist', 'server.js')
  let executablePath
  let appArgs
  if (mode === 'stage') {
    assert.ok(existsSync(join(stageAppDir, 'dist', 'main.js')), `stage 应用不存在：${stageAppDir}`)
    assert.ok(existsSync(stageServerEntry), `stage 服务端不存在：${stageServerEntry}`)
    executablePath = resolveStageElectron()
    appArgs = [...SOFTWARE_GL_ARGS, stageAppDir]
  } else {
    executablePath = resolvePackagedApp()
    appArgs = [...SOFTWARE_GL_ARGS]
    log(`打包应用：${executablePath}`)
  }

  harness.ensureBuild()
  const packed = harness.packWorkspacePackages(dirs.tarballs)
  registry = await harness.createLocalRegistry({
    packages: packed,
    upstream: harness.upstreamRegistry,
    workspacePackageNames: harness.workspaceNames,
  })
  log(`本地 registry：${registry.baseUrl}（workspace 包 ${packed.size} 个）`)
  harness.writeProjectNpmrc(dirs.bundles, registry.baseUrl)
  harness.writeProjectNpmrc(dirs.plugins, registry.baseUrl)
  harness.writeManagedPackageJson(dirs.bundles, 'bio-e2e-desktop-bundles')
  harness.writeManagedPackageJson(dirs.plugins, 'bio-e2e-desktop-plugins')

  if (mode === 'stage') {
    // stage（未打包）时 process.resourcesPath 是 Electron 自己的 resources，
    // seedBundledDefaultBundle 找不到 bundled-bundles；用真实 CLI 安装 modeling 作为
    // bootstrap（与浏览器 E2E 同口径），UI 之后再安装 struct。
    const modelingDef = harness.BUNDLE_DEFS.modeling
    const modelingPkg = packed.get(modelingDef.packageName)
    const bootstrapStarted = Date.now()
    const env = serverEnvBase(registry.baseUrl)
    env.BIO_SERVER_ENTRY = stageServerEntry
    const bootstrap = await harness.runCliJsonAsync(
      [
        'bundle',
        'install',
        `${modelingDef.packageName}@${modelingPkg.version}`,
        '--bundles-dir',
        dirs.bundles,
        '--registry',
        registry.baseUrl,
        '--json',
      ],
      env,
      'CLI 安装 bootstrap Bundle modeling',
    )
    assert.equal(bootstrap.ok, true, 'CLI 安装 bootstrap Bundle 失败')
    recordTiming('CLI 安装 bootstrap Bundle modeling（stage 模式）', bootstrapStarted)
  }

  const launchEnv = buildLaunchEnv(registry.baseUrl)
  let context = await launchDesktop({
    label: 'initial',
    env: launchEnv,
    executablePath,
    appArgs,
  })
  app = context.app
  let page = context.page
  await waitForApp(page)
  const title = await page.title()
  assert.ok(title.startsWith('BiO'), `主窗口标题应以 BiO 开头：${title}`)
  log(`主窗口已加载：${title}（${page.url()}）`)

  // 桌面专有：真实 electron 窗口 + app/resources 路径 + 内置服务端。
  const info = await app.evaluate((electronModule) => {
    const { app: electronApp, BrowserWindow } = electronModule
    return {
      isPackaged: electronApp.isPackaged,
      appPath: electronApp.getAppPath(),
      resourcesPath: process.resourcesPath,
      name: electronApp.getName(),
      windows: BrowserWindow.getAllWindows().map((window) => ({
        title: window.getTitle(),
        visible: window.isVisible(),
        url: window.webContents.getURL(),
      })),
    }
  })
  assert.ok(info.windows.length >= 1, '应至少有一个真实 Electron 窗口')
  assert.equal(info.windows[0].visible, true, '主窗口应可见')
  assert.ok(info.windows[0].url.startsWith('http://127.0.0.1:'), `主窗口应加载本地服务端：${info.windows[0].url}`)
  log(`Electron 窗口：${info.windows.length} 个；资源目录：${info.resourcesPath}`)

  if (mode === 'packaged') {
    assert.equal(info.isPackaged, true, '打包模式 app.isPackaged 应为 true')
    assert.equal(info.name, 'BiO', '应用名应为 BiO')
    const resources = info.resourcesPath
    assert.ok(
      existsSync(join(resources, 'server', 'dist', 'server.js')),
      `打包产物缺少内置服务端：${join(resources, 'server', 'dist', 'server.js')}`,
    )
    assert.ok(
      existsSync(
        join(
          resources,
          'bundled-bundles',
          'node_modules',
          '@building-in-one',
          'bio-bundle-modeling',
          'bundle.json',
        ),
      ),
      '打包产物缺少 bundled-bundles（默认三维建模 Bundle）',
    )
    // 未经 CLI 安装，modeling 只能来自「服务端自身内置插件」或
    // 「resources/bundled-bundles 播种」。两者都依赖打包产物路径正确。
    const seededModeling = existsSync(
      join(dirs.bundles, 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'bundle.json'),
    )
    const builtInModeling = existsSync(
      join(resources, 'server', 'node_modules', '@building-in-one', 'bio-plugin-cad3d', 'package.json'),
    )
    assert.ok(
      seededModeling || builtInModeling,
      '首次启动应有 modeling 工作台：内置 server 插件或 resources/bundled-bundles 播种',
    )
    log(
      `✓ 打包应用 resources/server 与 bundled-bundles 存在；modeling 来源=` +
        (seededModeling ? 'resources/bundled-bundles 播种' : '内置 server 插件'),
    )
  } else {
    assert.equal(info.isPackaged, false, 'stage 模式 app.isPackaged 应为 false')
    assert.equal(launchEnv.BIO_DESKTOP_SERVER_ENTRY, stageServerEntry)
    log('✓ stage 应用通过 BIO_DESKTOP_SERVER_ENTRY 启动 stage 内置服务端')
  }

  // 内置服务端确实由桌面壳拉起（Linux /proc 证据）。
  if (existsSync('/proc') && context.processRef !== undefined) {
    try {
      const descendants = listDescendants(context.processRef.pid)
      const serverCommands = descendants
        .map((pid) => describeProcess(pid))
        .filter((command) => command.includes('server/dist/server.js'))
      assert.ok(serverCommands.length > 0, '桌面主进程应拉起内置 server 子进程')
      if (mode === 'packaged') {
        assert.ok(
          serverCommands.some((command) => command.includes(join(info.resourcesPath, 'server', 'dist', 'server.js'))),
          `内置服务端应来自 resources/server：${serverCommands.join(' | ')}`,
        )
      }
      log(`✓ 服务端子进程已确认：${serverCommands[0].slice(0, 160)}…`)
    } catch (error) {
      warn(`/proc 进程树检查跳过：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 初始 profile = modeling，健康检查与 /api/bundles 正常。
  const health = await fetch(new URL('/api/health', page.url()), { signal: AbortSignal.timeout(15_000) })
  assert.equal(health.status, 200, '内置服务端 /api/health 应返回 200')
  const healthBody = await health.json()
  assert.equal(healthBody.profile, 'modeling', '首次启动默认工作台应为 modeling')
  const initialBundles = await pageJson(page, '/api/bundles')
  const modelingInstalled = (initialBundles.body?.installedBundles ?? []).some((bundle) => bundle.id === 'modeling')
  const modelingAvailable = (initialBundles.body?.availableProfiles ?? []).some((profile) => profile.id === 'modeling')
  assert.ok(
    modelingInstalled || modelingAvailable,
    '内置服务端应提供 modeling 工作台（内置 profile 或已安装 Bundle）',
  )
  assert.equal((await pageProfile(page)).body.profile?.id, 'modeling', '初始 profile 应为 modeling')

  // 通过桌面 UI 安装 struct。
  const structDef = harness.BUNDLE_DEFS.struct
  await openSettings(page, 'bio.bundles.manage')
  await page.waitForSelector('[data-role="bundles-table"] tbody tr', { timeout: 60_000 })
  const row = page.locator('[data-role="bundles-table"] tr[data-bundle-id="struct"]').first()
  await row.waitFor({ timeout: 60_000 })
  const installButton = row.locator('button[data-action="install-bundle"]')
  await installButton.waitFor({ timeout: 60_000 })
  const installStarted = Date.now()
  await installButton.click()
  const installStatus = await waitForBundle(page, 'struct', 'installed')
  recordTiming(`桌面 UI 安装 ${structDef.packageName}`, installStarted)
  assert.match(installStatus, /安装完成|已安装|重启/, `安装成功状态应在界面上可见，实际：${installStatus}`)
  const installedRowText = await row.innerText()
  assert.ok(installedRowText.includes(structDef.packageName), 'Bundle 行应显示包名')
  assert.ok(installedRowText.includes('npm Bundle'), 'Bundle 行应显示来源 npm Bundle')
  assert.ok(installedRowText.includes('已安装'), 'Bundle 行应显示已安装')
  const bundleDir = join(dirs.bundles, 'node_modules', ...structDef.packageName.split('/'))
  assert.ok(existsSync(join(bundleDir, 'bundle.json')), '安装后应存在 Bundle bundle.json')
  assert.ok(
    context.sseResponses.some((item) => item.pathname === '/api/bundles/install' && item.status === 200),
    '应观察到真实 Bundle 安装 SSE 响应',
  )
  log('✓ 桌面 UI 从真实 registry 安装 struct（SSE 成功、列表显示）')

  // 切换到 struct：确认框 + 整页重载。
  await row.locator('button[data-action="switch-bundle"]').click()
  const switchDialog = page.locator('.bio-dialog').filter({ hasText: '切换专业工作台' })
  await switchDialog.waitFor({ timeout: 30_000 })
  const switchStarted = Date.now()
  await reloadVia(page, async () => {
    await switchDialog.getByRole('button', { name: '切换并刷新', exact: true }).click()
  })
  recordTiming('桌面 UI 切换到 struct（整页重载）', switchStarted)
  const switched = await pageProfile(page)
  assert.equal(switched.body.profile?.id, 'struct', '切换后应激活 struct')
  assert.equal((switched.body.failed ?? []).length, 0, '切换后不应有装配失败')
  assert.equal(switched.body.capabilities?.structAnalysis, true, 'struct 必须装配结构分析能力')
  // 真实求解（旧 runtime/fiber 失败路径）。
  const solveStarted = Date.now()
  const solve = await page.evaluate(async () => {
    const response = await fetch('/api/solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: 'portal-frame' }),
    })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { status: response.status, body }
  })
  assert.equal(solve.status, 200, `切换后求解失败：HTTP ${solve.status}`)
  assert.equal(solve.body?.solverId, 'femrs', '求解应由 femrs 完成')
  assert.ok(
    solve.body?.cases !== null &&
      typeof solve.body?.cases === 'object' &&
      !Array.isArray(solve.body.cases) &&
      Object.keys(solve.body.cases).length > 0,
    '求解应返回工况',
  )
  recordTiming('桌面切换后 struct 求解冒烟', solveStarted)
  log('✓ 桌面切换到 struct 工作台，求解（femrs）正常')

  // 重启桌面应用，验证安装 + 激活 profile 持久化。
  await app.close()
  app = undefined
  context = await launchDesktop({
    label: 'restart',
    env: launchEnv,
    executablePath,
    appArgs,
  })
  app = context.app
  page = context.page
  await waitForApp(page)
  const afterRestart = await pageProfile(page)
  assert.equal(afterRestart.body.profile?.id, 'struct', '重启桌面应用后应恢复 struct')
  await openSettings(page, 'bio.bundles.manage')
  const rowAfterRestart = page.locator('[data-role="bundles-table"] tr[data-bundle-id="struct"]').first()
  await rowAfterRestart.waitFor({ timeout: 60_000 })
  assert.match(await rowAfterRestart.innerText(), /当前 Profile/, '重启后设置页应显示 struct 当前 Profile')
  log('✓ 重启桌面应用后，struct 安装与激活 profile 持久化')

  // UI 卸载当前激活的 struct：回退 modeling + 目录清理。
  await rowAfterRestart.locator('button[data-action="remove-bundle"]').click()
  const removeDialog = page.locator('.bio-dialog').filter({ hasText: '卸载 Bundle' })
  await removeDialog.waitFor({ timeout: 30_000 })
  assert.ok((await removeDialog.innerText()).includes(structDef.profileId), '卸载确认框应显示 Bundle id')
  const removeStarted = Date.now()
  await reloadVia(page, async () => {
    await removeDialog.getByRole('button', { name: '确认卸载', exact: true }).click()
  })
  recordTiming('桌面 UI 卸载激活 Bundle struct（回退 + 重载）', removeStarted)
  const fallback = await pageProfile(page)
  assert.equal(fallback.body.profile?.id, 'modeling', '卸载激活的 struct 后应回退 modeling')
  assert.equal((fallback.body.failed ?? []).length, 0, '回退后不应有装配失败')
  assert.ok(!existsSync(bundleDir), '卸载后 Bundle 目录应被清理')
  const bundlesAfterRemove = await pageJson(page, '/api/bundles')
  assert.ok(
    !(bundlesAfterRemove.body?.installedBundles ?? []).some((bundle) => bundle.id === 'struct'),
    '卸载后 /api/bundles 仍列出 struct',
  )
  await openSettings(page, 'bio.bundles.manage')
  const rowAfterRemove = page.locator('[data-role="bundles-table"] tr[data-bundle-id="struct"]').first()
  await rowAfterRemove.waitFor({ timeout: 60_000 })
  assert.equal(await rowAfterRemove.locator('button[data-action="install-bundle"]').count(), 1)
  assert.match(await rowAfterRemove.innerText(), /按需安装/, '卸载后 Bundle 应恢复按需安装')
  log('✓ 桌面 UI 卸载激活 Bundle struct：回退 modeling、目录清理、列表恢复')

  // 证据：本地 registry 真实下载；页面零未捕获异常。
  const stats = registry.getStats()
  assert.ok(
    (stats.tarballs[structDef.packageName] ?? 0) > 0,
    `本地 registry 未记录 ${structDef.packageName} 的 tarball 下载`,
  )
  const expectedFemrsPkg = harness.expectedFemrsKernelPackage()
  assert.ok(
    (stats.proxied[expectedFemrsPkg] ?? 0) > 0,
    `本地 registry 未代理 ${expectedFemrsPkg}`,
  )
  assert.ok(
    (stats.proxied['@building-in-one/draft-wasm'] ?? 0) > 0,
    '本地 registry 未代理 draft-wasm',
  )
  assert.equal(allPageErrors.length, 0, `桌面页面出现未捕获异常：\n${allPageErrors.join('\n')}`)
  const allowedConsoleErrors = [
    'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
    // 测试会主动重启/关闭服务端（浏览器重启 ↔ Electron 退出）：旧页面上的
    // EventSource / 轮询连接被断开是预期现象。
    'Failed to load resource: net::ERR_CONNECTION_REFUSED',
    'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING',
  ]
  const unexpectedConsoleErrors = allConsoleErrors.filter(
    (text) => !allowedConsoleErrors.some((allowed) => text.includes(allowed)),
  )
  assert.deepEqual(
    unexpectedConsoleErrors,
    [],
    `桌面出现非预期 console error：\n${unexpectedConsoleErrors.join('\n')}`,
  )
  for (const logFile of appLogFiles) {
    if (!existsSync(logFile)) continue
    const text = readFileSync(logFile, 'utf8')
    assert.doesNotMatch(text, /服务端退出码|服务端启动超时|启动失败/, `桌面日志出现启动/服务端失败：${logFile}`)
  }
  log(`✓ 真实网络证据与桌面日志检查通过（Electron 日志：${appLogFiles.join(', ')}）`)

  log(`✅ Electron 桌面 E2E 通过（${mode}，总耗时 ${harness.formatDuration(Date.now() - startedAt)}）`)
  for (const timing of timings) {
    log(`  - ${timing.label}: ${harness.formatDuration(timing.elapsed)}`)
  }
  if (warnings.length > 0) {
    log('告警：')
    for (const message of warnings) log(`  - ${message}`)
  }
  if (keep) log(`--keep：临时目录保留在 ${tempRoot}`)
}

let exitCode = 0
try {
  await main()
} catch (error) {
  exitCode = 1
  console.error('')
  console.error('[desktop-e2e] ❌ 失败')
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  if (browserLog !== '') console.error(`[desktop-e2e] Electron 日志（tail）：\n${browserLog.split('\n').slice(-80).join('\n')}`)
  if (registry !== undefined) {
    console.error('[desktop-e2e] 本地 registry 统计：')
    console.error(JSON.stringify(registry.getStats(), null, 2))
  }
  console.error(`[desktop-e2e] 临时目录：${tempRoot}${keep ? '（保留）' : '（失败后仍会清理）'}`)
} finally {
  if (app !== undefined) {
    try {
      await app.close()
    } catch {
      // ignore
    }
  }
  if (registry !== undefined) {
    try {
      await registry.close()
    } catch {
      // ignore
    }
  }
  if (!keep) rmSync(tempRoot, { recursive: true, force: true })
}
process.exit(exitCode)
