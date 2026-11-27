/**
 * 工具调用循环：把用户的自然语言变成一串工具调用，再把结果喂回模型。
 *
 * 这一层是**纯逻辑**：不给它 DOM、不给它 fetch，只给它一个 `chat` 函数和一个
 * 工具入口，因此可以在 Node 里用假模型把每条分支跑完
 * （见 `test/agent.test.js` 与 `client/test/panel.test.js`）。面板只负责画。
 *
 * ## 两阶段：提案 → 用户确认 → 执行
 *
 * 按 [ADR-0016](../../../docs/adr/0016-llm-as-caller.md)，模型只有提议权：
 *
 * | 工具影响面（`impact`） | 行为 |
 * |---|---|
 * | `read`（`struct.query_result`、`struct.run`、`cad.get_state`） | 直接执行，结果回给模型 |
 * | `reversible`（例如将来的 `struct.update_member`） | **不执行**，先发 `proposal` 事件并暂停；`apply()` 后才调工具 |
 * | `irreversible`（导出、删除文档、写盘） | 同样先提案；应用后若工具返回 `requiresConfirmation`，再走一次 `onConfirm` 二次确认 |
 *
 * 为什么不在 `run()` 里把变更也直接做掉：变更会改模型/结果，用户需要在**执行前**
 * 看到"构件 / 字段旧值→新值 / 影响"。把确认做成 `onEvent` 的同步回调没有用——
 * 界面还没有机会画卡片；所以这里把循环**暂停**，由调用方在用户点了"应用"之后
 * 调 `apply()` 继续同一个会话（`cancel()` 丢弃并告诉模型"用户取消了"）。
 *
 * ## 停止 / 中途补充 / 计划执行（ADR-0039）
 *
 * - `signal`：`AbortController` 的中止信号。检查点在**每个 step 之前**、模型
 *   返回之后、每个工具调用之后——停止后不再发起新 step；在途只读结果丢弃并标
 *   `cancelled`；**已经执行的写操作不回滚**（`writesApplied` 交给界面说明）。
 * - `takeSteers`：每个 step 边界调用一次，返回用户中途补充的指令；它们作为
 *   user 消息（带"（用户中途补充）"标记）注入**下一次**模型调用。
 * - `autoApplyWrites`：计划被用户批准后执行写任务时使用。提案事件仍然发出
 *   （审计与界面都要看到），但不再暂停等第二次点击——计划批准就是那次确认；
 *   不可撤销操作仍逐条走 `onConfirm`。
 *
 * 其余三条刻意的决定（与旧版一致）：
 *
 * 1. **工具结果回给模型的是规范值（JSON），不是给人看的那句话。**
 *    `content` 是给人看的，模型要的是 `{ ok, result }`——两者混在一起，
 *    模型就会去解析散文取 id，而那是这类系统最常见的隐性 bug。
 * 2. **工具失败不中断循环。** 模型看到 `{ ok: false, error, issues }` 才能自我修正；
 *    把异常抛到界面上，等于把一次本来能自愈的调用变成一次失败。
 * 3. **有上限。** 每轮最多 `maxSteps` 次工具调用，到顶就停下并如实说明——
 *    没有上限的循环会烧掉额度，也会让"它到底在干什么"变得不可解释。
 */

import { t } from './i18n.js'
import { describeTarget, impactText } from './proposal.js'

/**
 * 模型侧 function 名的合法形状。
 *
 * 供应商（DeepSeek / Kimi / OpenAI）把 function 名当标识符校验：
 * `^[a-zA-Z0-9_-]+$`；真实名里的点号（`struct.get_document`）会被 400 拒绝。
 * 界面 / 工具表 / 服务端必须继续用真实名，所以只在**发给模型**这一侧做规范化，
 * 收到 `tool_calls` 时再映射回真实名。
 */
export const MODEL_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/

/** OpenAI 兼容接口常见的 function 名长度上限（超过会被供应商拒绝）。 */
export const MODEL_TOOL_NAME_MAX = 64

/** 系统提示词：这些字决定了模型会不会乱猜 id、会不会假装已经改完。 */
export const DEFAULT_SYSTEM_PROMPT = [
  '你是 bio 的模型助手，通过工具操作用户**当前打开**的结构模型。',
  '',
  '工作规则：',
  '1. 改模型前先查状态 / 当前选择（例如 struct_query_selection）；要定位构件就用只读工具拿 id。',
  '2. **不要编造构件 id 或数值。** 工具报"构件不存在"时，用只读工具重新定位，不要把同一个 id 再试一遍。',
  '3. 只读工具（影响面为 read，例如 struct_query_result、struct_run）会直接执行；变更类工具（reversible / irreversible）会先给用户看提案，用户点"应用"后才真正执行。',
  '4. 在提案被应用之前，**不要**在回复里说"已经改好 / 已修改"——你还不知道用户会不会应用。',
  '5. 不可恢复的操作（导出、删除文档）会返回 requiresConfirmation：把它转告用户并等确认，不要自己重试。',
  '6. 做完用一两句中文说明改了什么、涉及几个构件；不要复述坐标，也不要贴工具返回的原始 JSON。',
  t('ai.prompt.tool-names'),
].join('\n')

/** 没有工具可调用时的固定说明。面板与 agent 用同一句话，避免两处措辞漂移。 */
export const NO_TOOLS_TEXT =
  '当前 profile 没有可调用的工具：AI 不能替你改模型，也不会假装能算。请在装配里启用 CAD 或 struct-tools 工具插件。'

/** 工具影响面的取值，与 `bio-core` 的 `ToolImpact` 一致。 */
export const IMPACTS = ['read', 'reversible', 'irreversible']

/* ────────────────── 写工具参数校验（P7.5） ────────────────── */

/** 是否是普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 值 → 消息里的短文本（不抛错）。 */
function describeArg(value) {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value)
  try {
    const json = JSON.stringify(value)
    return json === undefined ? String(value) : json
  } catch {
    return `<${typeof value}>`
  }
}

/**
 * 按参数声明做**最小类型检查**（只检查"会不会把空调用/坏值当成成功"）。
 *
 * @param field 参数路径（用于错误消息）
 * @param value 实参
 * @param spec 参数声明（项目 schema 的形状：`{ type, required, items, properties }`）
 * @param issues 收集问题
 */
function checkArgumentValue(field, value, spec, issues) {
  if (!isRecord(spec)) return
  const type = spec.type
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push(
        `${field}=${describeArg(value)} 不是有限数值（NaN / Infinity / 字符串都不接受；不会被静默转成 0）`,
      )
      return
    }
    if (spec.integer === true && !Number.isInteger(value)) {
      issues.push(`${field}=${describeArg(value)} 必须是整数`)
    }
    return
  }
  if (type === 'string') {
    if (typeof value !== 'string') {
      issues.push(`${field}=${describeArg(value)} 不是字符串`)
      return
    }
    if (value.trim() === '') issues.push(`${field} 不能是空字符串`)
    return
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') issues.push(`${field}=${describeArg(value)} 不是布尔值`)
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) {
      issues.push(`${field}=${describeArg(value)} 不是数组`)
      return
    }
    if (value.length === 0) {
      issues.push(`${field} 是空数组（空数组不会让本工具凭空成功；请给出至少一项）`)
      return
    }
    for (let index = 0; index < value.length; index += 1) {
      checkArgumentValue(`${field}[${index}]`, value[index], spec.items, issues)
    }
    return
  }
  if (type === 'object') {
    if (!isRecord(value)) {
      issues.push(`${field}=${describeArg(value)} 不是对象`)
      return
    }
    const properties = isRecord(spec.properties) ? spec.properties : {}
    for (const [key, childSpec] of Object.entries(properties)) {
      const present = Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined
      if (isRecord(childSpec) && childSpec.required === true && (!present || value[key] === null)) {
        issues.push(`缺少参数：${field}.${key}`)
        continue
      }
      if (present) checkArgumentValue(`${field}.${key}`, value[key], childSpec, issues)
    }
  }
}

/**
 * 写工具调用前的**必填参数校验**（P7.5）。
 *
 * 根因：模型曾对着"移动整个模型"发出 `{}` 的空参数写调用，客户端仍然生成了
 * 确认卡——卡上"没有参数、影响却写 inputHash 变化"，用户根本看不出它什么都没做。
 * 所以写工具在**生成提案之前**按工具声明的 `parameters`（属性上的
 * `required: true`）校验：缺参数 / 空对象 / 坏类型 → 不生成提案卡，把可操作
 * 错误回给模型，让它在下一步自己补参数。
 *
 * 只做"最小"检查：类型、有限数、非空数组、对象里的必填子字段。**不**替模型
 * 补值、不把 `undefined` / `NaN` / `""` 静默转成 0——那正是"看起来成功"的来源。
 *
 * @param name 工具真实名
 * @param args 已解析的参数对象
 * @param declarations 工具声明清单（`tools.list()` 或其他入口；没有 `parameters` 时跳过校验）
 * @returns `{ ok:true }` 或 `{ ok:false, error, issues }`
 */
export function validateToolArguments(name, args, declarations) {
  const declaration = (Array.isArray(declarations) ? declarations : []).find(
    (candidate) => candidate !== null && typeof candidate === 'object' && candidate.name === name,
  )
  // 声明里没有 parameters（旧工具桥 / 测试替身）时无法判断必填——不挡调用，
  // 由服务端工具自己给出领域错误；这里只拦"声明了却明显不满足"的调用。
  if (declaration === undefined || !isRecord(declaration.parameters)) return { ok: true }
  const parameters = declaration.parameters
  const issues = []
  if (!isRecord(args)) {
    return {
      ok: false,
      issues: ['参数必须是 JSON 对象'],
      error: '参数必须是 JSON 对象。本工具不会凭空成功；请补全参数后重试。',
    }
  }
  for (const [key, spec] of Object.entries(parameters)) {
    if (!isRecord(spec)) continue
    const present = Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined
    if (spec.required === true && (!present || args[key] === null)) {
      issues.push(`缺少参数：${key}`)
      continue
    }
    if (present) checkArgumentValue(key, args[key], spec, issues)
  }
  if (issues.length === 0) return { ok: true }
  return {
    ok: false,
    issues,
    error:
      `${issues.join('；')}。本工具不会凭空成功；` +
      '请补齐/修正参数后重试；如果是"整个模型移动"这类请求，先调用对应工具并给出完整参数。',
  }
}

/* ────────────────────── 模型侧工具名：规范化与反解 ────────────────────── */

/** FNV-1a 32 位 → 8 位十六进制。只用于截断 / 撞名后缀，不承担安全职责。 */
function shortHash(text) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0').slice(0, 8)
}

/**
 * 真实工具名 → 发给模型的 function 名。
 *
 * 规则（可读、稳定、可复现）：
 * 1. 每个非法字符换成一个 `_`：`struct.get_document` → `struct_get_document`，
 *    `a..b` → `a__b`。逐个替换而不是把连续非法串压成一个 `_`，是为了让不同
 *    的真实名尽量保持可区分；
 * 2. 超过 64 位时保留 55 位前缀 + `_` + 8 位哈希（FNV-1a），避免长名字截断后撞名；
 * 3. 与 `used` 已有名字冲突时追加 `_2`、`_3`…（后缀也算在 64 位之内）。
 *
 * 这是纯函数：**不修改** `used`。调用方按工具声明顺序依次把结果加进 `used`，
 * 同一会话内映射才是确定、可复现的（见 `buildToolNameMap`）。
 *
 * @param realName 真实工具名（可能带点、空格或超长）
 * @param used 已被占用的模型名集合
 */
export function toModelToolName(realName, used = new Set()) {
  const raw = typeof realName === 'string' ? realName : ''
  let base = raw.replace(/[^A-Za-z0-9_-]/g, '_')
  if (base === '') base = 'tool'
  if (base.length > MODEL_TOOL_NAME_MAX) {
    base = `${base.slice(0, MODEL_TOOL_NAME_MAX - 9)}_${shortHash(raw)}`
  }
  const taken = used instanceof Set ? used : new Set()
  if (!taken.has(base)) return base
  for (let serial = 2; ; serial += 1) {
    const suffix = `_${serial}`
    const trimmed = base.slice(0, Math.max(1, MODEL_TOOL_NAME_MAX - suffix.length))
    const candidate = `${trimmed}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * 建立一次会话的「模型名 → 真实名」映射。
 *
 * **已经合法的真实名先原样占位**：工具表里本来就有 `struct_update_member` 这种
 * 能直接发给模型的名字，不应该因为另一个 `struct.update_member` 规范化后撞上它
 * 而被迫改名——改名会让提示词与旧对话里的名字失效。非法名随后按声明顺序
 * 规范化，冲突时加后缀。
 *
 * @param realNames 工具真实名（`tools.functions()` 的名字，保持注册顺序）
 * @returns `{ byModel, modelNameByReal, realNames, used }`；
 *   `byModel` 是 Map(modelName → realName)，`modelNameByReal` 是反向表
 */
export function buildToolNameMap(realNames) {
  const declared = []
  const seen = new Set()
  for (const name of Array.isArray(realNames) ? realNames : []) {
    if (typeof name !== 'string' || name === '' || seen.has(name)) continue
    seen.add(name)
    declared.push(name)
  }
  const used = new Set()
  const byModel = new Map()
  const modelNameByReal = new Map()
  const reserved = new Set()
  for (const real of declared) {
    if (real.length <= MODEL_TOOL_NAME_MAX && MODEL_TOOL_NAME_PATTERN.test(real)) {
      used.add(real)
      byModel.set(real, real)
      modelNameByReal.set(real, real)
      reserved.add(real)
    }
  }
  for (const real of declared) {
    if (reserved.has(real)) continue
    const model = toModelToolName(real, used)
    used.add(model)
    byModel.set(model, real)
    modelNameByReal.set(real, model)
  }
  return { byModel, modelNameByReal, realNames: new Set(declared), used }
}

/**
 * 模型返回的 function 名 → 真实工具名。
 *
 * 先认精确真实名（有些供应商 / 旧对话会直接回带点的真实名），再查映射表。
 * 合法真实名在建映射时已自映射占位，因此两种情况不会指向不同工具。
 *
 * @returns 真实名；无法识别时返回 `null`（由调用方转成可读的 tool error）
 */
export function resolveModelToolName(modelName, mapping) {
  if (typeof modelName !== 'string' || modelName === '') return null
  if (mapping?.realNames instanceof Set && mapping.realNames.has(modelName)) return modelName
  const mapped = mapping?.byModel instanceof Map ? mapping.byModel.get(modelName) : undefined
  return typeof mapped === 'string' ? mapped : null
}

/** 未知 / 非法工具名 → 可回给模型的错误（列出可用模型名，便于自我修正）。 */
function unknownToolError(modelName, mapping) {
  const available =
    mapping?.byModel instanceof Map ? [...mapping.byModel.keys()].join('、') : ''
  const suffix =
    available === '' ? '' : t('ai.tool-name.available', { tools: available })
  const name = typeof modelName === 'string' && modelName !== '' ? modelName : '(空)'
  if (!MODEL_TOOL_NAME_PATTERN.test(name)) {
    return t('ai.tool-name.invalid', {
      name,
      suggested: toModelToolName(name),
      available: suffix,
    })
  }
  return t('ai.tool-name.unknown', { name, available: suffix })
}

/** 调试日志：记录 sanitized → real，排查"模型到底调了哪个名字"时先看这张表。 */
function logToolNameMapping(mapping) {
  const entries = [...mapping.byModel].filter(([model, real]) => model !== real)
  if (entries.length === 0) return
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug(t('ai.tool-name.mapping-log'), Object.fromEntries(entries))
  }
}

/**
 * 工具名兜底分类。
 *
 * 正常路径是工具声明里的 `impact`（`tools.list()` 的 `ToolDescriptor`，见
 * `bio-core/src/tools.ts`）。但工具桥可能只暴露 `functions()`（投影后的
 * OpenAI schema，没有 impact），这时按名字判断，**宁可多问一次也不擅自改模型**：
 * 名字像只读的（get/query/run/check…）直接执行，其余一律走提案。
 */
const IRREVERSIBLE_NAME =
  /(?:^|[._])(?:save|write|export|download|delete|remove|drop|clear|reset|purge|import|upload|publish|commit)(?:$|[._])/i
const READ_NAME =
  /(?:^|[._])(?:get|query|list|read|check|status|state|describe|find|search|inspect|preview|validate|measure|capacity|run)(?:$|[._])/i

/** 是否是已知的影响面。 */
function isImpact(value) {
  return value === 'read' || value === 'reversible' || value === 'irreversible'
}

/**
 * 判定一次工具调用的影响面。
 *
 * @param name 工具名
 * @param declarations 工具声明清单（`tools.list()` 或 `functions()` 的条目）
 * @returns `{ impact, source }`：`source` 为 `declared`（工具自报）或 `name`（按名字）
 */
export function classifyImpact(name, declarations) {
  const toolName = typeof name === 'string' ? name : ''
  for (const declaration of Array.isArray(declarations) ? declarations : []) {
    if (declaration?.name !== toolName) continue
    if (isImpact(declaration.impact)) return { impact: declaration.impact, source: 'declared' }
  }
  if (IRREVERSIBLE_NAME.test(toolName)) return { impact: 'irreversible', source: 'name' }
  if (READ_NAME.test(toolName)) return { impact: 'read', source: 'name' }
  // 认不出来的名字按可逆变更处理：至少会经过提案；如果其实是不可撤回的，
  // 工具层还会返回 requiresConfirmation，那时再问一次（fail-safe 且不重复问）。
  return { impact: 'reversible', source: 'name' }
}

/**
 * 单个工具 → OpenAI 的 function 声明（只投影协议认识的字段）。
 *
 * `modelName` 是合法 function 名；与真实名不同时，在描述末尾附 `canonical`，
 * 让模型 / 日志仍能对上界面上的真实名。参数 schema 一个字都不改。
 */
function toToolSchema(fn, modelName) {
  const description = typeof fn.description === 'string' ? fn.description : ''
  const canonical =
    modelName === fn.name
      ? ''
      : `${description === '' ? '' : '\n'}（canonical: ${fn.name}）`
  return {
    type: 'function',
    function: {
      name: modelName,
      description: `${description}${canonical}`,
      parameters: fn.parameters,
    },
  }
}

/** 读工具声明清单（带 `impact`）；工具桥损坏时返回空表，而不是让整个循环崩掉。 */
function readDeclarations(tools) {
  if (tools === null || tools === undefined) return []
  const sources = []
  // `list()` 是工具注册表的原始描述符（`ToolDescriptor.impact` 在这里）；
  // `functions()` 是投影后的 OpenAI schema，通常没有 impact。先读前者。
  if (typeof tools.list === 'function') sources.push(tools.list)
  if (typeof tools.functions === 'function') sources.push(tools.functions)
  for (const read of sources) {
    try {
      const listed = read.call(tools)
      if (Array.isArray(listed)) return listed.filter((entry) => entry !== null && typeof entry === 'object')
    } catch {
      // 一个入口坏了就试下一个：界面不该因工具表实现的小毛病而整块失效
    }
  }
  return []
}

/**
 * 读模型侧的 function schema。
 *
 * **只认 `functions()`**：`list()` 里的 `parameters` 是 `bio-core` 的参数声明形状
 * （`{ field: { type, ... } }`），不是 OpenAI 的 JSON Schema；拿它去发请求，
 * 模型会收到一份语法上像 schema、语义上完全错的东西。没有 `functions()` 时
 * 按"没有工具"处理，而不是猜一份。
 */
function readFunctions(tools) {
  if (tools === null || tools === undefined) return []
  if (typeof tools.functions !== 'function') return []
  try {
    const listed = tools.functions()
    return Array.isArray(listed)
      ? listed.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.name === 'string')
      : []
  } catch {
    return []
  }
}

/** 规范值 → 回给模型的 JSON。 */
function toModelPayload(outcome) {
  if (outcome.ok) return { ok: true, result: outcome.value }
  return {
    ok: false,
    error: outcome.error,
    // 这两个标记必须带给模型：否则它既不知道"差一个确认"，也不知道"用户拒了"
    ...(outcome.issues === undefined ? {} : { issues: outcome.issues }),
    ...(outcome.requiresConfirmation === true ? { requiresConfirmation: true } : {}),
    ...(outcome.cancelled === true ? { cancelled: true } : {}),
  }
}

/** 规范值 → 面板上那一行人话。 */
function toHumanText(outcome) {
  if (!outcome.ok) return outcome.error
  const first = Array.isArray(outcome.content) ? outcome.content[0] : undefined
  return first?.text ?? '已完成'
}

/** 异常 → 一行可显示的文本。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 解析工具调用参数；畸形参数变成可回给模型的错误，不抛出。 */
function parseArguments(call) {
  const raw = call?.function?.arguments
  if (raw === undefined || raw === '') return { args: {} }
  // 标准 OpenAI 兼容接口把 arguments 作为 JSON 字符串给出；但有些供应商 /
  // 代理会直接给对象。两种都接受，畸形才报错——模型没必要因为传输形状被罚。
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return { args: raw }
  }
  if (typeof raw !== 'string') {
    return { error: '工具参数必须是 JSON 对象或 JSON 字符串' }
  }
  try {
    const args = JSON.parse(raw)
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return { error: '工具参数必须是一个 JSON 对象' }
    }
    return { args }
  } catch {
    return { error: t('ai.tool-args.invalid-json') }
  }
}

/** 一条工具消息（与 assistant 的 tool_calls 逐条配对）。 */
function toolMessage(call, outcome) {
  return {
    role: 'tool',
    tool_call_id: call?.id ?? '',
    content: JSON.stringify(toModelPayload(outcome)),
  }
}

/**
 * 建一个工具调用循环。
 *
 * @param options.chat 发一轮对话：`({ messages, tools }) => ({ message })`。
 *   `message` 可能是纯文本，也可能带 `tool_calls`。
 * @param options.getTools 取工具入口（每次调用时取，工具表可能晚于面板挂载）：
 *   `() => window.__draftTools | null`。需要 `functions()` 与 `call()`；
 *   可选 `list()`（带 `impact` 的声明）与 `preview(name, args)`（提案卡预览）。
 * @param options.tools 静态工具入口（测试/脚本用；给了 `getTools` 时以 `getTools` 为准）。
 * @param options.maxSteps 单轮最多几次工具调用，缺省 8。
 * @param options.systemPrompt 覆盖默认系统提示词。
 * @param options.onConfirm 不可撤销操作需要二次确认时调用：`(request) => Promise<boolean>`。
 *   不给的话，`requiresConfirmation` 会原样回给模型，由它转告用户。
 */
export function createAgent(options) {
  const { chat } = options ?? {}
  if (typeof chat !== 'function') {
    throw new Error('createAgent 需要一个 chat 函数')
  }
  const getTools =
    typeof options.getTools === 'function' ? options.getTools : () => options.tools ?? null
  const maxSteps = options.maxSteps ?? 8
  const systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT
  const onConfirm = typeof options.onConfirm === 'function' ? options.onConfirm : undefined

  /** 当前会话；提案暂停时保留，`apply()` / `cancel()` 从同一处继续。 */
  let session = null
  let proposalSequence = 0

  /** 调一次工具；工具桥本身不抛错，这里兜的是它内部意外。 */
  const callTool = async (tools, name, args, callOptions) => {
    try {
      return await tools.call(name, args, callOptions)
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  /** 执行一次只读调用，发 `tool` 事件并返回规范值。`name` 已经是真实名。 */
  const invokeRead = async (state, name, args, impact, signal) => {
    const outcome = await callTool(state.tools, name, args, undefined)
    // 停止后到达的只读结果**丢掉**：它不是用户要的答案，继续显示会让人
    // 误以为"停止前它算完了"。
    if (signal?.aborted === true) {
      state.onEvent({
        type: 'tool',
        name,
        ok: false,
        message: '已停止：这次只读调用的结果已丢弃',
        arguments: args,
        impact,
        readOnly: true,
        cancelled: true,
      })
      return { ok: false, error: '已停止：结果丢弃', cancelled: true }
    }
    state.onEvent({
      type: 'tool',
      name,
      ok: outcome.ok === true,
      message: toHumanText(outcome),
      arguments: args,
      impact,
      readOnly: true,
    })
    return outcome
  }

  /**
   * 执行一次变更调用。
   *
   * 不可撤销的性质可能由工具层再次声明（`requiresConfirmation`）：应用之后
   * 还要再问用户一次，这是"二次确认"的来源。确认是**调用方**的职责，
   * 模型没有资格替用户点头。
   */
  const invokeChange = async (state, name, args, impact) => {
    // `reversible` 的确认就是**提案卡被应用**：用户已经点过"应用"，这里直接带
    // `confirmed:true`。服务端网关要求可逆操作带这个标志（它不从 arguments 读，
    // 模型无法自己放行）。`irreversible` 仍先裸调：等工具层用
    // `requiresConfirmation` 再问一次，避免用提案卡替代"不可恢复"的二次确认。
    let outcome = await callTool(
      state.tools,
      name,
      args,
      impact === 'reversible' ? { confirmed: true } : undefined,
    )

    if (outcome.ok === false && outcome.requiresConfirmation === true) {
      if (onConfirm === undefined) {
        state.onEvent({
          type: 'tool',
          name,
          ok: false,
          message: `${toHumanText(outcome)}（需要用户确认）`,
          arguments: args,
          impact: isImpact(outcome.impact) ? outcome.impact : impact,
          readOnly: false,
        })
        return outcome
      }

      state.onEvent({
        type: 'confirm',
        name,
        message: outcome.error,
        arguments: args,
        impact: isImpact(outcome.impact) ? outcome.impact : impact,
      })
      let allowed = false
      try {
        allowed = await onConfirm({
          name,
          arguments: args,
          impact: isImpact(outcome.impact) ? outcome.impact : impact,
          message: outcome.error,
        })
      } catch {
        // 确认界面自己坏了：按"用户没有点头"处理，绝不默认执行不可撤销操作
        allowed = false
      }
      if (allowed !== true) {
        outcome = { ok: false, error: '用户取消了这次操作', cancelled: true }
      } else {
        outcome = await callTool(state.tools, name, args, { confirmed: true })
      }
    }

    if (outcome.ok === true) state.writesApplied += 1
    state.onEvent({
      type: 'tool',
      name,
      ok: outcome.ok === true,
      message: toHumanText(outcome),
      arguments: args,
      impact: isImpact(outcome.impact) ? outcome.impact : impact,
      readOnly: false,
      ...(outcome.cancelled === true ? { cancelled: true } : {}),
    })
    return outcome
  }

  /** 组一张提案卡要的数据；预览失败不影响提案本身（只是少几行）。`name` 是真实名。 */
  const buildProposal = async (state, name, args, impact) => {
    let preview
    if (typeof state.tools.preview === 'function') {
      try {
        preview = await state.tools.preview(name, args)
      } catch {
        preview = undefined
      }
    }
    const validPreview = preview !== null && typeof preview === 'object' ? preview : undefined
    const rawChanges = Array.isArray(validPreview?.changes) ? validPreview.changes : []
    const changes = rawChanges
      .filter((change) => change !== null && typeof change === 'object')
      .map((change) => ({
        ...(typeof change.target === 'string' ? { target: change.target } : {}),
        field: typeof change.field === 'string' && change.field !== '' ? change.field : '字段',
        ...(change.from === undefined ? {} : { from: change.from }),
        ...(change.to === undefined ? {} : { to: change.to }),
      }))
    const target =
      typeof validPreview?.target === 'string' && validPreview.target !== ''
        ? validPreview.target
        : describeTarget(args)
    return {
      id: `proposal-${++proposalSequence}`,
      name,
      arguments: args,
      impact,
      irreversible: impact === 'irreversible',
      ...(target === null ? {} : { target }),
      changes,
      impactText:
        typeof validPreview?.impact === 'string' && validPreview.impact !== ''
          ? validPreview.impact
          : impactText(impact),
      ...(typeof validPreview?.warning === 'string' && validPreview.warning !== ''
        ? { warning: validPreview.warning }
        : {}),
      // "查看证据"要看到的就是模型当时发出的那次调用，不加工、不摘要
      evidence: {
        tool: name,
        arguments: args,
        ...(validPreview === undefined ? {} : { preview: validPreview }),
      },
    }
  }

  /**
   * 依次处理一次 assistant 消息里的工具调用。
   *
   * 只读工具直接执行；遇到第一个变更工具就**停下**，把剩下的调用存进
   * `state.pending.rest`，等用户决定后再从那里继续。返回 `null` 表示都处理完了。
   */
  const processCalls = async (state, calls, start) => {
    for (let index = start; index < calls.length; index++) {
      const call = calls[index]
      const modelName = call?.function?.name ?? ''
      const name = resolveModelToolName(modelName, state.toolNames)

      // 名字解析不出来也要回一条配对的 tool 消息：assistant 的 tool_calls 已经
      // 写进历史，缺了它下一轮请求会被供应商判为非法。错误要可读、可自我修正。
      if (name === null) {
        const message = unknownToolError(modelName, state.toolNames)
        state.onEvent({ type: 'tool', name: modelName, ok: false, message, readOnly: false })
        state.messages.push(toolMessage(call, { ok: false, error: message }))
        continue
      }

      const parsed = parseArguments(call)

      if (parsed.error !== undefined) {
        const outcome = { ok: false, error: parsed.error }
        state.onEvent({ type: 'tool', name, ok: false, message: parsed.error, readOnly: false })
        state.messages.push(toolMessage(call, outcome))
        continue
      }

      const declarations = readDeclarations(state.tools)
      const { impact } = classifyImpact(name, declarations)

      // 写工具先校验必填参数：空参 / 缺参 / 坏类型**不生成提案卡**（P7.5）。
      // 直接把可操作错误回给模型（tool 消息）与用户（tool 事件），让它下一步
      // 补参数；绝不把一次什么都没做的调用包装成"待确认变更"。
      if (impact !== 'read') {
        const validation = validateToolArguments(name, parsed.args, declarations)
        if (!validation.ok) {
          const outcome = { ok: false, error: validation.error, issues: validation.issues }
          state.onEvent({
            type: 'tool',
            name,
            ok: false,
            message: validation.error,
            arguments: parsed.args,
            impact,
            readOnly: false,
            invalidArguments: true,
          })
          state.messages.push(toolMessage(call, outcome))
          continue
        }
      }

      if (impact === 'read') {
        const outcome = await invokeRead(state, name, parsed.args, impact, state.signal)
        state.messages.push(toolMessage(call, outcome))
        if (state.signal?.aborted === true) return stoppedResult(state)
        continue
      }

      // 变更类：先建提案（预览 / 影响面始终要给用户看）。
      const proposal = await buildProposal(state, name, parsed.args, impact)

      // 计划执行：用户已经批准了整份计划（含这条写任务的验收标准），
      // 提案不再暂停——否则一条计划要点几十次"应用"。不可撤销操作仍由
      // invokeChange 里的 onConfirm 逐条确认。
      if (state.autoApplyWrites === true) {
        state.onEvent({ type: 'proposal', proposal, autoApplied: true })
        const outcome = await invokeChange(state, name, parsed.args, impact)
        state.messages.push(toolMessage(call, outcome))
        if (state.signal?.aborted === true) return stoppedResult(state)
        continue
      }

      // 交互式对话：先暂停。工具一次都不能调——这就是"提案"的含义。
      state.pending = {
        call,
        name,
        args: parsed.args,
        impact,
        rest: calls.slice(index + 1),
        proposal,
      }
      state.onEvent({ type: 'proposal', proposal })
      return { status: 'proposal', proposal, messages: state.messages }
    }
    return null
  }

  /** 停止结果：保留消息与"已生效的写"计数，调用方据此向用户说明。 */
  const stoppedResult = (state) => {
    const text =
      state.writesApplied > 0
        ? `已停止；此前 ${state.writesApplied} 项修改已生效（不可自动回滚，可用撤销恢复）。`
        : '已停止；本次没有修改模型。'
    state.onEvent({ type: 'stopped', text, writesApplied: state.writesApplied })
    session = null
    return {
      status: 'stopped',
      text,
      messages: state.messages,
      writesApplied: state.writesApplied,
    }
  }

  /** 在下一个 step 边界注入中途补充的指令。 */
  const injectSteers = (state) => {
    if (state.steps === 0) return
    if (typeof state.takeSteers !== 'function') return
    let steers = []
    try {
      steers = state.takeSteers()
    } catch {
      steers = []
    }
    if (!Array.isArray(steers) || steers.length === 0) return
    for (const raw of steers) {
      const text = typeof raw === 'string' ? raw : raw?.content
      if (typeof text !== 'string' || text.trim() === '') continue
      const marked = `（用户中途补充）${text}`
      state.messages.push({ role: 'user', content: marked })
      state.onEvent({ type: 'steer', text, message: marked })
    }
  }

  /** 循环主体：对话 → 工具 → 再对话，直到结论、上限或提案暂停。 */
  const continueLoop = async (state) => {
    while (state.steps < maxSteps) {
      if (state.signal?.aborted === true) return stoppedResult(state)
      injectSteers(state)
      state.steps += 1
      state.onEvent({ type: 'step', step: state.steps })

      // 传副本：调用方（或测试）拿到的请求不应该被后续 push 追改，
      // 否则"当时发出去的是什么"会变成不可复现的问题。
      const reply = await chat(
        {
          messages: [...state.messages],
          tools: state.schemas.length === 0 ? undefined : state.schemas,
          ...(state.role === undefined ? {} : { role: state.role }),
        },
        {
          ...(state.signal === undefined ? {} : { signal: state.signal }),
          onDelta: (text) => {
            if (typeof text === 'string' && text !== '') state.onEvent({ type: 'delta', text })
          },
        },
      )
      if (state.signal?.aborted === true) {
        const message = reply?.message ?? reply
        const content = message?.content ?? null
        if (typeof content === 'string' && content !== '') {
          state.messages.push({ role: 'assistant', content })
        }
        return stoppedResult(state)
      }
      const message = reply?.message ?? reply
      const content = message?.content ?? null
      const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []

      // 助手消息必须原样写回历史：工具调用与它之后的 tool 消息是配对关系，
      // 少了这一条，下一轮请求会被供应商判为非法。
      state.messages.push({
        role: 'assistant',
        content,
        ...(calls.length === 0 ? {} : { tool_calls: calls }),
      })

      if (calls.length === 0) {
        const text = content ?? ''
        state.onEvent({ type: 'assistant', text })
        session = null
        return { status: 'done', text, messages: state.messages }
      }

      const paused = await processCalls(state, calls, 0)
      if (paused !== null) return paused
    }

    const text = `已达到单轮 ${maxSteps} 次工具调用的上限，先停在这里。可以让我继续。`
    state.onEvent({ type: 'assistant', text })
    session = null
    return { status: 'limit', text, messages: state.messages }
  }

  /** 用户做出决定后继续同一个会话：应用或取消当前提案，再处理排在后面的调用。 */
  const decide = async (apply) => {
    if (session === null || session.pending === null) {
      throw new Error('没有待确认的提案：先 run() 一次，等 proposal 事件出现')
    }
    const state = session
    const pending = state.pending
    state.pending = null

    let outcome
    if (apply) {
      outcome = await invokeChange(state, pending.name, pending.args, pending.impact)
    } else {
      outcome = { ok: false, error: '用户取消了这次变更（没有修改模型）', cancelled: true }
      state.onEvent({
        type: 'tool',
        name: pending.name,
        ok: false,
        message: '已取消，没有修改模型',
        arguments: pending.args,
        impact: pending.impact,
        readOnly: false,
        cancelled: true,
      })
    }
    state.messages.push(toolMessage(pending.call, outcome))
    if (state.signal?.aborted === true) return stoppedResult(state)

    const paused = await processCalls(state, pending.rest, 0)
    if (paused !== null) return paused
    return continueLoop(state)
  }

  return {
    /**
     * 跑一轮。
     *
     * @param userText 用户这次说的话
     * @param runOptions.history 之前的对话（不含系统提示词）
     * @param runOptions.onEvent 进度回调：`step` / `delta` / `steer` / `tool` /
     *   `proposal` / `confirm` / `assistant` / `stopped` / `no-tools`
     * @param runOptions.signal 中止信号：停止后不再发起新 step
     * @param runOptions.takeSteers 每个 step 边界取用户中途补充的指令
     * @param runOptions.autoApplyWrites 计划批准后自动应用写提案（不可逆仍二次确认）
     * @param runOptions.role 交给 chat 的角色（planner / modeler / reviewer）
     * @returns `{ status, text?, proposal?, messages, writesApplied? }`；`status` 为
     *   `done` / `limit` / `proposal` / `stopped` / `no-tools`
     */
    async run(userText, runOptions = {}) {
      if (session !== null && session.pending !== null) {
        throw new Error('还有一项待确认的变更：先应用或取消，再发下一条指令')
      }

      const tools = (() => {
        try {
          return getTools()
        } catch {
          // 工具入口的 getter 自己抛错（例如 CAD 桥装配失败）：按"没有工具"处理，
          // 让界面说"没有可调用的工具"，而不是把一个装配错误伪装成模型调用失败。
          return null
        }
      })()
      const onEvent = typeof runOptions.onEvent === 'function' ? runOptions.onEvent : () => {}
      const functions = readFunctions(tools).filter((fn) => fn.name !== '')

      // 没有工具时**不调用模型**：一次没有工具可用的模型调用只会换来一段
      // "我无法操作"的文字，既烧额度又不像真的在干活。如实报告即可。
      if (tools === null || tools === undefined || functions.length === 0) {
        onEvent({ type: 'no-tools' })
        return { status: 'no-tools', text: NO_TOOLS_TEXT, messages: [] }
      }

      // 映射在建 schema 的同一处生成：模型看到的名字与反解用的表必须同源，
      // 否则"schema 里是 A、回来解析成 B"这种错位只会在真机上暴露。
      const toolNames = buildToolNameMap(functions.map((fn) => fn.name))
      logToolNameMapping(toolNames)

      session = {
        messages: [
          { role: 'system', content: systemPrompt },
          ...(Array.isArray(runOptions.history) ? runOptions.history : []),
          { role: 'user', content: userText },
        ],
        onEvent,
        tools,
        steps: 0,
        toolNames,
        schemas: functions.map((fn) =>
          toToolSchema(fn, toolNames.modelNameByReal.get(fn.name) ?? fn.name),
        ),
        pending: null,
        signal: runOptions.signal,
        takeSteers: runOptions.takeSteers,
        autoApplyWrites: runOptions.autoApplyWrites === true,
        role: runOptions.role,
        writesApplied: 0,
      }
      return continueLoop(session)
    },

    /** 应用当前提案：这时才第一次调用变更工具。 */
    async apply() {
      return decide(true)
    },

    /** 取消当前提案：不调用工具，把 `cancelled` 回给模型。 */
    async cancel() {
      return decide(false)
    },

    /** 当前待确认的提案（没有时为 `null`）。 */
    get pendingProposal() {
      return session?.pending?.proposal ?? null
    },
  }
}
