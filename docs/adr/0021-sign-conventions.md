# ADR-0021：符号与内力约定——全单元对齐 SAP2000 `(u, v, w)` 体系

- **状态**：已接受（Phase 0 定稿，待分阶段实施；2026-12-15 全面修订）
- **日期**：2026-11-22（2026-12-15 修订定稿）
- **影响**：
  - `fem-rs`（`crates/fem-core`）：`frame3d`/`frame2d`、`shell4`/`shell3`、`link`、`hex8`/`tet4` 局部坐标系与统一阈值；
  - `bio-struct-analysis`：`CONVENTIONS = 'bio/v2'`、`FORMAT_VERSION = 9`、荷载方向 `local-u/v/w`、自由度/释放 `du..rw`、截面轴 `(v, w)` 与 `Iv/Iw/Ivw`、共享 `geometry.ts`；
  - `bio-struct-model` / `bio-struct-solver-femrs`：派生与求解器直通对齐，删除 `bio/v1` 兼容分支；
  - `bio-plugin-struct*` & `.s2k`：视口三色轴、工作台属性、AI 工具及 `.s2k` `1:1` 映射。
- **兼容性策略**：**不考虑向下兼容，既有旧模型不提供迁移**。文档 `formatVersion` 升至 `9`、`conventions` 升至 `'bio/v2'`，读到旧版本或旧 `local-x/y/z` 字面量直接显式拒绝，避免隐式 90° 错轴算出"看着正常、结论相反"的错误结果。

---

## 背景

项目至今出现过三次符号类缺陷：

| 缺陷 | 表现 | 防回归测试 |
|---|---|---|
| 共旋单元强弱轴互换 | 小荷载下位移差一个量级 | femrs `bimoment_small_load_matches_linear_both_axes`、`bimoment_large_deflection_matches_bisshopp_drucker_both_axes` |
| 端力当内力用 | 受拉/受压纤维整体对调——数值看着正常、结论相反 | `纯弯（i 端）`、`纯弯（j 端）：j 端弯矩取 +local[10]`、`真机：两单元固端梁均布荷载 → 跨中节点两侧弯矩连续` |
| `beta` 与 `principalAngle` 合成方向 | 若相减而不是相加，`sectionAngle` 多出一倍主轴转角，`Ivw` 镜像 | `截面朝向：beta 与 principalAngle 相加`、`截面朝向：耦合惯性积符号与内核一致` |

三次缺陷的根因相同：**跨层同一概念用了多套名字（内核 `ex/ey/ez` 与 `e1/e2/e3`、文档 `local-x/y/z`、截面 `Iu/Iv`、UI `u/v/w`），且约定只写在注释里**。

为彻底消除跨层翻译，本次定稿把 **SAP2000 局部坐标系规则** 与 **BiO UI 层已有的 `u / v / w` 三色局部轴** 合二为一，建立三条硬性原则：

1. **全栈唯一词汇表**：**全局轴用大写 `X, Y, Z`（Z 向上），所有单元与节点局部轴一律用小写右手正交系 `u, v, w`（等价 SAP2000 `1, 2, 3`，满足 $u \times v = w$）**；
2. **下标即所属轴**：几何/力学符号的下标直接标明所在局部轴（`Iv`/`Mv`/`Vv` 属于第 2 轴 `v`，`Iw`/`Mw`/`Vw` 属于第 3 轴 `w`）；
3. **每条约定配一条能失败的测试**：没有测试守卫的约定，迟早会在一次重构中写反。

---

## 一、统一局部坐标系规则（全单元完全对齐 SAP2000）

全局坐标系为 SI 米制右手直角系 **`(X, Y, Z)`**，其中 **`+Z` 竖直向上**。

局部坐标系 **`(u, v, w)`** 对应 SAP2000 局部 **`(1, 2, 3)`**，UI 视口着色为 **`u` 红 / `v` 绿 / `w` 蓝**，恒满足 $u \times v = w$ 且 $\det[u; v; w] = +1$。

### 1. 五类对象/单元的默认局部轴（角度 = 0）

| 对象 / 单元 | 第 1 轴 **`u`**（红 / SAP `1`） | 第 2 轴 **`v`**（绿 / SAP `2`） | 第 3 轴 **`w`**（蓝 / SAP `3`，$u \times v = w$） | 旋转角规定 |
|---|---|---|---|---|
| **节点 (`Joint`)** | 缺省 `+X` | 缺省 `+Y` | 缺省 `+Z` | 欧拉角 `(A, B, C)` 依次绕 $Z \to Y' \to X''$ 右手旋转（或显式正交基 `csys`） |
| **1D 框架 / 桁架 / 索** (`frame3d`, `truss`, `cable`) | 沿杆轴 **`i → j`**：<br>$u = \text{normalize}(p_j - p_i)$ | **非竖直杆**（见 §一.2 阈值）：在 `{u, +Z}` 竖直平面内指向上：<br>$v = \text{normalize}(Z - (Z \cdot u) u)$<br>**竖直杆**：`+X` | $w = u \times v$<br>（沿 `+X` 水平梁得 `-Y`；沿 `+Z` 竖柱得 `+Y`） | 绕 **`+u`** 右手旋转 **`β`**（等同 SAP `FRAME LOCAL AXES`） |
| **2D 面：壳 / 板 / 膜** (`shell4`, `shell3`, `plate4`, `membrane4`) | 右手定则 $v \times w$<br>（水平楼板即 `+X`） | **非水平面**（见 §一.2 阈值）：在 `{w, +Z}` 竖直平面内指向 `+Z`：<br>$v = \text{normalize}(Z - (Z \cdot w) w)$<br>**水平面**：`+Y` | 面外法向，按节点绕序 `1→2→3(→4)` 右手法则确定：<br>四边：$(p_3-p_1)\times(p_4-p_2)$<br>三角：$(p_2-p_1)\times(p_3-p_1)$ | 绕 **`+w`** 右手旋转面内角 **`α`**（等同 SAP `AREA LOCAL AXES`） |
| **2D 平面模型** (`frame2d`, `plate_membrane`) | 沿杆轴 `i → j`（或平面主参考 `X`） | 模型平面内垂直于 `u`：$v = w \times u$（立面 XZ 模型中竖直向上） | 平面外法向（2D 平面模型唯一弯曲转动轴 `θw`） | 平面内无额外转角（与 3D 规则同构） |
| **3D 实体 (`Solid`)** (`hex8`, `tet4`, `hex8_tl`, `hex8_j2`) | **缺省 `+X`** | **缺省 `+Y`** | **缺省 `+Z`** | 三欧拉角 `(A, B, C)` 控制材料与应力输出坐标系（不再按底边 `p1 - p0` 构造伪轴） |
| **连接 (`Link`)** (`link`) | **非零长 (`i≠j`)**：`i → j`<br>**零长 / 单节点**：`+X` | **非零长**：同 Frame `v`<br>**零长 / 单节点**：`+Y` | **非零长**：$u \times v$<br>**零长 / 单节点**：`+Z` | 非零长绕 `u` 转 **`β`**；零长按全局欧拉角 `(A, B, C)` |

> **关键力学对应（为何对框架定 `v`=高、`w`=宽）**：
> - 沿 `+X` 的水平梁受竖向重力（`-Z` = `-v`）弯曲时，截面在竖直平面（`u–v` 面）内挠曲，即**绕第 3 轴 `w` 发生弯曲**：
>   - **`w`（第 3 轴）**：**截面宽度 `b`（SAP `t2`）方向**，对应强轴抗弯惯性矩 **`Iw`（SAP `I33 = b·h³/12`）**、强轴弯矩 **`Mw`（`M3`）**、横向剪力 **`Vw`（`V3`）**、横向剪切面积 **`Asw`（`AS3`）**。
>   - **`v`（第 2 轴）**：**截面高度 `h`（SAP `t3`）方向**，对应弱轴抗弯惯性矩 **`Iv`（SAP `I22 = h·b³/12`）**、弱轴弯矩 **`Mv`（`M2`）**、竖向剪力 **`Vv`（`V2`）**、竖向剪切面积 **`Asv`（`AS2`）**。
>   - **`u`（第 1 轴）**：**杆件轴向**，对应轴力 **`Nu`（`N`/`P`）**、扭矩 **`Tu`（`T`）**、扭转常数 **`J`**。

### 2. 统一阈值与退化失败规则

- **单一阈值常量**：`SAP_VERTICAL_RATIO_TOLERANCE = 1e-12`（或在所有层次使用**同一具名阈值**判断近似竖直/近似水平：框架 $\text{hypot}(u_x, u_y) \le \text{tol}$、面单元 $\text{hypot}(w_x, w_y) \le \text{tol}$），`fem-core`、TS 派生/适配层与视口不得各自硬编码不同阈值（彻底根除旧 ADR §5.1b 的跨层轴系跳变）。
- **退化必须显式报错**：杆长为零、三角形/四边形零面积或全共线、`solid`/`link` 畸形坐标系必须显式失败，禁止静默返回任意正交基或左手基。
- **翘曲壳边界**：4 节点翘曲四边形按对角线叉积确定法向 `w`，并在模块文档中明确标出非正交残差理想化边界与对应单测。

---

## 二、截面、自由度、内力与荷载语义表（彻底消歧）

### 1. 截面几何与主轴（统一采用 `(v, w)`）

因为杆轴是 **`u`**，截面平面天然由 **`(v, w)`** 张成，彻底废弃旧版把截面宽高叫成 `u/v`（导致截面 `u` = 构件 `v` 的错位）：

| 符号 | 含义 | 说明 |
|---|---|---|
| **截面轮廓轴 `(v, w)`** | `v` 沿截面高 `h`（`hDir`）、`w` 沿截面宽 `b`（`bDir`） | 当 `β = 0, φp = 0` 时与框架默认局部轴 `(v₀, w₀)` 完全重合；纤维离散 [fiber-section.ts](../../packages/bio-struct-analysis/src/fiber-section.ts) 直接采用右手 `(v, w)` 坐标，不再混用 `(y, z)` |
| **截面主轴 `(v*, w*)`** | 轮廓 `(v, w)` 绕 `u` 旋转 `φp` 后使惯性积归零的正交主轴 | `Iv*`（原 `Iv`）为绕 `v*` 主惯性矩、`Iw*`（原 `Iu`）为绕 `w*` 主惯性矩 |
| **构件转动角 `β`** | 构件截面在模型中的摆放角，绕 `+u` 右手旋转 | 只旋转截面轮廓摆放方向 `(v, w)` |
| **合成投影角 `θ`** | `θ = β + φp`（绕 `+u` 同向叠加） | 通过 2×2 张量合同变换得到单元参考轴 `(v₀, w₀)` 下的等效截面性质 **`(Iv, Iw, Ivw)`** |

> 对矩形 `b × h`（`h > b`）：`Iw = b·h³/12`（绕 `w` 强轴）、`Iv = h·b³/12`（绕 `v` 弱轴），与 SAP2000 的 `I33` / `I22` 完全同名同值。

### 2. 自由度、端力、截面内力（与轴名 `u/v/w` 消歧）

为防止平动位移与局部轴同名冲突，自由度统一带前缀 **`d` / `r`**（公式中记 **`δu/δv/δw, θu/θv/θw`**）：

| 量纲类型 | 统一名称 | 12 元组内核下标 (`i` 端 / `j` 端) | 物理约定 |
|---|---|---|---|
| **节点位移自由度** | `du, dv, dw, ru, rv, rw` | `0..5` / `6..11` | 分别沿 / 绕局部 `u, v, w` 的平动与右手转角 |
| **单元端力（节点→单元）** | `local[0..11]` | `0..5`（i） / `6..11`（j） | $f_{\text{local}} = T f_{\text{int}}$，节点作用在单元上的力与力矩 |
| **轴力 `Nu`** | `Nu`（简记 `N`） | `−local[0] = +local[6]` | **拉为正** |
| **剪力 `Vv, Vw`** | `Vv, Vw` | i：`+local[1], +local[2]`<br>j：`−local[7], −local[8]` | 沿局部 `+v` / `+w`（使截面产生正弯矩或顺时针剪力约定见 §三.2 固定梁基准） |
| **扭矩 `Tu`** | `Tu`（简记 `T`） | `−local[3] = +local[9]` | 绕局部 `+u` |
| **截面弯矩 `Mv, Mw`** | `Mv, Mw` | i：`−local[4], −local[5]`<br>j：`+local[10], +local[11]` | **绕局部 `v` / `w` 轴弯曲**：垂直重力（沿 `-v`）下简支/固端梁受弯对应 **`Mw`** |
| **分布荷载字面量** | `local-u, local-v, local-w` | 对应分量 `0, 1, 2` | 文档仅认 `local-u/v/w` + `global-X/Y/Z` + `gravity`；若单元（如 `frame3d` 均布荷载）暂未接通某分量（如 `local-u`），须在文档校验/派生阶段显式拒绝 |

---

## 三、三条强制可失败测试的恒等式

### 1. 右手正交性（覆盖全 5 类对象）
对 `frame3d`、`frame2d`、`shell4`/`shell3`、`link`、`solid` 与 `joint` 的局部基矩阵 $R = [u; v; w]$：
- $|u| = |v| = |w| = 1$、$u \cdot v = v \cdot w = w \cdot u = 0$、$u \times v = w$、$\det R = +1$；
- **共旋初始三脚架白盒断言**：保持 `fem-core` 单元测试直接断言 $\det R = +1$，防止因应变能符号不变性掩盖局部基镜像；
- **阈值双侧与倾斜基准**：覆盖水平/竖直/斜杆、水平/竖直/斜壳及 `±tol` 阈值两侧，与内核逐位等价（误差 $\le 10^{-15}$）。

### 2. 端力 ↔ 截面内力（两端固定梁对照）
设水平梁沿 `+X`（故 $u=+X, v=+Z, w=-Y$），承受沿 **局部 `-v`（即竖直向下）** 的均布荷载 $q > 0$（长度 $L$）：
- 弯曲发生在 `u–v` 竖直平面，绕第 3 轴 **`w`** 转动：
  - 内核实测端力满足 `local[5] = -qL²/12`、`local[11] = +qL²/12`（注意方向相对右手法则：使跨中下挠、端头受上拉时对应 $M_w = +qL^2/12$，需由 `fem-core/tests/conventions.rs` 按实际旋转方向实测锁定）；
  - 换算截面内力必须满足 **两端内力等值同号**（$M_w(i) = -\text{local}[5]$ 与 $M_w(j) = +\text{local}[11]$ 在跨中节点连续性算例中严格相等）。
- 同理，沿 `-w` 侧向均布荷载对 `Mv`（`local[4]` / `local[10]`）成立对称断言。

### 3. 2×2 惯性张量投影往返
设截面主轴 `(v*, w*)` 与参考基 `(v₀, w₀)` 之间由方向余弦矩阵 $R_2$ 连接：
$$T_e = \begin{bmatrix} I_v & I_{vw} \\ I_{vw} & I_w \end{bmatrix} = R_2^T \begin{bmatrix} I_{v*} & 0 \\ 0 & I_{w*} \end{bmatrix} R_2, \qquad \begin{bmatrix} I_{v*}' & I_{vw}' \\ I_{vw}' & I_{w*}' \end{bmatrix} = R_2 T_e R_2^T$$
必须以 **37° 旋转反例** 验证：不含耦合项 $2 I_{vw}(v_0\cdot v^*)(w_0\cdot v^*)$ 的朴素标量回投误差 $> 10^{-3}$，补全张量合同变换后往返误差 $\le 10^{-12}$。

---

## 四、实施路线（不保留向下兼容，三阶段一次清仓）

因明确**不保留 `bio/v1` 向下兼容（既有模型销毁）**，实施直接采用破坏性清晰替换，不设双轨切换期：

1. **Phase 1 — `fem-rs` 内核重写**：
   - 将 `frame3d`（含 `frame3d_corotational` / `frame3d_plastic` / `truss` / `cable`）、`shell4` / `shell3`（含 `plate` / `membrane` / 共旋变体）、`frame2d` 局部轴构造与报错文案全面切换到 **SAP2000 `(u, v, w)` 规则**；
   - 扩展 `link` 支持非零长局部 `(u, v, w)` 刚度矩阵，对齐 `solid` 默认全局 `(X, Y, Z)` + 可选局部输出角；
   - 更新 `fem-core/tests/conventions.rs` 与全套解析/屈曲/非线性验证算例（含 `wasm` 与 `fem-node` 绑定）。
2. **Phase 2 — `bio-struct-*` Schema / 分析 / 求解适配重铸**：
   - `document.ts` 升级 `FORMAT_VERSION = 9`、`CONVENTIONS = 'bio/v2'`，直接拒绝 `v8` / `bio/v1`；
   - 删除 `local-x/y/z`（改为 `local-u/v/w` 并前置拒绝未接通的 `local-u` 线荷载）；
   - 将 `Iu/Iv` / `Iy/Iz/Iyz` / `bDir/hDir` / `ux..rz` 全面收敛为 **`(v, w)`、`Iv*/Iw*`、`(Iv, Iw, Ivw)`、`du..rw`**；
   - 清理 `geometry.ts`、`derive.ts`、`stress.ts`、`solver.ts`、`fiber-section.ts` 里的全部 `v1` 兼容分支并重建单测基准。
3. **Phase 3 — UI 视口 / 工作台 / `.s2k` / AI 工具收口**：
   - 更新 `bio-plugin-struct`（`viewport.js` 帧与壳局部轴展示、移除 `solidVertexBasis` 伪边轴逻辑、`loads.js`、`messages.js`）、`bio-plugin-struct-workbench`（属性面板、释放/荷载编辑器、截面汇总）及 `bio-plugin-struct-tools`；
   - 重构 `s2k-import` / `s2k-export` 为 **`1:1` 无扭转直通映射**（`u↔1, v↔2, w↔3, Iv↔I22, Iw↔I33`），运行全仓与实机算例验收。

---

## 关联
- [ADR-0017](0017-struct-core-and-specializations.md) §八（符号约定固定化）
- [ADR-0018](0018-norm-checks-as-plugins.md)（规范验算消费 `Nu/Vv/Vw/Tu/Mv/Mw`）
- [ADR-0028](0028-member-dimension-terminology.md)（按几何维度命名构件）
- [ADR-0053](0053-s2k-import.md)（SAP2000 `.s2k` 导入口径）

## 2026-12-31 修订：v9→v10 唯一白名单迁移

- [ADR-0099](0099-document-v10-and-migration.md) 将 `FORMAT_VERSION` 从 `9` 升到 **`10`**；
  `FORMAT_VERSION_COORDINATE = 6`、`CONVENTIONS = 'bio/v2'` 保持不变。
- 本文“不考虑向下兼容，既有旧模型不提供迁移”继续适用于 **v8 及更早版本**与 **`bio/v1`**；
  **唯一例外**是 v9→v10 单向无损升级（工字型下翼缘补等值、旧 `link.stiffness` → `linkProperties` +
  `linkPropertyId`），由 ADR-0099 定义。不得据此恢复 v8 及更早迁移、v6 迁移层或 `bio/v1` 兼容分支。
- 除该白名单外，v8 及更早文件仍直接 `format-version-unsupported`；旧 v9 程序打开 v10 文件由自身版本门拒绝。
