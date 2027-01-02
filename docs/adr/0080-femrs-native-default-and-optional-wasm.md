# ADR-0080：fem-rs 原生 Sidecar 默认分发与 WASM 可选化

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已实施（阶段 1：`fem-rs` 原生 npm 打包发布链路 + `bio` 运行时解耦与自动发现；阶段 2：`fem-rs v0.3.8` 全平台发包并完成 `bio-suite-struct` 依赖与 E2E 切换）
- **日期**：2026-12-25
- **影响**：`fem-rs`（`scripts/prepare-native-npm-pkg.mjs`、`.github/workflows/release-native.yml`）、`bio`（`bio-struct-solver-femrs`、`bio-cli`、`examples/bio-demo-web`、`bio-suite-struct`）。**不改变求解数学公式、IR schema、HTTP 契约与 sidecar v2 协议。**
- **关联**：[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（专业套件按需安装）、[ADR-0076](0076-post-rsa-audit-remediation.md)（native-first 策略与 macOS x64 退役）、[solve-sidecar.md](../solve-sidecar.md)

---

## 背景

此前从 npm 安装 `@building-in-one/bio` 与 `@building-in-one/bio-suite-struct` 时：

1. `@building-in-one/bio-suite-struct` 强依赖 `@building-in-one/fem-wasm`，默认只安装 WASM 内核（受 4 GiB 内存上限与单线程限制，且不含部分原生专有特性）；
2. 原生 `femrs --sidecar-v2` 二进制仅发布于 `zhuoju36/fem-rs` GitHub Releases，未以 npm 平台包分发，用户需手工下载并放到 `~/.bio/runtime/femrs/` 或配置 `FEMRS_SIDECAR_BIN`；
3. `FemrsSolverPlugin`、`createSolveService`、`parseSolveWorkerInput` 与 `server.ts` 均把 `FEMRS_MODULE`（WASM）作为**必选前提**——即便本机已具备可用的原生 `femrs` sidecar，未安装 WASM 仍无法启动求解。

目标体验：**主流桌面平台从 npm 安装即默认具备原生 `femrs --sidecar-v2` 求解能力（免手工下载、免 `postinstall` 脚本），同时将 `@building-in-one/fem-wasm` 降级为按需安装的可选回退包。**

---

## 决策

### 1. `fem-rs` 原生平台 npm 包矩阵（无 `postinstall`）

在 `fem-rs` 侧新增 `scripts/prepare-native-npm-pkg.mjs`，并在 `.github/workflows/release-native.yml` 的 `v*` tag 发布（及手动 `workflow_dispatch` 开启 `publish_npm: true`）时，同步发布以下平台包到 `@building-in-one` scope：

| npm 包名 | `os` | `cpu` | 二进制路径 | 构建基线 |
|---|---|---|---|---|
| `@building-in-one/fem-native-linux-x64` | `["linux"]` | `["x64"]` | `bin/femrs` | `ubuntu-22.04`（glibc 2.35） |
| `@building-in-one/fem-native-win32-x64` | `["win32"]` | `["x64"]` | `bin/femrs.exe` | `windows-latest` |
| `@building-in-one/fem-native-darwin-arm64` | `["darwin"]` | `["arm64"]` | `bin/femrs` | `macos-latest`（ARM64） |

- 每个包导出 `index.cjs`（`binaryPath`、`platform`、`arch`、`version`、`protocolVersions`）与 `index.d.ts`，以及 `VERSION.json`、`LICENSE`、`README.md`。
- 不使用 `postinstall` 脚本：完全遵循 npm / pnpm 原生 `os`/`cpu` 过滤机制，兼容 `--ignore-scripts` 与国内 npm 镜像源。
- `darwin-x64` 按 ADR-0076 决议不构建原生包；无原生包平台由 npm 静默跳过，不会中断安装。

### 2. `bio` 侧四级原生二进制探测优先级

`resolveFemrsSidecarBinary()`（`packages/bio-struct-solver-femrs/src/sidecar-client.ts`）按以下确定顺序查找原生 `femrs` 二进制，返回 `source: 'config' | 'env' | 'cache' | 'npm' | 'missing'`：

1. `config`：显式插件配置 `femrsSidecarBin`；
2. `env`：环境变量 `FEMRS_SIDECAR_BIN`；
3. `cache`：默认用户缓存目录（Linux/macOS `~/.bio/runtime/femrs/femrs`，Windows `%APPDATA%\BiO\runtime\femrs\femrs.exe`）；
4. `npm`：按当前 `process.platform` + `process.arch` 从 `node_modules` 及外部套件目录（`~/.bio/suites/*`）解析 `@building-in-one/fem-native-<platform>-<arch>` 中的 `bin/femrs(.exe)`。

同时 `bio-cli` 的 `resolveBundledWasmEnv()`（`packages/bio-cli/src/paths.ts`）与 `server.ts` 的套件采纳钩子同步探测并注入原生二进制路径。

### 3. 解除 WASM 必选假设（“至少有一个内核即可求解”）

- **`FemrsSolverPlugin`**（`packages/bio-struct-solver-femrs/src/plugin.ts`）：不再要求 `femrsModule` 必须存在；按可用性组装 `[native?, wasm?]`，仅在两者均缺失时抛可操作错误。
- **`SolveWorkerInput` / `SolveSidecarRequest`**（`examples/bio-demo-web/src/solve-{worker,sidecar}-protocol.ts`）：`femrsModule` 改为可选字段；校验要求 `femrsModule` 与 `femrsSidecarBin` **至少提供其一**。
- **`createSolveService`**（`examples/bio-demo-web/src/solve-service.ts`）：允许仅传 `sidecarBinaryPath`（无 `modulePath`）启动纯原生后端；若无 WASM 回退且原生握手失败，立即抛出 `SolveKernelUnavailableError` 并提示排查或可选安装 `@building-in-one/fem-wasm`。
- **`server.ts`**：启动告警与 `startBackendSolve()` 门禁均改为“原生与 WASM 均缺失时才拦截”；同时保留原生+WASM 共存时的 `auto`（native-first）回退行为。

### 4. 分阶段切换 npm 依赖声明（保持 `pnpm --frozen-lockfile` 零断链）

由于 `bio` CI 使用 `pnpm install --frozen-lockfile`，需先在 `fem-rs` 侧发布首批 `@building-in-one/fem-native-*` 包到 npm registry，再切换 `bio-suite-struct` 依赖：

- **阶段 1（本次落地）**：
  - `fem-rs` 落地 `prepare-native-npm-pkg.mjs` 与 `release-native.yml` 的 `publish-npm-native` 作业；
  - `bio` 落地上述全部运行时解耦、npm 原生包自动发现与单测；`bio-suite-struct/package.json` 暂维持当前 lockfile 可解析状态。
- **阶段 2（`fem-rs v0.3.8` 已发布全部平台原生包，已落地）**：
  - 已将 `packages/bio-suite-struct/package.json` 切换为：
    - `optionalDependencies`: `@building-in-one/fem-native-{linux-x64,win32-x64,darwin-arm64}`（`^0.3.8`，默认按平台安装 1 份原生 sidecar）；
    - `peerDependencies` + `peerDependenciesMeta.*.optional = true`: `@building-in-one/fem-wasm`（`^0.3.8`，默认不下载，用户/无原生平台按需 `npm i @building-in-one/fem-wasm`）；
  - 已同步刷新 `pnpm-lock.yaml` 与真实安装生命周期 E2E 断言。

---

## 备选方案与权衡

- **把 `@building-in-one/fem-wasm` 放进 `optionalDependencies`**：npm 仍会在所有平台默认下载 WASM，无法实现“默认只装原生 sidecar、WASM 可选安装”；采用 `optional peerDependencies` 才能真正默认不下载，且支持用户随时按需安装。
- **在 `postinstall` 里下载 GitHub Releases 二进制**：易受国内网络波动与 `--ignore-scripts` 阻断；使用 npm 平台 `optionalDependencies` 复用 npm/镜像站分发通道与 SHA 完整性校验，体验最稳定。
