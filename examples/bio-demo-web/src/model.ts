import type {
  AnalysisModel,
  DocumentLoadCase,
  LoadPattern,
  MaterialDef,
  NodalLoad,
  ProjectDocument,
  SectionDef,
  Support,
} from '@zhuoju36/bio-struct-analysis'
import { StructModelStore, parseSection } from '@zhuoju36/bio-struct-model'
import type { DerivationResult, StructMember, StructModel } from '@zhuoju36/bio-struct-model'

import { LEGACY_CANTILEVER_V1, loadProjectDocument } from './document.ts'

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

/** 以旧版（v1）原始文档为输入的工作区：加载时必须走升级路径。 */
export interface LegacyWorkspaceDefinition {
  readonly info: WorkspaceInfo
  /** formatVersion=1 的原始文档；由 {@link loadProjectDocument} 升级。 */
  readonly legacyDocument: unknown
}

/** 一个演示工作区的定义：新建（v2 模板）或打开旧版（v1 原始文档）。 */
export type DemoWorkspaceDefinition = TemplateWorkspaceDefinition | LegacyWorkspaceDefinition

/** 材料定义固定 id：与构件 id（1–4）错开，文档用单一计数器发号。 */
const MATERIAL_ID = 5

/** 截面定义 id 从这里开始；每个工作区独立编号（最多 2 个截面 → 6/7）。 */
const FIRST_SECTION_ID = 6

/** 支座 / 荷载样式 / 工况 / 组合的固定 id：接在截面 id（≤7）之后。 */
const SUPPORT_LEFT_ID = 8
const SUPPORT_RIGHT_ID = 9
const PATTERN_DEAD_ID = 10
const PATTERN_WIND_ID = 11
const CASE_DEAD_ID = 12
const CASE_WIND_ID = 13
const COMBINATION_ID = 14

/** 演示工作区的混凝土材料：只给物理属性（强度归规范验算插件）。 */
const CONCRETE_C30: MaterialDef = {
  id: MATERIAL_ID,
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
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
 * **一个物理结点只能声明一次**，所以演示也按"一结点一条"来写。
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

/** 工况 = 对样式的加权引用；`factor` 缺省 1（演示里显式写出来更清楚）。 */
function patternCase(
  id: number,
  name: string,
  patterns: DocumentLoadCase['patterns'],
): DocumentLoadCase {
  return { id, name, patterns }
}

/** 门式刚架：跨中受竖向恒载，柱顶受水平风载。 */
const PORTAL_FRAME: TemplateWorkspaceDefinition = {
  info: {
    id: 'portal-frame',
    name: '门式刚架',
    description: '6 m 跨、4 m 高；梁分两段以产生跨中结点',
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
        // 跨中结点 = B1 的 j 端；60 kN 竖向向下。
        nodalPattern(PATTERN_DEAD_ID, '恒载样式', 'dead', 2, 'j', { fz: -60_000 }),
        // 左柱顶 = C1 的 j 端；30 kN 水平向 +X。
        nodalPattern(PATTERN_WIND_ID, '风载样式', 'wind', 1, 'j', { fx: 30_000 }),
      ],
      loadCases: [
        patternCase(CASE_DEAD_ID, '恒载', [{ patternId: PATTERN_DEAD_ID, factor: 1 }]),
        patternCase(CASE_WIND_ID, '风载', [{ patternId: PATTERN_WIND_ID, factor: 1 }]),
      ],
      loadCombinations: [
        {
          id: COMBINATION_ID,
          name: '基本组合',
          kind: 'fundamental',
          factors: [
            { caseId: CASE_DEAD_ID, factor: 1.2 },
            { caseId: CASE_WIND_ID, factor: 1.4 },
          ],
        },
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
      loadCases: [patternCase(CASE_DEAD_ID, '端部荷载', [{ patternId: PATTERN_DEAD_ID, factor: 1 }])],
      loadCombinations: [],
    }
  },
}

/**
 * 旧版文档工作区：与 `cantilever` 同几何，但输入是 **formatVersion=1** 的原始文档。
 *
 * 留在列表里的意义是把"v1 文档怎么被升级"变成可点开的演示事实：
 * 打开/求解都要经过版本门，响应里带 `migratedFrom: 1`。
 */
const LEGACY_CANTILEVER: LegacyWorkspaceDefinition = {
  info: {
    id: 'cantilever-v1',
    name: '悬臂梁（v1 旧版）',
    description: '格式版本 1 的旧文档：读取时自动升级为 v2，结果与 v2 悬臂梁一致',
  },
  legacyDocument: LEGACY_CANTILEVER_V1,
}

const DEFINITIONS: readonly DemoWorkspaceDefinition[] = [
  PORTAL_FRAME,
  CANTILEVER,
  LEGACY_CANTILEVER,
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
  /** 可以交给工作台打开的 v2 文档。 */
  readonly document: ProjectDocument
  /**
   * 来源版本：出现即"这份文档由 v1 升级而来"。
   *
   * 不能省——界面要如实标注"已升级"，否则用户以为打开的就是原文件
   * （ADR-0020 §五：迁移不装作兼容，也不静默发生）。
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
 * **所有文档都过版本门**：v2 模板生成的文档与 v1 旧文档走同一个
 * {@link loadProjectDocument}——"按 `formatVersion` 选直接打开还是升级"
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
    'legacyDocument' in definition
      ? loadProjectDocument(definition.legacyDocument)
      : // 新建工作区也走同一加载器：模板装配出的文档先规范化成 v2，再按版本门直接打开。
        loadProjectDocument(new StructModelStore(definition.build(sections)).snapshot())

  // `from` 是严格打开入口（与工作台内部同一套校验），显示用的 IR 也从这份文档派生，
  // 保证"界面看到的结点"与"工作台要算的文档"是同一份。
  const store = StructModelStore.from(loaded.document)
  const derived = store.derive()

  return {
    info: definition.info,
    document: loaded.document,
    ...(loaded.migratedFrom === undefined ? {} : { migratedFrom: loaded.migratedFrom }),
    store,
    derived,
    analysis: derived.model,
  }
}
