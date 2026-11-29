/**
 * 自定义命令别名（P199）**本机存储层**。
 *
 * 与命名工作平面（`geo-cplane-store.js`）同一套路：
 *  - 只做“名称/命令 id 校验 + JSON 读写 + 增删列”，不 import DOM；storage 由
 *    调用方注入（浏览器 localStorage，单测用内存 Map），同一套函数两边都跑；
 *  - 对畸形输入不抛异常：坏 JSON、缺字段、写入配额不足都翻译成
 *    `{ok:false, message}`，只读打开坏数据时用户看到“哪里坏了”；
 *  - 内置别名是**只读事实来源**，自定义别名不能覆盖（否则 `?`/帮助/状态栏
 *    的口径会随用户数据漂移）。
 *
 * 存储格式（单 key，一次原子 JSON）：
 *   key: `bio.cad3d.commandaliases.v1`
 *   value: `{"version":1,"aliases":{"myline":"cad3d.geo.line"}}`
 *
 * 名称统一小写存储；1–32 位，只允许字母/数字/下划线/短横线（首字符不能是
 * 短横线）。损坏 JSON 时**下一次添加**会以空表重建（`recovered:true`），
 * 不让用户卡在坏数据上；删除属于破坏性动作，损坏时只报原因、不擅自清空。
 */

import { COMMANDLINE_ALIASES } from './geo-commandline.js'

/** 存储 key；版本号进 key，结构不兼容时换前缀，不与旧数据混读。 */
export const COMMAND_ALIAS_STORAGE_KEY = 'bio.cad3d.commandaliases.v1'

/** 名称长度上限（需求固定 1–32）。 */
export const COMMAND_ALIAS_NAME_MAX_LENGTH = 32

/** 名称字符集：小写字母/数字开头，后接小写、数字、下划线、短横线。 */
const ALIAS_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

const NO_STORAGE_MESSAGE =
  '当前环境无法访问浏览器存储（localStorage），自定义别名不可用。'

const INVALID_NAME_MESSAGE =
  '别名必须是 1–32 位小写字母、数字、下划线或短横线（不能以短横线开头）。'

function isStorageLike(storage) {
  return (
    storage !== null &&
    typeof storage === 'object' &&
    typeof storage.getItem === 'function' &&
    typeof storage.setItem === 'function'
  )
}

/**
 * 解析可用的 storage：显式注入优先，否则退回 `globalThis.localStorage`。
 * 隐私模式/策略禁用时访问 localStorage 本身会抛，必须 try/catch。
 *
 * @param {unknown} [candidate]
 * @returns {Storage|null}
 */
export function resolveCommandAliasStorage(candidate) {
  if (isStorageLike(candidate)) return candidate
  try {
    const fallback = globalThis.localStorage
    return isStorageLike(fallback) ? fallback : null
  } catch {
    return null
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function corruptMessage(reason) {
  return `已保存的自定义别名数据已损坏（${reason}）；重新添加别名会重建列表。`
}

/**
 * 名称是否合法（小写规范化之后）。大小写输入由 {@link normalizeCommandAliasName}
 * 先转小写，因此 `MyLine` 也能存成 `myline`。
 */
export function isValidCommandAliasName(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim().toLowerCase()
  if (trimmed === '' || trimmed.length > COMMAND_ALIAS_NAME_MAX_LENGTH) return false
  return ALIAS_NAME_PATTERN.test(trimmed)
}

/** 合法名称 → 小写规范名；非法返回 null（调用方报可操作原因）。 */
export function normalizeCommandAliasName(name) {
  return isValidCommandAliasName(name) ? name.trim().toLowerCase() : null
}

/**
 * 读整份存储。
 *
 * @returns {{ok:true, aliases:Record<string,string>, skipped:number} |
 *   {ok:false, aliases:Record<string,string>, skipped:number, message:string, corrupt:boolean}}
 */
function readAliasState(storage) {
  if (!isStorageLike(storage)) {
    return { ok: false, aliases: {}, skipped: 0, message: NO_STORAGE_MESSAGE, corrupt: false }
  }
  let raw
  try {
    raw = storage.getItem(COMMAND_ALIAS_STORAGE_KEY)
  } catch (error) {
    return {
      ok: false,
      aliases: {},
      skipped: 0,
      message: `读取自定义别名失败：${errorText(error)}`,
      corrupt: false,
    }
  }
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, aliases: {}, skipped: 0 }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      aliases: {},
      skipped: 0,
      message: corruptMessage('不是合法 JSON'),
      corrupt: true,
    }
  }
  const source =
    parsed !== null && typeof parsed === 'object' && typeof parsed.aliases === 'object'
      ? parsed.aliases
      : null
  if (source === null || Array.isArray(source)) {
    return {
      ok: false,
      aliases: {},
      skipped: 0,
      message: corruptMessage('缺少 aliases 对象'),
      corrupt: true,
    }
  }
  const aliases = {}
  let skipped = 0
  for (const [rawName, rawCommandId] of Object.entries(source)) {
    const name = normalizeCommandAliasName(rawName)
    const commandId =
      typeof rawCommandId === 'string' ? rawCommandId.trim().toLowerCase() : ''
    // 手工改坏的数据里可能有内置别名/空 id：跳过而不是让内置口径被覆盖。
    if (name === null || commandId === '' || COMMANDLINE_ALIASES[name] !== undefined) {
      skipped += 1
      continue
    }
    aliases[name] = commandId
  }
  return { ok: true, aliases, skipped }
}

/** 写整份存储；写失败（配额不足/被拒）返回可读错误，不抛。 */
function writeAliasState(storage, aliases) {
  if (!isStorageLike(storage)) {
    return { ok: false, message: NO_STORAGE_MESSAGE }
  }
  try {
    storage.setItem(
      COMMAND_ALIAS_STORAGE_KEY,
      JSON.stringify({ version: 1, aliases }),
    )
  } catch (error) {
    return { ok: false, message: `写入自定义别名失败：${errorText(error)}` }
  }
  return { ok: true }
}

/**
 * 列出自定义别名（按名称排序）。
 *
 * @param {unknown} storage
 * @returns {{ok:true, aliases:Array<{name:string,commandId:string}>, skipped:number} |
 *   {ok:false, aliases:Array, skipped:number, message:string}}
 */
export function listCommandAliases(storage) {
  const state = readAliasState(storage)
  if (!state.ok) {
    return { ok: false, aliases: [], skipped: state.skipped, message: state.message }
  }
  const rows = Object.entries(state.aliases)
    .map(([name, commandId]) => ({ name, commandId }))
    .sort((left, right) => left.name.localeCompare(right.name))
  return { ok: true, aliases: rows, skipped: state.skipped }
}

/**
 * 按名称查找（小写，与存储同口径）。
 *
 * @returns {{ok:false,message:string} | {ok:true,found:false} | {ok:true,found:true,alias:{name:string,commandId:string}}}
 */
export function findCommandAlias(storage, name) {
  const wanted = normalizeCommandAliasName(name)
  if (wanted === null) return { ok: false, message: INVALID_NAME_MESSAGE }
  const state = readAliasState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  const commandId = state.aliases[wanted]
  if (commandId === undefined) return { ok: true, found: false }
  return { ok: true, found: true, alias: { name: wanted, commandId } }
}

/**
 * 新增/覆盖一个别名。
 *
 * @param {unknown} storage
 * @param {unknown} name
 * @param {unknown} commandId
 * @param {{commandExists?: (id:string)=>boolean}} [options]
 *   `commandExists` 由命令行层注入（用已注册命令表判断 id 真实存在）；不传时
 *   只校验非空字符串，存储层单测无需构造整张命令表。
 * @returns {{ok:true, name:string, commandId:string, overwritten:boolean, recovered:boolean} |
 *   {ok:false, message:string}}
 */
export function setCommandAlias(storage, name, commandId, options = {}) {
  const normalizedName = normalizeCommandAliasName(name)
  if (normalizedName === null) {
    const raw = typeof name === 'string' ? name.trim() : ''
    if (raw.length > COMMAND_ALIAS_NAME_MAX_LENGTH) {
      return {
        ok: false,
        message: `别名最长 ${COMMAND_ALIAS_NAME_MAX_LENGTH} 个字符（当前 ${raw.length}）。`,
      }
    }
    return { ok: false, message: INVALID_NAME_MESSAGE }
  }
  const builtin = COMMANDLINE_ALIASES[normalizedName]
  if (builtin !== undefined) {
    return {
      ok: false,
      message: `别名「${normalizedName}」与内置别名冲突（已指向 ${builtin}），请换一个名称。`,
    }
  }
  const id =
    typeof commandId === 'string' ? commandId.trim().toLowerCase() : ''
  if (id === '') {
    return { ok: false, message: '别名必须指向一个命令 id（例如 cad3d.geo.line）。' }
  }
  const commandExists =
    options !== null && typeof options.commandExists === 'function'
      ? options.commandExists
      : null
  if (commandExists !== null && commandExists(id) !== true) {
    return {
      ok: false,
      message: `命令「${id}」不存在，别名未保存；输入 ? 查看可用命令 id。`,
    }
  }
  if (!isStorageLike(storage)) return { ok: false, message: NO_STORAGE_MESSAGE }
  const state = readAliasState(storage)
  if (!state.ok && !state.corrupt) {
    return { ok: false, message: state.message }
  }
  // 损坏的旧数据按空表处理：这次写入就是重建动作，不让用户卡在坏 JSON 上。
  const aliases = state.ok ? { ...state.aliases } : {}
  const overwritten = aliases[normalizedName] !== undefined
  aliases[normalizedName] = id
  const written = writeAliasState(storage, aliases)
  if (!written.ok) return written
  return {
    ok: true,
    name: normalizedName,
    commandId: id,
    overwritten,
    recovered: !state.ok,
  }
}

/**
 * 删除一个别名。找不到时返回 `removed:false`（幂等，命令层提示“没有需要删除”）。
 * 数据损坏时不擅自清空存储：只报原因，添加新别名即可重建。
 *
 * @returns {{ok:true, removed:boolean, name:string} | {ok:false, message:string}}
 */
export function deleteCommandAlias(storage, name) {
  const wanted = normalizeCommandAliasName(name)
  if (wanted === null) return { ok: false, message: INVALID_NAME_MESSAGE }
  const state = readAliasState(storage)
  if (!state.ok) return { ok: false, message: state.message }
  if (state.aliases[wanted] === undefined) {
    return { ok: true, removed: false, name: wanted }
  }
  const aliases = { ...state.aliases }
  delete aliases[wanted]
  const written = writeAliasState(storage, aliases)
  if (!written.ok) return written
  return { ok: true, removed: true, name: wanted }
}

/**
 * 内置 + 自定义合并（内置优先）。损坏数据里出现的非法名称/空 id 跳过，
 * 内置别名绝不会被自定义覆盖。
 *
 * @param {unknown} customAliases
 * @returns {Record<string,string>}
 */
export function mergeCommandAliases(customAliases) {
  const merged = { ...COMMANDLINE_ALIASES }
  if (customAliases === null || typeof customAliases !== 'object') return merged
  for (const [rawName, rawCommandId] of Object.entries(customAliases)) {
    const name = normalizeCommandAliasName(rawName)
    if (name === null || merged[name] !== undefined) continue
    if (typeof rawCommandId !== 'string' || rawCommandId.trim() === '') continue
    merged[name] = rawCommandId.trim().toLowerCase()
  }
  return merged
}
