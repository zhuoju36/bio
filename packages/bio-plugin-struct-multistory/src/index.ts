/**
 * `@building-in-one/bio-plugin-struct-multistory` —— 多高层结构特化插件
 * （ADR-0017 §三§四 / ADR-0085）。
 *
 * 它是可选官方 Addon `@building-in-one/bio-bundle-addon-struct-multistory`
 * 的服务端实现：**不在默认 `struct` Bundle 中**，安装 Addon 后才登记能力。
 *
 * 本插件登记四类能力：
 *
 *  - `StructSpecialization`（id `multistory`，含 `storey` 分组种类）；
 *  - 三个体系指标：`storey.member-count`、`storey.drift-ratio`、
 *    `storey.displacement-ratio`；
 *  - 服务端 HTTP 路由：`/api/struct/multistory/{storeys,metrics}`（宿主统一分发，
 *    模型锁 422 / 撤销记账由宿主包装）；
 *  - AI 工具：`struct.list_storeys` / `struct.set_storey_groups` /
 *    `struct.propose_storeys` / `struct.storey_metrics`。
 *
 * **不参与派生**（ADR-0017 §一§四）：派生是纯函数 `(doc) => IR`，
 * 特化只能通过分组 `resolve()`、荷载生成器、指标、`analysisConfig` 默认值
 * 四条路影响。本包目前用了其中的「分组 `resolve()`」与「指标」两条。
 *
 * ## 为什么路由 / 工具在这里注册、而不在宿主静态 import
 *
 * 宿主（`bio-server`）默认不应携带多高层代码（ADR-0085 §1）。工具与路由只在
 * 插件装载时登记进 `ctx.bio.tools` / `ctx.bio.http`，卸载时随之移除；未安装
 * Addon 时二者都不存在。写操作仍走 `ctx.structAnalysis.edit()` 的可撤销命令栈
 * （宿主对 `/api/tools/call` 与 `/api/struct/multistory` 的统一包装负责记
 * `DocumentSession` 历史步与模型锁判定）。
 *
 * ## 注销必须真的发生
 *
 * 热改配置/重载会重建插件实例。旧实例若不在 `ctx.effect` 里注销，新实例登记
 * 同一个 `multistory` / 指标 id 时会撞上"已登记"，表现为"改完配置插件起不来"。
 * 登记失败时**回滚已登记的部分**：否则注册表会处于"特化在、指标不在"的半登记
 * 状态，那会让 `check()` 认为插件装过，而验算永远缺指标。
 */

import { Service } from '@building-in-one/bio-sdk'
import type {
  Context,
  Disposable,
  HttpRouteRegistry,
  ToolDescriptor,
  ToolRegistry,
} from '@building-in-one/bio-sdk'
import type { StructSpecialization } from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structSpecializations` / `ctx.structMetrics` / `ctx.structAnalysis`
// 这些槽位的类型由 workbench 的 `declare module 'cordis'` 提供，必须让它进入本文件
// 的作用域。`import type` 在运行时被擦除，所以本插件**不**在运行时依赖 workbench——
// 装配时槽位由装配根创建，本插件只 inject 名字（cordis 的字符串依赖）。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

import { createMultistoryHttpRoute } from './http.ts'
import {
  storeyDisplacementRatioMetric,
  storeyDriftRatioMetric,
  storeyMemberCountMetric,
} from './metrics.ts'
import { storeyKind } from './storey.ts'
import { multistoryTools } from './tools.ts'

export * from './metrics.ts'
export * from './storey.ts'
export * from './service.ts'
export * from './tools.ts'
export * from './http.ts'

/**
 * 本插件登记的特化描述符。
 *
 * 导出常量而不是在构造函数里内联，是为了让"多高层到底声明了哪些能力"
 * 成为可 `import` 的事实（文档、测试与将来的 profile 清单都引用同一份）。
 */
export const MULTISTORY_SPECIALIZATION: StructSpecialization = {
  id: 'multistory',
  label: '多高层',
  groupKinds: [storeyKind],
}

interface BioFacade {
  readonly tools?: ToolRegistry
  readonly http?: HttpRouteRegistry
}

/**
 * 多高层特化插件。
 *
 * ## 为什么 `extends Service`（一个占位槽位）
 *
 * 能力都登记在 workbench 的两个注册表、`ctx.bio.tools` 与 `ctx.bio.http` 里，
 * 本插件本身没有服务面。但 cordis 的 `Service` 是"插件实例"的标准形态，
 * 构造器必须给一个服务名；与 `bio-plugin-struct-workbench` 测试里的替身特化
 * 同一写法。槽位名 `structMultistory` 不与任何能力重复，也**没有**在 `Context`
 * 上声明类型——声明了就等于承诺一个服务面，而这里刻意不承诺。
 *
 * ## `inject` 为什么不含 `bio`
 *
 * `bio` 门面在宿主 / 真实 profile 里总是存在，但单测可能只装配 workbench；
 * `bio` 缺席时工具与路由不注册（插件其余能力照常）。用 `ctx.get('bio')` 取，
 * 而不是把它写进 `inject`，避免把"工具/路由"变成插件装载的硬门槛。
 */
export class MultistoryPlugin extends Service {
  static inject = ['structSpecializations', 'structMetrics', 'structAnalysis']

  constructor(ctx: Context) {
    super(ctx, 'structMultistory')

    const specialization = ctx.structSpecializations.register(MULTISTORY_SPECIALIZATION)
    const disposables: Disposable[] = []
    try {
      disposables.push(ctx.structMetrics.register(storeyMemberCountMetric))
      disposables.push(ctx.structMetrics.register(storeyDriftRatioMetric))
      disposables.push(ctx.structMetrics.register(storeyDisplacementRatioMetric))

      const bio = ctx.get('bio') as BioFacade | undefined
      if (bio?.tools !== undefined) {
        const tools: readonly ToolDescriptor[] = multistoryTools({
          analysis: () => {
            try {
              return ctx.structAnalysis
            } catch {
              return undefined
            }
          },
        })
        for (const tool of tools) disposables.push(bio.tools.register(tool))
      }
      if (bio?.http !== undefined) {
        disposables.push(
          bio.http.register(
            createMultistoryHttpRoute(() => {
              try {
                return ctx.structAnalysis
              } catch {
                return undefined
              }
            }),
          ),
        )
      }
    } catch (error) {
      // 半登记比"没登记"更难查：先撤回本次已登记的全部能力，再撤回特化，然后把原始错误抛回。
      for (const disposable of [...disposables].reverse()) {
        try {
          disposable()
        } catch {
          // 回滚失败不掩盖原始错误。
        }
      }
      specialization()
      throw error
    }

    // 反序注销（工具/路由/指标先、特化后），与登记顺序对称；顺序本身不影响正确性，
    // 但出问题时日志里的先后与登记一致，容易对照。
    ctx.effect(() => () => {
      for (const disposable of [...disposables].reverse()) {
        try {
          disposable()
        } catch (error) {
          console.error('[bio-plugin-struct-multistory] 注销贡献失败', error)
        }
      }
      specialization()
    })
  }
}

export default MultistoryPlugin
