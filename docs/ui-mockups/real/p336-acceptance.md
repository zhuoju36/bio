# P336 真机验收：模型树材料行归位 + 反应谱曲线

> 脚本：`p336-acceptance.mjs`；日志：`p336-verify-log.txt`。

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p336-acceptance.mjs
```

脚本自起一个隔离的 `struct` 演示服务（独立 `/tmp/p336-acc` 数据目录与随机端口），
真实 Chromium 打开 `?workspace=portal-frame`。

## 改了什么

### ② 模型树材料行归位

- P319 起材料分区被单独渲染在虚拟列表**上方**的 `.bio-tree-definitions`
  块里（`max-height:40%` + 下边框），材料组与材料行不随主树滚动，视觉上
  就是“表头”。P336 把材料组并回**同一个** `.bio-tree-scroll` 虚拟列表，
  作为扁平数组第 1 组：**材料行随主树一起滚动**，页面上不再有置顶的独立块。
- 组头展开/折叠统一为 **`+` / `−` 符号**（不再用 ▸/▾，也没有“展开/折叠”
  文字）；组头是 `role=button`、`tabindex=0`、`aria-expanded`，Enter / Space
  可切换，键盘切换后焦点仍回到该组头。
- 点击组头只切换展开：不选中构件、不触发任何表头排序。
- 其余 9 组仍是同一虚拟列表里的组头，符号/ARIA/键盘语义与材料组一致。

### ③ 反应谱库对话框：周期 - 谱值曲线

- 表单新增「曲线（周期 - 谱值）」面板：原生 SVG 折线 + x/y 坐标轴 + 刻度 +
  轴标题（周期 `T (s)`，谱值按文档单位 `m/s²` 或 `m`），每个数据点一个小圆点，
  悬停 `<title>` 显示 `T = … s，谱值 …`。
- 纯函数 `spectrumChartModel(points, options)` 产出几何（点坐标 / path /
  刻度 / domain），单测锁点数与坐标范围。
- 空点列 / 全新草稿显示空态；只有**有效点**（周期 ≥ 0、谱值 ≥ 0）参与连线，
  非法点被跳过并计数；单点 / 同周期不出现 0 除。
- 刷新：点列编辑、增删点、切换谱、重开窗口都走同一个 `refresh()` 重画。
- 宽度响应式（`viewBox` + `width:100%`）；颜色/线宽只用 `--bio-*` token，
  深浅主题自动跟随（验收里切 `data-theme` 断言描边颜色变化）。
- 不引入图表库；SVG 是 `role=img`，`aria-label` 概述点数与范围。

## 结果

**63 / 63 PASS**，0 pageerror / 0 console error。关键断言摘录：

模型树：

- `PASS ② 不再有置顶的独立材料块（.bio-tree-definitions 已移除）：0`
- `PASS ② 模型树容器内没有 thead（材料组不在表头行）：0`
- `PASS ② 材料是树 body 的第 1 组：materials`
- `PASS ② 16 个分组头都在同一个 body 里：16`
- `PASS ② 折叠态只显示 + 符号：+` / `PASS ② 展开态只显示 − 符号：−`
- `PASS ② 组头没有“展开/折叠”文字：+材料1`
- `PASS ② 键盘 Enter 展开材料组：true` / `Space 折叠：false`
- `PASS ② 键盘展开后焦点仍在组头`
- `PASS ② 点击组头不误触选择（选中行数不变）：0 → 0`
- `PASS ② 点击组头不误触表头排序：0 → 0`

反应谱曲线：

- `PASS ③ 新建谱（空点列）显示空态：true`
- `PASS ③ 每个数据点一个小圆点：3 个点：3`
- `PASS ③ 折线 path 连接 3 个点：M60 25.7 L247.33 66.67 L622 136.89`
- `PASS ③ 有 x / y 两条坐标轴：2` / `PASS ③ 有刻度线（x + y）：7`
- `PASS ③ x 轴标题带单位 s` / `PASS ③ y 轴标题带文档单位 m/s²`
- `PASS ③ 数据点 x 坐标都在绘图区内：[60,247.33,622]`
- `PASS ③ 折线颜色用 --bio-accent token：rgb(11, 110, 168)`
- `PASS ③ 点列编辑立即重画曲线`
- `PASS ③ 非法点被跳过：只剩 2 个有效点：2`
- `PASS ③ 深浅色主题下折线颜色跟随 token：rgb(11,110,168) → rgb(76,194,255)`
- `PASS ③ 保存后列表出现一条谱：1`
- `PASS ③ 新建谱清空曲线（回到空态）：true`
- `PASS ③ 切回已保存谱立即重画 3 个点：3`
- `PASS ③ 重开对话框后仍画 3 个点：3`

## 回归

| 脚本 | 结果 |
|---|---|
| p319（材料分区断言已同步到新 DOM：`.bio-tree-scroll` + `+/−` + Enter/Space） | 70 / 70 PASS（`p319-verify-log.txt` 已重生成） |
| p235（底栏 dock） | 73 / 73 PASS（`p235-verify-log.txt` 已重生成） |
| p296（钢设计） | 131 / 131 PASS（`p296-verify-log.txt` 已重生成） |
| p313（Ribbon / 视口 / 右栏） | 71 / 71 PASS；其中一条组合行断言是 P334 移除组合后遗留的旧期望，本轮同步为“工况树不再列组合行”（`p313-verify-log.txt` 已重生成） |
| p315（反应谱库 CRUD / 单位 / 显示隐藏） | 73 / 73 PASS（`p315-verify-log.txt` 已重生成） |
| p324（模式组件性能/虚拟窗口） | 材料分区断言同步为 `.bio-tree-scroll` + `+/−`（`p324-verify-log.txt` 已重生成） |
| `pnpm run typecheck` / `pnpm run check:styles` / `pnpm run build` | 0（check:styles 0 新增违规） |

## 未做 / 限制

- 曲线不画对数坐标（log-log 插值只在点列校验与计算里生效），也不做缩放/拖拽；
  坐标轴是等距线性刻度。
- 没有折线面积填充、图例、导出图片；需求只要求折线 + 轴 + 刻度 + 点。
- 点列为空时曲线面板显示空态；单个点只画圆点、不画线（没有可连的线段）。
