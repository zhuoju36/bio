# 结构对象三维变换（移动/旋转/缩放）设计

> 背景：文档里**节点 joint 不是实体**，是构件端点/面角点/体块顶点/连接端点/孤立锚点
> 按坐标（1e-6）合并出来的坐标簇；构件自己拥有几何。三维变换必须以**节点簇**为
> 操作单位，否则共享节点会被拆散。

## 1. 核心语义

### 1.1 三种目标粒度
| 选择 | 展开为 |
|---|---|
| 构件 | 其控制点（frame points / surface corners / solid vertices）对应的节点簇 |
| 节点 | 该坐标簇 |
| 整模型/编组 | 全部节点簇 |

### 1.2 联动 vs 分离（必须让用户选，默认联动）
- **联动**：移动一个节点簇 → **所有引用该坐标的对象**一起动（选中的构件、未选中但共享该节点的构件、连接、刚性连接、孤立锚点）。共享关系保持。
- **分离**：只改**选中对象**的引用坐标；未选中对象留在原坐标 → 共享节点被拆成两个。
  - 用于"把一根梁从柱顶挪开"这类操作；UI 必须明确提示"将拆散 N 个共享节点"。

### 1.3 支座/荷载/编组引用
- 支座、端部荷载锚在**构件端**：构件端随节点走，它们自动跟随（无需单独改）。
- `DocumentLink`/`DocumentRigidLink` 的 positions 若端点坐标被移动 → 跟随（联动）或仅选中的跟随（分离）。
- **`Group.nodeRefs` 必须重写**：节点引用是坐标，坐标变了旧引用会悬空（P7.4 的 warning）。变换命令要同步更新所有组的 nodeRefs。
- 编组成员（构件 id）不变；阶段/工况/组合不变。

### 1.4 变换矩阵与实现
统一用 4×4 仿射矩阵：
```
T = 平移 | 绕任意轴旋转（Rodrigues）| 均匀缩放（s>0）
```
- **禁止零/负缩放**（镜像单独作为"镜像"操作，需二次确认并检查荷载方向/局部轴语义）。
- 缩放只作用于**几何坐标**，不缩放截面尺寸/材料参数/荷载幅值（工程语义：缩放模型位置，不是缩放设计参数）；UI 明确写。
- 旋转：整根构件刚性旋转；`beta`（截面绕杆轴转角）保持不变；节点局部轴（支座 axes）不随几何旋转自动转（需用户显式改）。

## 2. 数据流

```
选择（构件/节点/编组/全部）
  → 展开为节点簇集合（按 nodeKey 去重）
  → 计算 pivot（选择包围盒中心 / 指定点 / 全局原点）
  → 用户输入或 gizmo 产生矩阵 M
  → 预览（纯前端 overlay，不写文档）
  → 提交：store.transformJoints({ joints, M, mode: 'linked'|'detach' })
       ├─ 重写构件几何（points/corners/vertices）
       ├─ 重写 link/rigidLink positions（联动时全部；分离时仅选中）
       ├─ 重写 isolatedNodes
       ├─ 重写所有 Group.nodeRefs（坐标引用）
       ├─ 支座/荷载锚点随构件端
       └─ 一步撤销；写前 validateProjectDocument 预检（零长度/重复/悬空）
  → 失败：整条命令回滚，文档与撤销栈不变
```

## 3. UI 建议

### 3.1 交互
- **数值面板**（主路径）：变换对话框显示 pivot、轴、角度/位移/比例、单位（m/mm、deg）、联动/分离、影响预览（N 节点/M 构件/K 连接/J 组引用）。
- **Gizmo**（次路径）：选择包围盒中心显示移动/旋转/缩放三种手柄；拖拽时 overlay 预览，松开提交；Esc 取消。
- **快捷键**：G/R/S + X/Y/Z 轴锁 + 角度/网格吸附（15°、100/500/1000 mm）；后续再做。
- **吸附**：网格、节点吸附、轴/面约束、正交；显示当前吸附值。

### 3.2 预览与提交
- 预览只改 GPU/视口 overlay，不发 `document-changed`、不占撤销步。
- 一次手势/一次对话框确认 = **一条命令 = 一步撤销**。
- 提交前显示影响摘要；联动模式下列出"未选但共享节点的构件 N 根将跟随"。

## 4. 服务端/契约

### 4.1 Store 命令
- 现有 `moveJoint(from, delta)`、`translateMembers({ids, delta})`（P7.5）已覆盖平移/节点移动。
- 新增/泛化：`transformJoints({ jointKeys | points, matrix, mode })`、`rotate({ ids, pivot, axis, angle, mode })`、`scale({ ids|all, pivot, factor })`。
- 一条命令完成全部重写；失败回滚；返回分类计数。

### 4.2 API
`POST /api/struct/transform`
```jsonc
{
  "kind": "translate" | "rotate" | "scale",
  "targets": { "memberIds": [..] } | { "joints": [[x,y,z],..] } | { "all": true },
  "pivot": [x,y,z],            // rotate/scale
  "axis": [x,y,z],             // rotate
  "value": 1.0,                 // 位移 m / 角度 deg / 比例
  "mode": "linked" | "detach"   // 默认 linked
}
```
响应：`{ ok, counts:{joints,members,links,rigidLinks,isolatedNodes,groupRefs}, issues }`；锁定 422、求解中拒绝。

### 4.3 AI 工具
- `struct.rotate_members` / `struct.scale_model` / `struct.transform_selection`（与 `translate_members` 对称）。
- 描述写清联动/分离、单位、pivot；手册同步（`check:ai-tools`）。

## 5. 边界与陷阱（必须在实现/验收里覆盖）

1. **联动 vs 分离**：共享节点是核心语义，测试两种模式。
2. **Group.nodeRefs 重写**：漏了会让组里的节点引用悬空（P7.4 warning）。
3. **支座/荷载跟随**：锚在构件端的自动跟随；不要重复移动。
4. **零长度/重合**：变换后构件端点重合 → 文档校验 error，命令必须整条回滚。
5. **缩放**：只缩几何；截面/材料/荷载不变；禁止 0/负比例（镜像单列）。
6. **旋转轴/单位**：角度 UI 用度、文档内部 rad；轴必须非零向量。
7. **锁定/求解中**：422/拒绝；AI 同样。
8. **大选择性能**：节点簇去重 O(n)；重写文档结构共享；预览不写文档。
9. **视图/结果**：变换后 inputHash 变、结果过期；旧结果不得引用。
10. **撤销标签**：`移动 N 个节点` / `旋转 N 个构件` / `缩放模型 ×2`。

## 6. 分期

- **T1（核心语义）**：`transformJoints` + linked/detach + nodeRefs 重写 + 单测（p131 基础）。
- **T2（UI 数值面板）**：选择 → 变换对话框（移动/旋转/缩放、pivot、吸附）+ p131 真机验收。
- **T3（Gizmo）**：视口手柄与拖拽预览（交互层，工程量较大）。
- **T4（AI 工具）**：rotate/scale/transform_selection + 手册。
- **T5（镜像/阵列）**：负比例镜像、线性/环形阵列（复用同一矩阵命令）。

## 7. 与既有命令的关系

| 现有 | 关系 |
|---|---|
| `moveJoint`（P7.5） | 单节点平移；可保留为 `transformJoints` 的特例/语法糖 |
| `translateMembers`（P7.5） | 整体/子集平移；与 transform 的 translate 合并实现 |
| `update_member.points` | 单构件端点编辑；不适合整体变换（会拆共享节点） |
| `rotateMembers`（提议） | 归入 transform 的 rotate |
