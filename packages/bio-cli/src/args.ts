/**
 * BiO CLI 参数解析（纯函数，无副作用，便于单元测试）。
 */

/** 内置官方套件 ID；默认启动三维建模套件 `modeling`。 */
export const DEFAULT_CLI_PROFILE = 'modeling'

export const SUPPORTED_PROFILES = ['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim'] as const
export type SupportedProfileId = (typeof SUPPORTED_PROFILES)[number]

/** 子进程请求平滑重启的约定退出码（配合后续自动更新器使用）。 */
export const RESTART_EXIT_CODE = 75

export const DEFAULT_CLI_PORT = 5199

export interface ParsedCliArgs {
  readonly profile: string
  readonly port: number
  readonly dataDir: string | undefined
  readonly openBrowser: boolean
  readonly autoInstall: boolean
  readonly showHelp: boolean
  readonly showVersion: boolean
}

export type ParseCliResult =
  | { readonly ok: true; readonly args: ParsedCliArgs }
  | { readonly ok: false; readonly error: string }

function readNextValue(argv: readonly string[], index: number): string | undefined {
  const next = argv[index + 1]
  if (next === undefined || next.startsWith('-')) {
    return undefined
  }
  return next.trim() === '' ? undefined : next
}

/**
 * 解析命令行参数。优先级：CLI 参数 > 环境变量 > 内置默认值（`modeling` / `5199`）。
 */
export function parseCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParseCliResult {
  let profile = env['BIO_PROFILE']?.trim() || DEFAULT_CLI_PROFILE
  let port = env['PORT']?.trim() ? Number(env['PORT']) : DEFAULT_CLI_PORT
  let dataDir = env['DATA_DIR']?.trim() || undefined
  let openBrowser = true
  let autoInstall =
    env['BIO_NO_AUTO_INSTALL'] !== '1' &&
    env['BIO_NO_AUTO_INSTALL']?.toLowerCase() !== 'true'
  let showHelp = false
  let showVersion = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === undefined) continue

    if (token === '-h' || token === '--help') {
      showHelp = true
      continue
    }
    if (token === '-v' || token === '--version') {
      showVersion = true
      continue
    }
    if (token === '--no-open') {
      openBrowser = false
      continue
    }
    if (token === '--open') {
      openBrowser = true
      continue
    }
    if (token === '--no-auto-install') {
      autoInstall = false
      continue
    }
    if (token === '--auto-install') {
      autoInstall = true
      continue
    }
    if (token === '--profile' || token === '-p') {
      const value = readNextValue(argv, i)
      if (value === undefined) {
        return { ok: false, error: `参数 ${token} 缺少套件名（可选：${SUPPORTED_PROFILES.join(' / ')}）` }
      }
      profile = value
      i++
      continue
    }
    if (token.startsWith('--profile=')) {
      const value = token.slice('--profile='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --profile 不能为空' }
      }
      profile = value
      continue
    }
    if (token === '--port') {
      const value = readNextValue(argv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --port 缺少端口号' }
      }
      port = Number(value)
      i++
      continue
    }
    if (token.startsWith('--port=')) {
      port = Number(token.slice('--port='.length).trim())
      continue
    }
    if (token === '--data-dir') {
      const value = readNextValue(argv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --data-dir 缺少目录路径' }
      }
      dataDir = value
      i++
      continue
    }
    if (token.startsWith('--data-dir=')) {
      const value = token.slice('--data-dir='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --data-dir 不能为空' }
      }
      dataDir = value
      continue
    }

    return { ok: false, error: `未知参数：${token}（使用 --help 查看用法）` }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: `无效端口号：${String(port)}（必须为 1–65535 整数）` }
  }

  return {
    ok: true,
    args: {
      profile,
      port,
      dataDir,
      openBrowser,
      autoInstall,
      showHelp,
      showVersion,
    },
  }
}

export function formatHelpText(version: string): string {
  return [
    `BiO (Building in One) v${version}`,
    '',
    '用法:',
    '  bio [选项]',
    '  bio plugin <list|install|update|remove> [选项]',
    '  bio suite <list|install|update|remove> [选项]',
    '  bio validate --profile <id> <ifc> [--json]',
    '',
    '选项:',
    `  -p, --profile <id>   启动套件（默认：${DEFAULT_CLI_PROFILE}；内置：${SUPPORTED_PROFILES.join(' / ')}，亦支持已安装外部套件）`,
    `      --port <number>  本地监听端口（默认：${DEFAULT_CLI_PORT}）`,
    '      --data-dir <dir> 数据与设置存储目录（默认：用户配置目录）',
    '      --no-open        启动后不自动打开浏览器',
    '      --no-auto-install  本地缺少对应专业套件时不自动安装（可用 BIO_NO_AUTO_INSTALL=1）',
    '  -v, --version        显示版本号',
    '  -h, --help           显示帮助信息',
    '',
    '扩展与套件管理:',
    '  `bio plugin --help`  查看外部插件安装、更新、列表与卸载用法',
    '  `bio suite --help`   查看独立专业套件按需安装、更新、列表与卸载用法',
    '',
    'IFC 校验:',
    '  `bio validate --help` 查看 IFC profile IDS 校验与外部校验器环境变量',
  ].join('\n')
}
