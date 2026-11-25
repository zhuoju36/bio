# P72 验收：结果页「变形与模态」的放大与着色

- 分支：`feat-deform-ui`
- 基线：`b5cbcb6`
- 工作目录：`/home/zhuoju36/software-automation/bio-wt/deform-ui`
- 验收时间：2026-11-25
- 演示地址：`http://127.0.0.1:5175/`（Playwright Chromium，真机）
- 实现提交：`2256eac`（store 倍数）、`9223d55`（Ribbon 两下拉）、
  `f565235`（振型共用着色）、`cc41bf2`（移除设置双入口）

## 1. 目标与裁决

用户裁决（本轮已定，不再讨论）：

1. 放大只有**两种模式**：**自适应**（程序按包围盒与最大位移算）与
   **用户指定**（输入倍数，**输入 1 就是真实位移**）；不设单独的“1× 模式”。
2. **着色共用给振型**：振型不再按“主方向分量”单独着色，改用与变形同一套
   `store.deformationContour`（位移矢量长度 / 全局 Ux / Uy / Uz）。
3. 结点局部 X/Y/Z 三个分量**暂不显示**：当前文档没有结点局部轴实体，
   不做伪选项（代码注释写明依赖）。
4. 入口只在结果页 Ribbon「变形与模态」组：order 13 = 放大、order 14 = 着色；
   设置分区里的「变形放大」滑块与「变形着色」下拉删除，避免双入口。

## 2. 实现要点

| 层 | 改动 |
|---|---|
| `store.js` | 新增 `deformationScaleMode`（默认 `auto`）与 `setDeformationScaleMode()`；`scale` 改为用户指定倍数（默认 **1**）；新增 `effectiveDeformationScale()`；`persistDisplay()` 持久化 mode + scale |
| `persist.js` | 显示偏好新增 `deformationScaleMode` / `scale`；旧 localStorage 缺字段回落 `auto` / `1` |
| `deformation-scale.js`（新） | 倍数格式化（4 位有效数字）、输入校验（>0 有限数）、非模态小对话框（`api.openDialog`，确定/取消/就地报错） |
| `view-commands.js` | `createResultCommands` 新增两个下拉（order 13/14）、启用规则与 disabledReason；`api` 注入（对话框 + 刷新功能区） |
| `mode.js` | 新增 `modeContourValues()`：按 `magnitude` / `ux` / `uy` / `uz` 取归一化后的着色值；视口改用它与 `contourRange` |
| `viewport.js` | 变形倍数改用 `store.effectiveDeformationScale()`；振型着色改用 `store.deformationContour`；图例/色标文案按模式与有效倍数生成；跟踪 `deformationScaleMode` 变化重绘 |
| `settings.js` | 删除「变形放大」滑块、「变形着色」下拉及其订阅同步代码 |
| `messages.js` | 新增/更新中英词条（功能区、对话框、图例、色标）；单位符号不翻译 |

### 自适应公式（写在 `store.js` 的注释里）

```
effective = clamp(0.08 × 包围盒对角线 / 最大结点位移 |u|, 1, 1000)
```

- 包围盒从 `store.geometry.nodes` 算，**按几何引用缓存**（几何换代才重算）；
- 最大位移用 `maxDisplacement()`（内部 mm，公式换算成 m 后计算）；
- 无几何 / 无结果 / 最大位移为 0 或非有限 → **1**（真实比例）；
- 下限 1 表示自适应**只放大、不缩小**；上限 1000 防止最大位移接近 0 时
  把模型放大到相机裁剪面外。

## 3. 真机结果（36 项检查全通过）

完整日志见 [p72-verify-log.txt](p72-verify-log.txt)，验收脚本
[p72-acceptance.mjs](p72-acceptance.mjs)。

### 3.1 自适应倍数与公式一致性

用 `/api/struct/state` 的真实位移独立复算（与 store 同一公式）：

| 工况 | 包围盒对角线 | 最大位移 | 0.08×对角/位移 | 界面显示 |
|---|---|---|---|---|
| 恒载 | 7.211103 m | 1.074318 mm | **536.980738** | **×537**（4 位有效数字显示） |
| 基本组合 | 7.211103 m | 2.635116 mm | **218.923271** | **×218.9** |

图例：`变形 · 放大 ×537（自适应） · 按 |u| 着色`；色标标题：
`位移矢量长度 |u| (mm)`，刻度 `1.074 / 0.537 / 0.000`。

界面上限/下限未被触发；公式与显示按 1 位小数一致（`537` vs `536.981`）。

### 3.2 切工况/组合后重算

| 操作 | 放大标题 | 复算 |
|---|---|---|
| 初始「恒载」 | `放大：自适应 ×537` | 536.980738 |
| 切「基本组合」 | `放大：自适应 ×218.9` | 218.923271 |
| 切回「恒载」 | `放大：自适应 ×537` | 536.980738 |

**537 → 218.9 → 537**：证明倍数随着当前工况的真实最大位移重算，不是缓存。

### 3.3 自适应 vs 用户指定

| 模式 | 图例 | 说明 |
|---|---|---|
| 自适应（默认） | `放大 ×537（自适应）` | 1.074 mm × 537 ≈ 0.577 m，肉眼可见的变形形状 |
| 用户指定 ×1 | `放大 ×1（真实比例）` | 1.074 mm 真实位移，画面几乎看不出变形 |
| 用户指定 ×50 | `放大 ×50（用户指定）` | 按用户输入直接放大 |

对话框：`api.openDialog` 打开**非模态**小窗「指定变形放大倍数」，
输入框预填当前 `scale`；确定写 `store.scale`（4 位有效数字）并切 `custom`，
取消不改；输入 `0` / 负数 / 非数时就地报错且**不关窗**。

### 3.4 着色与振型共用（证据）

| 视图 | 着色模式 | 图例 | 色标 |
|---|---|---|---|
| 变形 | Ux | `按 Ux 着色` | `位移 全局 Ux (mm)`，刻度 `+0.005 / 0.000 / -0.005`（对称发散色阶） |
| 振型（第 1 阶） | Ux | `按 Ux 着色` | `振型（归一化）· 按 Ux 着色`，刻度 `正 / 0 / 负` |
| 振型（第 1 阶） | magnitude | `按 \|u\| 着色` | `振型（归一化）· 按 \|u\| 着色`，刻度 `0.720 / 0.360 / 0.000`（顺序色阶） |

- 变形 Ux 与 magnitude 的色标 HTML 渐变不同（发散色阶 vs 顺序色阶）；
- 振型 Ux 与变形 Ux 使用同一套 `contourRange`/`contourColor`（负蓝 / 0 中性 /
  正红），振型 magnitude 与变形 magnitude 一样用顺序色阶；
- 振型视图里「放大」下拉**禁用**，tooltip 原文：
  `放大只作用于变形视图；振型按最大幅值归一化`；
  「着色」下拉在振型视图仍可用。

### 3.5 结点局部轴为何没有选项

`docs/struct-data-inventory.md` 与 ADR-0017 的当前数据层**没有结点局部轴实体**
（没有 local axes 的字段/派生）。做局部 X/Y/Z 只能是伪选项；因此本轮
`struct.result.contour` 只给全局四模式，代码注释写明：等结点局部轴落地后
再补，不在本轮伪造禁用项。

## 4. 截图

| 文件 | 内容 |
|---|---|
| [p72-01-deform-controls.png](p72-01-deform-controls.png) | 结果页「变形与模态」组：原始模型/变形/振型/阶次/**自适应**/**位移矢量长度** |
| [p72-02-auto-scale.png](p72-02-auto-scale.png) | 自适应 ×537，图例「放大 ×537（自适应）· 按 \|u\| 着色」 |
| [p72-03-custom-1x.png](p72-03-custom-1x.png) | 用户指定 ×1，图例「放大 ×1（真实比例）」 |
| [p72-04-contour-ux.png](p72-04-contour-ux.png) | 变形着色 Ux，色标「位移 全局 Ux (mm)」+ 对称 ± |
| [p72-05-mode-contour.png](p72-05-mode-contour.png) | 振型 magnitude，色标「振型（归一化）· 按 \|u\| 着色」 |
| [p72-06-mode-contour-ux.png](p72-06-mode-contour-ux.png)（额外） | 振型 Ux，色标「振型（归一化）· 按 Ux 着色」+ 正/0/负 |

## 5. 验证命令与结果

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | 通过（各包 src 测试 + 工作台客户端 + demo） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **487 pass / 0 fail**（基线 457，新增 **30**：store 15 / Ribbon 12 / mode 3） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **659 pass / 0 fail**（不变） |
| `node --test examples/bio-demo-web/src/*.test.ts` | **370 pass / 0 fail**（不变） |
| `pnpm run typecheck` | 通过（21 个 tsconfig.test.json 检查 + 各包 tsc --noEmit） |
| `node scripts/i18n-coverage.mjs` | **61.0%**（≥ 60.7%） |
| `node docs/ui-mockups/real/p72-acceptance.mjs` | **36 项，通过 36，失败 0**；控制台 0 错误 |

## 6. 遗留 / 已知限制

1. **结点局部轴三分量**：依赖文档层新增“结点局部轴”实体（当前没有），
   落地后再在 `struct.result.contour` 增加局部 X/Y/Z，并复用现有发散色阶。
2. **非模态对话框的交互**：对话框只做“输入 + 确定/取消”，**输入过程中不实时
   刷新画布**（确定后才写 store）。非模态窗口本身允许边看模型边改；若需要
   “边输入边预览”，可在后续单独加，不需要改 store 契约。
3. 模态工况与静力结果同存时，工作台「工况 / 组合」下拉会被 `caseAvailability`
   禁用（结果里带 `modal`），这是既有行为，不属于本轮；验收脚本因此把
   “切工况”步骤放在创建模态工况之前。
4. 本轮未改阶次下拉为“荷载步”，也未改性能相关代码。
