# P122 真机 UI 验收：P4.2 倾斜板 / 膜 + 共旋 + autoLocalAxes

- 脚本：`p122-acceptance.mjs`（端口 5192，自起服务、隔离 `/tmp/p122-*`）
- 运行：`node docs/ui-mockups/real/p122-acceptance.mjs`
- 结果：**60 / 60 PASS**，0 非预期 console error，0 个 4xx/5xx
- 日志：`p122-verify-log.txt`

## 数据

| 工作区 | 文档 | 派生 | 用途 |
|---|---|---|---|
| `plate`（覆盖） | 倾斜 (1,1,1)/√3 纯板条（8 段），线性 | `plate4` | 倾斜属性 / 结果诊断 |
| `plate`（覆盖） | 同几何，模态 | `plate4` | 频率 + 自动局部基 |
| `cantilever`（覆盖） | 同几何，非线性静力 | `plate4-corotational` | 共旋属性 / 大位移 |
| `portal-frame`（覆盖） | 水平参照纯板，线性 | `plate4` | 旧轴对齐回归 |
| API 直传 | 纯膜 + 均匀升温 | `membrane4` | 解析应力对拍 |

> `/api/solve` 的工作区必须是演示夹具 id；`/api/struct/open` 可以把任意文档
> 登记到该工作区，页面按 `?workspace=<fixture>` 打开。求解在页面内点「分析 →
> 求解」完成（直接 POST 只写服务端状态，结果面板不会自动刷新）。

## 检查覆盖（60 项）

1. 夹具：5 份 v5 文档、倾斜板 8 块纯板面 + 1 块根边锚点虚面。
2. API 数值：
   - 倾斜 vs 水平 tip 法向挠度（rel 2.5e-11 < 1e-6）；
   - `autoLocalAxes` 18 结点 × 9 个数、e3 = (1,1,1)/√3、轴对齐无键；
   - 自动约束 48 个自由度（局部基下解释）；
   - 模态 3 阶频率 vs 水平（rel < 1e-6），模态结果同样透出自动基；
   - 共旋板大挠度 `−1.9656991013890046 m`（内核基准 −1.965699，rel < 2e-3）；
   - 纯膜均匀升温 `σ = −102857142.85714284 Pa`（解析 rel 2.9e-16）；
   - 轴对齐纯膜 / 纯板无 `autoLocalAxes`。
3. 属性面板：选中板条 → 单元类型 `plate4`（线性）/ `plate4-corotational`
   （非线性）；面行为提示含「倾斜面 + 局部基」「非线性时用共旋」
   「屈曲 / 时程 / 施工阶段不支持」，不含 P4.1 旧文案。
4. 结果视图：线性 + 模态都有「倾斜面自动局部基（N 个结点）」；
   自动约束诊断仍在；轴对齐模型不出现自动局部基提示。
5. 回归：轴对齐模型 `inputHash = 335ac379`，位移探针有限。
6. 控制台 / 网络：0 非预期 error、0 个 4xx/5xx。

## 截图

| 文件 | 内容 |
|---|---|
| `p122-01-tilted-property.png` | 倾斜板属性：`plate4` + P4.2 面行为提示 |
| `p122-02-tilted-result-autolocalaxes.png` | 线性结果：自动约束 48 + 「倾斜面自动局部基（18 个结点）」 |
| `p122-03-tilted-modal.png` | 模态：频率表 + 自动局部基说明 |
| `p122-04-nonlinear-corotational.png` | 非线性：`plate4-corotational` + 大位移结果 |
| `p122-05-flat-legacy.png` | 轴对齐旧模型：无自动局部基提示，`inputHash 335ac379` |
