/**
 * AI 助手插件的客户端词条（命名空间 `ai`）。
 *
 * 本轮（R4）只收**常驻输入条**上的可见文案：输入框占位、`/ 指令` 提示、
 * “没有可调用的工具”与选中数量 chip。抽屉里的对话/提案/上下文面板文案
 * 仍留在 `panel.js`，留给 AI 插件自己的 i18n 轮次——那一批与提示词、工具名
 * 强耦合，不能只靠机翻。
 *
 * 中文是源（与接线前逐字一致）；英文机翻并标 `needs-review`。
 */

import { registerCatalog } from '@zhuoju36/bio-i18n'

export const aiMessages = {
  'zh-CN': {
    'ai.input-placeholder': '用自然语言操作…',
    'ai.input-aria': '用自然语言操作模型',
    'ai.slash-hint': '/ 指令',
    'ai.no-tools': '没有可调用的工具',
    'ai.selected-members': '选中 {count} 构件',
    // 面板状态（设置保存后由 bio:settings-changed 即时重读）
    'ai.status.unconfigured': '未配置 API Key（设置 → AI 助手）',
    'ai.status.unconfigured-hint':
      '在设置 → AI 助手中填写 API Key，或设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY 环境变量',
    'ai.status.proxy-unavailable': 'AI 代理不可用',
    'ai.status.read-failed': '无法读取 AI 状态',
    'ai.model.label': '{provider} · {model}',
    'ai.model.fallback': '模型：{model}',
    'ai.model.unknown': '未知',
    // 设置页 AI 分区的「服务端真实状态」条与「测试连接」按钮
    'ai.settings.status-loading': '正在读取服务端状态…',
    'ai.settings.status-failed': '无法读取服务端状态：{error}',
    'ai.settings.saved-prefix': '已保存 · ',
    'ai.settings.configured': '服务端已读到 API Key（{providerModel}）',
    'ai.settings.unconfigured': '未检测到 API Key（设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY，或在此填写）',
    'ai.settings.test': '测试连接',
    'ai.settings.testing': '测试中…',
    'ai.settings.test-disabled': '未配置 API Key，无法测试连接：先在「API Key」里填写，或设置环境变量。',
    'ai.settings.test-ok': '连接成功 · {ms} ms · 模型 {model} 可用',
    'ai.settings.test-ok-unlisted':
      '连接成功 · {ms} ms · 但模型 {model} 不在可用列表（服务端返回 {count} 个模型）',
    'ai.settings.test-failed': '连接失败 · {error}',
  },
  'en-US': {
    'ai.input-placeholder': 'Describe it in natural language…', // needs-review
    'ai.input-aria': 'Operate the model in natural language', // needs-review
    'ai.slash-hint': '/ commands', // needs-review
    'ai.no-tools': 'No tools available', // needs-review
    'ai.selected-members': '{count} members selected', // needs-review
    'ai.status.unconfigured': 'API key not configured (Settings → AI assistant)', // needs-review
    'ai.status.unconfigured-hint':
      'Set the API key in Settings → AI assistant, or set DEEPSEEK_API_KEY / MOONSHOT_API_KEY', // needs-review
    'ai.status.proxy-unavailable': 'AI proxy unavailable', // needs-review
    'ai.status.read-failed': 'Could not read AI status', // needs-review
    'ai.model.label': '{provider} · {model}', // needs-review
    'ai.model.fallback': 'Model: {model}', // needs-review
    'ai.model.unknown': 'unknown', // needs-review
    'ai.settings.status-loading': 'Reading server status…', // needs-review
    'ai.settings.status-failed': 'Could not read server status: {error}', // needs-review
    'ai.settings.saved-prefix': 'Saved · ', // needs-review
    'ai.settings.configured': 'Server has read the API key ({providerModel})', // needs-review
    'ai.settings.unconfigured':
      'No API key detected (set DEEPSEEK_API_KEY / MOONSHOT_API_KEY, or enter one here)', // needs-review
    'ai.settings.test': 'Test connection', // needs-review
    'ai.settings.testing': 'Testing…', // needs-review
    'ai.settings.test-disabled': 'No API key configured; cannot test. Enter one under "API Key" or set the env var.', // needs-review
    'ai.settings.test-ok': 'Connected · {ms} ms · model {model} available', // needs-review
    'ai.settings.test-ok-unlisted':
      'Connected · {ms} ms · but model {model} is not in the available list ({count} models returned)', // needs-review
    'ai.settings.test-failed': 'Connection failed · {error}', // needs-review
  },
}

registerCatalog('ai', aiMessages)

export default aiMessages
