# 统一文件 IO 边界（M0 / M1）

面向「打开 / 导入 / 导出」的**统一文件来源与目标契约**：能力检测、本机路径
安全层、双模端点与客户端宿主 `api.fileIO`。

- **M0（已完成）**：打开 / 导入双模（`FileSource` = 上传 / 本机路径）；
- **M1（已完成）**：导出双模（`FileSink` = 下载 / 本机路径），服务端原子写盘，
  客户端 `api.fileIO.save`；
- **M2（未做）**：保存 / 另存为接受 `{ target }`，本批不动。

M1 的 `sink` 与 M0 的 `source` 是**对称的两半**：读与写共用同一份
`BIO_LOCAL_FILE_ROOTS`、同一套路径安全规则与同一组错误码。

## 1. 契约

```ts
type FileSource =
  | { kind: 'upload'; name: string; bytesBase64: string } // 服务端收到的字节
  | { kind: 'path'; name?: string; path: string }        // 仅 localFiles 能力下接受

type FileSink =
  | { kind: 'download' }                                 // 响应照旧，客户端下载
  | { kind: 'path'; path: string; overwrite?: boolean }  // 服务端写盘（仅 localFiles）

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
  服务使用；
- `writeFileSink(sink, bytes, { capabilities, maxBytes })`：**唯一**写入入口
  （同目录临时文件 + `rename` 原子替换）；
- `resolveFileSink(value)` / `resolveFileSinkQuery(searchParams)`：请求体 /
  GET query 的 `sink` 解析（形状错误 400 `file-sink-invalid`）。

端点侧的“响应 + sink → 最终帧”统一在 `src/export-target.ts`
（`respondExportWithSink`）：下载态原响应一个字不改，路径态从响应体取
`bytesBase64` / `text`（CSV 显式给字节）写盘，失败不写盘。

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
| `file-too-large` | 413 | 超过单文件上限（路径 / 上传 / 导出写盘） |
| `file-source-invalid` | 400 | `source` 形状不对 / base64 非法 / 空 base64 |
| `file-sink-invalid` | 400 | `sink` 形状不对 / 显式 `overwrite:false` 撞已存在文件 |
| `file-write-failed` | 500 | 写盘失败（权限 / rename 失败；**不留半文件**） |

错误体统一 `{ ok:false, error:{ code, message, field } }`（结构化打开端点沿用
`{ error, issues }`）；客户端按 `code` 分支，不看中文文案。

### 3.1 写入侧额外规则（M1）

1. 只有 `capabilities.localFiles === true` 才接受 `{kind:'path'}`；否则 403
   `local-files-unavailable`；
2. 目标路径同样拒绝 NUL / `..` / 相对路径；结尾带分隔符视为目录写法
   → 400 `file-not-regular`；
3. **父目录** `realpath` 后必须落在允许根内（父目录上的符号链接逃不出根）；
4. 目标已存在：目录 / 设备 400 `file-not-regular`；**符号链接目标一律 403**
   （即使指向根内也不接受，避免“写到了链接指向的那份文件”）；普通文件允许
   覆盖；
5. 字节数超过上限 → 413 `file-too-large`（与上传同口径）；
6. 写入 = 同目录随机临时文件（`wx`）→ `rename`；失败删临时文件并回
   500 `file-write-failed`。

**覆盖口径（M1 定案）：允许覆盖已存在文件**，响应带 `overwrote:true` 与
`warning`（“目标文件已存在，已覆盖”）。需要拒绝覆盖的调用方显式传
`overwrite:false`，此时 400 `file-sink-invalid`、原文件不动。没有“默认拒绝”
模式：导出的语义就是生成一份新文件，多一道确认只会让客户端多一次往返。

## 4. 双模矩阵（M0）

| 入口 | 上传（旧，保留） | 本机路径（M0） |
| --- | --- | --- |
| 轴网 `POST /api/struct/axes/import[/scan]` | body 原始字节 + `?name=`（不变） | `{ source: {kind:'path'} }`，`options` 可随体 |
| 结构项目 `POST /api/struct/document/open` | `{ document: <对象或 JSON 文本> }`（不变） | `{ source: {kind:'path'} }`，服务端读文件后同一 `parse → validate → open` |
| 3D `POST /api/geo/import-dxf` | `{ bytesBase64 }`（不变） | `{ source }`；DXF 上限 32 MB |
| 3D `POST /api/geo/import-3dm` | `{ bytesBase64 }`（不变） | `{ source }` |
| 3D 原生按路径 `POST /api/geo/import-3dm-path` | — | 保留（不经过统一层，绕开 base64 大文件） |

所有路径输入都走同一个 `readFileSource`，端点不得各写一套校验。

## 4.1 导出双模（M1）

| 入口 | 下载（缺省，旧行为） | 本机路径（M1） |
| --- | --- | --- |
| `GET /api/struct/export/results.csv?case=` | CSV 文本 + BOM | `?sink=path&path=<绝对路径>`（`savePath=` 同义）→ `{ok:true,savedPath,bytes,filename}` |
| `GET /api/struct/export/model.csv` | CSV 文本 + BOM | 同上 |
| `POST /api/struct/export-dxf` | `{ok:true,bytesBase64,...}` | body `{...options, sink:{kind:'path',path}}` → `{ok:true,savedPath,bytes,...}` |
| `POST /api/struct/export-s2k` | `{ok:true,text,...}` | 同上（响应仍带 `text`，写盘按 UTF-8） |
| `POST /api/geo/export-dxf` | `{ok:true,bytesBase64,...}` | body `{sink}` → `{ok:true,savedPath,bytes,...}` |
| `POST /api/geo/export-3dm` | `{ok:true,bytesBase64,...}` | body `{sink}` → `{ok:true,savedPath,bytes,...}` |

约束：

- `sink` 缺省或 `{kind:'download'}` → **原响应一个字节不改**（客户端下载）；
- 导出失败（400 / 409 / 422 / 503）时**不写盘**，错误帧原样返回；
- 路径态响应保留端点自己的 `stats` / `warnings` / `skipped` / `layers`，
  只补 `savedPath`、`bytes`（实际写入字节数）、`filename`（+ 覆盖时的
  `overwrote` / `warning`）；
- 导出的字节 = 下载态客户端会拿到的同一份字节（CSV 的 BOM 也原样写）；
- 导出成功后**不改文档、不产生 undo**（六个端点本来就是只读命令）。

## 5. 客户端宿主 `api.fileIO`

`examples/bio-demo-web/public/file-io-client.js`（纯逻辑，可 `node --test`）：

- `requiresPathPrompt(capabilities, allowPath)`
- `formatCapabilitiesHint(capabilities)`
- `toSourcePayload(source)`、`readSourceAsBase64(source)`
- `normalizeCapabilities(raw)`、`createCapabilitiesCache({ fetchImpl?, endpoint? })`
- `saveTargetOf(value)`、`toSinkPayload(target)`（M1）
- `createFileSaver({ capabilities, download, hostDialog, pathPrompt })`（M1）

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

// M1：选导出目标（下载 / 本机路径），返回后由调用方决定 sink 或取字节下载
api.fileIO.save({ name, bytes?, mime?, allowPath? })
// allowPath && localFiles===true:
//   - window.__BIO_HOST__.fileDialog.save({ suggestedName, mime }) 存在 → 原生保存框
//   - 否则宿主弹「保存到本机路径 / 下载」二选一对话框
//   - 选路径 → { kind:'path', path }（客户端不写盘；调用方把 sink 传给服务端）
//   - 选下载 → 传了 bytes 就立即 Blob 下载；没传则回 { kind:'download' }
// 否则直接下载 / 回 { kind:'download' }
// 取消 → null
```

`save` 的 `bytes` 是**可选**的：导出端点的 `sink` 必须在请求前决定，所以插件
通常先 `save({name, mime, allowPath:true})` 拿目标，选下载时取到服务端字节后
再下载。旧宿主没有 `api.fileIO.save` → 插件按“下载”处理（保持 M0 前行为）。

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

保存对话框（M1，待壳实现）：

```ts
window.__BIO_HOST__.fileDialog.save({
  suggestedName: string, mime: string,
}): Promise<{ path: string } | { kind: 'download' } | null>
```

`null` = 用户取消；`{path}` / `{kind:'path'}` = 写本机路径；`{kind:'download'}`
= 用户明确选择下载。宿主没有保存对话框时，插件退回归宿的「路径输入框 +
下载」二选一对话框。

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
| `packages/bio-ui/src/client-plugin.ts` | `FileIOApi` 可选契约类型（M1：`save` / `FileSinkPayload`） |

### 6.1 M1 接入点

| 文件 | 变更 |
| --- | --- |
| `examples/bio-demo-web/src/file-source.ts` | `writeFileSink` / `FileSink` / 写侧错误码（新） |
| `examples/bio-demo-web/src/export-target.ts` | `respondExportWithSink` / `exportArtifactOf`（新） |
| `examples/bio-demo-web/server.ts` | 六个导出端点接受 `sink`（GET query / POST body） |
| `examples/bio-demo-web/public/file-io-client.js` | `createFileSaver` / `saveTargetOf` / `toSinkPayload`（新） |
| `examples/bio-demo-web/public/app.js` | `api.fileIO.save` + 保存目标对话框 + Blob 下载 |
| `packages/bio-plugin-struct-workbench/client/file-commands.js` | 导出四命令先选目标；CSV 走 query `sink` |
| `packages/bio-plugin-struct-workbench/client/dxf-export-dialog.js` / `s2k-export-dialog.js` | 请求体带 `sink`；路径态不下载 |
| `packages/bio-plugin-cad3d/client/geo-session.js` / `index.js` | 3D DXF / 3DM 导出带 `sink`；路径态不下载 |
| `packages/bio-ui/src/client-plugin.ts` | `FileIOApi.save` / `FileSinkPayload` / `SaveTarget` |

其余插件里的“下载”入口（例如文档 JSON 下载、其它插件的导出按钮）本批**未接**
本机路径，统一列 TODO：接入时调用 `api.fileIO.save` 并给端点加 `sink`。

## 7. 待办

### M2：保存 / 另存为

- `POST /api/struct/document/save`、`/save-as` 接受 `{ target }`；
- 原子写（临时文件 + rename）、覆盖确认、越界 403 复用同一套错误码；
- 保存后刷新文档 guid / 撤销点语义与现有 `recordOpen` 对齐。

### M1 后续（本批未做）

- 流式 / 分块写盘与进度（当前整包进内存，与上传同口径）；
- `GET /api/struct/document.json` 等“下载”端点接 `sink`（本批只接六个导出）；
- 3DM path 真机覆盖依赖 `rhino3dm` / `bio-3dm-native`；本批真机覆盖
  DXF path 与 3DM（无 brep 时的 wasm 写盘），含 brep 的原生 sidecar 不在验收内。

### 其它已知限制

- 桌面壳原生文件对话框（`window.__BIO_HOST__.fileDialog.open`）接口已约定，
  等待壳实现；当前无壳时走宿主路径输入框。
- 3DM 的 `path` 真机覆盖依赖 `bio-3dm-native` / `rhino3dm`；M0 验收覆盖
  DXF path（轴网 / 3D）与项目 JSON path，3DM path 由单测（导出夹具 → 写盘 →
  `{source:path}`）覆盖；M1 导出 3DM 到路径的真机覆盖见
  `docs/ui-mockups/real/file-io-m1-acceptance.mjs`（无 brep 的 wasm 路径）。
- 上传仍是「整包进内存」（base64 / 原始字节）；超大文件的**流式**处理、
  分块上传与进度、`BIO_MAX_UPLOAD_BYTES` 与全局 body 上限的关系留在后续批次。
