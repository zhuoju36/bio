/**
 * `@building-in-one/bio-plugin-metrics` —— 建筑方案经济技术指标核算插件的
 * **服务端半边**（[ADR-0067](../../../docs/adr/0067-arch-scheme-metrics.md) M0）。
 *
 * 计算内核（M0）与 M1 的采集/节流/看板全部是**零 DOM / 零 three / 零 fetch
 * 的纯函数与纯 JS 模块**（看板只碰传入的 container，不 import three）：
 * `client/metrics/` 下的基底投影并集（正交多边形精确并集 + 非正交网格采样
 * 降级）、分层面积与计容、FAR/密度/限高汇总、以及显示格式化。它们既能在
 * 浏览器主线程里被 M1 的看板调用，也能在 Node 单测里直接跑同一份实现。
 *
 * 服务端没有任何可注册的东西：不注册服务、不注册 AI 工具、不开 HTTP 路由。
 * M1 的「指标」页签 / 看板 / 节流重算都是**客户端**能力（`client/index.js`），
 * 装配由官方 addon `@building-in-one/bio-bundle-addon-metrics` 负责（只叠到
 * `arch-scheme`）。因此这里只导出稳定的契约常量与一个最小的合法 cordis 组件
 * （`apply` 为空），避免装出一个"声称能算而其实没有"的假服务。
 *
 * 为什么仍保留一个合法的 cordis 组件（而不是把清单 entry 直接指向客户端目录）：
 * profile 清单的 `entry` 是**服务端**装载入口，loader 会 `import()` 它并
 * `ctx.use()`；返回带 `apply` 的对象是最小的合法形态。没有 `inject`：不依赖
 * 任何槽位，装不装都不影响其它插件。
 */

/** 插件 id，与将来的 profile 清单、客户端模块、面板 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-metrics'

/** 能力标签（将来与 addon 清单的 `capabilities` 一致）。 */
export const METRICS_CAPABILITY = 'metrics'

/**
 * 指标口径版本（M0 冻结）。
 *
 * 计算口径一旦变化（例如并集算法、计容系数语义、单位约定）就要进位：
 * 快照对比（ADR-0067 §3，M2）必须能区分"同一份几何按不同口径算出的两套数"。
 */
export const METRICS_SPEC_VERSION = 1

/** 最小 cordis 组件：M0 没有服务端贡献（全部能力都是客户端纯函数）。 */
const plugin = {
  id: PLUGIN_ID,
  apply(): void {
    // ADR-0067 M0：指标引擎在 client/metrics/ 下，纯函数、无 IO，服务端不注册任何东西。
  },
}

export default plugin
