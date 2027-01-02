/**
 * 「D/C 云图」按钮的动作：优先切到**三维结果云图**（P331）。
 *
 * 为什么单独成模块：这是"专业插件 → 基础插件公开 API"的唯一接触面，既要
 * 覆盖旧宿主（没有 `api.structResultView`）时的**对话框回退**，也要保证
 * 跨插件调用抛错时不把按钮弄挂。把它从 Ribbon 注册代码里拆出来，就能在
 * `node --test` 里直接钉住这四条分支，而不必起浏览器。
 *
 * 依赖方向：本文件只读 facade 上的公开键，不 import 基础 store/视口；基础包
 * 也不 import 本插件。旧宿主没有键 → 返回 false，调用方打开原来的宽对话框。
 *
 * @param {object} api 宿主 facade
 * @param {string} providerId 本插件注册在基础注册表里的 provider id
 * @returns {boolean} 是否已切到三维结果云图（false = 调用方应回退对话框）
 */
import { t } from './i18n.js'
export function switchToCloudView(api, providerId) {
  try {
    if (api?.structResultView?.open?.(providerId) === true) {
      notifyShort(api, t('concrete.ui.switched-to-the-3d-d-c-cloud-map'))
      return true
    }
  } catch (error) {
    // 跨插件 API 是增强通道：坏掉时如实回退对话框，不让按钮失败。
    console.warn('[bio-plugin-concrete-design] 切换三维 D/C 云图失败，回退结果对话框', error)
  }
  return false
}

/**
 * 等 provider 的异步数据刷新到"当前求解上下文可用"（P333）。
 *
 * 运行验算完成后 `bio:concrete-changed` 会触发 provider 重新拉 state；如果立刻
 * `open`，视口可能先看到旧/空 payload，闪一条"暂无结果"。这里轮询基础包
 * 公开的 `ready(providerId)`（provider 自己判定数据是否匹配当前求解），
 * 最多等 `timeoutMs`；超时或旧宿主没有该能力时返回 false，调用方仍按原逻辑
 * 尝试 `open`（失败再回退提示）。
 *
 * @param {object} api 宿主 facade
 * @param {string} providerId provider id
 * @param {{timeoutMs?: number, intervalMs?: number}} [options]
 * @returns {Promise<boolean>}
 */
export async function waitForCloudReady(api, providerId, options = {}) {
  const viewApi = api?.structResultView
  if (viewApi === null || typeof viewApi !== 'object' || typeof viewApi.ready !== 'function') return false
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs >= 0 ? options.timeoutMs : 2000
  const intervalMs = typeof options.intervalMs === 'number' && options.intervalMs >= 1 ? options.intervalMs : 25
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    try {
      if (viewApi.ready(providerId) === true) return true
    } catch {
      // ready 是增强通道：坏掉按"未就绪"继续等/超时，不影响后续 open。
    }
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}

/** 短回执：优先平台统一 toast，旧宿主退回 notify（与基础插件同一口径）。 */
export function notifyShort(api, message) {
  const toast = api?.ui?.toast
  if (typeof toast === 'function' && toast(message) === true) return
  api?.notify?.(message)
}
