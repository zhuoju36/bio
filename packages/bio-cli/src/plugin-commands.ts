/**
 * `bio plugin <list|install|remove|update>` 子命令实现（Phase 2 / Phase 3）。
 *
 * 把第三方 / 本地外部插件安全安装、更新、移除到跨平台用户插件目录
 *（默认 `~/.bio/plugins` 或 `%APPDATA%\BiO\plugins`，可用 `BIO_PLUGINS_DIR` 覆盖），
 * 不修改宿主包目录，也不把插件硬编码回仓库源码。
 * 核心安装/更新/移除引擎已下沉至 `@building-in-one/bio-updater`。
 */

import { resolve } from 'node:path'

import {
  resolveDefaultPluginsDir,
  scanUserPlugins,
  type DiscoveredUserPlugin,
  type ScanUserPluginsResult,
} from '@building-in-one/bio-host'
import {
  installUserPlugin as installUserPluginCore,
  removeUserPlugin as removeUserPluginCore,
  updateUserPlugins as updateUserPluginsCore,
  validateRegistryUrl,
  type UserPluginAction,
  type UserPluginOperationResult,
} from '@building-in-one/bio-updater'

export type PluginAction = UserPluginAction

export interface ParsedPluginArgs {
  readonly action: PluginAction
  readonly target?: string
  readonly pluginsDir?: string
  readonly registry?: string
  readonly json: boolean
  readonly showHelp: boolean
}

export type ParsePluginResult =
  | { readonly ok: true; readonly args: ParsedPluginArgs }
  | { readonly ok: false; readonly error: string }

export interface PluginCommandDeps {
  readonly pluginsDir?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly npmBin?: string
  readonly out?: (text: string) => void
  readonly err?: (text: string) => void
}

export type PluginOperationResult = UserPluginOperationResult<DiscoveredUserPlugin>

function readNextValue(argv: readonly string[], index: number): string | undefined {
  if (index + 1 >= argv.length) return undefined
  const next = argv[index + 1]!
  if (next.startsWith('-') || !next.trim()) return undefined
  return next
}

function normalizeAction(raw: string): PluginAction | undefined {
  switch (raw) {
    case 'list':
    case 'ls':
      return 'list'
    case 'install':
    case 'add':
      return 'install'
    case 'remove':
    case 'uninstall':
    case 'rm':
      return 'remove'
    case 'update':
    case 'upgrade':
      return 'update'
    default:
      return undefined
  }
}

export function formatPluginHelpText(version: string): string {
  return [
    `BiO (Building in One) v${version} — 外部插件管理`,
    '',
    '用法:',
    '  bio plugin list [--plugins-dir <dir>] [--json]',
    '  bio plugin install <npm包名或本地插件目录> [--plugins-dir <dir>] [--registry <url>] [--json]',
    '  bio plugin update [<插件id或npm包名>] [--plugins-dir <dir>] [--registry <url>] [--json]',
    '  bio plugin remove <插件id或npm包名> [--plugins-dir <dir>] [--json]',
    '',
    '环境变量:',
    '  BIO_PLUGINS_DIR   覆盖外部用户插件目录（默认 ~/.bio/plugins）',
  ].join('\n')
}

export function parsePluginArgs(argv: readonly string[]): ParsePluginResult {
  if (argv.length === 0) {
    return {
      ok: true,
      args: { action: 'list', json: false, showHelp: true },
    }
  }

  let action: PluginAction | undefined
  let target: string | undefined
  let pluginsDir: string | undefined
  let registry: string | undefined
  let json = false
  let showHelp = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '-h' || token === '--help') {
      showHelp = true
      continue
    }
    if (token === '--json') {
      json = true
      continue
    }
    if (token === '--plugins-dir') {
      const value = readNextValue(argv, i)
      if (value === undefined) return { ok: false, error: '参数 --plugins-dir 缺少目录路径' }
      pluginsDir = value
      i++
      continue
    }
    if (token.startsWith('--plugins-dir=')) {
      const value = token.slice('--plugins-dir='.length).trim()
      if (!value) return { ok: false, error: '参数 --plugins-dir 不能为空' }
      pluginsDir = value
      continue
    }
    if (token === '--registry') {
      const value = readNextValue(argv, i)
      if (value === undefined) return { ok: false, error: '参数 --registry 缺少 URL' }
      registry = value
      i++
      continue
    }
    if (token.startsWith('--registry=')) {
      const value = token.slice('--registry='.length).trim()
      if (!value) return { ok: false, error: '参数 --registry 不能为空' }
      registry = value
      continue
    }
    if (token.startsWith('-')) {
      return { ok: false, error: `未知参数：${token}（使用 bio plugin --help 查看用法）` }
    }

    if (action === undefined) {
      if (token === 'help') {
        showHelp = true
        continue
      }
      const normalized = normalizeAction(token)
      if (normalized === undefined) {
        return {
          ok: false,
          error: `未知子命令：${token}（可选：list / install / update / remove）`,
        }
      }
      action = normalized
      continue
    }

    if (target === undefined) {
      target = token
      continue
    }

    return { ok: false, error: `多余参数：${token}（每次操作只接受一个目标参数）` }
  }

  if (showHelp) {
    return {
      ok: true,
      args: {
        action: action ?? 'list',
        ...(target !== undefined ? { target } : {}),
        ...(pluginsDir !== undefined ? { pluginsDir } : {}),
        ...(registry !== undefined ? { registry } : {}),
        json,
        showHelp: true,
      },
    }
  }

  if (action === undefined) {
    return { ok: false, error: '请指定子命令（list / install / update / remove）' }
  }
  if ((action === 'install' || action === 'remove') && target === undefined) {
    return { ok: false, error: `子命令 ${action} 需要指定插件目标` }
  }
  if (action === 'list' && target !== undefined) {
    return { ok: false, error: `list 不接受位置参数：${target}` }
  }
  if (registry !== undefined && validateRegistryUrl(registry) === null) {
    return { ok: false, error: `非法 registry 地址（仅允许 http/https）：${registry}` }
  }

  return {
    ok: true,
    args: {
      action,
      ...(target !== undefined ? { target } : {}),
      ...(pluginsDir !== undefined ? { pluginsDir } : {}),
      ...(registry !== undefined ? { registry } : {}),
      json,
      showHelp: false,
    },
  }
}

export async function installUserPlugin(
  target: string,
  options: {
    readonly pluginsDir: string
    readonly registry?: string
    readonly npmBin?: string
  },
): Promise<PluginOperationResult> {
  return installUserPluginCore(target, {
    ...options,
    scanUserPlugins,
    allowLocalPath: true,
  })
}

export async function removeUserPlugin(
  target: string,
  options: { readonly pluginsDir: string; readonly npmBin?: string },
): Promise<PluginOperationResult> {
  return removeUserPluginCore(target, {
    ...options,
    scanUserPlugins,
  })
}

export async function updateUserPlugins(options: {
  readonly pluginsDir: string
  readonly target?: string
  readonly registry?: string
  readonly npmBin?: string
}): Promise<PluginOperationResult> {
  return updateUserPluginsCore({
    ...options,
    scanUserPlugins,
  })
}

export async function runPluginCommand(
  argv: readonly string[],
  version: string,
  deps: PluginCommandDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text))
  const err = deps.err ?? ((text: string) => console.error(text))

  const parsed = parsePluginArgs(argv)
  if (!parsed.ok) {
    err(`[bio] ${parsed.error}`)
    return 2
  }

  const { args } = parsed
  if (args.showHelp) {
    out(formatPluginHelpText(version))
    return 0
  }

  const pluginsDir = resolve(
    args.pluginsDir ??
      deps.pluginsDir ??
      resolveDefaultPluginsDir(process.platform, deps.env ?? process.env),
  )

  let result: PluginOperationResult
  switch (args.action) {
    case 'list': {
      const scan: ScanUserPluginsResult = scanUserPlugins(pluginsDir)
      result = {
        ok: true,
        action: 'list',
        pluginsDir: scan.pluginsDir,
        message:
          scan.plugins.length === 0
            ? `外部插件目录为空（${scan.pluginsDir}）`
            : `已发现 ${scan.plugins.length} 个外部插件（${scan.pluginsDir}）`,
        plugins: scan.plugins,
        errors: scan.errors,
      }
      break
    }
    case 'install':
      result = await installUserPlugin(args.target!, {
        pluginsDir,
        ...(args.registry !== undefined ? { registry: args.registry } : {}),
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'remove':
      result = await removeUserPlugin(args.target!, {
        pluginsDir,
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'update':
      result = await updateUserPlugins({
        pluginsDir,
        ...(args.target !== undefined ? { target: args.target } : {}),
        ...(args.registry !== undefined ? { registry: args.registry } : {}),
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
  }

  if (args.json) {
    out(JSON.stringify(result, null, 2))
    return result.ok ? 0 : 1
  }

  if (!result.ok) {
    err(`[bio] ${result.message}`)
    for (const scanErr of result.errors ?? []) {
      err(`  ! 异常插件（${scanErr.location}）：${scanErr.reason}`)
    }
    return 1
  }

  out(`[bio] ${result.message}`)
  if (args.action === 'list' || args.action === 'update') {
    for (const entry of result.plugins ?? []) {
      const ver = entry.version ? `@${entry.version}` : ''
      const pkg = entry.packageName ? ` (${entry.packageName}${ver})` : ''
      const kind = entry.source === 'user-package' ? 'npm' : 'dropin'
      out(`  - ${entry.manifest.id}: ${entry.manifest.name ?? entry.manifest.id}${pkg} [${kind}, ${entry.manifest.trustLevel ?? 'community'}]`)
    }
    for (const scanErr of result.errors ?? []) {
      err(`  ! 异常插件（${scanErr.location}）：${scanErr.reason}`)
    }
  }
  return 0
}
