import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import type { IfcProfile, IfcProfileValidator, ValidationReport } from '@building-in-one/bio-core'

/**
 * 外部 IDS 校验器适配。
 *
 * ADR-0058 §7 定了路线 A：IDS 的解析与校验交给部署方提供的外部 CLI
 * （IfcOpenShell 的 IfcTester，或等价物），平台只做适配，不内置 IDS 解析器。
 * core 的 `IfcProfileValidator` 是同步契约，所以这里用 `spawnSync` 调用外部命令。
 *
 * 任何一步出错——找不到命令、命令非零退出、超时、没读/写到报告、输出不是合法
 * JSON、报告结构不符合预期——都返回 `ok: false` 并保留原因，绝不把"没跑成"
 * 当成"校验通过"。
 */

/** IfcTester 以 JSON 模式运行的参数模板（配合 `command: 'python'` 使用）。 */
export const IFCTESTER_JSON_ARGS = [
  '-m',
  'ifctester',
  '{ids}',
  '{ifc}',
  '-r',
  'Json',
  '-o',
  '{report}',
] as const

/** 默认超时：一次 IDS 校验最多等外部命令这么久。 */
const DEFAULT_TIMEOUT_MS = 60_000

/** 允许外部命令输出的上限；IfcTester 的失败明细可能很长。 */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

/** 错误信息里引用 stderr/stdout 时最多保留这么多字符。 */
const MAX_DETAIL_LENGTH = 2000

/** 参数模板里可用的占位符。未识别的花括号保持原样，交给部署方自己解释。 */
const PLACEHOLDER_PATTERN =
  /\{(ifc|ids|report|profileId|profileVersion|ifcSchema|discipline)\}/g

const URL_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

export interface ExternalIdsValidatorOptions {
  /** 外部命令可执行文件，如 `python`。 */
  readonly command: string
  /**
   * 命令参数模板。支持占位符：
   * `{ifc}`（本次校验写入的临时 IFC 路径）、`{ids}`（解析后的 IDS 引用）、
   * `{report}`（临时 JSON 报告路径）、`{profileId}`、`{profileVersion}`、
   * `{ifcSchema}`、`{discipline}`。
   *
   * 只要模板里出现 `{report}`，适配器就从该文件读取报告；否则读 stdout。
   */
  readonly args: readonly string[]
  /**
   * 解析本地 IDS 路径的基准目录，默认 `process.cwd()`。
   * `profile.ids` 是 URL 时原样传给外部命令，不做本地存在性检查。
   */
  readonly baseDir?: string
  /**
   * 覆盖 `profile.ids` 到传参引用的解析。
   *
   * 默认把非 URL 的 `profile.ids` 相对 `baseDir` 解析成本地路径；部署方
   * 若要把 `profile.ids` 映射到其他位置（例如下载后的临时文件），可用这个回调替换。
   */
  readonly resolveIdsPath?: (profile: IfcProfile) => string
  /** 外部命令的工作目录，默认与 `baseDir` 相同。 */
  readonly cwd?: string
  /** 追加到子进程环境变量上的覆盖项。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 超时毫秒数，默认 60s。 */
  readonly timeoutMs?: number
  /**
   * 把外部命令的输出转成 `ValidationReport`。
   *
   * 默认解析 IfcTester 的 JSON 报告；接其他"等价 CLI"时用这个入口适配其格式。
   * 返回结构不合法或自相矛盾时，适配器仍会 fail-closed。
   */
  readonly parseReport?: (text: string, profile: IfcProfile) => ValidationReport
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function failure(profileId: string, message: string): ValidationReport {
  return { profileId, ok: false, errors: [message], warnings: [] }
}

function clip(text: string): string {
  return text.length <= MAX_DETAIL_LENGTH ? text : `${text.slice(0, MAX_DETAIL_LENGTH)}…`
}

/**
 * 解释 IfcTester 的 `Json` reporter 输出。
 *
 * 以顶层 `status` 为总开关，并从失败的 specification/requirement 里提取
 * 可操作的信息。顶层为 true 但下层出现 false 时仍按失败处理；顶层为 false
 * 却没有任何失败明细时补一条通用原因；顶层缺失 `status` 直接判为不可解析。
 */
export function parseIfcTesterJsonReport(text: string, profile: IfcProfile): ValidationReport {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return failure(profile.id, `外部 IDS 校验器输出不是合法 JSON：${describeError(error)}`)
  }
  if (!isRecord(parsed)) {
    return failure(profile.id, '外部 IDS 校验器输出必须是 JSON 对象')
  }
  if (typeof parsed['status'] !== 'boolean') {
    return failure(profile.id, '外部 IDS 校验器输出缺少布尔字段 status')
  }
  const rawSpecifications = parsed['specifications']
  if (rawSpecifications !== undefined && !Array.isArray(rawSpecifications)) {
    return failure(profile.id, '外部 IDS 校验器输出字段 specifications 必须是数组')
  }

  const errors: string[] = []
  let sawFailure = parsed['status'] === false
  const specifications = rawSpecifications ?? []

  for (const [specIndex, rawSpec] of specifications.entries()) {
    if (!isRecord(rawSpec)) {
      errors.push(`specifications[${specIndex}] 不是对象`)
      continue
    }
    const specName = nonEmptyString(rawSpec['name']) ?? `specifications[${specIndex}]`
    const specFailed = rawSpec['status'] === false
    if (specFailed) sawFailure = true

    const rawRequirements = rawSpec['requirements']
    if (rawRequirements !== undefined && !Array.isArray(rawRequirements)) {
      errors.push(`${specName}: requirements 必须是数组`)
      continue
    }
    let requirementFailures = 0
    for (const [reqIndex, rawRequirement] of (rawRequirements ?? []).entries()) {
      if (!isRecord(rawRequirement)) {
        errors.push(`${specName}: requirements[${reqIndex}] 不是对象`)
        continue
      }
      if (rawRequirement['status'] !== false) continue
      requirementFailures++
      const label =
        nonEmptyString(rawRequirement['description']) ??
        nonEmptyString(rawRequirement['label']) ??
        `requirements[${reqIndex}]`
      const failedEntities = Array.isArray(rawRequirement['failed_entities'])
        ? rawRequirement['failed_entities']
        : []
      const firstFailure = failedEntities.find(isRecord)
      const reason = firstFailure ? nonEmptyString(firstFailure['reason']) : undefined
      const detail =
        failedEntities.length > 0
          ? `（${failedEntities.length} 个适用实体未通过${reason === undefined ? '' : `；例如：${reason}`}）`
          : ''
      errors.push(`${specName}: ${label}${detail}`)
    }
    if (specFailed && requirementFailures === 0) {
      errors.push(`${specName} 未通过（无 requirement 级失败明细）`)
    }
  }

  const ok = parsed['status'] === true && !sawFailure && errors.length === 0
  if (!ok && errors.length === 0) {
    errors.push('外部 IDS 校验器返回失败状态，但未提供可解析的失败明细')
  }
  return { profileId: profile.id, ok, errors, warnings: [] }
}

/**
 * 校验自定义 parser 的返回值，防止外部适配把失败"洗"成通过。
 */
function normalizeReport(report: unknown, profileId: string): ValidationReport {
  if (
    !isRecord(report) ||
    typeof report['ok'] !== 'boolean' ||
    !isStringArray(report['errors']) ||
    !isStringArray(report['warnings'])
  ) {
    return failure(profileId, '外部 IDS 校验器输出无法转换为 ValidationReport：返回结构不合法')
  }
  if (report['ok'] && report['errors'].length > 0) {
    return failure(profileId, '外部 IDS 校验器返回自相矛盾的报告：ok=true 但包含 errors')
  }
  return {
    profileId,
    ok: report['ok'],
    errors: [...report['errors']],
    warnings: [...report['warnings']],
  }
}

function defaultIdsReference(profile: IfcProfile, baseDir: string): string {
  if (URL_PATTERN.test(profile.ids)) return profile.ids
  return resolve(baseDir, profile.ids)
}

function expandArgs(
  args: readonly string[],
  values: Readonly<Record<string, string>>,
): string[] {
  return args.map((argument) =>
    argument.replace(PLACEHOLDER_PATTERN, (match, key: string) => values[key] ?? match),
  )
}

/**
 * 创建外部命令式 IDS 校验器。
 *
 * 返回的校验器符合 core 的 `IfcProfileValidator`，可直接注入
 * `IfcProfileRegistry.register(profile, validator)` 或 `BioOptions.ifcProfiles`。
 * IFC 字节会被写进临时文件再交给外部命令；临时目录在调用结束时清理。
 */
export function createExternalIdsValidator(
  options: ExternalIdsValidatorOptions,
): IfcProfileValidator {
  const baseDir = resolve(options.baseDir ?? process.cwd())
  const cwd = options.cwd === undefined ? baseDir : resolve(baseDir, options.cwd)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return (ifc, profile) => {
    let tempDir: string | undefined
    try {
      const ids = options.resolveIdsPath
        ? options.resolveIdsPath(profile)
        : defaultIdsReference(profile, baseDir)
      if (!URL_PATTERN.test(ids) && !existsSync(ids)) {
        return failure(profile.id, `IDS 文件不存在：${ids}`)
      }

      tempDir = mkdtempSync(join(tmpdir(), 'bio-ids-'))
      const ifcPath = join(tempDir, 'model.ifc')
      const reportPath = join(tempDir, 'report.json')
      writeFileSync(ifcPath, ifc)

      const usesReportFile = options.args.some((argument) => argument.includes('{report}'))
      const args = expandArgs(options.args, {
        ifc: ifcPath,
        ids,
        report: reportPath,
        profileId: profile.id,
        profileVersion: profile.version,
        ifcSchema: profile.ifcSchema,
        discipline: profile.discipline,
      })

      const result = spawnSync(options.command, args, {
        cwd,
        env: { ...process.env, ...(options.env ?? {}) },
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
      })

      if (result.error) {
        const code = (result.error as NodeJS.ErrnoException).code
        if (code === 'ETIMEDOUT') {
          return failure(
            profile.id,
            `外部 IDS 校验命令超时（${timeoutMs}ms）：${options.command}`,
          )
        }
        return failure(
          profile.id,
          `无法执行外部 IDS 校验命令「${options.command}」：${describeError(result.error)}`,
        )
      }
      if (result.signal !== null) {
        return failure(
          profile.id,
          `外部 IDS 校验命令被信号 ${result.signal} 终止：${options.command}`,
        )
      }
      if (result.status === null) {
        return failure(profile.id, `外部 IDS 校验命令未返回退出码：${options.command}`)
      }
      if (result.status !== 0) {
        const detail = `${result.stderr ?? ''}`.trim() || `${result.stdout ?? ''}`.trim()
        return failure(
          profile.id,
          `外部 IDS 校验命令失败（退出码 ${result.status}）${detail === '' ? '' : `：${clip(detail)}`}`,
        )
      }

      let text: string
      if (usesReportFile) {
        if (!existsSync(reportPath)) {
          return failure(profile.id, `外部 IDS 校验命令未写出报告文件：${reportPath}`)
        }
        text = readFileSync(reportPath, 'utf8')
      } else {
        text = result.stdout ?? ''
      }
      if (text.trim() === '') {
        return failure(profile.id, '外部 IDS 校验器没有输出可解析的报告')
      }

      const parser = options.parseReport ?? parseIfcTesterJsonReport
      let report: ValidationReport
      try {
        report = parser(text, profile)
      } catch (error) {
        return failure(profile.id, `外部 IDS 校验器输出无法解析：${describeError(error)}`)
      }
      return normalizeReport(report, profile.id)
    } catch (error) {
      return failure(profile.id, `外部 IDS 校验失败：${describeError(error)}`)
    } finally {
      if (tempDir !== undefined) {
        rmSync(tempDir, { recursive: true, force: true })
      }
    }
  }
}

/**
 * 部署方启用外部 IDS 校验器的环境变量。
 *
 * 这些变量只负责"接线"：命令、参数模板、超时与 IDS 基准目录都由部署方
 * 提供，平台不硬编码 IfcOpenShell / Python 的路径。未设置命令时校验保持
 * fail-closed，不会隐式尝试本机工具。
 */
export const IDS_VALIDATOR_COMMAND_ENV = 'BIO_IDS_VALIDATOR_COMMAND'
export const IDS_VALIDATOR_ARGS_ENV = 'BIO_IDS_VALIDATOR_ARGS'
export const IDS_VALIDATOR_TIMEOUT_MS_ENV = 'BIO_IDS_VALIDATOR_TIMEOUT_MS'
export const IDS_VALIDATOR_CWD_ENV = 'BIO_IDS_VALIDATOR_CWD'
export const IDS_BASE_DIR_ENV = 'BIO_IDS_BASE_DIR'

/** 从环境变量解析出的外部校验器配置。 */
export interface IdsValidatorConfig {
  readonly command: string
  readonly args: readonly string[]
  readonly baseDir?: string
  readonly cwd?: string
  readonly timeoutMs?: number
}

export type IdsValidatorConfigResult =
  | { readonly ok: true; readonly config: IdsValidatorConfig | undefined }
  | { readonly ok: false; readonly error: string }

const ARGS_EXAMPLE = JSON.stringify([...IFCTESTER_JSON_ARGS])

/**
 * 解析部署环境中的外部 IDS 校验器配置。
 *
 * - 未设置 `BIO_IDS_VALIDATOR_COMMAND` 且没有其它 IDS 变量 → 未配置（返回
 *   `config: undefined`），由调用方决定是否 fail-closed 或提示部署方；
 * - 设置了命令但未设置参数模板 → 使用 IfcTester JSON 参数模板；
 * - 其它 IDS 变量存在但缺少命令、参数模板不是 JSON 字符串数组、超时不是
 *   正整数 → 返回可操作的配置错误，不猜测、不静默忽略。
 */
export function resolveIdsValidatorConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): IdsValidatorConfigResult {
  const command = env[IDS_VALIDATOR_COMMAND_ENV]?.trim()
  const rawArgs = env[IDS_VALIDATOR_ARGS_ENV]?.trim()
  const rawTimeout = env[IDS_VALIDATOR_TIMEOUT_MS_ENV]?.trim()
  const baseDir = env[IDS_BASE_DIR_ENV]?.trim() || undefined
  const cwd = env[IDS_VALIDATOR_CWD_ENV]?.trim() || undefined

  const hasArgs = rawArgs !== undefined && rawArgs !== ''
  const hasTimeout = rawTimeout !== undefined && rawTimeout !== ''
  const hasOtherConfig = hasArgs || hasTimeout || baseDir !== undefined || cwd !== undefined

  if (command === undefined || command === '') {
    if (hasOtherConfig) {
      return {
        ok: false,
        error:
          `已配置 IDS 相关环境变量，但缺少 ${IDS_VALIDATOR_COMMAND_ENV}；` +
          `请设置外部 IDS 校验器命令（例如 ${IDS_VALIDATOR_COMMAND_ENV}=python3），` +
          `参数模板、超时与 IDS 基准目录分别用 ${IDS_VALIDATOR_ARGS_ENV}、` +
          `${IDS_VALIDATOR_TIMEOUT_MS_ENV}、${IDS_BASE_DIR_ENV} 配置。`,
      }
    }
    return { ok: true, config: undefined }
  }

  let args: readonly string[] = IFCTESTER_JSON_ARGS
  if (hasArgs) {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawArgs)
    } catch (error) {
      return {
        ok: false,
        error:
          `${IDS_VALIDATOR_ARGS_ENV} 必须是 JSON 字符串数组（例如 ${ARGS_EXAMPLE}）：` +
          describeError(error),
      }
    }
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
      return {
        ok: false,
        error: `${IDS_VALIDATOR_ARGS_ENV} 必须是 JSON 字符串数组（例如 ${ARGS_EXAMPLE}）`,
      }
    }
    args = parsed
  }

  let timeoutMs: number | undefined
  if (hasTimeout) {
    if (!/^[0-9]+$/.test(rawTimeout)) {
      return {
        ok: false,
        error: `${IDS_VALIDATOR_TIMEOUT_MS_ENV} 必须是正整数毫秒数，实际：${rawTimeout}`,
      }
    }
    const parsed = Number(rawTimeout)
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return {
        ok: false,
        error: `${IDS_VALIDATOR_TIMEOUT_MS_ENV} 必须是正整数毫秒数，实际：${rawTimeout}`,
      }
    }
    timeoutMs = parsed
  }

  return {
    ok: true,
    config: {
      command,
      args,
      ...(baseDir === undefined ? {} : { baseDir }),
      ...(cwd === undefined ? {} : { cwd }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    },
  }
}

export type ExternalIdsValidatorFromEnvironmentResult =
  | {
      readonly ok: true
      readonly config: IdsValidatorConfig | undefined
      readonly validator: IfcProfileValidator | undefined
    }
  | { readonly ok: false; readonly error: string }

/**
 * 按部署环境创建外部 IDS 校验器。
 *
 * 未配置时返回 `validator: undefined`（调用方应保持 fail-closed）；
 * 配置非法时返回 `ok: false` 与可操作原因，不启动任何外部命令。
 */
export function createExternalIdsValidatorFromEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExternalIdsValidatorFromEnvironmentResult {
  const resolved = resolveIdsValidatorConfig(env)
  if (!resolved.ok) return resolved
  if (resolved.config === undefined) {
    return { ok: true, config: undefined, validator: undefined }
  }
  return {
    ok: true,
    config: resolved.config,
    validator: createExternalIdsValidator(resolved.config),
  }
}
