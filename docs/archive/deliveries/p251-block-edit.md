# P251 块编辑 + 3dm 块映射（B3）

> 状态：**完成**（块定义编辑 / 块库改名·删除保护 / 3dm 实例定义↔块映射）
> 关联：[P237/B1 块契约](../../../packages/bio-geo/src/blocks.test.ts)、
> [P241 块 UI](../../ui-mockups/real/p241-acceptance.mjs)、
> [P242 命令选择](p242-command-selection.md)、
> [3dm 交换](../../../packages/bio-3dm/src/import.ts)。
> 验收：`docs/ui-mockups/real/p251-acceptance.mjs`（**67/67**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。
> 回归：p241 **63/63**、p232 **67/67**、p235 **81/81**。
> `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` 全 0；
> `pnpm test` 1351 pass / 1 skip / 0 fail。

## 1. 本批目标

P237/B1 把块定义/实例做成了文档对象，P241 提供创建/插入/变换/炸开与左栏列表，
但**内部几何没有编辑入口**，3dm 导出对块逐条 warning 跳过。本批补齐：

| 能力 | 落点 |
|---|---|
| 打开定义 / 编辑内部几何 / 保存回定义 | `GeoStore.editBlockDefinition` + `/api/geo/block/edit/*` + 块编辑会话 |
| 实例随动、一条 undo | 定义编辑走真实 store 的一次 `#commit`（标签「编辑块定义」）；查询不缓存派生 |
| 嵌套只读 / 明确限制 | 含 `block-instance` 的定义打开即 422 `geo-block-edit-nested`，UI 行按钮禁用并说明原因 |
| 块库列表 / 改名 / 删除保护 | 左栏定义行「✎ / Aa / ✕」；改名 = 一条 update；删除仍是服务端 `geo-in-use` 409 |
| 3dm 导入块定义/实例 | 3dm `InstanceDefinition` → `block-definition`、`InstanceReference` → `block-instance`；不支持的变换显式 warning 跳过 |
| 3dm 导出不丢块 | `block-definition` → `InstanceDefinition`、`block-instance` → `InstanceReference`，嵌套按内层先写 |

## 2. 块编辑会话（为什么是“换文档”，不是“再写一遍编辑器”）

块编辑不是文档字段，而是**服务端会话态**：

```
普通模式：store ── document = 真实文档
                 │ POST /api/geo/block/edit/open {id}
                 ▼
块编辑：  realStore（冻结）+ store = 定义内部几何提升为顶层对象的临时文档
                 │ 既有 /objects /update /delete /undo 全部照常作用在临时文档
                 │ POST /api/geo/block/edit/save {name?}
                 ▼
普通模式：store = realStore，editBlockDefinition 一次 #commit（一条 undo）
```

这样做的理由：

- **不复制编辑器**：画线、移动、删除、撤销、图层归属、选择、捕捉都复用既有命令
  与 `GeoStore` 写闸门；临时文档同样要过 `validateArchDocument`。
- **保存前零写入**：临时 store 是独立实例，真实文档与历史完全不受影响；取消就是
  丢掉临时 store，不会产生 undo。
- **实例随动是查询语义**：定义改完后，`blockInstanceBounds`/视口展开/属性面板
  都按定义 id 现查，不维护“实例缓存”，所以不需要逐实例更新。
- **编号不撞车**：临时文档计数器从定义内部 id 的最大编号继续（`geoCounterFieldOf`），
  保存时内部 id 仍是定义局部 id，不占真实文档的 curve/point 计数器。
- **块编辑中禁文档级动作**：保存/打开/新建/3dm 导入导出/图层增删改会换掉或丢掉
  临时文档，统一 409 `geo-block-edit-active`；几何编辑、`assignLayer`、切当前层
  仍可用（它们是块编辑的正当操作）。

### 嵌套只读（本批明确限制）

合法文档允许定义里嵌 `block-instance`。块编辑的临时文档没有“父定义”上下文，
硬把嵌套实例放进去只会得到悬空 `definitionId`，所以：

- 打开含嵌套实例的定义 → 422 `geo-block-edit-nested`，原文列出嵌套的
  `definitionId` 与下一步（先编辑内层 / 炸开后重建）；
- 左栏定义行的编辑按钮对嵌套定义**禁用**，title 说明原因；
- 编辑内层定义（不自引用/不成环）完全可用；删除保护仍覆盖“外层定义引用内层定义”。

## 3. 存储与 HTTP 契约

- `GeoStore.editBlockDefinition(id, {name?, objects?})`：用完整局部几何整体替换
  定义内容，可同时改名；`#commit` 全量校验（空 objects、内嵌定义、引用越界、
  嵌套成环、重名）失败零写入；一次调用一条 undo。
- `POST /api/geo/block/edit/open {id}` → `{ok, document, history, blockEdit}`；
  `blockEdit = {definitionId,name,layerId,objectCount}` 随每份响应下发。
- `POST /api/geo/block/edit/save {name?}` → 写回定义并回真实文档；语义校验失败时
  响应仍带编辑中的 `document/blockEdit`，客户端保持编辑态、不丢改动。
- `POST /api/geo/block/edit/cancel` → 丢弃临时文档，历史不变。
- 错误码：`geo-block-edit-nested` 422、`geo-block-edit-active` 409、
  `geo-block-edit-inactive` 409、`geo-block-edit-failed` 422。

## 4. 客户端

- 命令（编组「块」组）：`cad3d.block.editDefinition` / `saveEdit` / `cancelEdit`；
  编辑中创建/插入/炸开/实例变换统一给“先保存或取消块编辑”。
- 左栏「块」页签：定义行 `✎` 打开编辑、`Aa` 改名、`＋` 插入、`✕` 删除（确认框
  只确认；被引用时服务端 409 原文留在对话框）。
- 编辑模式：块页签换成横幅（块名可直接改、保存/取消）+ 定义内部对象列表（点击
  即选择）；状态栏常驻「块编辑：<块名>（N 对象）」。
- 文件命令在编辑中禁用并给原文；会话层在 `blockEdit === null` 时保存/取消**不发请求**。

## 5. 3dm 映射

### 导出（不丢块）

1. 定义按依赖拓扑序**内层先写**：3dm `InstanceReference.parentIdefId` 必须指向已存在
   的 guid；
2. 定义内部几何逐条复用点/线/折线/圆/弧/椭圆/样条/网格构建器（不伪造 trimmed/surface）；
   嵌套实例写 `InstanceReference`；
3. 顶层块实例写 `InstanceReference`，变换 = `insert + Rz(rotation)·(scale⊙p)` 的 4×4 矩阵；
4. 映射成功也写一条说明性 warning（含 `block-definition`/`block-instance` 字样），
   失败/无几何时 warning 说明跳过原因，**不静默丢块**。

### 导入（至少定义+实例）

- 先读 `File3dm.instanceDefinitions()` 分配 `blk-N`，再按 guid 映射处理局部几何；
  定义内 `InstanceReference` → 局部 `block-instance`；
- 对象表里 `attributes.isInstanceDefinitionObject === true` 的对象不再按顶层重复导入；
- 3dm 矩阵分解为 `insert/rotation/scale`：要求底行 `[0,0,0,1]`、`m02/m12/m20/m21≈0`、
  两轴旋转一致；剪切、绕 X/Y 轴旋转、镜像等**不可表达变换** warning 跳过实例；
- 定义没有可导入几何、或引用了未成功导入的嵌套定义 → 整体跳过并告警引用它的实例，
  绝不会留下悬空 `definitionId`；
- 单位换算同样作用于实例平移；块名清洗（空/重复/超长）与图层名同一口径。

## 6. 测试与验收

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-3dm/src/io.test.ts
node --test packages/bio-geo-model/src/block-store.test.ts
node --test examples/bio-demo-web/src/geo-block-api.test.ts \
  examples/bio-demo-web/src/geo-block-edit-api.test.ts
node --test packages/bio-plugin-cad3d/client/test/geo-block-edit.test.js \
  packages/bio-plugin-cad3d/client/test/geo-block.test.js
node docs/ui-mockups/real/p251-acceptance.mjs      # 67/67
node docs/ui-mockups/real/p241-acceptance.mjs      # 63/63（回归）
node docs/ui-mockups/real/p232-acceptance.mjs      # 67/67（回归）
node docs/ui-mockups/real/p235-acceptance.mjs      # 81/81（回归）
```

验收脚本覆盖：API 打开/续号/保存/取消/嵌套 422/编辑中 409；UI 定义行三按钮、
进入块编辑横幅/状态栏/内部对象列表、真实 LINE 画线、保存后一条 undo、撤销/重做、
改名、删除保护原文、取消零 undo；3dm 导出 warning + 导入往返（3 定义 / 3 实例 /
插入点 / 嵌套实例不炸平）；0 pageerror / 0 非预期 console error / 0 原生 dialog。

## 7. 已知限制（主动声明）

1. **嵌套定义不能在块编辑器里编辑**：打开即 422，按钮禁用；这是本批的明确范围，
   不是 bug。要改嵌套，先编辑内层或炸开外层里的嵌套实例重建。
2. **块编辑不写盘**：编辑中的临时文档不进入 `arch-geo.json`；直接关页面/切文档
   等于取消（服务端仍在块编辑模式时，打开文档类动作会被 409 拒绝）。
3. **3dm 变换只支持相似变换**：BiO 文档层只表达绕 Z 旋转 + 三轴缩放 + 平移；
   剪切/绕 X、Y 轴旋转/镜像的实例导入时告警跳过，不做近似。
4. **3dm 不支持的几何类型**（trimmed/offset/surface 等）仍逐条 warning 跳过；
   定义若只剩不支持几何则整体不导出/不导入，并告警引用它的实例。
5. **块编辑中不能创建块/图层**：定义内嵌定义本来不合法；临时文档里新建的图层
   保存后会悬空，所以这两类动作在服务端显式拒绝。

## 8. 文件

- `packages/bio-geo/src/query.ts` / `index.ts`：`geoCounterFieldOf`；
- `packages/bio-geo-model/src/store.ts`：`editBlockDefinition`；
- `examples/bio-demo-web/src/geo-api.ts` / `server.ts`：块编辑会话与路由；
- `packages/bio-3dm/src/import.ts` / `export.ts`：块映射；
- `packages/bio-plugin-cad3d/client/`：`geo-session` / `geo-block-commands` /
  `geo-dialogs` / `geo-browser` / `index.js` / `ribbon-layout`；
- 测试：`geo-block-edit-api.test.ts`、`geo-block-edit.test.js`、io/block-store 扩充；
- 验收：`docs/ui-mockups/real/p251-acceptance.mjs` + `p251-verify-log.txt`。
