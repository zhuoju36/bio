/**
 * femrs 求解器插件的**装配入口**。
 *
 * `@building-in-one/bio-struct-solver-femrs` 导出的是具名类 `FemrsSolverPlugin`，
 * 而装配清单的 `entry` 约定是「模块默认导出插件组件」（workbench 与 multistory
 * 都是默认导出）。为这一个包放宽装配约定会让清单出现两种入口形状，
 * 所以适配放在**应用侧**：一行补上默认导出。
 *
 * 解除条件：求解器包自己提供默认导出（或在清单契约里支持具名入口）后，
 * 删除本文件并把 profile 的 `entry` 改回包名。
 */
export { FemrsSolverPlugin as default } from '@building-in-one/bio-struct-solver-femrs'
