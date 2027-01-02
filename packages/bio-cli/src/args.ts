/**
 * BiO CLI 参数解析（纯函数，无副作用，便于单元测试）。
 */

/** 内置官方 Profile id；默认启动三维建模工作台 `modeling`。 */
export const DEFAULT_CLI_PROFILE = 'modeling'

export const SUPPORTED_PROFILES = ['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim'] as const
export type SupportedProfileId = (typeof SUPPORTED_PROFILES)[number]

/** 子进程请求平滑重启的约定退出码（配合后续自动更新器使用）。 */
export const RESTART_EXIT_CODE = 75

export const DEFAULT_CLI_PORT = 5199

export const DEFAULT_HEADLESS_HOST = '127.0.0.1'

export const HEADLESS_CONFIRM_POLICIES = ['require', 'reversible-auto', 'all-auto'] as const
export type HeadlessConfirmPolicyArg = (typeof HEADLESS_CONFIRM_POLICIES)[number]

export interface ParsedCliArgs {
  readonly profile: string
  readonly port: number
  readonly dataDir: string | undefined
  readonly openBrowser: boolean
  readonly autoInstall: boolean
  readonly headless: boolean
  readonly host: string
  readonly token: string | undefined
  readonly workspaceRoot: string | undefined
  readonly allowSolve: boolean
  readonly confirmPolicy: HeadlessConfirmPolicyArg
  readonly allowProfileSwitch: boolean
  readonly allowBundleManage: boolean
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

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1'
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue
  const lower = raw.trim().toLowerCase()
  if (lower === '1' || lower === 'true' || lower === 'yes') return true
  if (lower === '0' || lower === 'false' || lower === 'no') return false
  return defaultValue
}

function isConfirmPolicy(value: string): value is HeadlessConfirmPolicyArg {
  return value === 'require' || value === 'reversible-auto' || value === 'all-auto'
}

/**
 * 解析命令行参数。优先级：CLI 参数 > 环境变量 > 内置默认值（`modeling` / `5199`）。
 * 支持 `bio serve [选项]` 与 `bio [选项]` 两种写法。
 */
export function parseCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParseCliResult {
  const normalizedArgv = argv[0] === 'serve' ? argv.slice(1) : argv

  let profile = env['BIO_PROFILE']?.trim() || DEFAULT_CLI_PROFILE
  let port = env['PORT']?.trim() ? Number(env['PORT']) : DEFAULT_CLI_PORT
  let dataDir = env['DATA_DIR']?.trim() || undefined
  let openBrowser = true
  let explicitOpenBrowser: boolean | undefined
  let autoInstall =
    env['BIO_NO_AUTO_INSTALL'] !== '1' &&
    env['BIO_NO_AUTO_INSTALL']?.toLowerCase() !== 'true'
  let headless = parseBoolEnv(env['BIO_HEADLESS'], false)
  let host = env['BIO_HEADLESS_HOST']?.trim() || DEFAULT_HEADLESS_HOST
  let token = env['BIO_HEADLESS_TOKEN']?.trim() || undefined
  let workspaceRoot = env['BIO_WORKSPACE_DIR']?.trim() || undefined
  let allowSolve = env['BIO_ALLOW_AGENT_SOLVE'] === '1'
  const envConfirm = env['BIO_HEADLESS_CONFIRM_POLICY']?.trim().toLowerCase()
  let confirmPolicy: HeadlessConfirmPolicyArg =
    envConfirm && isConfirmPolicy(envConfirm) ? envConfirm : 'require'
  let allowProfileSwitch = parseBoolEnv(env['BIO_HEADLESS_ALLOW_PROFILE_SWITCH'], true)
  let allowBundleManage = parseBoolEnv(env['BIO_HEADLESS_ALLOW_BUNDLE_MANAGE'], false)
  let showHelp = false
  let showVersion = false

  for (let i = 0; i < normalizedArgv.length; i++) {
    const tokenArg = normalizedArgv[i]
    if (tokenArg === undefined) continue

    if (tokenArg === '-h' || tokenArg === '--help') {
      showHelp = true
      continue
    }
    if (tokenArg === '-v' || tokenArg === '--version') {
      showVersion = true
      continue
    }
    if (tokenArg === '--headless') {
      headless = true
      continue
    }
    if (tokenArg === '--no-open') {
      explicitOpenBrowser = false
      continue
    }
    if (tokenArg === '--open') {
      explicitOpenBrowser = true
      continue
    }
    if (tokenArg === '--no-auto-install') {
      autoInstall = false
      continue
    }
    if (tokenArg === '--auto-install') {
      autoInstall = true
      continue
    }
    if (tokenArg === '--allow-solve') {
      allowSolve = true
      continue
    }
    if (tokenArg === '--no-allow-solve') {
      allowSolve = false
      continue
    }
    if (tokenArg === '--allow-profile-switch') {
      allowProfileSwitch = true
      continue
    }
    if (tokenArg === '--no-profile-switch') {
      allowProfileSwitch = false
      continue
    }
    if (tokenArg === '--allow-bundle-manage') {
      allowBundleManage = true
      continue
    }
    if (tokenArg === '--no-bundle-manage') {
      allowBundleManage = false
      continue
    }
    if (tokenArg === '--profile' || tokenArg === '-p') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: `参数 ${tokenArg} 缺少工作台 id（可选：${SUPPORTED_PROFILES.join(' / ')}）` }
      }
      profile = value
      i++
      continue
    }
    if (tokenArg.startsWith('--profile=')) {
      const value = tokenArg.slice('--profile='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --profile 不能为空' }
      }
      profile = value
      continue
    }
    if (tokenArg === '--port') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --port 缺少端口号' }
      }
      port = Number(value)
      i++
      continue
    }
    if (tokenArg.startsWith('--port=')) {
      port = Number(tokenArg.slice('--port='.length).trim())
      continue
    }
    if (tokenArg === '--host') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --host 缺少监听地址' }
      }
      host = value.trim()
      i++
      continue
    }
    if (tokenArg.startsWith('--host=')) {
      const value = tokenArg.slice('--host='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --host 不能为空' }
      }
      host = value
      continue
    }
    if (tokenArg === '--token') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --token 缺少密钥值' }
      }
      token = value.trim()
      i++
      continue
    }
    if (tokenArg.startsWith('--token=')) {
      const value = tokenArg.slice('--token='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --token 不能为空' }
      }
      token = value
      continue
    }
    if (tokenArg === '--workspace-root') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --workspace-root 缺少目录路径' }
      }
      workspaceRoot = value
      i++
      continue
    }
    if (tokenArg.startsWith('--workspace-root=')) {
      const value = tokenArg.slice('--workspace-root='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --workspace-root 不能为空' }
      }
      workspaceRoot = value
      continue
    }
    if (tokenArg === '--confirm-policy') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined || !isConfirmPolicy(value.trim().toLowerCase())) {
        return {
          ok: false,
          error: `参数 --confirm-policy 必须是 ${HEADLESS_CONFIRM_POLICIES.join(' | ')}`,
        }
      }
      confirmPolicy = value.trim().toLowerCase() as HeadlessConfirmPolicyArg
      i++
      continue
    }
    if (tokenArg.startsWith('--confirm-policy=')) {
      const value = tokenArg.slice('--confirm-policy='.length).trim().toLowerCase()
      if (!isConfirmPolicy(value)) {
        return {
          ok: false,
          error: `参数 --confirm-policy 必须是 ${HEADLESS_CONFIRM_POLICIES.join(' | ')}`,
        }
      }
      confirmPolicy = value
      continue
    }
    if (tokenArg === '--data-dir') {
      const value = readNextValue(normalizedArgv, i)
      if (value === undefined) {
        return { ok: false, error: '参数 --data-dir 缺少目录路径' }
      }
      dataDir = value
      i++
      continue
    }
    if (tokenArg.startsWith('--data-dir=')) {
      const value = tokenArg.slice('--data-dir='.length).trim()
      if (!value) {
        return { ok: false, error: '参数 --data-dir 不能为空' }
      }
      dataDir = value
      continue
    }

    return { ok: false, error: `未知参数：${tokenArg}（使用 --help 查看用法）` }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: `无效端口号：${String(port)}（必须为 1–65535 整数）` }
  }

  if (headless) {
    openBrowser = false
    if (!isLoopbackHost(host) && token === undefined) {
      return {
        ok: false,
        error:
          `Headless 模式绑定非回环地址（${host}）时必须通过 --token 或 BIO_HEADLESS_TOKEN 提供鉴权密钥`,
      }
    }
  } else if (explicitOpenBrowser !== undefined) {
    openBrowser = explicitOpenBrowser
  }

  return {
    ok: true,
    args: {
      profile,
      port,
      dataDir,
      openBrowser,
      autoInstall,
      headless,
      host,
      token,
      workspaceRoot,
      allowSolve,
      confirmPolicy,
      allowProfileSwitch,
      allowBundleManage,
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
    '  bio [serve] [选项]',
    '  bio plugin <list|install|update|remove> [选项]',
    '  bio bundle <list|install|update|remove> [选项]',
    '  bio validate --profile <id> <ifc> [--json]',
    '',
    '通用选项:',
    `  -p, --profile <id>         启动工作台（默认：${DEFAULT_CLI_PROFILE}；内置：${SUPPORTED_PROFILES.join(' / ')}，亦支持已安装 Bundle 提供的 Profile）`,
    `      --port <number>        监听端口（默认：${DEFAULT_CLI_PORT}）`,
    '      --data-dir <dir>       数据与设置存储目录（默认：用户配置目录）',
    '      --no-open              启动后不自动打开浏览器',
    '      --no-auto-install      本地缺少对应 Bundle 时不自动安装（可用 BIO_NO_AUTO_INSTALL=1）',
    '  -v, --version              显示版本号',
    '  -h, --help                 显示帮助信息',
    '',
    '无头（Headless）HTTP 模式选项（ADR-0078）:',
    '      --headless             纯服务端无头模式（不托管前端与内置 AI 助手，默认自动禁用打开浏览器）',
    `      --host <addr>          监听地址（默认：${DEFAULT_HEADLESS_HOST}；非回环地址强制要求 --token）`,
    '      --token <secret>       Bearer 鉴权密钥（亦可设 BIO_HEADLESS_TOKEN）',
    '      --workspace-root <dir> 限制项目文件读写与导出的根目录（写入 BIO_LOCAL_FILE_ROOTS）',
    '      --allow-solve          允许外部 Agent 通过 /api/tools/call 调用 struct.run / struct.run_staged',
    '      --confirm-policy <p>   变更确认策略：require（默认）| reversible-auto | all-auto',
    '      --no-profile-switch    禁止运行时 POST /api/profile/switch 动态切换工作台（默认允许）',
    '      --allow-bundle-manage  允许 HTTP 触发 Bundle/插件 npm 安装更新卸载（默认禁止）',
    '',
    'Bundle 与插件管理:',
    '  `bio plugin --help`  查看外部插件安装、更新、列表与卸载用法',
    '  `bio bundle --help`  查看 Bundle 按需安装、更新、列表与卸载用法',
    '',
    'IFC 校验:',
    '  `bio validate --help` 查看 IFC profile IDS 校验与外部校验器环境变量',
  ].join('\n')
}
