/**
 * `bio validate --profile <id> <ifc>` —— 用外部 IDS 校验器校验 IFC。
 *
 * 校验器必须由部署方通过环境变量显式配置（命令、参数模板、超时、IDS baseDir），
 * 平台不内置 IDS 解析器，也不硬编码 IfcOpenShell / Python 路径。未配置或配置
 * 非法时保持 fail-closed；只有 `ValidationReport.ok === true` 时退出码才为 0。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  IDS_BASE_DIR_ENV,
  IDS_VALIDATOR_ARGS_ENV,
  IDS_VALIDATOR_COMMAND_ENV,
  IDS_VALIDATOR_CWD_ENV,
  IDS_VALIDATOR_TIMEOUT_MS_ENV,
  IFCTESTER_JSON_ARGS,
  PLATFORM_IFC_PROFILES,
  createExternalIdsValidator,
  createIfcProfileRegistrations,
  createIfcProfileRegistry,
  resolveIdsValidatorConfig,
} from '@building-in-one/bio-host'
import type {
  IfcProfile,
  IfcProfileValidator,
  ValidationReport,
} from '@building-in-one/bio-host'

export interface ParsedValidateArgs {
  readonly profile: string
  readonly ifcPath: string
  readonly json: boolean
  readonly showHelp: boolean
}

export type ParseValidateResult =
  | { readonly ok: true; readonly args: ParsedValidateArgs }
  | { readonly ok: false; readonly error: string }

function readNextValue(argv: readonly string[], index: number): string | undefined {
  const next = argv[index + 1]
  if (next === undefined || next.startsWith('-')) return undefined
  return next.trim() === '' ? undefined : next
}

/** 解析 `bio validate` 子命令参数（纯函数，便于测试）。 */
export function parseValidateArgs(argv: readonly string[]): ParseValidateResult {
  let profile: string | undefined
  let ifcPath: string | undefined
  let json = false
  let showHelp = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === undefined) continue

    if (token === '-h' || token === '--help') {
      showHelp = true
      continue
    }
    if (token === '--json') {
      json = true
      continue
    }
    if (token === '--profile' || token === '-p') {
      const value = readNextValue(argv, i)
      if (value === undefined) {
        return { ok: false, error: `参数 ${token} 缺少 IFC profile id` }
      }
      profile = value
      i++
      continue
    }
    if (token.startsWith('--profile=')) {
      const value = token.slice('--profile='.length).trim()
      if (!value) return { ok: false, error: '参数 --profile 不能为空' }
      profile = value
      continue
    }
    if (token.startsWith('-')) {
      return { ok: false, error: `未知参数：${token}（使用 --help 查看用法）` }
    }
    if (ifcPath !== undefined) {
      return { ok: false, error: `多余参数：${token}（一次只校验一个 IFC 文件）` }
    }
    ifcPath = token
  }

  if (showHelp) {
    return {
      ok: true,
      args: { profile: profile ?? '', ifcPath: ifcPath ?? '', json, showHelp: true },
    }
  }
  if (profile === undefined) {
    return {
      ok: false,
      error: `缺少参数 --profile <id>（内置：${PLATFORM_IFC_PROFILES.map((item) => item.id).join(' / ')}）`,
    }
  }
  if (ifcPath === undefined) {
    return { ok: false, error: '缺少要校验的 IFC 文件路径' }
  }
  return { ok: true, args: { profile, ifcPath, json, showHelp: false } }
}

export function formatValidateHelpText(version: string): string {
  const builtin = PLATFORM_IFC_PROFILES.map((profile) => profile.id).join(' / ')
  return [
    `BiO (Building in One) v${version} — IFC profile IDS 校验`,
    '',
    '用法:',
    '  bio validate --profile <id> <ifc> [--json]',
    '',
    '参数:',
    `  -p, --profile <id>  要校验的 IFC profile（内置：${builtin}）`,
    '      --json          以 JSON 输出 ValidationReport',
    '  -h, --help          显示帮助信息',
    '',
    '外部 IDS 校验器（部署方配置；未配置时校验 fail-closed）:',
    `  ${IDS_VALIDATOR_COMMAND_ENV}     外部校验器命令（如 python3）；必须显式设置才会启用`,
    `  ${IDS_VALIDATOR_ARGS_ENV}        参数模板的 JSON 字符串数组；缺省为 IfcTester 模板：`,
    `                                  ${JSON.stringify([...IFCTESTER_JSON_ARGS])}`,
    `  ${IDS_BASE_DIR_ENV}                解析 profile.ids 相对路径的基准目录（默认当前目录）`,
    `  ${IDS_VALIDATOR_CWD_ENV}        外部命令工作目录（默认与 baseDir 相同）`,
    `  ${IDS_VALIDATOR_TIMEOUT_MS_ENV}  超时毫秒数（默认 60000）`,
    '',
    '示例:',
    `  ${IDS_VALIDATOR_COMMAND_ENV}=python3 ${IDS_BASE_DIR_ENV}=/path/to/repo \\`,
    '    bio validate --profile struct export/ifc/model.ifc',
  ].join('\n')
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatReport(report: ValidationReport): string {
  const lines = [
    `[bio] IFC profile 校验：${report.profileId}`,
    `结果：${report.ok ? '通过' : '未通过'}`,
  ]
  if (report.errors.length > 0) {
    lines.push('错误：')
    for (const error of report.errors) lines.push(`  - ${error}`)
  }
  if (report.warnings.length > 0) {
    lines.push('警告：')
    for (const warning of report.warnings) lines.push(`  - ${warning}`)
  }
  return lines.join('\n')
}

function withErrors(report: ValidationReport, extra: readonly string[]): ValidationReport {
  if (extra.length === 0) return report
  return { ...report, errors: [...report.errors, ...extra] }
}

function failureReport(profileId: string, errors: readonly string[]): ValidationReport {
  return { profileId, ok: false, errors: [...errors], warnings: [] }
}

export interface ValidateCommandDeps {
  readonly env?: Readonly<Record<string, string | undefined>>
  /** IFC 相对路径与默认 IDS baseDir 的解析基准目录，默认 `process.cwd()`。 */
  readonly cwd?: string
  /** 要注册的 IFC profile；默认平台内置的 struct / arch。 */
  readonly profiles?: readonly IfcProfile[]
  readonly readFile?: (path: string) => Uint8Array
  readonly out?: (text: string) => void
  readonly err?: (text: string) => void
}

/**
 * 执行 `bio validate`。返回退出码：0 仅当报告 `ok: true`；参数错误为 2；
 * 其余校验/配置/文件错误为 1。
 */
export async function runValidateCommand(
  argv: readonly string[],
  version: string,
  deps: ValidateCommandDeps = {},
): Promise<number> {
  const out = deps.out ?? ((text: string) => console.log(text))
  const err = deps.err ?? ((text: string) => console.error(text))
  const env = deps.env ?? process.env
  const cwd = deps.cwd ?? process.cwd()

  const parsed = parseValidateArgs(argv)
  if (!parsed.ok) {
    err(`[bio] ${parsed.error}`)
    return 2
  }
  if (parsed.args.showHelp) {
    out(formatValidateHelpText(version))
    return 0
  }

  const configResult = resolveIdsValidatorConfig(env)
  let validator: IfcProfileValidator | undefined
  if (configResult.ok && configResult.config !== undefined) {
    validator = createExternalIdsValidator({
      ...configResult.config,
      baseDir: resolve(cwd, configResult.config.baseDir ?? '.'),
    })
  }

  const configDiagnostics: string[] = []
  if (!configResult.ok) {
    configDiagnostics.push(`外部 IDS 校验器配置无效：${configResult.error}`)
  } else if (configResult.config === undefined) {
    configDiagnostics.push(
      `未配置外部 IDS 校验器：请设置 ${IDS_VALIDATOR_COMMAND_ENV}（命令），` +
        `可选 ${IDS_VALIDATOR_ARGS_ENV}（参数模板 JSON 数组）、${IDS_BASE_DIR_ENV}（IDS 基准目录）、` +
        `${IDS_VALIDATOR_CWD_ENV}（命令工作目录）、${IDS_VALIDATOR_TIMEOUT_MS_ENV}（超时毫秒）；` +
        '未配置时校验保持 fail-closed。',
    )
  }

  const profiles = deps.profiles ?? PLATFORM_IFC_PROFILES
  const registry = createIfcProfileRegistry(createIfcProfileRegistrations(profiles, validator))
  const profileId = parsed.args.profile
  const available = registry.list().map((profile) => profile.id)
  const availableText = available.length === 0 ? '（无）' : available.join(' / ')

  if (registry.find(profileId) === undefined) {
    const report = withErrors(registry.validate(new Uint8Array(), profileId), [
      `可用 profile：${availableText}`,
      ...configDiagnostics,
    ])
    out(parsed.args.json ? JSON.stringify(report, null, 2) : formatReport(report))
    return 1
  }

  let ifc: Uint8Array
  try {
    ifc = (deps.readFile ?? ((path: string) => readFileSync(path)))(
      resolve(cwd, parsed.args.ifcPath),
    )
  } catch (error) {
    const report = withErrors(
      failureReport(profileId, [
        `无法读取 IFC 文件「${parsed.args.ifcPath}」：${describeError(error)}`,
      ]),
      configDiagnostics,
    )
    out(parsed.args.json ? JSON.stringify(report, null, 2) : formatReport(report))
    return 1
  }

  const report = withErrors(registry.validate(ifc, profileId), configDiagnostics)
  out(parsed.args.json ? JSON.stringify(report, null, 2) : formatReport(report))
  return report.ok ? 0 : 1
}
