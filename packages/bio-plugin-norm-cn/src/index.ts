/**
 * `@building-in-one/bio-plugin-norm-cn` —— 中国建筑规范验算插件（样板）。
 *
 * 按 [ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md)：
 *
 *  - 规范验算与**特化**正交：本插件不认识"多高层"，只声明"我要
 *    `storey.drift-ratio` 这个指标"；多高层特化也不认识本插件；
 *  - 验算只读：产出 `CheckResult[]`，不改文档、不发编辑（ADR-0018 §七）；
 *  - 核心不含条文：限值与判据都在本包里，`bio-struct-analysis` 只有契约。
 *
 * ## 装配：只 inject `structChecks`
 *
 * 指标是**运行时按 id 取**的（`CheckContext.metric`），所以本插件不需要、
 * 也不应该注入 `ctx.structMetrics`：注入了就等于"规范插件知道指标注册表长什么样"，
 * 多一个可反向依赖特化的入口。只 inject 一个槽位也让 profile 清单更直白：
 * 装本插件 = 多了一批条文，与装哪个特化无关。
 *
 * 若部署方没装提供 `storey.drift-ratio` 的特化，本插件仍会正常装载——
 * 判据会以 `skipped` + "需要 multistory 特化插件"出现，而不是插件装载失败。
 * 这是刻意的：缺特化时项目仍能按其他条文验算，缺失是**可查询的事实**
 * （`checkSpecs()` 照常列出，`runChecks()` 照常给出跳过原因）。
 *
 * ## 许可证
 *
 * 本包只写限值数值与判据口径，不含条文正文/表格（ADR-0018 §三、ADR-0004）。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context, Disposable } from '@building-in-one/bio-sdk'
import type { CheckSpec } from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structChecks` / `ctx.structPlasticHingeCapacities` 的类型由
// workbench 的 `declare module 'cordis'` 提供。`import type` 在运行时被擦除，
// 所以本插件**不**在运行时依赖 workbench——装配时槽位由装配根创建，
// 本插件只 inject 名字（cordis 的字符串依赖）。
import type { PlasticHingeCapacityProvider } from '@building-in-one/bio-plugin-struct-workbench'

import { proposePlasticHinges } from './capacity-proposals.ts'

import {
  GB50017_CODE,
  GB50017_CODE_VERSION,
  plasticHingeConsistencyCheck,
  steelBendingStrengthCheck,
  storeyDriftRatioLimitCheck,
} from './checks.ts'

export * from './checks.ts'
export * from './combinations.ts'
export * from './strengths.ts'
export * from './capacity.ts'
export * from './capacity-proposals.ts'

/**
 * 塑性铰容量提案提供者的 id。
 *
 * 与验算规格同一命名空间（`<规范>-<年份>.<能力>`），便于在界面/日志里看出
 * "这条提案来自哪套规范"；`fillPlasticHinges(providerId)` 按它选取。
 */
export const PLASTIC_HINGE_CAPACITY_PROVIDER_ID = 'gb50017-2017.plastic-hinge-capacity'

/**
 * 本插件登记进 `ctx.structPlasticHingeCapacities` 的容量提案提供者。
 *
 * 纯函数：只吃 `ProjectDocument` + 显式牌号，不改文档、不读全局状态；
 * 缺牌号 / 非钢 / 变截面写进 `notes` 并照常返回，不抛业务异常。
 *
 * ⚠️ 牌号只来自 `options.gradeByMaterial`（规范标注层的注入点）。
 * **不从 `material.name` 解析**：改个材料名文案不该改变承载力，
 * 同一个 `E` 在 GB / ASTM 下的牌号也无法共存于一个字符串里。
 */
export const PLASTIC_HINGE_CAPACITY_PROVIDER: PlasticHingeCapacityProvider = {
  id: PLASTIC_HINGE_CAPACITY_PROVIDER_ID,
  label: 'GB 50017-2017 塑性铰容量提案（M_pl = Wpl·fy）',
  code: GB50017_CODE,
  codeVersion: GB50017_CODE_VERSION,
  propose: (doc, options) => proposePlasticHinges(doc, options),
}

/**
 * 本插件提供的全部验算规格（按计算书顺序）。
 *
 * 导出常量而不是在构造函数里内联：让"这个插件到底覆盖了哪些条文"成为可 `import`
 * 的事实——profile 清单、文档与测试引用同一份，不会各说一套。
 *
 * 将来加条文时只往这里追加；`runChecks()` 的输出顺序就是这里的顺序。
 */
export const CN_BUILDING_CHECKS: readonly CheckSpec[] = [
  storeyDriftRatioLimitCheck,
  steelBendingStrengthCheck,
  plasticHingeConsistencyCheck,
]

/**
 * 中国建筑规范验算插件。
 *
 * 服务槽位名 `structNormCn` 只是"插件实例的占位"，**没有**在 `Context` 上声明类型：
 * 本插件不承诺服务面，唯一真相是 `ctx.structChecks` 里的那些规格
 * （与 `MultistoryPlugin` 同一写法）。
 *
 * ## 注销必须真的发生
 *
 * 热改配置/重载会重建插件实例。旧实例若不在 `ctx.effect` 里注销，新实例登记
 * 同一个 check id 时会撞上"验算规格已登记"，表现为"改完配置插件起不来"，
 * 而根因在两轮之前。
 *
 * 登记是**全有或全无**的：一条失败就把已经登记的撤回去。否则注册表会停在
 * "条文 A 在、条文 B 不在"的半登记状态，而 cordis 只会说"插件装载失败"。
 */
export class NormCnPlugin extends Service {
  static inject = ['structChecks']

  constructor(ctx: Context) {
    super(ctx, 'structNormCn')

    const registered: Disposable[] = []
    try {
      for (const spec of CN_BUILDING_CHECKS) {
        registered.push(ctx.structChecks.register(spec))
      }
      // 容量提案 provider 登记在 workbench 的注册表上。用 `ctx.inject` 而不是
      // 静态 `inject`：这个槽位是**可选**的——只装本插件做条文测试/CLI 验算时
      // 没有 workbench，插件必须照常装载；有 workbench 时 provider 才会登记，
      // 回填入口（`fillPlasticHinges`）也就可用。fiber 随本插件注销自动释放。
      ctx.inject(['structPlasticHingeCapacities'], (inner) => {
        const handle = inner.structPlasticHingeCapacities.register(PLASTIC_HINGE_CAPACITY_PROVIDER)
        return () => handle()
      })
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

export default NormCnPlugin
