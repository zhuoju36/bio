/**
 * **在飞去重**（in-flight coalescing）：同一个 key 的并发构建只做一次。
 *
 * ## 为什么需要
 *
 * 打开一个工作区时，同一个 `/api/state?workspace=space-truss` 会被拉两次：
 * 宿主（`public/struct-workspace-open.js` 读 `projectDocument` 交给工作台）与
 * 视口（客户端 store 的 `openWorkspace` / `refreshGeometry`）各一次。每次都是
 * 一次完整构建——夹具装配 + 派生 + 9800 行构件表（p69 实测单次 3.4 s、3.3 MB）。
 * 并发窗口内两次读取的是**同一个 URL、同一份数据**，共享一份结果没有任何语义
 * 差异。
 *
 * ## 为什么不是 TTL 缓存
 *
 * 编辑（点画、生成、撤销）之后几何会变：任何"保留几百毫秒"的缓存都可能让
 * 用户看到旧几何。这里只在**请求尚未完成**时共享；构建一完成条目立即删除，
 * 下一次请求一定重新构建。串行两次 = 构建两次（有测试钉住）。
 *
 * ## 为什么把构建推迟一个很短的窗口，而不是立刻开算
 *
 * 构建是同步的（这里 1–3 s）。如果 handler 一进来就开算，事件循环会被独占：
 * 第二个请求的报文哪怕只晚到 1 ms，它的 handler 也要等第一次构建算完才被
 * 调度——那时条目已经删除，两次请求仍然各构建一次。**光靠
 * `setImmediate` 不够**（实测：两个"同时"发出的请求仍然构建两次），必须让
 * 事件循环在构建前空转一个很短的窗口（{@link DEFAULT_COALESCE_WINDOW_MS}
 * ≈ 25 ms），把同一批请求都收进来。
 *
 * 这不是缓存：窗口内没有保留任何**已完成的**结果，构建仍然读取执行那一刻的
 * 最新文档；真正的串行请求（间隔远大于窗口）一定各构建一次。窗口只在
 * "请求已到达、还没开始算"之间起作用，因此不会让编辑后看到旧几何。
 *
 * `build` 抛错时所有等待者收到同一个错误，条目同样删除。
 */

/**
 * 默认合并窗口（毫秒）。
 *
 * 25 ms 是"让事件循环转一圈、收下同一批 HTTP 请求"的量级：同一次打开里
 * 先后发出的请求间隔远小于它，而用户操作/串行请求的间隔远大于它。窗口内
 * 不保留结果，只推迟构建起点，因此不引入"旧几何"风险。
 */
export const DEFAULT_COALESCE_WINDOW_MS = 25

/** 推迟构建执行（默认短延时；测试可注入受控实现）。 */
export type Defer = (run: () => void) => void

/**
 * 造一个按 key 去重的构建器：`run(key)` 返回该 key 当前进行中的 Promise。
 *
 * @param build 同步构建函数；同一 key 的并发调用只会执行一次。
 * @param defer 推迟构建的调度器（默认 `setTimeout(…, DEFAULT_COALESCE_WINDOW_MS)`）。
 * @returns `run(key)`：并发调用共享同一个 Promise；完成/失败后条目删除。
 */
export function createInFlight<R>(
  build: (key: string) => R,
  defer: Defer = (run) => void setTimeout(run, DEFAULT_COALESCE_WINDOW_MS),
): (key: string) => Promise<R> {
  /** key → 进行中的构建。完成或失败后删除，**不保留结果**。 */
  const pending = new Map<string, Promise<R>>()

  return function run(key: string): Promise<R> {
    const existing = pending.get(key)
    if (existing !== undefined) return existing

    const promise = new Promise<R>((resolve, reject) => {
      defer(() => {
        try {
          resolve(build(key))
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        } finally {
          // 只删自己这一条：万一构建期间有人同步重入又拿到/换掉了条目，别误删。
          if (pending.get(key) === promise) pending.delete(key)
        }
      })
    })
    pending.set(key, promise)
    return promise
  }
}
