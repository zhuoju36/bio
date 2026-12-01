/**
 * `@building-in-one/bio-plugin-library-cn` —— 内置 GB 常用材料/截面库（样板）。
 *
 * 按 [ADR-0019](../../../docs/adr/0019-material-and-section-libraries.md)：
 *
 *  - 库是**数据插件**：只回答"有什么"（`LibrarySpec`），不写文档、不碰编辑栈；
 *    "从库导入"是 workbench 的一次可撤销编辑，导入即快照；
 *  - 条目只含**物理量/几何**（`E/ν/ρ/αT`、`shape/params/properties`），
 *    不含任何规范强度——强度归规范验算插件（ADR-0019 §二/§四）；
 *  - 材料库与截面库同 `id` `'gb-cn'`，靠 `kind` 区分命名空间。
 *
 * ## 装配：只 inject `structLibraries`
 *
 * 本插件不注入别的槽位：库就是数据，不需要编排、不需要指标、不需要规范。
 * 装不装本插件都不影响 workbench 起来，也不影响已有项目打开与计算
 * （ADR-0019 §五：缺库插件时物理量已在文档里，只是没有"从库选择"的便利）。
 *
 * ## 数据质量
 *
 * 数值口径（含"常用值不是规范表"、忽略圆角、扭转近似）写在
 * `materials.ts` / `sections.ts` 的文件头；改数据前请先读那里。
 *
 * ## 许可证
 *
 * 本包只写常用数值与按名义尺寸计算的几何特性，不抄规范表格正文（ADR-0004）。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context, Disposable } from '@building-in-one/bio-sdk'
import type { LibrarySpec } from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structLibraries` 的类型由 workbench 的 `declare module 'cordis'` 提供。
// `import type` 在运行时被擦除，所以本插件**不**在运行时依赖 workbench——
// 装配时槽位由装配根创建，本插件只 inject 名字（cordis 的字符串依赖）。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

import { GB_CN_MATERIALS } from './materials.ts'
import { GB_CN_SECTIONS } from './sections.ts'

export * from './materials.ts'
export * from './sections.ts'

/**
 * 本插件登记的全部库（材料 + 截面，按登记顺序）。
 *
 * 导出常量而不是在构造函数里内联：让"这个插件到底提供哪些库"成为可 `import`
 * 的事实——测试、profile 清单与文档引用同一份，不会各说一套。
 */
export const CN_LIBRARIES: readonly LibrarySpec[] = [GB_CN_MATERIALS, GB_CN_SECTIONS]

/**
 * GB 常用材料/截面库插件。
 *
 * 服务槽位名 `libraryCn` 只是"插件实例的占位"，**没有**在 `Context` 上声明类型：
 * 本插件不承诺服务面，唯一真相是 `ctx.structLibraries` 里的那两个库
 * （与 `MultistoryPlugin` / `NormCnPlugin` 同一写法）。
 *
 * ## 注销必须真的发生
 *
 * 热改配置/重载会重建插件实例。旧实例若不在 `ctx.effect` 里注销，新实例登记
 * 同一个 `kind + id` 时会撞上"库已登记"，表现为"改完配置插件起不来"，
 * 而根因在两轮之前。
 *
 * 登记是**全有或全无**的：一个失败就把已经登记的撤回去。否则注册表会停在
 * "材料库在、截面库不在"的半登记状态，而 cordis 只会说"插件装载失败"。
 */
export class LibraryCnPlugin extends Service {
  static inject = ['structLibraries']

  constructor(ctx: Context) {
    super(ctx, 'libraryCn')

    const registered: Disposable[] = []
    try {
      for (const library of CN_LIBRARIES) {
        registered.push(ctx.structLibraries.register(library))
      }
    } catch (error) {
      for (const handle of registered) handle()
      throw error
    }

    ctx.effect(() => () => {
      // 反序注销，与登记顺序对称；顺序本身不影响正确性，
      // 但日志里的先后与登记一致，出问题时容易对照。
      for (const handle of [...registered].reverse()) handle()
    })
  }
}

export default LibraryCnPlugin
