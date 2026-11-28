# 原始文案 / 坐标轴位置 / toast 时长与分级（P160）

> 用户请求（原文）：「UI上原始构架、原始模型的文字统一全部改为“原始”，原始构形按钮
> 文字改为“显示原始”；移除三维视图中左上角的legend，将坐标轴放到左上角。中部消息
> toast保留时间太短了看不清，稍微再延长一些。并且根据消息、警告或者错误的性质用
> 绿、黄、红的颜色更显眼地显示」

本文件记录这一批 UI 打磨的**决策与验收口径**。实现落在：

- `packages/bio-plugin-struct/client/messages.js`（中英词条）
- `packages/bio-plugin-struct/client/viewport.js`（视口/HUD/坐标轴/画布 toast 接线）
- `packages/bio-plugin-struct/client/toast.js`（画布 toast 时长与 tone）
- `packages/bio-plugin-struct/client/info.js`（跨插件信息回执的 tone）
- `packages/bio-plugin-struct/client/gizmo-layout.js`（坐标轴落点纯函数）
- `packages/bio-plugin-struct/client/legend-layout.js`（色标布局，去掉右下角 gizmo 预算）
- `packages/bio-ui/src/shell.ts` + `packages/bio-ui/src/styles.ts`（平台 toast 时长/语义色）
- `packages/bio-ui/src/ribbon.ts`（命令抛错 → error）

---

## 1. 文案

| 位置 | 旧 | 新 |
|---|---|---|
| 结果视图 `none`（Ribbon / 设置下拉 / 视口） | 原始模型 / 原始模型（不显示结果） | **原始** / 原始（不显示结果） |
| 结果视图 `none` 的 toast | 结果视图：原始模型 | **结果视图：原始** |
| 变形视图「原始构形」开关 | 原始构形 | **显示原始** |
| 开关回执 | 已显示原始构形 / 已隐藏原始构形，只看变形图 | **已显示原始 / 已隐藏原始，只看变形图** |
| 设置里同一开关的标题 | 显示原始构形（与变形图叠加） | **显示原始（与变形图叠加）** |
| 设置说明 | 把原始构形叠在变形图上… | **把原始叠在变形图上…** |
| 视口 HUD 图例的圆点 | 原始构架 | **原始**（图例已删除，词条保留给未来 UI） |
| 着色说明 | 只在原始模型视图生效 | **只在原始视图生效** |

英文同步：`Original` / `Show original` / `Original shown` / `Original hidden (deformed only)` / `Original (no results)` / `Original shown`。代码注释、测试 id、`data-command`、`store.resultView` 等技术标识**不改**（`struct.result.none`、`struct.result.undeformed` 保持不变）。

## 2. 左上角 legend 删除，坐标轴移到左上角

- 删除整个 `.bio-viewport-hud` 卡片：模型色图例、支座图例、`原始`圆点、多选/隐藏计数、框选回执都不再占左上角。
- 保留：顶部居中 `.bio-vtoast`、右缘 `.bio-viewport-colorbar`、左下角 `.bio-viewport-notices`（数据缺失提示）。
- 加载/状态文字不再画左上角卡片，改在 `store.geometry === null` 时写一次顶部 toast（文案变化才弹，避免反复顶掉其它回执）。
- 一次性的框选回执改走顶部 toast（`flashSelection`）。

坐标轴 gizmo 从右下角移到**左上角**，由 `gizmo-layout.js` 计算（视口只写 three）：

```
画布 1600×1000，gizmo 92px，边距 14px
CSS:   left = 14, top = 14, right = 106, bottom = 106
WebGL: x = 14, y = 1000 − 14 − 92 = 894, w/h = 92
```

WebGL `setViewport/setScissor` 的原点在左下角，所以 CSS 的 `top` 换算成 `height − top − size`；`.bio-viewport-hud` 不存在，左上角只有坐标轴。顶部 toast 在水平中心，不与 92px 方块重叠；顶部 32px 命令提示条左缘从 10px 退到 116px，避免绘制时盖住坐标轴下半截。色标在右缘，不再需要"条底高于右下角 gizmo"的预算（`legend-layout.js` 已删）。

## 3. toast 时长与语义色

### 画布顶部 `.bio-vtoast`

| 项 | 旧 | 新 |
|---|---|---|
| 保持 | 1200ms | **3600ms**（契约下限 3200） |
| 淡出 | 200ms | **250ms**（CSS opacity 过渡同样 250ms） |
| tone | 无 | `info` / `warn` / `error`，写 `dataset.tone` |
| 颜色 | 固定浅灰 | info 绿 `--bio-ok`、warn 黄 `--bio-warn`、error 红 `--bio-error-text` |

`show(message, tone='info')`；`createResultToast` 把 tone 传给 toast，并在视口未挂载时传给 `api.notify`。连续 show 仍重置计时、替换文本。

### 平台 `.bio-toast`

| 项 | 旧 | 新 |
|---|---|---|
| 保持 | 2600ms | **4200ms**（契约下限 3800） |
| 淡出/移除 | 240ms | **240ms** |
| kind | `info` / `error` | `info` / `warn` / `error`（未知值回落 info） |
| 颜色 | info 默认浅色、error 红 | info 绿、warn 黄、error 红（全部 token） |

新增 `.bio-toast-info` / `.bio-toast-warn`；`.bio-toast-error` 保留。色值只用 `--bio-ok` / `--bio-warn` / `--bio-error` / `--bio-error-text`。

### 调用点分级（节选）

| 通道 | 绿色 info | 黄色 warn | 红色 error |
|---|---|---|---|
| 视口 | 删除/释放/隐藏成功、取消、框选回执、加载状态 | 没有可删/可释放对象、批量部分失败、"请先选中"类原因、无结果指路 | 模型锁定阻止绘制/删除、命令失败 |
| Ribbon / 平台 | 普通命令回执、保存/打开成功、模型检查 0 问题 | 模型检查只有 warning | 保存/打开/求解/网络失败、命令抛错、模型检查有 error |
| 信息回执 | `bio:struct-info` 缺省 | `detail.tone='warn'` | `detail.tone='error'` |

时长只在 `toast.js`（视口）与 `shell.ts`（平台）各定义一次，调用方不自行 setTimeout。

## 4. 验收

- 真机脚本：`docs/ui-mockups/real/p160-acceptance.mjs`（端口 5222，`/tmp/p160-*`，三层框架夹具）
  - 文案：结果页按钮 / 设置下拉 / toast 都是「原始」，变形开关是「显示原始」，DOM 里不出现 `原始模型` / `原始构架`；
  - 无 `.bio-viewport-hud`；`viewportCommands.viewportDiagnostics()` 给出 gizmo CSS 左上角，断言 top/left < 画布 25%；
  - 视口与平台各触发 info/warn/error，断言 `dataset.tone` / class、绿黄红色相、2.5s 仍可见、4.5s 已隐藏；
  - 截图：`p160-01-original.png` / `p160-02-axes-top-left.png` / `p160-03-toast-info-warn-error.png`；
  - 0 非预期 console error。
  - 本 worktree 实跑：56/56 PASS（端口 5222；视口/平台三色均在 2.5s 可见、4.5s 消失）。
- 单测：`toast.test.js`（3600/250、tone、连续 show 重置）、`shell.test.ts`（4200/240、三种 class、未知 kind 回落）、`info.test.js`（tone 透传/畸形值）、`legend-layout.test.js`（去掉 gizmo 预算）、`gizmo-layout.test.js`（左上角/WebGL 换算/退化）、`view-commands.test.js` / `result-commands.test.js` / `settings.test.js`（新文案）、`styles.test.ts`（token 色）。
- 受影响的旧验收已同步：`p147`（回执文案）、`p153`（HUD 删除后改读 store/断言无 HUD）、`p155`（改等 store.geometry）、`p141`（HUD → 色标）。

### 需要重截的旧截图

HUD 删除或文案变化后，以下旧截图里的左上角图例/「原始模型」字样已过期，重新跑对应脚本时刷新（脚本已能通过，只是图像内容旧）：

- `p53-01-raw-model.png`（按钮/图例文案；脚本已改为无 HUD 口径，图需重截）
- `p113-*.png`、`p115-*.png`、`p119-*.png`、`p142-*.png` 等含 HUD 文字的截图
- `p147-02-undeformed-on.png`（开关文字「显示原始」）
- `p153-01…05`（HUD 图例行已去掉）
- `p155-*` / `p141-01-auto-result.png`（HUD/加载文字位置）
- `p139-*`（toast 停留更长、颜色分级后重截）
- `p61-*`（画布 toast 生命周期从 1.2+0.2s 改为 3.6+0.25s，脚本已同步）
- `p91-*`（平台 toast 生命周期从 2.6s 改为 4.2+0.24s，脚本已同步）

## 5. 关联

- `docs/ui-design-spec.md` §5 反馈通道、§9 前端规范（颜色只用 token）
- `docs/p7.13-top-toast-delivery.md`（顶部 toast 的由来）
- `README.md` 最近验收表 P160 行
