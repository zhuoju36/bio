/**
 * 多高层 HTTP / AI 工具在宿主侧的**共享契约片段**（ADR-0085）。
 *
 * 路由与写工具都必须遵守同一套模型锁 422 与撤销标签语义；把这两段纯逻辑
 * 从 `server.ts` 抽出来，既避免两处文案漂移，也能在不启动顶层 server 的
 * 单测里钉住错误体与标签决策。求解中的 409 仍复用既有 `solve-in-progress`
 * 契约（已有独立单测）。
 */

import { readHistoryLabel } from './struct-history.ts'

/** 模型锁定时多高层写操作的 422 错误体（HTTP 与工具调用共用一套文案）。 */
export function multistoryLockedError(): {
  readonly code: 'model-locked'
  readonly message: string
  readonly field: 'model'
} {
  return {
    code: 'model-locked',
    message:
      '模型已锁定：解锁后才能指定楼层 / 自动划层。' +
      '解锁有结果时会先确认删除结果。',
    field: 'model',
  }
}

/**
 * 多高层路由写操作的撤销标签：客户端显式给的 `historyLabel` 优先，
 * 否则按请求体 `action` 回退到中文标签（不把整段请求体当标签）。
 */
export function multistoryHistoryLabel(body: unknown): string {
  const explicit = readHistoryLabel(body)
  if (explicit !== undefined) return explicit
  const action =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)['action']
      : undefined
  return action === 'propose' ? '自动划层' : action === 'set' ? '指定楼层' : '编辑楼层'
}

/** 多高层写工具（AI）的撤销标签。 */
export function multistoryToolHistoryLabel(toolName: string): string {
  return toolName === 'struct.propose_storeys' ? '自动划层' : '指定楼层'
}
