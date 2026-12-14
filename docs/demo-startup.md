# 演示服务启动（含 DXF/DWG 导入）

> 面向"把演示服务真正跑起来、并能导入图纸轴线"的部署/验收说明。
> 包内细节见 [`examples/bio-demo-web/README.md`](../examples/bio-demo-web/README.md)，
> 图纸内核的构建命令见 [`draft-rs/README.md`](../../draft-rs/README.md)。

## 一键启动

演示服务可以直接 `node server.ts` 启动，但 DXF 需要 draft-rs 的 Node wasm 产物、
DWG 需要原生 `draft-sidecar`。`examples/bio-demo-web/start-demo.sh` 把这两条配置
固定下来：

```bash
cd examples/bio-demo-web
./start-demo.sh                                  # → http://127.0.0.1:5199
PORT=5199 BIO_PROFILE=struct ./start-demo.sh     # 显式端口 / 专业
```

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | `5199` | HTTP 端口 |
| `BIO_PROFILE` | `struct` | 装配的 profile |
| `DRAFT_MODULE` | `<仓库>/../draft-rs/pkg/draft_io.js` | DXF 解析（draft-rs 的 Node wasm） |
| `BIO_DWG_SIDECAR` | `<仓库>/../draft-rs/target/release/draft-sidecar` | DWG 解析（原生 sidecar） |

- 默认路径按脚本自身位置推导：`examples/bio-demo-web/../../../draft-rs`（与本仓库
  **同级**的 draft-rs）；也兼容仓库内 `bio/draft-rs` 的布局。
- `DRAFT_MODULE` 显式设置时原样使用；否则只在默认产物存在时导出。
- `BIO_DWG_SIDECAR` **只有可执行文件存在才导出**；缺失时打印一行提示并继续启动
  （DWG 导入返回 503 `import-parser-unavailable`），不阻断服务。
- 脚本最后 `exec node server.ts`（前台）；常驻方式由调用者决定：
  `setsid nohup ./start-demo.sh >/tmp/bio-demo.log 2>&1 &`。

## 首次构建 wasm / sidecar

命令与产物路径见 [`draft-rs/README.md`](../../draft-rs/README.md) 的「构建」一节：

```bash
cd draft-rs

# DXF：Node 目标 wasm → pkg/draft_io.js
cargo build -p draft-io --target wasm32-unknown-unknown --release
wasm-bindgen --target nodejs --out-dir pkg --out-name draft_io \
  target/wasm32-unknown-unknown/release/draft_io.wasm
# 等价一步： (cd crates/draft-io && wasm-pack build --target nodejs --release --out-dir ../../pkg --out-name draft_io)

# DWG：原生 sidecar → target/release/draft-sidecar
PATH="$HOME/.cargo/bin:$PATH" cargo build --release -p draft-sidecar
# 或： bash scripts/build-sidecar.sh
```

## 验证解析器确实生效

`struct` profile 不装 CAD 插件，`/api/draft/*` 返回 503 是**预期**；DXF/DWG 导入走
结构侧的轴线端点：

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5199/api/profile        # 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5199/api/draft/files    # 503（struct 无 CAD，预期）

# DXF：200 + { layers, kinds, warnings }（证明 DRAFT_MODULE 生效）
curl -s -X POST --data-binary @plan.dxf \
  'http://127.0.0.1:5199/api/struct/axes/import/scan?name=plan.dxf'

# DWG：sidecar 可用时 200（坏文件 400 解析失败）；只有缺 sidecar 才是 503
curl -s -X POST --data-binary @plan.dwg \
  'http://127.0.0.1:5199/api/struct/axes/import/scan?name=plan.dwg'
```

## 运行态改进：重启后自动打开上次工作区

演示服务的文档会话只在服务端内存：重启后 `/api/struct/state` 的 `document` 为
`null`。结构工作台页面现在把**上次成功打开的工作区 id** 记在
`localStorage['bio.lastWorkspace.v1']`：

- `?workspace=<id>` 优先（分享链接 / 验收脚本不被本地记录覆盖）；
- 否则自动恢复上次工作区（先 `GET /api/state?workspace=<id>` 探针，再交给工作台）；
- 探针失败 / 文档缺 / 打开失败 → **清除记录**，回退列表第一项，并在持久横幅里
  给出可读原因；
- 只有装配了结构工作台（`capabilities.structAnalysis`）的页面生效。

限制：记录只在当前浏览器，换浏览器 / 清缓存 / 隐私模式会丢；服务端不持久化文档。

验收：`node docs/ui-mockups/real/start-demo-acceptance.mjs` 与
`node docs/ui-mockups/real/auto-open-workspace-acceptance.mjs`
（各自自起临时端口、隔离 `/tmp`，不改 5199）。
