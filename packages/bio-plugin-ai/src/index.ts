import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { defineConfig } from '@building-in-one/bio-core'

import {
  AiBaseUrlError,
  allowsInsecureBaseUrl,
  checkAiBaseUrlSync,
  forbidsPrivateNetworkBaseUrl,
  hostnameOf,
  inspectAiBaseUrl,
  originOfBaseUrl,
  resolveAiRequestBaseUrl,
} from './base-url.ts'
import type { AiBaseUrlRisk, LookupLike } from './base-url.ts'
import { createFakeProvider, loadFakeScriptFromFile } from './fake-provider.ts'
import type { FakeProvider } from './fake-provider.ts'
import { describeImageProviderError, messagesHaveImageParts } from './image-errors.ts'
import { createPinnedFetch } from './pinned-fetch.ts'
import type { PinnedFetchHandle } from './pinned-fetch.ts'
import { requestChatCompletionStream } from './stream.ts'

export {
  FORBID_PRIVATE_NETWORK_ENV,
  classifyIpAddress,
  forbidsPrivateNetworkBaseUrl,
  inspectAiBaseUrl,
  isLoopbackHostname,
  isPrivateAddress,
  normalizeHostname,
  originOfBaseUrl,
} from './base-url.ts'
export { createPinnedFetch } from './pinned-fetch.ts'
export type { PinnedFetchHandle, PinnedFetchInit, PinnedFetchResponse } from './pinned-fetch.ts'
export type {
  AiBaseUrlAddressClass,
  AiBaseUrlInspection,
  AiBaseUrlRisk,
} from './base-url.ts'

/**
 * AI 助手插件（服务端半边）。
 *
 * 按 [ADR-0016](../../../docs/adr/0016-llm-as-caller.md)，模型是**一等调用方**：
 * 它不持有状态、不做判定，只负责把人的意图翻译成一串工具调用。
 * 能力表由别的插件提供（`window.__draftTools`），这里只做一件事——
 * **把对话转发给模型，把密钥留在服务端**。
 *
 * 密钥不进浏览器是刻意的：浏览器能读到的东西，用户也能读到，
 * 而一个能花额度的 key 不该出现在页面里。
 */

/**
 * 设置页可选的内置供应商顺序（不含只能在测试环境由 `AI_PROVIDER=fake` 打开的 fake）。
 * 先把国内常用服务放在前面，再接 OpenAI / Anthropic / Google，custom 永远在最后。
 */
export const AI_PROVIDER_VALUES = [
  'deepseek',
  'kimi',
  'qwen',
  'zhipu',
  'minimax',
  'xiaomi',
  'antling',
  'openai',
  'anthropic',
  'google',
  'custom',
] as const

/**
 * 插件配置。
 *
 * 走 `defineConfig` 之后设置页自动出现，不需要写界面代码（ADR-0013）。
 */
export const AI_CONFIG = defineConfig({
  label: 'AI 助手',
  description: '用对话驱动图纸编辑。需要 OpenAI 兼容接口与一个 API Key。',
  fields: {
    provider: {
      kind: 'select',
      label: '服务商',
      default: 'deepseek',
      values: [...AI_PROVIDER_VALUES],
      description:
        '决定下面接口地址 / 模型 / 密钥环境变量的默认值；custom 为自定义 OpenAI 兼容服务，接口地址必须显式填写。显式填写下面字段则覆盖预设。',
    },
    baseUrl: {
      kind: 'string',
      label: '接口地址',
      default: '',
      // 这里只校验 URL 形状；公网 http / 元数据 / 私网确认等语义校验在保存
      // 路由（inspectAiBaseUrl）与运行时（base-url.ts）完成。
      pattern: '^(?:https?://[^\\s]+)?$',
      description:
        '留空 = 按所选服务商的内置 OpenAI 兼容端点（DeepSeek / Kimi / 通义千问 / 智谱 / MiniMax / 小米 / 蚂蚁百灵 / OpenAI / Anthropic / Google）。Anthropic 与 Google 使用官方 OpenAI 兼容层。选择 custom 时必须填自定义根地址（如 https://example.com/v1）。公网主机只接受 https://；私网 / 本机地址可使用 https:// 或 http://，保存时会弹出风险确认。链路本地 / 元数据地址一律拒绝。' +
        '换成非预设主机时必须重新填写 API Key（不会继承旧配置）。路径会自动补 /chat/completions',
    },
    model: {
      kind: 'string',
      label: '模型',
      default: '',
      description:
        '留空 = 按服务商默认模型（例如 DeepSeek deepseek-flash、OpenAI gpt-5.4、Anthropic claude-opus-5-6、Google gemini-3.5-flash、通义千问 qwen3.8-max、智谱 glm-5.4、MiniMax MiniMax-M4、小米 mimo-v2.6-pro、蚂蚁百灵 Ling-3.2-flash）；custom 时必须填写自定义端点支持的模型 id。设置页会在选择服务商后从服务商 /models 读取可用模型，内置服务商在没有目录接口时使用内置模型清单；custom 也可手动填写模型。',
    },
    reasoningEffort: {
      kind: 'string',
      label: '思考强度',
      default: '',
      description:
        '留空 = 使用模型默认档位；可用档位随模型元数据（/models 的 effort / reasoning 信息）自动填入，常见值 low / high / max。',
    },
    contextWindow: {
      kind: 'number',
      label: '最大上下文（tokens）',
      default: 0,
      min: 0,
      step: 1,
      description:
        '0 = 未指定，由模型元数据自动填入；这是模型的最大上下文档位，不是单次输出长度。',
    },
    imageInput: {
      kind: 'boolean',
      label: '图片输入',
      default: true,
      description:
        '允许在 AI 对话里上传图片。需要所选模型支持图片输入（当前 DeepSeek Flash 已实测支持）；关闭后隐藏图片入口并拒绝上传请求。',
    },
    apiKey: {
      kind: 'string',
      label: 'API Key',
      default: '',
      // 敏感值：设置服务不回传明文（/api/settings 只给"已配置"），表单渲染密码框
      secret: true,
      description:
        '留空则使用服务端已预先配置的 API Key（各内置服务商可由对应的环境变量提供；custom 不继承旧服务商的 key，必须在此填写）；也可在此填写。',
    },
    privateNetworkApprovedOrigin: {
      kind: 'string',
      label: '已确认的私网来源',
      default: '',
      description:
        '服务端内部记录：用户在设置页显式确认风险后保存的私网 / 本机模型来源（scheme://host[:port]）。切回公网或更换地址时自动清空。',
    },
  },
})

/** 当前支持的服务商。`custom` 是用户自填 URL / 模型的 OpenAI 兼容端点；`fake` 只能由环境变量开启。 */
export type AiProvider =
  | 'deepseek'
  | 'kimi'
  | 'qwen'
  | 'zhipu'
  | 'minimax'
  | 'xiaomi'
  | 'antling'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'custom'
  | 'fake'

/** 一个服务商的默认连接参数（纯数据，便于设置页说明与单测）。 */
export interface AiProviderPreset {
  /** 面向界面的名字。 */
  readonly label: string
  /** OpenAI 兼容根地址（不含尾部斜杠）。 */
  readonly baseUrl: string
  /** 官方默认模型。 */
  readonly model: string
  /** 按优先级尝试的密钥环境变量。 */
  readonly apiKeyEnv: readonly string[]
  /**
   * 内置模型清单：`/models` 不可用（例如 Anthropic 兼容层没有 OpenAI 形状的
   * 模型列表）或读取失败时的兜底；远端可读时用于补齐思考强度等元数据。
   */
  readonly models: readonly AiModelOption[]
}

/**
 * 服务商预设（对齐 DSH 的“内置供应商 + 安装目录”思路）。
 *
 * 传输层统一走 OpenAI 兼容的 `/chat/completions`，所以内置供应商的 baseUrl
 * 都是各自的 OpenAI 兼容端点（OpenAI / Anthropic / Gemini 使用官方兼容层；
 * Anthropic 兼容层会忽略 `reasoning_effort`，因此 Claude 的内置条目不带强度
 * 档位，不伪造不可用的选项）。模型清单是参考 DSH 安装目录的精选子集，远端
 * `/models` 可读时仍以远端为准并合并这里的元数据。
 */
function aiModel(
  id: string,
  name: string,
  contextWindow: number,
  options: {
    readonly maxOutputTokens?: number
    readonly reasoningEfforts?: readonly string[]
    readonly defaultReasoningEffort?: string
  } = {},
): AiModelOption {
  const efforts = options.reasoningEfforts
  return {
    id,
    name,
    contextWindow,
    ...(options.maxOutputTokens === undefined ? {} : { maxOutputTokens: options.maxOutputTokens }),
    ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
    ...(options.defaultReasoningEffort === undefined
      ? {}
      : { defaultReasoningEffort: options.defaultReasoningEffort }),
    supportsReasoning: efforts !== undefined && efforts.length > 0,
  }
}

export const PROVIDER_PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    apiKeyEnv: ['DEEPSEEK_API_KEY'],
    models: [
      aiModel('deepseek-flash', 'DeepSeek V4.1 Flash', 1000000, {
        maxOutputTokens: 384000,
        reasoningEfforts: ['low', 'high', 'max'],
      }),
      aiModel('deepseek-v4-pro', 'DeepSeek V4 Pro', 1000000, {
        maxOutputTokens: 384000,
        reasoningEfforts: ['high', 'max'],
      }),
    ],
  },
  kimi: {
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3.1-pro',
    apiKeyEnv: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    models: [
      aiModel('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1048576, {
        maxOutputTokens: 1048576,
        reasoningEfforts: ['low', 'high', 'max'],
        defaultReasoningEffort: 'max',
      }),
      aiModel('kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed', 1048576, {
        maxOutputTokens: 1048576,
        reasoningEfforts: ['low', 'high', 'max'],
        defaultReasoningEffort: 'max',
      }),
      aiModel('kimi-k3', 'Kimi K3', 1048576, {
        maxOutputTokens: 1048576,
        reasoningEfforts: ['low', 'high', 'max'],
        defaultReasoningEffort: 'max',
      }),
    ],
  },
  qwen: {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-max',
    apiKeyEnv: ['DASHSCOPE_API_KEY'],
    models: [
      aiModel('qwen3.8-max', 'Qwen3.8 Max', 1000000, { maxOutputTokens: 131072 }),
      aiModel('qwen4-max', 'Qwen4 Max', 1000000, { maxOutputTokens: 262144 }),
      aiModel('qwen3.8-flash', 'Qwen3.8 Flash', 1000000, { maxOutputTokens: 131072 }),
      aiModel('qwen3.7-plus', 'Qwen3.7 Plus', 1000000, { maxOutputTokens: 65536 }),
    ],
  },
  zhipu: {
    label: '智谱',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.4',
    apiKeyEnv: ['ZHIPUAI_API_KEY', 'ZAI_API_KEY'],
    models: [
      aiModel('glm-5.4', 'GLM-5.4', 1000000, {
        maxOutputTokens: 131072,
        reasoningEfforts: ['low', 'high', 'max'],
      }),
      aiModel('glm-5.3', 'GLM-5.3', 1000000, {
        maxOutputTokens: 131072,
        reasoningEfforts: ['low', 'high', 'max'],
      }),
      aiModel('glm-5.3-flash', 'GLM-5.3-Flash', 1000000, {
        maxOutputTokens: 131072,
        reasoningEfforts: ['low', 'high', 'max'],
      }),
    ],
  },
  minimax: {
    label: 'MiniMax',
    baseUrl: 'https://api.minimax.cn/v1',
    model: 'MiniMax-M4',
    apiKeyEnv: ['MINIMAX_API_KEY', 'MINIMAX_CN_API_KEY'],
    models: [
      aiModel('MiniMax-M4', 'MiniMax-M4', 1000000, {
        maxOutputTokens: 262144,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      }),
      aiModel('MiniMax-M4-Highspeed', 'MiniMax-M4-Highspeed', 1000000, {
        maxOutputTokens: 262144,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      }),
      aiModel('MiniMax-M3.1-Flash', 'MiniMax-M3.1-Flash', 1000000, {
        maxOutputTokens: 524288,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      }),
      aiModel('MiniMax-M3', 'MiniMax-M3', 1000000, { maxOutputTokens: 524288 }),
      aiModel('MiniMax-M2.7', 'MiniMax-M2.7', 204800, { maxOutputTokens: 131072 }),
    ],
  },
  xiaomi: {
    label: '小米',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.6-pro',
    apiKeyEnv: ['MIMO_API_KEY', 'XIAOMI_API_KEY'],
    models: [
      aiModel('mimo-v2.6-pro', 'MiMo-V2.6-Pro', 1048576, { maxOutputTokens: 131072 }),
      aiModel('mimo-v2.6-flash', 'MiMo-V2.6-Flash', 1048576, { maxOutputTokens: 131072 }),
      aiModel('mimo-v2.6-pro-ultraspeed', 'MiMo-V2.6-Pro-UltraSpeed', 1048576, {
        maxOutputTokens: 131072,
      }),
    ],
  },
  antling: {
    label: '蚂蚁百灵',
    baseUrl: 'https://api.ant-ling.com/v1',
    model: 'Ling-3.2-flash',
    apiKeyEnv: ['ANT_LING_API_KEY'],
    models: [
      aiModel('Ling-3.2-flash', 'Ling 3.2 Flash', 1000000, { maxOutputTokens: 32768 }),
      aiModel('Ling-3.1-flash', 'Ling 3.1 Flash', 1000000, { maxOutputTokens: 32768 }),
      aiModel('Ling-3.0-flash', 'Ling 3.0 Flash', 262144, { maxOutputTokens: 32768 }),
      aiModel('Ling-3.0-flash-VL', 'Ling 3.0 Flash VL', 262144, { maxOutputTokens: 32768 }),
      aiModel('Ling-3.0-tiny', 'Ling 3.0 Tiny', 131072, { maxOutputTokens: 32768 }),
    ],
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.4',
    apiKeyEnv: ['OPENAI_API_KEY'],
    models: [
      aiModel('gpt-5.4', 'GPT-5.4', 272000, {
        maxOutputTokens: 128000,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'none',
      }),
      aiModel('gpt-5.4-mini', 'GPT-5.4 mini', 400000, {
        maxOutputTokens: 128000,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'none',
      }),
      aiModel('gpt-5.4-pro', 'GPT-5.4 Pro', 1050000, {
        maxOutputTokens: 128000,
        reasoningEfforts: ['medium', 'high', 'xhigh'],
      }),
      aiModel('gpt-5.2', 'GPT-5.2', 400000, {
        maxOutputTokens: 128000,
        reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'none',
      }),
      aiModel('gpt-4.1', 'GPT-4.1', 1047576, { maxOutputTokens: 32768 }),
    ],
  },
  anthropic: {
    label: 'Anthropic',
    // OpenAI SDK 兼容层；reasoning_effort 会被忽略，内置条目因此不提供强度档位。
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-opus-5-6',
    apiKeyEnv: ['ANTHROPIC_API_KEY'],
    models: [
      aiModel('claude-opus-5-6', 'Claude Opus 5.6', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-opus-5-5', 'Claude Opus 5.5', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-opus-5', 'Claude Opus 5', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-sonnet-5-6', 'Claude Sonnet 5.6', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-sonnet-5', 'Claude Sonnet 5', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-haiku-5-5', 'Claude Haiku 5.5', 1000000, { maxOutputTokens: 128000 }),
      aiModel('claude-haiku-4-5', 'Claude Haiku 4.5', 200000, { maxOutputTokens: 128000 }),
    ],
  },
  google: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash',
    apiKeyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    models: [
      aiModel('gemini-3.8-flash', 'Gemini 3.8 Flash', 1048576, {
        maxOutputTokens: 65536,
        reasoningEfforts: ['low', 'medium', 'high'],
      }),
      aiModel('gemini-3.5-flash', 'Gemini 3.5 Flash', 1048576, {
        maxOutputTokens: 65536,
        reasoningEfforts: ['minimal', 'low', 'medium', 'high'],
      }),
      aiModel('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview', 1048576, {
        maxOutputTokens: 65536,
        reasoningEfforts: ['low', 'medium', 'high'],
      }),
      aiModel('gemini-2.5-pro', 'Gemini 2.5 Pro', 1048576, { maxOutputTokens: 65536 }),
      aiModel('gemini-2.5-flash', 'Gemini 2.5 Flash', 1048576, { maxOutputTokens: 65536 }),
    ],
  },
  // 用户自填 URL / 模型 / 密钥的 OpenAI 兼容端点。空 baseUrl 是刻意的：
  // 没有"默认地址"可猜，必须在设置页填写。
  custom: {
    label: '自定义',
    baseUrl: '',
    model: '',
    apiKeyEnv: [],
    models: [],
  },
  // 仅测试 / 演示：`AI_PROVIDER=fake` 时启用脚本化回复。没有密钥、不发网络请求；
  // 配置里的 provider 下拉框不列出它（生产配置无法选中）。
  fake: {
    label: 'Fake（测试）',
    baseUrl: 'fake://scripted',
    model: 'fake-scripted',
    apiKeyEnv: [],
    models: [],
  },
} satisfies Record<AiProvider, AiProviderPreset>

/** 配置里与连接有关的部分。 */
export interface AiConnectionConfig {
  readonly provider?: string
  readonly baseUrl?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly contextWindow?: number
  readonly apiKey?: string
  /** 服务端持久化的已确认私网来源（scheme://host[:port]）；仅当与当前 baseUrl 同源时放行私网。 */
  readonly privateNetworkApprovedOrigin?: string
}

/** 环境变量的只读视图（单测传显式对象，生产传 `process.env`）。 */
export type AiEnvironment = Readonly<Record<string, string | undefined>>

/** 解析后的连接参数。 */
export interface ResolvedAiConnection {
  readonly provider: AiProvider
  readonly providerLabel: string
  readonly baseUrl: string
  readonly model: string
  readonly reasoningEffort: string
  readonly contextWindow: number
  readonly apiKey: string | undefined
  /**
   * 运行时是否允许解析到私网 / 回环地址。
   *
   * 仅当当前 `baseUrl` 的归一化来源与持久化的 `privateNetworkApprovedOrigin` 一致
   * （或显式启用 `BIO_AI_ALLOW_INSECURE_BASE_URL=1`），且未被 `BIO_AI_FORBID_PRIVATE_NETWORK=1`
   * 禁止时为 `true`。按公网保存的地址在运行时始终保持严格公网校验，防止 DNS 静默漂移到内网。
   */
  readonly allowPrivateNetwork: boolean
  /**
   * `baseUrl` 未通过安全校验时的可操作原因；`undefined` = 通过。
   *
   * 校验失败不抛异常：插件构造不能因为一条坏配置就让整个配置装配失败。
   * 真正发请求的入口（`chat` / `chatStream` / `verify`）会先看这个字段并
   * 拒绝发请求，因此坏配置不会带着密钥打出去。
   */
  readonly baseUrlError: string | undefined
}

/** 两个 URL 的来源（协议 + 主机 + 端口）是否相同；解析失败或无有效 origin 视为不同。 */
function sameOrigin(left: string, right: string): boolean {
  try {
    const a = new URL(left)
    const b = new URL(right)
    if (a.origin === 'null' || b.origin === 'null') return false
    return a.origin === b.origin
  } catch {
    return false
  }
}

/** 设置页保存 `bio-plugin-ai` 配置时的私网确认与来源绑定校验结果。 */
export type AiSettingsUpdateCheck =
  | { readonly ok: true; readonly patch: Record<string, unknown> }
  | {
      readonly ok: false
      readonly status: 403 | 409 | 422
      readonly code:
        | 'ai-base-url-invalid'
        | 'ai-private-network-forbidden'
        | 'ai-private-network-confirmation-required'
      readonly error: string
      readonly risk?: AiBaseUrlRisk
      readonly host?: string
      readonly origin?: string
    }

/**
 * 校验并清洗 `bio-plugin-ai` 的设置更新 patch：
 * 1. 始终剥离客户端伪造的 `privateNetworkApprovedOrigin`；
 * 2. 若 patch 改了 `baseUrl`：
 *    - 为空或公网地址：自动清空 `privateNetworkApprovedOrigin: ''`；
 *    - 私网 / 回环地址：受 `BIO_AI_FORBID_PRIVATE_NETWORK=1` 硬拦截（403）；
 *      未携带 `acknowledgePrivateNetwork: true` 时返回 409 要求确认；
 *      确认后仅把当前归一化 origin 写入 `privateNetworkApprovedOrigin`。
 */
export async function prepareAiSettingsUpdate(options: {
  readonly patch: unknown
  readonly acknowledgePrivateNetwork?: unknown
  readonly env?: AiEnvironment
  readonly lookup?: LookupLike
}): Promise<AiSettingsUpdateCheck> {
  const input =
    options.patch !== null && typeof options.patch === 'object' && !Array.isArray(options.patch)
      ? { ...(options.patch as Record<string, unknown>) }
      : {}
  delete input['privateNetworkApprovedOrigin']

  if (!Object.hasOwn(input, 'baseUrl')) {
    return { ok: true, patch: input }
  }

  const rawBaseUrl = typeof input['baseUrl'] === 'string' ? input['baseUrl'].trim() : ''
  if (rawBaseUrl === '') {
    input['privateNetworkApprovedOrigin'] = ''
    return { ok: true, patch: input }
  }

  const inspection = await inspectAiBaseUrl(
    rawBaseUrl,
    options.lookup === undefined ? {} : { lookup: options.lookup },
  )
  if (!inspection.ok) {
    return {
      ok: false,
      status: 422,
      code: 'ai-base-url-invalid',
      error: `接口地址不可用：${inspection.reason}`,
    }
  }

  if (inspection.risk === 'public') {
    input['privateNetworkApprovedOrigin'] = ''
    return { ok: true, patch: input }
  }

  if (forbidsPrivateNetworkBaseUrl(options.env ?? process.env)) {
    return {
      ok: false,
      status: 403,
      code: 'ai-private-network-forbidden',
      error: '当前部署策略已禁止配置私网或本机模型接口地址。',
      risk: inspection.risk,
      host: inspection.url.hostname,
      origin: inspection.url.origin,
    }
  }

  if (options.acknowledgePrivateNetwork !== true) {
    return {
      ok: false,
      status: 409,
      code: 'ai-private-network-confirmation-required',
      error: '模型接口地址指向私网或本机网络；请确认风险后再保存。',
      risk: inspection.risk,
      host: inspection.url.hostname,
      origin: inspection.url.origin,
    }
  }

  input['privateNetworkApprovedOrigin'] = inspection.url.origin
  return { ok: true, patch: input }
}

/** 去掉尾部的 `/`，避免拼出 `//chat/completions`。 */
function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '')
}

/**
 * 把插件配置 + 环境变量解析成实际连接参数。
 *
 * 规则（显式永远优先）：
 * 1. `provider` 支持 `AI_PROVIDER_VALUES` 中的内置服务商与 `custom`；`custom` 的
 *    接口地址与模型都由用户填写；未知值回退到 DeepSeek；
 * 2. `baseUrl` / `model` 留空才用服务商预设；
 * 3. `apiKey` 显式值 → 服务商环境变量（按预设顺序）→ `BIO_AI_API_KEY`；
 * 4. **`baseUrl` 偏离预设主机时，不继承配置里旧 key 或环境变量 key**：显式
 *    `apiKey` 才带走，否则视为未配置，强制用户重新输入。这是防"只改地址、
 *    把服务端密钥带去攻击者主机"的关键一步；
 * 5. 公网主机只接受 https；私网 / 回环主机允许 https 与 http（由设置页保存时
 *    确认，插件运行时允许已保存的值）；链路本地 / 元数据地址始终拒绝，
 *    原因写进 `baseUrlError`。
 *
 * 抽成纯函数是为了能直接测"默认值/覆盖/回退"这些决策点，不必起服务。
 */
function isConfiguredProvider(value: unknown): value is Exclude<AiProvider, 'fake'> {
  return (
    typeof value === 'string' &&
    value !== 'fake' &&
    Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, value)
  )
}

export function resolveAiConnection(
  config: AiConnectionConfig = {},
  env: AiEnvironment = process.env,
): ResolvedAiConnection {
  // 假 provider 只认环境变量：它绕过网络与密钥，绝不能由界面配置选中。
  const configuredProvider = config.provider
  const provider: AiProvider =
    env['AI_PROVIDER'] === 'fake'
      ? 'fake'
      : isConfiguredProvider(configuredProvider)
        ? configuredProvider
        : 'deepseek'
  const preset = PROVIDER_PRESETS[provider]

  const configuredBaseUrl = config.baseUrl?.trim() ?? ''
  const configuredModel = config.model?.trim() ?? ''
  const explicitApiKey = config.apiKey === undefined ? '' : config.apiKey
  const effectiveBaseUrl = trimTrailingSlashes(
    configuredBaseUrl !== '' ? configuredBaseUrl : preset.baseUrl,
  )

  const forbidPrivateNetwork = forbidsPrivateNetworkBaseUrl(env)
  const allowLocalInsecure = !forbidPrivateNetwork && allowsInsecureBaseUrl(env)
  const approvedOrigin = originOfBaseUrl(config.privateNetworkApprovedOrigin ?? '')
  const effectiveOrigin = originOfBaseUrl(effectiveBaseUrl)
  const allowPrivateNetwork =
    !forbidPrivateNetwork &&
    (allowLocalInsecure ||
      (approvedOrigin !== undefined &&
        effectiveOrigin !== undefined &&
        approvedOrigin === effectiveOrigin))

  const baseUrlError =
    provider === 'fake'
      ? undefined
      : provider === 'custom' && effectiveBaseUrl === ''
        ? '自定义服务商需要填写「接口地址」（OpenAI 兼容根地址，例如 https://example.com/v1）。'
        : (() => {
            const checked = checkAiBaseUrlSync(effectiveBaseUrl, {
              allowLocalInsecure,
              allowPrivateNetwork,
            })
            return checked.ok ? undefined : checked.reason
          })()

  // 从预设来源（scheme + host + port）改到别的来源：旧/环境密钥不能跟着走。
  // 即使主机名相同但协议降级成 http://，也不允许继承预设环境密钥。
  const customHost =
    configuredBaseUrl !== '' && !sameOrigin(effectiveBaseUrl, preset.baseUrl)

  let apiKey = explicitApiKey !== '' ? explicitApiKey : undefined
  if (apiKey === undefined && !customHost) {
    for (const name of preset.apiKeyEnv) {
      const value = env[name]
      if (value !== undefined && value !== '') {
        apiKey = value
        break
      }
    }
    if (apiKey === undefined) {
      const fallback = env['BIO_AI_API_KEY']
      if (fallback !== undefined && fallback !== '') apiKey = fallback
    }
  }
  // 坏地址永远不携带密钥：即便解析出 key，也不给任何发送路径使用。
  if (baseUrlError !== undefined) apiKey = undefined

  const reasoningEffort =
    typeof config.reasoningEffort === 'string' ? config.reasoningEffort.trim() : ''
  const contextWindow =
    typeof config.contextWindow === 'number' && Number.isFinite(config.contextWindow) && config.contextWindow > 0
      ? Math.floor(config.contextWindow)
      : 0
  return {
    provider,
    providerLabel: preset.label,
    baseUrl: effectiveBaseUrl,
    model: configuredModel !== '' ? configuredModel : preset.model,
    reasoningEffort,
    contextWindow,
    apiKey,
    allowPrivateNetwork,
    baseUrlError,
  }
}

/** 对话角色。 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** 模型发起的工具调用（OpenAI 形状）。 */
export interface ToolCall {
  readonly id: string
  readonly type: 'function'
  readonly function: { readonly name: string; readonly arguments: string }
}

/**
 * 一条消息里的图片附件引用（会话/历史存的只是引用，不是 base64）。
 *
 * 图片原始字节存在服务端 `DATA_DIR/ai-images/`；客户端和会话快照只保留
 * id 与展示元数据，避免把整张图写进会话 JSON 与每轮请求体。
 */
export interface ChatImageAttachment {
  /** 服务端内容寻址 id：`<sha256>.<ext>`。 */
  readonly id: string
  /** 展示用 mime；服务端解析时会以文件实际类型为准。 */
  readonly mime?: string
  /** 展示用原始文件名（不参与磁盘路径）。 */
  readonly name?: string
  readonly size?: number
  readonly width?: number
  readonly height?: number
}

/** 一条逻辑对话消息（客户端、历史、会话快照用这一层）。 */
export interface ChatMessage {
  readonly role: ChatRole
  readonly content: string | null
  /** 只有 user 消息允许带图片引用。 */
  readonly attachments?: readonly ChatImageAttachment[]
  readonly tool_calls?: readonly ToolCall[]
  readonly tool_call_id?: string
}

/** OpenAI 兼容的多模态 content part（只在发给供应商的请求里出现）。 */
export type ChatContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image_url'; readonly image_url: { readonly url: string } }

/**
 * 供应商请求里的一条消息：content 可能是字符串，也可能是 content parts。
 *
 * 会话/历史层不使用这个类型——图片由服务端在调用 AI 插件前从附件引用解析成
 * `image_url` part，避免 OpenAI 的数组形状渗进裁剪、摘要与持久化代码。
 */
export interface ProviderChatMessage {
  readonly role: ChatRole
  readonly content: string | null | readonly ChatContentPart[]
  readonly tool_calls?: readonly ToolCall[]
  readonly tool_call_id?: string
}

/** 交给模型的工具声明（OpenAI 形状）。 */
export interface ToolSchema {
  readonly type: 'function'
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: unknown
  }
}

/** 一轮请求（供应商边界；messages 是已解析好的 ProviderChatMessage）。 */
export interface ChatRequest {
  readonly messages: readonly ProviderChatMessage[]
  /** 模型可调用的工具；省略表示纯对话。 */
  readonly tools?: readonly ToolSchema[]
}

/** 供应商返回的一次调用 token 用量（含 DeepSeek KV-Cache 命中统计）。 */
export interface ProviderUsage {
  readonly promptTokens: number
  readonly completionTokens: number
  readonly cacheHitTokens?: number
  readonly cacheMissTokens?: number
}

interface RawProviderUsage {
  readonly prompt_tokens?: number
  readonly completion_tokens?: number
  readonly prompt_cache_hit_tokens?: number
  readonly prompt_cache_miss_tokens?: number
  readonly prompt_tokens_details?: { readonly cached_tokens?: number }
}

/** 归一化 OpenAI / DeepSeek 兼容接口的 usage 统计，保留缓存命中字段。 */
export function normalizeProviderUsage(raw: RawProviderUsage | undefined): ProviderUsage | undefined {
  if (raw === undefined || raw === null || typeof raw !== 'object') return undefined
  const hit =
    typeof raw.prompt_cache_hit_tokens === 'number' && raw.prompt_cache_hit_tokens >= 0
      ? raw.prompt_cache_hit_tokens
      : typeof raw.prompt_tokens_details?.cached_tokens === 'number' &&
          raw.prompt_tokens_details.cached_tokens >= 0
        ? raw.prompt_tokens_details.cached_tokens
        : undefined
  const miss =
    typeof raw.prompt_cache_miss_tokens === 'number' && raw.prompt_cache_miss_tokens >= 0
      ? raw.prompt_cache_miss_tokens
      : undefined
  return {
    promptTokens: typeof raw.prompt_tokens === 'number' && raw.prompt_tokens >= 0 ? raw.prompt_tokens : 0,
    completionTokens:
      typeof raw.completion_tokens === 'number' && raw.completion_tokens >= 0 ? raw.completion_tokens : 0,
    ...(hit === undefined ? {} : { cacheHitTokens: hit }),
    ...(miss === undefined ? {} : { cacheMissTokens: miss }),
  }
}

/** 一轮回复。 */
export interface ChatReply {
  readonly message: ChatMessage
  /** 供应商的结束原因，原样带回（`stop` / `tool_calls` / `length`…）。 */
  readonly finishReason: string
  readonly usage?: ProviderUsage
}

/** `GET /models` 的一条模型元数据。 */
export interface AiModelOption {
  readonly id: string
  readonly name?: string
  /** 模型最大上下文（tokens）。DeepSeek 用 context_window，Kimi 用 context_length。 */
  readonly contextWindow?: number
  readonly maxOutputTokens?: number
  /** 开启思考模式时可用的推理强度档位（`reasoning_effort` 可接受的值）。 */
  readonly reasoningEfforts?: readonly string[]
  readonly defaultReasoningEffort?: string
  readonly supportsReasoning?: boolean
}

/** 一次「测试连接」的结果（HTTP 层统一 200，成功与否看 `ok`）。 */
export interface AiVerifyResult {
  readonly ok: boolean
  /** 从发请求到拿到响应/失败的耗时。 */
  readonly latencyMs: number
  /** 服务商返回的模型 id 列表（`GET /models`，OpenAI 兼容形状）。 */
  readonly models?: readonly string[]
  /** 模型列表的完整元数据（模型名 / 上下文档位 / 思考强度）。 */
  readonly modelOptions?: readonly AiModelOption[]
  /** 当前配置的模型是否在列表里；服务商没给列表时为 `undefined`。 */
  readonly modelFound?: boolean
  /** 失败原因（可操作：说清是 key、网络还是端点问题）。 */
  readonly error?: string
}

/** 三个协作角色；普通对话（队长）不带角色。 */
export type AiRole = 'planner' | 'modeler' | 'reviewer'

/**
 * 这个角色是否应该要求供应商返回 JSON（`response_format: json_object`）。
 *
 * 只有 planner / reviewer 的整段输出是协议（计划 / verdict）：它们的结构
 * 正确性是硬要求，用 JSON 模式把"提示词约束"升级成"协议约束"。modeler 与
 * 队长要跟用户说话，强行 JSON 会把自然语言回复变成不可读的 JSON。
 */
export function jsonModeForRole(role?: AiRole): boolean {
  return role === 'planner' || role === 'reviewer'
}

/**
 * 一次调用显式选中的模型与思考强度（已解析掉 provider）。
 *
 * `reasoningEffort: ''` 是明确语义：跟随该模型的默认档位，**不是**回退到
 * 设置里的全局 `reasoningEffort`。会话级选择会以这个类型传给服务。
 */
export interface AiChatSelection {
  readonly model: string
  readonly reasoningEffort: string
}

/** 解析一次调用最终使用的模型与强度；没有选择时使用设置里的全局值。 */
export function resolveChatSelection(
  fallback: { readonly model: string; readonly reasoningEffort: string },
  selection: AiChatSelection | undefined,
): { readonly model: string; readonly reasoningEffort: string } {
  if (selection === undefined) return fallback
  const model = selection.model.trim()
  return {
    model: model === '' ? fallback.model : model,
    // 选择里的空串表示“模型默认”，不能回落到全局设置里的强度。
    reasoningEffort: selection.reasoningEffort,
  }
}

/**
 * 一次模型调用的附加选项。
 *
 * `role` 只用于**假 provider** 的脚本匹配与日志，真实供应商的请求体里不会带；
 * `onDelta` 只在流式调用里回调正文增量；`selection` 是会话级选择，覆盖设置页
 * 的全局默认模型 / 思考强度。
 */
export interface ChatOptions {
  readonly role?: AiRole
  readonly signal?: AbortSignal
  readonly onDelta?: (text: string) => void
  readonly selection?: AiChatSelection
}

/** `ctx.ai` 的服务面。 */
export interface AiService {
  /** 解析后的服务商。 */
  readonly provider: AiProvider
  /** 服务商显示名（`DeepSeek` / `Kimi`），供状态接口与面板直接展示。 */
  readonly providerLabel: string
  /** 实际使用的模型名。 */
  readonly model: string
  /** 当前配置的思考强度；空串 = 服务商默认。 */
  readonly reasoningEffort?: string
  /** 当前模型的最大上下文（tokens）；0 = 未指定。 */
  readonly contextWindow?: number
  /** 是否允许上传图片输入（设置里的「图片输入」开关）。 */
  readonly imageInput: boolean
  /** 是否配了可用的密钥。 */
  readonly configured: boolean
  /**
   * `baseUrl` 未通过安全校验时的可操作原因；正常为 `undefined`。
   *
   * 面板 / 设置页据此直接显示“地址不安全”，而不是等到测试连接才失败。
   */
  readonly baseUrlError: string | undefined
  /** 转发一轮对话（非流式）。 */
  chat(request: ChatRequest, options?: ChatOptions): Promise<ChatReply>
  /**
   * 转发一轮对话并**流式**回调正文增量。
   *
   * 返回值与 `chat` 同形（含完整 tool_calls）：调用方只需要在 `onDelta` 里
   * 转发，结束时拿同一条 assistant 消息继续工具循环。
   */
  chatStream(request: ChatRequest, options?: ChatOptions): Promise<ChatReply>
  /**
   * 校验连接与密钥：`GET {baseUrl}/models`，**不调用 `/chat`**（避免扣费）。
   *
   * 永不抛异常：失败也返回 `{ ok:false, error }`，让设置页能显示真实原因。
   */
  verify(): Promise<AiVerifyResult>
}

declare module 'cordis' {
  interface Context {
    ai: AiService
  }
}

interface AiPluginConfig extends AiConnectionConfig {
  readonly imageInput?: boolean
}

/** 供应商返回体的最小形状（只取用到的字段）。 */
interface ProviderResponse {
  readonly choices?: readonly {
    readonly message?: {
      readonly role?: string
      readonly content?: string | null
      readonly tool_calls?: readonly ToolCall[]
    }
    readonly finish_reason?: string
  }[]
  readonly usage?: RawProviderUsage
}

/** 请求超时：模型偶尔会卡住，卡住时必须能报错而不是永远转圈。 */
const TIMEOUT_MS = 120_000

/**
 * 「测试连接」的超时。
 *
 * 比对话短得多：等待验证的用户就在屏幕前，8 秒没有结论就应当告诉他
 * "网络/地址有问题"，而不是让他盯着「测试中…」转两分钟。
 */
const VERIFY_TIMEOUT_MS = 8_000

/**
 * `fetch` 的最小表面。
 *
 * 收窄成这个形状是为了能用假实现单测归一化逻辑——
 * 真正的 `fetch` 结构上满足它。
 *
 * `body` 可选：`GET /models`（测试连接）没有请求体。
 */
export type FetchLike = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
    signal?: AbortSignal
    /**
     * 安全边界：真实 `fetch` 必须用 `'manual'`，3xx 一律拒绝而不是跟随。
     * 假实现可以忽略；类型上收窄成这三个值，避免调用方写成 `'follow'`。
     */
    redirect?: 'manual' | 'follow' | 'error'
  },
) => Promise<{
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json(): Promise<unknown>
}>

/** 发一轮请求所需的全部输入。 */
export interface CompletionOptions {
  readonly baseUrl: string
  /** 未配置时为 `undefined`，函数会给出可操作的错误。 */
  readonly apiKey: string | undefined
  readonly model: string
  /** 可选：顶层 `reasoning_effort`（思考强度）；缺省 = 不发送，由服务商默认。 */
  readonly reasoningEffort?: string
  /** 缺 key 时用来给出对应服务商的环境变量名。缺省按 DeepSeek。 */
  readonly provider?: AiProvider
  readonly request: ChatRequest
  /** 测试注入用；缺省用全局 `fetch`。 */
  readonly fetchImpl?: FetchLike
  /** 本地开发显式放行回环 http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /** 允许私网 / 回环地址（设置页确认后）。 */
  readonly allowPrivateNetwork?: boolean
  /** 发请求前的 DNS 解析；注入式 transport（单测）可省略。 */
  readonly lookup?: LookupLike
}

/** 3xx 重定向的拒绝原因（不跟随 Location，避免绕过 SSRF 校验）。 */
function redirectRejected(status: number): Error {
  return new Error(
    `模型接口返回重定向（HTTP ${status}）；为避免绕过接口地址安全校验，不会跟随重定向。` +
      '请把「接口地址」填成最终可访问的地址。',
  )
}

/** 发请求前校验 baseUrl 并返回已锁定的 DNS 解析结果；注入式 transport 跳过真实 DNS（仍校验协议与字面量）。 */
async function guardBaseUrl(options: {
  baseUrl: string
  resolveDns: boolean
  allowLocalInsecure?: boolean
  allowPrivateNetwork?: boolean
  lookup?: LookupLike
}) {
  return resolveAiRequestBaseUrl(options.baseUrl, {
    resolveDns: options.resolveDns,
    ...(options.allowLocalInsecure === undefined
      ? {}
      : { allowLocalInsecure: options.allowLocalInsecure }),
    ...(options.allowPrivateNetwork === undefined
      ? {}
      : { allowPrivateNetwork: options.allowPrivateNetwork }),
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
  })
}

/**
 * 发一轮对话并归一化供应商的返回。
 *
 * 单独抽出来（而不是写在 Service 里）是为了能测：这一层最容易出错的
 * 不是网络，而是"content 为 null 但有 tool_calls"这类形状问题。
 */
export async function requestChatCompletion(options: CompletionOptions): Promise<ChatReply> {
  const { apiKey, model, request } = options
  if (apiKey === undefined) {
    throw new Error(
      '缺少模型 API Key：请在 设置 → AI 助手 中填写「API Key」。',
    )
  }
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const validated = await guardBaseUrl({
    baseUrl,
    resolveDns: options.fetchImpl === undefined,
    ...(options.allowLocalInsecure === undefined
      ? {}
      : { allowLocalInsecure: options.allowLocalInsecure }),
    ...(options.allowPrivateNetwork === undefined
      ? {}
      : { allowPrivateNetwork: options.allowPrivateNetwork }),
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
  })

  const body: Record<string, unknown> = { model, messages: request.messages }
  if (options.reasoningEffort !== undefined && options.reasoningEffort !== '') {
    body['reasoning_effort'] = options.reasoningEffort
  }
  if (request.tools !== undefined && request.tools.length > 0) {
    body['tools'] = request.tools
    body['tool_choice'] = 'auto'
  }

  let pinned: PinnedFetchHandle | undefined
  if (options.fetchImpl === undefined && validated.resolvedAddresses !== undefined) {
    pinned = createPinnedFetch(hostnameOf(validated.url), validated.resolvedAddresses)
  }
  const fetchImpl: FetchLike =
    options.fetchImpl ?? pinned?.fetch ?? (fetch as unknown as FetchLike)

  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // 不跟随 3xx：否则可能先通过校验、再被重定向到内网。
      redirect: 'manual',
    })

    if (response.status >= 300 && response.status < 400) {
      throw redirectRejected(response.status)
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 400)
      const imageHint = messagesHaveImageParts(request.messages)
        ? describeImageProviderError(response.status, detail)
        : undefined
      if (imageHint !== undefined) {
        const error = new Error(imageHint) as Error & {
          status?: number
          code?: string
          retryable?: boolean
        }
        error.status = response.status
        error.code = 'image-input-unsupported'
        error.retryable = false
        throw error
      }
      throw new Error(`模型接口返回 ${response.status}：${detail}`)
    }

    const payload = (await response.json()) as ProviderResponse
    const choice = payload.choices?.[0]
    if (choice === undefined) {
      throw new Error('模型接口没有返回任何候选（choices 为空）')
    }

    const normalizedUsage = normalizeProviderUsage(payload.usage)
    return {
      message: {
        role: 'assistant',
        content: choice.message?.content ?? null,
        ...(choice.message?.tool_calls === undefined
          ? {}
          : { tool_calls: choice.message.tool_calls }),
      },
      finishReason: choice.finish_reason ?? 'stop',
      ...(normalizedUsage === undefined ? {} : { usage: normalizedUsage }),
    }
  } finally {
    pinned?.close()
  }
}

/** 发一次「测试连接」所需的输入。 */
export interface VerifyOptions {
  readonly baseUrl: string
  readonly apiKey: string | undefined
  /** 配置里实际会用的模型（用于判断它是否在服务商返回的列表里）。 */
  readonly model: string
  readonly provider?: AiProvider
  /** 测试注入用；缺省用全局 `fetch`。 */
  readonly fetchImpl?: FetchLike
  /** 本地开发显式放行回环 http；默认 `false`。 */
  readonly allowLocalInsecure?: boolean
  /** 允许私网 / 回环地址（设置页确认后）。 */
  readonly allowPrivateNetwork?: boolean
  /** 发请求前的 DNS 解析；注入式 transport（单测）可省略。 */
  readonly lookup?: LookupLike
}

/** 正整数；缺失 / 非数 / 非正数都返回 undefined（不猜）。 */
function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** Kimi 的 /models 只给 supports_reasoning；这些 K3 系列模型按官方文档支持 low/high/max。 */
const KIMI_REASONING_MODELS = new Set([
  'kimi-k3.1-pro',
  'kimi-k3.1-pro-highspeed',
  'kimi-k3',
])

/** 从 `GET /models` 的返回体里取模型元数据；形状不认识时返回 `undefined`（不猜）。 */
function extractModelOptions(payload: unknown, provider?: AiProvider): AiModelOption[] | undefined {
  if (payload === null || typeof payload !== 'object') return undefined
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return undefined
  const options: AiModelOption[] = []
  for (const item of data) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = record['id']
    if (typeof id !== 'string' || id === '') continue
    const name =
      typeof record['name'] === 'string' && record['name'] !== ''
        ? record['name']
        : typeof record['display_name'] === 'string' && record['display_name'] !== ''
          ? record['display_name']
          : undefined
    const contextWindow = positiveInteger(record['context_window'] ?? record['context_length'])
    const maxOutputTokens = positiveInteger(record['max_output_tokens'])
    const effort = record['effort']
    const effortRecord = effort !== null && typeof effort === 'object' ? (effort as Record<string, unknown>) : null
    const rawLevels = effortRecord?.['supported_levels']
    const levels = Array.isArray(rawLevels)
      ? rawLevels.filter((level): level is string => typeof level === 'string' && level !== '')
      : undefined
    const supportFlag = typeof record['supports_reasoning'] === 'boolean' ? record['supports_reasoning'] : undefined
    // Kimi /models 没有 effort 档位字段，但 K3 系列的 supports_reasoning 足以确认
    // 顶层 reasoning_effort 可用；具体档位按官方文档（low/high/max，默认 max）补齐。
    const fallbackLevels =
      provider === 'kimi' && KIMI_REASONING_MODELS.has(id) && supportFlag !== false
        ? ['low', 'high', 'max']
        : undefined
    const reasoningEfforts =
      levels !== undefined && levels.length > 0 ? levels : fallbackLevels
    const defaultEffort =
      typeof effortRecord?.['default_level'] === 'string'
        ? effortRecord['default_level']
        : fallbackLevels === undefined
          ? undefined
          : 'max'
    const supportsReasoning =
      supportFlag ?? (reasoningEfforts !== undefined && reasoningEfforts.length > 0)
    options.push({
      id,
      ...(name === undefined ? {} : { name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      ...(defaultEffort === undefined ? {} : { defaultReasoningEffort: defaultEffort }),
      ...(supportsReasoning === undefined ? {} : { supportsReasoning }),
    })
  }
  return options
}

/** 超时与网络错误都要说清"下一步能改什么"。 */
function isTimeoutError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  return name === 'TimeoutError' || name === 'AbortError'
}

/**
 * 校验连接与密钥：`GET {baseUrl}/models`，带 Bearer，8 秒超时。
 *
 * 为什么是 `/models` 而不是发一条对话：
 * - **不扣费**：列表接口不消耗 tokens，用户点「测试连接」不该产生费用；
 * - **能定位问题**：401/403 = key 无效，404/405 = 端点不对，超时 = 网络/代理，
 *   而且成功时还能确认配置的模型是否真的存在。
 *
 * 永不抛异常：所有失败都折成 `{ ok:false, error }`——设置页要显示真实原因，
 * 而不是一个 500。
 */
export async function verifyAiConnection(options: VerifyOptions): Promise<AiVerifyResult> {
  const { apiKey, model } = options
  const baseUrl = trimTrailingSlashes(options.baseUrl)
  const url = `${baseUrl}/models`
  const started = Date.now()

  // 安全校验先于缺 key 判定：坏地址的原因比"缺 key"更接近用户实际要改的东西。
  let validated: Awaited<ReturnType<typeof guardBaseUrl>>
  try {
    validated = await guardBaseUrl({
      baseUrl,
      resolveDns: options.fetchImpl === undefined,
      ...(options.allowLocalInsecure === undefined
        ? {}
        : { allowLocalInsecure: options.allowLocalInsecure }),
      ...(options.allowPrivateNetwork === undefined
        ? {}
        : { allowPrivateNetwork: options.allowPrivateNetwork }),
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    })
  } catch (error) {
    return {
      ok: false,
      latencyMs: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  if (apiKey === undefined) {
    return {
      ok: false,
      latencyMs: 0,
      error: '缺少模型 API Key：请在 设置 → AI 助手 中填写「API Key」。',
    }
  }

  let pinned: PinnedFetchHandle | undefined
  if (options.fetchImpl === undefined && validated.resolvedAddresses !== undefined) {
    pinned = createPinnedFetch(hostnameOf(validated.url), validated.resolvedAddresses)
  }
  const fetchImpl: FetchLike =
    options.fetchImpl ?? pinned?.fetch ?? (fetch as unknown as FetchLike)
  const isAnthropic =
    options.provider === 'anthropic' || hostnameOf(validated.url) === 'api.anthropic.com'
  const headers: Record<string, string> = isAnthropic
    ? {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        accept: 'application/json',
      }
    : {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      }
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      // 不跟随 3xx：重定向目标不经过下一跳校验，必须直接拒绝。
      redirect: 'manual',
    })
    const latencyMs = Date.now() - started

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        latencyMs,
        error: `模型列表接口返回重定向（HTTP ${response.status}，GET ${url}）；为避免绕过接口地址安全校验，不会跟随重定向。请把「接口地址」填成最终地址。`,
      }
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      const suffix = detail === '' ? '' : ` 服务端说明：${detail}`
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          latencyMs,
          error: `API Key 无效或没有权限（HTTP ${response.status}）：检查「API Key」是否填错、过期或被吊销。${suffix}`,
        }
      }
      if (response.status === 404 || response.status === 405) {
        return {
          ok: false,
          latencyMs,
          error: `接口不支持模型列表（HTTP ${response.status}：GET ${url}）：该服务商可能没有 OpenAI 兼容的 /models；请检查「接口地址」，或保存后直接发一条对话验证。${suffix}`,
        }
      }
      return {
        ok: false,
        latencyMs,
        error: `模型列表接口返回 HTTP ${response.status}（GET ${url}）：请检查接口地址与网络。${suffix}`,
      }
    }

    const payload = await response.json().catch(() => undefined)
    const modelOptions = extractModelOptions(payload, options.provider)
    const models = modelOptions === undefined ? undefined : modelOptions.map((entry) => entry.id)
    return {
      ok: true,
      latencyMs,
      ...(models === undefined ? {} : { models, modelFound: models.includes(model) }),
      ...(modelOptions === undefined ? {} : { modelOptions }),
    }
  } catch (error) {
    const latencyMs = Date.now() - started
    if (isTimeoutError(error)) {
      return {
        ok: false,
        latencyMs,
        error: `连接超时（8 秒）：无法访问 ${url}；检查网络、代理或「接口地址」是否正确。`,
      }
    }
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      latencyMs,
      error: `无法连接 ${url}：${message}。检查网络、代理或「接口地址」是否正确。`,
    }
  } finally {
    pinned?.close()
  }
}

export default class AiPlugin extends Service implements AiService {
  static inject = ['bio']
  static Config = AI_CONFIG

  readonly provider: AiProvider
  readonly providerLabel: string
  readonly model: string
  readonly reasoningEffort: string
  readonly contextWindow: number
  readonly imageInput: boolean
  private readonly baseUrl: string
  private readonly apiKey: string | undefined
  /** baseUrl 安全校验失败的原因；非空时一律拒绝发请求（也下发到状态接口）。 */
  readonly baseUrlError: string | undefined
  /** 本地开发是否显式允许回环 http。 */
  private readonly allowLocalInsecure: boolean
  /** 当前配置是否已显式批准私网 / 回环访问（与来源绑定）。 */
  private readonly allowPrivateNetwork: boolean
  /** 假 provider 的脚本路径；`undefined` = 不是 fake 模式。 */
  private readonly fakeScriptPath: string | undefined
  /** 懒加载的假 provider（读脚本是异步的，构造器不能 await）。 */
  private fakeProvider: Promise<FakeProvider> | null = null

  constructor(ctx: Context, config: AiPluginConfig = {}) {
    super(ctx, 'ai')
    // 配置里的值优先；空串视为"未设置"，再按服务商回退到环境变量
    // （与 cad 的 wasm 路径同一套规则）。
    const connection = resolveAiConnection(config, process.env)
    this.provider = connection.provider
    this.providerLabel = connection.providerLabel
    this.baseUrl = connection.baseUrl
    this.model = connection.model
    this.reasoningEffort = connection.reasoningEffort
    this.contextWindow = connection.contextWindow
    // 未配置时默认开启；设置里显式关闭才关。
    this.imageInput = config.imageInput !== false
    this.apiKey = connection.apiKey
    this.baseUrlError = connection.baseUrlError
    this.allowLocalInsecure =
      !forbidsPrivateNetworkBaseUrl(process.env) && allowsInsecureBaseUrl(process.env)
    this.allowPrivateNetwork = connection.allowPrivateNetwork
    this.fakeScriptPath =
      connection.provider === 'fake' ? process.env['AI_FAKE_SCRIPT'] : undefined
  }

  get configured(): boolean {
    // fake 不需要密钥：状态接口必须说"可用"，否则面板会在发送前拦下测试。
    // 坏 baseUrl 不算"可用"：否则面板会放行发送，直到请求时才报错。
    return this.provider === 'fake' || (this.apiKey !== undefined && this.baseUrlError === undefined)
  }

  /** 懒加载假 provider；脚本读失败会在第一次调用时报出可操作错误。 */
  private fake(): Promise<FakeProvider> {
    if (this.fakeProvider === null) {
      this.fakeProvider = loadFakeScriptFromFile(this.fakeScriptPath).then((script) =>
        createFakeProvider(script),
      )
    }
    return this.fakeProvider
  }

  /** 坏 baseUrl 在发请求前就拒绝（不把密钥带到不可信地址）。 */
  private assertUsableBaseUrl(): void {
    if (this.baseUrlError !== undefined) {
      throw new AiBaseUrlError(this.baseUrlError)
    }
  }

  /** 自定义服务商没有默认模型：空模型要给出可操作原因，而不是发一个空 id。 */
  private assertUsableModel(model: string = this.model): void {
    if (model.trim() === '') {
      throw new Error(
        '未配置模型：当前服务商没有默认模型，请在 设置 → AI 助手 的「模型」中填写模型 id' +
          '（可从模型的 /models 列表选择，或手动填写）。',
      )
    }
  }

  async chat(request: ChatRequest, options: ChatOptions = {}): Promise<ChatReply> {
    if (this.provider === 'fake') {
      const provider = await this.fake()
      return provider.chat(request, {
        ...(options.role === undefined ? {} : { role: options.role }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    }
    this.assertUsableBaseUrl()
    const selection = resolveChatSelection(
      { model: this.model, reasoningEffort: this.reasoningEffort },
      options.selection,
    )
    this.assertUsableModel(selection.model)
    return requestChatCompletion({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: selection.model,
      ...(selection.reasoningEffort === '' ? {} : { reasoningEffort: selection.reasoningEffort }),
      provider: this.provider,
      request,
      allowLocalInsecure: this.allowLocalInsecure,
      allowPrivateNetwork: this.allowPrivateNetwork,
    })
  }

  async chatStream(request: ChatRequest, options: ChatOptions = {}): Promise<ChatReply> {
    if (this.provider === 'fake') {
      const provider = await this.fake()
      return provider.chatStream(request, {
        ...(options.role === undefined ? {} : { role: options.role }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onDelta === undefined ? {} : { onDelta: options.onDelta }),
      })
    }
    this.assertUsableBaseUrl()
    const selection = resolveChatSelection(
      { model: this.model, reasoningEffort: this.reasoningEffort },
      options.selection,
    )
    this.assertUsableModel(selection.model)
    return requestChatCompletionStream({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: selection.model,
      ...(selection.reasoningEffort === '' ? {} : { reasoningEffort: selection.reasoningEffort }),
      provider: this.provider,
      request,
      // planner / reviewer 的整段输出就是 JSON（计划 / verdict）：要求供应商
      // 开 JSON 模式。真实 DeepSeek 实测可与 tools 同时使用；fake 走上面的分支。
      ...(jsonModeForRole(options.role) ? { jsonMode: true } : {}),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.onDelta === undefined ? {} : { onDelta: options.onDelta }),
      allowLocalInsecure: this.allowLocalInsecure,
      allowPrivateNetwork: this.allowPrivateNetwork,
    })
  }

  async verify(): Promise<AiVerifyResult> {
    if (this.provider === 'fake') {
      return { ok: true, latencyMs: 0, models: [this.model], modelFound: true }
    }
    if (this.baseUrlError !== undefined) {
      return { ok: false, latencyMs: 0, error: new AiBaseUrlError(this.baseUrlError).message }
    }
    return verifyAiConnection({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: this.model,
      provider: this.provider,
      allowLocalInsecure: this.allowLocalInsecure,
      allowPrivateNetwork: this.allowPrivateNetwork,
    })
  }
}
