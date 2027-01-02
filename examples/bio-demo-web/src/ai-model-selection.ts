/**
 * 会话级模型选择的纯逻辑：解析、校验、转成一次请求的选择。
 *
 * 浏览器传来的只是 provider / model / effort 标识，**不碰接口地址与密钥**。
 * 写入时按当前服务商目录校验；读取时只要 provider 还匹配就沿用，避免
 * `/models` 临时不可用让旧会话无法继续对话。
 */
import type { AiChatSelection, AiModelOption } from '@building-in-one/bio-plugin-ai'

import type { AiSessionModelSelection } from './ai-sessions.ts'

/** 写入校验结果；失败文案直接给用户看（模型/档位不可用是配置问题）。 */
export type ModelSelectionValidation =
  | { readonly ok: true; readonly selection: AiSessionModelSelection }
  | { readonly ok: false; readonly error: string }

/**
 * 校验一次“设置会话模型”的请求体。
 *
 * @param provider 服务端当前配置的服务商；请求不能借模型选择换成别的服务商
 * @param models 当前服务商 `/models` 目录
 * @param raw 客户端传来的 `{provider, model, reasoningEffort?}`
 */
export function validateModelSelection(
  provider: string,
  models: readonly AiModelOption[],
  raw: unknown,
): ModelSelectionValidation {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '模型选择必须是包含 provider、model 的对象。' }
  }
  const record = raw as Record<string, unknown>
  const requestedProvider = typeof record['provider'] === 'string' ? record['provider'].trim() : ''
  const model = typeof record['model'] === 'string' ? record['model'].trim() : ''
  if (requestedProvider === '' || model === '') {
    return { ok: false, error: '模型选择必须包含非空的 provider 与 model。' }
  }
  if (requestedProvider !== provider) {
    return {
      ok: false,
      error: `当前服务商是 ${provider}，不能在对话里切换到 ${requestedProvider}；请先在设置里切换服务商和凭据。`,
    }
  }
  const option = models.find((candidate) => candidate.id === model)
  if (option === undefined) {
    return {
      ok: false,
      error: `模型 ${model} 不在当前服务商 ${provider} 的可用模型目录中。`,
    }
  }
  const rawEffort = record['reasoningEffort']
  if (rawEffort !== undefined && rawEffort !== null && typeof rawEffort !== 'string') {
    return { ok: false, error: '思考强度必须是字符串。' }
  }
  const effort = typeof rawEffort === 'string' ? rawEffort.trim() : ''
  if (effort !== '') {
    const supported = new Set<string>([
      ...(option.reasoningEfforts ?? []),
      ...(option.defaultReasoningEffort === undefined ? [] : [option.defaultReasoningEffort]),
    ])
    if (!supported.has(effort)) {
      return {
        ok: false,
        error: `模型 ${model} 不支持思考强度 ${effort}。`,
      }
    }
  }
  return {
    ok: true,
    selection: {
      provider,
      model,
      ...(effort === '' ? {} : { reasoningEffort: effort }),
    },
  }
}

/**
 * 把会话选择转成一次 chat 调用的覆盖值。
 *
 * provider 不一致（设置页换过服务商）或没有会话覆盖时返回 `undefined`，
 * 让 AI 服务使用设置页的全局值。
 */
export function chatSelectionFor(
  provider: string,
  selection: AiSessionModelSelection | null | undefined,
): AiChatSelection | undefined {
  if (selection === null || selection === undefined) return undefined
  if (selection.provider !== provider) return undefined
  return {
    model: selection.model,
    reasoningEffort: selection.reasoningEffort ?? '',
  }
}
