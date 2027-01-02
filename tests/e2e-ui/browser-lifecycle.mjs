#!/usr/bin/env node
/**
 * 浏览器设置页真实安装生命周期 E2E（真实本地 npm registry + 隔离服务端 + 真实 UI）。
 *
 * 覆盖（不 mock fetch / SSE，全部经真实浏览器界面操作）：
 *   1. 打开桌面同款设置页「Bundle」，从真实本地 registry 安装
 *      `@building-in-one/bio-bundle-struct`（以及 `cad` 等），等待真实 SSE 进度与
 *      成功状态，验证 Bundle 出现在列表中；
 *   2. 通过对话框切换到新安装的工作台（整页重载），断言新 profile 能力健康；
 *      struct 额外做一次真实 `/api/solve` 冒烟，确保装入 Bundle 的 fem-wasm 可用
 *      （0.1.1 的旧 runtime / fiber 失败路径）；
 *   3. 浏览器刷新 + 服务端重启后验证安装与激活 profile 持久化；
 *   4. 通过 UI 卸载当前激活 Bundle（确认框），验证回退到默认工作台、列表恢复为
 *      「按需安装」且 Bundle 目录被清理；
 *   5. 插件：通过设置页从真实 registry 安装 `@building-in-one/bio-example-hello-plugin`，
 *      验证列表、UI 启用/禁用（含确认框与整页重载）、重启持久化、卸载与清理；
 *   6. 断言本地 registry 真实下载了 tarball/metadata，并打印耗时。
 *
 * 用法（仓库根目录；先 `pnpm run build`）：
 *   node tests/e2e-ui/browser-lifecycle.mjs --bundles struct,cad
 *   node tests/e2e-ui/browser-lifecycle.mjs --keep --temp-root .ui-e2e-tmp
 *
 * 依赖（仅测试）：`tests/e2e-ui` 下的 Playwright，不进入 workspace 生产依赖。
 * 默认上游 registry 为 registry.npmjs.org（npmmirror 目前缺 draft-wasm）；
 * 可用 `--upstream-registry` 或 `BIO_E2E_UPSTREAM_REGISTRY` 覆盖。
 * 浏览器二进制默认用 Playwright 自带 Chromium；本地可用 `BIO_CHROME` 指定。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')

const argv = process.argv.slice(2)
const hasFlag = (flag) => argv.includes(flag)
const flagValue = (flag) => {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}
const keep = hasFlag('--keep')
const headed = hasFlag('--headed')
const bundleFlag = flagValue('--bundles')
const UI_BUNDLE_DEFAULT = ['struct', 'cad']
const requestedUiBundles =
  bundleFlag === undefined || bundleFlag === 'all'
    ? bundleFlag === 'all'
      ? ['struct', 'cad', 'arch-scheme', 'bim']
      : [...UI_BUNDLE_DEFAULT]
    : bundleFlag
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')

// 默认上游 registry 用 npmjs（npmmirror 缺 @building-in-one/draft-wasm）。
// 这两个环境变量必须在本模块 import harness 之前设置（动态 import 见下）。
if (flagValue('--upstream-registry') === undefined && process.env.BIO_E2E_UPSTREAM_REGISTRY === undefined) {
  process.env.BIO_E2E_UPSTREAM_REGISTRY = 'https://registry.npmjs.org'
}
// 若未显式指定 --bundles，让共享 harness 也只打包 UI 要用的 Bundle（+ bootstrap）。
if (bundleFlag === undefined) {
  process.argv.push('--bundles', UI_BUNDLE_DEFAULT.join(','))
}

const harness = await import('../../scripts/e2e-bundle-plugin-lifecycle.mjs')
const { chromium } = await import('playwright')

const log = (message) => console.log(`[ui-e2e] ${message}`)
const warnings = []
const warn = (message) => {
  warnings.push(message)
  console.warn(`[ui-e2e] ⚠ ${message}`)
}
const timings = []
const recordTiming = (label, startedAt) => {
  const elapsed = Date.now() - startedAt
  timings.push({ label, elapsed })
  log(`  ⏱ ${label}: ${harness.formatDuration(elapsed)}`)
  return elapsed
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

function resolveChromiumExecutable() {
  const envPath = process.env.BIO_CHROME?.trim()
  if (envPath !== undefined && envPath !== '') {
    if (!existsSync(envPath)) throw new Error(`BIO_CHROME 指向的浏览器不存在：${envPath}`)
    return envPath
  }
  let bundled
  try {
    bundled = chromium.executablePath()
  } catch {
    bundled = undefined
  }
  if (typeof bundled === 'string' && existsSync(bundled)) return bundled
  // 本地开发机可能装了与 package.json 不同小版本的 Playwright 浏览器缓存。
  const cacheRoot = join(homedir(), '.cache', 'ms-playwright')
  if (existsSync(cacheRoot)) {
    const candidates = readdirSync(cacheRoot)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse()
      .flatMap((name) => [
        join(cacheRoot, name, 'chrome-linux64', 'chrome'),
        join(cacheRoot, name, 'chrome-linux', 'chrome'),
      ])
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        warn(`Playwright 自带浏览器不存在，改用缓存中的 ${candidate}`)
        return candidate
      }
    }
  }
  return undefined
}

const startedAt = Date.now()
let browser
let registry
let server
let serverCount = 0
const serverLogFiles = []
const tempRootBase =
  harness.tempRootOption !== undefined ? resolve(harness.tempRootOption) : tmpdir()
if (harness.tempRootOption !== undefined) mkdirSync(tempRootBase, { recursive: true })
const tempRoot = mkdtempSync(join(tempRootBase, 'bio-ui-e2e-'))
const dirs = {
  tempRoot,
  tarballs: join(tempRoot, 'tarballs'),
  server: join(tempRoot, 'server'),
  bundles: join(tempRoot, 'bundles'),
  plugins: join(tempRoot, 'plugins'),
  data: join(tempRoot, 'data'),
  logs: join(tempRoot, 'logs'),
  npmCache:
    harness.npmCacheOption !== undefined
      ? resolve(harness.npmCacheOption)
      : join(tempRoot, 'npm-cache'),
}
for (const dir of [dirs.tarballs, dirs.bundles, dirs.plugins, dirs.data, dirs.logs, dirs.npmCache]) {
  mkdirSync(dir, { recursive: true })
}

const serverEnvBase = (registryUrl) => ({
  ...process.env,
  HOME: tempRoot,
  USERPROFILE: tempRoot,
  APPDATA: tempRoot,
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
  // 关键隔离：空串 + 隔离 HOME/APPDATA 让服务端不从仓库/环境找内核，只能从已安装 Bundle 解析。
  FEMRS_MODULE: '',
  FEMRS_SIDECAR_BIN: '',
  DRAFT_MODULE: '',
  BIO_DRAFT_MODULE: '',
  DRAFT_GEOM_MODULE: '',
  ...(existsSync(harness.originalNpmrc) ? { npm_config_userconfig: harness.originalNpmrc } : {}),
})

async function startServer(label, { profile, envOverrides = {}, registryUrl }) {
  serverCount += 1
  const logFile = join(dirs.logs, `server-${serverCount}-${label}.log`)
  serverLogFiles.push(logFile)
  const env = { ...serverEnvBase(registryUrl), ...envOverrides }
  if (profile === undefined) delete env.BIO_PROFILE
  else env.BIO_PROFILE = profile
  const handle = await harness.startIsolatedServer({
    serverRoot: dirs.server,
    serverEntry: join(dirs.server, 'dist', 'server.js'),
    env,
    label,
    logFile,
  })
  log(`服务端 #${serverCount} 已启动（${handle.baseUrl}，profile=${profile ?? 'persisted/default'}）`)
  return handle
}

/** 打开设置页：真实走 Ribbon「文件 → 设置」→ 左侧分区；已打开时直接切分区。 */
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
    '页面加载后不应残留上一轮确认框',
  )
  // 客户端插件是异步动态 import 的；切 profile / 卸载 Bundle 会让旧页面正在加载的
  // clientDirs 失效（瞬态 404/403），也可能与 location.replace 的导航抖动。
  // 等首屏模块请求稳定后再让测试执行会改 profile 的操作。
  // /api/profile 已返回、标题已按当前 profile 设置：客户端插件模块即将/正在加载。
  await page.waitForFunction(() => document.title.startsWith('BiO · '), undefined, { timeout: 180_000 })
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

async function clickConfirm(page, dialogText, buttonName) {
  const dialog = page.locator('.bio-dialog').filter({ hasText: dialogText })
  await dialog.waitFor({ timeout: 30_000 })
  await dialog.getByRole('button', { name: buttonName, exact: true }).click()
}

/**
 * 轮询 Bundle 行/状态：安装或卸载成功后整页重载或行刷新，失败时状态 chip 给错误。
 * `check` 返回 true 表示成功；同时把失败状态及时抛出，避免空等超时。
 */
async function waitFor(page, label, check, timeoutMs = 300_000) {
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
    if (/操作失败|失败：|失败:/.test(status) && !/已安装/.test(status)) {
      throw new Error(`${label} 失败：${status}`)
    }
    if (await check()) return
    await page.waitForTimeout(250)
  }
  throw new Error(`${label} 超时（${timeoutMs}ms）；最后状态：${lastStatus}`)
}

async function bundleRow(page, bundleId) {
  return page
    .locator(`[data-role="bundles-table"] tr[data-bundle-id="${bundleId}"]`)
    .first()
}

async function installBundleViaUi(page, def) {
  const row = await bundleRow(page, def.profileId)
  await row.waitFor({ timeout: 60_000 })
  const installButton = row.locator('button[data-action="install-bundle"]')
  await installButton.waitFor({ timeout: 60_000 })
  const startedAt = Date.now()
  await installButton.click()
  await waitFor(
    page,
    `安装 ${def.packageName}`,
    async () => (await row.locator('button[data-action="switch-bundle"]').count()) > 0,
  )
  recordTiming(`UI 安装 ${def.packageName}`, startedAt)
  const status = (await page.locator('[data-role="bundles-status"]').first().innerText()).trim()
  assert.match(status, /安装完成|已安装|重启/, `安装成功状态应在界面上可见，实际：${status}`)
  const rowText = await row.innerText()
  assert.ok(rowText.includes(def.packageName), `Bundle 行应显示包名 ${def.packageName}`)
  assert.ok(rowText.includes('npm Bundle'), `Bundle 行应显示来源 npm Bundle：${rowText}`)
  assert.ok(rowText.includes('已安装'), `Bundle 行应显示已安装：${rowText}`)
  const bundleDir = join(dirs.bundles, 'node_modules', ...def.packageName.split('/'))
  assert.ok(existsSync(join(bundleDir, 'bundle.json')), `安装后应存在 ${bundleDir}/bundle.json`)
}

async function switchToBundleViaUi(page, def) {
  const row = await bundleRow(page, def.profileId)
  await row.locator('button[data-action="switch-bundle"]').click()
  const dialog = page.locator('.bio-dialog').filter({ hasText: '切换专业工作台' })
  await dialog.waitFor({ timeout: 30_000 })
  assert.ok(
    (await dialog.innerText()).includes(def.profileId),
    `切换确认框应显示目标 profile：${def.profileId}`,
  )
  const startedAt = Date.now()
  await reloadVia(page, async () => {
    await dialog.getByRole('button', { name: '切换并刷新', exact: true }).click()
  })
  recordTiming(`UI 切换到 ${def.profileId}`, startedAt)
  const { status, body: profile } = await pageProfile(page)
  assert.equal(status, 200, '切换后 /api/profile 应返回 200')
  assert.equal(profile.profile?.id, def.profileId, `应激活 ${def.profileId}`)
  assert.equal(
    (profile.failed ?? []).length,
    0,
    `切换后不应有装配失败：${JSON.stringify(profile.failed)}`,
  )
  return profile
}

async function assertBundleCapability(page, bundleId, profile) {
  if (bundleId === 'struct') {
    assert.equal(profile.capabilities?.structAnalysis, true, 'struct profile 必须装配结构分析能力')
    assert.ok(
      (profile.plugins ?? []).includes('bio-plugin-struct-workbench'),
      'struct profile 应包含 bio-plugin-struct-workbench',
    )
    // 真实求解：0.1.1 的旧 runtime/fiber 构造失败会在这里暴露。
    const startedAt = Date.now()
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
    assert.equal(solve.status, 200, `struct 切换后求解失败：HTTP ${solve.status}`)
    assert.equal(solve.body?.solverId, 'femrs', '求解应由 femrs 适配器完成')
    assert.ok(
      solve.body?.cases !== null &&
        typeof solve.body?.cases === 'object' &&
        !Array.isArray(solve.body.cases) &&
        Object.keys(solve.body.cases).length > 0,
      '求解响应应包含工况结果',
    )
    recordTiming('UI 切换后 struct 求解冒烟（femrs / portal-frame）', startedAt)
  }
  if (bundleId === 'cad') {
    assert.equal(profile.capabilities?.cad, true, 'cad profile 必须装配 CAD 能力')
    assert.ok((profile.plugins ?? []).includes('bio-plugin-cad'), 'cad profile 应包含 bio-plugin-cad')
  }
}

async function removeActiveBundleViaUi(page, def) {
  await openSettings(page, 'bio.bundles.manage')
  const row = await bundleRow(page, def.profileId)
  await row.waitFor({ timeout: 60_000 })
  await row.locator('button[data-action="remove-bundle"]').click()
  const dialog = page.locator('.bio-dialog').filter({ hasText: '卸载 Bundle' })
  await dialog.waitFor({ timeout: 30_000 })
  assert.ok(
    (await dialog.innerText()).includes(def.profileId),
    `卸载确认框应显示 Bundle id ${def.profileId}`,
  )
  const startedAt = Date.now()
  await reloadVia(page, async () => {
    await dialog.getByRole('button', { name: '确认卸载', exact: true }).click()
  })
  recordTiming(`UI 卸载激活 Bundle ${def.profileId}（回退并重载）`, startedAt)
  const { body: profile } = await pageProfile(page)
  assert.notEqual(profile.profile?.id, def.profileId, '卸载激活 Bundle 后不应仍是该 profile')
  assert.equal((profile.failed ?? []).length, 0, '回退后不应有装配失败')
  const bundleDir = join(dirs.bundles, 'node_modules', ...def.packageName.split('/'))
  assert.ok(!existsSync(bundleDir), `卸载后 Bundle 目录应被清理：${bundleDir}`)
  const bundles = await pageJson(page, '/api/bundles')
  assert.equal(bundles.status, 200)
  assert.ok(
    !(bundles.body?.installedBundles ?? []).some((bundle) => bundle.id === def.profileId),
    `卸载后 /api/bundles 仍列出 ${def.profileId}`,
  )
  await openSettings(page, 'bio.bundles.manage')
  const rowAfter = await bundleRow(page, def.profileId)
  await rowAfter.waitFor({ timeout: 60_000 })
  assert.equal(
    await rowAfter.locator('button[data-action="remove-bundle"]').count(),
    0,
    '卸载后不应再有卸载按钮',
  )
  assert.equal(
    await rowAfter.locator('button[data-action="switch-bundle"]').count(),
    0,
    '卸载后不应再有切换按钮',
  )
  assert.equal(
    await rowAfter.locator('button[data-action="install-bundle"]').count(),
    1,
    '卸载后 Bundle 应恢复为「按需安装」',
  )
  const rowText = await rowAfter.innerText()
  assert.ok(rowText.includes('按需安装'), `卸载后状态应为按需安装：${rowText}`)
  return profile
}

async function pluginRow(page, pluginId, tableRole) {
  return page
    .locator(`[data-role="${tableRole}"] tr[data-plugin-id="${pluginId}"]`)
    .first()
}

async function openPluginSection(page) {
  await openSettings(page, 'bio.plugins.manage')
  await page.waitForSelector('[data-role="plugin-manager-table"] tbody tr', { timeout: 60_000 })
}

async function main() {
  log(`仓库：${REPO}`)
  log(`UI Bundle：${requestedUiBundles.join(', ')}；上游 registry：${harness.upstreamRegistry}`)
  if (requestedUiBundles.some((id) => !Object.hasOwn(harness.BUNDLE_DEFS, id))) {
    throw new Error(`未知 Bundle：${requestedUiBundles.join(', ')}`)
  }
  assert.ok(requestedUiBundles.includes('struct'), '浏览器 UI E2E 必须覆盖 struct Bundle')
  if (!requestedUiBundles.includes('cad')) {
    warn('本次 --bundles 未包含 cad；CI 默认应覆盖 struct + cad')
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
  harness.writeManagedPackageJson(dirs.bundles, 'bio-e2e-ui-bundles')
  harness.writeManagedPackageJson(dirs.plugins, 'bio-e2e-ui-plugins')
  const serverEntry = harness.prepareIsolatedServerRoot(dirs.server)

  // bootstrap：服务端必须先有可运行 profile；modeling 之后作为回退工作台。
  const modelingDef = harness.BUNDLE_DEFS.modeling
  const modelingPacked = packed.get(modelingDef.packageName)
  const bootstrapStarted = Date.now()
  const bootstrap = await harness.runCliJsonAsync(
    [
      'bundle',
      'install',
      `${modelingDef.packageName}@${modelingPacked.version}`,
      '--bundles-dir',
      dirs.bundles,
      '--registry',
      registry.baseUrl,
      '--json',
    ],
    { ...serverEnvBase(registry.baseUrl), BIO_SERVER_ENTRY: serverEntry },
    'CLI 安装 bootstrap Bundle modeling',
  )
  assert.equal(bootstrap.ok, true, 'CLI 安装 bootstrap Bundle 失败')
  recordTiming('CLI 安装 bootstrap Bundle modeling', bootstrapStarted)

  server = await startServer('bootstrap-modeling', {
    profile: 'modeling',
    registryUrl: registry.baseUrl,
  })
  await harness.expectJsonOk(server.baseUrl, '/api/health')

  const executablePath = resolveChromiumExecutable()
  browser = await chromium.launch({
    headless: !headed,
    ...(executablePath !== undefined ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  trackClientModuleActivity(page)
  const pageErrors = []
  const consoleErrors = []
  const sseResponses = []
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack ?? error)))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('response', (response) => {
    try {
      const pathname = new URL(response.url()).pathname
      if (
        (pathname === '/api/bundles/install' || pathname === '/api/plugins/install') &&
        (response.headers()['content-type'] ?? '').includes('text/event-stream')
      ) {
        sseResponses.push({ pathname, status: response.status() })
      }
    } catch {
      // ignore malformed URL
    }
  })

  async function gotoApp(baseUrl) {
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 180_000 })
    await waitForApp(page)
  }

  await gotoApp(server.baseUrl)
  log(`应用已加载：${await page.title()}`)
  assert.equal((await pageProfile(page)).body.profile?.id, 'modeling', '初始 profile 应为 modeling')

  // ── 1. 通过真实 UI 安装、切换、重启持久化、卸载 struct ──
  const structDef = harness.BUNDLE_DEFS.struct
  await openSettings(page, 'bio.bundles.manage')
  await page.waitForSelector('[data-role="bundles-table"] tbody tr', { timeout: 60_000 })
  await installBundleViaUi(page, structDef)
  log('✓ 通过设置页从真实 registry 安装 struct（SSE 成功，行显示 npm Bundle/已安装）')

  let structProfile = await switchToBundleViaUi(page, structDef)
  await assertBundleCapability(page, 'struct', structProfile)
  log('✓ 切换到新安装的 struct 工作台；结构分析能力与真实求解正常（无旧 runtime/fiber 失败）')

  // 浏览器刷新后仍保持 struct，设置页显示“当前 Profile”。
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForApp(page)
  const afterReload = await pageProfile(page)
  assert.equal(afterReload.body.profile?.id, 'struct', '浏览器刷新后应仍为 struct')
  await openSettings(page, 'bio.bundles.manage')
  const structRowAfterReload = await bundleRow(page, 'struct')
  await structRowAfterReload.waitFor({ timeout: 60_000 })
  assert.match(
    await structRowAfterReload.innerText(),
    /当前 Profile/,
    '刷新后设置页应显示 struct 当前 Profile',
  )
  log('✓ 浏览器刷新后 struct 安装与激活状态保持')

  // 服务端重启后仍保持 struct（active-profile.json 持久化）。
  const structServerLog = readFileSync(server.logFile, 'utf8')
  await server.stop()
  server = await startServer('restart-after-struct', {
    profile: undefined,
    registryUrl: registry.baseUrl,
  })
  await gotoSettingsAfterRestart(page, server.baseUrl)
  const afterRestart = await pageProfile(page)
  assert.equal(afterRestart.body.profile?.id, 'struct', '服务端重启后应恢复 struct')
  const restartLog = readFileSync(server.logFile, 'utf8')
  assert.match(restartLog, /来源 persisted/, '重启后 profile 应来自持久化选择')
  assert.match(structServerLog, /来源 env/, '首次启动 profile 来源应为 env（BIO_PROFILE）')
  const structRowAfterRestart = await bundleRow(page, 'struct')
  await structRowAfterRestart.waitFor({ timeout: 60_000 })
  assert.match(
    await structRowAfterRestart.innerText(),
    /当前 Profile/,
    '重启后设置页仍应显示 struct 当前 Profile',
  )
  log('✓ 服务端重启后 struct 安装与激活 profile 保持')

  // 卸载当前激活的 struct：回退到 modeling、目录清理、列表恢复按需安装。
  const fallbackProfile = await removeActiveBundleViaUi(page, structDef)
  assert.equal(fallbackProfile.profile?.id, 'modeling', '卸载唯一激活的 struct 后应回退到 modeling')
  log('✓ 通过 UI 卸载激活 Bundle struct：回退 modeling、目录清理、行恢复按需安装')

  // ── 2. 其余 Bundle（默认 cad）：安装 → 切换 → 能力 → 卸载回退 ──
  for (const bundleId of requestedUiBundles.filter((id) => id !== 'struct')) {
    const def = harness.BUNDLE_DEFS[bundleId]
    await openSettings(page, 'bio.bundles.manage')
    await installBundleViaUi(page, def)
    log(`✓ 通过 UI 安装 ${bundleId}`)
    const profile = await switchToBundleViaUi(page, def)
    await assertBundleCapability(page, bundleId, profile)
    log(`✓ 切换到 ${bundleId} 成功；能力装配健康`)
    const fallback = await removeActiveBundleViaUi(page, def)
    assert.equal(fallback.profile?.id, 'modeling', `卸载激活的 ${bundleId} 后应回退 modeling`)
    log(`✓ 卸载激活 Bundle ${bundleId}：回退 modeling、目录清理`)
  }

  // ── 3. 插件：真实 registry 安装 → 列表 → 禁用/启用 → 重启 → 卸载 ──
  const pluginId = harness.PLUGIN_ID
  const pluginTarget = harness.PLUGIN_TARGET
  const pluginDir = join(dirs.plugins, 'node_modules', ...pluginTarget.split('/'))

  await openPluginSection(page)
  const pluginInput = page.locator('[data-role="plugin-install-input"]').first()
  await pluginInput.fill(pluginTarget)
  const pluginInstallStarted = Date.now()
  const installNavigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 300_000 })
  await page.locator('[data-role="plugin-install-btn"]').first().click()
  await installNavigation
  await waitForApp(page)
  recordTiming(`UI 安装外部插件 ${pluginTarget}（整页重载）`, pluginInstallStarted)
  assert.ok(existsSync(pluginDir), `插件安装目录应存在：${pluginDir}`)

  await openPluginSection(page)
  const managerRow = await pluginRow(page, pluginId, 'plugin-manager-table')
  await managerRow.waitFor({ timeout: 60_000 })
  assert.equal(await managerRow.getAttribute('data-enabled'), 'true', '外部插件安装后应为启用状态')
  const managerText = await managerRow.innerText()
  assert.ok(managerText.includes('Hello 示例插件'), '插件管理列表应显示插件名称')
  const userRow = await pluginRow(page, pluginId, 'user-plugins-table')
  await userRow.waitFor({ timeout: 60_000 })
  assert.equal(
    await userRow.locator('button[data-action="remove-user-plugin"]').count(),
    1,
    '外部插件表应提供卸载按钮',
  )
  const pluginsInfo = await pageJson(page, '/api/plugins')
  const installedEntry = (pluginsInfo.body?.plugins ?? []).find((plugin) => plugin.id === pluginId)
  assert.ok(installedEntry, '/api/plugins 应列出外部插件')
  assert.equal(installedEntry.source, 'user', '外部插件 source 应为 user')
  assert.equal(installedEntry.enabled, true, '外部插件安装后应启用')
  log('✓ 通过 UI 安装外部插件并在插件管理列表显示')

  // 禁用（确认框 + 整页重载）
  const toggle = page.locator(
    `[data-role="plugin-toggle"][data-plugin-id="${pluginId}"]`,
  )
  await toggle.click()
  const disableDialog = page.locator('.bio-dialog').filter({ hasText: '禁用插件' })
  await disableDialog.waitFor({ timeout: 30_000 })
  const disableStarted = Date.now()
  await reloadVia(page, async () => {
    await disableDialog.getByRole('button', { name: '禁用并刷新', exact: true }).click()
  })
  recordTiming('UI 禁用外部插件（确认 + 重载）', disableStarted)
  await openPluginSection(page)
  assert.equal(
    await (await pluginRow(page, pluginId, 'plugin-manager-table')).getAttribute('data-enabled'),
    'false',
    '禁用后插件管理列表应显示为禁用',
  )
  const disabledInfo = (await pageJson(page, '/api/plugins')).body?.plugins?.find(
    (plugin) => plugin.id === pluginId,
  )
  assert.equal(disabledInfo?.enabled, false, '禁用后 /api/plugins 应显示 enabled=false')
  log('✓ 通过 UI 禁用外部插件（确认框 + 重载）')

  // 服务端重启：禁用状态与安装状态都持久化
  await server.stop()
  server = await startServer('restart-after-plugin-disable', {
    profile: undefined,
    registryUrl: registry.baseUrl,
  })
  await gotoSettingsAfterRestart(page, server.baseUrl)
  await openPluginSection(page)
  const persistedRow = await pluginRow(page, pluginId, 'plugin-manager-table')
  await persistedRow.waitFor({ timeout: 60_000 })
  assert.equal(
    await persistedRow.getAttribute('data-enabled'),
    'false',
    '重启后外部插件禁用状态应持久化',
  )
  const persistedInfo = (await pageJson(page, '/api/plugins')).body?.plugins?.find(
    (plugin) => plugin.id === pluginId,
  )
  assert.ok(persistedInfo, '重启后 /api/plugins 应保留已安装外部插件')
  assert.equal(persistedInfo.enabled, false, '重启后外部插件应保持禁用')
  log('✓ 服务端重启后外部插件安装与禁用状态持久化')

  // 重新启用
  await page
    .locator(`[data-role="plugin-toggle"][data-plugin-id="${pluginId}"]`)
    .first()
    .click()
  const enableDialog = page.locator('.bio-dialog').filter({ hasText: '启用插件' })
  await enableDialog.waitFor({ timeout: 30_000 })
  const enableStarted = Date.now()
  await reloadVia(page, async () => {
    await enableDialog.getByRole('button', { name: '启用并刷新', exact: true }).click()
  })
  recordTiming('UI 启用外部插件（确认 + 重载）', enableStarted)
  await openPluginSection(page)
  assert.equal(
    await (await pluginRow(page, pluginId, 'plugin-manager-table')).getAttribute('data-enabled'),
    'true',
    '重新启用后插件管理列表应显示为启用',
  )
  log('✓ 通过 UI 重新启用外部插件')

  // 卸载（确认框 + 整页重载）
  const removeStarted = Date.now()
  await openPluginSection(page)
  const removeRow = await pluginRow(page, pluginId, 'user-plugins-table')
  await removeRow.locator('button[data-action="remove-user-plugin"]').click()
  const removeDialog = page.locator('.bio-dialog').filter({ hasText: '卸载外部插件' })
  await removeDialog.waitFor({ timeout: 30_000 })
  assert.ok(
    (await removeDialog.innerText()).includes(pluginId),
    '卸载确认框应显示插件 id',
  )
  await reloadVia(page, async () => {
    await removeDialog.getByRole('button', { name: '确认卸载', exact: true }).click()
  })
  recordTiming('UI 卸载外部插件（确认 + 重载）', removeStarted)
  await openPluginSection(page)
  await waitFor(page, '等待外部插件从列表消失', async () => {
    return (
      (await page
        .locator(`[data-role="plugin-manager-table"] tr[data-plugin-id="${pluginId}"]`)
        .count()) === 0
    )
  }, 60_000)
  assert.equal(
    await page.locator(`[data-role="user-plugins-table"] tr[data-plugin-id="${pluginId}"]`).count(),
    0,
    '卸载后外部插件表应不再列出该插件',
  )
  assert.ok(!existsSync(pluginDir), `卸载后插件目录应被清理：${pluginDir}`)
  const pluginsAfterRemove = await pageJson(page, '/api/plugins')
  assert.ok(
    !(pluginsAfterRemove.body?.plugins ?? []).some((plugin) => plugin.id === pluginId),
    '卸载后 /api/plugins 仍列出外部插件',
  )
  const managedPackage = JSON.parse(readFileSync(join(dirs.plugins, 'package.json'), 'utf8'))
  assert.equal(
    managedPackage.dependencies?.[pluginTarget],
    undefined,
    '卸载后插件目录 package.json 不应保留依赖',
  )
  log('✓ 通过 UI 卸载外部插件：列表移除、目录与 package.json 清理')

  // ── 4. 真实依赖与 SSE 证据 ──
  const stats = registry.getStats()
  for (const bundleId of requestedUiBundles) {
    const packageName = harness.BUNDLE_DEFS[bundleId].packageName
    assert.ok((stats.tarballs[packageName] ?? 0) > 0, `本地 registry 未记录 ${packageName} 的 tarball 下载`)
    assert.ok((stats.metadata[packageName] ?? 0) > 0, `本地 registry 未记录 ${packageName} 的 metadata 请求`)
  }
  assert.ok(
    (stats.tarballs[pluginTarget] ?? 0) > 0,
    `本地 registry 未记录 ${pluginTarget} 的 tarball 下载`,
  )
  const expectedFemrsPkg = harness.expectedFemrsKernelPackage()
  assert.ok(
    (stats.proxied[expectedFemrsPkg] ?? 0) > 0,
    `本地 registry 未代理 ${expectedFemrsPkg}（struct 求解内核）`,
  )
  assert.ok(
    (stats.proxied['@building-in-one/draft-wasm'] ?? 0) > 0,
    '本地 registry 未代理 @building-in-one/draft-wasm（struct/cad 图纸内核）',
  )
  const bundleSseCount = sseResponses.filter((item) => item.pathname === '/api/bundles/install').length
  const pluginSseCount = sseResponses.filter((item) => item.pathname === '/api/plugins/install').length
  assert.ok(
    bundleSseCount >= requestedUiBundles.length,
    `应观察到至少 ${requestedUiBundles.length} 次真实 Bundle 安装 SSE，实际 ${bundleSseCount}`,
  )
  assert.ok(pluginSseCount >= 1, `应观察到真实插件安装 SSE，实际 ${pluginSseCount}`)
  log(`✓ 真实网络证据：Bundle 安装 SSE × ${bundleSseCount}，插件安装 SSE × ${pluginSseCount}`)

  // 服务端日志不得出现装配失败 / fiber 构造失败。
  for (const logFile of serverLogFiles) {
    if (!existsSync(logFile)) continue
    const text = readFileSync(logFile, 'utf8')
    assert.doesNotMatch(text, /装配失败/, `服务端日志出现装配失败：${logFile}`)
    assert.doesNotMatch(text, /fiber[^\n]*(失败|Failed)/i, `服务端日志出现求解器 fiber 失败：${logFile}`)
  }

  // 浏览器错误：未捕获异常必须为 0；console error 只允许「能力缺失的只读 503」。
  assert.equal(pageErrors.length, 0, `页面出现未捕获异常：\n${pageErrors.join('\n')}`)
  const allowedConsoleErrors = [
    'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
    // 测试会主动重启/关闭服务端（浏览器重启 ↔ Electron 退出）：旧页面上的
    // EventSource / 轮询连接被断开是预期现象。
    'Failed to load resource: net::ERR_CONNECTION_REFUSED',
    'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING',
  ]
  const unexpectedConsoleErrors = consoleErrors.filter(
    (text) => !allowedConsoleErrors.some((allowed) => text.includes(allowed)),
  )
  assert.deepEqual(
    unexpectedConsoleErrors,
    [],
    `出现非预期 console error：\n${unexpectedConsoleErrors.join('\n')}`,
  )
  if (consoleErrors.length > 0) {
    log(
      `ℹ 已知只读 503（无结构工作台时 AI 上下文回退）产生 ${consoleErrors.length} 条浏览器资源错误，已按白名单放行`,
    )
  }

  log(
    `✅ 浏览器设置页真实安装 E2E 通过（总耗时 ${harness.formatDuration(Date.now() - startedAt)}）`,
  )
  log(`  Bundle：${requestedUiBundles.join(', ')}（bootstrap modeling）`)
  log(`  插件：${pluginTarget}`)
  log(`  服务端重启次数：${serverCount - 1}`)
  for (const timing of timings) {
    log(`  - ${timing.label}: ${harness.formatDuration(timing.elapsed)}`)
  }
  if (warnings.length > 0) {
    log('告警：')
    for (const message of warnings) log(`  - ${message}`)
  }
  if (keep) log(`--keep：临时目录保留在 ${tempRoot}`)
}

async function gotoSettingsAfterRestart(page, baseUrl) {
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 180_000 })
  await waitForApp(page)
  await openSettings(page, 'bio.bundles.manage')
  await page.waitForSelector('[data-role="bundles-table"] tbody tr', { timeout: 60_000 })
}

let exitCode = 0

try {
  await main()
} catch (error) {
  exitCode = 1
  console.error('')
  console.error('[ui-e2e] ❌ 失败')
  console.error(error instanceof Error ? error.stack ?? error.message : String(error))
  if (server !== undefined) {
    console.error(`[ui-e2e] 服务端日志（tail ${server.label}）：`)
    console.error(server.logTail(120))
    console.error(`[ui-e2e] 服务端日志文件：${server.logFile}`)
  }
  if (registry !== undefined) {
    console.error('[ui-e2e] 本地 registry 统计：')
    console.error(JSON.stringify(registry.getStats(), null, 2))
  }
  console.error(`[ui-e2e] 临时目录：${tempRoot}${keep ? '（保留）' : '（失败后仍会清理）'}`)
} finally {
  if (browser !== undefined) {
    try {
      await browser.close()
    } catch {
      // ignore
    }
  }
  if (server !== undefined) {
    try {
      await server.stop()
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
