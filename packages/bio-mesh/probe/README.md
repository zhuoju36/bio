# QuadRemesh 质量探针（P260 / M4b）

AutoRemesher 1.2.0（pinned commit `4a49f82`，MIT）的 **wasm 质量探针**，用来回答
P252 留下的问题：保留全部多边形面之后，AutoRemesher 在真实建筑构件上够不够
“quad-dominant”，值不值得产品化。

**这不是产品后端，也不注册 `mesh.quadremesh`。** 探针只产出数据与报告；
wasm 构建产物放在 `/tmp`，不入库、不进 `package.json`。

- 报告：`docs/p260-quadremesh-spike.md`
- 纯函数与夹具：`packages/bio-mesh/src/quad-probe.ts`
- 验收：`docs/ui-mockups/real/p260-acceptance.mjs`（≥15 断言）

## 为什么自己写 binding

npm 的 `autoremesher@0.1.1`（同一上游 commit）在 binding 里把所有
`face.size() !== 4` 的面 `continue` 掉。闭合输入因此出现边界边，无法判断
“算法是不是挖了洞”。本目录的 `bindings.cpp` 保留 `faceOffsets + faceVertices`
全量面（3–6 边），并额外返回后端自报的 `faceCount` / `nonQuadFaceCount`，
让探针能检查“丢面”。

## 构建（产物不入库）

依赖：emsdk 的 `em++`、git、首次构建需要网络。

```bash
source ~/dev/emsdk/emsdk_env.sh
packages/bio-mesh/probe/build-wasm.sh
# 默认产物：
#   /tmp/p260-quad-wasm/autoremesher.js
#   /tmp/p260-quad-wasm/autoremesher.wasm（约 745 KB）
```

可覆盖的变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `BIO_P260_WASM_DIR` | `/tmp/p260-quad-wasm` | 产物目录（`run.mjs` 默认从这里加载） |
| `BIO_P260_BUILD_DIR` | `/tmp/p260-quad-wasm-build` | 上游源码缓存（固定 commit） |
| `BIO_P260_UPSTREAM_REPO` | `https://github.com/huxingyi/autoremesher.git` | 上游仓库 |
| `BIO_P260_UPSTREAM_COMMIT` | `4a49f82f720f647691c09a7d8a16fa63be208aad` | 只允许这个 commit |

构建脚本会：拉取 pinned commit → 应用 wasm32 halfedge key 补丁（`patches/`）→
用 `tbb_shim/` 顺序替代 TBB → `em++` 编译 AutoRemesher 核心 + 本目录 binding。
不链接 Qt / GUI / OpenGL。

## 运行

```bash
node packages/bio-mesh/probe/run.mjs                 # 5 个夹具 + 3 构件目标扫描
node packages/bio-mesh/probe/run.mjs --perf          # 额外量 100k 三角预算耗时
node packages/bio-mesh/probe/run.mjs --no-sweep      # 只跑主扫描
```

产物：

- `/tmp/p260-quad-probe.json`：机器可读结果（指标、门槛、确定性、耗时、sha256）
- `/tmp/p260-quad-obj/*.obj`：`*-input.obj` 与 `*-quad.obj`，目视核对用
  （`*-quad.obj` 是 n-gon 面，不经过 `parseObj` 的三角化）

退出码：探针跑完即 0；“门槛没过”是数据结论，不是脚本失败。找不到 wasm 或
后端崩溃才非 0。

## 夹具

纯 TS 生成（`src/quad-probe.ts`），不读文件：

| id | 形状 | 输入 | 量什么 |
|---|---|---|---|
| `wall-with-opening` | 4×3×0.2 m 墙板，居中 1.6×1.4 m 通洞 | 32 顶点 / 48 三角，水密 | 体积、面积、四边率、奇异点、边界 |
| `l-wall` | L 形墙，两肢 4 m、厚 0.2 m、高 3 m | 16 顶点 / 42 三角，水密 | 凹角处的拓扑/几何 |
| `thin-wall-box` | 1 m 立方外壳，壁厚 0.05 m（内腔 0.9 m） | 16 顶点 / 36 三角，水密（双壳） | 薄壁、内腔面朝向 |
| `open-plane` | 2×2 m 单四边形开口平面 | 4 顶点 / 2 三角 | 边界总长改写 |
| `unit-cube` | 1 m 立方体 | 8 顶点 / 12 三角，水密 | 回归 |

`quad-probe.test.ts` 对体积/面积/边界边数/非流形边数做硬断言，夹具坏了会先
在 `pnpm test` 里失败，而不是等 wasm 探针报怪数。

## 许可证

- AutoRemesher：MIT（**≥1.0.0**；旧版 GPL-3 不可用）。pinned commit 的
  `LICENSE` 与 `CHANGELOGS.md` 见上游仓库。
- 本目录 `bindings.cpp` 由上游 binding 改写（MIT）。
- `tbb_shim/` 与 `patches/0001-*.patch` 来自
  [liriliri/wasm-builds](https://github.com/liriliri/wasm-builds)（MIT）。
- 依赖：Eigen（MPL2，header-only）、meshoptimizer（MIT）、isotropicremesher（MIT）。

探针产物**不随仓库分发**；若将来把 wasm 产品化（M4b-2），必须重新生成
`THIRD_PARTY_LICENSES`、附 Eigen 的 MPL2 源文件说明，并用 sha256 锁定构建。
