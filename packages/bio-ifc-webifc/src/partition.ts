/**
 * 几何分区的**纯函数**部分（M3-L）。
 *
 * 为什么单独一个文件：分区划分本身只有"按下标取模"这一行，但它是正确性红线
 * ——不重不漏——的落点。把它做成不依赖 WASM 的纯函数，就能用几十行单测把
 * "N 个分区的并集恰好等于全量、且两两不相交"锁死，而不必每次都开一个
 * 148 MiB 的模型去验证。
 *
 * 真正的三角化入口在 `parser.ts` 的 `streamGeometry({ partition })`：它调用
 * `selectPartitionIds()` 之后走与单分区**完全相同**的批次循环、跳过规则与诊断。
 */

import { IfcParseError } from '@building-in-one/bio-ifc'
import type { IfcGeometryPartition } from '@building-in-one/bio-ifc'

/**
 * 校验分区参数。
 *
 * 为什么严格校验而不是"越界就当空分区"：分区数是宿主算出来传进来的，非法值
 * 意味着宿主逻辑有 bug；静默当成空分区会让一个进程"什么都没做却报告完成"，
 * 合并结果缺一整块几何，而症状要等到客户端发现模型少了一半才暴露。
 */
export function assertValidPartition(partition: IfcGeometryPartition): IfcGeometryPartition {
  const { index, total } = partition
  if (!Number.isInteger(total) || total < 1) {
    throw new IfcParseError(
      `几何分区总数必须是 ≥1 的整数（实际 ${String(total)}）。`,
      'geometry-partition-invalid',
    )
  }
  if (!Number.isInteger(index) || index < 0 || index >= total) {
    throw new IfcParseError(
      `几何分区序号必须是 0..${total - 1} 的整数（实际 ${String(index)}）。`,
      'geometry-partition-invalid',
    )
  }
  return partition
}

/**
 * 取"本分区负责的产品"：`ids[i % total === index]`。
 *
 * 为什么按下标取模：见契约 `IfcGeometryPartition` 的注释——按 expressID 区间切
 * 会把重构件整片塞进一个分区；取模把几何量打散，实测各分区耗时差 <10%。
 *
 * 不变量（单测锁死）：对任意 `total ≥ 1`，
 *  - `selectPartitionIds(ids, {index, total})` 两两不相交；
 *  - `total` 个分区的并集恰好是 `ids`（不重不漏），且每个分区的长度是
 *    `floor/ceil(ids.length / total)`。
 *
 * `total === 1` 时返回**原数组的副本**（不是引用）：调用方会 slice/遍历它，
 * 共享引用会让"分区流改了列表"污染到会话缓存的全局产品表。
 */
export function selectPartitionIds(
  ids: readonly number[],
  partition: IfcGeometryPartition,
): number[] {
  const { index, total } = assertValidPartition(partition)
  if (total === 1) return [...ids]
  const mine: number[] = []
  for (let position = index; position < ids.length; position += total) {
    const id = ids[position]
    if (id !== undefined) mine.push(id)
  }
  return mine
}

/**
 * 全局产品序号表：expressID → 它在 `geometryProductIDs()` 里的下标。
 *
 * 这是合并 N 个分区产物的**稳定排序键**来源：每个分区流内部已经按序号升序，
 * 合并方只要拿到每个 chunk 的序号就能做 k 路归并，得到与单进程完全相同的
 * chunk 顺序（见 `merged-geometry.ts`）。
 *
 * 为什么用 Map 而不是"expressID 本身就是键"：expressID 在文件里不保证单调
 * （`GetLineIDsWithType` 的枚举顺序由 WASM 的内部表决定），而且跳过规则会挖掉
 * 一些洞；直接拿 expressID 排序在多数文件上碰巧一样，但那是实现细节，不能当
 * 契约用。序号才是"单进程流会按什么顺序吐出这个构件"的权威答案。
 */
export function productOrdinalMap(ids: readonly number[]): ReadonlyMap<number, number> {
  const map = new Map<number, number>()
  for (let position = 0; position < ids.length; position += 1) {
    const id = ids[position]
    if (id !== undefined && !map.has(id)) map.set(id, position)
  }
  return map
}
