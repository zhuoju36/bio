# P46 结果表「按分量」视图 + 功能区结果视图联动（feat-results-components）验收证据

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5307，本分支代码）后截的，不是手绘或拼贴。
> 控制台错误见 [`p46-console-errors.txt`](p46-console-errors.txt)（**0**），
> 同一次会话的逐条断言日志是 [`p46-verify-log.txt`](p46-verify-log.txt)，
> 验收脚本是 [`p46-acceptance.mjs`](p46-acceptance.mjs)。

## 复现

```bash
cd /home/zhuoju36/software-automation/bio-wt/comp
PORT=5307 FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts            # 终端 A
BIO_DEMO_URL=http://127.0.0.1:5307/ \
  node docs/ui-mockups/real/p46-acceptance.mjs     # 终端 B（逐条断言 + 截图）
```

演示工作区 = 门式刚架（C1/B1/B2/C2，4 构件 · 5 节点 · 2 支座），页面加载即自动求解。
脚本依次：读总览 → 切「轴力 N」→ 切「弯矩 M_y」→ 点功能区「剪力 V_z」→
切英文 → 重新打开一份未求解文档。

## 逐条验收

| # | 任务要求 | 实测（DOM 文本） | 结果 |
|---|---|---|---|
| ① | 轴力 N | 存在行 `#2 \| 恒载 \| i \| -8.95 \| kN`；柱 `#1 / #4 \| 恒载 \| i \| -30 \| kN`（任务书示例的 30 kN 量级，见下方差异说明） | ✅ |
| ② | 弯矩 M_y 与结果视图一致 | 首行 `#2 \| 基本组合 \| j \| -79.2 \| kN·m`；总览同工况最大弯矩 `-79.2095 kN·m`（3 位有效数字 → 79.2） | ✅ |
| ③ | 点功能区「剪力 V_z」联动 | 底栏从「构件表」自动切到「结果表」，选中分段 `剪力 V_z`，表头 `构件 \| 工况 \| 端 \| 值 \| 单位`，首行 `#3 \| 基本组合 \| i \| -48.7 \| kN` | ✅ |
| ④ | 未求解空态 | 重新打开文档（未求解）后结果表显示 `尚未求解`，0 条数据行、无 `0`/`0.000` | ✅ |
| ⑤ | 英文 | 分段 `Overview / Displacement / Axial N / Shear V_y / Shear V_z / Torsion T / Bending M_y / Bending M_z`；列头 `Member / Case / End / Value / Unit`；端号 `i/j`、单位 `kN`、`kN·m`、`mm` 不变 | ✅ |
| ⑥ | 控制台 0 错误 | `p46-console-errors.txt` 为空文件 | ✅ |

### 数值链路（为什么这些数字可信）

- **轴力与支座反力对得上**：恒载下两根柱轴力各 30 kN（受压），总览「支座反力」
  也是 30 kN——单工况竖向平衡，端力表与反力表两条独立通道互相印证。
- **M_y 与总览最大弯矩对得上**：总览的「最大弯矩」取 `My/Mz` 的四个下标绝对值
  最大，按分量视图只取当前分量的两端；同一工况下两者必然相等。脚本断言
  `|首行| === |总览|`（按 3 位有效数字）。
- **位移与总览最大位移对得上**：位移分量 基本组合 2.31 mm ↔ 总览 `2.31386 mm`。

## 与任务书示例的三处差异（如实报告）

任务书 ① 的示例是 `构件 #2 | 恒载 | i | 30.000 | kN`。真实演示模型上对不上，
原因有三条，都不是实现取巧：

1. **构件编号不同**：演示工程的门式刚架是 `柱 #1 C1 / 梁 #2 B1 / 梁 #3 B2 /
   柱 #4 C2`。`#2` 是梁 B1，恒载轴力 **−8.95 kN**；任务书的 30 kN 量级落在两根
   **柱 #1 / #4**（各 −30 kN）。脚本把两条都钉住，README 截图里也能看到模型树。
2. **符号**：结果视图口径是「拉为正」（`RESULT_FORCE_VIEWS` / `sectionForcesFromTuple`），
   柱在恒载下受压 → 显示 `-30`。任务书示例写成 `30.000`（绝对值写法）。
   数据层同时返回 `value`（带符号，界面显示）与 `absValue`（排序用），
   没有把符号丢掉——丢掉会让"拉/压"和弯矩正负失去意义。
3. **小数位**：任务要求「值保留 **3 位有效数字**」，本仓库统一的读数规则是
   `displayNumber`（`units.js`，3 位有效数字 + 1e-9 残差归零）→ `-30`、`-8.95`、
   `48.2`、`0.000`。示例里的 `30.000` 是 3 位**小数**，与「3 位有效数字」互斥；
   实现按任务文字取 3 位有效数字。若复核时要求固定 3 位小数，只需把
   `tables.js` 的 `componentValueText` 换成 `toFixed(3)`（一处、可单测），
   但这会与结果面板的读数风格不一致。

## 联动实现（为什么不是改功能区命令）

结果视图命令在 `bio-plugin-struct`（另一个议程的领地，本任务禁改）。联动在
`client/result-view-link.js`，收两条通道：

1. **正式契约**：窗口事件 `bio:struct-result-view`，载荷
   `{ component } | { command } | { view } | { resultView }`。结构插件在
   `run()` 里补一行派发即通——这是仓库既有的跨包约定（同
   `bio:struct-selection-changed` / `bio:struct-show-table-tab`）。
2. **当前可用的过渡通道**：`shell.ribbon.root` 上的点击委托，从
   `event.target` 上溯找 `[data-command]`（`bio-ui` 给每条命令渲染的稳定
   属性），再按命令 id 映射到分量。**不按标题文字猜**，也不碰结构插件代码。
   `stress` / `mode` 不映射（不是单分量内力图，切过去会让表显示与画布无关的列）。

命中后 `tables.js` 的 `showResultComponent` 会**同时**切分量并把底栏切到结果表
（否则分量切了也看不见）。控制台 0 错误；两条通道都有单测。

## 截图

| 文件 | 内容 |
|---|---|
| [`p46-01-overview.png`](p46-01-overview.png) | 结果表默认「概览」（六列，原行为不变） |
| [`p46-02-axial-n.png`](p46-02-axial-n.png) | 切「轴力 N」：列变 构件/工况/端/值/单位 |
| [`p46-03-moment-my.png`](p46-03-moment-my.png) | 切「弯矩 M_y」 |
| [`p46-04-linked-shear-vz.png`](p46-04-linked-shear-vz.png) | 点功能区「剪力 V_z」→ 底栏自动切到结果表 V_z（整页：功能区 ✓ 与底栏同屏） |
| [`p46-05-english.png`](p46-05-english.png) | 英文：分量标签 / 列头英文，单位与符号不变 |
| [`p46-06-unsolved.png`](p46-06-unsolved.png) | 未求解工作区：`尚未求解`，无 0 |

## 自动化验证（本分支实跑）

```text
./node_modules/.bin/tsc -b                                   # exit 0
pnpm run typecheck                                           # 通过（含 check-joint-node-wording）
node scripts/i18n-coverage.mjs                               # 56.6% → 57.1%
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js   # 529 pass / 0 fail（原 499）
node --test packages/bio-plugin-struct/client/*.test.js                  # 360 pass / 0 fail
FEMRS_MODULE=… node --test examples/bio-demo-web/src/*.test.ts          # 318 pass / 0 fail
node docs/ui-mockups/real/p46-acceptance.mjs                            # 全条通过，控制台 0 错误
```

没有放宽任何既有断言；新增测试见 `client/test/results-components.test.js`、
`client/test/result-view-link.test.js` 与 `client/test/tables.test.js` 末尾的 P46 段。
