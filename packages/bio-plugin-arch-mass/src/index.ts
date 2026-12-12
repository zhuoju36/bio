/**
 * `@building-in-one/bio-plugin-arch-mass` —— 建筑方案体块语义插件的
 * **服务端半边**（[ADR-0066](../../../docs/adr/0066-arch-scheme-massing-and-levels.md) M0）。
 *
 * M0 的全部能力都是**零 DOM / 零 three / 零 fetch 的纯函数**（`client/semantics/`
 * 下的 `LevelTable` / `BuildingSpec` 语义模型与水平剖切内核），既能被将来的
 * Ribbon 面板（M1）调用，也能在 Node 单测里直接跑同一份实现。
 *
 * 服务端没有任何可注册的东西：不注册服务、不注册 AI 工具、不开 HTTP 路由，
 * 也不触碰文档、不在对象 `userStrings` 上落任何键。M0 只冻结**数据结构契约**
 * 与**持久化键**（`bio.arch-mass.levels.v1` / `bio.arch-mass.building.v1`）；
 * 真正读写 `userStrings`、注册「体块」页签、画 Overlay 都是 M1 的事，动手前
 * 必须先有稳定契约。因此这里只导出稳定的契约常量与一个最小的合法 cordis
 * 组件（`apply` 为空），避免装出一个"声称能算而其实没有"的假服务。
 *
 * 为什么仍保留一个合法的 cordis 组件（而不是把清单 entry 直接指向客户端目录）：
 * profile 清单的 `entry` 是**服务端**装载入口，loader 会 `import()` 它并
 * `ctx.use()`；返回带 `apply` 的对象是最小的合法形态。没有 `inject`：不依赖
 * 任何槽位，装不装都不影响其它插件。
 */

/** 插件 id，与将来的 profile 清单、客户端模块、面板 id 前缀保持一致。 */
export const ARCH_MASS_PLUGIN_ID = 'bio-plugin-arch-mass'

/** 能力标签（将来与 addon 清单的 `capabilities` 一致）。 */
export const ARCH_MASS_CAPABILITY = 'arch-mass'

/**
 * 语义契约版本（M0 冻结）。
 *
 * 口径一旦变化（单位、字段含义、切片采样规则）就要进位：M1 的 Overlay 与
 * M2 的指标联动必须能区分"同一份几何按不同口径算出的两套数"。
 */
export const ARCH_MASS_SPEC_VERSION = 1

/** 最小 cordis 组件：M0 没有服务端贡献（全部能力都是客户端纯函数）。 */
const plugin = {
  id: ARCH_MASS_PLUGIN_ID,
  apply(): void {
    // ADR-0066 M0：语义模型与切片内核在 client/semantics/ 下，纯函数、无 IO。
  },
}

export default plugin
