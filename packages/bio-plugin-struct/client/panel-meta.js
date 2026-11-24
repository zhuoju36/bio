/**
 * 两个面板的注册元数据（id / 槽位 / 分组 / 排序）。
 *
 * 为什么单独一份：描述符里的 `mount` 依赖 three.js 与浏览器 DOM，Node 测试
 * import 不了 `viewport.js`。把**外壳只认的那几个字段**抽出来，测试才能在
 * 无 DOM 下钉住 id/group/order，而不是为了几条断言把 three 也拖进测试。
 *
 * ## 命名空间
 *
 * id 必须是 `bio-plugin-struct.<name>`（见 `bio-ui/src/namespace.ts`）。
 * 旧 id（`struct-viewport` / `struct-members`）不带点，外壳会按兼容规则加
 * `legacy.` 前缀并 `console.warn`——那条兜底不该再被本插件触发。
 *
 * ## 与工作台共存（ADR-0017 §十）
 *
 * `bio-plugin-struct-workbench` 已经覆盖了「属性」与「结果」的**展示**；
 * 本插件这两个面板只剩它没有的能力：
 *
 * | 面板 | 独有能力 | 降级方式 |
 * |---|---|---|
 * | viewport | 3D 画布（工作台没有） | `slot:'main'`，本来就是唯一主视图 |
 * | members | 改截面 → 重新派生并求解（工作台面板是只读的） | 同一 `properties` 组、`order: 90`，排在「属性」之后 |
 *
 * 「整体平衡校核」**不在本文件**：它已经不再注册成面板，而是作为区域贡献挂进
 * 工作台「结果」面板的 `results.sections`（见 `balance-section.js`）。
 */

import { t } from './i18n.js'

/** 本插件的 id（与插件清单一致）；面板 id 的第一段。 */
export const PLUGIN_ID = 'bio-plugin-struct'

/** 3D 画布：主屏槽位，唯一一个不需要分组/降级的面板。 */
export const viewportPanelMeta = {
  id: `${PLUGIN_ID}.viewport`,
  // getter：外壳在渲染槽位头/下拉选项时现取，切语言后跟着变（不在模块加载时冻结）。
  get title() {
    return t('struct.panel.viewport')
  },
  slot: 'main',
  order: 10,
  icon: '◫',
}

/** 构件列表 + 改截面重算；放进 `properties` 组，排在工作台「属性」之后。 */
export const membersPanelMeta = {
  id: `${PLUGIN_ID}.members`,
  get title() {
    return t('struct.panel.members')
  },
  slot: 'right',
  group: 'properties',
  order: 90,
  icon: '▤',
}

/**
 * 用 `viewportPanelMeta` 拼出视口描述符。
 *
 * `viewport.js` 的 `mount` 依赖 three.js 与 `/vendor/jsm/**`，Node 测试
 * import 不了；由这个工厂拼描述符后，测试可以对**同一份**元数据断言
 * id/group/order，而不必为了几条断言把 WebGL 拖进测试。
 */
export function createViewportPanel(mount) {
  return {
    ...viewportPanelMeta,
    // 对象展开会**取一次 getter 的值**；这里重新声明成 getter，保持每次读取现算。
    get title() {
      return viewportPanelMeta.title
    },
    mount(container, context) {
      // 外壳重挂面板时不一定先调上一个实例的 uninstall；不主动释放会留下
      // 一个仍在跑的 WebGL 上下文 + 一组仍在 window 上的键盘监听。
      // 实测症状：按 `1/2/3` 看似无反应——其实是**旧实例**在处理按键，
      // 它改的是一台已经不在屏幕上的相机。
      const previous = globalThis.__bioViewportDispose
      if (typeof previous === 'function') {
        try {
          previous()
        } catch (error) {
          console.warn('[bio-plugin-struct] 释放上一个视口失败:', error)
        }
      }
      const dispose = mount(container, context)
      if (typeof dispose === 'function') {
        globalThis.__bioViewportDispose = dispose
        return () => {
          if (globalThis.__bioViewportDispose === dispose) delete globalThis.__bioViewportDispose
          dispose()
        }
      }
      return dispose
    },
  }
}
