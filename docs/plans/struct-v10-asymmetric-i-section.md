# 结构文档 v10 升级计划：工字型不等翼缘保真

> 状态：**实施中（2026-12-31）**
> 日期：2026-12-26（2026-12-31 更新实施范围）
> 基线：`bio` main `39b0b8ccd` + 本轮 S2K 导出 `t2b/tfb` 最小修复
> 实施范围备注：v10 文件版本**一并纳入 Link 属性库 / Link 构件字段 / 非线性 Link 与时程 / S2K Link 表**，
> 本计划的工字型不等翼缘是 v10 的其中一项；字段与迁移的统一口径见
> [结构文档 v10 + Link 能力套件实施契约](struct-link-suite-v10-implementation.md) 与
> [ADR-0099](../adr/0099-document-v10-and-migration.md) ~ [ADR-0102](../adr/0102-s2k-link-roundtrip-and-acceptance.md)。
> 关联：[ADR-0055](../adr/0055-s2k-export.md)（S2K 导出）、
> [ADR-0053](../adr/0053-s2k-import.md)（S2K 导入）、
> [ADR-0059](../adr/0059-section-material-composition-v8.md)（v8 材料 / 截面 parts）、
> [ADR-0021](../adr/0021-sign-conventions.md)（v9 版本门）、
> [结构持久化 Schema](../struct-persistence-schema.md)

## 0. 背景与当前边界

当前落盘格式是 `formatVersion: 9`（代码里的类型名仍为历史遗留的
`ProjectDocumentV8`），框架截面的工字型 part 只有一组翼缘尺寸：

```ts
interface IShapePart {
  shape: 'I'
  height: number
  flangeWidth: number      // 当前同时代表上、下翼缘
  webThickness: number
  flangeThickness: number  // 当前同时代表上、下翼缘
}
```

因此：

- S2K 导入 `I/Wide Flange` 只读 `t3/t2/tw/tf`，忽略 SAP 的下翼缘列 `t2b/tfb`；
- SD Section 里的 I 形状会读 `TopWidth/BotWidth/TopThick/BotThick`，但当前把
  上、下翼缘取平均后按等翼缘计算，仅给近似 warning；
- v7 的 `h` 形状本来支持 `bb/tb`，但 v7→v8 迁移对不等翼缘显式拒绝；
- 本轮最小修复只是在 S2K **导出**等翼缘 I 时补写 `t2b=t2`、`tfb=tf`，
  避免 SAP 行缺下翼缘列；**不等翼缘仍无法在文档中表达**。

本计划的目标是下一个文件版本（`formatVersion: 10`）完整表达工字型上下翼缘
不同宽、不同厚的情况，并在导入、派生、界面、S2K 导出之间保真传递。
文件版本升级的意义是：旧版本程序必须明确拒绝 v10 文件，不能悄悄忽略新增的
下翼缘字段、把不等翼缘当作等翼缘继续算。

## 1. 目标与非目标

### 目标

1. v10 持久化格式能明确保存工字型上、下翼缘各自的宽度与厚度；
2. v9 文档无损升到 v10：v9 的 I part 没有下翼缘信息，因此等价于上下翼缘相同，
   迁移填 `bottomWidth = flangeWidth`、`bottomThickness = flangeThickness`；
3. v10 打开旧的 v9 文档；v8 及更早仍按既有策略显式拒绝，不做跨多版本迁移；
4. 几何、形心、`A/Iv/Iw/J`、剪切面积、纤维离散都以真实上下翼缘计算，不再平均；
5. S2K 导入读取 `t2b/tfb`（以及 SD Section 的 `TopWidth/BotWidth/TopThick/BotThick`），
   S2K 导出写回真实的上、下翼缘；
6. UI、AI 工具、截面库、截面预览/摘要能输入、显示、校验下翼缘尺寸；
7. 设计插件发现不等翼缘时，要么按真实几何计算，要么明确报告不支持，不能默认
   取上翼缘继续计算。

### 非目标

- 不迁移 v8 及更早文档；
- 不改 S2K 文本格式本身、不改 `CONVENTIONS = 'bio/v2'`；
- 不扩展其他非对称形状（槽钢、T 形、角钢等的既有语义另行定义）；
- 不把 `ProjectDocumentV8` 的历史类型名一并重命名；类型名以文件版本为准，
  重命名属于独立清理，不混进本次格式升级；
- 不承诺在无 SAP2000 的环境完成 SAP 真机打开验证；仍以本仓库导入器 /
  round-trip 与 SAP 样例行为为验收依据。

## 2. v10 数据契约

### 2.1 I part 字段

保留现有字段名以减少无关改写，但明确语义：

| 字段 | 含义 | 单位 | v10 |
|---|---|---|---|
| `height` | 截面总高 | m | 必填 |
| `flangeWidth` | **上翼缘**宽（对应 SAP `t2`） | m | 必填 |
| `flangeThickness` | **上翼缘**厚（对应 SAP `tf`） | m | 必填 |
| `webThickness` | 腹板厚（对应 SAP `tw`） | m | 必填 |
| `bottomFlangeWidth` | **下翼缘**宽（对应 SAP `t2b`） | m | **新增，必填** |
| `bottomFlangeThickness` | **下翼缘**厚（对应 SAP `tfb`） | m | **新增，必填** |

采用“显式必填”而不是“缺省 = 上翼缘”：v10 文件必须能区分
“明确等翼缘”与“字段丢失”；SAP 导入、界面保存和导入导出只做直接映射。
新建等翼缘截面时，可由 UI / 构造辅助函数预填 `bottom = top`，但落盘仍是
六个字段。

**待确认的命名选项**：也可在 v10 改为 `topFlangeWidth` / `topFlangeThickness` +
`bottom*`，语义更对称但会改动所有现有 `flangeWidth` 调用点。本计划推荐沿用
现有名称（减少机械改动），在接口、UI 与文档中明确“`flangeWidth/flangeThickness`
是上翼缘”。

### 2.2 几何约束

单位均为米，所有尺寸必须是有限正数，并且：

- `flangeWidth >= webThickness`；
- `bottomFlangeWidth >= webThickness`；
- `height - flangeThickness - bottomFlangeThickness > 0`（腹板净高为正，
  上、下翼缘不重叠）；
- 顶部 / 底部方向与现有形状公式及 SAP `t2/tf`、`t2b/tfb` 一致；上、下翼缘
  的命名和截面局部轴的关系必须写进类型注释，避免旋转/镜像后反置。

校验器、库校验、界面校验和 S2K 导入校验使用同一组约束。

### 2.3 派生语义

- 形心不再固定为 `height / 2`：按上、下翼缘与腹板的面积一次矩计算；
- 单 part 工字型的 `A/Iv/Iw/J`、剪切面积和 `centroidOffset` 按真实几何计算；
- `fiber-section` 的上下翼缘带分别使用各自宽度/厚度，形心同步修正；
- 组合截面 / 偏置组合中，I part 的形心参与组合形心合成；
- 变截面（taper）插值时，上下翼缘的宽、厚都参与插值，不能只插值上翼缘；
- 截面高度 / 宽度包络取上下翼缘最大值，供温度梯度与绘图使用。

现有 v7 `h` 形状公式已支持 `bb/tb`，`partShapeParams` 可复用其公式，但必须
确认传入下翼缘参数、并把 `centroidOffset` 带入 part 几何；测试要对独立手算
结果校验，不能只断言“有字段”。

## 3. v9 → v10 文件升级

### 3.1 版本门

- `FORMAT_VERSION` 从 `9` 升到 `10`；`FORMAT_VERSION_COORDINATE`（内部坐标中间形状）
  保持 `6`，`CONVENTIONS` 保持 `'bio/v2'`；
- 打开入口：`formatVersion === 10` 直接严格校验；`formatVersion === 9` 先执行
  纯函数迁移再按 v10 校验；`formatVersion <= 8` 及未知版本继续报
  `format-version-unsupported`；
- 迁移集中在一个 `bio-struct-analysis` 导出的纯函数中，避免 demo / API /
  工作台各自写一份。所有版本判断入口统一走这个入口，不允许旁路。

### 3.2 迁移规则

`upgradeV9ToV10(document)` 只做以下确定性改写：

1. `formatVersion: 10`；
2. 遍历 `frameSections[].parts[]`，对 `shape === 'I'` 的 part 补上
   `bottomFlangeWidth = flangeWidth`、`bottomFlangeThickness = flangeThickness`；
3. 其余对象、字段、id、数组顺序全部原样保留，不做几何重算、不四舍五入。

约束：

- 迁移可重复执行（对已是 v10 的文档不变）；
- v9 中缺失 / 非正的 I 尺寸不在迁移阶段“修数据”，按既有校验器报错；
- 打开 v9 只在内存中转换，**用户保存时才写回 v10**；保存沿用现有原子替换；
- 建议首次把 v9 项目保存成 v10 前保留一份只读备份（例如同目录
  `project.v9.bak.json`），具体形式待实现时确认；
- v9 程序打开 v10 文件应在版本门直接拒绝，消息说明当前程序只支持 v9，
  防止旧程序把新增下翼缘字段忽略后继续计算。

### 3.3 为什么接受 v9 迁移

此前 v7→v8、v8→v9 采用“硬切 + 不迁移”，是因为旧字段语义发生变化或无法
无歧义换算。本次不同：v9 的 I part 只有等翼缘，补齐上下相等是唯一且无损的
解释；其他数据不变。因此推荐只提供 v8 以前不迁移、v9→v10 单向无损升级。

## 4. 各链路改造清单

### 4.1 文档核心

| 位置 | 工作 |
|---|---|
| `packages/bio-struct-analysis/src/document.ts` | `IShapePart` 新增下翼缘字段；版本常量 9→10；迁移纯函数类型 |
| `packages/bio-struct-analysis/src/validate-document.ts` | 六尺寸必填、正数、腹板净高、翼缘宽 ≥ 腹板厚；未知字段/缺字段的稳定 issue |
| `packages/bio-struct-analysis/src/fiber-section.ts` | 上下翼缘带独立、形心计算、纤维离散 |
| `packages/bio-struct-analysis/src/libraries.ts` | 截面库校验与新字段 |
| `packages/bio-struct-model/src/section-props.ts` | `partShapeParams` 传 `bb/tb`；形心、宽高包络、剪切面积 |
| `packages/bio-struct-model/src/derive.ts` | taper 参数插值包含下翼缘；形状不同时的回退继续显式 warning |

### 4.2 S2K

- **直接 I/Wide Flange 导入**（`examples/bio-demo-web/src/s2k-import.ts`）：
  - 读 `t2b/tfb`；两者都存在则保留真实上下翼缘；
  - 两者都缺失时按旧文件兼容处理：视为等翼缘并给信息级 warning；
  - 只有一个存在或数值非法：按畸形行显式告警并跳过，不猜另一个；
  - 不再把上翼缘复制到 v10 下翼缘而丢掉差异。
- **SD Section**：
  - `TopWidth/BotWidth/TopThick/BotThick` 不再取平均；
  - 单个 I 形状且无其他形状/偏移时，直接生成不等翼缘 I part；
  - 多形状、非正交旋转或无法确定局部几何时继续走等效 General 特性，
    但保留明确 warning，说明哪些数据没有几何保真。
- **导出**（`s2k-export.ts`）：`t2/tf` 写 `flangeWidth/flangeThickness`，
  `t2b/tfb` 写 `bottomFlangeWidth/bottomFlangeThickness`；不再使用
  “下翼缘 = 上翼缘”的临时修复。
- 仍然保持当前最小修复的等翼缘回归：对称截面输出中 `t2b === t2`、
  `tfb === tf`。

### 4.3 界面、AI 与绘制

- `packages/bio-plugin-struct-workbench/client/definitions-model.js`：I 模板增加
  下翼缘宽/厚输入，默认跟随上翼缘，提供“与上翼缘相同”联动；校验接入六尺寸约束；
- `section-summary.js`、`section-outline.js`、`bio-plugin-struct/client/section-v8.js`
  与结构图纸相关模块：轮廓、摘要、标签显示真实不等翼缘；
- `examples/bio-demo-web/src/definitions.ts`、`struct-tools-definitions.ts`：
  API/JSON 解析与 AI `struct.add_section` / `update_section` 工具 schema；
- AI 工具与上下文摘要同步新增字段说明，避免模型按等翼缘修改而不自知。

### 4.4 设计插件

钢 / 铝等设计插件目前大量把 `flangeWidth/flangeThickness` 当作上翼缘或唯一翼缘
使用。v10 落地时必须逐项处理：

- 能按真实上下翼缘计算的（截面分类、受压翼缘宽厚比、惯性矩、塑性模量等）
  改为读取对应翼缘；
- 暂不支持的验算不得静默按上翼缘算，应返回明确的 `skipped` / 不支持原因；
- 规范库、型钢库生成的 I 截面若为等翼缘，构造时补 `bottom = top`；库中若存在
  不等翼缘规格，则直接写入真实数值。

### 4.5 文档与示例

- 更新 ADR-0055、ADR-0053 的修订记录和本计划状态；
- 更新 `docs/struct-persistence-schema.md` 到 `formatVersion: 10`，明确 v9 的兼容窗口；
- 补充 S2K / 文档字段对照表（`t2/tf/t2b/tfb` ↔ v10 字段）；
- 样例 / 夹具至少包含：等翼缘、上宽下窄、上窄下宽、上下厚度不同。

## 5. 实施阶段

| 阶段 | 内容 | 完成判据 |
|---|---|---|
| 0（本轮已完成） | 等翼缘 S2K 导出补 `t2b/tfb` | 导出测试断言下翼缘列；不改模型 / 导入 |
| 1 | v10 schema、校验、迁移、核心派生、fiber、taper | v9→v10 无损；几何与独立手算一致；v8 拒绝；v10 版本门 |
| 2 | S2K 导入 / SD Section / 导出 | 不等翼缘 round-trip 保留六尺寸；仅缺列旧文件兼容；无静默平均 |
| 3 | UI、AI 工具 / schema、库、预览与绘制 | 能输入、显示、保存、重开不等翼缘；等翼缘默认联动 |
| 4 | 设计插件、文档、验收 | 不再有静默按上翼缘计算的路径；文档与测试齐全 |

阶段 1 未完成前，不应在任何 v9 文件中写入下翼缘字段；阶段 2 之前继续保留
本轮最小修复和“SD I 平均化 + warning”的现状，不制造半套格式。

## 6. 测试与验收

### 6.1 格式与迁移

- v9 等翼缘 I 打开成功，迁移后 `bottom* = top*`；再次迁移不变；
- v9 文件不写盘、保存后写 v10；v10 重新打开结果一致；
- v8 / 非数字版本继续拒绝；v9 程序打开 v10 文件明确拒绝；
- 所有读写入口（项目打开、工作台、API、导入）都走同一迁移路径。

### 6.2 几何与派生

- 对称 I 的 `A/Iv/Iw/J` 与现状回归一致；
- 上宽下窄、上窄下宽、上下厚不同三组样例的 `A/Iv/Iw/J`、形心、剪切面积
  与独立公式一致（含形心不再为 `h/2`）；
- `fiber-section` 的上下翼缘区域、形心、惯性矩与解析值一致；
- 组合截面 / 带偏移 part / taper 插值测试全部覆盖新字段；
- 非法输入：任一尺寸 ≤ 0、缺字段、腹板净高 ≤ 0、翼缘宽 < 腹板厚。

### 6.3 S2K

- 直接从 SAP 样例复制的不等翼缘行导入后六尺寸正确；
- 导入后导出，`t2b/tfb` 与输入一致；
- 旧文件缺 `t2b/tfb` 时按等翼缘兼容，并有 warning；只缺一列时显式报错；
- 单 I 形状的 SD Section 不再取平均；多形状 / 旋转仍给明确近似 warning；
- 与样例 `samples/GJY-ZJ.s2k` 的 45 条等翼缘 I 行保持兼容。

### 6.4 界面与 AI

- 新建 I 截面时下翼缘默认等于上翼缘，取消联动后可独立编辑；
- 摘要、属性、轮廓、图纸显示上下不同翼缘；
- AI 工具能创建、修改、读回不等翼缘截面；tool schema 与文档一致；
- 等翼缘截面修改后仍能保存并重开，不产生多余差异。

## 7. 权限 / 兼容性 / 回滚

- v10 是新版本首次写入即升级；v9 程序不能读写 v10；
- 建议保留一次 v9 → v10 保存前的备份；v10 保存失败仍走现有原子替换，
  不留下半写文件；
- 如果实现中发现无法保证 v9 迁移无损，应停止升级并回退到最小修复，
  绝不把“不完整迁移”发布成 v10；
- 不将 v10 字段后移植到 v9（旧 v9 程序会静默忽略下翼缘字段，正是本计划要
  避免的风险）。

## 8. 待确认事项

1. **是否接受 v9 → v10 自动升级**（推荐接受，理由见 §3.3）；若不接受，
   则 v9 项目需按 v10 重建。
2. **v10 下翼缘字段是否必填**（推荐必填，UI/构造器给等翼缘默认值）。
3. **上翼缘字段是否保留 `flangeWidth/flangeThickness` 旧名**（推荐保留，
   接口和 UI 明确标为上翼缘；改名会扩大迁移面）。
4. **SD Section 的保真范围**：推荐单 I 形状保真，多形状 / 旋转仍走等效
   特性并显式 warning；是否要求多形状中的所有 I 也提取，另开需求。
5. **设计插件范围**：推荐先完整实现钢 / 铝设计中最常用的翼缘检查，其余
   暂不支持项显式 `skipped`，不允许静默套用上翼缘。
