/**
 * Python 沙箱的平台工具表（ADR-0016）。
 *
 * - M1 暴露只读计算工具 `python.run_analysis`（`impact: 'read'`）：不修改文档，无需确认卡；
 * - M3 暴露参数化批量建模工具 `python.run_batch_ops`（`impact: 'reversible'`）：通过 `bio.emit()` 收集提案写操作，
 *   经宿主白名单、Undo/Redo 与原子回滚保护后统一落盘；
 * - 始终返回带 `source: 'python-sandbox'` 标记的结构化结果与渲染摘要。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'

import {
  ALLOWED_PACKAGES,
  PYTHON_CONTEXT_SCOPES,
  SANDBOX_LIMITS,
} from './types.ts'
import type {
  PythonAllowedPackage,
  PythonContextScope,
  PythonRunAnalysisInput,
  PythonRunAnalysisOutput,
  PythonRunBatchOpsInput,
  PythonRunBatchOpsOutput,
} from './types.ts'

export interface PythonSandboxToolDeps {
  readonly runAnalysis: (input: PythonRunAnalysisInput) => Promise<PythonRunAnalysisOutput>
  readonly runBatchOps?: (input: PythonRunBatchOpsInput) => Promise<PythonRunBatchOpsOutput>
}

function commonSandboxParameters(codeDescription: string) {
  return {
    code: {
      type: 'string',
      required: true,
      description: codeDescription,
    },
    context: {
      type: 'array',
      items: { type: 'string', enum: PYTHON_CONTEXT_SCOPES },
      description:
        '需要注入到 `bio` 模块的只读上下文范围（summary / document / results / selection），默认 ["summary", "selection"]。',
    },
    packages: {
      type: 'array',
      items: { type: 'string', enum: ALLOWED_PACKAGES },
      description: '需要预加载的白名单科学计算包（目前仅支持 ["numpy"]）。',
    },
    timeoutMs: {
      type: 'number',
      integer: true,
      minimum: SANDBOX_LIMITS.minTimeoutMs,
      maximum: SANDBOX_LIMITS.maxTimeoutMs,
      description: '单次执行超时毫秒数（1000 ~ 60000，默认 15000）。',
    },
  } as const
}

function toCommonRunInput(args: {
  readonly code: string
  readonly context?: readonly string[] | undefined
  readonly packages?: readonly string[] | undefined
  readonly timeoutMs?: number | undefined
}): PythonRunAnalysisInput {
  return {
    code: args.code,
    ...(args.context === undefined
      ? {}
      : { context: args.context as readonly PythonContextScope[] }),
    ...(args.packages === undefined
      ? {}
      : { packages: args.packages as readonly PythonAllowedPackage[] }),
    ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
  }
}

function appendStreamLines(
  lines: string[],
  output: {
    readonly stdout: string
    readonly stderr: string
    readonly truncated?: boolean
  },
  includeStdout: boolean,
): void {
  if (includeStdout && output.stdout.trim() !== '') {
    lines.push(`stdout:\n${output.stdout.trim()}`)
  }
  if (output.stderr.trim() !== '') {
    lines.push(`stderr:\n${output.stderr.trim()}`)
  }
  if (output.truncated === true) {
    lines.push('（提示：stdout/stderr 超过 8 KB 上限，已截断）')
  }
}

function renderAnalysisOutput(output: PythonRunAnalysisOutput): string {
  if (!output.ok) {
    const code = output.error?.code ?? 'runtime-error'
    const msg = output.error?.message ?? '执行失败'
    const lines = [`Python 沙箱执行失败（${code}，${output.durationMs} ms）：${msg}`]
    appendStreamLines(lines, output, false)
    return lines.join('\n')
  }

  const lines = [`Python 计算完成（${output.durationMs} ms，来源：python-sandbox）。`]
  if (output.result !== undefined) {
    lines.push(`RESULT: ${JSON.stringify(output.result)}`)
  }
  appendStreamLines(lines, output, true)
  return lines.join('\n')
}

function renderBatchOpsOutput(output: PythonRunBatchOpsOutput): string {
  const lines: string[] = []
  if (!output.ok) {
    const code = output.error?.code ?? 'batch-failed'
    const msg = output.error?.message ?? '执行失败'
    const at =
      output.error?.failedAtIndex !== undefined
        ? `，第 ${output.error.failedAtIndex} 条${output.error.tool ? ` ${output.error.tool}` : ''}`
        : ''
    lines.push(`Python 批量操作执行失败（${code}${at}，${output.durationMs} ms）：${msg}`)
  } else {
    lines.push(
      `Python 批量操作完成（${output.durationMs} ms，来源：python-sandbox）：已应用 ${output.appliedCount} / ${output.ops.length} 条。`,
    )
  }

  lines.push(
    `状态：appliedCount=${output.appliedCount}，recorded=${output.recorded}，canUndo=${output.canUndo}${output.rolledBack ? '，rolledBack=true' : ''}`,
  )

  if (output.rejectedOps && output.rejectedOps.length > 0) {
    lines.push('被拒绝操作：')
    for (const rejection of output.rejectedOps) {
      lines.push(`- [${rejection.index}] ${rejection.tool}: ${rejection.reason}`)
    }
  }

  if (output.result !== undefined) {
    lines.push(`RESULT: ${JSON.stringify(output.result)}`)
  }
  appendStreamLines(lines, output, true)
  return lines.join('\n')
}

export function pythonRunAnalysisTool(deps: PythonSandboxToolDeps): ToolDescriptor {
  return defineTool({
    name: 'python.run_analysis',
    description:
      '在强隔离 Pyodide WASM Python 沙箱中执行只读数值计算、工程量统计或求解结果后处理。' +
      '脚本可通过 `import bio` 读取只读上下文（`bio.get_document()` / `bio.get_results()` / `bio.get_selection()` / `bio.get_units()`），' +
      '并通过 `bio.set_result(obj)` 或全局变量 `RESULT` 返回 JSON 结果。无本地文件系统与网络权限。',
    impact: 'read',
    execution: 'server',
    parameters: commonSandboxParameters('待执行的 Python 3 源码（UTF-8，上限 32 KB）。'),
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', required: true },
          source: { type: 'string', required: true },
          durationMs: { type: 'number', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
          truncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: renderAnalysisOutput(value as unknown as PythonRunAnalysisOutput) },
      ],
    },
    execute: async (args) => deps.runAnalysis(toCommonRunInput(args)),
  })
}

export function pythonRunBatchOpsTool(deps: PythonSandboxToolDeps): ToolDescriptor {
  return defineTool({
    name: 'python.run_batch_ops',
    description:
      '在强隔离 Pyodide WASM Python 沙箱中执行参数化建模或批量编辑脚本。' +
      '脚本通过 `bio.emit(tool, args)` 生成操作序列（单次上限 200 条），由宿主按白名单校验、事务回滚与 Undo 历史保护统一执行。',
    impact: 'reversible',
    execution: 'server',
    parameters: {
      ...commonSandboxParameters(
        '待执行的 Python 3 批量脚本源码（UTF-8，上限 32 KB），通过 `bio.emit(tool, args)` 提交写操作提案。',
      ),
      label: {
        type: 'string',
        description: '可选：本次批量编辑在撤销历史中的操作标签。',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', required: true },
          source: { type: 'string', required: true },
          durationMs: { type: 'number', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
          truncated: { type: 'boolean' },
          appliedCount: { type: 'number', required: true },
          recorded: { type: 'boolean', required: true },
          canUndo: { type: 'boolean', required: true },
          rolledBack: { type: 'boolean' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: renderBatchOpsOutput(value as unknown as PythonRunBatchOpsOutput) },
      ],
    },
    execute: async (args) => {
      if (deps.runBatchOps === undefined) {
        return {
          ok: false,
          source: 'python-sandbox',
          durationMs: 0,
          stdout: '',
          stderr: '',
          ops: [],
          appliedCount: 0,
          recorded: false,
          canUndo: false,
          error: {
            code: 'batch-unavailable',
            message: '未配置批量写操作执行器，无法运行 python.run_batch_ops。',
          },
        } satisfies PythonRunBatchOpsOutput
      }
      const input: PythonRunBatchOpsInput = {
        ...toCommonRunInput(args),
        ...(args.label === undefined ? {} : { label: args.label }),
      }
      return deps.runBatchOps(input)
    },
  })
}

export function pythonSandboxTools(deps: PythonSandboxToolDeps): readonly ToolDescriptor[] {
  return [pythonRunAnalysisTool(deps), pythonRunBatchOpsTool(deps)]
}
