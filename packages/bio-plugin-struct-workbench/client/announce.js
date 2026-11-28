/**
 * 信息回执的**跨插件通道**（工作台 → 结构视口顶部 toast）。
 *
 * ## 为什么不直接调 `api.notify`
 *
 * 工作台与服务端插件共享的 `api.notify` 落到外壳右下角的 `.bio-toast`：它带
 * 颜色、会堆叠、停留 2.6s，语义上更像"出事了"。而模型锁切换、求解后自动锁
 * 这类回执只是"刚才那一下生效了"——没有下一步、不需要撤销，应该在画布顶部
 * 居中的短回声里出现一次（`.bio-vtoast`，见 `bio-plugin-struct/client/toast.js`）。
 *
 * 视口归 `bio-plugin-struct` 所有，工作台**不能** import 它（两个客户端插件
 * 互不依赖，换 profile 可能只装一个）。所以沿用仓库既有的跨包约定：窗口事件
 * `bio:struct-info`，`detail = { message, handled }`。
 *
 * ## `handled` 是回执，不是客套
 *
 * 与 `bio:struct-show-table-tab` / `bio:struct-result-view` 同一套契约：接收方
 * **真的**把消息显示出来（顶部 toast，或视口没挂载时它自己退回平台通知）才把
 * `detail.handled` 置 true。工作台据此决定要不要退回 `api.notify`——没有结构
 * 插件（cad-only profile）、接收方异常、事件被拦下时，回执不能静默消失。
 *
 * ## Node 测试为什么走 notify
 *
 * 没有 `document` 就没有窗口事件可派发（单测里也没有视口），此时直接把消息
 * 交给注入的 `api.notify`；有 `targetWindow` 替身时仍可断言事件派发与
 * `handled` 契约（`CustomEvent` 在 Node 里同样存在）。
 */

/** 跨插件信息回执事件名（与 `bio-plugin-struct/client/info.js` 逐字一致）。 */
export const STRUCT_INFO_EVENT = 'bio:struct-info'

/**
 * 把一条**非操作性**信息回执交给结构视口的顶部 toast。
 *
 * @param {{notify?: (message: string, kind?: string) => void}|null|undefined} api
 *   宿主 facade；没有接收方时用它退回右下角通知
 * @param {unknown} message 回执文案；空串 / 非字符串直接忽略（不弹空提示）
 * @param {{dispatchEvent?: Function}|null|undefined} [targetWindow]
 *   显式窗口（浏览器 / 单测替身）；省略时仅在存在 `document` 的环境里用全局 window
 * @param {'info'|'warn'|'error'} [tone] 严重程度（P160）；缺省 info，非法值同样按 info
 * @returns {boolean} true = 结构插件已承接（顶部 toast 或它自己的通知兜底）
 */
export function announceInfo(api, message, targetWindow, tone = 'info') {
  if (typeof message !== 'string' || message.trim() === '') return false

  const target =
    targetWindow ??
    (typeof document === 'undefined' ? undefined : globalThis.window)
  if (
    target !== null &&
    target !== undefined &&
    typeof target.dispatchEvent === 'function'
  ) {
    const resolvedTone = tone === 'warn' || tone === 'error' ? tone : 'info'
    const detail = { message, tone: resolvedTone, handled: false }
    try {
      const event =
        typeof CustomEvent === 'function'
          ? new CustomEvent(STRUCT_INFO_EVENT, { detail })
          : new Event(STRUCT_INFO_EVENT)
      // 旧环境没有 CustomEvent：自建 Event 再挂 detail，保持同一条契约。
      if (typeof CustomEvent !== 'function') event.detail = detail
      target.dispatchEvent(event)
      if (detail.handled === true) return true
    } catch (error) {
      // 事件通道失败不能让回执消失：落到下面的 api.notify。
      console.warn('[bio-workbench-client] 广播信息回执事件失败', error)
    }
  }

  const resolvedTone = tone === 'warn' || tone === 'error' ? tone : 'info'
  try {
    api?.notify?.(message, resolvedTone)
  } catch {
    // 提示通道本身不可用（嵌入式宿主 / 单测替身）：回执丢失不算命令失败。
  }
  return false
}
