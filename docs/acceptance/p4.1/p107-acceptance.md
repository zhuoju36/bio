# P4.1 真机验收记录（p107）

- **日期**：2026-11-26
- **环境**：演示宿主 `examples/bio-demo-web`，端口 **5147**（5149 被占用；未使用
  5150–5186）。`BIO_DATA_DIR=/tmp/p107-data`、`BIO_WORKSPACE_DIR=/tmp/p107-ws`、
  `FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js`
  （**nodejs 目标**，含 `addPlate4` / `addMembrane4` / `autoConstrained`）。
- **文档**：从内置「四边简支方板」工作区（4×4 网格 = 16 块面 + 边梁）出发，
  通过 `/api/struct/members` 逐块把 `surface.behavior` 改成 `plate` / `membrane`；
  纯膜场景把面荷载方向从 `local-z` 改为 `local-x`（面内牵引）；倾斜面场景把
  构件 1 的一个角点抬高 0.8 m（面仍可打开，派生显式失败）。

## 截图

| 文件 | 场景 | 关键观察 |
|---|---|---|
| `p107-01-plate-result.png` | 16 块面全部 `plate`，求解成功 | 工况「面荷载」已完成；`fems` 15–19 ms；最大平动 0.831 mm（结点 13 · uZ）；右栏出现自动约束诊断 |
| `p107-02-membrane.png` | 16 块面全部 `membrane`，面荷载改为面内 `local-x` | 工况已完成；最大平动 0.0173 mm（结点 6 · uX，面内位移）；自动约束 36 个自由度 |
| `p107-03-inclined-error.png` | 构件 1 的角点抬高 → 倾斜面 + `plate` | 属性面板逐字显示 `inclined-surface-requires-p4-2 ... [INCLINED_SURFACE_NOT_SUPPORTED] ... 归 P4.2`；模型树/构件表该构件状态「提示 1」 |
| `p107-04-auto-constrained.png` | 纯板结果右栏（裁剪） | 「自动约束 27 个自由度（纯板/纯膜的零刚度面内/横向自由度，由内核隐式固定，不是用户加的支座…）」+ 前 10 个「结点/分量」 |

## 复现要点

```bash
# 启动（nodejs 目标产物；不要用 web 产物）
cd /home/zhuoju36/software-automation/bio-wt/p4-bio
PORT=5147 BIO_DATA_DIR=/tmp/p107-data BIO_WORKSPACE_DIR=/tmp/p107-ws \
  FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts
```

浏览器操作：

1. 左上工作区选「四边简支方板」；
2. 通过属性面板 / `/api/struct/members` 把 16 块面的行为改成 `plate`（或
   `membrane`），纯膜把荷载方向改成 `local-x`；
3. 点功能区「求解」；
4. 右侧结果面板查看工况极值 + 自动约束诊断；
5. 倾斜面场景：把构件 1 的角点抬高后重新打开文档，选中 `#1`，属性面板显示
   派生原文。

## 数值 / 结论

- 纯板结果与壳不同（膜刚度被精确去掉；自动约束出现）；旧 shell 模型（同一工作区
  未改行为）既有结果与测试全部不变。
- 演示文档 4×4 网格仅用于界面验收；`0.00406 qL⁴/D` 的 6% 对拍在 10×10 真机
  集成测试里（中心挠度 **0.303%**、一阶频率 **0.841%**）。
- 本验收无 console error（仅 WebGL 性能 warning）。
