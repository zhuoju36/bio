# 原生 OCCT K4：sidecar 打包 / 发布闭环

> 状态：**K4 打包与运行时发现已实现**（分支 `feat-native-packaging`，基于 main
> `e7e5cbe8`）。本机 linux-x64 真机跑通：OCCT 7.9.1（复用已有构建）+ K3
> sidecar → 65 个文件的发布目录 → `.tar.gz` 15.4 MiB / `.zip` 46.2 MiB，
> 两种归档都通过解包 + `sha256sum -c` + 无 `LD_LIBRARY_PATH` 的 handshake
> 冒烟。跨平台产物、代码签名/公证与真实 GitHub Release **未做**，见 §9。
>
> 前置：[native-occt-sidecar.md](native-occt-sidecar.md)（协议/构建/许可）、
> [native-occt-k3.md](native-occt-k3.md)（完整内核）。K4 只解决"**怎么把
> 已有的 sidecar 变成一个可校验、可发现、许可完整的发布物**"，不扩展几何能力。

- 打包脚本：`native/occt-sidecar/scripts/package-sidecar.mjs`
- 清单/校验和纯函数：`packages/bio-occt-native/src/packaging.ts`
- 运行时发现/版本闸门：`packages/bio-occt-native/src/discovery.ts`
- 发布边界检查：`scripts/check-native-packaging.mjs`
- CI（可选、手动触发、本任务未执行）：`.github/workflows/native-occt-package.yml`

---

## 1. 交付范围

| 能力 | K4 | 说明 |
|---|---|---|
| 一条命令复现打包 | ✅ | 最小 OCCT（缺省复用已安装）→ sidecar → 暂存 → tar.gz/zip；不写系统目录 |
| 发布清单 | ✅ | `MANIFEST.json`：版本、OCCT 版本、线协议、target、构建溯源、逐文件 sha256 |
| 校验和 | ✅ | `SHA256SUMS`（sha256sum 兼容，覆盖 MANIFEST.json 自身）+ 归档 `.sha256` |
| 归档 | ✅ | 确定性 tar.gz（GNU tar `--sort/--mtime/gzip -n`）与自带实现的 zip（固定 DOS 时间戳） |
| 体积预算 | ✅ | 归档 200 MiB / 解包 512 MiB；超限让打包失败（挡住误打包构建目录） |
| 运行时发现 | ✅ | `BIO_OCCT_NATIVE_BIN` → 四条随包相对路径；显式配置不回退；错误列路径与修复方式 |
| 版本/协议闸门 | ✅ | 握手 `protocolVersion` 必须相等；`expectedOcctVersion` 可选（`7.9` 接受 7.9.x） |
| npm 发布边界 | ✅ | 客户端包只发布 `dist` + 许可文本，二进制走 release 附件；机器检查防漂移 |
| 许可闭环 | ✅ | 随包 LGPL-2.1 全文 + OCCT 例外条款 + nlohmann MIT + `SOURCE-OFFER.txt` |
| 测试 | ✅ | 57 条纯函数/单元测试（清单 31 + 发现/版本 26）；无 binary 时真机 suite 明确 skip |
| 跨平台产物 | ❌ | 只发布 linux-x64；darwin/win32 未实现（发现层会明确报错） |
| 代码签名 / 公证 | ❌ | 未做；发布物只有 sha256 校验 |
| 真实 Release 发布 | ❌ | 本任务不 push/merge，也不创建 GitHub Release；workflow 仅定义 |

---

## 2. 一条命令复现

### 2.1 前置

- Linux x64（本版唯一目标；打包脚本会拒绝其它 `--target`）；
- Node.js ≥ 24（脚本用类型擦除直接 import `packaging.ts`，与客户端共用清单格式）；
- `bash`、`cmake`、C++ 编译器、`curl`、GNU tar、`gzip`；
- 首次全量构建需网络下载 OCCT 源码（约 47 MB）；之后可用 `--skip-*` 完全离线。

### 2.2 命令

```bash
# 全量：构建最小 OCCT + sidecar，并打包
node native/occt-sidecar/scripts/package-sidecar.mjs --version 0.1.0

# 已经按 README 构建过：只重新暂存/打包（离线、秒级）
node native/occt-sidecar/scripts/package-sidecar.mjs \
  --skip-occt-build --skip-sidecar-build --version 0.1.0

# 指定已有二进制 / 输出目录 / 固定归档时间戳（可复现）
node native/occt-sidecar/scripts/package-sidecar.mjs \
  --bin /tmp/bio-occt-sidecar-p263/bin/bio-occt-sidecar \
  --out dist/native \
  --epoch 1764547200 --version 0.1.0

node native/occt-sidecar/scripts/package-sidecar.mjs --help
```

脚本做的事（顺序固定）：

1. `scripts/build-occt-minimal.sh`（已安装则复用；`--rebuild` 强制重编）；
2. `scripts/build-sidecar.sh`（已有安装则复用；`--bin` 直接指定）；
3. 暂存 `bio-occt-sidecar-<version>-linux-x64/`：二进制 + 可选 OCCT 共享库 +
   许可全文 + `README.md` + `SOURCE-OFFER.txt`；
4. 读目录算 sha256 → 写 `MANIFEST.json` + `SHA256SUMS` → **重新读盘自校验**；
5. 在暂存目录里真实 handshake 冒烟（清空 `LD_LIBRARY_PATH`/`LD_PRELOAD`）；
6. 写确定性 tar.gz 与 zip → 各自 `.sha256` → 顶层 `SHA256SUMS` → 体积预算。

### 2.3 本机实测（2026-11-30，Ubuntu 22.04 / GCC 11.4 / 16 核）

| 项 | 结果 |
|---|---|
| OCCT | 复用 `/tmp/occt/install`（7.9.1；全新构建实测 594 s，见 K2 文档） |
| sidecar | 复用 K3 安装（`550,144` B） |
| 暂存文件数 | **65**（二进制 1 + 54 个 OCCT 库文件/链接 + 许可/清单/文档 10） |
| 清单逻辑字节 | **119 MiB**（跟随符号链接计；zip 解包后的实际占用） |
| `.tar.gz` | **15.4 MiB**，sha256 `8fc7e1b1e785ecffd0778bc07c471aefe604825bcf8902754ba67e009ddf569d` |
| `.zip` | **46.2 MiB**，sha256 `6e1583983d855b09c66b4f31f06076dd9a79a2b16f2535dd3530f0a0e85544e8` |
| 冒烟 | `protocol=1 occt=7.9.1`，未设置 `LD_LIBRARY_PATH` 也能握手 |
| 解包校验 | tar 与 zip 都 `sha256sum -c SHA256SUMS` 全 OK |
| 确定性 | 同输入 + 同 `--epoch` 连跑两次，两个归档 sha256 完全相同 |

> tar.gz 比 zip 小 3 倍是因为 tar 保留符号链接（54 个库文件 = 18 份真实数据
> × 3 个名字），而 zip 必须把链接展开成真实文件，否则 Windows 解压后不可用。
> 体积预算按 zip 的展开占用计（119 MiB），对两种归档都是上界。

---

## 3. 发布包布局 / 清单 / 校验

```text
bio-occt-sidecar-0.1.0-linux-x64/
├── bin/bio-occt-sidecar            # RPATH $ORIGIN/../lib
├── lib/libTK*.so*                  # 随包 OCCT 共享库（--no-libs 可省）
├── licenses/
│   ├── OCCT-LGPL-2.1.txt
│   ├── OCCT-LGPL-EXCEPTION.txt
│   └── nlohmann-json-MIT.txt
├── LICENSE / LICENSE-MIT / LICENSE-APACHE
├── NOTICE / THIRD_PARTY_LICENSES.md
├── SOURCE-OFFER.txt                # OCCT 源码获取与构建配方（LGPL）
├── README.md                       # 运行/校验/替换库
├── MANIFEST.json
└── SHA256SUMS
```

`MANIFEST.json`（节选）：

```json
{
  "format": "bio-occt-sidecar-package",
  "schemaVersion": 1,
  "name": "bio-occt-sidecar",
  "version": "0.1.0",
  "target": "linux-x64",
  "protocolVersion": 1,
  "occtVersion": "7.9.1",
  "executable": "bin/bio-occt-sidecar",
  "createdAt": "2025-12-01T00:00:00.000Z",
  "build": {
    "compiler": "cc (Ubuntu 11.4.0-1ubuntu1~22.04.3) 11.4.0",
    "cmake": "cmake version 3.22.1",
    "occtSourceUrl": "https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/V7_9_1",
    "occtSourceSha256": "de442298…a45df",
    "occtBuild": "Foundation/ModelingData/ModelingAlgorithms; Shared; …"
  },
  "files": [
    { "path": "LICENSE", "bytes": 2217, "sha256": "4425…e852" },
    { "path": "bin/bio-occt-sidecar", "bytes": 550144, "sha256": "…" }
  ]
}
```

约定：

- `files` **不含** `MANIFEST.json` 与 `SHA256SUMS`（前者不能给自己算哈希，后者
  是派生文件）；`executable` 必须出现在 `files` 里。
- `SHA256SUMS` 覆盖**除自己以外**的所有文件（含 `MANIFEST.json`），所以清单
  本身也在校验链里；格式是 `sha256sum` 兼容的 `<hash>  <path>`。
- 符号链接按**指向的内容**计入哈希（与 `sha256sum` 跟随链接的行为一致）；
  `lib/` 同时包含真实文件、SONAME 链接（`libTKernel.so.7.9`）和开发链接
  （`libTKernel.so`），部署方可整体替换。
- 校验：

```bash
cd bio-occt-sidecar-0.1.0-linux-x64
sha256sum -c SHA256SUMS                 # 逐文件
sha256sum -c ../bio-occt-sidecar-0.1.0-linux-x64.tar.gz.sha256  # 归档
printf '%s\n' '{"id":1,"method":"handshake","params":{}}' | ./bin/bio-occt-sidecar
```

### 3.1 可复现边界

- 归档时间戳：`--epoch` 或 `SOURCE_DATE_EPOCH` 固定后，tar 用
  `--sort=name --mtime=@epoch --owner=0 --group=0 --numeric-owner -I 'gzip -n'`，
  zip 用固定 DOS 时间与固定 deflate level；同输入两次打包 sha256 相同（实测）。
- 不保证跨机器的**逐字节**复现：GCC/zlib 版本变化会改变二进制与 deflate 流；
  `MANIFEST.build.compiler/cmake` 记录构建环境，便于对照。
- 归档内容列表与 sha256 总是可复现（不依赖时间戳），这是"包内自证"的部分。

---

## 4. 运行时发现与版本闸门

### 4.1 发现顺序

`@building-in-one/bio-occt-native` 的 `NativeOcctSidecar` 现在可以不传 `binPath`，
由 `resolveNativeSidecarBinary()` 按以下顺序查找：

| 顺序 | 来源 | 路径 |
|---|---|---|
| 1 | 显式 | `BIO_OCCT_NATIVE_BIN`（设置了就**不静默回退**） |
| 2 | 随包 | `<包目录>/native/bin/linux-x64/bio-occt-sidecar` |
| 3 | 随包 | `<包目录>/native/bin/bio-occt-sidecar` |
| 4 | 随包 | `<包目录>/vendor/bio-occt-sidecar/linux-x64/bin/bio-occt-sidecar` |
| 5 | 随包 | `<包目录>/vendor/bio-occt-sidecar/bin/bio-occt-sidecar` |

**npm 包不含二进制**（见 §5），所以 2–5 只对"把解压后的发布包放进包目录/
私有部署目录"生效。显式配置了 `BIO_OCCT_NATIVE_BIN` 却指向坏路径时直接失败，
不会悄悄换用随包路径——否则"我配了"和"实际跑了另一个 binary"会同时成立。

> 本仓库 demo 的 `NativeOcctKernelFactory` 仍以 `BIO_OCCT_NATIVE_BIN` 为准
> （K1 行为，未改）；随包发现由 `@building-in-one/bio-occt-native` 的客户端提供，
> 接入方**不传 `binPath`** 即生效。demo 服务层是否改走发现不在本轮范围。

失败时返回可读多行原因（示例，节选）：

```text
找不到可用的原生 OCCT sidecar 可执行文件。
  尝试过的路径：
    - /opt/bio/native/bin/linux-x64/bio-occt-sidecar（不存在）
    …
  修复方式：
    1) 解压发布的 bio-occt-sidecar-<version>-<target> 包，把 bin/bio-occt-sidecar 的路径设到 BIO_OCCT_NATIVE_BIN；
    2) 或从源码构建/打包（不需要系统安装 OCCT）：
       node native/occt-sidecar/scripts/package-sidecar.mjs --help
    3) 只用 wasm 后端时不要设置 BIO_OCCT_NATIVE_BIN，也不要强制 BIO_GEOMETRY_RUNTIME=native。
```

当前平台没有预编译产物（如 darwin-arm64）时，错误会直接说明"本版只发布
linux-x64"，但仍允许用 `BIO_OCCT_NATIVE_BIN` 指定用户自建二进制。

### 4.2 版本/协议检查

```ts
import { NativeOcctSidecar } from '@building-in-one/bio-occt-native'

const client = new NativeOcctSidecar({ expectedOcctVersion: '7.9' }) // binPath 可省略
const handshake = await client.start()
// handshake.protocolVersion === 1（不等在解析层就拒绝）
// handshake.occtVersion 必须满足 7.9（7.9.x 均可；写 7.9.1 则要求补丁位相等）
```

- 协议版本：握手解析器硬校验，不等报 `sidecar-protocol-invalid`；
- OCCT 版本：`checkNativeSidecarVersions` 区分"没报版本 / 版本非法 / 版本
  不匹配"；不匹配以 `sidecar-version-mismatch` 拒绝启动（`kernel.ts` 把它
  映射为 `geometry-native-unavailable`）；
- 发布包清单：`checkNativePackageCompatibility(manifest, {target, protocolVersion,
  occtVersion})` 在解包/部署侧做同一组判定（target / 协议 / OCCT），可用
  `parseNativePackageManifest` + `verifyNativePackageFiles` 独立校验一个包。

### 4.3 客户端公开出口（K4 新增）

`packaging.ts` / `discovery.ts` / `version.ts` 的纯函数都从包入口导出：
`resolveNativeSidecarBinary`、`nativeSidecarCandidates`、`planNativeSidecarResolution`、
`checkNativeSidecarVersions`、`buildNativePackageManifest`、`parseNativePackageManifest`、
`parseSha256Sums`、`formatSha256Sums`、`verifyNativePackageFiles`、
`verifyNativePackageChecksums`、`checkNativePackageSize`、
`checkNativePackageCompatibility` 等。打包脚本与客户端、测试共用同一份实现。

---

## 5. npm / 发布边界

**仓库里不放二进制。** 依据：LGPL 的再分发义务 + 仓库体积；`native/occt-sidecar/.gitignore`
忽略构建产物，`scripts/check-native-packaging.mjs` 检查 `git ls-files` 里没有
`.so/.a/.o/.dll/.dylib/.exe/.tar.gz/.zip` 或裸 sidecar 可执行文件。

**npm 只发 JS 客户端。** `packages/bio-occt-native/package.json` 的 `files`
是 `dist` + 四份许可文本；`check-native-packaging` 会拒绝把 `native/`、`bin/`、
`vendor/` 或二进制后缀写进 `files`。包目前仍是 `"private": true`，但已列入
`docs/legal/publish-intent.json`——发布边界写在案（首次发布前去掉 private）。

**二进制走 release 附件。** 发布动作（本轮未执行）：

1. 手动触发 `.github/workflows/native-occt-package.yml`（或本机跑同一条命令）；
2. 把 `<name>.tar.gz`、`<name>.zip` 及各自 `.sha256`、顶层 `SHA256SUMS`
   附到 GitHub Release（tag 建议 `native-v<version>`）；
3. 发布说明里给出 `MANIFEST.json` 的 `version/occtVersion/protocolVersion`
   与解包校验命令；
4. 消费者把解压目录的 `bin/bio-occt-sidecar` 设到 `BIO_OCCT_NATIVE_BIN`，
   或放进 npm 包目录的 `native/bin/<target>/` 让发现层自动找到。

**体积/校验闸门**（`packaging.ts` 常量，脚本强制执行）：

| 闸门 | 值 |
|---|---|
| 压缩归档上限 | 200 MiB |
| 解包（清单逻辑字节）上限 | 512 MiB |
| 逐文件校验 | `MANIFEST.files` 的 bytes + sha256 全等 |
| 校验和覆盖 | `SHA256SUMS` 覆盖全部文件（含清单） |

`scripts/check-native-packaging.mjs` 已接入 `pnpm run typecheck`：

```bash
pnpm run check:native-packaging
```

它检查"源码树没有二进制 / npm files 不含原生目录 / 文档与许可链接齐备 /
workflow 手动触发 / 发布意图含客户端包"等八类边界。

---

## 6. 许可闭环（OCCT LGPL-2.1 + 例外条款）

K4 把 K2 文档里"分发时要补"的清单落成产物的一部分：

| LGPL 义务 | K4 做法 |
|---|---|
| 随附许可全文 | `licenses/OCCT-LGPL-2.1.txt` + `licenses/OCCT-LGPL-EXCEPTION.txt`（取自 OCCT 源码树，缺失时打包失败） |
| 保留版权/许可声明 | OCCT 许可文件原文 + `NOTICE` + `THIRD_PARTY_LICENSES.md` §4.4 随包 |
| 允许替换库（§6） | 动态链接共享库；`lib/` 可整体替换；二进制 RPATH `$ORIGIN/../lib`；`SOURCE-OFFER.txt` 写明替换条件（ABI 与 7.9.1 一致） |
| 提供源码获取方式 | `SOURCE-OFFER.txt`：tag `V7_9_1` + codeload URL + 归档 sha256 + 两条构建脚本 |
| 修改披露 | 未修改 OCCT 源码；若将来打补丁，必须记录补丁并公开对应源码 |
| 不得追加限制 | 本仓库对 OCCT 部分仍是 LGPL；自身 `MIT OR Apache-2.0` 不覆盖、不收紧它 |
| 第三方 MIT | `licenses/nlohmann-json-MIT.txt`（vendored single header） |

`THIRD_PARTY_LICENSES.md` §4.4 同步写了产物布局与校验方式；`NOTICE` 增加原生
sidecar 条目，避免"NOTICE 只提 wasm 的 opencascade.js"这一漂移。

---

## 7. CI（可选，手动触发）

`.github/workflows/native-occt-package.yml`：

- 只有 `workflow_dispatch`（可选输入 `version` / `occt_version`），**没有**
  push/PR 触发器——打包会下载并编译 OCCT，网络/重 CPU 行为必须显式发起；
- `runs-on: ubuntu-22.04`（与真机验证的 glibc 基线一致，产物兼容性更稳）；
- 依次安装工具链 → `node native/occt-sidecar/scripts/package-sidecar.mjs`
  → 打印 `SHA256SUMS` → 上传 tar.gz/zip/校验和（保留 14 天）；
- **本轮未执行该 workflow**，也不创建 Release；它只是把同一套命令搬进 CI，
  是否启用由维护者决定。

---

## 8. 测试

新增 57 条纯函数/单元测试，全部不需要 native binary、不联网、不写文件：

| 文件 | 数量 | 覆盖 |
|---|---|---|
| `packages/bio-occt-native/src/packaging.test.ts` | 31 | 清单构建/解析（坏 JSON、错 format、schema、字段缺失、重复、路径穿越）、sha256sum 格式化/解析/行号错误、逐文件校验（缺/多/大小/哈希）、体积预算、兼容性（target/协议/OCCT 主次与补丁）、sha256 已知向量 |
| `packages/bio-occt-native/src/discovery.test.ts` | 26 | 候选顺序与随包路径、显式配置不回退、不存在/不可执行/平台不支持/空 env 的可读错误、真实 fs 解析失败是值、版本闸门（协议缺失/不等、OCCT 缺失/非法/不匹配、期望值非法）、客户端 `start()` 的版本闸门（fake sidecar） |

```bash
node --test packages/bio-occt-native/src/*.test.ts
# 无 native：116 pass / 2 skipped（真机 suite 明确 skipped，不是"跳过即通过"）
```

打包脚本本身没有自动化测试（它需要真实 OCCT 构建）；本轮用真机跑通并给出
上述实测数字。归档/解包/握手的手工验收命令见 §2.3、§3。

---

## 9. 未完成与已知边界

1. **只有 linux-x64**：`darwin-arm64` / `win32-x64` 没有预编译产物；发现层
   会报"本版只发布 linux-x64"，但不会替用户猜下载地址。扩平台需要新增
   `NATIVE_PACKAGE_TARGETS`、macOS 的 `.dylib`/@rpath 处理、Windows 的 DLL
   拷贝与 `.exe` 命名，以及对应 CI runner。
2. **没有代码签名/公证**：发布物只有 sha256；没有签名密钥管理、Sigstore、
   macOS notarization、Windows Authenticode。企业分发前需要补。
3. **没有真实发布**：本轮不 push/merge、不建 Release、不发布 npm；workflow
   未执行。`version` 缺省从根 `package.json` 读（当前 `0.1.0`），正式发布需
   确定版本策略（sidecar 与 npm 客户端是否同版本号）。
4. **逐字节可复现有限**：同机同工具链 + 固定 `--epoch` 可复现（实测 sha256
   相同）；跨 GCC/zlib 版本不保证。`MANIFEST` 记录编译器/CMake 版本便于对照。
5. **zip 比 tar.gz 大**：zip 把符号链接展开为真实文件（Windows 兼容），
   46.2 MiB vs 15.4 MiB；如需更小 zip 应去掉未版本化的 `.so` 开发链接，但会
   降低"可重新链接"的便利性，暂不做。
6. **glibc 基线**：本机 Ubuntu 22.04（glibc 2.35）构建；产物不能在更老的
   （如 CentOS 7 / glibc 2.17）系统运行，需要容器化构建 + 明确的基线声明。
   CI 用 `ubuntu-22.04` 是为了与真机一致，不是完整的老系统兼容方案。
7. **没有跨平台的运行时发现测试**：`nativeTargetOf` 只认 linux-x64，平台
   分支的测试是纯函数级；真实 macOS/Windows 未验证。
8. **`--no-libs` 模式未做目标机依赖检查**：不随包库时只跳过冒烟，不验证
   目标机是否真有同版本 OCCT；部署方需自己保证。
