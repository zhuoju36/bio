# 术语 P2：UI / 文案 / i18n 与面行为编辑

- **分支**：`feat-terms-p2`（基线 `main@e924d9f`；P3 已在 `main` 合并，本任务不碰其夹具）
- **提交**：
  - `edf9a92` 术语 P2-1：用户可见文案改为框架 / 面 / 体块
  - `e63b5c6` 面行为 P2-2：`surface.behavior` 属性面板编辑 + 服务端补丁解析
  - `ca833d3` 术语 P2-3：模型树 / 表格最小维度区分 + 英文残留清理
- **验收**：真机 35 / 35 通过（端口 5163，Playwright Chromium，隔离数据目录）
- **测试**：见文末「验证数字」

## 一、术语与词条

### 1. 用户可见文案（中文源 / 英文 `// needs-review`）

| 位置 | 旧 | 新 |
|---|---|---|
| 模型树分组 | 构件 / 板·墙 / （无体块） | **框架 / 面 / 体块**（材料、截面、节点、支座、约束、荷载、施工阶段顺序不变） |
| 构件行标签 | `构件 #id` | `框架 #id`、`面（壳/板/膜/只导荷） #id`、`体块 #id`（`memberKindLabel`） |
| 属性面板类型 | 构件（7 项角色） | **种类：框架 / 面 / 体块**；面显示 `面行为：壳/板/膜/只导荷`；体块显示「未实现（等 P5）」 |
| 构件表类型列 | 梁 / 柱 / 墙 / 板… | **框架 / 面 / 体块**；面按行为加后缀，缺省 shell 只显示「面」 |
| 建模命令 | 构件 | **框架**（`struct.model.member` id 保留，P3 脚本仍按 id 断言） |
| 点画对话框 | 新建构件 / 梁 / 柱 | **新建框架**；类型下拉只有「框架」 |
| 删除流程 | 删除板/墙、删除构件 | **删除面、删除框架**（`delete-surface-*` / `delete-kind.surface`） |
| 支座 / 派生结点提示 | 点一根梁 / 柱；由构件/板派生 | **点一根框架**；由构件或面派生 |
| 轴网生成 | 柱 / 梁 / 楼板 / 柱脚固定 / 仅勾选楼板 | **竖向框架 / 水平框架 / 面 / 框架底端固定 / 仅勾选面** |
| 刚性楼板假定 | 楼板 | **刚性楼面假定**（按柔性楼面计算） |
| 结果提示 | 构件是板/墙 | **构件是面 / 体块** |

### 2. i18n 键

**删除**（不再使用，未留兼容别名）：

- `workbench.generate.column` / `.beam` / `.slab` / `.column-fixed` / `.only-with-slabs`
- `struct.viewport.delete-shell-none` / `-done` / `-partial` / `-dangling`
- `struct.viewport.delete-kind.shell`
- `struct.viewport.menu.delete-shell`

**新增**（中英成对）：

- `workbench.generate.vertical-frame` / `.horizontal-frame` / `.surface` / `.frame-base-fixed` / `.only-with-surfaces`
- `struct.viewport.delete-surface-none` / `-done` / `-partial` / `-dangling`
- `struct.viewport.delete-kind.surface`
- `struct.viewport.menu.delete-surface`
- 面行为编辑：`workbench.properties.surfaceBehavior.{title,hint,save,saved,unchanged,invalid,no-fetch,http-error,network-error,shell,load-only,not-implemented,not-implemented-server,derivation-other}`
- 体块 / 派生：`workbench.properties.solid-not-implemented`、`.implementation`、`.derivation-error`

`summary-counts` 的占位符 `{slabs}` → `{surfaces}`（服务端字段 `preview.slabs` 不变，客户端映射）。
面行为名 `plate` 的中文「板」是**刚度行为**，不是结构角色（ADR-0028 §一允许）；
i18n 自检只禁角色词（梁/柱/墙/桁架/支撑/基础/楼板/板墙），不禁「壳/板/膜」。

## 二、面行为编辑（真实功能）

### 1. 服务端补丁契约（`examples/bio-demo-web/src/struct-edit.ts`）

`POST /api/struct/members { action:'update', id, member:{ surface: { behavior? } } }`

- 仅允许 `kind === 'surface'`；框架 / 体块给出 → `member-surface-behavior-not-applicable`（400）
- `behavior` 合法值：`shell / plate / membrane / none`；未知 → `member-surface-behavior-invalid`（400）
- `surface` 不是对象 / 含 `behavior` 外的键 → `member-surface-invalid`（400）
- **规范化**：`shell`、`{}`、`null` 都写成「删除 surface 字段」，不把等价异形留在文档里
  （同一物理模型不应有两种逐位不同的 JSON / `inputHash`）
- `plate` / `membrane` 允许写入文档（文档层合法），派生层再 fail-closed；编辑端点不替派生
  裁决「能不能算」
- 一起复用的既有保证：`edit()` 撤销 / 重做、`struct/document-changed`、与求解互斥、模型锁

错误消息都是可操作的：说明哪个构件、哪个字段、合法值有哪些、怎么改。

### 2. 属性面板

- 选中的**面**构件出现「面行为」区块：下拉（壳 / 板 / 膜 / 只导荷）+「应用」+ 行内状态。
- 当前值来自文档（缺省 `shell`）；写回走上面的既有端点，成功后 `refresh()` → 模型树 / 表格 /
  属性同步。
- **锁定**：控件保留但禁用，点「应用」零写请求并给可操作原因（与释放 / 细分段数同一语义）。
- **非法值 / 无改动**：零请求，行内说明。
- 服务端返回 `ok:true` 但文档校验带 `member-surface-*` error → 按失败显示原文，不谎称已保存。
- `plate` / `membrane`：显示「派生未实现（P4 内核）」，并**引用服务端派生原文**
  （`surface-behavior-plate-not-implemented` 等）；原文指向别的构件时不冒充本构件的错误。
- `none`：显示「只导荷（none）：不派生单元、不参与刚度；面荷载按导荷规则传给周边框架」。
- `solid`：显示「未实现（等 P5）」；有服务端原文时一并显示。

### 3. 「未实现」的真实来源

新增 `/api/struct/state.derivationError`（`StructSnapshot.derivationError`，`string | null`）：

- 来源是**派生层原文**：`DerivationCache` 同一份缓存、同一次派生；派生失败时把
  `Error.message` 原样下发，不再被吞成 "读不到"。
- 桥接 `struct-workbench-bridge.js` 只读透出 `derivationError()`；客户端 store 读入
  `state.derivationError`；属性面板按「错误指向本构件」过滤后显示。
- 面板**没有**硬编码「plate 不能算」这句事实之外的判断；P4/P5 接通后派生不再失败，
  提示自动消失。

## 三、最小视觉区分

- `memberKindTone(member)`：框架蓝 `#4cc2ff`、面按行为（壳绿 `#7bd88f`、板琥珀 `#e0b06a`、
  膜紫 `#c792ea`、只导荷灰 `#9aa7b4`）、体块棕 `#c0a080`。
- 模型树：行标签加 **2px 左边线**（分类色）+ `dataset.memberKind / surfaceBehavior`；
  字号 / 行高 / 缩进 / 虚拟列表逻辑不变。
- 构件表：「类型」单元格同色；字号、列宽、行高不变。
- 面行为始终同时有**文字后缀**（面（板）等），颜色只是第二条线索（不依赖颜色单独表意）。

## 四、测试

- 客户端新增：
  - `properties-surface-behavior.test.js` 10 条：可选值 / 选项 value、读值、写回、锁定、非法、服务端原文、
    非本构件原文、体块状态、`member-surface-*` issue。
  - `i18n-catalog.test.js` +3 条：旧键删除、新维度键成对、通用词条无角色词。
  - `model-tree.test.js` +2 条：面行为标签 / 体块分组 / 分类色 / 挂载行 dataset。
  - `tables.test.js` +1 条：类型列维度后缀与色值。
- 服务端新增：`struct-edit.test.ts` 5 条（plate/membrane/none 写入 + 撤销/重做、规范化、
  畸形、非面拒绝）；`struct-bridge.test.ts` 2 条（`derivationError` 透出 / store 读入）；
  `struct-snapshot.test.ts` 1 条（plate 派生失败原文下发）。
- 既有测试**不放宽**；因改名同步的断言只改期望字符串（结构插件 513、model 489）。

## 五、验证数字

- `pnpm test`：exit 0
  - `packages/*/src/*.test.ts`：2671 条（2648 通过 / 23 跳过，与基线一致）
  - `packages/*/test/*.test.js`：259 条
  - `bio-plugin-struct-workbench/client`：736 条（基线 720，+16）
  - `examples/bio-demo-web`：470 条（基线 463，+7）
  - 分项：`bio-struct-analysis` 804、`bio-struct-model` 489（与基线一致）
- `pnpm typecheck`：通过（`check-joint-node-wording` / `check-test-tsconfigs` / 21 个测试 tsconfig）
- `node scripts/i18n-coverage.mjs --check --threshold=0.622`：**62.4%**（1675 / 2685），高于基线 62.2%
- `node scripts/check-joint-node-wording.mjs`：通过（121 个 UI 源文件）
- 真机：**35 / 35**

## 六、真机验收（35 / 35）

脚本 `/tmp/p82-acceptance.mjs`（临时脚本，不进仓库；仓库内历史脚本由 P3 维护），
服务 `PORT=5163`、`BIO_DATA_DIR=/tmp/p82-data`、`BIO_WORKSPACE_DIR=/tmp/p82-workspace`，
按 PID 停止自己起的服务。

截图：

| 截图 | 内容 |
|---|---|
| `p82-01-frame-labels.png` | 门式刚架：模型树「框架」组 / 属性「种类：框架」/ 构件表类型列全「框架」，无梁柱 |
| `p82-02-surface-behavior.png` | 四边简支板：类型「面」、面行为下拉「壳」、说明与派生 shell4 |
| `p82-03-plate-unimplemented.png` | 切「板（plate）」：类型「面（板）」+「派生未实现（P4 内核）」+ 服务端派生原文 |
| `p82-04-none-loadonly.png` | 只导荷面：类型「面（只导荷）」、不派生单元（表 L/m = —）、面板只导荷说明 |

关键断言：

1. 门式刚架树 / 属性 / 表格的类型文案全部「框架」，无「梁 / 柱」；框架不出现面行为编辑块。
2. 四边简支板：显示「面」，面行为下拉 shell/plate/membrane/none；plate 后服务端 200、
   文档写入 `surface.behavior='plate'`、面板出现 P4 未实现提示并含服务端原文。
3. 改回 shell：服务端删除 `surface` 字段（缺省规范化）；Ctrl+Z 回到 plate、Ctrl+Y 回到 shell，
   各 1 次 `/api/struct/undo` / `redo`，文档与面板同步。
4. 纯只导荷面：按任务允许用 API 造文档（原夹具每块面都带面荷载，且内边无框架、
   保留面荷载会 fail-closed；去掉该面荷载后再打开）→ `derivationError=null`（可派生）、
   `#1` 无 `elementId`、对照 `#2` 仍派生 1 个 `shell4`；树行 detail 与面板显示「只导荷」。
5. 全程除「切 plate 后派生 fail-closed 的预期 500（`读取模型失败`）」外无控制台错误；
   这两条是 P1 fail-closed 的既有行为（P4 接通后消失），不是 P2 文案错误。

## 七、遗留 / 未覆盖

1. **plate / membrane / solid 仍未实现**：P4（纯板 / 定向膜单元）、P5（体块几何与适配层）。
   本任务只把「未实现」如实呈现；派生仍 fail-closed，切换行为后下一轮求解会被服务端拒绝。
2. **派生的 fail-closed 在 `/api/state` 表现为 500**：切到 plate 后视口刷新会记一条
   `读取模型失败`。这是 P1 的既有 500 语义（`buildStateResponse` 的 `resolveCurrentDocument`
   抛错），P4 接通前无法"成功派生"；本任务不改派生 / 状态端点。
3. **演示夹具（P3 范围）的截面名仍是旧角色词**：`plate` 用「板 150」「边梁 200×400」，
   `two-story-staged` 用「柱 400×400」「梁 300×600」。它们是**用户数据（截面定义名）**，
   不是 `MemberKind` / UI 标签；P3 已合并但未改这些名字。若要求截图里也完全无「板 / 柱」，
   需要 P6/夹具命名任务同步改夹具（本任务按边界未改 `examples/bio-demo-web`）。
4. **轴网生成器本身仍是规则框架体系**（P6 迁移到多高层特化）：本次只改了它面向用户的
   缺省截面名（竖向框架 400×400 / 水平框架 300×600 / 面 150）与错误 / note 文案；
   内部 API 字段 `want.columns / beams / slabs` 是外部字段名，保留。
5. **CAD 插件的图层名（`梁` / `柱`）** 是 CAD 绘图图层，不是结构通用层构件类型，未改。
6. **多选面构件不提供面行为编辑**：单选的编辑契约已完整；多选只显示公共值（与细分段数
   一致）。批量改面行为需要后续批量编辑入口。
7. **英文词条全部机翻 `// needs-review`**：结构术语需要专业译者复核。
8. **P3 迁移脚本** 已按 P2 新键调整（`p75/p78/p79/p80/p81` 的树就绪断言改为任意组头计数），
   但 P2 后部分历史截图（p3 等）按 P3 报告的"待重截清单"处理，不在本任务重拍。
