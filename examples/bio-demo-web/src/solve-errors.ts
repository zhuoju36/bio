/**
 * 求解失败的**稳定机器可读错误码**（B-12②）。
 *
 * 求解链路里很多失败以普通 `Error` / `solve-failed` 返回，脚本只能看到一句
 * 中文消息。HTTP 层在这里做一次**只读分类**：不改变消息、不吞失败，只补一个
 * 稳定的 `error.code`，让调用方能区分"工况名写错了"（`case-not-found`）、
 * "模型本身不自洽"（`analysis-model-invalid`）、"模态没收敛"
 * （`modal-not-converged`）与"sidecar 超时"（`sidecar-timeout`）。
 *
 * 分类只依据**原文模式**，不猜测原因：匹配不到就退回 `solve-failed`，
 * 与旧行为一致。真正的机器码仍应由产生错误的一方给出（求解器 / worker），
 * 这里只补宿主层能可靠识别的几类常见失败。
 */

import { SolveBackendError } from './solve-backend.ts'

/** 宿主层能细分出的求解错误码。 */
export type SolveFailureCode =
  | 'solve-failed'
  | 'case-not-found'
  | 'analysis-model-invalid'
  | 'modal-not-converged'
  | 'sidecar-timeout'
  | 'solve-timeout'
  | 'solve-cancelled'
  | 'document-invalid'
  | string

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return ''
  }
}

/** 从消息里识别宿主已知的常见失败；识别不到返回 `undefined`。 */
export function classifySolveFailureMessage(message: string): string | undefined {
  if (/不存在，无法只解该工况|工况不存在[:：]/.test(message)) return 'case-not-found'
  if (/分析模型不自洽|派生出的分析模型不自洽|IR 不自洽/.test(message)) {
    return 'analysis-model-invalid'
  }
  if (/模态特征值迭代未收敛|模态[^。]*未收敛/.test(message)) return 'modal-not-converged'
  if (/sidecar\s*请求超时|请求超时（\s*\d+\s*ms[^）]*）|sidecar[^。]*超时/i.test(message)) {
    return 'sidecar-timeout'
  }
  return undefined
}

/**
 * 一次求解失败 → 稳定错误码。
 *
 * 后端已经带稳定码时保留它（只把笼统的 `solve-failed` 按消息细分）；
 * 普通 `Error`（参数校验 / 打开文档失败等）也按消息识别，认不出就退
 * `solve-failed`。
 */
export function solveFailureCode(error: unknown): SolveFailureCode {
  const message = messageOf(error)
  if (error instanceof SolveBackendError) {
    if (error.code !== 'solve-failed') return error.code
    return classifySolveFailureMessage(message) ?? 'solve-failed'
  }
  return classifySolveFailureMessage(message) ?? 'solve-failed'
}
