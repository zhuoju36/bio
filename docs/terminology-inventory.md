# 术语体系现状清单（梁 / 柱 / 支撑 / 墙 / 板 → 框架 / 面 / 体块）

> **状态**：待办参考（2026-11-25）。对应 [ADR-0028](adr/0028-member-dimension-terminology.md)，该 ADR 状态为**提议（暂缓实施）**：概念已记录，实施延后，当前优先大型结构前端性能优化。
>
> 本文所有数字都是 2026-11-25 在本 worktree（`feat-terminology`，基线 `bd7e532`）实际运行的 grep 结果。命令附在 §8，可逐条复现。**未估、未编造代码位置。**

---

## 1. 口径说明（先读这一节）

术语出现分三类，**混在一起报会误导**：

| 类别 | 定义 | 能否当工作量 | 本文位置 |
|---|---|---|---|
| **A. kind 关键位置** | `kind` 的比较/赋值、`MEMBER_KIND_LABELS` 等映射表的键、`'beam'` 等引号字面量、`MEMBER_KINDS` / `isShellMemberKind` 等常量与判定函数 | ✅ 可以：这些行**必须**逐行处理 | §3 |
| **B. 词形粗筛** | 英文单词 `beam/column/brace/wall/slab/foundation/truss`，中文"梁/柱/支撑/墙/板/桁架/基础" | ❌ 不可：含大量同形词（`table column`、CSS `flex-direction: column`、UI `面板`、`模板`、"基础服务"） | §5 |
| **C. 用户可见词条** | i18n 目录里 zh-CN 值含构件用词的键 | ✅ 可以：按 key 逐条改 | §6 |

**B 类只用于"找文件"，不能当"术语出现了 1562 次"来引用**。A + C 才是真实工作量。

---

## 2. 结论摘要

| 指标 | 数字 |
|---|---|
| `kind` 关键位置（生产代码，含注释行） | **170 行 / 25 个文件 / 204 处** |
| `'beam'`…`'truss'` 引号字面量（全仓 packages+examples） | **500 处**（生产 **125** 处 / 20 文件；测试 **375** 处 / 68 文件） |
| zh-CN i18n 键（值含梁/柱/墙/板/支撑/桁架/基础，粗筛） | **41 条**（struct 11 / workbench 24 / 演示骨架 6）；其中 2 条是「面板」同形词，与构件无关 |
| 含 `formatVersion` 的夹具文件 | **59 个**（45 个文件 / 51 处用 `FORMAT_VERSION`；18 处硬编码数字：2×4、1×2、9×3、2×1、4×99） |
| 演示算例（workspace） | **5 个**：门式刚架 / 悬臂梁 / 四边简支方板 / 两层框架（三阶段）/ 大跨度网架 |
| 权威文档需同步 | `docs/terminology.md`、`docs/struct-model-layers.md`、`docs/struct-data-inventory.md`、`docs/struct-plugins.md`（历史 ADR 与验收日志不改） |
| 已存在的术语 lint | `scripts/check-joint-node-wording.mjs`（只查"结点/节点"），建议扩展出维度用词检查（§7） |

---

## 3. A 类：kind 关键位置（按层）

### 3.1 汇总表

| 层 | 生产文件 | 生产行数 | 生产出现 | 测试文件 | 测试行数 | 测试出现 |
|---|---|---|---|---|---|---|
| 契约与校验 `bio-struct-analysis` | 2 | 23 | 27 | 5 | 20 | 20 |
| 派生 `bio-struct-model` | 2 | 22 | 28 | 10 | 132 | 134 |
| 适配层 `bio-struct-solver-femrs` | 0 | 0 | 0 | 9 | 22 | 22 |
| 结构工具插件 `struct-tools` | 0 | 0 | 0 | 2 | 10 | 10 |
| 多高层插件 `multistory` | 1 | 1 | 1 | 3 | 43 | 43 |
| 规范插件 `norm-cn` | 2 | 6 | 9 | 8 | 21 | 21 |
| 图纸提取 `from-draft` | 1 | 7 | 7 | 2 | 9 | 9 |
| 库插件 `library-cn` | 0 | 0 | 0 | 1 | 3 | 3 |
| 结构插件 UI `bio-plugin-struct/client` | 6 | 20 | 29 | 8 | 26 | 27 |
| 工作台 UI `bio-plugin-struct-workbench/client` | 6 | 40 | 46 | 14 | 57 | 61 |
| 演示 `examples/bio-demo-web` | 5 | 51 | 57 | 7 | 28 | 28 |
| **合计** | **25** | **170** | **204** | **69** | **371** | **378** |

> 测试合计（69 文件 / 371 行）与 §2 的 68 文件 / 375 处不完全对齐，是因为"kind 关键位置"按行计、引号字面量按处计；两个口径互不替代，文档里各用各的。

### 3.2 代表性文件（生产侧）

| 文件 | kind 关键位置行数 | 说明 |
|---|---|---|
| `bio-struct-model/src/derive.test.ts` | 94（测试） | 最大的单文件；派生映射测试 |
| `bio-plugin-struct-multistory/src/storey.test.ts` | 36（测试） | 楼层归属夹具 |
| `examples/bio-demo-web/src/model.ts` | 30 | 5 个算例的构件模板 |
| `bio-plugin-struct-workbench/client/properties.js` | 14 | 两份 `MEMBER_KIND_LABELS` 之一 + 壳判定 |
| `bio-struct-model/src/derive.ts` | 12 | 默认派生 7 分支、taper/塑性铰/导荷适用性 |
| `bio-struct-analysis/src/document.ts` | 12 | `MEMBER_KINDS`、`SHELL_MEMBER_KINDS`、字段 |
| `bio-plugin-struct/client/viewport.js` | 12 | 绘制对话框类型下拉、默认猜柱、配色、删除 shell |
| `bio-struct-analysis/src/validate-document.ts` | 11 | 未知 kind、load-only/taper 适用性、壳校验四处 |
| `bio-plugin-struct-workbench/client/labels.js` | 11 | `MEMBER_KIND_LABELS` + `isShellKind` |
| `bio-struct-model/src/generate-frame.ts` | 10 | 规则框架生成器（`column/beam/slab` 输出） |
| `examples/bio-demo-web/src/struct-edit.ts` | 10 | `DRAWABLE_MEMBER_KINDS` |
| `bio-struct-from-draft/src/extract.ts` | 7 | `beams/columns` 提取规则与输出 |
| `bio-plugin-struct-workbench/client/load-editor-dialog.js` | 6 | 线荷载/面荷载适用性 |
| `bio-plugin-struct-workbench/client/tables.js` | 5 | 构件表类型列与 `isShellKind` |
| `bio-plugin-norm-cn/src/strength-checks.ts` | 4 | `membersOfKind(doc,'beam')` + 塑性铰梁柱判断 |
| `bio-plugin-struct/client/wire.js` | 3 | 按柱/梁分线型 |
| `bio-plugin-struct-workbench/client/model-tree.js` | 2 | `isShellKind` 拆分构件/板组 |
| `bio-plugin-struct/client/scene.js` | 2 | palette 的 `column`/`beam` 材质 |
| `bio-plugin-norm-cn/src/capacity-proposals.ts` | 2 | `HINGE_MEMBER_KINDS` |
| `bio-plugin-struct-multistory/src/storey.ts` | 1 | `kind === 'foundation'` 跳过楼层 |

**适配层是 0**：`bio-struct-solver-femrs` 从不提构件 kind（只认 IR 单元类型）。这是好消息——P1 不需要动适配层；P4/P5 才按"新增单元类型"的方式接。

---

## 4. 引号字面量：`'beam'`…`'truss'`（生产 / 测试）

| 层 | 生产文件 | 生产行 | 生产处 | 测试文件 | 测试行 | 测试处 |
|---|---|---|---|---|---|---|
| 契约与校验 | 2 | 10 | 13 | 5 | 20 | 20 |
| 派生 | 2 | 18 | 23 | 10 | 132 | 134 |
| 适配层 | 0 | 0 | 0 | 9 | 22 | 22 |
| 结构工具插件 | 0 | 0 | 0 | 2 | 10 | 10 |
| 多高层插件 | 1 | 1 | 1 | 3 | 43 | 43 |
| 规范插件 | 2 | 4 | 6 | 8 | 19 | 19 |
| 图纸提取 | 1 | 7 | 7 | 2 | 9 | 9 |
| 库插件 | 0 | 0 | 0 | 1 | 3 | 3 |
| 结构插件 UI | 5 | 16 | 22 | 8 | 26 | 27 |
| 工作台 UI | 3 | 3 | 7 | 14 | 57 | 61 |
| 演示 | 4 | 41 | 46 | 6 | 27 | 27 |
| **合计** | **20** | **100** | **125** | **67** | **365** | **375** |

注意：`properties.js` / `labels.js` 的标签映射用**未加引号的对象键**（`beam: 'workbench.beam'`），不计入引号字面量，但计入 §3 的 kind 关键位置。P3 的"字面量清零"验收要同时用两条 grep。

**测试字面量集中区**（改夹具时的热点）：

```bash
git grep -c -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages examples | sort -t: -k2 -rn | head
# derive.test.ts 94 / storey.test.ts 36 / examples model.ts 30 / struct-edit.test.ts 19
# femrs-stages.integration.test.ts 18 / validate-document.test.ts 12 / viewport.js 12 / generate-frame.ts 10 …
```

---

## 5. B 类：词形粗筛（上限，只用于找文件）

### 5.1 英文词形

```bash
git grep -n -E "\b(beams?|columns?|braces?|walls?|slabs?|foundations?|truss(es)?)\b" -- <layer>
```

| 层 | 文件 | 行 | 出现（上限） |
|---|---|---|---|
| 契约与校验 | 11 | 65 | 81 |
| 派生 | 13 | 256 | 299 |
| 适配层 | 12 | 46 | 47 |
| 结构工具插件 | 3 | 12 | 12 |
| 多高层插件 | 4 | 45 | 45 |
| 规范插件 | 10 | 54 | 58 |
| 图纸提取 | 3 | 50 | 64 |
| 结构插件 UI | 18 | 98 | 136 |
| 工作台 UI | 33 | 299 | 371 |
| 演示 | 19 | 140 | 164 |
| 文档 | 43 | 228 | 282 |
| **合计** | **170** | **1296** | **1562** |

**不要直接引用 1562**：`tables.js` 里的 `columns`（表格列）、`generate-dialog.js` 里的 CSS `flex-direction: column`、SVG `column` 都把计数抬高。P2 改 UI 时应按 §3 的 25 个生产文件走，不要按 170 个文件走。

### 5.2 中文词形

```bash
git grep -o "梁" -- packages examples docs | wc -l    # 同类命令逐词执行
```

| 词 | 文件 | 出现（上限） | 主要同形噪声 |
|---|---|---|---|
| 梁 | 248 | 1577 | 梁单元（合法，分析侧）；"挑梁/梁柱" |
| 柱 | 172 | 1082 | 柱状图、柱脚 |
| 支撑 | 14 | 30 | 「支撑起」动词用法 |
| 墙 | 112 | 554 | 防火墙（软件）、墙钟（wall clock） |
| 板 | 355 | 2514 | **面板、模板、平板、板卡**（UI/文档噪声最大） |
| 桁架 | 28 | 85 | 少 |
| 基础 | 45 | 103 | **"基础服务/基础专业/基础知识"**（绝大多数不是基础构件） |

结论：**中文计数只能用于判断"哪里最密"，不能当术语数**。真正要改的中文用户可见文本按 §6 的 41 条 i18n 键 + §7 的文档行范围。

### 5.3 特别标注：梁 / 柱 / 支撑 / 墙 / 板 在通用层的出现位置

> 用户要求收敛的五个词。按"通用层（P1/P2 必须处理）"与"特化层（保留）"分列。

**契约与校验（`bio-struct-analysis/src`）**

- `document.ts:123-133`：`MEMBER_KINDS` 含 `beam/column/brace/wall/slab/foundation/truss`；
- `document.ts:141-146`：`SHELL_MEMBER_KINDS = ['wall','slab']`；
- `document.ts:349/370/381`：`corners`、`behavior` 的注释用"板/墙/梁柱"解释语义；
- `validate-document.ts:2530-2590`、`2849/2880/2993/3098`：错误文案直接说"请把 kind 改成 beam / column""板/墙派生 shell4"；
- 中文词：15 个生产文件、222 行（含注释；多数是解释性，P1 只改**用户可见错误消息**与字段注释中的通用名）。

**派生（`bio-struct-model/src`）**

- `derive.ts:1429-1471`：`case 'beam'/'column'/'wall'/'slab'`；`:974` 变截面只对梁/柱；`:2026` 塑性铰只对梁/柱；`:4016` 导荷候选只取梁/柱；`:7140` `isSupportedByDefaultRules`；
- `derive.ts` 的中文错误消息大量出现"梁 / 柱""板 / 墙""支撑 / 桁架杆"（约 282 行含中文词，P1 只改**面向用户的失败信息**）；
- `generate-frame.ts:193-209/794-797/1068-1123`：轴网生成器的 `columns/beams/slabs` 选项与输出——**多高层假设**，P6 迁入特化。

**适配层（`bio-struct-solver-femrs/src`）**

- 生产代码 **0** 处 kind；`solver.ts:142` 的 `FEMRS_SUPPORTED_TYPES` 只有单元类型。中文"梁/柱/板/墙"出现在注释里解释 `frame3d`/`shell4` 的物理含义（46 行），不需要改（它们描述单元，不是构件种类）。

**结构插件 UI（`bio-plugin-struct/client`）**

- `model-commands.js:57-59` 命令标题「构件」；
- `viewport.js:1156` 壳判定 `kind === 'slab'||'wall'`；`:1200-1205` 缺少文档时按几何猜柱/梁并配色；`:1639` 按 `kindName === 'column'` 配色；`:3489-3491` 构件类型下拉（梁/柱）；`:3554` 默认按竖向猜柱；`:4401` 注释"板/墙也走构件删除"；
- `loads.js:355` 跳过 `slab/wall`；`selection-actions.js:107` 把 `wall/slab` 收进"壳"集合；`wire.js:169` 柱/梁分线型；`scene.js:49-52` palette 的 `column`/`beam`/`plate`；
- i18n 11 条（§6）。

**工作台 UI（`bio-plugin-struct-workbench/client`）**

- `labels.js:18-26` 7 项 kind→key 映射；`:78-79` `isShellKind`；
- `properties.js:53-67` 第二份 kind 标签 + `SHELL_MEMBER_KINDS`；`:761` 壳隐藏 β/偏移；`:1275/1404` 类型行；
- `tables.js:311/555/622/1296` 构件表类型列；
- `model-tree.js:309` 按壳拆组；`:592-620` 分组 members/slabs；
- `load-editor-dialog.js:132-133/270-271` 线/面荷载适用性与错误文案；
- `case-dialog.js:561` 构件标签；`generate-dialog.js` 生成器（梁/柱/楼板）；
- i18n 24 条（§6）。

**演示（`examples/bio-demo-web`）**

- `model.ts:118` 模板类型 `'beam'|'column'`；`:227-304` 门式刚架/悬臂梁；`:413` 方板；`:450` 边梁；`:566-571` 三阶段框架；`:748` 注释"为什么全部用 beam"；`:856` 网架 9800 根 `beam`；
- `bench.ts:274/556-557/657` 性能基准按梁/柱统计与配色；
- `struct-edit.ts:171` `DRAWABLE_MEMBER_KINDS`；`server.ts:972-973` 统计；`public/ribbon-skeleton.js` 6 条 i18n。

**文档（`docs/`）**

- 必须同步：`terminology.md` §2（梁/柱/墙/板 表格）、`struct-model-layers.md:10-18/50-55/76-80/115-118/184`、`struct-data-inventory.md:43-44`、`struct-plugins.md:29/157`；
- 历史 ADR（0017/0021/0022/0025/0027 等）与 `docs/ui-mockups/real/*` 验收日志**不改**（ADR 是历史记录，日志是当时证据）。

**特化层（保留，不动）**

- `bio-plugin-struct-multistory`：`storey.ts` 的楼层归属规则用"柱归柱底、梁归梁面"解释（19 行中文）——这是多高层的行业语义，保留；
- `bio-plugin-norm-cn`：`strength-checks.ts:127` 的"钢梁"、`capacity-proposals.ts` 的 `beam/column` ——P1 要改成**角色**查询（否则验算静默跳过），改完后这里的"梁/柱"仍保留在**规范条文语义**里（可以，因为它在规范插件内，且读角色不读 kind）；
- 图纸提取的 `beams/columns` 规则：P1 改输出 kind，P6 迁入多高层。

---

## 6. C 类：i18n 词条（41 条）

### 6.1 统计

```bash
grep -E "^    '[^']+': ['\"].*(梁|柱|墙|板|支撑|桁架|基础)" <catalog> | grep -vc 'needs-review'
```

| 文件 | zh 键数 | 说明 |
|---|---|---|
| `packages/bio-plugin-struct/client/messages.js` | 11 | 分组名 2、视口类型/删除/提示 9 |
| `packages/bio-plugin-struct-workbench/client/messages.js` | 24（2 条是「面板」误命中，真正与构件相关约 22） | kind 标签 7、树 5、构件表提示 3、生成器 6、约束/刚性楼板 2 |
| `examples/bio-demo-web/public/ribbon-skeleton.js` | 6 | 演示骨架的板/墙占位命令 |
| `packages/bio-i18n/src/messages.ts` | 0 | 平台外壳不含构件词（只有"构件"总称，合法） |

> 任务描述里提到的 `struct.tool.*` 前缀**当前不存在**；建模命令用 `struct.model.*`（见 `model-commands.js`）。新词条不要再造 `struct.tool.*`。

### 6.2 必须改的键（与构件维度直接相关）

**struct 目录**

- `struct.group.members`「构件与板」→「框架与面」
- `struct.panel.members`「构件与截面」→「框架与截面」
- `struct.draw.support-on-end`「请点一根梁 / 柱的端点」→「请点一根框架的端点」
- `struct.viewport.member.kind-beam` / `kind-column` → 新 `struct.member.kind.frame`（下拉只剩一项）
- `struct.viewport.delete-shell-*`（4 条）、`delete-kind.shell`、`menu.delete-shell` → `delete-surface-*` / `delete-kind.surface` / `menu.delete-surface`
- `struct.viewport.menu.derived-node`「由构件/板派生」→「由构件/面派生」

**workbench 目录**

- `workbench.beam/column/brace/wall/slab/foundation/truss`（7 条）→ `struct.member.kind.frame/surface/solid` + 面行为键（见 ADR-028 §5.2）
- `workbench.tree.members`「构件」→ `workbench.tree.frames`「框架」；`workbench.tree.slabs`「板 / 墙」→ `workbench.tree.surfaces`「面」；新增 `workbench.tree.solids`「体块」
- `workbench.tree.empty-members` / `empty-slabs` / stage 版本 → `empty-frames` / `empty-surfaces` / 新 `empty-solids`
- `workbench.tables.no-element-forces` / `no-frame-forces` / `component-no-frame-forces`「构件是板/墙」→「构件是面/体块」
- `workbench.generate.*`（column/beam/slab/column-fixed/only-with-slabs/summary-counts，6 条）：生成器属多高层，P6 随迁；迁移前保留，但对话框标题加「多高层 · 生成框架」
- `workbench.tree.rigid-diaphragm`「刚性楼板假定」：约束概念，P6 与多高层一起处理（建议改"刚性楼面假定"或迁入特化词条）
- `workbench.tables.loads-empty-hint`「楼板 + 恒载」：随生成器

### 6.3 规则

1. kind key 只用 `struct.member.kind.frame|surface|solid`；
2. 面行为单独命名空间 `struct.member.surfaceBehavior.shell|plate|membrane|loadOnly`；
3. 树分组 `workbench.tree.frames|surfaces|solids`；
4. 不保留旧键做别名（留着就会被继续调用）；
5. 单位（m/mm/N/Pa）、单元类型（`frame3d`/`shell4`/`hex8`）、错误码（`member-kind-unknown`）**不翻译**；
6. en-US 逐条 `// needs-review`。

---

## 7. 是否扩展 lint：建议新增 `scripts/check-term-dimension-wording.mjs`

现有 `scripts/check-joint-node-wording.mjs` 只查"结点/节点"，结构是"扫描 → 剥注释 → 命中 → 逐文件白名单 + 理由 → `--self-test`"，这个模式**正好可以复用**。建议**新增一个脚本**而不是把两套规则塞进一个：

### 7.1 规则（通用层）

扫描范围同现有脚本（`packages/bio-plugin-struct/client/**/*.js`、`packages/bio-plugin-struct-workbench/client/**/*.js`、`examples/bio-demo-web/{public,src}/**`），外加 `packages/bio-plugin-struct/client/messages.js` / 工作台 `messages.js`：

| 编号 | 规则 | 例外 |
|---|---|---|
| T1 | 通用 UI 文案（剥注释后的字符串）不得出现 `梁\|柱\|支撑\|墙\|板\|桁架` | 白名单文件/行 + 理由（生成器、规范条文） |
| T2 | 通用 UI 不得出现 `beam\|column\|brace\|wall\|slab\|foundation\|truss` 作为**独立词** | 代码标识符/单元类型/既有 API 字段不误报：匹配词边界且排除 `frame3d`、`column:`（表格列）等；实现时先剥字符串再扫比较难，建议按**词 + 上下文**：`'beam'`（引号内）与 `kind === 'beam'` 必报；裸 `column` 只在 UI 文案里报 |
| T3 | i18n key 规则：`struct.viewport.member.kind-*`、`workbench.beam/column/...` 等旧键不得存在 | 迁移期白名单带 TODO 截止阶段 |
| T4 | "框架"不得单独指结构体系：`框架` 后不能直接跟 `结构`? 反过来：出现 `框架结构`/`刚架` 可以；出现"生成框架"/"规则框架"必须改为"生成刚架/框架结构" | 演示算例名"门式刚架""两层框架（三阶段）"白名单 |
| T5 | 面行为词只允许 `壳/板/膜`，且必须与"面"同现（禁止裸"板"指构件） | — |

### 7.2 误报陷阱（写脚本时必须处理）

- `tables.js` 的 `columns` / `column`（表格列）、`generate-dialog.js` 的 CSS `flex-direction: column`、SVG `<line column>`；
- 中文 `面板`（UI 面板）、`模板`、`平板`、`板书`；
- "基础服务/基础专业/基础知识"里的"基础"（不是基础构件）——**建议 T1 不检查"基础"**，基础只在 ADR 映射表里出现；
- 历史注释里的"梁/柱"解释（剥注释后自然消失）；
- `docs/ui-mockups/` 历史脚本不在扫描范围（它们是验收证据，不是产品文案）。

### 7.3 接入方式

```jsonc
// package.json（将来）
"lint:wording": "node scripts/check-joint-node-wording.mjs && node scripts/check-term-dimension-wording.mjs",
```

脚本必须带 `--self-test`，并在 `pnpm typecheck` 里执行（现有 `typecheck` 第一段就是 `check-joint-node-wording.mjs`，加一行即可）。**P2 才新增**；P1 不引入（此时通用层还没改完，脚本必然全红）。

---

## 8. 统计命令（可逐条复现）

```bash
# 0. 基线
git log --oneline -1        # bd7e532
git branch --show-current   # feat-terminology

# 1. kind 关键位置（生产/测试按路径人工分组；正则含对象键与判定函数）
git grep -n -E "kind\s*(===|!==|:|=)\s*['\"]?(beam|column|brace|wall|slab|foundation|truss)\b|'(beam|column|brace|wall|slab|foundation|truss)'|(^|[^A-Za-z0-9_])(beam|column|brace|wall|slab|foundation|truss)\s*:|isShellMemberKind|SHELL_MEMBER_KINDS|MEMBER_KINDS|MEMBER_KIND_LABELS|isShellKind" -- packages examples

# 2. 逐层：英文词形（上限）
for p in packages/bio-struct-analysis/src packages/bio-struct-model/src ...; do
  git grep -l -E "\b(beams?|columns?|braces?|walls?|slabs?|foundations?|truss(es)?)\b" -- "$p" | wc -l
  git grep -n -E "\b(beams?|columns?|braces?|walls?|slabs?|foundations?|truss(es)?)\b" -- "$p" | wc -l
done

# 3. 引号字面量（生产 / 测试）
git grep -n -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages examples
git grep -c -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages examples | sort -t: -k2 -rn

# 4. 中文词形（上限；不要当术语数）
for w in 梁 柱 支撑 墙 板 桁架 基础; do
  git grep -l "$w" -- packages examples docs | wc -l
  git grep -o "$w" -- packages examples docs | wc -l
done

# 5. i18n
grep -E "^    '[^']+': ['\"].*(梁|柱|墙|板|支撑|桁架|基础)" packages/bio-plugin-struct/client/messages.js | grep -vc 'needs-review'
grep -E "^    '[^']+': ['\"].*(梁|柱|墙|板|支撑|桁架|基础)" packages/bio-plugin-struct-workbench/client/messages.js | grep -vc 'needs-review'
grep -E "^    '[^']+': ['\"].*(梁|柱|墙|板|支撑|桁架|基础)" examples/bio-demo-web/public/ribbon-skeleton.js | grep -vc 'needs-review'

# 6. 版本夹具
git grep -l "formatVersion:" -- packages examples | grep -v node_modules | wc -l   # 59
git grep -l "formatVersion: FORMAT_VERSION" -- packages examples | grep -v node_modules | wc -l  # 45 个文件（51 处）
git grep -o -E "formatVersion: [0-9]+" -- packages examples | grep -v node_modules | sed 's/.*: //' | sort | uniq -c  # 18 处硬编码
git grep -n "formatVersion: [0-9]" -- packages examples | grep -v node_modules

# 7. 演示算例
grep -n "    id: '" examples/bio-demo-web/src/model.ts
# 5 个 workspace：portal-frame / cantilever / plate / two-story-staged / space-truss
```

---

## 9. 一句话结论

- **真正要改的生产代码只有 25 个文件 / 170 行 kind 关键位置**（不需要按 170 个"含英文词"的文件去改）；
- **测试字面量 375 处是最大体力活**，但全是机械替换，可按包分批；
- **适配层不用改**（kind-agnostic）；**规范插件必须同批改**（kind→role，否则验算静默跳过）；
- **i18n 41 条**是用户能直接看到的"梁柱墙板"残留，P2 必须清零（生成器词条 P6 随迁）；
- **文档只改 4 个权威文档**，历史 ADR/验收日志不改。
