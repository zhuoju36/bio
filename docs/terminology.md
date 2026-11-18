# 术语约定

> 状态：**v0.1 草案**（2026-11-18）
> 适用范围：平台文档、契约、代码注释、UI 文案。

---

## 0. 为什么要有这份表

结构工程与有限元里有一批**同名不同义**的概念，中文尤其容易混。
"这个节点位移超限"——说的是构件交汇区，还是求解点？

本表是**唯一权威**。文档、代码注释、UI 文案一律以本表为准。

---

## 1. 有限元 / 计算侧

| 英文 | 中文 | 说明 |
|---|---|---|
| `node` | **结点** | 求解点：坐标 + 自由度 + 位移/内力/反力结果 |
| `element` | **单元** | `frame` / `shell` / `solid` / `truss` 等离散化单元 |
| DOF | 自由度 | |
| constraint | 约束 | 自由度约束：固定 / 铰 / 弹簧 / 刚性链 |
| restraint | 支座约束 | 约束在边界上的一种 |
| stiffness matrix | 刚度矩阵 | |
| load case | 荷载工况 | |
| load combination | 荷载组合 | |
| tributary area | 从属面积 | |
| static condensation | 静力凝聚 | |
| frame element | 杆系单元 | 梁、柱的线状离散 |
| shell element | 壳单元 | 板、墙的面状离散 |
| solid element | 实体单元 | |

---

## 2. 结构工程侧

| 英文 | 中文 | 说明 |
|---|---|---|
| `member` | **构件** | 结构构件的统称 |
| beam / column / wall / slab | 梁 / 柱 / 墙 / 板 | |
| `joint` | **节点** | **构件交汇的物理区域**（有尺寸、有偏心）。抗震设计中的强节点/弱节点即此类 |
| grid / grid axis | 轴网 / 轴线 | 定位与组织，纯工程概念 |
| storey | 层 / 楼层 | |
| opening | 洞口 | 板/墙上的开口 |
| section | 截面 | |
| support | 支座 | |
| footing / foundation | 基础 / 地基基础 | |
| detailing | 构造 | |
| rebar | 配筋 | |

---

## 3. 平台侧

| 英文 | 中文 | 说明 |
|---|---|---|
| spatial node | **空间节点** | 空间索引里的**树节点**，与有限元结点无关 |
| spatial index | 空间索引 | |
| discipline | 专业 | 建筑 / 结构 / 水 / 暖 / 电 |
| profile | **投影** | 专业模型 → IFC 的有损投影 |
| issue | **问题** | 协调层产出的矛盾条目 |
| contributor | 参与方 | 参与协调的专业模型 |
| checker | 规则 | 一条跨专业核对规则 |
| manifest | 清单 | 插件的声明文件 |
| trust level | 可信级别 | official / partner / community / experimental |

---

## 4. 三组最容易混的

| | 工程模型 | 分析模型 IR | 空间索引 |
|---|---|---|---|
| 交汇处 | **节点** `joint` | **结点** `node` | — |
| 基本单元 | **构件** `member` | **单元** `element` | — |
| 树上的点 | — | — | **空间节点** spatial node |

> ⚠️ 「节点」与「结点」**不是错别字之别**，是两个不同的概念。
> 有限元文献统一用「**结点**」；结构工程里的「**节点**」指构件交汇的物理区域。

---

## 5. 常见误用

| ❌ 错误写法 | ✅ 正确 | 说明 |
|---|---|---|
| "这个节点位移超限" | "这个**结点**位移超限" | 说的是有限元计算结果 |
| "梁柱节点核心区配筋" | "梁柱**节点**核心区配筋" | 这里指的是工程节点（物理区域），写法正确 |
| "把节点编号写进 IFC" | "把**结点**编号写进 IFC" | 结点编号在 IFC 里无对应物 |
| 在 API 里用 `node` 表示构件交汇区 | 用 `joint` | 契约层用英文标识符，必须精确 |
| 在 API 里用 `joint` 表示求解点 | 用 `node` | 同上 |

**在契约与代码标识符里一律用英文**（`node` / `joint` / `member` / `element`），
中文只出现在文档与 UI 文案里，且必须按本表翻译。

---

## 6. 与代码标识符的对应

| 中文 | 标识符 | 出现于 |
|---|---|---|
| 结点 | `node` | 分析模型 IR |
| 节点 | `joint` | 工程模型 |
| 构件 | `member` | 工程模型 |
| 单元 | `element` | 分析模型 IR |
| 空间节点 | `SpatialNode` | L1s |

> 分析模型 IR 的标识符（`AnalysisNode` / `AnalysisElement`）在
> [struct-plugins.md](struct-plugins.md) 的 `struct/analysis` 契约包中定义。
