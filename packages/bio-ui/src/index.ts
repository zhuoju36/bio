/**
 * `@zhuoju36/bio-ui` —— UI 外壳（L5 机制层）。
 *
 * 只提供三样东西：
 *
 *  1. **布局**：左栏（平台所有）、主屏槽位、右侧槽位、状态栏；
 *  2. **槽位注册**：插件把面板挂进槽位，外壳负责标签、挂载与卸载；
 *  3. **设置页**：齿轮入口在左栏（平台所有），分区可由插件注册。
 *
 * 它**不知道"专业"是什么**——不知道梁、墙、结点、求解器。
 * 3D 视口、结果表、属性编辑器对它而言都只是"面板"。
 *
 * 按 [ADR-0009](../../../docs/adr/0009-ui-shared-components.md)，
 * 共享组件层（`ui-base`）与专业内容层（专业面板）都建立在这层之上。
 */
export * from './types.ts'
export * from './client-plugin.ts'
export { createShell } from './shell.ts'
export { SHELL_STYLES } from './styles.ts'
export { renderConfigForm } from './config-form.ts'
export type { ConfigFormHandle, ConfigFormOptions } from './config-form.ts'
