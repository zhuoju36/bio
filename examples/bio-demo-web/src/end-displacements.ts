/**
 * 端位移表（`ElementEndDisplacements`）→ **JSON 安全的普通数组**。
 *
 * 与 `end-forces.ts` 同一组边界，但数值语义不同，所以单独一个模块：
 *
 *  - `Float64Array` / `Uint32Array` 不能直接进 JSON（会变成 `{"0":…}`），
 *    必须逐项 `Array.from()`；
 *  - **缺省 = "没有端位移"，不是"端位移为零"**：求解器没给（旧内核产物），
 *    或模型没有端部释放（适配层刻意不下发）时，整个键都不出现。补零表会让
 *    变形图在铰接处画出"转角为零"，而那正是端位移要解决的问题。
 *
 * 口径：`bases[i] === 'local'` 的段是 `frame3d` 局部 12 元组，
 * 被释放分量上是单元内部回代的真实端位移 `u_b`；`'global'` 的段是
 * 壳 / Link 的全局节点分量。下游必须逐段读 `bases` / `types`，
 * 不能假设整表同一口径。
 */

import type { ElementEndDisplacements } from '@building-in-one/bio-struct-analysis'

/**
 * 端位移表的 JSON 形状。
 *
 * 字段名与 `bio-struct-analysis` 的 `ElementEndDisplacements` 完全一致
 * （`values/offsets/elementIds/bases/types`），与 `localEndForces` 的线上形状
 * 同构——客户端可以按同一套 CSR 代码切段，不必记两套键名。
 */
export interface SolvedElementEndDisplacements {
  readonly values: readonly number[]
  readonly offsets: readonly number[]
  readonly elementIds: readonly number[]
  readonly bases: readonly string[]
  readonly types: readonly string[]
}

/**
 * 端位移表 → 普通数组；**缺省时返回 `undefined`**。
 *
 * 调用方拿到 `undefined` 必须让字段整个消失（条件展开），不能补空表：
 * "没有端位移"与"端位移为零"是两件事。
 */
export function endDisplacementsOf(
  table: ElementEndDisplacements | undefined,
): SolvedElementEndDisplacements | undefined {
  if (table === undefined) return undefined
  return {
    values: Array.from(table.values),
    offsets: Array.from(table.offsets),
    elementIds: Array.from(table.elementIds),
    bases: [...table.bases],
    types: [...table.types],
  }
}
