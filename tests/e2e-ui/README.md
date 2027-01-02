# BiO 浏览器设置页 / Electron 桌面端真实安装 E2E

本目录是独立的测试包（**不加入** `pnpm-workspace.yaml` 的 `packages/*`、`examples/*`），
只声明 `playwright`；Electron / electron-builder 只在桌面 CI 的隔离目录里临时安装，
不会污染 workspace 的生产/开发依赖，也不会进入默认 `pnpm test`。

真实安装的共用能力（workspace 打包、临时本地 npm registry、隔离 server、
`bio` CLI bootstrap）来自 `scripts/e2e-bundle-plugin-lifecycle.mjs` 的导出函数；
原服务端 E2E 脚本行为保持不变。

## 准备

```bash
# 仓库根目录
pnpm install --frozen-lockfile
pnpm run build

# 浏览器测试依赖（仅此目录）
cd tests/e2e-ui
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
cd ../..
```

本地如果已有可用的 Chromium/Chrome，可设置 `BIO_CHROME=/path/to/chrome` 跳过下载
（脚本也会回退到 `~/.cache/ms-playwright/chromium-*` 中已有的浏览器）。

## 浏览器设置页 E2E

```bash
node tests/e2e-ui/browser-lifecycle.mjs --bundles struct,cad --keep --temp-root .ui-e2e-tmp
```

真实 UI 流程（不 mock `fetch` / SSE）：

1. 用 Ribbon「文件 → 设置 → Bundle」打开设置页；从本地临时 registry（workspace
   tarball + 上游 npm 代理）安装 `@building-in-one/bio-bundle-struct` / `cad`，等待真实
   SSE 与成功状态，验证列表显示 npm 来源与版本。
2. 通过确认框「切换并刷新」切换到新工作台（整页重载）；断言 `/api/profile` 能力健康。
   `struct` 额外执行一次真实 `/api/solve`（`solverId=femrs`），覆盖 0.1.1 的
   runtime / fiber 构造失败路径。
3. 浏览器刷新 + 杀掉并重启隔离 server 后，验证安装与激活 profile 持久化
   （`active-profile.json`，启动日志「来源 persisted」）。
4. 通过 UI 卸载当前激活 Bundle（确认框），验证回退到 `modeling`、Bundle 目录清理、
   列表恢复为「按需安装」。
5. 插件：通过设置页安装 `@building-in-one/bio-example-hello-plugin`，验证插件管理
   列表、外部插件表、UI 禁用/启用（确认框 + 整页重载）、重启后禁用状态持久化、
   卸载后的列表/目录/`package.json` 清理。
6. 断言本地 registry 真实下载了 Bundle/插件 tarball 与 metadata，并观察到 Bundle/插件
   安装 SSE；服务端日志无「装配失败」与 fiber 失败；页面无未捕获异常。

`--bundles all` 会额外覆盖 `arch-scheme` / `bim`（`modeling` 始终作为 bootstrap）。
默认只跑 `struct,cad`（CI 同）。

默认上游 registry 是 `https://registry.npmjs.org`（`npmmirror` 目前没有
`@building-in-one/draft-wasm`）；可用 `--upstream-registry <url>` 或
`BIO_E2E_UPSTREAM_REGISTRY` 覆盖。

## Electron 桌面端 E2E（Linux 本地调试）

Linux 已不再作为桌面发布目标；`nightly-desktop.yml` 不再运行这个 Linux 打包 E2E。
以下脚本保留用于本地 Electron/打包调试；`packaged` 模式需要本地临时恢复 Linux
package target。

打包产物模式（本地）：

```bash
# 先 pnpm run build && node packages/bio-desktop/scripts/stage-desktop.mjs
# 再由 electron-builder 生成 packages/bio-desktop/release/linux-unpacked
xvfb-run -a node tests/e2e-ui/desktop-lifecycle.mjs --mode packaged --keep
```

stage 模式（不打包，使用 Electron 二进制启动 `packages/bio-desktop/stage/app`）：

```bash
BIO_E2E_ELECTRON=/path/to/electron \
  xvfb-run -a node tests/e2e-ui/desktop-lifecycle.mjs --mode stage --keep
```

桌面端验证：

- 真实 Electron 窗口可见、标题以 `BiO` 开头；主进程拉起内置 server
  （Linux 下经 `/proc` 确认子进程命令指向 `resources/server/dist/server.js`）。
- `packaged` 模式断言 `app.isPackaged === true`、`resources/server` 与
  `resources/bundled-bundles` 存在，且**未执行 CLI 安装**就由
  `seedBundledDefaultBundle` 播种 `modeling`。
- 通过真实设置页安装 `struct` → 切换并做真实求解 → 关闭/重启桌面应用后确认
  安装与激活 profile 持久化 → 通过 UI 卸载并回退 `modeling`、清理目录。
- 断言本地 registry 真实下载 tarball、代理 `fem-wasm` / `draft-wasm`，页面无未捕获异常。

`--mode packaged` 会自动在 `packages/bio-desktop/release/linux-unpacked` 查找应用
可执行文件；也可用 `--app <exe>` 指定。

## CI

- 浏览器设置页 E2E：`.github/workflows/ci.yml` 的 `ui-bundle-plugin-e2e`（push / PR /
  workflow_dispatch）；
- 桌面端 E2E：Linux 已不再作为桌面发布目标，`nightly-desktop.yml` 不再包含
  Linux 打包 E2E；相关脚本仅保留为本地调试工具。

## 未覆盖范围 / 已知限制

- 桌面 Linux 已不再作为发布目标，nightly 不运行桌面打包 E2E；Windows/macOS
  的真实窗口与安装器自动化尚未建立。NSIS 安装器、dmg 的安装与启动未做自动化
  （现有构建 CI 只验证 electron-builder 产物与其 `resources` 路径）。
- 浏览器 E2E 覆盖设置页的同源 Web UI；桌面 E2E 不重复插件启停（浏览器 E2E 已覆盖
  外部插件安装/禁用/启用/重启持久化/卸载）。
- 真实安装依赖本地临时 registry 代理公网上游依赖（`fem-wasm` / `draft-wasm` /
  cordis / three / web-ifc 等），不是完全离线测试。
