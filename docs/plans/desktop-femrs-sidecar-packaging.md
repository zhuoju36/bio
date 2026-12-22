# 桌面版打包原生 femrs `--sidecar` 实施计划（M4）

> 状态：**规划，未实施**
> 基线：`bio` 本地 `main` @ `1e16c2b5`；`fem-rs` 本地 `4119d83`（`v0.1.0-27-g4119d83`）
> 范围：把原生 `femrs` sidecar 作为桌面安装包的一部分随包分发，并打通"发现 → 注入 → 版本闸门 → 回退"的运行链路。
> 不在范围：在 `fem-rs` 仓库内加功能；把 `AnalysisModel` 映射到原生 sidecar 请求并替换 WASM 求解路径（见 §4.7，需单独立项）。
> 关联：[desktop-memory-strategy.md](../architecture/desktop-memory-strategy.md)、[roadmap-solve-backends.md](../roadmap-solve-backends.md)、[solve-sidecar.md](../solve-sidecar.md)、[native-occt-packaging.md](../native-occt-packaging.md)、[file-io-contract.md](../file-io-contract.md)。

> 里程碑口径说明：本仓库没有一份名为"桌面 M4"的独立计划文档。本文按任务上下文把 M4 理解为"桌面原生 femrs sidecar"；`docs/file-io-contract.md` 记录的 M2（保存/另存为）、M3（最近打开/拖放/原生对话框）已完成。§5.6 的并行性按"与文件 IO 的 M2/M3 工作并行"判断。

> **2026-12-22 平台同步**：`fem-rs` 已取消 macOS x64 native 构建（`74b4cac`），当前 native 目标为 Linux x64、Windows x64、macOS arm64。本文的平台矩阵、目录布局和打包方案已按此更新。`bio` 的 `electron-builder.yml` 仍同时配置 macOS arm64/x64，本次只同步计划文档、未改桌面构建配置；若保留 x64 桌面目标，该目标没有 native sidecar，应走 WASM 回退。除平台策略外，本文其余现状仍按原编写基线。

## 0. 结论摘要

1. **现有发布能力覆盖桌面矩阵中的三个 native 目标**：Linux x64、macOS arm64、Windows x64 都有 `fem-rs` `release-native.yml` 的目标与归档；macOS x64 native 已于 2026-12-22 取消。Linux arm64、Windows arm64 与签名/公证仍缺，macOS universal 不再作为 native 目标。当前 `electron-builder.yml` 仍列出 macOS x64 桌面目标，该目标没有 native sidecar，只能走 WASM 回退。
2. **不能假设资产已经可用**：本机 `fem-rs` 的 git tag 只见 `v0.1.0` 与 `wasm-latest`，而 Cargo/npm 版本已是 `0.1.1`；`release-native.yml` 只在 `v*` tag 或手动 `publish_latest` 时发布，资产名不带版本号。落地前必须确认并固定一个**不可变**的 fem-rs 发布标签（建议为桌面所使用的内核版本单独打 release），不要用滚动的 `native-latest`。
3. **推荐"构建期固定 + 随包携带"**：在 bio 仓放一份 femrs 版本锁文件（tag + 每目标资产名 + SHA-256），CI 下载并校验，stage 到 `resources/femrs/<platform>-<arch>/femrs[.exe]`，由 `extraResources` 带进安装包；运行时由桌面壳把绝对路径注入 `FEMRS_SIDECAR_BIN`。**不要把二进制放进 asar**，也不要依赖用户目录缓存。
4. **当前桌面应用的服务端链路里已经有 femrs 的"发现/状态"代码，但没有原生求解路径**：`FemrsSolverPlugin.solve()` 仍走 WASM，`getSidecarClient()` 未被调用；服务端 `/api/solver/sidecar` 只报告可用性。插件构造函数还要求 `FEMRS_MODULE`（WASM）存在。因此**只做打包不会改变求解性能/内存行为**，M4 若以"大模型走原生"为验收，必须另加求解路由工作。
5. **macOS native 改为 arm64-only 后，双架构风险变为“x64 包不能误带 arm64 sidecar”**：`fem-rs` 不再产出 `darwin-x64`；`electron-builder.yml` 当前仍同时出 arm64 与 x64 两个 app，而 `extraResources` 静态生效。若保留 x64 桌面包，必须按架构拆分打包（arm64 带 native，x64 走 WASM 回退）；否则应从桌面端移除 x64 目标。不能再采用“同时携带两个 native target”的方案。
6. **需要补的代码闸门**：`FemrsSidecarClient` 当前不校验 `protocolVersion` / `kernelVersion`（缺失还各自有默认值 1 / `unknown`）；桌面壳的 env 构造目前也没有 femrs 字段。两者都需要新增并测试。
7. 签名/公证、Electron/electron-builder 版本固定、Linux glibc 基线、法务声明更新是发布前必须处理的缺口（§5、§7）。

## 1. 现状

### 1.1 桌面打包链

- `packages/bio-desktop/scripts/stage-desktop.mjs`
  - 清理并生成 `stage/`；把 `dist/`、`build/`、仓库法律文件拷入 `stage/app/`，写一个无 workspace 依赖的 `app/package.json`。
  - 用 `pnpm deploy --prod --legacy` 把 `@building-in-one/bio-server` 部署到 `stage/resources/server/`，把 `@building-in-one/bio-suite-modeling` 部署到 `stage/resources/bundled-suites/`；清理 `.bin`/`.pnpm`，并**拒绝未展平的符号链接**（Windows 打包会丢链）。
  - 目前 `stage/resources` 下只有 `server` 与 `bundled-suites`，没有显式随包的原生可执行 sidecar。
- `packages/bio-desktop/electron-builder.yml`
  - `directories.app: stage/app`、`asar: true`。
  - `extraResources` 目前只有 `stage/resources/server → server`、`stage/resources/bundled-suites → bundled-suites`。
  - 目标：mac `dmg`/`zip` 的 `arm64` + `x64`；Windows `nsis`/`zip` 的 `x64`；Linux `AppImage`/`tar.gz` 的 `x64`。
  - `publish` 指向 GitHub `zhuoju36/bio`（`releaseType: prerelease`），但 nightly 实际以 `--publish never` 打包、再由独立 job 发布。
- `.github/workflows/nightly-desktop.yml`
  - 每日北京时间 02:00（UTC 18:00）在 `ubuntu-latest` / `windows-latest` / `macos-latest` 上：安装依赖 → `pnpm run build` → `stage-desktop.mjs --version <nightly>` → 在 `packager-tmp` 里 `npm install electron electron-builder`（**未固定版本**）→ 以 `CSC_IDENTITY_AUTO_DISCOVERY=false` 调 electron-builder → 上传安装包与 `latest*.yml`。
  - `publish-nightly` 汇总所有平台产物、生成 `SHA256SUMS.txt`，更新滚动 tag `nightly-desktop` 的 Pre-release；发布说明明确写了产物**未签名**，macOS 需 `xattr -cr`。
  - 没有独立的桌面稳定版发布 workflow。
- `packages/bio-desktop/package.json`：`version: 0.1.1`，桌面壳本身无 `dependencies`；Electron 由 CI 临时安装。
- 版本闸门 `scripts/check-release-version.mjs` 管的是 publishable workspace 包；桌面壳是 `private`，其版本由 `stage-desktop.mjs --version` 或 `package.json` 决定。

### 1.2 运行时链路（当前）

- `packages/bio-desktop/src/main.ts`：取 `process.resourcesPath`；用 `resolveDesktopServerEntry` 找到 `resources/server/dist/server.js`；以 `ELECTRON_RUN_AS_NODE=1` 拉起服务端子进程；只注册了原生文件对话框 IPC。
- `packages/bio-desktop/src/runtime.ts` 的 `buildDesktopServerEnv`：在 `process.env` 基础上注入 `PORT`、`BIO_DATA_DIR`、`DATA_DIR`、`BIO_SUITES_DIR`、`BIO_DESKTOP=1`、`BIO_DESKTOP_VERSION`，以及缺省时 `BIO_LOCAL_FILE_ROOTS=homedir()`；**没有 femrs 相关变量**。
- 服务端 `examples/bio-demo-web/server.ts`：
  - `FEMRS_MODULE`（WASM 路径）按 `FEMRS_MODULE` 环境变量 → 仓库/相对候选 → `@building-in-one/fem-wasm` 解析；最近一次提交 `1e16c2b5` 增加了从已安装套件目录补查，用来支持套件自带 `fem-wasm`。
  - 引入 `resolveFemrsSidecarBinary` 并提供 `GET /api/solver/sidecar`，返回 `{ available, source, binaryPath, backend: 'native-sidecar' | 'wasm-fallback' }`。该端点用默认参数解析（只读环境变量与用户缓存），**不读取求解器插件配置**。
- 求解器插件 `packages/bio-struct-solver-femrs/src/plugin.ts`：
  - 配置字段 `femrsModule`、`femrsSidecarBin`、`femrsBackendPolicy`、`gravity`（不暴露规范版本）。
  - 构造时要求 `femrsModule` 或 `FEMRS_MODULE` 存在，否则直接抛错（WASM 目前是必需的）。
  - `resolveFemrsSidecarBinary` 只在构造时解析一次，优先级 `配置 femrsSidecarBin` → `FEMRS_SIDECAR_BIN` → 用户缓存（Linux/macOS `~/.bio/runtime/femrs/femrs`，Windows `%APPDATA%\BiO\runtime\femrs\femrs.exe`）。
  - 暴露 `sidecarStatus()` 与 `getSidecarClient()`，但 `solve()`/`solveCase()` 等全部转发给内部 `FemrsSolver`（WASM）。
- `packages/bio-struct-solver-femrs/src/sidecar-client.ts`：
  - 启动 `spawn(binaryPath, ['--sidecar'])`，读首行 `ready` 握手（`protocolVersion` / `kernelVersion` / `threads`），复用常驻进程，支持 `ping` / `solve` / `batch_solve` / `bench` / `shutdown`；进程退出后下次调用懒重启。
  - 握手解析使用 `Number(parsed.protocolVersion ?? 1)`、`String(parsed.kernelVersion ?? 'unknown')`，**不校验版本**。
- 与另一种 "sidecar" 的区分：`docs/solve-sidecar.md` 的 `SolveSidecarBackend`（`SOLVE_RUNTIME=sidecar`）是**本地 Node 子进程**，不是本文的原生 Rust `femrs --sidecar`；两者不要混用。
- `packages/bio-cli/src/paths.ts` 的 `resolveBundledWasmEnv` 用同一套 `FEMRS_MODULE` 约定，是 Web/CLI 侧的参照；桌面链路不走这个函数。

### 1.3 fem-rs 已有能力（只读观察）

- `.github/workflows/release-native.yml`（`fem-rs`）：
  - 触发：`push` tag `v*`，或 `workflow_dispatch`（可勾选 `publish_latest`）。
  - 目标矩阵：`x86_64-unknown-linux-gnu` → `linux-x64`（tar.gz）；`x86_64-pc-windows-msvc` → `win32-x64`（zip）；`aarch64-apple-darwin` → `darwin-arm64`（tar.gz）。**macOS x64 不再构建**（2026-12-22 取消 `darwin-x64`）。
  - 构建 `cargo build -p fem-cli --release --target <triple>`，产物二进制名 `femrs`（Windows `femrs.exe`）。
  - 三个目标（Linux x64 / Windows x64 / macOS arm64）全部做 `--version` + `--sidecar` 的 ping/solve/shutdown 冒烟。
  - 归档根：`femrs[.exe]`、`LICENSE`、`VERSION.json`（repo / sha / ref / binary / target / platform / arch / builtAt）；归档外有单个 `.sha256` 与合并的 `SHA256SUMS-native.txt`。
  - 发布到 `v*` tag 对应 Release，或滚动 `native-latest` Pre-release；资产名不含版本号。
- 协议实现：`crates/fem-cli/src/sidecar.rs` 的 `PROTOCOL_VERSION = 1`，`ready` 带 `protocolVersion`、`kernelVersion`、`pid`、`threads`；`main.rs` 的 `--version` 输出 `femrs <fem_core::KERNEL_VERSION>`；`KERNEL_VERSION` 取自 `CARGO_PKG_VERSION`（当前 workspace `0.1.1`）。
- 现状缺口（发布能力层面）：
  - 无 Linux arm64 / Windows arm64 目标；macOS native 已固定为 arm64，不再规划 macOS universal 或单包双 slice。
  - 无任何签名/公证步骤；归档内 `VERSION.json` 不含 `kernelVersion`/`protocolVersion`（运行时可从握手/`--version` 拿到，但构建侧无法仅凭清单校验）。
  - Linux 在 `ubuntu-latest` 上构建，glibc 基线未声明；较老发行版上可能跑不起来。
  - 本机可见 tag 只有 `v0.1.0`、`wasm-latest`；无法据此确认 `0.1.1` 的 native 资产已发布。**本计划不假设其存在。**

## 2. 目标平台与目录布局

### 2.1 目标矩阵

| Electron 产物目标（`electron-builder.yml`） | 需要的二进制 | `release-native.yml` 资产 | 发布能力 | 备注 |
|---|---|---|---|---|
| Linux x64：AppImage、tar.gz | `linux-x64/femrs` | `femrs-native-linux-x64.tar.gz`（`x86_64-unknown-linux-gnu`） | 有 | 在 `ubuntu-latest` 构建；glibc 基线未声明 |
| macOS arm64：dmg、zip | `darwin-arm64/femrs` | `femrs-native-darwin-arm64.tar.gz`（`aarch64-apple-darwin`） | 有 | `smoke: true` |
| macOS x64：dmg、zip（`electron-builder.yml` 当前仍配置） | — | — | **无 native** | 2026-12-22 起取消 `darwin-x64`；若桌面保留该目标，只能 WASM 回退，且不能携带 arm64 sidecar |
| Windows x64：nsis、zip | `win32-x64/femrs.exe` | `femrs-native-win32-x64.zip`（`x86_64-pc-windows-msvc`） | 有 | `smoke: true` |
| Linux arm64（未配置） | `linux-arm64/femrs` | — | **缺** | `aarch64-unknown-linux-gnu` 不在矩阵 |
| Windows arm64（未配置） | `win32-arm64/femrs.exe` | — | **缺** | `aarch64-pc-windows-msvc` 不在矩阵 |
| macOS universal（未配置） | — | — | **不适用** | native 只有 arm64，没有 x64 slice 可合并 |

> "发布能力"只表示 workflow 定义能构建/上传；**不代表 GitHub Release 上已有对应资产**。落地前需核对 fem-rs 的 Release 与 tag。

### 2.2 命名映射

`fem-rs` 的 `asset_label` 已经与 Node/Electron 的 `platform-arch` 一一对应，直接复用它作为桌面内的目标目录名即可：

| 运行时 | `process.platform` + `process.arch` | fem-rs 标签 / 建议目录 |
|---|---|---|
| Linux x64 | `linux` + `x64` | `linux-x64` |
| Linux arm64 | `linux` + `arm64` | `linux-arm64` |
| macOS arm64 | `darwin` + `arm64` | `darwin-arm64` |
| Windows x64 | `win32` + `x64` | `win32-x64` |
| Windows arm64 | `win32` + `arm64` | `win32-arm64` |

注意 `electron-builder.yml` 的 `${os}` 宏是 `mac`/`win`/`linux`，不要拿它当 femrs 的标签；用 `process.platform` 与 fem-rs 的 `platform` 字段一致。
macOS x64 没有 native 目标；如桌面仍产出 x64 包，该包没有 `darwin-x64` 目录，运行时走 WASM 回退。

### 2.3 建议的包内布局

```text
<安装目录>/resources/
  server/…                       （现有）
  bundled-suites/…               （现有）
  femrs/
    manifest.json                （本次新增：来源、版本、目标、SHA-256）
    LICENSE                      （fem-rs 的 MIT 许可原文）
    darwin-arm64/femrs
    win32-x64/femrs.exe
    linux-x64/femrs
```

- 只放本次构建相关目标；macOS native 只放 `darwin-arm64`。若桌面仍同时产出 arm64/x64 包，x64 包不得携带 arm64 sidecar（见 §3.5）。
- 目录名用 fem-rs 资产标签，便于把归档内容原样落盘、也便于 `manifest.json` 对照。
- `manifest.json` 建议字段（本次新增，格式自定）：

```json
{
  "format": "bio-femrs-sidecar-bundle",
  "schemaVersion": 1,
  "protocolVersion": 1,
  "kernelVersion": "0.1.1",
  "wasmPackageVersion": "0.1.1",
  "releaseTag": "v0.1.1",
  "targets": {
    "linux-x64": {
      "asset": "femrs-native-linux-x64.tar.gz",
      "sha256": "<asset sha256>",
      "targetTriple": "x86_64-unknown-linux-gnu"
    }
  }
}
```

- `kernelVersion` 需与 `@building-in-one/fem-wasm` 的版本一致；若 fem-rs 的 `VERSION.json` 未提供，可在构建时用能本机运行的目标执行 `femrs --version` 得到，或先补齐 fem-rs 的清单字段（需跨仓协调，见 §7）。

## 3. 获取、Stage 与 Electron 打包接入

### 3.1 构建期固定（lock 文件）

建议新增 `packages/bio-desktop/femrs.lock.json`（或等价清单），由**仓库评审**维护：

```json
{
  "schemaVersion": 1,
  "protocolVersion": 1,
  "kernelVersion": "0.1.1",
  "wasmPackageVersion": "0.1.1",
  "releaseTag": "v0.1.1",
  "source": "https://github.com/zhuoju36/fem-rs/releases",
  "targets": {
    "linux-x64": { "asset": "femrs-native-linux-x64.tar.gz", "sha256": "…", "targetTriple": "x86_64-unknown-linux-gnu" },
    "win32-x64": { "asset": "femrs-native-win32-x64.zip", "sha256": "…", "targetTriple": "x86_64-pc-windows-msvc" },
    "darwin-arm64": { "asset": "femrs-native-darwin-arm64.tar.gz", "sha256": "…", "targetTriple": "aarch64-apple-darwin" }
  }
}
```

规则：

- 只用 `v*` tag 或固定 commit 的 release；**不要**把 `native-latest` 作为可复现构建来源。
- 资产 SHA-256 必须来自锁文件，下载后强制校验；不要只信 HTTP。
- 二进制不入库。`.gitignore` 已有 `*.tar.gz`/`*.zip`/`stage/`/`release/`，但解压目录需要额外忽略（例如 `packages/bio-desktop/.femrs-cache/`）。`scripts/check-native-packaging.mjs` 目前只守 `native/occt-sidecar`；建议扩一条"桌面不得跟踪 `femrs` 可执行文件/缓存目录"的检查和法务条目。
- 若暂时没有可用的 fem-rs release，可选替代方案：CI 里浅克隆 fem-rs 固定 commit 并 `cargo build -p fem-cli --release --target <triple>`。这能保证内核版本一致，但引入 Rust 工具链、构建时间与跨架构依赖；作为备选，不作为默认。

### 3.2 下载与 Stage

建议拆分职责，避免 `stage-desktop.mjs` 隐式联网：

1. 新增 `packages/bio-desktop/scripts/fetch-femrs-sidecar.mjs`（名字可定）：
   - 输入：`--targets`（例如 `linux-x64`）或 `--all`；读取 `femrs.lock.json`；输出到 `packages/bio-desktop/.femrs-cache/<releaseTag>/<target>/`。
   - 下载 GitHub Release 资产（带 `GH_TOKEN` 可避免速率限制），校验 SHA-256，解压（POSIX 用 tar；Windows 的 zip 可用 runner 自带 7z/bsdtar，需验证），并保留 `LICENSE`、`VERSION.json`。
   - 在宿主架构匹配时运行 `femrs --version`（并可选做 `--sidecar` 握手冒烟），确认 `kernelVersion` 与锁文件一致。
   - 输出失败即非零退出，不要安静跳过。
2. `stage-desktop.mjs` 增加参数（建议 `--femrs-dir <dir>` 与 `--require-femrs`；也可读 `BIO_DESKTOP_FEMRS_DIR`）：
   - 把 `<dir>/<target>/` 拷入 `stage/resources/femrs/<target>/`；
   - 同时放 `manifest.json`、`LICENSE`；
   - **无论是否有二进制都创建 `stage/resources/femrs/`**，避免 electron-builder 的 `extraResources` 源目录不存在时整次打包失败；
   - 校验：存在二进制、POSIX 上可执行（`X_OK`）、文件名正确、无符号链接、无意外文件；
   - 若目标是发布/ nightly 构建，强制 `--require-femrs`；本地开发可缺省允许缺失（退化为无 sidecar 的 WASM 包）。
   - 把"femrs 不能在 `stage/app/`（会被打进 asar）"做成显式断言，并沿用现有 stage 校验的"无符号链接"策略。

> 不把下载逻辑塞进 `stage-desktop.mjs` 的理由：`stage` 也被本地开发使用，且需要可离线重跑；下载放在 CI/显式步骤更容易做校验、重试与缓存。

### 3.3 electron-builder 接入

在 `packages/bio-desktop/electron-builder.yml` 的 `extraResources` 增加：

```yaml
  - from: stage/resources/femrs
    to: femrs
    filter:
      - '**/*'
```

保持 `asar: true`；不需要 `asarUnpack`。`artifactName` 与 `publish` 不变。夜间构建仍然 `--publish never`；发布由 `publish-nightly` 完成。

### 3.4 asar 与可执行权限

- **asar 内不能直接 spawn 可执行文件**：`app.asar` 是虚拟文件系统，没有可执行的真实路径。必须放 `extraResources`（本方案）或 `asarUnpack`；本仓库已采用"服务端/套件都放 resources"的架构，femrs 继续沿用。
- **权限在 stage 决定**：
  - POSIX 上下载解压后 `chmod 755`（或保留归档权限），`stage-desktop.mjs` 校验可执行；electron-builder 从 stage 拷贝时需要保留该位。建议在 electron-builder 的 `afterPack` 中再做一次 chmod 断言/兜底，防止某些版本/平台丢权限。
  - Linux AppImage 是只读挂载，运行时无法 `chmod`；如果包内没有 `+x`，只能回退 WASM。因此权限必须在打包前验证。
  - Windows 只看 `.exe`，不依赖 POSIX 位；NSIS 解压后路径在安装目录 `resources\femrs\...`。
  - macOS 归档/安装包需要保留 `+x`；并受签名/公证约束（见 §5.2）。
- 路径可能含空格/中文（安装目录、用户名），桌面壳通过 `spawn(path, args)` 传绝对路径、不经过 shell；这一点与现有服务端子进程一致。

### 3.5 macOS arm64-only 后的处理

`fem-rs` 自 2026-12-22 起不再构建 `darwin-x64` native，因此没有可放进 macOS x64 桌面包的原生 sidecar。`electron-builder.yml` 目前仍同时列出 macOS `arm64` 与 `x64`；`extraResources` 是静态的，一次打包会把同一份 `stage/resources/femrs` 同时放进两个架构的 app，若只 stage 了 arm64，x64 包会携带错误架构的二进制。

处理方式：

1. **按架构拆分 macOS 打包**（如果桌面仍保留 x64 包）：arm64 包下载并携带 `darwin-arm64`；x64 包不携带 native sidecar，走 WASM 回退。两边打包后都要断言资源目录中没有错误架构的二进制。
2. **桌面也只保留 arm64**：如果产品决定 macOS 桌面不再出 x64，应把 `electron-builder.yml` 的 x64 目标去掉；此时不存在双架构分支。该桌面配置调整不在本次计划文档同步范围内。

不再有“同时 stage arm64 + x64 两份 native”或 macOS universal 原生 sidecar 的选项；`resources/femrs` 只使用 `darwin-arm64`。

### 3.6 打包期守卫

- stage 校验失败（缺文件、不可执行、有符号链接、目标不匹配、SHA 不符）必须让发布构建失败。
- 本地构建设 `--require-femrs` 可选，但 CI 的 nightly/stable 必须启用。
- electron-builder 后检查 `resources/femrs/<target>/femrs[.exe]` 确实存在，且 app.asar 内没有同名可执行文件。
- 架构核对：对产物里的二进制做 `file`/`otool -l`/`dumpbin` 或等价检查，避免"能拷进去但跑不了"。

## 4. 运行时发现、传递、版本校验与回退

### 4.1 现有发现顺序

`packages/bio-struct-solver-femrs/src/sidecar-client.ts` 的 `resolveFemrsSidecarBinary`：

1. 配置 `femrsSidecarBin`（来自求解器插件配置）；
2. 环境变量 `FEMRS_SIDECAR_BIN`；
3. 用户缓存路径；
4. 都不存在 → `source: 'missing'`、`binaryPath: null`。

细节：
- 该函数在插件构造时调用一次；`/api/solver/sidecar` 又用默认参数调用一次。
- 解析不检查架构、不读版本清单；显式路径不存在时会继续尝试后续候选（"软回退"）。这与 `BIO_OCCT_NATIVE_BIN`（显式设置后不回退）不同，是一个需要统一的语义点。
- 缓存路径是用户可写目录；如果桌面把可执行文件复制到缓存，升级/旧版本/用户手改会造成版本漂移。**不推荐**用"首次启动复制到缓存"的方式代替随包路径。

### 4.2 桌面壳注入（推荐）

- 在 `packages/bio-desktop/src/runtime.ts` 新增纯函数（建议名 `resolveDesktopFemrsSidecar`）：
  - 输入：`resourcesPath`、`platform`、`arch`、`env`、`exists`、`isExecutable`；
  - 目标路径：`<resourcesPath>/femrs/<platform>-<arch>/femrs[.exe]`；
  - 结果：路径/是否可用；便于在 Node 下单测（与 `resolveDesktopServerEntry` 的风格一致）。
- `packages/bio-desktop/src/main.ts` 已有 `resourcesPath`；把该值传给 `startDesktopServerController`（当前控制器签名没有该参数），使其进入 `buildDesktopServerEnv`。
- 在 `buildDesktopServerEnv` 中：
  - 若用户/外部环境已经设置了非空 `FEMRS_SIDECAR_BIN`，**不覆盖**（尊重显式覆盖）；
  - 否则若随包二进制存在且可执行，注入 `FEMRS_SIDECAR_BIN=<绝对路径>`；
  - 否则不注入；服务端/插件自然走"无 sidecar → WASM"。
  - 可选：同时注入一个只读来源标记（例如 `BIO_DESKTOP_FEMRS_BUNDLED=1`）或把 `manifest.json` 路径给服务端，供状态/日志区分"桌面随包"和"用户显式设置"。**是否需要新变量是未决项**（§8）。
- 子进程继承：`startDesktopServerController` 默认用 `process.env` 作 base，`spawn` 自带 env；插件在服务端进程读取。求解 worker/Node sidecar 也会继承同一环境。无需在 HTTP 请求里传路径。
- 不把路径写进用户 profile 配置：环境变量随应用安装位置走，用户重装/升级后不会留下失效的绝对路径；插件配置仍可显式覆盖。

### 4.3 服务端 / 插件状态

- `GET /api/solver/sidecar` 当前返回 `available/source/binaryPath/backend`。建议补齐（不影响旧字段）：
  - `protocolVersion` / `kernelVersion`（来自随包 `manifest.json` 或握手）；
  - `target`（例如 `linux-x64`）；
  - `bundled: true/false`（来源）；
  - 失败原因（缺失/不可执行/协议不符/内核不符）。
- 当前端点调用 `resolveFemrsSidecarBinary()` 时不传插件配置，与插件实际使用的 `femrsSidecarBin` 可能不一致。应统一为同一解析入口（或在端点读取插件状态），否则用户配置了插件路径时状态会显示成"未发现"。
- 插件 `sidecarStatus()` 暴露 handshake；若原生求解接入，建议服务器把它并入状态，并在结果 provenance 里记录 `backend`、`kernelVersion`、`protocolVersion`（路线图 p140 也要求日志含 backend/kernelVersion/峰值内存）。
- 目前没有 UI 读取 `/api/solver/sidecar`；打包验收阶段至少应能通过 HTTP/日志看到随包状态。

### 4.4 protocol / kernel 版本闸门

**现状**：`sidecar-client.ts` 的 `ready` 解析使用默认值：缺 `protocolVersion` 当作 1，缺 `kernelVersion` 当作 `unknown`；没有拒绝逻辑。这意味着协议不匹配/旧二进制会被当作可用。**必须新增**：

1. 导出期望协议常量（建议 `FEMRS_SIDECAR_PROTOCOL_VERSION = 1`），与 `fem-rs` 的 `sidecar.rs` 对齐。
2. 在 `ensureStarted` 收到 `ready` 时：
   - `protocolVersion` 必须是整数且等于期望值，否则清理子进程并拒绝（可读错误，包含 got/expected）；
   - `kernelVersion` 必须是非空字符串；缺失/非法同样拒绝。
   - 不要在失败后保留半个 client，也不要无限重启；把它标为不可用并缓存失败原因，直到显式重试/重启。
3. 内核版本兼容策略（需裁决）：
   - 推荐：**与当前启用的 `@building-in-one/fem-wasm` 版本完全相等**（0.x 阶段以准确为准）。若不能完全相等，至少比较主/次版本并记录警告；但"同模型结果可对拍"的承诺要求更严格。
   - 期望版本来自套件安装的 `fem-wasm`（解析 `FEMRS_MODULE` 附近的 `package.json` / `VERSION.json`），或用 `FemrsSolver.solverVersion`（加载 WASM 后才可得）。桌面应优先使用随包的、与 femrs 锁文件一致的 `wasmPackageVersion` 做交叉校验。
   - 不一致时的行为见 §4.5；核心原则是**绝不静默改跑另一个版本**。
4. 构建期与运行期双闸：
   - 构建期：锁文件保证 native 内核版本与 `@building-in-one/fem-wasm` 版本一致；能运行的目标用 `--version`/握手验证。
   - 运行期：用户可能安装了不同版本的 `bio-suite-struct`（套件自带 `fem-wasm`），因此仍需运行期校验，不能只靠构建期。
5. 若后续原生侧只暴露协议能力差异（如多线程/batch），也应通过协议版本/握手字段判断，而不是按 `kernelVersion` 猜。

### 4.5 缺失 / 不匹配时的行为

| 情况 | 默认建议 | 说明 |
|---|---|---|
| 随包二进制缺失或不可执行（例如不支持的架构） | 不阻断应用启动；回退 WASM；`/api/solver/sidecar` 报告 `available:false` | 桌面应始终可用；日志记录实际尝试的路径 |
| 用户显式设置 `FEMRS_SIDECAR_BIN` 但路径无效 | 建议明确报错/状态说明，不再静默落到缓存 | 现实现会软回退；需与 OCCT 的显式语义对齐或明确保留现状（§8） |
| 协议版本不符 | 拒绝该二进制；随包来源 → 回退 WASM + 状态/日志；显式来源 → 求解时报错 | 不能把未知协议当 v1 |
| 内核版本不符 | 随包来源 → 回退 WASM + 明确提示；显式来源 → 报错 | 是否允许某些兼容区间需裁决 |
| 启动失败（spawn 出错/握手超时） | 随包来源 → 回退 WASM 一次并记录；显式来源 → 报错 | 避免每次请求都卡 `handshakeTimeoutMs` |
| 运行中崩溃 | 现有客户端会拒绝在途请求、下次调用懒重启 | 原生求解接入后，应有重试/降级策略与 provenance；不在"打包"范围 |
| 用户显式选择原生后端（将来） | 失败应显式报错，不静默降级 | 沿用 `docs/solve-sidecar.md` 中"显式选了 sidecar 就展示真实失败"的原则；自动降级只用于未显式选择的自动路径 |

日志/状态必须能让支持人员回答："当前用的是随包哪个版本、为什么没用原生。" 用户可见 UI 的文案避免直接罗列内部环境变量名（参考最近一次文案清理提交）。

### 4.6 桌面与 Web/自部署的差异

| 方面 | 桌面版 | Web / 自部署 |
|---|---|---|
| 二进制来源 | 随安装包 `resources/femrs/<target>/` | 不随服务包；部署方设 `FEMRS_SIDECAR_BIN`，或放到用户缓存路径 |
| 注入方式 | 桌面壳在 spawn 服务端前注入（不覆盖用户已有变量） | 由 systemd/容器/启动脚本等外部注入 |
| 版本配对 | 可与桌面应用版本一起锁定（仍需与套件 `fem-wasm` 校验） | 部署方自行负责 native 与 `fem-wasm`/套件版本 |
| 升级 | 随桌面应用升级整体替换；旧缓存不应生效 | 人工替换；注意缓存/旧进程 |
| 平台覆盖 | 受桌面构建矩阵限制（当前 4 个目标） | 只取决于服务端主机（浏览器端不能跑原生） |
| 签名/安全 | macOS 公证、Windows 签名、应用内资源完整性 | 由部署环境/运维负责 |
| 回退 | 随包缺失/不匹配自动回退 WASM，状态可见 | 同上，但没有"随包"来源，需自行安装 |
| 典型部署 | 离线单机、大模型桌面求解 | 服务器/集群、或浏览器小模型 |

`packages/bio-cli/src/paths.ts` 的 `resolveBundledWasmEnv` 仍是 Web/CLI 的 WASM 发现方式；桌面不要额外设置 `FEMRS_MODULE`（WASM 由服务端按已安装套件解析），两个变量保持独立。

### 4.7 必须先说明：原生求解路径尚未接通

- `plugin.ts` 的 `solve` / `solveCase` / `solveChain` / `solveStaged` 全部调用 `this.solver`；`getSidecarClient()` 只在插件内部定义，仓库内无其他调用点。
- `server.ts` 只在 `GET /api/solver/sidecar` 调用 `resolveFemrsSidecarBinary()`；`SOLVE_RUNTIME=sidecar` 走的是 Node 子进程，不是原生。
- 插件构造要求 `FEMRS_MODULE` 存在，因此原生二进制目前不能替代 WASM；套件仍必须带 `@building-in-one/fem-wasm`。
- 结论：**本计划的交付标准应是"安装包携带、可发现、可通过版本闸门与状态观测、缺失可回退"，而不是"大模型已由原生求解"**。若 M4 的验收包含后者，需要另立工作项：分析模型 → 原生 sidecar 请求的映射、后端选择/能力探测、取消/超时、结果对拍、provenance 与 UI 后端标识。`docs/roadmap-solve-backends.md` 的 p140 验收包含这些，当前仓库尚未实现。

## 5. CI、签名、版本对齐、Release 与测试

### 5.1 CI 构建

在 `.github/workflows/nightly-desktop.yml` 的 `build-desktop` job 中，于 `stage-desktop` 前后增加：

1. 根据 `matrix.os` 决定目标集合：Linux/Windows 取当前架构；macOS 仅取 `darwin-arm64`。如果桌面仍保留 macOS x64 目标，按 §3.5 拆分打包，x64 包不携带 native sidecar。
2. `node packages/bio-desktop/scripts/fetch-femrs-sidecar.mjs ...`：读取 `femrs.lock.json`，校验 SHA-256，解压到缓存。
3. 运行 `smoke-femrs`（建议新增 `packages/bio-desktop/scripts/smoke-femrs.mjs` 或在脚本内）：`femrs --version`；协议握手（`ping`/`shutdown`）；架构/内核版本断言。macOS 仅对 `darwin-arm64` 做 native 冒烟；macOS x64 没有 native 资产，不做 native 冒烟。
4. `stage-desktop.mjs --femrs-dir … --require-femrs --version …`。
5. 继续 electron-builder 打包；打包后检查 `resources/femrs`；上传 artifact。
6. 上传失败日志（现有做法保持不变）；必要时缓存 `.femrs-cache`。

另外：
- **固定 Electron/electron-builder 版本**（目前 nightly 每次 `npm install` 最新版）。稳定发布前应把版本写入仓库（`package.json`/锁文件或 `packager-tmp` 的固定安装），否则签名、asar/extraResources 行为和安装包元数据会随上游漂移。
- `nightly.yml`（覆盖率/跨平台测试）不负责桌面打包；只需保证新增的纯函数/协议测试进入 `pnpm test` 路径即可。
- 稳定版：当前无 workflow。建议新增（或扩展 nightly 的发布 job）以 tag/manual 触发、使用锁定的 femrs 与 Electron 版本、保留 SHA256SUMS、并带签名；**不建议**把滚动 `nightly-desktop` 当稳定渠道。

### 5.2 签名与公证

- 现状：nightly 通过 `CSC_IDENTITY_AUTO_DISCOVERY=false` 明确不签名；发布说明已告知用户 macOS `xattr -cr`、Windows SmartScreen。稳定发布前必须补齐：
  - **macOS**：Developer ID Application 证书；启用 hardened runtime；对 .app 及其嵌套可执行文件（包括 `resources/femrs/.../femrs`）签名；使用 notarytool 公证并 stapling。electron-builder 的具体行为（是否自动签 `extraResources`）需按所用版本核对；可配置该版本的 `mac.binaries`，或在 `afterPack`/`afterSign` hook 里显式 `codesign`/校验。嵌套二进制必须在同一 team 签名，否则公证/运行会被拒。
  - **Windows**：对安装包与 `resources\femrs\...\femrs.exe` 做 Authenticode 签名；electron-builder 是否自动签 extras 需核对，必要时在 hook 中调 `signtool` 并校验。SmartScreen 声誉仍取决于证书与分发量。
  - **Linux**：无强制系统级签名；至少保留现有 `SHA256SUMS.txt`，可按需增加 detached GPG/Sigstore。
- 证书/密钥/Apple 凭据不入库，只通过 GitHub Secrets 注入；需要用户/维护者提供。nightly 是否也要签名取决于成本与证书可用性（可先保持未签名，稳定版强制签名）。
- 签名/公证会改变产物字节，因此不影响 `femrs.lock.json` 的源资产校验，但会改变最终安装包的哈希。

### 5.3 版本对齐

当前可观察到的版本：

| 对象 | 版本 | 备注 |
|---|---|---|
| bio 根 `package.json` | `0.1.1` | 现有发布版本 |
| `packages/bio-desktop/package.json` | `0.1.1` | nightly 由 `--version` 覆盖 |
| `fem-rs` workspace / Cargo | `0.1.1` | `KERNEL_VERSION` 的来源 |
| `@building-in-one/fem-wasm`（npm，当前锁到） | `0.1.1` | `bio-suite-struct` 依赖 `^0.1.1` |
| `femrs --sidecar` 协议 | `1` | `sidecar.rs` 的 `PROTOCOL_VERSION` |
| fem-rs 本地可见 tag | `v0.1.0`、`wasm-latest` | 未见到 `v0.1.1`；需核对远端 |

建议：
- 以 `femrs.lock.json` 明确 `kernelVersion` / `wasmPackageVersion` / `releaseTag`；桌面随包的 native 版本必须等于套件解析到的 `fem-wasm` 版本（或预先定义的兼容区间）。
- 每次升级 fem-rs 或 `fem-wasm` 时，把两个版本与锁文件/SHA 一起修改，并在发布说明中记录；不要只升 npm 依赖不管 native。
- 构建期校验 + 运行期校验（§4.4）双保险；运行期校验覆盖用户安装不同版本套件的场景。
- provenance/日志：若原生路径启用，结果中记录 `backend`、`kernelVersion`、`protocolVersion`；桌面应用信息/`manifest.json` 记录随包版本。当前 provenance 尚未接入 native（§4.7）。

### 5.4 Release 资产策略

- **桌面安装包内嵌，不做运行时下载**。离线可用、版本一致、避免用户网络失败；这也符合"无网双开即可工作"的现有产品取向。
- 现有资产命名 `BiO-${version}-${os}-${arch}.${ext}` 不变；`SHA256SUMS.txt` 继续由 `publish-nightly` 生成。稳定版同样应保留校验和，并在发布说明里写清：
  - 桌面版本、Electron 版本；
  - 随包 femrs 的 `releaseTag` / `kernelVersion` / `protocolVersion`；
  - 签名/公证状态（nightly 与 stable 区分）。
- 发布标签：nightly 继续使用滚动 `nightly-desktop`；稳定版使用不可变 tag（建议 `desktop-v<version>` 或与现有 `v<version>` 策略统一，需决定）。不要在同一 tag 上覆盖稳定资产。
- fem-rs 的 `native-latest` 只适合预览/手工验证，不应成为桌面发布输入。若需要 Web/自部署的原生二进制，可直接复用 fem-rs 的 release 附件；是否额外发布 `@building-in-one/femrs-native` 之类的 npm 可选包，属于未决（§8），不是 M4 的必需项。
- 法务：`NOTICE` 与 `THIRD_PARTY_LICENSES.md` 目前把 femrs 描述为独立仓库、"不随本仓库分发"；桌面开始分发原生 femrs 后需要更新表述、随包附 MIT 许可原文（归档内已有 `LICENSE`，stage 应保留），并让 `scripts/check-native-packaging.mjs` 的边界检查覆盖桌面二进制缓存。**不要**把 `femrs` 可执行文件提交进 git。

### 5.5 测试与冒烟项

| 层 | 项 | 期望 |
|---|---|---|
| 单元测试（无二进制） | `runtime.test.ts`：随包路径解析（按 platform/arch）、存在性/可执行判断、env 注入；已有用户 `FEMRS_SIDECAR_BIN` 不被覆盖；缺失时不注入 | Node 下纯函数，与现有测试风格一致 |
| 单元测试（无二进制） | `sidecar-client.test.ts`：`ready` 缺失协议/协议不等于 1/缺 kernelVersion/非法字段；清理子进程；错误可读 | 用假 sidecar 脚本 |
| 单元测试（无二进制） | 插件：配置 > env > 随包/缓存优先级；不匹配时的回退/报错策略；不无限重启 | 需要插件级测试（目前以 sidecar-client 测试为主） |
| 脚本测试 | `femrs.lock.json` 解析、SHA 校验、解压结果校验、缺文件失败、架构/内核断言 | 可用 fake 资产/假二进制，不联网 |
| 真实二进制集成 | 现有 `sidecar-client.test.ts` 的 native e2e（设置 `FEMRS_SIDECAR_BIN` 指向随包/本地构建）跑通 ping/solve/batch | 找不到二进制时明确 skip，不伪装通过 |
| 构建期冒烟 | `femrs --version`、`--sidecar` 握手/小算例、架构检查 | 每个目标架构（宿主匹配时）在 CI 跑 |
| 打包冒烟 | 安装包/解压后检查 `resources/femrs/<target>/femrs`；AppImage 内权限；asar 内无二进制 | Linux 可解 AppImage；Windows/macOS 检查安装产物 |
| 签名验证 | macOS `codesign --verify --deep --strict` + 公证 stapling 检查；Windows `signtool verify` | 稳定版必须；nightly 可跳过但需标注 |
| E2E | 启动桌面应用（Linux 可用 xvfb），`GET /api/health`、`GET /api/solver/sidecar`；若原生求解已接入，再用小模型对拍 WASM/原生并检查 provenance/日志 | 当前只能验"可用性"；对拍依赖 §4.7 |
| 回归 | `pnpm run typecheck`（含 `check:native-packaging`）、`node --test packages/bio-desktop/src/*.test.ts`、`node --test packages/bio-struct-solver-femrs/src/*.test.ts` | 现有门禁继续通过 |

补充：`nightly-desktop.yml` 当前没有应用启动/安装包冒烟，只上传artifact；稳定版发布前至少补上"解包后资源检查 + 签名验证"，否则可能把缺 femrs 的包发出去。

### 5.6 与 M2/M3 的并行性

按当前可见的桌面文件 IO 里程碑（`docs/file-io-contract.md` 的 M2/M3，均已标记完成）：

| 工作 | 是否可与 M2/M3 并行 | 说明 |
|---|---|---|
| femrs 版本锁、下载脚本、stage 校验、`extraResources` | 是 | 主要改 `packages/bio-desktop/scripts/*`、`electron-builder.yml`、新增文件；与文件 IO 无交集 |
| 插件/客户端的协议与内核版本闸门 | 是 | 改 `packages/bio-struct-solver-femrs/src/*`；与文件 IO 无交集 |
| 法务/NOTICE/第三方清单更新 | 是 | 独立文档 |
| 服务端 `/api/solver/sidecar` 状态字段 | 是 | 改 `examples/bio-demo-web/server.ts`；需避开同时进行的 server 改动 |
| 桌面壳 env 注入（`runtime.ts`/`main.ts`） | 部分 | M3 刚改过这两个文件（文件对话框/resourcesPath）；需要合并顺序或小范围改动，避免冲突 |
| CI workflow（`nightly-desktop.yml`） | 部分 | 可能与其它桌面构建改动并发；同一文件需协调 |
| 稳定版签名/公证 | 是（但依赖外部凭据） | 可与 M2/M3 并行准备；实机验证需证书 |
| 原生求解路由/对拍/E2E | 否（独立工作项） | 依赖 §4.7 的代码与打包产物；与 M2/M3 文件 IO 无关，但工作量不属于打包 |

建议把纯打包/发现相关改动先合并（可通过 feature flag 或默认缺失回退保持行为不变），把会碰 `runtime.ts`/`main.ts` 的注入放到 M3 改动稳定之后。

## 6. 建议实施顺序

1. **P0（可立即并行）**：确认 fem-rs 存在的可用 release/tag，确定锁文件；实现 `fetch-femrs-sidecar`、stage 接入、`extraResources`、打包期校验与单测。此时不改运行时行为（缺 femrs 仍走 WASM）。
2. **P1**：桌面壳 `resolveDesktopFemrsSidecar` + `buildDesktopServerEnv` 注入 + 测试；服务端状态端点补 manifest/版本字段；`main.ts` 传入 `resourcesPath`。与 M3 协调。
3. **P2**：`sidecar-client` 协议/内核闸门、插件/服务器统一解析、缺失/不匹配策略与测试。此步不依赖安装包也能用假二进制验证。
4. **P3**：CI nightly 接入、打包冒烟、稳定版 workflow、签名/公证与发布资产策略；需要证书/发布策略决策。
5. **P4（条件性，另立项）**：原生求解路由、取消/超时、结果对拍、provenance/UI；这是让 M4 "大模型走原生" 真正生效的部分。打包（P0–P3）是它的前置条件，但不能替代它。

## 7. 风险与未决事项

| # | 风险/未决 | 影响 | 建议/缓解 |
|---|---|---|---|
| 1 | fem-rs 当前没有可验证的 `0.1.1` native release；资产名不带版本、`native-latest` 可变 | 桌面无法固定可复现的二进制；版本错配 | 先核对远端 Release；要求/等待不可变 tag；必要时源码构建备选；锁文件记录 SHA |
| 2 | macOS 一次构建双架构而 extraResources 静态 | 某一架构包携带错误二进制，运行时直接失败 | §3.5 拆分打包；只给 arm64 包带 sidecar，x64 包走 WASM 并做架构断言 |
| 3 | 原生求解路径未接通 | 打包后用户无性能/内存收益；M4 验收可能不达标 | 明确 M4 边界；把 §4.7 单独立项并排期 |
| 4 | 无代码签名/公证 | macOS Gatekeeper 拦截、Windows SmartScreen；企业分发不可接受 | 稳定版强制签名；用户提供证书；验证嵌套 femrs |
| 5 | Linux 二进制 glibc 基线不明 | 旧发行版上 AppImage/tar 包内 femrs 无法启动 | 声明最低 glibc；必要时老容器构建或改用 musl/静态方案（需评估） |
| 6 | `FemrsSidecarClient` 不校验协议/内核版本 | 旧/新二进制被误用，结果不可信 | §4.4 双闸；补测试 |
| 7 | 插件构造仍强制 WASM | 仅靠 native 无法工作；套件缺 fem-wasm 时插件无法注册 | M4 保留 WASM；若要做 native-only，需单独改插件契约 |
| 8 | `/api/solver/sidecar` 与插件配置解析不一致 | 状态显示与实际使用不符，排查困难 | 统一解析入口；状态包含来源/版本/原因 |
| 9 | 显式配置的失效路径目前会软回退到缓存 | "配了却跑了另一个" | §4.5 决策：显式失败或至少状态明确 |
| 10 | Electron/electron-builder 未固定版本 | 打包结果、asar/extraResources、签名行为漂移 | 发布前固定版本并锁定 |
| 11 | 桌面缓存/旧用户二进制可能遮蔽随包版本 | 版本漂移 | 桌面 env 优先于缓存；不要复制到缓存；状态显示来源 |
| 12 | 法务声明仍写"不随本仓库分发" | 分发合规不一致 | 更新 NOTICE/THIRD_PARTY_LICENSES，随包附 LICENSE |
| 13 | 桌面 macOS x64 目标仍被 electron-builder 配置但已无 native 资产 | 误以为 x64 有 native，或把 arm64 二进制塞进 x64 包 | 明确 x64 为 WASM 回退；打包后检查资源目录；决定拆分打包还是移除桌面 x64 |
| 14 | 无稳定版桌面发布流程；nightly 资产滚动 | 版本/校验不可追溯 | 设计不可变 tag 的稳定发布；保留 SHA256SUMS |
| 15 | 原生 sidecar 无流式进度/取消协议（当前客户端只有 shutdown） | 大模型体验/中断需求（若 M4 覆盖） | 属于 §4.7 的后续工作；roadmap L2/L3 已列出 |
| 16 | 首次引入显式原生可执行文件到 extraResources，无现成签名/权限路径 | 打包后可执行失败或签名不全 | 打包冒烟 + 权限/签名验证；参考 OCCT 文档的签名缺口说明 |

## 8. 需要裁决的点

1. **交付来源**：桌面随包的 femrs 用 fem-rs 的发布资产（固定不可变 tag + SHA-256），还是在 bio CI 里固定 commit 源码构建？当前未见可用的 `0.1.1` native tag，建议前者并要求 fem-rs 出对应 release。
2. **M4 范围**：只做"随包 + 发现/闸门/回退"，还是包含"原生求解路由 + 结果对拍 + provenance/UI"？后者的工作量和风险显著更大。
3. **环境契约**：沿用 `FEMRS_SIDECAR_BIN` 由桌面壳注入，还是为桌面随包引入独立变量/来源标记，以便区分"自动随包"与"用户显式配置"？显式配置失效时是硬失败还是现状软回退？
4. **macOS 双架构**：native 已决定只保留 arm64（2026-12-22 取消 `darwin-x64`）。若桌面 x64 目标仍保留，是否按 §3.5 拆分打包（x64 不携带 native、走 WASM 回退），或从桌面端移除 x64 目标？
5. **版本兼容严格度**：native `kernelVersion` 是否必须与套件 `fem-wasm` **完全相等**？不匹配时自动回退还是显式报错？
6. **签名/公证与发布渠道**：是否投入证书/公证、nightly 是否也要签名；稳定版 tag/资产命名策略。需要维护者提供 Apple/Windows 凭据。
7. **平台范围**：当前 native 目标固定为 Linux x64、Windows x64、macOS arm64；是否补 Linux arm64 / Windows arm64；macOS universal 不再纳入（无 x64 native）。
8. **Web/自部署分发**：是否额外发布独立的原生二进制资产或 npm 包；还是只要求部署方使用 fem-rs release 并设置环境变量？

## 9. 参考文件

**bio**

- `packages/bio-desktop/src/runtime.ts`、`src/main.ts`、`src/runtime.test.ts`、`src/preload.cjs`
- `packages/bio-desktop/scripts/stage-desktop.mjs`、`scripts/copy-preload.mjs`
- `packages/bio-desktop/electron-builder.yml`、`package.json`、`README.md`
- `.github/workflows/nightly-desktop.yml`、`.github/workflows/nightly.yml`、`.github/workflows/ci.yml`
- `scripts/check-native-packaging.mjs`、`scripts/check-release-version.mjs`
- `examples/bio-demo-web/server.ts`（`FEMRS_MODULE`/`femrsPath`、已安装套件补查、`/api/solver/sidecar`）
- `examples/bio-demo-web/src/runtime-paths.ts`
- `packages/bio-struct-solver-femrs/src/sidecar-client.ts`、`src/sidecar-client.test.ts`、`src/plugin.ts`、`src/index.ts`、`src/solver.ts`
- `packages/bio-cli/src/paths.ts`
- `packages/bio-suite-struct/package.json`（`@building-in-one/fem-wasm` 依赖）
- `docs/architecture/desktop-memory-strategy.md`
- `docs/roadmap-solve-backends.md`
- `docs/solve-sidecar.md`
- `docs/file-io-contract.md`
- `docs/native-occt-packaging.md`（原生 sidecar 的打包/清单/校验/签名边界先例）
- `NOTICE`、`THIRD_PARTY_LICENSES.md`（femrs 当前"不随本仓库分发"的表述）
- 相关提交：`1e16c2b5 fix(struct): 套件携带 femrs 内核并从已安装套件解析`

**fem-rs（只读参照，不在本次改动范围）**

- `.github/workflows/release-native.yml`、`.github/workflows/publish-npm.yml`
- `Cargo.toml`、`crates/fem-cli/Cargo.toml`、`crates/fem-cli/src/main.rs`、`crates/fem-cli/src/sidecar.rs`
- `crates/fem-core/src/lib.rs`（`KERNEL_VERSION`）
- `LICENSE`
