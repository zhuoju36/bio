# ADR-0059：结构文档 v8——材料对象 + 截面 parts 组合（SRC/CFST）

状态：已接受（2026-12-05，用户裁决：不考虑向后兼容，按长期目标形态重做）
影响：结构文档格式 v7 → v8；`bio-struct-model` / `bio-struct-analysis` /
`bio-struct-solver-femrs` / 结构 UI / 钢混设计插件 / 示例工程与验收脚本

## 背景

v7 里"截面"只存几何形状（`SectionShapeSpec`），材料是**构件**上的一个字段
（`member.materialId`）。这条路线在均质弹性截面下够用，但用户已明确近期要做：

- **SRC**（型钢混凝土：混凝土 + 型钢 + 纵筋/箍筋）；
- **CRT/CFST**（钢管混凝土：钢管 + 核心混凝土）；
- 以及更远的**纤维截面、弹塑性、材料本构**。

这三种东西都不是"一个材料"，而是**同一截面里的多个材料分区**：

1. 一个材料字段表达不了 SRC/CFST；
2. 材料本构（约束混凝土、钢材强化、损伤）要独立演化，不能写死在截面参数里；
3. 纤维/弹塑性需要 `(面积, 坐标, materialId)` 级别的组成；
4. 设计规范按"part 角色"取材料强度与几何（配钢率、套箍指标、保护层）。

"截面绑一个材料"（SAP2000 式单指针）同样不够：它只能表达均质截面，为了 SRC
最终仍要把多个材料塞回截面参数——事实上变成组合模型，却丢了材料复用与库管理。

## 决策

### 1. 材料是独立对象（`materials[]`）

```ts
export type MaterialKind = 'concrete' | 'steel' | 'rebar' | 'aluminum' | 'other'

/** 本构模型；Phase 1 只实现 elastic，字段先落位以便后续扩展。 */
export interface MaterialConstitutive {
  readonly kind: 'elastic' | 'plastic' | 'damage' | 'confined-concrete'
  /** 与 kind 对应的参数；Phase 1 只写 elastic 的空对象。 */
  readonly params?: Readonly<Record<string, number>>
}

export interface StructMaterial {
  readonly id: string                  // mat-N
  readonly name: string
  readonly kind: MaterialKind
  /** 规范牌号（C30 / Q355 / HRB400）；只作标注与设计映射，不参与弹性刚度。 */
  readonly grade?: string
  readonly elastic: {
    readonly E: number                 // kPa
    readonly nu: number
    readonly density: number           // kN/m³（自重/质量源）
    readonly alpha?: number            // 线膨胀系数 1/℃
  }
  /** 设计强度（规范验算用；弹性求解不读）。 */
  readonly design?: {
    readonly fc?: number               // 混凝土轴心抗压 kPa
    readonly ft?: number
    readonly fy?: number               // 钢材/钢筋屈服 kPa
    readonly fu?: number
    readonly fcu?: number
  }
  readonly constitutive?: MaterialConstitutive
  readonly color?: string
}
```

材料是**唯一**存放 `E/ν/ρ/α/design/constitutive` 的地方；截面只引用 `materialId`。

### 2. 截面 = parts 组合（`frameSections[]` / `surfaceSections[]`）

```ts
export type SectionRole = 'concrete' | 'steel' | 'tube' | 'rebar' | 'other'

export interface SectionPartBase {
  readonly id: string                  // part-1（截面内唯一）
  readonly role: SectionRole
  readonly materialId: string
  /** 截面局部坐标下的位置（y 横向、z 竖向；形心在原点）。 */
  readonly offset?: readonly [number, number]
}

export interface RectPart extends SectionPartBase {
  readonly shape: 'rect'
  readonly width: number
  readonly height: number
}
export interface CirclePart extends SectionPartBase {
  readonly shape: 'circle'
  readonly diameter: number
}
export interface TubePart extends SectionPartBase {
  readonly shape: 'circle-tube' | 'rect-tube'
  readonly outer: number               // 直径 / 外宽
  readonly thickness: number
  readonly height?: number             // rect-tube 的外高（缺省 = outer）
}
export interface IShapePart extends SectionPartBase {
  readonly shape: 'I'
  readonly height: number
  readonly flangeWidth: number
  readonly webThickness: number
  readonly flangeThickness: number
}
export interface BoxPart extends SectionPartBase {
  readonly shape: 'box'
  readonly width: number
  readonly height: number
  readonly wallThickness: number
}
export interface RebarLayerPart extends SectionPartBase {
  readonly shape: 'rebar-layer'
  readonly barDiameter: number
  readonly barCount: number
  /** 每根钢筋的截面局部坐标；长度必须 = barCount。 */
  readonly positions: readonly (readonly [number, number])[]
}
export type SectionPart =
  | RectPart | CirclePart | TubePart | IShapePart | BoxPart | RebarLayerPart

/** 组合类型：SRC / CFST；只影响规范验算与默认模板，不影响 parts 的通用语义。 */
export interface SectionCompositeMeta {
  readonly type: 'SRC' | 'CFST'
  /** 参考材料：换算截面以它的 E 为基准（缺省 = parts[0].materialId）。 */
  readonly referenceMaterialId?: string
  /** 约束模型（CFST）/ 组合作用或滑移模型（SRC）的规范参数。 */
  readonly code?: string
  readonly confinement?: string
  readonly slip?: string
}

export interface FrameSection {
  readonly id: string                  // sec-N
  readonly name: string
  readonly family: 'frame'
  /** uniform = 恰好 1 个 part；composite = ≥2 个 part。 */
  readonly kind: 'uniform' | 'composite'
  readonly parts: readonly SectionPart[]
  readonly composite?: SectionCompositeMeta
}

export interface SurfaceSection {
  readonly id: string
  readonly name: string
  readonly family: 'surface'
  readonly kind: 'uniform'
  readonly parts: readonly SectionPart[]   // 恰好 1 个 rect/circle part；厚度 = 几何尺寸
  readonly thickness: number
}
```

### 3. 构件只引用截面，不再引用材料

```ts
export interface StructMember {
  // ... v7 字段
  /** 截面 id（frame → frameSections，surface → surfaceSections）。 */
  readonly sectionId?: string
  // 删除 member.materialId（材料由截面的 parts 承载）
}
```

v7 的 `member.materialId` **删除**：均匀截面 = 单 part，材料就在 part 里；
需要"同形状换材料"时复制截面（同一几何、不同 materialId），而不是在构件上
再挂一个覆盖字段（覆盖字段是 v7 的弯路，见"被否方案"）。

### 4. 派生量由组成计算

```ts
export interface DerivedSectionProperties {
  readonly A: number
  readonly centroid: readonly [number, number]
  readonly Iy: number
  readonly Iz: number
  readonly J: number                   // 扭转常数（近似，按组成）
  readonly EA: number
  readonly EIy: number
  readonly EIz: number
  readonly GJ: number
  readonly massPerLength: number       // ρA 求和
  readonly Asy: number                 // 剪切面积（近似）
  readonly Asz: number
}
```

- **均匀截面**：几何量 × 单材料 E/ρ；
- **组合截面**：换算截面法 `E_part / E_ref`（参考材料见 `composite.referenceMaterialId`），
  质量按 `Σρ_i A_i`，不自作多材料积分；
- 属性**不作为文档真值持久化**：加载/保存时由 parts 重算（可缓存，但缓存带 schema 版本，
  不一致就丢）。

### 5. 为纤维/弹塑性预留（Phase 3 才实现）

```ts
export interface FiberDiscretization {
  readonly nY?: number                 // rect/tube 方向离散数
  readonly nZ?: number
}
// SectionPart 增加可选 fiber?: FiberDiscretization
```

求解器接口的长期形态：

```
element → integration point → section fiber (area, y, z, materialId) → material constitutive
```

Phase 1/2 只输出弹性派生量；`constitutive.kind='elastic'` 是唯一实现，
但字段、校验与 fiber 映射函数先落位，避免以后再动 schema。

## 理由

1. **SRC/CFST 只有组成模型能表达**；单材料指针与"构件材料"都不行。
2. **材料本构独立演化**：以后加约束混凝土、损伤、徐变，只改材料对象与求解器，
   截面几何/模板不动。
3. **库不膨胀**：材料复用、截面模板复用；不像"截面×材料"绑定那样组合爆炸。
4. **UI 可以分层**：普通截面仍是"形状 + 尺寸 + 材料"三步；只有 SRC/CFST/组合
   才展开 parts（模板 + 参数，不做任意 CAD 编辑器）。
5. **设计规范有角色语义**：`role` 让 SRC/CFST 验算取对材料强度与几何；
   裸几何区域做不到。
6. **纤维/非线性可渐进接入**：parts → fibers 是确定性映射，状态变量按
   `(element, IP, fiber)` 持久化。

## 被否方案

### 方案 B：截面绑一个材料（SAP2000 单指针）

- 均质截面简单，但 SRC/CFST 表达不了；为了组合只能把 `steelMaterial/concreteMaterial/rebarMaterial`
  塞进截面参数——事实上是组成模型，却丢了材料对象复用、库管理、本构独立演化。
- 结论：**否**。

### 方案 C：保持 v7（形状 + 构件材料），只加校验/派生预览

- 改动小，但 SRC/CFST/纤维永远做不了；用户已明确近期就要组合截面。
- 结论：**否（作为长期目标）**；可作为 Phase 1 之前的过渡，但不再投入。

### 方案 D：形状库 + 装配截面（shape + material 的独立实体）+ 构件可引两者

- 概念层数多（shape / assembly / member material 覆盖），心智负担重；
  同一个几何可能有多条装配，用户不知道用哪条。
- 结论：**否**（ADR-0059 的 parts 模型把"形状"退化为 part 几何，不暴露第三层概念）。

## 后果

### 文档格式

- `formatVersion` v7 → **v8**；**不写 v7→v8 迁移**（用户裁决：项目未上线，无向后兼容）。
  旧文档解析直接报 `format-version-unsupported`。
- 新文档顶层：`materials[]`、`frameSections[]`、`surfaceSections[]`、`members[]`（构件含 `sectionId`）。
- 示例工程 JSON、验收脚本、截图夹具**全部重生成**。

### 校验（必须显式失败，不静默）

- `parts` 非空；`uniform` 恰好 1 个 part，`composite` ≥2 个；
- `materialId` 必须存在；**role 与材料 kind 兼容**：
  `concrete`→concrete；`steel`/`tube`→steel；`rebar`→rebar；
- 几何正数、钢筋 `positions.length === barCount`、part `id` 截面内唯一；
- `composite.type` 与 parts 构成一致：SRC 至少 concrete+steel（+rebar 可选），
  CFST 至少 tube+concrete；
- `surfaceSections` 恰好 1 个 part 且 `thickness` 与几何一致；
- 构件 `sectionId` 必须存在且 family 匹配（frame/surface）。

### 影响面（实测）

| 层 | 文件 | 直接引用 |
|---|---|---|
| `bio-struct-model` | 44 | 843 |
| `bio-struct-analysis` | 23 | 465 |
| `bio-struct-solver-femrs` | 14 | 116 |
| `bio-plugin-struct` | 13 | 144 |
| `bio-plugin-struct-workbench` | 51 | 410 |
| 钢/混设计插件 | 9 | 42 |
| `examples/bio-demo-web` | 48 | 629 |
| AI 工具 | — | 74 |
| 合计 | **~200 文件** | **~2700 处** |

### 分阶段

| 阶段 | 内容 | 出口条件 |
|---|---|---|
| **P0（本周）** | 本 ADR + v8 schema 常量/类型骨架 + 夹具生成器 | schema 评审通过 |
| **P1（核心）** | 材料对象、截面 parts（均匀单 part）、构件去 `materialId`、派生量重算、v8 校验；删除 v7 迁移；示例/验收重生成 | 全仓测试绿、结构面板可建/指定均匀截面 |
| **P2（组合）** | SRC/CFST 模板 + 换算截面派生 + 组合规范的验算口径；UI 模板/参数编辑器 | SRC/CFST 可建、可算、可验算 |
| **P3（高级）** | `fiber` 离散、材料本构（plastic/damage/confined）、求解器纤维积分与状态持久化 | 单根柱纤维截面滞回对拍 |

估算：P1–P2 单人等效约 **6–9 周**；多代理并行墙钟 2–4 周（契约先钉死）。

### UI 分层（控制心智负担）

- 普通截面：**模板 → 尺寸 → 材料**（材料来自材料库；parts 概念不暴露）；
- 组合截面：**模板（SRC 矩形柱/梁、CFST 圆/方管）→ 组合参数 → 校核预览**；
- 任意 parts 编辑器只作为"高级/设计器"入口，不在默认路径；
- 属性面板显示"截面 = 组成摘要 + 材料清单 + 派生量"，不显示内部 id。

### 关联

- [ADR-0056](0056-struct-document-v7-joints-first.md)（v7 结点化；本文取代其截面/材料部分）
- [ADR-0057](0057-joint-support-and-node-local-axes.md)（结点属性口径不变）
- [schema-v3-joints-refactor-plan.md](../schema-v3-joints-refactor-plan.md)（历史计划；v8 另起）
