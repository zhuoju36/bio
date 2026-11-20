import { Service } from '@zhuoju36/bio-sdk'
import type { Context, Disposable } from '@zhuoju36/bio-sdk'
import { StructSolverRegistryImpl } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentValidationReport,
  PickOptions,
  PickResult,
  ProjectDocument,
  StructSolverRegistry,
  StructSolverService,
  StructSpecializationRegistry,
} from '@zhuoju36/bio-struct-analysis'
import type { StructModelStore } from '@zhuoju36/bio-struct-model'

import { STRUCT_EVENTS } from './services.ts'
import type {
  AnalysisRun,
  RunOptions,
  StructAnalysisService,
  StructSolversService,
  StructEvents,
} from './services.ts'
import { StructWorkbench } from './workbench.ts'

export * from './services.ts'
export { StructWorkbench } from './workbench.ts'
export type { WorkbenchDeps } from './workbench.ts'

/**
 * `ctx.structSolvers`——求解器注册表服务。
 *
 * 由 workbench 装配根创建（见文件末尾的默认导出），求解器插件
 * `inject: ['structSolvers']` 之后往它里面 `register()`。
 *
 * ## 为什么委托给 `private readonly registry` 而不是 `#registry`
 *
 * cordis 的服务是**按访问生成的可追踪代理**：`ctx.structSolvers.pick()` 里
 * `this` 是代理（更准确地说，是代理上再套一层 shadow），不是实例本身。
 * JS 原生私有字段在代理下会抛
 * "Cannot read private member from an object whose class did not declare it"；
 * TypeScript 的 `private` 只是编译期检查，运行时是普通属性，代理能正常读到。
 *
 * 注册表本体（`StructSolverRegistryImpl`）用的是原生私有字段，但它是通过
 * 普通属性拿到的**真实对象**，所以不受影响。
 */
export class StructSolversPlugin extends Service implements StructSolversService {
  private readonly registry = new StructSolverRegistryImpl()

  constructor(ctx: Context) {
    super(ctx, 'structSolvers')
  }

  register(solver: StructSolverService): Disposable {
    return this.registry.register(solver)
  }

  list(): readonly StructSolverService[] {
    return this.registry.list()
  }

  get(solverId: string): StructSolverService | undefined {
    return this.registry.get(solverId)
  }

  pick(model: AnalysisModel, options?: PickOptions): PickResult {
    return this.registry.pick(model, options)
  }
}

/**
 * `StructSolverRegistry` 需要的方法。
 *
 * 单独列出来是为了错误消息能说清"缺哪个"，而不是笼统的"形状不对"。
 */
const SOLVER_REGISTRY_METHODS = ['pick', 'register', 'list', 'get'] as const

/** 结构守卫：只认注册表真正会被调用的方法，不认具体类。 */
function isSolverRegistry(value: unknown): value is StructSolverRegistry {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return SOLVER_REGISTRY_METHODS.every((key) => typeof candidate[key] === 'function')
}

/**
 * 校验 `ctx.structSolvers` 的运行时形状，**在装配期**失败。
 *
 * 槽位可能是部署方自己 `provide` 的（装配根只在它缺省时才创建注册表）。
 * 不在这里拦的话，形状不对会一直潜伏到第一次 `run()`，报的是
 * `solvers.pick is not a function`——那时已经很难看出是装错了什么。
 */
function requireSolverRegistry(candidate: unknown): StructSolverRegistry {
  if (isSolverRegistry(candidate)) return candidate
  const present: Record<string, unknown> =
    typeof candidate === 'object' && candidate !== null
      ? (candidate as Record<string, unknown>)
      : {}
  const missing = SOLVER_REGISTRY_METHODS.filter((key) => typeof present[key] !== 'function')
  throw new Error(
    `ctx.structSolvers 已提供，但不符合 StructSolverRegistry 形状：缺少 ${missing.join(' / ')} 方法。` +
      '它负责选求解器，形状不对会让 run() 在求解阶段才崩溃（solvers.pick is not a function）；' +
      '请检查提供该槽位的装配代码，或不要预先 provide 该槽位、让 workbench 自己创建注册表。',
  )
}

/**
 * 可选依赖：`ctx.structSpecializations`（特化注册表）。
 *
 * 槽位由**特化插件**（T7）提供，本包不认识、也不该认识它的服务类：只要求
 * 它满足 `StructSpecializationRegistry` 的用法（文档校验会调用
 * `has` / `findGroupKind` / `groupKinds`，将来还可能要 `register` / `list`）。
 *
 * 为什么不用 `declare module 'cordis'` 声明这个槽位：本包只是**使用方**，
 * 声明了反而会和 T7 未来的声明（可选/必选、类型别名）打架。
 *
 * ⚠️ 槽位在**构造时读一次**（`StructWorkbench` 持有注册表），所以特化插件必须
 * 在 workbench 之前装载；cordis 4.0 的 `inject` 没有"可选依赖"形式，
 * 没法靠框架等一个可能永远不来的服务。T7 的 profile 顺序需要保证这一点。
 *
 * 槽位存在却不像注册表时**显式失败**而不是退回空注册表：
 * 空注册表会把"项目声明了 multistory"报成 warning，把"装配错了"
 * 伪装成"插件没装"，用户会去装一个其实已经装了的插件。
 */
function optionalSpecializations(ctx: Context): StructSpecializationRegistry | undefined {
  const candidate: unknown = ctx.get('structSpecializations')
  if (candidate === undefined) return undefined
  if (!isSpecializationRegistry(candidate)) {
    throw new Error(
      'ctx.structSpecializations 已提供，但不符合 StructSpecializationRegistry 的用法' +
        '（需要 register / has / list / findGroupKind / groupKinds 方法）。' +
        '它参与文档校验，类型不对会让 warning / error 的判定失真，因此拒绝静默退回空注册表。',
    )
  }
  return candidate
}

/** 结构守卫：只认做文档校验真正会用到的方法，不认具体类。 */
function isSpecializationRegistry(value: unknown): value is StructSpecializationRegistry {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate['register'] === 'function' &&
    typeof candidate['has'] === 'function' &&
    typeof candidate['list'] === 'function' &&
    typeof candidate['findGroupKind'] === 'function' &&
    typeof candidate['groupKinds'] === 'function'
  )
}

/**
 * `ctx.structAnalysis`——编排服务（检查 → 派生 → 校验 IR → 选求解器 →
 * 求解 → 缓存 → 通知）。
 *
 * 只是 `StructWorkbench` 的薄壳：把 `ctx.structSolvers` 与 `ctx.emit` 接进去，
 * 让编排逻辑本身可以脱离 cordis 被 CLI / 工具表 / 测试直接驱动
 * （ADR-0016 要求同一段逻辑三处复用）。
 *
 * 同样用 `private impl` 而不是 `#impl`，理由见 `StructSolversPlugin`。
 */
export class StructAnalysisPlugin extends Service implements StructAnalysisService {
  static inject = ['structSolvers']

  private readonly impl: StructWorkbench

  constructor(ctx: Context) {
    super(ctx, 'structAnalysis')

    const specializations = optionalSpecializations(ctx)
    this.impl = new StructWorkbench({
      // 与特化槽位对称：形状不对就在装配期失败，而不是等 run() 才崩。
      solvers: requireSolverRegistry(ctx.structSolvers),
      // 未注入时 StructWorkbench 用空注册表：缺特化插件会如实报 warning（ADR-0017 §五）。
      ...(specializations === undefined ? {} : { specializations }),
      emitDocumentChanged: (invalidated) => {
        ctx.emit(STRUCT_EVENTS.documentChanged, { invalidated })
      },
      emitResultChanged: (run) => {
        ctx.emit(STRUCT_EVENTS.resultChanged, { run })
      },
    })
  }

  open(document: ProjectDocument): void {
    this.impl.open(document)
  }

  document(): ProjectDocument {
    return this.impl.document()
  }

  check(): DocumentValidationReport {
    return this.impl.check()
  }

  run(options?: RunOptions): Promise<AnalysisRun> {
    return this.impl.run(options)
  }

  result(): AnalysisRun | undefined {
    return this.impl.result()
  }

  get stale(): boolean {
    return this.impl.stale
  }

  edit(mutate: (store: StructModelStore) => void): void {
    this.impl.edit(mutate)
  }
}

/**
 * workbench 插件本体：**装配根**。
 *
 * 一次加载同时提供两个槽位：
 *
 *  - `ctx.structSolvers`：注册表。求解器插件只需 `inject` 它，
 *    因此求解器**不依赖** workbench——依赖方向是 `求解器 → 注册表 ← 编排`；
 *  - `ctx.structAnalysis`：编排。
 *
 * 两个服务被拆成两个 `Service` 类，是因为 cordis 一个 `Service` 只占一个槽位；
 * 默认导出因此用**函数组件**把两者组合起来（cordis 的 `Component.Function`），
 * 这样部署方装一个包就得到"能编排、能挂求解器"的完整工作台，
 * 而不是要求他们记得配两次、且失败信息还是"inject 缺失"。
 *
 * 若部署方已经单独装过 `StructSolversPlugin`（例如测试里只想要注册表），
 * 这里**不重复装载**：重复装载同一服务在 cordis 里是硬错误。
 *
 * ## 为什么是 async 且 `await` 子插件
 *
 * cordis 的子插件失败**不会**抛回给装载它的 apply，只会记在子 fiber 上并打日志。
 * 那样"编排服务没起来"会表现为本插件装配成功、只是少了一个服务——
 * 调用方直到第一次 `run()` 才发现 `ctx.structAnalysis is undefined`，
 * 而日志早被刷掉了。`await` 子 fiber 把失败并回本 fiber，
 * 由 loader 如实报"插件已装载但构造失败"（与 AGENTS §7 不静默降级一致）。
 */
export default async function structWorkbenchPlugin(ctx: Context): Promise<void> {
  if (ctx.get('structSolvers') === undefined) {
    await ctx.plugin(StructSolversPlugin)
  }
  await ctx.plugin(StructAnalysisPlugin)
}

declare module 'cordis' {
  interface Context {
    /** 求解器注册表（由 workbench 装配根提供）。 */
    structSolvers: StructSolversService
    /** 结构编排（由 workbench 装配根提供）。 */
    structAnalysis: StructAnalysisService
  }

  interface Events extends StructEvents {}
}
