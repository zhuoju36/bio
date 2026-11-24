/**
 * `POST /api/struct/undo` 的**服务端逻辑**（与 HTTP 分开，便于直接测试）。
 *
 * ## 为什么要它
 *
 * 轴网生成走的是"服务端新建一份文档 → `POST /api/struct/open`"，而工作台
 * `open()` 是**换文档**：它新建一个 `StructModelStore`，命令栈从零开始。对话框
 * 却承诺了"Ctrl+Z 撤销"——生成前那 4 根构件在撤销栈里根本不存在。这是一个
 * **假承诺**，必须要么兑现，要么删掉文案。
 *
 * ## 为什么是"文档级单步撤销"而不是命令栈撤销
 *
 * 任务偏好的方案 A 是"replace 在当前 store 上做一次 `edit()`（清空 + 生成同一
 * 事务）"。实际读代码后这条在本任务的文件所有权内做不成：
 *
 *  1. `edit()` 只是执行回调，它**不做事务分组**；分组靠 `store.transaction()`，
 *     而 `transaction()` 明确禁止嵌套；
 *  2. 生成器 `generateFrame()` 内部自己开了一个 `transaction()`，
 *     所以"清空 + 生成"没法塞进同一个事务（要么拆成两步撤销，要么重写生成器）；
 *  3. 清空还漏了文档里的 `documentStages`——store 没有删阶段的 API，
 *     带施工阶段的文档原地清空会留下指向已删构件的悬空阶段（文档直接不自洽）。
 *
 * 工作台（`packages/bio-plugin-struct-workbench/**`）与模型仓库
 * （`packages/bio-struct-model/**`）都在本任务的所有权之外。所以这里做的是
 * **文档级单步撤销**：替换前把旧文档留一份（`DocumentSession.captureUndo`），
 * 撤销时再 `open()` 回去。
 *
 * ## 边界（诚实说明，不是"看起来能用"）
 *
 *  - 只撤销**一次**"用生成结果替换当前模型"；再按一次 Ctrl+Z 会明确回答
 *    "没有可撤销的操作"，而不是默默什么都不做；
 *  - **切换工作区不产生撤销点**（那是换场景，不是替换模型；见
 *    `DocumentSession.recordOpen`）；
 *  - 同一次生成重复打开同一份文档不会覆盖撤销点。
 *
 * 解除条件（要升级成命令栈级撤销）：工作台服务面上暴露一个"撤销/重做"入口，
 * 且 `edit()` 能把"清空 + 生成"分成一个事务——这两件事都在工作台包内，
 * 由那条线决定，本模块只需把调用点换成服务面方法。
 */

import type { StructAnalysisService } from '@zhuoju36/bio-plugin-struct-workbench'

import type { DocumentOrigin, DocumentSession } from './current-document.ts'

/** 撤销成功：回到哪份文档、有多少构件（给状态栏/提示条用）。 */
export interface UndoSuccess {
  readonly ok: true
  /**
   * 撤销的是哪一类历史：
   *  - `'edit'`：点画端点在 `edit()` 之前留的文档快照（构件 / 节点 / 支座）；
   *  - `'replacement'`：生成 / 打开把整份文档换掉。
   */
  readonly scope: 'edit' | 'replacement'
  /** 恢复后的文档来源（生成前是夹具 / 上一份生成文档）。 */
  readonly origin: DocumentOrigin
  /** 恢复后的文档身份（界面显示"已撤销到 X"）。 */
  readonly document: {
    readonly guid: string
    readonly name: string
  }
  /** 恢复后的**文档构件数**：验收时"树回到 4 构件"就是看它。 */
  readonly members: number
}

/** 撤销失败：与生成端点同形的结构化错误（前端只写一套错误展示）。 */
export interface UndoFailure {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
}

export type UndoAttempt = UndoSuccess | UndoFailure

/** 任意异常 → 一行可读文本（不吞原因，也不冒 `String` 抛错的风险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 处理一次撤销请求。
 *
 * 恢复用 `mode: 'editable'`：旧文档当时可能是**宽松打开**的（内容层有 error、
 * 但允许进编辑器修）。用 strict 恢复会让"撤销"在一份本来就能打开的文档上失败，
 * 而撤销的语义是"回到用户刚才看到的东西"，不是"重新审一遍文档合不合格"。
 * 能不能分析仍由工作台按文档内容重新判定，不受这里影响。
 *
 * 失败时把撤销点放回：一次恢复失败（例如工作台正在求解、`open()` 拒绝）不该
 * 让用户失去这次撤销机会。
 */
export function undoRequest(
  service: StructAnalysisService,
  session: DocumentSession,
): UndoAttempt {
  // 先撤**最近一次编辑**（点画构件 / 节点 / 支座）。工作台服务面没有暴露命令栈
  // 的 undo()，所以撤销点是编辑前 `document()` 的快照；恢复用 `open()` 换文档，
  // 命令栈随之重建。这个边界见本文件头部"为什么是文档级单步撤销"。
  const edit = session.takeEditUndo()
  if (edit !== undefined) {
    try {
      service.open(edit.document, { mode: 'editable' })
    } catch (error) {
      session.pushEditUndo(edit)
      return {
        ok: false,
        error: {
          code: 'undo-failed',
          message: `撤销编辑失败：${messageOf(error)}（撤销点已保留，可以重试）。`,
          field: 'document',
        },
      }
    }
    session.restore(edit)
    return {
      ok: true,
      scope: 'edit',
      origin: edit.origin,
      document: {
        guid: edit.document.guid,
        name: edit.document.name,
      },
      members: edit.document.members.length,
    }
  }

  const entry = session.takeUndo()
  if (entry === undefined) {
    return {
      ok: false,
      error: {
        code: 'nothing-to-undo',
        message:
          '没有可撤销的操作：撤销覆盖"点画的构件/节点/支座编辑"与"用生成结果替换当前模型"，' +
          '当前两者都没有撤销点；切换工作区不算编辑，不会留下撤销点。',
        field: 'document',
      },
    }
  }

  try {
    service.open(entry.document, { mode: 'editable' })
  } catch (error) {
    session.pushUndo(entry)
    return {
      ok: false,
      error: {
        code: 'undo-failed',
        message: `撤销失败：${messageOf(error)}（撤销点已保留，可以重试）。`,
        field: 'document',
      },
    }
  }

  session.restore(entry)
  return {
    ok: true,
    scope: 'replacement',
    origin: entry.origin,
    document: {
      guid: entry.document.guid,
      name: entry.document.name,
    },
    members: entry.document.members.length,
  }
}
