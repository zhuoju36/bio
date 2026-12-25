# P335 设计验算性能：SIMD / 多 worker 评估与低风险优化

> 分支 `feat-p335`（基线 `9f1faab9`）。问题：构件/站/组合多时，能否用 SIMD 或多
> worker 并行给钢 / 混凝土设计验算提速？
>
> **结论：当前实现下两者都不划算，没有强行并行。** 先做了 4 类不改变数值的
> 查找 / 缓存优化：钢 10k×10 从 **623.8 s 降到 5.45 s（114×）**，混凝土
> 1k×10 从 **5.54 s 降到 1.86 s（3.0×）**。SIMD 无可落地路径；worker 并行的
> 结果回传成本（`structuredClone` 11–55 s、JSON 19–33 s）已经超过计算本身，
> 且 10k×100 在 15 GB 堆上 OOM——并行解决不了真正的瓶颈：**结果对象体积**。

## 1. 怎么测

只测**设计站**，不派生、不求解：求解耗时与设计快慢无关，混进来会让前后对比
失真。文档 / 求解结果 / 派生模型都是合成的，每根构件一个两结点 `frame3d`
单元，柱、梁交替；组合是 `linear-add`、无荷载，端力沿杆长恒定（最有利于判据
的输入，不含额外的失败/跳过分支）。

- 站数：默认采样 **端部 + 5 个内点 = 7 站/构件**（任务里的“5 站”指 5 个内点；
  输出里是 7 个站）。
- 规模：1k×10、10k×10、1k×100。**10k×100 没跑**：钢的结果对象在 15.3 GB
  时 OOM（`--max-old-space-size=24576` 也没救回来，见 §4），跑不出可信数字就不编。
- 每个规模测：直接 `runSteelDesign` / `runConcreteDesign`、`…DesignService.run`
  （含 sidecar 读取 + 设计输入指纹 SHA-256 + 结果缓存写入）、HTTP JSON 体积与
  序列化时间、结果 `structuredClone`（worker 回传的最低成本）、RSS。
- 机器：Intel Xeon E5-2620 v4 @ 2.10 GHz，16 vCPU，Node v24.19.0，Linux x64。
- 复现：`node --max-old-space-size=16384 docs/ui-mockups/real/p335-design-bench.mjs`
  （首次先 `pnpm run build`）；原始数据在
  [`p335-design-bench.json`](../../ui-mockups/real/p335-design-bench.json)（优化后）与
  [`p335-design-bench-before.json`](../../ui-mockups/real/p335-design-bench-before.json)（优化前）。

合成模型与测量脚本在
[`p335-design-bench.mjs`](../../ui-mockups/real/p335-design-bench.mjs)；“优化前”数字
用 `git show 9f1faab9:packages/.../design.ts` 临时还原同名模块测得，命令见 §6。

## 2. 基准数据（墙钟 / CPU / 结果体量）

### 钢结构

| 规模 | 优化前 wall / CPU | 优化后 wall / CPU | 墙钟倍数 | 结果 JSON | 结果 clone |
|---|---:|---:|---:|---:|---:|
| 1k × 10 组合 | 6348 / 7581 ms | **767 / 1474 ms** | 8.3× | 158 MB | 1.7 s |
| 10k × 10 组合 | 623843 / 630096 ms | **5447 / 7803 ms** | **114×** | 1.58 GB | 16.4 s |
| 1k × 100 组合 | 51541 / 56465 ms | **5210 / 6737 ms** | 9.9× | 1.57 GB | 17.1 s |
| 10k × 100 组合 | 未跑（>15 GB OOM） | 未跑 | — | 约 15.7 GB（按每构件外推） | — |

`service.run` 与直接调用在误差内一致（同一份结果，多一次设计输入指纹哈希）：
1k×10 **535 ms**、10k×10 **5016 ms**、1k×100 **3496 ms**；`sameSummary` /
`sameMembers` 均为 `true`。service 在 direct 之后运行、JIT 已热，所以数字略低是
预期，不代表 service 更快。

### 混凝土

| 规模 | 优化前 wall / CPU | 优化后 wall / CPU | 墙钟倍数 | 结果 JSON | 结果 clone |
|---|---:|---:|---:|---:|---:|
| 1k × 10 组合 | 5536 / 7326 ms | **1858 / 3328 ms** | 3.0× | 239 MB | 5.5 s |
| 10k × 10 组合 | 578190 / 597908 ms | **16760 / 24302 ms** | **34.5×** | 2.38 GB | 55.0 s |
| 1k × 100 组合 | 52887 / 65296 ms | **12304 / 18210 ms** | 4.3× | 2.38 GB | 52.1 s |
| 10k × 100 组合 | 未跑 | 未跑 | — | 约 23.8 GB（按每构件外推） | — |

`service.run`：1k×10 **1300 ms**、10k×10 **10959 ms**、1k×100 **9426 ms**；
`sameSummary` / `sameMembers` 均为 `true`。

混凝土在 1k 规模只有 3.0–4.3×，是因为它没有钢的“每次构件重算截面塑性模量”
热点，原实现的 O(N²) 查找只占一部分；10k 时 O(N²) 查找成为主导，倍率升到
34.5×（钢同规模 114×）。

### 内存

RSS 是进程级、且在同一个进程里连续跑多个规模，表里只适合看“这个规模新增多少”：
钢 1k×10 约 +210 MB、10k×10 约 +677 MB、1k×100 约 +593 MB；混凝土 1k×10
约 +400 MB、10k×10 约 +1.67 GB、1k×100 约 +2.57 GB。**结果对象本身**（不是
中间缓存）已经是主要内存占用：10k×10 钢 1.2 GB、混凝土 2.9 GB。

## 3. 热点与已提交的优化

优化前 5k×10 的 V8 profile（`node --prof`，前几位）：

| 热点 | 占比 | 原因 |
|---|---:|---|
| `sampleSlices` / `GrowFastDoubleElements`（section-shapes） | 21.4% + 14.1% | 每根构件都重算同一份设计截面的塑性模量（H 型钢 2×2000 条切片） |
| `biaxialCompressionBendingChecks` | 5.7% | 逐站/逐组合的真实判据 |
| `runSteelDesign` 自身 | 4.4% | 逐构件 `find` + 建全模型端力 Map |
| `makeResult` / `CreateDataProperty` 等分配 | 9%+ | 结果对象构造（必须保留） |

根因是两个 **O(N²·C)**：

1. `endForcesOf(caseResult)` 在每个构件、每个组合里都重建一张**全模型**
   `elementId → 端力` Map。10k 构件 × 100 组合 = 10⁹ 级插入。
2. `elementGeometry` 每构件每组合都 `model.elements.find` + 两次
   `model.nodes.find` + 重算 `frameAxes`；`prepareMember` 每构件线性扫截面/材料。

已提交（不改公式、不改结果顺序、不改输出结构）：

- **组合端力表按组合只建一次**：`combinationTables: Map<组合名, {table | reason}>`，
  表与失败原因在构件循环外解析；
- **单元几何缓存**：`elementId → {axes, length}`，重复 id 保留第一个（与
  `Array.find` 一致）；
- **文档索引**：截面 / 材料按 id 建 Map，重复 id 同样保留第一个；
- **设计截面几何缓存**（钢）：按 `shape + 排序后的全参数` 缓存
  `computeDesignSection` 结果；只读、不随构件变化；
- 构件长度在站循环外取一次（钢 / 混凝土）。

这些改动只影响**查表方式**，不重排任何循环、不改浮点运算顺序。现有手算例题
（钢 72 项、混凝土 58 项测试）全部通过，`service.run` 与直接调用的 `summary`
逐字相同。

## 4. 为什么不做 SIMD、也不做 worker pool

### SIMD

- JS 没有通用 SIMD；Node 里唯一现实路径是 WASM SIMD，但要把 TS 内核
  （稳定性系数、截面分类、H 型钢塑性模量、混凝土配筋迭代）全部重写成
  wasm/手写 SIMD，再处理 JS↔WASM 的数组/对象边界。
- profile 显示热点不是“可向量化的算术”：约 35% 在 node 运行时（含 GC），其余主要是
  分支、对象分配与 `sampleSlices` 的数组增长（已用缓存消掉）。逐站判据
  （`8.2.5`、混凝土 6.2.x）是标量、带分支和对象的，SIMD 收益无从落地。
- 结论：**不实现**。收益不足以抵消移植与维护成本。

### worker pool

设计按构件独立，理论上可以分片；但要把结果从 worker 传回主线程。实测：

| 场景 | 计算 | 结果 `structuredClone` | HTTP JSON | 输入 `structuredClone` |
|---|---:|---:|---:|---:|
| 钢 1k×100 | 5.2 s | **17.1 s** | 18.9 s | 39 ms |
| 钢 10k×10 | 5.4 s | **16.4 s** | 23.0 s | 137 ms |
| 混凝土 10k×10 | 16.8 s | **55.0 s** | 27.3 s | 147 ms |
| 混凝土 1k×100 | 12.3 s | **52.1 s** | 33.1 s | 71 ms |

- 输入（文档 + 端力 + 派生模型）传输很便宜（9–195 ms），**结果回传是 3–4 倍
  于计算本身**；worker 只能把计算压到 ~1/4，却要额外付结果 clone + 主线程合并
  + 最终 HTTP 序列化。端到端不会超过 2×，复杂度和内存却显著上升。
- 10k×100 的钢结果对象在 15.3 GB 时 OOM（24 GB 堆参数也失败）；混凝土按每构件外推约 23.8 GB
  JSON。worker 并行不减少结果对象的总量，反而在合并期同时驻留两份。
- 因此**不提交 worker pool，也不加进度回调**。进度对话框若要接入，当前
  `service.run` 是同步调用，需要先把运行做成 job + 轮询/SSE；在那之前伪造
  百分比会违反“禁止伪造进度”的约定。

**真正的瓶颈是结果体积，不是算术**：10k×10 的 JSON 已经 1.58 GB（钢）/
2.38 GB（混凝土），进入 HTTP 前就会超过 V8 单字符串上限或耗尽内存。后续若要
继续优化，方向应是**结果分块/二进制传输、汇总先返回、明细按需拉取**，而不是
SIMD/多 worker。这超出 P335 的范围，未在本分支实施。

## 5. 验证

- `pnpm run build`：0；
- `tsc --noEmit -p packages/bio-plugin-steel-design/tsconfig.test.json`：0；
- `tsc --noEmit -p packages/bio-plugin-concrete-design/tsconfig.test.json`：0；
- `node --test packages/bio-plugin-steel-design/src/*.test.ts`：72/72 通过；
- `node --test packages/bio-plugin-concrete-design/src/*.test.ts`：58/58 通过；
- 基准脚本中 `service.run` 与直接调用 `sameSummary` / `sameMembers` 全为
  `true`（结果数值与顺序一致）。

## 6. 复现“优化前”

```bash
git show 9f1faab9:packages/bio-plugin-steel-design/src/design.ts \
  > packages/bio-plugin-steel-design/src/design-baseline.tmp.ts
git show 9f1faab9:packages/bio-plugin-concrete-design/src/design.ts \
  > packages/bio-plugin-concrete-design/src/design-baseline.tmp.ts
# 用基准脚本的同一份合成夹具 import design-baseline.tmp.ts 运行，测完删除临时文件
```

10k×100 不建议复跑：钢在 15 GB 堆上会 OOM，属于已测得的结论，而不是脚本失败。
