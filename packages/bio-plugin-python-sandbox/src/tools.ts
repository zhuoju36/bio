/**
 * Python 沙箱的平台工具表（ADR-0016）。
 *
 * M1 暴露只读计算工具 `python.run_analysis`（`impact: 'read'`）：
 * - 不修改文档，无需确认卡；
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
} from './types.ts'

export interface PythonSandboxToolDeps {
  readonly runAnalysis: (input: PythonRunAnalysisInput) => Promise<PythonRunAnalysisOutput>
}

function renderAnalysisOutput(output: PythonRunAnalysisOutput): string {
  if (!output.ok) {
    const code = output.error?.code ?? 'runtime-error'
    const msg = output.error?.message ?? '执行失败'
    const lines = [`Python 沙箱执行失败（${code}，${output.durationMs} ms）：${msg}`]
    if (output.stderr.trim() !== '') {
      lines.push(`stderr:\n${output.stderr.trim()}`)
    }
    return lines.join('\n')
  }

  const lines = [`Python 计算完成（${output.durationMs} ms，来源：python-sandbox）。`]
  if (output.result !== undefined) {
    lines.push(`RESULT: ${JSON.stringify(output.result)}`)
  }
  if (output.stdout.trim() !== '') {
    lines.push(`stdout:\n${output.stdout.trim()}`)
  }
  if (output.truncated === true) {
    lines.push('（提示：stdout/stderr 超过 8 KB 上限，已截断）')
  }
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
    parameters: {
      code: {
        type: 'string',
        required: true,
        description: '待执行的 Python 3 源码（UTF-8，上限 32 KB）。',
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
        },
      },
      render: (_args, value) => [
        { type: 'text', text: renderAnalysisOutput(value as unknown as PythonRunAnalysisOutput) },
      ],
    },
    execute: async (args) => {
      const input: PythonRunAnalysisInput = {
        code: args.code,
        ...(args.context === undefined
          ? {}
          : { context: args.context as readonly PythonContextScope[] }),
        ...(args.packages === undefined
          ? {}
          : { packages: args.packages as readonly PythonAllowedPackage[] }),
        ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
      }
      return deps.runAnalysis(input)
    },
  })
}

export function pythonSandboxTools(deps: PythonSandboxToolDeps): readonly ToolDescriptor[] {
  return [pythonRunAnalysisTool(deps)]
}
