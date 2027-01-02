import { CONVENTIONS, FORMAT_VERSION, nodeKey } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentLoadCase,
  DocumentMemberV8,
  StagedConstructionStage,
  Joint,
  JointSupport,
  LoadPatternV7,
  NodalLoadV7,
  Point3,
  ProjectDocumentV8,
  FrameSection,
  SurfaceSection,
  SurfaceLoad,
} from '@building-in-one/bio-struct-analysis'
import { newGuid } from '@building-in-one/bio-core'
import { StructModelStore, parseSection } from '@building-in-one/bio-struct-model'
import type { DerivationResult } from '@building-in-one/bio-struct-model'

import {
  cfstCircularSection,
  iFrameSection,
  materialOf,
  rectFrameSection,
  ringFrameSection,
  solidSectionOf,
  srcFrameSection,
  surfaceSectionOf,
} from './struct-v8.ts'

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
 * （界面习惯），在 {@link frameMembers} 里一次性换算成米的 `SectionDef`。
 *
 * ## 支座与荷载也在文档里（ADR-0017 §一/§七）
 *
 * 演示**不再事后手工拼 `restraints` / `loadCases`**：支座与节点荷载直接锚
 * joint id，和构件、截面一样是文档的一部分。派生（`StructModelStore.derive()`）
 * 从 joint 表读几何，调用方拿到的就是完整 IR——手工拼的那一份必然会和文档漂移。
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

/**
 * 以**完整 v8 文档**为输入的工作区。
 *
 * 所有模板（门式刚架 / 悬臂梁 / 板 / 施工阶段 / 钢与混凝土刚架 / 网架）都直接
 * 产出 v7：joints 是唯一几何来源，构件只存 `joints`、支座锚 `joint`。文档里
 * 的壳厚截面（`params.thickness`）也由 `buildDocument` 直接写入，不经过
 * "毫米记号"覆写以外的任何 v6 形状。
 *
 * `buildDocument` 每次调用新建一份：工作区切换 / 测试会在同一进程里多次装配，
 * 共享同一个文档对象（连同 guid）会让"两份文档"变成同一份。
 */
export interface DocumentWorkspaceDefinition {
  readonly info: WorkspaceInfo
  /**
   * 装配一份 v8 文档。
   *
   * `sections` 只对仍支持"成员 id → 毫米记号"覆写的模板（门式刚架 / 悬臂梁）
   * 有意义；其余模板忽略它。
   */
  buildDocument(sections?: Readonly<Record<string, string>>): ProjectDocumentV8
}

/** 一个演示工作区的定义。 */
export type DemoWorkspaceDefinition = DocumentWorkspaceDefinition

/** 演示工作区的材料 id（v8 字符串 id；不参与文档的数字 id 水位线）。 */
const MATERIAL_ID = 'mat-1'

/** 支座 / 荷载样式 / 工况 / 组合的固定 id：接在构件 id 之后。 */
const PATTERN_DEAD_ID = 10
const PATTERN_WIND_ID = 11

/** 演示工作区的混凝土材料：只给物理属性（强度归规范验算插件）。 */
const CONCRETE_C30 = materialOf({
  id: MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  E: 3.0e10,
  // v7 的这份夹具**没写 ν**，femrs 绑定层按兼容缺省 0.3 取 G；为让对拍数字
  // 逐位不变，这里显式写 0.3（它不一定是混凝土的物理推荐值 0.2，但"换成 0.2
  // 会让既有算例的挠度变 0.4%"不能作为迁移的副作用）。
  nu: 0.3,
  // 密度是**模态/时程的必需输入**（femrs 用 lumped mass：没有密度就没有质量，
  // 固有频率与位移历史都无意义）。C30 取 2500 kg/m³（v8 存储按 kN/m³）。
  density: 2500,
  // 混凝土线膨胀系数（1/K）。没有它时，温度荷载对话框的"alpha 留空 = 取材料
  // alpha"会造出一份无法派生的文档。演示材料应当支持温度荷载。
  alphaT: 1.0e-5,
})

/** 索材料（P4-A）：钢索 E=200 GPa、密度 7850 kg/m³；只用于索截面。 */
const CABLE_STEEL = materialOf({
  id: 'mat-2',
  name: '索钢 1670',
  kind: 'steel',
  grade: '1670',
  E: 2.0e11,
  nu: 0.3,
  density: 7850,
})

/**
 * 截面记号 → v8 框架截面（uniform 单 part，材料 C30）。
 *
 * 换算只在装配处发生一次；每个工作区里**同一记号只建一条定义**，引用它的
 * 构件一起变（这正是引用化的意义）。
 */
function sectionDefinition(id: string, notation: string): FrameSection {
  const { b, h } = parseSection(notation)
  return rectFrameSection(id, `截面 ${notation.replace(/[xX×]/g, '×')}`, MATERIAL_ID, b, h)
}

/** 模板文档的固定分析假定：演示模型都按"平截面、无刚性楼板"派生。 */
function templateAnalysisConfig(): ProjectDocumentV8['analysisConfig'] {
  return {
    discretization: {},
    assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
  }
}

/** 模板文档里由装配方决定、其余字段（guid / 版本 / 单位 / 分析假定）统一补齐。 */
type TemplateDocumentFields = Pick<
  ProjectDocumentV8,
  | 'nextId'
  | 'nextJointId'
  | 'joints'
  | 'members'
  | 'frameSections'
  | 'materials'
  | 'patterns'
  | 'loadCases'
  | 'loadCombinations'
> &
  Partial<Pick<ProjectDocumentV8, 'surfaceSections' | 'solidSections' | 'cableSections'>>

/**
 * 一份新模板文档的公共外壳（v8）。
 *
 * 每次调用都发新 guid：工作区切换 / 测试会在同一进程里多次装配，共享同一份
 * 文档对象（连同 guid）会让"两份文档"变成同一份。
 */
function templateDocument(name: string, fields: TemplateDocumentFields): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: newGuid(),
    name,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    groups: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    ...fields,
    analysisConfig: templateAnalysisConfig(),
  }
}

/** 网格/规则模型装配的共享 joint 去重表：按 `nodeKey` 复用节点，同时允许按坐标补挂支座。 */
function createJointTable() {
  const joints: Joint[] = []
  const idByKey = new Map<string, number>()

  const ensure = (coords: Point3, support?: JointSupport): number => {
    const key = nodeKey(coords)
    const existing = idByKey.get(key)
    if (existing !== undefined) {
      if (support !== undefined) {
        const index = existing - 1
        joints[index] = { ...joints[index]!, support }
      }
      return existing
    }
    const id = joints.length + 1
    joints.push(support === undefined ? { id, coords } : { id, coords, support })
    idByKey.set(key, id)
    return id
  }

  return { joints, ensure }
}

/** 一根框架构件的装配参数：几何只给 joint id，不重复写坐标。 */
interface FrameSpec {
  readonly id: number
  readonly name: string
  /** 默认截面记号（毫米），可被 `buildDocument(sections)` 覆写。 */
  readonly section: string
  /** `[i, j]` 两个 joint id（joint 表由调用方写）。 */
  readonly joints: readonly [number, number]
}

/**
 * 按构件模板生成 v8 构件与截面定义。
 *
 * 同一种截面记号在同一个工作区里只生成**一个** `FrameSection`（uniform 单 part）——
 * 这正是引用化的意义：改一处定义，引用它的构件一起变。v8 构件没有 `materialId`：
 * 材料在 part 里，构件只给 `sectionId`（字符串）。
 */
function frameMembers(
  specs: readonly FrameSpec[],
  overrides: Readonly<Record<string, string>>,
): { readonly members: readonly DocumentMemberV8[]; readonly frameSections: readonly FrameSection[] } {
  const frameSections: FrameSection[] = []
  const sectionIdByNotation = new Map<string, string>()
  const members: DocumentMemberV8[] = []

  for (const spec of specs) {
    const notation = overrides[String(spec.id)] ?? spec.section
    let sectionId = sectionIdByNotation.get(notation)
    if (sectionId === undefined) {
      sectionId = `sec-${String(frameSections.length + 1)}`
      sectionIdByNotation.set(notation, sectionId)
      frameSections.push(sectionDefinition(sectionId, notation))
    }
    members.push({
      id: spec.id,
      kind: 'frame',
      name: spec.name,
      sectionId,
      joints: spec.joints,
    })
  }

  return { members, frameSections }
}

/**
 * 荷载工况 = 对样式的加权引用（按**样式名**引用，自带分析类型）。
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

/** 非线性静力工况（索只能在它上面求解；自重是 `gravity` 系数）。 */
function nonlinearCase(
  name: string,
  loads: readonly { readonly pattern: string; readonly factor?: number }[],
  gravity?: number,
): DocumentLoadCase {
  return {
    name,
    type: 'nonlinear-static',
    loads,
    ...(gravity === undefined ? {} : { gravity }),
    spec: {
      type: 'nonlinear-static',
      numSteps: 20,
      tolerance: 1e-8,
      maxIterations: 80,
      loadApplication: 'full',
    },
  }
}

/** 门式刚架：跨中受竖向恒载，柱顶受水平风载。 */
const PORTAL_FRAME: DocumentWorkspaceDefinition = {
  info: {
    id: 'portal-frame',
    name: '门式刚架',
    description: '6 m 跨、4 m 高；梁分两段以产生跨中节点',
  },
  buildDocument(sections = {}) {
    // joint 1–5：左柱脚、左柱顶、跨中、右柱顶、右柱脚。柱与梁共享端点，
    // 所以 B1 的 i 端就是 C1 的 j 端（joint 2），不需要再按坐标合并一次。
    const { members, frameSections } = frameMembers(
      [
        { id: 1, name: 'C1', section: '400x400', joints: [1, 2] },
        { id: 2, name: 'B1', section: '300x600', joints: [2, 3] },
        { id: 3, name: 'B2', section: '300x600', joints: [3, 4] },
        { id: 4, name: 'C2', section: '400x400', joints: [5, 4] },
      ],
      sections,
    )
    return templateDocument('门式刚架', {
      nextId: 12,
      nextJointId: 6,
      joints: [
        // ADR-0057：支座是节点属性（柱脚固定），没有独立支座实体。
        { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
        { id: 2, coords: [0, 0, 4] },
        { id: 3, coords: [3, 0, 4] },
        { id: 4, coords: [6, 0, 4] },
        { id: 5, coords: [6, 0, 0], support: { preset: 'fixed' } },
      ],
      members,
      frameSections,
      materials: [CONCRETE_C30],
      patterns: [
        // 跨中节点 = B1 的 j 端（joint 3）；60 kN 竖向向下。
        {
          id: PATTERN_DEAD_ID,
          name: '恒载样式',
          kind: 'dead',
          loads: [{ kind: 'nodal', joint: 3, components: { fz: -60_000 } }],
        },
        // 左柱顶 = C1 的 j 端（joint 2）；30 kN 水平向 +X。
        {
          id: PATTERN_WIND_ID,
          name: '风载样式',
          kind: 'wind',
          loads: [{ kind: 'nodal', joint: 2, components: { fx: 30_000 } }],
        },
      ],
      loadCases: [
        linearCase('恒载', [{ pattern: '恒载样式', factor: 1 }]),
        linearCase('风载', [{ pattern: '风载样式', factor: 1 }]),
      ],
      loadCombinations: [
        // 门式刚架的基准组合：1.2 恒 + 1.4 风（界面验收按这个名字取结果）。
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
      ],
    })
  },
}

/** 悬臂梁：一端固结，端部受竖向集中力。 */
const CANTILEVER: DocumentWorkspaceDefinition = {
  info: {
    id: 'cantilever',
    name: '悬臂梁',
    description: '6 m 悬臂，端部 20 kN；解析解 δ = PL³/3EI',
  },
  buildDocument(sections = {}) {
    const { members, frameSections } = frameMembers(
      [{ id: 1, name: 'B1', section: '300x600', joints: [1, 2] }],
      sections,
    )
    return templateDocument('悬臂梁', {
      nextId: 11,
      nextJointId: 3,
      joints: [
        { id: 1, coords: [0, 0, 4], support: { preset: 'fixed' } },
        { id: 2, coords: [6, 0, 4] },
      ],
      members,
      frameSections,
      materials: [CONCRETE_C30],
      patterns: [
        {
          id: PATTERN_DEAD_ID,
          name: '端部荷载样式',
          kind: 'live',
          loads: [{ kind: 'nodal', joint: 2, components: { fz: -20_000 } }],
        },
      ],
      loadCases: [linearCase('端部荷载', [{ pattern: '端部荷载样式', factor: 1 }])],
      loadCombinations: [],
    })
  },
}

/**
 * 板 / 边梁的截面、材料与荷载 id：与构件 id（1–32）、支座（60–75）错开。
 *
 * 板截面是 v8 的 `surfaceSections`：恰好 1 个 rect part，`thickness` 与 part
 * 的边长一致（壳的膜/弯刚度只用厚度，不用 b/h）。
 */
const PLATE_MATERIAL_ID = 'mat-1'
const PLATE_SECTION_ID = 'sec-1'
const EDGE_BEAM_SECTION_ID = 'sec-2'
const PLATE_PATTERN_ID = 40

/** 4×4 网格：每向 4 个 1 m 单元，覆盖 4 m × 4 m；边梁按同样的 1 m 分段。 */
const PLATE_GRID = 4

/** 面荷载集度（N/m²，局部 +z 向上，故向下为负）。 */
const PLATE_LOAD_Q = -10_000

/** 板用 C30：显式给 ν——壳的弯曲刚度 E·t³/(12(1−ν²)) 直接依赖它。 */
const CONCRETE_C30_SHELL = materialOf({
  id: PLATE_MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
  alphaT: 1.0e-5,
})

const PLATE_SECTION: SurfaceSection = surfaceSectionOf(
  PLATE_SECTION_ID,
  '板 150',
  PLATE_MATERIAL_ID,
  0.15,
)

const EDGE_BEAM_SECTION: FrameSection = rectFrameSection(
  EDGE_BEAM_SECTION_ID,
  '边梁 200×400',
  PLATE_MATERIAL_ID,
  0.2,
  0.4,
)

/**
 * 四边简支方板：4×4 网格 × 4 m × 4 m、板厚 150 mm、C30、面荷载 10 kN/m²。
 *
 * ## 为什么板要拆成 16 块、还带边梁
 *
 * - **16 块**：派生不会自动细分壳（`shellTargetSize` 目前只有校验、没有实现），
 *   要得到 4×4 网格的 `shell4` 单元，只能由文档写出 16 个 1 m × 1 m 的面构件（`surface`，`behavior` 缺省即 `shell`）。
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
 * `corners` 按 1→2→3→4 逆时针（俯视 +z）：局部 `w = (p3−p1)×(p4−p2) = +Z`，
 * 于是 `direction: 'local-w'` 的 `q = −10 kN/m²` 就是**向下**的面荷载；
 * 反力之和因此是 `−q·A = +160 kN`（反力与荷载反号）。
 */
function plateDocument(): ProjectDocumentV8 {
  const { joints, ensure } = createJointTable()
  const members: DocumentMemberV8[] = []
  const surfaceLoads: SurfaceLoad[] = []

  for (let column = 0; column < PLATE_GRID; column += 1) {
    for (let row = 0; row < PLATE_GRID; row += 1) {
      const id = members.length + 1
      const x0 = column
      const y0 = row
      const x1 = column + 1
      const y1 = row + 1
      // 逆时针 1→2→3→4（从上往下看）。
      members.push({
        id,
        kind: 'surface',
        name: `板 ${column + 1}-${row + 1}`,
        sectionId: PLATE_SECTION_ID,
        joints: [
          ensure([x0, y0, 0]),
          ensure([x1, y0, 0]),
          ensure([x1, y1, 0]),
          ensure([x0, y1, 0]),
        ],
      })
      surfaceLoads.push({ kind: 'surface', member: id, direction: 'local-w', q: PLATE_LOAD_Q })
    }
  }

  // 边梁：南 / 东 / 北 / 西各 4 段，端点与板网格周边节点共用同一 joint，并就地挂载简支边界。
  const perimeterSupport = ([x, y]: Point3): JointSupport => {
    const isCorner = (x === 0 || x === PLATE_GRID) && (y === 0 || y === PLATE_GRID)
    return { preset: isCorner ? 'pinned' : 'roller' }
  }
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
      kind: 'frame',
      name: edge.name,
      sectionId: EDGE_BEAM_SECTION_ID,
      joints: [
        ensure(edge.from, perimeterSupport(edge.from)),
        ensure(edge.to, perimeterSupport(edge.to)),
      ],
    })
  }

  return templateDocument('四边简支方板', {
    nextId: PLATE_PATTERN_ID + 1,
    nextJointId: joints.length + 1,
    joints,
    members,
    frameSections: [EDGE_BEAM_SECTION],
    surfaceSections: [PLATE_SECTION],
    materials: [CONCRETE_C30_SHELL],
    patterns: [{ id: PLATE_PATTERN_ID, name: '面荷载样式', kind: 'dead', loads: surfaceLoads }],
    loadCases: [linearCase('面荷载', [{ pattern: '面荷载样式', factor: 1 }])],
    loadCombinations: [],
  })
}

/* ───────────────────── two-story-staged：两层框架 + 3 个施工阶段 ───────────────────── */

/** 实体 id：v8 的材料 / 截面是字符串 id，与构件的数字 id 不共享水位线。 */
const STAGED_MATERIAL_ID = 'mat-1'
const STAGED_COLUMN_SECTION_ID = 'sec-1'
const STAGED_BEAM_SECTION_ID = 'sec-2'
const STAGED_PATTERN_1_ID = 40
const STAGED_PATTERN_2_ID = 41
const STAGED_PATTERN_3_ID = 42

const STAGED_COLUMN_SECTION: FrameSection = rectFrameSection(
  STAGED_COLUMN_SECTION_ID,
  '柱 400×400',
  STAGED_MATERIAL_ID,
  0.4,
  0.4,
)

const STAGED_BEAM_SECTION: FrameSection = rectFrameSection(
  STAGED_BEAM_SECTION_ID,
  '梁 300×600',
  STAGED_MATERIAL_ID,
  0.3,
  0.6,
)

const STAGED_MATERIAL = materialOf({
  id: STAGED_MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  E: 3.0e10,
  nu: 0.2,
  density: 2500,
})

/** 每层恒载：4 根柱顶各 30 kN 竖向（阶段 1 / 2 各 120 kN）。 */
const STAGED_STOREY_LOAD = -30_000

/**
 * 板自重折算：6 m × 4 m × 0.15 m × 2500 kg/m³ × 9.80665 m/s²。
 *
 * 暂用**节点力折算**而不引用自重样式：内核 staged 路径的 `density` 缺口正在
 * 另一条线修，而阶段自重一旦引用 `selfWeightMultiplier` 就会在缺 density 时
 * 显式失败（派生层不猜 0）。折算成节点力后本夹具与内核修复解耦，合计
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
 * | 3 | 21–24 | 楼面梁格（十字次梁）+ 板自重折算节点力 |
 *
 * 阶段 2 把周边梁在跨中打断，是为了给阶段 3 的梁格留下**共用节点**：
 * 阶段 k ≥ 2 的新构件必须与已建结构共用节点，否则派生报 `stage-island`
 * （浮空构件没有"已建结构"可定义无应力安装构形）。
 */
function twoStoryStagedDocument(): ProjectDocumentV8 {
  const { joints, ensure } = createJointTable()
  const members: DocumentMemberV8[] = []
  let nextMemberId = 1
  // `role` 只是这个演示的内部命名 / 截面选择（柱 / 梁），通用层只有 frame。
  const frame = (role: 'vertical' | 'horizontal', name: string, from: Point3, to: Point3): void => {
    members.push({
      id: nextMemberId,
      kind: 'frame',
      name,
      sectionId: role === 'vertical' ? STAGED_COLUMN_SECTION_ID : STAGED_BEAM_SECTION_ID,
      joints: [ensure(from), ensure(to)],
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
  plan.forEach(([x, y], index) => frame('vertical', `C${index + 1}`, [x, y, 0], [x, y, 3]))
  frame('horizontal', 'B1', [0, 0, 3], [6, 0, 3])
  frame('horizontal', 'B2', [6, 0, 3], [6, 4, 3])
  frame('horizontal', 'B3', [6, 4, 3], [0, 4, 3])
  frame('horizontal', 'B4', [0, 4, 3], [0, 0, 3])

  // 阶段 2：二层柱 + 二层周边梁（每边跨中打断）。
  plan.forEach(([x, y], index) => frame('vertical', `C${index + 5}`, [x, y, 3], [x, y, 6]))
  frame('horizontal', 'B5a', [0, 0, 6], [3, 0, 6])
  frame('horizontal', 'B5b', [3, 0, 6], [6, 0, 6])
  frame('horizontal', 'B6a', [6, 0, 6], [6, 2, 6])
  frame('horizontal', 'B6b', [6, 2, 6], [6, 4, 6])
  frame('horizontal', 'B7a', [6, 4, 6], [3, 4, 6])
  frame('horizontal', 'B7b', [3, 4, 6], [0, 4, 6])
  frame('horizontal', 'B8a', [0, 4, 6], [0, 2, 6])
  frame('horizontal', 'B8b', [0, 2, 6], [0, 0, 6])

  // 阶段 3：楼面梁格（十字次梁）——比"一块板"更贴近内核当前能力，见下。
  frame('horizontal', 'G1', [3, 0, 6], [3, 2, 6])
  frame('horizontal', 'G2', [3, 2, 6], [3, 4, 6])
  frame('horizontal', 'G3', [0, 2, 6], [3, 2, 6])
  frame('horizontal', 'G4', [3, 2, 6], [6, 2, 6])

  // 支座挂载在一层柱脚 joint；阶段化 v1 要求支座从第 1 阶段起生效。
  for (const [x, y] of plan) {
    ensure([x, y, 0], { preset: 'fixed' })
  }

  const storeyPattern = (id: number, name: string, z: number): LoadPatternV7 => ({
    id,
    name,
    kind: 'dead',
    loads: plan.map(([x, y]) => ({
      kind: 'nodal' as const,
      joint: ensure([x, y, z]),
      components: { fz: STAGED_STOREY_LOAD },
    })),
  })

  // 阶段 3 的"板自重"折算到梁格的 5 个节点：G1.i / G1.j / G2.j / G3.i / G4.j。
  const slabWeightNodes: readonly Point3[] = [
    [3, 0, 6],
    [3, 2, 6],
    [3, 4, 6],
    [0, 2, 6],
    [6, 2, 6],
  ]
  const slabWeightLoads: readonly NodalLoadV7[] = slabWeightNodes.map((point) => ({
    kind: 'nodal',
    joint: ensure(point),
    components: { fz: STAGED_SLAB_NODE_LOAD },
  }))

  return templateDocument('两层框架（三阶段）', {
    nextId: STAGED_PATTERN_3_ID + 1,
    nextJointId: joints.length + 1,
    joints,
    members,
    frameSections: [STAGED_COLUMN_SECTION, STAGED_BEAM_SECTION],
    materials: [STAGED_MATERIAL],
    patterns: [
      storeyPattern(STAGED_PATTERN_1_ID, '一层恒载', 3),
      storeyPattern(STAGED_PATTERN_2_ID, '二层恒载', 6),
      { id: STAGED_PATTERN_3_ID, name: '板自重折算', kind: 'dead', loads: slabWeightLoads },
    ],
    // v5：施工阶段是**一类工况**（`staged-construction` 的 spec.stages），
    // 不再有模型级 `documentStages`。阶段结果走 runStaged，与一次性求解互不顶替。
    loadCases: [
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: STAGED_STAGES },
      },
    ],
    loadCombinations: [],
  })
}

/**
 * 施工阶段计划（数组顺序 = 施工顺序；v5 的阶段只有名字，没有实体 id）。
 *
 * ⚠️ **阶段 3 不是一块壳板**：派生层当前明确拒绝"壳（板 / 墙）在第 k ≥ 2 个
 * 阶段激活"（`stage-shell-member`：无应力安装构形需要边界刚体拟合，v1 没做）。
 * 所以这里用**楼面梁格 + 板自重折算节点力**演示第三阶段；真正的板在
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
 * 完整 v5 文档：施工阶段在 `staged-construction` 工况的 spec 里，
 * 模板装配出的文档直接就是它（不需要再补模型级字段）。
 */
const PLATE: DocumentWorkspaceDefinition = {
  info: {
    id: 'plate',
    name: '四边简支方板',
    description:
      '4 m × 4 m、面厚 150 mm（4×4 网格 = 16 个 surface，派生 shell4）；四边简支、面荷载 10 kN/m²（局部法向）。' +
      '用于验证面（壳）棱柱、面荷载箭头与面端力。',
  },
  buildDocument: plateDocument,
}

/**
 * 体块算例（P315）：一个 1 m × 1 m × 1 m 的 8 顶点体块（hex8 派生）。
 *
 * 只用于**显示层**验收（体块显示=隐藏时几何不建、节点独立、结果层过滤），
 * 不是工程算例：单个体块只有两个锚点（i / j），没有足够约束，不做求解。
 */
const SOLID_BLOCK: DocumentWorkspaceDefinition = {
  info: {
    id: 'solid-block',
    name: '体块显示算例',
    description:
      '1 m × 1 m × 1 m 的 8 顶点体块（hex8），只用于验证「体块显示」开关与节点独立；不做求解。',
  },
  buildDocument: () => {
    const VERTICES: readonly Point3[] = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ]
    const joints: Joint[] = VERTICES.map((coords, index) => ({ id: index + 1, coords }))
    return templateDocument('体块显示算例', {
      nextId: 2,
      nextJointId: joints.length + 1,
      joints,
      members: [
        {
          id: 1,
          kind: 'solid',
          name: 'V1',
          joints: joints.map((joint) => joint.id),
          // v8：体块的材料由 **body 截面**承载（SolidSection.materialId），
          // 构件只引用 sectionId——没有构件级 materialId。
          sectionId: 'sec-1',
        },
      ],
      materials: [
        materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', grade: 'C30', E: 3.0e10, density: 2500 }),
      ],
      frameSections: [],
      solidSections: [solidSectionOf('sec-1', '体块 C30', 'mat-1')],
      patterns: [],
      loadCases: [],
      loadCombinations: [],
    })
  },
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

/* ───────────── space-truss：约一万构件的大跨度网架（前端性能夹具） ───────────── */

/**
 * 正放四角锥双层网架：35 × 35 个网格，网格 a = 1.5 m，跨度 52.5 m × 52.5 m，
 * 网架厚度 2.0 m。
 *
 * 几何口径（标准正放四角锥）：
 *
 *  - 下弦节点落在 (i·a, j·a, 0)，i / j ∈ [0, N] → 36 × 36 = 1296 个；
 *  - 上弦节点落在每个网格中心正上方 ((i+0.5)·a, (j+0.5)·a, 2.0)，i / j ∈ [0, N−1]
 *    → 35 × 35 = 1225 个；合计 2521 个节点；
 *  - 下弦杆：两个方向的网格边，2·N·(N+1) = 2520 根；
 *  - 上弦杆：上弦节点本身也是一张（错开半个网格的）正交网格，沿两个方向连边，
 *    2·N·(N−1) = 2380 根。**注意**：任务描述写的是"沿两个对角方向连边"，
 *    但 35 × 35 的对角网格只有 2·(N−1)² = 2312 条边，凑不出 2380、总数也到不了
 *    9800。正放四角锥的上弦杆本来就**平行于下弦网格**（"正放"的含义），
 *    这里按 2380 生成，与总数 9800 一致（见 `space-truss.test.ts` 的精确断言）；
 *  - 腹杆：每个网格中心的上弦节点连到该网格四角的下弦节点，4·N·N = 4900 根；
 *  - 合计 2520 + 2380 + 4900 = 9800 根构件。
 *
 * ## 为什么全部用 `kind: 'frame'`
 *
 * 通用层只有几何维度（ADR-0028）：网架杆件是**一维构件**，所以是 `frame`；
 * "桁架 / 支撑"是角色，不再进 `kind`。本算例是**前端性能夹具**，不是工程
 * 校核算例：默认派生 `frame3d`（节点刚接）可以跑通，但会多出真实桁架里
 * 不存在的弯矩。真正的"只受轴力"用两端释放 `ry`+`rz` 表达；本夹具暂不补
 * 释放（补了会改变 IR / 验收数值），必须写进 description，不能假装是桁架。
 *
 * ## 荷载与工况
 *
 * 只算屋面荷载、**不建自重**（`selfWeightMultiplier` 缺省为 0，文档小、求解快）：
 *
 *  - 恒载 1.5 kN/m² × 从属面积 a² = 2.25 m² → 每个上弦节点 −3375 N；
 *  - 活载 0.5 kN/m² × 2.25 m² → 每个上弦节点 −1125 N；
 *  - 1225 个上弦节点各一条节点荷载，锚在"该网格第一根腹杆的 i 端"（确定性，
 *    不用随机；同一工况内一个物理节点只声明一次）。
 */
const TRUSS_N = 35
/** 网格边长（m）。 */
const TRUSS_A = 1.5
/** 网架厚度（m）：下弦 z = 0，上弦 z = 2.0。 */
const TRUSS_DEPTH = 2.0

/** 下弦杆数：两个方向各 N·(N+1)。 */
const TRUSS_LOWER_MEMBER_COUNT = 2 * TRUSS_N * (TRUSS_N + 1)
/** 上弦杆数：两个方向各 N·(N−1)。 */
const TRUSS_UPPER_MEMBER_COUNT = 2 * TRUSS_N * (TRUSS_N - 1)
/** 腹杆数：每个网格 4 根。 */
const TRUSS_WEB_MEMBER_COUNT = 4 * TRUSS_N * TRUSS_N
/** 构件总数 = 9800（测试里另做精确断言，防止改几何时静默漂移）。 */
const TRUSS_MEMBER_COUNT =
  TRUSS_LOWER_MEMBER_COUNT + TRUSS_UPPER_MEMBER_COUNT + TRUSS_WEB_MEMBER_COUNT

/**
 * 网架算例的实体 id：构件已占 1–9800，其余实体接在高水位之后。
 *
 * 构件 / 支座 / 样式仍用数字 id，共用一套水位线（v8 的材料 / 截面是字符串 id，
 * 不参与该水位线）。
 */
const TRUSS_MATERIAL_ID = 'mat-1'
const TRUSS_SECTION_ID = 'sec-1'
const TRUSS_PATTERN_DEAD_ID = TRUSS_MEMBER_COUNT + 20
const TRUSS_PATTERN_LIVE_ID = TRUSS_MEMBER_COUNT + 21

/** 钢：Q355 级别的弹性模量 / 泊松比 / 密度 / 线膨胀系数（工程单位输入）。 */
const STEEL_Q355 = materialOf({
  id: TRUSS_MATERIAL_ID,
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  E: 206e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
})

/** 钢管 Φ180×8（米）：正放四角锥的弦杆/腹杆统一用同一种管，够做性能夹具。 */
const TRUSS_SECTION: FrameSection = ringFrameSection(
  TRUSS_SECTION_ID,
  '钢管 Φ180×8',
  TRUSS_MATERIAL_ID,
  0.18,
  0.008,
)

/** 屋面恒载 1.5 kN/m² × a² = 2.25 m² = 3375 N（向下）。 */
const TRUSS_DEAD_NODE_LOAD = -3375
/** 屋面活载 0.5 kN/m² × 2.25 m² = 1125 N（向下）。 */
const TRUSS_LIVE_NODE_LOAD = -1125

/** 下弦节点 (i, j) 的坐标；i / j ∈ [0, N]。 */
function trussLowerPoint(i: number, j: number): Point3 {
  return [i * TRUSS_A, j * TRUSS_A, 0]
}

/** 上弦节点 (i, j) 的坐标（网格中心正上方）；i / j ∈ [0, N−1]。 */
function trussUpperPoint(i: number, j: number): Point3 {
  return [(i + 0.5) * TRUSS_A, (j + 0.5) * TRUSS_A, TRUSS_DEPTH]
}

function spaceTrussDocument(): ProjectDocumentV8 {
  const { joints, ensure } = createJointTable()
  const members: DocumentMemberV8[] = []
  /** 依次追加一根 `frame`；id 由数组长度决定，顺序即编号。 */
  const addMember = (name: string, from: Point3, to: Point3): void => {
    members.push({
      id: members.length + 1,
      // 必须用 frame：旧 brace/truss 已由迁移改成 frame + 两端释放；本夹具不补释放。
      kind: 'frame',
      name,
      sectionId: TRUSS_SECTION_ID,
      joints: [ensure(from), ensure(to)],
    })
  }

  // 1) 下弦：X 向与 Y 向的网格边。
  for (let j = 0; j <= TRUSS_N; j += 1) {
    for (let i = 0; i < TRUSS_N; i += 1) {
      addMember(
        `下弦X ${j + 1}-${i + 1}`,
        trussLowerPoint(i, j),
        trussLowerPoint(i + 1, j),
      )
    }
  }
  for (let i = 0; i <= TRUSS_N; i += 1) {
    for (let j = 0; j < TRUSS_N; j += 1) {
      addMember(
        `下弦Y ${i + 1}-${j + 1}`,
        trussLowerPoint(i, j),
        trussLowerPoint(i, j + 1),
      )
    }
  }

  // 2) 上弦：上弦节点是一张错开半格的 35 × 35 正交网格，沿两个方向连边。
  for (let j = 0; j < TRUSS_N; j += 1) {
    for (let i = 0; i < TRUSS_N - 1; i += 1) {
      addMember(
        `上弦X ${j + 1}-${i + 1}`,
        trussUpperPoint(i, j),
        trussUpperPoint(i + 1, j),
      )
    }
  }
  for (let i = 0; i < TRUSS_N; i += 1) {
    for (let j = 0; j < TRUSS_N - 1; j += 1) {
      addMember(
        `上弦Y ${i + 1}-${j + 1}`,
        trussUpperPoint(i, j),
        trussUpperPoint(i, j + 1),
      )
    }
  }

  // 3) 腹杆：每格上弦节点连到四角下弦节点（顺序固定：左下、右下、右上、左上）。
  for (let i = 0; i < TRUSS_N; i += 1) {
    for (let j = 0; j < TRUSS_N; j += 1) {
      const upper = trussUpperPoint(i, j)
      const corners: readonly Point3[] = [
        trussLowerPoint(i, j),
        trussLowerPoint(i + 1, j),
        trussLowerPoint(i + 1, j + 1),
        trussLowerPoint(i, j + 1),
      ]
      corners.forEach((corner, cornerIndex) => {
        addMember(`腹杆 ${i + 1}-${j + 1}-${cornerIndex + 1}`, upper, corner)
      })
    }
  }

  // 4) 支座：4 个角点下弦节点，pinned（三向平动固定、转动自由）。
  const lowerCorners: readonly Point3[] = [
    trussLowerPoint(0, 0),
    trussLowerPoint(TRUSS_N, 0),
    trussLowerPoint(0, TRUSS_N),
    trussLowerPoint(TRUSS_N, TRUSS_N),
  ]
  for (const corner of lowerCorners) {
    ensure(corner, { preset: 'pinned' })
  }

  // 5) 屋面荷载：每个上弦节点一条，直接作用在对应的上弦 joint 上。
  const deadLoads: NodalLoadV7[] = []
  const liveLoads: NodalLoadV7[] = []
  for (let i = 0; i < TRUSS_N; i += 1) {
    for (let j = 0; j < TRUSS_N; j += 1) {
      const joint = ensure(trussUpperPoint(i, j))
      deadLoads.push({
        kind: 'nodal',
        joint,
        components: { fz: TRUSS_DEAD_NODE_LOAD },
      })
      liveLoads.push({
        kind: 'nodal',
        joint,
        components: { fz: TRUSS_LIVE_NODE_LOAD },
      })
    }
  }

  return templateDocument('大跨度网架', {
    nextId: TRUSS_PATTERN_LIVE_ID + 1,
    nextJointId: joints.length + 1,
    joints,
    members,
    frameSections: [TRUSS_SECTION],
    materials: [STEEL_Q355],
    patterns: [
      { id: TRUSS_PATTERN_DEAD_ID, name: '屋面恒载', kind: 'dead', loads: deadLoads },
      { id: TRUSS_PATTERN_LIVE_ID, name: '屋面活载', kind: 'live', loads: liveLoads },
    ],
    loadCases: [
      linearCase('恒载', [{ pattern: '屋面恒载', factor: 1 }]),
      linearCase('活载', [{ pattern: '屋面活载', factor: 1 }]),
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
    ],
  })
}

/**
 * 钢结构门式刚架（P296 验收夹具）：**钢材料 + H 型钢 + 梁上重力线荷载 + 风载**。
 *
 * 与 `portal-frame`（混凝土 + 矩形截面）刻意分开：钢结构设计插件只接受
 * `kind: steel` 与 H/箱形/圆管截面，拿混凝土夹具会让整根构件被跳过——
 * 验收脚本需要一份**能真正跑出压弯/拉弯 D/C** 的钢框架。
 *
 * 尺寸：6 m 跨、4 m 高；柱脚固接（有弯矩，能触发 8.2.5 压弯稳定）；
 * 梁上恒载 15 kN/m、活载 8 kN/m；柱顶水平风载 20 kN。
 * 组合：基本组合（1.2 恒 + 1.4 活）、风组合（1.2 恒 + 1.4 活 + 0.84 风）。
 */
const STEEL_Q355_MATERIAL = materialOf({
  id: 'mat-1',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  E: 206e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
  fy: 355e6,
})

const STEEL_H400_SECTION: FrameSection = iFrameSection(
  'sec-1',
  'H400×300×10×16',
  STEEL_Q355_MATERIAL.id,
  { height: 0.4, flangeWidth: 0.3, webThickness: 0.01, flangeThickness: 0.016 },
)

function steelFrameDocument(): ProjectDocumentV8 {
  return templateDocument('钢结构门式刚架', {
    nextId: 11,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [6, 0, 4] },
      { id: 4, coords: [6, 0, 0], support: { preset: 'fixed' } },
    ],
    members: [
      { id: 3, kind: 'frame', name: '左柱', sectionId: STEEL_H400_SECTION.id, joints: [1, 2] },
      { id: 4, kind: 'frame', name: '横梁', sectionId: STEEL_H400_SECTION.id, joints: [2, 3] },
      { id: 5, kind: 'frame', name: '右柱', sectionId: STEEL_H400_SECTION.id, joints: [3, 4] },
    ],
    frameSections: [STEEL_H400_SECTION],
    materials: [STEEL_Q355_MATERIAL],
    patterns: [
      {
        id: 8,
        name: '梁恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 4, direction: 'gravity', q: 15_000 }],
      },
      {
        id: 9,
        name: '梁活载',
        kind: 'live',
        loads: [{ kind: 'line', member: 4, direction: 'gravity', q: 8_000 }],
      },
      {
        id: 10,
        name: '柱顶风载',
        kind: 'wind',
        loads: [{ kind: 'nodal', joint: 2, components: { fx: 20_000 } }],
      },
    ],
    loadCases: [
      linearCase('恒载', [{ pattern: '梁恒载', factor: 1 }]),
      linearCase('活载', [{ pattern: '梁活载', factor: 1 }]),
      linearCase('风载', [{ pattern: '柱顶风载', factor: 1 }]),
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
      { name: '风组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4, 风载: 0.84 } },
    ],
  })
}

/** 钢结构门式刚架：钢材料 + H 型钢，给钢结构设计插件一条真实验算链路。 */
const STEEL_FRAME: DocumentWorkspaceDefinition = {
  info: {
    id: 'steel-frame',
    name: '钢结构门式刚架',
    description:
      '6 m 跨、4 m 高钢框架：H400×300×10×16 / Q355、柱脚固接；梁恒载 15 kN/m + 活载 8 kN/m、柱顶风载 20 kN；基本组合/风组合。用于钢结构设计（P296）真机验收。',
  },
  buildDocument: steelFrameDocument,
}

/**
 * 混凝土门式刚架（P327 验收夹具）：**混凝土材料 + 矩形截面 + 梁上重力线荷载 + 水平地震**。
 *
 * 与 `steel-frame` 刻意分开：混凝土设计插件只接受 `kind: concrete` 与矩形
 * 截面，拿钢夹具会让整根构件被跳过。几何平面取 **Y–Z**（梁沿 Y、柱沿 Z），
 * 这样梁的强轴（重力）与柱的强轴（水平 Y 作用）都落在矩形截面的 h 方向，
 * 不会因为弱轴弯矩超过强轴 5% 而被「双向受力」跳过。
 *
 * 尺寸：6 m 跨、3 m 高；柱 500×500、梁 300×600，C30 / HRB400；
 * 梁恒载 20 kN/m + 活载 10 kN/m；柱顶水平地震等效荷载 2×20 kN。
 * 组合：基本组合（1.2 恒 + 1.4 活）、地震组合（1.0 恒 + 1.0 地震）。
 */
const CONCRETE_C30_MATERIAL = materialOf({
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  grade: 'C30',
  E: 30e9,
  nu: 0.2,
  density: 2500,
  alphaT: 1e-5,
  fc: 14.3e6,
  ft: 1.43e6,
})

/**
 * 混凝土柱：C30 矩形 500×500（uniform 单 part）。
 *
 * 纵筋（HRB400）在 v8 里是 `rebar` part，而当前校验器只允许 `rebar` 出现在
 * `kind: 'composite'` 且 `composite.type = 'SRC'`（要求 concrete + steel）的截面里；
 * 纯混凝土 + 纵筋还没有可打开的表达（P2 的配筋模板）。所以本算例保持均匀截面，
 * 与 v7 的算例口径逐位一致；SRC 配筋示例见 `src` 工作区之外的 P2 模板。
 */
const CONCRETE_COLUMN_SECTION: FrameSection = rectFrameSection(
  'sec-1',
  '矩形柱 500×500',
  CONCRETE_C30_MATERIAL.id,
  0.5,
  0.5,
)

const CONCRETE_BEAM_SECTION: FrameSection = rectFrameSection(
  'sec-2',
  '矩形梁 300×600',
  CONCRETE_C30_MATERIAL.id,
  0.3,
  0.6,
)

function concreteFrameDocument(): ProjectDocumentV8 {
  return templateDocument('混凝土门式刚架', {
    nextId: 9,
    nextJointId: 5,
    joints: [
      { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
      { id: 2, coords: [0, 0, 3] },
      { id: 3, coords: [0, 6, 0], support: { preset: 'fixed' } },
      { id: 4, coords: [0, 6, 3] },
    ],
    members: [
      { id: 1, kind: 'frame', name: '左柱', sectionId: CONCRETE_COLUMN_SECTION.id, joints: [1, 2] },
      { id: 2, kind: 'frame', name: '右柱', sectionId: CONCRETE_COLUMN_SECTION.id, joints: [3, 4] },
      { id: 3, kind: 'frame', name: '横梁', sectionId: CONCRETE_BEAM_SECTION.id, joints: [2, 4] },
    ],
    frameSections: [CONCRETE_COLUMN_SECTION, CONCRETE_BEAM_SECTION],
    materials: [CONCRETE_C30_MATERIAL],
    patterns: [
      {
        id: 6,
        name: '梁恒载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 3, direction: 'gravity', q: 20_000 }],
      },
      {
        id: 7,
        name: '梁活载',
        kind: 'live',
        loads: [{ kind: 'line', member: 3, direction: 'gravity', q: 10_000 }],
      },
      {
        id: 8,
        name: '水平地震',
        kind: 'seismic',
        loads: [
          { kind: 'nodal', joint: 2, components: { fy: 20_000 } },
          { kind: 'nodal', joint: 4, components: { fy: 20_000 } },
        ],
      },
    ],
    loadCases: [
      linearCase('恒载', [{ pattern: '梁恒载', factor: 1 }]),
      linearCase('活载', [{ pattern: '梁活载', factor: 1 }]),
      linearCase('地震', [{ pattern: '水平地震', factor: 1 }]),
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
      { name: '地震组合', kind: 'linear-add', factors: { 恒载: 1.0, 地震: 1.0 } },
    ],
  })
}

/** 混凝土门式刚架：矩形梁柱 + 混凝土材料，给混凝土设计插件一条真实验算链路。 */
const CONCRETE_FRAME: DocumentWorkspaceDefinition = {
  info: {
    id: 'concrete-frame',
    name: '混凝土门式刚架',
    description:
      '6 m 跨、3 m 高混凝土框架：柱 500×500、梁 300×600，C30 / HRB400、柱脚固接；' +
      '梁恒载 20 kN/m + 活载 10 kN/m、柱顶水平地震等效荷载 2×20 kN；基本组合/地震组合。' +
      '用于混凝土设计（P327）真机验收。',
  },
  buildDocument: concreteFrameDocument,
}

/**
 * 大跨度网架：约 9800 根构件的性能夹具（不是工程算例）。
 *
 * description 里必须把两件事说死，否则后面看演示的人会误读结果：
 *  - 杆件按**刚接框架单元**（`frame` / `frame3d`）建模，不是只受轴力的桁架；
 *  - 只有屋面恒/活载，**不含自重**。
 */
const SPACE_TRUSS: DocumentWorkspaceDefinition = {
  info: {
    id: 'space-truss',
    name: '大跨度网架',
    description:
      '双层正放四角锥网架：35×35 网格、52.5 m × 52.5 m 跨度、网架厚度 2.0 m；' +
      '2521 个节点、约 9800 根构件、4 个角点铰支座；钢管 Φ180×8、仅屋面恒载 1.5 kN/m² + 活载 0.5 kN/m²（不含自重）。' +
      '仅用于前端性能检查，不是工程校核算例；杆件按刚接框架单元（frame / frame3d）建模，不是只受轴力的桁架单元。',
  },
  buildDocument: spaceTrussDocument,
}

/* ─────────────── cfst-column：CFST 圆管混凝土柱（P2 设计验算夹具） ─────────────── */

/**
 * CFST（钢管混凝土）圆管柱算例：**组合截面**的第一份真机夹具。
 *
 * 截面 = Φ400×10 钢管（role: tube）+ 核心混凝土（role: concrete），
 * `composite.type = 'CFST'`，参考材料取混凝土——换算截面以混凝土 E 为基准，
 * 是 CFST 规范验算的常用口径（换参考材料不改 E_ref·A_eq）。
 *
 * 算例：3.6 m 悬臂柱，柱脚固接，柱顶轴力 −800 kN + 水平力 60 kN。
 * 结果用于对拍 v7 的同尺寸"单材料等效截面"，并为 P2 的套箍 / 承载力验算
 * 提供 `composite.parts`（钢管面积、核心混凝土面积）与派生量。
 */
const CFST_STEEL = materialOf({
  id: 'mat-1',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  E: 206e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
  fy: 355e6,
  fu: 470e6,
})

const CFST_CONCRETE = materialOf({
  id: 'mat-2',
  name: 'C40',
  kind: 'concrete',
  grade: 'C40',
  E: 32.5e9,
  nu: 0.2,
  density: 2500,
  alphaT: 1.0e-5,
  fc: 19.1e6,
  ft: 1.71e6,
})

const CFST_SECTION = cfstCircularSection({
  id: 'sec-1',
  name: 'CFST Φ400×10 + C40',
  steelMaterialId: CFST_STEEL.id,
  concreteMaterialId: CFST_CONCRETE.id,
  outerDiameter: 0.4,
  steelThickness: 0.01,
})

/** CFST 柱：3.6 m 高、柱脚固接；柱顶轴力 −800 kN + 水平力 60 kN。 */
const CFST_COLUMN: DocumentWorkspaceDefinition = {
  info: {
    id: 'cfst-column',
    name: 'CFST 圆管混凝土柱',
    description:
      '3.6 m 悬臂 CFST 柱：Φ400×10 钢管（Q355）+ 核心 C40 混凝土（组合截面，' +
      "composite.type='CFST'，参考材料为混凝土）；柱脚固接、柱顶轴力 800 kN + 水平力 60 kN。" +
      '用于组合截面派生量对拍与 P2 设计验算。',
  },
  buildDocument() {
    const members: readonly DocumentMemberV8[] = [
      { id: 1, kind: 'frame', name: 'CFST1', sectionId: CFST_SECTION.id, joints: [1, 2] },
    ]
    return templateDocument('CFST 圆管混凝土柱', {
      nextId: 10,
      nextJointId: 3,
      joints: [
        { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
        { id: 2, coords: [0, 0, 3.6] },
      ],
      members,
      frameSections: [CFST_SECTION],
      materials: [CFST_STEEL, CFST_CONCRETE],
      patterns: [
        {
          id: 8,
          name: '柱顶轴力',
          kind: 'dead',
          loads: [{ kind: 'nodal', joint: 2, components: { fz: -800_000 } }],
        },
        {
          id: 9,
          name: '柱顶风载',
          kind: 'wind',
          loads: [{ kind: 'nodal', joint: 2, components: { fx: 60_000 } }],
        },
      ],
      loadCases: [
        linearCase('恒载', [{ pattern: '柱顶轴力', factor: 1 }]),
        linearCase('风载', [{ pattern: '柱顶风载', factor: 1 }]),
      ],
      loadCombinations: [
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
      ],
    })
  },
}

/* ─────────────── src-frame：SRC 型钢混凝土门式刚架（P2-B 组合截面夹具） ─────────────── */

/**
 * SRC（型钢混凝土）门式刚架：**组合截面的第二份真机夹具**（第一份是 CFST 柱）。
 *
 * 截面 = 600×600 混凝土外包（role: concrete）+ 居中 H400×300×10×16 型钢
 * （role: steel）+ 8Φ25 纵筋层（role: rebar）；`composite.type = 'SRC'`，
 * 参考材料取混凝土——与 CFST 同一口径（换参考材料不改 `E_ref·A_eq`）。
 *
 * 纵筋 8Φ25 按 600×600、保护层（至钢筋中心）35 mm 布置：四角 4 根 +
 * 上下边中 2 根 + 左右边中 2 根，形心与截面中心重合。
 *
 * 模型：6 m 跨、3.6 m 高，两柱脚固接；梁恒载 20 kN/m + 活载 10 kN/m、
 * 柱顶水平风载 2×20 kN，另有 +30 K 均匀升温工况。用于 P2-B 的
 * validate=0 / 派生 / 静力 / 模态 / 自重 / 温度与手算对拍。
 */
const SRC_CONCRETE = materialOf({
  id: 'mat-1',
  name: 'C40',
  kind: 'concrete',
  grade: 'C40',
  E: 32.5e9,
  nu: 0.2,
  density: 2500,
  alphaT: 1e-5,
  fc: 19.1e6,
  ft: 1.71e6,
})

const SRC_STEEL = materialOf({
  id: 'mat-2',
  name: 'Q355',
  kind: 'steel',
  grade: 'Q355',
  E: 206e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
  fy: 355e6,
  fu: 470e6,
})

/** 纵筋用 `rebar` 材料 kind：SRC 的 rebar part 只接受 rebar 材料（校验器口径）。 */
const SRC_REBAR = materialOf({
  id: 'mat-3',
  name: 'HRB400',
  kind: 'rebar',
  grade: 'HRB400',
  E: 200e9,
  nu: 0.3,
  density: 7850,
  alphaT: 1.2e-5,
  fy: 400e6,
})

/** 8Φ25 的截面局部坐标（米；y 横向、z 竖向），保护层至钢筋中心 35 mm。 */
const SRC_REBAR_POSITIONS: readonly (readonly [number, number])[] = [
  [0.265, 0.265],
  [-0.265, 0.265],
  [-0.265, -0.265],
  [0.265, -0.265],
  [0, 0.265],
  [0, -0.265],
  [0.265, 0],
  [-0.265, 0],
]

const SRC_SECTION = srcFrameSection({
  id: 'sec-1',
  name: 'SRC 600×600 + H400×300×10×16 + 8Φ25',
  concreteMaterialId: SRC_CONCRETE.id,
  steelMaterialId: SRC_STEEL.id,
  rebarMaterialId: SRC_REBAR.id,
  width: 0.6,
  height: 0.6,
  steelHeight: 0.4,
  steelFlangeWidth: 0.3,
  steelWebThickness: 0.01,
  steelFlangeThickness: 0.016,
  rebar: { barDiameter: 0.025, positions: SRC_REBAR_POSITIONS },
})

const SRC_FRAME: DocumentWorkspaceDefinition = {
  info: {
    id: 'src-frame',
    name: 'SRC 型钢混凝土门式刚架',
    description:
      '6 m 跨、3.6 m 高 SRC 门式刚架：柱 / 梁均为 600×600 混凝土 + 居中 H400×300×10×16 型钢 + ' +
      '8Φ25 纵筋（组合截面，composite.type=SRC，参考材料 C40）；柱脚固接；' +
      '梁恒载 20 kN/m + 活载 10 kN/m、柱顶风载 2×20 kN、+30 K 均匀升温。' +
      '用于组合截面的静力 / 模态 / 自重 / 温度派生量对拍（P2-B）。',
  },
  buildDocument() {
    const members: readonly DocumentMemberV8[] = [
      { id: 1, kind: 'frame', name: 'C1', sectionId: SRC_SECTION.id, joints: [1, 2] },
      { id: 2, kind: 'frame', name: 'B1', sectionId: SRC_SECTION.id, joints: [2, 3] },
      { id: 3, kind: 'frame', name: 'C2', sectionId: SRC_SECTION.id, joints: [4, 3] },
    ]
    return templateDocument('SRC 型钢混凝土门式刚架', {
      nextId: 12,
      nextJointId: 5,
      joints: [
        { id: 1, coords: [0, 0, 0], support: { preset: 'fixed' } },
        { id: 2, coords: [0, 0, 3.6] },
        { id: 3, coords: [6, 0, 3.6] },
        { id: 4, coords: [6, 0, 0], support: { preset: 'fixed' } },
      ],
      members,
      frameSections: [SRC_SECTION],
      materials: [SRC_CONCRETE, SRC_STEEL, SRC_REBAR],
      patterns: [
        {
          id: 5,
          name: '梁恒载',
          kind: 'dead',
          // 恒载工况同时施加自重：组合截面的质量必须由 Σρ_iA_i 装配，
          // 求解器按等效密度 × 换算面积 × 长度算，正是 P2-B 要验的那条链。
          selfWeightMultiplier: 1,
          loads: [{ kind: 'line', member: 2, direction: 'gravity', q: 20_000 }],
        },
        {
          id: 6,
          name: '梁活载',
          kind: 'live',
          loads: [{ kind: 'line', member: 2, direction: 'gravity', q: 10_000 }],
        },
        {
          id: 7,
          name: '柱顶风载',
          kind: 'wind',
          loads: [
            { kind: 'nodal', joint: 2, components: { fx: 20_000 } },
            { kind: 'nodal', joint: 3, components: { fx: 20_000 } },
          ],
        },
        {
          id: 8,
          name: '均匀升温',
          kind: 'temperature',
          loads: [
            { kind: 'temperature', member: 1, dtUniform: 30 },
            { kind: 'temperature', member: 2, dtUniform: 30 },
            { kind: 'temperature', member: 3, dtUniform: 30 },
          ],
        },
      ],
      loadCases: [
        linearCase('恒载', [{ pattern: '梁恒载', factor: 1 }]),
        linearCase('活载', [{ pattern: '梁活载', factor: 1 }]),
        linearCase('风载', [{ pattern: '柱顶风载', factor: 1 }]),
        linearCase('温度', [{ pattern: '均匀升温', factor: 1 }]),
      ],
      loadCombinations: [
        { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
        { name: '风组合', kind: 'linear-add', factors: { 恒载: 1.0, 风载: 1.0 } },
      ],
    })
  },
}

/**
 * 悬索（P4-A）：4 段悬链线索 + 自重 + 跨中集中力，非线性静力。
 *
 * 内核密度只进集中质量，不会自动产生自重；适配层把 `ρ·A·g` 作为悬链线
 * 的恒定 dead load 施加（见 `#applyCatenaryLoads`）。模型里**只有索单元**，
 * 所以 IR 校验允许 nonlinear-static 带 gravity；混入框架构件会因"非索单元
 * 带密度"被显式拒绝（不静默只加一部分自重）。预张 −0.1% 下的无应力长度
 * `L_s=L0(1+ε0)` 比几何弦长短，自重与张力按该长度口径计算。
 *
 * 预应变 −0.1% 让索一开始就张紧；解析近似：小垂度 `f ≈ wL²/(8H)`（报告里给）。
 */
const CABLE_DEMO: DocumentWorkspaceDefinition = {
  info: {
    id: 'cable-suspension',
    name: '悬索（非线性）',
    description: '10 m 四段索、两端固定、自重 + 跨中 20 kN；非线性静力，预张 −0.1%',
  },
  buildDocument() {
    const span = 10
    const segmentCount = 4
    const segment = span / segmentCount
    const joints = Array.from({ length: segmentCount + 1 }, (_, index) => ({
      id: index + 1,
      coords: [index * segment, 0, 0] as const,
      ...(index === 0 || index === segmentCount ? { support: { preset: 'fixed' as const } } : {}),
    }))
    const members = Array.from({ length: segmentCount }, (_, index) => ({
      id: index + 1,
      kind: 'cable' as const,
      name: `索 ${String(index + 1)}`,
      sectionId: 'sec-1',
      joints: [index + 1, index + 2],
      // 负 = 预张（内核 ε0 的符号；不可与本文件其它地方的正负约定混用）。
      prestrain: -0.001,
    }))
    return templateDocument('悬索（非线性）', {
      nextId: 12,
      nextJointId: segmentCount + 2,
      joints,
      members,
      frameSections: [],
      cableSections: [
        {
          id: 'sec-1',
          name: '主索 φ50',
          family: 'cable',
          materialId: 'mat-2',
          // 面积 m²：φ50 → π·25² ≈ 1963 mm² ≈ 0.0019635 m²。
          area: Math.PI * 0.025 * 0.025,
        },
      ],
      materials: [CABLE_STEEL],
      patterns: [
        // 跨中结点 = 第 3 个结点（index 2 → joint 3）。
        {
          id: PATTERN_DEAD_ID,
          name: '跨中荷载 + 自重',
          kind: 'dead',
          // 非线性静力的自重经样式 selfWeightMultiplier 进入 IR（与线性路径同口径）。
          selfWeightMultiplier: 1,
          loads: [{ kind: 'nodal', joint: 3, components: { fz: -20_000 } }],
        },
      ],
      loadCases: [nonlinearCase('自重 + 跨中荷载', [{ pattern: '跨中荷载 + 自重', factor: 1 }])],
      loadCombinations: [],
    })
  },
}

/* ───────────────────────────── 张弦梁 ───────────────────────────── */

/**
 * 张弦梁（梁-撑-索）示例工作区。
 *
 * 受力体系（不是普通桁架）：
 *  - 上弦梁：两段 `frame`（H 型钢），跨中与竖撑、斜索汇交；左端铰支并约束
 *    绕梁轴（X）的扭转、右端水平滑动（只约束 Y、Z 平动），索的水平分力由
 *    上弦梁轴压自平衡；
 *  - 3D 稳定性：左端扭转约束消除梁-撑-索绕 X 轴的整体刚体转动零模态；
 *    跨中上弦另设面外（Y）侧向约束，给受压竖撑提供侧向支点（只靠两根索作
 *    面外弹性支承时，竖撑约在 40 kN 轴压下就会侧向失稳）；
 *  - 跨中竖撑：`frame` 圆管，承受上弦传来的竖向力并向索传递压力；
 *  - 斜拉索：两根 `cable`，从竖撑下端连到梁两端，预应变 −0.04%（约 100 kN/根）。
 *
 * ## 当前内核的能力边界（必须如实说明）
 *
 * 悬链线索只能在 `nonlinear-static` 上求解；混合了 `frame` / `shell` / 实体的
 * 非线性静力**没有**内核自重装配路径（校验器 `loadcase-gravity-in-nonlinear`
 * 会显式拒绝 `gravity ≠ 0`）。因此本示例不设 `gravity`：上弦梁与竖撑的自重
 * 按等效均布线荷载、两根索的自重按悬链线索线荷载，和恒/活载一样写入
 * `patterns`（见 `自重（等效荷载）`），总竖向荷载与反力仍然逐项平衡，
 * 而不是静默丢掉。
 *
 * 索预应变写在构件上（内核约定负值 = 预张），所有非线性工况都在预张态上求解。
 */
const BEAM_STRING_BEAM_DIMENSIONS = {
  height: 0.4,
  flangeWidth: 0.2,
  webThickness: 0.008,
  flangeThickness: 0.012,
} as const

const BEAM_STRING_STRUT_OUTER = 0.18
const BEAM_STRING_STRUT_THICKNESS = 0.008

const BEAM_STRING_BEAM_SECTION: FrameSection = iFrameSection(
  'sec-1',
  'H400×200×8×12',
  STEEL_Q355_MATERIAL.id,
  BEAM_STRING_BEAM_DIMENSIONS,
)

const BEAM_STRING_STRUT_SECTION: FrameSection = ringFrameSection(
  'sec-2',
  '圆管 φ180×8',
  STEEL_Q355_MATERIAL.id,
  BEAM_STRING_STRUT_OUTER,
  BEAM_STRING_STRUT_THICKNESS,
)

const BEAM_STRING_CABLE_SECTION = {
  id: 'sec-3',
  name: '斜拉索 φ40',
  family: 'cable' as const,
  materialId: CABLE_STEEL.id,
  area: Math.PI * 0.02 * 0.02,
}

function beamStringDocument(): ProjectDocumentV8 {
  const span = 10
  const strutDepth = 1.2
  const halfSpan = span / 2
  const beamZ = strutDepth
  const cablePrestrain = -0.0004
  const deadLineLoad = 8_000
  const liveLineLoad = 6_000

  // 自重等效荷载：全部从材料密度与截面尺寸推导，口径与求解器一致（N/m³ = kN/m³ × 1000）。
  const steelWeightPerVolume = STEEL_Q355_MATERIAL.elastic.density * 1000
  const beamArea =
    2 *
      BEAM_STRING_BEAM_DIMENSIONS.flangeWidth *
      BEAM_STRING_BEAM_DIMENSIONS.flangeThickness +
    (BEAM_STRING_BEAM_DIMENSIONS.height - 2 * BEAM_STRING_BEAM_DIMENSIONS.flangeThickness) *
      BEAM_STRING_BEAM_DIMENSIONS.webThickness
  const strutInner = BEAM_STRING_STRUT_OUTER - 2 * BEAM_STRING_STRUT_THICKNESS
  const strutArea =
    (Math.PI / 4) * (BEAM_STRING_STRUT_OUTER ** 2 - strutInner ** 2)
  const beamSelfWeightPerLength = steelWeightPerVolume * beamArea
  const strutSelfWeightPerLength = steelWeightPerVolume * strutArea
  const cableSelfWeightPerLength =
    CABLE_STEEL.elastic.density * 1000 * BEAM_STRING_CABLE_SECTION.area

  return templateDocument('张弦梁（梁-撑-索）', {
    nextId: 20,
    nextJointId: 5,
    joints: [
      // 左端铰支（约束 uX/uY/uZ）并约束绕梁轴（X）的扭转。3D 模型两端都只
      // 约束平动时，整个梁-撑-索体系可绕 X 轴作刚体转动；这个零模态会让切线
      // 刚度奇异，LDLᵀ 的零主元因舍入变成负数，会被误判为"越过极限点/跳支"。
      { id: 1, coords: [0, 0, beamZ], support: { preset: 'custom', fixed: 0b1111 } },
      // 右端水平滑动（uX 自由、uY/uZ 约束）：避免把索的水平推力直接传给支座，
      // 使上弦梁承担轴压，呈现真正的"梁-撑-索"受力体系。
      { id: 2, coords: [span, 0, beamZ], support: { preset: 'custom', fixed: 0b110 } },
      // 跨中上弦面外（Y）侧向约束。受压竖撑的面外支承只有两根索（横向刚度
      // 2T/L_cable）；没有这道侧向支点，竖撑轴压约 40 kN 就会面外侧向失稳，
      // 这是真实失稳，不是"载荷超过极限点"的载荷控制跳支。
      { id: 3, coords: [halfSpan, 0, beamZ], support: { preset: 'custom', fixed: 0b010 } },
      { id: 4, coords: [halfSpan, 0, beamZ - strutDepth] },
    ],
    members: [
      {
        id: 1,
        kind: 'frame',
        name: '上弦梁左段',
        sectionId: BEAM_STRING_BEAM_SECTION.id,
        joints: [1, 3],
      },
      {
        id: 2,
        kind: 'frame',
        name: '上弦梁右段',
        sectionId: BEAM_STRING_BEAM_SECTION.id,
        joints: [3, 2],
      },
      {
        id: 3,
        kind: 'frame',
        name: '跨中竖撑',
        sectionId: BEAM_STRING_STRUT_SECTION.id,
        joints: [3, 4],
      },
      {
        id: 4,
        kind: 'cable',
        name: '左斜拉索',
        sectionId: BEAM_STRING_CABLE_SECTION.id,
        joints: [1, 4],
        prestrain: cablePrestrain,
      },
      {
        id: 5,
        kind: 'cable',
        name: '右斜拉索',
        sectionId: BEAM_STRING_CABLE_SECTION.id,
        joints: [4, 2],
        prestrain: cablePrestrain,
      },
    ],
    frameSections: [BEAM_STRING_BEAM_SECTION, BEAM_STRING_STRUT_SECTION],
    cableSections: [BEAM_STRING_CABLE_SECTION],
    materials: [STEEL_Q355_MATERIAL, CABLE_STEEL],
    patterns: [
      {
        id: 10,
        name: '上弦恒载',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'gravity', q: deadLineLoad },
          { kind: 'line', member: 2, direction: 'gravity', q: deadLineLoad },
        ],
      },
      {
        id: 11,
        name: '上弦活载',
        kind: 'live',
        loads: [
          { kind: 'line', member: 1, direction: 'gravity', q: liveLineLoad },
          { kind: 'line', member: 2, direction: 'gravity', q: liveLineLoad },
        ],
      },
      {
        // 非线性梁-撑-索混合模型没有内核 gravity 装配路径：把全部自重显式折算成
        // 沿杆长的线荷载；索的线荷载由求解器按悬链线分布荷载施加。
        id: 12,
        name: '自重（等效荷载）',
        kind: 'dead',
        loads: [
          { kind: 'line', member: 1, direction: 'gravity', q: beamSelfWeightPerLength },
          { kind: 'line', member: 2, direction: 'gravity', q: beamSelfWeightPerLength },
          { kind: 'line', member: 3, direction: 'gravity', q: strutSelfWeightPerLength },
          { kind: 'line', member: 4, direction: 'gravity', q: cableSelfWeightPerLength },
          { kind: 'line', member: 5, direction: 'gravity', q: cableSelfWeightPerLength },
        ],
      },
    ],
    loadCases: [
      nonlinearCase('预应力 + 自重', [{ pattern: '自重（等效荷载）', factor: 1 }]),
      nonlinearCase('预应力 + 恒载', [
        { pattern: '自重（等效荷载）', factor: 1 },
        { pattern: '上弦恒载', factor: 1 },
      ]),
      nonlinearCase('预应力 + 恒载 + 活载', [
        { pattern: '自重（等效荷载）', factor: 1 },
        { pattern: '上弦恒载', factor: 1 },
        { pattern: '上弦活载', factor: 1 },
      ]),
    ],
    loadCombinations: [],
  })
}

const BEAM_STRING: DocumentWorkspaceDefinition = {
  info: {
    id: 'beam-string',
    name: '张弦梁（梁-撑-索）',
    description:
      '10 m 跨张弦梁：上弦 H400×200×8×12（Q355）两段梁 + 跨中圆管 φ180×8 竖撑 + ' +
      '两根 φ40 斜拉索（索钢 1670，预应变 −0.04%）；左端铰支并约束绕梁轴扭转、' +
      '跨中上弦面外侧向约束、右端水平滑动，竖向恒/活载工况。' +
      '索要求 nonlinear-static；当前梁-撑-索混合模型的非线性自重没有内核 gravity 装配路径，' +
      '故自重按等效线荷载显式计入（索按悬链线分布荷载，不静默丢弃），索预张在所有工况生效。',
  },
  buildDocument: beamStringDocument,
}

const DEFINITIONS: readonly DemoWorkspaceDefinition[] = [
  PORTAL_FRAME,
  CABLE_DEMO,
  CANTILEVER,
  PLATE,
  SOLID_BLOCK,
  TWO_STORY_STAGED,
  SPACE_TRUSS,
  STEEL_FRAME,
  CONCRETE_FRAME,
  CFST_COLUMN,
  SRC_FRAME,
  BEAM_STRING,
]

/** 全部工作区描述。 */
export function listWorkspaces(): readonly WorkspaceInfo[] {
  return DEFINITIONS.map((d) => d.info)
}

/**
 * 一个工作区装配出来的全部东西。
 *
 * 关键是 `document`：求解链路走 `ctx.structAnalysis.open(document)`，
 * 而**不是**先派生一份 IR 再交给求解器。IR 只是显式数据（界面要节点/自由度），
 * 不是求解入口——否则界面拿到的 IR 与工作台自己派生的那份会各走各的。
 */
export interface WorkspaceModel {
  readonly info: WorkspaceInfo
  /**
   * 可以交给工作台打开的 **v8 文档**（joints 一等实体）。
   *
   * 编辑、求解、会话撤销与 `/api/state.projectDocument` 用同一份；装配不再
   * 经过任何 v6 投影，也不再额外暴露一个 `StructModelStore` 句柄。
   */
  readonly document: ProjectDocumentV8
  readonly derived: DerivationResult
  /** 供界面显示用的 IR（`derived.model` 本身）。 */
  readonly analysis: AnalysisModel
}

/**
 * 按 id 装配一个工作区。
 *
 * **装配不做版本门**：所有模板都直接 `buildDocument()` 产出 **v7**（joints 一等
 * 实体），`StructModelStore.from` 只是严格打开 / 派生入口；{@link loadProjectDocument}
 * 那道版本门留给磁盘上的 v4 / v5 / v6 文件，装配路径不再把 v7 喂给它。
 *
 * `document` 字段就是仓库内部的 v8 文档；编辑端点 / 求解 / 会话撤销 / 显示
 * 路径读同一份，不再为任何消费者做 v6 投影。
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

  const source = definition.buildDocument(sections)

  // `from` 是严格打开入口（与工作台内部同一套校验），显示用的 IR 也从这份文档派生，
  // 保证"界面看到的节点"与"工作台要算的文档"是同一份。
  const store = StructModelStore.from(source)
  const derived = store.derive()

  return {
    info: definition.info,
    document: store.documentV8(),
    derived,
    analysis: derived.model,
  }
}
