/**
 * `gb50068-auto` —— GB 50068 / GB 50009 常用系数的**参考**自动组合生成器。
 *
 * 这是"自动组合生成"契约（`bio-struct-analysis/combinations.ts`）的第一个真实实现：
 * 按荷载**样式种类**给出一套常用的承载能力/正常使用组合，供规范插件后续版本替换
 * 或扩展。它只做**能确定的部分**——不能确定系数的地方写 `notes` 并跳过，
 * 绝不编一个看起来合理的数（ADR-0017 §三：核心不含条文，系数归规范插件）。
 *
 * ## 系数表：**常用值，不是规范表**
 *
 * | 符号 | 取值 | 用途 | 来源口径 |
 * |---|---|---|---|
 * | γG | 1.3 | 永久荷载分项系数（不利） | GB 50068-2018 基本组合 |
 * | γQ | 1.5 | 可变荷载分项系数 | GB 50068-2018 |
 * | ψc(活) | 0.7 | 活载作为**伴随**可变荷载 | GB 50009-2012 住宅/办公常用 |
 * | ψc(风) | 0.6 | 风作为伴随可变荷载 / 标准组合里的风 | GB 50009-2012 |
 * | ψc(雪) | 0.7 | 雪作为伴随可变荷载 | GB 50009-2012 常用 |
 * | ψq(活) | 0.6 | 准永久组合里的活载 | 本期住宅/办公常用值 |
 *
 * **这是常用值不是规范表。** 真实工程要按结构类型、工程类别、地区取值：
 * GB 50009-2012 的楼面活荷载按类别分档、雪压按分区、风压按重现期，
 * 都会改变 ψc / ψq。**按工程类别取值请用规范插件后续版本**；本生成器的作用
 * 是把"样式 → 组合"的机制跑通并用一组可复核的常用值固定下来，不是替代条文。
 *
 * 系数乘积一律写成**精确十进制字面量**（`γQ × ψc` 用 `1.05` / `0.9`），
 * 不写成 `1.5 * 0.7`：IEEE-754 下后者是 `1.0499999999999998`，
 * 会让文档里出现无法解释的尾差，计算书与对拍都不好核对。
 *
 * ## 生成口径（本期）
 *
 * 设 D = 全部 `dead` 样式、V = 全部 `live`/`wind`/`snow` 样式：
 *
 *  - **基本组合（fundamental）**：每个 V 中的样式 Vₗ 各一条
 *    `1.3·D + 1.5·Vₗ + Σ_{V≠Vₗ} 1.5·ψc(V)·V`；
 *    即"以 Vₗ 为主导可变荷载"，其余可变荷载按组合值系数伴随。
 *  - **标准组合（characteristic）**：`1.0·D + 1.0·活 + 0.6·风`（本期固定口径，
 *    要求恰好一个活载样式；多个活载样式时无法确定"哪个是主导活载"→ 跳过并记 notes）。
 *  - **准永久组合（quasi-permanent）**：`1.0·D + Σ 0.6·活`（要求至少一个活载样式）。
 *  - 雪荷载本期只进入基本组合：准永久组合需要**分区**的 ψq，标准组合本期口径
 *    未纳入雪，都记 notes。
 *
 * ## 工况从哪来
 *
 * 组合引用的是**工况 id**（`caseId`），不是样式。所以生成前先找"只引用这个样式、
 * 系数为 1"的工况（`findSinglePatternCase`）。找不到就记 notes 并跳过引用它的组合——
 * 猜一个"引用多个样式、其中一个是 1"的工况会把别的荷载一起带进组合，
 * 改一个样式就在用户不知情时改变组合内容。
 *
 * ## 不做什么（本期）
 *
 *  - **不按工程类别/地区取 ψ**：只有上面这一组常用值；
 *  - **不做抗震组合**：需要地震作用本身（反应谱/等效静力），不是"系数排一排"；
 *  - **不做包络**：包络属于结果层（ADR-0020 §九），生成器只产出文档层组合；
 *  - **不做偶然组合**：偶然荷载与 `accidental` 系数本期没有可确定的取值。
 *
 * 许可证：本文件只写常用系数与组合口径，不抄规范表格正文（ADR-0004）。
 */

import { Service } from '@building-in-one/bio-sdk'
import type { Context } from '@building-in-one/bio-sdk'
import { findSinglePatternCase } from '@building-in-one/bio-struct-analysis'
import type {
  CombinationGeneration,
  CombinationGeneratorSpec,
  DocumentLoadCase,
  DocumentLoadCombination,
  LoadCaseKind,
  LoadPatternV7,
  ProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
// 空类型导入：`ctx.structCombinationGenerators` 的类型由 workbench 的
// `declare module 'cordis'` 提供。`import type` 在运行时被擦除，所以本插件
// **不**在运行时依赖 workbench——装配时槽位由装配根创建，本插件只 inject 名字。
import type {} from '@building-in-one/bio-plugin-struct-workbench'

/** 生成器 id（调用方 `generateCombinations('gb50068-auto')`）。 */
export const GB50068_AUTO_GENERATOR_ID = 'gb50068-auto'

/** 可变荷载种类（本期参与组合的三类）。 */
const VARIABLE_KINDS = ['live', 'wind', 'snow'] as const
type VariableKind = (typeof VARIABLE_KINDS)[number]

/**
 * 基本组合里**伴随**可变荷载的系数：`γQ × ψc`。
 *
 * 写成字面量而不是乘积，避免 `1.5 * 0.7 = 1.0499999999999998` 这类尾差
 * （见文件头"系数表"）。三个数都由 `1.5 × ψc` 算得：活 1.05、风 0.90、雪 1.05。
 */
const ACCOMPANYING_FACTOR: Readonly<Record<VariableKind, number>> = {
  live: 1.05,
  wind: 0.9,
  snow: 1.05,
}

/** 分项系数。 */
const PERMANENT_FACTOR = 1.3
const VARIABLE_FACTOR = 1.5

/** 标准组合：`1.0·恒 + 1.0·活 + 0.6·风`。 */
const CHARACTERISTIC_FACTOR = {
  permanent: 1,
  live: 1,
  wind: 0.6,
} as const

/** 准永久组合：`1.0·恒 + 0.6·活`。 */
const QUASI_PERMANENT_FACTOR = {
  permanent: 1,
  live: 0.6,
} as const

/**
 * 写进每次 `notes` 的系数声明。
 *
 * 用户看到组合时最该知道的不是"生成了几条"，而是"用了哪组系数、它是不是规范表"。
 * 这句话必须随结果走，而不是只躺在源码注释里。
 */
const COEFFICIENT_NOTE =
  '系数取值（本期硬编码的常用值，**不是规范表**）：γG=1.3、γQ=1.5、' +
  'ψc(活)=0.7、ψc(风)=0.6、ψc(雪)=0.7、ψq(活)=0.6；' +
  '按工程类别/地区取值请用规范插件后续版本。'

/** 可变荷载种类守卫。 */
function isVariableKind(kind: LoadCaseKind): kind is VariableKind {
  return (VARIABLE_KINDS as readonly string[]).includes(kind)
}

/** 组合名（带主导样式名，便于用户核对"哪条是哪条"）。 */
function fundamentalName(leading: LoadPatternV7): string {
  return `基本组合：${leading.name} 主导`
}

/** 恒载/可变荷载的分组结果。 */
interface PatternGroups {
  readonly dead: readonly LoadPatternV7[]
  readonly variables: readonly (LoadPatternV7 & { readonly kind: VariableKind })[]
}

/**
 * 按种类分组；**不认识的种类不丢声音**：记一条 notes 说明它不参与本期组合。
 *
 * 运行时 `doc.patterns` 可能来自手改 JSON（不是数组）——生成器不能因此抛异常
 * （契约要求纯函数、不抛业务异常），按空表处理即可。
 */
function groupPatterns(
  patterns: readonly LoadPatternV7[],
  notes: string[],
): PatternGroups {
  const dead: LoadPatternV7[] = []
  const variables: (LoadPatternV7 & { readonly kind: VariableKind })[] = []
  const ignored: LoadPatternV7[] = []

  for (const pattern of patterns) {
    if (pattern.kind === 'dead') {
      dead.push(pattern)
    } else if (isVariableKind(pattern.kind)) {
      // 断言说明：`isVariableKind` 是类型守卫，运行时已确认 kind 属于三类之一；
      // 这里把"已确认的事实"还给 TypeScript，避免在调用处反复断言 `kind as VariableKind`。
      variables.push(pattern as LoadPatternV7 & { readonly kind: VariableKind })
    } else {
      ignored.push(pattern)
    }
  }

  if (ignored.length > 0) {
    notes.push(
      '本期只处理恒载 / 活载 / 风载 / 雪载样式；以下样式不参与自动组合：' +
        ignored
          .map((pattern) => `${pattern.name}（${String(pattern.kind)}，id ${pattern.id}）`)
          .join('、') +
        '。',
    )
  }
  return { dead, variables }
}

/**
 * 一条组合的构造器：把缺失的样式收集起来，**任何缺失都不生成半条组合**。
 *
 * 生成器不抛异常，所以"缺工况"必须表现为"这条组合没有生成 + 一条可读 notes"，
 * 而不是一条引用了 `undefined` 的分项（那会让 `validateCombinationGeneration`
 * 在调用方边界上失败，错误却指向生成器内部）。
 */
class CombinationBuilder {
  readonly #factors: Record<string, number> = {}
  readonly #missing: LoadPatternV7[] = []
  readonly #caseOf: ReadonlyMap<number, string>

  constructor(caseOf: ReadonlyMap<number, string>) {
    this.#caseOf = caseOf
  }

  /** 加入一个样式的分项；没有对应工况时记下来，不写分项。 */
  add(pattern: LoadPatternV7, factor: number): this {
    const caseName = this.#caseOf.get(pattern.id)
    if (caseName === undefined) {
      this.#missing.push(pattern)
    } else {
      // 同一工况被两个样式映射到时系数相加：v4 的组合是"工况名 → 系数"，
      // 重复键会互相覆盖，所以必须先合并（v3 的数组形式靠调用方保证不重复）。
      this.#factors[caseName] = (this.#factors[caseName] ?? 0) + factor
    }
    return this
  }

  /** 缺失的样式（调用方据此写 notes 并跳过整条组合）。 */
  get missing(): readonly LoadPatternV7[] {
    return this.#missing
  }

  /** 构造分项；没有缺失时才有意义。 */
  get factors(): Readonly<Record<string, number>> {
    return this.#factors
  }
}

/** 缺失样式的可读清单。 */
function describeMissing(missing: readonly LoadPatternV7[]): string {
  return missing.map((pattern) => `${pattern.name}（id ${pattern.id}）`).join('、')
}

/**
 * 生成全部组合；纯函数，返回结果而不写文档。
 *
 * 顺序稳定：基本组合按**文档里可变样式的顺序**逐条，然后标准组合，最后准永久组合。
 * 同样输入给同样顺序，生成结果才能 diff。
 */
function generate(doc: ProjectDocumentV8): CombinationGeneration {
  const notes: string[] = [COEFFICIENT_NOTE]
  const problems: string[] = []

  const patterns: readonly LoadPatternV7[] = Array.isArray(doc.patterns) ? doc.patterns : []
  const loadCases: readonly DocumentLoadCase[] = Array.isArray(doc.loadCases)
    ? doc.loadCases
    : []
  const { dead, variables } = groupPatterns(patterns, notes)

  if (dead.length === 0) {
    problems.push(
      '没有任何恒载样式（kind === "dead"）：自动组合至少需要一组恒载，' +
        '否则生成的每条组合都缺少永久作用。请先建一组恒载样式（通常带自重系数 1）。',
    )
  }
  if (variables.length === 0) {
    problems.push(
      '没有可变荷载样式（活载 / 风载 / 雪载）：只有恒载无法生成承载能力 / 正常使用组合。' +
        '请先建活载、风载或雪载样式。',
    )
  }
  if (problems.length > 0) {
    return { combinations: [], notes, problems }
  }

  // ── 每种样式找"只引用它、系数为 1"的工况 ────────────────────────
  const caseOf = new Map<number, string>()
  for (const pattern of [...dead, ...variables]) {
    const caseName = findSinglePatternCase(loadCases, pattern.name)
    if (caseName === undefined) {
      notes.push(
        `没有与样式 ${pattern.name}（id ${pattern.id}）一一对应的工况（只引用它、且系数为 1），` +
          '无法生成引用它的组合。请为该样式单独建一个系数 1 的工况。',
      )
    } else {
      caseOf.set(pattern.id, caseName)
    }
  }

  const combinations: DocumentLoadCombination[] = []
  /** 已用过的组合名：样式重名时生成器自己也要挡住，不能把责任全推给调用方。 */
  const usedNames = new Set<string>()
  const push = (combination: DocumentLoadCombination): void => {
    if (usedNames.has(combination.name)) {
      notes.push(
        `跳过多生成的一条同名组合「${combination.name}」：` +
          '样式名重复会让组合重名，而结果按组合名索引会互相覆盖。请把样式改成不同的名字。',
      )
      return
    }
    usedNames.add(combination.name)
    combinations.push(combination)
  }

  // ── 1. 基本组合：每个可变样式各主导一条 ─────────────────────────
  for (const leading of variables) {
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, PERMANENT_FACTOR)
    builder.add(leading, VARIABLE_FACTOR)
    for (const other of variables) {
      if (other.id === leading.id) continue
      builder.add(other, ACCOMPANYING_FACTOR[other.kind])
    }

    if (builder.missing.length > 0) {
      notes.push(
        `跳过基本组合「${fundamentalName(leading)}」：它引用的样式 ` +
          `${describeMissing(builder.missing)} 没有单样式工况，缺任何一项都会让组合不完整。`,
      )
      continue
    }
    push({
      name: fundamentalName(leading),
      kind: 'linear-add',
      // 规范类别：生成器知道这条属于哪种组合——不写的话文档层只会给 warning，
      // 出计算书时无法声明依据（P3 新增字段）。
      category: 'fundamental',
      factors: builder.factors,
    })
  }

  // ── 2. 标准组合：1.0 恒 + 1.0 活 + 0.6 风 ──────────────────────
  const livePatterns = variables.filter((pattern) => pattern.kind === 'live')
  const windPatterns = variables.filter((pattern) => pattern.kind === 'wind')
  if (livePatterns.length === 0) {
    notes.push(
      '没有活载样式，未生成标准组合（本期标准组合口径为 1.0 恒 + 1.0 活 + 0.6 风，' +
        '主导可变荷载必须是活载）。',
    )
  } else if (livePatterns.length > 1) {
    notes.push(
      `有 ${livePatterns.length} 个活载样式（${livePatterns.map((p) => p.name).join('、')}），` +
        '无法确定标准组合里"哪个活载取 1.0"：本期未生成标准组合。' +
        '请合并成一个活载样式，或等规范插件后续版本按工程类别处理。',
    )
  } else {
    const live = livePatterns[0]
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, CHARACTERISTIC_FACTOR.permanent)
    if (live !== undefined) builder.add(live, CHARACTERISTIC_FACTOR.live)
    for (const pattern of windPatterns) builder.add(pattern, CHARACTERISTIC_FACTOR.wind)

    if (builder.missing.length > 0) {
      notes.push(
        `跳过标准组合：它引用的样式 ${describeMissing(builder.missing)} 没有单样式工况。`,
      )
    } else {
      push({
        name: '标准组合：恒+活（+0.6 风）',
        kind: 'linear-add',
        category: 'characteristic',
        factors: builder.factors,
      })
    }

    const snowPatterns = variables.filter((pattern) => pattern.kind === 'snow')
    if (snowPatterns.length > 0) {
      notes.push(
        '标准组合本期口径为 1.0 恒 + 1.0 活 + 0.6 风，**未纳入雪载**：' +
          `雪样式 ${snowPatterns.map((p) => p.name).join('、')} 需要按规范全量组合时请用后续版本。`,
      )
    }
  }

  // ── 3. 准永久组合：1.0 恒 + Σ 0.6 活 ──────────────────────────
  if (livePatterns.length === 0) {
    notes.push(
      '没有活载样式，未生成准永久组合（本期准永久组合口径为 1.0 恒 + ψq·活，' +
        '且只给出住宅/办公活载的 ψq=0.6）。',
    )
  } else {
    const builder = new CombinationBuilder(caseOf)
    for (const pattern of dead) builder.add(pattern, QUASI_PERMANENT_FACTOR.permanent)
    for (const live of livePatterns) builder.add(live, QUASI_PERMANENT_FACTOR.live)

    if (builder.missing.length > 0) {
      notes.push(
        `跳过准永久组合：它引用的样式 ${describeMissing(builder.missing)} 没有单样式工况。`,
      )
    } else {
      push({
        name: '准永久组合：恒+活',
        kind: 'linear-add',
        category: 'quasi-permanent',
        factors: builder.factors,
      })
    }

    if (windPatterns.length > 0 || variables.some((pattern) => pattern.kind === 'snow')) {
      notes.push(
        '准永久组合本期只含恒载与活载：风、雪的准永久值系数按地区/重现期取值，' +
          '本期不编（风的 ψq 通常取 0，雪的 ψq 需按雪压分区）。',
      )
    }
  }

  if (combinations.length === 0) {
    notes.push(
      '本次没有生成任何组合：上面的 notes 已列出每条组合被跳过的原因' +
        '（通常是缺"每种样式一条、系数 1"的工况）。',
    )
  }

  return { combinations, notes, problems }
}

/**
 * `gb50068-auto` 生成器（规范插件登记进 `ctx.structCombinationGenerators`）。
 *
 * 导出常量而不是在构造函数里内联：让"这个插件提供哪个生成器"成为可 `import`
 * 的事实（测试、profile 清单与文档引用同一份）。
 */
export const GB50068_AUTO_GENERATOR: CombinationGeneratorSpec = {
  id: GB50068_AUTO_GENERATOR_ID,
  label: 'GB 50068 自动组合',
  code: 'GB 50068-2018',
  codeVersion: '2018',
  generate,
}

/**
 * 中国规范自动组合插件。
 *
 * 与 `NormCnPlugin`（验算）分开成两个插件、而不是塞进同一个：
 *
 *  - `NormCnPlugin` 的既有无障碍契约是"只 inject `structChecks`"（有测试锁定），
 *    组合生成是另一个槽位；改它的注入列表会让只装验算的 profile 也要有生成器表；
 *  - 两者都可以单独装载：只要验算不要自动组合，或反过来。
 *
 * 服务槽位名 `normCnCombinations` 只是"插件实例的占位"，**没有**在 `Context` 上
 * 声明类型：本插件不承诺服务面，唯一真相是 `ctx.structCombinationGenerators` 里
 * 那个生成器（与 `NormCnPlugin` / `LibraryCnPlugin` 同一写法）。
 *
 * 注销必须真的发生：热改配置/重载会重建插件实例，旧实例不注销登记就会撞
 * "组合生成器已登记"，表现为"改完配置插件起不来"，而根因在两轮之前。
 */
export class NormCnCombinationPlugin extends Service {
  static inject = ['structCombinationGenerators']

  constructor(ctx: Context) {
    super(ctx, 'normCnCombinations')

    const registered = ctx.structCombinationGenerators.register(GB50068_AUTO_GENERATOR)
    ctx.effect(() => () => registered())
  }
}

export default NormCnCombinationPlugin
