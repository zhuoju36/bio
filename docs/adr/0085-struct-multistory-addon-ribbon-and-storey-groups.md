# ADR-0085：多高层可选 Addon 拆分、显式楼层编组指定与独立「多高层」Ribbon

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已实施（M1；M2 待实施）
- **日期**：2026-12-28
- **影响**：
  - 新增 `@building-in-one/bio-bundle-addon-struct-multistory`（官方 Addon Bundle）
  - `@building-in-one/bio-plugin-struct-multistory`（服务端特化/指标/工具 + 新增客户端 `client/index.js`）
  - `@building-in-one/bio-suite-struct`（移除默认多高层绑定）
  - `@building-in-one/bio-host`（支持已安装 Addon 叠加到内置 base profile）
  - `examples/bio-demo-web`（移除默认 `struct` profile 中的多高层项；解除 `solve-service.ts` 对 `MULTISTORY_SPECIALIZATION` 的静态依赖；补齐内置 profile 的 Addon 合并与测试更新）
  - 外部目录（`bio-site` `public/suites.json`）：登记官方 Addon 条目（`kind: "addon"`, `extends: "struct"`）

---

## 背景

1. **当前多高层插件被硬绑定在默认 `struct` 套件与求解服务中**：
   - `packages/bio-suite-struct`（`package.json`、`bundle.json`、`src/manifest.ts`）与 `examples/bio-demo-web/src/profiles.ts` 默认装配了 `bio-plugin-struct-multistory`；
   - `examples/bio-demo-web/src/solve-service.ts` 第 40 行直接静态 `import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'`，导致服务端（`bio-server`）和 Electron 桌面安装包被迫静态打包多高层插件。
   - 按 ADR-0017 / ADR-0033 / ADR-0071 的定位，通用结构套件应服务桥梁、空间网壳、塔架、工业构筑物等各类结构，**不应默认安装多高层特化**；多高层应作为可选 Addon，由需要的用户手动从 npm（或设置页套件商店）安装。
2. **多高层目前缺少用户可见工作流**：
   - `bio-plugin-struct-multistory` 仅注册了 `storey` 规则分组种类与两个基础指标（`storey.member-count`、`storey.drift-ratio`），没有独立 Ribbon 页签，也没有让用户将已有通用编组（ADR-0035 显式编组）指定为楼层编组的交互能力。
   - 工程实际建模中（尤其是多塔、错层、转换层、架空层或从 CAD/S2K 导入的模型），纯按标高自动切分往往无法准确区分归属；用户常先用通用选择编组整理构件/节点，再把其中特定编组指定为「楼层编组」用于统计楼层指标。
3. **当前外部 Addon 仅叠加到外部 base suite**：
   - `packages/bio-host/src/user-suites.ts` 的 `composeInstalledSuiteProfiles` 目前仅把 `BIO_SUITES_DIR` 里的 `kind: "addon"` 组合到外部安装的 `base` suite 上；当 `struct` 作为内置 profile 运行（源码开发、Headless、单测场景）时，外部安装的 `struct` Addon 不会被挂载。

---

## 决策

### 1. 拆分为独立官方 Addon Bundle，默认不安装

1. **新增独立发布包 `@building-in-one/bio-bundle-addon-struct-multistory`**：
   - 沿用 `packages/bio-bundle-addon-{sunlight,site,metrics,arch-mass}` 的官方 Addon 形态，`bundle.json` 声明：
     ```json
     {
       "schemaVersion": 1,
       "kind": "addon",
       "id": "struct-multistory",
       "name": "多高层结构",
       "version": "0.1.0",
       "publisher": { "id": "bio", "official": true, "verified": true },
       "extends": { "bundle": "struct", "range": "^0.1.0" },
       "order": 10,
       "layers": [
         {
           "bundle": "@building-in-one/bio-bundle-addon-struct-multistory",
           "manifests": [
             {
               "id": "bio-plugin-struct-multistory",
               "entry": "@building-in-one/bio-plugin-struct-multistory",
               "name": "多高层结构",
               "trustLevel": "official",
               "provides": ["structSpecializations", "structMetrics"],
               "capabilities": ["struct.specialization.multistory"],
               "requires": ["bio-plugin-struct-workbench"],
               "client": "./client/index.js"
             }
           ]
         }
       ],
       "capabilities": ["struct.specialization.multistory"],
       "permissions": ["ui.ribbon", "struct.read", "struct.write"],
       "engines": { "bio": ">=0.1.0" }
     }
     ```
   - `packages/bio-bundle-addon-struct-multistory` 依赖 `@building-in-one/bio-bundle` 与 `@building-in-one/bio-plugin-struct-multistory`，但**不被** `packages/bio-suite-struct` 依赖。
2. **从默认 `struct` 套件与内置 profile 移除**：
   - 从 `packages/bio-suite-struct/{package.json,bundle.json,src/manifest.ts}` 及 `examples/bio-demo-web/src/profiles.ts` 移除 `bio-plugin-struct-multistory`；
   - 默认安装或启动 `struct` 时，多高层特化、`「多高层」` Ribbon 与多高层工具均**不存在**。
3. **打通内置与外部 `struct` profile 的 Addon 叠加**：
   - 扩展 `packages/bio-host/src/user-suites.ts` 与 `examples/bio-demo-web/src/user-suites.ts`：当 `BIO_SUITES_DIR` 中扫描到 `kind: "addon"` 且 `extends` 命中已存在的**内置** base profile（如 `struct`）时，同样使用 `composeBundles`（或按 layer 叠加规则）将 Addon 合并到该 profile 上并记录插件搜索根；
   - 桌面版（bundled-suites / `BIO_SUITES_DIR`）、npm CLI、Headless 服务与源码开发模式统一通过「安装 `@building-in-one/bio-bundle-addon-struct-multistory` 到 `BIO_SUITES_DIR`」启用多高层能力，卸载后立即恢复纯净 `struct`。
4. **未安装时的降级保障**：
   - `bio-plugin-norm-cn` 已在运行时零导入多高层包，并在缺少 `storey.drift-ratio` 时返回带安装引导的显式跳过说明，保持不变；
   - 含楼层编组的既有文档在未安装多高层 Addon 时仍可正常打开、保存与求解（ADR-0017 §五、ADR-0035）。

---

### 2. 解除求解 Worker 对多高层特化的静态强耦合

核查 `packages/bio-struct-analysis/src/validate-document.ts` 可知，`StructWorkbench.check()` 与派生/求解链路只读取 `StructSpecialization` 的纯数据元数据（`id`、`label`、`groupKinds[].{kind, label, attributes}`），**从不调用** `GroupKindSpec.resolve()` 或 `propose()`（ADR-0017 §一§四不变量）。

因此：

1. 在 `examples/bio-demo-web/src/solve-worker-protocol.ts` 定义纯数据校验描述符：
   ```ts
   export interface SerializedGroupKindValidation {
     readonly kind: string
     readonly label: string
     readonly attributes: Readonly<Record<string, ValueSpec>>
   }

   export interface SerializedStructSpecialization {
     readonly id: string
     readonly label: string
     readonly groupKinds?: readonly SerializedGroupKindValidation[]
   }
   ```
   在 `SolveWorkerInput` 中新增可选字段 `specializations?: readonly SerializedStructSpecialization[]`（与 `specializationIds` 并行传递，由主线程从当前运行中的 `ctx.structSpecializations.list()` 实时提取）。
2. 在 `examples/bio-demo-web/src/solve-service.ts`：
   - **删除** `import { MULTISTORY_SPECIALIZATION } from '@building-in-one/bio-plugin-struct-multistory'` 与静态常量 `SOLVE_WORKER_SPECIALIZATIONS`；
   - `createSolveService(options)` 接收 `options.specializations`（缺省为空），将纯数据描述符构造成最小 `StructSpecialization`（`resolve: () => []`）注册进 worker 内的 `StructSpecializationRegistry`；
   - `assertSolveSpecializations` 保持校验「主线程已装配特化 id ⊆ worker 已登记特化 id」的等价性门禁不变。
3. 效果：
   - `examples/bio-demo-web` 与桌面 `resources/server` 彻底摆脱对 `@building-in-one/bio-plugin-struct-multistory` 的运行时依赖；
   - 未来任何通过 npm 安装的官方或第三方特化 Addon，都能在求解 worker / sidecar 中自动获得与主线程完全一致的 `check()` 诊断，无需改动宿主代码。

---

### 3. 非破坏性的「显式编组 → 楼层编组」指定模型

复用 `GroupV7`（`packages/bio-struct-analysis/src/document.ts`）既有字段 `membership?: 'explicit' | 'resolved'`、`jointIds?: readonly number[]` 与 `attributes: Record<string, JsonValue>`，**不升级文档 schema 版本**，**不修改 `bio-struct-analysis` 通用核的楼层零语义边界**（ADR-0033 / ADR-0035）：

1. **显式楼层编组约定（新增，推荐工作流）**：
   - 用户将文档中任意已有显式编组（`membership === 'explicit'`）指定为楼层编组时，**保留其原有 `kind`（如 `selection`）及既有 `attributes.color` 等属性**，在 `group.attributes` 中写入命名空间字段 `storey`：
     ```ts
     export interface StoreyAttribute {
       /** 层底标高（m，有限数值）。 */
       readonly elevation: number
       /** 层高（m，有限数值且 >= 0）。 */
       readonly height: number
       /** 可选塔号（如 "T1"、"主楼"），缺省视为默认单塔。 */
       readonly tower?: string
       /** 可选层序（用于展示排序；缺省按 tower + elevation 升序）。 */
       readonly order?: number
     }
     ```
   - 取消楼层指定仅删除 `attributes.storey`，原有编组名称、成员关系、颜色与施工阶段引用全部无损保留；
   - 未安装多高层 Addon 时，按 ADR-0035 规则，通用校验器对 `explicit` 组**不报 `group-kind-unknown`** 并原样保留 `attributes.storey`。
2. **与既有 `resolved` 楼层编组并存兼容**：
   - `storeyGroups(doc)` 同时识别：
     1. 带有合法或待校验 `attributes.storey` 对象键的 `explicit` 编组；
     2. 既有 `group.kind === 'storey'`（`membership` 省略或 `'resolved'`）的规则楼层编组（`attributes.elevation` / `attributes.height`）。
   - `storeyGeometry(group)` 与 `storeyMembers(doc, group)` 按编组形态分支：
     - `explicit` 楼层编组：几何取自 `attributes.storey`，成员取自该组显式关联的 `members`（`member.groupIds.includes(group.id)`）；
     - `resolved` 楼层编组：保持既有 `attributes.{elevation, height}` 与按最低控制点标高带归属规则完全不变。
3. **节点归属与多塔防串层规则**：
   - **显式楼层编组**：节点集合限定为该编组自身的显式 `jointIds` ∪ 该编组显式 `memberIds` / `linkIds` 的端点 `joints`，再按 `NODE_SNAP_TOLERANCE` 映射到 `AnalysisModel.nodes`：
     - **层顶节点**：该显式节点集合中 `|z - (elevation + height)| <= STOREY_ELEVATION_TOLERANCE` 的节点；
     - **层底节点**：优先取该显式节点集合中 `|z - elevation| <= STOREY_ELEVATION_TOLERANCE` 的节点（包含竖向柱/墙的楼层编组天然同时具备层顶与层底节点）；
     - 若显式编组仅选中了楼面水平构件/楼面节点（缺少层底节点），则在**同一 `tower`** 内按 `elevation` 查找紧邻下一层的层顶节点作为底参照（底层且 `elevation` 处存在固定/支座零位移或同塔底节点时按该底节点）；若仍无底参照则对该层该工况返回显式 `MetricSkip` 并给出可操作提示——**绝不退回全模型扫描，防止多塔同标高互串**。
   - **旧 `resolved` 楼层编组**：保持既有全模型标高带扫描逻辑，保证历史测试与旧文档 100% 行为兼容。
4. **属性校验与自动推算**：
   - 显式指定楼层时，若用户未手填 `elevation` / `height`，由该编组包含的所有 `joint`（含成员端点）的 `z` 坐标自动推算建议值：`elevation = min(z)`，`height = max(z) - min(z)`，允许用户在对话框中确认或覆盖（例如纯楼面编组手填层高）；
   - 当 `attributes.storey` 字段缺失或非法（非有限数 / `height < 0`）时，各指标均返回显式 `MetricSkip` 并说明原因，不静默产出 `0` 或抛异常。

---

### 4. 独立 `「多高层」` Ribbon 标签页与交互、API/AI 能力

照搬 `packages/bio-plugin-struct-drawings/client/index.js` 的客户端自注册模式，新增 `packages/bio-plugin-struct-multistory/client/index.js`（零导入 `bio-ui` / `bio-plugin-struct-workbench`）：

1. **Ribbon 页签注册**：
   - `id: 'multistory'`，标题 `多高层`（双语 i18n：`Multistory`），`order: 96`（排在既有 `91` 体块 / `92` 场地 / `93` 指标 / `95` 日照之后；结构工作台「构件设计」为 `1000`、「绘图」为 `1001`）；
   - 卸载函数完整释放页签、命令与调试句柄（`window.__bioStructMultistory`）。
2. **M1 Ribbon 分组与命令**：
   - **分组 1：`楼层编组`（`multistory-storeys`）**
     - `multistory.assign-storeys`（`指定楼层…`）：打开楼层指定对话框——列出文档全部显式编组（展示名称、成员数/节点数、Z 标高范围、当前是否已指定为楼层），支持勾选/取消指定、批量编辑标高/层高/塔号、一键按 Z 范围推算，提交走可撤销事务；
     - `multistory.propose-storeys`（`自动划层…`）：按当前模型节点 Z 标高聚类生成楼层方案预览（可调整容差/塔号/命名），确认后批量创建**显式**楼层编组（自动写入 `memberIds`、`jointIds` 与 `attributes.storey`），一步可撤销；
     - `multistory.storey-table`（`楼层表`）：按塔号与标高排序展示已指定楼层，支持点击某层在 3D 视口高亮/聚焦或隔离该层成员，以及快速跳转编辑/取消指定。
   - **分组 2：`楼层指标`（`multistory-metrics`）**
     - `multistory.metrics-summary`（`楼层指标表…`）：按工况/组合切换展示逐层指标表（构件数、层高、最大/平均水平位移、**位移比**、**层间位移角**及 `1/θ` 倒数形式、跳过项原因），支持一键导出 CSV。
3. **新增 M1 指标：`storey.displacement-ratio`（层位移比）**：
   - 注册到 `ctx.structMetrics`，与 `storey.member-count`、`storey.drift-ratio` 并列；
   - 口径（三维模型 `dofs >= 3`、静力类收敛工况与有效组合；过滤未收敛/跳支/近临界/弧长法结果，同 `storeyDriftRatios`）：
     - 取该层层顶节点集合，计算节点水平合位移 `u_i = sqrt(uX_i^2 + uY_i^2)`（同时在多高层指标详情接口中返回 X / Y 分向的最大位移、平均位移与分向位移比供表格展示）；
     - 指标主值 `max(u_i) / avg(u_i)`（当 `avg(u_i) <= 1e-12 m` 即无明显水平位移，或层顶节点数 `< 2` 时，返回显式 `MetricSkip` 并说明原因，避免除零或误导性 `1.0`）；
     - 含 RSA 包络组合：由于逐分量 min/max 包络丢失节点间同时性相位，位移比返回显式 `MetricSkip`（说明“包络组合缺乏节点同步相位，位移比需按单向静力或逐振型计算”），不捏造比值。
4. **服务端路由与 AI / Headless 工具（ADR-0016 / ADR-0078）**：
   - 插件或宿主按能力装配暴露只读与写接口（模型锁定时写操作遵守 `422 model-locked` 契约，不绕开可撤销命令栈）：
     - `GET /api/struct/multistory/storeys`：列出当前文档所有楼层编组（含显式与兼容规则组、成员/节点统计、标高/层高/塔号）；
     - `POST /api/struct/multistory/storeys`：批量指定/更新/取消显式编组的 `attributes.storey`，或执行自动划层写入（单事务一步撤销）；
     - `GET /api/struct/multistory/metrics`：返回按塔号、楼层、工况组织的结构化楼层指标详情（含合向与 X/Y 分向位移、位移比、层间位移角及 skipped 列表）；
   - 同步向工具注册表注册对应 AI 工具（如 `struct_list_storeys`、`struct_set_storey_groups`、`struct_propose_storeys`、`struct_storey_metrics`），未安装多高层 Addon 时工具不暴露，安装后在 GUI AI 助手与 Headless `/api/tools` 中均立即可用。

---

### 5. 分期实施路线（M1 / M2）

- **M1（本次目标，完整可安装/可用闭环）**：
  - **批次 1（Addon 拆包与运行时解耦）**：
    - 新建 `packages/bio-bundle-addon-struct-multistory`（`package.json`、`bundle.json`、`src/{index,manifest,profile}.ts`、单测、root `tsconfig.json` & `package.json` typecheck 接入）；
    - 从 `packages/bio-suite-struct` 与 `examples/bio-demo-web/src/profiles.ts` 移除多高层默认装配；
    - `solve-worker-protocol.ts` + `solve-service.ts` 改为传递纯数据 `specializations` 描述符，彻底删除对 `bio-plugin-struct-multistory` 的静态导入；
    - 扩展 `bio-host/src/user-suites.ts` 与 `examples/bio-demo-web/src/user-suites.ts`，支持将 `BIO_SUITES_DIR` 中已安装的 `addon` 叠加到内置 base profile（含端到端测试）；
    - 更新受默认 `struct` profile 变化影响的既有单测，确保全仓 `typecheck`、门禁脚本与单测全绿。
  - **批次 2（显式楼层指定模型、多塔作用域与位移比指标）**：
    - `bio-plugin-struct-multistory` 支持 `attributes.storey`（`elevation`, `height`, `tower?`, `order?`）读写辅助、几何自动推算、显式/规则双形态兼容与多塔节点作用域；
    - 实现并注册 `storey.displacement-ratio` 指标及结构化楼层指标查询服务（含 X/Y 分向详情与 CSV 序列化）；
    - 补齐单元测试（单塔、多塔同标高、纯楼面编组、非法属性、未收敛/包络跳过、未安装降级）。
  - **批次 3（独立「多高层」Ribbon、对话框、服务端路由与 AI 工具）**：
    - 新增 `packages/bio-plugin-struct-multistory/client/{index,i18n,storeys-dialog,metrics-dialog}.js`；
    - 接入 HTTP 路由、撤销历史标签、3D 视口楼层高亮与 AI 工具；
    - 补齐客户端单测、HTTP 契约测试与 Headless/OpenAPI 校验。
- **M2（深化力学指标，后续迭代）**：
  - 新增 `storey.shear`（层剪力）、`storey.overturning-moment`（层倾覆弯矩）、`storey.shear-weight-ratio`（剪重比）、`storey.stiffness-ratio`（层侧向刚度比）；
  - 竖向构件（柱/墙/撑）截面切割与端部内力坐标汇总口径细化，以及分塔汇总报表与 `bio-plugin-norm-cn` 规范条文联动。

---

## 理由

1. **严格守住通用核零语义与按需分发边界**：默认 `struct` 套件与 `bio-server` 不再携带多高层代码，符合 ADR-0017 / ADR-0033 / ADR-0071 的初衷；需要多高层的用户只需安装官方 Addon 即可获得完整 Ribbon、指标与 AI 工具。
2. **用纯数据描述符解耦求解 worker 是一劳永逸的架构改进**：相比在 worker 里动态 `import()` 外部插件代码，只传递 `ValueSpec` 校验元数据更安全（worker 不执行任意外部插件逻辑）、启动更快，且覆盖未来所有特化插件。
3. **在 `explicit` 编组上写入 `attributes.storey` 是最小阻力、零迁移方案**：无需改文档 schema、无需改通用编组存储，且用户已建好的选择组/施工段编组可以直接复用为楼层编组，卸载插件后文档零告警、零数据丢失。

---

## 被否方案

1. **直接把显式编组的 `kind` 改为 `'storey'`**：
   - 被否理由：会覆盖编组原有 `kind`（破坏施工阶段、选择集等既有语义）；取消楼层指定时无法无损恢复原 `kind`；且未安装多高层 Addon 时容易与规则 `storey` 组产生语义混淆。
2. **保留多高层在默认 `struct` 套件中，仅通过设置开关隐藏 Ribbon**：
   - 被否理由：违背「默认不安装、用户手动从 npm 安装」的分发原则，也无法剥离服务端静态依赖与包体积。
3. **作为纯用户插件（`BIO_PLUGINS_DIR`）分发而非官方 Addon Bundle**：
   - 被否理由：无法利用 `extends: { bundle: "struct", range: "^0.1.0" }` 声明与 `struct` 套件的版本兼容范围，也无法在设置页「套件/扩展商店」（`suites.json`）里按 `struct` 专属扩展呈现和统一管理（会污染非结构套件如 `cad` / `bim` / `arch-scheme`）。
4. **M1 一次性交付剪力、倾覆弯矩、剪重比与刚度比**：
   - 被否理由：层剪力与侧向刚度比涉及竖向构件筛选、倾斜支撑/墙壳面内力积分、重力荷载代表值（剪重比）及楼层质心刚心定义，口径评审与对拍工作量独立；拆成 M1/M2 可让用户尽早验证 Addon 安装体验、Ribbon 工作流与位移指标闭环。

---

## 后果与风险

- **既有测试与文档预期更新**：`examples/bio-demo-web` 中多处历史测试（如 `profile-assembly.test.ts`、`profile-switch.test.ts`、`solve-worker.test.ts`、`document-api.test.ts`）假定默认 `struct` profile 自带 `bio-plugin-struct-multistory`，批次 1 需将其拆分为「默认 `struct` 不含多高层」与「叠加 `struct-multistory` Addon 后具备多高层能力」两类断言。
- **npm 发包与目录同步**：用户通过 npm 实际安装前，需完成 `@building-in-one/bio-plugin-struct-multistory` 与 `@building-in-one/bio-bundle-addon-struct-multistory` 的 npm 发布，并在 `bio-site` 仓库的 `public/suites.json` 补充官方条目（本地与 CI 可通过 workspace / `BIO_SUITES_DIR` 完整验证）。
- **版本兼容**：Addon 的 `extends.range` 与 `engines.bio` 需随主仓发布脚本同步维护。

---

## 关联

- [ADR-0015](0015-client-side-plugins.md) 客户端插件——界面也归插件
- [ADR-0016](0016-llm-as-caller.md) LLM 是一等调用方
- [ADR-0017](0017-struct-core-and-specializations.md) 通用结构核心与特化插件
- [ADR-0018](0018-norm-checks-as-plugins.md) 规范验算是一类可插拔插件
- [ADR-0033](0033-generic-groups-vs-specialization-axes.md) 通用编组与特化组织轴分离
- [ADR-0034](0034-solve-worker.md) 求解放进 worker 线程
- [ADR-0035](0035-generic-explicit-groups.md) 通用显式编组
- [ADR-0064](0064-arch-scheme-sunlight-analysis.md) 建筑方案日照分析插件（Addon + 独立 Ribbon 范例）
- [ADR-0071](0071-modular-suite-installation-and-dynamic-profiles.md) 底座与专业套件按需拆分安装及动态 Profile 注册
- [ADR-0078](0078-headless-ai-api-and-skills.md) 无头（Headless）服务端模式
