# P345 真机验收：视口内核 Phase 1（真实 ViewportHost + 结构视口接入）

- 脚本：[`p345-acceptance.mjs`](p345-acceptance.mjs)
- 日志：[`p345-verify-log.txt`](p345-verify-log.txt)（72/72 PASS）
- 性能：[`p345-baseline.json`](p345-baseline.json)、[`p345-perf-comparison.json`](p345-perf-comparison.json)
- 路线图与 Phase 1 执行结果：[`docs/viewport-core-migration.md`](../../viewport-core-migration.md)

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p345-acceptance.mjs
# 只调试结构接入、跳过 host/legacy 截图对比：
BIO_P345_SKIP_SCREENSHOT=1 node docs/ui-mockups/real/p345-acceptance.mjs
```

脚本自起 `BIO_PROFILE=struct` 演示服务（端口 5345，`BIO_P345_PORT` 可覆盖），
数据/工作区在 `/tmp/p345-*`，结束自清理。Playwright 沿用仓库既有约定
（本机 `/home/zhuoju36/dev/node_modules/playwright` 或 `BIO_PLAYWRIGHT_MODULE`）。

## 覆盖（72 断言）

### A. 宿主包真实浏览器契约（应用页内建隔离宿主）

| 组 | 断言 |
|---|---|
| 创建 | 容器里恰好一个 canvas、画布已挂载、按容器 320×240 setSize、camera.aspect=4:3、renderer.domElement 即宿主画布、OrbitControls target 生效、DPR=min(devicePixelRatio,2) |
| 循环 | 首帧已绘制、`frame` 事件只在真实 `render()` 后发出 |
| fit | 有包围盒返回 true、target=球心、相机正距离、near/far 更新、controls min/maxDistance 更新 |
| resize | 200×150 后 state/aspect 同步、画布绘制缓冲同步、广播 resize 事件 |
| 按需渲染 | 空闲帧数不涨；`requestRender()` 后画一帧 |
| dispose | state.disposed、画布移除、drawing buffer 回归、`dispose` 事件只发一次、重复 dispose 安全、销毁后不再画、销毁后注册 provider 抛 `ViewportDisposedError` |

### B. 结构视口接入（三层框架夹具，75 构件）

- **默认 host 路径**：诊断 `viewportHost.mode === 'host'`，且
  `rendererMatches / cameraMatches / controlsMatches` 全为 `true`（同一实例）；
- **加载 / 相机**：75 构件进 store；fit 后 target=模型包围盒中心（[6,6,5.4]），
  gizmo 左上角 14px / 92px；
- **缩放**：滚轮使相机距离 31.54 → 20.82；再 fit 回包围盒中心，宿主继续出帧；
- **选择**：选中真实可画构件（geometry.members[0].id=5），
  `selectionRef={kind:'member',id:5}`，画布高亮变化 1911 px；
- **结果**：`POST /api/solve` + `bio:struct-solved` 广播后切变形云图，
  右缘色标可见，云图改变画布 28284 px；
- **隐藏**：隐藏真实构件 #5；`viewportDiagnostics().model` 显示
  `{total:75, hidden:1, visible:74}`（与 `rebuildModel` 同一份 `hiddenMemberSet()`），
  `hiddenMembersForView()` 也排除它；
- **窗口 resize**：1600×1000 → 1200×800 后宿主 state=画布 CSS 尺寸 602×405，
  画布变窄、DPR/相机读数正常、画布仍在文档里；
- **销毁**：`window.__bioViewportDispose()` 后画布与 `.bio-viewport` DOM 壳均为 0；
- console / pageerror：0 error。

### C. 截图对比

同一夹具、同一 fit 状态下，host 与 legacy 两条路径的**画布区域逐像素一致**
（1002×605，`diffPixels: 0`）。legacy 页同时验证 `viewportHost === null`，
证明回退开关可用。

## 限制（如实）

- 本机 headless Chromium 用 **SwiftShader 软件光栅**，数字不代表真实 GPU；
- 无头环境下 WebGL 画布截图可能落后一次合成（legacy 同样如此），所以隐藏断言
  用同一份 `hiddenMemberSet()` 的诊断做硬证据，而不是像素时序；
- 脚本依赖本机 Playwright（不在仓库依赖里），CI 尚未接入。
