/**
 * 体块插件的**界面状态**（ADR-0066 M1）。
 *
 * 面板、命令与场景 provider 共享这一份状态；文档语义本身不在这里缓存
 * （唯一事实来源是 `document-store.js` 的会话快照），这里只放"界面需要、但
 * 不属于文档"的字段：
 *
 * ```text
 * 面板输入 ──documentStore.setXxx──> 文档
 *    │                                   │
 *    └──── state.set({status, ...}) ─────┘
 *                │
 *                ├──> 「体块」功能区命令的勾选/标题
 *                └──> 面板摘要与叠加层提示
 * ```
 *
 * 纯 JS：不碰 DOM、不 import three、不发请求。
 */

import { t } from './i18n.js'
/** 面板三段（命令用它把用户带到对应段）。 */
export const MASS_SECTIONS = Object.freeze({
  levels: 'levels',
  buildings: 'buildings',
  grids: 'grids',
})

/**
 * 创建状态容器。
 *
 * @param {Record<string, unknown>} [initial]
 */
export function createMassState(initial = {}) {
  /** @type {Record<string, unknown>} */
  let current = {
    /** 命令打开面板时希望用户看到的分段；null = 没有命令目标。 */
    activeSection: null,
    /** 一条可读的操作结果/错误（面板顶部状态行）。 */
    status: null,
    /** 是否有写操作在跑（禁用按钮，避免重复点击）。 */
    busy: false,
    /** 当前场景网格里的 bodyId 列表（来自 `viewport.sceneMesh()`）。 */
    sceneBodies: [],
    /** 场景网格读不到 / 场景里没有体块时的可读原因（null = 正常）。 */
    sceneBodiesNote: null,
    /** 面板当前选中的 bodyId（界面状态，不持久化）。 */
    selectedBodyId: null,
    /** 叠加层（`mass-overlay.js`）写入的提示：空网格 / 无语义 / 性能闸值。 */
    overlayNote: null,
    /** 叠加层最近一次统计（面板摘要可读）。 */
    overlayStats: null,
    ...initial,
  }
  /** @type {Set<(state: Record<string, unknown>) => void>} */
  const listeners = new Set()

  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(current)
      } catch (error) {
        console.error('[bio-plugin-arch-mass] 界面状态订阅方抛错：', error)
      }
    }
  }

  return {
    get() {
      return current
    },

    /**
     * 浅合并补丁；返回是否真的变了（没变不通知）。
     *
     * @param {Record<string, unknown>} patch
     * @returns {boolean}
     */
    set(patch) {
      if (patch === null || typeof patch !== 'object') {
        throw new TypeError(t('archmass.state-set-patch-needs-an-object'))
      }
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (Object.is(current[key], patch[key])) continue
        next[key] = patch[key]
        changed = true
      }
      if (!changed) return false
      current = next
      emit()
      return true
    },

    /** 订阅状态；返回退订。 */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError(t('archmass.state-subscribe-listener-needs-a-function'))
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    /** 清空订阅（插件卸载时调用）。 */
    dispose() {
      listeners.clear()
    },
  }
}
