# P44 界面验收证据（R3：面板长文 / 对话框正文 / 错误提示接进 t()）

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5304，分支 `feat-i18n-r3`）后逐条操作截下来的。
> 复现命令见文末；语言切换走的是设置抽屉里的真实下拉，不是直接改存储。

## 覆盖的验收项

| # | 验收 | 证据 |
|---|---|---|
| 1 | 切英文后模型树分组名/摘要/空态、属性字段名、结果面板、荷载面板、表头、工况树都变英文 | `p44-en-*.png` + 脚本断言（`p44-verify.txt`） |
| 2 | 单位与分量符号不翻译（β、L / m、mm、kN、M_y…） | 表头断言 `β`、`L / m`；时程轴标题断言含 `mm` / `rad` |
| 3 | 切回中文全部恢复 | `p44-zh-restored.png` + 断言 |
| 4 | 刷新后语言保持 | `p44-en-after-reload.png` + `localStorage['bio-ui.locale.v1'] === 'en-US'` |
| 5 | 英文下错误外壳翻译、内核诊断码原样保留 | `test/i18n-render.test.js`：`Solve failed: [MATRIX_SINGULAR] singular matrix`（服务端原文逐字保留） |
| 6 | 控制台 0 错误 | `p44-console-errors.txt`（空文件） |

## 截图

| 文件 | 内容 |
|---|---|
| `p44-en-overview.png` | 英文整页（左树 / 中视口 / 右属性+分析+结果 / 底栏表） |
| `p44-en-model-tree.png` | 英文模型树：Nodes / Members / Slabs / Walls / Supports / Constraints / Prestress / Cables / Loads / Construction stages + 摘要 |
| `p44-en-properties.png` | 英文属性面板段标题 |
| `p44-en-properties-selected.png` | 选中构件后的英文字段名（Section / Material / β / Offset / Behavior） |
| `p44-en-results.png` | 英文结果面板（Max translation / Max rotation / reactions / Code checks） |
| `p44-en-loads.png` | 英文荷载面板（Load patterns / + New pattern / Load cases / Load combinations） |
| `p44-en-tables.png` | 英文表头（ID / Type / Section / Material / β / L / m / Status） |
| `p44-en-case-tree.png` | 英文工况树（分析段切到工况树面板） |
| `p44-en-after-reload.png` | 刷新后仍是英文 |
| `p44-zh-restored.png` | 切回中文（全部恢复） |

## 已知边界（不作为本轮验收）

- **外壳段标题 / 功能区组名仍停在启动语言**（如「属性」「分析」「结果」「文件」）：
  它们由 R2 在模块加载时 `t()` 求值并写进 `GROUP_TITLES` / 注册参数，语言切换只
  `ribbon.refresh()` 不重建段标题。属 R2 外壳接线范围，本轮未改 `shell.ts`。
- **视口图例长说明**（位移云图说明、原始构架、内力图说明）仍是中文：这些是
  3D 视口的结果诊断文本，不在 R3 的「面板 / 对话框 / 错误外壳」清单内；
  `viewport.js` 的点画对话框、提示条、框选回执、右键菜单已接入。
- **构件/材料/样式名是文档数据**，不翻译（例如 `恒载样式`、`C30`），这是数据而非 UI 文案。

## 复现

```bash
PORT=5304 FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts
BIO_DEMO_URL=http://127.0.0.1:5304/ node docs/ui-mockups/real/p44-acceptance.mjs
```

脚本失败会直接抛错；成功最后一行打印 `PASS`。`p44-verify.txt` 是本次运行的
逐条记录，`p44-console-errors.txt` 是控制台错误原文（0 条 = 空文件）。
