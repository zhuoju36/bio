/**
 * 服务端 Python 批量写操作策略闸门与原子事务执行器（M3 Stage 2）。
 *
 * 边界：
 * - 先校验输入数量与形状（空 batch 拒绝并引导改用 `python.run_analysis`，上限 200 条）；
 * - 执行前全量策略审查（All-or-Nothing）：任何一条违反求解禁令、递归 python.*、
 *   危险动词/命名空间、不存在、客户端工具、profile 能力缺失或非 `reversible` 影响面，
 *   立即整批拒绝（**零执行、零写入**）；
 * - 运行时守卫：求解进行中、未打开文档或模型锁定时拒绝；
 * - 原子事务执行：经 `DocumentSession.runBatchTransaction` 顺序执行每条工具，
 *   任意一条失败立即整批回滚至事务前文档快照且不污染 Undo/Redo 栈；全部成功合并为**恰好 1 步**撤销记录。
 */

import { AI_SOLVE_BLOCKED_REASON, isAiSolveTool, runTool } from '@building-in-one/bio-core'
import type { ToolDescriptor } from '@building-in-one/bio-core'
import { SANDBOX_LIMITS } from '@building-in-one/bio-plugin-python-sandbox'
import type {
  PythonBatchApplyResult,
  PythonBatchExecutor,
  PythonBatchOp,
  PythonBatchOpRejection,
} from '@building-in-one/bio-plugin-python-sandbox'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import type { DocumentSession } from './current-document.ts'
import type { ProfileCapabilities } from './profile-switch.ts'
import { toolAvailableInProfile } from './tool-gateway.ts'

/** 与 `packages/bio-plugin-ai/client/document-policy.js` 保持一致的危险动词 / 命名空间拦截规则。 */
const REJECT_NAME_PATTERNS: readonly RegExp[] = [
  /(?:^|[._])(?:export|download|upload)(?:$|[._])/,
  /(?:^|[._])(?:save|open|new|close|write|write_file)(?:$|[._])/,
  /(?:^|[._])(?:import|import_3dm|import_dxf|import_s2k)(?:$|[._])/,
  /(?:^|[._])(?:file|files|workspace|project|projects|settings|plugin|plugins)(?:$|[._])/,
  /(?:^|[._])(?:undo|redo)(?:$|[._])/,
  /(?:^|[._])run_script(?:$|[._])/,
  /(?:^|[._])(?:delete_document|delete_drawing|delete_project|new_project|open_project)(?:$|[._])/,
]

const DEFAULT_BATCH_LABEL = 'Python 批量建模'

/** 批量事务执行器所需的结构编排服务最小子集。 */
export interface PythonBatchAnalysisService {
  document(): ProjectDocumentV8
  open(
    doc: ProjectDocumentV8,
    options?: { readonly mode?: 'strict' | 'editable'; readonly preserveResults?: boolean },
  ): void
  readonly solving?: boolean
  readonly locked?: boolean
  /** 结构工作台提供：把内部逐条 `edit()` 的通知合并为一个（旧替身可缺省）。 */
  runEditBatch?: <T>(fn: () => T | Promise<T>) => Promise<T>
}

/** `createWorkbenchPythonBatchExecutor` 的依赖注入项。 */
export interface WorkbenchPythonBatchDeps {
  readonly analysis: () => PythonBatchAnalysisService | undefined
  readonly session: () => DocumentSession | undefined
  readonly isSolving: () => boolean
  readonly tools: () => readonly ToolDescriptor[]
  readonly capabilities: () => ProfileCapabilities
  readonly callIdPrefix?: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<未知错误>'
  }
}

function invalidInputResult(
  ops: readonly PythonBatchOp[],
  message: string,
  failedAtIndex?: number,
): PythonBatchApplyResult {
  return {
    ok: false,
    appliedCount: 0,
    recorded: false,
    canUndo: false,
    ops,
    error: {
      code: 'invalid-input',
      message,
      ...(failedAtIndex === undefined ? {} : { failedAtIndex }),
    },
  }
}

function batchFailedResult(
  ops: readonly PythonBatchOp[],
  message: string,
  options: {
    readonly rolledBack?: boolean
    readonly failedAtIndex?: number
    readonly tool?: string
  } = {},
): PythonBatchApplyResult {
  return {
    ok: false,
    appliedCount: 0,
    recorded: false,
    canUndo: false,
    ...(options.rolledBack === undefined ? {} : { rolledBack: options.rolledBack }),
    ops,
    error: {
      code: 'batch-failed',
      message,
      ...(options.failedAtIndex === undefined ? {} : { failedAtIndex: options.failedAtIndex }),
      ...(options.tool === undefined ? {} : { tool: options.tool }),
    },
  }
}

function evaluateOpPolicy(
  op: PythonBatchOp,
  toolMap: ReadonlyMap<string, ToolDescriptor>,
  capabilities: ProfileCapabilities,
): { readonly ok: true; readonly tool: ToolDescriptor; readonly name: string } | { readonly ok: false; readonly name: string; readonly reason: string } {
  const toolName = op.tool.trim()

  if (isAiSolveTool(toolName)) {
    return { ok: false, name: toolName, reason: AI_SOLVE_BLOCKED_REASON }
  }

  if (toolName.startsWith('python.')) {
    return {
      ok: false,
      name: toolName,
      reason: `禁止在批量事务中递归调用 Python 沙箱工具 ${toolName}`,
    }
  }

  for (const pattern of REJECT_NAME_PATTERNS) {
    if (pattern.test(toolName)) {
      return {
        ok: false,
        name: toolName,
        reason: `${toolName} 属于导出/导入/存盘/工程/历史/脚本类操作，禁止进入批量文档事务`,
      }
    }
  }

  const tool = toolMap.get(toolName)
  if (tool === undefined) {
    return {
      ok: false,
      name: toolName,
      reason: `未知工具：${toolName}（未在服务端工具注册表中登记）`,
    }
  }

  if (tool.execution !== 'server') {
    return {
      ok: false,
      name: toolName,
      reason: `工具 ${toolName} 仅在客户端执行（execution=${tool.execution}），不能在服务端批量事务中运行`,
    }
  }

  if (!toolAvailableInProfile(tool, capabilities)) {
    return {
      ok: false,
      name: toolName,
      reason: `工具 ${toolName} 不属于当前 profile 的可用能力范围`,
    }
  }

  if (tool.impact !== 'reversible') {
    return {
      ok: false,
      name: toolName,
      reason: `工具 ${toolName} 影响面为 ${tool.impact}，批量事务仅允许可撤销文档写工具（impact: reversible）`,
    }
  }

  return { ok: true, tool, name: toolName }
}

/**
 * 构造供 `@building-in-one/bio-plugin-python-sandbox` 使用的工作台批量写操作事务执行器。
 */
export function createWorkbenchPythonBatchExecutor(
  deps: WorkbenchPythonBatchDeps,
): PythonBatchExecutor {
  const callIdPrefix = deps.callIdPrefix?.trim() || 'python-batch'
  let batchSeq = 0
  let executionQueue: Promise<void> = Promise.resolve()

  const runExclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = executionQueue.then(task, task)
    executionQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  return ({ ops, label }): Promise<PythonBatchApplyResult> =>
    runExclusive(async () => {
    // ── Step 1: 空批量 / 数量 / 形状校验 ─────────────────────────────
    if (!Array.isArray(ops)) {
      return invalidInputResult([], 'ops 必须是数组。')
    }

    if (ops.length === 0) {
      return invalidInputResult(
        [],
        '批量脚本未发出任何写操作（bio.emit() 调用次数为 0）；若仅做只读计算或统计，请改用 python.run_analysis。',
      )
    }

    if (ops.length > SANDBOX_LIMITS.maxBatchOps) {
      return invalidInputResult(
        ops,
        `批量写操作数量超过上限（${ops.length} > ${SANDBOX_LIMITS.maxBatchOps}）。`,
      )
    }

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i] as unknown
      if (!isPlainRecord(op)) {
        return invalidInputResult(ops, `第 ${i} 条批量操作必须是对象。`, i)
      }
      if (typeof op['tool'] !== 'string' || op['tool'].trim() === '') {
        return invalidInputResult(ops, `第 ${i} 条批量操作缺少有效的 tool 字符串。`, i)
      }
      if (!isPlainRecord(op['args'])) {
        return invalidInputResult(
          ops,
          `第 ${i} 条批量操作（${op['tool'].trim()}）的 args 必须是普通 JSON 对象。`,
          i,
        )
      }
    }

    // ── Step 2: 预执行全量策略审查（All-or-Nothing，零写入） ─────────
    const capabilities = deps.capabilities()
    const toolMap = new Map<string, ToolDescriptor>()
    for (const tool of deps.tools()) {
      toolMap.set(tool.name, tool)
    }

    const rejectedOps: PythonBatchOpRejection[] = []
    const resolvedOps: { readonly tool: ToolDescriptor; readonly name: string; readonly args: Record<string, unknown> }[] = []

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]!
      const check = evaluateOpPolicy(op, toolMap, capabilities)
      if (!check.ok) {
        rejectedOps.push({
          index: i,
          tool: check.name,
          reason: check.reason,
        })
      } else {
        resolvedOps.push({
          tool: check.tool,
          name: check.name,
          args: op.args,
        })
      }
    }

    if (rejectedOps.length > 0) {
      const first = rejectedOps[0]!
      const summary = rejectedOps.map((r) => `[${r.index}] ${r.tool}: ${r.reason}`).join('；')
      return {
        ok: false,
        appliedCount: 0,
        recorded: false,
        canUndo: false,
        ops,
        rejectedOps,
        error: {
          code: 'policy-rejected',
          message: `批量写操作策略校验未通过（共 ${rejectedOps.length} 条违规，已全部拒绝，零写入）：${summary}`,
          failedAtIndex: first.index,
          tool: first.tool,
        },
      }
    }

    // ── Step 3: 运行时守卫 ──────────────────────────────────────────
    const analysis = deps.analysis()
    if (analysis === undefined) {
      return batchFailedResult(ops, '结构工作台未装配，无法执行批量写操作。')
    }

    if (deps.isSolving() || analysis.solving === true) {
      return batchFailedResult(ops, '结构求解正在进行中，无法执行批量写操作。')
    }

    const session = deps.session()
    if (session === undefined) {
      return batchFailedResult(ops, '文档会话未就绪，无法执行批量写操作。')
    }

    if (session.locked || analysis.locked === true) {
      return batchFailedResult(ops, '模型已锁定，解锁后才能执行批量写操作。')
    }

    try {
      const doc = analysis.document()
      if (doc === null || typeof doc !== 'object') {
        return batchFailedResult(ops, '当前没有可编辑的结构文档。')
      }
    } catch (error) {
      return batchFailedResult(ops, `当前没有打开的结构文档：${messageOf(error)}`)
    }

    // ── Step 4: 原子事务执行（单步撤销 + 失败整批回滚） ──────────────
    const currentBatchId = ++batchSeq
    const txLabel = typeof label === 'string' && label.trim() !== '' ? label.trim() : DEFAULT_BATCH_LABEL
    let failure: { readonly index: number; readonly tool: string; readonly message: string } | undefined

    try {
      const runTransaction = () =>
        session.runBatchTransaction(analysis, txLabel, async () => {
          for (let i = 0; i < resolvedOps.length; i += 1) {
            const item = resolvedOps[i]!
            try {
              const outcome = await runTool(item.tool, item.args, {
                callId: `${callIdPrefix}-${currentBatchId}-${i}`,
                caller: 'agent',
                confirmed: true,
              })
              if (!outcome.ok) {
                const issuesText =
                  outcome.issues && outcome.issues.length > 0
                    ? `（${outcome.issues.join('；')}）`
                    : ''
                failure = {
                  index: i,
                  tool: item.name,
                  message: `${outcome.error}${issuesText}`,
                }
                return false
              }
            } catch (error) {
              failure = {
                index: i,
                tool: item.name,
                message: messageOf(error),
              }
              return false
            }
          }
          return true
        })
      // 一条命令仍然只记一步撤销（runBatchTransaction 的职责）；这里再把内部
      // 每一条 `analysis.edit()` 的校验/事件合并成一次。否则 200 条工具调用
      // 会产生 200 次 document-changed + 视口重拉 /api/state。
      const tx =
        typeof analysis.runEditBatch === 'function'
          ? await analysis.runEditBatch(runTransaction)
          : await runTransaction()

      if (failure !== undefined) {
        return batchFailedResult(ops, failure.message, {
          rolledBack: true,
          failedAtIndex: failure.index,
          tool: failure.tool,
        })
      }

      return {
        ok: true,
        appliedCount: ops.length,
        recorded: tx.recorded,
        canUndo: tx.canUndo,
        ops,
      }
    } catch (error) {
      return batchFailedResult(ops, `批量事务执行失败：${messageOf(error)}`, {
        rolledBack: false,
      })
    }
    })
}
