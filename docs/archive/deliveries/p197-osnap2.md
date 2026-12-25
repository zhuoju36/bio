# P197 Osnap 全类型 + 单次捕捉 + 半径/类型设置（M7）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p197-acceptance.mjs`（57/57）。

## 1. 捕捉类型（12 类含 grid）

endpoint / intersection / point / vertex / knot / quadrant / center / midpoint / perpendicular / tangent / nearest / grid；
中文标记；优先级固定用于同坐标去重与同距裁决，实际命中为**屏幕距离优先**（≤0.5 px 同距带内再按优先级），避免光标正下的中点被远处交点抢走。

## 2. 设置/单次/半径

- `cad3d.snap.settings` 捕捉设置…：12 个类型开关 + 半径 5–30 px（默认 10），立即生效；
- `cad3d.snap.oneshot` 单次捕捉：命中/未命中后自动关闭；
- `cad3d.snap.toggle` 全局开关保留；状态栏「捕捉：开（半径 10 px）/开（单次，半径 10 px）/关」；
- 参考点：`updateSnapIndicator(x,y,reference?)`，参考点 = 显式参数 → 命令起点/上一拾取 → 最近一次点击；
- 视口 hover 与拾取共用候选；拾取中点/中心会建构造点。

## 3. 实测（p197 57/57）

- 逐类型 hover：端点/交点/点/顶点/节点/象限/中心/中点/垂足/切点/最近点，标记文字与坐标正确；
- 设置对话框 12 类型 + 半径；关闭某类型后不再命中；
- 半径 20↔5 命中范围变化；
- 拾取中点建构造点 (5,0,0)、单次捕捉自动关闭、选中 pt-2；
- 404 client tests；0 pageerror/0 非预期 error。

## 4. 近似/限制

- intersection：线/多段线用精确 3D 线段最近点；圆/弧/椭圆/样条用 64 段采样，交点近似；
- nearest：指针射线到世界线段最近点，曲线仍是采样折线；
- perpendicular：线/多段线/圆/弧径向；椭圆垂足未做；
- point 只给未被曲线引用的独立点（避免与端点双标记）；
- 网格顶点上限 2048；交点段对上限 6000。
