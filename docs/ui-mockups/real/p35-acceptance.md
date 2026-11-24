# 3D 点画验收（Playwright 实跑）

> 2026-11-24；分支 `feat-3d-draw`（基于 `dbaee89`）。截图来自**真实浏览器**
> （Chromium + WebGL，Playwright 驱动），不是手绘/合成。
>
> 服务：`PORT=5381 node examples/bio-demo-web/server.ts`，测前 `tsc -b` 已通过。
> 骨架占位文件 `ribbon-skeleton.js` 在浏览器里被**路由替换为空实现**（合并时
> 由 CTO 删除该文件），因此三个真实命令 id 不再与占位冲突——截图里
> 「构件 / 结点 / 支座」是可点的真命令。

## 对照任务书的 7 项

| # | 验收项 | 证据 | 实测 |
|---|---|---|---|
| 1 | 点「构件」→ HUD 提示 → 两次点击 → 确认对话框（预填长度）→ 确定 → 模型树多构件 | `p35-01-member-rubber-band.png`（起点已定、虚线 + 长度读数）、`p35-02-member-dialog.png`（预填 `2.000`）、`p35-03-member-created.png`（树 4→5 构件、结点 5→6） | ✅ 构件 #12，提示"已创建构件 #12" |
| 2 | 第二次画起点吸附到刚创建构件端点，不产生重合结点 | `p35-04-shared-endpoint.png`（树 6 构件 / **7 结点**；若共享端点各建一个结点会是 8） | ✅ 新增构件 #13；结点只 +1 |
| 3 | Esc 取消不创建、左键旋转恢复 | `p35-08-esc-restored.png` | ✅ 绘制态拖左键截图**逐字节相同**（未旋转）；Esc 后拖拽截图不同（旋转已恢复），按钮标题回到「构件」、提示条隐藏 |
| 4 | 点「结点」→ 画布出现孤立结点 | `p35-05-isolated-node.png`（`(2,-3,0)` 的点标记；`/api/struct/state` 的 `isolatedNodes` = 1；**刷新后仍为 1**） | ✅ 持久化；`p35-09-isolated-node-snap.png` 证明可被吸附（从它画构件） |
| 5 | 选中端点 → 支座 → 固定 → 树里 +1、画布出现约束符号 | `p35-06a-support-dialog.png`（锚点"构件 #13 的 j 端"）、`p35-06b-support-created.png`（支座 2→3，图层自动打开、画布有支座符号） | ✅ 支座 #14 |
| 6 | Ctrl+Z 一次 → 刚创建的构件消失 | `p35-07-undo-member.png`（树 7→6 构件、自动重算） | ✅ 撤销后 `/api/struct/state` members 7→6 |
| 7 | 控制台 0 错误 | 见下方"控制台" | ✅ `console.error` 与 `pageerror` 均为 0（只有 WebGL 驱动的性能 warning） |

另有一项超出任务书的验证（CTO 要求"孤立结点能被吸附"）：

- `p35-09-isolated-node-snap.png`：从孤立结点 `(2,-3,0)` 起画构件；
- 创建成功后 `isolatedNodes` **1 → 0**（端点取代它，与新建在同一条撤销命令里）；
- `p35-10-isolated-node-restored.png`：Ctrl+Z 后构件消失、孤立结点**原样回来**
  （members 7→6，isolatedNodes 0→1）。

## 吸附 / 像素容差

- 容差 **10 CSS px**，按屏幕距离比较（`draw.js` 的 `snapToScreen`），随缩放自动换算；
- 优先级 **结点 > 构件端点 > 网格点**；同优先级取更近；
- 网格点在工作平面的 `u/v` 坐标里按 1 m 取整（XZ / YZ 立面同样正确）。

## 绘制态与 OrbitControls 互斥

进入绘制态时把 `controls.mouseButtons.LEFT` 置空（保存原值），退出时恢复原值
（不是硬编码 `ROTATE`，`Shift+左键 = 平移` 的临时改写因此也被尊重）。绘制态下
`pointerup` 不走选择逻辑、双击不缩放、右键 = 取消（不弹上下文菜单）。

## 控制台

Playwright 收集 `console`（type=error）与 `pageerror`：

```
errors = []
```

（WebGL 驱动的 `GPU stall due to ReadPixels` 是性能 warning，不是应用错误。）

## 数据核对（`/api/struct/state`）

| 步骤 | members | supports | isolatedNodes | 派生 nodes（`/api/state`） |
|---|---|---|---|---|
| 初始（门式刚架） | 4 | 2 | 0 | 5 |
| 画第一根梁 | 5 | 2 | 0 | 6 |
| 从它的端点画第二根（共享端点） | 6 | 2 | 0 | **7**（不是 8） |
| 加孤立结点（刷新后） | 6 | 2 | **1** | 7（孤立结点不进分析 IR） |
| 加固定支座 | 6 | **3** | 1 | 7 |
| 画第三根 → Ctrl+Z | **6** | 3 | 1 | 7 |
| 从孤立结点画构件 | 7 | 3 | **0** | 8 |
| 再 Ctrl+Z | 6 | 3 | **1** | 7 |

## 未做 / 已知边界

- **命令栈撤销**：工作台服务面没有暴露 `undo()`，Post 撤销用"编辑前文档快照"
  恢复（`src/struct-undo.ts` 的说明）。代价：撤销会重建工作台命令栈；且本栈只
  覆盖点画三个端点，定义 / 荷载编辑仍依赖各自界面的撤销承诺（未在本轮扩展）。
- **六个自由度开关只读**：文档 schema 要求 `preset` 与 `fixed` 掩码唯一一致，
  自由组合需要新的字段/预设（schema 演进），见对话框内说明。
- **truss 在文档层可建、派生层仍显式失败**（既有行为，数据清单已记录）；
  点画对话框只提供梁 / 柱。
- **结点实体化**（SAP 语义）是技术债：当前孤立结点只是绘图锚点，不能直接
  加支座 / 荷载，需先连构件。已写入 `ProjectDocument.isolatedNodes` 的 JSDoc。
