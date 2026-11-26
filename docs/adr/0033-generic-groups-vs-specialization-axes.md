# ADR-0033 通用编组与特化组织轴的分离——通用层不含"楼层"概念

- 状态：**accepted（2026-11-27，CTO 决策；用户明确：楼层是多高层特化概念，通用结构设计没有楼层）**
- 关联：ADR-0017 §三（分组与特化）、ADR-0032（面截面 `kind` 的同类"可选语义字段"取舍）
- 影响包：`bio-struct-analysis`（`Group` 文档/校验）、`bio-plugin-struct-workbench`（树/属性/i18n）、
  文档与测试夹具

## 背景

`Group` 从 ADR-0017 起被定义为"核心只认识分组、`kind`/`attributes` 的解释权归特化"。
但实现里留下了三类"把楼层当内建语义"的残留：

1. 通用属性面板按 `kind` 特判：从 `attributes` 里读 `elevation` / `height`，显示「标高」「层高」；
2. 通用模型树/属性面板内置 `storey / span / panel / array` 四个种类的中文名；
3. 客户端 i18n、树 footer、手册与夹具都用「楼层/跨」作为分组的默认例子。

用户裁决：**楼层是多高层特化的概念，与通用编组无关；通用结构设计没有楼层的概念和功能。**
通用编组只服务于"管理与选择"，以及分步施工按组控制等特殊功能（SAP2000 Groups 语义），
不承载任何结构体系的组织轴。

## 决策

### D1 通用层对分组**零语义**

- `Group` 是**不透明容器**：`kind`（由特化声明、跨特化唯一）、`name`、`parentId`、`order`、
  `attributes` 全部原样存取，核心/通用 UI 不解释任何具体种类。
- 通用 UI（模型树、属性面板）只显示原始 `kind` 与 `attributes`（JSON 或原语渲染），
  **不得**出现按 `kind` 分支的内置字段（例如 `elevation` / `height`）。
- 通用 i18n 不登记任何具体分组种类名；需要本地化显示名的，由声明该种类的特化提供
  （后续可在快照里带 `groupKinds: [{kind,label}]`，本轮不做）。

### D2 特化分组保留，但按"特化轴"使用

- `bio-plugin-struct-multistory` 及其 `storey` 种类、层指标、`bio-plugin-norm-cn` 的
  层间位移角判据**保留**（本轮用户选择"方案 A：只清通用层残留"）。
- 它们属于**特化轴**：只在装配了该特化的 profile 里有意义；通用层不依赖、不硬编码、
  不在通用界面为它做字段特判。
- 二者若要在通用 UI 里显示「楼层」这样的本地化名称，必须走"特化提供 label"的数据通道，
  而不是回到通用层写死映射。

### D3 通用编组（P7.1，后续任务）是另一套语义

- 通用编组 = **用户显式定义的构件集合**，用于管理/选择、批量赋值、显示控制、
  分步施工按组激活/拆除（SAP2000 Groups 语义）。
- 成员显式存储（`DocumentMember.groupIds`），**不**用 `GroupKindSpec.resolve()` 的
  几何派生规则；与特化分组（归属按规则算）在文档字段上区分（`membership: 'explicit' | 'resolved'`）。
- 通用编组的具体契约另立 ADR（P7.1），本 ADR 只固定"两条语义不混用"。

### D4 平台层（`bio-core` 空间模型）不动

`SpatialNode.kind = 'storey'`、`member.storey`、IFC 楼层属于 CAD/BIM 平台的空间层级，
不是结构分析模型的编组概念；不在本次清理范围。

## 被否方案

1. **删除 multistory 插件与 norm-cn 判据**：用户选择方案 A 保留（它们是特化能力，
   删掉会丢掉已交付的层指标与规范判据）。
2. **通用层保留"楼层"特判但改名**：换汤不换药，仍是通用层内置语义。
3. **让通用编组沿用 `GroupKindSpec.resolve()`**：楼层式的几何归属无法表达
   "用户显式选择集"，而且分步施工按组需要稳定的显式成员。

## 后果

- 通用属性面板对分组只显示原始 `kind` + `attributes`；不再有「标高/层高」行。
- 通用 i18n 删除 `workbench.group.storey/span/panel/array`、`workbench.storey-height`；
  树 footer 改为中性文案，只列原始 kind。
- 通用测试夹具不再使用 `storey` 分组（改用中性 `zone` 等），避免通用测试隐式依赖特化语义。
- multistory 插件功能不受影响（其自身测试与指标仍在）；只是通用界面不再替它美化显示。
- 后续 P7.1 通用编组按 D3 落地；P7.2 分步施工按组只依赖显式成员。
