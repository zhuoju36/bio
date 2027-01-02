# ADR-0082：Electron 桌面安装版的本体更新

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已实现（Windows x64 已接入完整下载/退出安装路径；macOS arm64 需稳定代码签名；两端均待实机安装验收）
- **日期**：2026-12-27
- **影响**：`bio-desktop`（新增 `electron-updater` 依赖、主进程更新控制器与 preload / IPC 桥）、`examples/bio-demo-web`（设置 → 版本与更新的桌面分支）、`.github/workflows/nightly-desktop.yml`（上传 `.blockmap`）、`electron-builder.yml`（更新源改为 generic）
- **关联**：[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（套件按需安装）、[ADR-0076](0076-post-rsa-audit-remediation.md)（打包与安全缺口）

---

## 背景

桌面安装版此前把「应用本体」视为只能由安装包 / GitHub Nightly Releases
替换的文件集合：`BIO_DESKTOP=1` 时服务端 `SystemUpdateController` 直接拒绝
npm 覆盖与回滚，桌面壳也没有下载、安装或重启安装包的链路。用户能从设置页
升级专业套件和外部插件，却不能升级桌面应用本体。

桌面更新不能复用 `bio-updater`：后者通过 npm 改写 `targetDir` 下的
`package.json` / `node_modules`，既不覆盖只读 `app.asar`，也无法替换
NSIS / DMG 安装结构。Nightly 的滚动 tag `nightly-desktop` 又不是合法 semver，
`electron-updater` 的 GitHub provider 会直接跳过它。

## 决策

### 1. 用 `electron-updater` + generic feed 消费现有 `latest*.yml`

- 桌面壳接入 `electron-updater@6.8.11`，由 `stage-desktop.mjs` 用
  `pnpm deploy --prod --legacy` 展平放入 `stage/app/node_modules`，并写入
  stage 的 `package.json#dependencies`。
- `electron-builder.yml` 的发布配置改为：

  ```yaml
  publish:
    - provider: generic
      url: https://github.com/zhuoju36/bio/releases/download/nightly-desktop/
  ```

  `nightly-desktop.yml` 继续手工创建/更新滚动 Pre-release，因此不需要让
  electron-updater 解析 GitHub Release feed。
- generic provider 读取 Nightly 发布中已生成的 `latest.yml` /
  `latest-mac.yml`，下载后按清单中的 SHA-512 校验安装包；工作流补传
  `*.blockmap` 以支持后续差分下载。
- `BIO_DESKTOP_UPDATE_FEED_URL` 可覆盖更新源，便于自建镜像或后续稳定渠道。

### 2. 桌面主进程持有更新状态，服务端不接触本体文件

- 新增 `DesktopUpdaterController`（`packages/bio-desktop/src/desktop-updater.ts`），
  负责状态机（idle / checking / available / downloading / downloaded /
  installing / error / unsupported）、进度与错误、偏好持久化。
- 自动检查开关继续复用 `<DATA_DIR>/update-prefs.json`；安装版启动后由主进程
  读取偏好决定是否自动检查，文件不存在时由 `BIO_AUTO_UPDATE_CHECK` 决定默认值。
  套件 / 插件的 npm 更新偏好与路径保持不变。
- 主进程通过 `ipcMain.handle` 暴露受控通道，只接受主窗口请求；preload 只
  暴露 `getState / check / download / install / setAutoCheck /
  openReleasePage / onState`，不暴露 `autoUpdater` 或任意 IPC。
- 下载完成后必须先停止本地服务（`shutdown` 标志置位），再调用
  `quitAndInstall(false, true)`，避免 NSIS 安装器与运行中的 Node 服务争抢
  文件，并让 `before-quit` 正常放行。

### 3. 设置页里把本体更新与套件/插件更新分开

- 检测到 `window.__BIO_HOST__.desktopUpdater` 时，设置页「版本与更新」走
  桌面分支：检查 → 下载（显示百分比）→ 用户确认「退出并安装」。
- 桌面分支不再调用 `/api/system/update`；服务端仍保留
  `desktopManaged` 防护，防止其他客户端通过 npm 覆盖桌面核心文件。
- 提供「打开发布页」按钮作为兜底：自动安装失败、平台未签名或需要手动
  安装包时，用户仍能拿到对应资产。

### 4. 平台边界

- **Windows x64（NSIS）**：支持完整检查、下载、退出并安装。
- **macOS arm64（zip）**：代码路径已接通；但 Squirrel.Mac 要求更新包与
  当前应用的代码签名满足稳定指定要求。当前 Nightly 未签名 / 未公证，
  自动安装会被拒；发布侧补齐 Developer ID 签名与公证后即可复用同一流程。
  未签名期间由「打开发布页」下载 DMG 手动替换。
- **Linux / 源码运行**：明确标记 `unsupported`，不加载 electron-updater；
  Linux 已不在官方桌面安装包目标内，源码运行也不应改写自身安装。

## 被否方案

- **让 `bio-updater` 用 npm 升级桌面本体**：会破坏 `app.asar`、原生文件与
  NSIS / DMG 安装结构，也无法在 Windows 替换正在运行的 `.exe`；维持服务端
  拒绝。
- **直接使用 GitHub provider**：`nightly-desktop` 不是合法 semver，且滚动
  tag 不提供版本排序；会得到「No published versions」或错误选择发布。
- **只做手动下载页**：不满足应用内升级，也无法在下载完成后自动停止服务、
  校验安装包和重启。
- **下载后自动在退出时安装**：会绕过用户对「保存工程 / 退出应用」的确认，
  因此显式设置 `autoInstallOnAppQuit = false`，必须由用户点击安装。
- **为 macOS 绕过签名校验**：Squirrel.Mac 的原生校验不应关闭；应通过稳定
  签名 / 公证解决，而不是降低更新安全性。

## 后果

- 桌面安装包增大（`electron-updater` 及其依赖）；`THIRD_PARTY_LICENSES.md`
  与 `NOTICE` 已补充 MIT 许可条目。
- 需要真实 Windows / macOS 机器验收端到端安装流程：本仓库当前 Linux
  开发环境只能覆盖状态机单测、设置页 DOM 测试、staging 与类型检查。
- macOS 自动更新在补齐签名前仍不可用；发布说明必须持续标注这一点。
- 更新源指向滚动 Pre-release，仍属于 Nightly 渠道；正式稳定版发布前需要
  单独决定稳定渠道 URL、签名与版本策略。
