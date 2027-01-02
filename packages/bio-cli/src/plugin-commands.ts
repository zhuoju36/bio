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
} from '@building-in-one/bio-host'
import {
  installUserPlugin as installUserPluginCore,
  removeUserPlugin as removeUserPluginCore,
  updateUserPlugins as updateUserPluginsCore,
  validateRegistryUrl,
  type ScanUserPluginsFn,
  type UserPluginAction,
  type UserPluginOperationResult,
  type UserPluginRecord,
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

export interface ManagedPackageCommandSpec<TEntry extends UserPluginRecord> {
  readonly commandName: string
  readonly title: string
  readonly itemLabel: string
  readonly dirFlag: '--plugins-dir' | '--bundles-dir'
  readonly dirEnvName: string
  readonly defaultDir: (env: Readonly<Record<string, string | undefined>>) => string
  readonly scan: ScanUserPluginsFn<TEntry>
}

export function formatManagedHelpText(
  version: string,
  spec: Pick<
    ManagedPackageCommandSpec<UserPluginRecord>,
    'commandName' | 'title' | 'itemLabel' | 'dirFlag' | 'dirEnvName'
  > & { readonly defaultDirHint: string },
): string {
  return [
    `BiO (Building in One) v${version} — ${spec.title}`,
    '',
    '用法:',
    `  bio ${spec.commandName} list [${spec.dirFlag} <dir>] [--json]`,
    `  bio ${spec.commandName} install <npm包名或本地${spec.itemLabel}目录> [${spec.dirFlag} <dir>] [--registry <url>] [--json]`,
    `  bio ${spec.commandName} update [<${spec.itemLabel}id或npm包名>] [${spec.dirFlag} <dir>] [--registry <url>] [--json]`,
    `  bio ${spec.commandName} remove <${spec.itemLabel}id或npm包名> [${spec.dirFlag} <dir>] [--json]`,
    '',
    '环境变量:',
    `  ${spec.dirEnvName}   覆盖外部${spec.itemLabel}目录（默认 ${spec.defaultDirHint}）`,
  ].join('\n')
}

export function formatPluginHelpText(version: string): string {
  return formatManagedHelpText(version, {
    commandName: 'plugin',
    title: '外部插件管理',
    itemLabel: '插件',
    dirFlag: '--plugins-dir',
    dirEnvName: 'BIO_PLUGINS_DIR',
    defaultDirHint: '~/.bio/plugins',
  })
}

export function parseManagedCommandArgs(
  argv: readonly string[],
  options: { readonly dirFlag?: '--plugins-dir' | '--bundles-dir'; readonly itemLabel?: string } = {},
): ParsePluginResult {
  const dirFlag = options.dirFlag ?? '--plugins-dir'
  const itemLabel = options.itemLabel ?? '插件'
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
    if (token === dirFlag) {
      const value = readNextValue(argv, i)
      if (value === undefined) return { ok: false, error: `参数 ${dirFlag} 缺少目录路径` }
      pluginsDir = value
      i++
      continue
    }
    if (token.startsWith(`${dirFlag}=`)) {
      const value = token.slice(`${dirFlag}=`.length).trim()
      if (!value) return { ok: false, error: `参数 ${dirFlag} 不能为空` }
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
      return { ok: false, error: `未知参数：${token}（使用 --help 查看用法）` }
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
    return { ok: false, error: `子命令 ${action} 需要指定${itemLabel}目标` }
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

export function parsePluginArgs(argv: readonly string[]): ParsePluginResult {
  return parseManagedCommandArgs(argv, { dirFlag: '--plugins-dir', itemLabel: '插件' })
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

export async function runManagedDirectoryCommand<TEntry extends UserPluginRecord>(
  argv: readonly string[],
  version: string,
  spec: ManagedPackageCommandSpec<TEntry> & { readonly defaultDirHint: string },
  deps: PluginCommandDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text))
  const err = deps.err ?? ((text: string) => console.error(text))

  const parsed = parseManagedCommandArgs(argv, {
    dirFlag: spec.dirFlag,
    itemLabel: spec.itemLabel,
  })
  if (!parsed.ok) {
    err(`[bio] ${parsed.error}`)
    return 2
  }

  const { args } = parsed
  if (args.showHelp) {
    out(formatManagedHelpText(version, spec))
    return 0
  }

  const targetDir = resolve(
    args.pluginsDir ?? deps.pluginsDir ?? spec.defaultDir(deps.env ?? process.env),
  )

  let result: UserPluginOperationResult<TEntry>
  switch (args.action) {
    case 'list': {
      const scan = spec.scan(targetDir)
      result = {
        ok: true,
        action: 'list',
        pluginsDir: scan.pluginsDir,
        message:
          scan.plugins.length === 0
            ? `外部${spec.itemLabel}目录为空（${scan.pluginsDir}）`
            : `已发现 ${scan.plugins.length} 个外部${spec.itemLabel}（${scan.pluginsDir}）`,
        plugins: scan.plugins,
        errors: scan.errors,
      }
      break
    }
    case 'install':
      result = await installUserPluginCore(args.target!, {
        pluginsDir: targetDir,
        scanUserPlugins: spec.scan,
        allowLocalPath: true,
        ...(args.registry !== undefined ? { registry: args.registry } : {}),
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'remove':
      result = await removeUserPluginCore(args.target!, {
        pluginsDir: targetDir,
        scanUserPlugins: spec.scan,
        ...(deps.npmBin !== undefined ? { npmBin: deps.npmBin } : {}),
      })
      break
    case 'update':
      result = await updateUserPluginsCore({
        pluginsDir: targetDir,
        scanUserPlugins: spec.scan,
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
      err(`  ! 异常${spec.itemLabel}（${scanErr.location}）：${scanErr.reason}`)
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
      err(`  ! 异常${spec.itemLabel}（${scanErr.location}）：${scanErr.reason}`)
    }
  }
  return 0
}

export async function runPluginCommand(
  argv: readonly string[],
  version: string,
  deps: PluginCommandDeps = {},
): Promise<number> {
  return runManagedDirectoryCommand<DiscoveredUserPlugin>(
    argv,
    version,
    {
      commandName: 'plugin',
      title: '外部插件管理',
      itemLabel: '插件',
      dirFlag: '--plugins-dir',
      dirEnvName: 'BIO_PLUGINS_DIR',
      defaultDirHint: '~/.bio/plugins',
      defaultDir: (env) => resolveDefaultPluginsDir(process.platform, env),
      scan: scanUserPlugins,
    },
    deps,
  )
}
