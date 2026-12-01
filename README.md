# BiO —— Building in One

> AI驱动、面向工程领域的**插件化设计平台**。
> 核心只提供运行时、共享契约与协调层；各专业模型由插件各自提供；以BIM（IFC）作为交换视图。

[![status](https://img.shields.io/badge/status-v0.1%20draft-orange)]()
[![license](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE)
[![test](https://img.shields.io/badge/tests-3515%20passing-brightgreen)]()
[![coverage](https://img.shields.io/badge/coverage-90.3%25-yellowgreen)](docs/coverage.md)

---

> ⚠️ **本软件是设计辅助工具，不用于施工图审查、执业签字，也不作为竣工/验收依据。**
> 结构计算、规范验算、AI 输出与导出文件**必须由注册工程师复核**；不提供任何
> 明示或默示担保，使用风险自担；AI 可能出错或幻觉，不可逆操作需人工确认。
> 全文见 **[DISCLAIMER.md](DISCLAIMER.md)**（[English summary](DISCLAIMER.md#english-summary-non-binding)）。

## 这是什么

BiO的目标是通过现代设计和开源模式为传统工程带来变革。

每个人都可以借助AI在BiO上开发适合自己的工作流的、定制化的插件组合，而拜托传统工程设计商业软件费用昂贵、生态封闭、界面老旧的糟糕体验。

**原生AI驱动**

AI在BiO架构设计中是一等公民，作为常驻的入口，并定义工具契约。

**人机协作设计**

在用于实际工程中图纸、三维模型的精细的修改操作中，AI操作远不如人直接操作快捷。因此在AI驱动的之外，提供传统软件的操作界面，便于人工介入提高效率。

**按需定制、即插即用**

受Deepseek Harness一切皆插件的理念启发，基于Cordis的插件化架构实现专业插件集合的热插拔，根据需要随时切换工作台。

**联邦合作路线**：

同一平台上，跨越不同专业、不同设计习惯，核心是**契约**，不是某个具体实现——插件只依赖 `@building-in-one/bio-core`。

新增一个专业插件，它**立刻**参与跨专业协调，不需要任何中心化集成。

**现代化的用户体验**

摆脱过去专业软件一成不变的老旧界面，现代化的前端设计和性能优化，保障最佳用户体验。

## 当前状态

**v0.2 alpha。** 结构专业已可端到端使用（建模 → 派生 → 求解 → 结果 → 施工阶段），
并有可运行的 3D 界面；IFC 交换、协调层 checker、出图仍未开始。

| 阶段 | 内容 | 状态 |
|---|---|---|
| **P0** | 仓库骨架 + 契约包（标识/空间/模型/协调/profile/事件/插件清单/版本范围） | ✅ |
| **P1** | Cordis 宿主适配层 + 插件装载 + 事件桥接 + SDK 边界 | ✅ |
| **P2** | 结构专业模型 + `femrs` 接入 `ctx.solver` | ✅ |
| P2.5 | 3D 界面（三层布局 + 组合点 + Ribbon 骨架）、施工阶段（线性 + 几何非线性） | ✅ |
| P3 | IFC 交换框架：profile + IDS + 投影器 + CI 校验 | ⬜ |
| P4 | 协调层落地：空间索引 + 第一个跨专业 checker | ⬜ |
| P5 | 渲染出图 + 智能体起草计算书 + 端到端演示 | 🟡 部分（AI 面板 + KV-Cache 上下文/复合撤销；自动计算书起草持续推进） |
| P6–P10 | DXF 导入导出、面截面与编辑工作台、三维 CAD（OCCT wasm）、求解 Worker、AI 运行时 | ✅ 已交付（逐项见 `docs/p6*`–`docs/p10*` 与 `docs/ui-mockups/real/`） |

### 已经能做的事

| 能力 | 说明 |
|---|---|
| 结构分析 | 线性静力 / 重力 / 模态 / 屈曲 / 时程 / 几何非线性 / 弧长法 / P-Δ / 施工阶段（线性 + 几何非线性） |
| 单元 | 桁架、框架（2D/3D，共旋、塑性铰）、壳（含共旋）、索、四边形/三角形/六面体/四面体 |
| 荷载 | 样式 → 工况 → 组合三层（与 SAP2000 同构）；面荷载、温度、预应力、支座沉降 |
| 结果 | 位移、反力、端力（六分量，含局部轴口径说明）、内力图（跨间线荷载按解析分布）、变形、施工阶段累计/增量 |
| 界面 | 三栏 + 底栏表格 + AI 条；默认**点线**显示（构件 1 个 draw call、结点 1 个）；工作平面（CPlane）与楼层锁定 |
| 三维 CAD | OCCT wasm 实体内核（拉伸 / 布尔 / 网格 / STEP 导入导出）+ three.js 视口；`arch-scheme` 建筑方案 profile 装三维 CAD + AI 助手 |
| 数值纪律 | 每个特性都有解析解/基准/独立路径对拍；缺数据显式报错，不静默零 |

> 路线图详见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §8。

### 最近的真机验收

| 任务 | 内容 | 结果 |
|---|---|---|
| [P330](docs/design-system-p330-editable-inspector.md) | 可编辑 `PropertyInspector`（unit/step/min-max/校验/脏值/提交取消/跨列分组/焦点滚动保持）与结构属性面板 β / 偏心 / 面行为 / 荷载表迁移；一次编辑一条 undo、校验失败零写入、旧宿主退回只读 | 84/84（`p330-acceptance.mjs`，三段 0 非预期 pageerror） |
| [P319](docs/design-system-p319-patterns.md) | 统一 UI 模式组件（`Tree` / `Table` / `CommandDock` / `PropertyInspector`）与结构材料树 / 结果表 / 属性表 / 二维命令坞壳迁移 | 60/60（`p319-acceptance.mjs`，三段 0 非预期 pageerror） |
| [P318](docs/design-system-p318-primitives.md) | 统一 UI 基础原语与桌面对话框壳（`DialogShell` / `NumberInput` / `Field` / `Toast` / `ColorSwatch`）+ 跨插件迁移 | 50/50（`p318-acceptance.mjs`，三段 profile 0 pageerror） |
| [P315](docs/ui-mockups/real/p315-acceptance.mjs) | 反应谱库 CRUD、全局显示单位系统实时换算（`inputHash` 不变）与框架/面/体块类别可见性同步；工具手册同步至 254 条（P315+P317） | 72/72（`p315-acceptance.mjs`；`check:ai-tools` 254 工具 / 15 主题） |
| [P296](docs/p296-steel-design.md) | 独立插件 `bio-plugin-steel-design`：独立 Ribbon「钢结构」、首选项/设计组/构件覆盖项 sidecar、GB 50017-2017 压弯/拉弯（8.2.1/8.2.5/8.1.1）、抗震 γRE、JGJ 99 构造限值、D/C 云图与 CSV/Markdown/HTML 报告；AI 只读/确认工具，运行验算仅用户触发；禁用插件后基础结构照常 | 111/111（`p296-acceptance.mjs`，端口 5436；真机 femrs 求解 3 构件/21 站/86 判据/最大 D/C 0.8672；0 pageerror） |
| [P166](docs/ui-mockups/real/p166-acceptance.mjs) | 「指定」页补齐两条命令：节点「坐标…」（单选派生结点、绝对米 X/Y/Z，走 `nodes {action:'move'}` 一次移动该坐标簇全部引用，多选显式禁用）与框架「变截面…」（i/j 两端框架截面 + linear/stepped + 1–64 段，批量 `members/batch-update` 一条事务，可清除回常截面且保留 `sectionId`）；属性面板几何页新增只读「变截面」行；解析器新增 taper/taperSegments 字段级校验 | 25/25（`p166-acceptance.mjs`，端口 5228；节点 +0.5 m 与派生结点同步、一次撤销；变截面写入/属性行/撤销/清除，2 张截图） |
| [P165](docs/ui-mockups/real/p165-acceptance.mjs) | 右栏属性面板三标签（几何 / 物理 / 荷载），默认几何、切换选中保持；内容改为语义表格（属性 / 值）；多选属性取交集、值不同写「多种」、实体独有属性隐藏（荷载页仍是并集并带构件号）；荷载页按文档锚定显示真实荷载（构件 / 结点 / 支座），截面 / 材料 / 分组给明确空态；删除旧「更多属性…」折叠 | 20/20（`p165-acceptance.mjs`，端口 5227；构件 #5 风X/风Y/温度、结点荷载更新、分组空态、多选「多种」；四张截图） |
| [P161](docs/ui-mockups/real/p161-acceptance.mjs) | AI 助手入口 chip 去掉项目/工作区名（名字仍在上下文抽屉「工作区」行），选中数 / 单位 / 能力提示照旧；状态栏新增常驻「单位：m · kN」（稳定 id `struct-workbench.units`，tooltip 说明文档 SI + 界面工程单位口径，`text`/`title` 是函数随语言切换，求解 / 切工况 / 锁定解锁后仍恰好一条） | 16/16（`p161-acceptance.mjs`，端口 5223；AI chip 只余 `["m·kN"]`，中英切换、两张截图） |
| [P160](docs/ui-mockups/real/p160-acceptance.mjs) | UI 文案统一：结果视图 `none` / 设置下拉一律「原始」，变形开关「显示原始」；删除三维视图左上角 `.bio-viewport-hud` 图例（模型色/支座/原始圆点/计数全部移除），三维坐标轴 gizmo 从右下移到左上（CSS 14/14，WebGL y=height−14−92）；两条 toast 通道延长并分级：画布 `.bio-vtoast` 3600+250ms、平台 `.bio-toast` 4200+240ms，info 绿 `--bio-ok` / warn 黄 `--bio-warn` / error 红 `--bio-error-text` | 56/56（`p160-acceptance.mjs`，端口 5222；gizmo top=14/left=14 @1034×659，视口/平台各三色在 2.5s 可见、4.5s 消失，3 张截图） |
| [P159](docs/ui-mockups/real/p159-acceptance.mjs) | 底栏只保留**结果表 / 校验问题 / 消息**三个标签（默认结果表）；结果表只留每工况极值概览，移除构件表 / 荷载表、分量选择器与实体应力视图、结果视图→表格分量联动；历史/未知标签 id 回退结果表 | 34/34（`p159-acceptance.mjs`，端口 5221；恒载 0.933618 mm / 26.7496 kN·m / 990.488 kN，3 张截图） |
| [P158](docs/ui-mockups/real/p158-acceptance.mjs) | 右栏结果面板只显示**唯一选中的单个构件 / 结点**：框架构件按局部 12 元组给 i/j 六分量（轴力受拉为正），面构件只给类型/分量数/最大绝对值摘要，结点按 `(id−1)*dofs` 给位移/反力；0/多选/混选只提示；模态/屈曲/时程/施工阶段明确不支持静力面板；旧极值/频率表/时程曲线/验算判据全部移除 | 38/38（`p158-acceptance.mjs`，端口 5219；构件 #5 N i=−379.016 kN / N j=−356.951 kN / Mz j=6.39761 kN·m，结点 #1 FZ 恒载 379.016 kN / 活载 62.1485 kN；四张面板截图） |
| [P137](docs/ui-mockups/real/p137-acceptance.mjs) | 「指定」页 + 属性面板只读化：定义/荷载之间新增 5 组（节点/框架/连接/面/体块）属性指定命令；端部释放、局部轴（β+偏心）、细分、截面/材料、面行为/厚度、支座轴/约束、连接刚度全部走真实命令；一次确认=一条命令=一步撤销；属性面板无输入框、只保留值与「去指定修改」 | 32/32（`p137-acceptance.mjs`，端口 5220；批量释放一次撤销、6 张截图） |
| [P157](docs/ui-mockups/real/p157-acceptance.mjs) | Ribbon「视图」页新增独立「面显示」三模式（线框 / 填充 / 隐藏，默认线框）：与框架显示模式互不影响，切换只重建面层、不重建框架、不求解；变形视图的填充面按位移后角点绘制，顶点色与框架共用同一 `range` / `contourMode` / `vertexColorsForValues`；`showUndeformed` 下变形面不重复、原构形保持中性色；隐藏面不可拾取；偏好持久化 | 63/63（`p157-acceptance.mjs`，端口 5218；12 块面，恒载/活载色标 0.934/0.178 mm，切模式时框架批次 uuid 不变、solve 请求 1→1，10 张截图） |
| [P154](docs/ui-mockups/real/p154-acceptance.mjs) | 设置页「插件管理」：列出当前 profile 的插件（名称/id/类型/requires/启用），勾选启用/禁用；禁用按 `requires` 级联并先确认，启用依赖仍禁用时 409 要求先启用；禁用集合按 profile id 持久化（重启/切换专业不串用）；至少保留一个启用插件；变更 dispose/apply 当前 profile 的过滤版本 + 整页重载，失败回滚且不落盘 | 67/67（`p154-acceptance.mjs`，端口 5215；7 个插件 / 4 个 clientModules / 23 次 toggle 总 424 ms，最长 39 ms） |
| [P156](docs/ui-mockups/real/p156-acceptance.mjs) | 三维视图切换回归：同工况「原始 → 位移 → 框架内力 → 框架应力」与同视图「恒载 ↔ 活载」必须真正重画；用 canvas 截图哈希 + 框架应力当前工况数据断言；修复 `viewChanged` 未触发结果层重建 | 15/15（`p156-acceptance.mjs`，端口 5217；恒载/活载四视图哈希两两不同、切回恢复） |
| [P155](docs/ui-mockups/real/p155-acceptance.mjs) | 20 个结构工作台对话框 + 设置/解锁/求解统一 UX：四档尺寸、sticky footer、字段错误去重、Esc/Enter/焦点返回；原生 confirm/prompt 全部替换为 `confirmDialog` / `promptDialog` / `alertDialog`；全量截图含窄屏与三种消息框 | 240/240（`p155-acceptance.mjs`，端口 5216；29 张截图、confirm/prompt/alert、插件管理页） |
| [P153](docs/ui-mockups/real/p153-acceptance.mjs) | 原始模型五种着色方式（默认 / 按材料 / 按截面 / 按对象类型 / 按分组）：材料 / 截面 / 无色组按 id 生成确定性颜色，分组优先 `attributes.color`；图例标题 / 条目 / 未匹配说明；切换不重算、结果视图色阶优先。演示工程 1 材料 / 2 框架截面 / 1 面截面 / 3 个无色组 | 57/57（`p153-acceptance.mjs`，端口 5214；各模式颜色数 0/4/4/4/4） |
| [P152](docs/ui-mockups/real/p152-acceptance.mjs) | 右栏堆叠分区拖拽上限只由其它面板**当前实际高度**决定：折叠段按标题行（28px + 边框）计入、grow 段折叠不再扣 120；1600×1400、右栏可用 1251px 时结果段 636 → 1058 → 1150px | 21/21（`p152-acceptance.mjs`，端口 5213） |
| [P150](docs/ui-mockups/real/p150-acceptance.mjs) | 服务端权威的结果持久化：每工况求解后写 `<DATA_DIR>/struct-results/<guid>/<inputHash>.bin.gz`（gzip + v8，按工况名合并）；重启后只打开项目即恢复 run/两工况/frame-stress；删单工况重写、清空结果=内存+磁盘同删、重启不复活；每 guid 保 3 版 / 全局 512 MiB 配额 | 31/31（`p150-acceptance.mjs`，端口 5212；结果 12.3 KB、保存 0.50–0.58 s、恢复 open 139 ms） |
| [P149](docs/ui-mockups/real/p149-acceptance.mjs) | 跨间线荷载解析内力图：均布 → 二次弯矩、梯形 → 三次弯矩；端力闭包（不自洽不画）+ 自重均布残余推断；弯矩零点在精确位置切成两段、两侧纯色。示例简支梁 6 m：恒载 L/2=−45 kN·m、活载 L/2=−45 / L/4=−30.9375 kN·m、端弯矩 ±40 零点 s=0.5 | 44/44（`p149-acceptance.mjs`，端口 5210） |
| [P148](docs/ui-mockups/real/p148-acceptance.mjs) | 结果页独立「框架应力」分组 + 四个分量按钮（轴向 / y 向剪 / z 向剪 / 冯米斯）：按框架截面应力给构件 i→j 渐变着色；Pa→MPa 色标、锁定态只读；柱轴向 `N/A` 手算对拍 | 66/66（`p148-acceptance.mjs`，端口 5209） |
| [P147](docs/ui-mockups/real/p147-acceptance.mjs) | 变形视图：原始构形开关（默认关）+ 步/阶次下拉跟随工况——时程 501 步（t = k×dt）、线性静力 1 步、模态 6 阶；求解选中工况后视口自动跟到该工况；全部求解后工况下拉仍可用、默认恒载 | 38/38（`p147-acceptance.mjs`，端口 5208） |
| [P146](docs/ui-mockups/real/p146-acceptance.mjs) | SAP2000 `.s2k` 导出：35 MB 样例导入 → 导出（m / mm）→ HTTP 重新导入 round-trip → 文件页命令 / 对话框 / 下载 | 69/69（`p146-acceptance.mjs`，端口 5206） |
| [P96](docs/ui-mockups/real/p96-toolnames.md) | 模型侧工具函数名规范化：点号→下划线、64 位截断+短 hash、撞名 `_2`；模型返回后映射回真实名；带点名导致 DeepSeek/Kimi 400 的真实修复 | 42/42（`p96-acceptance.mjs`，端口 5178/5177） |
| [P94](docs/ui-mockups/real/p94-ai-feedback.md) | AI 助手发送后的可见反馈：发送即展开、工具行标签、完成标记、错误原文、折叠条 spinner/未读点、未配置「去设置」 | 38/38（`p94-acceptance.mjs`，端口 5150/5149） |
| [P89](docs/ui-mockups/real/p89-tools.md) | 结构编辑类 AI 工具：构件 / 荷载可逆编辑、`struct.undo/redo` 与应用内 Ctrl+Z 共用同一份历史、服务端锁、网关 `reversible + confirmed` | 57/57（`p89-acceptance.mjs`，端口 5155） |

## 快速开始

```bash
git clone <repo-url> bio && cd bio
pnpm install      # 需要 Node 24 LTS + pnpm 11+（仓库用 pnpm workspace，见 pnpm-workspace.yaml）

pnpm test          # 全量测试（契约 + 宿主 + 清单 + 依赖图/命令栈 + 结构 + 图纸 + 界面）
pnpm run typecheck # 严格模式类型检查
pnpm run build     # 产出 dist/

pnpm run demo:plugin   # 最小插件演示

# 最小可交互 UI（需先构建 femrs 的 WASM，见该示例 README）
pnpm run demo:web          # → http://127.0.0.1:5199
```

零运行时依赖：契约包只用 Web 标准 API；
运行仓库/演示需要 **Node 24 LTS**，契约包本身可在现代浏览器中直接引用。

## 仓库结构

```
bio/
├── LICENSE / LICENSE-MIT / LICENSE-APACHE  ← 双许可：任选 MIT 或 Apache-2.0
├── NOTICE                       ← 版权人 / 第三方组件 / 标准化内容声明
├── DISCLAIMER.md                ← 工程用途免责（施工审图、签字、验收不适用）
├── THIRD_PARTY_LICENSES.md      ← 第三方组件清单与分发义务（含 LGPL 的 OCCT）
├── SECURITY.md / PRIVACY.md     ← 漏洞披露 / 数据流向（本地优先、无遥测）
├── CONTRIBUTING.md / CODE_OF_CONDUCT.md
├── docs/
│   ├── legal/                   ← 许可决策记录、规范数据版权核查、发布意图清单
│   ├── ARCHITECTURE.md          ← 锚定文档，先读这个
│   ├── coordination-spi.md      ← 协调服务契约
│   ├── identity-and-spatial.md  ← 标识与空间契约
│   ├── ids-profile-guide.md     ← IFC profile 指南
│   ├── terminology.md            ← 中英文术语约定（唯一权威）
│   ├── ui-design-spec.md         ← **UI 设计规范（SSOT）：所有前端必须遵循**
│   ├── ui-layer.md               ← UI 层（L5）设计
│   ├── ui-plan.md                ← 界面路线与现状（含远期：桌面打包）
│   ├── right-stack-height.md     ← 右栏堆叠分区的高度上限口径（P152）
│   ├── ui-shared-components.md   ← UI 共享部分与基础插件
│   ├── dwg-integration.md        ← DWG/DXF 集成调研与方案
│   ├── cad-base-plugin.md        ← CAD 编辑作为基础插件
│   ├── struct-plugins.md         ← 结构专业插件规划
│   ├── struct-model-layers.md    ← 工程模型 vs 分析模型
│   ├── analytic-internal-forces.md ← 跨间线荷载解析内力图（P149）
│   ├── result-persistence.md  ← 求解结果的服务端持久化（P150）
│   ├── result-view-switching.md ← 结果视图/工况切换的增量重建与回归（P156）
│   ├── selected-results-panel.md ← 结果面板只显示唯一选中构件/结点的口径（P158）
│   ├── bottom-tables.md         ← 底栏 3 标签与结果表仅概览的口径（P159）
│   ├── properties-tabs.md       ← 属性面板三标签、表格与多选交集口径（P165）
│   ├── ui-toast-axes.md       ← 原始文案/坐标轴位置/toast 时长与分级（P160）
│   ├── assign-tab.md          ← 「指定」页与属性面板只读化的实施记录（P7.3.2）
│   ├── node-coords-taper.md    ← 节点坐标与变截面的命令/校验矩阵/边界（P166）
│   ├── surface-display.md     ← 面显示三模式与变形填充面按位移着色（P157）
│   ├── dialog-ux.md           ← 对话框尺寸/页脚/键盘/消息框规范（P155）
│   ├── dialog-audit.md        ← 20 个对话框的审查结果与边界（P155）
│   ├── model-color-modes.md   ← 非结果视图的模型着色方式（P153）
│   ├── plugin-management.md    ← 设置页插件管理：启用/禁用/级联/持久化（P154）
│   └── adr/                     ← 架构决策记录
├── rfcs/                        ← 契约变更流程
├── schemas/
│   ├── ids/                     ← 各专业的 IDS 声明
│   └── pset/                    ← 平台扩展属性集的 JSON Schema
├── packages/
│   ├── bio-core/                  ← @building-in-one/bio-core：纯契约，零运行时依赖
│   ├── bio-host/                  ← @building-in-one/bio-host：Cordis 适配层 + 清单装载
│   ├── bio-sdk/                   ← @building-in-one/bio-sdk：插件唯一需要依赖的包
│   ├── bio-ui/                    ← @building-in-one/bio-ui：UI 外壳（左栏/槽位/设置）
│   ├── bio-draft/                 ← @building-in-one/bio-draft：图纸契约（L2 基础专业）
│   ├── bio-plugin-cad/            ← CAD 基础专业：图纸编辑 + 工具表
│   ├── bio-plugin-ai/             ← AI 助手：把工具表交给模型（消费方，不是层）
│   ├── bio-struct-analysis/       ← IR 契约 + 单元类型注册表 + 求解器契约
│   ├── bio-struct-model/          ← 结构工程模型 + 派生规则 + 依赖图 + 撤销 + 轴网生成
│   ├── bio-struct-solver-femrs/   ← femrs 求解器适配
│   ├── bio-struct-from-draft/     ← 结构专业：从图纸提取构件
│   ├── bio-plugin-struct/         ← 结构界面插件：3D 视口（点线/实体）、平衡校核
│   ├── bio-plugin-struct-workbench/ ← 工作台：模型树 + 属性/荷载/结果 + 底栏四表
│   ├── bio-plugin-struct-solver-femrs/ ← 求解器装配 + 阶段编排
│   ├── bio-plugin-struct-multistory/  ← 楼层分组与层间位移角
│   ├── bio-plugin-struct-tools/   ← 结构工具表（给 LLM 用）
│   ├── bio-plugin-library-cn/     ← 材料/截面库（导入即快照）
│   ├── bio-plugin-norm-cn/        ← 规范验算（占位，条文后置）
│   └── bio-settings/              ← 设置存储
└── examples/
    ├── bio-example-hello-plugin/  ← 最小插件示例
    └── bio-demo-web/              ← 最小可交互 UI：3D 视口 + 求解结果（可运行）
```

依赖方向严格单向：`sdk → host → core`；结构域契约包 `struct-analysis → core`（不反向依赖任何具体专业模型）。

## 设计原则

每条原则都附带"因此我们拒绝什么"——不能否决方案的原则不是原则。

1. **联邦优先于统一** —— 拒绝一个试图服务全部专业的通用领域模型
2. **共享服务，不共享模型** —— 统一标识、空间、单位、材料身份；不统一领域语义
3. **交换视图，不做真相** —— IFC 随时可重新生成
4. **契约优先于实现** —— 承诺的是接口与语义，不是某个具体库
5. **确定性优先于智能** —— 进入计算书的数值必须来自确定性求解器，并带来源标记
6. **显式失败优先于静默降级** —— 读不懂就说读不懂

## 相关项目

- [`femrs`](../femrs) —— Rust 结构有限元内核 → WASM → TS，为本项目开发的Rust结构有限元求解器内核
- [`draft-rs`](../draft-rs) —— DXF/DWG 读取内核 → WASM，本项目的二维图纸操作 I/O

## License

本项目以 **MIT OR Apache-2.0 双许可**分发，您可以**任选其一**（SPDX：
`MIT OR Apache-2.0`）：

| 文件 | 内容 |
|---|---|
| [LICENSE](LICENSE) | 双许可说明（选择方式与分发要求）+ MIT 全文 |
| [LICENSE-MIT](LICENSE-MIT) | MIT 逐字副本（供工具/打包识别） |
| [LICENSE-APACHE](LICENSE-APACHE) | Apache License 2.0 全文（逐字） |
| [NOTICE](NOTICE) | 版权人、第三方组件、标准化内容与商标声明 |

选 **MIT**：保留版权与许可声明即可。选 **Apache-2.0**：随附其全文、保留
`NOTICE` 中的归属声明，并对修改过的文件标注"已修改"。两种许可都**不提供担保**，
使用风险自担（见 [DISCLAIMER.md](DISCLAIMER.md)）。

第三方组件（含 **LGPL-2.1** 的 OCCT / opencascade.js wasm、Apache-2.0 的
manifold-3d、MIT 的 three / rhino3dm / meshoptimizer / cordis）的清单与分发
义务见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)；双许可的决策过程、
贡献者授权（DCO）与发布前清单见 [docs/legal/license-decision.md](docs/legal/license-decision.md)。

其中 [`packages/bio-sdf`](packages/bio-sdf) 随包分发 libfive / Eigen（**MPL-2.0**）
的预编译 wasm 与 Boost 头文件（BSL-1.0）；MPL 的源文件获取方式、5 个单线程
补丁、wasm SHA-256 与重建步骤见
[THIRD_PARTY_LICENSES.md §8](THIRD_PARTY_LICENSES.md) 与
[`packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md`](packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md)。
本仓库**不包含**任何规范全文，规范数据的版权核查见
[docs/legal/standards-data.md](docs/legal/standards-data.md)。

其他相关文档：[DISCLAIMER.md](DISCLAIMER.md)（工程用途边界）、
[PRIVACY.md](PRIVACY.md)（数据流向）、[SECURITY.md](SECURITY.md)（漏洞披露）、
[CONTRIBUTING.md](CONTRIBUTING.md)（含 DCO）、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

> 回归检查：`pnpm check:legal`（`node scripts/check-legal.mjs`）。
