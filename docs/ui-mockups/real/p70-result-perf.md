# P70 大型结构结果视图 / 表格性能验收（9800 构件网架）

> 结论先行：
>
> - **结果表**：29,400 行「按分量」表从"每次重绘全量重扫、约 0.5 s/次"降到
>   **缓存命中 0.08–0.16 s**；首次切「结果」标签的干净会话实测 **2.56 s**，
>   同一会话再切回 **0.08–0.12 s**（见 §5），虚拟列表只渲染 21 行。
> - **结果视图**：切「弯矩 M_z」从 **21,107 ms → 6,125 ms**（3.4×），
>   `原始模型` 从 1,565 ms → 1,043 ms；最长任务 16,254 ms → **4,860 ms**。
> - **载荷**：`/api/solve` 解码后 **8,800,455 B → 线上 2,651,212 B**（gzip，
>   **3.32×**）；浏览器拿到的仍是逐字段一致的同一份 JSON（重压字节数 ==
>   `content-length`，SHA-256 记录在 metrics 里）。
> - **未达标**：M_z 切换目标 `<3 s` 没有达到（6.1 s）。剩余 4.86 s 长任务
>   在 CPU profile 里没有 JS 样本，是 headless Chromium（SwiftShader）对
>   半透明内力填充带的光栅化；`原始模型`（同场景、无填充）同样要 1.0 s，
>   说明这不是 JS 数据层。真机 GPU 上预期更低，但本环境无法验证。
> - 打开大跨度网架（`/api/state` 两次 3.4 MB、服务端约 40 s）与求解（服务端
>   55.9 s）不属于本任务范围，未改动。

## 1. 范围与边界

本任务只做**算法、缓存、传输压缩**：

- 不动 schema / 派生 / 求解语义 / UI 外观与交互；
- 不动 `state.ts`、`/api/state`、auto-solve（`perf-open` 的范围）；
- `/api/solve` 数值逐字段不变，只压缩传输字节；
- 复现基线：`bd7e532`（feat-space-truss 合并点）。

## 2. 环境

| 项 | 值 |
|---|---|
| worktree | `/home/zhuoju36/software-automation/bio-wt/perf-result`（`feat-perf-result`） |
| 服务 | `PORT=5178 BIO_DATA_DIR=/tmp/bio-p70 node examples/bio-demo-web/server.ts` |
| 浏览器 | Playwright Chromium 151 headless，1600×1000 CSS px，**DPR 2**（与 p65 同口径） |
| 夹具 | `p70-acceptance.mjs`（长任务 / 网络 / CDP encodedDataLength / 表格 / 视图），日志 `p70-verify-log.txt`，原始指标 `p70-metrics.json` |

口径：

- **结果视图**：点击按钮的同步耗时 + 到 rAF×2；同时记录该窗口的 `longtask`。
- **结果表**：切标签 / 切分量的点击同步 + rAF×2；DOM 行数；滚动到中段的 rAF。
- **载荷**：`/api/solve` 解码正文、`content-encoding` / `content-length`（线上
  字节）、CDP `Network.loadingFinished.encodedDataLength`、解码正文 SHA-256；
  用 Node `zlib.gzipSync` 重压解码正文，字节数与 `content-length` 一致。

> 说明：验收机是 headless Chromium，WebGL 由 **SwiftShader（CPU 光栅化）**
> 承担；p65 基线也在同一环境。绝对耗时不代表真机 GPU，但改前改后可比。

## 3. 改动（4 个提交）

| 提交 | 内容 |
|---|---|
| `d1ea67b` | **内力图端力索引**：`loads.js` 新增 `buildEndForceIndex` / `buildMemberForceIndex`，`viewport.js` 在进入 9800 构件循环前建一次 Map。原来每根构件要 `memberForces.find`（9800×9800）+ 端力表线性扫（同样 9800×9800）。索引与 find/线性扫逐条等价（重复 id 取第一条、分量过滤、坏表报同一句原因）。 |
| `90da037` | **表格**：荷载表 2450 行 × 9800 构件的 `members.find` 改为一次 `id → member` Map；29,400 行分量表的行数据按 `cases` 对象缓存（WeakMap，新结果自动失效），去掉逐行 `{...row}` 复制与比较器里的 `localeCompare`；`readEndForceTable` 按 `localEndForces` 对象缓存解析。 |
| `2a0bfd9` | **载荷 gzip**：`src/solve.ts` 新增 `encodeSolveResponse`（>64 KiB 且客户端接受 gzip 才压；小响应 / `identity` / `q=0` 原样）。两条 `/api/solve` 路由都改用它；其它端点仍走 `json()`。 |
| `6e450cd` | **内力图顶点压缩**：`compressLinearStations` 验证桩号共线后只保留端点（符号翻转时保留翻转前后的原桩号）。线性内力下 10 段折线与 1 段完全重合、颜色只按正负两色，所以外观等价，单构件三角形 20 → 2（同号）/ 6（跨零翻转；本算例 70% 跨零）。 |

## 4. 实测：结果视图

| 操作 | 改前（p65，`bd7e532`） | 改后（`6e450cd`） | 变化 |
|---|---:|---:|---:|
| 切「弯矩 M_z」点击同步 | 1,605.6 ms | **1,253.1 ms** | −22% |
| 切「弯矩 M_z」点击 → rAF×2 | **21,107.2 ms** | **6,124.8 ms** | **−71%（3.4×）** |
| M_z 最长任务 | 16,254 ms | **4,860 ms**（另有 1,260 ms） | **−70%** |
| 切「原始模型」点击同步 | 15.1 ms | 25.6 ms | 同量级 |
| 切「原始模型」点击 → rAF×2 | 1,565.0 ms | **1,042.7 ms** | −33% |

补充（同一次会话，`p70-metrics.json`）：单独一次诊断在改前测得 M_z 22.1 s
（同一提交内不同次运行有 ±1–2 s 波动）；改后第二遍切 M_z（表格已热）
4.5–5.4 s，说明剩余成本与"是否第一次打开表格"无关，主要是画布渲染。

### 4.1 剩余 4.86 s 在哪里（如实）

- `p70` 同时记录了 **CDP CPU profile**（改后）：M_z 点击窗口内 JS 自耗约
  0.7–1.3 s（`internalForceFlag` / `forceFlagQuads` / `curveSegments` /
  面板 `renderDom`），随后 4–5 s 的样本里**没有任何 JS 函数**，只有
  native/GPU 等待；
- 「原始模型」= 同场景、无内力填充，仍要 **1.0 s**（947 ms 长任务）；
- 把画布视口缩到 640×400（1/4 像素）时 M_z 从 5.2 s 降到 **2.7 s**；
- 把每构件三角形从 196k 降到约 47k（同号 2、跨零 6）后，长任务从 **13.7 s → 4.9 s**。

因此结论是：**数据层（O(n²) 查找 + 逐构件建几何）已经不再是瓶颈；剩下的是
headless SwiftShader 对约 20–40k 个半透明三角形（大量重叠）的光栅化**。
本任务不改 UI 外观，不能通过减少填充/关闭透明/降 DPR 来消除。真机 GPU 上
应显著低于此值，但本环境无法给出可信数字。

## 5. 实测：结果表

浏览器（`p70`，29,400 行 = 3 工况 × 9800 构件，"按分量"视图）：

| 操作 | 改后实测（干净会话，`p70-table-focus.txt`） | p70 验收会话 |
|---|---:|---:|
| 切「结果」标签（首次/冷） | **2,560.0 ms**（271+267+445+374+661 ms 长任务） | 4,239.8 / 353.6 ms（两轮） |
| 切「结果」标签（同会话再次，缓存命中） | **84–123 ms**（无 >200 ms 长任务） | — |
| 首次选 M_z（冷构建） | **643.4 ms**（517 ms 长任务） | 641.4 ms |
| 切 V_y（另一个分量，冷） | 428.0 ms（344 ms 长任务） | 368.7 ms |
| 切回 M_z（缓存命中） | **138.6 ms**（无 >200 ms 长任务） | 157.6 ms |
| 切构件表再回结果表（缓存命中） | 87–117 ms | 113.7 ms |
| 结果表 DOM 行数 | **21 行**（虚拟列表） | 21 行 |
| 表格滚动到中段 | — | rAF×2 **142.3 ms** |

> 首次开结果表仍要 **2.56 s**：`buildResultTable` 的 3 行"最大弯矩"需要把
> 3 份端力表各解析一遍（`readEndForceTable`，9800 段/份），这是**一次性**
> 成本；解析结果已按对象缓存，同会话再切只付排序/行构造（0.08–0.12 s）。

Node 微基准（`p70-table-bench.mjs`，同一夹具、同一机器；改前 `p70-table-bench-before.txt`）：

| 表 | 改前 | 改后 |
|---|---:|---:|
| 29,400 行分量表 M_z（连续 5 次构建） | 1,033 / **515** / 517 ms（每次重扫） | **442** / 0.2 / 0.1 / 0.1 / 0.0 ms（缓存命中后近零） |
| 分量表位移（3 行） | 1.1 / 0.4 / 0.2 ms | 11.7 / 0.1 / 0.1 / 0.1 / 0.1 ms |
| 荷载表 2,450 行（旧 find 热点） | 14.1 / 11.3 / 5.5 ms | 31.9 / 21.6 / 37.2 / 3.0 / 15.5 ms（噪声大；语义见单测） |

> 关于任务描述里的"结果表每行 `asArray(document.members).find`"：**基线代码里
> 不存在**（现有结果表行只显示 `#id`，不做构件反查）。`tables.js:1267` 的
> 每行 find 属于**荷载表**（2,450 行），已改成一次性 Map。29,400 行分量表的
> 真实热点是"每次面板重绘都重扫端力表 + 排序 29,400 行"，已用缓存与排序
> 优化处理——数字见上表。

## 6. 实测：载荷（`/api/solve`）

同一次验收（`p70-metrics.json` 的 `solve`）：

| 项 | 值 |
|---|---:|
| 解码后正文 | **8,800,455 B** |
| `content-encoding` | **gzip** |
| `content-length`（线上） | **2,651,212 B** |
| 压缩比 | **3.32×** |
| CDP `encodedDataLength`（整个响应） | 2,651,459 B |
| 解码正文重压后字节数 | **2,651,212 B（与 content-length 完全一致）** |
| 解码正文 SHA-256 | `a2d3c2ff59fdd7287c6fe84d30c874e39330e2674529609615148297f3dc0e98` |
| 结果工况 / 末工况端力构件 | 恒载 / 活载 / 基本组合；9800 |
| 最大位移 | **448.2 mm**（与 p65 相同，数值语义未变） |

一致性证据链：

1. `content-length` 是 gzip 正文长度；浏览器成功 `JSON.parse` 出 3 工况 ×
   9800 构件、最大位移 448.2 mm——说明拿到的是**解压后**的完整数据；
2. 把浏览器拿到的解码正文用 `zlib.gzipSync` 重压，字节数 **精确等于**
   `content-length`（2,651,212），即解码正文就是被压缩的那份字节；
3. 服务端单测 `solve-response.test.ts` 用 `gunzipSync` 解压后
   `assert.equal(decompressed, JSON.stringify(payload))` 并 `deepEqual`，
   覆盖大响应压缩、小响应不压、`identity` / `gzip;q=0`、大小写 / `*` / 权重；
4. 数值语义未改：同一算例最大位移仍 448.2 mm、3 工况、9800 构件端力。

求解本身仍以服务端为主：点击 → 响应落地 **65.5 s**（服务端 `elapsedMs`
55.9 s）；gzip 只减少传输，不缩短求解，符合任务边界。

## 7. 测试与全量检查

| 命令 | 结果 |
|---|---|
| `node --test packages/bio-plugin-struct/client/*.test.js` | **459 pass / 0 fail**（基线 447；新增 12：端力索引 4 + 显式采样索引 2 + 桩号压缩 6） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **680 pass / 0 fail**（基线 679；新增荷载表 Map 语义 1） |
| `node --test examples/bio-demo-web/src/solve-response.test.ts` | 4 pass（gzip 内容一致性） |
| `pnpm test` | **exit 0**：包内 2548（2525 pass / 23 skip）、`packages/*/test` 259、工作台 680、示例 362 |
| `pnpm run build` | 通过（`tsc -b`） |
| `pnpm run typecheck` | 通过（21 个 test tsconfig + 措辞检查） |
| `node scripts/i18n-coverage.mjs` | **1583 / 2625 = 60.3%** |

i18n：本次没有新增 UI 文案（新加的 25 条中文都在 `*.test.js` 里，扫描器默认
跳过测试），因此覆盖率与 `bd7e532` 基线持平。任务写的 `≥60.4%` 在本分支基线
就是 60.3%（p65 文档的 60.1% 是另一个 worktree 的口径），没有因为本次改动
下降；如要提到 60.4% 需要另做文案收编（不在本任务范围）。

## 8. 截图

- `p70-01-result-table-mz.png`：29,400 行结果表（M_z 分量）首屏；
- `p70-02-mz-result.png`：弯矩 M_z 视图（填充带仍与改前同一外观）；
- `p70-03-solved.png`：显式求解落地后的整体。

## 9. 复现

```bash
cd /home/zhuoju36/software-automation/bio-wt/perf-result
pnpm run build
PORT=5178 BIO_DATA_DIR=/tmp/bio-p70 node examples/bio-demo-web/server.ts &
node docs/ui-mockups/real/p70-acceptance.mjs        # 约 5 分钟（两次求解）
node docs/ui-mockups/real/p70-table-bench.mjs        # 表格微基准
```

## 10. 遗留与下一步（按收益）

1. **M_z 剩余的 4.9 s 是 headless SwiftShader 的半透明填充光栅化**：不是
   JS/数据层。真机 GPU 预期更低，但需要在有 GPU 的环境复测；若要在本环境
   压到 <3 s，只能改渲染外观（降透明/深度写入/降 DPR）或做增量/分帧渲染，
   都超出"不改 UI 外观与交互"的边界。
2. **求解服务端 55.9 s**：本任务只压传输；求解内核/派生不在范围。
3. **首次打开结果表仍要 2.56 s**：`/api/struct/state` 快照与
   `readEndForceTable` 的首次解析（本次加了按对象缓存，之后不再重付）；
   如果先由右栏结果面板热身，表格首帧就是 0.35 s。属于面板初始化路径，
   不在本次表格算法修复内。
4. **求解结果应用阶段的 8–9 s 长任务**（本次会话出现 2 条，在 M_z 之前）：
   来自自动求解落地后的整页数据应用（含 12 次 `/api/struct/state` 大响应，
   p65 已记录），与结果视图/表格无关，留给 `perf-open` / 快照增量任务。
5. 打开阶段（树 50.6 s、画布 100.8 s）未改：`/api/state` 的 O(n²) 在
   `perf-open`。
