# P99 支座六自由度可独立设置 + 逐自由度 3D 符号

## 结论

- `Support.preset` 新增 `custom`：固定掩码由用户任意组合（0–63），不再受
  "预设 → 掩码唯一映射"限制；旧预设（fixed/pinned/roller/spring/one-way）
  的文档、校验、派生逐位不变。
- 支座对话框六个复选框可独立勾选；任一手改把预设切成「自定义」，并实时显示
  「固定 / 自由 / 弹簧」摘要；补 6 个弹簧刚度输入（0 = 不设）。
- 3D 支座符号改为**逐自由度**：平动固定 = 轴色直箭头 + 挡板，转动固定 =
  绕轴圆弧 + 箭头，弹簧自由度 = 轴色短螺旋；无约束不画；有局部轴时沿局部轴；
  线框模式画直线 / 弧线 / 锯齿。HUD 有图例说明形状与轴色。
- 模型树与属性面板显示自由度状态；属性面板可直接编辑六个复选框（走同一
  `/api/struct/restraints` patch，锁定 / 无改动 / 空组合零请求）。

## custom 契约

| 场景 | 校验 | 错误码 |
|---|---|---|
| `custom` 缺 `fixed` | error | `support-custom-mask-missing` |
| `custom` 的 `fixed` 非 0–63 整数 | error | `support-mask-out-of-range` |
| `custom` `fixed=0` 且无正弹簧 / 非零沉降 | error | `support-custom-empty` |
| `custom` 同一自由度固定 + 弹簧 | error | `support-springs-conflict` |
| 旧预设 `fixed` 与映射不一致 | error（不变） | `support-mask-preset-mismatch` |
| `spring` 无刚度 / 全 0 | error（不变） | `support-springs-missing` |

- 派生：`custom` 直接把 `fixed` 掩码转进 IR `Restraint.fixed`，不查预设映射；
  `custom` 缺 `fixed` 时派生显式失败（不静默按 0）。
- store / `/api/struct/restraints`：创建、更新（patch 合并）都走同一入口守卫；
  一次调用一个撤销步（真机里 create → undo → redo 已验证）。
- 局部轴：`custom` 与旧预设一样，`fixed` / `springs` 的分量按 `axes` 局部系
  解释；3D 符号沿局部轴方向。

## UI 交互

**新建对话框**（`struct.viewport.support.*`）

- 预设下拉 6 项：固定 / 铰接 / 滚动 / 弹性 / 单向 / 自定义。
- 选择快捷预设 → 六个复选框设为该预设掩码；任一手改 → 预设变「自定义」。
- 勾选 = 固定该自由度，取消 = 释放；实时摘要：
  `固定：UX RX RY RZ · 自由：UY UZ`（有正弹簧时追加 `· 弹簧：UZ`）。
- 六个弹簧刚度输入（UX…RZ；0 = 不设，平动 N/m、转动 N·m/rad）。
- 前置提示：空自定义 / 弹性预设无刚度 / 非法刚度在发请求前拦下；服务端仍是
  权威，冲突与预设校验错误原样显示在对话框错误框。
- 保留锚点显示、保存/取消、模型锁守卫。

**属性面板 / 模型树**

- 模型树行：`#13 自定义 1/6`（固定数 / 总数，窄列可读）；完整自由度与弹簧
  清单在行 `title` 悬停与属性面板。
- 属性面板：预设、固定自由度清单、弹簧自由度清单、弹簧刚度；顶部「自由度
  （勾选 = 固定）」六个复选框 + 「应用自由度」。
- 应用语义：勾回当前预设默认组合时保留预设，否则发
  `{preset:'custom', fixed}`；没有改动 / 空组合 / 锁定态都不发请求。

## 3D 符号规则

| 掩码位 / 来源 | 形状 | 颜色 | 方向 |
|---|---|---|---|
| uX / uY | 直箭头 + 端部挡板 | `palette.axisX` 红 / `axisY` 绿 | 沿 +x / +y（局部轴存在时沿局部轴） |
| uZ | 直箭头 + 端部挡板 | `axisZ` 蓝 | 沿 −z（向下；局部系同样取负） |
| rX / rY / rZ | 约 270° 圆弧 + 端部箭头 | 对应轴色 | 绕局部 x / y / z，圆心沿轴外移 0.55u |
| `springs[dof] > 0` | 短螺旋（5 圈） | `palette.spring` | 沿该自由度轴 |
| 无约束 | 不画 | — | — |

- 尺寸随 `unit = clamp(extent × 0.05, 0.16, 1.2)`；箭头起点离节点 0.55u、
  环半径 0.85u，避免埋进柱/梁截面。
- 全 6 固定 = 三直箭头 + 三环（不再只画一个墩）；掩码非空时保留一个小基座，
  它不表达约束种类。
- 线框模式：基座小方块 + 斜腿，另按同一规则画直线 + 横挡（平动）、弧线 +
  两段箭头（转动）、锯齿（弹簧），顶点色同轴色。
- 选中 / 拾取仍按原组 / 节点，`userData.supportKind` 保留，新增
  `userData.supportMask / supportSprings / supportSymbols` 供诊断。

## 测试

单测（Node，`node --test`）：

- `packages/bio-struct-analysis/src/validate-document.test.ts`：custom 任意掩码、
  缺掩码、空组合、同自由度固定 + 弹簧、旧预设 mismatch 不变。
- `packages/bio-struct-model/src/store.test.ts` / `derive-ir.test.ts`：custom
  create/update、派生掩码、缺掩码/空组合/冲突、旧预设映射不变。
- `packages/bio-plugin-struct/client/support-dofs.test.js`：预设→掩码、摘要、
  payload、非法弹簧。
- `packages/bio-plugin-struct/client/support-symbols.test.js`：符号数量/轴/
  方向、转动环几何、局部轴、无约束不画。
- `packages/bio-plugin-struct/client/wire.test.js`：线框逐自由度段数与颜色。
- `packages/bio-plugin-struct-workbench/client/test/support-dofs.test.js`：
  属性面板复选框、摘要、patch、锁定/无改动/空组合零请求。
- `examples/bio-demo-web/src/struct-edit.test.ts`：custom 入口校验、patch 保留。

`pnpm test`（本轮实际输出）：

| 套件 | 数量 | 结果 |
|---|---|---|
| `packages/*/src/*.test.ts` | 2868 | 0 fail |
| `packages/*/test/*.test.js` | 289 | 0 fail |
| workbench client test | 822 | 0 fail |
| demo src test | 582 | 0 fail |

`pnpm run typecheck` 通过；`check:styles` 新增 0（未改基线）；i18n 覆盖率
65.9%（≥ 65.7%）。

## 真机验收

`node docs/ui-mockups/real/p99-acceptance.mjs`（端口 5149，隔离
`/tmp/p99-support-dof-*`；Chrome + Playwright）**35/35 PASS**：

1. portal-frame 旧文档 /api/state 200，2 个 fixed 支座未被迁移改写
   （`p99-04-legacy.png`）。
2. 真实 `/api/struct/restraints`：支座 #8 → custom UX+UY+UZ+RX+RZ、
   #9 → custom 仅 UZ；新建六向全固（构件 2 i 端）与固定 UX + 弹簧 UZ
   （构件 3 j 端）；撤销 4→3、重做 3→4。
3. 错误码：custom 缺 `fixed` → 422 `support-custom-mask-missing`；同自由度
   固定 + 弹簧 → 422 可读冲突消息。
4. 3D：实体模式箭头 / 环 / 弹簧与 HUD 图例（`p99-02-support-symbols.png`）。
5. 对话框：预设 6 项、六复选框、取消 UY/UZ 后摘要实时变化、预设保持自定义
   （`p99-01-support-dof-dialog.png`）。
6. 求解：仅 UZ 支座 X/Y 反力 ≈ 0、Z 反力 41 197.88 N；风载工况 ΣRx = −30 kN
   （与约束掩码一致）。
7. 模型树 `5/6`、`1/6`、`6/6`；属性面板自定义预设 + 弹簧自由度 + 可编辑
   复选框（`p99-03-support-summary.png`）；锁定后应用自由度零写请求并给出
   「模型已锁定」原因；控制台 0 error、无意外 4xx/5xx。

日志：`docs/ui-mockups/real/p99-verify-log.txt`。

## 遗留

- **弹簧输入只在新建对话框**；属性面板只读显示弹簧自由度与刚度，改刚度仍需
  重建支座或走 API。理由：本轮优先把"六自由度可独立设置"做完整，避免两个
  编辑入口语义漂移。
- **局部轴编辑仍在属性面板既有 `axes` 编辑器**；新建对话框没有 α/方向输入，
  但 3D 符号与派生都按局部轴解释。
- **单向 / 只受压支座**未做（需要非线性接触语义，任务明确另议）；`one-way`
  仍按双向竖向约束处理，符号与 roller 相同。
- 模型树窄列只显示"固定数 / 总自由度"，完整清单在悬停 `title` 与属性面板。
