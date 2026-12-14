# `@building-in-one/bio-desktop`

BiO（Building in One）桌面应用壳子，基于 Electron 封装本地 `@building-in-one/bio-server` 运行时与独立专业套件目录（`~/.bio/suites` / `%APPDATA%\BiO\suites`）。

- 桌面本体通过 GitHub Actions 每晚北京时间凌晨 02:00（UTC 18:00）自动构建并发布到 GitHub Pre-release（`nightly-desktop`）。
- 桌面服务端作为独立子进程（`ELECTRON_RUN_AS_NODE=1`）运行在 `resources/server/` 中，不写入只读 `app.asar`，保证 `worker_threads`、OCCT WASM、`~/.bio/suites` 动态加载与平滑重启（`exit 75`）完全与 CLI 一致。
