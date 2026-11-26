# 术语迁移可执行清单

> **状态**：**P1 已完成（2026-11-26）**；**P3 已完成（2026-11-26，脚本/夹具/响应字段契约迁移）**；P2 进行中（独立分支）；P4–P6 待启动。对应 [ADR-0028](adr/0028-member-dimension-terminology.md)（状态：**实施中（P1 已完成）**）。
>
> **2026-11-26 用户裁决**：立即实施 P1，并修正了 ADR 旧方案中的若干分叉（见 ADR-0028「P1 实施修正」）：不新增 `frame.behavior`、不回填角色、`brace/truss` 自动迁移为 `frame` + 两端 `ry`+`rz` 释放、`surface.behavior` 增加 `none`、删除模型级 `segmentsPerMember`（构件细分将来是构件级设置）。**P2 起仍需用户重新裁决后再启动。**
>
> P1 的实际交付与验收数字见 ADR-0028 的同名小节；本文件下方 §2 的旧计划保留为历史记录。

---

## 0. 开工前（每阶段都重做一次）

```bash
cd /home/zhuoju36/software-automation/bio-wt/terms
git status --short                 # 必须干净
git branch --show-current           # feat-terminology
git log --oneline -1                # 记录基线
pnpm install --offline             # 约 10 秒；确认 node_modules 完整
./node_modules/.bin/tsc -b          # 开工前必须绿
```

**硬约束（全阶段）**

1. 只改 ADR-0028 允许的层；**P1 不许顺手改 UI，P2 不许顺手改演示**；
2. 不改 `docs/adr/` 历史 ADR、不改 `docs/ui-mockups/real/*.mjs` 历史验收脚本（P3 单独处理）；
3. 不改 schema 之外的"临时兼容层"：**不保留旧 kind 别名**（留着就会被继续调用）；
4. 每阶段一次提交（中文），提交信息引用 ADR-0028；
5. 任一阶段结束时 `tsc -b` 必须绿；**禁止"测试全红先提交，后面再修"**。

**全阶段验证入口**

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
node --test examples/bio-demo-web/src/*.test.ts
node scripts/check-joint-node-wording.mjs
```

---

## 1. 依赖顺序（为什么不能一次改完）

```text
P1（schema/迁移/派生/角色最小实现/规范插件切换）
 │
 ├─▶ P2（UI/词条）        ← 依赖 P1 的类型，否则 UI 没有新 kind 可显示
 │     │
 │     └─▶ P3（演示/测试夹具/验收脚本） ← 依赖 P2 的文案与命令标题
 │
 ├─▶ P4（面 plate/membrane）← 独立于 UI；依赖 femrs 内核（跨仓）
 └─▶ P5（体块）            ← 独立于 UI；依赖 femrs 内核 + 文档几何决策
       │
       └─▶ P6（多高层特化：角色 UI/生成器/提取器/只受轴力）
```

**关键依赖（不按它会出隐性错误）**

1. **P1 必须同批落"角色元数据"与 `norm-cn` 切换**：只改 `kind` 不改规范插件，`strength-checks.ts:127` 的 `membersOfKind(doc,'beam')` 永远返回空——抗弯验算从"算"变成"静默跳过"，违反 AGENTS §7。
2. **迁移函数必须在两个加载入口同批接**（演示 `document.ts:63` + 工作台 `open` 前），不允许"校验器认 v4、加载器不迁移"的中间态。
3. **P3 在 P2 之后**：验收脚本按 UI 文案/命令 id 断言；P2 改标题但暂不改 id，P3 再一起改。
4. **P4/P5 不要抢在 P1 前**：新单元类型（plate/membrane/hex8）需要新的 `MemberKind`/行为字段才能被派生选中。

---

## 2. P1 —— schema + 迁移 + 派生 fail-closed（待启动）

### 2.1 文件与顺序

| 序 | 文件 | 动作 |
|---|---|---|
| 1 | `packages/bio-struct-analysis/src/document.ts` | `FORMAT_VERSION=5`；`MEMBER_KINDS=['frame','surface','solid']`；`SURFACE_BEHAVIORS`；`SURFACE_KINDS`/`isSurfaceKind`；`DocumentMember.surface`；`DocumentMember.specializations`（角色）；字段注释 |
| 2 | `packages/bio-struct-analysis/src/migrate-document.ts`（新） | `READABLE_FORMAT_VERSIONS`、`migrateProjectDocument()`、映射表、汇总 warning、拒绝策略 |
| 3 | `packages/bio-struct-analysis/src/validate-document.ts` | 版本门接受 4/5；kind 值集合；`surface.behavior` 适用性；`load-only` 互斥；`taper/beta/offsets/plasticHinge` 只对 frame；corners 只对 surface |
| 4 | `packages/bio-struct-analysis/src/index.ts` | 导出迁移函数与新常量 |
| 5 | `packages/bio-struct-model/src/derive.ts` | `elementTypeFor` 3 分支 + `plate/membrane/solid` fail-closed；`propsFor` 用 `isSurfaceKind`；`taper`/塑性铰/导荷候选改 frame；`isSupportedByDefaultRules`；**fingerprint 保持 `default/v28`** |
| 6 | `packages/bio-struct-model/src/generate-frame.ts` | 输出 kind 改 `frame/surface`（选项名与梁柱语义 P6 再迁） |
| 7 | `packages/bio-plugin-norm-cn/src/{strength-checks,capacity-proposals}.ts` | `membersOfKind(doc,'beam')` → 角色查询；缺角色 `skipped` + 原因；`HINGE_MEMBER_KINDS` → 角色 |
| 8 | `examples/bio-demo-web/src/{document.ts,struct-open.ts}` | 接 `migrateProjectDocument`；`migratedFrom` 响应位 |
| 9 | `packages/bio-plugin-struct-workbench/src/workbench.ts` | 打开前迁移（`open` 校验之前） |
| 10 | `packages/bio-struct-solver-femrs/src/link-regression.integration.test.ts:88` | 硬编码 `formatVersion:4` → `FORMAT_VERSION`（或显式作为 v4 迁移用例） |
| 11 | `examples/bio-demo-web/src/model.ts`（5 算例）与各包测试夹具 | **只做 kind 字面量机械替换**（`beam/column→frame`、`wall/slab→surface`）；不改断言与文案——不改的话 P1 自己就通不过校验/测试 |
| 12 | `packages/bio-struct-model/src/{derive,generate-frame}.test.ts`、`bio-struct-analysis/src/{validate-document,document}.test.ts` 等 | 同上：先让测试能构造出新文档；断言语义在 P3 再收紧 |

> **为什么 11/12 在 P1**：`MemberKind` 是编译期联合类型，且运行期校验会把旧 kind 当未知值。任何"构造文档"的代码不改就无法通过 P1；这与"P3 才动演示/测试"的分阶段设想冲突，必须在排期时按"P1 = schema + 所有文档生产者，P3 = 断言/文案/验收脚本"重新理解。

### 2.2 迁移映射（照抄，别即兴）

| 旧 kind | 新 kind | 附加 | 迁移行为 |
|---|---|---|---|
| `beam` | `frame` | `specializations.multistory.role='beam'`（若启用角色） | 自动，无 warning 刷屏 |
| `column` | `frame` | 角色 `column` | 自动 |
| `wall` | `surface` | `behavior` 保留（`load-only` 原样） | 自动 |
| `slab` | `surface` | 同上；角色 `slab` | 自动 |
| `foundation` | `solid` | — | 自动 + warning：派生仍 fail-closed |
| `brace` | `frame` | **不自动** | 抛 `member-kind-migration-unsupported` |
| `truss` | `frame` | **不自动** | 同上 |
| 未知 | 原样 | — | 交给 `member-kind-unknown` |

> `brace/truss` 的最终去留取决于开放问题 1（`frame.behavior`）。若用户选 `frame.behavior`，迁移改为 `frame + behavior:'truss'`，派生继续 fail-closed。
>
> **角色回填**：若启用 `member.specializations`，迁移必须把原 `beam/column/wall/slab` 写成 `multistory.role`，并在文档未声明时把 `'multistory'` 加入 `doc.specializations`（附 warning）；否则信息一旦丢失，规范验算与多高层指标都无法恢复。未安装该特化时按 ADR-0017 §五显式提示缺插件（可只读打开）。

### 2.3 验收命令

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-plugin-norm-cn/src/*.test.ts
node --test examples/bio-demo-web/src/*.test.ts

# 旧字面量只允许出现在迁移映射/测试/白名单
git grep -n -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages/*/src examples/bio-demo-web/src \
  | grep -v -E "migrate-document|\.test\.|/test/|fixtures"
# 期望：只余 generate-frame 的选项名（P6 迁）或 0 行

# 物理不变（新增测试）
node --test packages/bio-struct-analysis/src/migrate-document.test.ts
```

**必须新增的测试（缺一条不算完成）**

- [ ] v4 文档（beam/column/wall/slab）→ v5，kind 规范化、`load-only` 保留、过校验；
- [ ] v4 含 `brace/truss` → 抛 `member-kind-migration-unsupported`（或按开放问题 1 的方案）；
- [ ] v4 含 `foundation` → `solid` + warning，派生 `solid-not-implemented`；
- [ ] 未知 kind 原样保留，校验器报 `member-kind-unknown`；
- [ ] `hashAnalysisModel(derive(v4)) === hashAnalysisModel(derive(v5))`（四类基础构件）；
- [ ] v6 被 `format-version-unsupported` 拒绝；v5 再迁移幂等；
- [ ] 迁移后 JSON 不含旧 kind 字符串。

### 2.4 回滚点

- 一笔提交；失败回滚整笔（`git reset --hard` 到基线），不要在中间态上打补丁。
- 回滚后 `pnpm install --offline` 不需要（未加依赖）。

---

## 3. P2 —— UI / 词条（待启动）

### 3.1 文件与顺序

| 序 | 文件 | 动作 |
|---|---|---|
| 1 | `packages/bio-plugin-struct-workbench/client/labels.js` | `MEMBER_KIND_LABELS` 7→3；`isShellKind`→`isSurfaceKind`；`memberLabel` 适配面行为后缀 |
| 2 | `.../properties.js` | 删除重复的 `MEMBER_KIND_LABELS`/`SHELL_MEMBER_KINDS`，从 `labels.js` 导入；类型行 + 面行为行；`:761` 壳判定 |
| 3 | `.../tables.js` | 类型列（`:555/622`），面行为后缀；`:311` 壳判定 |
| 4 | `.../model-tree.js` | 分组 `members/slabs` → `frames/surfaces/solids`；`:309` 拆组 |
| 5 | `.../load-editor-dialog.js` | 线荷载 frame / 面荷载 surface；错误文案 |
| 6 | `.../case-dialog.js` | 构件标签 |
| 7 | `packages/bio-plugin-struct/client/model-commands.js` | 命令标题「构件」→「框架」；**id 暂不改** |
| 8 | `.../viewport.js` | 类型下拉只留「框架」；默认不再猜柱；`:1156` 壳判定；`:1200-1205/1639` 配色按维度；删除 shell 文案 |
| 9 | `.../loads.js`、`selection-actions.js`、`wire.js`、`scene.js` | surface 集合、按维度线型与三色调色板 |
| 10 | `packages/bio-plugin-struct/client/messages.js`、`.../workbench/client/messages.js` | 新键 + 删旧键（§6.2 清单） |
| 11 | `examples/bio-demo-web/public/ribbon-skeleton.js` | 演示骨架占位命令的板/墙文案（6 条） |
| 12 | `scripts/check-term-dimension-wording.mjs`（新）+ `package.json` | 新增维度 lint 并接入 `lint:wording` |

### 3.2 验收命令

```bash
node --test packages/bio-plugin-struct/client/*.test.js
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
node scripts/check-joint-node-wording.mjs
node scripts/check-term-dimension-wording.mjs --self-test
node scripts/check-term-dimension-wording.mjs
./node_modules/.bin/tsc --noEmit -p packages/bio-plugin-struct-workbench/tsconfig.test.json
```

**人工检查（截图/手动打开）**

- [ ] 模型树只有「框架 / 面 / 体块」三个构件组；
- [ ] 构件表类型列不出现梁/柱/板/墙；面显示"面（板）/面（膜）/面（虚面）"；
- [ ] 属性面板：类型=面时出现"面行为"行；
- [ ] 建模对话框不存在梁/柱二选一；删除菜单是"删除面"；
- [ ] 切 en-US 不出现 `Beam/Column/Slab/Wall` 作为构件类型名。

### 3.3 陷阱

- `properties.js` 与 `labels.js` 有**两份** `MEMBER_KIND_LABELS`——先合并再改，改两份必漂移；
- 命令 id `struct.model.member` 在 `docs/ui-mockups/real/p54/p60/p62-*` 里被断言——**P2 不改 id**，P3 改；
- 表头 `columns`、CSS `flex-direction: column`、`面板` 会被粗筛误伤，lint 必须白名单 + 理由；
- `workbench.generate.*` 生成器词条**本阶段保留**（P6 随迁），但生成器对话框标题加「多高层 · 生成框架」；
- 删除 `struct.viewport.delete-shell-*` 时同步改 `viewport.js` 的调用点，否则运行时 `t()` 返回 key。

---

## 4. P3 —— 演示 / 测试夹具的断言与验收脚本（**已完成 2026-11-26**）

> **注意**：`MemberKind` 是编译期联合类型，P1 必须先把**构造文档的 kind 字面量**机械替换掉，否则 P1 自己就编译/校验不过（见 ADR-0028 §八 P1"编译期现实"）。因此 P3 剩下的是**断言、统计口径、验收脚本与演示文案**，不是"所有夹具都在 P3 才动"。

### 4.1 文件与顺序

1. 测试断言/测试名里的旧 kind（`assert.throws(/beam/)`、`membersOfKind('beam')` 等）改为新语义；
2. 演示的**统计与配色**：`bench.ts`（`:556-557/657`）、`server.ts:972-973`、`struct-edit.ts` 的 `DRAWABLE_MEMBER_KINDS` 与文案；
3. 演示 workspace 的名称/描述里"全部用 beam"的解释（`model.ts:748/856`）改为"用 frame（frame3d）"；
4. `docs/ui-mockups/real/*.mjs` 的验收脚本（命令 id + 文案断言）。

**规模**：68 个测试文件 / 375 处引号字面量（其中 P1 已做构造字面量，P3 处理断言/名称）；演示 4 个生产文件 / 46 处。建议**按包分批**执行（每包一次 `tsc -b` + 该包测试）。

### 4.2 验收命令

```bash
./node_modules/.bin/tsc -b
node --test packages/*/src/*.test.ts
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
node --test examples/bio-demo-web/src/*.test.ts
node scripts/check-joint-node-wording.mjs
node scripts/check-term-dimension-wording.mjs

# 字面量清零（迁移/映射/测试白名单除外）
git grep -n -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages examples
# 期望：0 行（或仅 migrate-document.ts 的映射表 + 专门的白名单测试）
```

> **P3 实际交付**：见 [`docs/ui-mockups/real/P3-terms-migration.md`](ui-mockups/real/P3-terms-migration.md)。
> 迁移 9 个验收脚本（p48/p49/p50 v5 + frame/surface、p70-table-bench、p77 v5、
> p75/p78/p79/p80 去分组文案依赖）；演示夹具只改名称/描述；`/api/draft/extract`
> 响应 `beams/columns→frames` 为破坏性变更。验收：p75 32/32、p77 46/46、p78 24/24、
> p79 48/48、p80 33/33、p81 60/60；p48/p49/p50 迁移段通过、后续步骤撞旧 UI。
> 历史脚本（p36–p67 等）标为存档，P2 后待重截清单在同文件 §6。

**人工检查**

- [ ] 5 个 workspace 都能打开/求解：门式刚架、悬臂梁、四边简支方板、两层框架（三阶段）、大跨度网架；
- [ ] 网架仍按 `frame`（`frame3d`）建模，描述里明确"不是只受轴力的桁架"；
- [ ] 性能基准（9800 构件）数值只允许因测量波动变化，不因改名变化；结果哈希与 P1 迁移前的等价模型一致。

---

## 5. P4 —— 面的 plate / membrane（待启动，跨仓）

**前置**：femrs 内核提供纯板选项或定向膜单元；本仓先不改 `FEMRS_SUPPORTED_TYPES` 之外的东西。

| 步 | 仓 | 动作 |
|---|---|---|
| 1 | femrs | 纯板（Shell4 关膜）或定向膜单元 + 测试 |
| 2 | bio | `element-types.ts` 新类型/行为声明；`FEMRS_SUPPORTED_TYPES`；`addShell*` 接线 |
| 3 | bio | `derive.ts` 映射 `surface.behavior`；`props` 带行为；面荷载分量按行为限制 |
| 4 | bio | fail-closed 文案删除，改为能力检测；`DEFAULT_RULES.fingerprint` 升版 |
| 5 | bio | 结果/端力口径、计算书字段 |

**验收**

```bash
# femrs
cargo test -p fem-core
# bio
./node_modules/.bin/tsc -b
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts
```

- 悬臂板挠度解析解（<1e-9）；单轴膜 `σ=P/(t·w)`；
- 倾斜面与整体旋转 45° 等价模型位移一致（必须，抓"没转向"）；
- `plate` 上面内牵引、`membrane` 上法向压力 → 显式拒绝；
- 旧结果因 `inputHash` 变化过期（不得复用）。

---

## 6. P5 —— 体块（待启动，跨仓 + 文档几何决策）

**前置决策**（需写进 ADR-0028 修订或新 ADR）：

- 体块几何字段：`vertices`（hex8 8 点 / tet4 4 点）与点序；
- 纯体块 `dofs=3`；框架+体块混合**显式失败**（`AnalysisModel.dofs` 全模型统一，见 `model.ts:957`）；
- 应力输出：内核 `Element` trait 无应力恢复接口，若不做则显式标注"体块不出应力"。

**验收**

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts
```

- 立方体单轴位移 `u=P·L/(E·A)`（hex8 <1e-9）；
- 纯体块模型不报奇异；混合模型报 `solid-frame-mix-not-supported`；
- 缺几何 → 文档层 `solid-geometry-missing`（error）。

---

## 7. P6 —— 多高层特化（待启动）

| 步 | 动作 |
|---|---|
| 1 | `role` 元数据：编辑/显示（梁/柱/支撑/墙/板），校验声明过的特化 id |
| 2 | `bio-plugin-struct-multistory`：角色指标（层间位移角按柱/墙）、角色推断建议（几何） |
| 3 | `generate-frame` 与 `bio-struct-from-draft` 的梁/柱/板规则迁入多高层插件 |
| 4 | 只受轴力构件表达（取决于开放问题 1：`frame.behavior` 或 `role=brace` + 单元行为） |
| 5 | 中文梁/柱/支撑/墙/板词条从通用目录迁入特化目录 |
| 6 | `norm-cn` 最终确认按角色取对象（P1 已切，P6 补 UI 与文档） |

**验收**

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-plugin-struct-multistory/src/*.test.ts
node --test packages/bio-plugin-norm-cn/src/*.test.ts
node --test examples/bio-demo-web/src/*.test.ts
node scripts/check-term-dimension-wording.mjs
```

- 通用目录 i18n 无梁/柱/支撑/墙/板；
- 多高层算例的楼层指标与迁移前一致；
- 缺角色时规范验算 `skipped` + 可操作原因。

---

## 8. 每笔提交前的自检表

- [ ] 只改了本阶段允许的文件（`git status` 逐项核对）；
- [ ] `./node_modules/.bin/tsc -b` 绿；
- [ ] 本阶段验收命令实跑过（贴输出，不写"通过"）；
- [ ] 新增/修改的错误消息可操作（说清"哪根构件、为什么、怎么改"）；
- [ ] 没有为了过测试放宽容/跳过断言/留 `TODO` 无阻塞原因；
- [ ] 测试夹具改的是**输入**，不是把断言改成永远真；
- [ ] 提交信息中文、引用 ADR-0028、说明本阶段验收命令；
- [ ] 没有提交 `node_modules` / `dist` / `target`。

## 9. 明确禁止

- ❌ 一次把所有阶段改完再跑测试；
- ❌ 保留旧 kind 作为运行时兼容输入（迁移函数是唯一入口）；
- ❌ 在通用层新增"梁/柱/支撑/墙/板"的任何别名、词条或分支；
- ❌ 把 `brace/truss` 直接迁成 `frame` 后不处理"只受轴力"（会静默按梁算）；
- ❌ `plate`/`membrane` 直接映射到全局 XY 的 `quad4/tri3`（倾斜面会静默错）；
- ❌ 改历史 ADR / 验收日志来"让 grep 变干净"；
- ❌ 在 P1 尚未完成时启动 P2/P3（类型没落地，改了会反复返工）。
