/**
 * AI 助手的客户端模块。
 *
 * 界面归插件（ADR-0015）：它注册自己的面板，应用不需要知道"AI 助手"这个名字。
 * 面板占外壳的 `ai` 槽位（38px 常驻输入条），id 必须带命名空间：
 * `bio-plugin-ai.assistant`。
 *
 * 工具来自两处，由 `tools.js` 合成一张表：
 *
 *  - **客户端注册表** `api.tools`（CAD 的 15 个工具），浏览器执行；
 *  - **服务端网关** `/api/tools`（struct 只读/验算工具），Node 执行；求解工具不在此列。
 *
 * 没有 `api.tools` 时退回 `window.__draftTools`（旧宿主），服务端那半边照常合并——
 * 因此这个插件对 CAD / struct 仍然只有**软依赖**：没有工具时它照常出现，
 * 只是如实说"当前 profile 没有可调用的工具"，不给假按钮、不假装能算。
 *
 * 上下文 chip 的数据源在 `apply(api)` 时按宿主 facade 解析（`structWorkbench` /
 * `structAnalysis`），拿不到再退到全局桥；解析函数传进面板，面板每次刷新时重读，
 * 这样工具/数据源晚于面板挂载也能接上。
 */

import { resolveContextSource } from './context.js'
import { resolveDocumentSource } from './document.js'
import { createAssistantPanel } from './panel.js'
import { createPermissionManager } from './permission-client.js'
import { createAiPermissionSection } from './permission-section.js'
import { createSelectionReader } from './selection-source.js'
import { createLegacyToolsView, createMergedTools } from './tools.js'

/** 应用是否提供了新的客户端工具注册表。 */
function clientRegistryOf(api) {
  try {
    const registry = api?.tools
    if (registry !== null && registry !== undefined && typeof registry.list === 'function') {
      return registry
    }
  } catch {
    // facade 的 getter 抛错：当作没有注册表，退回旧全局桥
  }
  return null
}

export default {
  id: 'bio-plugin-ai',
  apply(api) {
    const abort = new AbortController()
    const fetchImpl =
      typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null
    const readActiveWorkspace = () => {
      try {
        return api?.shell?.activeWorkspace ?? null
      } catch {
        return null
      }
    }
    const getProjectId = () => {
      const workspace = readActiveWorkspace()
      return workspace !== null &&
        typeof workspace === 'object' &&
        typeof workspace.id === 'string' &&
        workspace.id.trim() !== ''
        ? workspace.id
        : null
    }
    // 权限状态是工具表、面板（确认/当前级别）与设置分区共用的一份状态。
    const permission = createPermissionManager({ fetch: fetchImpl, getProjectId })
    const mergedTools = createMergedTools({
      registry: clientRegistryOf(api) ?? createLegacyToolsView(),
      fetch: fetchImpl,
      signal: abort.signal,
      getProjectId,
      getPermissionLevel: () => permission.getLevel(),
    })
    // 权限切换（L1/L2）会改变求解工具是否可见；项目切换也会换 projectId。
    const unsubscribeTools = permission.subscribe(() => {
      mergedTools.refresh()
    })
    const subscribeWorkspaceChange = (handler) => {
      if (typeof api?.onWorkspaceChange !== 'function') return null
      try {
        return api.onWorkspaceChange(handler)
      } catch {
        return null
      }
    }
    const unsubscribeWorkspace = subscribeWorkspaceChange(() => {
      void permission.refresh()
    })
    // 设置页的「AI 项目权限」分区；旧宿主没有这个能力时不画假界面。
    let disposePermissionSection = null
    if (typeof api?.registerSettingsSection === 'function') {
      try {
        const dispose = api.registerSettingsSection(
          createAiPermissionSection({ permission, getWorkspace: readActiveWorkspace }),
        )
        if (typeof dispose === 'function') disposePermissionSection = dispose
      } catch {
        // 宿主设置分区注册失败不应阻断 AI 面板本身；权限仍可经由 API 读取。
        disposePermissionSection = null
      }
    }

    /**
     * P235：宿主有 `registerDockTab` 时，AI 面板整体搬进底部共享 dock 的
     * 「AI」标签（会话/提案/计划/输入都还在同一个面板里）。旧宿主继续走
     * `ai` 槽位的 38px 输入条，行为不变。
     */
    const dockSupported = typeof api?.registerDockTab === 'function'
    const readKernelStatus = async () => {
      // 与 UI 同一份能力表：读不到时返回 null（能力段整段省略，不编造）。
      if (typeof globalThis.fetch !== 'function') return null
      try {
        const response = await globalThis.fetch('/api/solid/status', {
          headers: { accept: 'application/json' },
        })
        if (response?.ok !== true) return null
        return await response.json()
      } catch {
        return null
      }
    }
    const panel = createAssistantPanel({
      dock: dockSupported,
      resolveSource: () => resolveContextSource(api),
      getWorkspace: readActiveWorkspace,
      getTools: () => mergedTools,
      // ADR-0084：同一份项目权限状态同时供脚注行权限入口、设置分区与运行时使用。
      permission,
      createMenu: (() => {
        try {
          return typeof api?.ui?.Menu === 'function' ? api.ui.Menu : null
        } catch {
          return null
        }
      })(),
      getPermissionLevel: () => permission.getLevel(),
      readKernelStatus,
      // 当前选择：优先统一选择服务 `bio.selection.v1`（2D/3D/结构各自发布），
      // 旧宿主没有 `api.services` 时 reader 自动退回全局 `__structSelection`，
      // 与改造前的口径一致。注册表在 apply 时取一次（宿主生命周期内稳定）。
      getSelection: createSelectionReader({
        services: api?.services ?? null,
        globalObject: globalThis,
      }),
      // 只读文档快照（三维几何调试钩子 / 二维图纸 / 宿主门面）。
      // 轮末“已创建/已修改/已删除”的计数与动态上下文里的文档摘要都从它来。
      getDocument: () => resolveDocumentSource(api),
      // 当前专业 profile（宿主在 `/api/profile` 之后挂到 facade）。提示词按它
      // 选择建筑方案 / 结构领域段；旧宿主没有该字段时面板回退默认行为。
      getProfile: () => api?.profile ?? null,
      // 样式注入走宿主 facade（P0 统一注入器）。宿主不提供时面板退回
      // 自己的 `<style>` 挂载，单独使用面板（测试/旧宿主）仍能工作。
      injectStylesOnce:
        typeof api?.injectStylesOnce === 'function' ? api.injectStylesOnce : null,
      onWorkspaceChange:
        typeof api?.onWorkspaceChange === 'function'
          ? (handler) => api.onWorkspaceChange(handler)
          : null,
      // 未配置 API Key 时「去设置」直接打开 AI 分区；外壳没有这个能力就不传，
      // 面板会退回"只写路径、不画假按钮"。
      openSettings: (() => {
        try {
          const shell = api?.shell
          return typeof shell?.openSettings === 'function'
            ? (sectionId) => shell.openSettings(sectionId)
            : null
        } catch {
          return null
        }
      })(),
    })
    const disposePanel = dockSupported ? api.registerDockTab(panel) : api.registerPanel(panel)
    // 首次读取当前项目权限；项目变化由上面的订阅重新读取。
    void permission.refresh()
    return () => {
      try {
        abort.abort()
      } catch {
        // 没有 AbortController 的环境：merged.dispose() 已足够阻止后续刷新
      }
      if (typeof unsubscribeWorkspace === 'function') {
        try {
          unsubscribeWorkspace()
        } catch {
          // 卸载失败不影响其它清理
        }
      }
      try {
        unsubscribeTools()
      } catch {
        // 同上
      }
      try {
        permission.dispose()
      } catch {
        // 同上
      }
      if (disposePermissionSection !== null) {
        try {
          disposePermissionSection()
        } catch {
          // 同上
        }
      }
      mergedTools.dispose()
      disposePanel()
    }
  },
}
