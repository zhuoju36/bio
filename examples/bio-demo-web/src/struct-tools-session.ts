/**
 * **模型锁类 AI 工具**（锁定 / 解锁）——服务端执行。
 *
 * ## 底层能力是真的，不是工具层自造的状态
 *
 * P104 起模型锁是**服务端会话态**：界面锁、求解后自动锁与 AI/脚本改锁都写同一个
 * `DocumentSession.locked`（`POST /api/struct/lock`），编辑路由（409 `model-locked`）、
 * 撤销/重做与 AI 写工具都读它。本文件只把这条已有链路暴露成工具：
 *
 * | 动作 | 复用的实现 | 与哪个 HTTP 端点同源 |
 * |---|---|---|
 * | 锁定 / 解锁 | {@link StructSessionToolDeps.setLock}（宿主注入 `setServerModelLock`） | `POST /api/struct/lock` |
 * | 解锁前清结果 | {@link StructSessionToolDeps.clearResults}（`resultPersistence.clearResults`） | `POST /api/struct/results/clear` |
 *
 * 工具不自己保存锁态、不自己删结果缓存：两件事都有唯一实现，各写一份必然分叉
 * （例如界面解锁删了持久化文件、工具解锁只清内存，下一次打开又"复活"旧结果）。
 *
 * ## 为什么是 `impact: 'irreversible'`（而不是 reversible）
 *
 * 影响面在本仓库的含义是"**能不能用 `struct.undo` 拿回来**"，不是"可不可以再操作一次"：
 *
 *  - 锁定不是文档内容，撤销栈里没有它；解锁也不是 undo，而是**第二次显式确认**；
 *  - 解锁沿用传统结构软件语义：有可用结果时**先删除全部求解结果**再解锁
 *    （结果按 inputHash 绑定，解锁就是为了改模型，旧结果必然失效）。删除结果
 *    无法撤销——要数值只能重算。若把解锁标成 reversible，AI 客户端会把它当
 *    "文档层可 undo 的写"自动应用（`bio-plugin-ai/client/document-policy.js`），
 *    既没有 undo 可对账，也会静默删掉用户正在看的结果。
 *
 * 所以两个工具都要求 `confirmed:true`；P273 的 AI 客户端策略层对 irreversible
 * 直接拒绝、不自动应用——这与"不可逆的项目创建/打开"同一条确认语义。
 *
 * ## 失败零写入
 *
 *  - 解锁在**求解进行中**直接拒绝：清结果会与在途求解竞争（主线程求解看
 *    `analysis.solving`，worker/sidecar 由宿主注入的 `isSolving` 兜住）；此时
 *    不清结果、不动锁。
 *  - 清结果失败（持久化删除失败 / 服务拒绝）→ 锁保持锁定、结果保持原样，错误原样透传。
 *  - 清结果成功但解锁没生效 → 如实报告"结果已删、锁仍在"（不回滚已删结果：
 *    结果确实没了，再调一次解锁即可），不伪装成整次成功。
 *
 * ## 锁定不需要文档，解锁也不需要先有文档
 *
 * 锁是**进程级会话态**（不是多用户鉴权、不随文档保存）；没有打开文档时锁定/解锁
 * 仍然有意义（下一次打开文档时锁仍在，见 `releaseLockAfterDocumentReplaced` 的
 * 同工作区规则）。因此工具只要求 `structAnalysis` 能力存在，不要求已打开文档。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'
import type { StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { DocumentSession } from './current-document.ts'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 清空结果的领域结果（与 `result-persistence.ts` 的 `ClearResultsOutcome` 结构兼容）。
 *
 * 只声明工具用到的字段：`status` 等 HTTP 细节留在路由层；工具关心的是
 * "删没删成、删了几条、为什么没删成"。
 */
export type ClearedResults =
  | { readonly ok: true; readonly cleared: number }
  | {
      readonly ok: false
      readonly error: { readonly code: string; readonly message: string }
    }

/**
 * 工具表的依赖：**取当前服务 / 会话的函数 + 两条宿主写入能力**。
 *
 * 与编辑/项目工具同一口径：profile 切换会重建 `ctx.structAnalysis` 与
 * `DocumentSession`，工具只在启动时登记一次，调用时现取。
 */
export interface StructSessionToolDeps {
  /** 当前结构编排服务；未装配时返回 `undefined`（工具给出可操作错误）。 */
  readonly analysis: () => StructAnalysisService | undefined
  /** 当前会话（服务端锁态）。 */
  readonly session: () => DocumentSession
  /**
   * 写服务端锁并推送 `struct/lock-changed`；返回状态是否真的改变。
   *
   * 宿主注入 `setServerModelLock`：它是唯一改 `DocumentSession.locked` 的入口
   * （同时维护 SSE）。工具不直接调 `session.setLocked`，否则别的窗口/面板
   * 要刷新页面才看得到锁变化。
   */
  readonly setLock: (locked: boolean) => boolean
  /** 清空全部求解结果（内存 + 持久化文件）；解锁流程与 `POST /api/struct/results/clear` 同源。 */
  readonly clearResults: (analysis: StructAnalysisService) => Promise<ClearedResults>
  /**
   * 求解是否在途（主线程 + worker/sidecar 合计）。
   *
   * 宿主注入与 `respondSolveInProgress` 同一判据：`solveBackend.isRunning() ||
   * structAnalysis.solving`。只读 `analysis.solving` 会漏掉 worker 求解，
   * 让解锁与在途求解竞争。
   */
  readonly isSolving: () => boolean
}

/* ────────────────────────────── 小工具 ────────────────────────────── */

/** 领域失败：消息会经 `runTool` 变成 200 + `{ ok:false, error }`。 */
class ToolDomainError extends Error {
  override readonly name = 'ToolDomainError'
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/** 当前服务；未装配时给出可操作错误。 */
function requireAnalysis(deps: StructSessionToolDeps): StructAnalysisService {
  const analysis = deps.analysis()
  if (analysis === undefined) {
    throw new ToolDomainError(
      '当前装配没有结构工作台（ctx.structAnalysis），无法锁定 / 解锁模型；' +
        '请先切到 struct profile 并打开一个工作区。',
    )
  }
  return analysis
}

/** 在途求解的安全读取（插件版本错配 / 宿主未注入时按"没在求解"处理，不抛）。 */
function solvingOf(deps: StructSessionToolDeps): boolean {
  try {
    return deps.isSolving() === true
  } catch {
    return false
  }
}

/** 当前有没有**可用**结果（过期结果不算：`result()` 对它返回 undefined）。 */
function hasUsableResult(analysis: StructAnalysisService): boolean {
  try {
    return analysis.result() !== undefined
  } catch {
    // 读结果失败不能当成"有结果"去删：没有可证明的结果就不碰结果缓存。
    return false
  }
}

/* ────────────────────────────── struct.set_model_lock ────────────────────────────── */

function setModelLockTool(deps: StructSessionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.set_model_lock',
    impact: 'irreversible',
    description:
      '**锁定**当前模型（与界面「模型 → 锁定模型」、`POST /api/struct/lock {"locked":true}` 同一把锁）：' +
      '锁定后所有改文档入口被拒（构件/定义/荷载编辑、撤销/重做、生成），查看与求解不受影响；' +
      '锁是**进程级服务端会话态**，不随文档保存，换 profile 或切换工作区时由服务端复位，' +
      '同一工作区刷新页面不会解锁。幂等：已经锁定时返回 changed:false。' +
      'impact=irreversible 的含义是**不能用 struct.undo 恢复**（锁不是文档内容），不是"拿不回来"——' +
      '解锁用 struct.unlock_model（有结果时会先删除结果）。需要用户确认；AI 面板不会自动应用。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          locked: { type: 'boolean', required: true, description: '操作后的服务端锁态（恒为 true）' },
          changed: {
            type: 'boolean',
            required: true,
            description: '本次是否真的改变了锁态（false = 本来就锁着，幂等）',
          },
          cleared: {
            type: 'number',
            required: true,
            description: '删除的结果条数；锁定不删结果，恒为 0',
          },
          hadResults: {
            type: 'boolean',
            required: true,
            description: '操作前有没有可用结果；锁定不动结果，恒为 false',
          },
          note: { type: 'string', required: true, description: '一句话结论与下一步' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.changed ? '模型已锁定：编辑入口已停用' : '模型本来已锁定（未重复写入）',
        },
      ],
    },
    execute() {
      requireAnalysis(deps)
      const session = deps.session()
      if (session.locked === true) {
        return {
          locked: true,
          changed: false,
          cleared: 0,
          hadResults: false,
          note:
            '模型已经锁定（幂等，没有重复写）。编辑入口已停用；要改模型请先 struct.unlock_model ' +
            '（有结果时会先删除结果）。查看与求解不受影响。',
        }
      }

      const changed = deps.setLock(true)
      if (deps.session().locked !== true) {
        // 宿主接线错了（setLock 没写进当前会话）：如实报错，不声称"已锁定"。
        throw new ToolDomainError(
          '锁定请求已发出，但服务端会话的锁态仍为"未锁定"：解锁/编辑闸门不会生效。' +
            '请检查宿主 setLock 接线（应写入当前 DocumentSession 并推送 struct/lock-changed）。',
        )
      }
      return {
        locked: true,
        changed,
        cleared: 0,
        hadResults: false,
        note:
          (changed ? '模型已锁定' : '模型已经锁定') +
          '：所有改文档入口被拒（查看与求解照常）。' +
          '要恢复编辑请 struct.unlock_model（有可用结果时会先删除结果，需要再次确认）。',
      }
    },
  })
}

/* ────────────────────────────── struct.unlock_model ────────────────────────────── */

function unlockModelTool(deps: StructSessionToolDeps): ToolDescriptor {
  return defineTool({
    name: 'struct.unlock_model',
    impact: 'irreversible',
    description:
      '**解锁**当前模型（与界面「模型 → 解锁模型」同一条语义，`POST /api/struct/lock {"locked":false}`）：' +
      '有**可用结果**时先删除全部求解结果（内存 + 持久化文件，`POST /api/struct/results/clear` 同源）' +
      '再解锁——这是传统结构软件语义：锁住是为了保护算过的结果，解锁意味着要改模型，旧结果必然失效。' +
      '结果删除不可撤销（要数值只能重新 struct.run），因此 impact=irreversible，需要用户确认；' +
      'AI 面板不会自动应用。没有可用结果时直接解锁、不删任何东西；结果已过期（stale）同样按"没有可用结果"处理、不删。' +
      '求解进行中拒绝解锁（不清结果、不动锁）；清结果失败时保持锁定并原样报错。' +
      '模型本来没锁时幂等返回 changed:false。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          locked: {
            type: 'boolean',
            required: true,
            description: '操作后的服务端锁态（成功时为 false；锁定未解除时工具会返回错误而不是 false）',
          },
          changed: {
            type: 'boolean',
            required: true,
            description: '本次是否真的改变了锁态（false = 本来就没锁，幂等）',
          },
          cleared: {
            type: 'number',
            required: true,
            description: '删除的已完成工况结果条数（0 = 没有可用结果或只删了缓存槽）',
          },
          hadResults: {
            type: 'boolean',
            required: true,
            description: '解锁前是否存在可用结果（stale 结果不算；false 时没有删任何东西）',
          },
          note: { type: 'string', required: true, description: '一句话结论与下一步' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: value.changed
            ? `模型已解锁${value.hadResults ? `；已删除 ${value.cleared} 条求解结果` : ''}`
            : '模型本来未锁定（未重复写入）',
        },
      ],
    },
    async execute() {
      const analysis = requireAnalysis(deps)
      const session = deps.session()
      if (session.locked !== true) {
        return {
          locked: false,
          changed: false,
          cleared: 0,
          hadResults: false,
          note:
            '模型本来未锁定（幂等，没有重复写）：编辑入口可用。' +
            '没有删除任何结果；旧结果是否可用仍由 struct.query_result 的 stale 判定。',
        }
      }
      if (solvingOf(deps)) {
        throw new ToolDomainError(
          '求解正在进行：解锁会删除全部求解结果，不能与在途求解竞争。' +
            '本次既没有删结果也没有动锁；请等求解结束后再 struct.unlock_model（或先停止求解）。',
        )
      }

      const hadResults = hasUsableResult(analysis)
      let cleared = 0
      if (hadResults) {
        let outcome: ClearedResults
        try {
          outcome = await deps.clearResults(analysis)
        } catch (error) {
          throw new ToolDomainError(
            `清空求解结果失败：${messageOf(error)}。` +
              '模型**仍处于锁定**，结果未被删除；请修复结果目录权限 / 服务状态后重试解锁。',
          )
        }
        if (!outcome.ok) {
          throw new ToolDomainError(
            `${outcome.error.code}：${outcome.error.message}` +
              '（模型仍处于锁定，求解结果保持原样；解锁未完成）',
          )
        }
        cleared = outcome.cleared
      }

      const changed = deps.setLock(false)
      if (deps.session().locked !== false) {
        // 结果已经删了（如果 hadResults），但锁没解开：必须如实说明"结果没了、锁还在"。
        throw new ToolDomainError(
          (hadResults ? `求解结果已清空（${cleared} 条），但` : '') +
            '服务端会话的锁态仍为"锁定"：解锁没有生效。请检查宿主 setLock 接线；' +
            '结果删除不可撤销，再调用一次 struct.unlock_model 即可继续解锁。',
        )
      }
      return {
        locked: false,
        changed,
        cleared,
        hadResults,
        note:
          hadResults
            ? `模型已解锁；解锁前先删除了 ${cleared} 条已完成工况结果（结果缓存与持久化文件一并删除）。` +
              '现在可以改模型；要数值请重新 struct.run，验算请重新 struct.check。'
            : '模型已解锁（解锁前没有可用结果，因此没有删除任何东西）；现在可以改模型。',
      }
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装模型锁工具表。
 *
 * 顺序固定（工具定义变动会让模型侧 KV 缓存从第一个变化的 schema token 起失效）：
 * 先锁定、再解锁；两个方向是不同语义（解锁会删结果），不是一个带布尔参数的开关。
 */
export function structSessionTools(deps: StructSessionToolDeps): readonly ToolDescriptor[] {
  return [setModelLockTool(deps), unlockModelTool(deps)]
}

/** 工具名清单（宿主登记与验收脚本对账用；顺序与 {@link structSessionTools} 相同）。 */
export const STRUCT_SESSION_TOOL_NAMES = ['struct.set_model_lock', 'struct.unlock_model'] as const
