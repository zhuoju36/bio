/**
 * `bio suite <list|install|update|remove>` 子命令（ADR-0071 M1）。
 *
 * 将独立专业套件（`bundle.json`）安全安装、更新、移除到 `~/.bio/suites`
 * （或 `BIO_SUITES_DIR`），与 `bio plugin` 共享底层校验、快照与回滚引擎。
 */

import { dirname } from 'node:path'

import {
  resolveDefaultSuitesDir,
  resolvePluginEntry,
  scanSuiteBundles,
  type DiscoveredSuiteBundle,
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

export type SuiteOperationResult = UserPluginOperationResult<DiscoveredSuiteBundle>

function scanSuitesAsOutcome(suitesDir: string): UserPluginScanOutcome<DiscoveredSuiteBundle> {
  const serverEntry = resolveServerEntry()
  const scan = scanSuiteBundles(
    suitesDir,
    serverEntry !== undefined ? { extraPluginRoots: [dirname(serverEntry)] } : {},
  )
  return {
    pluginsDir: scan.suitesDir,
    exists: scan.exists,
    plugins: scan.suites,
    errors: scan.errors,
  }
}

export function formatSuiteHelpText(version: string): string {
  return formatManagedHelpText(version, {
    commandName: 'suite',
    title: '外部专业套件管理',
    itemLabel: '套件',
    dirFlag: '--suites-dir',
    dirEnvName: 'BIO_SUITES_DIR',
    defaultDirHint: '~/.bio/suites',
  })
}

export function parseSuiteArgs(argv: readonly string[]): ParsePluginResult {
  return parseManagedCommandArgs(argv, { dirFlag: '--suites-dir', itemLabel: '套件' })
}

export const OFFICIAL_SUITE_PACKAGE_MAP: Readonly<
  Record<
    string,
    {
      readonly packageName: string
      readonly probePluginEntry: string
    }
  >
> = {
  'cad-only': {
    packageName: '@building-in-one/bio-suite-cad',
    probePluginEntry: '@building-in-one/bio-plugin-cad',
  },
  modeling: {
    packageName: '@building-in-one/bio-suite-modeling',
    probePluginEntry: '@building-in-one/bio-plugin-cad3d',
  },
  'arch-scheme': {
    packageName: '@building-in-one/bio-suite-arch-scheme',
    probePluginEntry: '@building-in-one/bio-plugin-sunlight',
  },
  struct: {
    packageName: '@building-in-one/bio-suite-struct',
    probePluginEntry: '@building-in-one/bio-plugin-struct',
  },
  bim: {
    packageName: '@building-in-one/bio-suite-bim',
    probePluginEntry: '@building-in-one/bio-plugin-ifc',
  },
}

export interface EnsureSuiteOptions {
  readonly profile: string
  readonly serverRoot: string
  readonly suitesDir?: string
  readonly registry?: string
  readonly autoInstall?: boolean
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly canResolveFromServer?: (specifier: string, serverRoot: string) => boolean
  readonly scanSuites?: (suitesDir: string) => UserPluginScanOutcome<DiscoveredSuiteBundle>
  readonly installPackage?: typeof installUserPlugin<DiscoveredSuiteBundle>
  readonly out?: (line: string) => void
}

export type EnsureSuiteResult =
  | {
      readonly ok: true
      readonly status: 'builtin-available' | 'installed-suite' | 'auto-installed'
      readonly profile: string
      readonly suitesDir: string
      readonly packageName?: string
    }
  | {
      readonly ok: false
      readonly status: 'unknown-profile' | 'install-disabled' | 'install-failed'
      readonly profile: string
      readonly suitesDir: string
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

export async function ensureSuiteForProfile(options: EnsureSuiteOptions): Promise<EnsureSuiteResult> {
  const env = options.env ?? process.env
  const suitesDir = options.suitesDir ?? resolveDefaultSuitesDir(process.platform, env)
  const scanFn = options.scanSuites ?? scanSuitesAsOutcome
  const canResolve = options.canResolveFromServer ?? defaultCanResolveFromServer
  const installFn = options.installPackage ?? installUserPlugin<DiscoveredSuiteBundle>
  const out = options.out ?? ((line: string) => console.log(line))

  const official = OFFICIAL_SUITE_PACKAGE_MAP[options.profile]
  if (official && canResolve(official.probePluginEntry, options.serverRoot)) {
    return {
      ok: true,
      status: 'builtin-available',
      profile: options.profile,
      suitesDir,
    }
  }

  const scanned = scanFn(suitesDir)
  const installed = scanned.plugins.find((entry) => entry.bundle.id === options.profile)
  if (installed) {
    return {
      ok: true,
      status: 'installed-suite',
      profile: options.profile,
      suitesDir,
      ...(installed.packageName !== undefined ? { packageName: installed.packageName } : {}),
    }
  }

  if (!official) {
    return {
      ok: false,
      status: 'unknown-profile',
      profile: options.profile,
      suitesDir,
      message:
        `未找到工作台套件 "${options.profile}"。可用官方套件：${Object.keys(OFFICIAL_SUITE_PACKAGE_MAP).join(' / ')}；` +
        `若为第三方套件，请先执行 \`bio suite install <npm-pkg-or-dir>\`。`,
    }
  }

  if (options.autoInstall === false) {
    return {
      ok: false,
      status: 'install-disabled',
      profile: options.profile,
      suitesDir,
      message:
        `工作台套件 "${options.profile}" 尚未安装，且已禁用首次自动安装（--no-auto-install）。` +
        `请先执行 \`bio suite install ${official.packageName}\`。`,
    }
  }

  out(`[bio] 本地未检测到套件 "${options.profile}"，正在按需安装 ${official.packageName} 到 ${suitesDir}…`)
  const result = await installFn(official.packageName, {
    pluginsDir: suitesDir,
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
      suitesDir,
      message: `按需安装套件 ${official.packageName} 失败：${result.message}`,
    }
  }

  return {
    ok: true,
    status: 'auto-installed',
    profile: options.profile,
    suitesDir,
    packageName: official.packageName,
  }
}

export async function runSuiteCommand(
  argv: readonly string[],
  version: string,
  deps: PluginCommandDeps = {},
): Promise<number> {
  return runManagedDirectoryCommand<DiscoveredSuiteBundle>(
    argv,
    version,
    {
      commandName: 'suite',
      title: '外部专业套件管理',
      itemLabel: '套件',
      dirFlag: '--suites-dir',
      dirEnvName: 'BIO_SUITES_DIR',
      defaultDirHint: '~/.bio/suites',
      defaultDir: (env) => resolveDefaultSuitesDir(process.platform, env),
      scan: scanSuitesAsOutcome,
    },
    deps,
  )
}
