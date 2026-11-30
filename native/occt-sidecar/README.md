# native/occt-sidecar

原生 OCCT 最小几何 sidecar（K2）。长驻子进程、只走 stdio NDJSON；Node 客户端
在 [`packages/bio-occt-native`](../../packages/bio-occt-native)。

完整协议、实测构建数据、许可与 K3 范围见
[`docs/native-occt-sidecar.md`](../../docs/native-occt-sidecar.md)。

## 快速构建（不写系统目录）

```bash
# 1) /tmp 构建最小 OCCT（约 9.5 分钟 / 16 核；安装 66 MB）
native/occt-sidecar/scripts/build-occt-minimal.sh

# 2) 构建 sidecar（默认 /tmp/bio-occt-sidecar/bin/bio-occt-sidecar）
native/occt-sidecar/scripts/build-sidecar.sh

# 3) 真机测试
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts
```

Docker：

```bash
docker build -f native/occt-sidecar/Dockerfile -t bio-occt-sidecar .
```

## 文件

| 路径 | 作用 |
|---|---|
| `src/main.cpp` | 进程入口（SIGPIPE、主循环） |
| `src/sidecar.cpp` | 会话/上限/协议分发/NDJSON IO |
| `src/geometry.cpp` | OCCT 几何：箱/球/倒圆角、B 样条控制网、未修剪面、网格化、三角网格→多面 B-Rep（P262）、body 构造/布尔/变换/查询/BREP·STL IO（K3） |
| `third_party/nlohmann/` | 单头 JSON 库（MIT，vendored） |
| `scripts/build-occt-minimal.sh` | 下载 + 构建最小 OCCT |
| `scripts/build-sidecar.sh` | 配置/编译/安装 sidecar |
| `Dockerfile` | 多阶段最小运行镜像 |

**不提交** OCCT 源码或任何构建产物（见 `.gitignore`）。OCCT 为 LGPL-2.1 +
exception，sidecar 动态链接；部署方可用自己的 OCCT 构建替换库。

## 环境变量

| 变量 | 作用 |
|---|---|
| `BIO_OCCT_NATIVE_BIN` | sidecar 可执行文件路径（客户端/探测用） |
| `BIO_GEOMETRY_RUNTIME` | `auto`（缺省）/ `wasm` / `native`；K2 的 auto 在 sidecar 只有最小几何时继续用 wasm |
