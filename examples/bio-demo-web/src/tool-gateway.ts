/**
 * 服务端工具网关的**纯判定**部分：哪些工具属于当前 profile、一次调用是否允许、
 * 结果怎么回给浏览器。
 *
 * 为什么单独成模块：HTTP 层只该做"读请求体 → 调判定 → 写响应"，而"能力过滤"
 * 与"只读限制"是安全边界，必须在 Node 测试里钉住（不能靠真机点击验证）。
 *
 * ## 三条边界
 *
 * 1. **能力来自服务端装配**，不信任客户端声称：`/api/tools` 按
 *    {@link ProfileCapabilities} 过滤；`/api/tools/call` 再查一遍。
 *    `struct.*` 工具要求 `structAnalysis` 能力——cad-only 里即使有人把工具名
 *    硬编码进请求，也只会得到 `tool-not-in-profile`。
 * 2. **影响面决定是否放行**：`read` 直接执行；`reversible`（改内存文档、
 *    可撤销）与 `irreversible`（写盘 / 覆盖文件，例如 `struct.save` /
 *    `struct.open` / `struct.export_*`）都要求请求体顶层 `confirmed: true`——
 *    确认是"用户点过提案"的事实，不能由模型自己放进 `arguments` 里。缺失时
 *    统一 403 `tool-confirmation-required`，**不**先执行再看工具怎么回答：
 *    写盘类操作没有"试一试"的余地。
 *
 *    影响面在网关只区分"要不要确认"，具体的前置（例如 `struct.open` 在有未保存
 *    修改时还要求 `discard:true`）由工具在**服务端**判定——不能只靠客户端弹窗。
 * 3. **工具失败不是 HTTP 失败**：参数不合法、模型没打开、结果过期都是
 *    AI 循环需要看到并自我修正的**领域结果**，返回 200 + `{ok:false}`；
 *    只有"请求本身不成立"（未知工具、越权、非对象参数、未确认的变更操作）
 *    才是 4xx。
 * 4. **求解默认只由用户触发**：`struct.run` / `struct.run_staged` 不进 AI 工具表；
 *    即使请求里直接写真实名也返回 403 `tool-solve-user-only`，不执行求解。
 *    用户点「求解」/ F5 与命令行求解走 `/api/solve*`，不经过本网关。
 *    部署方显式设置 `BIO_ALLOW_AGENT_SOLVE=1` 时放开这两个工具（受控自动求解，
 *    见 {@link allowAgentSolveFromEnv}）；默认行为不变。
 * 5. **项目级权限（ADR-0084）**：请求带 `projectId` 时，宿主按该项目存储的
 *    L0/L1/L2 级别判定。L0 只允许 read；L1 拒绝所有项目级操作（文件、导入导出、
 *    保存、求解）；L2 的项目级操作必须在请求体顶层带 `confirmed: true`，即使
 *    影响面是 `read`。没有 `projectId` 的外部/headless 调用保持既有环境变量行为。
 *
 * ## 归属（owner）与标题
 *
 * `ToolDescriptor` 没有 owner/title 字段（工具名本身就是 `<命名空间>.<动作>`）。
 * 这里从名字前缀派生 `owner`；`title` 暂与名字相同——给模型看的说明在
 * `description` 里，界面不该为了"好看的标题"维护第二份会漂移的映射。
 */

import type {
  ParamShape,
  ToolContent,
  ToolDescriptor,
  ToolImpact,
  ToolOutcome,
} from '@building-in-one/bio-core'
import {
  AI_READ_ONLY_BLOCKED_REASON,
  AI_PROJECT_PERMISSION_REQUIRED_REASON,
  AI_SOLVE_BLOCKED_REASON,
  isAiProjectOperation,
  isAiSolveTool,
} from '@building-in-one/bio-core'
import type { AiPermissionLevel } from '@building-in-one/bio-core'

import type { ProfileCapabilities } from './profile-switch.ts'
import {
  HEADLESS_VIEWPORT_ONLY_NAMESPACES,
  type HeadlessConfirmPolicy,
} from './headless.ts'

/**
 * 命名空间 → 提供它的 profile 能力。
 *
 * **只有登记过的命名空间才经网关暴露**：`cad.*` 既有一组浏览器工具（用户眼前的图），
 * 又有一组无头图纸服务端工具（`cad.create_drawing` 等）。AI 侧只合并前者；
 * 后者属于"编辑/无头图纸"下一步，本阶段不列进 `/api/tools`，也不允许经网关调用。
 * 将来接 CAD 无头工具时在这里登记能力，而不是放开"未知命名空间一律可用"。
 *
 * `help.*`（P7.6 使用手册）挂到 `structAnalysis`：手册写的是结构工具的工作流与
 * 陷阱，只有结构分析能力在时才与真实工具表对得上。cad-only 下展示结构手册会
 * 指向不存在的工具，比"看不到"更误导。
 */
const NAMESPACE_CAPABILITY: Readonly<Record<string, keyof ProfileCapabilities>> = {
  struct: 'structAnalysis',
  help: 'structAnalysis',
  // 钢结构设计工具（P296）：读/写插件 sidecar、查用户已运行的结果；
  // 与结构工作台同属 structAnalysis 能力（没有工作台就没有文档/结果可读）。
  steel: 'structAnalysis',
  // 混凝土设计工具（P327）：同属 structAnalysis 能力。
  concrete: 'structAnalysis',
  // 铝合金 / 木结构设计工具（ADR-0078 M1 补齐登记）：同属 structAnalysis 能力。
  aluminum: 'structAnalysis',
  timber: 'structAnalysis',
  // Python 沙箱只读计算工具（M1）：交互模式随 AI 能力开关暴露，headless 模式可经
  // `ToolGatewayOptions.pythonSandboxEnabled` 独立开启（与内置 AI 助手解耦）。
  python: 'ai',
  // 当前项目的文本文件工具（ADR-0084 L2）：只随 AI 能力暴露；是否真的可执行
  // 还要通过项目权限与宿主确认（见 resolveToolCall）。
  file: 'ai',
}

/**
 * AI 不得调用的求解工具：列表里隐藏、调用时显式 403（404 会让人以为拼错名）。
 *
 * 名单与拒绝文案来自 `@building-in-one/bio-core` 的 `ai-policy`——客户端策略层、
 * AI 合并表、服务端网关共用一份，避免某处漏掉后 AI 仍能求解。
 * 用户 / 命令行的求解走 `/api/solve*` 与工作台，不经过这个网关。
 */
const solveToolBlocked = (name: string): boolean => isAiSolveTool(name)

/**
 * 宿主级开关（B-12①）：允许 Agent 经正式工具契约调用求解工具。
 *
 * 默认关闭：AI 不得自行触发昂贵 / 可能卡死的计算，`struct.run` /
 * `struct.run_staged` 继续隐藏并 403。部署方显式设置 `BIO_ALLOW_AGENT_SOLVE=1`
 * 后，这两个工具进入工具表并可调用——受控自动求解（脚本 / MCP）因此不必绕到
 * 宿主私有 HTTP。打开的是"可调用"，不改变求解器、检查与结果校验的任何语义；
 * 开关关闭时行为与旧版逐字一致。
 */
export const ALLOW_AGENT_SOLVE_ENV = 'BIO_ALLOW_AGENT_SOLVE'

/** 解析宿主级开关；只认字面量 `1`（拼错 / 其他值都按关闭处理，安全方向）。 */
export function allowAgentSolveFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[ALLOW_AGENT_SOLVE_ENV] === '1'
}

/** 工具网关的可选宿主配置。 */
export interface ToolGatewayOptions {
  /**
   * 是否允许 Agent 调用求解工具（来自 {@link allowAgentSolveFromEnv}）。
   * 缺省 false，保持"求解只由用户触发"。
   */
  readonly allowAgentSolve?: boolean
  /**
   * 变更确认策略（ADR-0078）。缺省 `'require'`，保持交互模式契约不变：
   *  - `require`：`reversible` 与 `irreversible` 均要求请求体顶层 `confirmed: true`；
   *  - `reversible-auto`：内存可逆修改自动放行，写盘 `irreversible` 仍需 `confirmed: true`；
   *  - `all-auto`：全部放行（仅限受控沙箱）。
   */
  readonly confirmPolicy?: HeadlessConfirmPolicy
  /** 是否运行在 headless 模式（对依赖浏览器视口的工具命名空间显式拒绝）。 */
  readonly headless?: boolean
  /**
   * Python 沙箱是否独立可用（ADR-0078：headless 剥离 `bio-plugin-ai` 后
   * `capabilities.ai` 为 false，由该标记让外部 Agent 仍可调用 `python.*`）。
   */
  readonly pythonSandboxEnabled?: boolean
  /**
   * 当前请求所属项目的 AI 权限级别（ADR-0084）。
   *
   * 只有宿主在解析并校验 `projectId` 后才传入。缺省表示这次调用没有项目
   * 上下文（外部/headless / 旧客户端），保持原有行为。
   */
  readonly aiPermissionLevel?: AiPermissionLevel
}

/** `/api/tools` 返回的一条服务端工具。 */
export interface ServerToolInfo {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly parameters: ParamShape
  readonly impact: ToolImpact
  readonly owner: string
  readonly source: 'server'
}

/** 工具名的命名空间（`struct.run` → `struct`）。 */
export function toolNamespace(name: string): string {
  const index = name.indexOf('.')
  return index <= 0 ? '' : name.slice(0, index)
}

/** 工具归属；空名字返回空串（不抛错：坏数据只影响展示）。 */
export function toolOwner(name: string): string {
  return toolNamespace(name)
}

/**
 * 一条工具是否属于当前 profile 能力。
 *
 * 只接受**服务端执行**的工具：客户端工具（`cad.*`）不经过本网关，
 * 它们由浏览器注册表执行，网关收到调用应当报未知工具。
 */
export function toolAvailableInProfile(
  tool: ToolDescriptor,
  capabilities: ProfileCapabilities,
  options: ToolGatewayOptions = {},
): boolean {
  if (tool.execution !== 'server') return false
  const namespace = toolNamespace(tool.name)
  if (options.headless === true && HEADLESS_VIEWPORT_ONLY_NAMESPACES.has(namespace)) {
    return false
  }
  const capability = NAMESPACE_CAPABILITY[namespace]
  if (capability === undefined) return false
  if (namespace === 'python' && options.pythonSandboxEnabled === true) {
    return true
  }
  return capabilities[capability] === true
}

/** 当前 profile 可见的服务端工具（按注册表顺序，供 `/api/tools`）。 */
export function listServerTools(
  tools: readonly ToolDescriptor[],
  capabilities: ProfileCapabilities,
  options: ToolGatewayOptions = {},
): readonly ServerToolInfo[] {
  return tools
    .filter((tool) => toolAvailableInProfile(tool, capabilities, options))
    // 求解工具从 AI 工具表里**删除**：模型看不到，就不会在 schema 层面被
    // 引导去“先跑一遍”。策略层与 resolveToolCall 仍会按真实名兜底。
    .filter((tool) => options.allowAgentSolve === true || !solveToolBlocked(tool.name))
    // 项目文件工具只在 L2 项目上下文里可见；L0/L1 连名字都不给模型看，
    // 避免它在 L1 反复尝试 file.list 这类“看起来只读”的项目操作。
    .filter(
      (tool) =>
        !tool.name.startsWith('file.') || options.aiPermissionLevel === 'project',
    )
    .map((tool) => ({
      name: tool.name,
      title: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      impact: tool.impact,
      owner: toolOwner(tool.name),
      source: 'server' as const,
    }))
}

/** 一次网关调用的解析结果。 */
export type ResolvedToolCall =
  | {
      readonly ok: true
      readonly name: string
      readonly args: Record<string, unknown>
      readonly tool: ToolDescriptor
      /**
       * 用户是否确认过这次调用。
       *
       * 对 `reversible` 与 `irreversible` 有意义（`read` 恒 false）；缺失确认的
       * 变更类调用在网关就被拒绝，不会走到这里。执行层把它放进
       * `ToolExecution.confirmed`，作为审计事实；**不从 `arguments` 里读取**，
       * 否则模型就能自己把自己放行。
       */
      readonly confirmed: boolean
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 404
      readonly code: string
      readonly message: string
      readonly field?: string
    }

/** 是否是普通对象（不含数组 / null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 校验一次 `POST /api/tools/call` 的请求体。
 *
 * 顺序是刻意的：**工具存在 → 能力 → 影响面 → 参数形状**。先判工具存在，
 * 未知名字的调用不该因为"参数也不是对象"而得到 400——那会让排障方向错。
 */
export function resolveToolCall(
  payload: unknown,
  tools: readonly ToolDescriptor[],
  capabilities: ProfileCapabilities,
  options: ToolGatewayOptions = {},
): ResolvedToolCall {
  if (!isRecord(payload)) {
    return {
      ok: false,
      status: 400,
      code: 'tool-call-invalid',
      message: '请求体必须是 JSON 对象：{"name":"struct.query_result","arguments":{}}。',
      field: 'body',
    }
  }
  const name = payload['name']
  if (typeof name !== 'string' || name.trim() === '') {
    return {
      ok: false,
      status: 400,
      code: 'tool-name-missing',
      message: '缺少工具名；需要 {"name":"struct.query_result","arguments":{}}。',
      field: 'name',
    }
  }
  const toolName = name.trim()
  const requestedNamespace = toolNamespace(toolName)

  if (options.headless === true && HEADLESS_VIEWPORT_ONLY_NAMESPACES.has(requestedNamespace)) {
    return {
      ok: false,
      status: 403,
      code: 'tool-requires-viewport',
      message:
        `工具 ${toolName}（命名空间 ${requestedNamespace}）依赖浏览器 3D 视口或前端环境，` +
        '在 Headless 服务端模式下不可用。',
      field: 'name',
    }
  }

  const tool = tools.find((candidate) => candidate.name === toolName)
  if (tool === undefined) {
    return {
      ok: false,
      status: 404,
      code: 'tool-unknown',
      message: `工具不存在：${toolName}。当前 profile 没有登记它（或它已随插件卸载）。`,
      field: 'name',
    }
  }
  if (options.allowAgentSolve !== true && solveToolBlocked(toolName)) {
    // 即使调用方拿到了真实名（旧对话 / 脚本 / 被改过的客户端），也不执行：
    // 求解必须由用户点击 / 命令触发，AI 只做求解前建模与求解后数据处理。
    return {
      ok: false,
      status: 403,
      code: 'tool-solve-user-only',
      message: `已拒绝调用 ${toolName}：${AI_SOLVE_BLOCKED_REASON}`,
      field: 'name',
    }
  }
  if (tool.execution !== 'server') {
    return {
      ok: false,
      status: 403,
      code: options.headless === true ? 'tool-requires-viewport' : 'tool-client-only',
      message:
        options.headless === true
          ? `工具 ${toolName} 需要在浏览器客户端执行，在 Headless 服务端模式下不可用。`
          : `工具 ${toolName} 在客户端执行（浏览器注册表），不经过服务端网关；` +
            '请由 AI 客户端直接调用它。',
      field: 'name',
    }
  }
  const namespace = toolNamespace(toolName)
  if (NAMESPACE_CAPABILITY[namespace] === undefined) {
    return {
      ok: false,
      status: 403,
      code: 'tool-namespace-not-exposed',
      message:
        `工具 ${toolName} 的命名空间 ${namespace} 不经工具网关暴露：` +
        '客户端工具由浏览器注册表执行；无头图纸等编辑类工具尚未接入 AI。',
      field: 'name',
    }
  }
  if (!toolAvailableInProfile(tool, capabilities, options)) {
    return {
      ok: false,
      status: 403,
      code: 'tool-not-in-profile',
      message: `工具 ${toolName} 不属于当前 profile 的能力（${namespace}）。`,
      field: 'name',
    }
  }
  const projectOperation = isAiProjectOperation(toolName)
  const projectScoped = options.aiPermissionLevel !== undefined
  if (projectOperation && projectScoped) {
    if (options.aiPermissionLevel !== 'project') {
      return {
        ok: false,
        status: 403,
        code: 'tool-project-permission-required',
        message: `已拒绝调用 ${toolName}：${AI_PROJECT_PERMISSION_REQUIRED_REASON}`,
        field: 'name',
      }
    }
    // L2 项目操作的确认不能被 confirmPolicy 自动放宽：哪怕影响面是 read
    //（file.read / file.list / 求解）也必须来自用户的顶层 confirmed:true。
    if (payload['confirmed'] !== true) {
      return {
        ok: false,
        status: 403,
        code: 'tool-confirmation-required',
        message:
          `工具 ${toolName} 是 L2 项目级操作：每次执行前都需要用户在宿主确认框中允许，` +
          '并在请求体顶层带上 "confirmed": true（不要放进 arguments）。',
        field: 'confirmed',
      }
    }
  }
  if (projectScoped && options.aiPermissionLevel === 'read' && tool.impact !== 'read') {
    return {
      ok: false,
      status: 403,
      code: 'tool-read-only',
      message: `已拒绝调用 ${toolName}：${AI_READ_ONLY_BLOCKED_REASON}`,
      field: 'name',
    }
  }
  const confirmPolicy = options.confirmPolicy ?? 'require'
  const explicitConfirmed = payload['confirmed'] === true
  let effectiveConfirmed = explicitConfirmed
  if (tool.impact === 'irreversible') {
    // 不可逆操作与可逆操作共用同一道确认闸门，错误码也一致：客户端只需要认
    // 一个 `tool-confirmation-required` 就能触发"二次确认"，不必按影响面分叉。
    if (confirmPolicy === 'all-auto') {
      effectiveConfirmed = true
    } else if (!explicitConfirmed) {
      return {
        ok: false,
        status: 403,
        code: 'tool-confirmation-required',
        message:
          `工具 ${toolName} 会写盘 / 覆盖文件（impact: irreversible），不可恢复：` +
          '需要用户确认后重试，并在请求体顶层带上 "confirmed": true（不要放进 arguments）。',
        field: 'confirmed',
      }
    }
  }
  // 可逆操作同样必须由**用户确认过**（除非 headless 策略显式设为 reversible-auto / all-auto）：
  // 确认标志来自请求体顶层（不是 arguments），只认字面量 true。
  if (tool.impact === 'reversible') {
    if (confirmPolicy === 'reversible-auto' || confirmPolicy === 'all-auto') {
      effectiveConfirmed = true
    } else if (!explicitConfirmed) {
      return {
        ok: false,
        status: 403,
        code: 'tool-confirmation-required',
        message:
          `工具 ${toolName} 会修改当前模型（可撤销）：需要用户确认后重试，` +
          '并在请求体顶层带上 "confirmed": true（不要放进 arguments）。',
        field: 'confirmed',
      }
    }
  }

  const rawArgs = payload['arguments']
  if (rawArgs !== undefined && !isRecord(rawArgs)) {
    return {
      ok: false,
      status: 400,
      code: 'tool-arguments-invalid',
      message: '工具参数必须是 JSON 对象（不是数组 / 字符串 / null）。',
      field: 'arguments',
    }
  }

  return {
    ok: true,
    name: toolName,
    args: rawArgs ?? {},
    tool,
    // 只读工具的确认恒为 false；变更类在策略放行或顶层 confirmed === true 后为 true。
    // L2 项目级 read 操作（file.read / file.list / 求解）也把用户确认事实带下去。
    confirmed:
      tool.impact === 'read' && !(projectOperation && projectScoped)
        ? false
        : effectiveConfirmed,
  }
}

/**
 * 工具执行结果 → 网关响应体。
 *
 * 成功与领域失败都用 200：工具失败（参数问题、还没求解、结果过期）是 AI 循环
 * 需要读取并自我修正的信息，把它做成 HTTP 错误只会让客户端丢掉 `issues`。
 */
export type ToolCallBody =
  | {
      readonly ok: true
      readonly name: string
      readonly result: unknown
      readonly content: readonly ToolContent[]
    }
  | {
      readonly ok: false
      readonly name: string
      readonly error: {
        readonly code: 'tool-failed'
        readonly message: string
        readonly issues?: readonly string[]
        readonly requiresConfirmation?: true
      }
    }

/** `runTool` 的规范结果 → 客户端可判定的响应体。 */
export function toGatewayResponse(name: string, outcome: ToolOutcome): ToolCallBody {
  if (outcome.ok) {
    return { ok: true, name, result: outcome.value, content: outcome.content }
  }
  return {
    ok: false,
    name,
    error: {
      code: 'tool-failed',
      message: outcome.error,
      ...(outcome.issues === undefined ? {} : { issues: outcome.issues }),
      ...(outcome.requiresConfirmation === true ? { requiresConfirmation: true } : {}),
    },
  }
}
