# 框架应力云图（P148）

结果视图新增独立的**框架应力**分组，四个分量各一个按钮（**轴向应力 / y 向剪应力 /
z 向剪应力 / 冯米斯应力**）：按 `frame3d` / `frame3d-plastic` 单元的**截面应力恢复
结果**给构件两端着色，画一张 i→j 渐变的应力云图。

本文是分量口径、公式、单位与近似/排除项的**唯一文档来源**；图例、测试与
`packages/bio-struct-analysis/src/stress.ts` 的注释必须与本文逐字一致。

## 1. 分量定义

对每个 frame 单元的两端（i / j，局部 12 元组端力 `local`，符号约定抄
`stress.ts` 文件头与 ADR-0021），四个分量为：

| 分量 | 符号 | 公式 | 单位 | 符号 |
|---|---|---|---|---|
| 轴向应力 | `axial` | `N/A`；i 端 `−local[0]/A`，j 端 `+local[6]/A` | Pa | **拉正压负** |
| y 向剪应力 | `shearY` | `|V_y|/As2`；i 端 `|local[1]|/As2`，j 端 `|local[7]|/As2` | Pa | 取绝对值 |
| z 向剪应力 | `shearZ` | `|V_z|/As3`；i 端 `|local[2]|/As3`，j 端 `|local[8]|/As3` | Pa | 取绝对值 |
| 冯米斯应力 | `vonMises` | `sqrt(σ² + 3·(τy² + τz²))` | Pa | 非负 |

其中：

- `A` 是截面面积（`props.A`，m²）；
- `As2` / `As3` 是 `projectShearAreas(Asu, Asv)` 投影到 femrs 局部 y/z 的剪切面积
  （与 `stress.ts` 的 `shearMax` 同一实现）；
- `τy = shearY`、`τz = shearZ`（同一端）；
- `σ` 是**该端四角纤维正应力中 |σ| 最大者**（见 §3）。

> **为什么轴向 i 端取负号**：端力是"节点作用在单元上的力"，`N = −local[0] = +local[6]`。
> 直接拿 `local[0]` 当轴力会把整根构件的拉/压对调——数值看着正常、结论相反。

## 2. 剪应力的口径（近似）

`shearY` / `shearZ` 是 Timoshenko 梁的**平均**剪应力 `|V|/A_s`，不是截面上的真实
峰值：矩形截面真实峰值约为平均值的 **1.5 倍**，工字形主要由腹板承担。它只用于
量级判断与云图相对分布；**不能直接当承载力验算的设计剪应力**（混凝土斜截面、
钢结构腹板屈曲都需要专门口径）。

框架截面按**平均剪应力**处理，因此：

- **不含扭转剪应力**（端力 `T` 不进入任何分量）；
- **不含翼缘局部剪应力**（不按薄壁截面做剪力流分布）。

图例脚注与接口 `notes` 都写明这两条，避免用户把云图当成规范剪应力。

缺 `Asu/Asv` 时沿用 `stress.ts` 的既有兜底：按 `5/6·A` 近似（矩形截面口径），
并在结果里带 `approximations`（接口 `notes` 会逐条列出）。`Asu/Asv` 只给一个、
为零/负/NaN 时按 `skipped` 处理——不猜。

## 3. 四角纤维正应力（含 `Iyz` 耦合）

轴力 + 双向弯矩的线弹性正应力：

```text
σ = N/A + (I_z·M_y + I_yz·M_z)/K · z − (I_y·M_z + I_yz·M_y)/K · y
K = I_y·I_z − I_yz²
```

这与 `stress.ts` 的 `normalWithIyz` **同一公式、同一符号约定**（见该文件
「惯性积 Iyz」一节）；`Iyz = 0` 时逐位退化为
`σ = N/A + M_y·z/I_y − M_z·y/I_z`。

- 截面内力矩：i 端 `M_y = −local[4]`、`M_z = −local[5]`；j 端 `M_y = +local[10]`、
  `M_z = +local[11]`；
- 四角坐标取 `(±c_u, ±c_v)`：有 `Wu/Wv` 时 `c_v = I_u/W_u`、`c_u = I_v/W_v`，
  否则旧版矩形 `c_u = b/2`、`c_v = h/2`；
- `K ≤ 0`（惯性矩矩阵非正定）、缺 `Iy/Iz/Iyz` 且截面有转角、缺最外纤维距离等
  情况一律 `skipped`，**不硬算**。

## 4. 单端 / 构件聚合

分析层 `frameStressComponents(model, caseResult)` 输出**逐 frame 单元**：

```ts
{ elementId, axial:{i,j}, shearY:{i,j}, shearZ:{i,j}, vonMises:{i,j}, approximations? }
| { elementId, skipped: string }
```

演示服务端 `GET /api/struct/frame-stress?case=<工况名>` 再按派生结果
`memberToElements` 聚合到**构件**：

- `i`：该构件**第一个单元**的 i 端；
- `j`：该构件**最后一个单元**的 j 端；
- `peak`：该构件所有单元两端的绝对值最大者（轴向保留符号；剪应力/vm 为正）。

变截面 / 被荷载折点细分的构件按沿杆长顺序的单元列表取首尾；**不能按结点或
几何猜**——那是为什么 `derivedModel()` 要在 `model` / `fingerprint` 之外追加
转出 `memberToElements`。

构件顺序按文档构件 id **升序**。没有框架构件时 `members: []`（200），并在
`skipped`/`notes` 说明；`skipped` 的单元**不当 0**，不画假云图。

## 5. 数据链路

```text
文档 → deriveAnalysisModel → { model, memberToElements, fingerprint }
求解 → AnalysisRun.result.cases / combinations → CaseResult.localEndForces
                     │
        frameStressComponents(model, caseResult)   ← analysis 包（纯函数）
                     │  逐单元两端分量（Pa）
        memberToElements 聚合（演示宿主 src/frame-stress.ts，纯函数）
                     │
        GET /api/struct/frame-stress?case=…（只读，允许锁定态）
                     │  { ok, caseName, units:'Pa', members, skipped, notes }
        store.ensureFrameStress()（按 workspace/case/solution 核对、在飞去重）
                     │
        viewport.rebuildFrameStress() → 每条构件 i→j 渐变线 + 色标
```

- 分析层复用 `stress.ts` 的 `frameElementAccess` + `resolveFrameStressInputs`：
  与 `elementStressExtremes` 同一套 `skipped` 判定与截面解析，不复制公式；
- 客户端 `store.frameStress` 随**工况 / 求解结果 / 工作区**清空；`frameStress`
  自带 `caseName`，与当前工况不一致时重新请求；
- 颜色复用变形云图的 `contourColor`：轴向走发散色阶（负蓝 / 0 中性 / 正红），
  剪/vm 走顺序色阶（蓝→绿→黄→红）；范围与刻度在
  `packages/bio-plugin-struct/client/frame-stress.js`（纯函数，可单测）；
- 图例单位 **MPa**（`Pa / 1e6`，3 位有效数字），标题 `框架应力 · <分量> (MPa)`。

## 6. HTTP 状态码

| 状态 | 含义 |
|---|---|
| 200 | 成功；`units: 'Pa'` |
| 400 | 缺 `case` 查询参数 |
| 409 | 没有可分析文档（含派生失败/IR 不自洽）或没有可用结果（含结果已过期） |
| 422 | 工况/组合不存在，或该工况不是静力结果（模态 / 时程 / 屈曲 / 反应谱没有逐单元端力） |
| 503 | 当前 profile 没有装配结构工作台 |
| 500 | 程序缺陷（派生/结果读取抛错），消息要求报告当前文档 |

端点**只读**：不写文档、不写结果、不占撤销栈、不因模型锁被拒绝（与导出/检查
一致）。锁定态仍可查看该云图。

## 7. 性能

- 分析层是 O(单元数)：一次遍历端力表 + 每单元常数次运算；不建全局矩阵。
- 服务端每次请求现算（`derivedModel()` 本来就不缓存派生），9800 构件量级
  与现有 `/api/struct/state` 的派生同阶；聚合只多一次 O(构件数) 的 Map 归并。
- 客户端只画构件级线段：点线模式压进现有可复用结果批次（一次 draw call），
  实体模式每构件一条 `THREE.Line`；不重建模型几何。切换分量只重算颜色。

## 8. 已知边界（如实）

- 只有 **frame3d / frame3d-plastic** 单元参与；壳 / 实体 / 桁架的应力恢复是另一套
  算法，会在 `skipped` 里逐单元说明，绝不套杆件 12 元组公式。
- 时程 / 模态 / 屈曲 / 反应谱**没有该视图数据**（422）；这些工况没有逐单元端力。
- 剪应力是**平均**剪应力，不含扭转与翼缘局部剪应力（见 §2）。
- 没有框架构件时返回空 `members` 而不是错误：模型可看，只是没有可着色的量。
- 旧的「应力（利用率）」视图保持不变：它读 `memberUtilization`，目前没有生产方；
  与「框架应力」是两个视图，不能互相冒充。
