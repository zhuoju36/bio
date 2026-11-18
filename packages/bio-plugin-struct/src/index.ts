import { Service } from '@zhuoju36/bio-sdk'
import type { Context } from '@zhuoju36/bio-sdk'
import { defineConfig } from '@zhuoju36/bio-core'
import type { DraftDocument } from '@zhuoju36/bio-draft'
import type { AnalysisModel, SolveResult } from '@zhuoju36/bio-struct-analysis'
import { extractMembers } from '@zhuoju36/bio-struct-from-draft'
import type { ExtractionResult } from '@zhuoju36/bio-struct-from-draft'
import type { StructMember, StructModel } from '@zhuoju36/bio-struct-model'
import { DEFAULT_RULES, StructModelStore } from '@zhuoju36/bio-struct-model'
import { FemrsSolver, createNodeLoader } from '@zhuoju36/bio-struct-solver-femrs'

/**
 * 结构专业插件。
 *
 * 按 [ADR-0011](../../../docs/adr/0011-cad-editing-as-base-profession.md) §七，
 * **提取规则属于专业**：平台只给"遍历图纸、按图层查询"的机制，
 * "梁图层上的线是梁"是结构专业的判断。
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
      description: '格式「宽x高」，单位毫米',
    },
    columnSection: {
      kind: 'string',
      label: '柱截面',
      default: '400x400',
      pattern: '^\\d+[x×]\\d+$',
      volatile: true,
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

/** `ctx.struct` 的服务面。 */
export interface StructService {
  /** 从图纸提取构件（行内规则来自本插件配置）。 */
  extract(document: DraftDocument): ExtractionResult
  /** 派生分析模型。 */
  derive(model: StructModel): ReturnType<StructModelStore['derive']>
  /** 求解。 */
  solve(model: AnalysisModel): Promise<SolveResult>
  /** 当前生效的提取规则（供界面展示与调试）。 */
  readonly rules: {
    readonly beamSection: string
    readonly columnSection: string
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

export default class StructPlugin extends Service implements StructService {
  static inject = ['bio']
  /** 软依赖：有 CAD 就能从图纸提取，没装也能手工建模。 */
  static readonly recommends = ['bio-plugin-cad']
  static Config = STRUCT_CONFIG

  private readonly solver: FemrsSolver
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

    this.rules = {
      beamSection: config.beamSection ?? '300x600',
      columnSection: config.columnSection ?? '400x400',
      beamZ: config.beamZ ?? 4,
      columnBaseZ: config.columnBaseZ ?? 0,
      columnHeight: config.columnHeight ?? 4,
      material: config.material ?? 'C30',
    }
    this.includeGridAsBeams = config.includeGridAsBeams ?? false
  }

  extract(document: DraftDocument): ExtractionResult {
    return extractMembers(document, {
      beams: {
        layer: this.includeGridAsBeams ? /梁|轴网/ : /梁/,
        z: this.rules.beamZ,
        section: this.rules.beamSection,
        material: this.rules.material,
      },
      columns: {
        layer: /柱/,
        baseZ: this.rules.columnBaseZ,
        height: this.rules.columnHeight,
        section: this.rules.columnSection,
        material: this.rules.material,
      },
    })
  }

  derive(model: StructModel): ReturnType<StructModelStore['derive']> {
    const material = this.rules.material
    const modulus = ELASTIC_MODULUS[material]
    if (modulus === undefined) {
      // 猜一个 E 会给出看起来正常、实际完全错误的位移——必须显式失败
      throw new Error(`材料 ${material} 没有弹性模量 E，拒绝猜测。请补进材料表。`)
    }
    const store = new StructModelStore(model, {
      ...DEFAULT_RULES,
      materialProps: (name) => (name === material ? { E: modulus } : {}),
    })
    return store.derive()
  }

  solve(model: AnalysisModel): Promise<SolveResult> {
    return this.solver.solve(model)
  }
}

void ((): StructMember[] => [] as StructMember[])
