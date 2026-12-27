/**
 * 供应商「不支持图片 / 多模态」错误的可操作映射（ADR-0081；ADR-0083 P2-8 加固）。
 *
 * 只在**请求确实带了图片**时识别图片拒绝或 413 载荷过大错误：
 *  - 英文关键词带 `\b` 词边界，避免误匹配 `revision`/`division`/`provision`；
 *  - 显式排除上下文长度溢出错误（如 `maximum context length` / `image tokens`），
 *    避免截断原文掩盖上下文超限提示；
 *  - 覆盖 DeepSeek 非视觉报错（`ChatCompletionRequestContent`）、FastAPI/Pydantic
 *    （`should be a valid string`）与中文服务商多模态拒收提示；
 *  - HTTP 413 单独给出减少图片数量/体积的可操作指引。
 */

/** 请求消息里是否包含 `image_url` content part。 */
export function messagesHaveImageParts(
  messages: readonly { readonly content?: unknown }[],
): boolean {
  if (!Array.isArray(messages)) return false
  for (const message of messages) {
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (
        part !== null &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'image_url'
      ) {
        return true
      }
    }
  }
  return false
}

/** 上下文长度溢出关键词：命中时不按“不支持视觉”改写，保留给上下文压缩链路处理。 */
const CONTEXT_OVERFLOW_PATTERN =
  /(context_length_exceeded|maximum context length|context window|too many tokens|token limit|prompt is too long|上下文超限|超出最大上下文)/iu

/** 供应商拒绝图片输入的常见措辞（带词边界，兼容中英文与 DeepSeek/Pydantic 报错）。 */
const IMAGE_REJECTION_PATTERN =
  /(\bimages?\b|\bvision\b|\bmultimodal\b|\bmulti-modal\b|\bimage_url\b|ChatCompletionRequestContent|should be a valid string|unsupported[^.]{0,40}(?:content|modality)|content[^.]{0,40}(?:must be (?:a )?string|unsupported)|不支持.{0,8}(?:图片|图像|视觉|多模态)|(?:图片|图像|视觉|多模态).{0,8}不支持)/iu

/**
 * 带图片的请求收到 400/413/415/422 且供应商文案指向图片/多模态或载荷过大时，
 * 返回可操作提示；否则返回 `undefined`（保持原有错误原文与状态分类）。
 */
export function describeImageProviderError(status: number, detail: string): string | undefined {
  const text = typeof detail === 'string' ? detail : ''
  const raw = text.replace(/\s+/gu, ' ').trim().slice(0, 240)
  const suffix = raw === '' ? '' : `供应商说明：${raw}`
  if (status === 413) {
    return (
      `发送的图片总载荷超过了模型接口限制（HTTP 413）：请减少图片数量、缩小图片尺寸，或先执行 /compact 压缩历史后重试。` +
      suffix
    )
  }
  if (status !== 400 && status !== 415 && status !== 422) return undefined
  if (CONTEXT_OVERFLOW_PATTERN.test(text)) return undefined
  if (!IMAGE_REJECTION_PATTERN.test(text)) return undefined
  return (
    `当前模型/接口拒绝了图片输入（HTTP ${status}）：请改用支持视觉的模型，` +
    `或在 设置 → AI 助手 关闭「图片输入」并移除图片后重试。` +
    `请检查接口地址与请求参数。${suffix}`
  )
}
