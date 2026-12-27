/**
 * 工具契约 —— 把插件能力描述成**模型与脚本可以调用**的形状。
 *
 * 为什么放在平台契约包，而不是某个插件里：见
 * [ADR-0016](../../docs/adr/0016-llm-as-caller.md)。一句话——
 * 契约先于模型：工具表是平台服务，模型、GUI、脚本、外部 agent 都是它的消费者。
 * 契约若长在插件里，第二个调用方出现时必然重写一遍。
 *
 * 四个刻意的设计：
 *
 * 1. **参数用 DSL 描述，不用手写 JSON Schema。**
 *    命令注册表已经有一份参数语义，再手写一份 JSON Schema 就是两份真相，
 *    漂移只是时间问题。DSL 的另一个好处是 `execute` 的 `args`
 *    可以从它**推导出 TypeScript 类型**（`InferArgs`），
 *    写错字段名在编译期就报错，而不是等模型填错参数才发现。
 *
 * 2. **规范值与呈现分离。**
 *    `execute` 只返回结构化的规范值，`output.render` 负责变成给人/模型看的话。
 *    这样程序化调用拿到的是 `{ created, removed, count }` 而不是一段散文——
 *    解析散文取 id 是这类系统最常见的隐性 bug。
 *
 * 3. **校验失败返回问题清单，不抛异常。**
 *    模型填错参数是**正常的领域结果**，不是异常。它需要看到
 *    "ids: 应为数组" 才能自我修正；抛异常会打断整批调用，且信息在栈里被吞掉。
 *    基础设施失败（执行体抛错）才走异常路径。
 *
 * 4. **登记不复制、重名直接失败。**
 *    登记借用调用方的只读定义（进程内不是序列化边界），热替换靠
 *    dispose 后再 register。两个插件抢同一个工具名是 bug——
 *    静默覆盖会让"到底谁在响应"变成不可知。
 */

import { createDisposable } from './disposable.ts'
import type { Disposable } from './disposable.ts'

/* ──────────────────────────── 调用方与执行上下文 ──────────────────────────── */

/**
 * 调用方类别。
 *
 * 这不是"权限"——权限由策略层判定（见 ADR-0016 §二）。它只是**事实记录**：
 * 审计、回放与"这次改动是谁要求的"都依赖它。
 */
export type ToolCaller =
  /** 人在界面上操作。 */
  | 'human'
  /** 脚本 / CI。 */
  | 'script'
  /** 模型发起的调用。 */
  | 'agent'

/** 一次执行的上下文。由装载方（执行器）构造并传下来。 */
export interface ToolExecution {
  /** 本次调用的标识，用于把日志、审计与结果对上。 */
  readonly callId: string
  /** 调用方类别。 */
  readonly caller: ToolCaller
  /**
   * 用户已经确认过不可恢复的操作。
   *
   * **只能由"问过用户"的一方置真**：它是能力，不是参数——
   * 放进 `args` 里，模型就能自己把自己放行。
   */
  readonly confirmed?: boolean
  /**
   * 本次调用所属的**项目 id**（可选，由宿主网关在带项目上下文的请求中传入）。
   *
   * 模型参数里可能也有一个同名字段，但工具不得从 `args` 读取它来决定写哪个
   * 项目；只有宿主在网关解析并验证后放进执行上下文的 projectId 才代表
   * “用户在哪个项目里发起了这次调用”。供 L2 项目文件工具使用（ADR-0084）。
   */
  readonly projectId?: string
}

/**
 * 工具的影响面：**决定要不要先问用户**。
 *
 * 判据是"用户能不能把数据拿回来"，不是"听起来危不危险"：
 *
 * | 值 | 含义 | 例子 |
 * |---|---|---|
 * | `read` | 不改任何东西 | 查询、求交 |
 * | `reversible` | 只改内存，撤销或重新读入即可恢复 | 改图元、改容器 |
 * | `irreversible` | 会写盘或删除，用户拿不回来 | 存盘、删文件 |
 *
 * 缺省是 `irreversible`——**故意不安全的方向**：漏标只会多问一次，
 * 不会静默写掉用户的文件。
 */
export type ToolImpact = 'read' | 'reversible' | 'irreversible'

/* ────────────────────────────── 参数 / 值 DSL ────────────────────────────── */

/** 所有参数共有的字段。 */
interface ValueBase {
  /** 给模型看的说明：这一项填什么。 */
  readonly description?: string
  /** 是否必填。缺省为**可选**——与"模型给出的字段越少越好"一致。 */
  readonly required?: boolean
}

/** 字符串参数，可用 `enum` 收窄为字面量集合。 */
export interface StringValue extends ValueBase {
  readonly type: 'string'
  readonly enum?: readonly string[]
}

/** 数值参数。`integer` 为真时拒绝小数（图元 id 常用）。 */
export interface NumberValue extends ValueBase {
  readonly type: 'number'
  readonly integer?: boolean
  readonly minimum?: number
  readonly maximum?: number
  readonly enum?: readonly number[]
}

/** 布尔参数。 */
export interface BooleanValue extends ValueBase {
  readonly type: 'boolean'
}

/** 数组参数。 */
export interface ArrayValue extends ValueBase {
  readonly type: 'array'
  readonly items: ValueSpec
}

/** 对象参数。`additionalProperties` 为假时拒绝未声明的键。 */
export interface ObjectValue extends ValueBase {
  readonly type: 'object'
  readonly properties: Readonly<Record<string, ValueSpec>>
  readonly additionalProperties?: boolean
}

/** 值描述：参数与输出共用的同一套形状。 */
export type ValueSpec = StringValue | NumberValue | BooleanValue | ArrayValue | ObjectValue

/** 参数表：名字 → 描述。 */
export type ParamShape = Readonly<Record<string, ValueSpec>>

/* ──────────────────────────── 从 DSL 推导类型 ──────────────────────────── */

/**
 * 由值描述推导 TypeScript 类型。
 *
 * `enum` 会推导成**字面量联合**，所以 `mode: { type: 'string', enum: ['trim', 'extend'] }`
 * 在 `execute` 里拿到的就是 `'trim' | 'extend'`——拼错一个字母编译期就红。
 * 这是模板字符串 schema 做不到的，也是"DSL 而非 JSON Schema"的兑现点。
 */
export type InferValue<S extends ValueSpec> =
  S extends { readonly type: 'string'; readonly enum: readonly (infer E extends string)[] }
    ? E
    : S extends { readonly type: 'string' }
      ? string
      : S extends { readonly type: 'number'; readonly enum: readonly (infer E extends number)[] }
        ? E
        : S extends { readonly type: 'number' }
          ? number
          : S extends { readonly type: 'boolean' }
            ? boolean
            : S extends { readonly type: 'array'; readonly items: infer I extends ValueSpec }
              ? readonly InferValue<I>[]
              : S extends { readonly type: 'object'; readonly properties: infer P extends ParamShape }
                ? InferArgs<P>
                : never

/**
 * 由输出声明推导 `execute` 的返回值类型，以及 `render` 收到的 `value` 类型。
 *
 * **为什么不从 `execute` 的返回类型反推 R？** 试过，不行：
 * `execute` 的入参类型 `InferArgs<P>` 也是推导出来的，`P` 又要从 `parameters` 推，
 * 三者形成环，TypeScript 在环形依赖处直接退化成 `unknown`，
 * 于是 `render` 里的 `value` 变成 `unknown` 而**没有任何报错指向根因**。
 * 改成由 `schema` 推反而更对称：参数从 `parameters` 推，返回值从 `output.schema` 推，
 * 两边都是"声明即类型"，并且 `execute` 的返回值得被 schema 检查。
 */
export type InferOutput<S> = S extends ValueSpec ? InferValue<S> : unknown

/**
 * 由参数表推导 `execute` 的入参类型。
 *
 * 声明了 `required: true` 的是必填键，其余是可选键（`exactOptionalPropertyTypes`
 * 下不做 `| undefined`，与仓库其他位置的写法一致）。
 */
export type InferArgs<P extends ParamShape> = {
  [K in keyof P as P[K] extends { readonly required: true } ? K : never]: InferValue<P[K]>
} & {
  [K in keyof P as P[K] extends { readonly required: true } ? never : K]?: InferValue<P[K]>
}

/* ────────────────────────────── 工具定义 ────────────────────────────── */

/** 呈现给模型/界面的一段内容。目前只有文本，保留联合形式以便后续加结构化块。 */
export type ToolContent = { readonly type: 'text'; readonly text: string }

/**
 * 提案卡上的一行「字段：旧值 → 新值」。
 *
 * 由工具自己给出（而不是客户端从 arguments 猜）：工具最清楚哪个参数是"目标"、
 * 哪个是"要改的值"，以及当前状态下的旧值是什么。`from` / `to` 是任意可显示值，
 * 客户端只做格式化，不解释语义。
 */
export interface ToolPreviewChange {
  /** 这一行属于哪个目标（多构件时用，例如 `构件 #2`）；缺省沿用提案的 target。 */
  readonly target?: string
  /** 字段名（给人看的中文或参数名）。 */
  readonly field: string
  /** 旧值；不可得时省略——**不猜**。 */
  readonly from?: unknown
  /** 新值。 */
  readonly to?: unknown
}

/**
 * 变更工具给**提案卡**的预览（P7.5）。
 *
 * 与 `render` 不同：`render` 在**执行之后**投影结果，preview 在**执行之前**回答
 * "这个调用会改什么"。它必须是纯只读的：不得写文档、不得占撤销步。
 *
 * 没有 preview 的工具仍可提案，客户端会退化为"从 arguments 推字段、旧值未知"。
 */
export interface ToolPreview {
  /** 目标（如 `整个模型` / `节点 (0, 0, 4)`）；认不出时省略。 */
  readonly target?: string
  /** 逐项变更；卡片按行显示。 */
  readonly changes?: readonly ToolPreviewChange[]
  /** 影响文案（覆盖按 impact 生成的固定文案，例如"将平移 4 个构件…"）。 */
  readonly impact?: string
  /** 需要用户特别注意的警告（仍可应用）。 */
  readonly warning?: string
}

/** 工具的实现位置。 */
export type ToolExecutionSite =
  /** 服务端：几何内核、文件读写、纯计算。 */
  | 'server'
  /** 客户端（浏览器）：需要编辑器状态的交互（选择集、视图、夹点）。 */
  | 'client'

/**
 * 工具定义：**写工具时**给 `defineTool` 的形状。
 *
 * 类型安全全部发生在定义处，登记处是已擦除的 {@link ToolDescriptor}：
 *
 * - `execute` 的 `args` 由 `parameters` 推导（{@link InferArgs}）；
 * - `execute` 的返回值与 `render` 的 `value` 由 `output.schema` 推导（{@link InferOutput}）。
 *
 * 两边都是"声明即类型"，因此不存在"类型对了但声明没更新"的缝隙。
 */
export interface ToolDefinition<P extends ParamShape, S extends ValueSpec | undefined = undefined> {
  /** 工具名，按 `<插件>.<动作>` 命名，如 `cad.break_at_intersections`。 */
  readonly name: string
  /** 给**模型**看的说明：什么时候该用我。与状态栏提示是两回事。 */
  readonly description: string
  /** 参数表。 */
  readonly parameters: P
  /** 实现位置。缺省 `server`。 */
  readonly execution?: ToolExecutionSite
  /** 影响面。缺省 `irreversible`（漏标只会多问一次，不会静默丢数据）。 */
  readonly impact?: ToolImpact
  /** 输出声明：`schema` 既校验规范值、又推导类型、也用于生成文档；`render` 是给人/模型看的投影。 */
  readonly output?: {
    readonly schema: S
    /**
     * 规范值 → 内容。
     *
     * **必须是纯函数**：只依赖 `args` 与 `value`。原因是 UI 会在**回放**时
     * 重新执行它，读当前状态的内容在回放里必然算不出来。
     * 这条会反过来约束参数设计——入参必须自足（带 ids 与几何参数），
     * 不能写"对选中项操作"。
     */
    readonly render: (args: InferArgs<P>, value: InferOutput<S>) => readonly ToolContent[]
  }
  /** 执行体。只返回规范值，不返回内容、不拼散文。 */
  readonly execute: (args: InferArgs<P>, execution: ToolExecution) => InferOutput<S> | Promise<InferOutput<S>>
  /**
   * 执行**之前**的只读预览（可选）：提案卡用它说清"会改什么"。
   *
   * 必须是纯读：不写文档、不占历史。实现通常读当前文档，算出目标 / 受影响
   * 对象计数；读不到状态时返回 `undefined`（卡片退化为参数罗列，不挡住提案）。
   */
  readonly preview?: (args: InferArgs<P>) => ToolPreview | undefined
}

/** 已登记的工具：类型参数已擦除，因此异构工具可以共处一张表。 */
export interface ToolDescriptor {
  readonly name: string
  readonly description: string
  readonly parameters: ParamShape
  readonly execution: ToolExecutionSite
  readonly impact: ToolImpact
  readonly output?: {
    readonly schema: ValueSpec
    readonly render: (args: unknown, value: unknown) => readonly ToolContent[]
  }
  readonly execute: (args: unknown, execution: ToolExecution) => unknown
  /** 只读预览（类型已擦除）；工具没声明时缺省。 */
  readonly preview?: (args: unknown) => ToolPreview | undefined
}

/** 工具名形态：点分层，如 `cad.trim`。 */
const TOOL_NAME = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)+$/

/**
 * 定义一个工具。
 *
 * 名字格式在**定义时**就校验并抛错：工具表是模块加载期构建的，
 * 一个拼错的名字若被静默接受，会在很久之后以"模型怎么不调用这个工具"暴露。
 *
 * `P` 用 `const` 类型参数：内联对象字面量里的 `enum` 数组默认会被上下文
 * 拓宽成 `string[]`，`InferValue` 就收窄不出字面量联合；加 `const` 后内联
 * 定义与 `as const` 常量拿到同一份类型。`S`（输出 schema）没有这个问题，保持原样。
 */
export function defineTool<const P extends ParamShape, S extends ValueSpec | undefined = undefined>(
  definition: ToolDefinition<P, S>,
): ToolDescriptor {
  if (!TOOL_NAME.test(definition.name)) {
    throw new Error(
      `工具名不合法：${definition.name}（要求点分层小写，如 cad.break_at_intersections）`,
    )
  }
  const output = definition.output
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    execution: definition.execution ?? 'server',
    impact: definition.impact ?? 'irreversible',
    ...(output === undefined
      ? {}
      : {
          output: {
            schema: output.schema as ValueSpec,
            render: (args: unknown, value: unknown) =>
              output.render(args as InferArgs<P>, value as InferOutput<S>),
          },
        }),
    execute: (args: unknown, execution: ToolExecution) =>
      definition.execute(args as InferArgs<P>, execution),
    ...(definition.preview === undefined
      ? {}
      : {
          preview: (args: unknown) => definition.preview?.(args as InferArgs<P>),
        }),
  }
}

/* ────────────────────────────── 校验 ────────────────────────────── */

/** 校验结果：失败时给出可读的问题清单，供模型自我修正。 */
export type ValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly string[] }

function describeType(spec: ValueSpec): string {
  switch (spec.type) {
    case 'string':
      return spec.enum === undefined ? '字符串' : spec.enum.map((e) => `"${e}"`).join(' | ')
    case 'number':
      return spec.integer === true ? '整数' : '数值'
    case 'boolean':
      return '布尔值'
    case 'array':
      return '数组'
    case 'object':
      return '对象'
  }
}

function validateInto(spec: ValueSpec, value: unknown, path: string, issues: string[]): void {
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') {
        issues.push(`${path}: 应为${describeType(spec)}，实际是 ${typeof value}`)
        return
      }
      if (spec.enum !== undefined && !spec.enum.includes(value)) {
        issues.push(`${path}: 只接受 ${describeType(spec)}，实际是 "${value}"`)
      }
      return
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(`${path}: 应为${describeType(spec)}，实际是 ${typeof value}`)
        return
      }
      if (spec.integer === true && !Number.isInteger(value)) {
        issues.push(`${path}: 应为整数，实际是 ${value}`)
        return
      }
      if (spec.minimum !== undefined && value < spec.minimum) {
        issues.push(`${path}: 不得小于 ${spec.minimum}，实际是 ${value}`)
      }
      if (spec.maximum !== undefined && value > spec.maximum) {
        issues.push(`${path}: 不得大于 ${spec.maximum}，实际是 ${value}`)
      }
      if (spec.enum !== undefined && !spec.enum.includes(value)) {
        issues.push(`${path}: 只接受 ${spec.enum.join(' | ')}，实际是 ${value}`)
      }
      return
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        issues.push(`${path}: 应为布尔值，实际是 ${typeof value}`)
      }
      return
    }
    case 'array': {
      if (!Array.isArray(value)) {
        issues.push(`${path}: 应为数组，实际是 ${typeof value}`)
        return
      }
      for (const [index, item] of value.entries()) {
        validateInto(spec.items, item, `${path}[${index}]`, issues)
      }
      return
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        issues.push(`${path}: 应为对象`)
        return
      }
      const record = value as Record<string, unknown>
      for (const [key, child] of Object.entries(spec.properties)) {
        const present = Object.hasOwn(record, key)
        if (!present) {
          if (child.required === true) issues.push(`${path}.${key}: 必填`)
          continue
        }
        validateInto(child, record[key], `${path}.${key}`, issues)
      }
      if (spec.additionalProperties === false) {
        for (const key of Object.keys(record)) {
          if (!Object.hasOwn(spec.properties, key)) {
            issues.push(`${path}.${key}: 未声明的字段`)
          }
        }
      }
      return
    }
  }
}

/**
 * 校验一份值是否符合描述。
 *
 * 参数根节点**允许**未声明的键（模型偶尔会多带一个说明性字段；
 * 拒绝它只会浪费一轮对话），对象节点是否收紧由 `additionalProperties` 决定。
 */
export function validateValue(spec: ValueSpec, value: unknown): ValidationResult {
  const issues: string[] = []
  validateInto(spec, value, '参数', issues)
  return issues.length === 0 ? { ok: true } : { ok: false, issues }
}

/** 校验工具的入参。 */
export function validateArgs(parameters: ParamShape, args: unknown): ValidationResult {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return { ok: false, issues: ['参数: 应为对象'] }
  }
  const issues: string[] = []
  const record = args as Record<string, unknown>
  for (const [key, spec] of Object.entries(parameters)) {
    if (!Object.hasOwn(record, key)) {
      if (spec.required === true) issues.push(`${key}: 必填`)
      continue
    }
    validateInto(spec, record[key], key, issues)
  }
  return issues.length === 0 ? { ok: true } : { ok: false, issues }
}

/* ────────────────────────── 面向模型的 JSON Schema 投影 ────────────────────────── */

/** 模型侧 JSON Schema 的宽松表示（只用到 `type/properties/required/enum/...`）。 */
export type JsonSchema = Readonly<Record<string, unknown>>

function toJsonSchema(spec: ValueSpec): JsonSchema {
  const common: Record<string, unknown> = {}
  if (spec.description !== undefined) common['description'] = spec.description
  switch (spec.type) {
    case 'string':
      return spec.enum === undefined
        ? { type: 'string', ...common }
        : { type: 'string', enum: [...spec.enum], ...common }
    case 'number': {
      const schema: Record<string, unknown> = { type: spec.integer === true ? 'integer' : 'number' }
      if (spec.minimum !== undefined) schema['minimum'] = spec.minimum
      if (spec.maximum !== undefined) schema['maximum'] = spec.maximum
      if (spec.enum !== undefined) schema['enum'] = [...spec.enum]
      return { ...schema, ...common }
    }
    case 'boolean':
      return { type: 'boolean', ...common }
    case 'array':
      return { type: 'array', items: toJsonSchema(spec.items), ...common }
    case 'object':
      return {
        type: 'object',
        properties: toJsonSchemaProperties(spec.properties),
        ...(spec.additionalProperties === undefined
          ? {}
          : { additionalProperties: spec.additionalProperties }),
        ...common,
      }
  }
}

function toJsonSchemaProperties(properties: ParamShape): Record<string, JsonSchema> {
  const out: Record<string, JsonSchema> = {}
  for (const [key, spec] of Object.entries(properties)) {
    out[key] = toJsonSchema(spec)
  }
  return out
}

/**
 * 把参数表投影成模型的 function-calling 参数 schema。
 *
 * 投影而不是另写一份：模型侧的 schema 永远由工具表生成，
 * 这样"改了工具忘了改 schema"不可能发生。
 */
export function argsJsonSchema(parameters: ParamShape): JsonSchema {
  const required = Object.entries(parameters)
    .filter(([, spec]) => spec.required === true)
    .map(([key]) => key)
  return {
    type: 'object',
    properties: toJsonSchemaProperties(parameters),
    ...(required.length === 0 ? {} : { required }),
    // 根节点保持开放：与 validateArgs 的宽松策略一致，避免两份规则打架。
    additionalProperties: true,
  }
}

/* ────────────────────────────── 工具注册表 ────────────────────────────── */

/** 工具注册表。 */
export interface ToolRegistry {
  /**
   * 全部已登记工具，**按登记顺序**。
   *
   * 顺序稳定是刻意的：工具定义的任何变动都会让模型侧的 KV 缓存
   * 从第一个变化的 schema token 起失效（ADR-0016 §七），
   * 所以注册表是有序的，而不是"随便一个集合"。
   */
  list(): readonly ToolDescriptor[]
  /** 按名字查询。 */
  get(name: string): ToolDescriptor | undefined
  /** 按实现位置过滤：服务端宿主与浏览器宿主各自只取自己那半边。 */
  listByExecution(site: ToolExecutionSite): readonly ToolDescriptor[]
  /** 登记一个工具。重名直接抛错。 */
  register(tool: ToolDescriptor): Disposable
}

/** 工具注册表的内存实现。 */
export class ToolRegistryImpl implements ToolRegistry {
  readonly #tools = new Map<string, ToolDescriptor>()

  register(tool: ToolDescriptor): Disposable {
    if (this.#tools.has(tool.name)) {
      throw new Error(`工具重名：${tool.name}（同一张表里不允许两个实现）`)
    }
    this.#tools.set(tool.name, tool)
    return createDisposable(() => {
      if (this.#tools.get(tool.name) === tool) this.#tools.delete(tool.name)
    })
  }

  list(): readonly ToolDescriptor[] {
    return [...this.#tools.values()]
  }

  get(name: string): ToolDescriptor | undefined {
    return this.#tools.get(name)
  }

  listByExecution(site: ToolExecutionSite): readonly ToolDescriptor[] {
    return this.list().filter((tool) => tool.execution === site)
  }
}

/* ────────────────────────────── 执行 ────────────────────────────── */

/** 执行成功：规范值 + 已渲染的内容。 */
export interface ToolSuccess {
  readonly ok: true
  readonly value: unknown
  readonly content: readonly ToolContent[]
}

/** 执行失败：可读原因，参数问题另附清单。 */
export interface ToolFailure {
  readonly ok: false
  readonly error: string
  readonly issues?: readonly string[]
  /**
   * 这个操作不可恢复，需要用户确认。
   *
   * 调用方问过用户之后，带 `execution.confirmed = true` 重试同一次调用。
   * 工具本身不弹窗——服务端没有用户可问。
   */
  readonly requiresConfirmation?: true
  /** 触发确认的原因，用来拼给用户看的那句话。 */
  readonly impact?: ToolImpact
}

/** 一次工具调用的结果。*/
export type ToolOutcome = ToolSuccess | ToolFailure

function formatValue(value: unknown): string {
  if (value === undefined) return '已完成'
  if (typeof value === 'string') return value
  const json = JSON.stringify(value)
  return json ?? String(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 执行一个工具：校验 → 执行 → 校验输出 → 渲染。
 *
 * 刻意**不**做策略判断（权限、确认、沙箱）——那属于策略层，
 * 由装载方在调用 `runTool` 之前完成（ADR-0016 §二）。
 * 这样同一段执行逻辑可以被人、脚本与模型共用，
 * 而"谁被允许做什么"只有一处答案。
 */
export async function runTool(
  tool: ToolDescriptor,
  args: unknown,
  execution: ToolExecution,
): Promise<ToolOutcome> {
  const checked = validateArgs(tool.parameters, args)
  if (!checked.ok) {
    return { ok: false, error: `${tool.name}: 参数不合法`, issues: checked.issues }
  }

  // 闸门放在参数校验之后：一次格式就不对的调用不该惊动用户。
  if (tool.impact === 'irreversible' && execution.confirmed !== true) {
    return {
      ok: false,
      error: `${tool.name}: 这个操作不可恢复，需要用户确认后才能执行`,
      requiresConfirmation: true,
      impact: tool.impact,
    }
  }

  let value: unknown
  try {
    value = await tool.execute(args, execution)
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }

  const output = tool.output
  if (output !== undefined) {
    const checkedOutput = validateValue(output.schema, value)
    if (!checkedOutput.ok) {
      return {
        ok: false,
        error: `${tool.name}: 输出不符合声明`,
        issues: checkedOutput.issues,
      }
    }
  }

  let content: readonly ToolContent[]
  try {
    content =
      output === undefined
        ? [{ type: 'text', text: formatValue(value) }]
        : output.render(args, value)
  } catch (error) {
    return { ok: false, error: `${tool.name}: 呈现失败：${messageOf(error)}` }
  }

  return { ok: true, value, content }
}
