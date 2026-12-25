# P195 Gumball 第二版（M7）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p195-acceptance.mjs`（55/55）。

## 1. 手柄
- 三轴平移箭头 + 中心方块（原有）；
- **三轴旋转环**（屏幕常量半径、轴色、细可见环 + 粗不可见拾取环）；
- **三轴缩放手柄**（箭头尖外小方块 + 命中球）；
- 拾取优先级：缩放 > 平移 > 旋转 > 中心；`chooseGumballHandle` 纯函数可测。

## 2. 拖拽
- 旋转：射线与“过中心、法向=轴”平面交点算参考角，拖动有符号增量；HUD `绕 Z 旋转 76.9°`；松手提交 `{kind:'rotate',angle,axis,center}`；
- 缩放：轴投影距离/起始距离，clamp 0.05..20；HUD `缩放 X 1.913`；提交 `{kind:'scale',factor,axis,center}`；
- 平移保持；旋转/缩放用覆盖层对象组 transform 实时预览，松手一次批量 update（一条 undo）；
- 保留“点中手柄未拖动 → 透传为选择”。

## 3. 数值输入 + Tab
- 拖拽中输入数字/`.`/`-` 打开 HUD；Enter 精确提交，Esc 取消，Backspace；
  translate=米、rotate=度、scale=比例；
- Tab：首次锁当前轴，之后 X→Y→Z→取消；切换时冻结已拖增量；HUD「轴向锁定：X/Y/Z」。

## 4. 提交/实测
- `index.js` 扩展 move/rotate/scale：center 默认包围盒中心、axis x/y/z、失败原文/零写入、保留选择；
- 轴向非等比缩放支持点/线/多段线/样条/曲面/网格；圆/椭圆/圆弧/旋转面整批拒绝并给原因；
- p195 真机 55/55：旋转/缩放/平移拖拽、数值 90°/2/1.5、Tab 锁 X→Y、两点旋转、网格 90°、每次一条 undo；0 非预期 error；
- 366 client tests；build/typecheck/styles 0。

## 5. 限制
- 中心方块仍是屏幕自由平移，未做等比缩放；
- 旋转拖拽单次跨 ±180° 回绕（数值输入可任意角度）；
- 圆/椭圆/圆弧/旋转面的轴向非等比缩放文档模型无法表达，整批拒绝。
