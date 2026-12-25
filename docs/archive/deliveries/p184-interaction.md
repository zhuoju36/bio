# P184 Rhino 式交互（M7）

> 状态：**完成（2026-11-29）**
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7、[p181-brep-ui.md](p181-brep-ui.md)。
> 验收：`docs/ui-mockups/real/p184-acceptance.mjs`（79/79）。

## 1. 交付

- **选择**：单击/Ctrl/⌘ 切换/Shift 追加/Esc 清空；空白拖拽：
  左→右窗口选择（完全包含）、右→左交叉选择（相交）；只选可见未锁定；框选矩形；
  命令 全选/反选/清空。
- **Gumball + 变换**：选中包围盒中心三轴箭头 + 中心方块；拖拽实时预览、松开一条批量 update；
  命令 移动/旋转/缩放/复制（数值对话框）；`GeoStore.updateObjects` + `POST /api/geo/update/batch`
  一次 undo；变换覆盖点/线/曲线/曲面/网格（引用点/几何字段策略一致）。
- **捕捉/网格**：`cad3d.snap.toggle`；端点/中点/圆·弧·椭圆中心候选；网格 0.1/1 m；
  屏幕 10 px 阈值；拾取前捕捉并显示标记；所有视口拾取复用。
- **视图**：`cad3d.view.zoom-extents` 缩放全图；状态栏显示选中数量/捕捉开关。
- 纯函数模块 `geo-select.js` / `geo-transform.js` / `geo-snap.js` + 测试。

## 2. 实测（p184 79/79）

- 框选窗口/交叉命中正确；批量 move/rotate/scale/copy 后一条 undo 全部还原；
- Gumball 拖拽轴提交一次批量变换；
- 端点捕捉命中并显示标记；网格吸附生效；
- zoom extents 后所有对象投影落在视口内；
- 0 pageerror / 0 非预期 console error。

## 3. 限制

- CPlane/工作平面、命令行别名、斑马/剖切分析、显示模式未做（M7 后续）；
- Gumball 只做平移轴，旋转/缩放用数值命令；
- 捕捉候选限于点/线/曲线端点/中点/中心；交点/最近点/垂足未做；
- 框选依赖屏幕投影，与相机/剖面组合未测。
