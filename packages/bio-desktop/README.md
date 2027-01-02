# `@building-in-one/bio-desktop`

BiO（Building in One）桌面应用壳子，基于 Electron 封装本地 `@building-in-one/bio-server` 运行时与独立 Bundle 目录（`~/.bio/bundles` / `%APPDATA%\BiO\bundles`）。

- 当前桌面发布目标：**Windows x64、macOS arm64**。Linux 不再包含在桌面安装包中（Linux 仍支持 Web / CLI / 自部署）。
- 桌面本体通过 GitHub Actions 每晚北京时间凌晨 02:00（UTC 18:00）自动构建并发布到 GitHub Pre-release（`nightly-desktop`）。
- 安装包在 `resources/server/node_modules/npm` 内随带 npm CLI；按需安装 Bundle 或外部插件不要求用户预先安装 Node/npm。
- 桌面服务端作为独立子进程（`ELECTRON_RUN_AS_NODE=1`）运行在 `resources/server/` 中，不写入只读 `app.asar`，保证 `worker_threads`、OCCT WASM、`~/.bio/bundles` 动态加载与平滑重启（`exit 75`）完全与 CLI 一致。

## 应用内本体更新

「设置 → 版本与更新」在桌面安装版中会切换为**桌面本体更新**：

1. 主进程通过 `electron-updater` 读取 `nightly-desktop` Pre-release 中
   `electron-builder` 生成的 `latest*.yml`（默认由 `app-update.yml` 注入）；
2. 用户确认后下载对应平台的安装包，显示下载进度；
3. 下载完成后先停止本地服务，再退出并交给安装包覆盖/重启应用。

平台边界：

- **Windows x64（NSIS）**：支持完整应用内下载与退出安装。
- **macOS arm64（zip）**：代码路径已接通，但 Squirrel.Mac 要求新旧应用具有
  稳定代码签名。当前 Nightly 明确未签名/未公证，自动安装会失败；此时请从
  发布页下载 DMG 手动替换，或在发布流水线补齐 Developer ID 签名与公证后
  使用同一更新流程。
- **Linux / 源码运行**：不支持应用内更新（源码运行会明确提示“仅安装版”）。

Bundle 与外部插件仍走服务端的 npm 更新；桌面版本体禁止通过 npm 覆盖，
避免破坏 `app.asar` / `resources` 的安装结构。更新源可用
`BIO_DESKTOP_UPDATE_FEED_URL` 覆盖为兼容的 generic feed（需提供
`latest.yml` / `latest-mac.yml`）；`BIO_AUTO_UPDATE_CHECK=0` 可在没有保存过
用户偏好时默认关闭启动自动检查。

## 原生文件对话框（M3）

预加载脚本向页面暴露 `window.__BIO_HOST__.fileDialog`：

- `open({ accept, title })` → `{ kind:'path', path, name }` 或 `null`；
- `save({ suggestedName, mime })` → `{ path }` 或 `null`；
- `openDirectory({ title })` → `{ path }` 或 `null`（工作区目录入口）；
- `pathForFile(file)` → 本机绝对路径（Electron 32+ 的 `webUtils.getPathForFile`，
  供窗口拖放取路径；取不到时返回空串，客户端退回上传）。

主进程只接受主窗口发来的 IPC。桌面壳启动本地服务时，若外部没有显式设置
`BIO_LOCAL_FILE_ROOTS`，默认把用户主目录作为允许根——否则原生对话框选出的
绝对路径会被服务端的 `roots` 校验拒绝。需要访问外部盘时，请在启动环境中
设置 `BIO_LOCAL_FILE_ROOTS`（多个根用 `:` 分隔）。
