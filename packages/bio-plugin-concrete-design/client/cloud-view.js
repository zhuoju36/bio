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
export function switchToCloudView(api, providerId) {
  try {
    if (api?.structResultView?.open?.(providerId) === true) {
      notifyShort(api, '已切换三维 D/C 云图')
      return true
    }
  } catch (error) {
    // 跨插件 API 是增强通道：坏掉时如实回退对话框，不让按钮失败。
    console.warn('[bio-plugin-concrete-design] 切换三维 D/C 云图失败，回退结果对话框', error)
  }
  return false
}

/** 短回执：优先平台统一 toast，旧宿主退回 notify（与基础插件同一口径）。 */
export function notifyShort(api, message) {
  const toast = api?.ui?.toast
  if (typeof toast === 'function' && toast(message) === true) return
  api?.notify?.(message)
}
