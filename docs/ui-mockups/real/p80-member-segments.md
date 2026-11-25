# P80：构件级细分（`DocumentMember.segments`）

分支 `feat-member-segments`（基线 `7b8e15b` = P1 合并后的主线）。
工作目录 `/home/zhuoju36/software-automation/bio-wt/member-segments`；主工作副本未改动。

## 结论

- `DocumentMember.segments?: number`（**仅 frame**，1–64 整数）：沿杆长等分 N 段，
  每段一个常截面 `frame3d`。缺省 / 1 = 不细分；写出时 `segments: 1` 规范化删除
  （与省略逐位等价）。
- 与**变截面 `taper`**、**双向板虚面导荷切分**互斥：同时出现时文档校验 error、
  派生显式失败；不静默乘爆段数、也不静默丢段。本期只支持一种分段机制。
- 中间结点按 `nodeKey` 复用已有结点；端部释放 / 刚臂偏移只落**首段 i / 末段 j**，
  中间段刚接且无偏心；自重、分布荷载、质量按段分配。
- `inputHash`：`segments` 改变派生结点 / 单元 → hash 变；`segments: 1` 与省略
  → hash 相同。
- 属性面板只对 frame 显示「细分段数」数字输入（1–64）；非法值行内报错、锁定态
  零写请求；多选只显示公共值 / 「多个值」，不在多选下编辑（简化见 §7）。
- 真机验收 **33 / 33** 通过（端口 5165，门式刚架；真实求解）。B1 设 4 段后
  结点 5→8、单元 4→7，模型树仍一行 B1；B1 端位移 / 首末段端力与 1 段基线
  相对误差 **4.2e-15 / 2.4e-15**（< 1e-9）。64 段求解 3.06 s（68 结点 / 67 单元）。

## 1. 字段契约

```ts
interface DocumentMember {
  // …（P1 的 kind / points / corners / surface / taper / releases / offsets …）
  readonly segments?: number   // 1–64 整数，仅 frame；缺省 / 1 = 不细分
}
```

| 输入 | 结果 |
|---|---|
| `segments` 缺省 / `1` | 不细分（1 个单元）；写出时删除该键 |
| `2…64` 整数（frame） | 等分 N 段、N 个 `frame3d` |
| `0` / `65` / `1.5` / `NaN` / 字符串 | `member-segments-invalid`（文档）/ `segments-invalid`（派生） |
| `surface` / `solid` 带该字段 | `member-segments-not-applicable`（文档）/ 同名错误（派生） |
| `taper` + `segments>1` | `member-segments-taper-conflict`（文档）/ `segments-taper-conflict`（派生） |
| 双向板虚面导荷切分的边梁 + `segments>1` | `member-segments-load-only-split-conflict`（文档）/ `segments-load-only-split-conflict`（派生） |

常量在 `packages/bio-struct-analysis/src/document.ts`：
`MEMBER_SEGMENTS_MIN = 1`、`MEMBER_SEGMENTS_MAX = 64`。

**双向板冲突的校验实现**：校验器不能 import 派生包（依赖方向），所以在
`validate-document.ts` 里复刻了判定所必需的一段（矩形虚面 `b/a < 2` + 45°
折点落在哪些覆盖梁内），与 `derive.ts` 的 `planLoadOnlySplits` 同口径；
`member-segments.test.ts` 用同一份虚面文档验证"校验无冲突的单向板在派生里
确实按等分而非折点切分"，防止两边漂移。

## 2. 派生规则

实现位置：`packages/bio-struct-model/src/derive.ts`。

```
ratios = [0, 1/N, 2/N, …, 1]
nodeIds = ratios.map(at => nodeOf(pointAtRatio(member, at)))   // nodeKey 合并
for each segment:
   element.type = rules.elementTypeFor(member, analysisType)
   props = elementPropsFor(...)                // 同一常截面 / 材料 / density
   index !== 0          → delete props.offI    // 刚臂只落首段 i
   index !== N-1        → delete props.offJ    // 刚臂只落末段 j
   releases = elementReleasesForSegment(...)   // i 只落首段、j 只落末段
   elementRatios[id] = [startAt, endAt]        // 线荷载 / 导荷映射
```

- **结点**：等分点先按几何插值，再走 `nodeOf` 的 `nodeKey`（1e-6 m）合并；
  与其它构件端点重合时复用。段长必须 `> nodeTolerance`，否则
  `segments-too-small`（消息给出长度 / 段长 / 容差）。结点逐轴量化还可能把
  略大于容差的段并掉，派生按实际 `from === to` 再兜一次，不让零长度单元进 IR。
- **分析类型**：线性 `frame3d` 与几何非线性 / 弧长 `frame3d-corotational` 都按
  段数派生；集中塑性铰（`frame3d-plastic`）本期显式拒绝叠加（容量只定义在整根
  构件两端，中间段会多出文档里没有的铰）。
- **释放 / 偏心**：`elementReleasesForSegment` 与 `props.offI/offJ` 同一口径，
  中间段刚接、无偏心。
- **荷载 / 质量**：自重由 `density` × 每段体积自动按段累加；分布线荷载
  `appendLineLoad` 对 `memberToElements` 的每个单元施加同一集度（总荷载
  `q·ΣL = q·L` 守恒）；结点荷载按坐标落在细分结点上；`elementRatios` 记录每段
  参数区间，供按桩号取值的荷载路径使用。
- **上限**：字段本身限制 1–64；默认 1 不改变任何现有模型，100k 构件不会默认细分。

## 3. inputHash

`hashAnalysisModel` 用规范化序列化覆盖整份 IR（结点 / 单元 / 释放 / props），
不维护字段清单。因此：

- `segments: 4` vs 省略 → 结点 / 单元数不同 → **hash 不同**；
- `segments: 1` vs 省略 → 派生 IR 逐位相同 → **hash 相同**；
- 纯文档编辑 `segments: 1` 也被 store 规范化删除，不会让保存后的文档出现两种
  "等价的空"。

测试：`packages/bio-struct-model/src/member-segments.test.ts` 的
`inputHash：segments 变化 → hash 变；segments:1 与省略逐位相同`。

## 4. 结果与界面

- 求解结果 `localEndForces` / `elementEndDisplacements` 仍**逐单元**给出；
  `memberToElements` 一对多，界面按它把单元归到构件。
- 构件表 / 结果表的内力聚合（`summarizeMemberForces`、
  `componentExtremesReport`）本来就遍历 `memberToElements` 的**全部**单元取
  绝对值最大，而不是只取首末单元；本次没有改实现，只补回归测试
  `client/test/tables-segments.test.js`：
  - 构件 j 端（末段 j）的端力必须参与取大；
  - 中间段跨内更大时也参与包络；
  - 结果表的 `elementId` / `end` 指到真正取极值的段。
- 变形图 / 内力图按 `/api/state.members` 的**单元行**绘制（多段共享同一个
  构件 id）；模型树仍按 `document.members` 显示，一根构件一行。
- 属性面板（`client/properties.js`）：
  - frame 显示「细分段数」输入（回显当前值，缺省 1 段）＋「保存」；
  - 本地校验空 / 小数 / 0 / 65 / 非数字 → 行内红字、零请求；
  - 写入走 `POST /api/struct/members` 的既有 `edit()` 命令（撤销 / 文档事件 /
    与求解互斥）；
  - 锁定态仍显示控件，但点保存零写请求并说明原因；
  - 变截面构件显示警告并阻止保存（本期边界）；
  - 多选只显示公共值或「多个值」，不出现编辑控件。

## 5. 测试

| 包 / 范围 | 基线 | 现在 | 新增 |
|---|---|---|---|
| `packages/*/src/*.test.ts` | 2631 | **2656**（2633 pass / 23 skip） | +25（model 16 + analysis 9） |
| `packages/bio-plugin-struct-workbench/client/test/*.test.js` | 694 | **711** | +17（面板 13 + 聚合 4） |
| `examples/bio-demo-web/src/*.test.ts` | 425 | **432** | +7（HTTP 编辑端点） |
| `packages/bio-struct-analysis/src/*.test.ts` | 794 | **803** | +9（文档校验） |
| `packages/bio-struct-model/src/*.test.ts` | 473 | **489** | +16（派生 / 荷载 / hash / 真机求解） |

覆盖的决策点：

- 文档：合法 / 越界 / 非整数 / 非 frame / taper 冲突 / 双向虚面冲突 /
  `segments:1` 不报问题；
- 派生：N 段结点 + 单元数、中间结点复用、段长过小显式失败、释放 / 偏心只落
  首末段、均布荷载按段守恒、自重质量守恒、结点荷载落在细分点、
  `memberToElements` 对齐；
- 求解一致性（真机 femrs）：常截面、无中间荷载时 4 段 vs 1 段的构件端位移 /
  首末段端力相对误差 < 1e-9（实测 ~1e-15）；
- `inputHash`：segments 变 → hash 变；`segments:1` vs 省略 → 同；
- UI：写回 / 非法值 / 锁定拦截 / 服务端写后校验冲突 / 撤销（HTTP 层）+ 聚合；
- store：`segments:1` 写入规范化、撤销回到无键。

## 6. 真机验收（5165）

脚本：`docs/ui-mockups/real/p80-acceptance.mjs`；日志：
`docs/ui-mockups/real/p80-verify-log.txt`。
环境：Playwright Chromium（`/home/zhuoju36/.cache/ms-playwright/chromium-1234/…`），
`BIO_WORKSPACE_DIR=/tmp/p80-workspace`，`BIO_DATA_DIR=/tmp/p80-data`，端口 5165。

| # | 断言 | 实测 |
|---|---|---|
| 1 | 门式刚架打开、零自动求解 | PASS |
| 2 | 基线 B1 1 个单元；求解 200；端位移 / 端力可取 | PASS（求解 2.1 s） |
| 3 | 设 `segments=4` 经 `/api/struct/members` 200 | 文档 `segments=4` |
| 4 | 派生结点 +3 / 单元 +3 | 5→8 / 4→7；B1 单元 2,3,4,5 |
| 5 | 模型树仍一行 B1 | 行数 1 |
| 6 | 属性面板回显 4 | PASS |
| 7 | 4 段求解 200；端位移与 1 段一致 | 最大误差 1.62e-18 / 尺度 3.87e-4 = **4.19e-15** |
| 8 | 4 段构件端力（首段 i / 末段 j）与 1 段一致 | 最大误差 1.60e-10 / 尺度 6.59e4 = **2.43e-15** |
| 9 | 变形图 / 内力图正常 | 变形命令 + 弯矩 My 截图 |
| 10 | 锁定态改段数点保存 | 零写请求，行内提示「模型已锁定…」 |
| 11 | `segments=64` 规模 | 64 个单元，结点 5→68 |
| 12 | 64 段求解时间 / 一致性 | **3064 ms**；端位移相对误差 **5.50e-13** |
| 13 | 段长过小显式失败 | 0.00001 m / 64 段 → HTTP 422 `segments-too-small`（段长 1.5625e-7 m ≤ 容差 1e-6 m） |
| 14 | 控制台 | 0 error（短构件 422 是预期失败请求） |

**关于"短构件 0.001 m / 64 段"**：0.001 / 64 = 1.5625e-5 m，**大于**结点容差
1e-6 m，所以它是合法细分，不会报错；真正的门槛是长度 < 64 × 1e-6 = 6.4e-5 m。
验收用 0.00001 m（10 µm）/ 64 段触发错误，消息原文给出长度、段长与容差。这里
如实记录，不把合法输入说成错误。

截图：

- `p80-01-segments-field.png`：B1 选中，属性面板「细分段数 4 段」输入框 +
  模型树仍一行；
- `p80-02-segmented-model.png`：4 段求解后的变形视图 + 结果表；
- `p80-03-endforces-same.png`：弯矩 M_y 内力图 + 结果表（12 行，按构件归并）。

另有 `p80-04-segments-64.png`（64 段求解后的模型）作为性能佐证。

## 7. 遗留 / 边界

1. **不叠加**：`segments` 与 `taper` / 双向板虚面导荷切分互斥。要同时表达，
   需要先扩展派生规则（例如合并切点、按段映射截面与荷载），本期显式拒绝，
   不静默乘爆。
2. **塑性铰**：`frame3d-plastic` + `segments>1` 显式拒绝（容量只定义在整根构件
   两端）；需要时请拆成多根常截面构件分别给铰。
3. **多选 indeterminate**：多选只显示公共值 / 「多个值」，不支持在多选状态下
   一次改段数（避免"只对部分构件生效"）。批量修改走脚本 / 后续批量编辑入口。
4. **规范验算**：`bio-plugin-norm-cn` 的抗弯强度判据按"唯一单元"取端力，
   对 `segments>1` 显式跳过并说明原因（与 taper 同一条口径），不拿首段冒充
   整根构件。要按段验算需另写"多段包络"判据。
5. **性能**：上限 64 段/构件是保护性上限；没有对 100k 构件默认细分。大模型
   批量细分段数仍需自行控制总单元数。

## 8. 验证命令（实际跑过）

```bash
pnpm run build
pnpm test
node --test packages/bio-struct-analysis/src/*.test.ts   # 803 pass
node --test packages/bio-struct-model/src/*.test.ts      # 489 pass
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js  # 711 pass
node --test examples/bio-demo-web/src/*.test.ts          # 432 pass
node --test packages/*/src/*.test.ts                     # 2656 tests, 2633 pass / 23 skip
pnpm run typecheck
node scripts/i18n-coverage.mjs                           # 61.9%（≥ 61.7%）
node docs/ui-mockups/real/p80-acceptance.mjs             # 33 / 33
```
