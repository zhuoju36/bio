# P353 真机验收：CAD3D 视口接入 ViewportHost / 内核能力

- 分支：`feat-p353`，基线 `53a6111f`
- 验收脚本：[`p353-acceptance.mjs`](p353-acceptance.mjs)（真实 Chromium + WebGL，
  `BIO_PROFILE=arch-scheme`，自起演示服务、隔离 `/tmp/p353-acc-*`）
- 日志：[`p353-verify-log.txt`](p353-verify-log.txt)
- 结果：**71/71 PASS，0 SKIP，0 FAIL**；主页面 0 pageerror / 0 非预期 console error
- 复现：`pnpm run build && node docs/ui-mockups/real/p353-acceptance.mjs`

## 覆盖（71 条断言）

| 组 | 断言 | 证据摘要 |
|---|---|---|
| A 宿主 | 2–15 | `mode=host`、无 hostFailure；renderer/camera/controls 与宿主同实例；canvas 已挂载；DPR=min(dpr,2)；4 个 provider 注册；SceneProvider 各 build 一次 |
| B 按需渲染 | 16–17b | 6 次 `requestRender` 同帧只画 1 帧；空闲 700ms 至多 1 帧领域补画（无常驻 rAF） |
| C 相机预设 | 18–26 | top/front/right/iso 方向与 `up`（内核 `cameraPresetDirection/Up`）；距离不变（<1e-6）；fov/投影不变；未知名字 `null` |
| D fit | 27–29 | 轨道目标 = 包围盒中心 `[15,0,0]`；方向 = CAD 默认 `[0.8,-0.8,0.65]`；距离有效 |
| E resize | 30–33 | 902→602→902；宿主尺寸 = 画布 CSS 尺寸；坐标轴仍贴左上 14px |
| F 拾取 | 34–43 | 曲线 `pickAt` 命中；实体 `pickBody` 走 `cad3d-body` provider（调用计数增长），返回 `{bodyId, faceId:2, triangleIndex:4}`；隐藏体被 `pickables()` 过滤；单击选中 / Esc 取消不变 |
| G Gumball | 44–46 | 领域 Gumball 保留：`visible` / `target:'external'` / X 轴可命中（未换内核 gizmo） |
| H 剖切/显示/网格/SDF | 47–54 | 剖切 1 平面挂到材质；关闭清零；wireframe→shaded；工作平面网格显隐；SDF 预览 35 292 三角形 |
| I legacy 回退 | 55–60 | `mode=legacy`、无宿主句柄、同一批 provider 手动 build、曲线拾取/标准视图照常、0 pageerror |
| J 销毁 | 61–67 | 真实 host `dispose` 后 `state.disposed=true`、canvas 摘除、2 provider 释放、所有权释放一次、dispose 后注册被拒、id 快照清空；`PickHit.faceIndex` 透传 |
| K 错误 | 68–69 | 0 pageerror / 0 非预期 console error |

## 性能（10 万曲线）

见 [`p353-perf.json`](p353-perf.json) 与 `p295-bench-353-*.json/txt`：

- draw calls 9 → 9（0%）
- raycast 4.30 → 3.80 ms（-11.6%）
- selection 0.10 → 0.10 ms；camera Δgeometry 0；heap 110.4 → 109.3 MB
- 说明：P353 未改 `geo-viewport.js`；基准页直接测覆盖层，证明宿主/实体路径没
  污染 10 万曲线路径。`rebuildMs` 单次采样波动大（2.7–3.9 s 历史区间），不作门禁。

## 回归（本轮真机重跑）

| 脚本 | 结果 | 覆盖 | 退出码 |
|---|---:|---|---|
| p235 | 73/73 | 底部 dock / 命令 + AI | exit 0 |
| p289 | 105/105 | 几何覆盖层 / 绘制 | exit 0 |
| p294 | 62/62 | CAD3D 坐标轴 gizmo / resize / 导入 | exit 0 |
| p295 | 54/54 | CAD3D 10 万曲线覆盖层 / 拾取 / 相机 | exit 0 |
| p296 | 133/133 | 钢结构 D/C 结果 | exit 0 |
| p297 | 124/124 | 钢构件 / 节点 | exit 0 |
| p298 | 84/84 | 混凝土 / 结构工具 | exit 0 |
| p301 | 65/65 | CAD3D 命令 / 拾取 / DXF | exit 0 |
| p312 | 68/68 | CAD3D 实体 / SDF / 选择 / Gumball | exit 0 |
| p313 | 74/74 | 结构工作台 | exit 0 |
| p315 | 73/73 | 多高层 | exit 0 |
| p324 | 87/87 | 结构工具链 | exit 0 |
| p328 | 84/84 | CAD3D 命令面板/交互 | exit 0 |
| p338 | 38/38 | 荷载 / 材料面板 | exit 0 |
| p348 | 70/70 | Phase 3 相机/网格/剖切 A/B | exit 0 |

（本轮 2026-12-03 连续执行 15 个脚本，全部 exit 0；原始汇总见 `/tmp/p353-regression.log`，各脚本自己的 verify-log 未在本次提交里覆盖历史记录。）

## 未接入 / 残留（如实）

1. **Gumball 未换内核 `gizmo.ts`**：CAD 手柄绑定拖拽预览、控制点/控制网极点、
   外部 body 目标、数值输入与撤销，内核契约覆盖不到；本轮保留领域实现。
2. **曲线/曲面/网格/SDF 批次重建未 provider 化**：仍在 `geo-viewport.js`
   的整层 `rebuild()`（含 P295/P301 合批/LOD/屏幕空间选择索引）。
3. **选择/隐藏过滤仍由命令层/覆盖层负责**：CAD 对象 id 是 `string|number`，
   内核 `SelectionGate` 是正整数口径；实体隐藏过滤已由 provider `pickables()` 承担。
4. **`iso` 方向**从 `[0.8,-0.8,0.65]` 改为内核 `[0.75,-0.85,0.6]`（差几度）。
5. **fit 数字口径**改用内核 `fitDistance` 并设置 `controls.minDistance/maxDistance`；
   验收只断言目标点/方向，不承诺逐位相同。
6. **旧路径保留**：`?bioViewportHost=legacy` 仍可整段回退（任务要求保留到验收）。
7. **产品面板 unmount 未由 UI 触发**：销毁断言用真实 `createViewportHost` +
   provider 走 `host.dispose()`；产品视口 cleanup 调的是同一个 `host.dispose()`。
