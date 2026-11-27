# 桌面部署与 femrs 内存墙评估

> 结论：**桌面部署可以突破内存墙，但前提是大模型不再走 wasm32，而是原生 femrs
> sidecar（64 位进程）**；原生只解除地址空间限制，不自动解决直接法分解填充与
> 结果存储的内存，需要配合迭代求解/流式结果/预算提示。

## 1. 墙在哪里

| 层 | 限制 | 现状 |
|---|---|---|
| wasm32 线性内存 | 最大 4 GiB（V8/Node 同） | femrs 以 `--target nodejs` wasm 运行在 worker_thread |
| Node JS 堆 | 默认 old-space ~4 GB（可调 `--max-old-space-size`） | 适配层把位移/速度/加速度三条全长历史放进 JS 数组 |
| 结果拷贝 | wasm 内存 + JS 数组各一份 | 时程结果尤其明显 |
| 直接法稀疏分解 | 填充（fill-in）随 DOF/带宽快速增长 | femrs 走稀疏 LDLᵀ |
| 适配层预算 | 已提示 128 MB 预警 | 1000 结点 × 6000 DOF × 10000 步 ≈ **1.44 GB**（三条历史） |

所以"内存墙"是**两层**：wasm 的 4 GiB 硬顶 + 结果/分解的算法内存。

## 2. 三条路径对比

| 路径 | 内存上限 | 性能 | 工程成本 | 适用 |
|---|---|---|---|---|
| **A. wasm32（现状）** | 4 GiB/进程 | 好 | 已就绪 | 浏览器/中小模型 |
| **B. 原生 sidecar（推荐）** | 机器 RAM（64 位） | 最好（无 wasm 边界、可多线程） | 中：新 crate + IPC + 打包签名 | 桌面大模型 |
| **C. wasm64** | 理论 16 EiB | 中 | 高：工具链/bindgen/Node 支持未成熟 | 观望 |
| **D. N-API addon** | 机器 RAM | 最好（进程内） | 中高：每平台二进制、崩溃隔离差 | 可选 |

## 3. 桌面架构建议（Tauri/Electron 通用）

```
[桌面外壳 Tauri/Electron]
   ├─ WebView: bio Web 前端（现有）
   ├─ 本地 server（Node 或 Rust 内嵌）：/api/*（现有）
   └─ femrs sidecar（Rust 原生，每平台一个二进制）
        ← NDJSON/MessagePack 请求（模型、工况、选项）
        → 流式进度 / 分块结果（位移、内力、包络）
        ← 取消（SIGTERM/协议 cancel）
```

- sidecar 独立进程：崩溃不拖垮 UI；可限制内存/线程（cgroup/Job Object/rlimit）。
- IPC 协议要**二进制分块**，不要一次 JSON 序列化千万 DOF 结果。
- 同一份 Rust 代码保留两个 target：`fem-wasm`（浏览器/小模型）+ `fem-sidecar`（桌面/大模型）。
- wasm 保留为回退：小模型/无 sidecar 时自动降级，并在 UI 标注。

## 4. 原生只解决"地址空间"，还要做的

1. **求解器策略**：大模型默认迭代法（CG + AMG 预条件），直接法保留给中小模型；
   matrix-free / 分块装配；混合精度（f32 迭代 + f64 校核）可选。
2. **结果治理**：时程只存用户关心的 DOF/包络；全长历史流式写盘（列式）；
   结果分块回传，UI 按需加载。
3. **内存预算**：UI 在求解前估算 DOF/带宽/结果大小，超阈值提示选迭代/裁剪/减少步数。
4. **基准**：10 万 / 50 万 DOF 的静力/模态/时程实测（时间 + 峰值 RSS），决定 sidecar
   内存上限与默认求解器。
5. **打包**：各平台 sidecar 签名/公证；升级与内核版本写进 provenance。

## 5. 分阶段

- **D1（1–2w）**：`fem-sidecar` crate（复用 fem-core），stdin/stdout NDJSON 协议 + 取消；
  桌面外壳能拉起并跑一个静力算例。
- **D2（2–3w）**：结果流式/分块；适配层 `bio-struct-solver-femrs` 支持 native 与 wasm
  双后端；UI 后端选择与降级提示。
- **D3（3–4w）**：迭代求解器/AMG、结果裁剪、内存预算、10 万/50 万 DOF 基准。
- **D4（评估）**：wasm64 / N-API addon 是否值得。

## 6. 回答"能不能突破内存墙"

- **能**：桌面 + 原生 femrs sidecar 把 4 GiB wasm 墙和 JS 堆耦合一起去掉，
  内存上限变成机器 RAM（64 位），性能也更好。
- **但不是免费的**：直接法分解填充、时程结果存储仍会吃内存；不配迭代/流式/裁剪，
  只是把墙从 4 GB 推到几十 GB 而已。桌面部署应同时做"求解器策略 + 结果治理"。
