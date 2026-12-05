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

验证 `import-brep-json`（P362，不建 session；3dm `--breps` 的 JSON 直接喂给
`importBrepJson`）：

```bash
node --input-type=module -e "
import { NativeOcctSidecar } from './packages/bio-occt-native/dist/index.js'
const c = new NativeOcctSidecar({ binPath: '/tmp/bio-occt-sidecar/bin/bio-occt-sidecar' })
const r = await c.importBrepJson({ faces: [ /* 3dm --breps 的 faces */ ], unitScale: 0.001 })
console.log(r.faceCount, r.valid, r.mesh.indices.length / 3)
await c.close()
"
```

协议/面类型支持矩阵/失败边界见
[`docs/native-occt-sidecar.md`](../../docs/native-occt-sidecar.md) §3.2。

Docker：

```bash
docker build -f native/occt-sidecar/Dockerfile -t bio-occt-sidecar .
```

## 打包发布（K4）

`scripts/package-sidecar.mjs` 把上面两步 + 暂存 + 校验 + 归档串成一条命令
（**产物只写 `dist/native`，不入库**）：

```bash
# 已构建过 OCCT/sidecar：离线重新打包（秒级）
node native/occt-sidecar/scripts/package-sidecar.mjs \
  --skip-occt-build --skip-sidecar-build --version 0.1.0

# 全新机器：构建最小 OCCT + sidecar 再打包（首次需要网络下载 OCCT 源码）
node native/occt-sidecar/scripts/package-sidecar.mjs --version 0.1.0

# 已有二进制：直接打
node native/occt-sidecar/scripts/package-sidecar.mjs \
  --bin /tmp/bio-occt-sidecar/bin/bio-occt-sidecar --out dist/native
```

产物：`bio-occt-sidecar-<version>-linux-x64.{tar.gz,zip}` + 各自 `.sha256`，
解包目录含 `MANIFEST.json`（版本/OCCT 版本/协议/逐文件 sha256）、`SHA256SUMS`、
许可全文与 `SOURCE-OFFER.txt`。清单格式、运行时发现顺序、npm 发布边界与
许可义务见 [`docs/native-occt-packaging.md`](../../docs/native-occt-packaging.md)。

## 文件

| 路径 | 作用 |
|---|---|
| `src/main.cpp` | 进程入口（SIGPIPE、主循环） |
| `src/sidecar.cpp` | 会话/上限/协议分发/NDJSON IO |
| `src/geometry.cpp` | OCCT 几何：箱/球/倒圆角、B 样条控制网、未修剪面、网格化、三角网格→多面 B-Rep（P262）、任意 B-Rep 选定边倒圆角（P269）、曲线网建面（P274）、B-Rep 单面反修剪（P307）、边混接 BlendEdge / 面混接 Surface Blend（P305）、body 构造/布尔/变换/查询/BREP·STL IO（K3）、3dm Brep JSON → 精确 B-Rep（P362，`importBrepJson`） |
| `third_party/nlohmann/` | 单头 JSON 库（MIT，vendored） |
| `scripts/build-occt-minimal.sh` | 下载 + 构建最小 OCCT |
| `scripts/build-sidecar.sh` | 配置/编译/安装 sidecar |
| `scripts/package-sidecar.mjs` | K4：构建/复用 + 发布包清单/校验和 + tar.gz/zip |
| `Dockerfile` | 多阶段最小运行镜像 |

**不提交** OCCT 源码或任何构建产物（见 `.gitignore`）。OCCT 为 LGPL-2.1 +
exception，sidecar 动态链接；部署方可用自己的 OCCT 构建替换库。

## 环境变量

| 变量 | 作用 |
|---|---|
| `BIO_OCCT_NATIVE_BIN` | sidecar 可执行文件路径（客户端/探测用）；客户端不传 `binPath` 时也按"env → 随包相对路径"发现，详见打包文档 §4 |
| `BIO_GEOMETRY_RUNTIME` | `auto`（缺省）/ `wasm` / `native`；K2 的 auto 在 sidecar 只有最小几何时继续用 wasm |
| `SOURCE_DATE_EPOCH` | 打包脚本的归档时间戳（固定后同输入可复现；也可用 `--epoch`） |
| `BIO_OCCT_IMPORT_DEBUG_BREP` | 调试：`importBrepJson` 在网格化前把当前 B-Rep 写到该路径（排查"某面没有网格"用） |
