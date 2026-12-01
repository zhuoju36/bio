/**
 * `@building-in-one/bio-plugin-struct-tools` —— 结构编排的**工具表**（ADR-0016）。
 *
 * 插件的全部职责只有一件：把 `structTools()` 造出的结构工具登记进
 * `ctx.bio.tools`，并在卸载时注销。
 *
 * ## 为什么依赖槽位是 `structAnalysis` 而不是某个"结构插件"
 *
 * 工具是能力的**声明面**，能力本体在编排服务里（ADR-0017 §十）。
 * 依赖编排服务而不是直接依赖求解器/文档，意味着：
 *
 *  - 工具层拿不到文档的第二份引用，"结果对应哪份输入"仍只有编排层一个答案；
 *  - 换求解器、加特化、装规范插件都不影响本包；
 *  - CLI 与测试可以绕过 cordis，直接 `structTools({ analysis })` 驱动同一份工具表
 *    （`tools.ts` 不 import cordis，原因就在这）。
 *
 * ## 为什么注销必须真的发生
 *
 * 热改配置/重载会重建插件实例（loader 的 `entry.update` → `refresh`）。
 * 旧实例若不注销，新实例登记同名工具会直接撞上 `工具重名` 抛错——
 * 表现为"改完配置插件起不来"，而根因在两轮之前。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
// 空类型导入：`ctx.structAnalysis` 的类型由 workbench 的 `declare module 'cordis'` 提供。
// `import type` 在运行时被擦除，因此本插件**不**在运行时依赖 workbench——
// 槽位由装配根创建，本插件只 inject 名字（cordis 的字符串依赖）。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

import { structTools } from './tools.ts'

export * from './tools.ts'
export * from './get-document.ts'
export * from './document-queries.ts'

/**
 * 结构工具表插件。
 *
 * 槽位名 `structTools` 只是"插件实例的占位"，没有在 `Context` 上声明类型：
 * 本插件不承诺服务面，唯一真相是 `ctx.bio.tools` 里登记的那组工具
 * （与 `NormCnPlugin` 的写法一致）。
 *
 * `inject: ['structAnalysis', 'bio']`：
 *
 *  - `structAnalysis` 是能力本体，服务没起来就没有可登记的工具；
 *  - `bio` 是工具表所在的门面（`@building-in-one/bio-plugin-cad` 用的也是这个槽位名）。
 *    少任何一个，cordis 都不会启动本插件——"装上了但工具不在"比"没装"更难查。
 */
export class StructToolsPlugin extends Service {
  static inject = ['structAnalysis', 'bio']

  constructor(ctx: Context) {
    super(ctx, 'structTools')

    const handles = structTools({ analysis: ctx.structAnalysis }).map((tool) =>
      ctx.bio.tools.register(tool),
    )

    ctx.effect(() => () => {
      for (const handle of handles) handle()
    })
  }
}

export default StructToolsPlugin
