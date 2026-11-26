/**
 * 求解进行中的**统一拒绝口径**（P93）。
 *
 * 编排层已经有并发保护：`run()` / `runStaged()` 同时只允许一次，`edit()` /
 * `open()` / `clearResults()` 在 pending 时抛可操作错误。本模块只回答两件事：
 *
 *  1. 怎么从错误原文认出"这不是请求写错了，而是求解正在进行"；
 *  2. HTTP 层该回什么状态码与错误体。
 *
 * 为什么需要单独一个模块：`edit()` 的抛错会被各编辑端点（构件 / 节点 / 支座 /
 * Link / 荷载 / 定义 / 撤销）先包成各自的 issue 结构，HTTP 层再想区分就只剩
 * 一句中文。把"识别 + 409 口径"收在这里，路由只要调用一次，测试也能直接钉住。
 *
 * 状态码用 409（Conflict）而不是 400/422：请求本身合法，只是当前状态不允许；
 * 求解结束后重试即可。错误码 `solve-in-progress` 是稳定英文标识（不翻译），
 * 文案里说清"等它结束"，**不承诺取消**（服务端当前无法中断求解）。
 */

/** 稳定错误码：脚本 / 桥接按它区分"并发拒绝"与"请求本身不合法"。 */
export const SOLVE_IN_PROGRESS_CODE = 'solve-in-progress'

/**
 * 编排层"正在计算"的错误原文特征。
 *
 * 来源（`StructWorkbench`）：
 *  - `run()` / `runStaged()`：`已有一次计算在进行（已 N ms）：…`；
 *  - `edit()` / `open()` / `clearResults()`：`正在计算（已 N ms），请等它结束`，
 *    或 `…被拒绝：正在计算（已 N ms）…`。
 *
 * 只认这两类**当前真实存在**的原文；改文案时这里必须同步（测试会失败）。
 */
export function isSolveInProgressMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false
  return /已有一次计算在进行/.test(message) || /正在计算（已 \d+ ms/.test(message)
}

/** 错误对象 → 是否"求解进行中"（畸形输入不抛）。 */
export function isSolveInProgressError(error: unknown): boolean {
  if (error instanceof Error) return isSolveInProgressMessage(error.message)
  if (typeof error === 'string') return isSolveInProgressMessage(error)
  const message =
    error !== null && typeof error === 'object'
      ? (error as { message?: unknown }).message
      : undefined
  return isSolveInProgressMessage(message)
}

/** 给用户的 409 文案：说清现在不能做什么、什么时候能重试。 */
export function solveInProgressMessage(action = '此操作'): string {
  return (
    `求解正在进行，暂时不能${action}：服务端同一时刻只允许一次求解，` +
    '运行期间模型必须保持不变。请等求解结束后重试；' +
    '当前不支持中途取消，需要立即停止请刷新页面（服务端会算完本次请求）。'
  )
}

/** 409 响应体（与其它错误同一形状 `{ error: { code, message, field? } }`）。 */
export function solveInProgressBody(action = '此操作'): {
  readonly error: {
    readonly code: string
    readonly message: string
    readonly field: string
  }
} {
  return {
    error: {
      code: SOLVE_IN_PROGRESS_CODE,
      message: solveInProgressMessage(action),
      field: 'document',
    },
  }
}
