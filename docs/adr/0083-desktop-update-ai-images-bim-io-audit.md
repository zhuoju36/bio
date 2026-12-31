# ADR-0083：桌面应用内更新、AI 图片输入与 BIM 文件 I/O 审计缺陷定性与分批修复契约

- **状态**：已实施（Batch 1–3 全部落地）
- **日期**：2026-12-27
- **影响**：`packages/bio-desktop`、`.github/workflows/nightly-desktop.yml`、`examples/bio-demo-web`、`packages/bio-plugin-ai`、`packages/bio-plugin-ifc`、`packages/bio-plugin-bim`、`packages/bio-ui`、`docs/file-io-contract.md`。**不改变结构/BIM 文档持久化格式版本。**
- **关联**：[ADR-0081](0081-ai-image-input.md)（AI 助手图片输入）、[ADR-0082](0082-desktop-app-in-place-update.md)（桌面应用内本体更新）、[ADR-0055](0055-s2k-export.md)（S2K 导出）、[文件 I/O 契约](../file-io-contract.md)

---

## 背景

在 `bio` `61d2765c..ac1c58f4`（10 个提交、77 个文件变更、+6,475 / -135 行）期间，远端合入了四组特性与修复：

1. **桌面应用内本体更新（ADR-0082，`ac1c58f4`）**：接入 `electron-updater`、`generic` Nightly feed、主进程更新状态机、受控 IPC、`settings-sections.js` 桌面更新分支与 `nightly-desktop.yml` 清单产物。
2. **AI 助手图片输入（ADR-0081，`4e9e46ae` / `39b0b8cc`）**：服务端内容寻址落盘 `DATA_DIR/ai-images/`、聊天流最后一跳转 `image_url` content parts、模型报错转译、以及前端输入框粘贴与 AI 面板拖放。
3. **BIM 文件 I/O 与三维视口右键菜单（`8e84b1a7` / `f17b2013` / `36955e10` / `76f3b6f7` / `9dd6ca3d`）**：桌面原生对话框与 Web 上传/下载接入打开、导入与另存为；三维视口右键菜单与「显示全部」。
4. **S2K 工字型截面下翼缘补列（`122aa7d0`）**：等翼缘 `I/Wide Flange` 显式补写 `t2b=t2`、`tfb=tf` 并新增 v10 升级计划。

对全部 77 个变更文件执行 3 路并行深度审计与逐行源码核实后：
- **`122aa7d0`（S2K 导出）**：改动干净，无缺陷。
- **其余三大模块**：共确认 **4 项 P0（阻断发布/严重安全风险）、7 项 P1（高影响 OOM/会话锁死/功能断链）、11 项 P2（中等级别竞态/边界与跨平台缺口）及若干 P3（加固与可访问性）** 真实问题。

本 ADR 固化全部缺陷的根因、不变量契约与 3 批次修复顺序，作为后续逐批修复与回归验收的唯一基线。

---

## 决策与不变量契约

### Batch 1：桌面应用内更新与打包生命周期（ADR-0082）

#### 1.1 Nightly 清单通道名统一（P0-1）
- **根因**：`packages/bio-desktop/electron-builder.yml` 切为 `provider: generic` 但未设 `detectUpdateChannel: false` / `channel: latest`。`electron-builder` 默认从 `0.1.11-nightly.YYYYMMDD` 推导出 `channel: nightly`，在打包 `resources/app-update.yml` 写入 `channel: nightly` 并输出 `nightly.yml` / `nightly-mac.yml`；而 `.github/workflows/nightly-desktop.yml` 仅收集 `latest*.yml` 且配 `if-no-files-found: ignore` 静默忽略缺失，同时 `desktop-updater.ts` 的 `setFeedURL(string)` 默认 `latest*.yml`。结果所有 Nightly 客户端检查更新必报 404。
- **契约**：
  - 在 `packages/bio-desktop/electron-builder.yml` 显式声明 `detectUpdateChannel: false` 且在 `generic` publish 块固定 `channel: latest`（保证 `app-update.yml`、构建产物、`nightly-desktop.yml` 与 `BIO_DESKTOP_UPDATE_FEED_URL` 四处口径一致）。
  - `.github/workflows/nightly-desktop.yml` 移除对更新清单的 `if-no-files-found: ignore`，强断言 `latest.yml` / `latest-mac.yml` 与 `*.blockmap` 存在且引用真实产物文件；发布滚动 `nightly-desktop` Pre-release 前清理过期旧版本资产。
  - 在 `packages/bio-desktop/scripts/smoke-desktop-package.mjs`（P3-1）补充校验 `resources/app-update.yml` 字段、`electron-updater` 从 `app.asar` 可加载性及清单文件一致性。

#### 1.2 Windows 退出安装时的进程树清理与安装失败恢复（P0-2、P0-3）
- **根因**：
  - `packages/bio-desktop/src/runtime.ts:317-341` 的 `stop()` 使用 `child.kill('SIGTERM')`，在 Windows 上直接 `TerminateProcess` 杀 `server.js` 而不触发 `server.ts` 的 `SIGTERM` 清理，导致原生 OCCT/FEM sidecar、worker 等孙进程残留孤儿锁住安装目录；4s 超时路径调 `SIGKILL` 后不等 `exit` 即 resolve；POSIX 侧 `server.ts:2006-2014` 也未 `await` 子服务异步释放。
  - `packages/bio-desktop/src/main.ts:302-311` 的 `onBeforeInstall()` 在调用 `quitAndInstall()` 前不可逆地杀掉本地服务并置 `shuttingDown = true`；一旦 `quitAndInstall()` 失败、被杀毒拦截或在未签名 macOS 上被 Squirrel.Mac 拒接，运行窗口即沦为不可保存、无法重试的僵尸应用，且 `installing` 态连 `releaseBtn` 也被禁用。
- **契约**：
  - 为桌面壳与内置服务端增加跨平台优雅关闭触发通道（如 IPC `shutdown` 消息），服务端 `shutdown()` 必须 `await` 求解器/原生服务/Python 沙箱释放后再退出；Windows 兜底/超时路径使用 `taskkill /PID <pid> /T /F` 并等待子进程 `exit` 事件（带有限上限）。
  - `settings-sections.js` 中的「打开发布页」按钮（`releaseBtn`）在任何阶段（含 `installing`）永不禁用。
  - `DesktopUpdaterController.install()` 与 `main.ts` 增加失败恢复与 `quitAndInstall` 超时 watchdog：若应用未进入 `will-quit`/退出，自动转入 `error` 态、复位 `shuttingDown = false` 并尝试拉起本地服务（或弹窗提示手动重启/打开发布页）。

#### 1.3 状态栏角标统一、Feed URL 校验与 IPC 发送方加固（P1-1、P1-2、P1-3）
- **根因**：
  - `examples/bio-demo-web/public/app.js:1376-1408` 启动时仍无条件请求 `/api/system/update`（命中 npm registry，违背 ADR-0082 与“零遥测仅请求 GitHub”文案），且 `settings-sections.js:4246` 未向 `renderDesktopUpdatesSection` 透传 `onStatusChange`。
  - `desktop-updater.ts:207` 未校验 `BIO_DESKTOP_UPDATE_FEED_URL` 协议与合法性（未签名 Windows 包配 `http://` 存在 MITM RCE 风险；畸形 URL 误报 `component-missing`）。
  - `main.ts:116-119` 的 `isTrustedSender()` 仅校验 `event.sender.id === mainWindow.webContents.id`，未校验 `event.senderFrame === mainWindow.webContents.mainFrame` 及 `origin === appOrigin`，且缺少 `will-navigate` 限制。
- **契约**：
  - 当 `globalThis.__BIO_HOST__?.desktopUpdater` 存在时，`app.js` 跳过 `/api/system/update`，直接订阅 `desktopUpdater.getState()` / `onState` 驱动状态栏角标；`renderDesktopUpdatesSection` 透传 `onStatusChange`。
  - `BIO_DESKTOP_UPDATE_FEED_URL` 必须经 `new URL(...)` 校验且强制 `https:`（仅测试模式允许 `127.0.0.1`/`localhost` 的 `http:`）；非法配置给出明确配置错误而非 `component-missing`。
  - `isTrustedSender()` 同时验证 `event.senderFrame === mainWindow.webContents.mainFrame` 与主帧 origin 等于 `appOrigin`，并在 `mainWindow.webContents` 上阻止顶层跳转离开 `appOrigin`。

#### 1.4 平台能力识别、UI 防重入与状态机边界（P2-1–P2-4、P3-2–P3-3）
- **未签名 macOS 与 Windows 便携 `.zip`（P2-1）**：未签名 macOS 构建明确标记仅支持跳转发布页手动替换 DMG（避免下载 ~200 MB 后才报原始英文签名错）；Windows 侧检测 NSIS 安装标记（如卸载程序存在），便携 `.zip` 解压版降级为发布页更新，避免误装到 `%LOCALAPPDATA%\Programs\BiO`。
- **`runApply()` 防重入与卸载守卫（P2-2）**：在 `await confirmFn(...)` 之前加锁，返回后立即复查 `disposed` 与 `currentState?.downloaded === true`。
- **控制器状态机收紧（P2-3）**：`setAutoCheck` 成功保存后清理配置错误或将偏好错误与更新错误分槽；`download-progress` 仅在 `phase === 'downloading'` 生效；`installing` 阶段忽略非错误事件；下载失败清空过期进度；避免同一次失败被事件与 reject 双重 `#fail`。
- **`update-prefs.json` 读写一致性（P2-4）**：`SystemUpdateController.#writeAutoCheckPref` 保留未知 JSON 键或在 `desktopManaged === true` 时短路，避免覆写主进程偏好。
- **同日构建版本与退出前脏/忙态守卫（P3-2、P3-3）**：Nightly 版本号附加构建序号（如 `YYYYMMDD.<run_number>`）避免同日 `workflow_dispatch` 版本号碰撞；退出安装前检查求解忙态/未保存改动；`downloaded` 态允许手动复检；支持受校验的 `BIO_DESKTOP_UPDATE_RELEASE_URL` 覆盖并对 UI 错误文本做单行摘要。

---

### Batch 2：BIM 文件 I/O 安全边界、上传生命周期与三维视口右键菜单

#### 2.1 全路径路由收口至 `fileIoCapabilities`（P0-4）
- **根因**：`examples/bio-demo-web/server.ts:8429-8474` 仅对带 `{ source }` 的 `/api/bim/project/open` 和 `/api/ifc/links` 走 `resolveFileSourceRequest()`；旧 `{ path }` 载荷以及全部 `/api/bim/project/save`、`/api/bim/project/probe`、`/api/ifc/open` 完全绕过 `localFiles=false` 与 `BIO_LOCAL_FILE_ROOTS`。`packages/bio-plugin-ifc/src/project.ts:426` 的 `resolveBimProjectPath()` 放行任意绝对路径且无 `realpath`/符号链接防护；`saveBimProjectDocument()` 直接写盘无 `lstat` 与 `flag: 'wx'`；Web 上传的 `.biobim.json` 内含任意绝对 `links[].path` 会被 `probeLinks()` `stat()` 并被前端再 POST 给 `/api/ifc/links` 读取。
- **契约**：
  - 所有接路径的 BIM/IFC 路由（含旧 `{ path }`、`/api/bim/project/{open,save,probe}`、`/api/ifc/{open,links}`）统一经 `fileIoCapabilities` 校验（`localFiles === false` 时拒绝任意本地路径，返回 `403 local-files-unavailable`，仅允许只读访问 `DATA_DIR/ifc-uploads/` 内的合法上传文件）。
  - `resolveBimProjectPath()` 与 `saveBimProjectDocument()` 必须执行 `realpath` 边界校验、`lstat` 拒绝符号链接目标、临时文件使用 `flag: 'wx'`。
  - Desktop 前端（`ribbon.js`、`project-store.js`）统一使用 `{ source }` / `{ sink }` 载荷。

#### 2.2 `/api/ifc/links` 上限对齐、消除 6–8 倍内存放大与落盘泄漏（P1-4、P1-5）
- **根因**：
  - `fileIoCapabilities.maxUploadBytes` 默认 `200 MiB`（Base64 JSON 后约 `267 MiB`），但 `/api/ifc` 硬编码 `maxBodyBytes: 256 MiB`，导致 192–200 MiB 文件在前端完成编码后才被服务端 413 拒收。
  - `resolveFileSourceRequest()` 无条件重做 `toString('base64')` 但调用方丢弃；对本机 `{ source: { kind: 'path' } }` 甚至把整份大型 IFC 读入主线程内存后再丢弃字节，并错按 `maxUploadBytes`（200 MiB）截断本机 512 MiB 上限。
  - `examples/bio-demo-web/src/bim-upload.ts:56-82` 将 `writeFile(tmp)` 放在 `try/catch` 外部且无 `flag: 'wx'`；先落盘后校验导致非法/损坏上传在 `DATA_DIR/ifc-uploads/` 永久堆积且无配额、无卸载/退出清理；同名并发 `rename` 在 Windows 可能 `EPERM`/`EBUSY`；`persistUploadedIfc` 异常未被结构化捕获。
- **契约**：
  - `/api/ifc/links` 的 `source.kind === 'path'` 改走只 `stat` 的 `checkLocalFilePath()`（采用 `maxFileBytes`），绝不在主线程读取全文件；`source.kind === 'upload'` 改走 `readFileSource()` 消除多余 Base64 往返，并将 `/api/ifc` `maxBodyBytes` 与 `base64JsonBodyLimit(fileIoCapabilities.maxUploadBytes)` 对齐（后续可补原始二进制流式上传端点）。
  - `persistUploadedIfc` 将 `writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })` 移入 `try/catch` 清理块、按 `<sha256>.ifc` 去重存储（显示名仅存元数据）、增加同 hash 并发合并、启动清 `.tmp-*` 与目录配额 LRU；路由返回非 2xx 时立即回收新落盘文件；捕获写盘异常并返回 `{ ok: false, error: { code: 'file-write-failed', message } }`。

#### 2.3 相对链接路径、SaveAs 一致性与视口右键菜单细节修复（P2-5–P2-7、P3-4–P3-5）
- **相对链接路径（P2-5）**：`packages/bio-plugin-bim/client/project-store.js:1253` 使用 `probe?.resolvedPath ?? docLink.path`；`packages/bio-plugin-ifc/src/http.ts:442` 相对路径以 `host.workspaceRoot` 解析而非 `process.cwd()`；`links.ts:201` 按 `realpath()` 去重避免符号链接起双 Worker。
- **Desktop/Web SaveAs 一致性（P2-6）**：`ribbon.js:347` 与 `main.ts:128-156` 补齐 `try/catch` 错误提示；Web 下载成功后清除 `dirty`（保留 `projectPath: null`）；空上传项目按 `hasOpenedProject` 允许保存；Linux GTK 未自动补 `.biobim.json` 时自动补后缀；`app.js:660-680` `downloadBytes` 用 `try/finally` 确保释放 `<a>` 与 `URL.revokeObjectURL`。
- **三维视口右键菜单与 `showAll()`（P2-7、P3-4–P3-5）**：
  - `viewport-panel.js:1049-1056` 反选前先判 `store.getVisibleElements().length === 0`，消除全选后反选误报「当前没有可见构件」。
  - `contextmenu` `preventDefault()` 挂到 `root` 而非仅 `canvasHost`，阻止 `.bio-bim-viewport-empty` 上叠加浏览器原生菜单。
  - `onPointerUp` 校验 `pointerId` 与 `button`；`wheel`、`resize`、`window.blur` 时关闭菜单并复位 `pointerDown`。
  - `project-store.js:1739-1747` 的 `showAll()` 在无任何隐藏/隔离时短路不标脏，有变更时先置 `entry.visible = true` 并合并为单次 `commit()`。
  - 右键菜单项改用 `<button type="button" role="menuitem">` 并与 Ribbon 同步禁用态及方向键/回车导航。

---

### Batch 3：AI 图片输入边界防护、会话稳定性与交互竞态（ADR-0081）

#### 3.1 跨消息 Base64 展开总上限与零拷贝读写（P1-6）
- **根因**：`examples/bio-demo-web/src/ai-images.ts:393-454` 仅限制单条消息 4 张图，跨消息无总张数/总字节上限，长对话或恶意重复引用 10 MB 图片可在 `JSON.stringify(body)` 膨胀到数百 MB～数 GB 导致 V8 OOM；`saveAiImage` 用 `readFile` 判重并存在多处冗余 `Buffer`/`Uint8Array` 拷贝。
- **契约**：
  - `materializeChatMessages` 强制跨消息总量上限（默认最多 12 个图片分片、总解码字节 ≤ 32 MiB），超限返回 HTTP `413`（`ai-images-payload-too-large`）；`parseImageAttachments` 对单消息内重复 `id` 去重。
  - `saveAiImage` 改用 `access(target)` 判重；消除 `readAiImage` / `materializeChatMessages` 的多余缓冲拷贝。

#### 3.2 消除图片拒收或关开关后的会话永久锁死（P1-7）
- **根因**：`packages/bio-plugin-ai/client/runtime.js:750-755` / `938-955` 在轮次失败后仍将带 `attachments` 的 user 消息写入 `state.history`（且受 `minRecentTurns = 2` 保护永不裁剪）；服务端 `server.ts:7575` 在关闭 `imageInput` 时扫描全部历史消息返回 `403 ai-image-input-disabled`，导致后续纯文本全部被拒。
- **契约**：
  - `status === 'error'` 且无助手回复时，不得将失败轮次的 `attachments`（或中毒 user 轮次）写入 `state.history`。
  - 服务端关闭 `imageInput` 时仅拒绝最新一轮含图；历史轮次中的图片附件（或磁盘已清理的旧图片文件）统一降级为文本占位符（如 `[历史图片已省略]`），确保会话可继续对话。

#### 3.3 上传期取消竞态与控制词静默吞图（P1-8、P2-9）
- **根因**：`packages/bio-plugin-ai/client/panel.js:2880-2964` 上传复用面板级 `abort.signal`（点「停止」不中断网络请求），`await` 后缺 `token !== sendToken` 守卫，且 `finally` 复位 `busy=false` 缺 `token === sendToken` 校验导致立即重发被前一次请求静默掐断；提交 `"stop"`/`"取消"` 或计划审批锁期间未检查 `runtime.submit` 返回值，导致图片已上传落盘且输入框被静默清空。
- **契约**：
  - 每次 `send()` 创建独立 `sendAbort = new AbortController()`（由 `stopRun()` 与面板销毁共同中止）并传入 `uploadImageImpl` 与 `rulesClient.refresh`；每个 `await` 后均校验 `token !== sendToken || !busy`；`finally` 仅在 `token === sendToken && runtime.status !== 'running'` 时释放 `busy`。
  - 上传前先校验 `isControlCommand(text)`，并检查 `runtime.submit()` 返回态：被拒时给明确提示且不提前清空待发图片与输入框。

#### 3.4 报错分类准确度、拖放/粘贴冲突、落盘配额与纵深加固（P2-8、P2-10–P2-11、P3-6–P3-9）
- **错误识别（P2-8）**：`packages/bio-plugin-ai/src/image-errors.ts` 给 `image(s)?` / `vision` / `multimodal` / `image_url` 加 `\b` 词边界并排除上下文溢出错误（避免误判 `revision`/`division`/`image tokens`）；补齐 DeepSeek 非视觉报错（`ChatCompletionRequestContent`）、FastAPI/Pydantic（`should be a valid string`）、中文拒收文案及 HTTP `413` 提示；`stream.ts:323` 与 `server.ts:7310` 统一透传 `status` 与 `code: 'image-input-unsupported'`。
- **拖放遮罩与混合剪贴板（P2-10）**：`app.js` 在 capture 阶段 `drop` 时确保隐藏 `.bio-file-drop-overlay`（防止 `.webp` 无 OS MIME 导致全屏遮罩永久卡住）；`onImagePaste` 在剪贴板同时含非空 `text/plain`（或图片输入不可用）时优先保留原生文本粘贴。
- **`DATA_DIR/ai-images/` 配额与 GC（P2-11）**：增加总字节配额（`BIO_AI_IMAGES_MAX_BYTES`）与基于 `ai-sessions/*.json` 活跃引用的孤儿清理（带宽限期）。
- **纵深安全与细节（P3-6–P3-9）**：`GET /api/ai/images/:id` 补齐 `Cross-Origin-Resource-Policy: same-origin`、`Content-Security-Policy: default-src 'none'; sandbox` 与 `capabilities.ai` 门禁；`parseImageAttachments` 校验 `mime` 白名单；补齐 PNG 8 字节头 + `IHDR`、WebP VP8 同步码 `9D 01 2A` 与 JPEG `0xDA`/`0x00` 校验；`images.js:229` 仅在 `file.type === ''` 时按后缀推断；`/compact` 语义摘要保留纯图片轮次占位说明。

---

## 验收与回归要求

每一批修复合并前必须满足：
1. 对应模块全量单测与新增回归单测 100% 通过（覆盖本 ADR 列出的每一项 P0/P1/P2 边界用例）。
2. `pnpm run typecheck`、`pnpm run check:server-imports`、`pnpm run check:brand`、`pnpm run check:ai-tools` 全绿。
3. Batch 1 完成后触发一次 Nightly 打包或运行增强后的 `smoke-desktop-package.mjs`，确认 `resources/app-update.yml` 与 `latest*.yml` / `*.blockmap` 一致且无遗漏。

## 2026-12-31 修订：第 4 项 S2K 工字型下翼缘补列已纳入 v10 实施

- 本文背景第 4 项（`122aa7d0`）的等翼缘 `t2b=t2`、`tfb=tf` 最小修复，现由
  [ADR-0099](0099-document-v10-and-migration.md)（v10 不等翼缘）与
  [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)（`t2b/tfb`、SD Section 单 I、
  Link 表 round-trip）完整承接；该最小修复作为回归基线保留，不再单独扩展。
- 本文 Batch 1–3 的审计结论与修复契约不受影响；本文“不改变结构 / BIM 文档持久化格式版本”
  仅指当时审计的三个批次。v10 格式升级由 ADR-0099 单独决策，旧 v9 程序打开 v10 文件会由版本门拒绝。
