/**
 * `bio-plugin-norm-cn` 的**组合生成器**装配入口。
 *
 * 该插件目前从包根以**命名导出** `NormCnCombinationPlugin` 暴露（默认导出是
 * 验算插件 `NormCnPlugin`）。装配清单的 `entry` 约定是「模块默认导出插件组件」，
 * 所以与 `femrs-plugin.ts` 同一模式，在应用侧补一行默认导出。
 *
 * norm-cn 之后可能提供 `./combinations` 子路径默认导出；本适配器从包根取同一个
 * 类，语义等价且不依赖尚未合入的子路径导出。将来切到子路径时改 profile 的
 * `entry` 即可，本文件可删。
 */
export { NormCnCombinationPlugin as default } from '@building-in-one/bio-plugin-norm-cn'
