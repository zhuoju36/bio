# P77 验收：文件页「新建」磁盘项目工作区 + 设置入口迁到「系统」组

分支 `feat-file-new`（worktree `/home/zhuoju36/software-automation/bio-wt/file-new`，
基线 `1a34ee4`）。目标是两件用户需求：

1. 左栏「设置」按钮移到 Ribbon「文件」页最后，做成独立「系统」组的大按钮；
2. 「打开」前面新增「新建」：选文件夹 + 命名项目，在磁盘上建一个真正的项目
   工作区（目录 + `project.json`），创建后自动打开；后续「保存」写回项目文件。

## 1. 最终契约

### 1.1 设置入口

| 项 | 结论 |
|---|---|
| 左栏 | 删除 ⚙；顶行只剩工作区选择器 + 收起按钮（`−`）。`shell.openSettings()` 仍是公开方法 |
| Ribbon 命令 | `id: bio.file.settings`、`tab: file`、`group: system`、`groupLabel: 系统`、`order: 100`、`size: large`、齿轮图标 |
| 位置 | 「文件」页最后一个分组、最后一个大按钮（导出组之后） |
| 既有行为 | `?settings=1` 直接打开抽屉、✕ 关闭、语言切换均不变 |

### 1.2 磁盘项目工作区

| 项 | 结论 |
|---|---|
| 项目格式 | `WORKSPACE_ROOT` 下某个目录 + `project.json`（完整 v4 `ProjectDocument`） |
| 工作区 id | `fs:<相对 POSIX 路径>`，例如 `fs:测试项目`、`fs:A组/子项目`；不含绝对路径 |
| 发现 | 递归深度 ≤ 3；目录含普通文件 `project.json` 即项目；跳过隐藏目录、`node_modules`、符号链接；项目目录不再向下递归 |
| 列表信息 | `name` = 目录名，`description` = 相对路径（**不**从 `project.json.name` 取，改文档名不会悄悄改左栏） |
| 创建 | `POST /api/workspace/create { parent?, name }` → `{ id, name, path }`；父目录必须已存在（不递归建父目录）；目录内写最小合法 v4 文档：`name` = 项目名、新 guid、空 members/工况、默认材料 C30、默认截面 `400×400`、`formatVersion: 4` |
| 打开 | `/api/state?workspace=fs:<rel>` 读 `project.json`；`/api/solve` 的 workspace 解析同口径；文档 `origin` 新值 `workspace` |
| 保存 | `POST /api/workspace/save`：当前活动文档属于磁盘项目 → 临时文件 + rename 原子写回 `project.json`，返回 `{ saved: true, path }`；非磁盘项目 → 200 + `{ saved: false, reason: 'not-workspace-project' }`；失败 → 400/500 + 可操作 message |
| 客户端保存 | 先调 `/api/workspace/save`；`saved:true` → 广播 `bio:document-saved`、状态栏「已保存到项目目录」；`saved:false` → 原有 picker/下载回落；500 → 原样显示服务端 message，不静默改下载 |
| 新建命令 | `id: bio.file.new-project`、`tab: file`、`group: file`、`order: 5`、`size: large`（排在「打开」10 之前） |

### 1.3 路径安全

- 词法层拒绝：非字符串、空字节、绝对路径、反斜杠、`..` 逃逸、隐藏目录段、
  `node_modules` 段；
- 真实层用 `realpath` 比较目标与根目录：父目录/项目目录经符号链接指向 root
  之外一律拒绝；
- 项目名：非空（trim 后）、≤ 80 个 Unicode 码点、不含 `/ \ : * ? " < > |`、
  不含控制字符、不以 `.` 开头、不是 `node_modules`；
- 创建：只允许在已存在父目录下新建**一层**目录，目标已存在直接 400，不覆盖
  任何已有文件；
- 保存：只覆盖已存在项目的 `project.json`，先确认项目可读；临时文件隐藏命名，
  失败清理；不触碰目录内其它文件。

### 1.4 归属（为什么保存知道写回哪）

宿主打开工作区时 `POST /api/struct/open` 的请求体带 `workspace`；服务端
`DocumentSession` 据此登记"工作台当前文档属于哪个工作区"。`/api/workspace/save`
只认这份会话归属，**不认请求体里客户端说的项目**，避免把 A 项目文档写进 B 项目。

## 2. 真机验收

环境：5168 端口、`BIO_WORKSPACE_DIR=/tmp/p77-workspace`、Playwright Chromium；
验收脚本 `p77-acceptance.mjs` 真实点击、真实写盘，每一步都回读磁盘。

| 步骤 | 结果 |
|---|---|
| 左栏无 ⚙，顶行只有「−」 | PASS |
| 「文件」页分组顺序：文件 → 导入 → 导出 → **系统**；系统组有 `bio.file.settings` 大按钮 | PASS |
| 命令顺序：新建(5) → 打开(10) → 保存(20) → 另存为(30) … → 设置(100) | PASS |
| 点击「设置」打开抽屉、✕ 关闭 | PASS |
| 「新建」对话框：根目录列出 `子目录A`，进入/返回、预览 `测试项目` | PASS |
| 创建后左栏出现「测试项目」并自动选中 `fs:测试项目` | PASS |
| 磁盘 `/tmp/p77-workspace/测试项目/project.json`：v4、name、空模型、C30、400×400 | PASS |
| 「构件」工具两次点击画出一根构件（真实模型改动） | PASS |
| 「保存」后状态栏「已保存到项目目录」，磁盘文件含 1 根构件、guid 不变 | PASS |
| 再建同名项目 → 行内「目录已存在：测试项目…」且对话框保持打开 | PASS |
| F9/F10/F11 折叠/展开、切选项卡功能区高度 122px 不变 | PASS |
| `?settings=1` 仍直接打开设置抽屉 | PASS |
| 控制台 0 错误（同名 400 为脚本预期响应） | PASS |

合计 **46 / 46 项 PASS**，日志见 [`p77-verify-log.txt`](p77-verify-log.txt)。

截图：

- [`p77-01-file-new.png`](p77-01-file-new.png)：文件页（新建在打开前 + 系统组设置）
- [`p77-02-new-dialog.png`](p77-02-new-dialog.png)：新建项目对话框（目录浏览 + 名称 + 路径预览）
- [`p77-03-workspace-created.png`](p77-03-workspace-created.png)：创建后自动打开的空项目
- [`p77-04-saved-to-project.png`](p77-04-saved-to-project.png)：画构件后保存到项目目录

## 3. 测试与验证

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | **2565 / 259 / 680 / 408**，0 fail（skipped 23，全为既有跳过项） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **680 / 680**（基线 675，+5 保存契约） |
| `node --test examples/bio-demo-web/src/*.test.ts` | **408 / 408**（基线 377，+19 磁盘工作区 +12 新建对话框） |
| `pnpm run typecheck` | 通过 |
| `node scripts/i18n-coverage.mjs` | **61.2%**（基线 61.0%；新增 3 条保存词条已收录） |

新增测试覆盖的决策点：

- 服务端：创建成功/重名/非法名/父目录不存在/越界（`../`、绝对路径、symlink）/
  发现深度与跳过规则/`state` 与 `solve` 解析 `fs:`/保存原子写且 guid 不变/临时
  文件不残留/非磁盘项目 `saved:false`；
- 客户端：保存优先 `workspace/save` 的 saved true / saved false 回落 / 500 报错；
- 新建：名称校验、目录过滤、路径/面包屑/预览、创建请求 400 原文、创建→刷新列表→
  选中新项目的顺序、列表刷新失败仍可打开、创建失败不碰外壳、无对话框/无 fetch
  的可读错误；
- shell：左栏顶行只有收起按钮、没有 ⚙。

## 4. 改动落点

- `packages/bio-ui/src/shell.ts`：删除左栏设置按钮（及 `applyStaticTexts` 中的
  标题重算）；`openSettings()` 保留。
- `packages/bio-ui/src/shell.test.ts`：左栏断言改为"1 个图标按钮、文本 `−`"。
- `examples/bio-demo-web/public/app.js`：注册 `bio.file.settings` 与
  `bio.file.new-project` 两条宿主命令。
- `examples/bio-demo-web/public/new-project.js`：新建对话框（目录浏览/面包屑/
  名称校验/预览/行内错误）+ 可单测的创建流程。
- `examples/bio-demo-web/src/workspace-projects.ts`：磁盘项目的发现/创建/读取/
  保存与路径安全（新模块）。
- `examples/bio-demo-web/src/workspace-save.ts`：`/api/workspace/save` 的纯逻辑。
- `examples/bio-demo-web/server.ts`：列表合并、创建/保存端点、`workspaceRoot`
  传入 state/solve、打开请求的 workspace 归属登记。
- `examples/bio-demo-web/src/{current-document,state,solve,struct-open}.ts`：
  `fs:` 解析与 `origin: 'workspace'`、`workspaceRoot` 上下文。
- `packages/bio-plugin-struct-workbench/client/file-commands.js`：保存优先
  `workspace/save` + 三态解析。
- `packages/bio-plugin-struct-workbench/client/messages.js`：3 条中英词条。

## 5. 遗留 / 已知边界

1. **重命名 / 删除项目不提供**：本任务只做"创建 + 列表 + 打开 + 保存"四件事。
2. **不支持"根目录本身是项目"**：`project.json` 直接放在 `WORKSPACE_ROOT` 下不会
   被发现（避免 `fs:` 空路径）；项目必须在根目录的子目录里。
3. **扫描深度固定 3 层**：更深目录里的 `project.json` 不会出现在列表；如需更深
   可调 `PROJECT_SCAN_MAX_DEPTH`，但目前没有"手动输入路径打开"的入口。
4. **Windows 路径**：id 与路径按 POSIX（`/`）处理，反斜杠一律拒绝；演示服务按
   Linux 部署，未做 Windows 盘符/大小写不敏感适配。
5. **保存不改变浏览器原有回落策略**：只有"当前活动文档属于磁盘项目"才写回项目；
   夹具/外部打开的文件仍然走 picker 或下载。
6. **项目名与文档名可以不同**：创建时相同；之后若在别处改 `project.json.name`，
   左栏仍显示目录名（发现口径），这是有意的：列表按目录定位项目。
7. **既有 bug（未在本任务修复）**：`model-lock.js` 的 `withModelLock` 用 Proxy
   包写方法，而宿主桥接用 `Object.defineProperties`（默认 non-configurable）挂
   `generate / previewGeneration / undo`，Proxy 不变量导致「轴网生成」命令报
   `'get' on proxy: property 'generate' is a read-only and non-configurable...`。
   与本任务改动无关；验收因此改用「构件」点画完成真实模型改动。建议另开任务：
   把 `withModelLock` 改成复制属性描述符的普通对象包装，并补 non-configurable
   方法回归测试。
