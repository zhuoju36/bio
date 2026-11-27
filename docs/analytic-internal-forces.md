# 跨间线荷载的解析内力图（P149）

本文说明结果视图里的内力图**如何在有跨间线荷载时**从两端端力还原沿杆长的
分布，以及弯矩零点为什么能按精确位置分色。实现只有三处：

| 位置 | 职责 |
|---|---|
| `packages/bio-plugin-struct/client/loads.js` | 线荷载投影、解析采样、端力闭包、零点分段（纯函数） |
| `packages/bio-plugin-struct/client/geometry.js` | 分段旗面几何（`colorSign` / 共用归一化） |
| `packages/bio-plugin-struct/client/viewport.js` | 每构件取分布 → 采样 → 逐段建旗面；失败原因汇总 |

> 口径来源：`bio-struct-analysis/src/stress.ts` 的截面内力符号约定（ADR-0021）、
> `document.ts` 的 `LineLoad`（`q` = i 端、`q2` = j 端、`direction`、`factor`）。
> 本功能**只做后处理**：不重新求解，也不读密度 / 面积 / 截面刚度。

---

## 1. 数学口径

设：

- `x` 从 **i 端**起算，`L` 为**单元**长度（米）；
- `q_x / q_y / q_z` 是构件**局部轴**上的分布集度（N/m，正号 = 局部正方向）；
- 梯形分布 `q(s) = q1 + (q2 − q1)·s/L`（`s` 为到 i 端的距离，米）；
- `N_i, Vy_i, Vz_i, T_i, My_i, Mz_i` 由 `sectionForcesFromTuple(12 元组)`
  得到（与 `stress.ts`、ADR-0021 同一套符号，**不是**端力的原始分量）。

积分一次得剪力 / 轴力，再积分一次得弯矩：

```text
Qx(x) = qx1·x + (qx2 − qx1)·x²/(2L)      N(x)  = N_i − Qx(x)
Qy(x) = qy1·x + (qy2 − qy1)·x²/(2L)      Vy(x) = Vy_i + Qy(x)
Qz(x) = qz1·x + (qz2 − qz1)·x²/(2L)      Vz(x) = Vz_i + Qz(x)

Mz(x) = Mz_i + Vy_i·x + qy1·x²/2 + (qy2 − qy1)·x³/(6L)
My(x) = My_i − ( Vz_i·x + qz1·x²/2 + (qz2 − qz1)·x³/(6L) )

T(x)  = T_i
```

因此：

| 分布 | 剪力 / 轴力 | 弯矩 |
|---|---|---|
| 均布（`q1 = q2`） | 线性 | **二次** |
| 三角形 / 梯形（`q1 ≠ q2`） | 二次 | **三次** |

符号要点：

- `q_y` 同时进入 `Vy` 与 `Mz`（正号同向）；
- `q_z` 同时进入 `Vz` 与 `My`，但 `My` 的括号前是**负号**——这是
  `sectionForcesFromTuple` 的 `My = −local[4]` 带来的，不能与 `Mz` 用同一个
  符号；
- `T` 不随 `x` 变化（线荷载没有分布力矩）。

### 1.1 端点必须回到 j 端

`x = L` 处六个分量都要等于 j 端值：

```text
N(L)=N_j  Vy(L)=Vy_j  Vz(L)=Vz_j  T(L)=T_j  My(L)=My_j  Mz(L)=Mz_j
```

容差：

```text
max(1e-6, 1e-6 · max(|解析值|, |j 端值|))
```

任一不满足 → `internalForceSamples` 返回 `stations: null`，原因形如
「端力与分布荷载不自洽（可能是非均布/未知跨间荷载）：My 在 x=L 处 … ≠ j 端 …」。
视口**不画这一根**，只把原因按类型汇总成一行 notes（见 §5）。

---

## 2. 方向投影

文档里的 `LineLoad.direction` 是 `local-x/y/z` 或 `global-X/Y/Z`。投影到
局部三轴：

- `local-x / local-y / local-z`：直接取对应局部轴（`axis / width / height`）；
- `global-X / global-Y / global-Z`：用构件局部基
  （`geometry.memberBasis(from, to, bDir)` 的 `axis / width / height`，即内核
  局部 `x / y / z`）投影：`q_axis = q · axis`，其余同理。

多条目**求和**；工况 / 组合的 `factor` 乘进强度。缺方向、方向名不认识、
`q` / `q2` 非有限时**跳过该条并给 warning**——不把方向当 0。把未知方向按 0
处理，会把一根实际受荷的构件画成"内力为零"，比不画更危险。

常见投影（与内核 `geometry.frameAxes` 一致）：

| 构件 | 局部基 | `global-Z` 落到 |
|---|---|---|
| 水平梁沿 +X | y = 全局 Y、z = 全局 Z | local-z（弯曲 `My`） |
| 竖柱沿 +Z | y = 全局 X、z = 全局 Y | local-x（轴力 `N`） |

> 竖柱上 `global-Z` 是**轴向**荷载，不是横向荷载；横向的 `global-X / global-Y`
> 分别落到局部 y / z。`memberBasis` 与求解器局部轴逐位同式，所以这里不需要
> 再抄一份轴公式。

---

## 3. 未知均布分量（自重）的残余推断

自重（`ρ·A·g`）是均布荷载，但客户端没有密度 / 面积，也不该为了画图重新求解。
端力差已经唯一确定了**均布部分的总和**：

```text
residualQy = (Vy_j − Vy_i) − ∫qy_explicit     qy_self = residualQy / L
residualQz = (Vz_j − Vz_i) − ∫qz_explicit     qz_self = residualQz / L
residualQx = (N_i − N_j) − ∫qx_explicit       qx_self = residualQx / L
```

其中 `∫qy_explicit = (qy1 + qy2)·L/2`（梯形积分）。把 `q*_self` 均匀加到
`q1 / q2` 上，再走 §1.1 的六分量闭包校验。

这样做的效果：

- 自重（均布）**无需**在客户端算密度 / 面积，图形自动闭合；
- 未知的**非均布**荷载（少读一段梯形、方向投影错导致分布形状不符）只能被
  均布残余补偿掉"总量"，弯矩在 `x=L` 处会不闭合 → 被 §1.1 拒绝，不会画假图。

因此"残余推断"不是放松校验，而是把"未知均布"从"未知分布"里分离出来：
**能闭合的才画，闭不了的不画**。

---

## 4. 采样与零点

解析路径（传了 `{distributed, length}`）：

1. 采样**至少** 0、L 与 16 个等分点（`samples` 小于 16 时按 16）；
2. 在 `(0,L)` 内找该分量的全部零点：
   - 512 个区间密集扫描；
   - 符号变化区间用二分收到 `L·1e-12`；
   - 同号的局部极小（三次曲线可能与零轴相切、不变号）用三分搜索再收；
   - 升序去重（间距 `< L·1e-8` 视为同一个根）。
3. 把根作为额外桩号插入再求值。弯矩三次最多 3 个根，全部收。

无跨间荷载的路径**不变**：10 段 / 11 个桩号线性插值，仍先走
`compressLinearStations`（同号线压成 2 个端点、跨零保留翻转前后的两个原桩号）。
解析路径**不压缩**（曲线需要足够桩号），每根有荷载构件固定 17 + 根数 个点。

---

## 5. 零点分色

`loads.splitStationsAtZero(stations)` 把采样按零 / 符号变化切成连续段：

- 相邻两个非零桩号异号 → 线性插值出**精确零点**（`value: 0`）并切开；
- 已有零桩号（解析根 / 端点）→ 作为切点，下一段从它开始（零点**共享**）；
- 容差内的值归 0：`max(1e-12, maxAbs·1e-9)`（与 `compressLinearStations` 同口径）；
- 全零 / 单侧只有一段。

视口对每一段建一个 `geometry.internalForceFlag`，并传：

- `colorSign: +1/-1`：段内**所有**顶点（包括共享零点的 `value = 0`）都用该侧
  颜色，零点处不再是一段冷暖渐变，而是一条干净的分界；
- `maxAbs`：整根构件的最大绝对值。分段后每段若各自归一化，会各自顶满
  `maxOffset`，两段振幅比例失真、图线在零点处"折"一下；共用 `maxAbs` 后
  振幅比例与单段绘制一致。

适用规则：

| 路径 | 是否分段 |
|---|---|
| 有跨间线荷载（解析） | 是（所有分量） |
| 无跨间荷载、弯矩 `My/Mz` 跨零 | 是（在精确零点切；零点落在线段上，**形状不变**） |
| 无跨间荷载、同号弯矩 / 剪力 / 轴力 / 扭矩 | 否（原单 flag，逐点不变） |

> 线性弯矩的切段是"颜色决策"而非"几何决策"：零点在两端桩号的连线上，
> 切开后折线形状与原图完全重合；采样值、`compressLinearStations` 的输出都
> 不变。这就是"无跨间荷载路径性能与形状逐点不变"与"零点两侧纯色"能同时成立
> 的原因——只改上色，不改数值。

---

## 6. 近似与限制

1. **单单元假设**：`elementId` 一行对应一个单元。变截面构件一根会派生多个
   单元行，视口按每行的 `basis.length` 独立采样；梯形分布在分段处应按段内
   插值，当前实现只按整根构件的 `q2` 取值——段数 > 1 且 `q1 ≠ q2` 时闭包会
   拒绝该行（不画假图）。需要精确画变截面梯形时，先按段给荷载或按单元拆分。
2. **没有分布力矩**：`LineLoad` 只有 `q / q2 / direction`，所以 `T(x) = T_i`；
   端力若给出 `T_i ≠ T_j`（有分布扭矩的模型），闭包失败并跳过。
3. **只支持局部 y / z 与全局方向**：`local-x`（轴向）也支持；未知方向跳过并
   warning，不猜。
4. **荷载必须能在客户端展开**：`factor` 来自 `expandCaseLoads`
   （样式 → 工况 → 组合）。工况/组合引用坏掉时返回可读 `error`，视口按原因
   汇总；不会因为展开失败而把线荷载当 0。
5. **只画 frame 单元**：板 / 壳的 `memberForces` 或面荷载不在本文范围。

---

## 7. 性能

- **无跨间荷载的构件**：不构建分布、不解析采样、不额外分段；仍走
  `forceViewFor(..., 10)` + `compressLinearStations`，与改造前逐位一致。
  9800 根构件时主循环只多了一次 `Map.get`（线荷载按构件分组）。
- **有跨间荷载的构件**：每根 17 + 根数 个桩号（≤ 20），远小于旧的 11 点线性
  但只作用于真正有荷载的少数构件；闭包校验是 6 次公式求值。
- **分段数**：弯矩最多 2~4 段（三次最多 3 个根），每段一次 flag 构建；
  只有跨零构件才多建 flag。
- 视口按 `构件 id | 单元长度` 缓存分布，同一构件多单元行不重复投影。

---

## 8. 验收

真机脚本：[`docs/ui-mockups/real/p149-acceptance.mjs`](ui-mockups/real/p149-acceptance.mjs)
（端口 5210，`/tmp/p149-*` 隔离）。示例工程：
[`examples/bio-demo-web/examples/简支梁-线荷载.project.json`](../examples/bio-demo-web/examples/简支梁-线荷载.project.json)。

最近一次实测（`p149-verify-log.txt`，44/44）：

| 工况 | 分布 | L/2 | L/4 | 采样 | 跳过 | x=L 闭合误差 |
|---|---|---|---|---|---|---|
| 恒载 | `q = −10 kN/m` local-z | `My = −45 kN·m` | `−33.75 kN·m` | 17 点 | 0 | 六分量 0 |
| 活载 | `q = −5 → −15 kN/m` local-z | `My = −45 kN·m` | `−30.9375 kN·m` | 17 点 | 0 | 最大 3.64e−12 N·m |
| 端弯矩 | 无跨间荷载 | `My = 0` | — | 11 点 | 0 | 六分量 0 |

端弯矩工况的**节点力矩两端都取 +40 kN·m**：截面内力是
`My_i = −local[4]`、`My_j = +local[10]`，两端同号节点力矩才得到
`My_i = −40`、`My_j = +40`（跨中零点）。若按字面在两端写 `+40 / −40`，
两端截面同为 `−40`、整根是纯弯（无剪力、无零点）——这不是 bug，是
`sectionForcesFromTuple` 的 i 端取反约定（ADR-0021）。

截图（本机生成，`.gitignore` 不提交）：

- `p149-01-udl-moment.png`：均布弯矩抛物线；
- `p149-02-trapezoid-moment.png`：梯形三次弯矩；
- `p149-03-zero-split.png`：端弯矩零点在 L/2，左冷右暖两段纯色。
