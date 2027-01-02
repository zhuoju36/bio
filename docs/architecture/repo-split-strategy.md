# 多 profile 情况下的仓库拆分评估

> 状态：评估（2026-11-27）；结论：**现阶段保持单 monorepo**，桥梁/高层第二个专业落地时按
> workspace 分组重排；只有出现外部插件作者/独立团队/独立发布节奏时才拆多仓。
>
> **2026-12-30 复核补记（桥梁工作台立项评估，详见 [ADR-0096](../adr/0096-bridge-design-suite-architecture.md) §5）**：
> 维持“暂不拆独立 git 仓”的结论，但修正两处过时假设：
> 1. **桥梁代码留在 `packages/*` 平铺目录，不做 `packages/{base,struct,bridge}` 目录分组重排**：当前根 `package.json` `typecheck` 含 71 条硬编码 `-p packages/<name>/tsconfig.test.json` 串行调用，`tsconfig.json` 有 71 条 `./packages/<name>` 引用，`test`/`clean` 也写死 `packages/*` glob；平铺重排代价大收益小。改为包名前缀 + `scripts/check-boundaries.mjs` 边界检查 + `bio-bundle-bridge` 外部 Base Bundle 隔离分发（不进宿主静态 `PROFILES`）。
> 2. **体量实测**：70 个包，非测试源码约 83.2 万行、测试约 48.0 万行，最大跟踪文件 <1 MB；`.git` 848 MB 主要来自历史 PNG 验收截图（`docs/ui-mockups` 历史未压缩约 439 MB / 3,308 blobs）与万行级大文件高频版本 churn，而不是当前代码体积。`@building-in-one/bio-server` 即 `examples/bio-demo-web`，仍有 39 个依赖（含 `opencascade.js`、`bio-3dm-native` 等）未按 ADR-0071 M2/M3 原意完全移出。拆 git 仓不解决这些问题；应先做测试类型检查并发/增量、`tsc -b` 受影响分片、截图外置与宿主重依赖解耦。桥梁拆独立仓触发条件见 ADR-0096 §5.4。

## 1. 现状

- 单 monorepo `bio/`：21 个包全部 `private`，`pnpm-workspace.yaml` 只有 `packages/*` + `examples/*`。
- 内核在**独立仓库**：`femrs`（Rust→wasm）、`draft-rs`（Rust→wasm），BiO 侧通过适配包与
  `FEMRS_MODULE`/`DRAFT_MODULE` 产物路径连接。
- profile 是**数据**（`examples/bio-demo-web/src/profiles.ts` 的 `BioProfile`/`ProfileLayer`），
  不是代码分支；当前 `struct` / `cad-only` 两个 profile 共用全部包。
- 验收脚本按 profile/阶段堆在 `docs/ui-mockups/real/pXXX-acceptance.mjs`；测试门禁在
  root `package.json` 串行执行全部包。

## 2. 三种拆分方案

| 方案 | 形态 | 优点 | 代价 |
|---|---|---|---|
| A. 单 monorepo（现状） | 所有包平铺 | 原子改动、一次 install、CI 简单、代理并行容易 | 包多后构建/测试变慢、边界易腐化、所有权模糊 |
| B. monorepo + workspace 分组 | `packages/{base,struct,bridge,highrise,profiles,bundles}` + 边界检查 | 保留原子改动，同时显式边界；profile 作为包 | 一次目录重排；需要边界 lint/CI 分片 |
| C. 多仓（base 发布 npm + 每专业一仓） | `bio-platform` + `bio-struct` + `bio-bridge` … | 独立发布/所有权/CI；外部插件友好 | 版本漂移、跨仓原子改动困难、开发回路变慢、契约测试成本高 |
| D. 混合（目标态） | base 发布 + 专业仓 + kernels 独立 | 兼顾稳定底座与专业自治 | 需要 semver/契约测试/发布流水线 |

## 3. 拆分判据（何时从 A→B→C）

**支持拆分**：外部插件作者/第三方消费 base；专业有独立团队与发布节奏；CI 超过 ~10–15 分钟；
契约变更频繁且专业间互相阻塞；许可/安全边界要求；部署产物需要独立版本。

**反对过早拆分**（当前状态全部命中）：pre-release、无向后兼容承诺、一个 CTO + 代理团队、
跨包原子改动频繁（如 P7.8 截面拆两类同时动契约/store/派生/UI/夹具）、验收是整机集成测试。

## 4. 推荐路径

### 阶段 1（现在）：单仓，但把"边界"显式化
- 保持 `packages/*`，新增：
  - `scripts/check-boundaries.mjs`：禁止 `base`（bio-core/host/sdk/ui/i18n/settings/draft）import
    任何 `bio-struct-*`/`bio-bridge-*`；禁止专业包互相 import 内部实现（只允许契约包）。
  - profile manifest 收敛为**真正的包**：`@building-in-one/bio-profile-struct` 导出 `BioProfile` 与
    clientModules 列表；`examples/bio-demo-web` 只消费 profile 包。
  - bundle 从字符串变成**真包**：`@building-in-one/bio-bundle-struct` 声明依赖版本（`workspace:*` 或 semver），
    profile 层引用它；发布时 bundle 锁版本。
- CI：`pnpm --filter ...[HEAD^]` 只跑受影响包；验收按 profile 分 job（struct/cad）。
- 目录可以先不动；等第二个专业（桥梁）真正落地时再一次性分组。

### 阶段 2（第二个专业落地时）：workspace 分组
```
bio/
  packages/
    base/        bio-core host sdk ui i18n settings draft
    struct/      analysis model solver-femrs workbench multistory tools
                 plugins(struct, norm-cn, library-cn, files)
    bridge/      (future) bridge-model solver bridge-code bridge-draw bridge-workbench
    highrise/    (future, 或并入 struct)
    profiles/    bio-profile-struct, bio-profile-cad-only, bio-profile-bridge
    bundles/     bio-bundle-struct, bio-bundle-bridge（版本锁）
  examples/bio-demo-web/
  acceptance/    共享 harness + 每 profile 一套脚本
  scripts/       边界/令牌/术语/手册检查
```
- pnpm workspace 支持 `packages/*/*` 一层分组；不改变包名。
- 边界检查按分组：`base ⊄ 专业`、`专业之间只经 base 契约`、`profiles 依赖 bundles`、`examples 依赖 profiles`。

### 阶段 3（外部化时）：拆多仓
- `bio-platform`：base + host + sdk + ui + profiles 组合 + demo + 契约测试。
- `bio-struct` / `bio-bridge` / …：各自发布专业包；依赖 base 的 semver。
- kernels 保持独立仓；适配包跟随专业仓，wasm 产物版本写进 `provenance`。
- 发布：changesets + `pnpm publish -r`；base 先发，专业跟随；bundle 锁兼容区间。
- 契约测试：base 变更必须跑所有专业仓的 contract tests（CI matrix）。

## 5. 版本与测试拓扑

| 层 | 版本 | 测试 |
|---|---|---|
| base | semver（发布后） | 单测 + 契约测试（能力图/工具协议/面板 API） |
| 专业包 | 跟随 base 区间；独立发版 | 单测 + 集成（派生/适配/真机 wasm） |
| profile/bundle | 数据/锁版本 | 装配报告测试（provides/requires/降级） |
| 内核 | 独立版本（Rust crate + wasm 体积/哈希） | cargo test + node 冒烟 + 位模式探针 |
| 验收 | 按 profile 分套 | 假 provider/真机浏览器；无 Key 自动 SKIP |

## 6. 结论

- **现在不拆**：单仓 + 显式边界 + profile/bundle 包化，是这个阶段成本最低、演化最快的形态。
- **拆仓的触发器**是"外部消费者/独立团队/独立发布节奏"，不是"profile 数量"。
- 拆分顺序永远是：先让契约稳定（base 不依赖专业、专业只依赖契约），再谈物理仓库；
  否则拆得越早，版本漂移与跨仓原子改动越痛。
