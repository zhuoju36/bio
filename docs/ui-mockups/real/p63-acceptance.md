# P63 验收：右栏只读文件管理器（`bio-plugin-files`）

- 分支：`feat-file-manager`（基线 `cb7b20d`）
- 真机端口：`5184`（Playwright Chromium；不占用 5185–5189）
- 验收脚本：[p63-acceptance.mjs](p63-acceptance.mjs)
- 验收日志：[p63-verify-log.txt](p63-verify-log.txt)（42/42 PASS）
- 截图：
  - [p63-01-files-panel.png](p63-01-files-panel.png)
  - [p63-02-expanded-folder.png](p63-02-expanded-folder.png)
  - [p63-03-error-state.png](p63-03-error-state.png)

## 1. 工作区根目录的定义

```
BIO_WORKSPACE_DIR 优先；未设置时使用演示服务的启动目录 process.cwd()
```

实现位置：`examples/bio-demo-web/server.ts` 的 `WORKSPACE_ROOT`。服务端把
`resolve()` 后的**绝对路径**随每次响应下发（`root` 字段），面板头部原样显示，
`title` 悬停给完整路径——用户能确认自己看的是哪个目录。

本次真机验收用 `/tmp/p63-workspace` 作为 `BIO_WORKSPACE_DIR`，既验证了环境变量
优先级，也让截图里的目录内容可控。默认的 `process.cwd()` 路径在同一条代码路径上，
没有第二套分支。

## 2. 服务端契约（只读）

### 端点

```
GET /api/workspace/files?path=<相对 POSIX 路径，缺省根>
```

成功（200）：

```json
{
  "ok": true,
  "root": "/tmp/p63-workspace",
  "path": "",
  "entries": [
    { "name": "models", "kind": "dir", "size": 4096, "mtimeMs": 1795590620612.52 }
  ],
  "truncated": false
}
```

错误（400 / 404）：

```json
{ "ok": false, "error": { "code": "workspace-path-outside", "message": "路径逃出工作区根目录：../" } }
```

### 错误码

| code | HTTP | 触发条件 |
|---|---|---|
| `workspace-path-outside` | 400 | 绝对路径、`..` 逃出、空字节、realpath 后经符号链接逃出 root |
| `workspace-not-directory` | 404 | 目标是文件（只有文件夹可以展开） |
| `workspace-read-failed` | 404 | 不存在、无权限（EACCES/EPERM）、其它 `readdir`/`realpath` 失败 |

### 路径安全

1. `path` 按**相对 POSIX 路径**规范：拒绝绝对路径、空字节、规范化后以 `..`
   开头的路径；
2. 解析目标后 `realpath`，与 `realpath(root)` 做包含比较——符号链接指向 root
   之外会被拒；
3. 目录项用 `readdir` 的 dirent 分类、`lstat` 取大小/时间，**不跟随**目录项
   符号链接；软链接显示为 `other`，不能展开；
4. 排序：目录 → 文件 → 其它；同类按名字的码位比较（`<`，与 locale 无关）；
5. 单目录最多 **500** 项：先排序再截断，置 `truncated: true`，不抛错；
   `node_modules` 之类不做特殊隐藏。

### 只读边界

- 模块只有 `realpath` / `lstat` / `readdir` 三个读取调用；
- 不新增任何写端点：没有删除、重命名、新建、上传、下载；
- 非 GET 请求不匹配 `/api/workspace/files` 分支，落到静态处理得到 404
  （`curl -X POST` 实测 404），不存在"POST 触发列目录"的入口。

### curl 证据

```text
$ curl -sS -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:5184/api/workspace/files?path=../'
{"ok":false,"error":{"code":"workspace-path-outside","message":"路径逃出工作区根目录：../"}}
HTTP 400

$ curl -sS -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:5184/api/workspace/files?path=README.md'
{"ok":false,"error":{"code":"workspace-not-directory","message":"不是目录：README.md（只有文件夹可以展开）"}}
HTTP 404

$ curl -sS -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:5184/api/workspace/files?path=locked'
{"ok":false,"error":{"code":"workspace-read-failed","message":"无法读取目录（权限不足）：locked"}}
HTTP 404

$ curl -sS -o /dev/null -w 'HTTP %{http_code}\n' -X POST 'http://127.0.0.1:5184/api/workspace/files'
HTTP 404
```

## 3. 客户端面板

- 插件：`@building-in-one/bio-plugin-files`，profile 清单 `client: './client/index.js'`；
- 面板：`bio-plugin-files.workspace`，`slot: 'right'`，`group: 'files'`，
  `order: 40`；`files` 不是平台已登记分组，段标题回退为面板标题「工作区」；
- 头部：面板标题、绝对根路径（超长中段省略，`title` 完整路径）、「刷新」；
- 列表：目录行点击展开/收起，首次展开才发 `?path=` 请求；文件行显示名称、
  人类可读大小、`YYYY-MM-DD HH:mm` 本地时间；目录在前；
- 状态：加载中、空目录、错误（可读原因 + 「重试」）、`truncated` 时
  「仅显示前 500 项」；
- i18n：`files.` 命名空间中英成对；`subscribeLocale` 触发重新渲染；
- 卸载：generation 失效 + `AbortController.abort()` 中止在飞请求 + 退订语言
  + 移除 DOM；
- 只读 DOM 证据（验收脚本断言）：
  - 面板内按钮只有「刷新 / 重试」；
  - 没有 `input / textarea / select`；
  - 没有 `draggable="true"` / `contenteditable="true"`；
  - 文件行没有 `tabindex`，点击不是入口；
  - 代码里没有 `contextmenu` 监听、没有删除/重命名/新建/上传/下载入口。

## 4. 真机记录

Playwright Chromium，视口 1600×1000，`deviceScaleFactor: 2`。脚本 42 项断言全部
通过，控制台 0 error。

文件管理器相关请求（`/api/workspace/files*`）：

```text
GET /api/workspace/files
GET /api/workspace/files?path=models
GET /api/workspace/files
GET /api/workspace/files?path=locked
GET /api/workspace/files?path=locked
```

- 5 条全部是 GET（根目录 → 展开 → 刷新 → 错误 → 重试）；
- 首屏稳定之后的所有请求没有任何非 GET；
- 页面启动阶段存在 2 条既有 POST：`POST /api/struct/open`、`POST /api/solve`
  （结构工作台打开/求解，与文件管理器无关；都不是 `/api/workspace/files`）。
  这是演示应用原有行为，本插件没有新增任何写请求。

其余真机断言：

- 右栏出现「工作区」段，根路径 `/tmp/p63-workspace` 与 `title` 一致；
- 条目顺序 `locked, models, README.md, solver.log`；`README.md` 显示
  `25 B · 2026-11-25 15:10`；
- 展开 `models` 触发第二个 GET，子项 `frame-01.bio.json` 等缩进 22px（根 8px）；
- 再次点击收起，子项从 DOM 移除；「刷新」新增一次根目录 GET；
- 切到 `en-US` 后段标题 `Workspace`、按钮 `Refresh`、只读说明英文；切回中文复原；
- 展开 `locked`（`chmod 000`）得到 404 `workspace-read-failed`，界面显示
  「读取目录失败：无法读取目录（权限不足）：locked」+「重试」，重试再次 GET。

## 5. 测试数字

| 命令 | 结果 |
|---|---|
| `node --test packages/bio-plugin-files/test/*.test.js` | 15 pass / 0 fail |
| `node --test examples/bio-demo-web/src/*.test.ts` | 353 pass / 0 fail（基线 345，+8 为本轮列目录测试） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | 439 pass / 0 fail |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | 675 pass / 0 fail |
| `pnpm test` | exit 0 |
| `pnpm run typecheck` | exit 0（0 error；`check-test-tsconfigs` 21 个配置通过） |
| `node scripts/i18n-coverage.mjs` | 1588 / 2626 = **60.5%**（catalog 1534 条） |

## 6. 复现

```bash
# 1) 构建
pnpm install --offline
pnpm run build

# 2) 起服务（5184）
BIO_WORKSPACE_DIR=/tmp/p63-workspace PORT=5184 \
  node examples/bio-demo-web/server.ts > /tmp/p63-server.log 2>&1 &
echo $! > /tmp/p63-server.pid

# 3) 验收（截图 + p63-verify-log.txt）
node docs/ui-mockups/real/p63-acceptance.mjs

# 4) 清理（按 PID）
kill "$(cat /tmp/p63-server.pid)"
chmod 700 /tmp/p63-workspace/locked
rm -rf /tmp/p63-workspace
```

## 7. 遗留项

- **双击打开模型**未做（本轮边界内不读文件内容）。要做需要新增：
  `GET /api/workspace/file?path=`（同一套 realpath 安全判定 + 大小上限 + 允许
  的扩展名/MIME），以及客户端"打开"事件与结构工作台 `open` 的契约（谁负责
  解析 `.bio.json`、失败如何显示）。下载、上传、删除、重命名仍不在范围内。
- 目录项符号链接显示为 `other`、不可展开：这是有意的保守策略（避免经软链接
  暴露 root 外内容）；如果以后要支持"root 内的软链接目录"，需要先定义
  "软链接目标必须仍在 root 内"的展示口径。
- 500 项截断目前是单目录硬上限；截图里没有构造 501 项目录（服务端单测覆盖
  排序后前 500 项与 `truncated`），界面截断文案由逻辑单测覆盖。
