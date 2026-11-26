# P84 多工作区根目录（workspace roots）

分支 `feat-workspace-roots`，基线 `main@7f08e99`，端口 **5159**。
验收脚本 `p84-acceptance.mjs` 自起演示服务（`BIO_DATA_DIR=/tmp/p84-data`、
`BIO_WORKSPACE_DIR=/tmp/p84-default`、第二根 `/tmp/p84-second`），
本次运行 **37 / 37 PASS**，控制台 0 error，0 pageerror。

截图：`p84-01-roots-settings.png`（设置页根列表）、
`p84-02-file-manager-roots.png`（文件管理器切到第二根）、
`p84-03-new-project-root.png`（新建项目选根 + 路径预览）、
`p84-04-remove-root-warning.png`（当前项目占用时移除被阻止）。
日志：`p84-verify-log.txt`。

## 默认根与 `BIO_WORKSPACE_DIR` 的语义

| 情况 | 行为 |
|---|---|
| 没有 `DATA_DIR/workspace-roots.json` | 用 `BIO_WORKSPACE_DIR`（已设置）或 `~/bio-projects` **播种** `id=default` 的根；目录不存在则 `mkdir -p` |
| 已有配置文件 | **完全以配置文件为准**，不再看 `BIO_WORKSPACE_DIR` |
| 播种目录创建失败 | 根仍登记（`exists:false`），接口返回可读原因；进程不崩、不退出 |
| `BIO_DATA_DIR` 默认 | `~/.bio`（与既有设置存储同一目录） |

`BIO_WORKSPACE_DIR` 只负责**第一次播种**：运维改 env 不会覆盖用户后来在设置里
添加/改名的根——否则每次改部署变量都会静默丢掉用户配置。

配置文件形如（版本字段用于未来的结构迁移；读到不认识的版本会先备份再重建）：

```json
{
  "version": 1,
  "roots": [
    { "id": "default", "name": "项目", "path": "/home/user/bio-projects" },
    { "id": "work", "name": "工作盘", "path": "/mnt/work/bio" }
  ]
}
```

写盘是**同目录临时文件 + rename**；写失败时内存不变（界面不会出现"看起来加了、
刷新就没了"）。

## 工作区 id 命名空间

| id 形状 | 含义 |
|---|---|
| `<根 id>:<相对 POSIX 路径>` | 新命名空间，例如 `default:测试项目`、`work:子目录/项目` |
| `fs:<相对 POSIX 路径>` | **旧 id**，一律解析到 `default` 根（项目文件与 `project.json` 都没动） |
| `portal-frame` 等 | 演示夹具，id 不变 |

- 根 id 规则：小写字母开头、字母/数字/`-`、≤32 字符；保留字 `fs`（避免与旧前缀
  歧义）。新增时可用 ASCII 名称自动生成 slug，否则退回 `root-2`、`root-3`……
- 服务端在响应里把 `fs:` 输入规范化成 `default:`（例如 `/api/state` 的
  `workspace.id`），旧 id 继续可用但列表只显示新 id。
- 未知根给 **可操作 400**：列出当前可用根 id；未知项目给"目录不存在/缺
  `project.json`"的可读 404。

## 工作区列表与跨根发现

`GET /api/workspaces` = 夹具 + **全部根**下深度 ≤3 的磁盘项目：

- id 带根前缀；同名项目在不同根下不会冲突；
- 按 **canonical 路径**去重（先到先得）并返回 `warnings`：嵌套根、符号链接
  重叠时同一份项目只出现一次；
- 单个根扫描失败（目录被删/无权限）只记 warning，夹具与其它根照常返回。

## 文件管理器

`GET /api/workspace/files?root=<根 id>&path=<相对路径>`：

- `root` 缺省 = `default` 根（旧客户端不带该参数仍然工作）；
- 路径词法拒绝绝对路径 / `..` / 反斜杠 / 空字节，`realpath` 后必须落在那一个根内；
  跨根浏览只能通过切换 `root`；
- 响应带 `rootId` / `rootName` / `root`（绝对路径）；
- 面板顶部根下拉（根名 + 路径 tooltip），切根后路径回到该根；只读边界不变；
  没有任何根时给"去设置里添加"的可操作空态。

## 新建项目

对话框顶部新增根下拉；目录浏览与创建请求都带 `root`；路径预览显示
`根名/相对路径/项目名`（例如 `第二根改名/验收项目`）。创建成功返回
`<根 id>:<相对路径>`，随后照常刷新工作区列表并自动打开。没有根时禁用创建并
提示去设置里添加（不再让用户点出一个必失败的 400）。

## 移除根

- **只取消显示，绝不删除文件**：注册表没有任何删除目录的调用，只重写 JSON；
- 当前打开的项目属于该根时服务端 **409 阻止**，错误原文显示在设置页：
  "请先保存，然后切换到其它工作区（或关闭当前项目）再移除"；
- `default` 根不允许移除（旧 `fs:` id 的解析锚），但可以改名 / 改路径；
- 移除后项目从工作区列表消失，磁盘上的 `project.json` 原样保留；
- 改**路径**同样会改变保存目标，当前打开的项目属于该根时也 409 阻止（改名放行，
  因为改名不影响路径）。

## 设置页

「设置 → 工作区根目录」列出：名称、路径、是否默认、是否存在、是否可写、
项目数；支持添加（名称 + 绝对路径 + 可选 id，服务端校验）、行内改名、两步移除
确认（确认文案逐字写明"只取消显示，不删除任何文件"）。所有失败原样显示服务端
原因（相对路径 / 不存在 / 不可写 / 重复 / 占用 / 默认根保护）。

添加根目前用"输入绝对路径 + 服务端校验"，没有复用目录浏览 API 做任意路径选择：
浏览 API 只能看**已登记根内部**，无法从根外挑一个目录，贸然复用会让用户以为
"只能选这些"。这是可以后续补的交互，不影响服务端契约。

## 服务端 API

| 方法与路径 | 说明 |
|---|---|
| `GET /api/workspace/roots` | 快照：`roots[]`（含 exists/writable/projectCount/isDefault/error）+ `defaultRootId` + `warnings` + `configPath` |
| `POST /api/workspace/roots` | `{action:'add', name, path, id?}` / `{action:'update', id, name?, path?}` / `{action:'remove', id}`，成功返回新快照 |
| `GET /api/workspaces` | 夹具 + 全部根的磁盘项目（新 id）+ `warnings` |
| `GET /api/workspace/files?root=&path=` | 按根只读列目录 |
| `POST /api/workspace/create` | `{root?, parent, name}` → `{id, name, path, rootId}` |
| `POST /api/workspace/save` | 按会话当前工作区（新/旧 id 都行）原子写回项目 |

## 测试

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | 通过（见下） |
| `node --test examples/bio-demo-web/src/*.test.ts` | **505 / 505**（基线 470 + 新增 35） |
| `node --test packages/bio-plugin-files/test/logic.test.js` | **18 / 18**（新增 3） |
| `node scripts/i18n-coverage.mjs` | 见运行输出（≥ 62.4%） |
| 真机验收 `node docs/ui-mockups/real/p84-acceptance.mjs` | **37 / 37 PASS** |

新增测试覆盖：根初始化（env 优先 / `~/bio-projects` / 目录创建失败）、增删改
校验（相对路径 / 文件 / 主目录 / 文件系统根 / 重复 canonical 路径含符号链接
别名 / 非法 id / 默认根保护）、嵌套根 warning、移除不删文件、配置原子写
（无 `.tmp` 残留）、id 解析（新 / 旧 `fs:` / 未知根 / 没有 default）、跨根发现
去重与计数、跨根创建/打开/保存、文件浏览 `..` 与符号链接越界；客户端覆盖
文件管理器根解析/选择、新建项目 root 请求与预览、设置页输入校验/请求体/
移除确认文案/服务端错误透出。

## 遗留与已知限制

- **嵌套根**：允许登记，发现时按 canonical 路径去重并给 warning；没有做"禁止
  嵌套"的强约束（用户可能就想把子目录单独挂出来）。
- **权限**：只检查目录 `W_OK`；父目录不可写、只读挂载的写入失败仍会在创建项目
  时由 `workspace-projects` 报可读错误。
- **危险路径黑名单**：固定为文件系统根 `/` 与用户主目录本身（外加"必须是可写
  目录"），没有做成可配置项；要加更多禁入目录需要改 `workspace-roots.ts` 的
  路径校验并补测试。
- **Windows 路径**：服务端按 POSIX 语义处理根路径（要求以 `/` 开头）；Windows
  盘符/UNC 未适配（当前部署是 Linux）。
- **移除 default 根**：有意禁止（旧 `fs:` id 的解析锚）。如果需要"彻底清空根"，
  应先改某个根的 id 为 default（当前 update 不支持改 id）——这是后续可补的操作。
- **添加根**：只做绝对路径输入 + 校验，未做根外目录浏览器（原因见上）。
- 项目移动/重命名仍不在范围内：根移除只取消挂载。
