# ADR-0012：专业 profile —— 装配层的命名组合

- **状态**：已接受
- **日期**：2026-11-18
- **影响**：新增装配层（profile）、`composeProfile`、两锚点模块解析

---

## 背景

借鉴 DeepSeek Harness 的 profile 设计，让不同专业在使用 BiO 时
**选择不同的 profile 加载**。

调研 DSH（`packages/boot/app-boot/src/profile.ts`）：

> 一个 profile 是 `$DSH_HOME/profiles/<name>` 下的目录，含
> `package.json`（有序的 `dsh.profile.bundles`）与 `cordis.patch.yml`（用户补丁层）。
> 组合顺序是严格分层的：**bundles（有序，各自贡献 patch 列表）→ profile 自己的 patch
> → 启动器 overlays**，全部作用在空条目列表上。加载不了的 bundle 记入
> `skippedBundles`，**报告而非致命**。

---

## 决策

### 一、profile 是**装配层**，不是模型层

```
L1 平台契约
L2 专业模型      ← 各专业插件（结构/建筑/机电）
─────────────────────────────────
装配层：profile  ← 决定"这次装哪些插件"，不引入任何领域语义
─────────────────────────────────
L3 能力服务 / L4 智能体 / L5 UI
```

**profile 不违反 ADR-0001**：它只决定装配哪些插件，
既不持有领域模型，也不建立跨专业依赖。它是**部署描述**，不是模型。

### 二、DSH 的 profile 是部署概念，BiO 的是**身份概念**

| | DSH | BiO |
|---|---|---|
| 语义 | 这台机器装了哪些插件 | **我打开的是哪个专业的工作环境** |
| 使用者 | 一个开发者 / 一次安装 | 一个设计院 / 一个专业组 / 一个项目 |
| 切换成本 | 换一次启动 | 换一次工作环境 |

这层语义差让 profile 在 BiO 上更贴题，而且顺带解决两个悬置问题：

| 问题（ADR-0011 遗留） | profile 的答案 |
|---|---|
| "默认插件"是否要加 `baseline` 标记 | **不需要**——CAD 基线是每个专业 profile 的基础 bundle |
| 各专业"可独立开发，也可依赖 CAD" | CAD 是基础 bundle，专业 bundle 叠在其上 |

### 三、profile 建在现有 `PluginManifest` 之上，不另造条目模型

BiO 的清单已经具备 profile 需要的全部字段：
`id`、`entry`、`config`、`disabled`、`requires`、`recommends`、`provides`、`trustLevel`、`sdkRange`。

因此 profile 只是**有序的清单层**：

```ts
interface ProfileLayer {
  /** 层标识（通常是 bundle 包名），用于覆盖报告。 */
  readonly bundle: string
  readonly manifests: readonly PluginManifest[]
}

interface BioProfile {
  readonly id: string
  readonly name: string
  readonly description?: string
  /** 有序：后面的层可以覆盖/禁用前面层的条目。 */
  readonly layers: readonly ProfileLayer[]
}
```

**组合语义**（照搬 DSH 的分层，不照搬它的 patch 机制）：

- 按 `layers` 顺序扁平化；
- 同 `id` 的条目**被后层覆盖**：`config` 深合并，其余字段替换；
- `disabled: true` 的条目从最终装配中去掉，但**记入报告**（不静默消失）；
- 报告列出每一处覆盖来自哪一层——**配置被谁改过必须可查**。

### 四、典型 profile 组成

```
bio-cad 基线 bundle     （每个 profile 都含）
├── bio-cad        2D 图纸文档 + 编辑引擎（ADR-0011）
├── bio-draft      图纸契约
├── bio-ui         UI 外壳
└── 协调插件        L1c（离线核对，见 §五）

struct profile = 基线 + struct-model + struct-solver-femrs + 结构面板
arch profile   = 基线 + arch-model + 建筑面板
mep profile    = 基线 + mep-{water,hvac,electrical}
coord profile  = 基线 + 各专业模型（只读，用于核对）
```

### 五、跨专业核对不靠"同时装两个专业"

这是 profile 化之后**唯一真正的新问题**：结构柱与建筑柱错位，
两个专业不在同一个 profile 里怎么核对？

按 [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)，
跨专业**没有依赖边，只有核对时的一致性检查**。因此：

> **核对走模型快照，不走同时加载。**

各专业在自己的 profile 里导出一个模型快照（含专业、构件 id、几何、版本）；
协调器读多个快照做比对。这样：

- 专业 profile 保持独立（不需要装别人的模型）；
- 核对不要求两个专业同时在场；
- 核对结果可归档、可复现（快照是文件）。

`coord` profile 只是"把快照读进来做比对"的环境，**不因此获得写别的专业的模型的能力**。

### 六、模块解析必须两锚点

DSH 的 bundle 解析是**两锚点**：先装 installation，再装 profile 目录。
BiO 现在只有一个锚点（`HostOptions.pluginRoot`）。

profile 一旦可以放在仓库外（一个设计院自己的目录），就必须支持两锚点：

```
解析顺序：profile 目录 → 应用根目录
```

**这正是 pnpm 迁移时暴露过的那一类缺陷**（插件从宿主包而非应用根解析）——
多锚点不是优化，是正确性。

### 七、profile 是实例数据，不是仓库内容

- **bundle 定义**随仓库发布（BiO 官方提供的专业组合）
- **profile 本身**放用户数据目录：`~/.bio/profiles/<name>/`

一个设计院可以加自己的 profile（引用官方 bundle + 自己的插件包），
**不必 fork BiO**。这与 DSH 把 profile 放在 `$DSH_HOME/profiles/` 同理。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 照搬 DSH 的 `cordis.patch.yml` + `PatchOptions` | 那是 Cordis loader 的 entry patch 模型；BiO 有自己的清单层，两套条目模型会打架 |
| profile 用一个大的 manifest 数组，不做分层 | 失去"覆盖来自哪一层"的可查性；院级定制无法表达 |
| 跨专业核对要求同时加载两专业 | 破坏专业独立，且把核对绑死在运行期 |
| profile 放在仓库里 | 院级定制必须 fork 仓库 |
| 加 `baseline: true` 标记（ADR-0011 曾考虑） | profile 既然有基础 bundle，标记就是多余的第二个机制 |

---

## 后果

**正面**
- 同一个二进制，不同专业得到不同工作环境
- CAD 基线自动进入每个专业——不再需要 `baseline` 标记
- 院级定制不需要 fork
- 覆盖链可查（谁改了谁的配置）
- 消解了 ADR-0011 的两个悬置问题

**负面**
- 装配层多一个概念（profile / layer / bundle 三个词要讲清）
- 需要两锚点模块解析（新增解析路径与失败模式）
- 跨专业核对必须改成快照式（比同时加载多一步导出）

**中立**
- profile 的落盘格式（JSON / YAML）待定
- 是否支持运行时热切 profile 待定（v0 建议重启切换）

---

## 关联

- [ADR-0005](0005-platform-facade-and-manifest.md)（清单层）· [ADR-0001](0001-federated-discipline-models.md)（联邦式）· [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)（纵向/横向）· [ADR-0011](0011-cad-editing-as-base-profession.md)（基础专业）
- 实现：`packages/bio-core/src/profile.ts`（`composeProfile`）
- §六 两锚点解析已兑现：`resolvePluginEntry(entry, [profileDir, appRoot])`
- **完整闭环已落地**：demo 从 profile 装配（`BIO_PROFILE=struct` / `cad-only` 两套），
  能力由装配结果决定，客户端按能力挂面板，设置只出现装了的插件
