/**
 * `POST /api/struct/results/clear` 的**响应构造**：清空全部求解结果。
 *
 * ## 为什么需要这个端点
 *
 * 传统结构软件里"解锁模型"是一个**破坏性**动作：锁住是为了保护一份已经算过的
 * 结果，解锁意味着允许改模型，而改模型之后旧结果必然失效。SAP2000 的 Set Model
 * Lock 在解锁时也是同一条语义。所以解锁前必须让用户确认"结果会一起删除"，并由
 * 服务端执行删除——客户端删不干净：模态 / 屈曲结果没有工况名，阶段结果在另一个
 * 缓存槽，级联规则也只有服务端有（ADR-0024 §2）。
 *
 * ## 不是文档编辑
 *
 * 不清文档、不进撤销栈、不发 `struct/document-changed`：结果不是文档内容
 * （ADR-0017 §一），"撤销"不该把一份旧结果重新变成可用。端点只改工作台的结果
 * 缓存；命令栈因此原样保留（这也是"不能通过重开文档清结果"的原因）。
 *
 * ## 幂等
 *
 * 没有结果时返回 `{ ok: true, cleared: 0 }`，不报错：用户点两次解锁、或结果已经
 * 被单条删除清空，都不该得到一条错误提示。从未打开文档才是真错误（客户端拿不到
 * 快照，也就不该走到这里）。
 *
 * ## 与 HTTP 的分工
 *
 * 本文件不碰 `IncomingMessage`：只把服务调用折成 `{ ok, cleared }` /
 * `{ ok:false, error }`。HTTP 层负责状态码（200 / 400 / 503）与 JSON。
 */

import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

/** 一条错误（与工况结果端点同形，客户端可以共用一套显示逻辑）。 */
export interface ClearResultsError {
  readonly code: string
  readonly message: string
  readonly field: string
}

/** 清空结果的返回。`cleared` = 实际删除的已完成工况结果条数。 */
export interface ClearResultsSuccess {
  readonly ok: true
  readonly cleared: number
}

/** 清空结果的失败返回。 */
export interface ClearResultsFailure {
  readonly ok: false
  readonly error: ClearResultsError
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 清空当前工作台的全部结果。
 *
 * 错误分类只做**可操作性**区分：未打开文档 → `document-missing`（客户端据此
 * 提示"先打开工作区"）；其余统一 `clear-results-failed`，message 原样透出。
 */
export function clearResultsRequest(
  service: Pick<StructAnalysisService, 'clearResults'>,
): ClearResultsSuccess | ClearResultsFailure {
  let cleared: number
  try {
    cleared = service.clearResults()
  } catch (error) {
    const message = messageOf(error)
    const code = message.includes('还没有打开文档') ? 'document-missing' : 'clear-results-failed'
    return {
      ok: false,
      error: {
        code,
        message,
        field: code === 'document-missing' ? 'document' : 'result',
      },
    }
  }
  // 服务实现返回畸形值时不把 NaN 写进响应：`cleared` 只是提示用的计数，
  // 缺一个准确数字比让 `JSON.stringify(NaN)` 变成 `null` 更容易排查。
  if (typeof cleared !== 'number' || !Number.isFinite(cleared) || cleared < 0) cleared = 0
  return { ok: true, cleared: Math.floor(cleared) }
}
