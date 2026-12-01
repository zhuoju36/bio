# libfive wasm 源码获取与重建说明（MPL-2.0）

> 本文件是 `@building-in-one/bio-sdf` 随包分发的 **MPL-2.0 Source Code Form 指引**。
> 适用对象：收到本包（含 `dist/libfive_sdf.wasm`）的人、想重建 wasm 的人、
> 以及做开源合规审计的人。

## 1. 分发的是什么

`vendor/libfive/dist/` 下的两个文件是预编译产物，**不是**手写代码：

| 文件 | 内容 | 许可证 |
|---|---|---|
| `libfive_sdf.wasm` | libfive core（Dual Contouring mesher）+ Eigen 3.4.0 + libfive 的 5 个单线程补丁 + wrapper.cpp，静态链接为 wasm32 | libfive / Eigen：**MPL-2.0**；Boost：BSL-1.0；Emscripten runtime：MIT/UIUC；wrapper.cpp：MIT OR Apache-2.0 |
| `libfive_sdf.mjs` | Emscripten 生成的 ESM glue（`createLibfiveSdf(options)`） | Emscripten runtime：MIT/UIUC；wrapper 绑定层：MIT OR Apache-2.0 |

`wrapper.cpp`、`sources.txt`、`patches/`、`build-parallel.sh` 与
`wasm-manifest.json` 都在本目录内，随包分发。MPL 的“文件级”义务只覆盖
libfive / Eigen 源文件；bio 自己的 TS 代码与 wrapper 仍按
`MIT OR Apache-2.0` 分发。

## 2. 固定版本

| 组件 | 版本 / commit | 许可证 | 来源 |
|---|---|---|---|
| libfive | `918387a9220dbac2f7ab32fb35e274c6794439cf`（master，2026-10-16） | MPL-2.0 | `https://codeload.github.com/libfive/libfive/tar.gz/918387a9220dbac2f7ab32fb35e274c6794439cf` |
| libfive 源码包 SHA-256 | `3c7273e9e8dcbfdc5721ef024216f11b7540ea86fd84efc7395a9913b2abae6f`（spike 记录的 master tarball；按 commit 重新下载应得到同一棵树） | — | 同上 |
| Eigen | 3.4.0 | MPL-2.0 | `https://gitlab.com/libeigen/eigen/-/archive/3.4.0/eigen-3.4.0.tar.gz` |
| Boost | 1.74.0（header-only） | BSL-1.0 | `https://archives.boost.io/release/1.74.0/source/` 或发行版 `libboost-all-dev` |
| Emscripten | 4.0.14，commit `96371ed7888fc78c040179f4d4faa82a6a07a116` | MIT/UIUC | `https://github.com/emscripten-core/emscripten` |
| Node（构建/验证用） | v24.19.0 | MIT | — |
| CMake | 3.22.1（**最终构建未使用**，理由见 §4） | BSD-3-Clause | — |

libfive 没有 semver release tag，所以固定 commit，不固定 tag。

## 3. 对 libfive 的修改（5 个补丁，必须随源码提供）

`patches/` 下的补丁只做一件事：把 mesher 里 5 处 `std::async` 改成
`LIBFIVE_SINGLE_THREADED` 下的同步执行。**不定义该宏时原生构建行为不变**。

| # | 文件 | 改动 | SHA-256 |
|---|---|---|---|
| 0001 | `libfive/src/render/brep/worker_pool.inl` | `workers==1` 时在当前线程直接 `run(...)` | `c620a7379bb42be6c96741ca2ff42d8c65ff2fcead45a96d7ec80f692fae762a` |
| 0002 | `libfive/include/libfive/render/brep/dual.hpp` | `Dual::walk_` 同步执行单个 mesher | `7f3782bf751c15108f62b66a4c12cd6aa994c34d3c8ba6d6cbc7868ae9d2467d` |
| 0003 | `libfive/include/libfive/render/brep/brep.hpp` | `BRep::collect` 同步合并 `PerThreadBRep` | `b9f446a660b110e2495124f2158158820b61ab7e6dac7fe147ebf8e94d549e52` |
| 0004 | `libfive/src/render/brep/object_pool.inl` | `ObjectPool::reset` 同步释放块 | `00437535bf2b759d2e19d5df6a9db75352b0dc4ba7663062e245a6dfa2b8086c` |
| 0005 | `libfive/src/render/brep/simplex/simplex_tree.inl` | `SimplexTree::assignIndices` 同步（当前 DC 不走，补齐） | `7ef50a61e89479eb996eff26d99c2cd260ad3bcfa2d4faf1e4dc02ddeb57548c` |

补丁摘要与表格由 `wasm-manifest.json` / 本文件共同记录；改补丁集必须同时改
`WRAPPER_VERSION`（`src/kernel.ts`），否则缓存键不会失效。

`libfive` 自带的 C API（`libfive.h`）没有启用：它实现在 `libfive.cpp` 并
依赖 libpng，且只能用 opcode 拼树，没有 smooth union / 欧拉旋转 / JSON。
本包用 C++ `Tree` API + embind 写了 `wrapper.cpp`（约 600 行），mesh 路径与
C API 的 `libfive_tree_render_mesh_st` 同源（`Mesh::render` + `workers=1`）。

## 4. 为什么不用 libfive 的 CMake

libfive 顶层 CMake 对本构建有三个硬约束：`find_package(Boost/Eigen/PNG REQUIRED)`；
默认 `add_library(libfive SHARED ...)`（wasm 交叉编译不适合）；无条件
`-march=native` 与 `-Werror=switch`。因此采用 **显式源文件清单（`sources.txt`）
+ 直接 emcc**，只编译内核与 mesher，不开 Guile / Python / tests / Studio /
libpng。这样也避免 GPL（Guile）与额外图像库的许可复杂度。

## 5. 重建步骤

```bash
# 1) 固定 commit 的源码
curl -L -o /tmp/libfive.tar.gz \
  https://codeload.github.com/libfive/libfive/tar.gz/918387a9220dbac2f7ab32fb35e274c6794439cf
tar xzf /tmp/libfive.tar.gz -C /tmp
export LIBFIVE_SRC=/tmp/libfive-918387a9220dbac2f7ab32fb35e274c6794439cf

# 2) 打补丁（必须；build-parallel.sh 会检查）
cd "$LIBFIVE_SRC"
for patch in /path/to/packages/bio-sdf/vendor/libfive/patches/*.patch; do
  patch -p1 < "$patch"
done

# 3) Eigen 3.4.0 只暴露 Eigen/ 与 unsupported/（避免 mewtwo/include 之类
#    的旧 emscripten 头覆盖 emsdk 4.0.14）
mkdir -p /tmp/libfive-eigen
ln -s /path/to/eigen-3.4.0/Eigen /tmp/libfive-eigen/Eigen
ln -s /path/to/eigen-3.4.0/unsupported /tmp/libfive-eigen/unsupported

# 4) emsdk 4.0.14
source /path/to/emsdk/emsdk_env.sh
export EMCC=/path/to/emsdk/upstream/emscripten/emcc
export EIGEN_INCLUDE=/tmp/libfive-eigen
export BOOST_INCLUDE=/usr/include   # Boost 1.74 头文件

# 5) 构建（16 核 / 8 并发约 3–4 分钟；单线程约 15 分钟）
cd /path/to/packages/bio-sdf/vendor/libfive
./build-parallel.sh -O2 8
# 或 ./build.sh（顺序）

# 6) 校验 SHA-256 与体积（不匹配就更新 wasm-manifest.json）
node ../../scripts/check-wasm.mjs
```

编译 flags（`build-parallel.sh` 内的完整列表）：

```
-std=c++17 -O2
-D__USE_ISOC99                     # Boost.Numeric.Interval 选择 C99 rounding 实现（必须）
-DBOOST_NO_CXX98_FUNCTION_BASE     # Boost 1.74 + libc++ C++17：去掉 std::unary_function
-DLIBFIVE_SINGLE_THREADED          # 启用 5 个单线程补丁
-DNDEBUG -DEIGEN_NO_DEBUG
-I$LIBFIVE_SRC/libfive/include
-I$EIGEN_INCLUDE
-idirafter $BOOST_INCLUDE          # 只借 Boost 头，不覆盖 emscripten libc
-lembind
-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLibfiveSdf
-sENVIRONMENT=node,web -sASSERTIONS=0
-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=2GB
-sSTACK_SIZE=8MB -sFILESYSTEM=1
```

关键坑：把 Eigen 的上级目录整体放进 `-I` 会把旧的 `emscripten/bind.h` 带进来，
与 emsdk 4.0.14 冲突；所以只 symlink `Eigen/` 与 `unsupported/`。

## 6. 产物（当前随包版本）

| 文件 | 原始体积 | SHA-256 |
|---|---:|---|
| `dist/libfive_sdf.wasm` | 841,166 B（821.4 KiB） | `dbf902d469ab96c7f13fb5a04d6c3bf3ec0b3f9cba45039a3d2a840092dc7ca4` |
| `dist/libfive_sdf.mjs` | 159,261 B（155.5 KiB） | `9dbdf25e786eddcb54019591ecaf9c89c55b75e00e7fb9a809044163dd6d58d8` |

gzip -9 约 231 KB + 40 KB。`wasm-manifest.json` 是机器可读版本；`check:wasm`
以它为准。构建是单线程 wasm（无 pthread / SharedArrayBuffer）；2 GB 是
Emscripten 硬上限，实测 192 分辨率 heap 229 MB。

## 7. MPL-2.0 义务与现状

MPL-2.0 是**文件级** copyleft。本包已经做到：

| 义务 | 做法 |
|---|---|
| 随附许可全文 | `LICENSE-libfive`（MPL-2.0 全文，同时覆盖 Eigen） |
| 标明修改 | §3 的 5 个补丁 + `patches/` 原文件 |
| 提供 Source Code Form | 本文件 + 上游 commit URL + 随包补丁 |
| 不追加限制 | libfive/Eigen 部分保持 MPL-2.0；bio 的 wrapper/TS 按 MIT OR Apache-2.0 |
| 更大作品可另许可 | wasm 与 bio 的 TS 作为 larger work 分发；MPL 文件仍可替换/重建 |

**注意**：MPL 允许把 libfive 静态链接进 wasm 并与 MIT 代码组合分发，但
libfive/Eigen 的源文件（含本仓库的修改）不能改成 MIT。不要删除
`LICENSE-libfive`、`patches/` 或本文件。

Boost 与 Emscripten runtime 的许可文本见 `LICENSE-boost`、`LICENSE-emscripten`；
三者都不是 copyleft，但分发时需保留版权声明。

## 8. 可重复性边界

- 固定 libfive commit、emsdk 4.0.14、Eigen 3.4.0、Boost 1.74、flags；
- P226 **没有**在 CI 里做“从零构建两次、SHA 一致”的验证；Emscripten 链接
  输出通常确定，建议 CI 加 `SOURCE_DATE_EPOCH` 并比对 `wasm-manifest.json`；
- 主机升级 Eigen/Boost 可能导致行为漂移；构建镜像应固定这两个头文件版本；
- 单线程补丁必须与 `settings.workers=1` 一起使用；不要在没有
  `LIBFIVE_SINGLE_THREADED` 的情况下链接 pthread（浏览器需要 COOP/COEP）。

## 9. 获取完整源码

MPL-2.0 §3.2 要求分发者告知如何获得 Source Code Form。按以下任一方式即可：

1. 用 §2 的 commit URL 下载 libfive，再应用 `patches/`；
2. 若本包以 npm tarball 分发，`vendor/libfive/` 内已包含补丁、wrapper、
   构建脚本与清单，足以重建 wasm；
3. 上游 Eigen 3.4.0 与 Boost 1.74 按其官方发布页获取（本包不分发它们的完整
   源码，只分发编译后的 wasm）。

如对本包内 libfive 的修改有疑问，请带 commit/版本信息在
`https://github.com/zhuoju36/bio/issues` 提问。
