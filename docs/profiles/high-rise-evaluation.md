# 多高层建筑 profile 能力评估（2026-11-27）

> 结论：**不建议新建独立 profile**；多高层是建筑结构的子域，继续用 `struct` profile，
> 以"特化层 + 能力插件"扩展。当前多高层能力很薄，最大缺口在导荷、体系指标、
> 混凝土/墙体验算、风/地震作用生成与出图。

## 1. 现状（代码事实）

| 能力 | 现状 |
|---|---|
| 楼层组织 | `bio-plugin-struct-multistory`：`storey` 分组种类（楼层/标高）+ 楼层归属规则 |
| 体系指标 | 仅 2 个：`storey.member-count`、`storey.drift-ratio`（层间位移角） |
| 规范判据 | GB 50011-2010 5.5.1 层间位移角限值（框架）；GB 50068 自动组合 |
| 材料强度 | GB 50010 表 4.1.4-1 混凝土强度、GB 50017 钢材强度 |
| 构件验算 | GB 50017 钢构件抗弯/抗剪/稳定；**GB 50010 混凝土正截面承载力未实现**（显式拒绝） |
| 分析类型 | linear / nonlinear-static / arc-length / p-delta / modal / buckling / time-history / response-spectrum 已实现；**pushover 未实现**（内核无入口） |
| 单元 | 梁/柱、shell3/4（墙板）、共旋壳、plate/membrane、solid；筒体/墙可用壳 |
| 荷载 | 节点/线/面/温度/应变/强制位移；**无风荷载生成、无地震作用生成**（反应谱由用户给数据） |
| 导荷 | **无**：楼面荷载到梁/墙的折算需手工 |
| 刚性楼板 | `analysisConfig.assumptions.rigidDiaphragm` 旗标存在，**无自动 MPC 生成** |
| 施工模拟 | 阶段（活动集增长）可做逐层施工；无收缩徐变 |
| 配筋/出图/计算书 | 无 |

## 2. 可直接复用

- 全部底座（core/host/sdk/ui/i18n/settings）、AI 运行时与工具网关、文件/DXF。
- `bio-struct-analysis/model/solver-femrs/workbench`：文档、校验、IR、store/undo、求解适配。
- 壳单元（墙/板）、模态/反应谱/时程/P-Δ/阶段、MPC/弹簧支座、GB50068 组合框架。
- `bio-plugin-norm-cn` 的判据框架（checks/metrics/combinations）与强度库。
- `bio-plugin-struct-tools` 通用 AI 工具与手册机制。

## 3. 需扩展

| 包 | 扩展 |
|---|---|
| `bio-plugin-struct-multistory` | 体系指标：层刚度比、扭转位移比、周期比、剪重比、刚重比、侧向刚度规则性；楼层表；楼层施工阶段模板；刚性楼板 MPC 生成；导荷（LoadGenerator 契约） |
| `bio-plugin-norm-cn` | GB 50010 混凝土正截面/斜截面、裂缝、挠度；GB 50011 墙肢/连梁/抗震构造；风/地震作用生成与反应谱模板；组合模板 |
| `bio-struct-solver-femrs` | 楼层质量、刚性楼板 MPC、墙/板网格、阶段张拉/逐层激活、pushover 入口（待内核） |
| UI | 楼层表/体系指标面板、导荷对话框、风/地震参数、施工阶段时间线、墙肢结果 |

## 4. 需新开发

- `bio-plugin-struct-highrise`（或并入 multistory）：层体系指标、导荷、楼层表、墙肢/连梁建模助手、施工模拟模板。
- `bio-plugin-norm-cn-highrise`（或并入 norm-cn）：混凝土/墙体/节点验算、风/地震作用、性能化。
- `bio-plugin-struct-draw`：配筋图/布置图、计算书。
- `bio-plugin-struct-foundation`（可选）：基础/桩土弹簧。
- 内核：pushover（塑性铰+推覆）、收缩徐变、非线性土弹簧；这些是硬缺口。

## 5. 为什么不新建 profile

- 多高层与普通建筑共用同一套文档/IR/求解/UI；分成两个 profile 会让"低层→高层"切换变成
  整页重载 + 服务面重建（profile 切换语义），得不偿失。
- 现状 `STRUCT_PROFILE` 已包含 `multistory`；正确做法是把高层的**能力插件**加入 struct 层，
  用能力标签/特化区分，而不是再切一个专业。
- 只有在"按院定制只装高层包"的发布需求出现时，才用 `ProfileLayer` 组合一个
  `struct-highrise` 打包 profile（复用同一批 manifest），不动代码结构。

## 6. 分期建议

- **H1（体系可用）**：导荷 + 楼层表 + 刚性楼板 MPC + 体系指标（层刚度比/扭转/周期比/剪重比）。
- **H2（规范闭环）**：风/地震作用生成 + 反应谱模板 + GB50010 混凝土/墙体验算 + 组合。
- **H3（成果与性能化）**：配筋/出图/计算书；施工模拟（收缩徐变需内核）；pushover/性能化（需内核）。
