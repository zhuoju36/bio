# ADR-0055 SAP2000 `.s2k` 导出——以导入器为契约的 TABLE 文本、形状映射与单位反算

- 状态：**accepted（P7.18，2026-11-27）**
- 关联：[ADR-0053](0053-s2k-import.md)（S2K 导入：TABLE 解析、单位白名单、局部轴换算）、
  [ADR-0017](0017-struct-core-and-specializations.md)（文档层 SI / 实体 id / 引用化截面）、
  [ADR-0037](0037-dxf-export.md)（DXF 导出：只读命令 + 直接下载的范式）、
  [ADR-0045](0045-frame-surface-sections-split.md)（框架 / 面截面两个集合）、
  [ADR-0035](0035-generic-explicit-groups.md)（通用显式编组：成员挂对象侧）
- 设计：[docs/p7.18-sap2000-s2k-export.md](../archive/deliveries/p7.18-sap2000-s2k-export.md)
- 交付：`examples/bio-demo-web/src/s2k-export.ts`（纯函数 / 请求）、
  `examples/bio-demo-web/src/s2k-import.ts`（新增 Rectangular / Circle / I-Wide Flange 读回）、
  `examples/bio-demo-web/server.ts`（`POST /api/struct/export-s2k`）、
  `packages/bio-plugin-struct-workbench/client/s2k-export-dialog.js` + `file-commands.js`（命令与对话框）、
  `docs/ui-mockups/real/p146-acceptance.mjs`（真机验收）、
  `docs/p7.18-s2k-export-delivery.md`（交付说明）

## 背景

P7.17 完成了 `.s2k` 导入（ADR-0053）。本期要求反过来：把当前 `ProjectDocument`
（SI）写成 SAP2000 可打开的 `.s2k` 文本，并在演示应用里提供命令 / 对话框 / 下载。

**核心验收是 round-trip**：导出的文本必须能被**本仓库的导入器**重新导入，
几何 / 材料 / 截面 / 支座 / 释放 / β / 荷载 / 编组不丢失、不悄悄变形。
因此全部格式决策的**第一顺位**不是"某个 SAP 版本的文档怎么写"，而是
"P7.17 的导入器实际读哪些表名 / 键名、怎么换算"。

样例 `samples/shantou.s2k`（35 MB，用户提供、`samples/` 已 gitignore、不入库）
仍是唯一的真实格式参照。

## 决策

### D1 表名 / 列名以**导入器实际读取的键**为唯一契约

导出 19 张 SAP 完整表名的表（`MATERIAL PROPERTIES 01 - GENERAL`、
`FRAME RELEASE ASSIGNMENTS 1 - GENERAL`、`GROUPS 1 - DEFINITIONS` 等）：

| 表 | 键（导出 → 导入器读回） |
|---|---|
| `PROGRAM CONTROL` | `ProgramName` / `Version` / `CurrUnits` |
| `JOINT COORDINATES` | `Joint` / `CoordSys` / `CoordType` / `XorR` / `Y` / `Z` / `GlobalX` / `GlobalY` / `GlobalZ` |
| `CONNECTIVITY - FRAME` | `Frame` / `JointI` / `JointJ` / `IsCurved=No` / `Length` |
| `CONNECTIVITY - AREA` | `Area` / `NumJoints` / `Joint1…Joint4` |
| `MATERIAL PROPERTIES 01 - GENERAL` | `Material` / `Type` / `SymType` / `TempDepend` |
| `MATERIAL PROPERTIES 02 - BASIC MECHANICAL PROPERTIES` | `Material` / `E1` / `G12` / `U12` / `A1` / `UnitMass` / `UnitWeight` |
| `FRAME SECTION PROPERTIES 01 - GENERAL` | `SectionName` / `Material` / `Shape` / `t3` / `t2` / `tw` / `tf` / `Area` / `TorsConst` / `I33` / `I22` / `AS2` / `AS3` / `S33` / `S22` / `Z33` / `Z22` |
| `AREA SECTION PROPERTIES` | `Section` / `Material` / `Thickness` / `BendThick` / `Type` |
| `FRAME / AREA SECTION ASSIGNMENTS` | `Frame` / `AnalSect` / `DesignSect` / `MatProp`；`Area` / `Section` / `MatProp` |
| `JOINT RESTRAINT ASSIGNMENTS` | `Joint` / `U1…R3=Yes/No` |
| `FRAME RELEASE ASSIGNMENTS 1 - GENERAL` | `Frame` / `PI…M3J` / `PartialFix=No` |
| `FRAME LOCAL AXES ASSIGNMENTS 1 - TYPICAL` | `Frame` / `Angle`（度）/ `AdvanceAxes=No` |
| `LOAD PATTERN DEFINITIONS` | `LoadPat` / `DesignType` / `SelfWtMult` |
| `JOINT LOADS - FORCE` | `Joint` / `LoadPat` / `CoordSys=GLOBAL` / `F1…M3` |
| `FRAME LOADS - DISTRIBUTED` | `Frame` / `LoadPat` / `CoordSys=Local` / `Type=Force` / `Dir=2\|3` / `DistType=RelDist` / `RelDistA/B` / `FOverLA/B` |
| `AREA LOADS - UNIFORM` | `Area` / `LoadPat` / `CoordSys` / `Dir` / `UnifLoad` |
| `GROUPS 1 - DEFINITIONS` / `GROUPS 2 - ASSIGNMENTS` | `GroupName`；`GroupName` / `ObjectType` / `ObjectLabel` |

表名带 ` - 后缀` 仍能被导入器的 `s2kTableOf`（按 `名字 -` 前缀匹配）读回；
`MATERIAL PROPERTIES 01` 等无后缀名在 SAP 里并不存在，所以不为了"看起来短"
而写非标准名。

**被否**：按某个 SAP 版本的列序写裸列、不写后半段列。导入器按 token 读键，
列序无关；但缺列（如 `I33`）会让 `propertiesFromRow` 静默丢掉特性，进而让
round-trip 丢刚度。

### D2 单位：复用导入器的 `unitScaleOf`，导出是"SI ÷ 同一批因子"

文件单位支持 `N, m, C` 与 `N, mm, C`（与导入器白名单一致）。导出不另写一份
换算表，而是调用 `unitScaleOf` 拿到 `lengthToM / areaToM2 / inertiaToM4 /
modulusToPa / lineLoadToNm / …`，把 SI 值**除以**这些因子：

| 量 | 导出（SI ÷） |
|---|---|
| 坐标 / 长度 / 厚度 | `lengthToM` |
| 面积 / 剪切面积 | `areaToM2` |
| 惯性矩 / 扭转常数 | `inertiaToM4` |
| 截面模量 S / Z | `sectionModulusToM3` |
| E / G | `modulusToPa` |
| 力 / 力矩 | `1` / `momentToNm`（力单位恒 N） |
| 线荷载 | `lineLoadToNm` |
| 面荷载 | `surfaceLoadToNm2` |
| 质量密度（`UnitMass`） | `unitMassToKgM3` |
| 重量密度（`UnitWeight`） | `unitWeightToNm3`（密度 × g） |

数值写 12 位有效数字（去尾零），远高于验收要求的 6 位；round-trip 实测相对
误差 ~1e-12。文件头 `File … was saved on export by BiO …` **不写真实时间**，
同一份文档两次导出逐字节一致（便于比对 / 缓存）。

密度同时写 `UnitMass` 与 `UnitWeight`（两者一致，导入器优先 `UnitMass`）；
材料 `G12` 由 `E/(2(1+ν))` 反算（导入器不读，SAP 需要）。

**被否**：在导出层再写一份"SI → 工程单位"的因子表。两处因子表必然漂移，
一处写错就会出现"导出的模型静默差 1000 倍"。

### D3 形状：五个列语义确定的原生形状 + SD Section 回退

| 文档 shape | SAP Shape | 列 |
|---|---|---|
| `ring` | `Pipe` | t3=d, tw=t |
| `box` | `Box/Tube` | t3=h, t2=b, tw=t, tf=t |
| `rect` | `Rectangular` | t3=h, t2=b |
| `circle` | `Circle` | t3=d |
| 等翼缘 `h` | `I/Wide Flange` | t3=h, t2=b, tw, tf |

> 2026-12-26 修正：SAP 的 `I/Wide Flange` 行还带下翼缘列 `t2b/tfb`。
> 导出器现补写 `t2b=t2`、`tfb=tf`（当前 I part 仍只表达等翼缘）；
> 不等翼缘保真见 [结构文档 v10 升级计划](../plans/struct-v10-asymmetric-i-section.md)。

其余（`channel` / `tee` / `angle` / `zed` / `polygon` / `composite`、
**不等翼缘 `h`**、原生几何不成立的回退）一律写 `SD Section` +
完整特性列（`Area/TorsConst/I33/I22/I23/AS2/AS3/S33/S22/Z33/Z22`）。

理由：

- 只有这五个形状有**真实样例或 SAP 标准列语义**作依据；`channel/tee/angle`
  的 `t2/t3/tw/tf` 确切含义没有可靠依据，猜错会静默改变截面几何；
- SD 行**刚度等价**（特性权威），SAP 仍能算；代价是 SAP 里显示为
  "Section Designer 截面"而不是真实轮廓——这与 P7.17 导入 SD 时"显示用等效圆"
  是同一个已知折衷；
- SD 行的 `Area/TorsConst/I33/I22` 四项必须齐全且为正，否则导入器
  `propertiesFromRow` 会跳过整条截面（round-trip 丢截面）。所以**特性算不出时
  跳过截面并警告**，不写半截行；
- 原生形状几何不成立（圆管 `2t ≥ d`、箱形 `2t ≥ min(b,h)`、H 形
  `h − 2tf ≤ 0`）时回退 SD；若也没有特性，跳过该截面与引用它的构件。

截面特性优先用 `section.properties`（用户 / 库给的权威值），缺失时用
`section-shapes.ts` 的内置形状注册表算；`composite` 缺 `properties` 时用
"第一个引用它的构件的材料"作参考模量计算并说明（同一截面被不同材料引用时
只能取一个快照）。

**被否**：给 `channel/tee/angle` 写原生 SAP Shape。列语义无依据，且本期导入器
也不需要读回（round-trip 走 SD 即可）；为"看起来像原生截面"冒静默改刚度的风险
不划算。

### D4 荷载：按导入器的方向定义**反解**

导入器（ADR-0053 D4）把 SAP 的局部 2/3 轴按 `beta` 旋转后投影到文档的
几何 `local-y/z`；导出的线荷载必须按同一公式反解，一条文档线荷载可能拆成
两条 SAP 行：

- 水平构件（`hypot(e1.x, e1.y) > 1e-9`，与导入器 `sapDefaultBasis` 同判据）：
  `Dir=2` 的值 = `−q_y·sinβ + q_z·cosβ`，`Dir=3` 的值 =
  `−q_y·cosβ − q_z·sinβ`；
- 竖直构件：默认基是 `SAP2=+u`、`SAP3=+v`，反解为
  `Dir=2 = q_y·cosβ + q_z·sinβ`、`Dir=3 = −q_y·sinβ + q_z·cosβ`。

重导入后按 `pattern + 构件 + direction` 求和，与原文档一致（单条荷载可能变成
两条分量荷载，但合力相同）。只支持 `local-y` / `local-z`：`global-*` 与
`local-x` 整条跳过并计数（文档派生也拒绝这些方向，不静默截断）。

面荷载支持 `gravity` / `global-Z` / `local-w`：前两者写 `CoordSys=GLOBAL`、
`Dir=Gravity`（`global-Z` 取反号，导入器两边都读回 `gravity`），后者写
`CoordSys=Local`、`Dir=3`；其它方向跳过并计数。按 `transfer.target` 分流：

- `shell`（含普通面缺省）→ `AREA LOADS - UNIFORM`；
- `frames`（含只导荷面缺省）→ `AREA LOADS - UNIFORM TO FRAME`，`DistType` 写
  SAP 的 `"One way"` / `"Two way"`；
- `joints`（角点一致节点力）没有对应 SAP 表面积荷载表，显式跳过；
- 旧文档 `auto` 的映射：矩形、`b/a ≥ 2` 且面积局部 1 轴为短边时写
  `One way`（与 BiO 的自动单向一致）；其余写 `Two way`。细长矩形但局部 1 轴
  为长边时 BiO 的自动荷载走长边，而 SAP 的 `One way` 只能沿局部 1 轴分配，
  因此按 `Two way` 近似并以 `area-load-auto-distribution-approximated`
  汇总 warning，不逐条刷屏。

节点力六个分量直写 `CoordSys=GLOBAL`。荷载样式只导出
`dead/live/wind/snow/seismic/temperature`（`DesignType=Dead/Live/Wind/Snow/
Quake/Temperature`）；`prestress` / `moving` 整条样式与其荷载跳过（SAP 的
DesignType 没有对应机制，导入器也不接受）。

### D5 支座 / 释放 / β

- **支座**：按构件端点 / 面角点的坐标合并成 joint（`nodeKey` 容差与导入器一致），
  同一坐标多个支座按掩码**并集**写一行（与导入器对重复 joint 的处理一致）。
  `supportPresetFixed` 解析 preset（`fixed/pinned/roller/one-way`）；
  `spring`（掩码 0）、沉降、局部轴、弹簧刚度都**跳过 / 警告**：s2k 的
  `JOINT RESTRAINT` 只能表达固定掩码。
- **释放**：只有确实有释放的框架写行；两端 6 自由度按导入器的 `RELEASE_KEYS`
  映射（`PI→ux … M3J→rz`），键名本身带端点（不能把两端数组混查）。
  两端同时释放同一平动 / 扭转（机构）跳过该构件的释放并计数。
- **β**：只对 `β ≠ 0` 写 `Angle`（弧度 → 度）；β=0 不写行（导入器也归一成
  "没有 β"）。

### D6 排除项：逐类 warning + 计数，不写"看起来对"的近似

**不导出**：体块（solid）、Link、刚性连接、变截面（taper，不写半截
`Nonprismatic`）、工况 / 组合、孤立节点。只导荷面不是排除项：它写
`AREA SECTION ASSIGNMENTS` 的 `Section=None`、`MatProp=Default`，几何仍进
`CONNECTIVITY - AREA`；到框架的面荷载写 `AREA LOADS - UNIFORM TO FRAME`。
到角点的面荷载仍不导出。导入器读 `Section=None` 时恢复
`surface.behavior='none'` 且不留 `sectionId`；读 U2F 时恢复
`transfer.target='frames'` 与 `DistType` 对应的 `one-way` / `two-way`。

变截面构件**整根跳过**而不是当常截面写：写常截面会让"看起来正常、刚度不对"，
这是比"少一根梁"更坏的失败模式。

刚臂偏移 / 集中塑性铰 / 支座弹簧 / 沉降 / 局部轴 / 编组的节点成员：**保留能
表达的部分 + 明确警告**（例如刚臂偏移仍写几何，但 SAP 侧没有偏移；编组只写
Frame/Area 成员）。

### D7 只读命令 + 请求语义

`POST /api/struct/export-s2k`，请求 `{ units?: 'm'|'mm' }`：

- 200 `{ ok:true, format:'s2k', filename, text, bytes, stats, bbox, warnings,
  skipped, notes }`；`text` 是 UTF-8 文本（不 base64），`bytes` 是 UTF-8 字节数；
- **锁定态 / 求解中照常导出**（只读，不写文档、不占撤销栈）；`locked` 参数
  只用于把这条决策显式化并由单测钉住；
- 400：请求体非对象 / `units` 非法；409：没有打开文档；422：空模型
  （`s2k-nothing-to-export`，带 skipped 明细）；503：profile 没装配工作台；
- 请求体只是选项（几百字节），1 MB 上限只挡畸形请求。

## 后果 / 遗留

1. **SAP 侧未做真机打开验证**（本机无 SAP2000）。round-trip 以本仓库导入器为准；
   表名 / 键名 / 数值都按导入器契约写，但"SAP 能打开且几何完全一致"只能由
   有 SAP 的用户最终确认。
2. SD Section 回退在 SAP 里显示为 Section Designer 截面；形状不是真实轮廓，
   刚度由特性列保证。
3. `channel/tee/angle` 的原生 SAP 列语义未核实，本期不写原生形状。
4. 线荷载在 β≠0 时会拆成两条 SAP 行；重导入后是两条分量荷载（合力一致）。
5. ~~支座 / 节点力在重导入时按"同一节点上构件 id 最小、i 端优先"重新锚定~~
   ——P23 起导出直接写 joint（见「P23 修订」），重导入后锚点不变。
6. ~~编组的节点成员（`Group.nodeRefs`）不在导出范围~~ ——P23 起写
   `GROUPS 2 ObjectType=Joint`（见「P23 修订」）；工况 / 组合仍不在导出范围。

## P23 修订：直接导出 v7 joints（取代 D5 的 v6 锚点细节）

P21 之后 v7（joints 一等实体）是唯一文档格式；本 ADR 原文仍按 v6
（`members[].points / corners`、`Support.target = member-end`、`Group.nodeRefs`）
描述锚点，已过时。当前实现：

- **输入只接受 `ProjectDocumentV7`**。`documentToS2k` / `S2kExportService` 不再
  消费 `document()` 的 v6 只读投影；工作台走 `documentV7()`。
- **`JOINT COORDINATES` = 文档 `joints` 表**：`Joint=<joint.id>`，按文档顺序写；
  不再按构件端点坐标去重、重新编号。构件 `CONNECTIVITY - FRAME/AREA` 直接写
  文档 `members[].joints` 引用；因此 joint id 在 round-trip 中原样保留。
- **支座**：`SupportV7.joint` 直接写 `Joint=<joint id>`；同一 joint 多条支座按
  掩码并集合并。`preset=spring`（固定掩码 0）仍跳过并警告。
- **结点力**：`NodalLoadV7.joint` 直接写 `Joint=<joint id>`；`direction: gravity`
  形式写 `F3 = −q`（SAP 结点力是全局分量）。
- **编组**：`GroupV7.jointIds` → `GROUPS 2 ObjectType=Joint`（与 v7 同构）。
- **没有构件引用的 joint**（原 `isolatedNodes`）照常写进 `JOINT COORDINATES`；
  SAP 接受孤立结点。只有"引用不存在 / 坐标非法"的 joint 会跳过并计数。
- **同一坐标的多个 joint** 在 v7 里合法（互不相连）；导出照实写多个 joint 行，
  但给 `joint-coordinate-duplicate` warning：本仓库重导入按 1 µm 吸附会合并。
- **`interiorJoints`**（框架中段连接点）本期不拆分构件，保留单根框架并 warning
  `member-interior-joints-not-exported`（SAP 里该点表现为孤立结点、不与杆件相连）。
- **Link / 体块 / 刚性连接 / 变截面** 仍逐类跳过并计数；Link 在 v7 里是
  `kind:'link'` 构件，由成员循环计数（不再是独立 `document.links` 数组）。
  只导荷面已按 `Section=None` 导出（见下节修订）。

测试同步覆盖：JOINT 表 / 构件引用 / 支座 / 结点力 / 编组（含 Joint 成员）/
round-trip 的 joint id 保真。

## 2026-12-26 修正：`I/Wide Flange` 补下翼缘列

原文表格只列了 `t3/t2/tw/tf`，并把“没有 `bb/tb`”视为 SAP 没有下翼缘列；
但 `bb/tb` 是旧 v7 形状参数名，SAP 对应的下翼缘列是 `t2b/tfb`（见
`samples/GJY-ZJ.s2k` 的 I 形行）。因此导出器此前遗漏了这两列。

当前修复：等翼缘 I 行显式写 `t2b=t2`、`tfb=tf`，满足 SAP 行完整性；
导入器仍只读 `t2/tf`，v8/v9 的 I part 也仍只表达等翼缘。不等翼缘在导入 /
SD Section / 迁移中的丢失，按下个文件版本升级计划处理，不在本轮扩大格式。

## 2026-12-29 修订：只导荷面 `Section=None` 与 Uniform to Frame

SAP2000 的只导荷面积对象是 `AREA SECTION ASSIGNMENTS` 里的
`Section=None MatProp=Default`：不参与刚度，但保留面积几何，可作为
`AREA LOADS - UNIFORM TO FRAME` 的导荷载体。导出器据此：

- 只导荷面（`surface.behavior='none'`）不再整面跳过，写入 `CONNECTIVITY - AREA`
  与 `Section=None` 赋值；`AREA SECTION PROPERTIES` 不新增空截面。
- 其缺省荷载（无 `transfer`，文档语义为 `frames + auto`）以及显式
  `transfer.target='frames'` 的荷载写入 `AREA LOADS - UNIFORM TO FRAME`。
- 普通参与刚度的面仍写 `AREA LOADS - UNIFORM`；`target='shell'` 不会因为
  导荷面而写成 None 壳。
- `Section=None` 重导入为只导荷面；U2F 重导入为 `target='frames'`。

真实项目“深圳歌剧院北区”（4,150 构件、1,692 面）验证：1,692 个面全部导出
（含 294 个 `Section=None`），1,470 条 U2F 行全部重导入；其中 109 条写
`One way`、1,361 条写 `Two way`（含 87 条长边落在局部 1 轴的 auto 近似）。
三角只导荷面（ADR-0090）同样写 `Section=None` 与 U2F；当前项目的 294 个只导荷面
均为四角面。
温度荷载、工况、组合、体块、Link、刚性连接、变截面仍在导出范围外。

## 2026-12-31 修订：v10 Link 导出、下翼缘真实写出与不等翼缘 I

本文 D6 / P23 修订将 Link 列为“仍逐类跳过并计数”，D3 与“2026-12-26 修正”以等翼缘 I 为前提；
v10 起被以下规则取代：

- **Link 导出**（2027-01-02 修订：导出不再接受内联六刚度 fallback）：`kind:'link'` 构件不再跳过；导出 `CONNECTIVITY - LINK`、
  `LINK PROPERTY ASSIGNMENTS`、`LINK PROPERTY DEFINITIONS 01–10`、
  `LINK FREQUENCY DEPENDENT PROPERTIES 01/02`、`LINK LOCAL AXES ASSIGNMENTS 1/2`；
  `linkProperties[].name` → `LinkProp`，每个 Link 的 `linkPropertyId` → 对应属性定义。
  不再为“只有旧 `stiffness`、没有 `linkPropertyId` 的连接”合成 `linear` 属性，也不内联导出成员级刚度；
  `linkPropertyId` 缺失或引用的属性不可导出时按 ADR-0102 的错误 / 跳过语义处理。
  旧 v9 的六刚度先由 ADR-0099 迁移转换为属性定义，那是迁移路径，不是导出兼容分支；
  1 节点 Link 写 `LinkJoints=SingleJoint`、两节点写 `LinkJoints=TwoJoint`（以目标 SAP 版本真实导出为准）+ 单 `Joint`；两节点零长 Link 写两个不同 joint id、同坐标、
  `Length=0`。`coupled-linear` 按 02 LINEAR 的单 / 双 DOF 行展开；`frequencyDependent` 写频变表。
- **不等翼缘 I**：`t2/tf` 写 `flangeWidth/flangeThickness`，`t2b/tfb` 写
  `bottomFlangeWidth/bottomFlangeThickness`；对称截面自然 `t2b=t2`、`tfb=tf`。D3 中“不等翼缘 `h`
  回退 SD Section”被取消：原生 I part 一律写 `I/Wide Flange` 六列，不再用下翼缘 = 上翼缘的临时修复。
- **与 ADR-0102 的关系**：逐表映射、未知字段 / 不支持类型的 fail-closed 与 round-trip 验收以
  [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md) 为准；尚未核实分表的 HDRB / T/C Friction
  导出为显式 unsupported（跳过并计数），不得写成 `Linear` 近似。
- **验收**：导出的 S2K 能被本仓库导入器 round-trip，参数等价；验收基准（CSI Group 6、SDOF、
  能量 / 滞回、旧模型回归）见 ADR-0102 D6。旧 v9 文档经 ADR-0099 迁移后按本修订导出。
