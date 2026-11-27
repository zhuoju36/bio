# P130 验收：实体材料非线性（J2 / hex8-j2）UI

- 脚本：`docs/ui-mockups/real/p130-acceptance.mjs`
- 日志：`p130-verify-log.txt`（65 项检查全部 PASS，控制台 0 非预期 error）
- 端口：5189（`BIO_P130_PORT` 可覆盖）；隔离数据 `/tmp/p130-data`、工作区 `/tmp/p130-workspace`
- 截图：`p130-01-material-dialog.png` … `p130-05-geometric-regression.png`

## 覆盖

| # | 入口 | 验证点 |
|---|---|---|
| ① | 材料对话框 | fy / H 按 MPa 输入、MPa→Pa 换算提示、未填 fy 的提示、保存后文档存 Pa |
| ① | 工况对话框 | 非线性类型选「材料 (J2)」、仅实体提示、arc-length + 材料非线性保存 |
| ② | 求解 / 结果 | 两个实体单元派生 hex8_j2；max σ_vm ≈ fy；εp > 0；plastic 标记 |
| ③ | 材料定义 | H 改为 2 GPa 后同一参考荷载 / 路径下应力显著变化，表格随之更新 |
| ④ | 错误路径 | 缺 fy → 求解失败并点名 fy；框架 + 材料非线性 → 4xx「只有实体」 |
| ⑤ | 错误路径 | 材料非线性 + 模态工况 → 4xx（hex8-j2 没有模态入口） |
| ⑥ | 回归 | 旧 hex8-tl 几何非线性求解成功，应力显式 skipped；属性显示 hex8-tl |

## 备注

- 求解成功后服务端会锁定模型（结果审阅态）；改定义 / 增工况前脚本显式解锁
  （`POST /api/struct/lock {locked:false}`），与用户在工作台点「解锁」等价。
- ② 使用**弧长法**：理想塑性在力控制下没有屈服后的平衡分支；弧长法能跟踪
  塑性平台，从而得到 σ_vm = fy 且 εp > 0 的真实结果。
- ③ 的 H 变化通过定义端点完成（① 已在 UI 里验过输入 / 校验 / 换算）。
