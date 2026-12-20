/**
 * AI 设置保存时的安全补丁：**改接口地址或切换服务商必须重新输入 API Key**。
 *
 * 背景：设置服务按字段合并，密钥字段是 secret（describe 不回传明文），
 * 用户改 `baseUrl` 时表单只提交 `{baseUrl}`，旧的显式 key 会留在覆盖层里。
 * 如果不在这里主动清空，`resolveAiConnection` 无法区分"旧 key"和"这次
 * 重新输入的 key"，就会把旧密钥带到新 host——正是 SSRF/密钥外带要防的场景。
 *
 * 规则：AI 命名空间、patch 含 `baseUrl` 或 `provider`、且同一次保存**没有**
 * 带 `apiKey` 时，追加 `apiKey: ''`。保存后 AI 重新解析：非预设 host / 新
 * 服务商 → 无可用 key，`configured=false`，面板提示重新输入。
 */
export const AI_SETTINGS_NS = 'bio-plugin-ai'

/** 返回处理后的 patch（不修改入参）。 */
export function withForcedKeyReentry(
  ns: unknown,
  patch: unknown,
): Record<string, unknown> {
  if (ns !== AI_SETTINGS_NS) {
    return patch !== null && typeof patch === 'object' && !Array.isArray(patch)
      ? (patch as Record<string, unknown>)
      : {}
  }
  const input =
    patch !== null && typeof patch === 'object' && !Array.isArray(patch)
      ? (patch as Record<string, unknown>)
      : {}
  if (!Object.hasOwn(input, 'baseUrl') && !Object.hasOwn(input, 'provider')) return input
  if (Object.hasOwn(input, 'apiKey')) return input
  return { ...input, apiKey: '' }
}
