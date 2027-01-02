#!/usr/bin/env node
/**
 * BiO（Building in One）一键启动入口。
 *
 * 职责：
 *  1. 解析 CLI 参数，默认启动三维建模工作台（`modeling`）；
 *  2. 准备跨平台用户数据目录并注入随包分发的 WASM 内核路径；
 *  3. 作为薄守护进程拉起 BiO 服务端：收到退出码 75（平滑重启）自动重新拉起；
 *  4. 服务就绪后自动打开默认浏览器（可用 `--no-open` 关闭）。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  RESTART_EXIT_CODE,
  formatHelpText,
  parseCliArgs,
} from './args.ts'
import {
  buildOpenBrowserCommand,
  resolveBundledWasmEnv,
  resolveDefaultDataDir,
  resolveServerEntry,
} from './paths.ts'
import { runPluginCommand } from './plugin-commands.ts'
import { ensureBundleForProfile, runBundleCommand } from './bundle-commands.ts'
import { runValidateCommand } from './validate-command.ts'

function readCliVersion(): string {
  const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '../package.json')
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
    return parsed.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

async function waitForHealth(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return true
    } catch {
      // 服务尚未监听，短暂等待后重试
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

function openBrowser(url: string): void {
  const { command, args } = buildOpenBrowserCommand(url)
  const proc = spawn(command, args, {
    stdio: 'ignore',
    detached: true,
  })
  proc.on('error', () => {
    // 无桌面环境或缺少 xdg-open 时静默跳过，终端已打印访问地址
  })
  proc.unref()
}

async function main(): Promise<void> {
  const version = readCliVersion()
  const rawArgs = process.argv.slice(2)
  if (rawArgs[0] === 'plugin') {
    const code = await runPluginCommand(rawArgs.slice(1), version)
    if (code !== 0) process.exit(code)
    return
  }
  if (rawArgs[0] === 'bundle') {
    const code = await runBundleCommand(rawArgs.slice(1), version)
    if (code !== 0) process.exit(code)
    return
  }
  if (rawArgs[0] === 'validate') {
    const code = await runValidateCommand(rawArgs.slice(1), version)
    if (code !== 0) process.exit(code)
    return
  }

  const parsed = parseCliArgs(rawArgs)
  if (!parsed.ok) {
    console.error(`[bio] ${parsed.error}`)
    process.exit(2)
  }

  const { args } = parsed
  if (args.showHelp) {
    console.log(formatHelpText(version))
    return
  }
  if (args.showVersion) {
    console.log(version)
    return
  }

  const serverEntry = resolveServerEntry()
  if (serverEntry === undefined) {
    console.error(
      '[bio] 未找到 BiO 服务端入口。若在源码仓库运行，请先执行 `pnpm run build`；' +
        '或通过 BIO_SERVER_ENTRY 指定服务端脚本路径。',
    )
    process.exit(1)
  }

  const ensured = await ensureBundleForProfile({
    profile: args.profile,
    serverRoot: dirname(serverEntry),
    autoInstall: args.autoInstall,
    ...(process.env['NPM_REGISTRY']?.trim() ? { registry: process.env['NPM_REGISTRY'].trim() } : {}),
  })
  if (!ensured.ok) {
    console.error(`[bio] ${ensured.message}`)
    process.exit(1)
  }

  const dataDir = resolve(args.dataDir ?? resolveDefaultDataDir())
  mkdirSync(dataDir, { recursive: true })
  const workspaceRoot = args.workspaceRoot ? resolve(args.workspaceRoot) : undefined
  if (workspaceRoot) {
    mkdirSync(workspaceRoot, { recursive: true })
  }

  const displayHost = args.headless ? args.host : '127.0.0.1'
  const baseUrl = `http://${displayHost}:${args.port}`
  let openedOnce = false
  let shuttingDown = false
  let currentChild: ReturnType<typeof spawn> | undefined

  const forwardSignal = (signal: NodeJS.Signals) => {
    shuttingDown = true
    if (currentChild && !currentChild.killed) {
      currentChild.kill(signal)
    }
  }
  process.on('SIGINT', () => forwardSignal('SIGINT'))
  process.on('SIGTERM', () => forwardSignal('SIGTERM'))

  while (!shuttingDown) {
    const wasmEnv = resolveBundledWasmEnv(process.env, import.meta.url)
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...wasmEnv,
      BIO_PROFILE: args.profile,
      PORT: String(args.port),
      BIO_DATA_DIR: dataDir,
      DATA_DIR: dataDir,
      ...(workspaceRoot ? { BIO_LOCAL_FILE_ROOTS: workspaceRoot } : {}),
      ...(args.allowSolve ? { BIO_ALLOW_AGENT_SOLVE: '1' } : {}),
      ...(args.headless
        ? {
            BIO_HEADLESS: '1',
            BIO_HEADLESS_HOST: args.host,
            BIO_HEADLESS_CONFIRM_POLICY: args.confirmPolicy,
            BIO_HEADLESS_ALLOW_PROFILE_SWITCH: args.allowProfileSwitch ? '1' : '0',
            BIO_HEADLESS_ALLOW_BUNDLE_MANAGE: args.allowBundleManage ? '1' : '0',
            ...(args.token ? { BIO_HEADLESS_TOKEN: args.token } : {}),
          }
        : {}),
    }

    console.log(
      args.headless
        ? `[bio] 启动 BiO Headless v${version}（工作台：${args.profile}，地址：${baseUrl}，数据目录：${dataDir}）`
        : `[bio] 启动 BiO v${version}（工作台：${args.profile}，地址：${baseUrl}，数据目录：${dataDir}）`,
    )

    const child = spawn(process.execPath, [serverEntry], {
      cwd: dirname(serverEntry),
      env: childEnv,
      stdio: 'inherit',
    })
    currentChild = child

    if (args.openBrowser && !openedOnce) {
      openedOnce = true
      void waitForHealth(`${baseUrl}/api/health`, 15_000).then((ready) => {
        if (ready && !shuttingDown) {
          openBrowser(baseUrl)
        }
      })
    }

    const exitCode = await new Promise<number>((resolveExit) => {
      child.on('exit', (code, signal) => {
        if (signal) resolveExit(0)
        else resolveExit(code ?? 0)
      })
      child.on('error', (err) => {
        console.error(`[bio] 拉起服务端失败：${err.message}`)
        resolveExit(1)
      })
    })
    currentChild = undefined

    if (exitCode === RESTART_EXIT_CODE && !shuttingDown) {
      console.log('[bio] 收到平滑重启信号（exit 75），正在重新拉起服务...')
      continue
    }

    process.exit(exitCode)
  }
}

void main()
