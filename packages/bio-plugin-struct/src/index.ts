import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { defineConfig } from '@building-in-one/bio-core'
import type { DraftDocument } from '@building-in-one/bio-draft'
import type {
  FrameSection,
  SolidSection,
  CableSection,
  StructMaterial,
  SurfaceSection,
} from '@building-in-one/bio-struct-analysis'
import { extractMembers } from '@building-in-one/bio-struct-from-draft'
import type { ExtractionResult } from '@building-in-one/bio-struct-from-draft'
import { parseSection } from '@building-in-one/bio-struct-model'

/**
 * 结构专业的**图纸提取**插件。
 *
 * 本插件的职责只有一件：把 Draft 图元按规则转成构件定义
 * （`extract()` 负责构件，配置负责它引用的截面/材料）。
 * **派生与求解都不属于它**：派生归 `@building-in-one/bio-struct-model` 的
 * `StructModelStore`（纯函数 `(doc) => IR`），求解归
 * `@building-in-one/bio-plugin-struct-workbench` 的 `ctx.structAnalysis`
 * （ADR-0017 §一§四§十）。
 *
 * 包名 `bio-plugin-struct` 是**历史遗留**：ADR-0017 §四 曾计划把它更名为
 * `bio-plugin-struct-multistory`，但实际演进中"多高层特化能力"（`storey`
 * 分组种类 + 层指标）由新建的同名插件承担，旧插件真正独有的是图纸提取。
 * 改名的连带成本与收益不成比例，因此名字保留、职责按本文件说明收窄。
 *
 * 按 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md) §七，
 * **提取规则属于专业**：平台只给"遍历图纸、按图层查询"的机制，
 * "梁图层上的线是梁"是结构专业的判断。
 *
 * 按 ADR-0059（v8 材料对象 + 截面 parts），配置里的截面在加载时解析成
 * `FrameSection`（part 几何存**米**，材料引用 `mat-N`），材料解析成
 * `StructMaterial`（`E` 存 kPa、`density` 存 kN/m³）。提取出的构件只带
 * **字符串 `sectionId`** 引用；v8 的构件没有 `materialId`——材料由截面的
 * parts 承载。配置仍然是"毫米记号"，但那是**输入格式**，换算一次发生在
 * {@link sectionDefinition} 里。
 *
 * 它通过 `recommends: ['bio-cad']` **软依赖** CAD 基础插件：
 * 装了就能从图纸提取构件，没装也能手工建模（ADR-0011 §四）。
 */
export const STRUCT_CONFIG = defineConfig({
  label: '结构提取',
  description: '从图纸提取梁柱的规则。这些是结构专业的判断，平台不知道。',
  fields: {
    beamSection: {
      kind: 'string',
      label: '梁截面',
      default: '300x600',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
      description: '格式「宽x高」，单位毫米；加载时转成 FrameSectionDef（米）',
    },
    columnSection: {
      kind: 'string',
      label: '柱截面',
      default: '400x400',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
      description: '格式「宽x高」，单位毫米；加载时转成 FrameSectionDef（米）',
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
const MATERIAL_ID = 'mat-1'
const BEAM_SECTION_ID = 'sec-1'
const COLUMN_SECTION_ID = 'sec-2'
const FIRST_MEMBER_ID = 4

/**
 * 插件文档里的定义集合（与构件一起组成 `StructModel` / `ProjectDocument`）。
 *
 * 截面分**框架截面**与**面截面**两个独立集合（ADR-0045）：本插件只从图纸提取
 * 梁 / 柱，因此生成的都是框架截面；面截面留空，由调用方按需补。
 */
export interface StructDefinitions {
  /** v8 框架截面（`parts` 里引用材料；构件只引用截面）。 */
  readonly frameSections: readonly FrameSection[]
  readonly surfaceSections: readonly SurfaceSection[]
  /** v8 体块截面（只有材料引用；本插件从图纸提取梁柱，不生成体块）。 */
  readonly solidSections: readonly SolidSection[]
  /** v8 索截面（材料 + 面积；P4-A，本插件不生成索）。 */
  readonly cableSections: readonly CableSection[]
  readonly materials: readonly StructMaterial[]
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

/**
 * `ctx.struct` 的服务面。
 *
 * **只有提取**。派生与求解不在本服务上（ADR-0017 §一§四§十）：
 * 前者用 `@building-in-one/bio-struct-model` 的 `StructModelStore.derive()`，
 * 后者用 `@building-in-one/bio-plugin-struct-workbench` 的 `ctx.structAnalysis`。
 */
export interface StructService {
  /** 从图纸提取构件（行内规则来自本插件配置）。 */
  extract(document: DraftDocument, options?: ExtractOptions): ExtractionResult
  /** 本插件为配置生成的截面/材料定义；调用方用它与提取出的构件组成文档。 */
  readonly definitions: StructDefinitions
  /** 当前生效的提取规则（供界面展示与调试）。 */
  readonly rules: {
    readonly beamSection: string
    readonly columnSection: string
    readonly beamSectionId: string
    readonly columnSectionId: string
    readonly materialId: string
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
 * 把配置里的"毫米记号"（如 `300x600`）转成 `FrameSectionDef`。
 *
 * 文档层一律 SI（米）：换算只在这里发生一次。若把 mm 写进文档，
 * 一处定义会让二十根梁的刚度差 1000 倍，而且不会有任何报错。
 */
function sectionDefinition(id: string, label: string, notation: string): FrameSection {
  const { b, h } = parseSection(notation)
  return {
    id,
    name: `${label} ${notation.replace(/[xX×]/g, '×')}`,
    family: 'frame',
    kind: 'uniform',
    // v8：几何即 part；材料在 part 里（构件不再有 materialId）。
    parts: [
      { id: 'part-1', role: 'concrete', materialId: MATERIAL_ID, shape: 'rect', width: b, height: h },
    ],
  }
}

export default class StructPlugin extends Service implements StructService {
  static inject = ['bio']
  /** 软依赖：有 CAD 就能从图纸提取，没装也能手工建模。 */
  static readonly recommends = ['bio-plugin-cad']
  static Config = STRUCT_CONFIG

  readonly definitions: StructDefinitions
  readonly rules: StructService['rules']
  private readonly includeGridAsBeams: boolean

  constructor(ctx: Context, config: StructPluginConfig = {}) {
    super(ctx, 'struct')

    const beamSection = config.beamSection ?? '300x600'
    const columnSection = config.columnSection ?? '400x400'
    const materialName = config.material ?? 'C30'
    const modulus = ELASTIC_MODULUS[materialName]
    if (modulus === undefined) {
      // 猜一个 E 会给出看起来正常、实际完全错误的位移——必须显式失败
      throw new Error(`材料 ${materialName} 没有弹性模量 E，拒绝猜测。请补进材料表。`)
    }

    this.definitions = {
      frameSections: [
        sectionDefinition(BEAM_SECTION_ID, '梁', beamSection),
        sectionDefinition(COLUMN_SECTION_ID, '柱', columnSection),
      ],
      surfaceSections: [],
      solidSections: [],
      cableSections: [],
      materials: [
        // 材料定义只存物理属性；强度归规范验算插件（ADR-0018）。
        // v8 单位：E 存 kPa、density 存 kN/m³（插件配置按 Pa 书写，这里换算一次）。
        {
          id: MATERIAL_ID,
          name: materialName,
          kind: 'concrete',
          elastic: { E: modulus / 1000, nu: 0.2, density: 24.5 },
        },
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
        },
        columns: {
          layer: /柱/,
          baseZ: this.rules.columnBaseZ,
          height: this.rules.columnHeight,
          sectionId: this.rules.columnSectionId,
        },
      },
      { firstId },
    )
  }
}
