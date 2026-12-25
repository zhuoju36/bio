/**
 * `/api/tools/call` 的**求解工具分支**（B-12① 审计修订）。
 *
 * 把 HTTP 路由里的判定抽成可测函数：
 *
 *  - 开关默认关闭：不由本分支处理（`resolveToolCall` 已先返回 403
 *    `tool-solve-user-only`）；开关打开后才进入；
 *  - 参数先按工具 schema 校验：非法参数不启动后端，交给正常 runTool 走参数错误；
 *  - 求解进行中：统一 409 `solve-in-progress`（与 `/api/solve` 同口径）；
 *  - `struct.run`：走 `runSolveToolViaBackend`（prepare → 后端 → adopt → 落盘），
 *    再用后端返回的 run 让 `struct.run` 工具体生成摘要（不重算）；
 *  - `struct.run_staged`：并发守卫后沿用正常工具执行（与 `/api/solve/staged`
 *    一样是主线程阶段求解）。
 */

import { runTool, validateArgs } from '@building-in-one/bio-core'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { ParamShape, ToolDescriptor } from '@building-in-one/bio-core'
import type { AnalysisRun, StructAnalysisService } from '@building-in-one/bio-plugin-struct-workbench'

import type { PreparedSolveRequest } from './solve.ts'
import type { SolveBackendJob } from './solve-backend.ts'
import { solveInProgressBody } from './solve-in-progress.ts'
import { runSolveToolViaBackend } from './solve-tool-backend.ts'
import { toGatewayResponse } from './tool-gateway.ts'

/** 一次求解工具调用的输入（HTTP 层与测试共用）。 */
export interface AgentSolveToolCall {
  readonly allowAgentSolve: boolean
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly parameters: ParamShape
  readonly service: StructAnalysisService
  /** 当前是否有求解在途（solveBackend.isRunning() || service.solving）。 */
  readonly isSolving: () => boolean
  readonly prepare: (
    document: ProjectDocumentV8,
    caseName: string | undefined,
  ) => PreparedSolveRequest
  readonly start: (prepared: PreparedSolveRequest) => SolveBackendJob
  readonly persist: (run: AnalysisRun) => Promise<unknown>
  readonly onJob?: (job: SolveBackendJob) => void
  readonly onRun?: (run: AnalysisRun) => void
  /** 用预计算 run 构造 `struct.run` 工具体（摘要由它生成，支持按需异步加载插件模块）。 */
  readonly solveToolDescriptor: (
    run: AnalysisRun,
    service: StructAnalysisService,
  ) => ToolDescriptor | undefined | Promise<ToolDescriptor | undefined>
  readonly callId: string
}

/** 分支结果：`handled:false` = 继续走普通工具执行。 */
export interface AgentSolveToolResult {
  readonly handled: boolean
  readonly status?: 200 | 409
  readonly body?: unknown
}

/**
 * 处理一次可能属于求解工具的 `/api/tools/call`。
 *
 * `handled:true` 时调用方直接 `json(response, status, body)`；
 * `handled:false` 时继续用正常 `runTool(resolved.tool, ...)` 执行。
 */
export async function handleAgentSolveToolCall(
  call: AgentSolveToolCall,
): Promise<AgentSolveToolResult> {
  const isRun = call.name === 'struct.run'
  const isStaged = call.name === 'struct.run_staged'
  if (!call.allowAgentSolve || (!isRun && !isStaged)) return { handled: false }
  // 非法参数不启动昂贵后端：交给正常 runTool 返回参数错误（工具领域失败）。
  if (!validateArgs(call.parameters, call.args).ok) return { handled: false }
  if (call.isSolving()) {
    return { handled: true, status: 409, body: solveInProgressBody('求解') }
  }
  if (isStaged) return { handled: false }

  const outcome = await runSolveToolViaBackend(
    {
      service: call.service,
      prepare: call.prepare,
      start: call.start,
      persist: call.persist,
      ...(call.onJob === undefined ? {} : { onJob: call.onJob }),
      ...(call.onRun === undefined ? {} : { onRun: call.onRun }),
    },
    call.args,
  )
  if (!outcome.ok) {
    return {
      handled: true,
      status: 200,
      body: toGatewayResponse(call.name, { ok: false, error: outcome.message }),
    }
  }
  const descriptor = await call.solveToolDescriptor(outcome.run, call.service)
  if (descriptor === undefined) {
    return {
      handled: true,
      status: 200,
      body: toGatewayResponse(call.name, {
        ok: false,
        error:
          'struct.run 工具描述缺失：当前工具表与宿主不一致，无法生成求解结果摘要。' +
          '请确认已装配 @building-in-one/bio-plugin-struct-tools。',
      }),
    }
  }
  const toolOutcome = await runTool(descriptor, call.args, {
    callId: call.callId,
    caller: 'agent',
    confirmed: false,
  })
  return {
    handled: true,
    status: 200,
    body: toGatewayResponse(call.name, toolOutcome),
  }
}

/** 最小响应接口（Node ServerResponse 与测试替身都满足）。 */
export interface CloseAwareResponse {
  on(event: 'close', listener: () => void): unknown
  readonly writableEnded: boolean
}

/**
 * 客户端在工具求解结束前关闭连接 → 取消后台 job。
 *
 * 与 `/api/solve` 的 `response.on('close')` 同一做法；正常响应已结束时不取消。
 */
export function cancelSolveJobOnResponseClose(
  response: CloseAwareResponse,
  job: SolveBackendJob,
  reason: string,
): void {
  response.on('close', () => {
    if (response.writableEnded) return
    void job.cancel(reason)
  })
}
