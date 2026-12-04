/**
 * 几何 Worker 数的**自适应决策**（M3-L）。
 *
 * ## 为什么需要"自适应 + 封顶"
 *
 * 实测（148.5 MiB / IFC2X3 / 28387 产品，本机 16 核 / 31 GB）：
 *
 * | 分区数 | 每进程三角化 | 墙钟 | 每进程 RSS |
 * |---|---|---|---|
 * | N=1 | 17.6 s | ~21 s | 678 MB |
 * | N=4 | ~5.1 s | **9.65 s** | ~635 MB |
 * | N=6 | ~4.4 s | 10.8 s（更差） | 620–766 MB |
 *
 * 结论有三条，都写进下面的常量里：
 *
 * 1. **小文件不值得分区**：每个进程都要完整 `OpenModel` 一次（3.6 s），文件小
 *    时这笔固定成本比省下的三角化时间还贵。50 MiB 以下一律单 Worker。
 * 2. **N=6 比 N=4 更慢**：内存带宽与读盘争用已经是瓶颈，再加进程只是多占
 *    600 MB 内存。所以硬上限是 4。
 * 3. **内存是硬约束**：每个 Worker 各自持有一份 WASM 堆（~635 MB）。可用内存
 *    不够时必须自动降分区数——否则大文件在 8 GB 机器上会 OOM，而 OOM 杀掉的是
 *    宿主进程（用户正在看的模型一起没了）。
 *
 * 决策是**纯函数**（cpus / 可用内存都从参数注入），这样单测能覆盖"核数不够"、
 * "内存不够"、"小文件"三条分支，而不必真的去改机器。
 */

import { readFileSync } from 'node:fs'
import { cpus, freemem } from 'node:os'

/** 分区数硬上限：实测 N=6 比 N=4 更慢（见文件头）。 */
export const GEOMETRY_WORKERS_MAX = 4

/**
 * 小文件阈值：低于它一律单 Worker。
 *
 * 为什么是 50 MiB 而不是 32 MiB：需求里有两条口径——"`< 32 MiB → 1`"与验收
 * "50 MB 以下小文件仍走单 worker"。取 50 MiB 同时满足两者（32 MiB 以下当然是
 * 1，32–50 MiB 也按"不给小文件大炮打蚊子"处理）；代价是 32–50 MiB 的文件失去
 * 一次本可拿到的 ~2x 加速，换来的是所有 <50 MB 文件都不会多占 3 份 WASM 堆。
 */
export const GEOMETRY_WORKERS_SMALL_FILE_BYTES = 50 * 1024 * 1024

/**
 * 单个 Worker 的内存估算（字节）。
 *
 * 实测 148.5 MiB 文件每进程 RSS ~635–678 MB ≈ 4.3–4.6 × 文件大小，再加 Node
 * 运行时与 WASM 静态数据。这里取 `256 MiB + 4.5 × bytes`：对 148.5 MiB 估出
 * ~924 MB（比实测保守 ~40%），宁可多降一级分区，也不要在内存紧张的机器上 OOM。
 */
export function estimateWorkerBytes(fileBytes: number): number {
  const base = 256 * 1024 * 1024
  return base + Math.max(0, fileBytes) * 4.5
}

/** 合并缓存 + 写缓存期间的瞬时开销（主进程 + 主 Worker 的 JS 堆），固定留 512 MiB。 */
const MERGE_OVERHEAD_BYTES = 512 * 1024 * 1024

/** 内存余量系数：要求可用内存 ≥ 估算需求 × 1.2，避免贴着上限跑。 */
const MEMORY_HEADROOM = 1.2

/** 决策输入（全部可注入，便于单测）。 */
export interface GeometryWorkerPlanInput {
  /** 文件字节数。 */
  readonly bytes: number
  /** 插件配置 `geometryWorkers`；`undefined` = 自适应，`0`/`1` = 强制单 Worker。 */
  readonly configured?: number | undefined
  /** 逻辑核数；缺省 `os.cpus().length`。 */
  readonly cpuCount?: number | undefined
  /** 可用内存字节；缺省读 `/proc/meminfo` 的 MemAvailable（回退 `os.freemem()`）。 */
  readonly availableBytes?: number | undefined
}

/** 决策结果。`reason` 用来说明"为什么是这个数"，会进日志。 */
export interface GeometryWorkerPlan {
  readonly workers: number
  /** `configured` / `small-file` / `adaptive` / `memory-cap` / `cpu-cap`。 */
  readonly reason: 'configured' | 'small-file' | 'adaptive' | 'memory-cap'
  /** 被内存上限砍掉的分区数（0 = 没砍）。 */
  readonly reducedByMemory: number
  /** 决策时看到的可用内存（字节）；未知时为 undefined。 */
  readonly availableBytes: number | undefined
}

/**
 * 决定这次打开用几个几何 Worker。
 *
 * 规则（与文件头一致）：
 *  1. `configured` 是有限整数时：`<= 1` → 1；否则 `min(configured, 4)`；
 *  2. 缺省自适应：`bytes < 50 MiB` → 1；否则 `min(4, max(1, floor(cpus / 4)))`
 *     （为什么除以 4：三角化是内存带宽密集的，留 3/4 的核给宿主、HTTP 与
 *     其它请求；16 核 → 4，8 核 → 2，4 核 → 1）；
 *  3. 内存上限：可用内存不足 `N × 单进程估算 × 1.2 + 512 MiB` 时逐级降 N，
 *     直到 1。
 */
export function resolveGeometryWorkers(input: GeometryWorkerPlanInput): GeometryWorkerPlan {
  const available = input.availableBytes ?? availableMemoryBytes()
  const cpusTotal = input.cpuCount ?? safeCpuCount()
  const configured = input.configured

  let workers: number
  let reason: GeometryWorkerPlan['reason']
  if (configured !== undefined && Number.isFinite(configured)) {
    const wanted = Math.trunc(configured)
    workers = wanted <= 1 ? 1 : Math.min(GEOMETRY_WORKERS_MAX, wanted)
    reason = 'configured'
  } else if (input.bytes < GEOMETRY_WORKERS_SMALL_FILE_BYTES) {
    workers = 1
    reason = 'small-file'
  } else {
    workers = Math.min(GEOMETRY_WORKERS_MAX, Math.max(1, Math.floor(cpusTotal / 4)))
    reason = 'adaptive'
  }

  let reduced = 0
  if (workers > 1 && available !== undefined) {
    const perWorker = estimateWorkerBytes(input.bytes)
    while (workers > 1) {
      const required = workers * perWorker * MEMORY_HEADROOM + MERGE_OVERHEAD_BYTES
      if (available >= required) break
      workers -= 1
      reduced += 1
    }
    if (reduced > 0) reason = 'memory-cap'
  }

  return { workers, reason, reducedByMemory: reduced, availableBytes: available }
}

/**
 * 可用内存（字节）。
 *
 * Linux 上 `os.freemem()` 返回的是 `MemFree`（不含可回收的 page cache），在刚
 * 读完 149 MiB 文件的机器上会严重低估；`/proc/meminfo` 的 `MemAvailable` 才是
 * "还能给新进程多少"。读不到（容器/非 Linux）就回退 `os.freemem()`。
 */
export function availableMemoryBytes(): number | undefined {
  try {
    const text = readFileSync('/proc/meminfo', 'utf8')
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(text)
    if (match?.[1] !== undefined) return Number(match[1]) * 1024
  } catch {
    // 非 Linux 或 /proc 不可用：回退到 os.freemem()。
  }
  try {
    const free = freemem()
    return Number.isFinite(free) && free > 0 ? free : undefined
  } catch {
    return undefined
  }
}

function safeCpuCount(): number {
  try {
    const count = cpus().length
    return Number.isFinite(count) && count > 0 ? count : 1
  } catch {
    return 1
  }
}
