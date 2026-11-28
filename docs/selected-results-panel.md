# 右栏结果面板：只显示唯一选中的构件 / 结点（P158）

> 用户裁决（P158 原文）：「右边栏的结果面板，只用来显示选中的构件或者节点的结果，
> 且只当选中单个构件或者节点的时候有效。」
>
> 本文记录这条规则的**选择闸门、数据口径与边界**。实现分两层：
> 纯函数 [`selected-result.js`](../packages/bio-plugin-struct-workbench/client/selected-result.js)
> 产出视图模型，[`results.js`](../packages/bio-plugin-struct-workbench/client/results.js)
> 只负责把它画成 vnode。

## 一、为什么重写，而不是在旧面板上加过滤

旧结果面板展示的是**按工况汇总的极值**：全模型平动 / 转动最大值、模态频率表、
时程曲线、规范验算判据。这些数字没有"属于哪一根构件 / 哪一个结点"的上下文，
用户选中 B 构件时看到的可能是 A 构件的极值。仅把旧内容"过滤"成单选时的结果，
仍会让用户在选中 B 时看到 A 的数字，因此旧汇总 UI **整体移除**：

| 旧 UI | P158 之后 |
|---|---|
| 每工况平动 / 转动极值 | 不渲染（`splitMaxAbsComponent` 仅作为底栏表格的纯函数保留） |
| 模态频率 / 周期 / 参与质量表 | 不渲染 |
| 屈曲因子表 | 不渲染 |
| 时程峰值表 / 时间-位移曲线 | 不渲染（`time-history-view.js` 作为纯函数保留，但结果面板不再调用） |
| 规范验算三态 / 判据列表 | 不渲染 |

面板标题、槽位、分组与两个组合点（`results.sections` / `results.columns`）不变。

## 二、选择规则（硬规则，先于结果三态）

选择状态来自 `store.state.selectionSet = { members: number[], nodes: number[] }`
（树点击、视口框选、脚本事件都写这里）。规则只有三条：

| 选中集合 | 模式 | 面板内容 |
|---|---|---|
| `members.length === 1 && nodes.length === 0` | 构件模式 | 该构件的派生单元端力（或面构件摘要） |
| `nodes.length === 1 && members.length === 0` | 结点模式 | 该结点的位移 / 反力 |
| 0 个 / 多个 / 构件 + 结点混选 | 提示模式 | **只有提示**，没有任何旧汇总数字 |

提示文案：

- 0 个：「在模型树或视口中选中一个构件或节点查看结果」
- 多个：「当前选中 N 个对象；请只选中一个构件或节点」
- 混选：「请只保留一个构件或节点」

**选择闸门先于结果三态**：即使模型尚未求解 / 结果已过期，只要没有唯一目标，
面板也只给选择提示。这样"没有唯一目标"永远不会被误读成"结果就是这样"。

只有唯一目标确定后，才进入三态判断：

| 状态 | 条件 | 面板 |
|---|---|---|
| `unsolved` | 没有 `run` 且 `stale === false` | 「尚未求解」+「点「求解」（F5）后这里显示结果」；可附读结果失败原因 |
| `expired` | `stale === true`（即使 `run` 还在） | 「结果已过期」+ 重算提示；**不显示任何旧数值 / 旧判据** |
| `invalid` | `run.result` / `run.result.cases` 形状坏掉、目标工况不存在 | 明确原因 + 「请重新运行分析」；不给数字 |
| `ready` | 其余 | 按目标类型分派到构件 / 结点内容 |

`resultError` / `solveError` 仍按旧口径显示：读结果失败与"从未求解"分开；
求解抛错的服务端原文不经改写。

## 三、工况选择

结果面板正在看哪条工况由 `store.state.resultCase`（功能区 `struct.result.case`
下拉）决定。解析顺序：

1. `resultCase` 在静力结果 `run.result.cases` 里 → 用它；
2. 否则用本次求解记录的唯一工况名 `run.caseName`（如果它在结果里）；
3. 只有一条静力结果 → 用它；
4. 多条静力结果且没有选中值 → 「请先在结果页工况下拉里选择一个工况」，
   **不替用户挑第一条**；
5. 没有静力结果 → 看是不是模态 / 屈曲 / 时程 / 施工阶段（见 §六）；
6. 仍没有 → 「这次结果没有任何可显示的静力工况结果」。

`resultCase` 指向一条不在静力结果里的模态 / 屈曲 / 时程工况时，走 §六 的限制提示，
而不是报"结果坏掉"；指向完全不存在的结果时才报「结果里没有工况「X」」。

## 四、构件模式

### 4.1 构件 → 派生单元

映射只认宿主桥接的 `memberToElements`（`Map<memberId, elementIds>`）：

- 有映射且该构件有派生单元 → 逐个单元列出；
- 映射存在但该构件没有条目（例如只导荷面）→ 明确「没有派生单元」；
- **没有映射**（`undefined`）时只做一种受限回退：端力表里恰好出现一个与构件 id
  相同的单元 id 时采用它，并显示「回退口径」。映射存在时**绝不**按 id 相等去猜，
  否则细分 / 变截面构件会读到别人的端力；
- 映射形状坏掉（不是 `Map`）→ 明确原因。

### 4.2 局部 12 元组

`localEndForces` 是逐单元 CSR 表（`values / offsets / elementIds / bases / types`）。
只有同时满足以下条件才按构件端力解释：

- `segment.basis === 'local'`（缺失也算"不能证明是 local"）；
- `segment.type ∈ { frame3d, frame3d-plastic }`；
- `segment.values.length === 12`。

任一不满足 → 显式原因（「该单元端力不是局部 12 元组（type/basis），不按构件端力解释」
或「端力长度 N 不是 12」），不补 0、不硬切。

**布局与符号**（与视口 / 结果表同一口径，见
[`results-components.js`](../packages/bio-plugin-struct-workbench/client/results-components.js)）：

```text
局部 12 元组：i 端 0..5，j 端 6..11
i 端：N = −l[0]、Vy = +l[1]、Vz = +l[2]、T = −l[3]、My = −l[4]、Mz = −l[5]
j 端：N = +l[6]、Vy = −l[7]、Vz = −l[8]、T = +l[9]、My = +l[10]、Mz = +l[11]
```

轴力以**受拉为正**，因此 `N = −local[0] = +local[6]`。面板把这句话原样写在端力表下方，
不静默翻号。多段构件逐段给出 `elementId`，每段一张「分量 × i 端 / j 端」表。

单位换算只走 [`units.js`](../packages/bio-plugin-struct-workbench/client/units.js)：
力 `kN`、力矩 `kN·m`；数值右对齐。

### 4.3 面构件边界

面构件（`shell3` / `shell4` / `plate*` / `membrane*`）的端力是**全局分量**
（壳 24 个、三角壳 18 个 …），不是梁的局部 12 元组。面板不把它们硬凑成
`N / Vy / Vz / T / My / Mz`，而是给一张紧凑摘要：

| 单元 | 类型 | 分量数 | 最大绝对值 |
|---|---|---|---|
| #201 | shell4 | 24 | 54300 |

并明确写：「面构件没有局部 12 元组端力，请用结果表查看。」

最大绝对值只是**混合分量**的量级参考（力与力矩量纲不同），不用于校核。
面构件按文档 `member.kind === 'surface'` 判定；框架构件若派生出 shell 段，
按"口径 / 类型对不上"报错，而不是悄悄改成面摘要。

### 4.4 缺数据

`localEndForces` 缺失、CSR 形状坏掉、偏移越界、含 NaN/Infinity 时，整表或该段
**不给数字**并说明原因。0 是一个合法端力，不能用 0 遮住"没有数据"。

## 五、结点模式

### 5.1 下标

与视口同一条约定：

```text
start = (nodeId − 1) × dofs
```

`dofs` 来自 `run.dofs`；`nodeId` 是结果里的 1 起结点序号。以下情况整块不给数字：

- `dofs` 不是正整数；
- 数组长度不是 `dofs` 的整数倍；
- `nodeId` 超出 `length / dofs`；
- 本结点的任一分量含 NaN / Infinity。

### 5.2 位移

按自由度顺序显示 `uX, uY, uZ, rX, rY, rZ`（`dofs` 少于 6 时只显示实际存在的
分量；超出 6 的未知分量用 `dN` 占位）。前 3 个按 `toDisplayLength`（mm），
其余按 `toDisplayRotation`（rad）。

### 5.3 反力

`caseResult.reactions` 存在且本结点六分量**不全为 0** 时，显示
`FX, FY, FZ, MX, MY, MZ`：

- 结果没有 `reactions` → 「该结果未提供反力」；
- 有数组但本结点六分量全为 0 → 「该结点没有反力（非支座/被约束）」，
  **不显示六行 0**；
- 长度 / 非有限值问题 → 明确原因，不给数字。

反力是结点量；面板不把反力当成"构件端力"，也不按构件聚合。

## 六、结果类型限制

单构件 / 结点面板只支持**静力工况**（线性静力、非线性静力、P-Δ、弧长、组合的
静力结果都在 `run.result.cases` 里）。模态 / 屈曲 / 时程 / 施工阶段结果没有
"某条工况的局部端力 / 结点位移场"：

```
当前是模态/屈曲/时程/施工阶段结果，单构件/节点结果面板暂只支持静力工况；
请切到静力工况或结果表
```

**不替换成第一条静力工况**：那会让用户以为模态结果就是那条静力结果。

## 七、i18n / 测试 / 验收

- 所有用户可见文案在 `client/messages.js` 的 `workbench.selected-results.*` 下，
  中英成对；面板不硬编码中文。
- 纯函数测试：
  [`client/test/selected-result.test.js`](../packages/bio-plugin-struct-workbench/client/test/selected-result.test.js)
  覆盖选择闸门、三态、局部 12 元组符号、面构件边界、结点下标 / 非有限值、
  工况选择与结果类型限制；
  [`client/test/results.test.js`](../packages/bio-plugin-struct-workbench/client/test/results.test.js)
  覆盖渲染层与"旧 UI 不再出现"。
- 真机验收：
  [`docs/ui-mockups/real/p158-acceptance.mjs`](p158-acceptance.mjs)
  （端口 5219）。它用三层框架夹具求解，独立从 `run.result.cases[*]` 的
  `localEndForces` / `displacements` / `reactions` 取数，与面板文字逐值对拍，
  并截图选构件 / 选结点 / 多选 / 过期四种面板状态。

## 八、已知边界（不在本任务范围）

- 时程结果的**当前时间帧**端力 / 位移不在本面板支持（任务书明确"optional"）；
- 结点编号使用结果数组的 1 起序号，不是文档里的坐标簇 id；
- 面构件只给摘要，不画分量表；需要逐分量请用底栏「结果表」；
- 组合结果若求解器未导出局部端力，按"缺数据"显式提示，不反推。
