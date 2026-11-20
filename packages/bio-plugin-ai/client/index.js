/**
 * AI 助手的客户端模块。
 *
 * 界面归插件（ADR-0015）：它注册自己的面板，应用不需要知道"AI 助手"这个名字。
 * 能力来自别的插件（`window.__draftTools`），所以这个插件对 CAD 只有**软依赖**——
 * 没有图纸能力时它照常出现，只是会说"当前没有图纸能力"。
 */

import { aiChatPanel } from './panel.js'

export default {
  id: 'bio-plugin-ai',
  apply(api) {
    return api.registerPanel(aiChatPanel)
  },
}
