import type {
  AnalysisModel,
  DocumentLoadCase,
  StagedConstructionStage,
  LoadPattern,
  MaterialDef,
  NodalLoad,
  Point3,
  ProjectDocument,
  SectionDef,
  Support,
  SurfaceLoad,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore, parseSection } from '@zhuoju36/bio-struct-model'
import type { DerivationResult, StructMember, StructModel } from '@zhuoju36/bio-struct-model'

import { loadProjectDocument } from './document.ts'

/**
 * 演示工作区。
 *
 * 一个"工作区"就是一个可打开的项目。外壳左栏切换它，
 * 主屏与右侧的插件面板据此重新加载数据。
 *
 * 坐标约定**必须与平台一致**：**右手系，Z 轴向上**
 * （见 `docs/identity-and-spatial.md`）。因此：
 *
 *  - 竖向荷载作用在自由度 **2**（z 平动）；
 *  - 水平荷载作用在自由度 **0**（x 平动）；
 *  - 竖向构件（柱）沿 z 轴，水平构件（梁）在常数 z 的水平面内。
 *
 * ⚠️ 这条不是风格问题：`defaultSectionFrame` 按 Z-up 推导截面的宽高方向，
 * 用 Y-up 建模会把深梁的**强轴算成弱轴**，挠度正好差 4 倍，而且是静默错误。
 *
 * ## 截面/材料是定义引用（ADR-0017 §六）
 *
 * 工作区不再把 `'300x600'` 直接挂在构件上：每个工作区自带 `sections` / `materials`，
 * 构件通过 `sectionId` / `materialId` 引用。演示里的覆写仍然按"毫米记号"输入
 * （界面习惯），在 {@link assemble} 里一次性换算成米的 `SectionDef`。
 *
 * ## 支座与荷载也在文档里（ADR-0017 §一/§七）
 *
 * 演示**不再事后手工拼 `restraints` / `loadCases`**：支座与结点荷载都按
 * `{ member, end }` 锚在构件端点上，和构件、截面一样是文档的一部分。
 * 派生（`StructModelStore.derive()`）按端点坐标把它们落到共享结点上，
 * 调用方拿到的就是完整 IR——手工拼的那一份必然会和文档漂移。
 *
 * ## 荷载分两级（`样式 → 工况 → 组合`）
 *
 * 演示把「这组荷载是什么」写进 `patterns`（荷载样式），工况只按系数引用：
 * 同一批恒载若要在别的工况里折减，改引用系数即可，不必复制荷载。
 */

/** 工作区描述（给左栏用）。 */
export interface WorkspaceInfo {
  readonly id: string
  readonly name: string
  readonly description: string
}

/** 由 v2 构件模板装配的工作区。 */
export interface TemplateWorkspaceDefinition {
  readonly info: WorkspaceInfo
  /** 构件与边界条件（可被截面覆写：成员 id → 毫米记号，如 `{ '1': '500x500' }`）。 */
  build(sections?: Readonly<Record<string, string>>): StructModel
}

/**
 * 以**完整当前版本（v4）文档**为输入的工作区。
 *
 * 模板装配（{@link TemplateWorkspaceDefinition}）走 `StructModelStore` 的
 * "最小模型 → 规范化文档"路径；板 / 墙的壳厚截面（`params.thickness`）不在
 * "毫米记号"覆写接口里。
 * 这些字段只能由一份完整文档表达，所以单独一条入口——**不是**绕开版本门：
 * 加载照样过 {@link loadProjectDocument}，校验照样由工作台 `open` 负责。
 *
 * `buildDocument` 每次调用新建一份：工作区切换 / 测试会在同一进程里多次装配，
 * 共享同一个文档对象（连同 guid）会让"两份文档"变成同一份。
 */
export interface DocumentWorkspaceDefinition {
  readonly info: WorkspaceInfo
  buildDocument(): ProjectDocument
}

/** 一个演示工作区的定义：新建（v2 模板）、打开旧版（v1 原始文档）或完整文档。 */
export type DemoWorkspaceDefinition =
  | TemplateWorkspaceDefinition
  | DocumentWorkspaceDefinition

/** 材料定义固定 id：与构件 id（1–4）错开，文档用单一计数器发号。 */
const MATERIAL_ID = 5

/** 截面定义 id 从这里开始；每个工作区独立编号（最多 2 个截面 → 6/7）。 */
const FIRST_SECTION_ID = 6

/** 支座 / 荷载样式 / 工况 / 组合的固定 id：接在截面 id（≤7）之后。 */
const SUPPORT_LEFT_ID = 8
const SUPPORT_RIGHT_ID = 9
const PATTERN_DEAD_ID = 10
const PATTERN_WIND_ID = 11

/** 演示工作区的混凝土材料：只给物理属性（强度归规范验算插件）。 */
const CONCRETE_C30: MaterialDef = {
  id: MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  // 密度是**模态/时程的必需输入**（femrs 用 lumped mass：没有密度就没有质量，
  // 固有频率与位移历史都无意义）。C30 取 2500 kg/m³。
  // 之前夹具没有它，界面上"新建模态工况 → 求解"会以"材料缺 density"失败——
  // 那条错误本身是对的，但演示模型应当能真的跑一次模态。
  density: 2500,
}

/** 构件模板：截面用**毫米记号**（界面习惯），装配时换算成米的 SectionDef。 */
interface MemberSpec {
  readonly id: number
  readonly kind: 'beam' | 'column'
  readonly name: string
  /** 默认截面记号（毫米），可被 `build(sections)` 覆写。 */
  readonly section: string
  readonly points: readonly (readonly [number, number, number])[]
}

/** 截面记号 → 米制 `SectionDef`；换算只在装配处发生一次。 */
function sectionDefinition(id: number, notation: string): SectionDef {
  const { b, h } = parseSection(notation)
  return {
    id,
    name: `截面 ${notation.replace(/[xX×]/g, '×')}`,
    shape: 'rect',
    params: { b, h },
  }
}

/**
 * 把构件模板装配成带定义引用的 `StructModel`。
 *
 * 同一种截面记号在同一个工作区里只生成**一个** `SectionDef`——
 * 这正是引用化的意义：改一处定义，引用它的构件一起变。
 */
function assemble(
  name: string,
  specs: readonly MemberSpec[],
  overrides: Readonly<Record<string, string>>,
): StructModel {
  const sections: SectionDef[] = []
  const sectionIdByNotation = new Map<string, number>()
  const members: StructMember[] = []

  for (const spec of specs) {
    const notation = overrides[String(spec.id)] ?? spec.section
    let sectionId = sectionIdByNotation.get(notation)
    if (sectionId === undefined) {
      sectionId = FIRST_SECTION_ID + sections.length
      sectionIdByNotation.set(notation, sectionId)
      sections.push(sectionDefinition(sectionId, notation))
    }
    members.push({
      id: spec.id,
      kind: spec.kind,
      name: spec.name,
      sectionId,
      materialId: MATERIAL_ID,
      points: spec.points,
    })
  }

  return { name, members, sections, materials: [CONCRETE_C30] }
}

/** 固接支座：锚在构件端点上，派生时落到共享结点（ADR-0017 §七）。 */
function fixedSupport(id: number, member: number, end: 'i' | 'j'): Support {
  return { id, target: { kind: 'member-end', member, end }, preset: 'fixed' }
}

/**
 * 一个只含单条结点荷载的**荷载样式**。
 *
 * `components` 是**全局**坐标下的分量（N / N·m）——派生按 `fx/fy/fz/mx/my/mz`
 * → 自由度 `0..5` 映射，再乘工况引用时的系数。同一工况展开后
 * **一个物理节点只能声明一次**，所以演示也按"一节点一条"来写。
 */
function nodalPattern(
  id: number,
  name: string,
  kind: LoadPattern['kind'],
  member: number,
  end: 'i' | 'j',
  components: NodalLoad['components'],
): LoadPattern {
  return {
    id,
    name,
    kind,
    loads: [{ kind: 'nodal', member, end, components }],
  }
}

/**
 * 荷载工况 = 对样式的加权引用（v4：按**样式名**引用，自带分析类型）。
 *
 * 演示的工况都是 `linear-static`；模态 / 时程等类型的对话框属于 P3。
 * `factor` 缺省 1（演示里显式写出来更清楚）。
 */
function linearCase(
  name: string,
  loads: readonly { readonly pattern: string; readonly factor?: number }[],
): DocumentLoadCase {
  return { name, type: 'linear-static', loads, spec: { type: 'linear-static' } }
}

/** 门式刚架：跨中受竖向恒载，柱顶受水平风载。 */
const PORTAL_FRAME: TemplateWorkspaceDefinition = {
  info: {
    id: 'portal-frame',
    name: '门式刚架',
    description: '6 m 跨、4 m 高；梁分两段以产生跨中节点',
  },
  build(sections = {}) {
    return {
      ...assemble(
        '门式刚架',
        [
          {
            id: 1,
            kind: 'column',
            name: 'C1',
            section: '400x400',
            points: [
              [0, 0, 0],
              [0, 0, 4],
            ],
          },
          {
            id: 2,
            kind: 'beam',
            name: 'B1',
            section: '300x600',
            points: [
              [0, 0, 4],
              [3, 0, 4],
            ],
          },
          {
            id: 3,
            kind: 'beam',
            name: 'B2',
            section: '300x600',
            points: [
              [3, 0, 4],
              [6, 0, 4],
            ],
          },
          {
            id: 4,
            kind: 'column',
            name: 'C2',
            section: '400x400',
            points: [
              [6, 0, 0],
              [6, 0, 4],
            ],
          },
        ],
        sections,
      ),
      supports: [
        fixedSupport(SUPPORT_LEFT_ID, 1, 'i'),
        fixedSupport(SUPPORT_RIGHT_ID, 4, 'i'),
      ],
      patterns: [
        // 跨中节点 = B1 的 j 端；60 kN 竖向向下。
        nodalPattern(PATTERN_DEAD_ID, '恒载样式', 'dead', 2, 'j', { fz: -60_000 }),
        // 左柱顶 = C1 的 j 端；30 kN 水平向 +X。
        nodalPattern(PATTERN_WIND_ID, '风载样式', 'wind', 1, 'j', { fx: 30_000 }),
      ],
      loadCases: [
        linearCase('恒载', [{ pattern: '恒载样式', factor: 1 }]),
        linearCase('风载', [{ pattern: '风载样式', factor: 1 }]),
      ],
      loadCombinations: [
        // 门式刚架的基准组合：1.2 恒 + 1.4 风（界面验收按这个名字取结果）。
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
      ],
    }
  },
}

/** 悬臂梁：一端固结，端部受竖向集中力。 */
const CANTILEVER: TemplateWorkspaceDefinition = {
  info: {
    id: 'cantilever',
    name: '悬臂梁',
    description: '6 m 悬臂，端部 20 kN；解析解 δ = PL³/3EI',
  },
  build(sections = {}) {
    return {
      ...assemble(
        '悬臂梁',
        [
          {
            id: 1,
            kind: 'beam',
            name: 'B1',
            section: '300x600',
            points: [
              [0, 0, 4],
              [6, 0, 4],
            ],
          },
        ],
        sections,
      ),
      supports: [fixedSupport(SUPPORT_LEFT_ID, 1, 'i')],
      patterns: [
        nodalPattern(PATTERN_DEAD_ID, '端部荷载样式', 'live', 1, 'j', { fz: -20_000 }),
      ],
      loadCases: [linearCase('端部荷载', [{ pattern: '端部荷载样式', factor: 1 }])],
      loadCombinations: [],
    }
  },
}

/**
 * 板 / 边梁的截面、材料与荷载 id：与构件 id（1–32）、支座（60–75）错开。
 *
 * 板截面只给 `params.thickness`（米）：壳的膜/弯刚度只用厚度，不用 b/h
 * （见 `document.ts` 的 `SectionDef.params` 说明）。
 */
const PLATE_MATERIAL_ID = 5
const PLATE_SECTION_ID = 6
const EDGE_BEAM_SECTION_ID = 7
const PLATE_PATTERN_ID = 40
const PLATE_CASE_ID = 41
const PLATE_SUPPORT_ID = 60

/** 4×4 网格：每向 4 个 1 m 单元，覆盖 4 m × 4 m；边梁按同样的 1 m 分段。 */
const PLATE_GRID = 4

/** 面荷载集度（N/m²，局部 +z 向上，故向下为负）。 */
const PLATE_LOAD_Q = -10_000

/** 板用 C30：显式给 ν——壳的弯曲刚度 E·t³/(12(1−ν²)) 直接依赖它。 */
const CONCRETE_C30_SHELL: MaterialDef = {
  id: PLATE_MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
}

const PLATE_SECTION: SectionDef = {
  id: PLATE_SECTION_ID,
  name: '板 150',
  shape: 'rect',
  params: { thickness: 0.15 },
}

const EDGE_BEAM_SECTION: SectionDef = {
  id: EDGE_BEAM_SECTION_ID,
  name: '边梁 200×400',
  shape: 'rect',
  params: { b: 0.2, h: 0.4 },
}

/**
 * 四边简支方板：4×4 网格 × 4 m × 4 m、板厚 150 mm、C30、面荷载 10 kN/m²。
 *
 * ## 为什么板要拆成 16 块、还带边梁
 *
 * - **16 块**：派生不会自动细分壳（`shellTargetSize` 目前只有校验、没有实现），
 *   要得到 4×4 网格的 `shell4` 单元，只能由文档写出 16 个 1 m × 1 m 的板构件。
 * - **边梁**：支座只能锚在 `(member, end)` 上（ADR-0017 §七），没有边梁就
 *   找不到 1 m 分点处的锚点，四边简支只能约束到两个角点。每条边因此分 4 段
 *   边梁（0.2 m × 0.4 m），与板网格节点重合——这也是工程上"板支在边梁上"的
 *   实际做法。
 *
 * ## 边界条件与"四边简支"的口径
 *
 * 与 femrs 的四边简支基准算例同一套：四角 `pinned`（约束 uX/uY/uZ、释放转动 =
 * 铰），其余边节点 `roller`（只约束 uZ，转动自由 = 简支）。保持只有竖向约束
 * 会让平面内刚体模态无约束（整体刚度奇异），所以角点补 uX/uY——但这不改变
 * 弯曲边界条件。
 *
 * ## 角点顺序与荷载方向
 *
 * `corners` 按 1→2→3→4 逆时针（俯视 +z）：局部 `e3 = (p3−p1)×(p4−p2) = +Z`，
 * 于是 `direction: 'local-z'` 的 `q = −10 kN/m²` 就是**向下**的面荷载；
 * 反力之和因此是 `−q·A = +160 kN`（反力与荷载反号）。
 */
function plateModel(): StructModel {
  const members: StructMember[] = []
  const surfaceLoads: SurfaceLoad[] = []

  for (let column = 0; column < PLATE_GRID; column += 1) {
    for (let row = 0; row < PLATE_GRID; row += 1) {
      const id = members.length + 1
      const x0 = column
      const y0 = row
      const x1 = column + 1
      const y1 = row + 1
      // 逆时针 1→2→3→4（从上往下看）；控制点取角点的对角线两端，满足
      // "points[0] 与 corners[0] 重合、points[last] 与 corners[2] 重合"。
      const corners: readonly [Point3, Point3, Point3, Point3] = [
        [x0, y0, 0],
        [x1, y0, 0],
        [x1, y1, 0],
        [x0, y1, 0],
      ]
      members.push({
        id,
        kind: 'slab',
        name: `板 ${column + 1}-${row + 1}`,
        sectionId: PLATE_SECTION_ID,
        materialId: PLATE_MATERIAL_ID,
        points: [corners[0], corners[2]],
        corners,
      })
      surfaceLoads.push({ kind: 'surface', member: id, direction: 'local-z', q: PLATE_LOAD_Q })
    }
  }

  // 边梁：南 / 东 / 北 / 西各 4 段，端点落在板网格的周边节点上（坐标合并）。
  const firstEdgeId = members.length + 1
  const edges: { readonly name: string; readonly from: Point3; readonly to: Point3 }[] = []
  for (let index = 0; index < PLATE_GRID; index += 1) {
    edges.push({ name: `边梁 S${index + 1}`, from: [index, 0, 0], to: [index + 1, 0, 0] })
  }
  for (let index = 0; index < PLATE_GRID; index += 1) {
    edges.push({
      name: `边梁 E${index + 1}`,
      from: [PLATE_GRID, index, 0],
      to: [PLATE_GRID, index + 1, 0],
    })
  }
  for (let index = 0; index < PLATE_GRID; index += 1) {
    edges.push({
      name: `边梁 N${index + 1}`,
      from: [index, PLATE_GRID, 0],
      to: [index + 1, PLATE_GRID, 0],
    })
  }
  for (let index = 0; index < PLATE_GRID; index += 1) {
    edges.push({ name: `边梁 W${index + 1}`, from: [0, index, 0], to: [0, index + 1, 0] })
  }
  for (const edge of edges) {
    members.push({
      id: members.length + 1,
      kind: 'beam',
      name: edge.name,
      sectionId: EDGE_BEAM_SECTION_ID,
      materialId: PLATE_MATERIAL_ID,
      points: [edge.from, edge.to],
    })
  }

  // 支座锚在边梁端点：每个周边节点**恰好一次**（同一节点两条支座会被
  // support-target-duplicate 拒绝，所以相邻段只取一个端点）。
  const supports: Support[] = []
  let supportId = PLATE_SUPPORT_ID
  const anchor = (member: number, end: 'i' | 'j', x: number, y: number): void => {
    const isCorner =
      (x === 0 || x === PLATE_GRID) && (y === 0 || y === PLATE_GRID)
    supports.push({
      id: supportId,
      target: { kind: 'member-end', member, end },
      preset: isCorner ? 'pinned' : 'roller',
    })
    supportId += 1
  }
  // 南边 5 个节点：S1 两端 + S2/S3/S4 的 j 端。
  anchor(firstEdgeId, 'i', 0, 0)
  anchor(firstEdgeId, 'j', 1, 0)
  for (let index = 1; index < PLATE_GRID; index += 1) {
    anchor(firstEdgeId + index, 'j', index + 1, 0)
  }
  // 东边 (4,1)–(4,4)；北边 (1,4)–(3,4)（东边已覆盖 (4,4)）；西边 (0,1)–(0,4)。
  for (let index = 0; index < PLATE_GRID; index += 1) {
    anchor(firstEdgeId + PLATE_GRID + index, 'j', PLATE_GRID, index + 1)
  }
  for (let index = 0; index < PLATE_GRID - 1; index += 1) {
    anchor(firstEdgeId + PLATE_GRID * 2 + index, 'j', index + 1, PLATE_GRID)
  }
  for (let index = 0; index < PLATE_GRID; index += 1) {
    anchor(firstEdgeId + PLATE_GRID * 3 + index, 'j', 0, index + 1)
  }

  return {
    name: '四边简支方板',
    members,
    sections: [PLATE_SECTION, EDGE_BEAM_SECTION],
    materials: [CONCRETE_C30_SHELL],
    supports,
    patterns: [{ id: PLATE_PATTERN_ID, name: '面荷载样式', kind: 'dead', loads: surfaceLoads }],
    loadCases: [linearCase('面荷载', [{ pattern: '面荷载样式', factor: 1 }])],
    loadCombinations: [],
  }
}

/* ───────────────────── two-story-staged：两层框架 + 3 个施工阶段 ───────────────────── */

/** 实体 id：与构件 id（1–24）错开，编号全局唯一。 */
const STAGED_MATERIAL_ID = 5
const STAGED_COLUMN_SECTION_ID = 6
const STAGED_BEAM_SECTION_ID = 7
const STAGED_SUPPORT_ID = 30
const STAGED_PATTERN_1_ID = 40
const STAGED_PATTERN_2_ID = 41
const STAGED_PATTERN_3_ID = 42

const STAGED_COLUMN_SECTION: SectionDef = {
  id: STAGED_COLUMN_SECTION_ID,
  name: '柱 400×400',
  shape: 'rect',
  params: { b: 0.4, h: 0.4 },
}

const STAGED_BEAM_SECTION: SectionDef = {
  id: STAGED_BEAM_SECTION_ID,
  name: '梁 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
}

const STAGED_MATERIAL: MaterialDef = {
  id: STAGED_MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  nu: 0.2,
}

/** 每层恒载：4 根柱顶各 30 kN 竖向（阶段 1 / 2 各 120 kN）。 */
const STAGED_STOREY_LOAD = -30_000

/**
 * 板自重折算：6 m × 4 m × 0.15 m × 2500 kg/m³ × 9.80665 m/s²。
 *
 * 暂用**结点力折算**而不引用自重样式：内核 staged 路径的 `density` 缺口正在
 * 另一条线修，而阶段自重一旦引用 `selfWeightMultiplier` 就会在缺 density 时
 * 显式失败（派生层不猜 0）。折算成结点力后本夹具与内核修复解耦，合计
 * 88 259.85 N，均分到 5 个梁格节点。
 */
const STAGED_SLAB_WEIGHT = 6 * 4 * 0.15 * 2500 * 9.80665
const STAGED_SLAB_NODE_LOAD = -STAGED_SLAB_WEIGHT / 5

/**
 * 两层框架的工程模型（不含施工阶段——阶段在 {@link twoStoryStagedDocument} 里补）。
 *
 * 平面 6 m × 4 m、四角柱；每层 3 m。构件按施工顺序编号：
 *
 * | 阶段 | 构件 | 内容 |
 * |---|---|---|
 * | 1 | 1–8 | 一层 4 柱 + 周边 4 梁（z = 3 m） |
 * | 2 | 9–20 | 二层 4 柱 + 二层周边梁 8 段（每边在跨中打断） |
 * | 3 | 21–24 | 楼面梁格（十字次梁）+ 板自重折算结点力 |
 *
 * 阶段 2 把周边梁在跨中打断，是为了给阶段 3 的梁格留下**共用结点**：
 * 阶段 k ≥ 2 的新构件必须与已建结构共用结点，否则派生报 `stage-island`
 * （浮空构件没有"已建结构"可定义无应力安装构形）。
 */
function twoStoryStagedModel(): StructModel {
  const members: StructMember[] = []
  let nextMemberId = 1
  const frame = (kind: 'beam' | 'column', name: string, from: Point3, to: Point3): void => {
    members.push({
      id: nextMemberId,
      kind,
      name,
      sectionId: kind === 'column' ? STAGED_COLUMN_SECTION_ID : STAGED_BEAM_SECTION_ID,
      materialId: STAGED_MATERIAL_ID,
      points: [from, to],
    })
    nextMemberId += 1
  }

  // Z-up：平面 6 m × 4 m 的四个角（右手系，柱沿 +Z，梁在常数 z 平面内）。
  const plan: readonly (readonly [number, number])[] = [
    [0, 0],
    [6, 0],
    [6, 4],
    [0, 4],
  ]

  // 阶段 1：一层柱 + 一层周边梁。
  plan.forEach(([x, y], index) => frame('column', `C${index + 1}`, [x, y, 0], [x, y, 3]))
  frame('beam', 'B1', [0, 0, 3], [6, 0, 3])
  frame('beam', 'B2', [6, 0, 3], [6, 4, 3])
  frame('beam', 'B3', [6, 4, 3], [0, 4, 3])
  frame('beam', 'B4', [0, 4, 3], [0, 0, 3])

  // 阶段 2：二层柱 + 二层周边梁（每边跨中打断）。
  plan.forEach(([x, y], index) => frame('column', `C${index + 5}`, [x, y, 3], [x, y, 6]))
  frame('beam', 'B5a', [0, 0, 6], [3, 0, 6])
  frame('beam', 'B5b', [3, 0, 6], [6, 0, 6])
  frame('beam', 'B6a', [6, 0, 6], [6, 2, 6])
  frame('beam', 'B6b', [6, 2, 6], [6, 4, 6])
  frame('beam', 'B7a', [6, 4, 6], [3, 4, 6])
  frame('beam', 'B7b', [3, 4, 6], [0, 4, 6])
  frame('beam', 'B8a', [0, 4, 6], [0, 2, 6])
  frame('beam', 'B8b', [0, 2, 6], [0, 0, 6])

  // 阶段 3：楼面梁格（十字次梁）——比"一块板"更贴近内核当前能力，见下。
  frame('beam', 'G1', [3, 0, 6], [3, 2, 6])
  frame('beam', 'G2', [3, 2, 6], [3, 4, 6])
  frame('beam', 'G3', [0, 2, 6], [3, 2, 6])
  frame('beam', 'G4', [3, 2, 6], [6, 2, 6])

  const supports: Support[] = plan.map((_point, index) => ({
    id: STAGED_SUPPORT_ID + index,
    // 支座锚在一层柱脚（i 端）；阶段化 v1 要求支座从第 1 阶段起生效。
    target: { kind: 'member-end', member: index + 1, end: 'i' },
    preset: 'fixed',
  }))

  const storeyPattern = (
    id: number,
    name: string,
    memberIds: readonly number[],
  ): LoadPattern => ({
    id,
    name,
    kind: 'dead',
    loads: memberIds.map((member) => ({
      kind: 'nodal' as const,
      member,
      end: 'j' as const,
      components: { fz: STAGED_STOREY_LOAD },
    })),
  })

  // 阶段 3 的"板自重"折算到梁格的 5 个节点：G1.i / G1.j / G2.j / G3.i / G4.j。
  // 每个节点只声明一次（同一工况内一节点一条），锚点用该节点所在的构件端点。
  const slabWeightLoads: readonly NodalLoad[] = [
    { kind: 'nodal', member: 21, end: 'i', components: { fz: STAGED_SLAB_NODE_LOAD } },
    { kind: 'nodal', member: 21, end: 'j', components: { fz: STAGED_SLAB_NODE_LOAD } },
    { kind: 'nodal', member: 22, end: 'j', components: { fz: STAGED_SLAB_NODE_LOAD } },
    { kind: 'nodal', member: 23, end: 'i', components: { fz: STAGED_SLAB_NODE_LOAD } },
    { kind: 'nodal', member: 24, end: 'j', components: { fz: STAGED_SLAB_NODE_LOAD } },
  ]

  return {
    name: '两层框架（三阶段）',
    members,
    sections: [STAGED_COLUMN_SECTION, STAGED_BEAM_SECTION],
    materials: [STAGED_MATERIAL],
    supports,
    patterns: [
      storeyPattern(STAGED_PATTERN_1_ID, '一层恒载', [1, 2, 3, 4]),
      storeyPattern(STAGED_PATTERN_2_ID, '二层恒载', [9, 10, 11, 12]),
      { id: STAGED_PATTERN_3_ID, name: '板自重折算', kind: 'dead', loads: slabWeightLoads },
    ],
    // v4：施工阶段是**一类工况**（`staged-construction` 的 spec.stages），
    // 不再有模型级 `documentStages`。阶段结果走 runStaged，与一次性求解互不顶替。
    loadCases: [
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: STAGED_STAGES },
      },
    ],
    loadCombinations: [],
  }
}

/**
 * 施工阶段计划（数组顺序 = 施工顺序；v4 的阶段只有名字，没有实体 id）。
 *
 * ⚠️ **阶段 3 不是一块壳板**：派生层当前明确拒绝"壳（板 / 墙）在第 k ≥ 2 个
 * 阶段激活"（`stage-shell-member`：无应力安装构形需要边界刚体拟合，v1 没做）。
 * 所以这里用**楼面梁格 + 板自重折算结点力**演示第三阶段；真正的板在
 * `plate` 工作区（一次性分析）里验证。解除条件：内核/派生支持壳的阶段化。
 */
const STAGED_STAGES: readonly StagedConstructionStage[] = [
  {
    name: '一层施工',
    activates: [1, 2, 3, 4, 5, 6, 7, 8],
    loads: [{ pattern: '一层恒载', factor: 1 }],
  },
  {
    name: '二层施工',
    activates: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    loads: [{ pattern: '二层恒载', factor: 1 }],
  },
  {
    name: '楼面梁格与板自重',
    activates: [21, 22, 23, 24],
    loads: [{ pattern: '板自重折算', factor: 1 }],
  },
]

/**
 * 完整 v4 文档：施工阶段在 `staged-construction` 工况的 spec 里，
 * 模板装配出的文档直接就是它（不需要再补模型级字段）。
 */
function twoStoryStagedDocument(): ProjectDocument {
  return new StructModelStore(twoStoryStagedModel()).snapshot()
}

/** 四边简支方板：4 m × 4 m、16 个 shell4 + 边梁；用于验证板/墙与面荷载渲染。 */
const PLATE: DocumentWorkspaceDefinition = {
  info: {
    id: 'plate',
    name: '四边简支方板',
    description:
      '4 m × 4 m、板厚 150 mm（4×4 网格 = 16 个 shell4）；四边简支、面荷载 10 kN/m²（局部法向）。' +
      '用于验证板/墙棱柱、面荷载箭头与板端力。',
  },
  buildDocument: () => new StructModelStore(plateModel()).snapshot(),
}

/**
 * 两层框架 + 3 个施工阶段，用于验证：左树阶段节点、画布幽灵/激活区分、
 * `struct.runStaged` 的结果。
 */
const TWO_STORY_STAGED: DocumentWorkspaceDefinition = {
  info: {
    id: 'two-story-staged',
    name: '两层框架（三阶段）',
    description:
      '两层（每层 3 m）、6 m × 4 m 平面；三阶段施工：一层 → 二层 → 楼面梁格 + 板自重。' +
      '用于验证阶段树、未激活幽灵与 runStaged。',
  },
  buildDocument: twoStoryStagedDocument,
}

const DEFINITIONS: readonly DemoWorkspaceDefinition[] = [
  PORTAL_FRAME,
  CANTILEVER,
  PLATE,
  TWO_STORY_STAGED,
]

/** 全部工作区描述。 */
export function listWorkspaces(): readonly WorkspaceInfo[] {
  return DEFINITIONS.map((d) => d.info)
}

/**
 * 一个工作区装配出来的全部东西。
 *
 * 关键是 `document`：求解链路走 `ctx.structAnalysis.open(document)`，
 * 而**不是**先派生一份 IR 再交给求解器。IR 只是显式数据（界面要结点/自由度），
 * 不是求解入口——否则界面拿到的 IR 与工作台自己派生的那份会各走各的。
 */
export interface WorkspaceModel {
  readonly info: WorkspaceInfo
  /** 可以交给工作台打开的 v4 文档。 */
  readonly document: ProjectDocument
  /**
   * 来源版本（**v4 起恒为 undefined**）：v3 → v4 不做迁移（ADR-0024）。
   * 字段保留是响应形状的兼容位，P3 重做入口时删除。
   */
  readonly migratedFrom?: 1
  readonly store: StructModelStore
  readonly derived: DerivationResult
  /** 供界面显示用的 IR（`derived.model` 本身）。 */
  readonly analysis: AnalysisModel
}

/**
 * 按 id 装配一个工作区。
 *
 * **所有文档都过版本门**：v4 模板生成的文档与完整文档夹具走同一个
 * {@link loadProjectDocument}——"按 `formatVersion` 选直接打开还是拒绝"
 * 因此只有一条路径，不会出现"新工作区绕过检查"的旁门。
 *
 * 支座、荷载与组合都来自**文档 + 派生规则**：这里不再有第二份"边界条件"
 * 需要和文档手工同步，`analysis` 就是 `derived.model` 本身。
 * 求解不再经过本函数的返回值——调用方拿到 `document` 后交给工作台打开。
 */
export function buildWorkspace(
  workspaceId: string,
  sections: Readonly<Record<string, string>> = {},
): WorkspaceModel {
  const definition = DEFINITIONS.find((d) => d.info.id === workspaceId)
  if (!definition) throw new Error(`未知工作区：${workspaceId}`)

  const loaded =
    'buildDocument' in definition
      ? // 完整文档夹具（施工阶段 / 壳厚截面）：文档自己就是权威，不套模板覆写。
        loadProjectDocument(definition.buildDocument())
      : // 新建工作区也走同一加载器：模板装配出的文档先规范化成当前版本，再按版本门直接打开。
        loadProjectDocument(new StructModelStore(definition.build(sections)).snapshot())

  // `from` 是严格打开入口（与工作台内部同一套校验），显示用的 IR 也从这份文档派生，
  // 保证"界面看到的节点"与"工作台要算的文档"是同一份。
  const store = StructModelStore.from(loaded.document)
  const derived = store.derive()

  return {
    info: definition.info,
    document: loaded.document,
    store,
    derived,
    analysis: derived.model,
  }
}
