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
 *
 * `weights`（M3-L2）同样严格：长度必须等于 `total`、每项必须是正的有限数。
 * 权重错一个数就会让某个分区多拿/少拿一批产品，而"不重不漏"的单元测试只覆盖
 * 合法输入，运行期才发现就是合并结果错位。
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
  const weights = partition.weights
  if (weights !== undefined) {
    if (weights.length !== total) {
      throw new IfcParseError(
        `几何分区权重长度必须等于分区总数（权重 ${weights.length} 个，分区 ${total} 个）。`,
        'geometry-partition-invalid',
      )
    }
    for (const weight of weights) {
      if (!Number.isFinite(weight) || weight <= 0) {
        throw new IfcParseError(
          `几何分区权重必须是正的有限数（实际 ${String(weight)}）。`,
          'geometry-partition-invalid',
        )
      }
    }
  }
  return partition
}

/**
 * 生产配置的权重：主进程 1、辅助进程各 2（M3-L2）。
 *
 * 为什么不是均分：主进程除了三角化，还要解析元数据（6.9 s 的 open 关键路径）
 * 并合并 N 份产物、写磁盘缓存——它天然比辅助进程晚开始。给它 1/7、辅助各 2/7，
 * 才能让"主进程 open 完成 + 自己那份三角化"成为总时长上界。
 *
 * `total === 1` 时返回 `[1]`（等价于不分区，行为与旧版本一致）。
 */
export function partitionWeights(total: number): number[] {
  if (!Number.isInteger(total) || total < 1) {
    throw new IfcParseError(
      `几何分区总数必须是 ≥1 的整数（实际 ${String(total)}）。`,
      'geometry-partition-invalid',
    )
  }
  const weights = new Array<number>(total).fill(2)
  weights[0] = 1
  return weights
}

/**
 * 平滑加权轮询的**一个完整周期**：长度 = 权重之和。
 *
 * 算法（smooth weighted round-robin，nginx upstream 用的就是它）：
 * 每一步给每个分区的"当前权重"加上它的权重，选当前权重最大的（并列取序号
 * 小的），再从被选中者减去权重总和。
 *
 * 为什么用它而不是"按累计权重切连续区间"或"把权重展开成 `[0,1,1,2,2,3,3]`"：
 *  - 连续区间＝按产品序号切片，会把同一楼层/同一类构件整片塞进一个分区，
 *    几何量不均匀时墙钟被最重的分区拖住（M3-L 的实测结论）；
 *  - 展开后按位取模会把同一个分区的多个名额挤在相邻产品上，重构件容易扎堆；
 *  - SWRR 把每个分区的名额均匀铺开，且**权重全为 1 时恰好退化成 `i % total`**，
 *    天然兼容 M3-L 的均分行为与既有单测。
 */
export function partitionSchedule(weights: readonly number[]): number[] {
  const total = weights.length
  const sum = weights.reduce((acc, weight) => acc + weight, 0)
  const current = new Array<number>(total).fill(0)
  const schedule: number[] = []
  for (let slot = 0; slot < sum; slot += 1) {
    let best = 0
    for (let index = 0; index < total; index += 1) {
      current[index] = (current[index] ?? 0) + (weights[index] ?? 0)
      if ((current[index] ?? 0) > (current[best] ?? 0)) best = index
    }
    current[best] = (current[best] ?? 0) - sum
    schedule.push(best)
  }
  return schedule
}

/**
 * 取"本分区负责的产品"（M3-L；M3-L2 起支持权重）。
 *
 * 默认（无 `weights`）等价于 `ids[i % total === index]`：按下标取模把几何量
 * 打散到各分区，实测各分区耗时差 <10%。
 *
 * 给了 `weights` 时用 {@link partitionSchedule} 生成的周期调度表，按产品下标
 * 轮询分配。权重全为 1 时调度表恰好是 `[0,1,…,total-1]`，与均分逐位相同。
 *
 * 不变量（单测锁死）：对任意 `total ≥ 1` 与任意合法权重，
 *  - `selectPartitionIds(ids, {index, total, weights})` 两两不相交；
 *  - `total` 个分区的并集恰好是 `ids`（不重不漏）；
 *  - 每个分区的长度与 `ids.length × weight / Σweight` 的偏差 ≤1（权重全 1 时
 *    即"长度为 floor/ceil(ids.length / total)"）。
 *
 * `total === 1` 时返回**原数组的副本**（不是引用）：调用方会 slice/遍历它，
 * 共享引用会让"分区流改了列表"污染到会话缓存的全局产品表。
 */
export function selectPartitionIds(
  ids: readonly number[],
  partition: IfcGeometryPartition,
): number[] {
  const { index, total, weights } = assertValidPartition(partition)
  if (total === 1) return [...ids]
  const schedule = partitionSchedule(
    weights ?? new Array<number>(total).fill(1),
  )
  const cycle = schedule.length
  const mine: number[] = []
  for (let position = 0; position < ids.length; position += 1) {
    // 用 `position % cycle` 而不是"每 cycle 个一组"：内存上不复制分组，语义上
    // 也与旧的 `i % total` 完全同构（权重全 1 时 cycle === total）。
    if (schedule[position % cycle] !== index) continue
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
