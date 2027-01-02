# @building-in-one/bio

BiO（Building in One）命令行启动器。默认启动**三维建模（`modeling`）**工作台，支持跨平台数据目录管理、自动打开浏览器以及退出码 `75` 平滑重启守护（配合自动更新流程）。

## 用法

```bash
# 直接运行（默认启动三维建模工作台 modeling，监听 127.0.0.1:5199）
npx @building-in-one/bio

# 切换工作台 Profile（cad-only / modeling / arch-scheme / struct）
bio --profile struct

# 指定端口与数据目录，不自动打开浏览器
bio --port 5200 --data-dir ~/.bio/work --no-open
```

## 参数

| 参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--profile <id>` | `BIO_PROFILE` | `modeling` | 启动工作台 Profile（`cad-only` / `modeling` / `arch-scheme` / `struct`） |
| `--port <n>` | `PORT` | `5199` | 本地监听端口 |
| `--data-dir <path>` | `DATA_DIR` | Windows `%APPDATA%\BiO\data`，其余 `~/.bio/data` | 设置、结果缓存与会话存储目录 |
| `--no-open` | — | `false` | 启动后不自动打开系统浏览器 |
| `-v, --version` | — | — | 输出版本号 |
| `-h, --help` | — | — | 输出帮助信息 |

## Bundle 管理

```bash
bio bundle list
bio bundle install @building-in-one/bio-bundle-struct
bio bundle install @building-in-one/bio-bundle-addon-struct-multistory
bio bundle update struct-multistory
bio bundle remove struct-multistory
```

Bundle（`base` / `addon`）安装到 `~/.bio/bundles`（可用 `BIO_BUNDLES_DIR` 覆盖），
Base Bundle 与 Addon 使用同一套安装、更新、卸载链路。启动时只选择 Profile：
`bio --profile struct`，不混用“安装什么”和“启动什么”。

## IFC profile 校验

```bash
bio validate --profile struct export/ifc/model.ifc
bio validate --profile arch --json export/ifc/model.ifc
```

`bio validate` 用内置的 `struct` / `arch` IFC profile（对应 `schemas/ids/*.ids`）
校验一个 IFC 文件。IDS 解析与校验由部署方提供的外部校验器执行（如 IfcOpenShell
的 IfcTester）；平台不内置 IDS 解析器，也不硬编码 IfcOpenShell 路径。

外部校验器必须由部署方显式启用：

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `BIO_IDS_VALIDATOR_COMMAND` | 未设置（fail-closed） | 外部校验器可执行文件，如 `python3` |
| `BIO_IDS_VALIDATOR_ARGS` | IfcTester JSON 模板 | 参数模板的 JSON 字符串数组；占位符 `{ids}`、`{ifc}`、`{report}`、`{profileId}`、`{profileVersion}`、`{ifcSchema}`、`{discipline}` |
| `BIO_IDS_BASE_DIR` | 当前目录 | 解析 `profile.ids` 相对路径的基准目录；部署时通常指向包含 `schemas/ids/` 的目录 |
| `BIO_IDS_VALIDATOR_CWD` | 与 baseDir 相同 | 外部命令工作目录 |
| `BIO_IDS_VALIDATOR_TIMEOUT_MS` | `60000` | 外部命令超时毫秒数 |

默认 IfcTester 参数模板：

```json
["-m", "ifctester", "{ids}", "{ifc}", "-r", "Json", "-o", "{report}"]
```

示例：

```bash
BIO_IDS_VALIDATOR_COMMAND=python3 \
BIO_IDS_BASE_DIR=/path/to/repo \
bio validate --profile struct export/ifc/model.ifc
```

命令通过 `spawn` 的数组参数调用，不经过 shell 拼接。未配置命令、`.ids` 文件
缺失、命令无法启动、非零退出或输出不可解析时均显式失败（`ok: false`）。
`--json` 输出完整的 `ValidationReport`；仅当报告 `ok: true` 时退出码为 0，
参数错误为 2，其余失败为 1。
