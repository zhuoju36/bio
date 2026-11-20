import { Service } from '@zhuoju36/bio-sdk'
import type { Context, Disposable } from '@zhuoju36/bio-sdk'
import { StructSolverRegistryImpl } from '@zhuoju36/bio-struct-analysis'
import type {
  AnalysisModel,
  DocumentValidationReport,
  PickOptions,
  PickResult,
  ProjectDocument,
  StructSolverService,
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

    this.impl = new StructWorkbench({
      solvers: ctx.structSolvers,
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
 */
export default function structWorkbenchPlugin(ctx: Context): void {
  if (ctx.get('structSolvers') === undefined) {
    ctx.plugin(StructSolversPlugin)
  }
  ctx.plugin(StructAnalysisPlugin)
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
