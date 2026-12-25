# R6：CAD3D 块实例、组/选择集、用户数据 UI

状态：已完成（2026-12-06）。上游数据层：[R5 3dm 块/组/用户数据](../../adr/0062-r5-3dm-blocks-groups-userdata.md)、
[R5 数据级兼容](r5-3dm-data-parity.md)。本批只做**消费**：不改 `geom-rs` / `draft-rs`，
不升 v6 schema，不改 2D 插件。

## 1. 块实例（显示 / 选择 / 变换 / 属性 / 炸开）

数据模型沿用 P237/B1：块定义 `block-definition` 保存局部坐标几何，实例
`block-instance` 只存 `definitionId + insert + rotation + scale`。R6 不新增顶层
`blocks[]`，也不把定义内部对象放进顶层。

- **显示**：`buildDrawData` 把每个实例展开为世界坐标图元（嵌套实例逐层套用
  `insert/Rz/scale`，不预合并矩阵，外层非等比缩放也不会剪切失真）。所有图元
  用**实例 id** 注册，因此显示、拾取、包围盒、Gumball 都只认整块。
- **选择**：点选/框选、窗口/交叉选择、`objectOutline`、`objectCenter` 与
  `collectBounds` 都走实例展开图元；定义本身不进模型空间（只在浏览器/属性面板
  可见）。
- **图层可见性**：实例的 ByLayer 求值决定显示与拾取；隐藏实例所在图层后
  `blockInfo().count` 归零（真机断言）。
- **变换**：移动改 `insert`，绕世界 Z 旋转把角度加进 `rotation`，等比缩放同时
  乘三轴 `scale`；**不改块定义**。绕 X/Y 旋转或轴向非等比缩放在 `geo-transform`
  整批拒绝并给可操作原因（文档层没有三维姿态/剪切字段）。
- **属性面板**：块名、定义 id、插入点、旋转、三轴比例、定义内对象数、显示图元
  数、是否嵌套、**嵌套深度**（平块实例 1 层、嵌套定义向下 N 层）、块属性
  （`userStrings`）计数与只读用户数据小节。
- **炸开**：`POST /api/geo/block/explode` 一次 `#commit` = 一条 undo；递归展平
  嵌套实例，新对象进入**实例所在图层**，保留定义对象的 `style`，并保留
  `userStrings` / 不透明 `userData`：
  - 外层实例与嵌套实例的元数据沿展开链下发给叶子对象；叶子同名 `userStrings`
    键优先，`userData` 按链顺序拼接（实例对象炸开后不存在，这是不丢数据的
    合理取舍）；
  - 非等比缩放下的偏移曲线、缺定义、成环仍显式 422，不静默产出错误几何。
- **块浏览器**：定义/实例计数、嵌套标记保持；双击实例 = 选中并取景，双击定义
  = 进入块定义编辑（嵌套定义沿用既有边界：编辑器暂不支持，给提示不静默）。

## 2. 组：统一到 `document.groups`

R6 起**文档组**（R5 `document.groups`）是唯一权威；旧 P212 `style.group` 只作
兼容视图。**映射策略**：

1. 对象属于任一文档组时，组归属以文档组为准；`style.group` 不再参与该对象的
   组名/整组选择/属性面板“组”行。
2. 没有文档组归属的对象，`style.group` 仍作为**旧编组虚拟组**显示、可整组选择；
   组管理器把它单列为「旧编组（style.group，兼容）」小节。
3. 「迁移旧编组」把旧组一次性写成文档组（同名文档组则并入成员），并在**同一条
   undo** 里把旧字段写成空串墓碑（服务端 `clearLegacyObjectIds`）。
4. 删除文档组 / 从文档组移除成员时，若成员的旧 `style.group` 与组名相同，同一条
   undo 清空旧字段，避免“删了文档组又退回旧组”。

命令与 UI：

- 功能区「管理 → 编组」保留 编组/取消编组/选择同组；
- 左栏「组 / 选择集」页签提供：文档组行（选中整组、成员查看、重命名、删除）、
  旧编组行（选中整组、成员查看、迁移）、选择集小节；
- 组写走 `POST /api/geo/groups`：`{actions:[create|update|delete], clearLegacyObjectIds?}`，
  一次动作数组 = 一条 undo；服务端校验成员存在、不能是块定义、名称不区分大小写
  唯一。

## 3. 选择集：命名选择

选择集是 R5 `selectionSets`（`sel-N`），**不是文档结构**：不改变图层/样式/显示，
也不像组那样点选整组；它只是“当前选择”的快照，用于恢复选择。3dm 不存储选择集
（R5 明确 N/A），因此导入 3dm 永远为空、导出不伪造。

- `POST /api/geo/selection-sets`：create/update/delete 动作数组 = 一条 undo；
- 功能区「管理 → 选择集」：保存选择集… / 恢复选择集… / 选择集管理器；
- 左栏页签：保存当前选择…、恢复（点行/◎）、成员查看、重命名、删除；
- 保存同名选择集 = **覆盖成员**（快照语义）；恢复时隐藏/锁定/过滤器排除的成员
  不进入选择并给出数量说明（不产生 undo）。

## 4. 用户数据面板（只读）

- 对象属性面板：`userStrings` 键值表 + 不透明 `userData`（pluginId / classId /
  className / 大小 / archiveVersion）。`dataBase64` 缺失显示「仅类信息（无安全
  保留字节）」，不伪造 0 B；
- 图层页签底部：文档 `userStrings` / 文档 `userData` / 当前选中图层的
  `userStrings`；
- **只读原因**：R5 只保证“3dm 导入能读、未知类字节可往返”，BiO 文档 API 没有
  通用用户字符串写入口；R6 不提供半吊子编辑，避免用户以为改动会保存/可撤销。
- 顺带修了一个 R5 写路径 bug：`GeoStore.updateLayer` 重建图层时漏掉加法字段，
  切换可见/改颜色会静默丢掉 `userStrings`；R6 改为以现有图层为底再覆盖补丁字段，
  并加了回归测试。

## 5. 命令 / 别名

- 功能区新增「选择集」分组（保存/恢复/管理器）；块、编组入口保持原页签位置；
- 命令栏别名：`block/mkblock`、`insertblock/iblock`、`explode/xplode`、
  `group/g`、`ungroup/ug`、`selectgroup/sg`、`selset/ss`、`restoreset/rs`。
- AI 工具：R6 **不新增** AI 工具（范围控制）；现有块工具
  `list/insert/explode` 与文档状态仍可用，选择集/组仅走 UI/命令。

## 6. 明确边界

| 项 | 结论 |
|---|---|
| 块定义在位编辑 | 保持 P251/B3：嵌套定义只读；R6 不改编辑器 |
| 非等比/绕 X-Y 旋转的实例变换 | 文档层不可表达，整批拒绝并给原因；不做近似 |
| 块内生成曲面/中性 B-Rep | 显示/炸开仍不伪造（既有边界），属性面板显示展开告警 |
| 用户字符串/用户数据编辑 | R6 只读；写路径需新增文档 API 后再做 |
| 选择集 3dm 往返 | 3dm 不存储，导入空、导出 warning（R5 N/A） |
| 组/选择集 AI 工具 | 本批不做，避免扩大工具表与生成手册范围 |

## 7. 验收

- 单测：
  - `bio-geo/src/blocks.test.ts`：展开保留 `userStrings`/`userData` 且为副本；
  - `bio-geo-model/src/r6-groups.test.ts`：组/选择集批量写、一条 undo、旧字段
    原子清理、非法成员零写入、图层更新不丢加法字段、炸开保留元数据/实例图层；
  - `bio-demo-web/src/geo-r6-groups.test.ts`：`/api/geo/groups` 与
    `/selection-sets` 的 400/422/一条 undo 契约；
  - `bio-plugin-cad3d/client/test/geo-groups.test.js`：文档组优先、整组展开、
    并入/创建、解组计划、迁移计划、选择集 CRUD/覆盖；
  - `geo-browser-model.test.js`：文档组/旧编组/选择集行；`geo-block.test.js`：
    嵌套深度、用户数据摘要；`geo-userdata.test.js`：用户数据只读模型；
  - `geo-commandline.test.js`：新别名仍满足既有唯一性校验。
- 真机（modeling profile，端口 5294，DATA_DIR=/tmp/r6-data）：
  - 由 R5 sidecar `--write-doc` 生成含 2 块定义 / 2 实例（嵌套）/ 1 组 /
    layer+object+document 用户字符串的 3dm，经 `/api/geo/import-3dm` 导入；
  - 断言：实例展开 2 个/4 图元、点选整块、隐藏图层后不渲染、移动只改 insert、
    嵌套炸开递归展平、文档组创建/选择/改名/解组/迁移/删除、选择集保存/恢复/
    改名/删除、用户数据面板；
  - 0 pageerror；截图 `/tmp/r6-01-block-instance.png` … `/tmp/r6-06-legacy-migrated.png`。
- 已知真机环境差异：服务端 3dm 导入走 wasm 路径，R5 已知不导入不透明
  `userData`；用户数据面板的 opaque 条目用“保存文档 → 补合法 `userData` → 打开”
  的文档路径验证（native sidecar 读路径在 R5 测试中已覆盖）。这不是 R6 伪造：
  面板只展示文档里真实存在的条目。
