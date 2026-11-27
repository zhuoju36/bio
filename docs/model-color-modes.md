# 非结果视图的模型着色方式（P153）

> 状态：已实现（2026-11-28）。相关：ADR-0017（三层数据）、P7.3 分组颜色、
> [`ui-plan.md`](ui-plan.md)、[`struct-data-inventory.md`](struct-data-inventory.md)。
>
> 一句话：**原始模型**可以按材料 / 截面 / 对象类型 / 分组着色；颜色只影响显示，
> 不进分析 IR、不进 `inputHash`、不触发求解；结果视图的色阶永远优先。

## 1. 五种方式

设置 → 显示 → **着色方式**（`store.colorMode`，本地偏好）：

| 值 | 名称 | 颜色来源 | 图例 |
|---|---|---|---|
| `default` | 默认（按框架/面） | 视口原有维度色 | 不出现 |
| `material` | 按材料 | `DocumentMember.materialId` → `MaterialDef`；定义上没有颜色就用 id 生成 | 材料名（缺定义给「材料 #id」） |
| `section` | 按截面 | `sectionId` → `frameSections` / `surfaceSections`；同样按 id 生成 | 「框架截面 …」/「面截面 …」 |
| `type` | 按对象类型 | 固定色：框架构件 / 面构件 / 体块 / 连接 | 四类中实际出现的条目 |
| `group` | 按分组 | 显式分组的 `attributes.color` 优先；没有颜色按组 id 生成 | 组名 + 构件/连接数 |

`group` 完全复用 P7.3 的归属规则：一个构件可以属于多个显式分组，取**文档
`groups` 数组顺序的第一个**；没有成员的组不进图例，`resolved` 组不参与。
区别只在于：P7.3 的布尔开关只认**已经设色**的组，P153 的"按分组"给无颜色
组补确定性颜色——否则演示工程三个无色组看起来仍然"没效果"。

## 2. 颜色生成规则（确定性）

`packages/bio-plugin-struct/client/model-color.js` 是纯函数层，不 import
three / DOM，Node 可测。

- **材料 / 截面 / 分组**（没有显式颜色时）：`paletteForKey(kind, id)`。
  - FNV-1a 哈希 `kind` 得到固定调色板的起点；
  - id 乘以与调色板长度（12）互质的步长 5，再取模——同一 id 永远同色，
    相邻 id 至少隔 5 格，常见 id（1、2、3…）不会撞色；
  - 固定 12 格 HSL 调色板 → 十六进制 → **线性 RGB**（与 `group-color.js`
    的 `hexToLinearRgb` 同一色彩空间；three 的顶点色按线性解释）。
  - 没有随机数、没有时间因素；刷新页面 / 重开文档颜色不变。
- **显式颜色优先**：
  - 分组：`Group.attributes.color`（必填校验沿用文档层）；
  - 材料 / 截面：本期文档 schema **没有**颜色字段。若将来定义上出现合法
    的十六进制 `color`，本模块优先用它（只读可选字段，不新增 schema、不改
    校验与迁移）。
- 颜色只作用于**真实存在**的构件：`modelColorMap(document, mode, geometry)`
  用 `geometry.members` 的 id 集合过滤；一块板派生多个单元时按 id 去重。
  连接没有派生行，按文档里有效的 `links` 计数。

## 3. 图例

- 标题按当前方式：按材料着色 / 按截面着色 / 按对象类型着色 / 按组着色。
- 每条 = 色块 + 名称 +（构件数 + 连接数）；最多 8 条，多出的显示"另有 N 项"。
- 未匹配对象用视口默认色并在图例里注明，例如：
  - 「未指定材料的构件按默认色（N 根）」
  - 「未分组按默认色（N 根）」
- 按分组模式即使未分组为 0 也保留这句（沿用 P7.3 的固定提示）。
- 色块用 `linearRgbCss` 输出，与画布颜色同一份线性 RGB。

## 4. 与结果视图 / 求解的关系

- 只在 `resultView === 'none'`（原始模型）生效。变形 / 内力 / 应力 / 振型
  视图有自己的语义色阶，模型色图例整块不出现；从结果视图切回原始模型时
  当前 `colorMode` 保留并恢复图例。
- 切换着色方式只重建显示层（`viewport.sync` 的 `colorModeChanged` 分支），
  **不重新求解**。颜色是本地显示偏好（`localStorage`，与显示模式同一层），
  不写文档、不进分析 IR、不影响 `inputHash`。
- 结果视图切换会同时重建模型层，保证返回原始模型时默认色 / 模型色正确恢复。

## 5. 边界（如实记录）

- **材料 / 截面没有持久颜色属性**：本轮按 id / 名称确定性生成；用户不能
  "给某个材料选颜色"。要支持得改文档 schema、校验、迁移与哈希边界，另立任务。
- 分组颜色仍然是文档内容（`Group.attributes.color`），本任务不改其契约。
- 节点没有颜色语义（结点色属于选择 / 支座 / 结果图层），与 P7.3 一致。
- 线框 / 实体两种显示模式共用同一份 `modelColorMap`；实体材质按颜色缓存，
  每次重建整批释放。

## 6. 验证

- 单测：`packages/bio-plugin-struct/client/model-color.test.js`（五种方式、
  调色板稳定性、几何过滤、显式颜色优先、畸形输入不抛）。
- 偏好：`display-prefs.test.js`（旧 `colorByGroup:true` → `colorMode:'group'`，
  写回只写 `colorMode`；`setColorMode` 白名单 / 同值不 emit）。
- 设置：`settings.test.js`（下拉回执、store 同步）。
- 真机：`node docs/ui-mockups/real/p153-acceptance.mjs`（端口 5214，
  `/tmp/p153-*`）：1 材料 / 2 框架截面 / 1 面截面 / 3 个无色显式组；五种模式
  逐一断言 HUD 标题、条目、色块数与 `modelColorMap` 复算；按分组三组颜色
  互不相同；结果视图让位、切回后恢复；截图 `p153-01…05`。
