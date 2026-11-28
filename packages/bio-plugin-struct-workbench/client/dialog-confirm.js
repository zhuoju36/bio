/**
 * 统一的"问一句 / 要一行输入"能力（P155）。
 *
 * ## 为什么需要这一层
 *
 * P155 之前，破坏性确认散落在十几个文件里，每个文件各自写一份
 * `typeof globalThis.confirm === 'function' ? ... : 允许` 的兜底：
 *
 *   - 原生 `confirm/prompt` 是**浏览器 chrome**（浅色、系统字体），在深色
 *     工作台里像另一个程序；按钮顺序随操作系统变；
 *   - 阻塞渲染线程，求解/预览日志会被一个确认框卡住；
 *   - 无法给"删除"用红色主操作，也无法把后果写成第二行；
 *   - Node 里没有 `confirm`，于是每个文件都"问不了就当允许"，破坏性操作的
 *     安全性随宿主环境漂移。
 *
 * 现在统一走 `api.ui.confirm/prompt`（宿主在 facade 上注入 bio-ui 的
 * `confirmDialog/promptDialog`）。**不再退回浏览器原生弹窗**——找不到能力时
 * 由调用方决定：破坏性操作**拒绝执行并报错**（见 {@link requireConfirm}），
 * 关闭守卫**明确告知后放行**（不拿"问不了"当成"用户同意"）。
 *
 * ## 注入优先级
 *
 * 1. 显式注入的函数（测试、嵌入式宿主、库调用方）——可以是同步 `boolean`，
 *    也可以是 `Promise<boolean>`；
 * 2. 宿主 facade `api.ui.confirm` / `api.ui.prompt`；
 * 3. 都没有 → `undefined`（调用方必须显式处理，不许静默用原生）。
 *
 * 返回值统一按 Promise 消费（`await` 同步布尔也成立），调用方不需要知道
 * 具体是哪种实现。
 */

import { t } from './i18n.js'

/** 确认框的可选装饰：标题、后果说明、危险语气、主按钮文案。 */
const confirmOptions = (options) => {
  const out = { title: t('workbench.dialog.confirm-title') }
  if (options === null || typeof options !== 'object') return out
  if (typeof options.title === 'string' && options.title !== '') out.title = options.title
  if (typeof options.detail === 'string' && options.detail !== '') out.detail = options.detail
  if (typeof options.confirmLabel === 'string' && options.confirmLabel !== '') {
    out.confirmLabel = options.confirmLabel
  }
  if (options.tone === 'danger') out.tone = 'danger'
  return out
}

/**
 * 解析确认能力。
 *
 * 兼容旧的单参数写法 `resolveConfirm(fn)`（P155 之前的调用点/测试注入），
 * 也接受 `resolveConfirm(api, fn)`。
 *
 * @param {unknown} apiOrInjected 宿主 facade，或直接注入的确认函数
 * @param {((message: string, options?: object) => boolean | Promise<boolean>) | undefined} [injected]
 * @returns {((message: string, options?: object) => boolean | Promise<boolean>) | undefined}
 */
export function resolveConfirm(apiOrInjected, injected) {
  const direct = typeof apiOrInjected === 'function' ? apiOrInjected : injected
  if (typeof direct === 'function') return direct
  const api = typeof apiOrInjected === 'function' ? undefined : apiOrInjected
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.confirm === 'function') {
    return (message, options) => ui.confirm({ message, ...confirmOptions(options) })
  }
  // 兼容旧的宿主注入（同步布尔）：`api.confirm(message)`。P155 之前各插件就是这样
  // 拿确认的；保留它让嵌入式宿主不必立刻升级，但**不**退回浏览器原生。
  if (api !== null && typeof api === 'object' && typeof api.confirm === 'function') {
    return (message) => api.confirm(message)
  }
  return undefined
}

/**
 * 解析输入能力；返回 `Promise<string | null>`（`null` = 取消）。
 *
 * @param {unknown} apiOrInjected 宿主 facade，或直接注入的输入函数
 * @param {((options: object) => string | null | Promise<string | null>) | undefined} [injected]
 */
export function resolvePrompt(apiOrInjected, injected) {
  const direct = typeof apiOrInjected === 'function' ? apiOrInjected : injected
  if (typeof direct === 'function') return direct
  const api = typeof apiOrInjected === 'function' ? undefined : apiOrInjected
  const ui = api !== null && typeof api === 'object' ? api.ui : undefined
  if (ui !== null && typeof ui === 'object' && typeof ui.prompt === 'function') {
    return (options) => ui.prompt(options)
  }
  // 旧的宿主注入 `api.prompt(message, initial)` → 包成同一个选项对象口径。
  if (api !== null && typeof api === 'object' && typeof api.prompt === 'function') {
    return async (options) =>
      api.prompt(options?.message ?? options?.label ?? '', options?.value ?? '')
  }
  return undefined
}

/**
 * 破坏性操作的确认：拿不到确认能力时**拒绝执行并报错**。
 *
 * 为什么不"问不了就允许"：删除材料/截面/荷载样式是文档级不可逆改动
 * （撤销栈可用，但用户并不知道自己要删什么）。宿主没有确认能力是部署
 * 缺陷，应该显式报出来，而不是把对象删掉。
 *
 * @returns {Promise<boolean>} 用户是否同意（没有能力时恒为 false）
 */
export async function requireConfirm(api, injected, message, options) {
  const confirm = resolveConfirm(api, injected)
  if (confirm === undefined) {
    api?.notify?.(t('workbench.dialog.no-confirm'), 'error')
    return false
  }
  try {
    return (await confirm(message, options)) === true
  } catch {
    // 确认框自己坏了（宿主实现缺陷）时**不删**：删除不可逆，宁可这次没删。
    return false
  }
}

/**
 * 关闭守卫的确认：拿不到确认能力时**放行**。
 *
 * 与 {@link requireConfirm} 相反的安全方向：关窗不应该因为宿主缺能力而
 * 变得不可用（那会把用户困在窗口里）。但会把"丢失修改"的风险明确说一次。
 */
export async function confirmClose(api, injected, message, options) {
  const confirm = resolveConfirm(api, injected)
  if (confirm === undefined) {
    api?.notify?.(t('workbench.dialog.no-confirm-close'), 'error')
    return true
  }
  try {
    return (await confirm(message, options)) === true
  } catch {
    // 问不了不该把窗口锁死：报告后按"允许关闭"处理（与平台 closeRecord 同口径）。
    return true
  }
}
