/**
 * **测试专用**出口：给"v6 → v7 迁移对拍 / v7 → v6 投影差异"测试用的内部工具。
 *
 * 这些符号**不是产品 API**：产品代码不得 import（`scripts/check-no-v6-residue.mjs`
 * 用它守住）。它们留在包内，是因为对拍测试需要同一份迁移实现与投影实现——
 * 测试自己再写一份会把"迁移正确性"变成"两份实现是否一致"。
 *
 * @internal
 */
export { toV6View } from './migrate-document.ts'
export type { ToV6ViewOptions } from './migrate-document.ts'
