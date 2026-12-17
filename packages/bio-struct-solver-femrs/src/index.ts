/**
 * `@building-in-one/bio-struct-solver-femrs` —— femrs 求解器适配（L3 能力服务）。
 *
 * 把分析模型 IR 转换成 femrs 的调用序列，返回带**溯源信息**的结果。
 *
 * 三件事：
 *  1. **校验**：单元类型支持性 + 模型自洽性，不通过就显式失败；
 *  2. **换算**：截面主惯性矩 → femrs 局部轴（`iy`/`iz`）的**投影**；
 *  3. **求解**：逐工况求解，线性静力下按叠加原理得到组合结果。
 *
 * ⚠️ 第 2 步是最容易出静默错误的地方：femrs 对水平杆件与竖杆件的局部 y 轴
 * 取法不同，直接把"截面惯性矩"当成 `iy`/`iz` 传进去，会得到
 * 看起来正常、实际完全错误的内力。本包用投影公式解耦两者。
 *
 * `plugin.ts` 是它在 cordis 里的**装配层**：`inject: ['structSolvers']` 之后
 * 把自己登记进 workbench 提供的注册表，dispose 时注销（ADR-0017 §十）。
 * 装配层与适配层分开：`FemrsSolver` 仍能脱离 cordis 被测试与 CLI 直接使用。
 */
export * from './module.ts'
export * from './solver.ts'
export * from './backend.ts'
export * from './backend-wasm.ts'
export * from './backend-native.ts'
export * from './node-loader.ts'
export * from './sidecar-v2-protocol.ts'
export * from './sidecar-v2-client.ts'
export * from './sidecar-client.ts'
export * from './plugin.ts'
export { FemrsSolverPlugin as default } from './plugin.ts'
