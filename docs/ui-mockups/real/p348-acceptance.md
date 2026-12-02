# P348 验收：三维视口内核 Phase 3（camera presets / grid / section / gizmo）

- 日期：2026-12-02
- 分支：`feat-p348`（基线 `8d4015b2`）
- 结论：**70/70 真机断言通过**；回归 p235 / p289 / p295 / p296 / p301 / p312 /
  p313 / p315 / p324 / p331 / p338 全 PASS；`build` / `typecheck` /
  `check:styles` 全 0。
- 验收脚本：[`p348-acceptance.mjs`](p348-acceptance.mjs)
- 日志：[`p348-verify-log.txt`](p348-verify-log.txt)
- 性能：[`p348-perf.json`](p348-perf.json)
- 路线图与完整范围说明：[`docs/viewport-core-migration.md`](../../viewport-core-migration.md)
  §5「Phase 3 执行结果」

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p348-acceptance.mjs
BIO_P348_SKIP_PERF=1 node docs/ui-mockups/real/p348-acceptance.mjs        # 跳性能 A/B
BIO_P348_SKIP_SCREENSHOT=1 node docs/ui-mockups/real/p348-acceptance.mjs  # 跳截图对比
P348_BASELINE_REPO=/tmp/p348-baseline node ...                           # 复用 A/B worktree
```

端口：5348（`BIO_PROFILE=struct`）/ 5349（`BIO_PROFILE=arch-scheme`）。
数据/工作区在 `/tmp/p348-*`，脚本自起服务、自清理；A/B 基线 worktree 默认在
`/tmp/p348-baseline`（`8d4015b2`，只读客户端源码，不构建）。

## 覆盖（70 项）

### A. 内核真实浏览器契约（19 项）

在应用页里 `import('/vendor/bio-viewport/index.js')`，用真实 three 对象验证：

- **相机**：`1/2/3` 归一化、预设方向/up（俯视 up=+Y）、`cameraPresetPose`
  （目标=球心、near/far）、`applyCameraPreset`（瞬移写相机/up/near/far，过渡走
  `flyTo`）、`fitCameraPose` / `applyCameraFit`（1.2 外扩 + 控制器距离限制）；
- **网格**：`gridLayout` 的 1→2→5→10、`buildGrid` 一张顶点色 LineSegments 与轴线
  配色、`createGrid` 的显隐不重建 / 换布局重建 / 摆位 / 释放幂等、`buildAxes`；
- **剖切**：`sectionPlaneFromPlane` 的 offset/flip/constant、`sectionOffsetLimits`、
  `createSection` 的启用/换向/偏移/翻转/关闭、裁剪平面挂到材质、示意面增删、
  释放清理；
- **手柄**：22 个拾取对象（13 个可见）、缩放 > 平移 > 旋转 > 中心优先级、
  80px 屏幕恒定大小、四类命中 + `onPick` 回调、局部/全局坐标系、释放幂等。

### B. 结构视口接入（20 项）

- host 路径：renderer / camera / controls 同一实例；
- 预设 `1/2/3` 的方向与 `camera.up`、预设 2/3 联动工作平面 XZ/XY；
- `fit` 幂等且目标仍在包围球心；
- 网格由内核创建（1 m 格距、42 段）、隐藏后几何释放、重新显示同尺寸、
  切工作平面后朝向改变、切回 XY 回到世界平面；
- 结构无 Gumball；真实点击仍走内核 picker 完成选择；
- host 页 console / pageerror 0 error。

### C. 同机 A/B（Phase 2 客户端源码，13 项）

基线页把 `/plugins/bio-plugin-struct/**` 路由到 `8d4015b2` worktree：

- 预设 `1/2/3` 后的相机位置/目标逐值一致（< 1e-6）；
- 预设 `1/2/3`、网格显示/隐藏的画布逐像素一致（截图前隐藏 DOM 浮层，
  只比较 WebGL 画面）；网格显示/隐藏画面确有差异（证明网格真的画了）；
- 性能门禁（≤ +10%）：预设过渡 −5.0%、fit 过渡 −0.2%、网格重建 −2.5%；
- 基线页 console / pageerror 0 error。

### D. legacy 旧路径（5 项）

`?bioViewportHost=legacy`：诊断确认无宿主、预设仍走内核相机数学、网格仍由内核
创建、预设 1 截图与 host 逐像素一致、console 0 error。

### E. CAD3D 接入（9 项）

- CPlane 网格由内核创建（20 m / 1 m 格 / 42 段）；
- 显隐只改 `visible`（generation 不变）；切 Front 后朝向改变（generation +1）；
- 剖切启用：1 个裁剪平面 + 示意面；实体视口 `localClippingEnabled=true`；
- 翻转只改保留侧（normal 取反、origin 不动）；
- 关闭后裁剪平面/示意面清理干净；
- Gumball 开关行为保持（本阶段未接入内核 gizmo）；
- console 无非预期 error（允许原生 OCCT sidecar 的预期 503）；
- WebGL 2 上下文可用。

## 未接入 / 风险（如实）

- **CAD3D Gumball 未接入内核 gizmo**：内核契约/生命周期/屏幕大小/拾取已完成并
  有单测与浏览器契约；CAD3D Gumball 仍绑定拖拽预览、控制点、外部目标（实体/
  SDF）提交、Tab 轴锁与数值输入，迁移会改变既有拖拽/撤销语义，按任务允许的
  边界后置。
- **CAD3D 无相机视图预设**：现有的是工作平面（CPlane）预设；新增相机预设按钮
  属于新增命令，Phase 3 不做（内核已备 `applyCameraPreset`）。
- **结构无剖切**：结构视口本来没有裁剪入口，本阶段没有新增。
- **结构网格"隐藏"仍释放几何**（与旧行为一致）；CAD3D 的 P271 语义是只改
  `visible`。内核两种能力（`setLayout` / `setVisible`）都提供，各自保留原语义。
- **CAD3D 实体视口只支持 1 个剖切面**（旧接口收数组、实际只传 1 个）。
- **截图口径**：只比较 WebGL 画面（DOM 浮层在截图前隐藏）；浮层由其它 DOM
  验收覆盖。
- **A/B 依赖 git worktree**：首次运行创建 `/tmp/p348-baseline`；离线环境需
  `P348_BASELINE_REPO` 指向已有 Phase 2 checkout。
- **CI 仍未接 Playwright**：沿用本机 Playwright 约定，缺依赖会明确失败。

## 回归（本 worktree 真机）

| 脚本 | 结果 |
|---|---|
| `p235` | 73/73 PASS |
| `p289` | 105/105 PASS |
| `p295` | 54/54 PASS |
| `p296` | 131/131 PASS |
| `p301` | 65/65 PASS |
| `p312` | 68/68 PASS |
| `p313` | 71/71 PASS |
| `p315` | 73/73 PASS |
| `p324` | 87/87 PASS |
| `p331` | 80/80 PASS |
| `p338` | 38/38 PASS |

Node 测试：`bio-viewport` 104 项、`bio-plugin-struct` client 797 项、
`bio-plugin-cad3d` client 1165 项，全部通过。
