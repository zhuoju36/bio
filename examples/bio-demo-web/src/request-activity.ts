/**
 * `/api/*` 进行中请求计数（profile 切换与 Bundle/插件写操作的 409 保护）。
 *
 * 两个口径必须分开：
 * - **所有请求**：profile 切换前要求没有请求在跑（避免切到一半还有旧请求访问旧运行时）；
 * - **写请求**（非 GET/HEAD/OPTIONS）：Bundle/插件安装、更新、卸载、开关只关心
 *   是否还有其它写操作在跑。只读 GET 不应把设置页刚打开时的能力探测算成
 *   "求解或后台任务" —— 例如 `/api/solid/status` 首次调用会初始化 OCCT wasm
 *   （约 2 s），此时用户点「安装」会被误报 409 system-busy。
 *
 * 计数对 begin 返回的 end 是幂等的：handler 的 finally 一定调用且只调用一次，
 * 额外的调用不会把计数减成负数。
 */

/** 只有非只读方法才视为会改变服务端状态的请求。 */
export function isMutationMethod(method: string | undefined): boolean {
  const normalized = (method ?? 'GET').toUpperCase()
  return normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS'
}

export interface RequestActivityTracker {
  /** 当前被跟踪的请求数（含只读）。 */
  readonly activeRequests: number
  /** 当前被跟踪的写请求数。 */
  readonly activeMutations: number
  /** 登记一个请求，返回应在其结束时调用的幂等释放函数。 */
  begin(method: string | undefined): () => void
  hasActiveRequests(): boolean
  hasActiveMutations(): boolean
}

export function createRequestActivityTracker(): RequestActivityTracker {
  let activeRequests = 0
  let activeMutations = 0
  return {
    get activeRequests() {
      return activeRequests
    },
    get activeMutations() {
      return activeMutations
    },
    begin(method: string | undefined): () => void {
      activeRequests += 1
      const mutation = isMutationMethod(method)
      if (mutation) activeMutations += 1
      let ended = false
      return () => {
        if (ended) return
        ended = true
        activeRequests -= 1
        if (mutation) activeMutations -= 1
      }
    },
    hasActiveRequests: () => activeRequests > 0,
    hasActiveMutations: () => activeMutations > 0,
  }
}
