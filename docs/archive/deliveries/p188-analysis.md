# P188 剖切 / 斑马线 / 显示模式（M7 收尾二）

> 状态：**完成（2026-11-29）**
> 关联：[p186-cplane.md](p186-cplane.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p188-acceptance.mjs`（77/77）。

## 1. 剖切（Section）

- 由当前 CPlane 推导剖切平面；`offset` 沿未翻转法向平移，`flip` 反转保留侧；
- `renderer.localClippingEnabled`；geo 覆盖层点/线/平面/曲面/网格 + body/B-rep/面高亮逐材质挂 `clippingPlanes`，新建材质自动继承；
- 命令 `cad3d.view.section`（`data-geo-dialog="view-section"`：启用/offset −50..50 m/flip）；
  状态栏「剖切：开（0.50 m）/关」；20 m 半透明剖切面示意（不参与拾取）；
- 切换工作平面时剖切面跟随。

## 2. 斑马线（Zebra）

- `zebraStripeFactor(normal, frequency)` + `onBeforeCompile` 注入世界法向黑白条纹；
- 只作用于覆盖层面/曲面/网格；关闭删除注入、像素级还原；
- 命令 `cad3d.view.zebra`，状态栏「斑马线：开/关」。

## 3. 显示模式

- `cad3d.view.display` 循环 着色 → 线框 → 半透明（ghost）→ 着色；
- 覆盖层面/body/B-rep 结果统一；ghost opacity 0.25；新对象继承当前模式；
- 状态栏「显示：着色/线框/半透明」。

## 4. 实测（p188 77/77）

- 剖切 offset 0.5：亮像素 178475→121669、质心 cy 409.5→346.1、包围盒下沿 690→546；
  offset 1.2 → 71392；flip 后 cy→485.4；关闭后截图与基准像素级一致；
- 斑马线面材质 2/2 注入（点 5/线 2 不注入），开关前后像素级还原；
- 线框/半透明画面像素显著下降；半透明态新建网格继承 ghost；
- 300 client tests 全绿；typecheck/styles 0；0 pageerror / 0 非预期 error。

## 5. 限制

- 斑马线未作用于 B-rep body/结果面（只做覆盖层面/曲面/网格）；剖切已作用于 B-rep；
- 剖切为无限平面裁切，无封口（cap）/剖面填充；
- 无曲率/拔模/厚度分析、无显示模式自定义；
- 状态栏三项只读，入口是命令。
