# P298 曲线编辑：定数/定距等分、相交、打断、修剪、延伸（Rhino 式命令行提示）

> 分支 `feat-curve-edit-rhino`，基于 `main f17eeb4e`（含 P289 曲面提示 / P292 控制点 /
> P295 批处理 / P297 网格提示）。真机验收 84/84，客户端测试 1121/1121。

## 一、目标与现状差异

| 命令 | P298 之前 | 现在 |
|---|---|---|
| 定数等分 | 无 | 命令 → 选曲线 → `NumberOfSegments` → 预览等分点 → Enter 建点（一条 undo） |
| 定距等分 | 无 | 命令 → 选曲线 → `Distance` → 预览等分点 + 末端余量 |
| 相交 | 选 2 条曲线直接建交点 | ≥2 条曲线两两求交/去重、`Split=Yes/No`、一条 undo |
| 打断 | 归一化参数对话框（legacy） | 按拾取点 / 按交点 / 按参数（legacy 保留）三模式 |
| 修剪 | 归一化区间对话框（legacy） | 先选切割边 → 视口点目标段 → 多切割边、保留未点选段 |
| 延伸 | 无 | 选边界 → 点曲线端部 → 精确延伸到交点；样条/NURBS 显式拒绝 |

旧入口不删除：`legacyCurveDialog('trim'|'split'|'intersect')` 仍打开原对话框 /
走原“内核求交后建点”路径；`curve-offset` 保持 P174 参数对话框不变。

## 二、交互骨架（与 P289 曲面、P297 网格同一套）

```
命令启动（无预选 → awaitSelection；预选直接通过）
  → 参数/选项步骤（Enter 默认、Backspace 回退、Esc 取消零写入）
  → 修剪/延伸：视口点目标段 / 曲线端部（与普通拾取共用 pickAt + 内核投影）
  → 预览（点 / 多条保留折线；setDrawPreview）
  → Enter 应用（一条脚本事务 = 一条 undo）；Esc 取消
```

失败口径：

- 非法输入（0、负数、非整数、无交点、样条延伸…）**原地报错、会话不关**；
- 应用失败留在会话里，可改参数重试；Esc 零写入；
- 提示会话期间改选会按新选择重新校验并刷新预览。

## 三、实现要点

### 1. 内核新增只读 `divideGeoCurve`

- OCCT `GCPnts_UniformAbscissa` 按**弧长**均分：
  - `segments` 模式：传 `N+1` 个点（OCCT 的点数含两端），开放曲线去两端、
    闭合曲线只去掉与首点重合的末端（接缝点保留）；
  - `distance` 模式：按 `d, 2d, …` 取点，返回 `remainder`；
- 新端点 `POST /api/geo/curve/divide`、内核方法 `GeoCurveKernel.divideGeoCurve`；
- 段数/间距形状在契约层拒绝（0/负数/非整数/两个字段同时给），内核不伪造点。

### 2. 混合求交（line/polyline × 内核曲线）

内核没有精确直线/折线曲线，因此 line/polyline 按段生成 **2 点样条**
（`fitPoints:[start,end]`，OCCT 上就是精确直线段）临时建内核曲线求交，
再把段内参数映射回整条解析曲线的归一化弧长参数；临时曲线用完即 dispose，
不进文档、不占 curveId 生命周期。line/polyline 之间的求交走解析线段最近点。

### 3. 分段/修剪的文档写入

- 直线/折线：生成**字面坐标** `line`/`polyline` 段，同一条脚本里
  `create + delete` 源曲线（一条 undo）；
- 圆/圆弧：生成**字面三点弧**（`arc`）段，可替换源曲线（圆被修剪成弧段）；
- 样条/NURBS/trimmed/offset/椭圆：段只能是 `trimmed-curve`（引用源），
  因此**保留源曲线**、只创建保留段——与 legacy Split 的语义一致。
  这是文档引用约束（同一条脚本 create 后再 delete 源会被 `geo-in-use` 拒绝），
  不是静默降级：提示行会写“内核曲线源保留”。

### 4. 延伸（解析几何，不做近似）

- 目标：直线（沿端点向外）、开放多段线（首/末段方向）、圆弧（同一圆角度延伸）；
- 边界：直线/多段线（线段求交）、圆/圆弧（线-圆、圆-圆求交）；
- 圆弧延伸生成新的三点弧（起点/经过点/终点），延伸到最近交点；
- **显式拒绝**：样条、NURBS、椭圆、闭合曲线（没有端点/无解析延伸语义）；
  边界是样条/椭圆/NURBS 时也明确拒绝，不返回近似交点。

## 四、明确未支持 / 限制

1. **闭合曲线打断**（圆/椭圆/闭合样条/闭合折线）：跨接缝无法用单个
   `trimmed-curve`/polyline 表示，明确拒绝并指向“修剪/按交点打断开放曲线”。
2. **内核曲线的修剪/打断源保留**：见上；直线/折线/圆/弧已替换源。
3. **椭圆修剪**：段是 `trimmed-curve` 且保留椭圆源（圆可转弧，椭圆没有弧表示）。
4. **延伸边界**只支持直线/多段线/圆/弧；样条/椭圆/NURBS 边界拒绝。
5. **输入框逐字符预览未做**：等分/打断参数都是完整数值，按 Enter 后刷新预览；
   `inputPreview` 返回 false（不阻塞 dock 输入）。
6. 延伸没有“延伸指定长度”选项；本期只有“延伸到边界交点”。可后续加
   `Length` 选项（不猜用户要延伸多少）。

## 五、文件清单

| 层 | 文件 |
|---|---|
| 内核契约 | `packages/bio-solid/src/types.ts`（`GeoCurveDivideRequest/Division`、`divideGeoCurve`） |
| 内核解析 | `packages/bio-solid/src/geo-curve.ts`（`parseGeoCurveDivideRequest`） |
| 内核实现 | `examples/bio-demo-web/src/solid-worker.ts`（`divideGeoCurve`）、`solid-loader.ts`（`GCPnts_UniformAbscissa_2/_4` 类型） |
| HTTP | `examples/bio-demo-web/src/geo-api.ts`（`curve/divide`）、`server.ts`（路由清单） |
| 客户端内核会话 | `packages/bio-plugin-cad3d/client/geo-curve-session.js`（`divideObject`、`intersectObjectWithSegments`） |
| 纯几何 | `packages/bio-plugin-cad3d/client/geo-curve-edit.js` |
| 提示状态机 | `packages/bio-plugin-cad3d/client/geo-curve-prompt.js` |
| 装配 | `packages/bio-plugin-cad3d/client/index.js`、`geo-commands.js`、`ribbon-layout.js`、`geo-commandline.js`、`geo-viewport.js` |
| 单测 | `packages/bio-plugin-cad3d/client/test/geo-curve-prompt.test.js`、`geo-curve-session.test.js`、`geo-commands.test.js`、`ribbon-layout.test.js`、`packages/bio-solid/src/geo-curve.test.ts`、`examples/bio-demo-web/src/geo-api.test.ts`、`solid-curve-kernel.integration.test.ts` |
| 验收 | `docs/ui-mockups/real/p298-acceptance.mjs`（84 项）、`p298-verify-log.txt` |

## 六、验证命令与实际输出

```bash
./node_modules/.bin/tsc -b
# exit 0

node --test packages/bio-plugin-cad3d/client/test/*.test.js
# tests 1121 / pass 1121 / fail 0

node --test packages/bio-solid/src/geo-curve.test.ts examples/bio-demo-web/src/geo-api.test.ts
# tests 105 / pass 105 / fail 0

node --test --test-name-pattern="等分" examples/bio-demo-web/src/solid-curve-kernel.integration.test.ts
# tests 2 / pass 2 / fail 0（真 OCCT：圆 4 等分点、弧内部分点、余量、非法参数）

node docs/ui-mockups/real/p298-acceptance.mjs
# 84/84 通过（真机 Playwright；0 pageerror / 0 非预期 console error / 0 原生 dialog）
```

## 七、回归

P298 本轮实际跑过的回归（`docs/ui-mockups/real/*-verify-log.txt`）：

| 阶段 | 结果 | 说明 |
|---|---|---|
| p235 | 通过 | 双标签 dock/命令栏 |
| p289 | 通过（105/105） | 曲面命令行提示 |
| p295 | 通过（54/54） | 10 万曲线批处理/LOD |
| p297 | 通过 | 网格命令行提示 |
| p217 | 88/89（历史） | **当时口径过时**：失败项要求“选中注释时移动命令禁用”，但 P249/C1 起变换命令改成 `selection` 元数据（按钮可用、执行期选对象）；后续已迁移，见 §7.1 |
| p189 | 35/40（历史，FATAL 后续未跑完） | **当时脚本过时**：仍断言 `version=2`、`create_line` 返回 2 点 + 1 线；v4 文档只返回线对象（直线端点是坐标）；后续已迁移，见 §7.1 |
| p190 | 15/15 后超时（历史） | **当时脚本过时**：用点引用建直线并期待 Join 生成点引用 polyline；v4 坐标直线在 `joinPolylines` 里被当成缺引用，**后续确认为产品缺陷并已修复**，见 §7.1 |

> P298 开工时 p189/p190/p217 的失败在本任务之前就存在（脚本最后一次更新分别在
> v3/P232 之前与 P227），失败点均不在 P298 改动的文件/语义上。P298 的六类曲线
> 编辑由 p298-acceptance 独立覆盖 84/84。

### 7.1 历史脚本迁移与 join 修复（`fix-legacy-acceptance`）

P298 交付后另开分支 `fix-legacy-acceptance`（基于 main `84530b26`），把三条历史
验收脚本迁到当前 v4/C1 语义，并修掉迁移中确认的真实产品缺陷：

| 脚本 | 结果 | 处理 |
|---|---|---|
| p217 | **94/94** | **脚本迁移**：变换命令改为 C1 `selection` 语义——选中注释时按钮可用，执行期进入选择阶段、以「标注对象，不能移动」拒绝、零写入，取消后恢复注释选择；原「按钮禁用」断言删除（覆盖未删，新增 6 项选择阶段断言） |
| p189 | **70/70** | **脚本迁移**：`version=4`；`create_line`/`create_circle` 各只返回 1 个对象，长度/圆心从对象坐标读；拉伸面 `profile` 改为解析同批生成的闭合 4 点轮廓折线，周长 10 / 侧面积 40 的验收意图不变 |
| p190 | **44/44** | **产品修复 + 脚本迁移**：`joinPolylines` 支持 v4 坐标直线/折线（真实用户路径，Join 命令一直可见且启用）；脚本改为断言坐标 polyline、源线删除与一条 undo，保留分叉/投影/禁用原因覆盖 |
| p235 | 72/72 | 回归（双标签 dock/命令栏） |
| p236 | 70/70 | 回归（交互式 Line/Polyline） |
| p295 | 54/54 | 回归（10 万曲线批处理/LOD） |
| p298 | 84/84 | 回归（本任务六类曲线编辑） |

产品修复细节：`joinPolylines` 之前只接受 `pt-N` 点引用（v1–v3 存储），而
P231/v3 起 line/polyline 自带 `[x,y,z]` 坐标，导致真实文档上「连接」必然报
“顶点 … 不存在或坐标非法”、`cad.join_curves` 同样失败。现在顶点解析同时接受
坐标与旧点引用；写文档仍走 `buildJoinScriptActions` 的坐标 polyline（一条 undo）。
新增单测覆盖坐标排链/闭环/分叉/非法坐标与 AI 工具路径（cad3d 客户端 1124/1124）。

验证：`pnpm run build` 0；`pnpm run typecheck` 0；全部客户端测试 3158/3158；
p189/p190/p217 与 p235/p236/p295/p298 真机日志均已更新到
`docs/ui-mockups/real/*-verify-log.txt`。
