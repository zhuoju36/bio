import {
  allowsInsecureSpeechBaseUrl,
  checkSpeechBaseUrlSync,
  type BaseUrlCheck,
} from './base-url.ts'

/** 语音识别接口的两种服务商。DeepSeek 使用专用 `/v1/tools/asr`，custom 使用 OpenAI 兼容接口。 */
export type SpeechProviderKind = 'deepseek' | 'custom'

/** 录音时长上限（与客户端提示同源；服务端也强制校验）。 */
export const SPEECH_MAX_DURATION_SECONDS = 120

/** 单次上传的字节上限（DeepSeek 语音接口允许的上限）。 */
export const SPEECH_MAX_BYTES = 8 * 1024 * 1024

/** 设置页的字段形状（由 `defineConfig` 校验；这里只描述显式传入的部分）。 */
export interface SpeechPluginConfig {
  readonly provider?: string
  readonly baseUrl?: string
  readonly model?: string
  readonly apiKey?: string
  readonly timeoutSeconds?: number
}

/** 送入解析的 env 只读视图（测试可传自己的对象）。 */
export type SpeechEnvironment = Readonly<Record<string, string | undefined>>

/** 一次解析后的固定连接参数；API Key 只留在这个对象里，不下发浏览器。 */
export interface SpeechConnection {
  readonly provider: SpeechProviderKind
  readonly providerLabel: string
  readonly baseUrl: string
  readonly model: string
  readonly apiKey: string | undefined
  readonly configured: boolean
  readonly unavailableReason?: string
  readonly baseUrlError?: string
  readonly timeoutMs: number
  readonly allowLocalInsecure: boolean
  readonly maxDurationSeconds: number
  readonly maxBytes: number
}

/**
 * 把设置 + 环境变量解析为一次语音识别可用的连接参数。
 *
 * 规则与 AI 助手一致：显式配置优先，空串回退环境变量；默认只允许 https，
 * 特殊情况下由部署方显式打开 `BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1` 才允许
 * 回环 http 用于本地开发。错误原因不含密钥。
 */
export function resolveSpeechConnection(
  config: SpeechPluginConfig = {},
  env: SpeechEnvironment = process.env,
): SpeechConnection {
  const provider: SpeechProviderKind = config.provider === 'custom' ? 'custom' : 'deepseek'
  const providerLabel = provider === 'deepseek' ? 'DeepSeek' : 'OpenAI 兼容'
  const allowLocalInsecure = allowsInsecureSpeechBaseUrl(env)
  const defaultBaseUrl = provider === 'deepseek' ? 'https://api.deepseek.com' : ''
  const configuredBaseUrl =
    typeof config.baseUrl === 'string' && config.baseUrl.trim() !== ''
      ? config.baseUrl.trim()
      : defaultBaseUrl

  const baseCheck: BaseUrlCheck = checkSpeechBaseUrlSync(configuredBaseUrl, {
    allowLocalInsecure,
  })
  const baseUrlError = baseCheck.ok ? undefined : baseCheck.reason
  const baseUrl = baseCheck.ok
    ? baseCheck.url.href.replace(/\/+$/, '')
    : configuredBaseUrl.replace(/\/+$/, '')

  const envKey =
    provider === 'deepseek'
      ? env['DEEPSEEK_API_KEY']
      : env['SPEECH_API_KEY']
  const configuredKey =
    typeof config.apiKey === 'string' && config.apiKey.trim() !== ''
      ? config.apiKey.trim()
      : envKey?.trim()
  const apiKey = configuredKey === undefined || configuredKey === '' ? undefined : configuredKey

  const model =
    provider === 'custom'
      ? (typeof config.model === 'string' && config.model.trim() !== ''
          ? config.model.trim()
          : 'whisper-1')
      : ''

  const rawTimeout =
    typeof config.timeoutSeconds === 'number' && Number.isFinite(config.timeoutSeconds)
      ? config.timeoutSeconds
      : 30
  const timeoutSeconds = Math.min(Math.max(rawTimeout, 5), 300)

  let unavailableReason: string | undefined
  if (baseUrlError !== undefined) {
    unavailableReason = `接口地址不可用：${baseUrlError}`
  } else if (apiKey === undefined) {
    unavailableReason =
      provider === 'deepseek'
        ? '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 DEEPSEEK_API_KEY 环境变量。'
        : '未配置语音识别 API Key：请在 设置 → 语音识别 填写，或设置 SPEECH_API_KEY 环境变量。'
  }

  return {
    provider,
    providerLabel,
    baseUrl,
    model,
    apiKey,
    configured: unavailableReason === undefined,
    ...(unavailableReason === undefined ? {} : { unavailableReason }),
    ...(baseUrlError === undefined ? {} : { baseUrlError }),
    timeoutMs: Math.round(timeoutSeconds * 1000),
    allowLocalInsecure,
    maxDurationSeconds: SPEECH_MAX_DURATION_SECONDS,
    maxBytes: SPEECH_MAX_BYTES,
  }
}

/**
 * 组装最终请求 URL（不包含查询参数）。
 *
 * DeepSeek 的语音接口是 `/v1/tools/asr`，传入的 baseUrl 可能已经带 `/v1`；
 * custom 按 OpenAI 兼容约定拼 `/audio/transcriptions`。
 */
export function speechEndpoint(provider: SpeechProviderKind, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  if (provider === 'deepseek') {
    return base.endsWith('/v1') ? `${base}/tools/asr` : `${base}/v1/tools/asr`
  }
  return `${base}/audio/transcriptions`
}
