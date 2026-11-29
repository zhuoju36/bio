/**
 * 命令行**选项/子命令解析**（P199）。
 *
 * 定位：把 `cplane top`、`snap radius 12`、`section offset -1.5` 这类“命令 +
 * 选项”文本解析成 `{kind:'option', family, action, values}`，再由 `index.js`
 * 调用**已有的命令描述符/会话入口**执行——这里不 import DOM、不执行动作、
 * 也不伪造宿主能力。`section` 目前只有对话框，命令行复用对话框同一个
 * `applySectionValues`（不是另造一套剖切状态）。
 *
 * 为什么 token 化要单独一层：图层名/别名可能带引号，`layer new "屋面 层"` 必须
 * 被当成一个参数；同时未闭合引号要给出“补引号”的可操作提示，而不是把残句
 * 当成命令执行。
 *
 * 失败口径：
 *  - `{kind:'invalid'}` = 认得命令，但选项/参数不合法 → 提示用法，**不执行**；
 *  - `{kind:'unknown'}` = 命令本身不认得 → 提示 `?` 与最近候选；
 *  - 两者都带 `hint`，供命令行原样显示。
 */

import { COMMANDLINE_ALIASES } from './geo-commandline.js'
import { SECTION_OFFSET_LIMIT } from './geo-section.js'
import { SNAP_RADIUS_MAX, SNAP_RADIUS_MIN } from './geo-snap.js'

/**
 * 命令族 → 选项表。
 *
 * `commandId` 存在的选项直接走已注册命令（功能区同一个 `run`）；`action`
 * 存在的选项由 index 调会话/状态入口（snap 开关、显示模式、剖切、图层、别名）。
 * `single` 是没有选项时的行为：`cplane`/`zoom` 保持 M7 语义（状态/缩放全图），
 * 其余给出只读状态或列表，避免用户敲一半就报错。
 */
export const COMMAND_OPTION_FAMILIES = Object.freeze({
  cplane: {
    title: '工作平面',
    usage: 'cplane world|top|front|right|set|save|manage|list',
    description: '切换/设置/保存命名工作平面。',
    aliases: ['cplane', 'cp'],
    single: { kind: 'command', commandId: 'cad3d.cplane.status' },
    options: [
      { name: 'world', hint: '回到世界 XY 平面', commandId: 'cad3d.cplane.world' },
      { name: 'top', hint: '俯视工作平面', commandId: 'cad3d.cplane.top' },
      { name: 'front', hint: '前视工作平面', commandId: 'cad3d.cplane.front' },
      { name: 'right', hint: '右视工作平面', commandId: 'cad3d.cplane.right' },
      { name: 'set', hint: '三点设置工作平面（拾取原点/X/Y）', commandId: 'cad3d.cplane.set' },
      { name: 'save', hint: '命名保存当前工作平面', commandId: 'cad3d.cplane.save' },
      { name: 'manage', hint: '管理已保存的工作平面', commandId: 'cad3d.cplane.manage' },
      { name: 'list', hint: '列出已保存的工作平面', commandId: 'cad3d.cplane.list' },
    ],
  },
  snap: {
    title: '捕捉',
    usage: 'snap on|off|oneshot|settings|radius <5-30>',
    description: '端点/中点/中心等对象捕捉与屏幕半径（px）。',
    aliases: ['snap'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', hint: '开启捕捉', action: 'on' },
      { name: 'off', hint: '关闭捕捉', action: 'off' },
      { name: 'oneshot', hint: '单次捕捉：下一次拾取后自动关闭', commandId: 'cad3d.snap.oneshot' },
      { name: 'settings', hint: '打开捕捉设置（逐类型开关）', commandId: 'cad3d.snap.settings' },
      {
        name: 'radius',
        aliases: ['r'],
        hint: `捕捉半径 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px`,
        parse: parseSnapRadius,
      },
    ],
  },
  zoom: {
    title: '缩放',
    usage: 'zoom extents|e',
    description: '缩放到全部可见对象（Rhino 的 Zoom Extents）。',
    aliases: ['zoom', 'ze'],
    single: { kind: 'command', commandId: 'cad3d.view.zoom-extents' },
    options: [
      { name: 'extents', aliases: ['e'], hint: '缩放到全部可见对象', commandId: 'cad3d.view.zoom-extents' },
    ],
  },
  display: {
    title: '显示模式',
    usage: 'display shaded|wireframe|ghost',
    description: '着色 / 线框 / 半透明；新对象继承当前模式。',
    aliases: ['display'],
    single: { kind: 'option', action: 'status' },
    options: [
      {
        name: 'shaded',
        hint: '着色',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'shaded' } }),
      },
      {
        name: 'wireframe',
        hint: '线框',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'wireframe' } }),
      },
      {
        name: 'ghost',
        hint: '半透明',
        action: 'mode',
        parse: () => ({ ok: true, values: { mode: 'ghost' } }),
      },
    ],
  },
  section: {
    title: '剖切',
    usage: 'section on|off|offset <m>|flip',
    description: '以当前工作平面为剖切面；offset 平移切口，flip 反转保留侧。',
    aliases: ['section'],
    single: { kind: 'option', action: 'status' },
    options: [
      { name: 'on', hint: '开启剖切（沿用当前 offset/flip）', action: 'on' },
      { name: 'off', hint: '关闭剖切', action: 'off' },
      {
        name: 'offset',
        aliases: ['o'],
        hint: `沿法向平移 −${SECTION_OFFSET_LIMIT}…${SECTION_OFFSET_LIMIT} m`,
        action: 'offset',
        parse: parseSectionOffset,
      },
      { name: 'flip', hint: '反转保留侧（不移动切口）', action: 'flip' },
    ],
  },
  layer: {
    title: '图层',
    usage: 'layer new <name>|current <id|name>|list|delete <id|name>',
    description: '新建/切换/列出/删除图层；删除复用图层面板的确认对话框。',
    aliases: ['layer'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'new', hint: '新建图层（含空格请用引号）', action: 'new', parse: parseLayerNew },
      {
        name: 'current',
        aliases: ['cur'],
        hint: '把某个图层设为当前图层',
        action: 'current',
        parse: parseLayerTarget,
      },
      { name: 'list', hint: '列出图层（* 为当前层）', action: 'list' },
      {
        name: 'delete',
        aliases: ['del'],
        hint: '删除图层（打开既有确认对话框）',
        action: 'delete',
        parse: parseLayerTarget,
      },
    ],
  },
  alias: {
    title: '自定义别名',
    usage: 'alias <name> <commandId>|alias del <name>|alias list',
    description: '本机保存的短名，重启后仍在；不能与内置别名冲突。',
    aliases: ['alias'],
    single: { kind: 'option', action: 'list' },
    options: [
      { name: 'list', hint: '列出全部自定义别名', action: 'list' },
      { name: 'del', aliases: ['delete', 'remove'], hint: '删除一个自定义别名', action: 'del', parse: parseAliasName },
    ],
  },
  /**
   * 网格子对象拾取档位（P240）：顶点 / 边 / 面。
   *
   * 与 `display` 一样是“同一条命令 + 参数”：不带参数显示当前档位并打开 dock
   * 提示/选项行；带参数直接切换并打开子对象模式。M1 的 Weld/清理会复用这条
   * 会话（例如追加 `weld`/`clean` 选项），所以这里不放 Ribbon 按钮。
   */
  'mesh.select-mode': {
    title: '网格子对象模式',
    usage: 'mesh.select-mode vertex|edge|face',
    description: '切换网格子对象拾取类型（顶点/边/面），并打开子对象选择。',
    aliases: ['mesh.select-mode', 'msm'],
    single: { kind: 'option', action: 'prompt' },
    options: [
      {
        name: 'vertex',
        aliases: ['v', '顶点'],
        hint: '拾取最近顶点',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'vertex' } }),
      },
      {
        name: 'edge',
        aliases: ['e', '边'],
        hint: '拾取最近边',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'edge' } }),
      },
      {
        name: 'face',
        aliases: ['f', '面'],
        hint: '拾取三角面（沿用 P200 路径）',
        action: 'select-mode',
        parse: () => ({ ok: true, values: { mode: 'face' } }),
      },
      { name: 'status', aliases: ['s'], hint: '显示当前档位并打开提示/选项行', action: 'prompt' },
    ],
  },
})

/** 命令族名称（含别名的 token）→ 族名；不是命令族返回 null。 */
export function commandFamilyOf(token) {
  const name = typeof token === 'string' ? token.trim().toLowerCase() : ''
  if (name === '') return null
  for (const [family, spec] of Object.entries(COMMAND_OPTION_FAMILIES)) {
    if (family === name) return family
    if (Array.isArray(spec.aliases) && spec.aliases.includes(name)) return family
  }
  return null
}

/* ── token 化 ───────────────────────────────────────────── */

/**
 * 把一行输入切成 token：空白分隔，单/双引号包裹的片段允许空格。
 *
 * 未闭合引号返回 `{ok:false, message}`——残句不能被执行，提示用户补齐。
 *
 * @param {unknown} input
 * @returns {{ok:true, tokens:string[]} | {ok:false, message:string}}
 */
export function tokenizeCommandLine(input) {
  const text = typeof input === 'string' ? input : ''
  const tokens = []
  let current = ''
  let started = false
  let quote = null
  for (const char of text) {
    if (quote !== null) {
      if (char === quote) {
        quote = null
        started = true
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started || current !== '') {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
  }
  if (quote !== null) {
    return {
      ok: false,
      message: `引号未闭合（${quote}）；请补齐后再执行，例如 layer new "屋面 层"。`,
    }
  }
  if (started || current !== '') tokens.push(current)
  return { ok: true, tokens }
}

/* ── 参数解析器 ─────────────────────────────────────────── */

function parseSnapRadius(args) {
  if (args.length !== 1) {
    return { ok: false, message: `snap radius 需要一个整数（${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px）。` }
  }
  const raw = args[0]
  if (!/^\d+$/.test(raw)) {
    return { ok: false, message: `捕捉半径必须是 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} 的整数（收到：${raw}）。` }
  }
  const value = Number(raw)
  if (value < SNAP_RADIUS_MIN || value > SNAP_RADIUS_MAX) {
    return { ok: false, message: `捕捉半径必须在 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px 之间（收到：${raw}）。` }
  }
  return { ok: true, values: { radius: value } }
}

function parseSectionOffset(args) {
  if (args.length !== 1) {
    return { ok: false, message: 'section offset 需要一个数字（米），例如 section offset -1.5。' }
  }
  const raw = args[0]
  const value = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(value)) {
    return { ok: false, message: `剖切偏移必须是数字（收到：${raw}）。` }
  }
  if (Math.abs(value) > SECTION_OFFSET_LIMIT) {
    return {
      ok: false,
      message: `剖切偏移必须在 −${SECTION_OFFSET_LIMIT}…${SECTION_OFFSET_LIMIT} m 之间（收到：${raw}）。`,
    }
  }
  return { ok: true, values: { offset: value } }
}

function parseLayerNew(args) {
  if (args.length === 0) {
    return { ok: false, message: 'layer new 需要图层名称，例如 layer new 屋面层。' }
  }
  if (args.length > 1) {
    return { ok: false, message: '图层名称含空格时请用引号，例如 layer new "屋面 层"。' }
  }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: '图层名称不能为空。' }
  return { ok: true, values: { name } }
}

function parseLayerTarget(args) {
  if (args.length !== 1) {
    return { ok: false, message: 'layer current/delete 需要一个图层 id 或名称。' }
  }
  const target = args[0].trim()
  if (target === '') return { ok: false, message: '图层 id/名称不能为空。' }
  return { ok: true, values: { target } }
}

function parseAliasName(args) {
  if (args.length !== 1) return { ok: false, message: 'alias del 需要一个别名，例如 alias del myline。' }
  const name = args[0].trim()
  if (name === '') return { ok: false, message: '别名不能为空。' }
  return { ok: true, values: { name } }
}

/* ── 族解析 ─────────────────────────────────────────────── */

function invalid(family, message, hint) {
  return { kind: 'invalid', family, message, hint }
}

function findOption(spec, verb) {
  return spec.options.find(
    (option) =>
      option.name === verb ||
      (Array.isArray(option.aliases) && option.aliases.includes(verb)),
  )
}

function parseAliasFamily(rest) {
  const spec = COMMAND_OPTION_FAMILIES.alias
  if (rest.length === 0) {
    return { kind: 'option', family: 'alias', action: 'list', values: {} }
  }
  const verb = rest[0].toLowerCase()
  if (verb === 'list') {
    if (rest.length !== 1) {
      return invalid('alias', 'alias list 不接受参数。', `用法：${spec.usage}。`)
    }
    return { kind: 'option', family: 'alias', action: 'list', values: {} }
  }
  if (verb === 'del' || verb === 'delete' || verb === 'remove') {
    const parsed = parseAliasName(rest.slice(1))
    if (!parsed.ok) return invalid('alias', parsed.message, `用法：${spec.usage}。`)
    return { kind: 'option', family: 'alias', action: 'del', values: parsed.values }
  }
  if (verb === 'set') {
    if (rest.length !== 3) {
      return invalid('alias', 'alias set 需要 <name> <commandId>。', `用法：${spec.usage}。`)
    }
    return aliasSetOutcome(rest[1], rest[2])
  }
  if (rest.length !== 2) {
    return invalid(
      'alias',
      `无法解析别名定义「${rest.join(' ')}」；需要 <name> <commandId>，例如 alias myline cad3d.geo.line。`,
      `用法：${spec.usage}。`,
    )
  }
  return aliasSetOutcome(rest[0], rest[1])
}

function aliasSetOutcome(rawName, rawCommandId) {
  const name = rawName.trim()
  const commandId = rawCommandId.trim()
  if (name === '') return invalid('alias', '别名不能为空。', `用法：${COMMAND_OPTION_FAMILIES.alias.usage}。`)
  if (commandId === '') {
    return invalid('alias', '别名必须指向一个命令 id。', `用法：${COMMAND_OPTION_FAMILIES.alias.usage}。`)
  }
  return { kind: 'option', family: 'alias', action: 'set', values: { name, commandId } }
}

function parseFamily(family, rest) {
  const spec = COMMAND_OPTION_FAMILIES[family]
  // alias 的第一个参数是别名本身（`alias myline <id>`），不是固定动词；
  // 先走专用解析，不能按“选项名”找。
  if (family === 'alias') return parseAliasFamily(rest)
  if (rest.length === 0) {
    const single = spec.single
    return { ...single, family, values: {} }
  }
  const verb = rest[0].toLowerCase()
  const option = findOption(spec, verb)
  if (option === undefined) {
    return invalid(
      family,
      `${spec.title}没有选项「${rest[0]}」。`,
      `用法：${spec.usage}。输入 ?${family} 查看全部选项。`,
    )
  }
  const args = rest.slice(1)
  let parsed
  if (typeof option.parse === 'function') {
    parsed = option.parse(args)
  } else if (args.length === 0) {
    parsed = { ok: true, values: {} }
  } else {
    parsed = {
      ok: false,
      message: `选项「${option.name}」不接受参数（收到：${args.join(' ')}）。`,
    }
  }
  if (parsed.ok !== true) {
    return invalid(family, parsed.message, `用法：${spec.usage}。`)
  }
  const outcome = {
    kind: 'option',
    family,
    action: option.action ?? option.name,
    values: parsed.values ?? {},
  }
  if (typeof option.commandId === 'string') outcome.commandId = option.commandId
  return outcome
}

/**
 * 解析一行命令行输入。
 *
 * @param {unknown} input
 * @param {{aliases?: Record<string,string>}} [options]
 *   `aliases` 是内置 + 自定义合并后的别名表（默认只用内置）。
 * @returns {
 *   | {kind:'empty'}
 *   | {kind:'help', target:string}
 *   | {kind:'command', commandId:string, viaAlias:boolean, token:string}
 *   | {kind:'option', family:string, action:string, values:Record<string,unknown>, commandId?:string}
 *   | {kind:'invalid', family?:string, message:string, hint:string}
 *   | {kind:'unknown', token:string, message:string, hint:string}
 * }
 */
export function parseCommandInput(input, options = {}) {
  const tokenized = tokenizeCommandLine(input)
  if (!tokenized.ok) {
    return {
      kind: 'invalid',
      message: tokenized.message,
      hint: '命令未执行；补齐引号后重试。',
    }
  }
  const tokens = tokenized.tokens
  if (tokens.length === 0) return { kind: 'empty' }
  const first = tokens[0]
  const lowered = first.toLowerCase()

  // `?` / `?cplane` / `? cplane`
  if (lowered === '?' || lowered.startsWith('?')) {
    const inline = lowered.startsWith('?') ? first.slice(1).trim() : ''
    const target = [inline, ...tokens.slice(1)].filter((part) => part !== '').join(' ')
    return { kind: 'help', target }
  }

  const family = commandFamilyOf(lowered)
  if (family !== null) return parseFamily(family, tokens.slice(1))

  const aliases =
    options !== null && typeof options === 'object' && options.aliases !== undefined
      ? options.aliases
      : COMMANDLINE_ALIASES

  if (lowered.startsWith('cad3d.')) {
    if (tokens.length > 1) {
      return {
        kind: 'invalid',
        message: `命令「${first}」不接受参数：${tokens.slice(1).join(' ')}。`,
        hint: '需要选项请查 ?<命令>；不带参数的完整命令 id 可直接回车执行。',
      }
    }
    return { kind: 'command', commandId: lowered, viaAlias: false, token: first }
  }
  const commandId = aliases[lowered]
  if (typeof commandId === 'string' && commandId !== '') {
    if (tokens.length > 1) {
      return {
        kind: 'invalid',
        message: `命令「${first}」不接受参数：${tokens.slice(1).join(' ')}。`,
        hint: `用法：${first}（直接回车执行）；选项命令见 ?。`,
      }
    }
    return { kind: 'command', commandId, viaAlias: true, token: first }
  }
  return {
    kind: 'unknown',
    token: first,
    message: `未知命令「${first}」。`,
    hint: '输入 ? 查看全部命令与选项；补全下拉里可直接选。',
  }
}

/* ── 帮助文本 ───────────────────────────────────────────── */

/** `?` 的选项索引：每个命令族一行 usage（帮助正文后面是全部命令）。 */
export function formatOptionsIndex() {
  const lines = ['命令选项（输入 ?<命令> 查看单个命令的选项）：']
  for (const spec of Object.values(COMMAND_OPTION_FAMILIES)) {
    lines.push(`  ${spec.usage}  ${spec.title}`)
  }
  return lines.join('\n')
}

/**
 * `?cplane` / `?cp` / `?snap` 的输出：标题 + 用法 + 逐选项说明。
 *
 * @param {unknown} target 命令族名或别名（`cplane` / `cp` / `layer`…）
 * @returns {string} 不是命令族时返回空串（调用方再按普通命令查标题）。
 */
export function formatOptionFamilyHelp(target) {
  const family = commandFamilyOf(target)
  if (family === null) return ''
  const spec = COMMAND_OPTION_FAMILIES[family]
  const labels = spec.options.map((option) =>
    Array.isArray(option.aliases) && option.aliases.length > 0
      ? `${option.name} / ${option.aliases.join(' / ')}`
      : option.name,
  )
  const width = Math.max(0, ...labels.map((label) => label.length))
  const lines = [`${spec.title}（${spec.usage}）`]
  if (typeof spec.description === 'string' && spec.description !== '') {
    lines.push(spec.description)
  }
  spec.options.forEach((option, index) => {
    lines.push(`  ${labels[index].padEnd(width)}  ${option.hint}`)
  })
  return lines.join('\n')
}
