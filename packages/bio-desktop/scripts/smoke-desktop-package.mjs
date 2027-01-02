#!/usr/bin/env node
/**
 * 桌面端打包产物真实启动冒烟测试（Layer 2）。
 *
 * 与仅检查文件是否存在的静态校验不同，本脚本会真正模拟桌面端首次冷启动：
 *  1. 校验 `resources/` 下的内置服务端与预置 Bundle 关键文件完整；
 *  2. 在隔离临时目录执行与 `packages/bio-desktop/src/runtime.ts` 等价的首次播种
 *     （将 `resources/bundled-bundles/node_modules/@building-in-one/bio-bundle-modeling`
 *     拷入隔离 `BIO_BUNDLES_DIR`）；
 *  3. 用指定运行时（打包出的 `BiO.exe` / `BiO.app/Contents/MacOS/BiO` 配合
 *     `ELECTRON_RUN_AS_NODE=1`，或 CI stage 场景下的当前 `node`）真正启动
 *     `resources/server/dist/server.js`；
 *  4. 轮询 `GET /api/health`、`GET /api/profile` 与 `GET /`：
 *     - 若服务端提前退出（如 `ERR_MODULE_NOT_FOUND`）立刻失败并吐出完整日志；
 *     - 断言 `health.ok === true`；
 *     - 断言 `/api/profile` 中 `modeling` Bundle 已成功激活、`failed` 为空且 `capabilities.cad3d === true`；
 *     - 断言首页 HTML 返回 200；
 *  5. 可选 `--nsis-installer <BiO-*.exe>`（Windows）：先在含空格的临时目录执行
 *     NSIS 静默安装（`/S /D=<dir>`），确认 `BiO.exe` 与 `resources/` 完整落盘，
 *     再用安装好的 `BiO.exe`（`ELECTRON_RUN_AS_NODE=1`）执行上述全套启动冒烟，
 *     最后静默卸载并清理。
 *
 * 用法：
 *   # CI stage 冒烟（Linux / macOS / Windows 均可）：
 *   node packages/bio-desktop/scripts/smoke-desktop-package.mjs \
 *     --resources packages/bio-desktop/stage/resources
 *
 *   # macOS 打包产物（使用真实 Electron 二进制）：
 *   node packages/bio-desktop/scripts/smoke-desktop-package.mjs \
 *     --resources packages/bio-desktop/release/mac-arm64/BiO.app/Contents/Resources \
 *     --exec-path packages/bio-desktop/release/mac-arm64/BiO.app/Contents/MacOS/BiO \
 *     --electron-run-as-node
 *
 *   # Windows 真实 NSIS 安装包静默安装 + 启动冒烟：
 *   node packages/bio-desktop/scripts/smoke-desktop-package.mjs \
 *     --nsis-installer packages/bio-desktop/release/BiO-0.1.11-win-x64.exe
 */

import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const REQUIRED_PACKAGED_RESOURCES = [
  join('server', 'dist', 'server.js'),
  join('server', 'node_modules', '@building-in-one', 'bio-draft', 'package.json'),
  join('server', 'node_modules', '@building-in-one', 'bio-core', 'package.json'),
  join('server', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  join('bundled-bundles', 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'bundle.json'),
  join(
    'bundled-bundles',
    'node_modules',
    '@building-in-one',
    'bio-bundle-modeling',
    'node_modules',
    '@building-in-one',
    'bio-plugin-cad3d',
    'package.json',
  ),
]

export function parseSmokeArgs(argv) {
  const get = (flag) => {
    const idx = argv.indexOf(flag)
    return idx !== -1 ? argv[idx + 1] : undefined
  }
  const resources = get('--resources')
  const nsisInstaller = get('--nsis-installer')
  const execPath = get('--exec-path')
  const electronRunAsNode = argv.includes('--electron-run-as-node')
  const verifyUpdater = argv.includes('--verify-updater')
  const releaseDir = get('--release-dir')
  const timeoutRaw = get('--timeout-ms')
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : 30_000
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000) {
    throw new Error(`--timeout-ms 必须是 >= 1000 的数字，收到：${timeoutRaw}`)
  }
  if (!resources && !nsisInstaller) {
    throw new Error('必须提供 --resources <dir> 或 --nsis-installer <exe>')
  }
  if (resources && nsisInstaller) {
    throw new Error('--resources 与 --nsis-installer 只能二选一')
  }
  return {
    resources: resources ? resolve(resources) : undefined,
    nsisInstaller: nsisInstaller ? resolve(nsisInstaller) : undefined,
    execPath: execPath ? resolve(execPath) : undefined,
    electronRunAsNode,
    verifyUpdater,
    releaseDir: releaseDir ? resolve(releaseDir) : undefined,
    timeoutMs,
  }
}

/**
 * 校验打包好的 `resources` 目录包含必需的服务端与预置 Bundle 文件。
 */
export function verifyPackagedResources(resourcesDir) {
  const missing = []
  for (const rel of REQUIRED_PACKAGED_RESOURCES) {
    const target = join(resourcesDir, rel)
    if (!existsSync(target)) {
      missing.push(rel)
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `[desktop-smoke] 打包资源目录 ${resourcesDir} 缺少必要文件：\n` +
        missing.map((m) => `  - ${m}`).join('\n'),
    )
  }
}

/**
 * 校验桌面更新清单一致性（ADR-0083 P0-1 / P3-1）：
 *  1. `resources/app-update.yml` 必须存在且固定 `provider: generic`、`channel: latest` 与 `https://` url；
 *  2. 若传入 `releaseDir`，校验平台对应的 `latest.yml` / `latest-mac.yml` 与 `*.blockmap` 存在，
 *     且清单中引用的每个安装包文件名都真实存在于 `releaseDir`。
 */
export function verifyDesktopUpdateManifest({
  resourcesDir,
  releaseDir,
  platform = process.platform,
}) {
  const appUpdatePath = join(resourcesDir, 'app-update.yml')
  if (!existsSync(appUpdatePath)) {
    throw new Error(`[desktop-smoke] 缺少桌面更新配置文件：${appUpdatePath}`)
  }
  const appUpdateText = readFileSync(appUpdatePath, 'utf8')
  if (!/^\s*provider:\s*generic\s*$/m.test(appUpdateText)) {
    throw new Error(`[desktop-smoke] app-update.yml 缺少 provider: generic：\n${appUpdateText}`)
  }
  if (!/^\s*channel:\s*latest\s*$/m.test(appUpdateText)) {
    throw new Error(
      `[desktop-smoke] app-update.yml 的 channel 必须为 latest（避免 prerelease 推导成 nightly*.yml）：\n${appUpdateText}`,
    )
  }
  if (!/^\s*url:\s*https:\/\//m.test(appUpdateText)) {
    throw new Error(`[desktop-smoke] app-update.yml 缺少合法的 https:// url：\n${appUpdateText}`)
  }

  if (releaseDir !== undefined) {
    const manifestName = platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml'
    const manifestPath = join(releaseDir, manifestName)
    if (!existsSync(manifestPath)) {
      const files = existsSync(releaseDir) ? readdirSync(releaseDir).join(', ') : '(目录不存在)'
      throw new Error(
        `[desktop-smoke] 缺少更新清单 ${manifestPath}（现有文件：${files}）`,
      )
    }
    const manifestText = readFileSync(manifestPath, 'utf8')
    if (!/^\s*version:\s*\S+/m.test(manifestText) || !/^\s*sha512:\s*\S+/m.test(manifestText)) {
      throw new Error(`[desktop-smoke] ${manifestName} 缺少 version 或 sha512 字段`)
    }
    const referenced = new Set()
    for (const match of manifestText.matchAll(/^\s*(?:-\s*)?(?:url|path):\s*["']?([^"'\r\n]+?)["']?\s*$/gm)) {
      const fileName = match[1]?.trim()
      if (fileName) referenced.add(fileName)
    }
    if (referenced.size === 0) {
      throw new Error(`[desktop-smoke] ${manifestName} 未声明任何更新产物路径`)
    }
    for (const fileName of referenced) {
      const target = join(releaseDir, fileName)
      if (!existsSync(target)) {
        throw new Error(`[desktop-smoke] ${manifestName} 引用的产物不存在：${target}`)
      }
    }
    const blockmaps = readdirSync(releaseDir).filter((name) => name.endsWith('.blockmap'))
    if (blockmaps.length === 0) {
      throw new Error(`[desktop-smoke] 发布目录 ${releaseDir} 缺少 *.blockmap 差分文件`)
    }
  }
}

/**
 * 构造 NSIS 静默安装参数：NSIS 规定 `/D=` 必须是最后一个参数且不能加引号
 * （即使目标路径包含空格），因此配合 `windowsVerbatimArguments: true` 使用。
 */
export function buildNsisSilentInstallArgs(installDir) {
  if (/["\r\n\0]/.test(installDir)) {
    throw new Error(`NSIS 安装目录含非法字符：${JSON.stringify(installDir)}`)
  }
  return ['/S', `/D=${installDir}`]
}

/** 构造 NSIS 静默卸载参数（`_?=<dir>` 使卸载程序同步等待完成，不拷到 %TEMP% 异步退出）。 */
export function buildNsisSilentUninstallArgs(installDir) {
  if (/["\r\n\0]/.test(installDir)) {
    throw new Error(`NSIS 卸载目录含非法字符：${JSON.stringify(installDir)}`)
  }
  return ['/S', `_?=${installDir}`]
}

async function pickFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      server.close(() => {
        if (port > 0) resolvePort(port)
        else reject(new Error('无法分配临时本地端口'))
      })
    })
  })
}

function seedModelingBundle(resourcesDir, bundlesDir) {
  const src = join(
    resourcesDir,
    'bundled-bundles',
    'node_modules',
    '@building-in-one',
    'bio-bundle-modeling',
  )
  const dest = join(bundlesDir, 'node_modules', '@building-in-one', 'bio-bundle-modeling')
  mkdirSync(dirname(dest), { recursive: true })
  cpSync(src, dest, { recursive: true, dereference: true })
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
      resolveExit()
    }, 5_000)
    timer.unref()
    child.once('exit', () => {
      clearTimeout(timer)
      resolveExit()
    })
  })
}

function removeDirWithRetry(targetDir) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(targetDir, { recursive: true, force: true })
      return
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
    }
  }
}

export async function runPackagedServerSmoke({
  resourcesDir,
  execPath = process.execPath,
  electronRunAsNode = false,
  verifyUpdater = false,
  releaseDir,
  timeoutMs = 30_000,
}) {
  verifyPackagedResources(resourcesDir)
  console.log(`[desktop-smoke] 资源完整性校验通过：${resourcesDir}`)
  if (verifyUpdater) {
    verifyDesktopUpdateManifest({ resourcesDir, releaseDir })
    console.log(`[desktop-smoke] 桌面更新清单校验通过（app-update.yml${releaseDir ? ` + ${releaseDir}` : ''}）`)
  }

  const serverEntry = join(resourcesDir, 'server', 'dist', 'server.js')
  const scratchRoot = mkdtempSync(join(tmpdir(), 'bio-desktop-smoke-'))
  const dataDir = join(scratchRoot, 'data')
  const bundlesDir = join(scratchRoot, 'bundles')
  const pluginsDir = join(scratchRoot, 'plugins')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(bundlesDir, { recursive: true })
  mkdirSync(pluginsDir, { recursive: true })

  let child
  const logs = []
  const pushLogs = (prefix, chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim() === '') continue
      logs.push(`${prefix}${line}`)
      if (logs.length > 80) logs.shift()
    }
  }

  try {
    seedModelingBundle(resourcesDir, bundlesDir)
    const port = await pickFreePort()
    const baseUrl = `http://127.0.0.1:${port}`

    const childEnv = {
      ...process.env,
      PORT: String(port),
      BIO_DATA_DIR: dataDir,
      DATA_DIR: dataDir,
      BIO_BUNDLES_DIR: bundlesDir,
      BIO_PLUGINS_DIR: pluginsDir,
      BIO_DESKTOP: '1',
      BIO_DESKTOP_VERSION: 'smoke',
      BIO_LOCAL_FILE_ROOTS: homedir(),
      ...(electronRunAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    }
    delete childEnv.BIO_PROFILE

    console.log(
      `[desktop-smoke] 启动内置服务端：exec=${execPath} (ELECTRON_RUN_AS_NODE=${electronRunAsNode ? '1' : 'unset'}) entry=${serverEntry} port=${port}`,
    )

    let earlyExit = null
    child = spawn(execPath, [serverEntry], {
      cwd: dirname(serverEntry),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (chunk) => pushLogs('[stdout] ', chunk))
    child.stderr?.on('data', (chunk) => pushLogs('[stderr] ', chunk))
    child.once('exit', (code, signal) => {
      earlyExit = { code, signal }
    })
    child.once('error', (error) => {
      earlyExit = { code: 1, signal: null, error }
    })

    const deadline = Date.now() + timeoutMs
    let healthPayload = null
    while (Date.now() < deadline) {
      if (earlyExit !== null) {
        const reason = earlyExit.error
          ? `启动失败：${earlyExit.error.message}`
          : `提前退出（code=${earlyExit.code}, signal=${earlyExit.signal}）`
        throw new Error(
          `[desktop-smoke] ❌ 打包服务端${reason}\n--- 服务端日志 ---\n${logs.join('\n') || '(无输出)'}`,
        )
      }
      try {
        const res = await fetch(`${baseUrl}/api/health`)
        if (res.ok) {
          healthPayload = await res.json()
          break
        }
      } catch {
        // 仍在启动
      }
      await new Promise((r) => setTimeout(r, 250))
    }

    if (healthPayload === null) {
      throw new Error(
        `[desktop-smoke] ❌ 等待 /api/health 超时（${timeoutMs} ms）\n--- 服务端日志 ---\n${logs.join('\n') || '(无输出)'}`,
      )
    }
    if (healthPayload.ok !== true) {
      throw new Error(`[desktop-smoke] ❌ /api/health 返回异常：${JSON.stringify(healthPayload)}`)
    }
    console.log(
      `[desktop-smoke] ✓ GET /api/health 200 (version=${healthPayload.version}, profile=${healthPayload.profile})`,
    )

    const profileRes = await fetch(`${baseUrl}/api/profile`)
    if (!profileRes.ok) {
      throw new Error(`[desktop-smoke] ❌ GET /api/profile 返回 HTTP ${profileRes.status}`)
    }
    const profilePayload = await profileRes.json()
    const activeId = profilePayload?.profile?.id
    const failed = Array.isArray(profilePayload?.failed) ? profilePayload.failed : []
    const cad3d = profilePayload?.capabilities?.cad3d === true
    if (activeId !== 'modeling') {
      throw new Error(
        `[desktop-smoke] ❌ 预期默认激活预置 Bundle modeling，实际 profile=${JSON.stringify(activeId)}，payload=${JSON.stringify(profilePayload)}`,
      )
    }
    if (failed.length > 0) {
      throw new Error(
        `[desktop-smoke] ❌ 默认工作台存在加载失败的插件：${JSON.stringify(failed)}`,
      )
    }
    if (!cad3d) {
      throw new Error(
        `[desktop-smoke] ❌ 默认 modeling Bundle 未就绪（capabilities.cad3d !== true）：${JSON.stringify(profilePayload.capabilities)}`,
      )
    }
    console.log(
      `[desktop-smoke] ✓ GET /api/profile 200 (profile=${activeId}, plugins=${profilePayload.plugins?.length ?? 0}, failed=0, cad3d=true)`,
    )

    const indexRes = await fetch(`${baseUrl}/`)
    if (!indexRes.ok) {
      throw new Error(`[desktop-smoke] ❌ GET / 返回 HTTP ${indexRes.status}`)
    }
    const html = await indexRes.text()
    if (!/<html/i.test(html)) {
      throw new Error('[desktop-smoke] ❌ GET / 未返回合法 HTML 文档')
    }
    console.log(`[desktop-smoke] ✓ GET / 200 (HTML ${html.length} bytes)`)
  } finally {
    await stopChildProcess(child)
    removeDirWithRetry(scratchRoot)
  }
}

async function runWindowsNsisSmoke(installerExe, { verifyUpdater = false, releaseDir, timeoutMs }) {
  if (process.platform !== 'win32') {
    throw new Error('--nsis-installer 仅支持在 Windows 上运行')
  }
  if (!existsSync(installerExe)) {
    throw new Error(`找不到 NSIS 安装包：${installerExe}`)
  }
  const scratchRoot = mkdtempSync(join(tmpdir(), 'bio-nsis-smoke-'))
  // 刻意在安装路径中包含空格，顺便验证含空格目录的安装与启动兼容性。
  const installDir = join(scratchRoot, 'BiO Install Test')
  try {
    const installArgs = buildNsisSilentInstallArgs(installDir)
    console.log(`[desktop-smoke] 静默安装 NSIS：${installerExe} ${installArgs.join(' ')}`)
    const installResult = spawnSync(installerExe, installArgs, {
      stdio: 'inherit',
      windowsVerbatimArguments: true,
      timeout: 180_000,
    })
    if (installResult.error) {
      throw new Error(`NSIS 安装进程启动失败：${installResult.error.message}`)
    }
    if (installResult.status !== 0) {
      throw new Error(`NSIS 静默安装失败（exit=${installResult.status}）`)
    }

    const appExe = join(installDir, 'BiO.exe')
    const resourcesDir = join(installDir, 'resources')
    if (!existsSync(appExe)) {
      throw new Error(`NSIS 安装完成后未找到可执行文件：${appExe}`)
    }
    console.log(`[desktop-smoke] ✓ NSIS 静默安装成功：${appExe}`)

    await runPackagedServerSmoke({
      resourcesDir,
      execPath: appExe,
      electronRunAsNode: true,
      verifyUpdater,
      releaseDir,
      timeoutMs,
    })
  } finally {
    const uninstaller = join(installDir, 'Uninstall BiO.exe')
    if (existsSync(uninstaller)) {
      console.log(`[desktop-smoke] 静默卸载测试安装：${uninstaller}`)
      spawnSync(uninstaller, buildNsisSilentUninstallArgs(installDir), {
        stdio: 'ignore',
        windowsVerbatimArguments: true,
        timeout: 60_000,
      })
    }
    removeDirWithRetry(scratchRoot)
  }
}

async function main() {
  const options = parseSmokeArgs(process.argv.slice(2))
  if (options.nsisInstaller) {
    await runWindowsNsisSmoke(options.nsisInstaller, {
      verifyUpdater: options.verifyUpdater,
      releaseDir: options.releaseDir,
      timeoutMs: options.timeoutMs,
    })
  } else {
    await runPackagedServerSmoke({
      resourcesDir: options.resources,
      ...(options.execPath ? { execPath: options.execPath } : {}),
      electronRunAsNode: options.electronRunAsNode,
      verifyUpdater: options.verifyUpdater,
      releaseDir: options.releaseDir,
      timeoutMs: options.timeoutMs,
    })
  }
  console.log('[desktop-smoke] ✅ 桌面端打包启动冒烟全部通过！')
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
