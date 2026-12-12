/**
 * `@building-in-one/bio-plugin-sunlight` —— 建筑方案日照分析的**服务端半边**。
 *
 * M1 的全部能力都在客户端（`client/index.js` + `client/scene-provider.js`）：
 * 天体位置是纯前端算法，太阳光/轨迹/阴影都建在 cad3d 的主三维视口里。
 * 服务端不需要注册任何服务、工具、指标或 HTTP 路由，所以 `apply` 是空的。
 *
 * 为什么仍保留一个合法的 cordis 组件（而不是把清单 entry 直接指向客户端目录）：
 * profile 清单的 `entry` 是**服务端**装载入口，loader 会 `import()` 它并
 * `ctx.use()`；返回带 `apply` 的对象是最小的合法形态。没有 `inject`：不依赖
 * 任何槽位，装不装都不影响其它插件。
 *
 * M2 的 WebWorker BVH 累计日照计算若需要服务端编排，会在这里加能力；M1 刻意
 * 不提前声明 `provides`/`capabilities` 之外的槽位，避免装出一个"声称能算
 * 日照时长、其实还没有"的假服务。
 */

/** 插件 id，与 profile 清单、客户端模块、面板 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-sunlight'

/** 最小 cordis 组件：服务端没有可注册的东西。 */
const plugin = {
  id: PLUGIN_ID,
  apply(): void {
    // 日照 M1 是纯客户端能力（天体位置 + 场景光照），服务端不注册任何东西。
  },
}

export default plugin
