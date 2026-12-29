# ADR-0090：三角只导荷面（`surface.behavior = 'none'` + 3 角点）

- **状态**：已实施
- **日期**：2026-12-29
- **影响**：
  - 三角面现在允许 `surface.behavior = 'none'`（只导荷），与四角面走同一套导荷规则；
  - 文档校验、创建 / 更新守卫、属性面板、指定对话框、绘制 / 自动成面 UI 同步放开；
  - S2K 导出把三角只导荷面写成 `Section=None`，到框架的荷载写 `AREA LOADS - UNIFORM TO FRAME`；
  - 不提升文档格式版本；既有的三角 `shell / plate / membrane` 行为不变。

## 背景

1. ADR-0077 已经把面荷载的导荷目标 / 分布按荷载指派，并实现了三角形双向的形心划分、单向条带法和 3 角点一致节点力。派生层的三角只导荷测试（自动双向、守恒）也已存在。
2. 但 P4.2b / ADR-0046 时期留下的文档校验和写入守卫仍把“三角面 + `none`”判为非法（`member-corners-triangle-behavior-unsupported`），UI 也因此不提供该选项。这使算法能力与可用性不一致：三角只导荷在派生层能算，却在文档层建不出来。
3. 这个限制的原始理由是“45° 屈服线按矩形四边推导”，该理由在通用导荷（ADR-0077）落地后已不再成立。SAP 的 `Section=None` 面积对象同样不以四边形为前提。

## 决策

### 1. 允许三角只导荷面

`surface.behavior = 'none'` 允许 3（三角）或 4（四角）个角点。只导荷面仍不派生单元、不参与刚度；荷载按 `transfer`：

- `frames` + `auto` / `two-way`：三角形按形心划分分配到三条边；
- `frames` + `one-way`：沿面积局部 1 轴的条带法；
- `joints`：3 个角点的面积一致节点力；
- `shell`：仍然非法（只导荷面没有壳单元）。

`tension-membrane` 的三角面限制不变：内核只有四边形 TL 膜（`tension-membrane4`），三角面继续显式拒绝 `surface-tension-membrane-triangle-unsupported`。

### 2. 删除过时的校验 / 守卫，而不是绕过

- 文档校验删除 `member-corners-triangle-behavior-unsupported`；
- 派生 `elementTypeFor` 删除三角 `none` 专用拒绝函数；`none` 仍由正常的只导荷分支跳过，直接调用默认规则时仍由 `surface-behavior-none-no-element` 显式拒绝；
- `struct-edit` 的 create / update 守卫同步删除该错误分支；
- 工作台属性面板、指定对话框、S2K 绘制 / 自动成面不再为三角面隐藏 `none`。

### 3. S2K 与旧错误码

- 三角只导荷面按与四角只导荷面相同的 `Section=None` 导出；U2F 的 `DistType` 按 transfer 映射为 `"One way"` / `"Two way"`。导入器还原 3 角只导荷面并保持 `transfer`。
- `member-corners-triangle-behavior-unsupported`（文档校验）与 `surface-triangle-behavior-unsupported`（派生）不再作为错误码产出；AI 手册里的旧错误码说明同步删除。

## 被否方案

1. **只在 S2K 导出器里补三角 None，不放开文档校验**：外部 S2K 的三角 `Section=None` 导入后会被文档校验拒绝，模型仍无法保存 / 编辑，端到端不成立。
2. **把三角只导荷近似成四角只导荷**：会改变几何与导荷面积，且无法解释多边形边。宁可让算法按真实 3 角点工作。
3. **同时放开三角张拉膜**：内核只有四边形 TL 膜，算法不支持；只放开 `none` 与既有张拉膜边界一致。
4. **保留一个“三角 none 仅导入允许、UI 不允许”的旁路**：行为不一致，且任何后续编辑都会再次触发守卫；直接让文档层和 UI 同一口径。

## 后果与边界

- 以前被判 error 的三角 `none` 文档现在合法；旧文档不需要迁移，含此类记录的文档不会再因该错误被拦截。
- 三角只导荷的荷载分配按 ADR-0077：双向为形心划分、单向为局部 1 轴条带；任意四边形 / 三角形的 SAP 精确数值对拍仍按 ADR-0077 的 P5 边界保留。
- 张拉膜、只导荷的 `target='shell'`、温度 / 应变不适用能力继续显式拒绝，不因本次放开而改变。
- S2K 的 `target='joints'`、工况 / 组合 / 温度荷载仍不在导出范围，是独立缺口。

## 关联

- [ADR-0077](0077-general-surface-load-transfer.md)：通用面荷载导荷与导荷目标
- [ADR-0046](0046-triangular-plate-membrane-integration.md)：三角板 / 膜与当时的 `none` 限制
- [ADR-0055](0055-s2k-export.md)：S2K `Section=None` 与 U2F 导出
- [ADR-0088](0088-split-load-ribbon-entries-by-target.md)：面导荷载 / 面荷载入口
