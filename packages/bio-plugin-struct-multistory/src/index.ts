/**
 * `@building-in-one/bio-plugin-struct-multistory` —— **第一个真正落地的特化插件**。
 *
 * 它存在的意义有两层：
 *
 *  1. 给多高层项目提供「楼层」这个组织轴（`storey` 分组种类）与层指标；
 *  2. **检验 ADR-0017 §三的抽象好不好用**——通用核不认识楼层，插件只登记
 *     "我懂 `storey` 这个 kind"，核心负责存与显示。如果这个抽象是错的，
 *     会在本文件而不是在核心数据结构上暴露出来。
 *
 * 按 ADR-0017 §四，特化是最外圈的并列层；本插件只登记两项能力：
 *
 *  - `StructSpecialization`（id `multistory`，含 `storey` 分组种类）；
 *  - 两个体系指标：`storey.member-count` 与 `storey.drift-ratio`。
 *
 * **不参与派生**（ADR-0017 §一§四）：派生是纯函数 `(doc) => IR`，
 * 特化只能通过分组 `resolve()`、荷载生成器、指标、`analysisConfig` 默认值
 * 四条路影响。本包目前用了其中的「分组 `resolve()`」与「指标」两条。
 *
 * ## 与 workbench 的关系（为什么 inject 两个注册表）
 *
 * 三个注册表都由 `bio-plugin-struct-workbench` 的**装配根**创建，
 * 能力插件只 `inject` + `register`。这样装载顺序不是隐式契约：注册表是**活的**，
 * 后登记的特化对已经持表的编排层立即可见（见 workbench 的 `index.ts`）。
 *
 * ## 不在这里做的三件事（避免被误读成"已经支持"）
 *
 *  - **图纸提取规则**（梁/柱图层、标高从哪来）属于特化能力，但本任务不含；
 *  - **导荷**（把楼面荷载折算到梁/墙）需要 `LoadGeneratorSpec` 契约，
 *    该契约尚未定义（ADR-0017 §四把它列为可选能力），本任务不含；
 *  - **楼层表写入文档**：`propose()` 只给建议值（`id` 为占位 0），
 *    由调用方的可撤销命令发号并写回 `nextId`。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context, Disposable } from '@building-in-one/bio-sdk'
import type { StructSpecialization } from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structSpecializations` / `ctx.structMetrics` 这两个槽位的
// 类型由 workbench 的 `declare module 'cordis'` 提供，必须让它进入本文件的作用域。
// `import type` 在运行时被擦除，所以本插件**不**在运行时依赖 workbench——
// 装配时槽位由装配根创建，本插件只 inject 名字（cordis 的字符串依赖）。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

import { storeyDriftRatioMetric, storeyMemberCountMetric } from './metrics.ts'
import { storeyKind } from './storey.ts'

export * from './metrics.ts'
export * from './storey.ts'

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

/**
 * 多高层特化插件。
 *
 * ## 为什么 `extends Service`（一个占位槽位）
 *
 * 能力都登记在 workbench 的两个注册表里，本插件本身没有服务面。
 * 但 cordis 的 `Service` 是"插件实例"的标准形态，构造器必须给一个服务名；
 * 与 `bio-plugin-struct-workbench` 测试里的替身特化同一写法。
 * 槽位名 `structMultistory` 不与任何能力重复，也**没有**在 `Context` 上声明类型——
 * 声明了就等于承诺一个服务面，而这里刻意不承诺（唯一真相是两个注册表）。
 *
 * ## 注销必须真的发生
 *
 * 热改配置/重载会重建插件实例。旧实例若不在 `ctx.effect` 里注销，
 * 新实例登记同一个 `multistory` / 指标 id 时会撞上"已登记"，
 * 表现为"改完配置插件起不来"，而根因在两轮之前。
 *
 * 登记失败时**回滚已登记的部分**（见构造函数里的 `try`）：
 * 若指标注册失败而特化已经留在注册表里，cordis 只会说"插件装载失败"，
 * 注册表却处于"特化在、指标不在"的半登记状态——那会让 `check()` 认为
 * 插件装过，而验算永远缺指标。
 */
export class MultistoryPlugin extends Service {
  static inject = ['structSpecializations', 'structMetrics']

  constructor(ctx: Context) {
    super(ctx, 'structMultistory')

    const specialization = ctx.structSpecializations.register(MULTISTORY_SPECIALIZATION)

    const metrics: Disposable[] = []
    try {
      metrics.push(ctx.structMetrics.register(storeyMemberCountMetric))
      metrics.push(ctx.structMetrics.register(storeyDriftRatioMetric))
    } catch (error) {
      // 半登记比"没登记"更难查：先撤回指标，再撤回特化，然后把原始错误抛回。
      for (const metric of metrics) metric()
      specialization()
      throw error
    }

    // 反序注销（指标先、特化后），与登记顺序对称；顺序本身不影响正确性，
    // 但出问题时日志里的先后与登记一致，容易对照。
    ctx.effect(() => () => {
      for (const metric of [...metrics].reverse()) metric()
      specialization()
    })
  }
}

export default MultistoryPlugin
