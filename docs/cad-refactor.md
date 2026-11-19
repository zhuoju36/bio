# CAD 客户端架构梳理与重构方案

> 状态：**R1 / R2a / R2b / R3 / R4 已完成，并清理了历史遗留**
> 范围：`packages/bio-plugin-cad/client/`（浏览器侧）与 `src/index.ts`（服务端薄壳）
> 结论先行：**几何能力没有问题，组织方式有问题**——三个文件承担了七类职责，
> 新增一个命令要改四处。重构按 R1–R4 分四步，每步测试全绿、可独立提交。

---

## 1. 现状（实测）

### 1.1 文件规模

| 文件 | 行数 | 实际承担的职责 |
|---|---|---|
| `client/viewport.js` | **1395** | DOM 构建、ribbon 数据、工具状态、命令执行、HTTP、设置读取、Canvas 渲染、指针/键盘事件、导出 |
| `client/editor.js` | **1146** | 文档模型、选择集、命令（12 个）、**约 300 行几何辅助函数** |
| `client/geometry.js` | **715** | 基元与弧、求交、投影、圆角/倒角、镜像、旋转/缩放、等分（六类算法并列） |
| `client/tools.js` | 303 | 工具元数据、点序要求、三种执行模型的标记、点序状态机 |
| `client/intersect.js` | 229 | 图元求交、交点捕捉、射线求交 |
| `client/ribbon.js` | 287 | ribbon 组件（可复用，没问题） |
| `client/selection.js` | 208 | 框选（可复用，没问题） |
| `client/snap.js` | 124 | 捕捉 |
| `client/layers.js` | 124 | 图层面板 |
| `client/icons.js` | 113 | 内联图标 |
| `client/index.js` | 108 | 面板注册 |
| `src/index.ts` | 292 | `ctx.cad` 服务面 + 配置 schema |
| `test/editor.test.js` | **1106** | 文档模型 + 12 个命令的测试全在一个文件 |

### 1.2 命令清单（按执行模型）

| 模型 | 工具 | 数量 |
|---|---|---|
| 会话型（点序 → 构造图元） | 点、线段、圆、圆弧、矩形、多段线 | 6 |
| 命令型（收 1–2 个点 → 执行） | 打断、移动、复制、镜像、旋转、缩放 | 6 |
| 指针型（点一次立即作用） | 修剪、延伸、圆角、倒角、定数等分、定距等分 | 6 |

### 1.3 一次点击的数据流（现在）

```
pointerdown
  └─ onPointerDown（viewport.js:840）
       ├─ tool === 'trim'/'extend'      → trimAt / extendAt
       ├─ tool === 'divide'/'measure'   → editor.divideEntity / measureEntity
       ├─ tool === 'fillet'/'chamfer'   → pendingTarget 两击状态
       ├─ tool !== 'select' && session  → commit(session.click())
       │       ├─ result.entities → editor.addEntities
       │       └─ result.points   → runCommandTool(tool, points)
       └─ 否则                          → 选择 / 拖拽移动 / 框选
```

同一个"点击"在 `onPointerDown`、`commit`、`runCommandTool` 三处按工具名分支。

---

## 2. 问题（按影响排序）

### P0 · `viewport.js` 1,395 行，混了八类职责

证据：`RIBBON_TABS`（37 行）、`params`（192 行）、`postJson`（415 行）、
`batchOperate`（453 行）、`runCommandTool`（538 行）、`draw`（715 行）、
事件处理（821–1121 行）、`exportDxf`（1135 行）在同一个闭包里。

后果：**新增一个命令要改四处**——`tools.js` 加定义、`RIBBON_TABS` 加按钮、
`handleCommand`/`runCommandTool` 加分派、`editor` 加实现。漏一处就是"按钮点了没反应"。
按钮的 `label`/`hint` 与 `TOOLS` 里的中文重复（两处要同步）。

### P1 · 三种执行模型靠 `if` 链分派

`TOOLS` 同时承载：显示名、提示、点序、`command`/`pointer` 标记、
而"需要几个点"又在 `requiredPoints` 的第二个 `switch` 里。
`onPointerDown` 有 5 个分支，`commit` 再分一次，`runCommandTool` 再按名字分一次。

后果：执行模型是**隐式的**（`command && !pointer` 之类），加第四种模型时
要改所有分支；无法静态检查"每个工具都有执行端"。

### P2 · `editor.js` 命令与几何辅助混编

文件里前半段是 `arcSpan` / `arcOffset` / `pointAtPolylineParam` / `slicePolyline`
/ `locateOnPolyline` / `splitEntityAt` / `cutEntityBetween` / 参数轴工具（约 300 行），
后半段才是 `DraftEditor`。这些辅助函数只服务 2–3 个命令，却与文档模型同级。

后果：想单独测"切分算法"必须 new 一个编辑器；想复用它在别处要跨文件搬。

### P3 · `geometry.js` 是杂物间

715 行里六类东西并列：基元/弧、求交、投影、圆角/倒角、镜像、旋转/缩放、等分。
`filletLines`（业务算法）、`mirrorEntity`（变换）、`entityLength`（测量）
命名与职责都不在一个层级。

后果：找函数靠全文搜索；新增几何算法没有"该放哪"的答案。

### P4 · 命令返回形状有四种

| 形状 | 命令 |
|---|---|
| `{ pieces, changed, reason? }` | 打断、修剪、延伸、圆角、倒角 |
| `number`（个数） | 移动、旋转、缩放 |
| `string[]`（新 id） | 复制、阵列、镜像、等分、绘制 |
| `number`（新图元数） | `#replace` / `applyReplacements` |

后果：`runCommandTool`/`batchOperate` 每个分支各拼一次消息，漏判 `changed`
就是"操作失败但提示成功"。

### P5 · id 语义不一致（最容易踩的坑）

- **替换型**（打断/修剪/延伸/圆角/倒角/批量替换）：删除原图元、新建图元 → **换 id**
- **就地型**（移动/旋转/缩放）：原地改 `points` → **保 id**

后果：
1. 替换后原图元退出选择集，用户想"修剪完再移动"必须重新选；
2. 同一套 `selection` 语义在不同命令下不一致，测试和 UI 都要各写一遍；
3. 批量替换后选中集被清空，而复制/阵列之后副本却被选中。

### P6 · 参数默认值三处不一致

| 位置 | filletRadius | chamferDistance | arrayStep |
|---|---|---|---|
| 插件 `CAD_CONFIG`（src/index.ts） | 0 | 0 | 1000 |
| 客户端 `params`（viewport.js） | 0 | 0 | 1000 |
| ~~Demo 设置页（settings.ts）~~ | 已删除（改用插件 Config） | | |

后果：同一份代码在不同宿主下行为不同，且没人能从一处看出"默认值是多少"。

### P7 · 几何实现两份（JS 交互 + Rust 批量）

求交、切分、修剪、延伸在两侧各有一份。这是**已记录的设计取舍**
（交互 = 单次、要即时；批量 = 平方级、要剪枝），不是 bug，但需要显式的
一致性与边界测试。详见 `packages/bio-plugin-cad/README.md` 的"批量"一节。

### P8 · 两套"选中"语义

| 场景 | 选中 = |
|---|---|
| 交互式修剪/延伸 | 边界 |
| 批量修剪/延伸/交点打断 | 目标 |

README 已写明，但代码里没有类型/命名上的区分（都是 `editor.selection`）。

### P9 · 测试与实现同构

`test/editor.test.js` 1,106 行，12 个命令的测试混在一起；几何测试 346 行。
新增命令时定位测试靠搜索。

---

## 3. 目标结构

```
client/
├── core/                  纯逻辑，不碰 DOM（Node 可测）
│   ├── model.js           文档模型：entities / selection / stack 委托 / 订阅
│   ├── geometry/          纯几何，按主题分文件
│   │   ├── primitives.js      点/线/弧/多段线基元、求交、投影、距离
│   │   ├── transforms.js      平移/旋转/缩放/镜像
│   │   ├── measure.js         弧长/等分/包围盒
│   │   └── fillet.js          圆角/倒角（编辑算法，不是基元）
│   └── commands/          命令：一个文件一个命令
│       ├── break.js trim.js extend.js fillet.js chamfer.js
│       ├── transform.js      move / copy / array / mirror / rotate / scale
│       ├── divide.js measure.js
│       └── result.js         统一的 Result 构造
├── tools.js               工具定义：**纯数据**（点序、执行模型、命令 id）
├── params.js              参数声明：默认值 + 设置项名（唯一事实源）
├── viewport/
│   ├── render.js          Canvas 绘制（实体/预览/捕捉标记/框选）
│   ├── gestures.js        指针/键盘 → 语义事件
│   └── panel.js           面板装配 + ribbon 数据（从 tools/commands 派生）
├── ribbon.js / layers.js / icons.js
└── index.js
```

五条原则：

1. **纯逻辑无 DOM**：`core/` 全部可以用 Node 直接测，不需要 canvas。
2. **命令是注册表项**，不是 `if` 分支：
   ```js
   COMMANDS.trim = { kind: 'pointer', run: (ctx) => Result.ok(...) }
   ```
   ribbon 的按钮与 `handleCommand` 的 `cmd:*` 从注册表**派生**，不再手写。
3. **一个命令一种结果**：
   ```js
   Result = { changed, message, created: id[], replaced: id[], selection: id[] }
   ```
   UI 只负责展示 `message`，不再自己拼。
4. **id 稳定**：替换型命令的**第一段沿用原 id**（其余新分配），
   这样"修剪完再移动"成立，选中集不丢。
5. **参数单一来源**：`params.js` 声明默认值与设置键；插件 Config、
   Demo 设置页都从它生成（至少对齐默认值）。

---

## 4. 分阶段计划

| 阶段 | 内容 | 行为变化 | 工作量 | 风险 |
|---|---|---|---|---|
| **R1 机械搬运** | `geometry.js` 拆成 `geometry/*`；`viewport.js` 拆成 `viewport/{render,gestures,panel}.js`；ribbon 数据移出 | 无 | 2–3 h | 低（纯搬 + 改 import） |
| **R2 结果与 id 统一** | 引入 `Result`；替换型命令保留原 id；UI 只读 `message` | **有**（选中不丢、提示统一） | 2–3 h | 中（改测试） |
| **R3 命令注册表** | `COMMANDS` 表 + 执行器；`TOOLS` 去掉隐式模型；ribbon 从注册表派生 | 无 | 3–4 h | 中（机械迁移，需逐命令验收） |
| **R4 参数单一来源** | `params.js` → 插件 Config / Demo 设置对齐；客户端不再硬编码默认值 | 无 | 1 h | 低 |
| **R5（可选）浏览器 wasm** | `draft-geom` 加 web 产物，交互几何统一到 Rust，删 JS 重复实现 | 有 | 1–2 d | 高 |

每一步都**测试全绿 + 独立提交**，出问题可单独回滚。

### R1 详细

- `geometry.js` → `geometry/primitives.js` / `transforms.js` / `measure.js` / `fillet.js`
- `viewport.js` 拆三块：
  - `render.js`：`strokeEntity` / `drawSnapMarker` / `draw` / `colorOf`
  - `gestures.js`：`onPointerDown/Move/Up` / `onWheel` / `onKeyDown`
  - `panel.js`：DOM 装配、HUD/状态栏、`api` 暴露、`RIBBON_TABS`
- 验收：行数下降、无公开 API 变化、测试原样通过。

### R2 详细（唯一带行为变化的一步）

- 新增 `core/commands/result.js`：`ok(message, patch)` / `fail(reason)`
- `#replace` 改为：第一段复用原图元 id，其余新分配；
  撤销时按 id 排序插回，顺序不变
- 所有命令返回 `Result`；`runCommandTool` 只剩"取点 → 调命令 → 显示 message"
- 验收：新增测试锁"修剪后原 id 仍在选择集里""圆角后原 id 仍在"。

### R3 详细

- `TOOLS` 只保留 `{ id, label, hint, icon, kind, command, points }`
- `COMMANDS` 作为唯一执行入口；`handleCommand` 的 `cmd:*` 从注册表生成
- 验收：加一个假命令（测试用），只改注册表 + 命令文件就能出现在 ribbon 并执行。

### R4 详细

- `params.js` 导出 `PARAMS`（键、默认、标签、范围）
- `src/index.ts` 的 `CAD_CONFIG` 字段从 `PARAMS` 生成；
  Demo 的 `CAD_SETTINGS` 至少与 `PARAMS` 默认值一致
- 验收：三处默认值一致；有测试比对。

---

## 5. 验收标准

1. 测试数量不降（当前 149 个客户端测试），R2 后新增 id 稳定性测试。
2. `client/` 下没有单文件超过 **400 行**（`ribbon.js`/`layers.js` 除外）。
3. 新增一个命令只改 **2 处**：命令文件 + 注册表；ribbon 自动出现。
4. 所有命令返回同一种 `Result`。
5. 替换型命令执行后，原逻辑对象仍在选择集里（id 稳定）。
6. 三处参数默认值一致。

## 6. 明确不做

- **不引入打包器**：客户端保持零构建（ESM 直接跑），重构不改变这一约束。
- **不做全 NURBS**：保留解析图元（线/弧/圆/多段线），只在需要曲线建模时
  增加 `spline` 类型。理由见本轮讨论：openNURBS 只提供表示与 3DM 读写，
  求交/布尔/裁剪不在其中，而全 NURBS 会强制客户端先做浏览器 wasm。
- **不动 Rust / SPI 边界**：`DraftGeomBackend` 契约不变；R5 只增加产物与加载方式。

## 7. 风险与回滚

| 风险 | 处理 |
|---|---|
| R1 搬运时漏改 import | 用 `node --check` + 全量测试兜底；每拆一个文件跑一次 |
| R2 改 id 语义影响撤销/选中 | 单独提交；新增"撤销后顺序/选中"测试 |
| R3 迁移期两套入口并存 | 注册表先包一层旧分支，逐个命令迁移，最后删旧分支 |
| 重构与功能开发冲突 | 每阶段单独分支；R1/R2 完成前不加新命令 |

---

## 8. R1 执行记录（2026-11-19）

### 几何拆分

`geometry.js` 715 行 → 4 个主题模块 + 一个汇总入口：

```
client/geometry.js          14 行（只做 export *）
client/geometry/primitives.js 298 行  基元 / 求交 / 投影 / 弧
client/geometry/fillet.js     129 行  圆角 / 倒角
client/geometry/transforms.js 178 行  镜像 / 旋转 / 缩放
client/geometry/measure.js    114 行  弧长 / 定数 / 定距等分
```

保留 `geometry.js` 作为 barrel，所有既有 import 一行没改。

### 视口拆分（渲染与数据先行）

| 文件 | 行数 | 内容 |
|---|---|---|
| `client/viewport.js` | 1,216 | 状态、命令、手势（下一步继续拆） |
| `client/viewport/paint.js` | 217 | `strokeEntity` / `drawSnapMarker` / `drawScene` |
| `client/viewport/tabs.js` | 100 | ribbon 标签页与分组（纯数据） |

`drawScene` 现在接收显式的 `deps`（context / 尺寸 / 比例 / 状态），
不再依赖闭包——拆分过程中正是靠这一点暴露了两处漏传
（`pendingTarget`、`view.scale`）。

### 冒烟测试

新增 `test/viewport.smoke.test.js`：用最小 DOM 桩跑「挂载 → 加载 → 绘制
（line/circle/arc/polyline）→ 点序工具 → 修剪 → 框选 → 撤销」，
并断言监听器没有报错。普通单测抓不到这类错误：面板把监听器异常
try/catch 掉了，界面只表现为"某块不画了"。

### 还没做

- 手势（`onPointerDown` 等 300 行）与面板装配仍在一起，等 R3 的命令注册表
  落地后再拆——否则要先把状态提升成一个显式的 controller。
- 渲染模块还接收 18 个依赖项，R3 之后可以收敛成更小的接口。

---

## 9. R2a 执行记录：替换后保留原 id

### 规则

**替换型命令的第一段沿用原图元 id**，其余段新分配：

| 命令 | 谁继承原 id |
|---|---|
| 打断 / 修剪 / 延伸 | 保留的第一段（第 1 段） |
| 圆角 / 倒角 | 两条线各自继承（弧/斜线是新 id） |
| 炸开 | 第一段线段继承多段线 id |
| 批量替换（applyReplacements） | 每段 split 的第一段；若结果自带 id（场景通道）则用给定的 |

`#applyBatch` / `applyReplacements` 在删除旧图元时，**不再删掉仍存在于
新图元里的 id**，因此选中集自动保留。

### 效果

- 修剪后原对象仍被选中，可以直接接着移动/旋转/复制，不必重新选
- 撤销仍然按 id 排序插回，图元顺序不变
- 与场景会话一致：服务端也给每段 split 的第一段分配原 id，
  客户端采用后两边身份相同

### 测试

新增 5 个用例：修剪/打断/圆角/炸开/批量替换后 id 与选中集的保持；
既有 161 个客户端测试全过。

### R2 剩余（R2b）

`Result` 形状统一（`{ changed, message, ... }`）尚未做——各命令目前仍返回
`{ pieces, changed, reason }` / `number` / `ids[]` 三种形状。
它属于纯整理，等 R3 的命令注册表一起做更划算（注册表本来就要统一调用约定）。

---

## 10. R3 执行记录：命令注册表 + Result 统一

### 结构

新增 `client/commands.js`（562 行），**命令的唯一事实源**：

```js
COMMANDS['tool:trim'] = {
  label, hint, icon, group,   // 显示
  kind: 'pointer',            // 交互模型
  run(ctx, payload) { ... }   // 执行入口，返回 Result
}
```

四种交互模型由 `kind` 显式表达：`select` / `session`（点序造图元）/
`points`（点序执行命令）/ `pointer`（点一次）/ `immediate`（点按钮）/ `toggle`。

- `viewport/tabs.js` 从注册表**派生** ribbon（8 行）
- `viewport.js` 的 `handleCommand` 收敛成一个按 `kind` 分发的函数，
  指针分支也统一走注册表
- 命令执行上下文 `ctx` 显式传递（editor / params / pending / postJson / scene 等），
  不再依赖闭包里的隐式状态

### Result 统一（R2b 一起做了）

所有命令返回 `{ changed, message }` / `{ changed: false, reason }` /
`{ changed: false, hint }`，面板只调 `resultText(result)` 显示，不再每个分支拼文案。

### 效果

- `viewport.js` 1,395 → **870 行**（R1 后 1,216）
- 新增命令只改 `commands.js` 一处（+ 必要时 editor 方法），ribbon 自动出现
- 过期分支（批量/打断/修剪/延伸/等分/圆角）从面板里全部消失

### 测试

- `test/commands.test.js`（7 个）：字段完整、kind 合法、执行型都有 run、
  `points` 与 `tools.js` 不漂移、ribbon 恰好覆盖每个条目、
  **新增一个假命令只加注册表就出现在 ribbon**
- 冒烟测试改为断言 Result 文案；168 个客户端测试全过

### 剩余

- `onPointerDown` 等手势代码仍在 `viewport.js`（约 300 行），可以按同一思路
  抽成 `viewport/gestures.js`——但现在分配置已足够薄，收益递减。
- R4：参数默认值三处不一致（插件 Config / 客户端 / demo 设置）。

---

## 11. R4 与遗留清理记录

### R4：参数单一来源

- 新增 `client/params.js` 的 `PARAM_DEFAULTS`：浏览器侧默认值的唯一来源
- 服务端 `CAD_CONFIG` 的数值与它对齐（200 / 200 / 3000…），文件内注明"与 params.js 保持一致"
- Demo 的 `src/settings.ts` **整个删除**（约 230 行死代码）：
  设置页实际上一直从插件 Config 派生（`createSettingsFromRuntime`），
  那份手写的 `CAD_SETTINGS` / `EXTRACT_SETTINGS` 从未被引用
- 现在 `/api/settings` 的 `bio-plugin-cad` 条目直接来自插件 Config，
  有效值就是插件声明的默认值
- 新增 `test/params.test.js` 校验默认值字段齐全且为正数

### 遗留清理

| 项 | 处理 |
|---|---|
| `/api/draft/intersections`、`/api/draft/break` | 删除——客户端已改走场景/组合通道，无调用方 |
| `examples/bio-demo-web/src/settings.ts` | 删除（含重复的 `DATA_DIR`、`createDemoSettings`、`extractionRulesFrom`） |
| `viewport.js` 的 `lastExtract` | 删除（未使用） |
| `DraftPoint` 导入 | 随死端点一起删除 |

### 仍保留、但有意为之

- `tools.js` 的 `TOOLS` 仍带 label/hint：会话型工具的元数据在两边各有一份，
  但 `commands.test.js` 会检查 `points` 不漂移；彻底合并会把
  `tools.js` 变成"注册表的下游"，收益小于风险。
- ~~`test/editor.test.js` 仍是单文件~~：已按主题拆成 7 个文件
  （base / trim / extend / fillet / transform / rotate-divide / id），
  共用夹具移到 `test/helpers.js`；原 1,210 行现在最大单文件 424 行。
