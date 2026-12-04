/**
 * 端力表（`ElementLocalEndForces`）→ **JSON 安全的普通数组**。
 *
 * 为什么单独一个模块：同一条规则被两条通道用：
 *
 *  - `solve.ts`（`POST /api/solve` 的响应）；
 *  - `struct-snapshot.ts`（`GET /api/struct/state` 的快照，界面构件表的
 *    `N / V_y / V_z / T / M_y / M_z` 六列从 `run.result.cases[*].localEndForces` 读）。
 *
 * 两份手写序列化必然漂移：某天有人给 `solve.ts` 加了字段、忘了快照，界面就会出现
 * "接口有内力、面板全是 `—`"——这正是本模块出现的原因（真实页面
 * `docs/ui-mockups/real/portal4.png` 的构件表内力列全 `—`）。所以规则只写一份。
 *
 * ## 两条必须守住的边界
 *
 * 1. **类型数组不能直接进 JSON。** `JSON.stringify(new Float64Array([1, 2]))` 得到
 *    `{"0":1,"1":2}` 而不是 `[1,2]`：客户端 `readEndForceTable` 看到
 *    `length === undefined`，结果是"端力表长度不自洽"，或者更糟——有人把索引键
 *    当数组用，切出错误的节点。逐项 `Array.from()` 把类型边界收在宿主侧。
 * 2. **缺省 = "没算"，不是"内力为零"。** 求解器没给端力时，`localEndForces`
 *    整个键都不出现；补一张空表会让下游内力图/应力云图画出一片零。所以这里
 *    输入 `undefined` 就返回 `undefined`，由调用方用条件展开**省略**字段，
 *    而不是填空对象。
 *
 * 口径提醒：表内**逐单元**带口径，`bases[i]` / `types[i]` 才是权威——
 * 线性模型里梁 + 板混合时，`frame3d` 段是局部 12 元组（`local`），
 * `shell4` 段是全局 24 元组（`global`）。**禁止**假设整表都是局部 12 元组。
 */

import type { ElementLocalEndForces } from '@building-in-one/bio-struct-analysis'

/**
 * 逐单元端力表（CSR 切段）的 JSON 形状。
 *
 * 字段名与 `bio-struct-analysis` 的 `ElementLocalEndForces` **完全一致**
 * （`values/offsets/elementIds/bases/types`）：视口与内力采样按同一套键读取，
 * 不必为"线上形状"再做一次重命名映射，否则改名处一定会漏一处。
 */
export interface SolvedLocalEndForces {
  readonly values: readonly number[]
  readonly offsets: readonly number[]
  readonly elementIds: readonly number[]
  readonly bases: readonly string[]
  readonly types: readonly string[]
}

/**
 * 端力表 → 普通数组；**缺省时返回 `undefined`**。
 *
 * 调用方拿到 `undefined` 必须让字段整个消失（条件展开），不能补 `[]` 或空表：
 * "没算端力"与"端力为零"是两件事，见文件头。
 */
export function endForcesOf(
  table: ElementLocalEndForces | undefined,
): SolvedLocalEndForces | undefined {
  if (table === undefined) return undefined
  return {
    values: Array.from(table.values),
    // `offsets` 是 Uint32Array：同样是类型数组，同样过不了 JSON。
    offsets: Array.from(table.offsets),
    elementIds: Array.from(table.elementIds),
    // `bases` / `types` 本来就是普通数组，复制一份让快照与调用方互不影响。
    bases: [...table.bases],
    types: [...table.types],
  }
}
