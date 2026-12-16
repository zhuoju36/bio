/**
 * 点画提示的**路由**：把"在画什么/下一步/长度"写到画布底部坐标读数右侧的
 * 建模提示条（`.bio-vhint`）里；命令/错误/成功回执仍走底部行的另一个实例
 * `.bio-vprompt`。
 *
 * ## 为什么单独一个模块
 *
 * `viewport.js` 依赖 three.js，Node 里实例化不了；路由若埋在 `updateDrawPrompt`
 * 闭包里，测试只能靠"读源码"猜行为。这里把它收成一个纯函数（只调用传入的
 * prompt 实例的 `idle / command / error`，不碰 DOM），单测就能用两个记录型
 * 假提示条断言"点画进底部、顶部保持 idle、退出回 idle"。
 *
 * ## 命令 HUD 为什么还要传进来
 *
 * 点画成功回执（`notifyDraw`）仍然走命令 HUD 1.8s。它显示期间，后续
 * pointermove 不应该把底部提示条重写成"下一步"——两者是不同通道，但同一时刻
 * 用户眼里只该有一条"操作指引"。判断依据仍是**顶部**提示条的 command 态；
 * 底部提示条自己永远是 command，拿它判会永远跳过。
 *
 * ## 退出点画要先于回执判断
 *
 * 若先判"回执还在就跳过"，用户在成功回执的 1.8s 内按 Esc 退出点画，底部提示条
 * 就会停在最后一句（再无 render 来清它）。所以 `mode === null` 必须**优先**
 * 收起底部提示条：退出是确定的，回执只是顶部的事。
 *
 * @typedef {{ state?: string, idle: Function, command: Function, error: Function }} PromptLike
 */

import { drawPrompt } from './draw.js'

/**
 * 把当前点画状态同步到底部提示条。
 *
 * @param {{
 *   state?: object|null,
 *   top?: PromptLike|null,
 *   bottom: PromptLike,
 *   noticeTimer?: number,
 *   cancel?: Function,
 * }} options
 *   `state` 是 `draw.js` 的状态快照；`top` 是命令 HUD 实例（只读其 `state`）；
 *   `bottom` 是底部建模提示条实例；`noticeTimer` 非 0 表示成功回执仍在显示。
 * @returns {'idle'|'skipped'|'command'|'error'|'none'} 本次落点（供测试/调试）
 */
export function syncDrawPrompt({ state, top = null, bottom, noticeTimer = 0, cancel } = {}) {
  if (bottom === null || typeof bottom !== 'object' || typeof bottom.idle !== 'function') {
    throw new Error('syncDrawPrompt requires a bottom prompt instance (idle/command/error)')
  }

  // 退出点画：无论顶部回执是否还在，底部都必须收起来（见文件头）。
  if (state === null || typeof state !== 'object' || state.mode === null) {
    bottom.idle()
    return 'idle'
  }

  // 点画成功回执还在顶部显示：本轮 pointermove 不抢它，保留底部上一条提示。
  if (noticeTimer !== 0 && top !== null && top.state === 'command') return 'skipped'

  const spec = drawPrompt(state)
  if (spec === undefined) return 'none'

  if (state.error !== null) {
    bottom.error(state.error, { cancel })
    return 'error'
  }
  bottom.command(spec.message, { hint: spec.hint, cancel })
  return 'command'
}
