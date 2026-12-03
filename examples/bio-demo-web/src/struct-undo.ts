/**
 * `POST /api/struct/undo` 与 `POST /api/struct/redo` 的**服务端逻辑**。
 *
 * 与 HTTP 帧分开，便于直接测试（`server.ts` 带顶层副作用，测试不能 import）。
 *
 * ## 历史从哪来
 *
 * 服务端在**会话**上维护一条快照式历史（`DocumentSession` 的撤销 / 重做双栈，
 * 见 `current-document.ts`）。每一步记录"操作前文档 + 操作名"，由路由层的
 * `recordEditRequest`（`struct-history.ts`）与 `recordOpen` 统一记账——不在
 * 每个 handler 里各写一份。一次用户动作 = 一步：单请求天然一步；多选 / 批量
 * 由客户端用 `historyGroup` 把同一次动作的 N 个请求并成一步。
 *
 * ## 为什么撤销用 `open()` 而不是命令栈 undo
 *
 * 工作台服务面没有暴露命令栈的 `undo()`；`edit()` 不做事务分组、`transaction()`
 * 不允许嵌套，而生成器自带事务——"清空 + 生成"塞不进同一个事务。所以恢复用
 * 整份文档快照 + `open()`（换 store，命令栈自然重建）。代价是撤销后工作台的
 * 命令栈不再包含被撤销的编辑，但用户可见的语义（Ctrl+Z 回到上一步）是完整的。
 *
 * ## 结果过期：交给 inputHash，不偷偷重算
 *
 * 撤销 / 重做恢复文档时用 `open(..., { preserveResults: true })`：最近一次结果
 * 缓存保留，是否仍对应当前文档由既有 `inputHash` 判定（ADR-0017 §一）。
 *
 *  - 撤销回求解时的那份文档 → 哈希一致，结果重新可用（不必重算）；
 *  - 撤销回别的状态 → `stale` 为 true，界面显示「结果已过期」；
 *  - 这里**不**触发任何求解：撤销不是"重算"的借口。
 *
 * ## 失败语义
 *
 *  - 没有可撤销 / 可重做的一步：`nothing-to-undo` / `nothing-to-redo`（HTTP 409，
 *    请求本身合法，只是此刻没有这一步）；
 *  - 工作台拒绝换文档（正在求解等）：`undo-failed` / `redo-failed`，**把这一步
 *    放回栈里**——一次失败不该让用户失去这次撤销机会；
 *  - 模型锁定：`model-locked`，一次 `open()` 都不调用、文档一个字节都不改。
 *    锁在 v1 是**客户端会话态**（见 workbench `model-lock.js`），服务端不存锁；
 *    这里接受调用方**明示**的 `locked: true`（HTTP 层从请求体读），对绕过界面
 *    直接发请求的脚本给出与服务端同等口径的可操作拒绝。界面本身在发请求前
 *    就拦住了（`withModelLock` 的兜底闸门 + 快捷键检查），所以正常情况下
 *    锁定态根本不会产生撤销请求。
 */

import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'
import type { DocumentOrigin, DocumentSession } from './current-document.ts'
import type { HistoryDocument, HistoryScope } from './struct-history.ts'

/** 撤销 / 重做成功：恢复了哪一步、各栈还剩什么。 */
export interface HistorySuccess {
  readonly ok: true
  /** `'undo' | 'redo'`：调用方据此决定提示文案（已撤销 / 已重做）。 */
  readonly direction: 'undo' | 'redo'
  /** 这一步的**用户可见中文名**（`删除构件 #5`）；提示条直接用它。 */
  readonly label: string
  /** 恢复后的文档来源（夹具 / 工作台文档 / 磁盘项目）。 */
  readonly origin: DocumentOrigin
  /** 恢复后的文档身份（界面显示"已撤销到 X"）。 */
  readonly document: {
    readonly guid: string
    readonly name: string
  }
  /** 恢复后的**文档构件数**：验收时"树回到 4 构件"就是看它。 */
  readonly members: number
  /** 这一步属于哪类历史（与旧响应兼容：`edit` / `replacement`）。 */
  readonly scope: 'edit' | 'replacement'
  /** 撤销 / 重做之后各栈是否还有内容（按钮 enabled 直接用）。 */
  readonly canUndo: boolean
  readonly canRedo: boolean
}

/** 撤销 / 重做失败：与生成端点同形的结构化错误（前端只写一套错误展示）。 */
export interface HistoryFailure {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
  /** 失败时各栈状态：界面据此让按钮保持正确（例如失败后仍可重试）。 */
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export type HistoryAttempt = HistorySuccess | HistoryFailure

/** 兼容旧名：撤销请求的结果类型。 */
export type UndoSuccess = HistorySuccess
/** 兼容旧名：撤销 / 重做失败的结果类型。 */
export type UndoFailure = HistoryFailure
/** 兼容旧名。 */
export type UndoAttempt = HistoryAttempt

/** 撤销 / 重做请求的选项（HTTP 层从请求体读）。 */
export interface HistoryRequestOptions {
  /**
   * 调用方**明示**模型处于锁定态时拒绝执行。
   *
   * 锁是客户端会话态（服务端不存），所以这里不"猜"：只有明确传 true 才拦。
   * 界面在锁定期间根本不会发请求；这是给绕过界面的脚本 / 工具调用的兜底。
   */
  readonly locked?: boolean
}

/** 任意异常 → 一行可读文本（不吞原因，也不冒 `String` 抛错的风险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 锁定态的可操作拒绝（与 workbench `blockedNotice('undo')` 同一口径）。 */
function lockedFailure(direction: 'undo' | 'redo', session: DocumentSession): HistoryFailure {
  const state = session.historyState()
  return {
    ok: false,
    error: {
      code: 'model-locked',
      message:
        `模型已锁定：解锁后才能${direction === 'undo' ? '撤销' : '重做'}` +
        '（工具栏「模型」页 → 解锁）。结果与查看不受影响。',
      field: 'document',
    },
    canUndo: state.canUndo,
    canRedo: state.canRedo,
  }
}

/** 没有可执行的一步：可操作错误，不是 500。 */
function emptyFailure(direction: 'undo' | 'redo', session: DocumentSession): HistoryFailure {
  const state = session.historyState()
  return {
    ok: false,
    error: {
      code: direction === 'undo' ? 'nothing-to-undo' : 'nothing-to-redo',
      message:
        direction === 'undo'
          ? '没有可撤销的操作：历史里没有编辑或模型替换；打开文档 / 切换工作区会清空历史。'
          : '没有可重做的操作：撤销之后又做过新的编辑会清空重做，或从未撤销过。',
      field: 'document',
    },
    canUndo: state.canUndo,
    canRedo: state.canRedo,
  }
}

/** 成功响应（两栈状态是恢复**之后**的）。 */
function successOf(
  direction: 'undo' | 'redo',
  label: string,
  scope: HistoryScope,
  entry: {
    readonly origin: DocumentOrigin
    readonly document: HistoryDocument
  },
  session: DocumentSession,
): HistorySuccess {
  const state = session.historyState()
  return {
    ok: true,
    direction,
    label,
    origin: entry.origin,
    document: { guid: entry.document.guid, name: entry.document.name },
    members: entry.document.members.length,
    scope,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
  }
}

/**
 * 恢复一份快照到工作台。
 *
 * 失败原样抛出，由调用方决定"放回哪一栈"与错误文案。`preserveResults` 的
 * 理由见文件头。
 */
function restoreDocument(service: StructAnalysisService, document: HistoryDocument): void {
  // v7 快照原样打开（joints / nextJointId 全量恢复）；v6 快照由 store 迁移。
  // 两种形状都是 `open` 的合法输入，历史栈里可以共存。
  service.open(document, { mode: 'editable', preserveResults: true })
}

/** 撤销 / 重做的"当前文档"快照：优先 v7（保留 joint 身份），旧宿主退回 v6。 */
function currentSnapshotOf(service: StructAnalysisService): HistoryDocument | undefined {
  try {
    return typeof service.documentV7 === 'function' ? service.documentV7() : service.document()
  } catch {
    return undefined
  }
}

/**
 * 处理一次撤销请求。
 *
 * 顺序：锁定判定 → 弹出撤销栈顶 → 读当前文档（放重做栈用）→ `open()` 恢复 →
 * 提交两栈。任何一步失败都把弹出的一步放回，栈状态与请求前一致。
 */
export function undoRequest(
  service: StructAnalysisService,
  session: DocumentSession,
  options: HistoryRequestOptions = {},
): HistoryAttempt {
  if ((options.locked ?? session.locked) === true) return lockedFailure('undo', session)

  const step = session.takeUndo()
  if (step === undefined) return emptyFailure('undo', session)

  // 当前文档只用于"重做的快照"。读不到（未打开）不阻止撤销本身——撤销点
  // 里有一份完整文档，恢复它正是撤销的全部意义；只是这一步无法再重做。
  const current = currentSnapshotOf(service)

  try {
    restoreDocument(service, step.document)
  } catch (error) {
    session.pushUndo(step)
    return {
      ok: false,
      error: {
        code: 'undo-failed',
        message: `撤销失败：${messageOf(error)}（撤销点已保留，可以重试）。`,
        field: 'document',
      },
      canUndo: session.historyState().canUndo,
      canRedo: session.historyState().canRedo,
    }
  }

  if (current === undefined) {
    // 没有"撤销前文档"就没有重做步：保留旧重做项会让栈顺序与文档状态错位。
    session.clearRedo()
  } else {
    session.commitUndo(step, current)
  }
  session.restore(step)
  return successOf('undo', step.label, step.scope, step, session)
}

/**
 * 处理一次重做请求。
 *
 * 与 {@link undoRequest} 完全对称：从重做栈取一步恢复，把恢复前的文档记回
 * 撤销栈。重做**不**清空重做栈（前面可能还有多步）。
 */
export function redoRequest(
  service: StructAnalysisService,
  session: DocumentSession,
  options: HistoryRequestOptions = {},
): HistoryAttempt {
  if ((options.locked ?? session.locked) === true) return lockedFailure('redo', session)

  const step = session.takeRedo()
  if (step === undefined) return emptyFailure('redo', session)

  const current = currentSnapshotOf(service)

  try {
    restoreDocument(service, step.document)
  } catch (error) {
    session.pushRedo(step)
    return {
      ok: false,
      error: {
        code: 'redo-failed',
        message: `重做失败：${messageOf(error)}（重做点已保留，可以重试）。`,
        field: 'document',
      },
      canUndo: session.historyState().canUndo,
      canRedo: session.historyState().canRedo,
    }
  }

  if (current !== undefined) {
    // 没有"重做前文档"时只是这一步无法再撤销；更早的撤销步指向更早的文档，
    // 快照仍然有效，不必清空撤销栈。
    session.commitRedo(step, current)
  }
  session.restore(step)
  return successOf('redo', step.label, step.scope, step, session)
}
