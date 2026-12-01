# @building-in-one/bio

BiO（Building in One）命令行启动器。默认启动**三维建模（`modeling`）**工作台，支持跨平台数据目录管理、自动打开浏览器以及退出码 `75` 平滑重启守护（配合自动更新流程）。

## 用法

```bash
# 直接运行（默认启动三维建模套件 modeling，监听 127.0.0.1:5199）
npx @building-in-one/bio

# 切换工作台套件（cad-only / modeling / arch-scheme / struct）
bio --profile struct

# 指定端口与数据目录，不自动打开浏览器
bio --port 5200 --data-dir ~/.bio/work --no-open
```

## 参数

| 参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--profile <id>` | `BIO_PROFILE` | `modeling` | 启动工作台套件（`cad-only` / `modeling` / `arch-scheme` / `struct`） |
| `--port <n>` | `PORT` | `5199` | 本地监听端口 |
| `--data-dir <path>` | `DATA_DIR` | Windows `%APPDATA%\BiO\data`，其余 `~/.bio/data` | 设置、结果缓存与会话存储目录 |
| `--no-open` | — | `false` | 启动后不自动打开系统浏览器 |
| `-v, --version` | — | — | 输出版本号 |
| `-h, --help` | — | — | 输出帮助信息 |
