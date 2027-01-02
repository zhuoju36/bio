# 统一文件 IO 边界（M0 / M1 / M2 / M3 / M4）

面向「打开 / 导入 / 导出 / 保存」的**统一文件来源与目标契约**：能力检测、本机
路径安全层、双模端点、文档身份与客户端宿主 `api.fileIO`。

- **M0（已完成）**：打开 / 导入双模（`FileSource` = 上传 / 本机路径）；
- **M1（已完成）**：导出双模（`FileSink` = 下载 / 本机路径），服务端原子写盘，
  客户端 `api.fileIO.save`；
- **M2（已完成）**：保存 / 另存为双模 + **文档身份**（`sourcePath` /
  `workspaceId`）+ dirty 口径 + 2D 图纸保存目标。见 §4.2 / §4.3。
- **M3（已完成）**：最近打开（`localStorage` + 失效校验）、窗口拖放（结构
  `.json` / 二维 `.dxf/.dwg` / 三维 `.3dm/.dxf`）、工作区目录入口与
  `BIO_SERVER_FILES` 演示模式自动提升、二维按本机路径打开、桌面壳原生文件
  对话框（`window.__BIO_HOST__.fileDialog`，Electron 45 真机验收）。
  见 §4.4 / §6.3 / §6.4。
- **M4（已完成）**：BIM 查看工作台的「打开项目」/「导入 IFC」接入统一文件
  IO（`api.fileIO.pick`）——桌面壳走原生对话框，Web 端走浏览器上传；项目
  上传文本直接校验打开，IFC 上传内容寻址落到数据目录后按真实路径进链接
  注册表。见 §6.5。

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

## 4.2 保存 / 另存为（M2）

端点（`examples/bio-demo-web/src/document-api.ts`，HTTP 帧在 `server.ts`）：

| 端点 | 请求 | 行为 |
| --- | --- | --- |
| `POST /api/struct/document/save` | `{}` / `{sink?}` | 有 `sink.path` → 序列化当前文档 → 原子写盘 → 身份切到该路径；无 sink → 按身份写回（见下） |
| `POST /api/struct/document/save-as` | `{sink, allowIssues?}`（`sink` 必填） | 校验 → 复制换新 guid → `path` 写盘（身份切过去）/ `download` 回字节 |

**save 的三分支**（无 sink 时）：

1. `documentIdentity.kind === 'file'` → 写回 `sourcePath`；
2. `kind === 'workspace'` → 调既有 `saveWorkspaceDocument`：是磁盘项目就写
   `project.json`（`savedPath` 是项目相对路径，与既有 `/api/workspace/save`
   一致）；不是磁盘项目（夹具工作区）→ 400 `save-target-unknown`；
3. 没有身份（还没打开文档 / 外部 POST 的文档）→ 400 `save-target-unknown`，
   客户端提示「先打开 / 另存为」。

`save` 带 `{sink:{kind:'path',path}}` 是「保存到本机路径」：字节与
`/api/struct/document.json` **同一序列化**（`serializeDocumentText`，缩进 2 空格），
成功后身份变成该路径；`overwrite:false` 撞已存在文件按 M1 口径 400
`file-sink-invalid`。写盘失败不降级（原样 403 / 404 / 413 / 500）。

`save-as` 的两态：

- `path`：原文件**一个字节都不改**；新文件 guid = 响应里的 `newGuid`；
  成功后身份切到新路径（客户端随后从该路径 `document/open` 副本）；
- `download`：回 `{ok:true, bytesBase64, filename, newGuid}`，服务端不写盘；
  **下载态不产生文件身份**（见 §7 已知限制）。

校验沿用 `validateProjectDocumentV8`：有 error 级问题 → 400 `document-invalid`
+ `issues`，**不写盘**。`allowIssues:true` 是客户端在用户确认「仍然保存」后的
显式覆盖（与既有另存为二次确认一致），响应会带回 `issues`。

错误码沿用 M1：越界 403 `file-path-outside-roots`、无本机能力 403
`local-files-unavailable`、写失败 500 `file-write-failed`（临时文件 + rename，
**不留半文件**）。求解中按既有约定 409（`respondSolveInProgress`）；锁定态不拦
保存（保存不修改模型，与 `/api/workspace/save` 同口径）。

### 4.2.1 文档身份

`DocumentSession` 的 `DocumentSource` 增加 `sourcePath?` / `sourceName?`：

- `POST /api/struct/document/open {source:{kind:'path'}}` 成功后记录
  `realpath` 后的路径与显示名；
- 工作区 / 夹具 / 生成替换 / 换工作区打开 → 清空 `sourcePath`（不能把 A 写进
  B 的文件）；撤销恢复内容时保留文件身份（恢复的是同一份文档的旧内容）；
- `POST /api/struct/state` 的 `documentIdentity` 是**只读投影**：

```ts
documentIdentity:
  | { kind: 'file'; path: string; name: string; workspaceId?: string }
  | { kind: 'workspace'; workspaceId: string }
  | null
```

口径：**本机单用户 demo 如实给出绝对路径**（客户端 toast / 验收脚本要显示
保存目标）；多用户部署若要把 `state` 暴露给非本机会话，需按会话裁剪
`path`（本批不做鉴权，写在这里作为边界说明）。

### 4.2.2 2D 图纸（DXF）

`POST /api/draft/save` 与 `/api/draft/save-as` 增加可选 `{sink}`：

- `sink.path`：生成 DXF 字节 → `writeFileSink` 原子写到 roots 内（越界 403）；
- `sink.download` / 不给 sink：**保持原行为**——`/api/draft/save` 回
  `{data:<base64>}` 由客户端下载；`/api/draft/save-as` 不给 sink 仍写服务器
  图纸目录（`DRAFT_DIR`）并回 `path`；
- 写盘字节 = 下载态客户端会拿到的同一份字节（单测 + 真机逐字节比对）。

### 4.3 客户端 dirty 与命令（M2）

- **结构**：沿用 Wave3 的状态栏「● 未保存」与 `bio:document-saved` /
  `bio:document-opened` / `bio:document-replaced` 事件，不新增第二套关闭提示
  （仓库里没有 `beforeunload` 守卫，本批也不加——浏览器不允许自定义关窗文案）。
  签名基线补充了 `axes` 计数：轴线不参与派生，不加它「加一条轴线」不会点亮标记。
- **2D**：`commandState().dirty` = `editor.stack.size !== savedStackSize`；
  打开 / 保存 / 另存为成功后重置基线，画布底部状态栏显示「● 未保存」。
- **命令**：
  - `struct.file.save`：`file` 身份 → `POST …/document/save`（无 sink）；
    `workspace` → 现有流程（`/api/workspace/save` + 下载回落）；没有身份 →
    提示先打开 / 另存为；旧服务端（`state` 无 `documentIdentity` 字段）回落
    现有流程。
  - `struct.file.save-as`：新宿主先问「保存到本机路径 / 下载」（复用 M1
    对话框）→ `save-as {sink}` → 路径态从新路径打开副本、下载态下载后打开
    副本；没有 `api.fileIO.save` 的旧宿主维持 M2 前的客户端复制流程。
  - 2D 保存 / 另存为：`api.fileIO.save` 存在时同样双模；从本机路径另存为后
    「保存」直接写回该路径，否则仍写图纸目录。
  - 成功后 toast 显示目标（路径 / 项目相对路径），失败显示服务端原文。

### 4.4 最近文件 / 拖放 / 工作区目录（M3）

#### 4.4.1 失效校验端点

`POST /api/file-io/check-paths`，请求体 `{ paths: string[] }`（最多 200 条、
单条 4096 字符）。逐条按与 `readFileSource({kind:'path'})` **相同的安全规则**
检查（能力 / `..` / 绝对路径 / `realpath` / roots / 普通文件 / 上限），但只
`stat`、**不读文件字节**。响应：

```json
{
  "ok": true,
  "results": [
    { "path": "/abs/a.json", "valid": true, "realPath": "/abs/a.json", "name": "a.json" },
    { "path": "/abs/missing.json", "valid": false, "code": "file-not-found",
      "status": 404, "message": "文件不存在：/abs/missing.json。" }
  ]
}
```

请求体形状不对 → 400 `file-source-invalid`。没有本机文件能力时逐条返回
`local-files-unavailable`（不是把整张最近列表清空）。

#### 4.4.2 客户端最近文件

`public/recent-files.js`（纯逻辑）用 `localStorage` 键 `bio.recentFiles.v1`
保存 `{kind:'path', path, name, at}`，按路径去重、最多 20 条；存储不可用 / JSON
损坏时读回空表、写入静默失败，不抛异常。

- 记录时机：结构项目按路径打开成功、保存回文件成功、另存为到路径成功；
- 失效判定：打开「最近打开」对话框时调用 `check-paths`；校验请求本身失败时
  只提示「校验未完成」，**不把全部路径误判成失效**；
- 清除：单条「移除」、`清除失效（N）` 一键移除全部失效条目、`清空全部`。

#### 4.4.3 拖放打开

宿主在窗口级监听 `dragenter/dragover/drop`，把第一个文件转成统一 `FileSource`：

- `localFiles === true` 且桌面壳提供 `fileDialog.pathForFile`（Electron 的
  `webUtils.getPathForFile`）→ `{kind:'path'}`；路径仍由服务端 `readFileSource`
  校验，客户端不做放行决定；
- 否则读 `File.arrayBuffer()` → `{kind:'upload'}`（与 `<input type=file>` 同源）。

宿主广播 `bio:file-dropped`（`detail.source`），当前工作台认领并置
`detail.handled = true`：

- 结构工作台：`.json` 项目文件 → 统一打开端点；
- 二维 CAD：`.dxf` / `.dwg` → `/api/draft/open` 的 `{source}`（路径或上传）；
- 三维建模：`.3dm` → 整份替换导入，`.dxf` → 追加曲线（一条 undo）；
- S2K 等其它格式仍走各自菜单入口（本批未接）。

#### 4.4.4 工作区目录

- 文件面板新增「打开目录…」（`api.fileIO.openDirectory`）：桌面壳原生目录框
  优先，Web 回落为宿主路径输入框；选中后调既有 `POST /api/workspace/roots
  {action:'add'}` 注册为工作区根。项目 id 仍是 `<根 id>:<相对路径>`，与已有
  `workspaceId` 身份一致。
- 按路径打开**磁盘项目目录内**的文件时，服务端用
  `workspaceIdForLocalFilePath` 找到所属项目，文档身份同时带
  `{kind:'file', path, workspaceId}`：保存仍写回该文件本身，不改成写
  `project.json`；`workspaceId` 只表达归属。保存 / 另存为落到项目目录内时
  同样合并（`documentSaveResponse` / `documentSaveAsResponse` 的
  `workspaceIdForPath`）。
- `BIO_SERVER_FILES=1` 的演示模式把**已登记的工作区根**并入文件 IO 允许根
  （`syncFileIoRoots`；新增 / 改路径 / 移除后即时同步），因此得到：
  - 客户端 `api.fileIO.pick` / `save` 选中一个不在根内的本机路径时，自动把
    **文件所在目录**登记为工作区根；后续打开 / 保存即可通过 roots 校验，目录
    也出现在文件面板与工作区列表里。登记失败（例如父目录是主目录 / 文件系统
    根）不伪造成功，仍由原始 FileSource 校验报错。
  - 这就是"把本机路径提升为工作区（根目录 + 相对路径）"的实际落点；没有为
    任意服务器目录新建独立的"文件浏览器"端点，目录浏览沿用工作区文件面板。

#### 4.4.5 桌面壳原生对话框

`packages/bio-desktop` 主进程注册三个 IPC：

| 通道 | preload API | 返回 |
| --- | --- | --- |
| `bio:file-dialog:open` | `window.__BIO_HOST__.fileDialog.open({accept,title})` | `{kind:'path', path, name}` / `null` |
| `bio:file-dialog:save` | `window.__BIO_HOST__.fileDialog.save({suggestedName, mime})` | `{path}` / `null` |
| `bio:file-dialog:open-directory` | `window.__BIO_HOST__.fileDialog.openDirectory({title})` | `{path}` / `null` |

- 只接受主窗口发来的 IPC；其它 webContents 回 `null`；
- 打开框按 `accept` 生成过滤器；保存框只保留 `suggestedName` 的最后一段并补
  扩展名，renderer 不能借此指定目录；
- 桌面壳默认把 `BIO_LOCAL_FILE_ROOTS` 设为用户主目录（外部显式设置时以外部
  配置为准），否则原生对话框选出的路径会被服务端 roots 校验拒绝；
- 预加载额外暴露 `fileDialog.pathForFile(file)`（`webUtils.getPathForFile`）
  供拖放取回本机路径。
- 真机验收见 `docs/ui-mockups/real/file-io-m3-electron-acceptance.mjs`
  （Electron 45 + Xvfb + XTEST）：open 选中返回 path、save 返回本机路径、
  openDirectory 取消均通过，见 §6.4。

#### 4.4.6 二维按本机路径打开（`/api/draft/open`）

- `/api/draft/open` 现在接受 `{source: FileSource, ...选项}`：DXF 走 wasm，
  DWG 走原生 sidecar；没有 `source` 时保持按 `DRAFT_DIR` 文件名打开的原行为。
- 路径来源使用 `resolved.path`；上传的 DWG 没有可交给 sidecar 的路径时，落到
  `DRAFT_DIR` 的 `.bio-upload-*.dwg` 临时文件，打开完成即删除，且该来源不接受
  后台全量索引（临时路径会先消失）。
- 二维「打开图纸」对话框新增「从本机选择…」（`api.fileIO.pick` 双模）；打开后
  身份切到本机路径，Ctrl+S / 保存写回原路径；拖放 `.dxf` / `.dwg` 走同一个
  端点与同一套 FileSource 校验。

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

// M3：最近打开（localStorage + 失效校验）
api.fileIO.recent.list() / add(entry) / remove(pathOrKey) / clear()
api.fileIO.recent.check(paths) // POST /api/file-io/check-paths → { ok, results }

// M3：选择本机目录（工作区目录入口）
api.fileIO.openDirectory({ title? }) // → { path } | null
```

`save` 的 `bytes` 是**可选**的：导出端点的 `sink` 必须在请求前决定，所以插件
通常先 `save({name, mime, allowPath:true})` 拿目标，选下载时取到服务端字节后
再下载。旧宿主没有 `api.fileIO.save` → 插件按“下载”处理（保持 M0 前行为）。

`api.fileIO` 是**可选加法契约**：旧宿主没有它时插件必须退回自己的
`<input type=file>`（上传仍可用，只是没有本机路径入口）。桌面壳的原生对话框
接口（M3 已由 `packages/bio-desktop` 实现）：

```ts
window.__BIO_HOST__.fileDialog.open({
  accept, title, allowPath, allowUpload,
}): Promise<
  | { kind:'path'; path:string; name?:string }
  | { kind:'upload'; name:string; bytes?:Uint8Array; bytesBase64?:string }
  | null
>
```

保存对话框（M1，M3 已由桌面壳实现）：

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

### 6.2 M2 接入点

| 文件 | 变更 |
| --- | --- |
| `examples/bio-demo-web/src/current-document.ts` | `DocumentSource.sourcePath/sourceName`、`DocumentIdentity`、`documentIdentity()`、`noteSavedFile` |
| `examples/bio-demo-web/src/file-source.ts` | 路径来源回传 `realpath`（`path`），供文档记身份 |
| `examples/bio-demo-web/src/document-api.ts` | `documentSaveResponse` / `documentSaveAsResponse` / `serializeDocumentText`（新） |
| `examples/bio-demo-web/server.ts` | 两个保存端点；`/api/struct/state.documentIdentity`；`document/open` 记路径；2D save / save-as 接受 `sink` |
| `packages/bio-plugin-struct-workbench/client/file-commands.js` | `readDocumentIdentity` / `saveDocument` / `saveDocumentAs`；save / save-as 双模 |
| `packages/bio-plugin-cad/client/viewport.js` | 2D 保存 / 另存为双模、`savedStackSize` dirty、`saveFileAsToTarget` |
| `packages/bio-plugin-cad/client/dialogs.js` | 新宿主「另存为」先选保存目标 |
| `examples/bio-demo-web/public/app.js` | dirty 签名补 `axes` 计数 |
| `packages/bio-plugin-struct-workbench/client/messages.js` | 保存目标 / 下载态身份文案 |
| `docs/ui-mockups/real/file-io-m2-acceptance.mjs` | 真机验收（自起 5948，roots 指向临时目录） |

### 6.3 M3 接入点

| 文件 | 变更 |
| --- | --- |
| `examples/bio-demo-web/src/file-source.ts` | `checkLocalFilePath` / `LocalPathCheckResult`（路径校验抽出，读 / 校验共用） |
| `examples/bio-demo-web/server.ts` | `POST /api/file-io/check-paths`；打开 / 保存磁盘项目内文件时合并 `workspaceId`；`/api/draft/open` 接受 `source`；serverFiles 动态根 |
| `examples/bio-demo-web/src/workspace-roots.ts` | `workspaceIdForLocalFilePath`（文件路径 → 项目工作区 id） |
| `examples/bio-demo-web/public/recent-files.js` | 最近文件纯逻辑（新；`localStorage` + 失效判定） |
| `examples/bio-demo-web/public/file-drop.js` | 拖放来源纯逻辑（新；路径 / 上传） |
| `examples/bio-demo-web/public/app.js` | `api.fileIO.recent` / `openDirectory`；窗口拖放事件；目录选择对话框 |
| `packages/bio-plugin-struct-workbench/client/recent-dialog.js` | 「最近打开」对话框（新） |
| `packages/bio-plugin-struct-workbench/client/file-commands.js` | `struct.file.recent`；打开 / 保存 / 另存为记录最近；`openDropped` |
| `packages/bio-plugin-struct-workbench/client/index.js` | 监听 `bio:file-dropped`，认领结构 `.json` |
| `packages/bio-plugin-cad/client/viewport.js` / `dialogs.js` / `index.js` | 2D `{source}` 打开、本机文件入口、`.dxf/.dwg` 拖放 |
| `packages/bio-plugin-cad3d/client/index.js` | `.3dm` / `.dxf` 拖放导入 |
| `packages/bio-plugin-files/client/file-panel.js` / `index.js` | 工作区面板「打开目录…」按钮 + 注册根 |
| `packages/bio-desktop/src/main.ts` / `preload.cjs` / `file-dialog.ts` | 原生 open / save / openDirectory IPC 与 `pathForFile`；参数构造单测 |
| `packages/bio-desktop/src/runtime.ts` | 桌面壳默认 `BIO_LOCAL_FILE_ROOTS=用户主目录`（可被外部配置覆盖） |
| `packages/bio-ui/src/client-plugin.ts` | `FileIOApi.recent` / `openDirectory` 可选契约 |
| `docs/ui-mockups/real/file-io-m3-acceptance.mjs` | M3 主验收（自起 5949；Web 宿主） |
| `docs/ui-mockups/real/file-io-m3b-acceptance.mjs` | 2D 路径打开 / 保存 / 拖放、3D 拖放、serverFiles 自动提升根（18 项） |
| `docs/ui-mockups/real/file-io-m3-electron-acceptance.mjs` | Electron 45 + Xvfb + XTEST 原生 open / save / openDirectory（10 项） |

### 6.4 M3 验收记录

| 脚本 | 结果 |
| --- | --- |
| `file-io-m3-acceptance.mjs` | 26/26（最近文件、拖放结构 JSON、工作区根注册、身份合并） |
| `file-io-m3b-acceptance.mjs` | 18/18（2D 本机 DXF 打开 / 保存回写 / 拖放；3D `.3dm` / `.dxf` 拖放；serverFiles 动态根与自动提升） |
| `file-io-m3-electron-acceptance.mjs` | 10/10（真实 Electron 45 + GTK：open 取消 / 选中返回路径、save 取消 / 返回建议名路径、openDirectory 取消；preload/IPC 与服务端 roots 校验） |

### 6.5 M4（BIM 查看工作台：打开 / 导入）

| 文件 | 变更 |
| --- | --- |
| `packages/bio-plugin-ifc/src/project.ts` | `openBimProjectText`（上传文本走同一套 JSON 校验 / 链接探测）；`/api/bim/project/open` 接受 `{text, name}` |
| `packages/bio-plugin-ifc/src/links.ts` / `http.ts` | `POST /api/ifc/links` 接受 `reuseExisting:true`（上传来源同路径复用已有链接，不因默认显示名/专业不同回 409） |
| `examples/bio-demo-web/server.ts` | 宿主 IO 边界把 `/api/bim/project/open`、`/api/ifc/links` 的 `{source}` 解析成字节：项目文本直传；IFC 上传内容寻址落到 `DATA_DIR/ifc-uploads/<sha256>-<name>` |
| `examples/bio-demo-web/src/bim-upload.ts` | 上传 IFC 落盘（文件名安全化、内容寻址、原子写、幂等复用） |
| `packages/bio-plugin-bim/client/bim-dialogs.js` | `pickFileWithHost`：`api.fileIO.pick` 的 BIM 适配（桌面原生对话框 / 浏览器上传） |
| `packages/bio-plugin-bim/client/ribbon.js` | 「打开」「导入 IFC」走文件选择器；旧宿主回退手输路径 |
| `packages/bio-plugin-bim/client/project-store.js` / `bim-api.js` | `openProjectSource` / `importLinkSource`（上传来源）；路径流程不变 |
| 相关测试 | `project.test.ts`、`http-links.test.ts`、`bim-upload.test.ts`、`bim-api.test.js`、`ribbon.test.js`、`project-store.test.js` |

- Web 部署（`localFiles=false`）：浏览器选择文件后先上传；项目文档无磁盘身份
  （`projectPath=null`，保存先走另存为），IFC 上传落到数据目录后按真实路径进
  链接注册表（同内容重复上传幂等）。
- 桌面壳：原生对话框返回本机路径，项目打开与 IFC 导入仍走原来的路径流程。
- 「另存为」接入 `api.fileIO.save`：桌面壳弹系统保存对话框（选路径回写服务器
  项目文档 / 选下载则下载）；Web 部署（`localFiles=false`）直接下载项目文档。
  旧宿主（没有 `api.fileIO.save`）仍回退到服务器路径输入。
- 旧客户端的 `{path}` 载荷不经过 `{source}` 适配，既有行为不变。

## 7. 待办

### M3（已完成）

- 最近文件（`localStorage` + `/api/file-io/check-paths` 失效校验 + 文件页
  「最近打开」）已落地，见 §4.4.2。
- 拖放打开已接入结构 `.json`、二维 `.dxf/.dwg`、三维 `.3dm/.dxf`（路径 /
  上传双来源），见 §4.4.3；S2K 等其它格式仍是后续项。
- 工作区目录入口已接入（注册根 + 项目 id `<根 id>:<相对路径>` + 文件身份合并
  `workspaceId`），`BIO_SERVER_FILES=1` 时自动把所选本机文件目录提升为根并
  并入文件 IO 允许根，见 §4.4.4；没有另建独立服务器文件浏览器端点，目录浏览
  沿用既有工作区文件面板。
- 桌面壳原生 `fileDialog.open/save/openDirectory` 已实现，客户端自动优先使用，
 见 §4.4.5。
- 二维按本机路径打开 DXF/DWG（含上传 DWG 临时文件、保存回原路径）已接入，
  见 §4.4.6；3DM/DXF 拖放见 §4.4.3。
- 保存侧后续仍待做：流式写盘 / 进度（当前整包进内存）、`GET /api/struct/document.json`
  接 `sink`。

### 其它已知限制

- 拖放打开本批只认领结构 `.json`、二维 `.dxf/.dwg`、三维 `.3dm/.dxf`；S2K
  等其它格式仍走各自菜单入口。
- 3DM 的 `path` 真机覆盖依赖 `bio-3dm-native` / `rhino3dm`；M0 验收覆盖
  DXF path（轴网 / 3D）与项目 JSON path，3DM path 由单测（导出夹具 → 写盘 →
  `{source:path}`）覆盖；M1 导出 3DM 到路径的真机覆盖见
  `docs/ui-mockups/real/file-io-m1-acceptance.mjs`（无 brep 的 wasm 路径）。
- 上传仍是「整包进内存」（base64 / 原始字节）；超大文件的**流式**处理、
  分块上传与进度、`BIO_MAX_UPLOAD_BYTES` 与全局 body 上限的关系留在后续批次。
- **dirty 的边界**：结构以"派生失效面 + 轻量签名（guid/名称/nextId/集合条数/
  支座数/轴线数）"判定，不比较内容哈希；只改个别数值、且该值既不参与派生也
  不改集合条数的编辑（例如未被引用的材料参数、组合系数）仍不会点亮标记。
  2D 以撤销栈深度判定：视图状态（隐藏/选择）不计入，撤销回到保存点后视为干净。
- **未保存关闭提示**：仓库里没有 `beforeunload` 守卫，本批**不新增**（浏览器
  不允许自定义关窗文案）；切工作区/切专业的确认沿用 Wave3 已有的同一份 dirty
  标记。
- **下载态身份**：`save-as {sink:'download'}` 只把字节交给浏览器，服务端拿不到
  本机落盘位置，因此**不建立文件身份**；下一次「保存」仍走项目流程或提示另存为。
  这是"浏览器下载无法回读路径"的边界，不是遗漏。
- **页面刷新与身份**：刷新后宿主按工作区重新 `POST /api/struct/open`（工作区
  打开按契约清空 `sourcePath`），文件身份会丢失，需要重新「打开」文件；后续
  若要跨刷新保留，得把身份持久化到宿主 settings（M3 的最近列表只提供重新
  打开入口，不保留文档身份）。
- **绝对路径展示口径**：`/api/struct/state.documentIdentity.path` 与保存响应
  `savedPath` 都是服务端解析后的绝对路径，仅面向本机单用户 demo；多用户部署
  应在会话层裁剪这个字段（本批不做鉴权）。
- 2D 的 DWG 仍是只读（保存只写 DXF）；上传来源的 DWG 用图纸目录里的临时
  文件交给 sidecar，打开完成即删除，因此该来源不支持后台全量索引——需要
  后台索引时请用本机路径打开。
