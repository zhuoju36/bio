# 统一文件 IO 边界（M0）

面向「打开 / 导入」的**统一文件来源契约**：能力检测、本机路径安全层、双模
（上传 / 本机路径）端点与客户端宿主 `api.fileIO`。

M0 只覆盖**打开 / 导入**。导出（M1）与保存 / 另存为（M2）由后续批次接入同一
契约，本批次不动导出 / 保存逻辑。

## 1. 契约

```ts
type FileSource =
  | { kind: 'upload'; name: string; bytesBase64: string } // 服务端收到的字节
  | { kind: 'path'; name?: string; path: string }        // 仅 localFiles 能力下接受

type FileCapabilities = {
  upload: true
  localFiles: boolean        // 服务端能读本机路径（BIO_LOCAL_FILE_ROOTS 非空或 BIO_LOCAL_FILES=1）
  serverFiles: boolean       // 演示 / 开发：服务器目录模式（显式 flag，默认关）
  maxUploadBytes: number     // 单文件上限（默认 200 MB）
  roots: string[]            // 允许的本机根（realpath 后，仅回显允许根）
}
```

请求体统一为 `{ source: FileSource, ...端点自己的字段 }`，例如轴网导入的
`{ source, options }`。服务端在 **IO 边界**把 `source` 折叠成字节
（`data:...` 之外不再有第二种载荷形状），格式逻辑完全不变。

实现：`examples/bio-demo-web/src/file-source.ts`

- `resolveFileCapabilities(env)`：环境变量 → 能力快照（启动时解析一次）；
- `readFileSource(source, { capabilities, maxBytes })`：**唯一**读取入口；
- `resolveFileSourceRequest(payload, { capabilities, maxBytes })`：把
  `{ source, ...其它字段 }` 折叠成字节 + `bytesBase64`，供仍按旧字段解析的
  服务使用。

## 2. 能力检测

`GET /api/file-io` → `{ ok: true, capabilities }`。

| 环境变量 | 含义 | 缺省 |
| --- | --- | --- |
| `BIO_LOCAL_FILE_ROOTS` | 允许的本机根，多根 `:` 分隔；启动时 `realpath`、去重，不存在 / 非目录的项跳过并告警 | 空 |
| `BIO_LOCAL_FILES` | 显式允许本机路径的开关（`1` = 开）；**不自动造根**，没有 roots 时仍然什么都读不到 | 关 |
| `BIO_SERVER_FILES` | 服务器目录模式（演示 / 开发），M0 只回显，不提供端点 | 关 |
| `BIO_MAX_UPLOAD_BYTES` | 单文件上限（字节） | `200 MiB`（与轴网导入上限同口径） |

**Web 部署默认 `localFiles=false`**：只认环境变量，不自动回落到
`~/Documents` 之类的目录。`GET /api/file-io` 的 `roots` 只回显允许根，供
客户端提示。

## 3. 路径安全边界（写死）

`path` 只在 `capabilities.localFiles === true` 时接受；之后依次：

1. 拒绝含 `..` 段的写法、NUL、相对路径；
2. `realpath`（解析符号链接）；不存在 / 不可解析 → 404；
3. 解析结果必须落在某个允许根之内（按路径分隔符判前缀，不是裸字符串
   `startsWith`——`/root-evil` 不会被 `/root` 命中）；
4. 必须是**普通文件**（目录 / 设备等 400）；
5. `stat().size` 与**读取后实际字节**都要 ≤ 上限（读后复核 TOCTOU）。

| 错误码 | HTTP | 场景 |
| --- | --- | --- |
| `local-files-unavailable` | 403 | 部署没有开放本机路径（Web 默认） |
| `file-path-outside-roots` | 403 | 越界 / `..` / 相对路径 / 符号链接逃逸 |
| `file-not-found` | 404 | 路径不存在或不可读 |
| `file-not-regular` | 400 | 不是普通文件（目录等） |
| `file-too-large` | 413 | 超过单文件上限（路径或上传） |
| `file-source-invalid` | 400 | `source` 形状不对 / base64 非法 / 空 base64 |

错误体统一 `{ ok:false, error:{ code, message, field } }`（结构化打开端点沿用
`{ error, issues }`）；客户端按 `code` 分支，不看中文文案。

## 4. 双模矩阵（M0）

| 入口 | 上传（旧，保留） | 本机路径（M0） |
| --- | --- | --- |
| 轴网 `POST /api/struct/axes/import[/scan]` | body 原始字节 + `?name=`（不变） | `{ source: {kind:'path'} }`，`options` 可随体 |
| 结构项目 `POST /api/struct/document/open` | `{ document: <对象或 JSON 文本> }`（不变） | `{ source: {kind:'path'} }`，服务端读文件后同一 `parse → validate → open` |
| 3D `POST /api/geo/import-dxf` | `{ bytesBase64 }`（不变） | `{ source }`；DXF 上限 32 MB |
| 3D `POST /api/geo/import-3dm` | `{ bytesBase64 }`（不变） | `{ source }` |
| 3D 原生按路径 `POST /api/geo/import-3dm-path` | — | 保留（不经过统一层，绕开 base64 大文件） |

所有路径输入都走同一个 `readFileSource`，端点不得各写一套校验。

## 5. 客户端宿主 `api.fileIO`

`examples/bio-demo-web/public/file-io-client.js`（纯逻辑，可 `node --test`）：

- `requiresPathPrompt(capabilities, allowPath)`
- `formatCapabilitiesHint(capabilities)`
- `toSourcePayload(source)`、`readSourceAsBase64(source)`
- `normalizeCapabilities(raw)`、`createCapabilitiesCache({ fetchImpl?, endpoint? })`

`public/app.js` 的 `api.fileIO`：

```js
api.fileIO.capabilities({ refresh? }) // GET /api/file-io，缓存 + 并发合并
api.fileIO.pick({ accept, title?, allowPath? })
// allowPath && localFiles===true:
//   - window.__BIO_HOST__.fileDialog.open 存在 → 原生对话框
//   - 否则宿主弹「本机路径」输入框（提示允许根）+「上传文件」退路
// 否则：<input type=file> → { kind:'upload', name, bytes }
// 取消 → null
api.fileIO.readSourceAsBase64(source) // 上传字节 → base64
```

`api.fileIO` 是**可选加法契约**：旧宿主没有它时插件必须退回自己的
`<input type=file>`（上传仍可用，只是没有本机路径入口）。桌面壳的原生对话框
接口（待壳实现）：

```ts
window.__BIO_HOST__.fileDialog.open({
  accept, title, allowPath, allowUpload,
}): Promise<
  | { kind:'path'; path:string; name?:string }
  | { kind:'upload'; name:string; bytes?:Uint8Array; bytesBase64?:string }
  | null
>
```

## 6. 接入点（M0）

| 文件 | 变更 |
| --- | --- |
| `examples/bio-demo-web/src/file-source.ts` | 能力 + 安全层 + 请求体适配（新） |
| `examples/bio-demo-web/src/document-api.ts` | `documentOpenFromSourceResponse`（路径文本 → 同一打开链路） |
| `examples/bio-demo-web/server.ts` | `GET /api/file-io`；四个端点接受 `{source}` |
| `examples/bio-demo-web/public/file-io-client.js` | 客户端纯逻辑（新） |
| `examples/bio-demo-web/public/app.js` | `api.fileIO`（能力缓存 / 双模 pick / 路径对话框） |
| `packages/bio-plugin-struct/client/axes-import-dialog.js` | 文件选择改走 `api.fileIO.pick`；路径扫描/导入走 JSON |
| `packages/bio-plugin-struct-workbench/client/file-commands.js` | `struct.file.open/import` 双模；路径走 `{source}` |
| `packages/bio-plugin-cad3d/client/geo-session.js` | `import3dm` / `importDxf` 支持 `source` |
| `packages/bio-plugin-cad3d/client/index.js` | 导入命令走 `api.fileIO.pick`（保留预选 input 的验收路径） |
| `packages/bio-ui/src/client-plugin.ts` | `FileIOApi` 可选契约类型 |

## 7. 待办

### M1：导出双模

- `GET /api/geo/export-dxf` / `export-3dm`、结构 CSV / DXF / S2K 导出接入
  `{ source: {kind:'path',path} }`（服务端写盘）与 `download`（浏览器下载）
  两种目标；
- 能力新增 `localWrite`（`BIO_LOCAL_FILE_ROOTS` 可写子集 + 显式开关）；
- 与「保存 / 另存为」共用同一目标选择器，避免导出与保存两套路径校验。

### M2：保存 / 另存为

- `POST /api/struct/document/save`、`/save-as` 接受 `{ target }`；
- 原子写（临时文件 + rename）、覆盖确认、越界 403 复用同一套错误码；
- 保存后刷新文档 guid / 撤销点语义与现有 `recordOpen` 对齐。

### 其它已知限制

- 桌面壳原生文件对话框（`window.__BIO_HOST__.fileDialog.open`）接口已约定，
  等待壳实现；当前无壳时走宿主路径输入框。
- 3DM 的 `path` 真机覆盖依赖 `bio-3dm-native` / `rhino3dm`；M0 验收覆盖
  DXF path（轴网 / 3D）与项目 JSON path，3DM path 由单测（导出夹具 → 写盘 →
  `{source:path}`）覆盖。
- 上传仍是「整包进内存」（base64 / 原始字节）；超大文件的**流式**处理、
  分块上传与进度、`BIO_MAX_UPLOAD_BYTES` 与全局 body 上限的关系留在后续批次。
