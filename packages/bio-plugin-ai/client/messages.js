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
  },
  'en-US': {
    'ai.input-placeholder': 'Describe it in natural language…', // needs-review
    'ai.input-aria': 'Operate the model in natural language', // needs-review
    'ai.slash-hint': '/ commands', // needs-review
    'ai.no-tools': 'No tools available', // needs-review
    'ai.selected-members': '{count} members selected', // needs-review
  },
}

registerCatalog('ai', aiMessages)

export default aiMessages
