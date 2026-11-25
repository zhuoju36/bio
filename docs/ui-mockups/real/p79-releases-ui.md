# P79 / T4b：端部释放属性编辑 + 变形/内力图改用单元端位移

分支 `feat-releases-ui`（基线 `a2f8edd`，T4a 的文档/派生/组合结果链路已合并）。
工作目录 `/home/zhuoju36/software-automation/bio-wt/releases-ui`；主工作副本未改动。

## 结论

- 选中 frame 类构件（`beam` / `column` / `brace` / `truss`）时，属性面板出现
  **2 列（i 端 / j 端）× 6 个复选框**的「端部释放」区块；勾选/取消走既有
  `POST /api/struct/members` → 服务端 `edit()` 命令（可撤销、发
  `struct/document-changed`、与求解互斥），模型锁定时客户端先拦（零请求）。
- 机构规则**前置到界面**：一端释放平动 `ux/uy/uz` 或扭转 `rx` 时，对端同名
  复选框禁用并给 tooltip；两端同时释放弯曲 `ry/rz` 是标准铰，允许。
- 全部取消写 `releases: null`，服务端删除该字段；不写 `{i:[],j:[]}`。
- 变形图（静力/组合）在 `CaseResult.elementEndDisplacements` 存在时**按单元**
  绘制：局部 12 元组 → 全局端平动/端转角；共享节点两侧各用各的端转角，
  铰接处出现**折角**。无该字段时完全走原结点位移路径（回归不变）。
- 真机验收 48/48 通过（门式刚架内部铰 → 折角 + 铰端 My/Mz = 0；取消释放后
  变形恢复光滑；锁定态编辑被拦；保存的 project.json 保留 releases）。

## 1. 属性面板交互

实现位置：`packages/bio-plugin-struct-workbench/client/properties.js` +
`client/releases.js`（纯函数共用）+ `client/vdom.js`（原生表单态）。

### 1.1 显示 / 隐藏

| 选中对象 | 端部释放区块 |
|---|---|
| `beam` / `column` / `brace` / `truss` | 显示 12 个复选框 |
| 板 / 墙 / 基础（`wall` / `slab` / `foundation`） | 隐藏（没有端部释放入口，不出现假可编辑控件） |
| 多选且全部是 frame 构件 | 显示**公共状态**；部分释放的分量用 native `indeterminate`（半选） |
| 多选混入非 frame / 已删除构件 | 隐藏（对它们没有可解释的公共释放语义） |
| 模型锁定 | 仍显示，12 个复选框全部 `disabled`，区块下方写锁定原因（不删控件） |

### 1.2 写回路径

```
复选框 change
  → canEditModel(view,'property-apply')  ← 锁定则零 fetch，行内给原因
  → POST /api/struct/members { action:'update', id, member:{ releases } }
  → membersRequest → parseReleasesField（与 validateProjectDocument 同一份
     releases.ts 规则：写法 / 类型 / 机构）
  → store.updateMember(id, patch, 'patch')（一次编辑命令 → 撤销栈 +1）
  → 成功响应后 view.refresh() 重读文档 → 复选框重新按文档状态渲染
```

- 分量按 `ux, uy, uz, rx, ry, rz` **固定顺序**输出；重复项去重；未知分量 /
  未知端 / 非数组一律拒绝（服务端 `member-release-invalid`）。
- 服务端与本任务新增的 `/api/struct/members` 测试覆盖：写 releases、逆序输入
  规范化、`null`/空数组/空对象删除字段、机构拒绝、板/墙拒绝、畸形输入逐条拒绝、
  create 带 releases。测试在 `examples/bio-demo-web/src/struct-edit.test.ts`。
- 多选写回是**逐构件一次编辑命令**：N 根构件 = N 个撤销步（当前没有批量成员
  编辑端点）。界面上一次点击只对每根构件应用同一个意图（勾上/取消），不会
  把不同构件写成不同值。此简化在 §6 再次说明。
- 模型树构件行的 `detail` 单行追加「铰」标记（`workbench.tree.released`）；
  不新增行、不改行高，虚拟列表/懒加载路径不变。

### 1.3 机构规则

只对 `ux / uy / uz / rx` 生效（与 `releaseMechanismIssues` 同一口径）：

- 一端勾选 `ux`（或 `uy/uz/rx`）后，另一端同名复选框 `disabled`，tooltip
  原文「两端同时释放会成为机构；请只释放一端」；
- `ry/rz` 两端同时勾选**不禁用**（标准两端铰接）；
- 多选时，只要任一选中构件的对端已释放该分量，该列同名复选框就禁用——
  宁可少给一个可点项，也不允许一次操作把某根构件写成机构；
- 服务端仍会再校验一次（客户端禁用只是前置，不是唯一防线）。

### 1.4 i18n

属性面板、侧栏、tooltip、错误与成功提示全部走 `t()`；中英词条成对加入
`packages/bio-plugin-struct-workbench/client/messages.js`（英文标 `needs-review`）。
分量标签为 `ux (N)` / `uy (Vy)` / `uz (Vz)` / `rx (T)` / `ry (My)` / `rz (Mz)`，
完整语义在 hint 与 tooltip 中。

## 2. 渲染映射（变形图 / 振型 / 内力图）

### 2.1 数据来源

- 几何：`/api/state.members` 是**单元行**（`StateMember.id` = 文档构件 id，
  `elementId` = 派生单元 id，`from/to` = 该单元端点）。变截面/细分构件会出现
  多行共享同一个 `id`，正好用于按单元绘制。
- 端位移：`CaseResult.elementEndDisplacements`（CSR：`values/offsets/elementIds/
  bases/types`），只在模型确实有释放、且线性静力路径时下发；`frame3d` 段是
  **局部 12 元组** `[u,v,w,rx,ry,rz]×2`，释放端是回代值 `u_b`。
- 组合结果：T4a 已把来源工况的端位移按系数线性合成到同一字段，渲染侧不再区分
  工况/组合。

### 2.2 局部 → 全局

`packages/bio-plugin-struct/client/deformation.js` 新增：

```text
frameAxes(from,to)          // 与 geometry.frameAxes / 内核 frame3d.transform 同式的 JS 镜像
e1 = (p2−p1)/L
h  = hypot(dx,dy)
e2 = h > 1e-12 ? (−dy/h, dx/h, 0) : (1,0,0)
e3 = e1 × e2

全局平动/转角 = u·e1 + v·e2 + w·e3     // 12 元组前 6 / 后 6
```

`end-displacements.test.js` 直接 import 服务端 `frameAxes` 做逐位交叉比对；
镜像漂移时该测试先失败。**不用 `memberBasis` 的 width**：它已叠加截面 β，与
内核局部 y 不是同一个轴。

### 2.3 曲线几何

对每个单元：

```text
p0 = from + scale·t0,  p1 = to + scale·t1      // t = 全局端平动
m0,m1 = hermiteTangents(p0,p1,θ0,θ1,scale,{from,to})
```

- 杆轴/段长仍取**未变形**单元端点（T74 的结论保持）；
- 两端切线用**各自的端转角**：共享节点处两个单元不平均 → 铰接处出现折角；
  无释放端两侧数值相同 → 仍连续；
- `bases !== 'local'` / `type !== 'frame3d'` / 段长 ≠ 12 / 数据坏 → 回退到
  原「结点位移 + `rotationAt`」路径；CSR 坏表整张不用，`warnOnce` 一条原因；
- 变形倍数、着色、自适应范围、原构形显隐、线框批处理都不改；
- 无释放模型不建任何 Map（`buildEndDisplacementIndex(undefined)` 立即返回），
  10 万构件路径与旧版一致；端位移 Map 只在该字段存在时构建。

### 2.4 内力图

内力图仍按**单元**的 `localEndForces` 采样（`elementId` 索引），曲线几何继续
画在**未变形杆轴**上（既有 SAP 式行为；采样/桩号/颜色逻辑不变）。释放端的端力
恒为 0，因此弯矩图在该端收口（My/Mz 都验证为 0）。本任务没有把内力旗面改画到
变形后的轴线上——那会改变既有读数习惯，且任务要求采样/桩号/颜色不变。

> 本门式刚架的跨中荷载是**竖向**的：对水平梁，主弯矩是 `My`（局部 y），
> `Mz` 沿梁本来就恒 0。因此验收同时截 `p79-03-hinge-mz.png` 与
> `p79-03b-hinge-my.png`：Mz 图与数据断言证明铰端 Mz=0；My 图能肉眼看到
> 两侧三角形在跨中收口到零。这个约定差异在数据断言里写清，不用一张"本来
> 就全零"的图冒充证据。

### 2.5 振型

模态结果**没有** `elementEndDisplacements`（T4a 未提供），`rebuildModeShape`
不传该字段，仍用结点位移/结点转角路径。即：有释放模型的振型图在铰接端的
转动显示是**近似**的（释放端节点转角为 0），变形图的类 `u_b` 折角不会出现在
振型里。这是已知近似，不是静默降级——代码注释与本文都写明。

## 3. 测试

| 命令 | 结果 |
|---|---|
| `pnpm test`（含 build） | **0 fail**；`packages/*/src/*.test.ts` 2611（2588 pass / 23 skip）、`packages/*/test/*.test.js` 259、workbench client 694、demo 423 |
| `pnpm run typecheck` | exit 0（21 个 tsconfig.test + 措辞/测试配置检查） |
| `node scripts/i18n-coverage.mjs --check --threshold=0.616` | exit 0；**1628 / 2638 = 61.7%** ≥ 61.6% |
| `node --test packages/bio-plugin-struct/client/*.test.js` | 513 pass |
| `node docs/ui-mockups/real/p79-acceptance.mjs` | **48/48** |

新增/加强的测试：

- `packages/bio-plugin-struct-workbench/client/test/properties-releases.test.js`（11 条）：
  12 复选框、写回命令体、机构禁用 + tooltip、`ry/rz` 不禁用、清空 `null`、
  锁定零请求、板/墙隐藏、多选 indeterminate + 逐构件写回、畸形数据不抛。
- `.../test/model-tree.test.js`：构件行「铰」标记；空数组/未知分量不显示假标记。
- `packages/bio-plugin-struct/client/end-displacements.test.js`（7 条）：
  `frameAxes` 与服务端逐位一致；共享节点两侧切线不同（折角）、端点重合；
  无表回退；变截面 i→首段 / j→末段；坏 CSR 整张不用；铰端 Mz=0。
- `examples/bio-demo-web/src/struct-edit.test.ts`（+6 条）：releases 补丁语义、
  规范化、清空、机构/类型/畸形拒绝、create 带 releases。

## 4. 真机验收

命令（仓库根目录，**5166 端口专用**，脚本按 PID 杀自己启动的服务）：

```bash
node docs/ui-mockups/real/p79-acceptance.mjs
```

环境：`BIO_WORKSPACE_DIR=/tmp/p79-workspace`、`BIO_DATA_DIR=/tmp/p79-data`；
Playwright Chromium `chromium-1234`，1600×1000 / deviceScaleFactor 2。

脚本覆盖：

1. 初始文档无 releases、打开工作区零 `/api/solve`；
2. B1 属性面板 12 个复选框、表头 i 端/j 端；
3. 机构探针：勾选 j 端 `ux` → i 端 `ux` 禁用 + tooltip 原文 → 取消（字段删除）；
4. B1 j 端 `ry+rz`、B2 i 端 `ry+rz` 逐项写回，`/api/struct/state` 文档精确为
   `{j:['ry','rz']}` / `{i:['ry','rz']}`；
5. 「文件 → 保存」下载 project.json 到 `/tmp/p79-workspace/p79-portal-frame.bio.json`，
   逐字段断言 releases 保留；
6. 手动求解（编辑后零自动求解）：响应带 `elementEndDisplacements`；
   共享节点两侧端转角差 Δθ≈4.56e-3 rad → 折角；端平动差 0；
   B1 j / B2 i 的 `My = Mz = 0`；组合结果同样带端位移且铰端弯矩为 0；
7. 锁定态：区块显示原因、12 个复选框禁用、强行派发 change 也零写请求；
8. 解锁（确认删除结果，`/api/struct/results/clear`）→ 取消全部释放 →
   `/api/struct/state` 中 `releases` 字段被删除 → 再求解响应**没有**
   `elementEndDisplacements`（回退结点路径）→ 变形图恢复光滑；
9. 全流程控制台 0 error / 0 pageerror。

截图：

| 文件 | 内容 |
|---|---|
| `p79-01-release-editor.png` | B1 选中，j 端 ry/rz 勾选；模型树 B1「铰」标记 |
| `p79-02-hinge-deformed.png` | 内部铰后变形图；跨中折角（不是光滑曲线） |
| `p79-03-hinge-mz.png` | 弯矩 M_z（竖向结点荷载下梁 Mz 恒 0，见 §2.4） |
| `p79-03b-hinge-my.png` | 弯矩 M_y：两侧三角形在跨中铰处收口到 0（补充证据） |
| `p79-04-unrelease-restored.png` | 取消释放后再求解，变形恢复光滑；释放表全空 |

日志：`p79-verify-log.txt`（48 PASS / 0 FAIL，含每步断言与截图路径）。

## 5. 提交

见 `git log -1`（分支 `feat-releases-ui`）。改动文件：

```
examples/bio-demo-web/src/struct-edit.ts / struct-edit.test.ts
packages/bio-plugin-struct-workbench/client/properties.js
packages/bio-plugin-struct-workbench/client/releases.js（新）
packages/bio-plugin-struct-workbench/client/messages.js
packages/bio-plugin-struct-workbench/client/model-tree.js
packages/bio-plugin-struct-workbench/client/vdom.js
packages/bio-plugin-struct-workbench/client/test/properties-releases.test.js（新）
packages/bio-plugin-struct-workbench/client/test/model-tree.test.js
packages/bio-plugin-struct/client/deformation.js
packages/bio-plugin-struct/client/end-displacements.test.js（新）
packages/bio-plugin-struct/client/viewport.js
docs/ui-mockups/real/p79-*（新）
```

## 6. 遗留 / 明确说明

1. **振型 + 释放**：模态结果没有端位移表，振型图在铰接端的转动显示按节点位移
   近似（释放端为 0），不是 `u_b` 折角。需要精确显示时要等模态结果也携带端位移
   （契约演进，不在 T4b）。
2. **多选 indeterminate**：使用原生 `input.indeterminate`，部分释放显示半选；
   点击半选项 = 把该分量**全部勾上**（再点取消）。多选写回逐构件一条编辑命令，
   N 根 = N 个撤销步；没有批量端点，这是当前命令栈的边界。混入非 frame 构件
   时整块隐藏。
3. **变截面分段**：T4a 派生把 i 端释放只落首段、j 端只落末段，中间段刚接；
   渲染按 `/api/state` 的单元行与 CSR `elementId/start` 对齐，所以首/末段的
   端位移只作用在对应段，中间段仍连续。端位移表包含全部单元（包括未释放的），
   未释放段走同一路径但转角来自 `u_b`，与节点转角数值一致。
4. **My / Mz 约定**：本文 §2.4 已说明竖向荷载下梁的主弯矩是 My；没有改内核
   符号/轴约定（任务边界），也没有为了截图好看伪造 Mz 非零。
5. **非线性 / 施工阶段**：未实现非线性释放（任务边界）。属性面板不做分析类型
   预判；若在非线性/阶段文档里写 releases，文档校验、派生与适配层仍按既有
   `member-release-in-nonlinear` fail-closed（不会静默按刚接算）。线性静力是
   本次验收路径。
6. **内力图基线**：内力旗面仍画在未变形杆轴上（采样/桩号/颜色不变）；"曲线几何
   优先端位移"只用于变形/振型这类**形状**图。释放端的零端力已经让弯矩图在铰处
   收口，因此没有第二套内力几何。
