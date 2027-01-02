/**
 * `bio bundle <list|install|update|remove>` 子命令（ADR-0071 M1）。
 *
 * 将可安装的安装包（`bundle.json`）安全安装、更新、移除到 `~/.bio/bundles`
 * （或 `BIO_BUNDLES_DIR`），与 `bio plugin` 共享底层校验、快照与回滚引擎。
 */

import { dirname } from 'node:path'

import {
  resolveDefaultBundlesDir,
  resolvePluginEntry,
  scanBundles,
  type DiscoveredBundle,
} from '@building-in-one/bio-host'
import {
  installUserPlugin,
  type UserPluginOperationResult,
  type UserPluginScanOutcome,
} from '@building-in-one/bio-updater'

import { resolveServerEntry } from './paths.ts'
import {
  formatManagedHelpText,
  parseManagedCommandArgs,
  runManagedDirectoryCommand,
  type ParsePluginResult,
  type PluginCommandDeps,
} from './plugin-commands.ts'

export type BundleOperationResult = UserPluginOperationResult<DiscoveredBundle>

function scanBundlesAsOutcome(bundlesDir: string): UserPluginScanOutcome<DiscoveredBundle> {
  const serverEntry = resolveServerEntry()
  const scan = scanBundles(
    bundlesDir,
    serverEntry !== undefined ? { extraPluginRoots: [dirname(serverEntry)] } : {},
  )
  return {
    pluginsDir: scan.bundlesDir,
    exists: scan.exists,
    plugins: scan.bundles,
    errors: scan.errors,
  }
}

export function formatBundleHelpText(version: string): string {
  return formatManagedHelpText(version, {
    commandName: 'bundle',
    title: '外部安装包管理',
    itemLabel: '安装包',
    dirFlag: '--bundles-dir',
    dirEnvName: 'BIO_BUNDLES_DIR',
    defaultDirHint: '~/.bio/bundles',
  })
}

export function parseBundleArgs(argv: readonly string[]): ParsePluginResult {
  return parseManagedCommandArgs(argv, { dirFlag: '--bundles-dir', itemLabel: '安装包' })
}

export const OFFICIAL_BUNDLE_PACKAGE_MAP: Readonly<
  Record<
    string,
    {
      readonly packageName: string
      readonly probePluginEntry: string
    }
  >
> = {
  'cad-only': {
    packageName: '@building-in-one/bio-bundle-cad',
    probePluginEntry: '@building-in-one/bio-plugin-cad',
  },
  modeling: {
    packageName: '@building-in-one/bio-bundle-modeling',
    probePluginEntry: '@building-in-one/bio-plugin-cad3d',
  },
  'arch-scheme': {
    packageName: '@building-in-one/bio-bundle-arch-scheme',
    probePluginEntry: '@building-in-one/bio-plugin-cad3d',
  },
  struct: {
    packageName: '@building-in-one/bio-bundle-struct',
    probePluginEntry: '@building-in-one/bio-plugin-struct',
  },
  bim: {
    packageName: '@building-in-one/bio-bundle-bim',
    probePluginEntry: '@building-in-one/bio-plugin-ifc',
  },
  pv: {
    packageName: '@building-in-one/bio-bundle-pv',
    probePluginEntry: '@building-in-one/bio-plugin-pv-layout',
  },
}

export interface EnsureBundleOptions {
  readonly profile: string
  readonly serverRoot: string
  readonly bundlesDir?: string
  readonly registry?: string
  readonly autoInstall?: boolean
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly canResolveFromServer?: (specifier: string, serverRoot: string) => boolean
  readonly scanBundles?: (bundlesDir: string) => UserPluginScanOutcome<DiscoveredBundle>
  readonly installPackage?: typeof installUserPlugin<DiscoveredBundle>
  readonly out?: (line: string) => void
}

export type EnsureBundleResult =
  | {
      readonly ok: true
      readonly status: 'builtin-available' | 'installed-bundle' | 'auto-installed'
      readonly profile: string
      readonly bundlesDir: string
      readonly packageName?: string
    }
  | {
      readonly ok: false
      readonly status: 'unknown-profile' | 'install-disabled' | 'install-failed'
      readonly profile: string
      readonly bundlesDir: string
      readonly message: string
    }

function defaultCanResolveFromServer(specifier: string, serverRoot: string): boolean {
  try {
    resolvePluginEntry(specifier, [serverRoot])
    return true
  } catch {
    return false
  }
}

export async function ensureBundleForProfile(options: EnsureBundleOptions): Promise<EnsureBundleResult> {
  const env = options.env ?? process.env
  const bundlesDir = options.bundlesDir ?? resolveDefaultBundlesDir(process.platform, env)
  const scanFn = options.scanBundles ?? scanBundlesAsOutcome
  const canResolve = options.canResolveFromServer ?? defaultCanResolveFromServer
  const installFn = options.installPackage ?? installUserPlugin<DiscoveredBundle>
  const out = options.out ?? ((line: string) => console.log(line))

  const official = OFFICIAL_BUNDLE_PACKAGE_MAP[options.profile]
  if (official && canResolve(official.probePluginEntry, options.serverRoot)) {
    return {
      ok: true,
      status: 'builtin-available',
      profile: options.profile,
      bundlesDir,
    }
  }

  const scanned = scanFn(bundlesDir)
  const installed = scanned.plugins.find((entry) => entry.bundle.id === options.profile)
  if (installed) {
    return {
      ok: true,
      status: 'installed-bundle',
      profile: options.profile,
      bundlesDir,
      ...(installed.packageName !== undefined ? { packageName: installed.packageName } : {}),
    }
  }

  if (!official) {
    return {
      ok: false,
      status: 'unknown-profile',
      profile: options.profile,
      bundlesDir,
      message:
        `未找到配置 "${options.profile}" 对应的基础包。可用官方基础包：${Object.keys(OFFICIAL_BUNDLE_PACKAGE_MAP).join(' / ')}；` +
        `若为第三方安装包，请先执行 \`bio bundle install <npm-pkg-or-dir>\`。`,
    }
  }

  if (options.autoInstall === false) {
    return {
      ok: false,
      status: 'install-disabled',
      profile: options.profile,
      bundlesDir,
      message:
        `配置 "${options.profile}" 对应的基础包尚未安装，且已禁用首次自动安装（--no-auto-install）。` +
        `请先执行 \`bio bundle install ${official.packageName}\`。`,
    }
  }

  out(`[bio] 本地未检测到配置 "${options.profile}" 对应的基础包，正在按需安装 ${official.packageName} 到 ${bundlesDir}…`)
  const result = await installFn(official.packageName, {
    pluginsDir: bundlesDir,
    ...(options.registry !== undefined ? { registry: options.registry } : {}),
    scanUserPlugins: scanFn,
    onProgress: (_stage, detail) => {
      out(`[bio] ${detail}`)
    },
  })

  if (!result.ok) {
    return {
      ok: false,
      status: 'install-failed',
      profile: options.profile,
      bundlesDir,
      message: `按需安装基础包 ${official.packageName} 失败：${result.message}`,
    }
  }

  return {
    ok: true,
    status: 'auto-installed',
    profile: options.profile,
    bundlesDir,
    packageName: official.packageName,
  }
}

export async function runBundleCommand(
  argv: readonly string[],
  version: string,
  deps: PluginCommandDeps = {},
): Promise<number> {
  return runManagedDirectoryCommand<DiscoveredBundle>(
    argv,
    version,
    {
      commandName: 'bundle',
      title: '外部安装包管理',
      itemLabel: '安装包',
      dirFlag: '--bundles-dir',
      dirEnvName: 'BIO_BUNDLES_DIR',
      defaultDirHint: '~/.bio/bundles',
      defaultDir: (env) => resolveDefaultBundlesDir(process.platform, env),
      scan: scanBundlesAsOutcome,
    },
    deps,
  )
}
