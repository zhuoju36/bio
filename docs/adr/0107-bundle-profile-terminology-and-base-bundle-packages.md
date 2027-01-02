# ADR-0107：统一 Bundle / Profile 术语，移除 Suite 中间层

- **状态**：已实施
- **日期**：2027-01-02
- **影响**：`bio-core`、`bio-bundle`、`bio-host`、`bio-cli`、`bio-updater`、`bio-desktop`、`examples/bio-demo-web` 服务端与设置页、官方 Base/Addon 包名、安装目录与 CI 脚本。
- **关联**：[ADR-0012](0012-discipline-profiles.md)（Profile 装配）、[ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md)（按需安装与动态 Profile）、[ADR-0085](0085-struct-multistory-addon-ribbon-and-storey-groups.md)（Addon 叠加内置 Base）、[ADR-0096](0096-bridge-design-suite-architecture.md)（后续工作台的包与分发命名）。

## 1. 背景

ADR-0071 引入按需安装后，仓库同时使用三套名词：

1. **Profile**：运行时装配结果（`BioProfile`），也是 `--profile` 的选择单位；
2. **Bundle**：可分发、可安装、可锁版本的清单（`BioBundleManifest`），分 `base` / `addon`；
3. **Suite**：出现在 `~/.bio/suites`、`bio suite`、`scanSuiteBundles`、`SuiteBundle*`、`bio-suite-*` 包名以及设置页文案中，但没有任何独立的 Suite 契约。

另外还有两处同名污染：

- `ProfileLayer.bundle` 实际是层标识，不是可安装的 Bundle；其值长期使用 `@building-in-one/bio-bundle-*` 包名形式，但它并不对应可安装包；
- `arch-scheme` 同时维护 `bio-bundle-arch-scheme` 与 `bio-suite-arch-scheme` 两份 `kind: "base"` 清单，后者只是前者加四个 Addon 的元包。

这些重复让“装什么、启动什么、层是谁、包是谁”无法从类型和目录名一眼区分。

## 2. 决策

### 2.1 只保留两个技术概念

- **Bundle**：安装、发布、版本与锁定的唯一单位，`kind` 只有 `base` / `addon`；
- **Profile**：由 Bundle 组合出的运行时装配与选择单位。

`Suite` 不再作为代码、契约、命令、目录、API 或 UI 的技术概念；不新增 `kind: "suite"` 或兼容别名。中文产品文案也不再使用“套件”指代 Bundle 或 Profile。

### 2.2 基础包是一个配置的唯一安装包

- 每个 Profile id 只有一份 Base Bundle 清单；`profile.id` 取自 Base 的 `id`；
- Base 必须能独立组合并启动。标准能力放入 Base，可选能力放入 Addon；
- 不再提供“Suite 元包 = Base + 若干 Addon”的第二份 `kind: "base"` 清单；
- 删除 `bio-suite-arch-scheme` 元包，保留 `bio-bundle-arch-scheme` 作为唯一清单。内置 `arch-scheme` Profile 仍可预装官方 Addon；外部 Base 安装后按需单独安装 Addon，两者都走同一条 `composeBundles`。
- 包命名统一为 Base `bio-bundle-<id>`、Addon `bio-bundle-addon-<id>`（例如 `bio-bundle-struct`、`bio-bundle-addon-struct-multistory`）。

### 2.3 Profile 继续保留

Bundle 带 `version` / `publisher` / `engines` / `extends` / `conflicts`，负责发布与安装；Profile 只表示解析后的 `id` / `name` / `layers`，负责启动与切换。同一 Profile 可以因安装的 Addon 不同而对应不同 Bundle 集合，由 Lock 记录，因此两者不合并。

### 2.4 Layer 是 Profile 内部结构，不是 Bundle

- `ProfileLayer.bundle`、`ProfileOverride.bundle`、`ProfileDisabled.bundle` 统一改为 `layerId`；
- `BioBundleLockLayer.bundle` 改为 `providedBy`，表示“由哪个 Bundle 提供该层”；
- Layer id 使用简短稳定标识（如 `ai`、`command`、`viewport`、`cad3d`、`addon-sunlight`），不再伪装成 npm 包名；
- Layer 不通过安装命令单独安装，也不能扩展 Base。

### 2.5 安装与运行通道统一

| 事项 | 统一后的值 |
|---|---|
| 安装目录 | `~/.bio/bundles`（环境变量 `BIO_BUNDLES_DIR`） |
| CLI 管理命令 | `bio bundle <list|install|update|remove>` |
| 启动选择 | `bio --profile <id>`（不变） |
| Web API | `/api/bundles`、`/api/bundles/catalog`、`/api/bundles/{install,update,remove,check-updates}` |
| 无头安装开关 | `--allow-bundle-manage` / `BIO_HEADLESS_ALLOW_BUNDLE_MANAGE=1` |
| 桌面预置目录 | `resources/bundled-bundles`（预置 `bio-bundle-modeling`） |
| 桌面环境变量 | `BIO_BUNDLES_DIR` |

按 `AGENTS.md` §0.2，当前阶段不做旧 `bio suite` / `/api/suites` / `~/.bio/suites` / `bio-suite-*` 的兼容别名，避免两套入口长期并存。

### 2.6 中文口径

界面与中文文档采用统一中译，代码标识与技术参数仍保留英文（详见 [术语表](../terminology.md)）：

| 英文标识 | 中文统一叫法 |
|---|---|
| Bundle | 安装包 |
| Base Bundle | 基础包 |
| Addon Bundle | 扩展包 |
| Profile | 配置 |
| Setting | 设置 |
| Layer | 层 |
| Plugin | 插件 |
| Manifest | 清单 |
| Lock | 锁 / 锁文件 |
| Host | 宿主 |
| Suite / 套件 | 废弃 |

- “安装 / 卸载”只搭配安装包，“启动 / 切换”只搭配配置；
- 名词“配置”只指 Profile，Setting 义的名词一律写“设置”；
- “专业”只保留学科义，“工作台”只保留界面义，二者都不再指代 Profile；
- 中文产品文案、当前文档与代码注释不再使用“套件”指代 Bundle 或 Profile。

### 2.7 外部站点目录的临时边界

`bio-site` 不在本仓，其 `public/suites.json` 仍以 `suites` 字段和旧 `bio-suite-*` 包名发布官方目录，仓库无法与其原子切换。因此**仅在外站数据入口**保留旧文件名、旧字段与旧包名的读取适配（映射到 `bio-bundle-*`）；本仓内部 API、类型与 UI 全部使用 Bundle。待 bio-site 发布 `bundles.json`、改用 `bundles` 字段并更新包名后，改 URL 并删除适配代码。这是跨仓迁移边界，不是 BiO 内部兼容层。

## 3. 后果

- **更少的概念与入口**：安装只看 Bundle，启动只看 Profile；Layer 不再被误认成安装单元。
- **一份 Base 清单**：`arch-scheme` 不再有两份 base 与 suite 元包，Base 与 Addon 的职责清晰。
- **破坏性变更**：安装目录、CLI 命令、HTTP API、环境变量、npm 包名与桌面预置目录全部变更，旧安装不会自动迁移；当前未上线阶段接受重新安装。
- **文档边界**：ADR-0071 / ADR-0085 / ADR-0096 等历史正文中的 Suite 名词按本文理解；组合算法本身未变。
- **CI**：`e2e-suite-plugin-lifecycle.mjs` 改名 `e2e-bundle-plugin-lifecycle.mjs`，安装 E2E job id 同步改为 `bundle-plugin-install-e2e` / `ui-bundle-plugin-e2e`；若仓库分支保护引用了旧 job 名称，需要同步更新。

## 4. 验证

- `bio-core` / `bio-bundle`：layerId、overrides、lock.providedBy 的类型与组合测试；
- `bio-host` / `bio-cli` / `bio-desktop`：动态 Bundle 发现、Addon 叠加、目录与命令迁移；
- `examples/bio-demo-web`：内置 Profile、安装 API、设置页与 Bundle 目录客户端；
- 全量 `tsc -b`、受影响包测试与 `pnpm run typecheck`。
