# P244 S3 Trim / Join / Untrim：按曲线修剪、Join 与 Sew 区分、恢复修剪

> 状态：**完成（2026-11-30）**
> 关联：[p172-surfaces.md](p172-surfaces.md)、[p191-surface-edit.md](p191-surface-edit.md)、
> [p192-surface-edit-ui.md](p192-surface-edit-ui.md)、[p238-surface-create-ui.md](p238-surface-create-ui.md)。
> 验收：`docs/ui-mockups/real/p244-acceptance.mjs`（**56/56**；0 pageerror / 0 非预期 console error / 0 原生 dialog）。

## 1. 交付范围

曲面 v4 的 `trimmed-surface` / `joined-surface` 文档契约与 `resolveSurfaceChain`
早于本任务就位，但只有"存历史"没有"执行历史"：内核只会按**平面**修剪、UI 只会
产生 `brep-N` 临时结果、`trimmed/joined` 面无法显示。S3 补齐三件事：

| 层 | 交付 |
|---|---|
| 内核 | `GeoBrepKernel.trimGeoSurfaceByCurves(surfaceId, cutters, keep)`：按闭合边界做精确 B-rep 布尔；`GeoBrepKernel.buildGeoSurfaceChain(steps)`：单次调用重放基础曲面 → trim → sew 的完整链（中间形状不注册、由内核释放） |
| HTTP | `POST /api/solid/brep/trim-curves`（`{surfaceId, cutters:[{points}], keep}`）、`POST /api/solid/brep/chain`（`{steps}`）；解析器与 worker 共用 `parseGeoBrepTrimCurves` / `parseGeoBrepChain` |
| 客户端数据 | `geo-surface-session` 对 `trimmed/joined` 面走 `surface-spec.steps → brep/chain → brep/tessellate`，记录 `kernelKind='brep'`、`brepId`、面积/面数/网格；基础面仍走 `surface-N` |
| 客户端命令 | `cad3d.surface.trim-curve`（按曲线修剪…）、`cad3d.surface.join`（连接曲面…）、`cad3d.surface.untrim`（恢复修剪…）；对话框 `data-geo-dialog="surface-trim-curve"` / `"surface-join"` |
| 能力明示 | `/api/solid/status` 的 `features` 进入客户端状态；对话框显式说明 native-only 与 wasm 的共面限制 |

## 2. 语义

### 2.1 按曲线修剪（inside / outside）

- 输入：1 个曲面 + ≥1 条**闭合**曲线（圆/椭圆/闭合多段线/闭合样条）；
- 内核：每条闭合边界按点列建平面面，沿边界平面法向拉成贯穿源曲面的棱柱；
  `inside` 取交集、`outside` 取差集；多条边界**依次**应用（inside 连续求交、
  outside 连续求差）；
- 结果：写 `trimmed-surface` 文档对象（`source` + `cutters` + `keep` 历史），
  显示/面积由重建链实时计算，不存 B-rep；
- 失败：边界退化/不共面/与曲面无交集都是 422；**命令先预览后写文档**，预览失败
  零写入，来源曲面从不修改。

### 2.2 Join 与 Sew 的区别

| | Join（`cad3d.surface.join`） | Sew（`cad3d.surface.sew`） |
|---|---|---|
| 结果 | `joined-surface` **文档对象**（`sources` 历史） | 内核 `brep-N` **临时结果** |
| undo | 一条 undo，可撤销/重做 | 不产生 undo |
| 显示 | 重建链实时重放 | B-rep 结果列表（可切换源/结果） |
| 用途 | 建模：把多个曲面合成一个历史对象 | 检查/测量：按 OCCT 容差缝成壳/复合体 |

两者都保留：命令标题、hint、通知里分别写明"保留历史"与"临时结果"。

### 2.3 Untrim（恢复修剪）

`trimmed-surface` 的 `source` 从未被修改，所以"恢复"就是删除修剪历史对象：
一条 undo、重新选中来源曲面、来源几何原样保留。若该修剪面被别的对象引用，
删除返回 409（`geo-in-use`）并列出引用者，不自动级联。

## 3. 能力表（native-only / wasm 限制）

| 能力 | wasm | native | 说明 |
|---|---|---|---|
| 曲面构造 / 按平面修剪 / 缝合 / 按曲线修剪 | ✅ | 规划中 | `brep` 能力；按曲线修剪在 wasm 用棱柱布尔实现 |
| `trimHistory` / `untrim`（**内核级**历史/反修剪） | ❌ | native-only | 能力表静态分类；wasm 恒不可用 |
| 文档级修剪历史 / 恢复 | ✅ | ✅ | 不依赖内核 `trimHistory/untrim`：历史是文档对象，恢复是删除对象 |
| `surfaceControlNet` / `surfaceBlend` | ❌ | native-only | 本任务未涉及 |

**wasm 的明确限制**：按曲线修剪要求边界**闭合且共面**（文档层预检 + 内核 422
双重保证）。非共面边界围出的"区域"没有唯一解释，不替用户猜投影方向。

## 4. 验证

```
./node_modules/.bin/tsc -b
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p244-acceptance.mjs    # 56/56
node docs/ui-mockups/real/p238-acceptance.mjs    # 91/91（回归）
node docs/ui-mockups/real/p235-acceptance.mjs    # 回归
node docs/ui-mockups/real/p232-acceptance.mjs    # 回归
```

内核真机集成测试：`examples/bio-demo-web/src/solid-surface-trim.integration.test.ts`
（真实 worker + wasm；圆/方边界、inside/outside、多边界、非共面/退化、嵌套链）。

实测数字（SI 米）：

- 4×4 平面按半径 1 的圆（64 点采样）修剪：inside 面积 **3.1365484905**
  （= 64 边形面积），outside 面积 **12.8634515095**；
- 两条 3×3 边界依次修剪：inside **4**、outside **2**（交集/并集补集语义）；
- 4×2×2 拉伸实体被圆柱切：体积 = 64 边形面积 × 2（精确布尔，不是网格近似）；
- joined：两条 4×2 共边平面面积 **16**、2 面；Join 两条 4×4 错开面面积 **32**、2 面；
- 嵌套链（两条面 sew 后 trim）：面积回到 64 边形面积，中间形状无泄漏。

## 5. 已知限制

- 按曲线修剪的边界必须是**平面闭合曲线**；曲面上的非平面闭合边界暂不支持
  （需要"投影到曲面"的独立语义，未在本任务发明）；
- 多条边界按顺序应用，不是"边界1 ∪ 边界2 后一次裁剪"；两者在边界相交时结果
  不同，当前契约写明"依次"；
- 内核级 `trimHistory` / `untrim` 仍未实现（native-only，wasm 不可用）；S3 的
  历史/恢复走文档对象，不伪装成内核能力；
- Join 不承诺单壳：与 Sew 一样如实报告 faceCount/valid。
