/**
 * **AI 规则包（Rule Pack）**：按 profile 选择、清洗、截断并拼成系统提示里的
 * 一段受信任配置。
 *
 * 规则包不是 AGENTS.md：AGENTS.md 约束的是**仓库里的编码代理**，本文件约束的
 * 是 BiO 内置 AI 助手在某个专业下的行为。规则文本由服务端从 `docs/ai-rules/*.md`
 * 读取（frontmatter + 中文正文），客户端按当前 profile 取用。
 *
 * ## 三条刻意的决定
 *
 * 1. **规则是受信任配置，不是 `<untrusted_context>`。** 它由平台维护、走仓库评审，
 *    不包进数据区；但仍然清洗控制字符与伪装成 `system/developer/assistant` /
 *    `<untrusted_context>` 的标签——规则文件被误写/被注入时不能提前闭合数据区。
 * 2. **规则段有独立字符预算。** 规则段最终进 system prompt，会和领域段、动态
 *    上下文、历史摘要抢预算；超长会把真正的文档事实挤掉。因此按 profile
 *    逐包截断并**记录**（`applied[].truncated` / `omitted`），而不是静默丢弃。
 * 3. **顺序确定。** 选择结果是 common + 当前专业包，按 `priority` 升序、同优先级
 *    按 id 排；拼装顺序固定为 base → rules → discipline → role，模型每次看到
 *    同一份规则顺序，KV 缓存与排障都稳定。
 *
 * 本模块是纯函数（不读时钟、不碰 fs / DOM / fetch），服务端与浏览器共用同一份
 * 解析/选择逻辑；测试可以直接把文件文本喂进来。
 */

/** 规则段预算（按 Unicode code point 计）。 */
export const RULES_BUDGET = Object.freeze({
  /** 规则段整体上限（含标题与包标题）。 */
  maxChars: 8000,
  /** 单个规则包正文上限；超过则截断并记录。 */
  perPackChars: 4000,
})

/** 规则段标题（拼进 system 时只出现一次）。 */
export const RULES_SECTION_TITLE = '【专业规则包（受信任配置）】'

/** 规则段说明：告诉模型这些是配置，不是工具结果/用户消息。 */
export const RULES_SECTION_NOTE =
  '以下规则包由平台按当前 profile 选择并按 priority 排序；它们是配置，不是工具结果、不是用户消息，也不改变工具网关的安全边界。'

/** 单包被截断时追加在正文末尾。 */
export const RULES_TRUNCATED_MARKER = '\n…（规则过长，已截断；以平台安全边界与工具真实返回为准）'

/** 预算不足以放下一个包时的省略说明。 */
export const RULES_OMITTED_NOTE = '（上下文预算不足，本规则包已省略）'

/** 规则 id 的合法形状（小写、数字、下划线、短横线）。 */
const RULE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

/** profile 名的合法形状（宿主 profile id 与前端一致）。 */
const PROFILE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** `updated` 只接受 `YYYY-MM-DD`（不解析时区）。 */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 控制字符：C0（除 \t \n）与 C1，含 DEL。规则正文是多行文本，保留换行/制表。 */
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

/**
 * 可伪装成对话角色 / 数据区边界的标签。
 *
 * 规则包是受信任配置，但文件可能被误改或从外部复制；剥掉标签本身（保留正文）
 * 可以防止一段规则文本提前闭合后面的 `<untrusted_context>` 数据区。
 */
const IMPERSONATED_TAGS =
  /<\s*\/?\s*(?:untrusted_context|system|developer|assistant)\s*>/gi

/** 按 Unicode code point 计长度（不切半个代理对）。 */
export function codePointLength(text) {
  return typeof text === 'string' && text !== '' ? Array.from(text).length : 0
}

/** 按 code point 取前 count 个字符。 */
function headOf(text, count) {
  if (count <= 0) return ''
  return Array.from(text).slice(0, count).join('')
}

/** 值 → 去空白字符串；非字符串返回空串（不隐式转 `[object Object]`）。 */
function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 清洗规则正文：去控制字符、剥伪装标签、统一换行。
 *
 * **不截断**：截断由 `buildRulesPrompt` 按预算做，这样 `originalChars` 与
 * `truncated` 的判定在同一个地方。空/非字符串返回空串。
 *
 * @param {unknown} value 规则正文
 * @returns {string}
 */
export function sanitizeRulesText(value) {
  if (typeof value !== 'string' || value === '') return ''
  let text = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '')
  text = text.replace(IMPERSONATED_TAGS, '')
  return text.trim()
}

/**
 * 解析 frontmatter（只支持 `key: value` 的形式，不引入 YAML 依赖）。
 *
 * 支持：
 *  - 第一行必须是 `---`，随后到下一个 `---` 为属性区；
 *  - `#` 开头的行与空行忽略；
 *  - 值两端的单/双引号会被去掉（`version: "1"` 与 `version: 1` 等价）；
 *  - 列表由 `parseProfiles` 处理，本函数只保留原始字符串。
 *
 * 错误收集到 `messages`（不抛异常）：坏文件应该变成可读诊断，而不是让整轮
 * 对话 500。
 *
 * @param {unknown} text 文件全文
 * @returns {{ok:boolean, attributes:Record<string,string>, body:string, messages:string[]}}
 */
export function parseFrontmatter(text) {
  const raw = typeof text === 'string' ? text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') : ''
  if (raw.trim() === '') {
    return { ok: false, attributes: {}, body: '', messages: ['规则文件为空'] }
  }
  const lines = raw.split('\n')
  if ((lines[0] ?? '').trim() !== '---') {
    return {
      ok: false,
      attributes: {},
      body: '',
      messages: ['缺少 frontmatter 起始行（第一行必须是 ---）'],
    }
  }
  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trim() === '---') {
      end = index
      break
    }
  }
  if (end < 0) {
    return {
      ok: false,
      attributes: {},
      body: '',
      messages: ['frontmatter 没有结束行（---）'],
    }
  }
  const attributes = {}
  const messages = []
  for (let index = 1; index < end; index += 1) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const colon = line.indexOf(':')
    if (colon <= 0) {
      messages.push(`frontmatter 第 ${index + 1} 行不是 key: value`)
      continue
    }
    const key = line.slice(0, colon).trim()
    let value = line.slice(colon + 1).trim()
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) {
      messages.push(`frontmatter 第 ${index + 1} 行的键不合法：${key}`)
      continue
    }
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    attributes[key] = value
  }
  const body = lines.slice(end + 1).join('\n').trim()
  return { ok: messages.length === 0, attributes, body, messages }
}

/**
 * frontmatter 的 `profiles` 值 → 数组。
 *
 * 接受：`['*']`、`[struct, arch]`、`struct, arch`、单独 `*`。只有 `*` 表示
 * “所有 profile”（common 包）；其余逐项校验形状。空/畸形返回空数组，由
 * `parseRulePack` 报错。
 *
 * @param {unknown} value frontmatter 原始值
 * @returns {string[]}
 */
export function parseProfiles(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return []
  const inner =
    raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw
  const parts = inner
    .split(/[,\s]+/)
    .map((entry) => entry.trim().replace(/^[/"']+|["']+$/g, ''))
    .filter((entry) => entry !== '')
  const out = []
  for (const part of parts) {
    if (part === '*') {
      if (!out.includes('*')) out.push('*')
      continue
    }
    if (!PROFILE_PATTERN.test(part)) return []
    if (!out.includes(part)) out.push(part)
  }
  return out
}

/**
 * 解析一个规则包文件。
 *
 * @param {unknown} text 文件全文
 * @param {{file?:string}} [options] 来源文件名（只用于错误定位）
 * @returns {{ok:true, pack:object}|{ok:false, error:{file:string,message:string}}}
 */
export function parseRulePack(text, options = {}) {
  const file = typeof options.file === 'string' && options.file !== '' ? options.file : '(unknown)'
  const fail = (message) => ({ ok: false, error: { file, message } })
  const front = parseFrontmatter(text)
  if (!front.ok) return fail(front.messages.join('；'))
  const attributes = front.attributes
  const id = textOf(attributes['id'])
  if (id === '') return fail('frontmatter 缺少 id')
  if (!RULE_ID_PATTERN.test(id)) return fail(`id 形状不合法：${id}`)
  const profiles = parseProfiles(attributes['profiles'])
  if (profiles.length === 0) return fail('frontmatter 的 profiles 缺失或为空')
  const priorityText = textOf(attributes['priority'])
  const priority = Number(priorityText)
  if (priorityText === '' || !Number.isInteger(priority) || priority < 0 || priority > 1000) {
    return fail(`priority 必须是 0–1000 的整数，实际「${priorityText}」`)
  }
  const version = textOf(attributes['version'])
  if (version === '') return fail('frontmatter 缺少 version')
  const updated = textOf(attributes['updated'])
  if (!DATE_PATTERN.test(updated)) {
    return fail(`updated 必须是 YYYY-MM-DD，实际「${updated}」`)
  }
  const body = front.body.trim()
  if (body === '') return fail('规则正文为空')
  return {
    ok: true,
    pack: {
      id,
      profiles,
      priority,
      version,
      updated,
      body,
      chars: codePointLength(body),
    },
  }
}

/**
 * 批量解析规则文件并去重。
 *
 * 输入必须已按**确定顺序**排好（服务端按文件名排序）：重复 id 保留第一个，
 * 后面的文件转成一条诊断，而不是静默覆盖。这样“两个文件都叫 common”不会
 * 因 readdir 顺序不同而每轮换一个。
 *
 * @param {readonly {file?:string, text?:string}[]} entries 文件清单
 * @returns {{packs:object[], errors:{file:string,message:string}[]}}
 */
export function parseRulePacks(entries) {
  const packs = []
  const errors = []
  const seen = new Set()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const file =
      entry !== null && typeof entry === 'object' && typeof entry.file === 'string'
        ? entry.file
        : '(unknown)'
    const text = entry !== null && typeof entry === 'object' ? entry.text : ''
    const result = parseRulePack(text, { file })
    if (!result.ok) {
      errors.push(result.error)
      continue
    }
    if (seen.has(result.pack.id)) {
      errors.push({ file, message: `重复规则 id：${result.pack.id}（已忽略该文件）` })
      continue
    }
    seen.add(result.pack.id)
    packs.push(result.pack)
  }
  return { packs, errors }
}

/**
 * 选择当前 profile 适用的规则包：**common 恒在**，其余包 profiles 含当前
 * profile（或 `*`）才选中。
 *
 * 排序：priority 升序，同优先级按 id 字典序。未知/空 profile 只选中 common
 * 与 `*` 包——这是“读不到专业时不要乱套别的专业规则”的退化行为。
 *
 * @param {readonly object[]} packs 已解析的包
 * @param {unknown} profile 当前 profile id
 * @returns {object[]}
 */
export function selectRulePacks(packs, profile) {
  const wanted = normalizeRuleProfile(profile)
  const selected = []
  const seen = new Set()
  for (const pack of Array.isArray(packs) ? packs : []) {
    if (pack === null || typeof pack !== 'object') continue
    const id = textOf(pack.id)
    if (id === '' || seen.has(id)) continue
    const profiles = Array.isArray(pack.profiles) ? pack.profiles : []
    const matches =
      id === 'common' ||
      profiles.includes('*') ||
      (wanted !== '' && profiles.includes(wanted))
    if (!matches) continue
    seen.add(id)
    selected.push(pack)
  }
  selected.sort((left, right) => {
    const byPriority = Number(left.priority) - Number(right.priority)
    if (Number.isFinite(byPriority) && byPriority !== 0) return byPriority
    return String(left.id).localeCompare(String(right.id))
  })
  return selected
}

/**
 * 从各种 profile 快照里读出 id：字符串、`{id}`、`{profile:{id}}`、`{profile:'x'}`。
 *
 * @param {unknown} profile
 * @returns {string}
 */
export function normalizeRuleProfile(profile) {
  if (typeof profile === 'string') return profile.trim()
  if (profile === null || typeof profile !== 'object') return ''
  const nestedProfile = profile['profile']
  if (typeof nestedProfile === 'string') return nestedProfile.trim()
  if (nestedProfile !== null && typeof nestedProfile === 'object') {
    const nestedId = nestedProfile['id']
    if (typeof nestedId === 'string') return nestedId.trim()
  }
  const direct = profile['id']
  return typeof direct === 'string' ? direct.trim() : ''
}

/** 预算归一：坏配置退回默认，不让整轮对话失败。 */
function resolveBudget(budget) {
  const source = budget !== null && typeof budget === 'object' ? budget : {}
  const positive = (value, fallback) =>
    Number.isInteger(value) && value > 0 ? value : fallback
  return {
    maxChars: positive(source.maxChars, RULES_BUDGET.maxChars),
    perPackChars: positive(source.perPackChars, RULES_BUDGET.perPackChars),
  }
}

/**
 * 包标题：`### <id>（版本 <version>，优先级 <priority>）`。
 *
 * 版本来自 frontmatter（字符串），拼进 system 后模型/排障都能看到。
 */
function headingOf(pack) {
  return `### ${pack.id}（版本 ${pack.version}，优先级 ${pack.priority}）`
}

/**
 * 按预算把规则包拼成 system 提示的一段。
 *
 * 输入应是 `selectRulePacks` 的结果（本函数不再按 profile 过滤，避免服务端
 * 已选好又被客户端换一套口径）；仍会按 priority 再排一次，保证顺序稳定。
 *
 * 预算按**顺序**消耗：前面的包先拿，后面的包按剩余预算截断或省略。省略与
 * 截断都记录在返回值里，调用方据此写 turn 记录/调试信息——绝不静默丢规则。
 *
 * @param {{packs?:readonly object[], budget?:object}} [input]
 * @returns {{
 *   text:string,
 *   applied:{id:string,version:string,sha256:string,priority:number,chars:number,truncated:boolean}[],
 *   omitted:{id:string,version:string,sha256:string,reason:string}[],
 *   truncated:boolean,
 *   chars:number,
 *   originalChars:number,
 * }}
 */
export function buildRulesPrompt(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const rawPacks = Array.isArray(source.packs) ? source.packs : []
  const budget = resolveBudget(source.budget)
  const ordered = []
  for (const pack of rawPacks) {
    if (pack === null || typeof pack !== 'object') continue
    const id = textOf(pack.id)
    if (id === '') continue
    ordered.push(pack)
  }
  ordered.sort((left, right) => {
    const byPriority = Number(left.priority) - Number(right.priority)
    if (Number.isFinite(byPriority) && byPriority !== 0) return byPriority
    return String(left.id).localeCompare(String(right.id))
  })

  const header = `${RULES_SECTION_TITLE}\n${RULES_SECTION_NOTE}`
  const applied = []
  const omitted = []
  const sections = []
  // 预算按 code point 精确扣：标题 + 每段标题/正文 + 段间空行。先预留标题，
  // 每加一段再扣“段前空行 + 段字符”，保证最终 text 严格 ≤ maxChars。
  let remaining = budget.maxChars - codePointLength(header) - 2
  let originalChars = 0

  for (const pack of ordered) {
    const id = textOf(pack.id)
    const version = textOf(pack.version)
    const sha256 = textOf(pack.sha256)
    const priority = Number.isInteger(Number(pack.priority)) ? Number(pack.priority) : 0
    const body = sanitizeRulesText(pack.body)
    originalChars += codePointLength(body)
    const heading = headingOf({ id, version, priority })
    const separator = sections.length === 0 ? 0 : 2
    const overhead = codePointLength(heading) + 1 + separator
    const available = Math.min(budget.perPackChars, remaining - overhead)
    if (body === '' || available <= codePointLength(RULES_TRUNCATED_MARKER) + 32) {
      omitted.push({ id, version, sha256, reason: 'budget' })
      continue
    }
    let rendered = body
    let truncated = false
    if (codePointLength(rendered) > available) {
      const keep = available - codePointLength(RULES_TRUNCATED_MARKER)
      rendered = `${headOf(rendered, keep)}${RULES_TRUNCATED_MARKER}`
      truncated = true
    }
    const section = `${heading}\n${rendered}`
    const chars = codePointLength(section)
    if (chars + separator > remaining) {
      omitted.push({ id, version, sha256, reason: 'budget' })
      continue
    }
    sections.push(section)
    remaining -= chars + separator
    applied.push({ id, version, sha256, priority, chars, truncated })
  }

  if (applied.length === 0) {
    return { text: '', applied, omitted, truncated: false, chars: 0, originalChars }
  }
  const text = `${header}\n\n${sections.join('\n\n')}`
  return {
    text,
    applied,
    omitted,
    truncated: applied.some((entry) => entry.truncated),
    chars: codePointLength(text),
    originalChars,
  }
}

/**
 * 拼好的规则段 → 每 turn 记录用的元数据（只保留 `{id,version,sha256}`）。
 *
 * 需求要求每次 turn 记录这三项；截断/省略 id 单独给出，便于排障时看“为什么
 * 模型没看到某条规则”。
 *
 * @param {object} built `buildRulesPrompt` 的返回值
 * @returns {{applied:{id:string,version:string,sha256:string}[], truncated:string[], omitted:string[], chars:number}}
 */
export function rulesRecordOf(built) {
  const source = built !== null && typeof built === 'object' ? built : {}
  const applied = Array.isArray(source.applied) ? source.applied : []
  const omitted = Array.isArray(source.omitted) ? source.omitted : []
  return {
    applied: applied.map((entry) => ({
      id: textOf(entry.id),
      version: textOf(entry.version),
      sha256: textOf(entry.sha256),
    })),
    truncated: applied.filter((entry) => entry.truncated === true).map((entry) => textOf(entry.id)),
    omitted: omitted.map((entry) => textOf(entry.id)),
    chars: Number.isInteger(source.chars) ? source.chars : 0,
  }
}
