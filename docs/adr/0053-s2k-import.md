# ADR-0053 SAP2000 `.s2k` 导入——TABLE 文本映射、SI 换算与整份替换语义

- 状态：**accepted（P7.17，2026-11-27）**
- 关联：[ADR-0017](0017-struct-core-and-specializations.md)（三层数据 / `nextId` / inputHash）、
  [ADR-0020](0020-load-patterns.md)（荷载样式 → 工况 → 组合；本期只导入样式与荷载）、
  [ADR-0024](0024-load-cases-as-analysis.md)（工况即分析；本期不导入工况）、
  [ADR-0045](0045-frame-surface-sections-split.md)（框架 / 面截面两个集合、共享 id 空间）、
  [ADR-0031](0031-dxf-import.md)（DXF 导入的"预览 / 应用两阶段 + 写入前校验候选文档"范式）、
  [ADR-0035](0035-generic-explicit-groups.md)（通用显式编组：成员挂对象侧）
- 设计：[docs/p7.17-sap2000-s2k-import.md](../archive/deliveries/p7.17-sap2000-s2k-import.md)
- 交付：`examples/bio-demo-web/src/s2k-import.ts`（解析 / 映射 / 请求）、
  `examples/bio-demo-web/server.ts`（`POST /api/struct/import-s2k`）、
  `packages/bio-plugin-struct-workbench/client/s2k-import-dialog.js` + `file-commands.js`（文件页命令与对话框）、
  `docs/ui-mockups/real/p142-acceptance.mjs`（真机验收）、
  `docs/p7.17-s2k-delivery.md`（交付说明）

## 背景

用户要求导入 SAP2000 的模型交换文件 `.s2k`（35 MB 样例，`samples/shantou.s2k`，
用户提供、`samples/` 已 gitignore、**不入库**）。

`.s2k` 是纯文本、按 `TABLE:` 分块的数据库表导出，和 ETABS `.e2k` 同族：

```
File <path> was saved on …
TABLE:  "PROGRAM CONTROL"
   ProgramName=SAP2000   Version=23.0.0   CurrUnits="N, mm, C"
TABLE:  "JOINT COORDINATES"
   Joint=1   CoordSys=GLOBAL   XorR=0   Y=0   Z=0
   …
```

两个格式事实决定了所有设计：

1. **导出的是"选中的数据库表"**（CSI 文档明确），所以表集合不保证齐全：
   导入必须按表名识别、缺表降级并说明，不能假设固定表序列。
2. **值可带引号、长行以 ` _` 续行、同一行是 `Key=Value` 序列**：
   解析器必须按 token 而不是按固定列宽/列序读；否则表增删一列就静默错位。

样例规模（87 张表，`CurrUnits=N, mm, C`）与本期范围：

| 表 | 行数 | 处理 |
|---|---|---|
| `JOINT COORDINATES` | 5762 | 节点坐标（mm→m） |
| `CONNECTIVITY - FRAME` | 17392 | 框架 → `DocumentMember(kind:'frame')` |
| `CONNECTIVITY - AREA` | 8083（8152 物理行，69 行续行） | 三角 / 四角面 |
| `MATERIAL PROPERTIES 01 / 02` | 13 | 材料（name/kind/E/ν/密度/αT） |
| `FRAME SECTION PROPERTIES 01 / 05` | 88 / 6 | Pipe / Box / SD / Nonprismatic |
| `AREA SECTION PROPERTIES` | 5 | 面截面（厚度） |
| `FRAME / AREA SECTION ASSIGNMENTS` | 17392 / 8083 | 构件 → 截面 / 材料 |
| `JOINT RESTRAINT ASSIGNMENTS` | 48 | 支座（锚构件端点） |
| `FRAME RELEASE / LOCAL AXES` | 266 / 73 | 端部释放 / beta |
| `LOAD PATTERN DEFINITIONS` | 6 | 荷载样式 |
| `JOINT LOADS - FORCE` / `FRAME LOADS - DISTRIBUTED` / `AREA LOADS - UNIFORM` | 188 / 2496 / 19 | 荷载 |
| `GROUPS 1 / 2 / 3` | 19 / 25836 / 19 | 显式编组（只收 Frame / Area） |
| `LOAD CASE / COMBINATION / DIAPHRAGM / LINK / CABLE / TENDON / OVERWRITES` | 18 / 682 / 23 / 60 / 1 / 1 / 17392 | 明确不导入（计数 + 示例） |

## 决策

### D1 解析：表名归一化 + token 化键值 + 续行，而不是固定列

`parseS2k(text)` 返回 `Map<归一化表名, { name, rows: [{ values, line }] }>`：

- **表名**：大写、压多余空格；查找时"精确名 → 以 `名字 -` 开头的后缀表中最短的一个"。
  不能接受任意前缀：`AREA LOADS - UNIFORM TO FRAME` 也以 `AREA LOADS - UNIFORM `
  开头，把它当成 `AREA LOADS - UNIFORM` 会静默读错一张表。
- **行**：一行是 `Key=Value` 序列；值带引号时保留内部空格（`Notes="a b"`）。
  键重复时**保留首个**（后值覆盖前值会让前一个字段静默消失）。
- **续行**：物理行尾的 `_` 在**引号外且为独立 token** 时才是续行标记
  （`Key=abc_` 里的 `_` 是值的一部分）。
- **大小写容错**：键名先原样查、未命中再忽略大小写（SAP 各版本大小写不一致的
  字段名不要求用户改文件）。
- 非 S2K / 空文件 → `S2kParseError`（HTTP 400），不是"导入了 0 个构件"。

**被否**：按 `TABLE` 的列序 / 固定列宽解析。表由导出勾选决定，列的增删在
SAP 版本间真实发生；按列序读会把 `Material` 读成 `Section` 而**没有任何报错**。

### D2 单位：`CurrUnits` 白名单，其余 422 点名

样例 `N, mm, C`。文档层一律 SI（ADR-0017），换算只在导入层做一次：

| 量 | 换算（N/mm → SI） |
|---|---|
| 长度 / 坐标 | `mm × 1e-3` → m |
| 面积 / 剪切面积 | `mm² × 1e-6` → m² |
| 惯性矩 / 扭转常数 | `mm⁴ × 1e-12` → m⁴ |
| 截面模量（S/Z） | `mm³ × 1e-9` → m³ |
| E / G | `N/mm² × 1e6` → Pa |
| 力 / 力矩 | `N` / `N·mm × 1e-3` → N / N·m |
| 线荷载 | `N/mm × 1e3` → N/m |
| 面荷载 | `N/mm² × 1e6` → N/m² |
| 质量密度 | `UnitMass`（质量/体积）× `forceToN / lengthToM⁴` → kg/m³ |
| 重量密度 | `UnitWeight`（力/体积）× `forceToN / lengthToM³`，再除 `g = 9.80665` |

支持 `N | kN` × `mm | m` 四种组合；**其它单位一律 422** 并点名实际值
（`s2k-units-unsupported`）。不猜单位：猜错会让整模型差 1000 倍且不报错。

密度优先 `UnitMass`、缺失时用 `UnitWeight / g`。样例的 `STEEL` 材料
`UnitMass=0`、`UnitWeight=76.8`（显然把 kN/m³ 填进了 N/mm³），换算结果
~7.8e9 kg/m³ —— **按原值导入 + warning**（`material-density-implausible`），
不偷偷改成 7850：那是发明数据；若该模型启用自重，用户必须自己核对。

### D3 截面：形状 + 表内特性双轨，SD 用等效圆仅显示

- `Pipe` → `shape:'ring'`，`d=t3`、`t=tw`；
- `Box/Tube` → `shape:'box'`，`b=t2`、`h=t3`、`t=tw`。本仓库的箱形只有一个
  厚度；`tf ≠ tw` 时按 tw 显示并 warning，**刚度以表里的 A/J/I33/I22 为准**；
- `SD Section`（Section Designer）→ `shape:'circle'`（等效圆仅用于树/属性面板
  显示）+ 显式 `properties`（`A/TorsConst/I33/I22`，`I33→Iu`、`I22→Iv`），
  并给一条"真实轮廓不在 s2k 里"的 warning；
- `Nonprismatic` → `taper`：读 `FRAME SECTION PROPERTIES 05` 的
  `StartSect/EndSect`，用 05 表两侧引用的**已有截面**建 `stations: [{at:0}, {at:1}]`
  （不复制出两条重名截面）；`EI33Var=Parabolic` 等非线性变化只能按 `linear`
  近似，warning 明说结果会与 SAP 有差异；
- 形状不支持的截面（矩形 / 工字 / 槽钢 / 角钢…）**跳过并给 warning**：本库有
  这些形状（`rect/h/channel/angle…`），但 s2k 的对应列名与单位没有在本期核实，
  不猜；引用它们的构件只导入几何与材料。

`properties` 四项（A/I/J/Iu/Iv）任一缺失或非正 → 不写 `properties`，退回形状
公式并 warning；圆管 `2t ≥ d`、箱形 `2t ≥ min(b,h)` 的**几何不成立**直接跳过截面
（否则文档能打开、派生必失败）。

### D4 局部轴：按 SAP 的轴定义换算，不按设计文档字面的"2→y / 3→z"

设计文档 §4 写"`Dir=Local 2/3` 直接 → `local-y/local-z`"；实现**没有**照做，
因为与同一文档的 `I33 → Iu` 映射自相矛盾。推导：

- SAP 矩形截面的 `I33 = t2·t3³/12`，即 **3 轴平行于 `t2`（宽）**；对水平构件，
  竖向是 `t3`（高）→ SAP 局部 3 轴水平、局部 2 轴竖直（向上），与"局部 3 = 强轴"
  的行业约定一致；
- 本仓库 `u = e2` 恒在全局 XY 平面内（水平），`hDir = v = e3`；`Iu = ∫h²dA` 是
  绕 `u`（水平）的惯性矩 → `I33 → Iu` 只有在 **SAP 3 轴 ↔ 本仓库 u（local-y）**
  时才是同一个物理轴；
- 竖直杆 SAP 的默认轴不同（局部 2 平行全局 X）。由两端点显式构造：
  `SAP2/SAP3 = (+v, −u)`（非竖直）、`(+u, +v)`（竖直），`Angle` 绕 1 轴右手旋转。

因此：

- `Dir=Local 3` → 方向向量 `SAP3'`，投影到几何 `e2/e3` 得到 `local-y/local-z`
  两个分量（对一个方向通常只有一个分量非零）；
- `Dir=Local 2` 同理；
- `Gravity` / `Dir=X/Y/Z` → 全局向量直接投影到几何 `e2/e3`，**不**旋转 `beta`：
  本仓库的 `local-y/z` 是几何轴（`frameAxes`），`member.beta` 只旋转**截面**，
  不旋转单元轴（见 `bio-struct-model/src/derive.ts`）。按 `beta` 旋转全局向量会
  把 180° 构件的竖向荷载变成向上——样例里 73 根 `Angle=180` 的构件正是这种情况；
- 斜杆 / 竖杆上的 `Gravity` 有沿杆轴分量（`local-x`），本仓库线荷载只有局部 y/z：
  **整条跳过 + warning**（`frame-load-axial`，样例 1888 条），不静默丢一个分量；
- 只支持全跨（`DistType=RelDist` 且 `RelDistA=0/1`）；部分长度同样整条跳过
  （`frame-load-partial`，样例 8 条）。

**被否**：把 `Dir=Local 2/3` 按数字直接映射。样例里 472 条风荷载（`Dir=3`）会
被当成竖向荷载、`Gravity` 在 180° 构件上会反向——两者都不报错，只是算错。

> **P286 修订（supersedes 上面的 Gravity 处理）**：`Gravity` 改为**直接映射到文档层
> `direction: 'gravity'`**（q > 0 向下），不再折成全局 −Z / `global-Z` 再投影；
> 竖杆 / 斜杆的轴向分量由派生层折算成**等效端节点力**（IR `equivalentLoads`，
> `kind:'line-axial'`），导入不再整条跳过。导出侧 `gravity` 写 `Dir=Gravity`，
> round-trip 回到 `gravity`。`Dir=X/Y/Z` 的全局方向仍按上面的旧规则
> （含轴向分量时跳过 + `frame-load-axial`）。

### D5 支座 / 荷载锚点：构件端点，最低 id、i 优先

文档层的结点是派生产物（ADR-0017 §七），支座与结点荷载只能锚 `member-end`：

- 建框架时记录每个 joint 名 / 每个 `nodeKey` 上的构件端点，取**构件 id 最小、
  同 id 时 i 端优先**（与 P6.5 的规范锚点一致）；
- 同一坐标（`nodeKey`）上的多个 joint 支座：掩码按**并集**合并为一条
  （`support-mask-merged` warning）；不合并会触发 `support-target-duplicate`；
- 节点没有框架端点（只连面 / 孤立）→ 支座 / 结点力跳过并计数（`support-no-member` /
  `joint-load-no-member`）；结点力支持 `GLOBAL` 坐标系，其它坐标系跳过；
- 同节点同样式的多条结点力**求和**（SAP 的语义是叠加），求和后全零则不写。

### D6 ID 与整份替换

- 构件 id 按 S2K Frame / Area 顺序从 1 连续（`Frame 2147` 的 name 保留 SAP 编号，
  但文档 id 是导入顺序号）；截面 / 材料 / 支座 / 样式 / 编组各自从 1 连续；两类
  截面共享 id 空间（ADR-0045）；`nextId = max(all ids) + 1`。
- **apply = 整份替换**：构建全新 `ProjectDocument`（新 `guid`、`formatVersion` 当前、
  `units:'SI'`、`conventions` 当前、`specializations/codes` 为空），在写入前用
  `validateProjectDocument` 校验；有 error → 422 列 issues，一个字节都不写；
  通过后 `service.open(candidate)`（`service.open` 自身发 `struct/document-changed`）。
- **不是 `edit()` 命令，所以不压撤销点**；路由层在成功后调用
  `DocumentSession.recordOpen(..., { clear: true })` 清空旧文档的撤销 / 重做栈
  （与「打开文件」同一语义），并在响应 `session` 里说明。否则 Ctrl+Z 会"撤回"
  另一份文档的某一步编辑，甚至让导入悄悄消失。
- 锁定 / 求解中只拦 apply（422）：preview 不碰文档，锁定期间仍可看计划。

### D7 失败与降级：凡是没导入的都报出来

- 致命：不是 s2k（400）、单位缺失 / 不支持（422）、没有任何可导入构件（422）、
  候选文档有 error（422 + issues）。
- 降级：缺表 / 未知表（warning）、不支持的形状（跳过 + warning）、部分长度 /
  轴向线荷载 / 非 GLOBAL 结点力（跳过 + 按类计数 + 示例）、工况 / 组合 / 隔板 /
  Link / 索 / 腱 / 设计覆盖项（`skipped` 计数 + 示例）。
- 报告结构：`counts`（joints/frames/areas/members/materials/frameSections/
  surfaceSections/supports/patterns/loads/groups）、`units`、`bbox`、`tables{total,used,missing}`、
  `warnings[{code,message}]`、`skipped[{code,count,reason,examples}]`、`notes`。

### D8 规模与安全

- 原始文件上限 **64 MB**（样例 35 MB）：HTTP 层先按 `Content-Length` 挡 413
  （base64 上限 + 1 MB 余量），纯函数再按 base64 长度与解码后字节各挡一次。
- 解析 / 映射是同步纯函数；样例实测解析 ~1.3 s、映射 ~0.34 s、候选校验 ~0.4 s、
  整条 apply（含 48 MB base64 上传）~4.9 s。
- 请求体一次读入内存（35 MB 文本 + 48 MB base64），进程峰值在百 MB 量级。
- apply 是**一次整份替换**（没有增量合并），因此不存在"部分成功"；并发 apply 的
  v1 语义是"最后写入者生效"（对话框同一时刻只开一个；服务端没有多用户身份，
  与其它写路由一致）。

## 被否方案

1. **增量合并 / append 到当前模型**：s2k 的实体编号与当前文档无关，合并会制造
   "同一坐标两套构件"与 id 冲突；用户明确只要替换。
2. **导入工况与组合**：v4 起"工况即分析"（ADR-0024），SAP 的工况类型 / 续算 /
   组合语义和本仓库不是一一对应；静默映射会把"看起来能算"的工况算成别的。
   本期只导入样式与荷载，工况 / 组合按计数列在 `skipped`。
3. **把 >4 角面自动三角化**：s2k 不保证角点凸性 / 顺序，自动三角化产物无法与
   用户意图对照；本期跳过并计数（设计文档允许两选一）。
4. **非 3/4 角面按四角面解释**：静默丢一个角点会改变面刚度与导荷路径。
5. **忽略锁定 / 求解状态直接替换**：切换期间文档正在被派生 / 求解读取，
   换掉会造成"结果配错模型"的分裂状态。
6. **AI 工具入口**：文件导入属文件页（用户明确"本期不做 AI 导入工具"）。

## 后果

- 正向：35 MB / 25k 构件模型可在秒级导入，计数 / 警告 / 未导入类别全部可见；
  单位、轴系、支座锚点、编组都按本仓库契约落位，`/api/state` 派生 0 error。
- 代价 / 已知边界：
  - 样例有 1888 条 `Gravity` 线荷载落在斜杆 / 竖杆上，含轴向分量；**P286 起**
    这些荷载不再跳过：轴向分量由派生层按等效端节点力施加（节点平衡一致，
    杆件轴向内力分布是近似值，见上面修订）；
  - 8 条部分长度线荷载跳过；
  - `Nonprismatic` 的抛物线刚度变化按线性近似；
  - 不导入的 17392 条设计覆盖项 / 682 条组合等只给计数；
  - 不提供增量合并、S2K 导出与 AI 工具（非目标）。
- 回退：本 ADR 只新增一条端点与一个客户端对话框，删除即可回到"没有 s2k 导入"
  的状态；文档层 / 派生层没有为它改任何契约。

## P23 修订：直接构造 v7 文档 + 一步撤销

P21 之后 v7（joints 一等实体）是唯一文档格式。本 ADR 原文的导入产物仍是 v6
形状（`members[].points / corners`、`target:{kind:'member-end'}`、
`nodeRefs`）；当前实现已改为**直接构造 v7 文档**：

- `planS2kImport` 解析 `JOINT COORDINATES` 后建立 v7 `joints`（`Joint` 名为
  正整数时原样用作文档 joint id，其余按出现顺序发号），构件只写
  `members[].joints`；支座写 `SupportV7.joint`，结点力写 `NodalLoadV7.joint`，
  编组写 `GroupV7.jointIds`。
- **1 µm 坐标吸附**：同一坐标的多条源 joint 行合并成一个文档 joint（与
  `addJoints` 默认吸附同口径）；报告新增
  `counts.documentJoints` / `counts.mergedPoints`
  （`documentJoints + mergedPoints = counts.joints`，非法坐标行另计 warning）。
  合并是显式的：构件 / 支座 / 荷载都接到合并后的 joint，不静默改拓扑。
- **候选校验**用 `validateDocumentForOpen`（= `validateProjectDocumentV7` +
  内容层 v6 规则去重）；导入后的文档必须通过 v7 双水位线 / 拓扑 / 引用校验。
- **一步撤销**：apply 仍是整份替换（新 guid），但路由层把替换前后记成一步
  `replacement` 历史；Ctrl+Z 一次回到导入前（v7 快照，joints / nextJointId
  全量恢复），Ctrl+Y 回到导入结果。失败（候选 error / open 被拒）零写入、
  历史不动。
- **支座不再要求构件端点**：v7 支座锚 joint，`support-no-member` 这条降级
  被删除（没有构件连接的 joint 也能加支座）。
- **编组 Joint 成员**从"不导入"改为写 `group.jointIds`（GROUPS 2
  `ObjectType=Joint` 与 v7 同构）。

旧行为（v6 形状 / 最小 member id 规范锚点 / Joint 组丢弃 / 替换清空历史）不再
使用；`p7.17-sap2000-s2k-import.md` 中对应段落仅作历史记录。

## 2026-12-30 修订：preview 与 apply 同口径候选校验与根因报错

现场反馈：一份含 8,291 个面、17,917 根杆件的模型预览成功，点「确认导入」却报
`8291 个 member-section-missing`（首条构件 17918），看不到根因。

根因与修订：

- `planS2kImport` 的纯映射契约不变（缺截面赋值/截面定义时保留几何并给 warning）；
  但 v9 严格导入要求非只导荷面与普通杆件必须引用截面，原 warning 文案
  “已导入几何，截面留空”与实际必被拒的结果矛盾，已改为如实说明。
- 原 `preview` 跳过 `validateDocumentForOpen` 直接返回 `ok:true`；现改为
  **preview 与 apply 跑同一套候选校验**（纯函数、不碰 `service`、不写文档）。
  候选有 error 时 preview 同样返回 `422 s2k-candidate-invalid`（仍不需要已打开
  文档，锁定态也允许预览）。
- 失败响应新增聚合 message 与可选 `summary`（`errorCount` / 按错误码计数与示例 /
  `missingTables` / `rootCauses`）：当 `AREA SECTION PROPERTIES`、
  `AREA SECTION ASSIGNMENTS`、框架截面/赋值表或材料 01 表缺失时，首屏直接列出
  缺失表名与 SAP2000 导出勾选项建议，不再只甩出上万条逐构件 `member-section-missing`。
- 缺表检查 `expect(...)` 补入 `AREA SECTION ASSIGNMENTS` 与 `FRAME SECTION ASSIGNMENTS`；
  面截面 `Material` 缺失不再走 `invalidThickness += 0` 静默漏建，单独发
  `surface-section-material-missing` warning 并点名面截面。
- 增补**候选派生门禁**：preview 与 apply 在文档校验 0 error 后，再调
  `deriveAnalysisModelV8`（与 `/api/state` 同源）确认候选能派生出几何与分析模型；
  派生抛错返回 `422 s2k-candidate-derivation-failed`（preview 同样拦截），绝不写入
  工作台把 `/api/state` 变成空几何 + `derivationError`（三维视口空白、缩放到全部
  报“没有可缩放的模型”）。派生成功产生的 warning（如变截面特性插值近似）合并进
  `report.warnings`，随导入报告一起展示。

## 2026-12-31 修订：v10 Link 表与工字型 `t2b/tfb` / SD Section 单 I

本文 D7 把 `CONNECTIVITY - LINK`、`LINK PROPERTY DEFINITIONS`、`LINK PROPERTY ASSIGNMENTS`
列为“明确不导入（计数 + 示例）”，D3 只读 `t2/tf`；v10 起这两条均被取代：

- **Link 全套表导入**：读 `CONNECTIVITY - LINK`、`LINK PROPERTY ASSIGNMENTS`、
  `LINK PROPERTY DEFINITIONS 01–10`、`LINK FREQUENCY DEPENDENT PROPERTIES 01/02`、
  `LINK LOCAL AXES ASSIGNMENTS 1/2`；属性写 `linkProperties`，构件写 `linkPropertyId`，
  1 节点 Link 写 `linkGround: true`（详见 [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)、
  [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)）。
- **零长 Link 双身份**：两节点同坐标的 Link 必须保留两个独立 joint，不参与 1 µm 坐标吸附合并
  （详见 ADR-0102 D2）；这是上面 P23 修订“1 µm 吸附”的例外。
- **工字型不等翼缘**：`I/Wide Flange` 读 `t2/tf/tw/t3` 与 `t2b/tfb`；两列都缺按等翼缘 + info warning，
  只缺一列 / 数值非法按畸形行 warning 并跳过，不猜另一个。SD Section 的单 I 形状读
  `TopWidth/BotWidth/TopThick/BotThick` 并保真，多形状 / 旋转继续走等效特性 + warning。
- **失败策略**：未知 LinkType、缺必需分表、非法参数、悬空属性引用为候选文档 error，整份导入拒绝
  （新增错误码见 ADR-0102 D5）；不得静默按普通线性弹簧导入。已知表未知列仅 warning。
- `LINK PROPERTY DEFINITIONS` / `LINK PROPERTY ASSIGNMENTS` 不再计入 `skipped`；仅 P23 修订中
  “Link 在 v7 里是 `kind:'link'` 构件”的身份口径继续成立。
