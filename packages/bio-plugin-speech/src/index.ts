import { defineConfig, Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'

import {
  resolveSpeechConnection,
  type SpeechConnection,
  type SpeechPluginConfig,
  type SpeechProviderKind,
} from './config.ts'
import { SpeechError } from './errors.ts'
import {
  transcribeAudio,
  type SpeechTranscriptionResult,
} from './transcribe.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './wav.ts'
export { transcribeAudio, type SpeechFetchLike, type TranscribeAudioOptions } from './transcribe.ts'

/**
 * 语音输入（ASR）服务端插件的配置。
 *
 * 这一层只做语音转文字，不依赖 AI 助手；AI 面板通过宿主路由消费它。
 * 设置页由 `defineConfig` 自动生成，密钥不会下发浏览器。
 */
export const SPEECH_CONFIG = defineConfig({
  label: '语音识别',
  description:
    'AI 助手语音输入的语音转文字服务。支持 DeepSeek 语音接口（/v1/tools/asr）和 OpenAI 兼容的 /audio/transcriptions；密钥只保存在服务端。',
  fields: {
    provider: {
      kind: 'select',
      label: '服务商',
      default: 'deepseek',
      values: ['deepseek', 'custom'],
      description:
        'deepseek 使用 /v1/tools/asr；custom 使用 OpenAI 兼容的 /audio/transcriptions。',
    },
    baseUrl: {
      kind: 'string',
      label: '接口地址',
      default: '',
      pattern:
        '^(?:https://[^\\s]+|http://(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?(?:/[^\\s]*)?)?$',
      description:
        'deepseek 留空默认 https://api.deepseek.com；custom 必须填写。只接受 https，' +
        '本地开发使用回环 http 时需部署方设置 BIO_SPEECH_ALLOW_INSECURE_BASE_URL=1。' +
        '路径会自动补：DeepSeek /v1/tools/asr，custom /audio/transcriptions。',
    },
    model: {
      kind: 'string',
      label: '模型（自定义服务）',
      default: 'whisper-1',
      description: '仅 provider=custom 使用；DeepSeek 服务自动识别，不需要填写模型。',
    },
    apiKey: {
      kind: 'string',
      label: 'API Key',
      default: '',
      secret: true,
      description:
        '留空可回退环境变量：DeepSeek 用 DEEPSEEK_API_KEY，custom 用 SPEECH_API_KEY。密钥不会返回浏览器。',
    },
    timeoutSeconds: {
      kind: 'number',
      label: '识别超时（秒）',
      default: 30,
      min: 5,
      max: 300,
      step: 1,
      description: '包含上传与等待识别结果的总时限。',
    },
  },
})

/** `ctx.speech` 的服务面；由 `bio-plugin-speech` 提供。 */
export interface SpeechService {
  readonly provider: SpeechProviderKind
  readonly providerLabel: string
  readonly model: string
  readonly configured: boolean
  readonly unavailableReason: string | undefined
  readonly maxDurationSeconds: number
  readonly maxBytes: number
  transcribe(
    audio: Uint8Array,
    options?: { readonly signal?: AbortSignal },
  ): Promise<SpeechTranscriptionResult>
}

declare module '@building-in-one/bio-sdk' {
  interface PluginContext {
    speech?: SpeechService
  }
}

/**
 * 服务端语音识别插件。
 *
 * 只暴露一个 `transcribe(WAV) -> text` 边界；目前默认走云端，后续可在这个包内
 * 增加本地 SenseVoice / whisper 等 provider，而 AI 面板与服务端路由无需改变。
 */
export class SpeechPlugin extends Service implements SpeechService {
  static inject = ['bio']
  static Config = SPEECH_CONFIG

  readonly provider: SpeechProviderKind
  readonly providerLabel: string
  readonly model: string
  private readonly connection: SpeechConnection

  constructor(ctx: Context, config: SpeechPluginConfig = {}) {
    super(ctx, 'speech')
    this.connection = resolveSpeechConnection(config, process.env)
    this.provider = this.connection.provider
    this.providerLabel = this.connection.providerLabel
    this.model = this.connection.model
  }

  get configured(): boolean {
    return this.connection.configured
  }

  get unavailableReason(): string | undefined {
    return this.connection.unavailableReason
  }

  get maxDurationSeconds(): number {
    return this.connection.maxDurationSeconds
  }

  get maxBytes(): number {
    return this.connection.maxBytes
  }

  async transcribe(
    audio: Uint8Array,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SpeechTranscriptionResult> {
    if (!this.connection.configured) {
      throw new SpeechError(
        'not-configured',
        503,
        this.connection.unavailableReason ?? '语音识别尚未配置。',
      )
    }
    return transcribeAudio(this.connection, audio, {
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  }
}

export default SpeechPlugin
