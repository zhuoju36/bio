/**
 * `POST /api/ai/verify` 的响应构造：**测试连接**（`GET {baseUrl}/models`）。
 *
 * ## 为什么不发一条对话
 *
 * 对话会消耗 tokens——用户点「测试连接」只是想确认"key 能不能用"，
 * 不该因此产生费用。OpenAI 兼容的 `/models` 带同一个 Bearer 鉴权，
 * 401/403 就能回答"key 有效吗"，成功时还顺带确认模型是否存在。
 *
 * ## 与 HTTP 的分工
 *
 * 本文件不碰 `IncomingMessage`：只决定**状态码 + 响应体**。
 * - 没配置 key → 400（配置问题，客户端据此把按钮禁用/给指引）；
 * - 已配置 → 一律 200，成功与否看 `body.ok`（网络/密钥失败是"测试结论"，
 *   不是服务端错误，否则浏览器只能看到笼统的 5xx）；
 * - verify 自身抛异常（真正的实现缺陷）→ 502，并原样带回原因。
 */

import type { AiVerifyResult } from '@building-in-one/bio-plugin-ai'

/** 端点需要的服务面。 */
export interface AiVerifyService {
  readonly configured: boolean
  /** baseUrl 安全校验失败原因（可选；缺省视为通过）。 */
  readonly baseUrlError?: string | undefined
  verify(): Promise<AiVerifyResult>
}

/** 端点响应：HTTP 状态码 + JSON 体。 */
export interface AiVerifyResponse {
  readonly status: number
  readonly body: AiVerifyResult
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把"测试连接"折成端点响应。
 *
 * 注意 400 的错误文案必须**可操作**：用户不知道环境变量名时，
 * 「未配置」这种话帮不上忙。
 */
export async function aiVerifyResponse(ai: AiVerifyService): Promise<AiVerifyResponse> {
  // 坏 baseUrl 的原因比“未配置 key”更接近用户要改的东西，优先报。
  if (ai.baseUrlError !== undefined && ai.baseUrlError !== '') {
    return {
      status: 400,
      body: {
        ok: false,
        latencyMs: 0,
        error: `接口地址不可用：${ai.baseUrlError}`,
      },
    }
  }
  if (!ai.configured) {
    return {
      status: 400,
      body: {
        ok: false,
        latencyMs: 0,
        error:
          '未配置 API Key：请在本页「API Key」里填写，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量（Kimi 也接受 KIMI_API_KEY），最后回退 BIO_AI_API_KEY。',
      },
    }
  }

  try {
    return { status: 200, body: await ai.verify() }
  } catch (error) {
    // 到这里说明 verify 自身崩了（而不是网络/密钥问题）：如实报 502。
    return {
      status: 502,
      body: {
        ok: false,
        latencyMs: 0,
        error: `测试连接时服务端异常：${messageOf(error)}`,
      },
    }
  }
}
