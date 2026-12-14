/**
 * `bio suite <list|install|update|remove>` 子命令（ADR-0071 M1）。
 *
 * 将独立专业套件（`bundle.json`）安全安装、更新、移除到 `~/.bio/suites`
 * （或 `BIO_SUITES_DIR`），与 `bio plugin` 共享底层校验、快照与回滚引擎。
 */

import { dirname } from 'node:path'

import {
  resolveDefaultSuitesDir,
  scanSuiteBundles,
  type DiscoveredSuiteBundle,
} from '@building-in-one/bio-host'
import type { UserPluginOperationResult, UserPluginScanOutcome } from '@building-in-one/bio-updater'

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
