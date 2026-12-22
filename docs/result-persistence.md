# 求解结果的服务端持久化（P150）

> 当前的统一磁盘格式说明见 [结构持久化存储 Schema 说明](struct-persistence-schema.md)；
> 本文专注于结果持久化的生命周期、合并与限制。

## 现状：结果以前只活在内存里

结果不是文档内容（ADR-0017 §一）：它按 `inputHash` 绑定输入，从不写进
`project.json`。P150 之前，一次求解的结果只在两处：

- 服务端工作台的 `#lastRun`（`StructWorkbench`，进程内存）；
- 浏览器 store（刷新即丢）。

于是**进程重启**、或一次普通 `open`（会清结果缓存）之后，结果就没了；即使输入
一个字都没改，用户也必须重新求解。磁盘上只有 `project.json` 的输入，没有任何
结果文件。

P150 起，**每个工况求解完成即把结果写到服务端磁盘**。服务端文件是权威；
浏览器 IndexedDB 只做缓存（本任务未实现，见文末「未做」）。

## 存储位置

| 场景 | 路径 |
|---|---|
| 默认 | `<BIO_DATA_DIR>/struct-results/<guidSafe>/<inputHash>.bin.gz` |
| 覆盖根目录 | `BIO_RESULTS_DIR=<dir>`（优先于默认） |

`guidSafe` 只保留 `[A-Za-z0-9._-]`，其余字符逐个替换 `_`（例如
`1ydcPvT2L0tfHBu7$1_Ghd` → `1ydcPvT2L0tfHBu7_1_Ghd`）。`..`、绝对路径、
含 `..` 路径段的 guid 一律拒绝；hash 只接受十六进制。最终路径必须落在
`resultsRoot` 内，且不跟随符号链接（guid 目录或结果文件是 symlink 时拒绝写、
读按无效处理）。

## 文件格式（服务端内部缓存，跨 Node 大版本失效）

```text
gzip(
  "BIORS1\n" +
  JSON.stringify({ formatVersion: 1, nodeMajor, savedAt, guid, inputHash }) + "\n" +
  v8.serialize(run)
)
```

- 选 `v8.serialize` 是为了**原样保住 `Float64Array`**（位移、反力、振型、时程
  历史）与嵌套对象。`JSON.stringify` 会把 TypedArray 变成 `{"0":…}` 对象，读回
  来要逐字段重建，既慢又容易漏字段。
- 代价：v8 序列化格式**只在同一 Node 大版本内有效**。header 记
  `nodeMajor`；与当前进程不一致时按坏文件处理（删除 + warning），不会把一份
  读不懂的数据当成结果。
- 因此它**不是跨语言 / 长期归档格式**：不能拿给 Python/其它工具读，也不承诺
  跨 Node 大版本可读。要长期保存请用「导出」端点（CSV/模型），不要复制缓存文件。

读取校验：魔数、header JSON、`formatVersion`、`nodeMajor`、header 里的
guid/hash 与请求一致、正文 `v8.deserialize` 成功、正文 `run.inputHash` 与请求
一致。任何一条失败 → 删除坏文件、返回 `null`、调用方记 warning，**不抛异常**
（打不开一份坏缓存不能反过来让项目打不开）。文件不存在是正常状态（没有结果），
不记 warning。

写盘是原子的：同目录临时文件 `.<name>.<pid>.<rand>.tmp` → `rename`。读者要么
看到旧文件、要么看到完整新文件，不会读到半截。

## 一个 inputHash 一个文件 + 按工况合并

每次求解写盘都是 **读旧文件 → 合并 → 原子写回**，而不是每次写一个新碎片：

- 路径固定 `<guid>/<inputHash>.bin.gz`；
- `cases` / `combinations` / `statuses` / `problems` 按**名字 union**，新 run
  覆盖同名条目；其余工况保留；
- `statuses` 有一个刻意的例外：部分工况求解时，求解器会把**这次没跑**的工况
  标成 `not-run`。如果它在旧文件里是 `finished`、而新 run 的
  `cases`/`combinations` 里并没有产出这条工况的结果，就保留旧的 `finished`——
  否则工况数据在、状态却显示"未运行"，界面会把它藏起来。真正失败
  （`could-not-start` / `not-finished`）不保留，用户必须看到；
- 顶层字段（`solverId`、`dofs`、`analysisType`、`derivedFingerprint`、
  `elapsedMs`、`ranAt`、`caseName`、`skippedCombinations`、`warnings`）与
  `result.provenance` 取**新** run——它们描述"最近一次求解"，合并会制造一份没有
  真实出处的混合记录；
- `inputHash` 不同**拒绝合并**，直接返回新 run（不同输入的结果混在一起会让
  "这份结果对应哪份模型"无法判定）。

效果：

| 用户动作 | 磁盘结果 |
|---|---|
| 只解「恒载」 | 文件包含恒载；同一输入下之前算过的其它工况保留 |
| 再解「活载」 | 文件包含恒载 + 活载 |
| 「全部求解」 | 文件包含全部工况，同名以本次为准 |
| 改模型后再求解 | 新 inputHash = 新文件；旧文件保留（撤销回去可恢复） |

## 生命周期

| 事件 | 行为 |
|---|---|
| `/api/solve` 成功 | `adoptRun(run)` 后按当前文档 guid + `run.inputHash` 合并保存；**保存失败只 warning**，求解响应照常成功 |
| 打开项目（`/api/struct/open`、文件页 `/api/struct/document/open`） | 成功后计算当前 `hashAnalysisModel(service.derivedModel().model)`，`loadRun` → `adoptRun`；**在响应之前完成**，保证随后 `/api/struct/state` 能看到结果。找不到文件 = 正常"无结果" |
| 文档编辑 / 换工作区 | **不删旧 hash 文件**：撤销回去时同一个 inputHash 还能恢复；旧文件交给 GC/配额淘汰 |
| 清空结果（`/api/struct/results/clear`，即解锁确认删除） | **先删当前 inputHash 文件，成功后才清内存**；删文件失败返回 500，内存结果与模型锁保持不动（客户端解锁流程因此保持锁定，不会静默成功） |
| 删除单/多工况（`/api/struct/case-results`） | **先删当前文件、再删内存、再按删除后的 `service.result()` 重写**；没有剩余结果就只删不写。磁盘删除失败 → 内存不动；重写失败 → 回滚内存并尽力写回旧文件 |
| 启动 | `pruneResults` 一次；每次成功保存后也会 prune |
| 换 profile | 门面是进程级的，目录不变；新 profile 自己打开文档时按同一套 hash 恢复 |

**解锁删除结果 = 内存 + 磁盘一起删。** 这是本任务明确的行为契约：客户端在
「有结果时解锁」先确认"解锁并删除结果"，调用 `/api/struct/results/clear`，
成功后才 `requestLock(false)`；失败则保持锁定、结果不动。服务端如果不删磁盘
文件，重启就会把用户已经删掉的结果"复活"，等于解锁没删干净。删除单/多工况
同理：任何失败路径都不允许出现"内存删了、磁盘还在"。

### 并发

结果是"读旧 → 合并 → 写回"的读改写。求解保存、清空、删工况可能在不同路由里
交错触发；接线层用一个进程内 Promise 队列把所有磁盘操作串行化，避免同一
guid/hash 的两个读改写互相覆盖。服务端同一时刻只解一次，队列实际很短。

## 配额与 GC

| 配额 | 默认 | 覆盖 |
|---|---|---|
| 每个 guid 保留最近多少个 inputHash | 3 | `BIO_RESULTS_KEEP_HASHES` |
| 全部结果合计字节上限 | 512 MiB | `BIO_RESULTS_MAX_BYTES` |

`pruneResults` 先按 guid 保留最近 N 个文件（按 mtime），再从最旧的开始删到
全局上限以内。`BIO_RESULTS_*` 的非法值（0、负数、小数、非数字）**回落默认值**
而不是让服务起不来：结果缓存是体验设施，一个写错的 env 不该变成启动失败。

## 为什么浏览器 IndexedDB 只做缓存

服务端磁盘是权威：它跨浏览器、跨设备、多标签页一致，而且浏览器清站点数据不会
丢结果。IndexedDB 只适合做"秒开"的本地镜像（离线 / 减少一次往返），任何缓存
命中都必须拿服务端的结果/哈希校验，不能把缓存当成事实来源。

**本任务未实现客户端缓存**：本任务只落服务端；浏览器仍从 `/api/struct/state`
拿结果。IndexedDB 缓存是后续任务，届时必须带 `guid + inputHash` 并接受服务端
结果覆盖。

## 限制

1. **施工阶段结果（staged）暂不持久化**：`StagedAnalysisRun` 是另一个缓存槽，
   绑定 `hashStagedAnalysis`，与一次性结果的 `hashAnalysisModel` 不能互相顶替；
   本任务只覆盖一次性 `AnalysisRun`（静力 / 模态 / 屈曲 / 时程 / 反应谱 /
   非线性 / P-Δ / 弧长法都在它的 `cases` 里）。阶段结果重启后仍需重算。
2. **v8 格式非跨语言、跨 Node 大版本失效**（见上）。
3. **大结果写盘成本**：每次求解会 `v8.serialize` + gzip 整份合并结果。时程
   逐帧位移等大数组可能到数百 MB；当前**每次求解写一个合并文件**，不按帧拆写，
   GC 控制版本数（默认 3）与总字节（512 MiB）。如果输入不变只是重复求解，
   合并后文件大小基本不变；但每次都要付出一次序列化 + 压缩 + rename 的代价
   （求解响应会等这次写盘）。当前不做增量/分块写。
4. **Node 版本升级后旧缓存全部失效**：按坏文件删除，用户需要重新求解（输入文档
   不受影响）。
5. **只有本进程能理解队列**：多实例共享同一个 `BIO_RESULTS_DIR` 时，各实例的
   写队列互不可见，读改写可能交错。当前部署是单实例；多实例要共享结果目录需
   另行加文件锁。
6. **结果文件不是用户资产**：不要手动编辑/提交；需要交付请用导出端点。

## 验收

真机验收脚本：`docs/ui-mockups/real/p150-acceptance.mjs`（端口 5212，
`/tmp/p150-*` 隔离，`BIO_DATA_DIR=/tmp/p150-data`）。覆盖：

1. 三层框架示例求解恒载、活载，结果目录出现 `.bin.gz`；
2. **重启服务**后只打开项目、不点求解，`/api/struct/state` 的 `run` 存在且两条
   工况都在，`/api/struct/frame-stress?case=恒载` 200；
3. 删除单工况后重启，只剩未删的工况（不复活）；
4. 锁定 → 清空结果（解锁确认删除语义）→ 磁盘文件删除 → 重启后无结果；
5. 记录文件大小、保存/恢复耗时、浏览器控制台 0 非预期 error。
