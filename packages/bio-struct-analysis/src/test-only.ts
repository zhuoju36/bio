/**
 * **测试专用**出口：v7 → v6 只读投影。
 *
 * 这些符号**不是产品 API**：产品代码不得 import（`scripts/check-no-v6.mjs`
 * 用它守住）。留在包内是因为打开校验边界与测试需要同一份投影实现。
 *
 * @internal
 */
export { toV6View } from './migrate-document.ts'
export type { ToV6ViewOptions } from './migrate-document.ts'
