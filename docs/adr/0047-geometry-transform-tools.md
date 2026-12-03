# ADR-0047 结构对象三维变换（平移 / 旋转）、联动语义与 AI 工具

- 状态：**accepted（P7.9 范围，2026-11-27）**
- 后续：**引用同步的字段形状已被 [ADR-0056](0056-struct-document-v7-joints-first.md) 取代**
  （P20 起变换 / 复制 / 阵列 / 镜像按 v7 joint id 原生执行；本 ADR 里的
  `points/corners/vertices`、`nodeRefs`、`isolatedNodes` 是 v6 口径，保留为当时的决策记录）
- 关联：[ADR-0016](0016-llm-as-caller.md)（LLM 是一等调用方）、
  [ADR-0017](0017-struct-core-and-specializations.md)（三层数据 / inputHash 过期）、
  ADR-0028（构件按维度命名）、
  [ADR-0035](0035-generic-explicit-groups.md)（通用编组：成员在对象侧、节点按坐标引用）、
  [ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)（P7.5 几何移动：`moveJoint` /
  `translateMembers` / `struct.list_joints`；术语 lint：节点 joint vs 结点 node）
- 设计：[docs/architecture/geometry-transform-design.md](../architecture/geometry-transform-design.md) §1–§11
- 交付：`packages/bio-struct-model`（`transformSelection` / `previewTransform`）、
  `examples/bio-demo-web`（`POST /api/struct/transform`、AI 工具、数据源桥接）、
  `packages/bio-plugin-struct-workbench/client`（数值面板 + 功能区命令 + i18n）、
  `docs/ui-mockups/real/p131-acceptance.mjs`（真机验收）

## 背景

P7.5（ADR-0043）只给了两条几何命令：`moveJoint`（移动一个坐标簇）与
`translateMembers`（整体 / 子集平移）。它们解决"整体挪一下"，但表达不了：

1. **旋转**——"把这一榀绕竖轴转 90°"没有任何工具能做；用逐根 `update_member`
   改端点会碎成 N 步历史、并把共享节点全部拆散；
2. **联动 / 分离的用户选择**——P7.5 的子集平移等价于"只改这些构件"（强制分离），
   但用户常常想让共享的柱顶跟着走（联动）。两种意图都存在，必须让用户选，
   而且要一次说清"会拆开几个共享节点"；
3. **引用同步**——手改坐标不会重写 `Group.nodeRefs`（组节点成员按坐标保存，
   P7.4），坐标一变旧引用就悬空（只报 warning）；也没有一个入口把"构件几何 +
   连接端点 + 组引用"作为一条原子命令一起改；
4. **影响预览**——"移动 N 构件 / 拆开 M 处共享节点 / 与 K 个节点合并"是几何推导
   的结果，界面不能自己算（两套规则必然漂移）。

## 决策

### D1 操作单位是**节点簇**；三种联动策略 `auto` / `linked` / `detach`

`transformSelection({ kind, targets, mode?, delta?, pivot?, axis?, angle? })` 先把
`targets` 展开成节点簇集合（按 `nodeKey` 1e-6 m 去重），再按 `mode` 决定每个
坐标上"哪些引用改坐标"：

| `mode` | 判定 |
|---|---|
| `auto`（缺省） | 该坐标被显式选中 → 全部引用联动；引用该坐标的**分析对象**（构件 / Link / 刚性连接）全部在选中集 → 整块刚性移动；只有部分 → 只改选中对象的引用（拆开共享节点） |
| `linked` | 该坐标上任一对象被选中 → 该坐标上的**全部**引用一起移动 |
| `detach` | 只改选中对象的引用；未选中的留在原坐标 |

- `auto` 与 `detach` 在"部分选中"分支上**同义**（这是设计文档 §8.2 的定义：
  auto 的部分选中分支就是拆开）。两者都保留：`detach` 是用户/脚本"不必推断自动
  规则"的显式写法，`auto` 是界面默认。
- **孤立锚点**（`isolatedNodes`）不参与"是否全选"的判定，它跟随所在坐标簇：
  它是绘图锚点、不是分析对象，留在旧坐标只会让人以为那里还有一个节点。
- 显式选中节点（`targets.points` / `jointKeys`）= 移动该节点（其全部引用），
  这条原则不因 `mode` 改变（设计文档 §8.1）。

### D2 矩阵：平移 / 绕任意轴旋转（Rodrigues），角度用**度**

- 平移：`delta`（米，全局坐标）；
- 旋转：`angle` 用**度**、右手定则为正，`axis` 是任意非零向量（内部归一化）；
  文档层没有"旋转角"这种持久字段，所以这条命令不需要在文档里存 rad，边界统一用度
  比"界面用度、接口用弧度"少一层换算错误；
- `pivot` 省略 = **参与变换的节点簇包围盒中心**（数值面板默认"绕自己转"）；
  显式 `[0,0,0]` 才是绕全局原点；
- 旋转整根构件时端部刚臂 `offsets`（全局坐标向量）**一起转**（端面必须跟着构件转）；
  只移动一端（拆开）时不转——那时构件形状已经变了，转偏移没有几何意义；
- 90° / 180° 等右角的 `cos`/`sin` 吸附到精确值（阈值 1e-15），避免把 `(3,0,4)`
  写成 `(1.8e-16,3,4)`；`beta`（截面绕杆轴转角）不变、支座局部轴不自动旋转
  （设计文档 §9）。

### D3 重写范围：一条命令改完全部引用，失败整条回滚

一条 `transformSelection` = 一步撤销，重写：

- 构件几何（`points` / `corners` / `vertices`；旋转时刚性变换的 `offsets`）；
- `DocumentLink.positions` / `DocumentRigidLink.positions`；
- `isolatedNodes`（跟随所在坐标簇；合并后按坐标去重）；
- **所有 `Group.nodeRefs`**：坐标引用改成新坐标（沿用 `normalizeNodeRefs` 的
  量化 / 去重 / 排序），否则 P7.4 的 `group-node-ref-dangling` 会立刻出现；
- 支座与节点荷载锚在**构件端**（`SupportTarget` 只允许 `member-end`），构件端随
  节点走，因此它们自动跟随——**不重复移动**，也不改荷载幅值 / 方向。

写前用 `validateProjectDocument` 比较**新引入**的 error（零长度构件 / 几何退化 /
重复或悬空引用）：有则整条拒绝，文档与撤销栈都不变。只比较"新增"而不是"全部
error"，是为了让 editable 打开的坏文档也能被变换修好（与 P7.5 同一口径）。

### D4 计数口径写死在类型旁边（`TransformCounts`）

`joints` / `members` / `points` / `links` / `rigidLinks` / `isolatedNodes` /
`groupRefs` / `splitNodes` / `mergedNodes`：

- `joints` 数**坐标真的变了的节点簇**（落在旋转轴 / 移动量为 0 的簇不算）；
- `points` 数构件控制点**引用**（面 `points[0]` 与 `corners[0]` 是同一点但分属
  两个字段，两处都写、计 2——与 `GeometryMoveCounts` 同一口径）；
- `splitNodes` 数被拆开的簇（部分引用走了、部分留下），`mergedNodes` 数变换后与
  未移动节点重合、按 1e-6 m 合并到已有精确坐标的簇。

计数是撤销标签、界面预览与 AI 提案卡共用的唯一来源：标签
`移动 2 个构件（拆开 3 节点）` / `旋转 1 个构件` 都由它与 `kind` 生成。

### D5 影响预览与服务端同源：`previewTransform` + `dryRun`

`previewTransform(document, command)` 与 `transformSelection` 共用同一个
`planTransform`（纯函数），只返回计数 / warning / `blocked`（"应用会被拒绝"的
error 清单）而不写文档、不占撤销步。HTTP 用同一个端点：

```
POST /api/struct/transform   { kind, targets, mode?, delta?, pivot?, axis?, angle?, dryRun? }
  → { ok, action, kind, counts, warnings, issues, blocked?, dryRun? }
```

- `dryRun` 只算不写、不记历史、不发 `document-changed`；锁定期间**仍可用**
  （预览不是编辑）；
- 普通调用走 `service.edit()`（撤销栈 / `document-changed` / 与求解互斥），
  锁定 **422**（与 P7.5 几何移动、groups、dxf-apply 同约定）、求解中 409、
  内容级失败 400 + `{ ok:false, issues }`。

### D6 UI：数值面板（主路径），Gizmo 不在本轮

工作台客户端 `transform-dialog.js` + `transform-commands.js`：

- 建模页「变换」组两条命令「移动…」「旋转…」，选中构件 / 节点 / 连接后启用，
  空选禁用并说明原因；锁定 / 求解中禁用（`run` 仍二次拦截）；
- 移动 tab：ΔX/ΔY/ΔZ（m / mm 切换，已填数值按比例换算）或"移动到点（选择包围盒
  中心）"；旋转 tab：pivot 三态（包围盒中心 / 原点 / 指定点）、轴（X/Y/Z/自定义）、
  角度（度）；
- 联动三态下拉；影响预览 = `previewTransform`（防抖 200 ms）→
  "移动 2 个构件、3 个节点；拆开 2 处共享节点；与 1 个已有节点合并"；
  `blocked` 非空时禁用「应用」并显示原因；
- 应用成功才关窗 + `reload()` + 回执（`移动 1 个构件（拆开 2 节点）`）；Esc / 取消
  不写任何东西；选中保持。

### D7 AI 工具：`struct.rotate_members`；`translate_members` 增可选 `mode`

- `struct.rotate_members`：`ids?`（省略 = 整个模型）、`axis`（必填）、`angle`（必填，
  度）、`pivot?`、`mode?`；描述写明单位 / pivot 默认 / 手性 / 共享节点语义 / 不做镜像；
- `struct.translate_members` 增可选 `mode`：**省略 mode 保持 P7.5 语义**（只改这些
  构件，连接与锚点不动，历史标签"整体平移模型 / 平移 N 个构件"不变，p125 验收
  继续成立）；给 `mode` 才启用节点簇语义并返回 joints / splitNodes / mergedNodes /
  groupRefs；
- 两者都走 `transformRequest`（与 HTTP 同一条链），预览用 `previewTransform`，
  历史标签由 `transformCommandLabel` 生成；
- 手册 [docs/ai-tools/geometry-move.md](../ai-tools/geometry-move.md) 重写为
  "几何移动与旋转"，`pnpm check:ai-tools` 通过（26 工具 / 10 主题）。

### D8 镜像**不做**（本轮范围调整）；缩放 / 阵列 / Gizmo 同样不做

用户在本轮明确**移除"原地镜像变换"**。原因是手性：

- `frame` 反射后局部 x 轴反向，要保持右手系必须**交换 i/j**（或 beta 取反 +
  调整 offsets）——规则本身可以冻结，但槽钢 / 角钢 / Z 形等非对称截面无法用单一
  beta 精确镜像，需要新建镜像截面；
- `surface` 反射后角点顺序变左手，必须**反转角点顺序**才保持法向，否则面压方向反；
- `solid` 反射使 Jacobian 变负，v1 只能显式拒绝（否则负体积静默算错）。

这些都要求"几何 + 手性 + 截面定义"三处同时改，而产品里镜像更常见的形态是
**镜像复制**（复制一份并反射、生成新 id，还要定义支座/荷载是否复制）。因此本轮
**显式拒绝** `kind: 'mirror'`（store 与 HTTP 都给可操作消息，指向后续的镜像复制），
后续任务以 "mirror-copy" 形式实现，复用本 ADR 的矩阵 / 计数 / 预检框架。

缩放（只缩几何、不缩截面/材料/荷载）与阵列同样留待后续；Gizmo 是交互层的大工程，
本轮只做数值面板（设计文档 §6 的 T2），两者未来必须共用 D1/D4 的判定与计数。

## 后果与取舍

- **正面**：旋转有了唯一正确入口；"拆开共享节点"从隐性副作用变成显式、可预览、
  可计数的用户选择；`Group.nodeRefs` 不再因几何变换悬空；UI / AI / HTTP 共用同一份
  判定（`planTransform`），不会出现"预览说拆 2 处、实际拆 3 处"。
- **代价**：`transformSelection` 一次要扫全文档建节点索引（O(节点数)），预览也要
  走一次 HTTP；对 10 万构件级模型，一次变换的 plan 与派生同量级，可接受但不再"零成本"。
  预览请求做了 200 ms 防抖与竞态保护（旧响应不覆盖新参数）。
- **兼容**：`translateMembers` 行为与历史标签**逐字不变**（p125 验收仍通过）；
  新语义只在新字段 `mode` / 新命令里出现。`hashAnalysisModel` 不用改：几何字段本来
  就在规范化序列化里，变换让 `inputHash` 变、旧结果自动过期。
- **已知边界**：变换不旋转荷载方向（全局方向分量不变）；支座局部轴不自动转；
  非整数角度的旋转仍有 ~1e-16 级尾差（右角已吸附）；镜像复制、缩放、阵列、Gizmo
  不在本轮。

## 落地与验收

- 单测：`packages/bio-struct-model/src/store-transform.test.ts`（25 条：auto 两分支 /
  linked / detach / 显式选节点 / 旋转保长与合并 / nodeRefs / 连接 / 撤销 / 回滚 / 预览 /
  参数校验）；`examples/bio-demo-web/src/struct-transform-api.test.ts`（8 条）；
  客户端 `client/test/transform-dialog.test.js`（22 条）；AI 工具
  `struct-tools-edit.test.ts` 增 6 条（rotate / mode / 参数校验 / schema）。
- 真机：`docs/ui-mockups/real/p131-acceptance.mjs` 86/86 PASS（自起隔离服务、真
  Chromium；截图 p131-01…07；日志 `p131-verify-log.txt`）。
