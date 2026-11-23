/**
 * 三个面板的注册元数据（id / 槽位 / 分组 / 排序）。
 *
 * 为什么单独一份：描述符里的 `mount` 依赖 three.js 与浏览器 DOM，Node 测试
 * import 不了 `viewport.js`。把**外壳只认的那几个字段**抽出来，测试才能在
 * 无 DOM 下钉住 id/group/order，而不是为了几条断言把 three 也拖进测试。
 *
 * ## 命名空间
 *
 * id 必须是 `bio-plugin-struct.<name>`（见 `bio-ui/src/namespace.ts`）。
 * 旧 id（`struct-viewport` / `struct-results` / `struct-members`）不带点，
 * 外壳会按兼容规则加 `legacy.` 前缀并 `console.warn`——那条兜底不该再被
 * 本插件触发。改名后控制台的三条告警随之消失。
 *
 * ## 与工作台共存（ADR-0017 §十）
 *
 * `bio-plugin-struct-workbench` 已经覆盖了"属性"与"结果"的**展示**；本插件
 * 这三个面板只剩它没有的能力：
 *
 * | 面板 | 独有能力 | 降级方式 |
 * |---|---|---|
 * | viewport | 3D 画布（工作台没有） | `slot:'main'`，本来就是唯一主视图 |
 * | results | 整体平衡校核 + 溯源（求解器/哈希/派生指纹） | 同一 `results` 组、`order: 90`，排在工作台 `order: 30` 之后 |
 * | members | 改截面 → 重新派生并求解（工作台面板是只读的） | 同一 `properties` 组、`order: 90`，排在「属性」之后 |
 *
 * `results` 的标题特意不叫「求解结果」：它和工作台的「结果」同属 `results`
 * 组、在标签栏里相邻，两个都叫"结果"会让用户分不清该点哪个。标题写明本面板
 * 真正独有的两块内容，重复感由命名消除，而不是靠隐藏能力来消除。
 */

/** 本插件的 id（与插件清单一致）；面板 id 的第一段。 */
export const PLUGIN_ID = 'bio-plugin-struct'

/** 3D 画布：主屏槽位，唯一一个不需要分组/降级的面板。 */
export const viewportPanelMeta = {
  id: `${PLUGIN_ID}.viewport`,
  title: '结构视口',
  slot: 'main',
  order: 10,
  icon: '◫',
}

/**
 * 平衡校核与溯源。
 *
 * `group: 'results'` + `order: 90`：外壳按"组内最小 order"给组排序，组的
 * 顺序由工作台的 `order: 30` 决定，组内再按 order——所以工作台「结果」在前，
 * 本面板紧随其后，不会把工作台唯一的结果视图挤到标签栏滚动区之外。
 */
export const resultsPanelMeta = {
  id: `${PLUGIN_ID}.results`,
  title: '平衡与溯源',
  slot: 'right',
  group: 'results',
  order: 90,
  icon: '∑',
}

/** 构件列表 + 改截面重算；放进 `properties` 组，排在工作台「属性」之后。 */
export const membersPanelMeta = {
  id: `${PLUGIN_ID}.members`,
  title: '构件与截面',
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
  return { ...viewportPanelMeta, mount }
}
