/**
 * 供应商「不支持图片 / 多模态」错误的可操作映射。
 *
 * 当前 DeepSeek Flash 已实测接受 `image_url` content parts；但用户可能切换到
 * 其它模型或自定义接口，供应商会用 400/422/415 拒绝请求。原文往往只有一句
 * "invalid content type" / "vision not supported"——对用户不可操作。这里只在
 * **请求确实带了图片**时识别这类错误，折成“换模型 / 关闭图片输入 / 移除图片”
 * 的提示，并保留供应商原文片段方便排障。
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

/** 供应商拒绝图片输入的常见措辞（英文为主，兼容 OpenAI 兼容接口）。 */
const IMAGE_REJECTION_PATTERN =
  /(image|vision|multimodal|multi-modal|image_url|unsupported[^.]{0,40}(?:content|modality)|content[^.]{0,40}(?:must be (?:a )?string|unsupported))/iu

/**
 * 带图片的请求收到 400/422/415 且供应商文案指向图片 / 多模态时，返回可操作
 * 提示；否则返回 `undefined`（保持原有错误原文与状态分类）。
 */
export function describeImageProviderError(status: number, detail: string): string | undefined {
  if (status !== 400 && status !== 415 && status !== 422) return undefined
  const text = typeof detail === 'string' ? detail : ''
  if (!IMAGE_REJECTION_PATTERN.test(text)) return undefined
  const raw = text.replace(/\s+/gu, ' ').trim().slice(0, 240)
  const suffix = raw === '' ? '' : `供应商说明：${raw}`
  return (
    `当前模型/接口拒绝了图片输入（HTTP ${status}）：请改用支持视觉的模型，` +
    `或在 设置 → AI 助手 关闭「图片输入」并移除图片后重试。` +
    `请检查接口地址与请求参数。${suffix}`
  )
}
