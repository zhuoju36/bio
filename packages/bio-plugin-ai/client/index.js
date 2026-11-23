/**
 * AI 助手的客户端模块。
 *
 * 界面归插件（ADR-0015）：它注册自己的面板，应用不需要知道"AI 助手"这个名字。
 * 面板占外壳的 `ai` 槽位（38px 常驻输入条），id 必须带命名空间：
 * `bio-plugin-ai.assistant`。
 *
 * 能力来自别的插件（`window.__draftTools`），所以这个插件对 CAD / struct-tools
 * 只有**软依赖**——没有工具时它照常出现，只是如实说"当前 profile 没有可调用的
 * 工具"，不给假按钮、不假装能算。
 *
 * 上下文 chip 的数据源在 `apply(api)` 时按宿主 facade 解析（`structWorkbench` /
 * `structAnalysis`），拿不到再退到全局桥；解析函数传进面板，面板每次刷新时重读，
 * 这样工具/数据源晚于面板挂载也能接上。
 */

import { resolveContextSource } from './context.js'
import { createAssistantPanel } from './panel.js'

/** 全局工具入口：CAD 与 struct 工具插件都挂在 `window.__draftTools`。 */
function readDraftTools() {
  const global = globalThis
  return global.__draftTools ?? global.window?.__draftTools ?? null
}

export default {
  id: 'bio-plugin-ai',
  apply(api) {
    const panel = createAssistantPanel({
      resolveSource: () => resolveContextSource(api),
      getWorkspace: () => api?.shell?.activeWorkspace ?? null,
      getTools: readDraftTools,
      onWorkspaceChange:
        typeof api?.onWorkspaceChange === 'function'
          ? (handler) => api.onWorkspaceChange(handler)
          : null,
    })
    return api.registerPanel(panel)
  },
}
