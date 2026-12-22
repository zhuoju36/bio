# 求解后端路线图：本地求解与远程求解

> 状态：**规划（2026-11-27，未排期）**
> 关联：[desktop-memory-strategy.md](architecture/desktop-memory-strategy.md)（wasm/原生/内存墙）、
> [npm-packaging-strategy.md](architecture/npm-packaging-strategy.md)（桌面/插件分发）。

## 1. 目标与范围

在**不改变 `StructSolverService` 契约**的前提下，引入三种可切换的求解后端：

| 后端 | 位置 | 内存上限 | 用途 |
|---|---|---|---|
| `wasm` | 浏览器/桌面 WebView worker（现状） | 4 GiB | 中小模型、无 sidecar 平台、回退 |
| `native-sidecar` | 桌面本地进程（Rust） | 机器 RAM | 大模型、多线程、离线 |
| `remote` | 服务器任务式求解 | 服务器 RAM/集群 | 超大模型、无本地算力、团队共享 |

**非目标（本期）**：浏览器内 native、WebGPU 求解、分布式 MPI、云端多后端内核混跑。

## 2. 架构总览

```
UI/工作台 → /api/solve*（现有契约）
                │
          SolveBackendRouter
          ├─ wasm-worker（现状，worker_threads）
          ├─ native-sidecar（本地进程，每平台一个二进制，IPC 流式）
          └─ remote（HTTP job API：submit / poll / stream / cancel）
                └─ 队列 → worker pool → 对象存储（结果）
```

- **后端统一接口**：`capabilities` / `estimate(model, case)`（内存、时间）/ `solve`（流式进度+分块结果）/
  `cancel` / `provenance`（backend、kernelVersion、hostMemory）。
- **路由策略**：用户显式选择 > 模型规模/内存估算 > 本地优先 > 远程溢出；无 sidecar/超限时降级 wasm 并提示。
- **结果一致性**：同一 IR + 同一 kernel 版本，三后端结果按**相对容差**对拍（不承诺 bit 级跨后端）。

## 3. 本地求解里程碑

| 里程碑 | 内容 | 产出/验收 | 估时 |
|---|---|---|---|
| **L0（现状）** | wasm worker + NDJSON + 取消 | 已有 p9 验收 | — |
| **L1 桌面外壳** | Tauri/Electron + 本地 server + wasm；安装包/签名/自动更新 | 桌面可启动、小模型可算；p140 基础项 | 1–2w |
| **L2 sidecar MVP** | `fem-sidecar` crate；NDJSON/MessagePack 请求；进度/取消；结果分块；CI 矩阵（Linux x64/arm64、macOS arm64、Windows x64；macOS x64 native 不构建） | 大模型本地求解、取消、崩溃隔离；backend 选择/降级 | 3w |
| **L3 内存治理** | 迭代法 + AMG 预条件、结果包络/流式写盘、内存预算 UI、10 万/50 万 DOF 基准 | 峰值 RSS/耗时报告；超限前置提示 | 3–4w |
| **L4（可选）** | wasm64 / N-API addon / GPU 评估 | 决策报告 | 评估 |

**验收 p140**：桌面启动 → 选择 native 后端 → 大模型静力/模态 → 中途取消 → 拔掉 sidecar 自动降级 wasm；
日志含 backend/kernelVersion/峰值内存。

## 4. 远程求解里程碑

| 里程碑 | 内容 | 产出/验收 | 估时 |
|---|---|---|---|
| **R0 契约/ADR** | 任务式 API：create job / poll / stream / cancel；SolveRequest/Result 复用；认证、租户、配额、provenance | ADR + OpenAPI 草案 + 契约测试 | 1w |
| **R1 同步 MVP** | 单机 worker；HTTP job + NDJSON 进度；超时/取消；结果对象存储 | 远程算一个模型、结果与本地对拍 | 2–3w |
| **R2 异步/队列** | 任务队列、worker pool、重试、配额、结果保留策略、多租户隔离 | 并发/排队/取消/失败重试验收 | 3w |
| **R3 安全/运维** | 传输/静态加密、审计、License、on-prem 部署、监控告警 | 安全清单 + on-prem 部署包 | 2–3w |
| **R4 混合路由/UX** | 本地优先、超大自动远程、配额/成本提示、失败回退 | 路由策略验收；用户可见后端与限额 | 2w |

**验收 p141**：远程提交/轮询/流式/取消/结果下载/配额拒绝；
**p142**：本地优先 → 超大模型自动走远程 → 远程失败回退本地 → provenance 标注。

## 5. 契约与改造点

- `StructSolverService` 增后端元数据（不破坏 `solverId/solverVersion/supportedTypes`）。
- 结果 provenance 增：`backend: 'wasm'|'native'|'remote'`、`kernelVersion`、`hostMemory`、remote `jobId`。
- `/api/solve*` 增可选 `backend` 参数与 job 状态查询；remote 增幂等键（同一输入复用结果）。
- AI `struct.run` 不变；provenance 记录后端，报告/计算书引用同一字段。
- UI：后端指示、内存/时间估算、远程登录/配额、降级提示。
- 测试：同一模型三后端对拍（位移/反力/模态相对容差）、取消/超时、远程断线重连与结果幂等。

## 6. 排期建议（与当前队列的关系）

当前队列：P5.2b（实体材料非线性/阶段化）→ 工程质量（i18n/clippy/fmt/脚本/性能）。
建议求解后端路线图在**工程质量之后**启动：

```
M0 ADR+接口（1w）
 → L1 桌面打包（2w） → L2 sidecar MVP（3w） → L3 内存治理/基准（3–4w）
 → R0 远程契约（1w） → R1 远程 MVP（2–3w） → R2 队列（3w） → R3 安全/on-prem（2–3w）
 → R4 混合路由（2w） → L4 评估
```

优先级：**L1/L2（本地大模型）> R0/R1（远程可用）> L3/R2/R3（规模与运维）> R4**。

## 7. 风险登记

1. **跨平台构建/签名**：sidecar 4–5 目标、macOS 公证、Windows 签名；CI 矩阵成本。
2. **版本兼容**：sidecar 内核版本 ↔ IR schema ↔ 适配包；启动时校验并拒绝不匹配。
3. **三后端结果一致性**：直接法/迭代法浮点差异、收敛口径；需明确相对容差。
4. **远程数据合规/许可**：模型上传、租户隔离、数据保留；on-prem 选项必须有。
5. **内存估算准确性**：低估导致 OOM；需预留安全系数与 watchdog。
6. **运维复杂度**：队列/多租户/配额/计费；建议先单租户 on-prem。

## 8. 验收汇总

| 验收 | 覆盖 |
|---|---|
| p140 | 桌面本地：wasm/native 切换、取消、降级、大模型 |
| p141 | 远程：提交/轮询/流式/取消/配额/结果下载 |
| p142 | 混合路由：本地优先、超大远程、失败回退、provenance |
| 对拍 | 同模型三后端位移/反力/模态相对容差 |
