# 桥梁专业 profile 规划（已记录，暂不实施）

> 状态：**parked（2026-11-27 用户确认"先记下来，以后再实施"）**
>
> **2026-12-30 更新**：本文的历史方向已由 **[ADR-0096](../adr/0096-bridge-design-suite-architecture.md)** 取代并细化（用户确认“先写 ADR，以后慢慢实施”）。
> 下文保留作为 2026-11-27 时点的原始记录，实施时请以 ADR-0096 为准。主要差异：① 包命名改用现行 `bio-plugin-*` / `bio-suite-bridge` 约定，不设独立 `bio-bridge-workbench`；② 严格服从“特化插件不参与派生”，移动荷载/预应力/徐变等力学机制上收通用契约层、插件在编辑期展开标准文档对象；③ `cable` 已升级为悬链线索并支持非线性阶段出生（fem-rs 0.3.1 / ADR-0073），但阶段初应变、拆除、支座转换、多阶段端力、徐变收缩仍是内核缺口；④ 原生 sidecar v2 已接通 8 类分析但尚未暴露影响线；⑤ 桥梁包代码暂留本 monorepo 平铺目录、按外部 Suite Bundle 分发，暂不拆独立 git 仓。
>
> 原状态：**parked（2026-11-27 用户确认"先记下来，以后再实施"）**
> 依据：`docs/architecture/README.md`（profile 与底座关系）、ADR-0017（结构核心与特化）、
> 当前 femrs/bio 能力实测。

## 1. 定位

`BRIDGE_PROFILE = [AI_LAYER, BRIDGE_LAYER]`，与 struct 同级、组合在平台底座之上。
推荐 **路线 A：桥梁作为通用结构骨架上的专业层**——复用
`bio-struct-analysis/model/solver-femrs/workbench`，新增桥梁专属包；不 fork 工作台。
仅当桥梁模型与建筑结构彻底分叉时才考虑独立后端（路线 B）。

## 2. 可直接复用

- 底座：`bio-core` / `bio-host` / `bio-sdk` / `bio-ui` / `bio-i18n` / `bio-settings`
- AI：`bio-plugin-ai`（流式/计划/三角色/工具网关/手册）
- 结构核心：`bio-struct-analysis`（契约/校验/IR）、`bio-struct-model`（store/derive）、
  `bio-struct-workbench`（树/属性/表/撤销/锁/阶段/编组）、`bio-struct-solver-femrs`（适配框架）
- 工具与文件：`bio-plugin-struct-tools`（通用工具+手册机制）、`bio-plugin-files`
- 库与图纸：`bio-plugin-library-cn`（补桥梁截面/材料）、draft-rs + DXF 导入导出
- **femrs 内核已有**：影响线/移动荷载包络（`influence.rs`，wasm `solveInfluenceLines`/
  `solveMovingEnvelope`）、只受拉索+初始应变预应力（`cable.rs`，wasm `addCable`，阶段可用）、
  frame/shell/plate/membrane/solid、模态/屈曲/P-Δ/非线性/弧长/时程/温度/MPC/弹簧支座。
- **BiO 契约已有但未接线**：`moving-load` 工况类型；`prestress`/`moving` 荷载样式在派生层
  仍显式拒绝（`NOT_IMPLEMENTED_PATTERN_KINDS`）。

## 3. 复用需扩展

| 组件 | 扩展 |
|---|---|
| 契约 | 桥梁可选数据（轴线/纵断面/超高、跨径、梁格、车道、车辆、钢束、支座/伸缩缝）或向导生成标准构件 |
| 荷载/工况 | 接线 `moving-load`/`prestress`；车辆/车道/制动力/离心力/温度梯度/沉降/风 |
| 元素 | `cable`（复用内核）、预应力钢束（等效荷载/初应变）、支座/伸缩缝（link/MPC 预设） |
| 适配层 | 影响线/包络、车辆荷载、索 ε0、阶段张拉、结果出口 |
| UI | 轴线/跨径编辑器、梁格向导、车辆/车道、影响线查看器、阶段时间线、桥梁表 |
| 工具/手册 | 建桥、加车道/车辆、算影响线、加钢束/索 |
| 库 | 箱梁/工字梁/墩柱截面、钢绞线/索、支座目录（可新 `bio-library-bridge-cn`） |

## 4. 新开发包

`bio-bridge-model`（桥型数据/生成/校验）、`bio-bridge-solver-femrs`（桥梁分析适配）、
`bio-bridge-code-cn`（JTG 3362/D60/D62/D64 验算）、`bio-bridge-draw`（布置图/计算书）、
`bio-bridge-workbench`（client UI）、`bio-bridge-tools`（AI 工具+手册）、桥梁夹具/验收。

## 5. 内核缺口

| 能力 | 现状 | 缺口 |
|---|---|---|
| 影响线/移动包络 | 已有（线性、集中荷载） | 分布车道荷载折算；非线性影响线（逐位置重解） |
| 索/预应力 | 已有（只拉共旋 + ε0） | 索垂度/Ernst 等效模量、悬链线 |
| 施工阶段 | 活动集增长、索阶段可用 | 拆除；阶段张拉接线与验证 |
| 支座/伸缩缝 | link/MPC/弹簧可简化 | 单向/摩擦/隔震支座 |
| 土弹簧 | 线性弹簧支座 | 非线性 p-y |
| 车辆-桥耦合动力 | 未做 | 新动力学模块 |
| 多支承地震/行波 | 未做 | 时程扩展 |
| 疲劳 | 未做 | 移动荷载应力历程 + 规范 |

## 6. 分期

1. **B1** 骨架闭环：`BRIDGE_PROFILE` + 桥型数据/梁格生成 + 连续梁静力。
2. **B2** 车辆与影响线：车道/车队、`moving-load` 接线、影响线查看器、包络、组合。
3. **B3** 预应力与阶段：钢束/索、损失、分段/悬臂张拉。
4. **B4** 验算与出图：JTG 验算、布置图/计算书。
5. **B5** 大跨与特殊：索垂度/斜拉/悬索、非线性支座、土弹簧、抗震/动力。

## 7. 治理约束

- 底座保持专业中立；桥梁包只依赖底座契约 + 通用结构包。
- 不 fork `StructWorkbench`；编辑/撤销/锁/结果仍由它唯一编排。
- AI 只经工具网关；手册同步 `check:ai-tools`。
- 契约用可选扩展字段（带插件校验）或"生成标准构件"，不把桥梁实体塞进通用核心。
