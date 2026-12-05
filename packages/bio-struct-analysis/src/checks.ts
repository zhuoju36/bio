/**
 * 规范验算契约 —— 条文是**插件**提供的数据与代码，核心只提供机制。
 *
 * 验算与特化是**正交**的两个维度：多高层/桥梁是结构类型，GB/EN/AASHTO 是设计依据，
 * 两者自由组合。所以验算不能是特化插件的一项能力，否则插件数变成 N×M
 * （[ADR-0018](../../../docs/adr/0018-norm-checks-as-plugins.md) §一）。
 *
 * 本文件只定义四件事，不含任何条文数值：
 *
 *  - {@link CheckContext}：验算能读到什么（文档、IR、结果、按 id 取指标）；
 *  - {@link CheckSpec}：一条条文验算（谁、依据哪版规范、需要哪些指标、怎么算）；
 *  - {@link CheckResult}：三态判据结论 + 作用/抗力 + 输入快照；
 *  - {@link CheckRegistry} / {@link runChecks}：登记与求值。
 *
 * ## 三条决策（实现时必须保持）
 *
 * ### 一、`CheckResult` 带 `demand/capacity`，不是只带一个布尔
 *
 * "是否通过"是一个**结论**，而计算书、审查与对拍需要的是**可复算的过程**：
 * 作用 1/512、抗力 1/550 这两个数才是让人相信结论的东西。只给 `pass/fail`：
 *
 *  - 计算书无法复现，审查无法核对（ADR-0018 §六 明确要求记录输入值）；
 *  - 无法判断余量：刚好满足与差一点点在界面上长得一样，改模型时也不知道该动多少；
 *  - 无法对拍：两套规范/两个求解器给出同一个"不通过"时，要看是同一个数算出来的，
 *    还是两个不同的数碰巧都超限。
 *
 * 所以 `demand/capacity` 是**契约强制的一等公民**；真正不适用（纯定性条文）时
 * 才允许省略，而不是"懒得算就省"。
 *
 * ### 二、`skipped` 必须带 `skipReason`，不许静默
 *
 * 工程软件的结论会被直接拿去做决定。把"没算"显示成"通过"是这类软件最危险的一类
 * 静默错误（ADR-0018 §八）。因此：
 *
 *  - 三态而不是布尔：`skipped` 与 `pass` 在类型上就不可混淆；
 *  - `skipReason` 是**给人看的可操作说明**（"缺少指标提供者 storey.drift-ratio，
 *    请装配 bio-plugin-multistory"），不是错误码垃圾桶；
 *  - {@link runChecks} 在执行边界**强制**它存在：漏写原因的 skipped 当场拒绝，
 *    而不是等到界面上出现一条没有解释的"跳过"。
 *
 * ### 三、`requiresMetrics` 是**数据**，不是代码依赖
 *
 * 规范插件需要"层间位移角"这类体系指标，但指标只有特化插件算得出。若规范插件
 * `import` 特化插件，依赖就变成代码，插件数 N×M 立刻复现；把需求写成 id 数组，
 * 就只是一条**可查询的事实**：
 *
 *  - 特化提供指标、规范消费指标，两个包互不 import；
 *  - 缺提供者时能精确说出"缺哪个 id、建议装哪个插件"，而不是运行到一个 `undefined`；
 *  - 同一套规范插件可以挂到任何提供该指标的结构类型上（多高层 + GB、桥梁 + GB 桥规…）。
 *
 * 注意：**匹配不在这里做**。`runChecks` 只负责把 `ctx.metric(id)` 交给 spec，
 * 由 spec 决定"缺指标"如何表述（通常是 `skipped` + 建议装配的插件）。
 * 理由见 {@link CheckContext.metric}。
 */

import { createDisposable } from '@building-in-one/bio-core'
import type { Disposable } from '@building-in-one/bio-core'

import type { ProjectDocumentV8 } from './document.ts'
import type { AnalysisModel } from './model.ts'
import type { MetricResult, MetricTarget } from './metrics.ts'
import type { SolveResult } from './solver.ts'

/**
 * 一次验算能读到的全部输入。
 *
 * 三个字段缺一不可，原因是它们各自回答一个不同的问题：
 *
 *  - `document`：工程语义（构件种类、分组、项目声明了哪些规范）；
 *  - `model`：几何与自由度布局——`result` 里的位移是**按 dof 下标的扁平数组**，
 *    没有结点坐标就无法把它归到分组/构件（与 `MetricSpec.compute` 同理）；
 *  - `result`：实际算出来的位移/内力（及其 `provenance`）。
 *
 * 调用方保证 `model` 与 `result` 来自**同一次**求解：`result` 的 `provenance.inputHash`
 * 是"这份结果对应哪份输入"的唯一凭据。实现必须是**只读**的：不得改文档、不得改结果
 * （ADR-0018 §七：验算是判断，不是产物）。
 */
export interface CheckContext {
  readonly document: ProjectDocumentV8
  readonly model: AnalysisModel
  readonly result: SolveResult
  /**
   * 构件 → 单元 id，**按沿杆长 i→j 的顺序**；做"整根构件内力包络"的判据用它。
   *
   * ## 为什么需要它
   *
   * 一张常截面构件通常只有一个单元，但以下三种情况都会把**一根构件**派生为
   * **多个**单元：`taper`（按桩号 + `taperSegments` 细分）、`segments > 1`
   * （构件级等分）、以及只导荷虚面按 45° 折点把梁切开。此时只给
   * {@link AnalysisModel} 是不够的：单元端点在 `model` 里，判据理论上可以按
   * 几何关系重找，但"哪几个单元属于同一根构件、谁在前谁在后"是**派生的知识**；
   * 靠端点坐标 + sectionId 反推只能唯一认出单段构件，多段构件会退化成
   * "只取首段"或"整根跳过"——前者静默漏掉跨内极值，后者让多段构件永远验不了。
   *
   * ## 顺序与 id 的契约
   *
   * - 数组顺序就是沿杆长 i→j 的顺序：第 0 个单元含构件 i 端，最后一个含 j 端；
   * - id 必须指向 `model.elements` 里的单元（同一份派生结果），不得跨模型使用；
   * - 同一次求解绑定：`result.provenance.inputHash` 对应当前 `model`，本表也必须
   *   来自**同一份**派生结果，否则判据会把端力配到别的单元上。验算实现应逐段
   *   核对单元存在且是 `frame3d*`，对不上就显式跳过（不猜）。
   *
   * ## 为什么是可选
   *
   * `CheckContext` 是公开契约（CLI / 第三方工具 / 单测都可能自行构造）。没有
   * 派生结果时这个字段只能缺省；此时判断多段构件的判据必须产出
   * `skipped` + 可操作原因（"请由编排层传入派生结果的 memberToElements"），
   * **不得**退回"只验第一段"——那会把"没算全"显示成"算过了"（ADR-0018 §八）。
   * 单段构件仍可用端点几何在 `model` 上定位，不受此字段影响。
   */
  readonly memberElements?: ReadonlyMap<number, readonly number[]>
  /**
   * 按 id 取指标；**未登记返回空数组（不要抛）**。
   *
   * 为什么是空数组而不是异常：缺指标提供者（没装特化插件）是一种**正常的装配状态**，
   * 不是程序错误。抛异常会把"缺一个插件"变成"整个验算跑不了"，而且调用方拿不到
   * "缺的是哪个 id"这类可操作信息。
   *
   * 但空数组**不等于**"这条验算不存在"，更不等于通过：spec 必须把它写成一条
   * `skipped` + `skipReason`（见 {@link CheckSpec.evaluate} 与
   * {@link runChecks} 对"spec 什么都没产出"的拒绝）。
   *
   * 同一个 id 在一次验算里可能被多条 spec 索取，调用方可以缓存结果；
   * 因此实现必须**纯**（同样的输入给同样的结果），不得有副作用。
   */
  metric(id: string): readonly MetricResult[]
}

/**
 * 三态判据结论。
 *
 * 不是布尔：`skipped` 既不是"通过"也不是"不通过"。见文件头决策二。
 */
export type CheckVerdict = 'pass' | 'fail' | 'skipped'

/**
 * 一条判据结论。
 *
 * 一条验算（{@link CheckSpec}）通常产出多条：每个被验算的实体 × 每个观测工况一条。
 * 它们共享 `checkId` 与 `codeVersion`（同一版条文），但 `target/caseName/demand/capacity`
 * 各不相同——这正是不能只给一个总布尔的原因。
 *
 * 字段是**自描述**的：把 `CheckResult[]` 单独导出成 JSON 也能进计算书，
 * 不依赖 `CheckSpec` 表还在内存里（因此 `codeVersion` 在每条结果上重复一份，
 * 由 {@link runChecks} 强制与 spec 一致）。
 *
 * ## 单条三态 → 汇总三态（`pass/fail/skipped` → `pass/fail/none`）
 *
 * 这里和 {@link CheckSummary.verdict} 是**两套枚举**，别混用：
 *
 *  - 任一 `fail` → 汇总 `fail`（有明确不满足，总体不能算过）；
 *  - 无 `fail`、至少一条 `pass` → 汇总 `pass`（跳过项不否决通过，但 `skipped` 计数必须可见）；
 *  - 没有一条 `pass` 也**没有一条 `fail`**（`total === 0` 或**全部 `skipped`**）→ 汇总 `none`。
 *
 * 汇总层为什么没有 `skipped`：`skipped` 是**单条判据**的状态，汇总要回答的是
 * "这次验算能不能算通过"。全跳过 = 一条都没验成 = "没有结论"，用 `none` 表达，
 * 绝不能写成 `pass`。这个映射只由 {@link summarizeChecks} 做（`every()` 对空数组
 * 返回 `true`，正是要杀的那类静默通过）。
 */
export interface CheckResult {
  /**
   * 产出这条结论的验算标识。
   *
   * 必须等于 `CheckSpec.id`：编排层的 `checkIds` 过滤、按条文聚合与界面分组
   * 都以它为键。{@link runChecks} 会强制这个一致性——不一致会让"这条结论属于
   * 哪条条文"静默错位。
   */
  readonly checkId: string
  readonly verdict: CheckVerdict
  /** 判据的文字说明，如 `框架结构层间位移角 ≤ 1/550`。要能单独读懂。 */
  readonly criterion: string
  /**
   * 算不出来的原因（`skipped` 时**必填**）。
   *
   * 写给用户看：说明缺什么、怎么补（装哪个插件、补哪个数据）。
   * {@link runChecks} 会拒绝没有原因的 skipped。
   */
  readonly skipReason?: string
  /**
   * 作用（需求），如实际层间位移角。
   *
   * 与 {@link capacity} 一起构成可复算的计算书条目；纯定性条文可不填这两个字段，
   * 但只要填了就必须是有限数值（NaN/Infinity 说明指标没真正算出来，应当作跳过上报）。
   */
  readonly demand?: number
  /** 抗力（能力），如限值 1/550。 */
  readonly capacity?: number
  /**
   * 作用与抗力的单位说明，如 `rad`、`m`、`N`。
   *
   * 两者必须同单位（否则 demand/capacity 根本不能比较），所以一个字段同时说明两者；
   * 纯定性判据没有这对数值时省略。
   */
  readonly unit?: string
  /** 被验算的实体（楼层分组 / 构件）。与工况无关，工况在 {@link caseName}。 */
  readonly target?: MetricTarget
  /**
   * 观测工况名，原样取自 `SolveResult.cases` 的键。
   *
   * 与工况无关的判据（如构造要求）不填这个字段，不是填空串。
   */
  readonly caseName?: string
  /**
   * 条文依据与计算输入快照，用于追溯与复算。
   *
   * 至少应包含：限值/系数的取值、所用指标的 id、以及（由编排层补上的）`inputHash`。
   * 只放**影响结论**的输入；不要塞整个文档。
   */
  readonly inputs: Readonly<Record<string, unknown>>
  /** 规范版本/修订号；必须与 `CheckSpec.codeVersion` 一致。 */
  readonly codeVersion: string
}

/**
 * 一条条文验算。
 *
 * 由规范插件提供（`bio-plugin-norm-*`），登记进 `ctx.structChecks`。
 * 核心不认识任何具体条文，只负责按 id 取指标、调用 `evaluate`、收集三态结论
 * （ADR-0018 §三：核心不含条文文本/系数表——著作权 + 修订频率）。
 */
export interface CheckSpec {
  /** 全局唯一标识，如 `gb50011-2010.5.5.1`。同时是所有产出的 `checkId`。 */
  readonly id: string
  /** 界面与计算书里显示的名字，如 `多高层层间位移角限值`。 */
  readonly label: string
  /** 规范标识，如 `GB 50011-2010`。 */
  readonly code: string
  /** 版本/修订号，如 `2016 修订版`。写进每条结果的 `codeVersion`。 */
  readonly codeVersion: string
  /**
   * 依赖的指标 id。
   *
   * 这是**数据**：核心与规范插件都不 import 特化插件，只在运行时按 id 索取
   * （见文件头决策三）。声明它是为了让"这条验算在当前 profile 里能不能跑"
   * 成为可查询、可汇总的事实（ADR-0018 §四）。
   */
  readonly requiresMetrics: readonly string[]
  /**
   * 求出全部判据，**每个被验算的实体/工况一条**。
   *
   * 实现约定：
   *
   *  - 只读：不得改文档、IR 或结果（ADR-0018 §七）；
   *  - **不许静默**：缺指标、缺数据时必须产出 `skipped` + `skipReason`，
   *    而不是返回空数组或抛异常；
   *  - **至少一条**：返回空数组会被 {@link runChecks} 拒绝——"这条验算什么都没查"
   *    必须作为一条显式跳过被界面看见；
   *  - 每条结果的 `checkId` / `codeVersion` 必须与本 spec 一致（执行边界强制）。
   *
   * 返回顺序就是展示顺序：先实体（楼层/构件），再工况，或按实现自己有意义的口径，
   * 但要**稳定**（同样的输入给同样的顺序），否则计算书里的条目会每次不同。
   */
  evaluate(ctx: CheckContext): readonly CheckResult[]
}

/**
 * 验算规格注册表。
 *
 * 与 `MetricRegistry` 同构：规范插件登记规格，编排层按 id 过滤与调用。
 * 注册表本身不认识条文，也不做去重之外的任何解释。
 */
export class CheckRegistry {
  readonly #specs = new Map<string, CheckSpec>()

  /**
   * 登记一条验算规格。
   *
   * @throws 同一 id 已被登记时抛出：两条条文共用一个 id，`checkIds` 过滤与
   *         按条文聚合都会指向错误的实现，结论不可复现。
   */
  register(spec: CheckSpec): Disposable {
    if (this.#specs.has(spec.id)) {
      throw new Error(`验算规格已登记: ${spec.id}`)
    }
    this.#specs.set(spec.id, spec)
    return createDisposable(() => {
      this.#specs.delete(spec.id)
    })
  }

  get(id: string): CheckSpec | undefined {
    return this.#specs.get(id)
  }

  has(id: string): boolean {
    return this.#specs.has(id)
  }

  /** 全部已登记规格，**按注册顺序**（也是默认的验算与展示顺序）。 */
  list(): readonly CheckSpec[] {
    return [...this.#specs.values()]
  }
}

/**
 * 按 spec 求出全部判据；`specs` 顺序即输出顺序。
 *
 * 顺序刻意**只由 specs 决定**（spec 内部顺序由 `evaluate` 决定）：调用方按
 * `checkIds` 过滤时不该顺带改变条文顺序，否则同一个项目每次导出的计算书条目顺序
 * 都不同，diff 与审查都没法做。
 *
 * 执行边界强制下列契约不变量（违反即抛错，因为它们都是**插件实现错误**，
 * 不是用户数据问题；静默容忍会让错误带着"看起来正常"的结论流到计算书里）：
 *
 *  1. 每条结果的 `checkId === spec.id`；
 *  2. 每条结果的 `codeVersion === spec.codeVersion`；
 *  3. `skipped` 必须带非空 `skipReason`，非 `skipped` 不得带 `skipReason`；
 *  4. `demand/capacity` 只要出现就必须是有限数值；
 *  5. 每条 spec 至少产出一条结果（"什么都没查"不能表现为无输出）。
 *
 * `evaluate` 自身抛出的异常会被包一层再抛：消息里带 spec id，保留原始 `cause`，
 * 否则一次插件 bug 只会留下一条不知道来自哪条条文的堆栈。
 *
 * 本函数是**纯**的：不读注册表、不碰全局状态，CLI / 工具表 / 界面都能直接调用。
 */
export function runChecks(
  specs: readonly CheckSpec[],
  ctx: CheckContext,
): readonly CheckResult[] {
  const results: CheckResult[] = []

  for (const spec of specs) {
    let produced: readonly CheckResult[]
    try {
      produced = spec.evaluate(ctx)
    } catch (error) {
      throw new Error(
        `验算规格 ${JSON.stringify(spec.id)}（${spec.label}）在 evaluate 中抛错：${describeError(error)}。` +
          '验算遇到缺数据时应返回 skipped + skipReason 并继续，而不是抛异常——' +
          '一条条文的实现问题不该让同一批的其他验算也出不来。',
        { cause: error },
      )
    }

    if (produced.length === 0) {
      throw new Error(
        `验算规格 ${JSON.stringify(spec.id)}（${spec.label}）没有产出任何判据。` +
          '它可能什么都没查（缺指标、缺数据、没有适用实体），但这必须显式表达：' +
          '请返回至少一条 skipped + skipReason（说明缺什么、怎么补），而不是空数组；' +
          '"没算"在界面上必须看得见（ADR-0018 §八）。',
      )
    }

    for (const [index, result] of produced.entries()) {
      requireConsistentResult(spec, result, index)
    }
    results.push(...produced)
  }

  return results
}

/**
 * 一次验算的**汇总**。
 *
 * 三态 + 计数，而不是一个布尔或一个"最差项"：ADR-0018 §八 要求界面显示
 * 「12 项验算：9 通过、1 不通过、2 跳过」——只报失败项会让人以为其余都通过了，
 * 而其中可能有根本没算的。
 */
export interface CheckSummary {
  /** 这次实际跑了多少条判据（0 表示没有任何规范插件产出结论）。 */
  readonly total: number
  readonly pass: number
  readonly fail: number
  readonly skipped: number
  /**
   * 总体结论。
   *
   * **`'none'` 不是 `'pass'`**：它表示"没有任何一条判据成立为通过"——
   * 可能是没装规范插件（`total === 0`），也可能全部跳过（缺指标/缺数据）。
   * 理由见 {@link summarizeChecks}。
   */
  readonly verdict: 'none' | 'pass' | 'fail'
}

/**
 * 把一批判据汇总成可展示的结论。
 *
 * ## 映射（单条 → 汇总）
 *
 * 入参的 `CheckResult.verdict`（`pass/fail/skipped`）与返回的
 * {@link CheckSummary.verdict}（`pass/fail/none`）**不是同一套枚举**：
 * 单条的 `skipped` 不原样冒泡，而是汇进 "没有结论"。具体映射见
 * {@link CheckResult} 的"单条三态 → 汇总三态"；一句话——
 * 任一 `fail` 得 `fail`，无 `fail` 且有 `pass` 得 `pass`，
 * 连一条 `pass`/`fail` 都没有（空集或全 `skipped`）得 `none`。
 *
 * ## 为什么需要它：`every` 对空数组返回 `true`
 *
 * 汇总界面最自然的写法是 `results.every((r) => r.verdict === 'pass')`。
 * 对空数组它返回 **`true`**，于是"一项验算都没跑"会被渲染成"全部通过"——
 * 这正是 ADR-0018 §八 要杀的那类静默通过（"没算"与"通过"在界面上长得一样）。
 * 汇总必须由**知道总数**的函数来做，`verdict` 才有地方表达"没有结论"。
 *
 * ## 判定表
 *
 * | 情况 | `verdict` | 理由 |
 * |---|---|---|
 * | `total === 0` | `'none'` | 没装规范插件/一条条文都没跑，没有结论可言 |
 * | 任一 `fail` | `'fail'` | 有明确不满足，总体不能算过 |
 * | 有 `pass`、无 `fail` | `'pass'` | 至少验成了一些；**跳过项不否决通过**，但 `skipped` 计数必须显示出来 |
 * | 全部 `skipped` | `'none'` | 一条都没验成——"无法判断"不等于"满足" |
 *
 * 全部跳过的情形要单独说清楚：`total > 0` 但 `pass === 0 && fail === 0` 时
 * 返回 `'none'` 而不是 `'pass'`。跳过意味着**缺数据或无法判断**（缺指标、
 * 楼层为空、模型不完整），工程上"无法判断"绝不能被读成"满足规范"。
 * 一个项目只因缺插件而全跳过、却显示"通过"，比直接报错危险得多。
 *
 * 纯函数：不读注册表，CLI / 工具表 / 界面共用同一段判定，避免每个调用点
 * 各写一份 `every(...)` 而各自漏掉空数组这个坑。
 */
export function summarizeChecks(results: readonly CheckResult[]): CheckSummary {
  let pass = 0
  let fail = 0
  let skipped = 0
  for (const result of results) {
    if (result.verdict === 'pass') pass += 1
    else if (result.verdict === 'fail') fail += 1
    else skipped += 1
  }

  const total = results.length
  let verdict: CheckSummary['verdict']
  if (total === 0) {
    verdict = 'none'
  } else if (fail > 0) {
    verdict = 'fail'
  } else if (pass > 0) {
    verdict = 'pass'
  } else {
    // total > 0 且没有任何通过/不通过：全部是 skipped。
    verdict = 'none'
  }

  return { total, pass, fail, skipped, verdict }
}

/** 一条结果的契约一致性；问题一次列全，避免改一个报一个。 */
function requireConsistentResult(spec: CheckSpec, result: CheckResult, index: number): void {
  const position = `第 ${index + 1} 条结果`
  const problems: string[] = []

  if (result.checkId !== spec.id) {
    problems.push(
      `checkId=${JSON.stringify(result.checkId)}，应等于 spec.id=${JSON.stringify(spec.id)}` +
        '（checkIds 过滤与按条文聚合都以 checkId 为键）',
    )
  }
  if (result.codeVersion !== spec.codeVersion) {
    problems.push(
      `codeVersion=${JSON.stringify(result.codeVersion)}，应等于 spec.codeVersion=` +
        `${JSON.stringify(spec.codeVersion)}（结论必须能单独追溯到唯一一版条文）`,
    )
  }

  if (result.verdict === 'skipped') {
    if (result.skipReason === undefined || result.skipReason.trim().length === 0) {
      problems.push('verdict=skipped 但 skipReason 为空（跳过必须说明原因与补法，不许静默）')
    }
  } else if (result.skipReason !== undefined) {
    problems.push(
      `verdict=${result.verdict} 却带了 skipReason=${JSON.stringify(result.skipReason)}` +
        '（只有 skipped 可以有原因，否则结论与解释自相矛盾）',
    )
  }

  for (const key of ['demand', 'capacity'] as const) {
    const value = result[key]
    if (value !== undefined && !Number.isFinite(value)) {
      problems.push(
        `${key}=${String(value)} 不是有限数值：指标没真正算出值时应产出 skipped，` +
          '而不是带着 NaN/Infinity 让判据看起来算过了',
      )
    }
  }

  if (problems.length === 0) return
  throw new Error(
    `验算规格 ${JSON.stringify(spec.id)}（${spec.label}）的${position}不符合契约：\n` +
      problems.map((problem) => `- ${problem}`).join('\n') +
      '\n这是规范插件实现的错误（不是数据问题），请修正该 CheckSpec 的 evaluate 返回值。',
  )
}

/** 错误转一行文本：`String(error)` 对 `{ toString: () => '' }` 之类的值会给出空串。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法格式化的错误>'
  }
}
