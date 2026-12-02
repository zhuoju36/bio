/**
 * 命令运行时的公共契约。
 *
 * 本文件只放类型，不含 DOM / three / 任何领域 import：命令库的职责是
 * **文本 → 命令 → 状态**，坐标、子对象、预览、写事务都由 provider 或宿主
 * 负责。类型里出现的 `unknown`/回调，就是把领域能力挡在核心外的边界。
 */

// session 是执行请求的一部分，而 session.ts 也引用本文件的提示类型。
// `import type` 在运行时被擦除，不构成循环依赖。
import type { CommandSessionSnapshot } from './session.ts'

/** 词法 token：`raw` 保留输入原文（可能含引号），`value` 已去引号。 */
export interface CommandToken {
  readonly value: string
  readonly raw: string
  readonly quoted: boolean
  /** 在原始输入中的起始位置（码元下标）。 */
  readonly start: number
  /** 结束位置（不含）。 */
  readonly end: number
}

/**
 * 位置参数或选项。
 *
 * `name = null` 表示位置参数；选项名为去掉前缀的 `--layer` → `layer`。
 * 值永远不能是 `undefined`：裸开关是空字符串，避免调用方区分两种“没有值”。
 */
export interface CommandArgument {
  readonly name: string | null
  readonly value: string
  readonly raw: string
}

/** 解析错误。目前基础 tokenizer 只可能产生“引号未闭合”。 */
export interface CommandParseError {
  readonly code: 'unterminated-quote'
  /** 可直接展示给用户的中文原因（含怎么改）。 */
  readonly message: string
  /** 出错位置的码元下标。 */
  readonly at: number
}

/** 一次解析的完整结果；`ok:false` 时调用方不得执行。 */
export interface ParseResult {
  readonly ok: boolean
  readonly raw: string
  readonly tokens: readonly CommandToken[]
  /** 第一个 token（命令名/别名）；空输入为 null。 */
  readonly command: CommandToken | null
  readonly positionals: readonly CommandArgument[]
  readonly options: readonly CommandArgument[]
  readonly error: CommandParseError | null
  /**
   * 领域扩展结果，按 extension id 分键。核心不读取、不解释。
   * 例如 2D 的 `{ point: { x, y, relative } }`、3D 的选项族。
   */
  readonly extensions: Readonly<Record<string, unknown>>
}

/** 领域解析扩展拿到的上下文：只有纯 token，不含执行器/文档状态。 */
export interface CommandParseContext {
  readonly raw: string
  /**
   * 已切好的 token（含命令名，`value` 已去引号）。
   *
   * 领域 parser（例如 3D 的选项族）可以直接复用这份 token，不必自己再写
   * 一遍“空白/单双引号”的词法；`positionals`/`options` 是核心的选项分类，
   * 领域若用不同的选项语法（如 `cplane top`）可以只看 `tokens`。
   */
  readonly tokens: readonly CommandToken[]
  readonly command: CommandToken | null
  readonly positionals: readonly CommandArgument[]
  readonly options: readonly CommandArgument[]
}

/**
 * parser 扩展点。
 *
 * 约定：只解释 token，不执行、不读全局状态、不抛异常（抛了核心也只跳过）。
 * 返回值会以 `extensions[id]` 合并；返回 `null`/`undefined` 表示不处理。
 */
export interface CommandParserExtension {
  readonly id: string
  parse(
    context: CommandParseContext,
  ): Readonly<Record<string, unknown>> | null | undefined
}

/** 可用性求值结果；不可用时 `reason` 必须可操作。 */
export interface CommandAvailability {
  readonly available: boolean
  readonly reason: string | null
}

/**
 * `CommandDefinition.availability` 的入参形态。
 *
 * 惰性函数让“内核未就绪”“AI 正在写入”这类运行期状态不用重建注册表；
 * 求值抛错由注册表兜底成不可用 + 原因，不会把 dock 打崩。
 */
export type CommandAvailabilityInput =
  | boolean
  | CommandAvailability
  | (() => boolean | CommandAvailability)

/** 一条命令的静态声明。执行器不在定义里：执行归 CommandProvider。 */
export interface CommandDefinition {
  /** 稳定 id；大小写不敏感唯一。 */
  readonly id: string
  readonly title: string
  /** 短名/全拼；注册时 trim + 转小写，冲突即报错。 */
  readonly aliases?: readonly string[]
  /** 分组 id（Ribbon 页 / 命令族）。 */
  readonly group?: string
  /** 组内顺序；缺省 0。 */
  readonly order?: number
  /** 补全行的弱化说明。 */
  readonly description?: string
  /** 额外检索词（拼音/英文全称），缺省不参与匹配。 */
  readonly keywords?: readonly string[]
  /** 单字符/emoji；怎么渲染由展示层决定。 */
  readonly icon?: string
  readonly availability?: CommandAvailabilityInput
  /** 领域元数据（如 `kind`），核心只透传给补全/展示层。 */
  readonly meta?: Readonly<Record<string, unknown>>
}

/** 输入语义提示；核心不解释，只用于 UI 选输入模式。 */
export type CommandInputKind = 'text' | 'number' | 'point' | 'option' | 'selection'

/** 会话提示上的可点击选项（chips / 右侧提示栏共用）。 */
export interface CommandPromptOption {
  readonly id: string
  readonly label: string
  readonly title: string | null
  /** 点击后交给命令行的文本；纯展示项为 null。 */
  readonly value: string | null
  readonly pressed: boolean
  readonly disabled: boolean
  readonly reason: string | null
}

/**
 * 实时预览回调。
 *
 * 宿主在每次键入时调用；**状态机只保存/透传，从不自己调用**——预览会
 * 触碰几何或渲染，不属于纯状态转移。
 */
export type CommandPreview = (text: string) => void

/** 对象/子对象选择请求；子对象的过滤与合法性由 provider 负责。 */
export interface CommandSelectionRequest {
  readonly kind: 'object' | 'subobject'
  readonly min: number
  /** 上限；无上限用 `Number.POSITIVE_INFINITY`。 */
  readonly max: number
  /** provider 自定义过滤（几何类型/图层等），核心不解释。 */
  readonly filter: string | null
  readonly prompt: string
}

/** 选择结果；`subId` 非空表示子对象。 */
export interface CommandSelectionItem {
  readonly id: string
  readonly subId: string | null
}

/** 命令执行请求。`session` 是执行前的状态快照。 */
export interface CommandExecutionRequest {
  readonly commandId: string
  /** 用户提交的原始一行（未 trim，便于“等文字”类命令保留空格）。 */
  readonly text: string
  readonly parse: ParseResult
  readonly session: CommandSessionSnapshot
}

/**
 * 执行结果。
 *
 * 字段与 3D dock 的既有语义一一对应：输出进历史流、`executed` 决定能否被
 * “重复上一命令”、`pending` 承接长命令、`restoreDraft` 用于写事务拒绝时
 * 把草稿还回输入框。
 */
export interface ExecuteResult {
  readonly ok: boolean
  readonly output?: string
  readonly executed?: boolean
  readonly message?: string
  readonly pending?: Promise<unknown>
  readonly restoreDraft?: boolean
  readonly data?: unknown
}

/** 命令来源：声明命令 + 解析扩展 + 执行入口。 */
export interface CommandProvider {
  readonly id: string
  readonly label: string
  commands(): readonly CommandDefinition[]
  parse?(
    context: CommandParseContext,
  ): Readonly<Record<string, unknown>> | null | undefined
  execute?(request: CommandExecutionRequest): ExecuteResult | Promise<ExecuteResult>
}
