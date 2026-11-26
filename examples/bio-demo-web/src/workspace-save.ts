/**
 * `POST /api/workspace/save` 的**服务端逻辑**（与 HTTP 分开，便于直接测试）。
 *
 * 规则只有三条：
 *  1. 当前活动文档不属于磁盘项目（夹具 / 外部打开的文件 / 还没打开）→
 *     `{ saved:false, reason:'not-workspace-project' }`，**不是错误**。客户端据此
 *     走既有的 picker/下载回落，而不是弹一个用户无法处理的 400。
 *  2. 属于磁盘项目但工作台里没有文档 → 400 + 可操作原因（"先打开项目"）。
 *  3. 属于磁盘项目 → 原子写回该项目的 `project.json`（见 `workspace-projects.ts`）。
 *
 * 归属从 `DocumentSession` 读，而不是从请求体读：保存的目标必须是"用户此刻正在
 * 编辑的那份项目"，客户端传什么都改变不了这个事实（避免把 A 项目的文档写进
 * B 项目）。
 */

import type { DocumentSession, WorkbenchDocumentContext } from './current-document.ts'
import { readWorkbenchDocument } from './current-document.ts'
import { WorkspaceProjectError } from './workspace-projects.ts'
import { WorkspaceRootError, projectAccessOf } from './workspace-roots.ts'
import type { WorkspaceProjectResolver } from './workspace-roots.ts'

/** 保存结果：成功写回 / 不是磁盘项目（回落）/ 可报告失败。 */
export type WorkspaceSaveResult =
  | { readonly ok: true; readonly saved: true; readonly path: string }
  | { readonly ok: true; readonly saved: false; readonly reason: 'not-workspace-project' }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
      readonly field?: string
    }

/**
 * 把当前活动文档写回当前磁盘项目。
 *
 * @param options.root 磁盘项目访问面：旧调用可以是 default 根路径（只认 `fs:`），
 *        服务端传的是认识全部根的解析器
 * @param options.session 会话归属（`active.workspaceId` 是唯一目标来源）
 * @param options.workbench 工作台文档出口（`ctx.structAnalysis` 的结构子集）
 */
export function saveWorkspaceDocument(options: {
  readonly root: string | WorkspaceProjectResolver
  readonly session: DocumentSession
  readonly workbench: WorkbenchDocumentContext | undefined
}): WorkspaceSaveResult {
  const workspaceId = options.session.active?.workspaceId
  const access = projectAccessOf(options.root)
  if (access === undefined || !access.isProjectId(workspaceId)) {
    return { ok: true, saved: false, reason: 'not-workspace-project' }
  }
  // 上面已收窄成 string；这里显式转换是因为 `isProjectId` 的类型谓词
  // 不能把 `string | undefined` 直接收窄成 `string`。
  const projectId = workspaceId as string
  const document = readWorkbenchDocument(options.workbench)
  if (document === undefined) {
    return {
      ok: false,
      status: 400,
      code: 'workspace-project-no-document',
      message:
        `工作台还没有打开文档，无法保存到项目 ${projectId}；` +
        '请先打开该项目（或先做一次编辑/打开）。',
      field: 'document',
    }
  }
  try {
    return { ok: true, saved: true, path: access.save(projectId, document) }
  } catch (error) {
    if (error instanceof WorkspaceProjectError || error instanceof WorkspaceRootError) {
      return {
        ok: false,
        status: error.status,
        code: error.code,
        message: error.message,
        ...(error.field === undefined ? {} : { field: error.field }),
      }
    }
    throw error
  }
}
