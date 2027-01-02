/**
 * 工具桥：把客户端工具表登记成注册表，并给模型 / 脚本一个调用入口。
 *
 * 为什么还要一层：工具表是**声明**，调用需要一个**带校验的执行者**。
 * 这一层不做别的——校验、执行、渲染、输出校验全部复用 `bio-core` 的
 * `runTool`，因此浏览器里的行为与服务端完全一致（ADR-0016）。
 */

import { ToolRegistryImpl, argsJsonSchema, runTool } from '@building-in-one/bio-core'

import { cadClientTools } from './tool-table.js'
import { t } from './i18n.js'

/**
 * 建立工具桥。
 *
 * @param api 视口 api（`window.__draftViewportApi`）
 * @param options.caller 调用方类别，写进执行上下文供审计；缺省 `'agent'`
 */
export function createToolBridge(api, options = {}) {
  const caller = options.caller ?? 'agent'
  const registry = new ToolRegistryImpl()
  const handles = cadClientTools(api).map((tool) => registry.register(tool))
  let sequence = 0

  return {
    /** 供调试：拿到注册表本身。 */
    registry,
    /** 全部已登记工具，按登记顺序（顺序稳定，模型的 KV 缓存才不会每轮失效）。 */
    list() {
      return registry.list()
    },
    /** 模型侧的 function schema：由工具表投影，不另写一份。 */
    functions() {
      return registry.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: argsJsonSchema(tool.parameters),
      }))
    },
    /**
     * 调用一个工具。
     *
     * **不抛错**：失败以 `{ ok: false, error, issues }` 返回。
     * 参数填错是正常的领域结果，模型需要看到问题清单才能自我修正。
     *
     * 不可恢复的操作（`impact: 'irreversible'`）会返回
     * `requiresConfirmation: true` 且**不执行**；问过用户之后带
     * `{ confirmed: true }` 重试同一次调用。
     * 确认是调用方的事——它才是那个有用户的角色。
     */
    call(name, args = {}, options = {}) {
      const tool = registry.get(name)
      if (tool === undefined) {
        const available = registry
          .list()
          .map((candidate) => candidate.name)
          .join(t('cad.list.separator'))
        return Promise.resolve({ ok: false, error: t("cad.toolbridge.tool-does-not-exist-p0-available-p1", { p0: String(name), p1: String(available) }) })
      }
      return runTool(tool, args, {
        callId: `client-${++sequence}`,
        caller,
        ...(options.confirmed === true ? { confirmed: true } : {}),
      })
    },
    /** 释放：换视口时旧桥必须注销，否则同名工具登记会直接撞错。 */
    dispose() {
      for (const handle of handles) handle()
    },
  }
}
