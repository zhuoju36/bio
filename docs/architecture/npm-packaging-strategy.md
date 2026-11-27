# 通过 npm 发布与插件安装的拆包/拆仓方案

> 目标：像 DSH 一样 `npm i -g @zhuoju36/bio`，用 `bio plugin add <pkg>` 安装插件；
> 插件作者可独立发 npm 包，宿主校验兼容性后装配。

## 1. 参考 DSH 的三个关键做法

1. **单 private monorepo + 两层包分组**：`packages/<group>/<pkg>`，group 只是容器；
   所有发布包在同一仓构建、用 changesets 发版。
2. **严格 package.json 不变量**：`type: module`、`main`/`types`/`exports`、`files` 白名单、
   peerDependencies 与 devDependencies 同版本镜像、根私有、版本对齐；`publint` +
   `check-workspace-constraints` 在 CI 里强制。
3. **bundle 包 = 装配补丁层**：`packages/bundle/<name>` 携带 `cordis.patch.yml`（DSH）
   / `bio.patch.yml`（本项目），profile 由若干 bundle 层叠加；插件管理器从 npm 安装 bundle。

## 2. bio 的 npm 包拓扑

### 2.1 发布包（public）

| 组 | 包 | 说明 |
|---|---|---|
| `base` | `@zhuoju36/bio-sdk` | 插件/客户端契约类型（无运行时依赖） |
| | `@zhuoju36/bio-core` | 插件运行时/能力图/工具注册表/命令事件 |
| | `@zhuoju36/bio-host` | 浏览器外壳/客户端插件装载/API facade |
| | `@zhuoju36/bio-ui` | 设计令牌与面板原语 |
| | `@zhuoju36/bio-i18n` / `bio-settings` / `bio-draft` | 通用能力 |
| `struct` | `bio-struct-analysis` / `-model` / `-solver-femrs` | 契约/派生/求解适配 |
| | `bio-struct-workbench` / `-multistory` / `-from-draft` | 装配根/特化/图纸提取 |
| | `bio-plugin-struct` / `-struct-tools` / `-norm-cn` / `-library-cn` / `-files` | 结构插件 |
| `ai` | `bio-plugin-ai` | AI 运行时与面板 |
| `profiles` | `bio-profile-struct` / `-cad-only` | 导出 `BioProfile` 数据 + clientModules 列表 |
| `bundles` | `bio-bundle-struct` | `bio.patch.yml` 装配层，锁插件版本 |
| `app` | `@zhuoju36/bio`（bin `bio`） | CLI + 服务端 + Web 外壳 + profile/插件装载 |

### 2.2 私有（不发布）
`examples/*`、`acceptance/*`（harness 可独立发 `@zhuoju36/bio-acceptance`）、`docs/*`、构建脚本。

### 2.3 内核
`@zhuoju36/femrs-wasm`、`@zhuoju36/draft-rs-wasm`：预构建 wasm + JS 绑定，从 Rust 仓发布；
适配包依赖它们。若不想拆，也可把 `pkg/` 打进适配包（版本耦合更紧，但少一个包）。
**移除对 `FEMRS_MODULE`/`DRAFT_MODULE` 的硬依赖**：默认从自身包目录解析，env 仅作覆盖。

## 3. 插件包 contract（package.json）

```jsonc
{
  "name": "@zhuoju36/bio-plugin-bridge",
  "type": "module",
  "main": "./lib/index.js",
  "types": "./lib/types/index.d.ts",
  "exports": {
    ".": { "types": "./lib/types/index.d.ts", "default": "./lib/index.js" },
    "./client": "./client/index.js",
    "./package.json": "./package.json"
  },
  "files": ["lib/index.js", "lib/types/**/*.d.ts", "client/**/*.js", "bio.patch.yml", "README.md"],
  "peerDependencies": { "@zhuoju36/bio-sdk": "^0.2.0", "@zhuoju36/bio-core": "^0.2.0" },
  "devDependencies": { "@zhuoju36/bio-sdk": "^0.2.0", "@zhuoju36/bio-core": "^0.2.0" },
  "engines": { "node": ">=22.6.0", "bio": ">=0.2.0 <0.3.0" },
  "bio": {
    "id": "bio-plugin-bridge",
    "apiVersion": 1,
    "trustLevel": "official",
    "capabilities": ["struct.analysis"],
    "requires": ["structAnalysis"],
    "client": "./client/index.js"
  }
}
```

- 客户端插件额外导出 `./client`，由宿主经 `/plugins/<id>/client.js` 从 node_modules 解析并服务；
  或安装时用 Vite 预构建（先选"服务端静态解析"，少一步构建）。
- `engines.bio` + `bio.apiVersion` 是**兼容性闸门**；peer 依赖保证单实例（sdk/core/ui）。
- 插件之间不互相 import 内部实现，只经 base 契约（能力/注册表/工具）。

## 4. CLI 与插件管理器

```
npm i -g @zhuoju36/bio
bio init                      # 生成 bio.config.json（profile、dataDir、端口）
bio profile add struct        # 安装 bio-bundle-struct + 其插件依赖
bio plugin add @acme/bio-plugin-x
bio plugin list|remove|update
bio dev                       # 起服务（当前 active profile）
```

安装流程（对齐 DSH `plugin_manager`）：
1. `npm pack`/解析 registry，校验 integrity 与 provenance；
2. 读 `bio` manifest + `engines.bio` + peer 依赖范围，与宿主版本比对；
3. **默认 `--ignore-scripts`**；需要构建脚本的包进入 `pendingBuilds`，用户显式批准后才执行；
4. 写 `bio.config.json`（插件列表/profile），重新生成 clientModules；
5. **装配预检**：cordis apply 到临时 runtime，报告 provides/requires/failed/degraded，通过后激活；
6. 失败回滚配置，不留下半装状态。

## 5. 仓库拆分

**阶段 1（现在）**：单仓 + 两层分组 + DSH 式包不变量
```
bio/
  packages/
    base/  struct/  ai/  profiles/  bundles/   # 每组一个容器目录
  apps/bio/              # CLI + server + web 外壳
  examples/  acceptance/  docs/  scripts/
```
- 一次目录重排（包名不变），加 `check-workspace-constraints.mjs` + `publint`。
- kernels 保持独立仓；后续发 wasm 包。
- 外部插件：独立仓（`bio-plugin-template`），只依赖已发布 base。

**阶段 2（公开生态）**：只把 `base` 与正式插件发 npm；专业包（struct/bridge）可继续同仓发布，
或按团队拆仓；bundle/profile 只是版本锁，不需拆仓。

**阶段 3（多团队）**：按专业拆仓（`bio-struct`、`bio-bridge`），base 发 npm + 契约测试矩阵；
kernels 独立发版。

## 6. 版本与发布

- changesets：base minor/major 驱动插件 peer 范围；packages 同仓版本对齐（DSH 做法）。
- profile/bundle 用依赖锁定版本；`bio.config.json` 记录解析后的精确版本。
- CI：`pnpm build` → `publint` → `npm pack` → **干净临时目录安装 + 冒烟验收** → 发布（provenance）。
- 兼容矩阵：`bio` 0.2.x ↔ 插件 `engines.bio` 范围；kernels 独立 semver + wasm 哈希/体积。

## 7. 现状差距（发布前必须补）

1. 21 个包全部 `private`，无 `exports`/`files`/`publishConfig`；客户端 JS 从 src 提供。
2. profile 在 `examples/bio-demo-web/src/profiles.ts`，不是包；bundle 只是字符串。
3. 没有 CLI/bin、插件管理器、配置文件；服务与 demo app 绑死。
4. wasm 靠 `FEMRS_MODULE`/`DRAFT_MODULE` 环境路径，未打包。
5. 无 engines/peer 兼容闸门；插件能力只在运行时按字符串匹配。
6. 验收只从源码跑；没有 tarball 安装验收。
7. 无 changesets/publish CI/provenance。

## 8. 分阶段工作量（粗估）

| 阶段 | 内容 | 估时 |
|---|---|---|
| P0 | 包不变量审计 + `exports/files/main/types` + 构建产物 + publint | 1–2w |
| P1 | profiles/bundles 包化 + `app` 配置化装配 | 1w |
| P2 | `@zhuoju36/bio` CLI + 插件管理器（安装/校验/预检/回滚） | 2–3w |
| P3 | wasm 打包 + 适配层默认解析 + 版本写 provenance | 1w |
| P4 | changesets + 发布 CI + tarball 安装验收矩阵 | 2w |
| P5 | 外部插件模板/文档/registry 说明 | 1w |

**建议顺序**：P0 → P1 → P3 → P4（先把"可发布、可安装、可验证"跑通），再做 P2（CLI/管理器），
最后 P5。插件管理器依赖稳定 manifest，宜后置。
