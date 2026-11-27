# UI 路线与现状（单一事实来源）

> **视觉/组件/交互规范见 [ui-design-spec.md](ui-design-spec.md)（SSOT）**；本文只记录**界面层**的现状与计划。分析能力见 [`sap2000-parity.md`](sap2000-parity.md)，
> 数据契约见 [`adr/`](adr/README.md)。
>
> 最后更新：2026-11-27

## 一、形态（已定型）

```
┌──────────────────────────────────────────────────────────────────┐
│ Ribbon：建模 定义 荷载 分析 结果 视图 工具                        │  28 + 90 px
├──────────┬────────────────────────────────────┬──────────────────┤
│ 左：树   │ 中：3D 视口（默认点线）            │ 右：属性/分析/结果│  可拖宽
│ 248px    │  工具条 + 状态提示条 + 画布        │ 三段堆叠 312px    │
├──────────┴────────────────────────────────────┴──────────────────┤
│ 底：四表（构件表 / 结果表 / 校验问题 / 消息）                      │  148px
├──────────────────────────────────────────────────────────────────┤
│ AI 条（只接自然语言，不接命令）                                    │  38 px
├──────────────────────────────────────────────────────────────────┤
│ 状态栏：派生版本 · 求解耗时 · 提示数 · 左/右/底栏开关              │  26 px
└──────────────────────────────────────────────────────────────────┘
```

四条硬约束：

1. **命令入口分离**：Ribbon 按钮发起、提示条引导、AI 条只接自然语言。
   不做命令行输入（避免与 LLM 入口混用）。
2. **默认点线**：构件 `LineSegments`、结点 `Points`。`draw call` 与构件数无关
   （1 万与 10 万都是 ~4）。实体盒/荷载箭头/信息标签/支座符号默认关闭。
3. **非模态对话框**：定义类编辑不遮画布——改截面参数时能看见构件变粗。
4. **插件可贡献**：槽位、区域（`results.sections` 等）、Ribbon 命令都通过
   `app.js` facade 注册；平台不硬编码专业内容。

## 二、已完成

| 能力 | 位置 | 备注 |
|---|---|---|
| 三层布局 + 拖宽 + 折叠 + 持久化 | `bio-ui` | `F9/F10/F11`、`bio-ui.layout.v1` |
| 区域组合点（regions） | `bio-ui` | 平衡校核已作为贡献挂在结果区 |
| Ribbon 框架 + 45 条占位 | `bio-ui` + `public/ribbon-skeleton.js` | 禁用但可见，带 `planned` 文案 |
| 非模态对话框 | `bio-ui/src/dialog.ts` | 单实例、拖动、尺寸记忆、`Esc` 关栈顶 |
| 3D 视口（点线/实体） | `bio-plugin-struct/client` | 三维支座/箭头/内力旗/变形叠加（实体模式） |
| 非结果视图着色方式 | `bio-plugin-struct/client/model-color.js` | 默认 / 按材料 / 按截面 / 按对象类型 / 按分组；颜色只影响显示、不重新求解，结果视图色阶优先。材料 / 截面按 id 生成确定性颜色（文档无持久颜色字段），分组优先 `attributes.color`，见 [model-color-modes.md](model-color-modes.md)（P153） |
| 工作平面（CPlane） | `bio-plugin-struct/client/workplane.js` | 网格跟随、`W` 循环（XY/XZ/YZ）、落点读数。**不做楼层锁定**——通用结构 profile 不含楼层概念，多高层插件尚未开始 |
| 模型树（八组）+ 底栏四表 | `bio-plugin-struct-workbench/client` | 均虚拟化：10 万行只渲染 ~50 行 |
| 右栏分段堆叠（属性/分析/结果/文件） | `bio-ui` stack 布局 | 段高固定（用户可拖分隔条、双击恢复）；最后一段吃剩余高度；内容超出在段内滚动，窗口不足时整栏滚动。拖拽上限只由其它段**当前实际高度**决定（折叠段按标题行算），见 [right-stack-height.md](right-stack-height.md)（P152） |
| AI 条（提案 → 确认 → 执行） | `bio-plugin-ai/client` | 只读直接执行；变更出提案 |
| 属性/荷载/结果/校验问题 | `bio-plugin-struct-workbench/client` | 只读 + 部分引用编辑 |

## 三、进行中

| 项 | 线 | 验收 |
|---|---|---|
| 轴网生成对话框（Ribbon「建模 → 轴网生成」） | `feat-ui-gen-dialog` | 填参数 → 预览 48 结点/105 构件 → 生成 → 可撤销 |
| 视图页 10 条命令 + **状态提示条四态** | `feat-ui-viewcmds` | 点按钮即生效；提示条显示下一步 |

## 四、待做（按优先级）

### P0 — 文件（当前优先级最高）

| 项 | 说明 |
|---|---|
| **文件页**（选项卡在"建模"之前） | 打开 / 保存 / 另存为；导入（模型 JSON、材料/截面库）；导出（模型 JSON、结果 CSV） |
| 格式 | `ProjectDocument` JSON（`FORMAT_VERSION = 3`，打开时走版本门自动升级） |
| 浏览器限制 | `showSaveFilePicker` 可用时直接写盘，否则回落为下载；**打开**用 `<input type=file>` |

### P1 — 建模闭环

| 项 | 说明 |
|---|---|
| **定义对话框：材料 / 截面 / 荷载** | 走非模态对话框；截面表单由 `SectionShapeSpec.params` **schema 驱动**，带实时特性预览（`±I/W`）与引用计数 |
| 截面刚度修正系数（`Modifiers`） | 开裂刚度这类工程做法；要动 IR 与派生，属模型层 |
| 3D 点画构件/板（A2） | 按钮 + Osnap 捕捉 + 橡皮筋 + 数值框；**局部补充**用，不作首选建模型方式 |
| 右键菜单全接通 | 现在点了弹「未实现」 |
| 底栏表格可编辑 | 批量改属性/截面/材料 |

### P2 — 结果与输出

| 项 | 说明 |
|---|---|
| `stress` / `envelope` 入口 | 有实现、无 UI 入口 |
| 云图 `memberUtilization` | 无生产方；现在显示「缺数据」而不是造数 |
| 带跨间线荷载构件的内力图 | P149 已实现解析分布（均布→二次弯矩、梯形→三次弯矩、零点分段纯色）；变截面多单元 + 梯形仍会被闭包拒绝（不画假图） |
| 结果表导出 / 报告 | 未做 |
| 施工阶段幽灵接线 | `store.setInactiveMembers` 已实现、**无人调用** |

### P3 — 规模与交互打磨

| 项 | 说明 |
|---|---|
| 数学拾取 + 空间索引 | 10 万构件下替代 Raycaster 遍历 |
| 几何二进制通道 + 增量 diff | 现在 JSON（大模型传输成本高） |
| 树/表分页（服务端） | 现在全量在内存，DOM 已虚拟化 |
| 窗口/交叉框选 + 类型过滤 | CAD 肌肉记忆 |
| Gumball（移动/旋转 + 键入数值） | three `TransformControls` 已有 |

## 五、远期规划（不在当前迭代）

| 项 | 触发条件 |
|---|---|
| **桌面打包（Electron）** | 需要离线交付或文件关联时。前置只有两件：把 `server.ts` 抽成库函数、加 token/Origin/随机端口鉴权；求解需移入 `worker_threads` 以免卡死 |
| IFC 交换（P3） | 要与其它专业/BIM 平台交换时 |
| 跨专业协调 checker（P4） | 有第二个专业模型时 |
| 多用户协同 | 未评估 |

## 六、UI 完成后的下一步（已列入计划）

UI 这一轮收尾后，**立刻做两件不拆库就能拿到边界收益的事**。它们是把
ADR-0009（UI 机制/共享/专业三层）从"依赖图上的事实"变成"CI 能拦的规则"。

### ① 目录分组

```
packages/
├── platform/            bio-core · bio-host · bio-sdk · bio-ui · bio-settings · bio-draft
├── discipline-cad/      bio-plugin-cad            （基础专业，留在平台侧）
├── discipline-struct/   bio-struct-analysis · bio-struct-model · bio-struct-from-draft
│                        bio-plugin-struct · -workbench · -solver-femrs · -tools · -multistory
│                        bio-plugin-norm-cn · bio-plugin-library-cn
└── bio-plugin-ai/       平台级消费者
```

`pnpm-workspace.yaml` 加两条 glob；`tsconfig` 路径与 `pnpm --filter` 名字不变（包名不动）。

**验收**：`pnpm install && pnpm test && pnpm run typecheck` 全绿；`git log --follow` 能追到历史（用 `git mv`）。

### ② 边界测试（可执行的 ADR-0009）

新增 `packages/platform/bio-core/src/layering.test.ts`（或独立的 `bio-boundary` 测试）：

| 断言 | 内容 |
|---|---|
| **平台不得依赖专业** | `platform/*` 的 `dependencies` 中不得出现 `bio-struct-*` / `bio-plugin-struct*` / `bio-plugin-norm-*` / `bio-plugin-library-*` |
| **专业可依赖平台** | 只允许 `bio-core` / `bio-host` / `bio-sdk` / `bio-ui` / `bio-settings` |
| **UI 外壳不知专业** | `bio-ui/src/**` 不得出现 `struct` / `member` / `slab` / `load` 等专业词（白名单注释除外） |
| **求解器适配单向** | `bio-struct-solver-femrs` 不得被 `bio-struct-model` 依赖 |

失败信息要直接给出"哪个包依赖了谁、违反了哪条 ADR"。

### ③ 从"分组"到"拆库"的触发条件

分组**不是**拆库。真正拆成独立仓库要等：

1. 平台接口**连续一个月没改**（现在是每天改）；
2. 或有第二个非结构专业真正接入平台；
3. 或构建/测试时间超过 10 分钟。

在此之前，`discipline-struct/` 只是一个目录——但边界已经被测试守住。

## 七、已知的界面债

| 项 | 影响 |
|---|---|
| 客户端 JS **无类型检查**（`tsconfig` 只含 `src/**/*.ts`） | `client/` 是类型安全最薄弱的区域；可逐步加 `// @ts-check` |
| `buildModelTree` 每帧 O(n) 扫描（10 万构件约 120 ms） | 树重绘慢，DOM 已不是瓶颈 |
| `deriveNodes` 对 10 万构件派生 20 万结点 | 数据侧，需增量派生 |
| 视口「荷载不可用」提示时序 | 求解前出现，数据路径其实是通的 |
| 表格列宽固定百分比 + 省略号 | 为避免滚动时列宽跳动；长文本靠 `title` |

## 八、分析类型与结果可视化的排期（2026-11-23 定）

用户已批准的顺序，**按依赖关系排队**（前置未完成时不并行，避免互相改同一文件）：

| 序 | 项 | 依赖 | 说明 |
|---|---|---|---|
| 1 | 工况/组合选择器 | Ribbon dropdown | ✅ 已合并（实测 `1.074 → 1.649 mm` 自适应） |
| 2 | 变形云图 + 色标 | 无 | ✅ 已合并（幅值顺序色阶 / 分量对称发散色阶） |
| 3 | 求解设置 + 模态结果 | 文档层加 `modal.numModes`、`buckling.numModes/referenceCase` | 在做 |
| 4 | 模态振型可视化 | 3 的 `modal.modes` 序列化 | 在做 |
| 5 | **屈曲模态可视化** | 3 的 `buckling.modes` 序列化 | 排队 |
| 6 | **时程分析**（设置 + 荷载编辑器 + 时间曲线） | 3 的设置对话框 | 排队（风险最高，见下） |
| 7 | 屈曲模态内力回代 | 5 + 内核新增 `mode → element forces` | 远期 |

### 关于第 5 项（屈曲模态）

**不需要改内核**：`femrs` 的 `BucklingResult.modes` 已经计算并 WAsm 导出（K-归一化特征向量），
适配层 `bucklingOutcomeOf()` 也已映射到 `BucklingOutcome.modes`。缺的只有：

1. `/api/solve` 与 `/api/struct/state` 序列化 `buckling.modes`（含体积上限保护，同 `modal.modes`）；
2. 结果页「屈曲模态」视图 + 阶次下拉（复用 `struct.result.mode-order` 那套）；
3. 提示条写清：**特征向量幅值无物理意义**，只有形状有意义——所以着色只能用正负（发散色阶），
   不能用绝对值上色；幅度按最大平动幅值归一化。

### 关于第 6 项（时程）的风险

时程荷载在文档里用**派生分析模型的结点号 + 自由度序号**表达（文档层没有"结点"实体）。
增删构件会改变结点合并顺序，旧的时程荷载会**指到别的结点上**。因此时程编辑器必须：

- 界面按"构件端点 + 方向"描述，保存时转派生结点号；
- 每次派生后**核对映射**，不一致要显式告警（不能静默错位）；
- 对拍基准：单自由度自由振动（有阻尼解析解）与简谐激励稳态解。
