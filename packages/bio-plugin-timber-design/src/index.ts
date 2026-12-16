/**
 * `@building-in-one/bio-plugin-timber-design` —— 木结构设计插件（服务端入口）。
 *
 * ## 职责
 *
 *  - 在 `ctx.timberDesign` 上提供 {@link TimberDesignService}：首选项 / 设计组 /
 *    构件覆盖项 / sidecar / 运行验算 / 报告；
 *  - 把**只读 + 参数编辑**工具登记进 `ctx.bio.tools`（`tools.ts`）；
 *  - 不求解、不派生、不改基础文档。
 *
 * ## 解耦
 *
 * 基础结构包（struct-model / struct-analysis / struct-workbench / struct-tools /
 * struct）**不得 import 本包**；本包也不 import workbench（只用结构化的
 * {@link TimberAnalysisPort} 读 `ctx.structAnalysis` 的四个只读方法）。
 * 客户端 Ribbon 与面板在 `client/`，按 profile 清单的 `client` 字段加载；
 * 禁用本插件后，基础结构建模/分析/结果完全不受影响。
 *
 * ## capability
 *
 * 清单声明 `capabilities: ['struct.timber-design']`（见
 * `examples/bio-demo-web/src/profiles.ts` 的 STRUCT_LAYER）；`provides` 声明
 * 服务槽位 `timberDesign`。能力标签与槽位是两件事：前者面向人/索引，
 * 后者面向机器发现。
 */

import { Service, defineConfig } from '@building-in-one/bio-sdk'
import type { Context, Disposable, HttpRouteRegistry, ToolDescriptor } from '@building-in-one/bio-sdk'

import { handleTimberApi } from './http.ts'
import { TimberDesignService } from './service.ts'
import type { TimberAnalysisPort } from './design.ts'
import { timberTools } from './tools.ts'
import { TIMBER_CAPABILITY, TIMBER_PLUGIN_ID } from './types.ts'

/** 插件配置：sidecar 根目录（缺省 `BIO_DATA_DIR` → `~/.bio`）。 */
export const TIMBER_CONFIG = defineConfig({
  label: '木结构设计',
  description:
    'GB 50005-2017 木结构构件验算（轴心拉压/受弯/受剪/拉弯/压弯/挠度）的首选项、设计组与构件覆盖项。设计参数存插件自有 sidecar，不写基础文档。',
  fields: {
    dataDir: {
      kind: 'string',
      label: 'sidecar 数据目录',
      default: '',
      description:
        '留空 = 用 BIO_DATA_DIR（再缺省 ~/.bio）；木结构设计参数写 <dataDir>/timber-design/<guid>.json',
    },
  },
})

/** 插件配置形状。 */
export interface TimberDesignPluginConfig {
  readonly dataDir?: string
}

/** `ctx.bio` 的最小结构（工具表与可选 HTTP 路由注册）。 */
interface ToolHost {
  readonly tools: {
    register(tool: ToolDescriptor): Disposable
  }
  readonly http?: HttpRouteRegistry
}

declare module 'cordis' {
  interface Context {
    /** 木结构设计服务（由本插件负责生命周期）。 */
    timberDesign: TimberDesignService
  }
}

/** 木结构设计插件。 */
export default class TimberDesignPlugin extends Service {
  /**
   * `structAnalysis` 是能力本体（读文档/结果/派生）。
   *
   * 同时 inject `bio`：工具表是平台门面，没有它插件仍能跑验算，但 AI 工具
   * 会静默缺失——"装上了但工具不在"比"没装"更难查，所以让它成为硬依赖。
   */
  static inject = ['structAnalysis', 'bio']
  static Config = TIMBER_CONFIG
  static readonly capability = TIMBER_CAPABILITY
  static readonly pluginId = TIMBER_PLUGIN_ID

  readonly service: TimberDesignService

  constructor(ctx: Context, config: TimberDesignPluginConfig = {}) {
    // 插件类自己占 `timberDesignPlugin` 槽位；真正的服务面用 ctx.provide 暴露为
    // `timberDesign`（与 workbench 的特化注册表同一写法：服务本体是普通类实例，
    // 由 fiber 负责注销）。
    super(ctx, 'timberDesignPlugin')
    // 类型安全：`static inject` 保证槽位存在；这里用结构化类型收窄，
    // 避免 import workbench 包（解耦硬约束）。
    const analysis = (ctx as unknown as { readonly structAnalysis: TimberAnalysisPort }).structAnalysis
    const bio = (ctx as unknown as { readonly bio: ToolHost }).bio
    this.service = new TimberDesignService({
      analysis,
      ...(config.dataDir === undefined || config.dataDir === '' ? {} : { dataDir: config.dataDir }),
    })
    ctx.provide('timberDesign', this.service)
    const handles = timberTools({ service: this.service }).map((tool) => bio.tools.register(tool))
    const httpHandle = bio.http?.register({
      prefixes: ['/api/timber'],
      invalidJsonError: { code: 'timber-invalid-json', message: '请求体不是合法 JSON', field: 'body' },
      handle: (req) => handleTimberApi(this.service, req),
    })
    if (httpHandle !== undefined) handles.push(httpHandle)
    ctx.effect(() => () => {
      for (const handle of handles) handle()
    })
  }
}

export { TimberDesignService } from './service.ts'
export type { TimberDesignServiceOptions, StateMutation } from './service.ts'
export * from './types.ts'
export * from './preferences.ts'
export * from './sidecar.ts'
export { TimberDesignError } from './design.ts'
export type { RunDesignOptions, TimberAnalysisPort, TimberAnalysisRun, TimberDerivedModel } from './design.ts'
export { runTimberDesign, memberSummaries } from './design.ts'
export { timberTools } from './tools.ts'
export * from './query.ts'
export { handleTimberApi } from './http.ts'
export type { TimberApiRequest, TimberApiResponse } from './http.ts'
export { buildReport } from './report.ts'
export type { ReportFile, ReportFormat } from './report.ts'
export {
  timberStrength,
  listTimberGrades,
  listTimberGroups,
  normalizeTimberGrade,
  timberTableElasticModulus,
  timberAdjustmentFactors,
  serviceConditionFactors,
  workingLifeFactors,
  moistureModulusFactor,
  TIMBER_STRENGTH_SOURCE,
  TIMBER_ADJUSTMENT_SOURCE,
  SHORT_SIDE_STRENGTH_FACTOR,
  SHORT_SIDE_SIZE_ADJUSTMENT_MM,
} from './materials.ts'
export type { TimberStrength, AdjustmentFactor } from './materials.ts'
export { computeDesignSection, sectionSpecOfDocument, isSectionFailure } from './sections.ts'
export type { TimberSectionGeometry, SectionFailure, SectionOutcome } from './sections.ts'
export {
  compressionStabilityCoefficient,
  compressionCriticalSlenderness,
  compressionStabilityParams,
  lateralStabilityCoefficient,
  lateralCriticalSlenderness,
  lateralSlenderness,
  lateralStabilityTakesUnity,
  LATERAL_BRACING_LABELS,
  LATERAL_SLENDERNESS_LIMIT,
} from './stability.ts'
export type { CompressionStabilityParams, LateralStabilityParams } from './stability.ts'
export { gammaREFor, runChecksForStation, deflectionCheck, skippedDeflectionCheck, systemChecks } from './checks.ts'
export type { GammaKind, GammaResult, CheckContext, TimberCheckMember, StationForces, DeflectionCheckInput } from './checks.ts'
export {
  deflectionLimitDenominator,
  maxRelativeDeflection,
  DEFLECTION_CATEGORY_LABELS,
  DEFLECTION_SOURCE,
} from './deflection.ts'
export type { DeflectionSegment, DeflectionOutcome } from './deflection.ts'
export { detectSeismicCombination } from './seismic.ts'
