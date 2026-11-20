import { Service } from '@zhuoju36/bio-sdk'
import type { Context } from '@zhuoju36/bio-sdk'
import { defineConfig } from '@zhuoju36/bio-core'
import type { DraftDocument } from '@zhuoju36/bio-draft'
import type {
  AnalysisModel,
  MaterialDef,
  SectionDef,
  SolveResult,
} from '@zhuoju36/bio-struct-analysis'
import { extractMembers } from '@zhuoju36/bio-struct-from-draft'
import type { ExtractionResult } from '@zhuoju36/bio-struct-from-draft'
import type { StructModel } from '@zhuoju36/bio-struct-model'
import { DEFAULT_RULES, StructModelStore, parseSection } from '@zhuoju36/bio-struct-model'
import { FemrsSolver, createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

/**
 * 结构专业插件。
 *
 * 按 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md) §七，
 * **提取规则属于专业**：平台只给"遍历图纸、按图层查询"的机制，
 * "梁图层上的线是梁"是结构专业的判断。
 *
 * 按 [ADR-0017](../../../docs/adr/0017-struct-core-and-specializations.md) §六，
 * 配置里的截面**不再以 `'300x600'` 字面量塞进构件**：插件在加载时把它解析成
 * `SectionDef`（`params` 存**米**），材料解析成 `MaterialDef`，
 * 提取出的构件只带 `sectionId` / `materialId` 引用。配置仍然是"毫米记号"，
 * 但那是**输入格式**，换算一次发生在 {@link sectionDefinition} 里。
 *
 * 它通过 `recommends: ['bio-cad']` **软依赖** CAD 基础插件：
 * 装了就能从图纸提取构件，没装也能手工建模（ADR-0011 §四）。
 */
export const STRUCT_CONFIG = defineConfig({
  label: '结构提取',
  description: '从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。',
  fields: {
    femrsModule: {
      kind: 'string',
      label: '求解内核（wasm 路径）',
      default: '',
      description: 'femrs 的 femrs.js 路径；留空则读环境变量 FEMRS_MODULE',
    },
    beamSection: {
      kind: 'string',
      label: '梁截面',
      default: '300x600',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
      description: '格式「宽x高」，单位毫米；加载时转成 SectionDef（米）',
    },
    columnSection: {
      kind: 'string',
      label: '柱截面',
      default: '400x400',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
      description: '格式「宽x高」，单位毫米；加载时转成 SectionDef（米）',
    },
    beamZ: { kind: 'number', label: '梁标高（m）', default: 4, min: 0, max: 20, step: 0.5, volatile: true },
    columnBaseZ: { kind: 'number', label: '柱底标高（m）', default: 0, min: -10, max: 10, step: 0.5 },
    columnHeight: { kind: 'number', label: '柱高（m）', default: 4, min: 1, max: 30, step: 0.5 },
    material: { kind: 'select', label: '材料', default: 'C30', values: ['C30', 'C35', 'C40', 'C45'] },
    includeGridAsBeams: {
      kind: 'boolean',
      label: '把轴网也算作梁',
      default: false,
      volatile: true,
      description: '打开后轴网图层上的线也会变成梁构件',
    },
  },
})

/**
 * 插件生成的截面/材料**固定 id**。
 *
 * 固定而不是每次分配，是为了让"提取结果 + 定义"组成文档时引用可预期：
 * 同一份配置永远得到同一组 id，存盘后再打开不会因为重新发号而变引用。
 * 构件 id 从 {@link FIRST_MEMBER_ID} 开始，避免与定义撞号。
 */
const MATERIAL_ID = 1
const BEAM_SECTION_ID = 2
const COLUMN_SECTION_ID = 3
const FIRST_MEMBER_ID = 4

/** 插件文档里的定义集合（与构件一起组成 `StructModel` / `ProjectDocument`）。 */
export interface StructDefinitions {
  readonly sections: readonly SectionDef[]
  readonly materials: readonly MaterialDef[]
}

/** `extract()` 的可选参数。 */
export interface ExtractOptions {
  /**
   * 第一个构件 id。
   *
   * 插件生成的定义占 1–3，所以必须 ≥ 4。调用方把提取结果并进已有文档时，
   * 用文档的 `nextId` 续号（`extract(doc, { firstId: store.snapshot().nextId })`），
   * 避免二次提取在同一文档里重复发号。
   */
  readonly firstId?: number
}

/** `ctx.struct` 的服务面。 */
export interface StructService {
  /** 从图纸提取构件（行内规则来自本插件配置）。 */
  extract(document: DraftDocument, options?: ExtractOptions): ExtractionResult
  /**
   * 派生分析模型（模型**完全没给定义**时，用本插件生成的截面/材料补上）。
   *
   * @deprecated 派生属于模型仓库/工作台，不属于某个专业插件
   * （ADR-0017 §一§四：派生是纯函数 `(doc) => IR`，特化插件不参与）。
   * 请改用 `@zhuoju36/bio-struct-model` 的 `StructModelStore.derive()`，
   * 或 `@zhuoju36/bio-plugin-struct-workbench` 的 `ctx.structAnalysis`（它会把
   * 检查 → 派生 → 选求解器 → 求解 → 缓存串起来）。
   * 本方法只为兼容旧调用方保留，**不要新增调用**；删除它属于 T7c（旧插件退场）。
   */
  derive(model: StructModel): ReturnType<StructModelStore['derive']>
  /**
   * 求解。
   *
   * @deprecated 求解器已改为注册表 + 编排，不再由专业插件直接持有内核
   * （ADR-0017 §十）。请打开文档后走 `@zhuoju36/bio-plugin-struct-workbench`
   * 的 `ctx.structAnalysis.open(document)` → `run()`：
   * 结果按 `inputHash` 绑定输入、过期即失效，这些语义本方法都没有。
   * 本方法只为兼容旧调用方保留，**不要新增调用**；删除它属于 T7c（旧插件退场）。
   */
  solve(model: AnalysisModel): Promise<SolveResult>
  /** 本插件为配置生成的截面/材料定义；调用方用它与提取出的构件组成文档。 */
  readonly definitions: StructDefinitions
  /** 当前生效的提取规则（供界面展示与调试）。 */
  readonly rules: {
    readonly beamSection: string
    readonly columnSection: string
    readonly beamSectionId: number
    readonly columnSectionId: number
    readonly materialId: number
    readonly beamZ: number
    readonly columnBaseZ: number
    readonly columnHeight: number
    readonly material: string
  }
}

declare module 'cordis' {
  interface Context {
    struct: StructService
  }
}

interface StructPluginConfig {
  readonly femrsModule?: string
  readonly beamSection?: string
  readonly columnSection?: string
  readonly beamZ?: number
  readonly columnBaseZ?: number
  readonly columnHeight?: number
  readonly material?: string
  readonly includeGridAsBeams?: boolean
}

/** 各材料牌号的弹性模量（Pa）。**绝不猜**：表里没有就报错。 */
const ELASTIC_MODULUS: Readonly<Record<string, number>> = {
  C30: 3.0e10,
  C35: 3.15e10,
  C40: 3.25e10,
  C45: 3.35e10,
}

/**
 * 把配置里的"毫米记号"（如 `300x600`）转成 `SectionDef`。
 *
 * 文档层一律 SI（米）：换算只在这里发生一次。若把 mm 写进文档，
 * 一处定义会让二十根梁的刚度差 1000 倍，而且不会有任何报错。
 */
function sectionDefinition(id: number, label: string, notation: string): SectionDef {
  const { b, h } = parseSection(notation)
  return {
    id,
    name: `${label} ${notation.replace(/[xX×]/g, '×')}`,
    shape: 'rect',
    params: { b, h },
  }
}

export default class StructPlugin extends Service implements StructService {
  static inject = ['bio']
  /** 软依赖：有 CAD 就能从图纸提取，没装也能手工建模。 */
  static readonly recommends = ['bio-plugin-cad']
  static Config = STRUCT_CONFIG

  private readonly solver: FemrsSolver
  readonly definitions: StructDefinitions
  readonly rules: StructService['rules']
  private readonly includeGridAsBeams: boolean

  constructor(ctx: Context, config: StructPluginConfig = {}) {
    super(ctx, 'struct')

    // 用 || 而不是 ??：schema 的默认值是空串，
    // 空串必须视为「未设置」才能回退到环境变量
    const modulePath = config.femrsModule || process.env['FEMRS_MODULE']
    if (!modulePath) {
      throw new Error(
        '缺少 femrs 的 wasm 路径：请在设置里填「求解内核」，或设置 FEMRS_MODULE',
      )
    }
    this.solver = new FemrsSolver({
      load: createNodeLoader({ modulePath }),
      standards: ['GB50009-2012', 'GB50010-2010'],
    })

    const beamSection = config.beamSection ?? '300x600'
    const columnSection = config.columnSection ?? '400x400'
    const materialName = config.material ?? 'C30'
    const modulus = ELASTIC_MODULUS[materialName]
    if (modulus === undefined) {
      // 猜一个 E 会给出看起来正常、实际完全错误的位移——必须显式失败
      throw new Error(`材料 ${materialName} 没有弹性模量 E，拒绝猜测。请补进材料表。`)
    }

    this.definitions = {
      sections: [
        sectionDefinition(BEAM_SECTION_ID, '梁', beamSection),
        sectionDefinition(COLUMN_SECTION_ID, '柱', columnSection),
      ],
      materials: [
        // 材料定义只存物理属性；强度归规范验算插件（ADR-0018）。
        { id: MATERIAL_ID, name: materialName, kind: 'concrete', E: modulus },
      ],
    }

    this.rules = {
      beamSection,
      columnSection,
      beamSectionId: BEAM_SECTION_ID,
      columnSectionId: COLUMN_SECTION_ID,
      materialId: MATERIAL_ID,
      beamZ: config.beamZ ?? 4,
      columnBaseZ: config.columnBaseZ ?? 0,
      columnHeight: config.columnHeight ?? 4,
      material: materialName,
    }
    this.includeGridAsBeams = config.includeGridAsBeams ?? false
  }

  extract(document: DraftDocument, options: ExtractOptions = {}): ExtractionResult {
    const firstId = options.firstId ?? FIRST_MEMBER_ID
    if (!Number.isInteger(firstId) || firstId < FIRST_MEMBER_ID) {
      throw new Error(
        `提取起始构件 id 必须是 ≥ ${FIRST_MEMBER_ID} 的整数（1–${FIRST_MEMBER_ID - 1} 留给插件生成的` +
          `截面/材料定义），实际 ${String(firstId)}。`,
      )
    }
    return extractMembers(
      document,
      {
        beams: {
          layer: this.includeGridAsBeams ? /梁|轴网/ : /梁/,
          z: this.rules.beamZ,
          sectionId: this.rules.beamSectionId,
          materialId: this.rules.materialId,
        },
        columns: {
          layer: /柱/,
          baseZ: this.rules.columnBaseZ,
          height: this.rules.columnHeight,
          sectionId: this.rules.columnSectionId,
          materialId: this.rules.materialId,
        },
      },
      { firstId },
    )
  }

  /** @deprecated 见 {@link StructService.derive}：改用 `StructModelStore.derive()` 或 workbench。 */
  derive(model: StructModel): ReturnType<StructModelStore['derive']> {
    // 提取结果只带引用；调用方**完全没给定义**时才用本插件根据配置生成的那份。
    // 只给一边时不得把"调用方截面 + 插件材料"拼在一起——那会产生一份谁也没配置过的
    // 混合文档，引用看似成立、物理参数却来自另一套定义。缺的一边留空，让派生显式报错。
    const providedDefinitions = model.sections !== undefined || model.materials !== undefined
    const sections = providedDefinitions ? (model.sections ?? []) : this.definitions.sections
    const materials = providedDefinitions ? (model.materials ?? []) : this.definitions.materials
    const store = new StructModelStore({ ...model, sections, materials }, DEFAULT_RULES)
    return store.derive()
  }

  /**
   * @deprecated 见 {@link StructService.solve}：改用
   * `@zhuoju36/bio-plugin-struct-workbench` 的 `ctx.structAnalysis.open()` → `run()`。
   */
  solve(model: AnalysisModel): Promise<SolveResult> {
    return this.solver.solve(model)
  }
}
