# P181 B-rep 编辑 UI（M4 交互层）

> 状态：**完成（2026-11-29）**
> 关联：[p178-brep.md](p178-brep.md)、[p180-solid-mesh-api.md](p180-solid-mesh-api.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M4。
> 验收：`docs/ui-mockups/real/p181-acceptance.mjs`（63/63）。

## 1. 交付

- **会话** `client/geo-brep-session.js`：`apply(op)` → `/api/solid/brep`、`tessellate`、`dispose`、`clearAll`；
  结果列表/选中结果/显示模式（结果、源+结果、源）；错误原文，不伪造体积/面数。
- **视口**：结果 overlay（源体同色系、选中高亮、边线；截面纯边只画边线）；源 body 保留；
  实体选择（单击、Ctrl/⌘ 多选）+ **Alt 单击拾面**（`faceIndex → faceOfTriangle → faceId`）并高亮。
- **命令**（建模页「B-rep 编辑」组）：
  `cad3d.brep.fillet/chamfer/shell/offset/thicken/section` + `clear` + `toggle`
  - 圆角/倒角：半径/距离；v1 全部边；
  - 抽壳：厚度 + 当前拾取面（无面=封闭空腔）；
  - 偏移：距离；加厚：面/壳体（实体按内核限制给 422 原文）；
  - 截面：两个 body，报交线数；
  - 成功 notify volume/area/faceCount/valid；失败原文。
- **面板/调试**：结果属性（kind/volume/area/faceCount/valid/交线/错误/显示模式）；
  `__cad3dGeo.brepState()`、`selectBody/selectFace/clearFaces/pickBodyAt/projectBody`。

## 2. 实测（p181 63/63）

- fillet 0.1 → volume **0.975587**、26 面、valid；
- chamfer 0.1 → **0.945333**、26 面；
- Alt 拾面 faceId=2 → shell 0.05 → **0.2305**、11 面；清面封闭空腔 → **0.271**、12 面；
- offset 0.1 → **1.698437**、26 面；
- thicken 实体 → 422 原文（请用 offset）；
- section → **12 条交线**、0 面、valid；
- clear → 0 结果；0 pageerror / 0 非预期 console error。

## 3. 限制

- fillet/chamfer 全部边（无单边选择）；
- 视口只叠画当前选中结果（历史结果保留在 session/面板/state）；
- thicken 只支持内核可映射的面/壳体；文档平面 face 无内核 id 映射时明确失败；
- 布尔/编辑结果不写回 body/文档（会话态）；保存/导出编辑结果待后续。
